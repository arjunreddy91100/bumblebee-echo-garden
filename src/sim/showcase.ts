/**
 * SAMPLE DATA for the showcase. Six races are flown by the autopilot through
 * the real simulation, each in the garden left behind by the one before, so the
 * cinematic shows genuine ghosts and genuine evolution — just not the player's.
 * Nothing here is ever written to the player's save.
 */
import { ChangeNote, GardenState, GardenVisual, describeChanges, evolve, pristine, toVisual } from '../garden/evolution';
import { LILY } from '../core/config';
import type { Layout } from '../world/layout';
import type { Track } from '../world/track';
import type { GhostData } from './ghost';
import { DEFAULT_PILOT, PilotProfile, simulateRace } from './pilot';

export interface ShowcaseData {
  states: GardenState[];
  visuals: GardenVisual[];
  /** One ghost per race, in order. */
  ghosts: GhostData[];
  notes: ChangeNote[][];
  times: number[];
  /** When the last run first enters the Lily Gate shortcut (seconds). */
  lilyEnter: number;
}

const RUNS: Partial<PilotProfile>[] = [
  { name: 'Sample run 1', nectar: 'A', bias: -0.3, brush: true, lily: false, root: false, seed: 2 },
  { name: 'Sample run 2', nectar: 'ripe', bias: 0.2, brush: true, lily: false, root: false, seed: 5 },
  { name: 'Sample run 3', nectar: 'ripe', bias: -0.1, lily: true, root: false, seed: 9 },
  { name: 'Sample run 4', nectar: 'ripe', bias: 0.3, lily: true, root: true, seed: 12 },
  { name: 'Sample run 5', nectar: 'ripe', bias: -0.4, lily: true, root: true, seed: 17 },
  { name: 'Sample run 6', nectar: 'ripe', bias: 0.1, lily: true, root: true, seed: 23 },
];

export function buildShowcase(track: Track, layout: Layout, sunflowerBins: number[] = []): ShowcaseData {
  const states: GardenState[] = [pristine(layout)];
  const ghosts: GhostData[] = [];
  const notes: ChangeNote[][] = [];
  const times: number[] = [];
  RUNS.forEach((r, i) => {
    const g = states[states.length - 1];
    const { sim, ghost } = simulateRace(track, layout, g, { ...DEFAULT_PILOT, ...r });
    const summary = sim.summary(`sample-${i + 1}`, 0);
    const next = evolve(g, summary);
    notes.push(describeChanges(g, next, summary, layout, sunflowerBins));
    states.push(next);
    ghosts.push({ ...ghost, id: `sample-${i + 1}` });
    times.push(sim.finishTime);
  });
  const last = ghosts[ghosts.length - 1];
  const enter = last.log.find((e) => e[1] === 9 && e[2] === LILY);
  return { states, visuals: states.map(toVisual), ghosts, notes, times, lilyEnter: enter ? enter[0] : 20 };
}
