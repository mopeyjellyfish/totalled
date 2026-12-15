import { GUST_A, GUST_B } from './tree-wind.mjs';
// Shared Pure-WebGPU TSL Math, Noise, Slope-Preserving RNM Normals, Height-Blended Splatting,
// Concentric Raindrop Ripples, World-Track Rut Integration & Deterministic PRNG.
//
// Single source of truth across ALL maps, terrain engines, water engines, and biome foliage
// (eliminates duplicated hash/noise/ripple/normal code across track-surface, horizon-ground,
// gatorback-terrain, water-system, and foliage modules).

export const UNIFIED_WIND_DIR = Object.freeze([0.8412, 0.5407]);

// Authoritative shared spherical-shell cloud deck geometry (1:1 across sky dome, CPU sun occlusion,
// CPU car/AE query, GPU DualCascadeShadowNode direct cloud shadows & froxel volumetrics).
export const CLOUD_ALT_M = 900.0;
export const CLOUD_THICK_M = 600.0;
export const CLOUD_SHADOW_ALT_M = 1080.0;
export const CLOUD_WORLD_SCALE = 0.00042;
export const CLOUD_EARTH_RADIUS_M = 350000.0;

let _sharedCloudTexture = null;
let _sharedCloudDensityAttr = null;
let _sharedCloudDensitySize = 256;

export function setSharedCloudTexture(tex) {
  _sharedCloudTexture = tex || null;
  return _sharedCloudTexture;
}

export function getSharedCloudTexture() {
  return _sharedCloudTexture;
}

export function setSharedCloudDensityBuffer(attr, size = 256) {
  _sharedCloudDensityAttr = attr || null;
  _sharedCloudDensitySize = size || 256;
  return _sharedCloudDensityAttr;
}

export function getSharedCloudDensityBuffer() {
  return _sharedCloudDensityAttr;
}

/**
 * Exact float32-safe spherical-shell ray distance (metres) from ground/camera to cloud deck altitude `altM`
 * along ray elevation `dirY >= 0` (rationalized form — zero catastrophic cancellation at low horizon angles!).
 */
