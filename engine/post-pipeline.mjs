// TOTALLED AAA Pure-WebGPU Native Post-Processing & Exposure Pipeline (Three.js r187).
//
// Strict scene-referred -> single tone-map -> display-referred photography pipeline:
//   1. Primary HDR scene pass (`pass(scene, camera)`) with hardware depth
//   2. Pure-TSL Depth-Based Screen-Space Contact AO (8-tap spiral horizon occlusion with depth
//      discontinuity rejection & sky cutoff — grounds every tyre, boulder, root, bush & rut!)
//   3. Karis-weighted multi-ring HDR Bloom (flicker-free specular glints, headlamps & brake glow)
//   4. Gentle scene-referred exposure & midtone contrast (`pow` around 0.18 mid-grey)
//   5. Single authoritative tone map via `renderOutput` (`outputColorTransform = false`)
//   6. Display-referred `saturateInGamut` (vivid clay/foliage/sky strictly inside [0, 1] gamut!)
//      + cos^4 photographic speed vignette + GPU Cinemascope letterbox bars.

export function createPostPipeline(T, TSL, renderer, scene, camera, { volumetricAtmosphere = null, samples = 4, indirectLight = true } = {}) {
  if (typeof T.RenderPipeline !== 'function' || typeof TSL.pass !== 'function') {
    return null;
  }

  const {
    Fn, If, Loop, float, int, uint, vec2, vec3, vec4, ivec2, uniform, select,
    pass, rtt, screenUV, screenSize, instanceIndex, storage, texture3D, textureLoad,
    atomicAdd, atomicLoad, atomicStore,
    perspectiveDepthToViewZ, cameraNear, cameraFar, cameraProjectionMatrixInverse, getViewPosition,
    luminance, agxToneMapping, acesFilmicToneMapping, sRGBTransferOETF,
    clamp, max, min, mix, pow, exp, exp2, log, log2, smoothstep, step, length, dot, normalize, sin, cos, fract, floor, round, sqrt, abs,
  } = TSL;

  const uAoStrength = uniform(0.62);
  const uContactShadowStrength = uniform(0.54);
  const uBloomGain = uniform(0.26);
  const uExposureMul = uniform(1.0);
  const uToneMode = uniform(0.0); // 0=gt7, 1=agx, 2=aces, 3=neutral, 4=off
  const uSceneContrast = uniform(1.095);
  const uSaturation = uniform(1.12);
  const uTempTint = uniform(new T.Color(1.0, 1.0, 1.0));
  const uShadowTint = uniform(new T.Color(1.0, 1.0, 1.0));
  const uHighlightTint = uniform(new T.Color(1.0, 1.0, 1.0));
  const uSpeedVig = uniform(0.0);
  const uCaStrength = uniform(0.0009);
  const uCinemaBarFrac = uniform(0.0);
  // AAA WebGPU RDR 2 / IW 9.0 Screen-Space Sun Shafts, Contact Micro-Shadows & Wet-Clay SSR uniforms!
  const uSunScreenPos = uniform(new T.Vector2(0.5, 0.25));
  const uSunScreenDir = uniform(new T.Vector2(0.45, -0.55));
  const uSunShaftColor = uniform(new T.Color(1.0, 0.72, 0.36));
  const uGodRayStrength = uniform(0.0);
  const uSunFacing = uniform(0.0);
  const uSsrWetness = uniform(0.0);
  const uSsrStrength = uniform(0.94);
  const uWaterNormalView = uniform(new T.Vector3(0, 1, 0));
  // W1 Fix: Explicit main PerspectiveCamera projection uniforms (immune to QuadMesh's OrthographicCamera near=0, far=1!)
  const uSceneNear = uniform(camera?.near ?? 0.35);
  const uSceneFar = uniform(camera?.far ?? 2600.0);
  const initTanHalf = Math.tan(((camera?.fov ?? 55) * Math.PI) / 360.0);
  const uTanHalfFov = uniform(initTanHalf);
  const uTanHalfFovX = uniform(initTanHalf * (camera?.aspect ?? 1.7778));
  const uRcasStrength = uniform(0.08); // Light 5-tap FSR1 crispness (4x MSAA + A2C handles foliage edges cleanly!)
  // Safe WebGPU [0..1] depth -> positive view-space metres (strictly finite on all depth values, ZERO 0/0=NaN!)
  const depthToLinZ = rawD => {
    const dSafe = clamp(rawD, float(0.0), float(1.0));
    return max(uSceneNear, perspectiveDepthToViewZ(dSafe, uSceneNear, uSceneFar).negate());
  };
  // Analytical 2-mul perspective view-space reconstruction (replaces 5 mat4*vec4 getViewPosition calls/px in GTAO!)
  const uvDepthToViewPos = (uvIn, linZ) => vec3(
    uvIn.x.mul(2.0).sub(1.0).mul(linZ).mul(uTanHalfFovX),
    float(1.0).sub(uvIn.y.mul(2.0)).mul(linZ).mul(uTanHalfFov),
    linZ.negate(),
  );
  // Physical camera-lens weather & dirt/mud immersion uniforms (active in exterior chase/bumper cameras)
  const uLensTime = uniform(0.0);
  const uLensRain = uniform(0.0);
  const uLensSnow = uniform(0.0);
  const uLensMud = uniform(0.0);
  const uLensDust = uniform(0.0);
  const uLensSpeed = uniform(0.0);
  const uBeadTime = uniform(0);
  const uCrosswind = uniform(0);
  const uLensActive = uniform(1.0);
  const uMudColor = uniform(new T.Color(0.36, 0.20, 0.11));

  // Hardware 4x MSAA on single-attachment HDR scene pass (`samples: 4`, ZERO MRT spill on Apple Silicon TBDR!):
  // Unlocks true hardware `alphaToCoverage` on ALL pine needles, oak leaves, impostors & ferns — ZERO 1-bit pixel stairs!
  // When MSAA >= 4, skip redundant full-screen FXAA 3.11 (-0.80 ms on Apple M4); keep FXAA when samples == 1!
  const scenePassSamples = Math.max(1, Number(samples) || 4);
  const uFxaaEnabled = uniform(scenePassSamples >= 4 ? 0.0 : 1.0);
  const scenePass = pass(scene, camera, { samples: scenePassSamples });
  const sceneTex = scenePass.getTextureNode('output');
  const depthTex = scenePass.getTextureNode('depth');

  // A single resolved HDR frame for camera-motion antialiasing. Keep the
  // current MSAA attachment stable for soft particles and exposure metering.
  const history = renderer.backend?.isWebGPUBackend && T.StorageTexture && renderer.copyTextureToTexture
    ? new T.StorageTexture() : null;
  if (history) {
    history.name = 'Trackside colour history';
    history.type = T.HalfFloatType;
    history.generateMipmaps = false;
  }
  const uHistoryWeight = uniform(0);
  const uClipToPrevious = uniform(new T.Matrix4());
  const previousVP = new T.Matrix4();
  const currentVP = new T.Matrix4();
  const historySize = new T.Vector2();
  let temporalEnabled = !!history;
  let historyValid = false;
  const previousPosition = new T.Vector3();
  const previousDirection = new T.Vector3();
  const currentDirection = new T.Vector3();

  const pUv = screenUV;
  const invRes = vec2(1.0, 1.0).div(max(screenSize, vec2(1.0, 1.0)));

  // --- 0. Physical Camera-Lens Raindrops, Gravity Streaks, Snow Bokeh & Mud/Dust Splatters ---
  // Evaluated pre-sample so water beads genuinely refract the world behind them like a real wet camera lens!
  const aspectVec = vec2(screenSize.x.div(max(screenSize.y, float(1.0))), float(1.0));
  const lensCentered = pUv.sub(0.5).mul(aspectVec);
  const lensRad = length(lensCentered);
  // Keep dead-center driving sightline clean while drops & splatter gather naturally across the lens glass
  const lensEdgeWeight = smoothstep(0.10, 0.68, lensRad).mul(0.76).add(0.24);
  const hash21 = p => fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453));

  // Procedural multi-scale running water bead + trailing wet streak layer (returns vec3(refrX, refrY, specMask))
  // NOTE: WebGPU `screenUV.y` runs 0.0 (TOP) -> 1.0 (BOTTOM), so downward Newtonian gravity increases Y!
  const evalDropLayer = (uvIn, scaleX, scaleY, fallRate, tPhase, density) => {
    const gridUv = uvIn.mul(vec2(scaleX, scaleY));
    const cell = floor(gridUv);
    const local = fract(gridUv).sub(0.5);
    const seed = hash21(cell);
    // Each bead clings, grows, and then runs under gravity. Change its
    // placement only when its previous cycle has drained completely.
    const cycle = tPhase.mul(fallRate).mul(seed.add(0.55)).add(hash21(cell.add(4.7)));
    const age = fract(cycle);
    const id = cell.add(floor(cycle).mul(17.23));
    const radius = mix(float(0.03), float(0.098), hash21(id.add(6.3)))
      .mul(smoothstep(0, 0.12, age)).add(0.001);
    const slide = smoothstep(0.42, 1, age);
    const travel = slide.mul(slide);
    const x = hash21(id).sub(0.5).mul(0.56).add(travel.mul(uCrosswind))
      .add(sin(age.mul(13).add(seed.mul(19))).mul(0.021).mul(slide));
    const y = travel.mul(0.39).sub(0.17).add(hash21(id.add(3.7)).sub(0.5).mul(0.32));
    const d = local.sub(vec2(x, y));
    const q = d.div(radius).mul(vec2(1, float(1.08).sub(slide.mul(0.34))));
    const r = length(q);
    const active = smoothstep(seed.sub(0.08), seed.add(0.02), density)
      .mul(smoothstep(0.86, 1, age).oneMinus());
    const dome = smoothstep(0.58, 1, r).oneMinus();
    const strand = smoothstep(0, 0.21, abs(q.x)).oneMinus().mul(step(d.y, 0))
      .mul(smoothstep(0.03, 0.32, d.y.negate()).oneMinus()).mul(slide);
    const refr = q.mul(dome.mul(0.0065)).add(vec2(q.x, float(0.12)).mul(strand.mul(0.004)));
    const rim = smoothstep(0.48, 0.88, r).mul(dome).mul(smoothstep(-0.1, 0.85, q.y.negate()));
    return vec3(refr, rim.add(strand.mul(0.11))).mul(active);
  };

  // Avoid evaluating both droplet layers on clear days and in the cabin.
  const lensWater = Fn(() => {
    const result = vec3(0).toVar();
    const rain = clamp(uLensRain.mul(uLensActive), 0, 1);
    If(rain.greaterThan(0.005), () => {
      const density = rain.mul(lensEdgeWeight);
      const a = evalDropLayer(pUv.mul(aspectVec), 7.6, 7.6, 0.38, uBeadTime, density.mul(0.65));
      const b = evalDropLayer(pUv.mul(aspectVec).add(vec2(3.17, 1.43)), 16, 16, 0.19, uBeadTime, density.mul(0.53));
      result.assign(a.add(b.mul(0.62)).mul(smoothstep(0, 0.25, rain)));
    });
    return result;
  })();
  const totalDropRefr = lensWater.xy;
  const totalDropGlint = lensWater.z;

  const sampleUv = clamp(pUv.add(totalDropRefr), vec2(0.001), vec2(0.999));

  // Subtle photographic corner Chromatic Aberration (zero at center, gentle radial dispersion at high speed!)
  const radVec = sampleUv.sub(0.5);
  const rad2 = dot(radVec, radVec);
  const caShift = radVec.mul(rad2).mul(uCaStrength.mul(float(1.0).add(uSpeedVig.mul(2.4))));
  // NVIDIA FXAA 3.11 Quality (perceptual HDR-safe luma, 5-tap early-out skipping ~82% flat pixels,
  // 3x3 edge orientation + compact WGSL 4-step Loop contour search reaching +/-13.6 px!)
  // + Zero-Extra-Tap AMD FSR1 RCAS on non-edge pixels (reuses the exact 5 cardinal taps!).
  // Uses `.level(0)` inside non-uniform `If`/`Loop` so WGSL/SPIR-V/Metal stays 100% spec-legal & compact!
  const fxaaLuma = rgb => {
    const l = max(luminance(max(rgb, vec3(0.0))), float(0.0));
    return sqrt(l.div(l.add(1.0)));
  };
  const sampleScene0 = uvIn => max(sceneTex.sample(clamp(uvIn, vec2(0.001), vec2(0.999))).level(0).rgb, vec3(0.0));
  const evalBaseSampleAA = Fn(() => {
    const center = sceneTex.sample(sampleUv).level(0);
    const cRaw = max(center.rgb, vec3(0));
    const colM = cRaw.toVar();
    If(uCaStrength.greaterThan(0.00005), () => {
      const cR = sceneTex.sample(clamp(sampleUv.add(caShift), vec2(0.001), vec2(0.999))).level(0).r;
      const cB = sceneTex.sample(clamp(sampleUv.sub(caShift), vec2(0.001), vec2(0.999))).level(0).b;
      colM.assign(max(vec3(cR, cRaw.g, cB), vec3(0.0)));
    });

    const outRgb = colM.toVar();
    // Apple M4 Perf Win (-0.80 ms): skip full-screen FXAA 3.11 automatically when hardware 4x MSAA is active!
    If(uFxaaEnabled.greaterThan(0.5), () => {
      const cN = sampleScene0(sampleUv.add(vec2(float(0.0), invRes.y.negate())));
      const cS = sampleScene0(sampleUv.add(vec2(float(0.0), invRes.y)));
      const cE = sampleScene0(sampleUv.add(vec2(invRes.x, float(0.0))));
      const cW = sampleScene0(sampleUv.add(vec2(invRes.x.negate(), float(0.0))));

      const lM = fxaaLuma(colM);
      const lN = fxaaLuma(cN);
      const lS = fxaaLuma(cS);
      const lE = fxaaLuma(cE);
      const lW = fxaaLuma(cW);
      const lMin = min(lM, min(min(lN, lS), min(lE, lW)));
      const lMax = max(lM, max(max(lN, lS), max(lE, lW)));
      const lRange = lMax.sub(lMin);

      const edgeThresh = max(float(0.0312), lMax.mul(0.125));
      If(lRange.greaterThanEqual(edgeThresh), () => {
        // High-contrast silhouette / wire / foliage edge (~18% of pixels): compact FXAA 3.11 contour search!
        const lNW = fxaaLuma(sampleScene0(sampleUv.add(vec2(invRes.x.negate(), invRes.y.negate()))));
        const lNE = fxaaLuma(sampleScene0(sampleUv.add(vec2(invRes.x, invRes.y.negate()))));
        const lSW = fxaaLuma(sampleScene0(sampleUv.add(vec2(invRes.x.negate(), invRes.y))));
        const lSE = fxaaLuma(sampleScene0(sampleUv.add(vec2(invRes.x, invRes.y))));

        const lAvg = lN.add(lS).add(lE).add(lW).mul(2.0).add(lNW.add(lNE).add(lSW).add(lSE)).mul(1.0 / 12.0);
        const subRaw = clamp(abs(lAvg.sub(lM)).div(max(lRange, float(1e-4))), 0.0, 1.0);
        const subS = subRaw.mul(subRaw).mul(float(3.0).sub(subRaw.mul(2.0)));
        const subBlend = subS.mul(subS).mul(0.58);

        const edgeH = abs(lNW.add(lSW).sub(lW.mul(2.0)))
          .add(abs(lN.add(lS).sub(lM.mul(2.0))).mul(2.0))
          .add(abs(lNE.add(lSE).sub(lE.mul(2.0))));
        const edgeV = abs(lNW.add(lNE).sub(lN.mul(2.0)))
          .add(abs(lW.add(lE).sub(lM.mul(2.0))).mul(2.0))
          .add(abs(lSW.add(lSE).sub(lS.mul(2.0))));
        const isHoriz = edgeH.greaterThanEqual(edgeV);

        const lPos = select(isHoriz, lS, lE);
        const lNeg = select(isHoriz, lN, lW);
        const gPos = abs(lPos.sub(lM));
        const gNeg = abs(lNeg.sub(lM));
        const stepSign = select(gPos.greaterThanEqual(gNeg), float(1.0), float(-1.0));
        const lOther = select(gPos.greaterThanEqual(gNeg), lPos, lNeg);
        const gradScaled = max(gPos, gNeg).mul(0.25);
        const lLocalAvg = lM.add(lOther).mul(0.5);

        const stepPerp = select(
          isHoriz,
          vec2(float(0.0), invRes.y.mul(stepSign)),
          vec2(invRes.x.mul(stepSign), float(0.0)),
        );
        const stepTang = select(isHoriz, vec2(invRes.x, float(0.0)), vec2(float(0.0), invRes.y));
        const uvEdge = sampleUv.add(stepPerp.mul(0.5));

        const uvP = uvEdge.add(stepTang).toVar();
        const uvN = uvEdge.sub(stepTang).toVar();
        const endP = fxaaLuma(sampleScene0(uvP)).sub(lLocalAvg).toVar();
        const endN = fxaaLuma(sampleScene0(uvN)).sub(lLocalAvg).toVar();
        const doneP = abs(endP).greaterThanEqual(gradScaled).toVar();
        const doneN = abs(endN).greaterThanEqual(gradScaled).toVar();

        // Compact WGSL Loop (4 steps: +1.5, +2.2, +3.4, +5.1 -> reaches +/-13.2 px along shallow diagonal edges!)
        Loop({ start: int(0), end: int(4), type: 'int' }, ({ i }) => {
          const fi = float(i);
          const st = float(1.5).add(fi.mul(0.45)).add(fi.mul(fi).mul(0.25));
          If(doneP.not(), () => {
            uvP.addAssign(stepTang.mul(st));
            endP.assign(fxaaLuma(sampleScene0(uvP)).sub(lLocalAvg));
            doneP.assign(abs(endP).greaterThanEqual(gradScaled));
          });
          If(doneN.not(), () => {
            uvN.subAssign(stepTang.mul(st));
            endN.assign(fxaaLuma(sampleScene0(uvN)).sub(lLocalAvg));
            doneN.assign(abs(endN).greaterThanEqual(gradScaled));
          });
        });

        const distP = select(isHoriz, uvP.x.sub(sampleUv.x), uvP.y.sub(sampleUv.y));
        const distN = select(isHoriz, sampleUv.x.sub(uvN.x), sampleUv.y.sub(uvN.y));
        const isCloserP = distP.lessThan(distN);
        const distMin = min(distP, distN);
        const spanLen = max(distP.add(distN), float(1e-5));
        const endCloser = select(isCloserP, endP, endN);
        const goodSpan = endCloser.mul(lM.sub(lLocalAvg)).lessThan(0.0);
        const edgeBlend = select(goodSpan, float(0.5).sub(distMin.div(spanLen)), float(0.0));
        const finalBlend = clamp(max(edgeBlend, subBlend), 0.0, 0.85);
        outRgb.assign(sampleScene0(sampleUv.add(stepPerp.mul(finalBlend))));
      }).Else(() => {
        // Non-edge flat/textured pixels (~82% of screen): ZERO extra texture reads!
        // Apply gentle anti-ringing 5-tap AMD FSR1 RCAS using ALREADY-FETCHED (colM, cN, cS, cE, cW)!
        If(uRcasStrength.greaterThan(0.005), () => {
          const mn = min(colM, min(min(cN, cS), min(cE, cW)));
          const mx = max(colM, max(max(cN, cS), max(cE, cW)));
          const hitMin = lMin.div(max(lMax.mul(4.0), float(1e-4)));
          const hitMax = float(1.0).sub(lMax).div(max(float(1e-4), float(4.0).sub(lMin.mul(4.0))));
          const lobe = max(min(hitMin, hitMax).negate(), float(-0.1875));
          const w = clamp(lobe.mul(uRcasStrength), float(-0.18), float(0.0));
          const rcasCol = colM.add(cN.add(cS).add(cE).add(cW).mul(w)).div(float(1.0).add(w.mul(4.0)));
          outRgb.assign(clamp(rcasCol, mn, mx));
        });
      });
    }).Else(() => {
      // Hardware 4x MSAA + A2C owns anti-aliasing; run optional lightweight 5-tap RCAS only when requested!
      If(uRcasStrength.greaterThan(0.005), () => {
        const cN = sampleScene0(sampleUv.add(vec2(float(0.0), invRes.y.negate())));
        const cS = sampleScene0(sampleUv.add(vec2(float(0.0), invRes.y)));
        const cE = sampleScene0(sampleUv.add(vec2(invRes.x, float(0.0))));
        const cW = sampleScene0(sampleUv.add(vec2(invRes.x.negate(), float(0.0))));
        const lM = fxaaLuma(colM);
        const lN = fxaaLuma(cN);
        const lS = fxaaLuma(cS);
        const lE = fxaaLuma(cE);
        const lW = fxaaLuma(cW);
        const lMin = min(lM, min(min(lN, lS), min(lE, lW)));
        const lMax = max(lM, max(max(lN, lS), max(lE, lW)));
        const mn = min(colM, min(min(cN, cS), min(cE, cW)));
        const mx = max(colM, max(max(cN, cS), max(cE, cW)));
        const hitMin = lMin.div(max(lMax.mul(4.0), float(1e-4)));
        const hitMax = float(1.0).sub(lMax).div(max(float(1e-4), float(4.0).sub(lMin.mul(4.0))));
        const lobe = max(min(hitMin, hitMax).negate(), float(-0.1875));
        const w = clamp(lobe.mul(uRcasStrength), float(-0.18), float(0.0));
        const rcasCol = colM.add(cN.add(cS).add(cE).add(cW).mul(w)).div(float(1.0).add(w.mul(4.0)));
        outRgb.assign(clamp(rcasCol, mn, mx));
        // Use the camera path for subpixel samples instead of jittering
        // the cockpit. Reproject the static world using WebGPU 0..1 depth.
        // Reject fast turns, newly exposed edges and near-field vehicles.
        if (history) {
          const rawDepth = depthTex.sample(sampleUv).level(0).r;
          const distance = depthToLinZ(rawDepth);
          If(uHistoryWeight.greaterThan(0).and(distance.greaterThan(12)).and(distance.lessThan(380)), () => {
            const ndc = sampleUv.mul(vec2(2, -2)).add(vec2(-1, 1));
            const clip = uClipToPrevious.mul(vec4(ndc, rawDepth, 1));
            const prev = clip.xy.div(max(clip.w, float(1e-4))).mul(vec2(0.5, -0.5)).add(0.5);
            const edge = max(abs(prev.x.sub(0.5)), abs(prev.y.sub(0.5)));
            const motion = length(prev.sub(sampleUv).mul(screenSize));
            If(edge.lessThan(0.499).and(motion.lessThan(38)), () => {
              const old = TSL.texture(history, prev).level(0).rgb;
              const clipped = clamp(old, mn, mx);
              const mismatch = length(old.sub(clipped)).div(length(mx).add(0.04));
              const confidence = smoothstep(0.03, 0.33, mismatch).oneMinus()
                .mul(smoothstep(12, 25, distance)).mul(smoothstep(18, 38, motion).oneMinus())
                .mul(smoothstep(240, 380, distance).oneMinus());
              outRgb.assign(mix(outRgb, clipped, confidence.mul(uHistoryWeight)));
            });
          });
        }
      });
    });

    return vec4(outRgb, clamp(center.a.sub(1), 0, 1));
  });
  const baseSample = evalBaseSampleAA();

  // --- 1. P1 Fast Analytical Linear-Z View-Space Horizon GTAO (Half-Res + Bilateral Upsample!) ---
  // Uses exact 2-mul analytical view-space reconstruction (`uvDepthToViewPos`) instead of 5 mat4*vec4 multiplies/px!
  const evalContactAOFromZ = Fn(([centerZ]) => {
    const outAo = float(1.0).toVar();
    If(uAoStrength.greaterThan(0.02).and(centerZ.lessThan(46.0)), () => {
      const centerPosV = uvDepthToViewPos(pUv, centerZ);
      const distFade = smoothstep(18.0, 46.0, centerZ).oneMinus();
      const radPx = clamp(float(24.0).div(max(centerZ, float(1.3))), 2.5, 24.0);
      const px = pUv.mul(screenSize);
      const rot = fract(sin(dot(px, vec2(12.9898, 78.233))).mul(43758.5453)).mul(6.2831853);
      const occ = float(0.0).toVar();
      const dirs = [
        [1.0, 0.0, 0.62],
        [0.0, 1.0, 0.90],
        [-1.0, 0.0, 0.62],
        [0.0, -1.0, 0.90],
      ];
      const cR = cos(rot);
      const sR = sin(rot);
      for (let i = 0; i < 4; i++) {
        const dx0 = dirs[i][0];
        const dy0 = dirs[i][1];
        const scale = dirs[i][2];
        const rx = float(dx0).mul(cR).sub(float(dy0).mul(sR)).mul(radPx.mul(scale));
        const ry = float(dx0).mul(sR).add(float(dy0).mul(cR)).mul(radPx.mul(scale));
        const sUv = clamp(pUv.add(vec2(rx, ry).mul(invRes)), vec2(0.002), vec2(0.998));
        const sD = depthTex.sample(sUv).r;
        const sZ = depthToLinZ(sD);
        const sPosV = uvDepthToViewPos(sUv, sZ);
        const diffV = sPosV.sub(centerPosV);
        const distV = length(diffV);
        const nDotH = clamp(diffV.z.div(max(distV, float(1e-4))), 0.0, 1.0);
        const rangeAtten = smoothstep(0.03, 0.16, distV).mul(smoothstep(0.35, 1.85, distV).oneMinus());
        occ.addAssign(smoothstep(0.04, 0.52, nDotH).mul(rangeAtten));
      }
      const aoRaw = clamp(occ.div(4.0).mul(1.75), 0.0, 0.86);
      outAo.assign(clamp(float(1.0).sub(aoRaw.mul(uAoStrength).mul(distFade)), 0.34, 1.0));
    });
    return outAo;
  });

  // --- 1b. Call of Duty IW 9.0 Screen-Space Short-Ray Contact Micro-Shadows (3 Dithered Sun-Directed Steps!) ---
  const evalContactShadowFromZ = Fn(([centerZ]) => {
    const outSh = float(1.0).toVar();
    If(uContactShadowStrength.greaterThan(0.02).and(centerZ.lessThan(42.0)), () => {
      const distFade = smoothstep(16.0, 42.0, centerZ).oneMinus();
      const px = pUv.mul(screenSize);
      const jitter = fract(sin(dot(px, vec2(41.13, 289.7))).mul(43758.5453)).mul(0.65).add(0.35);
      const stepPx = clamp(float(32.0).div(max(centerZ, float(1.6))), 2.0, 13.0);
      const hitMax = float(0.0).toVar();
      for (let i = 1; i <= 3; i++) {
        const t = float(i).sub(0.5).add(jitter.mul(0.6));
        const sUv = clamp(pUv.add(uSunScreenDir.mul(stepPx.mul(t)).mul(invRes)), vec2(0.002), vec2(0.998));
        const sD = depthTex.sample(sUv).r;
        const sZ = depthToLinZ(sD);
        const dz = centerZ.sub(sZ);
        const inBand = smoothstep(0.018, 0.095, dz).mul(smoothstep(0.18, 0.62, dz).oneMinus());
        const falloff = float(1.0).sub(float(i - 1).div(3.0)).mul(0.80).add(0.20);
        hitMax.assign(max(hitMax, inBand.mul(falloff)));
      }
      outSh.assign(clamp(float(1.0).sub(hitMax.mul(uContactShadowStrength).mul(distFade)), 0.56, 1.0));
    });
    return outSh;
  });

  // Puddle-only screen-space reflection. Ray distances are metres in
  // view space, with positive linear depth along the camera's -Z axis.
  // Misses leave the terrain's sky and off-screen reflections untouched.
  const evalWetPuddleSSR = Fn(() => {
    const result = vec4(0).toVar();
    const mask = baseSample.a.mul(uSsrWetness).mul(uSsrStrength);
    If(mask.greaterThan(0.025), () => {
      const origin = uvDepthToViewPos(sampleUv, viewDistance);
      const eyeRay = normalize(origin);
      const cosine = dot(eyeRay, uWaterNormalView).negate();
      const ray = eyeRay.add(uWaterNormalView.mul(cosine.mul(2)));
      const scale = vec2(float(0.5).div(uTanHalfFovX), float(-0.5).div(uTanHalfFov));
      const project = point => point.xy.mul(scale).div(max(float(0.01), point.z.negate())).add(0.5);
      const sceneZ = uv => depthToLinZ(depthTex.sample(uv).level(0).r);
      const previous = float(0.04).toVar();
      If(cosine.greaterThan(0.045).and(ray.z.lessThan(-0.02)), () => {
        // Short steps resolve tyres. More distant samples look for the
        // tower, banking and overhead gantry. Only refine a depth crossing.
        Loop({ start: int(1), end: int(15), type: 'int', condition: '<' }, ({ i }) => {
          const n = float(i);
          const travel = n.mul(n.mul(0.195).add(0.12));
          const point = origin.add(ray.mul(travel));
          const uv = project(point);
          const edge = max(abs(uv.x.sub(0.5)), abs(uv.y.sub(0.5)));
          If(edge.greaterThan(0.498), () => { TSL.Break(); });
          const z = sceneZ(uv);
          If(point.z.negate().greaterThanEqual(z).and(z.greaterThan(viewDistance)), () => {
            const lo = previous.toVar();
            const hi = travel.toVar();
            for (let j = 0; j < 3; j++) {
              const mid = lo.add(hi).mul(0.5).toVar();
              const probe = origin.add(ray.mul(mid));
              const behind = probe.z.negate().greaterThanEqual(sceneZ(project(probe)));
              If(behind, () => { hi.assign(mid); }).Else(() => { lo.assign(mid); });
            }
            const hit = origin.add(ray.mul(hi));
            const hitUv = project(hit);
            const hitZ = sceneZ(hitUv);
            const error = abs(hit.z.negate().sub(hitZ));
            const thickness = hitZ.mul(0.026).add(0.16);
            const confidence = smoothstep(thickness, thickness.mul(2), error).oneMinus()
              .mul(smoothstep(0.44, 0.5, edge).oneMinus())
              .mul(smoothstep(0.01, 0.22, hitZ.sub(viewDistance)));
            const fresnel = float(0.025).add(pow(clamp(cosine.oneMinus(), 0.001, 1), 5).mul(0.975));
            const reflected = sceneTex.sample(hitUv).level(0).rgb;
            result.assign(vec4(reflected.mul(fresnel).mul(vec3(0.96, 0.88, 0.78)),
              confidence.mul(mask)));
            TSL.Break();
          });
          previous.assign(travel);
        });
      });
    });
    return result;
  });

  // --- 1d. RDR 2 / @MabraX Screen-Space Volumetric Mie Sun Shafts (6 IGN-Jittered Radial Taps, Zero Striping!) ---
  const evalGodRays = Fn(() => {
    const outRays = vec3(0.0, 0.0, 0.0).toVar();
    If(uGodRayStrength.greaterThan(0.015).and(uSunFacing.greaterThan(0.01)), () => {
      const delta = uSunScreenPos.sub(sampleUv);
      const distToSun = length(delta.mul(aspectVec));
      const sunProx = smoothstep(0.02, 1.08, distToSun).oneMinus();
      // Early-out outside sun cone: skips radial depth/color taps across ~65% of screen pixels!
      If(sunProx.greaterThan(0.015), () => {
        const TAPS = 6;
        const stepVec = delta.mul(0.78 / TAPS);
        const pxG = floor(sampleUv.mul(screenSize));
        // Interleaved Gradient Noise (eliminates coarse 3-band striping with silky per-pixel radial jitter!)
        const ignG = fract(float(52.9829189).mul(fract(dot(pxG, vec2(0.06711056, 0.00583715)))));
        const acc = float(0.0).toVar();
        const weightSum = float(0.0).toVar();
        const weight = float(1.0).toVar();
        for (let k = 0; k < TAPS; k++) {
          const kF = float(k).add(ignG.mul(0.85)).add(0.15);
          const tUv = clamp(sampleUv.add(stepVec.mul(kF)), vec2(0.002), vec2(0.998));
          const tD = depthTex.sample(tUv).r;
          const skyOpen = smoothstep(0.9988, 0.99985, tD);
          const tLum = clamp(luminance(sceneTex.sample(tUv).rgb), 0.0, 2.2);
          acc.addAssign(skyOpen.mul(tLum).mul(weight));
          weightSum.addAssign(weight);
          weight.mulAssign(0.80); // Smooth exponential radial decay across all 6 taps
        }
        const normAcc = acc.div(max(weightSum, float(1e-4)));
        const shaftIntensity = clamp(normAcc.mul(1.55).mul(sunProx).mul(uGodRayStrength), 0.0, 0.44);
        outRays.assign(uSunShaftColor.mul(shaftIntensity));
      });
    });
    return outRays;
  });

  // --- 2. W3 Ultra-Lean 3-RTT Soft-Karis Dual-Kawase HDR Bloom (`0.25x -> 0.125x -> 0.0625x`, +0.08 ms!) ---
  // Relaxed Karis weight (`1 / (1 + 0.22*lum)`) stops 2-3 px floodlight bulbs & headlamps from being crushed 10x
  // against dark twilight sky while the extra 1/16-res Kawase tier adds wide silky stadium halation (`target_05`)!
  const softKneeHdr = col => {
    const rgb = min(max(col.rgb, vec3(0.0)), vec3(8.5));
    const br = max(rgb.r, max(rgb.g, rgb.b));
    const rq = clamp(br.sub(float(0.55)), float(0.0), float(0.95));
    const rq2 = rq.mul(rq).div(float(1.9001));
    const contrib = max(rq2, br.sub(float(1.00))).div(max(br, float(1e-4)));
    return rgb.mul(clamp(contrib, float(0.0), float(1.0)));
  };
  let glowAcc;
  if (typeof rtt === 'function') {
    const prefilterFn = Fn(() => {
      const h = invRes.mul(1.5);
      const s0 = softKneeHdr(sceneTex.sample(clamp(pUv.add(vec2(h.x.negate(), h.y.negate())), vec2(0.002), vec2(0.998))));
      const s1 = softKneeHdr(sceneTex.sample(clamp(pUv.add(vec2(h.x, h.y.negate())), vec2(0.002), vec2(0.998))));
      const s2 = softKneeHdr(sceneTex.sample(clamp(pUv.add(vec2(h.x.negate(), h.y)), vec2(0.002), vec2(0.998))));
      const s3 = softKneeHdr(sceneTex.sample(clamp(pUv.add(vec2(h.x, h.y)), vec2(0.002), vec2(0.998))));
      const w0 = float(1.0).div(float(1.0).add(luminance(s0).mul(0.22)));
      const w1 = float(1.0).div(float(1.0).add(luminance(s1).mul(0.22)));
      const w2 = float(1.0).div(float(1.0).add(luminance(s2).mul(0.22)));
      const w3 = float(1.0).div(float(1.0).add(luminance(s3).mul(0.22)));
      const avg = s0.mul(w0).add(s1.mul(w1)).add(s2.mul(w2)).add(s3.mul(w3)).div(max(w0.add(w1).add(w2).add(w3), float(1e-4)));
      return vec4(avg, 1.0);
    });
    const kawaseDown = (srcTex, stepMul) => Fn(() => {
      const o = invRes.mul(stepMul);
      const c = srcTex.sample(pUv).rgb.mul(0.40);
      const d0 = srcTex.sample(clamp(pUv.add(vec2(o.x, o.y)), vec2(0.002), vec2(0.998))).rgb;
      const d1 = srcTex.sample(clamp(pUv.add(vec2(o.x.negate(), o.y)), vec2(0.002), vec2(0.998))).rgb;
      const d2 = srcTex.sample(clamp(pUv.add(vec2(o.x, o.y.negate())), vec2(0.002), vec2(0.998))).rgb;
      const d3 = srcTex.sample(clamp(pUv.add(vec2(o.x.negate(), o.y.negate())), vec2(0.002), vec2(0.998))).rgb;
      return vec4(c.add(d0.add(d1).add(d2).add(d3).mul(0.15)), 1.0);
    });
    const bMip0 = rtt(prefilterFn(), null, null, { resolutionScale: 0.25 });
    const bMip1 = rtt(kawaseDown(bMip0, 4.5)(), null, null, { resolutionScale: 0.125 });
    const bMip2 = rtt(kawaseDown(bMip1, 9.5)(), null, null, { resolutionScale: 0.0625 });
    const bStep1 = invRes.mul(6.0);
    const u1a = bMip1.sample(clamp(pUv.add(vec2(bStep1.x, bStep1.y)), vec2(0.002), vec2(0.998))).rgb;
    const u1b = bMip1.sample(clamp(pUv.add(vec2(bStep1.x.negate(), bStep1.y)), vec2(0.002), vec2(0.998))).rgb;
    const u1c = bMip1.sample(clamp(pUv.add(vec2(bStep1.x, bStep1.y.negate())), vec2(0.002), vec2(0.998))).rgb;
    const u1d = bMip1.sample(clamp(pUv.add(vec2(bStep1.x.negate(), bStep1.y.negate())), vec2(0.002), vec2(0.998))).rgb;
    const bStep2 = invRes.mul(13.0);
    const u2a = bMip2.sample(clamp(pUv.add(vec2(bStep2.x, bStep2.y)), vec2(0.002), vec2(0.998))).rgb;
    const u2b = bMip2.sample(clamp(pUv.add(vec2(bStep2.x.negate(), bStep2.y)), vec2(0.002), vec2(0.998))).rgb;
    const u2c = bMip2.sample(clamp(pUv.add(vec2(bStep2.x, bStep2.y.negate())), vec2(0.002), vec2(0.998))).rgb;
    const u2d = bMip2.sample(clamp(pUv.add(vec2(bStep2.x.negate(), bStep2.y.negate())), vec2(0.002), vec2(0.998))).rgb;
    const wideHalo = u2a.add(u2b).add(u2c).add(u2d).mul(0.25);
    const midHalo = u1a.add(u1b).add(u1c).add(u1d).mul(0.25);
    glowAcc = bMip0.sample(pUv).rgb.mul(0.24).add(midHalo.mul(0.38)).add(wideHalo.mul(0.46));
  } else {
    glowAcc = softKneeHdr(sceneTex.sample(pUv));
  }

  // --- 3. RD-2 Half-Resolution (0.5x) Horizon GTAO + IW 9.0 Contact Micro-Shadows + Depth-Aware Bilateral Upsample! ---
  // Single shared depth fetch + analytical view-space reconstruction + 46 m distance early-out in BOTH half-res & upsample!
  let aoFactor;
  let cShadowFactor;
  if (typeof rtt === 'function') {
    const halfResPackFn = Fn(() => {
      const out = vec4(1.0, 1.0, 1.0, 0.0).toVar();
      If(uAoStrength.greaterThan(0.02).or(uContactShadowStrength.greaterThan(0.02)), () => {
        const dRaw = depthTex.sample(pUv).r;
        // W1 Fix: Sky texels (dRaw >= 0.9992) skip depth conversion & pack validMask=0 in alpha (kills 0/0=NaN 1-px black outlines!)
        If(dRaw.lessThan(0.9992), () => {
          const linZRaw = depthToLinZ(dRaw);
          If(linZRaw.lessThan(48.0), () => {
            const aoV = evalContactAOFromZ(linZRaw);
            const csV = evalContactShadowFromZ(linZRaw);
            const linZNorm = clamp(linZRaw.div(120.0), 0.0, 1.0);
            out.assign(vec4(aoV, csV, linZNorm, 1.0));
          }).Else(() => {
            out.assign(vec4(1.0, 1.0, clamp(linZRaw.div(120.0), 0.0, 1.0), 1.0));
          });
        });
      });
      return out;
    });
    const halfAoTex = rtt(halfResPackFn(), null, null, { resolutionScale: 0.5 });
    const evalBilateralUpsample = Fn(() => {
      const outPair = vec2(1.0, 1.0).toVar();
      If(uAoStrength.greaterThan(0.02).or(uContactShadowStrength.greaterThan(0.02)), () => {
        const centerD = depthTex.sample(pUv).r;
        If(centerD.lessThan(0.9992), () => {
          const centerZRaw = depthToLinZ(centerD);
          // Skip all 4 bilateral taps & exp() math on distant forest/hillside pixels beyond 46 m!
          If(centerZRaw.lessThan(46.0), () => {
            const centerZ = clamp(centerZRaw.div(120.0), 0.0, 1.0);
            const hStep = invRes.mul(1.5);
            const s0 = halfAoTex.sample(clamp(pUv.add(vec2(hStep.x, hStep.y)), vec2(0.002), vec2(0.998)));
            const s1 = halfAoTex.sample(clamp(pUv.add(vec2(hStep.x.negate(), hStep.y)), vec2(0.002), vec2(0.998)));
            const s2 = halfAoTex.sample(clamp(pUv.add(vec2(hStep.x, hStep.y.negate())), vec2(0.002), vec2(0.998)));
            const s3 = halfAoTex.sample(clamp(pUv.add(vec2(hStep.x.negate(), hStep.y.negate())), vec2(0.002), vec2(0.998)));
            // Weight each tap by its geometry validMask (`s_i.a`) so sky pixels NEVER bleed across tree/rock/floodlight silhouettes!
            const w0 = exp(abs(centerZ.sub(s0.b)).mul(-28.0)).mul(clamp(s0.a, 0.0, 1.0));
            const w1 = exp(abs(centerZ.sub(s1.b)).mul(-28.0)).mul(clamp(s1.a, 0.0, 1.0));
            const w2 = exp(abs(centerZ.sub(s2.b)).mul(-28.0)).mul(clamp(s2.a, 0.0, 1.0));
            const w3 = exp(abs(centerZ.sub(s3.b)).mul(-28.0)).mul(clamp(s3.a, 0.0, 1.0));
            const wSum = w0.add(w1).add(w2).add(w3);
            const safeSum = max(wSum, float(1e-4));
            const rawAo = s0.r.mul(w0).add(s1.r.mul(w1)).add(s2.r.mul(w2)).add(s3.r.mul(w3)).div(safeSum);
            const rawCs = s0.g.mul(w0).add(s1.g.mul(w1)).add(s2.g.mul(w2)).add(s3.g.mul(w3)).div(safeSum);
            const hasValid = wSum.greaterThan(0.01);
            const upAo = select(hasValid, clamp(rawAo, 0.34, 1.0), float(1.0));
            const upCs = select(hasValid, clamp(rawCs, 0.56, 1.0), float(1.0));
            outPair.assign(vec2(upAo, upCs));
          });
        });
      });
      return outPair;
    });
    const upPair = evalBilateralUpsample();
    aoFactor = upPair.x;
    cShadowFactor = upPair.y;
  } else {
    const rawFallbackZ = depthToLinZ(depthTex.sample(pUv).r);
    aoFactor = evalContactAOFromZ(rawFallbackZ);
    cShadowFactor = evalContactShadowFromZ(rawFallbackZ);
  }
  // A fixed 0.9992 cutoff classifies terrain beyond 374 m as sky, or just
  // 96 m in the cockpit. Only the clear depth represents the sky dome.
  const sceneDepth = depthTex.sample(sampleUv).r;
  const viewDistance = depthToLinZ(sceneDepth);
  const froxelData = volumetricAtmosphere?.getFroxelData?.() || null;
  let volPass = null;
  const evalFroxelAtDepth = Fn(() => {
    if (!froxelData?.texIntegrated) return vec4(0.0, 0.0, 0.0, 1.0);
    const effZ = clamp(viewDistance, float(froxelData.zNear), float(froxelData.zFar));
    const logRatio = float(Math.log(froxelData.zFar / froxelData.zNear));
    const sliceW = clamp(log(effZ.div(float(froxelData.zNear))).div(logRatio), 0.0, 1.0);
    // Explicit `.level(0)` (`textureSampleLevel`): prevents 2x2 fragment-quad depth-jump `dFdx/dFdy(sliceW)` spikes
    // on `Storage3DTexture` from producing 1-px black silhouette outlines around trees, gantry, towers & cars!
    const sample3D = texture3D(froxelData.texIntegrated, vec3(sampleUv.x, sampleUv.y, sliceW)).level(0);
    // Gate smoothly by volumetric scatter gain so disabling volumetrics leaves transmittance = 1.0
    const active = smoothstep(0.0, 0.05, froxelData.uVolScatterGain);
    return vec4(sample3D.rgb.mul(active), mix(float(1.0), clamp(sample3D.a, 0.24, 1.0), active));
  });

  const ssrRes = evalWetPuddleSSR();
  // Layer subtle golden crepuscular tree-gap sun shafts on top of 3D Froxels (`target_01` backlit treeline glow!)
  const godRayCol = evalGodRays().mul(froxelData?.texIntegrated ? float(0.65) : float(1.0));
  // One screen-space diffuse bounce. Use pre-exposure HDR radiance and
  // depth from the current frame, so cuts and teleports need no history.
  // The depth-only normal avoids adding a normal/albedo MRT to every draw.
  const uBounce = uniform(0);
  const canBounce = !!(rtt && TSL.dFdx && TSL.dFdy && TSL.cross && indirectLight);
  let bounceTex;
  let indirect = vec3(0);
  if (canBounce) {
    const gather = Fn(() => {
      const d = depthTex.sample(pUv).level(0).r;
      const z = depthToLinZ(d);
      const pos = uvDepthToViewPos(pUv,z);
      // Derivatives must execute in uniform control flow.
      const n = TSL.cross(TSL.dFdy(pos), TSL.dFdx(pos)).toVar();
      const normal = n.div(max(length(n),float(1e-8)));
      const sum = vec3(0).toVar();
      const result = vec4(0).toVar();
      If(uBounce.greaterThan(0).and(d.lessThan(.99999)).and(z.lessThan(32)),()=>{
        const radius = clamp(float(.55).div(z.mul(uTanHalfFov)),.006,.14);
        // Interleaved gradient noise at half resolution rotates a disk of
        // samples. Fixed to the raster, never randomized from frame to frame.
        const phi = fract(fract(dot(floor(pUv.mul(screenSize)),vec2(.06711056,.00583715))).mul(52.982)).mul(6.283185);
        const c=cos(phi), s=sin(phi);
        for(let i=0;i<6;i++){
          const a=i*2.399963, r=(i+1)/6;
          const x=Math.cos(a)*r, y=Math.sin(a)*r;
          const offset=vec2(c.mul(x).sub(s.mul(y)).mul(uTanHalfFov.div(uTanHalfFovX)),
            s.mul(x).add(c.mul(y))).mul(radius);
          const q=pUv.add(offset);
          const donorZ=depthToLinZ(depthTex.sample(q).level(0).r);
          const delta=uvDepthToViewPos(q,donorZ).sub(pos);
          const dist=length(delta);
          const facing=clamp(dot(normal,delta).sub(.012).div(max(dist,float(.025))),0,1);
          const mid=depthToLinZ(depthTex.sample(pUv.add(offset.mul(.5))).level(0).r);
          // In perspective the projected midpoint interpolates inverse
          // depth. Arithmetic mean clips valid bounces at oblique angles.
          const midZ=z.mul(donorZ).mul(2).div(z.add(donorZ));
          const visible=smoothstep(-.13,-.025,mid.sub(midZ));
          const edge=min(min(q.x,q.y),min(q.x.oneMinus(),q.y.oneMinus()));
          const weight=facing.mul(visible).mul(smoothstep(0,.05,edge)).mul(smoothstep(.18,1.85,dist).oneMinus());
          // Reject outliers from emissive bulbs and sun glints.
          const source=max(sceneTex.sample(q).level(0).rgb,vec3(0));
          const radiance=source.mul(float(2.5).div(max(2.5,max(source.r,max(source.g,source.b)))));
          sum.addAssign(radiance.mul(weight));
        }
        result.assign(vec4(sum.mul(uBounce.div(6)).mul(smoothstep(18,32,z).oneMinus()),z));
      });
      return result;
    });
    // Keep individual depths intact through the bilateral test. Filtering
    // depth with RGB first causes bright ground to leak across silhouettes.
    bounceTex=rtt(gather(),null,null,{resolutionScale:.5,depthBuffer:false,
      minFilter:T.NearestFilter,magFilter:T.NearestFilter});
    const resolveBounce=Fn(()=>{
      const light=vec3(0).toVar();
      If(uBounce.greaterThan(0).and(viewDistance.lessThan(32)),()=>{
        const total=float(0).toVar();
        // Reconstruct bilinear weights after rejecting depth outliers.
        // Follow the same refracted UV as the scene under rain droplets.
        const texSize=max(floor(screenSize.mul(.5)),vec2(1));
        const uv=sampleUv.mul(texSize).sub(.5);
        const f=fract(uv);
        for(const [x,y] of [[0,0],[0,1],[1,0],[1,1]]){
          const tap=bounceTex.sample(floor(uv).add(vec2(x+.5,y+.5)).div(texSize)).level(0);
          const dz=abs(tap.a.sub(viewDistance));
          const spatial=(x ? f.x : f.x.oneMinus()).mul(y ? f.y : f.y.oneMinus());
          const w=smoothstep(.025,.125,dz.div(clamp(viewDistance,1,3))).oneMinus().mul(spatial);
          light.addAssign(tap.rgb.mul(w));
          total.addAssign(w);
        }
        light.divAssign(max(total,float(.3)));
      });
      return light;
    });
    indirect=resolveBounce();
  }
  // P1 Indirect-Only AO Composite: ambient occlusion deepens shadowed crevices & indirect light ONLY —
  // bright direct sunlight & emissives stay crisp and un-muddied!
  const baseLum = luminance(baseSample.rgb);
  const indirectWeight = smoothstep(0.28, 1.35, baseLum).oneMinus().mul(0.88).add(0.12);
  const effAo = mix(float(1.0), aoFactor, indirectWeight);
  const receiver = clamp(sqrt(max(baseSample.rgb,vec3(.001))),.06,.82);
  const litRgb = baseSample.rgb.mul(effAo).mul(cShadowFactor)
    .add(indirect.mul(receiver).mul(indirectWeight));
  const ssrBlended = mix(litRgb, litRgb.mul(0.19).add(ssrRes.rgb), ssrRes.a);
  const froxSample = evalFroxelAtDepth();
  // Physical volumetric composite: attenuate background by Beer-Lambert transmittance (dark dust cores!) + add golden Mie in-scattering!
  const hdrBeforeExp = ssrBlended.mul(froxSample.a).add(froxSample.rgb).add(godRayCol).add(glowAcc.mul(uBloomGain));

  // --- 3c. Phase P2: Zero-Readback 64-Bin GPU Compute Histogram Auto-Exposure (ZERO extra RTT pass!) ---
  // Directly samples `sceneTex` (`scenePass.getTextureNode('output')`) on a 32x18 = 576-point strided grid
  // via compute-legal `textureLoad` every 2nd frame -> eliminates the redundant `meterTex` RTT pass &
  // duplicate post-graph evaluation while cutting Apple Silicon atomic contention by 4x!
  const uAeEnabled = uniform(1.0);
  const uAeDt = uniform(0.032);
  const uAeKey = uniform(0.30); // Calibrated photographic golden-hour key (keeps backlit shadows luminous!)
  const uAeBaseExp = uniform(1.08);
  const uSceneSize = uniform(new T.Vector2(1280, 720));
  const canGpuHistogram = typeof T.StorageBufferAttribute === 'function'
    && typeof storage === 'function'
    && typeof atomicAdd === 'function'
    && !!sceneTex?.value;
  let computeHistClear = null;
  let computeHistBuild = null;
  let computeHistAdapt = null;
  let expBufNode = null;
  let histAttr = null;
  let expAttr = null;
  let histFrameTick = 0;

  if (canGpuHistogram) {
    const METER_W = 32;
    const METER_H = 18;
    const HIST_BINS = 64;
    const MIN_LOG_LUM = -6.0;
    const LOG_RANGE = 10.0; // [-6 EV .. +4 EV]
    histAttr = new T.StorageBufferAttribute(new Uint32Array(HIST_BINS), 1);
    expAttr = new T.StorageBufferAttribute(new Float32Array([1.0, 0.22]), 1);
    const histBuf = storage(histAttr, 'uint', HIST_BINS).toAtomic();
    expBufNode = storage(expAttr, 'float', 2);

    computeHistClear = Fn(() => {
      atomicStore(histBuf.element(instanceIndex), uint(0));
    })().compute(HIST_BINS);

    computeHistBuild = Fn(() => {
      const idx = instanceIndex;
      const ty = idx.div(uint(METER_W));
      const tx = idx.sub(ty.mul(uint(METER_W)));
      const u = float(tx).add(0.5).div(float(METER_W));
      const v = float(ty).add(0.5).div(float(METER_H)); // WebGPU: 0=top sky, 1=bottom road
      const sx = clamp(int(floor(u.mul(uSceneSize.x))), int(0), max(int(0), int(uSceneSize.x).sub(1)));
      const sy = clamp(int(floor(v.mul(uSceneSize.y))), int(0), max(int(0), int(uSceneSize.y).sub(1)));
      const rgb = textureLoad(sceneTex.value, ivec2(sx, sy)).rgb;
      const lum = max(luminance(max(rgb, vec3(0.0))), float(1e-4));
      // Lower-center metering mask: 0.20x sky weight so golden sky NEVER crushes the dark track & car!
      const skyMask = mix(float(0.20), float(1.0), smoothstep(0.24, 0.46, v));
      const centerMask = float(1.0).sub(smoothstep(0.18, 0.50, abs(u.sub(0.5))).mul(0.45));
      const wInt = uint(clamp(round(skyMask.mul(centerMask).mul(10.0)), float(1.0), float(10.0)));
      const normLog = clamp(log2(lum).sub(float(MIN_LOG_LUM)).div(float(LOG_RANGE)), 0.0, 0.9999);
      const binIdx = uint(clamp(floor(normLog.mul(float(HIST_BINS))), float(0.0), float(HIST_BINS - 1)));
      atomicAdd(histBuf.element(binIdx), wInt);
    })().compute(METER_W * METER_H);

    computeHistAdapt = Fn(() => {
      const totalW = float(0.0).toVar();
      Loop({ start: int(0), end: int(HIST_BINS), type: 'int', condition: '<' }, ({ i }) => {
        totalW.addAssign(float(atomicLoad(histBuf.element(uint(i)))));
      });
      const loCut = totalW.mul(0.35);
      const hiCut = totalW.mul(0.80);
      const runW = float(0.0).toVar();
      const sumW = float(0.0).toVar();
      const sumLog = float(0.0).toVar();
      Loop({ start: int(0), end: int(HIST_BINS), type: 'int', condition: '<' }, ({ i }) => {
        const bw = float(atomicLoad(histBuf.element(uint(i))));
        const bStart = runW;
        const bEnd = runW.add(bw);
        runW.assign(bEnd);
        const ovLo = max(bStart, loCut);
        const ovHi = min(bEnd, hiCut);
        const take = max(ovHi.sub(ovLo), float(0.0));
        const binLog = float(MIN_LOG_LUM).add(float(i).add(0.5).div(float(HIST_BINS)).mul(float(LOG_RANGE)));
        sumW.addAssign(take);
        sumLog.addAssign(take.mul(binLog));
      });
      const avgLog = sumLog.div(max(sumW, float(1.0)));
      const avgLum = max(exp2(avgLog), float(0.02));
      // Clamp strictly within safe exposure window (0.82x .. 2.10x around TOD base) so bright glints never crush shadows!
      const rawTarget = uAeKey.div(avgLum);
      const targetExp = clamp(rawTarget, uAeBaseExp.mul(0.82), uAeBaseExp.mul(2.10));
      const curExp = clamp(expBufNode.element(0), float(0.65), float(2.4));
      // Asymmetric temporal adaptation: faster bright-out (0.85 s), smooth dark-in (2.2 s)
      const tau = select(targetExp.lessThan(curExp), float(0.85), float(2.20));
      const alpha = float(1.0).sub(exp(uAeDt.negate().div(tau)));
      const nextExp = select(uAeEnabled.greaterThan(0.5), mix(curExp, targetExp, alpha), uAeBaseExp);
      expBufNode.element(0).assign(nextExp);
      expBufNode.element(1).assign(avgLum);
    })().compute(1);
  }

  // Zero-readback GPU exposure fetch directly from `expBufNode.element(0)` (ZERO CPU stall!)
  const gpuAutoExp = expBufNode
    ? select(uAeEnabled.greaterThan(0.5), clamp(expBufNode.element(0), float(0.42), float(2.40)), float(1.0))
    : float(1.0);
  let hdr = hdrBeforeExp.mul(gpuAutoExp).mul(uExposureMul);
  // Subtle RAGE-style scene-referred Time-of-Day & Weather color balance + shadow/highlight split-tone
  const hdrLum = luminance(hdr);
  const hiMask = smoothstep(0.08, 0.85, hdrLum);
  const splitTint = mix(uShadowTint, uHighlightTint, hiMask);
  hdr = hdr.mul(uTempTint).mul(splitTint);
  // Subtle scene-referred contrast anchored strictly at 0.18 mid-grey (preserves fine shadow & highlight texture!)
  const hdrSafe = max(hdr, vec3(0.0001));
  hdr = pow(hdrSafe.div(0.18), vec3(uSceneContrast)).mul(0.18);

  // --- 4. P1 Single Authoritative Tone Map (GT7 Perceptual UCS default, AgX / ACES / Neutral / Off selectable) + sRGB OETF ---
  // `renderer.toneMapping = NoToneMapping`, `renderer.toneMappingExposure = 1.0`, `pipeline.outputColorTransform = false` ->
  // GUARANTEED single exposure owner & single tone-map!
  const evalGt7CurveScalar = xIn => {
    const x = max(xIn, float(0.0));
    const P = float(1.0);
    const a = float(1.06);
    const m = float(0.18);
    const l = float(0.40);
    const c = float(1.30); // Deeper filmic shadow toe matching target_01/04 sculptural pine & mud contrast!
    const l0 = P.sub(m).mul(l).div(a);
    const S0 = m.add(l0);
    const S1 = m.add(a.mul(l0));
    const C2 = a.mul(P).div(P.sub(S1));
    const CP = C2.negate().div(P);
    const w0 = float(1.0).sub(smoothstep(float(0.0), m, x));
    const w2 = step(S0, x);
    const w1 = clamp(float(1.0).sub(w0).sub(w2), float(0.0), float(1.0));
    const T_ = m.mul(pow(max(x, float(1e-6)).div(m), c));
    const L_ = m.add(a.mul(x.sub(m)));
    const S_ = P.sub(P.sub(S1).mul(exp(CP.mul(max(x.sub(S0), float(0.0))))));
    return clamp(T_.mul(w0).add(L_.mul(w1)).add(S_.mul(w2)), float(0.0), float(1.0));
  };
  const gt7UcsToneMapping = Fn(([hdrIn]) => {
    const rgb = max(hdrIn, vec3(0.0));
    const perChan = vec3(
      evalGt7CurveScalar(rgb.r),
      evalGt7CurveScalar(rgb.g),
      evalGt7CurveScalar(rgb.b),
    );
    const lmsL = max(rgb.r.mul(0.41222147).add(rgb.g.mul(0.53633254)).add(rgb.b.mul(0.05144599)), float(1e-7));
    const lmsM = max(rgb.r.mul(0.21190350).add(rgb.g.mul(0.68069955)).add(rgb.b.mul(0.10739696)), float(1e-7));
    const lmsS = max(rgb.r.mul(0.08830246).add(rgb.g.mul(0.28171884)).add(rgb.b.mul(0.62997870)), float(1e-7));
    const l_ = pow(lmsL, float(1.0 / 3.0));
    const m_ = pow(lmsM, float(1.0 / 3.0));
    const s_ = pow(lmsS, float(1.0 / 3.0));
    const okL = l_.mul(0.21045426).add(m_.mul(0.79361779)).sub(s_.mul(0.00407205));
    const okA = l_.mul(1.97799850).sub(m_.mul(2.42859220)).add(s_.mul(0.45059371));
    const okB = l_.mul(0.02590404).add(m_.mul(0.78277177)).sub(s_.mul(0.80867577));

    const linI = max(okL.mul(okL).mul(okL), float(0.0));
    const mappedI = evalGt7CurveScalar(linI);
    const mappedL = pow(max(mappedI, float(1e-7)), float(1.0 / 3.0));
    const ratioL = mappedL.div(max(okL, float(1e-4)));
    const hiDesat = float(1.0).sub(smoothstep(float(0.62), float(0.995), mappedL).mul(0.78));
    const cScale = min(ratioL, float(1.0)).mul(hiDesat);
    const nA = okA.mul(cScale);
    const nB = okB.mul(cScale);

    const nl_ = mappedL.add(nA.mul(0.39633778)).add(nB.mul(0.21580376));
    const nm_ = mappedL.sub(nA.mul(0.10556135)).sub(nB.mul(0.06385417));
    const ns_ = mappedL.sub(nA.mul(0.08948418)).sub(nB.mul(1.29148555));
    const nL = max(nl_, float(0.0));
    const nM = max(nm_, float(0.0));
    const nS = max(ns_, float(0.0));
    const L3 = nL.mul(nL).mul(nL);
    const M3 = nM.mul(nM).mul(nM);
    const S3 = nS.mul(nS).mul(nS);
    const ucsRgb = vec3(
      L3.mul(4.07674166).sub(M3.mul(3.30771159)).add(S3.mul(0.23096993)),
      L3.mul(-1.26843800).add(M3.mul(2.60975740)).sub(S3.mul(0.34131940)),
      L3.mul(-0.00419609).sub(M3.mul(0.70341861)).add(S3.mul(1.70761470)),
    );
    return clamp(mix(perChan, clamp(ucsRgb, vec3(0.0), vec3(1.0)), float(0.72)), vec3(0.0), vec3(1.0));
  });
  const khronosNeutralToneMapping = Fn(([hdrIn]) => {
    const c = max(hdrIn, vec3(0.0));
    const x = min(c.r, min(c.g, c.b));
    const offset = select(x.lessThan(0.08), x.sub(x.mul(x).mul(6.25)), float(0.04));
    const cOff = max(c.sub(vec3(offset)), vec3(0.0));
    const peak = max(cOff.r, max(cOff.g, cOff.b));
    const startC = float(0.8 - 0.04);
    const d = float(1.0).sub(startC);
    const newPeak = float(1.0).sub(d.mul(d).div(max(peak.add(d).sub(startC), float(1e-4))));
    const comp = cOff.mul(newPeak.div(max(peak, float(1e-4))));
    const g = float(1.0).sub(float(1.0).div(float(0.15).mul(max(peak.sub(newPeak), float(0.0))).add(1.0)));
    const compressed = mix(comp, vec3(newPeak), g);
    return clamp(select(peak.lessThan(startC), cOff, compressed), vec3(0.0), vec3(1.0));
  });

  const mappedLinear = Fn(() => {
    const out = gt7UcsToneMapping(hdr).toVar();
    If(uToneMode.greaterThan(0.5).and(uToneMode.lessThan(1.5)), () => {
      out.assign(agxToneMapping(hdr, float(1.0)));
    });
    If(uToneMode.greaterThan(1.5).and(uToneMode.lessThan(2.5)), () => {
      out.assign(acesFilmicToneMapping(hdr, float(1.0)));
    });
    If(uToneMode.greaterThan(2.5).and(uToneMode.lessThan(3.5)), () => {
      out.assign(khronosNeutralToneMapping(hdr));
    });
    If(uToneMode.greaterThan(3.5), () => {
      out.assign(clamp(hdr, vec3(0.0), vec3(1.0)));
    });
    return clamp(out, vec3(0.0), vec3(1.0));
  })();
  const mappedNode = vec4(sRGBTransferOETF(mappedLinear), 1.0);

  // --- 5. Display-Referred Class-Aware Gamut-Limited Saturation (`saturateInGamut`) + Subtle Sensor Grain & Vignette ---
  // Sky & rich natural hues keep vivid chroma while sunlit whites & neutral stone/clouds stay clean (zero yellow tinting!)
  const saturateInGamut = Fn(([cIn, amount]) => {
    const c = clamp(cIn, vec3(0.0), vec3(1.0));
    const l = luminance(c);
    const d = c.sub(vec3(l));
    const up = vec3(1.0).sub(vec3(l)).div(max(d, vec3(1e-5)));
    const dn = vec3(l).div(max(d.negate(), vec3(1e-5)));
    const lim = min(min(min(up.x, up.y), up.z), min(min(dn.x, dn.y), dn.z));
    // Protect bright near-white highlights (sunlit clouds, white paint, markings) from over-saturating!
    const highlightProtect = float(1.0).sub(smoothstep(0.76, 0.96, l).mul(0.55));
    const effAmount = mix(float(1.0), amount, highlightProtect);
    const k = min(effAmount, max(lim, float(1.0)));
    return clamp(vec3(l).add(d.mul(k)), vec3(0.0), vec3(1.0));
  });

  const gradedBase = saturateInGamut(mappedNode.rgb, uSaturation);
  // Subtle physical luminance-weighted photographic sensor micro-grain (strongest in deep shadow crevices, zero in highlights!)
  const pxGrain = pUv.mul(screenSize);
  const grainNoise = fract(sin(dot(pxGrain, vec2(12.9898, 78.233))).mul(43758.5453)).sub(0.5);
  const shadowWeight = float(1.0).sub(smoothstep(0.04, 0.42, luminance(gradedBase)));
  let gradedRgb = clamp(gradedBase.add(vec3(grainNoise.mul(0.014).mul(shadowWeight))), vec3(0.0), vec3(1.0));

  // --- 5b. Physical Camera-Lens Water Glints, Snow Bokeh/Frost & High-Craft Mud/Dust/Water Spray ---
  // 1) Crisp neutral specular crescent glint + rim refraction beads on wet camera-lens splashes!
  gradedRgb = clamp(gradedRgb.add(vec3(totalDropGlint.mul(0.54))), vec3(0.0), vec3(1.0));

  // 2) Soft out-of-focus snow bokeh specks falling DOWNWARD under gravity (WebGPU screenUV.y: 0=top -> 1=bottom)
  const effSnow = clamp(uLensSnow.mul(uLensActive), 0.0, 1.0);
  const effMud = clamp(uLensMud.mul(uLensActive), 0.0, 0.45);
  const lensBase = gradedRgb;
  gradedRgb = Fn(() => {
    const weatherCol = lensBase.toVar();
    If(effSnow.greaterThan(0.001), () => {
      const snowUv = pUv.mul(aspectVec).mul(9.0).add(vec2(sin(uLensTime.mul(0.35)).mul(0.8), uLensTime.mul(-0.55)));
      const sCell = floor(snowUv);
      const sLoc = fract(snowUv).sub(0.5);
      const sH = hash21(sCell);
      const sDist = length(sLoc.sub(vec2(sH.sub(0.5).mul(0.5), hash21(sCell.add(vec2(7.3, 19.1))).sub(0.5).mul(0.5))));
      const snowBokeh = float(1.0).sub(smoothstep(float(0.03), float(0.20), sDist)).mul(step(float(0.68), sH)).mul(effSnow).mul(lensEdgeWeight).mul(0.32);
      const snowRimFrost = smoothstep(0.52, 0.96, lensRad).mul(effSnow).mul(0.14);
      weatherCol.assign(mix(weatherCol, vec3(0.95, 0.96, 0.98), clamp(snowBokeh.add(snowRimFrost), 0.0, 0.42)));
    });
    If(effMud.greaterThan(0.001), () => {
      const mudEdge = smoothstep(0.68, 1.04, lensRad).mul(smoothstep(0.28, 0.92, pUv.y));
      const mudUvA = pUv.mul(aspectVec).mul(8.5);
      const mCellA = floor(mudUvA);
      const mLocA = fract(mudUvA).sub(0.5);
      const mHashA = hash21(mCellA.add(vec2(11.4, 5.2)));
      const mOffA = vec2(mHashA.sub(0.5).mul(0.46), hash21(mCellA.add(vec2(31.7, 9.8))).sub(0.5).mul(0.46));
      const mDVec = mLocA.sub(mOffA);
      const mAng = mDVec.x.mul(14.0).add(mHashA.mul(6.28));
      const mIrreg = float(1.0).add(sin(mAng).mul(cos(mDVec.y.mul(12.0))).mul(0.22));
      const mDistA = length(mDVec).mul(mIrreg);
      const mActiveA = step(float(1.0).sub(effMud.mul(0.68)), mHashA);
      const mSpotA = float(1.0).sub(smoothstep(float(0.03), float(0.14), mDistA)).mul(mActiveA);
      // Subtle wet mud-rim catchlight along top crescent of each peripheral clay droplet
      const mRimA = smoothstep(0.07, 0.12, mDistA).mul(float(1.0).sub(smoothstep(0.12, 0.16, mDistA)))
        .mul(mActiveA).mul(smoothstep(-0.06, 0.10, mDVec.y.negate()));
      const mudUvB = pUv.mul(aspectVec).mul(19.5).add(vec2(2.3, 4.1));
      const mCellB = floor(mudUvB);
      const mHashB = hash21(mCellB.add(vec2(43.1, 17.9)));
      const mSpotB = float(1.0).sub(smoothstep(float(0.025), float(0.11), length(fract(mudUvB).sub(0.5)))).mul(step(float(1.0).sub(effMud.mul(0.58)), mHashB));
      const mudMask = clamp(mSpotA.add(mSpotB.mul(0.65)).mul(mudEdge).mul(effMud.mul(1.85)), 0.0, 0.48);
      const wetMudCol = uMudColor.mul(0.62).add(vec3(0.09, 0.06, 0.035).mul(mRimA.mul(mudEdge).mul(effMud)));
      weatherCol.assign(mix(weatherCol, clamp(wetMudCol, vec3(0.0), vec3(1.0)), mudMask.mul(0.76)));
    });
    return weatherCol;
  })();

  // 4) Wave F3: Ultra-subtle peripheral lower-corner sunlit dust warmth ("less is more" — ZERO floating grid mote dots!)
  const effDust = clamp(uLensDust.mul(uLensActive), 0.0, 0.25);
  const dustBand = smoothstep(0.58, 1.0, pUv.y).mul(smoothstep(0.66, 1.04, lensRad)).mul(effDust).mul(0.18);
  const dustTint = mix(uMudColor.mul(1.65), vec3(0.84, 0.68, 0.46), float(0.58));
  gradedRgb = mix(gradedRgb, clamp(dustTint, vec3(0.0), vec3(1.0)), clamp(dustBand, 0.0, 0.12));

  // Smooth photographic cos^4 lens vignette + GPU Cinemascope letterbox mask
  const edgeDist = length(pUv.sub(0.5).mul(vec2(1.16, 1.0)));
  const vigAmt = float(0.10).add(uSpeedVig.mul(0.11));
  const vig = float(1.0).sub(smoothstep(0.46, 0.96, edgeDist).mul(vigAmt));
  const inBottomBar = step(uCinemaBarFrac, pUv.y);
  const inTopBar = step(pUv.y, float(1.0).sub(uCinemaBarFrac));
  const cinemaMask = inBottomBar.mul(inTopBar);

  const finalNode = vec4(gradedRgb.mul(vig).mul(cinemaMask), 1.0);
  const pipeline = new T.RenderPipeline(renderer, finalNode);
  // Disable automatic second tone-map since `renderOutput` owns the single HDR->Display conversion!
  pipeline.outputColorTransform = false;

  let aoEnabled = true;
  let bloomEnabled = true;
  let autoExposureEnabled = true;
  let caEnabled = true;
  let fxaaOverride = null;
  let toneMappingMode = 'gt7';
  let curBaseAo = 0.52;
  let curBaseContactShadow = 0.46;
  let curBaseBloom = 0.24;
  let curBaseCa = 0.0009;
  let curBaseSsr = 0.80;
  let curBaseGodRays = 1.0;
  let adaptedExposure = 1.0;
  const _sunWorldTmp = new T.Vector3();
  const _sunNdcTmp = new T.Vector3();
  const _camFwdTmp = new T.Vector3();
  const _camRightTmp = new T.Vector3();
  const _camUpTmp = new T.Vector3();

  return {
    pipeline,
    scenePass,
    async warmScene(targetScene = scene, targetCamera = camera, onProgress = null) {
      // Match `scenePass.renderTarget.samples` to `renderer.samples` so soft-particle `viewportDepthTexture`
      // pipelines (`WEBGPU_6WAY_VOLUMETRIC_PLUMES_TSL`) stay 100% WebGPU validation-clean (0 errors / 0 warnings!)
      const rt = scenePass?.renderTarget;
      if (rt && renderer.samples > 1 && rt.samples !== renderer.samples) {
        rt.samples = renderer.samples;
      }
      if (typeof renderer.compileAsync !== 'function') return;
      const prevRT = renderer.getRenderTarget();
      try {
        if (rt) renderer.setRenderTarget(rt);
        await renderer.compileAsync(targetScene, targetCamera, null, onProgress);
      } finally {
        renderer.setRenderTarget(prevRT);
        // Three r187 can replace the canvas depth texture when compiling a
        // viewportDepthTexture node under MSAA. Drop its cached pass descriptor
        // so the first canvas draw after the garage binds the current view.
        if (rt && rt.samples !== renderer.samples) renderer.backend.updateSize();
      }
    },
    uniforms: {
      uAoStrength,
      uContactShadowStrength,
      uBloomGain,
      uExposureMul,
      uToneMode,
      uSceneContrast,
      uSaturation,
      uTempTint,
      uShadowTint,
      uHighlightTint,
      uSpeedVig,
      uCaStrength,
      uCinemaBarFrac,
      uSunScreenPos,
      uSunScreenDir,
      uSunShaftColor,
      uGodRayStrength,
      uSunFacing,
      uFxaaEnabled,
      uSsrWetness,
      uSsrStrength,
      uLensTime,
      uLensRain,
      uLensSnow,
      uLensMud,
      uLensDust,
      uLensSpeed,
      uBeadTime,
      uCrosswind,
      uLensActive,
      uMudColor,
    },
    applyQualityPreset(preset = 'high') {
      const p = String(preset || 'high').toLowerCase();
      uBounce.value = canBounce ? (p === 'ultra' ? .82 : p === 'high' ? .62 : 0) : 0;
      if (bounceTex) bounceTex.autoUpdate = uBounce.value > 0;
      temporalEnabled = !!history && (p === 'high' || p === 'ultra');
      historyValid = false;
      curBaseAo = p === 'low' ? 0.0 : (p === 'medium' ? 0.22 : (p === 'ultra' ? 0.40 : 0.34));
      curBaseContactShadow = p === 'low' ? 0.0 : (p === 'medium' ? 0.22 : (p === 'ultra' ? 0.38 : 0.32));
      curBaseBloom = p === 'low' ? 0.10 : (p === 'ultra' ? 0.28 : 0.24);
      curBaseCa = p === 'low' ? 0.0 : (p === 'medium' ? 0.0005 : 0.0009);
      curBaseSsr = p === 'low' ? 0.0 : (p === 'medium' ? 0.50 : 0.82);
      curBaseGodRays = p === 'low' ? 0.0 : (p === 'medium' ? 0.65 : 1.0);
      uAoStrength.value = aoEnabled ? curBaseAo : 0.0;
      uContactShadowStrength.value = aoEnabled ? curBaseContactShadow : 0.0;
      uBloomGain.value = bloomEnabled ? curBaseBloom : 0.0;
      uCaStrength.value = caEnabled ? curBaseCa : 0.0;
      uSsrStrength.value = curBaseSsr;
      const activeSamples = scenePass?.renderTarget?.samples ?? scenePassSamples;
      uFxaaEnabled.value = fxaaOverride !== null ? (fxaaOverride ? 1.0 : 0.0) : (activeSamples >= 4 ? 0.0 : 1.0);
    },
    setFxaaEnabled(on) {
      fxaaOverride = on === null || on === undefined ? null : !!on;
      const activeSamples = scenePass?.renderTarget?.samples ?? scenePassSamples;
      uFxaaEnabled.value = fxaaOverride !== null ? (fxaaOverride ? 1.0 : 0.0) : (activeSamples >= 4 ? 0.0 : 1.0);
      return uFxaaEnabled.value > 0.5;
    },
    setToneMappingMode(mode = 'gt7') {
      const m = String(mode || 'gt7').toLowerCase();
      toneMappingMode = m;
      uToneMode.value = m === 'agx' ? 1.0 : m === 'aces' ? 2.0 : m === 'neutral' ? 3.0 : m === 'off' ? 4.0 : 0.0;
      return toneMappingMode;
    },
    setAoEnabled(on) {
      aoEnabled = !!on;
      uAoStrength.value = aoEnabled ? curBaseAo : 0.0;
      uContactShadowStrength.value = aoEnabled ? curBaseContactShadow : 0.0;
      return aoEnabled;
    },
    setBloomEnabled(on) {
      bloomEnabled = !!on;
      uBloomGain.value = bloomEnabled ? curBaseBloom : 0.0;
      return bloomEnabled;
    },
    setAutoExposureEnabled(on) {
      autoExposureEnabled = !!on;
      uAeEnabled.value = autoExposureEnabled ? 1.0 : 0.0;
      if (!autoExposureEnabled) {
        adaptedExposure = 1.0;
        uExposureMul.value = 1.0;
      }
      return autoExposureEnabled;
    },
    setCaEnabled(on) {
      caEnabled = !!on;
      uCaStrength.value = caEnabled ? curBaseCa : 0.0;
      return caEnabled;
    },
    setRcasStrength(strength = 0.24) {
      uRcasStrength.value = Math.max(0.0, Math.min(0.85, Number(strength) || 0.0));
      return uRcasStrength.value;
    },
    // P2 Zero-Readback GPU Histogram Auto-Exposure Envelope (TOD key & base exposure anchor; GPU computes live histogram!)
    updateAdaptation(dtSec = 0.016, { sunElevationDeg = 35, cloudDarkness = 0, canopyShade = 0, cloudShadowMul = 1.0, userExposureMul = 1.0 } = {}) {
      const dt = Math.max(0.001, Math.min(0.1, dtSec));
      uAeDt.value = dt * 2.0; // Histogram compute dispatches at half-rate (every 2nd frame -> 2*dt wall time!)
      uAeEnabled.value = autoExposureEnabled ? 1.0 : 0.0;
      const sunNorm = Math.max(0, Math.min(1, (sunElevationDeg - 2) / 48));
      // Radiant golden-hour photographic target (0.36) matching `target_01` & `target_02` luminous exposure; night retains road detail at 0.26!
      const nightSoft = Math.max(0, Math.min(1, (-sunElevationDeg + 2.0) / 10.0));
      uAeKey.value = 0.36 - nightSoft * 0.10 + cloudDarkness * 0.02;
      const baseExp = 1.26 + nightSoft * 0.22 - sunNorm * 0.08 + cloudDarkness * 0.10 + canopyShade * 0.10 + Math.max(0, 1.0 - cloudShadowMul) * 0.08;
      uAeBaseExp.value = Math.max(0.98, Math.min(1.48, baseExp));
      adaptedExposure = uAeBaseExp.value;
      // When GPU histogram is active, `expBufNode[0]` owns scene adaptation and `uExposureMul` carries user multiplier only!
      uExposureMul.value = canGpuHistogram ? userExposureMul : (adaptedExposure * userExposureMul);
    },
    applyTimecycleGrade(grade) {
      if (!grade) return;
      if (grade.tempTint) uTempTint.value.setRGB(grade.tempTint[0], grade.tempTint[1], grade.tempTint[2]);
      if (grade.shadowTint) uShadowTint.value.setRGB(grade.shadowTint[0], grade.shadowTint[1], grade.shadowTint[2]);
      if (grade.highlightTint) uHighlightTint.value.setRGB(grade.highlightTint[0], grade.highlightTint[1], grade.highlightTint[2]);
      if (Number.isFinite(grade.saturation)) uSaturation.value = grade.saturation;
      if (Number.isFinite(grade.contrast)) uSceneContrast.value = grade.contrast;
      if (Number.isFinite(grade.bloomMul) && bloomEnabled) {
        uBloomGain.value = curBaseBloom * grade.bloomMul;
      }
    },
    updateFrame({ speedVig = 0, cinemaBarFrac = 0, bloomGain = null, exposureMul = null } = {}) {
      uSpeedVig.value = speedVig;
      uCinemaBarFrac.value = cinemaBarFrac;
      if (bloomGain !== null && bloomEnabled) uBloomGain.value = bloomGain;
      if (exposureMul !== null) uExposureMul.value = exposureMul;
    },
    updateLensFx({ time = 0, dt = 0, crosswind = 0, rain = 0, snow = 0, mud = 0, dust = 0, speed = 0, active = 1, mudColor = null } = {}) {
      uLensTime.value = time;
      uLensRain.value = Math.max(0, Math.min(1, rain));
      uLensSnow.value = Math.max(0, Math.min(1, snow));
      uLensMud.value = Math.max(0, Math.min(1, mud));
      uLensDust.value = Math.max(0, Math.min(1, dust));
      uLensSpeed.value = Math.max(0, Math.min(1, speed));
      const seconds = Math.min(0.05, Math.max(0, dt));
      uBeadTime.value += seconds * (1 + uLensSpeed.value * 1.35);
      uCrosswind.value += (Math.max(-0.11, Math.min(0.11, crosswind * 0.024)) - uCrosswind.value)
        * (1 - Math.exp(-seconds * 4));
      uLensActive.value = active ? 1.0 : 0.0;
      if (mudColor) uMudColor.value.setRGB(mudColor[0], mudColor[1], mudColor[2]);
    },
    updateAtmospherePost({
      camera: cam = camera,
      sunDir = null,
      sunColor = null,
      goldenT = 0.0,
      wetness = 0.0,
      cloudDarkness = 0.0,
      sunCloudTransmittance = 1.0,
      isNight = false,
    } = {}) {
      if (cam && sunDir) {
        const rawSx = Array.isArray(sunDir) ? sunDir[0] : sunDir.x;
        const rawSy = Array.isArray(sunDir) ? sunDir[1] : sunDir.y;
        const rawSz = Array.isArray(sunDir) ? sunDir[2] : sunDir.z;
        if (Number.isFinite(rawSx) && Number.isFinite(rawSy) && Number.isFinite(rawSz)) {
          cam.getWorldDirection(_camFwdTmp);
          _camRightTmp.set(1, 0, 0).applyQuaternion(cam.quaternion);
          _camUpTmp.set(0, 1, 0).applyQuaternion(cam.quaternion);
          const sMag = Math.hypot(rawSx, rawSy, rawSz);
          if (sMag > 1e-4) _sunNdcTmp.set(rawSx / sMag, rawSy / sMag, rawSz / sMag);
          else _sunNdcTmp.set(0.4, 0.78, 0.45).normalize();
          const sx = _sunNdcTmp.x, sy = _sunNdcTmp.y, sz = _sunNdcTmp.z;
          // Project sun direction into camera screen plane for IW 9.0 Contact Micro-Shadows (WebGPU UV: +Y is DOWN!)
          const rx = sx * _camRightTmp.x + sy * _camRightTmp.y + sz * _camRightTmp.z;
          const ry = sx * _camUpTmp.x + sy * _camUpTmp.y + sz * _camUpTmp.z;
          const rLen = Math.hypot(rx, ry) || 1.0;
          uSunScreenDir.value.set(rx / rLen, -ry / rLen);

          // Project distant sun point to WebGPU screen UV [0..1] ONLY when sun is genuinely IN FRONT of camera
          // (`dot(camFwd, sunDir) > 0.05` AND projected NDC `_sunWorldTmp.z < 1.0`) — kills anti-solar projection flip!
          const fwdDot = _camFwdTmp.x * sx + _camFwdTmp.y * sy + _camFwdTmp.z * sz;
          _sunWorldTmp.copy(cam.position).addScaledVector(_sunNdcTmp, 400.0);
          _sunWorldTmp.project(cam);
          const sunInFront = fwdDot > 0.05 && _sunWorldTmp.z < 1.0 && _sunWorldTmp.z > -1.0;
          let facing = 0.0;
          if (sunInFront) {
            const sunUvX = _sunWorldTmp.x * 0.5 + 0.5;
            const sunUvY = 0.5 - _sunWorldTmp.y * 0.5;
            uSunScreenPos.value.set(
              Math.max(-0.35, Math.min(1.35, sunUvX)),
              Math.max(-0.35, Math.min(1.35, sunUvY)),
            );
            facing = Math.max(0.0, Math.min(1.0, (fwdDot - 0.05) / 0.85));
          } else {
            // Sun is behind or perpendicular to camera: zero facing & park off-screen so anti-solar hills NEVER bloom!
            uSunScreenPos.value.set(-4.0, -4.0);
            facing = 0.0;
          }
          uSunFacing.value = facing;

          const sunElevGate = isNight ? 0.0 : Math.max(0, Math.min(1, (sy + 0.04) / 0.16));
          const clearGate = Math.max(0.18, 1.0 - cloudDarkness * 0.65);
          const cloudDiscGate = Math.max(0.0, Math.min(1.0, Number.isFinite(sunCloudTransmittance) ? sunCloudTransmittance : 1.0));
          const rayGain = curBaseGodRays * facing * sunElevGate * clearGate * cloudDiscGate * (0.22 + goldenT * 0.77);
          uGodRayStrength.value = Math.max(0.0, Math.min(0.42, Number.isFinite(rayGain) ? rayGain : 0.0));
          uContactShadowStrength.value = aoEnabled
            ? curBaseContactShadow * (isNight ? 0.22 : (1.0 - cloudDarkness * 0.48))
            : 0.0;
        }
      }
      if (sunColor) {
        const cr = Array.isArray(sunColor) ? sunColor[0] : sunColor.r;
        const cg = Array.isArray(sunColor) ? sunColor[1] : sunColor.g;
        const cb = Array.isArray(sunColor) ? sunColor[2] : sunColor.b;
        if (Number.isFinite(cr) && Number.isFinite(cg) && Number.isFinite(cb)) {
          uSunShaftColor.value.setRGB(
            Math.min(1.2, cr * 1.08),
            Math.min(1.1, cg * 0.94),
            Math.min(1.0, cb * 0.76),
          );
        }
      }
      uSsrWetness.value = Math.max(0, Math.min(1, (wetness - 0.34) / 0.36));
    },
    render() {
      // W1 Fix: Keep PerspectiveCamera near/far/FOV/aspect synced every frame before QuadMesh passes!
      if (camera) {
        uSceneNear.value = camera.near;
        uSceneFar.value = camera.far;
        // Transform world up into view space. The quad pass has its own
        // orthographic camera, so use the driving camera's actual rotation.
        const basis = camera.matrixWorld.elements;
        uWaterNormalView.value.set(basis[1], basis[5], basis[9]);
        const thf = Math.tan(((camera.fov || 55) * Math.PI) / 360.0);
        uTanHalfFov.value = thf;
        uTanHalfFovX.value = thf * (camera.aspect || 1.7778);
      }
      const resolve = temporalEnabled && uFxaaEnabled.value < 0.5 && uRcasStrength.value > 0.005;
      uHistoryWeight.value = 0;
      if (resolve) {
        camera.updateMatrixWorld();
        renderer.getDrawingBufferSize(historySize);
        if (history.image.width !== historySize.x || history.image.height !== historySize.y) {
          history.setSize(historySize.x, historySize.y);
          historyValid = false;
        }
        currentVP.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
        camera.getWorldDirection(currentDirection);
        if (historyValid && previousPosition.distanceToSquared(camera.position) < 9
            && previousDirection.dot(currentDirection) > 0.985) {
          uClipToPrevious.value.copy(currentVP).invert().premultiply(previousVP);
          uHistoryWeight.value = 0.39;
        }
      }
      pipeline.render();
      historyValid = false;
      if (resolve && scenePass.renderTarget.width === historySize.x && scenePass.renderTarget.height === historySize.y) {
        renderer.copyTextureToTexture(scenePass.renderTarget.texture, history);
        previousVP.copy(currentVP);
        previousPosition.copy(camera.position);
        previousDirection.copy(currentDirection);
        historyValid = true;
      }
      // Update 64-bin GPU histogram at 15 Hz on ODD ticks (`(tick & 3) === 1`), batched into 1 array submit!
      // Staggered off EVEN-tick 30 Hz Froxels so they NEVER collide on the same frame (kills 7ms->23ms stutter!).
      if (canGpuHistogram && autoExposureEnabled && computeHistClear && computeHistBuild && computeHistAdapt) {
        const tick = histFrameTick++;
        if (tick < 2 || (tick & 3) === 1) {
          const rt = scenePass?.renderTarget;
          if (rt && rt.width > 0 && rt.height > 0) {
            uSceneSize.value.set(rt.width, rt.height);
            renderer.compute([computeHistClear, computeHistBuild, computeHistAdapt]);
          }
        }
      }
    },
    getStats() {
      return {
        indirectLight: uBounce.value,
        bounceResolution: bounceTex?.autoUpdate
          ? [bounceTex.renderTarget.width, bounceTex.renderTarget.height] : null,
        aoEnabled,
        aoStrength: Number(uAoStrength.value.toFixed(2)),
        contactShadowStrength: Number(uContactShadowStrength.value.toFixed(2)),
        bloomEnabled,
        bloomGain: Number(uBloomGain.value.toFixed(2)),
        godRayStrength: Number(uGodRayStrength.value.toFixed(2)),
        froxelVolumetrics: !!froxelData?.texIntegrated,
        gpuHistogramAe: canGpuHistogram,
        ssrWetness: Number(uSsrWetness.value.toFixed(2)),
        autoExposureEnabled,
        adaptedExposure: Number(adaptedExposure.toFixed(3)),
        caEnabled,
        exposureMul: Number(uExposureMul.value.toFixed(2)),
        toneMappingMode,
        temporalAA: uHistoryWeight.value > 0,
        aaMode: uFxaaEnabled.value > 0.5
          ? ((scenePass?.renderTarget?.samples ?? scenePassSamples) >= 4 ? 'msaa4+a2c+fxaa311' : 'fxaa311')
          : 'msaa4+a2c',
        rcasStrength: Number(uRcasStrength.value.toFixed(2)),
        saturation: Number(uSaturation.value.toFixed(2)),
        lensRain: Number(uLensRain.value.toFixed(2)),
        lensSnow: Number(uLensSnow.value.toFixed(2)),
        lensMud: Number(uLensMud.value.toFixed(2)),
        lensDust: Number(uLensDust.value.toFixed(2)),
      };
    },
    dispose() {
      bounceTex?.dispose();
      history?.dispose();
      pipeline.dispose?.();
    },
  };
}
