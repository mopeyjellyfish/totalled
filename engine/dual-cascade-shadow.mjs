// Pure Three.js r187 WebGPU + TSL Native 2-Cascade Directional Shadow Node (`DualCascadeShadowNode`).
// Uses ONLY core `THREE.ShadowBaseNode` + `TSL.shadow` (ZERO unvendored addon imports!).
//
// Cascade 0 (Dynamic Hero Frustum):
//   - Follows snapped camera/car focus at +/-32 m (64 m x 64 m @ 2048^2 = 3.12 cm/texel on High/Ultra,
//     1024^2 = 6.25 cm/texel on Medium/Low), covering BOTH the player's long low-sun shadow AND nearby pack rivals!
//   - Tight depth range (`near = 4, far = 140`) + elevation-adaptive `normalBias` -> crisp tyre & wheel contact!
//   - Smooth `smoothstep` crossfade across 26.0..31.5 m around Cascade 0's snapped focus eliminates cascade seams!
//
// Cascade 1 (Static-Cached Elevation-Adaptive Full-Arena Frustum):
//   - Low sun (< 20 deg): +/-148 m, `farDist = 230 m`, `far = 520 m` (zero clipping of 200 m+ dawn/sunset pine shadows!).
//   - High noon (> 45 deg): tightens smoothly to +/-128 m, `farDist = 175 m`, `far = 310 m` (razor-crisp short shadows!).
//   - Static-cached (`autoUpdate = false`): refreshes smoothly at ~4 Hz (> 0.35 deg) during active TOD slews AND
//     ALWAYS performs a clean final settle bake when delta > 0.08 deg after slew pauses (0.00 ms steady-state GPU cost!).
//
// Direct-Sun Cloud Shadows:
//   - Multiplies directional sun shadow transmittance by `evalCloudShadowDirect(positionWorld.xz, cloudUniforms)`
//     (0.18..1.0) so ALL lit PBR surfaces (terrain, player car, rivals, buildings, trees, hay bales) receive 1:1
//     sky-synced direct-sun cloud shadows while keeping blue sky ambient fill 100% untouched!

import { createTslCommon } from './tsl-common.mjs';

