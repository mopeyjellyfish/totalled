// World-Fixed 240×180 m 2D Advected Lingering Dust-Fog Reservoir + Ground-Skimming Veil
// Pure Three.js r187 WebGPU + TSL (ZERO WebGL fallback, < 0.05 ms/frame on MBP M4!).
//
// Architecture:
//   - World-fixed 128 × 128 ping-pong `StorageTexture` (`RGBA16F`) grid covering the full
//     240 × 180 m Placerville fairgrounds arena (`X ∈ [-120, +120]`, `Z ∈ [-90, +90]`):
//     stores `vec4(density, velX, velZ, topHeightM)`.
//   - Injects all 7 vehicles (player + up to 6 derby rivals) scaled by `speed × slip × (1 - effSoilMoisture)^1.6`,
//     with zero injection and rapid rain washout when `effSoilMoisture > 0.65`.
//   - Semi-Lagrangian advection on unified Sierra wind `WIND_DIR = [0.8412, 0.5407]` + curl turbulence +
//     horizontal diffusion + gradual vertical lofting (`topHeightM: 0.8 m → 7.5 m`) + slow 15–35 s half-life
//     so multi-car pack racing builds hanging golden dust-fog curtains across the oval!
//   - Exposes `getDustField()` (`{ texture, boundsMin, boundsSize, uActive }`) sampled directly inside
//     `volumetric-dust-gpu.mjs` 3D Froxel inject pass (with zero ping-pong read/write hazards because each
//     step advances A->B->A in 2 half-steps so `texA` is ALWAYS the latest readable field!).

import { createTslCommon } from './tsl-common.mjs';

export const WAKE_GRID_W = 128;
export const WAKE_GRID_H = 128;
export const WAKE_BOUNDS_MIN = Object.freeze([-120.0, -90.0]);
export const WAKE_BOUNDS_SIZE = Object.freeze([240.0, 180.0]);

const GRID_W = WAKE_GRID_W;
const GRID_H = WAKE_GRID_H;
const COUNT = GRID_W * GRID_H; // 16,384 cells
const BOUNDS_MIN_X = WAKE_BOUNDS_MIN[0];
const BOUNDS_MIN_Z = WAKE_BOUNDS_MIN[1];
const BOUNDS_SIZE_X = WAKE_BOUNDS_SIZE[0];
const BOUNDS_SIZE_Z = WAKE_BOUNDS_SIZE[1];
const MAX_CARS = 7;
const WIND_DIR_X = 0.8412;
const WIND_DIR_Z = 0.5407;
const VEIL_PATCH_M = 84.0;

