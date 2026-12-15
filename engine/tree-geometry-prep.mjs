// Geometry Preparation Helpers for Sierra Hero Trees & Woodland Shrubs.
// Adapted from SamG-Coder/ProcThreeTree `src/leaf-wind.js`, `src/junction.js`,
// `src/bark-shader.js`, and `src/colliders.js` (MIT License; Copyright (c) 2026 SamG-Coder and contributors).

import { isStrictVTroughFanTopology, findVTroughStemIndex } from './tree-lod.mjs';

/**
 * Pack compact 4-byte (`Uint8Array`, normalized -> [0..1]) `aLeafWind` attribute per foliage vertex:
 *   - R (`x`): `stiff`   — 0 at woody stem attachment, 1 at flexible outer needle tip
 *   - G (`y`): `phase`   — per-bough deterministic phase [0..1) so neighboring boughs never lockstep
 *   - B (`z`): `flutter` — fine tip-flutter amplitude weighting
 *   - A (`w`): `height`  — normalized canopy height within tree [0..1]
 *
 * Explicitly validates 6-vertex V-trough GLB fans and 5-vertex procedural fallback sprigs so
 * stem attachment vertices stay strictly rigid (`stiff = 0`) and each sprig shares one phase.
 */
export function attachLeafWindAttribute(T, leafGeom, { seed = 1337 } = {}) {
  const posAttr = leafGeom?.attributes?.position;
  if (!posAttr || posAttr.count === 0) return null;
  if (posAttr.isInterleavedBufferAttribute || posAttr.normalized) return null;

  const vCount = posAttr.count;
  const pos = posAttr.array;
  const uvAttr = leafGeom.attributes.uv || null;
  const packed = new Uint8Array(vCount * 4);

  let minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < vCount; i++) {
    const y = pos[i * 3 + 1];
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const spanY = Math.max(0.5, maxY - minY);

  const hashUnit = (n) => {
    let x = ((n ^ seed) * 0x45d9f3b) >>> 0;
    x = (((x >>> 16) ^ x) * 0x45d9f3b) >>> 0;
    x = ((x >>> 16) ^ x) >>> 0;
    return (x & 0xffff) / 65536;
  };

  if (isStrictVTroughFanTopology(leafGeom)) {
    const fanCount = vCount / 6;
    for (let f = 0; f < fanCount; f++) {
      const base = f * 6;
      const stemLocal = findVTroughStemIndex(uvAttr, base);
      const sx = pos[(base + stemLocal) * 3 + 0];
      const sy = pos[(base + stemLocal) * 3 + 1];
      const sz = pos[(base + stemLocal) * 3 + 2];

      let maxD = 1e-4;
      const dists = new Float32Array(6);
      for (let lv = 0; lv < 6; lv++) {
        const d = Math.hypot(
          pos[(base + lv) * 3 + 0] - sx,
          pos[(base + lv) * 3 + 1] - sy,
          pos[(base + lv) * 3 + 2] - sz,
        );
        dists[lv] = d;
        if (d > maxD) maxD = d;
      }

      const phaseByte = Math.round(hashUnit(f * 31 + 7) * 255);
      const flutterScale = 0.65 + hashUnit(f * 53 + 19) * 0.35;

      for (let lv = 0; lv < 6; lv++) {
        const vi = base + lv;
        const stiff = lv === stemLocal ? 0.0 : Math.min(1.0, dists[lv] / maxD);
        const hNorm = Math.min(1.0, Math.max(0.0, (pos[vi * 3 + 1] - minY) / spanY));
        const flutter = stiff * stiff * flutterScale;
        const o = vi * 4;
        packed[o + 0] = Math.round(stiff * 255);
        packed[o + 1] = phaseByte;
        packed[o + 2] = Math.round(Math.min(1.0, flutter) * 255);
        packed[o + 3] = Math.round(hNorm * 255);
      }
    }
  } else if (vCount >= 5 && vCount % 5 === 0) {
    // 5-vertex procedural fallback sprigs: vertex 0 is the stem base, vertices 1..4 extend to tip
    const sprigCount = vCount / 5;
    for (let s = 0; s < sprigCount; s++) {
      const base = s * 5;
      const sx = pos[base * 3 + 0];
      const sy = pos[base * 3 + 1];
      const sz = pos[base * 3 + 2];
      let maxD = 1e-4;
      const dists = new Float32Array(5);
      for (let lv = 0; lv < 5; lv++) {
        const d = Math.hypot(
          pos[(base + lv) * 3 + 0] - sx,
          pos[(base + lv) * 3 + 1] - sy,
          pos[(base + lv) * 3 + 2] - sz,
        );
        dists[lv] = d;
        if (d > maxD) maxD = d;
      }
      const phaseByte = Math.round(hashUnit(s * 37 + 11) * 255);
      for (let lv = 0; lv < 5; lv++) {
        const vi = base + lv;
        const stiff = lv === 0 ? 0.0 : Math.min(1.0, dists[lv] / maxD);
        const hNorm = Math.min(1.0, Math.max(0.0, (pos[vi * 3 + 1] - minY) / spanY));
        const o = vi * 4;
        packed[o + 0] = Math.round(stiff * 255);
        packed[o + 1] = phaseByte;
        packed[o + 2] = Math.round(stiff * stiff * 220);
        packed[o + 3] = Math.round(hNorm * 255);
      }
    }
  } else {
    // Generic fallback: derive flexibility purely from normalized UV/height without per-vertex phase scatter
    for (let i = 0; i < vCount; i++) {
      const hNorm = Math.min(1.0, Math.max(0.0, (pos[i * 3 + 1] - minY) / spanY));
      const stiff = uvAttr ? Math.max(0.0, Math.min(1.0, 1.0 - uvAttr.getY(i))) : Math.min(1.0, hNorm);
      const cellId = Math.floor(pos[i * 3 + 0] * 0.5) * 73 + Math.floor(pos[i * 3 + 2] * 0.5) * 19;
      const o = i * 4;
      packed[o + 0] = Math.round(stiff * 255);
      packed[o + 1] = Math.round(hashUnit(cellId) * 255);
      packed[o + 2] = Math.round(stiff * stiff * 220);
      packed[o + 3] = Math.round(hNorm * 255);
    }
  }

  const attr = new T.BufferAttribute(packed, 4, true);
  leafGeom.setAttribute('aLeafWind', attr);
  return attr;
}

