// Placement follows arena-world.mjs in simulation metres. The two roof
// silhouettes share one tap because only the nearest is audible here.
import { OVAL_BARRIER_OFFSET, OVAL_HALF_STRAIGHT, OVAL_TURN_R, worldGroundZBlender } from '../terrain-height.mjs';

const barnX = -150,
  barnY = -96,
  c = Math.cos(0.35),
  s = Math.sin(0.35);
const bound = (x, extent) => Math.max(-extent, Math.min(x, extent));
// The venue is bounded in metres. Scalar distance avoids the per-ray
// argument packing and scaling of the arbitrary-dimensional norm.
export const lengthMetres = (x, y, z = 0) => Math.sqrt(x * x + y * y + z * z);
// Tap order is barrier, grandstand, tower, barn.

// First return with a source and listener near the car. A tapered gain at
// the end of each surface prevents a snapping echo at the edge of the roof.
// Each tap contains seconds, pressure gain, pan, low-pass cutoff (Hz).
function path(out, i, speed, dx, dy, distance, material, cutoff, sin, cos, maxDistance) {
  const range = Math.max(0.8, distance);
  const edge = Math.min(1, Math.max(0, (maxDistance - range) / 8));
  out[i] = (2 * range) / speed;
  out[i + 1] = (edge * material) / (1 + 0.108 * range);
  out[i + 2] = (0.74 * (dx * sin - dy * cos)) / Math.max(1, lengthMetres(dx, dy));
  out[i + 3] = cutoff / (1 + 0.017 * range);
}

export function arenaReturns(out, pose, airC = 20) {
  const x = pose.x,
    y = -pose.z,
    yaw = pose.yaw || 0;
  const speed = 331.3 + 0.606 * bound(Number.isFinite(airC) ? airC : 20, 50);
  if (!Number.isFinite(x + y + yaw)) {
    out.fill(0);
    return speed;
  }
  const sin = Math.sin(yaw),
    cos = Math.cos(yaw);
  const radial = x - bound(x, OVAL_HALF_STRAIGHT);
  const wallDistance = OVAL_TURN_R + OVAL_BARRIER_OFFSET - lengthMetres(radial, y);
  const tyreStacks = Math.max(0, Math.min(1, (Math.abs(x) - 54) / 3));
  path(out, 0, speed, radial, y, wallDistance, 0.42 - 0.21 * tyreStacks, 5400 - 3500 * tyreStacks, sin, cos, 30);

  const end = bound(x, 32) - x;
  const front = (y < 0 ? -1 : 1) * (OVAL_TURN_R + 16) - y;
  path(out, 4, speed, end, front, lengthMetres(end, front, 6.8), 0.57 / (1 + 0.007 * end * end), 3900, sin, cos, 40);

  const dx = 4 - x,
    dy = -14.5 - y;
  path(out, 8, speed, dx, dy, lengthMetres(dx, dy, 2.5), 0.27, 2900, sin, cos, 29);

  // Closest point on the 26 by 18 metre rotated gable barn.
  const a = bound((x - barnX) * c + (y - barnY) * s, 13);
  const b = bound((y - barnY) * c - (x - barnX) * s, 9);
  const bx = barnX + a * c - b * s - x,
    by = barnY + a * s + b * c - y;
  path(out, 12, speed, bx, by, lengthMetres(bx, by, 3), 0.28, 2500, sin, cos, 112);
  return speed;
}

// Horizontal extents and heights mirror ARENA_INFIELD_OBBS in
// sim/src/water_terrain.rs. Static barriers extend down into the terrain.
const structures = [
  [-11.25, -10.81, 3.36, 1.12, 0.16, 2.55, 0.83],
  [-2.84, -12.81, 3.5, 1.14, 0.22, 2.55, 0.8],
  [4, -14.5, 1.58, 1.58, 0, 5.4, 0.92],
  [0.8, -10.2, 1.22, 0.5, 0.12, 1, 0.26],
  [0, -20.8, 1.65, 0.36, 0, 6.2, 0.54],
].map(([x, y, l, w, yaw, height, weight]) => ({
  x,
  y,
  l,
  w,
  c: Math.cos(yaw),
  s: Math.sin(yaw),
  weight,
  bottom: -8,
  top: worldGroundZBlender(x, y) + height,
  radius: lengthMetres(l, w),
}));
const tower = structures[2];

