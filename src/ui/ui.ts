/** DOM interface: menus, HUD, results, ghost manager, garden memory, settings, tutorial. */
import { GATE_NEED, GHOST_COLORS, GHOST_NAMES, LILY, Mode } from '../core/config';
import { formatDelta, formatTime } from '../core/math';
import type { Settings } from '../core/store';
import type { ChangeNote } from '../garden/evolution';
import type { Track } from '../world/track';

export interface Handlers {
  act(action: string, arg?: string): void;
  input(name: string, value: number | boolean | string): void;
}

export interface HudData {
  time: number; lap: number; laps: number; speed: number; nectar: number; boostReady: boolean; boosting: boolean;
  drift: number; tier: number; drifting: boolean; pos: number; field: number; skim: boolean; wrongWay: boolean;
}
export interface GhostRow { id: string; color: number; name: string; time: number; date: number; gen: number; best: boolean; hidden: boolean }
export interface GenCard { gen: number; label: string; notes: ChangeNote[] }
export interface ResultsData {
  mode: Mode; time: number; prevBest: number | null; isBest: boolean; lapTimes: number[]; notes: ChangeNote[];
  gen: number; beaten: number; field: number; boosts: number; turbos: number; topSpeed: number;
}
export interface MapDot { x: number; z: number; color: string; r: number }

const hex = (n: number): string => '#' + n.toString(16).padStart(6, '0');
/** Shown on touch screens held upright (CSS hides it in landscape). */
const ROTATE_HINT = '<div class="rotate-hint only-touch">Turn your phone sideways for the best view</div>';
const svg = (d: string, extra = ''): string =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" ${extra}>${d}</svg>`;
const ICON: Record<string, string> = {
  flowers: svg('<circle cx="12" cy="9" r="3"/><path d="M12 2v3M12 13v9M5.6 5.6l2.1 2.1M18.4 5.6l-2.1 2.1M4 10h3M17 10h3M12 18c-3 0-5-2-5-4M12 18c3 0 5-2 5-4"/>'),
  bloom: svg('<path d="M12 3l1.8 4.4L18 9l-4.2 1.6L12 15l-1.8-4.4L6 9l4.2-1.6zM5 16l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8zM19 15l.6 1.5 1.5.6-1.5.6-.6 1.5-.6-1.5-1.5-.6 1.5-.6z"/>'),
  nectar: svg('<path d="M12 3c3.5 4.5 6 7.6 6 11a6 6 0 0 1-12 0c0-3.4 2.5-6.5 6-11z"/><path d="M9.5 14.5a2.5 2.5 0 0 0 2.5 2.5"/>'),
  gate: svg('<circle cx="12" cy="12" r="9"/><path d="M12 3c2 3 2 6 0 9M21 12c-3 2-6 2-9 0M12 21c-2-3-2-6 0-9M3 12c3-2 6-2 9 0"/>'),
  vines: svg('<path d="M4 20c2-6 2-10 8-12s8-4 8-4-1 8-6 10-6 1-10 6z"/><path d="M9 15c2-3 5-5 9-8"/>'),
  web: svg('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.5"/><path d="M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6L5.6 18.4"/>'),
  eye: svg('<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'),
  eyeOff: svg('<path d="M3 3l18 18M10.6 5.2A10 10 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4M6.5 6.6C3.7 8.5 2 12 2 12s3.6 7 10 7c1.6 0 3-.4 4.3-1"/>'),
  trash: svg('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>'),
};

export class UI {
  private readonly hud: HTMLElement;
  private readonly screenEl: HTMLElement;
  private readonly toasts: HTMLElement;
  private readonly center: HTMLElement;
  private readonly dock: HTMLElement;
  private readonly perfEl: HTMLElement;
  private readonly h: Record<string, HTMLElement> = {};
  private readonly cache: Record<string, string> = {};
  private readonly map: HTMLCanvasElement;
  private mapBase: HTMLCanvasElement | null = null;
  private mapKey = '';
  private mapT = { k: 1, ox: 0, oz: 0 };
  private track: Track | null = null;
  private deltaTimer = 0;
  screenName = '';

