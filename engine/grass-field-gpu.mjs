// GPU-driven multi-species 3D long-grass field (Ghost of Tsushima, GDC 2021 style).
//
// Three camera-following world-snapped ring InstancedMeshes (near tufts, mid tufts, seed-plume/weed
// detail), one draw call each. Placement, ground height, slope, species mask, wind and vehicle bending
// all happen in the vertex stage; the CPU does nothing per frame except copy the camera XZ into a
// uniform. Species/density come from two baked textures (HalfFloat height+slope, RGBA8 mask) that
// round-trip through a compact ArrayBuffer for IndexedDB caching.
//
// Budget note: the default ring sizes are chosen so the resident triangle count across all three
// rings stays under 480k (see `computeGrassFieldBudget`). Bigger grids are possible but every extra
// near-ring row costs ~4.7k tris, so watch it.

import { mulberry32, createTslCommon } from './tsl-common.mjs';
import { createRingGridPlacement, maxRingRadius } from './ring-grid-tsl.mjs';

export const GRASS_TRI_BUDGET = 480_000;

export const GRASS_FIELD_DEFAULTS = Object.freeze({
  nearGridN: 52,
  nearSpacing: 0.44,
  midGridN: 62,
  midSpacing: 1.22,
  detailGridN: 30,
  detailSpacing: 1.05,
});

// ---------------------------------------------------------------------------------------------
// Half-float packing (self-contained so the bake runs identically in Node tests and the browser)
// ---------------------------------------------------------------------------------------------

const _f32 = new Float32Array(1);
const _u32 = new Uint32Array(_f32.buffer);

/** IEEE754 float32 -> float16 bits with round-to-nearest. */
export function toHalfFloatJS(val) {
  _f32[0] = val;
  const x = _u32[0];
  const sign = (x >>> 16) & 0x8000;
  const exp = (x >>> 23) & 0xff;
  let mant = x & 0x7fffff;
  if (exp === 0xff) return sign | 0x7c00 | (mant ? 0x200 : 0); // inf / nan
  let e = exp - 127 + 15;
  if (e >= 0x1f) return sign | 0x7c00; // overflow -> inf
  if (e <= 0) {
    if (e < -10) return sign; // underflow -> signed zero
    mant |= 0x800000;
    const shift = 14 - e;
    let half = mant >>> shift;
    if ((mant >>> (shift - 1)) & 1) half += 1;
    return sign | half;
  }
  let half = sign | (e << 10) | (mant >>> 13);
  if (mant & 0x1000) half += 1; // round (carry into exponent is correct behaviour)
  return half;
}

/** float16 bits -> JS number. */
export function fromHalfFloatJS(h) {
  const sign = h & 0x8000 ? -1 : 1;
  const exp = (h >>> 10) & 0x1f;
  const mant = h & 0x3ff;
  if (exp === 0) return sign * mant * 2 ** -24;
  if (exp === 0x1f) return mant ? NaN : sign * Infinity;
  return sign * (1 + mant / 1024) * 2 ** (exp - 15);
}

// ---------------------------------------------------------------------------------------------
// Bake: world -> texture mapping shared by JS bake and TSL lookup
// ---------------------------------------------------------------------------------------------

/**
 * World (x, z) -> bake UV. Blender XY convention: bx = wx, by = -wz.
 * u spans [minX, maxX], v spans [minY, maxY]; texel row 0 is v = 0 (DataTexture, flipY = false).
 */
export function worldToBakeUV(wx, wz, worldBounds) {
  const { minX, maxX, minY, maxY } = worldBounds;
  return [(wx - minX) / (maxX - minX), (-wz - minY) / (maxY - minY)];
}

/** Texel (i, j) centre -> Blender XY. */
function texelToBlender(i, j, size, b) {
  return [
    b.minX + ((i + 0.5) / size) * (b.maxX - b.minX),
    b.minY + ((j + 0.5) / size) * (b.maxY - b.minY),
  ];
}

const BAKE_MAGIC = 0x31465247; // 'GRF1' little-endian
const BAKE_VERSION = 1;
const BAKE_HEADER_BYTES = 40;

function bakeByteLength(size) {
  return BAKE_HEADER_BYTES + size * size * 4 * 2 + size * size * 4;
}

function boundsMatch(a, b) {
  const tol = 1e-3;
  return Math.abs(a.minX - b.minX) < tol && Math.abs(a.maxX - b.maxX) < tol
    && Math.abs(a.minY - b.minY) < tol && Math.abs(a.maxY - b.maxY) < tol;
}

/** Parse + validate a cached bake buffer. Returns null when it doesn't match the request. */
export function readGrassBakeHeader(buf) {
  if (!(buf instanceof ArrayBuffer) || buf.byteLength < BAKE_HEADER_BYTES) return null;
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== BAKE_MAGIC || dv.getUint32(4, true) !== BAKE_VERSION) return null;
  const size = dv.getUint32(8, true);
  if (!(size > 0) || buf.byteLength !== bakeByteLength(size)) return null;
  return {
    size,
    worldBounds: {
      minX: dv.getFloat32(12, true),
      maxX: dv.getFloat32(16, true),
      minY: dv.getFloat32(20, true),
      maxY: dv.getFloat32(24, true),
    },
    baseY: dv.getFloat32(28, true),
  };
}

function normalizeMaskSample(m) {
  if (m == null) return [1, 0.25, 0.2, 0.12];
  if (Array.isArray(m) || ArrayBuffer.isView(m)) return [m[0] ?? 0, m[1] ?? 0, m[2] ?? 0, m[3] ?? 0];
  return [m.density ?? m.r ?? 0, m.plume ?? m.g ?? 0, m.thatch ?? m.b ?? 0, m.weed ?? m.a ?? 0];
}

const clamp01 = v => (v < 0 ? 0 : v > 1 ? 1 : v);