// Rust HullProfileSpec in simSpecIndex order. Front, rear, widest arch,
// floor and roof in body metres. These bounds include the bumpers.
const hulls = [
  [2.15, -2.06, 0.848, 0.18, 1.36],
  [2.38, -2.3, 0.94, 0.17, 1.32],
  [2.52, -2.48, 0.99, 0.34, 1.88],
  [1.92, -1.86, 0.72, 0.31, 1.44],
  [2.38, -2.38, 0.98, 0.26, 2.08],
  [2.18, -2.06, 0.94, 0.19, 1.2],
].map(([front, rear, w, bottom, top]) => {
  const l = (front - rear) * 0.5;
  return { l, w, bottom, top, offset: (front + rear) * 0.5, radius: lengthMetres(l, w) };
});

// Segment versus a yawed solid. Clip its parameter interval against the
// two horizontal slabs, then test height only over that interval. This
// keeps a rising ray from crossing a roof merely because one end is low.
function screen(o, x, y, z, dx, dy, dz, length) {
  const rx = x - o.x,
    ry = y - o.y;
  const radius = o.radius + 0.15;
  if (
    Math.abs(rx + dx * 0.5) > radius + Math.abs(dx) * 0.5 ||
    Math.abs(ry + dy * 0.5) > radius + Math.abs(dy) * 0.5 ||
    Math.min(z, z + dz) > o.top + 0.1 ||
    Math.max(z, z + dz) < o.bottom - 0.1
  )
    return 0;
  const a = rx * o.c + ry * o.s,
    b = ry * o.c - rx * o.s;
  const u = dx * o.c + dy * o.s,
    v = dy * o.c - dx * o.s;
  const along = o.l + Math.abs(u) * 0.5 - Math.abs(a + 0.5 * u);
  const across = o.w + Math.abs(v) * 0.5 - Math.abs(b + 0.5 * v);
  const normal = (o.l * Math.abs(v) + o.w * Math.abs(u) - Math.abs(a * v - b * u)) / length;
  const depth = Math.min(along, across, normal);
  if (depth <= -0.15) return 0;
  let enter = 0,
    exit = 1;
  if (Math.abs(u) > 1e-6) {
    const center = -a / u,
      span = (o.l + 0.15) / Math.abs(u);
    enter = Math.max(enter, center - span);
    exit = Math.min(exit, center + span);
  }
  if (Math.abs(v) > 1e-6) {
    const center = -b / v,
      span = (o.w + 0.15) / Math.abs(v);
    enter = Math.max(enter, center - span);
    exit = Math.min(exit, center + span);
  }
  const low = z + dz * (dz > 0 ? enter : exit);
  const high = z + dz * (dz > 0 ? exit : enter);
  const vertical = Math.min(o.top - low, high - o.bottom);
  // Feather both the horizontal silhouette and the vertical clearance.
  return o.weight * Math.max(0, Math.min(1, (depth + 0.15) / 0.75, (vertical + 0.1) / 0.4));
}

// One set of blockers per telemetry update. Wrecks still cast a shadow.
// Slots refer to rival array offsets so a source never blocks itself.
export class AcousticScene {
  constructor() {
    this.ray = {}; // Reuse the same endpoint data for all three returns.
    this.cars = Array.from({ length: 6 }, () => ({}));
    this.count = this.screenedEchoes = 0;
  }
  update(rivals, stride, fleet) {
    this.count = this.screenedEchoes = 0;
    if (!rivals || !(stride >= 39)) return this;
    for (let i = 0; i < 6 && (i + 1) * stride <= rivals.length; i++) {
      const b = i * stride;
      if (!(rivals[b + 36] || rivals[b + 11])) continue;
      const yaw = rivals[b + 3],
        z = rivals[b + 2];
      if (!Number.isFinite(rivals[b] + rivals[b + 1] + z + yaw)) continue;
      const h = hulls[fleet?.[i]?.simSpecIndex ?? i] ?? hulls[0];
      const o = this.cars[this.count++];
      o.source = b;
      o.c = Math.cos(yaw);
      o.s = Math.sin(yaw);
      o.x = rivals[b] + o.c * h.offset;
      o.y = rivals[b + 1] + o.s * h.offset;
      o.bottom = z + h.bottom;
      o.top = z + h.top;
      o.l = h.l;
      o.w = h.w;
      o.radius = h.radius;
      o.weight = 0.56;
    }
    return this;
  }
  occlusion(x, y, z, sx, sy, sz, source, reflector) {
    const dx = sx - x,
      dy = sy - y,
      dz = sz - z;
    const length = Math.sqrt(dx * dx + dy * dy);
    if (length < 0.001) return 0;
    let transmission = 1;
    if (Math.min(x, sx) < 7 && Math.max(x, sx) > -16 && Math.min(y, sy) < -8 && Math.max(y, sy) > -22) {
      for (const o of structures) {
        if (o !== reflector) transmission *= 1 - screen(o, x, y, z, dx, dy, dz, length);
      }
    }
    for (let i = 0; i < this.count; i++) {
      const o = this.cars[i];
      if (o.source !== source) transmission *= 1 - screen(o, x, y, z, dx, dy, dz, length);
    }
    return 1 - transmission;
  }
}

