// Alpha-Weighted Linear RGB + Bidirectional Coverage-Preserving Alpha Mipmaps for WebGPU Foliage Sprites.
// Adapted from SamG-Coder/ProcThreeTree `src/foliage-mips.js` (MIT License; Copyright (c) 2026 SamG-Coder and contributors).
//
// Standard GPU box-filter mipmapping averages transparent black fringe pixels into opaque needles
// (causing dark mip halos) and shifts surviving alpha-test coverage at coarse mip levels
// (either collapsing thin needles or inflating low-cutoff sprays).
//
// This module builds a complete mip chain from the unscaled source pyramid:
//   1. RGB channels are converted sRGB -> linear, weighted by source alpha (`alpha > 0`), averaged,
//      and encoded back to sRGB (zero black-halo bleed!).
//   2. Per-tile 256-bin alpha histograms equalize surviving texel coverage at `alphaCutoff` using
//      bounded bidirectional scaling (`[1 / maxScale, maxScale]`) chosen by minimizing exact
//      post-quantization coverage error.

const SRGB_TO_LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const s = i / 255;
  SRGB_TO_LIN[i] = s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

const LIN_LUT_SIZE = 4096;
const LIN_TO_SRGB = new Uint8Array(LIN_LUT_SIZE + 1);
for (let i = 0; i <= LIN_LUT_SIZE; i++) {
  const l = i / LIN_LUT_SIZE;
  const s = l <= 0.0031308 ? l * 12.92 : 1.055 * Math.pow(l, 1 / 2.4) - 0.055;
  LIN_TO_SRGB[i] = Math.min(255, Math.max(0, Math.round(s * 255)));
}

/**
 * Downsample an RGBA8 buffer by 2x using alpha-weighted linear RGB averaging.
 */
export function downsampleAlphaWeightedRgba(src, width, height) {
  const dstW = Math.max(1, width >> 1);
  const dstH = Math.max(1, height >> 1);
  const out = new Uint8ClampedArray(dstW * dstH * 4);

  // Halving rounds down. Only a one-pixel axis needs an edge repeat.
  const dx = width > 1 ? 4 : 0;
  const dy = height > 1 ? width * 4 : 0;
  let dstIdx = 0;
  for (let y = 0; y < dstH; y++) {
    let i00 = y * width * 8;
    for (let x = 0; x < dstW; x++, i00 += 8, dstIdx += 4) {
      const i10 = i00 + dx;
      const i01 = i00 + dy;
      const i11 = i01 + dx;

      const a00 = src[i00 + 3];
      const a10 = src[i10 + 3];
      const a01 = src[i01 + 3];
      const a11 = src[i11 + 3];
      const wSum = a00 + a10 + a01 + a11;

      if (wSum > 0) {
        const invW = LIN_LUT_SIZE / wSum;
        // Each linear component is in [0, 1]. The weighted mean
        // therefore always rounds to a valid lookup table index.
        for (let c = 0; c < 3; c++) {
          const lin =
            SRGB_TO_LIN[src[i00 + c]] * a00 +
            SRGB_TO_LIN[src[i10 + c]] * a10 +
            SRGB_TO_LIN[src[i01 + c]] * a01 +
            SRGB_TO_LIN[src[i11 + c]] * a11;
          out[dstIdx + c] = LIN_TO_SRGB[Math.round(lin * invW)];
        }
      } else {
        out[dstIdx] = (src[i00] + src[i10] + src[i01] + src[i11] + 2) >> 2;
        out[dstIdx + 1] = (src[i00 + 1] + src[i10 + 1] + src[i01 + 1] + src[i11 + 1] + 2) >> 2;
        out[dstIdx + 2] = (src[i00 + 2] + src[i10 + 2] + src[i01 + 2] + src[i11 + 2] + 2) >> 2;
      }
      out[dstIdx + 3] = (wSum + 2) >> 2;
    }
  }
  return { data: out, width: dstW, height: dstH };
}

