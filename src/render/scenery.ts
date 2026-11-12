/** Static scenery: sky, light, terrain, pond, grass, props, arches, wind tunnels. */
import {
  AdditiveBlending, BackSide, BufferGeometry, CanvasTexture, CatmullRomCurve3, CircleGeometry, Color, CylinderGeometry,
  DirectionalLight, DoubleSide, Group, HemisphereLight, IcosahedronGeometry, InstancedMesh, Matrix4, Mesh,
  MeshBasicMaterial, MeshLambertMaterial, MeshStandardMaterial, Object3D, PlaneGeometry, Quaternion, RepeatWrapping,
  SRGBColorSpace, ShaderMaterial, SphereGeometry, TorusGeometry, TubeGeometry, UniformsLib, UniformsUtils, Vector3,
} from 'three';
import { CHECKPOINTS, FLY, ROOT, SECTORS, SUN } from '../core/config';
import { hash2, mulberry32 } from '../core/math';
import type { Flora } from '../world/flora';
import type { Layout } from '../world/layout';
import { Terrain, WORLD } from '../world/terrain';
import { POND, Track, makePoint } from '../world/track';
import { addSway } from './fx';
import { grassTuftGeo, lilyPadGeo, lotusGeo, merge, mushroomGeo, paint, paintFn, paintGrad, pebbleGeo, place } from './geo';

export const SUN_DIR = new Vector3(SUN.x, SUN.y, SUN.z).normalize();
export const FOG_COLOR = 0xdcefd2;

const NOISE_GLSL = /* glsl */ `
float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1,0)), f.x), mix(hash(i + vec2(0,1)), hash(i + vec2(1,1)), f.x), f.y); }
float fbm(vec2 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 4; i++){ s += noise(p) * a; p = p * 2.03 + 11.7; a *= 0.5; } return s; }
`;

export interface Cullable { obj: Object3D; x: number; z: number; r: number }

export class Scenery {
  readonly group = new Group();
  readonly sun: DirectionalLight;
  readonly hemi: HemisphereLight;
  readonly culled: Cullable[] = [];
  private readonly sky: Mesh;
  private readonly skyMat: ShaderMaterial;
  private readonly waterMat: ShaderMaterial;
  private readonly rings: InstancedMesh;
  private readonly ringBase: Matrix4[] = [];
  private readonly lanterns: InstancedMesh;
  private readonly lanternArch: number[] = [];
  private nextArch = -1;
  private readonly m = new Matrix4();
  private readonly c = new Color();