  constructor(private readonly root: HTMLElement, private readonly on: Handlers) {
    root.innerHTML = `
      <div class="vignette"></div>
      <div class="hud">
        <div class="hud-top">
          <div>
            <div class="chip" data-h="chip"><i></i><span data-h="mode"></span></div>
            <div class="hud-kv">
              <div><label>BEST</label><b data-h="best">—</b></div>
              <div><label>POSITION</label><b data-h="pos">—</b></div>
            </div>
          </div>
          <div class="hud-center">
            <div class="lap" data-h="lap"></div>
            <div class="timer" data-h="time">0:00.000</div>
            <div class="delta" data-h="delta"></div>
          </div>
          <canvas class="minimap" width="400" height="300"></canvas>
        </div>
        <div class="hud-bottom">
          <div class="speed" data-h="speedbox"><b data-h="speed">0</b><span>WINGBEATS / S</span></div>
          <div class="meters">
            <div class="meter-label"><span>Drift charge</span><span class="only-kb">hold <kbd>Space</kbd> + steer</span></div>
            <div class="bar drift" data-h="driftbox"><i data-h="drift"></i><span class="tick" style="left:27.5%"></span><span class="tick" style="left:60%"></span></div>
            <div class="bar nectar" data-h="nectarbox"><i data-h="nectar"></i><span class="tick" style="left:34%"></span><span class="tick" style="left:68%"></span></div>
            <div class="meter-label"><span>Nectar</span><span class="only-kb"><kbd>F</kbd> boost</span></div>
          </div>
          <div class="ghost-chips" data-h="ghosts"></div>
        </div>
        <div class="wrong" data-h="wrong" hidden>WRONG WAY</div>
      </div>
      <div class="center"></div>
      <div class="toasts"></div>
      <div class="dockwrap"></div>
      <div class="screenwrap"></div>
      <div class="perf" hidden></div>`;
    this.hud = root.querySelector('.hud')!;
    this.screenEl = root.querySelector('.screenwrap')!;
    this.toasts = root.querySelector('.toasts')!;
    this.center = root.querySelector('.center')!;
    this.dock = root.querySelector('.dockwrap')!;
    this.perfEl = root.querySelector('.perf')!;
    this.map = root.querySelector('.minimap')!;
    root.querySelectorAll<HTMLElement>('[data-h]').forEach((el) => { this.h[el.dataset.h!] = el; });

    root.addEventListener('click', (e) => {
      const t = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
      if (t) this.on.act(t.dataset.act!, t.dataset.arg);
    });
    root.addEventListener('input', (e) => {
      const t = e.target as HTMLInputElement;
      if (!t.dataset.in) return;
      this.on.input(t.dataset.in, t.type === 'checkbox' ? t.checked : t.type === 'range' ? Number(t.value) : t.value);
    });
    root.addEventListener('pointerover', (e) => {
      if (e.pointerType === 'touch') return; // a tap is not a hover; it already clicks
      const t = (e.target as HTMLElement).closest('button');
      const from = (e.relatedTarget as HTMLElement | null)?.closest?.('button');
      if (t && t !== from) this.on.act('hover');
    });
  }

  private set(key: string, text: string): void {
    if (this.cache[key] === text) return;
    this.cache[key] = text;
    this.h[key].textContent = text;
  }

  // ------------------------------------------------------------------ screens
  private screen(name: string, cls: string, html: string): void {
    this.screenName = name;
    this.screenEl.innerHTML = name ? `<div class="screen ${cls}">${html}</div>` : '';
    this.root.querySelector<HTMLElement>('.vignette')!.style.opacity = name === 'title' || name === 'menu' ? '1' : '0.45';
    const first = this.screenEl.querySelector<HTMLElement>('[data-focus]') ?? this.screenEl.querySelector<HTMLElement>('button');
    first?.focus({ preventScroll: true });
  }
  clearScreen(): void { this.screen('', '', ''); }

  /** Arrow-key navigation between the buttons of the open screen. Returns true if handled. */
  nav(code: string): boolean {
    if (!this.screenName) return false;
    const btns = [...this.screenEl.querySelectorAll<HTMLElement>('button')];
    if (!btns.length) return false;
    const i = btns.indexOf(document.activeElement as HTMLElement);
    if (code === 'ArrowDown' || code === 'ArrowRight') { btns[(i + 1 + btns.length) % btns.length].focus(); return true; }
    if (code === 'ArrowUp' || code === 'ArrowLeft') { btns[(i - 1 + btns.length) % btns.length].focus(); return true; }
    return false;
  }

  title(): void {
    this.screen('title', 'title', `
      <div class="mark">
        <div class="kicker">a garden that remembers</div>
        <h1>Bumblebee</h1>
        <div class="sub">ECHO GARDEN</div>
      </div>
      <div class="press"><span class="only-kb">Press any key</span><span class="only-touch">Tap to start</span></div>
      <div class="foot">Every race leaves a mark · every mesh, texture and sound is generated in code</div>
      ${ROTATE_HINT}`);
  }

