// Procedural 3D woody shrubs: a real branching bark skeleton plus small curved twig sprigs that are
// anchored on the branch centerlines (no 1.5 m flat whole-bush photo cards).
//
// Geometry is plain BufferGeometry (position / normal / uv / color, indexed), built in the shrub's
// local space with the root crown at (0, -0.06, 0) and +Y up. Instance it with world-aligned yaw-only
// matrices and the TSL deform below keeps wood and sprigs glued together while they bend.
//
// Two geometries per shrub on purpose:
//   woodGeom    -> opaque bark material (no alpha, no UV hacks on the stems)
//   foliageGeom -> alphaToCoverage sprig material sampling textures/foliage/shrub_sprig_*.webp
//
// Sprig UV convention matches the sprig texture: v = 0 is the cut stem at the bottom centre
// (u = 0.5), v = 1 is the leafy tip. The (0.5, 0) vertex of every sprig sits exactly on a wood
// branch centerline, so nothing floats.

import { mulberry32, smoothstepJS, createTslCommon } from './tsl-common.mjs';
import { branchCollarFlare } from './tree-geometry-prep.mjs';

export const SHRUB_ROOT_Y = -0.06;
export const SHRUB_MAX_TRIS = 1000;

const AO_WOOD_ROOT = 0.42;
const AO_WOOD_TIP = 0.95;
const AO_LEAF_CORE = 0.38;
const AO_LEAF_OUTER = 1.12;
const DOME_NORMAL_WEIGHT = 0.55; // remaining 0.45 is the true curved-sprig facet normal

// ---- tiny vec3 kit (arrays, allocation is fine at build time) ----------------------------------

const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = a => Math.hypot(a[0], a[1], a[2]);
const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
function norm(a, fallback = [0, 1, 0]) {
  const l = len(a);
  return l > 1e-9 ? [a[0] / l, a[1] / l, a[2] / l] : fallback.slice();
}
// Rodrigues rotation of v around unit axis k.
function rotate(v, k, ang) {
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  return add(add(scale(v, c), scale(cross(k, v), s)), scale(k, dot(k, v) * (1 - c)));
}
const clampN = (x, lo, hi) => (x < lo ? lo : (x > hi ? hi : x));

// ---- geometry accumulation ----------------------------------------------------------------------

function makeBuf() {
  return { pos: [], nrm: [], uv: [], col: [], idx: [], vCount: 0 };
}

function pushVertex(buf, p, n, u, v, c) {
  buf.pos.push(p[0], p[1], p[2]);
  buf.nrm.push(n[0], n[1], n[2]);
  buf.uv.push(u, v);
  buf.col.push(c[0], c[1], c[2]);
  return buf.vCount++;
}

function toGeometry(T, buf, name) {
  const g = new T.BufferGeometry();
  g.name = name;
  g.setAttribute('position', new T.Float32BufferAttribute(buf.pos, 3));
  g.setAttribute('normal', new T.Float32BufferAttribute(buf.nrm, 3));
  g.setAttribute('uv', new T.Float32BufferAttribute(buf.uv, 2));
  g.setAttribute('color', new T.Float32BufferAttribute(buf.col, 3));
  g.setIndex(buf.idx);
  g.computeBoundingBox?.();
  g.computeBoundingSphere?.();
  return g;
}

// Piecewise-linear sample of a branch centerline so anchors land on exactly what the tube renders.
function samplePolyline(pts, t) {
  const f = clampN(t, 0, 1) * (pts.length - 1);
  const i = Math.min(pts.length - 2, Math.floor(f));
  const k = f - i;
  return { p: lerp3(pts[i], pts[i + 1], k), tan: norm(sub(pts[i + 1], pts[i])) };
}

const lerpN = (a, b, t) => a + (b - a) * t;
function sampleBranch(br, t) {
  const s = samplePolyline(br.pts, t);
  return { ...s, r: lerpN(br.r0, br.r1, t), ao: lerpN(br.ao0, br.ao1, t) };
}

/**
 * Tapered tube along `pts` with a parallel-transported frame (no corkscrew twist), a duplicated seam
 * column for clean bark UVs, analytic smooth radial normals and per-ring vertex-colour AO.
 */
