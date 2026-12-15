// 3-Tier Unified LOD0/LOD1/LOD2 Forest: 6-Species Blender Hero 3D Sierra Nevada Trees
// Pure Three.js r187 WebGPU + TSL (6 species loaded 1:1 from `web/hero-sierra-trees.glb`!).
//
// Species parity 1:1 with 4K Cycles RTX OptiX Octahedral Impostor Atlases (`impostor_meta.json`):
//   0. `oak`         — Full-canopy California Black Oak (`sierra_oak_bough_alb.webp`)
//   1. `pine`        — Towering Sierra Ponderosa Pine (`sierra_pine_bough_alb.webp`)
//   2. `cedar`       — Full-skirt Sierra Incense Cedar (`sierra_cedar_bough_alb.webp`)
//   3. `pine_wide`   — Old-growth Broad Ponderosa / Sugar Pine (`pine_branch_albedo.webp`)
//   4. `douglas_fir` — Alpine Douglas Fir / Blue Spruce Spire (`bald_cypress_albedo.webp`)
//   5. `golden_oak`  — Sunlit Sierra Foothill Golden Valley Oak (`oak_branch_albedo.webp`)
//
// Features exact complementary Interleaved Gradient Noise (IGN) screen-door LOD0 fade-out
// across `lodFadeStart..lodFadeEnd` (default 135..195 m) handing off cleanly to matching 8-strip
// octahedral impostors — zero popping, zero close-up billboards, zero distant 3D waste!

import { bakeCanopyVisibility } from './canopy-visibility.mjs';
import { mulberry32, createTslCommon } from './tsl-common.mjs';
import { buildAreaCompensatedLod1Foliage } from './tree-lod.mjs';
import {
  attachLeafWindAttribute,
  attachYoungSkinAttribute,
  extractTrunkColliders,
  branchCollarFlare,
} from './tree-geometry-prep.mjs';

function norm3(x, y, z) {
  const l = 1 / Math.max(1e-6, Math.hypot(x, y, z));
  return [x * l, y * l, z * l];
}

function createMeshBuilder() {
  return { pos: [], nrm: [], uv: [], col: [], flex: [], idx: [], v: 0 };
}

function pushVert(b, p, n, uv, col, flex = 0) {
  b.pos.push(p[0], p[1], p[2]);
  b.nrm.push(n[0], n[1], n[2]);
  b.uv.push(uv[0], uv[1]);
  b.col.push(col[0], col[1], col[2]);
  b.flex.push(flex);
  return b.v++;
}

function finishBuilder(T, b, name) {
  const g = new T.BufferGeometry();
  g.name = name;
  g.setAttribute('position', new T.Float32BufferAttribute(b.pos, 3));
  g.setAttribute('normal', new T.Float32BufferAttribute(b.nrm, 3));
  g.setAttribute('uv', new T.Float32BufferAttribute(b.uv, 2));
  g.setAttribute('color', new T.Float32BufferAttribute(b.col, 3));
  g.setAttribute('aFlex', new T.Float32BufferAttribute(b.flex, 1));
  g.setIndex(b.idx);
  g.computeBoundingSphere?.();
  return g;
}

/** Add a tapered segmented bark tube along a 3D spine path `pts = [{p:[x,y,z], r}]` with optional flared collar.
 * Used only by procedural fallback trees (production `hero-sierra-trees.glb` bakes collars offline in Blender). */
function addBarkTube(b, rawPts, sides = 7, uvTileV = 1.6, baseAo = 0.52, collarFlare = 0.0) {
  // Insert a proximal ring at t ≈ 0.14 on coarse 3-point branches so `branchCollarFlare` traces a smooth cubic flare
  let pts = rawPts;
  if (collarFlare > 0 && rawPts.length === 3) {
    const p0 = rawPts[0], p1 = rawPts[1];
    const mid = {
      p: [
        p0.p[0] + (p1.p[0] - p0.p[0]) * 0.28,
        p0.p[1] + (p1.p[1] - p0.p[1]) * 0.28,
        p0.p[2] + (p1.p[2] - p0.p[2]) * 0.28,
      ],
      r: p0.r + (p1.r - p0.r) * 0.28,
    };
    pts = [p0, mid, p1, rawPts[2]];
  }
  const rings = [];
  let accumLen = 0;
  for (let i = 0; i < pts.length; i++) {
    const cur = pts[i].p;
    const frac = i / Math.max(1, pts.length - 1);
    const r = pts[i].r * (collarFlare > 0 ? branchCollarFlare(frac, collarFlare) : 1.0);
    if (i > 0) {
      const prev = pts[i - 1].p;
      accumLen += Math.hypot(cur[0] - prev[0], cur[1] - prev[1], cur[2] - prev[2]);
    }
    const pPrev = pts[Math.max(0, i - 1)].p;
    const pNext = pts[Math.min(pts.length - 1, i + 1)].p;
    const t = norm3(pNext[0] - pPrev[0], pNext[1] - pPrev[1], pNext[2] - pPrev[2]);
    const ref = Math.abs(t[1]) < 0.92 ? [0, 1, 0] : [1, 0, 0];
    const rx = t[1] * ref[2] - t[2] * ref[1];
    const ry = t[2] * ref[0] - t[0] * ref[2];
    const rz = t[0] * ref[1] - t[1] * ref[0];
    const right = norm3(rx, ry, rz);
    const fwd = norm3(
      t[1] * right[2] - t[2] * right[1],
      t[2] * right[0] - t[0] * right[2],
      t[0] * right[1] - t[1] * right[0],
    );
    const ring = [];
    const ao = baseAo + (1.0 - baseAo) * Math.min(1, frac * 1.4);
    for (let s = 0; s <= sides; s++) {
      const ang = (s / sides) * Math.PI * 2;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const nx = right[0] * ca + fwd[0] * sa;
      const ny = right[1] * ca + fwd[1] * sa;
      const nz = right[2] * ca + fwd[2] * sa;
      const px = cur[0] + nx * r;
      const py = cur[1] + ny * r;
      const pz = cur[2] + nz * r;
      ring.push(pushVert(b, [px, py, pz], [nx, ny, nz], [(s / sides) * 2.0, accumLen * uvTileV], [ao, ao, ao]));
    }
    rings.push(ring);
  }
  for (let i = 0; i < rings.length - 1; i++) {
    const r0 = rings[i];
    const r1 = rings[i + 1];
    for (let s = 0; s < sides; s++) {
      const a = r0[s], c = r0[s + 1], d = r1[s], e = r1[s + 1];
      b.idx.push(a, c, e, a, e, d);
    }
  }
}

/** Add a gently cupped 3D botanical foliage bough card with optional roll angle (fallback procedural builder). */
function addCuppedSprig(b, { center, dir, width, length, droop = 0.22, roll = 0.0, crownCenter, tint }) {
  const d = norm3(dir[0], dir[1], dir[2]);
  const upRef = Math.abs(d[1]) < 0.92 ? [0, 1, 0] : [1, 0, 0];
  const rawSide = norm3(
    d[1] * upRef[2] - d[2] * upRef[1],
    d[2] * upRef[0] - d[0] * upRef[2],
    d[0] * upRef[1] - d[1] * upRef[0],
  );
  const rawUp = norm3(
    rawSide[1] * d[2] - rawSide[2] * d[1],
    rawSide[2] * d[0] - rawSide[0] * d[2],
    rawSide[0] * d[1] - rawSide[1] * d[0],
  );
  const cr = Math.cos(roll), sr = Math.sin(roll);
  const side = [
    rawSide[0] * cr + rawUp[0] * sr,
    rawSide[1] * cr + rawUp[1] * sr,
    rawSide[2] * cr + rawUp[2] * sr,
  ];
  const up = [
    rawUp[0] * cr - rawSide[0] * sr,
    rawUp[1] * cr - rawSide[1] * sr,
    rawUp[2] * cr - rawSide[2] * sr,
  ];
  const outN = norm3(
    (center[0] + d[0] * length * 0.5) - crownCenter[0],
    ((center[1] + d[1] * length * 0.5) - crownCenter[1]) * 0.8 + 1.6,
    (center[2] + d[2] * length * 0.5) - crownCenter[2],
  );
  const radFromTrunk = Math.hypot(center[0] + d[0] * length * 0.45, center[2] + d[2] * length * 0.45);
  const aoCore = Math.max(0.24, Math.min(1.08, 0.25 + radFromTrunk * 0.24));
  tint = [tint[0] * aoCore, tint[1] * aoCore, tint[2] * aoCore];
  const hw = width * 0.5;
  const cup = width * 0.14;

  const pBase = [center[0], center[1], center[2]];
  const pMid = [
    center[0] + d[0] * length * 0.5 + up[0] * cup,
    center[1] + d[1] * length * 0.5 + up[1] * cup,
    center[2] + d[2] * length * 0.5 + up[2] * cup,
  ];
  const pLeft = [
    pMid[0] - side[0] * hw - up[0] * cup * 1.1,
    pMid[1] - side[1] * hw - up[1] * cup * 1.1,
    pMid[2] - side[2] * hw - up[2] * cup * 1.1,
  ];
  const pRight = [
    pMid[0] + side[0] * hw - up[0] * cup * 1.1,
    pMid[1] + side[1] * hw - up[1] * cup * 1.1,
    pMid[2] + side[2] * hw - up[2] * cup * 1.1,
  ];
  const pTip = [
    center[0] + d[0] * length - up[0] * droop * length,
    center[1] + d[1] * length - up[1] * droop * length,
    center[2] + d[2] * length - up[2] * droop * length,
  ];

  const cBase = [tint[0] * 0.56, tint[1] * 0.56, tint[2] * 0.56];
  const cMid = [tint[0] * 0.90, tint[1] * 0.90, tint[2] * 0.90];
  const cTip = [tint[0] * 1.12, tint[1] * 1.12, tint[2] * 1.12];

  const fBase = Math.max(0, Math.min(1, pBase[1] / 14.5));
  const fMid = Math.max(0, Math.min(1, pMid[1] / 14.5));
  const fTip = Math.max(0, Math.min(1, pTip[1] / 14.5));
  const iB = pushVert(b, pBase, outN, [0.5, 0.04], cBase, fBase * 0.65);
  const iL = pushVert(b, pLeft, norm3(outN[0] - side[0] * 0.3, outN[1], outN[2] - side[2] * 0.3), [0.04, 0.50], cMid, fMid * 0.85);
  const iC = pushVert(b, pMid, norm3(outN[0], outN[1] + 0.25, outN[2]), [0.5, 0.50], cMid, fMid * 0.85);
  const iR = pushVert(b, pRight, norm3(outN[0] + side[0] * 0.3, outN[1], outN[2] + side[2] * 0.3), [0.96, 0.50], cMid, fMid * 0.85);
  const iT = pushVert(b, pTip, norm3(outN[0], outN[1] + 0.15, outN[2]), [0.5, 0.98], cTip, fTip);

  b.idx.push(iB, iL, iC, iB, iC, iR, iL, iT, iC, iC, iT, iR);
}

