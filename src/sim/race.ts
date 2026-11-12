/**
 * RaceSim — the whole game rule-set with no rendering, DOM or audio.
 * It runs identically in the browser, in the showcase's headless sample runs,
 * and in the unit tests.
 */
import {
  ALT_MAX, ALT_MIN, BOOST_COST, BOOST_TIME, CHECKPOINTS, GATE_PER_RACE, GHOST_HZ, GHOST_STRIDE, HALF_W, LAPS, LILY,
  N_BINS, NECTAR_MAX, NECTAR_ORB, NECTAR_RESPAWN, NECTAR_START, ROOT, SIM_DT, START_BACK,
} from '../core/config';
import { angleDiff, clamp, damp, lerp, r2, sat, wrapAngle } from '../core/math';
import { GardenState, RaceSummary, gatePassable, nectarYield, vineSpeedFactor } from '../garden/evolution';
import type { Layout } from '../world/layout';
import { Nearest, Track, makeNearest, makePoint } from '../world/track';

export interface InputFrame {
  throttle: number;
  brake: number;
  /** -1 left .. +1 right */
  steer: number;
  /** -1 dive .. +1 climb */
  vert: number;
  drift: boolean;
  boost: boolean;
}
export const idleInput = (): InputFrame => ({ throttle: 0, brake: 0, steer: 0, vert: 0, drift: false, boost: false });

export type RaceEvent =
  | { type: 'nectar'; t: number; id: number; amount: number }
  | { type: 'boost'; t: number }
  | { type: 'turbo'; t: number; tier: number }
  | { type: 'driftTier'; t: number; tier: number }
  | { type: 'checkpoint'; t: number; index: number; lap: number }
  | { type: 'lap'; t: number; lap: number; lapTime: number }
  | { type: 'finish'; t: number }
  | { type: 'web'; t: number; id: number }
  | { type: 'wind'; t: number; id: number }
  | { type: 'brush'; t: number; count: number }
  | { type: 'branch'; t: number; id: number }
  | { type: 'scrape'; t: number };

export const EVENT_CODE: Record<RaceEvent['type'], number> = {
  boost: 1, turbo: 2, nectar: 3, checkpoint: 4, lap: 5, web: 6, wind: 7, brush: 8, branch: 9, finish: 10,
  driftTier: 11, scrape: 12,
};

/** Arcade flight tuning. Chosen for feel, not realism. */
export const PHYS = {
  topSpeed: 40,
  accel: 1.7,
  boostAdd: 18,
  boostAccel: 5,
  windAdd: 13,
  bleed: 1.3,
  coast: 0.55,
  brake: 38,
  turnSlow: 2.5,
  turnFast: 1.15,
  grip: 9,
  gripDrift: 3.4,
  climb: 13,
  scrapeDrag: 1.6,
  pickup: 3.6,
  turboTime: [0.7, 1.1, 1.6],
  turboAdd: [9, 13, 18],
  tierAt: [0.55, 1.2, 2.0],
};

export interface Bee {
  x: number; y: number; z: number;
  yaw: number; velYaw: number; speed: number;
  alt: number; vy: number;
  bank: number; pitch: number;
  nectar: number;
  boostT: number; windT: number; turboT: number; turboPow: number;
  drifting: boolean; driftDir: number; driftCharge: number; driftTier: number;
  stun: number; scrape: number;
  /** -1 on the main lap, else branch index. */
  region: number;
  s: number; u: number; total: number;
  hintMain: number; hintBranch: number[];
  wrongWay: number;
  skimming: boolean;
}

export interface RaceOptions {
  laps?: number;
  /** Free flight: no checkpoints, no recording, never finishes. */
  practice?: boolean;
  record?: boolean;
}

