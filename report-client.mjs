import {framePercentiles} from './frame-capture.mjs';
// Preallocated 600-frame rolling flight recorder, prolonged hitch/freeze detector,
// and local diagnostic report download.
// Usable interactively by players (auto-popup on freeze or F9 manual report)
// AND programmatically by automated perf tests (`window.reportProblem`, `window.getFlightRecorderSnapshot`).

const RING_CAP = 600; // ~10 s of 60 fps frame-by-frame history
const SINGLE_FREEZE_MS = 450; // single active-drive stall >= 450 ms feels like a freeze
const SLOW_FRAME_MS = 120; // < 8.3 fps
const SLOW_STREAK_TRIGGER = 6; // 6+ consecutive slow frames (~1 s sustained hitch)
const AUTO_COOLDOWN_MS = 30000;
const WARMUP_MS = 2500; // ignore initial startup/tab-resume shader warmups

// Keep a small, separate set of active-driving stalls. A pause or report
// dialog can otherwise replace the entire relevant part of the frame ring.
export function createSpikeHistory() {
  const worst = [];
  let lastTick = null;
  let changedAt = 0;
  return {
    record(active, now, dt, tick, cpu, worker, speed, impacts, draws, scale) {
      if (!active || tick !== lastTick) changedAt = now;
      lastTick = active ? tick : null;
      const age = now - changedAt;
      const cost = Math.max(dt, age);
      if (!active || cost < 45) return age;
      const index = worst.findIndex(row => now - row.tMs < 250);
      if (index >= 0) {
        if (worst[index].cost >= cost) return age;
        worst.splice(index, 1);
      } else if (worst.length === 16 && worst[15].cost >= cost) return age;
      worst.push({
        cost, tMs: Math.round(now), dtMs: Math.round(dt), unchangedTickMs: Math.round(age),
        workerRoundTripMs: Math.round(worker), cpuMs: Math.round(cpu), tick,
        speedKmh: Math.round(speed), impacts, draws, scale,
      });
      worst.sort((a, b) => b.cost - a.cost);
      if (worst.length > 16) worst.pop();
      return age;
    },
    snapshot: () => worst.slice(),
  };
}