  menu(d: { gen: number; best: number | null; ghosts: number; races: number; tutorialDone: boolean; mode: Mode }): void {
    const sub = d.mode === 'echo'
      ? (d.gen === 0 ? 'Echo Garden · the garden is untouched' : `Echo Garden · generation ${d.gen}`)
      : 'Pure Time Trial · fixed pristine garden';
    this.screen('menu', 'menu', `
      <div class="col">
        <div class="brand">Bumblebee</div>
        <div class="brand-sub">ECHO GARDEN</div>
        <nav class="menu-list">
          <button class="hero" data-act="play" data-focus><b>Race</b><span>${sub}</span></button>
          <button data-act="modes"><b>Game modes</b><span>Echo Garden evolves · Pure Time Trial never changes</span></button>
          <button data-act="tutorial"><b>Flight school</b><span>${d.tutorialDone ? 'Replay the one-minute interactive tutorial' : 'New here? Learn to fly in one minute'}</span></button>
          <button data-act="memory"><b>Garden memory</b><span>Scrub the timeline · compare before and after</span></button>
          <button data-act="ghosts"><b>Ghosts</b><span>${d.ghosts ? `${d.ghosts} recorded echo${d.ghosts === 1 ? '' : 'es'} of you` : 'Finish a race to record your first echo'}</span></button>
          <button data-act="showcase"><b>Showcase</b><span>A 30-second cinematic of the whole idea</span></button>
          <button data-act="settings"><b>Settings</b><span>Graphics · audio · controls</span></button>
        </nav>
        <div class="menu-stats">
          <div class="stat"><label>Best</label><b>${d.best === null ? '—' : formatTime(d.best)}</b></div>
          <div class="stat"><label>Races flown</label><b>${d.races}</b></div>
          <div class="stat"><label>Garden</label><b>Gen ${d.gen}</b></div>
        </div>
      </div>
      ${ROTATE_HINT}`);
  }

  modes(d: { gen: number; bestEcho: number | null; bestPure: number | null }): void {
    this.screen('modes', 'overlay', `
      <div class="panel">
        <div class="eyebrow">Choose how the world behaves</div>
        <h2>Two ways to <em>race</em></h2>
        <div class="modes">
          <button class="mode-card echo" data-act="start" data-arg="echo" data-focus>
            <h3>Echo Garden</h3>
            <p>The world evolves between races. It is a pure function of everything you have ever flown.</p>
            <ul><li>Sunflowers turn to follow your line</li><li>Harvested nectar tires, rested nectar ripens</li><li>Brush the Lily Gate open; neglect grows vines</li><li>Race up to five ghosts of yourself</li></ul>
            <div class="best">Generation ${d.gen} · best ${d.bestEcho === null ? '—' : formatTime(d.bestEcho)}</div>
          </button>
          <button class="mode-card pure" data-act="start" data-arg="pure">
            <h3>Pure Time Trial</h3>
            <p>The pristine garden, frozen. Nothing you do changes it, so every lap is a fair comparison.</p>
            <ul><li>Fixed track, fixed nectar, gate closed</li><li>Separate ghosts and best time</li><li>The place to chase a clean record</li></ul>
            <div class="best">Always generation 0 · best ${d.bestPure === null ? '—' : formatTime(d.bestPure)}</div>
          </button>
        </div>
        <div class="actions"><button class="btn" data-act="back">Back <kbd>Esc</kbd></button></div>
      </div>`);
  }

  private keysHtml(): string {
    return `<div class="keys only-kb">
      <div><kbd>W</kbd></div><div>Fly forward &nbsp;·&nbsp; <kbd>S</kbd> brake</div>
      <div><kbd>A</kbd><kbd>D</kbd></div><div>Steer (or <kbd>←</kbd><kbd>→</kbd>)</div>
      <div><kbd>↑</kbd><kbd>↓</kbd></div><div>Climb / dive (or <kbd>E</kbd><kbd>Q</kbd>)</div>
      <div><kbd>Space</kbd></div><div>Hold while steering to drift — release for a pollen turbo</div>
      <div><kbd>F</kbd></div><div>Burn nectar to boost (or <kbd>Shift</kbd>)</div>
      <div><kbd>R</kbd></div><div>Instant restart &nbsp;·&nbsp; <kbd>G</kbd> ghosts on/off &nbsp;·&nbsp; <kbd>Esc</kbd> pause</div>
    </div>
    <div class="keys only-touch">
      <div><span class="pill">Left stick</span></div><div>Drag left and right to steer, up to climb, down to dive</div>
      <div><span class="pill">Drift</span></div><div>Hold while steering to slide — let go for a pollen turbo</div>
      <div><span class="pill">Boost</span></div><div>Burn nectar for a burst of speed</div>
      <div><span class="pill">Brake</span></div><div>Slow down. Your bee flies forward by itself</div>
      <div><span class="pill">❚❚</span></div><div>Pause, restart or leave the race</div>
    </div>`;
  }

