// Fast path for the bundled Radiance panorama. Leave other dimensions,
// headers and encodings to HDRLoader. Keep its half-float rounding exactly.
export function garageEnvironment(T, buffer) {
  const header = '#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 512 +X 1024\n';
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < header.length; i++) {
    if (bytes[i] !== header.charCodeAt(i)) return null;
  }
  const width = 1024, height = 512;
  const row = new Uint8Array(width * 4);
  const rgba = new Uint16Array(width * height * 4);
  // A channel byte and the shared RGBE exponent fully determine the
  // result. Compute one 256-entry table per exponent actually encountered.
  const tables = new Array(256);
  const alpha = T.DataUtils.toHalfFloat(1);
  let src = header.length, dst = 0;
  for (let y = 0; y < height; y++) {
    if (bytes[src++] !== 2 || bytes[src++] !== 2 ||
        bytes[src++] !== width >> 8 || bytes[src++] !== (width & 255)) return null;
    let offset = 0;
    while (offset < row.length) {
      const code = bytes[src++];
      const count = code > 128 ? code - 128 : code;
      if (!count || offset + count > row.length ||
          src + (code > 128 ? 1 : count) > bytes.length) return null;
      if (code > 128) {
        row.fill(bytes[src++], offset, offset + count);
      } else {
        for (let i = 0; i < count; i++) row[offset + i] = bytes[src++];
      }
      offset += count;
    }
    for (let x = 0; x < width; x++) {
      const exponent = row[3 * width + x];
      let table = tables[exponent];
      if (!table) {
        table = tables[exponent] = new Uint16Array(256);
        const scale = 2 ** (exponent - 128) / 255;
        for (let v = 0; v < 256; v++) table[v] = T.DataUtils.toHalfFloat(Math.min(65504, v * scale));
      }
      rgba[dst++] = table[row[x]];
      rgba[dst++] = table[row[width + x]];
      rgba[dst++] = table[row[2 * width + x]];
      rgba[dst++] = alpha;
    }
  }
  const texture = new T.DataTexture(rgba, width, height, T.RGBAFormat, T.HalfFloatType);
  texture.colorSpace = T.LinearSRGBColorSpace;
  texture.minFilter = texture.magFilter = T.LinearFilter;
  texture.flipY = true;
  texture.needsUpdate = true;
  return texture;
}
