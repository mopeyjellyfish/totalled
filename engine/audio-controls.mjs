import { AcousticScene, arenaReturns, lengthMetres, rivalAcoustics } from './audio-acoustics.mjs';
// Rust wheelFx[10*i+8] includes liquid and snow overrides. Keep the
// material blend continuous across the left and right tyre contact patches.
export const roadNames = ['tarmac', 'grass', 'gravel', 'sand', 'mud', 'soil', 'snow', 'water', 'wet tarmac'];
const clamp = (x) => Math.max(0, Math.min(1, x || 0));
const limit = (x, max) => Math.min(max, Math.max(0, x || 0));

// Resolve the last part of the pull from driver demand. Delivered torque
// can fall all the way to zero during a cut with the pedal still pinned.
export function redlineMix(rpm, redline, throttle) {
  if (!(redline > 0)) return 0;
  const t = clamp((rpm / redline - .85) / .12);
  return t * t * (3 - 2 * t) * clamp((throttle - .45) / .5);
}

function audibleLoad(powertrain, base, rpm, pedal) {
  const torque = clamp(powertrain[base + 3]);
  if (powertrain[base + 7] !== 1 || !powertrain[base + 10]) return torque;
  return Math.max(torque, pedal * redlineMix(rpm, powertrain[base + 1], pedal));
}