  pause(): void {
    this.screen('pause', 'overlay', `
      <div class="panel narrow">
        <div class="eyebrow">Paused</div>
        <h2>Catch your <em>breath</em></h2>
        ${this.keysHtml()}
        <div class="actions">
          <button class="btn primary" data-act="resume" data-focus>Resume <kbd>Esc</kbd></button>
          <button class="btn" data-act="restart">Restart <kbd>R</kbd></button>
          <button class="btn" data-act="quit">Main menu</button>
        </div>
      </div>`);
  }

  results(d: ResultsData): void {
    const delta = d.prevBest === null ? '' : `<span class="badge plain">${formatDelta(d.time - d.prevBest)} vs previous best</span>`;
    const notes = d.mode === 'echo'
      ? `<div class="notes"><h4>What the garden will remember</h4>${d.notes.length ? d.notes.map((n, i) => this.note(n, i)).join('') : '<div class="muted">Nothing changed this time.</div>'}</div>`
      : `<div class="notes"><h4>Pure Time Trial</h4><div class="muted">The garden is frozen in this mode — nothing you did changed it. Your ghost was saved.</div></div>`;
    this.screen('results', 'results', `
      <div class="panel">
        <div class="eyebrow">${d.mode === 'echo' ? `Echo Garden · race ${d.gen}` : 'Pure Time Trial'}</div>
        <div class="big-time">${formatTime(d.time)}</div>
        <div class="row" style="flex-wrap:wrap">
          ${d.isBest ? '<span class="badge gold">★ New best</span>' : ''}${delta}
          ${d.field > 1 ? `<span class="badge plain">Beat ${d.beaten} of ${d.field - 1} ghost${d.field === 2 ? '' : 's'}</span>` : ''}
        </div>
        <div class="laps">
          ${d.lapTimes.map((t, i) => `<div><label>Lap ${i + 1}</label><b>${formatTime(t)}</b></div>`).join('')}
          <div><label>Boosts · turbos</label><b>${d.boosts} · ${d.turbos}</b></div>
        </div>
        ${notes}
        <div class="actions">
          <button class="btn primary" data-act="restart" data-focus>Race again <kbd>Enter</kbd></button>
          ${d.mode === 'echo' ? '<button class="btn" data-act="memory">See the garden change</button>' : ''}
          <button class="btn" data-act="quit">Menu <kbd>Esc</kbd></button>
        </div>
      </div>`);
  }

  private note(n: ChangeNote, i = 0): string {
    return `<div class="note ${n.tone}" style="animation-delay:${0.25 + i * 0.12}s">${ICON[n.kind]}<div><b>${n.title}</b><span>${n.cause}</span></div></div>`;
  }

