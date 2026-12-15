// Cinematic Trailer Camera Director & Clean Gameplay Clip Recorder.
//
// Full Hollywood trailer toolkit:
// - 13 curated car-relative & trackside camera angles + 5 multi-shot sequences
// - C1 Catmull-Rom + quintic smootherstep spline interpolation (pos, target, FOV & Dutch roll!)
// - Free-fly camera (WASD + Q/E + drag look + wheel FOV), 360-deg Hero Orbit Turntable,
//   Vertigo Dolly Zoom, Camera Roll (Dutch angle), and organic Handheld Trauma Shake
// - Instant lossless PNG snapshots (`/shot`), keyframe JSON export (`/cam export`),
//   and clean 60 fps WebM trailer clip recording (`/record`) via `canvas.captureStream`.

export function smoothEase(t, mode = 'inout') {
  const u = Math.max(0, Math.min(1, t));
  if (mode === 'linear') return u;
  if (mode === 'in') return u * u * u;
  if (mode === 'out') {
    const inv = 1 - u;
    return 1 - inv * inv * inv;
  }
  // C2 quintic smootherstep for silky cinema camera starts & stops
  return u * u * u * (u * (u * 6 - 15) + 10);
}

// Evaluate a C1-continuous Catmull-Rom spline across an array of keyframes:
// Each keyframe: { pos: [x,y,z], target: [x,y,z], fov: number, roll?: number }
export function evaluateCameraSpline(keyframes, tNorm, easeMode = 'inout') {
  if (!keyframes || keyframes.length === 0) return null;
  if (keyframes.length === 1) {
    const k = keyframes[0];
    return { pos: [...k.pos], target: [...k.target], fov: k.fov ?? 45, roll: k.roll ?? 0 };
  }
  const u = smoothEase(tNorm, easeMode);
  const segCount = keyframes.length - 1;
  const scaled = u * segCount;
  const i1 = Math.min(segCount - 1, Math.floor(scaled));
  const localT = scaled - i1;

  const k0 = keyframes[Math.max(0, i1 - 1)];
  const k1 = keyframes[i1];
  const k2 = keyframes[Math.min(segCount, i1 + 1)];
  const k3 = keyframes[Math.min(segCount, i1 + 2)];

  const cr = (p0, p1, p2, p3, t) => {
    const t2 = t * t;
    const t3 = t2 * t;
    return 0.5 * (
      (2 * p1)
      + (-p0 + p2) * t
      + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2
      + (-p0 + 3 * p1 - 3 * p2 + p3) * t3
    );
  };

  return {
    pos: [
      cr(k0.pos[0], k1.pos[0], k2.pos[0], k3.pos[0], localT),
      cr(k0.pos[1], k1.pos[1], k2.pos[1], k3.pos[1], localT),
      cr(k0.pos[2], k1.pos[2], k2.pos[2], k3.pos[2], localT),
    ],
    target: [
      cr(k0.target[0], k1.target[0], k2.target[0], k3.target[0], localT),
      cr(k0.target[1], k1.target[1], k2.target[1], k3.target[1], localT),
      cr(k0.target[2], k1.target[2], k2.target[2], k3.target[2], localT),
    ],
    fov: Math.max(16, Math.min(100, cr(k0.fov ?? 45, k1.fov ?? 45, k2.fov ?? 45, k3.fov ?? 45, localT))),
    roll: Math.max(-45, Math.min(45, cr(k0.roll ?? 0, k1.roll ?? 0, k2.roll ?? 0, k3.roll ?? 0, localT))),
  };
}

