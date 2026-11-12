import { describe, expect, it } from 'vitest';
import { CHECKPOINTS, HALF_W, LILY, ROOT } from '../src/core/config';
import { buildLayout } from '../src/world/layout';
import { Track, makeNearest, makePoint } from '../src/world/track';

const track = new Track();
const layout = buildLayout(track);

describe('track geometry', () => {
  it('is a closed loop of sensible length', () => {
    const m = track.main;
    expect(m.closed).toBe(true);
    expect(track.length).toBeGreaterThan(1100);
    expect(track.length).toBeLessThan(1500);
    expect(Math.hypot(m.px[0] - m.px[m.count], m.pz[0] - m.pz[m.count])).toBeLessThan(1e-3);
  });

  it('is sampled at uniform arc length with unit tangents', () => {
    const m = track.main;
    for (let i = 0; i < m.count; i++) {
      const d = Math.hypot(m.px[i + 1] - m.px[i], m.pz[i + 1] - m.pz[i]);
      expect(d).toBeGreaterThan(m.ds * 0.9);
      expect(d).toBeLessThan(m.ds * 1.1);
      expect(Math.hypot(m.tx[i], m.tz[i])).toBeCloseTo(1, 5);
    }
  });

  it('projects points back onto the track accurately', () => {
    const m = track.main;
    const p = makePoint();
    const n = makeNearest();
    for (let s = 3; s < track.length; s += 37.3) {
      for (const u of [-8, -3, 0, 4, 9]) {
        m.at(s, p);
        const x = p.x - p.tz * u;
        const z = p.z + p.tx * u;
        m.nearest(x, z, -1, n);
        expect(Math.abs(track.delta(n.s, s))).toBeLessThan(0.6);
        expect(n.u).toBeCloseTo(u, 0);
      }
    }
  });

  it('local hinted search agrees with the global search', () => {
    const m = track.main;
    const p = makePoint();
    const a = makeNearest();
    const b = makeNearest();
    let hint = 0;
    for (let s = 0; s < track.length; s += 0.4) {
      m.at(s, p);
      m.nearest(p.x + 2, p.z - 1, hint, a);
      m.nearest(p.x + 2, p.z - 1, -1, b);
      hint = a.i;
      expect(Math.abs(track.delta(a.s, b.s))).toBeLessThan(1.5);
    }
  });

  it('never passes close to itself (no corridor overlaps away from junctions)', () => {
    const m = track.main;
    let min = Infinity;
    for (let i = 0; i < m.count; i += 4) {
      for (let j = i + 80; j < m.count; j += 4) {
        if (m.count - j + i < 80) continue;
        const d = Math.hypot(m.px[i] - m.px[j], m.pz[i] - m.pz[j]);
        if (d < min) min = d;
      }
    }
    expect(min).toBeGreaterThan(HALF_W * 2 + 20);
  });

  it('has gentle enough corners to fly at speed', () => {
    const m = track.main;
    let maxTurn = 0;
    for (let i = 0; i < m.count; i++) {
      const j = (i + 10) % m.count;
      const dot = m.tx[i] * m.tx[j] + m.tz[i] * m.tz[j];
      maxTurn = Math.max(maxTurn, Math.acos(Math.min(1, dot)) / (10 * m.ds));
    }
    // curvature = 1 / radius; keep the minimum radius above ~30 units.
    expect(maxTurn).toBeLessThan(1 / 30);
  });

  it('places checkpoints evenly', () => {
    expect(track.checkpoints.length).toBe(CHECKPOINTS - 1);
    expect(track.checkpoints[0]).toBeCloseTo(track.length / CHECKPOINTS, 5);
  });
});

describe('branches', () => {
  it('both branches start and end on the main lap and are real shortcuts', () => {
    const n = makeNearest();
    for (const br of track.branches) {
      const p = br.path;
      expect(track.main.nearest(p.px[0], p.pz[0], -1, n).dist).toBeLessThan(0.5);
      expect(track.main.nearest(p.px[p.count], p.pz[p.count], -1, n).dist).toBeLessThan(0.5);
      expect(p.length).toBeLessThan(br.s1 - br.s0 - 30);
    }
  });

  it('branch progress mapping is monotonic and lands on the rejoin point', () => {
    for (const br of track.branches) {
      expect(track.mapBranch(br, 0)).toBeCloseTo(track.wrap(br.s0), 3);
      expect(track.mapBranch(br, br.path.length)).toBeCloseTo(track.wrap(br.s1), 3);
      let prev = -1;
      for (let b = 0; b <= br.path.length; b += 5) {
        const s = track.mapBranch(br, b);
        expect(s).toBeGreaterThan(prev);
        prev = s;
      }
    }
  });

  it('branches separate cleanly from the main corridor in their middle', () => {
    const n = makeNearest();
    const p = makePoint();
    for (const br of track.branches) {
      br.path.at(br.path.length / 2, p);
      expect(track.main.nearest(p.x, p.z, -1, n).dist).toBeGreaterThan(HALF_W + br.halfWidth + 10);
    }
  });

  it('root and lily do not overlap each other', () => {
    const n = makeNearest();
    const root = track.branches[ROOT].path;
    const lily = track.branches[LILY].path;
    const p = makePoint();
    for (let b = 40; b < root.length - 40; b += 5) {
      root.at(b, p);
      expect(lily.nearest(p.x, p.z, -1, n).dist).toBeGreaterThan(20);
    }
  });
});

describe('layout', () => {
  it('puts every main-lap nectar bloom inside the corridor', () => {
    const n = makeNearest();
    for (const nd of layout.nectar) {
      if (nd.branch >= 0) continue;
      track.main.nearest(nd.x, nd.z, -1, n);
      expect(n.dist).toBeLessThan(HALF_W - 1);
    }
    expect(layout.nectar.length).toBe(40);
  });

  it('never lets a web span the full corridor', () => {
    for (const w of layout.webs) expect(w.u1 - w.u0).toBeLessThan(HALF_W * 2 * 0.6);
  });

  it('stands the Lily Gate off the main lap but within brushing reach of its edge', () => {
    const n = makeNearest();
    const g = layout.gate;
    track.main.nearest(g.x, g.z, -1, n);
    expect(n.dist).toBeGreaterThan(HALF_W + 6);
    expect(n.dist - HALF_W).toBeLessThan(g.brushR - 1.5);
  });
});
