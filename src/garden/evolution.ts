/**
 * THE LIVING GARDEN — a deterministic, event-sourced evolution engine.
 *
 * The garden is never mutated in place. Its state is a pure fold over the
 * player's race history:
 *
 *     G0 = pristine          Gn = evolve(Gn-1, raceSummary_n)
 *
 * Only arithmetic is used (no Math.sin/exp, no randomness), and every stored
 * value is rounded, so the same history produces the same garden on every
 * machine. Because every generation can be recomputed, the timeline scrubber
 * and the before/after comparison come for free.
 *
 * The rules are built to avoid a "rut": what you use wears out, what you
 * neglect recovers. The fastest line keeps moving.
 */
import { GATE_NEED, GATE_PER_RACE, LILY, N_BINS, ROOT } from '../core/config';
import { clamp, lerp, r2, r3 } from '../core/math';
import type { Layout } from '../world/layout';

export interface RaceSummary {
  v: 1;
  id: string;
  date: number;
  time: number;
  laps: number;
  lapTimes: number[];
  /** Per lap-slice: how many laps crossed it on the main route. */
  passes: number[];
  /** Per lap-slice: mean lateral / vertical position of the flight line. */
  avgU: number[];
  avgV: number[];
  /** Per lap-slice: seconds spent drifting. */
  drift: number[];
  /** Per nectar node: times harvested. */
  harvest: number[];
  /** Times the closed Lily Gate was brushed (max one per lap). */
  brushes: number;
  /** Per branch: laps that used it. */
  branchUse: number[];
  /** Per web: hits. */
  webHits: number[];
  stats: { boosts: number; turbos: number; nectar: number; topSpeed: number; scrapes: number };
}

export interface GardenState {
  /** Number of races folded in. */
  gen: number;
  /** How worn each lap-slice is, 0..1. */
  traffic: number[];
  /** Remembered racing line. */
  lineU: number[];
  lineV: number[];
  /** Wildflower bloom seeded by drifting, 0..1. */
  bloom: number[];
  /** Per nectar node, -2 (wilted) .. +2 (lush). */
  ripeness: number[];
  harvests: number[];
  gate: { pollen: number; idle: number };
  root: { vines: number; neglect: number };
  webs: { repair: number }[];
}

export const YIELD = [0.35, 0.7, 1, 1.35, 1.7];
export const nectarYield = (ripeness: number): number => YIELD[clamp(Math.round(ripeness), -2, 2) + 2];
export const gateOpen = (g: GardenState): number => clamp(g.gate.pollen / GATE_NEED, 0, 1);
export const gatePassable = (g: GardenState): boolean => g.gate.pollen >= GATE_NEED;
/** Vines never block the root path; they only slow it. */
export const vineSpeedFactor = (vines: number): number => 1 - 0.4 * clamp(vines, 0, 1);

export function pristine(layout: Layout): GardenState {
  const zeros = (n: number): number[] => new Array<number>(n).fill(0);
  return {
    gen: 0,
    traffic: zeros(N_BINS),
    lineU: zeros(N_BINS),
    lineV: zeros(N_BINS),
    bloom: zeros(N_BINS),
    ripeness: zeros(layout.nectar.length),
    harvests: zeros(layout.nectar.length),
    gate: { pollen: 0, idle: 0 },
    root: { vines: 0.5, neglect: 0 },
    webs: layout.webs.map(() => ({ repair: 0 })),
  };
}

