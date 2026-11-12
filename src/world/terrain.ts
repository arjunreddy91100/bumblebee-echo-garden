import { FLY, LILY } from '../core/config';
import { fbm, lerp, smoothstep } from '../core/math';
import { CONTROL, POND, Track, makeNearest } from './track';

/** World rectangle covered by the terrain mesh and its painted texture. */
export const WORLD = { minX: -440, maxX: 410, minZ: -400, maxZ: 190 };

/**
 * Analytic height field. The ground is flattened under every flight corridor
 * (so the path reads clearly and the bee never clips), rolls gently elsewhere,
 * and dips into a pond inside the western horseshoe.
 */
export class Terrain {
  private readonly n = makeNearest();
  private readonly nb = makeNearest();

  constructor(readonly track: Track) {}

  heightAt(x: number, z: number): number {
    let ws = 0;
    let hs = 0;
    for (const [cx, cz, g] of CONTROL) {
      const dx = x - cx;
      const dz = z - cz;
      const w = 1 / Math.pow(dx * dx + dz * dz + 1600, 1.5);
      ws += w;
      hs += w * g;
    }
    const macro = hs / ws;
    const m = this.track.main.nearest(x, z, -1, this.n);
    const dMain = m.dist;
    const far = smoothstep(14, 60, dMain);
    const noise = fbm(x * 0.011 + 3.7, z * 0.011 - 1.3, 4) * 2 - 1;
    let h = macro + noise * (1.5 + 7 * far) + smoothstep(60, 230, dMain) * 12;

    for (const br of this.track.branches) {
      const dx = x - br.path.cx;
      const dz = z - br.path.cz;
      const reach = br.path.radius + 30;
      if (dx * dx + dz * dz > reach * reach) continue;
      const q = br.path.nearest(x, z, -1, this.nb);
      const g = q.y - FLY;
      if (br.id === LILY) h = lerp(Math.min(h, g - 0.6), h, smoothstep(7, 20, q.dist));
      else h = lerp(g, h, smoothstep(6.5, 22, q.dist));
    }
    h = lerp(m.y - FLY, h, smoothstep(11.5, 34, dMain));

    const dp = Math.hypot(x - POND.x, z - POND.z);
    h -= 10 * smoothstep(POND.r + 6, POND.r * 0.3, dp);
    return h;
  }
}
