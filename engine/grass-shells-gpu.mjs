// 12-layer 3D Volumetric Short-Grass Shell Carpet (Forza Horizon / Viva Pinata / Shadow of the Colossus style)
// Pure Three.js r187 WebGPU + TSL (ZERO WebGL fallback, 1 single InstancedMesh draw call).
//
// Renders a dense, physically extruded short-grass carpet (~800 curving 3D blades/m²) across the
// entire infield meadow so the ground NEVER reads as a flat painted green texture, even viewed
// steeply from chase camera or up close! Synchronized millimeter-exact to the live deformable
// soft-terrain heightfield, with elastic vehicle crush (`foliageInteraction`), organic wind ripples,
// and permanent ragged bare-earth trenches wherever spinning tyres tear the turf out (`sampleTurfTear`).

import { createTslCommon } from './tsl-common.mjs';

/**
 * Build a cropped infield-only plane geometry (discarding triangles outside the grass boundary)
 * so every shell triangle spends 100% of its GPU budget on real infield turf.
 */
export function buildCroppedTurfShellGeom(T, {
  worldBounds,
  segX = 144,
  segZ = 72,
  includePointFn = null,
} = {}) {
  const w = worldBounds.maxX - worldBounds.minX;
  const h = worldBounds.maxY - worldBounds.minY;
  const cx = (worldBounds.minX + worldBounds.maxX) * 0.5;
  const cz = -(worldBounds.minY + worldBounds.maxY) * 0.5;

  const geom = new T.PlaneGeometry(w, h, segX, segZ);
  geom.rotateX(-Math.PI / 2);
  geom.translate(cx, 0, cz);

  if (typeof includePointFn === 'function' && geom.index) {
    const pos = geom.attributes.position;
    const oldIdx = geom.index.array;
    const kept = [];
    for (let i = 0; i < oldIdx.length; i += 3) {
      const a = oldIdx[i], b = oldIdx[i + 1], c = oldIdx[i + 2];
      // Three.js (wx, wz) -> Blender (bx = wx, by = -wz)
      const keep =
        includePointFn(pos.getX(a), -pos.getZ(a)) ||
        includePointFn(pos.getX(b), -pos.getZ(b)) ||
        includePointFn(pos.getX(c), -pos.getZ(c));
      if (keep) kept.push(a, b, c);
    }
    geom.setIndex(kept);
  }
  geom.computeBoundingSphere?.();
  return geom;
}

/**
 * Create the 1-draw-call multi-shell 3D volumetric short-grass carpet.
 *
 * @returns {{ mesh, geom, material, getStats(), dispose() }}
 */