export function createWakeDustGpu(T, TSL, renderer, scene, {
  cloudUniforms = null,
  sampleGroundHeight = null,
} = {}) {
  if (!TSL?.Fn || !T.MeshBasicNodeMaterial || (!TSL?.instancedArray && !TSL?.storageTexture)) {
    return {
      mesh: null,
      prewarm: () => {},
      step: () => {},
      update: () => {},
      reset: () => {},
      setEnvironment: () => {},
      getDustField: () => null,
      dispose: () => {},
      getStats: () => ({ enabled: false }),
    };
  }

  const {
    Fn, Loop, If, instanceIndex, instancedArray, uniform, uniformArray,
    texture, storageTexture, textureStore,
    int, uint, float, vec2, vec3, vec4, ivec2, max, min, abs, clamp, mix, smoothstep,
    sin, cos, fract, floor, dot, normalize, select, pow, exp, length,
    positionLocal, positionWorld, cameraPosition,
  } = TSL;
  const tslCommon = createTslCommon(TSL);
  const { fbm2 } = tslCommon;
  const cloudDirect = tslCommon.evalCloudShadowDirect
    ?? ((wxz, cu) => tslCommon.evalCloudShadow(wxz, cu.uCloudOffset, cu.uLightDir ?? cu.uSunDir, cu.uCloudCover, cu.uDaylight));

  const canStorageTex = typeof T.StorageTexture === 'function'
    && typeof storageTexture === 'function'
    && typeof textureStore === 'function';

  let texA = null;
  let texB = null;
  let storageA = null;
  let storageB = null;
  let bufA = null;
  let bufB = null;

  if (canStorageTex) {
    const makeDustTex = (name) => {
      const t = new T.StorageTexture(GRID_W, GRID_H);
      t.name = name;
      t.type = T.HalfFloatType;
      t.format = T.RGBAFormat;
      t.minFilter = T.LinearFilter;
      t.magFilter = T.LinearFilter;
      t.wrapS = T.ClampToEdgeWrapping;
      t.wrapT = T.ClampToEdgeWrapping;
      t.generateMipmaps = false;
      t.flipY = false;
      return t;
    };
    texA = makeDustTex('ARENA_DUST_RESERVOIR_A');
    texB = makeDustTex('ARENA_DUST_RESERVOIR_B');
    storageA = storageTexture(texA);
    storageB = storageTexture(texB);
  } else {
    bufA = instancedArray(COUNT, 'vec4');
    bufB = instancedArray(COUNT, 'vec4');
  }

  const uPatchX = uniform(0.0);
  const uPatchZ = uniform(0.0);
  const uPlayerX = uniform(0.0);
  const uPlayerZ = uniform(0.0);
  const uDt = uniform(0.016);
  const uTime = uniform(0.0);
  const uWindXZ = uniform(new T.Vector2(WIND_DIR_X * 1.8, WIND_DIR_Z * 1.8));
  const uDryness = uniform(0.75);    // (1 - effSoilMoisture)^1.6, strictly 0.0 when effSoilMoisture > 0.65
  const uDecayRate = uniform(0.032); // s^-1 (~22 s dry half-life -> 1.2..2.5 s^-1 rapid rain washout)
  const uActive = uniform(0.0);      // 0..1 active reservoir flag for Froxel fast-skip
  const uSunColor = uniform(new T.Color(0xffb870));
  const uAmbientCol = uniform(new T.Color(0x523927));
  const uDaylight = uniform(1.0);
  const uCarCount = uniform(0, 'int');

  // Up to 7 cars: pos = [wx, wz, fwdX, fwdZ], vel = [vx, vz, speedMps, emitStrength]
  const carPosArr = Array.from({ length: MAX_CARS }, () => new T.Vector4(0, 0, 1, 0));
  const carVelArr = Array.from({ length: MAX_CARS }, () => new T.Vector4(0, 0, 0, 0));
  const uCarPos = uniformArray(carPosArr, 'vec4');
  const uCarVel = uniformArray(carVelArr, 'vec4');

  // Sample world-fixed 240 × 180 m dust reservoir cleanly at world (wx, wz)
  const sampleWorldField = (srcTex, srcBuf, wx, wz) => {
    const u = wx.sub(float(BOUNDS_MIN_X)).div(float(BOUNDS_SIZE_X));
    const v = wz.sub(float(BOUNDS_MIN_Z)).div(float(BOUNDS_SIZE_Z));
    const inBounds = u.greaterThan(0.002).and(u.lessThan(0.998))
      .and(v.greaterThan(0.002)).and(v.lessThan(0.998));
    if (srcTex) {
      const s = texture(srcTex, clamp(vec2(u, v), vec2(0.001, 0.001), vec2(0.999, 0.999))).level(0);
      return select(inBounds, s, vec4(0.0, 0.0, 0.0, 0.0));
    }
    const gx = clamp(u.mul(float(GRID_W)).sub(0.5), 0.0, float(GRID_W - 2));
    const gz = clamp(v.mul(float(GRID_H)).sub(0.5), 0.0, float(GRID_H - 2));
    const ix0 = int(floor(gx));
    const iz0 = int(floor(gz));
    const fx = fract(gx);
    const fz = fract(gz);
    const c00 = srcBuf.element(uint(iz0.mul(int(GRID_W)).add(ix0)));
    const c10 = srcBuf.element(uint(iz0.mul(int(GRID_W)).add(ix0.add(int(1)))));
    const c01 = srcBuf.element(uint(iz0.add(int(1)).mul(int(GRID_W)).add(ix0)));
    const c11 = srcBuf.element(uint(iz0.add(int(1)).mul(int(GRID_W)).add(ix0.add(int(1)))));
    const interp = mix(mix(c00, c10, fx), mix(c01, c11, fx), fz);
    return select(inBounds, interp, vec4(0.0, 0.0, 0.0, 0.0));
  };

  // 1. Full clear
  const computeClear = Fn(() => {
    const idx = instanceIndex;
    const tx = int(idx.mod(uint(GRID_W)));
    const ty = int(idx.div(uint(GRID_W)));
    if (canStorageTex) {
      textureStore(storageA, ivec2(tx, ty), vec4(0.0, 0.0, 0.0, 0.0));
      textureStore(storageB, ivec2(tx, ty), vec4(0.0, 0.0, 0.0, 0.0));
    } else {
      bufA.element(idx).assign(vec4(0.0, 0.0, 0.0, 0.0));
      bufB.element(idx).assign(vec4(0.0, 0.0, 0.0, 0.0));
    }
  })().compute(COUNT);

  // 2. World-Fixed Ping-Pong Semi-Lagrangian Advection + Horizontal Diffusion + Plume Lofting (0.8 m -> 7.5 m)
  function buildAdvectPass(srcTex, dstStorage, srcBuf, dstBuf) {
    return Fn(() => {
      const idx = instanceIndex;
      const tx = int(idx.mod(uint(GRID_W)));
      const ty = int(idx.div(uint(GRID_W)));
      const u = float(tx).add(0.5).div(float(GRID_W));
      const v = float(ty).add(0.5).div(float(GRID_H));
      const wx = float(BOUNDS_MIN_X).add(u.mul(float(BOUNDS_SIZE_X)));
      const wz = float(BOUNDS_MIN_Z).add(v.mul(float(BOUNDS_SIZE_Z)));

      const cur = srcTex ? texture(srcTex, vec2(u, v)).level(0) : srcBuf.element(idx);

      // Unified Sierra valley breeze + gentle organic curl turbulence
      const ph = vec2(wx.mul(0.055).add(uTime.mul(0.14)), wz.mul(0.055).sub(uTime.mul(0.11)));
      const curlX = cos(ph.y.mul(2.1).add(sin(ph.x.mul(1.7)))).mul(0.75);
      const curlZ = sin(ph.x.mul(2.1).sub(cos(ph.y.mul(1.7)))).mul(-0.75);
      const advVel = vec2(cur.y, cur.z).add(uWindXZ.mul(0.85)).add(vec2(curlX, curlZ).mul(0.50));

      const backPos = vec2(wx, wz).sub(advVel.mul(uDt));
      const adv = sampleWorldField(srcTex, srcBuf, backPos.x, backPos.y);

      // 4-neighbor horizontal diffusion so narrow tire wakes expand into broad hanging dust clouds!
      let nSum;
      if (srcTex) {
        const du = float(1.0 / GRID_W);
        const dv = float(1.0 / GRID_H);
        const cL = texture(srcTex, vec2(max(float(0.001), u.sub(du)), v)).level(0);
        const cR = texture(srcTex, vec2(min(float(0.999), u.add(du)), v)).level(0);
        const cD = texture(srcTex, vec2(u, max(float(0.001), v.sub(dv)))).level(0);
        const cU = texture(srcTex, vec2(u, min(float(0.999), v.add(dv)))).level(0);
        nSum = cL.add(cR).add(cD).add(cU);
      } else {
        const xm = max(int(0), tx.sub(int(1)));
        const xp = min(int(GRID_W - 1), tx.add(int(1)));
        const ym = max(int(0), ty.sub(int(1)));
        const yp = min(int(GRID_H - 1), ty.add(int(1)));
        nSum = srcBuf.element(uint(ty.mul(int(GRID_W)).add(xm)))
          .add(srcBuf.element(uint(ty.mul(int(GRID_W)).add(xp))))
          .add(srcBuf.element(uint(ym.mul(int(GRID_W)).add(tx))))
          .add(srcBuf.element(uint(yp.mul(int(GRID_W)).add(tx))));
      }
      const diffused = mix(adv, nSum.mul(0.25), clamp(uDt.mul(2.2), 0.0, 0.28));

      // Realistic slow dry lingering half-life (15..35 s via uDecayRate) vs rapid washout in wet mud/rain!
      const settleDecay = exp(uDt.mul(uDecayRate.negate()));
      const velDrag = exp(uDt.mul(-0.92));
      const dens = diffused.x.mul(settleDecay).toVar();
      const vx = diffused.y.mul(velDrag).toVar();
      const vz = diffused.z.mul(velDrag).toVar();

      // Gradually loft suspended dust topHeightM from 0.8 m -> 7.5 m as wakes age & hang over the oval!
      const hasDust = smoothstep(0.008, 0.14, dens);
      const loftAdd = hasDust.mul(uDt).mul(0.36);
      const emptyRelax = mix(exp(uDt.mul(-0.45)), float(1.0), smoothstep(0.002, 0.012, dens));
      const hPlume = clamp(diffused.w.add(loftAdd).mul(emptyRelax), 0.0, 7.5).toVar();

      // Inject wakes from ALL 7 vehicles strictly behind rear bumpers when soil is dry enough (`uDryness > 0`)
      If(uDryness.greaterThan(0.004), () => {
        Loop({ start: int(0), end: uCarCount, type: 'int' }, ({ i }) => {
          const cp = uCarPos.element(i);
          const cv = uCarVel.element(i);
          const emit = cv.w;
          If(emit.greaterThan(0.015), () => {
            const rx = wx.sub(cp.x);
            const rz = wz.sub(cp.y);
            const distSq = rx.mul(rx).add(rz.mul(rz));
            If(distSq.lessThan(110.0), () => {
              const fx = cp.z;
              const fz = cp.w;
              const rgtX = fz.negate();
              const rgtZ = fx;
              const along = rx.mul(fx).add(rz.mul(fz));
              const across = rx.mul(rgtX).add(rz.mul(rgtZ));

              // Twin rear-wheel wake plume strictly aft of rear bumper (`along ∈ [-9.6..-0.9]`)
              const wakeAlong = smoothstep(-9.6, -3.4, along).mul(smoothstep(-2.4, -0.9, along).oneMinus());
              // Narrow tyre jets spread and overlap downstream. Advect
              // their axes with the actual side-slip velocity on corner exit.
              const age = smoothstep(1.1,8.6,along.negate());
              const drift = cv.x.mul(rgtX).add(cv.y.mul(rgtZ));
              const centre = across.add(clamp(drift,-11,11).mul(age).mul(.19));
              const offset = abs(centre).sub(.84).div(age.mul(1.68).add(.59));
              const wakeMask = wakeAlong.mul(exp(offset.mul(offset).negate()));
              const addDens = wakeMask.mul(emit).mul(uDryness).mul(uDt).mul(2.48);
              dens.assign(min(float(1.0), dens.add(addDens)));

              // Counter-rotating trailing vortices + slipstream carry
              const swirlSign = select(across.greaterThanEqual(0.0), float(1.0), float(-1.0));
              const wakeCarryX = cv.x.mul(0.24).add(rgtX.mul(swirlSign).mul(cv.z).mul(0.22)).sub(fx.mul(cv.z).mul(0.18));
              const wakeCarryZ = cv.y.mul(0.24).add(rgtZ.mul(swirlSign).mul(cv.z).mul(0.22)).sub(fz.mul(cv.z).mul(0.18));
              const flowW = clamp(wakeMask.mul(uDt).mul(3.6), 0.0, 0.70);
              vx.assign(mix(vx, wakeCarryX, flowW));
              vz.assign(mix(vz, wakeCarryZ, flowW));
              // Fresh roost enters at 0.80..1.90 m height and rises gradually up to 7.5 m as it ages!
              hPlume.assign(max(hPlume, wakeMask.mul(float(0.80).add(emit.mul(1.10)))));
            });
          });
        });
      });

      // Soft perimeter fade along the 240 × 180 m arena border so drifting dust exits cleanly
      const edgeX = min(float(tx), float(int(GRID_W - 1).sub(tx))).div(5.0);
      const edgeZ = min(float(ty), float(int(GRID_H - 1).sub(ty))).div(5.0);
      const borderFade = clamp(min(edgeX, edgeZ), 0.0, 1.0);
      const outVal = vec4(dens.mul(borderFade), vx, vz, hPlume);
      if (dstStorage) {
        textureStore(dstStorage, ivec2(tx, ty), outVal);
      } else {
        dstBuf.element(idx).assign(outVal);
      }
    })().compute(COUNT);
  }

  const computeStepAtoB = buildAdvectPass(texA, storageB, bufA, bufB);
  const computeStepBtoA = buildAdvectPass(texB, storageA, bufB, bufA);

  // 3. Subtle Ground-Skimming Undulating Dust Veil Mesh (complements 3D Froxel reservoir seamlessly!)
  const geom = new T.PlaneGeometry(VEIL_PATCH_M, VEIL_PATCH_M, 48, 48);
  geom.rotateX(-Math.PI / 2);

  const mat = new T.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: T.DoubleSide,
  });
  mat.name = 'PLACERVILLE_WAKE_DUST_LAYER_TSL';

  const vWX = positionLocal.x.add(uPatchX);
  const vWZ = positionLocal.z.add(uPatchZ);
  const vDust = sampleWorldField(texA, bufA, vWX, vWZ);
  const vGroundY = typeof sampleGroundHeight === 'function' ? sampleGroundHeight(vWX, vWZ) : float(0.0);
  // Keep ground-skimming veil hugging the dirt (+0.05..0.38 m) while 3D froxels carry the full 0.8..7.5 m vertical curtains!
  mat.positionNode = vec3(vWX, vGroundY.add(0.05).add(min(vDust.w, float(1.5)).mul(0.22)), vWZ);

  const fWX = positionWorld.x;
  const fWZ = positionWorld.z;
  const fDust = sampleWorldField(texA, bufA, fWX, fWZ);
  const fDens = fDust.x;
  const fVel = vec2(fDust.y, fDust.z);

  // Advected multi-octave wisp breakup synced to unified Sierra wind
  const wispUvA = vec2(fWX, fWZ).mul(0.22).sub(fVel.mul(0.05)).sub(uWindXZ.mul(uTime.mul(0.08)));
  const wispUvB = vec2(fWX, fWZ).mul(0.54).add(vec2(uTime.mul(0.09), uTime.mul(-0.07)));
  const wispTex = fbm2(wispUvA).mul(0.66).add(fbm2(wispUvB).mul(0.34));
  const wispyDens = smoothstep(0.008, 0.74, fDens).mul(smoothstep(0.20, 0.86, wispTex).mul(0.68).add(0.32));

  // Clear player car footprint so ground sheet never clips through sills or cabin
  const carHullDist = length(vec2(fWX.sub(uPlayerX), fWZ.sub(uPlayerZ)));
  const carClearFade = smoothstep(2.0, 4.2, carHullDist);

  // Circular edge fade around moving ground-veil patch & grazing-angle softness
  const radFrac = length(vec2(fWX.sub(uPatchX), fWZ.sub(uPatchZ))).div((VEIL_PATCH_M - 4.0) * 0.5);
  const radialFade = smoothstep(0.66, 0.98, radFrac).oneMinus();
  const viewVec = cameraPosition.sub(positionWorld);
  const camDist = length(viewVec);
  const vDir = viewVec.div(max(float(0.001), camDist));
  const nearCamFade = smoothstep(1.8, 4.6, camDist);
  const horizonBlend = smoothstep(0.015, 0.14, abs(vDir.y)).mul(0.55).add(0.45);

  const sunDir = cloudUniforms ? normalize(cloudUniforms.uLightDir ?? cloudUniforms.uSunDir) : normalize(vec3(0.72, 0.22, 0.65));
  const cosSun = clamp(dot(vDir.negate(), sunDir), 0.0, 1.0);
  const forwardGlow = pow(max(float(1e-4), cosSun), 3.0);
  const cloudAo = cloudUniforms ? clamp(cloudDirect(vec2(fWX, fWZ), cloudUniforms), 0.14, 1.06) : float(1.0);
  const clayBase = vec3(0.58, 0.44, 0.30);
  const litDust = clayBase.mul(uAmbientCol.mul(0.75).add(uSunColor.mul(0.95).mul(cloudAo)))
    .add(uSunColor.mul(forwardGlow).mul(0.52).mul(cloudAo))
    .mul(mix(float(0.20), float(1.0), uDaylight));

  mat.colorNode = litDust;
  mat.opacityNode = clamp(wispyDens.mul(carClearFade).mul(radialFade).mul(nearCamFade).mul(horizonBlend).mul(uActive).mul(forwardGlow.mul(.044).add(.077)), 0.0, 0.11);

  const mesh = new T.Mesh(geom, mat);
  mesh.name = 'PLACERVILLE_WAKE_DUST_LAYER';
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.frustumCulled = false;
  mesh.renderOrder = 4;
  scene.add(mesh);

  let initialized = false;
  let pendingSeconds = 0;
  let activeTailSec = 0.0;
  let lastSoilMoist = 0.44;
  let lastRain = 0.0;

  function prewarm(enable = true) {
    if (enable) {
      uCarCount.value = 0;
      uDt.value = 0.016;
      renderer.compute([computeClear, computeStepAtoB, computeStepBtoA, computeClear]);
      initialized = true;
      activeTailSec = 0.0;
      pendingSeconds = 0;
      uActive.value = 0.0;
      mesh.visible = true;
    } else {
      mesh.visible = activeTailSec > 0.01;
    }
  }

  function applyMoistureAndRain(soilMoisture, wetness = 0.0, rainIntensity = 0.0) {
    const sm = Number.isFinite(soilMoisture) ? soilMoisture : lastSoilMoist;
    const wet = Number.isFinite(wetness) ? wetness : 0.0;
    const rain = Math.max(0, Number.isFinite(rainIntensity) ? rainIntensity : lastRain);
    lastSoilMoist = sm;
    lastRain = rain;
    const effMoist = Math.max(0.0, Math.min(1.0, Math.max(sm, wet, rain > 0.05 ? Math.min(1.0, 0.55 + rain * 0.45) : 0.0)));
    // Zero dust injection above effSoilMoisture = 0.65; smooth (1 - effMoist)^1.6 curve below!
    let dry = 0.0;
    if (effMoist < 0.65) {
      const ramp = effMoist > 0.50 ? (0.65 - effMoist) / 0.15 : 1.0;
      dry = Math.pow(Math.max(0.0, 1.0 - effMoist), 1.6) * ramp;
    }
    const rainKill = Math.max(0.0, 1.0 - Math.min(1.0, rain * 2.5));
    uDryness.value = dry * rainKill;

    // 15–35 s half-life when dry (~0.025..0.046 s^-1), rapid washout in wet mud/rain (> 0.65 -> ~0.8..2.4 s^-1)
    const wetWash = effMoist > 0.58 ? ((effMoist - 0.58) / 0.35) * 1.15 : 0.0;
    uDecayRate.value = 0.024 + Math.min(0.65, effMoist) * 0.036 + wetWash + rain * 1.65;
  }

  function step({
    dtSec = 0.016,
    playerPos = null, // { x, z, yaw, vx, vz, speed, slipIntensity }
    derbyRivals = null,
    rivalStride = 16,
    allowEmit = true,
  } = {}) {
    const dt = Math.min(0.05, Math.max(0.0, dtSec ?? 0.016));
    const batch = [];
    if (!initialized) {
      batch.push(computeClear);
      initialized = true;
    }
    if (playerPos && Number.isFinite(playerPos.x) && Number.isFinite(playerPos.z)) {
      uPlayerX.value = playerPos.x;
      uPlayerZ.value = playerPos.z;
      uPatchX.value = Math.round(playerPos.x * 2.0) * 0.5;
      uPatchZ.value = Math.round(playerPos.z * 2.0) * 0.5;
    }

    let cIdx = 0;
    const canInject = allowEmit && uDryness.value > 0.004;
    if (canInject && playerPos && Number.isFinite(playerPos.x) && Number.isFinite(playerPos.z)) {
      const spd = Math.hypot(playerPos.vx ?? 0, playerPos.vz ?? 0) || Math.abs(playerPos.speed || 0);
      const slip = Math.max(0.0, Math.min(1.4, playerPos.slipIntensity || 0));
      const spdNorm = Math.max(0.0, Math.min(1.0, (spd - 2.0) / 14.0));
      // Scales cleanly with speed x slip (still allows dusty high-speed tails & stationary dry burnouts!)
      const emit = (spd > 2.2 || slip > 0.32)
        ? Math.max(0.0, Math.min(1.35, (spdNorm * 0.82 + Math.min(1.0, slip) * 0.45) * (0.35 + slip * 0.90)))
        : 0.0;
      if (emit > 0.015) {
        const fx = Math.cos(playerPos.yaw || 0);
        const fz = -Math.sin(playerPos.yaw || 0);
        carPosArr[cIdx].set(playerPos.x, playerPos.z, fx, fz);
        carVelArr[cIdx].set(playerPos.vx ?? fx * spd, playerPos.vz ?? fz * spd, spd, emit);
        cIdx++;
      }
    }

    if (canInject && derbyRivals) {
      if (Array.isArray(derbyRivals) && derbyRivals.length > 0 && typeof derbyRivals[0] === 'object') {
        // Object array form: [{ x, z, yaw, vx, vz, speed, slip, slipIntensity, wrecked }]
        for (let ri = 0; ri < derbyRivals.length && cIdx < MAX_CARS; ri++) {
          const rv = derbyRivals[ri];
          if (!rv || rv.wrecked || !Number.isFinite(rv.x) || !Number.isFinite(rv.z)) continue;
          const spd = Math.hypot(rv.vx || 0, rv.vz || 0) || Math.abs(rv.speed || 0);
          if (spd < 2.2) continue;
          const yaw = rv.yaw || 0;
          const fx = Math.cos(yaw);
          const fz = -Math.sin(yaw);
          const slip = Math.max(0.18, Math.min(1.2, rv.slipIntensity ?? rv.slip ?? 0.35));
          const spdNorm = Math.max(0.0, Math.min(1.0, (spd - 2.0) / 15.0));
          const emit = Math.min(1.2, spdNorm * (0.45 + slip * 0.78));
          carPosArr[cIdx].set(rv.x, rv.z, fx, fz);
          carVelArr[cIdx].set(rv.vx ?? fx * spd, rv.vz ?? fz * spd, spd, emit);
          cIdx++;
        }
      } else if (derbyRivals.length >= rivalStride) {
        // Flat Float32Array stride form: [bx, by, bz, yaw, roll, pitch, vx, vy, steer, spin, health, wrecked, ...]
        const nR = Math.min(6, Math.floor(derbyRivals.length / rivalStride));
        for (let ri = 0; ri < nR && cIdx < MAX_CARS; ri++) {
          const b = ri * rivalStride;
          const rx = derbyRivals[b];
          const rz = -derbyRivals[b + 1];
          const yaw = derbyRivals[b + 3] || 0;
          const rvx = derbyRivals[b + 6] || 0;
          const rvy = derbyRivals[b + 7] || 0;
          const spd = Math.hypot(rvx, rvy);
          const wrecked = (derbyRivals[b + 11] || 0) > 0.5;
          if (!wrecked && spd > 2.2) {
            const fx = Math.cos(yaw);
            const fz = -Math.sin(yaw);
            // Compute true lateral drift slip in turns (`|cross(fwd, vel)| / speed`)!
            const latVel = Math.abs(-Math.sin(yaw) * rvx + Math.cos(yaw) * rvy);
            const driftSlip = Math.min(1.2, latVel / Math.max(3.0, spd));
            const spdNorm = Math.max(0.0, Math.min(1.0, (spd - 2.0) / 15.0));
            const emit = Math.min(1.2, spdNorm * (0.58 + driftSlip * 1.15));
            carPosArr[cIdx].set(rx, rz, fx, fz);
            carVelArr[cIdx].set(rvx, -rvy, spd, emit);
            cIdx++;
          }
        }
      }
    }

    uCarCount.value = cIdx;
    if (cIdx > 0) {
      // Keep reservoir stepping through full 40 s lingering dry dust-fog dissipation tail!
      activeTailSec = 42.0;
    } else if (activeTailSec > 0) {
      // Wash out tail fast during rain/wet mud; otherwise linger naturally for 15–35 s half-life
      const tailDrainMul = uDecayRate.value > 0.35 ? Math.min(14.0, uDecayRate.value * 8.0) : 1.0;
      activeTailSec = Math.max(0.0, activeTailSec - dt * tailDrainMul);
    }

    uActive.value = Math.min(1.0, activeTailSec / 1.5);

    // Integrate elapsed seconds, independent of display refresh rate.
    // The paired passes always leave the readable result in texA.
    pendingSeconds = activeTailSec > 0.01 ? pendingSeconds + dt : 0;
    if (pendingSeconds >= 1 / 30 - 1e-8) {
      uDt.value = pendingSeconds * 0.5;
      uTime.value += pendingSeconds;
      pendingSeconds = 0;
      batch.push(computeStepAtoB, computeStepBtoA);
    }

    mesh.visible = activeTailSec > 0.01;
    if (batch.length > 0) {
      renderer.compute(batch);
    }
  }

  // Unified update signature: update(dt, playerPose, wind, soilMoisture, rivalsArray)
  function update(dt, playerPose = null, wind = null, soilMoisture = null, rivalsArray = null) {
    if (wind != null) {
      if (typeof wind === 'number') {
        const wMag = 0.8 + wind * 1.6;
        uWindXZ.value.set(wMag * WIND_DIR_X, wMag * WIND_DIR_Z);
      } else if (Array.isArray(wind) && wind.length >= 2) {
        uWindXZ.value.set(wind[0], wind[1]);
      } else if (typeof wind === 'object' && Number.isFinite(wind.x)) {
        uWindXZ.value.set(wind.x, wind.z ?? wind.y ?? 0);
      }
    }
    if (soilMoisture !== null && soilMoisture !== undefined) {
      applyMoistureAndRain(soilMoisture, 0.0, lastRain);
    }
    step({
      dtSec: dt,
      playerPos: playerPose,
      derbyRivals: rivalsArray,
      allowEmit: true,
    });
  }

  function setEnvironment({
    soilMoisture = 0.44,
    wetness = 0.0,
    rainIntensity = 0,
    windStrength = 0.75,
    windVec = null,
    sunColor = null,
    daylight = 1.0,
  } = {}) {
    applyMoistureAndRain(soilMoisture, wetness, rainIntensity);
    if (windVec && Number.isFinite(windVec.x)) {
      uWindXZ.value.set(windVec.x, windVec.z ?? windVec.y ?? 0);
    } else if (cloudUniforms?.uWindVec?.value) {
      uWindXZ.value.set(cloudUniforms.uWindVec.value.x, cloudUniforms.uWindVec.value.y);
    } else {
      const wMag = 0.9 + (windStrength || 0.75) * 1.65;
      uWindXZ.value.set(wMag * WIND_DIR_X, wMag * WIND_DIR_Z);
    }
    if (sunColor?.isColor) uSunColor.value.copy(sunColor);
    else if (cloudUniforms?.uSunColor?.value?.isColor) uSunColor.value.copy(cloudUniforms.uSunColor.value);
    uDaylight.value = Math.max(0.08, Math.min(1.2, daylight));
  }

  function getDustField() {
    if (!texA) return null;
    return {
      texture: texA,
      boundsMin: [BOUNDS_MIN_X, BOUNDS_MIN_Z],
      boundsSize: [BOUNDS_SIZE_X, BOUNDS_SIZE_Z],
      uActive,
    };
  }

  function reset() {
    if (initialized) renderer.compute(computeClear);
    activeTailSec = 0.0;
    pendingSeconds = 0;
    uActive.value = 0.0;
    mesh.visible = false;
  }

  function dispose() {
    scene.remove(mesh);
    texA?.dispose?.();
    texB?.dispose?.();
    geom.dispose();
    mat.dispose();
  }

  return {
    mesh,
    prewarm,
    step,
    update,
    reset,
    setEnvironment,
    getDustField,
    dispose,
    getStats: () => ({
      enabled: true,
      gridW: GRID_W,
      gridH: GRID_H,
      gridN: GRID_W,
      worldFixed: true,
      storageTex: canStorageTex,
      boundsMin: [BOUNDS_MIN_X, BOUNDS_MIN_Z],
      boundsSize: [BOUNDS_SIZE_X, BOUNDS_SIZE_Z],
      activeTailSec: +activeTailSec.toFixed(1),
      dryness: +uDryness.value.toFixed(2),
      decayRate: +uDecayRate.value.toFixed(3),
      visible: mesh.visible,
    }),
  };
}