// Point-to-point check for diagnostic callers outside the frame loop.
export function occlusion(x, y, sx, sy, rivals, stride, source) {
  return new AcousticScene().update(rivals, stride).occlusion(x, y, 0.85, sx, sy, 0.85, source);
}

// The direct voice already tracks approach speed. Delay a dry copy by
// excess path length so the moving read head adds only differential Doppler.
function bounce(scene, out, i, bx, by, h, gain, hz) {
  const { x, y, z, sx, sy, sz, d, speed, sin, cos, source } = scene.ray;
  const bz = (z + sz) * 0.5 + h;
  const first = lengthMetres(bx - sx, by - sy, bz - sz);
  const last = lengthMetres(bx - x, by - y, bz - z);
  const extra = Math.max(0.25, first + last - d);
  const fade = Math.max(0, Math.min(1, (65 - extra) / 12));
  // An obstructed direct path may still have a clear roof return. Test
  // each leg individually and exclude the surface producing the echo.
  let blocked = 0;
  if (fade * gain > 0.001) {
    const reflector = i === 8 ? tower : undefined;
    const a = scene.occlusion(sx, sy, sz, bx, by, bz, source, reflector);
    const b = scene.occlusion(x, y, z, bx, by, bz, source, reflector);
    blocked = 1 - (1 - a) * (1 - b);
    gain *= 1 - 0.64 * blocked;
    if (blocked > 0) hz *= Math.pow(0.065, blocked);
  }
  out[i] = extra / speed;
  out[i + 1] = (fade * gain * (1 + 0.11 * d)) / (1 + 0.11 * (first + last));
  out[i + 2] = (0.72 * ((bx - x) * sin - (by - y) * cos)) / Math.max(1, last);
  out[i + 3] = hz / (1 + 0.012 * (first + last));
  if (blocked > 0.1 && out[i + 1] > 0.001) scene.screenedEchoes++;
}

// Three independent paths per rival. The wall uses a tangent plane at
// the midpoint's projection onto the oval, exact on the straight sections.
export function rivalAcoustics(
  out,
  pose,
  rivals,
  stride,
  b,
  speed,
  d,
  cos,
  sin,
  scene = new AcousticScene().update(rivals, stride),
) {
  const x = pose.x,
    y = -pose.z,
    sx = rivals[b],
    sy = rivals[b + 1];
  // Shared engine/listener centre above the chassis origins.
  const z = (pose.heave || 0) + 0.85,
    sz = (rivals[b + 2] || 0) + 0.85;
  const ray = scene.ray;
  ray.x = x;
  ray.y = y;
  ray.z = z;
  ray.sx = sx;
  ray.sy = sy;
  ray.sz = sz;
  ray.d = lengthMetres(d, sz - z);
  ray.speed = speed;
  ray.sin = sin;
  ray.cos = cos;
  ray.source = b;
  const mx = (x + sx) * 0.5,
    my = (y + sy) * 0.5;
  const cx = bound(mx, OVAL_HALF_STRAIGHT);
  const radial = Math.max(0.001, lengthMetres(mx - cx, my));
  const nx = (mx - cx) / radial,
    ny = mx === cx ? (my < 0 ? -1 : 1) : my / radial;
  const outer = OVAL_TURN_R + OVAL_BARRIER_OFFSET;
  const ear = Math.max(0.3, outer - (x - cx) * nx - y * ny);
  const car = Math.max(0.3, outer - (sx - cx) * nx - sy * ny);
  const t = ear / (ear + car);
  const wx = x + (sx + 2 * car * nx - x) * t,
    wy = y + (sy + 2 * car * ny - y) * t;
  const rubber = Math.max(0, Math.min(1, (Math.abs(wx) - 54) / 3));
  bounce(scene, out, 0, wx, wy, 0.5, 0.42 - 0.21 * rubber, 5400 - 3500 * rubber);
  const stand = (my < 0 ? -1 : 1) * (OVAL_TURN_R + 16);
  const tx = x + ((sx - x) * (stand - y)) / (2 * stand - y - sy || 1);
  const end = bound(tx, 32);
  const roof = 0.49 / (1 + 0.008 * (end - tx) ** 2);
  bounce(scene, out, 4, end, stand, 6.8, roof, 3900);
  const towerGain = 0.25 / (1 + 0.003 * ((mx - tower.x) ** 2 + (my - tower.y) ** 2));
  bounce(scene, out, 8, tower.x, tower.y, 2.5, towerGain, 2900);
  return scene.occlusion(x, y, z, sx, sy, sz, b);
}
