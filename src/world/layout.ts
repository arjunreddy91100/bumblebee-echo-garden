import { LILY, ROOT } from '../core/config';
import { Track, makeNearest, makePoint } from './track';

export interface NectarNode {
  id: number;
  /** Progress on the main lap (mapped, for branch nodes). */
  s: number;
  u: number;
  v: number;
  x: number;
  y: number;
  z: number;
  /** Nodes come in rival pairs: harvesting one line lets the other ripen. */
  pair: number;
  line: 'A' | 'B' | 'S';
  /** -1 on the main lap, else branch index. */
  branch: number;
}

export interface Web {
  id: number;
  name: string;
  s: number;
  u0: number;
  u1: number;
  v0: number;
  v1: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
}

export interface WindTunnel {
  id: number;
  name: string;
  s0: number;
  s1: number;
  u: number;
  v: number;
  r: number;
}

export interface GateDef {
  /** Arc position on the lily branch. */
  b: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  radius: number;
  /** Fly within this (2D) distance to pollinate the closed gate. */
  brushR: number;
  /** Where the gate sits relative to the main lap. */
  sMain: number;
  side: number;
}

export interface Layout {
  nectar: NectarNode[];
  webs: Web[];
  winds: WindTunnel[];
  gate: GateDef;
}

/** Static, hand-authored placement of everything the bee can interact with. */
export function buildLayout(track: Track): Layout {
  const c = track.controlS;
  const main = track.main;
  const pos = { x: 0, y: 0, z: 0 };
  const nectar: NectarNode[] = [];

  // [control point, offset, A:(u,v), B:(u,v)]
  const pairs: [number, number, number, number, number, number][] = [
    [0, 45, -5, -1, 5, 2],
    [1, 35, -6, 3, 6, -2],
    [2, 52, -5, -2, 4.5, 4],
    [3, 42, -6, -2, 4, 2],
    [4, 40, -5, 0, 5, 3],
    [5, 35, -4, 4, 5, -2],
    [6, 22, -6, 0, 6, 0],
    [7, 50, -5, 1, 4, 3],
    [8, 38, -6, -2, 0, 3],
    [9, 45, -5, -1, 5, 2],
    [10, 40, -5, 2, 5, -2],
    [11, 30, -6, 3, 6, 0],
    [12, 45, -6, -1, 5, 3],
    [13, 40, -6, 2, 4, -2],
    [14, 40, -5, 0, 5, 3],
    [15, 42, -4, 3, 5, -1],
    [16, 46, -7, -2, 0, 5],
    [17, 30, -5, 1, 5, 1],
  ];
  pairs.forEach(([cp, off, ua, va, ub, vb], pair) => {
    const s = track.wrap(c[cp] + off);
    main.toWorld(s, ua, va, pos);
    nectar.push({ id: nectar.length, s, u: ua, v: va, x: pos.x, y: pos.y, z: pos.z, pair, line: 'A', branch: -1 });
    main.toWorld(s, ub, vb, pos);
    nectar.push({ id: nectar.length, s, u: ub, v: vb, x: pos.x, y: pos.y, z: pos.z, pair, line: 'B', branch: -1 });
  });

  // Singles inside the branches (fractions of branch length).
  const singles: [number, number, number, number][] = [
    [ROOT, 0.34, 0, -0.5],
    [ROOT, 0.66, 0, 0.5],
    [LILY, 0.42, 0, -1],
    [LILY, 0.66, 0, 1],
  ];
  singles.forEach(([bi, f, u, v], k) => {
    const br = track.branches[bi];
    const b = br.path.length * f;
    br.path.toWorld(b, u, v, pos);
    nectar.push({
      id: nectar.length, s: track.mapBranch(br, b), u, v, x: pos.x, y: pos.y, z: pos.z,
      pair: pairs.length + k, line: 'S', branch: bi,
    });
  });

  const webDefs: [string, number, number, number, number, number, number][] = [
    ['Thistle Web', 2, 20, 1, 9.6, -0.5, 7.5],
    ['Hilltop Web', 6, 52, -9.6, -1, -3.6, 4],
    ['Homestretch Web', 16, 12, -5, 5, -3.6, 1.6],
  ];
  const p = makePoint();
  const webs: Web[] = webDefs.map(([name, cp, off, u0, u1, v0, v1], id) => {
    const s = track.wrap(c[cp] + off);
    main.at(s, p);
    main.toWorld(s, (u0 + u1) / 2, (v0 + v1) / 2, pos);
    return { id, name, s, u0, u1, v0, v1, x: pos.x, y: pos.y, z: pos.z, yaw: Math.atan2(p.tx, p.tz) };
  });

  const winds: WindTunnel[] = [
    { id: 0, name: 'Hill Updraft', s0: c[3] + 10, s1: c[4] + 15, u: 4, v: 2, r: 4.2 },
    { id: 1, name: 'Bulge Jetstream', s0: c[8] + 10, s1: c[9] + 30, u: 0, v: 3, r: 4.2 },
  ];

  // The Lily Gate stands where the branch has cleanly separated from the main lap.
  const lily = track.branches[LILY];
  const n = makeNearest();
  let gb = 20;
  for (; gb < lily.path.length * 0.5; gb += 1) {
    lily.path.at(gb, p);
    if (main.nearest(p.x, p.z, -1, n).dist >= 18.5) break;
  }
  lily.path.at(gb, p);
  main.nearest(p.x, p.z, -1, n);
  const gate: GateDef = {
    b: gb, x: p.x, y: p.y, z: p.z, yaw: Math.atan2(p.tx, p.tz),
    radius: 7.2, brushR: 13, sMain: n.s, side: n.u < 0 ? -1 : 1,
  };

  return { nectar, webs, winds, gate };
}