function computeRawBake({ size, worldBounds, sampleHeightFn, sampleMaskFn }) {
  const n = size * size;
  const heights = new Float32Array(n);
  let baseY = Infinity;
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const [bx, by] = texelToBlender(i, j, size, worldBounds);
      const h = sampleHeightFn ? Number(sampleHeightFn(bx, by)) || 0 : 0;
      heights[j * size + i] = h;
      if (h < baseY) baseY = h;
    }
  }
  if (!Number.isFinite(baseY)) baseY = 0;

  const buf = new ArrayBuffer(bakeByteLength(size));
  const dv = new DataView(buf);
  dv.setUint32(0, BAKE_MAGIC, true);
  dv.setUint32(4, BAKE_VERSION, true);
  dv.setUint32(8, size, true);
  dv.setFloat32(12, worldBounds.minX, true);
  dv.setFloat32(16, worldBounds.maxX, true);
  dv.setFloat32(20, worldBounds.minY, true);
  dv.setFloat32(24, worldBounds.maxY, true);
  dv.setFloat32(28, baseY, true);

  const half = new Uint16Array(buf, BAKE_HEADER_BYTES, n * 4);
  const mask = new Uint8Array(buf, BAKE_HEADER_BYTES + n * 8, n * 4);
  const dbx = (worldBounds.maxX - worldBounds.minX) / size;
  const dby = (worldBounds.maxY - worldBounds.minY) / size;
  const hAt = (i, j) => heights[Math.min(size - 1, Math.max(0, j)) * size + Math.min(size - 1, Math.max(0, i))];

  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const k = j * size + i;
      // Central differences in Blender XY, converted to three.js world (wz = -by)
      const dhdbx = (hAt(i + 1, j) - hAt(i - 1, j)) / ((Math.min(size - 1, i + 1) - Math.max(0, i - 1)) * dbx || 1);
      const dhdby = (hAt(i, j + 1) - hAt(i, j - 1)) / ((Math.min(size - 1, j + 1) - Math.max(0, j - 1)) * dby || 1);
      const dhdwx = dhdbx;
      const dhdwz = -dhdby;
      const inv = 1 / Math.hypot(dhdwx, 1, dhdwz);
      half[k * 4 + 0] = toHalfFloatJS(heights[k] - baseY);
      half[k * 4 + 1] = toHalfFloatJS(-dhdwx * inv);
      half[k * 4 + 2] = toHalfFloatJS(-dhdwz * inv);
      half[k * 4 + 3] = toHalfFloatJS(1.0);

      const [bx, by] = texelToBlender(i, j, size, worldBounds);
      const m = normalizeMaskSample(sampleMaskFn ? sampleMaskFn(bx, by) : null);
      for (let c = 0; c < 4; c++) mask[k * 4 + c] = Math.round(clamp01(m[c]) * 255);
    }
  }
  return buf;
}

/**
 * Bake (or restore from cache) the grass height/slope and species mask textures.
 *
 * heightTex: RGBA HalfFloat, LinearFilter (filterable on every WebGPU adapter, unlike Float32).
 *   R = groundY - baseY (baseY in heightTex.userData.baseY), G = world normal.x, B = world normal.z, A = 1.
 * maskTex: RGBA8 UNorm, LinearFilter.
 *   R = grass density, G = tall wiregrass / seed-plume weight, B = dry thatch weight, A = broad-leaf weed weight.
 *
 * `precomputedBuf` is used only if its header matches `size` and `worldBounds`; otherwise the bake is
 * recomputed (or, with no sample functions to recompute from, an error is thrown).
 *
 * @returns {{ heightTex, maskTex, rawBuffer: ArrayBuffer, baseY: number, fromCache: boolean }}
 */
export function bakeGrassMaskAndHeightTextures(T, {
  size = 512,
  worldBounds,
  sampleHeightFn = null,
  sampleMaskFn = null,
  precomputedBuf = null,
} = {}) {
  if (!worldBounds || !(worldBounds.maxX > worldBounds.minX) || !(worldBounds.maxY > worldBounds.minY)) {
    throw new Error('bakeGrassMaskAndHeightTextures: worldBounds {minX,maxX,minY,maxY} with max > min is required');
  }
  let rawBuffer = null;
  let fromCache = false;
  if (precomputedBuf) {
    const hdr = readGrassBakeHeader(precomputedBuf);
    if (hdr && hdr.size === size && boundsMatch(hdr.worldBounds, worldBounds)) {
      rawBuffer = precomputedBuf;
      fromCache = true;
    } else if (!sampleHeightFn && !sampleMaskFn) {
      throw new Error('bakeGrassMaskAndHeightTextures: precomputedBuf does not match size/worldBounds and no sample functions were given to rebake');
    }
  }
  if (!rawBuffer) rawBuffer = computeRawBake({ size, worldBounds, sampleHeightFn, sampleMaskFn });

  const { baseY } = readGrassBakeHeader(rawBuffer);
  const n = size * size;
  const halfData = new Uint16Array(rawBuffer, BAKE_HEADER_BYTES, n * 4);
  const maskData = new Uint8Array(rawBuffer, BAKE_HEADER_BYTES + n * 8, n * 4);

  const setup = (tex, name) => {
    tex.name = name;
    tex.magFilter = T.LinearFilter;
    tex.minFilter = T.LinearFilter;
    tex.wrapS = T.ClampToEdgeWrapping;
    tex.wrapT = T.ClampToEdgeWrapping;
    tex.generateMipmaps = false;
    tex.flipY = false;
    if (T.NoColorSpace !== undefined) tex.colorSpace = T.NoColorSpace;
    tex.needsUpdate = true;
    return tex;
  };
  const heightTex = setup(new T.DataTexture(halfData, size, size, T.RGBAFormat, T.HalfFloatType), 'GRASS_HEIGHT_SLOPE_F16');
  heightTex.userData = { ...(heightTex.userData || {}), baseY };
  const maskTex = setup(new T.DataTexture(maskData, size, size, T.RGBAFormat, T.UnsignedByteType), 'GRASS_SPECIES_MASK_RGBA8');

  return { heightTex, maskTex, rawBuffer, baseY, fromCache };
}

// ---------------------------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------------------------

/**
 * aBladeMeta = (partIndex, heightFrac, crossPos, kind)
 *   kind: 0 = green blade/stalk, 1 = dry thatch blade/stalk, 2 = seed-plume spikelet, 3 = rosette leaf.
 */
function createGeomBuilder() {
  return { pos: [], nrm: [], uvs: [], meta: [], dir: [], idx: [], v: 0, curDir: [1, 0] };
}

function norm3(x, y, z) {
  const l = 1 / Math.max(1e-6, Math.hypot(x, y, z));
  return [x * l, y * l, z * l];
}

function pushVert(b, p, n, uv, meta) {
  b.pos.push(p[0], p[1], p[2]);
  b.nrm.push(n[0], n[1], n[2]);
  b.uvs.push(uv[0], uv[1]);
  b.meta.push(meta[0], meta[1], meta[2], meta[3]);
  b.dir.push(b.curDir[0], b.curDir[1]);
  return b.v++;
}

