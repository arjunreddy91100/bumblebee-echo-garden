import { CatmullRomCurve3, Vector3 } from 'three';
import { clamp, lerp } from '../core/math';
import { CHECKPOINTS, FLY, HALF_W } from '../core/config';

export interface PathPoint {
  x: number;
  y: number;
  z: number;
  /** Horizontal unit tangent. */
  tx: number;
  tz: number;
}
export const makePoint = (): PathPoint => ({ x: 0, y: 0, z: 0, tx: 0, tz: 1 });

export interface Nearest {
  /** Sample index. */
  i: number;
  /** Arc length along the path. */
  s: number;
  /** Signed lateral offset, positive to the right of travel. */
  u: number;
  /** Path height at the projection. */
  y: number;
  /** Distance from the path centreline (true distance when past an open end). */
  dist: number;
  tx: number;
  tz: number;
  beyond: boolean;
}
export const makeNearest = (): Nearest => ({ i: 0, s: 0, u: 0, y: 0, dist: 0, tx: 0, tz: 1, beyond: false });

/**
 * A spline resampled at uniform arc length. All queries are 2D (x/z); height is
 * looked up after projection. Sampling at ~1 unit makes nearest-point queries a
 * cheap index scan instead of a root-find.
 */
export class Path {
  readonly closed: boolean;
  readonly count: number;
  readonly length: number;
  readonly ds: number;
  readonly px: Float32Array;
  readonly py: Float32Array;
  readonly pz: Float32Array;
  readonly tx: Float32Array;
  readonly tz: Float32Array;
  readonly slope: Float32Array;
  /** Bounding circle, for cheap rejection. */
  readonly cx: number;
  readonly cz: number;
  readonly radius: number;

  constructor(points: Vector3[], closed: boolean, spacing = 1) {
    this.closed = closed;
    const curve = new CatmullRomCurve3(points, closed, 'centripetal');
    curve.arcLengthDivisions = points.length * 80;
    this.length = curve.getLength();
    this.count = Math.max(8, Math.round(this.length / spacing));
    this.ds = this.length / this.count;
    const pts = curve.getSpacedPoints(this.count);
    const n = this.count;
    this.px = new Float32Array(n + 1);
    this.py = new Float32Array(n + 1);
    this.pz = new Float32Array(n + 1);
    this.tx = new Float32Array(n + 1);
    this.tz = new Float32Array(n + 1);
    this.slope = new Float32Array(n + 1);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i <= n; i++) {
      const p = closed && i === n ? pts[0] : pts[i];
      this.px[i] = p.x;
      this.py[i] = p.y;
      this.pz[i] = p.z;
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minZ = Math.min(minZ, p.z);
      maxZ = Math.max(maxZ, p.z);
    }
    for (let i = 0; i <= n; i++) {
      let a = i - 1;
      let b = i + 1;
      if (closed) {
        a = (a + n) % n;
        b = b % n;
        if (i === n) { a = n - 1; b = 1; }
      } else {
        a = Math.max(0, a);
        b = Math.min(n, b);
      }
      const dx = this.px[b] - this.px[a];
      const dz = this.pz[b] - this.pz[a];
      const len = Math.hypot(dx, dz) || 1;
      this.tx[i] = dx / len;
      this.tz[i] = dz / len;
      this.slope[i] = (this.py[b] - this.py[a]) / len;
    }
    this.cx = (minX + maxX) / 2;
    this.cz = (minZ + maxZ) / 2;
    this.radius = Math.hypot(maxX - minX, maxZ - minZ) / 2;
  }

  wrap(s: number): number {
    const L = this.length;
    s %= L;
    return s < 0 ? s + L : s;
  }

  /** Position and tangent at arc length s. */
  at(s: number, out: PathPoint): PathPoint {
    const f = (this.closed ? this.wrap(s) : clamp(s, 0, this.length)) / this.ds;
    let i = Math.floor(f);
    if (i >= this.count) i = this.count - 1;
    const t = f - i;
    const j = i + 1;
    out.x = lerp(this.px[i], this.px[j], t);
    out.y = lerp(this.py[i], this.py[j], t);
    out.z = lerp(this.pz[i], this.pz[j], t);
    const tx = lerp(this.tx[i], this.tx[j], t);
    const tz = lerp(this.tz[i], this.tz[j], t);
    const len = Math.hypot(tx, tz) || 1;
    out.tx = tx / len;
    out.tz = tz / len;
    return out;
  }

  /** World position of a point described in track space (s along, u right, v up). */
  toWorld(s: number, u: number, v: number, out: { x: number; y: number; z: number }): void {
    const p = this.at(s, SCRATCH);
    out.x = p.x - p.tz * u;
    out.y = p.y + v;
    out.z = p.z + p.tx * u;
  }

  /**
   * Closest point on the path. `hint` is a previous sample index for a fast
   * local search; pass -1 (or a stale hint) for a global search.
   */
  nearest(x: number, z: number, hint: number, out: Nearest, window = 24): Nearest {
    const n = this.count;
    const { px, pz } = this;
    let best = -1;
    let bd = Infinity;
    if (hint >= 0) {
      let bestK = 0;
      for (let k = -window; k <= window; k++) {
        let i = hint + k;
        if (this.closed) i = ((i % n) + n) % n;
        else if (i < 0 || i > n) continue;
        const dx = x - px[i];
        const dz = z - pz[i];
        const d = dx * dx + dz * dz;
        if (d < bd) { bd = d; best = i; bestK = k; }
      }
      // Minimum on the window edge means the true nearest lies outside it.
      if (Math.abs(bestK) >= window - 1 || bd > 1600) best = -1;
    }
    if (best < 0) {
      bd = Infinity;
      const stride = 5;
      const last = this.closed ? n - 1 : n;
      for (let i = 0; i <= last; i += stride) {
        const dx = x - px[i];
        const dz = z - pz[i];
        const d = dx * dx + dz * dz;
        if (d < bd) { bd = d; best = i; }
      }
      const c = best;
      for (let k = -stride; k <= stride; k++) {
        let i = c + k;
        if (this.closed) i = ((i % n) + n) % n;
        else if (i < 0 || i > n) continue;
        const dx = x - px[i];
        const dz = z - pz[i];
        const d = dx * dx + dz * dz;
        if (d < bd) { bd = d; best = i; }
      }
    }
    const dx = x - px[best];
    const dz = z - pz[best];
    const tx = this.tx[best];
    const tz = this.tz[best];
    const along = dx * tx + dz * tz;
    let s = best * this.ds + along;
    out.beyond = false;
    if (this.closed) s = this.wrap(s);
    else if (s < 0) { s = 0; out.beyond = true; }
    else if (s > this.length) { s = this.length; out.beyond = true; }
    out.i = best;
    out.s = s;
    out.u = dx * -tz + dz * tx;
    out.dist = out.beyond ? Math.hypot(dx, dz) : Math.abs(out.u);
    out.y = this.py[best] + this.slope[best] * clamp(along, -this.ds, this.ds);
    out.tx = tx;
    out.tz = tz;
    return out;
  }
}