function pushTube(buf, br, sides, barkVScale = 2.2) {
  const { pts } = br;
  const rings = pts.length;
  const base = buf.vCount;
  let prevN = null;
  let vAcc = 0;
  for (let i = 0; i < rings; i++) {
    const t = i / (rings - 1);
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(rings - 1, i + 1)];
    const tan = norm(sub(b, a));
    let nrm;
    if (prevN) {
      nrm = norm(sub(prevN, scale(tan, dot(prevN, tan))));
    } else {
      const ref = Math.abs(tan[1]) < 0.95 ? [0, 1, 0] : [1, 0, 0];
      nrm = norm(cross(ref, tan));
    }
    prevN = nrm;
    const bin = cross(tan, nrm);
    if (i > 0) vAcc += len(sub(pts[i], pts[i - 1]));
    const collar = br.kind === 'twig' ? branchCollarFlare(t, 0.42) : branchCollarFlare(t, 0.28);
    const r = lerpN(br.r0, br.r1, Math.pow(t, 0.85)) * collar;
    const ao = lerpN(br.ao0, br.ao1, t);
    const c = [ao, ao, ao];
    for (let s = 0; s <= sides; s++) {
      const ang = (s / sides) * Math.PI * 2;
      const dir = add(scale(nrm, Math.cos(ang)), scale(bin, Math.sin(ang)));
      pushVertex(buf, add(pts[i], scale(dir, r)), dir, s / sides, vAcc * barkVScale, c);
    }
  }
  const stride = sides + 1;
  let tris = 0;
  for (let i = 0; i < rings - 1; i++) {
    const coneSeg = br.coneTip && i === rings - 2;
    for (let s = 0; s < sides; s++) {
      const a = base + i * stride + s;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      // (a, b, c): around x along = outward, CCW seen from outside. The tip ring of a coned twig is
      // already sub-millimetre, so its last segment closes as a fan (one tri per side, half the cost).
      if (coneSeg) {
        buf.idx.push(a, b, c);
        tris += 1;
      } else {
        buf.idx.push(a, b, c, b, d, c);
        tris += 2;
      }
    }
  }
  return tris;
}

// ---- skeleton -----------------------------------------------------------------------------------

function growSkeleton(rng, cfg) {
  const { radius, height, primaryStems, subBranchesPerStem, stemSegments, twigSegments, azOffset } = cfg;
  const root = [0, SHRUB_ROOT_Y, 0];
  const hScale = height / 1.45;
  const branches = [];

  for (let i = 0; i < primaryStems; i++) {
    const az = azOffset + ((i + 0.5 + (rng() - 0.5) * 0.6) / primaryStems) * Math.PI * 2;
    // Stem 0 is a near-vertical leader; the rest fan out, outer stems lower and wider (dome silhouette).
    const leanN = i === 0 ? 0.12 * rng() : clampN(0.25 + rng() * 0.75, 0, 1);
    const reach = radius * (0.14 + 0.62 * leanN) * (0.88 + 0.24 * rng());
    const tipY = SHRUB_ROOT_Y + height * (0.80 - 0.26 * leanN) * (0.92 + 0.12 * rng());
    const tip = [Math.cos(az) * reach, tipY, Math.sin(az) * reach];
    // Quadratic bezier: rises steeply out of the crown, then arches outward (classic shrub cane).
    const ctrl = [tip[0] * 0.16, SHRUB_ROOT_Y + (tipY - SHRUB_ROOT_Y) * 0.64, tip[2] * 0.16];
    const pts = [];
    for (let k = 0; k <= stemSegments; k++) {
      const t = k / stemSegments;
      const it = 1 - t;
      let p = add(add(scale(root, it * it), scale(ctrl, 2 * it * t)), scale(tip, t * t));
      if (k > 0 && k < stemSegments) {
        // Gnarl: a kink per joint, biggest mid-stem.
        const g = 0.055 * hScale * Math.sin(Math.PI * t);
        p = add(p, [(rng() - 0.5) * 2 * g, (rng() - 0.5) * g * 0.5, (rng() - 0.5) * 2 * g]);
      }
      pts.push(p);
    }
    const stem = {
      kind: 'primary', index: i, parent: -1, az, pts,
      r0: (0.017 + 0.008 * rng()) * hScale, r1: 0.0035 * hScale,
      ao0: AO_WOOD_ROOT, ao1: AO_WOOD_TIP,
    };
    branches.push(stem);

    for (let j = 0; j < subBranchesPerStem; j++) {
      // Forks spread over the upper 65% of the stem.
      const tf = 0.35 + 0.57 * ((j + 0.25 + 0.5 * rng()) / subBranchesPerStem);
      const fork = sampleBranch(stem, tf);
      const radial = norm([fork.p[0], 0, fork.p[2]], [Math.cos(az), 0, Math.sin(az)]);
      const side = norm(cross([0, 1, 0], radial), [1, 0, 0]);
      const sgn = (j + i) % 2 === 0 ? 1 : -1;
      const dir = norm(add(add(scale(fork.tan, 0.5), scale(side, sgn * (0.45 + 0.35 * rng()))),
        add(scale(radial, 0.35), [0, 0.18 + 0.2 * rng(), 0])));
      const twigLen = (0.22 + 0.18 * rng()) * hScale * (1.05 - 0.4 * tf);
      const tPts = [fork.p];
      for (let k = 1; k <= twigSegments; k++) {
        const t = k / twigSegments;
        // Slight gravity droop on longer twigs.
        tPts.push(add(add(fork.p, scale(dir, twigLen * t)), [0, -0.05 * twigLen * t * t, 0]));
      }
      branches.push({
        kind: 'twig', index: branches.length, parent: branches.indexOf(stem), az, pts: tPts,
        r0: Math.max(0.004, fork.r * 0.6), r1: 0.0012 * hScale,
        ao0: fork.ao, ao1: AO_WOOD_TIP, coneTip: true,
      });
    }
  }
  return branches;
}

