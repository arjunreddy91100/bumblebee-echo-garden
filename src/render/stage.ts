/** Renderer, post-processing, adaptive resolution and the camera rig. */
import {
  ACESFilmicToneMapping, Fog, HalfFloatType, PCFSoftShadowMap, PerspectiveCamera, SRGBColorSpace, Scene, Vector2,
  Vector3, WebGLRenderTarget, WebGLRenderer,
} from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { angleDiff, damp, sat } from '../core/math';
import type { Quality } from '../core/store';
import type { Terrain } from '../world/terrain';
import { FOG_COLOR } from './scenery';

export type QualityLevel = 'low' | 'medium' | 'high';
export interface QualitySpec {
  density: number;
  texSize: number;
  shadowMap: number;
  maxPixelRatio: number;
  msaa: number;
  motes: number;
}
export const QUALITY: Record<QualityLevel, QualitySpec> = {
  low: { density: 0.5, texSize: 2048, shadowMap: 1024, maxPixelRatio: 1, msaa: 0, motes: 200 },
  medium: { density: 0.78, texSize: 3072, shadowMap: 2048, maxPixelRatio: 1.25, msaa: 4, motes: 340 },
  high: { density: 1, texSize: 4096, shadowMap: 2048, maxPixelRatio: 2, msaa: 4, motes: 460 },
};

export class Stage {
  readonly renderer: WebGLRenderer;
  readonly scene = new Scene();
  readonly camera: PerspectiveCamera;
  readonly level: QualityLevel;
  readonly spec: QualitySpec;
  readonly gpu: string;
  width = 1;
  height = 1;
  /** Current render scale (device pixels per CSS pixel). */
  pixelRatio = 1;
  /** Measured, smoothed frames per second. */
  fps = 60;
  frameMs = 16.7;
  private composer: EffectComposer;
  private readonly bloom: UnrealBloomPass;
  private readonly maxRatio: number;
  private ceiling: number;
  private slowT = 0;
  private fastT = 0;
  private cooldown = 2;
  private retryT = 0;
  adaptive = true;

  constructor(readonly canvas: HTMLCanvasElement, quality: Quality, bloomOn: boolean, shadowsOn: boolean) {
    this.renderer = new WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false });
    const gl = this.renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    this.gpu = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : 'unknown';
    const software = /swiftshader|llvmpipe|software|basic render/i.test(this.gpu);
    const integrated = /intel|iris|uhd|hd graphics|mali|adreno|apple gpu/i.test(this.gpu) && !/arc\b/i.test(this.gpu);
    // Phones: a small screen you touch. They get the light garden (smaller textures, no MSAA) to stay
    // inside mobile memory limits, but may render a little sharper; adaptive resolution backs off if needed.
    const phone = window.matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 600;
    this.level = quality === 'auto' ? (software || phone ? 'low' : integrated ? 'medium' : 'high') : quality;
    this.spec = phone && this.level === 'low' ? { ...QUALITY.low, maxPixelRatio: 1.5 } : QUALITY[this.level];

    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.02;
    this.renderer.shadowMap.enabled = shadowsOn;
    this.renderer.shadowMap.type = PCFSoftShadowMap;
    this.renderer.info.autoReset = false;
    this.scene.fog = new Fog(FOG_COLOR, 110, 640);
    this.camera = new PerspectiveCamera(62, 1, 0.3, 2400);
    this.scene.add(this.camera);

    this.maxRatio = Math.min(window.devicePixelRatio || 1, this.spec.maxPixelRatio);
    this.ceiling = this.maxRatio;
    this.pixelRatio = this.maxRatio;
    this.renderer.setPixelRatio(this.pixelRatio);
    this.bloom = new UnrealBloomPass(new Vector2(256, 256), 0.42, 0.7, 0.92);
    this.bloom.enabled = bloomOn;
    this.composer = this.buildComposer();
    this.resize();
  }

  private buildComposer(): EffectComposer {
    const size = this.renderer.getDrawingBufferSize(new Vector2());
    const rt = new WebGLRenderTarget(Math.max(1, size.x), Math.max(1, size.y), { type: HalfFloatType, samples: this.spec.msaa });
    const composer = new EffectComposer(this.renderer, rt);
    composer.addPass(new RenderPass(this.scene, this.camera));
    composer.addPass(this.bloom);
    composer.addPass(new OutputPass());
    return composer;
  }

  setBloom(on: boolean): void { this.bloom.enabled = on; }
  setShadows(on: boolean): void {
    this.renderer.shadowMap.enabled = on;
    this.scene.traverse((o) => {
      const m = (o as { material?: { needsUpdate: boolean } }).material;
      if (m) m.needsUpdate = true;
    });
  }

  resize(): void {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.width = w;
    this.height = h;
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(w, h, false);
    this.composer.setPixelRatio(this.pixelRatio);
    this.composer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /**
   * Adaptive resolution: if the frame rate sags, render fewer pixels; if there is
   * sustained headroom, creep back up. Resolution is the cheapest quality knob on
   * integrated GPUs, where fill rate is the bottleneck.
   */
  tick(dt: number): void {
    // A hidden or throttled tab delivers frames slowly for reasons that have nothing to do with the GPU.
    if (document.hidden || dt > 0.1) { this.slowT = 0; this.fastT = 0; this.cooldown = Math.max(this.cooldown, 1); return; }
    const ms = dt * 1000;
    this.frameMs += (ms - this.frameMs) * 0.06;
    this.fps = 1000 / this.frameMs;
    if (!this.adaptive) return;
    this.cooldown -= dt;
    this.retryT -= dt;
    if (this.cooldown > 0) return;
    if (this.fps < 50) { this.slowT += dt; this.fastT = 0; }
    else if (this.fps > 57.5) { this.fastT += dt; this.slowT = 0; }
    else { this.slowT = 0; this.fastT = 0; }
    if (this.slowT > 0.8 && this.pixelRatio > 0.55) {
      this.ceiling = Math.max(0.55, this.pixelRatio - 0.12);
      this.pixelRatio = this.ceiling;
      this.retryT = 25;
      this.apply();
    } else if (this.fastT > 4 && this.pixelRatio < this.maxRatio - 0.01) {
      if (this.pixelRatio < this.ceiling - 0.01 || this.retryT <= 0) {
        this.pixelRatio = Math.min(this.maxRatio, this.pixelRatio + 0.1);
        if (this.pixelRatio > this.ceiling) this.ceiling = this.pixelRatio;
        this.apply();
      }
    }
  }

  private apply(): void {
    this.slowT = 0;
    this.fastT = 0;
    this.cooldown = 1.5;
    this.resize();
  }

  render(): void {
    this.renderer.info.reset();
    this.composer.render();
  }

  /**
   * Before/after comparison: the same camera renders two different gardens,
   * one on each side of a vertical split.
   */
  renderSplit(left: () => void, right: () => void, split: number): void {
    const w = this.width;
    const h = this.height;
    const x = Math.round(sat(split) * w);
    this.renderer.info.reset();
    this.renderer.setScissorTest(true);
    if (x > 0) {
      left();
      this.renderer.setScissor(0, 0, x, h);
      this.composer.render();
    }
    if (x < w) {
      right();
      this.renderer.setScissor(x, 0, w - x, h);
      this.composer.render();
    }
    this.renderer.setScissorTest(false);
  }

  info(): { calls: number; triangles: number } {
    const r = this.renderer.info.render;
    return { calls: r.calls, triangles: r.triangles };
  }
}