function finishGeom(T, b, name) {
  const g = new T.BufferGeometry();
  g.name = name;
  g.setAttribute('position', new T.Float32BufferAttribute(b.pos, 3));
  g.setAttribute('normal', new T.Float32BufferAttribute(b.nrm, 3));
  g.setAttribute('uv', new T.Float32BufferAttribute(b.uvs, 2));
  g.setAttribute('aBladeMeta', new T.Float32BufferAttribute(b.meta, 4));
  // One lean direction per blade/stalk/leaf so droop and crush bend the whole blade coherently
  g.setAttribute('aBladeDir', new T.Float32BufferAttribute(b.dir, 2));
  g.setIndex(b.idx);
  g.computeBoundingSphere?.();
  return g;
}

/**
 * One V-folded blade: `segments` rows of (left rim, recessed keel, right rim) + pointed tip.
 * Tris = (segments - 1) * 4 + 2. Rim normals tilt +-0.38 across the width for crisp 3D shading.
 */
function pushVBlade(b, {
  ox, oz, dirX, dirZ, height, baseW, taper, arch, keelDepth, twist, segments, bladeIndex, kind,
}) {
  const sideX = -dirZ;
  const sideZ = dirX;
  const v0 = b.v;
  b.curDir = [dirX, dirZ];
  for (let s = 0; s <= segments; s++) {
    const t = s / segments;
    const y = t * height * (1.0 - t * 0.12);
    const bend = t * t * arch;
    const cx = ox + dirX * bend;
    const cz = oz + dirZ * bend;
    const tw = t * twist;
    const tc = Math.cos(tw);
    const ts = Math.sin(tw);
    const sx = sideX * tc + dirX * ts;
    const sz = sideZ * tc + dirZ * ts;
    const fx = dirX * tc - sideX * ts;
    const fz = dirZ * tc - sideZ * ts;
    // Face normal leans up and toward the arch, like a real blade's adaxial surface
    const bnx = fx * (0.30 + t * 0.40);
    const bny = 0.88 - t * 0.22;
    const bnz = fz * (0.30 + t * 0.40);
    if (s < segments) {
      const w = baseW * Math.pow(1.0 - t, taper) * (0.55 + 0.45 * Math.sin(Math.PI * (0.35 + t * 0.65)));
      const keel = keelDepth * w * (1.0 - t * 0.6);
      const nL = norm3(bnx - sx * 0.38, bny, bnz - sz * 0.38);
      const nC = norm3(bnx, bny + 0.10, bnz);
      const nR = norm3(bnx + sx * 0.38, bny, bnz + sz * 0.38);
      pushVert(b, [cx - sx * w + fx * keel * 0.45, y, cz - sz * w + fz * keel * 0.45], nL, [0, t], [bladeIndex, t, -1, kind]);
      pushVert(b, [cx - fx * keel * 0.70, y, cz - fz * keel * 0.70], nC, [0.5, t], [bladeIndex, t, 0, kind]);
      pushVert(b, [cx + sx * w + fx * keel * 0.45, y, cz + sz * w + fz * keel * 0.45], nR, [1, t], [bladeIndex, t, 1, kind]);
    } else {
      pushVert(b, [cx, y, cz], norm3(bnx, bny + 0.10, bnz), [0.5, 1], [bladeIndex, 1, 0, kind]);
    }
  }
  for (let s = 0; s < segments - 1; s++) {
    const a = v0 + s * 3;
    b.idx.push(a, a + 1, a + 4, a, a + 4, a + 3, a + 1, a + 2, a + 5, a + 1, a + 5, a + 4);
  }
  const last = v0 + (segments - 1) * 3;
  const tip = last + 3;
  b.idx.push(last, last + 1, tip, last + 1, last + 2, tip);
}

/** Triangles per V-blade for a given segment count. */
export function vBladeTris(segments) {
  return (segments - 1) * 4 + 2;
}

/**
 * Near-ring 7-blade botanical tuft: short basal turf, arching mid blades and tall wiregrass,
 * spread across a ~60 cm interlocking clump so adjacent cells merge into a lush continuous meadow.
 * Each blade is a 4-segment V-folded keel with varied width and taper. 98 tris at the defaults.
 */
export function buildNearGrassTuftGeom(T, { blades = 7, segments = 4, seed = 101 } = {}) {
  const rand = mulberry32(seed);
  const b = createGeomBuilder();
  const isDenseShort = blades >= 9;
  // Wider interlocking clump footprint so adjacent cells weave into a continuous wild meadow (zero isolated cupcakes)
  const spread = isDenseShort ? 0.27 : 0.21;
  for (let i = 0; i < blades; i++) {
    const ang = (i / blades) * Math.PI * 2 + (rand() - 0.5) * 0.85;
    const r = 0.02 + Math.pow(rand(), 0.72) * spread;
    const lean = ang + (rand() - 0.5) * 0.78;
    const tier = rand();
    const isShort = tier < 0.30;
    const isTall = tier > 0.70;
    const isDry = rand() < (isTall ? 0.36 : 0.22);
    const height = isShort ? 0.28 + rand() * 0.20 : isTall ? 0.68 + rand() * 0.35 : 0.48 + rand() * 0.28;
    const wBase = isDenseShort
      ? (isDry ? 0.010 : isShort ? 0.018 : 0.015)
      : (isDry ? 0.012 : isShort ? 0.021 : 0.017);
    pushVBlade(b, {
      ox: Math.cos(ang) * r,
      oz: Math.sin(ang) * r,
      dirX: Math.cos(lean),
      dirZ: Math.sin(lean),
      height,
      baseW: wBase * (0.82 + rand() * 0.38),
      taper: 0.78 + rand() * 0.52,
      arch: height * (isShort ? 0.56 : 0.44 + rand() * 0.34),
      keelDepth: 0.46,
      twist: (rand() - 0.5) * 1.25,
      segments,
      bladeIndex: i,
      kind: isDry ? 1 : 0,
    });
  }
  return finishGeom(T, b, 'GRASS_NEAR_TUFT');
}

/**
 * Mid-ring tuft (the ring outside the near tufts): slender 2-segment V-blades radiating across an
 * interlocking meadow clump so mid-distance fields stay continuous and golden-olive at ~1/3 near tris.
 * 36 tris at the defaults.
 */
