// Runtime Geometry Optimizers for Sierra Woodland Trees & Props.
// Adapted from SamG-Coder/ProcThreeTree `src/lod.js` & `src/forest/meshlets.js` (MIT License;
// Copyright (c) 2026 SamG-Coder and contributors).
//
// 1. `sortGeometryMorton(geom, { groupTris })`: 3D 10-bit Morton Z-order spatial sorting of
//    triangle groups (e.g. `groupTris = 4` preserves complete 4-triangle bough fans without
//    shattering intra-fan vertex-cache locality!) while respecting multi-material `geom.groups`.
// 2. `buildAreaCompensatedLod1Foliage(T, leafGeom, opts)`: Strict V-trough fan validator +
//    golden-ratio quasi-random thinning with exact sqrt(1 / keepRatio) area compensation around
//    each fan's glTF `v ≈ 1` stem anchor.

/** Spread the low 10 bits of `v` with 2 zero bits between each bit (for 30-bit 3D Morton keys). */
export function spreadBits10(v) {
  let x = v & 0x3ff;
  x = (x | (x << 16)) & 0x030000ff;
  x = (x | (x << 8)) & 0x0300f00f;
  x = (x | (x << 4)) & 0x030c30c3;
  x = (x | (x << 2)) & 0x09249249;
  return x >>> 0;
}

/**
 * Reorder a BufferGeometry's index buffer along a 3D Morton Z-order space-filling curve.
 * Groups consecutive `groupTris` triangles together so multi-triangle primitives (such as 4-tri
 * bough fans) never get split apart, and never reorders across separate `geom.groups`.
 */
export function sortGeometryMorton(geom, { groupTris = 1 } = {}) {
  const posAttr = geom?.attributes?.position;
  const idxAttr = geom?.index;
  if (!posAttr || !idxAttr) return geom;

  const idx = idxAttr.array;
  const triCount = Math.floor(idx.length / 3);
  const gSize = Math.max(1, groupTris | 0);
  if (triCount < gSize * 4) return geom;

  // Never reorder across multi-material draw groups
  if (Array.isArray(geom.groups) && geom.groups.length > 1) return geom;

  const pArr = posAttr.array;
  const stride = posAttr.itemSize || 3;
  if (posAttr.isInterleavedBufferAttribute || posAttr.normalized) return geom;

  const groupCount = Math.floor(triCount / gSize);
  const remainderTris = triCount - groupCount * gSize;

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < posAttr.count; i++) {
    const o = i * stride;
    const x = pArr[o], y = pArr[o + 1], z = pArr[o + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }

  const invX = 1023 / Math.max(1e-5, maxX - minX);
  const invY = 1023 / Math.max(1e-5, maxY - minY);
  const invZ = 1023 / Math.max(1e-5, maxZ - minZ);

  const keys = new Uint32Array(groupCount);
  const order = new Uint32Array(groupCount);
  const invVerts = 1 / (gSize * 3);

  for (let g = 0; g < groupCount; g++) {
    order[g] = g;
    let cx = 0, cy = 0, cz = 0;
    const base = g * gSize * 3;
    for (let k = 0; k < gSize * 3; k++) {
      const o = idx[base + k] * stride;
      cx += pArr[o];
      cy += pArr[o + 1];
      cz += pArr[o + 2];
    }
    cx *= invVerts; cy *= invVerts; cz *= invVerts;
    const qx = Math.min(1023, Math.max(0, Math.round((cx - minX) * invX)));
    const qy = Math.min(1023, Math.max(0, Math.round((cy - minY) * invY)));
    const qz = Math.min(1023, Math.max(0, Math.round((cz - minZ) * invZ)));
    keys[g] = (spreadBits10(qx) | (spreadBits10(qy) << 1) | (spreadBits10(qz) << 2)) >>> 0;
  }

  order.sort((a, b) => keys[a] - keys[b]);

  const sorted = new idx.constructor(idx.length);
  const groupIdxLen = gSize * 3;
  for (let g = 0; g < groupCount; g++) {
    const src = order[g] * groupIdxLen;
    const dst = g * groupIdxLen;
    for (let k = 0; k < groupIdxLen; k++) sorted[dst + k] = idx[src + k];
  }
  if (remainderTris > 0) {
    const tailStart = groupCount * groupIdxLen;
    for (let k = tailStart; k < idx.length; k++) sorted[k] = idx[k];
  }

  idxAttr.array.set(sorted);
  idxAttr.needsUpdate = true;
  return geom;
}

/**
 * Strictly verify that `geom` follows the 6-vertex / 4-triangle V-trough bough fan topology:
 * every fan `f`'s 12 indices must fall exclusively inside its own `[f*6 .. f*6+5]` block.
 */
export function isStrictVTroughFanTopology(geom) {
  const posAttr = geom?.attributes?.position;
  const idxAttr = geom?.index;
  if (!posAttr || !idxAttr) return false;
  if (posAttr.isInterleavedBufferAttribute || posAttr.normalized) return false;
  const vCount = posAttr.count;
  const idx = idxAttr.array;
  const triCount = Math.floor(idx.length / 3);
  if (vCount < 12 || vCount % 6 !== 0) return false;
  const fanCount = vCount / 6;
  if (triCount !== fanCount * 4) return false;

  for (let f = 0; f < fanCount; f++) {
    const vMin = f * 6;
    const vMax = vMin + 5;
    const iBase = f * 12;
    for (let k = 0; k < 12; k++) {
      const vi = idx[iBase + k];
      if (vi < vMin || vi > vMax) return false;
    }
  }
  return true;
}

