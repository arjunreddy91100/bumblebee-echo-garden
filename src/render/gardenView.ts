/**
 * GardenView — everything in the scene that reacts to the garden's memory.
 * `apply(visual)` is cheap (instance matrices and a few uniforms, no geometry
 * rebuilds), so the timeline can morph between generations every frame and the
 * before/after comparison can apply two different gardens within one frame.
 */
import {
  BufferAttribute, BufferGeometry, CanvasTexture, CatmullRomCurve3, Color, CylinderGeometry, DoubleSide,
  DynamicDrawUsage, Euler, Group, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshLambertMaterial,
  MeshStandardMaterial, PlaneGeometry, Points, Quaternion, SphereGeometry, TorusGeometry, TubeGeometry, Vector3,
} from 'three';
import { FLY, GATE_NEED, LILY, N_BINS, ROOT, SECTORS, SUN } from '../core/config';
import { clamp, damp, hash2, lerp, mulberry32, sat, smoothstep } from '../core/math';
import type { GardenVisual } from '../garden/evolution';
import type { RaceSim } from '../sim/race';
import { BLOOM_KINDS, Bloom, Flora, Sunflower, WILD_KINDS, Wild } from '../world/flora';
import type { Layout } from '../world/layout';
import { Track, makePoint } from '../world/track';
import { addSway } from './fx';
import {
  gatePetalGeo, leafGeo, makeBloomKinds, makeWildKinds, nectarPetalGeo, paintGrad, sunflowerHeadGeo, sunflowerStemGeo,
} from './geo';
import { glowMaterial } from './particles';
import type { Cullable } from './scenery';

const UP = new Vector3(0, 1, 0);
const ZERO = new Vector3();
const M = new Matrix4();
const M2 = new Matrix4();
const ML = new Matrix4();
const P = new Vector3();
const S = new Vector3();
const QT = new Quaternion();
const QY = new Quaternion();
const QS = new Quaternion();
const QL = new Quaternion();
const E = new Euler();
const AXIS = new Vector3();
const F = new Vector3();
const F1 = new Vector3();
const HP = new Vector3();
const C = new Color();
const SUN_FACE = new Vector3(SUN.x, 0.45, SUN.z).normalize();

/** How strongly a plant in lap-slice `bin`, `dist` from the centreline, follows the remembered line. */
export function bendWeight(traffic: Float32Array, bin: number, dist: number, far = 48, near = 15): number {
  const a = traffic[(bin + N_BINS - 1) % N_BINS];
  const b = traffic[bin];
  const c = traffic[(bin + 1) % N_BINS];
  return sat((a + 2 * b + c) / 4) * smoothstep(far, near, dist);
}

interface SunRec { f: Sunflower; stem: InstancedMesh; head: InstancedMesh; leaf: InstancedMesh; i: number; leafLen: number }
interface BloomRec { f: Bloom; mesh: InstancedMesh; i: number }
interface WildRec { f: Wild; mesh: InstancedMesh; i: number }

export class GardenView {
  readonly group = new Group();
  readonly culled: Cullable[] = [];
  /** Lap-slice of every sunflower: lets the engine count how many turned. */
  readonly sunflowerBins: number[];
  readonly gateGroup = new Group();

  private readonly linePts = new Float32Array(N_BINS * 3);
  private readonly sun: SunRec[] = [];
  private readonly blooms: BloomRec[] = [];
  private readonly wilds: WildRec[] = [];
  private readonly dirty: InstancedMesh[] = [];
  private readonly wildMeshes: InstancedMesh[] = [];

  // nectar
  private readonly stalks: InstancedMesh;
  private readonly nPetals: InstancedMesh;
  private readonly orbs: InstancedMesh;
  private readonly halos: Points;
  private readonly orbR: Float32Array;
  private readonly orbCol: Float32Array;
  private readonly orbVis: Float32Array;
  private readonly haloPos: Float32Array;
  private readonly haloCol: Float32Array;
  private readonly haloSize: Float32Array;

  // gate
  private readonly gatePetals: Mesh[] = [];
  private readonly gatePips: Mesh[] = [];
  private readonly gateHalo: Mesh;
  private gateOpenness = 0;