/** Fallback procedural Hero 3D Sierra Ponderosa Pine (used only if `hero-sierra-trees.glb` is unavailable). */
export function buildHeroPonderosaPineGeoms(T, { seed = 404 } = {}) {
  const rand = mulberry32(seed);
  const trunk = createMeshBuilder();
  const leaves = createMeshBuilder();
  const H = 18.0;
  const spine = [];
  const leanX = (rand() - 0.5) * 0.45;
  const leanZ = (rand() - 0.5) * 0.45;
  const segs = 9;
  for (let i = 0; i <= segs; i++) {
    const f = i / segs;
    const flare = f < 0.12 ? (1 - f / 0.12) * 0.22 : 0;
    const r = 0.44 * Math.pow(1 - f * 0.86, 0.82) + flare;
    spine.push({
      p: [leanX * f * f + Math.sin(f * 3.1) * 0.08, f * H, leanZ * f * f + Math.cos(f * 2.7) * 0.06],
      r,
    });
  }
  addBarkTube(trunk, spine, 8, 0.45, 0.42);
  const crownCenter = [leanX * 0.6, H * 0.64, leanZ * 0.6];
  const tiers = 11;
  for (let t = 0; t < tiers; t++) {
    const f = 0.24 + (t / (tiers - 1)) * 0.72;
    const y = f * H;
    const tx = leanX * f * f;
    const tz = leanZ * f * f;
    const tierRadius = (1.0 - Math.pow((f - 0.22) / 0.80, 1.22)) * 3.65 + 0.55;
    const nBranches = t < 5 ? 5 : t < 9 ? 4 : 3;
    for (let k = 0; k < nBranches; k++) {
      const ang = (k / nBranches) * Math.PI * 2 + t * 1.15 + (rand() - 0.5) * 0.36;
      const bx = Math.cos(ang), bz = Math.sin(ang);
      const bLen = tierRadius * (0.78 + rand() * 0.34);
      if (t % 2 === 0 || t < 4) {
        addBarkTube(trunk, [
          { p: [tx, y, tz], r: 0.105 * (1 - f * 0.55) },
          { p: [tx + bx * bLen * 0.55, y - bLen * 0.14, tz + bz * bLen * 0.55], r: 0.048 * (1 - f * 0.55) },
          { p: [tx + bx * bLen * 0.88, y - bLen * 0.06, tz + bz * bLen * 0.88], r: 0.022 },
        ], 4, 0.8, 0.45, 0.48);
      }
      const tintJ = 0.86 + rand() * 0.24;
      const tint = [0.82 * tintJ, 0.94 * tintJ, 0.86 * tintJ];
      for (const sFrac of [0.28, 0.76]) {
        const cx = tx + bx * bLen * sFrac;
        const cy = y - bLen * 0.11 * sFrac + (rand() - 0.5) * 0.30;
        const cz = tz + bz * bLen * sFrac;
        const cardL = (2.15 + (1 - f * 0.50) * 1.25);
        const cardW = cardL * 0.92;
        addCuppedSprig(leaves, {
          center: [cx, cy, cz],
          dir: [bx, -0.26 + f * 0.30, bz],
          width: cardW, length: cardL, droop: 0.32,
          roll: (k % 2 === 0 ? 0.62 : -0.62) + (rand() - 0.5) * 0.25,
          crownCenter, tint,
        });
        const sa = ang + (k % 2 === 0 ? 0.45 : -0.45);
        addCuppedSprig(leaves, {
          center: [cx, cy + 0.22, cz],
          dir: [Math.cos(sa), -0.14 + f * 0.36, Math.sin(sa)],
          width: cardW * 0.94, length: cardL * 0.92, droop: 0.28,
          roll: (k % 2 === 0 ? -1.22 : 1.22) + (rand() - 0.5) * 0.24,
          crownCenter, tint,
        });
      }
    }
  }
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2 + 0.3;
    addCuppedSprig(leaves, {
      center: [leanX, H * 0.92 + (k % 2) * 0.35, leanZ],
      dir: [Math.cos(a) * 0.32, 0.94, Math.sin(a) * 0.32],
      width: 1.45, length: 2.15, droop: 0.10,
      roll: (k % 2 === 0 ? 0.78 : -0.78),
      crownCenter, tint: [0.86, 0.96, 0.88],
    });
  }
  return {
    trunkGeom: finishBuilder(T, trunk, 'HERO_PINE_TRUNK'),
    leafGeom: finishBuilder(T, leaves, 'HERO_PINE_FOLIAGE'),
  };
}

/** Fallback procedural Hero 3D California Black Oak (used only if `hero-sierra-trees.glb` is unavailable). */
export function buildHeroBlackOakGeoms(T, { seed = 505 } = {}) {
  const rand = mulberry32(seed);
  const trunk = createMeshBuilder();
  const leaves = createMeshBuilder();
  const forkY = 3.2;
  addBarkTube(trunk, [
    { p: [0, 0, 0], r: 0.56 },
    { p: [0.06, 1.4, -0.05], r: 0.40 },
    { p: [0.12, forkY, 0.04], r: 0.34 },
  ], 8, 0.55, 0.40);
  const crownCenter = [0.0, 7.2, 0.0];
  const nBoughs = 5;
  for (let b = 0; b < nBoughs; b++) {
    const ang = (b / nBoughs) * Math.PI * 2 + (rand() - 0.5) * 0.45;
    const dx = Math.cos(ang), dz = Math.sin(ang);
    const reach = 3.2 + rand() * 1.6;
    const topY = 7.4 + rand() * 2.6;
    const mid = [dx * reach * 0.55, forkY + (topY - forkY) * 0.58, dz * reach * 0.55];
    const tip = [dx * reach, topY, dz * reach];
    addBarkTube(trunk, [
      { p: [0.12, forkY - 0.1, 0.04], r: 0.24 },
      { p: mid, r: 0.14 },
      { p: tip, r: 0.06 },
    ], 6, 0.7, 0.55, 0.55);
    for (let k = 0; k < 7; k++) {
      const a2 = ang + (rand() - 0.5) * 2.2;
      const frac = 0.45 + rand() * 0.65;
      const cx = dx * reach * frac + (rand() - 0.5) * 1.4;
      const cy = forkY + (topY - forkY) * (0.48 + rand() * 0.62) + (rand() - 0.5) * 0.9;
      const cz = dz * reach * frac + (rand() - 0.5) * 1.4;
      const tintJ = 0.86 + rand() * 0.28;
      const tint = [0.94 * tintJ, 0.96 * tintJ, 0.80 * tintJ];
      addCuppedSprig(leaves, {
        center: [cx, cy, cz],
        dir: [Math.cos(a2), 0.25 + rand() * 0.45, Math.sin(a2)],
        width: 2.25 + rand() * 0.95, length: 2.55 + rand() * 1.05, droop: 0.22,
        crownCenter, tint,
      });
    }
  }
  for (let k = 0; k < 10; k++) {
    const a = (k / 10) * Math.PI * 2 + rand() * 0.5;
    addCuppedSprig(leaves, {
      center: [Math.cos(a) * 1.1, 8.2 + rand() * 1.6, Math.sin(a) * 1.1],
      dir: [Math.cos(a) * 0.65, 0.75, Math.sin(a) * 0.65],
      width: 2.8, length: 3.0, droop: 0.18,
      crownCenter, tint: [0.98, 1.00, 0.82],
    });
  }
  return {
    trunkGeom: finishBuilder(T, trunk, 'HERO_OAK_TRUNK'),
    leafGeom: finishBuilder(T, leaves, 'HERO_OAK_FOLIAGE'),
  };
}