export class RaceSim {
  readonly bee: Bee;
  readonly laps: number;
  readonly practice: boolean;
  time = 0;
  steps = 0;
  finished = false;
  finishTime = 0;
  lap = 0;
  lapTimes: number[] = [];
  nextCp = 0;
  cpTimes: number[] = [];
  /** Per-frame queue; the game drains it for audio, particles and HUD. */
  events: RaceEvent[] = [];
  /** Compact [t, code, arg] list persisted with the ghost. */
  log: number[][] = [];
  frames: number[] = [];

  readonly passable: boolean[];
  readonly yields: number[];
  readonly vineFactor: number;
  readonly webActive: boolean[];
  readonly nodeReadyAt: Float32Array;
  readonly stats = { boosts: 0, turbos: 0, nectar: 0, topSpeed: 0, scrapes: 0 };

  private readonly record: boolean;
  private lapStart = 0;
  private readonly cpTargets: number[] = [];
  private readonly nm: Nearest = makeNearest();
  private readonly nb: Nearest[];
  private scrapeCooldown = 0;
  private brushLap = -1;
  private brushes = 0;
  private readonly branchLap: number[];
  private readonly branchUse: number[];
  private readonly webHits: number[];
  private readonly harvest: number[];
  private readonly sumU = new Float64Array(N_BINS);
  private readonly sumV = new Float64Array(N_BINS);
  private readonly cnt = new Float64Array(N_BINS);
  private readonly passes = new Int32Array(N_BINS);
  private readonly seenLap = new Int32Array(N_BINS).fill(-1);
  private readonly driftT = new Float64Array(N_BINS);

  constructor(
    readonly track: Track,
    readonly layout: Layout,
    readonly garden: GardenState,
    opts: RaceOptions = {},
  ) {
    this.laps = opts.laps ?? LAPS;
    this.practice = opts.practice ?? false;
    this.record = opts.record ?? !this.practice;
    const nb = track.branches.length;
    this.nb = track.branches.map(() => makeNearest());
    this.passable = track.branches.map((br) => (br.id === LILY ? gatePassable(garden) : true));
    this.yields = garden.ripeness.map(nectarYield);
    this.vineFactor = vineSpeedFactor(garden.root.vines);
    this.webActive = garden.webs.map((w) => w.repair === 0);
    this.nodeReadyAt = new Float32Array(layout.nectar.length);
    this.branchLap = new Array<number>(nb).fill(-1);
    this.branchUse = new Array<number>(nb).fill(0);
    this.webHits = new Array<number>(layout.webs.length).fill(0);
    this.harvest = new Array<number>(layout.nectar.length).fill(0);
    for (let lap = 0; lap < this.laps; lap++) {
      for (let k = 1; k <= CHECKPOINTS; k++) this.cpTargets.push(lap * track.length + (k * track.length) / CHECKPOINTS);
    }
    const p = track.main.at(-START_BACK, makePoint());
    const yaw = Math.atan2(p.tx, p.tz);
    this.bee = {
      x: p.x, y: p.y, z: p.z, yaw, velYaw: yaw, speed: 0, alt: 0, vy: 0, bank: 0, pitch: 0,
      nectar: NECTAR_START, boostT: 0, windT: 0, turboT: 0, turboPow: 0,
      drifting: false, driftDir: 0, driftCharge: 0, driftTier: 0, stun: 0, scrape: 0,
      region: -1, s: track.wrap(-START_BACK), u: 0, total: -START_BACK,
      hintMain: track.main.count - START_BACK, hintBranch: new Array<number>(nb).fill(-1),
      wrongWay: 0, skimming: false,
    };
  }

  private emit(e: RaceEvent, arg = 0): void {
    this.events.push(e);
    if (!this.finished || e.type === 'finish') this.log.push([r2(e.t), EVENT_CODE[e.type], arg]);
  }