export function createAudioControls() {
  const scene = new AcousticScene();
  const jounce = new Float32Array(4);
  const surface = new Float32Array(18);
  // Retain a separate shear mix so a sliding outside tyre cannot make
  // the three gripping tyres on a different surface squeal.
  const skid = new Float32Array(18);
  const rivalDelays = new Float32Array(6);
  const rivals = new Float32Array(36);
  const returns = new Float32Array(16);
  const rivalPaths = Array.from({ length: 6 }, () => new Float32Array(12));
  const blocked = new Float32Array(6);
  const frame = { type: 'frame', surface, skid, rivals, rivalDelays, returns, rivalPaths, blocked };
  let previous = -1;
  let previousGear = 0;
  let loadedTicks = 0, lastPull = -Infinity, storedBoost = 0;
  let shiftEnd = 0, shiftDirection = 0, locked = false;
  function reset() {
    previous = -1;
    surface.fill(0);
    rivals.fill(0);
  }
  // Reuse all arrays. postMessage clones the compact packet immediately.
  function update(state, pose, slip, wetness, options = {}, cut = false) {
    const d = state.driveline,
      m = state.mechanical;
    const elapsed = state.tick - previous;
    const fresh = previous < 0 || elapsed < 0 || elapsed > 60 || !!pose.topoChanged || !!state.interrupted;
    previous = state.tick;
    const rpm = limit(d?.[0], 14000);
    frame.reset = fresh;
    const gear = d?.[1] || 0;
    const throttle = clamp(d?.[5]);
    const dt = fresh ? 0 : elapsed / 240;
    const clutch = gear ? clamp(d?.[2] ?? 1) : 0;
    frame.shift = !fresh && gear && frame.gear && gear * frame.gear > 0
      ? Math.sign(gear - frame.gear) : 0;
    // drive_powertrain_v1 supplies one 12-double block per vehicle. Old
    // captures retain the pedal-based envelope when the block is absent.
    const p = state.powertrain;
    const live = p?.length >= 12;
    frame.idleRpm = live ? p[0] : 0;
    frame.redline = live ? p[1] : 0;
    frame.cutStart = live ? p[2] : 0;
    frame.signedLoad = live ? p[3] : throttle;
    frame.boost = live ? clamp(p[4]) : 0;
    frame.engineTorque = live ? p[5] : 0;
    frame.clutchTorque = live ? p[6] : 0;
    frame.shiftPhase = live ? clamp(p[7]) : 1;
    frame.inputShaftRpm = live ? p[8] : rpm * clutch;
    frame.blip = live ? clamp(p[9] / 200) : 0;
    frame.cut = live ? clamp(p[11]) : 0;
    const demand = live ? audibleLoad(p, 0, rpm, throttle) : throttle;
    if (fresh) {
      previousGear = gear;
      shiftEnd = 0;
      locked = false;
      frame.load = demand;
      frame.rpmSlope = 0;
    } else if (frame.shift) {
      previousGear = frame.gear;
      shiftDirection = frame.shift;
      shiftEnd = state.tick + (frame.shift > 0 ? 22 : 16);
    }
    // Gear changes are authoritative even if no exhaust pop was emitted.
    // A downshift briefly opens the intake, an upshift interrupts torque.
    frame.shifting = live
      ? (frame.shiftPhase < 1 ? (frame.blip || gear < previousGear ? -1 : 1) : 0)
      : (state.tick < shiftEnd ? shiftDirection : 0);
    // Arm one pressure release per loaded pull. The pedal can ramp down
    // over several frames. A torque cut with a held pedal is not a lift.
    frame.release = 0;
    if (fresh || !live || !p[10] || frame.boost < .38 || gear <= 0 || state.tick - lastPull > 42) {
      loadedTicks = storedBoost = 0;
    }
    if (live && p[10] && gear > 0 && throttle > .65 && frame.boost > .55 && frame.signedLoad > .4) {
      lastPull = state.tick;
      loadedTicks += fresh ? 0 : elapsed;
      storedBoost = Math.max(storedBoost, frame.boost);
    } else if (throttle < .25) {
      if (loadedTicks >= 60 && !frame.shifting && !frame.shift) frame.release = storedBoost;
      loadedTicks = storedBoost = 0;
    }
    frame.throttle = throttle;
    frame.clutch = clutch;
    const target = live ? demand : frame.shifting < 0 ? Math.max(0.52, throttle)
      : frame.shifting > 0 || cut ? 0.08 * throttle : throttle;
    const tau = frame.shifting ? 0.019 : target > frame.load ? 0.045 : 0.065;
    frame.load += (target - frame.load) * (1 - Math.exp(-dt / tau));
    if (dt > 0) {
      const slope = Math.max(-1, Math.min(1, (rpm - frame.rpm) / (dt * 5600)));
      frame.rpmSlope += (slope - frame.rpmSlope) * (1 - Math.exp(-dt / 0.065));
    }
    frame.rpm = rpm;
    frame.running = rpm > 250 && (!live || !!p[10]) && state.cockpit?.[0] !== 0 && (m?.[2] ?? 1) > 0.05;
    frame.gear = gear;
    frame.speed = limit(Math.abs(pose.speed), 120);
    frame.inside = Number(!!options.inside);
    frame.health = clamp(m?.[2] ?? 1);
    frame.leak = clamp(m?.[10]);
    const air = options.air;
    const soundSpeed = arenaReturns(returns, pose, air?.airC);
    frame.soundSpeed = soundSpeed;
    const wind = Math.hypot(air?.windX || 0, air?.windZ || 0);
    frame.wind = clamp(wind / 18);
    frame.rain = clamp(options.rain ?? air?.meanRain);
    frame.bumpL = frame.bumpR = 0;
    surface.fill(0);
    skid.fill(0);
    let slipSpeed = 0, lock = 0;
    frame.pavedBrake = 0;
    frame.discC = 0;
    const perWheel = (state.cornerStride >= 17 && state.corners) || state.softTerrain;
    const direction = (d?.[7] ?? pose.speed) < 0 ? -1 : 1;
    frame.brakeL = frame.brakeR = frame.scrubL = frame.scrubR = 0;
    let wear = 0, contact = 0;
    const rolling = clamp(frame.speed / 4);
    const brake = clamp(d?.[6]), handbrake = clamp(d?.[3]);
    for (let i = 0; i < 4; i++) {
      const c = i * state.cornerStride,
        s = i * 10,
        side = i % 2 ? 9 : 0;
      const corners = state.corners;
      const load = clamp((corners?.[c + 16] ?? state.softTerrain?.[s + 4] ?? 2400) / 2400);
      const shearSpeed = Math.abs(corners?.[c + 11] || 0);
      if (corners && state.cornerStride >= 17) {
        const compression = corners[c];
        if (!fresh && elapsed > 0) {
          // Jounce is in metres. Roll-off avoids turning continuous suspension
          // travel or frame-rate differences into a barrage of hard impacts.
          const impact = clamp((((compression - jounce[i]) * 240) / elapsed - 0.48) * 0.74) * load * 0.28;
          if (side) frame.bumpR = Math.max(frame.bumpR, impact);
          else frame.bumpL = Math.max(frame.bumpL, impact);
        }
        jounce[i] = compression;
      }
      if (!load) continue;
      // Compare actual tyre shear to hub speed, independently on either
      // side. Steering alone is silent. A locked tyre no longer turns the
      // brake rotor, but still scrubs the running surface.
      const lateral = Math.abs(state.softTerrain?.[42+i] || 0);
      const ratio = state.softTerrain?.[s + 5] || 0;
      const longitudinal = Math.abs(ratio);
      const pressure = i < 2 ? brake : Math.max(brake * .68, handbrake);
      frame.discC = Math.max(frame.discC, corners?.[c + 4] || 0);
      const heat = clamp(((corners?.[c+4] ?? 20) - 80) / 380);
      const friction = pressure * rolling * load * (1 - clamp(longitudinal)) * (.74 + .26 * heat);
      const scrub = rolling * load * clamp((lateral - .055) * 3.8);
      if (side) {
        frame.brakeR += .5 * friction;
        frame.scrubR = Math.max(frame.scrubR, scrub);
      } else {
        frame.brakeL += .5 * friction;
        frame.scrubL = Math.max(frame.scrubL, scrub);
      }
      // Actual slip speed includes burnouts at near-zero hub speed. The
      // ratio and lateral terms need rolling speed to reject parking jitter.
      const shear = load * Math.max(clamp((shearSpeed - 0.5) / 7.5),
        rolling * clamp((longitudinal - 0.10) * 1.85), rolling * clamp((lateral - 0.04) * 3.8),
        perWheel ? 0 : rolling * clamp(slip));
      slipSpeed = Math.max(slipSpeed, shear);
      const tread = state.cornerStride >= 21 ? corners?.[c+20] : undefined;
      if (tread > 0) {
        wear += load * clamp(1 - tread / .006);
        contact += load;
      }
      let code = Math.round(state.wheelFx?.[s + 8] ?? corners?.[c + 13] ?? state.softTerrain?.[s + 9] ?? 0);
      if (!(code >= 0 && code <= 8)) code = 0;
      const snow = code === 6 ? 1 : code === 7 ? 0 : clamp(options.snow);
      const water = code === 7 ? 1 : clamp((state.waterDepths?.[i] ?? 0) / 0.022);
      const rainFilm = code === 8 ? 1 : clamp(wetness);
      const muddy = code > 0 && code < 6 && (options.mudMask & (1 << i)) !== 0;
      const wet = code === 0 || code === 8 ? rainFilm : 0;
      const mass = load * 0.5;
      const baseCode = muddy ? 4 : code;
      const dry = (1 - water) * (1 - snow);
      if (code === 0 || code === 8) {
        frame.pavedBrake += .5 * friction * dry;
        if (pressure > .45 && frame.speed > 4) lock = Math.max(lock, -ratio * direction * load * dry);
      }
      skid[side + 6] += shear * snow;
      skid[side + 7] += shear * water * (1 - snow);
      skid[side + 8] += shear * dry * wet;
      skid[side + baseCode] += shear * dry * (1 - wet);
      surface[side + 6] += snow * mass;
      surface[side + 7] += water * (1 - snow) * mass;
      const base = mass * dry;
      surface[side + 8] += base * wet;
      surface[side + baseCode] += base * (1 - wet);
    }
    frame.lockup = !fresh && !locked && lock > 0.82;
    locked = lock > (locked ? 0.48 : 0.82);
    frame.treadWear = contact ? wear / contact : 0;
    frame.slip = Math.max(clamp(slip), slipSpeed, frame.scrubL, frame.scrubR);
    let max = 0;
    frame.road = 'airborne';
    for (let i = 0; i < 9; i++) {
      const level = surface[i] + surface[9 + i];
      if (level > max) {
        max = level;
        frame.road = roadNames[i];
      }
    }
    frame.activeRivals = frame.screenedRivals = frame.rivalEchoes = frame.screenedEchoes = 0;
    blocked.fill(0);
    rivalDelays.fill(0);
    rivals.fill(0);
    const r = state.derbyRivals,
      stride = state.derbyRivalStride;
    if (options.racing && r && stride >= 39) {
      scene.update(r, stride, options.fleet);
      const cam = options.camera;
      const listener = cam && Number.isFinite(cam.camX + cam.camY + cam.camZ + cam.fwdX + cam.fwdZ)
        ? { x: cam.camX, z: cam.camZ, heave: cam.camY - 0.85, yaw: Math.atan2(-cam.fwdZ, cam.fwdX) }
        : pose;
      const cos = Math.cos(listener.yaw || 0), sin = Math.sin(listener.yaw || 0);
      const vx = pose.speed * Math.cos(pose.yaw || 0), vy = pose.speed * Math.sin(pose.yaw || 0);
      for (let i = 0; i < 6 && (i + 1) * stride <= r.length; i++) {
        const b = i * stride,
          out = i * 6;
        if (r[b + 11] || r[b + 36] < 200) continue;
        const dx = r[b] - listener.x,
          dy = r[b + 1] + listener.z;
        const distance = lengthMetres(dx, dy, r[b + 2] - (listener.heave || 0));
        // Retain distant voices past the old 44 m boundary. Finish the
        // fade within the half-second travel buffer even in cold weather.
        if (!(distance < 135)) continue;
        rivalDelays[i] = distance / soundSpeed;
        const pan = (dx * sin - dy * cos) / Math.max(2, distance);
        const rangeRate =
          ((r[b + 6] - vx) * dx + (r[b + 7] - vy) * dy) / Math.max(1, distance);
        const doppler = soundSpeed / (soundSpeed + Math.min(65, Math.max(-65, rangeRate)));
        const base = 12 * (i + 1);
        const load = p?.length >= base + 12
          ? audibleLoad(p, base, r[b + 36], clamp(r[b + 38])) : clamp(Math.abs(r[b + 38]));
        const profile = options.fleet?.[i]?.audio;
        rivals[out] = limit(r[b + 36] * doppler, 15000);
        rivals[out + 1] = load;
        rivals[out + 2] =
          (((0.063 + 0.056 * load) * (1 - clamp((distance - 80) / 55))) / (1 + distance * 0.135)) * (options.inside ? 0.57 : 1);
        rivals[out + 3] = pan * 0.68;
        rivals[out + 4] = profile?.cylinders ?? 4;
        rivals[out + 5] = profile?.basePitchHz ?? 46;
        const paths = rivalPaths[i];
        blocked[i] = rivalAcoustics(paths, listener, r, stride, b, soundSpeed, distance, cos, sin, scene);
        if (blocked[i] > 0.1) frame.screenedRivals++;
        for (let j = 1; j < paths.length; j += 4) if (paths[j] > 0.001) frame.rivalEchoes++;
        frame.activeRivals++;
      }
      frame.screenedEchoes = scene.screenedEchoes;
    }
    return frame;
  }
  return { reset, update };
}

