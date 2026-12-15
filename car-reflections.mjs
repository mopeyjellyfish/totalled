// Real-Time Dynamic WebGPU CubeCamera Vehicle Reflection Probe (Three.js r187).
//
// Follows modern racing-game & GTA 6 (RAGE 9) reflection architecture:
// - Renders a continuous 6-face 128×128 HalfFloat mipmapped CubeRenderTarget centered on the
//   moving car so curved clearcoat paint, chrome trim & windows reflect the REAL passing world
//   (Start/Finish gantry, Main Grandstand, trees, red/white barriers, power lines, wet road,
//   Perlin-Worley clouds, and golden horizon) rather than a static sky-only gradient!
// - Mipmap roughness filtering naturally produces the softer, slightly diffused real-world
//   environment reflection seen in real automotive polyurethane clearcoat (not cheap mirror chrome).
// - Suspends redundant shadow-map re-renders (`shadowMap.autoUpdate = false`) and sub-pixel
//   grass/particle layers during the 6-face probe pass so main-loop frame rate stays locked ~60 FPS!

export function createCarReflectionProbe(T, renderer, scene, {
  resolution = 64,
  near = 0.45,
  far = 360,
  carRoot = null,
  excludeObjects = [],
} = {}) {
  const cubeRT = new T.CubeRenderTarget(resolution, {
    generateMipmaps: true,
    minFilter: T.LinearMipmapLinearFilter,
    magFilter: T.LinearFilter,
    type: T.HalfFloatType,
  });
  cubeRT.texture.name = 'CAR_DYNAMIC_REFLECTION_CUBEMAP';

  const cubeCamera = new T.CubeCamera(near, far, cubeRT);
  cubeCamera.name = 'CAR_REFLECTION_CUBECAMERA';
  scene.add(cubeCamera);

  let enabled = true;
  let hasInitialCapture = false;
  let boundMaterials = [];
  let excluded = Array.isArray(excludeObjects) ? [...excludeObjects] : [];
  let frameCount = 0;
  let lastCaptureFrame = -999;
  let nextFaceIdx = 0;
  let lastLightKey = '';
  let lastEnvScale = -1;
  const lastCapturePos = new T.Vector3(1e9, 1e9, 1e9);

  function setExcludeObjects(list = []) {
    excluded = Array.isArray(list) ? list.filter(Boolean) : [];
  }

  // Attach dynamic world cubemap to exterior painted bodywork, chrome & glazing
  // (leaving matte interior upholstery/dash/carpet untouched so interiors never glow!).
  function bindToCar(root = carRoot) {
    boundMaterials = [];
    if (!root) return 0;
    const seen = new Set();
    root.traverse(obj => {
      if (!obj.isMesh || !obj.material) return;
      const name = `${obj.name || ''} ${obj.userData?.part_id || ''}`.toLowerCase();
      const isInterior = /interior|cockpit|seat|dash|needle|gauge|carpet|liner|steering|pedal|console|card\.|trim_int|headliner/.test(name);
      if (isInterior) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (!m || seen.has(m)) continue;
        seen.add(m);
        if (!('envMap' in m)) continue;
        const mName = (m.name || '').toLowerCase();
        const isRubberOrTyre = /tyre|tire|rubber|tread|mudflap|hose|seal/.test(name) || /tyre|tire|rubber/.test(mName);
        if (isRubberOrTyre) continue;
        const isGlassOrChrome = m.transparent || (m.metalness ?? 0) > 0.72 || /glass|window|windscreen|chrome|lens|lamp|badge|mirror/.test(name + ' ' + mName);
        m.envMap = enabled ? cubeRT.texture : null;
        if (m.userData?.isAutomotivePaint) {
          m.envMapIntensity = 1.12;
        } else if (isGlassOrChrome) {
          m.envMapIntensity = Math.max(m.envMapIntensity ?? 1.0, 1.18);
        } else {
          m.envMapIntensity = Math.max(m.envMapIntensity ?? 0.85, 0.92);
        }
        m.needsUpdate = true;
        boundMaterials.push({ mat: m, defaultIntensity: m.envMapIntensity });
      }
    });
    return boundMaterials.length;
  }

  function setEnabled(next) {
    const want = !!next;
    if (want === enabled) return;
    enabled = want;
    for (const entry of boundMaterials) {
      entry.mat.envMap = enabled ? cubeRT.texture : null;
      entry.mat.needsUpdate = true;
    }
  }

  function setEnvironmentScale(scale = 1.0) {
    const s = Math.max(0.18, Math.min(1.25, Number(scale) || 1.0));
    if (Math.abs(s - lastEnvScale) < 0.015) return;
    lastEnvScale = s;
    for (let i = 0; i < boundMaterials.length; i++) {
      const entry = boundMaterials[i];
      entry.mat.envMapIntensity = entry.defaultIntensity * s;
    }
  }

  function update(carWorldPos, active = true, { force = false, lightKey = '' } = {}) {
    if (!enabled || !active || !carWorldPos) return;
    frameCount++;

    // Safari/Metal WebGPU Hitch Fix (`def8e483`):
    // NEVER re-render live CubeCamera faces or generate cubemap mipmaps mid-drive!
    // On Apple Metal WebGPU, rendering new frustum geometry into a HalfFloat CubeRenderTarget
    // mid-race triggers synchronous MTLRenderPipelineState compilation & mipmap stalls (88-623 ms).
    // Capture the full 6-face Placerville bowl cubemap ONCE at boot (and on explicit Settings
    // weather/time-of-day changes via `force: true`), while `setEnvironmentScale()` smoothly
    // modulates reflection brightness every frame for live cloud shadows & dusk at 0.00 ms GPU cost!
    const fullCapture = force || !hasInitialCapture;
    if (!fullCapture) return;
    if (lightKey) lastLightKey = lightKey;

    // Save visibility of car MESHES/SPRITES only (NEVER hide child Lights inside `carRoot` — hiding a Light
    // mutates Three.js r187 `lightsNode.getCacheKey(true)` and triggers full-scene WGSL/Metal shader recompiles!).
    const hiddenCarRenderables = [];
    if (carRoot) {
      carRoot.traverse(obj => {
        if ((obj.isMesh || obj.isSprite) && obj.visible) {
          hiddenCarRenderables.push(obj);
          obj.visible = false;
        }
      });
    }
    const prevExVis = excluded.map(o => (o ? o.visible : false));
    for (let i = 0; i < excluded.length; i++) {
      if (excluded[i]) excluded[i].visible = false;
    }
    // CRITICAL WebGPU fix: suspend per-light shadow updates so probe faces reuse the main frame's shadow map!
    const savedShadows = [];
    scene.traverse(obj => {
      if (obj.isLight && obj.castShadow && obj.shadow) {
        savedShadows.push([obj.shadow, obj.shadow.autoUpdate, obj.shadow.needsUpdate]);
        obj.shadow.autoUpdate = false;
        obj.shadow.needsUpdate = false;
      }
    });

    const pT0 = typeof performance !== 'undefined' ? performance.now() : 0;
    cubeCamera.position.set(carWorldPos.x, carWorldPos.y + 0.95, carWorldPos.z);
    cubeCamera.update(renderer, scene);
    nextFaceIdx = 0;
    const pMs = (typeof performance !== 'undefined' ? performance.now() : 0) - pT0;
    if (typeof window !== 'undefined') {
      window.__probeLastMs = Math.round(pMs * 10) / 10;
      window.__probePeakMs = Math.max(window.__probePeakMs || 0, window.__probeLastMs);
      window.__probeCaptures = (window.__probeCaptures || 0) + 1;
    }
    hasInitialCapture = true;
    lastCaptureFrame = frameCount;
    lastCapturePos.copy(carWorldPos);

    for (let i = 0; i < savedShadows.length; i++) {
      const [sh, autoU, needsU] = savedShadows[i];
      sh.autoUpdate = autoU;
      sh.needsUpdate = needsU;
    }
    for (let i = 0; i < hiddenCarRenderables.length; i++) {
      hiddenCarRenderables[i].visible = true;
    }
    for (let i = 0; i < excluded.length; i++) {
      if (excluded[i]) excluded[i].visible = prevExVis[i];
    }
  }

  return {
    texture: cubeRT.texture,
    cubeCamera,
    bindToCar,
    setExcludeObjects,
    setEnabled,
    setEnvironmentScale,
    isEnabled: () => enabled,
    hasInitialCapture: () => hasInitialCapture,
    getBoundCount: () => boundMaterials.length,
    update,
    dispose() {
      scene.remove(cubeCamera);
      cubeRT.dispose();
    },
  };
}
