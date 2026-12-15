import {staticMap} from './engine/static-map.mjs';
import {flowerShape,plantDrifts} from './engine/wildflowers.mjs';
import {createPondWake,W as wakeW,H as wakeH} from './engine/pond-wake.mjs';
// Placerville 1/4-Mile Dirt Derby Arena: static world dressing (Three.js r187 WebGPU + TSL only).
//
// Builds everything around the playable dirt bowl that `soft-terrain-gpu.mjs` does NOT own:
//   1. 360° swept New-Jersey concrete crash barrier at `offset = +11.5 m`
//   2. Rubber tyre-wall cushions in Turns 1-2 / 3-4 + the 8 inner corner tyre bundles (2 InstancedMeshes)
//   3. 5.2 m galvanized chain-link catch fence (one frame mesh + one procedural diamond-wire ribbon)
//   4. Start/finish gantry with a 1024x256 canvas sign and 5 countdown lamps (1 draw call, 2 uniforms)
//   5. Unreachable background: 128x128 LiDAR foothill skirt, ~1,800 octahedral impostor trees,
//      batched fairgrounds (grandstands, floodlights, barn, water tower, tents, billboards), grass verge.
//
// Coordinates: Blender XY metres (+X east, +Y north, +Z up) -> Three.js `(bx, bz, -by)`.
// The world group stays at the identity transform: several shaders read world-space attributes
// straight out of local space (barrier tangent frame), so don't parent it under anything that moves.
//
// Visual only. Every collider (barrier, inner tyres) lives in Rust (`sim/src/course_obstacles.rs`,
// `body_contact.rs`). The tyre-wall cushion and the infield gantry leg have NO sim collider.

import {
  OVAL_HALF_STRAIGHT,
  OVAL_TURN_R,
  OVAL_BARRIER_OFFSET,
  ARENA_INNER_TYRES,
  ARENA_INNER_TYRE_HEIGHT_M,
  CENTER_POND_X,
  CENTER_POND_Y,
  CENTER_POND_RX,
  CENTER_POND_RY,
  centerPondNormR,
  pondWaterZ,
  groundZBlender,
  ovalSignedOffset,
  ovalOutwardDir,
  soilJumpMask,
  tarmacPadMask,
  sandWashMask,
} from './terrain-height.mjs';
import { bakeRidgeLight, ridgeLightNode } from './engine/ridge-light.mjs';
import { meadowNode, meadowSites } from './engine/meadow.mjs';
import { createTreeWind } from './engine/tree-wind.mjs';
import { UNIFIED_WIND_DIR, createTslCommon, mulberry32 } from './engine/tsl-common.mjs';
import { batchStaticMeshesByMaterial, bakeRigidColors } from './engine/static-batcher.mjs';
import { createArenaMicroLife } from './arena-micro-life.mjs';
import { createHeroTreesGpu } from './engine/hero-trees-gpu.mjs';
import { createLivingInsectsSystem } from './engine/living-insects.mjs';
import { planEcologicalGrovePlacements, createSpatialClearanceGrid } from './engine/forest-groves.mjs';

// ---------------------------------------------------------------------------------------------
// Layout constants (metres)
// ---------------------------------------------------------------------------------------------

export const BARRIER = Object.freeze({
  offset: OVAL_BARRIER_OFFSET, // 11.5
  baseWidth: 0.72,
  topWidth: 0.30,
  height: 1.18,
  embed: 0.12, // sunk below groundZBlender, so the visible wall is 1.06 m
  ringStep: 1.0,
});

export const TYRE_WALL = Object.freeze({
  offset: 10.65,
  rowOffsets: [10.36, 10.94],
  minAbsX: 55.0,
  outerR: 0.29,
  innerR: 0.17,
  tyresPerStack: 4, // 4 car tyres x 0.2625 m = 1.05 m
  stackHeight: 1.05,
});

export const INNER_BUNDLE = Object.freeze({
  outerR: 0.82,
  innerR: 0.42,
  tyres: 3,
  height: ARENA_INNER_TYRE_HEIGHT_M,
});

export const FENCE = Object.freeze({
  offset: 11.65,
  postSpacing: 4.5,
  postRadius: 0.044,
  heightAboveWall: 2.15, // Shortened catch fence (~3.2 m total above ground) so the sea of Sierra trees towers cleanly behind it!
  armLength: 0.48,
  meshOffset: 11.70, // wire ribbon sits just behind the posts
  meshBottomAboveGround: 0.98,
  diamondPitch: 0.088, // Crisp ~3.5" see-through motorsport diamond mesh
});

export const GANTRY = Object.freeze({
  bx: 0.0,
  by: -(OVAL_TURN_R),
  innerLegOffset: -10.2,
  // Spec asked for +11.8, but that lands inside the barrier's outer flank (11.14..11.86) and the
  // fence post line (11.65). 12.25 clears both and still reads as "right behind the wall".
  outerLegOffset: 12.25,
  clearance: 6.2,
});

export const FOREST = Object.freeze({
  count: 9200,
  minOffset: 22.0, // hard floor is 20 m; 2 m margin for canopy spread
  extent: 1360.0,
  seed: 0x5ac0de,
});

const SKIRT = Object.freeze({ halfSpan: 1400.0, segments: 208, holeOffset: 11.8, maxSink: 0.14, sinkFadeOffset: 24.0 });
const WALL_TOP_ABOVE_GROUND = BARRIER.height - BARRIER.embed; // 1.06

// Fairground prop footprints in Blender XY. Trees keep clear of these.
const GRANDSTAND_HALF_LEN = 32.0;
const GRANDSTAND_FRONT_OFFSET = 16.0;
const GRANDSTAND_DEPTH = 9.5;
const FLOODLIGHT_SITES = [
  [-40, -1], [40, -1], [-40, 1], [40, 1], // straights, past the grandstand ends
  [1, -50], [1, 50], [-1, -50], [-1, 50], // turn arcs (sign of x, degrees from the turn axis)
];
const BARN = { x: -150, y: -96, w: 18, d: 26, yaw: 0.35 };
const WATER_TOWER = { x: 148, y: 78 };
const TENTS = [[118, -66], [127, -70], [136, -74], [124, -79]];
const BILLBOARD_SITES = [
  { side: 1, deg: 0 }, { side: -1, deg: 0 }, // turn apexes
  { side: 1, deg: 70 }, { side: -1, deg: -70 },
  { side: 1, deg: -70 }, { side: -1, deg: 70 },
];

// ---------------------------------------------------------------------------------------------
// Pure geometry / layout helpers (Node-testable, no Three.js)
// ---------------------------------------------------------------------------------------------

/** Perimeter length (m) of the oval contour at signed offset `d`. */
export function ovalRingLength(d) {
  return 4.0 * OVAL_HALF_STRAIGHT + 2.0 * Math.PI * (OVAL_TURN_R + d);
}

/**
 * Point on the offset-`d` contour at arc length `u`, counter-clockwise from the south-straight
 * midpoint (bx = 0, by < 0). Returns Blender XY position, outward normal and CCW tangent.
 */
export function ovalRingPoint(d, u) {
  const H = OVAL_HALF_STRAIGHT;
  const rad = OVAL_TURN_R + d;
  const L = ovalRingLength(d);
  let s = ((u % L) + L) % L;
  if (s < H) return { x: s, y: -rad, nx: 0, ny: -1, tx: 1, ty: 0 };
  s -= H;
  const arc = Math.PI * rad;
  if (s < arc) {
    const th = -Math.PI / 2 + s / rad;
    const c = Math.cos(th), sn = Math.sin(th);
    return { x: H + rad * c, y: rad * sn, nx: c, ny: sn, tx: -sn, ty: c };
  }
  s -= arc;
  if (s < 2 * H) return { x: H - s, y: rad, nx: 0, ny: 1, tx: -1, ty: 0 };
  s -= 2 * H;
  if (s < arc) {
    const th = Math.PI / 2 + s / rad;
    const c = Math.cos(th), sn = Math.sin(th);
    return { x: -H + rad * c, y: rad * sn, nx: c, ny: sn, tx: -sn, ty: c };
  }
  s -= arc;
  return { x: -H + s, y: -rad, nx: 0, ny: -1, tx: 1, ty: 0 };
}

/** Evenly spaced closed-loop samples (no duplicated end point) with exact arc length `u`. */
export function sampleOvalRing(d, approxStep) {
  const L = ovalRingLength(d);
  const n = Math.max(8, Math.round(L / approxStep));
  const step = L / n;
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const p = ovalRingPoint(d, i * step);
    p.u = i * step;
    out[i] = p;
  }
  return out;
}

/** Point on the turn arc of side `side` (+1 east, -1 west) at `deg` from the turn axis, offset `d`. */
function turnArcPoint(side, deg, d) {
  const th = (deg * Math.PI) / 180;
  const rad = OVAL_TURN_R + d;
  const nx = side * Math.cos(th), ny = Math.sin(th);
  return { x: side * OVAL_HALF_STRAIGHT + rad * nx, y: rad * ny, nx, ny };
}

/**
 * New-Jersey barrier cross-section + perimeter layouts (barrier ring, fence posts, tyre wall).
 * Profile points are `[a, h]`: `a` = lateral metres from the barrier centreline (+ = away from the
 * track), `h` = metres above the embedded base (base sits `embed` below ground). Ordered CCW in
 * (a, h) so `(dh, -da)` is each segment's outward normal. The buried bottom face is omitted.
 */
export function buildPerimeterBarrierProfile() {
  const hb = BARRIER.baseWidth / 2;
  const ht = BARRIER.topWidth / 2;
  const H = BARRIER.height;
  const e = BARRIER.embed;
  // Real NJ shape: 75 mm vertical toe, 55° lower slope to the 330 mm break, 84° upper face.
  const outer = [[hb, 0.0], [hb, e + 0.075], [hb - 0.07, e + 0.33], [ht + 0.015, H - 0.05], [ht, H]];
  const inner = outer.slice().reverse().map(([a, h]) => [-a, h]);
  const profile = [...outer, ...inner];

  const ring = sampleOvalRing(BARRIER.offset, BARRIER.ringStep).map(p => ({
    ...p,
    offset: ovalSignedOffset(p.x, p.y),
    z: groundZBlender(p.x, p.y),
  }));

  const fencePosts = sampleOvalRing(FENCE.offset, FENCE.postSpacing).map(p => ({
    ...p,
    offset: ovalSignedOffset(p.x, p.y),
    z: groundZBlender(p.x, p.y),
  }));

  const tyreStacks = [];
  const pitch = TYRE_WALL.outerR * 2.0 + 0.02;
  TYRE_WALL.rowOffsets.forEach((d, row) => {
    const pts = sampleOvalRing(d, pitch);
    let k = row * 3;
    for (const p of pts) {
      if (Math.abs(p.x) <= TYRE_WALL.minAbsX) continue;
      tyreStacks.push({ ...p, row, k: k++, offset: ovalSignedOffset(p.x, p.y), z: groundZBlender(p.x, p.y) });
    }
  });

  return {
    profile,
    baseWidth: BARRIER.baseWidth,
    topWidth: BARRIER.topWidth,
    height: BARRIER.height,
    embed: BARRIER.embed,
    offset: BARRIER.offset,
    ringLength: ovalRingLength(BARRIER.offset),
    ring,
    fencePosts,
    tyreStacks,
  };
}

// Fixed 2 m cells in arena XY, south first. Height occupies five bits
// and canopy density three. Class 4 is reserved for deciduous oaks
// so Rust can adjust wind and shade for winter. Build from the placements before render LOD
// selection so changing quality cannot clear a gap in a windbreak.
export function windbreakMap(near, forest) {
  const grid = new Uint8Array(176*128);
  function stamp(x,y,rx,ry,height,density,round=false,yaw=0) {
    const radius = yaw ? Math.hypot(rx,ry) : Math.max(rx,ry);
    if (Math.abs(x)>176+radius || Math.abs(y)>128+radius) return;
    const c=Math.cos(yaw), s=Math.sin(yaw);
    for(let j=Math.max(0,Math.ceil((y-radius+127)/2));j<128 && j*2-127<=y+radius;j++) {
      for(let i=Math.max(0,Math.ceil((x-radius+175)/2));i<176 && i*2-175<=x+radius;i++) {
        const dx=i*2-175-x, dy=j*2-127-y;
        const a=(dx*c+dy*s)/rx, b=(dy*c-dx*s)/ry;
        if(round ? a*a+b*b>1 : Math.max(Math.abs(a),Math.abs(b))>1) continue;
        const k=j*176+i, h=Math.min(31,Math.max(1,Math.round(height)));
        if(h*density>(grid[k]>>3)*(grid[k]&7)) grid[k]=(h<<3)|density;
      }
    }
  }
  for (const tree of near) {
    const oak=tree.species==='oak'||tree.species==='golden_oak';
    const radius=Math.max(1.5,tree.scaleXZ*(oak?5.2:3.1));
    stamp(tree.bx,tree.by,radius,radius,tree.scaleY*(oak?13:21),oak?4:3,true);
  }
  for(const tree of forest) {
    if(Math.abs(tree.x)>186||Math.abs(tree.y)>138) continue;
    const oak=tree.species===0||tree.species===5;
    const radius=tree.scale*(oak?5.2:3.1);
    stamp(tree.x,tree.y,radius,radius,tree.scale*tree.aspectY*(oak?13:21),oak?4:3,true);
  }
  for (const sign of [-1,1]) {
    stamp(0,sign*(OVAL_TURN_R+GRANDSTAND_FRONT_OFFSET+GRANDSTAND_DEPTH/2),
      GRANDSTAND_HALF_LEN,GRANDSTAND_DEPTH/2,8,5);
  }
  stamp(BARN.x,BARN.y,BARN.w/2,BARN.d/2,10,7,false,BARN.yaw);
  for (const [x,y] of TENTS) stamp(x,y,3,3,4,3);
  return grid;
}

/** Fairground footprints (Blender XY) the forest must stay out of. */
export function fairgroundFootprints() {
  const circles = [];
  const rects = [];
  for (const sy of [-1, 1]) {
    const y0 = sy * (OVAL_TURN_R + GRANDSTAND_FRONT_OFFSET - 2.0);
    const y1 = sy * (OVAL_TURN_R + GRANDSTAND_FRONT_OFFSET + GRANDSTAND_DEPTH + 6.0);
    rects.push({ minX: -GRANDSTAND_HALF_LEN - 4, maxX: GRANDSTAND_HALF_LEN + 4, minY: Math.min(y0, y1), maxY: Math.max(y0, y1) });
  }
  for (const site of floodlightSites()) circles.push({ x: site.x, y: site.y, r: 5.0 });
  for (const b of billboardSites()) circles.push({ x: b.x, y: b.y, r: 6.0 });
  circles.push({ x: BARN.x, y: BARN.y, r: 22.0 });
  circles.push({ x: WATER_TOWER.x, y: WATER_TOWER.y, r: 9.0 });
  for (const [x, y] of TENTS) circles.push({ x, y, r: 7.0 });
  return { circles, rects };
}

function floodlightSites() {
  return FLOODLIGHT_SITES.map(([a, b]) => {
    if (Math.abs(b) === 1) {
      const d = 17.5;
      return { x: a, y: b * (OVAL_TURN_R + d), nx: 0, ny: b };
    }
    return turnArcPoint(a, b, 17.5);
  });
}

function billboardSites() {
  return BILLBOARD_SITES.map(({ side, deg }) => turnArcPoint(side, deg, 15.8));
}

function insideFootprint(x, y, fp) {
  for (const c of fp.circles) if ((x - c.x) ** 2 + (y - c.y) ** 2 < c.r * c.r) return true;
  for (const r of fp.rects) if (x > r.minX && x < r.maxX && y > r.minY && y < r.maxY) return true;
  return false;
}

// Cheap deterministic value noise for clustering (JS twin of the TSL noise2 shape, not bit-exact).
function hash2(ix, iy) {
  let h = Math.imul(ix | 0, 0x27d4eb2d) ^ Math.imul(iy | 0, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}
function valueNoise(x, y) {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy), b = hash2(ix + 1, iy), c = hash2(ix, iy + 1), d = hash2(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

/**
 * Pillar 3: Deterministic 5,200-tree Multi-Band Sierra Nevada Foothill & Mountain Forest (`offset >= 20 m`).
 * Features intentional sunlit meadow clearings & tree breaks in the near/mid rim so players see THROUGH
 * gaps in foreground trees across open golden slopes up onto conifer-draped mountain ridges (`+110..235 m`)!
 * Species: 0 = California Black Oak, 1 = Ponderosa Pine Spire, 2 = Incense Cedar, 3 = Old-Growth Wide Ponderosa Pine.
 */
export function generateArenaForestLayout(count = FOREST.count, seed = FOREST.seed) {
  const rand = mulberry32(seed);
  const fp = fairgroundFootprints();
  const out = [];
  const E = FOREST.extent;

  const isInClearingOrRim = (x, y, offset) => {
    const azTree = Math.atan2(y, x);
    const inEastNeVista = (offset < 360.0) && (Math.abs(azTree - 0.34) < 0.26);
    const inNwVista = (offset < 330.0) && (Math.abs(azTree - 2.14) < 0.22);
    const inFoothillClearing = (
      inEastNeVista
      || inNwVista
      || (Math.hypot((x - 54) / 52, (y - 78) / 42) < 1.0)
      || (Math.hypot((x - 108) / 48, (y - 16) / 36) < 1.0)
      || (Math.hypot((x + 38) / 46, (y - 102) / 36) < 1.0)
    );
    const onClearingRim = !inFoothillClearing && (
      ((offset < 380.0) && (Math.abs(azTree - 0.34) < 0.40 || Math.abs(azTree - 2.14) < 0.34))
      || (Math.hypot((x - 54) / 76, (y - 78) / 62) < 1.0)
      || (Math.hypot((x - 108) / 70, (y - 16) / 54) < 1.0)
      || (Math.hypot((x + 38) / 70, (y - 102) / 54) < 1.0)
    );
    return { inFoothillClearing, onClearingRim };
  };

  // Wave P5: Ecological Mother-Tree Groves on near-to-mid Placerville foothills (O(1) spatial grid,
  // coherent species stands, shared microclimate warmth/stature & ~19% regenerating saplings!)
  // Shared with Band A/B/C fill below so grove and fill populations never overlap!
  const clearanceGrid = createSpatialClearanceGrid(E + 12, 6.0);
  const groveTarget = Math.min(Math.round(count * 0.16), 1350);
  const groveTrees = planEcologicalGrovePlacements({
    count: groveTarget,
    minRadius: 68,
    maxRadius: 270,
    minSpacing: 5.4,
    grouping: 0.72,
    saplingFraction: 0.19,
    speciesPool: [1, 2, 4, 3, 0, 5],
    seed: (seed ^ 0x51e2a) >>> 0,
    clearanceGrid,
    acceptFn: (x, y) => {
      if (Math.abs(x) > E || Math.abs(y) > E) return false;
      const off = ovalSignedOffset(x, y);
      if (off < FOREST.minOffset) return false;
      if (insideFootprint(x, y, fp)) return false;
      const { inFoothillClearing } = isInClearingOrRim(x, y, off);
      if (inFoothillClearing) return false;
      const z = groundZBlender(x, y);
      return Number.isFinite(z) && z <= 228.0;
    },
  });
  for (const gt of groveTrees) {
    const { x, y } = gt;
    const offset = ovalSignedOffset(x, y);
    const zBase = groundZBlender(x, y);
    const eps = 2.0;
    const gx = (groundZBlender(x + eps, y) - groundZBlender(x - eps, y)) / (2 * eps);
    const gy = (groundZBlender(x, y + eps) - groundZBlender(x, y - eps)) / (2 * eps);
    const slope = Math.hypot(gx, gy);
    if (slope > 0.62) continue;
    const { onClearingRim } = isInClearingOrRim(x, y, offset);
    const species = onClearingRim && (gt.species === 1 || gt.species === 4) && gt.isSapling ? 5 : gt.species;
    out.push({
      x,
      y,
      zBase,
      offset,
      species,
      scale: Math.max(0.45, Math.min(1.58, gt.scale * (onClearingRim ? 0.90 : 1.02))),
      aspectY: (species === 2 || species === 4) ? (1.02 + (gt.tint % 0.18))
        : species === 3 ? (0.94 + (gt.tint % 0.14))
        : species === 1 ? (0.98 + (gt.tint % 0.16))
        : (0.90 + (gt.tint % 0.15)),
      yaw: gt.yaw,
      tint: gt.tint,
      slopeDrop: Math.min(2.2, slope * 2.4),
    });
  }

  const maxAttempts = count * 70;
  for (let attempt = 0; attempt < maxAttempts && out.length < count; attempt++) {
    let x, y;
    const band = rand();
    if (band < 0.22) {
      // Band A: Near-to-Mid Foothills fill around the ecological groves (offset 22..155 m)
      const u = rand() * ovalRingLength(FOREST.minOffset);
      const d = FOREST.minOffset + Math.pow(rand(), 1.35) * 135.0;
      const p = ovalRingPoint(d, u * (ovalRingLength(d) / ovalRingLength(FOREST.minOffset)));
      x = p.x; y = p.y;
    } else if (band < 0.64) {
      // Band B: Climbing Mid-Slope Conifer Ridge (offset 130..560 m)
      const ang = rand() * Math.PI * 2;
      const rad = 165.0 + Math.pow(rand(), 0.92) * 440.0;
      x = Math.cos(ang) * rad;
      y = Math.sin(ang) * rad;
    } else {
      // Band C: Towering Distant Sierra Nevada Mountain Slopes & Ridgelines (offset 480..1350 m)
      const ang = rand() * Math.PI * 2;
      const rad = 520.0 + Math.pow(rand(), 0.85) * (E - 540.0);
      x = Math.cos(ang) * rad;
      y = Math.sin(ang) * rad;
    }
    if (Math.abs(x) > E || Math.abs(y) > E) continue;
    const offset = ovalSignedOffset(x, y);
    if (offset < FOREST.minOffset) continue;
    if (insideFootprint(x, y, fp)) continue;

    // Dense Sierra Nevada Foothill & Mountain Pine Forest with 2 deep scenic mountain vista corridors
    // opening cleanly across sunlit golden foothill valleys (`offset < 360 m`) straight out to towering Sierra peaks!
    const { inFoothillClearing, onClearingRim } = isInClearingOrRim(x, y, offset);
    if (inFoothillClearing && offset < 360.0 && rand() > 0.03) continue;
    const clearingMacro = valueNoise(x * 0.011 + 4.3, y * 0.011 - 6.1);
    const groveDetail = valueNoise(x * 0.034 - 1.9, y * 0.034 + 8.2);
    const chuteNoise = valueNoise(x * 0.0085 - y * 0.0065 + 2.7, y * 0.012 + x * 0.004 - 1.4);
    const grove = clearingMacro * 0.62 + groveDetail * 0.38;
    const isNearFoothill = offset < 185.0;
    // Organic interlocking alpine groves separated by natural rocky talus chutes & sunlit meadow pockets!
    const clearingThresh = isNearFoothill ? 0.25 : offset < 540.0 ? 0.19 : 0.14;
    if (grove < clearingThresh && rand() > 0.08) continue;
    if (offset > 190.0 && chuteNoise < 0.22 && rand() > 0.12) continue;
    if (rand() > Math.max(0.26, grove * 1.52 - 0.06)) continue;

    const zBase = groundZBlender(x, y);
    if (!Number.isFinite(zBase)) continue;
    const eps = 2.0;
    const gx = (groundZBlender(x + eps, y) - groundZBlender(x - eps, y)) / (2 * eps);
    const gy = (groundZBlender(x, y + eps) - groundZBlender(x, y - eps)) / (2 * eps);
    const slope = Math.hypot(gx, gy);
    // Keep steep rocky granite cliffs & alpine avalanche chutes bare for authentic Sierra geology!
    if (slope > 0.62) continue;
    if (zBase > 228.0) continue;
    // Enforce unified spatial separation against both ecological grove trees and prior fill trees
    const minFillClear = offset < 320.0 ? 4.4 : 5.4;
    if (clearanceGrid.clearance(x, y, minFillClear + 0.5) < minFillClear) continue;
    clearanceGrid.insert(x, y);

    // Sierra Nevada 6-Species Altitude Zonation (rich ~78% towering conifers + ~22% foothill oaks on meadow rims!):
    //   0 = California Black Oak, 1 = Ponderosa Pine Spire, 2 = Incense Cedar,
    //   3 = Old-Growth Wide Ponderosa Pine, 4 = Alpine Douglas Fir / Blue Spruce, 5 = Sierra Foothill Golden Oak
    const elevT = Math.max(0, Math.min(1, (zBase + 4.0) / 85.0));
    const northFacing = gy > 0 ? Math.min(1, gy * 2.5) : 0;
    const r = rand();
    const oakBand = zBase < 75.0 ? 1.0 : 0.0;
    const pOak = oakBand * ((onClearingRim ? 0.26 : 0.14) * (1 - elevT * 0.88) * (1 - elevT * 0.88) + 0.01);
    const pGoldOak = oakBand * ((onClearingRim ? 0.18 : 0.09) * (1 - elevT * 0.92) * (1 - elevT * 0.92) + 0.008);
    const pCedar = 0.18 + 0.10 * northFacing + 0.06 * elevT;
    const pFir = 0.22 + 0.16 * elevT + 0.06 * northFacing;
    const pWidePine = 0.19 + 0.05 * (1 - elevT * 0.5);
    const species = r < pOak ? 0
      : r < pOak + pGoldOak ? 5
      : r < pOak + pGoldOak + pCedar ? 2
      : r < pOak + pGoldOak + pCedar + pFir ? 4
      : r < pOak + pGoldOak + pCedar + pFir + pWidePine ? 3
      : 1;

    // Stately Sierra forest height variety: young trees (0.76x) to towering old-growth mountain spires (1.68x)!
    const distBoost = 1.0 + Math.min(0.42, Math.max(0, (offset - 200.0) / 820.0) * 0.42);
    const ageRoll = Math.pow(rand(), 0.85);
    const baseScale = (species === 0 || species === 5)
      ? (0.82 + ageRoll * 0.44)
      : species === 3
        ? (0.86 + ageRoll * 0.56)
        : (0.82 + ageRoll * 0.60);
    out.push({
      x,
      y,
      zBase,
      offset,
      species,
      // Young growth follows the grove edge. Keep the gaps between
      // crowns coherent over several trees instead of random height noise.
      scale: baseScale * distBoost * (0.70 + 0.50 * grove + (onClearingRim ? -0.11 : 0.02)),
      aspectY: (species === 2 || species === 4) ? (1.02 + rand() * 0.20)
        : species === 3 ? (0.94 + rand() * 0.16)
        : species === 1 ? (0.98 + rand() * 0.18)
        : (0.90 + rand() * 0.16),
      yaw: rand() * Math.PI * 2,
      tint: rand(),
      slopeDrop: Math.min(2.2, slope * 2.4),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Low-level mesh builder (non-indexed position/normal/uv + optional extra float attributes)
// ---------------------------------------------------------------------------------------------

class GeoBuilder {
  constructor(extra = {}) {
    this.pos = []; this.nrm = []; this.uv = [];
    this.extra = {};
    for (const [name, size] of Object.entries(extra)) this.extra[name] = { size, data: [] };
  }
  vert(p, n, uv, ex = {}) {
    this.pos.push(p[0], p[1], p[2]);
    this.nrm.push(n[0], n[1], n[2]);
    this.uv.push(uv[0], uv[1]);
    for (const [name, a] of Object.entries(this.extra)) {
      const v = ex[name];
      for (let i = 0; i < a.size; i++) a.data.push(v ? (a.size === 1 ? v : v[i]) : 0);
    }
  }
  // Quad a-b-c-d (ring order). Winding is flipped automatically so the face agrees with `faceN`.
  quad(va, vb, vc, vd, faceN) {
    const [a, b, c] = [va, vb, vc];
    const e1 = sub3(b.p, a.p), e2 = sub3(c.p, a.p);
    const cr = cross3(e1, e2);
    const ok = dot3(cr, faceN) >= 0;
    const tri = ok ? [va, vb, vc, va, vc, vd] : [va, vc, vb, va, vd, vc];
    for (const v of tri) this.vert(v.p, v.n, v.uv, v.ex);
  }
  tri(va, vb, vc, faceN) {
    const cr = cross3(sub3(vb.p, va.p), sub3(vc.p, va.p));
    const order = dot3(cr, faceN) >= 0 ? [va, vb, vc] : [va, vc, vb];
    for (const v of order) this.vert(v.p, v.n, v.uv, v.ex);
  }
  toGeometry(T) {
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new T.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('uv', new T.Float32BufferAttribute(this.uv, 2));
    for (const [name, a] of Object.entries(this.extra)) g.setAttribute(name, new T.Float32BufferAttribute(a.data, a.size));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}
const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm3 = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const toThree = (bx, by, z) => [bx, z, -by];

/** Sweep an open/closed polyline profile `[[a, h, ...]]` around a ring. Profile `a` is along outward n. */
function sweepProfileAroundRing(builder, ring, profile, { closedProfile = false, zAt, extraFor = null }) {
  const n = ring.length;
  const L = ring[n - 1].u + (ring[1].u - ring[0].u);
  const segs = closedProfile ? profile.length : profile.length - 1;
  // Cumulative profile distance for v
  const vDist = [0];
  for (let j = 1; j <= segs; j++) {
    const a = profile[j - 1], b = profile[j % profile.length];
    vDist.push(vDist[j - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  for (let i = 0; i < n; i++) {
    const r0 = ring[i], r1 = ring[(i + 1) % n];
    const u0 = r0.u, u1 = i + 1 === n ? L : r1.u;
    const z0 = zAt(r0), z1 = zAt(r1);
    for (let j = 0; j < segs; j++) {
      const pa = profile[j], pb = profile[(j + 1) % profile.length];
      const da = pb[0] - pa[0], dh = pb[1] - pa[1];
      const sl = Math.hypot(da, dh) || 1;
      const sn = [dh / sl, -da / sl]; // (lateral, up) outward normal of this profile segment
      const mk = (r, z, p, u, v) => {
        const nOut = [r.nx, 0, -r.ny];
        const tan = [r.tx, 0, -r.ty];
        const tanV = norm3([nOut[0] * da / sl, dh / sl, nOut[2] * da / sl]);
        return {
          p: toThree(r.x + r.nx * p[0], r.y + r.ny * p[0], z + p[1]),
          n: norm3([nOut[0] * sn[0], sn[1], nOut[2] * sn[0]]),
          uv: [u, v],
          ex: { aTanU: tan, aTanV: tanV, ...(extraFor ? extraFor(p, sn) : {}) },
        };
      };
      const va = mk(r0, z0, pa, u0, vDist[j]);
      const vb = mk(r1, z1, pa, u1, vDist[j]);
      const vc = mk(r1, z1, pb, u1, vDist[j + 1]);
      const vd = mk(r0, z0, pb, u0, vDist[j + 1]);
      const midN = norm3([va.n[0] + vc.n[0], va.n[1] + vc.n[1], va.n[2] + vc.n[2]]);
      builder.quad(va, vb, vc, vd, midN);
    }
  }
  return vDist[segs];
}

/** Oriented box between two Three-space points, appended to a builder (flat normals, metre UVs). */
function beamBetween(builder, p0, p1, w, d, upHint = [0, 1, 0]) {
  const axis = sub3(p1, p0);
  const len = Math.hypot(axis[0], axis[1], axis[2]);
  if (len < 1e-6) return;
  const ax = norm3(axis);
  let side = cross3(ax, upHint);
  if (Math.hypot(...side) < 1e-4) side = cross3(ax, [1, 0, 0]);
  side = norm3(side);
  const up = norm3(cross3(side, ax));
  const hw = w / 2, hd = d / 2;
  const corner = (t, sx, sy) => [
    p0[0] + ax[0] * t * len + side[0] * sx * hw + up[0] * sy * hd,
    p0[1] + ax[1] * t * len + side[1] * sx * hw + up[1] * sy * hd,
    p0[2] + ax[2] * t * len + side[2] * sx * hw + up[2] * sy * hd,
  ];
  const faces = [
    { n: side, c: [[0, 1, -1], [1, 1, -1], [1, 1, 1], [0, 1, 1]] },
    { n: side.map(v => -v), c: [[0, -1, 1], [1, -1, 1], [1, -1, -1], [0, -1, -1]] },
    { n: up, c: [[0, -1, 1], [0, 1, 1], [1, 1, 1], [1, -1, 1]] },
    { n: up.map(v => -v), c: [[0, 1, -1], [0, -1, -1], [1, -1, -1], [1, 1, -1]] },
    { n: ax.map(v => -v), c: [[0, -1, -1], [0, 1, -1], [0, 1, 1], [0, -1, 1]] },
    { n: ax, c: [[1, -1, 1], [1, 1, 1], [1, 1, -1], [1, -1, -1]] },
  ];
  for (const f of faces) {
    const vs = f.c.map(([t, sx, sy], k) => ({
      p: corner(t, sx, sy),
      n: f.n,
      uv: [k === 1 || k === 2 ? 1 : 0, k >= 2 ? t * len + 1 : t * len],
    }));
    builder.quad(vs[0], vs[1], vs[2], vs[3], f.n);
  }
}

/** Round tube between two points (`sides`-gon), for posts, arms and rails. */
function tubeBetween(builder, p0, p1, r, sides = 8) {
  const ax = norm3(sub3(p1, p0));
  let s = cross3(ax, [0, 1, 0]);
  if (Math.hypot(...s) < 1e-3) s = cross3(ax, [1, 0, 0]);
  s = norm3(s);
  const t = cross3(ax, s);
  const len = Math.hypot(...sub3(p1, p0));
  for (let k = 0; k < sides; k++) {
    const a0 = (k / sides) * Math.PI * 2, a1 = ((k + 1) / sides) * Math.PI * 2;
    const dir = a => [s[0] * Math.cos(a) + t[0] * Math.sin(a), s[1] * Math.cos(a) + t[1] * Math.sin(a), s[2] * Math.cos(a) + t[2] * Math.sin(a)];
    const d0 = dir(a0), d1 = dir(a1);
    const v = (p, d, u, vv) => ({ p: [p[0] + d[0] * r, p[1] + d[1] * r, p[2] + d[2] * r], n: d, uv: [u, vv] });
    const mid = norm3([d0[0] + d1[0], d0[1] + d1[1], d0[2] + d1[2]]);
    builder.quad(v(p0, d0, k / sides, 0), v(p0, d1, (k + 1) / sides, 0), v(p1, d1, (k + 1) / sides, len), v(p1, d0, k / sides, len), mid);
  }
}

// ---------------------------------------------------------------------------------------------
// Main factory
// ---------------------------------------------------------------------------------------------

export function buildSkirtGeometry() {
  const N = SKIRT.segments, S = SKIRT.halfSpan;
  const vN = N + 1;
  const pos = new Float32Array(vN * vN * 3);
  const uvs = new Float32Array(vN * vN * 2);
  const inside = new Uint8Array(vN * vN);
  const planXY = new Float32Array(vN * vN * 2);
  const origXY = new Float32Array(vN * vN * 2);
  // Smooth nonlinear radial warp: crisp ~4 m density near the arena & foothills while giving
  // distant 500–1350 m Sierra peaks ~40% finer mesh resolution to capture sharp faceted arêtes!
  const warpAxis = t => {
    const a = Math.abs(t);
    return Math.sign(t) * (0.24 * a + 0.76 * a * a);
  };
  for (let j = 0; j < vN; j++) {
    const tj = (2 * j) / N - 1;
    const wy0 = warpAxis(tj) * S;
    for (let i = 0; i < vN; i++) {
      const ti = (2 * i) / N - 1;
      const k = j * vN + i;
      let bx = warpAxis(ti) * S;
      let by = wy0;
      origXY[k * 2] = bx; origXY[k * 2 + 1] = by;
      let off = ovalSignedOffset(bx, by);
      if (off < SKIRT.holeOffset) {
        inside[k] = 1;
        const [nx, ny] = ovalOutwardDir(bx, by);
        bx += nx * (SKIRT.holeOffset - off);
        by += ny * (SKIRT.holeOffset - off);
        off = SKIRT.holeOffset;
      }
      // Sink the seam a touch so it tucks under the soft-terrain lip and barrier toe.
      const fade = Math.max(0, Math.min(1, (off - SKIRT.holeOffset) / (SKIRT.sinkFadeOffset - SKIRT.holeOffset)));
      const sink = SKIRT.maxSink * (1 - fade * fade * (3 - 2 * fade));
      let z = groundZBlender(bx, by) - sink;
      // Strictly above alpine timberline & Sculta crag band (z > 258 m, off > 420 m): add subtle
      // ridged granite summit serration so distant peak skylines read as jagged Sierra granite arêtes!
      if (z > 258.0 && off > 420.0) {
        const tElev = Math.max(0, Math.min(1, (z - 258.0) / 72.0));
        const tDist = Math.max(0, Math.min(1, (off - 420.0) / 220.0));
        const sPeak = tElev * tElev * (3 - 2 * tElev) * tDist;
        const rA = 1.0 - Math.abs(Math.sin(bx * 0.0175 + by * 0.0132 + 0.6));
        const rB = 1.0 - Math.abs(Math.cos(bx * 0.0310 - by * 0.0265 - 1.1));
        const pinnacle = (rA * rA * 0.65 + rB * rB * 0.35 - 0.32) * 26.0;
        z += pinnacle * sPeak;
      }
      pos.set(toThree(bx, by, z), k * 3);
      uvs[k * 2] = bx; uvs[k * 2 + 1] = by;
      planXY[k * 2] = bx; planXY[k * 2 + 1] = by;
    }
  }
  const area = (xy, a, b, c) => (xy[b * 2] - xy[a * 2]) * (xy[c * 2 + 1] - xy[a * 2 + 1]) - (xy[c * 2] - xy[a * 2]) * (xy[b * 2 + 1] - xy[a * 2 + 1]);
  const indices = [];
  const pushTri = (a, b, c) => {
    if (inside[a] && inside[b] && inside[c]) return;
    const a0 = area(origXY, a, b, c);
    const a1 = area(planXY, a, b, c);
    if (Math.sign(a0) !== Math.sign(a1) || Math.abs(a1) < 0.05) return; // folded by the snap
    // Blender->Three is a proper rotation, so plan-view CCW stays CCW from above: front faces up.
    if (a1 > 0) indices.push(a, b, c); else indices.push(a, c, b);
  };
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const a = j * vN + i, b = a + 1, c = a + vN, d = c + 1;
      pushTri(a, b, d);
      pushTri(a, d, c);
    }
  }
  return { pos, uvs, indices, ridgeLight: bakeRidgeLight(pos, vN) };
}

export function getFloodlightAnchors() {
  return floodlightSites().map(site => {
    const z = groundZBlender(site.x, site.y);
    const tx = site.x - site.nx * 14.0;
    const ty = site.y - site.ny * 14.0;
    return {
      x: site.x,
      y: z + 18.1,
      z: -site.y,
      aimX: tx,
      aimY: groundZBlender(tx, ty) + 0.5,
      aimZ: -ty,
    };
  });
}

// These height fields do not depend on a renderer. The course worker
// transfers the finished normal maps, with the same local path as fallback.
function normalPixels(w, h, heightData, strength, wrapX, wrapY) {
  const d = new Uint8ClampedArray(w * h * 4);
  const sample = (x, y) => {
    const ix = wrapX ? ((x % w) + w) % w : Math.max(0, Math.min(w - 1, x));
    const iy = wrapY ? ((y % h) + h) % h : Math.max(0, Math.min(h - 1, y));
    return heightData[iy * w + ix];
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dHdu = (sample(x + 1, y) - sample(x - 1, y)) * 0.5;
      // Canvas y=0 is TOP while Three.js CanvasTexture flipY=true puts v=1 at TOP
      const dHdv = (sample(x, y - 1) - sample(x, y + 1)) * 0.5;
      let nx = -dHdu * strength;
      let ny = -dHdv * strength;
      let nz = 1.0;
      const inv = 1.0 / Math.hypot(nx, ny, nz);
      nx *= inv; ny *= inv; nz *= inv;
      const p = (y * w + x) * 4;
      d[p + 0] = Math.round((nx * 0.5 + 0.5) * 255);
      d[p + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      d[p + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      d[p + 3] = 255;
    }
  }
  return d;
}

// 5 mechanic chest drawers aligned 1:1 to Infield_Tool_Chest Y tiers (v in [0.02..0.77], top lid seam at v=0.81)
const drawerTopsV = [0.76, 0.61, 0.46, 0.31, 0.16];
const drawerBotsV = [0.62, 0.47, 0.32, 0.17, 0.02];

function bakeToolboxNormals() {
  const W = 512, H = 512;
  const hBuf = new Float32Array(W * H);
  // Build heightfield for crisp recessed drawer seams & protruding chrome pull handles
  for (let y = 0; y < H; y++) {
    const v = 1.0 - y / H;
    for (let x = 0; x < W; x++) {
      const u = x / W;
      let hVal = 0.50 + (Math.sin(x * 0.19) * Math.cos(y * 0.13) * 0.02);
      // Lid seam
      if (Math.abs(v - 0.81) < 0.008) hVal -= 0.45;
      // Cabinet side stiles
      if (u > 0.035 && u < 0.965) {
        for (let d = 0; d < drawerTopsV.length; d++) {
          const vt = drawerTopsV[d], vb = drawerBotsV[d];
          if (Math.abs(v - vt) < 0.007 || Math.abs(v - vb) < 0.006) hVal -= 0.46;
          const vh = vt - (vt - vb) * 0.24;
          if (u > 0.11 && u < 0.89 && Math.abs(v - vh) < 0.011) hVal += 0.42;
        }
        if (Math.abs(u - 0.042) < 0.007 || Math.abs(u - 0.958) < 0.007) hVal -= 0.35;
      }
      hBuf[y * W + x] = hVal;
    }
  }
  return normalPixels(W, H, hBuf, 3.2, false, false);
}

const hoopVs = [0.345, 0.655]; // Classic 55-gallon twin rolling hoops

function bakeDrumNormals() {
  const W = 512, H = 512;
  const hBuf = new Float32Array(W * H);
  // Heightfield with twin rolling-hoop ribs, top/bottom chime beads & subtle battered sheet-steel dents
  for (let y = 0; y < H; y++) {
    const v = 1.0 - y / H;
    let ribH = 0.0;
    for (const hv of hoopVs) {
      const d = (v - hv) / 0.024;
      if (Math.abs(d) < 1.0) ribH += Math.cos(d * Math.PI * 0.5) * 0.65;
    }
    if (v > 0.955 || v < 0.045) ribH += 0.32;
    for (let x = 0; x < W; x++) {
      const ang = (x / W) * Math.PI * 2;
      const dent = Math.sin(ang * 3.0 + v * 9.0) * Math.cos(ang * 2.0 - v * 7.0) * 0.055;
      hBuf[y * W + x] = 0.5 + ribH + dent;
    }
  }
  return normalPixels(W, H, hBuf, 3.0, true, false);
}

export function bakePropNormals() {
  return { toolbox: bakeToolboxNormals(), drum: bakeDrumNormals() };
}

const forestSpecies = ['oak', 'pine', 'cedar', 'pine_wide', 'douglas_fir', 'golden_oak'];

function cachedArenaTexture(T, cache, compactForest, rel, srgb, texPromises) {
  // Enable ProcThreeTree-style alpha-weighted linear coverage-preserving mipmaps on alpha-cutout
  // botanical bough sprites AND 8x8 2048^2 octahedral impostor albedos (off-main-thread Web Worker!).
  const isFoliageCutout = srgb && rel.startsWith('textures/foliage/') && /(alb|albedo|sprig)/i.test(rel);
  const isImpostorAlbedo = srgb && rel.startsWith('textures/impostors/') && /_alb\.webp$/i.test(rel);
  const foliageAlphaMips = isImpostorAlbedo
    ? { alphaCutoff: 0.30, tilesX: 8, tilesY: 8 }
    : isFoliageCutout
      ? { alphaCutoff: 0.29 }
      : null;
  return cache.loadTexture(T, rel, {
    maxEdge: compactForest && rel.startsWith('textures/impostors/') ? 1024 : 0,
    srgb, wrapS: T.RepeatWrapping, wrapT: T.RepeatWrapping, anisotropy: 8, generateMipmaps: true,
    foliageAlphaMips,
    trackArr: texPromises,
  });
}

// Start only the six coverage pyramids while the track GLBs are being parsed.
// The shared texture pool retains the same upload and completion promise for
// the forest. Set orientation now, before the pixel worker sees the source.
export function primeForestAlbedos(T, cache, compactForest) {
  for (const species of forestSpecies) {
    const rel = `textures/impostors/${species}_alb.webp`;
    cachedArenaTexture(T, cache, compactForest, rel, true).flipY = false;
  }
}

export function primeForestLighting(T, cache, compactForest) {
  // Start expensive alpha mip chains first. Overlap remaining linear maps
  // with track assembly, sharing the final textures.
  const prime = (path, srgb) => cachedArenaTexture(T, cache, compactForest, path, srgb);
  for (const species of forestSpecies) {
    const stem = `textures/impostors/${species}`;
    prime(stem + '_nrm_ao.webp', false).flipY = false;
    prime(stem + '_sss.webp', false).flipY = false;
  }
}

export async function createPlacervilleArenaWorld(T, TSL, renderer, scene, opts = {}) {
  const {
    assetCache = null,
    cloudUniforms = null,
    noise3D = null,
    infieldTrucksScene = null,
    fairgroundsHeroScene = null,
    sierraTreesScene = null,
    heroTreesScene = null,
    scultaTracksideScene = null,
    scultaNatureScene = null,
    woodlandPropsScene = null,
  } = opts;

  const {
    float, vec2, vec3, uniform, attribute, varying, texture, uv,
    positionWorld, positionLocal, normalWorld, normalWorldGeometry, transformNormalToView, cameraPosition,
    abs, length, floor, fract, clamp, mix, smoothstep, step, min, max, normalize, dot, pow, sin, cos, fwidth, mod,
    exp, reflect,
  } = TSL;
  const safeSqrt = typeof TSL.sqrt === 'function'
    ? x => TSL.sqrt(max(x, float(1e-4)))
    : x => pow(max(x, float(1e-4)), float(0.5));
  const sharedNoise3D = noise3D ?? null;
  const hasNoise3D = !!(sharedNoise3D && typeof TSL.texture3D === 'function');
  const sampleN3 = uvw => {
    const s = TSL.texture3D(sharedNoise3D, uvw);
    return typeof s?.level === 'function' ? s.level(0) : s;
  };
  // `bottle-sea/src/world/rock.js` two-scale 3D noise gradient bumps (`.g` Worley detail finite differences).
  // Gracefully returns null when `noise3D` / `TSL.texture3D` is unavailable (e.g. headless unit tests).
  const eval3DRockGrad = (wp, scale1, scale2, w1, w2, fade1, fade2, eps = 0.012) => {
    if (!hasNoise3D) return null;
    const e = float(eps);
    const q1 = wp.mul(scale1);
    const h0 = sampleN3(q1).g;
    const g1 = vec3(
      sampleN3(q1.add(vec3(e, float(0.0), float(0.0)))).g.sub(h0),
      sampleN3(q1.add(vec3(float(0.0), e, float(0.0)))).g.sub(h0),
      sampleN3(q1.add(vec3(float(0.0), float(0.0), e))).g.sub(h0),
    );
    const q2 = wp.mul(scale2);
    const k0 = sampleN3(q2).g;
    const g2 = vec3(
      sampleN3(q2.add(vec3(e, float(0.0), float(0.0)))).g.sub(k0),
      sampleN3(q2.add(vec3(float(0.0), e, float(0.0)))).g.sub(k0),
      sampleN3(q2.add(vec3(float(0.0), float(0.0), e))).g.sub(k0),
    );
    return clamp(g1.mul(w1).mul(fade1).add(g2.mul(w2).mul(fade2)), vec3(-0.50, -0.50, -0.50), vec3(0.50, 0.50, 0.50));
  };
  const tslCommon = createTslCommon(TSL);
  const { noise2, fbm2, perturbWorldNormalRNM, evalCloudShadow, evalOrganicWind } = tslCommon;
  const cloudDirect = tslCommon.evalCloudShadowDirect
    ?? ((wxz, cu) => evalCloudShadow(wxz, cu.uCloudOffset, cu.uLightDir ?? cu.uSunDir, cu.uCloudCover, cu.uDaylight));

  const group = new T.Group();
  let updateFixtures = null;
  group.name = 'PLACERVILLE_ARENA_WORLD';
  const dynamicPropsGroup = new T.Group();
  dynamicPropsGroup.name = 'PLACERVILLE_DYNAMIC_PROPS';

  // --- Shared uniforms: borrow external nodes when given, otherwise own a uniform we can drive ---
  const owned = {};
  const own = (key, ext, init) => {
    if (ext) return ext;
    owned[key] = uniform(init);
    return owned[key];
  };
  // Always own `sunDir` unless an explicit `opts.uSunDir` override is supplied, so `update({ sunDir })`
  // is ALWAYS live (and falls back to syncing from live `cloudUniforms.uLightDir ?? cloudUniforms.uSunDir`)!
  const initSunVec = (cloudUniforms?.uLightDir?.value ?? cloudUniforms?.uSunDir?.value)
    ? (cloudUniforms.uLightDir?.value ?? cloudUniforms.uSunDir.value).clone().normalize()
    : new T.Vector3(0.45, 0.72, 0.52).normalize();
  const uSunDir = own('sunDir', opts.uSunDir ?? null, initSunVec);
  const uDaylight = own('daylight', opts.uDaylight ?? cloudUniforms?.uDaylight, 1.0);
  const uWetness = own('wetness', opts.uWetness, 0.0);
  const uSnowCover = own('snowCover', opts.uSnowCover, 0.0);
  const uTime = uniform(0.0);
  const uWindStrength = uniform(1.0);
  const uTreeWind = uniform(new T.Vector4(0, 0, 0, 0));
  const advanceTreeWind = createTreeWind(uTreeWind.value);
  // Floodlights, Edison string lights & volumetric dusk cones warm up during late Golden Hour and blaze at Dusk/Night!
  const uFloodDemand = uniform(0.0);
  const uNightGlow = max(smoothstep(0.06, 0.45, uDaylight).oneMinus(), uFloodDemand);
  const uDuskConeVis = smoothstep(0.05, 0.55, uDaylight).oneMinus();

  const cloudShade = wxz => (cloudUniforms
    ? mix(float(0.68), float(1.06), clamp(cloudDirect(wxz, cloudUniforms), 0.0, 1.0))
    : float(1.0));

  // Wet surfaces darken warmly by porous moisture absorption (ZERO blue sky gloss!) with satin dampness.
  const applyWet = (col, rough, porosity = 1.0) => {
    const w = clamp(uWetness, 0.0, 1.0).mul(porosity);
    return {
      col: col.mul(mix(vec3(1.0, 1.0, 1.0), vec3(0.60, 0.58, 0.54), w)),
      rough: mix(rough, rough.mul(0.56).add(0.18), w),
    };
  };
  const SNOW_COL = vec3(0.88, 0.89, 0.90);

  // --- Textures --------------------------------------------------------------------------------
  const ownedTextures = [];
  const texPromises = [];
  const loadTex = (rel, srgb) => {
    let tex;
    if (assetCache?.loadTexture) {
      tex = cachedArenaTexture(T, assetCache, opts.compactForest, rel, srgb, texPromises);
    } else {
      const url = assetCache?.getVersionedUrl?.(rel, `./${rel}`) || `./${rel}`;
      let done;
      texPromises.push(new Promise(r => { done = r; }));
      tex = new T.TextureLoader().load(url, () => done(true), undefined, () => done(false));
      tex.wrapS = tex.wrapT = T.RepeatWrapping;
      tex.anisotropy = 8;
      tex.colorSpace = srgb ? T.SRGBColorSpace : T.NoColorSpace;
      ownedTextures.push(tex);
    }
    return tex;
  };
  const pbr = name => ({
    alb: loadTex(`textures/${name}/${name}_albedo_1k.jpg`, true),
    nrm: loadTex(`textures/${name}/${name}_normal_gl_1k.webp`, false),
    orm: loadTex(`textures/${name}/${name}_orm_1k.jpg`, false),
  });
  // T6A VRAM Cleanup (-48 MiB): Removed 3 unused Poly Haven 1K PBR sets (`aerial_grass_rock`, `forrest_ground_01`, `rock_boulder_dry`)
  const TX = {
    concrete: pbr('concrete_wall_003'),
    iron: pbr('corrugated_iron_02'),
    planks: pbr('weathered_brown_planks'),
  };
  // Nano Banana Pro 3 Hotspot PBR Trim-Sheet Packs + Horizontally-Tiling Transparent Weathering Decals
  const hotspot = name => ({
    alb: loadTex(`textures/hotspot/${name}_albedo.webp`, true),
    nrm: loadTex(`textures/hotspot/${name}_normal.webp`, false),
    orm: loadTex(`textures/hotspot/${name}_orm.webp`, false),
  });
  const HS = {
    gunmetal: hotspot('gunmetal_forged'),
    tanker: hotspot('tanker_stainless'),
    diamond: hotspot('diamond_tread'),
    bolts: hotspot('armor_bolts'),
    timber: hotspot('fairgrounds_timber'),
    corrugated: hotspot('fairgrounds_corrugated'),
  };
  const DECAL = {
    leak: loadTex('textures/decals/leakage_rust_oil_tiling.webp', true),
    hazardMud: loadTex('textures/decals/hazard_mud_scuff_tiling.webp', true),
  };
  // Nano Banana 3 Seamless 1K Alpine, Woodland, Meadow & Mossy Boulder PBR Sets (Albedo + Multi-Scale Normal + AO/Rough/Depth ORM!)
  const alpinePbr = name => ({
    alb: loadTex(`textures/alpine/${name}_alb.webp`, true),
    nrm: loadTex(`textures/alpine/${name}_nrm.webp`, false),
    orm: loadTex(`textures/alpine/${name}_orm.webp`, false),
  });
  const ALPINE = {
    granite: alpinePbr('sierra_granite_cliff'),
    floor: alpinePbr('woodland_floor'),
    meadow: alpinePbr('infield_meadow'),
    boulder: alpinePbr('mossy_boulder'),
  };
  if (DECAL.leak) DECAL.leak.wrapT = T.ClampToEdgeWrapping;
  if (DECAL.hazardMud) DECAL.hazardMud.wrapT = T.ClampToEdgeWrapping;

  const disposables = [];
  const track = o => { disposables.push(o); return o; };
  const newMat = (props = {}) => {
    const m = new T.MeshStandardNodeMaterial(props);
    // Keep matte concrete/wood/hills from reflecting bright blue sky IBL when wet!
    if (props.envMapIntensity === undefined) {
      m.envMapIntensity = (props.metalness ?? 0) > 0.35 ? 0.80 : 0.32;
    }
    return track(m);
  };

  // =============================================================================================
  await opts.yieldToMenu?.();
  // 1. Concrete New-Jersey barrier
  // =============================================================================================
  const layout = buildPerimeterBarrierProfile();
  const barrierRingLen = layout.ringLength;
  // Integer number of texture repeats around the loop, so the closure seam is invisible.
  const CONCRETE_TILE = barrierRingLen / Math.round(barrierRingLen / 2.2);

  const barrierScuffTex = loadTex('textures/concrete/jersey_barrier_scuffed_1k.webp', true);
  // Precast concrete Jersey safety barrier (`target_01`, `target_04`, `target_06` bottom-right!)
  // Raw weathered warm off-white precast concrete with photographic expansion joints, chipped corners,
  // curved black rubber tyre-rub arcs & reddish-brown bottom mud splash (zero arcade red/white chevrons!).
  const barrierMesh = (() => {
    const b = new GeoBuilder({ aTanU: 3, aTanV: 3, aBarrier: 2 });
    sweepProfileAroundRing(b, layout.ring, layout.profile, {
      zAt: r => r.z - BARRIER.embed,
      extraFor: (p, sn) => ({ aBarrier: [p[1] - BARRIER.embed, Math.abs(sn[0]) < 0.3 ? 0 : Math.sign(p[0])] }),
    });
    const geom = track(b.toGeometry(T));

    const mat = newMat({ roughness: 0.84, metalness: 0.0 });
    const vUv = uv();
    const tUv = vUv.div(CONCRETE_TILE);
    const hAbove = attribute('aBarrier', 'vec2').x;
    const side = attribute('aBarrier', 'vec2').y; // -1 track face, +1 back face, 0 top
    const wp = positionWorld;
    const wxz = vec2(wp.x, wp.z);
    const s = vUv.x;

    const trackFace = clamp(side.negate(), 0.0, 1.0);
    // P4: Per-3.0m precast block randomized UV offset & horizontal flip kills repetitive barrier tiling!
    const blockLen = float(3.0);
    const blockIdx = floor(s.div(blockLen));
    const blockLocal = fract(s.div(blockLen));
    const blockRand = fract(sin(blockIdx.mul(127.1).add(31.7)).mul(43758.5453));
    const blockFlip = step(float(0.5), fract(sin(blockIdx.mul(269.5).add(17.3)).mul(43758.5453)));
    const variedU = mix(blockLocal, float(1.0).sub(blockLocal), blockFlip).mul(0.5).add(blockRand.mul(0.5));
    const bUv = vec2(variedU, clamp(hAbove.div(1.22), 0.01, 0.99));
    const photoBarrier = texture(barrierScuffTex, bUv).rgb.mul(vec3(0.68, 0.63, 0.56));
    const rawConcrete = texture(TX.concrete.alb, tUv).rgb.mul(vec3(0.70, 0.65, 0.58));
    let col = mix(rawConcrete, photoBarrier, trackFace.mul(0.88));
    const orm = texture(TX.concrete.orm, tUv);
    let rough = orm.g.mul(0.84).add(0.14);

    // Subtle per-3.0m precast block tint variation & crisp recessed expansion-joint shadow
    const blockTint = float(0.90).add(blockRand.mul(0.18));
    const jointDist = min(blockLocal, float(1.0).sub(blockLocal)).mul(blockLen);
    const jointSeam = smoothstep(0.010, 0.042, jointDist).oneMinus();
    col = col.mul(blockTint).mul(float(1.0).sub(jointSeam.mul(0.64)));

    // Crisp weathered motorsport decals on concrete track face:
    // 1) Faded corner-entry apex hazard chevrons strictly in Turns 1-4 (high-contrast fairgrounds sightline!)
    const inTurnApex = smoothstep(46.0, 56.0, abs(wp.x));
    const chevronBand = smoothstep(0.56, 0.62, hAbove).mul(smoothstep(0.94, 1.00, hAbove).oneMinus());
    const chevronWave = step(float(0.5), fract(s.mul(0.52).add(hAbove.mul(0.65))));
    const chevronWear = smoothstep(0.24, 0.72, noise2(vec2(s.mul(0.85), hAbove.mul(3.2))));
    const chevronCol = mix(vec3(0.76, 0.24, 0.08), vec3(0.84, 0.80, 0.72), chevronWave);
    const chevronMask = inTurnApex.mul(chevronBand).mul(trackFace).mul(chevronWear).mul(0.62);
    col = mix(col, chevronCol, chevronMask);
    rough = mix(rough, float(0.64), chevronMask);

    // 2) Subtle multi-color derby fender paint-transfer rub streaks along the mid-wall impact zone
    const paintZone = smoothstep(0.34, 0.42, hAbove).mul(smoothstep(0.68, 0.78, hAbove).oneMinus());
    const paintHit = smoothstep(0.66, 0.88, noise2(vec2(s.mul(0.11), hAbove.mul(2.4).add(1.7))));
    const paintPick = fract(sin(floor(s.mul(0.16)).mul(91.7)).mul(43758.5453));
    const paintStreakCol = mix(vec3(0.58, 0.12, 0.08), mix(vec3(0.74, 0.56, 0.14), vec3(0.16, 0.34, 0.56), smoothstep(0.35, 0.72, paintPick)), smoothstep(0.15, 0.55, paintPick));
    const paintRub = paintZone.mul(paintHit).mul(trackFace).mul(0.48);
    col = mix(col, paintStreakCol, paintRub);
    rough = mix(rough, float(0.58), paintRub);

    // 3) Extra randomized dark rubber tyre-rub arcs varying organically around turns
    const arcPhase = fract(s.mul(0.14).add(blockRand.mul(0.45)));
    const arcY = float(0.28).add(sin(arcPhase.mul(3.14159)).mul(0.48));
    const arcBand = smoothstep(0.04, 0.16, abs(hAbove.sub(arcY))).oneMinus();
    const hits = smoothstep(0.52, 0.84, noise2(vec2(s.mul(0.055), 3.7)));
    const scuff = arcBand.mul(hits).mul(trackFace);
    col = mix(col, vec3(0.042, 0.040, 0.038), scuff.mul(0.76));
    rough = mix(rough, float(0.54), scuff);

    // 4) Rich Placerville chocolate-mud splash grounding + Tiling Transparent Decal Overlays (0 extra draw calls!)
    const grime = smoothstep(0.0, 0.44, hAbove).oneMinus().mul(0.72);
    col = mix(col, vec3(0.24, 0.13, 0.068), grime.mul(0.72));

    // Horizontally-tiling transparent top-down water/rust weep leakage from concrete cap
    // Note: flipY=true on WebGPU TextureLoader means v=1.0 is TOP of image (where drips start) and v=0.0 is BOTTOM!
    const leakUv = vec2(s.mul(0.26).add(blockRand.mul(0.6)), clamp(hAbove.div(1.06), 0.02, 0.98));
    const leakSample = texture(DECAL.leak, leakUv);
    const leakW = leakSample.a.mul(0.48);
    col = mix(col, leakSample.rgb.mul(0.82), leakW);
    rough = mix(rough, float(0.88), leakW);

    // Horizontally-tiling transparent organic mud-splatter + horizontal rubber tyre-scuff strip (bottom half of image: v in [0.01..0.50])
    const mudDecV = mix(float(0.01), float(0.50), clamp(hAbove.div(0.76), 0.0, 1.0));
    const mudDecUv = vec2(s.mul(0.22).add(blockRand.mul(0.8)), mudDecV);
    const mudDecSample = texture(DECAL.hazardMud, mudDecUv);
    const mudDecW = mudDecSample.a.mul(trackFace).mul(0.72);
    col = mix(col, mudDecSample.rgb, mudDecW);
    rough = mix(rough, float(0.76), mudDecW);

    const wet = applyWet(col, rough, 0.9);
    col = wet.col; rough = wet.rough;

    // Snow piles on the flat top.
    const nW = normalize(normalWorld);
    const snow = clamp(uSnowCover, 0.0, 1.0).mul(smoothstep(0.55, 0.85, nW.y));
    col = mix(col, SNOW_COL, snow);
    rough = mix(rough, float(0.7), snow);

    mat.colorNode = col.mul(cloudShade(wxz));
    mat.aoNode = orm.r.mul(grime.mul(.46).oneMinus());
    mat.roughnessNode = rough;
    mat.metalnessNode = float(0.0);

    // Normal map in the swept frame (aTanU along the ring, aTanV up/down the profile).
    const nm = texture(TX.concrete.nrm, tUv).xyz.mul(2.0).sub(1.0);
    const tU = normalize(attribute('aTanU', 'vec3'));
    const tV = normalize(attribute('aTanV', 'vec3'));
    const nStrength = mix(.85, .22, snow);
    const nMapped = normalize(tU.mul(nm.x.mul(nStrength)).add(tV.mul(nm.y.mul(nStrength))).add(nW.mul(nm.z)));
    mat.normalNode = transformNormalToView(nMapped);

    const mesh = new T.Mesh(geom, mat);
    mesh.name = 'ARENA_JERSEY_BARRIER';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  })();
  group.add(barrierMesh);

  // =============================================================================================
  await opts.yieldToMenu?.();
  // 2. Tyre wall + 8 inner corner bundles (2 InstancedMeshes, 1 shared material)
  // =============================================================================================
  const buildTyreStackGeometry = (outerR, innerR, tyreH, count, radialSegs) => {
    const pts = [];
    const idx = [];
    const push = (r, y, k) => { pts.push(new T.Vector2(r, y)); idx.push(k); };
    for (let k = 0; k < count; k++) {
      const y0 = k * tyreH;
      // Compact 3-point rounded tyre section (cuts ~185K triangles across 834 tyre stacks with identical silhouette!)
      push(innerR + 0.015, y0 + 0.012, k);
      push(outerR, y0 + tyreH * 0.50, k);
      push(innerR + 0.015, y0 + tyreH - 0.012, k);
    }
    // Down the inside of the hole (normals face the axis, so the dark interior reads from above).
    const top = count * tyreH;
    push(innerR, top - 0.03, count - 1);
    push(innerR, 0.03, 0);
    const g = new T.LatheGeometry(pts, radialSegs);
    const n = pts.length;
    const vCount = g.attributes.position.count;
    const aTyre = new Float32Array(vCount * 2);
    for (let i = 0; i < vCount; i++) {
      const j = i % n;
      aTyre[i * 2] = idx[j];
      aTyre[i * 2 + 1] = pts[j].x / outerR;
    }
    g.setAttribute('aTyre', new T.BufferAttribute(aTyre, 2));
    return g;
  };

  const tyreMat = (() => {
    const mat = newMat({ roughness: 0.86, metalness: 0.0 });
    const paint = attribute('aPaint', 'vec4'); // rgb = primary paint, a = amount (0 bare rubber)
    const tyre = attribute('aTyre', 'vec2'); // x = tyre index in stack, y = radius / outerR
    const wp = positionWorld;
    const wxz = vec2(wp.x, wp.z);
    const nW = normalize(normalWorld);
    const rubberNoise = noise2(wxz.mul(9.0).add(wp.y.mul(5.0)));
    let col = vec3(0.034, 0.033, 0.032).mul(float(0.85).add(rubberNoise.mul(0.3)));
    // Dust settles on up-facing sidewalls.
    col = mix(col, vec3(0.16, 0.135, 0.11), smoothstep(0.5, 0.95, nW.y).mul(0.55));
    let rough = float(0.84).add(rubberNoise.mul(0.08));

    // Alternating paint per tyre in the stack (bundles: orange/white apex stripes; wall: red/white).
    const parity = mod(tyre.x, 2.0);
    const paintCol = mix(paint.rgb, vec3(0.80, 0.79, 0.76), parity);
    const outerZone = smoothstep(0.72, 0.86, tyre.y);
    const scuffs = smoothstep(0.30, 0.62, fbm2(wxz.mul(3.4).add(vec2(wp.y.mul(6.0), 0.0))));
    const paintMask = paint.a.mul(outerZone).mul(scuffs);
    mat.aoNode = mix(.22, 1, smoothstep(.52, .94, tyre.y));
    col = mix(col, paintCol, paintMask);
    rough = mix(rough, float(0.58), paintMask);

    const wet = applyWet(col, rough, 0.7);
    const snow = clamp(uSnowCover, 0.0, 1.0).mul(smoothstep(0.6, 0.9, nW.y));
    mat.colorNode = mix(wet.col, SNOW_COL, snow).mul(cloudShade(wxz));
    mat.roughnessNode = mix(wet.rough, float(0.7), snow);
    mat.metalnessNode = float(0.0);
    return mat;
  })();

  const dummy = new T.Object3D();
  const tyreWallMesh = (() => {
    const tyreH = TYRE_WALL.stackHeight / TYRE_WALL.tyresPerStack;
    const geom = track(buildTyreStackGeometry(TYRE_WALL.outerR, TYRE_WALL.innerR, tyreH, TYRE_WALL.tyresPerStack, 6));
    const stacks = layout.tyreStacks;
    const paint = new Float32Array(stacks.length * 4);
    const mesh = new T.InstancedMesh(geom, tyreMat, stacks.length);
    const rand = mulberry32(0x71e5);
    for (let i = 0; i < stacks.length; i++) {
      const st = stacks[i];
      dummy.position.set(st.x, st.z - 0.04, -st.y);
      dummy.rotation.set((rand() - 0.5) * 0.03, rand() * Math.PI * 2, (rand() - 0.5) * 0.03);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      // Every 3rd stack of the outer row is a painted apex stack (red/white).
      const painted = st.row === 1 && st.k % 3 === 0;
      paint.set(painted ? [0.62, 0.05, 0.04, 0.9] : [0, 0, 0, 0], i * 4);
    }
    geom.setAttribute('aPaint', new T.InstancedBufferAttribute(paint, 4));
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    mesh.name = 'ARENA_TYRE_WALL';
    mesh.userData.noCastShadow = true;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    return mesh;
  })();
  group.add(tyreWallMesh);

  const innerBundleMesh = (() => {
    const tyreH = INNER_BUNDLE.height / INNER_BUNDLE.tyres;
    const geom = track(buildTyreStackGeometry(INNER_BUNDLE.outerR, INNER_BUNDLE.innerR, tyreH, INNER_BUNDLE.tyres, 12));
    const n = ARENA_INNER_TYRES.length;
    const paint = new Float32Array(n * 4);
    const mesh = new T.InstancedMesh(geom, tyreMat, n);
    for (let i = 0; i < n; i++) {
      const [tx, ty] = ARENA_INNER_TYRES[i];
      dummy.position.set(tx, groundZBlender(tx, ty) - 0.03, -ty);
      dummy.rotation.set(0, i * 0.7, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      paint.set([0.95, 0.38, 0.04, 1.0], i * 4);
    }
    geom.setAttribute('aPaint', new T.InstancedBufferAttribute(paint, 4));
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    mesh.name = 'ARENA_INNER_TYRE_BUNDLES';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  })();
  group.add(innerBundleMesh);

  // =============================================================================================
  // Shared static materials (backdrop, gantry, fence frame) - one instance each for batching
  // =============================================================================================
  // Dominant-axis world projection: one texture fetch per map, no reliance on primitive UVs.
  const worldProjection = (scale) => {
    const n = abs(normalWorldGeometry);
    const wp = positionWorld;
    const xy = vec2(wp.x, wp.y), zy = vec2(wp.z, wp.y), xz = vec2(wp.x, wp.z);
    const pickX = step(n.z, n.x);
    const pickY = step(max(n.x, n.z), n.y);
    const tuv = mix(mix(xy, zy, pickX), xz, pickY).mul(scale);
    return { tuv, pickX, pickY };
  };
  const texturedMat = (set, { scale = 0.5, tint = vec3(1, 1, 1), metal = 0.0, roughMul = 1.0, porosity = 0.8, paint = null } = {}) => {
    const mat = newMat({ roughness: 0.8, metalness: metal });
    const { tuv, pickX, pickY } = worldProjection(scale);
    let col = texture(set.alb, tuv).rgb.mul(tint);
    if (paint) {
      // Flaking paint: paint colour modulated by the texture's luminance, bare wood where it's worn.
      const lum = col.dot(vec3(0.299, 0.587, 0.114));
      const flake = smoothstep(0.35, 0.65, fbm2(tuv.mul(3.0)));
      col = mix(col, paint.mul(lum.mul(1.6).add(0.35)), flake);
    }
    const orm = texture(set.orm, tuv);
    const wxz = vec2(positionWorld.x, positionWorld.z);
    const wet = applyWet(col, orm.g.mul(roughMul), porosity);
    const snow = clamp(uSnowCover, 0.0, 1.0).mul(smoothstep(0.65, 0.92, normalWorldGeometry.y));
    mat.colorNode = mix(wet.col, SNOW_COL, snow).mul(cloudShade(wxz));
    mat.roughnessNode = mix(wet.rough, float(0.7), snow);
    mat.metalnessNode = float(metal).mul(snow.oneMinus());
    mat.aoNode = mix(orm.r, 1, snow);
    // Match the world projection used by each albedo. Tangent-space +U
    // points along world Z on X faces and world X everywhere else.
    const nm = texture(set.nrm, tuv).xy.mul(2).sub(1);
    const bump = mix(mix(vec3(nm.x, nm.y, 0), vec3(0, nm.y, nm.x), pickX),
      vec3(nm.x, 0, nm.y), pickY);
    const detail = bump.mul(snow.oneMinus()).mul(metal ? .6 : .42);
    mat.normalNode = transformNormalToView(normalize(normalWorldGeometry.add(detail)));
    return mat;
  };

  const matTimber = texturedMat(TX.planks, { scale: 0.45, tint: vec3(0.76, 0.70, 0.62) });
  const matIron = texturedMat(TX.iron, { scale: 0.42, tint: vec3(0.64, 0.65, 0.68), metal: 0.68, roughMul: 0.56, porosity: 0.25 });
  matIron.side = T.DoubleSide; // Solid visible covered corrugated grandstand roofs from underneath
  const matConcrete = texturedMat(TX.concrete, { scale: 0.45, tint: vec3(0.78, 0.74, 0.68) });
  const matBarnRed = texturedMat(TX.planks, { scale: 0.45, paint: vec3(0.48, 0.07, 0.05) });

  // W5 P2.4/P4.5: Darker weathered galvanized steel (fence posts, slimmer tension rails, floodlight masts — zero pale silver pipes!)
  const matSteel = (() => {
    const mat = newMat({ roughness: 0.42, metalness: 0.76 });
    const wp = positionWorld;
    const mottle = fbm2(vec2(wp.x.add(wp.z), wp.y).mul(1.7));
    let col = vec3(0.31, 0.325, 0.335).mul(float(0.84).add(mottle.mul(0.26)));
    let rough = float(0.34).add(mottle.mul(0.18));
    const wet = applyWet(col, rough, 0.25);
    mat.colorNode = wet.col.mul(cloudShade(vec2(wp.x, wp.z)));
    mat.roughnessNode = wet.rough;
    mat.metalnessNode = float(0.76);
    return mat;
  })();

  // Clean structural dark powder-coated / weathered gunmetal steel (start/finish truss towers, overhead box truss, sign frame).
  const matDarkSteel = (() => {
    const mat = newMat({ roughness: 0.42, metalness: 0.78 });
    const wp = positionWorld;
    const mottle = fbm2(vec2(wp.x.add(wp.z), wp.y).mul(1.4));
    let col = vec3(0.16, 0.175, 0.19).mul(float(0.84).add(mottle.mul(0.28)));
    // Subtle dusty clay ground patina near tower bases
    const dustBase = smoothstep(0.0, 1.8, wp.y).oneMinus().mul(0.32);
    col = mix(col, vec3(0.32, 0.20, 0.12), dustBase);
    let rough = mix(float(0.36).add(mottle.mul(0.14)), float(0.82), dustBase);
    const wet = applyWet(col, rough, 0.28);
    mat.colorNode = wet.col.mul(cloudShade(vec2(wp.x, wp.z)));
    mat.roughnessNode = wet.rough;
    mat.metalnessNode = mix(float(0.78), float(0.25), dustBase);
    return mat;
  })();

  // Matte-black steel visor housings for overhead countdown light pods.
  const matPodHood = (() => {
    const mat = newMat({ roughness: 0.56, metalness: 0.34 });
    const wp = positionWorld;
    const wet = applyWet(vec3(0.055, 0.058, 0.064), float(0.56), 0.3);
    mat.colorNode = wet.col.mul(cloudShade(vec2(wp.x, wp.z)));
    mat.roughnessNode = wet.rough;
    mat.metalnessNode = float(0.34);
    return mat;
  })();

  const matCanvas = (() => {
    const mat = newMat({ roughness: 0.9, metalness: 0.0, side: T.DoubleSide });
    const wp = positionWorld;
    const stripe = step(0.5, fract(wp.x.add(wp.z).mul(0.6)));
    const col = mix(vec3(0.82, 0.80, 0.76), vec3(0.62, 0.08, 0.06), stripe);
    const wet = applyWet(col, float(0.9), 0.8);
    mat.colorNode = wet.col.mul(cloudShade(vec2(wp.x, wp.z)));
    mat.roughnessNode = wet.rough;
    return mat;
  })();

  // Pass 6: Authentic 6x3 multi-bulb stadium floodlight banks glowing warmly during Golden Hour & Dusk (`target_05`!)
  const matFloodLamp = (() => {
    const mat = newMat({ roughness: 0.22, metalness: 0.25 });
    const luv = uv();
    const gx = fract(luv.x.mul(6.0)).sub(0.5);
    const gy = fract(luv.y.mul(3.0)).sub(0.5);
    const lampDist = length(vec2(gx.mul(1.15), gy.mul(1.25)));
    const bulbCore = smoothstep(0.22, 0.44, lampDist).oneMinus();
    mat.colorNode = mix(vec3(0.12, 0.12, 0.13), vec3(1.0, 0.96, 0.88), bulbCore);
    // Warm golden-white stadium floodlights active in evening/golden-hour & blazing at dusk/night -> soft Karis HDR bloom!
    mat.emissiveNode = vec3(1.0, 0.91, 0.74).mul(bulbCore).mul(uNightGlow.mul(14.0).add(0.42));
    return mat;
  })();

  // --- Canvas textures (sign, billboard atlas & Wave F6b weathered fairgrounds prop PBR sets) ---
  const maxAniso = renderer?.getMaxAnisotropy?.() || 16;
  const makeCanvasTex = (w, h, draw, { srgb = true, wrapS = T.ClampToEdgeWrapping, wrapT = T.ClampToEdgeWrapping } = {}) => {
    if (typeof document === 'undefined' && typeof OffscreenCanvas === 'undefined') return null;
    const c = typeof document !== 'undefined' ? document.createElement('canvas') : new OffscreenCanvas(w, h);
    c.width = w; c.height = h;
    const ctx = c.getContext('2d', {willReadFrequently:true});
    draw(ctx, w, h);
    const tex = staticMap(T, ctx.getImageData(0, 0, w, h).data, w, h);
    tex.colorSpace = srgb ? T.SRGBColorSpace : T.NoColorSpace;
    tex.wrapS = wrapS;
    tex.wrapT = wrapT;
    tex.anisotropy = maxAniso;
    tex.generateMipmaps = true;
    tex.minFilter = T.LinearMipmapLinearFilter;
    tex.magFilter = T.LinearFilter;
    ownedTextures.push(tex);
    return tex;
  };
  const normalTexture = (w, h, pixels, wrapX, wrapY) => makeCanvasTex(
    w, h,
    ctx => {
      const img = ctx.createImageData(w, h);
      img.data.set(pixels);
      ctx.putImageData(img, 0, 0);
    },
    {
      srgb: false,
      wrapS: wrapX ? T.RepeatWrapping : T.ClampToEdgeWrapping,
      wrapT: wrapY ? T.RepeatWrapping : T.ClampToEdgeWrapping,
    },
  );
  // Clean face-aligned box-projected UVs (gives valid tangent space for normal maps on Sculta & Smart-UV GLB meshes!)
  const applyBoxProjectedUvs = (geom, explicitBounds = null) => {
    const posAttr = geom?.attributes?.position;
    if (!posAttr) return geom;
    const nrmAttr = geom.attributes.normal;
    const count = posAttr.count;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
    if (explicitBounds) {
      ({ minX, maxX, minY, maxY, minZ, maxZ } = explicitBounds);
    } else {
      for (let i = 0; i < count; i++) {
        const x = posAttr.getX(i), y = posAttr.getY(i), z = posAttr.getZ(i);
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
    }
    const spanX = Math.max(1e-4, maxX - minX);
    const spanY = Math.max(1e-4, maxY - minY);
    const spanZ = Math.max(1e-4, maxZ - minZ);
    const uvs = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      const x = posAttr.getX(i), y = posAttr.getY(i), z = posAttr.getZ(i);
      const ax = nrmAttr ? Math.abs(nrmAttr.getX(i)) : 0;
      const ay = nrmAttr ? Math.abs(nrmAttr.getY(i)) : 0;
      const az = nrmAttr ? Math.abs(nrmAttr.getZ(i)) : 1;
      let u = 0, v = 0;
      if (ay >= ax && ay >= az) {
        u = (x - minX) / spanX;
        v = (z - minZ) / spanZ;
      } else if (ax > az) {
        u = (z - minZ) / spanZ;
        v = (y - minY) / spanY;
      } else {
        u = (x - minX) / spanX;
        v = (y - minY) / spanY;
      }
      uvs[i * 2 + 0] = Math.max(0, Math.min(1, u));
      uvs[i * 2 + 1] = Math.max(0, Math.min(1, v));
    }
    geom.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
    return geom;
  };

  // Wave F6b: Procedural 512x512 Weathered Matte-Crimson Mechanic's Toolbox PBR Set (Albedo + Roughness + Normal!)
  await opts.yieldToMenu?.();
  const TOOLBOX_PBR = (() => {
    const W = 512, H = 512;
    const rand = mulberry32(0x7001B005);


    const alb = makeCanvasTex(W, H, (ctx) => {
      // Base sun-faded matte crimson steel (#7d1f18 -> darker grime lower down)
      const bg = ctx.createLinearGradient(0, 0, 0, H);
      bg.addColorStop(0.0, '#88261e');
      bg.addColorStop(0.30, '#7d1f18');
      bg.addColorStop(0.74, '#6b1a14');
      bg.addColorStop(1.0, '#44120d');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, W, H);

      // Subtle painted-sheet steel patina & grime mottling
      for (let i = 0; i < 480; i++) {
        const x = rand() * W, y = rand() * H;
        const r = 8 + rand() * 34;
        ctx.fillStyle = rand() < 0.52
          ? `rgba(28, 14, 10, ${0.03 + rand() * 0.06})`
          : `rgba(176, 98, 72, ${0.02 + rand() * 0.045})`;
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
      }

      // Outer cabinet frame side stiles
      ctx.fillStyle = 'rgba(20, 6, 4, 0.42)';
      ctx.fillRect(0, 0, 18, H);
      ctx.fillRect(W - 18, 0, 18, H);

      // Top lid seam (v = 0.81 -> y = 97) & dusty top-lip patina
      const lidY = Math.round((1.0 - 0.81) * H);
      ctx.fillStyle = '#180604';
      ctx.fillRect(10, lidY - 3, W - 20, 6);
      ctx.fillStyle = 'rgba(225, 165, 130, 0.22)';
      ctx.fillRect(10, lidY + 3, W - 20, 2);

      // Crisp horizontal recessed drawers + brushed chrome pull handles
      for (let d = 0; d < drawerTopsV.length; d++) {
        const y0 = Math.round((1.0 - drawerTopsV[d]) * H);
        const y1 = Math.round((1.0 - drawerBotsV[d]) * H);
        const dh = y1 - y0;
        // Subtle per-drawer bevel gradient
        const dg = ctx.createLinearGradient(0, y0, 0, y1);
        dg.addColorStop(0.0, 'rgba(255, 185, 150, 0.10)');
        dg.addColorStop(0.18, 'rgba(0, 0, 0, 0.0)');
        dg.addColorStop(0.84, 'rgba(0, 0, 0, 0.14)');
        dg.addColorStop(1.0, 'rgba(0, 0, 0, 0.36)');
        ctx.fillStyle = dg;
        ctx.fillRect(22, y0, W - 44, dh);

        // Recessed dark horizontal drawer gaps
        ctx.fillStyle = '#150504';
        ctx.fillRect(18, y0 - 3, W - 36, 5);
        ctx.fillRect(18, y1 - 2, W - 36, 4);
        // Side drawer gaps
        ctx.fillRect(18, y0, 4, dh);
        ctx.fillRect(W - 22, y0, 4, dh);

        // Mechanic hand-grease smudge around drawer handle center
        const hy = y0 + Math.round(dh * 0.24);
        const grd = ctx.createRadialGradient(W * 0.5, hy + 8, 8, W * 0.5, hy + 8, 120);
        grd.addColorStop(0.0, 'rgba(18, 12, 10, 0.34)');
        grd.addColorStop(1.0, 'rgba(18, 12, 10, 0.0)');
        ctx.fillStyle = grd;
        ctx.fillRect(W * 0.22, y0, W * 0.56, dh);

        // Brushed chrome aluminum horizontal pull bar + crisp cast underside shadow
        const px0 = 56, pw = W - 112, ph = 11;
        ctx.fillStyle = 'rgba(10, 4, 3, 0.72)';
        ctx.fillRect(px0 + 2, hy + ph, pw - 2, 6);
        const hg = ctx.createLinearGradient(0, hy, 0, hy + ph);
        hg.addColorStop(0.0, '#dce0e4');
        hg.addColorStop(0.32, '#b4b9be');
        hg.addColorStop(0.75, '#7e848a');
        hg.addColorStop(1.0, '#464a4f');
        ctx.fillStyle = hg;
        ctx.fillRect(px0, hy, pw, ph);
        // Subtle brushed handle end caps
        ctx.fillStyle = '#2d3034';
        ctx.fillRect(px0, hy, 6, ph);
        ctx.fillRect(px0 + pw - 6, hy, 6, ph);
      }

      // Worn metallic edge chips & fine tool scratches along corners and drawer lips
      for (let i = 0; i < 160; i++) {
        const edgePick = rand();
        const sx = edgePick < 0.35 ? (4 + rand() * 24) : edgePick < 0.70 ? (W - 28 + rand() * 24) : (24 + rand() * (W - 48));
        const sy = rand() * H;
        ctx.strokeStyle = rand() < 0.55 ? 'rgba(132, 136, 142, 0.55)' : 'rgba(42, 24, 18, 0.45)';
        ctx.lineWidth = 1 + rand() * 1.6;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(sx + (rand() - 0.5) * 26, sy + (rand() - 0.5) * 14);
        ctx.stroke();
      }

      // Dusty Sierra clay & oil grime darkening along the base
      const grime = ctx.createLinearGradient(0, H * 0.76, 0, H);
      grime.addColorStop(0.0, 'rgba(38, 24, 16, 0.0)');
      grime.addColorStop(0.6, 'rgba(48, 32, 20, 0.38)');
      grime.addColorStop(1.0, 'rgba(26, 18, 12, 0.76)');
      ctx.fillStyle = grime;
      ctx.fillRect(0, H * 0.76, W, H * 0.24);
    }, { srgb: true });

    const rgh = makeCanvasTex(W, H, (ctx) => {
      // Base weathered matte crimson paint roughness (~0.70 -> 178)
      ctx.fillStyle = 'rgb(176,176,176)';
      ctx.fillRect(0, 0, W, H);
      for (let i = 0; i < 240; i++) {
        const v = Math.round(148 + rand() * 64);
        ctx.fillStyle = `rgba(${v},${v},${v},0.22)`;
        ctx.fillRect(rand() * W, rand() * H, 12 + rand() * 44, 6 + rand() * 26);
      }
      // Shiny brushed chrome drawer pulls (~0.24 -> 62) & matte dark recessed seams (~0.92 -> 235)
      for (let d = 0; d < drawerTopsV.length; d++) {
        const y0 = Math.round((1.0 - drawerTopsV[d]) * H);
        const y1 = Math.round((1.0 - drawerBotsV[d]) * H);
        const hy = y0 + Math.round((y1 - y0) * 0.24);
        ctx.fillStyle = 'rgb(236,236,236)';
        ctx.fillRect(16, y0 - 3, W - 32, 6);
        ctx.fillRect(16, y1 - 2, W - 32, 5);
        ctx.fillStyle = 'rgb(64,64,64)';
        ctx.fillRect(56, hy, W - 112, 11);
      }
      // Dusty matte bottom skirt (~0.92)
      const bg = ctx.createLinearGradient(0, H * 0.78, 0, H);
      bg.addColorStop(0.0, 'rgba(235,235,235,0.0)');
      bg.addColorStop(1.0, 'rgba(235,235,235,0.85)');
      ctx.fillStyle = bg;
      ctx.fillRect(0, H * 0.78, W, H * 0.22);
    }, { srgb: false });

    const pixels = opts.landscape?.propNormals?.toolbox ?? bakeToolboxNormals();
    const nrm = normalTexture(W, H, pixels, false, false);
    return { alb, rgh, nrm };
  })();

  // Wave F6b: Procedural 512x512 Weathered Ribbed 55-Gallon Steel Oil Drum PBR Set (Wear/Ribs + Roughness + Normal!)
  await opts.yieldToMenu?.();
  const DRUM_PBR = (() => {
    const W = 512, H = 512;
    const rand = mulberry32(0xD2005501);


    const alb = makeCanvasTex(W, H, (ctx) => {
      // Neutral light-grey paint carrier (tinted cleanly by linear industrial rust-red / slate-blue in TSL!)
      ctx.fillStyle = '#d6d3ce';
      ctx.fillRect(0, 0, W, H);
      // Sun-faded industrial paint mottling & subtle horizontal sheet roll grain
      for (let i = 0; i < 420; i++) {
        const v = Math.round(178 + rand() * 58);
        ctx.fillStyle = `rgba(${v},${v - 4},${v - 8},0.16)`;
        ctx.fillRect(rand() * W, rand() * H, 18 + rand() * 72, 6 + rand() * 24);
      }
      // Subtle weathered center stencil band (faded off-white industrial stripe)
      ctx.fillStyle = 'rgba(232, 226, 212, 0.16)';
      ctx.fillRect(0, Math.round(H * 0.46), W, Math.round(H * 0.08));

      // Twin rolling-hoop ribs (sunlit upper highlight, dark shadowed lower bevel, chipped paint along crest!)
      for (const hv of hoopVs) {
        const cy = Math.round((1.0 - hv) * H);
        ctx.fillStyle = 'rgba(255, 250, 240, 0.32)';
        ctx.fillRect(0, cy - 12, W, 8);
        ctx.fillStyle = 'rgba(22, 16, 12, 0.52)';
        ctx.fillRect(0, cy + 4, W, 11);
        // Chipped rust & exposed dark steel flecks right along the rolling hoop ridge
        for (let k = 0; k < 90; k++) {
          const cx = rand() * W;
          ctx.fillStyle = rand() < 0.65 ? 'rgba(92, 42, 20, 0.72)' : 'rgba(62, 66, 70, 0.68)';
          ctx.fillRect(cx, cy - 6 + (rand() - 0.5) * 10, 4 + rand() * 14, 2 + rand() * 4);
        }
      }
      // Top & bottom crimped chime rims
      ctx.fillStyle = 'rgba(42, 28, 20, 0.56)';
      ctx.fillRect(0, 0, W, 18);
      ctx.fillRect(0, H - 22, W, 22);

      // Vertical rust streaks & oil weeping drips from top chime and rolling hoops
      for (let s = 0; s < 58; s++) {
        const sx = rand() * W;
        const startY = rand() < 0.55 ? 8 : Math.round((1.0 - hoopVs[s % 2]) * H) + 4;
        const len = 45 + rand() * 240;
        const sw = 2 + rand() * 7;
        const sg = ctx.createLinearGradient(0, startY, 0, startY + len);
        const isRust = rand() < 0.68;
        sg.addColorStop(0.0, isRust ? 'rgba(108, 44, 18, 0.72)' : 'rgba(22, 18, 15, 0.68)');
        sg.addColorStop(0.55, isRust ? 'rgba(96, 40, 18, 0.36)' : 'rgba(26, 22, 18, 0.32)');
        sg.addColorStop(1.0, 'rgba(60, 32, 18, 0.0)');
        ctx.fillStyle = sg;
        ctx.fillRect(sx, startY, sw, len);
      }

      // Heavy bottom grime & dusty clay splash darkening near the tarmac base
      const bg = ctx.createLinearGradient(0, H * 0.74, 0, H);
      bg.addColorStop(0.0, 'rgba(34, 24, 18, 0.0)');
      bg.addColorStop(0.65, 'rgba(44, 30, 20, 0.44)');
      bg.addColorStop(1.0, 'rgba(22, 16, 12, 0.82)');
      ctx.fillStyle = bg;
      ctx.fillRect(0, H * 0.74, W, H * 0.26);
    }, { srgb: true, wrapS: T.RepeatWrapping, wrapT: T.ClampToEdgeWrapping });

    const rgh = makeCanvasTex(W, H, (ctx) => {
      // Sun-faded matte-satin drum paint (~0.72 -> 184)
      ctx.fillStyle = 'rgb(184,184,184)';
      ctx.fillRect(0, 0, W, H);
      for (let i = 0; i < 240; i++) {
        const v = Math.round(145 + rand() * 82);
        ctx.fillStyle = `rgba(${v},${v},${v},0.28)`;
        ctx.fillRect(rand() * W, rand() * H, 10 + rand() * 38, 14 + rand() * 68);
      }
      // Slightly burnished metallic hoop crests (~0.42 -> 108)
      for (const hv of hoopVs) {
        const cy = Math.round((1.0 - hv) * H);
        ctx.fillStyle = 'rgba(108,108,108,0.65)';
        ctx.fillRect(0, cy - 5, W, 10);
      }
      // Matte dusty grime at bottom (~0.94 -> 240)
      const bg = ctx.createLinearGradient(0, H * 0.74, 0, H);
      bg.addColorStop(0.0, 'rgba(240,240,240,0.0)');
      bg.addColorStop(1.0, 'rgba(240,240,240,0.88)');
      ctx.fillStyle = bg;
      ctx.fillRect(0, H * 0.74, W, H * 0.26);
    }, { srgb: false, wrapS: T.RepeatWrapping, wrapT: T.ClampToEdgeWrapping });

    const pixels = opts.landscape?.propNormals?.drum ?? bakeDrumNormals();
    const nrm = normalTexture(W, H, pixels, true, false);
    return { alb, rgh, nrm };
  })();

  // Wave F6b: Detailed 256x256 Fibrous Golden-Straw Hay Bale Canvas PBR Set (Cross-Hatched Stalks + Twine + Normal!)
  await opts.yieldToMenu?.();
  const HAY_BALE_PBR = (() => {
    const W = 256, H = 256;
    const rand = mulberry32(0x4A7BA1E5);
    const hBuf = new Float32Array(W * H);
    hBuf.fill(0.28);

    const alb = makeCanvasTex(W, H, (ctx) => {
      // Deep shadowed fibrous straw bed base
      ctx.fillStyle = '#533c18';
      ctx.fillRect(0, 0, W, H);
      // Warm straw under-mottle
      for (let i = 0; i < 160; i++) {
        ctx.fillStyle = rand() < 0.5 ? 'rgba(138, 104, 44, 0.35)' : 'rgba(62, 42, 16, 0.42)';
        ctx.fillRect(rand() * W, rand() * H, 16 + rand() * 40, 4 + rand() * 14);
      }
      // 2,600 layered cross-hatched golden straw stalks & dark shadowed inter-stalk gaps!
      const strawCols = ['#d4b76a', '#c2a050', '#aa863b', '#8d6a29', '#e1c87d', '#70511e', '#432d10'];
      const drawStalk = (x0, y0, len, ang, w, col, hBump) => {
        const dx = Math.cos(ang) * len, dy = Math.sin(ang) * len;
        ctx.strokeStyle = col;
        ctx.lineWidth = w;
        ctx.lineCap = 'round';
        // Draw wrapped across horizontal/vertical tile seams for 100% seamless tiling
        for (const ox of [-W, 0, W]) {
          for (const oy of [-H, 0, H]) {
            const ax = x0 + ox, ay = y0 + oy;
            if (ax + len < -4 || ax - len > W + 4 || ay + len < -4 || ay - len > H + 4) continue;
            ctx.beginPath();
            ctx.moveTo(ax, ay);
            ctx.lineTo(ax + dx, ay + dy);
            ctx.stroke();
          }
        }
        // Stamp stalk ridge into heightfield for fibrous normal map!
        const steps = Math.max(4, Math.ceil(len * 0.75));
        for (let s = 0; s <= steps; s++) {
          const f = s / steps;
          const px = ((Math.round(x0 + dx * f) % W) + W) % W;
          const py = ((Math.round(y0 + dy * f) % H) + H) % H;
          const idx = py * W + px;
          hBuf[idx] = Math.max(0.02, Math.min(1.0, hBuf[idx] * 0.45 + hBump * 0.55));
        }
      };
      for (let i = 0; i < 2600; i++) {
        const x = rand() * W, y = rand() * H;
        const isGap = rand() < 0.16;
        const isCross = rand() < 0.24;
        const ang = isCross ? (rand() - 0.5) * 1.45 : (rand() - 0.5) * 0.34;
        const len = isCross ? (10 + rand() * 20) : (16 + rand() * 38);
        const wid = isGap ? (1.4 + rand() * 1.6) : (1.0 + rand() * 1.8);
        const col = isGap ? '#38240c' : strawCols[Math.floor(rand() * (strawCols.length - 1))];
        const hBump = isGap ? 0.08 : (0.58 + rand() * 0.40);
        drawStalk(x, y, len, ang, wid, col, hBump);
      }
      // Subtle horizontal bale-flake compression bands
      for (let b = 0; b < 5; b++) {
        const bx = Math.round((b + 0.5) * (W / 5));
        ctx.fillStyle = 'rgba(42, 26, 10, 0.18)';
        ctx.fillRect(bx - 2, 0, 4, H);
      }
    }, { srgb: true, wrapS: T.RepeatWrapping, wrapT: T.RepeatWrapping });

    const nrm = normalTexture(W, H, normalPixels(W, H, hBuf, 3.2, true, true), true, true);
    return { alb, nrm };
  })();

  // Shared Wave F6b Weathered Matte-Crimson Mechanic's Tool Chest Material (TSL, works on InstancedMesh & Workbench!)
  const createWeatheredToolboxMat = (name, { isStandingChest = true } = {}) => {
    const m = newMat({ roughness: 0.70, metalness: 0.22, envMapIntensity: 0.42 });
    m.name = name;
    const rawP = varying(attribute('position', 'vec3'), 'vTbRawP');
    const rawN = varying(attribute('normal', 'vec3'), 'vTbRawN');
    const wp = positionWorld;
    const wxz = vec2(wp.x, wp.z);
    const tUv = uv();

    // Front drawer face: -Z on Infield_Tool_Chest (rotated +PI to face paddock/track!), or standard uv() on workbench
    const isFront = isStandingChest ? smoothstep(-0.72, -0.35, rawN.z).oneMinus() : float(1.0);
    const isTop = smoothstep(0.55, 0.85, rawN.y);
    const isCaster = isStandingChest ? smoothstep(0.108, 0.124, rawP.y).oneMinus() : float(0.0);
    const isPushHandle = isStandingChest ? smoothstep(0.455, 0.475, rawP.x).mul(smoothstep(0.76, 0.82, rawP.y)) : float(0.0);

    // Sample 512x512 weathered crimson drawer front texture (albedo + roughness)
    const frontAlb = TOOLBOX_PBR.alb ? texture(TOOLBOX_PBR.alb, tUv).rgb : vec3(0.205, 0.015, 0.010);
    const frontRgh = TOOLBOX_PBR.rgh ? texture(TOOLBOX_PBR.rgh, tUv).r : float(0.70);

    // Side & back weathered matte crimson steel (#7d1f18 linear = 0.205, 0.015, 0.010) with worn edges & grime
    const patN = fbm2(vec2(rawP.x.add(rawP.z), rawP.y).mul(9.5));
    const microScratch = noise2(vec2(rawP.x.add(rawP.z).mul(26.0), rawP.y.mul(14.0)));
    const yNorm = isStandingChest ? clamp(rawP.y.sub(0.10).div(0.94), 0.0, 1.0) : clamp(tUv.y, 0.0, 1.0);
    const edgeWear = smoothstep(0.78, 0.94, abs(rawP.x).div(0.48)).add(smoothstep(0.78, 0.96, abs(rawP.z).div(0.26))).mul(smoothstep(0.55, 0.85, microScratch));
    const baseGrime = smoothstep(0.0, 0.26, yNorm).oneMinus();
    let panelCol = vec3(0.205, 0.015, 0.010).mul(mix(float(0.76), float(1.16), patN));
    panelCol = mix(panelCol, vec3(0.22, 0.23, 0.25), clamp(edgeWear.mul(0.55), 0.0, 0.65)); // worn steel edge chips
    panelCol = mix(panelCol, vec3(0.045, 0.032, 0.022), baseGrime.mul(0.68)); // bottom oil/dirt grime

    let col = mix(panelCol, frontAlb, isFront);
    let rough = mix(mix(float(0.68), float(0.88), baseGrime).sub(clamp(edgeWear, 0.0, 1.0).mul(0.28)), frontRgh, isFront);
    // Chrome drawer pull strips (low roughness in rgh map -> bright brushed steel metalness!)
    const isChromePull = isFront.mul(smoothstep(0.28, 0.42, frontRgh).oneMinus());
    let metal = mix(float(0.18), float(0.78), clamp(max(isChromePull, edgeWear.mul(0.6)), 0.0, 1.0));

    // Dusty weathered top lid wear
    const topDust = isTop.mul(smoothstep(0.24, 0.74, patN).mul(0.58).add(0.22));
    col = mix(col, vec3(0.23, 0.17, 0.115), topDust.mul(0.62));
    rough = mix(rough, float(0.86), topDust);
    metal = mix(metal, float(0.06), topDust);

    // Dark greasy casters & weathered steel push handle
    col = mix(col, vec3(0.024, 0.025, 0.028), isCaster);
    rough = mix(rough, float(0.82), isCaster);
    metal = mix(metal, float(0.32), isCaster);
    col = mix(col, vec3(0.24, 0.25, 0.27), isPushHandle);
    rough = mix(rough, float(0.36), isPushHandle);
    metal = mix(metal, float(0.82), isPushHandle);

    const wet = applyWet(col, rough, 0.45);
    const snow = clamp(uSnowCover, 0.0, 1.0).mul(smoothstep(0.58, 0.88, normalize(normalWorld).y));
    m.colorNode = mix(wet.col, SNOW_COL, snow).mul(cloudShade(wxz));
    m.roughnessNode = mix(clamp(wet.rough, 0.22, 0.96), float(0.70), snow);
    m.metalnessNode = mix(metal, float(0.0), snow);
    if (TOOLBOX_PBR.nrm) {
      m.normalMap = TOOLBOX_PBR.nrm;
      m.normalScale = new T.Vector2(0.85, 0.85);
    }
    return m;
  };

  // Shared Wave F6b Weathered Ribbed 55-Gallon Steel Oil Drum Material (true linear colors + twin ribs + rust streaks!)
  const createWeatheredDrumMat = (baseLinearRgb, name) => {
    const dm = newMat({ roughness: 0.74, metalness: 0.26, envMapIntensity: 0.48 });
    dm.name = name;
    const rawP = varying(attribute('position', 'vec3'), 'vDrRawP');
    const rawN = varying(attribute('normal', 'vec3'), 'vDrRawN');
    const wp = positionWorld;
    const wxz = vec2(wp.x, wp.z);

    // Seamless 2-projection cylindrical UVs (zero atan seam; works on Hero GLB, Sculta & fallback drums!)
    const yNorm = clamp(rawP.y.div(0.892), 0.01, 0.99);
    const sideWeightX = smoothstep(0.30, 0.70, abs(rawN.x));
    const uvSideA = vec2(rawP.x.mul(1.65), yNorm);
    const uvSideB = vec2(rawP.z.mul(1.65).add(0.37), yNorm);
    const isTopLid = smoothstep(0.62, 0.88, rawN.y);
    const uvLid = vec2(rawP.x.mul(1.6).add(0.5), rawP.z.mul(1.6).add(0.5));

    const drumWearA = DRUM_PBR.alb ? texture(DRUM_PBR.alb, uvSideA).rgb : vec3(0.84, 0.82, 0.80);
    const drumWearB = DRUM_PBR.alb ? texture(DRUM_PBR.alb, uvSideB).rgb : vec3(0.84, 0.82, 0.80);
    const drumWear = mix(drumWearA, drumWearB, sideWeightX);
    const drumRghA = DRUM_PBR.rgh ? texture(DRUM_PBR.rgh, uvSideA).r : float(0.74);
    const drumRghB = DRUM_PBR.rgh ? texture(DRUM_PBR.rgh, uvSideB).r : float(0.74);
    const drumRgh = mix(drumRghA, drumRghB, sideWeightX);

    // Horizontal rolling-hoop rib metallic chip & oxide highlighting (at 1/3 and 2/3 drum height)
    const hoopDist = min(abs(yNorm.sub(0.345)), abs(yNorm.sub(0.655)));
    const onHoop = smoothstep(0.012, 0.042, hoopDist).oneMinus();
    const onRim = max(smoothstep(0.015, 0.055, yNorm).oneMinus(), smoothstep(0.935, 0.985, yNorm));
    const chipNoise = fbm2(vec2(rawP.x.add(rawP.z).mul(9.0), yNorm.mul(12.0)));
    const edgeChip = clamp(max(onHoop, onRim).mul(smoothstep(0.42, 0.78, chipNoise)), 0.0, 1.0);

    // Top-down oil & rust leakage decals
    const leakU = rawP.x.mul(1.65).add(rawP.z.mul(1.65));
    const leakV = clamp(rawP.y.sub(0.04).div(0.84), 0.02, 0.98);
    const leakDec = texture(DECAL.leak, vec2(leakU, leakV));
    const leakW = leakDec.a.mul(0.68).mul(isTopLid.oneMinus());

    const ormD = texture(HS.gunmetal.orm, mix(uvSideA, uvSideB, sideWeightX).mul(1.8));
    // Multiply true linear industrial paint by weathered drum carrier (rust streaks + hoop shadows + grime)
    let col = baseLinearRgb.mul(drumWear.mul(1.22)).mul(ormD.r.mul(0.30).add(0.70));
    // Oxidized dark rust & chipped steel along rolling hoops and rims
    const chipCol = mix(vec3(0.095, 0.032, 0.012), vec3(0.18, 0.19, 0.21), smoothstep(0.55, 0.85, chipNoise));
    col = mix(col, chipCol, edgeChip.mul(0.62));
    // Oil/rust drips from top chime
    col = mix(col, leakDec.rgb.mul(0.68), leakW);
    // Dark grime/grease pooling on top lid & lower base
    const lidPatina = fbm2(uvLid.mul(4.5));
    col = mix(col, baseLinearRgb.mul(0.52).add(vec3(0.045, 0.035, 0.025).mul(lidPatina)), isTopLid.mul(0.72));
    const botGrime = smoothstep(0.0, 0.26, yNorm).oneMinus();
    col = mix(col, vec3(0.038, 0.028, 0.020), botGrime.mul(0.64));

    let rough = mix(drumRgh.mul(0.65).add(ormD.g.mul(0.35)), float(0.88), clamp(max(leakW, botGrime), 0.0, 1.0));
    rough = mix(rough, float(0.42), edgeChip.mul(0.55));
    let metal = mix(float(0.24), float(0.64), edgeChip.mul(0.70));
    metal = mix(metal, float(0.05), clamp(max(leakW, botGrime), 0.0, 1.0));

    // Analytical rolling-hoop & sheet-metal normal bump (works cleanly even without cylindrical mesh UVs!)
    const nW = normalize(normalWorld);
    const hoopSlope = sin(clamp(yNorm.sub(0.345).div(0.028), -1.0, 1.0).mul(3.14159))
      .mul(smoothstep(0.028, 0.040, abs(yNorm.sub(0.345))).oneMinus())
      .add(sin(clamp(yNorm.sub(0.655).div(0.028), -1.0, 1.0).mul(3.14159))
        .mul(smoothstep(0.028, 0.040, abs(yNorm.sub(0.655))).oneMinus()));
    const dentBump = noise2(vec2(rawP.x.add(rawP.z).mul(7.0), yNorm.mul(9.0))).sub(0.5).mul(0.22);
    const nDrum = normalize(nW.add(vec3(dentBump, hoopSlope.mul(0.48), dentBump.negate())));

    const wet = applyWet(col, rough, 0.45);
    const snow = clamp(uSnowCover, 0.0, 1.0).mul(smoothstep(0.58, 0.88, nW.y));
    dm.colorNode = mix(wet.col, SNOW_COL, snow).mul(cloudShade(wxz));
    dm.roughnessNode = mix(clamp(wet.rough, 0.26, 0.96), float(0.70), snow);
    dm.metalnessNode = mix(metal, float(0.0), snow);
    dm.normalNode = transformNormalToView(nDrum);
    return dm;
  };
  let mountedHeroDrums = false;
  const drawCheckerFlag = (ctx, x, y, w, h, tilt) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(tilt);
    ctx.fillStyle = '#5c4632';
    ctx.fillRect(-4, -6, 7, h + 70);
    const n = 6, m = 4;
    for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) {
      ctx.fillStyle = (i + j) % 2 ? '#111' : '#f2f0ea';
      const wave = Math.sin(i * 0.9) * 4;
      ctx.fillRect(3 + i * (w / n), j * (h / m) + wave, w / n + 0.5, h / m + 0.5);
    }
    ctx.restore();
  };
  await opts.yieldToMenu?.();
  const signTex = makeCanvasTex(1024, 256, (ctx, w, h) => {
    // Weathered enameled steel fairgrounds signboard with vertical panel seams, corner bolts & subtle clay patina
    const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
    bgGrad.addColorStop(0.0, '#18261d');
    bgGrad.addColorStop(0.55, '#121d16');
    bgGrad.addColorStop(1.0, '#0d1510');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);
    // Subtle vertical riveted steel sheet seams
    ctx.strokeStyle = 'rgba(0,0,0,0.34)';
    ctx.lineWidth = 3;
    for (const sx of [w * 0.25, w * 0.5, w * 0.75]) {
      ctx.beginPath(); ctx.moveTo(sx, 12); ctx.lineTo(sx, h - 12); ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.06)';
      ctx.beginPath(); ctx.moveTo(sx + 2, 12); ctx.lineTo(sx + 2, h - 12); ctx.stroke();
      ctx.strokeStyle = 'rgba(0,0,0,0.34)';
    }
    ctx.strokeStyle = '#c8af7e';
    ctx.lineWidth = 8;
    ctx.strokeRect(10, 10, w - 20, h - 20);
    ctx.strokeStyle = '#d99a32';
    ctx.lineWidth = 2;
    ctx.strokeRect(20, 20, w - 40, h - 40);
    drawCheckerFlag(ctx, 38, 52, 118, 82, -0.18);
    drawCheckerFlag(ctx, w - 160, 32, 118, 82, 0.18);
    const text = 'PLACERVILLE';
    ctx.font = 'italic 900 88px "DejaVu Sans", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(0,0,0,0.72)';
    ctx.fillText(text, w / 2 + 4, h * 0.44 + 4, w - 360);
    ctx.fillStyle = '#f2ece0';
    ctx.fillText(text, w / 2, h * 0.44, w - 360);
    ctx.font = '800 28px Arial, sans-serif';
    ctx.fillStyle = '#e0a238';
    ctx.fillText('DIRT DERBY    •    ¼ MILE    •    EL DORADO COUNTY', w / 2, h * 0.775, w - 164);
    // Steel corner rivet bolts + subtle lower clay dust wash
    for (const rx of [28, w * 0.25, w * 0.5, w * 0.75, w - 28]) {
      for (const ry of [28, h - 28]) {
        ctx.fillStyle = '#7c8287';
        ctx.beginPath(); ctx.arc(rx, ry, 4.5, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#141719'; ctx.lineWidth = 1.5; ctx.stroke();
      }
    }
    const dust = ctx.createLinearGradient(0, h * 0.72, 0, h);
    dust.addColorStop(0.0, 'rgba(96,54,28,0.0)');
    dust.addColorStop(1.0, 'rgba(96,54,28,0.28)');
    ctx.fillStyle = dust;
    ctx.fillRect(0, h * 0.72, w, h * 0.28);
  });
  const SPONSORS = [
    ['GOLD COUNTRY', 'TIRE & WHEEL', '#d8a824', '#161614'],
    ['HANGTOWN', 'TOWING 24/7', '#b8211a', '#f2ece0'],
    ['EL DORADO', 'FEED & SUPPLY', '#254e29', '#eee4ca'],
    ['SIERRA FOOTHILL', 'COUNTY FAIR', '#1b386b', '#e8c65e'],
  ];
  const billboardTex = makeCanvasTex(1024, 512, (ctx, w, h) => {
    SPONSORS.forEach(([a, b, bg, fg], i) => {
      const x = (i % 2) * (w / 2), y = Math.floor(i / 2) * (h / 2);
      const qw = w / 2, qh = h / 2;
      ctx.fillStyle = bg; ctx.fillRect(x, y, qw, qh);
      // Subtle sun-fade top-to-bottom + riveted metal border
      const wg = ctx.createLinearGradient(x, y, x, y + qh);
      wg.addColorStop(0.0, 'rgba(255,250,235,0.08)');
      wg.addColorStop(0.75, 'rgba(0,0,0,0.04)');
      wg.addColorStop(1.0, 'rgba(66,36,18,0.34)');
      ctx.fillStyle = wg; ctx.fillRect(x, y, qw, qh);
      ctx.strokeStyle = fg; ctx.lineWidth = 7; ctx.strokeRect(x + 12, y + 12, qw - 24, qh - 24);
      ctx.fillStyle = fg; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.save();
      ctx.translate(x + qw/2, y + qh/2);
      ctx.font = i % 2 ? 'italic 900 74px "DejaVu Sans", sans-serif' : '900 66px "DejaVu Serif", serif';
      ctx.fillText(a, 0, -27, qw-80);
      ctx.fillRect(-qw*.36, 11, qw*.72, 4);
      ctx.font = 'bold 35px "DejaVu Sans", sans-serif';
      ctx.fillText(b, 0, 49, qw-100);
      ctx.restore();
      // Paint loss, drip streaks and mud collect at the lower hem of each sign.
      const wear = mulberry32(4173+i);
      ctx.fillStyle = 'rgba(62,35,18,.19)';
      for (let k=0; k<440; k++) {
        const height = 1 + wear()**6 * 24;
        ctx.fillRect(x+wear()*(qw-4), y+qh*(1-wear()**3)-height*.4+5, 1+wear()*3, height);
      }
      // Corner bolt rivets on each sheet-metal sponsor sign
      for (const rx of [x + 24, x + qw - 24]) {
        for (const ry of [y + 24, y + qh - 24]) {
          ctx.fillStyle = '#7b8085';
          ctx.beginPath(); ctx.arc(rx, ry, 4, 0, Math.PI * 2); ctx.fill();
        }
      }
    });
  });
  const canvasMat = (tex, fallback) => {
    const mat = newMat({ roughness: 0.62, metalness: 0.0 });
    let col = tex ? texture(tex, uv()).rgb : vec3(...fallback);
    const wet = applyWet(col, float(0.62), 0.4);
    mat.colorNode = wet.col.mul(cloudShade(vec2(positionWorld.x, positionWorld.z)));
    mat.roughnessNode = wet.rough;
    // Faint self-light at night so the sign stays legible under the gantry work lamps.
    mat.emissiveNode = wet.col.mul(uNightGlow.mul(0.35));
    return mat;
  };
  const matSign = canvasMat(signTex, [0.1, 0.16, 0.12]);
  const matBillboard = canvasMat(billboardTex, [0.8, 0.7, 0.3]);

  const staticRoot = new T.Group();
  staticRoot.name = 'ARENA_STATIC_BATCH_ROOT';
  group.add(staticRoot);
  let hayInstRef = null;
  let hayBaleStates = [];
  const hayObjTmp = new T.Object3D();

  const addMesh = (geom, mat, parent = staticRoot) => {
    const m = new T.Mesh(geom, mat);
    m.castShadow = true;
    m.receiveShadow = true;
    parent.add(m);
    track(geom);
    return m;
  };
  const addBuilder = (b, mat, name = '') => {
    if (!b.pos.length) return null;
    const m = addMesh(b.toGeometry(T), mat);
    m.name = name;
    return m;
  };
  // Axis-aligned-in-yaw box placed in Blender XY with its base at `z0`.
  const placeBox = (b, bx, by, z0, sx, sy, sz, yaw = 0) => {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    // Box local X runs along (c, s) in Blender XY, local Y is up, local Z is depth.
    const p0 = toThree(bx - c * sx / 2, by - s * sx / 2, z0 + sy / 2);
    const p1 = toThree(bx + c * sx / 2, by + s * sx / 2, z0 + sy / 2);
    beamBetween(b, p0, p1, sz, sy);
  };

  // =============================================================================================
  // 3. Chain-link catch fence: frame (batched steel) + procedural wire ribbon
  // =============================================================================================
  const fenceTopH = WALL_TOP_ABOVE_GROUND + FENCE.heightAboveWall;
  const armDx = -FENCE.armLength * Math.SQRT1_2; // toward the track
  const armDh = FENCE.armLength * Math.SQRT1_2;
  {
    const b = new GeoBuilder();
    for (const p of layout.fencePosts) {
      const base = toThree(p.x, p.y, p.z - 0.3);
      const top = toThree(p.x, p.y, p.z + fenceTopH);
      const arm = toThree(p.x + p.nx * armDx, p.y + p.ny * armDx, p.z + fenceTopH + armDh);
      tubeBetween(b, base, top, FENCE.postRadius, 8);
      tubeBetween(b, top, arm, FENCE.postRadius * 0.8, 6);
    }
    // Horizontal tension rails + Galvanized Top W-Beam Barrier Guardrail (clean 3.8 m segment topology, no thin-pipe shadow aliasing!)
    const railRing = sampleOvalRing(FENCE.offset, 3.8);
    const rails = [
      { d: -0.22, h: WALL_TOP_ABOVE_GROUND + 0.14, r: 0.042 }, // W5 P4.5: Slimmer galvanized guardrail beam over Jersey wall
      { d: 0.0, h: WALL_TOP_ABOVE_GROUND + 0.12, r: 0.020 },
      { d: 0.0, h: WALL_TOP_ABOVE_GROUND + FENCE.heightAboveWall * 0.5, r: 0.016 },
      { d: 0.0, h: fenceTopH, r: 0.022 },
      { d: armDx, h: fenceTopH + armDh, r: 0.018 },
    ];
    for (const rail of rails) {
      for (let i = 0; i < railRing.length; i++) {
        const a = railRing[i], c = railRing[(i + 1) % railRing.length];
        const za = groundZBlender(a.x, a.y), zc = groundZBlender(c.x, c.y);
        tubeBetween(
          b,
          toThree(a.x + a.nx * rail.d, a.y + a.ny * rail.d, za + rail.h),
          toThree(c.x + c.nx * rail.d, c.y + c.ny * rail.d, zc + rail.h),
          rail.r,
          5,
        );
      }
    }
    const fenceFrameMesh = addBuilder(b, matSteel, 'ARENA_FENCE_FRAME');
    if (fenceFrameMesh) {
      fenceFrameMesh.castShadow = false;
      fenceFrameMesh.userData.noCastShadow = true;
    }
  }

  const DIAMOND_FREQ = (() => {
    const L = ovalRingLength(FENCE.meshOffset);
    return Math.round(L / FENCE.diamondPitch) / L; // integer diamonds around the loop: no closure seam
  })();
  const fenceMesh = (() => {
    const b = new GeoBuilder({ aTanU: 3, aTanV: 3 });
    const ring = sampleOvalRing(FENCE.meshOffset, 1.0).map(p => ({ ...p, z: groundZBlender(p.x, p.y) }));
    const d = FENCE.offset - FENCE.meshOffset; // arm hinge sits on the post line
    sweepProfileAroundRing(b, ring, [
      [0.0, FENCE.meshBottomAboveGround],
      [0.0, fenceTopH],
      [d + armDx, fenceTopH + armDh],
    ], { zAt: r => r.z });
    const geom = track(b.toGeometry(T));

    // P4 Metallic Grazing-Glint Chain-Link Catch Fence (`target_01` upper right!):
    // Crisp galvanized steel diamond wire catching warm golden sunlight at grazing view angles while staying see-through!
    const mat = newMat({ roughness: 0.28, metalness: 0.86, side: T.DoubleSide, alphaTest: 0.0 });
    mat.alphaToCoverage = false;
    mat.transparent = true;
    mat.depthWrite = false;
    const vUv = uv();
    const s = vUv.x, y = vUv.y;
    const c1 = s.add(y).mul(DIAMOND_FREQ);
    const c2 = s.sub(y).mul(DIAMOND_FREQ);
    const d1 = float(0.5).sub(abs(fract(c1).sub(0.5)));
    const d2 = float(0.5).sub(abs(fract(c2).sub(0.5)));
    const fw = max(max(fwidth(c1), fwidth(c2)), float(1e-4));
    const halfW = max(float(0.048), fw.mul(0.48));
    const wireA = smoothstep(halfW.sub(fw.mul(0.5)), halfW.add(fw.mul(0.5)), d1).oneMinus();
    const wireB = smoothstep(halfW.sub(fw.mul(0.5)), halfW.add(fw.mul(0.5)), d2).oneMinus();
    const wire = max(wireA, wireB);
    const farT = smoothstep(0.24, 0.58, fw);
    mat.opacityNode = mix(wire.mul(0.86), float(0.085), farT);

    const wp = positionWorld;
    const mottle = noise2(vec2(s.mul(0.8), y.mul(2.0)));
    let col = vec3(0.84, 0.85, 0.86).mul(float(0.90).add(mottle.mul(0.18)));
    const low = smoothstep(0.0, 0.55, y).oneMinus();
    col = mix(col, vec3(0.40, 0.28, 0.19), low.mul(float(0.45).add(mottle.mul(0.32))));
    let rough = mix(float(0.28), float(0.68), low.mul(0.8));
    const wet = applyWet(col, rough, 0.2);
    // Warm golden grazing-angle wire glint (`target_01` metallic catch-fence shimmer!) + Specular AA roughness floor at distance
    const fView = normalize(cameraPosition.sub(wp));
    const grazingRim = pow(max(float(1e-4), clamp(float(1.0).sub(abs(dot(normalize(normalWorld), fView))), 0.0, 1.0)), 2.2);
    const sunAlign = pow(max(float(1e-4), clamp(dot(fView.negate(), normalize(uSunDir)).mul(0.5).add(0.5), 0.0, 1.0)), 2.0);
    const fenceSpecAa = clamp(fw.mul(1.15), 0.0, 0.42);
    mat.colorNode = wet.col.mul(cloudShade(vec2(wp.x, wp.z)));
    mat.emissiveNode = vec3(1.0, 0.82, 0.54).mul(grazingRim.mul(0.34).mul(sunAlign)).mul(wire).mul(float(1.0).sub(farT.mul(0.65))).mul(uDaylight);
    mat.roughnessNode = clamp(wet.rough.add(fenceSpecAa), 0.24, 0.96);
    mat.metalnessNode = mix(float(0.86), float(0.38), low.mul(0.6));

    const mesh = new T.Mesh(geom, mat);
    mesh.name = 'ARENA_CHAINLINK_MESH';
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    return mesh;
  })();
  group.add(fenceMesh);

  // =============================================================================================
  await opts.yieldToMenu?.();
  // 4. Start/finish gantry: clean dark structural steel box-truss + hooded racing countdown pods
  // =============================================================================================
  const floorLights=[];
  const gantry = (() => {
    const out = toBlenderAt(GANTRY.bx, GANTRY.by);
    const inner = { x: GANTRY.bx + out.nx * GANTRY.innerLegOffset, y: GANTRY.by + out.ny * GANTRY.innerLegOffset };
    const outer = { x: GANTRY.bx + out.nx * GANTRY.outerLegOffset, y: GANTRY.by + out.ny * GANTRY.outerLegOffset };
    const zIn = groundZBlender(inner.x, inner.y);
    const zOut = groundZBlender(outer.x, outer.y);
    let zMax = Math.max(zIn, zOut);
    for (let k = 0; k <= 10; k++) {
      const t = k / 10;
      zMax = Math.max(zMax, groundZBlender(inner.x + (outer.x - inner.x) * t, inner.y + (outer.y - inner.y) * t));
    }
    const beamZ = zMax + GANTRY.clearance;
    const tx = -out.ny, ty = out.nx; // along the straight (approach axis)
    const darkSteel = new GeoBuilder();
    const concreteBase = new GeoBuilder();
    const podHood = new GeoBuilder();

    // Clean vertical steel lattice towers on cast-concrete anchor pedestals (replaces stretched wooden A-frames!)
    const colHalf = 0.78;
    for (const [leg, z] of [[inner, zIn], [outer, zOut]]) {
      // Anchored precast concrete plinth block embedded below ground
      placeBox(concreteBase, leg.x, leg.y, z - 0.50, 2.25, 0.85, 0.74, Math.atan2(ty, tx));
      // Steel anchor baseplates on top of concrete plinth
      for (const sgn of [-1, 1]) {
        const cx = leg.x + tx * sgn * colHalf, cy = leg.y + ty * sgn * colHalf;
        placeBox(darkSteel, cx, cy, z + 0.34, 0.42, 0.08, 0.42, Math.atan2(ty, tx));
        // Clean vertical box-section steel tower column rising to the top truss chord
        beamBetween(darkSteel, toThree(cx, cy, z + 0.36), toThree(cx, cy, beamZ + 0.96), 0.18, 0.18);
      }
      // Horizontal cross-ties + crisp structural X-bracing bays up each steel tower
      const bays = 3;
      const zStart = z + 0.48;
      const zEnd = beamZ - 0.04;
      for (let bi = 0; bi < bays; bi++) {
        const za = zStart + ((zEnd - zStart) * bi) / bays;
        const zb = zStart + ((zEnd - zStart) * (bi + 1)) / bays;
        const pLA = toThree(leg.x - tx * colHalf, leg.y - ty * colHalf, za);
        const pRA = toThree(leg.x + tx * colHalf, leg.y + ty * colHalf, za);
        const pLB = toThree(leg.x - tx * colHalf, leg.y - ty * colHalf, zb);
        const pRB = toThree(leg.x + tx * colHalf, leg.y + ty * colHalf, zb);
        beamBetween(darkSteel, pLB, pRB, 0.11, 0.11);
        beamBetween(darkSteel, pLA, pRB, 0.075, 0.075);
        beamBetween(darkSteel, pRA, pLB, 0.075, 0.075);
      }
    }

    // True 3D structural steel box-truss overhead span (front & rear top/bottom chords + vertical posts + Warren diagonals!)
    const trussHalfD = 0.36;
    const trussH = 0.92;
    const spanLen = Math.hypot(outer.x - inner.x, outer.y - inner.y);
    const nDiag = Math.max(8, Math.round(spanLen / 1.8));
    for (const faceSgn of [-1, 1]) {
      const ox = tx * faceSgn * trussHalfD, oy = ty * faceSgn * trussHalfD;
      const s0 = toThree(inner.x + ox, inner.y + oy, beamZ);
      const s1 = toThree(outer.x + ox, outer.y + oy, beamZ);
      const u0 = toThree(inner.x + ox, inner.y + oy, beamZ + trussH);
      const u1 = toThree(outer.x + ox, outer.y + oy, beamZ + trussH);
      beamBetween(darkSteel, s0, s1, 0.15, 0.16);
      beamBetween(darkSteel, u0, u1, 0.14, 0.15);
      for (let k = 0; k <= nDiag; k++) {
        const t = k / nDiag;
        const bot = [s0[0] + (s1[0] - s0[0]) * t, beamZ, s0[2] + (s1[2] - s0[2]) * t];
        const top = [s0[0] + (s1[0] - s0[0]) * t, beamZ + trussH, s0[2] + (s1[2] - s0[2]) * t];
        beamBetween(darkSteel, bot, top, 0.065, 0.065);
        if (k < nDiag) {
          const t1 = (k + 1) / nDiag;
          const nextBot = [s0[0] + (s1[0] - s0[0]) * t1, beamZ, s0[2] + (s1[2] - s0[2]) * t1];
          const nextTop = [s0[0] + (s1[0] - s0[0]) * t1, beamZ + trussH, s0[2] + (s1[2] - s0[2]) * t1];
          if (k % 2 === 0) beamBetween(darkSteel, bot, nextTop, 0.06, 0.06);
          else beamBetween(darkSteel, top, nextBot, 0.06, 0.06);
        }
      }
    }
    // Cross-depth ties linking front & rear truss chords into a rigid box girder
    for (let k = 0; k <= nDiag; k += 2) {
      const t = k / nDiag;
      const bxP = inner.x + (outer.x - inner.x) * t;
      const byP = inner.y + (outer.y - inner.y) * t;
      for (const hz of [beamZ, beamZ + trussH]) {
        beamBetween(
          darkSteel,
          toThree(bxP - tx * trussHalfD, byP - ty * trussHalfD, hz),
          toThree(bxP + tx * trussHalfD, byP + ty * trussHalfD, hz),
          0.07,
          0.07,
        );
      }
    }

    // Sign board above the truss, framed in crisp dark steel channels & double-faced
    const signW = 9.6, signH = 2.3;
    const signBaseZ = beamZ + trussH + 0.14;
    const signCenter = toThree(GANTRY.bx, GANTRY.by, signBaseZ + signH / 2);
    for (const face of [1, -1]) {
      const g = new T.PlaneGeometry(signW, signH);
      const m = addMesh(g, matSign);
      m.position.set(signCenter[0] + face * 0.095, signCenter[1], signCenter[2]);
      m.rotation.y = face * Math.PI / 2;
    }
    // Clean dark steel structural backing frame & bolted vertical mounting stanchions
    placeBox(darkSteel, GANTRY.bx, GANTRY.by, signBaseZ - 0.06, signW + 0.24, signH + 0.14, 0.15, Math.PI / 2);
    for (const offAlong of [-3.6, -1.2, 1.2, 3.6]) {
      const sx = GANTRY.bx + out.nx * offAlong, sy = GANTRY.by + out.ny * offAlong;
      beamBetween(darkSteel, toThree(sx, sy, beamZ + trussH), toThree(sx, sy, signBaseZ + 0.12), 0.10, 0.10);
    }

    // 5 Sleek Matte-Black Hooded Racing Countdown Light Pods hung neatly under a dark steel conduit rail
    const lampZ = beamZ - 0.54;
    const pitch = 1.32;
    const railL = toThree(GANTRY.bx - out.nx * (pitch * 2.35), GANTRY.by - out.ny * (pitch * 2.35), lampZ + 0.34);
    const railR = toThree(GANTRY.bx + out.nx * (pitch * 2.35), GANTRY.by + out.ny * (pitch * 2.35), lampZ + 0.34);
    beamBetween(darkSteel, railL, railR, 0.08, 0.08);
    const yawOut = Math.atan2(out.ny, out.nx);
    const lens = new GeoBuilder({ aLampIdx: 1 });
    for (let i = 0; i < 5; i++) {
      const along = (i - 2) * pitch;
      const lx = GANTRY.bx + out.nx * along, ly = GANTRY.by + out.ny * along;
      // Sleek matte-black steel lamp enclosure
      placeBox(podHood, lx, ly, lampZ - 0.28, 0.46, 0.56, 0.36, yawOut);
      // Protruding 3-sided sun-visor hood on BOTH front and back faces (crisp motorsport silhouette!)
      for (const face of [1, -1]) {
        const vx = lx + tx * face * 0.26, vy = ly + ty * face * 0.26;
        // Top visor canopy
        placeBox(podHood, vx, vy, lampZ + 0.25, 0.48, 0.04, 0.20, yawOut);
        // Left & right glare side baffles
        for (const sideS of [-1, 1]) {
          placeBox(podHood, vx + out.nx * sideS * 0.22, vy + out.ny * sideS * 0.22, lampZ - 0.12, 0.04, 0.39, 0.18, yawOut);
        }
      }
      // Twin dark steel drop brackets up to bottom truss chord
      beamBetween(darkSteel, toThree(lx, ly, lampZ + 0.28), toThree(lx, ly, beamZ), 0.065, 0.065);
      const c = toThree(lx, ly, lampZ);
      for (const face of [1, -1]) {
        const nrm = [face, 0, 0];
        const segs = 16, r = 0.185;
        for (let k = 0; k < segs; k++) {
          const a0 = (k / segs) * Math.PI * 2, a1 = ((k + 1) / segs) * Math.PI * 2;
          const px = c[0] + face * 0.186;
          const v = (a) => ({ p: [px, c[1] + Math.sin(a) * r, c[2] + Math.cos(a) * r], n: nrm, uv: [0.5 + Math.cos(a) * 0.5, 0.5 + Math.sin(a) * 0.5], ex: { aLampIdx: i } });
          const ctr = { p: [px, c[1], c[2]], n: nrm, uv: [0.5, 0.5], ex: { aLampIdx: i } };
          lens.tri(ctr, v(a0), v(a1), nrm);
        }
      }
    }
    // Recessed amber guide lights on the approach faces of the plinths.
    // The terrain receives these same coordinates for the spill and wet image.
    const lensStrips=new GeoBuilder();
    for(const [leg,base] of [[inner,zIn],[outer,zOut]]){
      const x=leg.x-1.09*tx,y=leg.y-1.09*ty;
      placeBox(podHood,x,y,base+.42,.24,.22,.62);
      placeBox(podHood,x-.05,y,base+.64,.39,.04,.68);
      for(const dz of [-.13,.13])placeBox(lensStrips,x-.126,y+dz,base+.465,.018,.122,.24);
      floorLights.push(new T.Vector3(x-.143,base+.53,-y));
    }
    const floorLens=newMat({roughness:.26});
    floorLens.colorNode=vec3(.64,.39,.095);
    floorLens.emissiveNode=vec3(1,.52,.125).mul(uNightGlow.mul(7.8));
    addBuilder(lensStrips,floorLens,'GANTRY_GUIDE_LIGHTS');
    addBuilder(concreteBase, matConcrete, 'ARENA_GANTRY_FOOTINGS');
    addBuilder(darkSteel, matDarkSteel, 'ARENA_GANTRY_TRUSS');
    addBuilder(podHood, matPodHood, 'ARENA_GANTRY_LIGHT_PODS');

    const uLit = uniform(0.0);
    const uGreen = uniform(0.0);
    const lampMat = newMat({ roughness: 0.14, metalness: 0.10 });
    const idx = attribute('aLampIdx', 'float');
    const lUv = uv().sub(vec2(0.5, 0.5)).mul(2.0);
    const lRad = length(lUv);
    // Subtle dark smoked-glass lens rim + Fresnel inner ring so OFF lenses read like real glossy motorsport lamps
    const rimShade = smoothstep(0.68, 0.98, lRad).oneMinus();
    const fresnelRing = smoothstep(0.45, 0.58, lRad).mul(smoothstep(0.58, 0.72, lRad).oneMinus()).mul(0.22);
    const lit = clamp(uLit.sub(idx).sub(0.5).mul(1000.0), 0.0, 1.0);
    const off = vec3(0.045, 0.022, 0.022).mul(float(0.65).add(rimShade.mul(0.35)).add(fresnelRing));
    const red = vec3(1.0, 0.07, 0.03).mul(float(0.75).add(rimShade.mul(0.25)));
    const green = vec3(0.10, 1.0, 0.24).mul(float(0.75).add(rimShade.mul(0.25)));
    const glow = mix(mix(off.mul(0.06), red.mul(7.5), lit), green.mul(6.5), uGreen);
    lampMat.colorNode = mix(mix(off, red, lit), green, uGreen);
    lampMat.emissiveNode = glow;
    const lensMesh = new T.Mesh(track(lens.toGeometry(T)), lampMat);
    lensMesh.name = 'ARENA_COUNTDOWN_LAMPS';
    lensMesh.userData.noBatch = true;
    lensMesh.userData.noCastShadow = true;
    lensMesh.castShadow = false;
    group.add(lensMesh);
    return { uLit, uGreen, lensMesh };
  })();

  function toBlenderAt(bx, by) {
    const [nx, ny] = ovalOutwardDir(bx, by);
    return { nx, ny };
  }

  // =============================================================================================
  await opts.yieldToMenu?.();
  // 5a. Fairgrounds backdrop (batched)
  // =============================================================================================
  const backdropStats = { grandstands: 0, floodlights: 0, billboards: 0, tents: 0 };
  {
    const timber = new GeoBuilder();
    const iron = new GeoBuilder();
    const concrete = new GeoBuilder();
    const steel = new GeoBuilder();
    const lamps = new GeoBuilder();
    const barn = new GeoBuilder();
    const boards = new GeoBuilder();

    // --- Grandstands (South + North), rows rising away from the track, roofs cantilevered over ---
    const sectionLen = 16.0;
    for (const sy of [-1, 1]) {
      for (let sx = -GRANDSTAND_HALF_LEN; sx < GRANDSTAND_HALF_LEN - 1e-6; sx += sectionLen) {
        const cx = sx + sectionLen / 2;
        const dFront = GRANDSTAND_FRONT_OFFSET, dBack = dFront + GRANDSTAND_DEPTH;
        let zMin = Infinity;
        for (let k = 0; k <= 4; k++) for (const d of [dFront, dBack]) {
          const xx = sx + (sectionLen * k) / 4;
          zMin = Math.min(zMin, groundZBlender(xx, sy * (OVAL_TURN_R + d)));
        }
        const z0 = zMin - 0.1;
        const rowDepth = 0.85, rowRise = 0.46, rows = 9;
        const yAt = d => sy * (OVAL_TURN_R + d);
        // Concrete plinth (deep footing so sloped ground never shows a gap)
        placeBox(concrete, cx, yAt(dFront + 0.6), z0 - 1.6, sectionLen, 2.3, 1.2);
        for (let r = 0; r < rows; r++) {
          const d = dFront + 1.2 + r * rowDepth;
          const top = z0 + 0.7 + r * rowRise;
          // Riser (timber) and seat plank
          placeBox(timber, cx, yAt(d + rowDepth / 2), z0 - 1.0, sectionLen, top - (z0 - 1.0), rowDepth);
          placeBox(timber, cx, yAt(d + 0.25), top, sectionLen - 0.2, 0.06, 0.38);
        }
        // Option 3A Covered Timber County-Fair Grandstand Canopy (open back so Ponderosa pines still loom overhead!)
        const backD = dFront + 1.2 + rows * rowDepth;
        const topZ = z0 + 0.7 + rows * rowRise;
        const eaveZ = topZ + 3.2;
        const frontPostD = dFront + 1.15;
        // Front & rear timber canopy posts + overhead roof rafters + W5 P4.1 diagonal knee-braces & longitudinal roof purlins!
        for (const cxx of [sx + 0.35, sx + sectionLen / 2, sx + sectionLen - 0.35]) {
          beamBetween(timber, toThree(cxx, yAt(backD), z0 - 0.5), toThree(cxx, yAt(backD), topZ + 2.45), 0.22, 0.22);
          beamBetween(timber, toThree(cxx, yAt(frontPostD), z0 + 0.4), toThree(cxx, yAt(frontPostD), eaveZ), 0.20, 0.20);
          beamBetween(timber, toThree(cxx, yAt(frontPostD - 0.55), eaveZ + 0.08), toThree(cxx, yAt(backD + 0.45), topZ + 2.45), 0.16, 0.22);
          // 45-deg exposed timber diagonal knee-braces tying front & rear posts up into roof rafters (0 extra draws!)
          beamBetween(timber, toThree(cxx, yAt(frontPostD), eaveZ - 1.15), toThree(cxx, yAt(frontPostD + 1.15), eaveZ - 0.12), 0.11, 0.13);
          beamBetween(timber, toThree(cxx, yAt(backD), topZ + 1.35), toThree(cxx, yAt(backD - 1.15), topZ + 2.38), 0.11, 0.13);
        }
        // 3 exposed underside timber roof purlins running along the canopy span so roof underside reads as true timber carpentry!
        for (const pFrac of [0.22, 0.52, 0.80]) {
          const pd = frontPostD + (backD - frontPostD) * pFrac;
          const pz = eaveZ + (topZ + 2.45 - eaveZ) * pFrac;
          beamBetween(timber, toThree(sx, yAt(pd), pz - 0.04), toThree(sx + sectionLen, yAt(pd), pz - 0.04), 0.12, 0.16);
        }
        // Intermediate exposed secondary rafters between main bays
        for (const rFrac of [0.25, 0.75]) {
          const rx = sx + sectionLen * rFrac;
          beamBetween(timber, toThree(rx, yAt(frontPostD - 0.45), eaveZ + 0.04), toThree(rx, yAt(backD + 0.35), topZ + 2.42), 0.10, 0.16);
        }
        // Horizontal front eave beam & rear safety rail
        beamBetween(timber, toThree(sx, yAt(frontPostD), eaveZ - 0.05), toThree(sx + sectionLen, yAt(frontPostD), eaveZ - 0.05), 0.16, 0.20);
        beamBetween(steel, toThree(sx, yAt(backD), topZ + 1.05), toThree(sx + sectionLen, yAt(backD), topZ + 1.05), 0.06, 0.06);
        beamBetween(steel, toThree(sx, yAt(dFront + 1.1), z0 + 1.6), toThree(sx + sectionLen, yAt(dFront + 1.1), z0 + 1.6), 0.06, 0.06);
        // Sloped corrugated iron canopy roof slab
        {
          const p0 = toThree(sx - 0.1, yAt(frontPostD - 0.65), eaveZ + 0.18);
          const p1 = toThree(sx + sectionLen + 0.1, yAt(frontPostD - 0.65), eaveZ + 0.18);
          const p2 = toThree(sx + sectionLen + 0.1, yAt(backD + 0.55), topZ + 2.55);
          const p3 = toThree(sx - 0.1, yAt(backD + 0.55), topZ + 2.55);
          const nR = norm3(cross3(sub3(p1, p0), sub3(p3, p0)));
          const nUp = nR[1] < 0 ? nR.map(v => -v) : nR;
          iron.quad({ p: p0, n: nUp, uv: [0, 0] }, { p: p1, n: nUp, uv: [2, 0] }, { p: p2, n: nUp, uv: [2, 1] }, { p: p3, n: nUp, uv: [0, 1] }, nUp);
        }
        // Bolt a pair of sponsor panels to each section. Reuse the printed
        // atlas and the same board batch as the freestanding signs.
        const faceY = yAt(frontPostD - .16);
        const n = [0, 0, sy];
        for (let bay=0; bay<2; bay++) {
          const q = (Math.round((sx+GRANDSTAND_HALF_LEN)/sectionLen) + bay*2 + (sy>0?1:0)) % 4;
          const u = (q % 2)*.5, v = q<2 ? .5 : 0;
          const x = sx + sectionLen * (.25 + .5*bay);
          const corner = (a,b) => ({
            p: toThree(x + sy*a*1.76, faceY, eaveZ-.75 + b*.71),
            n, uv: [u+(a+1)*.25,v+(b+1)*.25],
          });
          boards.quad(corner(-1,-1),corner(1,-1),corner(1,1),corner(-1,1),n);
          beamBetween(steel,toThree(x-1.77,faceY,eaveZ-1.46),toThree(x+1.77,faceY,eaveZ-1.46),.054,.055);
        }
        backdropStats.grandstands++;
      }
    }

    // --- Option 3A Warm County-Fair Edison String Lights along Grandstand Eaves ---
    {
      const bulbPositions = [];
      for (const sy of [-1, 1]) {
        const frontD = GRANDSTAND_FRONT_OFFSET + 1.05;
        const yB = sy * (OVAL_TURN_R + frontD);
        for (let bx = -GRANDSTAND_HALF_LEN + 1.0; bx <= GRANDSTAND_HALF_LEN - 1.0; bx += 2.2) {
          const gz = groundZBlender(bx, yB);
          const sag = Math.sin(((bx + GRANDSTAND_HALF_LEN) % 8.0) / 8.0 * Math.PI) * 0.42;
          bulbPositions.push(toThree(bx, yB, gz + 7.45 - sag));
        }
      }
      const bulbGeom = track(new T.SphereGeometry(0.082, 6, 5));
      const bulbMat = newMat({ roughness: 0.25, metalness: 0.0 });
      bulbMat.colorNode = vec3(1.0, 0.84, 0.48);
      bulbMat.emissiveNode = vec3(1.0, 0.74, 0.30).mul(float(1.85).add(uNightGlow.mul(3.4)));
      const bulbInst = new T.InstancedMesh(bulbGeom, bulbMat, bulbPositions.length);
      bulbInst.name = 'ARENA_EDISON_STRING_LIGHTS';
      bulbInst.userData.noCastShadow = true;
      bulbInst.castShadow = false;
      const dummy = new T.Object3D();
      for (let i = 0; i < bulbPositions.length; i++) {
        dummy.position.set(bulbPositions[i][0], bulbPositions[i][1], bulbPositions[i][2]);
        dummy.updateMatrix();
        bulbInst.setMatrixAt(i, dummy.matrix);
      }
      bulbInst.instanceMatrix.needsUpdate = true;
      group.add(bulbInst);
    }

    // --- 8 floodlight towers (18 m) ---
    for (const site of floodlightSites()) {
      const z = groundZBlender(site.x, site.y);
      const base = toThree(site.x, site.y, z - 0.5);
      const top = toThree(site.x, site.y, z + 18.0);
      tubeBetween(steel, base, top, 0.28, 8);
      placeBox(concrete, site.x, site.y, z - 0.8, 1.4, 1.1, 1.4);
      // Head frame faces the arena centre-ish (inward normal), tilted down 25°.
      const inX = -site.nx, inY = -site.ny;
      const yaw = Math.atan2(inY, inX) + Math.PI / 2;
      const c = Math.cos(yaw), s = Math.sin(yaw);
      const hz = z + 18.2;
      const hw = 1.8;
      const pL = toThree(site.x - c * hw, site.y - s * hw, hz);
      const pR = toThree(site.x + c * hw, site.y + s * hw, hz);
      beamBetween(steel, pL, pR, 0.25, 1.6);
      if (opts.floodModules) {
        backdropStats.floodlights++;
        continue;
      }
      // Lamp face: thin slab offset toward the arena, tilted down
      const fx = site.x + inX * 0.22, fy = site.y + inY * 0.22;
      const tilt = 0.44;
      const lL = toThree(fx - c * (hw - 0.1), fy - s * (hw - 0.1), hz);
      const lR = toThree(fx + c * (hw - 0.1), fy + s * (hw - 0.1), hz);
      const upHint = norm3([inX * Math.sin(tilt), Math.cos(tilt), -inY * Math.sin(tilt)]);
      beamBetween(lamps, lL, lR, 0.08, 1.45, upHint);
      backdropStats.floodlights++;
    }

    if (opts.floodModules) {
      const banks = floodlightSites().map(site => {
        const pivot = new T.Object3D();
        pivot.position.set(site.x - site.nx * 0.28, groundZBlender(site.x, site.y) + 18.2, -site.y + site.ny * 0.28);
        pivot.rotation.set(0.44, Math.atan2(-site.nx, site.ny), 0, 'YXZ');
        pivot.updateMatrix();
        const matrices = [];
        for (const y of [-0.32, 0.32]) for (const x of [-1.20, 0, 1.20]) {
          matrices.push(pivot.matrix.clone().multiply(new T.Matrix4().makeTranslation(x, y, 0)).scale(new T.Vector3(1.65, 1.65, 1.65)));
        }
        return { pos: pivot.position, matrices, near: false };
      });
      const levels = opts.floodModules.map((prototype, level) => {
        const meshes = [];
        prototype.traverse(obj => { if (obj.isMesh) meshes.push(obj); });
        // Carry the LED mask in the red channel above 1, keeping the whole
        // bank in one instance batch, including reflectors, fins and housing.
        const geom = bakeRigidColors(T, prototype, meshes, obj =>
          obj.material.name === 'lamp' ? new T.Color(2, 0.88, 0.62) : obj.material.color);
        const mat = newMat({ metalness: 0.58, roughness: 0.37 });
        const rgb = attribute('color', 'vec3');
        mat.colorNode = min(rgb, vec3(1));
        mat.emissiveNode = vec3(1, 0.88, 0.65).mul(smoothstep(1.1, 1.9, rgb.r))
          .mul(uNightGlow.mul(level ? 7 : 15).add(0.42));
        const instances = new T.InstancedMesh(geom, mat, banks.length * 6);
        instances.name = level ? 'FLOOD_MODULES_FAR' : 'FLOOD_MODULES_NEAR';
        instances.frustumCulled = false;
        instances.userData.noCastShadow = true;
        group.add(instances);
        return instances;
      });
      let lastMask = -1;
      updateFixtures = camera => {
        let mask = 0;
        banks.forEach((bank, i) => {
          bank.near = camera.distanceToSquared(bank.pos) < (bank.near ? 36 ** 2 : 30 ** 2);
          if (bank.near) mask |= 1 << i;
        });
        if (mask === lastMask) return;
        lastMask = mask;
        for (const level of levels) level.count = 0;
        for (const bank of banks) {
          const target = levels[bank.near ? 0 : 1];
          for (const transform of bank.matrices) target.setMatrixAt(target.count++, transform);
        }
        for (const level of levels) level.instanceMatrix.needsUpdate = true;
      };
      updateFixtures(new T.Vector3());
    }

    // (Floodlight volumetric mist cones & overhead atmospheric Mie halos are owned by `volumetric-dust-gpu.mjs` in Pillar 4!)

    // --- Option 3A Lived-In County Fairgrounds Infield Story Islands & Trackside Sponsor Boards ---
    {
      // 1) P4 Fix: Spread 8 Weathered County-Fair Sponsor Boards cleanly around the entire 475 m oval (`sp.s * barrierRingLen`)!
      //    Fixes the 8-board Z-fighting stack at x~=0.5 m!
      const sponsorSites = [
        { s: 0.08 }, { s: 0.16 }, { s: 0.26 }, { s: 0.36 },
        { s: 0.58 }, { s: 0.66 }, { s: 0.76 }, { s: 0.86 },
      ];
      sponsorSites.forEach((sp, idx) => {
        const pt = ovalRingPoint(BARRIER.offset + 0.42, sp.s * barrierRingLen);
        const z = groundZBlender(pt.x, pt.y);
        const w = 5.4, h = 1.65, lift = 1.08;
        const tx = -pt.ny, ty = pt.nx;
        const q = idx % 4;
        const u0 = (q % 2) * 0.5, v0 = q < 2 ? 0.5 : 0.0;
        const n3 = [-pt.nx, 0, pt.ny];
        const P = (a, hh) => toThree(pt.x - pt.nx * 0.06 + tx * a, pt.y - pt.ny * 0.06 + ty * a, z + lift + hh);
        boards.quad(
          { p: P(w / 2, 0), n: n3, uv: [u0, v0] },
          { p: P(-w / 2, 0), n: n3, uv: [u0 + 0.5, v0] },
          { p: P(-w / 2, h), n: n3, uv: [u0 + 0.5, v0 + 0.5] },
          { p: P(w / 2, h), n: n3, uv: [u0, v0 + 0.5] },
          n3,
        );
      });

      // 2) P4 Iconic Left-Infield Hero Cluster (`target_01` upper-left silhouette, synced 1:1 with `sim/src/water_terrain.rs`!):
      //    Two-Story Timber Flagman Tower `(4.0, -14.5)` + Recovery Tow Truck `(-2.8, -12.8)` + Water Tanker `(-11.2, -10.8)`!
      {
        const fx = 4.0, fy = -14.5;
        const fz = groundZBlender(fx, fy);
        const towerNode = fairgroundsHeroScene?.getObjectByName?.('Fairgrounds_Flagman_Tower');
        if (towerNode) {
          const inst = towerNode.clone(true);
          inst.position.set(fx, fz - 0.02, -fy);
          inst.traverse(m => {
            if (!m.isMesh) return;
            const nm = m.name || '';
            m.castShadow = /Timber|Roof/i.test(nm);
            m.userData.noCastShadow = !m.castShadow;
            m.receiveShadow = true;
            if (m.material) {
              const cm = m.material.clone();
              if (/Timber/i.test(nm) && HS.timber?.alb) {
                cm.map = HS.timber.alb;
                cm.normalMap = HS.timber.nrm;
                cm.normalScale = new T.Vector2(0.75, 0.75);
                cm.roughnessMap = HS.timber.orm;
                cm.aoMap = HS.timber.orm;
                cm.aoMapIntensity = 0.65;
                cm.color?.setHex?.(0xd8ccb8);
                cm.roughness = 0.92;
                cm.metalness = 0.02;
              } else if (/Roof/i.test(nm) && HS.corrugated?.alb) {
                cm.map = HS.corrugated.alb;
                cm.normalMap = HS.corrugated.nrm;
                cm.normalScale = new T.Vector2(0.85, 0.85);
                cm.roughnessMap = HS.corrugated.orm;
                cm.aoMap = HS.corrugated.orm;
                cm.aoMapIntensity = 0.65;
                cm.color?.setHex?.(0xc4b2a0);
                cm.roughness = 0.76;
                cm.metalness = 0.56;
              } else if (/Steel_Hardware/i.test(nm) && HS.gunmetal?.nrm) {
                cm.normalMap = HS.gunmetal.nrm;
                cm.normalScale = new T.Vector2(0.45, 0.45);
                cm.roughnessMap = HS.gunmetal.orm;
              }
              m.material = track(cm);
            }
          });
          inst.updateMatrixWorld(true);
          inst.traverse(o => { o.matrixAutoUpdate = false; o.updateMatrix(); });
          group.add(inst);
        } else {
          const deckH = 3.2, roofH = 5.4, hw = 1.45, hd = 1.45;
          for (const [ax, ay] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
            beamBetween(timber, toThree(fx + ax * hw, fy + ay * hd, fz - 0.5), toThree(fx + ax * hw, fy + ay * hd, fz + roofH), 0.22, 0.22);
          }
          beamBetween(timber, toThree(fx - hw, fy - hd, fz + 0.2), toThree(fx + hw, fy - hd, fz + deckH), 0.12, 0.12);
          beamBetween(timber, toThree(fx + hw, fy - hd, fz + 0.2), toThree(fx - hw, fy - hd, fz + deckH), 0.12, 0.12);
          placeBox(timber, fx, fy, fz + deckH - 0.15, hw * 2.2, 0.22, hd * 2.2);
          placeBox(timber, fx, fy - hd, fz + deckH, hw * 2.1, 1.02, 0.14);
          placeBox(timber, fx, fy + hd, fz + deckH, hw * 2.1, 1.02, 0.14);
          placeBox(timber, fx - hw, fy, fz + deckH, 0.14, 1.02, hd * 2.0);
          placeBox(timber, fx + hw, fy, fz + deckH, 0.14, 1.02, hd * 2.0);
          placeBox(iron, fx, fy, fz + roofH, hw * 2.65, 0.14, hd * 2.65, 0);
        }
      }

      // 3) Vintage Infield Water-Spray Tanker (`-11.2, -10.8, yaw=0.16`) & Recovery Tow Truck (`-2.8, -12.8, yaw=0.22`)!
      {
        const sharedTankMat = track(new T.MeshStandardMaterial({ color: 0xa6a8a2, roughness: 0.44, metalness: 0.68 }));
        const sharedDrumRed = track(new T.MeshStandardMaterial({ color: 0x76261c, roughness: 0.82, metalness: 0.18 }));
        const sharedDrumBlue = track(new T.MeshStandardMaterial({ color: 0x33404a, roughness: 0.84, metalness: 0.18 }));

        // RD-5 + P4: High-Fidelity Headless-Blender Water Tanker & Recovery Tow Truck (`infield-trucks.glb`) with PBR normal detail!
        let mountedHeroTrucks = false;
        if (infieldTrucksScene) {
          const waterNode = infieldTrucksScene.getObjectByName('Infield_Water_Tanker');
          const towNode = infieldTrucksScene.getObjectByName('Infield_Tow_Truck');
          const mountHeroTruck = (srcNode, tx, ty, yaw) => {
            if (!srcNode) return false;
            const inst = srcNode.clone(true);
            const tz = groundZBlender(tx, ty);
            inst.position.set(tx, tz - 0.015, -ty);
            inst.rotation.y = yaw;
            inst.traverse(m => {
              if (!m.isMesh) return;
              const nm = m.name || '';
              const isHeroShadow = /Cab|Tank|Boom|Bed|Wheel|Tyre|Tire|Chassis|Frame|Bumper|Fender|Axle|Step/i.test(nm);
              m.castShadow = isHeroShadow;
              m.userData.noCastShadow = !isHeroShadow;
              m.receiveShadow = true;
              // W5 P3.1/P3.2: Brushed weathered stainless Water Tanker (with vertical drip roughness!) + non-glowing daytime truck beacons/nozzles!
              if (m.material && !/Glass|Window|Lens|Tyre|Tire|Wheel/i.test(nm)) {
                const isTank = /Tank|Barrel|Shell|Cylinder/i.test(nm) || /Galv_Tank/i.test(m.material.name || '');
                const isBeaconOrNozzle = /Beacon|Nozzle|Lightbar/i.test(nm) || /Amber_Beacon/i.test(m.material.name || '');
                if (isBeaconOrNozzle) {
                  const clonedMat = m.material.clone();
                  if (/Nozzle/i.test(nm)) {
                    clonedMat.color?.setHex?.(0x7c5a28);
                    clonedMat.metalness = 0.78;
                    clonedMat.roughness = 0.44;
                    clonedMat.emissive?.setHex?.(0x000000);
                    clonedMat.emissiveIntensity = 0.0;
                  } else {
                    // Parked truck amber roof strobes & markers stay dark amber in daylight (ZERO white square glow!)
                    clonedMat.color?.setHex?.(0x9a480a);
                    clonedMat.emissive?.setHex?.(0x000000);
                    clonedMat.emissiveIntensity = 0.0;
                    clonedMat.roughness = 0.24;
                  }
                  m.material = track(clonedMat);
                } else if (isTank) {
                  // Nano Banana Pro 3 Brushed Galvanized Stainless Water Tank + TSL Transparent Rust/Water Leakage Decals!
                  const tankMat = newMat({ roughness: 0.34, metalness: 0.78, envMapIntensity: 1.25 });
                  const lp = positionLocal;
                  // Clean cylindrical barrel UVs so the brushed stainless & rivet seam wrap smoothly along X!
                  const tUvTank = vec2(lp.x.mul(0.48), clamp(lp.y.sub(0.94).div(1.56), 0.04, 0.96));
                  const baseCol = texture(HS.tanker.alb, tUvTank).rgb.mul(vec3(0.94, 0.92, 0.88));
                  const ormT = texture(HS.tanker.orm, tUvTank);
                  // flipY=true: v=0.98 at TOP of tank (y=2.48) dripping DOWNWARD toward v=0.02 (y=0.98)!
                  const leakU = lp.x.mul(0.82).add(lp.z.mul(0.18));
                  const leakV = clamp(lp.y.sub(0.96).div(1.52), 0.02, 0.98);
                  const leakDec = texture(DECAL.leak, vec2(leakU, leakV));
                  const leakW = leakDec.a.mul(0.58);
                  const outCol = mix(baseCol, leakDec.rgb.mul(0.88), leakW).mul(ormT.r.mul(0.30).add(0.70));
                  const outRough = mix(ormT.g.mul(0.52).add(0.18), float(0.84), leakW);
                  tankMat.colorNode = outCol;
                  tankMat.roughnessNode = outRough;
                  tankMat.metalnessNode = mix(float(0.78), float(0.18), leakW);
                  if (m.geometry?.attributes?.uv) {
                    tankMat.normalMap = HS.tanker.nrm;
                    tankMat.normalScale = new T.Vector2(0.42, 0.42);
                  }
                  m.material = tankMat;
                } else if (/Bed_Steel/i.test(nm) && HS.diamond?.alb && m.geometry?.attributes?.uv) {
                  // Recovery Tow Truck heavy scuffed diamond tread flatbed (Nano Banana Pro 3 Hotspot PBR!)
                  const clonedMat = m.material.clone();
                  clonedMat.map = HS.diamond.alb;
                  clonedMat.normalMap = HS.diamond.nrm;
                  clonedMat.normalScale = new T.Vector2(0.75, 0.75);
                  clonedMat.roughnessMap = HS.diamond.orm;
                  clonedMat.aoMap = HS.diamond.orm;
                  clonedMat.aoMapIntensity = 0.65;
                  clonedMat.color?.setHex?.(0x9a9690);
                  clonedMat.metalness = 0.66;
                  clonedMat.roughness = 0.62;
                  m.material = track(clonedMat);
                } else if (!m.material.normalMap && HS.gunmetal?.nrm && m.geometry?.attributes?.uv) {
                  const clonedMat = m.material.clone();
                  clonedMat.normalMap = HS.gunmetal.nrm;
                  clonedMat.normalScale = new T.Vector2(0.42, 0.42);
                  if (HS.gunmetal.orm && !clonedMat.roughnessMap) clonedMat.roughnessMap = HS.gunmetal.orm;
                  if (/Chrome/i.test(nm) || /Truck_Chrome/i.test(m.material.name || '')) {
                    // Weathered iron/steel bumper (kills blinding pale white front bumper!)
                    clonedMat.color?.setHex?.(0x78746e);
                    clonedMat.metalness = 0.78;
                    clonedMat.roughness = 0.36;
                  } else if (typeof clonedMat.roughness === 'number') {
                    clonedMat.roughness = Math.max(0.42, Math.min(0.88, clonedMat.roughness));
                  }
                  m.material = track(clonedMat);
                }
              }
            });
            inst.updateMatrixWorld(true);
            inst.traverse(o => {
              o.matrixAutoUpdate = false;
              o.updateMatrix();
            });
            group.add(inst);
            return true;
          };
          // Keep visual truck positions bit-exact with Rust OBB colliders (`sim/src/water_terrain.rs::ARENA_INFIELD_OBBS`)!
          const okW = mountHeroTruck(waterNode, -11.2, -10.8, 0.16);
          const okT = mountHeroTruck(towNode, -2.8, -12.8, 0.22);
          mountedHeroTrucks = okW || okT;
        }
        if (!mountedHeroTrucks) {
          // Lightweight fallback strictly for headless unit tests where GLB isn't loaded
          const sharedTyreMat = track(new T.MeshStandardMaterial({ color: 0x1a1918, roughness: 0.90, metalness: 0.02 }));
          const buildFallbackTruck = (tx, ty, yaw, isTanker) => {
            const tz = groundZBlender(tx, ty);
            const truckGrp = new T.Group();
            truckGrp.position.set(tx, tz, -ty);
            truckGrp.rotation.y = yaw;
            const cabMat = track(new T.MeshStandardMaterial({ color: isTanker ? 0x62706b : 0x7c3b24, roughness: 0.72, metalness: 0.26 }));
            const chassis = new T.Mesh(track(new T.BoxGeometry(5.6, 0.42, 2.0)), cabMat);
            chassis.position.set(0, 0.72, 0);
            const cab = new T.Mesh(track(new T.BoxGeometry(1.75, 1.45, 1.92)), cabMat);
            cab.position.set(1.25, 1.62, 0);
            const hood = new T.Mesh(track(new T.BoxGeometry(1.35, 0.88, 1.62)), cabMat);
            hood.position.set(2.55, 1.28, 0);
            truckGrp.add(chassis, cab, hood);
            const wGeom = track(new T.CylinderGeometry(0.52, 0.52, 0.34, 12));
            wGeom.rotateX(Math.PI * 0.5);
            for (const [wx, wz] of [[1.95, -0.96], [1.95, 0.96], [-1.75, -0.96], [-1.75, 0.96]]) {
              const w = new T.Mesh(wGeom, sharedTyreMat);
              w.position.set(wx, 0.52, wz);
              truckGrp.add(w);
            }
            truckGrp.traverse(m => { if (m.isMesh) { m.castShadow = false; m.receiveShadow = true; } });
            staticRoot.add(truckGrp);
          };
          buildFallbackTruck(-11.2, -10.8, 0.16, true);
          buildFallbackTruck(-2.8, -12.8, 0.22, false);
        }

        // High-Fidelity Ribbed 55-Gallon Oil/Fuel Drums & Mechanic's Pit Workbench (Wave F6b weathered industrial PBR!)
        const drumPositions = [
          [1.8, -14.8, 0], [2.5, -15.1, 1], [6.2, -14.2, 0],
          [-6.8, -12.0, 1], [-6.2, -12.6, 0], [-14.8, -9.8, 0], [-14.2, -10.5, 1],
        ];
        const drumRedNode = fairgroundsHeroScene?.getObjectByName?.('Fairgrounds_Oil_Drum_Red');
        const drumBlueNode = fairgroundsHeroScene?.getObjectByName?.('Fairgrounds_Oil_Drum_Blue');
        const benchNode = fairgroundsHeroScene?.getObjectByName?.('Fairgrounds_Pit_Workbench');
        // True linear-space muted sun-faded industrial paint: oxidized rust-red #6e2c1d & dusty slate-blue #324b60!
        const drumMatRed = createWeatheredDrumMat(vec3(0.157, 0.025, 0.012), 'FAIRGROUNDS_DRUM_RUST_RED_TSL');
        const drumMatBlue = createWeatheredDrumMat(vec3(0.032, 0.070, 0.117), 'FAIRGROUNDS_DRUM_SLATE_BLUE_TSL');
        const drumCapMat = track(new T.MeshStandardMaterial({ color: 0x525558, roughness: 0.54, metalness: 0.72 }));
        if (drumRedNode && drumBlueNode) {
          mountedHeroDrums = true;
          drumPositions.forEach(([dx, dy, kind], idx) => {
            const dz = groundZBlender(dx, dy);
            const dInst = (kind ? drumBlueNode : drumRedNode).clone(true);
            dInst.position.set(dx, dz - 0.01, -dy);
            dInst.rotation.y = idx * 1.15;
            dInst.traverse(m => {
              if (!m.isMesh) return;
              m.castShadow = true;
              m.receiveShadow = true;
              if (/_Body/i.test(m.name || '')) {
                m.material = kind ? drumMatBlue : drumMatRed;
              } else if (/_Caps/i.test(m.name || '')) {
                m.material = drumCapMat;
              }
            });
            dInst.updateMatrixWorld(true);
            dInst.traverse(o => { o.matrixAutoUpdate = false; o.updateMatrix(); });
            group.add(dInst);
          });
        } else {
          const drumGeom = track(new T.CylinderGeometry(0.30, 0.30, 0.88, 16));
          drumGeom.translate(0, 0.44, 0);
          for (const [dx, dy, kind] of drumPositions) {
            const dz = groundZBlender(dx, dy);
            const drum = new T.Mesh(drumGeom, kind ? drumMatBlue : drumMatRed);
            drum.position.set(dx, dz - 0.01, -dy);
            drum.castShadow = false;
            drum.receiveShadow = true;
            staticRoot.add(drum);
          }
        }
        const benchZ = groundZBlender(0.8, -10.2);
        if (benchNode) {
          const bInst = benchNode.clone(true);
          bInst.position.set(0.8, benchZ - 0.01, 10.2);
          bInst.rotation.y = 0.12;
          const benchToolboxMat = createWeatheredToolboxMat('WORKBENCH_TOOLBOX_CRIMSON_TSL', { isStandingChest: false });
          bInst.traverse(m => {
            if (!m.isMesh) return;
            m.castShadow = true;
            m.receiveShadow = true;
            const nm = m.name || '';
            if (m.material && /Top_Plate/i.test(nm) && HS.diamond?.alb) {
              const cm = m.material.clone();
              cm.map = HS.diamond.alb;
              cm.normalMap = HS.diamond.nrm;
              cm.normalScale = new T.Vector2(0.75, 0.75);
              cm.roughnessMap = HS.diamond.orm;
              cm.aoMap = HS.diamond.orm;
              cm.aoMapIntensity = 0.65;
              cm.color?.setHex?.(0x9a9894);
              cm.metalness = 0.72;
              cm.roughness = 0.56;
              m.material = track(cm);
            } else if (/Toolbox_Red/i.test(nm)) {
              if (m.geometry) {
                m.geometry = track(m.geometry.clone());
                applyBoxProjectedUvs(m.geometry);
              }
              m.material = benchToolboxMat;
            } else if (m.material && /Frame_Steel/i.test(nm) && HS.gunmetal?.nrm) {
              const cm = m.material.clone();
              cm.normalMap = HS.gunmetal.nrm;
              cm.normalScale = new T.Vector2(0.45, 0.45);
              cm.roughnessMap = HS.gunmetal.orm;
              m.material = track(cm);
            }
          });
          bInst.updateMatrixWorld(true);
          bInst.traverse(o => { o.matrixAutoUpdate = false; o.updateMatrix(); });
          group.add(bInst);
        } else {
          const benchGrp = new T.Group();
          benchGrp.position.set(0.8, benchZ, 10.2);
          benchGrp.rotation.y = 0.12;
          const benchTop = new T.Mesh(track(new T.BoxGeometry(2.4, 0.10, 0.95)), sharedTankMat);
          benchTop.position.set(0, 0.92, 0);
          benchGrp.add(benchTop);
          staticRoot.add(benchGrp);
        }
      }

      // 4) RD-5 + Wave F6b: Destructible Fibrous Golden-Straw Hay-Bale Barriers (`ARENA_INFIELD_HAY_BALES`)
      //    Always applies our 256x256 cross-hatched straw stalk PBR texture + indented baling-twine straps +
      //    per-instance warm straw color variation (replaces untextured mustard-yellow GLB material!).
      {
        const glbHayNode = fairgroundsHeroScene?.getObjectByName?.('Fairgrounds_Hay_Bale') || null;
        const hayGeom = glbHayNode?.isMesh && glbHayNode.geometry
          ? track(glbHayNode.geometry.clone())
          : track(new T.BoxGeometry(1.45, 0.72, 0.85));
        // Replace distorted Smart-UV islands with clean box-projected UVs so fibrous straw & normal map read crisply!
        applyBoxProjectedUvs(hayGeom, {
          minX: -0.725, maxX: 0.725,
          minY: -0.36, maxY: 0.36,
          minZ: -0.425, maxZ: 0.425,
        });

        const hayMat = newMat({ roughness: 0.96, metalness: 0.0, envMapIntensity: 0.12 });
        hayMat.name = 'ARENA_INFIELD_HAY_BALES_TSL';
        const rawP = varying(attribute('position', 'vec3'), 'vHayRawP');
        const rawN = varying(attribute('normal', 'vec3'), 'vHayRawN');
        const baleTint = attribute('aBaleTint', 'vec3');
        const wp = positionWorld;
        const wxz = vec2(wp.x, wp.z);
        // Tile fibrous 256x256 straw canvas slightly denser on long faces for razor-crisp individual straw stalks
        const hUv = uv().mul(vec2(1.85, 1.35));
        const strawCol = HAY_BALE_PBR.alb ? texture(HAY_BALE_PBR.alb, hUv).rgb : vec3(0.46, 0.32, 0.10);
        // Subtle macro dry-straw variation + crevice darkening along corners & ground contact bottom
        const stalkVar = fbm2(vec2(rawP.x.mul(5.5).add(rawP.z.mul(4.0)), rawP.y.mul(6.5)));
        const botGrime = smoothstep(-0.36, -0.12, rawP.y).oneMinus();
        let col = strawCol.mul(baleTint).mul(mix(float(0.84), float(1.14), stalkVar));
        col = mix(col, vec3(0.14, 0.095, 0.042), botGrime.mul(0.45));

        // Two dark brown sisal baling-twine straps wrapping tightly around x = ±0.35 m (front/back/top/bottom!)
        const notCutEnd = smoothstep(0.55, 0.80, abs(rawN.x)).oneMinus();
        const twineDist = abs(abs(rawP.x).sub(0.35));
        const twinePinchShadow = smoothstep(0.010, 0.068, twineDist).oneMinus().mul(notCutEnd);
        const twineStrap = smoothstep(0.008, 0.020, twineDist).oneMinus().mul(notCutEnd);
        const twineFiber = noise2(vec2(rawP.y.add(rawP.z).mul(42.0), rawP.x.mul(18.0)));
        const twineCol = vec3(0.055, 0.032, 0.014).mul(float(0.75).add(twineFiber.mul(0.50)));
        // Deep shadowed straw pinch indenting the bale around each baling-twine strap
        col = col.mul(float(1.0).sub(twinePinchShadow.mul(0.48)));
        col = mix(col, twineCol, twineStrap.mul(0.94));

        const wet = applyWet(col, float(0.96).sub(stalkVar.mul(0.03)), 0.78);
        const snow = clamp(uSnowCover, 0.0, 1.0).mul(smoothstep(0.55, 0.88, normalize(normalWorld).y));
        hayMat.colorNode = mix(wet.col, SNOW_COL, snow).mul(cloudShade(wxz));
        hayMat.roughnessNode = mix(clamp(wet.rough, 0.90, 0.99), float(0.74), snow);
        hayMat.metalnessNode = float(0.0);
        if (HAY_BALE_PBR.nrm) {
          hayMat.normalMap = HAY_BALE_PBR.nrm;
          hayMat.normalScale = new T.Vector2(1.15, 1.15);
        }

        const baleClusters = [
          // Around relocated left-infield Flagman Tower base `(4.0, -14.5)`
          [4.2, -16.8, 0.0, 0.1], [5.8, -16.9, 0.0, -0.08], [4.9, -16.8, 0.72, 0.04],
          // Turn 1/2 & Turn 3/4 infield story stacks
          [-26.0, 0.2, 0.0, 0.35], [-24.5, -0.2, 0.0, 0.25], [-25.3, 0.0, 0.72, 0.30],
          [-8.0, 8.2, 0.0, -0.15], [-6.5, 8.4, 0.0, -0.12], [-7.2, 8.3, 0.72, -0.14],
          [11.2, -9.2, 0.0, -0.32], [9.7, -9.5, 0.0, -0.26], [10.4, -9.35, 0.72, -0.30],
          [7.5, 9.0, 0.0, 0.18], [9.0, 8.8, 0.0, 0.14],
        ];
        // Subtle per-instance warm sun-cured straw color variation (golden, honey-tan, dusty weathered)
        const baleTintRand = mulberry32(0x4A77147);
        const baleTints = new Float32Array(baleClusters.length * 3);
        const hayInst = new T.InstancedMesh(hayGeom, hayMat, baleClusters.length);
        hayInst.name = 'ARENA_INFIELD_HAY_BALES';
        hayInst.castShadow = true;
        hayInst.receiveShadow = true;
        hayInstRef = hayInst;
        hayBaleStates = baleClusters.map(([bx, by, dz, yaw], idx) => {
          const gz = groundZBlender(bx, by);
          const x = bx, y = gz + 0.34 + dz, z = -by;
          hayObjTmp.position.set(x, y, z);
          hayObjTmp.rotation.set(0, yaw, 0);
          hayObjTmp.updateMatrix();
          hayInst.setMatrixAt(idx, hayObjTmp.matrix);
          const v = baleTintRand();
          baleTints[idx * 3 + 0] = 0.88 + v * 0.22;
          baleTints[idx * 3 + 1] = 0.84 + v * 0.20;
          baleTints[idx * 3 + 2] = 0.76 + v * 0.20;
          return { x, y, z, rx: 0, ry: yaw, rz: 0, vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, wz: 0, awake: false, cooldown: 0 };
        });
        hayGeom.setAttribute('aBaleTint', new T.InstancedBufferAttribute(baleTints, 3));
        hayInst.instanceMatrix.needsUpdate = true;
        dynamicPropsGroup.add(hayInst);
      }

      // P3 Cleanup: Removed artificial F1 red/white `ARENA_INNER_APEX_KERBS` (authentic dirt oval has ragged grass-to-clay border!)

      // 6) 4 Flashing Amber Infield Caution Beacons (glow vividly in Option 1B Wet SSR Puddles & Option 1C Dusk Heat!)
      {
        const beaconSites = [[-28.0, -7.2], [38.5, -6.4], [38.5, 6.4], [-28.0, 7.2]];
        const postGeom = track(new T.CylinderGeometry(0.055, 0.065, 1.35, 6));
        const postMat = track(new T.MeshStandardMaterial({ color: 0x3b3d3e, roughness: 0.65, metalness: 0.55 }));
        const domeGeom = track(new T.CylinderGeometry(0.14, 0.16, 0.24, 10));
        const domeMat = newMat({ roughness: 0.18, metalness: 0.0 });
        const pulse = sin(uTime.mul(6.2)).mul(0.45).add(0.55);
        domeMat.colorNode = vec3(1.0, 0.64, 0.08);
        domeMat.emissiveNode = vec3(1.0, 0.54, 0.04).mul(float(1.6).add(pulse.mul(3.4)).add(uNightGlow.mul(2.8)));
        for (const [bx, by] of beaconSites) {
          const gz = groundZBlender(bx, by);
          const post = new T.Mesh(postGeom, postMat);
          post.position.set(bx, gz + 0.65, -by);
          const dome = new T.Mesh(domeGeom, domeMat);
          dome.position.set(bx, gz + 1.42, -by);
          group.add(post, dome);
        }
      }
    }

    // --- Billboards on the turn arcs ---
    billboardSites().forEach((site, i) => {
      const z = groundZBlender(site.x, site.y);
      const tx = -site.ny, ty = site.nx;
      const w = 7.2, h = 3.6, lift = 2.3;
      for (const sgn of [-1, 1]) {
        const px = site.x + tx * sgn * (w / 2 - 0.4), py = site.y + ty * sgn * (w / 2 - 0.4);
        beamBetween(timber, toThree(px, py, z - 0.5), toThree(px, py, z + lift + h), 0.22, 0.22);
      }
      // Plank backing + printed face (atlas quadrant i % 4)
      placeBox(timber, site.x + site.nx * 0.1, site.y + site.ny * 0.1, z + lift, w, h, 0.08, Math.atan2(ty, tx));
      const q = i % 4;
      const u0 = (q % 2) * 0.5, v0 = q < 2 ? 0.5 : 0.0;
      const fx = site.x - site.nx * 0.05, fy = site.y - site.ny * 0.05;
      const n3 = [-site.nx, 0, site.ny];
      const P = (a, hh) => toThree(fx + tx * a, fy + ty * a, z + lift + hh);
      // Seen from the track the board's left edge is at +t, so u runs along -t (quad() fixes winding).
      boards.quad(
        { p: P(w / 2, 0), n: n3, uv: [u0, v0] },
        { p: P(-w / 2, 0), n: n3, uv: [u0 + 0.5, v0] },
        { p: P(-w / 2, h), n: n3, uv: [u0 + 0.5, v0 + 0.5] },
        { p: P(w / 2, h), n: n3, uv: [u0, v0 + 0.5] },
        n3,
      );
      backdropStats.billboards++;
    });

    // --- Red barn with corrugated gable roof ---
    {
      const { x, y, w, d, yaw } = BARN;
      const z = Math.min(groundZBlender(x, y), groundZBlender(x + 8, y + 8), groundZBlender(x - 8, y - 8)) - 0.4;
      const wallH = 6.5;
      placeBox(barn, x, y, z, d, wallH + 0.4, w, yaw);
      const c = Math.cos(yaw), s = Math.sin(yaw);
      // Gable roof: two sloped slabs meeting at the ridge (ridge runs along local X)
      const ridgeH = 4.2;
      for (const sgn of [-1, 1]) {
        const ex = -s * sgn * (w / 2 + 0.5), ey = c * sgn * (w / 2 + 0.5);
        const eave0 = toThree(x + ex - c * (d / 2 + 0.4), y + ey - s * (d / 2 + 0.4), z + wallH + 0.2);
        const eave1 = toThree(x + ex + c * (d / 2 + 0.4), y + ey + s * (d / 2 + 0.4), z + wallH + 0.2);
        const ridge0 = toThree(x - c * (d / 2 + 0.4), y - s * (d / 2 + 0.4), z + wallH + ridgeH);
        const ridge1 = toThree(x + c * (d / 2 + 0.4), y + s * (d / 2 + 0.4), z + wallH + ridgeH);
        const n = norm3(cross3(sub3(eave1, eave0), sub3(ridge0, eave0)));
        const nUp = n[1] < 0 ? n.map(v => -v) : n;
        iron.quad({ p: eave0, n: nUp, uv: [0, 0] }, { p: eave1, n: nUp, uv: [1, 0] }, { p: ridge1, n: nUp, uv: [1, 1] }, { p: ridge0, n: nUp, uv: [0, 1] }, nUp);
      }
      // Gable end triangles
      for (const sgn of [-1, 1]) {
        const gx = x + c * sgn * d / 2, gy = y + s * sgn * d / 2;
        const a = toThree(gx - s * w / 2, gy + c * w / 2, z + wallH + 0.4);
        const b2 = toThree(gx + s * w / 2, gy - c * w / 2, z + wallH + 0.4);
        const top = toThree(gx, gy, z + wallH + ridgeH);
        const n = [c * sgn, 0, -s * sgn];
        barn.tri({ p: a, n, uv: [0, 0] }, { p: b2, n, uv: [1, 0] }, { p: top, n, uv: [0.5, 1] }, n);
      }
    }

    // --- Timber water tower ---
    {
      const { x, y } = WATER_TOWER;
      const z = groundZBlender(x, y);
      const legH = 11.0, spread = 2.6, tankR = 3.0, tankH = 4.2;
      for (const [ax, ay] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        beamBetween(timber, toThree(x + ax * spread, y + ay * spread, z - 0.5), toThree(x + ax * 2.0, y + ay * 2.0, z + legH), 0.34, 0.34);
      }
      for (const hh of [3.5, 7.5]) {
        beamBetween(timber, toThree(x - 2.4, y - 2.4, z + hh), toThree(x + 2.4, y + 2.4, z + hh), 0.16, 0.16);
        beamBetween(timber, toThree(x - 2.4, y + 2.4, z + hh), toThree(x + 2.4, y - 2.4, z + hh), 0.16, 0.16);
      }
      const tank = new T.CylinderGeometry(tankR, tankR, tankH, 20, 1, false);
      addMesh(tank, matTimber).position.set(x, z + legH + tankH / 2, -y);
      const roof = new T.CylinderGeometry(0.15, tankR + 0.35, 2.0, 20, 1, false);
      addMesh(roof, matIron).position.set(x, z + legH + tankH + 1.0, -y);
    }

    // --- Paddock canopy tents ---
    for (const [x, y] of TENTS) {
      const z = groundZBlender(x, y);
      const half = 3.0, poleH = 2.6;
      for (const [ax, ay] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        tubeBetween(steel, toThree(x + ax * half, y + ay * half, z - 0.2), toThree(x + ax * half, y + ay * half, z + poleH), 0.04, 6);
      }
      const canopy = new T.ConeGeometry(half * Math.SQRT2, 1.6, 4, 1, true);
      const m = addMesh(canopy, matCanvas);
      m.position.set(x, z + poleH + 0.8, -y);
      m.rotation.y = Math.PI / 4;
      backdropStats.tents++;
    }

    addBuilder(timber, matTimber, 'ARENA_TIMBER');
    addBuilder(iron, matIron, 'ARENA_IRON');
    addBuilder(concrete, matConcrete, 'ARENA_CONCRETE');
    addBuilder(steel, matSteel);
    addBuilder(lamps, matFloodLamp, 'ARENA_FLOODLAMPS');
    addBuilder(barn, matBarnRed, 'ARENA_BARN');
    addBuilder(boards, matBillboard, 'ARENA_BILLBOARDS');
  }

  await opts.yieldToMenu?.();
  const batchResult = batchStaticMeshesByMaterial(T, staticRoot, {
    shouldSkip: node => !!node.userData?.noBatch,
    namePrefix: 'ARENA_STATIC',
  });
  // Merged geometry replaces the originals; drop our references to the pre-merge geometries.
  for (const m of batchResult.createdMeshes) track(m.geometry);
  // RD-1: Wrap static arena meshes in WebGPU native BundleGroup (GPURenderBundle) so static scenery replays
  // via pre-recorded executeBundles() with minimal CPU command-encoder overhead!
  staticRoot.updateMatrixWorld(true);
  const staticMeshes = [];
  staticRoot.traverse(o => {
    if (o.isMesh) staticMeshes.push(o);
  });
  if (typeof T.BundleGroup === 'function' && staticMeshes.length > 0) {
    const bundle = new T.BundleGroup();
    bundle.name = 'ARENA_STATIC_RENDER_BUNDLE';
    bundle.static = true;
    for (const m of staticMeshes) {
      // Bake world matrix into local transform directly on flat BundleGroup child
      m.applyMatrix4(m.parent ? m.parent.matrixWorld : new T.Matrix4());
      m.matrixAutoUpdate = false;
      m.updateMatrix();
      bundle.add(m);
    }
    group.remove(staticRoot);
    bundle.matrixAutoUpdate = false;
    bundle.updateMatrix();
    group.add(bundle);
  } else {
    staticRoot.traverse(o => {
      o.matrixAutoUpdate = false;
      o.updateMatrix();
    });
  }

  // =============================================================================================
  await opts.yieldToMenu?.();
  // 5b. Multi-Band 1,400 m Sierra Nevada Foothill & Craggy Granite Peaks Skirt (208x208 warped!)
  // =============================================================================================
  const skirtMesh = (() => {
    const { pos, uvs, indices, ridgeLight } = opts.landscape?.skirt ?? buildSkirtGeometry();
    const geom = new T.BufferGeometry();
    geom.setAttribute('position', new T.BufferAttribute(pos, 3));
    geom.setAttribute('uv', new T.BufferAttribute(uvs, 2));
    geom.setAttribute('aHorizon', new T.BufferAttribute(ridgeLight.cardinal, 4, true));
    geom.setAttribute('aHorizonDiag', new T.BufferAttribute(ridgeLight.diagonal, 4, true));
    geom.setIndex(indices);
    geom.computeVertexNormals();
    geom.computeBoundingSphere();
    track(geom);

    const mat = newMat({ roughness: 0.9, metalness: 0.0 });
    const wp = positionWorld;
    const wxz = vec2(wp.x, wp.z);
    const nG = normalize(normalWorldGeometry);
    const macro = fbm2(wxz.mul(0.011));
    const macro2 = fbm2(wxz.mul(0.028).add(vec2(17.3, -9.4)));
    const detail = noise2(wxz.mul(0.095));
    const slope = float(1.0).sub(nG.y);

    // 1) Wave F2b: World-space procedural ridged Sierra granite crag field (rock ledges, vertical
    //    cliff fissures & diagonal strata) — stays razor sharp at 500–1350 m where textures mip out!
    const alpineZone = smoothstep(92.0, 198.0, wp.y);
    const evalAlpineCrag = (p, yC) => {
      const strikeW = fbm2(p.mul(0.0085).add(vec2(3.1, 7.4)));
      const pWarp = p.add(vec2(strikeW.sub(0.5).mul(46.0), strikeW.sub(0.5).mul(-38.0)));
      // Macro granite arête ribs (~80 m) vs concave glacial couloir troughs
      const r1 = float(1.0).sub(abs(fbm2(pWarp.mul(0.0125).add(vec2(5.1, 13.7))).sub(0.5)).mul(2.0));
      const rib1 = r1.mul(r1);
      // Medium fractured cliff buttresses & steep eroded spurs (~28 m, altitude-sheared downslope)
      const r2 = float(1.0).sub(abs(fbm2(pWarp.mul(0.036).add(vec2(yC.mul(0.014), yC.mul(-0.012)))).sub(0.5)).mul(2.0));
      const rib2 = r2.mul(r2);
      // Diagonal granite strata ledges + vertical rock fracture fissures (~10 m)
      const strata = abs(sin(yC.mul(0.19).add(p.x.mul(0.026)).sub(p.y.mul(0.020)).add(strikeW.mul(5.2))));
      const fissure = abs(noise2(p.mul(0.072).add(vec2(yC.mul(0.032), 4.2))).sub(0.5)).mul(2.0);
      return {
        h: rib1.mul(0.48).add(rib2.mul(0.32)).add(strata.mul(0.12)).add(fissure.mul(0.08)),
        ribMask: clamp(rib1.mul(0.62).add(rib2.mul(0.38)), 0.0, 1.0),
        strata,
        fissure,
      };
    };
    const crag0 = evalAlpineCrag(wxz, wp.y);
    const cragEps = 3.2;
    const cragX = evalAlpineCrag(wxz.add(vec2(cragEps, 0.0)), wp.y).h;
    const cragZ = evalAlpineCrag(wxz.add(vec2(0.0, cragEps)), wp.y).h;
    const cragTex = fbm2(wxz.mul(0.020).add(vec2(5.1, 13.7)));
    const highAlpineRock = smoothstep(82.0, 195.0, wp.y).mul(0.84);
    const rockW = smoothstep(0.14, 0.36, slope.add(crag0.ribMask.mul(0.24)).add(highAlpineRock));
    const talusW = smoothstep(0.09, 0.24, slope).mul(smoothstep(55.0, 185.0, wp.y)).mul(rockW.oneMinus()).mul(0.58);
    const forestW = smoothstep(14.0, 68.0, wp.y.add(macro.sub(0.5).mul(22.0))).mul(0.74)
      .mul(rockW.oneMinus());

    const uvG1 = wxz.div(16.0), uvG2 = wxz.div(48.0).add(vec2(0.37, 0.71));
    const uvF = wxz.div(5.5), uvR = wxz.div(15.0), uvR2 = wxz.div(52.0).add(vec2(0.61, 0.29));
    // Sample Nano Banana 3 seamless 1K PBR sets (Albedo + Multi-Scale Normal + AO/Rough/Depth ORM!)
    const gA = mix(texture(ALPINE.meadow.alb, uvG1).rgb, texture(ALPINE.meadow.alb, uvG2).rgb, macro.mul(0.55));
    const fA = texture(ALPINE.floor.alb, uvF).rgb;
    const rA = mix(texture(ALPINE.granite.alb, uvR).rgb, texture(ALPINE.granite.alb, uvR2).rgb, float(0.46));

    const gO = texture(ALPINE.meadow.orm, uvG1), fO = texture(ALPINE.floor.orm, uvF);
    const rO1 = texture(ALPINE.granite.orm, uvR), rO2 = texture(ALPINE.granite.orm, uvR2);
    const rO = mix(rO1, rO2, float(0.42));
    // Height/Depth channel (`orm.b`) drives sharp geological rock-crag ledges & crisp meadow-to-duff transitions!
    const rockDepth = rO.b;
    const floorDepth = fO.b;
    const meadowDepth = gO.b;

    // 2) Rich Organic Woodland Floor: sunlit golden-olive meadows, pine-needle/cone/moss forest duff,
    //    and sinuous eroded Sierra red-earth/gravel game trails & creek swales winding up the clearings!
    const meadowGold = mix(vec3(0.76, 0.84, 0.56), vec3(1.04, 0.90, 0.54), smoothstep(0.28, 0.76, macro));
    const mossHollow = vec3(0.54, 0.74, 0.42);
    const grassCol = gA.mul(mix(meadowGold, mossHollow, smoothstep(0.60, 0.85, macro2).mul(0.45)))
      .mul(float(0.86).add(detail.mul(0.24)));
    const darkDuffCol = fA.mul(vec3(0.76, 0.72, 0.64)).mul(float(0.82).add(detail.mul(0.28)));
    // Organic winding red-earth foothill game trails & eroded gravel gullies (only on lower foothill slopes!)
    const trailWave = abs(fbm2(wxz.mul(0.017).add(vec2(3.7, 9.2))).sub(0.5));
    const trailMask = float(1.0).sub(smoothstep(0.012, 0.046, trailWave))
      .mul(float(1.0).sub(smoothstep(45.0, 125.0, wp.y)))
      .mul(rockW.oneMinus());
    const redEarthTrail = fA.mul(vec3(0.88, 0.64, 0.42)).mul(float(0.82).add(detail.mul(0.28)));

    const canopyShadeN = fbm2(wxz.mul(0.036).add(vec2(11.3, 4.7)));
    const woodlandFloorAO = mix(float(0.96), mix(float(0.54), float(0.96), smoothstep(0.28, 0.72, canopyShadeN)), forestW);

    // Depth/Height-modulated material blends (sharp rock fractures & grass clumps instead of soft airbrush fades!)
    const duffBlend = clamp(forestW.mul(0.86).add(floorDepth.sub(meadowDepth).mul(0.26).mul(forestW)), 0.0, 0.88);
    const rockBlend = clamp(rockW.add(rockDepth.sub(0.45).mul(0.34).mul(smoothstep(0.06, 0.88, rockW))), 0.0, 1.0);

    // Combine PBR normal maps + high-frequency world-space ridged granite crag normal perturbation!
    const gN = texture(ALPINE.meadow.nrm, uvG1).xy.mul(2.0).sub(1.0);
    const fN = texture(ALPINE.floor.nrm, uvF).xy.mul(2.0).sub(1.0);
    const rN1 = texture(ALPINE.granite.nrm, uvR).xy.mul(2.0).sub(1.0);
    const rN2 = texture(ALPINE.granite.nrm, uvR2).xy.mul(2.0).sub(1.0);
    const rN = rN1.mul(0.62).add(rN2.mul(0.58));
    const cragBoost = rockBlend.mul(alpineZone.mul(0.85).add(0.15));
    const procCragNx = cragX.sub(crag0.h).mul(-3.25).mul(cragBoost);
    const procCragNz = cragZ.sub(crag0.h).mul(-3.25).mul(cragBoost);
    const nDet = mix(mix(gN, fN, duffBlend), rN, rockBlend).mul(mix(float(0.82), float(1.40), rockBlend));
    const nW0 = perturbWorldNormalRNM(nDet.x.add(procCragNx), nDet.y.negate().add(procCragNz), nG);
    const peakCamDist = length(wp.sub(cameraPosition));

    // Fine weathering is already present in the granite normal map. Beyond
    // the treeline, keep the larger chiseled facets and suppress subpixel glints.
    const fineFade = smoothstep(220, 930, peakCamDist).oneMinus();
    const nW = normalize(mix(nG, nW0, fineFade.mul(0.38).add(0.62)));

    const ridge = ridgeLightNode(TSL, normalize(uSunDir));
    const skyView = float(1).sub(ridge.y);
    const direct = ridge.x;
    const shelter = direct.oneMinus().mul(uDaylight)
      .mul(float(1).sub((cloudUniforms?.uCloudDarkness ?? float(0)).mul(0.78)));
    const ysCliff = wp.y.add(macro.sub(0.5).mul(9.0)).add(wp.x.add(wp.z).mul(0.015));
    const bedA = fbm2(vec2(float(0.31), ysCliff.mul(0.022)));
    const bedB = noise2(vec2(float(0.67), ysCliff.mul(0.056)));
    const seamCliff = abs(fract(ysCliff.div(3.8).add(detail.mul(0.32))).sub(0.5));
    const steepCliff = float(1.0).sub(pow(max(abs(nG.y), float(1e-4)), float(4.0)));
    const seamDistFade = smoothstep(520.0, 1280.0, peakCamDist).oneMinus().mul(0.55).add(0.45);
    const seamDark = smoothstep(0.018, 0.082, seamCliff).oneMinus().mul(0.36).mul(steepCliff).mul(seamDistFade);

    const wSideX = pow(max(abs(nG.x), float(1e-4)), float(4.0));
    const wSideZ = pow(max(abs(nG.z), float(1e-4)), float(4.0));
    const sideMix = wSideX.div(wSideX.add(wSideZ).add(1e-4));
    const streakField = mix(
      fbm2(vec2(wp.x.mul(0.052), wp.y.mul(0.0065))),
      fbm2(vec2(wp.z.mul(0.052), wp.y.mul(0.0065))),
      sideMix,
    );
    const streakIron = streakField.mul(.64).add(bedB.mul(.36));
    const runoffDark = smoothstep(0.48, 0.74, streakField).mul(0.42).mul(steepCliff);
    const mineralStreak = smoothstep(0.54, 0.78, streakIron).mul(0.28).mul(steepCliff);

    const pitMod = mix(1, rockDepth.mul(.42).add(.79), fineFade);

    const fissureCrevice = smoothstep(0.08, 0.42, crag0.fissure);
    const graniteFacetTone = smoothstep(0.16, 0.84, rockDepth.mul(0.36).add(crag0.ribMask.mul(0.34)).add(crag0.strata.mul(0.30)));
    const graniteShadowSlate = vec3(0.255, 0.285, 0.345);
    const graniteWarmGrey = vec3(0.75, 0.68, 0.58);
    let strataRockTone = mix(graniteShadowSlate, graniteWarmGrey, graniteFacetTone);
    strataRockTone = mix(strataRockTone, vec3(0.64, 0.60, 0.54), smoothstep(0.48, 0.68, bedA).mul(0.36));
    strataRockTone = mix(strataRockTone, vec3(0.25, 0.26, 0.30), smoothstep(0.52, 0.72, bedB).mul(0.32));
    strataRockTone = mix(strataRockTone, vec3(0.36, 0.24, 0.15), mineralStreak);
    const alpineGranite = rA
      .mul(strataRockTone)
      .mul(mix(float(0.56), float(1.10), fissureCrevice))
      .mul(float(1.0).sub(seamDark))
      .mul(float(1.0).sub(runoffDark))
      .mul(pitMod)
      .mul(float(0.86).add(detail.mul(0.28)));
    const talusScree = rA.mul(vec3(0.56, 0.53, 0.47)).mul(float(0.82).add(detail.mul(0.28)));

    let floorCol = mix(grassCol, darkDuffCol, duffBlend);
    floorCol = mix(floorCol, redEarthTrail, trailMask.mul(0.68));
    floorCol = mix(floorCol, talusScree, talusW);
    let col = mix(floorCol, alpineGranite, rockBlend);

    let rough = mix(mix(gO.g, fO.g, duffBlend), clamp(rO.g.mul(0.85).add(0.12), 0.78, 0.96), rockBlend);
    const ao = mix(mix(gO.r, fO.r, duffBlend), rO.r, rockBlend);

    const wet = applyWet(col.mul(ao.mul(0.42).add(0.58)), rough, float(1.0).sub(rockBlend.mul(0.4)));
    col = wet.col; rough = wet.rough;

    // 3) Wave F2b (Iter 4): Crisp White Wind-Swept Sierra Snow Couloirs, Cirques & Glacial Streaks!
    //    Snow packs into concave alpine gullies & sweeps down high cirques while dark granite ribs slice through!
    const effSlope = max(slope, float(1.0).sub(nW.y));
    const gullyConcave = smoothstep(0.16, 0.72, float(1.0).sub(crag0.ribMask));
    const chuteNoise = abs(fbm2(wxz.mul(0.022).add(vec2(wp.y.mul(0.018), wp.y.mul(-0.014)))).sub(0.5)).mul(2.0);
    const windStreak = smoothstep(0.10, 0.42, chuteNoise).oneMinus().mul(gullyConcave);
    const snowLineNoise = cragTex.sub(0.5).mul(54.0).add(macro2.sub(0.5).mul(32.0)).add(rockDepth.sub(0.5).mul(34.0));
    const alpineElevW = smoothstep(183.0, 262.0, wp.y.add(snowLineNoise));
    const shelfSlopeHold = smoothstep(0.14, 0.38, effSlope).oneMinus();
    const areteRockCut = smoothstep(0.36, 0.66, crag0.ribMask).oneMinus();
    const shelfSnow = alpineElevW.mul(shelfSlopeHold).mul(areteRockCut);
    const couloirSnow = smoothstep(153.0, 238.0, wp.y.add(snowLineNoise))
      .mul(clamp(gullyConcave.mul(0.85).add(windStreak.mul(0.65)), 0.0, 1.0))
      .mul(smoothstep(0.20, 0.42, slope).oneMinus())
      .mul(smoothstep(0.26, 0.48, effSlope).oneMinus());
    const highCirqueStreak = smoothstep(175.0, 256.0, wp.y.add(snowLineNoise.mul(0.85)))
      .mul(windStreak)
      .mul(areteRockCut)
      .mul(smoothstep(0.28, 0.52, effSlope).oneMinus());
    const rawAlpineSnow = max(shelfSnow, max(couloirSnow.mul(0.98), highCirqueStreak.mul(0.92)));
    // Break thin drift edges around exposed rock and snowmelt channels.
    // These signals already feed the crag normal and rock colour.
    const exposed = crag0.fissure.mul(.34).add(crag0.strata.mul(.14)).add(detail.mul(.48));
    const alpineSnowCap = smoothstep(.08, .82, rawAlpineSnow.add(exposed.sub(.46).mul(.8)))
      .mul(smoothstep(.0, .28, rawAlpineSnow)).mul(.87);
    const dynSnow = smoothstep(0.1, 0.9, clamp(uSnowCover, 0.0, 1.0).mul(nG.y).add(detail.sub(0.5).mul(0.3)));
    const totalSnow = clamp(max(alpineSnowCap, dynSnow), 0.0, 0.97);

    // The standard BRDF already illuminates snow and granite. Keep their
    // reflectance independent of the sun so skylight can fill shaded gullies.
    const packedSnow = vec3(.68, .72, .78).mul(cragTex.mul(.26).add(.74));
    col = mix(col, packedSnow, totalSnow);
    rough = mix(rough, float(0.74), totalSnow);
    const shadowTint = mix(vec3(1), vec3(.36, .46, .59), shelter);
    mat.colorNode = col.mul(cloudShade(wxz)).mul(shadowTint);
    mat.aoNode = skyView.mul(woodlandFloorAO);
    // Last sunlight warms exposed summits while the valley floor cools.
    const afternoon = smoothstep(.05, .36, uSunDir.y).oneMinus().mul(uDaylight);
    const sunColor = cloudUniforms?.uSunColor ?? vec3(1, .7, .4);
    const glancing = smoothstep(.05, .65, dot(nG, uSunDir));
    const glow = afternoon.mul(direct).mul(glancing).mul(alpineZone);
    // Ridge transfer already includes projected solid angle and donor
    // incidence. Approximate the distant donor albedo by altitude and
    // seasonal snow. The local surface still supplies receiver albedo.
    const granite = mix(vec3(.14, .16, .09), vec3(.32, .29, .25), alpineZone);
    const donor = mix(granite, vec3(.74, .79, .84), max(dynSnow, alpineElevW.mul(.54)));
    const sunReach = cloudUniforms?.uSunCloudTrans ?? float(1);
    const bounce = donor.mul(ridge.z).mul(sunReach).mul(uDaylight)
      .mul(float(1).sub((cloudUniforms?.uCloudDarkness ?? float(0)).mul(.92)));
    mat.emissiveNode = col.mul(sunColor).mul(bounce.add(glow.mul(.48)));
    // Soften the snow normal over settled drifts.
    const surfaceNormal = normalize(mix(nW, nG, totalSnow.mul(.62)));
    // Suppress distant sun glitter on duff while keeping wet rock facets.
    mat.roughnessNode = max(rough, smoothstep(48,160,peakCamDist).mul(rockBlend.mul(-.17).add(.58)));
    mat.metalnessNode = float(0.0);
    mat.normalNode = transformNormalToView(surfaceNormal);

    const mesh = new T.Mesh(geom, mat);
    mesh.name = 'ARENA_FOOTHILL_SKIRT';
    mesh.renderOrder = 20;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    return mesh;
  })();
  group.add(skirtMesh);

  // =============================================================================================
  await opts.yieldToMenu?.();
  // 5c. Grass/brush verge right outside the barrier toe (1 InstancedMesh)
  // =============================================================================================
  const vergeMesh = (() => {
    const b = new GeoBuilder({ color: 3 });
    const rand = mulberry32(0x9e55);
    const blades = 5;
    for (let k = 0; k < blades; k++) {
      const ang = (k / blades) * Math.PI * 2 + rand() * 0.6;
      const lean = 0.25 + rand() * 0.35;
      const h = 0.75 + rand() * 0.35;
      const w0 = 0.055 + rand() * 0.03;
      const dx = Math.cos(ang), dz = Math.sin(ang);
      const sx = -dz, sz = dx;
      const segs = 3;
      for (let sgi = 0; sgi < segs; sgi++) {
        const t0 = sgi / segs, t1 = (sgi + 1) / segs;
        const ptAt = t => {
          const bend = lean * t * t;
          return [dx * bend + dx * 0.04, h * t, dz * bend + dz * 0.04];
        };
        const wAt = t => w0 * (1 - t * 0.92);
        const p0 = ptAt(t0), p1 = ptAt(t1);
        const n = norm3([dx * 0.4, 1.0, dz * 0.4]); // soft up-biased normals read like a clump, not cards
        const tip = c => [0.30 + 0.25 * c, 0.30 + 0.20 * c, 0.12 + 0.08 * c];
        const v = (p, t, sgn) => ({ p: [p[0] + sx * wAt(t) * sgn, p[1], p[2] + sz * wAt(t) * sgn], n, uv: [sgn > 0 ? 1 : 0, t], ex: { color: tip(t) } });
        b.quad(v(p0, t0, -1), v(p0, t0, 1), v(p1, t1, 1), v(p1, t1, -1), n);
      }
    }
    const geom = track(b.toGeometry(T));

    const rows = [12.15, 13.0];
    const spots = [];
    for (const d of rows) {
      for (const p of sampleOvalRing(d, 1.40)) {
        const j = (rand() - 0.5) * 0.45;
        spots.push({ x: p.x + p.nx * j + p.tx * (rand() - 0.5) * 0.5, y: p.y + p.ny * j + p.ty * (rand() - 0.5) * 0.5, infield: false });
      }
    }
    // (Infield meadow grass is now driven by the dense 3-ring reactive GPU turf field `infieldGrass` below!)
    const mat = newMat({ roughness: 0.88, metalness: 0.0, side: T.DoubleSide });
    // Gentle wind sway scaled by blade height^2 (roots stay planted).
    // r187 applies the instance matrix before positionNode, so positionLocal here is already
    // group space (== world, group is identity). Blade height comes from uv.y (0 root .. 1 tip).
    const hN = uv().y;
    const vWind = evalOrganicWind(vec2(positionLocal.x, positionLocal.z), uTime, uWindStrength, {
      baseAmp: 0.092,
      gustScale: 0.052,
      gustSpeed: 0.26,
      swayFreq: 0.78,
      flutterAmp: 0.016,
      flutterFreq: 2.8,
    }).mul(hN.mul(hN));
    mat.positionNode = positionLocal.add(vec3(vWind.x, float(0.0), vWind.y));
    const wxz = vec2(positionWorld.x, positionWorld.z);
    const vCol = attribute('color', 'vec3');
    const dry = smoothstep(0.35, 0.7, noise2(wxz.mul(0.15)));
    let col = mix(vCol.mul(vec3(0.86, 1.24, 0.74)), vCol.mul(vec3(1.18, 1.18, 0.72)), dry);
    const wet = applyWet(col, float(0.88), 0.6);
    const snow = clamp(uSnowCover, 0.0, 1.0).mul(hN).mul(0.8);
    mat.colorNode = mix(wet.col, SNOW_COL, snow).mul(cloudShade(wxz));
    mat.roughnessNode = wet.rough;

    const mesh = new T.InstancedMesh(geom, mat, spots.length);
    for (let i = 0; i < spots.length; i++) {
      const s = spots[i];
      dummy.position.set(s.x, groundZBlender(s.x, s.y) - 0.04, -s.y);
      dummy.rotation.set(0, rand() * Math.PI * 2, 0);
      const sc = s.infield ? (0.34 + rand() * 0.44) : (0.45 + rand() * 0.55);
      dummy.scale.set(sc * (0.95 + rand() * 0.35), sc * (s.infield ? 0.72 : 1.0), sc * (0.95 + rand() * 0.35));
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    mesh.name = 'ARENA_FENCE_VERGE';
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    return mesh;
  })();
  group.add(vergeMesh);

  // =============================================================================================
  // 5c-bis-0. Wave F6a: Warm Dusty Golden-Olive Infield Meadow Ground Underlay (1 draw call!)
  // Blends the infield soil base to warm sunlit California meadow olive-tan & dusty straw thatch
  // (fading cleanly out at track verge, tarmac, sand wash, pond, mud hollow & live tire tear-outs!)
  // =============================================================================================
  const infieldMeadowUnderlay = (() => {
    const NX = 52, NY = 22;
    const minX = -75.0, maxX = 75.0, minY = -23.0, maxY = 23.0;
    const vNX = NX + 1, vNY = NY + 1;
    const pos = new Float32Array(vNX * vNY * 3);
    const nrm = new Float32Array(vNX * vNY * 3);
    const uvs = new Float32Array(vNX * vNY * 2);
    const inside = new Uint8Array(vNX * vNY);
    for (let j = 0; j < vNY; j++) {
      const by = minY + (j / NY) * (maxY - minY);
      for (let i = 0; i < vNX; i++) {
        const bx = minX + (i / NX) * (maxX - minX);
        const k = j * vNX + i;
        const gz = groundZBlender(bx, by) + 0.008;
        pos[k * 3 + 0] = bx;
        pos[k * 3 + 1] = gz;
        pos[k * 3 + 2] = -by;
        nrm[k * 3 + 0] = 0; nrm[k * 3 + 1] = 1; nrm[k * 3 + 2] = 0;
        uvs[k * 2 + 0] = (bx - minX) / (maxX - minX);
        uvs[k * 2 + 1] = (by - minY) / (maxY - minY);
        if (ovalSignedOffset(bx, by) < -7.2) inside[k] = 1;
      }
    }
    const idx = [];
    for (let j = 0; j < NY; j++) {
      for (let i = 0; i < NX; i++) {
        const a = j * vNX + i, b = a + 1, c = a + vNX, d = c + 1;
        if (!inside[a] && !inside[b] && !inside[c] && !inside[d]) continue;
        // +X right, -by forward -> CCW from above (+Y) is (a, b, d) and (a, d, c)
        idx.push(a, b, d, a, d, c);
      }
    }
    const geom = new T.BufferGeometry();
    geom.setAttribute('position', new T.BufferAttribute(pos, 3));
    geom.setAttribute('normal', new T.BufferAttribute(nrm, 3));
    geom.setAttribute('uv', new T.BufferAttribute(uvs, 2));
    geom.setIndex(idx);
    geom.computeBoundingSphere();
    track(geom);

    const mat = newMat({
      roughness: 0.94,
      metalness: 0.0,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      envMapIntensity: 0.14,
    });
    mat.name = 'ARENA_INFIELD_MEADOW_UNDERLAY_TSL';

    const { exp: tExpU } = TSL;
    if (opts.sampleGroundHeight) {
      const vx = positionLocal.x, vz = positionLocal.z;
      mat.positionNode = vec3(vx, opts.sampleGroundHeight(vx, vz).add(0.008), vz);
    }

    const wp = positionWorld;
    const wx = wp.x, wz = wp.z, by = wz.negate();
    const wxz = vec2(wx, wz);

    // Exact analytical infield mask matching terrain-height.mjs
    const cxC = clamp(wx, float(-OVAL_HALF_STRAIGHT), float(OVAL_HALF_STRAIGHT));
    const ovalOff = length(vec2(wx.sub(cxC), by)).sub(float(OVAL_TURN_R));
    const edgeNoise = fbm2(wxz.mul(0.22)).sub(0.5).mul(1.1);
    const inInfield = smoothstep(-10.4, -8.35, ovalOff.add(edgeNoise)).oneMinus();

    const q1 = max(abs(vec2(wx.add(4.0), by.add(15.1))).sub(vec2(13.1, 4.9)), vec2(0.0, 0.0));
    const dMainU = length(q1).sub(2.4);
    const q2 = max(abs(vec2(wx.sub(15.5), by.add(19.2))).sub(vec2(5.7, 1.6)), vec2(0.0, 0.0));
    const dEastU = length(q2).sub(1.8);
    const tarmRimN = fbm2(wxz.mul(0.55).add(vec2(-4.1, 8.7))).sub(0.5);
    const tarm1 = smoothstep(-0.35, 0.85, dMainU.add(tarmRimN.mul(1.15))).oneMinus();
    const tarm2 = smoothstep(-0.85, 0.55, dEastU.add(tarmRimN.mul(1.35))).oneMinus();
    const tarmExcl = float(1.0).sub(max(tarm1, tarm2));

    const swR = length(vec2(wx.add(14.0).div(10.8), by.sub(11.5).div(6.6)));
    const sandExcl = smoothstep(0.76, 1.18, swR);

    const mhR2 = wx.add(32.0).div(9.2).mul(wx.add(32.0).div(9.2)).add(by.div(6.6).mul(by.div(6.6)));
    const mudExcl = float(1.0).sub(tExpU(mhR2.negate()).mul(0.92));

    const pondR = length(vec2(wx.sub(float(CENTER_POND_X)).div(float(CENTER_POND_RX * 1.18)), by.sub(float(CENTER_POND_Y)).div(float(CENTER_POND_RY * 1.18))));
    const pondExcl = smoothstep(0.88, 1.24, pondR);

    // Fade cleanly where tires rip open bare subsoil
    let tearKeep = float(1.0);
    if (opts.sampleTurfTear) {
      tearKeep = smoothstep(0.14, 0.54, opts.sampleTurfTear(wxz)).oneMinus();
    }

    const mMacro = fbm2(wxz.mul(0.068).add(vec2(4.2, -1.8)));
    const mMicro = fbm2(wxz.mul(0.24).add(vec2(-7.1, 9.3)));
    const mTexA = texture(ALPINE.meadow.alb, wxz.div(8.5)).rgb;
    const mTexB = texture(ALPINE.meadow.alb, wxz.div(22.0).add(vec2(0.41, 0.67))).rgb;
    const mTex = mix(mTexA, mTexB, mMacro.mul(0.55));
    // Bright sunlit California golden-olive meadow floor (+22% warmer/brighter so midday infield glows!)
    const oliveFloor = vec3(0.295, 0.280, 0.106);
    const strawFloor = vec3(0.475, 0.378, 0.138);
    const dustyEarth = vec3(0.335, 0.248, 0.132);
    const bareDustMask = smoothstep(0.26, 0.56, mMacro.mul(0.65).add(mMicro.mul(0.35))).oneMinus();
    const vergeDust = smoothstep(-11.2, -8.8, ovalOff).mul(0.55);
    const pondSedgeHalo = smoothstep(1.05, 1.85, pondR).oneMinus().mul(0.68);
    const tarmacShoulder = smoothstep(0.18, 0.92, tarmExcl).oneMinus().mul(smoothstep(0.02, 0.25, tarmExcl)).mul(0.62);
    let baseCol = mix(oliveFloor, strawFloor, smoothstep(0.28, 0.78, mMacro));
    baseCol = mix(baseCol, vec3(0.155, 0.225, 0.088), pondSedgeHalo);
    baseCol = mix(baseCol, dustyEarth, clamp(bareDustMask.mul(0.75).add(vergeDust).add(tarmacShoulder), 0.0, 0.88));
    // Blend procedural meadow albedo texture detail so the floor never looks flat
    const floorCol = baseCol.mul(mTex.mul(1.35).add(vec3(0.38, 0.36, 0.28)));
    const wet = applyWet(floorCol, float(0.93), 0.58);
    const snow = clamp(uSnowCover, 0.0, 1.0).mul(0.75);
    mat.colorNode = mix(wet.col, SNOW_COL, snow).mul(cloudShade(wxz));
    mat.roughnessNode = mix(wet.rough, float(0.72), snow);
    mat.metalnessNode = float(0.0);

    const patchOpacity = mix(float(0.62), float(0.84), smoothstep(0.20, 0.78, mMacro.mul(0.6).add(mMicro.mul(0.4))));
    mat.opacityNode = inInfield.mul(tarmExcl).mul(sandExcl).mul(mudExcl).mul(pondExcl).mul(tearKeep).mul(patchOpacity);

    const mesh = new T.Mesh(geom, mat);
    mesh.name = 'ARENA_INFIELD_MEADOW_UNDERLAY';
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    return mesh;
  })();
  group.add(infieldMeadowUnderlay);

  // =============================================================================================
  // 5c-ter. Wave F6a Interactive California Wild Meadow Blade Ring (1 draw call, <0.22 ms!)
  // Directly samples `opts.samplePersist(wx, wz)` (`persistTex`) in vertex shader so slender golden-olive
  // meadow blades bend along wheel heading `(dirX, dirY)` and tear open wherever tires expose dark loam!
  // =============================================================================================
  const grassShells = null;
  const infieldGrass = (() => {
    const GRID_N = 80;
    const STEP_M = 0.44;
    const HALF_N = (GRID_N - 1) * 0.5;
    const COUNT = GRID_N * GRID_N;

    // 4 slender gracefully arching California wild-meadow blades per tuft (12 tris/tuft = 76,800 tris max, 1 draw!)
    // Wider interlocking clump radius (0.19 m) merges adjacent cells seamlessly into a flowing meadow!
    const pos = [];
    const nrm = [];
    const uvs = [];
    const idx = [];
    const bRand = mulberry32(0xCA11F02A);
    let vOff = 0;
    for (let b = 0; b < 4; b++) {
      const ang = (b / 4) * Math.PI * 2 + (bRand() - 0.5) * 0.72;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const tx = -sa, tz = ca; // blade width tangent
      const offR = 0.04 + bRand() * 0.15;
      const ox = ca * offR, oz = sa * offR;
      const h = 0.25 + (b % 2) * 0.08 + bRand() * 0.18;
      const w0 = 0.0125 + bRand() * 0.0035, w1 = 0.0064 + bRand() * 0.0022;
      const lean1 = h * (0.18 + bRand() * 0.12);
      const lean2 = h * (0.48 + bRand() * 0.24);
      // Row 0 (root y=-0.015), Row 1 (mid y=0.52*h), Tip (y=h)
      pos.push(
        ox - tx * w0, -0.015, oz - tz * w0,
        ox + tx * w0, -0.015, oz + tz * w0,
        ox + ca * lean1 - tx * w1, h * 0.54, oz + sa * lean1 - tz * w1,
        ox + ca * lean1 + tx * w1, h * 0.54, oz + sa * lean1 + tz * w1,
        ox + ca * lean2, h, oz + sa * lean2,
      );
      for (let k = 0; k < 5; k++) nrm.push(0, 1, 0);
      uvs.push(0, 0, 1, 0, 0, 0.54, 1, 0.54, 0.5, 1.0);
      idx.push(
        vOff, vOff + 1, vOff + 3,
        vOff, vOff + 3, vOff + 2,
        vOff + 2, vOff + 3, vOff + 4,
      );
      vOff += 5;
    }
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new T.Float32BufferAttribute(nrm, 3));
    g.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
    g.setIndex(idx);
    track(g);

    const uGrassCenter = uniform(new T.Vector2(0.0, 0.0));
    const m = new T.MeshPhysicalNodeMaterial({
      roughness: 0.88,
      metalness: 0.0,
      specularIntensity: 0.05,
      side: T.DoubleSide,
      envMapIntensity: 0.16,
    });
    m.name = 'PLACERVILLE_INTERACTIVE_GRASS_RING';
    track(m);

    const { cos: tCos, exp: tExp, instanceIndex, vec4: tVec4 } = TSL;
    const h21 = (p) => fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453));
    const idxF = float(instanceIndex);
    const ix = mod(idxF, float(GRID_N)).sub(float(HALF_N));
    const iz = floor(idxF.div(float(GRID_N))).sub(float(HALF_N));
    const baseCell = floor(uGrassCenter.div(float(STEP_M)).add(0.5)).add(vec2(ix, iz));
    const r1 = h21(baseCell);
    const r2 = h21(baseCell.add(vec2(19.3, 47.7)));
    const r3 = h21(baseCell.add(vec2(73.1, 11.9)));
    const wx = baseCell.x.mul(float(STEP_M)).add(r1.sub(0.5).mul(float(STEP_M * 0.96)));
    const wz = baseCell.y.mul(float(STEP_M)).add(r2.sub(0.5).mul(float(STEP_M * 0.96)));
    const by = wz.negate();

    // Pure ALU 4-surface infield grass mask with ragged organic tarmac & track-verge feathering!
    const cxC = clamp(wx, float(-OVAL_HALF_STRAIGHT), float(OVAL_HALF_STRAIGHT));
    const ovalOff = length(vec2(wx.sub(cxC), by)).sub(float(OVAL_TURN_R));
    const rimEdgeNoise = fbm2(vec2(wx, wz).mul(0.55).add(vec2(6.4, -3.9))).sub(0.5);
    const inInfield = smoothstep(-9.6, -8.25, ovalOff.add(rimEdgeNoise.mul(0.95))).oneMinus();
    const vergeTaper = mix(float(0.48), float(1.0), smoothstep(-10.4, -8.45, ovalOff.add(rimEdgeNoise.mul(0.75))).oneMinus());
    // Exact rounded-box Tarmac Paddock exclusion with ragged sparse tufts creeping onto the crumbling tarmac perimeter!
    const q1 = max(abs(vec2(wx.add(4.0), by.add(15.1))).sub(vec2(13.1, 4.9)), vec2(0.0, 0.0));
    const dMainT = length(q1).sub(2.4);
    const q2 = max(abs(vec2(wx.sub(15.5), by.add(19.2))).sub(vec2(5.7, 1.6)), vec2(0.0, 0.0));
    const dEastT = length(q2).sub(1.8);
    const tarmRimNoise = fbm2(vec2(wx, wz).mul(0.62).add(vec2(-4.1, 8.7))).sub(0.5);
    const tarm1 = smoothstep(-0.45, 0.65, dMainT.add(tarmRimNoise.mul(1.25))).oneMinus();
    const tarm2 = smoothstep(-0.95, 0.45, dEastT.add(tarmRimNoise.mul(1.45))).oneMinus();
    const tarmExcl = float(1.0).sub(max(tarm1, tarm2));
    // North-west sand wash exclusion (exact mirror of `sandWashMask`)
    const swR = length(vec2(wx.add(14.0).div(10.5), by.sub(11.5).div(6.8)));
    const sandExcl = smoothstep(0.75, 1.15, swR);
    // West mud hollow & east center pond exclusions
    const mhR2 = wx.add(32.0).div(9.0).mul(wx.add(32.0).div(9.0)).add(by.div(6.5).mul(by.div(6.5)));
    const mudExcl = float(1.0).sub(tExp(mhR2.negate()).mul(0.88));
    const pondR = length(vec2(wx.sub(float(CENTER_POND_X)).div(float(CENTER_POND_RX * 1.15)), by.sub(float(CENTER_POND_Y)).div(float(CENTER_POND_RY * 1.15))));
    const pondExcl = smoothstep(0.88, 1.16, pondR);
    const habitat = meadowNode(TSL,wx,wz);
    const islandMask = smoothstep(.13,.47,habitat.add(r2.sub(.5).mul(.15)));
    const driftWave = habitat.mul(.74).add(noise2(vec2(wx,wz).mul(.76)).mul(.26));
    // Keep both tyre paths through the service lane readable up close.
    const lane = abs(abs(wz.sub(sin(wx.mul(.070)).mul(3.4)).sub(10.6)).sub(.82));
    const laneClear = mix(smoothstep(.14,.50,lane),float(1),smoothstep(35,51,abs(wx)));
    const ringDist = length(vec2(wx, wz).sub(uGrassCenter));
    const ringFade = smoothstep(13.8, 17.6, ringDist).oneMinus();

    // Direct PersistTex coupling: bend along tire heading & collapse cleanly where turf is torn!
    const pers = opts.samplePersist ? opts.samplePersist(wx, wz) : tVec4(0.0, 0.0, 0.0, 0.0);
    const tearRaw = clamp(max(pers.y, max(float(0.0), pers.x.negate()).mul(8.5)), 0.0, 1.0);
    const bendFactor = smoothstep(0.04, 0.42, tearRaw);
    const survive = smoothstep(0.46, 0.80, tearRaw).oneMinus();
    const hScale = inInfield.mul(vergeTaper).mul(tarmExcl).mul(sandExcl).mul(mudExcl).mul(pondExcl).mul(islandMask).mul(ringFade).mul(survive).mul(laneClear)
      .mul(mix(float(.36), float(1.55), driftWave.mul(.76).add(r3.mul(.24))));

    // Per-tuft random yaw + organic Sierra breeze + tire wheel-heading bend-down!
    const yaw = r1.mul(6.283185);
    const cy = tCos(yaw), sy = sin(yaw);
    const lp = positionLocal;
    const tipT = uv().y;
    const flex = tipT.mul(tipT);
    const rotX = lp.x.mul(cy).sub(lp.z.mul(sy));
    const rotZ = lp.x.mul(sy).add(lp.z.mul(cy));
    const gust = sin(wx.mul(.094).add(wz.mul(.048)).sub(uTreeWind.z))
      .mul(.34).add(.78).add(sin(wx.mul(.71).sub(wz.mul(.62)).sub(uTreeWind.w.mul(3))).mul(.16));
    const wind = uTreeWind.xy.mul(.013).mul(flex).mul(gust).mul(hScale);
    const dirLen = length(vec2(pers.z, pers.w));
    const pushDirX = mix(cy, pers.z.div(max(float(0.001), dirLen)), smoothstep(0.05, 0.20, dirLen));
    const pushDirZ = mix(sy, pers.w.negate().div(max(float(0.001), dirLen)), smoothstep(0.05, 0.20, dirLen));
    const bendPush = bendFactor.mul(flex).mul(0.22);
    const bendDrop = bendFactor.mul(flex).mul(0.16);
    const baseY = opts.sampleGroundHeight ? opts.sampleGroundHeight(wx, wz) : float(0.0);
    const px = wx.add(rotX.mul(clamp(hScale.mul(1.18), 0.0, 1.48))).add(wind.x).add(pushDirX.mul(bendPush));
    const py = baseY.add(lp.y.mul(hScale)).sub(bendDrop.mul(hScale));
    const pz = wz.add(rotZ.mul(clamp(hScale.mul(1.18), 0.0, 1.48))).add(wind.y).add(pushDirZ.mul(bendPush));
    // Collapse dead/excluded instances strictly below ground with 0 area
    const alive = smoothstep(0.02, 0.06, hScale);
    m.positionNode = mix(vec3(wx, float(-25.0), wz), vec3(px, py, pz), alive);

    const wp = positionWorld;
    // Wave F6a (Iter 4) + Smart Forest v2: Luminous sunlit California wild meadow — emerald sedge near spring pond,
    // warm olive mids (#6a7e34) & golden straw tips (#d8c268) across sun-cured dry meadow!
    const macroGold = fbm2(vec2(wp.x, wp.z).mul(0.075).add(vec2(2.3, 8.1)));
    const cellVar = varying(habitat.mul(.54).add(r3.mul(.46)));
    const pondFragR = length(vec2(wp.x.sub(float(CENTER_POND_X)).div(float(CENTER_POND_RX * 1.15)), wp.z.negate().sub(float(CENTER_POND_Y)).div(float(CENTER_POND_RY * 1.15))));
    const pondLush = smoothstep(1.00, 1.72, pondFragR).oneMinus();
    const rootCol = mix(vec3(0.059, 0.064, 0.019), vec3(0.036, 0.078, 0.024), pondLush.mul(0.75));
    const midCol = mix(
      mix(vec3(0.117, 0.162, 0.043), vec3(0.273, 0.224, 0.089), smoothstep(0.24, 0.78, macroGold)),
      vec3(0.092, 0.212, 0.058),
      pondLush.mul(0.72),
    );
    const tipCol = mix(
      mix(vec3(0.276, 0.282, 0.083), vec3(0.745, 0.575, 0.275), smoothstep(0.20, 0.80, macroGold.mul(0.62).add(cellVar.mul(0.38)))),
      vec3(0.225, 0.365, 0.098),
      pondLush.mul(0.62),
    );
    const bladeGrad = mix(mix(rootCol, midCol, smoothstep(0.0, 0.52, tipT)), tipCol, smoothstep(0.34, 0.95, tipT));
    const vein = smoothstep(.0,.55,abs(uv().x.sub(.5))).mul(.18).add(.88);
    const baseCol = bladeGrad.mul(vein).mul(mix(float(0.78), float(1.09), tipT))
      .mul(mix(float(0.65), float(1.15), cellVar));
    const wet = applyWet(baseCol, float(0.88), 0.55);
    const snow = clamp(uSnowCover, 0.0, 1.0).mul(0.70);
    m.colorNode = mix(wet.col, SNOW_COL, snow).mul(cloudShade(vec2(wp.x, wp.z)));
    m.roughnessNode = wet.rough;
    m.normalNode = transformNormalToView(vec3(0.0, 1.0, 0.0));
    const vDir = normalize(cameraPosition.sub(wp));
    const backLit = pow(max(float(1e-4), clamp(dot(vDir.negate(), normalize(uSunDir)), 0.0, 1.0)), 2.4);
    m.emissiveNode = baseCol.mul(vec3(1.22, 0.98, 0.38)).mul(backLit.mul(0.42).add(0.075)).mul(tipT).mul(uDaylight);

    const mesh = new T.InstancedMesh(g, m, COUNT);
    mesh.name = 'PLACERVILLE_INTERACTIVE_GRASS_RING';
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    const idMat = new T.Matrix4();
    for (let i = 0; i < COUNT; i++) mesh.setMatrixAt(i, idMat);
    mesh.instanceMatrix.needsUpdate = true;
    const gGroup = new T.Group();
    gGroup.name = 'PLACERVILLE_GRASS_FIELD_GPU';
    gGroup.add(mesh);
    group.add(gGroup);
    return {
      group: gGroup,
      mesh,
      update(targetPos) {
        if (!targetPos || !Number.isFinite(targetPos.x) || !Number.isFinite(targetPos.z)) return;
        uGrassCenter.value.set(
          Math.round(targetPos.x / STEP_M) * STEP_M,
          Math.round(targetPos.z / STEP_M) * STEP_M,
        );
      },
      dispose() {
        g.dispose();
        m.dispose();
      },
    };
  })();

  // =============================================================================================
  let meadowStats;
  const flowerAnchors=[];
  const uBloomSeason=uniform(1);
  // Pass 3 (Wave F6a): Continuous Patchy Golden-Olive California Wild Meadow + Woodland Understory!
  // Replaces isolated dark cupcake tufts with a seamless flowing golden-olive wild-oat meadow carpet
  // covering the ENTIRE infield (0–74 m, ~18K tris in 2 draw calls!) + tall feathery pond/tower reeds.
  // =============================================================================================
  {
    const oatTex = loadTex('textures/foliage/wild_oat_clump.webp', true);
    const flowerTex = loadTex('textures/foliage/wildflower_clump.webp', true);
    for (const tx of [oatTex, flowerTex]) {
      tx.wrapS = T.ClampToEdgeWrapping;
      tx.wrapT = T.ClampToEdgeWrapping;
    }

    const buildCrossCardGeom = (splay = 0.0) => {
      const pos = [];
      const nrm = [];
      const uvs = [];
      const idx = [];
      for (let k = 0; k < 3; k++) {
        const ang = (k * Math.PI) / 3.0;
        const c = Math.cos(ang) * 0.5, s = Math.sin(ang) * 0.5;
        // Outward normal perpendicular to plane k for gentle natural grass splay when splay > 0
        const nx = -Math.sin(ang) * splay, nz = Math.cos(ang) * splay;
        const baseV = k * 4;
        pos.push(
          -c, -0.04, -s,
           c, -0.04,  s,
           c * 1.18 + nx, 1.0, s * 1.18 + nz,
          -c * 1.18 + nx, 1.0, -s * 1.18 + nz,
        );
        nrm.push(0, 1, 0,  0, 1, 0,  0, 1, 0,  0, 1, 0);
        uvs.push(0, 0,  1, 0,  1, 1,  0, 1);
        idx.push(baseV, baseV + 1, baseV + 2, baseV, baseV + 2, baseV + 3);
      }
      const g = new T.BufferGeometry();
      g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new T.Float32BufferAttribute(nrm, 3));
      g.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
      g.setIndex(idx);
      return track(g);
    };
    const clumpGeom = buildCrossCardGeom(0.0);
    const meadowClumpGeom = buildCrossCardGeom(0.14);

    // Dedicated warm golden-olive California wild meadow material (zero crushed dark-green bases!)
    const makeInfieldMeadowMat = (tex, name, tintVec3 = [1.14, 1.08, 0.56], goldLift = 0.42) => {
      const m = new T.MeshPhysicalNodeMaterial({
        roughness: 0.90,
        metalness: 0.0,
        specularIntensity: 0.04,
        side: T.DoubleSide,
        envMapIntensity: 0.16,
      });
      m.name = name;
      m.alphaTest = 0.10;
      m.alphaToCoverage = true;
      const cuv = uv();
      const wp = positionWorld;
      const wxz = vec2(wp.x, wp.z);
      const phase = sin(wp.x.mul(.094).add(wp.z.mul(.048)).sub(uTreeWind.z));
      const flex = cuv.y.mul(cuv.y).mul(.015).mul(phase.mul(.37).add(.78));
      m.positionNode = positionLocal.add(vec3(uTreeWind.x.mul(flex),0,uTreeWind.y.mul(flex)));
      // Stable mirror and tip shear per clump break the repeated card outline.
      const variant = varying(fract(float(TSL.instanceIndex).mul(.61803399)));
      const cardU = mix(cuv.x,cuv.x.oneMinus(),step(.5,variant))
        .add(sin(cuv.y.mul(Math.PI)).mul(variant.sub(.5)).mul(.15));
      const samp = texture(tex,vec2(cardU,cuv.y));
      const rootBlend = smoothstep(0.0, 0.24, cuv.y);
      // Warm sunlit California meadow thatch base & bright olive/golden-straw stalks (#6a7e34 -> #d8c268)!
      const turfRootCol = vec3(0.081, 0.074, 0.033);
      const mPatch = varying(meadowNode(TSL,wp.x,wp.z)).oneMinus();
      const mMicro = noise2(wxz.mul(0.36).add(vec2(-5.2, 4.4)));
      const driftTint = mix(
        vec3(0.75, 0.91, 0.64), // warm sunlit olive-green (#6a7e34) fescue drift
        vec3(1.18, 0.85, 0.57), // luminous sun-cured golden wild-oat drift
        smoothstep(0.20, 0.78, mPatch.mul(0.70).add(mMicro.mul(0.30))),
      );
      let lushBlade = samp.rgb.mul(vec3(...tintVec3)).mul(driftTint);
      // Luminous sunlit golden straw tips (#d8c268) catching daylight on upper stalks & oat plumes!
      const tipStraw = smoothstep(0.30, 0.92, cuv.y).mul(float(goldLift));
      const goldenTipCol = mix(vec3(0.415, 0.382, 0.092), vec3(0.688, 0.542, 0.138), smoothstep(0.22, 0.78, mPatch));
      lushBlade = mix(lushBlade, goldenTipCol, tipStraw);

      const rootAo = mix(float(0.50), float(1.0), smoothstep(0.02, 0.72, cuv.y));
      let col = mix(turfRootCol, lushBlade, rootBlend).mul(rootAo);
      const wet = applyWet(col, float(0.90), 0.52);
      col = mix(wet.col, SNOW_COL, clamp(uSnowCover, 0.0, 1.0).mul(0.72)).mul(cloudShade(wxz));
      m.colorNode = col;
      m.roughnessNode = wet.rough;

      if (opts.sampleTurfTear) {
        const tear = opts.sampleTurfTear(wxz);
        m.opacityNode = smoothstep(0.24, 0.48, samp.a).mul(smoothstep(0.28, 0.64, tear).oneMinus());
      } else {
        m.opacityNode = smoothstep(0.24, 0.48, samp.a);
      }
      m.normalNode = transformNormalToView(vec3(0.0, 1.0, 0.0));
      const vDir = normalize(cameraPosition.sub(wp));
      const backLit = pow(max(float(1e-4), clamp(dot(vDir.negate(), normalize(uSunDir)), 0.0, 1.0)), 2.4);
      m.emissiveNode = col.mul(vec3(1.22, 0.98, 0.38)).mul(backLit.mul(0.42).add(0.075)).mul(cuv.y).mul(uDaylight);
      disposables.push(m);
      return m;
    };

    const makeBotanicalClumpMat = (tex, name, tintVec3 = [0.96, 1.18, 0.54], interactiveTear = false) => {
      // P3: Physical dielectric specularIntensity=0.05 kills bright glare on sunlit woodland ferns & shrubs!
      const m = new T.MeshPhysicalNodeMaterial({
        roughness: 0.90,
        metalness: 0.0,
        specularIntensity: 0.05,
        side: T.DoubleSide,
        envMapIntensity: 0.18,
      });
      m.name = name;
      // Hardware 4x MSAA Alpha-to-Coverage: silky anti-aliased grass, fern & wildflower edges!
      m.alphaTest = 0.10;
      m.alphaToCoverage = true;
      const cuv = uv();
      const wp = positionWorld;
      const gustWave = sin(uTime.mul(1.25).add(wp.x.mul(0.16)).add(wp.z.mul(0.11)))
        .mul(0.55)
        .add(sin(uTime.mul(2.45).add(wp.x.mul(0.42)).sub(wp.z.mul(0.31))).mul(0.45));
      const flex = cuv.y.mul(cuv.y).mul(0.095).mul(clamp(uWindStrength, 0.35, 2.8));
      m.positionNode = positionLocal.add(vec3(gustWave.mul(flex), float(0.0), gustWave.mul(flex.mul(0.55))));

      const samp = texture(tex, cuv);
      const rootBlend = smoothstep(0.0, 0.22, cuv.y);
      const turfRootCol = vec3(0.06, 0.08, 0.03);
      const lushBlade = samp.rgb.mul(vec3(...tintVec3));
      const rootAo = mix(float(0.38), float(1.12), smoothstep(0.0, 0.74, cuv.y));
      const varTint = mix(vec3(0.82, 0.96, 0.68), vec3(1.16, 1.04, 0.64), fract(sin(dot(floor(vec2(wp.x, wp.z).mul(0.55)), vec2(127.1, 311.7))).mul(43758.5453)));
      const col = mix(turfRootCol, lushBlade, rootBlend).mul(rootAo).mul(varTint).mul(cloudShade(vec2(wp.x, wp.z)));
      m.colorNode = mix(col, SNOW_COL, clamp(uSnowCover, 0.0, 1.0).mul(0.72));
      if (interactiveTear && opts.sampleTurfTear) {
        const tear = opts.sampleTurfTear(vec2(wp.x, wp.z));
        m.opacityNode = smoothstep(0.28, 0.52, samp.a).mul(smoothstep(0.30, 0.66, tear).oneMinus());
      } else {
        m.opacityNode = smoothstep(0.28, 0.52, samp.a);
      }
      // Strict upward terrain-matched normal eliminates harsh dark/bright X-plane intersection seams!
      m.normalNode = transformNormalToView(vec3(0.0, 1.0, 0.0));
      const vDir = normalize(cameraPosition.sub(wp));
      const backLit = pow(max(float(1e-4), clamp(dot(vDir.negate(), normalize(uSunDir)), 0.0, 1.0)), 2.8);
      m.emissiveNode = col.mul(vec3(1.02, 0.88, 0.32)).mul(backLit.mul(0.26)).mul(cuv.y).mul(uDaylight);
      disposables.push(m);
      return m;
    };

    const oatMat = makeInfieldMeadowMat(oatTex, 'INFIELD_WILD_OAT_CLUMPS', [1.10, 1.06, 0.89], 0.34);
    const flowerMat = makeInfieldMeadowMat(flowerTex, 'INFIELD_WILDFLOWER_CLUMPS', [1.12, 1.12, 0.56], 0.38);
    // P3 Strata 1-2 Beyond-Fence Woodland Ferns, Hawthorn Shrubs & Ragged Track-Edge Tufts (using on-disk botanical textures!)
    const fernTex = loadTex('textures/foliage/woodland_fern_albedo.webp', true);
    const hawthornTex = loadTex('textures/foliage/hawthorn_bush_albedo.webp', true);
    const shrubTex = loadTex('textures/foliage/shrub_sprig_albedo.webp', true);
    for (const tx of [fernTex, hawthornTex, shrubTex]) {
      tx.wrapS = T.ClampToEdgeWrapping;
      tx.wrapT = T.ClampToEdgeWrapping;
    }
    const fernMat = makeBotanicalClumpMat(fernTex, 'WOODLAND_FERN_UNDERSTORY', [0.46, 0.72, 0.30]);
    const hawthornMat = makeBotanicalClumpMat(hawthornTex, 'WOODLAND_HAWTHORN_SHRUBS', [0.42, 0.64, 0.28]);
    const shrubSprigMat = makeBotanicalClumpMat(shrubTex, 'WOODLAND_BRACKEN_SHRUBS', [0.48, 0.68, 0.30]);

    const oatSpots = [];
    const flowerSpots = [];
    const clumpRand = mulberry32(42191);
    const isClearInfieldSpot = (bx, by) => {
      const off = ovalSignedOffset(bx, by);
      // Feather right up to the inner dirt oval verge (-8.35 m) without stepping onto the racing line!
      if (off > -8.35) return false;
      if (soilJumpMask(bx, by) > 0.10) return false;
      // Ragged organic tarmac perimeter cutoff so sparse tufts creep right along the crumbling asphalt border
      const tarmCutoff = 0.24 + 0.36 * valueNoise(bx * 0.55 + 3.1, by * 0.55 - 4.7);
      if (tarmacPadMask(bx, by) > tarmCutoff || sandWashMask(bx, by) > 0.22) return false;
      // Exclude west mud hollow core
      const mhR = Math.hypot((bx + 32.0) / 8.2, by / 5.8);
      if (mhR < 0.76) return false;
      const dTower = Math.hypot(bx - 4.0, by + 14.5);
      const dWater = Math.hypot(bx + 11.2, by + 10.8);
      const dTow = Math.hypot(bx + 2.8, by + 12.8);
      if (dTower < 2.4 || dWater < 3.6 || dTow < 3.6) return false;
      // Match W2 aligned truck service rut curve in Three.js Z (`-by`) so wild oats feather alongside the wet truck ruts!
      const svcZ = 13.0 + (bx + 2.8) * 0.24 + Math.sin(bx * 0.08) * 0.65;
      if (Math.abs(-by - svcZ) < 1.35 && bx > -24.0 && bx < 14.0) return false;
      return true;
    };

    const sites = meadowSites((x,y) => {
      const lane = Math.abs(Math.abs(-y - Math.sin(x*.07)*3.4 - 10.6) - .82);
      return (Math.abs(x)>47 || lane>.34) && isClearInfieldSpot(x,y) && centerPondNormR(x,y)>=.96;
    });
    for (const {x:bx,z,cover:meadowN} of sites) {
        const by = -z;
        const pondNR = centerPondNormR(bx,by);
        const off = ovalSignedOffset(bx,by);
        const vergeFade = Math.max(0,Math.min(1,(-off-8.35)/2.1));
        const edgeScale = .4 + .6*Math.min(vergeFade,(meadowN-.18)/.36);

        const nearPond = pondNR < 1.55;
        const nearTower = Math.hypot(bx - 4.0, by + 14.5) < 7.2;
        const heightWave = .67*meadowN + .33*valueNoise(bx*.43-7.3,by*.43+2.9);
        const tallDrift = (nearPond || nearTower || heightWave > 0.65) && clumpRand() < 0.42;

        const gz = groundZBlender(bx, by);
        const sx = (tallDrift ? 0.90 : 1.04) + clumpRand() * 0.56;
        const baseH = tallDrift
          ? (0.80 + clumpRand() * 0.54)
          : (0.30 + heightWave * 0.39 + clumpRand() * 0.25);
        oatSpots.push({
          x: bx, y: gz - 0.03, z: -by,
          sx: sx * (0.78 + 0.22 * edgeScale),
          sy: baseH * edgeScale,
          yaw: clumpRand() * Math.PI * 2,
        });

        // Subtle low wide-spread clover/wildflower groundfill ONLY inside lush interior meadow patches (never isolated dots!)
        if (meadowN > 0.50 && vergeFade > 0.45 && clumpRand() < 0.16 && flowerSpots.length < 440) {
          const fx = bx + (clumpRand() - .5)*.65, fy = by + (clumpRand() - .5)*.65;
          if (!isClearInfieldSpot(fx,fy) || centerPondNormR(fx,fy)<.96) continue;
          flowerSpots.push({
            x: fx, y: groundZBlender(fx,fy)-.03, z: -fy,
            sx: 0.98 + clumpRand() * 0.48,
            sy: 0.24 + clumpRand() * 0.18,
            yaw: clumpRand() * Math.PI * 2,
          });
        }
    }

    // Taller feathery wild-oat & reed drifts hugging the Flagman Tower base, marker cone, pond shore & hay bales!
    for (const [ax, ay, rad, cnt] of [
      [4.0, -14.5, 2.7, 22],
      [-2.8, -12.8, 3.8, 12],
      [-11.2, -10.8, 3.9, 12],
      [4.9, -16.8, 1.6, 16],
      [7.4, -17.6, 1.4, 14],
      [12.2, -16.0, 1.6, 14],
      [-25.3, 0.0, 1.8, 12],
    ]) {
      for (let k = 0; k < cnt; k++) {
        const a = clumpRand() * Math.PI * 2;
        const rr = rad + clumpRand() * 1.9;
        const wx = ax + Math.cos(a) * rr, wy = ay + Math.sin(a) * rr;
        if (!isClearInfieldSpot(wx, wy) || centerPondNormR(wx, wy) < 0.96) continue;
        oatSpots.push({
          x: wx, y: groundZBlender(wx, wy) - 0.03, z: -wy,
          sx: 0.88 + clumpRand() * 0.54,
          sy: 0.66 + clumpRand() * 0.52,
          yaw: clumpRand() * Math.PI * 2,
        });
      }
    }

    // Ragged sparse wild-grass clusters creeping right along the crumbling tarmac perimeter (`nb_target_03` left border!)
    for (let attempt = 0, added = 0; attempt < 1100 && added < 95; attempt++) {
      const bx = -20.5 + clumpRand() * 44.5;
      const by = -23.5 + clumpRand() * 17.5;
      // Keep the main foreground tarmac apron in front of the parked trucks cleanly cracked asphalt
      if (bx > -16.5 && bx < 1.5 && by < -16.8) continue;
      const tm = tarmacPadMask(bx, by);
      if (tm < 0.14 || tm > 0.78) continue;
      if (ovalSignedOffset(bx, by) > -8.35) continue;
      const dTower = Math.hypot(bx - 4.0, by + 14.5);
      const dWater = Math.hypot(bx + 11.2, by + 10.8);
      const dTow = Math.hypot(bx + 2.8, by + 12.8);
      if (dTower < 2.2 || dWater < 3.6 || dTow < 3.6) continue;
      const clN = valueNoise(bx * 0.42 - 1.7, by * 0.42 + 6.3);
      if (clN < 0.42) continue;
      oatSpots.push({
        x: bx, y: groundZBlender(bx, by) - 0.02, z: -by,
        sx: 0.68 + clumpRand() * 0.48,
        sy: 0.28 + clumpRand() * 0.34,
        yaw: clumpRand() * Math.PI * 2,
      });
      added++;
    }

    // Soft wispy golden grass feathering along the inner grass verge (-9.5..-8.45 m, right up to dirt oval edge!)
    const rimRing = sampleOvalRing(-8.95, 1.85);
    for (let ri = 0; ri < rimRing.length; ri++) {
      const rp = rimRing[ri];
      if (clumpRand() > 0.78) continue;
      const jOff = (clumpRand() - 0.5) * 0.78;
      const wx = rp.x + rp.nx * jOff + (clumpRand() - 0.5) * 0.55;
      const wy = rp.y + rp.ny * jOff + (clumpRand() - 0.5) * 0.55;
      if (!isClearInfieldSpot(wx, wy)) continue;
      oatSpots.push({
        x: wx, y: groundZBlender(wx, wy) - 0.03, z: -wy,
        sx: 0.82 + clumpRand() * 0.48,
        sy: 0.24 + clumpRand() * 0.26,
        yaw: clumpRand() * Math.PI * 2,
      });
    }

    const spawnClumpLayer = (spots, mat, name, geom = clumpGeom) => {
      if (!spots.length) return;
      const inst = new T.InstancedMesh(geom, mat, spots.length);
      inst.name = name;
      inst.castShadow = false;
      inst.receiveShadow = true;
      inst.frustumCulled = false;
      const dm = new T.Object3D();
      for (let i = 0; i < spots.length; i++) {
        const s = spots[i];
        dm.position.set(s.x, s.y, s.z);
        dm.rotation.set(0, s.yaw, 0);
        dm.scale.set(s.sx, s.sy, s.sx);
        dm.updateMatrix();
        inst.setMatrixAt(i, dm.matrix);
      }
      inst.instanceMatrix.needsUpdate = true;
      group.add(inst);
    };

    // P3 Strata 1-2: Rich Organic Beyond-Fence Woodland Understory (13.4..148 m across ALL clearings & foothills!)
    // Organically clustered groves of Sierra sword ferns, hawthorn/manzanita shrubs & tall golden meadow bracken!
    const { circles: fpC, rects: fpR } = fairgroundFootprints();
    const isWoodlandClear = (bx, by) => {
      for (const c of fpC) if (Math.hypot(bx - c.x, by - c.y) < c.r + 1.5) return false;
      for (const r of fpR) if (bx > r.minX - 1.5 && bx < r.maxX + 1.5 && by > r.minY - 1.5 && by < r.maxY + 1.5) return false;
      return true;
    };
    const fernSpots = [];
    const hawthornSpots = [];
    const brackenSpots = [];
    const underRand = mulberry32(0xFE242026);
    // Lush emerald pond-shoreline sword ferns nestled right among the cattails & Sculta pond boulders!
    for (let i = 0; i < 110; i++) {
      const ang = (i / 110) * Math.PI * 2 + (underRand() - 0.5) * 0.16;
      const lobe = 1.0 + 0.14 * Math.sin(ang * 2.0 + 0.6) + 0.08 * Math.cos(ang * 3.0 - 0.9);
      const rf = 0.94 + underRand() * 0.36;
      const bx = CENTER_POND_X + Math.cos(ang) * CENTER_POND_RX * lobe * rf;
      const by = CENTER_POND_Y + Math.sin(ang) * CENTER_POND_RY * lobe * rf;
      if (ovalSignedOffset(bx, by) > -8.6) continue;
      fernSpots.push({
        x: bx, y: groundZBlender(bx, by) - 0.03, z: -by,
        sx: 0.72 + underRand() * 0.68,
        sy: 0.48 + underRand() * 0.44,
        yaw: underRand() * Math.PI * 2,
      });
    }
    // Clustered woodland clearings & hillside understory (extends out to 148 m so clearings look lush & alive!)
    for (let i = 0; i < 7600 && (fernSpots.length < 1260 || hawthornSpots.length < 820 || brackenSpots.length < 720); i++) {
      const ringD = 13.4 + Math.pow(underRand(), 1.28) * 134.0;
      const pt = ovalRingPoint(ringD, underRand() * ovalRingLength(ringD));
      const bx0 = pt.x + (underRand() - 0.5) * 5.0;
      const by0 = pt.y + (underRand() - 0.5) * 5.0;
      const off0 = ovalSignedOffset(bx0, by0);
      if (off0 < 13.2 || off0 > 148.0 || !isWoodlandClear(bx0, by0)) continue;
      // Organic clumping via spatial fBm so plants form realistic thickets & meadow pockets rather than uniform scatter!
      const thicketN = valueNoise(bx0 * 0.055 + 3.1, by0 * 0.055 - 4.7);
      if (off0 > 42.0 && thicketN < 0.34 && underRand() > 0.25) continue;
      const clusterCnt = off0 < 55.0 ? (1 + Math.floor(underRand() * 3)) : (2 + Math.floor(underRand() * 3));
      const roll = underRand();
      const distGrow = 1.0 + Math.min(0.65, Math.max(0.0, (off0 - 35.0) / 110.0) * 0.65);
      for (let c = 0; c < clusterCnt; c++) {
        const bx = bx0 + (underRand() - 0.5) * 3.8;
        const by = by0 + (underRand() - 0.5) * 3.8;
        const off = ovalSignedOffset(bx, by);
        if (off < 13.2 || off > 148.0 || !isWoodlandClear(bx, by)) continue;
        const gz = groundZBlender(bx, by);
        const ang = underRand() * Math.PI * 2;
        if (roll < 0.44 && fernSpots.length < 1260) {
          fernSpots.push({
            x: bx, y: gz - 0.05, z: -by,
            sx: (1.50 + underRand() * 1.65) * distGrow,
            sy: (0.76 + underRand() * 0.84) * distGrow,
            yaw: ang,
          });
        } else if (roll < 0.74 && hawthornSpots.length < 820) {
          hawthornSpots.push({
            x: bx, y: gz - 0.08, z: -by,
            sx: (2.05 + underRand() * 2.25) * distGrow,
            sy: (1.36 + underRand() * 1.55) * distGrow,
            yaw: ang,
          });
        } else if (brackenSpots.length < 720) {
          brackenSpots.push({
            x: bx, y: gz - 0.04, z: -by,
            sx: (1.45 + underRand() * 1.60) * distGrow,
            sy: (0.95 + underRand() * 1.10) * distGrow,
            yaw: ang,
          });
        }
      }
    }

    const drifts=plantDrifts(flowerSpots,(x,y)=>isClearInfieldSpot(x,y) && centerPondNormR(x,y)>1,groundZBlender);
    const kinds=['POPPY','LUPINE','SEEDHEAD'];
    for(let i=0;i<drifts.length;i++) {
      const plants=drifts[i], shape=flowerShape(i);
      const g=track(new T.BufferGeometry());
      g.setAttribute('position',new T.Float32BufferAttribute(shape.positions,3));
      g.setAttribute('aPetal',new T.Float32BufferAttribute(shape.colors,3));
      g.setAttribute('aFlex',new T.Float32BufferAttribute(shape.flex,1));
      g.computeVertexNormals();
      const m=newMat({side:T.DoubleSide,roughness:.81});
      const bend=attribute('aFlex','float');
      const ripple=sin(positionLocal.x.mul(.094).add(positionLocal.z.mul(.048)).sub(uTreeWind.z));
      const sway=bend.mul(.041).mul(ripple.mul(.33).add(.82));
      const dormancy=i===2 ? uSnowCover.mul(.23) : uBloomSeason.oneMinus().mul(.54);
      m.positionNode=positionLocal.add(vec3(uTreeWind.x.mul(sway),bend.mul(dormancy).negate(),uTreeWind.y.mul(sway)));
      const petals=attribute('aPetal','vec3');
      const living=i===2 ? petals : mix(vec3(.20,.14,.058),petals,uBloomSeason);
      m.colorNode=mix(living,SNOW_COL,uSnowCover.mul(.7)).mul(uWetness.mul(-.26).add(1));
      const rim=clamp(dot(normalize(positionWorld.sub(cameraPosition)),uSunDir),0,1);
      m.emissiveNode=living.mul(bend).mul(rim.mul(rim).mul(.62).add(.08)).mul(uDaylight);
      spawnClumpLayer(plants,m,'ARENA_'+kinds[i],g);
      if(i!==2)for(const stem of plants) flowerAnchors.push([stem.x,stem.y+.72*stem.sy,stem.z]);
    }
    meadowStats = { centres:sites.length, oats:oatSpots.length, flowers:flowerSpots.length,
      poppies:drifts[0].length,lupines:drifts[1].length,seedheads:drifts[2].length };
    spawnClumpLayer(oatSpots, oatMat, 'ARENA_INFIELD_WILD_OATS', meadowClumpGeom);
    spawnClumpLayer(flowerSpots, flowerMat, 'ARENA_INFIELD_WILDFLOWERS', meadowClumpGeom);
    spawnClumpLayer(fernSpots, fernMat, 'ARENA_WOODLAND_FERNS');
    spawnClumpLayer(hawthornSpots, hawthornMat, 'ARENA_WOODLAND_HAWTHORN');
    spawnClumpLayer(brackenSpots, shrubSprigMat, 'ARENA_WOODLAND_BRACKEN');
  }

  // =============================================================================================
  await opts.yieldToMenu?.();
  // 5c-bis. Living-World Micro-Details: Wall Cobbles, Weeds/Wildflowers, Shrubs, Insects, Pennants & Paddock
  // =============================================================================================
  const microLife = createArenaMicroLife(T, TSL, group, {
    uTime,
    uWindStrength,
    uWetness,
    uSnowCover,
    uDaylight,
    cloudShade,
    applyWet,
    track,
  });

  // Precompute hillside forest layout ahead of heroTrees so prominent inner-hillside trees (`52..80 m`)
  // can promote smoothly into Tier B2 dynamic 3D LOD1 twins (eliminating any near-foothill impostor curtain!).
  const forestLayout = opts.landscape?.forest ?? generateArenaForestLayout();
  const promotedForestIndices = new Set();

  // =============================================================================================
  await opts.yieldToMenu?.();
  // 5c-quad. P3 Strata 3: Dense Full-Skirt Hero 3D Woodland Ring (~85 Tall Pines/Cedars/Oaks + ~52 Saplings + Promoted Hillside!)
  // =============================================================================================
  let nearWindTrees;
  const heroTrees = (() => {
    const rand = mulberry32(0x51E22A02);
    const { circles, rects } = fairgroundFootprints();
    const blocked = (x, y) => {
      for (const c of circles) {
        if (Math.hypot(x - c.x, y - c.y) < c.r + 3.0) return true;
      }
      for (const r of rects) {
        if (x >= r.minX - 2.2 && x <= r.maxX + 2.2 && y >= r.minY - 2.2 && y <= r.maxY + 2.2) return true;
      }
      return false;
    };
    const placements = [];
    // 3 deliberate scenic vista corridors framing sunlit foothill slopes & distant forested Sierra mountains
    // while keeping ~80% of the perimeter a dense towering Fir & Ponderosa woodland!
    const inSunGap = (bx, by) => (
      (bx > 22 && bx < 76 && by > 24 && by < 78)
      || (bx > 72 && bx < 126 && by > -4 && by < 38)
      || (bx > -64 && bx < -18 && by > 34 && by < 76)
    );

    const HERO_SP_TO_IDX = { oak: 0, pine: 1, cedar: 2, pine_wide: 3, douglas_fir: 4, golden_oak: 5 };
    const HERO_IDX_TO_SP = ['oak', 'pine', 'cedar', 'pine_wide', 'douglas_fir', 'golden_oak'];
    const pickHeroSpecies = (rSp) => (
      rSp < 0.13 ? 'oak'
      : rSp < 0.22 ? 'golden_oak'
      : rSp < 0.40 ? 'cedar'
      : rSp < 0.62 ? 'douglas_fir'
      : rSp < 0.84 ? 'pine'
      : 'pine_wide'
    );
    const heroImpostorTwins = [];
    // Tier A: Dense towering front-row Sierra pine & oak woodland (`offset 14.5..36 m`, matching target_01/04!)
    // Stays 100% full 3D SpeedTree across the ENTIRE arena (`hasImpostorTwin: false`) -> ZERO front-tree pop-in ever!
    for (const p of sampleOvalRing(19.5, 4.4)) {
      const jitterOff = (rand() - 0.28) * 18.0;
      const bx = p.x + p.nx * jitterOff + (rand() - 0.5) * 3.4;
      const by = p.y + p.ny * jitterOff + (rand() - 0.5) * 3.4;
      const off = ovalSignedOffset(bx, by);
      if (off < 14.5 || off > 36.0 || blocked(bx, by)) continue;
      if (inSunGap(bx, by) && rand() > 0.06) continue;
      if (placements.some(q => Math.hypot(q.bx - bx, q.by - by) < 4.8)) continue;
      const species = pickHeroSpecies(rand());
      const isOak = (species === 'oak' || species === 'golden_oak');
      const scY = isOak ? (0.82 + rand() * 0.44) : (0.59 + rand() * 0.62);
      const scXZ = scY * (isOak ? (0.96 + rand() * 0.18) : (0.98 + rand() * 0.44));
      const wy = groundZBlender(bx, by);
      const yaw = rand() * Math.PI * 2;
      const tint = rand();
      placements.push({
        species, bx, by, wx: bx, wy, wz: -by, yaw, scaleY: scY, scaleXZ: scXZ, hasImpostorTwin: false,
      });
    }
    // Tier B: Second dense woodland hero ring (`offset 28..56 m`) with crisp 48 m IGN LOD0->LOD1 crossfade (`108..156 m`)!
    const TIER_B_LOD_MIN = 108.0;
    const TIER_B2_LOD_MIN = 92.0;
    const HERO_LOD_SPAN = 48.0;
    for (const p of sampleOvalRing(38.0, 6.2)) {
      const jitterOff = (rand() - 0.45) * 22.0;
      const bx = p.x + p.nx * jitterOff + (rand() - 0.5) * 5.0;
      const by = p.y + p.ny * jitterOff + (rand() - 0.5) * 5.0;
      const off = ovalSignedOffset(bx, by);
      if (off < 28.0 || off > 56.0 || blocked(bx, by)) continue;
      if (inSunGap(bx, by) && rand() > 0.05) continue;
      if (placements.some(q => Math.hypot(q.bx - bx, q.by - by) < 5.8)) continue;
      const species = pickHeroSpecies(rand());
      const isOak = (species === 'oak' || species === 'golden_oak');
      const scY = isOak ? (0.88 + rand() * 0.34) : (0.67 + rand() * 0.62);
      const scXZ = scY * (0.92 + rand() * 0.16);
      const wy = groundZBlender(bx, by);
      const yaw = rand() * Math.PI * 2;
      const tint = rand();
      placements.push({
        species, bx, by, wx: bx, wy, wz: -by, yaw, scaleY: scY, scaleXZ: scXZ,
        hasImpostorTwin: true, lodMinDist: TIER_B_LOD_MIN,
      });
      heroImpostorTwins.push({
        x: bx, y: by, zBase: wy, offset: off,
        species: HERO_SP_TO_IDX[species],
        scale: scXZ, aspectY: scY / Math.max(0.1, scXZ),
        yaw, tint, slopeDrop: 0.0, lodMinDist: TIER_B_LOD_MIN,
      });
    }
    // Tier C: ~52 Young Conifer, Fir & Cedar Saplings (`3.2..7.0 m` tall, `offset 14..42 m`) filling lower understory!
    let saplingCount = 0;
    for (const p of sampleOvalRing(17.5, 3.8)) {
      if (saplingCount >= 52) break;
      if (rand() > 0.76) continue;
      const jitterOff = rand() * 22.0;
      const bx = p.x + p.nx * jitterOff + (rand() - 0.5) * 3.0;
      const by = p.y + p.ny * jitterOff + (rand() - 0.5) * 3.0;
      const off = ovalSignedOffset(bx, by);
      if (off < 13.8 || off > 40.0 || blocked(bx, by)) continue;
      if (placements.some(q => Math.hypot(q.bx - bx, q.by - by) < 2.4)) continue;
      const rSap = rand();
      const species = rSap < 0.40 ? 'cedar' : rSap < 0.72 ? 'douglas_fir' : 'pine';
      const scY = 0.22 + rand() * 0.18;
      const scXZ = scY * (1.12 + rand() * 0.22);
      placements.push({
        species, bx, by, wx: bx, wy: groundZBlender(bx, by), wz: -by,
        yaw: rand() * Math.PI * 2, scaleY: scY, scaleXZ: scXZ, hasImpostorTwin: false,
      });
      saplingCount++;
    }
    // Keep `nearWindTrees` strictly limited to original Tier A/B/C so `windbreakMap` avoids double-stamping `forestLayout`!
    nearWindTrees = placements.slice();

    // Tier B2: Promote up to 48 prominent inner hillside trees (`offset 52..80 m`) into dynamic frustum-ranked
    // 3D LOD1 twins (`lodMinDist = 92 m`, IGN crossfade `92..140 m`), deduplicated against `forestLayout`!
    const hillsideCandidates = [];
    for (let idx = 0; idx < forestLayout.length; idx++) {
      const tr = forestLayout[idx];
      if (tr.offset < 52.0 || tr.offset > 80.0 || (tr.scale || 0) < 0.78) continue;
      if (blocked(tr.x, tr.y)) continue;
      hillsideCandidates.push({ idx, tr });
    }
    hillsideCandidates.sort((a, b) => a.tr.offset - b.tr.offset);
    let promotedCount = 0;
    for (let c = 0; c < hillsideCandidates.length && promotedCount < 48; c++) {
      const { idx, tr } = hillsideCandidates[c];
      if (placements.some(q => Math.hypot(q.bx - tr.x, q.by - tr.y) < 7.2)) continue;
      const species = HERO_IDX_TO_SP[tr.species] || 'pine';
      const scXZ = tr.scale || 1.0;
      const aspectY = tr.aspectY || 1.0;
      const scY = scXZ * aspectY;
      // Align 3D hero trunk base & impostor twin bit-exact on sloped hillsides (`zBase - slopeDrop - 0.30`)!
      const seatedY = tr.zBase - (tr.slopeDrop || 0);
      placements.push({
        species, bx: tr.x, by: tr.y, wx: tr.x, wy: seatedY, wz: -tr.y,
        yaw: tr.yaw || 0, scaleY: scY, scaleXZ: scXZ,
        hasImpostorTwin: true, lodMinDist: TIER_B2_LOD_MIN,
      });
      heroImpostorTwins.push({
        x: tr.x, y: tr.y, zBase: seatedY, offset: tr.offset,
        species: tr.species,
        scale: scXZ, aspectY,
        yaw: tr.yaw || 0, tint: tr.tint ?? 0.5, slopeDrop: 0.0, lodMinDist: TIER_B2_LOD_MIN,
      });
      promotedForestIndices.add(idx);
      promotedCount++;
    }

    const res = createHeroTreesGpu(T, TSL, group, {
      placements,
      heroTreesScene,
      cloudUniforms,
      loadTex,
      uTime,
      uTreeWind,
      uSunDir,
      uDaylight,
      uWetness,
      uSnowCover,
      cloudShade,
      applyWet,
      lodFadeStart: TIER_B_LOD_MIN,
      lodFadeEnd: TIER_B_LOD_MIN + HERO_LOD_SPAN,
      track,
    });
    res.impostorTwins = heroImpostorTwins;
    res.lodFadeSpan = HERO_LOD_SPAN;
    res.promotedHillsideCount = promotedCount;
    return res;
  })();

  // P0 Cleanup: Deleted 12 unlit `ARENA_GOLDEN_DUST_HAZE` curtains (washed out trees behind the fence);
  // replaced in P2 by shadow-marched 160x90x64 3D Froxel Volumetrics with physical car-roost extinction cores!

  // =============================================================================================
  await opts.yieldToMenu?.();
  // 5c-quin. Center Infield Spring Pond, Swaying Sculta Water Rushes, Living Bugs & Trackside Kit
  // =============================================================================================
  const extractScultaGeom = (partName) => {
    const scenes = [scultaTracksideScene, scultaNatureScene, woodlandPropsScene].filter(Boolean);
    if (!scenes.length) return null;
    const needle = partName.toLowerCase();
    // L2: Prefer exact mesh-name match across all loaded scenes before allowing substring fallback
    // (prevents `Woodland_Granite_Boulder` from colliding with `Woodland_Granite_Boulder_A`!).
    let exact = null;
    let partial = null;
    for (const sc of scenes) {
      sc.traverse(o => {
        if (!o.isMesh || !o.geometry || !o.name) return;
        const lower = o.name.toLowerCase();
        if (!exact && lower === needle) exact = o.geometry.clone();
        else if (!partial && lower.includes(needle)) partial = o.geometry.clone();
      });
      if (exact) break;
    }
    return exact || partial;
  };

  // A. Natural Spring-Fed Center Infield Pond (`CENTER_POND_X = 24, CENTER_POND_Y = 2`, 1 draw call!)
  // Dynamic water level responds 1:1 to `uWetness` (`pondWaterZ(uWetness)`), and outer rim tapers smoothly
  // to meet bed elevation + fades alpha cleanly to 0 at shoreline (`dDepth <= 0`) — ZERO floating East shelf!
  const pondWake = createPondWake();
  const wakeMap = track(new T.DataTexture(pondWake.data,wakeW,wakeH,T.RGBAFormat));
  wakeMap.minFilter = wakeMap.magFilter = T.LinearFilter;
  wakeMap.needsUpdate = true;
  const uPondRain = uniform(0);
  const uDrift = uniform(new T.Vector2());
  const pondWaterMesh = (() => {
    const segR = 34;
    const segA = 104;
    const pos = [];
    const nrm = [];
    const uvs = [];
    const bedZAttr = [];
    const normRAttr = [];
    const idx = [];
    const wZ0 = pondWaterZ(0.0);
    // Center vertex
    pos.push(CENTER_POND_X, wZ0, -CENTER_POND_Y);
    nrm.push(0, 1, 0);
    uvs.push(0.5, 0.5);
    bedZAttr.push(groundZBlender(CENTER_POND_X, CENTER_POND_Y));
    normRAttr.push(0.0);
    for (let ir = 1; ir <= segR; ir++) {
      const rf = (ir / segR) * 1.12;
      for (let ia = 0; ia < segA; ia++) {
        const ang = (ia / segA) * Math.PI * 2;
        const lobe = 1.0 + 0.14 * Math.sin(ang * 2.0 + 0.6) + 0.08 * Math.cos(ang * 3.0 - 0.9);
        const bx = CENTER_POND_X + Math.cos(ang) * CENTER_POND_RX * lobe * rf;
        const by = CENTER_POND_Y + Math.sin(ang) * CENTER_POND_RY * lobe * rf;
        const bedZ = groundZBlender(bx, by);
        pos.push(bx, wZ0, -by);
        nrm.push(0, 1, 0);
        uvs.push(0.5 + Math.cos(ang) * 0.5 * rf, 0.5 + Math.sin(ang) * 0.5 * rf);
        bedZAttr.push(bedZ);
        normRAttr.push(rf);
      }
    }
    for (let ia = 0; ia < segA; ia++) {
      const ia2 = (ia + 1) % segA;
      // Counter-clockwise in XZ (+Y upward normal!) so front faces render from above!
      idx.push(0, 1 + ia, 1 + ia2);
    }
    for (let ir = 1; ir < segR; ir++) {
      const ring0 = 1 + (ir - 1) * segA;
      const ring1 = 1 + ir * segA;
      for (let ia = 0; ia < segA; ia++) {
        const ia2 = (ia + 1) % segA;
        idx.push(ring0 + ia, ring1 + ia2, ring0 + ia2, ring0 + ia, ring1 + ia, ring1 + ia2);
      }
    }
    const g = track(new T.BufferGeometry());
    g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new T.Float32BufferAttribute(nrm, 3));
    g.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
    g.setAttribute('aBedZ', new T.Float32BufferAttribute(bedZAttr, 1));
    g.setAttribute('aNormR', new T.Float32BufferAttribute(normRAttr, 1));
    g.setIndex(idx);
    g.computeBoundingSphere();

    // Iteration 5 (`bottle-sea/src/ocean/surface.js`): Crystal-Clear Sierra Spring Pond!
    // Uses `specularIntensity: 0` & `envMapIntensity: 0` so Three.js built-in flat specular never blows out
    // into a white sunset blob; our physically exact distance-adaptive GGX microfacet glitter, Snell-refracted
    // shallow pebble bed + dual-layer caustics, Beer-Lambert RGB depth absorption & lacey normal-bumped shoreline
    // foam own 100% of the water optics while `colorNode` still catches real shadows from towers, reeds & cars!
    const mat = track(new T.MeshPhysicalNodeMaterial({
      roughness: 0.72,
      metalness: 0.0,
      ior: 1.333,
      specularIntensity: 0.0,
      envMapIntensity: 0.0,
      transparent: true,
      depthWrite: false,
      side: T.DoubleSide,
    }));
    mat.name = 'INFIELD_POND_WATER_TSL';

    const aBedZ = attribute('aBedZ', 'float');
    const aNormR = attribute('aNormR', 'float');
    // Live dynamic water height matching Rust `pond_water_z(wetness)` 1:1!
    const liveWaterZ = float(wZ0).add(clamp(uWetness, 0.0, 1.0).mul(0.05));
    // Smoothly seat outer rim into downhill East bank elevation so ZERO floating shelf ever hovers above meadow grass!
    const rimTaper = smoothstep(0.76, 1.08, aNormR);
    const rimSeatZ = min(liveWaterZ, aBedZ.sub(0.015));
    const vWaterY = mix(liveWaterZ, rimSeatZ, rimTaper);
    const wakeUv = xz => xz.sub(vec2(pondWake.left,pondWake.north)).mul(vec2(4/wakeW,4/wakeH));
    const crest = texture(wakeMap,wakeUv(positionLocal.xz)).level(0).b.mul(255).sub(128).mul(.0005);
    mat.positionNode = vec3(positionLocal.x, vWaterY.add(crest.mul(rimTaper.oneMinus())), positionLocal.z);

    // True dynamic depth above terrain bed (fades alpha cleanly to 0 at shoreline where dDepth <= 0!)
    const wp = positionWorld;
    const dDepth = max(float(0.0), wp.y.sub(aBedZ));
    const rimAlphaFade = smoothstep(0.84, 1.06, aNormR).oneMinus();
    const wxz = vec2(wp.x, wp.z);
    const toEye = cameraPosition.sub(wp);
    const camDist = max(length(toEye), float(1e-3));
    const V = toEye.div(camDist);
    const nearFade = smoothstep(26.0, 150.0, camDist).oneMinus();

    // Integrate wind displacement in metres so a gust cannot reset the phase.
    const ripUv1 = wxz.sub(uDrift).mul(1.32);
    const ripUv2 = wxz.sub(uDrift.mul(.64)).mul(4.35);
    const gradient = q => {
      const h = noise2(q);
      return vec2(noise2(q.add(vec2(.09,0))),noise2(q.add(vec2(0,.09)))).sub(h);
    };
    const wake = texture(wakeMap,wakeUv(wxz)).level(0);
    const carSplashMask = wake.a;
    const wakeSlope = wake.xy.mul(255).sub(vec2(128)).mul(1/450);
    // Each drop lives inside its cell. Fade out the twin ring before it
    // reaches an edge, with independent impact clocks on overlapping lattices.
    const drop = q => {
      const cell = floor(q);
      const seed = fract(sin(dot(cell,vec2(74.23,39.41))).mul(913.6));
      const age = fract(uTime.mul(seed.mul(.84).add(1.15)).add(seed.mul(31)));
      const delta = fract(q).sub(.5).add(vec2(seed,fract(seed.mul(21))).sub(.5).mul(.19));
      const r = max(length(delta),float(.001));
      const front = r.sub(age.mul(.435));
      const mask = smoothstep(0,.085,age).mul(smoothstep(.32,.85,age).oneMinus())
        .mul(smoothstep(.31,.40,r).oneMinus()).mul(smoothstep(.025,.096,abs(front)).oneMinus());
      return delta.div(r).mul(sin(front.mul(98))).mul(mask);
    };
    const ring = drop(wxz.mul(1.93)).add(drop(wxz.mul(2.55).add(38)))
      .mul(uPondRain.mul(.125)).mul(smoothstep(7,28,camDist).oneMinus());
    const wind = clamp(length(uTreeWind.xy).mul(.107),0,1);
    const chop = gradient(ripUv1).mul(.79).add(gradient(ripUv2).mul(.53).mul(nearFade));
    const slopes = chop.mul(wind.mul(1.28).add(.11)).add(ring).add(wakeSlope)
      .mul(mix(.28,1,smoothstep(0,.14,dDepth)));
    const slX = slopes.x, slZ = slopes.y;

    // Branchless grazing-angle normal clamp (`bottle-sea:128-132`) so NoV stays >= 0.02
    const rawN = normalize(vec3(slX.negate(), float(1.0), slZ.negate()));
    const rawNoV = dot(rawN, V);
    const waterN = normalize(rawN.add(V.mul(max(float(0.0), float(0.02).sub(rawNoV)))));
    const NoV = max(dot(waterN, V), float(0.02));
    mat.normalNode = transformNormalToView(waterN);

    // Distance-adaptive GGX microfacet roughness (`bottle-sea:135`, zero distant sparkle aliasing!)
    const alpha = safeSqrt(float(0.0018).add(float(0.014).mul(smoothstep(14.0, 260.0, camDist))));
    const sunN = normalize(uSunDir);
    const sunAbove = step(float(0.0), sunN.y);
    const sunElevFade = smoothstep(0.01, 0.16, sunN.y);
    const pondSunCol = cloudUniforms?.uSunColor ?? vec3(1.0, 0.84, 0.56);
    const sunTrans = cloudUniforms?.uSunCloudTrans ?? float(1.0);
    const cShade = cloudShade(wxz);

    // Snell refraction (`eta = 0.75`) onto rocky/sandy Sierra spring bed + animated dual-layer seabed caustics!
    const sin2T = max(float(0.0), float(1.0).sub(NoV.mul(NoV)));
    const cosT = safeSqrt(max(float(1e-4), float(1.0).sub(sin2T.mul(0.5625))));
    const Tvec = V.mul(-0.75).add(waterN.mul(NoV.mul(0.75).sub(cosT)));
    const depth = max(dDepth, float(0.02));
    const optPath = min(depth.div(max(Tvec.y.negate(), float(0.35))), float(5.5));
    const bp = wxz.add(vec2(Tvec.x, Tvec.z).mul(optPath));
    const nb1 = fbm2(bp.mul(0.52));
    const nb2 = noise2(bp.mul(3.1));
    const pebbleTex = noise2(bp.mul(7.2));
    const rockyBed = smoothstep(0.42, 0.64, nb1.mul(0.65).add(nb2.mul(0.35)));
    let bed = mix(vec3(0.46, 0.35, 0.21), vec3(0.11, 0.125, 0.085), rockyBed);
    bed = bed.mul(float(0.74).add(pebbleTex.mul(0.48)));

    // Crisp dual-layer animated caustics (`bottle-sea:171-175`), exponentially attenuated with `exp(-depth * 1.4)`!
    const cu = bp.mul(1.18).add(vec2(waterN.x, waterN.z).mul(0.32));
    const cWarp = vec2(
      fbm2(cu.mul(0.65).add(vec2(uTime.mul(0.14), uTime.mul(-0.11)))).sub(0.5),
      fbm2(cu.mul(0.65).add(vec2(uTime.mul(-0.12).add(4.7), uTime.mul(0.15).add(2.3)))).sub(0.5),
    ).mul(0.62);
    const k1 = abs(fbm2(cu.add(cWarp).add(vec2(uTime.mul(0.25), uTime.mul(0.16)))).sub(0.5)).mul(2.0);
    const k2 = abs(fbm2(cu.mul(1.37).sub(cWarp.mul(0.8)).sub(vec2(uTime.mul(0.19), uTime.mul(0.24)))).sub(0.5)).mul(2.0);
    const caustic = smoothstep(0.0, 0.22, k1).oneMinus().add(smoothstep(0.0, 0.22, k2).oneMinus());
    const causticAtten = exp(depth.mul(-1.4)).mul(nearFade).mul(sunElevFade).mul(sunTrans);
    bed = bed.mul(float(0.86).add(caustic.mul(0.44).mul(causticAtten).mul(float(0.62).add(nb1.mul(0.76)))));

    // Beer-Lambert spring-water RGB absorption (`exp(-vec3(1.8, 0.55, 0.42) * path)`):
    // translucent pebbles at the shallow rim -> rich Sierra emerald-umber -> deep reflective dark glass in center!
    const totalPath = optPath.add(depth);
    const through = vec3(
      exp(totalPath.mul(-1.8)),
      exp(totalPath.mul(-0.55)),
      exp(totalPath.mul(-0.42)),
    );
    const deepness = smoothstep(0.07, 0.40, depth);
    const scatterCol = mix(vec3(0.024, 0.078, 0.060), vec3(0.008, 0.028, 0.025), deepness);
    const scatterAmt = float(1.0).sub(exp(totalPath.mul(-1.35)));
    const bodyCol = bed.mul(through).add(scatterCol.mul(scatterAmt));

    // Roughness-damped Schlick Fresnel (`bottle-sea:156-157`) + calm pine-treeline & golden-sunset sky reflection
    const rawF = float(0.02).add(float(0.98).mul(pow(max(float(1e-4), float(1.0).sub(NoV)), float(5.0))));
    const F = rawF.div(float(1.0).add(alpha.mul(2.2)));
    const Rraw = reflect(V.negate(), waterN);
    const R = normalize(vec3(Rraw.x, abs(Rraw.y).add(0.012), Rraw.z));
    const goldenT = smoothstep(0.02, 0.34, sunN.y).oneMinus().mul(smoothstep(-0.02, 0.08, sunN.y));
    // Reflect the same moving weather field used for the sun shadows.
    // The normal of each raindrop refracts the bed and moves the sky image.
    const skyTint = cloudUniforms?.uZenithColor ?? vec3(.095,.355,.84).mul(uDaylight);
    const horizon = cloudUniforms?.uHorizonColor ?? vec3(.60,.79,.95).mul(uDaylight);
    const sunHalo = pow(max(dot(R,sunN),float(1e-4)),float(8)).mul(.34).mul(sunElevFade).mul(sunTrans);
    const baseSky = mix(horizon,skyTint,smoothstep(0,.68,R.y));
    const cuSky = cloudUniforms;
    const cloud = cuSky?.uCloudTex ? tslCommon.evalSharedCloudDensity(wxz,cuSky.uCloudOffset,R,
      cuSky.uCloudCover,cuSky.uCloudTex,cuSky.uCloudWorldScale,cuSky.uCloudAltM,cuSky.uCloudDensityAttr) : float(0);
    const light = uDaylight.mul(float(1).sub((cuSky?.uCloudDarkness??float(0)).mul(.72)));
    const skyReflCol = mix(baseSky,vec3(.89,.92,.96).mul(light),cloud.mul(.89))
      .add(pondSunCol.mul(sunHalo));
    const treeEdge = float(0.16).add(fbm2(vec2(R.x.mul(5.8).add(wxz.x.mul(0.02)), R.z.mul(5.8).add(wxz.y.mul(0.02)))).mul(0.14));
    const skyAboveTrees = smoothstep(treeEdge.sub(0.03), treeEdge.add(0.10), R.y);
    const treelineRefl = mix(vec3(0.020, 0.038, 0.022), vec3(0.052, 0.048, 0.032), goldenT).mul(clamp(uDaylight, 0.10, 1.0));
    const envRefl = mix(treelineRefl, skyReflCol, skyAboveTrees);

    // Exact `bottle-sea` distance-adaptive GGX microfacet sun glitter (capped at 16.0 for crisp natural sunset sparkles!)
    const H = normalize(V.add(sunN));
    const NoH = max(dot(waterN, H), float(0.0));
    const VoH = max(dot(V, H), float(0.0));
    const a2 = alpha.mul(alpha);
    const den = NoH.mul(NoH).mul(a2.sub(1.0)).add(1.0);
    const D = a2.div(max(float(3.14159265).mul(den).mul(den), float(1e-5)));
    const Fh = float(0.02).add(float(0.98).mul(pow(max(float(1e-4), float(1.0).sub(VoH)), float(5.0))));
    const rawSpec = D.mul(Fh).mul(0.25).div(max(NoV.mul(0.75).add(0.25), float(0.1)));
    const ggxSpec = min(rawSpec, float(16.0)).mul(sunAbove).mul(sunElevFade).mul(sunTrans);

    // Lacey normal-bumped shoreline foam hugging pond rocks, cattail reeds & car splash wakes (`bottle-sea:228-243`)!
    const fDrift = uDrift.mul(-.26);
    const fUvA = wxz.mul(0.95).add(fDrift).add(vec2(slX, slZ).mul(0.18));
    const fUvB = wxz.mul(2.85).sub(fDrift.mul(1.7)).add(vec2(slX, slZ).mul(0.32));
    const wa = fbm2(fUvA);
    const wb = noise2(fUvB);
    const wbX = noise2(fUvB.add(vec2(0.06, 0.0)));
    const wbZ = noise2(fUvB.add(vec2(0.0, 0.06)));
    const shoreBand = smoothstep(0.003, 0.020, dDepth).mul(smoothstep(0.024, 0.095, dDepth).oneMinus()).mul(rimAlphaFade);
    const reedRing = smoothstep(0.70, 0.94, aNormR).mul(rimAlphaFade).mul(smoothstep(0.004, 0.04, dDepth));
    const foamDrive = clamp(
      shoreBand.mul(0.52).add(reedRing.mul(0.23)).mul(wind.add(.23)).add(carSplashMask.mul(0.75)).mul(float(0.65).add(wa.mul(0.70))),
      0.0,
      1.1,
    );
    const foamBody = wa.mul(0.55).add(wb.mul(0.45));
    const foamLvl = float(0.96).sub(foamDrive.mul(0.90));
    const foamCover = smoothstep(foamLvl.sub(0.06), foamLvl.add(0.18), foamBody).mul(smoothstep(0.04, 0.16, foamDrive));
    const foamThick = smoothstep(foamLvl.add(0.04), foamLvl.add(0.44), foamBody);
    const fBump = vec2(wbX.sub(wb), wbZ.sub(wb)).mul(nearFade);
    const foamN = normalize(waterN.sub(vec3(fBump.x, float(0.0), fBump.y).mul(1.8)));
    const foamSunShade = float(0.68).add(max(dot(foamN, sunN), float(0.0)).mul(0.42));
    const thinFoamCol = mix(vec3(0.52, 0.68, 0.64), vec3(0.78, 0.72, 0.58), goldenT);
    const foamAlbedo = mix(thinFoamCol, vec3(0.90, 0.89, 0.85), foamThick).mul(foamSunShade);
    const foamMix = foamCover.mul(mix(float(0.48), float(0.92), foamThick));

    // Refracted underwater body + normal-bumped foam in `colorNode` (receives crisp tower/reed/car shadows!),
    // Fresnel sky/treeline reflection + crisp GGX diamond sun glitter in `emissiveNode` (zero double-lit white blob!)
    const shoreGate = smoothstep(0.004, 0.055, dDepth).mul(rimAlphaFade);
    const diffuseBody = bodyCol.mul(float(1.0).sub(F.mul(0.85)))
      .mul(mix(vec3(.64,.71,.65),vec3(.92,.86,.74),carSplashMask));
    mat.colorNode = mix(diffuseBody, foamAlbedo, foamMix).mul(cShade);
    mat.emissiveNode = envRefl.mul(F.mul(1.04)).add(pondSunCol.mul(ggxSpec).mul(0.22))
      .mul(foamMix.oneMinus()).mul(shoreGate).mul(cShade);
    mat.roughnessNode = mix(float(0.26).add(wind.mul(.24)), float(0.88), foamMix);

    const shoreFade = smoothstep(0.002, 0.048, dDepth).mul(rimAlphaFade);
    mat.opacityNode = clamp(
      shoreFade.mul(mix(float(0.74), float(0.97), clamp(deepness.add(F.mul(0.85)).add(foamMix.mul(0.55)), 0.0, 1.0))),
      0.0,
      0.99,
    );

    const m = new T.Mesh(g, mat);
    m.name = 'ARENA_CENTER_POND_WATER';
    m.userData.noCastShadow = true;
    m.castShadow = false;
    m.receiveShadow = true;
    m.renderOrder = 1;
    group.add(m);
    return m;
  })();

  // B. Tall Swaying Sculta 3D Cattail Water Rushes (`Pond_Cattail_Reeds` + `Pond_Cattail_Heads`, 2 instanced draws!)
  const pondReedAnchors = [];
  (() => {
    const rushRand = mulberry32(0xCA77A11);
    const reedGeo = extractScultaGeom('Pond_Cattail_Reeds');
    const headGeo = extractScultaGeom('Pond_Cattail_Heads');
    const placements = [];
    for (let i = 0; i < 72; i++) {
      const ang = (i / 72) * Math.PI * 2 + (rushRand() - 0.5) * 0.14;
      // Leave two small natural muddy entry openings on the west & south-east banks so cars can splash right in!
      if ((ang > 2.65 && ang < 3.55) || (ang > 5.25 && ang < 5.95)) continue;
      const lobe = 1.0 + 0.14 * Math.sin(ang * 2.0 + 0.6) + 0.08 * Math.cos(ang * 3.0 - 0.9);
      const rf = 0.88 + rushRand() * 0.34;
      const bx = CENTER_POND_X + Math.cos(ang) * CENTER_POND_RX * lobe * rf;
      const by = CENTER_POND_Y + Math.sin(ang) * CENTER_POND_RY * lobe * rf;
      const gz = groundZBlender(bx, by);
      const sc = 0.88 + rushRand() * 0.55;
      placements.push({ bx, by, gz, sc, yaw: rushRand() * Math.PI * 2 });
      if (i % 2 === 0) pondReedAnchors.push([bx, gz + 0.85, -by]);
    }
    if (reedGeo && headGeo && placements.length > 0) {
      const makeRushMat = (name, colRgb, rough) => {
        const m = track(new T.MeshStandardNodeMaterial({ roughness: rough, metalness: 0.0, envMapIntensity: 0.22 }));
        m.name = name;
        const hFlex = clamp(positionLocal.y.div(1.5), 0.0, 1.0);
        const wOff = evalOrganicWind(vec2(positionWorld.x, positionWorld.z), uTime, uWindStrength, {
          baseAmp: 0.16, gustScale: 0.04, gustSpeed: 0.24, swayFreq: 1.35, flutterAmp: 0.03, flutterFreq: 3.1,
        });
        m.positionNode = positionLocal.add(vec3(wOff.x.mul(hFlex.mul(hFlex)), float(0.0), wOff.y.mul(hFlex.mul(hFlex))));
        const tipSun = mix(float(0.68), float(1.14), smoothstep(0.12, 0.92, hFlex));
        m.colorNode = vec3(...colRgb).mul(tipSun).mul(cloudShade(vec2(positionWorld.x, positionWorld.z)));
        return m;
      };
      const reedMat = makeRushMat('SCULTA_POND_REEDS_TSL', [0.16, 0.28, 0.11], 0.66);
      const headMat = makeRushMat('SCULTA_CATTAIL_HEADS_TSL', [0.20, 0.10, 0.05], 0.92);
      const rInst = new T.InstancedMesh(track(reedGeo), reedMat, placements.length);
      const hInst = new T.InstancedMesh(track(headGeo), headMat, placements.length);
      rInst.name = 'ARENA_POND_CATTAIL_REEDS';
      hInst.name = 'ARENA_POND_CATTAIL_HEADS';
      rInst.castShadow = true;
      rInst.receiveShadow = true;
      const d = new T.Object3D();
      placements.forEach((p, idx) => {
        d.position.set(p.bx, p.gz - 0.06, -p.by);
        d.rotation.set(0, p.yaw, 0);
        d.scale.set(p.sc, p.sc * 1.12, p.sc);
        d.updateMatrix();
        rInst.setMatrixAt(idx, d.matrix);
        hInst.setMatrixAt(idx, d.matrix);
      });
      rInst.instanceMatrix.needsUpdate = true;
      hInst.instanceMatrix.needsUpdate = true;
      rInst.computeBoundingSphere();
      hInst.computeBoundingSphere();
      group.add(rInst, hInst);
    }
  })();

  // C. Living Infield Ecosystem: Butterflies, Bees, Pond Dragonflies, Sunlit Gnat Swarms & Dusk Fireflies!
  const livingInsects = (() => {
    const sys = createLivingInsectsSystem(T, TSL, {
      name: 'PLACERVILLE_INFIELD_INSECTS',
      flowerAnchors,
      logAnchors:flowerAnchors.filter((_,i)=>i%13===0).concat(pondReedAnchors),
      waterAnchors: pondReedAnchors.length ? pondReedAnchors : [[CENTER_POND_X, pondWaterZ(0.2) + 0.6, -CENTER_POND_Y]],
      butterflyCount: 120,
      beePollenCount: 380,
      dragonflyCount: 48,
      fireflyCount: 220,
      gnatSwarmCount: 540,
      seed: 882026,
    });
    group.add(sys.group);
    return sys;
  })();

  // D. High-Fidelity Sculta Trackside Details (Bolted Fence Anchor Baseplates, Ribbed Oil Drums & Steel Jerrycans!)
  (() => {
    const baseplateGeo = extractScultaGeom('Track_Fence_Baseplate');
    if (baseplateGeo && layout.fencePosts.length > 0) {
      const bpMat = track(new T.MeshStandardNodeMaterial({ color: 0x62666b, roughness: 0.48, metalness: 0.78 }));
      bpMat.name = 'SCULTA_FENCE_BASEPLATE_TSL';
      const bpInst = new T.InstancedMesh(track(baseplateGeo), bpMat, layout.fencePosts.length);
      bpInst.name = 'ARENA_SCULTA_FENCE_BASEPLATES';
      bpInst.userData.noCastShadow = true;
      bpInst.castShadow = false;
      bpInst.receiveShadow = true;
      const d = new T.Object3D();
      layout.fencePosts.forEach((p, idx) => {
        const z = groundZBlender(p.x, p.y);
        d.position.set(p.x, z + WALL_TOP_ABOVE_GROUND - 0.01, -p.y);
        d.rotation.set(0, Math.atan2(p.ny, p.nx), 0);
        d.scale.setScalar(1.0);
        d.updateMatrix();
        bpInst.setMatrixAt(idx, d.matrix);
      });
      bpInst.instanceMatrix.needsUpdate = true;
      bpInst.computeBoundingSphere();
      group.add(bpInst);
    }

    // Only spawn Sculta pit drums if Hero Fairgrounds drums were NOT already mounted at these exact coordinates
    // (eliminates 7 Z-fighting duplicate drums while applying weathered ribbed PBR if Sculta path is active!)
    const drumGeo = !mountedHeroDrums ? extractScultaGeom('Track_Oil_Drum') : null;
    if (drumGeo) {
      const drumCoords = [
        [1.8, -14.8, 0], [2.5, -15.1, 1], [6.2, -14.2, 0],
        [-6.8, -12.0, 1], [-6.2, -12.6, 0], [-14.8, -9.8, 0], [-14.2, -10.5, 1],
      ];
      const scultaDrumRed = createWeatheredDrumMat(vec3(0.157, 0.025, 0.012), 'SCULTA_PIT_DRUM_RED_TSL');
      const scultaDrumBlue = createWeatheredDrumMat(vec3(0.032, 0.070, 0.117), 'SCULTA_PIT_DRUM_BLUE_TSL');
      const redSpots = drumCoords.filter(c => c[2] === 0);
      const blueSpots = drumCoords.filter(c => c[2] === 1);
      const spawnDrumSet = (spots, mat, nm) => {
        if (!spots.length) return;
        const dInst = new T.InstancedMesh(track(drumGeo.clone()), mat, spots.length);
        dInst.name = nm;
        dInst.castShadow = true;
        dInst.receiveShadow = true;
        const d = new T.Object3D();
        spots.forEach(([bx, by], idx) => {
          d.position.set(bx, groundZBlender(bx, by) - 0.01, -by);
          d.rotation.set(0, idx * 1.15, 0);
          d.scale.setScalar(1.0);
          d.updateMatrix();
          dInst.setMatrixAt(idx, d.matrix);
        });
        dInst.instanceMatrix.needsUpdate = true;
        dInst.computeBoundingSphere();
        group.add(dInst);
      };
      spawnDrumSet(redSpots, scultaDrumRed, 'ARENA_SCULTA_PIT_DRUMS_RED');
      spawnDrumSet(blueSpots, scultaDrumBlue, 'ARENA_SCULTA_PIT_DRUMS_BLUE');
    }

    const jerryGeo = extractScultaGeom('Track_Fuel_Jerrycan');
    if (jerryGeo) {
      const jcCoords = [
        [0.15, -10.45, 0.35, 0xb21e18], [1.45, -10.05, -0.52, 0x2d4628],
        [4.95, -14.65, 0.80, 0xb21e18], [5.35, -14.85, 0.22, 0xc89820],
        [-3.90, -13.90, -0.40, 0xb21e18],
      ];
      const jcMat = track(new T.MeshStandardNodeMaterial({ color: 0xffffff, roughness: 0.42, metalness: 0.38 }));
      jcMat.name = 'SCULTA_FUEL_JERRYCANS_TSL';
      const jInst = new T.InstancedMesh(track(jerryGeo), jcMat, jcCoords.length);
      jInst.name = 'ARENA_SCULTA_FUEL_JERRYCANS';
      jInst.castShadow = true;
      jInst.receiveShadow = true;
      const d = new T.Object3D();
      const col = new T.Color();
      jcCoords.forEach(([bx, by, yaw, hex], idx) => {
        d.position.set(bx, groundZBlender(bx, by) - 0.01, -by);
        d.rotation.set(0, yaw, 0);
        d.scale.setScalar(1.05);
        d.updateMatrix();
        jInst.setMatrixAt(idx, d.matrix);
        jInst.setColorAt(idx, col.setHex(hex));
      });
      jInst.instanceMatrix.needsUpdate = true;
      if (jInst.instanceColor) jInst.instanceColor.needsUpdate = true;
      jInst.computeBoundingSphere();
      group.add(jInst);
    }

    // E. Sculta V17 Nature, Rocky Snow-Capped Mountain Crags, Organic Woodland Floor & Infield Trackside Craft!
    const natRand = mulberry32(0x5C017A17);
    const { circles: natFpC, rects: natFpR } = fairgroundFootprints();
    const isNatClear = (bx, by) => {
      for (const c of natFpC) if (Math.hypot(bx - c.x, by - c.y) < c.r + 2.0) return false;
      for (const r of natFpR) if (bx > r.minX - 2.0 && bx < r.maxX + 2.0 && by > r.minY - 2.0 && by < r.maxY + 2.0) return false;
      return true;
    };

    const makeScultaRockMat = (name, { mossAmount = 0.45, alpineSnow = false, pondWaterline = false } = {}) => {
      const m = newMat({ roughness: 0.90, metalness: 0.0 });
      m.name = name;
      const wp = positionWorld;
      const wxz = vec2(wp.x, wp.z);
      const nW = normalize(normalWorldGeometry);
      const camDist = length(wp.sub(cameraPosition));
      const rockPack = alpineSnow ? ALPINE.granite : ALPINE.boulder;
      const rUvA = wxz.div(alpineSnow ? 16.0 : 2.8);
      const rUvB = vec2(wp.x.add(wp.z), wp.y).div(alpineSnow ? 12.0 : 2.4);
      const rCol = mix(texture(rockPack.alb, rUvA).rgb, texture(rockPack.alb, rUvB).rgb, float(0.45));
      const rOrm = mix(texture(rockPack.orm, rUvA), texture(rockPack.orm, rUvB), float(0.45));
      const rNrm = mix(texture(rockPack.nrm, rUvA).xy, texture(rockPack.nrm, rUvB).xy, float(0.45)).mul(2.0).sub(1.0);
      const basePerturbN = perturbWorldNormalRNM(rNrm.x.mul(0.85), rNrm.y.negate().mul(0.85), nW);

      // Iteration 5 (`bottle-sea/src/world/rock.js`): Two-scale 3D noise gradient bumps (clean 2D fallback when absent!)
      const macroFade = alpineSnow
        ? smoothstep(750.0, 1550.0, camDist).oneMinus().mul(0.55).add(0.45)
        : smoothstep(90.0, 320.0, camDist).oneMinus().mul(0.65).add(0.35);
      const fineFade = alpineSnow
        ? smoothstep(240.0, 920.0, camDist).oneMinus()
        : smoothstep(38.0, 180.0, camDist).oneMinus();
      const rockGrad3D = eval3DRockGrad(
        wp,
        alpineSnow ? vec3(0.018, 0.032, 0.018) : vec3(0.18, 0.26, 0.18),
        alpineSnow ? vec3(0.075, 0.11, 0.075) : vec3(0.62, 0.84, 0.62),
        alpineSnow ? float(3.8) : float(3.4),
        alpineSnow ? float(2.6) : float(2.4),
        macroFade,
        fineFade,
      );
      const rockPerturbN = rockGrad3D ? normalize(basePerturbN.sub(rockGrad3D)) : basePerturbN;

      // `bottle-sea` geological strata bedding seams, dark vertical snowmelt/rain runoff streaks & pitted weathered stone!
      const macroN = fbm2(wxz.mul(alpineSnow ? 0.011 : 0.38));
      const detailN = noise2(wxz.mul(alpineSnow ? 0.095 : 1.85));
      const ys = alpineSnow
        ? wp.y.add(macroN.sub(0.5).mul(9.0)).add(wp.x.add(wp.z).mul(0.015))
        : wp.y.add(macroN.sub(0.5).mul(0.85)).add(wp.x.add(wp.z).mul(0.14));
      const seam = alpineSnow
        ? abs(fract(ys.div(3.8).add(detailN.mul(0.32))).sub(0.5))
        : abs(fract(ys.div(0.46).add(detailN.mul(0.28))).sub(0.5));
      const steepFace = float(1.0).sub(pow(max(abs(nW.y), float(1e-4)), float(4.0)));
      const seamDark = smoothstep(alpineSnow ? 0.018 : 0.022, alpineSnow ? 0.082 : 0.095, seam)
        .oneMinus().mul(alpineSnow ? 0.38 : 0.34).mul(steepFace);

      const wSideX = pow(max(abs(nW.x), float(1e-4)), float(4.0));
      const wSideZ = pow(max(abs(nW.z), float(1e-4)), float(4.0));
      const sideMix = wSideX.div(wSideX.add(wSideZ).add(1e-4));
      const streakH = alpineSnow ? 0.052 : 0.55;
      const streakV = alpineSnow ? 0.0065 : 0.085;
      const streakField = mix(
        fbm2(vec2(wp.x.mul(streakH), wp.y.mul(streakV))),
        fbm2(vec2(wp.z.mul(streakH), wp.y.mul(streakV))),
        sideMix,
      );
      const runoffDark = smoothstep(0.48, 0.74, streakField).mul(alpineSnow ? 0.42 : 0.32).mul(steepFace);

      const bedA = fbm2(vec2(float(0.31), ys.mul(alpineSnow ? 0.022 : 0.42)));
      const bedB = noise2(vec2(float(0.67), ys.mul(alpineSnow ? 0.056 : 0.95)));
      const pitRaw = hasNoise3D
        ? sampleN3(wp.mul(alpineSnow ? vec3(0.055, 0.085, 0.055) : vec3(0.32, 0.48, 0.32))).r
        : fbm2(wxz.mul(alpineSnow ? 0.085 : 1.35).add(vec2(wp.y.mul(0.22), wp.y.mul(-0.18))));
      const pitMod = float(0.80).add(smoothstep(0.20, 0.75, pitRaw).mul(0.34));

      let rockTone = alpineSnow
        ? mix(vec3(0.18, 0.20, 0.24), vec3(0.56, 0.52, 0.46), detailN)
        : mix(vec3(0.58, 0.56, 0.52), vec3(0.92, 0.89, 0.84), detailN);
      rockTone = mix(rockTone, alpineSnow ? vec3(0.64, 0.60, 0.54) : vec3(0.82, 0.77, 0.68), smoothstep(0.46, 0.66, bedA).mul(0.34));
      rockTone = mix(rockTone, alpineSnow ? vec3(0.24, 0.25, 0.29) : vec3(0.42, 0.40, 0.38), smoothstep(0.52, 0.72, bedB).mul(0.32));

      const baseRock = rCol
        .mul(rockTone)
        .mul(rOrm.r.mul(0.45).add(0.55))
        .mul(float(1.0).sub(seamDark))
        .mul(float(1.0).sub(runoffDark))
        .mul(pitMod);

      // Wet pond shoreline waterline band (`col * 0.28`, `roughness 0.14`, dark algae fringe & wet sun glint!)
      let hAboveWater = null;
      let wetLine = float(0.0);
      if (pondWaterline) {
        const livePondZ = float(pondWaterZ(0.0)).add(clamp(uWetness, 0.0, 1.0).mul(0.05));
        const lapWave = macroN.sub(0.5).mul(0.07).add(sin(uTime.mul(1.6).add(wp.x.mul(1.3)).add(wp.z.mul(1.1))).mul(0.014));
        hAboveWater = wp.y.sub(livePondZ).sub(lapWave);
        wetLine = smoothstep(0.06, 0.26, hAboveWater).oneMinus();
      }

      // Rich organic Sierra moss on upward faces (`n.y > 0.55`, suppressed inside the wet pond waterline!)
      const mossMask = smoothstep(0.55, 0.86, rockPerturbN.y.add(detailN.sub(0.5).mul(0.24)))
        .mul(float(mossAmount))
        .mul(float(0.62).add(macroN.mul(0.38)))
        .mul(float(1.0).sub(smoothstep(70.0, 150.0, wp.y)))
        .mul(wetLine.oneMinus());
      const mossCol = mix(vec3(0.085, 0.16, 0.045), vec3(0.21, 0.30, 0.095), macroN);
      let col = mix(baseRock, mossCol, mossMask);
      let rough = mix(clamp(rOrm.g, 0.74, 0.96), float(0.92), mossMask.mul(0.70));

      if (pondWaterline && hAboveWater) {
        const algaeRim = smoothstep(-0.08, 0.03, hAboveWater).mul(smoothstep(0.03, 0.14, hAboveWater).oneMinus()).mul(0.52);
        col = mix(col, vec3(0.038, 0.048, 0.018), algaeRim);
        col = mix(col, col.mul(vec3(0.28, 0.27, 0.25)), wetLine);
        rough = mix(rough, float(0.14), wetLine);
      }

      if (alpineSnow) {
        const cragSnowH = smoothstep(184.0, 272.0, wp.y.add(rOrm.b.sub(0.5).mul(36.0)).add(detailN.sub(0.5).mul(30.0)));
        const cragSnowSlope = smoothstep(0.68, 0.86, rockPerturbN.y);
        const capW = clamp(max(smoothstep(0.24, 0.58, cragSnowH.mul(cragSnowSlope)), clamp(uSnowCover, 0.0, 1.0).mul(cragSnowSlope)), 0.0, 0.94);
        const snowC = vec3(.72, .76, .81).mul(macroN.mul(.19).add(.85));
        col = mix(col, snowC, capW);
        rough = mix(rough, float(0.60), capW);
      } else {
        const dynS = clamp(uSnowCover, 0.0, 1.0).mul(smoothstep(0.55, 0.86, rockPerturbN.y)).mul(wetLine.oneMinus());
        col = mix(col, SNOW_COL, dynS);
        rough = mix(rough, float(0.70), dynS);
      }

      const wet = applyWet(col, rough, float(0.55).mul(wetLine.oneMinus()));
      const cShade = cloudShade(wxz);
      m.colorNode = wet.col.mul(cShade);
      m.roughnessNode = pondWaterline ? mix(wet.rough, float(0.14), wetLine) : wet.rough;
      m.metalnessNode = float(0.0);
      m.normalNode = transformNormalToView(rockPerturbN);

      if (pondWaterline) {
        const viewV = normalize(cameraPosition.sub(wp));
        const sunN = normalize(uSunDir);
        const halfV = normalize(viewV.add(sunN));
        const sunFace = smoothstep(0.0, 0.24, dot(nW, sunN)).mul(step(float(0.0), sunN.y));
        const wetGlint = pow(max(dot(rockPerturbN, halfV), float(1e-4)), float(60.0))
          .mul(wetLine).mul(sunFace).mul(uDaylight).mul(0.22);
        const pondSunCol = cloudUniforms?.uSunColor ?? vec3(1.0, 0.84, 0.56);
        m.emissiveNode = pondSunCol.mul(wetGlint).mul(cShade);
      }
      return m;
    };

    // E1) Massive Sculta Stepped Alpine Granite Mountain Crags (LOD rocky cliffs protruding from high ridges & peaks!)
    const cragGeo = extractScultaGeom('Mountain_Granite_Crag');
    if (cragGeo) {
      const cragMat = makeScultaRockMat('SCULTA_MOUNTAIN_CRAGS_TSL', { mossAmount: 0.08, alpineSnow: true });
      const cragSpots = [];
      for (let i = 0; i < 1800 && cragSpots.length < 74; i++) {
        const ang = natRand() * Math.PI * 2;
        const rad = 280.0 + natRand() * 980.0;
        const bx = Math.cos(ang) * rad;
        const by = Math.sin(ang) * rad;
        const off = ovalSignedOffset(bx, by);
        if (off < 260.0 || off > 1280.0) continue;
        const zb = groundZBlender(bx, by);
        if (!Number.isFinite(zb) || zb < 115.0 || zb > 258.0) continue;
        const eps = 4.0;
        const sl = Math.hypot(
          (groundZBlender(bx + eps, by) - groundZBlender(bx - eps, by)) / (2 * eps),
          (groundZBlender(bx, by + eps) - groundZBlender(bx, by - eps)) / (2 * eps),
        );
        if (sl < 0.24) continue;
        if (cragSpots.some(q => Math.hypot(q.bx - bx, q.by - by) < 76.0)) continue;
        cragSpots.push({
          bx, by, zb,
          sx: 2.0 + natRand() * 2.0,
          sy: 0.68 + natRand() * 0.62,
          sz: 1.8 + natRand() * 1.8,
          yaw: natRand() * Math.PI * 2,
          tiltX: (natRand() - 0.5) * 0.24,
          tiltZ: (natRand() - 0.5) * 0.24,
        });
      }
      if (cragSpots.length) {
        const inst = new T.InstancedMesh(track(cragGeo), cragMat, cragSpots.length);
        inst.name = 'ARENA_SCULTA_MOUNTAIN_CRAGS';
        inst.userData.noCastShadow = true;
        inst.castShadow = false;
        inst.receiveShadow = true;
        inst.frustumCulled = false;
        const d = new T.Object3D();
        cragSpots.forEach((s, idx) => {
          d.position.set(s.bx, s.zb - 5.2, -s.by);
          d.rotation.set(s.tiltX, s.yaw, s.tiltZ);
          d.scale.set(s.sx, s.sy, s.sz);
          d.updateMatrix();
          inst.setMatrixAt(idx, d.matrix);
        });
        inst.instanceMatrix.needsUpdate = true;
        inst.computeBoundingSphere();
        group.add(inst);
      }
    }

    // E2) Clustered Sculta Woodland Granite Outcrops (Boulder A + Slab B) across clearings & slopes!
    const bldAGeo = extractScultaGeom('Woodland_Granite_Boulder_A');
    const bldBGeo = extractScultaGeom('Woodland_Granite_Boulder_B');
    if (bldAGeo || bldBGeo) {
      const woodRockMat = makeScultaRockMat('SCULTA_WOODLAND_BOULDERS_TSL', { mossAmount: 0.58, alpineSnow: false });
      const bldASpots = [];
      const bldBSpots = [];
      for (let i = 0; i < 600 && bldASpots.length < 78; i++) {
        const ringD = 15.5 + Math.pow(natRand(), 1.25) * 145.0;
        const pt = ovalRingPoint(ringD, natRand() * ovalRingLength(ringD));
        const bx0 = pt.x + (natRand() - 0.5) * 6.0;
        const by0 = pt.y + (natRand() - 0.5) * 6.0;
        const off = ovalSignedOffset(bx0, by0);
        if (off < 15.0 || off > 165.0 || !isNatClear(bx0, by0)) continue;
        const scA = (0.72 + natRand() * 1.35) * (1.0 + Math.max(0, (off - 50) / 140) * 0.55);
        bldASpots.push({
          x: bx0, y: groundZBlender(bx0, by0) - 0.14 * scA, z: -by0,
          sx: scA, sy: scA * (0.78 + natRand() * 0.42), sz: scA * (0.85 + natRand() * 0.30),
          yaw: natRand() * Math.PI * 2,
          rx: (natRand() - 0.5) * 0.24, rz: (natRand() - 0.5) * 0.24,
        });
        const nComp = 1 + (natRand() > 0.45 ? 1 : 0);
        for (let k = 0; k < nComp && bldBSpots.length < 96; k++) {
          const ca = natRand() * Math.PI * 2;
          const cr = (1.4 + natRand() * 2.2) * scA;
          const cx = bx0 + Math.cos(ca) * cr;
          const cy = by0 + Math.sin(ca) * cr;
          if (ovalSignedOffset(cx, cy) < 14.5 || !isNatClear(cx, cy)) continue;
          const scB = (0.65 + natRand() * 1.15) * (1.0 + Math.max(0, (off - 50) / 140) * 0.45);
          bldBSpots.push({
            x: cx, y: groundZBlender(cx, cy) - 0.10 * scB, z: -cy,
            sx: scB, sy: scB * (0.75 + natRand() * 0.40), sz: scB * (0.82 + natRand() * 0.36),
            yaw: natRand() * Math.PI * 2,
            rx: (natRand() - 0.5) * 0.20, rz: (natRand() - 0.5) * 0.20,
          });
        }
      }
      const spawnRockInst = (geo, spots, nm) => {
        if (!geo || !spots.length) return;
        const inst = new T.InstancedMesh(track(geo), woodRockMat, spots.length);
        inst.name = nm;
        inst.userData.noCastShadow = true;
        inst.castShadow = false;
        inst.receiveShadow = true;
        const d = new T.Object3D();
        spots.forEach((s, idx) => {
          d.position.set(s.x, s.y, s.z);
          d.rotation.set(s.rx, s.yaw, s.rz);
          d.scale.set(s.sx, s.sy, s.sz);
          d.updateMatrix();
          inst.setMatrixAt(idx, d.matrix);
        });
        inst.instanceMatrix.needsUpdate = true;
        inst.computeBoundingSphere();
        group.add(inst);
      };
      spawnRockInst(bldAGeo, bldASpots, 'ARENA_SCULTA_WOODLAND_BOULDERS_A');
      spawnRockInst(bldBGeo, bldBSpots, 'ARENA_SCULTA_WOODLAND_BOULDERS_B');
    }

    // E3) Sculta Fallen Sierra Pine Logs & Flared Tree Stumps across woodland clearings & forest edges!
    const logGeo = extractScultaGeom('Woodland_Fallen_Log');
    const stumpGeo = extractScultaGeom('Woodland_Tree_Stump');
    if (logGeo || stumpGeo) {
      const deadwoodMat = newMat({ roughness: 0.94, metalness: 0.0 });
      deadwoodMat.name = 'SCULTA_WOODLAND_DEADWOOD_TSL';
      const wp = positionWorld;
      const wxz = vec2(wp.x, wp.z);
      const nW = normalize(normalWorldGeometry);
      const bUv = vec2(wp.x.add(wp.z), wp.y).div(1.4);
      const bCol = texture(HS.timber.alb, bUv).rgb.mul(vec3(0.64, 0.54, 0.42));
      const bNrm = texture(HS.timber.nrm, bUv).xy.mul(2.0).sub(1.0);
      const dwN = perturbWorldNormalRNM(bNrm.x.mul(0.75), bNrm.y.negate().mul(0.75), nW);
      const mossTop = smoothstep(0.58, 0.90, dwN.y).mul(0.55);
      const dwCol = mix(bCol, vec3(0.22, 0.34, 0.14), mossTop);
      const dwSnow = clamp(uSnowCover, 0.0, 1.0).mul(smoothstep(0.55, 0.88, dwN.y));
      deadwoodMat.colorNode = mix(dwCol, SNOW_COL, dwSnow).mul(cloudShade(wxz));
      deadwoodMat.roughnessNode = float(0.94);
      deadwoodMat.metalnessNode = float(0.0);
      deadwoodMat.normalNode = transformNormalToView(dwN);

      if (logGeo) {
        const logSpots = [];
        for (let i = 0; i < 320 && logSpots.length < 36; i++) {
          const ringD = 16.0 + Math.pow(natRand(), 1.2) * 110.0;
          const pt = ovalRingPoint(ringD, natRand() * ovalRingLength(ringD));
          const bx = pt.x + (natRand() - 0.5) * 5.0;
          const by = pt.y + (natRand() - 0.5) * 5.0;
          if (ovalSignedOffset(bx, by) < 15.5 || !isNatClear(bx, by)) continue;
          const sc = 0.85 + natRand() * 0.65;
          logSpots.push({ x: bx, y: groundZBlender(bx, by) - 0.06, z: -by, sc, yaw: natRand() * Math.PI * 2 });
        }
        if (logSpots.length) {
          const lInst = new T.InstancedMesh(track(logGeo), deadwoodMat, logSpots.length);
          lInst.name = 'ARENA_SCULTA_FALLEN_LOGS';
          lInst.userData.noCastShadow = true;
          lInst.castShadow = false;
          lInst.receiveShadow = true;
          const d = new T.Object3D();
          logSpots.forEach((s, idx) => {
            d.position.set(s.x, s.y, s.z);
            d.rotation.set(0, s.yaw, 0);
            d.scale.set(s.sc, s.sc, s.sc);
            d.updateMatrix();
            lInst.setMatrixAt(idx, d.matrix);
          });
          lInst.instanceMatrix.needsUpdate = true;
          lInst.computeBoundingSphere();
          group.add(lInst);
        }
      }
      if (stumpGeo) {
        const stumpSpots = [];
        for (let i = 0; i < 360 && stumpSpots.length < 44; i++) {
          const ringD = 15.0 + Math.pow(natRand(), 1.2) * 115.0;
          const pt = ovalRingPoint(ringD, natRand() * ovalRingLength(ringD));
          const bx = pt.x + (natRand() - 0.5) * 5.0;
          const by = pt.y + (natRand() - 0.5) * 5.0;
          if (ovalSignedOffset(bx, by) < 14.8 || !isNatClear(bx, by)) continue;
          const sc = 0.82 + natRand() * 0.72;
          stumpSpots.push({ x: bx, y: groundZBlender(bx, by) - 0.05, z: -by, sc, yaw: natRand() * Math.PI * 2 });
        }
        if (stumpSpots.length) {
          const sInst = new T.InstancedMesh(track(stumpGeo), deadwoodMat, stumpSpots.length);
          sInst.name = 'ARENA_SCULTA_TREE_STUMPS';
          sInst.userData.noCastShadow = true;
          sInst.castShadow = false;
          sInst.receiveShadow = true;
          const d = new T.Object3D();
          stumpSpots.forEach((s, idx) => {
            d.position.set(s.x, s.y, s.z);
            d.rotation.set(0, s.yaw, 0);
            d.scale.set(s.sc, s.sc * (0.85 + (idx % 3) * 0.14), s.sc);
            d.updateMatrix();
            sInst.setMatrixAt(idx, d.matrix);
          });
          sInst.instanceMatrix.needsUpdate = true;
          sInst.computeBoundingSphere();
          group.add(sInst);
        }
      }
    }

    // E3-bis) Wave P5: Offline MIT ProcThreeTree Woodland Storytelling Props (4 instanced draw calls, <18k tris!)
    // Sun-bleached lightning snags, wind-thrown toppled pines, hollow rotting logs & 588-tri granite boulders!
    if (woodlandPropsScene) {
      const snagGeo = extractScultaGeom('Woodland_Lightning_Snag');
      const toppledGeo = extractScultaGeom('Woodland_Toppled_Pine');
      const hollowGeo = extractScultaGeom('Woodland_Hollow_Log');
      const gBoulderGeo = extractScultaGeom('Woodland_Granite_Boulder');
      const splinteredStumpGeo = extractScultaGeom('Woodland_Splintered_Stump');
      const rootFanGeo = extractScultaGeom('Woodland_Root_Fan');
      const mossyTimberGeo = extractScultaGeom('Woodland_Mossy_Timber');

      const heroCaps = heroTrees?.getTrunkCapsules?.() || [];
      const placedFootprints = [];

      const clearOfTrunksAndProps = (pts, padR) => {
        for (let p = 0; p < pts.length; p++) {
          const bx = pts[p][0];
          const by = pts[p][1];
          const wz = -by;
          for (let k = 0; k < heroCaps.length; k++) {
            const cap = heroCaps[k];
            const minD = (cap.radius || 0.5) + padR;
            const dx = cap.wx - bx;
            const dz = cap.wz - wz;
            if (dx * dx + dz * dz < minD * minD) return false;
          }
          for (let j = 0; j < placedFootprints.length; j++) {
            const fp = placedFootprints[j];
            const minD = fp.r + padR;
            const dx = fp.bx - bx;
            const dy = fp.by - by;
            if (dx * dx + dy * dy < minD * minD) return false;
          }
        }
        return true;
      };

      const makeStoryWoodMat = (name, tintRgb, mossAmt = 0.42) => {
        const mat = newMat({ roughness: 0.94, metalness: 0.0 });
        mat.name = name;
        const wp = positionWorld;
        const wxz = vec2(wp.x, wp.z);
        const nW = normalize(normalWorldGeometry);
        const vCol = attribute('color', 'vec3');
        const bUv = vec2(wp.x.add(wp.z), wp.y).div(1.6);
        const bCol = texture(HS.timber.alb, bUv).rgb.mul(vec3(...tintRgb)).mul(vCol.mul(0.85).add(0.15));
        const bNrm = texture(HS.timber.nrm, bUv).xy.mul(2.0).sub(1.0);
        const wN = perturbWorldNormalRNM(bNrm.x.mul(0.82), bNrm.y.negate().mul(0.82), nW);
        const moss = smoothstep(0.56, 0.90, wN.y).mul(mossAmt);
        const baseCol = mix(bCol, vec3(0.24, 0.35, 0.16), moss);
        const snow = clamp(uSnowCover, 0.0, 1.0).mul(smoothstep(0.54, 0.88, wN.y));
        const wet = applyWet(mix(baseCol, SNOW_COL, snow), float(0.94), 0.35);
        mat.colorNode = wet.col.mul(cloudShade(wxz));
        mat.roughnessNode = wet.rough;
        mat.metalnessNode = float(0.0);
        mat.normalNode = transformNormalToView(wN);
        return mat;
      };

      const scatterProp = (geom, mat, name, {
        count, minOff, maxOff, minScale, maxScale, sinkY, padRadius = 1.1, alignSlope = false, castShadow = false,
      }) => {
        if (!geom) return;
        geom.computeBoundingBox();
        const bb = geom.boundingBox;
        const spanX = bb ? (bb.max.x - bb.min.x) : 2.0;
        const spanZ = bb ? (bb.max.z - bb.min.z) : 2.0;
        const longX = spanX >= spanZ;
        const axisMin = bb ? (longX ? bb.min.x : bb.min.z) : -1.0;
        const axisMax = bb ? (longX ? bb.max.x : bb.max.z) : 1.0;
        const axisSpan = Math.max(0.5, axisMax - axisMin);

        const spots = [];
        for (let i = 0; i < count * 90 && spots.length < count; i++) {
          const ringD = minOff + Math.pow(natRand(), 1.15) * (maxOff - minOff);
          const pt = ovalRingPoint(ringD, natRand() * ovalRingLength(ringD));
          const bx = pt.x + (natRand() - 0.5) * 6.0;
          const by = pt.y + (natRand() - 0.5) * 6.0;
          const sc = minScale + natRand() * (maxScale - minScale);
          // L1: Compute footprint sample count from SCALED extent and enforce >= 3 samples whenever alignSlope is set!
          const scaledSpan = axisSpan * sc;
          const sampleCount = alignSlope
            ? (scaledSpan > 4.0 ? 5 : 3)
            : (scaledSpan > 4.0 ? 5 : scaledSpan > 2.2 ? 3 : 1);
          const yaw = natRand() * Math.PI * 2;
          const cy = Math.cos(yaw);
          const sy = Math.sin(yaw);

          // Sample rotated footprint points along the object's full transformed extent BEFORE accepting!
          const samplePts = [];
          let valid = true;
          for (let s = 0; s < sampleCount; s++) {
            const frac = sampleCount === 1 ? 0.5 : (s / (sampleCount - 1));
            const localAxis = (axisMin + frac * axisSpan) * sc;
            const lx = longX ? localAxis : 0;
            const lz = longX ? 0 : localAxis;
            // Three.js Y-rotation maps local (lx, lz) -> world (wx + lx*cy + lz*sy, wz - lx*sy + lz*cy)
            const px = bx + lx * cy + lz * sy;
            const py = by + lx * sy - lz * cy;
            const off = ovalSignedOffset(px, py);
            if (off < minOff - 1.0 || off > maxOff + 4.0 || !isNatClear(px, py)) {
              valid = false;
              break;
            }
            samplePts.push([px, py]);
          }
          if (!valid) continue;
          const effPad = Math.max(padRadius, Math.min(spanX, spanZ) * 0.35 * sc + 0.65);
          if (!clearOfTrunksAndProps(samplePts, effPad)) continue;

          // For long horizontal fallen timber, align roll/pitch smoothly to terrain slope and reject steep bridge drops
          let rotZ = 0;
          let rotX = 0;
          const baseZ = groundZBlender(bx, by);
          if (alignSlope && samplePts.length >= 2) {
            const pA = samplePts[0];
            const pB = samplePts[samplePts.length - 1];
            const zA = groundZBlender(pA[0], pA[1]);
            const zB = groundZBlender(pB[0], pB[1]);
            const dz = zB - zA;
            const horiz = Math.max(1.0, axisSpan * sc);
            const tilt = Math.atan2(dz, horiz);
            if (Math.abs(tilt) > 0.34) continue;
            // Midpoint sag check: reject sharp ridges where middle floats high above endpoints
            const pM = samplePts[Math.floor(samplePts.length / 2)];
            const zM = groundZBlender(pM[0], pM[1]);
            if (Math.abs(zM - 0.5 * (zA + zB)) > 0.55) continue;
            if (longX) rotZ = tilt;
            else rotX = -tilt;
          }

          for (const spPt of samplePts) {
            placedFootprints.push({ bx: spPt[0], by: spPt[1], r: effPad });
          }
          spots.push({ x: bx, y: baseZ - sinkY, z: -by, sc, yaw, rotX, rotZ });
        }
        if (!spots.length) return;
        const inst = new T.InstancedMesh(track(geom), mat, spots.length);
        inst.name = name;
        inst.castShadow = !!castShadow;
        if (!castShadow) inst.userData.noCastShadow = true;
        inst.receiveShadow = true;
        const d = new T.Object3D();
        spots.forEach((s, idx) => {
          d.position.set(s.x, s.y, s.z);
          d.rotation.set(s.rotX, s.yaw, s.rotZ, 'YXZ');
          d.scale.setScalar(s.sc);
          d.updateMatrix();
          inst.setMatrixAt(idx, d.matrix);
        });
        inst.instanceMatrix.needsUpdate = true;
        inst.computeBoundingSphere();
        group.add(inst);
      };

      const snagMat = makeStoryWoodMat('WOODLAND_LIGHTNING_SNAG_TSL', [0.76, 0.72, 0.65], 0.16);
      const toppledMat = makeStoryWoodMat('WOODLAND_TOPPLED_PINE_TSL', [0.58, 0.46, 0.34], 0.52);
      const mossyLogMat = makeStoryWoodMat('WOODLAND_MOSSY_TIMBER_TSL', [0.50, 0.44, 0.32], 0.74);
      const boulderMat = makeScultaRockMat('WOODLAND_GRANITE_BOULDER_TSL', { mossAmount: 0.44, alpineSnow: false });

      scatterProp(snagGeo, snagMat, 'ARENA_WOODLAND_LIGHTNING_SNAGS', {
        count: 4, minOff: 20.5, maxOff: 62.0, minScale: 0.85, maxScale: 1.15, sinkY: 0.25, padRadius: 2.2, alignSlope: false, castShadow: true,
      });
      scatterProp(toppledGeo, toppledMat, 'ARENA_WOODLAND_TOPPLED_PINES', {
        count: 3, minOff: 19.5, maxOff: 58.0, minScale: 0.82, maxScale: 1.05, sinkY: 0.24, padRadius: 1.8, alignSlope: true, castShadow: false,
      });
      scatterProp(hollowGeo, toppledMat, 'ARENA_WOODLAND_HOLLOW_LOGS', {
        count: 4, minOff: 16.5, maxOff: 54.0, minScale: 1.10, maxScale: 1.45, sinkY: 0.10, padRadius: 1.2, alignSlope: true, castShadow: false,
      });
      scatterProp(gBoulderGeo, boulderMat, 'ARENA_WOODLAND_GRANITE_BOULDERS', {
        count: 8, minOff: 16.5, maxOff: 64.0, minScale: 0.75, maxScale: 1.45, sinkY: 0.20, padRadius: 1.3, alignSlope: false, castShadow: false,
      });
      scatterProp(splinteredStumpGeo, snagMat, 'ARENA_WOODLAND_SPLINTERED_STUMPS', {
        count: 7, minOff: 15.8, maxOff: 58.0, minScale: 0.90, maxScale: 1.38, sinkY: 0.12, padRadius: 1.1, alignSlope: false, castShadow: false,
      });
      scatterProp(rootFanGeo, toppledMat, 'ARENA_WOODLAND_ROOT_FANS', {
        count: 5, minOff: 17.0, maxOff: 60.0, minScale: 0.85, maxScale: 1.25, sinkY: 0.18, padRadius: 1.4, alignSlope: false, castShadow: false,
      });
      scatterProp(mossyTimberGeo, mossyLogMat, 'ARENA_WOODLAND_MOSSY_TIMBER', {
        count: 6, minOff: 16.2, maxOff: 56.0, minScale: 1.05, maxScale: 1.45, sinkY: 0.08, padRadius: 1.2, alignSlope: true, castShadow: false,
      });
    }

    // E4) Sculta Center Infield Pond Shoreline Rocks, Drainage Culvert Headwall, Pit Tool Chests & Apex Turn Bollards!
    const pondRockGeo = extractScultaGeom('Infield_Pond_Rock');
    if (pondRockGeo) {
      const pRockMat = makeScultaRockMat('SCULTA_POND_ROCKS_TSL', { mossAmount: 0.68, alpineSnow: false, pondWaterline: true });
      const prSpots = [];
      for (let i = 0; i < 44; i++) {
        const ang = (i / 44) * Math.PI * 2 + (natRand() - 0.5) * 0.20;
        if (Math.abs(Math.sin(ang)) < 0.24) continue;
        const lobe = 1.0 + 0.14 * Math.sin(ang * 2.0 + 0.6) + 0.08 * Math.cos(ang * 3.0 - 0.9);
        const rf = 0.88 + natRand() * 0.28;
        const bx = CENTER_POND_X + Math.cos(ang) * CENTER_POND_RX * lobe * rf;
        const by = CENTER_POND_Y + Math.sin(ang) * CENTER_POND_RY * lobe * rf;
        const sc = 0.55 + natRand() * 0.82;
        prSpots.push({
          x: bx, y: groundZBlender(bx, by) - 0.05 * sc, z: -by,
          sx: sc, sy: sc * (0.68 + natRand() * 0.42), sz: sc * (0.82 + natRand() * 0.34),
          yaw: natRand() * Math.PI * 2,
        });
      }
      if (prSpots.length) {
        const prInst = new T.InstancedMesh(track(pondRockGeo), pRockMat, prSpots.length);
        prInst.name = 'ARENA_SCULTA_POND_ROCKS';
        prInst.castShadow = true;
        prInst.receiveShadow = true;
        const d = new T.Object3D();
        prSpots.forEach((s, idx) => {
          d.position.set(s.x, s.y, s.z);
          d.rotation.set(0, s.yaw, 0);
          d.scale.set(s.sx, s.sy, s.sz);
          d.updateMatrix();
          prInst.setMatrixAt(idx, d.matrix);
        });
        prInst.instanceMatrix.needsUpdate = true;
        prInst.computeBoundingSphere();
        group.add(prInst);
      }
    }

    const culvertGeo = extractScultaGeom('Infield_Culvert_Headwall');
    if (culvertGeo) {
      const cwMat = track(new T.MeshStandardNodeMaterial({ color: 0x7a766d, roughness: 0.90, metalness: 0.06 }));
      cwMat.name = 'SCULTA_CULVERT_HEADWALL_TSL';
      const cwMesh = new T.Mesh(track(culvertGeo), cwMat);
      cwMesh.name = 'ARENA_SCULTA_CULVERT_HEADWALL';
      // Nestled cleanly into the North pond shoreline so both West & East mud-splash drive-ins stay 100% open!
      const cx = 24.0, cy = 9.3;
      cwMesh.position.set(cx, groundZBlender(cx, cy) - 0.05, -cy);
      cwMesh.rotation.set(0, Math.PI, 0);
      cwMesh.castShadow = true;
      cwMesh.receiveShadow = true;
      group.add(cwMesh);
    }

    const chestGeo = extractScultaGeom('Infield_Tool_Chest');
    if (chestGeo) {
      // Generate clean box-projected UVs (Infield_Tool_Chest has no TEXCOORD_0) so 512x512 drawer/handle PBR maps crisply!
      applyBoxProjectedUvs(chestGeo, {
        minX: -0.47, maxX: 0.47,
        minY: 0.10, maxY: 1.04,
        minZ: -0.27, maxZ: 0.25,
      });
      const tcMat = createWeatheredToolboxMat('SCULTA_TOOL_CHEST_TSL', { isStandingChest: true });
      // Rotate +PI so the sculpted 3D recessed drawers & chrome pulls on -Z face toward the paddock & camera!
      const tcCoords = [
        [1.15, -13.8, Math.PI + 0.28],
        [-13.85, -13.1, Math.PI - 0.35],
      ];
      const tcInst = new T.InstancedMesh(track(chestGeo), tcMat, tcCoords.length);
      tcInst.name = 'ARENA_SCULTA_TOOL_CHESTS';
      tcInst.castShadow = true;
      tcInst.receiveShadow = true;
      const d = new T.Object3D();
      tcCoords.forEach(([bx, by, yaw], idx) => {
        d.position.set(bx, groundZBlender(bx, by) - 0.01, -by);
        d.rotation.set(0, yaw, 0);
        d.scale.setScalar(1.0);
        d.updateMatrix();
        tcInst.setMatrixAt(idx, d.matrix);
      });
      tcInst.instanceMatrix.needsUpdate = true;
      tcInst.computeBoundingSphere();
      group.add(tcInst);
    }

    // F. Wave F6b: Cracked Weathered Paddock Tarmac Overlay + Crumbling Concrete/Asphalt Curb Edge!
    //    Sharpens high-contrast alligator/linear asphalt cracks, dusty Sierra soil carry-out & oil/tire
    //    wear mottling across the tarmac staging apron (locked bit-exact to terrain height, zero Z-fighting!).
    {
      const NX = 56, NY = 24;
      const minX = -23.0, maxX = 26.0, minY = -25.0, maxY = -5.0;
      const vNX = NX + 1, vNY = NY + 1;
      const pos = new Float32Array(vNX * vNY * 3);
      const nrm = new Float32Array(vNX * vNY * 3);
      const uvs = new Float32Array(vNX * vNY * 2);
      const keep = new Uint8Array(vNX * vNY);
      for (let j = 0; j < vNY; j++) {
        const by = minY + (j / NY) * (maxY - minY);
        for (let i = 0; i < vNX; i++) {
          const bx = minX + (i / NX) * (maxX - minX);
          const k = j * vNX + i;
          pos[k * 3 + 0] = bx;
          pos[k * 3 + 1] = groundZBlender(bx, by) + 0.009;
          pos[k * 3 + 2] = -by;
          nrm[k * 3 + 0] = 0; nrm[k * 3 + 1] = 1; nrm[k * 3 + 2] = 0;
          uvs[k * 2 + 0] = (bx - minX) / (maxX - minX);
          uvs[k * 2 + 1] = (by - minY) / (maxY - minY);
          if (tarmacPadMask(bx, by) > 0.02) keep[k] = 1;
        }
      }
      const idx = [];
      for (let j = 0; j < NY; j++) {
        for (let i = 0; i < NX; i++) {
          const a = j * vNX + i, b = a + 1, c = a + vNX, d = c + 1;
          if (!keep[a] && !keep[b] && !keep[c] && !keep[d]) continue;
          idx.push(a, b, d, a, d, c);
        }
      }
      if (idx.length > 0) {
        const padGeom = new T.BufferGeometry();
        padGeom.setAttribute('position', new T.BufferAttribute(pos, 3));
        padGeom.setAttribute('normal', new T.BufferAttribute(nrm, 3));
        padGeom.setAttribute('uv', new T.BufferAttribute(uvs, 2));
        padGeom.setIndex(idx);
        padGeom.computeBoundingSphere();
        track(padGeom);

        const padMat = newMat({
          roughness: 0.88,
          metalness: 0.0,
          transparent: true,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
          envMapIntensity: 0.22,
        });
        padMat.name = 'ARENA_PADDOCK_TARMAC_WEATHERING_TSL';

        if (opts.sampleGroundHeight) {
          const vx = positionLocal.x, vz = positionLocal.z;
          padMat.positionNode = vec3(vx, opts.sampleGroundHeight(vx, vz).add(0.009), vz);
        }

        const wp = positionWorld;
        const wx = wp.x, wz = wp.z, by = wz.negate();
        const wxz = vec2(wx, wz);

        // Analytical rounded-box tarmac pad mask (1:1 mirror of terrain-height.mjs::tarmacPadMask)
        const q1 = max(abs(vec2(wx.add(4.0), by.add(15.1))).sub(vec2(13.1, 4.9)), vec2(0.0, 0.0));
        const dMain = length(q1).sub(2.4);
        const q2 = max(abs(vec2(wx.sub(15.5), by.add(19.2))).sub(vec2(5.7, 1.6)), vec2(0.0, 0.0));
        const dEast = length(q2).sub(1.8);
        const edgeWob = sin(wx.mul(0.42).add(by.mul(0.37))).mul(0.24).add(cos(wx.mul(0.91).sub(by.mul(0.76))).mul(0.14));
        const tarmM = smoothstep(-0.65, 0.95, min(dMain, dEast).add(edgeWob)).oneMinus();

        // 1) Razor-thin jagged spiderweb asphalt hairline fractures (0.004..0.016, NEVER thick cartoon ribbons!)
        const wCrack = fbm2(wxz.mul(0.58).add(vec2(4.7, -8.3)));
        const wJagged = fbm2(wxz.mul(2.90).add(vec2(-6.1, 4.3)));
        const pCrack = wxz
          .add(vec2(wCrack.sub(0.5).mul(0.76), wCrack.sub(0.5).mul(-0.72)))
          .add(vec2(wJagged.sub(0.5).mul(0.14), wJagged.sub(0.5).mul(-0.14)));
        const crackZone = mix(float(0.46), float(1.0), smoothstep(0.24, 0.66, fbm2(wxz.mul(0.14).add(vec2(-3.2, 5.9)))));
        const evalCrackField = (p) => {
          const c1 = abs(fbm2(p.mul(0.92).add(vec2(1.3, 6.2))).sub(0.5)).mul(2.0);
          const c2 = abs(fbm2(p.mul(2.15).add(vec2(-9.4, 3.8))).sub(0.5)).mul(2.0);
          const c3 = abs(noise2(p.mul(4.20).add(vec2(5.7, -2.9))).sub(0.5)).mul(2.0);
          const primary = smoothstep(0.004, 0.016, c1).oneMinus();
          const alligator = smoothstep(0.004, 0.014, c2).oneMinus().mul(0.76);
          const spiderweb = smoothstep(0.004, 0.012, c3).oneMinus().mul(smoothstep(0.0, 0.16, c1).oneMinus()).mul(0.62);
          const shoulder = smoothstep(0.012, 0.036, c1).oneMinus().mul(primary.oneMinus()).mul(0.52);
          return {
            crack: clamp(max(primary, max(alligator, spiderweb)), 0.0, 1.0).mul(crackZone),
            shoulder: shoulder.mul(crackZone),
          };
        };
        const cf0 = evalCrackField(pCrack);
        const cfX = evalCrackField(pCrack.add(vec2(0.025, 0.0))).crack;
        const cfZ = evalCrackField(pCrack.add(vec2(0.0, 0.025))).crack;

        // 2) High-frequency asphalt aggregate speckle micro-grain + dusty Sierra soil carry-out drift!
        const dustNoise = fbm2(wxz.mul(0.24).add(vec2(12.4, -3.1)));
        const gritNoise = noise2(wxz.mul(1.85));
        const aggMicro = noise2(wxz.mul(28.0));
        const aggFine = noise2(wxz.mul(11.5).add(vec2(7.3, -4.1)));
        const aggSpeckle = aggMicro.mul(0.62).add(aggFine.mul(0.38));
        const aggTone = float(0.74).add(aggSpeckle.mul(0.56));
        const aggX = noise2(wxz.add(vec2(0.015, 0.0)).mul(28.0));
        const aggZ = noise2(wxz.add(vec2(0.0, 0.015)).mul(28.0));
        const rimBelt = smoothstep(0.08, 0.56, tarmM).mul(smoothstep(0.52, 0.96, tarmM).oneMinus());
        const windDustDrift = smoothstep(0.46, 0.84, dustNoise).mul(smoothstep(0.22, 0.85, tarmM)).mul(0.48);
        const dustAmt = clamp(rimBelt.mul(float(0.55).add(dustNoise.mul(0.45))).add(windDustDrift), 0.0, 0.88);

        // 3) Subtle dark oil/grease & tire-turn wear mottling around parked pit trucks, drums & workbench
        const dWaterTruck = length(vec2(wx.add(11.2).div(3.8), by.add(10.8).div(2.2)));
        const dTowTruck = length(vec2(wx.add(2.8).div(3.6), by.add(12.8).div(2.2)));
        const dDrumBench = length(vec2(wx.sub(1.8).div(3.4), by.add(14.5).div(2.6)));
        const truckOilZone = max(
          smoothstep(0.45, 1.35, dWaterTruck).oneMinus(),
          max(smoothstep(0.45, 1.35, dTowTruck).oneMinus(), smoothstep(0.40, 1.30, dDrumBench).oneMinus().mul(0.78)),
        );
        const oilMottle = truckOilZone.mul(smoothstep(0.28, 0.72, fbm2(wxz.mul(0.58).add(vec2(-3.2, 5.4)))));
        const tireWear = smoothstep(0.38, 0.78, fbm2(wxz.mul(0.16).add(vec2(8.1, 2.7)))).mul(0.32);

        // Compose tactile aggregate-speckled asphalt, weathered crack shoulders, warm dust, oil wear & razor hairline cracks
        let col = vec3(0.095, 0.092, 0.088).mul(float(0.84).add(gritNoise.mul(0.26))).mul(aggTone);
        col = mix(col, vec3(0.24, 0.22, 0.195), cf0.shoulder.mul(0.62));
        col = mix(col, vec3(0.28, 0.20, 0.125).mul(float(0.85).add(gritNoise.mul(0.30))), dustAmt);
        col = mix(col, vec3(0.018, 0.018, 0.020), clamp(oilMottle.mul(0.84).add(tireWear), 0.0, 0.88));
        col = mix(col, vec3(0.008, 0.008, 0.010), cf0.crack.mul(0.98));

        let rough = mix(float(0.84), float(0.95), dustAmt).add(aggMicro.sub(0.5).mul(0.14));
        rough = mix(rough, float(0.46), oilMottle.mul(0.72));
        rough = mix(rough, float(0.95), cf0.crack);

        const wet = applyWet(col, clamp(rough, 0.35, 0.98), 0.68);
        const snow = clamp(uSnowCover, 0.0, 1.0).mul(0.65);
        padMat.colorNode = mix(wet.col, SNOW_COL, snow).mul(cloudShade(wxz));
        padMat.roughnessNode = mix(wet.rough, float(0.72), snow);
        padMat.metalnessNode = float(0.0);
        // Crisp hairline crack-bevel + tactile aggregate micro-grit normal perturbation!
        const nPad = perturbWorldNormalRNM(
          cfX.sub(cf0.crack).mul(-0.42).add(aggX.sub(aggMicro).mul(0.16)),
          cfZ.sub(cf0.crack).mul(-0.42).add(aggZ.sub(aggMicro).mul(0.16)),
          vec3(0.0, 1.0, 0.0),
        );
        padMat.normalNode = transformNormalToView(nPad);

        // Crisp dark hairline crack contrast (0.76) + tactile aggregate grain + dusty edge carry-out & oil wear!
        const aggAlpha = clamp(float(0.14).add(abs(aggSpeckle.sub(0.5)).mul(0.42)), 0.0, 0.36);
        const effectAlpha = clamp(
          cf0.crack.mul(0.76)
            .add(cf0.shoulder.mul(0.16))
            .add(dustAmt.mul(0.66))
            .add(oilMottle.mul(0.50))
            .add(tireWear.mul(0.30))
            .add(aggAlpha),
          0.0,
          0.88,
        );
        padMat.opacityNode = effectAlpha.mul(smoothstep(0.04, 0.22, tarmM));

        const padMesh = new T.Mesh(padGeom, padMat);
        padMesh.name = 'ARENA_PADDOCK_TARMAC_WEATHERING';
        padMesh.castShadow = false;
        padMesh.receiveShadow = true;
        group.add(padMesh);
      }

      // Scattered chipped concrete/asphalt curb stones, loose tarmac rubble & small foreground aggregate pebbles (1 draw!)
      const curbRand = mulberry32(0xC02B570E);
      const curbSpots = [];
      for (let attempt = 0; attempt < 2600 && curbSpots.length < 165; attempt++) {
        const bx = -22.5 + curbRand() * 48.0;
        const by = -24.5 + curbRand() * 19.0;
        const tm = tarmacPadMask(bx, by);
        if (tm < 0.16 || tm > 0.58) continue;
        if (ovalSignedOffset(bx, by) > -8.2) continue;
        const sc = 0.45 + curbRand() * 1.15;
        curbSpots.push({
          x: bx, y: groundZBlender(bx, by) + 0.008 * sc, z: -by,
          sx: sc * (0.9 + curbRand() * 0.65),
          sy: sc * (0.34 + curbRand() * 0.28),
          sz: sc * (0.75 + curbRand() * 0.55),
          yaw: curbRand() * Math.PI * 2,
          tilt: (curbRand() - 0.5) * 0.24,
        });
      }
      // Subtle loose gravel pebbles & asphalt aggregate chips scattered across the cracked foreground tarmac edge (`nb_target_01`!)
      for (let attempt = 0, added = 0; attempt < 1800 && added < 155; attempt++) {
        const bx = -19.5 + curbRand() * 34.0;
        const by = -22.6 + curbRand() * 9.5;
        const tm = tarmacPadMask(bx, by);
        if (tm < 0.32) continue;
        if (ovalSignedOffset(bx, by) > -8.2) continue;
        // Cluster loose pebbles organically along cracked patches & left/foreground apron edge
        const cl = valueNoise(bx * 0.48 + 2.3, by * 0.48 - 5.1);
        if (cl < 0.42 && curbRand() > 0.25) continue;
        const sc = 0.17 + curbRand() * 0.30;
        curbSpots.push({
          x: bx, y: groundZBlender(bx, by) + 0.009 + 0.006 * sc, z: -by,
          sx: sc * (0.85 + curbRand() * 0.65),
          sy: sc * (0.32 + curbRand() * 0.28),
          sz: sc * (0.75 + curbRand() * 0.60),
          yaw: curbRand() * Math.PI * 2,
          tilt: (curbRand() - 0.5) * 0.28,
        });
        added++;
      }
      if (curbSpots.length > 0) {
        const rawChunk = new T.IcosahedronGeometry(0.095, 0);
        const cPos = rawChunk.attributes.position;
        for (let i = 0; i < cPos.count; i++) {
          const vx = cPos.getX(i), vy = cPos.getY(i), vz = cPos.getZ(i);
          const f = 0.78 + 0.36 * Math.sin(vx * 31.0 + vy * 19.0) * Math.cos(vz * 27.0);
          cPos.setXYZ(i, vx * 1.25 * f, vy * 0.52 * f, vz * 0.96 * f);
        }
        rawChunk.computeVertexNormals();
        const chunkGeom = track(rawChunk);
        const chunkMat = newMat({ roughness: 0.92, metalness: 0.0, envMapIntensity: 0.16 });
        chunkMat.name = 'ARENA_PADDOCK_CURB_CHUNKS_TSL';
        const cCol = attribute('aCurbCol', 'vec3');
        const cWet = applyWet(cCol, float(0.92), 0.75);
        const cSnow = clamp(uSnowCover, 0.0, 1.0).mul(smoothstep(0.5, 0.88, normalize(normalWorld).y));
        chunkMat.colorNode = mix(cWet.col, SNOW_COL, cSnow).mul(cloudShade(vec2(positionWorld.x, positionWorld.z)));
        chunkMat.roughnessNode = mix(cWet.rough, float(0.72), cSnow);

        const cInst = new T.InstancedMesh(chunkGeom, chunkMat, curbSpots.length);
        cInst.name = 'ARENA_PADDOCK_CURB_CHUNKS';
        cInst.castShadow = false;
        cInst.receiveShadow = true;
        const cCols = new Float32Array(curbSpots.length * 3);
        const cPal = [0x6e6a63, 0x827b70, 0x54514c, 0x91836f, 0x454340];
        const tmpC = new T.Color();
        const d = new T.Object3D();
        curbSpots.forEach((s, idx) => {
          d.position.set(s.x, s.y, s.z);
          d.rotation.set(s.tilt, s.yaw, -s.tilt);
          d.scale.set(s.sx, s.sy, s.sz);
          d.updateMatrix();
          cInst.setMatrixAt(idx, d.matrix);
          tmpC.setHex(cPal[idx % cPal.length]);
          tmpC.offsetHSL((curbRand() - 0.5) * 0.02, (curbRand() - 0.5) * 0.04, (curbRand() - 0.5) * 0.08);
          cCols[idx * 3 + 0] = tmpC.r;
          cCols[idx * 3 + 1] = tmpC.g;
          cCols[idx * 3 + 2] = tmpC.b;
        });
        chunkGeom.setAttribute('aCurbCol', new T.InstancedBufferAttribute(cCols, 3));
        cInst.instanceMatrix.needsUpdate = true;
        cInst.computeBoundingSphere();
        group.add(cInst);
      }
    }

    const bollardGeo = extractScultaGeom('Track_Turn_Bollard');
    if (bollardGeo) {
      const tbMat = track(new T.MeshStandardNodeMaterial({ color: 0xd44614, roughness: 0.46, metalness: 0.14 }));
      tbMat.name = 'SCULTA_TURN_BOLLARDS_TSL';
      const bSpots = [];
      for (const p of sampleOvalRing(-8.65, 16.0)) {
        if (Math.abs(p.x) < 28.0) continue;
        bSpots.push({ x: p.x, y: groundZBlender(p.x, p.y) - 0.02, z: -p.y, yaw: Math.atan2(p.ny, p.nx) });
      }
      if (bSpots.length) {
        const tbInst = new T.InstancedMesh(track(bollardGeo), tbMat, bSpots.length);
        tbInst.name = 'ARENA_SCULTA_TURN_BOLLARDS';
        tbInst.castShadow = true;
        tbInst.receiveShadow = true;
        const d = new T.Object3D();
        bSpots.forEach((s, idx) => {
          d.position.set(s.x, s.y, s.z);
          d.rotation.set(0, s.yaw, 0);
          d.scale.setScalar(1.0);
          d.updateMatrix();
          tbInst.setMatrixAt(idx, d.matrix);
        });
        tbInst.instanceMatrix.needsUpdate = true;
        tbInst.computeBoundingSphere();
        group.add(tbInst);
      }
    }

    // Hooded Sculta Start-Light Pods mounted cleanly along the Start/Finish gantry crossbar (1 instanced draw!)
    const podGeo = extractScultaGeom('Track_StartLight_Pod');
    if (podGeo) {
      const outG = toBlenderAt(GANTRY.bx, GANTRY.by);
      const zIn = groundZBlender(GANTRY.bx + outG.nx * GANTRY.innerLegOffset, GANTRY.by + outG.ny * GANTRY.innerLegOffset);
      const zOut = groundZBlender(GANTRY.bx + outG.nx * GANTRY.outerLegOffset, GANTRY.by + outG.ny * GANTRY.outerLegOffset);
      const lampZ = Math.max(zIn, zOut) + GANTRY.clearance - 0.54;
      const podMat = track(new T.MeshStandardNodeMaterial({ color: 0x202226, roughness: 0.48, metalness: 0.65 }));
      podMat.name = 'SCULTA_STARTLIGHT_PODS_TSL';
      const pInst = new T.InstancedMesh(track(podGeo), podMat, 5);
      pInst.name = 'ARENA_SCULTA_STARTLIGHT_PODS';
      pInst.castShadow = true;
      pInst.receiveShadow = true;
      const d = new T.Object3D();
      for (let i = 0; i < 5; i++) {
        const along = (i - 2) * 1.32;
        const lx = GANTRY.bx + outG.nx * along;
        const ly = GANTRY.by + outG.ny * along;
        d.position.set(lx, lampZ - 0.21, -ly);
        d.rotation.set(0, Math.PI * 0.5, 0);
        d.scale.setScalar(1.18);
        d.updateMatrix();
        pInst.setMatrixAt(i, d.matrix);
      }
      pInst.instanceMatrix.needsUpdate = true;
      pInst.computeBoundingSphere();
      group.add(pInst);
    }
  })();

  // =============================================================================================
  await opts.yieldToMenu?.();
  // 5d. Octahedral impostor forest (lazy: octahedral-trees.mjs pulls in the full tree/bake stack)
  // =============================================================================================
  const windbreaks = windbreakMap(nearWindTrees, forestLayout);
  const forestGroup = new T.Group();
  forestGroup.name = 'ARENA_OCTAHEDRAL_FOREST';
  group.add(forestGroup);
  let forestImpostors = null;
  let forestError = null;
  const forestTexPromises = [];
  const forestReady = import('./octahedral-trees.mjs').then(mod => {
    const loadForestTex = (rel, srgb) => {
      const before = texPromises.length;
      const tex = loadTex(rel, srgb);
      forestTexPromises.push(...texPromises.slice(before));
      return tex;
    };
    const loadAtlasTex = (rel, srgb) => {
      const tex = loadForestTex(rel, srgb);
      tex.flipY = false; // Exact top-down row-0 layout matching WebGPU RenderTarget & bake_gta6_forest_impostors.py!
      tex.wrapS = T.ClampToEdgeWrapping;
      tex.wrapT = T.ClampToEdgeWrapping;
      tex.minFilter = T.LinearMipmapLinearFilter;
      tex.magFilter = T.LinearFilter;
      tex.anisotropy = 8;
      return tex;
    };
    // 6-Species Offline Blender Cycles RTX OptiX 2048^2 (256 px/cell, 67% less total atlas VRAM, per-cell coverage mips!)
    // Exact single-radius bounds & 8-strip UV hulls from `web/textures/impostors/impostor_meta.json` (up to 59.8% overdraw saved!).
    const atlasMaps = index => {
      const stem = `textures/impostors/${forestSpecies[index]}`;
      return {
        prebakedAlbedo: loadAtlasTex(stem + '_alb.webp', true),
        prebakedNormal: loadAtlasTex(stem + '_nrm_ao.webp', false),
        prebakedSss: loadAtlasTex(stem + '_sss.webp', false),
      };
    };
    const specs = [
      {
        name: 'California Black Oak',
        proto: 0,
        evergreen: false,
        tintRgb: [0.96, 1.00, 0.92],
        ...atlasMaps(0),
        prebakedMeta: {
          gridN: 8, atlasSize: 2048, centerY: 4.5609, radius: 8.2675,
          strips: [[0.1581, 0.8536], [0.0683, 0.9122], [0.0409, 0.9513], [0.0136, 0.9864], [0.0136, 0.9864], [0.0136, 0.9864], [0.0214, 0.9747], [0.0878, 0.9161]],
        },
      },
      {
        name: 'Ponderosa Pine Spire',
        proto: 1,
        evergreen: true,
        tintRgb: [0.92, 0.98, 0.92],
        ...atlasMaps(1),
        prebakedMeta: {
          gridN: 8, atlasSize: 2048, centerY: 11.3295, radius: 12.5266,
          strips: [[0.1816, 0.8184], [0.1777, 0.8184], [0.1777, 0.8184], [0.1777, 0.8184], [0.1816, 0.8184], [0.1894, 0.8028], [0.2558, 0.7481], [0.3183, 0.6778]],
        },
      },
      {
        name: 'Incense Cedar',
        proto: 2,
        evergreen: true,
        tintRgb: [0.90, 0.98, 0.94],
        ...atlasMaps(2),
        prebakedMeta: {
          gridN: 8, atlasSize: 2048, centerY: 10.3739, radius: 12.4695,
          strips: [[0.2167, 0.7794], [0.2167, 0.7794], [0.2167, 0.7794], [0.2206, 0.7755], [0.2323, 0.7677], [0.2363, 0.7638], [0.3027, 0.6934], [0.3378, 0.6583]],
        },
      },
      {
        name: 'Old-Growth Wide Ponderosa Pine',
        proto: 3,
        evergreen: true,
        tintRgb: [0.94, 0.98, 0.90],
        ...atlasMaps(3),
        prebakedMeta: {
          gridN: 8, atlasSize: 2048, centerY: 12.1847, radius: 13.5852,
          strips: [[0.1659, 0.8341], [0.1464, 0.8536], [0.1464, 0.8536], [0.1464, 0.8536], [0.1464, 0.8536], [0.1698, 0.8302], [0.2206, 0.8028], [0.2597, 0.7364]],
        },
      },
      {
        name: 'Alpine Douglas Fir Spire',
        proto: 4,
        evergreen: true,
        tintRgb: [0.88, 0.98, 0.96],
        ...atlasMaps(4),
        prebakedMeta: {
          gridN: 8, atlasSize: 2048, centerY: 11.3422, radius: 12.5337,
          strips: [[0.2323, 0.7638], [0.2323, 0.7638], [0.2323, 0.7638], [0.2323, 0.7598], [0.2441, 0.7598], [0.2441, 0.7442], [0.3144, 0.6817], [0.3456, 0.6544]],
        },
      },
      {
        name: 'Sierra Foothill Golden Oak',
        proto: 5,
        evergreen: false,
        tintRgb: [1.02, 1.00, 0.90],
        ...atlasMaps(5),
        prebakedMeta: {
          gridN: 8, atlasSize: 2048, centerY: 4.3199, radius: 8.5646,
          strips: [[0.1347, 0.8653], [0.0566, 0.9278], [0.0409, 0.963], [0.0253, 0.9786], [0.0253, 0.9786], [0.0253, 0.9786], [0.0448, 0.9552], [0.08, 0.9161]],
        },
      },
    ];

    // Unified 3-Tier Camera-Distance + Spatial Sierra Mountain Forest:
    //   - LOD0 (`0..114 m`): Exact 6-species Blender 3D `hero-sierra-trees.glb` (IGN screen-door fade-out 86..114 m)
    //   - LOD1 (`86..440 m`): Exact matching 6-species 8-strip Octahedral Impostors (Hero Ring twins fade IN 86..114 m +
    //                         all hillside forest trees `offset 52..440 m`!)
    //   - LOD2 (`420..1,350 m`): Multi-species distant mountain ridge cards sampling our 4K alpine conifer atlases!
    // M4: Strict exclusive LOD1/LOD2 boundary at 440.0 m (ZERO double-rendered 410..440 m overlap!)
    const midPlacements = [
      ...(heroTrees.impostorTwins || []),
      ...forestLayout.filter((t, idx) => t.offset >= 52.0 && t.offset < 440.0 && !promotedForestIndices.has(idx)),
    ];
    const farPlacements = forestLayout.filter(t => t.offset >= 440.0);
    const ridgeRand = mulberry32(0x700051E2);
    const ridgeE = FOREST.extent;
    for (let attempt = 0; attempt < 36000 && farPlacements.length < 4400; attempt++) {
      const ang = ridgeRand() * Math.PI * 2;
      const rad = Math.sqrt(440 * 440 + ridgeRand() * (ridgeE * ridgeE - 440 * 440));
      const x = Math.cos(ang) * rad;
      const y = Math.sin(ang) * rad;
      if (Math.abs(x) > ridgeE || Math.abs(y) > ridgeE) continue;
      const off = ovalSignedOffset(x, y);
      if (off < 440.0) continue;
      const zb = groundZBlender(x, y);
      if (!Number.isFinite(zb)) continue;
      // Organic alpine forest clustering: carve natural granite avalanche chutes & rocky cliff faces!
      const eps = 5.0;
      const sl = Math.hypot(
        (groundZBlender(x + eps, y) - groundZBlender(x - eps, y)) / (2 * eps),
        (groundZBlender(x, y + eps) - groundZBlender(x, y - eps)) / (2 * eps),
      );
      if (sl > 0.56) continue;
      const alpineGrove = valueNoise(x * 0.0085 + 2.1, y * 0.0085 - 3.7) * 0.65
        + valueNoise(x * 0.024 - 1.5, y * 0.024 + 6.3) * 0.35;
      if (alpineGrove < 0.28 && ridgeRand() > 0.14) continue;
      // Authentic Sierra Nevada alpine timberline (~195..225 m): taper cleanly into rocky snow-capped summits!
      const timberJitter = 196.0 + Math.sin(x * 0.011 + y * 0.009) * 24.0;
      if (zb > timberJitter + 16.0) continue;
      const timberTaper = zb > timberJitter - 42.0
        ? Math.max(0.42, Math.min(1.0, (timberJitter + 16.0 - zb) / 58.0))
        : 1.0;
      if (zb > timberJitter - 14.0 && ridgeRand() > timberTaper * 0.80) continue;
      const rSp = ridgeRand();
      // Multi-age alpine stands: mix tall emergent old-growth spires with shorter regenerating mid-story conifers!
      const ageFactor = ridgeRand() < 0.22 ? (0.62 + ridgeRand() * 0.35) : (0.95 + ridgeRand() * 0.88);
      farPlacements.push({
        x, y, zBase: zb, offset: off,
        species: rSp < 0.42 ? 4 : rSp < 0.72 ? 2 : 1,
        scale: ageFactor * timberTaper,
        aspectY: 0.96 + ridgeRand() * 0.34,
        yaw: ridgeRand() * Math.PI * 2,
        tint: ridgeRand(),
        cellCol: Math.floor(ridgeRand() * 8),
        lean: (ridgeRand() - 0.5) * 0.14,
        slopeDrop: 2.0,
      });
    }

    forestImpostors = mod.createBiomeOctahedralImpostors(T, TSL, renderer, {
      name: 'ARENA_FOREST_IMPOSTORS',
      speciesSpecs: specs,
      placements: midPlacements,
      uTime,
      uSnowCover,
      uSunDir,
      uTreeWind,
      cloudUniforms,
      atlasSize: 2048,
      lodFadeSpan: heroTrees.lodFadeSpan ?? 48.0,
      uLodRangeScale: heroTrees.uLodRangeScale ?? null,
      uMainCameraPos: heroTrees.uMainCameraPos ?? null,
      uHasMainCam: heroTrees.uHasMainCam ?? null,
    });
    forestGroup.add(forestImpostors.group);

    // Multi-species 1-view 2-tri distant Sierra ridge conifer cards (3 species: Douglas Fir spire,
    // Incense Cedar full-skirt, Old-Growth Broad Pine -> genuine alpine ridge variety in 3 draws!).
    // H3: Sample ONLY pure-horizon perimeter cells (`dy === 0.0`, 0 deg ground-level elevation across 8 azimuths,
    // NEVER overhead row 3!) and anchor card size/centerY directly to `prebakedMeta` so ridge crowns sit rooted!
    if (farPlacements.length > 0) {
      const HORIZON_RIDGE_CELLS = [
        [0, 7], // West  (cx=0, cy=0 -> row=7)
        [0, 4], // WSW   (cx=0, cy=3 -> row=4)
        [0, 0], // South (cx=0, cy=7 -> row=0)
        [3, 0], // SSE   (cx=3, cy=7 -> row=0)
        [7, 0], // East  (cx=7, cy=7 -> row=0)
        [7, 3], // ENE   (cx=7, cy=4 -> row=3)
        [7, 7], // North (cx=7, cy=0 -> row=7)
        [4, 7], // NNW   (cx=4, cy=0 -> row=7)
      ];
      const ridgeGroups = [
        {
          tag: 'DOUGLAS_FIR',
          spec: specs[4] || specs[1],
          items: farPlacements.filter(tr => tr.species === 4),
          lowTint: [0.84, 0.95, 0.80], highTint: [0.70, 0.90, 0.88],
        },
        {
          tag: 'CEDAR',
          spec: specs[2] || specs[1],
          items: farPlacements.filter(tr => tr.species === 2),
          lowTint: [0.88, 0.96, 0.76], highTint: [0.76, 0.92, 0.84],
        },
        {
          tag: 'PINE_WIDE',
          spec: specs[3] || specs[1],
          items: farPlacements.filter(tr => tr.species !== 4 && tr.species !== 2),
          lowTint: [0.94, 0.97, 0.74], highTint: [0.80, 0.93, 0.80],
        },
      ];
      const idM = new T.Matrix4();
      for (const rg of ridgeGroups) {
        if (!rg.items.length || !rg.spec?.prebakedAlbedo) continue;
        const meta = rg.spec.prebakedMeta || { radius: 12.5, centerY: 11.2, atlasSize: 2048 };
        const cardSpan = meta.radius * 2.0;
        const cardGeom = track(new T.PlaneGeometry(cardSpan, cardSpan, 1, 1));
        const cPos = new Float32Array(rg.items.length * 4);
        const cMeta = new Float32Array(rg.items.length * 4);
        for (let i = 0; i < rg.items.length; i++) {
          const tr = rg.items[i];
          const sc = tr.scale ?? 1.25;
          const ay = tr.aspectY ?? 1.08;
          const hCell = HORIZON_RIDGE_CELLS[(tr.cellCol ?? i) % HORIZON_RIDGE_CELLS.length];
          cPos[i * 4 + 0] = tr.x;
          cPos[i * 4 + 1] = (tr.zBase - 1.5) + meta.centerY * sc * ay;
          cPos[i * 4 + 2] = -tr.y;
          cPos[i * 4 + 3] = sc;
          cMeta[i * 4 + 0] = tr.tint ?? 0.5;
          cMeta[i * 4 + 1] = ay;
          cMeta[i * 4 + 2] = hCell[0] + hCell[1] * 8;
          cMeta[i * 4 + 3] = tr.lean ?? 0.0;
        }
        const aPos = new T.InstancedBufferAttribute(cPos, 4);
        const aMeta = new T.InstancedBufferAttribute(cMeta, 4);
        const ridgeMat = new T.MeshPhysicalNodeMaterial({
          roughness: 0.94,
          metalness: 0.0,
          specularIntensity: 0.03,
          side: T.DoubleSide,
          envMapIntensity: 0.30,
        });
        ridgeMat.name = `ARENA_DISTANT_RIDGE_${rg.tag}_TSL`;
        ridgeMat.alphaTest = 0.28;
        ridgeMat.alphaToCoverage = true;
        const instPos = TSL.instancedBufferAttribute(aPos);
        const instMeta = TSL.instancedBufferAttribute(aMeta);
        const centerW = instPos.xyz;
        const sc = instPos.w;
        const viewDir = normalize(cameraPosition.sub(centerW));
        const camRight = normalize(TSL.cross(vec3(0.0, 1.0, 0.0), viewDir));
        const rUvIn = uv();
        const ridgeFlex = smoothstep(0.12, 0.98, rUvIn.y);
        const ridgeGust = tslCommon.treeWindOffset(vec2(centerW.x, centerW.z), uTime, uTreeWind);
        const ridgeHoriz = ridgeGust.x.mul(camRight.x).add(ridgeGust.y.mul(camRight.z));
        const ridgeSway = ridgeHoriz.mul(ridgeFlex).mul(ridgeFlex).mul(sc);
        const trunkLean = instMeta.w.mul(rUvIn.y).mul(10.0).mul(sc);
        ridgeMat.positionNode = centerW
          .add(camRight.mul(positionLocal.x.mul(sc).add(ridgeSway).add(trunkLean)))
          .add(vec3(0.0, positionLocal.y.mul(sc).mul(instMeta.y), 0.0));
        const packedCell = floor(instMeta.z);
        const cellRow = floor(packedCell.div(8.0));
        const cellCol = packedCell.sub(cellRow.mul(8.0));
        const rUv = vec2(
          cellCol.add(clamp(rUvIn.x, 0.015, 0.985)).div(8.0),
          cellRow.add(clamp(float(1.0).sub(rUvIn.y), 0.015, 0.985)).div(8.0),
        );
        // Sample explicit ~128 px/cell mip (`level 1.0` on 2048^2 atlas, `level 2.0` on 4096^2) for crisp far ridges!
        const ridgeAtlasSz = rg.spec.prebakedMeta?.atlasSize || 2048;
        const ridgeMipLvl = Math.max(0.0, Math.log2(Math.max(1024, ridgeAtlasSz) / 1024));
        const samp = texture(rg.spec.prebakedAlbedo, rUv).level(float(ridgeMipLvl));
        const tVar = instMeta.x.sub(0.5);
        const altT = smoothstep(85.0, 210.0, centerW.y);
        const altTint = mix(vec3(...rg.lowTint), vec3(...rg.highTint), altT);
        const crownShade = mix(float(0.72), float(1.04), smoothstep(0.08, 0.88, rUvIn.y));
        const baseRgb = clamp(
          samp.rgb.mul(1.58).mul(altTint).mul(vec3(
            float(1.0).add(tVar.mul(0.20)),
            float(1.0).add(tVar.mul(0.14)),
            float(1.0).sub(tVar.mul(0.14)),
          )).mul(crownShade),
          vec3(0.0),
          vec3(0.52),
        );
        const alpineFrost = smoothstep(172.0, 224.0, centerW.y).mul(smoothstep(0.55, 0.95, rUvIn.y)).mul(0.42);
        const snowW = clamp(max(uSnowCover.mul(smoothstep(0.35, 0.95, rUvIn.y)).mul(0.72), alpineFrost), 0.0, 0.82);
        const ridgeFinalCol = mix(baseRgb, SNOW_COL, snowW).mul(cloudShade(vec2(centerW.x, centerW.z)));
        ridgeMat.colorNode = ridgeFinalCol;
        // Wrap the card normal around a conical crown. The sun lights
        // one edge at grazing angles and the upward-facing tips at noon.
        // Backlit foliage transmits a little sunlight through the thin top.
        const side = camRight.mul(rUvIn.x.sub(.5).mul(1.75));
        const crown = viewDir.mul(.39).add(side);
        const canopy = vec3(crown.x, ridgeFlex.mul(.28).add(.44), crown.z);
        const through = max(dot(viewDir, uSunDir).negate(), 0)
          .mul(ridgeFlex).mul(uDaylight).mul(cloudUniforms?.uSunCloudTrans ?? 1);
        ridgeMat.emissiveNode = ridgeFinalCol.mul(cloudUniforms?.uSunColor ?? vec3(1)).mul(through).mul(.34);
        ridgeMat.opacityNode = smoothstep(0.28, 0.60, samp.a);
        ridgeMat.normalNode = transformNormalToView(normalize(canopy));
        disposables.push(ridgeMat);
        const ridgeMesh = new T.InstancedMesh(cardGeom, ridgeMat, rg.items.length);
        ridgeMesh.name = `ARENA_DISTANT_RIDGE_${rg.tag}`;
        ridgeMesh.frustumCulled = false;
        ridgeMesh.castShadow = false;
        ridgeMesh.receiveShadow = false;
        for (let i = 0; i < rg.items.length; i++) ridgeMesh.setMatrixAt(i, idM);
        ridgeMesh.instanceMatrix.needsUpdate = true;
        forestGroup.add(ridgeMesh);
      }
    }

    for (const s of specs) { track(s.trunkGeom); track(s.foliageGeom); }
  }).catch(err => {
    forestError = err;
    console.warn('[arena-world] octahedral forest unavailable:', err?.message || err);
  });

  let rebakePromise = null;
  function readyAndRebake(sunDir = null) {
    if (sunDir && owned.sunDir) owned.sunDir.value.copy(sunDir).normalize();
    if (!rebakePromise) {
      rebakePromise = (async () => {
        await forestReady;
        if (!forestImpostors) return false;
        // Pre-baked offline Cycles impostors need ZERO GPU rebake and ZERO 2.6 s boot stall:
        // cap wait at 350 ms so textures stream in immediately without holding back the loading screen!
        await Promise.race([
          Promise.all(forestTexPromises),
          new Promise(r => setTimeout(r, 350)),
        ]);
        return true;
      })();
    }
    return rebakePromise;
  }

  const octahedralForest = {
    group: forestGroup,
    readyAndRebake,
    update(dt = 0, snowCover = null, sunDirVec = null, windStrength = null) {
      void dt; // time is owned by the arena update(); don't double-advance it here
      update({ dt: 0, snowCover, sunDir: sunDirVec, windStrength });
    },
    getStats() {
      return forestImpostors?.getStats() ?? { pending: !forestError, error: forestError ? String(forestError.message || forestError) : null, totalImpostors: 0 };
    },
  };

  // =============================================================================================
  // Runtime API
  // =============================================================================================
  let litState = -1;
  let greenState = -1;
  function setCountdownLights(litCount = 0, isGreen = false) {
    const lit = Math.max(0, Math.min(5, Math.round(Number(litCount) || 0)));
    const green = isGreen ? 1 : 0;
    if (lit === litState && green === greenState) return;
    litState = lit; greenState = green;
    gantry.uLit.value = lit;
    gantry.uGreen.value = green;
  }
  setCountdownLights(0, false);

  let elapsed = 0;
  function updateCamera({ cameraPos = null, camera = null, dt = 0 } = {}) {
    heroTrees?.update?.({ cameraPos, camera, dt });
    if (cameraPos) updateFixtures?.(cameraPos);
  }
  function update({ dt = 0, time = null, wetness = null, snowCover = null, pondRain = 0, rainIntensity = 0, airC = 18, sunElevationDeg = null, floodDemand = 0, daylight = null, sunDir = null, windStrength = null, canopyX = null, canopyZ = null, cameraPos = null, camera = null, vehicles = null, onHaySmash = null } = {}) {
    elapsed = time ?? elapsed + Math.min(0.05, Math.max(0, dt || 0));
    uTime.value = elapsed;
    const fallbackSpeed = (windStrength ?? uWindStrength.value) * 2.9;
    advanceTreeWind(Math.min(dt, 0.05), canopyX ?? UNIFIED_WIND_DIR[0] * fallbackSpeed,
      canopyZ ?? UNIFIED_WIND_DIR[1] * fallbackSpeed);
    if (cameraPos || camera) heroTrees?.update?.({ cameraPos, camera, dt });
    else heroTrees?.update?.();
    if (windStrength != null) uWindStrength.value = Math.max(0.25, Math.min(3.5, windStrength));
    if (wetness != null && owned.wetness) owned.wetness.value = wetness;
    if (wetness != null) microLife?.update?.({ wetness });
    if (snowCover != null && owned.snowCover) owned.snowCover.value = snowCover;
    uFloodDemand.value = floodDemand;
    if (cameraPos) updateFixtures?.(cameraPos);
    if (daylight != null && owned.daylight) owned.daylight.value = daylight;
    if (owned.sunDir) {
      if (sunDir) owned.sunDir.value.copy(sunDir).normalize();
      else if (cloudUniforms?.uLightDir?.value) owned.sunDir.value.copy(cloudUniforms.uLightDir.value).normalize();
      else if (cloudUniforms?.uSunDir?.value) owned.sunDir.value.copy(cloudUniforms.uSunDir.value).normalize();
    }
    const bloom = Math.min(1,Math.max(0,(airC-2)/12))*(1-(snowCover??0));
    uBloomSeason.value += (bloom-uBloomSeason.value)*(1-Math.exp(-Math.max(0,dt)*.64));
    uPondRain.value = pondRain;
    const driftStep = Math.min(.05,Math.max(0,dt))*.081;
    uDrift.value.x += uTreeWind.value.x*driftStep;
    uDrift.value.y += uTreeWind.value.y*driftStep;
    if (pondWake.update(dt,vehicles)) wakeMap.needsUpdate = true;
    livingInsects?.update?.({
      time: elapsed,
      // The shadow caster is the moon after dusk, so its Y is not a solar clock.
      sunElevationDeg: sunElevationDeg ?? (sunDir ? Math.asin(Math.max(-1, Math.min(1, sunDir.y))) * (180 / Math.PI) : 18),
      rainIntensity,airC,snowCover,vehicles,wind:uTreeWind.value,
      sunDir: sunDir || null,
    });
    // RD-5: Destructible infield hay bales react physically when any derby car clips them!
    if (hayInstRef && hayBaleStates.length > 0 && dt > 0) {
      const stepDt = Math.min(0.05, dt);
      let hayDirty = false;
      const vList = vehicles || [];
      for (let i = 0; i < hayBaleStates.length; i++) {
        const b = hayBaleStates[i];
        if (b.cooldown > 0) b.cooldown = Math.max(0, b.cooldown - stepDt);
        for (let vi = 0; vi < vList.length; vi++) {
          const car = vList[vi];
          const spd = car.speed ?? 0;
          if (spd < 3.5 || b.cooldown > 0) continue;
          const dx = b.x - car.x;
          const dz = b.z - car.z;
          if (dx * dx + dz * dz < 2.35) {
            const dLen = Math.hypot(dx, dz) || 1;
            const kick = Math.min(13.5, Math.max(4.5, spd * 0.72));
            b.vx = (car.vx ?? 0) * 0.45 + (dx / dLen) * kick;
            b.vz = (car.vz ?? 0) * 0.45 + (dz / dLen) * kick;
            b.vy = 2.4 + kick * 0.28;
            b.wx = (dz / dLen) * 5.2;
            b.wy = 3.8 * (i % 2 ? 1 : -1);
            b.wz = -(dx / dLen) * 5.2;
            b.awake = true;
            b.cooldown = 0.45;
            onHaySmash?.(b.x, b.y, b.z, b.vx, b.vz);
            break;
          }
        }
        if (!b.awake) continue;
        b.vy -= 13.8 * stepDt;
        b.x += b.vx * stepDt;
        b.y += b.vy * stepDt;
        b.z += b.vz * stepDt;
        b.rx += b.wx * stepDt;
        b.ry += b.wy * stepDt;
        b.rz += b.wz * stepDt;
        const floorY = groundZBlender(b.x, -b.z) + 0.34;
        if (b.y <= floorY) {
          b.y = floorY;
          if (Math.abs(b.vy) > 1.2) {
            b.vy = -b.vy * 0.28;
            b.vx *= 0.62;
            b.vz *= 0.62;
            b.wx *= 0.55;
            b.wy *= 0.55;
            b.wz *= 0.55;
          } else {
            b.vy = 0;
            b.vx *= 0.76;
            b.vz *= 0.76;
            b.rx *= 0.80;
            b.rz *= 0.80;
            b.wx *= 0.5;
            b.wy *= 0.5;
            b.wz *= 0.5;
            if (b.vx * b.vx + b.vz * b.vz < 0.04) b.awake = false;
          }
        }
        hayObjTmp.position.set(b.x, b.y, b.z);
        hayObjTmp.rotation.set(b.rx, b.ry, b.rz);
        hayObjTmp.updateMatrix();
        hayInstRef.setMatrixAt(i, hayObjTmp.matrix);
        hayDirty = true;
      }
      if (hayDirty) hayInstRef.instanceMatrix.needsUpdate = true;
    }
    if (cameraPos && infieldGrass?.group?.visible) {
      const lead = vehicles && vehicles.length > 0 ? vehicles[0] : null;
      if (lead && Number.isFinite(lead.x) && Number.isFinite(lead.z)) {
        const dx = lead.x - cameraPos.x;
        const dz = lead.z - cameraPos.z;
        const d = Math.hypot(dx, dz) || 1;
        infieldGrass.update({ x: lead.x + (dx / d) * 4.5, z: lead.z + (dz / d) * 4.5 });
      } else {
        infieldGrass.update(cameraPos);
      }
    }
  }

  function getStats() {
    let drawCalls = 0;
    let triangles = 0;
    group.traverse(o => {
      if (!o.isMesh || !o.visible) return;
      drawCalls++;
      const g = o.geometry;
      const tris = (g.index ? g.index.count : g.attributes.position.count) / 3;
      triangles += tris * (o.isInstancedMesh ? o.count : 1);
    });
    return {
      drawCalls,
      triangles: Math.round(triangles),
      barrierRingSamples: layout.ring.length,
      barrierRingLengthM: Number(barrierRingLen.toFixed(2)),
      fencePosts: layout.fencePosts.length,
      tyreWallStacks: layout.tyreStacks.length,
      innerTyreBundles: ARENA_INNER_TYRES.length,
      vergeClumps: vergeMesh.count,
      skirtTriangles: skirtMesh.geometry.index.count / 3,
      backdrop: { ...backdropStats, batchedMeshes: batchResult.beforeMeshes, drawCallsAfterBatch: batchResult.afterMeshes },
      forestTrees: forestLayout.length,
      treeWind: uTreeWind.value.toArray(),
      meadow: meadowStats,
      pond: {...pondWake.stats(), rain:uPondRain.value},
      insects: livingInsects.getStats(),
      forest: octahedralForest.getStats(),
      countdown: { lit: litState, green: !!greenState },
    };
  }

  let disposed = false;
  function dispose() {
    if (disposed) return;
    disposed = true;
    scene?.remove(group);
    scene?.remove(dynamicPropsGroup);
    for (const d of disposables) d.dispose?.();
    for (const t of ownedTextures) t.dispose?.();
    infieldGrass?.dispose?.();
    forestImpostors?.group?.traverse(o => {
      if (o.isMesh) { o.geometry?.dispose?.(); o.material?.dispose?.(); }
    });
  }

  scene?.add(group);
  scene?.add(dynamicPropsGroup);
  // Freeze static arena matrices after initial world-matrix compose (skips ~10K unnecessary matrix checks/frame!)
  group.updateMatrixWorld(true);
  group.traverse(o => {
    if (o === infieldGrass?.group) return;
    let p = o.parent;
    while (p) {
      if (p === infieldGrass?.group) return;
      p = p.parent;
    }
    o.matrixAutoUpdate = false;
  });

  const pushTreeImpact = (wx, wz, dirX = 1, dirZ = 0, strength = 1.0, radius = 28.0) => {
    heroTrees?.pushImpact?.(wx, wz, dirX, dirZ, strength, radius);
  };
  const clearTreeImpacts = () => {
    heroTrees?.clearImpacts?.();
  };
  const getHeroTrunkCapsules = () => heroTrees?.getTrunkCapsules?.() || [];

  return { group, floorLights, windbreaks, dynamicPropsGroup, octahedralForest, heroTrees, grassShells, infieldGrass, microLife, getFloodlightAnchors, setCountdownLights, pushTreeImpact, clearTreeImpacts, getHeroTrunkCapsules, update, updateCamera, readyAndRebake, getStats, dispose };
}
