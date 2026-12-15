// TOTALLED Unified Pure-WebGPU Shallow-Water Engine (`web/engine/water-engine.mjs`).
//
// Replaces per-map duplicated water shaders & WGSL wave solvers with ONE reusable AAA water system:
//   1. Bilinear 2D WGSL Compute Shallow-Water Wave PDE (`stateBuf` <-> `nextBuf`):
//      - 8 simultaneous vehicle/wheel wake slots (player + AI rivals!)
//      - Configurable downstream advection (0 for lakes/ponds, >0 for flowing rivers!)
//      - Suspended mud/silt turbidity diffusion channel (`.w`) when wheels churn shallow beds
//      - Stochastic raindrop impact ripples during rain/storms
//   2. Physically Calibrated `bottle-sea`-Inspired Beer-Lambert Optical Water Material:
//      - Snell-refracted shallow pebble/clay bed + dancing dual-layer animated seabed caustics (`exp(-depth * 1.4)`)
//      - Beer-Lambert RGB depth absorption (Florida tannin blackwater vs crystal-clear Sierra spring pond!)
//      - Live 6-face `carReflectionProbe` CubeTexture reflections with roughness-damped Schlick Fresnel & ZERO PMREM washout
//      - Distance-adaptive GGX microfacet sun glitter (`alpha = sqrt(0.0018 + 0.014 * smoothstep(14, 260, dist))`)
//      - Lacey normal-bumped shoreline & vehicle-wake foam.

import { createTslCommon } from './tsl-common.mjs';

export const WATER_PRESETS = Object.freeze({
  tannin_blackwater_river: Object.freeze({
    shallowCol: [0.22, 0.11, 0.044],   // Sunlit terracotta clay & gravel ford bar
    midCol: [0.022, 0.024, 0.014],     // Deep Suwannee tea-brown tannin
    deepCol: [0.005, 0.009, 0.007],    // Glossy espresso-black Big Cypress mirror water!
    bedSandCol: [0.30, 0.16, 0.072],
    bedRockCol: [0.058, 0.048, 0.032],
    scatterShallow: [0.024, 0.024, 0.013],
    scatterDeep: [0.005, 0.009, 0.007],
    absorbRgb: [2.8, 3.6, 5.2],
    canopyRefl: [0.016, 0.032, 0.018], // Deep dark overhanging cypress reflections
    siltCol: [0.16, 0.10, 0.055],      // Churned Florida clay silt plume
    foamCol: [0.84, 0.78, 0.68],       // Warm amber-tinted river froth (never chalky white!)
    absorbFast: 6.4,
    absorbSlow: 3.1,
    flowAdvect: 0.14,
    flowSpeedY: 0.62,
    causticGain: 0.52,
    envMapIntensity: 0.0,              // Prevent unoccluded bright grey PMREM washout; Fresnel reflection owns mirror!
    cubeReflWeight: 0.78,
    maxGlitter: 28.0,
    glitterGain: 0.24,
  }),
  meadow_pond: Object.freeze({
    shallowCol: [0.18, 0.15, 0.08],
    midCol: [0.035, 0.065, 0.055],
    deepCol: [0.012, 0.028, 0.026],
    bedSandCol: [0.46, 0.36, 0.22],
    bedRockCol: [0.10, 0.12, 0.08],
    scatterShallow: [0.024, 0.078, 0.060],
    scatterDeep: [0.008, 0.028, 0.025],
    absorbRgb: [1.8, 0.55, 0.42],      // Rich Sierra/meadow emerald-umber spring-water absorption
    canopyRefl: [0.028, 0.048, 0.030],
    siltCol: [0.14, 0.11, 0.065],
    foamCol: [0.88, 0.89, 0.86],
    absorbFast: 4.8,
    absorbSlow: 2.2,
    flowAdvect: 0.0,
    flowSpeedY: 0.14,
    causticGain: 0.44,
    envMapIntensity: 0.0,
    cubeReflWeight: 0.72,
    maxGlitter: 22.0,
    glitterGain: 0.22,
  }),
  sierra_spring_pond: Object.freeze({
    shallowCol: [0.24, 0.18, 0.10],
    midCol: [0.024, 0.078, 0.060],
    deepCol: [0.008, 0.026, 0.024],
    bedSandCol: [0.48, 0.37, 0.22],
    bedRockCol: [0.11, 0.125, 0.085],
    scatterShallow: [0.024, 0.078, 0.060],
    scatterDeep: [0.008, 0.028, 0.025],
    absorbRgb: [1.8, 0.55, 0.42],      // Crystal-clear shallow rim -> emerald-umber -> dark glass center
    canopyRefl: [0.022, 0.040, 0.024],
    siltCol: [0.16, 0.12, 0.07],
    foamCol: [0.90, 0.89, 0.85],
    absorbFast: 4.8,
    absorbSlow: 2.2,
    flowAdvect: 0.0,
    flowSpeedY: 0.12,
    causticGain: 0.44,
    envMapIntensity: 0.0,
    cubeReflWeight: 0.72,
    maxGlitter: 16.0,
    glitterGain: 0.22,
  }),
});