// Curated cinema angle presets (car-relative OR world-anchored landmarks on North Wilkesboro Speedway!)
// Car-relative offset uses local basis: `fwd` (+forward), `up` (+Y), `right` (+right).
export const CAMERA_PRESETS = {
  low_chase:    { mode: 'car',   offset: [-5.4, 1.12, 0.35],  lookOffset: [1.8, 0.72, 0.0],  fov: 46, roll: 0,   desc: 'Low dramatic chase angle behind bumper' },
  bumper_cam:   { mode: 'car',   offset: [2.35, 0.38, 0.0],   lookOffset: [22.0, 0.48, 0.0], fov: 64, roll: 0,   desc: 'Ultra-low road-skimming bumper speed rush' },
  wheel_hero:   { mode: 'car',   offset: [2.65, 0.52, 2.25],  lookOffset: [0.45, 0.42, 0.0], fov: 36, roll: -4,  desc: 'Close front-quarter wheel & suspension hero angle' },
  crash_low:    { mode: 'car',   offset: [4.4, 0.44, -2.6],   lookOffset: [0.3, 0.78, 0.0],  fov: 32, roll: 7,   desc: 'Dramatic Dutch-tilt low front corner impact angle' },
  hood_rush:    { mode: 'car',   offset: [0.35, 1.24, -0.45], lookOffset: [12.0, 0.85, 0.0], fov: 56, roll: 0,   desc: 'Low hood rush-of-speed perspective' },
  side_drift:   { mode: 'car',   offset: [-1.2, 1.32, 6.2],   lookOffset: [0.6, 0.70, 0.0],  fov: 38, roll: 0,   desc: 'Wide lateral profile for drifting & gravel sprays' },
  front_hero:   { mode: 'car',   offset: [5.2, 1.08, -2.5],   lookOffset: [0.2, 0.72, 0.0],  fov: 36, roll: 0,   desc: 'Front three-quarter hero tracking angle' },
  top_down:     { mode: 'car',   offset: [-0.8, 16.5, 0.4],   lookOffset: [1.5, 0.4, 0.0],   fov: 42, roll: 0,   desc: 'Overhead drone tracking shot straight down on car' },
  heli_car:     { mode: 'car',   offset: [-18.0, 14.5, 16.0], lookOffset: [2.5, 0.8, 0.0],   fov: 40, roll: 0,   desc: 'High helicopter tracking angle following the car' },
  gantry_flyby: { mode: 'world', pos: [14.0, 4.6, 94.0],      target: [-8.0, 2.8, 84.0],     fov: 42, roll: 0, trackCar: true,  desc: 'Start/Finish gantry trackside flyby' },
  turn1_apex:   { mode: 'world', pos: [176.0, 3.2, 12.0],     target: [192.0, 2.2, 0.0],     fov: 38, roll: -5, trackCar: true, desc: 'Low banked Turn 1-2 apex camera' },
  pond_reveal:  { mode: 'world', pos: [-16.0, 4.8, 22.0],     target: [18.0, 2.1, 4.0],      fov: 44, roll: 0, trackCar: false, desc: 'Sweeping Center Oval Meadow Pond & reeds vista' },
  heli_oval:    { mode: 'world', pos: [-125.0, 68.0, 145.0],  target: [8.0, 2.0, 0.0],       fov: 45, roll: 0, trackCar: false, desc: 'High aerial overview of full North Wilkesboro oval' },
};

export const CINEMATIC_SEQUENCES = {
  intro:      { presets: ['heli_oval', 'pond_reveal', 'gantry_flyby', 'low_chase'],   duration: 10 },
  hero:       { presets: ['front_hero', 'wheel_hero', 'side_drift', 'low_chase'],     duration: 8 },
  trackside:  { presets: ['gantry_flyby', 'turn1_apex', 'heli_car'],                  duration: 9 },
  crash_reel: { presets: ['bumper_cam', 'crash_low', 'wheel_hero', 'heli_car'],       duration: 8 },
  orbital:    { presets: ['front_hero', 'side_drift', 'low_chase', 'top_down'],       duration: 9 },
};

