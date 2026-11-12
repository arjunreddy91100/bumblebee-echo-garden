import { describe, expect, it } from 'vitest';
import { LILY, MAX_GHOSTS } from '../src/core/config';
import { foldHistory, gatePassable } from '../src/garden/evolution';
import { frameCount } from '../src/sim/ghost';
import { buildShowcase } from '../src/sim/showcase';
import { buildLayout } from '../src/world/layout';
import { Track } from '../src/world/track';

const track = new Track();
const layout = buildLayout(track);
const data = buildShowcase(track, layout);

describe('showcase sample data', () => {
  it('is six real, finished races, each flown in the garden the previous one left behind', () => {
    expect(data.ghosts.length).toBe(6);
    expect(data.states.length).toBe(7);
    data.ghosts.forEach((g, i) => {
      expect(g.sample).toBe(true);
      expect(g.gen).toBe(i);
      expect(g.time).toBeGreaterThan(40);
      expect(g.time).toBeLessThan(90);
      expect(frameCount(g)).toBeGreaterThan(1000);
    });
    expect(data.ghosts.length).toBeGreaterThan(MAX_GHOSTS);
  });

  it('shows genuine evolution: the gate is brushed open, then used', () => {
    expect(gatePassable(data.states[0])).toBe(false);
    expect(gatePassable(data.states[1])).toBe(false);
    expect(gatePassable(data.states[2])).toBe(true);
    expect(gatePassable(data.states[6])).toBe(true);
    // The last run really does fly the shortcut.
    expect(data.ghosts[5].log.some((e) => e[1] === 9 && e[2] === LILY)).toBe(true);
    expect(data.lilyEnter).toBeGreaterThan(5);
    // Vines first creep over the neglected root path, then get trampled back.
    expect(data.states[2].root.vines).toBe(1);
    expect(data.states[6].root.vines).toBeLessThan(0.5);
    for (const n of data.notes) expect(n.length).toBeGreaterThan(0);
  });

  it('is reproducible', () => {
    const again = buildShowcase(track, layout);
    expect(again.times).toEqual(data.times);
    expect(JSON.stringify(again.states)).toBe(JSON.stringify(data.states));
  });

  it('never needs the player save: states are a pure fold', () => {
    expect(foldHistory(layout, []).length).toBe(1);
  });
});
