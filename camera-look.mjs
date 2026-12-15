// Camera look controller for Chase 360° orbit and First-Person (Driver) anatomical head look.
// Supports Left-Click + Mouse Drag and Gamepad Right Stick (axes[2], axes[3]).

export const DRIVER_YAW_MAX = (105 * Math.PI) / 180;   // ±105° realistic seated head/neck turn
export const DRIVER_PITCH_MIN = (-25 * Math.PI) / 180; // -25° down (dash / pedals / shifter)
export const DRIVER_PITCH_MAX = (32 * Math.PI) / 180;  // +32° up (interior mirror / header)

// Balanced Wreckfest / Dirt Rally chase framing: shows full car, all 4 knobby tyres, mud ruts & clear sightline over the roof into turns!
export const CHASE_DEFAULT_PITCH = Math.atan2(1.45, 6.75); // ~12.1° elevated heroic chase angle (~2.17 m eye height)
export const CHASE_PITCH_MIN = (4 * Math.PI) / 180;       // +4° low bumper level (stays above road)
export const CHASE_PITCH_MAX = (52 * Math.PI) / 180;      // +52° high 3/4 overhead
export const CHASE_DIST = 6.75;
export const CHASE_DIST_MIN = 2.4;
export const CHASE_DIST_MAX = 15.0;

const STICK_DEADZONE = 0.14;
const CHASE_RECENTER_DELAY_S = 1.25;

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function wrapPi(a) {
  let x = a;
  while (x > Math.PI) x -= Math.PI * 2;
  while (x < -Math.PI) x += Math.PI * 2;
  return x;
}

export function activeGamepad(pads = globalThis.navigator?.getGamepads?.()) {
  if (!pads) return null;
  for (let i = 0; i < pads.length; i++) {
    const g = pads[i];
    if (g && g.connected !== false) return g;
  }
  return null;
}

export function readRightStick(pad) {
  if (!pad?.axes || pad.axes.length < 4) return [0, 0];
  const dead = v => {
    const n = Number(v) || 0;
    const mag = Math.abs(n);
    if (mag <= STICK_DEADZONE) return 0;
    return Math.sign(n) * Math.min(1, (mag - STICK_DEADZONE) / (1 - STICK_DEADZONE));
  };
  return [dead(pad.axes[2]), dead(pad.axes[3])];
}

export function createCameraLook() {
  return {
    // First-person (driver) head angles in radians: +yaw = left, +pitch = up.
    driverYaw: 0,
    driverPitch: 0,
    driverMouseYaw: 0,
    driverMousePitch: 0,
    // Chase orbit angles in radians: 0 yaw = directly behind vehicle.
    chaseYaw: 0,
    chasePitch: CHASE_DEFAULT_PITCH,
    chaseDist: CHASE_DIST,
    chaseDistTarget: CHASE_DIST,
    chaseIdleSec: CHASE_RECENTER_DELAY_S,
    terrainLiftY: 0,
    terrainLiftHoldSec: 0,
    // Active left-button drag state.
    dragging: false,
    dragMode: null, // 'driver' | 'chase'
  };
}

export function resetCameraLook(look) {
  look.driverYaw = 0;
  look.driverPitch = 0;
  look.driverMouseYaw = 0;
  look.driverMousePitch = 0;
  look.chaseYaw = 0;
  look.chasePitch = CHASE_DEFAULT_PITCH;
  look.chaseDist = CHASE_DIST;
  look.chaseDistTarget = CHASE_DIST;
  look.chaseIdleSec = CHASE_RECENTER_DELAY_S;
  look.terrainLiftY = 0;
  look.terrainLiftHoldSec = 0;
  look.dragging = false;
  look.dragMode = null;
}

// World space (+Z south). Only the two tall infield structures can block
// the whole boom. Match the footprints in water_terrain::ARENA_INFIELD_OBBS.
const infieldStructures = [
  { x: 4, z: 14.5, halfX: 1.58, halfZ: 1.58 },
  { x: 0, z: 20.8, halfX: 1.65, halfZ: .36 },
];

// Sample the sight line against roof envelopes baked from the actual Sculta
// rigs. Fade the padding before the body crosses the ray to avoid a hard cut
// as another racer moves alongside. No scene traversal or triangle raycasts.
function packClearance(roots, ax, ay, az, dx, dz, camY) {
  let height = camY;
  for (const root of roots) {
    const box = root.userData.roof;
    if (!root.visible || !box) continue;
    const x = ax - root.position.x, z = az - root.position.z;
    if (Math.abs(x) > Math.abs(dx) + 4 || Math.abs(z) > Math.abs(dz) + 4) continue;
    const c = Math.cos(box.yaw), s = Math.sin(box.yaw);
    for (let i = 4; i <= 12; i++) {
      const t = i / 12;
      const rx = x + dx*t, rz = z + dz*t;
      const edge = Math.max(Math.abs(rx*c - rz*s - box.cx) - box.halfX,
        Math.abs(rx*s + rz*c) - box.halfZ);
      if (edge >= .85) continue;
      const mix = Math.min(1, (.85 - edge) / .8);
      const clear = ay + (root.position.y + box.top + .48 - ay) / t;
      height = Math.max(height, camY + mix * Math.min(3, clear - camY));
    }
  }
  return height;
}

