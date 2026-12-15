// Approximate foliage extinction in five directions, once per source mesh.
// Accumulate leaf card area rather than vertex count so tessellation does
// not make dense parts of the crown opaque. Grid units are metres.
export function bakeCanopyVisibility(position, index) {
  const count = position.count;
  if (!count) return new Uint8Array(0);
  const coords = new Float32Array(3 * count);
  const lo = [Infinity, Infinity, Infinity],
    hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < count; i++) {
    const x = position.getX(i),
      y = position.getY(i),
      z = position.getZ(i);
    for (let k = 0; k < 3; k++) {
      const p = k === 0 ? x : k === 1 ? y : z;
      lo[k] = Math.min(lo[k], p);
      hi[k] = Math.max(hi[k], p);
      coords[3 * i + k] = p;
    }
  }
  const cell = Math.max(0.76, ...hi.map((v, k) => (v - lo[k]) / 40));
  const size = hi.map((v, k) => Math.ceil((v - lo[k]) / cell) + 3);
  const [nx, ny, nz] = size;
  const plane = nx * ny;
  const density = new Float32Array(plane * nz);
  for (let i = 0; i < coords.length; i++) coords[i] = (coords[i] - lo[i % 3]) / cell + 1;
  function deposit(x, y, z, weight) {
    const ix = Math.floor(x),
      iy = Math.floor(y),
      iz = Math.floor(z);
    const base = ix + nx * iy + plane * iz;
    x -= ix;
    y -= iy;
    z -= iz;
    for (let k = 0; k < 8; k++) {
      const p = base + (k & 1) + ((k >> 1) & 1) * nx + (k >> 2) * plane;
      density[p] += weight * (k & 1 ? x : 1 - x) * (k & 2 ? y : 1 - y) * (k & 4 ? z : 1 - z);
    }
  }
  for (let t = 0; t < (index?.count ?? count); t += 3) {
    const a = 3 * (index ? index.getX(t) : t);
    const b = 3 * (index ? index.getX(t + 1) : t + 1);
    const c = 3 * (index ? index.getX(t + 2) : t + 2);
    const ax = coords[a],
      ay = coords[a + 1],
      az = coords[a + 2];
    const x = coords[b] - ax,
      y = coords[b + 1] - ay,
      z = coords[b + 2] - az;
    const u = coords[c] - ax,
      v = coords[c + 1] - ay,
      w = coords[c + 2] - az;
    const area = 0.5 * Math.hypot(y * w - z * v, z * u - x * w, x * v - y * u);
    deposit(ax + (x + u) / 3, ay + (y + v) / 3, az + (z + w) / 3, 0.55 * area);
    for (const p of [a, b, c]) deposit(coords[p], coords[p + 1], coords[p + 2], 0.15 * area);
  }
  // Ignore the vertex's own cell. Extinction includes the average gap
  // between needles on a cutout card and its projected area to the light.
  function visibility(p, stride, steps) {
    let depth = 0;
    for (let i = 0; i < steps; i++) depth += density[(p += stride)];
    return Math.exp(-0.19 * depth);
  }
  const bytes = new Uint8Array(4 * count);
  for (let i = 0; i < count; i++) {
    const x = Math.round(coords[3 * i]),
      y = Math.round(coords[3 * i + 1]),
      z = Math.round(coords[3 * i + 2]);
    const p = x + y * nx + z * plane;
    const east = visibility(p, 1, nx - x - 1),
      west = visibility(p, -1, x);
    const south = visibility(p, plane, nz - z - 1),
      north = visibility(p, -plane, z);
    // First-order horizontal lobe plus the zenith. The vertex shader rotates
    // the light into each instance's local frame before evaluating the lobe.
    bytes[4 * i] = Math.round((255 * (east + west + south + north)) / 4);
    bytes[4 * i + 1] = Math.round(127.5 * (1 + east - west));
    bytes[4 * i + 2] = Math.round(127.5 * (1 + south - north));
    bytes[4 * i + 3] = Math.round(255 * visibility(p, nx, ny - y - 1));
  }
  return bytes;
}