function collectAnchors(branches, rng, count) {
  const tips = [];
  // Mid-limb nodes bucketed per primary-stem family, then dealt round-robin so a partial fill
  // spreads interior sprigs around the whole bush instead of piling them on stems 0-2.
  const families = [];
  for (let b = 0; b < branches.length; b++) {
    const br = branches[b];
    const tip = sampleBranch(br, 1);
    tips.push({ kind: 'tip', branch: b, t: 1, p: tip.p, dir: tip.tan });
    const fam = br.kind === 'primary' ? b : br.parent;
    (families[fam] ??= []);
    const nodeTs = br.kind === 'primary' ? [0.62, 0.82] : [0.55];
    for (const t of nodeTs) {
      const s = sampleBranch(br, t);
      families[fam].push({ kind: 'node', branch: b, t, p: s.p, dir: s.tan });
    }
  }
  const buckets = families.filter(Boolean);
  const nodes = [];
  for (let k = 0; buckets.some(f => k < f.length); k++) {
    for (const f of buckets) if (k < f.length) nodes.push(f[k]);
  }
  // Every tip first, then second rolled tip sprigs (twig-end clusters) alternating with mid-limb
  // nodes so any sprigCount gets both, then random upper-limb points for anything still unfilled.
  const out = [...tips];
  const seconds = tips.map(a => ({ ...a, second: true }));
  for (let k = 0; k < Math.max(seconds.length, nodes.length); k++) {
    if (k < nodes.length) out.push(nodes[k]);
    if (k < seconds.length) out.push(seconds[k]);
  }
  while (out.length < count) {
    const b = Math.floor(rng() * branches.length);
    const t = branches[b].kind === 'primary' ? 0.55 + rng() * 0.4 : 0.35 + rng() * 0.6;
    const s = sampleBranch(branches[b], t);
    out.push({ kind: 'node', branch: b, t, p: s.p, dir: s.tan });
  }
  return out.slice(0, count);
}

// ---- sprigs -------------------------------------------------------------------------------------