  ghosts(d: { mode: Mode; rows: GhostRow[]; show: boolean }): void {
    const rows = d.rows.length
      ? d.rows.map((r) => `
        <div class="ghost-row ${r.best ? 'best' : ''} ${r.hidden ? 'off' : ''}">
          <div class="swatch" style="color:${hex(r.color)}"></div>
          <div><b>${r.name}</b> ${r.best ? '<span class="tag">fastest</span>' : ''}<div class="muted" style="font-size:12.5px">${new Date(r.date).toLocaleString()} · garden gen ${r.gen}</div></div>
          <div class="t">${formatTime(r.time)}</div>
          <button class="icon-btn" title="${r.hidden ? 'Show' : 'Hide'} this ghost" data-act="ghostToggle" data-arg="${r.id}">${r.hidden ? ICON.eyeOff : ICON.eye}</button>
          <button class="icon-btn" title="Delete this ghost" data-act="ghostDelete" data-arg="${r.id}">${ICON.trash}</button>
          <span></span>
        </div>`).join('')
      : `<div class="empty">No ghosts here yet.<br>Finish a race in this mode and your run is recorded — position, rotation and events at 30 samples a second — then flown back beside you.</div>`;
    this.screen('ghosts', 'overlay', `
      <div class="panel">
        <div class="eyebrow">Race memory</div>
        <h2>Your <em>echoes</em></h2>
        <p class="muted" style="margin:6px 0 0;font-size:14px">Up to five real recordings race with you. The fastest is always kept; the rest are your most recent runs. Ghosts never collide.</p>
        <div class="row spread" style="margin-top:14px">
          <div class="seg">
            <button class="${d.mode === 'echo' ? 'on' : ''}" data-act="ghostMode" data-arg="echo">Echo Garden</button>
            <button class="${d.mode === 'pure' ? 'on' : ''}" data-act="ghostMode" data-arg="pure">Pure Time Trial</button>
          </div>
          <label class="row" style="font-size:14px">Show ghosts in races <span class="switch"><input type="checkbox" data-in="showGhosts" ${d.show ? 'checked' : ''}><i></i></span></label>
        </div>
        <div style="margin-top:14px">${rows}</div>
        <div class="actions"><button class="btn" data-act="back" data-focus>Back <kbd>Esc</kbd></button></div>
      </div>`);
  }

  settings(s: Settings, info: { gpu: string; level: string; ratio: number }): void {
    const sw = (key: keyof Settings): string => `<span class="switch"><input type="checkbox" data-in="${key}" ${s[key] ? 'checked' : ''}><i></i></span>`;
    const rng = (key: keyof Settings): string => `<input type="range" min="0" max="1" step="0.01" value="${s[key]}" data-in="${key}">`;
    const q = (['auto', 'low', 'medium', 'high'] as const).map((v) => `<button class="${s.quality === v ? 'on' : ''}" data-act="quality" data-arg="${v}">${v[0].toUpperCase() + v.slice(1)}</button>`).join('');
    this.screen('settings', 'overlay', `
      <div class="panel">
        <div class="eyebrow">Settings</div>
        <h2>Tune the <em>garden</em></h2>
        <div class="settings">
          <h4>Graphics</h4>
          <div class="field" style="grid-column:1/-1"><div>Detail level<small>Running “${info.level}” on ${info.gpu.replace(/ANGLE \(|, D3D11.*|\)$/g, '')} · render scale ${info.ratio.toFixed(2)}× (adapts to hold 60 fps). Changing detail reloads the garden.</small></div><div class="seg">${q}</div></div>
          <div class="field"><div>Bloom glow</div>${sw('bloom')}</div>
          <div class="field"><div>Soft shadows</div>${sw('shadows')}</div>
          <h4>Audio</h4>
          <div class="field"><div>Master</div>${rng('master')}</div>
          <div class="field"><div>Music</div>${rng('music')}</div>
          <div class="field"><div>Effects</div>${rng('sfx')}</div>
          <div class="field"><div>&nbsp;</div><span class="muted" style="font-size:12.5px">All sound is synthesised live</span></div>
          <h4>Controls</h4>
          <div class="field only-kb"><div>Auto-accelerate<small>Fly forward without holding W</small></div>${sw('autoThrottle')}</div>
          <div class="field"><div>Invert climb / dive</div>${sw('invertY')}</div>
        </div>
        ${this.keysHtml()}
        <div class="actions">
          <button class="btn primary" data-act="back" data-focus>Done <kbd>Esc</kbd></button>
          <button class="btn danger" data-act="resetGarden">Reset garden to pristine</button>
          <button class="btn danger" data-act="resetAll">Erase everything</button>
        </div>
      </div>`);
  }

  confirm(title: string, body: string, yesAct: string, yesLabel: string): void {
    this.screen('confirm', 'overlay', `
      <div class="panel narrow">
        <div class="eyebrow">Are you sure?</div>
        <h2>${title}</h2>
        <p class="muted" style="line-height:1.55">${body}</p>
        <div class="actions">
          <button class="btn" data-act="settings" data-focus>Cancel</button>
          <button class="btn danger" data-act="${yesAct}">${yesLabel}</button>
        </div>
      </div>`);
  }

