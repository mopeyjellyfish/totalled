// Incremental WebGPU proving-ground boot loader with real ReadableStream byte progress,
// monotonic spring-smoothed progress bar, 6-stage telemetry checklist, and clean crossfade reveal.

export const BOOT_STAGES = [
  { id: 'runtime', label: 'WebGPU Runtime & TSL Engine', base: 0, span: 12 },
  { id: 'vehicle', label: 'Rook XR ’89', base: 12, span: 36 },
  { id: 'course', label: 'Garage and showroom', base: 48, span: 18 },
  { id: 'device', label: 'Hardware WebGPU Device & Rig Build', base: 66, span: 12 },
  { id: 'shaders', label: 'WGSL Shaders & Compute Pre-Warm', base: 78, span: 14 },
  { id: 'solver', label: '240 Hz Rust/WASM Terramechanics Solver', base: 92, span: 8 },
];

// A screenshot should identify the failing launch step even without Web
// Inspector. Keep only the first script location, never the origin or query.
export function bootFailureDetail(error, stage, build) {
  const source = String(error?.stack || '').match(/(?:^|[\s/@(])([\w.-]+\.m?js)(?:[?#][^\s)]*?)?:(\d+):(\d+)(?=\)|\s|$)/m);
  const location = source && `${source[1]}:${source[2]}:${source[3]}`;
  const operation = error?.command ? `Physics (${error.command})` : stage;
  return [operation, location, build].filter(Boolean).join(' · ');
}

export function formatBytesMb(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0.0 MB';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Pure monotonic progress state machine (testable in Node without DOM).
 */
export function createBootProgressModel() {
  let targetPct = 4;
  let creepCeiling = 11;
  let displayedPct = 4;
  let stageIndex = 0;
  let statusText = 'Booting WebGPU engine…';
  let detailText = '';
  let finished = false;
  let failed = false;
  const stageStates = BOOT_STAGES.map(() => 'pending');
  const stageStartMs = new Array(BOOT_STAGES.length).fill(0);
  const stageDurationMs = new Array(BOOT_STAGES.length).fill(null);
  stageStates[0] = 'active';

  // Aggregate byte tracker across concurrent asset streams
  const streams = new Map();

  function recomputeBytes() {
    let loaded = 0;
    let total = 0;
    for (const s of streams.values()) {
      loaded += s.loaded;
      total += s.total;
    }
    return { loaded, total };
  }

  return {
    beginStage(id, status, nowMs = 0) {
      const idx = BOOT_STAGES.findIndex(s => s.id === id);
      if (idx < 0) return;
      for (let i = 0; i < idx; i++) {
        if (stageStates[i] !== 'done') {
          stageStates[i] = 'done';
          if (stageDurationMs[i] === null) {
            stageDurationMs[i] = stageStartMs[i] > 0 ? Math.max(1, Math.round(nowMs - stageStartMs[i])) : 0;
          }
        }
      }
      stageIndex = idx;
      stageStates[idx] = 'active';
      stageStartMs[idx] = nowMs;
      const st = BOOT_STAGES[idx];
      targetPct = Math.max(targetPct, st.base + 1);
      creepCeiling = Math.max(creepCeiling, Math.min(98.5, st.base + st.span * 0.88));
      if (status) statusText = status;
    },

    updateStageFraction(id, frac, status, detail = '') {
      const idx = BOOT_STAGES.findIndex(s => s.id === id);
      if (idx < 0) return;
      const st = BOOT_STAGES[idx];
      const clamped = Math.max(0, Math.min(1, Number(frac) || 0));
      const pct = st.base + st.span * clamped;
      targetPct = Math.max(targetPct, pct);
      creepCeiling = Math.max(creepCeiling, Math.min(99, st.base + st.span * 0.94));
      if (status) statusText = status;
      if (detail) detailText = detail;
    },

    completeStage(id, nowMs = 0, detail = '') {
      const idx = BOOT_STAGES.findIndex(s => s.id === id);
      if (idx < 0) return;
      const st = BOOT_STAGES[idx];
      stageStates[idx] = 'done';
      if (stageDurationMs[idx] === null) {
        stageDurationMs[idx] = stageStartMs[idx] > 0 ? Math.max(1, Math.round(nowMs - stageStartMs[idx])) : 0;
      }
      targetPct = Math.max(targetPct, st.base + st.span);
      if (detail) detailText = detail;
    },

    recordStreamBytes(key, loaded, total) {
      streams.set(key, {
        loaded: Math.max(0, Number(loaded) || 0),
        total: Math.max(Number(loaded) || 0, Number(total) || 0),
      });
      return recomputeBytes();
    },

    finish(nowMs = 0) {
      for (let i = 0; i < BOOT_STAGES.length; i++) {
        if (stageStates[i] !== 'done') {
          stageStates[i] = 'done';
          if (stageDurationMs[i] === null) {
            stageDurationMs[i] = stageStartMs[i] > 0 ? Math.max(1, Math.round(nowMs - stageStartMs[i])) : 0;
          }
        }
      }
      targetPct = 100;
      creepCeiling = 100;
      displayedPct = 100;
      statusText = 'All systems nominal · Proving ground ready';
      finished = true;
    },

    fail(message) {
      failed = true;
      statusText = message || 'Failed to initialize WebGPU proving ground';
      if (stageStates[stageIndex] === 'active') stageStates[stageIndex] = 'error';
    },

    stepAnimation(dtSec) {
      if (finished || failed) return displayedPct;
      const dt = Math.max(0.001, Math.min(0.1, dtSec));
      // Gentle asymptotic creep inside long async stages (shader compile / WASM boot) so UI feels alive
      if (targetPct < creepCeiling) {
        const gap = creepCeiling - targetPct;
        targetPct = Math.min(creepCeiling, targetPct + gap * Math.min(0.18, dt * 0.45));
      }
      // Smooth critically-damped glide toward targetPct
      const diff = targetPct - displayedPct;
      displayedPct = Math.min(100, Math.max(displayedPct, displayedPct + diff * Math.min(1, dt * 11)));
      return displayedPct;
    },

    snapshot() {
      return {
        displayedPct,
        targetPct,
        stageIndex,
        statusText,
        detailText,
        finished,
        failed,
        bytes: recomputeBytes(),
        stageStates: stageStates.slice(),
        stageDurationMs: stageDurationMs.slice(),
      };
    },
  };
}

/**
 * Stream any binary asset with live chunk-by-chunk ReadableStream byte progress.
 */
export async function fetchBufferWithProgress(url, onProgress) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch ${url} (${res.status})`);
  if (!onProgress) return res.arrayBuffer();
  const totalHeader = Number(res.headers.get('X-Uncompressed-Length') || res.headers.get('Content-Length') || 0);
  if (!res.body || typeof res.body.getReader !== 'function') {
    const buf = await res.arrayBuffer();
    onProgress?.(buf.byteLength, Math.max(totalHeader, buf.byteLength));
    return buf;
  }

  const reader = res.body.getReader();
  const chunks = [];
  let loaded = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.byteLength) {
      chunks.push(value);
      loaded += value.byteLength;
      onProgress?.(loaded, Math.max(totalHeader, loaded));
    }
  }
  const out = new Uint8Array(loaded);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  onProgress?.(loaded, Math.max(totalHeader, loaded));
  return out.buffer;
}

export async function loadGlbWithProgress(loader, url, onProgress, { assetCache = null, cacheKey = null } = {}) {
  let buffer;
  if (assetCache && cacheKey) {
    const res = await assetCache.getBinary(cacheKey, url, onProgress);
    buffer = res.buffer;
  } else {
    buffer = await fetchBufferWithProgress(url, onProgress);
  }
  return await loader.parseAsync(buffer, '');
}

/**
 * Bind DOM elements of `#boot-loader` to the incremental progress model.
 */
export function createBootLoader() {
  const root = typeof document !== 'undefined' ? document.querySelector('#boot-loader') : null;
  const titleEl = root?.querySelector('.boot-title-wrap h1');
  const defaultTitle = titleEl?.textContent || 'TOTALLED';
  const pctEl = root?.querySelector('#boot-pct');
  const barFill = root?.querySelector('#boot-bar-fill');
  const barGlow = root?.querySelector('#boot-bar-glow');
  const statusEl = root?.querySelector('#boot-status');
  const errorBox = root?.querySelector('#boot-error');
  const errorMsg = root?.querySelector('#boot-error-msg');
  const errorDetail = root?.querySelector('#boot-error-detail');
  const retryBtn = root?.querySelector('#boot-retry');
  if (retryBtn) retryBtn.onclick = () => location.reload();

  // Hand off smoothly from the inline pre-module boot script if it already started ticking!
  if (typeof window !== 'undefined' && window.__stopPreBootTimer) {
    window.__stopPreBootTimer();
  }

  const model = createBootProgressModel();
  const tStart = typeof performance !== 'undefined' ? performance.now() : 0;
  if (typeof window !== 'undefined' && Number.isFinite(window.__preBootPct)) {
    model.updateStageFraction('runtime', Math.min(0.95, window.__preBootPct / 12), 'Loading');
  }

  let rafId = 0;
  let lastT = tStart;
  let dismissed = false;
  let mapOverlayActive = false;
  let hideTimerA = 0;
  let hideTimerB = 0;

  function clearHideTimers() {
    if (hideTimerA) { clearTimeout(hideTimerA); hideTimerA = 0; }
    if (hideTimerB) { clearTimeout(hideTimerB); hideTimerB = 0; }
  }

  function paintBar(pct, status) {
    const clamped = Math.min(100, Math.max(0, Number(pct) || 0));
    if (pctEl) pctEl.textContent = `${Math.round(clamped)}%`;
    if (barFill) barFill.style.width = `${clamped.toFixed(2)}%`;
    if (barGlow) barGlow.style.left = `${clamped.toFixed(2)}%`;
    if (statusEl && status !== undefined) statusEl.textContent = status;
  }

  function renderDom() {
    if (!root || dismissed || mapOverlayActive) return;
    const snap = model.snapshot();
    paintBar(snap.displayedPct, snap.statusText);
  }

  function tick(now) {
    if (dismissed) return;
    const dt = (now - lastT) / 1000;
    lastT = now;
    model.stepAnimation(dt);
    renderDom();
    if (!model.snapshot().finished && !model.snapshot().failed) {
      rafId = requestAnimationFrame(tick);
    }
  }
  if (typeof requestAnimationFrame === 'function' && root) {
    rafId = requestAnimationFrame(tick);
  }

  const api = {
    build: null,
    beginStage(id, status) {
      model.beginStage(id, status, performance.now());
      renderDom();
    },
    updateStage(id, frac, status, detail) {
      model.updateStageFraction(id, frac, status, detail);
      renderDom();
    },
    completeStage(id, detail) {
      model.completeStage(id, performance.now(), detail);
      renderDom();
    },
    recordBytes(key, loaded, total) {
      const agg = model.recordStreamBytes(key, loaded, total);
      renderDom();
      return agg;
    },
    setAdapterLabel() {},
    fail(err) {
      // Keep the first cause if a second queued task also fails.
      if (model.snapshot().failed) return;
      const stage = statusEl?.textContent;
      if (errorDetail) errorDetail.textContent = bootFailureDetail(err, stage, api.build);
      const msg = err?.message || String(err || 'Unable to start TOTALLED');
      clearHideTimers();
      root?.classList.remove('hidden', 'fade-out', 'ready', 'vehicle-load');
      model.fail(msg);
      renderDom();
      if (errorBox) errorBox.classList.add('open');
      if (errorMsg) errorMsg.textContent = msg;
    },
    complete(onHidden) {
      if (dismissed || model.snapshot().failed) return;
      model.finish(performance.now());
      if (statusEl) statusEl.textContent = 'Ready';
      renderDom();
      if (rafId) cancelAnimationFrame(rafId);
      if (root) {
        clearHideTimers();
        root.classList.add('ready');
        hideTimerA = setTimeout(() => {
          if (mapOverlayActive) return;
          dismissed = true;
          root.classList.add('fade-out');
          hideTimerB = setTimeout(() => {
            if (mapOverlayActive) return;
            root.classList.add('hidden');
            onHidden?.();
          }, 90);
        }, 16);
      }
    },
    showVehicleLoading(name) {
      if (!root || mapOverlayActive || !dismissed || model.snapshot().failed) return;
      clearHideTimers();
      root.classList.remove('hidden', 'fade-out', 'ready');
      root.classList.add('vehicle-load');
      if (titleEl) titleEl.textContent = name;
      if (statusEl) statusEl.textContent = 'Preparing vehicle';
    },
    hideVehicleLoading() {
      if (!root?.classList.contains('vehicle-load')) return;
      root.classList.remove('vehicle-load');
      root.classList.add('hidden');
      if (titleEl) titleEl.textContent = defaultTitle;
    },
    async showMapLoading(title = 'Loading Track', status = 'Preparing track…', pct = 8) {
      if (model.snapshot().failed) return;
      api.hideVehicleLoading();
      mapOverlayActive = true;
      clearHideTimers();
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      if (root) {
        root.classList.add('track-load');
        if (titleEl) titleEl.textContent = title || defaultTitle;
        if (errorBox) errorBox.classList.remove('open');
        root.classList.remove('hidden', 'fade-out', 'ready');
        paintBar(pct, status);
      }
      if (typeof requestAnimationFrame === 'function') {
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      }
    },
    updateMapLoading(pct, status) {
      if (!mapOverlayActive || model.snapshot().failed) return;
      paintBar(pct, status);
    },
    hideMapLoading(onHidden) {
      if (!mapOverlayActive || model.snapshot().failed) return;
      paintBar(100, 'Track ready');
      if (root) {
        clearHideTimers();
        root.classList.add('ready');
        hideTimerA = setTimeout(() => {
          root.classList.add('fade-out');
          hideTimerB = setTimeout(() => {
            mapOverlayActive = false;
            root.classList.add('hidden');
            root.classList.remove('fade-out', 'ready', 'track-load');
            if (titleEl) titleEl.textContent = defaultTitle;
            onHidden?.();
          }, 90);
        }, 16);
      } else {
        mapOverlayActive = false;
      }
    },
    getSnapshot() {
      return {
        ...model.snapshot(),
        dismissed,
        mapOverlayActive,
        visible: !!root && !root.classList.contains('hidden'),
      };
    },
  };

  if (typeof window !== 'undefined') {
    window.__bootLoader = api;
  }
  return api;
}
