import { bakePixels } from './pixel-bake.mjs';
// Shared Fast 3D Perlin-Worley Volumetric Noise Texture (`Data3DTexture`, 64^3 RGBA8, ~1 MiB).
// Ported from `bottle-sea`'s `makeNoise3D` with power-of-2 bitmask wrapping, flat cache-friendly
// 32^3 lattice arrays, 1D Hermite LUTs, and hierarchical Worley baking (~20-35 ms cold on 64^3).
//
// Channel packing (shared 1:1 between 3D volumetric cumulus clouds & 3D alpine rock cliff normals):
//   R = true 3D billowy Perlin-Worley cumulus density
//   G = true 3D crisp inverted cellular Worley cauliflower / rock-fracture detail
//   B = true 3D smooth FBM weather / cloud-cover modulation
//   A = true 3D fine high-frequency detail

const LATTICE_DIM = 32;
const LATTICE_MASK = LATTICE_DIM - 1;
const _cachedDataBySize = new Map();

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296.0;
  };
}

function buildLattice32(seed = 91) {
  const rand = mulberry32(seed);
  const total = LATTICE_DIM * LATTICE_DIM * LATTICE_DIM;
  const lx = new Float32Array(total);
  const ly = new Float32Array(total);
  const lz = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    lx[i] = rand();
    ly[i] = rand();
    lz[i] = rand();
  }
  return { lx, ly, lz };
}

function makeAxisLut(size, period, offset = 0.0) {
  const mask = period - 1;
  const i0 = new Int32Array(size);
  const i1 = new Int32Array(size);
  const s = new Float32Array(size);
  const scale = period / size;
  for (let k = 0; k < size; k++) {
    const p = k * scale + offset;
    const pi = Math.floor(p);
    const f = p - pi;
    i0[k] = pi & mask;
    i1[k] = (pi + 1) & mask;
    s[k] = f * f * (3.0 - 2.0 * f);
  }
  return { i0, i1, s };
}

function bakeFbm32(res, lx) {
  const out = new Float32Array(res * res * res);
  const lut4X = makeAxisLut(res, 4, 0.0);
  const lut8X = makeAxisLut(res, 8, 0.0);
  const lut16X = makeAxisLut(res, 16, 0.0);
  const x4_0 = lut4X.i0, x4_1 = lut4X.i1, s4 = lut4X.s;
  const x8_0 = lut8X.i0, x8_1 = lut8X.i1, s8 = lut8X.s;
  const x16_0 = lut16X.i0, x16_1 = lut16X.i1, s16 = lut16X.s;
  let o = 0;
  for (let z = 0; z < res; z++) {
    const z40 = x4_0[z] << 10, z41 = x4_1[z] << 10, sz4 = s4[z];
    const z80 = x8_0[z] << 10, z81 = x8_1[z] << 10, sz8 = s8[z];
    const z160 = x16_0[z] << 10, z161 = x16_1[z] << 10, sz16 = s16[z];
    for (let y = 0; y < res; y++) {
      const y40 = x4_0[y] << 5, y41 = x4_1[y] << 5, sy4 = s4[y];
      const y80 = x8_0[y] << 5, y81 = x8_1[y] << 5, sy8 = s8[y];
      const y160 = x16_0[y] << 5, y161 = x16_1[y] << 5, sy16 = s16[y];
      const a400 = z40 | y40, a410 = z40 | y41, a401 = z41 | y40, a411 = z41 | y41;
      const a800 = z80 | y80, a810 = z80 | y81, a801 = z81 | y80, a811 = z81 | y81;
      const a1600 = z160 | y160, a1610 = z160 | y161, a1601 = z161 | y160, a1611 = z161 | y161;
      for (let x = 0; x < res; x++) {
        // Octave 4
        let i0 = x4_0[x], i1 = x4_1[x], sx = s4[x];
        let p0 = lx[a400 | i0] + (lx[a400 | i1] - lx[a400 | i0]) * sx;
        let p1 = lx[a410 | i0] + (lx[a410 | i1] - lx[a410 | i0]) * sx;
        let q0 = lx[a401 | i0] + (lx[a401 | i1] - lx[a401 | i0]) * sx;
        let q1 = lx[a411 | i0] + (lx[a411 | i1] - lx[a411 | i0]) * sx;
        const m40 = p0 + (p1 - p0) * sy4;
        const m41 = q0 + (q1 - q0) * sy4;
        const v4 = m40 + (m41 - m40) * sz4;

        // Octave 8
        i0 = x8_0[x]; i1 = x8_1[x]; sx = s8[x];
        p0 = lx[a800 | i0] + (lx[a800 | i1] - lx[a800 | i0]) * sx;
        p1 = lx[a810 | i0] + (lx[a810 | i1] - lx[a810 | i0]) * sx;
        q0 = lx[a801 | i0] + (lx[a801 | i1] - lx[a801 | i0]) * sx;
        q1 = lx[a811 | i0] + (lx[a811 | i1] - lx[a811 | i0]) * sx;
        const m80 = p0 + (p1 - p0) * sy8;
        const m81 = q0 + (q1 - q0) * sy8;
        const v8 = m80 + (m81 - m80) * sz8;

        // Octave 16
        i0 = x16_0[x]; i1 = x16_1[x]; sx = s16[x];
        p0 = lx[a1600 | i0] + (lx[a1600 | i1] - lx[a1600 | i0]) * sx;
        p1 = lx[a1610 | i0] + (lx[a1610 | i1] - lx[a1610 | i0]) * sx;
        q0 = lx[a1601 | i0] + (lx[a1601 | i1] - lx[a1601 | i0]) * sx;
        q1 = lx[a1611 | i0] + (lx[a1611 | i1] - lx[a1611 | i0]) * sx;
        const m160 = p0 + (p1 - p0) * sy16;
        const m161 = q0 + (q1 - q0) * sy16;
        const v16 = m160 + (m161 - m160) * sz16;

        out[o++] = v4 * 0.55 + v8 * 0.30 + v16 * 0.15;
      }
    }
  }
  return out;
}

