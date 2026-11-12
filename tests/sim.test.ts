import { describe, expect, it } from 'vitest';
import { CHECKPOINTS, GATE_NEED, HALF_W, LAPS, LILY, ROOT } from '../src/core/config';
import { GardenState, evolve, foldHistory, gatePassable, pristine } from '../src/garden/evolution';
import { DEFAULT_PILOT, PilotProfile, simulateRace } from '../src/sim/pilot';
import { RaceSim, idleInput } from '../src/sim/race';
import { buildLayout } from '../src/world/layout';
import { Track, makeNearest } from '../src/world/track';

const track = new Track();
const layout = buildLayout(track);
const G0 = pristine(layout);
const P = (o: Partial<PilotProfile> = {}): PilotProfile => ({ ...DEFAULT_PILOT, ...o });

function openGate(g: GardenState): GardenState {
  return { ...g, gate: { pollen: GATE_NEED, idle: 0 } };
}

describe('race simulation', () => {
  it('an autopilot completes the pristine lap with every checkpoint in order', () => {
    const { sim } = simulateRace(track, layout, G0, P());
    expect(sim.finished).toBe(true);
    expect(sim.lapTimes.length).toBe(LAPS);
    expect(sim.cpTimes.length).toBe(LAPS * CHECKPOINTS);
    for (let i = 1; i < sim.cpTimes.length; i++) expect(sim.cpTimes[i]).toBeGreaterThan(sim.cpTimes[i - 1]);
    expect(sim.finishTime).toBeGreaterThan(40);
    expect(sim.finishTime).toBeLessThan(110);
    expect(sim.lapTimes.reduce((a, b) => a + b, 0)).toBeCloseTo(sim.finishTime, 6);
  });

  it('is deterministic: same garden + same inputs → identical race', () => {
    const a = simulateRace(track, layout, G0, P({ seed: 7 }));
    const b = simulateRace(track, layout, G0, P({ seed: 7 }));
    expect(a.sim.finishTime).toBe(b.sim.finishTime);
    expect(Array.from(a.ghost.frames)).toEqual(Array.from(b.ghost.frames));
    expect(a.sim.summary('x', 0)).toEqual(b.sim.summary('x', 0));
  });

  it('keeps the bee inside a corridor at all times', () => {
    const sim = new RaceSim(track, layout, G0);
    const n = makeNearest();
    const inp = idleInput();
    inp.throttle = 1;
    let worst = 0;
    // Fly straight with hard, erratic steering: the walls must hold.
    for (let i = 0; i < 120 * 40; i++) {
      inp.steer = Math.sin(i * 0.013) > 0 ? 1 : -1;
      inp.drift = i % 400 < 200;
      inp.vert = Math.sin(i * 0.004);
      sim.step(inp);
      const b = sim.bee;
      let over = track.main.nearest(b.x, b.z, -1, n).dist - HALF_W;
      for (const br of track.branches) {
        if (!sim.passable[br.id]) continue;
        over = Math.min(over, br.path.nearest(b.x, b.z, -1, n).dist - br.halfWidth);
      }
      worst = Math.max(worst, over);
    }
    expect(worst).toBeLessThan(0.05);
  });

  it('does nothing without input, and cannot finish by flying backwards', () => {
    const sim = new RaceSim(track, layout, G0);
    for (let i = 0; i < 600; i++) sim.step(idleInput());
    expect(sim.bee.speed).toBe(0);
    expect(sim.bee.total).toBeCloseTo(-14, 3);
    // Turn around and fly the wrong way for a whole lap and more.
    sim.bee.yaw += Math.PI;
    sim.bee.velYaw += Math.PI;
    const pilotless = idleInput();
    pilotless.throttle = 1;
    let wrong = 0;
    for (let i = 0; i < 120 * 50; i++) {
      // crude wall-following is enough: the corridor walls redirect the bee
      sim.step(pilotless);
      if (sim.bee.wrongWay > 1) wrong++;
    }
    expect(sim.bee.total).toBeLessThan(-400);
    expect(wrong).toBeGreaterThan(0);
    expect(sim.finished).toBe(false);
    expect(sim.cpTimes.length).toBe(0);
  });

  it('the closed Lily Gate cannot be entered; the open one is faster', () => {
    const closed = simulateRace(track, layout, G0, P({ lily: true, nectar: 'none', boost: false, wobble: 0 }));
    expect(closed.sim.summary('a', 0).branchUse[LILY]).toBe(0);
    const open = simulateRace(track, layout, openGate(G0), P({ lily: true, nectar: 'none', boost: false, wobble: 0 }));
    expect(open.sim.summary('b', 0).branchUse[LILY]).toBe(LAPS);
    expect(open.sim.finishTime).toBeLessThan(closed.sim.finishTime - 1.5);
  });

  it('brushing the closed gate is recorded once per lap', () => {
    const run = simulateRace(track, layout, G0, P({ brush: true }));
    expect(run.sim.summary('a', 0).brushes).toBe(LAPS);
    const none = simulateRace(track, layout, G0, P({ brush: false, bias: 0.8, nectar: 'none', wobble: 0 }));
    expect(none.sim.summary('a', 0).brushes).toBe(0);
  });

  it('vines slow the root path but never block it', () => {
    const clear = { ...G0, root: { vines: 0, neglect: 0 } };
    const grown = { ...G0, root: { vines: 1, neglect: 9 } };
    const prof = P({ root: true, nectar: 'none', boost: false, wobble: 0 });
    const a = simulateRace(track, layout, clear, prof);
    const b = simulateRace(track, layout, grown, prof);
    expect(a.sim.finished && b.sim.finished).toBe(true);
    expect(a.sim.summary('a', 0).branchUse[ROOT]).toBe(LAPS);
    expect(b.sim.summary('b', 0).branchUse[ROOT]).toBe(LAPS);
    expect(b.sim.finishTime).toBeGreaterThan(a.sim.finishTime + 1);
  });

  it('nectar boosts make a real difference', () => {
    const slow = simulateRace(track, layout, G0, P({ nectar: 'none', boost: false, drift: false, wind: false }));
    const fast = simulateRace(track, layout, G0, P());
    expect(fast.sim.stats.boosts).toBeGreaterThan(4);
    expect(fast.sim.finishTime).toBeLessThan(slow.sim.finishTime - 2);
  });

  it('webs stick: flying into one costs time and is remembered', () => {
    const sim = new RaceSim(track, layout, G0);
    const inp = idleInput();
    inp.throttle = 1;
    let hit = false;
    // Steer toward the right-hand side, where the first web hangs.
    const web = layout.webs[0];
    for (let i = 0; i < 120 * 30 && !hit; i++) {
      const b = sim.bee;
      const want = (web.u0 + web.u1) / 2;
      inp.steer = Math.max(-1, Math.min(1, (want - b.u) * 0.25 - (b.yaw - Math.atan2(1, 0)) * 0));
      // simple track-follow: steer by lateral error plus heading error from the autopilot's target
      const before = sim.bee.speed;
      sim.step(inp);
      for (const e of sim.events) if (e.type === 'web') hit = true;
      sim.events.length = 0;
      if (hit) expect(sim.bee.speed).toBeLessThan(before * 0.5);
      if (track.delta(b.s, web.s) > 30) break;
    }
    // The crude steering above may or may not find the web; the invariant we need is in the summary.
    const s = sim.summary('w', 0);
    expect(s.webHits[0]).toBe(hit ? 1 : 0);
  });
});

