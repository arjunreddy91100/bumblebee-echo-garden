/**
 * Autopilot. It flies the *same* RaceSim as the player through the same
 * InputFrame — no rails, no special physics. Used for:
 *   - the showcase's clearly-labelled sample runs,
 *   - the title-screen attract flight and the post-race victory glide,
 *   - automated tests that prove the lap is always completable.
 */
import { ALT_MAX, BOOST_COST, LILY, ROOT } from '../core/config';
import { angleDiff, clamp } from '../core/math';
import type { GardenState } from '../garden/evolution';
import type { GhostData } from './ghost';
import type { Layout } from '../world/layout';
import { Track, makeNearest, makePoint } from '../world/track';
import { InputFrame, RaceOptions, RaceSim, idleInput } from './race';

export interface PilotProfile {
  name: string;
  /** Lateral preference, -1 (left) .. +1 (right). */
  bias: number;
  /** Which nectar line to harvest. 'ripe' picks the richer bloom of each pair. */
  nectar: 'A' | 'B' | 'ripe' | 'none';
  root: boolean;
  lily: boolean;
  /** Deliberately brush the closed Lily Gate. */
  brush: boolean;
  drift: boolean;
  boost: boolean;
  wind: boolean;
  wobble: number;
  seed: number;
  /** 0..1 throttle ceiling, for gentle cruising. */
  pace: number;
}

export const DEFAULT_PILOT: PilotProfile = {
  name: 'Autopilot', bias: 0, nectar: 'ripe', root: false, lily: true, brush: false,
  drift: true, boost: true, wind: true, wobble: 1.2, seed: 1, pace: 1,
};

export class Pilot {
  private hold = false;
  private readonly inp: InputFrame = idleInput();
  private readonly p = makePoint();
  private readonly q = makeNearest();

  constructor(private readonly sim: RaceSim, private readonly prof: PilotProfile) {}

