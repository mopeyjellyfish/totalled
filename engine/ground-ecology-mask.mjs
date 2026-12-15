// Baked world ecology mask for ground micro-detail and ground scatter.
//
// One RGBA8 texture over the map's world bounds:
//   R = fallen leaf litter / organic humus   (dense under broadleaf canopy, fades on open ground)
//   G = mossy damp humus & clover pockets    (riverbanks, shaded damp hollows)
//   B = pine needles / dry woodland duff     (under slash pines, thin on sandy verges)
//   A = dry cracked clay crust / loose grit  (track surface, shoulders and embankments)
//
// The texel layout is identical to the grass bake in `grass-field-gpu.mjs` (u from Blender x,
// v from Blender y = -three.z, row 0 = minY, flipY = false), so one `worldBounds` uniform serves
// the grass height texture, this mask, and both TSL lookups.
//
// `rawBuffer` is a plain ArrayBuffer (small header + pixels) suitable for
// `assetCache.getComputedBuffer(key, ECOLOGY_MASK_VERSION, ...)`.

import { mulberry32 } from './tsl-common.mjs';

export const ECOLOGY_MASK_VERSION = 'eco-mask-v2';

const MASK_MAGIC = 0x314f4345; // 'ECO1' little-endian
const MASK_HEADER_BYTES = 32;

// ---------------------------------------------------------------------------------------------
// Shared world <-> texel mapping (mirrored in ground-detail-tsl.mjs and ground-scatter-gpu.mjs)
// ---------------------------------------------------------------------------------------------

/** Blender (bx, by) -> mask UV. three.js world is (x, z) = (bx, -by). */
export function blenderToEcologyUV(bx, by, worldBounds) {
  const { minX, maxX, minY, maxY } = worldBounds;
  return [(bx - minX) / (maxX - minX), (by - minY) / (maxY - minY)];
}

/** three.js world (x, z) -> mask UV. */
export function worldToEcologyUV(wx, wz, worldBounds) {
  return blenderToEcologyUV(wx, -wz, worldBounds);
}

/** Texel (i, j) centre -> Blender (bx, by). */
export function ecologyTexelToBlender(i, j, size, worldBounds) {
  const b = worldBounds;
  return [
    b.minX + ((i + 0.5) / size) * (b.maxX - b.minX),
    b.minY + ((j + 0.5) / size) * (b.maxY - b.minY),
  ];
}

/** Read the RGBA bytes of the texel containing Blender (bx, by). Handy for tests and CPU queries. */
export function sampleEcologyBuffer(rawBuffer, bx, by) {
  const hdr = readEcologyMaskHeader(rawBuffer);
  if (!hdr) throw new Error('sampleEcologyBuffer: invalid ecology mask buffer');
  const [u, v] = blenderToEcologyUV(bx, by, hdr.worldBounds);
  const i = Math.min(hdr.size - 1, Math.max(0, Math.floor(u * hdr.size)));
  const j = Math.min(hdr.size - 1, Math.max(0, Math.floor(v * hdr.size)));
  const px = new Uint8Array(rawBuffer, MASK_HEADER_BYTES + (j * hdr.size + i) * 4, 4);
  return [px[0], px[1], px[2], px[3]];
}

// ---------------------------------------------------------------------------------------------
// Buffer format
// ---------------------------------------------------------------------------------------------

function maskByteLength(size) {
  return MASK_HEADER_BYTES + size * size * 4;
}

function boundsMatch(a, b) {
  const tol = 1e-3;
  return Math.abs(a.minX - b.minX) < tol && Math.abs(a.maxX - b.maxX) < tol
    && Math.abs(a.minY - b.minY) < tol && Math.abs(a.maxY - b.maxY) < tol;
}

/** Parse + validate a cached ecology mask buffer. Returns null when it isn't one. */
export function readEcologyMaskHeader(buf) {
  if (!(buf instanceof ArrayBuffer) || buf.byteLength < MASK_HEADER_BYTES) return null;
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== MASK_MAGIC) return null;
  const size = dv.getUint32(4, true);
  if (!(size > 0) || buf.byteLength !== maskByteLength(size)) return null;
  return {
    size,
    worldBounds: {
      minX: dv.getFloat32(8, true),
      maxX: dv.getFloat32(12, true),
      minY: dv.getFloat32(16, true),
      maxY: dv.getFloat32(20, true),
    },
  };
}