export function createGrassShellsGpu(T, TSL, options = {}) {
  const {
    name = 'PLACERVILLE_GRASS_SHELLS_GPU',
    worldBounds,
    maskTex,
    heightTex = null,
    sampleGroundHeight = null,
    includePointFn = null,
    shellCount = 12,
    turfHeightM = 0.088, // Tight 7.3 mm inter-shell pitch -> zero horizontal slice lines up close; 3D blades carry tall tussocks!
    segX = 144,
    segZ = 72,
    uTime,
    uWind,
    uSunDir,
    uDaylight = null,
    cloudUniforms = null,
    uWetness = null,
    uSnowCover = null,
    foliageInteraction = null,
    sampleTurfTear = null,
  } = options;

  if (!worldBounds || !maskTex) {
    throw new Error('createGrassShellsGpu: worldBounds and maskTex are required');
  }

  const {
    float, vec2, vec3, vec4, uniform, instanceIndex, varying, texture,
    positionLocal, positionWorld, cameraPosition, transformNormalToView,
    floor, fract, sin, cos, dot, length, normalize, max, min, clamp, mix, smoothstep, pow, abs,
  } = TSL;

  const common = createTslCommon(TSL);
  const { hash21, hash22, fbm2, evalOrganicWind, evalCloudShadow } = common;

  const geom = buildCroppedTurfShellGeom(T, { worldBounds, segX, segZ, includePointFn });
  const mat = new T.MeshStandardNodeMaterial();
  mat.name = `${name}_TSL`;
  mat.side = T.DoubleSide;
  mat.metalness = 0.0;
  mat.envMapIntensity = 0.14;
  // Native WebGPU 4x MSAA alpha-to-coverage gives crisp, silky volumetric grass silhouettes without sorting bugs!
  mat.alphaToCoverage = true;
  mat.alphaTest = 0.24;

  const uBounds = uniform(new T.Vector4(
    worldBounds.minX,
    worldBounds.minY,
    worldBounds.maxX - worldBounds.minX,
    worldBounds.maxY - worldBounds.minY,
  ));
  const uBaseY = uniform(heightTex?.userData?.baseY ?? 0);
  const uTurfHeight = uniform(turfHeightM);
  const uShellCount = uniform(shellCount);

  // Normalized shell height fraction (0.04..0.96 so shell 0 sits cleanly above the ground plane)
  const shellH = float(instanceIndex).add(0.45).div(uShellCount);
  const shellH2 = shellH.mul(shellH);

  // Vertex stage: exact live ground height + organic wind sway + live vehicle crush bending!
  const vWX = positionLocal.x;
  const vWZ = positionLocal.z;
  const vXZ = vec2(vWX, vWZ);
  const vBakeUV = vec2(
    clamp(vWX.sub(uBounds.x).div(uBounds.z), 0.0, 1.0),
    clamp(vWZ.negate().sub(uBounds.y).div(uBounds.w), 0.0, 1.0),
  );

  let groundY;
  if (typeof sampleGroundHeight === 'function') {
    groundY = sampleGroundHeight(vWX, vWZ);
  } else if (heightTex) {
    groundY = texture(heightTex, vBakeUV).level(0).x.add(uBaseY);
  } else {
    groundY = float(0.0);
  }

  // Coherent organic travelling wind waves across all 12 volumetric turf shells (subtle in clear, lively in windy/storm!)
  const windXZ = evalOrganicWind(vXZ, uTime, uWind, {
    baseAmp: 0.078,
    gustScale: 0.052,
    gustSpeed: 0.26,
    swayFreq: 0.76,
    flutterAmp: 0.015,
    flutterFreq: 2.75,
  }).mul(shellH2);

  // Live elastic car crush & push-aside across all 12 shells!
  let pushXZ = vec2(0.0, 0.0);
  let vCrush = float(0.0);
  if (foliageInteraction?.sampleBend) {
    const fb = foliageInteraction.sampleBend(vXZ);
    if (fb && fb.dirX !== undefined) {
      const amount = clamp(max(fb.bend, fb.damage.mul(0.72)), 0.0, 1.0);
      vCrush = clamp(max(fb.damage, fb.bend.mul(0.65)), 0.0, 1.0);
      pushXZ = vec2(fb.dirX, fb.dirZ).mul(amount).mul(shellH2).mul(0.18);
    } else if (fb) {
      vCrush = clamp(fb.y, 0.0, 1.0);
      pushXZ = vec2(fb.x, fb.z).mul(shellH2).mul(0.18);
    }
  }

  // Squash shell stack down under rolling tyres; keep minimum 1.4 cm lift above dirt so zero Z-fighting!
  const squash = float(1.0).sub(vCrush.mul(0.68));
  const yLift = float(0.006).add(shellH.mul(uTurfHeight).mul(squash));
  mat.positionNode = vec3(
    vWX.add(windXZ.x).add(pushXZ.x),
    groundY.add(yLift),
    vWZ.add(windXZ.y).add(pushXZ.y),
  );

  const vShellH = varying(shellH, 'vTurfShellH');
  const vCrushVar = varying(vCrush, 'vTurfCrush');
  const vWindXZ = varying(windXZ, 'vTurfWindXZ');

  // --- Fragment stage: 2-octave rotated 3D curving grass blades + volumetric root AO ---
  const wPos = positionWorld;
  const wXZ = vec2(wPos.x, wPos.z);
  const fBakeUV = vec2(
    clamp(wXZ.x.sub(uBounds.x).div(uBounds.z), 0.0, 1.0),
    clamp(wXZ.y.negate().sub(uBounds.y).div(uBounds.w), 0.0, 1.0),
  );
  const mS = texture(maskTex, fBakeUV);
  const density = mS.x;
  const thatchW = mS.z;

  // Live permanent power-slide tear-out (cuts a ragged 13 cm vertical turf wall along every tyre trench!)
  let tearVal = float(0.0);
  if (typeof sampleTurfTear === 'function') {
    tearVal = clamp(sampleTurfTear(wXZ), 0.0, 1.0);
  }

  // @SamGCoder Multi-Species Botanical Patchwork (REF-09, REF-10, REF-11!):
  // 1) Organic bare sandy-dirt pockets (100% synced to `soft-terrain-gpu.mjs` so grass thins naturally onto bare earth!)
  // 2) Tall irregular dark-emerald bunchgrass tussocks bursting above a shorter clover/turf mat
  const macroPatch = fbm2(wXZ.mul(0.072).add(vec2(4.7, 9.2)));
  const mesoPatch = fbm2(wXZ.mul(0.28).add(vec2(13.1, 2.8)));
  const clumpField = fbm2(wXZ.mul(0.68).add(vec2(21.4, 7.9)));
  const bareDirtPocket = smoothstep(0.66, 0.84, fbm2(wXZ.mul(0.13).add(vec2(23.1, 9.4))));
  const pocketKeep = float(1.0).sub(bareDirtPocket.mul(0.94));
  const tussockMask = smoothstep(0.34, 0.80, clumpField);
  const macroH = mix(float(0.38), float(1.38), tussockMask.mul(0.66).add(macroPatch.mul(0.34)))
    .mul(mix(float(0.22), float(1.0), pocketKeep));

  // Helper: evaluate one rotated cellular layer of curved, tapered, ribbon-shaped 3D grass blades
  const evalBladeLayer = (uvCoord, baseRad, curlAmt, minTop, maxTop, seedOff) => {
    const cell = floor(uvCoord);
    const loc = fract(uvCoord);
    const h2 = hash22(cell.add(seedOff));
    const h3 = hash21(cell.mul(1.73).add(vec2(seedOff + 7.1, seedOff + 19.3)));

    // Organic anchor jitter inside cell + per-blade orientation angle
    const center = h2.mul(0.50).add(0.25);
    const ang = h3.mul(6.2831853);
    const bDir = vec2(cos(ang), sin(ang));
    const bPerp = vec2(sin(ang).negate(), cos(ang));

    // Parabolic 3D curl along bDir as shell rises -> blades genuinely arch in 3D instead of straight pegs!
    const arch = vShellH.mul(vShellH).mul(curlAmt);
    const delta = loc.sub(center).sub(bDir.mul(arch));

    // Elongated flat-ribbon blade cross-section (2.4:1 aspect ratio -> crisp grass blades, NOT polka dots!)
    const along = dot(delta, bDir);
    const across = dot(delta, bPerp);
    const bDist = length(vec2(along.mul(0.56), across.mul(1.36)));

    // Per-blade organic height limit modulated by meadow density & macro growth patches
    const bTop = mix(float(minTop), float(maxTop), h2.x.mul(0.55).add(h3.mul(0.45)))
      .mul(macroH)
      .mul(clamp(density.mul(1.25), 0.0, 1.0));

    // Taper smoothly to a sharp point as shell approaches bTop (strictly ascending smoothstep!)
    const tNorm = clamp(vShellH.div(max(float(0.05), bTop)), 0.0, 1.25);
    const alive = smoothstep(float(0.92), float(1.06), tNorm).oneMinus();
    const rad = float(baseRad).mul(pow(max(float(0.001), float(1.0).sub(clamp(tNorm, 0.0, 0.99))), float(0.78)));
    const cov = smoothstep(rad.mul(0.38), rad.add(0.015), bDist).oneMinus().mul(alive);
    return { cov, h2, h3, bDir, bTop };
  };

  // Shift blade lookup slightly against wind for coherent micro-sway
  const bladeXZ = wXZ.sub(vWindXZ.mul(0.35));
  // Layer A (rotated 23 deg, 14.5 cells/m): fuller lush meadow grass blades
  const uvA = vec2(
    bladeXZ.x.mul(0.9205).sub(bladeXZ.y.mul(0.3907)),
    bladeXZ.x.mul(0.3907).add(bladeXZ.y.mul(0.9205)),
  ).mul(14.5);
  // Layer B (rotated 67 deg, 23.5 cells/m): dense fine lawn-turf blades filling every gap!
  const uvB = vec2(
    bladeXZ.x.mul(0.3907).sub(bladeXZ.y.mul(0.9205)),
    bladeXZ.x.mul(0.9205).add(bladeXZ.y.mul(0.3907)),
  ).mul(23.5).add(vec2(17.3, 9.1));

  const layA = evalBladeLayer(uvA, 0.56, 0.34, 0.44, 1.18, 3.1);
  const layB = evalBladeLayer(uvB, 0.62, 0.26, 0.32, 0.96, 11.7);

  const bladeCov = max(layA.cov, layB.cov);

  // Dense mossy root-thatch on bottom 4 shells so there are ZERO horizontal slice gaps up close!
  const rootFill = smoothstep(0.04, 0.36, vShellH).oneMinus().mul(0.92).mul(smoothstep(0.18, 0.55, density));
  let alpha = clamp(max(bladeCov, rootFill), 0.0, 1.0);

  // Organic bare-earth pocket thinning & meadow edge feather (REF-09 & REF-11 — NEVER painted green carpet!)
  const edgeFade = smoothstep(0.08, 0.42, density.add(mesoPatch.sub(0.5).mul(0.24))).mul(pocketKeep);
  alpha = alpha.mul(edgeFade);

  // Permanent ragged power-slide turf tear-out: rips ALL 12 shells cleanly down to dirt!
  const tearJitter = layA.h3.mul(0.26).add(mesoPatch.mul(0.14));
  const tearCut = smoothstep(float(0.14).add(tearJitter), float(0.34).add(tearJitter), tearVal).oneMinus();
  alpha = alpha.mul(tearCut);

  // Smoothly soften top shells beyond 75 m to prevent distant grazing shimmer
  const camDist = length(cameraPosition.sub(wPos));
  const farSoft = smoothstep(55.0, 95.0, camDist).oneMinus();
  const distKeep = mix(float(1.0), smoothstep(0.35, 0.85, vShellH).oneMinus(), farSoft.oneMinus().mul(0.65));
  alpha = alpha.mul(distKeep);

  // --- 2B Rugged California Foothill Bunchgrass & Thatch Palette ---
  // Emerald fescue tussock cores + warm Sierra olive patches + ~20% golden straw/wild-oat tips + rare yellow dandelions!
  const bladeVar = layA.h2.y.mul(0.55).add(layB.h2.x.mul(0.45));
  const emeraldCol = vec3(0.032, 0.165, 0.020);
  const freshCol = vec3(0.095, 0.190, 0.028);
  const oliveCol = vec3(0.145, 0.160, 0.036);
  const dryStrawCol = vec3(0.315, 0.240, 0.088);
  const tipWarm = vec3(0.255, 0.235, 0.068);

  // Tussock clumps stay rich emerald/fresh; between-clump hollows lean warm olive & dry straw thatch!
  let col = mix(oliveCol, emeraldCol, smoothstep(0.18, 0.82, tussockMask.mul(0.65).add(bladeVar.mul(0.35))));
  col = mix(col, freshCol, smoothstep(0.25, 0.85, macroPatch.mul(0.60).add(bladeVar.mul(0.40))).mul(0.55));

  // Sun-dried ~20% golden wild-oat & straw blades concentrated on dry patches & upper tips
  const tipMask = smoothstep(0.46, 1.0, vShellH);
  col = mix(col, tipWarm, tipMask.mul(mix(float(0.18), float(0.48), bladeVar)));
  const dryPatch = smoothstep(0.46, 0.84, macroPatch.oneMinus().mul(0.65).add(mesoPatch.mul(0.35)));
  const dryBlade = smoothstep(0.64, 0.90, layA.h3).mul(mix(float(0.45), float(1.0), dryPatch.add(thatchW.mul(0.4))));
  col = mix(col, dryStrawCol, clamp(dryBlade.mul(mix(float(0.35), float(0.95), tipMask)), 0.0, 0.92));

  // @SamGCoder multi-species canopy specks (REF-09 & REF-10!):
  // 1) Peppered tiny white micro-clover blossoms in lower/mid lush pockets
  // 2) Occasional yellow foothill dandelion specks in tussocks
  // 3) Scattered dry brown fallen leaf litter resting on the bottom root shells near bare-soil transitions!
  const cloverBloom = smoothstep(0.925, 0.985, layB.h3)
    .mul(smoothstep(0.12, 0.34, vShellH)).mul(smoothstep(0.42, 0.68, vShellH).oneMinus())
    .mul(pocketKeep);
  col = mix(col, vec3(0.84, 0.85, 0.78), cloverBloom.mul(0.82));

  const dandMask = smoothstep(0.968, 0.995, layA.h3).mul(smoothstep(0.55, 0.90, vShellH)).mul(tussockMask);
  col = mix(col, vec3(0.72, 0.56, 0.04), dandMask.mul(0.85));

  const dryLeafLitter = smoothstep(0.78, 0.93, layA.h2.x)
    .mul(smoothstep(0.06, 0.24, vShellH).oneMinus())
    .mul(smoothstep(0.25, 0.75, bareDirtPocket.add(thatchW.mul(0.45))));
  col = mix(col, vec3(0.24, 0.16, 0.08), dryLeafLitter.mul(0.78));

  // Deep @SamGCoder analytical vertical root-bed AO (0.18 at soil bed -> 1.18 at sunlit crown, REF-10!)
  const volAo = mix(float(0.18), float(1.18), pow(clamp(vShellH, 0.0, 1.0), float(0.65)));
  col = col.mul(volAo);

  // Earthy dust & mud stain right along crushed tyres & ripped trench edges
  const stain = clamp(max(vCrushVar.mul(0.60), tearVal.mul(0.90)), 0.0, 1.0);
  col = mix(col, vec3(0.15, 0.105, 0.065), stain.mul(0.58));

  if (cloudUniforms) {
    col = col.mul(evalCloudShadow(wXZ, cloudUniforms.uCloudOffset, cloudUniforms.uSunDir, cloudUniforms.uCloudCover, cloudUniforms.uDaylight));
  }

  let rgh = mix(float(0.92), float(0.56), tipMask);
  if (uWetness) {
    const wetDeep = pow(max(col, vec3(0.002)), vec3(float(1.0).add(uWetness.mul(0.28))));
    col = mix(col, wetDeep.mul(0.84), uWetness.mul(0.88));
    rgh = mix(rgh, float(0.30), uWetness.mul(0.76));
  }
  if (uSnowCover) {
    col = mix(col, vec3(0.86, 0.90, 0.95), uSnowCover.mul(vShellH).mul(0.76));
  }

  // @MabraX Warm Golden-Hour Backlit Rim Translucency across upper grass blades (REF-08!)
  const camVec = cameraPosition.sub(wPos);
  const viewDir = camVec.div(max(float(0.01), length(camVec)));
  const backLit = pow(clamp(dot(viewDir.negate(), uSunDir), 0.0, 1.0), float(2.1));
  const sunElev = uDaylight
    ? clamp(uSunDir.y.mul(3.0), 0.0, 1.0).mul(uDaylight)
    : clamp(uSunDir.y.mul(3.0), 0.0, 1.0);
  const sss = col.mul(vec3(1.12, 1.06, 0.26)).mul(backLit.mul(1.10).add(0.09)).mul(vShellH).mul(sunElev);

  // Per-blade tilted normal so sunlight sparkles naturally across individual bent grass tips
  const bladeTilt = mix(layA.bDir, layB.bDir, 0.5).mul(0.42).mul(vShellH);
  const nWorld = normalize(vec3(bladeTilt.x, float(1.0), bladeTilt.y));

  mat.colorNode = col;
  mat.emissiveNode = sss;
  mat.roughnessNode = clamp(rgh, 0.08, 1.0);
  mat.opacityNode = alpha;
  mat.normalNode = transformNormalToView(nWorld);

  const mesh = new T.InstancedMesh(geom, mat, shellCount);
  mesh.name = name;
  const ident = new T.Matrix4();
  for (let i = 0; i < shellCount; i++) {
    mesh.setMatrixAt(i, ident);
  }
  mesh.instanceMatrix.needsUpdate = true;
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  // Stacked 8.5 mm shell planes cause grazing low-sun shadow-map acne moire & 8x PCF shadow overhead;
  // shells already apply deep analytical root AO, cloud shadows & terrain shading!
  mesh.receiveShadow = false;

  const baseTris = (geom.index ? geom.index.count : geom.attributes.position.count) / 3;

  return {
    mesh,
    geom,
    material: mat,
    getStats() {
      return {
        drawCalls: 1,
        shellCount,
        baseTris,
        totalTris: baseTris * shellCount,
      };
    },
    dispose() {
      geom.dispose();
      mat.dispose();
      mesh.dispose?.();
    },
  };
}