export function createReportClient(opts = {}) {
  const buildLabel = opts.buildLabel ?? 'HUD 22';
  const buildMeta = opts.build ?? null;
  const renderer = opts.renderer ?? null;

  const onModalChange = opts.onModalChange ?? (() => {});

  // Pre-allocated typed ring buffer (zero GC during driving!)
  const fT = new Float64Array(RING_CAP);
  const fDt = new Float32Array(RING_CAP);
  const fCpu = new Float32Array(RING_CAP);
  const fRender = new Float32Array(RING_CAP);
  const fDeform = new Float32Array(RING_CAP);
  const fTick = new Float64Array(RING_CAP);
  const fSpd = new Float32Array(RING_CAP);
  const fImp = new Float32Array(RING_CAP);
  const fCalls = new Uint32Array(RING_CAP);
  const fDriving = new Uint8Array(RING_CAP);
  const fWorker = new Float32Array(RING_CAP);
  const fAge = new Float32Array(RING_CAP);
  const fScale = new Float32Array(RING_CAP);
  const spikes = createSpikeHistory();
  let cursor = 0;
  let count = 0;

  // Capture recent console errors/warnings & uncaught rejections
  const consoleEvents = [];
  const pushLog = (kind, msg) => {
    consoleEvents.push({ t: Math.round(performance.now()), kind, msg: String(msg).slice(0, 320) });
    if (consoleEvents.length > 25) consoleEvents.shift();
  };
  const origError = console.error.bind(console);
  const origWarn = console.warn.bind(console);
  console.error = (...args) => {
    pushLog('error', args.map(a => (a instanceof Error ? a.stack || a.message : String(a))).join(' '));
    origError(...args);
  };
  console.warn = (...args) => {
    pushLog('warn', args.map(a => String(a)).join(' '));
    origWarn(...args);
  };
  addEventListener('error', e => pushLog('pageerror', e.message || String(e.error)));
  addEventListener('unhandledrejection', e => pushLog('rejection', String(e.reason)));

  // Query GPU renderer string once (accepts explicit WebGPU adapter label)
  let gpuInfo = opts.gpuInfo || 'unknown';
  if (gpuInfo === 'unknown') {
    try {
      const gl = renderer?.getContext?.();
      if (gl) {
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        gpuInfo = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
      }
    } catch {}
  }

  let lastState = null;
  let lastPose = null;
  let lastLayout = 'FWD';
  let lastActuators = [0, 0, 0, 0];
  let driveActiveSinceMs = performance.now();
  let slowStreak = 0;
  let warmupFrames = 0;
  let lastAutoPopupMs = -AUTO_COOLDOWN_MS;
  let ignoreHitchesSession = false;
  let modalOpen = false;
  let currentReason = 'manual';
  let currentHitchMeta = null;

  // Bind modal DOM elements
  const modal = document.getElementById('report-modal');
  const titleEl = document.getElementById('report-title');
  const metaEl = document.getElementById('report-meta');
  const noteEl = document.getElementById('report-note');
  const ignoreEl = document.getElementById('report-ignore-hitches');
  const statusEl = document.getElementById('report-status');
  const sendBtn = document.getElementById('report-send');
  const copyBtn = document.getElementById('report-copy');
  const closeBtn = document.getElementById('report-close');
  let lastSavedId = null;

  function summarizeFrames() {
    let peakDt = 0, sumDt = 0, peakCpu = 0, peakRender = 0, peakDeform = 0, spikes = 0;
    const n = count;
    const frames = [];
    const start = count < RING_CAP ? 0 : cursor;
    for (let k = 0; k < n; k++) {
      const idx = (start + k) % RING_CAP;
      const dt = fDt[idx];
      if (dt > peakDt) peakDt = dt;
      if (fCpu[idx] > peakCpu) peakCpu = fCpu[idx];
      if (fRender[idx] > peakRender) peakRender = fRender[idx];
      if (fDeform[idx] > peakDeform) peakDeform = fDeform[idx];
      if (dt > 33.4) spikes++;
      sumDt += dt;
      frames.push([
        Math.round(fT[idx]),
        +dt.toFixed(1),
        +fCpu[idx].toFixed(1),
        +fRender[idx].toFixed(1),
        +fDeform[idx].toFixed(2),
        Math.round(fTick[idx]),
        +fSpd[idx].toFixed(1),
        Math.round(fImp[idx]),
        fCalls[idx],
        fDriving[idx],
        +fWorker[idx].toFixed(1),
        +fAge[idx].toFixed(1),
        +fScale[idx].toFixed(2),
      ]);
    }
    const avgDt = n > 0 ? sumDt / n : 16.67;
    return {
      summary: {
        windowFrames: n,
        drivingIntervalMs: framePercentiles(frames.filter(row => row[9]).map(row => row[1])),
        avgFps: +(1000 / Math.max(1, avgDt)).toFixed(1),
        avgFrameMs: +avgDt.toFixed(1),
        peakFrameMs: +peakDt.toFixed(1),
        peakCpuMs: +peakCpu.toFixed(1),
        peakRenderMs: +peakRender.toFixed(1),
        peakDeformMs: +peakDeform.toFixed(2),
        spikesOver33ms: spikes,
        trigger: currentHitchMeta,
      },
      frames,
    };
  }

  function buildPayload(reason = currentReason, userNote = '') {
    const { summary, frames } = summarizeFrames();
    const s = lastState;
    const p = lastPose;

    // Extract top 6 most-deformed chassis nodes for rapid structural debugging
    let topNodes = [];
    let maxNodeDispMm = 0;
    if (s?.chassisNodes && (s.chassisNodeStride ?? 6) >= 6) {
      const ns = s.chassisNodeStride ?? 6;
      const n = Math.floor(s.chassisNodes.length / ns);
      const list = [];
      for (let i = 0; i < n; i++) {
        const b = i * ns;
        const dx = s.chassisNodes[b + 3], dy = s.chassisNodes[b + 4], dz = s.chassisNodes[b + 5];
        const mag = Math.hypot(dx, dy, dz);
        if (mag > 0.002) {
          list.push({
            idx: i,
            rest: [+s.chassisNodes[b].toFixed(3), +s.chassisNodes[b + 1].toFixed(3), +s.chassisNodes[b + 2].toFixed(3)],
            disp: [+dx.toFixed(4), +dy.toFixed(4), +dz.toFixed(4)],
            mm: Math.round(mag * 1000),
          });
        }
        if (mag * 1000 > maxNodeDispMm) maxNodeDispMm = Math.round(mag * 1000);
      }
      list.sort((a, b) => b.mm - a.mm);
      topNodes = list.slice(0, 8);
    }

    const rInfo = renderer?.info;
    return {
      reason,
      userNote: String(userNote || '').trim(),
      buildLabel,
      build: buildMeta,
      url: location.href,
      userAgent: navigator.userAgent,
      viewport: [innerWidth, innerHeight, devicePixelRatio],
      gpu: gpuInfo,
      memoryMb: performance.memory
        ? {
            used: +(performance.memory.usedJSHeapSize / 1048576).toFixed(1),
            total: +(performance.memory.totalJSHeapSize / 1048576).toFixed(1),
          }
        : null,
      loading: opts.getLoadingStats?.(),
      hitchSummary: summary,
      rendererInfo: rInfo
        ? {
            drawCalls: rInfo.render?.drawCalls ?? rInfo.render?.calls ?? 0,
            calls: rInfo.render?.calls ?? 0,
            triangles: rInfo.render?.triangles ?? 0,
            geometries: rInfo.memory?.geometries ?? 0,
            textures: rInfo.memory?.textures ?? 0,
            programs: rInfo.programs?.length ?? 0,
            effectivePixelRatio: renderer?.getPixelRatio?.() ?? null,
          }
        : null,
      vehicleState: s && p
        ? {
            tick: s.tick,
            layout: lastLayout,
            actuators: Array.from(lastActuators, v => +v.toFixed(3)),
            pose: {
              x: +p.x.toFixed(3),
              y: +p.heave.toFixed(3),
              z: +p.z.toFixed(3),
              yawDeg: +((p.yaw * 180) / Math.PI).toFixed(1),
              speedKmh: +(Math.abs(p.speed) * 3.6).toFixed(1),
              steerDeg: +((p.steer * 180) / Math.PI).toFixed(1),
            },
            driveline: s.driveline ? Array.from(s.driveline, v => +v.toFixed(2)) : null,
            cockpit: s.cockpit ? Array.from(s.cockpit, v => +v.toFixed(2)) : null,
            mechanical: s.mechanical ? Array.from(s.mechanical, v => +v.toFixed(3)) : null,
            chassisMeta: s.chassisMeta ? Array.from(s.chassisMeta, v => +v.toFixed(2)) : null,
            maxNodeDispMm,
            topBentNodes: topNodes,
            impact: s.impact ? Array.from(s.impact, v => +v.toFixed(4)) : null,
            corners: s.corners ? Array.from(s.corners, v => +v.toFixed(3)) : null,
            glazing: s.glazing ? Array.from(s.glazing) : null,
            lamps: s.lamps ? Array.from(s.lamps) : null,
            mirrors: s.mirrors ? Array.from(s.mirrors) : null,
            poleBend: s.poleBend ? Array.from(s.poleBend, v => +v.toFixed(3)) : null,
            targetCar: s.targetCar ? Array.from(s.targetCar, v => +v.toFixed(3)) : null,
          }
        : null,
      frameColumns: ['tMs', 'dtMs', 'cpuMs', 'renderMs', 'deformMs', 'simTick', 'speedKmh', 'impacts', 'drawCalls',
        'activeDrive', 'workerRoundTripMs', 'unchangedTickMs', 'resolutionScale'],
      worstDrivingFrames: spikes.snapshot(),
      recentFrames: frames,
      consoleEvents: consoleEvents.slice(),
    };
  }

  async function submitReport(reason = currentReason, userNote = '') {
    const payload = buildPayload(reason, userNote);
    const id = 'totalled-' + Date.now();
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload,null,2)], {type:'application/json'}));
    const link = document.createElement('a');
    link.download = id + '.json';
    link.href = url;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    return {id};
  }

  function openModal(reason = 'manual', hitchMeta = null) {
    currentReason = reason;
    currentHitchMeta = hitchMeta;
    modalOpen = true;
    onModalChange(true);
    if (!modal) return;
    lastSavedId = null;
    if (titleEl) {
      titleEl.textContent = reason === 'prolonged_hitch'
        ? 'Performance Hitch / Freeze Detected'
        : 'Report a Problem / Perf Snapshot';
    }
    if (metaEl) {
      const { summary } = summarizeFrames();
      const spd = lastPose ? `${Math.round(Math.abs(lastPose.speed) * 3.6)} km/h` : '—';
      metaEl.textContent =
        `${buildLabel} · Peak frame ${summary.peakFrameMs} ms · Avg ${summary.avgFps} fps · ` +
        `${spd} · ${renderer?.info?.render?.drawCalls ?? 0} draw calls · ${count} frames captured`;
    }
    if (statusEl) statusEl.textContent = 'Save a local JSON file with up to 600 frames, the worst driving stalls, CPU and worker timings, chassis and vehicle telemetry.';
    if (noteEl) noteEl.value = '';
    if (copyBtn) copyBtn.style.display = 'none';
    if (sendBtn) sendBtn.disabled = false;
    modal.classList.add('open');
    noteEl?.focus();
  }

  function closeModal() {
    if (!modalOpen) return;
    modalOpen = false;
    if (ignoreEl?.checked) ignoreHitchesSession = true;
    modal?.classList.remove('open');
    onModalChange(false);
    driveActiveSinceMs = performance.now();
    slowStreak = 0;
  }

  if (sendBtn) {
    sendBtn.onclick = async () => {
      sendBtn.disabled = true;
      if (statusEl) statusEl.textContent = 'Preparing download…';
      try {
        await submitReport(currentReason, noteEl?.value || '');
        if (statusEl) statusEl.textContent = 'Download started. Your report stays on this device.';
        sendBtn.disabled = false;
      } catch (err) {
        if (statusEl) statusEl.textContent = `Report failed: ${err.message}`;
        sendBtn.disabled = false;
      }
    };
  }
  if (copyBtn) {
    copyBtn.onclick = async () => {
      if (!lastSavedId) return;
      try {
        await navigator.clipboard.writeText(lastSavedId);
        copyBtn.textContent = 'Copied!';
        setTimeout(() => { copyBtn.textContent = 'Copy UUID'; }, 1500);
      } catch {}
    };
  }
  if (closeBtn) closeBtn.onclick = closeModal;

  function markResumed() {
    driveActiveSinceMs = performance.now();
    slowStreak = 0;
    warmupFrames = 0;
  }

  function recordFrame({ nowMs, dtMs, cpuMs, renderMs, deformMs, state, pose, layout, actuators, isDriving, focused, workerMs = 0, resolutionScale = 1 }) {
    lastState = state;
    lastPose = pose;
    lastLayout = layout;
    lastActuators = actuators;

    fT[cursor] = nowMs;
    fDt[cursor] = dtMs;
    fCpu[cursor] = cpuMs;
    fRender[cursor] = renderMs;
    fDeform[cursor] = deformMs;
    fTick[cursor] = state?.tick ?? 0;
    fSpd[cursor] = pose ? Math.abs(pose.speed) * 3.6 : 0;
    fImp[cursor] = state?.impact?.[4] ?? 0;
    fCalls[cursor] = renderer?.info?.render?.drawCalls ?? 0;
    const driving = !!(isDriving && focused && !document.hidden && !modalOpen);
    fDriving[cursor] = +driving;
    fWorker[cursor] = workerMs;
    fScale[cursor] = resolutionScale;
    fAge[cursor] = spikes.record(driving, nowMs, dtMs, fTick[cursor], cpuMs, workerMs,
      fSpd[cursor], fImp[cursor], fCalls[cursor], resolutionScale);
    cursor = (cursor + 1) % RING_CAP;
    if (count < RING_CAP) count++;

    // Prolonged hitch / freeze detector (only while actively driving & focused, after warmup)
    if (!isDriving || !focused || document.hidden || modalOpen || ignoreHitchesSession) {
      slowStreak = 0;
      return;
    }
    if (warmupFrames < 12 || nowMs - driveActiveSinceMs < WARMUP_MS) {
      warmupFrames++;
      return;
    }

    if (dtMs >= SLOW_FRAME_MS) slowStreak++;
    else slowStreak = 0;

    const triggeredFreeze = dtMs >= SINGLE_FREEZE_MS;
    const triggeredStreak = slowStreak >= SLOW_STREAK_TRIGGER;
    if ((triggeredFreeze || triggeredStreak) && nowMs - lastAutoPopupMs >= AUTO_COOLDOWN_MS) {
      lastAutoPopupMs = nowMs;
      openModal('prolonged_hitch', {
        kind: triggeredFreeze ? 'single_freeze' : 'sustained_slowdown',
        dtMs: +dtMs.toFixed(1),
        cpuMs: +cpuMs.toFixed(1),
        renderMs: +renderMs.toFixed(1),
        deformMs: +deformMs.toFixed(2),
        slowStreak,
      });
    }
  }

  return {
    recordFrame,
    markResumed,
    setAutoPopupEnabled: enabled => { ignoreHitchesSession = !enabled; },
    openModal,
    closeModal,
    isOpen: () => modalOpen,
    submitReport,
    getSnapshot: () => buildPayload('snapshot', ''),
  };
}
