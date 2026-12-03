/** Game — owns the frame loop and every transition between screens. */
import { Color, Frustum, Matrix4, Sphere, Vector3 } from 'three';
import { AudioEngine } from './audio/audio';
import { GATE_NEED, GHOST_COLORS, GHOST_NAMES, LAPS, LILY, MAX_GHOSTS, Mode, ROOT, SIM_DT } from './core/config';
import { Input } from './core/input';
import { angleDiff, formatTime, lerp, lerpAngle, sat } from './core/math';
import { Settings, Store } from './core/store';
import {
  ChangeNote, GardenState, GardenVisual, cloneVisual, describeChanges, evolve, foldHistory, gatePassable, lerpVisual, toVisual,
} from './garden/evolution';
import { BeeModel, BeeMood, calmMood } from './render/bee';
import { WIND } from './render/fx';
import { GardenView } from './render/gardenView';
import { Motes, Particles, SpeedLines, Trail, pointScale } from './render/particles';
import { Scenery } from './render/scenery';
import { CameraRig, Stage } from './render/stage';
import { GhostData, GhostPose, makePose, samplePose, timeAtProgress } from './sim/ghost';
import { DEFAULT_PILOT, Pilot, PilotProfile } from './sim/pilot';
import { InputFrame, RaceEvent, RaceSim } from './sim/race';
import { ShowcaseData, buildShowcase } from './sim/showcase';
import { TouchControls } from './ui/touch';
import { GenCard, MapDot, ResultsData, UI } from './ui/ui';
import { scatterFlora } from './world/flora';
import { Layout, buildLayout } from './world/layout';
import { Terrain } from './world/terrain';
import { Track, makePoint } from './world/track';

type Phase = 'title' | 'menu' | 'countdown' | 'racing' | 'finished' | 'paused' | 'tutorial' | 'memory' | 'showcase';

interface Hero {
  x: number; y: number; z: number; yaw: number; pitch: number; bank: number; velYaw: number; speed: number;
  boost: number; drift: number; tier: number; steer: number; stun: boolean; wind: boolean; skim: boolean; region: number;
  show: boolean;
}

interface Actor { model: BeeModel; trail: Trail; pose: GhostPose; mood: BeeMood; alpha: number }
interface RaceGhost { g: GhostData; slot: number }

const hexStr = (n: number): string => '#' + n.toString(16).padStart(6, '0');
const CRUISE: PilotProfile = { ...DEFAULT_PILOT, name: 'cruise', pace: 0.62, boost: false, drift: false, nectar: 'ripe', wobble: 2.2, seed: 4 };

export class Game {
  readonly store: Store;
  readonly track = new Track();
  readonly layout: Layout;
  readonly terrain: Terrain;
  readonly stage: Stage;
  readonly scenery: Scenery;
  readonly garden: GardenView;
  readonly ui: UI;
  readonly audio = new AudioEngine();
  readonly input = new Input();
  private readonly touchpad: TouchControls;
  /** True when the player is using a touch screen: on-screen controls and touch wording are shown. */
  private touchMode = false;
  private readonly particles = new Particles(2600);
  private readonly motes: Motes;
  private readonly lines = new SpeedLines();
  private readonly rig: CameraRig;
  private readonly bee = new BeeModel();
  private readonly beeTrail = new Trail(new Color(1.0, 0.62, 0.16), 22, 0.3, 0.5);
  private readonly actors: Actor[] = [];
  private readonly mood = calmMood();
  private readonly hero: Hero = {
    x: 0, y: 5, z: 0, yaw: 0, pitch: 0, bank: 0, velYaw: 0, speed: 0, boost: 0, drift: 0, tier: 0, steer: 0,
    stun: false, wind: false, skim: false, region: -1, show: true,
  };
  private readonly prev = { x: 0, y: 0, z: 0, yaw: 0 };
  private readonly focus = new Vector3();
  private readonly tmp = new Vector3();
  private readonly pt = makePoint();

  private states: GardenState[] = [];
  private visuals: GardenVisual[] = [];
  private readonly scratch: GardenVisual;
  private shown: GardenVisual;

  private phase: Phase = 'title';
  private mode: Mode = 'echo';
  private sim: RaceSim | null = null;
  private pilot: Pilot | null = null;
  private debugPilot: Pilot | null = null;
  private acc = 0;
  private time = 0;
  private last = 0;
  private raceGhosts: RaceGhost[] = [];
  private best: GhostData | null = null;
  private countT = 0;
  private countN = 0;
  private resultsT = -1;
  private pendingResults: ResultsData | null = null;
  private morph: { from: GardenVisual; to: GardenVisual; t: number; gate: boolean } | null = null;
  private hudT = 0;
  private emitAcc = 0;
  private perfOn = false;
  private ghostMode: Mode = 'echo';
  private shotIndex = -1;
  private tut = { i: 0, a: 0, b: 0, n: 0, done: 0 };
  private mem = {
    value: 0, last: -1, compare: false, split: 0.5, playing: false, view: 'fly', flyS: 0, t: 0, sample: false,
    gens: [] as GenCard[], visuals: [] as GardenVisual[], ghosts: [] as RaceGhost[],
  };
  private sc: { data: ShowcaseData; t: number; shot: number; ended: boolean } | null = null;
  private showcaseCache: ShowcaseData | null = null;