function clamp01(v) {
  return v < 0 ? 0 : (v > 1 ? 1 : v);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function computeAdaptiveFarFrustum(elevDeg, baseLowHalf = 148.0) {
  const highHalf = Math.min(baseLowHalf, 128.0);
  const t = clamp01((elevDeg - 20.0) / 25.0);
  return {
    half: lerp(baseLowHalf, highHalf, t),
    dist: lerp(230.0, 175.0, t),
    farPlane: lerp(520.0, 310.0, t),
  };
}

// r187 PCF uses five rotated Vogel samples per cascade. Compile the filter
// once per shader so every receiver can reuse the same code for both maps.
// Keep Three's depth textures, live radius, texel size and addition order.
export function createCascadeFilter(TSL) {
  const {wgslFn, reference, renderGroup, texture, screenCoordinate} = TSL;
  const offset = wgslFn(`
    fn cascadeOffset(i: i32, angle: f32) -> vec2f {
      let theta = f32(i) * 2.399963229728653 + angle;
      return vec2f(cos(theta), sin(theta)) * vec2f(sqrt((f32(i) + 0.5) / 5.0));
    }
  `);
  const filter = wgslFn(`
    fn cascadePCF(depthMap: texture_depth_2d, comparison: sampler_comparison,
                  coord: vec3f, pixel: vec2f, radius: f32, size: vec2f) -> f32 {
      let noise = fract(52.9829189 * fract(dot(pixel, vec2f(0.06711056, 0.00583715))));
      let phi = noise * 6.28318530718;
      let scale = vec2f(radius) * (vec2f(1.0) / size);
      let a = textureSampleCompare(depthMap, comparison, coord.xy + cascadeOffset(0, phi) * scale, coord.z);
      let b = textureSampleCompare(depthMap, comparison, coord.xy + cascadeOffset(1, phi) * scale, coord.z);
      let c = textureSampleCompare(depthMap, comparison, coord.xy + cascadeOffset(2, phi) * scale, coord.z);
      let d = textureSampleCompare(depthMap, comparison, coord.xy + cascadeOffset(3, phi) * scale, coord.z);
      let e = textureSampleCompare(depthMap, comparison, coord.xy + cascadeOffset(4, phi) * scale, coord.z);
      return (a + b + c + d + e) * 0.2;
    }
  `, [offset]);
  const uniforms = new WeakMap();
  return ({depthTexture, shadowCoord, shadow, depthLayer}) => {
    if (depthTexture.isArrayTexture) {
      return TSL.PCFShadowFilter({depthTexture, shadowCoord, shadow, depthLayer});
    }
    let params = uniforms.get(shadow);
    if (!params) {
      params = {
        radius: reference('radius', 'float', shadow).setGroup(renderGroup),
        size: reference('mapSize', 'vec2', shadow).setGroup(renderGroup),
      };
      uniforms.set(shadow, params);
    }
    const depth = texture(depthTexture);
    return filter(depth, depth, shadowCoord, screenCoordinate.xy, params.radius, params.size);
  };
}

export function createDualCascadeShadowNode(T, TSL, sun, {
  nearHalf = 32.0,
  farHalf = 148.0,
  nearMapSize = 2048,
  mapSize = 2048,
  cloudUniforms = null,
  dynamicShadowRoots = [],
  staticOnlyShadowRoots = [],
} = {}) {
  const {
    Fn, float, vec2, uniform, positionWorld, abs, max, min, smoothstep, mix, shadow: tslShadow,
  } = TSL;
  const { evalCloudShadowDirect } = createTslCommon(TSL);

  let activeNearMapSize = nearMapSize;
  let activeFarMapSize = mapSize;
  let activeFarHalf = farHalf;
  let activeFarDist = 230.0;
  let activeFarPlane = 520.0;
  let lastElevDeg = 12.9;

  // Lightweight un-added DirectionalLight acting strictly as Cascade 1's shadow camera/matrix/target container
  // (NEVER added to `scene`, so it emits ZERO illumination!).
  const farLight = new T.DirectionalLight(0xffffff, 0.0);
  farLight.name = 'SUN_SHADOW_CASCADE_1_STATIC';
  farLight.castShadow = true;
  farLight.shadow.mapSize.set(activeFarMapSize, activeFarMapSize);
  farLight.shadow.camera.left = -activeFarHalf;
  farLight.shadow.camera.right = activeFarHalf;
  farLight.shadow.camera.top = activeFarHalf;
  farLight.shadow.camera.bottom = -activeFarHalf;
  farLight.shadow.camera.near = 4.0;
  farLight.shadow.camera.far = activeFarPlane;
  farLight.shadow.camera.updateProjectionMatrix();
  farLight.shadow.bias = -0.00018;
  farLight.shadow.normalBias = 0.095;
  farLight.shadow.radius = 2.0;
  farLight.shadow.autoUpdate = false;
  farLight.shadow.needsUpdate = true;

  // Configure Cascade 0 on the main `sun` DirectionalLight (+/-32 m @ 2048^2 = 3.12 cm/texel on High/Ultra!)
  sun.shadow.mapSize.set(activeNearMapSize, activeNearMapSize);
  sun.shadow.camera.left = -nearHalf;
  sun.shadow.camera.right = nearHalf;
  sun.shadow.camera.top = nearHalf;
  sun.shadow.camera.bottom = -nearHalf;
  sun.shadow.camera.near = 4.0;
  sun.shadow.camera.far = 140.0;
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -0.00009;
  sun.shadow.normalBias = 0.011;
  sun.shadow.radius = 1.45;
  sun.shadow.autoUpdate = true;
  sun.shadow.needsUpdate = true;

  const uNearCenter = uniform(new T.Vector3(0, 0, 0));
  const uBlendInner = uniform(Math.max(4.0, nearHalf - 6.0)); // 26.0 m for nearHalf = 32
  const uBlendOuter = uniform(Math.max(5.0, nearHalf - 0.5)); // 31.5 m for nearHalf = 32

  if (T.REVISION === '187' && TSL.wgslFn) {
    const filter = createCascadeFilter(TSL);
    sun.shadow.filterNode = farLight.shadow.filterNode = filter;
  }
  const nearShadowNode = tslShadow(sun);
  const farShadowNode = tslShadow(farLight);

  // Skip far static-only shadow casters during Cascade 0's dynamic pass because static-cached
  // Cascade 1 (+/-128..148 m, 0.00 ms steady-state!) already casts all static arena & tree shadows cleanly!
  const staticOnlyRoots = staticOnlyShadowRoots.filter(Boolean);
  const origNearUpdateShadow = nearShadowNode.updateShadow.bind(nearShadowNode);
  nearShadowNode.updateShadow = function fastDynamicNearUpdateShadow(frame) {
    if (!this.light?.castShadow || !this.shadowMap || !frame?.renderer?.shadowMap?.enabled) return;
    const prevVis = [];
    for (let i = 0; i < staticOnlyRoots.length; i++) {
      prevVis.push(staticOnlyRoots[i].visible);
      staticOnlyRoots[i].visible = false;
    }
    try {
      return origNearUpdateShadow(frame);
    } finally {
      for (let i = 0; i < staticOnlyRoots.length; i++) {
        staticOnlyRoots[i].visible = prevVis[i];
      }
    }
  };

  // Hide dynamic vehicles & smashable props ONLY during Cascade 1's static-cached shadow render so driving
  // away from spawn NEVER leaves a frozen ghost shadow baked into the static arena shadow map!
  const dynRoots = dynamicShadowRoots.filter(Boolean);
  const origFarUpdateShadow = farShadowNode.updateShadow.bind(farShadowNode);
  farShadowNode.updateShadow = function staticCachedFarUpdateShadow(frame) {
    if (!this.light?.castShadow || !this.shadowMap || !frame?.renderer?.shadowMap?.enabled) return;
    const prevVis = [];
    for (let i = 0; i < dynRoots.length; i++) {
      prevVis.push(dynRoots[i].visible);
      dynRoots[i].visible = false;
    }
    try {
      return origFarUpdateShadow(frame);
    } finally {
      for (let i = 0; i < dynRoots.length; i++) {
        dynRoots[i].visible = prevVis[i];
      }
    }
  };

  let updatesSuspended = false;
  let qualityEnabled = true;
  const uShadowEnabled = uniform(1.0);

  class DualCascadeShadowNode extends T.ShadowBaseNode {
    constructor(light) {
      super(light);
      this.nearShadowNode = nearShadowNode;
      this.farShadowNode = farShadowNode;
      this.farLight = farLight;
      this.uNearCenter = uNearCenter;
      this.nearHalf = nearHalf;
      this.farHalf = farHalf;
    }

    setup(builder) {
      if (builder.renderer.shadowMap.enabled === false) {
        return float(1.0);
      }
      return Fn(() => {
        // Single-instance uniform-flow cascade fusion:
        // Static-cached Cascade 1 (`sFar`, 2048^2, 0.00 ms steady-state!) supplies ALL static arena/tree/truck/barrier
        // shadows seamlessly out to +/-148 m, while Cascade 0 (`sNear`, +/-32 m) renders dynamic cars & hay bales!
        const sNear = this.nearShadowNode;
        const sFar = this.farShadowNode;
        const dx = abs(positionWorld.x.sub(uNearCenter.x));
        const dz = abs(positionWorld.z.sub(uNearCenter.z));
        const maxPlanar = max(dx, dz);
        const fade = smoothstep(uBlendInner, uBlendOuter, maxPlanar);
        const nearCombined = min(sNear, sFar);
        const sOut = mix(nearCombined, sFar, fade);
        const sGeom = mix(float(1.0), sOut, uShadowEnabled);
        if (cloudUniforms) {
          // Direct-sun-only 1:1 cloud shadow transmittance (0.18..1.0) — blue sky ambient stays untouched!
          const sCloud = evalCloudShadowDirect(vec2(positionWorld.x, positionWorld.z), cloudUniforms);
          return sGeom.mul(sCloud);
        }
        return sGeom;
      })();
    }

    updateBefore(frame) {
      if (updatesSuspended || !qualityEnabled) return;
      if (frame.renderer._precompilationState !== null) return;
      if (frame.renderer.shadowMap.enabled === false) return;
      if (!this.light?.castShadow) return;
      // Never re-render shadow maps inside planar reflector/mirror passes (avoids duplicate shadow pass!)
      if (frame.scene?.name && frame.scene.name.includes('[ Reflector ]')) return;
      if (this.nearShadowNode.shadowMap !== null || this.nearShadowNode._initialized !== true) {
        this.nearShadowNode.updateBefore(frame);
      }
      if (farLight.castShadow && (this.farShadowNode.shadowMap !== null || this.farShadowNode._initialized !== true)) {
        this.farShadowNode.updateBefore(frame);
      }
    }

    dispose() {
      this.nearShadowNode.dispose();
      this.farShadowNode.dispose();
      super.dispose();
    }
  }

  const csmNode = new DualCascadeShadowNode(sun);
  sun.shadow.shadowNode = csmNode;

  function syncDynamicBiases(elevDeg) {
    const elevT = clamp01((elevDeg - 6.0) / 34.0);
    const nearTexel = (nearHalf * 2.0) / Math.max(256, activeNearMapSize);
    const lowSunMul = lerp(0.42, 0.24, elevT);
    sun.shadow.bias = lerp(-0.00012, -0.00007, elevT);
    sun.shadow.normalBias = Math.min(0.020, Math.max(0.007, nearTexel * lowSunMul));

    const farTexel = (activeFarHalf * 2.0) / Math.max(256, activeFarMapSize);
    const farLowMul = lerp(0.86, 0.56, elevT);
    farLight.shadow.bias = lerp(-0.00022, -0.00014, elevT);
    farLight.shadow.normalBias = farTexel * farLowMul;
  }

  function applyAdaptiveFarFrustum(elevDeg) {
    const f = computeAdaptiveFarFrustum(elevDeg, farHalf);
    const changed = Math.abs(f.half - activeFarHalf) > 0.25 || Math.abs(f.farPlane - activeFarPlane) > 1.0;
    activeFarHalf = f.half;
    activeFarDist = f.dist;
    activeFarPlane = f.farPlane;
    csmNode.farHalf = activeFarHalf;
    if (changed) {
      farLight.shadow.camera.left = -activeFarHalf;
      farLight.shadow.camera.right = activeFarHalf;
      farLight.shadow.camera.top = activeFarHalf;
      farLight.shadow.camera.bottom = -activeFarHalf;
      farLight.shadow.camera.near = 4.0;
      farLight.shadow.camera.far = activeFarPlane;
      farLight.shadow.camera.updateProjectionMatrix();
    }
    syncDynamicBiases(elevDeg);
    return changed;
  }

  function updateMatricesNow() {
    sun.target.updateMatrixWorld(true);
    sun.updateMatrixWorld(true);
    sun.shadow.camera.updateProjectionMatrix();
    sun.shadow.updateMatrices(sun);
    farLight.target.updateMatrixWorld(true);
    farLight.updateMatrixWorld(true);
    farLight.shadow.camera.updateProjectionMatrix();
    farLight.shadow.updateMatrices(farLight);
  }

  let lastFarDir = null;
  let prevFrameDir = null;
  let lastFarUpdateMs = -1e9;
  let lastDirMotionMs = -1e9;
  const farTarget = new T.Vector3(0, 0, 0);

  // cos(0.35 deg) = 0.99998134, cos(0.08 deg) = 0.99999902, cos(0.02 deg) = 0.99999994
  const COS_SLEW_BAKE_DEG = Math.cos((0.35 * Math.PI) / 180);
  const COS_SETTLE_BAKE_DEG = Math.cos((0.08 * Math.PI) / 180);
  const COS_MOTION_DETECT_DEG = Math.cos((0.02 * Math.PI) / 180);

  function updateCascades(snappedNearTarget, lightDirVec, { forceFarUpdate = false, elevDeg = null, isSlewing = false } = {}) {
    const curElev = Number.isFinite(elevDeg)
      ? elevDeg
      : Math.asin(Math.max(-1, Math.min(1, lightDirVec.y))) * (180 / Math.PI);
    lastElevDeg = curElev;
    syncDynamicBiases(curElev);

    // 1. Update Cascade 0 (Dynamic Hero Frustum, tight depth range centered on snapped focus)
    uNearCenter.value.copy(snappedNearTarget);
    const nearDist = 62.0;
    sun.target.position.copy(snappedNearTarget);
    sun.position.copy(snappedNearTarget).addScaledVector(lightDirVec, nearDist);
    sun.target.updateMatrixWorld(true);
    sun.updateMatrixWorld(true);
    sun.shadow.updateMatrices(sun);

    // 2. Update Cascade 1 (Static-Cached Elevation-Adaptive Full-Arena Frustum):
    //    - During active TOD slew: refresh smoothly at ~4 Hz (250 ms interval) when angle delta > 0.35 deg
    //    - Once slew pauses (>= 300 ms steady): ALWAYS perform a final clean settle bake if delta > 0.08 deg
    //      so Cascade 1 NEVER gets stuck with a permanent 1.79 deg sun offset!
    const nowMs = typeof performance !== 'undefined' ? performance.now() : 0;
    if (prevFrameDir) {
      const frameDot = prevFrameDir[0] * lightDirVec.x + prevFrameDir[1] * lightDirVec.y + prevFrameDir[2] * lightDirVec.z;
      if (isSlewing || frameDot < COS_MOTION_DETECT_DEG) {
        lastDirMotionMs = nowMs;
      }
    } else if (isSlewing) {
      lastDirMotionMs = nowMs;
    }
    prevFrameDir = [lightDirVec.x, lightDirVec.y, lightDirVec.z];

    let needFar = forceFarUpdate || !lastFarDir;
    if (!needFar && lastFarDir) {
      const dotD = lastFarDir[0] * lightDirVec.x + lastFarDir[1] * lightDirVec.y + lastFarDir[2] * lightDirVec.z;
      const sinceBakeMs = nowMs - lastFarUpdateMs;
      const sinceMotionMs = nowMs - lastDirMotionMs;
      if (sinceBakeMs >= 250 && dotD < COS_SLEW_BAKE_DEG) {
        needFar = true;
      } else if (!isSlewing && sinceMotionMs >= 300 && dotD < COS_SETTLE_BAKE_DEG) {
        needFar = true;
      }
    }
    if (needFar) {
      lastFarDir = [lightDirVec.x, lightDirVec.y, lightDirVec.z];
      lastFarUpdateMs = nowMs;
      applyAdaptiveFarFrustum(curElev);
      farLight.target.position.copy(farTarget);
      farLight.position.copy(farTarget).addScaledVector(lightDirVec, activeFarDist);
      farLight.target.updateMatrixWorld(true);
      farLight.updateMatrixWorld(true);
      farLight.shadow.updateMatrices(farLight);
      farLight.shadow.needsUpdate = true;
    }
  }

  function applyQuality(mode, elevDeg = lastElevDeg) {
    const m = String(mode || 'high').toLowerCase();
    const wantOn = m !== 'off';
    const sizeSelected = !!(nearShadowNode.shadowMap || farShadowNode.shadowMap);
    // Cascade 0: 2048^2 on Ultra/High (3.12 cm/texel across +/-32 m), 1024^2 on Medium/Low!
    const wantNearSize = sizeSelected ? activeNearMapSize : (m === 'low' || m === 'medium') ? 1024 : nearMapSize;
    const wantFarSize = sizeSelected ? activeFarMapSize : m === 'low' ? 1024 : mapSize;
    // Choose the allocation once, before the first render. Resizing live depth
    // maps destroys textures still referenced by the fog compute pipeline.
    // Never flip `sun.castShadow = false` after boot (disposes `ShadowDepthTexture` while bind groups reference it in r187!);
    // gate via `qualityEnabled` + `uShadowEnabled` uniform instead -> 0 destroyed-texture errors when toggling Shadows Off/On!
    qualityEnabled = wantOn;
    uShadowEnabled.value = wantOn ? 1.0 : 0.0;
    sun.shadow.autoUpdate = wantOn;
    if (!wantOn) return;
    const sizeChanged = activeNearMapSize !== wantNearSize
      || activeFarMapSize !== wantFarSize
      || sun.shadow.mapSize.width !== wantNearSize
      || farLight.shadow.mapSize.width !== wantFarSize;
    activeNearMapSize = wantNearSize;
    activeFarMapSize = wantFarSize;
    sun.shadow.mapSize.set(wantNearSize, wantNearSize);
    farLight.shadow.mapSize.set(wantFarSize, wantFarSize);

    lastElevDeg = Number.isFinite(elevDeg) ? elevDeg : lastElevDeg;
    applyAdaptiveFarFrustum(lastElevDeg);
    sun.shadow.radius = m === 'low' ? 1.2 : 1.45;
    farLight.shadow.radius = m === 'low' ? 1.5 : 2.1;

    if (sizeChanged) {
      sun.shadow.needsUpdate = true;
      farLight.shadow.needsUpdate = true;
    }
  }

  function invalidateFar() {
    farLight.shadow.needsUpdate = true;
  }

  function setSuspended(s) {
    updatesSuspended = !!s;
  }

  function addStaticOnlyShadowRoot(obj) {
    if (obj && !staticOnlyRoots.includes(obj)) staticOnlyRoots.push(obj);
  }

  function addDynamicShadowRoot(obj) {
    if (obj && !dynRoots.includes(obj)) dynRoots.push(obj);
  }

  return {
    csmNode,
    nearLight: sun,
    farLight,
    nearShadowNode,
    farShadowNode,
    nearHalf,
    get farHalf() { return activeFarHalf; },
    uNearCenter,
    getNearMapSize: () => activeNearMapSize,
    getFarMapSize: () => activeFarMapSize,
    getNearShadowMatrix: () => sun.shadow.matrix,
    getFarShadowMatrix: () => farLight.shadow.matrix,
    getNearLight: () => sun,
    getFarLight: () => farLight,
    updateMatricesNow,
    updateCascades,
    applyQuality,
    invalidateFar,
    setSuspended,
    addStaticOnlyShadowRoot,
    addDynamicShadowRoot,
    dispose() {
      csmNode.dispose();
    },
  };
}