function bakeWorley3D(res, period, lx, ly, lz) {
  const total = res * res * res;
  const best = new Float32Array(total);
  best.fill(1.0);
  const mask = res - 1;
  const pMask = period - 1;
  const step = res / period;
  const invStep = period / res;
  const yShift = Math.round(Math.log2(res));
  const zShift = yShift * 2;

  for (let cz = 0; cz < period; cz++) {
    const wz = (cz & pMask) << 10;
    for (let cy = 0; cy < period; cy++) {
      const wy = wz | ((cy & pMask) << 5);
      for (let cx = 0; cx < period; cx++) {
        const k = wy | (cx & pMask);
        const sx = (cx + lx[k]) * step;
        const sy = (cy + ly[k]) * step;
        const sz = (cz + lz[k]) * step;
        const z0 = Math.ceil(sz - step);
        const z1 = Math.floor(sz + step);
        for (let vz = z0; vz <= z1; vz++) {
          const dz = (vz - sz) * invStep;
          const dz2 = dz * dz;
          if (dz2 >= 1.0) continue;
          const remY = Math.sqrt(1.0 - dz2) * step;
          const y0 = Math.ceil(sy - remY);
          const y1 = Math.floor(sy + remY);
          const zOff = (vz & mask) << zShift;
          for (let vy = y0; vy <= y1; vy++) {
            const dy = (vy - sy) * invStep;
            const dyz2 = dz2 + dy * dy;
            if (dyz2 >= 1.0) continue;
            const remX = Math.sqrt(1.0 - dyz2) * step;
            const x0 = Math.ceil(sx - remX);
            const x1 = Math.floor(sx + remX);
            const yzOff = zOff | ((vy & mask) << yShift);
            let dx = (x0 - sx) * invStep;
            for (let vx = x0; vx <= x1; vx++, dx += invStep) {
              const d = dyz2 + dx * dx;
              const idx = yzOff | (vx & mask);
              if (d < best[idx]) best[idx] = d;
            }
          }
        }
      }
    }
  }
  for (let i = 0; i < total; i++) {
    const d = best[i];
    best[i] = d < 1.0 ? 1.0 - Math.sqrt(d) : 0.0;
  }
  return best;
}

/**
 * Generates deterministic tiling 3D Perlin-Worley RGBA8 voxel data (`size^3 * 4` bytes).
 * `size` must be a power of 2 (default `64`).
 */
