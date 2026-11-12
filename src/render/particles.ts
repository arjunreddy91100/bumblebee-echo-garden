import {
  AdditiveBlending, BufferAttribute, BufferGeometry, Camera, DynamicDrawUsage, LineBasicMaterial, LineSegments, Mesh,
  MeshBasicMaterial, PerspectiveCamera, Points, ShaderMaterial, DoubleSide, Vector3, Color,
} from 'three';

/** Soft round additive sprites sized in world units. */
export function glowMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true, depthWrite: false, blending: AdditiveBlending, fog: false,
    uniforms: { uScale: { value: 600 } },
    vertexShader: /* glsl */ `
      attribute float aSize; attribute vec4 aColor; varying vec4 vColor; uniform float uScale;
      void main(){ vColor = aColor; vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = min(aSize * uScale / max(-mv.z, 0.1), 220.0); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: /* glsl */ `
      varying vec4 vColor;
      void main(){ float d = length(gl_PointCoord - 0.5) * 2.0; float a = smoothstep(1.0, 0.0, d); a = a * a;
        gl_FragColor = vec4(vColor.rgb, a * vColor.a); }`,
  });
}

/** Pixels per world unit at distance 1 — keeps point sprites the right size. */
export function pointScale(cam: PerspectiveCamera, viewportHeight: number): number {
  return viewportHeight / (2 * Math.tan((cam.fov * Math.PI) / 360));
}

export interface Puff {
  x: number; y: number; z: number;
  vx?: number; vy?: number; vz?: number;
  life: number; size: number; size2?: number;
  r: number; g: number; b: number;
  r2?: number; g2?: number; b2?: number;
  drag?: number; grav?: number; alpha?: number;
}

/** One pooled particle system for every effect in the game. */
export class Particles {
  readonly points: Points;
  readonly mat: ShaderMaterial;
  private readonly max: number;
  private next = 0;
  private readonly pos: Float32Array;
  private readonly col: Float32Array;
  private readonly size: Float32Array;
  private readonly vel: Float32Array;
  private readonly life: Float32Array;
  private readonly maxLife: Float32Array;
  private readonly s0: Float32Array;
  private readonly s1: Float32Array;
  private readonly c0: Float32Array;
  private readonly c1: Float32Array;
  private readonly drag: Float32Array;
  private readonly grav: Float32Array;
  private readonly alpha: Float32Array;
  alive = 0;

  constructor(max = 2400) {
    this.max = max;
    this.pos = new Float32Array(max * 3);
    this.col = new Float32Array(max * 4);
    this.size = new Float32Array(max);
    this.vel = new Float32Array(max * 3);
    this.life = new Float32Array(max);
    this.maxLife = new Float32Array(max);
    this.s0 = new Float32Array(max);
    this.s1 = new Float32Array(max);
    this.c0 = new Float32Array(max * 3);
    this.c1 = new Float32Array(max * 3);
    this.drag = new Float32Array(max);
    this.grav = new Float32Array(max);
    this.alpha = new Float32Array(max);
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(this.pos, 3).setUsage(DynamicDrawUsage));
    geo.setAttribute('aColor', new BufferAttribute(this.col, 4).setUsage(DynamicDrawUsage));
    geo.setAttribute('aSize', new BufferAttribute(this.size, 1).setUsage(DynamicDrawUsage));
    this.mat = glowMaterial();
    this.points = new Points(geo, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 20;
  }

  spawn(p: Puff): void {
    const i = this.next;
    this.next = (this.next + 1) % this.max;
    this.pos[i * 3] = p.x; this.pos[i * 3 + 1] = p.y; this.pos[i * 3 + 2] = p.z;
    this.vel[i * 3] = p.vx ?? 0; this.vel[i * 3 + 1] = p.vy ?? 0; this.vel[i * 3 + 2] = p.vz ?? 0;
    this.life[i] = p.life; this.maxLife[i] = p.life;
    this.s0[i] = p.size; this.s1[i] = p.size2 ?? 0;
    this.c0[i * 3] = p.r; this.c0[i * 3 + 1] = p.g; this.c0[i * 3 + 2] = p.b;
    this.c1[i * 3] = p.r2 ?? p.r; this.c1[i * 3 + 1] = p.g2 ?? p.g; this.c1[i * 3 + 2] = p.b2 ?? p.b;
    this.drag[i] = p.drag ?? 1.5; this.grav[i] = p.grav ?? 0; this.alpha[i] = p.alpha ?? 1;
  }

  /** Radial burst. */
  burst(x: number, y: number, z: number, n: number, speed: number, o: Omit<Puff, 'x' | 'y' | 'z'>): void {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const e = Math.acos(Math.random() * 2 - 1);
      const s = speed * (0.35 + Math.random() * 0.65);
      this.spawn({
        ...o, x, y, z,
        vx: (o.vx ?? 0) + Math.sin(e) * Math.cos(a) * s,
        vy: (o.vy ?? 0) + Math.cos(e) * s,
        vz: (o.vz ?? 0) + Math.sin(e) * Math.sin(a) * s,
        life: o.life * (0.6 + Math.random() * 0.4),
        size: o.size * (0.6 + Math.random() * 0.7),
      });
    }
  }

  update(dt: number): void {
    let alive = 0;
    for (let i = 0; i < this.max; i++) {
      if (this.life[i] <= 0) continue;
      const l = (this.life[i] -= dt);
      if (l <= 0) { this.size[i] = 0; this.col[i * 4 + 3] = 0; continue; }
      alive++;
      const k = 1 - l / this.maxLife[i];
      const d = Math.exp(-this.drag[i] * dt);
      const a = i * 3;
      this.vel[a] *= d; this.vel[a + 1] = this.vel[a + 1] * d - this.grav[i] * dt; this.vel[a + 2] *= d;
      this.pos[a] += this.vel[a] * dt; this.pos[a + 1] += this.vel[a + 1] * dt; this.pos[a + 2] += this.vel[a + 2] * dt;
      this.size[i] = this.s0[i] + (this.s1[i] - this.s0[i]) * k;
      const c = i * 4;
      this.col[c] = this.c0[a] + (this.c1[a] - this.c0[a]) * k;
      this.col[c + 1] = this.c0[a + 1] + (this.c1[a + 1] - this.c0[a + 1]) * k;
      this.col[c + 2] = this.c0[a + 2] + (this.c1[a + 2] - this.c0[a + 2]) * k;
      // quick fade-in, long fade-out
      this.col[c + 3] = this.alpha[i] * Math.min(1, k * 8) * (1 - k) * (1 - k * 0.3);
    }
    this.alive = alive;
    const g = this.points.geometry;
    g.attributes.position.needsUpdate = true;
    g.attributes.aColor.needsUpdate = true;
    g.attributes.aSize.needsUpdate = true;
  }

  clear(): void {
    this.life.fill(0);
    this.size.fill(0);
  }
}

/** Drifting pollen motes that wrap around the camera — atmosphere for free. */
export class Motes {
  readonly points: Points;
  private readonly mat: ShaderMaterial;
  constructor(count = 420, box = 130) {
    const pos = new Float32Array(count * 3);
    const seed = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      pos[i * 3] = Math.random() * box; pos[i * 3 + 1] = Math.random() * box * 0.35; pos[i * 3 + 2] = Math.random() * box;
      seed[i] = Math.random();
    }
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(pos, 3));
    geo.setAttribute('aSeed', new BufferAttribute(seed, 1));
    this.mat = new ShaderMaterial({
      transparent: true, depthWrite: false, blending: AdditiveBlending, fog: false,
      uniforms: { uTime: { value: 0 }, uCam: { value: new Vector3() }, uBox: { value: box }, uScale: { value: 600 } },
      vertexShader: /* glsl */ `
        attribute float aSeed; uniform float uTime, uBox, uScale; uniform vec3 uCam; varying float vA;
        void main(){
          vec3 b = vec3(uBox, uBox * 0.35, uBox);
          vec3 p = position + vec3(sin(uTime * 0.3 + aSeed * 40.0) * 2.0 + uTime * 0.9, sin(uTime * 0.5 + aSeed * 17.0) * 1.5, cos(uTime * 0.27 + aSeed * 29.0) * 2.0);
          p = mod(p - uCam + b * 0.5, b) - b * 0.5 + uCam;
          p.y += b.y * 0.32;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          float fade = smoothstep(uBox * 0.5, uBox * 0.3, length(p - uCam)) * smoothstep(2.0, 9.0, -mv.z);
          vA = fade * (0.35 + 0.65 * abs(sin(uTime * (0.8 + aSeed) + aSeed * 60.0)));
          gl_PointSize = (0.22 + aSeed * 0.5) * uScale / max(-mv.z, 0.1);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        varying float vA;
        void main(){ float d = length(gl_PointCoord - 0.5) * 2.0; float a = smoothstep(1.0, 0.0, d);
          gl_FragColor = vec4(vec3(1.0, 0.92, 0.6), a * a * vA * 0.75); }`,
    });
    this.points = new Points(geo, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 19;
  }
  update(time: number, cam: Vector3, scale: number): void {
    this.mat.uniforms.uTime.value = time;
    this.mat.uniforms.uCam.value.copy(cam);
    this.mat.uniforms.uScale.value = scale;
  }
}

/** Streaks that rush past the lens at speed. Parented to the camera. */
export class SpeedLines {
  readonly lines: LineSegments;
  private readonly pos: Float32Array;
  private readonly z: Float32Array;
  private readonly ang: Float32Array;
  private readonly rad: Float32Array;
  private readonly n = 46;
  private readonly mat: LineBasicMaterial;
  constructor() {
    this.pos = new Float32Array(this.n * 6);
    this.z = new Float32Array(this.n);
    this.ang = new Float32Array(this.n);
    this.rad = new Float32Array(this.n);
    for (let i = 0; i < this.n; i++) this.reset(i, true);
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(this.pos, 3).setUsage(DynamicDrawUsage));
    this.mat = new LineBasicMaterial({ color: 0xfff3c0, transparent: true, opacity: 0, blending: AdditiveBlending, depthWrite: false, fog: false });
    this.lines = new LineSegments(geo, this.mat);
    this.lines.frustumCulled = false;
    this.lines.renderOrder = 30;
  }
  private reset(i: number, anywhere = false): void {
    this.z[i] = anywhere ? -4 - Math.random() * 40 : -44;
    this.ang[i] = Math.random() * Math.PI * 2;
    this.rad[i] = 2.4 + Math.random() * 5;
  }
  update(dt: number, intensity: number, speed: number): void {
    this.mat.opacity += (Math.min(1, intensity) * 0.5 - this.mat.opacity) * Math.min(1, dt * 6);
    this.lines.visible = this.mat.opacity > 0.01;
    if (!this.lines.visible) return;
    const len = 1.5 + speed * 0.09;
    for (let i = 0; i < this.n; i++) {
      this.z[i] += speed * 1.5 * dt;
      if (this.z[i] > 1) this.reset(i);
      const x = Math.cos(this.ang[i]) * this.rad[i];
      const y = Math.sin(this.ang[i]) * this.rad[i] * 0.7;
      const a = i * 6;
      this.pos[a] = x; this.pos[a + 1] = y; this.pos[a + 2] = this.z[i];
      this.pos[a + 3] = x * 1.02; this.pos[a + 4] = y * 1.02; this.pos[a + 5] = this.z[i] - len;
    }
    this.lines.geometry.attributes.position.needsUpdate = true;
  }
}

/** A camera-facing ribbon that follows a moving point. */
export class Trail {
  readonly mesh: Mesh;
  private readonly n: number;
  private readonly pts: Float32Array;
  private readonly pos: Float32Array;
  private count = 0;
  private readonly width: number;
  private readonly a = new Vector3();
  private readonly b = new Vector3();
  private readonly side = new Vector3();
  private readonly toCam = new Vector3();

  constructor(color: Color, n = 26, width = 0.45, opacity = 0.7) {
    this.n = n;
    this.width = width;
    this.pts = new Float32Array(n * 3);
    this.pos = new Float32Array(n * 2 * 3);
    const col = new Float32Array(n * 2 * 3);
    const idx: number[] = [];
    for (let i = 0; i < n; i++) {
      const k = Math.pow(1 - i / (n - 1), 1.6);
      for (let j = 0; j < 2; j++) {
        col[(i * 2 + j) * 3] = color.r * k; col[(i * 2 + j) * 3 + 1] = color.g * k; col[(i * 2 + j) * 3 + 2] = color.b * k;
      }
      if (i < n - 1) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    }
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(this.pos, 3).setUsage(DynamicDrawUsage));
    geo.setAttribute('color', new BufferAttribute(col, 3));
    geo.setIndex(idx);
    this.mesh = new Mesh(geo, new MeshBasicMaterial({
      vertexColors: true, transparent: true, opacity, blending: AdditiveBlending, depthWrite: false, side: DoubleSide, fog: false,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 15;
  }

  reset(): void {
    this.count = 0;
    this.mesh.visible = false;
  }

  /** Add a new head point and rebuild the strip facing the camera. */
  push(x: number, y: number, z: number, cam: Camera): void {
    const { pts, n } = this;
    if (this.count === 0) {
      for (let i = 0; i < n; i++) { pts[i * 3] = x; pts[i * 3 + 1] = y; pts[i * 3 + 2] = z; }
    } else {
      pts.copyWithin(3, 0, (n - 1) * 3);
      pts[0] = x; pts[1] = y; pts[2] = z;
    }
    this.count = Math.min(n, this.count + 1);
    this.mesh.visible = this.count > 2;
    for (let i = 0; i < n; i++) {
      const j = Math.min(n - 1, i + 1);
      this.a.set(pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2]);
      this.b.set(pts[j * 3], pts[j * 3 + 1], pts[j * 3 + 2]);
      if (i === n - 1) this.b.set(pts[(i - 1) * 3], pts[(i - 1) * 3 + 1], pts[(i - 1) * 3 + 2]);
      this.toCam.copy(cam.position).sub(this.a);
      this.side.copy(this.b).sub(this.a).cross(this.toCam);
      const len = this.side.length();
      if (len > 1e-6) this.side.multiplyScalar((this.width * (1 - (i / n) * 0.7)) / len);
      else this.side.set(0, 0, 0);
      if (i === n - 1) this.side.negate();
      const o = i * 6;
      this.pos[o] = this.a.x + this.side.x; this.pos[o + 1] = this.a.y + this.side.y; this.pos[o + 2] = this.a.z + this.side.z;
      this.pos[o + 3] = this.a.x - this.side.x; this.pos[o + 4] = this.a.y - this.side.y; this.pos[o + 5] = this.a.z - this.side.z;
    }
    this.mesh.geometry.attributes.position.needsUpdate = true;
  }
}
