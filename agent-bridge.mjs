// Structured AI-Agent & QA Automation Bridge (`window.totalledAgent`).
//
// Gives any agent (Playwright, QA harness, or trailer script) fast, deterministic,
// 1-call control over TOTALLED without brittle DOM scraping or manual key timing:
// - `cmd(line)` / `batch([...lines])`: run console commands & receive structured replies
// - `getState()`: full structured snapshot of car, all 37 dynamic track props, camera,
//   atmosphere/weather, debug flags, GPU/perf counters & error/crash logs
// - `teleport({ spot, x, y, yaw, kmh })` / `setSpeed(kmh)`: instant positioning + launch speed
// - `setInput({ throttle, brake, steer, handbrake, durationMs })`: exact driving inputs
// - `setCamera({ pos, target, fov, roll, shake })`: exact 3D camera placement
// - `captureFrame()`: lossless PNG data URL directly from the WebGPU canvas
// - `recordClip({ durationMs, sequence, hideHud, download })`: clean 60 fps WebM clip bytes
// - `waitFrames(n)`: deterministic rAF frame pacing

export const PROP_REST_TABLE = [
  // 0..17 Safety Cones
  { id: 0,  kind: 'cone', rx: -2.4,   ry: -74.0 },
  { id: 1,  kind: 'cone', rx:  2.4,   ry: -74.0 },
  { id: 2,  kind: 'cone', rx: -2.4,   ry: -93.8 },
  { id: 3,  kind: 'cone', rx:  2.4,   ry: -93.8 },
  { id: 4,  kind: 'cone', rx: -58.0,  ry: -69.5 },
  { id: 5,  kind: 'cone', rx: -46.0,  ry: -69.5 },
  { id: 6,  kind: 'cone', rx: -34.0,  ry: -69.5 },
  { id: 7,  kind: 'cone', rx: -22.0,  ry: -69.5 },
  { id: 8,  kind: 'cone', rx: -10.0,  ry: -69.5 },
  { id: 9,  kind: 'cone', rx:  108.0, ry: -94.0 },
  { id: 10, kind: 'cone', rx:  108.0, ry: -96.5 },
  { id: 11, kind: 'cone', rx: -108.0, ry:  94.0 },
  { id: 12, kind: 'cone', rx: -108.0, ry:  96.5 },
  { id: 13, kind: 'cone', rx:  213.0, ry: -18.0 },
  { id: 14, kind: 'cone', rx:  213.0, ry:  18.0 },
  { id: 15, kind: 'cone', rx: -213.0, ry: -18.0 },
  { id: 16, kind: 'cone', rx: -213.0, ry:  18.0 },
  // 17..23 Braking Marker Boards
  { id: 17, kind: 'braking_150_s', rx:  35.0,  ry: -96.5 },
  { id: 18, kind: 'braking_100_s', rx:  72.0,  ry: -96.5 },
  { id: 19, kind: 'braking_50_s',  rx:  105.0, ry: -96.5 },
  { id: 20, kind: 'braking_150_n', rx: -35.0,  ry:  96.5 },
  { id: 21, kind: 'braking_100_n', rx: -72.0,  ry:  96.5 },
  { id: 22, kind: 'braking_50_n',  rx: -105.0, ry:  96.5 },
  // 23..33 Turn Chevrons
  ...Array.from({ length: 10 }, (_, k) => ({ id: 23 + k, kind: k < 5 ? 'chevron_east' : 'chevron_west', rx: null, ry: null })),
  // 33..37 Timing Cabinets
  { id: 33, kind: 'cabinet', rx:   2.8,  ry: -72.8 },
  { id: 34, kind: 'cabinet', rx:  215.5, ry:  -5.0 },
  { id: 35, kind: 'cabinet', rx:  -2.8,  ry:  106.8 },
  { id: 36, kind: 'cabinet', rx: -215.5, ry:   5.0 },
];

export function decodeTrackProps(trackPropsData, stride = 8) {
  if (!trackPropsData || trackPropsData.length < stride) return [];
  const count = Math.floor(trackPropsData.length / stride);
  const out = [];
  for (let i = 0; i < count; i++) {
    const b = i * stride;
    const meta = PROP_REST_TABLE[i] || { id: i, kind: 'prop', rx: null, ry: null };
    const x = trackPropsData[b];
    const y = trackPropsData[b + 1];
    const z = trackPropsData[b + 2];
    const yaw = trackPropsData[b + 3];
    const tiltRad = trackPropsData[b + 4];
    const awake = trackPropsData[b + 6] > 0.5;
    const broken = trackPropsData[b + 7] > 0.5;
    const movedM = (meta.rx !== null && meta.ry !== null)
      ? Math.hypot(x - meta.rx, y - meta.ry)
      : 0;
    out.push({
      id: i,
      kind: meta.kind,
      x: Number(x.toFixed(3)),
      y: Number(y.toFixed(3)),
      z: Number(z.toFixed(3)),
      yaw: Number(yaw.toFixed(3)),
      tiltDeg: Number((tiltRad * 180 / Math.PI).toFixed(1)),
      awake,
      broken,
      movedM: Number(movedM.toFixed(3)),
    });
  }
  return out;
}