const SCRATCH = makePoint();

/** Main loop control points: x, z, ground height. Clockwise seen from above. */
export const CONTROL: ReadonlyArray<readonly [number, number, number]> = [
  [0, 0, 0],          // 0  start / finish, heading +x
  [80, 0, 0],         // 1  Sunflower Mile
  [160, -10, 2],      // 2
  [220, -50, 6],      // 3  the climb
  [235, -120, 12],    // 4
  [200, -185, 16],    // 5  Hilltop
  [130, -210, 12],    // 6  the dive
  [60, -190, 6],      // 7  root path forks off (straight on)
  [25, -125, 2],      // 8  the Bulge
  [-35, -90, 0],      // 9
  [-100, -125, -2],   // 10
  [-150, -175, -3],   // 11 root path rejoins
  [-220, -180, -3],   // 12 pond horseshoe begins
  [-265, -125, 0],    // 13
  [-250, -55, 4],     // 14
  [-190, -20, 6],     // 15 lily shortcut rejoins
  [-120, 10, 3],      // 16 homestretch
  [-60, 5, 1],        // 17
];

export const POND = { x: -212, z: -110, r: 28, level: -4.6 };

export interface Branch {
  id: number;
  key: 'root' | 'lily';
  name: string;
  path: Path;
  /** Mapped range on the main lap covered by this branch. */
  s0: number;
  s1: number;
  halfWidth: number;
}

/** The racing world's skeleton: one closed main loop plus optional branches. */
export class Track {
  readonly main: Path;
  readonly length: number;
  readonly branches: Branch[] = [];
  /** Arc length of each control point. */
  readonly controlS: number[] = [];
  /** Checkpoint positions (arc length), excluding the finish line at 0. */
  readonly checkpoints: number[] = [];
  readonly halfWidth = HALF_W;

  constructor() {
    this.main = new Path(CONTROL.map(([x, z, g]) => new Vector3(x, g + FLY, z)), true, 1);
    this.length = this.main.length;
    const n = makeNearest();
    for (const [x, z] of CONTROL) this.controlS.push(this.main.nearest(x, z, -1, n).s);
    this.controlS[0] = 0;
    for (let k = 1; k < CHECKPOINTS; k++) this.checkpoints.push((k * this.length) / CHECKPOINTS);
    const c = this.controlS;
    this.branches.push(
      this.makeBranch(0, 'root', 'Old Root Path', c[7] - 16, c[11] + 12,
        [[10, -200, 4.5], [-50, -198, 2], [-105, -186, -1]], 5.5),
    );
    this.branches.push(
      this.makeBranch(1, 'lily', 'Lily Gate', c[12] - 45, c[15] + 25,
        [[-205, -160, -2.6], [-214, -115, -3.5], [-205, -70, 2]], 6),
    );
  }

  private makeBranch(
    id: number, key: Branch['key'], name: string, sIn: number, sOut: number,
    mids: [number, number, number][], halfWidth: number,
  ): Branch {
    const lead = 14;
    const p = makePoint();
    const pts: Vector3[] = [];
    for (const s of [sIn - lead, sIn]) {
      this.main.at(s, p);
      pts.push(new Vector3(p.x, p.y, p.z));
    }
    for (const [x, z, g] of mids) pts.push(new Vector3(x, g + FLY, z));
    for (const s of [sOut, sOut + lead]) {
      this.main.at(s, p);
      pts.push(new Vector3(p.x, p.y, p.z));
    }
    return { id, key, name, path: new Path(pts, false, 1), s0: sIn - lead, s1: sOut + lead, halfWidth };
  }

  wrap(s: number): number {
    return this.main.wrap(s);
  }

  /** Signed shortest distance from s `from` to s `to` along the lap. */
  delta(to: number, from: number): number {
    const L = this.length;
    let d = (to - from) % L;
    if (d > L / 2) d -= L;
    else if (d < -L / 2) d += L;
    return d;
  }

  /** Convert a position along a branch into equivalent progress on the main lap. */
  mapBranch(br: Branch, b: number): number {
    return this.wrap(br.s0 + (b / br.path.length) * (br.s1 - br.s0));
  }
}
