import { OVAL_HALF_STRAIGHT as H, OVAL_TURN_R as R } from '../terrain-height.mjs';

// One lap of old wheel cuts. Rows follow the centreline, columns run across
// it. Store two slopes, compaction and elevation in one linear RGBA8 atlas.
// Fresh impressions remain in the simulation's world-space storage texture.
export const WEAR_WIDTH_M = 20;

export function bakeTrackWear(lapLength, width = 512, rows = 2048) {
  const pixels = new Uint8Array(width * rows * 4);
  const elevation = new Float32Array(rows * width);
  const pressure = new Float32Array(rows * width);
  const dx = WEAR_WIDTH_M / width;
  const dy = lapLength / rows;
  const tau = 2 * Math.PI;
  let seed = 3481;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  // Successive cars take different lines and leave a pair of tyre cuts.
  // Integer harmonics join exactly at the start line, even through bends.
  for (let pass = 0; pass < 11; pass++) {
    const offset = (pass - 5) * 1.07 + (random() - 0.5) * 0.65;
    const phase = random() * tau;
    const bend = 3 + Math.floor(random() * 5);
    const halfAxle = 0.70 + random() * 0.20;
    const radius = 0.088 + random() * 0.121;
    const load = 0.52 + random() * 0.48;
    for (let y = 0; y < rows; y++) {
      const a = (y + 0.5) * tau / rows;
      const line = offset + 0.95 * Math.sin(bend * a + phase)
        + 0.28 * Math.sin(13 * a + 3 * phase) + 0.085 * Math.sin(32 * a - phase);
      const depth = load * Math.max(0, Math.min(1, 0.52 + 0.39 * Math.sin(a * 9 + phase)
        + 0.28 * Math.cos(a * 27 - phase) + 0.19 * Math.sin(a * 75 + phase)));
      for (let side = -1; side <= 1; side += 2) {
        const centre = (line + side * halfAxle + (random() - 0.5) * 0.025) / dx + width / 2 - 0.5;
        const r = radius * (1 + 0.21 * Math.cos(21 * a + phase + side)) / dx;
        const end = Math.min(width, Math.ceil(centre + 2 * r));
        for (let x = Math.max(0, Math.floor(centre - 2 * r)); x < end; x++) {
          const i = y * width + x;
          const u = Math.abs(x - centre) / r;
          const u2 = u * u;
          const bed = Math.max(0, 1 - u2 * u2);
          const ridge = Math.max(0, 1 - ((u - 1.25) * 2.45) ** 2);
          const strength = depth * (0.72 + 0.56 * random());
          pressure[i] = Math.max(pressure[i], strength * bed);
          elevation[i] += strength * (0.026 * ridge - 0.038 * bed);
        }
      }
    }
  }
  const byte = v => Math.min(255, Math.max(0, Math.round(v * 255)));
  for (let y = 0; y < rows; y++) {
    const prev = ((y + rows - 1) % rows) * width;
    const next = ((y + 1) % rows) * width;
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const slope = x === 0 || x === width - 1 ? 0 : (elevation[i-1] - elevation[i+1]) / (2 * dx);
      pixels[4*i] = byte(0.5 + slope * 0.65);
      pixels[4*i+1] = byte(0.5 + (elevation[prev+x] - elevation[next+x]) / (2 * dy));
      pixels[4*i+2] = byte(pressure[i]);
      pixels[4*i+3] = byte(0.62 + elevation[i] * 10);
    }
  }
  return { pixels, width, rows };
}

// Same lap origin and winding as evalOvalArcLength in soft-terrain-gpu.
// Read three points across the tyre from the CPU copy of the wear atlas.
// This measures old cuts, not live wheel sinkage or water depth.
export function tyreCutAt({ pixels, width, rows }, x, y) {
  const dx = x - Math.max(-H, Math.min(H, x));
  const off = Math.hypot(dx, y) - R;
  if (Math.abs(off) >= 8.3) return 0;
  let arc;
  if (x > H) arc = H + R * (Math.atan2(y, dx) + Math.PI / 2);
  else if (x < -H) {
    const a = Math.atan2(y, dx);
    arc = 3 * H + R * (Math.PI / 2 + a + (a < 0 ? 2 * Math.PI : 0));
  } else arc = y < 0 ? x : 2 * H + R * Math.PI - x;
  const v = arc / (4 * H + 2 * Math.PI * R);
  const row = Math.floor((v - Math.floor(v)) * rows);
  const col = Math.floor((off / WEAR_WIDTH_M + 0.5) * width);
  const i = 4 * (row * width + col) + 2;
  const step = 4 * Math.round(0.085 * width / WEAR_WIDTH_M);
  return (pixels[i - step] + 2 * pixels[i] + pixels[i + step]) / 1020;
}