export function generateNoise3DData(size = 64, seed = 91) {
  const { lx, ly, lz } = buildLattice32(seed);
  const total = size * size * size;
  const data = new Uint8Array(total * 4);

  // Low-frequency octaves (FBM 4/8/16, Worley 4, Worley 8) baked at <=32^3 (~6 ms!)
  // High-frequency cauliflower Worley 16 baked at full `size^3` (~16 ms!)
  const lowRes = Math.min(size, 32);
  const lowMask = lowRes - 1;
  const lowShiftY = Math.round(Math.log2(lowRes));
  const lowShiftZ = lowShiftY * 2;
  const fbmLow = bakeFbm32(lowRes, lx);
  const w1Low = bakeWorley3D(lowRes, Math.min(4, lowRes), lx, ly, lz);
  const w2Low = bakeWorley3D(lowRes, Math.min(8, lowRes), lx, ly, lz);
  const w3 = bakeWorley3D(size, Math.min(16, size), lx, ly, lz);

  // Shifted octave-16 & octave-32 value LUTs for channel A fine detail (inline in single fused pack pass!)
  const fine16X = makeAxisLut(size, Math.min(16, size), 3.7);
  const fine16Y = makeAxisLut(size, Math.min(16, size), 1.1);
  const fine16Z = makeAxisLut(size, Math.min(16, size), 9.3);
  const fine32 = makeAxisLut(size, Math.min(32, LATTICE_MASK + 1), 0.0);

  // Precompute trilinear upsample coords from `lowRes` -> `size` (exact identity when lowRes === size)
  const up0 = new Int32Array(size);
  const up1 = new Int32Array(size);
  const upT = new Float32Array(size);
  const upScale = lowRes / size;
  for (let k = 0; k < size; k++) {
    const p = k * upScale;
    const pi = p | 0;
    up0[k] = pi & lowMask;
    up1[k] = (pi + 1) & lowMask;
    upT[k] = p - pi;
  }

  let i = 0;
  let o = 0;
  for (let z = 0; z < size; z++) {
    const lz0 = up0[z] << lowShiftZ;
    const lz1 = up1[z] << lowShiftZ;
    const tz = upT[z];
    const f16z0 = fine16Z.i0[z] << 10, f16z1 = fine16Z.i1[z] << 10, f16sz = fine16Z.s[z];
    const f32z0 = fine32.i0[z] << 10, f32z1 = fine32.i1[z] << 10, f32sz = fine32.s[z];
    for (let y = 0; y < size; y++) {
      const ly0 = up0[y] << lowShiftY;
      const ly1 = up1[y] << lowShiftY;
      const ty = upT[y];
      const r00 = lz0 | ly0, r10 = lz0 | ly1, r01 = lz1 | ly0, r11 = lz1 | ly1;

      const f16y0 = fine16Y.i0[y] << 5, f16y1 = fine16Y.i1[y] << 5, f16sy = fine16Y.s[y];
      const a00 = f16z0 | f16y0, a10 = f16z0 | f16y1, a01 = f16z1 | f16y0, a11 = f16z1 | f16y1;

      const f32y0 = fine32.i0[y] << 5, f32y1 = fine32.i1[y] << 5, f32sy = fine32.s[y];
      const b00 = f32z0 | f32y0, b10 = f32z0 | f32y1, b01 = f32z1 | f32y0, b11 = f32z1 | f32y1;

      for (let x = 0; x < size; x++, i++, o += 4) {
        const lx0 = up0[x], lx1 = up1[x], tx = upT[x];
        const i000 = r00 | lx0, i100 = r00 | lx1;
        const i010 = r10 | lx0, i110 = r10 | lx1;
        const i001 = r01 | lx0, i101 = r01 | lx1;
        const i011 = r11 | lx0, i111 = r11 | lx1;

        // Trilinear FBM (B channel)
        let s0 = fbmLow[i000] + (fbmLow[i100] - fbmLow[i000]) * tx;
        let s1 = fbmLow[i010] + (fbmLow[i110] - fbmLow[i010]) * tx;
        let t0 = fbmLow[i001] + (fbmLow[i101] - fbmLow[i001]) * tx;
        let t1 = fbmLow[i011] + (fbmLow[i111] - fbmLow[i011]) * tx;
        const fbm = (s0 + (s1 - s0) * ty) * (1.0 - tz) + (t0 + (t1 - t0) * ty) * tz;

        // Trilinear W1 (period 4)
        s0 = w1Low[i000] + (w1Low[i100] - w1Low[i000]) * tx;
        s1 = w1Low[i010] + (w1Low[i110] - w1Low[i010]) * tx;
        t0 = w1Low[i001] + (w1Low[i101] - w1Low[i001]) * tx;
        t1 = w1Low[i011] + (w1Low[i111] - w1Low[i011]) * tx;
        const w1v = (s0 + (s1 - s0) * ty) * (1.0 - tz) + (t0 + (t1 - t0) * ty) * tz;

        // Trilinear W2 (period 8)
        s0 = w2Low[i000] + (w2Low[i100] - w2Low[i000]) * tx;
        s1 = w2Low[i010] + (w2Low[i110] - w2Low[i010]) * tx;
        t0 = w2Low[i001] + (w2Low[i101] - w2Low[i001]) * tx;
        t1 = w2Low[i011] + (w2Low[i111] - w2Low[i011]) * tx;
        const w2v = (s0 + (s1 - s0) * ty) * (1.0 - tz) + (t0 + (t1 - t0) * ty) * tz;

        const w3v = w3[i];
        const wf = w1v * 0.60 + w2v * 0.28 + w3v * 0.12;
        const invWf = (1.0 - wf) * 0.75;
        let billow = ((fbm - invWf) / (1.0 - invWf)) * 1.42;
        if (billow < 0.0) billow = 0.0;
        else if (billow > 1.0) billow = 1.0;

        let worleyDet = ((w2v * 0.60 + w3v * 0.40) - 0.18) * 1.58;
        if (worleyDet < 0.0) worleyDet = 0.0;
        else if (worleyDet > 1.0) worleyDet = 1.0;

        let fbmOut = 0.5 + (fbm - 0.5) * 1.35;
        if (fbmOut < 0.0) fbmOut = 0.0;
        else if (fbmOut > 1.0) fbmOut = 1.0;

        // Fine detail (A channel): 0.6 * shifted v16 + 0.4 * v32
        const fx0 = fine16X.i0[x], fx1 = fine16X.i1[x], fsx = fine16X.s[x];
        s0 = lx[a00 | fx0] + (lx[a00 | fx1] - lx[a00 | fx0]) * fsx;
        s1 = lx[a10 | fx0] + (lx[a10 | fx1] - lx[a10 | fx0]) * fsx;
        t0 = lx[a01 | fx0] + (lx[a01 | fx1] - lx[a01 | fx0]) * fsx;
        t1 = lx[a11 | fx0] + (lx[a11 | fx1] - lx[a11 | fx0]) * fsx;
        const v16s = (s0 + (s1 - s0) * f16sy) * (1.0 - f16sz) + (t0 + (t1 - t0) * f16sy) * f16sz;

        const gx0 = fine32.i0[x], gx1 = fine32.i1[x], gsx = fine32.s[x];
        s0 = ly[b00 | gx0] + (ly[b00 | gx1] - ly[b00 | gx0]) * gsx;
        s1 = ly[b10 | gx0] + (ly[b10 | gx1] - ly[b10 | gx0]) * gsx;
        t0 = ly[b01 | gx0] + (ly[b01 | gx1] - ly[b01 | gx0]) * gsx;
        t1 = ly[b11 | gx0] + (ly[b11 | gx1] - ly[b11 | gx0]) * gsx;
        const v32 = (s0 + (s1 - s0) * f32sy) * (1.0 - f32sz) + (t0 + (t1 - t0) * f32sy) * f32sz;

        let fine = 0.5 + (v16s * 0.60 + v32 * 0.40 - 0.5) * 1.25;
        if (fine < 0.0) fine = 0.0;
        else if (fine > 1.0) fine = 1.0;

        data[o] = (billow * 255.0 + 0.5) | 0;
        data[o + 1] = (worleyDet * 255.0 + 0.5) | 0;
        data[o + 2] = (fbmOut * 255.0 + 0.5) | 0;
        data[o + 3] = (fine * 255.0 + 0.5) | 0;
      }
    }
  }

  return data;
}