/**
 * Compute per-vertex `aYoungSkin` attribute in [0..1] for bark meshes:
 *   - 0.0 on the thick furrowed lower trunk
 *   - ramps smoothly toward 1.0 on slender high upper limbs & outer branch tips
 */
export function attachYoungSkinAttribute(T, trunkGeom, { treeHeightM = 20.0 } = {}) {
  const posAttr = trunkGeom?.attributes?.position;
  if (!posAttr || posAttr.count === 0) return null;
  if (posAttr.isInterleavedBufferAttribute || posAttr.normalized) return null;

  const vCount = posAttr.count;
  const pos = posAttr.array;
  const skin = new Float32Array(vCount);
  const invH = 1.0 / Math.max(2.0, treeHeightM);

  for (let i = 0; i < vCount; i++) {
    const x = pos[i * 3 + 0];
    const y = pos[i * 3 + 1];
    const z = pos[i * 3 + 2];
    const hT = Math.min(1.0, Math.max(0.0, y * invH));
    const r = Math.hypot(x, z);
    const branchOut = Math.min(1.0, Math.max(0.0, (r - 0.55) / 2.6));
    const upperCrown = Math.min(1.0, Math.max(0.0, (hT - 0.52) / 0.42));
    skin[i] = Math.min(1.0, Math.max(branchOut * 0.88, upperCrown * 0.92));
  }

  const attr = new T.BufferAttribute(skin, 1);
  trunkGeom.setAttribute('aYoungSkin', attr);
  return attr;
}

/**
 * Extract vertical/tilted trunk collision capsules (`{ ax, ay, az, bx, by, bz, radius }`)
 * from a tree's trunk mesh up to `maxColliderHeightM` (vehicle interaction zone).
 */
export function extractTrunkColliders(trunkGeom, {
  maxColliderHeightM = 5.5,
  slices = 3,
} = {}) {
  const posAttr = trunkGeom?.attributes?.position;
  if (!posAttr || posAttr.count === 0) return [];
  if (posAttr.isInterleavedBufferAttribute || posAttr.normalized) return [];

  const pos = posAttr.array;
  const vCount = posAttr.count;
  const sliceH = maxColliderHeightM / Math.max(1, slices);
  const centers = [];

  for (let s = 0; s < slices; s++) {
    const y0 = s * sliceH;
    const y1 = (s + 1) * sliceH;
    let sumX = 0, sumZ = 0, cnt = 0;
    for (let i = 0; i < vCount; i++) {
      const y = pos[i * 3 + 1];
      if (y < y0 || y > y1) continue;
      const x = pos[i * 3 + 0];
      const z = pos[i * 3 + 2];
      if (Math.hypot(x, z) > 1.6) continue;
      sumX += x; sumZ += z; cnt++;
    }
    if (!cnt) continue;
    const cx = sumX / cnt;
    const cz = sumZ / cnt;
    let sumR = 0;
    for (let i = 0; i < vCount; i++) {
      const y = pos[i * 3 + 1];
      if (y < y0 || y > y1) continue;
      const x = pos[i * 3 + 0];
      const z = pos[i * 3 + 2];
      if (Math.hypot(x, z) > 1.6) continue;
      sumR += Math.hypot(x - cx, z - cz);
    }
    const radius = Math.max(0.14, Math.min(1.1, sumR / cnt));
    centers.push({ x: cx, y: 0.5 * (y0 + y1), z: cz, radius });
  }

  const capsules = [];
  for (let i = 0; i < centers.length; i++) {
    const c = centers[i];
    const next = centers[i + 1];
    capsules.push({
      ax: c.x, ay: i === 0 ? 0.0 : c.y, az: c.z,
      bx: next ? next.x : c.x,
      by: next ? next.y : Math.min(maxColliderHeightM, c.y + sliceH * 0.5),
      bz: next ? next.z : c.z,
      radius: next ? Math.max(c.radius, next.radius) : c.radius,
    });
  }
  return capsules;
}

/**
 * Analytic branch-collar flare multiplier for procedural bark tubes (`t in [0..1]`).
 * Adapted from ProcThreeTree `src/junction.js`: smooth cubic flare near branch origin (`t < 0.28`).
 * Accepts either `(t, flareAmount)` (2 args) or `(t, parentRadius, childRadius)` (3 args).
 */
export function branchCollarFlare(t, flareOrParent = 0.35, childRadius = null) {
  if (t >= 0.28) return 1.0;
  const u = 1.0 - t / 0.28;
  const smooth = u * u * (3.0 - 2.0 * u);
  let amp;
  if (childRadius != null && childRadius > 1e-4) {
    const ratio = Math.min(2.2, Math.max(1.0, flareOrParent / childRadius));
    amp = Math.min(0.46, (ratio - 1.0) * 0.34);
  } else {
    amp = Math.min(0.55, Math.max(0.0, Number(flareOrParent) || 0));
  }
  return 1.0 + smooth * amp;
}
