// Pure WebGPU + TSL Vehicle -> Foliage Interaction Field (ZERO WebGL fallback).
//
// A toroidal, camera-following 256x256 bend field (0.375 m/texel over a 96 m window) simulated on a
// sparse set of CPU cells and uploaded as ONE 256 KB RGBA8 DataTexture (LinearFilter + RepeatWrapping).
// Vehicles (player + AI) stamp an oriented chassis footprint plus swept wheel capsules; each touched
// cell runs an underdamped spring-damper so grass/bushes bend under the car, part left/right, lean into
// the wake and spring back with a damped wobble. Fast tyre passes leave slowly-recovering matted damage.
//
// Coordinates: everything here is Three.js world XZ (Blender (bx, by) -> Three (bx, -by)).
//
// Texel packing (RGBA8):
//   R = clamp(dirX * 0.5 + 0.5) * 255
//   G = clamp(dirZ * 0.5 + 0.5) * 255
//   B = clamp(|bend|) * 255          (negative spring overshoot is folded into a flipped direction)
//   A = clamp(damage) * 255
//
// Texel addressing: world texel (ix, iz) = floor(world / cell) lives in slot (ix mod N, iz mod N),
// which is exactly what `texture(tex, worldXZ / windowMeters)` with RepeatWrapping samples, so the
// window can slide with the camera without ever moving data. Only newly exposed rows/cols get cleared.

// Spring-damper constants: zeta = c / (2 * sqrt(k)) = 2.6 / (2 * 3.742) ~= 0.35 (visible overshoot).
export const FOLIAGE_SPRING_K = 14.0;
export const FOLIAGE_SPRING_C = 2.6;
export const FOLIAGE_DAMAGE_GAIN = 0.35;
export const FOLIAGE_DAMAGE_REST_BEND = 0.62;
export const FOLIAGE_DAMAGE_HALF_LIFE_SEC = 75.0;
export const FOLIAGE_DAMAGE_MIN_SPEED = 1.0;
export const FOLIAGE_DAMAGE_PER_METER = 2.2;
export const FOLIAGE_ACTIVE_EPS = 0.002;

// Semi-implicit Euler is stable for omega * h < 2; omega = sqrt(14) ~ 3.7 so a 60 Hz step
// (omega * h ~ 0.06) is accurate. Larger frame deltas get split into <= 1/60 s substeps.
const MAX_SUBSTEP_SEC = 1 / 60 + 1e-6;
const MAX_DT_SEC = 0.1;
const TELEPORT_DIST_M = 6.0;
const WHEEL_RADIUS_M = 0.34;
const NEUTRAL_DIR_BYTE = 128;
const SLOW_BUCKETS = 8; // settled matted cells are serviced round-robin, 1/8 per frame

function clamp01(v) {
  return v < 0 ? 0 : (v > 1 ? 1 : v);
}