export function buildMidGrassTuftGeom(T, { blades = 6, segments = 2, seed = 202, baseWidth = 0.068 } = {}) {
  const rand = mulberry32(seed);
  const b = createGeomBuilder();
  const spread = blades >= 8 ? 0.50 : 0.42;
  for (let i = 0; i < blades; i++) {
    const ang = (i / blades) * Math.PI * 2 + (rand() - 0.5) * 0.80;
    const r = 0.04 + rand() * spread;
    const lean = ang + (rand() - 0.5) * 0.78;
    const isDry = rand() < 0.32;
    const height = 0.48 + rand() * 0.55;
    pushVBlade(b, {
      ox: Math.cos(ang) * r,
      oz: Math.sin(ang) * r,
      dirX: Math.cos(lean),
      dirZ: Math.sin(lean),
      height,
      // Slender overlapping blades avoid chunky dot silhouettes across the mid-field
      baseW: baseWidth * (0.82 + rand() * 0.38),
      taper: 0.90 + rand() * 0.45,
      arch: height * (0.42 + rand() * 0.34),
      keelDepth: 0.40,
      twist: (rand() - 0.5) * 0.85,
      segments,
      bladeIndex: i,
      kind: isDry ? 1 : 0,
    });
  }
  return finishGeom(T, b, 'GRASS_MID_TUFT');
}

/**
 * Detail mesh: 2 tall arched stalks with feathery crossed-spikelet seed plumes + a low 5-leaf
 * plantain/clover rosette. Which parts show per instance is decided in the shader from the mask.
 * 76 tris: 2 x (8 stalk + 5 spikelets x 4) + 5 leaves x 4.
 */
export function buildSeedPlumeAndWeedGeom(T, { seed = 303 } = {}) {
  const rand = mulberry32(seed);
  const b = createGeomBuilder();
  const STALK_SEGS = 4;
  const SPIKELETS = 5;

  for (let s = 0; s < 2; s++) {
    const ang = s * Math.PI + (rand() - 0.5) * 1.2;
    const dirX = Math.cos(ang);
    const dirZ = Math.sin(ang);
    const sideX = -dirZ;
    const sideZ = dirX;
    const ox = dirX * 0.03;
    const oz = dirZ * 0.03;
    const height = 1.12 + rand() * 0.48;
    const arch = height * (0.18 + rand() * 0.16);
    const dry = rand() < 0.5 ? 1 : 0;
    b.curDir = [dirX, dirZ];
    const stalkAt = t => [ox + dirX * t * t * arch, t * height * (1.0 - t * 0.06), oz + dirZ * t * t * arch];

    // Slender flat stalk ribbon (no tip: the plume caps it)
    const v0 = b.v;
    for (let k = 0; k <= STALK_SEGS; k++) {
      const t = k / STALK_SEGS;
      const [cx, cy, cz] = stalkAt(t);
      const w = 0.0055 * (1.0 - t * 0.4);
      const n = norm3(dirX * 0.5, 0.75, dirZ * 0.5);
      const hf = t * 0.86;
      pushVert(b, [cx - sideX * w, cy, cz - sideZ * w], norm3(n[0] - sideX * 0.38, n[1], n[2] - sideZ * 0.38), [0, hf], [s, hf, -1, dry]);
      pushVert(b, [cx + sideX * w, cy, cz + sideZ * w], norm3(n[0] + sideX * 0.38, n[1], n[2] + sideZ * 0.38), [1, hf], [s, hf, 1, dry]);
    }
    for (let k = 0; k < STALK_SEGS; k++) {
      const a = v0 + k * 2;
      b.idx.push(a, a + 1, a + 3, a, a + 3, a + 2);
    }

    // Plume axis continues past the stalk top, nodding over along the arch direction
    const [tx, ty, tz] = stalkAt(1);
    const plumeLen = 0.16 + rand() * 0.06;
    const axis = norm3(dirX * 0.55, 0.83, dirZ * 0.55);
    for (let k = 0; k < SPIKELETS; k++) {
      const u = (k + 0.5) / SPIKELETS;
      const nod = u * u * 0.06;
      const bx = tx + axis[0] * plumeLen * u + dirX * nod;
      const by = ty + axis[1] * plumeLen * u - nod * 0.5;
      const bz = tz + axis[2] * plumeLen * u + dirZ * nod;
      const spin = k * 2.39996 + rand() * 0.6; // golden-angle spiral around the rachis
      const radial = [Math.cos(spin) * sideX + Math.sin(spin) * dirX * 0.3, Math.sin(spin) * 0.4, Math.cos(spin) * sideZ + Math.sin(spin) * dirZ * 0.3];
      const d = norm3(axis[0] * 0.75 + radial[0] * 0.65, axis[1] * 0.75 + radial[1] * 0.65, axis[2] * 0.75 + radial[2] * 0.65);
      const L = (0.055 + rand() * 0.03) * (1.0 - u * 0.35);
      const W = 0.011 * (1.0 - u * 0.3);
      // Two crossed tapered diamonds per spikelet (perpendicular widths) -> faceted 3D volume
      const cross = (a, c) => [a[1] * c[2] - a[2] * c[1], a[2] * c[0] - a[0] * c[2], a[0] * c[1] - a[1] * c[0]];
      const horiz = Math.hypot(d[0], d[2]);
      const p1 = horiz > 1e-3 ? norm3(-d[2], 0, d[0]) : [1, 0, 0]; // d x up
      const p2 = norm3(...cross(d, p1));
      for (const perp of [p1, p2]) {
        const f = cross(d, perp);
        const fn = norm3(f[0], f[1] + 0.4, f[2]); // up-biased facet normal
        const hf = 0.86 + u * 0.14;
        const base = pushVert(b, [bx, by, bz], fn, [0.5, hf], [s, hf, 0, 2]);
        const mid = [bx + d[0] * L * 0.42, by + d[1] * L * 0.42, bz + d[2] * L * 0.42];
        const l = pushVert(b, [mid[0] - perp[0] * W, mid[1] - perp[1] * W, mid[2] - perp[2] * W],
          norm3(fn[0] - perp[0] * 0.38, fn[1] - perp[1] * 0.38, fn[2] - perp[2] * 0.38), [0, hf], [s, hf, -1, 2]);
        const r = pushVert(b, [mid[0] + perp[0] * W, mid[1] + perp[1] * W, mid[2] + perp[2] * W],
          norm3(fn[0] + perp[0] * 0.38, fn[1] + perp[1] * 0.38, fn[2] + perp[2] * 0.38), [1, hf], [s, hf, 1, 2]);
        const tip = pushVert(b, [bx + d[0] * L, by + d[1] * L, bz + d[2] * L], fn, [0.5, 1], [s, 1, 0, 2]);
        b.idx.push(base, l, tip, base, tip, r);
      }
    }
  }

  // Low 5-leaf rosette hugging the soil, offset from the stalk base
  const rox = 0.14;
  const roz = -0.06;
  for (let k = 0; k < 5; k++) {
    const ang = (k / 5) * Math.PI * 2 + (rand() - 0.5) * 0.5;
    const dx = Math.cos(ang);
    const dz = Math.sin(ang);
    const sx = -dz;
    const sz = dx;
    const len = 0.10 + rand() * 0.06;
    const wid = 0.035 + rand() * 0.015;
    const lift = 0.025 + rand() * 0.02;
    const up = norm3(dx * 0.18, 1, dz * 0.18);
    b.curDir = [dx, dz];
    const meta = hf => [10 + k, hf, 0, 3];
    const base = pushVert(b, [rox, 0.008, roz], up, [0.5, 0], meta(0));
    const mx = rox + dx * len * 0.5;
    const mz = roz + dz * len * 0.5;
    const l = pushVert(b, [mx - sx * wid, 0.012 + lift * 0.9, mz - sz * wid], norm3(up[0] - sx * 0.38, up[1], up[2] - sz * 0.38), [0, 0.5], [10 + k, 0.5, -1, 3]);
    const kc = pushVert(b, [mx, 0.006 + lift * 0.6, mz], up, [0.5, 0.5], meta(0.5));
    const r = pushVert(b, [mx + sx * wid, 0.012 + lift * 0.9, mz + sz * wid], norm3(up[0] + sx * 0.38, up[1], up[2] + sz * 0.38), [1, 0.5], [10 + k, 0.5, 1, 3]);
    const tip = pushVert(b, [rox + dx * len, 0.01 + lift * 0.5, roz + dz * len], up, [0.5, 1], meta(1));
    b.idx.push(base, l, kc, base, kc, r, l, tip, kc, kc, tip, r);
  }
  return finishGeom(T, b, 'GRASS_PLUME_WEED_DETAIL');
}

