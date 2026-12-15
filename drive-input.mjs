// Positive steering turns left. Both devices drive the same four actuators:
// [throttle, service_brake, steer, rear_handbrake_cable].
export function driveInput(keys, pad) {
  const down = (...names) => names.some(k => keys.has(k));
  const btn = (i, deadzone = 0.06) => {
    const v = Math.max(0, Math.min(1, Number(pad?.buttons?.[i]?.value) || 0));
    if (v <= deadzone) return 0;
    return Math.min(1, (v - deadzone) / (1 - deadzone));
  };
  const raw = Math.max(-1, Math.min(1, Number(pad?.axes?.[0]) || 0));
  const linMag = Math.max(0, (Math.abs(raw) - 0.12) / 0.88);
  // P1A: Progressive rally analog steering curve (fine precision near center, full lock at extremes)
  const analog = -Math.sign(raw) * Math.pow(linMag, 1.32);
  const left = down('KeyA', 'ArrowLeft'), right = down('KeyD', 'ArrowRight');
  const fwd = Math.max(+down('KeyW', 'ArrowUp'), btn(7, 0.06));
  const rev = Math.max(+down('KeyS', 'ArrowDown'), btn(6, 0.06));
  // Only override analog gamepad steer when a single keyboard direction is actively held (A+D together defers to analog)
  const steer = (left !== right) ? (left ? 1 : -1) : (analog || 0);
  const handbrake = Math.max(+down('Space'), btn(1, 0.10));
  return [fwd, rev, steer, handbrake];
}

// Combined W (forward / reverse-brake) and S (brake / reverse) pedal resolver.
// Translates driver intent [fwd, rev, steer, handbrake] into physical vehicle actuators
// [throttle, service_brake, steer, handbrake] plus an optional automatic D <-> R shift
// once the vehicle is fully stopped (matching Rust's select_reverse stop + zero-throttle gate).
export function createAutoReverseTracker() {
  return { wasMoving: false, stoppedAtMs: null, lastShiftAtMs: -Infinity };
}

export function resolveAutoReverse(raw, state, tracker, nowMs) {
  const [fwd, rev, steer, handbrake] = raw;
  const isRev = !!state?.reverse;
  const speed = state?.current?.[3] ?? 0;
  const simThrottle = state?.driveline?.[5] ?? 0;
  const absSpeed = Math.abs(speed);
  // Compute total XY ground speed from 240 Hz snapshots when available so 90° broadside slides
  // (where longitudinal speed ~ 0 but lateral speed >> 0.25) never thrash auto-reverse requests!
  const prevXy = state?.previous;
  const currXy = state?.current;
  const xySpeed = (prevXy && currXy && prevXy.length >= 2 && currXy.length >= 2 && state?.tick > 0)
    ? Math.hypot(currXy[0] - prevXy[0], currXy[1] - prevXy[1]) * 240
    : absSpeed;
  const totalSpeed = Math.max(absSpeed, xySpeed);
  const STOP_SPEED_MPS = 0.22;
  const BRAKE_STOP_DWELL_MS = 140;
  const SHIFT_RETRY_MS = 60;

  if (fwd > 0 && rev > 0) {
    // Holding throttle + brake simultaneously (W + S or RT + LT): send BOTH actuators so Rust's
    // burnout brake-stand physics lights up the driven wheels (shift to forward 1st if in Reverse).
    tracker.stoppedAtMs = null;
    const wantFwd = isRev && (nowMs - tracker.lastShiftAtMs >= SHIFT_RETRY_MS);
    if (wantFwd) tracker.lastShiftAtMs = nowMs;
    return {
      actuators: [fwd, rev, steer, handbrake],
      wantReverse: wantFwd ? false : null,
      forceForward: wantFwd,
    };
  }
  if (fwd === 0 && rev === 0) {
    tracker.wasMoving = absSpeed > STOP_SPEED_MPS;
    tracker.stoppedAtMs = null;
    return { actuators: [0, 0, steer, handbrake], wantReverse: null };
  }

  if (!isRev) {
    if (fwd > 0) {
      tracker.wasMoving = absSpeed > STOP_SPEED_MPS || fwd > 0;
      tracker.stoppedAtMs = null;
      return { actuators: [fwd, 0, steer, handbrake], wantReverse: null };
    }
    // Holding S in Forward: brake while moving forward or sliding broadside, then auto-shift to Reverse once stopped.
    if (speed > STOP_SPEED_MPS || totalSpeed > STOP_SPEED_MPS) {
      tracker.wasMoving = true;
      tracker.stoppedAtMs = null;
      return { actuators: [0, rev, steer, handbrake], wantReverse: null };
    }
    if (totalSpeed <= STOP_SPEED_MPS) {
      if (tracker.wasMoving) {
        if (tracker.stoppedAtMs === null) tracker.stoppedAtMs = nowMs;
        if (nowMs - tracker.stoppedAtMs < BRAKE_STOP_DWELL_MS) {
          return { actuators: [0, rev, steer, handbrake], wantReverse: null };
        }
      }
      const canShift = simThrottle <= 0.018 && (nowMs - tracker.lastShiftAtMs >= SHIFT_RETRY_MS);
      if (canShift) {
        tracker.lastShiftAtMs = nowMs;
        tracker.wasMoving = false;
        tracker.stoppedAtMs = null;
        return { actuators: [0, rev, steer, handbrake], wantReverse: true };
      }
    }
    return { actuators: [0, rev, steer, handbrake], wantReverse: null };
  }

  // Currently in Reverse: S accelerates backward; W applies service brakes while rolling
  // backward (preventing FWD wheelspin on the trailing front axle from whipping the car 180°
  // without steering input), then shifts seamlessly into 1st gear as soon as longitudinal
  // reverse speed reaches zero (either stopped straight, or rotating past 90° in a steered J-turn).
  if (rev > 0) {
    tracker.wasMoving = absSpeed > STOP_SPEED_MPS || rev > 0;
    tracker.stoppedAtMs = null;
    return { actuators: [rev, 0, steer, handbrake], wantReverse: null, forceForward: false };
  }
  if (speed < -STOP_SPEED_MPS) {
    tracker.wasMoving = true;
    tracker.stoppedAtMs = null;
    return { actuators: [0, fwd, steer, handbrake], wantReverse: null, forceForward: false };
  }
  tracker.wasMoving = false;
  tracker.stoppedAtMs = null;
  const wantShiftNow = nowMs - tracker.lastShiftAtMs >= SHIFT_RETRY_MS;
  if (wantShiftNow) tracker.lastShiftAtMs = nowMs;
  // Never lunge backward with throttle while waiting for the 60 ms shift retry window while still in Reverse!
  return {
    actuators: wantShiftNow ? [fwd, 0, steer, handbrake] : [0, fwd, steer, handbrake],
    wantReverse: wantShiftNow ? false : null,
    forceForward: wantShiftNow,
  };
}
