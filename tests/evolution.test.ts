import { describe, expect, it } from 'vitest';
import { GATE_NEED, LILY, N_BINS, ROOT } from '../src/core/config';
import {
  GardenState, RaceSummary, describeChanges, evolve, foldHistory, gateOpen, gatePassable, lerpVisual, nectarYield,
  pristine, toVisual, vineSpeedFactor,
} from '../src/garden/evolution';
import { buildLayout } from '../src/world/layout';
import { Track } from '../src/world/track';

const track = new Track();
const layout = buildLayout(track);
const K = layout.nectar.length;

function summary(o: Partial<RaceSummary> = {}): RaceSummary {
  const zeros = (n: number): number[] => new Array<number>(n).fill(0);
  return {
    v: 1, id: 'r', date: 0, time: 70, laps: 2, lapTimes: [35, 35],
    passes: new Array<number>(N_BINS).fill(2), avgU: zeros(N_BINS), avgV: zeros(N_BINS), drift: zeros(N_BINS),
    harvest: zeros(K), brushes: 0, branchUse: [0, 0], webHits: zeros(layout.webs.length),
    stats: { boosts: 0, turbos: 0, nectar: 0, topSpeed: 40, scrapes: 0 },
    ...o,
  };
}

describe('garden evolution engine', () => {
  it('starts pristine', () => {
    const g = pristine(layout);
    expect(g.gen).toBe(0);
    expect(g.traffic.every((t) => t === 0)).toBe(true);
    expect(g.bloom.every((t) => t === 0)).toBe(true);
    expect(gatePassable(g)).toBe(false);
    expect(g.root.vines).toBe(0.5);
  });

  it('is pure: evolve never mutates its inputs', () => {
    const g = pristine(layout);
    const s = summary({ brushes: 2, drift: new Array<number>(N_BINS).fill(0.4), harvest: new Array<number>(K).fill(1) });
    const gCopy = JSON.stringify(g);
    const sCopy = JSON.stringify(s);
    evolve(g, s);
    expect(JSON.stringify(g)).toBe(gCopy);
    expect(JSON.stringify(s)).toBe(sCopy);
  });

  it('is deterministic and survives a JSON round trip', () => {
    const hist = [0, 1, 2, 3, 4].map((i) =>
      summary({
        id: `r${i}`,
        avgU: Array.from({ length: N_BINS }, (_, b) => ((b * 7 + i * 13) % 17) - 8),
        drift: Array.from({ length: N_BINS }, (_, b) => ((b + i) % 9 === 0 ? 0.37 : 0)),
        harvest: Array.from({ length: K }, (_, k) => ((k + i) % 2 === 0 ? 1 : 0)),
        brushes: i % 2,
        branchUse: [i % 3 === 0 ? 2 : 0, 0],
      }),
    );
    const a = foldHistory(layout, hist);
    const b = foldHistory(layout, JSON.parse(JSON.stringify(hist)) as RaceSummary[]);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(a.length).toBe(6);
    expect(a[5].gen).toBe(5);
  });

  it('flower memory: visited slices learn your line and saturate; bypassed slices forget', () => {
    let g = pristine(layout);
    const passes = new Array<number>(N_BINS).fill(2);
    passes[10] = 0;
    const avgU = new Array<number>(N_BINS).fill(6);
    g = evolve(g, summary({ passes, avgU }));
    expect(g.traffic[0]).toBeCloseTo(0.4, 3);
    expect(g.lineU[0]).toBe(6);
    expect(g.traffic[10]).toBe(0);
    for (let i = 0; i < 8; i++) g = evolve(g, summary({ passes, avgU }));
    expect(g.traffic[0]).toBeGreaterThan(0.95);
    expect(g.traffic[0]).toBeLessThanOrEqual(1);
    // Now bypass slice 0 for a few races.
    const skip = passes.slice();
    skip[0] = 0;
    const before = g.traffic[0];
    g = evolve(g, summary({ passes: skip, avgU }));
    expect(g.traffic[0]).toBeLessThan(before);
    // A changed line is followed gradually, not instantly.
    const g2 = evolve(g, summary({ passes, avgU: new Array<number>(N_BINS).fill(-6) }));
    expect(g2.lineU[5]).toBe(0);
  });

  it('nectar memory: harvest tires, rest ripens, both bounded', () => {
    let g = pristine(layout);
    const harvest = new Array<number>(K).fill(0);
    harvest[0] = 2;
    for (let i = 0; i < 5; i++) g = evolve(g, summary({ harvest }));
    expect(g.ripeness[0]).toBe(-2);
    expect(g.ripeness[1]).toBe(2);
    expect(g.harvests[0]).toBe(10);
    expect(nectarYield(g.ripeness[0])).toBeLessThan(0.5);
    expect(nectarYield(g.ripeness[1])).toBeGreaterThan(1.5);
    g = evolve(g, summary());
    expect(g.ripeness[0]).toBe(-1);
  });

  it('shortcut evolution: brushes open the gate, use keeps it open, neglect closes it', () => {
    let g = pristine(layout);
    g = evolve(g, summary({ brushes: 2 }));
    expect(gatePassable(g)).toBe(false);
    expect(gateOpen(g)).toBeCloseTo(2 / GATE_NEED, 5);
    g = evolve(g, summary({ brushes: 5 }));
    expect(gatePassable(g)).toBe(true);
    const use = [0, 0];
    use[LILY] = 2;
    for (let i = 0; i < 4; i++) g = evolve(g, summary({ branchUse: use }));
    expect(gatePassable(g)).toBe(true);
    g = evolve(g, summary());
    expect(gatePassable(g)).toBe(true);
    g = evolve(g, summary());
    expect(gatePassable(g)).toBe(false);
    g = evolve(g, summary({ brushes: 1 }));
    expect(gatePassable(g)).toBe(true);
  });

  it('vegetation response: vines creep when neglected and retreat when used', () => {
    let g = pristine(layout);
    g = evolve(g, summary());
    g = evolve(g, summary());
    expect(g.root.vines).toBe(1);
    g = evolve(g, summary());
    expect(g.root.vines).toBe(1);
    expect(vineSpeedFactor(g.root.vines)).toBeGreaterThan(0.5);
    const use = [0, 0];
    use[ROOT] = 2;
    g = evolve(g, summary({ branchUse: use }));
    expect(g.root.vines).toBe(0.5);
    g = evolve(g, summary({ branchUse: use }));
    expect(g.root.vines).toBe(0);
  });

  it('pollen memory: drifting seeds wildflowers that fade without fresh pollen', () => {
    let g = pristine(layout);
    const drift = new Array<number>(N_BINS).fill(0);
    drift[20] = 0.5;
    g = evolve(g, summary({ drift }));
    expect(g.bloom[20]).toBeCloseTo(0.8, 3);
    expect(g.bloom[21]).toBe(0);
    const peak = g.bloom[20];
    g = evolve(g, summary());
    expect(g.bloom[20]).toBeLessThan(peak);
    expect(g.bloom[20]).toBeGreaterThan(0);
  });

  it('web memory: a torn web stays down for exactly two races', () => {
    let g = pristine(layout);
    const hits = [1, 0, 0];
    g = evolve(g, summary({ webHits: hits }));
    expect(g.webs[0].repair).toBe(2);
    g = evolve(g, summary());
    expect(g.webs[0].repair).toBe(1);
    g = evolve(g, summary());
    expect(g.webs[0].repair).toBe(0);
  });

  it('all values stay in range over a long, hostile history', () => {
    let g: GardenState = pristine(layout);
    for (let i = 0; i < 60; i++) {
      g = evolve(g, summary({
        passes: Array.from({ length: N_BINS }, (_, b) => (b * (i + 3)) % 3),
        avgU: Array.from({ length: N_BINS }, (_, b) => ((b * 31 + i * 7) % 21) - 10),
        drift: Array.from({ length: N_BINS }, (_, b) => ((b + i) % 4) * 0.9),
        harvest: Array.from({ length: K }, (_, k) => (k * i) % 3),
        brushes: i % 4, branchUse: [i % 2, (i >> 1) % 2], webHits: [i % 2, i % 3, 0],
      }));
      for (let b = 0; b < N_BINS; b++) {
        expect(g.traffic[b]).toBeGreaterThanOrEqual(0);
        expect(g.traffic[b]).toBeLessThanOrEqual(1);
        expect(g.bloom[b]).toBeGreaterThanOrEqual(0);
        expect(g.bloom[b]).toBeLessThanOrEqual(1);
        expect(Math.abs(g.lineU[b])).toBeLessThanOrEqual(10);
      }
      for (const r of g.ripeness) expect(Math.abs(r)).toBeLessThanOrEqual(2);
      expect(g.root.vines).toBeGreaterThanOrEqual(0);
      expect(g.root.vines).toBeLessThanOrEqual(1);
      expect(g.gate.pollen).toBeLessThanOrEqual(GATE_NEED);
      expect(vineSpeedFactor(g.root.vines)).toBeGreaterThanOrEqual(0.6);
    }
  });

  it('every change comes with a cause', () => {
    const g0 = pristine(layout);
    const use = [0, 0];
    use[ROOT] = 1;
    const s = summary({
      brushes: 1, drift: new Array<number>(N_BINS).fill(0.3), harvest: Array.from({ length: K }, (_, k) => k % 2),
      branchUse: use, webHits: [1, 0, 0],
    });
    const g1 = evolve(g0, s);
    const notes = describeChanges(g0, g1, s, layout, Array.from({ length: 50 }, (_, i) => i));
    const kinds = new Set(notes.map((n) => n.kind));
    for (const k of ['flowers', 'bloom', 'nectar', 'gate', 'vines', 'web']) expect(kinds.has(k as never), k).toBe(true);
    for (const n of notes) {
      expect(n.title.length).toBeGreaterThan(8);
      expect(n.cause.length).toBeGreaterThan(8);
    }
  });

  it('visual interpolation hits both endpoints', () => {
    const a = toVisual(pristine(layout));
    const b = toVisual(evolve(pristine(layout), summary({ brushes: 2, avgU: new Array<number>(N_BINS).fill(5) })));
    const out = toVisual(pristine(layout));
    lerpVisual(a, b, 0, out);
    expect(out.gate).toBe(a.gate);
    expect(out.traffic[3]).toBe(0);
    lerpVisual(a, b, 1, out);
    expect(out.gate).toBeCloseTo(b.gate, 6);
    expect(out.lineU[3]).toBeCloseTo(5, 5);
    lerpVisual(a, b, 0.5, out);
    expect(out.traffic[3]).toBeCloseTo(0.2, 5);
    // While swinging in from pristine, flowers aim at the *new* line, not at lane centre.
    expect(out.lineU[3]).toBeCloseTo(5, 5);
  });
});