const clamp01 = v => (v < 0 ? 0 : v > 1 ? 1 : v);

function normalizeEcologySample(m) {
  if (m == null) return [0, 0, 0, 0];
  if (Array.isArray(m) || ArrayBuffer.isView(m)) return [m[0] ?? 0, m[1] ?? 0, m[2] ?? 0, m[3] ?? 0];
  return [m.litter ?? m.r ?? 0, m.moss ?? m.g ?? 0, m.needles ?? m.b ?? 0, m.crust ?? m.a ?? 0];
}

function computeRawMask(size, worldBounds, sampleEcologyFn) {
  const buf = new ArrayBuffer(maskByteLength(size));
  const dv = new DataView(buf);
  dv.setUint32(0, MASK_MAGIC, true);
  dv.setUint32(4, size, true);
  dv.setFloat32(8, worldBounds.minX, true);
  dv.setFloat32(12, worldBounds.maxX, true);
  dv.setFloat32(16, worldBounds.minY, true);
  dv.setFloat32(20, worldBounds.maxY, true);
  const px = new Uint8Array(buf, MASK_HEADER_BYTES, size * size * 4);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const [bx, by] = ecologyTexelToBlender(i, j, size, worldBounds);
      const m = normalizeEcologySample(sampleEcologyFn(bx, by));
      const k = (j * size + i) * 4;
      for (let c = 0; c < 4; c++) px[k + c] = Math.round(clamp01(Number(m[c]) || 0) * 255);
    }
  }
  return buf;
}

/**
 * Bake (or restore from cache) the RGBA8 ecology mask.
 *
 * Memory: size^2 * 4 bytes (512 -> 1 MiB of pixels, plus a 32 byte header).
 * `precomputedBuf` is used only if its header matches `size` and `worldBounds`; otherwise the mask is
 * rebaked from `sampleEcologyFn`, or an error is thrown when there's nothing to rebake from.
 *
 * `sampleEcologyFn(bx, by)` may return `[litter, moss, needles, crust]` or
 * `{ litter, moss, needles, crust }`, each in [0, 1].
 *
 * @returns {{ maskTex, rawBuffer: ArrayBuffer, size: number, fromCache: boolean }}
 */
export function bakeGroundEcologyMask(T, {
  size = 512,
  worldBounds,
  sampleEcologyFn = null,
  precomputedBuf = null,
} = {}) {
  if (!worldBounds || !(worldBounds.maxX > worldBounds.minX) || !(worldBounds.maxY > worldBounds.minY)) {
    throw new Error('bakeGroundEcologyMask: worldBounds {minX,maxX,minY,maxY} with max > min is required');
  }
  if (!Number.isInteger(size) || size < 1) throw new Error('bakeGroundEcologyMask: size must be a positive integer');

  let rawBuffer = null;
  let fromCache = false;
  if (precomputedBuf) {
    const hdr = readEcologyMaskHeader(precomputedBuf);
    if (hdr && hdr.size === size && boundsMatch(hdr.worldBounds, worldBounds)) {
      rawBuffer = precomputedBuf;
      fromCache = true;
    }
  }
  if (!rawBuffer) {
    if (typeof sampleEcologyFn !== 'function') {
      throw new Error(precomputedBuf
        ? 'bakeGroundEcologyMask: precomputedBuf does not match size/worldBounds and no sampleEcologyFn was given to rebake'
        : 'bakeGroundEcologyMask: sampleEcologyFn or a matching precomputedBuf is required');
    }
    rawBuffer = computeRawMask(size, worldBounds, sampleEcologyFn);
  }

  const data = new Uint8Array(rawBuffer, MASK_HEADER_BYTES, size * size * 4);
  const maskTex = new T.DataTexture(data, size, size, T.RGBAFormat, T.UnsignedByteType);
  maskTex.name = 'GROUND_ECOLOGY_MASK_RGBA8';
  maskTex.magFilter = T.LinearFilter;
  maskTex.minFilter = T.LinearFilter;
  maskTex.wrapS = T.ClampToEdgeWrapping;
  maskTex.wrapT = T.ClampToEdgeWrapping;
  maskTex.generateMipmaps = false;
  maskTex.flipY = false;
  if (T.NoColorSpace !== undefined) maskTex.colorSpace = T.NoColorSpace;
  maskTex.userData = { ...(maskTex.userData || {}), worldBounds: { ...worldBounds } };
  maskTex.needsUpdate = true;

  return { maskTex, rawBuffer, size, fromCache };
}