export function geomTriCount(g) {
  return (g.index ? g.index.count : g.attributes.position.count) / 3;
}

/**
 * Resident triangle budget for a set of ring sizes (instances x tris per instance, per ring).
 * Every instance's triangles are submitted whether or not the ring fade collapsed it.
 */
export function computeGrassFieldBudget(T, opts = {}) {
  const o = { ...GRASS_FIELD_DEFAULTS, ...opts };
  const rings = [
    { name: 'near', gridN: o.nearGridN, geom: buildNearGrassTuftGeom(T) },
    { name: 'mid', gridN: o.midGridN, geom: buildMidGrassTuftGeom(T) },
    { name: 'detail', gridN: o.detailGridN, geom: buildSeedPlumeAndWeedGeom(T) },
  ].map(r => {
    const instances = r.gridN * r.gridN;
    const trisPerInstance = geomTriCount(r.geom);
    r.geom.dispose?.();
    return { name: r.name, instances, trisPerInstance, tris: instances * trisPerInstance };
  });
  return { rings, totalTris: rings.reduce((a, r) => a + r.tris, 0), drawCalls: rings.length };
}

// ---------------------------------------------------------------------------------------------
// Material
// ---------------------------------------------------------------------------------------------

const BIOME_PALETTES = {
  // Humid Florida bahia / wiregrass: deep emerald shoots, rich olive mid-blades, warm golden thatch
  gatorback: {
    emerald: [0.048, 0.148, 0.022],
    olive: [0.095, 0.140, 0.030],
    dry: [0.295, 0.230, 0.092],
    plume: [0.460, 0.355, 0.155],
    clover: [0.044, 0.136, 0.028],
  },
  // Piedmont fescue / orchardgrass: lush deep meadow greens, warm straw tips
  piedmont: {
    emerald: [0.045, 0.138, 0.032],
    olive: [0.088, 0.128, 0.038],
    dry: [0.280, 0.225, 0.105],
    plume: [0.430, 0.340, 0.165],
    clover: [0.042, 0.125, 0.034],
  },
  // Wave F6a (Iter 4) Placerville California Sierra Foothill Wild Meadow:
  // warm sunlit olive-green (#6e8438) fescue sweeping into luminous golden straw tips (#d8c268) & oat plumes!
  placerville: {
    emerald: [0.156, 0.231, 0.042],
    olive: [0.258, 0.250, 0.068],
    dry: [0.687, 0.540, 0.138],
    plume: [0.760, 0.610, 0.195],
    clover: [0.132, 0.192, 0.046],
  },
};

/**
 * Contract for the optional `foliageInteraction` object:
 *   foliageInteraction.sampleBend(worldXZ: vec2 node) returns either
 *     { dirX, dirZ, bend, damage }  (foliage-interaction-gpu.mjs: lean dir in [-1,1], bend/damage 0..1)
 *   or a vec3 node (pushX, matted 0..1, pushZ).
 * When absent the grass only responds to wind.
 */