function pushSprig(buf, rng, anchor, cfg) {
  const { crownC, crownR, crownH, sprigSize, sprigRows } = cfg;
  const p = anchor.p;
  const radial = norm(sub(p, crownC), [0, 1, 0]);
  const outW = anchor.kind === 'tip' ? 0.38 : 0.62;
  const jitter = norm([rng() - 0.5, rng() - 0.5, rng() - 0.5]);
  // Sprig spine: along the twig, pushed outward + upward, with pitch diversity.
  let up = norm(add(add(scale(anchor.dir, 1 - outW), scale(radial, outW)),
    add([0, 0.32, 0], scale(jitter, 0.28))));
  if (anchor.second) up = norm(add(up, scale(norm(cross(up, [0, 1, 0]), [1, 0, 0]), (rng() < 0.5 ? -1 : 1) * 0.55)));
  // Face the sprig outward from the crown, then roll it.
  let right = norm(cross(up, radial), norm(cross(up, [1, 0, 0])));
  right = rotate(right, up, (rng() - 0.5) * 1.3);
  let n = cross(right, up);
  if (dot(n, radial) < 0) {
    right = scale(right, -1);
    n = scale(n, -1);
  }

  const L = sprigSize * (0.78 + 0.5 * rng());
  const cup = L * (0.10 + 0.08 * rng());
  const arch = L * (0.12 + 0.12 * rng());
  const sag = L * 0.08 * rng();
  const cols = 2;
  const grid = [];
  for (let r = 0; r <= sprigRows; r++) {
    const v = r / sprigRows;
    const w = L * (0.68 + 0.32 * Math.min(1, v * 1.6));
    for (let c = 0; c <= cols; c++) {
      const u = c / cols;
      const edge = Math.abs(u - 0.5) * 2;
      let q = add(p, scale(up, v * L));
      q = add(q, scale(right, (u - 0.5) * w));
      // V-cup (edges lift toward the face normal) + arch back from the face + gravity sag.
      q = add(q, scale(n, cup * edge * (0.6 + 0.4 * v) - arch * v * v));
      q = add(q, [0, -sag * v * v, 0]);
      grid.push({ q, u, v });
    }
  }

  const tint = [
    1 + (rng() - 0.5) * 0.12 + 0.02,
    1 + (rng() - 0.5) * 0.08,
    1 + (rng() - 0.5) * 0.14 - 0.03,
  ];
  const value = 0.92 + 0.14 * rng();
  const at = (r, c) => grid[clampN(r, 0, sprigRows) * (cols + 1) + clampN(c, 0, cols)].q;
  const base = buf.vCount;
  for (let r = 0; r <= sprigRows; r++) {
    for (let c = 0; c <= cols; c++) {
      const { q, u, v } = grid[r * (cols + 1) + c];
      const du = sub(at(r, c + 1), at(r, c - 1));
      const dv = sub(at(r + 1, c), at(r - 1, c));
      let facet = norm(cross(du, dv), n);
      if (dot(facet, n) < 0) facet = scale(facet, -1);
      const rel = sub(q, crownC);
      const dome = norm([rel[0] / (crownR * crownR), rel[1] / (crownH * crownH), rel[2] / (crownR * crownR)], radial);
      const nn = norm(add(scale(dome, DOME_NORMAL_WEIGHT), scale(facet, 1 - DOME_NORMAL_WEIGHT)), dome);
      // Crown depth AO: ellipsoidal distance from the core, underside a touch darker, tips brighter.
      const d = Math.hypot(rel[0] / crownR, rel[1] / crownH, rel[2] / crownR);
      const under = 0.86 + 0.14 * smoothstepJS(-0.7, 0.3, rel[1] / crownH);
      const shell = smoothstepJS(0.12, 0.98, d) * under * (0.9 + 0.1 * v);
      const ao = clampN(AO_LEAF_CORE + (AO_LEAF_OUTER - AO_LEAF_CORE) * shell, AO_LEAF_CORE, AO_LEAF_OUTER);
      pushVertex(buf, q, nn, u, v, scale(tint, ao * value));
    }
  }
  for (let r = 0; r < sprigRows; r++) {
    for (let c = 0; c < cols; c++) {
      const a = base + r * (cols + 1) + c;
      const b = a + 1;
      const cc = a + cols + 1;
      const d = cc + 1;
      // cross(right, up) == n, so (a, b, cc) is CCW from the outward face
      buf.idx.push(a, b, cc, b, d, cc);
    }
  }
  return { base: p, tris: cols * sprigRows * 2 };
}

