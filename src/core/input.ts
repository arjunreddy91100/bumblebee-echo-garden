import type { InputFrame } from '../sim/race';

export const KEYS = {
  throttle: ['KeyW'],
  brake: ['KeyS'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  up: ['ArrowUp', 'KeyE', 'KeyI'],
  down: ['ArrowDown', 'KeyQ', 'KeyK'],
  drift: ['Space'],
  boost: ['KeyF', 'ShiftLeft', 'ShiftRight', 'KeyJ'],
};

/** What the on-screen touch controls are doing right now. Written by TouchControls. */
export interface TouchState {
  /** True while the on-screen controls are showing; the bee then flies forward by itself. */
  on: boolean;
  steer: number;
  vert: number;
  drift: boolean;
  boost: boolean;
  brake: boolean;
}

/** Keyboard (and touch) state → the same InputFrame the autopilot produces. */
export class Input {
  private readonly down = new Set<string>();
  private readonly frameOut: InputFrame = { throttle: 0, brake: 0, steer: 0, vert: 0, drift: false, boost: false };
  private steer = 0;
  autoThrottle = false;
  invertY = false;
  readonly touch: TouchState = { on: false, steer: 0, vert: 0, drift: false, boost: false, brake: false };
  /** Fired once per physical key press (not on auto-repeat). */
  onPress: (code: string, e: KeyboardEvent) => void = () => {};

  constructor(target: Window = window) {
    target.addEventListener('keydown', (e) => {
      const typing = (e.target as HTMLElement | null)?.tagName === 'INPUT';
      if ((e.code.startsWith('Arrow') && !typing) || e.code === 'Space' || e.code === 'F3') e.preventDefault();
      if (e.repeat) return;
      this.down.add(e.code);
      this.onPress(e.code, e);
    });
    target.addEventListener('keyup', (e) => this.down.delete(e.code));
    target.addEventListener('blur', () => this.down.clear());
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.down.clear(); });
  }

  held(codes: string[]): boolean {
    for (const c of codes) if (this.down.has(c)) return true;
    return false;
  }

  private get keySteer(): number {
    return (this.held(KEYS.right) ? 1 : 0) - (this.held(KEYS.left) ? 1 : 0);
  }

  /** Raw digital steer, for the tutorial's "did they press it" checks. */
  get rawSteer(): number {
    const k = this.keySteer;
    if (k !== 0) return k;
    const t = this.touch;
    return t.on && Math.abs(t.steer) > 0.3 ? Math.sign(t.steer) : 0;
  }

  /**
   * Sample the keyboard and touch controls. Key steering is eased a little so a
   * tap is a nudge and a hold is a full turn — digital keys, analogue feel. The
   * touch stick is already analogue, so it is used as it is.
   */
  frame(dt: number): InputFrame {
    const f = this.frameOut;
    const t = this.touch;
    const target = this.keySteer;
    if (target === 0 && t.on && t.steer !== 0) {
      this.steer = t.steer;
    } else {
      const rate = target === 0 ? 9 : Math.sign(target) !== Math.sign(this.steer) ? 16 : 7;
      this.steer += (target - this.steer) * Math.min(1, rate * dt);
      if (Math.abs(this.steer) < 0.001) this.steer = 0;
    }
    f.steer = this.steer;
    f.throttle = this.held(KEYS.throttle) || this.autoThrottle || t.on ? 1 : 0;
    f.brake = this.held(KEYS.brake) || (t.on && t.brake) ? 1 : 0;
    const key = (this.held(KEYS.up) ? 1 : 0) - (this.held(KEYS.down) ? 1 : 0);
    const v = Math.max(-1, Math.min(1, key + (t.on ? t.vert : 0)));
    f.vert = this.invertY ? -v : v;
    f.drift = this.held(KEYS.drift) || (t.on && t.drift);
    f.boost = this.held(KEYS.boost) || (t.on && t.boost);
    return f;
  }

  clear(): void {
    this.down.clear();
    this.steer = 0;
  }
}
