// Placerville Dirt Demolition Derby Arena (1/4-Mile / 402.78 m High-Banked Clay/Sand Oval)
// + Real 1-Meter USGS 3DEP Airborne LiDAR Sierra Nevada Foothills (`38.7261° N, 120.8322° W`).
// Exact 1:1 analytical mirror of `sim/src/water_terrain.rs` & `sim/src/lidar_placerville_data.rs`!

import { samplePlacervilleLidarM } from './lidar-placerville-data.mjs';

let _activeMapId = 0;
export function setActiveMapId(_id) { _activeMapId = 0; }
export function getActiveMapId() { return _activeMapId; }

export const OVAL_HALF_STRAIGHT = 52.0;
export const OVAL_TURN_R = 31.0;
export const OVAL_HALF_WIDTH = 9.0;
export const OVAL_SAND_OUTER = 10.6;
export const OVAL_GRAVEL_OUTER = 11.3;
export const OVAL_BARRIER_OFFSET = 11.5;

export const ARENA_INNER_TYRES = Object.freeze([
  [52.0 + 21.2 * 0.38268, -21.2 * 0.92388],
  [52.0 + 21.2 * 0.92388, -21.2 * 0.38268],
  [52.0 + 21.2 * 0.92388,  21.2 * 0.38268],
  [52.0 + 21.2 * 0.38268,  21.2 * 0.92388],
  [-52.0 - 21.2 * 0.38268,  21.2 * 0.92388],
  [-52.0 - 21.2 * 0.92388,  21.2 * 0.38268],
  [-52.0 - 21.2 * 0.92388, -21.2 * 0.38268],
  [-52.0 - 21.2 * 0.38268, -21.2 * 0.92388],
]);
export const ARENA_INNER_TYRE_RADIUS_M = 0.85;
export const ARENA_INNER_TYRE_HEIGHT_M = 1.05;

// Natural spring-fed shallow fairgrounds infield pond (exact 1:1 mirror of `sim/src/water_terrain.rs`)
export const CENTER_POND_X = 24.0;
export const CENTER_POND_Y = 2.0;
export const CENTER_POND_RX = 10.5;
export const CENTER_POND_RY = 6.8;
export const CENTER_POND_DEPTH_M = 0.44;
export const POND_CENTER_X = CENTER_POND_X;
export const POND_CENTER_Y = CENTER_POND_Y;
export const POND_RX = CENTER_POND_RX;
export const POND_RY = CENTER_POND_RY;
export const POND_MAX_DEPTH_M = CENTER_POND_DEPTH_M;

export const HYDRO_BOUNDS = Object.freeze({
  minX: -120.0,
  maxX: 120.0,
  minY: -70.0,
  maxY: 70.0,
});