// ---- public builders ----------------------------------------------------------------------------

function buildShrub(T, opts) {
  const {
    seed, variant, primaryStems, subBranchesPerStem, sprigCount, sprigSize,
    stemSides, stemSegments, twigSides, twigSegments, sprigRows, maxTris, lod,
  } = opts;
  let { radius, height } = opts;
  if (variant % 2 === 1) {
    radius *= 1.08;
    height *= 0.92;
  }
  const rng = mulberry32((seed ^ Math.imul(variant + 1, 0x9E3779B1)) >>> 0);
  const branches = growSkeleton(rng, {
    radius, height, primaryStems, subBranchesPerStem, stemSegments, twigSegments,
    azOffset: rng() * Math.PI * 2,
  });

  const wood = makeBuf();
  let woodTris = 0;
  for (const br of branches) {
    woodTris += pushTube(wood, br, br.kind === 'primary' ? stemSides : twigSides);
  }

  const trisPerSprig = 2 * 2 * sprigRows;
  const budget = Math.max(0, Math.floor((maxTris - woodTris) / trisPerSprig));
  const sprigs = Math.min(sprigCount, budget);
  const anchors = collectAnchors(branches, rng, sprigs);
  const foliage = makeBuf();
  const sprigCfg = {
    crownC: [0, SHRUB_ROOT_Y + height * 0.5, 0],
    crownR: radius,
    crownH: height * 0.56,
    sprigSize,
    sprigRows,
  };
  let foliageTris = 0;
  const sprigBases = [];
  for (const a of anchors) {
    const s = pushSprig(foliage, rng, a, sprigCfg);
    foliageTris += s.tris;
    sprigBases.push(s.base);
  }

  const woodGeom = toGeometry(T, wood, `SHRUB_WOOD_LOD${lod}`);
  const foliageGeom = toGeometry(T, foliage, `SHRUB_SPRIGS_LOD${lod}`);

  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const arr of [wood.pos, foliage.pos]) {
    for (let i = 0; i < arr.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        if (arr[i + k] < min[k]) min[k] = arr[i + k];
        if (arr[i + k] > max[k]) max[k] = arr[i + k];
      }
    }
  }

  return {
    woodGeom,
    foliageGeom,
    stats: {
      lod,
      seed,
      variant,
      radius,
      height,
      primaryStems,
      subBranches: branches.length - primaryStems,
      sprigs,
      sprigsDropped: sprigCount - sprigs,
      trisPerSprig,
      woodTris,
      foliageTris,
      totalTris: woodTris + foliageTris,
      woodVerts: wood.vCount,
      foliageVerts: foliage.vCount,
      bounds: { min, max },
      // Centerlines + anchors for debug overlays, placement and tests.
      branches: branches.map(b => ({ kind: b.kind, parent: b.parent, pts: b.pts.map(p => p.slice()), r0: b.r0, r1: b.r1 })),
      anchors: anchors.map(a => ({ kind: a.kind, branch: a.branch, t: a.t, p: a.p.slice(), dir: a.dir.slice() })),
      sprigBases: sprigBases.map(p => p.slice()),
    },
  };
}

/**
 * LOD0 shrub: gnarled 3D bark skeleton (231 tris at defaults) + 60-90 curved V-cupped twig sprigs
 * (8 tris each) anchored on the branches. Total stays under `maxTris` (default 1000); if the caller
 * asks for more sprigs than fit, the extras are dropped and reported in `stats.sprigsDropped`.
 */
export function buildShrubBranchAndFoliageGeoms(T, {
  seed = 55289,
  radius = 1.15,
  height = 1.45,
  primaryStems = 7,
  subBranchesPerStem = 3,
  sprigCount = 72,
  sprigSize = 0.44,
  variant = 0,
  stemSides = 4,
  stemSegments = 3,
  twigSides = 3,
  twigSegments = 1,
  sprigRows = 2,
  maxTris = SHRUB_MAX_TRIS,
} = {}) {
  return buildShrub(T, {
    seed, radius, height, primaryStems, subBranchesPerStem, sprigCount, sprigSize, variant,
    stemSides, stemSegments, twigSides, twigSegments, sprigRows, maxTris, lod: 0,
  });
}

