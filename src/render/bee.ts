/** The bumblebee: fully procedural, expressive, and reusable as a translucent ghost. */
import {
  CatmullRomCurve3, CircleGeometry, Color, ConeGeometry, CylinderGeometry, DoubleSide, Group, Material, Mesh,
  MeshBasicMaterial, MeshStandardMaterial, ShaderMaterial, SphereGeometry, TorusGeometry, TubeGeometry, Vector3,
} from 'three';
import { damp } from '../core/math';
import { paintFn } from './geo';

export interface BeeMood {
  /** 0..1 */
  speed: number;
  boost: number;
  drift: number;
  /** -1..1 */
  steer: number;
  stunned: boolean;
  happy: number;
}
export const calmMood = (): BeeMood => ({ speed: 0, boost: 0, drift: 0, steer: 0, stunned: false, happy: 0 });

/** Glassy rim-lit material for ghosts: bright at the silhouette, clear in the middle. */
export function ghostMaterial(color: number): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true, depthWrite: false, fog: false,
    uniforms: { uColor: { value: new Color(color) }, uAlpha: { value: 1 } },
    vertexShader: /* glsl */ `
      varying vec3 vN; varying vec3 vV;
      void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv; }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform float uAlpha; varying vec3 vN; varying vec3 vV;
      void main(){ float rim = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 1.8);
        gl_FragColor = vec4(uColor * (0.5 + rim * 2.4), (0.2 + rim * 0.75) * uAlpha); }`,
  });
}

export class BeeModel {
  /** Place and orient this. Forward is +Z. */
  readonly root = new Group();
  readonly ghostMat: ShaderMaterial | null = null;
  private readonly body = new Group();
  private readonly wings: Group[] = [];
  private readonly wingMat: Material;
  private readonly eyes: Mesh[] = [];
  private readonly pupils: Mesh[] = [];
  private readonly antennae: Group[] = [];
  private readonly legs: Mesh[] = [];
  private readonly smile: Mesh;
  private blink = 0;
  private nextBlink = 1.5;
  private flap = Math.random() * 10;
  private squash = 1;
  private eyeScale = 1;