export function createUnifiedWaterEngine(T, TSL, renderer, {
  name = 'UNIFIED_WATER_ENGINE',
  preset = 'tannin_blackwater_river',
  simX = 96,
  simY = 160,
  simBounds = { minX: 112, maxX: 202, minY: -140, maxY: 125 },
  geometries = [],
  envCubeTex = null,
} = {}) {
  const cfg = typeof preset === 'string'
    ? (WATER_PRESETS[preset] || WATER_PRESETS.tannin_blackwater_river)
    : { ...WATER_PRESETS.tannin_blackwater_river, ...preset };

  const group = new T.Group();
  group.name = name;

  const {
    Fn, If, float, int, uint, vec2, vec3, vec4,
    uniform, uniformArray, storage, instanceIndex, attribute,
    positionLocal, positionWorld, cameraPosition, transformNormalToView,
    abs, exp, floor, clamp, mix, smoothstep, step, min, max, dot, length, normalize, pow, reflect,
    cubeTexture,
  } = TSL;
  const safeSqrt = typeof TSL.sqrt === 'function'
    ? x => TSL.sqrt(max(x, float(1e-4)))
    : x => pow(max(x, float(1e-4)), float(0.5));
  const { hash21, noise2, fbm2 } = createTslCommon(TSL);

  const count = simX * simY;
  const stateAttr = new T.StorageBufferAttribute(new Float32Array(count * 4), 4);
  const nextAttr = new T.StorageBufferAttribute(new Float32Array(count * 4), 4);
  const stateBuf = storage(stateAttr, 'vec4', count);
  const nextBuf = storage(nextAttr, 'vec4', count);

  const wakeArr = Array.from({ length: 8 }, () => new T.Vector4(0, 0, 0, 0));
  const uWakes = uniformArray(wakeArr, 'vec4');
  const uTime = uniform(0.0);
  const uRain = uniform(0.0);
  const uWaterRaise = uniform(0.0);
  const uSunDir = uniform(new T.Vector3(0.45, 0.72, 0.52).normalize());
  const uSunColor = uniform(new T.Vector3(1.0, 0.86, 0.58));

  const { minX, maxX, minY, maxY } = simBounds;
  const spanX = maxX - minX;
  const spanY = maxY - minY;

  const computeClear = Fn(() => {
    const idx = instanceIndex;
    stateBuf.element(idx).assign(vec4(0.0, 0.0, 0.0, 0.0));
    nextBuf.element(idx).assign(vec4(0.0, 0.0, 0.0, 0.0));
  })().compute(count);

  const computeStep = Fn(() => {
    const idx = instanceIndex;
    const nxU = uint(simX);
    const ix = idx.mod(nxU);
    const iy = idx.div(nxU);
    const ixI = int(ix);
    const iyI = int(iy);

    const bx = float(minX).add(float(ix).add(0.5).div(float(simX)).mul(spanX));
    const by = float(minY).add(float(iy).add(0.5).div(float(simY)).mul(spanY));

    const cur = stateBuf.element(idx);
    const h = cur.x.toVar();
    const vel = cur.y.toVar();
    const foam = cur.z.toVar();
    const silt = cur.w.toVar();

    const ixL = max(int(0), ixI.sub(1));
    const ixR = min(int(simX - 1), ixI.add(1));
    const iyD = max(int(0), iyI.sub(1));
    const iyU = min(int(simY - 1), iyI.add(1));

    const sL = stateBuf.element(uint(iyI.mul(simX).add(ixL)));
    const sR = stateBuf.element(uint(iyI.mul(simX).add(ixR)));
    const sD = stateBuf.element(uint(iyD.mul(simX).add(ixI)));
    const sU = stateBuf.element(uint(iyU.mul(simX).add(ixI)));

    const lap = sL.x.add(sR.x).add(sD.x).add(sU.x).mul(0.25).sub(h);
    vel.addAssign(lap.mul(0.44));
    vel.mulAssign(0.955);
    h.addAssign(vel);
    h.mulAssign(0.985);

    // Downstream advection (0 for ponds, >0 for flowing rivers!) + smooth silt diffusion
    const adv = float(cfg.flowAdvect);
    foam.assign(mix(foam, sU.z, adv).mul(0.970));
    const avgSilt = sL.w.add(sR.w).add(sD.w).add(sU.w).mul(0.25);
    silt.assign(mix(mix(silt, avgSilt, 0.14), sU.w, adv.mul(0.85)).mul(0.992));

    for (let k = 0; k < 8; k++) {
      const wk = uWakes.element(k);
      If(wk.w.greaterThan(0.01), () => {
        const d = length(vec2(bx.sub(wk.x), by.sub(wk.y)));
        const r = max(float(0.65), wk.z);
        If(d.lessThan(r.mul(2.1)), () => {
          const dOverR = d.div(r);
          const ring = exp(dOverR.mul(dOverR).mul(-2.2));
          const rimT = d.sub(r.mul(0.85)).div(r.mul(0.48));
          const rim = exp(rimT.mul(rimT).mul(-2.4));
          vel.addAssign(rim.sub(ring.mul(0.75)).mul(wk.w).mul(0.11));
          foam.assign(min(float(1.0), foam.add(ring.mul(wk.w).mul(0.60))));
          silt.assign(min(float(1.0), silt.add(ring.mul(wk.w).mul(0.48))));
        });
      });
    }

    If(uRain.greaterThan(0.05), () => {
      const rnd = hash21(vec2(float(ix).add(floor(uTime.mul(18.0)).mul(7.1)), float(iy).add(floor(uTime.mul(13.0)).mul(11.3))));
      If(rnd.greaterThan(float(0.997).sub(uRain.mul(0.011))), () => {
        vel.subAssign(float(0.032).mul(uRain));
      });
    });

    nextBuf.element(idx).assign(vec4(clamp(h, -0.25, 0.25), clamp(vel, -0.35, 0.35), clamp(foam, 0.0, 1.0), clamp(silt, 0.0, 1.0)));
  })().compute(count);

  const computeCopy = Fn(() => {
    const idx = instanceIndex;
    stateBuf.element(idx).assign(nextBuf.element(idx));
  })().compute(count);

  // Bilinear GPU wake field sampler (silky-smooth wave normals, ZERO blocky grid cells!)
  const sampleCell = (ixI, iyI) => {
    const cx = clamp(ixI, int(0), int(simX - 1));
    const cy = clamp(iyI, int(0), int(simY - 1));
    return stateBuf.element(uint(cy.mul(int(simX)).add(cx)));
  };
  const sampleWakeBilinear = (bxNode, byNode) => {
    const gx = clamp(bxNode.sub(minX).div(spanX), 0.0, 0.999).mul(simX - 1);
    const gy = clamp(byNode.sub(minY).div(spanY), 0.0, 0.999).mul(simY - 1);
    const ix0 = int(floor(gx));
    const iy0 = int(floor(gy));
    const fx = gx.sub(floor(gx));
    const fy = gy.sub(floor(gy));
    const c00 = sampleCell(ix0, iy0);
    const c10 = sampleCell(ix0.add(int(1)), iy0);
    const c01 = sampleCell(ix0, iy0.add(int(1)));
    const c11 = sampleCell(ix0.add(int(1)), iy0.add(int(1)));
    return mix(mix(c00, c10, fx), mix(c01, c11, fx), fy);
  };

  // Physical water NodeMaterial: disable Three.js's built-in flat specular pancake (`specularIntensity: 0`,
  // `envMapIntensity: 0`) so our `bottle-sea` distance-adaptive GGX glitter + roughness-damped Fresnel
  // reflection + Snell-refracted caustics own 100% of water optics while `colorNode` still catches real shadows!
  const MatCtor = T.MeshPhysicalNodeMaterial || T.MeshStandardNodeMaterial;
  const mat = new MatCtor();
  mat.name = `${name}_TSL_MAT`;
  mat.transparent = true;
  mat.depthWrite = false;
  mat.metalness = 0.0;
  if ('specularIntensity' in mat) mat.specularIntensity = 0.0;
  mat.envMapIntensity = cfg.envMapIntensity ?? 0.0;

  const wp = positionWorld;
  const bx = wp.x;
  const by = wp.z.negate();
  const aDepth = attribute('aDepth', 'float');
  // Strictly ascending smoothstep bounds (WGSL requires low < high!)
  const inSim = smoothstep(minX, minX + 6.0, bx)
    .mul(smoothstep(maxX - 6.0, maxX, bx).oneMinus())
    .mul(smoothstep(minY, minY + 6.0, by))
    .mul(smoothstep(maxY - 6.0, maxY, by).oneMinus());
  const wk = sampleWakeBilinear(bx, by);
  const wakeH = wk.x.mul(inSim);
  const wakeFoam = wk.z.mul(inSim);
  const wakeSilt = wk.w.mul(inSim);

  mat.positionNode = positionLocal.add(vec3(0.0, uWaterRaise.add(wakeH), 0.0));

  const toEye = cameraPosition.sub(wp);
  const camDist = max(length(toEye), float(1e-3));
  const V = toEye.div(camDist);
  const nearFade = smoothstep(32.0, 220.0, camDist).oneMinus();

  // Flowing directional fine capillary ripples + bilinear wake wave slope (calm glassy mirror -> bold dynamic wakes!)
  const flowUv1 = vec2(bx.mul(0.54), by.mul(0.54).add(uTime.mul(cfg.flowSpeedY)));
  const flowUv2 = vec2(bx.mul(1.36).add(uTime.mul(0.18)), by.mul(1.36).add(uTime.mul(cfg.flowSpeedY * 1.75)));
  const rA = fbm2(flowUv1);
  const rB = fbm2(flowUv2);
  const eps = float(0.12);
  const gx = fbm2(flowUv1.add(vec2(eps, 0.0))).sub(rA).add(fbm2(flowUv2.add(vec2(eps, 0.0))).sub(rB).mul(0.45).mul(nearFade));
  const gz = fbm2(flowUv1.add(vec2(0.0, eps))).sub(rA).add(fbm2(flowUv2.add(vec2(0.0, eps))).sub(rB).mul(0.45).mul(nearFade));

  const wkR = sampleWakeBilinear(bx.add(0.85), by).x.sub(wk.x).mul(inSim).mul(2.8);
  const wkU = sampleWakeBilinear(bx, by.add(0.85)).x.sub(wk.x).mul(inSim).mul(2.8);
  const ripAmp = float(0.22).add(uRain.mul(0.20));
  const rawN = normalize(vec3(gx.mul(ripAmp).add(wkR).negate(), float(1.0), gz.mul(ripAmp).sub(wkU).negate()));
  // Branchless grazing-angle normal clamp (`bottle-sea:128-132`) so NoV >= 0.02
  const rawNoV = dot(rawN, V);
  const waterNrm = normalize(rawN.add(V.mul(max(float(0.0), float(0.02).sub(rawNoV)))));
  const NoV = max(dot(waterNrm, V), float(0.02));
  mat.normalNode = transformNormalToView(waterNrm);

  // Distance-adaptive GGX microfacet roughness (`bottle-sea:135`, zero distant aliasing!)
  const alpha = safeSqrt(float(0.0018).add(float(0.014).mul(smoothstep(14.0, 260.0, camDist))));
  const sunN = normalize(uSunDir);
  const sunAbove = step(float(0.0), sunN.y);
  const sunLift = smoothstep(0.01, 0.18, sunN.y);
  const goldenT = smoothstep(0.02, 0.34, sunN.y).oneMinus().mul(smoothstep(-0.02, 0.08, sunN.y));

  // Snell refraction (`eta = 0.75`) onto rocky/sandy bed + animated dual-layer seabed caustics (`bottle-sea:160-176`)!
  const effDepth = max(float(0.0), aDepth.add(uWaterRaise));
  const depth = max(effDepth, float(0.02));
  const sin2T = max(float(0.0), float(1.0).sub(NoV.mul(NoV)));
  const cosT = safeSqrt(max(float(1e-4), float(1.0).sub(sin2T.mul(0.5625))));
  const Tvec = V.mul(-0.75).add(waterNrm.mul(NoV.mul(0.75).sub(cosT)));
  const optPath = min(depth.div(max(Tvec.y.negate(), float(0.35))), float(24.0));
  // Blender Y = -Three Z, so `wp.xz + T.xz * path` maps to `(bx + T.x * path, by - T.z * path)`!
  const bp = vec2(bx.add(Tvec.x.mul(optPath)), by.sub(Tvec.z.mul(optPath)));
  const nb1 = fbm2(bp.mul(0.48));
  const nb2 = noise2(bp.mul(2.9));
  const pebbleTex = noise2(bp.mul(6.8));
  const rockyBed = smoothstep(0.42, 0.64, nb1.mul(0.65).add(nb2.mul(0.35)));
  let bed = mix(
    vec3(...(cfg.bedSandCol || cfg.shallowCol)),
    vec3(...(cfg.bedRockCol || cfg.midCol)),
    rockyBed,
  );
  bed = bed.mul(float(0.76).add(pebbleTex.mul(0.46)));

  const cu = bp.mul(1.15).add(vec2(waterNrm.x, waterNrm.z.negate()).mul(0.30));
  const cFlow = vec2(float(0.0), uTime.mul(cfg.flowSpeedY * 0.45));
  const cWarp = vec2(
    fbm2(cu.mul(0.65).add(vec2(uTime.mul(0.14), uTime.mul(-0.11)))).sub(0.5),
    fbm2(cu.mul(0.65).add(vec2(uTime.mul(-0.12).add(4.7), uTime.mul(0.15).add(2.3)))).sub(0.5),
  ).mul(0.62);
  const k1 = abs(fbm2(cu.add(cWarp).add(cFlow).add(vec2(uTime.mul(0.24), uTime.mul(0.16)))).sub(0.5)).mul(2.0);
  const k2 = abs(fbm2(cu.mul(1.37).sub(cWarp.mul(0.8)).add(cFlow.mul(1.3)).sub(vec2(uTime.mul(0.18), uTime.mul(0.23)))).sub(0.5)).mul(2.0);
  const caustic = smoothstep(0.0, 0.22, k1).oneMinus().add(smoothstep(0.0, 0.22, k2).oneMinus());
  const causticAtten = exp(depth.mul(-1.4)).mul(nearFade).mul(sunLift).mul(float(cfg.causticGain ?? 0.44));
  bed = bed.mul(float(0.86).add(caustic.mul(causticAtten).mul(float(0.62).add(nb1.mul(0.76)))));

  // Beer-Lambert RGB depth absorption (`exp(-absorbRgb * optPath)`) + volumetric in-scatter + wheel silt clouding!
  const absorbRgb = cfg.absorbRgb || [1.8, 0.55, 0.42];
  const totalPath = optPath.add(depth);
  const through = vec3(
    exp(totalPath.mul(-absorbRgb[0])),
    exp(totalPath.mul(-absorbRgb[1])),
    exp(totalPath.mul(-absorbRgb[2])),
  );
  const deepness = smoothstep(0.08, 0.55, depth);
  const scatterCol = mix(
    vec3(...(cfg.scatterShallow || cfg.midCol)),
    vec3(...(cfg.scatterDeep || cfg.deepCol)),
    deepness,
  );
  const scatterAmt = float(1.0).sub(exp(totalPath.mul(-1.35)));
  let bodyCol = bed.mul(through).add(scatterCol.mul(scatterAmt));
  // Churned wheel mud/silt suspension clouding shallow-to-mid water authentically!
  bodyCol = mix(bodyCol, vec3(...cfg.siltCol), wakeSilt.mul(0.62));

  // Roughness-damped Schlick Fresnel (`bottle-sea:156-157`) + Live 6-face `envCubeTex` & canopy/sky reflection!
  const rawF = float(0.02).add(float(0.98).mul(pow(max(float(1e-4), float(1.0).sub(NoV)), float(5.0))));
  const F = rawF.div(float(1.0).add(alpha.mul(2.2)));
  const Rraw = reflect(V.negate(), waterNrm);
  const reflDir = normalize(vec3(Rraw.x, abs(Rraw.y).add(0.012), Rraw.z));

  const canopyEdge = float(0.20).add(fbm2(vec2(reflDir.x.mul(5.2).add(bx.mul(0.02)), reflDir.z.mul(5.2).add(by.mul(0.02)))).mul(0.22));
  const skyGap = smoothstep(canopyEdge.sub(0.05), canopyEdge.add(0.14), reflDir.y);
  const goldenGlow = pow(max(dot(reflDir, sunN), float(1e-4)), float(5.0)).mul(sunLift);
  const skyZen = mix(vec3(0.06, 0.14, 0.30), vec3(0.09, 0.14, 0.26), goldenT);
  const skyHor = mix(vec3(0.28, 0.44, 0.58), vec3(0.64, 0.38, 0.18), goldenT);
  const analyticSky = mix(skyHor, skyZen, smoothstep(0.0, 0.65, reflDir.y))
    .add(uSunColor.mul(goldenGlow.mul(0.36)))
    .mul(clamp(sunN.y.mul(2.2), 0.12, 1.0));
  const analyticRefl = mix(vec3(...cfg.canopyRefl), analyticSky, skyGap);

  let mirrorRefl = analyticRefl;
  if (envCubeTex) {
    const probeRefl = cubeTexture(envCubeTex, vec3(reflDir.x, max(float(0.01), reflDir.y), reflDir.z)).rgb;
    const polarizedProbe = probeRefl.mul(vec3(0.68, 0.72, 0.62));
    mirrorRefl = mix(analyticRefl, polarizedProbe, cfg.cubeReflWeight);
  }

  // Exact `bottle-sea` distance-adaptive GGX microfacet sun glitter (`min(..., maxGlitter)`, zero aliasing!)
  const H = normalize(V.add(sunN));
  const NoH = max(dot(waterNrm, H), float(0.0));
  const VoH = max(dot(V, H), float(0.0));
  const a2 = alpha.mul(alpha);
  const den = NoH.mul(NoH).mul(a2.sub(1.0)).add(1.0);
  const D = a2.div(max(float(3.14159265).mul(den).mul(den), float(1e-5)));
  const Fh = float(0.02).add(float(0.98).mul(pow(max(float(1e-4), float(1.0).sub(VoH)), float(5.0))));
  const rawSpec = D.mul(Fh).mul(0.25).div(max(NoV.mul(0.75).add(0.25), float(0.1)));
  const ggxSpec = min(rawSpec, float(cfg.maxGlitter ?? 28.0)).mul(sunAbove).mul(sunLift);

  // Lacey normal-bumped shoreline & vehicle-wake foam (`bottle-sea:228-243`)!
  const fDrift = vec2(uTime.mul(0.04), uTime.mul(cfg.flowSpeedY * 0.25));
  const fUvA = vec2(bx.mul(0.85), by.mul(0.85)).add(fDrift);
  const fUvB = vec2(bx.mul(2.60), by.mul(2.60)).sub(fDrift.mul(1.6));
  const wa = fbm2(fUvA);
  const wb = noise2(fUvB);
  const wbX = noise2(fUvB.add(vec2(0.06, 0.0)));
  const wbZ = noise2(fUvB.add(vec2(0.0, 0.06)));
  const shoreBand = smoothstep(0.004, 0.022, effDepth).mul(smoothstep(0.024, 0.095, effDepth).oneMinus());
  const foamDrive = clamp(
    wakeFoam.mul(0.96).add(shoreBand.mul(0.68)).mul(float(0.65).add(wa.mul(0.68))),
    0.0,
    1.12,
  );
  const foamBody = wa.mul(0.55).add(wb.mul(0.45));
  const foamLvl = float(0.96).sub(foamDrive.mul(0.90));
  const foamCover = smoothstep(foamLvl.sub(0.06), foamLvl.add(0.18), foamBody).mul(smoothstep(0.03, 0.14, foamDrive));
  const foamThick = smoothstep(foamLvl.add(0.04), foamLvl.add(0.44), foamBody);
  const fBump = vec2(wbX.sub(wb), wbZ.sub(wb)).mul(nearFade);
  const foamN = normalize(waterNrm.sub(vec3(fBump.x, float(0.0), fBump.y.negate()).mul(1.8)));
  const foamShade = float(0.68).add(max(dot(foamN, sunN), float(0.0)).mul(0.42));
  const foamAlbedo = mix(vec3(...cfg.foamCol).mul(0.84), vec3(...cfg.foamCol), foamThick).mul(foamShade);
  const totalFoam = foamCover.mul(mix(float(0.48), float(0.92), foamThick));

  // Shadow-receiving refracted bed + Beer-Lambert body + foam in `colorNode`;
  // Fresnel mirror reflection + crisp GGX diamond sun glitter in `emissiveNode`!
  const diffuseBody = bodyCol.mul(float(1.0).sub(F.mul(0.84)));
  const shoreGate = smoothstep(0.006, 0.055, effDepth);
  mat.colorNode = mix(diffuseBody, foamAlbedo, totalFoam);
  mat.emissiveNode = mirrorRefl.mul(F.mul(0.84))
    .add(uSunColor.mul(ggxSpec).mul(float(cfg.glitterGain ?? 0.22)))
    .mul(totalFoam.oneMinus())
    .mul(shoreGate);
  mat.roughnessNode = mix(float(0.68), float(0.88), totalFoam);

  // Subtle transparency in ultra-shallow 2-18 cm ford bars so submerged pebbles remain visible beneath wheels!
  const alphaOut = clamp(smoothstep(0.010, 0.14, effDepth).mul(0.94).add(totalFoam.mul(0.32)).add(F.mul(0.28)), 0.0, 0.99);
  mat.opacityNode = alphaOut;

  const meshes = [];
  for (const item of geometries) {
    const m = new T.Mesh(item.geometry, mat);
    m.name = item.name || `${name}_MESH`;
    m.receiveShadow = true;
    m.renderOrder = 2;
    group.add(m);
    meshes.push(m);
  }

  let cleared = false;
  return {
    group,
    material: mat,
    meshes,
    clear() {
      if (renderer?.compute) {
        renderer.compute(computeClear);
        cleared = true;
      }
    },
    step({ time = 0, wetness = 0, rain = 0, sunDir = null, sunColor = null, wakes = [] } = {}) {
      uTime.value = time;
      uRain.value = rain;
      uWaterRaise.value = wetness * 0.06;
      if (sunDir) uSunDir.value.copy(sunDir).normalize();
      if (sunColor) {
        if (Array.isArray(sunColor)) uSunColor.value.set(sunColor[0], sunColor[1], sunColor[2]);
        else if (sunColor.isColor) uSunColor.value.set(sunColor.r, sunColor.g, sunColor.b);
        else if (Number.isFinite(sunColor.x)) uSunColor.value.copy(sunColor);
      }
      for (let k = 0; k < 8; k++) {
        const w = wakes[k];
        if (w) wakeArr[k].set(w.bx, w.by, w.r ?? 1.4, w.strength ?? 0.6);
        else wakeArr[k].set(0, 0, 0, 0);
      }
      if (renderer?.compute) {
        if (!cleared) {
          renderer.compute(computeClear);
          cleared = true;
        }
        renderer.compute(computeStep);
        renderer.compute(computeCopy);
      }
    },
    dispose() {
      for (const item of geometries) item.geometry.dispose();
      mat.dispose();
    },
  };
}