/**
 * LOD1 shrub (~180-240 tris): 4 primary stems, one twig each, 24 slightly larger single-fold sprigs
 * (4 tris each). Same envelope/AO conventions as LOD0 so the swap is quiet.
 */
export function buildShrubLod1Geom(T, {
  seed = 55289,
  radius = 1.15,
  height = 1.45,
  sprigSize = 0.44,
  variant = 0,
  primaryStems = 4,
  subBranchesPerStem = 1,
  sprigCount = 24,
  maxTris = 280,
} = {}) {
  return buildShrub(T, {
    seed, radius, height, primaryStems, subBranchesPerStem, sprigCount,
    sprigSize: sprigSize * 1.22, variant,
    stemSides: 4, stemSegments: 3, twigSides: 3, twigSegments: 1, sprigRows: 1, maxTris, lod: 1,
  });
}

// ---- TSL materials ------------------------------------------------------------------------------

/**
 * Shared vertex deform for wood + sprigs. Both materials MUST use it with the same options or the
 * sprigs slide off the twigs when the bush bends.
 *
 * - Vehicle push: rigid Rodrigues rotation about the root crown via `foliageInteraction.applyPivotBend`
 *   (constant angle over the whole bush, so nothing stretches).
 * - Wind: evalOrganicWind sampled at the ROOT world XZ (one coherent sway per bush), weighted by
 *   height, identical for wood and leaves at the same point.
 * - Leaf flutter: sprigs only, scaled by uv.y^2 so the v = 0 attachment never moves.
 *
 * `rootLocal` is the bush root in `positionLocal` space. Leave null for a regular Mesh (root at the
 * local origin). For an InstancedMesh, instancing is already applied to `positionLocal` when
 * positionNode runs, so pass a per-instance node (e.g. attribute('instanceRoot', 'vec3')).
 */
export function buildShrubDeformNode(TSL, {
  uTime,
  uWind,
  foliageInteraction = null,
  rootLocal = null,
  shrubHeight = 1.45,
  pivotMaxAngle = 0.95,
  pivotStiffness = 1.0,
  leafFlutter = false,
  common = createTslCommon(TSL),
} = {}) {
  const { float, vec2, vec3, vec4, positionLocal, modelWorldMatrix, uv, clamp, smoothstep, sin } = TSL;
  const root = rootLocal ?? vec3(0.0, 0.0, 0.0);
  const pivot = root.add(vec3(0.0, SHRUB_ROOT_Y, 0.0));
  const pivotW = modelWorldMatrix.mul(vec4(pivot, 1.0));
  const pivotXZ = vec2(pivotW.x, pivotW.z);

  let rel = positionLocal.sub(pivot);
  const hFrac = clamp(rel.y.div(shrubHeight), 0.0, 1.0);
  const flex = smoothstep(0.0, 1.0, hFrac);

  if (foliageInteraction?.applyPivotBend) {
    rel = foliageInteraction.applyPivotBend(rel, pivotXZ, float(1.0), pivotMaxAngle, pivotStiffness);
  }

  const wind2 = common.evalOrganicWind(pivotXZ, uTime, uWind, {
    baseAmp: 0.05,
    gustScale: 0.032,
    gustSpeed: 0.16,
    swayFreq: 0.46,
    flutterAmp: 0.006,
    flutterFreq: 1.9,
  });
  let disp = vec3(wind2.x.mul(flex), float(0.0), wind2.y.mul(flex));

  if (leafFlutter) {
    const tipW = uv().y.mul(uv().y);
    const gustAmt = clamp(uWind, 0.0, 3.0).mul(0.006).add(0.002);
    const ph = rel.x.mul(7.3).add(rel.z.mul(5.9)).add(rel.y.mul(3.1));
    const fl = sin(uTime.mul(3.4).add(ph)).mul(gustAmt).mul(tipW);
    disp = disp.add(vec3(fl, fl.mul(0.6), fl.mul(-0.8)));
  }

  return pivot.add(rel).add(disp);
}

