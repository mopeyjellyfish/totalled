// Match CanvasTexture's default bottom-up upload. Bake the orientation
// once so a texture upload does not have to flush earlier GPU commands.
// Preserve the source atlas for callers that reuse its pixels.
export function staticMap(T, data, width, height) {
  const stride = width * 4;
  const bytes = new Uint8Array(stride * height);
  for (let row = 0; row < height; row++) {
    const src = row * stride;
    bytes.set(data.subarray(src, src + stride), (height - 1 - row) * stride);
  }
  const map = new T.DataTexture(bytes, width, height);
  map.flipY = false;
  map.magFilter = T.LinearFilter;
  map.minFilter = T.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  return map;
}
