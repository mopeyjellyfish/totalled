// Rear contact in simulation space (+X forward, +Y left, +Z up). Reuse the
// caller's output object across the terrain and particle dispatch loops.
import { listVehicleManifests } from './registry.mjs';

const fleet = listVehicleManifests();

export function rearContact(out, data, stride, index, right) {
  const b = index * stride;
  const { wheelLayout: wheel, curbMassKg } = fleet[index];
  const x = wheel.rearX, y = right ? -wheel.rearHalfTrack : wheel.rearHalfTrack;
  const s = Math.sin(data[b+3]), c = Math.cos(data[b+3]);
  const vx = data[b+6], vy = data[b+7];
  const speed = Math.hypot(vx, vy);
  const lateral = c*vy - s*vx;
  const side = right ? 1 : 0;
  const slip = stride >= 36 ? data[b+34+side] : stride >= 30 ? data[b+25] : 0;
  const travel = stride >= 20 ? data[b+18+side] : 0;
  out.x = data[b] + c*x - s*y;
  out.y = data[b+1] + s*x + c*y;
  out.z = data[b+2] - .088 + travel + y*data[b+4] - x*data[b+5];
  out.surface = stride >= 30 ? data[b+26+side] : 5;
  out.water = stride >= 30 ? data[b+28+side] : 0;
  out.scrub = Math.min(1, Math.hypot(lateral, slip) / Math.max(3, speed*.58));
  out.pressure = Math.min(1.65, Math.max(.45,
    (curbMassKg / 1100) * (.225 / wheel.widthM) * (1 + 1.8*travel)));
  return out;
}
