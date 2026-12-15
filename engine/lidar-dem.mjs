// Shared 1-Meter USGS 3DEP Airborne LiDAR DEM Decoder & Bilinear Sampler.
// Replaces duplicated Int16 base64 decoders & bilinear samplers across every map!

export function decodeInt16Base64(b64, expectedCount) {
  let bytes;
  if (typeof Buffer !== 'undefined') {
    bytes = Buffer.from(b64, 'base64');
  } else {
    const bin = atob(b64);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  }
  const out = new Int16Array(expectedCount);
  for (let i = 0; i < expectedCount; i++) {
    const lo = bytes[i * 2];
    const hi = bytes[i * 2 + 1];
    let v = lo | (hi << 8);
    if (v >= 0x8000) v -= 0x10000;
    out[i] = v;
  }
  return out;
}

/**
 * Create a fast cached bilinear LiDAR elevation sampler (in Blender XY metres -> Z metres).
 */
export function createLidarDemSampler({
  width,
  height,
  minX,
  maxX,
  minY,
  maxY,
  baseM,
  scaleM,
  b64,
}) {
  let cache = null;
  const invSpanX = 1.0 / (maxX - minX);
  const invSpanY = 1.0 / (maxY - minY);
  const wMax = width - 1;
  const hMax = height - 1;

  function ensureGrid() {
    if (!cache) cache = decodeInt16Base64(b64, width * height);
    return cache;
  }

  return function sampleLidarM(bx, by) {
    const g = ensureGrid();
    const u = Math.max(0, Math.min(1, (bx - minX) * invSpanX)) * wMax;
    const v = Math.max(0, Math.min(1, (by - minY) * invSpanY)) * hMax;
    const x0 = Math.min(wMax, Math.floor(u));
    const y0 = Math.min(hMax, Math.floor(v));
    const x1 = Math.min(wMax, x0 + 1);
    const y1 = Math.min(hMax, y0 + 1);
    const fx = u - x0;
    const fy = v - y0;
    const z00 = g[y0 * width + x0];
    const z10 = g[y0 * width + x1];
    const z01 = g[y1 * width + x0];
    const z11 = g[y1 * width + x1];
    const z0 = z00 + (z10 - z00) * fx;
    const z1 = z01 + (z11 - z01) * fx;
    return baseM + (z0 + (z1 - z0) * fy) * scaleM;
  };
}