  input(): InputFrame {
    const { sim, prof } = this;
    const b = sim.bee;
    const tr = sim.track;
    const lay = sim.layout;
    const la = 9 + b.speed * 0.38;
    let uT = prof.bias * 4 + Math.sin(b.total * 0.011 + prof.seed) * prof.wobble;
    let vT = 0.5 + Math.sin(b.total * 0.007 + prof.seed * 2.3) * prof.wobble * 0.6;
    let tx = 0;
    let tz = 0;
    let onBranch = false;

    // --- commit to a branch?
    for (let bi = 0; bi < tr.branches.length && !onBranch; bi++) {
      const want = (bi === ROOT && prof.root) || (bi === LILY && prof.lily && sim.passable[bi]);
      if (!want) continue;
      const br = tr.branches[bi];
      const span = br.s1 - br.s0;
      const rel = tr.delta(b.s, br.s0);
      if (rel < -35 || rel > span - 2) continue;
      const Lb = br.path.length;
      const q = br.path.nearest(b.x, b.z, -1, this.q);
      const bs = q.dist < 30 ? q.s : clamp((rel / span) * Lb, 0, Lb);
      const ahead = bs + la;
      if (ahead >= Lb) {
        tr.main.at(br.s1 + (ahead - Lb), this.p);
      } else {
        br.path.at(ahead, this.p);
        if (bi === ROOT) vT = 0;
      }
      tx = this.p.x;
      tz = this.p.z;
      onBranch = true;
      // Nectar inside the branch.
      for (const nd of lay.nectar) {
        if (nd.branch !== bi || !sim.nodeReady(nd.id)) continue;
        const d = tr.delta(nd.s, b.s);
        if (d > 2 && d < 70) { vT = nd.v; break; }
      }
    }

    if (!onBranch) {
      // --- nectar
      if (prof.nectar !== 'none') {
        let bestD = 60;
        for (const nd of lay.nectar) {
          if (nd.branch >= 0 || !sim.nodeReady(nd.id)) continue;
          const d = tr.delta(nd.s, b.s);
          if (d < 3 || d >= bestD) continue;
          let wantIt: boolean;
          if (prof.nectar === 'ripe') {
            const other = lay.nectar[nd.line === 'A' ? nd.id + 1 : nd.id - 1];
            const mine = sim.garden.ripeness[nd.id];
            const theirs = other ? sim.garden.ripeness[other.id] : -9;
            wantIt = mine > theirs || (mine === theirs && nd.line === 'A');
          } else {
            wantIt = nd.line === prof.nectar;
          }
          if (wantIt) { bestD = d; uT = nd.u; vT = nd.v; }
        }
      }
      // --- wind tunnels
      if (prof.wind) {
        for (const t of lay.winds) {
          const rel = tr.delta(b.s, t.s0);
          if (rel > -35 && rel < t.s1 - t.s0 - 6) { uT = t.u; vT = t.v; }
        }
      }
      // --- brush the closed gate
      let edge = 8.6;
      if (prof.brush && !sim.passable[LILY]) {
        const d = tr.delta(lay.gate.sMain, b.s);
        if (d > -8 && d < 95) { uT = lay.gate.side * 9.6; vT = 0; edge = 9.6; }
      }
      // --- spiderwebs: neither where we are, where we are going, nor the way between may cross one
      for (let w = 0; w < lay.webs.length; w++) {
        if (!sim.webActive[w]) continue;
        const web = lay.webs[w];
        const d = tr.delta(web.s, b.s);
        if (d < -1 || d > 60) continue;
        const m = 1.8;
        const inside = (u: number, v: number): boolean =>
          u > web.u0 - m && u < web.u1 + m && v > web.v0 - m && v < web.v1 + m;
        if (!inside(uT, vT) && !inside(b.u, b.alt) && !inside((uT + b.u) / 2, (vT + b.alt) / 2)) continue;
        const opts: [number, number, number][] = [];
        if (web.u0 - 3 > -9.2) opts.push([Math.abs(b.u - (web.u0 - 3)), web.u0 - 3, b.alt]);
        if (web.u1 + 3 < 9.2) opts.push([Math.abs(b.u - (web.u1 + 3)), web.u1 + 3, b.alt]);
        if (web.v1 + 2.6 < ALT_MAX - 0.3) opts.push([Math.abs(b.alt - (web.v1 + 2.6)) * 0.7, b.u, web.v1 + 2.6]);
        opts.sort((x, y) => x[0] - y[0]);
        if (opts.length) { uT = opts[0][1]; vT = opts[0][2]; }
      }
      uT = clamp(uT, -edge, edge);
      tr.main.at(b.s + la, this.p);
      tx = this.p.x - this.p.tz * uT;
      tz = this.p.z + this.p.tx * uT;
    }

    const err = angleDiff(Math.atan2(tx - b.x, tz - b.z), b.yaw);
    const aerr = Math.abs(err);
    const inp = this.inp;
    inp.steer = clamp(-err * 2.6, -1, 1);
    inp.vert = clamp((vT - b.alt) * 0.7, -1, 1);
    inp.throttle = prof.pace;
    inp.brake = aerr > 1.25 && b.speed > 24 ? 1 : 0;
    inp.boost = prof.boost && b.nectar >= BOOST_COST && b.boostT <= 0 && aerr < 0.22 && b.stun <= 0;

    if (prof.drift && b.region < 0) {
      if (!this.hold) {
        if (aerr > 0.3 && b.speed > 30 && b.stun <= 0) this.hold = true;
      } else if (b.drifting) {
        // Ride the slide for a mini-turbo; let go once it is earned or if we over-rotate.
        const over = err * b.driftDir;
        if (over > 0.3 || (b.driftTier >= 1 && aerr < 0.16) || b.driftTier >= 3 || Math.abs(b.u) > 8.2) this.hold = false;
      } else if (aerr < 0.1) {
        this.hold = false;
      }
    } else {
      this.hold = false;
    }
    inp.drift = this.hold;
    return inp;
  }
}

export interface SimResult {
  sim: RaceSim;
  ghost: GhostData;
}

/** Fly a whole race headlessly. Deterministic for a given garden + profile. */
export function simulateRace(
  track: Track, layout: Layout, garden: GardenState, prof: PilotProfile,
  opts: RaceOptions = {}, maxSeconds = 400,
): SimResult {
  const sim = new RaceSim(track, layout, garden, opts);
  const pilot = new Pilot(sim, prof);
  const maxSteps = maxSeconds * 120;
  while (!sim.finished && sim.steps < maxSteps) {
    sim.step(pilot.input());
    sim.events.length = 0;
  }
  const ghost: GhostData = {
    id: `sample-${prof.seed}-${garden.gen}`, mode: 'echo', time: sim.finishTime, date: 0, gen: garden.gen,
    laps: sim.laps, lapTimes: sim.lapTimes.slice(), frames: sim.ghostFrames(), log: sim.log.slice(),
    sample: true, label: prof.name,
  };
  return { sim, ghost };
}