  // vines
  private readonly vines: { mesh: Mesh; order: number; indexCount: number }[] = [];
  private readonly vineLeaves: InstancedMesh;
  private readonly vineLeafData: { vine: number; t: number; m: Matrix4 }[] = [];

  // webs
  private readonly webs: Mesh[] = [];
  private readonly webTear: Float32Array;
  private readonly webBase: Float32Array;

  constructor(private readonly track: Track, private readonly layout: Layout, flora: Flora, opts: { shadows: boolean }) {
    const rng = mulberry32(31337);
    this.sunflowerBins = flora.sunflowers.map((f) => (f.dist < 48 ? f.bin : -1));

    // ---------------- sunflowers
    const stemGeo = sunflowerStemGeo();
    const headGeo = sunflowerHeadGeo();
    const lfGeo = leafGeo();
    const stemMat = new MeshLambertMaterial({ vertexColors: true });
    const headMat = new MeshLambertMaterial({ vertexColors: true, side: DoubleSide });
    const leafMat = new MeshLambertMaterial({ vertexColors: true, side: DoubleSide });
    const bySector: Sunflower[][] = Array.from({ length: SECTORS }, () => []);
    for (const f of flora.sunflowers) bySector[f.sector].push(f);
    for (const list of bySector) {
      if (!list.length) continue;
      const stem = new InstancedMesh(stemGeo, stemMat, list.length);
      const head = new InstancedMesh(headGeo, headMat, list.length);
      const leaf = new InstancedMesh(lfGeo, leafMat, list.length * 3);
      for (const m of [stem, head, leaf]) {
        m.castShadow = opts.shadows;
        m.instanceMatrix.setUsage(DynamicDrawUsage);
        this.dirty.push(m);
      }
      const holder = new Group();
      holder.add(stem, head, leaf);
      this.addCulled(holder, list, 50);
      list.forEach((f, i) => this.sun.push({ f, stem, head, leaf, i, leafLen: 7 + rng() * 4.5 }));
    }

    // ---------------- border blooms
    const kinds = makeBloomKinds();
    const bloomMat = addSway(new MeshLambertMaterial({ vertexColors: true, side: DoubleSide }), 0.035, 0.32);
    const groups = new Map<number, Bloom[]>();
    for (const f of flora.blooms) {
      const key = f.sector * BLOOM_KINDS + f.kind;
      let g = groups.get(key);
      if (!g) groups.set(key, (g = []));
      g.push(f);
    }
    const sectorHolders: Group[] = Array.from({ length: SECTORS }, () => new Group());
    const sectorPts: { x: number; z: number }[][] = Array.from({ length: SECTORS }, () => []);
    for (const [key, list] of groups) {
      const mesh = new InstancedMesh(kinds[key % BLOOM_KINDS], bloomMat, list.length);
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);
      mesh.frustumCulled = false;
      this.dirty.push(mesh);
      const sector = Math.floor(key / BLOOM_KINDS);
      sectorHolders[sector].add(mesh);
      sectorPts[sector].push(...list);
      list.forEach((f, i) => this.blooms.push({ f, mesh, i }));
    }