function smoothstep(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

export function ovalSignedOffset(x, y) {
  const cx = Math.max(-OVAL_HALF_STRAIGHT, Math.min(OVAL_HALF_STRAIGHT, x));
  const r = Math.hypot(x - cx, y);
  return r - OVAL_TURN_R;
}

export function ovalOutwardDir(x, y) {
  const cx = Math.max(-OVAL_HALF_STRAIGHT, Math.min(OVAL_HALF_STRAIGHT, x));
  const dx = x - cx;
  const dy = y;
  const r = Math.hypot(dx, dy);
  return r > 1e-6 ? [dx / r, dy / r] : [0, -1];
}

export function ovalBaseGradeM(x) {
  const t = smoothstep(-95.0, 95.0, x);
  return 1.10 * (1.0 - t);
}

export function ovalBankTan(x) {
  const tanStraight = 0.0419; // tan(2.4 deg)
  const tanTurn = 0.3346;     // tan(18.5 deg) high-banked soil bowl ends!
  const turnW = smoothstep(32.0, 58.0, Math.abs(x));
  return tanStraight + turnW * (tanTurn - tanStraight);
}

export function centerPondNormR(x, y) {
  const dx = (x - CENTER_POND_X) / CENTER_POND_RX;
  const dy = (y - CENTER_POND_Y) / CENTER_POND_RY;
  const ang = Math.atan2(dy, dx);
  const lobe = 1.0 + 0.14 * Math.sin(ang * 2.0 + 0.6) + 0.08 * Math.cos(ang * 3.0 - 0.9);
  return Math.hypot(dx, dy) / lobe;
}
export function pondNormR(x, y) { return centerPondNormR(x, y); }
export function pondWaterZ(wetness = 0.0) {
  return ovalBaseGradeM(CENTER_POND_X) - 0.17 + Math.max(0, Math.min(1, wetness)) * 0.05;
}

function smoothTabletop(x, x0, x1, x2, x3) {
  if (x <= x0 || x >= x3) return 0.0;
  if (x < x1) return smoothstep(x0, x1, x);
  if (x <= x2) return 1.0;
  return 1.0 - smoothstep(x2, x3, x);
}

/**
 * Exact 1:1 mirror of `sim/src/water_terrain.rs::dirt_jump_height_m`:
 * Clean flat South frontstretch + ONE SINGLE BIG `+2.35 m` earthen soil tabletop jump
 * on the North backstretch (`x ≈ 0, y ≈ +31`, heading West -X).
 */
export function dirtJumpHeightM(x, y) {
  // The tabletop and backstretch masks are identically zero outside
  // this footprint. Most ground queries can skip the second oval radius.
  if (x <= -20 || x >= 19 || y <= 14) return 0;
  const offset = ovalSignedOffset(x, y);
  const ovalW = smoothstep(-10.8, -8.2, offset) * (1.0 - smoothstep(9.2, 11.2, offset));
  const backY = smoothstep(14.0, 21.0, y);
  return 2.35 * smoothTabletop(x, -20.0, -2.0, 4.0, 19.0) * ovalW * backY;
}

export function soilJumpMask(x, y) {
  return Math.max(0, Math.min(1, dirtJumpHeightM(x, y) / 0.35));
}

function roundedBoxSdfJS(x, y, cx, cy, hx, hy, r) {
  const qx = Math.abs(x - cx) - Math.max(0, hx - r);
  const qy = Math.abs(y - cy) - Math.max(0, hy - r);
  return Math.hypot(Math.max(0, qx), Math.max(0, qy)) + Math.min(0, Math.max(qx, qy)) - r;
}

/**
 * Normalized `[0..1]` weathered cracked-tarmac pit paddock & staging apron mask (`T2A`).
 * Exact 1:1 mirror of `sim/src/water_terrain.rs::tarmac_pad_mask` (Blender XY metres).
 */
export function tarmacPadMask(x, y) {
  const dMain = roundedBoxSdfJS(x, y, -4.0, -15.1, 15.5, 7.3, 2.4);
  const dEast = roundedBoxSdfJS(x, y, 15.5, -19.2, 7.5, 3.4, 1.8);
  const d = Math.min(dMain, dEast);
  const edgeWobble = 0.24 * Math.sin(x * 0.42 + y * 0.37) + 0.14 * Math.cos(x * 0.91 - y * 0.76);
  return Math.max(0, Math.min(1, 1.0 - smoothstep(-0.65, 0.95, d + edgeWobble)));
}

/**
 * Normalized `[0..1]` dedicated north-west infield granular golden-sand wash pit (`T2A`).
 * Exact 1:1 mirror of `sim/src/water_terrain.rs::sand_wash_mask` (Blender XY metres).
 */
export function sandWashMask(x, y) {
  const dx = (x + 14.0) / 11.5;
  const dy = (y - 11.5) / 6.2;
  const ang = Math.atan2(dy, dx);
  const lobe = 1.0 + 0.12 * Math.sin(ang * 2.0 - 0.5) + 0.06 * Math.cos(ang * 3.0 + 1.1);
  const r = Math.hypot(dx, dy) / lobe;
  return Math.max(0, Math.min(1, 1.0 - smoothstep(0.68, 1.12, r)));
}

/**
 * Shared analytical Mid-Heat Raced-In Placerville speedway surface pre-wear (metres, Blender XY).
 * Exact 1:1 mirror of `sim/src/soft_terrain.rs::speedway_prewear_m` so Rust 240 Hz suspension &
 * steering physically feel the exact same 4 pre-carved racing grooves, Turn 1/3 braking washboard
 * chatter, +10 cm banked loose outer sand cushion lip, and pitted dirt undulations that the GPU renders!
 */
export function speedwayPrewearM(x, y) {
  const off = ovalSignedOffset(x, y);
  if (x < -96.0 || x > 96.0 || y < -48.0 || y > 48.0 || off > OVAL_BARRIER_OFFSET) return 0.0;

  const jumpM = soilJumpMask(x, y);
  const tarmacM = tarmacPadMask(x, y);
  const inInfield = (1.0 - smoothstep(-10.5, -7.2, off)) * (1.0 - jumpM * 0.92);
  const mdx = (x + 32.0) / 9.0;
  const mdy = y / 6.5;
  const mudHollow = Math.exp(-(mdx * mdx + mdy * mdy)) * inInfield;
  const wGrass = Math.max(0.0, Math.min(1.0, inInfield * (1.0 - mudHollow * 0.82) * (1.0 - tarmacM)));
  const onDirt = (1.0 - wGrass) * (1.0 - jumpM * 0.85) * (1.0 - tarmacM);
  const wallSafe = 1.0 - smoothstep(OVAL_BARRIER_OFFSET - 1.4, OVAL_BARRIER_OFFSET - 0.3, off);

  // Organic racing-line wander so pre-carved ruts never look like sterile concentric rings
  const w1 = Math.sin(x * 0.085 + y * 0.062) * 0.90
    + Math.cos(x * 0.19 - y * 0.14) * 0.48
    + Math.sin(x * 0.37 + y * 0.29) * 0.22;
  const wOff = off + w1;

  // 4 sculpted mid-heat racing grooves (-4.8..-7.2 cm) + flanking pushed-up berms (+3.2..3.8 cm)
  const laneA = 1.0 - smoothstep(0.0, 1.30, Math.abs(wOff + 5.0));
  const laneB = 1.0 - smoothstep(0.0, 1.45, Math.abs(wOff + 1.4));
  const laneC = 1.0 - smoothstep(0.0, 1.38, Math.abs(wOff - 2.2));
  const laneD = 1.0 - smoothstep(0.0, 1.25, Math.abs(wOff - 5.2));
  const grooveCut = Math.max(
    Math.max(laneA * 0.054, laneB * 0.068),
    Math.max(laneC * 0.058, laneD * 0.048),
  );
  const bermAB = smoothstep(0.85, 1.65, Math.abs(wOff + 1.4))
    * (1.0 - smoothstep(1.65, 2.55, Math.abs(wOff + 1.4))) * 0.036;
  const bermCD = smoothstep(0.80, 1.55, Math.abs(wOff - 2.2))
    * (1.0 - smoothstep(1.55, 2.40, Math.abs(wOff - 2.2))) * 0.030;
  const laneBerm = Math.max(bermAB, bermCD);

  // Raised +10.5 cm banked loose outer ochre clay/sand cushion lip along the high line
  const cushionPeak = smoothstep(5.4, 7.8, wOff) * (1.0 - smoothstep(8.2, 10.6, off)) * 0.105;

  // Warped Turn 1 & Turn 3 braking-zone washboard chatter bumps
  const brakeZone = smoothstep(16.0, 38.0, Math.abs(x))
    * (1.0 - smoothstep(42.0, 54.0, Math.abs(x)))
    * (1.0 - smoothstep(6.2, 8.8, Math.abs(off)));
  const washWarp = Math.sin(x * 0.24 + y * 0.31) * 2.1 + Math.cos(y * 0.52 - x * 0.18) * 1.4;
  const washboard = Math.sin(x * 2.15 + washWarp) * 0.015 * brakeZone;

  // Multi-scale organic dirt undulations & pitted derby hollows
  const lump = Math.sin(x * 0.42 + Math.cos(y * 0.37) * 1.8)
    * Math.cos(y * 0.48 - Math.sin(x * 0.31) * 1.5) * 0.028
    + Math.sin(x * 1.15 - y * 0.95) * 0.012;

  const dH = (cushionPeak + laneBerm + washboard + lump - grooveCut) * onDirt * wallSafe
    + lump * 0.54 * wGrass;
  return Math.max(-0.15, Math.min(0.15, dH));
}

export function apronElevationBlender(x, y) {
  const offset = ovalSignedOffset(x, y);
  const baseGrade = ovalBaseGradeM(x);
  const bankTan = ovalBankTan(x);

  const trackU = Math.max(0, Math.min(1, (offset + OVAL_HALF_WIDTH) / (OVAL_HALF_WIDTH * 2.0)));
  const progU = 0.78 * trackU + 0.22 * trackU * trackU;
  const trackBankH = progU * (OVAL_HALF_WIDTH * 2.0) * bankTan;

  const cushionExtra = offset > OVAL_HALF_WIDTH
    ? Math.min(3.5, offset - OVAL_HALF_WIDTH) * bankTan * 0.45
    : 0.0;

  const dirtWave = (0.042 * Math.sin(x * 0.062 + 0.4) * Math.cos(y * 0.078 - 0.3)
    + 0.025 * Math.cos(x * 0.125 - y * 0.095))
    * smoothstep(-28.0, -6.0, offset);

  const infieldT = smoothstep(-8.8, -17.5, offset);
  const infieldBowl = infieldT === 0 ? 0 : infieldT
    * (-0.22
      + 0.18 * Math.sin(x * 0.058 + 0.7) * Math.cos(y * 0.092 - 0.5)
      + 0.09 * Math.sin(x * 0.11 - y * 0.13 + 1.2));

  // Even at its widest the lobe stretches the ellipse by at most
  // 1 + .14 + .08. Outside that box the carve cannot reach this point.
  const extent = 1.35 * (1 + 0.14 + 0.08);
  const pondR = Math.abs(x - CENTER_POND_X) > extent * CENTER_POND_RX ||
    Math.abs(y - CENTER_POND_Y) > extent * CENTER_POND_RY ? Infinity : centerPondNormR(x, y);
  const pondCarve = pondR < 1.35
    ? -CENTER_POND_DEPTH_M * (1.0 - smoothstep(0.24, 1.12, pondR))
    : 0.0;

  return baseGrade + trackBankH + cushionExtra + dirtWave + infieldBowl + pondCarve + dirtJumpHeightM(x, y);
}

export function horizonHillsBlender(x, y) {
  return samplePlacervilleLidarM(x, y);
}

// Fast deterministic C2-smooth 2D signed lattice noise in [-1, +1) for aperiodic alpine geology.
function hash2Signed(ix, iy) {
  let h = Math.imul(ix | 0, 0x27d4eb2d) ^ Math.imul(iy | 0, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h ^= h >>> 13;
  return ((h >>> 0) / 2147483648.0) - 1.0;
}

function signedNoise2D(x, y) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * fx * (fx * (fx * 6.0 - 15.0) + 10.0);
  const uy = fy * fy * fy * (fy * (fy * 6.0 - 15.0) + 10.0);
  const a = hash2Signed(ix, iy);
  const b = hash2Signed(ix + 1, iy);
  const c = hash2Signed(ix, iy + 1);
  const d = hash2Signed(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

// Musgrave multi-octave rotated ridged multifractal (`1 - |noise|`) producing broad faceted alpine
// massifs, craggy granite shoulders, and zero grid-axis alignment or needle spikes.
function ridgedMultifractal2D(x, y, baseFreq, octaves = 5) {
  let px = x * baseFreq;
  let py = y * baseFreq;
  let amp = 0.50;
  let ampSum = 0.0;
  let weight = 1.0;
  let total = 0.0;
  for (let o = 0; o < octaves; o++) {
    let r = 1.0 - Math.abs(signedNoise2D(px, py));
    r = Math.pow(Math.max(0.0, r), 1.25);
    total += r * weight * amp;
    ampSum += amp;
    weight = Math.max(0.22, Math.min(1.0, r * 1.65));
    // Orthogonal 3-4-5 rotation + 2.04x lacunarity breaks any periodic alignment across octaves
    const nx = (0.80 * px - 0.60 * py) * 2.04 + 17.3;
    const ny = (0.60 * px + 0.80 * py) * 2.04 - 11.7;
    px = nx;
    py = ny;
    amp *= 0.48;
  }
  return ampSum > 0 ? total / ampSum : 0.0;
}

// Deterministic Sierra Nevada Foothill & Craggy Ridged-Multifractal Granite Mountain Range (`offset > 20 m`)!
// CRITICAL INVARIANT: `offset <= 200 m` is 100% bit-exact untouched (oval, infield, barriers, grandstands &
// Rust physics parity). Strictly for `offset > 200 m` (`smoothstep(200, 340, offset)`), multi-octave rotated
// ridged-multifractal alpine arêtes, pyramidal granite horns, glacial cirques & steep rocky shoulders sculpt
// authentic Sierra Nevada peaks instead of smooth sinusoidal hills!
function sierraMountainRidgeM(x, y, offset) {
  if (offset <= OVAL_BARRIER_OFFSET + 8.0) return 0.0;
  // Smooth organic domain warp breaks any periodic grid/cone feel into authentic geological mountain ranges!
  const wx = x + 68.0 * Math.sin(y * 0.0041 + 0.8) + 28.0 * Math.cos(x * 0.0095 - y * 0.0072);
  const wy = y + 68.0 * Math.cos(x * 0.0037 - 0.5) + 28.0 * Math.sin(x * 0.0082 + y * 0.0088);

  // Band 1 (20..145 m): gentle organic rolling golden foothill swells & creek swales framing the fairgrounds
  const t1 = smoothstep(20.0, 145.0, offset);
  const roll1 = (
    0.50 * Math.sin(wx * 0.013 + 0.6) * Math.cos(wy * 0.016 - 0.4)
    + 0.30 * Math.sin(wx * 0.029 - wy * 0.023 + 1.3)
    + 0.20 * Math.cos(wx * 0.052 + wy * 0.047 - 0.9)
  );
  const band1 = t1 * (8.5 + 7.5 * roll1);

  // Band 2 (125..490 m): climbing rocky foothill ridges with carved valley passes along East/NE & NW vista corridors
  const t2 = smoothstep(125.0, 490.0, offset);
  const r2a = 1.0 - Math.abs(Math.sin(wx * 0.0054 + wy * 0.0039 + 0.5));
  const r2b = 1.0 - Math.abs(Math.cos(wx * 0.0096 - wy * 0.0081 - 0.7));
  const r2c = 1.0 - Math.abs(Math.sin(wx * 0.0175 + wy * 0.0148 + 1.9));
  const ridge2 = 0.52 * r2a * r2a + 0.32 * r2b * r2b + 0.16 * r2c * r2c;
  const azim = Math.atan2(y, x);
  const vistaValleyDip = 1.0
    - 0.38 * Math.exp(-Math.pow((azim - 0.34) / 0.34, 2))   // East/NE Turn-1 foothill valley window
    - 0.32 * Math.exp(-Math.pow((azim - 2.14) / 0.36, 2));  // NW foothill valley window
  const band2 = t2 * t2 * (42.0 + 68.0 * ridge2) * vistaValleyDip;

  // STRICT GATE: ZERO height change inside `offset <= 200 m`!
  if (offset <= 200.0) return band1 + band2;

  const cragGate = smoothstep(200.0, 340.0, offset);
  // Two-scale geological domain warp curves mountain spines into monumental Sierra Nevada batholith ranges
  const dwX = x
    + signedNoise2D(x * 0.00105 + 3.7, y * 0.00105 - 2.1) * 165.0
    + signedNoise2D(x * 0.0022 - 5.3, y * 0.0022 + 4.9) * 44.0;
  const dwY = y
    + signedNoise2D(x * 0.00105 - 8.2, y * 0.00105 + 6.4) * 165.0
    + signedNoise2D(x * 0.0022 + 1.9, y * 0.0022 - 7.6) * 44.0;

  // Monumental broad Sierra granite massifs (`0.00115`) + broad faceted alpine arête shoulders (`0.00235`)
  const macroRidge = ridgedMultifractal2D(dwX, dwY, 0.00115, 5);
  const areteSpurs = ridgedMultifractal2D(dwX + 210.0, dwY - 175.0, 0.00235, 3);
  // Broad sweeping glacial valleys & cirque amphitheaters carved between monumental granite massifs
  const cirqueRaw = Math.max(0.0, signedNoise2D(dwX * 0.00165 + 14.3, dwY * 0.00165 - 9.7));
  const cirqueCarve = Math.pow(cirqueRaw, 1.55);

  // Mid-foothill craggy granite shoulder ribs (`offset = 200..600 m`)
  const t3 = smoothstep(340.0, 1340.0, offset);
  const foothillCrags = cragGate * (1.0 - t3 * 0.45) * (13.0 * areteSpurs - 6.0 * cirqueCarve) * vistaValleyDip;

  // Band 3 (340..1380 m): Monumental broad faceted snow-capped Sierra Nevada granite massifs with
  // wide rocky shoulders, sweeping glacial valleys & C1 soft-clamped summits (ZERO narrow needle spikes!)
  let band3 = 0.0;
  if (t3 > 0.0) {
    // Gentle C1 peak-spire soft clamp eliminates narrow cartoon shark-tooth needles while preserving craggy facets
    const spireKnee = 0.58;
    const spireSpan = 0.22;
    const clampedMacro = macroRidge <= spireKnee
      ? macroRidge
      : spireKnee + spireSpan * Math.tanh((macroRidge - spireKnee) / spireSpan);
    const clampedArete = areteSpurs <= 0.62
      ? areteSpurs
      : 0.62 + 0.18 * Math.tanh((areteSpurs - 0.62) / 0.18);
    // Broad sturdy massif profile (wide granite base + faceted pyramidal summit crown)
    const broadMassif = Math.pow(Math.max(0.0, clampedMacro), 1.12);
    const rockyShoulder = clampedArete * (0.38 + 0.62 * clampedMacro);
    const cirqueCut = cirqueCarve * smoothstep(420.0, 1080.0, offset) * 44.0;
    // Sweeping Sierra batholith massif-and-glacial-valley envelope around 360 deg (2-3 grand massifs per vista!)
    const azWarp = azim + signedNoise2D(dwX * 0.00095 + 1.7, dwY * 0.00095 - 2.3) * 0.14;
    const wrapDiff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
    const massifPeaks = (
      0.76 * Math.exp(-Math.pow(wrapDiff(azWarp, 0.56) / 0.40, 2))    // NE monumental Sierra massif (right alpine ridge behind flagman tower & Scene-3 top-center!)
      + 0.56 * Math.exp(-Math.pow(wrapDiff(azWarp, 1.74) / 0.34, 2))  // NNW monumental broad faceted granite massif (center-left behind water truck/grandstand!)
      + 0.44 * Math.exp(-Math.pow(wrapDiff(azWarp, 2.95) / 0.38, 2))  // West Sierra ridge massif
      + 0.42 * Math.exp(-Math.pow(wrapDiff(azWarp, -1.92) / 0.38, 2)) // SW Sierra ridge massif
      + 0.44 * Math.exp(-Math.pow(wrapDiff(azWarp, -0.78) / 0.36, 2)) // SE Sierra ridge massif
    );
    const glacialPasses = (
      0.52 * Math.exp(-Math.pow(wrapDiff(azWarp, 1.18) / 0.24, 2))    // Sweeping North glacial valley behind tow truck!
      + 0.44 * Math.exp(-Math.pow(wrapDiff(azWarp, 2.44) / 0.26, 2))  // NW glacial valley saddle
      + 0.38 * Math.exp(-Math.pow(wrapDiff(azWarp, -0.14) / 0.24, 2)) // ESE glacial pass valley
      + 0.40 * Math.exp(-Math.pow(wrapDiff(azWarp, -1.32) / 0.28, 2)) // South glacial valley saddle
      + 0.36 * Math.exp(-Math.pow(wrapDiff(azWarp, -2.56) / 0.26, 2)) // WSW glacial saddle
    );
    const batholithScale = Math.max(0.44, 0.80 + massifPeaks - glacialPasses);
    const alpineLift = Math.max(48.0, (93.0 + 340.0 * broadMassif + 86.0 * rockyShoulder) * batholithScale - cirqueCut);
    band3 = Math.pow(t3, 1.06) * alpineLift;
  }

  return band1 + band2 + foothillCrags + band3;
}

export function worldGroundZBlender(x, y) {
  const offset = ovalSignedOffset(x, y);
  const arenaZ = apronElevationBlender(x, y);
  if (offset <= OVAL_BARRIER_OFFSET + 1.0) return arenaZ;
  const blend = smoothstep(OVAL_BARRIER_OFFSET + 1.0, OVAL_BARRIER_OFFSET + 26.0, offset);
  const lidarZ = samplePlacervilleLidarM(x, y);
  const mountainLift = sierraMountainRidgeM(x, y, offset);
  return arenaZ * (1.0 - blend) + (lidarZ + mountainLift) * blend;
}

export function groundZBlender(x, y) {
  return worldGroundZBlender(x, y);
}

export function groundNormalBlender(x, y) {
  const eps = 0.25;
  const dzdx = (worldGroundZBlender(x + eps, y) - worldGroundZBlender(x - eps, y)) / (2 * eps);
  const dzdy = (worldGroundZBlender(x, y + eps) - worldGroundZBlender(x, y - eps)) / (2 * eps);
  const inv = 1 / Math.hypot(dzdx, dzdy, 1);
  return [-dzdx * inv, -dzdy * inv, inv];
}

export function pavedTrackDistBlender(x, y) {
  return Math.abs(ovalSignedOffset(x, y));
}

export function lidarHydrologyAt(x, y) {
  const z0 = worldGroundZBlender(x, y);
  const r = 2.8;
  const zxp = worldGroundZBlender(x + r, y);
  const zxm = worldGroundZBlender(x - r, y);
  const zyp = worldGroundZBlender(x, y + r);
  const zym = worldGroundZBlender(x, y - r);
  const zMean = 0.25 * (zxp + zxm + zyp + zym);
  const lapDep = Math.max(0, zMean - z0);
  const dzdx = (zxp - zxm) / (2 * r);
  const dzdy = (zyp - zym) / (2 * r);
  const slope = Math.hypot(dzdx, dzdy);
  const slopeNorm = Math.min(1, slope / 0.34);
  const flatFactor = Math.max(0.15, Math.min(1, 1 - smoothstep(0.04, 0.22, slope)));

  const offset = ovalSignedOffset(x, y);
  const bankTan = ovalBankTan(x);
  const innerGutter = smoothstep(-10.5, -8.2, offset) * smoothstep(-4.5, -8.0, offset)
    * (0.45 + Math.min(1, bankTan / 0.27) * 0.55);
  const infieldLow = smoothstep(-9.0, -16.0, offset) * 0.42;
  const microHollow = (0.5 + 0.5 * Math.sin(x * 0.09 + 0.4) * Math.cos(y * 0.11 - 0.8)) * 0.26;
  const highCrownDrain = smoothstep(2.0, 9.0, offset) * smoothstep(0.06, 0.22, bankTan) * 0.55;

  const puddleBasin = Math.max(0, Math.min(1, lapDep * 9.0 * flatFactor + innerGutter * 0.65 + infieldLow + microHollow * flatFactor - highCrownDrain));
  const runoffChannel = Math.max(0, Math.min(1, smoothstep(0.05, 0.22, slope) * 0.55 + innerGutter * 0.45));
  return { puddleBasin, runoffChannel, slopeNorm };
}

export function lidarHydrologyBlender(x, y) {
  return lidarHydrologyAt(x, y);
}

export function evalGrassFertilityBlender(x, y) {
  // Dry California Sierra dirt arena: minimal grass fertility inside the fence, grassy verge outside
  return smoothstep(OVAL_BARRIER_OFFSET, OVAL_BARRIER_OFFSET + 4.0, ovalSignedOffset(x, y)) * 0.65;
}

export function buildLidarHydrologyTexture(T, size = 128) {
  const data = new Uint8Array(size * size * 4);
  const { minX, maxX, minY, maxY } = HYDRO_BOUNDS;
  for (let iy = 0; iy < size; iy++) {
    const by = minY + ((iy + 0.5) / size) * (maxY - minY);
    for (let ix = 0; ix < size; ix++) {
      const bx = minX + ((ix + 0.5) / size) * (maxX - minX);
      const { puddleBasin, runoffChannel, slopeNorm } = lidarHydrologyAt(bx, by);
      const k = (iy * size + ix) * 4;
      data[k] = Math.round(puddleBasin * 255);
      data[k + 1] = Math.round(runoffChannel * 255);
      data[k + 2] = Math.round(slopeNorm * 255);
      data[k + 3] = 255;
    }
  }
  const tex = new T.DataTexture(data, size, size, T.RGBAFormat, T.UnsignedByteType);
  tex.magFilter = T.LinearFilter;
  tex.minFilter = T.LinearFilter;
  tex.wrapS = T.ClampToEdgeWrapping;
  tex.wrapT = T.ClampToEdgeWrapping;
  tex.flipY = false;
  tex.needsUpdate = true;
  return tex;
}

export function applyReal3DTerrainToTrack() {}