export interface ChaseTarget {
  x: number; y: number; z: number;
  velYaw: number; speed: number;
  boost: number; steer: number;
}

/** One camera, several behaviours. All of them ease, none of them cut unless asked. */
export class CameraRig {
  yaw = 0;
  shake = 0;
  private readonly pos = new Vector3();
  private readonly look = new Vector3();
  private readonly want = new Vector3();
  private readonly wantLook = new Vector3();
  private roll = 0;
  private fov = 62;
  private snapNext = true;

  constructor(private readonly cam: PerspectiveCamera, private readonly terrain: Terrain) {}

  /** Make the next update jump straight to its target. */
  snap(): void { this.snapNext = true; }

  private commit(dt: number, posRate: number, lookRate: number, fov: number, roll: number): void {
    if (this.snapNext) {
      this.pos.copy(this.want);
      this.look.copy(this.wantLook);
      this.fov = fov;
      this.roll = roll;
      this.snapNext = false;
    } else {
      this.pos.lerp(this.want, damp(posRate, dt));
      this.look.lerp(this.wantLook, damp(lookRate, dt));
      this.fov += (fov - this.fov) * damp(5, dt);
      this.roll += (roll - this.roll) * damp(5, dt);
    }
    const floor = this.terrain.heightAt(this.pos.x, this.pos.z) + 1.3;
    if (this.pos.y < floor) this.pos.y = floor;
    this.cam.position.copy(this.pos);
    if (this.shake > 0.001) {
      this.cam.position.x += (Math.random() - 0.5) * this.shake;
      this.cam.position.y += (Math.random() - 0.5) * this.shake;
      this.cam.position.z += (Math.random() - 0.5) * this.shake;
      this.shake *= Math.exp(-7 * dt);
    }
    this.cam.lookAt(this.look);
    this.cam.rotateZ(this.roll);
    // The field of view is vertical. On a screen held upright that leaves a narrow slit of
    // garden either side of the bee, so widen it (within reason) as the screen gets taller.
    const a = this.cam.aspect;
    const view = a < 1 ? this.fov * Math.min(1.4, 1 / Math.sqrt(a)) : this.fov;
    if (Math.abs(this.cam.fov - view) > 0.01) {
      this.cam.fov = view;
      this.cam.updateProjectionMatrix();
    }
  }

  /** Third-person racing camera. Follows the direction of travel, so drifts show the bee side-on. */
  chase(dt: number, t: ChaseTarget): void {
    if (this.snapNext) this.yaw = t.velYaw;
    else this.yaw += angleDiff(t.velYaw, this.yaw) * damp(5.5, dt);
    const sp = sat(t.speed / 60);
    const dist = 6.4 + sp * 1.4;
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    this.want.set(t.x - fx * dist, t.y + 2.5 + sp * 0.4, t.z - fz * dist);
    this.wantLook.set(t.x + fx * 6.5, t.y + 0.9, t.z + fz * 6.5);
    this.commit(dt, 9, 16, 60 + sp * 15 + t.boost * 9, -t.steer * 0.045);
  }

  /** Circle a point of interest. */
  orbit(dt: number, cx: number, cy: number, cz: number, radius: number, height: number, angle: number, fov = 50, rate = 3): void {
    this.want.set(cx + Math.sin(angle) * radius, cy + height, cz + Math.cos(angle) * radius);
    this.wantLook.set(cx, cy, cz);
    this.commit(dt, rate, rate * 1.7, fov, 0);
  }

  /** Go to an explicit shot. */
  shot(dt: number, px: number, py: number, pz: number, lx: number, ly: number, lz: number, fov = 50, rate = 3): void {
    this.want.set(px, py, pz);
    this.wantLook.set(lx, ly, lz);
    this.commit(dt, rate, rate * 1.6, fov, 0);
  }
}