    // ---------------- wildflowers (dormant until drift pollen wakes them)
    const wildKinds = makeWildKinds();
    const wildMat = addSway(new MeshLambertMaterial({ vertexColors: true, side: DoubleSide }), 0.05, 0.5);
    const wgroups = new Map<number, Wild[]>();
    for (const f of flora.wilds) {
      const key = f.sector * WILD_KINDS + f.kind;
      let g = wgroups.get(key);
      if (!g) wgroups.set(key, (g = []));
      g.push(f);
    }
    for (const [key, list] of wgroups) {
      const mesh = new InstancedMesh(wildKinds[key % WILD_KINDS], wildMat, list.length);
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);
      mesh.frustumCulled = false;
      this.wildMeshes.push(mesh);
      const sector = Math.floor(key / WILD_KINDS);
      sectorHolders[sector].add(mesh);
      sectorPts[sector].push(...list);
      list.forEach((f, i) => this.wilds.push({ f, mesh, i }));
    }
    sectorHolders.forEach((h, s) => { if (sectorPts[s].length) this.addCulled(h, sectorPts[s], 14); });

    // ---------------- nectar plants
    const K = layout.nectar.length;
    const stalkGeo = new CylinderGeometry(0.09, 0.17, 1, 5, 1, true);
    stalkGeo.translate(0, 0.5, 0);
    paintGrad(stalkGeo, 0x3f7a26, 0x8fc04a, 1, 0, 1);
    this.stalks = new InstancedMesh(stalkGeo, new MeshLambertMaterial({ vertexColors: true }), K);
    this.nPetals = new InstancedMesh(nectarPetalGeo(), new MeshLambertMaterial({ vertexColors: true, side: DoubleSide }), K * 6);
    this.orbs = new InstancedMesh(new SphereGeometry(1, 14, 10), new MeshBasicMaterial({ color: 0xffffff }), K);
    for (const m of [this.stalks, this.nPetals, this.orbs]) m.frustumCulled = false;
    this.orbs.instanceMatrix.setUsage(DynamicDrawUsage);
    this.orbR = new Float32Array(K);
    this.orbCol = new Float32Array(K * 3);
    this.orbVis = new Float32Array(K).fill(1);
    this.haloPos = new Float32Array(K * 3);
    this.haloCol = new Float32Array(K * 4);
    this.haloSize = new Float32Array(K);
    const hg = new BufferGeometry();
    hg.setAttribute('position', new BufferAttribute(this.haloPos, 3).setUsage(DynamicDrawUsage));
    hg.setAttribute('aColor', new BufferAttribute(this.haloCol, 4).setUsage(DynamicDrawUsage));
    hg.setAttribute('aSize', new BufferAttribute(this.haloSize, 1).setUsage(DynamicDrawUsage));
    this.halos = new Points(hg, glowMaterial());
    this.halos.frustumCulled = false;
    this.halos.renderOrder = 18;
    this.group.add(this.stalks, this.nPetals, this.orbs, this.halos);

    // ---------------- the Lily Gate
    const gate = layout.gate;
    this.gateGroup.position.set(gate.x, gate.y, gate.z);
    this.gateGroup.rotation.y = gate.yaw;
    const R = gate.radius + 0.4;
    const ring = new Mesh(new TorusGeometry(R, 0.55, 8, 40), new MeshStandardMaterial({ color: 0x4f8f3a, roughness: 0.7 }));
    ring.castShadow = opts.shadows;
    this.gateGroup.add(ring);
    for (const sx of [-1, 1]) {
      const leg = new Mesh(new CylinderGeometry(0.5, 0.8, 9, 8), new MeshStandardMaterial({ color: 0x3f7a2e, roughness: 0.8 }));
      leg.position.set(sx * R * 0.72, -R * 0.72 - 3.6, 0);
      leg.castShadow = opts.shadows;
      this.gateGroup.add(leg);
    }
    const petalGeo = gatePetalGeo();
    const petalMat = new MeshStandardMaterial({ vertexColors: true, side: DoubleSide, roughness: 0.55, emissive: 0x331122, emissiveIntensity: 0.35 });
    for (let k = 0; k < 8; k++) {
      const m = new Mesh(petalGeo, petalMat);
      m.castShadow = opts.shadows;
      m.scale.set(7.2, 5, 8.5);
      this.gateGroup.add(m);
      this.gatePetals.push(m);
    }
    for (let k = 0; k < GATE_NEED; k++) {
      const pip = new Mesh(new SphereGeometry(0.55, 12, 8), new MeshBasicMaterial({ color: 0xffffff }));
      const a = Math.PI / 2 + (k - (GATE_NEED - 1) / 2) * 0.26;
      pip.position.set(Math.cos(a) * (R + 1.3), Math.sin(a) * (R + 1.3), 0);
      this.gateGroup.add(pip);
      this.gatePips.push(pip);
    }
    this.gateHalo = new Mesh(
      new TorusGeometry(R * 0.5, 0.16, 6, 40),
      new MeshBasicMaterial({ color: new Color(2.4, 1.6, 0.5), transparent: true, opacity: 0.8, depthWrite: false }),
    );
    this.gateHalo.position.z = -2.2;
    this.gateGroup.add(this.gateHalo);
    this.group.add(this.gateGroup);

    // ---------------- vines over the Old Root Path
    const root = track.branches[ROOT];
    const vp = makePoint();
    const vineMat = new MeshLambertMaterial({ vertexColors: true });
    const NV = 13;
    const order = Array.from({ length: NV }, (_, i) => i).sort(() => rng() - 0.5);
    const leafMs: { vine: number; t: number; m: Matrix4 }[] = [];
    for (let i = 0; i < NV; i++) {
      const b = 46 + (i * (root.path.length - 92)) / (NV - 1);
      root.path.at(b, vp);
      const ground = vp.y - FLY - 0.4;
      const side = i % 2 ? 1 : -1;
      const rise = 6 + rng() * 5;
      const along = (rng() - 0.5) * 6;
      const prof: [number, number, number][] = [
        [-8.2 * side, 0, 0], [-6 * side, rise * 0.7, along * 0.3], [-1.5 * side, rise, along * 0.6],
        [2.5 * side, rise * 0.72 - rng() * 2, along], [6 * side, 2 + rng() * 3, along * 0.6], [8.4 * side, 0, 0],
      ];
      const pts = prof.map(([u, v, a]) => new Vector3(vp.x - vp.tz * u + vp.tx * a, ground + v, vp.z + vp.tx * u + vp.tz * a));
      const curve = new CatmullRomCurve3(pts);
      const tube = new TubeGeometry(curve, 44, 0.3, 5, false);
      paintGrad(tube, 0x4a6a24, 0x6f9a33, 1, ground, ground + rise);
      const mesh = new Mesh(tube, vineMat);
      mesh.castShadow = opts.shadows;
      mesh.frustumCulled = false;
      this.group.add(mesh);
      this.vines.push({ mesh, order: order[i] / (NV - 1), indexCount: tube.index!.count });
      for (let k = 0; k < 8; k++) {
        const t = 0.08 + k * 0.115;
        const pos = curve.getPoint(t);
        const tan = curve.getTangent(t);
        const m = new Matrix4().compose(
          pos,
          new Quaternion().setFromEuler(new Euler(-0.9 + rng() * 0.5, Math.atan2(tan.x, tan.z) + (k % 2 ? 1.6 : -1.6), 0, 'YXZ')),
          new Vector3(1, 1, 1),
        );
        leafMs.push({ vine: i, t, m });
      }
    }
    this.vineLeafData = leafMs;
    this.vineLeaves = new InstancedMesh(lfGeo, leafMat, leafMs.length);
    this.vineLeaves.frustumCulled = false;
    this.vineLeaves.castShadow = opts.shadows;
    this.group.add(this.vineLeaves);

    // ---------------- spiderwebs
    const webTex = webTexture();
    this.webTear = new Float32Array(layout.webs.length);
    this.webBase = new Float32Array(layout.webs.length);
    for (const w of layout.webs) {
      const width = w.u1 - w.u0;
      const height = w.v1 - w.v0;
      const mesh = new Mesh(
        new PlaneGeometry(width, height),
        new MeshBasicMaterial({ map: webTex, transparent: true, opacity: 0.9, side: DoubleSide, depthWrite: false, color: new Color(1.5, 1.5, 1.6) }),
      );
      mesh.position.set(w.x, w.y, w.z);
      mesh.rotation.y = w.yaw;
      mesh.renderOrder = 12;
      this.group.add(mesh);
      this.webs.push(mesh);
      // anchor twigs
      const pt = track.main.at(w.s, makePoint());
      for (const u of [w.u0, w.u1]) {
        const h = w.v1 - w.v0 + 4 + (w.v0 + FLY);
        const twig = new Mesh(new CylinderGeometry(0.12, 0.2, h, 5), new MeshLambertMaterial({ color: 0x6b4a2c }));
        twig.position.set(pt.x - pt.tz * u, pt.y - FLY + h / 2 - 0.5, pt.z + pt.tx * u);
        twig.rotation.z = (u < 0 ? 1 : -1) * 0.04;
        twig.castShadow = opts.shadows;
        this.group.add(twig);
      }
    }
  }

  private addCulled(obj: Group, pts: { x: number; z: number }[], pad: number): void {
    let cx = 0;
    let cz = 0;
    for (const p of pts) { cx += p.x; cz += p.z; }
    cx /= pts.length;
    cz /= pts.length;
    let r = 0;
    for (const p of pts) r = Math.max(r, Math.hypot(p.x - cx, p.z - cz));
    obj.traverse((o) => { o.frustumCulled = false; });
    this.culled.push({ obj, x: cx, z: cz, r: r + pad });
    this.group.add(obj);
  }

  /** Re-pose the whole garden for a (possibly interpolated) generation. */
  apply(v: GardenVisual): void {
    const main = this.track.main;
    const L = this.track.length;
    const pt = makePoint();
    const lp = this.linePts;
    for (let i = 0; i < N_BINS; i++) {
      main.at(((i + 0.5) / N_BINS) * L, pt);
      lp[i * 3] = pt.x - pt.tz * v.lineU[i];
      lp[i * 3 + 1] = pt.y + v.lineV[i];
      lp[i * 3 + 2] = pt.z + pt.tx * v.lineU[i];
    }

    // ---- sunflowers: heads swing from the sun to the remembered racing line
    for (const rec of this.sun) {
      const f = rec.f;
      const w = f.dist < 48 ? bendWeight(v.traffic, f.bin, f.dist) : 0;
      const lx = lp[f.bin * 3];
      const ly = lp[f.bin * 3 + 1];
      const lz = lp[f.bin * 3 + 2];
      let hx = lx - f.x;
      let hz = lz - f.z;
      const hl = Math.hypot(hx, hz) || 1;
      hx /= hl;
      hz /= hl;
      const tx = lerp(Math.cos(f.leanYaw) * f.lean, hx * 0.2, w);
      const tz = lerp(Math.sin(f.leanYaw) * f.lean, hz * 0.2, w);
      const ang = Math.hypot(tx, tz);
      if (ang > 1e-5) QT.setFromAxisAngle(AXIS.set(tz, 0, -tx).normalize(), ang);
      else QT.identity();
      QS.multiplyQuaternions(QT, QY.setFromAxisAngle(UP, f.yaw));
      M.compose(P.set(f.x, f.y, f.z), QS, S.set(f.h, f.h, f.h));
      rec.stem.setMatrixAt(rec.i, M);
      for (let k = 0; k < 3; k++) {
        QL.setFromEuler(E.set(-0.3, k * 2.2 + 0.4, 0, 'YXZ'));
        ML.compose(HP.set(0, 0.3 + k * 0.17, 0), QL, S.setScalar(rec.leafLen / f.h));
        rec.leaf.setMatrixAt(rec.i * 3 + k, M2.multiplyMatrices(M, ML));
      }
      HP.set(0, f.h, 0).applyQuaternion(QT).add(P);
      F1.set(lx - HP.x, ly - HP.y, lz - HP.z).normalize();
      const e = w * w * (3 - 2 * w);
      F.copy(SUN_FACE).lerp(F1, e).normalize();
      M2.lookAt(F, ZERO, UP);
      QL.setFromRotationMatrix(M2);
      HP.addScaledVector(F, f.head * 0.12);
      M.compose(HP, QL, S.setScalar(f.head));
      rec.head.setMatrixAt(rec.i, M);
    }

    // ---- border blooms lean in toward the line
    for (const rec of this.blooms) {
      const f = rec.f;
      const w = bendWeight(v.traffic, f.bin, f.dist, 30, 11);
      let hx = lp[f.bin * 3] - f.x;
      let hz = lp[f.bin * 3 + 2] - f.z;
      const hl = Math.hypot(hx, hz) || 1;
      hx /= hl;
      hz /= hl;
      const tx = lerp(Math.cos(f.yaw * 3.1) * 0.07, hx * 0.5, w);
      const tz = lerp(Math.sin(f.yaw * 3.1) * 0.07, hz * 0.5, w);
      QT.setFromAxisAngle(AXIS.set(tz, 0, -tx).normalize(), Math.hypot(tx, tz));
      QS.multiplyQuaternions(QT, QY.setFromAxisAngle(UP, f.yaw));
      M.compose(P.set(f.x, f.y, f.z), QS, S.set(f.h, f.h, f.h));
      rec.mesh.setMatrixAt(rec.i, M);
    }
    for (const m of this.dirty) m.instanceMatrix.needsUpdate = true;

    // ---- wildflowers sprout along the remembered drift line
    for (const m of this.wildMeshes) m.userData.any = false;
    for (const rec of this.wilds) {
      const f = rec.f;
      const d = (f.u - v.lineU[f.bin]) / 4.6;
      const g = v.bloom[f.bin] * Math.exp(-d * d);
      const k = smoothstep(f.thresh - 0.12, f.thresh + 0.12, g);
      if (k > 0.001) rec.mesh.userData.any = true;
      QY.setFromAxisAngle(UP, f.yaw);
      M.compose(P.set(f.x, f.y, f.z), QY, S.setScalar(f.h * k));
      rec.mesh.setMatrixAt(rec.i, M);
    }
    for (const m of this.wildMeshes) {
      m.visible = !!m.userData.any;
      m.instanceMatrix.needsUpdate = true;
    }

    // ---- nectar plants show how tired or how lush they are
    const nodes = this.layout.nectar;
    for (let k = 0; k < nodes.length; k++) {
      const nd = nodes[k];
      const r = clamp(v.ripeness[k], -2, 2);
      const lush = Math.max(0, r) / 2;
      const tired = Math.max(0, -r) / 2;
      const ground = nd.y - nd.v - FLY - 0.3;
      const thick = 1 + lush * 0.7 - tired * 0.3;
      M.compose(P.set(nd.x, ground, nd.z), QY.identity(), S.set(thick, nd.y - ground - 0.8, thick));
      this.stalks.setMatrixAt(k, M);
      const tilt = r < 0 ? lerp(0.9, -0.85, tired) : lerp(0.9, 0.5, lush);
      const len = r < 0 ? lerp(1.9, 1.35, tired) : lerp(1.9, 2.8, lush);
      if (r < 0) C.setRGB(lerp(1, 0.5, tired), lerp(0.78, 0.46, tired), lerp(0.3, 0.36, tired));
      else C.setRGB(1, lerp(0.78, 0.42, lush), lerp(0.3, 0.74, lush));
      for (let j = 0; j < 6; j++) {
        QL.setFromEuler(E.set(-tilt, j * 1.0472 + k * 0.7, 0, 'YXZ'));
        M.compose(P.set(nd.x, nd.y - 0.75, nd.z), QL, S.setScalar(len));
        this.nPetals.setMatrixAt(k * 6 + j, M);
        this.nPetals.setColorAt(k * 6 + j, C);
      }
      this.orbR[k] = r < 0 ? lerp(0.62, 0.36, tired) : lerp(0.62, 0.98, lush);
      const glow = r < 0 ? lerp(2.4, 0.9, tired) : lerp(2.4, 3.4, lush);
      this.orbCol[k * 3] = glow;
      this.orbCol[k * 3 + 1] = glow * (r < 0 ? lerp(0.72, 0.8, tired) : lerp(0.72, 0.4, lush));
      this.orbCol[k * 3 + 2] = glow * (r < 0 ? lerp(0.16, 0.5, tired) : lerp(0.16, 0.78, lush));
      this.orbs.setColorAt(k, C.setRGB(this.orbCol[k * 3], this.orbCol[k * 3 + 1], this.orbCol[k * 3 + 2]));
    }
    this.stalks.instanceMatrix.needsUpdate = true;
    this.nPetals.instanceMatrix.needsUpdate = true;
    if (this.nPetals.instanceColor) this.nPetals.instanceColor.needsUpdate = true;
    if (this.orbs.instanceColor) this.orbs.instanceColor.needsUpdate = true;

    // ---- the Lily Gate's iris of petals
    this.gateOpenness = v.gate;
    const g = sat(v.gate);
    const theta = g < 0.667 ? g * 1.1 : lerp(0.733, 2.05, (g - 0.667) / 0.333);
    const R = this.layout.gate.radius + 0.4;
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2 + 0.2;
      const ix = -Math.cos(a);
      const iy = -Math.sin(a);
      const th = theta + (k % 2) * 0.06;
      // d: where the petal points; t: its width axis; n = d × t: its face normal
      F.set(ix * Math.cos(th), iy * Math.cos(th), Math.sin(th));
      F1.set(-Math.sin(a), Math.cos(a), 0);
      HP.crossVectors(F, F1);
      M.makeBasis(F1, HP, F);
      const m = this.gatePetals[k];
      m.quaternion.setFromRotationMatrix(M);
      m.position.set(Math.cos(a) * R, Math.sin(a) * R, (k % 2) * 0.35);
    }
    const lit = Math.round(g * GATE_NEED);
    this.gatePips.forEach((pip, k) => {
      (pip.material as MeshBasicMaterial).color.copy(k < lit ? C.setRGB(3, 2, 0.5) : C.setRGB(0.25, 0.3, 0.2));
    });

    // ---- vines
    const vines = sat(v.vines);
    const growth: number[] = [];
    this.vines.forEach((vn, i) => {
      const gr = sat((vines - vn.order * 0.55) / 0.45);
      growth[i] = gr;
      vn.mesh.visible = gr > 0.01;
      vn.mesh.geometry.setDrawRange(0, Math.floor((gr * vn.indexCount) / 6) * 6);
    });
    this.vineLeafData.forEach((ld, i) => {
      const k = sat((growth[ld.vine] - ld.t) * 6) * 2.3;
      M.copy(ld.m).scale(S.setScalar(k));
      this.vineLeaves.setMatrixAt(i, M);
    });
    this.vineLeaves.instanceMatrix.needsUpdate = true;

    // ---- webs
    for (let w = 0; w < this.webs.length; w++) {
      this.webBase[w] = v.webTorn[w];
      this.webTear[w] = 0;
    }
  }

  /** A web was just torn in the current race. */
  tearWeb(id: number): void {
    this.webTear[id] = 1;
  }

  /** Per-frame animation: orbs bob and respawn, the gate's hint ring pulses, webs flutter. */
  update(time: number, dt: number, sim: RaceSim | null, scale: number): void {
    const nodes = this.layout.nectar;
    for (let k = 0; k < nodes.length; k++) {
      const nd = nodes[k];
      const ready = !sim || sim.nodeReadyAt[k] <= sim.time;
      this.orbVis[k] += ((ready ? 1 : 0) - this.orbVis[k]) * damp(ready ? 4 : 16, dt);
      const vis = this.orbVis[k];
      const y = nd.y + Math.sin(time * 2 + k * 1.3) * 0.18;
      const r = this.orbR[k] * vis * (1 + 0.07 * Math.sin(time * 4 + k * 1.7));
      M.compose(P.set(nd.x, y, nd.z), QY.identity(), S.setScalar(Math.max(0.0001, r)));
      this.orbs.setMatrixAt(k, M);
      this.haloPos[k * 3] = nd.x;
      this.haloPos[k * 3 + 1] = y;
      this.haloPos[k * 3 + 2] = nd.z;
      this.haloSize[k] = r * 7.5;
      this.haloCol[k * 4] = this.orbCol[k * 3] * 0.5;
      this.haloCol[k * 4 + 1] = this.orbCol[k * 3 + 1] * 0.5;
      this.haloCol[k * 4 + 2] = this.orbCol[k * 3 + 2] * 0.5;
      this.haloCol[k * 4 + 3] = 0.5 * vis;
    }
    this.orbs.instanceMatrix.needsUpdate = true;
    const hg = this.halos.geometry;
    hg.attributes.position.needsUpdate = true;
    hg.attributes.aColor.needsUpdate = true;
    hg.attributes.aSize.needsUpdate = true;
    (this.halos.material as ReturnType<typeof glowMaterial>).uniforms.uScale.value = scale;

    const closed = this.gateOpenness < 0.999;
    this.gateHalo.visible = closed;
    if (closed) {
      const s = 1 + 0.18 * Math.sin(time * 3);
      this.gateHalo.scale.set(s, s, 1);
      (this.gateHalo.material as MeshBasicMaterial).opacity = 0.45 + 0.35 * Math.sin(time * 3);
    }

    for (let w = 0; w < this.webs.length; w++) {
      const torn = Math.max(this.webBase[w], this.webTear[w]);
      const mesh = this.webs[w];
      const mat = mesh.material as MeshBasicMaterial;
      const target = 0.9 * (1 - torn);
      mat.opacity += (target - mat.opacity) * damp(7, dt);
      mesh.visible = mat.opacity > 0.02;
      mesh.scale.y = 1 - 0.35 * (1 - mat.opacity / 0.9) + Math.sin(time * 1.7 + w) * 0.012;
    }
  }

  /** World position of nectar node k's orb (for pickup effects). */
  nodePos(k: number, out: Vector3): Vector3 {
    const nd = this.layout.nectar[k];
    return out.set(nd.x, nd.y, nd.z);
  }
}

