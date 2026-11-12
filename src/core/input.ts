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

/** Keyboard state → the same InputFrame the autopilot produces. */
export class Input {
  private readonly down = new Set<string>();
  private readonly frameOut: InputFrame = { throttle: 0, brake: 0, steer: 0, vert: 0, drift: false, boost: false };
  private steer = 0;
  autoThrottle = false;
  invertY = false;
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

  /** Raw digital steer, for the tutorial's "did they press it" checks. */
  get rawSteer(): number {
    return (this.held(KEYS.right) ? 1 : 0) - (this.held(KEYS.left) ? 1 : 0);
  }

  /**
   * Sample the keyboard. Steering is eased a little so a tap is a nudge and a
   * hold is a full turn — digital keys, analogue feel.
   */
  frame(dt: number): InputFrame {
    const f = this.frameOut;
    const target = this.rawSteer;
    const rate = target === 0 ? 9 : Math.sign(target) !== Math.sign(this.steer) ? 16 : 7;
    this.steer += (target - this.steer) * Math.min(1, rate * dt);
    if (Math.abs(this.steer) < 0.001) this.steer = 0;
    f.steer = this.steer;
    f.throttle = this.held(KEYS.throttle) || this.autoThrottle ? 1 : 0;
    f.brake = this.held(KEYS.brake) ? 1 : 0;
    const v = (this.held(KEYS.up) ? 1 : 0) - (this.held(KEYS.down) ? 1 : 0);
    f.vert = this.invertY ? -v : v;
    f.drift = this.held(KEYS.drift);
    f.boost = this.held(KEYS.boost);
    return f;
  }

  clear(): void {
    this.down.clear();
    this.steer = 0;
  }
}