function measureTileCoverage(data, width, height, x0, y0, tw, th, cutoffByte) {
  let hits = 0;
  const total = tw * th;
  if (total <= 0) return 0;
  for (let y = y0; y < y0 + th; y++) {
    let idx = (y * width + x0) * 4 + 3;
    for (let x = 0; x < tw; x++, idx += 4) {
      hits += Number(data[idx] >= cutoffByte);
    }
  }
  return hits / total;
}

/**
 * Equalize surviving alpha-cutout coverage for a rectangular tile inside `data` using
 * bounded bidirectional scaling (`[minScale, maxScale]`) selected to minimize exact
 * post-quantization coverage error. Keeps solid-opaque interior texels (`a === 255`) intact
 * when attenuating so leaf cores never turn translucent under alpha-to-coverage.
 */
function equalizeTileAlpha(data, width, x0, y0, tw, th, targetCoverage, cutoffByte, maxScale, hits, remap) {
  const totalPx = tw * th;
  if (totalPx <= 0 || targetCoverage <= 0) return 1;

  const targetCount = Math.round(targetCoverage * totalPx);
  if (targetCount <= 0) return 1;

  // Convert the histogram to a reverse cumulative count once per tile.
  // Every candidate is monotone over bytes 1..254. An opaque texel
  // always stays opaque, including when the scale is less than one.
  hits.fill(0);
  for (let y = y0; y < y0 + th; y++) {
    let idx = (y * width + x0) * 4 + 3;
    for (let x = 0; x < tw; x++, idx += 4) hits[data[idx]]++;
  }
  for (let a = 254; a > 0; a--) hits[a] += hits[a + 1];
  if (hits[cutoffByte] === targetCount) return 1;

  let threshold = 255;
  while (threshold > 0 && hits[threshold] < targetCount) threshold--;
  if (threshold === 0) threshold = cutoffByte;

  const minScale = 1 / Math.max(1, maxScale);
  const evalCount = scale => {
    // Find the first surviving alpha with the same rounding used below.
    // Dividing the cutoff by the scale can drift at half-byte boundaries.
    let lo = 1, hi = 255;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (Math.round(mid * scale) >= cutoffByte) hi = mid;
      else lo = mid + 1;
    }
    return hits[lo];
  };

  // Test identity + neighborhood around the histogram quantile bin to find the exact minimum-error scale
  const candidates = [1.0];
  for (let d = -2; d <= 2; d++) {
    const b = Math.min(255, Math.max(1, threshold + d));
    const s = Math.min(maxScale, Math.max(minScale, cutoffByte / b));
    candidates.push(s);
    // Also probe exact integer-boundary scale `(cutoffByte - 0.49) / b` for tight tie-breaking
    const sEdge = Math.min(maxScale, Math.max(minScale, (cutoffByte - 0.49) / b));
    candidates.push(sEdge);
  }

  let bestScale = 1.0;
  let bestErr = Math.abs(hits[cutoffByte] - targetCount);
  for (let k = 1; k < candidates.length; k++) {
    const s = candidates[k];
    const err = Math.abs(evalCount(s) - targetCount);
    if (err < bestErr || (err === bestErr && Math.abs(s - 1.0) < Math.abs(bestScale - 1.0))) {
      bestErr = err;
      bestScale = s;
    }
  }

  if (Math.abs(bestScale - 1.0) <= 0.002) return 1;

  // Fully transparent and opaque pixels are fixed points of the scale.
  remap[255] = 255;
  for (let a = 1; a < 255; a++) remap[a] = Math.min(255, Math.round(a * bestScale));
  for (let y = y0; y < y0 + th; y++) {
    let idx = (y * width + x0) * 4 + 3;
    for (let x = 0; x < tw; x++, idx += 4) data[idx] = remap[data[idx]];
  }
  return bestScale;
}

/**
 * Build a complete alpha-weighted + bidirectional coverage-preserving mip chain from an RGBA8 base image.
 */