export function cloudShellDistJS(dirY, altM = CLOUD_SHADOW_ALT_M) {
  const y = Math.max(0.0, Number(dirY) || 0.0);
  const k = altM / CLOUD_EARTH_RADIUS_M;
  const twoPlusK = 2.0 + k;
  const c = k * twoPlusK;
  return (altM * twoPlusK) / (Math.sqrt(y * y + c) + y);
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function smoothstepJS(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

export function smootherstepJS(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * t * (t * (t * 6 - 15) + 10);
}

export function clamp01(v) {
  return v < 0 ? 0 : (v > 1 ? 1 : v);
}

// Reuse the same function node when several helpers contribute to one shader.
// Three otherwise emits duplicate WGSL declarations and renames each copy.
const cloudTapNodes = new WeakMap();

export function createTslCommon(TSL) {
  const {
    float, int, vec2, vec3, ivec2, select, storage,
    normalWorldGeometry,
    sin, cos, fract, floor, clamp, mix, smoothstep, max, dot, length, normalize, cross,
    sqrt, pow, texture, textureLoad,
  } = TSL;
  const safeSqrt = typeof sqrt === 'function'
    ? x => sqrt(max(x, float(1e-7)))
    : x => pow(max(x, float(1e-7)), float(0.5));

  // Rationalized spherical-shell ray distance (1:1 match with `cloudShellDistJS` and `lighting-system.mjs` sky dome!)
  const cloudShellDist = (dirY, altNode = float(CLOUD_SHADOW_ALT_M)) => {
    const y = max(float(0.0), dirY);
    const k = altNode.div(float(CLOUD_EARTH_RADIUS_M));
    const twoPlusK = float(2.0).add(k);
    const c = k.mul(twoPlusK);
    return altNode.mul(twoPlusK).div(safeSqrt(y.mul(y).add(c)).add(y));
  };

  // Sin-free Dave Hoskins 2D hashes (zero directional banding on any GPU!)
  const hash21 = p => {
    const p3 = fract(vec3(p.x, p.y, p.x).mul(0.1031));
    const p3b = p3.add(dot(p3, vec3(p3.y, p3.z, p3.x).add(33.33)));
    return fract(p3b.x.add(p3b.y).mul(p3b.z));
  };

  const hash22 = p => {
    const p3 = fract(vec3(p.x, p.y, p.x).mul(vec3(0.1031, 0.1030, 0.0973)));
    const p3b = p3.add(dot(p3, vec3(p3.y, p3.z, p3.x).add(33.33)));
    return fract(vec2(p3b.x.add(p3b.y), p3b.x.add(p3b.z)).mul(vec2(p3b.z, p3b.y)));
  };

  const sampleNoise = p => {
    const i = floor(p);
    const f = fract(p);
    const u = f.mul(f).mul(float(3.0).sub(f.mul(2.0)));
    return mix(
      mix(hash21(i), hash21(i.add(vec2(1.0, 0.0))), u.x),
      mix(hash21(i.add(vec2(0.0, 1.0))), hash21(i.add(vec2(1.0, 1.0))), u.x),
      u.y,
    );
  };

  // Keep the four corner hashes in one function across all octaves.
  const noise2 = TSL.Fn ? TSL.Fn(([p]) => sampleNoise(p), {
    name: 'terrainNoise2', type: 'float', inputs: [{name:'point', type:'vec2'}],
  }) : sampleNoise;

  const fbm2 = p => noise2(p).mul(0.62).add(noise2(p.mul(2.13).add(vec2(7.3, 4.1))).mul(0.38));

  const domainWarp2 = (p, freq = 0.055, amp = 7.5) => {
    const wA = noise2(p.mul(freq).add(vec2(11.3, 4.7)));
    const wB = noise2(p.mul(freq).add(vec2(37.9, 21.1)));
    return p.add(vec2(wA.sub(0.5), wB.sub(0.5)).mul(amp));
  };

  /**
   * Slope-Preserving World-Space Normal Perturbation (fixes flattened banked turns, clay bowls & jumps!).
   * Builds a world-aligned tangent frame around the true mesh geometry normal (`normalWorldGeometry`)
   * so horizontal PBR normal details `(nx, nz)` ride accurately on top of 13.4° banked oval turns,
   * 18.5° motocross bowls, jump lips, and steep riverbanks instead of snapping lighting back to flat +Y!
   */
  const perturbWorldNormalRNM = (detailX, detailZ, baseNormalW = normalWorldGeometry) => {
    const nW = normalize(baseNormalW);
    // Construct smooth horizontal world-aligned tangent basis (T ~ +X, B ~ +Z projected orthogonal to nW)
    const tW = normalize(cross(vec3(0.0, 0.0, 1.0), nW));
    const bW = cross(nW, tW);
    return normalize(nW.add(tW.mul(detailX)).add(bW.mul(detailZ)));
  };

  /**
   * AAA Height-Modulated Splat Weight (replaces blurry linear alpha transitions with crisp pebble/clod seams).
   * Returns a sharpened blend weight in [0, 1] favoring layer B wherever `hB + weightB` exceeds `hA + (1 - weightB)`.
   */
  const heightBlendWeight = (hA, hB, weightB, depth = 0.22) => {
    const wB = clamp(weightB, 0.0, 1.0);
    const wA = float(1.0).sub(wB);
    const a = hA.add(wA);
    const b = hB.add(wB);
    const ma = max(a, b).sub(float(depth));
    const ba = max(a.sub(ma), float(0.0));
    const bb = max(b.sub(ma), float(0.0));
    return bb.div(ba.add(bb).add(1e-4));
  };

  /**
   * Shared dual-layer concentric raindrop impact ripple normal offset in world XZ metres.
   */
  const evalRainRipples = (p, uTime, intensityNode = float(1.0)) => {
    const layer = (pos2, freq, seedOff) => {
      const g = pos2.mul(freq).add(seedOff);
      const cell = floor(g);
      const local = fract(g);
      const rnd = hash22(cell);
      const center = vec2(0.22, 0.22).add(rnd.mul(0.56));
      const phase = fract(uTime.mul(float(1.15).add(rnd.x.mul(0.65))).add(rnd.y));
      const delta = local.sub(center);
      const dist = length(delta);
      const ring = sin(dist.mul(24.0).sub(phase.mul(18.0)))
        .mul(smoothstep(0.05, 0.42, dist).oneMinus())
        .mul(float(1.0).sub(phase))
        .mul(smoothstep(0.35, 0.85, rnd.y));
      return delta.div(dist.add(1e-4)).mul(ring);
    };
    return layer(p, 1.4, vec2(0.0, 0.0))
      .add(layer(p.mul(1.45), 1.8, vec2(15.1, 7.3)))
      .mul(intensityNode);
  };

  /**
   * Organic Aperiodic Travelling Wind Gust Field (ZERO repetitive sine-loop metronome!).
   * Uses a slow spatial FBM gust front rolling across the terrain + per-location stiffness/frequency
   * diversity + quiet dead-calm lulls so trees & grass stay mostly calm in clear weather and bend
   * naturally patch-by-patch as gusts roll through or storms intensify!
   */
  const evalOrganicWind = (worldXZ, uTime, uWind, {
    baseAmp = 0.045,
    gustScale = 0.018,
    gustSpeed = 0.11,
    swayFreq = 0.42,
    flutterAmp = 0.010,
    flutterFreq = 1.85,
    windDir = null,
  } = {}) => {
    const asNode = v => (typeof v === 'number' ? float(v) : v);
    const nBaseAmp = asNode(baseAmp);
    const nGustScale = asNode(gustScale);
    const nGustSpeed = asNode(gustSpeed);
    const nSwayFreq = asNode(swayFreq);
    const nFlutterAmp = asNode(flutterAmp);
    const nFlutterFreq = asNode(flutterFreq);
    const wNorm = clamp(uWind, 0.0, 3.4);
    // Nonlinear response: clear-day breeze (~0.8-1.0) stays genuinely subtle; windy/storm (>1.6) leans strongly!
    const envWind = smoothstep(0.10, 2.8, wNorm).mul(0.85).add(wNorm.mul(0.18));
    const wDir = windDir
      ? (Array.isArray(windDir) ? vec2(windDir[0], windDir[1]) : windDir)
      : vec2(UNIFIED_WIND_DIR[0], UNIFIED_WIND_DIR[1]);
    const drift = wDir.mul(uTime.mul(nGustSpeed).mul(float(0.45).add(wNorm.mul(0.55))));
    // Travelling macro gust front (localized 40-70 m gusts -> neighboring trees move at DIFFERENT times!)
    const gustField = fbm2(worldXZ.mul(nGustScale).sub(drift));
    const gustPulse = smoothstep(0.32, 0.84, gustField);
    // Per-plant spatial seed gives every tree/clump unique stiffness & slow incommensurate sway period
    const cellSeed = hash22(floor(worldXZ.mul(0.28)));
    const stiffness = float(0.62).add(cellSeed.x.mul(0.76));
    const ph = cellSeed.y.mul(6.2831853);
    const tSlow = uTime.mul(nSwayFreq.mul(float(0.72).add(cellSeed.x.mul(0.56))));
    // Product of incommensurate slow waves never repeats cleanly
    const lazyOsc = sin(tSlow.add(ph)).mul(0.65).add(sin(tSlow.mul(1.618).add(ph.mul(1.7))).mul(0.35));
    // Directional bend during gusts + gentle lazy drift during lulls
    const dirBend = gustPulse.mul(0.78).add(lazyOsc.mul(float(0.24).add(gustPulse.mul(0.32))));
    const crossOsc = cos(tSlow.mul(0.83).add(ph.mul(2.1))).mul(float(0.16).add(gustPulse.mul(0.22)));
    // Subtle high-frequency tip rustle ONLY when a gust actually hits!
    const rustle = sin(uTime.mul(nFlutterFreq).add(worldXZ.x.mul(1.3)).add(worldXZ.y.mul(1.1)).add(ph))
      .mul(nFlutterAmp).mul(float(0.22).add(gustPulse.mul(0.78)));
    const amp = nBaseAmp.mul(envWind).mul(stiffness);
    const dx = wDir.x.mul(dirBend).sub(wDir.y.mul(crossOsc)).mul(amp).add(rustle);
    const dz = wDir.y.mul(dirBend).add(wDir.x.mul(crossOsc)).mul(amp).add(rustle.mul(0.7));
    return vec2(dx, dz);
  };

  // One helper for every material receiving sunlight. Keep storage
  // references in TSL so no pointer extension or extra sampler is needed.
  // Four wrapped taps implement the same half-open [0, size) atlas.
  const tapIndices = cloudTapNodes.get(TSL) ?? TSL.wgslFn?.(`
    fn cloudTaps(p: vec2f, n: i32) -> vec4i {
      let a = clamp(vec2i(floor(p)), vec2i(0), vec2i(n-1));
      let b = select(a + vec2i(1), vec2i(0), a >= vec2i(n-1));
      return vec4i(a.y * n + a.x, a.y * n + b.x, b.y * n + a.x, b.y * n + b.x);
    }
  `);

  if (tapIndices) cloudTapNodes.set(TSL, tapIndices);

  // Shared 1:1 cloud optical density lookup from the authoritative 256x256 Perlin-Worley atlas.
  // Prefers read-only StorageBufferAttribute (ZERO sampled textures, ZERO samplers -> strictly <= 16 WebGPU/Metal
  // samplers even on 4-surface terrain + DualCascadeShadowNode, AND works identically in compute froxels!).
  // Projection & drift sign (`worldXZ + lightDir.xz * shellDist(lightDir.y, alt) -> * scale - uCloudOffset`)
  // match `lighting-system.mjs` sky dome & CPU `evalSunCloudOcclusion` / `evalCloudShadowAt` bit-for-bit!
  const evalSharedCloudDensity = (worldXZ, uCloudOffset, sDir, uCloudCover, cloudTex, uCloudWorldScale = null, uCloudAltM = null, cloudDensityAttr = null) => {
    const altNode = uCloudAltM ?? float(CLOUD_SHADOW_ALT_M);
    const scaleNode = uCloudWorldScale ?? float(CLOUD_WORLD_SCALE);
    const tShell = cloudShellDist(sDir.y, altNode);
    const uvCloud = worldXZ.add(sDir.xz.mul(tShell)).mul(scaleNode).sub(uCloudOffset);
    const densAttr = cloudDensityAttr ?? _sharedCloudDensityAttr;
    let rawField;
    if (densAttr && tapIndices && typeof storage === 'function' && typeof int === 'function') {
      const sz = _sharedCloudDensitySize || 256;
      const szInt = int(sz);
      const buf = storage(densAttr, 'float', sz * sz).toReadOnly();
      const pixel = fract(uvCloud).mul(float(sz));
      const t = fract(pixel);
      const taps = tapIndices(pixel, szInt);
      const top = mix(buf.element(taps.x), buf.element(taps.y), t.x);
      const bottom = mix(buf.element(taps.z), buf.element(taps.w), t.x);
      rawField = mix(top, bottom, t.y);
    } else if (typeof textureLoad === 'function' && typeof ivec2 === 'function' && typeof int === 'function' && typeof select === 'function') {
      const wPx = cloudTex?.image?.width || 256;
      const hPx = cloudTex?.image?.height || 256;
      const maxX = int(wPx - 1);
      const maxY = int(hPx - 1);
      const px = fract(uvCloud.x).mul(float(wPx));
      const py = fract(uvCloud.y).mul(float(hPx));
      const tx = fract(px);
      const ty = fract(py);
      const x0 = clamp(int(floor(px)), int(0), maxX);
      const y0 = clamp(int(floor(py)), int(0), maxY);
      const x1 = select(x0.greaterThanEqual(maxX), int(0), x0.add(int(1)));
      const y1 = select(y0.greaterThanEqual(maxY), int(0), y0.add(int(1)));
      const s00 = textureLoad(cloudTex, ivec2(x0, y0));
      const s10 = textureLoad(cloudTex, ivec2(x1, y0));
      const s01 = textureLoad(cloudTex, ivec2(x0, y1));
      const s11 = textureLoad(cloudTex, ivec2(x1, y1));
      const s = mix(mix(s00, s10, tx), mix(s01, s11, tx), ty);
      rawField = s.r.mul(0.56).add(s.g.mul(0.44));
    } else {
      const s = texture(cloudTex, uvCloud);
      rawField = s.r.mul(0.56).add(s.g.mul(0.44));
    }
    const cov = clamp(uCloudCover, 0.0, 1.0);
    const threshLo = mix(float(0.74), float(0.16), cov);
    const threshHi = threshLo.add(0.22);
    return smoothstep(threshLo, threshHi, rawField);
  };

  /**
   * Authoritative Direct-Sun Cloud Shadow Transmittance (`0.18 .. 1.0`) synchronized 1:1 with
   * `lighting-system.mjs` sky clouds & CPU `evalSunCloudOcclusion`.
   * Applied inside `DualCascadeShadowNode.setup()` (direct directional light ONLY — leaves blue sky
   * ambient untouched!) and 3D volumetric froxel shafts!
   * Returns `1.0` in clear gaps / clear sky / night, down to `0.18` under thick cumulus cores.
   */
  const evalCloudShadowDirect = (worldXZ, cloudUniforms) => {
    if (!cloudUniforms) return float(1.0);
    const sDir = cloudUniforms.uLightDir ?? cloudUniforms.uSunDir ?? vec3(0.4, 0.78, 0.45);
    const uOffset = cloudUniforms.uCloudOffset ?? vec2(0.0, 0.0);
    const uCover = cloudUniforms.uCloudCover ?? float(0.0);
    const uDay = cloudUniforms.uDaylight ?? clamp(sDir.y.mul(4.0), 0.0, 1.0);
    const cloudTex = cloudUniforms.uCloudTex ?? getSharedCloudTexture();
    const cloudDensAttr = cloudUniforms.uCloudDensityAttr ?? _sharedCloudDensityAttr;
    const cov = clamp(uCover, 0.0, 1.0);
    const dayGate = clamp(uDay, 0.0, 1.0);
    const coverGate = smoothstep(0.03, 0.24, cov);

    if (cloudDensAttr || (cloudTex && typeof texture === 'function')) {
      const density = evalSharedCloudDensity(
        worldXZ,
        uOffset,
        sDir,
        cov,
        cloudTex,
        cloudUniforms.uCloudWorldScale ?? null,
        cloudUniforms.uCloudAltM ?? null,
        cloudDensAttr,
      );
      const shadowDepth = coverGate.mul(dayGate).mul(0.82);
      return clamp(float(1.0).sub(density.mul(shadowDepth)), 0.18, 1.0);
    }

    // Procedural fallback when `cloudNoiseTex` is unavailable (e.g. headless Node unit tests)
    const tShell = cloudShellDist(sDir.y, float(CLOUD_SHADOW_ALT_M));
    const projX = worldXZ.x.add(sDir.x.mul(tShell));
    const projZ = worldXZ.y.add(sDir.z.mul(tShell));
    const pCloud = vec2(projX, projZ).mul(0.0044).sub(uOffset.mul(1.85));
    const rawField = fbm2(pCloud).mul(0.72).add(noise2(pCloud.mul(2.35).add(vec2(9.1, 4.3))).mul(0.28));
    const threshLo = mix(float(0.68), float(0.26), cov);
    const density = smoothstep(threshLo, threshLo.add(0.24), rawField);
    const shadowDepth = coverGate.mul(dayGate).mul(0.82);
    return clamp(float(1.0).sub(density.mul(shadowDepth)), 0.18, 1.0);
  };

  /**
   * Synchronized Cumulus Cloud Shadow Ambient-Mood Modulation (`0.88 .. 1.02`) for world materials.
   * Because `DualCascadeShadowNode` now owns full-strength direct-sun cloud shadows (`0.18 .. 1.0`),
   * sampling the exact same shared `cloudNoiseTex` here applies only a gentle cohesive ambient-mood
   * shift (preventing muddy double-darkening while remaining 1:1 locked to sky clouds!).
   * Gracefully falls back to procedural `fbm2` when no shared `cloudTex` is set (unit tests).
   */
  const evalCloudShadow = (worldXZ, offsetOrTime, sunDirOrCloudAmt = float(0.38), uCloudCover = null, uDaylight = null) => {
    if (uCloudCover !== null) {
      const sDir = sunDirOrCloudAmt;
      const cloudTex = getSharedCloudTexture();
      const cov = clamp(uCloudCover, 0.0, 1.0);
      const dayGate = uDaylight !== null ? clamp(uDaylight, 0.0, 1.0) : clamp(sDir.y.mul(4.0), 0.0, 1.0);

      if (cloudTex && typeof texture === 'function') {
        const density = evalSharedCloudDensity(worldXZ, offsetOrTime, sDir, cov, cloudTex);
        const coverGate = smoothstep(0.04, 0.28, cov);
        const moodDepth = coverGate.mul(dayGate).mul(0.14);
        const sunlitLift = float(1.0).add(coverGate.mul(dayGate).mul(0.02));
        return clamp(mix(sunlitLift, sunlitLift.sub(moodDepth), density), 0.88, 1.02);
      }

      // Procedural fallback when `cloudNoiseTex` is null (preserves unit test compatibility)
      const sunY = max(float(0.18), sDir.y);
      const projX = worldXZ.x.add(sDir.x.div(sunY).mul(520.0));
      const projZ = worldXZ.y.add(sDir.z.div(sunY).mul(520.0));
      const pCloud = vec2(projX, projZ).mul(0.0044).sub(offsetOrTime.mul(1.85));
      const c1 = fbm2(pCloud);
      const c2 = noise2(pCloud.mul(2.35).add(vec2(9.1, 4.3)));
      const rawField = c1.mul(0.72).add(c2.mul(0.28));
      const threshLo = mix(float(0.68), float(0.26), cov);
      const threshHi = threshLo.add(0.24);
      const density = smoothstep(threshLo, threshHi, rawField);
      const patchContrast = smoothstep(0.05, 0.35, cov).mul(mix(float(1.0), float(0.50), smoothstep(0.75, 1.0, cov)));
      const shadowDepth = clamp(patchContrast.mul(0.56), 0.0, 0.56).mul(dayGate);
      return mix(float(1.06), float(1.0).sub(shadowDepth), density);
    }
    // Legacy signature fallback
    const pCloud = worldXZ.mul(0.0046).sub(vec2(UNIFIED_WIND_DIR[0], UNIFIED_WIND_DIR[1]).mul(offsetOrTime.mul(0.016)));
    const c1 = fbm2(pCloud);
    const c2 = noise2(pCloud.mul(2.35).add(vec2(9.1, 4.3)));
    const density = smoothstep(0.40, 0.78, c1.mul(0.72).add(c2.mul(0.28)));
    const shadowDepth = clamp(sunDirOrCloudAmt.mul(0.58).add(0.18), 0.14, 0.44);
    return mix(float(1.03), float(1.0).sub(shadowDepth), density);
  };

  // Compute the same world-space crown displacement at every level of
  // detail. The steady lean stays downwind even between passing gusts.
  const treeWindOffset = (origin, time, wind) => {
    const gust = sin(dot(origin, vec2(...GUST_A)).sub(wind.z));
    const ripple = sin(dot(origin, vec2(...GUST_B)).sub(wind.w));
    const sway = sin(dot(origin, vec2(0.37, 0.19)).add(time.mul(1.16)));
    const lean = gust.mul(0.010).add(ripple.mul(0.005)).add(sway.mul(0.004)).add(0.026);
    const crosswind = vec2(wind.y.negate(), wind.x);
    return wind.xy.mul(lean).add(crosswind.mul(sway.mul(0.0025)));
  };

  // Two-sided foliage already carries baked occlusion and transmission.
  // Keep the same diffuse response across the mesh to atlas transition.
  const canopyLight = (normal, sunDir, sunElevation, clouds) => {
    const tint = clouds?.uSunColor ?? vec3(1, 0.91, 0.80);
    const direct = max(float(0), dot(normal, sunDir)).mul(1.82)
      .mul(clouds?.uSunCloudTrans ?? float(1));
    const sky = normal.y.mul(0.13).add(0.28);
    return tint.mul(direct).add(vec3(0.82, 0.93, 1.0).mul(sky))
      .mul(sunElevation).add(vec3(0.055, 0.068, 0.096));
  };

  // Midpoint integration through the advected dust field. The first two
  // metres resolve the fresh plume. The longer step covers drifting dust.
  const dustOpticalDepth = (field, pos, sun) => {
    const origin = vec2(...field.boundsMin);
    const size = vec2(...field.boundsSize);
    const sample = distance => {
      const p = pos.add(sun.mul(distance));
      const uv = p.xz.sub(origin).div(size);
      const dust = texture(field.texture, uv).level(0);
      const height = max(dust.w, float(0.75));
      const fade = smoothstep(0, 1, p.y.add(0.8).div(height)).oneMinus();
      return clamp(dust.x, 0, 1).mul(fade);
    };
    return sample(0.6).mul(1.2).add(sample(2.1).mul(1.8)).add(sample(4.5).mul(3))
      .mul(field.uActive ?? float(1)).mul(0.24);
  };

  return {
    dustOpticalDepth,
    canopyLight,
    treeWindOffset,
    hash21,
    hash22,
    noise2,
    fbm2,
    domainWarp2,
    perturbWorldNormalRNM,
    heightBlendWeight,
    evalRainRipples,
    evalOrganicWind,
    cloudShellDist,
    evalSharedCloudDensity,
    evalCloudShadowDirect,
    evalCloudShadow,
  };
}