function createGrassRingMaterial(T, TSL, common, cfg) {
  const {
    float, vec2, vec3, uniform, attribute, varying, texture,
    positionLocal, positionWorld, cameraPosition, transformNormalToView,
    sin, cos, sqrt, max, clamp, mix, smoothstep, step, length, normalize, dot, pow, abs,
  } = TSL;
  const { fbm2, evalOrganicWind, evalCloudShadow } = common;
  const {
    name, placement, heightTex, maskTex, uBounds, uBaseY, uTime, uWind, uSunDir, uDaylight,
    cloudUniforms, uWetness, uSnowCover, foliageInteraction, sampleTurfTear, uPalette, uSoil,
    isDetail, tallness, droopScale, windAmp, heightScale, widthScale,
  } = cfg;

  const mat = new T.MeshStandardNodeMaterial();
  mat.name = name;
  mat.side = T.DoubleSide;
  mat.metalness = 0.0;
  mat.envMapIntensity = 0.14;

  // Per-layer differences are uniforms so all three rings can share one WGSL module
  const uIsDetail = uniform(isDetail ? 1.0 : 0.0);
  const uTallness = uniform(tallness);
  const uDroop = uniform(droopScale);
  const uWindAmp = uniform(windAmp);
  const uHeightScale = uniform(heightScale ?? 1.0);
  const uWidthScale = uniform(widthScale ?? 1.0);

  const meta = attribute('aBladeMeta', 'vec4');
  const bladeDirAttr = attribute('aBladeDir', 'vec2');
  const nrmAttr = attribute('normal', 'vec3');
  const t = meta.y;
  const kind = meta.w;
  const isPlume = step(1.5, kind).mul(step(kind, 2.5));
  const isRosette = step(2.5, kind);
  const isDryPart = clamp(kind, 0.0, 1.0).mul(step(kind, 1.5));

  const { worldXZ, hash4: h, ringScale } = placement;

  // --- terrain + species lookup (vertex stage, explicit LOD 0) ---
  const bakeUV = vec2(
    worldXZ.x.sub(uBounds.x).div(uBounds.z),
    worldXZ.y.negate().sub(uBounds.y).div(uBounds.w),
  );
  const inside = step(0.0, bakeUV.x).mul(step(bakeUV.x, 1.0)).mul(step(0.0, bakeUV.y)).mul(step(bakeUV.y, 1.0));
  const hS = texture(heightTex, bakeUV).level(0);
  const mS = texture(maskTex, bakeUV).level(0);
  const groundY = hS.x.add(uBaseY);
  const slopeNx = hS.y;
  const slopeNz = hS.z;
  const slopeNy = sqrt(max(float(1.0).sub(slopeNx.mul(slopeNx)).sub(slopeNz.mul(slopeNz)), float(0.05)));

  const density = mS.x;
  const plumeW = mS.y;
  const thatchW = mS.z;
  const weedW = mS.w;

  // Continuous meadow density thinning: seamless interior fill with feathered dusty edges (no polka-dot gaps)
  const thr = h.z.mul(0.42);
  const presence = smoothstep(thr, thr.add(0.16), density);
  // Detail layer: plume stalks gated by plume weight, rosette gated by weed weight (independent rolls)
  const plumeGate = smoothstep(h.w.mul(0.9), h.w.mul(0.9).add(0.1), plumeW);
  const weedRoll = h.x.mul(7.31).fract().mul(0.9);
  const weedGate = smoothstep(weedRoll, weedRoll.add(0.1), weedW.mul(1.4));
  const partGate = mix(float(1.0), mix(plumeGate, weedGate, isRosette), uIsDetail);

  // Live GPU power-slide turf tear-out: spinning tyres rip grass out by the roots with ragged organic edges!
  let tearVal = float(0.0);
  let tearKeep = float(1.0);
  if (typeof sampleTurfTear === 'function') {
    tearVal = clamp(sampleTurfTear(worldXZ), 0.0, 1.0);
    const ripThresh = float(0.16).add(h.w.mul(0.28));
    tearKeep = smoothstep(ripThresh, ripThresh.add(0.20), tearVal).oneMinus();
  }

  // Natural organic dusty dirt breaks (soft irregular pockets without Swiss-cheese dot spacing)
  const bareDirtPocket = smoothstep(0.72, 0.88, fbm2(worldXZ.mul(0.11).add(vec2(23.1, 9.4))));
  const pocketKeep = smoothstep(h.w.mul(0.45), h.w.mul(0.45).add(0.28), bareDirtPocket).oneMinus();

  // Flowing California wild-meadow height drifts (smooth rolling height waves instead of isolated tall cupcakes)
  const growthMacro = sin(worldXZ.x.mul(0.12).add(cos(worldXZ.y.mul(0.10)).mul(1.8)))
    .mul(cos(worldXZ.y.mul(0.14).sub(sin(worldXZ.x.mul(0.09)).mul(1.5)))).mul(0.5).add(0.5);
  const clumpWave = sin(worldXZ.x.mul(0.46).add(worldXZ.y.mul(0.32)))
    .mul(cos(worldXZ.y.mul(0.52).sub(worldXZ.x.mul(0.28)))).mul(0.5).add(0.5);
  const organicHeightVar = mix(float(0.62), float(1.62), clamp(clumpWave.mul(0.48).add(growthMacro.mul(0.37)).add(h.z.mul(0.15)), 0.0, 1.0));
  const sizeVar = mix(float(0.68), float(1.44), h.y).mul(organicHeightVar);
  const tallBoost = mix(float(1.0), float(1.0).add(uTallness), plumeW);
  const hScale = sizeVar.mul(tallBoost).mul(uHeightScale).mul(presence).mul(pocketKeep).mul(ringScale).mul(inside).mul(partGate).mul(tearKeep);
  const wScale = mix(float(0.82), float(1.24), h.x).mul(uWidthScale).mul(sqrt(max(float(0.0), hScale)));

  // --- per-instance yaw ---
  const yaw = h.x.mul(6.2831853).add(h.w.mul(1.7));
  const cy = cos(yaw);
  const sy = sin(yaw);
  const rotXZ = v => vec2(v.x.mul(cy).sub(v.z.mul(sy)), v.x.mul(sy).add(v.z.mul(cy)));
  const lp = rotXZ(positionLocal).mul(wScale);
  const ly = positionLocal.y.mul(hScale);

  // --- cubic Bezier tip droop along the blade's own (per-blade, yaw-rotated) lean direction ---
  const bladeDir = vec2(
    bladeDirAttr.x.mul(cy).sub(bladeDirAttr.y.mul(sy)),
    bladeDirAttr.x.mul(sy).add(bladeDirAttr.y.mul(cy)),
  );
  const droop = mix(float(0.04), float(0.22), h.y).mul(mix(float(1.0), float(1.6), plumeW)).mul(uDroop).mul(hScale)
    .mul(float(1.0).sub(isRosette));
  const omt = float(1.0).sub(t);
  const bez = omt.mul(t).mul(t).mul(3.0).mul(0.35).add(t.mul(t).mul(t));
  const droopXZ = bladeDir.mul(droop.mul(bez));
  const droopY = t.mul(t).mul(t).mul(droop).mul(-0.42);

  // --- organic wind (world-locked gust field) ---
  // Flat rosette leaves hug the soil: heightFrac runs along the leaf, so keep them out of wind/push
  const flex = t.mul(t).mul(hScale).mul(isRosette.oneMinus());
  const wind2 = evalOrganicWind(worldXZ, uTime, uWind, {
    baseAmp: uWindAmp,
    gustScale: 0.052,
    gustSpeed: 0.26,
    swayFreq: 0.76,
    flutterAmp: 0.014,
    flutterFreq: 2.75,
  }).mul(flex);

  // --- vehicle push-aside + matted tracks ---
  let pushXZ = vec2(0.0, 0.0);
  let crush = float(0.0);
  if (foliageInteraction?.sampleBend) {
    const fb = foliageInteraction.sampleBend(worldXZ);
    if (fb && fb.dirX !== undefined) {
      // foliage-interaction-gpu.mjs shape: lean direction + live bend + persistent matting
      const amount = clamp(max(fb.bend, fb.damage.mul(0.68)), 0.0, 1.0);
      crush = clamp(fb.damage, 0.0, 1.0);
      pushXZ = vec2(fb.dirX, fb.dirZ).mul(amount).mul(flex).mul(0.75);
    } else {
      // Plain vec3 node: (pushX, matted, pushZ)
      crush = clamp(fb.y, 0.0, 1.0);
      pushXZ = vec2(fb.x, fb.z).mul(flex).mul(0.75);
    }
  }
  // Surviving blades right along the ripped-out power-slide shoulder get heavily matted & dirt-stained!
  crush = clamp(max(crush, tearVal.mul(1.15)), 0.0, 1.0);
  const squash = float(1.0).sub(crush.mul(0.72));

  const offXZ = droopXZ.add(wind2).add(pushXZ).add(bladeDir.mul(crush.mul(0.28).mul(flex)));
  // Sit the tuft on the local slope plane
  const slopeDy = slopeNx.mul(lp.x).add(slopeNz.mul(lp.y)).div(slopeNy).negate();
  mat.positionNode = vec3(
    worldXZ.x.add(lp.x).add(offXZ.x),
    groundY.add(ly.add(droopY).mul(squash)).add(slopeDy),
    worldXZ.y.add(lp.y).add(offXZ.y),
  );

  // Rotate authored normal, blend slightly upward for lush velvety meadow shading & lean with bend
  const nRot = rotXZ(nrmAttr);
  const nRaw = normalize(vec3(nRot.x.add(offXZ.x.mul(0.8)), nrmAttr.y, nRot.y.add(offXZ.y.mul(0.8))));
  const nBent = normalize(mix(nRaw, vec3(0.0, 1.0, 0.0), float(0.32)));

  const vT = varying(t, 'vGrassT');
  const vKind = varying(vec3(isPlume, isRosette, isDryPart), 'vGrassKind');
  const vCross = varying(meta.z, 'vGrassCross');
  const vHash = varying(h, 'vGrassHash');
  const vMask = varying(mS, 'vGrassMask');
  const vCrush = varying(crush, 'vGrassCrush');
  const vN = varying(nBent, 'vGrassN');

  // --- fragment: botanical colour ---
  const wPos = positionWorld;
  const wXZ = vec2(wPos.x, wPos.z);
  const fIsPlume = vKind.x;
  const fIsRosette = vKind.y;
  const fIsDry = vKind.z;

  const patch = fbm2(wXZ.mul(0.075).add(vec2(5.2, 11.7)));
  const microPatch = fbm2(wXZ.mul(0.42).add(vec2(19.3, 4.1)));
  const fresh = smoothstep(0.20, 0.84, patch.mul(0.55).add(microPatch.mul(0.25)).add(vHash.y.mul(0.20)));
  let col = mix(uPalette.olive, uPalette.emerald, fresh);

  // High-fidelity botanical blade texture: longitudinal parallel leaf veins, recessed midrib crease,
  // organic chlorophyll density mottling & sunlit tender-shoot tip gradient (never flat plastic tris!)
  const leafVein = sin(vCross.mul(19.0).add(vHash.x.mul(6.283))).mul(0.085);
  const chlorophyllBand = sin(vT.mul(11.5).add(vHash.y.mul(9.4))).mul(0.065);
  const midribShadow = mix(float(0.76), float(1.08), abs(vCross));
  col = col.mul(midribShadow.add(leafVein).add(chlorophyllBand));

  // Warm sunlit blade tips vs earthy olive sheath at base
  col = col.mul(mix(float(0.84), float(1.26), vT));
  // Wave F6a (Iter 4) California Foothill luminous golden wild-oat & straw tip gradient (#d8c268 / #6e8438)
  const tipDry = clamp(vMask.z.mul(0.78).add(0.30), 0.0, 1.0).mul(mix(float(0.36), float(0.80), vHash.z)).mul(smoothstep(0.28, 0.92, vT));
  const dryAmt = clamp(fIsDry.mul(0.88).add(tipDry), 0.0, 1.0);
  col = mix(col, uPalette.dry.mul(mix(float(0.90), float(1.16), vHash.w)), dryAmt);
  col = mix(col, uPalette.plume.mul(mix(float(0.94), float(1.18), vHash.x)), fIsPlume);
  col = mix(col, uPalette.clover, fIsRosette);
  // Warm dusty meadow root-soil blend + gentle base AO (0.52 -> 1.12) so meadow never crushes into dark blobs!
  const rootBleed = smoothstep(0.0, 0.22, vT).oneMinus().mul(fIsRosette.oneMinus());
  col = mix(col, uSoil.mul(1.35), rootBleed.mul(0.30));
  col = col.mul(mix(float(0.52), float(1.12), smoothstep(0.0, 0.42, vT.add(fIsRosette))));
  // Matted grass in tyre tracks goes dull and earthy
  col = mix(col, uSoil.mul(1.2).add(col.mul(0.4)), vCrush.mul(0.48));

  if (cloudUniforms) {
    col = col.mul(evalCloudShadow(wXZ, cloudUniforms.uCloudOffset, cloudUniforms.uSunDir, cloudUniforms.uCloudCover, cloudUniforms.uDaylight));
  }

  // Waxy cuticle specular sheen along raised blade veins vs matte shaded base
  let rgh = mix(float(0.88), float(0.56), smoothstep(0.22, 0.92, vT))
    .sub(abs(vCross).mul(0.06))
    .add(fIsPlume.mul(0.18));
  if (uWetness) {
    // Porous darkening: deeper chroma, never a blue tint
    const wetDeep = pow(max(col, vec3(0.002)), vec3(float(1.0).add(uWetness.mul(0.28))));
    col = mix(col, wetDeep.mul(0.84), uWetness.mul(0.88));
    rgh = mix(rgh, float(0.28), uWetness.mul(0.76));
  }
  if (uSnowCover) {
    col = mix(col, vec3(0.86, 0.90, 0.95), uSnowCover.mul(vT).mul(0.74));
  }

  // Warm Golden-Hour Backlit Rim SSS: slender golden-olive tips & feathery plumes glow warm honey-gold!
  const camVec = cameraPosition.sub(wPos);
  const viewDir = camVec.div(max(float(0.01), length(camVec)));
  const backLit = pow(max(clamp(dot(viewDir.negate(), uSunDir), 0.0, 1.0), float(1e-4)), float(2.1));
  const sunElev = uDaylight
    ? clamp(uSunDir.y.mul(3.0), 0.0, 1.0).mul(uDaylight)
    : clamp(uSunDir.y.mul(3.0), 0.0, 1.0);
  const sssTint = mix(vec3(1.18, 0.96, 0.32), vec3(1.30, 0.92, 0.38), fIsPlume);
  const sssGain = mix(float(1.08), float(1.70), fIsPlume).mul(fIsRosette.oneMinus().mul(0.85).add(0.15));
  const sss = col.mul(sssTint).mul(backLit.mul(1.16).add(0.13)).mul(vT).mul(sunElev).mul(sssGain);

  mat.colorNode = col;
  mat.emissiveNode = sss;
  mat.roughnessNode = clamp(rgh, 0.05, 1.0);
  mat.normalNode = transformNormalToView(normalize(vN));
  return mat;
}

