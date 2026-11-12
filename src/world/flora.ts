/**
 * Deterministic placement of every plant in the garden. Pure data: the
 * renderer turns it into instanced meshes, and the garden engine uses the
 * `bin` of each plant to decide how it reacts to the player's history.
 */
import { FLY, N_BINS, SECTORS } from '../core/config';
import { mulberry32 } from '../core/math';
import { Terrain, WORLD } from './terrain';
import { POND, Track, makeNearest, makePoint } from './track';

export const BLOOM_KINDS = 8;
export const WILD_KINDS = 3;

export interface Sunflower {
  x: number; y: number; z: number;
  h: number; head: number; yaw: number;
  bin: number; dist: number; sector: number;
  lean: number; leanYaw: number;
}
export interface Bloom {
  x: number; y: number; z: number;
  h: number; kind: number; yaw: number;
  bin: number; dist: number; sector: number;
}
export interface Wild {
  x: number; y: number; z: number;
  h: number; kind: number; yaw: number;
  bin: number; u: number; thresh: number; sector: number;
}
export interface Tuft { x: number; y: number; z: number; h: number; yaw: number; sector: number; tint: number }
export interface Prop { x: number; y: number; z: number; s: number; yaw: number; kind: number }

export interface Flora {
  sunflowers: Sunflower[];
  blooms: Bloom[];
  wilds: Wild[];
  tufts: Tuft[];
  mushrooms: Prop[];
  pebbles: Prop[];
  pads: Prop[];
}