/**
 * Prevents exterior cameras (Chase, Inspect, Replay, Showroom) from ever clipping
 * underground through banked turns, dirt jumps, or outer concrete barriers / hillsides.
 *
 * - Pulls the camera ray smoothly inside the arena concrete barrier when the anchor is inside
 *   the track and the orbit pokes outside `barrierLimit`, or lifts cleanly over the barrier lip.
 * - Samples a 5-point frustum footprint + 3 mid-ray points against `groundZAt(bx, by)` so
 *   `camera.near` corners never slice into 14° banked walls or jump crests.
 * - Instant lift up (zero frames underground), smooth exponential decay down (zero bounce).
 */
export function resolveCameraTerrainGuard({
  anchorX,
  anchorY,
  anchorZ,
  camX,
  camY,
  camZ,
  groundZAt,
  barrierOffsetAt = null,
  rivalRoots = null,
  guardInfield = false,
  prevLiftY = 0,
  prevHoldSec = 0,
  dtSec = 0.016,
  minClearance = 0.72,
  barrierLimit = 10.12,
  barrierTopClearance = 1.56,
  minDist = 2.15,
  footprintRadius = 0.58,
  sightNear = 0.34,
  sightGrow = 0.045,
  liftHoldSec = 0.36,
}) {
  if (typeof groundZAt !== 'function') {
    return { x: camX, y: camY, z: camZ, liftY: 0, holdSec: 0, clamped: false };
  }

  let outX = camX;
  let outZ = camZ;
  let overBarrierLift = 0;

  // 1. Concrete barrier & outer hillside guard: if vehicle is inside the oval and desired camera
  //    extends across the concrete barrier (offset > barrierLimit), pull in along the ray (down to
  //    minDist) and smoothly lift above the concrete wall top if still crossing the lip!
  if (typeof barrierOffsetAt === 'function') {
    const anchorOff = barrierOffsetAt(anchorX, -anchorZ);
    if (Number.isFinite(anchorOff) && anchorOff < 11.45) {
      const dx = camX - anchorX;
      const dz = camZ - anchorZ;
      const horizDist = Math.hypot(dx, dz);
      if (horizDist > 0.05) {
        let hitT = 1.0;
        const steps = 8;
        for (let i = 1; i <= steps; i++) {
          const t = i / steps;
          const sx = anchorX + dx * t;
          const sz = anchorZ + dz * t;
          const off = barrierOffsetAt(sx, -sz);
          if (Number.isFinite(off) && off > barrierLimit) {
            hitT = (i - 1) / steps;
            break;
          }
        }
        if (hitT < 1.0) {
          // Refine exact barrier boundary with 4 binary-search steps
          let lo = hitT;
          let hi = Math.min(1.0, hitT + 1.0 / steps);
          for (let b = 0; b < 4; b++) {
            const mid = 0.5 * (lo + hi);
            const off = barrierOffsetAt(anchorX + dx * mid, -(anchorZ + dz * mid));
            if (Number.isFinite(off) && off > barrierLimit) hi = mid;
            else lo = mid;
          }
          const safeDist = Math.max(minDist, horizDist * lo);
          const scale = Math.min(1.0, safeDist / horizDist);
          outX = anchorX + dx * scale;
          outZ = anchorZ + dz * scale;
          const finalOff = barrierOffsetAt(outX, -outZ);
          if (Number.isFinite(finalOff) && finalOff > barrierLimit - 0.15) {
            // Vehicle is pressed right against the outer wall: lift camera cleanly above barrier lip
            const gz = groundZAt(outX, -outZ);
            if (Number.isFinite(gz)) overBarrierLift = gz + barrierTopClearance;
          }
        }
      }
    } else if (Number.isFinite(anchorOff) && anchorOff >= 11.45) {
      // Even when anchor sits right on/past the fence lip, keep camera lifted cleanly over barrier/tyre tops
      const camOff = barrierOffsetAt(outX, -outZ);
      if (Number.isFinite(camOff) && camOff > barrierLimit - 0.15) {
        const gz = groundZAt(outX, -outZ);
        if (Number.isFinite(gz)) overBarrierLift = gz + barrierTopClearance;
      }
    }
  }

  // Retract before the flag tower or gantry. Lift the shortened arm so
  // the player remains in frame even if backed up to the structure.
  let obstructionFloor = camY;
  if (guardInfield && Math.abs(anchorX) < 24 && Math.abs(anchorZ - 17) < 24) {
    const dx = outX - anchorX, dz = outZ - anchorZ;
    const length = Math.hypot(dx, dz);
    for (let d = .25; length > 0 && d <= length + .25; d += .25) {
      const t = Math.min(d / length, 1);
      const x = anchorX + t*dx, z = anchorZ + t*dz;
      if (infieldStructures.some(b => Math.abs(x-b.x) < b.halfX+.32 && Math.abs(z-b.z) < b.halfZ+.32)) {
        const f = Math.max(0, t - .35 / length);
        outX = anchorX + f*dx;
        outZ = anchorZ + f*dz;
        obstructionFloor += (1 - f) * 2.6;
        break;
      }
    }
  }
  if (rivalRoots) {
    obstructionFloor = Math.max(obstructionFloor,
      packClearance(rivalRoots, anchorX, anchorY, anchorZ, outX-anchorX, outZ-anchorZ, camY));
  }

  // 2. Multi-point frustum footprint & mid-ray terrain height envelope (guards near-plane corners on steep banks/jumps)
  const sampleGz = (wx, wz) => {
    const h = groundZAt(wx, -wz);
    return Number.isFinite(h) ? h : -1e9;
  };
  let maxGroundY = sampleGz(outX, outZ);
  const r = footprintRadius;
  maxGroundY = Math.max(
    maxGroundY,
    sampleGz(outX + r, outZ),
    sampleGz(outX - r, outZ),
    sampleGz(outX, outZ + r),
    sampleGz(outX, outZ - r),
  );
  // 5-station growing-cone car-to-camera sightline check (`sand-sim-racing` sightNear + sightGrow):
  // Prevents banking crests, jump lips & rut ridges between car and camera from slicing or obscuring the view!
  const rayHorizDist = Math.hypot(outX - anchorX, outZ - anchorZ);
  for (const t of [0.22, 0.40, 0.58, 0.74, 0.88]) {
    const rx = anchorX + (outX - anchorX) * t;
    const rz = anchorZ + (outZ - anchorZ) * t;
    const rayY = anchorY + (camY - anchorY) * t;
    const rGz = sampleGz(rx, rz);
    const sightClear = sightNear + rayHorizDist * t * sightGrow;
    if (rGz + sightClear > rayY) {
      // Project required lift back to camera end so line-of-sight clears the ridge crest
      const reqCamY = anchorY + ((rGz + sightClear) - anchorY) / Math.max(0.22, t);
      if (reqCamY - minClearance > maxGroundY) {
        maxGroundY = Math.min(maxGroundY + 2.6, reqCamY - minClearance);
      }
    }
  }

  const hardFloorY = Math.max(maxGroundY + minClearance, overBarrierLift, obstructionFloor);
  const neededLift = Math.max(0, hardFloorY - camY);
  const dt = Math.min(0.05, Math.max(0.001, dtSec));
  // Instant lift up (0 frames underground) + brief peak hold (`liftHoldSec`) before smooth release
  // so camera never bobs up-and-down rapidly across choppy ruts or banking crests!
  let nextHoldSec = Math.max(0, prevHoldSec - dt);
  let smoothLift;
  if (neededLift >= prevLiftY - 0.015 && neededLift > 0.01) {
    smoothLift = neededLift;
    nextHoldSec = liftHoldSec;
  } else if (neededLift >= prevLiftY) {
    smoothLift = neededLift;
  } else if (nextHoldSec > 0) {
    smoothLift = prevLiftY;
  } else {
    smoothLift = Math.max(neededLift, prevLiftY * Math.exp(-5.5 * dt));
  }
  const outY = Math.max(hardFloorY, camY + smoothLift);

  return {
    x: outX,
    y: outY,
    z: outZ,
    liftY: Math.max(0, outY - camY),
    holdSec: nextHoldSec,
    clamped: outY > camY + 1e-4 || Math.hypot(outX - camX, outZ - camZ) > 1e-4,
  };
}