  constructor(ghostColor?: number) {
    const ghost = ghostColor !== undefined;
    if (ghost) this.ghostMat = ghostMaterial(ghostColor);
    const gm = this.ghostMat;
    const std = (o: ConstructorParameters<typeof MeshStandardMaterial>[0]): Material => gm ?? new MeshStandardMaterial(o);

    // ---- abdomen with baked stripes
    const abdomenGeo = new SphereGeometry(1, 28, 18);
    const yellow = new Color(0xffc21a);
    const dark = new Color(0x2a1a10);
    paintFn(abdomenGeo, (_x, y, z, out) => {
      // five soft bands along the body; darker underneath
      const t = (z + 1) / 2;
      const band = Math.sin(t * Math.PI * 5.2 + 0.4);
      const k = Math.min(1, Math.max(0, band * 2.2 + 0.5));
      out.copy(dark).lerp(yellow, k);
      if (t < 0.1) out.copy(dark);
      out.multiplyScalar(0.82 + 0.18 * Math.max(0, y));
    });
    const furMat = std({ vertexColors: true, roughness: 0.85 });
    const abdomen = new Mesh(abdomenGeo, furMat);
    abdomen.scale.set(0.56, 0.54, 0.76);
    abdomen.position.set(0, 0, -0.58);
    this.body.add(abdomen);

    const stinger = new Mesh(new ConeGeometry(0.07, 0.3, 8), std({ color: 0x1c120a, roughness: 0.5 }));
    stinger.rotation.x = -Math.PI / 2;
    stinger.position.set(0, -0.02, -1.42);
    this.body.add(stinger);

    // ---- fuzzy thorax
    const thoraxGeo = new SphereGeometry(0.5, 24, 16);
    const y2 = new Color(0xffb400);
    const y3 = new Color(0xffe27a);
    paintFn(thoraxGeo, (_x, y, _z, out) => { out.copy(y2).lerp(y3, Math.max(0, y) * 1.6); });
    const thorax = new Mesh(thoraxGeo, std({ vertexColors: true, roughness: 0.95 }));
    thorax.position.set(0, 0.06, 0.26);
    this.body.add(thorax);
    const collar = new Mesh(new TorusGeometry(0.33, 0.12, 8, 20), std({ color: 0xfff1b8, roughness: 1 }));
    collar.position.set(0, 0.08, 0.62);
    this.body.add(collar);

    // ---- head
    const head = new Group();
    head.position.set(0, 0.14, 0.95);
    const skull = new Mesh(new SphereGeometry(0.42, 24, 16), std({ color: 0x3a2414, roughness: 0.7 }));
    skull.scale.set(1.05, 0.98, 0.95);
    head.add(skull);
    const face = new Mesh(new SphereGeometry(0.34, 20, 12), std({ color: 0xffc94a, roughness: 0.8 }));
    face.position.set(0, -0.06, 0.14);
    face.scale.set(1, 0.85, 0.8);
    head.add(face);
    const white = std({ color: 0xffffff, roughness: 0.15 });
    const black = std({ color: 0x0c0806, roughness: 0.1 });
    const glint = gm ?? new MeshBasicMaterial({ color: 0xffffff });
    for (const sx of [-1, 1]) {
      const eye = new Mesh(new SphereGeometry(0.2, 18, 14), white);
      eye.position.set(sx * 0.19, 0.08, 0.3);
      head.add(eye);
      this.eyes.push(eye);
      const pupil = new Mesh(new SphereGeometry(0.115, 14, 10), black);
      pupil.position.set(sx * 0.01, 0, 0.115);
      eye.add(pupil);
      this.pupils.push(pupil);
      const hi = new Mesh(new SphereGeometry(0.04, 8, 6), glint);
      hi.position.set(0.04, 0.05, 0.1);
      pupil.add(hi);
      if (!ghost) {
        const cheek = new Mesh(new SphereGeometry(0.09, 10, 8), new MeshStandardMaterial({ color: 0xff8fa3, roughness: 0.9 }));
        cheek.position.set(sx * 0.3, -0.12, 0.24);
        cheek.scale.set(1, 0.6, 0.4);
        head.add(cheek);
      }
      // antenna: a curved stalk with a bobble
      const ant = new Group();
      ant.position.set(sx * 0.16, 0.34, 0.08);
      const curve = new CatmullRomCurve3([new Vector3(0, 0, 0), new Vector3(sx * 0.05, 0.25, 0.08), new Vector3(sx * 0.12, 0.42, 0.26)]);
      ant.add(new Mesh(new TubeGeometry(curve, 8, 0.025, 5), black));
      const tip = new Mesh(new SphereGeometry(0.065, 10, 8), black);
      tip.position.set(sx * 0.12, 0.42, 0.26);
      ant.add(tip);
      head.add(ant);
      this.antennae.push(ant);
    }
    this.smile = new Mesh(new TorusGeometry(0.1, 0.022, 6, 14, Math.PI), black);
    this.smile.rotation.z = Math.PI;
    this.smile.position.set(0, -0.13, 0.41);
    head.add(this.smile);
    this.body.add(head);

    // ---- legs
    for (const sx of [-1, 1]) {
      for (let i = 0; i < 3; i++) {
        const leg = new Mesh(new CylinderGeometry(0.03, 0.022, 0.42, 5), black);
        leg.geometry.translate(0, -0.21, 0);
        leg.position.set(sx * 0.24, -0.3, 0.46 - i * 0.26);
        leg.rotation.z = sx * -0.35;
        this.body.add(leg);
        this.legs.push(leg);
      }
    }

    // ---- wings: two pairs, plus faint static "blur" copies
    this.wingMat = gm ?? new MeshBasicMaterial({
      color: new Color(0.9, 1.0, 1.15), transparent: true, opacity: 0.4, side: DoubleSide, depthWrite: false, fog: false,
    });
    const blurMat = gm ?? new MeshBasicMaterial({
      color: new Color(0.9, 1.0, 1.15), transparent: true, opacity: 0.1, side: DoubleSide, depthWrite: false, fog: false,
    });
    const wingGeo = new CircleGeometry(1, 16);
    wingGeo.rotateX(-Math.PI / 2);
    for (const sx of [-1, 1]) {
      const pivot = new Group();
      pivot.position.set(sx * 0.2, 0.46, 0.3);
      const fore = new Mesh(wingGeo, this.wingMat);
      fore.scale.set(0.82, 1, 0.38);
      fore.position.set(sx * 0.82, 0, 0.02);
      fore.rotation.y = sx * -0.18;
      const hind = new Mesh(wingGeo, this.wingMat);
      hind.scale.set(0.56, 1, 0.27);
      hind.position.set(sx * 0.56, -0.02, -0.38);
      hind.rotation.y = sx * 0.45;
      pivot.add(fore, hind);
      this.body.add(pivot);
      this.wings.push(pivot);
      if (!ghost) {
        for (const off of [-0.55, 0.55]) {
          const g = new Group();
          g.position.copy(pivot.position);
          g.rotation.z = sx * (0.28 + off);
          const f2 = new Mesh(wingGeo, blurMat);
          f2.scale.copy(fore.scale);
          f2.position.copy(fore.position);
          f2.rotation.copy(fore.rotation);
          g.add(f2);
          this.body.add(g);
        }
      }
    }

    this.body.traverse((o) => {
      if (o instanceof Mesh && !ghost && o.material !== this.wingMat && o.material !== blurMat) o.castShadow = true;
      if (ghost) o.renderOrder = 14;
    });
    this.root.add(this.body);
  }