  // ------------------------------------------------------------------ garden memory
  memory(d: { gens: GenCard[]; value: number; compare: boolean; view: string; sample: boolean }): void {
    const n = d.gens.length - 1;
    const ticks = d.gens.map((g) => `<span style="left:${n ? (g.gen / n) * 100 : 0}%" data-tick="${g.gen}">${g.gen === 0 ? 'Pristine' : g.gen}</span>`).join('');
    const views = [['fly', 'Fly-through'], ['mile', 'Sunflower Mile'], ['hill', 'Hilltop'], ['root', 'Root path'], ['gate', 'Lily Gate']]
      .map(([k, l]) => `<button class="btn small" data-act="memView" data-arg="${k}" data-view="${k}">${l}</button>`).join('');
    this.screenName = 'memory';
    this.root.querySelector<HTMLElement>('.vignette')!.style.opacity = '0.25';
    this.screenEl.innerHTML = `
      <div class="screen memory">
        <div class="top">
          <div class="panel head">
            <div class="eyebrow">Garden memory${d.sample ? ' · sample data' : ''}</div>
            <h2>The world you <em>made</em></h2>
            <p>Every generation is recomputed from your race history, so you can scrub through time. Your recorded ghosts keep flying while you do.</p>
          </div>
          <div class="row">
            <button class="btn" data-act="memCompare" data-cmp>${d.compare ? 'Hide' : 'Before / after'} split</button>
            <button class="btn" data-act="back">Back <kbd>Esc</kbd></button>
          </div>
        </div>
        <div class="panel side" data-side></div>
        <div class="split-line" data-split hidden><div class="lbl l">PRISTINE</div><div class="lbl r" data-splitlbl>NOW</div><div class="grab">↔</div></div>
        <div class="panel dock">
          <div class="row">
            <button class="btn primary" data-act="memPlay" data-play data-focus>▶ Play time-lapse</button>
            <div class="gen-num"><span data-gen>0</span><small>GENERATION</small></div>
            <div class="timeline">
              <input type="range" min="0" max="${Math.max(n, 0.0001)}" step="0.01" value="${d.value}" data-in="memGen" ${n === 0 ? 'disabled' : ''}>
              <div class="ticks">${ticks}</div>
            </div>
          </div>
          <div class="views">${views}</div>
        </div>
      </div>`;
    const grab = this.screenEl.querySelector<HTMLElement>('.grab')!;
    grab.addEventListener('pointerdown', (e) => {
      grab.setPointerCapture(e.pointerId);
      const move = (ev: PointerEvent): void => this.on.input('memSplit', ev.clientX / window.innerWidth);
      const up = (): void => { grab.removeEventListener('pointermove', move); grab.removeEventListener('pointerup', up); };
      grab.addEventListener('pointermove', move);
      grab.addEventListener('pointerup', up);
    });
    this.memorySync(d.gens, d.value, d.compare, 0.5, false, d.view);
  }

  memorySync(gens: GenCard[], value: number, compare: boolean, split: number, playing: boolean, view: string): void {
    const q = <T extends HTMLElement>(s: string): T | null => this.screenEl.querySelector<T>(s);
    const slider = q<HTMLInputElement>('[data-in="memGen"]');
    if (!slider) return;
    if (document.activeElement !== slider || playing) slider.value = String(value);
    const gi = Math.min(gens.length - 1, Math.round(value));
    q('[data-gen]')!.textContent = String(gi);
    q('[data-play]')!.textContent = playing ? '❚❚ Pause' : '▶ Play time-lapse';
    q('[data-cmp]')!.textContent = compare ? 'Hide split' : 'Before / after split';
    this.screenEl.querySelectorAll<HTMLElement>('[data-tick]').forEach((t) => t.classList.toggle('on', Number(t.dataset.tick) === gi));
    this.screenEl.querySelectorAll<HTMLElement>('[data-view]').forEach((t) => t.classList.toggle('primary', t.dataset.view === view));
    const line = q('[data-split]')!;
    line.hidden = !compare;
    line.style.left = `${split * 100}%`;
    q('[data-splitlbl]')!.textContent = gi === 0 ? 'PRISTINE' : `GENERATION ${gi}`;
    const side = q('[data-side]')!;
    const key = `side${gi}`;
    if (side.dataset.key !== key) {
      side.dataset.key = key;
      const g = gens[gi];
      side.innerHTML = gi === 0
        ? `<div class="eyebrow">Generation 0</div><h2 style="font-size:24px">Untouched</h2><p class="muted" style="font-size:13.5px;line-height:1.55">Every sunflower faces the sun. The Lily Gate is shut, the Old Root Path is half overgrown, and no wildflowers grow on the track.${gens.length === 1 ? '<br><br>Finish a race in Echo Garden mode to start changing it.' : ''}</p>`
        : `<div class="eyebrow">Generation ${gi}</div><h2 style="font-size:24px">${g.label}</h2><div class="notes">${g.notes.length ? g.notes.map((x) => this.note(x)).join('') : '<div class="muted">No visible change.</div>'}</div>`;
    }
  }