/** A spiderweb drawn once onto a canvas: spokes, sagging rings, dew. */
function webTexture(): CanvasTexture {
  const n = 512;
  const cv = document.createElement('canvas');
  cv.width = n;
  cv.height = n;
  const g = cv.getContext('2d')!;
  g.clearRect(0, 0, n, n);
  const cx = n * 0.5;
  const cy = n * 0.47;
  const spokes = 18;
  const rad = (a: number): number => {
    // distance from centre to the canvas edge along angle a
    const dx = Math.cos(a);
    const dy = Math.sin(a);
    const tx = dx > 0 ? (n - cx) / dx : dx < 0 ? -cx / dx : Infinity;
    const ty = dy > 0 ? (n - cy) / dy : dy < 0 ? -cy / dy : Infinity;
    return Math.min(tx, ty);
  };
  g.strokeStyle = 'rgba(255,255,255,0.95)';
  g.lineCap = 'round';
  g.shadowColor = 'rgba(190,230,255,0.9)';
  g.shadowBlur = 6;
  g.lineWidth = 2.6;
  for (let i = 0; i < spokes; i++) {
    const a = (i / spokes) * Math.PI * 2 + 0.11;
    g.beginPath();
    g.moveTo(cx, cy);
    g.lineTo(cx + Math.cos(a) * rad(a), cy + Math.sin(a) * rad(a));
    g.stroke();
  }
  g.lineWidth = 1.7;
  for (let ring = 1; ring <= 11; ring++) {
    const f = Math.pow(ring / 11.5, 1.15);
    g.beginPath();
    for (let i = 0; i <= spokes; i++) {
      const a0 = ((i - 1) / spokes) * Math.PI * 2 + 0.11;
      const a1 = (i / spokes) * Math.PI * 2 + 0.11;
      const x1 = cx + Math.cos(a1) * rad(a1) * f;
      const y1 = cy + Math.sin(a1) * rad(a1) * f;
      if (i === 0) { g.moveTo(x1, y1); continue; }
      const x0 = cx + Math.cos(a0) * rad(a0) * f;
      const y0 = cy + Math.sin(a0) * rad(a0) * f;
      // each strand sags toward the hub
      const mx = (x0 + x1) / 2 + (cx - (x0 + x1) / 2) * 0.09;
      const my = (y0 + y1) / 2 + (cy - (y0 + y1) / 2) * 0.09;
      g.quadraticCurveTo(mx, my, x1, y1);
    }
    g.stroke();
  }
  g.shadowBlur = 8;
  g.fillStyle = 'rgba(255,255,255,1)';
  for (let i = 0; i < 90; i++) {
    const a = (Math.floor(hash2(i, 3) * spokes) / spokes) * Math.PI * 2 + 0.11;
    const f = 0.12 + hash2(i, 9) * 0.85;
    g.beginPath();
    g.arc(cx + Math.cos(a) * rad(a) * f, cy + Math.sin(a) * rad(a) * f, 1.5 + hash2(i, 5) * 2.4, 0, Math.PI * 2);
    g.fill();
  }
  return new CanvasTexture(cv);
}