function shrubUniformDefaults(T, TSL, o) {
  const { uniform } = TSL;
  return {
    uTime: o.uTime ?? uniform(0.0),
    uWind: o.uWind ?? uniform(1.0),
    uSunDir: o.uSunDir ?? uniform(new T.Vector3(0.42, 0.82, 0.39)),
    uWetness: o.uWetness ?? null,
    uSnowCover: o.uSnowCover ?? null,
    uDaylight: o.uDaylight ?? null,
  };
}

function cloudShade(TSL, common, cloudUniforms) {
  const { float, vec2, positionWorld } = TSL;
  if (!cloudUniforms) return float(1.0);
  return common.evalCloudShadow(
    vec2(positionWorld.x, positionWorld.z),
    cloudUniforms.uCloudOffset,
    cloudUniforms.uSunDir,
    cloudUniforms.uCloudCover,
    cloudUniforms.uDaylight,
  );
}

// Porous wet darkening: deepens saturation instead of tinting (no blue, ever).
function wetDarken(TSL, col, uWetness) {
  const { float, vec3, pow, max } = TSL;
  if (!uWetness) return col;
  const ex = float(1.0).add(uWetness.mul(0.28));
  return pow(max(col, vec3(0.002)), vec3(ex));
}

/**
 * Sprig foliage material for `foliageGeom` (three r187 WebGPU, TSL MeshStandardNodeMaterial).
 * alphaToCoverage for MSAA-smoothed leaf edges, vertex-colour crown AO, backlit translucency on thin
 * leaf texels only, porous wetness, snow dusting on upward faces and synced cloud shadows.
 */
export function createShrubFoliageMaterial(T, TSL, {
  name = 'SHRUB_SPRIG_FOLIAGE_TSL',
  map = null,
  normalMap = null,
  normalScale = 0.8,
  tint = [1.0, 1.0, 1.0],
  cloudUniforms = null,
  foliageInteraction = null,
  rootLocal = null,
  shrubHeight = 1.45,
  pivotMaxAngle = 0.95,
  ...rest
} = {}) {
  const {
    float, vec3, vec4, uniform, attribute, uv, texture,
    positionWorld, cameraPosition, normalWorld, frontFacing,
    clamp, mix, smoothstep, pow, dot, normalize, luminance, select, sqrt, max,
  } = TSL;
  const common = createTslCommon(TSL);
  const u = shrubUniformDefaults(T, TSL, rest);

  const mat = new T.MeshStandardNodeMaterial();
  mat.name = name;
  mat.side = T.DoubleSide;
  mat.transparent = false;
  mat.alphaToCoverage = true;
  mat.alphaTest = 0.28;
  mat.metalness = 0.0;
  mat.roughness = 0.62;
  mat.envMapIntensity = 0.14;
  if (normalMap) {
    mat.normalMap = normalMap;
    mat.normalScale = new T.Vector2(normalScale, normalScale);
  }

  mat.positionNode = buildShrubDeformNode(TSL, {
    uTime: u.uTime, uWind: u.uWind, foliageInteraction, rootLocal, shrubHeight, pivotMaxAngle,
    leafFlutter: true, common,
  });

  const uTint = uniform(new T.Vector3(tint[0], tint[1], tint[2]));
  const sample = map ? texture(map, uv()) : vec4(0.2, 0.34, 0.12, 1.0);
  const shade = cloudShade(TSL, common, cloudUniforms);
  const vCol = attribute('color', 'vec3');
  let col = sample.rgb.mul(vCol).mul(uTint);
  // Two-sided abaxial leaf underside shading (ProcThreeTree `src/tree.js:147-150`):
  // real shrub leaves have a paler, silvery-sage matte underside that flashes subtly as wind flips sprigs!
  if (frontFacing && select) {
    const lumaLeaf = dot(col, vec3(0.2126, 0.7152, 0.0722));
    const abaxialCol = vec3(0.76, 0.84, 0.72).mul(
      typeof sqrt === 'function' ? sqrt(max(lumaLeaf, float(1e-4))) : pow(max(lumaLeaf, float(1e-4)), float(0.5)),
    );
    col = select(frontFacing, col, mix(col, abaxialCol, float(0.36)));
  }
  col = wetDarken(TSL, col, u.uWetness);

  // Snow settles on upward-facing outer leaves; core and undersides stay green.
  if (u.uSnowCover) {
    const up = smoothstep(0.15, 0.85, normalWorld.y);
    const outer = smoothstep(0.55, 1.0, vCol.g);
    const snowW = clamp(up.mul(outer.mul(0.6).add(0.4)).mul(u.uSnowCover), 0.0, 1.0);
    col = mix(col, vec3(0.86, 0.9, 0.95), snowW.mul(0.78));
  }
  col = col.mul(shade);
  mat.colorNode = col;

  // Glossy waxy leaves, wetter = glossier.
  const leafLuma = clamp(luminance(sample.rgb), 0.0, 1.0);
  let rgh = mix(float(0.8), float(0.5), smoothstep(0.05, 0.3, leafLuma));
  if (u.uWetness) rgh = mix(rgh, float(0.2), u.uWetness.mul(0.72));
  mat.roughnessNode = rgh;

  // Backlit SSS through thin leaf texels. Wood is a separate opaque material, so stems never glow.
  const viewDir = normalize(positionWorld.sub(cameraPosition));
  const back = pow(clamp(dot(viewDir, u.uSunDir), 0.0, 1.0), 2.4);
  const wrap = clamp(dot(normalize(normalWorld).negate(), u.uSunDir).mul(0.5).add(0.35), 0.0, 1.0);
  const thin = smoothstep(0.03, 0.24, leafLuma);
  let sunElev = clamp(u.uSunDir.y.mul(3.0), 0.0, 1.0);
  if (u.uDaylight) sunElev = sunElev.mul(u.uDaylight);
  let sss = col.mul(vec3(0.62, 0.86, 0.22)).mul(back.mul(0.58).add(wrap.mul(0.14))).mul(sunElev).mul(thin);
  if (u.uWetness) sss = sss.mul(float(1.0).sub(u.uWetness.mul(0.25)));
  mat.emissiveNode = sss;

  mat.opacityNode = sample.a;
  return mat;
}