export function applyMouseDragDelta(look, mode, dx, dy) {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
  if (mode === 'driver') {
    look.driverMouseYaw = clamp(look.driverMouseYaw - dx * 0.0055, -DRIVER_YAW_MAX, DRIVER_YAW_MAX);
    look.driverMousePitch = clamp(look.driverMousePitch - dy * 0.0045, DRIVER_PITCH_MIN, DRIVER_PITCH_MAX);
  } else if (mode === 'chase') {
    look.chaseYaw = wrapPi(look.chaseYaw - dx * 0.0075);
    look.chasePitch = clamp(look.chasePitch + dy * 0.0055, CHASE_PITCH_MIN, CHASE_PITCH_MAX);
    look.chaseIdleSec = 0;
  }
}

export function applyMouseWheelZoom(look, deltaY) {
  if (!Number.isFinite(deltaY) || deltaY === 0) return;
  // Scroll up (negative deltaY) zooms in closer; scroll down (positive deltaY) zooms out.
  const step = clamp(deltaY, -240, 240) * 0.0065;
  look.chaseDistTarget = clamp(look.chaseDistTarget + step, CHASE_DIST_MIN, CHASE_DIST_MAX);
}

export function stepCameraLook(look, {
  dtSec,
  inDriver,
  speedMps,
  pad,
  glanceYawTarget = 0,
}) {
  const dt = Math.min(0.05, Math.max(0.001, dtSec));
  if (pad?.buttons?.[11]?.pressed) {
    // R3 (right-stick click) snaps camera back to default heading like BeamNG.
    resetCameraLook(look);
    return;
  }
  const [rx, ry] = readRightStick(pad);
  const stickActive = Math.abs(rx) > 0 || Math.abs(ry) > 0;

  if (inDriver) {
    const draggingDriver = look.dragging && look.dragMode === 'driver';
    let targetYaw = glanceYawTarget;
    let targetPitch = 0;

    if (draggingDriver) {
      targetYaw = look.driverMouseYaw;
      targetPitch = look.driverMousePitch;
    } else if (stickActive) {
      // Proportional human head look on right stick: left/right ±105°, up +32°, down -25°.
      targetYaw = clamp(-rx * DRIVER_YAW_MAX, -DRIVER_YAW_MAX, DRIVER_YAW_MAX);
      const upInput = -ry;
      targetPitch = upInput >= 0 ? upInput * DRIVER_PITCH_MAX : upInput * Math.abs(DRIVER_PITCH_MIN);
      look.driverMouseYaw = targetYaw;
      look.driverMousePitch = targetPitch;
    } else {
      // Smooth spring return toward forward / Q-E glance once mouse & stick are released.
      const decay = Math.exp(-8.5 * dt);
      look.driverMouseYaw *= decay;
      look.driverMousePitch *= decay;
      if (Math.abs(look.driverMouseYaw) < 1e-4) look.driverMouseYaw = 0;
      if (Math.abs(look.driverMousePitch) < 1e-4) look.driverMousePitch = 0;
      targetYaw = clamp(glanceYawTarget + look.driverMouseYaw, -DRIVER_YAW_MAX, DRIVER_YAW_MAX);
      targetPitch = clamp(look.driverMousePitch, DRIVER_PITCH_MIN, DRIVER_PITCH_MAX);
    }

    const alpha = draggingDriver ? 1 - Math.exp(-28 * dt) : 1 - Math.exp(-14 * dt);
    look.driverYaw = clamp(look.driverYaw + (targetYaw - look.driverYaw) * alpha, -DRIVER_YAW_MAX, DRIVER_YAW_MAX);
    look.driverPitch = clamp(look.driverPitch + (targetPitch - look.driverPitch) * alpha, DRIVER_PITCH_MIN, DRIVER_PITCH_MAX);
    return;
  }

  // Chase view: free 360° orbit via mouse left-drag or right stick; gently recenters while driving.
  const zoomAlpha = 1 - Math.exp(-16 * dt);
  look.chaseDist = clamp(look.chaseDist + (look.chaseDistTarget - look.chaseDist) * zoomAlpha, CHASE_DIST_MIN, CHASE_DIST_MAX);
  const draggingChase = look.dragging && look.dragMode === 'chase';
  if (stickActive) {
    look.chaseYaw = wrapPi(look.chaseYaw - rx * 2.5 * dt);
    look.chasePitch = clamp(look.chasePitch + ry * 1.45 * dt, CHASE_PITCH_MIN, CHASE_PITCH_MAX);
    look.chaseIdleSec = 0;
  } else if (!draggingChase) {
    look.chaseIdleSec += dt;
    if (look.chaseIdleSec >= CHASE_RECENTER_DELAY_S && Math.abs(speedMps) > 1.2) {
      const a = 1 - Math.exp(-3.5 * dt);
      look.chaseYaw = wrapPi(look.chaseYaw + (0 - look.chaseYaw) * a);
      look.chasePitch += (CHASE_DEFAULT_PITCH - look.chasePitch) * a;
      if (Math.abs(look.chaseYaw) < 1e-4) look.chaseYaw = 0;
      if (Math.abs(look.chasePitch - CHASE_DEFAULT_PITCH) < 1e-4) look.chasePitch = CHASE_DEFAULT_PITCH;
    }
  }
}
