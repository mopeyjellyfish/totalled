// GPU ground scatter: pebbles/clods, twigs/bark chips, fallen leaves/pine cones.
//
// Three camera-following world-snapped ring InstancedMeshes (one draw call each), placed entirely in
// the vertex stage with the same ring-grid mapping as the grass field (ring-grid-tsl.mjs), so pieces
// stay bolted to world space and are recycled at the trailing edge. Ground height/slope come from
// the grass bake's HalfFloat height texture, and the ecology mask (ground-ecology-mask.mjs) decides
// which pieces exist where. Instances below their ecology threshold, or beyond the ring radius,
// shrink smoothly to zero scale; nothing pops.
//
// Resident budget at the default 24 m radius: ~84k triangles (see `computeGroundScatterBudget`).
// Larger radii widen the cell spacing instead of growing the grid, so the budget holds.

import { mulberry32, createTslCommon } from './tsl-common.mjs';
import { createRingGridPlacement, maxRingRadius } from './ring-grid-tsl.mjs';

export const SCATTER_TRI_BUDGET = 90_000;

/** Per-piece triangle budgets (the builders below hit these exactly). */
export const SCATTER_GEOM_TRIS = Object.freeze({
  pebble: 16,
  twig: 24,
  leafCluster: 12,
  pineConeAndBark: 28,
});

/** aScatterMeta.x part ids */
export const SCATTER_PART = Object.freeze({ STONE: 0, TWIG: 1, BARK: 2, LEAF: 3, CONE: 4 });

const BASE_RADIUS = 24.0;

// ---------------------------------------------------------------------------------------------
// Geometry (faceted: every triangle owns its vertices and a flat face normal)
// ---------------------------------------------------------------------------------------------

function createBuilder() {
  return { pos: [], nrm: [], meta: [], tris: 0 };
}