/** One generation step. Pure: never touches its inputs. */
export function evolve(g: GardenState, r: RaceSummary): GardenState {
  const n: GardenState = {
    gen: g.gen + 1,
    traffic: g.traffic.slice(),
    lineU: g.lineU.slice(),
    lineV: g.lineV.slice(),
    bloom: g.bloom.slice(),
    ripeness: g.ripeness.slice(),
    harvests: g.harvests.slice(),
    gate: { ...g.gate },
    root: { ...g.root },
    webs: g.webs.map((w) => ({ ...w })),
  };

  // Flower memory: slices you fly through remember your line; bypassed ones forget.
  for (let i = 0; i < N_BINS; i++) {
    if ((r.passes[i] ?? 0) > 0) {
      const a = g.traffic[i] < 0.001 ? 1 : 0.5;
      n.lineU[i] = r3(lerp(g.lineU[i], r.avgU[i] ?? 0, a));
      n.lineV[i] = r3(lerp(g.lineV[i], r.avgV[i] ?? 0, a));
      n.traffic[i] = r3(g.traffic[i] + (1 - g.traffic[i]) * 0.4);
    } else {
      n.traffic[i] = r3(g.traffic[i] * 0.7);
    }
    // Pollen memory: drifting scatters pollen; wildflowers bloom there, then fade.
    n.bloom[i] = r3(clamp(g.bloom[i] * 0.75 + (r.drift[i] ?? 0) * 1.6, 0, 1));
  }

  // Nectar memory: harvested blooms tire, rested blooms ripen.
  for (let k = 0; k < n.ripeness.length; k++) {
    const h = r.harvest[k] ?? 0;
    if (h > 0) {
      n.ripeness[k] = Math.max(-2, g.ripeness[k] - 1);
      n.harvests[k] = g.harvests[k] + h;
    } else {
      n.ripeness[k] = Math.min(2, g.ripeness[k] + 1);
    }
  }

  // Shortcut evolution: brush the Lily Gate open; neglect lets it close again.
  if (gatePassable(g)) {
    n.gate.idle = (r.branchUse[LILY] ?? 0) > 0 ? 0 : g.gate.idle + 1;
    if (n.gate.idle >= 2) {
      n.gate.pollen = GATE_NEED - 1;
      n.gate.idle = 0;
    }
  } else {
    n.gate.pollen = Math.min(GATE_NEED, g.gate.pollen + Math.min(r.brushes, GATE_PER_RACE));
    n.gate.idle = 0;
  }

  // Vegetation response: each pass tramples the root-path vines back; neglect lets them creep.
  const rootUse = r.branchUse[ROOT] ?? 0;
  if (rootUse > 0) {
    n.root.vines = r2(Math.max(0, g.root.vines - 0.25 * Math.min(2, rootUse)));
    n.root.neglect = 0;
  } else {
    n.root.vines = r2(Math.min(1, g.root.vines + 0.25));
    n.root.neglect = g.root.neglect + 1;
  }

  // Web memory: a web you tear stays down for two races, then the spider rebuilds.
  for (let w = 0; w < n.webs.length; w++) {
    if ((r.webHits[w] ?? 0) > 0 && g.webs[w].repair === 0) n.webs[w].repair = 2;
    else n.webs[w].repair = Math.max(0, g.webs[w].repair - 1);
  }
  return n;
}

/** All generations, pristine first. */
export function foldHistory(layout: Layout, history: RaceSummary[]): GardenState[] {
  const out = [pristine(layout)];
  for (const r of history) out.push(evolve(out[out.length - 1], r));
  return out;
}

// ---------------------------------------------------------------------------
// Visual projection: a flat, interpolatable view of a generation.
// ---------------------------------------------------------------------------

export interface GardenVisual {
  traffic: Float32Array;
  lineU: Float32Array;
  lineV: Float32Array;
  bloom: Float32Array;
  ripeness: Float32Array;
  gate: number;
  vines: number;
  webTorn: Float32Array;
}

export function toVisual(g: GardenState): GardenVisual {
  return {
    traffic: Float32Array.from(g.traffic),
    lineU: Float32Array.from(g.lineU),
    lineV: Float32Array.from(g.lineV),
    bloom: Float32Array.from(g.bloom),
    ripeness: Float32Array.from(g.ripeness),
    gate: gateOpen(g),
    vines: g.root.vines,
    webTorn: Float32Array.from(g.webs.map((w) => (w.repair > 0 ? 1 : 0))),
  };
}

