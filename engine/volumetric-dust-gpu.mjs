// Pure Three.js r187 WebGPU + TSL 112×63×40 `Storage3DTexture` 3D Froxel Compute Volumetrics!
// (Frostbite / Unreal / RAGE architecture — ZERO broken `VolumeNodeMaterial`, ZERO unshadowed rim lights!)
//
// Pipeline (runs at 60 Hz in WebGPU compute shaders with motion-clamped temporal EMA):
//   Pass 1 (Inject + Dual-Cascade Shadow + 1:1 Cloud Shadow + World Dust Reservoir, 112×63×40 = 282,240 voxels):
//     - Reconstructs world position of each exponentially-spaced frustum voxel (0.8 m .. 220 m) with IGN Z-jitter
//     - Evaluates California Sierra valley mist (treeline-reaching 32..72 m envelope) + soil-moisture-coupled
//       haze tint (warm dry clay -> cool damp valley mist in rain) + 7 live car-roost trailing wakes
//     - Samples the persistent world-fixed 240×180 m arena dust-fog reservoir (`wake-dust-gpu.mjs`) directly
//       for lingering sunlit golden dust-fog curtains with backlit extinction cores!
//     - Samples BOTH Cascade 0 (dynamic cars/hay bales) AND Cascade 1 (static pines, grandstands, Flagman Tower,
//       gantry) combined via `min(nearVis, farVis)` with WebGPU-correct top-left Y-flipped `textureLoad`!
//     - Modulates direct sunlight 1:1 by overhead cloud shadows (`evalCloudShadowDirect`)
//     - Evaluates Henyey-Greenstein phase (g = 0.72) + motion-clamped temporal reprojection EMA
//   Pass 2 (Front-to-Back Analytical Slab Integration, 112×63 columns × 40 slices):
//     - Integrates exact Beer-Lambert transmittance `exp(-sigma_t * dz)` and in-scattering into `texIntegrated` (RGBA16F)
//     - Sampled in 1 hardware trilinear `texture3D(texIntegrated, vec3(uv, sliceW))` lookup in `post-pipeline.mjs`!
//   Plus dusk/night-gated stadium floodlight mist cones/halos (`elevDeg < 3.5 deg`) and `#88` headlamp cones.

import { createTslCommon } from './tsl-common.mjs';

export const VOLUMETRIC_LAYER = 10;
export const FROXEL_W = 112;
export const FROXEL_H = 63;
export const FROXEL_D = 40;
export const FROXEL_Z_NEAR = 0.8;
export const FROXEL_Z_FAR = 220.0;

const WIND_DIR_X = 0.8412;
const WIND_DIR_Z = 0.5407;

