// Lightweight WebGPU Performance & Draw-Call Profiler for TOTALLED.
// Measures exact per-frame draw calls, triangles, GPU timestamp ms, shader/pipeline counts,
// and isolated subsystem A/B delta ms (shadows, car, undergrowth, trees, trackDressing, post).

export function createPerfProbe(renderer, scene, {
  getSubsystems = () => ({}),
  getPostPipeline = () => null,
  getSun = () => null,
} = {}) {
  function getSnapshot() {
    const info = renderer.info || {};
    const render = info.render || {};
    const mem = info.memory || {};
    const nodeCacheSize = renderer._nodes?.nodeBuilderCache?.size ?? null;
    const pipelineCacheSize = renderer._pipelines?.caches?.size ?? renderer._pipelines?.list?.length ?? null;
    return {
      calls: render.calls ?? 0,
      triangles: render.triangles ?? 0,
      drawCalls: render.drawCalls ?? render.calls ?? 0,
      geometries: mem.geometries ?? 0,
      textures: mem.textures ?? 0,
      nodeBuilderCacheSize: nodeCacheSize,
      pipelineCacheSize: pipelineCacheSize,
      timestampMs: Number((renderer.info?.render?.timestamp ?? 0).toFixed(3)),
    };
  }

  function countSceneStats() {
    const groups = getSubsystems();
    const out = {};
    for (const [label, root] of Object.entries(groups)) {
      if (!root) continue;
      let meshes = 0, visibleMeshes = 0, instanced = 0, totalInstances = 0, shadowCasters = 0;
      const mats = new Set();
      root.traverse(obj => {
        if (!obj.isMesh) return;
        meshes++;
        if (obj.visible) visibleMeshes++;
        if (obj.castShadow && obj.visible) shadowCasters++;
        if (obj.isInstancedMesh) {
          instanced++;
          if (obj.visible) totalInstances += obj.count;
        }
        const ml = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of ml) if (m) mats.add(m);
      });
      out[label] = { meshes, visibleMeshes, instanced, totalInstances, shadowCasters, uniqueMats: mats.size };
    }
    return out;
  }

  async function measureWindow(frames = 40) {
    const rafs = [];
    let callsSum = 0;
    let trisSum = 0;
    let gpuTsSum = 0;
    let gpuTsCount = 0;
    let prev = performance.now();
    for (let i = 0; i < frames; i++) {
      await new Promise(r => requestAnimationFrame(r));
      const now = performance.now();
      if (i >= 4) {
        rafs.push(now - prev);
        callsSum += renderer.info?.render?.drawCalls ?? renderer.info?.render?.calls ?? 0;
        trisSum += renderer.info?.render?.triangles ?? 0;
        const tsEnabled = Boolean(renderer.backend?.trackTimestamp);
        if (tsEnabled && typeof renderer.resolveTimestampsAsync === 'function') {
          try {
            const ts = await renderer.resolveTimestampsAsync('render');
            if (Number.isFinite(ts) && ts > 0) {
              gpuTsSum += ts;
              gpuTsCount++;
            }
          } catch {}
        }
      }
      prev = now;
    }
    rafs.sort((a, b) => a - b);
    const n = Math.max(1, rafs.length);
    const med = rafs[Math.floor(n * 0.5)] || 0;
    const p95 = rafs[Math.floor(n * 0.95)] || 0;
    return {
      medianMs: Number(med.toFixed(2)),
      p95Ms: Number(p95.toFixed(2)),
      fps: med > 0 ? Number((1000 / med).toFixed(1)) : 0,
      avgCalls: Math.round(callsSum / n),
      avgTriangles: Math.round(trisSum / n),
      avgGpuMs: gpuTsCount ? Number((gpuTsSum / gpuTsCount).toFixed(2)) : null,
    };
  }

  async function runIsolationSweep(framesPerStep = 32) {
    const groups = getSubsystems();
    const post = getPostPipeline();
    const sun = getSun();
    const baseline = await measureWindow(framesPerStep);
    const deltas = {};

    const testToggle = async (label, applyOff, restore) => {
      applyOff();
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const m = await measureWindow(framesPerStep);
      restore();
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      deltas[label] = {
        medianMs: m.medianMs,
        savedMs: Number((baseline.medianMs - m.medianMs).toFixed(2)),
        callsDelta: baseline.avgCalls - m.avgCalls,
        trisDelta: baseline.avgTriangles - m.avgTriangles,
        fps: m.fps,
      };
    };

    if (sun) {
      const prevMapOn = renderer.shadowMap.enabled;
      const prevAuto = sun.shadow.autoUpdate;
      await testToggle(
        'shadows',
        () => { renderer.shadowMap.enabled = false; sun.shadow.autoUpdate = false; },
        () => { renderer.shadowMap.enabled = prevMapOn; sun.shadow.autoUpdate = prevAuto; },
      );
    }
    if (post?.setAoEnabled) {
      await testToggle('contactAO', () => { post.setAoEnabled(false); }, () => { post.setAoEnabled(true); });
    }
    for (const key of ['car', 'undergrowth', 'trees', 'trackDressing', 'sky']) {
      const obj = groups[key];
      if (!obj) continue;
      const prev = obj.visible;
      await testToggle(key, () => { obj.visible = false; }, () => { obj.visible = prev; });
    }
    return { baseline, sceneStats: countSceneStats(), snapshot: getSnapshot(), deltas };
  }

  return { getSnapshot, countSceneStats, measureWindow, runIsolationSweep };
}