export function createTrailerDirector(T, camera, canvas, {
  onHudVisible,
  onStatus,
  onRecordingChange,
} = {}) {
  let active = false;
  let targetMode = 'car'; // 'car' | 'free' | 'pond' | 'gantry'
  let freePos = new T.Vector3(-28, 4.5, 92);
  let freeYaw = 0.0;
  let freePitch = -0.14;
  let freeFov = 45;
  let freeRollDeg = 0;
  let shakeIntensity = 0; // 0..1 handheld / impact cinema rumble
  let shakeClock = 0;
  let flySpeed = 16.0;
  let savedHudBeforeDirector = true;

  // Saved custom keyframes for `/cam mark` + `/cam play`
  const marks = [];
  // Active spline / orbit / dolly animation state
  let anim = null;

  // Fly keys & pointer look
  const flyKeys = new Set();
  let pointerDragging = false;
  let lastPx = 0, lastPy = 0;

  // MediaRecorder state
  let recorder = null;
  let recChunks = [];
  let recording = false;
  let recStopTimer = null;

  const tmpFwd = new T.Vector3();
  const tmpRight = new T.Vector3();
  const tmpPos = new T.Vector3();
  const tmpLook = new T.Vector3();
  const tmpViewDir = new T.Vector3();
  const tmpCamUp = new T.Vector3();
  const tmpCamRight = new T.Vector3();

  function resolveCarBasis(carPos, carYaw) {
    tmpFwd.set(Math.cos(carYaw), 0, -Math.sin(carYaw)).normalize();
    tmpRight.set(-tmpFwd.z, 0, tmpFwd.x).normalize();
  }

  function resolveKeyframe(kf, carPos, carYaw) {
    if (kf.mode === 'car' && carPos) {
      resolveCarBasis(carPos, carYaw);
      const [of, oy, or] = kf.offset;
      const [lf, ly, lr] = kf.lookOffset;
      const px = carPos.x + tmpFwd.x * of + tmpRight.x * or;
      const py = carPos.y + oy;
      const pz = carPos.z + tmpFwd.z * of + tmpRight.z * or;
      const tx = carPos.x + tmpFwd.x * lf + tmpRight.x * lr;
      const ty = carPos.y + ly;
      const tz = carPos.z + tmpFwd.z * lf + tmpRight.z * lr;
      return { pos: [px, py, pz], target: [tx, ty, tz], fov: kf.fov ?? 45, roll: kf.roll ?? 0 };
    }
    const tgt = kf.trackCar && carPos
      ? [carPos.x, carPos.y + 0.85, carPos.z]
      : (kf.target || [0, 2, 0]);
    return { pos: [...kf.pos], target: [...tgt], fov: kf.fov ?? 45, roll: kf.roll ?? 0 };
  }

  function applyPoseWithLens(posVec, lookVec, fovDeg, rollDeg, dt) {
    shakeClock += dt;
    let sx = 0, sy = 0, sRoll = 0;
    if (shakeIntensity > 0.001) {
      const a = shakeIntensity;
      // Multi-octave organic handheld cinema lens weave + rumble
      sx = (Math.sin(shakeClock * 13.7) * 0.55 + Math.sin(shakeClock * 29.3) * 0.3 + Math.cos(shakeClock * 5.1) * 0.15) * 0.14 * a;
      sy = (Math.cos(shakeClock * 17.1) * 0.55 + Math.sin(shakeClock * 33.9) * 0.3 + Math.sin(shakeClock * 6.4) * 0.15) * 0.11 * a;
      sRoll = (Math.sin(shakeClock * 11.3) * 0.65 + Math.cos(shakeClock * 23.7) * 0.35) * 2.4 * a;
    }

    camera.fov = Math.max(16, Math.min(100, fovDeg));
    camera.updateProjectionMatrix();

    tmpViewDir.copy(lookVec).sub(posVec);
    if (tmpViewDir.lengthSq() < 1e-6) tmpViewDir.set(0, 0, -1);
    else tmpViewDir.normalize();

    tmpCamUp.set(0, 1, 0);
    if (Math.abs(tmpViewDir.y) > 0.992) tmpCamUp.set(0, 0, -1);

    // Apply Dutch angle roll around camera view axis
    const totalRollRad = T.MathUtils.degToRad((rollDeg || 0) + sRoll);
    if (Math.abs(totalRollRad) > 1e-5) {
      tmpCamUp.applyAxisAngle(tmpViewDir, totalRollRad).normalize();
    }
    tmpCamRight.crossVectors(tmpViewDir, tmpCamUp).normalize();

    camera.position.copy(posVec)
      .addScaledVector(tmpCamRight, sx)
      .addScaledVector(tmpCamUp, sy);
    camera.up.copy(tmpCamUp);
    camera.lookAt(lookVec);
  }

  function syncFreeFromCurrentCamera() {
    freePos.copy(camera.position);
    const dir = new T.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
    freePitch = Math.asin(Math.max(-0.98, Math.min(0.98, dir.y)));
    freeYaw = Math.atan2(dir.x, -dir.z);
    freeFov = camera.fov || 45;
  }

  function setActive(enable, { hideHud = true } = {}) {
    const want = !!enable;
    if (want === active) return active;
    active = want;
    anim = null;
    flyKeys.clear();
    pointerDragging = false;
    if (active) {
      syncFreeFromCurrentCamera();
      if (hideHud) {
        savedHudBeforeDirector = true;
        onHudVisible?.(false);
      }
      onStatus?.('Director camera active (WASD fly · Q/E up/down · Drag look · Wheel FOV · /cam reset to exit)');
    } else {
      freeRollDeg = 0;
      shakeIntensity = 0;
      if (savedHudBeforeDirector) onHudVisible?.(true);
      onStatus?.('Returned to standard driving camera.');
    }
    return active;
  }

  function applyPreset(name, carPos, carYaw) {
    const p = CAMERA_PRESETS[name];
    if (!p) return false;
    if (!active) setActive(true, { hideHud: true });
    anim = null;
    const resolved = resolveKeyframe(p, carPos, carYaw);
    freePos.set(...resolved.pos);
    freeFov = resolved.fov;
    freeRollDeg = resolved.roll ?? 0;
    targetMode = p.mode === 'car' || p.trackCar ? 'car' : 'free';
    const look = new T.Vector3(...resolved.target).sub(freePos).normalize();
    freePitch = Math.asin(Math.max(-0.98, Math.min(0.98, look.y)));
    freeYaw = Math.atan2(look.x, -look.z);
    if (p.mode === 'car') {
      anim = { kind: 'spline', keyframes: [p], duration: 1, elapsed: 0, ease: 'linear', loop: true, staticLock: true };
    }
    return true;
  }

  function startOrbit({ speedDeg = 28, radius = 6.2, height = 1.65, fov = 38 } = {}) {
    if (!active) setActive(true, { hideHud: true });
    anim = {
      kind: 'orbit',
      angle: 0.4,
      speedRad: T.MathUtils.degToRad(Number(speedDeg) || 28),
      radius: Math.max(2.2, Math.min(45, Number(radius) || 6.2)),
      height: Math.max(0.35, Math.min(35, Number(height) || 1.65)),
      fov: Math.max(18, Math.min(90, Number(fov) || 38)),
    };
    return true;
  }

  function startDollyZoom({ startFov = 62, endFov = 24, duration = 4.5, baseDist = 5.6 } = {}) {
    if (!active) setActive(true, { hideHud: true });
    const f0 = Math.max(18, Math.min(95, Number(startFov) || 62));
    const f1 = Math.max(18, Math.min(95, Number(endFov) || 24));
    const halfWidth = baseDist * Math.tan(T.MathUtils.degToRad(f0 * 0.5));
    anim = {
      kind: 'dolly',
      startFov: f0,
      endFov: f1,
      halfWidth,
      duration: Math.max(0.5, Number(duration) || 4.5),
      elapsed: 0,
    };
    return true;
  }

  function markCurrent(name = null, { relativeToCar = false, carPos = null, carYaw = 0 } = {}) {
    if (!active) syncFreeFromCurrentCamera();
    const label = name || `mark_${marks.length + 1}`;
    const lookDir = new T.Vector3(
      Math.sin(freeYaw) * Math.cos(freePitch),
      Math.sin(freePitch),
      -Math.cos(freeYaw) * Math.cos(freePitch),
    );
    const tgt = targetMode === 'car' && carPos
      ? [carPos.x, carPos.y + 0.85, carPos.z]
      : [freePos.x + lookDir.x * 18, freePos.y + lookDir.y * 18, freePos.z + lookDir.z * 18];

    let kf;
    if (relativeToCar && carPos) {
      resolveCarBasis(carPos, carYaw);
      const dx = freePos.x - carPos.x;
      const dy = freePos.y - carPos.y;
      const dz = freePos.z - carPos.z;
      const of = dx * tmpFwd.x + dz * tmpFwd.z;
      const or = dx * tmpRight.x + dz * tmpRight.z;
      kf = { name: label, mode: 'car', offset: [of, dy, or], lookOffset: [0.4, 0.8, 0], fov: freeFov, roll: freeRollDeg };
    } else {
      kf = { name: label, mode: 'world', pos: [freePos.x, freePos.y, freePos.z], target: tgt, trackCar: targetMode === 'car', fov: freeFov, roll: freeRollDeg };
    }
    const existing = marks.findIndex(m => m.name === label);
    if (existing >= 0) marks[existing] = kf;
    else marks.push(kf);
    return kf;
  }

  function playKeyframes(kfList, { duration = 6.0, ease = 'inout', loop = false, onDone = null } = {}) {
    if (!kfList || kfList.length < 2) return false;
    if (!active) setActive(true, { hideHud: true });
    anim = {
      kind: 'spline',
      keyframes: kfList,
      duration: Math.max(0.4, Number(duration) || 6.0),
      elapsed: 0,
      ease,
      loop: !!loop,
      staticLock: false,
      onDone,
    };
    return true;
  }

  function moveBetween(fromName, toName, duration = 6.0, ease = 'inout', carPos = null, carYaw = 0) {
    const resolveOne = n => {
      if (n === 'here' || n === 'current') {
        if (!active) syncFreeFromCurrentCamera();
        const lookDir = new T.Vector3(
          Math.sin(freeYaw) * Math.cos(freePitch),
          Math.sin(freePitch),
          -Math.cos(freeYaw) * Math.cos(freePitch),
        );
        return {
          mode: 'world',
          pos: [freePos.x, freePos.y, freePos.z],
          target: targetMode === 'car' && carPos
            ? [carPos.x, carPos.y + 0.85, carPos.z]
            : [freePos.x + lookDir.x * 16, freePos.y + lookDir.y * 16, freePos.z + lookDir.z * 16],
          trackCar: targetMode === 'car',
          fov: freeFov,
          roll: freeRollDeg,
        };
      }
      if (CAMERA_PRESETS[n]) return CAMERA_PRESETS[n];
      return marks.find(m => m.name === n) || null;
    };
    const a = resolveOne(fromName);
    const b = resolveOne(toName);
    if (!a || !b) return false;
    return playKeyframes([a, b], { duration, ease });
  }

  function playSequence(seqName, durationOverride = null) {
    const seq = CINEMATIC_SEQUENCES[seqName];
    if (!seq) return false;
    const kfs = seq.presets.map(p => CAMERA_PRESETS[p]).filter(Boolean);
    return playKeyframes(kfs, { duration: durationOverride ?? seq.duration, ease: 'inout' });
  }

  function setPose({ pos = null, target = null, fov = null, roll = null } = {}) {
    if (!active) setActive(true, { hideHud: true });
    anim = null;
    if (Array.isArray(pos) && pos.length === 3) {
      freePos.set(Number(pos[0]) || 0, Math.max(0.25, Number(pos[1]) || 1.5), Number(pos[2]) || 0);
    }
    if (fov !== null && Number.isFinite(Number(fov))) {
      freeFov = Math.max(16, Math.min(100, Number(fov)));
    }
    if (roll !== null && Number.isFinite(Number(roll))) {
      freeRollDeg = Math.max(-45, Math.min(45, Number(roll)));
    }
    if (Array.isArray(target) && target.length === 3) {
      targetMode = 'free';
      const look = new T.Vector3(Number(target[0]) || 0, Number(target[1]) || 0, Number(target[2]) || 0).sub(freePos);
      if (look.lengthSq() > 1e-6) {
        look.normalize();
        freePitch = Math.asin(Math.max(-0.98, Math.min(0.98, look.y)));
        freeYaw = Math.atan2(look.x, -look.z);
      }
    } else if (target === 'car' || target === 'pond' || target === 'gantry' || target === 'free') {
      targetMode = target;
    }
    return true;
  }

  function captureFrameDataUrl() {
    if (!canvas) return null;
    try { return canvas.toDataURL('image/png'); } catch { return null; }
  }

  function recordClipAsync({ durationMs = 3000, sequence = null, hideHud = true, download = false } = {}) {
    return new Promise(resolve => {
      if (recording) {
        resolve({ ok: false, error: 'Recording already active' });
        return;
      }
      if (typeof MediaRecorder === 'undefined' || typeof canvas?.captureStream !== 'function') {
        resolve({ ok: false, error: 'MediaRecorder unavailable' });
        return;
      }
      if (hideHud) onHudVisible?.(false);
      const stream = canvas.captureStream(60);
      const mimeType = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
        .find(m => MediaRecorder.isTypeSupported(m)) || '';
      const chunks = [];
      const mr = mimeType
        ? new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 18_000_000 })
        : new MediaRecorder(stream);
      recorder = mr;
      recording = true;
      onRecordingChange?.(true);

      mr.ondataavailable = ev => { if (ev.data && ev.data.size > 0) chunks.push(ev.data); };
      mr.onstop = async () => {
        recording = false;
        onRecordingChange?.(false);
        const blob = new Blob(chunks, { type: mimeType || 'video/webm' });
        if (download) {
          const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `totalled-clip-${ts}.webm`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 15000);
        }
        const buf = new Uint8Array(await blob.arrayBuffer());
        let bin = '';
        const chunkSz = 0x8000;
        for (let i = 0; i < buf.length; i += chunkSz) {
          bin += String.fromCharCode(...buf.subarray(i, i + chunkSz));
        }
        resolve({
          ok: true,
          size: buf.length,
          mimeType: mimeType || 'video/webm',
          base64: btoa(bin),
        });
      };

      let ms = Math.max(250, Number(durationMs) || 3000);
      if (sequence && CINEMATIC_SEQUENCES[sequence]) {
        const sec = durationMs ? durationMs / 1000 : CINEMATIC_SEQUENCES[sequence].duration;
        playSequence(sequence, sec);
        ms = Math.round(sec * 1000) + 120;
      }
      mr.start(200);
      recStopTimer = setTimeout(() => {
        try { mr.stop(); } catch {}
      }, ms);
    });
  }

  function takeScreenshot(name = '') {
    if (!canvas) return { ok: false, msg: 'Canvas unavailable for screenshot.' };
    try {
      const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const safe = String(name || '').replace(/[^a-z0-9_-]/gi, '').slice(0, 32);
      const filename = safe ? `totalled-${safe}-${ts}.png` : `totalled-shot-${ts}.png`;
      const dataUrl = canvas.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = filename;
      a.click();
      return { ok: true, msg: `Saved clean PNG frame: ${filename}` };
    } catch (err) {
      return { ok: false, msg: `Screenshot failed: ${err?.message || err}` };
    }
  }

  function startRecording({ durationSec = 0, sequence = null, hideHud = true } = {}) {
    if (recording) return { ok: false, msg: 'Recording is already in progress. Run `/record stop`.' };
    if (typeof MediaRecorder === 'undefined' || typeof canvas?.captureStream !== 'function') {
      return { ok: false, msg: 'MediaRecorder / canvas.captureStream is not supported in this browser.' };
    }
    if (hideHud) onHudVisible?.(false);
    const stream = canvas.captureStream(60);
    const mimeCandidates = [
      'video/webm;codecs=vp9',
      'video/webm;codecs=vp8',
      'video/webm',
    ];
    const mimeType = mimeCandidates.find(m => MediaRecorder.isTypeSupported(m)) || '';
    recChunks = [];
    recorder = mimeType
      ? new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 18_000_000 })
      : new MediaRecorder(stream);
    recorder.ondataavailable = ev => {
      if (ev.data && ev.data.size > 0) recChunks.push(ev.data);
    };
    recorder.onstop = () => {
      recording = false;
      onRecordingChange?.(false);
      const blob = new Blob(recChunks, { type: mimeType || 'video/webm' });
      const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `totalled-clip-${ts}.webm`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 15000);
      onStatus?.(`Saved clean 60 fps trailer clip (${(blob.size / (1024 * 1024)).toFixed(2)} MB)`);
    };
    recorder.start(250);
    recording = true;
    onRecordingChange?.(true);

    if (sequence && CINEMATIC_SEQUENCES[sequence]) {
      const dur = durationSec > 0 ? durationSec : CINEMATIC_SEQUENCES[sequence].duration;
      playSequence(sequence, dur);
      recStopTimer = setTimeout(() => stopRecording(), Math.round(dur * 1000) + 150);
      return { ok: true, msg: `Recording clean 60 fps trailer sequence "${sequence}" (${dur}s)…` };
    }
    if (durationSec > 0) {
      recStopTimer = setTimeout(() => stopRecording(), Math.round(durationSec * 1000));
      return { ok: true, msg: `Recording clean 60 fps gameplay clip for ${durationSec}s…` };
    }
    return { ok: true, msg: 'Recording clean 60 fps gameplay clip… run `/record stop` when done.' };
  }

  function stopRecording() {
    if (recStopTimer) {
      clearTimeout(recStopTimer);
      recStopTimer = null;
    }
    if (!recording || !recorder) return false;
    try { recorder.stop(); } catch {}
    recording = false;
    onRecordingChange?.(false);
    return true;
  }

  function handleKeyDown(e) {
    if (!active) return false;
    if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'ShiftLeft', 'ShiftRight', 'ControlLeft'].includes(e.code)) {
      flyKeys.add(e.code);
      if (anim?.staticLock || anim?.kind === 'orbit') anim = null;
      return true;
    }
    return false;
  }

  function handleKeyUp(e) {
    flyKeys.delete(e.code);
  }

  function handlePointerDown(e) {
    if (!active || e.button !== 0) return false;
    pointerDragging = true;
    lastPx = e.clientX;
    lastPy = e.clientY;
    canvas?.setPointerCapture?.(e.pointerId);
    return true;
  }

  function handlePointerMove(e) {
    if (!active || !pointerDragging) return false;
    const dx = e.clientX - lastPx;
    const dy = e.clientY - lastPy;
    lastPx = e.clientX;
    lastPy = e.clientY;
    freeYaw += dx * 0.0045;
    freePitch = Math.max(-1.42, Math.min(1.42, freePitch - dy * 0.0042));
    if (anim?.staticLock || anim?.kind === 'orbit') anim = null;
    return true;
  }

  function handlePointerUp() {
    pointerDragging = false;
  }

  function handleWheel(e) {
    if (!active) return false;
    e.preventDefault();
    freeFov = Math.max(16, Math.min(95, freeFov + e.deltaY * 0.025));
    return true;
  }

  // Updates Three.js camera when Director mode is active; always runs at REAL 60 fps even during /slomo or /freeze!
  function update(dtSec, carPos, carYaw) {
    if (!active) return false;
    const dt = Math.min(0.05, Math.max(0.001, dtSec || 0.016));

    if (anim) {
      if (anim.kind === 'orbit' && carPos) {
        anim.angle += anim.speedRad * dt;
        const ang = (carYaw || 0) + anim.angle;
        freePos.set(
          carPos.x + Math.cos(ang) * anim.radius,
          Math.max(0.3, carPos.y + anim.height),
          carPos.z - Math.sin(ang) * anim.radius,
        );
        freeFov = anim.fov;
        tmpLook.set(carPos.x, carPos.y + 0.72, carPos.z);
        applyPoseWithLens(freePos, tmpLook, freeFov, freeRollDeg, dt);
        return true;
      }

      if (anim.kind === 'dolly' && carPos) {
        anim.elapsed += dt;
        const tNorm = Math.min(1, anim.elapsed / anim.duration);
        const u = smoothEase(tNorm, 'inout');
        const fov = anim.startFov + (anim.endFov - anim.startFov) * u;
        const dist = anim.halfWidth / Math.max(0.08, Math.tan(T.MathUtils.degToRad(fov * 0.5)));
        resolveCarBasis(carPos, carYaw);
        freePos.set(
          carPos.x + tmpFwd.x * dist * 0.88 - tmpRight.x * dist * 0.44,
          Math.max(0.4, carPos.y + 0.88 + dist * 0.06),
          carPos.z + tmpFwd.z * dist * 0.88 - tmpRight.z * dist * 0.44,
        );
        freeFov = fov;
        tmpLook.set(carPos.x, carPos.y + 0.72, carPos.z);
        applyPoseWithLens(freePos, tmpLook, freeFov, freeRollDeg, dt);
        if (tNorm >= 1) anim = null;
        return true;
      }

      if (anim.staticLock) {
        const res = resolveKeyframe(anim.keyframes[0], carPos, carYaw);
        tmpPos.set(...res.pos);
        tmpLook.set(...res.target);
        applyPoseWithLens(tmpPos, tmpLook, res.fov, freeRollDeg || res.roll, dt);
        return true;
      }

      anim.elapsed += dt;
      let tNorm = anim.elapsed / anim.duration;
      if (tNorm >= 1.0) {
        if (anim.loop) {
          anim.elapsed = anim.elapsed % anim.duration;
          tNorm = anim.elapsed / anim.duration;
        } else {
          tNorm = 1.0;
        }
      }
      const resolvedKfs = anim.keyframes.map(k => resolveKeyframe(k, carPos, carYaw));
      const sample = evaluateCameraSpline(resolvedKfs, tNorm, anim.ease);
      if (sample) {
        freePos.set(...sample.pos);
        freeFov = sample.fov;
        freeRollDeg = sample.roll;
        tmpLook.set(...sample.target);
        applyPoseWithLens(freePos, tmpLook, freeFov, freeRollDeg, dt);
        const d = tmpLook.clone().sub(freePos).normalize();
        freePitch = Math.asin(Math.max(-0.98, Math.min(0.98, d.y)));
        freeYaw = Math.atan2(d.x, -d.z);
      }
      if (tNorm >= 1.0 && !anim.loop) {
        const cb = anim.onDone;
        anim = null;
        cb?.();
      }
      return true;
    }

    // Free-fly director movement
    const mult = flyKeys.has('ShiftLeft') || flyKeys.has('ShiftRight')
      ? 2.8
      : flyKeys.has('ControlLeft') ? 0.28 : 1.0;
    const spd = flySpeed * mult * dt;
    const fwdX = Math.sin(freeYaw) * Math.cos(freePitch);
    const fwdY = Math.sin(freePitch);
    const fwdZ = -Math.cos(freeYaw) * Math.cos(freePitch);
    const rightX = Math.cos(freeYaw);
    const rightZ = Math.sin(freeYaw);

    if (flyKeys.has('KeyW')) { freePos.x += fwdX * spd; freePos.y += fwdY * spd; freePos.z += fwdZ * spd; }
    if (flyKeys.has('KeyS')) { freePos.x -= fwdX * spd; freePos.y -= fwdY * spd; freePos.z -= fwdZ * spd; }
    if (flyKeys.has('KeyD')) { freePos.x += rightX * spd; freePos.z += rightZ * spd; }
    if (flyKeys.has('KeyA')) { freePos.x -= rightX * spd; freePos.z -= rightZ * spd; }
    if (flyKeys.has('KeyE')) { freePos.y += spd; }
    if (flyKeys.has('KeyQ')) { freePos.y -= spd; }
    freePos.y = Math.max(0.25, freePos.y);

    if (targetMode === 'car' && carPos) {
      tmpLook.set(carPos.x, carPos.y + 0.85, carPos.z);
    } else if (targetMode === 'pond') {
      tmpLook.set(14.0, 2.0, 4.0);
    } else if (targetMode === 'gantry') {
      tmpLook.set(0.0, 3.8, 84.0);
    } else {
      tmpLook.set(freePos.x + fwdX * 20, freePos.y + fwdY * 20, freePos.z + fwdZ * 20);
    }
    applyPoseWithLens(freePos, tmpLook, freeFov, freeRollDeg, dt);
    return true;
  }

  return {
    isActive: () => active,
    isRecording: () => recording,
    getState: () => ({
      active,
      recording,
      pos: [Number(freePos.x.toFixed(2)), Number(freePos.y.toFixed(2)), Number(freePos.z.toFixed(2))],
      fov: Number(freeFov.toFixed(1)),
      roll: Number(freeRollDeg.toFixed(1)),
      shake: Number(shakeIntensity.toFixed(2)),
      targetMode,
      marks: marks.map(m => m.name),
    }),
    setActive,
    setPose,
    applyPreset,
    startOrbit,
    startDollyZoom,
    markCurrent,
    clearMarks: () => { marks.length = 0; },
    getMarks: () => marks.map(m => m.name),
    exportMarksJson: () => JSON.stringify(marks, null, 2),
    playMarks: (duration = 8.0, ease = 'inout', loop = false) => playKeyframes(marks.slice(), { duration, ease, loop }),
    moveBetween,
    playSequence,
    setTarget: m => { targetMode = m; },
    setFov: deg => { freeFov = Math.max(16, Math.min(100, Number(deg) || 45)); },
    setRoll: deg => { freeRollDeg = Math.max(-45, Math.min(45, Number(deg) || 0)); },
    setShake: amt => { shakeIntensity = Math.max(0, Math.min(1, Number(amt) || 0)); },
    setSpeed: s => { flySpeed = Math.max(1.0, Math.min(120.0, Number(s) || 16.0)); },
    captureFrameDataUrl,
    takeScreenshot,
    recordClipAsync,
    startRecording,
    stopRecording,
    handleKeyDown,
    handleKeyUp,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
    handleWheel,
    update,
  };
}
