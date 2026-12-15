// Ecological Mother-Tree Grove Clustering & O(1) Linked-List Spatial Separation Grid.
// Adapted from SamG-Coder/ProcThreeTree `src/forest/plan.js` (MIT License;
// Copyright (c) 2026 SamG-Coder and contributors).
//
// Produces natural Sierra woodland groves where species cluster around well-separated mother trees,
// share microclimate warmth/stature coherence, mix ~19% understory saplings, and share a unified
// spatial clearance grid with subsequent forest fill passes.

import { mulberry32 } from './tsl-common.mjs';

/**
 * Create a fast O(1) linked-list 2D spatial hash grid for enforcing minimum tree clearance
 * across both ecological grove placement and any subsequent forest fill passes.
 */
export function createSpatialClearanceGrid(maxRadius, cellSize = 6.0) {
  const cSize = Math.max(2.0, Number(cellSize) || 6.0);
  const edge = Math.ceil(Math.max(10, Number(maxRadius) || 100) / cSize) + 2;
  const stride = edge * 2 + 1;
  const heads = new Int32Array(stride * stride).fill(-1);
  const next = [];
  const xs = [];
  const ys = [];

  const cellOf = (x, y) => {
    const cx = Math.floor(x / cSize) + edge;
    const cy = Math.floor(y / cSize) + edge;
    if (cx < 0 || cy < 0 || cx >= stride || cy >= stride) return -1;
    return cx + stride * cy;
  };

  function clearance(x, y, maxCheck = cSize * 2) {
    const idx = cellOf(x, y);
    if (idx < 0) return maxCheck;
    const rCells = Math.max(1, Math.ceil(maxCheck / cSize));
    const cx0 = Math.floor(x / cSize) + edge;
    const cy0 = Math.floor(y / cSize) + edge;
    const minX = Math.max(0, cx0 - rCells);
    const maxX = Math.min(stride - 1, cx0 + rCells);
    const minY = Math.max(0, cy0 - rCells);
    const maxY = Math.min(stride - 1, cy0 + rCells);
    let bestSq = maxCheck * maxCheck;
    for (let gy = minY; gy <= maxY; gy++) {
      const row = gy * stride;
      for (let gx = minX; gx <= maxX; gx++) {
        for (let id = heads[row + gx]; id !== -1; id = next[id]) {
          const dx = xs[id] - x;
          const dy = ys[id] - y;
          const d2 = dx * dx + dy * dy;
          if (d2 < bestSq) bestSq = d2;
        }
      }
    }
    return Math.sqrt(bestSq);
  }

  function insert(x, y) {
    const idx = cellOf(x, y);
    if (idx < 0) return -1;
    const id = xs.length;
    xs.push(x);
    ys.push(y);
    next.push(heads[idx]);
    heads[idx] = id;
    return id;
  }

  return {
    cellSize: cSize,
    clearance,
    insert,
    get size() { return xs.length; },
  };
}

/**
 * Generate ecologically clustered woodland tree placements inside a radial annulus `[minRadius, maxRadius]`
 * using O(1) linked-list cell clearance checks (zero uniform grid rows).
 */
export function planEcologicalGrovePlacements({
  count = 160,
  minRadius = 52,
  maxRadius = 380,
  minSpacing = 6.5,
  grouping = 0.72,
  saplingFraction = 0.19,
  speciesPool = [1, 2, 3, 4, 0, 5],
  seed = 73401,
  acceptFn = null,
  clearanceGrid = null,
} = {}) {
  const targetCount = Math.max(0, Math.floor(Number(count) || 0));
  if (targetCount === 0) return [];
  const pool = Array.isArray(speciesPool) && speciesPool.length > 0 ? speciesPool : [1];
  const rand = mulberry32(seed);
  const grid = clearanceGrid || createSpatialClearanceGrid(maxRadius, Math.max(2.0, minSpacing * 1.25));

  const groupCount = Math.max(pool.length, Math.min(targetCount, Math.round(Math.sqrt(targetCount) * 0.92)));
  const groups = [];
  const pts = [];
  const minR2 = minRadius * minRadius;
  const maxR2 = maxRadius * maxRadius;

  for (let i = 0; i < targetCount; i++) {
    // Track mother status from `groups.length` (not attempt index `i`) so rejected early candidates
    // can NEVER leave `groups` empty when a later candidate succeeds!
    const isMother = groups.length < groupCount;
    const mother = !isMother && groups.length > 0 ? groups[Math.floor(rand() * groups.length)] : null;
    let best = null;
    let bestRank = -Infinity;

    for (let attempt = 0; attempt < 36; attempt++) {
      const local = !isMother && mother && rand() < grouping && attempt < 16;
      let x, y;
      if (local) {
        const a = rand() * Math.PI * 2;
        const r = (1 - Math.sqrt(rand())) * (maxRadius * 1.8) / Math.sqrt(Math.max(1, groupCount));
        x = mother.x + Math.cos(a) * r;
        y = mother.y + Math.sin(a) * r;
      } else {
        const a = rand() * Math.PI * 2;
        const r = Math.sqrt(minR2 + rand() * (maxR2 - minR2));
        x = Math.cos(a) * r;
        y = Math.sin(a) * r;
      }
      const rad = Math.hypot(x, y);
      if (rad < minRadius || rad > maxRadius) continue;
      if (acceptFn && !acceptFn(x, y)) continue;
      const gap = grid.clearance(x, y, Math.max(minSpacing * 2, grid.cellSize * 2));
      if (gap < minSpacing) continue;
      const rank = gap / minSpacing + (local ? grouping * 0.54 : 0);
      if (rank > bestRank) {
        bestRank = rank;
        best = { x, y };
      }
      if (attempt >= 8 && best) break;
    }

    if (!best) continue;
    grid.insert(best.x, best.y);

    let group;
    if (isMother) {
      group = {
        id: groups.length,
        x: best.x,
        y: best.y,
        species: pool[groups.length % pool.length],
        warmth: (rand() * 2 - 1) * 0.22,
        stature: 0.96 + (rand() * 2 - 1) * 0.18,
      };
      groups.push(group);
    } else {
      let nearest = groups[0];
      let bestD2 = Infinity;
      for (let g = 0; g < groups.length; g++) {
        const dx = groups[g].x - best.x;
        const dy = groups[g].y - best.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestD2) { bestD2 = d2; nearest = groups[g]; }
      }
      group = rand() < grouping ? nearest : groups[Math.floor(rand() * groups.length)];
    }

    const isSapling = !isMother && rand() < saplingFraction;
    const ageScale = isSapling ? (0.48 + rand() * 0.16) : 1.0;
    const scale = Math.max(0.42, group.stature * (0.84 + rand() * 0.34) * ageScale);
    const tint = Math.max(0.0, Math.min(1.0, 0.5 + group.warmth + (rand() - 0.5) * 0.24));

    pts.push({
      x: best.x,
      y: best.y,
      species: group.species,
      scale,
      tint,
      yaw: rand() * Math.PI * 2,
      isSapling,
      groupId: group.id,
    });
  }

  return pts;
}