  // ------------------------------------------------------------------ tutorial + showcase
  coach(d: { index: number; total: number; title: string; text: string; keys: string; done: boolean } | null): void {
    if (!d) { this.dock.innerHTML = ''; return; }
    const dots = Array.from({ length: d.total }, (_, i) => `<i class="${i < d.index ? 'done' : i === d.index ? 'now' : ''}"></i>`).join('');
    this.dock.innerHTML = `
      <button class="btn small skip" data-act="skipTutorial">Skip tutorial <kbd>Enter</kbd></button>
      <div class="panel coach ${d.done ? 'ok' : ''}">
        <div class="eyebrow">Flight school · ${Math.min(d.index + 1, d.total)} / ${d.total}</div>
        <h3>${d.title}</h3><p>${d.text}</p><div class="k">${d.keys}</div><div class="dots">${dots}</div>
      </div>`;
  }

  caption(title: string | null, sub = '', badge = ''): void {
    if (title === null) { this.dock.innerHTML = ''; return; }
    this.dock.innerHTML = `<div class="bars"></div>
      <button class="btn small skip" data-act="endShowcase">Exit <kbd>Esc</kbd></button>
      ${badge ? `<div class="chip sample-badge"><i></i><span>${badge}</span></div>` : ''}
      <div class="caption"><b>${title}</b>${sub ? `<span>${sub}</span>` : ''}</div>`;
  }

  // ------------------------------------------------------------------ HUD
  hudShow(on: boolean): void { this.hud.classList.toggle('on', on); }

  hudSetup(d: { mode: Mode; gen: number; best: number | null; ghosts: { color: number; name: string; time: number }[] }): void {
    this.h.chip.classList.toggle('pure', d.mode === 'pure');
    this.set('mode', d.mode === 'echo' ? `Echo Garden · Gen ${d.gen}` : 'Pure Time Trial');
    this.set('best', d.best === null ? '—' : formatTime(d.best));
    this.h.ghosts.innerHTML = d.ghosts.map((g) => `<div class="ghost-chip" style="color:${hex(g.color)}"><i></i><span>${g.name} · ${formatTime(g.time)}</span></div>`).join('');
    this.h.delta.classList.remove('show');
    this.center.innerHTML = '';
  }

  hudUpdate(d: HudData): void {
    this.set('time', formatTime(d.time));
    this.set('lap', d.laps > 0 ? `LAP ${Math.min(d.lap + 1, d.laps)} / ${d.laps}` : 'FREE FLIGHT');
    this.set('speed', String(Math.round(d.speed * 2.4)));
    this.set('pos', d.field > 1 ? `${d.pos} / ${d.field}` : 'Solo');
    this.h.speedbox.classList.toggle('boost', d.boosting);
    this.h.nectar.style.transform = `scaleX(${Math.max(0, Math.min(1, d.nectar / 100))})`;
    this.h.nectarbox.classList.toggle('ready', d.boostReady);
    this.h.nectarbox.classList.toggle('skim', d.skim);
    this.h.drift.style.transform = `scaleX(${Math.max(0, Math.min(1, d.drift / 2))})`;
    const db = this.h.driftbox;
    db.className = `bar drift ${d.drifting ? 'on' : ''} ${d.tier ? 't' + d.tier : ''}`;
    this.h.wrong.hidden = !d.wrongWay;
  }

  /** Flash the split against the best ghost. */
  split(delta: number): void {
    const el = this.h.delta;
    el.textContent = `${formatDelta(delta)} vs best`;
    el.className = `delta show ${delta <= 0 ? 'ahead' : 'behind'}`;
    clearTimeout(this.deltaTimer);
    this.deltaTimer = window.setTimeout(() => el.classList.remove('show'), 2600);
  }

  count(label: string): void {
    this.center.innerHTML = `<div class="count">${label}</div>`;
  }
  banner(title: string, sub = ''): void {
    this.center.innerHTML = `<div class="banner"><b>${title}</b>${sub ? `<span>${sub}</span>` : ''}</div>`;
  }
  clearCenter(): void { this.center.innerHTML = ''; }