// Grow the recorded upper harmonics over the loaded half of the rev range.
// Keep that rise separate from the limiter, which can only come from Rust.
export function highLoadMix(rev, load) {
  const t = clamp((rev - .40) / .58);
  return t * t * (3 - 2 * t) * clamp(load * 1.15);
}

// Keep one recording of the motor audible across the whole rev range.
// All four layers track the same RPM ratio, so changing the mix under
// load never restarts a pitch sweep. Each take has its own reference RPM.
export function engineResponse(frame, idleRpm, redline) {
  const rev = clamp((frame.rpm - idleRpm) / (redline - idleRpm));
  const pitch = Math.max(0.76, Math.min(3.6, (frame.rpm / idleRpm) ** 0.59));
  const idleAngle = clamp(rev / 0.43) * Math.PI / 2;
  const highAngle = clamp((rev - 0.39) / 0.51) * Math.PI / 2;
  const overrun = frame.redline ? clamp(-frame.signedLoad * 1.5) : clamp((0.38 - frame.load) / 0.32);
  const coast = frame.shifting ? 0 : frame.clutch * overrun
    * clamp((frame.rpm - idleRpm - 180) / 1050);
  const pull = frame.load * (0.72 + 0.28 * frame.clutch);
  const attack = 1 + 0.18 * Math.max(0, frame.rpmSlope) * pull;
  const cut = frame.shifting > 0 ? (frame.redline ? .42 + frame.clutch * .58 : .46) : 1;
  const power = attack * cut * Math.sqrt(1 - 0.88 * coast * coast);
  return {
    rev, pitch,
    redlineMix: frame.running && !frame.shifting ? redlineMix(frame.rpm, redline, frame.throttle) : 0,
    bite: frame.shifting || !frame.running ? 0 : highLoadMix(rev, frame.load),
    limiter: frame.running && !frame.shifting ? frame.cut * clamp((frame.throttle - .35) / .5) : 0,
    idle: (0.26 + 0.74 * Math.cos(idleAngle)) * (0.74 + 0.26 * pull) * cut,
    mid: Math.sin(idleAngle) * Math.cos(highAngle) * power * (0.5 + 0.7 * pull),
    high: Math.sin(highAngle) * power * (0.45 + 0.77 * pull),
    coast: coast * (0.72 + 0.3 * rev + 0.17 * Math.max(0, -frame.rpmSlope)),
  };
}