export function buildFoliageMipChain(baseRgba, width, height, {
  alphaCutoff = 0.29,
  tilesX = 1,
  tilesY = 1,
  maxScale = 2.6,
  takeOwnership = false,
} = {}) {
  const cutoffByte = Math.min(254, Math.max(1, Math.round(alphaCutoff * 255)));
  const tx = Math.max(1, tilesX | 0);
  const ty = Math.max(1, tilesY | 0);
  // Only the worker owns a complete, freshly transferred allocation.
  // Keep ordinary callers independent of any later edits to their source.
  const base = takeOwnership && baseRgba instanceof Uint8ClampedArray
    ? baseRgba : new Uint8ClampedArray(baseRgba);

  const baseCov = new Float32Array(tx * ty);
  const baseTw = Math.max(1, Math.floor(width / tx));
  const baseTh = Math.max(1, Math.floor(height / ty));
  for (let gy = 0; gy < ty; gy++) {
    for (let gx = 0; gx < tx; gx++) {
      baseCov[gy * tx + gx] = measureTileCoverage(
        base, width, height, gx * baseTw, gy * baseTh, baseTw, baseTh, cutoffByte,
      );
    }
  }

  const hits = new Uint32Array(256);
  const remap = new Uint8Array(256);
  const levels = [{ data: base, width, height }];
  // Build the entire unscaled chain before correcting coverage. Each
  // smaller level must see the original alpha of its parent. Once complete
  // we can correct in place without a second allocation for every level.
  for (let src = levels[0]; src.width > 1 || src.height > 1;) {
    src = downsampleAlphaWeightedRgba(src.data, src.width, src.height);
    levels.push(src);
  }
  for (let i = 1; i < levels.length; i++) {
    const { data: outData, width: w, height: h } = levels[i];
    const effTx = w >= tx ? tx : 1;
    const effTy = h >= ty ? ty : 1;
    const tw = Math.max(1, Math.floor(w / effTx));
    const th = Math.max(1, Math.floor(h / effTy));

    if (effTx === tx && effTy === ty) {
      for (let gy = 0; gy < ty; gy++) {
        for (let gx = 0; gx < tx; gx++) {
          equalizeTileAlpha(
            outData, w, gx * tw, gy * th, tw, th, baseCov[gy * tx + gx], cutoffByte, maxScale, hits, remap,
          );
        }
      }
    } else {
      let meanCov = 0;
      for (let k = 0; k < baseCov.length; k++) meanCov += baseCov[k];
      meanCov /= baseCov.length;
      equalizeTileAlpha(outData, w, 0, 0, w, h, meanCov, cutoffByte, maxScale, hits, remap);
    }
  }

  return levels;
}