/**
 * Create the 6-species Blender 3D Hero Tree Ring (`LOD0`) framing the catch fence & paddock.
 * Loads exact 1:1 Blender meshes from `hero-sierra-trees.glb` matching our 6-species 4K Cycles
 * Octahedral Impostor Atlases, with complementary IGN screen-door LOD0 fade-out (`135..195 m`)!
 */
export function createHeroTreesGpu(T, TSL, group, {
  placements = [],
  heroTreesScene = null,
  cloudUniforms = null,
  loadTex,
  uTime,
  uTreeWind = TSL.vec4(0),
  uSunDir,
  uDaylight,
  uWetness,
  uSnowCover,
  cloudShade,
  applyWet,
  lodFadeStart = 135.0,
  lodFadeEnd = 195.0,
  track = obj => obj,
}) {
  const {
    float, vec2, vec3, vec4, uniform, attribute, uv, texture, normalMap,
    positionLocal, positionWorld, cameraPosition, normalWorld, frontFacing,
    screenCoordinate, floor, fract, dFdx, dFdy, If, Fn, struct,
    sin, cos, exp, sqrt, dot, length, max, abs, cross, select, clamp, mix, smoothstep, pow, normalize,
  } = TSL;

  const { treeWindOffset, canopyLight } = createTslCommon(TSL);
  const SNOW_COL = vec3(0.88, 0.89, 0.90);

  // Wave P4 (ProcThreeTree `skin-motion.js:249` damped spring impact shudder):
  // 4-slot active crash-impact ring buffer with CPU-precomputed `exp(-4*age) * cos(9*age)` decay!
  // Zero `exp()`/`cos()` in the vertex shader, bypassed completely when idle (`uAnyImpactActive < 0.5`),
  // and excluded from shadow passes so transient crash shudder never bakes into static Cascade 1!
  const IMPACT_SLOTS = 4;
  const makeVec4 = (x, y, z, w) => (
    typeof T.Vector4 === 'function'
      ? new T.Vector4(x, y, z, w)
      : { x, y, z, w, set(nx, ny, nz, nw) { this.x = nx; this.y = ny; this.z = nz; this.w = nw; return this; } }
  );
  const impactSlots = Array.from({ length: IMPACT_SLOTS }, () => ({
    active: false, wx: 0, wz: 0, dirX: 1, dirZ: 0, amp: 0, radius: 26, startTime: -999,
  }));
  // uImpPos[s] = (wx, wz, radius, activeFlag), uImpPulse[s] = (dirX * pulse, dirZ * pulse, 0, 0)
  const uImpPos = Array.from({ length: IMPACT_SLOTS }, () => uniform(makeVec4(0, 0, 1, 0)));
  const uImpPulse = Array.from({ length: IMPACT_SLOTS }, () => uniform(makeVec4(0, 0, 0, 0)));
  const uAnyImpactActive = uniform(0.0);
  let nextImpactSlot = 0;
  let lastImpactEvalTime = 0;

  function syncImpactUniforms(nowTime) {
    let anyActive = false;
    for (let s = 0; s < IMPACT_SLOTS; s++) {
      const slot = impactSlots[s];
      if (!slot.active) {
        uImpPos[s].value.set(0, 0, 1, 0);
        uImpPulse[s].value.set(0, 0, 0, 0);
        continue;
      }
      const age = nowTime - slot.startTime;
      if (!Number.isFinite(age) || age < 0 || age >= 2.2) {
        slot.active = false;
        uImpPos[s].value.set(0, 0, 1, 0);
        uImpPulse[s].value.set(0, 0, 0, 0);
        continue;
      }
      const fade = age <= 1.6 ? 1.0 : Math.max(0.0, 1.0 - (age - 1.6) / 0.6);
      const pulse = Math.exp(-4.0 * age) * Math.cos(9.0 * age) * slot.amp * fade;
      uImpPos[s].value.set(slot.wx, slot.wz, slot.radius, 1.0);
      uImpPulse[s].value.set(slot.dirX * pulse, slot.dirZ * pulse, 0, 0);
      anyActive = true;
    }
    uAnyImpactActive.value = anyActive ? 1.0 : 0.0;
  }

  function clearImpacts() {
    for (let s = 0; s < IMPACT_SLOTS; s++) {
      impactSlots[s].active = false;
      uImpPos[s].value.set(0, 0, 1, 0);
      uImpPulse[s].value.set(0, 0, 0, 0);
    }
    uAnyImpactActive.value = 0.0;
  }

  // Decouple Tier B LOD distance & dither from `cameraPosition` so Cascade 1's `farLight`
  // (~175..230 m from origin) NEVER vertex-culls (`y = -9999`) or dithers Tier B forest shadows!
  const uMainCameraPos = uniform(new T.Vector3(0, 10, 0));
  const uHasMainCam = uniform(0.0);
  // Dynamic frustum-ranked near-3D promotion scale (shared 1:1 with octahedral impostors for exact IGN parity!)
  const uLodRangeScale = uniform(1.0);
  const lodSpanM = Math.max(1.0, lodFadeEnd - lodFadeStart);

  // Detects shadow-light camera passes (nearLight >= 45 m away, farLight 175..230 m away) vs main/reflector views
  const evalIsShadowCamera = () => select(
    uHasMainCam.greaterThan(0.5),
    length(cameraPosition.sub(uMainCameraPos)).greaterThan(float(28.0)),
    length(cameraPosition).greaterThan(float(155.0)),
  );

  // Main-camera reference position for LOD0 fade/cull (falls back to `cameraPosition` before first update,
  // unless `cameraPosition` is a distant shadow light at boot -> uses arena center `(0, 10, 0)`).
  const evalEffCamPos = () => select(
    uHasMainCam.greaterThan(0.5),
    uMainCameraPos,
    select(length(cameraPosition).greaterThan(float(155.0)), uMainCameraPos, cameraPosition),
  );

  // Jorge Jimenez Interleaved Gradient Noise (IGN) in [0..1): complementary to octahedral LOD1 fade-in!
  const evalIgn = () => {
    const px = floor(screenCoordinate.xy);
    return fract(float(52.9829189).mul(fract(dot(px, vec2(0.06711056, 0.00583715)))));
  };

  // Per-instance Tier B / B2 LOD0 visibility fraction in [0..1] across `[effLodMin .. effLodMin + effLodSpan]`.
  // `windOrigin.w` holds per-instance `lodMin` (0.0 = Tier A always 3D; >0.5 = Tier B / promoted hillside twin!).
  const evalLod0RawKeep = (windOrigin) => {
    if (!(lodFadeEnd > lodFadeStart && lodFadeStart > 0)) return float(1.0);
    const effCam = evalEffCamPos();
    const treeCamDist = length(vec2(effCam.x.sub(windOrigin.x), effCam.z.sub(windOrigin.y)));
    const effMin = windOrigin.w.mul(uLodRangeScale);
    const effSpan = float(lodSpanM).mul(uLodRangeScale);
    const keepT = float(1.0).sub(smoothstep(0.0, 1.0, treeCamDist.sub(effMin).div(max(float(1.0), effSpan))));
    const useLod = smoothstep(0.5, 1.5, windOrigin.w);
    return select(evalIsShadowCamera(), float(1.0), mix(float(1.0), keepT, useLod));
  };

  // Stochastic IGN visibility test cleanly separated from botanical alpha cutoff (`0.29`)
  // so Tier B/B2 3D trunks, leaves, and octahedral LOD1 twins partition screen pixels symmetrically!
  const evalLod0Mask = (windOrigin) => {
    const rawKeep = evalLod0RawKeep(windOrigin);
    return rawKeep.greaterThan(evalIgn());
  };

  // Shared physical cantilever trunk-and-crown wind sway + CPU-decayed Wave P4 impact shudder
  // (applied 1:1 to BOTH 3D trunks AND 3D leaves; skipped in shadow passes & when idle!)
  const evalTreeCantileverSway = (windOrigin, hFlex) => {
    const flex = hFlex.mul(hFlex);
    const treeWind = treeWindOffset(vec2(windOrigin.x, windOrigin.y), uTime, uTreeWind);
    let wShiftX = treeWind.x.mul(flex);
    let wShiftZ = treeWind.y.mul(flex);
    if (typeof If === 'function' && typeof Fn === 'function') {
      const impDisp = Fn(() => {
        const acc = vec2(0.0, 0.0).toVar();
        If(uAnyImpactActive.greaterThan(float(0.5)).and(evalIsShadowCamera().not()), () => {
          for (let s = 0; s < IMPACT_SLOTS; s++) {
            const ip = uImpPos[s];
            const iv = uImpPulse[s];
            If(ip.w.greaterThan(float(0.5)), () => {
              const dist = length(vec2(windOrigin.x.sub(ip.x), windOrigin.y.sub(ip.y)));
              const falloff = float(1.0).sub(smoothstep(0.0, max(float(1.0), ip.z), dist));
              acc.addAssign(vec2(iv.x, iv.y).mul(falloff.mul(flex)));
            });
          }
        });
        return acc;
      })();
      wShiftX = wShiftX.add(impDisp.x);
      wShiftZ = wShiftZ.add(impDisp.y);
    }
    const arcDrop = clamp(wShiftX.mul(wShiftX).add(wShiftZ.mul(wShiftZ)).mul(0.09), 0.0, 0.20);
    return vec3(wShiftX, arcDrop.negate(), wShiftZ);
  };

  let barkStructSeq = 0;
  const makeBarkMat = (name, folder, tint, treeHeightM = 22.0) => {
    const alb = loadTex(`textures/${folder}/${folder}_albedo_1k.jpg`, true);
    const nrm = loadTex(`textures/${folder}/${folder}_normal_gl_1k.webp`, false);
    const orm = loadTex(`textures/${folder}/${folder}_orm_1k.jpg`, false);
    // Solid opaque bark with clean complementary IGN `maskNode` dissolve on twin trunks (zero A2C `fwidth` checkerboard blowup!)
    const mat = track(new T.MeshStandardNodeMaterial({ roughness: 0.95, metalness: 0.0, envMapIntensity: 0.22 }));
    mat.name = name;
    const tUv = uv();
    const wxz = vec2(positionWorld.x, positionWorld.z);
    const vAo = attribute('color', 'vec3');
    const windOrigin = attribute('aWindOrigin', 'vec4');
    const aYoungSkin = attribute('aYoungSkin', 'float');
    const hFlexBark = clamp(TSL.positionGeometry.y.div(float(treeHeightM)), 0.0, 1.0);
    const swayedTrunkPos = positionLocal.add(evalTreeCantileverSway(windOrigin, hFlexBark));
    if (lodFadeEnd > lodFadeStart && lodFadeStart > 0) {
      const effCam = evalEffCamPos();
      const tCamDist = length(vec2(effCam.x.sub(windOrigin.x), effCam.z.sub(windOrigin.y)));
      const cullLimit = windOrigin.w.add(float(lodSpanM)).mul(uLodRangeScale).add(4.0);
      const cullTrunk = evalIsShadowCamera().not()
        .and(windOrigin.w.greaterThan(0.5))
        .and(tCamDist.greaterThan(cullLimit));
      mat.positionNode = select(cullTrunk, vec3(0.0, -9999.0, 0.0), swayedTrunkPos);
    } else {
      mat.positionNode = swayedTrunkPos;
    }
    // M3: Keep static Cascade-1 shadows strictly undeformed (zero transient wind or impact shudder baked into cached shadows!)
    if (mat.castShadowPositionNode !== undefined) mat.castShadowPositionNode = positionLocal;

    // Wave P3 (ProcThreeTree `src/bark-shader.js:6-70`):
    // - Distance + `fwidth`-gated 4-step Bark POM + 3-step sun-direction fissure self-shadowing (<18 m)
    // - Built from `normalWorldGeometry` + UV-consistent screen-space Cotangent Frame (breaks the
    //   `mat.normalNode` cycle so r187 emits POM ONCE instead of twice!)
    // - All `dFdx`/`dFdy` materialized in uniform control flow via `.toVar().toStack()` BEFORE any `If`
    // - `aYoungSkin` smooths upper limbs & twigs via coarser mip (sampled only when `aYoungSkin > 0.01`)
    const materialize = (node) => {
      const v = node.toVar();
      return typeof v.toStack === 'function' ? v.toStack() : v;
    };
    const rawOrmProbe = texture(orm, tUv);
    let barkUv = tUv;
    let barkShadow = float(1.0);
    let ormS = rawOrmProbe;
    let albSample = texture(alb, tUv);
    let nrmSample = texture(nrm, tUv);
    const skinW = clamp(aYoungSkin, 0.0, 1.0);

    const canBarkPom =
      typeof dFdx === 'function' &&
      typeof dFdy === 'function' &&
      typeof If === 'function' &&
      typeof Fn === 'function' &&
      typeof struct === 'function' &&
      typeof rawOrmProbe?.grad === 'function';

    if (canBarkPom) {
      const nGeomW = normalize(TSL.normalWorldGeometry ?? normalWorld);
      const BarkPomOut = struct({ uv: 'vec2', shadow: 'float' }, `BarkPomOut${barkStructSeq++}`);
      const pomRes = Fn(() => {
        // Materialize ALL screen-space derivatives unconditionally in uniform control flow BEFORE any `If`!
        const dx = materialize(dFdx(tUv));
        const dy = materialize(dFdy(tUv));
        const dpDx = materialize(dFdx(positionWorld));
        const dpDy = materialize(dFdy(positionWorld));

        const footprint = max(length(dx), length(dy));
        const barkDist = length(cameraPosition.sub(positionWorld));
        const distGate = float(1.0).sub(smoothstep(12.0, 18.0, barkDist));
        const pomDetail = float(1.0).sub(skinW)
          .mul(distGate)
          .mul(float(1.0).sub(smoothstep(0.0025, 0.009, footprint)));

        // UV-consistent Christian Schuler cotangent frame derived purely from geometry normal (NO `normalWorld` cycle!)
        const dp2perp = cross(dpDy, nGeomW);
        const dp1perp = cross(nGeomW, dpDx);
        const tRaw = dp2perp.mul(dx.x).add(dp1perp.mul(dy.x));
        const bRaw = dp2perp.mul(dx.y).add(dp1perp.mul(dy.y));
        const invMax = float(1.0).div(sqrt(max(float(1e-6), max(dot(tRaw, tRaw), dot(bRaw, bRaw)))));
        const tBark = tRaw.mul(invMax);
        const bBark = bRaw.mul(invMax);
        const viewDirW = normalize(cameraPosition.sub(positionWorld));
        const viewT = vec3(dot(viewDirW, tBark), dot(viewDirW, bBark), dot(viewDirW, nGeomW));
        const lightT = vec3(dot(uSunDir, tBark), dot(uSunDir, bBark), dot(uSunDir, nGeomW));

        const res = BarkPomOut(tUv, float(1.0)).toVar();
        If(pomDetail.greaterThan(float(0.01)).and(viewT.z.greaterThan(float(0.08))), () => {
          const depth = float(0.018).mul(pomDetail).mul(smoothstep(0.08, 0.38, viewT.z));
          const slope = viewT.xy.mul(depth).div(max(viewT.z, float(0.32)));
          const startUv = tUv.add(slope.mul(0.45));
          const hit = float(1.0).toVar();
          const prevGap = float(1.0).sub(texture(orm, startUv).grad(dx, dy).r).toVar();
          const found = float(0.0).toVar();
          for (let stepIdx = 1; stepIdx <= 4; stepIdx++) {
            const layer = float(stepIdx / 4.0);
            const hAt = texture(orm, startUv.sub(slope.mul(layer))).grad(dx, dy).r;
            const gap = float(1.0).sub(layer).sub(hAt);
            If(found.lessThan(0.5).and(gap.lessThanEqual(float(0.0))), () => {
              hit.assign(layer.add(gap.div(max(prevGap.sub(gap), float(1e-4))).div(4.0)));
              found.assign(1.0);
            });
            prevGap.assign(gap);
          }
          const finalUv = startUv.sub(slope.mul(hit));
          res.get('uv').assign(finalUv);

          // 3-step sun-direction fissure self-shadowing across overhanging bark plates
          If(lightT.z.greaterThan(float(0.04)), () => {
            const blocked = float(0.0).toVar();
            const hSurf = float(1.0).sub(hit);
            for (let j = 1; j <= 3; j++) {
              const d = float(j * j * 0.11);
              const blocker = texture(orm, finalUv.add(lightT.xy.mul(depth.mul(d)))).grad(dx, dy).r;
              const pen = blocker.sub(hSurf).sub(lightT.z.mul(d)).sub(0.045).div(d.add(0.08));
              blocked.assign(max(blocked, pen));
            }
            res.get('shadow').assign(float(1.0).sub(pomDetail.mul(0.58).mul(smoothstep(0.0, 0.48, blocked))));
          });
        });
        return res;
      })().toVar();

      barkUv = pomRes.get('uv');
      barkShadow = pomRes.get('shadow');
      const sampleBarkAlb = Fn(() => {
        const dx = materialize(dFdx(tUv));
        const dy = materialize(dFdy(tUv));
        const col = texture(alb, barkUv).grad(dx, dy).toVar();
        // Smooth young upper-limb bark via coarser mip ONLY on upper limbs (`skinW > 0.01`)
        If(skinW.greaterThan(float(0.01)), () => {
          const youngAlb = texture(alb, barkUv).grad(dx.mul(9.0), dy.mul(9.0));
          col.assign(mix(col, youngAlb, skinW.mul(0.85)));
        });
        return col;
      });
      ormS = texture(orm, barkUv).grad(dFdx(tUv), dFdy(tUv));
      albSample = sampleBarkAlb();
      nrmSample = texture(nrm, barkUv).grad(dFdx(tUv), dFdy(tUv));
    }

    // Deep furrowed Sierra Ponderosa bark crevice AO + warm reddish-cinnamon bark ridges (capped <= 1.0 -> zero chalky washout!)
    const creviceAo = mix(mix(float(0.44), float(0.98), ormS.r.mul(ormS.r)), float(0.94), skinW.mul(0.65));
    const rootShade = mix(float(0.56), float(1.0), smoothstep(0.0, 1.5, TSL.positionGeometry.y));
    const canopyShadow = float(1.0).sub(smoothstep(5.5, 16.0, TSL.positionGeometry.y).mul(0.36));
    const treeBarkVar = mix(float(0.84), float(1.04), sin(windOrigin.x.mul(0.31).add(windOrigin.y.mul(0.43))).mul(0.5).add(0.5));
    const base = albSample.rgb.mul(vec3(...tint)).mul(1.66).mul(vAo).mul(creviceAo).mul(rootShade).mul(canopyShadow).mul(treeBarkVar).mul(barkShadow);
    const barkRough = mix(clamp(ormS.g.mul(0.18).add(0.86), 0.90, 0.98), float(0.72), skinW.mul(0.55));
    const wet = applyWet(base, barkRough, 0.55);
    const snow = clamp(uSnowCover, 0.0, 1.0).mul(smoothstep(0.60, 0.92, normalWorld.y)).mul(0.75);
    mat.colorNode = mix(wet.col, SNOW_COL, snow).mul(cloudShade(wxz));
    mat.emissiveNode = vec3(0.014, 0.012, 0.010).mul(creviceAo).mul(uDaylight);
    mat.roughnessNode = mix(clamp(wet.rough, 0.80, 0.98), float(0.76), snow);
    const nrmScale = mix(float(1.35), float(0.30), skinW);
    mat.normalNode = normalMap(nrmSample, vec2(nrmScale, nrmScale));
    mat.maskNode = evalLod0Mask(windOrigin);
    if (typeof TSL.bool === 'function') mat.maskShadowNode = TSL.bool(true);
    return mat;
  };

  const makeLeafMat = (
    name,
    spritePath,
    normalPath,
    warmTint,
    treeHeightM = 18.0,
    crownRadM = 3.8,
    undersideMix = 0.18,
    undersideRgb = [0.66, 0.80, 0.76],
  ) => {
    const alb = loadTex(spritePath, true);
    // CRITICAL GLTF UV MATCH: `hero-sierra-trees.glb` uses glTF top-left V (`v=1` stem, `v=0` tip),
    // so `flipY = false` ensures every woody twig extends RIGHT-SIDE-UP out of the 3D bark branch!
    alb.flipY = false;
    alb.wrapS = T.ClampToEdgeWrapping;
    alb.wrapT = T.ClampToEdgeWrapping;
    alb.anisotropy = 4;
    const nrmTex = normalPath ? loadTex(normalPath, false) : null;
    if (nrmTex) {
      nrmTex.flipY = false;
      nrmTex.wrapS = T.ClampToEdgeWrapping;
      nrmTex.wrapT = T.ClampToEdgeWrapping;
      nrmTex.anisotropy = 2;
    }
    const mat = track(new T.MeshBasicNodeMaterial({ side: T.DoubleSide }));
    mat.name = name;
    // Reject transparent mip fringes cleanly at botanical cutoff 0.29 (4x MSAA smooths foliage silhouettes!)
    mat.alphaTest = 0.29;

    const windOrigin = attribute('aWindOrigin', 'vec4');
    // positionLocal already includes the instance transform. Measure height
    // and radius on the source tree so slope, placement and scale cannot
    // push every branch to the outer edge of the lighting model.
    const hFlex = clamp(TSL.positionGeometry.y.div(float(treeHeightM)), 0.0, 1.0);
    const visibility = attribute('aCanopy', 'vec4');
    const leafWindAttr = attribute('aLeafWind', 'vec4');
    const yaw = windOrigin.z.mul(Math.PI * 2);
    const c = TSL.cos(yaw), s = sin(yaw);
    const localSun = vec2(c.mul(uSunDir.x).sub(s.mul(uSunDir.z)), s.mul(uSunDir.x).add(c.mul(uSunDir.z)));
    const lateral = visibility.x.add(dot(localSun, visibility.yz.sub(0.5)));
    const exposed = TSL.varying(clamp(mix(lateral, visibility.w, uSunDir.y.mul(uSunDir.y)), 0, 1));
    const vCol = attribute('color', 'vec3');
    const tipMask = smoothstep(0.36, 0.88, vCol.r);
    const radLocal = length(TSL.positionGeometry.xz);
    // Exact 1:1 trunk-locked cantilever bend + Wave P4 4-byte `_WIND` dual-harmonic normal+wind flutter
    // (automatically active in BOTH color AND shadow passes via `mat.positionNode`!)
    const trunkSway = evalTreeCantileverSway(windOrigin, hFlex);
    const breeze = uTreeWind.xy.mul(0.10);
    const lPhase = leafWindAttr.y.mul(6.283185).add(windOrigin.z.mul(6.283185));
    const lRate = float(2.1).add(leafWindAttr.z.mul(1.85));
    const lT = uTime.mul(lRate).add(lPhase);
    const lWave = sin(lT).add(sin(lT.mul(1.71).add(lPhase)).mul(0.34));
    const lAmp = leafWindAttr.x.mul(leafWindAttr.x).mul(leafWindAttr.w.mul(0.055).add(0.012))
      .mul(smoothstep(0.18, 0.85, hFlex));
    const lCos = typeof cos === 'function' ? cos(lT) : sin(lT.add(1.5708));
    // The leaf tips flutter mostly along the same wind as the supporting
    // branch. Both components decay to rest in calm air.
    const acrossWind = vec2(breeze.y.negate(), breeze.x);
    const tipMotion = breeze.mul(lWave).add(acrossWind.mul(lCos.mul(0.30)));
    const flutterDisp = vec3(tipMotion.x, lWave.mul(length(breeze)).mul(0.24), tipMotion.y).mul(lAmp);
    const swayedPos = positionLocal.add(trunkSway).add(flutterDisp);
    // Vertex-stage LOD0 culling past lodFadeEnd in main camera pass ONLY (NEVER during shadow passes!):
    if (lodFadeEnd > lodFadeStart && lodFadeStart > 0) {
      const effCam = evalEffCamPos();
      const fCamDist = length(vec2(effCam.x.sub(windOrigin.x), effCam.z.sub(windOrigin.y)));
      const cullLimit = windOrigin.w.add(float(lodSpanM)).mul(uLodRangeScale).add(4.0);
      const cullLeaf = evalIsShadowCamera().not()
        .and(windOrigin.w.greaterThan(0.5))
        .and(fCamDist.greaterThan(cullLimit));
      mat.positionNode = select(cullLeaf, vec3(0.0, -9999.0, 0.0), swayedPos);
    } else {
      mat.positionNode = swayedPos;
    }
    // M3: Explicit static shadow vertex position so Cascade 1 never captures an arbitrary wind/flutter phase!
    if (mat.castShadowPositionNode !== undefined) mat.castShadowPositionNode = positionLocal;

    const tUv = uv();
    // Wave P1: Clean coverage-preserving mip sampling (`foliage-mips.mjs`) eliminates negative MIP bias shimmer!
    const rawSample = texture(alb, tUv);
    const sample = rawSample;

    // Organic per-tree hue & value diversity capped <= 1.04 (prevents HDR overexposure into white!)
    const treeSeed = sin(windOrigin.x.mul(0.073).add(windOrigin.y.mul(0.091))).mul(0.5).add(0.5);
    const treeVar = mix(vec3(0.75, 0.85, 0.93), vec3(1.25, 1.06, 0.82), treeSeed);

    // Balanced volumetric radial + vertical canopy self-shadowing (rich deep pine core -> sunlit outer tips, zero black crush!)
    const radialOuter = clamp(radLocal.div(float(crownRadM)), 0.0, 1.15);
    const verticalCrown = smoothstep(0.16, 0.92, hFlex);
    const crownDepth = clamp(radialOuter.mul(0.58).add(verticalCrown.mul(0.44)), 0.0, 1.0);
    const crownSelfAo = mix(vec3(0.42, 0.49, 0.48), vec3(0.99, 0.99, 0.92), smoothstep(0.06, 0.94, crownDepth));
    const softAo = mix(vec3(0.56, 0.64, 0.62), vec3(1.00, 1.00, 0.95), clamp(vCol, vec3(0.0), vec3(1.0)));

    const wxz = vec2(positionWorld.x, positionWorld.z);
    let col = sample.rgb.mul(vec3(...warmTint)).mul(treeVar).mul(softAo).mul(crownSelfAo);
    // Wave P1 (ProcThreeTree `src/tree.js:147-150`): pale matte abaxial leaf underside on back-facing cards!
    if (frontFacing && select && undersideMix > 0) {
      const lumaLeaf = dot(col, vec3(0.2126, 0.7152, 0.0722));
      const rootLuma = typeof sqrt === 'function'
        ? sqrt(max(lumaLeaf, float(1e-4)))
        : pow(max(lumaLeaf, float(1e-4)), float(0.5));
      const underCol = vec3(...undersideRgb).mul(rootLuma);
      col = select(frontFacing, col, mix(col, underCol, float(undersideMix)));
    }

    const wetFac = clamp(uWetness, 0.0, 1.0);
    col = col.mul(mix(float(1.0), float(0.70), wetFac));

    // Coherent outward crown-dome shading (82% macro canopy dome + 18% outward-aligned bough normal + subtle 0.26 needle micro-relief):
    // Eliminates DoubleSide backface normal flips and prevents random cards from blowing out white while adjacent cards go dark!
    const crownCenterY = float(treeHeightM * 0.54);
    const crownDirW = vec3(
      positionWorld.x.sub(windOrigin.x),
      TSL.positionGeometry.y.sub(crownCenterY).mul(0.68).add(float(treeHeightM * 0.16)),
      positionWorld.z.sub(windOrigin.y),
    );
    const macroDomeW = crownDirW.div(max(float(0.08), length(crownDirW)));
    const rawSurfW = normalize(normalWorld);
    // Align every card's surface normal strictly outward with the canopy dome (zero DoubleSide inverted-normal glitches!)
    const alignedSurfW = select(dot(rawSurfW, macroDomeW).lessThan(0.0), rawSurfW.negate(), rawSurfW);
    const blendedBaseW = normalize(mix(macroDomeW, alignedSurfW, float(0.18)));
    let domeNormalW = blendedBaseW;
    if (nrmTex) {
      const mN = texture(nrmTex, tUv).rgb.mul(2.0).sub(1.0);
      const refAxis = select(abs(blendedBaseW.z).greaterThan(0.86), vec3(1.0, 0.0, 0.0), vec3(0.0, 0.0, 1.0));
      const tSafe = normalize(cross(refAxis, blendedBaseW));
      const bSafe = cross(blendedBaseW, tSafe);
      domeNormalW = normalize(blendedBaseW.add(tSafe.mul(mN.x.mul(0.47))).add(bSafe.mul(mN.y.mul(0.47))));
    }
    const shade = cloudShade(wxz);

    const snow = clamp(uSnowCover, 0.0, 1.0).mul(smoothstep(0.35, 0.85, domeNormalW.y)).mul(0.72);
    col = mix(col, SNOW_COL, snow).mul(shade);

    // Restrained warm olive-gold backlit needle translucency (SSS) gated strictly by outer-crown thinness — never clips white!
    const toCam = cameraPosition.sub(positionWorld);
    const viewDir = toCam.div(max(float(0.01), length(toCam)));
    const backLit = pow(max(dot(viewDir, uSunDir.negate()), float(0.0001)), float(3.6));
    const sunElev = clamp(uSunDir.y.mul(3.2), 0.0, 1.0).mul(uDaylight);
    const rimGrazing = pow(max(float(1.0).sub(abs(dot(macroDomeW, viewDir))), float(0.0001)), float(2.2));
    const outerEdgeMask = tipMask.mul(smoothstep(0.32, 0.90, radialOuter)).mul(smoothstep(0.20, 0.82, hFlex));
    const edgeThinness = clamp(outerEdgeMask.mul(0.65).add(rimGrazing.mul(outerEdgeMask).mul(0.35)), 0.0, 0.90);
    const upSky = clamp(domeNormalW.y.mul(0.5).add(0.5), 0.28, 1.0);
    const shadowSide = clamp(dot(domeNormalW, uSunDir).negate().mul(0.5).add(0.5), 0.0, 1.0);
    // Cool evergreen-blue sky-bounce fill keeps shadow-side pines lush deep forest green (#233b2d) instead of pitch black!
    const skyBounce = col.mul(vec3(0.18, 0.27, 0.23))
      .add(vec3(0.003, 0.006, 0.005).mul(upSky).mul(float(0.55).add(shadowSide.mul(0.45))))
      .mul(sunElev);
    const sss = vec3(1.18, 0.89, 0.35).mul(col).mul(backLit.mul(0.55)).mul(edgeThinness).mul(sunElev);

    // Side light catches the exposed end of each branch. Track canopy
    // thickness from the atlas, with a cool core and warm transmitted tips.
    const sunward = smoothstep(-0.30, 0.86, dot(macroDomeW, uSunDir));
    const branchLight = sunward.mul(0.58).add(tipMask.mul(0.42));
    const needleLight = branchLight.mul(sample.a.oneMinus().mul(0.82).add(0.18))
      .mul(sunElev).mul(shade).mul(snow.oneMinus());
    const boughAO = mix(float(0.50), float(1.32), smoothstep(0.14, 0.90, vCol.g));
    const diffuse = col.mul(mix(vec3(0.56, 0.59, 0.62), vec3(1.73, 1.43, 1.15), branchLight)).mul(boughAO);
    const lightPath = smoothstep(0.12, 0.97, exposed);
    const through = lightPath.mul(0.89).add(0.11);
    const sunlit = mix(vec3(0.35, 0.43, 0.49), vec3(1.90, 1.71, 1.39), lightPath);
    mat.colorNode = diffuse.mul(canopyLight(domeNormalW, uSunDir, sunElev, cloudUniforms)).mul(sunlit)
      .add(skyBounce.mul(0.38)).add(sss.mul(through))
      .add(vec3(0.089, 0.069, 0.022).mul(needleLight).mul(backLit.add(0.41)).mul(through));
    // Separate botanical alpha cutoff (0.29) from stochastic IGN Tier-B LOD dissolve
    // so 3D leaves and octahedral LOD1 twins partition screen pixels symmetrically!
    mat.maskNode = sample.a.greaterThanEqual(0.29).and(evalLod0Mask(windOrigin));
    mat.opacityNode = sample.a;
    // Slightly tighter cutout for the lower-resolution shadow pass.
    mat.maskShadowNode = rawSample.a.greaterThan(float(0.36));
    mat.alphaTestNode = select(evalIsShadowCamera(), float(0.36), float(0.29));
    return mat;
  };

  // Ensure vertex color attribute exists (GLB exporter names it `color_0` -> Three.js `color`, fallback white)
  const ensureColorAttr = (geom, r = 0.82, g = 0.82, b = 0.82) => {
    if (!geom.attributes.color) {
      const cnt = geom.attributes.position.count;
      const arr = new Float32Array(cnt * 3);
      for (let i = 0; i < cnt; i++) {
        arr[i * 3] = r; arr[i * 3 + 1] = g; arr[i * 3 + 2] = b;
      }
      geom.setAttribute('color', new T.BufferAttribute(arr, 3));
    }
    return geom;
  };

  // Extract exact 1:1 Blender 5.3.0 hero meshes from `web/hero-sierra-trees.glb`!
  const extractGlbPair = (spName) => {
    if (!heroTreesScene) return null;
    let trunkGeom = null;
    let leafGeom = null;
    const rxT = new RegExp(`^Hero_${spName}_Trunk`, 'i');
    const rxF = new RegExp(`^Hero_${spName}_Foliage`, 'i');
    heroTreesScene.traverse(o => {
      if (!o.isMesh || !o.geometry) return;
      if (rxT.test(o.name)) trunkGeom = ensureColorAttr(o.geometry.clone(), 0.78, 0.76, 0.74);
      else if (rxF.test(o.name)) leafGeom = ensureColorAttr(o.geometry.clone(), 0.85, 0.85, 0.85);
    });
    if (trunkGeom && leafGeom) return { trunkGeom, leafGeom };
    return null;
  };

  const heroGroup = new T.Group();
  heroGroup.name = 'PLACERVILLE_HERO_3D_TREES';

  const dummy = new T.Object3D();
  // A species-wide bounding sphere contains the track and is never culled.
  // Partition the ring once. Three culls each sector against the actual pass
  // camera, so off-screen trees still cast into the cached far shadow map.
  const worldTrunkCapsules = [];
  const spawnPair = (list, geoms, trunkMat, leafMat, tag, treeHeightM = 20.0) => {
    const foliage = geoms.leafGeom;
    const trunk = geoms.trunkGeom;
    const visibility = bakeCanopyVisibility(foliage.attributes.position, foliage.index);
    foliage.setAttribute('aCanopy', new T.BufferAttribute(visibility, 4, true));
    // Wave P3 + P4: attach `aYoungSkin`, 4-byte packed `aLeafWind`, golden-ratio area-compensated LOD1
    // foliage (~44% tris for Tier B!), and transformed trunk clearance capsules!
    // NOTE: Keep original contiguous 4-tri fan & trunk index order (individual-triangle Morton sorting
    // shatters intra-fan vertex reuse and increases post-transform cache misses!).
    attachYoungSkinAttribute(T, trunk, { treeHeightM });
    attachLeafWindAttribute(T, foliage, { seed: tag.charCodeAt(0) * 131 + list.length });
    const lod1LeafGeom = buildAreaCompensatedLod1Foliage(T, foliage, { keepRatio: 0.44 });
    const localCapsules = extractTrunkColliders(trunk, { slices: 3, maxColliderHeightM: 5.5 });
    for (const tree of list) {
      if (localCapsules.length) {
        const scXZ = tree.scaleXZ || 1;
        const scY = tree.scaleY || 1;
        const cy = Math.cos(tree.yaw || 0);
        const sy = Math.sin(tree.yaw || 0);
        const baseY = tree.wy - 0.30;
        const toWorld = (lx, ly, lz) => {
          const sx = lx * scXZ;
          const sz = lz * scXZ;
          return [
            tree.wx + sx * cy + sz * sy,
            baseY + ly * scY,
            tree.wz - sx * sy + sz * cy,
          ];
        };
        const segments = localCapsules.map(c => {
          const [ax, ay, az] = toWorld(c.ax, c.ay, c.az);
          const [bx, by, bz] = toWorld(c.bx, c.by, c.bz);
          return {
            ax: Number(ax.toFixed(3)), ay: Number(ay.toFixed(3)), az: Number(az.toFixed(3)),
            bx: Number(bx.toFixed(3)), by: Number(by.toFixed(3)), bz: Number(bz.toFixed(3)),
            radius: Number((c.radius * scXZ).toFixed(3)),
          };
        });
        const maxR = Math.max(...segments.map(s => s.radius));
        const topY = Math.max(...segments.map(s => s.by));
        worldTrunkCapsules.push({
          species: tag,
          wx: Number(tree.wx.toFixed(3)),
          wy: Number(baseY.toFixed(3)),
          wz: Number(tree.wz.toFixed(3)),
          radius: Number(maxR.toFixed(3)),
          height: Number(Math.max(0.5, topY - baseY).toFixed(2)),
          segments,
        });
      }
    }
    const prepared = { trunkGeom: trunk, leafGeom: foliage, lod1LeafGeom };
    // M5: Scale sector count to stand population so sparse `_V2` variants consolidate cleanly instead of spawning 1-tree draws!
    const sectorCount = list.length <= 14 ? 2 : list.length <= 32 ? 4 : 6;
    const sectors = Array.from({ length: sectorCount }, () => []);
    for (const tree of list) {
      const azimuth = Math.atan2(tree.wz, tree.wx);
      const sector = Math.floor((azimuth / (2 * Math.PI) + 1) * sectors.length) % sectors.length;
      sectors[sector].push(tree);
    }
    sectors.forEach((trees, i) => {
      if (trees.length) spawnSector(trees, prepared, trunkMat, leafMat, tag + '_' + i);
    });
  };

  // Share immutable vertex/index buffers across sectors. Only wind origins
  // and instance transforms differ, and the two parts share the same origins.
  const sectorGeometry = (source, origins) => {
    const g = new T.BufferGeometry();
    g.setIndex(source.index);
    for (const [key, attr] of Object.entries(source.attributes)) g.setAttribute(key, attr);
    g.setAttribute('aWindOrigin', origins);
    return g;
  };
  // Long, curved sectors can enclose a lot of empty space. Precompute
  // wind-padded boxes for the actual trees once. Three supplies the frustum
  // for each pass, including mirrors and the cached shadow cascades.
  const tightenSectorBounds = mesh => {
    mesh.computeBoundingSphere();
    mesh.boundingSphere.radius += 2;
    mesh.geometry.computeBoundingBox();
    const transform = new T.Matrix4();
    const boxes = [];
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, transform);
      boxes.push(mesh.geometry.boundingBox.clone().applyMatrix4(transform).expandByScalar(2));
    }
    const identity = new T.Matrix4();
    mesh.intersectsFrustum = function (frustum) {
      if (!frustum.intersectsObject(this)) return false;
      // Placements are baked in world space. Keep the conservative sphere
      // if a parent transforms the entire arena (e.g. an editor preview).
      if (!this.matrixWorld.equals(identity)) return true;
      for (const box of boxes) if (frustum.intersectsBox(box)) return true;
      return false;
    };
  };
  const spawnSector = (list, geoms, trunkMat, leafMat, tag) => {
    const makeOrigins = (subset) => {
      const arr = new Float32Array(subset.length * 4);
      for (let i = 0; i < subset.length; i++) {
        arr[i * 4 + 0] = subset[i].wx;
        arr[i * 4 + 1] = subset[i].wz;
        arr[i * 4 + 2] = (subset[i].yaw || 0) / (Math.PI * 2);
        const perTreeLod = subset[i].hasImpostorTwin
          ? (Number(subset[i].lodMinDist) > 0.5 ? Number(subset[i].lodMinDist) : lodFadeStart)
          : 0.0;
        arr[i * 4 + 3] = perTreeLod;
      }
      return new T.InstancedBufferAttribute(arr, 4);
    };
    const fillMatrices = (mesh, subset) => {
      for (let i = 0; i < subset.length; i++) {
        const p = subset[i];
        dummy.position.set(p.wx, p.wy - 0.30, p.wz);
        dummy.rotation.set(0, p.yaw, 0);
        dummy.scale.set(p.scaleXZ, p.scaleY, p.scaleXZ);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
      tightenSectorBounds(mesh);
    };

    const origins = makeOrigins(list);
    const trunkInstGeom = sectorGeometry(geoms.trunkGeom, origins);
    const tMesh = new T.InstancedMesh(track(trunkInstGeom), trunkMat, list.length);
    tMesh.name = `HERO_${tag}_TRUNKS`;
    fillMatrices(tMesh, list);
    tMesh.castShadow = true;
    tMesh.receiveShadow = true;
    heroGroup.add(tMesh);

    // Wave P3: Render Tier B mid-ring trees (`hasImpostorTwin === true`) using golden-ratio area-compensated LOD1
    // (~56% fewer foliage tris!) while keeping Tier A front-row trees on full LOD0!
    const tierA = list.filter(p => !p.hasImpostorTwin);
    const tierB = list.filter(p => p.hasImpostorTwin);
    if (geoms.lod1LeafGeom && tierA.length > 0 && tierB.length > 0) {
      const aMesh = new T.InstancedMesh(track(sectorGeometry(geoms.leafGeom, makeOrigins(tierA))), leafMat, tierA.length);
      aMesh.name = `HERO_${tag}_FOLIAGE`;
      fillMatrices(aMesh, tierA);
      aMesh.castShadow = true;
      aMesh.receiveShadow = false;

      const bMesh = new T.InstancedMesh(track(sectorGeometry(geoms.lod1LeafGeom, makeOrigins(tierB))), leafMat, tierB.length);
      bMesh.name = `HERO_${tag}_LOD1`;
      fillMatrices(bMesh, tierB);
      bMesh.castShadow = true;
      bMesh.receiveShadow = false;
      heroGroup.add(aMesh, bMesh);
    } else {
      const chosenLeaf = (geoms.lod1LeafGeom && tierA.length === 0) ? geoms.lod1LeafGeom : geoms.leafGeom;
      const lMesh = new T.InstancedMesh(track(sectorGeometry(chosenLeaf, origins)), leafMat, list.length);
      lMesh.name = `HERO_${tag}_FOLIAGE`;
      fillMatrices(lMesh, list);
      lMesh.castShadow = true;
      lMesh.receiveShadow = false;
      heroGroup.add(lMesh);
    }
  };

  // Load exact 1:1 Blender 5.3.0 organic meshes from `hero-sierra-trees.glb` for ALL 6 species + 4 `_v2` variants!
  const pineGeoms = extractGlbPair('pine') || buildHeroPonderosaPineGeoms(T, { seed: 404 });
  const pineV2Geoms = extractGlbPair('pine_v2');
  const pineWideGeoms = extractGlbPair('pine_wide') || buildHeroPonderosaPineGeoms(T, { seed: 719 });
  const cedarGeoms = extractGlbPair('cedar') || buildHeroPonderosaPineGeoms(T, { seed: 913 });
  const cedarV2Geoms = extractGlbPair('cedar_v2');
  const douglasFirGeoms = extractGlbPair('douglas_fir') || buildHeroPonderosaPineGeoms(T, { seed: 606 });
  const douglasFirV2Geoms = extractGlbPair('douglas_fir_v2');
  const oakGeoms = extractGlbPair('oak') || buildHeroBlackOakGeoms(T, { seed: 505 });
  const oakV2Geoms = extractGlbPair('oak_v2');
  const goldenOakGeoms = extractGlbPair('golden_oak') || buildHeroBlackOakGeoms(T, { seed: 808 });

  const pineTrunkMat = makeBarkMat('HERO_PINE_BARK_TSL', 'pine_bark', [0.64, 0.44, 0.31], 23.0);
  const oakTrunkMat = makeBarkMat('HERO_OAK_BARK_TSL', 'bark_brown_02', [0.54, 0.47, 0.39], 12.0);

  // Direct FULL-RES 1024x1024 studio botanical sprites + species-calibrated abaxial leaf undersides!
  const pineLeafMat = makeLeafMat('HERO_PINE_LEAF_TSL', 'textures/foliage/sierra_pine_bough_alb.webp', 'textures/foliage/sierra_pine_bough_nrm.webp', [0.76, 0.88, 0.70], 23.0, 4.1, 0.16, [0.64, 0.80, 0.74]);
  const pineWideLeafMat = makeLeafMat('HERO_PINE_WIDE_LEAF_TSL', 'textures/foliage/sierra_sugar_pine_alb.webp', 'textures/foliage/sierra_sugar_pine_nrm.webp', [0.78, 0.88, 0.68], 24.5, 5.0, 0.16, [0.66, 0.80, 0.72]);
  const cedarLeafMat = makeLeafMat('HERO_CEDAR_LEAF_TSL', 'textures/foliage/sierra_cedar_bough_alb.webp', 'textures/foliage/sierra_cedar_bough_nrm.webp', [0.72, 0.86, 0.70], 20.5, 3.4, 0.18, [0.62, 0.78, 0.72]);
  const douglasFirLeafMat = makeLeafMat('HERO_DOUGLAS_FIR_LEAF_TSL', 'textures/foliage/sierra_pine_bough_alb.webp', 'textures/foliage/sierra_pine_bough_nrm.webp', [0.64, 0.84, 0.78], 22.5, 3.2, 0.20, [0.58, 0.80, 0.80]);
  const oakLeafMat = makeLeafMat('HERO_OAK_LEAF_TSL', 'textures/foliage/sierra_oak_bough_alb.webp', 'textures/foliage/sierra_oak_bough_nrm.webp', [0.86, 0.92, 0.72], 12.6, 5.5, 0.42, [0.76, 0.84, 0.72]);
  const goldenOakLeafMat = makeLeafMat('HERO_GOLDEN_OAK_LEAF_TSL', 'textures/foliage/oak_branch_albedo.webp', 'textures/foliage/oak_branch_normal.webp', [1.06, 0.94, 0.54], 11.2, 5.0, 0.38, [0.86, 0.84, 0.64]);

  const bySp = (sp) => placements.filter(p => p.species === sp);
  const pines = bySp('pine');
  const pinesWide = bySp('pine_wide');
  const cedars = bySp('cedar');
  const firs = bySp('douglas_fir');
  const oaks = bySp('oak');
  const goldenOaks = bySp('golden_oak');

  const splitVariant = (list, v2Geoms, primaryGeoms, trunkMat, leafMat, tag, treeHeightM) => {
    if (!v2Geoms || list.length < 2) {
      spawnPair(list, primaryGeoms, trunkMat, leafMat, tag, treeHeightM);
      return;
    }
    const v1 = [];
    const v2 = [];
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      // Keep twin trees (`hasImpostorTwin`) on `v1` so every LOD0->LOD1 IGN crossfade matches its Cycles
      // impostor silhouette 1:1; split Tier A front-row & Tier C saplings 50/50 into `_v2` silhouettes!
      if (p.hasImpostorTwin) {
        v1.push(p);
        continue;
      }
      let h = (Math.imul(Math.round(p.wx * 10), 73856093) ^ Math.imul(Math.round(p.wz * 10), 19349663)) >>> 0;
      h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
      if (((h >>> 13) & 1) === 1) v2.push(p);
      else v1.push(p);
    }
    if (v1.length) spawnPair(v1, primaryGeoms, trunkMat, leafMat, tag, treeHeightM);
    if (v2.length) spawnPair(v2, v2Geoms, trunkMat, leafMat, `${tag}_V2`, treeHeightM);
  };

  splitVariant(pines, pineV2Geoms, pineGeoms, pineTrunkMat, pineLeafMat, 'PINE', 23.0);
  spawnPair(pinesWide, pineWideGeoms, pineTrunkMat, pineWideLeafMat, 'PINE_WIDE', 24.5);
  splitVariant(cedars, cedarV2Geoms, cedarGeoms, pineTrunkMat, cedarLeafMat, 'CEDAR', 20.5);
  splitVariant(firs, douglasFirV2Geoms, douglasFirGeoms, pineTrunkMat, douglasFirLeafMat, 'DOUGLAS_FIR', 22.5);
  splitVariant(oaks, oakV2Geoms, oakGeoms, oakTrunkMat, oakLeafMat, 'OAK', 12.6);
  spawnPair(goldenOaks, goldenOakGeoms, oakTrunkMat, goldenOakLeafMat, 'GOLDEN_OAK', 11.4);
  group.add(heroGroup);

  const variantCount = 6 + [pineV2Geoms, cedarV2Geoms, douglasFirV2Geoms, oakV2Geoms].filter(Boolean).length;

  // Precomputed bounding spheres for twin-eligible hero trees (Tier B + promoted Tier B2 inner foothills)
  // to drive ProcThreeTree-style frustum-ranked 15%-hysteretic `uLodRangeScale` budget control!
  const twinBounds = [];
  for (let i = 0; i < placements.length; i++) {
    const p = placements[i];
    if (!p.hasImpostorTwin) continue;
    const isOak = p.species === 'oak' || p.species === 'golden_oak';
    const baseH = isOak ? 12.0 : 22.5;
    const scY = p.scaleY || 1.0;
    const scXZ = p.scaleXZ || 1.0;
    const lodMin = Number(p.lodMinDist) > 0.5 ? Number(p.lodMinDist) : lodFadeStart;
    twinBounds.push({
      wx: p.wx,
      cy: (p.wy || 0) + baseH * scY * 0.52,
      wz: p.wz,
      r: Math.max(baseH * scY * 0.52, 4.8 * scXZ),
      lodMin,
      promoted: false,
    });
  }
  const nearTwinBudget = 58;
  const releaseTwinBudget = Math.floor(nearTwinBudget * 0.85);
  const _frustum = typeof T.Frustum === 'function' ? new T.Frustum() : null;
  const _projScreen = typeof T.Matrix4 === 'function' ? new T.Matrix4() : null;
  const _sphere = typeof T.Sphere === 'function' ? new T.Sphere() : null;
  const visibleNorms = [];
  let activeFrustumTwins = 0;
  let committedTarget = 1.0;

  // H2: Open-loop frustum-ranked distance budgeting (candidate gathering is strictly independent of
  // `uLodRangeScale.value`, breaking the feedback oscillation loop!). Ranks in-frustum twins by normalized
  // distance `dist / (lodMin + lodSpan)` and targets the exact `nearTwinBudget`-th boundary with deadband hysteresis.
  function updateFrustumLodBudget(camera, camPos, dt) {
    if (!_frustum || !_projScreen || !_sphere || !camera?.projectionMatrix || !camera?.matrixWorldInverse || !twinBounds.length) return;
    _projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_projScreen, camera.coordinateSystem, camera.reversedDepth);
    const cx = camPos.x ?? camPos[0] ?? 0;
    const cz = camPos.z ?? camPos[2] ?? 0;
    visibleNorms.length = 0;
    for (let i = 0; i < twinBounds.length; i++) {
      const tb = twinBounds[i];
      const baseMaxD = tb.lodMin + lodSpanM;
      const dx = tb.wx - cx;
      const dz = tb.wz - cz;
      const d2 = dx * dx + dz * dz;
      if (d2 > baseMaxD * baseMaxD) continue;
      _sphere.center.set(tb.wx, tb.cy, tb.wz);
      _sphere.radius = tb.r;
      if (_frustum.intersectsSphere(_sphere)) {
        visibleNorms.push(Math.sqrt(d2) / Math.max(1.0, baseMaxD));
      }
    }
    const inViewCount = visibleNorms.length;
    activeFrustumTwins = inViewCount;
    if (inViewCount > nearTwinBudget) {
      visibleNorms.sort((a, b) => a - b);
      // Scale LOD boundary directly to the `nearTwinBudget`-th closest in-frustum twin (clamped >= 0.76)
      const boundaryNorm = visibleNorms[nearTwinBudget - 1];
      const rawTarget = Math.max(0.76, Math.min(1.0, boundaryNorm));
      if (committedTarget >= 0.999 || Math.abs(rawTarget - committedTarget) >= 0.025) {
        committedTarget = rawTarget;
      }
    } else if (inViewCount <= releaseTwinBudget) {
      committedTarget = 1.0;
    }
    const safeDt = Math.max(0.004, Math.min(0.1, dt));
    const alpha = 1.0 - Math.exp(-safeDt * 1.6);
    uLodRangeScale.value = uLodRangeScale.value + (committedTarget - uLodRangeScale.value) * alpha;
  }

  function pushImpact(wx, wz, dirX = 1, dirZ = 0, strength = 1.0, radius = 26.0) {
    if (!Number.isFinite(wx) || !Number.isFinite(wz)) return;
    const dLen = Math.hypot(dirX, dirZ) || 1.0;
    const amp = Math.max(0.05, Math.min(1.6, Number(strength) || 0.6)) * 0.45;
    const rad = Math.max(4.0, Math.min(48.0, Number(radius) || 26.0));
    const slot = impactSlots[nextImpactSlot++ % IMPACT_SLOTS];
    const nowTime = Number(uTime?.value) || 0;
    slot.active = true;
    slot.wx = wx;
    slot.wz = wz;
    slot.dirX = dirX / dLen;
    slot.dirZ = dirZ / dLen;
    slot.amp = amp;
    slot.radius = rad;
    slot.startTime = nowTime;
    lastImpactEvalTime = nowTime;
    syncImpactUniforms(nowTime);
  }

  function setMainCameraPosition(pos) {
    if (!pos) return;
    const x = pos.x ?? pos[0];
    const y = pos.y ?? pos[1];
    const z = pos.z ?? pos[2];
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
      uMainCameraPos.value.set(x, y, z);
      uHasMainCam.value = 1.0;
    }
  }

  function update(arg = null) {
    const nowTime = Number(uTime?.value) || 0;
    if (nowTime < lastImpactEvalTime - 0.05) clearImpacts();
    lastImpactEvalTime = nowTime;
    if (uAnyImpactActive.value > 0.5) syncImpactUniforms(nowTime);
    if (!arg) return;
    const camPos = arg.cameraPos || arg.camPos || arg.camera?.position || (Number.isFinite(arg.x) && Number.isFinite(arg.z) ? arg : null);
    if (camPos) {
      setMainCameraPosition(camPos);
      if (arg.camera) {
        updateFrustumLodBudget(arg.camera, camPos, Number(arg.dt) || 0.016);
      }
    }
  }

  return {
    group: heroGroup,
    pineCount: pines.length + pinesWide.length + cedars.length + firs.length,
    oakCount: oaks.length + goldenOaks.length,
    variantCount,
    twinCount: twinBounds.length,
    getActiveFrustumTwins: () => activeFrustumTwins,
    glbMatched: !!heroTreesScene,
    uMainCameraPos,
    uHasMainCam,
    uLodRangeScale,
    setMainCameraPosition,
    pushImpact,
    clearImpacts,
    getTrunkCapsules: () => worldTrunkCapsules.map(c => ({
      ...c,
      segments: c.segments.map(s => ({ ...s })),
    })),
    update,
  };
}