export function createAgentBridge({
  devConsole,
  trailerDirector,
  getRawState,
  getDebugStatus,
  getAllStats,
  teleportCar,
  setCarSpeedKmh,
  setManualInput,
  clearManualInput,
  ensureDriving,
} = {}) {
  let inputReleaseTimer = null;

  function getPropsDecoded() {
    const st = getRawState?.();
    return decodeTrackProps(st?.trackProps, st?.trackPropsStride || 8);
  }

  function getTrackPropsSummary() {
    const list = getPropsDecoded();
    let broken = 0, awake = 0, moved = 0;
    for (const p of list) {
      if (p.broken && p.kind !== 'cone') broken++;
      if (p.awake) awake++;
      if (p.movedM > 0.15 || p.tiltDeg > 12) moved++;
    }
    return { total: list.length, moved, broken, awake };
  }

  function getState() {
    const st = getRawState?.();
    const ev = typeof window !== 'undefined' ? window.driveEvidence : null;
    const diag = devConsole?.getDiagnostics?.() || {};
    const debug = getDebugStatus?.() || {};
    const stats = getAllStats?.() || {};
    const props = getPropsDecoded();
    return {
      car: {
        mode: ev?.mode || 'unknown',
        tick: st?.tick ?? 0,
        x: Number((ev?.x ?? 0).toFixed(3)),
        y: Number((-(ev?.z ?? 0)).toFixed(3)),
        z: Number((ev?.y ?? 0).toFixed(3)),
        yaw: Number((ev?.yaw ?? 0).toFixed(4)),
        speedMps: Number((ev?.speed ?? 0).toFixed(3)),
        speedKmh: Number(((ev?.speed ?? 0) * 3.6).toFixed(1)),
        waterDepths: st?.waterDepths || [0, 0, 0, 0],
        impactG: Number((st?.impact?.[4] ?? 0).toFixed(2)),
        damageZones: st?.bodyZones ? Array.from({ length: 10 }, (_, i) => Number((st.bodyZones[i * 5] || 0).toFixed(4))) : [],
      },
      trackPropsSummary: getTrackPropsSummary(),
      trackProps: props,
      camera: trailerDirector?.getState?.() || {},
      world: debug,
      perf: {
        fps: diag.fps ?? 0,
        frameMs: diag.frameMs ?? 0,
        errorCount: diag.errorCount ?? 0,
        crashCount: diag.crashCount ?? 0,
        stats: stats.perf || {},
      },
      errors: diag.errors || [],
      crashes: diag.crashes || [],
    };
  }

  function setInput({ throttle = 0, brake = 0, steer = 0, handbrake = 0, durationMs = 0 } = {}) {
    ensureDriving?.();
    if (inputReleaseTimer) {
      clearTimeout(inputReleaseTimer);
      inputReleaseTimer = null;
    }
    const clamp01 = v => Math.max(0, Math.min(1, Number(v) || 0));
    const act = [
      clamp01(throttle),
      clamp01(brake),
      Math.max(-1, Math.min(1, Number(steer) || 0)),
      clamp01(handbrake),
    ];
    setManualInput?.(act);
    if (durationMs > 0) {
      inputReleaseTimer = setTimeout(() => {
        clearManualInput?.();
        inputReleaseTimer = null;
      }, durationMs);
    }
    return act;
  }

  function clearInput() {
    if (inputReleaseTimer) {
      clearTimeout(inputReleaseTimer);
      inputReleaseTimer = null;
    }
    clearManualInput?.();
  }

  function waitFrames(n = 2) {
    return new Promise(resolve => {
      let rem = Math.max(1, n | 0);
      const step = () => {
        if (--rem <= 0) resolve();
        else requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  }

  return {
    version: 1,
    help: () => ({
      methods: [
        'cmd(line)',
        'batch([lines])',
        'getState()',
        'teleport({ spot | x, y, yaw, kmh })',
        'setSpeed(kmh)',
        'setInput({ throttle, brake, steer, handbrake, durationMs })',
        'clearInput()',
        'setCamera({ pos, target, fov, roll, shake })',
        'captureFrame()',
        'recordClip({ durationMs, sequence, hideHud, download })',
        'waitFrames(n)',
      ],
    }),
    cmd: line => ({ line, reply: devConsole?.execute?.(line) ?? '' }),
    batch: lines => (Array.isArray(lines) ? lines.map(l => ({ line: l, reply: devConsole?.execute?.(l) ?? '' })) : []),
    getState,
    getTrackPropsSummary,
    teleport({ spot = null, x = 0, y = 0, yaw = 0, kmh = 0 } = {}) {
      if (spot) return devConsole?.execute?.(`/teleport ${spot}${kmh ? ' ' + kmh : ''}`);
      teleportCar?.(x, y, yaw, kmh);
      return `Teleported to (${x}, ${y}) yaw=${yaw} kmh=${kmh}`;
    },
    setSpeed(kmh) {
      setCarSpeedKmh?.(kmh);
      return `Speed set to ${kmh} km/h`;
    },
    setInput,
    clearInput,
    setCamera({ pos = null, target = null, fov = null, roll = null, shake = null } = {}) {
      trailerDirector?.setPose?.({ pos, target, fov, roll });
      if (shake !== null && Number.isFinite(Number(shake))) trailerDirector?.setShake?.(Number(shake));
      return trailerDirector?.getState?.();
    },
    captureFrame: () => trailerDirector?.captureFrameDataUrl?.() || null,
    recordClip: opts => trailerDirector?.recordClipAsync?.(opts),
    waitFrames,
  };
}