describe('the lap is always completable', () => {
  const profiles: PilotProfile[] = [
    P({ name: 'left', bias: -0.9, nectar: 'A', seed: 3 }),
    P({ name: 'right', bias: 0.9, nectar: 'B', seed: 5 }),
    P({ name: 'rooty', root: true, seed: 8 }),
    P({ name: 'brusher', brush: true, seed: 11 }),
    P({ name: 'plain', nectar: 'none', drift: false, boost: false, wind: false, seed: 13 }),
  ];

  it('through twelve generations of evolution, every profile still finishes', () => {
    let g = G0;
    const history = [];
    for (let i = 0; i < 12; i++) {
      const prof = profiles[i % profiles.length];
      const { sim } = simulateRace(track, layout, g, prof);
      expect(sim.finished, `gen ${i} ${prof.name}`).toBe(true);
      expect(sim.finishTime).toBeLessThan(120);
      const s = sim.summary(`r${i}`, i);
      history.push(s);
      g = evolve(g, s);
    }
    expect(g.gen).toBe(12);
    // Folding the stored history reproduces the live state exactly.
    const folded = foldHistory(layout, history);
    expect(folded[folded.length - 1]).toEqual(g);
  });

  it('in the worst-case garden (all vines, all webs, all nectar wilted, gate shut)', () => {
    const worst: GardenState = {
      ...G0,
      ripeness: G0.ripeness.map(() => -2),
      root: { vines: 1, neglect: 99 },
      webs: G0.webs.map(() => ({ repair: 0 })),
      gate: { pollen: 0, idle: 0 },
    };
    for (const prof of profiles) {
      const { sim } = simulateRace(track, layout, worst, prof);
      expect(sim.finished, prof.name).toBe(true);
    }
  });

  it('a brushing pilot opens the gate, then flies through it', () => {
    let g = G0;
    let races = 0;
    while (!gatePassable(g) && races < 6) {
      const { sim } = simulateRace(track, layout, g, P({ brush: true, lily: true }));
      g = evolve(g, sim.summary(`b${races}`, races));
      races++;
    }
    expect(gatePassable(g)).toBe(true);
    expect(races).toBe(2);
    const { sim } = simulateRace(track, layout, g, P({ lily: true }));
    expect(sim.summary('through', 0).branchUse[LILY]).toBe(LAPS);
  });
});