  update(dt: number, time: number, mood: BeeMood): void {
    // wings: faster when faster; a blur at any speed
    this.flap += dt * (150 + mood.speed * 60 + mood.boost * 60);
    const amp = 0.62 + mood.boost * 0.15;
    this.wings[0].rotation.z = -(0.28 + Math.sin(this.flap) * amp);
    this.wings[1].rotation.z = 0.28 + Math.sin(this.flap + 0.4) * amp;

    // hover bob and squash-and-stretch
    const targetSquash = 1 + mood.boost * 0.16 - (mood.stunned ? 0.18 : 0);
    this.squash += (targetSquash - this.squash) * damp(10, dt);
    const s = this.squash;
    this.body.scale.set(1 / Math.sqrt(s), 1 / Math.sqrt(s), s);
    this.body.position.y = Math.sin(time * 5.2) * 0.07 * (1 - mood.speed * 0.6);
    this.body.rotation.z = mood.stunned ? Math.sin(time * 40) * 0.12 : 0;

    // eyes: wide when boosting, squinting through a drift, blinking otherwise
    this.nextBlink -= dt;
    if (this.nextBlink <= 0) { this.blink = 0.14; this.nextBlink = 2 + Math.random() * 3.5; }
    this.blink = Math.max(0, this.blink - dt);
    const lid = this.blink > 0 ? 0.12 : mood.stunned ? 0.35 : 1 - mood.drift * 0.45;
    const wide = 1 + mood.boost * 0.22 + mood.happy * 0.1;
    this.eyeScale += (wide - this.eyeScale) * damp(12, dt);
    for (let i = 0; i < 2; i++) {
      this.eyes[i].scale.set(this.eyeScale, this.eyeScale * lid, this.eyeScale);
      this.pupils[i].position.x = mood.steer * -0.04 + (i === 0 ? -0.01 : 0.01);
    }
    const grin = 1 + mood.happy * 0.8 + mood.boost * 0.5;
    this.smile.scale.set(grin, mood.stunned ? -0.6 : grin, 1);

    // antennae and legs stream back with speed
    for (let i = 0; i < 2; i++) {
      this.antennae[i].rotation.x = -mood.speed * 0.7 - mood.boost * 0.25 + Math.sin(time * 6 + i) * 0.08;
    }
    for (let i = 0; i < this.legs.length; i++) {
      this.legs[i].rotation.x = -mood.speed * 0.9 - mood.boost * 0.3 + Math.sin(time * 7 + i * 1.3) * 0.12;
    }
  }

  setPose(x: number, y: number, z: number, yaw: number, pitch: number, bank: number): void {
    this.root.position.set(x, y, z);
    this.root.rotation.set(-pitch, yaw, bank, 'YXZ');
  }

  setAlpha(a: number): void {
    if (this.ghostMat) this.ghostMat.uniforms.uAlpha.value = a;
  }
}