export function lerpVisual(a: GardenVisual, b: GardenVisual, t: number, out: GardenVisual): GardenVisual {
  const mix = (x: Float32Array, y: Float32Array, o: Float32Array): void => {
    for (let i = 0; i < o.length; i++) o[i] = x[i] + (y[i] - x[i]) * t;
  };
  // A slice with no memory yet has no line: adopt the other side's line so
  // flowers swing in from the sun instead of sweeping across the track.
  for (let i = 0; i < out.lineU.length; i++) {
    const wa = a.traffic[i] > 0.001;
    const wb = b.traffic[i] > 0.001;
    const ua = wa ? a.lineU[i] : b.lineU[i];
    const ub = wb ? b.lineU[i] : a.lineU[i];
    const va = wa ? a.lineV[i] : b.lineV[i];
    const vb = wb ? b.lineV[i] : a.lineV[i];
    out.lineU[i] = ua + (ub - ua) * t;
    out.lineV[i] = va + (vb - va) * t;
  }
  mix(a.traffic, b.traffic, out.traffic);
  mix(a.bloom, b.bloom, out.bloom);
  mix(a.ripeness, b.ripeness, out.ripeness);
  mix(a.webTorn, b.webTorn, out.webTorn);
  out.gate = a.gate + (b.gate - a.gate) * t;
  out.vines = a.vines + (b.vines - a.vines) * t;
  return out;
}

export function cloneVisual(v: GardenVisual): GardenVisual {
  return {
    traffic: v.traffic.slice(), lineU: v.lineU.slice(), lineV: v.lineV.slice(), bloom: v.bloom.slice(),
    ripeness: v.ripeness.slice(), gate: v.gate, vines: v.vines, webTorn: v.webTorn.slice(),
  };
}

// ---------------------------------------------------------------------------
// Cause → effect notes, shown on the results screen and the timeline.
// ---------------------------------------------------------------------------

export interface ChangeNote {
  kind: 'flowers' | 'bloom' | 'nectar' | 'gate' | 'vines' | 'web';
  tone: 'good' | 'bad' | 'neutral';
  title: string;
  cause: string;
}