  private endDrift(reward: boolean): void {
    const b = this.bee;
    if (reward && b.driftTier > 0) {
      const k = b.driftTier - 1;
      b.turboT = PHYS.turboTime[k];
      b.turboPow = PHYS.turboAdd[k];
      this.stats.turbos++;
      this.emit({ type: 'turbo', t: this.time, tier: b.driftTier }, b.driftTier);
    }
    b.drifting = false;
    b.driftCharge = 0;
    b.driftTier = 0;
  }

  /** Is nectar node k ready to harvest right now? */
  nodeReady(k: number): boolean {
    return this.nodeReadyAt[k] <= this.time;
  }

  /** Advance the simulation by exactly SIM_DT. */
  step(inp: InputFrame): void {
    const dt = SIM_DT;
    const b = this.bee;
    const tr = this.track;
    const racing = !this.finished;

    if (racing && this.record && this.steps % Math.round(1 / (SIM_DT * GHOST_HZ)) === 0) this.sample();

    const prevTotal = b.total;
    const prevS = b.s;

    // ---- drift state
    const canDrift = b.speed > 16 && b.stun <= 0;
    if (b.drifting) {
      if (!canDrift) this.endDrift(false);
      else if (!inp.drift) this.endDrift(true);
    } else if (inp.drift && canDrift && Math.abs(inp.steer) > 0.25) {
      b.drifting = true;
      b.driftDir = inp.steer > 0 ? 1 : -1;
      b.driftCharge = 0;
      b.driftTier = 0;
    }

    // ---- steering
    const turn = lerp(PHYS.turnSlow, PHYS.turnFast, sat(b.speed / 46));
    let yawRate: number;
    if (b.drifting) {
      // Committed to the slide: steering tightens or widens the arc.
      yawRate = b.driftDir * turn * (1.05 + 0.75 * inp.steer * b.driftDir);
      if (Math.abs(angleDiff(b.yaw, b.velYaw)) > 0.12) {
        b.driftCharge += dt * (0.7 + 0.5 * Math.max(0, inp.steer * b.driftDir));
        const c = b.driftCharge;
        const tier = c >= PHYS.tierAt[2] ? 3 : c >= PHYS.tierAt[1] ? 2 : c >= PHYS.tierAt[0] ? 1 : 0;
        if (tier > b.driftTier) {
          b.driftTier = tier;
          this.emit({ type: 'driftTier', t: this.time, tier }, tier);
        }
      }
    } else {
      yawRate = inp.steer * turn;
    }
    if (b.stun > 0) yawRate *= 0.5;
    b.yaw = wrapAngle(b.yaw - yawRate * dt);
    b.velYaw = wrapAngle(b.velYaw + angleDiff(b.yaw, b.velYaw) * damp(b.drifting ? PHYS.gripDrift : PHYS.grip, dt));

    // ---- boost
    if (inp.boost && b.boostT <= 0.08 && b.nectar >= BOOST_COST && b.stun <= 0) {
      b.nectar -= BOOST_COST;
      b.boostT = BOOST_TIME;
      this.stats.boosts++;
      this.emit({ type: 'boost', t: this.time });
    }

    // ---- speed
    let top = PHYS.topSpeed;
    let rate = PHYS.accel;
    if (b.region === ROOT) top *= this.vineFactor;
    if (b.boostT > 0) { top += PHYS.boostAdd; rate = PHYS.boostAccel; }
    if (b.windT > 0) { top += PHYS.windAdd; rate = Math.max(rate, 3.5); }
    if (b.turboT > 0) { top += b.turboPow; rate = Math.max(rate, 4.5); }
    if (b.drifting) top *= 0.96;
    if (b.scrape > 0) top *= 0.8;
    if (b.stun > 0) top *= 0.4;
    if (inp.brake > 0) {
      b.speed = Math.max(0, b.speed - PHYS.brake * inp.brake * dt);
    } else if (b.speed > top) {
      b.speed += (top - b.speed) * damp(b.stun > 0 ? 6 : PHYS.bleed, dt);
    } else if (inp.throttle > 0) {
      b.speed += (top - b.speed) * damp(rate, dt) * inp.throttle;
    } else {
      b.speed *= Math.exp(-PHYS.coast * dt);
    }
    if (b.speed > this.stats.topSpeed) this.stats.topSpeed = b.speed;

    // ---- move, then resolve which corridor we are in
    const prevY = b.y;
    b.x += Math.sin(b.velYaw) * b.speed * dt;
    b.z += Math.cos(b.velYaw) * b.speed * dt;

    const m = tr.main.nearest(b.x, b.z, b.hintMain, this.nm);
    let region = -1;
    let ref: Nearest = m;
    let width = HALF_W;
    let over = m.dist - HALF_W;
    if (over > 0) {
      for (let bi = 0; bi < tr.branches.length; bi++) {
        if (!this.passable[bi]) continue;
        const br = tr.branches[bi];
        const ddx = b.x - br.path.cx;
        const ddz = b.z - br.path.cz;
        const reach = br.path.radius + 30;
        if (ddx * ddx + ddz * ddz > reach * reach) continue;
        const q = br.path.nearest(b.x, b.z, b.hintBranch[bi], this.nb[bi]);
        b.hintBranch[bi] = q.i;
        const o = q.dist - br.halfWidth;
        if (o < over) { over = o; region = bi; ref = q; width = br.halfWidth; }
      }
      if (over > 0) {
        // Brushing the foliage wall: slide along it.
        if (ref.beyond) {
          const br = tr.branches[region];
          const px = br.path.px[ref.i];
          const pz = br.path.pz[ref.i];
          const d = Math.hypot(b.x - px, b.z - pz) || 1;
          b.x = px + ((b.x - px) / d) * width;
          b.z = pz + ((b.z - pz) / d) * width;
        } else {
          const sign = ref.u < 0 ? -1 : 1;
          b.x -= sign * -ref.tz * over;
          b.z -= sign * ref.tx * over;
          ref.u = sign * width;
        }
        const tanYaw = Math.atan2(ref.tx, ref.tz);
        const target = Math.abs(angleDiff(tanYaw, b.velYaw)) > Math.PI / 2 ? wrapAngle(tanYaw + Math.PI) : tanYaw;
        b.velYaw = wrapAngle(b.velYaw + angleDiff(target, b.velYaw) * damp(8, dt));
        b.yaw = wrapAngle(b.yaw + angleDiff(target, b.yaw) * damp(2.5, dt));
        if (b.speed > 12) b.speed = Math.max(12, b.speed * Math.exp(-PHYS.scrapeDrag * dt));
        if (b.drifting) b.driftCharge = Math.max(0, b.driftCharge - dt * 2);
        b.scrape = 0.15;
        if (this.scrapeCooldown <= 0) {
          this.scrapeCooldown = 0.35;
          if (racing) this.stats.scrapes++;
          this.emit({ type: 'scrape', t: this.time });
        }
      }
    }

    // ---- progress along the lap
    let sNew: number;
    if (region < 0) {
      sNew = m.s;
      b.hintMain = m.i;
    } else {
      sNew = tr.mapBranch(tr.branches[region], ref.s);
      b.hintMain = Math.round(sNew / tr.main.ds) % tr.main.count;
    }
    b.total += tr.delta(sNew, b.s);
    b.s = sNew;
    b.u = ref.u;
    if (region !== b.region) {
      b.alt = prevY - ref.y;
      if (region >= 0 && racing && this.branchLap[region] !== this.lap) {
        this.branchLap[region] = this.lap;
        this.branchUse[region]++;
        this.emit({ type: 'branch', t: this.time, id: region }, region);
      }
      b.region = region;
    }

    // ---- vertical
    b.vy += (inp.vert * PHYS.climb - b.vy) * damp(9, dt);
    b.alt += b.vy * dt;
    if (b.alt > ALT_MAX) { b.alt = Math.max(ALT_MAX, b.alt - 20 * dt); if (b.vy > 0) b.vy = 0; }
    if (b.alt < ALT_MIN) { b.alt = Math.min(ALT_MIN, b.alt + 20 * dt); if (b.vy < 0) b.vy = 0; }
    b.y = ref.y + b.alt;

    // ---- visual attitude (recorded so ghosts lean exactly like you did)
    b.bank += (clamp(yawRate * 0.34 + (b.drifting ? b.driftDir * 0.25 : 0), -0.9, 0.9) - b.bank) * damp(8, dt);
    b.pitch += (clamp(b.vy * 0.035, -0.5, 0.5) - b.pitch) * damp(8, dt);

    // ---- timers
    b.boostT = Math.max(0, b.boostT - dt);
    b.windT = Math.max(0, b.windT - dt);
    b.turboT = Math.max(0, b.turboT - dt);
    b.stun = Math.max(0, b.stun - dt);
    b.scrape = Math.max(0, b.scrape - dt);
    this.scrapeCooldown -= dt;

    // ---- wrong way
    const fwd = Math.sin(b.velYaw) * ref.tx + Math.cos(b.velYaw) * ref.tz;
    b.wrongWay = fwd < -0.3 && b.speed > 6 ? b.wrongWay + dt : 0;

    // ---- nectar
    const nodes = this.layout.nectar;
    const pr2 = PHYS.pickup * PHYS.pickup;
    for (let k = 0; k < nodes.length; k++) {
      if (this.nodeReadyAt[k] > this.time) continue;
      const nd = nodes[k];
      const dx = nd.x - b.x;
      if (dx > 4 || dx < -4) continue;
      const dz = nd.z - b.z;
      const dy = nd.y - b.y;
      if (dx * dx + dz * dz + dy * dy > pr2) continue;
      const amount = NECTAR_ORB * this.yields[k];
      b.nectar = Math.min(NECTAR_MAX, b.nectar + amount);
      this.nodeReadyAt[k] = this.time + NECTAR_RESPAWN;
      if (racing) { this.harvest[k]++; this.stats.nectar += amount; }
      this.emit({ type: 'nectar', t: this.time, id: k, amount }, k);
    }

    const bin = Math.min(N_BINS - 1, Math.floor((b.s / tr.length) * N_BINS));
    // Wildflowers seeded by earlier drifts trickle nectar when you skim them.
    b.skimming = region < 0 && this.garden.bloom[bin] > 0.25 && b.alt < -1.2;
    if (b.skimming) {
      const gain = this.garden.bloom[bin] * 6 * dt;
      b.nectar = Math.min(NECTAR_MAX, b.nectar + gain);
      if (racing) this.stats.nectar += gain;
    }

    // ---- hazards and helpers on the main lap
    if (region < 0) {
      for (let w = 0; w < this.layout.webs.length; w++) {
        if (!this.webActive[w]) continue;
        const web = this.layout.webs[w];
        const d0 = tr.delta(prevS, web.s);
        const d1 = tr.delta(b.s, web.s);
        if (d0 < 0 && d1 >= 0 && d1 - d0 < 5 && b.u >= web.u0 && b.u <= web.u1 && b.alt >= web.v0 && b.alt <= web.v1) {
          this.webActive[w] = false;
          if (racing) this.webHits[w]++;
          b.speed *= 0.3;
          b.stun = 0.9;
          b.boostT = 0;
          b.turboT = 0;
          if (b.drifting) this.endDrift(false);
          this.emit({ type: 'web', t: this.time, id: w }, w);
        }
      }
      for (const t of this.layout.winds) {
        const rel = tr.delta(b.s, t.s0);
        if (rel < 0 || rel > t.s1 - t.s0) continue;
        const du = b.u - t.u;
        const dv = b.alt - t.v;
        if (du * du + dv * dv > t.r * t.r) continue;
        if (b.windT <= 0) this.emit({ type: 'wind', t: this.time, id: t.id }, t.id);
        b.windT = 0.4;
      }
      // Pollinate the closed Lily Gate by brushing past it.
      if (!this.passable[LILY] && racing && this.brushLap !== this.lap && this.brushes < GATE_PER_RACE) {
        const g = this.layout.gate;
        const dx = g.x - b.x;
        const dz = g.z - b.z;
        if (dx * dx + dz * dz < g.brushR * g.brushR) {
          this.brushLap = this.lap;
          this.brushes++;
          this.emit({ type: 'brush', t: this.time, count: this.garden.gate.pollen + this.brushes }, this.brushes);
        }
      }
    }

    if (racing && !this.practice) {
      // ---- the garden watches: accumulate this race's footprint
      if (region < 0) {
        this.sumU[bin] += b.u;
        this.sumV[bin] += b.alt;
        this.cnt[bin]++;
        if (this.seenLap[bin] !== this.lap) { this.seenLap[bin] = this.lap; this.passes[bin]++; }
        if (b.drifting) this.driftT[bin] += dt;
      }
      // ---- checkpoints, laps, finish (sub-step accurate)
      while (this.nextCp < this.cpTargets.length && b.total >= this.cpTargets[this.nextCp]) {
        const target = this.cpTargets[this.nextCp];
        const frac = b.total > prevTotal ? clamp((target - prevTotal) / (b.total - prevTotal), 0, 1) : 1;
        const t = this.time + frac * dt;
        const index = this.nextCp % CHECKPOINTS;
        this.cpTimes.push(t);
        this.nextCp++;
        if (index === CHECKPOINTS - 1) {
          const lapTime = t - this.lapStart;
          this.lapTimes.push(lapTime);
          this.lapStart = t;
          this.lap++;
          if (this.lap >= this.laps) {
            this.finishTime = t;
            this.emit({ type: 'finish', t }, 0);
            this.finished = true;
            if (this.record) this.sample();
            break;
          }
          this.emit({ type: 'lap', t, lap: this.lap, lapTime }, this.lap);
        } else {
          this.emit({ type: 'checkpoint', t, index, lap: this.lap }, index);
        }
      }
    }

    this.steps++;
    this.time = this.steps * dt;
  }