/**
 * Opaque bark material for `woodGeom`. Same deform as the sprigs (minus leaf flutter) so twig tips and
 * sprig bases move together.
 */
export function createShrubWoodMaterial(T, TSL, {
  name = 'SHRUB_WOOD_TSL',
  map = null,
  normalMap = null,
  normalScale = 0.9,
  barkColor = [0.24, 0.17, 0.11],
  cloudUniforms = null,
  foliageInteraction = null,
  rootLocal = null,
  shrubHeight = 1.45,
  pivotMaxAngle = 0.95,
  ...rest
} = {}) {
  const { float, vec3, uniform, attribute, uv, texture, normalWorld, clamp, mix, smoothstep } = TSL;
  const common = createTslCommon(TSL);
  const u = shrubUniformDefaults(T, TSL, rest);

  const mat = new T.MeshStandardNodeMaterial();
  mat.name = name;
  mat.side = T.FrontSide;
  mat.metalness = 0.0;
  mat.roughness = 0.88;
  mat.envMapIntensity = 0.14;
  if (normalMap) {
    mat.normalMap = normalMap;
    mat.normalScale = new T.Vector2(normalScale, normalScale);
  }

  mat.positionNode = buildShrubDeformNode(TSL, {
    uTime: u.uTime, uWind: u.uWind, foliageInteraction, rootLocal, shrubHeight, pivotMaxAngle,
    leafFlutter: false, common,
  });

  const uBark = uniform(new T.Vector3(barkColor[0], barkColor[1], barkColor[2]));
  const ao = attribute('color', 'vec3');
  let col = (map ? texture(map, uv()).rgb : uBark).mul(ao);
  col = wetDarken(TSL, col, u.uWetness);
  if (u.uSnowCover) {
    const snowW = smoothstep(0.35, 0.9, normalWorld.y).mul(u.uSnowCover);
    col = mix(col, vec3(0.84, 0.88, 0.93), snowW.mul(0.6));
  }
  mat.colorNode = col.mul(cloudShade(TSL, common, cloudUniforms));
  let rgh = float(0.88);
  if (u.uWetness) rgh = mix(rgh, float(0.3), clamp(u.uWetness, 0.0, 1.0).mul(0.7));
  mat.roughnessNode = rgh;
  return mat;
}