function sub3(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function cross3(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function norm3(v) {
  const l = 1 / Math.max(1e-9, Math.hypot(v[0], v[1], v[2]));
  return [v[0] * l, v[1] * l, v[2] * l];
}

/**
 * Push one triangle. The winding is fixed up so the face normal points away from `inside`
 * (closed solids) or toward +Y-ish `outHint` (open sheets like leaves and chips).
 * meta = (part, heightFrac, shadeVar, 0); heightFrac is the vertex's own y / piece height.
 */
function pushTri(b, a, c, d, { part, inside = null, outHint = null, shade = 0.5, height = 1 }) {
  let p0 = a, p1 = c, p2 = d;
  let n = norm3(cross3(sub3(p1, p0), sub3(p2, p0)));
  const ref = inside
    ? sub3([(p0[0] + p1[0] + p2[0]) / 3, (p0[1] + p1[1] + p2[1]) / 3, (p0[2] + p1[2] + p2[2]) / 3], inside)
    : (outHint ?? [0, 1, 0]);
  if (n[0] * ref[0] + n[1] * ref[1] + n[2] * ref[2] < 0) {
    [p1, p2] = [p2, p1];
    n = [-n[0], -n[1], -n[2]];
  }
  for (const p of [p0, p1, p2]) {
    b.pos.push(p[0], p[1], p[2]);
    b.nrm.push(n[0], n[1], n[2]);
    b.meta.push(part, Math.max(0, Math.min(1, p[1] / Math.max(1e-4, height))), shade, 0);
  }
  b.tris++;
}

function finishGeom(T, b, name) {
  const g = new T.BufferGeometry();
  g.name = name;
  g.setAttribute('position', new T.Float32BufferAttribute(b.pos, 3));
  g.setAttribute('normal', new T.Float32BufferAttribute(b.nrm, 3));
  g.setAttribute('aScatterMeta', new T.Float32BufferAttribute(b.meta, 4));
  g.computeBoundingSphere?.();
  return g;
}

/** Asymmetric faceted stone: 8-vertex jittered equator + offset crown + flat-ish base. 16 tris. */
function pushPebble(b, rand) {
  const R = 0.055;
  const H = 0.045;
  const ring = [];
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2 + (rand() - 0.5) * 0.35;
    const r = R * (0.72 + rand() * 0.5) * (k % 2 ? 1.0 : 0.88);
    ring.push([Math.cos(a) * r * 1.25, H * (0.30 + rand() * 0.18), Math.sin(a) * r * 0.85]);
  }
  const top = [(rand() - 0.5) * R * 0.5, H, (rand() - 0.5) * R * 0.4];
  const bottom = [0, -H * 0.05, 0];
  const inside = [0, H * 0.4, 0];
  const shade = rand();
  for (let k = 0; k < 8; k++) {
    const a = ring[k];
    const c = ring[(k + 1) % 8];
    pushTri(b, top, a, c, { part: SCATTER_PART.STONE, inside, shade, height: H });
    pushTri(b, bottom, c, a, { part: SCATTER_PART.STONE, inside, shade, height: H });
  }
}

/** Open triangular-prism tube along a polyline. 6 tris per segment. */
function pushTube(b, pts, radii, part, height, shade) {
  const SIDES = 3;
  const rings = pts.map((p, i) => {
    const q = pts[Math.min(pts.length - 1, i + 1)];
    const o = pts[Math.max(0, i - 1)];
    const t = norm3(sub3(q, o));
    const up = Math.abs(t[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    const s = norm3(cross3(t, up));
    const u = cross3(s, t);
    return Array.from({ length: SIDES }, (_, k) => {
      const a = (k / SIDES) * Math.PI * 2 + 0.5;
      const ca = Math.cos(a) * radii[i];
      const sa = Math.sin(a) * radii[i];
      return [p[0] + s[0] * ca + u[0] * sa, p[1] + s[1] * ca + u[1] * sa, p[2] + s[2] * ca + u[2] * sa];
    });
  });
  for (let i = 0; i < pts.length - 1; i++) {
    const inside = [(pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2, (pts[i][2] + pts[i + 1][2]) / 2];
    for (let k = 0; k < SIDES; k++) {
      const a0 = rings[i][k];
      const a1 = rings[i][(k + 1) % SIDES];
      const b0 = rings[i + 1][k];
      const b1 = rings[i + 1][(k + 1) % SIDES];
      pushTri(b, a0, a1, b1, { part, inside, shade, height });
      pushTri(b, a0, b1, b0, { part, inside, shade, height });
    }
  }
}

/** Gnarled forked branchlet lying on the soil: 3-segment main stem + 1-segment fork. 24 tris. */
function pushTwig(b, rand) {
  const L = 0.30 + rand() * 0.08;
  const H = 0.03;
  const main = [];
  for (let i = 0; i <= 3; i++) {
    const t = i / 3;
    main.push([
      (t - 0.5) * L,
      0.010 + Math.sin(t * Math.PI) * 0.012 + (rand() - 0.5) * 0.004,
      Math.sin(t * 5.1 + rand()) * 0.018,
    ]);
  }
  const shade = rand();
  pushTube(b, main, [0.0105, 0.0085, 0.0068, 0.0045], SCATTER_PART.TWIG, H, shade);
  const root = main[1];
  const fa = 0.75 + rand() * 0.35;
  const fl = 0.11 + rand() * 0.04;
  const tip = [root[0] + Math.cos(fa) * fl, 0.008, root[2] + Math.sin(fa) * fl];
  pushTube(b, [root, tip], [0.0062, 0.0035], SCATTER_PART.TWIG, H, shade);
}

/** Curled bark chip: 3x2 vertex curved slab, top + underside. 8 tris (4 + 4). */
function pushBarkChip(b, rand, ox, oz, yaw) {
  const W = 0.055 + rand() * 0.02;
  const Lc = 0.085 + rand() * 0.03;
  const curl = 0.010 + rand() * 0.006;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const H = 0.028;
  const pt = (u, v, dy) => {
    const lx = (u - 0.5) * W;
    const lz = (v - 0.5) * Lc;
    const y = 0.004 + curl * (2 * (u - 0.5)) ** 2 + dy;
    return [ox + lx * cy - lz * sy, y, oz + lx * sy + lz * cy];
  };
  const shade = rand();
  const grid = (dy) => [[0, 0], [0.5, 0], [1, 0], [0, 1], [0.5, 1], [1, 1]].map(([u, v]) => pt(u, v, dy));
  const top = grid(0.006);
  const bot = grid(0);
  const quads = [[0, 1, 4, 3], [1, 2, 5, 4]];
  for (const [a, c, d, e] of quads) {
    pushTri(b, top[a], top[c], top[d], { part: SCATTER_PART.BARK, outHint: [0, 1, 0], shade, height: H });
    pushTri(b, top[a], top[d], top[e], { part: SCATTER_PART.BARK, outHint: [0, 1, 0], shade, height: H });
    pushTri(b, bot[a], bot[c], bot[d], { part: SCATTER_PART.BARK, outHint: [0, -1, 0], shade, height: H });
    pushTri(b, bot[a], bot[d], bot[e], { part: SCATTER_PART.BARK, outHint: [0, -1, 0], shade, height: H });
  }
}

/** Pine cone lying on its side: spindle with two 5-vertex scale rings. 20 tris (5 + 10 + 5). */
function pushPineCone(b, rand, ox, oz, yaw) {
  const L = 0.085 + rand() * 0.02;
  const R = 0.026 + rand() * 0.006;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const place = (ax, ry, rz) => [ox + ax * cy - rz * sy, R + ry, oz + ax * sy + rz * cy];
  const base = place(-L * 0.5, 0, 0);
  const tip = place(L * 0.5, 0, 0);
  const ringAt = (ax, r, twist) => Array.from({ length: 5 }, (_, k) => {
    const a = (k / 5) * Math.PI * 2 + twist;
    return place(ax, Math.sin(a) * r, Math.cos(a) * r);
  });
  const r1 = ringAt(-L * 0.15, R, 0);
  const r2 = ringAt(L * 0.22, R * 0.78, Math.PI / 5); // staggered: scales spiral
  const inside = place(0, 0, 0);
  const shade = rand();
  const H = 2 * R;
  for (let k = 0; k < 5; k++) {
    const k1 = (k + 1) % 5;
    pushTri(b, base, r1[k], r1[k1], { part: SCATTER_PART.CONE, inside, shade, height: H });
    pushTri(b, r1[k], r1[k1], r2[k], { part: SCATTER_PART.CONE, inside, shade, height: H });
    pushTri(b, r1[k1], r2[k1], r2[k], { part: SCATTER_PART.CONE, inside, shade, height: H });
    pushTri(b, r2[k], r2[k1], tip, { part: SCATTER_PART.CONE, inside, shade, height: H });
  }
}

/** Three curled, midrib-folded dry leaves overlapping on the soil. 12 tris (4 per leaf). */
function pushLeafCluster(b, rand) {
  const H = 0.03;
  for (let i = 0; i < 3; i++) {
    const ang = (i / 3) * Math.PI * 2 + (rand() - 0.5) * 1.2;
    const ox = Math.cos(ang) * 0.035;
    const oz = Math.sin(ang) * 0.035;
    const dir = ang + (rand() - 0.5) * 1.4;
    const dx = Math.cos(dir);
    const dz = Math.sin(dir);
    const sx = -dz;
    const sz = dx;
    const len = 0.075 + rand() * 0.035;
    const wid = 0.024 + rand() * 0.010;
    const curl = 0.010 + rand() * 0.010;   // rims curl up as the leaf dries
    const lift = 0.002 + i * 0.003;         // later leaves rest on earlier ones
    const at = (along, side, y) => [ox + dx * along + sx * side, y, oz + dz * along + sz * side];
    const baseP = at(0, 0, lift + 0.002);
    const tipP = at(len, 0, lift + curl * 0.8);
    const keel = at(len * 0.5, 0, lift);
    const left = at(len * 0.45, -wid, lift + curl);
    const right = at(len * 0.45, wid, lift + curl);
    const shade = rand();
    const opt = { part: SCATTER_PART.LEAF, outHint: [0, 1, 0], shade, height: H };
    pushTri(b, baseP, left, keel, opt);
    pushTri(b, baseP, keel, right, opt);
    pushTri(b, left, tipP, keel, opt);
    pushTri(b, keel, tipP, right, opt);
  }
}

/** ~16 tris: organic asymmetric faceted river/soil stone. */
export function buildPebbleStoneGeom(T, seed = 11) {
  const b = createBuilder();
  pushPebble(b, mulberry32(seed));
  return finishGeom(T, b, 'SCATTER_PEBBLE');
}

/** ~24 tris: gnarled forked dead branchlet. */
export function buildFallenTwigGeom(T, seed = 22) {
  const b = createBuilder();
  pushTwig(b, mulberry32(seed));
  return finishGeom(T, b, 'SCATTER_TWIG');
}

/** ~12 tris: 3 curled dried leaves resting on soil. */
export function buildCurledLeafClusterGeom(T, seed = 33) {
  const b = createBuilder();
  pushLeafCluster(b, mulberry32(seed));
  return finishGeom(T, b, 'SCATTER_LEAF_CLUSTER');
}

/** ~28 tris: pine cone (20) + weathered bark chip (8). */
export function buildPineConeAndBarkGeom(T, seed = 44) {
  const b = createBuilder();
  const rand = mulberry32(seed);
  pushPineCone(b, rand, -0.03, 0, 0.3);
  pushBarkChip(b, rand, 0.075, 0.02, 1.2);
  return finishGeom(T, b, 'SCATTER_PINECONE_BARK');
}

/** Draw call 2: twig (24) + bark chip (8) = 32 tris; the shader shows one or the other per instance. */
function buildTwigAndChipGeom(T, seed = 22) {
  const b = createBuilder();
  const rand = mulberry32(seed);
  pushTwig(b, rand);
  pushBarkChip(b, rand, 0, 0, 0.4);
  return finishGeom(T, b, 'SCATTER_TWIG_CHIP');
}

/** Draw call 3: leaf cluster (12) + pine cone (20) = 32 tris; one or the other per instance. */
function buildLeafAndConeGeom(T, seed = 33) {
  const b = createBuilder();
  const rand = mulberry32(seed);
  pushLeafCluster(b, rand);
  pushPineCone(b, rand, 0, 0, 0.8);
  return finishGeom(T, b, 'SCATTER_LEAF_CONE');
}

export function scatterGeomTriCount(g) {
  return (g.index ? g.index.count : g.attributes.position.count) / 3;
}

// ---------------------------------------------------------------------------------------------
// Ring layout + budget
// ---------------------------------------------------------------------------------------------

const RING_DEFS = [
  { key: 'pebbles', baseSpacing: 1.2, seed: 3.0, build: T => buildPebbleStoneGeom(T) },
  { key: 'twigs', baseSpacing: 1.9, seed: 19.0, build: T => buildTwigAndChipGeom(T) },
  { key: 'leaves', baseSpacing: 1.7, seed: 31.0, build: T => buildLeafAndConeGeom(T) },
];

/** Grid layout per ring. Spacing grows with the radius so the instance count stays fixed. */
export function computeScatterRingLayout(outerRadius = BASE_RADIUS) {
  if (!(outerRadius > 0)) throw new Error('computeScatterRingLayout: outerRadius must be > 0');
  const k = Math.max(1, outerRadius / BASE_RADIUS);
  return RING_DEFS.map(d => {
    const spacing = d.baseSpacing * k;
    const gridN = Math.ceil((2 * (outerRadius + spacing)) / spacing);
    return { key: d.key, spacing, gridN, seed: d.seed, maxRadius: maxRingRadius(gridN, spacing) };
  });
}

/** Resident triangle budget (every instance's triangles are submitted even when scaled to zero). */
export function computeGroundScatterBudget(T, { outerRadius = BASE_RADIUS } = {}) {
  const layout = computeScatterRingLayout(outerRadius);
  const rings = layout.map((l, i) => {
    const geom = RING_DEFS[i].build(T);
    const trisPerInstance = scatterGeomTriCount(geom);
    geom.dispose?.();
    const instances = l.gridN * l.gridN;
    return { name: l.key, gridN: l.gridN, spacing: l.spacing, instances, trisPerInstance, tris: instances * trisPerInstance };
  });
  return { rings, totalTris: rings.reduce((a, r) => a + r.tris, 0), drawCalls: rings.length };
}

// ---------------------------------------------------------------------------------------------
// Material
// ---------------------------------------------------------------------------------------------

const BIOME_PALETTES = {
  // Florida sand/clay, slash-pine duff, live-oak leaves
  gatorback: {
    stoneA: [0.44, 0.42, 0.38], stoneB: [0.50, 0.38, 0.23], clod: [0.27, 0.17, 0.10],
    woodA: [0.25, 0.18, 0.12], woodB: [0.42, 0.40, 0.36], bark: [0.20, 0.13, 0.085],
    leafRusset: [0.32, 0.13, 0.05], leafAmber: [0.46, 0.29, 0.09], leafOlive: [0.20, 0.19, 0.07],
    cone: [0.33, 0.20, 0.09],
  },
  // Piedmont red clay, hardwood litter
  piedmont: {
    stoneA: [0.40, 0.39, 0.37], stoneB: [0.52, 0.34, 0.22], clod: [0.36, 0.18, 0.10],
    woodA: [0.23, 0.17, 0.12], woodB: [0.38, 0.37, 0.34], bark: [0.19, 0.13, 0.09],
    leafRusset: [0.36, 0.14, 0.06], leafAmber: [0.50, 0.33, 0.11], leafOlive: [0.22, 0.20, 0.08],
    cone: [0.31, 0.19, 0.09],
  },
};

function createScatterMaterial(T, TSL, common, cfg) {
  const {
    float, vec2, vec3, uniform, attribute, varying, texture,
    positionLocal, positionWorld, cameraPosition, transformNormalToView,
    sin, cos, sqrt, max, clamp, mix, smoothstep, step, length, normalize, dot, pow, cross,
  } = TSL;
  const { evalCloudShadow } = common;
  const {
    name, kind, placement, heightTex, ecologyMaskTex, uBounds, uBaseY,
    uSunDir, uDaylight, cloudUniforms, uWetness, uSnowCover, pal,
  } = cfg;

  const mat = new T.MeshStandardNodeMaterial();
  mat.name = name;
  mat.side = T.DoubleSide; // leaves and chips are open sheets
  mat.metalness = 0.0;
  mat.envMapIntensity = 0.12;

  const meta = attribute('aScatterMeta', 'vec4');
  const nrmAttr = attribute('normal', 'vec3');
  const part = meta.x;
  const isPart = id => step(id - 0.5, part).mul(step(part, id + 0.5));

  const { worldXZ, hash4: h, ringScale } = placement;

  // --- terrain + ecology lookup (vertex stage, explicit LOD 0; u = x, v = -z) ---
  const bakeUV = vec2(
    worldXZ.x.sub(uBounds.x).div(uBounds.z),
    worldXZ.y.negate().sub(uBounds.y).div(uBounds.w),
  );
  const inside = step(0.0, bakeUV.x).mul(step(bakeUV.x, 1.0)).mul(step(0.0, bakeUV.y)).mul(step(bakeUV.y, 1.0));
  const hS = texture(heightTex, bakeUV).level(0);
  const eco = texture(ecologyMaskTex, bakeUV).level(0);
  const groundY = hS.x.add(uBaseY);
  const slopeNx = hS.y;
  const slopeNz = hS.z;
  const slopeNy = sqrt(max(float(1.0).sub(slopeNx.mul(slopeNx)).sub(slopeNz.mul(slopeNz)), float(0.05)));
  const litter = eco.x;
  const moss = eco.y;
  const needles = eco.z;
  const crust = eco.w;

  // --- ecology weight + per-instance variant selection ---
  let weight;
  let altSel;   // 1 -> show the alternate part (clod / bark chip / pine cone)
  let embed;    // fraction of the piece's height sunk into the soil
  if (kind === 'pebbles') {
    weight = clamp(crust.mul(litter.mul(0.7).oneMinus()).add(litter.oneMinus().mul(0.10)), 0.0, 1.0);
    altSel = step(h.x, crust.mul(0.55));          // clods in the driest crust
    embed = 0.35;
  } else if (kind === 'twigs') {
    weight = clamp(litter.mul(0.8).add(needles.mul(0.6)), 0.0, 1.0);
    const pineFrac = needles.div(max(litter.add(needles), float(1e-3)));
    altSel = step(h.x, pineFrac.mul(0.7).add(0.12)); // pine bark chips under pines
    embed = 0.15;
  } else {
    weight = clamp(litter.add(needles.mul(0.8)).add(moss.mul(0.35)), 0.0, 1.0);
    const pineFrac = needles.div(max(litter.add(needles).add(moss.mul(0.35)), float(1e-3)));
    altSel = step(h.x, pineFrac);                   // cones where needles dominate
    embed = 0.05;
  }
  const altParts = kind === 'pebbles' ? null : (kind === 'twigs' ? isPart(SCATTER_PART.BARK) : isPart(SCATTER_PART.CONE));
  const partVis = altParts ? mix(altSel.oneMinus(), altSel, altParts) : float(1.0);

  // Threshold floor of 0.12: bare ground (weight 0) never grows a piece; edges stay strictly ascending
  const thr = h.z.mul(0.75).add(0.12);
  const presence = smoothstep(thr, thr.add(0.1), weight);
  const sizeVar = mix(float(0.7), float(1.35), h.y);
  // Clods are chunkier than pebbles
  const clodBoost = kind === 'pebbles' ? mix(float(1.0), float(1.3), altSel) : float(1.0);
  const scale = sizeVar.mul(clodBoost).mul(presence).mul(ringScale).mul(inside).mul(partVis);

  // --- yaw, then align local up to the terrain normal (right-handed frame: T ~ +X, B ~ +Z) ---
  const yaw = h.w.mul(6.2831853);
  const cy = cos(yaw);
  const sy = sin(yaw);
  const rotY = v => vec3(v.x.mul(cy).sub(v.z.mul(sy)), v.y, v.x.mul(sy).add(v.z.mul(cy)));
  const nG = normalize(vec3(slopeNx, slopeNy, slopeNz));
  const tG = normalize(cross(vec3(0.0, 0.0, -1.0), nG));
  const bG = cross(tG, nG);
  const toFrame = v => tG.mul(v.x).add(nG.mul(v.y)).add(bG.mul(v.z));

  const lp = rotY(positionLocal).mul(scale);
  const sink = float(embed * 0.05).mul(scale); // ~embed x typical piece height (5 cm)
  const off = toFrame(lp);
  mat.positionNode = vec3(
    worldXZ.x.add(off.x),
    groundY.add(off.y).sub(sink),
    worldXZ.y.add(off.z),
  );

  const nWorld = normalize(toFrame(rotY(nrmAttr)));
  const vN = varying(nWorld, 'vScatterN');
  const vMeta = varying(meta, 'vScatterMeta');
  const vHash = varying(h, 'vScatterHash');
  const vEco = varying(eco, 'vScatterEco');
  const vAlt = varying(altSel, 'vScatterAlt');

  // --- fragment colour ---
  const fPart = vMeta.x;
  const fH = vMeta.y;
  const fShade = vMeta.z;
  const fIs = id => step(id - 0.5, fPart).mul(step(fPart, id + 0.5));
  const c3 = a => vec3(a[0], a[1], a[2]);
  const tone = vHash.y.mul(0.6).add(fShade.mul(0.4));

  const stone = mix(mix(c3(pal.stoneA), c3(pal.stoneB), tone), c3(pal.clod), kind === 'pebbles' ? vAlt : float(0.0));
  const wood = mix(c3(pal.woodA), c3(pal.woodB), smoothstep(0.55, 0.9, tone)); // some twigs bleach silver-grey
  const bark = c3(pal.bark).mul(mix(float(0.85), float(1.15), tone));
  let leaf = mix(c3(pal.leafRusset), c3(pal.leafAmber), smoothstep(0.2, 0.75, tone));
  // Leaves in mossy damp ground keep an olive cast and rot darker
  leaf = mix(leaf, c3(pal.leafOlive), vEco.y.mul(0.55).mul(vHash.z));
  const cone = c3(pal.cone).mul(sin(fH.mul(18.0).add(vHash.x.mul(6.0))).mul(0.12).add(0.92)); // scale bands

  let col = stone.mul(fIs(SCATTER_PART.STONE))
    .add(wood.mul(fIs(SCATTER_PART.TWIG)))
    .add(bark.mul(fIs(SCATTER_PART.BARK)))
    .add(leaf.mul(fIs(SCATTER_PART.LEAF)))
    .add(cone.mul(fIs(SCATTER_PART.CONE)));
  // Contact darkening where the piece meets the soil
  col = col.mul(mix(float(0.62), float(1.0), smoothstep(0.0, 0.45, fH)));

  const wXZ = vec2(positionWorld.x, positionWorld.z);
  if (cloudUniforms) {
    col = col.mul(evalCloudShadow(wXZ, cloudUniforms.uCloudOffset, cloudUniforms.uSunDir, cloudUniforms.uCloudCover, cloudUniforms.uDaylight));
  }

  let rgh = float(0.88)
    .sub(fIs(SCATTER_PART.STONE).mul(mix(float(0.18), float(0.0), kind === 'pebbles' ? vAlt : float(0.0))))
    .add(fIs(SCATTER_PART.LEAF).mul(0.02));
  if (uWetness) {
    // Porous darkening, never blue; wet stones get a glossy film
    const wet = clamp(uWetness, 0.0, 1.0);
    const deep = pow(max(col, vec3(0.002)), vec3(wet.mul(0.3).add(1.0))).mul(0.78);
    col = mix(col, deep, wet.mul(0.9));
    rgh = mix(rgh, mix(float(0.45), float(0.18), fIs(SCATTER_PART.STONE)), wet.mul(0.8));
  }
  if (uSnowCover) {
    const upness = smoothstep(0.2, 0.8, normalize(vN).y);
    col = mix(col, vec3(0.86, 0.90, 0.95), clamp(uSnowCover, 0.0, 1.0).mul(upness).mul(0.8));
  }

  // Thin dry leaves glow a little when backlit by a low sun
  const camVec = cameraPosition.sub(positionWorld);
  const viewDir = camVec.div(max(float(0.01), length(camVec)));
  const backLit = pow(clamp(dot(viewDir.negate(), uSunDir), 0.0, 1.0), float(3.0));
  const sunElev = uDaylight
    ? clamp(uSunDir.y.mul(3.0), 0.0, 1.0).mul(uDaylight)
    : clamp(uSunDir.y.mul(3.0), 0.0, 1.0);
  const sss = col.mul(vec3(1.10, 0.78, 0.36)).mul(backLit.mul(0.55)).mul(sunElev).mul(fIs(SCATTER_PART.LEAF));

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
 * Create the 3-draw-call GPU ground scatter.
 *
 * @param {object} T    three/webgpu namespace
 * @param {object} TSL  three/tsl namespace
 * @param {object} o
 * @param {Texture} o.heightTex       grass bake HalfFloat RGBA: R = groundY - baseY (baseY in userData), G = normal.x, B = normal.z
 * @param {Texture} o.ecologyMaskTex  RGBA8 ecology mask (R litter, G moss, B needles, A crust)
 * @param {{minX:number,maxX:number,minY:number,maxY:number}} o.worldBounds  Blender-XY bounds shared by both textures
 * @param {Node} o.uSunDir           vec3 uniform, world sun direction
 * @param {Node} [o.uDaylight]
 * @param {{uCloudOffset, uSunDir, uCloudCover, uDaylight}} [o.cloudUniforms]
 * @param {Node} [o.uWetness]
 * @param {Node} [o.uSnowCover]
 * @param {'gatorback'|'piedmont'} [o.biome='gatorback']
 * @param {number} [o.outerRadius=24]
 * @returns {{ group, update(cameraPos), getStats(), dispose() }}
 */
export function createGroundScatterGpu(T, TSL, {
  name = 'GROUND_SCATTER_GPU',
  heightTex,
  ecologyMaskTex,
  worldBounds,
  uSunDir,
  uDaylight = null,
  cloudUniforms = null,
  uWetness = null,
  uSnowCover = null,
  biome = 'gatorback',
  outerRadius = BASE_RADIUS,
} = {}) {
  if (!heightTex || !ecologyMaskTex || !worldBounds) throw new Error('createGroundScatterGpu: heightTex, ecologyMaskTex and worldBounds are required');
  if (!uSunDir) throw new Error('createGroundScatterGpu: uSunDir uniform is required');

  const { uniform } = TSL;
  const common = createTslCommon(TSL);
  const pal = BIOME_PALETTES[biome] ?? BIOME_PALETTES.gatorback;

  const uCamXZ = uniform(new T.Vector2(0, 0));
  const uBounds = uniform(new T.Vector4(
    worldBounds.minX, worldBounds.minY,
    worldBounds.maxX - worldBounds.minX, worldBounds.maxY - worldBounds.minY,
  ));
  const uBaseY = uniform(heightTex.userData?.baseY ?? 0);

  const group = new T.Group();
  group.name = name;

  const layout = computeScatterRingLayout(outerRadius);
  const rings = layout.map((l, i) => {
    const placement = createRingGridPlacement(TSL, {
      gridN: l.gridN,
      spacing: l.spacing,
      outerRadius,
      uCamXZ,
      seed: l.seed,
    });
    const geom = RING_DEFS[i].build(T);
    const material = createScatterMaterial(T, TSL, common, {
      name: `${name}_${l.key.toUpperCase()}_TSL`,
      kind: l.key, placement, heightTex, ecologyMaskTex, uBounds, uBaseY,
      uSunDir, uDaylight, cloudUniforms, uWetness, uSnowCover, pal,
    });
    const count = l.gridN * l.gridN;
    const mesh = new T.InstancedMesh(geom, material, count);
    mesh.name = `${name}_${l.key}`;
    // Placement lives in the vertex shader; CPU bounds are meaningless
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    group.add(mesh);
    return { key: l.key, mesh, geom, material, count, spacing: l.spacing, trisPerInstance: scatterGeomTriCount(geom) };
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
        spacing: r.spacing,
        outerRadius,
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
      rings.length = 0;
    },
  };
}