/**
 * Pick the explicit stem attachment vertex (`u ≈ 0.5, v ≈ 1.0` in glTF top-left UV convention)
 * inside a 6-vertex V-trough fan without relying on vertex ordering to break stem-vs-tip ties.
 */
export function findVTroughStemIndex(uvAttr, vBase) {
  if (!uvAttr || uvAttr.isInterleavedBufferAttribute) return 0;
  let bestLocal = 0;
  let bestScore = -Infinity;
  for (let lv = 0; lv < 6; lv++) {
    const u = uvAttr.getX(vBase + lv);
    const v = uvAttr.getY(vBase + lv);
    // Explicitly prefer stem at v ≈ 1.0 over tip at v ≈ 0.0, centered near u ≈ 0.5
    const centerBonus = 1.0 - Math.min(1.0, Math.abs(u - 0.5) * 2.0);
    const score = v * 2.5 + centerBonus;
    if (score > bestScore) {
      bestScore = score;
      bestLocal = lv;
    }
  }
  return bestLocal;
}

/**
 * Build an area-compensated LOD1 foliage BufferGeometry from a validated 6-vertex / 4-triangle
 * V-trough bough-fan mesh. Thins bough fans using golden-ratio quasi-random selection (`frac(i * phi)`)
 * and enlarges surviving fans around their explicit stem anchor by `min(maxScale, sqrt(1 / keepRatio))`.
 */
export function buildAreaCompensatedLod1Foliage(T, leafGeom, {
  keepRatio = 0.44,
  maxScale = 1.52,
} = {}) {
  if (!isStrictVTroughFanTopology(leafGeom)) return null;

  const posAttr = leafGeom.attributes.position;
  const idxAttr = leafGeom.index;
  const vCount = posAttr.count;
  const fanCount = vCount / 6;

  const ratio = Math.min(0.95, Math.max(0.22, keepRatio));
  const areaScale = Math.min(maxScale, Math.sqrt(1.0 / ratio));

  // Deterministic golden-ratio quasi-random subset (ProcThreeTree `lod.js:126` — uniform angular coverage!)
  const PHI = 0.6180339887498949;
  const keptFans = [];
  for (let f = 0; f < fanCount; f++) {
    const u = (f * PHI) % 1.0;
    if (u < ratio) keptFans.push(f);
  }
  if (keptFans.length < 4 || keptFans.length >= fanCount) return null;

  const newVCount = keptFans.length * 6;
  const newICount = keptFans.length * 12;
  const outGeom = new T.BufferGeometry();

  const srcPos = posAttr.array;
  const srcUv = leafGeom.attributes.uv || null;
  const outPos = new Float32Array(newVCount * 3);

  const extraAttrs = [];
  for (const [key, attr] of Object.entries(leafGeom.attributes)) {
    if (key === 'position') continue;
    if (attr.isInterleavedBufferAttribute) continue;
    const itemSize = attr.itemSize;
    const outArr = new attr.array.constructor(newVCount * itemSize);
    extraAttrs.push({ key, src: attr.array, dst: outArr, itemSize, normalized: !!attr.normalized });
  }

  const srcIdx = idxAttr.array;
  const OutIdxCtor = newVCount <= 65535 ? Uint16Array : Uint32Array;
  const outIdx = new OutIdxCtor(newICount);

  for (let k = 0; k < keptFans.length; k++) {
    const f = keptFans[k];
    const srcVBase = f * 6;
    const dstVBase = k * 6;

    const stemLocal = findVTroughStemIndex(srcUv, srcVBase);
    const sx = srcPos[(srcVBase + stemLocal) * 3 + 0];
    const sy = srcPos[(srcVBase + stemLocal) * 3 + 1];
    const sz = srcPos[(srcVBase + stemLocal) * 3 + 2];

    for (let lv = 0; lv < 6; lv++) {
      const si = (srcVBase + lv) * 3;
      const di = (dstVBase + lv) * 3;
      outPos[di + 0] = sx + (srcPos[si + 0] - sx) * areaScale;
      outPos[di + 1] = sy + (srcPos[si + 1] - sy) * areaScale;
      outPos[di + 2] = sz + (srcPos[si + 2] - sz) * areaScale;

      for (let a = 0; a < extraAttrs.length; a++) {
        const ea = extraAttrs[a];
        const sOff = (srcVBase + lv) * ea.itemSize;
        const dOff = (dstVBase + lv) * ea.itemSize;
        for (let c = 0; c < ea.itemSize; c++) ea.dst[dOff + c] = ea.src[sOff + c];
      }
    }

    const srcIBase = f * 12;
    const dstIBase = k * 12;
    for (let j = 0; j < 12; j++) {
      outIdx[dstIBase + j] = dstVBase + (srcIdx[srcIBase + j] - srcVBase);
    }
  }

  outGeom.setAttribute('position', new T.BufferAttribute(outPos, 3));
  for (const ea of extraAttrs) {
    outGeom.setAttribute(ea.key, new T.BufferAttribute(ea.dst, ea.itemSize, ea.normalized));
  }
  outGeom.setIndex(new T.BufferAttribute(outIdx, 1));
  outGeom.computeBoundingBox();
  outGeom.computeBoundingSphere();
  return outGeom;
}
