import { describe, expect, it } from 'vitest';
import { GHOST_HZ, GHOST_STRIDE, MAX_GHOSTS } from '../src/core/config';
import { MemoryKV, Store } from '../src/core/store';
import { evolve, foldHistory, pristine } from '../src/garden/evolution';
import {
  GhostData, decodeFrames, encodeFrames, frameCount, loadGhost, makePose, samplePose, storeGhost, timeAtProgress,
} from '../src/sim/ghost';
import { DEFAULT_PILOT, simulateRace } from '../src/sim/pilot';
import { buildLayout } from '../src/world/layout';
import { Track } from '../src/world/track';

const track = new Track();
const layout = buildLayout(track);
const G0 = pristine(layout);
const run = simulateRace(track, layout, G0, DEFAULT_PILOT);
const ghost = run.ghost;

describe('ghost recording', () => {
  it('records real gameplay at 30 Hz for the whole race', () => {
    const n = frameCount(ghost);
    expect(ghost.frames.length % GHOST_STRIDE).toBe(0);
    // One sample per 1/30 s plus the exact-finish sample.
    expect(n).toBe(Math.floor(ghost.time * GHOST_HZ + 1e-6) + 2);
    expect(ghost.log.some((e) => e[1] === 10)).toBe(true);
  });

  it('survives base64 encoding bit-for-bit', () => {
    const back = decodeFrames(encodeFrames(ghost.frames));
    expect(back.length).toBe(ghost.frames.length);
    for (let i = 0; i < back.length; i += 97) expect(back[i]).toBe(ghost.frames[i]);
    const g2 = loadGhost(JSON.parse(JSON.stringify(storeGhost(ghost))));
    expect(Array.from(g2.frames)).toEqual(Array.from(ghost.frames));
    expect(g2.time).toBe(ghost.time);
  });

  it('replays the recorded samples exactly at sample times', () => {
    const pose = makePose();
    for (const i of [0, 1, 17, 300, 900]) {
      samplePose(ghost, i / GHOST_HZ, pose);
      expect(pose.x).toBeCloseTo(ghost.frames[i * GHOST_STRIDE], 3);
      expect(pose.y).toBeCloseTo(ghost.frames[i * GHOST_STRIDE + 1], 3);
      expect(pose.z).toBeCloseTo(ghost.frames[i * GHOST_STRIDE + 2], 3);
    }
  });

  it('interpolates smoothly between samples (no teleporting)', () => {
    const a = makePose();
    const b = makePose();
    let maxStep = 0;
    const dt = 1 / 240;
    samplePose(ghost, 0, a);
    for (let t = dt; t < ghost.time; t += dt) {
      samplePose(ghost, t, b);
      maxStep = Math.max(maxStep, Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z));
      a.x = b.x; a.y = b.y; a.z = b.z;
    }
    // Fastest possible speed is ~75 u/s → ~0.31 units per 1/240 s.
    expect(maxStep).toBeLessThan(0.45);
  });

  it('matches a live re-simulation at arbitrary times (replay is faithful)', () => {
    // Re-run the same deterministic race and compare mid-sample positions.
    const again = simulateRace(track, layout, G0, DEFAULT_PILOT).ghost;
    const p = makePose();
    const q = makePose();
    for (let t = 0.013; t < ghost.time; t += 1.37) {
      samplePose(ghost, t, p);
      samplePose(again, t, q);
      expect(p.x).toBe(q.x);
      expect(p.z).toBe(q.z);
    }
  });

  it('ends on the finish line at the finish time and then holds', () => {
    const p = makePose();
    samplePose(ghost, ghost.time, p);
    expect(p.done).toBe(true);
    expect(p.progress).toBeGreaterThanOrEqual(track.length * ghost.laps - 0.6);
    const x = p.x;
    samplePose(ghost, ghost.time + 5, p);
    expect(p.x).toBe(x);
    samplePose(ghost, ghost.time * 0.5, p);
    expect(p.done).toBe(false);
  });

  it('maps progress back to time for live deltas', () => {
    expect(timeAtProgress(ghost, -100)).toBe(0);
    expect(timeAtProgress(ghost, 1e9)).toBe(ghost.time);
    const p = makePose();
    for (const t of [5, 20, 41.7]) {
      samplePose(ghost, t, p);
      expect(timeAtProgress(ghost, p.progress)).toBeCloseTo(t, 1);
    }
    // First-lap split agrees with the simulation's own lap timer.
    expect(timeAtProgress(ghost, track.length)).toBeCloseTo(ghost.lapTimes[0], 1);
  });
});

describe('persistence', () => {
  const mk = (id: string, time: number, date: number): GhostData => ({ ...ghost, id, time, date, sample: false });

  it('restores ghosts, history and settings after a "refresh"', () => {
    const kv = new MemoryKV();
    const a = new Store(kv);
    a.settings.music = 0.25;
    a.addGhost(mk('g1', 71, 1));
    const s1 = run.sim.summary('r1', 1);
    a.summaries.push(s1);
    a.tutorialDone = true;
    expect(a.save()).toBe(true);

    const b = new Store(kv);
    expect(b.settings.music).toBe(0.25);
    expect(b.tutorialDone).toBe(true);
    expect(b.ghosts.echo.length).toBe(1);
    expect(Array.from(b.ghosts.echo[0].frames)).toEqual(Array.from(ghost.frames));
    expect(b.summaries).toEqual([s1]);
    // The garden recomputed after reload is identical to the one before it.
    expect(foldHistory(layout, b.summaries)[1]).toEqual(evolve(G0, s1));
    // And the reloaded ghost replays identically.
    const p = makePose();
    const q = makePose();
    samplePose(ghost, 33.33, p);
    samplePose(b.ghosts.echo[0], 33.33, q);
    expect(q).toEqual(p);
  });

  it(`keeps at most ${MAX_GHOSTS} ghosts per mode and never drops the fastest`, () => {
    const s = new Store(new MemoryKV());
    s.addGhost(mk('best', 60, 1));
    for (let i = 2; i <= 9; i++) s.addGhost(mk(`g${i}`, 70 + i, i));
    expect(s.ghosts.echo.length).toBe(MAX_GHOSTS);
    expect(s.best('echo')!.id).toBe('best');
    expect(s.ghosts.echo.map((g) => g.id)).toEqual(['best', 'g6', 'g7', 'g8', 'g9']);
    s.addGhost({ ...mk('p1', 65, 20), mode: 'pure' });
    expect(s.ghosts.pure.length).toBe(1);
    expect(s.ghosts.echo.length).toBe(MAX_GHOSTS);
  });

  it('copes with corrupt or missing saves', () => {
    const kv = new MemoryKV();
    kv.setItem('bumblebee-echo-garden/v1', '{not json');
    const s = new Store(kv);
    expect(s.summaries).toEqual([]);
    expect(s.ghosts.echo).toEqual([]);
  });

  it('resetting the garden clears echo history but keeps pure-mode ghosts', () => {
    const s = new Store(new MemoryKV());
    s.addGhost(mk('e', 70, 1));
    s.addGhost({ ...mk('p', 70, 2), mode: 'pure' });
    s.summaries.push(run.sim.summary('r', 1));
    s.resetGarden();
    expect(s.summaries.length).toBe(0);
    expect(s.ghosts.echo.length).toBe(0);
    expect(s.ghosts.pure.length).toBe(1);
  });
});