  constructor(canvas: HTMLCanvasElement, uiRoot: HTMLElement) {
    this.store = new Store(window.localStorage);
    const s = this.store.settings;
    this.layout = buildLayout(this.track);
    this.terrain = new Terrain(this.track);
    this.stage = new Stage(canvas, s.quality, s.bloom, s.shadows);
    const spec = this.stage.spec;
    const flora = scatterFlora(this.track, this.terrain, spec.density);
    this.scenery = new Scenery(this.track, this.layout, this.terrain, flora, { texSize: spec.texSize, shadows: true });
    this.scenery.sun.shadow.mapSize.set(spec.shadowMap, spec.shadowMap);
    this.garden = new GardenView(this.track, this.layout, flora, { shadows: true });
    this.motes = new Motes(spec.motes);
    this.rig = new CameraRig(this.stage.camera, this.terrain);
    this.stage.scene.add(this.scenery.group, this.garden.group, this.particles.points, this.motes.points, this.bee.root, this.beeTrail.mesh);
    this.stage.camera.add(this.lines.lines);
    for (let i = 0; i < MAX_GHOSTS; i++) {
      const model = new BeeModel(GHOST_COLORS[i]);
      const c = new Color(GHOST_COLORS[i]);
      const trail = new Trail(c.multiplyScalar(1.2), 16, 0.2, 0.6);
      model.root.visible = false;
      this.stage.scene.add(model.root, trail.mesh);
      this.actors.push({ model, trail, pose: makePose(), mood: calmMood(), alpha: 0 });
    }

    this.states = foldHistory(this.layout, this.store.summaries);
    this.visuals = this.states.map(toVisual);
    this.scratch = cloneVisual(this.visuals[0]);
    this.shown = this.visuals[this.visuals.length - 1];
    this.garden.apply(this.shown);

    this.ui = new UI(uiRoot, { act: (a, arg) => this.act(a, arg), input: (n, v) => this.onInput(n, v) });
    this.ui.mapInit(this.track);
    this.touchpad = new TouchControls(uiRoot, this.input.touch);
    this.touchpad.onPause = () => this.act('pause');
    this.applySettings();
    this.input.onPress = (code, e) => this.onKey(code, e);
    this.setTouchMode(window.matchMedia('(pointer: coarse)').matches);
    window.addEventListener('pointerdown', (e) => {
      this.audio.unlock();
      if (e.pointerType === 'touch') this.setTouchMode(true);
    }, { capture: true });
    // iOS Safari only lets audio start from the end of a touch.
    window.addEventListener('touchend', () => this.audio.unlock(), { passive: true });
    // A tap or click on the title (or at the end of the showcase) does what "press any key" does.
    window.addEventListener('click', (e) => {
      if ((e.target as Element | null)?.closest?.('button, input, a, .touchpad')) return;
      if (this.phase === 'title') {
        this.audio.unlock();
        this.audio.play('click');
        this.toMenu(true);
        this.goFullscreen();
      } else if (this.phase === 'showcase' && this.sc?.ended) {
        this.ui.caption(null);
        this.sc = null;
        this.startRace('echo');
      }
    });
    // Leaving the page mid-race (a call, switching apps) pauses instead of crashing into a wall.
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && (this.phase === 'racing' || this.phase === 'countdown')) this.act('pause');
    });
    window.addEventListener('resize', () => this.stage.resize());
    this.perfOn = new URLSearchParams(location.search).has('perf');

    this.toTitle();
    this.last = performance.now();
    requestAnimationFrame(this.frame);
  }

  // ===================================================================== state transitions
  private applySettings(): void {
    const s = this.store.settings;
    this.audio.setVolumes(s.master, s.music, s.sfx);
    this.input.autoThrottle = s.autoThrottle;
    this.input.invertY = s.invertY;
    this.stage.setBloom(s.bloom);
  }

  private show(v: GardenVisual): void {
    this.shown = v;
    this.garden.apply(v);
  }

  private get latest(): GardenVisual { return this.visuals[this.visuals.length - 1]; }
  private get gen(): number { return this.states.length - 1; }

  /** Background flight for the title and menus: the autopilot cruising the player's own garden. */
  private attract(): void {
    this.sim = new RaceSim(this.track, this.layout, this.states[this.states.length - 1], { practice: true });
    this.pilot = new Pilot(this.sim, CRUISE);
    this.acc = 0;
    this.hero.show = true;
    this.raceGhosts = [];
    this.morph = null;
    this.show(this.latest);
    this.beeTrail.reset();
    this.shotIndex = -1;
    this.ui.hudShow(false);
    this.ui.coach(null);
    this.ui.clearCenter();
    this.audio.intensity = 0;
    this.scenery.setNextArch(-2);
  }

  private toTitle(): void {
    this.phase = 'title';
    this.attract();
    this.ui.title();
  }

  private toMenu(keepFlight = false): void {
    if (!keepFlight || !this.sim || !this.sim.practice || this.phase === 'tutorial') this.attract();
    this.phase = 'menu';
    this.ui.menu({
      gen: this.gen, best: this.store.best(this.mode)?.time ?? null,
      ghosts: this.store.ghosts.echo.length + this.store.ghosts.pure.length,
      races: this.store.summaries.length, tutorialDone: this.store.tutorialDone, mode: this.mode,
    });
  }

  private startRace(mode: Mode): void {
    this.mode = mode;
    const state = mode === 'echo' ? this.states[this.states.length - 1] : this.states[0];
    this.show(mode === 'echo' ? this.latest : this.visuals[0]);
    this.sim = new RaceSim(this.track, this.layout, state, { laps: LAPS });
    this.pilot = null;
    this.acc = 0;
    this.morph = null;
    this.resultsT = -1;
    this.pendingResults = null;
    const all = this.store.ghosts[mode];
    this.raceGhosts = this.store.settings.showGhosts
      ? all.map((g, i) => ({ g, slot: i % MAX_GHOSTS })).filter((r) => !this.store.hidden.has(r.g.id))
      : [];
    this.best = this.store.best(mode);
    for (const a of this.actors) a.trail.reset();
    this.beeTrail.reset();
    this.particles.clear();
    this.hero.show = true;
    this.phase = 'countdown';
    this.countT = 3.25;
    this.countN = 4;
    this.rig.snap();
    this.input.clear();
    this.ui.clearScreen();
    this.ui.clearToasts();
    this.ui.coach(null);
    this.ui.hudSetup({
      mode, gen: mode === 'echo' ? this.gen : 0, best: this.best?.time ?? null,
      ghosts: this.raceGhosts.map((r) => ({ color: GHOST_COLORS[r.slot], name: GHOST_NAMES[r.slot], time: r.g.time })),
    });
    this.ui.hudShow(true);
    this.scenery.setNextArch(0);
    this.audio.intensity = 0.4;
    this.heroFromSim(1);
  }

  private finishRace(): void {
    const sim = this.sim!;
    const data = this.commitRace(sim);
    this.phase = 'finished';
    this.pilot = new Pilot(sim, { ...CRUISE, pace: 0.5 });
    this.debugPilot = null;
    this.pendingResults = data;
    this.resultsT = 1.5;
    this.ui.banner('Finished!', formatTime(sim.finishTime));
    this.audio.play('finish');
    if (data.isBest) this.audio.play('record');
    this.audio.intensity = 0.15;
    this.scenery.setNextArch(-2);
  }

  /** Store the ghost, fold the race into the garden, save. Shared by real and debug-simulated races. */
  private commitRace(sim: RaceSim): ResultsData {
    const mode = this.mode;
    const date = Date.now();
    const id = `${date.toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
    const prevBest = this.store.best(mode)?.time ?? null;
    let beaten = 0;
    for (const r of this.raceGhosts) if (sim.finishTime < r.g.time) beaten++;
    const field = this.raceGhosts.length + 1;
    let notes: ChangeNote[] = [];
    let gen = 0;
    if (mode === 'echo') {
      const summary = sim.summary(id, date);
      const prev = this.states[this.states.length - 1];
      const next = evolve(prev, summary);
      notes = describeChanges(prev, next, summary, this.layout, this.garden.sunflowerBins);
      this.store.summaries.push(summary);
      this.states.push(next);
      this.visuals.push(toVisual(next));
      gen = next.gen;
      this.morph = {
        from: this.visuals[this.visuals.length - 2], to: this.latest, t: -2.2,
        gate: !gatePassable(prev) && gatePassable(next),
      };
    }
    this.store.addGhost({
      id, mode, time: sim.finishTime, date, gen: mode === 'echo' ? gen - 1 : 0, laps: sim.laps,
      lapTimes: sim.lapTimes.slice(), frames: sim.ghostFrames(), log: sim.log.slice(),
    });
    this.store.save();
    return {
      mode, time: sim.finishTime, prevBest, isBest: prevBest === null || sim.finishTime < prevBest, lapTimes: sim.lapTimes.slice(),
      notes, gen, beaten, field, boosts: sim.stats.boosts, turbos: sim.stats.turbos, topSpeed: sim.stats.topSpeed,
    };
  }

  private startTutorial(): void {
    this.mode = 'echo';
    this.show(this.latest);
    this.sim = new RaceSim(this.track, this.layout, this.states[this.states.length - 1], { practice: true });
    this.pilot = null;
    this.acc = 0;
    this.raceGhosts = [];
    this.phase = 'tutorial';
    this.tut = { i: 0, a: 0, b: 0, n: 0, done: 0 };
    this.rig.snap();
    this.input.clear();
    this.ui.clearScreen();
    this.ui.hudSetup({ mode: 'echo', gen: this.gen, best: null, ghosts: [] });
    this.ui.hudShow(true);
    this.beeTrail.reset();
    this.audio.intensity = 0.2;
    this.coach();
    this.heroFromSim(1);
  }

  private genCards(states: GardenState[], notesOf: (i: number) => ChangeNote[], labelOf: (i: number) => string): GenCard[] {
    return states.map((s, i) => ({ gen: s.gen, label: i === 0 ? 'Pristine' : labelOf(i), notes: i === 0 ? [] : notesOf(i) }));
  }

  private toMemory(sample = false, jumpToEnd = true): void {
    const m = this.mem;
    if (sample && this.sc) {
      const d = this.sc.data;
      m.visuals = d.visuals;
      m.gens = this.genCards(d.states, (i) => d.notes[i - 1], (i) => `Sample race ${i} · ${formatTime(d.times[i - 1])}`);
      m.ghosts = d.ghosts.slice(0, MAX_GHOSTS).map((g, i) => ({ g, slot: i }));
    } else {
      const sums = this.store.summaries;
      m.visuals = this.visuals;
      m.gens = this.genCards(
        this.states,
        (i) => describeChanges(this.states[i - 1], this.states[i], sums[i - 1], this.layout, this.garden.sunflowerBins),
        (i) => `Race ${i} · ${formatTime(sums[i - 1].time)}`,
      );
      m.ghosts = this.store.ghosts.echo.map((g, i) => ({ g, slot: i % MAX_GHOSTS }));
    }
    m.sample = sample;
    m.value = jumpToEnd ? m.visuals.length - 1 : 0;
    m.last = -1;
    m.compare = false;
    m.playing = false;
    m.t = 0;
    this.phase = 'memory';
    this.sim = null;
    this.pilot = null;
    this.morph = null;
    this.hero.show = false;
    this.raceGhosts = m.ghosts;
    for (const a of this.actors) a.trail.reset();
    this.beeTrail.reset();
    this.ui.hudShow(false);
    this.ui.clearCenter();
    this.ui.coach(null);
    this.ui.memory({ gens: m.gens, value: m.value, compare: false, view: m.view, sample });
    this.rig.snap();
    this.audio.intensity = 0;
    this.scenery.setNextArch(-2);
  }

  private startShowcase(): void {
    if (!this.showcaseCache) this.showcaseCache = buildShowcase(this.track, this.layout, this.garden.sunflowerBins);
    this.sc = { data: this.showcaseCache, t: 0, shot: -1, ended: false };
    this.phase = 'showcase';
    this.sim = null;
    this.pilot = null;
    this.morph = null;
    this.raceGhosts = [];
    this.ui.clearScreen();
    this.ui.hudShow(false);
    this.ui.clearCenter();
    for (const a of this.actors) a.trail.reset();
    this.beeTrail.reset();
    this.audio.intensity = 0.5;
    this.scenery.setNextArch(-2);
  }

  // ===================================================================== input
  private setTouchMode(on: boolean): void {
    if (on === this.touchMode) return;
    this.touchMode = on;
    document.documentElement.classList.toggle('touch', on);
  }

  /** On phones, go full screen and hold landscape where the browser allows it (Android Chrome does; iPhone Safari does not). */
  private goFullscreen(): void {
    if (!this.touchMode || document.fullscreenElement) return;
    const el = document.documentElement;
    if (typeof el.requestFullscreen !== 'function') return;
    el.requestFullscreen({ navigationUI: 'hide' })
      .then(() => (screen.orientation as unknown as { lock?: (o: string) => Promise<void> }).lock?.('landscape'))
      .catch(() => {});
  }

  private onKey(code: string, e?: KeyboardEvent): void {
    this.audio.unlock();
    // A real game key means a keyboard is in use: hide the on-screen controls.
    if (/^(Key|Arrow|Digit)|^(Space|Enter|Escape|ShiftLeft|ShiftRight)$/.test(code)) this.setTouchMode(false);
    if (code === 'F3') { this.perfOn = !this.perfOn; if (!this.perfOn) this.ui.perf(null); return; }
    switch (this.phase) {
      case 'title':
        // The key that dismisses the title must not also press the menu button that gains focus.
        e?.preventDefault();
        this.audio.play('click');
        this.toMenu(true);
        return;
      case 'menu':
        if (code === 'Escape') {
          if (this.ui.screenName === 'menu') this.toTitle();
          else this.act('back');
        } else if (this.ui.nav(code)) this.audio.play('hover');
        return;
      case 'countdown':
      case 'racing':
        if (code === 'Escape' || code === 'KeyP') this.act('pause');
        else if (code === 'KeyR') this.act('restart');
        else if (code === 'KeyG') this.toggleGhosts();
        return;
      case 'tutorial':
        if (code === 'Escape') this.toMenu();
        else if (code === 'Enter') this.act('skipTutorial');
        return;
      case 'paused':
        if (code === 'Escape' || code === 'KeyP') this.act('resume');
        else if (code === 'KeyR') this.act('restart');
        else this.ui.nav(code);
        return;
      case 'finished':
        if (code === 'KeyR' || (code === 'Enter' && this.ui.screenName === 'results' && document.activeElement?.tagName !== 'BUTTON')) this.act('restart');
        else if (code === 'Escape') this.act('quit');
        else this.ui.nav(code);
        return;
      case 'memory':
        if (code === 'Escape') this.act('back');
        else if (code === 'Space') this.act('memPlay');
        return;
      case 'showcase':
        if (code === 'Escape') { this.ui.caption(null); this.ui.wipe(null); this.sc = null; this.toMenu(); }
        else if (this.sc?.ended) { e?.preventDefault(); this.ui.caption(null); this.sc = null; this.startRace('echo'); }
        return;
    }
  }

  private toggleGhosts(): void {
    const s = this.store.settings;
    s.showGhosts = !s.showGhosts;
    this.store.save();
    if (!s.showGhosts) this.raceGhosts = [];
    else this.raceGhosts = this.store.ghosts[this.mode].map((g, i) => ({ g, slot: i % MAX_GHOSTS })).filter((r) => !this.store.hidden.has(r.g.id));
    this.ui.toast(s.showGhosts ? 'Ghosts on' : 'Ghosts off', 'cyan');
  }

  private act(a: string, arg?: string): void {
    if (a === 'hover') { this.audio.play('hover'); return; }
    this.audio.unlock();
    this.audio.play(a === 'back' || a === 'quit' ? 'back' : 'click');
    switch (a) {
      case 'play':
        if (!this.store.tutorialDone && this.store.summaries.length === 0 && this.store.ghosts.pure.length === 0) this.startTutorial();
        else this.startRace(this.mode);
        break;
      case 'start': this.startRace(arg === 'pure' ? 'pure' : 'echo'); break;
      case 'modes':
        this.ui.modes({ gen: this.gen, bestEcho: this.store.best('echo')?.time ?? null, bestPure: this.store.best('pure')?.time ?? null });
        break;
      case 'tutorial': this.startTutorial(); break;
      case 'skipTutorial':
        this.store.tutorialDone = true;
        this.store.save();
        this.startRace('echo');
        break;
      case 'memory': this.toMemory(false); break;
      case 'ghosts': this.showGhosts(); break;
      case 'ghostMode': this.ghostMode = arg === 'pure' ? 'pure' : 'echo'; this.showGhosts(); break;
      case 'ghostToggle':
        if (arg) { if (this.store.hidden.has(arg)) this.store.hidden.delete(arg); else this.store.hidden.add(arg); this.store.save(); }
        this.showGhosts();
        break;
      case 'ghostDelete': if (arg) this.store.removeGhost(arg); this.showGhosts(); break;
      case 'settings': this.showSettings(); break;
      case 'quality':
        this.store.settings.quality = (arg ?? 'auto') as Settings['quality'];
        this.store.save();
        location.reload();
        break;
      case 'resetGarden':
        this.ui.confirm('Reset the garden?', 'Your Echo Garden returns to generation 0 and its race history and echo ghosts are erased. Pure Time Trial ghosts and settings are kept. This cannot be undone.', 'resetGardenYes', 'Reset garden');
        break;
      case 'resetGardenYes':
        this.store.resetGarden();
        this.rebuildHistory();
        this.toMenu();
        this.ui.toast('The garden is pristine again', 'green');
        break;
      case 'resetAll':
        this.ui.confirm('Erase everything?', 'All ghosts, race history and settings will be deleted from this browser. This cannot be undone.', 'resetAllYes', 'Erase everything');
        break;
      case 'resetAllYes':
        this.store.resetAll();
        this.store.save();
        this.rebuildHistory();
        this.applySettings();
        this.toMenu();
        break;
      case 'showcase': this.startShowcase(); break;
      case 'endShowcase':
        if (this.phase === 'showcase') { this.ui.caption(null); this.ui.wipe(null); this.sc = null; this.toMenu(); }
        break;
      case 'back':
        if (this.phase === 'memory') { const s = this.mem.sample; this.sc = null; this.toMenu(); if (s) this.show(this.latest); }
        else this.toMenu(true);
        break;
      case 'pause':
        if (this.phase === 'racing' || this.phase === 'countdown') {
          this.pausedFrom = this.phase;
          this.phase = 'paused';
          this.ui.pause();
        }
        break;
      case 'resume':
        if (this.phase === 'paused') { this.phase = this.pausedFrom; this.ui.clearScreen(); this.input.clear(); }
        break;
      case 'restart': this.startRace(this.mode); break;
      case 'quit': this.toMenu(); break;
      case 'memPlay': {
        const m = this.mem;
        const n = m.visuals.length - 1;
        if (n === 0) { this.ui.toast('Finish an Echo Garden race first', 'gold'); break; }
        if (!m.playing && m.value >= n - 0.001) m.value = 0;
        m.playing = !m.playing;
        if (m.playing) this.audio.play('bloom');
        break;
      }
      case 'memCompare':
        this.mem.compare = !this.mem.compare;
        if (!this.mem.compare) this.mem.last = -1;
        break;
      case 'memView': this.mem.view = arg ?? 'fly'; this.rig.snap(); break;
    }
  }
  private pausedFrom: Phase = 'racing';
  private goShown = false;

  private rebuildHistory(): void {
    this.states = foldHistory(this.layout, this.store.summaries);
    this.visuals = this.states.map(toVisual);
    this.show(this.latest);
  }

  private showGhosts(): void {
    const list = this.store.ghosts[this.ghostMode];
    const best = this.store.best(this.ghostMode);
    this.ui.ghosts({
      mode: this.ghostMode, show: this.store.settings.showGhosts,
      rows: list.map((g, i) => ({
        id: g.id, color: GHOST_COLORS[i % MAX_GHOSTS], name: GHOST_NAMES[i % MAX_GHOSTS], time: g.time, date: g.date,
        gen: g.gen, best: g === best, hidden: this.store.hidden.has(g.id),
      })),
    });
  }

  private showSettings(): void {
    this.ui.settings(this.store.settings, { gpu: this.stage.gpu, level: this.stage.level, ratio: this.stage.pixelRatio });
  }

  private onInput(name: string, value: number | boolean | string): void {
    const m = this.mem;
    if (name === 'memGen') { m.value = Number(value); m.playing = false; return; }
    if (name === 'memSplit') { m.split = sat(Number(value)); return; }
    const s = this.store.settings as unknown as Record<string, number | boolean | string>;
    if (name in s) {
      s[name] = value;
      this.applySettings();
      if (name === 'shadows') this.stage.setShadows(!!value);
      this.store.save();
    }
  }

  // ===================================================================== frame
  private frame = (now: number): void => {
    requestAnimationFrame(this.frame);
    const raw = (now - this.last) / 1000;
    this.last = now;
    if (raw > 0 && raw < 1) this.stage.tick(raw);
    const dt = Math.min(0.05, Math.max(0.0001, raw));
    this.update(dt);
    this.render();
  };

  private update(dt: number): void {
    this.time += dt;
    switch (this.phase) {
      case 'title':
      case 'menu':
        this.advance(dt, () => this.pilot!.input());
        this.cineCam(dt);
        break;
      case 'countdown': this.updateCountdown(dt); break;
      case 'racing':
        this.advance(dt, () => (this.debugPilot ? this.debugPilot.input() : this.input.frame(SIM_DT)));
        this.rig.chase(dt, this.hero);
        if (this.goShown && this.sim && this.sim.time > 1) { this.goShown = false; this.ui.clearCenter(); }
        break;
      case 'finished':
        this.advance(dt, () => this.pilot!.input());
        this.rig.orbit(dt, this.hero.x, this.hero.y + 0.6, this.hero.z, 8.5, 3, this.hero.velYaw + Math.PI + Math.sin(this.time * 0.4) * 1.1, 52, 6);
        if (this.resultsT > 0 && (this.resultsT -= dt) <= 0 && this.pendingResults) {
          this.ui.clearCenter();
          this.ui.clearToasts();
          this.ui.hudShow(false);
          this.ui.results(this.pendingResults);
        }
        break;
      case 'tutorial':
        this.advance(dt, () => this.input.frame(SIM_DT));
        this.rig.chase(dt, this.hero);
        this.updateTutorial(dt);
        break;
      case 'paused': break;
      case 'memory': this.updateMemory(dt); break;
      case 'showcase': this.updateShowcase(dt); break;
    }
    const p = this.phase;
    this.touchpad.setActive(this.touchMode && (p === 'countdown' || p === 'racing' || p === 'tutorial'));
    this.updateMorph(dt);

    // ---- hero bee
    const h = this.hero;
    this.bee.root.visible = h.show;
    if (h.show) {
      this.bee.setPose(h.x, h.y, h.z, h.yaw, h.pitch, h.bank);
      const m = this.mood;
      m.speed = sat(h.speed / 58);
      m.boost = h.boost;
      m.drift = h.drift;
      m.steer = h.steer;
      m.stunned = h.stun;
      m.happy = this.phase === 'finished' ? 1 : 0;
      this.bee.update(dt, this.time, m);
      if (this.phase !== 'paused') {
        this.beeTrail.push(h.x - Math.sin(h.yaw) * 1.2, h.y, h.z - Math.cos(h.yaw) * 1.2, this.stage.camera);
        this.beeTrail.mesh.visible = this.beeTrail.mesh.visible && (h.boost > 0.05 || h.wind || h.tier > 0);
        this.emit(dt);
      }
      this.focus.set(h.x, h.y, h.z);
    }
    WIND.uTime.value = this.time;
    WIND.uBee.value.set(h.show ? h.x : 0, h.show ? h.y : -999, h.show ? h.z : 0);

    // ---- ghosts
    const gt = this.phase === 'memory' ? this.mem.t : this.phase === 'showcase' ? this.scGhostT : this.sim && !this.sim.practice ? this.sim.time : -1;
    this.syncGhosts(dt, this.phase === 'countdown' ? 0 : gt);

    // ---- world
    const cam = this.stage.camera;
    const scale = pointScale(cam, this.stage.height * this.stage.pixelRatio);
    this.scenery.update(this.time, cam.position, this.focus);
    this.garden.update(this.time, dt, this.sim, scale);
    this.cull();
    if (this.phase !== 'paused') this.particles.update(dt);
    this.particles.mat.uniforms.uScale.value = scale;
    this.motes.update(this.time, cam.position, scale);
    this.lines.update(dt, h.show && this.phase !== 'finished' ? sat((h.speed - 46) / 18) : 0, h.speed);

    const flying = h.show && this.phase !== 'paused' && this.phase !== 'memory';
    this.audio.flight(flying, sat(h.speed / 60), h.boost, h.drift > 0, h.tier);

    if (this.phase === 'racing' || this.phase === 'countdown' || this.phase === 'tutorial') this.updateHud(dt);
    if (this.perfOn) {
      const i = this.stage.info();
      this.ui.perf(
        `${this.stage.fps.toFixed(0)} fps  ${this.stage.frameMs.toFixed(1)} ms\n` +
        `scale ${this.stage.pixelRatio.toFixed(2)}  ${Math.round(this.stage.width * this.stage.pixelRatio)}x${Math.round(this.stage.height * this.stage.pixelRatio)}\n` +
        `calls ${i.calls}  tris ${(i.triangles / 1000).toFixed(0)}k  particles ${this.particles.alive}\n` +
        `${this.stage.level} · ${this.stage.gpu.slice(0, 48)}`,
      );
    }
  }

  private render(): void {
    const m = this.mem;
    if (this.phase === 'memory' && m.compare) {
      this.stage.renderSplit(() => this.garden.apply(m.visuals[0]), () => this.garden.apply(this.shown), m.split);
    } else if (this.phase === 'showcase' && this.scSplit >= 0 && this.sc) {
      const d = this.sc.data;
      this.stage.renderSplit(() => this.garden.apply(d.visuals[0]), () => this.garden.apply(d.visuals[d.visuals.length - 1]), this.scSplit);
    } else {
      this.stage.render();
    }
  }

  /**
   * Chunk-level frustum + distance culling. Plants are instanced per lap sector,
   * so one sphere test hides or shows a whole stretch of garden. Spheres are
   * padded so shadow casters just outside the view still drop their shadows in.
   */
  private cull(): void {
    const cam = this.stage.camera;
    cam.updateMatrixWorld();
    FRUSTUM.setFromProjectionMatrix(PV.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    for (const list of [this.scenery.culled, this.garden.culled]) {
      for (const c of list) {
        const d = Math.hypot(c.x - cam.position.x, c.z - cam.position.z) - c.r;
        if (d > 520) { c.obj.visible = false; continue; }
        SPHERE.center.set(c.x, this.focus.y + 8, c.z);
        SPHERE.radius = c.r + 26;
        c.obj.visible = FRUSTUM.intersectsSphere(SPHERE);
      }
    }
  }

  /** Step the fixed-rate simulation and derive the interpolated pose to draw. */
  private advance(dt: number, getInput: () => InputFrame): void {
    const sim = this.sim;
    if (!sim) return;
    this.acc += dt;
    let n = 0;
    while (this.acc >= SIM_DT) {
      if (n++ >= 10) { this.acc = 0; break; }
      const b = sim.bee;
      this.prev.x = b.x; this.prev.y = b.y; this.prev.z = b.z; this.prev.yaw = b.yaw;
      const inp = getInput();
      this.hero.steer = inp.steer;
      sim.step(inp);
      this.acc -= SIM_DT;
      if (sim.events.length) {
        const evs = sim.events.slice();
        sim.events.length = 0;
        for (const e of evs) this.onEvent(e);
        if (this.sim !== sim) return;
      }
    }
    this.heroFromSim(this.acc / SIM_DT);
  }

  private heroFromSim(alpha: number): void {
    const b = this.sim!.bee;
    const h = this.hero;
    const p = this.prev;
    if (alpha >= 1 || this.sim!.steps === 0) { h.x = b.x; h.y = b.y; h.z = b.z; h.yaw = b.yaw; }
    else { h.x = lerp(p.x, b.x, alpha); h.y = lerp(p.y, b.y, alpha); h.z = lerp(p.z, b.z, alpha); h.yaw = lerpAngle(p.yaw, b.yaw, alpha); }
    h.pitch = b.pitch; h.bank = b.bank; h.velYaw = b.velYaw; h.speed = b.speed;
    h.boost = sat(Math.max(b.boostT, b.turboT) * 3);
    h.drift = b.drifting ? 1 : 0;
    h.tier = b.driftTier;
    h.stun = b.stun > 0;
    h.wind = b.windT > 0;
    h.skim = b.skimming;
    h.region = b.region;
  }

  private heroFromGhost(g: GhostData, t: number): void {
    const a = samplePose(g, t, POSE_A);
    const b = samplePose(g, t + 0.06, POSE_B);
    const h = this.hero;
    h.x = a.x; h.y = a.y; h.z = a.z; h.yaw = a.yaw; h.pitch = a.pitch; h.bank = a.bank;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    h.speed = Math.hypot(dx, dz) / 0.06;
    if (h.speed > 1) h.velYaw = Math.atan2(dx, dz);
    h.boost = a.flags & 1 ? 1 : 0;
    h.drift = a.flags & 2 ? 1 : 0;
    h.wind = !!(a.flags & 4);
    h.tier = (a.flags >> 3) & 3;
    h.steer = sat(Math.abs(a.bank) * 2) * Math.sign(a.bank);
    h.stun = false;
    h.skim = false;
    h.region = -1;
    h.show = true;
  }

  // ===================================================================== race events → feedback
  private onEvent(e: RaceEvent): void {
    const h = this.hero;
    const P = this.particles;
    const live = this.phase === 'racing' || this.phase === 'tutorial';
    const sim = this.sim!;
    switch (e.type) {
      case 'nectar': {
        const nd = this.layout.nectar[e.id];
        const lush = e.amount > 14;
        P.burst(nd.x, nd.y, nd.z, lush ? 34 : 20, 9, { life: 0.7, size: 0.9, size2: 0.1, r: 2.4, g: lush ? 1.1 : 1.7, b: lush ? 1.8 : 0.4, drag: 3 });
        if (live || this.phase === 'finished') this.audio.play('nectar', e.amount / 12);
        if (live && lush) this.ui.toast(`Lush bloom  +${Math.round(e.amount)} nectar`, 'pink');
        else if (live && e.amount < 9) this.ui.toast(`Tired bloom  +${Math.round(e.amount)} nectar`, '');
        this.tut.n++;
        break;
      }
      case 'boost':
        P.burst(h.x, h.y, h.z, 18, 11, { life: 0.45, size: 0.9, size2: 0.1, r: 2.0, g: 1.2, b: 0.3, drag: 2.5, alpha: 0.8 });
        this.rig.shake = Math.max(this.rig.shake, 0.22);
        if (live) this.audio.play('boost');
        this.tut.done |= 1;
        break;
      case 'turbo': {
        const c = TIER_COL[e.tier];
        P.burst(h.x, h.y, h.z, 18 + e.tier * 10, 11, { life: 0.55, size: 1.1, size2: 0.1, r: c[0], g: c[1], b: c[2], drag: 2.5 });
        this.rig.shake = Math.max(this.rig.shake, 0.12 + e.tier * 0.05);
        if (live) { this.audio.play('turbo', e.tier); this.ui.toast(['', 'Pollen turbo', 'Super turbo', 'Ultra turbo!'][e.tier], 'gold'); }
        this.tut.done |= 2;
        break;
      }
      case 'driftTier':
        if (live) this.audio.play('tier', e.tier);
        break;
      case 'checkpoint':
        this.scenery.setNextArch(e.index + 1);
        if (this.phase !== 'racing') break;
        this.audio.play('checkpoint');
        if (this.best) this.ui.split(e.t - timeAtProgress(this.best, e.lap * this.track.length + ((e.index + 1) * this.track.length) / 8));
        break;
      case 'lap':
        this.scenery.setNextArch(0);
        if (this.phase !== 'racing') break;
        this.audio.play('lap');
        this.ui.banner(e.lap === sim.laps - 1 ? 'Final lap' : `Lap ${e.lap + 1}`, `Lap time ${formatTime(e.lapTime)}`);
        if (this.best) this.ui.split(e.t - timeAtProgress(this.best, e.lap * this.track.length));
        break;
      case 'finish':
        P.burst(h.x, h.y + 1, h.z, 90, 20, { life: 1.4, size: 1.3, size2: 0.2, r: 2.4, g: 1.6, b: 0.6, drag: 1.6, grav: 4 });
        P.burst(h.x, h.y + 1, h.z, 60, 16, { life: 1.6, size: 1.1, size2: 0.2, r: 2.2, g: 0.8, b: 1.6, drag: 1.6, grav: 4 });
        if (this.phase === 'racing') this.finishRace();
        break;
      case 'web': {
        const w = this.layout.webs[e.id];
        this.garden.tearWeb(e.id);
        P.burst(h.x, h.y, h.z, 40, 9, { life: 0.9, size: 0.7, size2: 0.05, r: 1.8, g: 1.9, b: 2.2, drag: 3, grav: 3 });
        this.rig.shake = 0.6;
        if (live) {
          this.audio.play('web');
          this.ui.toast(this.mode === 'echo' ? `Caught in the ${w.name}! It stays torn for 2 races` : `Caught in the ${w.name}!`, 'red');
        }
        break;
      }
      case 'wind':
        if (live) { this.audio.play('wind'); this.ui.toast(this.layout.winds[e.id].name, 'cyan'); }
        break;
      case 'brush': {
        const g = this.layout.gate;
        P.burst(g.x, g.y, g.z, 60, 14, { life: 1.2, size: 1.2, size2: 0.1, r: 2.4, g: 1.2, b: 1.9, drag: 2 });
        if (live) {
          this.audio.play('brush');
          if (this.mode === 'echo') {
            const c = Math.min(GATE_NEED, e.count);
            this.ui.toast(c >= GATE_NEED ? 'Lily Gate pollinated 3/3 — it opens next race' : `Lily Gate pollinated ${c}/${GATE_NEED} — the garden will remember`, 'pink');
          } else this.ui.toast('The Lily Gate only opens in Echo Garden mode', '');
        }
        break;
      }
      case 'branch':
        if (live) this.ui.toast(e.id === LILY ? 'Lily Gate shortcut!' : sim.vineFactor < 0.85 ? 'Old Root Path — vines slow you' : 'Old Root Path', e.id === LILY ? 'pink' : 'green');
        break;
      case 'scrape':
        P.burst(h.x, h.y - 0.3, h.z, 8, 6, { life: 0.6, size: 0.8, size2: 0.2, r: 0.7, g: 1.6, b: 0.5, drag: 2.5, grav: 6 });
        if (live) this.audio.play('scrape');
        break;
    }
  }

  /** Continuous particle emission from the flying bee. */
  private emit(dt: number): void {
    const h = this.hero;
    const P = this.particles;
    this.emitAcc += dt;
    if (this.emitAcc < 1 / 60) return;
    this.emitAcc = 0;
    const bx = h.x - Math.sin(h.yaw) * 1.3;
    const bz = h.z - Math.cos(h.yaw) * 1.3;
    const j = (): number => (Math.random() - 0.5) * 0.6;
    if (h.speed > 14 && Math.random() < h.speed / 70) {
      P.spawn({ x: bx + j(), y: h.y + j(), z: bz + j(), vy: 0.5, life: 0.9, size: 0.42, size2: 0.05, r: 1.9, g: 1.5, b: 0.5, drag: 1, alpha: 0.8 });
    }
    if (h.boost > 0.1) {
      for (let i = 0; i < 2; i++) {
        P.spawn({
          x: bx + j(), y: h.y + j() * 0.6, z: bz + j(), vx: -Math.sin(h.yaw) * 14 + j() * 4, vy: j() * 3, vz: -Math.cos(h.yaw) * 14 + j() * 4,
          life: 0.34, size: 0.7, size2: 0.08, r: 1.8, g: 1.0, b: 0.25, r2: 1.4, g2: 0.35, b2: 0.12, drag: 2, alpha: 0.7,
        });
      }
    }
    if (h.drift > 0) {
      const c = TIER_COL[h.tier];
      const sx = Math.cos(h.yaw);
      const sz = -Math.sin(h.yaw);
      for (const s of [-0.5, 0.5]) {
        P.spawn({
          x: bx + sx * s + j() * 0.3, y: h.y - 0.3, z: bz + sz * s + j() * 0.3, vx: j() * 5, vy: 1.5 + Math.random() * 3, vz: j() * 5,
          life: 0.5 + h.tier * 0.12, size: 0.55 + h.tier * 0.18, size2: 0.05, r: c[0], g: c[1], b: c[2], drag: 2, grav: 5,
        });
      }
    }
    if (h.wind) {
      for (let i = 0; i < 2; i++) {
        const a = Math.random() * 6.283;
        P.spawn({
          x: h.x + Math.cos(a) * 3 * Math.cos(h.yaw), y: h.y + Math.sin(a) * 3, z: h.z - Math.cos(a) * 3 * Math.sin(h.yaw),
          vx: Math.sin(h.velYaw) * 30, vz: Math.cos(h.velYaw) * 30, life: 0.45, size: 0.5, size2: 0.05, r: 1.0, g: 2.0, b: 2.6, drag: 0.5,
        });
      }
    }
    if (h.skim) P.spawn({ x: h.x + j() * 3, y: h.y - 1.4, z: h.z + j() * 3, vy: 3, life: 0.7, size: 0.7, size2: 0.05, r: 2.4, g: 1.0, b: 1.8, drag: 2 });
    if (h.region === ROOT && this.shown.vines > 0.3 && Math.random() < this.shown.vines * 0.5) {
      P.spawn({ x: h.x + j() * 4, y: h.y + j() * 3, z: h.z + j() * 4, vy: -1, life: 0.8, size: 0.7, size2: 0.2, r: 0.6, g: 1.5, b: 0.4, drag: 1.5, grav: 3 });
    }
    // The closed Lily Gate breathes pollen so you can find it.
    if (this.shown.gate < 0.999) {
      const g = this.layout.gate;
      if ((g.x - h.x) ** 2 + (g.z - h.z) ** 2 < 150 * 150 && Math.random() < 0.5) {
        P.spawn({ x: g.x + j() * 14, y: g.y + j() * 12, z: g.z + j() * 14, vy: 1.2, life: 1.8, size: 0.7, size2: 0.05, r: 2.4, g: 1.3, b: 1.9, drag: 0.6, alpha: 0.8 });
      }
    }
  }

  private syncGhosts(dt: number, t: number): void {
    const cam = this.stage.camera.position;
    for (let i = 0; i < this.actors.length; i++) {
      const a = this.actors[i];
      const rg = t >= 0 ? this.raceGhosts.find((r) => r.slot === i) : undefined;
      if (!rg) {
        a.model.root.visible = false;
        a.trail.mesh.visible = false;
        a.alpha = 0;
        continue;
      }
      const p = samplePose(rg.g, t, a.pose);
      const distCam = Math.hypot(p.x - cam.x, p.y - cam.y, p.z - cam.z);
      let target = sat((distCam - 4) / 7);
      if (p.done) target *= sat(1 - (t - rg.g.time) / 2.5);
      a.alpha += (target - a.alpha) * Math.min(1, dt * 6);
      a.model.root.visible = a.alpha > 0.02;
      a.model.setAlpha(a.alpha);
      a.model.setPose(p.x, p.y, p.z, p.yaw, p.pitch, p.bank);
      a.mood.speed = 0.6;
      a.mood.boost = p.flags & 1 ? 1 : 0;
      a.mood.drift = p.flags & 2 ? 1 : 0;
      a.model.update(dt, this.time + i, a.mood);
      if (this.phase !== 'paused') a.trail.push(p.x - Math.sin(p.yaw) * 1.1, p.y, p.z - Math.cos(p.yaw) * 1.1, this.stage.camera);
      a.trail.mesh.visible = a.trail.mesh.visible && a.alpha > 0.3 && t > 0.05;
      (a.trail.mesh.material as { opacity: number }).opacity = 0.6 * a.alpha;
    }
  }

  // ===================================================================== per-phase updates
  private cineCam(dt: number): void {
    const h = this.hero;
    const shot = Math.floor(this.time / 10) % 4;
    if (shot !== this.shotIndex) { this.shotIndex = shot; this.rig.snap(); }
    const y = h.y + 0.5;
    if (shot === 0) this.rig.orbit(dt, h.x, y, h.z, 8.5, 2.8, h.velYaw + Math.PI * 0.74 + Math.sin(this.time * 0.25) * 0.12, 50, 7);
    else if (shot === 1) this.rig.orbit(dt, h.x, y, h.z, 30, 20, this.time * 0.12, 50, 4);
    else if (shot === 2) this.rig.orbit(dt, h.x, y, h.z, 8, 1.6, h.velYaw + 0.3, 54, 7);
    else this.rig.chase(dt, h);
  }

  private updateCountdown(dt: number): void {
    const h = this.hero;
    this.countT -= dt;
    const n = Math.ceil(this.countT);
    if (n !== this.countN && n >= 1 && n <= 3) {
      this.countN = n;
      this.ui.count(String(n));
      this.audio.play('beep');
    }
    // Camera swings from in front of the bee to the chase position.
    const k = sat(this.countT / 3.25);
    const e = k * k * (3 - 2 * k);
    this.rig.orbit(dt, h.x + Math.sin(h.yaw) * 2 * (1 - e), h.y + 0.6, h.z + Math.cos(h.yaw) * 2 * (1 - e), 7 + e * 5, 2.6 + e * 1.6, h.yaw + Math.PI + e * 2.4, 56, 5);
    if (this.countT <= 0) {
      this.phase = 'racing';
      this.ui.count('GO!');
      this.goShown = true;
      this.audio.play('go');
      this.audio.intensity = 1;
      this.rig.yaw = h.yaw;
    }
  }

  private updateHud(dt: number): void {
    const sim = this.sim!;
    const b = sim.bee;
    this.hudT -= dt;
    let pos = 1;
    const dots: MapDot[] = [];
    for (const r of this.raceGhosts) {
      const a = this.actors[r.slot];
      if (a.pose.progress > b.total && this.phase === 'racing') pos++;
      dots.push({ x: a.pose.x, z: a.pose.z, color: hexStr(GHOST_COLORS[r.slot]), r: 5 });
    }
    dots.push({ x: b.x, z: b.z, color: '#ffffff', r: 8 }, { x: b.x, z: b.z, color: '#ffb400', r: 5.5 });
    this.ui.hudUpdate({
      time: this.phase === 'countdown' ? 0 : sim.time, lap: sim.lap, laps: sim.practice ? 0 : sim.laps, speed: b.speed, nectar: b.nectar,
      boostReady: b.nectar >= 34, boosting: b.boostT > 0 || b.turboT > 0, drift: b.driftCharge, tier: b.driftTier, drifting: b.drifting,
      pos, field: this.raceGhosts.length + 1, skim: b.skimming, wrongWay: b.wrongWay > 1,
    });
    this.touchpad.hud(b.nectar >= 34, b.drifting, b.driftTier);
    if (this.hudT <= 0) {
      this.hudT = 0.05;
      this.ui.map2d(dots, sim.passable[LILY], this.shown.vines);
    }
  }

  private updateMorph(dt: number): void {
    const m = this.morph;
    if (!m) return;
    const was = m.t;
    m.t += dt;
    if (was <= 0 && m.t > 0) { this.audio.play('bloom'); if (m.gate) this.audio.play('gate'); }
    if (m.t <= 0) return;
    const k = sat(m.t / 4.5);
    const e = k * k * (3 - 2 * k);
    this.show(lerpVisual(m.from, m.to, e, this.scratch));
    if (k >= 1) { this.show(m.to); this.morph = null; }
  }

  private coach(): void {
    const steps = TUTORIAL;
    const i = this.tut.i;
    const s = steps[Math.min(i, steps.length - 1)];
    // Both wordings are rendered; the page shows the keyboard or the touch one (see .only-kb / .only-touch).
    const both = (kb: string, touch: string): string => `<span class="only-kb">${kb}</span><span class="only-touch">${touch}</span>`;
    this.ui.coach({
      index: i, total: steps.length, title: s.title, text: both(s.text, s.touchText), keys: both(s.keys, s.touchKeys),
      done: i >= steps.length - 1,
    });
  }

  private updateTutorial(dt: number): void {
    const t = this.tut;
    const b = this.sim!.bee;
    let ok = false;
    switch (t.i) {
      case 0: if (b.speed > 28) t.a += dt; ok = t.a > 1.2; break;
      case 1:
        if (this.input.rawSteer < 0) t.a += dt;
        if (this.input.rawSteer > 0) t.b += dt;
        ok = t.a > 0.5 && t.b > 0.5;
        break;
      case 2:
        if (b.alt > 3.5) t.a = 1;
        if (b.alt < -2) t.b = 1;
        ok = t.a > 0 && t.b > 0;
        break;
      case 3: ok = t.n >= 3; break;
      case 4: if (b.nectar < 40) b.nectar = 40; ok = (t.done & 1) !== 0; break;
      case 5: ok = (t.done & 2) !== 0; break;
      default:
        t.a += dt;
        if (t.a > 6) this.act('skipTutorial');
        return;
    }
    if (ok) {
      t.i++;
      t.a = 0; t.b = 0; t.n = 0; t.done = 0;
      this.audio.play('checkpoint');
      this.coach();
    }
  }

  private updateMemory(dt: number): void {
    const m = this.mem;
    const n = m.visuals.length - 1;
    m.t += dt;
    let longest = 1;
    for (const r of m.ghosts) longest = Math.max(longest, r.g.time);
    if (m.t > longest + 2.5) { m.t = 0; for (const a of this.actors) a.trail.reset(); }
    if (m.playing) {
      m.value += (dt * n) / Math.max(6, n * 1.6);
      if (m.value >= n) { m.value = n; m.playing = false; }
    }
    if (m.value !== m.last || m.compare) {
      m.last = m.value;
      const i = Math.min(n, Math.floor(m.value));
      const f = m.value - i;
      if (f < 0.001 || i >= n) this.show(m.visuals[Math.min(n, Math.round(m.value))]);
      else this.show(lerpVisual(m.visuals[i], m.visuals[i + 1], f, this.scratch));
    }
    this.ui.memorySync(m.gens, m.value, m.compare, m.split, m.playing, m.view);
    this.memoryCam(dt, m.view);
  }

  /** A camera floating above the centreline of a path, looking down it: always in clear air. */
  private railCam(dt: number, path: Track['main'], s: number, height: number, ahead: number, lookHeight: number, fov = 56): void {
    const p = this.pt;
    path.at(s, p);
    const px = p.x;
    const py = p.y + height;
    const pz = p.z;
    path.at(s + ahead, p);
    this.rig.shot(dt, px, py, pz, p.x, p.y + lookHeight, p.z, fov, 2.6);
    this.focus.set(px, py - height, pz);
  }

  private memoryCam(dt: number, view: string): void {
    const m = this.mem;
    const tr = this.track;
    const p = this.pt;
    if (view === 'fly') {
      m.flyS += dt * 21;
      tr.main.at(m.flyS, p);
      const px = p.x - p.tz * Math.sin(this.time * 0.2) * 4;
      const pz = p.z + p.tx * Math.sin(this.time * 0.2) * 4;
      const py = p.y + 9;
      tr.main.at(m.flyS + 46, p);
      this.rig.shot(dt, px, py, pz, p.x, p.y + 2, p.z, 58, 2.6);
      this.focus.set(px, py - 9, pz);
      return;
    }
    let cx = 0;
    let cy = 0;
    let cz = 0;
    let radius = 40;
    let height = 15;
    if (view === 'gate') {
      const g = this.layout.gate;
      tr.main.at(g.sMain - 26 + Math.sin(this.time * 0.25) * 7, p);
      this.rig.shot(dt, p.x - p.tz * 3, p.y + 2.5, p.z + p.tx * 3, g.x, g.y - 0.5, g.z, 50, 3);
      this.focus.set(g.x, g.y, g.z);
      return;
    }
    if (view === 'root') {
      const br = tr.branches[ROOT];
      this.railCam(dt, br.path, br.path.length * 0.22 + Math.sin(this.time * 0.12) * 26, 4.5, 40, 1.5, 58);
    } else if (view === 'hill') {
      this.railCam(dt, tr.main, tr.controlS[5] - 40 + Math.sin(this.time * 0.1) * 40, 11, 70, 12, 58);
    } else {
      this.railCam(dt, tr.main, tr.controlS[0] + 30 + Math.sin(this.time * 0.1) * 36, 10, 70, 15, 58);
    }
    void cx; void cy; void cz; void radius; void height;
  }

  // ===================================================================== showcase
  private scGhostT = -1;
  private scSplit = -1;

  private updateShowcase(dt: number): void {
    const sc = this.sc!;
    const d = sc.data;
    sc.t += dt;
    const t = sc.t;
    const last = d.visuals.length - 1;
    const BADGE = 'Sample data · flown by the autopilot through the real game simulation';
    const shot = t < 4.2 ? 0 : t < 9.6 ? 1 : t < 14.4 ? 2 : t < 19.4 ? 3 : t < 24.6 ? 4 : t < 28.6 ? 5 : t < 33 ? 6 : 7;
    const enter = shot !== sc.shot;
    if (enter) {
      sc.shot = shot;
      this.rig.snap();
      for (const a of this.actors) a.trail.reset();
      this.beeTrail.reset();
    }
    this.scSplit = -1;
    this.scGhostT = -1;
    if (enter) this.ui.wipe(null);
    const p = this.pt;
    const tr = this.track;
    switch (shot) {
      case 0: { // the pristine garden
        if (enter) { this.show(d.visuals[0]); this.hero.show = false; this.raceGhosts = []; this.ui.caption('A garden, untouched.', 'Every sunflower faces the sun.', BADGE); }
        const k = t / 4.2;
        this.rig.shot(dt, -46 + k * 30, 30 - k * 9, 34 - k * 10, 46 + k * 20, 12, -2, 48, 2);
        this.focus.set(20, 5, 0);
        break;
      }
      case 1: { // first flight
        if (enter) { this.show(d.visuals[0]); this.raceGhosts = []; this.ui.caption('First flight.', 'One bee, one race, one line through the flowers.', BADGE); }
        this.heroFromGhost(d.ghosts[0], 1.2 + (t - 4.2));
        this.rig.orbit(dt, this.hero.x, this.hero.y + 0.5, this.hero.z, 10.5, 2.6, this.hero.velYaw + Math.PI * 0.82, 52, 7);
        break;
      }
      case 2: { // the first ghost
        if (enter) {
          this.show(d.visuals[1]);
          this.raceGhosts = [{ g: d.ghosts[0], slot: 0 }];
          this.ui.caption('Race again — and your last run flies beside you.', 'Ghosts are real recordings, replayed sample by sample.', BADGE);
        }
        const rt = 2.2 + (t - 9.6);
        this.scGhostT = rt;
        this.heroFromGhost(d.ghosts[1], rt);
        this.rig.chase(dt, this.hero);
        break;
      }
      case 3: { // every echo at once
        if (enter) {
          this.show(d.visuals[last - 1]);
          this.raceGhosts = d.ghosts.slice(0, 5).map((g, i) => ({ g, slot: i }));
          this.ui.caption('Every race leaves an echo.', 'Five past versions of you, all at once.', BADGE);
        }
        const rt = 0.4 + (t - 14.4);
        this.scGhostT = rt;
        this.heroFromGhost(d.ghosts[5], rt);
        this.rig.orbit(dt, this.hero.x, this.hero.y, this.hero.z, 9, 12, this.hero.velYaw + Math.PI + 0.25, 60, 6);
        break;
      }
      case 4: { // time-lapse
        if (enter) {
          this.hero.show = false;
          this.raceGhosts = d.ghosts.slice(0, 5).map((g, i) => ({ g, slot: i }));
          this.ui.caption('The garden remembers.', 'Sunflowers turn from the sun to follow your line. Wildflowers bloom where you drift.', BADGE);
          this.audio.play('bloom');
        }
        const k = sat((t - 19.9) / 3.8);
        const v = k * last;
        const i = Math.min(last - 1, Math.floor(v));
        this.show(lerpVisual(d.visuals[i], d.visuals[i + 1], v - i, this.scratch));
        this.scGhostT = 26 + (t - 19.4);
        this.railCam(dt, tr.main, tr.controlS[0] + 14 + (t - 19.4) * 5, 9, 62, 17, 58);
        break;
      }
      case 5: { // the gate opens
        const g = this.layout.gate;
        if (enter) {
          this.raceGhosts = d.ghosts.slice(2, 5).map((gh, i) => ({ g: gh, slot: i + 2 }));
          this.ui.caption('Brush a gate often enough and it opens.', 'A new shortcut across the pond — keep using it, or it closes.', BADGE);
          this.audio.play('gate');
        }
        const k = sat((t - 24.9) / 1.8);
        this.show(lerpVisual(d.visuals[0], d.visuals[2], k, this.scratch));
        const rt = d.lilyEnter - 2.6 + (t - 24.6);
        this.scGhostT = rt;
        this.heroFromGhost(d.ghosts[5], rt);
        tr.main.at(g.sMain - 26, p);
        this.rig.shot(dt, p.x - p.tz * 3, p.y + 2.5, p.z + p.tx * 3, g.x, g.y - 0.5, g.z, 50, 3);
        this.focus.set(g.x, g.y, g.z);
        break;
      }
      case 6: { // before / after
        if (enter) {
          this.hero.show = false;
          this.raceGhosts = d.ghosts.slice(0, 5).map((g, i) => ({ g, slot: i }));
          this.ui.caption('Before  /  after.', 'Left: pristine. Right: the same garden after six races.', BADGE);
          this.show(d.visuals[last]);
        }
        const k = sat((t - 28.6) / 4);
        this.scSplit = 0.5 + Math.cos(k * Math.PI * 2) * 0.32;
        this.scGhostT = 9 + (t - 28.6);
        this.railCam(dt, tr.main, tr.controlS[0] + 4 + (t - 28.6) * 4, 9.5, 66, 12, 58);
        this.ui.wipe(this.scSplit);
        break;
      }
      default: { // hand over
        if (enter) {
          sc.ended = true;
          this.show(this.latest);
          this.raceGhosts = [];
          this.attract();
          this.phase = 'showcase';
          this.ui.caption('Your turn.', '<span class="only-kb">Press any key</span><span class="only-touch">Tap anywhere</span> to race in your own garden. Nothing here was pre-rendered.', '');
        }
        this.advance(dt, () => this.pilot!.input());
        this.rig.orbit(dt, this.hero.x, this.hero.y + 0.5, this.hero.z, 12, 3, this.hero.velYaw + Math.PI * 0.7, 48, 7);
        break;
      }
    }
  }

  // ===================================================================== test / debug hooks
  /** Not used in normal play. Lets automated checks drive the real game loop. */
  get debug(): Record<string, unknown> {
    return {
      game: this,
      /** Let the autopilot fly the current race in real time, through the same input path as the keyboard. */
      autopilot: (prof: Partial<PilotProfile> = {}) => {
        if (this.sim && !this.sim.practice) this.debugPilot = new Pilot(this.sim, { ...DEFAULT_PILOT, ...prof });
        return !!this.debugPilot;
      },
      /** Simulate a whole race instantly and commit it exactly as a finished race would be. */
      fastRace: (prof: Partial<PilotProfile> = {}, mode: Mode = 'echo') => {
        this.startRace(mode);
        const sim = this.sim!;
        const pilot = new Pilot(sim, { ...DEFAULT_PILOT, ...prof });
        while (!sim.finished && sim.steps < 120 * 400) { sim.step(pilot.input()); sim.events.length = 0; }
        this.phase = 'racing';
        this.heroFromSim(1);
        this.finishRace();
        return { time: sim.finishTime, gen: this.gen };
      },
      /**
       * Advance the real game loop by `seconds` without waiting for the display, then draw once.
       * Browser tabs that are not on screen throttle requestAnimationFrame; this keeps checks honest.
       */
      step: (seconds: number, hz = 60) => {
        const n = Math.max(1, Math.round(seconds * hz));
        for (let i = 0; i < n; i++) this.update(1 / hz);
        this.render();
        return { phase: this.phase, time: this.sim?.time ?? 0, lap: this.sim?.lap ?? 0 };
      },
      /**
       * Measure the true cost of a frame: update + render, with a 1-pixel readback forcing the GPU
       * to finish each frame. Independent of vsync and of tab throttling.
       */
      bench: (frames = 40) => {
        const gl = this.stage.renderer.getContext();
        const px = new Uint8Array(4);
        const was = this.stage.adaptive;
        this.stage.adaptive = false;
        let up = 0;
        let rd = 0;
        let worst = 0;
        for (let i = 0; i < frames + 5; i++) {
          const t0 = performance.now();
          this.update(1 / 60);
          const t1 = performance.now();
          this.render();
          gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
          const t2 = performance.now();
          if (i < 5) continue; // warm-up: shader compiles, buffer uploads
          up += t1 - t0;
          rd += t2 - t1;
          worst = Math.max(worst, t2 - t0);
        }
        this.stage.adaptive = was;
        const info = this.stage.info();
        return {
          updateMs: Number((up / frames).toFixed(2)), renderMs: Number((rd / frames).toFixed(2)),
          frameMs: Number(((up + rd) / frames).toFixed(2)), worstMs: Number(worst.toFixed(1)),
          fpsEquivalent: Math.round(1000 / ((up + rd) / frames)),
          resolution: `${Math.round(this.stage.width * this.stage.pixelRatio)}x${Math.round(this.stage.height * this.stage.pixelRatio)}`,
          pixelRatio: this.stage.pixelRatio, calls: info.calls, triangles: info.triangles, phase: this.phase,
        };
      },
      /** True GPU time per frame via EXT_disjoint_timer_query_webgl2, when the browser exposes it. */
      gpuBench: async (frames = 30) => {
        const gl = this.stage.renderer.getContext() as WebGL2RenderingContext;
        const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
        if (!ext) return { supported: false };
        const was = this.stage.adaptive;
        this.stage.adaptive = false;
        for (let i = 0; i < 4; i++) { this.update(1 / 60); this.render(); }
        const queries: WebGLQuery[] = [];
        let cpu = 0;
        for (let i = 0; i < frames; i++) {
          const t0 = performance.now();
          this.update(1 / 60);
          const q = gl.createQuery()!;
          gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
          this.render();
          gl.endQuery(ext.TIME_ELAPSED_EXT);
          cpu += performance.now() - t0;
          queries.push(q);
        }
        gl.flush();
        this.stage.adaptive = was;
        const times: number[] = [];
        for (let tries = 0; tries < 200 && times.length < queries.length; tries++) {
          await new Promise((r) => setTimeout(r, 25));
          const q = queries[times.length];
          while (times.length < queries.length && gl.getQueryParameter(queries[times.length], gl.QUERY_RESULT_AVAILABLE)) {
            times.push(gl.getQueryParameter(queries[times.length], gl.QUERY_RESULT) / 1e6);
          }
          void q;
        }
        const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT);
        for (const q of queries) gl.deleteQuery(q);
        if (!times.length) return { supported: true, results: 0 };
        times.sort((a, b) => a - b);
        const avg = times.reduce((a, b) => a + b, 0) / times.length;
        const info = this.stage.info();
        return {
          supported: true, disjoint, samples: times.length, gpuMsAvg: Number(avg.toFixed(2)), gpuMsMedian: Number(times[times.length >> 1].toFixed(2)),
          gpuMsWorst: Number(times[times.length - 1].toFixed(2)), cpuMsAvg: Number((cpu / frames).toFixed(2)),
          resolution: `${Math.round(this.stage.width * this.stage.pixelRatio)}x${Math.round(this.stage.height * this.stage.pixelRatio)}`,
          calls: info.calls, triangles: info.triangles, phase: this.phase,
        };
      },
      /** Force a render scale (disables adaptation) so benchmarks compare like with like. */
      setScale: (ratio: number) => { this.stage.adaptive = false; this.stage.pixelRatio = ratio; this.stage.resize(); return ratio; },
      state: () => ({
        phase: this.phase, mode: this.mode, gen: this.gen, screen: this.ui.screenName, fps: Math.round(this.stage.fps),
        frameMs: Number(this.stage.frameMs.toFixed(2)), pixelRatio: this.stage.pixelRatio, level: this.stage.level, gpu: this.stage.gpu,
        render: this.stage.info(), time: this.sim?.time ?? 0, lap: this.sim?.lap ?? 0,
        bee: this.sim ? { x: this.sim.bee.x, y: this.sim.bee.y, z: this.sim.bee.z, speed: this.sim.bee.speed, total: this.sim.bee.total, nectar: this.sim.bee.nectar } : null,
        ghosts: { echo: this.store.ghosts.echo.length, pure: this.store.ghosts.pure.length, racing: this.raceGhosts.length },
        ghostPoses: this.raceGhosts.map((r) => ({ slot: r.slot, x: this.actors[r.slot].pose.x, z: this.actors[r.slot].pose.z, progress: this.actors[r.slot].pose.progress })),
        garden: { gate: this.states[this.states.length - 1].gate, root: this.states[this.states.length - 1].root, shownGate: this.shown.gate, shownVines: this.shown.vines },
        saveOk: this.store.lastSaveOk,
      }),
    };
  }
}

const FRUSTUM = new Frustum();
const PV = new Matrix4();
const SPHERE = new Sphere();
const POSE_A = makePose();
const POSE_B = makePose();
const TIER_COL: [number, number, number][] = [[2.2, 2.0, 1.4], [2.6, 1.8, 0.4], [2.8, 1.1, 0.3], [2.8, 0.7, 1.8]];

const TUTORIAL = [
  {
    title: 'Take off', text: 'Hold <b>W</b> to beat your wings and fly forward. Let go to coast.', keys: '<kbd>W</kbd> fly &nbsp;·&nbsp; <kbd>S</kbd> brake',
    touchText: 'Your bee flies forward on its own. Hold <b>Brake</b> whenever you need to slow down.', touchKeys: 'Just watch it pick up speed',
  },
  {
    title: 'Steer', text: 'Weave left, then right. The flower walls are soft — brushing them only slows you down.', keys: '<kbd>A</kbd> <kbd>D</kbd> &nbsp;or&nbsp; <kbd>←</kbd> <kbd>→</kbd>',
    touchText: 'Put your left thumb down and drag: weave left, then right. The flower walls are soft — brushing them only slows you down.', touchKeys: 'Left stick: drag left and right',
  },
  {
    title: 'Climb and dive', text: 'The corridor has height. Go right up to the top, then skim the ground.', keys: '<kbd>↑</kbd> climb &nbsp;·&nbsp; <kbd>↓</kbd> dive',
    touchText: 'The corridor has height. Push the stick up to climb right to the top, then down to skim the ground.', touchKeys: 'Left stick: up to climb, down to dive',
  },
  {
    title: 'Harvest nectar', text: 'Fly through three glowing nectar blooms. They sit left or right, high or low — you cannot take them all.', keys: 'Watch the nectar bar fill',
    touchText: 'Fly through three glowing nectar blooms. They sit left or right, high or low — you cannot take them all.', touchKeys: 'Watch the nectar bar fill',
  },
  {
    title: 'Boost', text: 'Burn nectar for a burst of speed.', keys: '<kbd>F</kbd> &nbsp;or&nbsp; <kbd>Shift</kbd>',
    touchText: 'Burn nectar for a burst of speed.', touchKeys: 'Tap <b>Boost</b>',
  },
  {
    title: 'Pollen drift', text: 'In a corner, hold <b>Space</b> while steering to slide. When the drift bar turns gold, let go for a turbo.', keys: 'hold <kbd>Space</kbd> + <kbd>A</kbd> / <kbd>D</kbd>, then release',
    touchText: 'In a corner, hold <b>Drift</b> while steering to slide. When the drift bar turns gold, let go for a turbo.', touchKeys: 'Hold <b>Drift</b> + steer, then release',
  },
  {
    title: 'You are ready', text: 'In Echo Garden the world remembers every race: where you fly, what you harvest, what you neglect. Go and leave a mark.', keys: '<kbd>Enter</kbd> to race',
    touchText: 'In Echo Garden the world remembers every race: where you fly, what you harvest, what you neglect. Go and leave a mark.', touchKeys: 'The race starts in a moment',
  },
];
