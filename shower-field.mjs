// Rust publishes RGBA8 at 8 m centres, with the southernmost row first.
// Three.js world Z points south. Interpolate in space at render frequency,
// without running the atmosphere again for each camera or car.
export function precipitationAt(air, x, z, channel = 0) {
  const map = air.map;
  if (!map) return air.rate * (channel ? air.solid : 1 - air.solid);
  const u = Math.max(0, Math.min(23, (x + 92) / 8));
  const v = Math.max(0, Math.min(11, (44 - z) / 8));
  const i = Math.min(22, u | 0), j = Math.min(10, v | 0);
  const k = (j * 24 + i) * 4 + channel;
  const f = u - i;
  const south = map[k] + (map[k + 4] - map[k]) * f;
  const north = map[k + 96] + (map[k + 100] - map[k + 96]) * f;
  return (south + (north - south) * (v - j)) * (1.3 / 255);
}