  private sample(): void {
    const b = this.bee;
    const flags =
      (b.boostT > 0 || b.turboT > 0 ? 1 : 0) | (b.drifting ? 2 : 0) | (b.windT > 0 ? 4 : 0) | (b.driftTier << 3);
    this.frames.push(b.x, b.y, b.z, b.yaw, b.bank, b.pitch, flags, b.total);
  }

  ghostFrames(): Float32Array {
    return Float32Array.from(this.frames);
  }

  get frameCount(): number {
    return this.frames.length / GHOST_STRIDE;
  }

  /** What the garden will remember about this race. */
  summary(id: string, date: number): RaceSummary {
    const avgU: number[] = [];
    const avgV: number[] = [];
    const drift: number[] = [];
    for (let i = 0; i < N_BINS; i++) {
      const c = this.cnt[i];
      avgU.push(c > 0 ? r2(this.sumU[i] / c) : 0);
      avgV.push(c > 0 ? r2(this.sumV[i] / c) : 0);
      drift.push(r2(this.driftT[i]));
    }
    return {
      v: 1, id, date, time: this.finishTime, laps: this.laps, lapTimes: this.lapTimes.slice(),
      passes: Array.from(this.passes), avgU, avgV, drift,
      harvest: this.harvest.slice(), brushes: this.brushes,
      branchUse: this.branchUse.slice(), webHits: this.webHits.slice(),
      stats: {
        boosts: this.stats.boosts, turbos: this.stats.turbos, nectar: Math.round(this.stats.nectar),
        topSpeed: r2(this.stats.topSpeed), scrapes: this.stats.scrapes,
      },
    };
  }
}