  toast(text: string, tone: 'gold' | 'pink' | 'cyan' | 'red' | 'green' | '' = ''): void {
    const el = document.createElement('div');
    el.className = `toast ${tone}`;
    el.textContent = text;
    this.toasts.appendChild(el);
    while (this.toasts.children.length > 3) this.toasts.firstElementChild!.remove();
    window.setTimeout(() => el.remove(), 2800);
  }

  clearToasts(): void { this.toasts.innerHTML = ''; }

  /** Divider for the showcase's before/after wipe (0..1 across the screen), or null to remove it. */
  wipe(x: number | null): void {
    let el = this.root.querySelector<HTMLElement>('.wipe');
    if (x === null) { el?.remove(); return; }
    if (!el) {
      el = document.createElement('div');
      el.className = 'split-line wipe';
      el.innerHTML = '<div class="lbl l">PRISTINE</div><div class="lbl r">AFTER 6 RACES</div>';
      this.root.appendChild(el);
    }
    el.style.left = `${x * 100}%`;
  }

  perf(text: string | null): void {
    this.perfEl.hidden = text === null;
    if (text !== null) this.perfEl.textContent = text;
  }

  // ------------------------------------------------------------------ minimap
  mapInit(track: Track): void {
    this.track = track;
    const m = track.main;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < m.count; i++) {
      minX = Math.min(minX, m.px[i]); maxX = Math.max(maxX, m.px[i]);
      minZ = Math.min(minZ, m.pz[i]); maxZ = Math.max(maxZ, m.pz[i]);
    }
    const W = this.map.width;
    const H = this.map.height;
    const k = Math.min((W - 44) / (maxX - minX), (H - 44) / (maxZ - minZ));
    this.mapT = { k, ox: W / 2 - ((minX + maxX) / 2) * k, oz: H / 2 - ((minZ + maxZ) / 2) * k };
  }

  map2d(dots: MapDot[], lilyOpen: boolean, vines: number): void {
    const track = this.track;
    if (!track) return;
    const { k, ox, oz } = this.mapT;
    const key = `${lilyOpen}:${vines.toFixed(2)}`;
    if (!this.mapBase || this.mapKey !== key) {
      this.mapKey = key;
      const cv = this.mapBase ?? document.createElement('canvas');
      cv.width = this.map.width;
      cv.height = this.map.height;
      const g = cv.getContext('2d')!;
      g.clearRect(0, 0, cv.width, cv.height);
      g.lineJoin = 'round';
      g.lineCap = 'round';
      const trace = (p: Track['main']): void => {
        g.beginPath();
        for (let i = 0; i <= p.count; i += 3) {
          const j = Math.min(i, p.count);
          if (i === 0) g.moveTo(p.px[j] * k + ox, p.pz[j] * k + oz);
          else g.lineTo(p.px[j] * k + ox, p.pz[j] * k + oz);
        }
        if (p.closed) g.closePath();
      };
      for (const br of track.branches) {
        trace(br.path);
        g.lineWidth = 5;
        const open = br.id !== LILY || lilyOpen;
        g.setLineDash(open ? [] : [5, 7]);
        g.strokeStyle = br.id === LILY ? (open ? '#ff8fc8' : 'rgba(255,143,200,0.4)') : `rgba(${Math.round(160 - vines * 60)},${Math.round(200 - vines * 40)},110,0.9)`;
        g.stroke();
      }
      g.setLineDash([]);
      trace(track.main);
      g.lineWidth = 11;
      g.strokeStyle = 'rgba(20,13,6,0.75)';
      g.stroke();
      g.lineWidth = 7;
      g.strokeStyle = '#f2dfae';
      g.stroke();
      g.fillStyle = '#fff';
      g.fillRect(track.main.px[0] * k + ox - 2, track.main.pz[0] * k + oz - 9, 4, 18);
      this.mapBase = cv;
    }
    const g = this.map.getContext('2d')!;
    g.clearRect(0, 0, this.map.width, this.map.height);
    g.drawImage(this.mapBase, 0, 0);
    for (const d of dots) {
      g.beginPath();
      g.arc(d.x * k + ox, d.z * k + oz, d.r, 0, Math.PI * 2);
      g.fillStyle = d.color;
      g.shadowColor = d.color;
      g.shadowBlur = 10;
      g.fill();
    }
    g.shadowBlur = 0;
  }
}

export const ghostName = (i: number): string => GHOST_NAMES[i % GHOST_NAMES.length];
export const ghostColor = (i: number): number => GHOST_COLORS[i % GHOST_COLORS.length];
export { GATE_NEED };