// ---------------------------------------------------------------------------------------------
// Field
// ---------------------------------------------------------------------------------------------

/**
 * Create the 3-ring GPU grass field.
 * @returns {{ group, update(cameraPos), getStats(), dispose() }}
 */
export function createGrassFieldGpu(T, TSL, options = {}) {
  const o = { ...GRASS_FIELD_DEFAULTS, ...options };
  const {
    name = 'GRASS_FIELD_GPU',
    heightTex,
    maskTex,
    worldBounds,
    uTime,
    uWind,
    uSunDir,
    uDaylight = null,
    cloudUniforms = null,
    uWetness = null,
    uSnowCover = null,
    foliageInteraction = null,
    sampleTurfTear = null,
    heightScale = 1.0,
    widthScale = 1.0,
    soilColor = [0.24, 0.13, 0.07],
    biome = 'gatorback',
  } = o;
  if (!heightTex || !maskTex || !worldBounds) throw new Error('createGrassFieldGpu: heightTex, maskTex and worldBounds are required');
  if (!uTime || !uWind || !uSunDir) throw new Error('createGrassFieldGpu: uTime, uWind and uSunDir uniforms are required');

  const { uniform } = TSL;
  const common = createTslCommon(TSL);

  // Ring radii default to what each grid can actually cover; mid fades in across the near fade-out
  const nearOuter = o.nearOuterRadius ?? maxRingRadius(o.nearGridN, o.nearSpacing);
  const midInner = o.midInnerRadius ?? nearOuter * 0.95;
  const midInnerFade = o.midInnerFade ?? nearOuter * 0.25;
  const midOuter = o.midOuterRadius ?? maxRingRadius(o.midGridN, o.midSpacing);
  const detailOuter = o.detailOuterRadius ?? maxRingRadius(o.detailGridN, o.detailSpacing);

  const pal = BIOME_PALETTES[biome] ?? BIOME_PALETTES.gatorback;
  const v3 = c => uniform(new T.Vector3(c[0], c[1], c[2]));
  const uPalette = { emerald: v3(pal.emerald), olive: v3(pal.olive), dry: v3(pal.dry), plume: v3(pal.plume), clover: v3(pal.clover) };
  const uSoil = v3([soilColor[0] * 0.55, soilColor[1] * 0.55, soilColor[2] * 0.55]);
  const uCamXZ = uniform(new T.Vector2(0, 0));
  const uBounds = uniform(new T.Vector4(
    worldBounds.minX, worldBounds.minY,
    worldBounds.maxX - worldBounds.minX, worldBounds.maxY - worldBounds.minY,
  ));
  const uBaseY = uniform(heightTex.userData?.baseY ?? 0);

  const group = new T.Group();
  group.name = name;

  const nearSegments = o.nearSegments ?? 4;
  const nearBlades = o.nearBlades ?? 7;
  const midBlades = o.midBlades ?? 6;
  const midBaseWidth = o.midBaseWidth ?? 0.068;
  const ringDefs = [
    {
      key: 'near', gridN: o.nearGridN, spacing: o.nearSpacing, seed: 1.0,
      inner: 0, innerFade: null, outer: nearOuter,
      geom: buildNearGrassTuftGeom(T, { blades: nearBlades, segments: nearSegments }), isDetail: false, tallness: 0.45, droopScale: 1.0, windAmp: 0.082,
    },
    {
      key: 'mid', gridN: o.midGridN, spacing: o.midSpacing, seed: 7.0,
      inner: midInner, innerFade: midInnerFade, outer: midOuter,
      geom: buildMidGrassTuftGeom(T, { blades: midBlades, baseWidth: midBaseWidth }), isDetail: false, tallness: 0.35, droopScale: 0.8, windAmp: 0.092,
    },
    {
      key: 'detail', gridN: o.detailGridN, spacing: o.detailSpacing, seed: 13.0,
      inner: 0, innerFade: null, outer: detailOuter,
      geom: buildSeedPlumeAndWeedGeom(T), isDetail: true, tallness: 0.2, droopScale: 0.6, windAmp: 0.110,
    },
  ];

  const rings = ringDefs.map(def => {
    const placement = createRingGridPlacement(TSL, {
      gridN: def.gridN,
      spacing: def.spacing,
      innerRadius: def.inner,
      innerFade: def.innerFade,
      outerRadius: def.outer,
      uCamXZ,
      seed: def.seed,
    });
    const material = createGrassRingMaterial(T, TSL, common, {
      name: `${name}_${def.key.toUpperCase()}_TSL`,
      placement, heightTex, maskTex, uBounds, uBaseY, uTime, uWind, uSunDir, uDaylight,
      cloudUniforms, uWetness, uSnowCover, foliageInteraction, sampleTurfTear, uPalette, uSoil,
      isDetail: def.isDetail, tallness: def.tallness, droopScale: def.droopScale, windAmp: def.windAmp,
      heightScale, widthScale,
    });
    const count = def.gridN * def.gridN;
    const mesh = new T.InstancedMesh(def.geom, material, count);
    mesh.name = `${name}_${def.key}`;
    // Placement is entirely in the vertex shader; CPU bounds are meaningless
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    group.add(mesh);
    return {
      key: def.key, mesh, geom: def.geom, material, count,
      trisPerInstance: geomTriCount(def.geom),
      innerRadius: def.inner, outerRadius: def.outer, spacing: def.spacing,
    };
  });

  return {
    group,
    update(cameraPos) {
      if (cameraPos) uCamXZ.value.set(cameraPos.x, cameraPos.z);
    },
    getStats() {
      const ringStats = rings.map(r => ({
        name: r.key,
        instances: r.count,
        trisPerInstance: r.trisPerInstance,
        tris: r.count * r.trisPerInstance,
        innerRadius: r.innerRadius,
        outerRadius: r.outerRadius,
        spacing: r.spacing,
      }));
      return {
        drawCalls: rings.length,
        instances: ringStats.reduce((a, r) => a + r.instances, 0),
        residentTris: ringStats.reduce((a, r) => a + r.tris, 0),
        rings: ringStats,
      };
    },
    dispose() {
      for (const r of rings) {
        group.remove(r.mesh);
        r.geom.dispose();
        r.material.dispose();
        r.mesh.dispose?.();
      }
    },
  };
}