export function scatterFlora(track: Track, terrain: Terrain, density = 1, seed = 20261111): Flora {
  const rng = mulberry32(seed);
  const main = track.main;
  const L = track.length;
  const n = makeNearest();
  const nb = makeNearest();
  const p = makePoint();

  /** Is (x,z) outside every corridor by the given margins? Leaves main-lap info in `n`. */
  const clear = (x: number, z: number, mMain: number, mBranch: number): boolean => {
    main.nearest(x, z, -1, n);
    if (n.dist < mMain) return false;
    for (const br of track.branches) {
      const dx = x - br.path.cx;
      const dz = z - br.path.cz;
      const reach = br.path.radius + 40;
      if (dx * dx + dz * dz > reach * reach) continue;
      if (br.path.nearest(x, z, -1, nb).dist < br.halfWidth + mBranch) return false;
    }
    return true;
  };
  const binOf = (s: number): number => Math.min(N_BINS - 1, Math.floor((s / L) * N_BINS));
  const sectorOf = (s: number): number => Math.min(SECTORS - 1, Math.floor((s / L) * SECTORS));
  const wet = (y: number): boolean => y < POND.level + 0.5;

  // ---- giant sunflowers lining the route
  const sunflowers: Sunflower[] = [];
  const spaced = (x: number, z: number, min: number): boolean => {
    for (const f of sunflowers) if ((f.x - x) ** 2 + (f.z - z) ** 2 < min * min) return false;
    return true;
  };
  const addSunflower = (x: number, z: number): void => {
    const y = terrain.heightAt(x, z);
    if (wet(y)) return;
    sunflowers.push({
      x, y: y - 0.4, z, h: 28 + rng() * 17, head: 5 + rng() * 2.6, yaw: rng() * Math.PI * 2,
      bin: binOf(n.s), dist: n.dist, sector: sectorOf(n.s), lean: 0.03 + rng() * 0.07, leanYaw: rng() * Math.PI * 2,
    });
  };
  for (let s = 6; s < L; s += 12.5) {
    for (const side of [-1, 1]) {
      if (rng() > 0.84) continue;
      const d = 14.5 + rng() * rng() * 22;
      main.at(s + (rng() - 0.5) * 6, p);
      const x = p.x - p.tz * side * d;
      const z = p.z + p.tx * side * d;
      if (!clear(x, z, 13.6, 5) || !spaced(x, z, 8.5)) continue;
      addSunflower(x, z);
    }
  }
  const nearCount = sunflowers.length;
  for (let i = 0; i < 700 && sunflowers.length < nearCount + Math.round(80 * density); i++) {
    const x = WORLD.minX + 40 + rng() * (WORLD.maxX - WORLD.minX - 80);
    const z = WORLD.minZ + 40 + rng() * (WORLD.maxZ - WORLD.minZ - 80);
    if (!clear(x, z, 40, 8) || n.dist > 210 || !spaced(x, z, 13)) continue;
    addSunflower(x, z);
  }

  // ---- border blooms: the flower walls of the corridor
  const blooms: Bloom[] = [];
  const heights = [7, 6.2, 8.5, 6.5, 9.5, 8, 5.2, 10.5];
  for (let s = 0; s < L; s += 0.5 / density) {
    const side = rng() < 0.5 ? -1 : 1;
    const d = 10.9 + Math.pow(rng(), 1.8) * 15;
    main.at(s, p);
    const x = p.x - p.tz * side * d;
    const z = p.z + p.tx * side * d;
    const r1 = rng();
    const r2 = rng();
    const r3 = rng();
    if (!clear(x, z, 10.7, 1.1)) continue;
    const y = terrain.heightAt(x, z);
    if (wet(y)) continue;
    // Species grow in drifts, with a few strays.
    const patch = Math.floor(s / 46) * 2 + (side > 0 ? 1 : 0);
    const kind = r1 < 0.68 ? (patch * 5 + 3) % BLOOM_KINDS : Math.floor(r1 * 977) % BLOOM_KINDS;
    blooms.push({
      x, y: y - 0.15, z, h: heights[kind] * (0.75 + r2 * 0.55), kind, yaw: r3 * Math.PI * 2,
      bin: binOf(n.s), dist: n.dist, sector: sectorOf(n.s),
    });
  }

  // ---- wildflower seeds inside the corridor: dormant until drift pollen wakes them
  const wilds: Wild[] = [];
  for (let s = 0; s < L; s += 0.72 / density) {
    const u = (rng() * 2 - 1) * 9.2;
    main.at(s, p);
    const x = p.x - p.tz * u;
    const z = p.z + p.tx * u;
    wilds.push({
      x, y: p.y - FLY - 0.05, z, h: 1.5 + rng() * 1.5, kind: Math.floor(rng() * WILD_KINDS), yaw: rng() * Math.PI * 2,
      bin: binOf(main.wrap(s)), u, thresh: 0.1 + rng() * 0.75, sector: sectorOf(main.wrap(s)),
    });
  }

  // ---- grass
  const tufts: Tuft[] = [];
  for (let s = 0; s < L; s += 0.33 / density) {
    for (const side of [-1, 1]) {
      const d = 10.5 + Math.pow(rng(), 1.6) * 36;
      main.at(s, p);
      const x = p.x - p.tz * side * d;
      const z = p.z + p.tx * side * d;
      const r1 = rng();
      const r2 = rng();
      if (!clear(x, z, 10.4, 0.7)) continue;
      const y = terrain.heightAt(x, z);
      if (wet(y)) continue;
      tufts.push({ x, y: y - 0.1, z, h: (2.6 + r1 * 3.4) * (n.dist < 16 ? 1.25 : 1), yaw: r2 * 6.283, sector: sectorOf(n.s), tint: rng() });
    }
  }
  for (let i = 0; i < 2600 * density; i++) {
    const x = WORLD.minX + 20 + rng() * (WORLD.maxX - WORLD.minX - 40);
    const z = WORLD.minZ + 20 + rng() * (WORLD.maxZ - WORLD.minZ - 40);
    const r1 = rng();
    if (!clear(x, z, 30, 1) || n.dist > 190) continue;
    const y = terrain.heightAt(x, z);
    if (wet(y)) continue;
    tufts.push({ x, y: y - 0.1, z, h: 3 + r1 * 5, yaw: rng() * 6.283, sector: sectorOf(n.s), tint: rng() });
  }

  // ---- props
  const mushrooms: Prop[] = [];
  for (let i = 0; i < 400 && mushrooms.length < 46; i++) {
    const s = rng() * L;
    const side = rng() < 0.5 ? -1 : 1;
    const d = 11.5 + rng() * 16;
    main.at(s, p);
    const x = p.x - p.tz * side * d;
    const z = p.z + p.tx * side * d;
    if (!clear(x, z, 11.4, 2.2)) continue;
    const y = terrain.heightAt(x, z);
    if (wet(y)) continue;
    mushrooms.push({ x, y: y - 0.2, z, s: 2.2 + rng() * 3.6, yaw: rng() * 6.283, kind: Math.floor(rng() * 2) });
  }
  const pebbles: Prop[] = [];
  for (let i = 0; i < 500 && pebbles.length < 90; i++) {
    const s = rng() * L;
    const side = rng() < 0.5 ? -1 : 1;
    const d = 10.8 + rng() * rng() * 24;
    main.at(s, p);
    const x = p.x - p.tz * side * d;
    const z = p.z + p.tx * side * d;
    if (!clear(x, z, 10.8, 1.6)) continue;
    const y = terrain.heightAt(x, z);
    pebbles.push({ x, y: y - 0.1, z, s: 0.7 + rng() * 2.2, yaw: rng() * 6.283, kind: 0 });
  }
  const pads: Prop[] = [];
  for (let i = 0; i < 200 && pads.length < 24; i++) {
    const a = rng() * 6.283;
    const r = 3 + rng() * (POND.r - 7);
    const x = POND.x + Math.cos(a) * r;
    const z = POND.z + Math.sin(a) * r;
    if (terrain.heightAt(x, z) > POND.level - 0.6) continue;
    let ok = true;
    for (const q of pads) if ((q.x - x) ** 2 + (q.z - z) ** 2 < 30) ok = false;
    if (!ok) continue;
    pads.push({ x, y: POND.level + 0.06, z, s: 1.6 + rng() * 2, yaw: rng() * 6.283, kind: rng() < 0.4 ? 1 : 0 });
  }

  return { sunflowers, blooms, wilds, tufts, mushrooms, pebbles, pads };
}