function smoothstepJS(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

export function createVolumetricAtmosphere(T, TSL, scene, {
  renderer = null,
  sun = null,
  shadowCascades = null,
  floodlightAnchors = [],
  cloudUniforms = null,
  dustField = null,
} = {}) {
  const {
    Fn, If, Loop, float, int, uint, vec2, vec3, vec4, ivec2, ivec3,
    uniform, uniformArray, uv, instanceIndex,
    positionWorld, normalWorld, cameraPosition,
    texture, storageTexture3D, textureStore, texture3D, texture3DLoad, textureLoad,
    sin, cos, fract, floor, dot, normalize, clamp, mix, smoothstep, pow, exp, log, abs, max, min, length, select,
  } = TSL;

  const tslCommon = createTslCommon(TSL);
  const cloudDirect = tslCommon.evalCloudShadowDirect
    ?? ((wxz, cu) => tslCommon.evalCloudShadow(wxz, cu.uCloudOffset, cu.uLightDir ?? cu.uSunDir, cu.uCloudCover, cu.uDaylight));

  let activeCloudUniforms = cloudUniforms || null;
  let activeDustField = dustField || null;

  const uTime = uniform(0.0);
  const showers = new T.DataTexture(new Uint8Array(24 * 12 * 4), 24, 12, T.RGBAFormat);
  showers.minFilter = showers.magFilter = T.LinearFilter;
  showers.needsUpdate = true;
  const uHasShowers = uniform(0);
  const uDrift = uniform(new T.Vector2(0, 0));
  const uFrameIdx = uniform(0.0);
  const uDustDensity = uniform(0.0085);
  const uVolScatterGain = uniform(0.0); // Stays 0 until first Froxel compute integration fills texIntegrated!
  const uDryDustGain = uniform(0.85);   // Scales dry clay roost & dust reservoir (0.0 in soaked wet mud/rain!)
  const uAmbientScatter = uniform(new T.Color(0.26, 0.21, 0.16));
  const uDustTint = uniform(new T.Color(1.0, 0.72, 0.42));
  const uSunDir = uniform(new T.Vector3(0.83, 0.22, -0.50).normalize());
  const uSunColor = uniform(new T.Color(1.0, 0.66, 0.36));
  const uSunIntensity = uniform(4.2);
  const uCamPos = uniform(new T.Vector3(0, 3, 35));
  const uCamFwd = uniform(new T.Vector3(1, 0, 0));
  const uInvViewProj = uniform(new T.Matrix4());
  const uPrevViewProj = uniform(new T.Matrix4());
  const uHasHistory = uniform(0.0);
  const uNearShadowMat = uniform(new T.Matrix4());
  const uFarShadowMat = uniform(new T.Matrix4());
  const uNearShadowCenter = uniform(new T.Vector3(0, 0, 0));
  const uNearShadowHalf = uniform(shadowCascades?.nearHalf ?? 19.0);
  const uNearMapSize = uniform(2048.0);
  const uFarMapSize = uniform(2048.0);
  const uShadowsOn = uniform(1.0);
  const uFloodConeGain = uniform(0.0);
  const uHeadlampConeGain = uniform(0.0);

  // 7 live car-roost ellipsoid extinction emitters:
  //   uRoostPos[i] = vec4(worldX, worldY, worldZ, radiusM)
  //   uRoostDir[i] = vec4(trailDirX, trailDirY, trailDirZ, sigmaT)
  const MAX_ROOSTS = 7;
  const roostPosArr = Array.from({ length: MAX_ROOSTS }, () => new T.Vector4(0, -100, 0, 2.5));
  const roostDirArr = Array.from({ length: MAX_ROOSTS }, () => new T.Vector4(-1, 0, 0, 0.0));
  const uRoostPos = uniformArray(roostPosArr, 'vec4');
  const uRoostDir = uniformArray(roostDirArr, 'vec4');

  const root = new T.Group();
  root.name = 'VOLUMETRIC_ATMOSPHERE_GROUP';

  // ---------------------------------------------------------------------------
  // 1. Native WebGPU 112×63×40 `Storage3DTexture` 3D Froxel Compute Grid
  // ---------------------------------------------------------------------------
  const canFroxel = !!renderer && typeof T.Storage3DTexture === 'function' && typeof storageTexture3D === 'function';
  let texScatterA = null;
  let texScatterB = null;
  let texIntegrated = null;
  let froxelBuilt = false;
  let froxelWithShadows = false;
  let boundNearDepthTex = null;
  let boundFarDepthTex = null;
  let boundCloudUniforms = null;
  let boundDustFieldTex = null;
  let computeInjectA = null; // reads B, writes A
  let computeInjectB = null; // reads A, writes B
  let computeIntegrateA = null; // reads A, writes Integrated
  let computeIntegrateB = null; // reads B, writes Integrated
  let pingIdx = 0;

  if (canFroxel) {
    const makeFroxelTex = (name) => {
      const t = new T.Storage3DTexture(FROXEL_W, FROXEL_H, FROXEL_D);
      t.name = name;
      t.type = T.HalfFloatType;
      t.format = T.RGBAFormat;
      t.minFilter = T.LinearFilter;
      t.magFilter = T.LinearFilter;
      t.wrapS = T.ClampToEdgeWrapping;
      t.wrapT = T.ClampToEdgeWrapping;
      t.wrapR = T.ClampToEdgeWrapping;
      return t;
    };
    texScatterA = makeFroxelTex('FROXEL_SCATTER_A');
    texScatterB = makeFroxelTex('FROXEL_SCATTER_B');
    texIntegrated = makeFroxelTex('FROXEL_INTEGRATED');
  }

  const LOG_RATIO = Math.log(FROXEL_Z_FAR / FROXEL_Z_NEAR);
  const _shProjView = new T.Matrix4();
  const _shBias = new T.Matrix4();

  // Build exact WebGPU depth-matched shadow projection matrix directly from light's shadow camera
  // so `sc.x ∈ [0,1] (L->R)`, `sc.y ∈ [0,1] (B->T; flipped via 1.0 - sc.y for textureLoad)`, `sc.z ∈ [0,1]`!
  function buildWebGPUShadowMatrix(light, outMat, callUpdateMatrices = true) {
    if (!light?.shadow?.camera) return false;
    const sh = light.shadow;
    const cam = sh.camera;
    if (callUpdateMatrices) {
      light.updateMatrixWorld(true);
      light.target?.updateMatrixWorld?.(true);
      sh.updateMatrices(light);
    }
    _shProjView.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    const isWebGPU = typeof T.WebGPUCoordinateSystem !== 'undefined'
      ? cam.coordinateSystem === T.WebGPUCoordinateSystem
      : Math.abs(cam.projectionMatrix.elements[14] - (-cam.near / Math.max(1e-5, cam.far - cam.near))) < 1e-4;
    if (isWebGPU) {
      _shBias.set(
        0.5, 0.0, 0.0, 0.5,
        0.0, 0.5, 0.0, 0.5,
        0.0, 0.0, 1.0, 0.0,
        0.0, 0.0, 0.0, 1.0,
      );
    } else {
      _shBias.set(
        0.5, 0.0, 0.0, 0.5,
        0.0, 0.5, 0.0, 0.5,
        0.0, 0.0, 0.5, 0.5,
        0.0, 0.0, 0.0, 1.0,
      );
    }
    outMat.multiplyMatrices(_shBias, _shProjView);
    return true;
  }

  function syncShadowMatrices() {
    if (shadowCascades?.nearLight && shadowCascades?.farLight) {
      const hasCustomUpdate = typeof shadowCascades.updateMatricesNow === 'function';
      if (hasCustomUpdate) {
        shadowCascades.updateMatricesNow();
      }
      buildWebGPUShadowMatrix(shadowCascades.nearLight, uNearShadowMat.value, !hasCustomUpdate);
      buildWebGPUShadowMatrix(shadowCascades.farLight, uFarShadowMat.value, !hasCustomUpdate);
      if (shadowCascades.uNearCenter?.value) {
        uNearShadowCenter.value.copy(shadowCascades.uNearCenter.value);
      }
      const nearHalfLive = shadowCascades.nearLight.shadow?.camera?.right ?? shadowCascades.nearHalf ?? 19.0;
      uNearShadowHalf.value = Math.max(8.0, nearHalfLive);
      uNearMapSize.value = shadowCascades.nearLight.shadow.mapSize.width || 2048;
      uFarMapSize.value = shadowCascades.farLight.shadow.mapSize.width || 2048;
      uShadowsOn.value = renderer?.shadowMap?.enabled ? 1.0 : 0.0;
    } else {
      uShadowsOn.value = 0.0;
    }
  }

  function buildFroxelComputeKernels(nearDepthTex, farDepthTex) {
    if (!canFroxel) return;
    const hasSh = !!(nearDepthTex && farDepthTex);
    const curDustTex = activeDustField?.texture || null;
    if (
      froxelBuilt
      && froxelWithShadows === hasSh
      && boundNearDepthTex === nearDepthTex
      && boundFarDepthTex === farDepthTex
      && boundCloudUniforms === activeCloudUniforms
      && boundDustFieldTex === curDustTex
    ) {
      return;
    }

    const capturedCloudUniforms = activeCloudUniforms;
    const capturedDustField = activeDustField;
    const hasDustField = !!(capturedDustField?.texture);

    const makeInjectKernel = (prevTex, outTex) => {
      const outStorage = storageTexture3D(outTex);
      return Fn(() => {
        const idx = instanceIndex;
        const xyCount = uint(FROXEL_W * FROXEL_H);
        const zU = idx.div(xyCount);
        const rem = idx.sub(zU.mul(xyCount));
        const yU = rem.div(uint(FROXEL_W));
        const xU = rem.sub(yU.mul(uint(FROXEL_W)));

        const xF = float(xU);
        const yF = float(yU);
        const zF = float(zU);

        // Interleaved Gradient Noise jitter in Z (advances with frame index for temporal accumulation!)
        const ign = fract(
          float(52.9829189).mul(fract(
            xF.mul(0.06711056).add(yF.mul(0.00583715)).add(zF.mul(0.1137)).add(uFrameIdx.mul(0.381966)),
          )),
        );
        const sliceFrac = zF.add(ign).div(float(FROXEL_D));
        const viewZ = float(FROXEL_Z_NEAR).mul(exp(sliceFrac.mul(LOG_RATIO)));

        // Reconstruct frustum world position at `(uv, viewZ)` from inverse ViewProjection matrix
        const screenU = xF.add(0.5).div(float(FROXEL_W));
        const screenV = yF.add(0.5).div(float(FROXEL_H));
        const ndcX = screenU.mul(2.0).sub(1.0);
        const ndcY = float(1.0).sub(screenV.mul(2.0));
        const pFarH = uInvViewProj.mul(vec4(ndcX, ndcY, 1.0, 1.0));
        const pFar = pFarH.xyz.div(max(abs(pFarH.w), float(1e-5)));
        const rayDir = normalize(pFar.sub(uCamPos));
        const cosRay = max(dot(rayDir, uCamFwd), float(0.25));
        const worldPos = uCamPos.add(rayDir.mul(viewZ.div(cosRay)));

        // 1. Ambient Sierra valley mist + treeline-reaching sunbeam envelope (y = 0..72 m!)
        // Raised vertical decay so 22 m Sierra pines on y = 10..40 m slopes carve soaring crepuscular shafts!
        const hAbove = max(float(0.0), worldPos.y.add(0.8));
        const heightDecay = exp(hAbove.mul(-0.042)).mul(smoothstep(32.0, 72.0, worldPos.y).oneMinus());
        const arenaRad = length(vec2(worldPos.x.div(145.0), worldPos.z.div(105.0)));
        const bowlMask = smoothstep(0.55, 1.40, arenaRad).oneMinus().mul(0.62).add(0.38);

        // Integrated displacement avoids jumping the volume on gusts.
        const drift = vec3(uDrift.x, uTime.mul(-0.10), uDrift.y);
        const q = worldPos.mul(0.046).sub(drift.mul(0.055));
        const turb = sin(q.x.mul(1.9).add(cos(q.z.mul(1.6)))).mul(cos(q.y.mul(2.1).sub(sin(q.x.mul(1.2)))))
          .mul(0.32).add(0.74);

        // Keep the near field clear. Pool haze along the wooded banks so
        // backlit trunks separate from the next ridge without veiling the car.
        const bankHaze = smoothstep(0.24, 0.75, arenaRad).mul(1.18).add(0.50);
        const baseSigma = uDustDensity.mul(uVolScatterGain).mul(heightDecay)
          .mul(bowlMask).mul(bankHaze).mul(clamp(turb, 0.28, 1.25));

        // 2a. 7 Live World-Space Drifting Car-Wake Volumetric Fog Plumes (strictly behind vehicles)
        const roostSigma = float(0.0).toVar();
        const opticalDepth = float(0).toVar();
        for (let i = 0; i < MAX_ROOSTS; i++) {
          const rp = uRoostPos.element(i);
          const rd = uRoostDir.element(i);
          const dVal = rd.w;
          If(dVal.greaterThan(0.0005), () => {
            const rel = worldPos.sub(rp.xyz);
            const rRad = max(rp.w, float(1.5));
            const along = dot(rel, rd.xyz);
            const perp = rel.sub(rd.xyz.mul(along));
            const elongLen = rRad.mul(1.45);
            const yStretch = rRad.mul(0.58);
            const d2 = along.div(elongLen).mul(along.div(elongLen))
              .add(perp.x.div(rRad).mul(perp.x.div(rRad)))
              .add(perp.z.div(rRad).mul(perp.z.div(rRad)))
              .add(perp.y.div(yStretch).mul(perp.y.div(yStretch)));
            // Evaluate the same ellipsoid along the light ray. Its squared
            // radius is a quadratic in travel distance. Reuse the centre
            // value and avoid a second vehicle loop per volume cell.
            If(d2.lessThan(8.0), () => {
              const density = dVal.mul(0.55);
              const puff = exp(d2.mul(-1.25)).mul(smoothstep(0.0, 3.125, d2).oneMinus());
              roostSigma.addAssign(puff.mul(density).mul(clamp(turb, 0.55, 1.25)));
              const axis = dot(uSunDir, rd.xyz);
              const side = uSunDir.sub(rd.xyz.mul(axis));
              const invSize = vec3(1, 1 / 0.58, 1);
              const light = side.mul(invSize);
              const start = perp.mul(invSize).div(rRad);
              const a = dot(light, light).add(axis.mul(axis).div(1.45 * 1.45));
              const b = dot(start, light).add(along.div(elongLen).mul(axis.div(1.45))).mul(2);
              const sample = t => exp(max(float(0), d2.add(b.mul(t)).add(a.mul(t * t))).mul(-1.25));
              const column = sample(0.25).mul(0.50).add(sample(0.95).mul(0.90)).add(sample(1.9));
              opticalDepth.addAssign(column.mul(rRad).mul(density));
            });
          });
        }

        // 2b. Persistent Arena-Wide 240×180 m Lingering Dust-Fog Reservoir (`wake-dust-gpu.mjs`)!
        // Samples `vec4(density, velX, velZ, topHeightM)` and lofts sunlit dry-clay dust curtains 0.8..7.5 m high!
        const fieldSigma = float(0.0).toVar();
        if (hasDustField) {
          const dfActive = capturedDustField.uActive ?? float(1.0);
          If(dfActive.greaterThan(0.005).and(uDryDustGain.greaterThan(0.005)), () => {
            const bMinX = float(capturedDustField.boundsMin?.[0] ?? -120.0);
            const bMinZ = float(capturedDustField.boundsMin?.[1] ?? -90.0);
            const bSizeX = float(capturedDustField.boundsSize?.[0] ?? 240.0);
            const bSizeZ = float(capturedDustField.boundsSize?.[1] ?? 180.0);
            const du = worldPos.x.sub(bMinX).div(bSizeX);
            const dv = worldPos.z.sub(bMinZ).div(bSizeZ);
            const inDustBounds = du.greaterThan(0.004).and(du.lessThan(0.996))
              .and(dv.greaterThan(0.004)).and(dv.lessThan(0.996));
            If(inDustBounds, () => {
              const dfSample = texture(capturedDustField.texture, vec2(du, dv)).level(0);
              const dfDens = clamp(dfSample.x, 0.0, 1.0);
              const topHeightM = max(float(0.75), dfSample.w);
              // Ascending smoothstep + oneMinus: dense near ground, fading organically to 0 at topHeightM!
              const hFrac = clamp(max(float(0.0), hAbove).div(topHeightM), 0.0, 1.0);
              const vFalloff = smoothstep(0.0, 1.0, hFrac).oneMinus();
              const dfTurb = clamp(turb.mul(0.85).add(0.24), 0.45, 1.35);
              fieldSigma.assign(dfDens.mul(vFalloff).mul(dfTurb).mul(dfActive).mul(uDryDustGain).mul(0.068));
            });
          });
        }

        // Use the velocity field for the long tail and a tighter pair of
        // rolling eddies for the backlit core. Skip clear volume cells.
        const wakeSigma = roostSigma.add(fieldSigma).toVar();
        If(wakeSigma.greaterThan(0.0005), () => {
          const curl = worldPos.mul(1.38).sub(drift.mul(0.72));
          const roll = sin(curl.x.add(curl.y.mul(1.7))).mul(cos(curl.z.sub(curl.y)));
          wakeSigma.mulAssign(roll.mul(0.52).add(1.16));
        });
        // Read the same 8 m cells as the tyres. Rain shafts span the
        // lower atmosphere. Mist stays near the road.
        const showerSigma = float(0).toVar();
        If(uHasShowers.greaterThan(0), () => {
          const ground = vec2(worldPos.x.div(192), worldPos.z.div(-96)).add(0.5);
          const sample = texture(showers, ground).level(0);
          // A wet surface sustains a deeper bank of condensed air.
          const fogDepth = sample.a.mul(0.14).sub(0.32);
          const localMist = sample.b.mul(0.006).mul(exp(hAbove.mul(fogDepth)));
          const precip = sample.r.mul(0.009).add(sample.g.mul(0.015));
          const edge = smoothstep(0.5, 0.78, max(abs(ground.x.sub(0.5)), abs(ground.y.sub(0.5)))).oneMinus();
          showerSigma.assign(precip.mul(heightDecay).add(localMist).mul(turb).mul(edge));
        });
        const totalSigma = clamp(baseSigma.add(wakeSigma).add(showerSigma), 0.0, 0.24);

        // 3. Dual-Cascade Directional Shadow Visibility (WebGPU Y-flipped `textureLoad` + `min(nearVis, farVis)`!)
        // Always samples static Cascade 1 (pines, Flagman Tower, gantry, grandstands) everywhere AND combines
        // dynamic Cascade 0 (cars, hay bales) inside `±nearHalf` via `min(nearVis, farVis)`!
        const sunVis = float(1.0).toVar();
        if (hasSh) {
          If(uShadowsOn.greaterThan(0.5), () => {
            const farVis = float(1.0).toVar();
            {
              const scH = uFarShadowMat.mul(vec4(worldPos, 1.0));
              const sc = scH.xyz.div(max(abs(scH.w), float(1e-5)));
              const valid = sc.x.greaterThan(0.002).and(sc.x.lessThan(0.998))
                .and(sc.y.greaterThan(0.002)).and(sc.y.lessThan(0.998))
                .and(sc.z.greaterThan(0.0)).and(sc.z.lessThan(1.0));
              If(valid, () => {
                const maxPx = int(uFarMapSize).sub(1);
                const px = clamp(int(floor(sc.x.mul(uFarMapSize))), int(0), maxPx);
                // Flip Y for WebGPU top-left textureLoad coordinates (`py = 0` at top where `sc.y = 1.0`)!
                const py = clamp(int(floor(float(1.0).sub(sc.y).mul(uFarMapSize))), int(0), maxPx);
                const shZ = textureLoad(farDepthTex, ivec2(px, py));
                farVis.assign(select(sc.z.sub(0.0032).lessThan(shZ), float(1.0), float(0.0)));
              });
            }

            const nearVis = float(1.0).toVar();
            const nearDx = abs(worldPos.x.sub(uNearShadowCenter.x));
            const nearDz = abs(worldPos.z.sub(uNearShadowCenter.z));
            const inNear = max(nearDx, nearDz).lessThan(uNearShadowHalf.sub(1.0));
            If(inNear, () => {
              const scH = uNearShadowMat.mul(vec4(worldPos, 1.0));
              const sc = scH.xyz.div(max(abs(scH.w), float(1e-5)));
              const valid = sc.x.greaterThan(0.002).and(sc.x.lessThan(0.998))
                .and(sc.y.greaterThan(0.002)).and(sc.y.lessThan(0.998))
                .and(sc.z.greaterThan(0.0)).and(sc.z.lessThan(1.0));
              If(valid, () => {
                const maxPx = int(uNearMapSize).sub(1);
                const px = clamp(int(floor(sc.x.mul(uNearMapSize))), int(0), maxPx);
                const py = clamp(int(floor(float(1.0).sub(sc.y).mul(uNearMapSize))), int(0), maxPx);
                const shZ = textureLoad(nearDepthTex, ivec2(px, py));
                nearVis.assign(select(sc.z.sub(0.0024).lessThan(shZ), float(1.0), float(0.0)));
              });
            });

            sunVis.assign(min(nearVis, farVis));
          });
        }

        // 3b. 1:1 Cloud Shadow Modulation: overhead clouds carve true atmospheric light/shadow curtains through air!
        const cloudTrans = capturedCloudUniforms
          ? clamp(cloudDirect(vec2(worldPos.x, worldPos.z), capturedCloudUniforms), float(0.14), float(1.06))
          : float(1.0);

        // 4. Henyey-Greenstein Forward Scattering Phase (g = 0.72) + Soil-Moisture-Aware Albedo!
        const cosTheta = clamp(dot(rayDir, uSunDir), -1.0, 1.0);
        const g = float(0.72);
        const g2 = g.mul(g);
        const denom = max(float(1.0).add(g2).sub(g.mul(2.0).mul(cosTheta)), float(0.035));
        const hgPhase = clamp(float(1.0).sub(g2).div(pow(denom, float(1.5)).mul(4.0 * Math.PI)).mul(3.8), 0.16, 4.4);

        if (hasDustField) {
          If(fieldSigma.greaterThan(0.0002).and(uSunDir.y.greaterThan(0)), () => {
            opticalDepth.addAssign(tslCommon.dustOpticalDepth(capturedDustField, worldPos, uSunDir).mul(uDryDustGain));
          });
        }
        const coreSelfShadow = exp(opticalDepth.mul(-1.65));
        // A wider Mie lobe keeps side-lit suspended particles visible
        // when the camera turns away from the brightest forward peak.
        const sideScatter = clamp(wakeSigma.mul(10.0), 0.0, 1.0).mul(0.43);
        const directLit = uSunColor.mul(uSunIntensity).mul(0.69).mul(sunVis).mul(cloudTrans).mul(hgPhase.add(sideScatter)).mul(coreSelfShadow);
        const ambLit = uAmbientScatter.mul(0.46).mul(mix(float(1.0), float(0.70), clamp(wakeSigma.mul(3.2), 0.0, 1.0)));
        const dryCoreCol = vec3(0.66, 0.48, 0.31);
        const scatterAlbedo = mix(uDustTint, dryCoreCol, clamp(wakeSigma.mul(3.5), 0.0, 0.72));
        const inScatter = directLit.add(ambLit).mul(scatterAlbedo).mul(totalSigma);
        const curVoxel = vec4(inScatter, totalSigma);

        // 5. Motion-Clamped Temporal Reprojection EMA -> crisp 60 Hz shafts with zero steering swim!
        const finalVoxel = curVoxel.toVar();
        If(uHasHistory.greaterThan(0.5), () => {
          const prevClip = uPrevViewProj.mul(vec4(worldPos, 1.0));
          If(prevClip.w.greaterThan(FROXEL_Z_NEAR * 0.9), () => {
            const pNdc = prevClip.xyz.div(prevClip.w);
            const pU = pNdc.x.mul(0.5).add(0.5);
            const pV = float(0.5).sub(pNdc.y.mul(0.5));
            const pZ = prevClip.w;
            const pW = log(max(pZ, float(FROXEL_Z_NEAR)).div(float(FROXEL_Z_NEAR))).div(LOG_RATIO);
            const inPrev = pU.greaterThan(0.005).and(pU.lessThan(0.995))
              .and(pV.greaterThan(0.005)).and(pV.lessThan(0.995))
              .and(pW.greaterThan(0.0)).and(pW.lessThan(1.0));
            If(inPrev, () => {
              const hist = texture3D(prevTex, vec3(pU, pV, pW)).level(0);
              const reprojShift = length(vec2(pU.sub(screenU), pV.sub(screenV)));
              const emaW = mix(float(0.84), float(0.45), smoothstep(0.002, 0.045, reprojShift));
              finalVoxel.assign(mix(curVoxel, hist, emaW));
            });
          });
        });

        textureStore(outStorage, ivec3(int(xU), int(yU), int(zU)), finalVoxel);
      })().compute(FROXEL_W * FROXEL_H * FROXEL_D);
    };

    const makeIntegrateKernel = (srcTex) => {
      const outIntStorage = storageTexture3D(texIntegrated);
      return Fn(() => {
        const idx = instanceIndex;
        const yU = idx.div(uint(FROXEL_W));
        const xU = idx.sub(yU.mul(uint(FROXEL_W)));
        const ix = int(xU);
        const iy = int(yU);

        const accScatter = vec3(0.0, 0.0, 0.0).toVar();
        const accTrans = float(1.0).toVar();
        const prevZ = float(FROXEL_Z_NEAR).toVar();

        Loop({ start: int(0), end: int(FROXEL_D), type: 'int', condition: '<' }, ({ i }) => {
          const zNext = float(FROXEL_Z_NEAR).mul(exp(float(i.add(1)).div(float(FROXEL_D)).mul(LOG_RATIO)));
          const dz = max(zNext.sub(prevZ), float(0.01));
          prevZ.assign(zNext);

          const v = texture3DLoad(srcTex, ivec3(ix, iy, i));
          const inScat = max(v.rgb, vec3(0.0));
          const sigmaT = max(v.a, float(0.0));
          const stepTrans = exp(sigmaT.negate().mul(dz));
          const intFactor = select(
            sigmaT.greaterThan(1e-5),
            float(1.0).sub(stepTrans).div(max(sigmaT, float(1e-5))),
            dz,
          );
          accScatter.addAssign(accTrans.mul(inScat).mul(intFactor));
          accTrans.mulAssign(stepTrans);
          textureStore(outIntStorage, ivec3(ix, iy, i), vec4(accScatter, accTrans));
        });
      })().compute(FROXEL_W * FROXEL_H);
    };

    computeInjectA = makeInjectKernel(texScatterB, texScatterA);
    computeInjectB = makeInjectKernel(texScatterA, texScatterB);
    computeIntegrateA = makeIntegrateKernel(texScatterA);
    computeIntegrateB = makeIntegrateKernel(texScatterB);
    froxelBuilt = true;
    froxelWithShadows = hasSh;
    boundNearDepthTex = hasSh ? nearDepthTex : null;
    boundFarDepthTex = hasSh ? farDepthTex : null;
    boundCloudUniforms = capturedCloudUniforms;
    boundDustFieldTex = curDustTex;
  }

  // ---------------------------------------------------------------------------
  // 2. Dusk/Night-Gated Stadium Floodlight Mist Cones + Atmospheric Halos (`elevDeg < 3.5 deg`)
  // ---------------------------------------------------------------------------
  const coneGeo = new T.CylinderGeometry(1.45, 13.5, 29.0, 20, 1, true);
  coneGeo.translate(0, -14.5, 0);
  const floodConeMat = new T.MeshBasicNodeMaterial();
  floodConeMat.name = 'FLOODLIGHT_VOLUMETRIC_CONES_TSL';
  floodConeMat.transparent = true;
  floodConeMat.depthWrite = false;
  floodConeMat.side = T.DoubleSide;
  floodConeMat.blending = T.AdditiveBlending;
  {
    const cuv = uv();
    const axialFade = smoothstep(0.08, 0.68, cuv.y).mul(smoothstep(0.88, 1.0, cuv.y).oneMinus().mul(0.35).add(0.65));
    const viewDir = normalize(cameraPosition.sub(positionWorld));
    const rimSoft = pow(max(float(1e-4), abs(dot(normalize(normalWorld), viewDir))), float(2.05));
    const dustMote = sin(positionWorld.x.mul(0.28).add(uTime.mul(0.45)))
      .mul(cos(positionWorld.y.mul(0.35).sub(positionWorld.z.mul(0.24))))
      .mul(0.18).add(0.88);
    const beamAlpha = clamp(axialFade.mul(rimSoft).mul(dustMote).mul(uFloodConeGain).mul(0.092), 0.0, 0.22);
    floodConeMat.colorNode = vec3(1.0, 0.88, 0.68).mul(float(0.95));
    floodConeMat.opacityNode = beamAlpha;
  }

  const haloGeo = new T.PlaneGeometry(11.5, 11.5);
  const haloMat = new T.MeshBasicNodeMaterial();
  haloMat.name = 'FLOODLIGHT_HALO_GLOW_TSL';
  haloMat.transparent = true;
  haloMat.depthWrite = false;
  haloMat.side = T.DoubleSide;
  haloMat.blending = T.AdditiveBlending;
  {
    const huv = uv().sub(0.5).mul(2.0);
    const r = length(huv);
    const core = exp(r.mul(r).mul(-14.0)).mul(0.85);
    const aura = exp(r.mul(-2.8)).mul(0.38).mul(smoothstep(0.70, 1.0, r).oneMinus());
    haloMat.colorNode = vec3(1.0, 0.89, 0.70).mul(1.85);
    haloMat.opacityNode = clamp(core.add(aura).mul(uFloodConeGain).mul(0.68), 0.0, 0.85);
  }

  const floodHalos = [];
  const dirTmp = new T.Vector3();
  for (let i = 0; i < floodlightAnchors.length; i++) {
    const f = floodlightAnchors[i];
    const cone = new T.Mesh(coneGeo, floodConeMat);
    cone.position.set(f.x, f.y, f.z);
    dirTmp.set(f.aimX - f.x, f.aimY - f.y, f.aimZ - f.z).normalize();
    cone.quaternion.setFromUnitVectors(new T.Vector3(0, -1, 0), dirTmp);
    cone.renderOrder = 6;
    cone.visible = false;
    root.add(cone);

    const halo = new T.Mesh(haloGeo, haloMat);
    halo.position.set(f.x, f.y + 0.15, f.z);
    halo.renderOrder = 7;
    halo.visible = false;
    root.add(halo);
    floodHalos.push(halo);
  }

  // ---------------------------------------------------------------------------
  // 3. `#88` Twin Glowing Headlamp & Yellow Rally Fog-Lamp Volumetric Dust Beams
  // ---------------------------------------------------------------------------
  const hlBeamGeo = new T.CylinderGeometry(0.11, 1.15, 7.2, 14, 1, true);
  hlBeamGeo.translate(0, -3.6, 0);
  hlBeamGeo.rotateZ(Math.PI / 2);
  const hlBeamMat = new T.MeshBasicNodeMaterial();
  hlBeamMat.name = 'CAR_HEADLAMP_VOLUMETRIC_BEAMS_TSL';
  hlBeamMat.transparent = true;
  hlBeamMat.depthWrite = false;
  hlBeamMat.side = T.DoubleSide;
  hlBeamMat.blending = T.AdditiveBlending;
  {
    const buv = uv();
    const axial = smoothstep(0.0, 0.72, buv.y).mul(smoothstep(0.92, 1.0, buv.y).oneMinus().mul(0.3).add(0.7));
    const vDir = normalize(cameraPosition.sub(positionWorld));
    const rim = pow(max(float(1e-4), abs(dot(normalize(normalWorld), vDir))), float(2.15));
    hlBeamMat.colorNode = vec3(1.0, 0.82, 0.44).mul(1.35);
    // Sample the medium along the beam, including an approaching bank
    // that has not reached the driver's air cell yet.
    const uvAir = vec2(positionWorld.x.div(192), positionWorld.z.div(-96)).add(.5);
    const local = texture(showers, uvAir).level(0);
    const scatter = local.b.mul(.85).add(local.r.mul(.35)).add(local.g.mul(.6)).mul(uHasShowers);
    const depth = scatter.mul(buv.y.oneMinus());
    const gain = scatter.add(1).mul(exp(depth.mul(-1.3)));
    hlBeamMat.opacityNode = clamp(axial.mul(rim).mul(gain).mul(uHeadlampConeGain).mul(0.044), 0.0, 0.095);
  }

  const carBeamsGroup = new T.Group();
  carBeamsGroup.name = 'CAR_HEADLAMP_DUST_BEAMS';
  const forward = new T.Vector3(1,0,0), beamDir = new T.Vector3();
  for (let i=0;i<2;i++) {
    const m=new T.Mesh(hlBeamGeo,hlBeamMat);
    m.renderOrder=6;
    carBeamsGroup.add(m);
  }
  carBeamsGroup.visible=false;
  root.add(carBeamsGroup);

  scene.add(root);

  const curViewProj = new T.Matrix4();
  const prevViewProjSaved = new T.Matrix4();
  const prevCamPos = new T.Vector3(1e9, 1e9, 1e9);
  const prevCamFwd = new T.Vector3(0, 0, 1);
  let hasPrevVP = false;
  let frameCounter = 0;
  let froxelActive = false;

  const wakeTrails = Array.from({ length: MAX_ROOSTS }, () => ({
    wx: 0, wy: -100, wz: 0, dx: -1, dz: 0, rad: 3.5, sigma: 0, active: false,
  }));

  function attachDepthNode() {}

  function setCloudUniforms(cu) {
    if (cu !== activeCloudUniforms) {
      activeCloudUniforms = cu || null;
      froxelBuilt = false;
    }
  }

  function setDustField(df) {
    if (df !== activeDustField) {
      activeDustField = df || null;
      froxelBuilt = false;
    }
  }

  function update(dt, {
    camera = null,
    sunDir = null,
    sunColor = null,
    sunIntensity = 4.2,
    elevDeg = 12.0,
    daylight = 1.0,
    goldenT = 0.7,
    darkness = 0.25,
    floodDemand = 0,
    dustLevel = 0.55,
    wetness = 0.0, air = null,
    soilMoisture = null,
    rainIntensity = 0.0,
    headlampsOn = false, projectors = null,
    vehicles = null,
    enabled = true,
  } = {}) {
    const dtStep = Math.min(0.05, Math.max(0, dt || 0.016));
    uTime.value += dtStep;
    // Leave local fog and rain to the volume. Crossing the edge of a
    // shower should never switch the entire arena between dust and mist.
    const fog = air?.map ? 0 : air?.fog ?? 0;
    const ambientRain = air?.meanRain ?? rainIntensity;
    uHasShowers.value = air?.map ? 1 : 0;
    if (air?.map && showers.image.data !== air.map) {
      showers.image.data = air.map;
      showers.needsUpdate = true;
    }

    // Soil-moisture-coupled ambient haze: dry clay -> cool damp Sierra valley mist in wet/rain!
    const effWet = Math.max(
      0.0,
      Math.min(1.0, Math.max(fog, wetness || 0.0, soilMoisture ?? 0.0, Math.sqrt(Math.max(0, ambientRain)))),
    );
    const wetMistT = smoothstepJS(0.32, 0.76, effWet);
    const dryGain = effWet > 0.65 ? 0.0 : Math.pow(Math.max(0.0, 1.0 - effWet), 1.4);
    uDryDustGain.value = dryGain;

    if (sunDir) uSunDir.value.copy(sunDir).normalize();
    else if (activeCloudUniforms?.uLightDir?.value) uSunDir.value.copy(activeCloudUniforms.uLightDir.value).normalize();
    else if (activeCloudUniforms?.uSunDir?.value) uSunDir.value.copy(activeCloudUniforms.uSunDir.value).normalize();

    const activeSunCol = sunColor || activeCloudUniforms?.uSunColor?.value || null;
    if (activeSunCol) {
      uSunColor.value.copy(activeSunCol);
      // Dry warm Sierra clay tint -> cool damp valley mist when soil is soaked (zero orange clay fog in rainstorm!)
      const dryR = 0.58 + activeSunCol.r * 0.42;
      const dryG = 0.46 + activeSunCol.g * 0.40;
      const dryB = 0.30 + activeSunCol.b * 0.34;
      const mistR = 0.56;
      const mistG = 0.63;
      const mistB = 0.72;
      uDustTint.value.setRGB(
        dryR + (mistR - dryR) * wetMistT,
        dryG + (mistG - dryG) * wetMistT,
        dryB + (mistB - dryB) * wetMistT,
      );
      const ambDryR = 0.18 + activeSunCol.r * 0.14;
      const ambDryG = 0.16 + activeSunCol.g * 0.12;
      const ambDryB = 0.14 + activeSunCol.b * 0.12;
      const ambMistR = 0.20;
      const ambMistG = 0.24;
      const ambMistB = 0.30;
      uAmbientScatter.value.setRGB(
        ambDryR + (ambMistR - ambDryR) * wetMistT,
        ambDryG + (ambMistG - ambDryG) * wetMistT,
        ambDryB + (ambMistB - ambDryB) * wetMistT,
      );
    }
    uSunIntensity.value = Math.max(0, sunIntensity ?? 4.0);

    // 1. Update 7 persistent world-space drifting wake fog clouds strictly BEHIND moving cars
    const vList = Array.isArray(vehicles) ? vehicles : [];
    const windDriftX = (air?.windX ?? WIND_DIR_X * 1.65) * dtStep;
    const windDriftZ = (air?.windZ ?? WIND_DIR_Z * 1.65) * dtStep;
    uDrift.value.x += windDriftX;
    uDrift.value.y += windDriftZ;
    const wakeDecayRate = wetMistT > 0.5 ? 2.5 : 0.34;
    for (let i = 0; i < MAX_ROOSTS; i++) {
      const tr = wakeTrails[i];
      const v = vList[i];
      if (v && Number.isFinite(v.x) && Number.isFinite(v.z)) {
        const spd = Math.hypot(v.vx || 0, v.vz || 0);
        const speedNorm = Math.max(0.0, Math.min(1.0, (spd - 3.2) / 14.0));
        // Keep the existing seven plume volumes. Wind displaces spray
        // while it leaves the axle, then moves the detached mist.
        const spray = air?.spray?.[2*i] ?? 0;
        const dust = speedNorm * 0.165 * (0.35 + dustLevel * 0.65) * dryGain;
        const targetSigma = enabled ? Math.max(dust, spray * 0.115) : 0;
        if (speedNorm > 0.04 && targetSigma > 0.0008) {
          const dirLen = Math.max(0.5, spd);
          const tx = -(v.vx / dirLen);
          const tz = -(v.vz / dirLen);
          // The follow filter adds about speed / 5 metres of lag. Keep the
          // fresh plume close to the axle and let the advected field linger.
          const trailOff = 3.4 + speedNorm * 1.85;
          const wake = air?.wakes, k = 4*i;
          const span = wake?.[k] || 1.7;
          const lift = wake?.[k+1] || 1;
          const aimX = v.x + tx * trailOff + (wake?.[k+2] ?? air?.windX ?? 0) * spray * 0.14;
          const aimY = (Number.isFinite(v.y) ? v.y : 0.5) + 0.62 + speedNorm * 0.72 * (1 + (lift-1)*spray);
          const aimZ = v.z + tz * trailOff + (wake?.[k+3] ?? air?.windZ ?? 0) * spray * 0.14;
          const aimRad = 2.05 + speedNorm * 1.65 + (span-1.7)*spray;
          if (!tr.active || tr.sigma < 0.001) {
            tr.wx = aimX; tr.wy = aimY; tr.wz = aimZ;
            tr.dx = tx; tr.dz = tz;
            tr.rad = aimRad;
            tr.active = true;
          } else {
            const follow = 1.0 - Math.exp(-dtStep * 5.0);
            tr.wx += (aimX - tr.wx) * follow;
            tr.wy += (aimY - tr.wy) * follow;
            tr.wz += (aimZ - tr.wz) * follow;
            tr.dx += (tx - tr.dx) * follow;
            tr.dz += (tz - tr.dz) * follow;
            tr.rad += (aimRad - tr.rad) * (1.0 - Math.exp(-dtStep * 1.4));
          }
          const rise = 1.0 - Math.exp(-dtStep * 3.7);
          tr.sigma += (targetSigma - tr.sigma) * rise;
        } else if (tr.active) {
          tr.wx += windDriftX;
          tr.wz += windDriftZ;
          tr.wy = Math.min(tr.wy + 0.16 * dtStep, 4.6);
          tr.rad = Math.min(9.5, tr.rad + 0.72 * dtStep);
          tr.sigma *= Math.exp(-dtStep * wakeDecayRate);
          if (tr.sigma < 0.0005) {
            tr.sigma = 0;
            tr.active = false;
          }
        }
      } else if (tr.active) {
        tr.wx += windDriftX;
        tr.wz += windDriftZ;
        tr.rad = Math.min(9.5, tr.rad + 0.72 * dtStep);
        tr.sigma *= Math.exp(-dtStep * wakeDecayRate);
        if (tr.sigma < 0.0005) { tr.sigma = 0; tr.active = false; }
      }
      if (tr.active && tr.sigma > 0.0005) {
        const dLen = Math.hypot(tr.dx, tr.dz) || 1.0;
        roostPosArr[i].set(tr.wx, tr.wy, tr.wz, tr.rad);
        roostDirArr[i].set(tr.dx / dLen, 0.10, tr.dz / dLen, tr.sigma);
      } else {
        roostPosArr[i].set(0, -100, 0, 2.5);
        roostDirArr[i].set(-1, 0, 0, 0.0);
      }
    }

    // 2. Dispatch 112×63×40 3D Froxel Compute Volumetrics at 60 Hz (Dual-Cascade Shadows + Cloud Shadows + Dust Reservoir!)
    froxelActive = canFroxel && enabled && !!camera;
    if (froxelActive) {
      const shadowsLive = !!(renderer?.shadowMap?.enabled && sun?.castShadow);
      const nearDepthTex = shadowsLive ? (shadowCascades?.nearShadowNode?.shadowMap?.depthTexture || null) : null;
      const farDepthTex = shadowsLive ? (shadowCascades?.farShadowNode?.shadowMap?.depthTexture || null) : null;
      buildFroxelComputeKernels(nearDepthTex, farDepthTex);

      camera.updateMatrixWorld();
      const camJumpSq = prevCamPos.x < 1e8 ? camera.position.distanceToSquared(prevCamPos) : 0;
      uCamPos.value.copy(camera.position);
      camera.getWorldDirection(uCamFwd.value);
      curViewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      uInvViewProj.value.copy(curViewProj).invert();
      // A cockpit cut or a snap-look can rotate in place. Neither can
      // reuse scattering integrated down the previous view rays.
      if (hasPrevVP && camJumpSq < 9.0 && uCamFwd.value.dot(prevCamFwd) > 0.94) {
        uPrevViewProj.value.copy(prevViewProjSaved);
        uHasHistory.value = 1.0;
      } else {
        uPrevViewProj.value.copy(curViewProj);
        uHasHistory.value = 0.0;
      }
      prevViewProjSaved.copy(curViewProj);
      hasPrevVP = true;

      syncShadowMatrices();

      // Suppress dry-clay ambient density in soaked wet mud/rain while keeping clean damp valley mist!
      const dayVolGate = Math.max(0.08, daylight);
      const effDryDust = dustLevel * (1.0 - wetMistT * 0.78);
      // Backlit mist is strongest in the damp valley just before sunset.
      const lowSun = Math.max(0, 1 - Math.abs(elevDeg - 6) / 10);
      const rainMistBase = 0.0042 + wetMistT * (0.0022 + lowSun * 0.0075);
      const dryBase = 0.0072 + effDryDust * 0.0072 + goldenT * (1.0 - wetMistT * 0.65) * 0.0125;
      const ambientMist = air?.map ? rainMistBase * 0.48 : rainMistBase;
      uDustDensity.value = (dryBase * (1.0 - wetMistT * 0.52) + ambientMist * wetMistT) * dayVolGate + 0.003 * fog;
      uVolScatterGain.value = (1.20 + goldenT * 1.40) * (1.0 - wetMistT * 0.25);
      const curTick = frameCounter++;
      uFrameIdx.value = curTick % 64;

      let anyActiveWake = (activeDustField?.uActive?.value ?? 0) > 0.01;
      if (!anyActiveWake) {
        for (let i = 0; i < MAX_ROOSTS; i++) {
          if (wakeTrails[i].active && wakeTrails[i].sigma > 0.0005) {
            anyActiveWake = true;
            break;
          }
        }
      }
      const camMoved = camJumpSq > 0.0001 || uCamFwd.value.distanceToSquared(prevCamFwd) > 0.000004;
      prevCamPos.copy(camera.position);
      prevCamFwd.copy(uCamFwd.value);
      const isIdle = !anyActiveWake && !camMoved && curTick >= 12;
      // 60 Hz EVERY frame whenever driving, turning camera, or dust is lingering (eliminates odd-frame swimming!);
      // gentle 15 Hz idle throttle only when completely parked with a motionless camera.
      const shouldDispatchFroxel = curTick < 4 || !isIdle || (curTick % 4) === 0;

      if (computeInjectA && computeIntegrateA && shouldDispatchFroxel) {
        if (pingIdx === 0) {
          renderer.compute([computeInjectA, computeIntegrateA]);
          pingIdx = 1;
        } else {
          renderer.compute([computeInjectB, computeIntegrateB]);
          pingIdx = 0;
        }
      }
    } else {
      uDustDensity.value = 0.0;
      uVolScatterGain.value = 0.0;
      hasPrevVP = false;
    }

    // 3. Dusk/Night-gated stadium floodlight cones & halos (`elevDeg < 3.5 deg`!)
    const nightFloodGate = floodDemand;
    const coneGain = enabled ? nightFloodGate * (1.36 + rainIntensity * 0.92 + fog * 0.65) : 0.0;
    uFloodConeGain.value = coneGain;
    for (let i = 0; i < root.children.length; i++) {
      const ch = root.children[i];
      if (ch.material === floodConeMat || ch.material === haloMat) {
        ch.visible = coneGain > 0.01;
      }
    }
    if (camera && coneGain > 0.01) {
      for (let i = 0; i < floodHalos.length; i++) {
        floodHalos[i].quaternion.copy(camera.quaternion);
      }
    }

    // 4. Twin headlamp & rally fog-lamp dust beams (gated to dusk/night)
    // Water suspended behind the car ahead backscatters light into the cockpit.
    const airborne = Math.min(1, (air?.spray?.[1] ?? 0)*0.85 + rainIntensity*0.22 + fog*0.4);
    const hlGain = enabled && headlampsOn ? (nightFloodGate * 0.95 + darkness * 0.25) * (1 + airborne*0.45) : 0.0;
    uHeadlampConeGain.value = hlGain;
    carBeamsGroup.visible = hlGain > 0.02;
    // Match the active rig's damaged lamp pivots, including after car swaps.
    if(carBeamsGroup.visible)for(let i=0;i<2;i++) {
      const beam=carBeamsGroup.children[i], lamp=projectors?.[i]?.source;
      beam.visible=!!lamp?.userData.projector && lamp.intensity>0;
      if(!beam.visible)continue;
      lamp.getWorldPosition(beam.position);
      lamp.target.getWorldPosition(beamDir).sub(beam.position).normalize();
      beam.quaternion.setFromUnitVectors(forward,beamDir);
      const high=lamp.distance>80;
      beam.scale.set(high?1.58:1,high ? .72 : .60,high ? 1.06 : .94);
    }
  }

  function prewarm(camera) {
    if (!canFroxel || !camera) return;
    const nearDepthTex = shadowCascades?.nearShadowNode?.shadowMap?.depthTexture || null;
    const farDepthTex = shadowCascades?.farShadowNode?.shadowMap?.depthTexture || null;
    buildFroxelComputeKernels(nearDepthTex, farDepthTex);
    camera.updateMatrixWorld();
    uCamPos.value.copy(camera.position);
    camera.getWorldDirection(uCamFwd.value);
    curViewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    uInvViewProj.value.copy(curViewProj).invert();
    uPrevViewProj.value.copy(curViewProj);
    uHasHistory.value = 0.0;
    syncShadowMatrices();
    // Compile BOTH ping-pong compute pipeline pairs (A & B) during boot so ZERO Metal compute compiles fire mid-drive!
    if (computeInjectA && computeIntegrateA && computeInjectB && computeIntegrateB) {
      renderer.compute([computeInjectA, computeIntegrateA, computeInjectB, computeIntegrateB]);
    }
    hasPrevVP = false;
  }

  function dispose() {
    showers.dispose();
    texScatterA?.dispose?.();
    texScatterB?.dispose?.();
    texIntegrated?.dispose?.();
    coneGeo.dispose();
    floodConeMat.dispose();
    haloGeo.dispose();
    haloMat.dispose();
    hlBeamGeo.dispose();
    hlBeamMat.dispose();
    if (carBeamsGroup.parent) carBeamsGroup.parent.remove(carBeamsGroup);
    scene.remove(root);
  }

  return {
    root,
    volMesh: null,
    volMat: null,
    VOLUMETRIC_LAYER,
    attachDepthNode,
    setCloudUniforms,
    setDustField,
    getFroxelData() {
      if (!texIntegrated) return null;
      return {
        texIntegrated,
        zNear: FROXEL_Z_NEAR,
        zFar: FROXEL_Z_FAR,
        uVolScatterGain,
      };
    },
    update,
    prewarm,
    dispose,
    getStats() {
      return {
        volumeEnabled: froxelActive,
        froxelGrid: `${FROXEL_W}x${FROXEL_H}x${FROXEL_D}`,
        froxelShadows: froxelWithShadows,
        cloudShadowLinked: !!boundCloudUniforms,
        dustFieldLinked: !!boundDustFieldTex,
        dustDensity: +uDustDensity.value.toFixed(5),
        dryDustGain: +uDryDustGain.value.toFixed(2),
        floodConeGain: +uFloodConeGain.value.toFixed(2),
        headlampConeGain: +uHeadlampConeGain.value.toFixed(2),
        floodlights: floodHalos.length,
      };
    },
  };
}