// Ascending smoothstep (edge0 < edge1), same convention the WGSL side is held to.
function smoothstep(e0, e1, x) {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

// Squared distance from point (px, pz) to segment (ax, az) -> (bx, bz).
function segDistSq(px, pz, ax, az, bx, bz) {
  const sx = bx - ax;
  const sz = bz - az;
  const lenSq = sx * sx + sz * sz;
  let t = 0;
  if (lenSq > 1e-8) {
    t = ((px - ax) * sx + (pz - az) * sz) / lenSq;
    t = t < 0 ? 0 : (t > 1 ? 1 : t);
  }
  const dx = px - (ax + sx * t);
  const dz = pz - (az + sz * t);
  return dx * dx + dz * dz;
}

// Integral of the tyre weight 1 - smoothstep(r0, r1, dist) along segment a->b as seen from point p
// (Simpson, 4 intervals, clipped to where the weight is non-zero). Framerate-independent: splitting
// a path into more, shorter segments sums to the same exposure.
function sweptWheelExposure(px, pz, ax, az, bx, bz, r0, r1) {
  const sx = bx - ax;
  const sz = bz - az;
  const len = Math.sqrt(sx * sx + sz * sz);
  if (len < 1e-6) return 0;
  const ux = sx / len;
  const uz = sz / len;
  const rx = px - ax;
  const rz = pz - az;
  const t = rx * ux + rz * uz;              // projection of p onto the segment line
  const perpSq = Math.max(0, rx * rx + rz * rz - t * t);
  const r1Sq = r1 * r1;
  if (perpSq >= r1Sq) return 0;
  const half = Math.sqrt(r1Sq - perpSq);    // weight is zero beyond +/- half around the projection
  const s0 = Math.max(0, t - half);
  const s1 = Math.min(len, t + half);
  if (s1 <= s0) return 0;
  const h = (s1 - s0) / 4;
  let sum = 0;
  for (let k = 0; k <= 4; k++) {
    const s = s0 + h * k - t;
    const wt = k === 0 || k === 4 ? 1 : (k & 1 ? 4 : 2);
    sum += wt * (1 - smoothstep(r0, r1, Math.sqrt(perpSq + s * s)));
  }
  return sum * h / 3;
}

export function createFoliageInteractionGpu(T, TSL, renderer, {
  gridSize = 256,
  windowMeters = 96,
  maxVehicles = 8,
} = {}) {
  const N = gridSize | 0;
  if (N < 8 || (N & (N - 1)) !== 0) {
    throw new Error(`foliage-interaction-gpu: gridSize must be a power of two >= 8 (got ${gridSize})`);
  }
  const CELL = windowMeters / N;
  const INV_CELL = 1 / CELL;
  const HALF_N = N >> 1;
  const TOTAL = N * N;

  // ---------------------------------------------------------------------------------------------
  // Sparse CPU state
  // ---------------------------------------------------------------------------------------------
  const dirX = new Float32Array(TOTAL);
  const dirZ = new Float32Array(TOTAL);
  const bend = new Float32Array(TOTAL);
  const vel = new Float32Array(TOTAL);
  const damage = new Float32Array(TOTAL);
  const target = new Float32Array(TOTAL); // per-frame stamp target, consumed by integrate()
  const activeIdx = new Int32Array(TOTAL);
  const activeFlag = new Uint8Array(TOTAL);
  const settled = new Uint8Array(TOTAL); // 1 = resting on its matted floor, serviced in the slow lane
  let activeCount = 0;
  const slowDecay = new Float64Array(SLOW_BUCKETS).fill(1);
  let slowFrame = 0;

  const texData = new Uint8Array(TOTAL * 4);
  for (let i = 0; i < TOTAL; i++) {
    texData[i * 4] = NEUTRAL_DIR_BYTE;
    texData[i * 4 + 1] = NEUTRAL_DIR_BYTE;
  }

  const tex = new T.DataTexture(texData, N, N, T.RGBAFormat, T.UnsignedByteType);
  tex.magFilter = T.LinearFilter;
  tex.minFilter = T.LinearFilter;
  tex.wrapS = T.RepeatWrapping;
  tex.wrapT = T.RepeatWrapping;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.needsUpdate = true;

  // Window origin in integer world texels (lower corner of the N x N window).
  let originIx = 0;
  let originIz = 0;
  let originValid = false;
  let texDirty = true;

  const vehPrev = Array.from({ length: maxVehicles }, () => ({
    valid: false,
    x: 0,
    z: 0,
    wheels: new Float32Array(8), // 4 wheels * (x, z)
  }));
  const wheelCur = new Float32Array(8);

  const stats = {
    activeCells: 0,
    peakActiveCells: 0,
    stampedCells: 0,
    clearedCells: 0,
    uploads: 0,
    shifts: 0,
    lastUpdateMs: 0,
  };

  // ---------------------------------------------------------------------------------------------
  // TSL uniforms + texture node
  // ---------------------------------------------------------------------------------------------
  const {
    texture, uniform, float, vec2, vec3,
    abs, max, clamp, smoothstep: tslSmoothstep, length, normalize, cross, dot, sin, cos,
  } = TSL;

  const uWindowOriginX = uniform(0.0);
  const uWindowOriginZ = uniform(0.0);
  const uInvWindowSize = uniform(1.0 / windowMeters);

  function syncUniforms() {
    uWindowOriginX.value = originIx * CELL;
    uWindowOriginZ.value = originIz * CELL;
    uInvWindowSize.value = 1.0 / windowMeters;
  }

  // ---------------------------------------------------------------------------------------------
  // Cell helpers
  // ---------------------------------------------------------------------------------------------
  // Encodes cell i; returns true only if any byte changed (so settled cells never force uploads).
  function writeTexel(i) {
    const o = i * 4;
    let b = bend[i];
    let dx = dirX[i];
    let dz = dirZ[i];
    const a = (clamp01(damage[i]) * 255 + 0.5) | 0;
    if (b < 0) {
      if (a === 0) {
        // Undamaged: fold overshoot past upright into the opposite lean so the wobble stays visible.
        b = -b;
        dx = -dx;
        dz = -dz;
      } else {
        // Damaged: the shader leans by max(B, A * 0.68) along dir, so flipping dir would snap the
        // matted floor to the other side. Hold at the floor instead.
        b = 0;
      }
    }
    const r = (clamp01(dx * 0.5 + 0.5) * 255 + 0.5) | 0;
    const g = (clamp01(dz * 0.5 + 0.5) * 255 + 0.5) | 0;
    const bb = (clamp01(b) * 255 + 0.5) | 0;
    if (texData[o] === r && texData[o + 1] === g && texData[o + 2] === bb && texData[o + 3] === a) {
      return false;
    }
    texData[o] = r;
    texData[o + 1] = g;
    texData[o + 2] = bb;
    texData[o + 3] = a;
    return true;
  }

  function writeNeutralTexel(i) {
    const o = i * 4;
    texData[o] = NEUTRAL_DIR_BYTE;
    texData[o + 1] = NEUTRAL_DIR_BYTE;
    texData[o + 2] = 0;
    texData[o + 3] = 0;
  }

  function zeroCell(i) {
    settled[i] = 0;
    dirX[i] = 0;
    dirZ[i] = 0;
    bend[i] = 0;
    vel[i] = 0;
    damage[i] = 0;
    target[i] = 0;
  }

  function activate(i) {
    if (activeFlag[i]) return;
    activeFlag[i] = 1;
    activeIdx[activeCount++] = i;
  }

  // Clears a cell in place. Active cells stay in the list with zeroed state and are retired by the
  // next integrate() pass, so the list never needs an O(n) search here.
  function clearCell(i) {
    if (!activeFlag[i]) return;
    zeroCell(i);
    writeNeutralTexel(i);
    stats.clearedCells++;
    texDirty = true;
  }

  function slotOf(ix, iz) {
    return (iz & (N - 1)) * N + (ix & (N - 1));
  }

  // ---------------------------------------------------------------------------------------------
  // Toroidal window shift: O(N) per newly exposed row/col.
  // ---------------------------------------------------------------------------------------------
  function clearAll() {
    for (let k = 0; k < activeCount; k++) {
      const i = activeIdx[k];
      zeroCell(i);
      writeNeutralTexel(i);
      activeFlag[i] = 0;
    }
    activeCount = 0;
    texDirty = true;
  }

  function shiftWindow(focusX, focusZ) {
    const newOx = Math.floor(focusX * INV_CELL) - HALF_N;
    const newOz = Math.floor(focusZ * INV_CELL) - HALF_N;
    if (!originValid) {
      originIx = newOx;
      originIz = newOz;
      originValid = true;
      syncUniforms();
      return;
    }
    const dx = newOx - originIx;
    const dz = newOz - originIz;
    if (dx === 0 && dz === 0) return;

    if (Math.abs(dx) >= N || Math.abs(dz) >= N) {
      clearAll();
    } else {
      // Columns entering the window reuse the slots of the columns leaving it.
      if (dx !== 0) {
        const c0 = dx > 0 ? originIx + N : newOx;
        const c1 = dx > 0 ? newOx + N : originIx;
        for (let c = c0; c < c1; c++) {
          const sx = c & (N - 1);
          for (let sz = 0; sz < N; sz++) clearCell(sz * N + sx);
        }
      }
      if (dz !== 0) {
        const r0 = dz > 0 ? originIz + N : newOz;
        const r1 = dz > 0 ? newOz + N : originIz;
        for (let r = r0; r < r1; r++) {
          const row = (r & (N - 1)) * N;
          for (let sx = 0; sx < N; sx++) clearCell(row + sx);
        }
      }
    }
    originIx = newOx;
    originIz = newOz;
    stats.shifts++;
    texDirty = true;
    syncUniforms();
  }

  // ---------------------------------------------------------------------------------------------
  // Vehicle stamping
  // ---------------------------------------------------------------------------------------------
  function stampVehicle(slot, v, dt) {
    const x = Number(v.x) || 0;
    const z = Number(v.z) || 0;
    const yaw = Number(v.yaw) || 0;
    const halfW = v.halfW > 0 ? v.halfW : 0.95;
    const halfL = v.halfL > 0 ? v.halfL : 2.25;
    const vx = Number(v.vx) || 0;
    const vz = Number(v.vz) || 0;
    const speed = Number.isFinite(v.speed) ? Math.abs(v.speed) : Math.sqrt(vx * vx + vz * vz);

    // Blender forward (cos yaw, sin yaw) -> Three XZ (cos yaw, -sin yaw). Left = Blender +Y side.
    const fX = Math.cos(yaw);
    const fZ = -Math.sin(yaw);
    const lX = fZ;   // Blender left (-sin, cos) -> Three (-sin, -cos) = (fZ, -fX)
    const lZ = -fX;

    const prev = vehPrev[slot];
    const step = prev.valid ? Math.sqrt((x - prev.x) * (x - prev.x) + (z - prev.z) * (z - prev.z)) : 0;
    const sweep = prev.valid && step <= TELEPORT_DIST_M;

    const wa = halfL * 0.56;
    const wc = halfW * 0.8;
    for (let w = 0; w < 4; w++) {
      const a = w < 2 ? wa : -wa;
      const c = (w & 1) ? -wc : wc;
      wheelCur[w * 2] = x + fX * a + lX * c;
      wheelCur[w * 2 + 1] = z + fZ * a + lZ * c;
    }

    // Bounding box of chassis + swept wheels, padded by the soft falloff.
    const pad = 0.6;
    const extX = Math.abs(fX) * halfL + Math.abs(lX) * halfW + pad;
    const extZ = Math.abs(fZ) * halfL + Math.abs(lZ) * halfW + pad;
    let minX = x - extX;
    let maxX = x + extX;
    let minZ = z - extZ;
    let maxZ = z + extZ;
    if (sweep) {
      for (let w = 0; w < 4; w++) {
        const px = prev.wheels[w * 2];
        const pz = prev.wheels[w * 2 + 1];
        minX = Math.min(minX, px - pad);
        maxX = Math.max(maxX, px + pad);
        minZ = Math.min(minZ, pz - pad);
        maxZ = Math.max(maxZ, pz + pad);
      }
    }

    const ix0 = Math.max(originIx, Math.floor(minX * INV_CELL));
    const ix1 = Math.min(originIx + N - 1, Math.floor(maxX * INV_CELL));
    const iz0 = Math.max(originIz, Math.floor(minZ * INV_CELL));
    const iz1 = Math.min(originIz + N - 1, Math.floor(maxZ * INV_CELL));

    // Travel lean: forward along the wake, scaled by speed (0 when parked).
    const vLen = Math.sqrt(vx * vx + vz * vz);
    const travelGain = smoothstep(0.3, 8.0, speed);
    const tX = vLen > 1e-3 ? vx / vLen : fX;
    const tZ = vLen > 1e-3 ? vz / vLen : fZ;
    // Damage accrues per metre travelled (not per frame), so one pass mats a cell by the same amount
    // at any framerate: one full-speed pass (front + rear tyre on the same line) lands near 0.55.
    const damageGain = speed > FOLIAGE_DAMAGE_MIN_SPEED && sweep && step > 1e-4
      ? smoothstep(FOLIAGE_DAMAGE_MIN_SPEED, 6.0, speed) * FOLIAGE_DAMAGE_PER_METER
      : 0;
    const r0 = WHEEL_RADIUS_M * 0.5;
    const r1 = WHEEL_RADIUS_M * 1.25;
    const r1Sq = r1 * r1;

    for (let iz = iz0; iz <= iz1; iz++) {
      const cz = (iz + 0.5) * CELL;
      for (let ix = ix0; ix <= ix1; ix++) {
        const cx = (ix + 0.5) * CELL;
        const dx = cx - x;
        const dz = cz - z;
        const along = dx * fX + dz * fZ;
        const across = dx * lX + dz * lZ;

        const chassis = (1 - smoothstep(halfW - 0.35, halfW + 0.25, Math.abs(across)))
          * (1 - smoothstep(halfL - 0.4, halfL + 0.3, Math.abs(along)));

        let wheel = 0;
        let wheelExposure = 0; // metres of weighted tyre contact swept over this cell this frame
        for (let w = 0; w < 4; w++) {
          const ax = sweep ? prev.wheels[w * 2] : wheelCur[w * 2];
          const az = sweep ? prev.wheels[w * 2 + 1] : wheelCur[w * 2 + 1];
          const bx = wheelCur[w * 2];
          const bz = wheelCur[w * 2 + 1];
          const dSq = segDistSq(cx, cz, ax, az, bx, bz);
          if (dSq >= r1Sq) continue;
          const ww = 1 - smoothstep(r0, r1, Math.sqrt(dSq));
          if (ww > wheel) wheel = ww;
          if (damageGain > 0) wheelExposure += sweptWheelExposure(cx, cz, ax, az, bx, bz, r0, r1);
        }

        const tgt = Math.max(chassis * 0.85, wheel);
        if (tgt < 0.01) continue;

        // Lateral parting (pushed away from the centreline) blended with the forward wake lean.
        const side = Math.max(-1, Math.min(1, across / (halfW * 0.5)));
        let ndx = lX * side + tX * travelGain * 0.6;
        let ndz = lZ * side + tZ * travelGain * 0.6;
        let nLen = Math.sqrt(ndx * ndx + ndz * ndz);
        if (nLen < 1e-3) { // dead centre, parked: lean along the chassis
          ndx = fX;
          ndz = fZ;
          nLen = 1;
        }
        ndx /= nLen;
        ndz /= nLen;

        const i = slotOf(ix, iz);
        const fresh = !activeFlag[i] || (Math.abs(bend[i]) < 0.02 && target[i] === 0);
        if (fresh) {
          dirX[i] = ndx;
          dirZ[i] = ndz;
        } else {
          const a = Math.min(1, tgt);
          let mx = dirX[i] * (1 - a) + ndx * a;
          let mz = dirZ[i] * (1 - a) + ndz * a;
          const mLen = Math.sqrt(mx * mx + mz * mz);
          if (mLen > 1e-4) {
            mx /= mLen;
            mz /= mLen;
          } else {
            mx = ndx;
            mz = ndz;
          }
          dirX[i] = mx;
          dirZ[i] = mz;
        }
        if (tgt > target[i]) target[i] = tgt;

        if (damageGain > 0) {
          // Tyres crush; the floor pan only brushes the tops.
          const hit = (wheelExposure + chassis * 0.04 * step) * damageGain;
          damage[i] += Math.min(1, hit) * (1 - damage[i]) * FOLIAGE_DAMAGE_GAIN;
        }
        activate(i);
        settled[i] = 0;
        stats.stampedCells++;
      }
    }

    prev.valid = true;
    prev.x = x;
    prev.z = z;
    prev.wheels.set(wheelCur);
  }

  // ---------------------------------------------------------------------------------------------
  // Sparse spring-damper integration (only active cells).
  // ---------------------------------------------------------------------------------------------
  function integrate(dt) {
    const sub = dt > 0 ? Math.max(1, Math.ceil(dt / MAX_SUBSTEP_SEC)) : 0;
    const h = sub > 0 ? dt / sub : 0;
    const damageDecay = Math.pow(0.5, dt / FOLIAGE_DAMAGE_HALF_LIFE_SEC);
    const k = FOLIAGE_SPRING_K;
    const c = FOLIAGE_SPRING_C;
    const eps = FOLIAGE_ACTIVE_EPS;

    const restGain = FOLIAGE_DAMAGE_REST_BEND;
    // The matted floor drifts with damage decay, so a tracking spring keeps |v| ~ 0.005. Gate on a
    // velocity whose residual wobble amplitude (v / omega < 0.003) is below one RGBA8 step.
    const settlePos = eps;
    const settleVel = 0.01;
    const phase = slowFrame++ & (SLOW_BUCKETS - 1);
    for (let s = 0; s < SLOW_BUCKETS; s++) slowDecay[s] *= damageDecay;
    const phaseDecay = slowDecay[phase];
    let changed = false;
    let n = 0;
    while (n < activeCount) {
      const i = activeIdx[n];
      if (settled[i]) {
        // Settled matted cells only track a ~75 s decay: service 1/8 of them per frame using the
        // decay accumulated for their bucket since it was last visited.
        if ((i & (SLOW_BUCKETS - 1)) !== phase) {
          n++;
          continue;
        }
        const dmg = damage[i] * phaseDecay;
        damage[i] = dmg;
        bend[i] = dmg * restGain;
        if (dmg < eps) {
          zeroCell(i);
          writeNeutralTexel(i);
          activeFlag[i] = 0;
          activeIdx[n] = activeIdx[--activeCount];
          changed = true;
          continue;
        }
        if (writeTexel(i)) changed = true;
        n++;
        continue;
      }

      const tgt = target[i];
      let dmg = damage[i];
      if (tgt === 0) dmg *= damageDecay; // only recovers once nothing is sitting on it
      const rest = Math.max(tgt, dmg * restGain);
      let b = bend[i];
      let v = vel[i];

      if (tgt === 0 && rest > 0 && v < settleVel && v > -settleVel
        && b - rest < settlePos && rest - b < settlePos) {
        // Quiescent: snap the last sub-epsilon to the floor and move to the slow lane.
        b = rest;
        v = 0;
        settled[i] = 1;
      } else {
        for (let s = 0; s < sub; s++) { // semi-implicit Euler (see MAX_SUBSTEP_SEC)
          v += (-k * (b - rest) - c * v) * h;
          b += v * h;
        }
      }
      bend[i] = b;
      vel[i] = v;
      damage[i] = dmg;
      target[i] = 0;

      if (tgt === 0 && Math.abs(b) < eps && Math.abs(v) < eps && dmg < eps) {
        zeroCell(i);
        writeNeutralTexel(i);
        activeFlag[i] = 0;
        activeIdx[n] = activeIdx[--activeCount]; // swap-remove, re-check slot n
        changed = true;
        continue;
      }
      if (writeTexel(i)) changed = true;
      n++;
    }
    slowDecay[phase] = 1;
    if (changed) texDirty = true;
  }

  // ---------------------------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------------------------
  function update(dtSec, focusX, focusZ, vehicles) {
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    const dt = Math.max(0, Math.min(MAX_DT_SEC, Number(dtSec) || 0));
    shiftWindow(Number(focusX) || 0, Number(focusZ) || 0);

    const list = Array.isArray(vehicles) ? vehicles : [];
    const count = Math.min(list.length, maxVehicles);
    for (let s = 0; s < count; s++) {
      if (list[s]) stampVehicle(s, list[s], dt);
      else vehPrev[s].valid = false;
    }
    for (let s = count; s < maxVehicles; s++) vehPrev[s].valid = false;

    integrate(dt);

    if (texDirty) {
      tex.needsUpdate = true;
      texDirty = false;
      stats.uploads++;
    }
    stats.activeCells = activeCount;
    if (activeCount > stats.peakActiveCells) stats.peakActiveCells = activeCount;
    if (t0) stats.lastUpdateMs = performance.now() - t0;
  }

  // Returns `{ dirX, dirZ, bend, damage }` TSL float nodes for a Three.js world XZ `vec2`.
  function sampleBend(worldXZ) {
    const origin = vec2(uWindowOriginX, uWindowOriginZ);
    const local = worldXZ.sub(origin).mul(uInvWindowSize);          // [0, 1) inside the window
    const centred = abs(local.mul(2.0).sub(1.0));                    // 0 at focus, 1 at the edge
    const edge = max(centred.x, centred.y);
    const fade = float(1.0).sub(tslSmoothstep(0.82, 0.98, edge));   // ascending edges only
    // Vertex-stage safe: explicit LOD 0 (no derivatives). Repeat wrap does the toroidal lookup.
    const s = texture(tex, worldXZ.mul(uInvWindowSize)).level(0);
    return {
      dirX: s.r.mul(2.0).sub(1.0),
      dirZ: s.g.mul(2.0).sub(1.0),
      bend: s.b.mul(fade),
      damage: s.a.mul(fade),
    };
  }

  // Rigidly rotates `positionLocal` (root pivot at the local origin, world-aligned axes) around the
  // horizontal axis cross(up, dir) via Rodrigues, so distance from the root never stretches.
  function applyPivotBend(positionLocal, worldOriginXZ, heightFrac, maxAngleRad = 1.15, stiffness = 1.0) {
    const fb = sampleBend(worldOriginXZ);
    const dir2 = vec2(fb.dirX, fb.dirZ);
    const dirLen = length(dir2);
    // Bilinear blending of opposite leans shrinks the vector; fade the bend out instead of jittering.
    const dirConf = tslSmoothstep(0.02, 0.12, dirLen);
    const amount = clamp(max(fb.bend, fb.damage.mul(0.68)).mul(stiffness), 0.0, 1.0);
    const angle = amount.mul(dirConf).mul(maxAngleRad).mul(heightFrac);
    const dir3 = vec3(fb.dirX, 0.0, fb.dirZ);
    const axisRaw = cross(vec3(0.0, 1.0, 0.0), dir3);
    const axis = normalize(axisRaw.add(vec3(1e-5, 0.0, 0.0)));
    const cA = cos(angle);
    const sA = sin(angle);
    const p = positionLocal;
    return p.mul(cA)
      .add(cross(axis, p).mul(sA))
      .add(axis.mul(dot(axis, p)).mul(float(1.0).sub(cA)));
  }

  function reset() {
    clearAll();
    for (const p of vehPrev) p.valid = false;
    originValid = false;
    slowDecay.fill(1);
    slowFrame = 0;
    stats.activeCells = 0;
    tex.needsUpdate = true;
    stats.uploads++;
    texDirty = false;
  }

  function getStats() {
    return {
      ...stats,
      gridSize: N,
      windowMeters,
      cellMeters: CELL,
      originIx,
      originIz,
      textureBytes: texData.byteLength,
    };
  }

  // CPU-side probe (tests + debug HUD): state of the cell covering Three.js world (x, z), or null
  // when outside the current window.
  function peekCell(x, z) {
    const ix = Math.floor(x * INV_CELL);
    const iz = Math.floor(z * INV_CELL);
    if (ix < originIx || ix >= originIx + N || iz < originIz || iz >= originIz + N) return null;
    const i = slotOf(ix, iz);
    const o = i * 4;
    return {
      index: i,
      active: activeFlag[i] === 1,
      dirX: dirX[i],
      dirZ: dirZ[i],
      bend: bend[i],
      vel: vel[i],
      damage: damage[i],
      texel: [texData[o], texData[o + 1], texData[o + 2], texData[o + 3]],
    };
  }

  function dispose() {
    tex.dispose?.();
    activeCount = 0;
  }

  syncUniforms();

  return {
    update,
    sampleBend,
    applyPivotBend,
    reset,
    getStats,
    dispose,
    peekCell,
    texture: tex,
    uniforms: { uWindowOriginX, uWindowOriginZ, uInvWindowSize },
  };
}

// Exposed for tests: pure JS helpers mirroring the shader conventions.
export const _internal = { smoothstep, segDistSq };