function upsampleRgbaNearestOrLinear(srcData, srcSize, dstData, dstSize) {
  const srcMask = srcSize - 1;
  const scale = srcSize / dstSize;
  const sStride = srcSize * srcSize;
  let o = 0;
  for (let z = 0; z < dstSize; z++) {
    const sz = (Math.floor(z * scale) & srcMask) * sStride;
    for (let y = 0; y < dstSize; y++) {
      const sy = (Math.floor(y * scale) & srcMask) * srcSize;
      const base = sz + sy;
      for (let x = 0; x < dstSize; x++) {
        const si = (base + (Math.floor(x * scale) & srcMask)) * 4;
        dstData[o++] = srcData[si];
        dstData[o++] = srcData[si + 1];
        dstData[o++] = srcData[si + 2];
        dstData[o++] = srcData[si + 3];
      }
    }
  }
}

/**
 * Creates a Three.js r187 WebGPU `Data3DTexture` packed with tiling 3D Perlin-Worley volumetric noise.
 * Supports optional IndexedDB caching via `assetCache?.getComputedBuffer?.('procedural_noise3d_v1_64', ...)`
 * and falls back cleanly to `null` in mocked Node unit tests when `T.Data3DTexture` is absent.
 */
export function createSharedNoise3D(T, { size = 64, assetCache = null } = {}) {
  if (!T || typeof T.Data3DTexture !== 'function') return null;

  const expectedBytes = size * size * size * 4;
  let data;
  let ready;

  const cached = _cachedDataBySize.get(size);
  if (cached && cached.byteLength === expectedBytes) {
    data = new Uint8Array(cached);
    ready = Promise.resolve(null);
  } else if (assetCache && typeof assetCache.getComputedBuffer === 'function') {
    // Immediate sub-millisecond coarse 16^3 fill guarantees Frame 0 is valid while IndexedDB resolves!
    data = new Uint8Array(expectedBytes);
    const previewSize = Math.min(16, size);
    const previewData = generateNoise3DData(previewSize);
    upsampleRgbaNearestOrLinear(previewData, previewSize, data, size);
    ready = null;
  } else {
    const computed = generateNoise3DData(size);
    _cachedDataBySize.set(size, computed);
    data = new Uint8Array(computed);
    ready = Promise.resolve(null);
  }

  const tex = new T.Data3DTexture(data, size, size, size);
  tex.name = `PROCEDURAL_NOISE_3D_${size}`;
  tex.format = T.RGBAFormat;
  if (T.UnsignedByteType !== undefined) tex.type = T.UnsignedByteType;
  tex.minFilter = T.LinearFilter;
  tex.magFilter = T.LinearFilter;
  tex.wrapS = T.RepeatWrapping;
  tex.wrapT = T.RepeatWrapping;
  tex.wrapR = T.RepeatWrapping;
  tex.generateMipmaps = false;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;

  if (ready === null && assetCache && typeof assetCache.getComputedBuffer === 'function') {
    const cacheKey = `procedural_noise3d_v1_${size}`;
    ready = assetCache
      .getComputedBuffer(cacheKey, assetCache.getHash?.('engine/procedural-noise3d.mjs') || 'v1', () =>
        bakePixels(assetCache, 'engine/procedural-noise3d.mjs', 'generateNoise3DData',
          () => generateNoise3DData(size).buffer, size))
      .then((res) => {
        const buf = res?.buffer;
        if (buf instanceof ArrayBuffer && buf.byteLength === expectedBytes) {
          const view = new Uint8Array(buf);
          _cachedDataBySize.set(size, new Uint8Array(view));
          data.set(view);
          tex.needsUpdate = true;
        }
        return tex;
      })
      .catch(() => {
        const computed = generateNoise3DData(size);
        _cachedDataBySize.set(size, computed);
        data.set(computed);
        tex.needsUpdate = true;
        return tex;
      });
  } else {
    ready = Promise.resolve(tex);
  }

  tex.userData = { ...(tex.userData || {}), size, ready };
  tex.ready = ready;
  return tex;
}