export function describeChanges(
  prev: GardenState, next: GardenState, r: RaceSummary, layout: Layout, sunflowerBins: number[] = [],
): ChangeNote[] {
  const notes: ChangeNote[] = [];
  const TURN = 0.3;

  // Flowers
  let turned = 0;
  let released = 0;
  if (sunflowerBins.length) {
    for (const b of sunflowerBins) {
      if (b < 0) continue;
      if (prev.traffic[b] < TURN && next.traffic[b] >= TURN) turned++;
      if (prev.traffic[b] >= TURN && next.traffic[b] < TURN) released++;
    }
  }
  let shifted = 0;
  for (let i = 0; i < N_BINS; i++) {
    if (prev.traffic[i] > 0.001 && (r.passes[i] ?? 0) > 0 && Math.abs(next.lineU[i] - prev.lineU[i]) > 1.5) shifted++;
  }
  if (turned > 0) {
    notes.push({
      kind: 'flowers', tone: 'good',
      title: `${turned} sunflower${turned === 1 ? '' : 's'} turned from the sun to face your line`,
      cause: 'You flew past them — sunflowers follow whoever visits most.',
    });
  } else if (shifted > 6) {
    notes.push({
      kind: 'flowers', tone: 'neutral',
      title: `Flowers re-aimed along ${Math.round((shifted / N_BINS) * 100)}% of the lap`,
      cause: 'Your racing line moved, so the garden is following the new one.',
    });
  }
  if (released > 0) {
    notes.push({
      kind: 'flowers', tone: 'neutral',
      title: `${released} sunflower${released === 1 ? '' : 's'} drifted back toward the sun`,
      cause: 'You bypassed their stretch of the lap.',
    });
  }

  // Wildflowers
  let grown = 0;
  let faded = 0;
  for (let i = 0; i < N_BINS; i++) {
    if (next.bloom[i] - prev.bloom[i] > 0.12) grown++;
    else if (prev.bloom[i] > 0.3 && next.bloom[i] < prev.bloom[i] - 0.05 && (r.drift[i] ?? 0) === 0) faded++;
  }
  const metres = (n: number): number => Math.round((n / N_BINS) * 128) * 10;
  if (grown > 0) {
    notes.push({
      kind: 'bloom', tone: 'good',
      title: `Wildflowers bloomed along ~${metres(grown)} m of track`,
      cause: 'Pollen you scattered while drifting took root. Skim low over them for free nectar.',
    });
  }
  if (faded > 3) {
    notes.push({
      kind: 'bloom', tone: 'neutral',
      title: `Wildflowers thinned along ~${metres(faded)} m`,
      cause: 'No fresh drift pollen landed there this race.',
    });
  }

  // Nectar
  let tired = 0;
  let ripened = 0;
  let lush = 0;
  let wilted = 0;
  for (let k = 0; k < next.ripeness.length; k++) {
    if (next.ripeness[k] < prev.ripeness[k]) {
      tired++;
      if (next.ripeness[k] === -2) wilted++;
    } else if (next.ripeness[k] > prev.ripeness[k]) {
      ripened++;
      if (next.ripeness[k] === 2) lush++;
    }
  }
  if (tired > 0) {
    notes.push({
      kind: 'nectar', tone: 'bad',
      title: `${tired} nectar bloom${tired === 1 ? '' : 's'} tired${wilted ? ` (${wilted} now wilted)` : ''}`,
      cause: 'You harvested them. Tired blooms give less boost until they rest a race.',
    });
  }
  if (ripened > 0) {
    notes.push({
      kind: 'nectar', tone: 'good',
      title: `${ripened} nectar bloom${ripened === 1 ? '' : 's'} ripened${lush ? ` (${lush} now lush)` : ''}`,
      cause: 'You left them alone. Rested blooms give up to 70% more boost.',
    });
  }

  // Lily gate
  const wasOpen = gatePassable(prev);
  const isOpen = gatePassable(next);
  if (!wasOpen && isOpen) {
    notes.push({
      kind: 'gate', tone: 'good',
      title: 'The Lily Gate opened — a new shortcut across the pond',
      cause: `You brushed its petals ${GATE_NEED} times. Keep using it or it will close.`,
    });
  } else if (!wasOpen && next.gate.pollen > prev.gate.pollen) {
    notes.push({
      kind: 'gate', tone: 'good',
      title: `Lily Gate petals parted (${next.gate.pollen}/${GATE_NEED})`,
      cause: 'You brushed the closed gate while passing. Brush it again to open it.',
    });
  } else if (wasOpen && !isOpen) {
    notes.push({
      kind: 'gate', tone: 'bad',
      title: 'The Lily Gate closed',
      cause: 'Two races passed without anyone flying through it.',
    });
  } else if (wasOpen && next.gate.idle > 0) {
    notes.push({
      kind: 'gate', tone: 'neutral',
      title: 'The Lily Gate is starting to close',
      cause: 'You skipped it this race. Skip it again and it shuts.',
    });
  }

  // Vines
  if (next.root.vines < prev.root.vines) {
    notes.push({
      kind: 'vines', tone: 'good',
      title: next.root.vines === 0 ? 'The Old Root Path is clear of vines' : `Root-path vines retreated to ${Math.round(next.root.vines * 100)}%`,
      cause: 'You flew the root path and trampled them back. It is faster now.',
    });
  } else if (next.root.vines > prev.root.vines) {
    notes.push({
      kind: 'vines', tone: 'bad',
      title: next.root.vines >= 1 ? 'Vines have overgrown the Old Root Path' : `Vines crept across the Old Root Path (${Math.round(next.root.vines * 100)}%)`,
      cause: `You have not used it for ${next.root.neglect} race${next.root.neglect === 1 ? '' : 's'}. It is still open, but slower.`,
    });
  }

  // Webs
  for (let w = 0; w < next.webs.length; w++) {
    const name = layout.webs[w]?.name ?? 'A web';
    if (prev.webs[w].repair === 0 && next.webs[w].repair > 0) {
      notes.push({
        kind: 'web', tone: 'good',
        title: `${name} is torn — clear for 2 races`,
        cause: 'You flew through it. The spider needs time to rebuild.',
      });
    } else if (prev.webs[w].repair > 0 && next.webs[w].repair === 0) {
      notes.push({
        kind: 'web', tone: 'bad',
        title: `${name} has been rebuilt`,
        cause: 'Two races passed since you tore it.',
      });
    }
  }
  return notes;
}
