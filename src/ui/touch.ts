/**
 * On-screen controls for phones and tablets.
 *
 * Left half: a floating stick. Put a thumb down anywhere there and drag — left
 * and right steer, up and down climb and dive. Right side: Boost, Drift (hold)
 * and Brake. The bee flies forward by itself while these controls are showing,
 * so two thumbs are enough to race.
 */
import type { TouchState } from '../core/input';

/** How far the stick travels from its centre, in CSS pixels. */
const RADIUS = 58;

/** Dead zone, then rescale so the output still reaches ±1. */
const shape = (v: number, dead: number): number => {
  const a = Math.abs(v);
  return a <= dead ? 0 : Math.sign(v) * Math.min(1, (a - dead) / (1 - dead));
};

type Hold = 'boost' | 'drift' | 'brake';

/** Keep receiving a finger's moves after it slides off. Some browsers refuse for some pointers; the control still works without. */
const capture = (el: HTMLElement, id: number): void => {
  try { el.setPointerCapture(id); } catch { /* not capturable */ }
};

export class TouchControls {
  readonly root: HTMLElement;
  private readonly zone: HTMLElement;
  private readonly base: HTMLElement;
  private readonly knob: HTMLElement;
  private readonly btns: Record<Hold, HTMLElement>;
  private readonly held: Record<Hold, number> = { boost: -1, drift: -1, brake: -1 };
  private stickId = -1;
  private ox = 0;
  private oy = 0;
  private zx = 0;
  private zy = 0;
  private active = false;
  private hudKey = '';
  onPause: () => void = () => {};

  constructor(parent: HTMLElement, private readonly state: TouchState) {
    const el = document.createElement('div');
    el.className = 'touchpad only-touch';
    el.innerHTML = `
      <div class="tp-zone"><div class="tp-base"><i class="tp-knob"></i></div><span class="tp-hint">Steer · climb · dive</span></div>
      <div class="tp-btn tp-brake" data-tp="brake" role="button" aria-label="Brake"><b>Brake</b></div>
      <div class="tp-btn tp-drift" data-tp="drift" role="button" aria-label="Drift (hold)"><b>Drift</b><small>hold</small></div>
      <div class="tp-btn tp-boost" data-tp="boost" role="button" aria-label="Boost"><b>Boost</b></div>
      <div class="tp-pause" role="button" aria-label="Pause"><i></i><i></i></div>`;
    parent.insertBefore(el, parent.querySelector('.dockwrap'));
    this.root = el;
    this.zone = el.querySelector('.tp-zone')!;
    this.base = el.querySelector('.tp-base')!;
    this.knob = el.querySelector('.tp-knob')!;
    this.btns = {
      boost: el.querySelector('.tp-boost')!,
      drift: el.querySelector('.tp-drift')!,
      brake: el.querySelector('.tp-brake')!,
    };
    el.addEventListener('contextmenu', (e) => e.preventDefault());

    // ---- stick
    const z = this.zone;
    z.addEventListener('pointerdown', (e) => {
      if (this.stickId !== -1) return;
      e.preventDefault();
      this.stickId = e.pointerId;
      capture(z, e.pointerId);
      const r = z.getBoundingClientRect();
      this.zx = r.left;
      this.zy = r.top;
      this.ox = e.clientX;
      this.oy = e.clientY;
      this.root.classList.add('stick');
      this.placeBase();
      this.moveStick(e.clientX, e.clientY);
    });
    z.addEventListener('pointermove', (e) => { if (e.pointerId === this.stickId) this.moveStick(e.clientX, e.clientY); });
    const endStick = (e: PointerEvent): void => { if (e.pointerId === this.stickId) this.resetStick(); };
    z.addEventListener('pointerup', endStick);
    z.addEventListener('pointercancel', endStick);
    z.addEventListener('lostpointercapture', endStick);

    // ---- hold buttons. Pointer capture keeps a button held if the thumb slides off it.
    for (const key of Object.keys(this.btns) as Hold[]) {
      const b = this.btns[key];
      b.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.held[key] = e.pointerId;
        capture(b, e.pointerId);
        b.classList.add('down');
        this.state[key] = true;
      });
      const up = (e: PointerEvent): void => {
        if (e.pointerId !== this.held[key]) return;
        this.release(key);
      };
      b.addEventListener('pointerup', up);
      b.addEventListener('pointercancel', up);
      b.addEventListener('lostpointercapture', up);
    }

    el.querySelector('.tp-pause')!.addEventListener('click', () => this.onPause());
  }

  /** Show the controls (and let them drive the bee) only while the player is flying. */
  setActive(on: boolean): void {
    if (on === this.active) return;
    this.active = on;
    this.state.on = on;
    this.root.classList.toggle('on', on);
    if (!on) {
      this.resetStick();
      for (const key of Object.keys(this.btns) as Hold[]) this.release(key);
    }
  }

  /** Light up Boost when there is enough nectar, and Drift with the charge tier. */
  hud(boostReady: boolean, drifting: boolean, tier: number): void {
    const key = `${boostReady}${drifting}${tier}`;
    if (key === this.hudKey) return;
    this.hudKey = key;
    this.btns.boost.classList.toggle('ready', boostReady);
    this.btns.drift.className = `tp-btn tp-drift ${this.held.drift !== -1 ? 'down' : ''} ${drifting ? 'on' : ''} ${tier ? 't' + tier : ''}`;
  }

  private release(key: Hold): void {
    this.held[key] = -1;
    this.btns[key].classList.remove('down');
    this.state[key] = false;
  }

  private placeBase(): void {
    this.base.style.left = `${this.ox - this.zx}px`;
    this.base.style.top = `${this.oy - this.zy}px`;
  }

  private moveStick(x: number, y: number): void {
    let dx = x - this.ox;
    let dy = y - this.oy;
    const len = Math.hypot(dx, dy);
    // Past the rim, the stick's centre follows the thumb, so reversing never needs a long drag back.
    if (len > RADIUS) {
      const k = (len - RADIUS) / len;
      this.ox += dx * k;
      this.oy += dy * k;
      dx -= dx * k;
      dy -= dy * k;
      this.placeBase();
    }
    this.knob.style.transform = `translate(${dx}px, ${dy}px)`;
    this.state.steer = shape(dx / RADIUS, 0.12);
    // A wider dead zone vertically, so steering hard does not also climb or dive by accident.
    this.state.vert = shape(-dy / RADIUS, 0.38);
  }

  private resetStick(): void {
    this.stickId = -1;
    this.state.steer = 0;
    this.state.vert = 0;
    this.root.classList.remove('stick');
    this.base.style.left = '';
    this.base.style.top = '';
    this.knob.style.transform = '';
  }
}
