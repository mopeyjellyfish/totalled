// Camera-following, world-snapped ring-grid instancing (Ghost of Tsushima GDC 2021 style).
//
// Every instance of a ring InstancedMesh maps `instanceIndex` -> an integer world cell around the
// camera's snapped cell. All randomness (jitter, yaw, scale, fade threshold) is derived from the
// integer world cell id, never from the instance index, so blades stay bolted to world space while
// the camera moves (instances just get recycled at the trailing edge). Zero swimming.
//
// The JS mirrors (`computeRingGridCell`, `ringGridJitteredXZ`, `hash22JS`) exist so the snapping
// math can be unit tested without a GPU. Keep them in lockstep with the TSL version.

import { createTslCommon } from './tsl-common.mjs';

/** Fraction of a cell the per-cell jitter may move an instance (keeps instances inside their cell). */
export const RING_GRID_JITTER = 0.92;

function fract(x) {
  return x - Math.floor(x);
}

/** JS mirror of tsl-common `hash22` (Dave Hoskins, sin-free). Float64 here vs f32 on the GPU. */
export function hash22JS(px, py) {
  let x = fract(px * 0.1031);
  let y = fract(py * 0.1030);
  let z = fract(px * 0.0973);
  const d = x * (y + 33.33) + y * (z + 33.33) + z * (x + 33.33);
  x += d;
  y += d;
  z += d;
  return [fract((x + y) * z), fract((x + z) * y)];
}

/**
 * Pure JS mirror of the TSL cell mapping.
 * @returns {{ ix:number, iz:number, cellX:number, cellZ:number, centerX:number, centerZ:number }}
 *   `cellX/cellZ` are integer world cell ids, `centerX/centerZ` the cell centre in world metres.
 */
export function computeRingGridCell(idx, gridN, spacing, camX, camZ) {
  const iz = Math.floor((idx + 0.5) / gridN);
  const ix = idx - iz * gridN;
  const half = Math.floor(gridN / 2);
  const cellX = Math.floor(camX / spacing) + (ix - half);
  const cellZ = Math.floor(camZ / spacing) + (iz - half);
  return {
    ix,
    iz,
    cellX,
    cellZ,
    centerX: (cellX + 0.5) * spacing,
    centerZ: (cellZ + 0.5) * spacing,
  };
}

/** World XZ of an instance after deterministic per-cell jitter (JS mirror of the TSL path). */
export function ringGridJitteredXZ(cellX, cellZ, spacing, seed = 1.0) {
  const [hx, hy] = hash22JS(cellX + seed, cellZ + seed);
  return [
    (cellX + 0.5 + (hx - 0.5) * RING_GRID_JITTER) * spacing,
    (cellZ + 0.5 + (hy - 0.5) * RING_GRID_JITTER) * spacing,
  ];
}

/**
 * Largest outer radius a ring can use without the square grid's edge showing
 * (one cell of margin for jitter).
 */
export function maxRingRadius(gridN, spacing) {
  return gridN * spacing * 0.5 - spacing;
}

/**
 * TSL placement for one ring. Call inside a material's vertex graph.
 *
 * @param {object} TSL  three/tsl namespace
 * @param {object} o
 * @param {number} o.gridN        instances per side (InstancedMesh count = gridN * gridN)
 * @param {number} o.spacing      world metres per cell
 * @param {number} [o.innerRadius=0]   fade-in radius (0 disables the inner fade entirely)
 * @param {number} [o.innerFade]       width of the inner fade band (default 22% of innerRadius, >= 2 cells)
 * @param {number} [o.outerRadius=40]  fully faded-out radius
 * @param {Node}   o.uCamXZ       vec2 uniform: camera world (x, z)
 * @param {number} [o.seed=1.0]   per-ring hash decorrelation
 * @returns {{ worldXZ:Node, cellId:Node, hash4:Node, ringScale:Node, dist:Node }}
 */
export function createRingGridPlacement(TSL, {
  gridN,
  spacing,
  innerRadius = 0,
  innerFade = null,
  outerRadius = 40,
  uCamXZ,
  seed = 1.0,
} = {}) {
  if (!(gridN > 0) || !(spacing > 0)) throw new Error('createRingGridPlacement: gridN and spacing must be > 0');
  if (!uCamXZ) throw new Error('createRingGridPlacement: uCamXZ uniform is required');
  const { float, vec2, vec4, instanceIndex, floor, length, smoothstep, mix } = TSL;
  const { hash22 } = createTslCommon(TSL);

  const half = Math.floor(gridN / 2);
  const idx = float(instanceIndex);
  // +0.5 keeps the f32 divide from landing a hair under an integer row boundary
  const iz = floor(idx.add(0.5).div(gridN));
  const ix = idx.sub(iz.mul(gridN));
  // Integer cell = snapped camera cell + integer offset. Never re-derived from world position.
  const camCell = floor(uCamXZ.div(spacing));
  const cellId = camCell.add(vec2(ix.sub(half), iz.sub(half)));

  const h0 = hash22(cellId.add(seed));
  const h1 = hash22(cellId.mul(1.37).add(seed + 17.13));
  const hash4 = vec4(h0.x, h0.y, h1.x, h1.y);

  const worldXZ = cellId.add(0.5).add(h0.sub(0.5).mul(RING_GRID_JITTER)).mul(spacing);
  const dist = length(worldXZ.sub(uCamXZ));

  // Outer fade: per-instance start in [0.70, 0.86] * R (mean 0.78 R), always hitting 0 at R,
  // so the boundary dissolves blade by blade instead of popping as a hard circle.
  const outLo = mix(float(outerRadius * 0.70), float(outerRadius * 0.86), hash4.w);
  let ringScale = smoothstep(outLo, float(outerRadius), dist).oneMinus();

  if (innerRadius > 0) {
    const fade = innerFade ?? Math.max(spacing * 2.0, innerRadius * 0.22);
    // Per-instance full-height point in [inner - 0.3 fade, inner]; still strictly above the low edge.
    const inLo = float(innerRadius - fade);
    const inHi = float(innerRadius).sub(hash4.w.mul(fade * 0.3));
    ringScale = ringScale.mul(smoothstep(inLo, inHi, dist));
  }

  return { worldXZ, cellId, hash4, ringScale, dist };
}