  constructor(track: Track, layout: Layout, terrain: Terrain, flora: Flora, opts: { texSize: number; shadows: boolean }) {
    // ---- light
    this.hemi = new HemisphereLight(0xcfe9ff, 0x7c9a52, 1.15);
    this.sun = new DirectionalLight(0xfff1d6, 2.7);
    this.sun.castShadow = opts.shadows;
    const sc = this.sun.shadow.camera;
    sc.left = -95; sc.right = 95; sc.top = 95; sc.bottom = -95; sc.near = 10; sc.far = 520;
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.5;
    this.group.add(this.hemi, this.sun, this.sun.target);

    // ---- sky dome
    this.skyMat = new ShaderMaterial({
      side: BackSide, depthWrite: false, fog: false,
      uniforms: {
        uSun: { value: SUN_DIR }, uTime: { value: 0 },
        uTop: { value: new Color(0x2b7fdc) }, uMid: { value: new Color(0x8fd0f5) },
        uHor: { value: new Color(0xfff0cf) }, uFog: { value: new Color(FOG_COLOR) },
      },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main(){ vDir = position; vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_Position = p.xyww; }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uSun, uTop, uMid, uHor, uFog; uniform float uTime; varying vec3 vDir;
        ${NOISE_GLSL}
        void main(){
          vec3 d = normalize(vDir);
          float h = max(d.y, 0.0);
          vec3 col = mix(uHor, uMid, smoothstep(0.0, 0.2, h));
          col = mix(col, uTop, smoothstep(0.12, 0.8, h));
          float sd = max(dot(d, uSun), 0.0);
          col += vec3(1.0, 0.82, 0.5) * pow(sd, 6.0) * 0.28;
          col += vec3(1.0, 0.95, 0.8) * smoothstep(0.9992, 0.9997, sd) * 5.0;
          vec2 uv = d.xz / (d.y + 0.4) * 1.3 + vec2(uTime * 0.006, 0.0);
          float n = fbm(uv * 1.6);
          float cl = smoothstep(0.5, 0.78, n) * smoothstep(0.03, 0.3, d.y);
          vec3 cloud = mix(vec3(1.0, 0.93, 0.85), vec3(1.0), smoothstep(0.5, 0.9, n));
          col = mix(col, cloud, cl * 0.9);
          col = mix(uFog, col, smoothstep(-0.02, 0.07, d.y));
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    this.sky = new Mesh(new SphereGeometry(900, 32, 16), this.skyMat);
    this.sky.frustumCulled = false;
    this.sky.renderOrder = -10;
    this.group.add(this.sky);

    // ---- terrain
    const W = WORLD.maxX - WORLD.minX;
    const D = WORLD.maxZ - WORLD.minZ;
    const segX = 230;
    const segZ = Math.round((segX * D) / W);
    const tg = new PlaneGeometry(W, D, segX, segZ);
    tg.rotateX(-Math.PI / 2);
    tg.translate((WORLD.minX + WORLD.maxX) / 2, 0, (WORLD.minZ + WORLD.maxZ) / 2);
    const tp = tg.attributes.position;
    for (let i = 0; i < tp.count; i++) tp.setY(i, terrain.heightAt(tp.getX(i), tp.getZ(i)));
    tg.computeVertexNormals();
    const map = this.paintGround(track, opts.texSize);
    const detail = this.detailTexture();
    const tm = new MeshStandardMaterial({ map, roughness: 0.96, metalness: 0 });
    tm.onBeforeCompile = (shader) => {
      shader.uniforms.uDetail = { value: detail };
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform sampler2D uDetail;')
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
           float dt1 = texture2D( uDetail, vMapUv * vec2( 190.0, 132.0 ) ).r;
           float dt2 = texture2D( uDetail, vMapUv * vec2( 37.0, 26.0 ) ).r;
           diffuseColor.rgb *= 0.78 + 0.3 * dt1 + 0.16 * dt2;`,
        );
    };
    const ground = new Mesh(tg, tm);
    ground.receiveShadow = true;
    this.group.add(ground);
    const skirt = new Mesh(new CircleGeometry(2600, 40), new MeshLambertMaterial({ color: 0x5f9c45 }));
    skirt.rotation.x = -Math.PI / 2;
    skirt.position.x = (WORLD.minX + WORLD.maxX) / 2;
    skirt.position.z = (WORLD.minZ + WORLD.maxZ) / 2;
    skirt.renderOrder = -5;
    this.group.add(skirt);
    skirt.position.y = -14;

    // ---- distant hedge silhouettes
    const hedgeGeo = new IcosahedronGeometry(1, 1);
    const hedge = new InstancedMesh(hedgeGeo, new MeshLambertMaterial({ color: 0x4d8f4f }), 54);
    const rng = mulberry32(77);
    const q = new Quaternion();
    const cx = (WORLD.minX + WORLD.maxX) / 2;
    const cz = (WORLD.minZ + WORLD.maxZ) / 2;
    for (let i = 0; i < 54; i++) {
      const a = (i / 54) * Math.PI * 2 + rng() * 0.1;
      const rx = W * 0.56 + rng() * 60;
      const rz = D * 0.62 + rng() * 60;
      const s = 50 + rng() * 55;
      this.m.compose(new Vector3(cx + Math.cos(a) * rx, 8 + rng() * 10, cz + Math.sin(a) * rz), q, new Vector3(s * 1.5, s, s * 1.5));
      hedge.setMatrixAt(i, this.m);
    }
    hedge.frustumCulled = false;
    this.group.add(hedge);

    // ---- pond
    this.waterMat = new ShaderMaterial({
      transparent: true, fog: true,
      uniforms: UniformsUtils.merge([UniformsLib.fog, {
        uTime: { value: 0 }, uSun: { value: SUN_DIR }, uDeep: { value: new Color(0x1f6f78) },
        uShallow: { value: new Color(0x58c7c0) }, uSky: { value: new Color(0xbfe8ff) }, uR: { value: POND.r + 9 },
      }]),
      vertexShader: /* glsl */ `
        #include <fog_pars_vertex>
        varying vec3 vW; varying vec2 vL;
        void main(){ vL = position.xy; vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz;
          vec4 mvPosition = viewMatrix * w; gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }`,
      fragmentShader: /* glsl */ `
        #include <fog_pars_fragment>
        uniform float uTime, uR; uniform vec3 uSun, uDeep, uShallow, uSky; varying vec3 vW; varying vec2 vL;
        ${NOISE_GLSL}
        void main(){
          vec2 p = vW.xz * 0.22;
          float e = 0.35;
          float h0 = fbm(p + vec2(uTime * 0.25, uTime * 0.18));
          float hx = fbm(p + vec2(e, 0.0) + vec2(uTime * 0.25, uTime * 0.18));
          float hz = fbm(p + vec2(0.0, e) + vec2(uTime * 0.25, uTime * 0.18));
          vec3 n = normalize(vec3((h0 - hx) * 1.6, 1.0, (h0 - hz) * 1.6));
          vec3 v = normalize(cameraPosition - vW);
          float fres = pow(1.0 - max(dot(v, n), 0.0), 3.0);
          float r = length(vL) / uR;
          vec3 col = mix(uShallow, uDeep, smoothstep(0.75, 0.2, r));
          col = mix(col, uSky, fres * 0.75 + 0.08);
          float spec = pow(max(dot(reflect(-uSun, n), v), 0.0), 90.0);
          col += vec3(1.0, 0.95, 0.8) * spec * 2.5;
          col += vec3(1.0) * smoothstep(0.62, 0.66, noise(p * 6.0 + uTime * 0.6)) * 0.12;
          gl_FragColor = vec4(col, 0.9);
          #include <fog_fragment>
        }`,
    });
    const water = new Mesh(new CircleGeometry(POND.r + 9, 40), this.waterMat);
    water.rotation.x = -Math.PI / 2;
    water.position.set(POND.x, POND.level, POND.z);
    this.group.add(water);

    const pads = new InstancedMesh(lilyPadGeo(), new MeshLambertMaterial({ vertexColors: true }), flora.pads.length);
    const lotusCount = flora.pads.filter((p) => p.kind === 1).length;
    const lotus = new InstancedMesh(lotusGeo(), new MeshLambertMaterial({ vertexColors: true, side: DoubleSide }), Math.max(1, lotusCount));
    lotus.count = lotusCount;
    let li = 0;
    const up = new Vector3(0, 1, 0);
    flora.pads.forEach((p, i) => {
      q.setFromAxisAngle(up, p.yaw);
      this.m.compose(new Vector3(p.x, p.y, p.z), q, new Vector3(p.s, 1, p.s));
      pads.setMatrixAt(i, this.m);
      if (p.kind === 1) {
        this.m.compose(new Vector3(p.x, p.y, p.z), q, new Vector3(p.s * 0.75, p.s * 0.75, p.s * 0.75));
        lotus.setMatrixAt(li++, this.m);
      }
    });
    pads.receiveShadow = true;
    this.group.add(pads, lotus);

    // ---- grass, chunked by lap sector so whole stretches cull at once
    const grassGeo = grassTuftGeo();
    const grassMat = addSway(new MeshLambertMaterial({ vertexColors: true, side: DoubleSide }), 0.06, 0.55);
    const bySector: number[][] = Array.from({ length: SECTORS }, () => []);
    flora.tufts.forEach((t, i) => bySector[t.sector].push(i));
    const s3 = new Vector3();
    const p3 = new Vector3();
    for (const list of bySector) {
      if (!list.length) continue;
      const mesh = new InstancedMesh(grassGeo, grassMat, list.length);
      list.forEach((ti, k) => {
        const t = flora.tufts[ti];
        q.setFromAxisAngle(up, t.yaw);
        this.m.compose(p3.set(t.x, t.y, t.z), q, s3.set(t.h * 1.15, t.h, t.h * 1.15));
        mesh.setMatrixAt(k, this.m);
        mesh.setColorAt(k, this.c.setRGB(0.82 + t.tint * 0.36, 0.92 + t.tint * 0.14, 0.72 + (1 - t.tint) * 0.3));
      });
      mesh.receiveShadow = true;
      this.addCulled(mesh, list.map((ti) => flora.tufts[ti]));
    }

    // ---- mushrooms and pebbles
    const mush = new InstancedMesh(mushroomGeo(), new MeshLambertMaterial({ vertexColors: true, side: DoubleSide }), flora.mushrooms.length);
    flora.mushrooms.forEach((p, i) => {
      q.setFromAxisAngle(up, p.yaw);
      this.m.compose(p3.set(p.x, p.y, p.z), q, s3.set(p.s, p.s * (0.9 + p.kind * 0.5), p.s));
      mush.setMatrixAt(i, this.m);
      mush.setColorAt(i, p.kind ? this.c.setRGB(0.75, 0.85, 1.25) : this.c.setRGB(1, 1, 1));
    });
    mush.castShadow = true;
    mush.receiveShadow = true;
    mush.frustumCulled = false;
    const peb = new InstancedMesh(pebbleGeo(), new MeshLambertMaterial({ vertexColors: true }), flora.pebbles.length);
    flora.pebbles.forEach((p, i) => {
      q.setFromAxisAngle(up, p.yaw);
      this.m.compose(p3.set(p.x, p.y, p.z), q, s3.set(p.s, p.s, p.s * 1.3));
      peb.setMatrixAt(i, this.m);
    });
    peb.receiveShadow = true;
    peb.frustumCulled = false;
    this.group.add(mush, peb);

    // ---- hollow log on the Old Root Path
    {
      const br = track.branches[ROOT];
      const pp = br.path.at(br.path.length * 0.5, makePoint());
      const lg = new CylinderGeometry(9.6, 10.4, 46, 18, 4, true);
      const bark = new Color(0x6b4a2c);
      const bark2 = new Color(0x8a6238);
      const moss = new Color(0x5b8a36);
      paintFn(lg, (x, y, z, out) => {
        const a = Math.atan2(z, x);
        const k = hash2(Math.round(a * 14), Math.round(y * 0.6));
        out.copy(bark).lerp(bark2, k);
        if (z > 5 && hash2(Math.round(a * 9 + 3), Math.round(y * 0.3)) > 0.45) out.lerp(moss, 0.75);
      });
      const log = new Mesh(lg, new MeshLambertMaterial({ vertexColors: true, side: DoubleSide }));
      log.position.set(pp.x, pp.y + 0.8, pp.z);
      log.rotation.set(Math.PI / 2, 0, 0);
      const holder = new Group();
      holder.position.copy(log.position);
      log.position.set(0, 0, 0);
      holder.rotation.y = Math.atan2(pp.tx, pp.tz);
      holder.add(log);
      log.castShadow = true;
      log.receiveShadow = true;
      this.group.add(holder);
    }

    // ---- checkpoint arches (index 0..6) and the finish arch (index 7)
    const archParts: BufferGeometry[] = [];
    const lanternPos: Vector3[] = [];
    const pt = makePoint();
    const stations = [...track.checkpoints, 0];
    stations.forEach((s, ai) => {
      track.main.at(s, pt);
      const finish = ai === CHECKPOINTS - 1;
      const ground = pt.y - FLY;
      const halfW = 12.6;
      const top = finish ? 19 : 17;
      const pts: Vector3[] = [];
      for (let k = 0; k <= 8; k++) {
        const a = (k / 8) * Math.PI;
        const u = -Math.cos(a) * halfW;
        const v = Math.sin(a) * top - 1;
        pts.push(new Vector3(pt.x - pt.tz * u, ground + v, pt.z + pt.tx * u));
      }
      const curve = new CatmullRomCurve3(pts);
      const tube = new TubeGeometry(curve, 28, finish ? 0.62 : 0.46, 6, false);
      archParts.push(paintGrad(tube, 0x5a7a2a, finish ? 0xc98a2a : 0x7aa838, 1, ground, ground + top));
      // a second, thinner vine twisting around the first
      const pts2 = pts.map((p, k) => p.clone().add(new Vector3(Math.sin(k * 1.9) * 0.9, Math.cos(k * 1.3) * 0.5, Math.cos(k * 1.9) * 0.9)));
      archParts.push(paintGrad(new TubeGeometry(new CatmullRomCurve3(pts2), 28, 0.2, 5, false), 0x4f8a2b, 0x8fc04a, 1, ground, ground + top));
      const n = finish ? 9 : 5;
      for (let k = 1; k <= n; k++) {
        const p = curve.getPoint(k / (n + 1));
        const drop = 1.1 + (k % 2) * 0.7;
        const thread = new CylinderGeometry(0.035, 0.035, drop, 4);
        place(thread, p.x, p.y - drop / 2, p.z);
        archParts.push(paint(thread, 0x4f6a2a));
        lanternPos.push(new Vector3(p.x, p.y - drop - 0.45, p.z));
        this.lanternArch.push(ai);
      }
      if (finish) {
        // petal bunting
        const cols = [0xff6fb5, 0xffd23a, 0x7fe0ff, 0xb890ff, 0xff8a4a];
        for (let k = 0; k < 22; k++) {
          const p = curve.getPoint(0.2 + (k / 21) * 0.6);
          const flag = new ConeLike(0.75, 1.5);
          place(flag.geo, p.x, p.y - 0.5, p.z, 0, Math.atan2(pt.tx, pt.tz), 0);
          archParts.push(paint(flag.geo, cols[k % cols.length]));
        }
      }
    });
    const arches = new Mesh(merge(archParts), new MeshLambertMaterial({ vertexColors: true, side: DoubleSide }));
    arches.castShadow = true;
    arches.frustumCulled = false;
    this.group.add(arches);
    this.lanterns = new InstancedMesh(new SphereGeometry(0.5, 10, 8), new MeshBasicMaterial({ color: 0xffffff }), lanternPos.length);
    lanternPos.forEach((p, i) => {
      this.m.makeTranslation(p.x, p.y, p.z);
      this.lanterns.setMatrixAt(i, this.m);
    });
    this.lanterns.frustumCulled = false;
    this.group.add(this.lanterns);
    this.setNextArch(0);

    // ---- wind tunnel rings
    const ringGeo = new TorusGeometry(1, 0.03, 6, 40);
    const ringCount = layout.winds.reduce((n, t) => n + Math.floor((t.s1 - t.s0) / 8) + 1, 0);
    this.rings = new InstancedMesh(ringGeo, new MeshBasicMaterial({
      color: new Color(0.55, 0.95, 1.3), transparent: true, opacity: 0.55, blending: AdditiveBlending, depthWrite: false,
    }), ringCount);
    let ri = 0;
    const wp = { x: 0, y: 0, z: 0 };
    for (const t of layout.winds) {
      for (let s = t.s0; s <= t.s1 + 0.01; s += 8) {
        track.main.at(s, pt);
        track.main.toWorld(s, t.u, t.v, wp);
        q.setFromAxisAngle(up, Math.atan2(pt.tx, pt.tz));
        const base = new Matrix4().compose(new Vector3(wp.x, wp.y, wp.z), q, new Vector3(t.r, t.r, t.r));
        this.ringBase.push(base);
        this.rings.setMatrixAt(ri++, base);
      }
    }
    this.rings.frustumCulled = false;
    this.group.add(this.rings);
  }

  private addCulled(obj: Object3D, pts: { x: number; z: number }[]): void {
    let cx = 0;
    let cz = 0;
    for (const p of pts) { cx += p.x; cz += p.z; }
    cx /= pts.length;
    cz /= pts.length;
    let r = 0;
    for (const p of pts) r = Math.max(r, Math.hypot(p.x - cx, p.z - cz));
    obj.frustumCulled = false;
    this.culled.push({ obj, x: cx, z: cz, r: r + 12 });
    this.group.add(obj);
  }

  /** Which arch is the next target (0..7)? It glows gold; the rest idle. */
  setNextArch(index: number): void {
    if (index === this.nextArch) return;
    this.nextArch = index;
    for (let i = 0; i < this.lanternArch.length; i++) {
      const a = this.lanternArch[i];
      if (a === index) this.c.setRGB(3.2, 2.2, 0.5);
      else if (a === CHECKPOINTS - 1) this.c.setRGB(1.5, 1.1, 0.75);
      else this.c.setRGB(0.55, 1.0, 0.75);
      this.lanterns.setColorAt(i, this.c);
    }
    if (this.lanterns.instanceColor) this.lanterns.instanceColor.needsUpdate = true;
  }

  update(time: number, cam: Vector3, focus: Vector3): void {
    this.skyMat.uniforms.uTime.value = time;
    this.waterMat.uniforms.uTime.value = time;
    this.sky.position.copy(cam);
    // Shadow frustum follows the action, snapped so the shadow texels do not swim.
    const snap = 6;
    const fx = Math.round(focus.x / snap) * snap;
    const fz = Math.round(focus.z / snap) * snap;
    this.sun.target.position.set(fx, focus.y, fz);
    this.sun.position.set(fx + SUN_DIR.x * 260, focus.y + SUN_DIR.y * 260, fz + SUN_DIR.z * 260);
    for (let i = 0; i < this.ringBase.length; i++) {
      const k = 1 + 0.1 * Math.sin(time * 5 - i * 0.9);
      this.m.copy(this.ringBase[i]).scale(V1.set(k, k, k));
      this.rings.setMatrixAt(i, this.m);
    }
    this.rings.instanceMatrix.needsUpdate = true;
  }

  // -------------------------------------------------------------------------
  // Ground painting: one big canvas texture, drawn from the track splines.
  // -------------------------------------------------------------------------
  private paintGround(track: Track, size: number): CanvasTexture {
    const W = WORLD.maxX - WORLD.minX;
    const D = WORLD.maxZ - WORLD.minZ;
    const cw = size;
    const ch = Math.round((size * D) / W);
    const cv = document.createElement('canvas');
    cv.width = cw;
    cv.height = ch;
    const g = cv.getContext('2d')!;
    const k = cw / W;
    const X = (x: number): number => (x - WORLD.minX) * k;
    const Z = (z: number): number => (z - WORLD.minZ) * k;
    const rng = mulberry32(4242);

    g.fillStyle = '#5a9c3e';
    g.fillRect(0, 0, cw, ch);
    const greens = ['#69ad46', '#4c8f37', '#7aba4f', '#437f33', '#86bf55', '#95c95e', '#3f7a35', '#6fae3e'];
    for (let i = 0; i < 5200; i++) {
      g.globalAlpha = 0.06 + rng() * 0.16;
      g.fillStyle = greens[Math.floor(rng() * greens.length)];
      g.beginPath();
      g.ellipse(rng() * cw, rng() * ch, (3 + rng() * 26) * k, (3 + rng() * 18) * k, rng() * 3, 0, Math.PI * 2);
      g.fill();
    }
    g.globalAlpha = 1;

    const trace = (path: Track['main'], from = 0, to = path.count): void => {
      g.beginPath();
      for (let i = from; i <= to; i += 2) {
        const j = Math.min(i, path.count);
        if (i === from) g.moveTo(X(path.px[j]), Z(path.pz[j]));
        else g.lineTo(X(path.px[j]), Z(path.pz[j]));
      }
      if (path.closed) g.closePath();
    };
    const stroke = (w: number, color: string, alpha = 1): void => {
      g.globalAlpha = alpha;
      g.lineWidth = w * k;
      g.strokeStyle = color;
      g.stroke();
      g.globalAlpha = 1;
    };
    g.lineJoin = 'round';
    g.lineCap = 'round';

    // Branch paths first, so the main lap paints over the junctions.
    const root = track.branches[ROOT].path;
    trace(root);
    stroke(15, '#3c6f2c', 0.6);
    stroke(11.6, '#7a5c38');
    stroke(9.4, '#a07c4e');
    stroke(5, '#b08a58', 0.6);
    const lily = track.branches[1].path;
    trace(lily);
    stroke(13, '#b9b27a', 0.55);

    trace(track.main);
    g.shadowColor = 'rgba(30,60,20,0.55)';
    g.shadowBlur = 5 * k;
    stroke(25.5, '#3f7a2e', 0.75);
    g.shadowBlur = 0;
    stroke(21, '#a8894f');
    stroke(19.2, '#d9c088');
    stroke(13, '#e6d19c', 0.55);
    stroke(6, '#efdcae', 0.4);

    // Speckle the path: fallen petals, pollen, pebbles.
    const pt = makePoint();
    const petals = ['#ffffff', '#ffd1e8', '#ffe07a', '#d7f5a8', '#ffc59a', '#c9b7ff'];
    for (let i = 0; i < 9000; i++) {
      const s = rng() * track.length;
      const u = (rng() * 2 - 1) * 9.6;
      track.main.at(s, pt);
      const x = pt.x - pt.tz * u;
      const z = pt.z + pt.tx * u;
      const pebble = rng() < 0.45;
      g.globalAlpha = pebble ? 0.35 : 0.75;
      g.fillStyle = pebble ? (rng() < 0.5 ? '#9a8558' : '#c2a970') : petals[Math.floor(rng() * petals.length)];
      g.beginPath();
      g.ellipse(X(x), Z(z), (0.12 + rng() * 0.3) * k, (0.08 + rng() * 0.2) * k, rng() * 3, 0, Math.PI * 2);
      g.fill();
    }
    g.globalAlpha = 1;

    // Pollen centre line.
    trace(track.main);
    g.setLineDash([1.6 * k, 6.5 * k]);
    g.lineCap = 'butt';
    stroke(0.8, '#fff3c4', 0.9);
    g.setLineDash([]);

    // Start/finish chequer made of petals.
    track.main.at(0, pt);
    g.save();
    g.translate(X(pt.x), Z(pt.z));
    g.rotate(Math.atan2(pt.tz, pt.tx));
    const cell = 1.45 * k;
    for (let i = -7; i < 7; i++) {
      for (let j = 0; j < 3; j++) {
        g.fillStyle = (i + j) % 2 === 0 ? '#fffaf0' : '#4a3520';
        g.fillRect((j - 1.5) * cell, i * cell, cell, cell);
      }
    }
    g.restore();

    // Pond: sandy shore, then water-dark bed.
    const pg = g.createRadialGradient(X(POND.x), Z(POND.z), POND.r * 0.5 * k, X(POND.x), Z(POND.z), (POND.r + 8) * k);
    pg.addColorStop(0, 'rgba(42,110,105,1)');
    pg.addColorStop(0.62, 'rgba(60,140,125,1)');
    pg.addColorStop(0.8, 'rgba(214,200,140,0.95)');
    pg.addColorStop(1, 'rgba(214,200,140,0)');
    g.fillStyle = pg;
    g.beginPath();
    g.arc(X(POND.x), Z(POND.z), (POND.r + 8) * k, 0, Math.PI * 2);
    g.fill();

    const tex = new CanvasTexture(cv);
    tex.colorSpace = SRGBColorSpace;
    tex.anisotropy = 8;
    return tex;
  }

  private detailTexture(): CanvasTexture {
    const n = 256;
    const cv = document.createElement('canvas');
    cv.width = n;
    cv.height = n;
    const g = cv.getContext('2d')!;
    const img = g.createImageData(n, n);
    const rng = mulberry32(99);
    for (let i = 0; i < n * n; i++) {
      const v = 90 + rng() * 150;
      img.data[i * 4] = v;
      img.data[i * 4 + 1] = v;
      img.data[i * 4 + 2] = v;
      img.data[i * 4 + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    // soften into blotchy grain
    g.globalAlpha = 0.5;
    g.filter = 'blur(1.2px)';
    g.drawImage(cv, 0, 0);
    const tex = new CanvasTexture(cv);
    tex.wrapS = RepeatWrapping;
    tex.wrapT = RepeatWrapping;
    return tex;
  }
}

const V1 = new Vector3();

/** A small downward-pointing bunting flag. */
class ConeLike {
  geo: BufferGeometry;
  constructor(w: number, h: number) {
    const g = new PlaneGeometry(w, h, 1, 1);
    const p = g.attributes.position;
    // pinch the bottom edge into a point
    for (let i = 0; i < p.count; i++) if (p.getY(i) < 0) p.setX(i, 0);
    g.translate(0, -h / 2, 0);
    g.computeVertexNormals();
    this.geo = g;
  }
}
