/**
 * Procedural geometry. Every mesh in the game is generated here from code —
 * there are no external models or textures.
 */
import {
  BufferAttribute, BufferGeometry, CircleGeometry, Color, ConeGeometry, CylinderGeometry, Euler, IcosahedronGeometry,
  Matrix4, Quaternion, SphereGeometry, Vector3,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { hash2 } from '../core/math';

const C = new Color();
const C2 = new Color();
const M = new Matrix4();
const Q = new Quaternion();
const E = new Euler();
const V = new Vector3();
const S = new Vector3();

type ColorFn = (x: number, y: number, z: number, out: Color) => void;

export function paintFn(geo: BufferGeometry, fn: ColorFn): BufferGeometry {
  const pos = geo.attributes.position;
  const arr = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    fn(pos.getX(i), pos.getY(i), pos.getZ(i), C);
    arr[i * 3] = C.r;
    arr[i * 3 + 1] = C.g;
    arr[i * 3 + 2] = C.b;
  }
  geo.setAttribute('color', new BufferAttribute(arr, 3));
  geo.deleteAttribute('uv');
  return geo;
}

export function paint(geo: BufferGeometry, hex: number): BufferGeometry {
  const c = new Color(hex);
  return paintFn(geo, (_x, _y, _z, out) => { out.copy(c); });
}

/** Linear gradient between two colours along an axis. */
export function paintGrad(geo: BufferGeometry, a: number, b: number, axis: 0 | 1 | 2, lo: number, hi: number, pow = 1): BufferGeometry {
  const ca = new Color(a);
  const cb = new Color(b);
  return paintFn(geo, (x, y, z, out) => {
    const v = axis === 0 ? x : axis === 1 ? y : z;
    const t = Math.pow(Math.min(1, Math.max(0, (v - lo) / (hi - lo))), pow);
    out.copy(ca).lerp(cb, t);
  });
}

/** Bake a transform into a geometry. */
export function place(
  geo: BufferGeometry, px = 0, py = 0, pz = 0, rx = 0, ry = 0, rz = 0, s: number | [number, number, number] = 1,
): BufferGeometry {
  Q.setFromEuler(E.set(rx, ry, rz, 'YXZ'));
  if (typeof s === 'number') S.set(s, s, s);
  else S.set(s[0], s[1], s[2]);
  geo.applyMatrix4(M.compose(V.set(px, py, pz), Q, S));
  return geo;
}

export function merge(parts: BufferGeometry[]): BufferGeometry {
  // Polyhedron primitives are non-indexed; give them a trivial index so everything merges.
  for (const p of parts) {
    if (!p.index) p.setIndex(Array.from({ length: p.attributes.position.count }, (_, i) => i));
  }
  const g = mergeGeometries(parts, false);
  if (!g) throw new Error('geometry merge failed');
  for (const p of parts) p.dispose();
  g.computeBoundingSphere();
  return g;
}

export interface PetalOpts { curl?: number; cup?: number; tip?: number; segL?: number; segW?: number; base?: number }