// ---------------------------------------------------------------------------------------------
// Default procedural ecology sampler
// ---------------------------------------------------------------------------------------------

// Integer lattice hash -> [0, 1). Deterministic across runs and platforms.
function latticeHash(ix, iy, seed) {
  let h = Math.imul(ix | 0, 0x27d4eb2d) ^ Math.imul(iy | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function valueNoise(x, y, seed) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = latticeHash(ix, iy, seed);
  const b = latticeHash(ix + 1, iy, seed);
  const c = latticeHash(ix, iy + 1, seed);
  const d = latticeHash(ix + 1, iy + 1, seed);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

/** 3-octave value-noise fBm in [0, 1], `freq` in cycles per metre. */
function fbm(x, y, freq, seed) {
  return valueNoise(x * freq, y * freq, seed) * 0.55
    + valueNoise(x * freq * 2.07 + 13.1, y * freq * 2.07 + 7.7, seed + 1) * 0.30
    + valueNoise(x * freq * 4.31 + 3.9, y * freq * 4.31 + 29.3, seed + 2) * 0.15;
}

function smoothstep(e0, e1, x) {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

/** Metres outside the track edge (negative = on the racing surface). Infinity when there's no track. */
function trackMarginFrom(res) {
  if (res == null) return Infinity;
  if (typeof res === 'number') return Number.isFinite(res) ? res : Infinity;
  if (Number.isFinite(res.margin)) return res.margin;
  if (Number.isFinite(res.absLatM) && Number.isFinite(res.halfW)) return res.absLatM - res.halfW;
  if (Number.isFinite(res.dist)) return res.dist;
  return Infinity;
}

const DEFAULT_PINE_SPECIES = 2; // Gatorback: 0 bald cypress, 1 live oak, 2 slash pine, 3 sabal palm

/**
 * Deterministic ecology sampler for `bakeGroundEcologyMask`.
 *
 * @param {object} o
 * @param {(bx:number, by:number) => (number|{absLatM:number, halfW:number}|{margin:number})} [o.closestTrackFn]
 *   Either the signed distance from the track edge (negative on track) or a `gbClosestTrack`-shaped result.
 * @param {(bx:number, by:number) => number} [o.riverDistFn]  signed distance to water (negative = in water)
 * @param {Array<{x:number, y:number, scale?:number, species?:number, isPine?:boolean, canopyR?:number}>} [o.treeList]
 *   Tree trunks in Blender XY. A tree is a pine when `t.isPine` is true, or, when `isPine` is absent,
 *   when `isPineFn(t)` says so (default: `t.species === 2`, Gatorback slash pine).
 * @param {(t:object) => boolean} [o.isPineFn]
 * @param {number} [o.seed=7]
 * @returns {(bx:number, by:number) => { litter:number, moss:number, needles:number, crust:number }}
 */
export function createDefaultEcologySampler({
  closestTrackFn = null,
  riverDistFn = null,
  treeList = [],
  isPineFn = t => t.species === DEFAULT_PINE_SPECIES,
  seed = 7,
} = {}) {
  const CELL = 10;
  const grid = new Map();
  let maxReach = 0;
  const trees = [];
  for (const t of treeList ?? []) {
    if (!Number.isFinite(t?.x) || !Number.isFinite(t?.y)) continue;
    const pine = t.isPine ?? !!isPineFn(t);
    const scale = Number.isFinite(t.scale) ? t.scale : 1;
    // Drip-line radius: slash pines have narrow crowns, oaks/cypress spread wide
    const canopyR = Number.isFinite(t.canopyR) ? t.canopyR : (pine ? 3.8 : 5.2) * Math.max(0.35, scale);
    const reach = canopyR * 2.2;
    maxReach = Math.max(maxReach, reach);
    const entry = { x: t.x, y: t.y, pine, canopyR, reach, inv2: 1 / (canopyR * canopyR) };
    trees.push(entry);
    const key = `${Math.floor(t.x / CELL)},${Math.floor(t.y / CELL)}`;
    let list = grid.get(key);
    if (!list) grid.set(key, (list = []));
    list.push(entry);
  }
  const cellReach = Math.max(1, Math.ceil(maxReach / CELL));
  // Small per-sampler phase so two maps with the same layout don't share identical noise
  const rand = mulberry32(seed);
  const ox = rand() * 1000;
  const oy = rand() * 1000;

  return (bx, by) => {
    // --- canopy influence from nearby trunks ---
    let broad = 0;
    let pine = 0;
    if (trees.length) {
      const cx = Math.floor(bx / CELL);
      const cy = Math.floor(by / CELL);
      for (let dy = -cellReach; dy <= cellReach; dy++) {
        for (let dx = -cellReach; dx <= cellReach; dx++) {
          const list = grid.get(`${cx + dx},${cy + dy}`);
          if (!list) continue;
          for (const t of list) {
            const ex = bx - t.x;
            const ey = by - t.y;
            const d2 = ex * ex + ey * ey;
            if (d2 > t.reach * t.reach) continue;
            const f = Math.exp(-d2 * t.inv2 * 1.1);
            if (t.pine) pine += f;
            else broad += f;
          }
        }
      }
    }
    const shade = 1 - Math.exp(-(broad + pine) * 1.3);

    const margin = closestTrackFn ? trackMarginFrom(closestTrackFn(bx, by)) : Infinity;
    const rd = riverDistFn ? Number(riverDistFn(bx, by)) : Infinity;
    const riverD = Number.isFinite(rd) ? rd : Infinity;

    const px = bx + ox;
    const py = by + oy;
    const nPatch = fbm(px, py, 0.085, seed);          // ~12 m organic patches
    const nFine = fbm(px, py, 0.33, seed + 10);        // ~3 m mottling
    const nHollow = fbm(px, py, 0.045, seed + 20);     // ~22 m low-lying hollows

    // Living ground is scraped off the racing surface and fades back in across the shoulder
    const organic = smoothstep(-0.5, 1.8, margin);
    // In-water texels carry no ground cover (river bed is the water shader's problem)
    const dryLand = smoothstep(-1.0, 0.25, riverD);

    // Damp: riverbanks within ~14 m plus shaded low hollows
    const bankDamp = Number.isFinite(riverD) ? 1 - smoothstep(0.5, 14.0, Math.max(0, riverD)) : 0;
    const hollowDamp = smoothstep(0.52, 0.78, nHollow) * (0.35 + 0.65 * shade);
    const damp = clamp01(bankDamp + hollowDamp * 0.7);

    // Sandy verge: a thin band 2-12 m outside the track edge collects drifted needles and grit
    const verge = Number.isFinite(margin) ? smoothstep(1.5, 3.5, margin) * (1 - smoothstep(9.0, 14.0, margin)) : 0;

    const litterCanopy = 1 - Math.exp(-(broad * 1.7 + pine * 0.35));
    const litter = clamp01(
      (litterCanopy * (0.72 + 0.55 * nFine) + smoothstep(0.62, 0.88, nPatch) * 0.18) * organic * dryLand,
    );

    const needlesCanopy = 1 - Math.exp(-pine * 2.0);
    const needles = clamp01(
      (needlesCanopy * (0.70 + 0.50 * nFine) + verge * 0.22 * smoothstep(0.45, 0.8, nPatch)) * organic * dryLand,
    );

    const moss = clamp01(
      (damp * (0.55 + 0.6 * nFine) + shade * 0.35 * smoothstep(0.4, 0.75, nPatch)) * organic * dryLand
      * (1 - needlesCanopy * 0.45),
    );

    // Crust: dry shoulders + embankments just outside the racing edge (zero on asphalt/graded track), killed by damp and canopy shade
    const trackCrust = Number.isFinite(margin)
      ? smoothstep(-0.15, 0.95, margin) * (1 - smoothstep(2.4, 9.0, margin))
      : 0;
    const openCrust = smoothstep(0.66, 0.9, nPatch) * 0.25 * (1 - shade);
    const crust = clamp01(
      (trackCrust * (0.78 + 0.3 * nFine) + openCrust) * (1 - damp * 0.85) * (1 - shade * 0.6) * dryLand,
    );

    return { litter, moss, needles, crust };
  };
}