function readSourceRgba(imageSource, takeOwnership = false) {
  const w = imageSource?.width || imageSource?.naturalWidth || 0;
  const h = imageSource?.height || imageSource?.naturalHeight || 0;
  if (!w || !h) return null;

  if (imageSource?.data && imageSource.data.length === w * h * 4) {
    const { data } = imageSource;
    if (takeOwnership && data instanceof Uint8Array && data.buffer instanceof ArrayBuffer &&
        data.byteLength === data.buffer.byteLength) {
      return { data: new Uint8ClampedArray(data.buffer), width: w, height: h };
    }
    return { data: new Uint8ClampedArray(imageSource.data), width: w, height: h };
  }
  const canvas = typeof OffscreenCanvas !== 'undefined'
    ? new OffscreenCanvas(w, h)
    : (typeof document !== 'undefined' ? Object.assign(document.createElement('canvas'), { width: w, height: h }) : null);
  if (!canvas) return null;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(imageSource, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  return { data: imgData.data, width: w, height: h };
}

function applyLevelsToTexture(tex, levels, minFilter = null) {
  if (typeof ImageData === 'function') {
    tex.mipmaps = levels.map(lv => new ImageData(lv.data, lv.width, lv.height));
  } else {
    tex.mipmaps = levels.map(lv => ({ data: lv.data, width: lv.width, height: lv.height }));
  }
  // Point `tex.image` at mip 0 ImageData so the original ImageBitmap can be closed immediately (saves ~29 MiB RAM)
  tex.image = tex.mipmaps[0];
  tex.generateMipmaps = false;
  if (minFilter != null) tex.minFilter = minFilter;
  return tex.mipmaps.length;
}

/**
 * Synchronous fallback for environments without Web Workers (e.g., Node tests).
 */
export function attachCoveragePreservingMips(tex, imageSource, opts = {}) {
  if (!tex || !imageSource) return false;
  const src = readSourceRgba(imageSource);
  if (!src) return false;
  const levels = buildFoliageMipChain(src.data, src.width, src.height, opts);
  applyLevelsToTexture(tex, levels, opts.minFilter);
  return true;
}

let mipWorker = null;
let mipWorkerFailed = false;
let mipJobSeq = 1;
const pendingMipJobs = new Map();

function getMipWorker() {
  if (mipWorkerFailed || typeof Worker !== 'function') return null;
  if (mipWorker) return mipWorker;
  try {
    mipWorker = new Worker(new URL('./foliage-mips-worker.mjs', import.meta.url), { type: 'module' });
    mipWorker.onmessage = (ev) => {
      const { id, levels, error } = ev.data || {};
      const job = pendingMipJobs.get(id);
      if (!job) return;
      pendingMipJobs.delete(id);
      if (error) job.reject(new Error(error));
      else job.resolve(levels);
    };
    mipWorker.onerror = mipWorker.onmessageerror = () => {
      mipWorkerFailed = true;
      for (const job of pendingMipJobs.values()) job.reject(new Error('foliage-mips worker error'));
      pendingMipJobs.clear();
      try { mipWorker.terminate(); } catch {}
      mipWorker = null;
    };
    return mipWorker;
  } catch {
    mipWorkerFailed = true;
    return null;
  }
}

/**
 * Offload foliage mip pyramid generation to a dedicated module Web Worker using transferable
 * ArrayBuffers so main-thread menu/garage interaction stays silky smooth (falls back safely).
 */
export async function attachCoveragePreservingMipsAsync(tex, imageSource, opts = {}) {
  if (!tex || !imageSource) return false;
  const src = readSourceRgba(imageSource, opts.takeOwnership);
  if (!src) return false;

  const worker = getMipWorker();
  if (worker) {
    try {
      const id = mipJobSeq++;
      const plainOpts = {
        alphaCutoff: opts.alphaCutoff ?? 0.29,
        tilesX: opts.tilesX ?? 1,
        tilesY: opts.tilesY ?? 1,
        maxScale: opts.maxScale ?? 2.6,
      };
      const transferBuf = src.data.buffer;
      const levels = await new Promise((resolve, reject) => {
        pendingMipJobs.set(id, { resolve, reject });
        try {
          worker.postMessage({ id, rgba: transferBuf, width: src.width, height: src.height, opts: plainOpts }, [transferBuf]);
        } catch (error) {
          pendingMipJobs.delete(id);
          reject(error);
        }
      });
      const wrapped = levels.map(lv => ({
        data: new Uint8ClampedArray(lv.buffer),
        width: lv.width,
        height: lv.height,
      }));
      applyLevelsToTexture(tex, wrapped, opts.minFilter);
      return true;
    } catch {
      // The asset cache can decode the compressed source again if a worker
      // failed after taking the only copy of the decoded pixels.
      if (opts.takeOwnership && imageSource.data?.byteLength === 0) return false;
      // Fall back safely to synchronous builder on worker load/CSP failure
      const fresh = readSourceRgba(imageSource);
      if (!fresh) return false;
      const levels = buildFoliageMipChain(fresh.data, fresh.width, fresh.height, opts);
      applyLevelsToTexture(tex, levels, opts.minFilter);
      return true;
    }
  }

  const levels = buildFoliageMipChain(src.data, src.width, src.height, opts);
  applyLevelsToTexture(tex, levels, opts.minFilter);
  return true;
}