/** A petal/leaf lying in the XZ plane, growing along +Z from the origin, face up (+Y). */
export function petalGeo(len: number, width: number, o: PetalOpts = {}): BufferGeometry {
  const segL = o.segL ?? 3;
  const segW = o.segW ?? 2;
  const tip = o.tip ?? 0.7;
  const base = o.base ?? 0.12;
  const pos: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= segL; i++) {
    const t = i / segL;
    const w = width * 0.5 * Math.max(Math.sin(Math.PI * Math.pow(t, tip)), base * (1 - t));
    for (let j = 0; j <= segW; j++) {
      const a = (j / segW) * 2 - 1;
      pos.push(a * w, (o.curl ?? 0) * t * t * len + (o.cup ?? 0) * a * a * w, t * len);
    }
  }
  for (let i = 0; i < segL; i++) {
    for (let j = 0; j < segW; j++) {
      const a = i * (segW + 1) + j;
      const b = a + 1;
      const c = a + segW + 1;
      const d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

export interface HeadOpts {
  petals: number; len: number; width: number; tilt: number;
  color: number; tipColor?: number; center?: number; centerR?: number; centerH?: number;
  root?: number; spin?: number; petal?: PetalOpts;
}

/** A ring of petals around an optional domed centre. Faces +Y. */
export function flowerHead(o: HeadOpts): BufferGeometry[] {
  const parts: BufferGeometry[] = [];
  const root = o.root ?? (o.centerR ?? 0) * 0.8;
  for (let k = 0; k < o.petals; k++) {
    const p = petalGeo(o.len, o.width, o.petal);
    paintGrad(p, o.color, o.tipColor ?? o.color, 2, 0, o.len);
    place(p, 0, 0, root, -o.tilt, 0, 0);
    place(p, 0, 0, 0, 0, (k / o.petals) * Math.PI * 2 + (o.spin ?? 0), 0);
    parts.push(p);
  }
  if (o.center !== undefined && o.centerR) {
    const c = new SphereGeometry(o.centerR, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2);
    place(c, 0, 0, 0, 0, 0, 0, [1, (o.centerH ?? o.centerR * 0.6) / o.centerR, 1]);
    parts.push(paint(c, o.center));
  }
  return parts;
}

function stem(h: number, r: number, hex = 0x4f8a2b): BufferGeometry {
  const g = new CylinderGeometry(r * 0.7, r, h, 5, 1, true);
  g.translate(0, h / 2, 0);
  return paintGrad(g, 0x2f6420, hex, 1, 0, h);
}

function leaves(count: number, len: number, width: number, y0: number, y1: number, hex = 0x5c9a32): BufferGeometry[] {
  const out: BufferGeometry[] = [];
  for (let i = 0; i < count; i++) {
    const l = petalGeo(len, width, { curl: -0.25, cup: 0.15, tip: 0.6, segL: 2, segW: 2 });
    paintGrad(l, 0x3d7a26, hex, 2, 0, len);
    place(l, 0, y0 + ((y1 - y0) * i) / Math.max(1, count - 1), 0, -0.7, i * 2.4 + 0.5, 0);
    out.push(l);
  }
  return out;
}

/** Head parts tilted to face slightly sideways and lifted onto a unit-height stem. */
function onStem(head: BufferGeometry[], tilt = 0.35, y = 1): BufferGeometry[] {
  for (const p of head) place(p, 0, y, 0, tilt, 0, 0);
  return head;
}

/** Eight species of border flower, each one unit tall. */
export function makeBloomKinds(): BufferGeometry[] {
  const kinds: BufferGeometry[] = [];
  // 0 daisy
  kinds.push(merge([
    stem(1, 0.014), ...leaves(2, 0.26, 0.09, 0.2, 0.5),
    ...onStem(flowerHead({ petals: 10, len: 0.17, width: 0.07, tilt: 0.12, color: 0xffffff, tipColor: 0xfff3e0, center: 0xffc21a, centerR: 0.055, petal: { segL: 2, segW: 1 } })),
  ]));
  // 1 tulip
  kinds.push(merge([
    stem(1, 0.016), ...leaves(2, 0.5, 0.11, 0.02, 0.08, 0x66a83a),
    ...onStem(flowerHead({ petals: 6, len: 0.24, width: 0.17, tilt: 1.22, color: 0xe8253f, tipColor: 0xff8a5c, root: 0.03, petal: { cup: 0.5, curl: -0.12, segL: 3, segW: 2, tip: 0.62 } }), 0.1, 0.98),
  ]));
  // 2 bluebell
  {
    const parts: BufferGeometry[] = [stem(1, 0.012), ...leaves(2, 0.4, 0.07, 0.02, 0.1)];
    for (let i = 0; i < 6; i++) {
      const bell = new ConeGeometry(0.05, 0.11, 6, 1, true);
      paintGrad(bell, 0x8a6cff, 0x4f7bff, 1, -0.055, 0.055);
      place(bell, Math.cos(i * 2.2) * 0.06, 0.62 + i * 0.066, Math.sin(i * 2.2) * 0.06, 0.5, i * 2.2, 0);
      parts.push(bell);
    }
    kinds.push(merge(parts));
  }
  // 3 poppy
  kinds.push(merge([
    stem(1, 0.013), ...leaves(2, 0.24, 0.1, 0.15, 0.4),
    ...onStem(flowerHead({ petals: 5, len: 0.2, width: 0.24, tilt: 0.55, color: 0xff3b1f, tipColor: 0xff7a2a, center: 0x241a12, centerR: 0.04, root: 0.01, petal: { cup: 0.35, tip: 0.55 } })),
  ]));
  // 4 lavender spike
  {
    const parts: BufferGeometry[] = [stem(1, 0.011), ...leaves(2, 0.3, 0.05, 0.05, 0.2)];
    for (let i = 0; i < 8; i++) {
      const b = new IcosahedronGeometry(0.05 - i * 0.003, 0);
      paint(b, i % 2 ? 0xa56cf0 : 0x8a4fe0);
      place(b, Math.cos(i * 1.9) * 0.022, 0.58 + i * 0.055, Math.sin(i * 1.9) * 0.022);
      parts.push(b);
    }
    kinds.push(merge(parts));
  }
  // 5 cosmos
  kinds.push(merge([
    stem(1, 0.012), ...leaves(2, 0.22, 0.06, 0.3, 0.6),
    ...onStem(flowerHead({ petals: 8, len: 0.2, width: 0.11, tilt: 0.1, color: 0xff6fb5, tipColor: 0xffc3e2, center: 0xffd23a, centerR: 0.045, petal: { segL: 2, segW: 2, tip: 0.8 } })),
  ]));
  // 6 buttercup
  kinds.push(merge([
    stem(1, 0.016), ...leaves(3, 0.3, 0.14, 0.05, 0.4, 0x6fb03a),
    ...onStem(flowerHead({ petals: 5, len: 0.16, width: 0.17, tilt: 0.8, color: 0xffd500, tipColor: 0xfff06a, center: 0xe89a00, centerR: 0.04, root: 0.01, petal: { cup: 0.4, tip: 0.55 } }), 0.2),
  ]));
  // 7 allium
  {
    const pom = new IcosahedronGeometry(0.13, 1);
    paintFn(pom, (x, y, z, out) => { out.set(hash2(x * 91 + z * 13, y * 57) > 0.5 ? 0xb45cf5 : 0x8f3fdc); });
    place(pom, 0, 1, 0);
    kinds.push(merge([stem(1, 0.012), ...leaves(2, 0.3, 0.05, 0.02, 0.06), pom]));
  }
  return kinds;
}

/** Low wildflowers that sprout where drift pollen landed. Unit height. */
export function makeWildKinds(): BufferGeometry[] {
  const mk = (color: number, tipColor: number, center: number): BufferGeometry => merge([
    stem(1, 0.03, 0x6fb03a),
    ...onStem(flowerHead({ petals: 6, len: 0.42, width: 0.26, tilt: 0.25, color, tipColor, center, centerR: 0.12, petal: { segL: 2, segW: 1, tip: 0.75 } }), 0.2),
  ]);
  return [mk(0xff8fd0, 0xffffff, 0xffd23a), mk(0xb890ff, 0xe9dcff, 0xffe066), mk(0x7fe0ff, 0xffffff, 0xffb347)];
}

/** Unit-radius sunflower head, face along +Z. */
export function sunflowerHeadGeo(): BufferGeometry {
  const parts: BufferGeometry[] = [];
  const disc = new SphereGeometry(0.5, 12, 3, 0, Math.PI * 2, 0, Math.PI / 2);
  place(disc, 0, 0, 0, 0, 0, 0, [1, 0.32, 1]);
  const c0 = new Color(0x7a8a1e);
  const c1 = new Color(0x3a1f08);
  const c2 = new Color(0x8a5412);
  paintFn(disc, (x, _y, z, out) => {
    const r = Math.hypot(x, z) / 0.5;
    if (r < 0.45) out.copy(c0).lerp(c1, r / 0.45);
    else out.copy(c1).lerp(c2, (r - 0.45) / 0.55);
  });
  parts.push(disc);
  parts.push(...flowerHead({ petals: 16, len: 0.6, width: 0.29, tilt: 0.1, color: 0xf08a00, tipColor: 0xffd21f, root: 0.42, petal: { segL: 2, segW: 2, cup: 0.2, curl: -0.08 } }));
  parts.push(...flowerHead({ petals: 16, len: 0.5, width: 0.27, tilt: 0.32, color: 0xf59a00, tipColor: 0xffe14a, root: 0.4, spin: Math.PI / 16, petal: { segL: 2, segW: 1, cup: 0.2 } }));
  const back = new ConeGeometry(0.6, 0.36, 8, 1, true);
  place(back, 0, -0.2, 0, Math.PI, 0, 0);
  parts.push(paintGrad(back, 0x3f6e1e, 0x5d8f2a, 1, -0.4, 0));
  const g = merge(parts);
  g.rotateX(Math.PI / 2);
  g.computeBoundingSphere();
  return g;
}

/** Gently bowed stalk from y=0 to y=1. */
export function sunflowerStemGeo(): BufferGeometry {
  const g = new CylinderGeometry(0.0105, 0.017, 1, 7, 6, true);
  g.translate(0, 0.5, 0);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    pos.setX(i, pos.getX(i) + Math.sin(Math.PI * y) * 0.018);
  }
  g.computeVertexNormals();
  return paintGrad(g, 0x35601a, 0x6a9a30, 1, 0, 1);
}

/** Broad leaf growing along +Z, unit length. */
export function leafGeo(): BufferGeometry {
  const g = petalGeo(1, 0.72, { tip: 0.5, curl: -0.32, cup: 0.14, segL: 4, segW: 2 });
  return paintGrad(g, 0x3f7a22, 0x73ad38, 2, 0, 1);
}

export function grassTuftGeo(): BufferGeometry {
  const pos: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  C.set(0x2c6a1c);
  C2.set(0xa3d84e);
  const blades = [[0, 0.0, 0.34, 1], [2.1, 0.07, 0.5, 0.78], [4.2, 0.06, 0.42, 0.62]];
  for (const [ang, off, lean, h] of blades) {
    const dx = Math.cos(ang);
    const dz = Math.sin(ang);
    const base = pos.length / 3;
    const rows = [[0, 0.075], [0.5, 0.055], [1, 0.004]];
    for (const [t, w] of rows) {
      const cx = dx * (off + lean * t * t);
      const cz = dz * (off + lean * t * t);
      pos.push(cx - dz * w, t * h, cz + dx * w, cx + dz * w, t * h, cz - dx * w);
      for (let k = 0; k < 2; k++) col.push(C.r + (C2.r - C.r) * t, C.g + (C2.g - C.g) * t, C.b + (C2.b - C.b) * t);
    }
    for (let r = 0; r < 2; r++) {
      const a = base + r * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('color', new BufferAttribute(new Float32Array(col), 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  // Grass is lit as if every blade pointed up: no dark backsides.
  const nrm = g.attributes.normal;
  for (let i = 0; i < nrm.count; i++) nrm.setXYZ(i, nrm.getX(i) * 0.25, 1, nrm.getZ(i) * 0.25);
  g.normalizeNormals();
  return g;
}

export function mushroomGeo(): BufferGeometry {
  const st = new CylinderGeometry(0.11, 0.17, 0.6, 8, 1, true);
  st.translate(0, 0.3, 0);
  paintGrad(st, 0xd9cfb4, 0xfff6e0, 1, 0, 0.6);
  const cap = new SphereGeometry(0.5, 14, 6, 0, Math.PI * 2, 0, Math.PI / 2);
  place(cap, 0, 0.55, 0, 0, 0, 0, [1, 0.72, 1]);
  const red = new Color(0xe0432c);
  const rim = new Color(0xff8a4a);
  const white = new Color(0xfff8ea);
  paintFn(cap, (x, y, z, out) => {
    const a = Math.atan2(z, x);
    const ring = (y - 0.55) / 0.36;
    const spot = Math.sin(a * 5 + ring * 4) * Math.sin(ring * 9 + 1) > 0.55;
    if (spot) out.copy(white);
    else out.copy(rim).lerp(red, Math.min(1, ring * 1.6));
  });
  const gills = new CircleGeometry(0.49, 14);
  place(gills, 0, 0.551, 0, Math.PI / 2, 0, 0);
  paint(gills, 0xf0e2c4);
  return merge([st, cap, gills]);
}

export function pebbleGeo(): BufferGeometry {
  const g = new IcosahedronGeometry(1, 1);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const k = 0.82 + hash2(Math.round(pos.getX(i) * 50), Math.round(pos.getZ(i) * 50 + pos.getY(i) * 17)) * 0.3;
    pos.setXYZ(i, pos.getX(i) * k, pos.getY(i) * k * 0.55, pos.getZ(i) * k);
  }
  g.computeVertexNormals();
  return paintGrad(g, 0x7d7a70, 0xc4bfb0, 1, -0.5, 0.5);
}

export function lilyPadGeo(): BufferGeometry {
  const g = new CircleGeometry(1, 16, 0.3, Math.PI * 2 - 0.6);
  g.rotateX(-Math.PI / 2);
  const a = new Color(0x2f7d46);
  const b = new Color(0x69b85a);
  return paintFn(g, (x, _y, z, out) => { out.copy(a).lerp(b, Math.hypot(x, z)); });
}

export function lotusGeo(): BufferGeometry {
  const parts = [
    ...flowerHead({ petals: 9, len: 0.6, width: 0.3, tilt: 0.7, color: 0xffffff, tipColor: 0xff8fc8, center: 0xffd23a, centerR: 0.14, petal: { cup: 0.3 } }),
    ...flowerHead({ petals: 9, len: 0.7, width: 0.32, tilt: 0.3, color: 0xfff0f6, tipColor: 0xff6fb5, root: 0.1, spin: 0.35, petal: { cup: 0.3 } }),
  ];
  for (const p of parts) p.translate(0, 0.12, 0);
  return merge(parts);
}

/** One petal of the Lily Gate: unit length along +Z. */
export function gatePetalGeo(): BufferGeometry {
  const g = petalGeo(1, 1.02, { tip: 0.6, cup: 0.2, curl: 0.1, segL: 7, segW: 4, base: 0.35 });
  const a = new Color(0xffd95a);
  const b = new Color(0xffffff);
  const c = new Color(0xff8fc8);
  return paintFn(g, (_x, _y, z, out) => {
    if (z < 0.3) out.copy(a).lerp(b, z / 0.3);
    else out.copy(b).lerp(c, Math.pow((z - 0.3) / 0.7, 1.4));
  });
}

/** Nectar-plant petal (tinted per instance). */
export function nectarPetalGeo(): BufferGeometry {
  const g = petalGeo(1, 0.55, { tip: 0.6, cup: 0.3, curl: 0.28, segL: 4, segW: 2 });
  return paintGrad(g, 0xdddddd, 0xffffff, 2, 0, 1);
}
