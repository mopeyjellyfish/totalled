import {staticMap} from './engine/static-map.mjs';
// Next-Gen 4-Layer Pure WebGPU WGSL Compute + TSL Tyre–Surface Particle System.
//
// Combines four physically distinct real-world phenomena in ONLY 4 instanced draw calls
// (19,968 GPU-simulated particles total, zero runtime GC, 100% prewarmed at boot):
//
// 1. LAYER 1 — 1,536 TRUE 3D Tumbling PBR Instanced Debris Meshes (`MeshStandardNodeMaterial`):
//    Sculpted craggy asymmetric 3D rock/clod geometry with GPU quaternion angular-velocity
//    physics, per-instance non-uniform 3D proportions, real PBR roughness (0.14 glistening
//    wet mud clods, 0.34 sparkling snow/ice chunks, 0.84 angular gravel pebbles, 0.90 soil),
//    and real directional/IBL lighting + ground bounce/splat!
// 2. LAYER 2 — 12,288 Ultra-Dense GPU Micro-Grains & Sparkling Droplets:
//    Individual golden sand grains, glittering water micro-droplets, drifting snow crystals,
//    and fine mud spatter with velocity stretching & live sun sparkle glints!
// 3. LAYER 3 — 2,048 Procedural FBM-Torn Fluid Sheets & Water Ribbons:
//    Velocity-aligned fluid bow-wave sheets & highway spray fans with per-particle live
//    TSL FBM Rayleigh-Taylor liquid breakup & droplet atomization over lifetime (no two
//    splashes ever share a repeating silhouette!).
// 4. LAYER 4 — 4,096 Normal-Mapped 6-Way-Lit Volumetric Smoke, Dust & Snow-Powder Plumes:
//    Paired 4x2 turbulent cloud alpha + tangent-space normal atlases, 6-way directional
//    sun/sky/ground lighting + live uSunColor Henyey-Greenstein backlit SSS modulated 1:1 by cloud shadows,
//    soil-moisture-coupled dry-dust vs wet-mud emission, animated FBM edge erosion,
//    3D curl-vortex wake turbulence, and GPU solid-vehicle hull deflection!

import { rearContact } from './vehicles/rival-contact.mjs';
import { createTslCommon } from './engine/tsl-common.mjs';
import { extractCabinOpenings } from './tyre-fx.mjs';
import {
  OVAL_BARRIER_OFFSET,
  OVAL_HALF_WIDTH,
  OVAL_SAND_OUTER,
  evalGrassFertilityBlender,
  lidarHydrologyBlender,
  ovalSignedOffset,
  sandWashMask,
  tarmacPadMask,
} from './terrain-height.mjs';

export const DEBRIS_COUNT = 1536;
export const GRAIN_COUNT = 12288;
export const SHEET_COUNT = 2048;
export const PLUME_COUNT = 4096;
export const TOTAL_GPU_PARTICLES = DEBRIS_COUNT + GRAIN_COUNT + SHEET_COUNT + PLUME_COUNT;

const WIND_DIR_X = 0.8412;
const WIND_DIR_Z = 0.5407;

// Backwards-compatible alias for tests/diagnostics
export const CHUNK_COUNT = DEBRIS_COUNT + GRAIN_COUNT + SHEET_COUNT;

// Surface FX material IDs (exact 1:1 match with `sim/src/lib.rs` `wheel_fx_telemetry`):
export const FX_SURF = {
  DRY_ASPHALT: 0,
  GRASS: 1,
  GRAVEL: 2,
  SAND: 3,
  MUD: 4,
  SOIL: 5,
  SNOW: 6,
  WATER: 7,
  WET_ASPHALT: 8,
};

// Estimate the film between the mud ridges. Water telemetry only covers
// flooded ground. The wet oval also holds shallow water in old tyre cuts.
export function tyreSpray(speed, slip, moisture, waterM, cut, basin) {
  const fill = Math.max(0, Math.min(1, (moisture - 0.53) / 0.26));
  const film = Math.max(waterM, fill * (0.005 + cut * 0.023 + basin * 0.012));
  const travel = Math.min(1, Math.max(0, (speed - 2) / 13));
  const spin = Math.min(1, Math.abs(slip) * 1.6);
  return Math.min(1, (travel + spin * 0.38) * Math.min(1, film / 0.016));
}

// Loose cold crystals loft into powder. Melting snow bonds into
// heavier spray that settles quickly and produces very little plume.
export function powderFraction(roadC, liquidM) {
  const cold = Math.min(1, Math.max(0, (1 - roadC) / 4));
  return cold * Math.max(0, 1 - liquidM / 0.004);
}

// Pure helper exported for unit testing: compute per-wheel cyclic ring spawn budgets across all 4 GPU layers.
// - Mud is treated as sticky viscous liquid (dominated by fluid sheets & fine spatter, minimal solid globs).
// - Wet asphalt spray scales nonlinearly with surface water saturation (`waterSaturation^1.65`) so freshly
//   started rain produces minimal mist while saturated/stormy tarmac generates a huge volumetric spray cloud.
// - Off-road dust (sand, gravel, soil, grass) produces high-volume billowing plumes with stochastic burstiness.
export function computeWheelSpawnBudgets(wheelFx, dtSec, acc, qualityScale = 1.0, {
  waterSaturation = 1.0,
  gustPhase = 0.0,
  soilMoisture = null,
  carSpeedMps = null,
  wheelSlips = null,
  roadC = -5,
  waterDepths = null,
} = {}) {
  const out = [];
  const dt = Math.min(0.05, Math.max(0.0, dtSec || 0));
  const satClamped = Math.max(0.0, Math.min(1.0, waterSaturation ?? 1.0));
  const wetSatCurve = Math.pow(satClamped, 1.65);
  const hasSoilMoist = soilMoisture !== null && soilMoisture !== undefined && Number.isFinite(soilMoisture);
  const sm = hasSoilMoist ? Math.max(0.0, Math.min(1.0, soilMoisture)) : 0.40;
  // Dry (< 0.30): zero liquid mud fans, boosted dry tan dust plumes; Wet (> 0.55): dust suppressed -> 0 by 0.78, full glossy mud fans!
  const drySoilT = sm < 0.30 ? 1.0 : (sm < 0.55 ? (0.55 - sm) / 0.25 : 0.0);
  const wetSoilT = sm <= 0.30 ? 0.0 : (sm >= 0.65 ? 1.0 : (sm - 0.30) / 0.35);
  const dustWetSuppress = !hasSoilMoist ? 1.0 : (sm <= 0.48 ? 1.0 : (sm >= 0.78 ? 0.0 : (0.78 - sm) / 0.30));
  const hasLiveSpeed = carSpeedMps !== null && carSpeedMps !== undefined && Number.isFinite(carSpeedMps);
  const absCarSpd = hasLiveSpeed ? Math.abs(carSpeedMps) : 20.0;

  for (let i = 0; i < 4; i++) {
    const b = i * 10;
    if (!wheelFx || wheelFx.length < b + 10) {
      out.push({ debrisN: 0, grainN: 0, sheetN: 0, plumeN: 0, surfId: 0 });
      continue;
    }
    const pFlux = Math.max(0, Math.min(1, wheelFx[b + 6] || 0));
    const cFlux = Math.max(0, Math.min(1, wheelFx[b + 7] || 0));
    const surfId = Math.round(wheelFx[b + 8] || 0);
    const isEarthSurf = surfId >= FX_SURF.GRASS && surfId <= FX_SURF.SOIL;
    // Wave F3: Gate earth/clay/sand/mud micro-grain & clod emission strictly to high speed (> 7.8 m/s ~ 28 km/h) OR hard wheelspin!
    let earthSolidGate = 1.0;
    if (hasLiveSpeed && isEarthSurf) {
      const wheelSlip = wheelSlips && i < wheelSlips.length ? Math.abs(wheelSlips[i] || 0) : 0;
      const spdGate = Math.max(0, Math.min(1, (absCarSpd - 7.8) / 7.5));
      const slipGate = Math.max(0, Math.min(1, (wheelSlip - 0.34) / 0.36));
      const frontAtten = i < 2 ? 0.22 : 1.0;
      earthSolidGate = Math.max(spdGate, slipGate) * frontAtten;
    }

    // Anti-metronome organic burstiness when live time is supplied (breaks uniform mechanical streams!)
    const burstMul = gustPhase > 0
      ? (0.72 + 0.56 * (0.5 + 0.5 * Math.sin(gustPhase * (2.37 + i * 0.83) + Math.sin(gustPhase * (5.13 + i * 1.29)) * 1.4)))
      : 1.0;

    // Layer 1: 3D Tumbling PBR Solid Chunks (kept restrained & low-arcing behind rear tyres!)
    const powder = powderFraction(roadC, waterDepths?.[i] ?? 0);
    const dRateMax = surfId === FX_SURF.GRAVEL ? 76
      : surfId === FX_SURF.SOIL ? Math.round(36 - wetSoilT * 8)
      : surfId === FX_SURF.SAND ? 48
      : surfId === FX_SURF.SNOW ? 95
      : surfId === FX_SURF.GRASS ? 34
      : surfId === FX_SURF.MUD ? 24 // Sticky liquid mud: occasional small dark wet flecks
      : 0;

    // Layer 2: Ultra-Dense Micro-Grains (restrained on dry soil/gravel -> zero floating confetti dots!)
    const gRateMax = surfId === FX_SURF.WATER ? 1150
      : surfId === FX_SURF.SAND ? 900
      : surfId === FX_SURF.SNOW ? 960
      : surfId === FX_SURF.MUD ? 2700 // Fine glossy liquid mud spray droplets!
      : surfId === FX_SURF.WET_ASPHALT ? Math.round(920 * wetSatCurve)
      : surfId === FX_SURF.GRAVEL ? 320
      : surfId === FX_SURF.SOIL ? Math.round(560 + wetSoilT * 420)
      : surfId === FX_SURF.GRASS ? 180
      : 0;

    // Layer 3: Procedural FBM-Torn Fluid Sheets (strictly 0 on dry SOIL < 0.30 -> full wet mud fans when wet!)
    const sRateMax = surfId === FX_SURF.WATER ? 185
      : surfId === FX_SURF.MUD ? 175
      : surfId === FX_SURF.SOIL ? (sm < 0.30 ? 0 : Math.round(115 * wetSoilT))
      : surfId === FX_SURF.SNOW ? 72 * (1 - powder)
      : surfId === FX_SURF.WET_ASPHALT ? Math.round(86 * wetSatCurve)
      : 0;

    // Layer 4: Normal-Mapped 6-Way-Lit Volumetric Plumes (boosted dry tan dust -> suppressed to 0 by moisture >= 0.78!)
    const pRateMax = surfId === FX_SURF.WATER ? 185
      : surfId === FX_SURF.WET_ASPHALT ? Math.round(165 * wetSatCurve)
      : surfId === FX_SURF.SAND ? Math.round(74 * dustWetSuppress)
      : surfId === FX_SURF.SNOW ? 152 * powder
      : surfId === FX_SURF.GRAVEL ? Math.round(44 * dustWetSuppress)
      : surfId === FX_SURF.SOIL ? Math.round((76 + drySoilT * 42) * Math.pow(Math.max(0, pFlux), 0.35) * dustWetSuppress)
      : surfId === FX_SURF.GRASS ? Math.round(28 * dustWetSuppress)
      : surfId === FX_SURF.DRY_ASPHALT ? Math.round(28 + Math.pow(pFlux, 1.45) * 95)
      : surfId === FX_SURF.MUD ? Math.round(36 + wetSoilT * 72)
      : 0;

    const stepAcc = (arr, flux, rateMax, cap) => {
      if (flux > 0.03 && rateMax > 0) {
        arr[i] += dt * flux * rateMax * qualityScale * burstMul;
        const n = Math.min(cap, Math.floor(arr[i]));
        arr[i] -= n;
        return n;
      }
      arr[i] = Math.min(arr[i], 0.4);
      return 0;
    };

    const solidFlux = cFlux * earthSolidGate;
    const grainFlux = isEarthSurf ? solidFlux : Math.max(cFlux, pFlux * 0.85);
    const sheetFlux = (surfId === FX_SURF.MUD || surfId === FX_SURF.SOIL) ? cFlux * (hasLiveSpeed ? Math.max(earthSolidGate, Math.max(0, Math.min(1, (absCarSpd - 6.0) / 8.0)) * (i < 2 ? 0.35 : 1.0)) : 1.0) : cFlux;

    const debrisN = stepAcc(acc.debris, solidFlux, dRateMax, 18);
    const grainN = stepAcc(acc.grain, grainFlux, gRateMax, isEarthSurf ? 96 : 195);
    const sheetN = stepAcc(acc.sheet, sheetFlux, sRateMax, 34);
    const plumeCap = (surfId >= FX_SURF.GRASS && surfId <= FX_SURF.SOIL) ? (drySoilT > 0.5 ? 20 : 14) : 34;
    const plumeN = stepAcc(acc.plume, pFlux, pRateMax, plumeCap);

    out.push({ debrisN, grainN, sheetN, plumeN, surfId });
  }
  return out;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Build craggy asymmetric faceted 3D rock/clod geometry (20 crisp flat-shaded triangular faces!)
// Non-uniform per-instance 3D scaling + GPU quaternion tumble makes every single chunk unique!
function buildCraggyDebrisGeometry(T) {
  const base = new T.IcosahedronGeometry(0.5, 0);
  const g = base.index ? base.toNonIndexed() : base;
  if (base.index) base.dispose();
  const pos = g.attributes.position;
  // Deterministic coherent vertex-position hash so shared corners stay watertight with zero cracks!
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const s1 = Math.sin(x * 7.3 + y * 5.1 - z * 6.7);
    const s2 = Math.cos(x * 4.9 - y * 8.3 + z * 3.7);
    const disp = 0.78 + 0.34 * (0.5 + 0.5 * s1 * s2);
    pos.setXYZ(i, x * disp * 1.18, y * disp * 0.86, z * disp * 0.96);
  }
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

// Generate paired 512x256 4x2 Turbulent Volumetric Cloud Albedo/Alpha Atlas AND Tangent-Space Normal Map!
// Computing exact analytical heightfield gradients from the same multi-lobe cumulus density field
// gives every dust cloud, snow vortex & tyre smoke puff genuine 3D 6-way directional relief!
export function bakePlumePixels() {
  const W = 512, H = 256, tile = 128;
  const cd = new Uint8ClampedArray(W * H * 4);
  const nd = new Uint8ClampedArray(W * H * 4);
  const heightTile = new Float32Array(tile * tile);
  const hash2D = (ix, iy, seed) => {
    let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041);
    n = (n ^ (n >>> 13)) | 0;
    n = Math.imul(n, 1274126177);
    return (((n ^ (n >>> 16)) >>> 0) / 4294967296);
  };
  const vNoise = (x, y, seed) => {
    const ix = Math.floor(x), iy = Math.floor(y);
    const fx = x - ix, fy = y - iy;
    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
    const a = hash2D(ix, iy, seed), b = hash2D(ix + 1, iy, seed);
    const c = hash2D(ix, iy + 1, seed), d = hash2D(ix + 1, iy + 1, seed);
    return (a * (1 - ux) + b * ux) * (1 - uy) + (c * (1 - ux) + d * ux) * uy;
  };
  const fbmTile = (u, v, seed) => (
    vNoise(u * 5.0, v * 5.0, seed) * 0.50
    + vNoise(u * 10.5 + 3.1, v * 10.5 + 1.7, seed + 17) * 0.30
    + vNoise(u * 21.0 + 7.4, v * 21.0 + 5.2, seed + 43) * 0.20
  );

  for (let ty = 0; ty < 2; ty++) {
    for (let tx = 0; tx < 4; tx++) {
      const tileSeed = 9201 + ty * 1307 + tx * 419;
      const rand = mulberry32(tileSeed);
      // 14 asymmetric wispy tendrils & swirling puffs (intentionally non-circular!)
      const lobes = [];
      for (let k = 0; k < 14; k++) {
        const ang = rand() * Math.PI * 2;
        const dist = k < 3 ? (0.04 + rand() * 0.16) : (0.14 + Math.pow(rand(), 0.78) * 0.32);
        const rx = (k < 3 ? 0.22 : 0.11) + rand() * 0.14;
        const ry = rx * (0.65 + rand() * 0.75);
        lobes.push({
          cx: 0.5 + Math.cos(ang) * dist,
          cy: 0.5 + Math.sin(ang) * dist,
          rx,
          ry,
          ca: Math.cos(ang),
          sa: Math.sin(ang),
          w: (k < 3 ? 0.44 : 0.20) + rand() * 0.24,
        });
      }

      // 1. Evaluate turbulent wispy volumetric density field (domain-warped FBM carves organic filaments!)
      for (let py = 0; py < tile; py++) {
        const v = (py + 0.5) / tile;
        for (let px = 0; px < tile; px++) {
          const u = (px + 0.5) / tile;
          const wx = (fbmTile(u + 1.7, v + 0.9, tileSeed + 91) - 0.5) * 0.24;
          const wy = (fbmTile(u + 4.3, v + 2.6, tileSeed + 157) - 0.5) * 0.24;
          const uw = u + wx, vw = v + wy;

          let h = 0;
          for (let k = 0; k < lobes.length; k++) {
            const lb = lobes[k];
            const dx0 = uw - lb.cx;
            const dy0 = vw - lb.cy;
            const lx = (dx0 * lb.ca + dy0 * lb.sa) / lb.rx;
            const ly = (-dx0 * lb.sa + dy0 * lb.ca) / lb.ry;
            const d2 = lx * lx + ly * ly;
            if (d2 < 1.0) {
              const s = 1.0 - d2;
              h += lb.w * s * s;
            }
          }
          // Modulate interior with fine curling FBM filaments & soft irregular radial falloff
          const turb = fbmTile(uw * 1.4, vw * 1.4, tileSeed + 233);
          const er = Math.hypot((u - 0.5) * 2.0, (v - 0.5) * 2.0);
          const radial = Math.max(0, Math.min(1, 1.0 - Math.max(0, (er - 0.18) / 0.80)));
          const smoothMask = radial * radial * (3 - 2 * radial);
          const wispy = Math.max(0, h * (0.45 + turb * 0.95) - 0.06);
          heightTile[py * tile + px] = Math.min(1.25, wispy * smoothMask);
        }
      }

      // 2. Write RGBA cloud density + tangent-space normal map from central differences
      const ox = tx * tile, oy = ty * tile;
      for (let py = 0; py < tile; py++) {
        const ym = Math.max(0, py - 1), yp = Math.min(tile - 1, py + 1);
        for (let px = 0; px < tile; px++) {
          const xm = Math.max(0, px - 1), xp = Math.min(tile - 1, px + 1);
          const hc = heightTile[py * tile + px];
          const gx = (heightTile[py * tile + xp] - heightTile[py * tile + xm]) * 6.5;
          const gy = (heightTile[yp * tile + px] - heightTile[ym * tile + px]) * 6.5;

          // Tangent-space outward hemisphere normal (flipped Y for canvas -> WebGPU UV)
          let nx = -gx, ny = gy, nz = 0.62;
          const nl = Math.hypot(nx, ny, nz) || 1.0;
          nx /= nl; ny /= nl; nz /= nl;

          const idx = ((oy + py) * W + (ox + px)) * 4;
          const alpha = Math.max(0, Math.min(255, Math.round(Math.pow(Math.min(1.0, hc * 1.12), 0.78) * 255)));
          // Subtle internal cavity occlusion stored in RGB (bright outer billows, deeper core!)
          const cav = Math.round((0.80 + 0.20 * Math.min(1.0, hc)) * 255);
          cd[idx] = cav;
          cd[idx + 1] = cav;
          cd[idx + 2] = cav;
          cd[idx + 3] = alpha;

          nd[idx] = Math.round((nx * 0.5 + 0.5) * 255);
          nd[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
          nd[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
          nd[idx + 3] = 255;
        }
      }
    }
  }

  return { W, H, cd, nd };
}

function createVolumetricPlumeAtlases(T, pixels) {
  if (typeof document === 'undefined') return { albedoTex: null, normalTex: null };
  const { W, H, cd, nd } = pixels ?? bakePlumePixels();
  const albedoTex = staticMap(T, cd, W, H);
  albedoTex.colorSpace = T.SRGBColorSpace;
  const normalTex = staticMap(T, nd, W, H);
  return { albedoTex, normalTex };
}

export function createSurfaceParticlesGpu(T, TSL, renderer, scene, { cloudUniforms = null, sampleTyreCut = null, dustField = null, plumePixels = null } = {}) {
  const group = new T.Group();
  group.name = 'WEBGPU_SURFACE_TYRE_PARTICLES_4LAYER';

  const {
    Fn, If, float, uint, vec2, vec3, vec4,
    uniform, uniformArray, storage, instanceIndex,
    positionLocal, normalLocal, cameraPosition, uv, texture, transformNormalToView, varying,
    sin, cos, exp, fract, floor, abs, clamp, mix, smoothstep, min, max, dot, cross, length, normalize, pow, select,
  } = TSL;

  const tslCommon = createTslCommon(TSL);
  const cloudDirect = tslCommon.evalCloudShadowDirect
    ?? ((wxz, cu) => tslCommon.evalCloudShadow(wxz, cu.uCloudOffset, cu.uLightDir ?? cu.uSunDir, cu.uCloudCover, cu.uDaylight));
  let activeCloudUniforms = cloudUniforms || null;

  // --- Shared Compact Uniforms (< 640 bytes/frame total!) ---
  const uDt = uniform(0.016);
  const uTime = uniform(0.0);
  const uFrameSeed = uniform(1.0);
  const uSunDir = uniform(new T.Vector3(0.45, 0.72, 0.52).normalize());
  const uSunColor = uniform(new T.Color(1.0, 0.86, 0.68));
  const uAmbientLight = uniform(0.85);
  const uWetness = uniform(0.0);
  const uSoilMoisture = uniform(0.32);
  const uWaterSat = uniform(0.0);
  const uSnowCover = uniform(0.0);
  const uWindVec = uniform(new T.Vector2(WIND_DIR_X * 1.4, WIND_DIR_Z * 1.4));
  const uSprayLight = uniform(new T.Vector2());
  const uCarMat = uniform(new T.Matrix4());
  const uCarInvMat = uniform(new T.Matrix4());
  const uHasCar = uniform(0.0);
  const uCabinOpen = uniform(0.0);
  const effMoistGpu = max(uSoilMoisture, uWetness);
  const soilWetT = smoothstep(0.24, 0.62, effMoistGpu);

  // 10 GPU emitter slots: 0..3 = Player 4 wheels, 4..9 = 6 AI Rival Derby Cars' rear-axle roost & clods (REF-06!)
  const EMITTER_SLOTS = 10;
  const wPosSurfArr = Array.from({ length: EMITTER_SLOTS }, () => new T.Vector4(0, -100, 0, 0));
  const wVelDepthArr = Array.from({ length: EMITTER_SLOTS }, () => new T.Vector4(0, 0, 0, 0));
  const wDebrisSpanArr = Array.from({ length: EMITTER_SLOTS }, () => new T.Vector4(0, 0, 0, 0));
  const wGrainSpanArr = Array.from({ length: EMITTER_SLOTS }, () => new T.Vector4(0, 0, 0, 0));
  const wSheetSpanArr = Array.from({ length: EMITTER_SLOTS }, () => new T.Vector4(0, 0, 0, 0));
  const wPlumeSpanArr = Array.from({ length: EMITTER_SLOTS }, () => new T.Vector4(0, 0, 0, 0));

  const uWPosSurf = uniformArray(wPosSurfArr, 'vec4');
  const uWVelDepth = uniformArray(wVelDepthArr, 'vec4');
  const uWDebrisSpan = uniformArray(wDebrisSpanArr, 'vec4');
  const uWGrainSpan = uniformArray(wGrainSpanArr, 'vec4');
  const uWSheetSpan = uniformArray(wSheetSpanArr, 'vec4');
  const uWPlumeSpan = uniformArray(wPlumeSpanArr, 'vec4');

  // --- Sin-Free Dave Hoskins GPU Hashes (Zero Vulkan/Metal fast-trig clustering!) ---
  const hash11 = p => {
    const p1 = fract(p.mul(0.1031));
    const p2 = p1.mul(p1.add(33.33));
    return fract(p2.mul(p2.add(p2)));
  };
  const hash21 = p => {
    const p3 = fract(vec3(p.x, p.y, p.x).mul(0.1031));
    const p3b = p3.add(dot(p3, vec3(p3.y, p3.z, p3.x).add(33.33)));
    return fract(p3b.x.add(p3b.y).mul(p3b.z));
  };
  const hash31 = p => {
    const p3 = fract(vec3(p, p, p).mul(vec3(0.1031, 0.1030, 0.0973)));
    const p3b = p3.add(dot(p3, vec3(p3.y, p3.z, p3.x).add(33.33)));
    return fract(vec3(p3b.x.add(p3b.y), p3b.x.add(p3b.z), p3b.y.add(p3b.z)).mul(vec3(p3b.z, p3b.y, p3b.x)));
  };

  const noise2 = p => {
    const i = floor(p);
    const f = fract(p);
    const u = f.mul(f).mul(float(3.0).sub(f.mul(2.0)));
    return mix(
      mix(hash21(i), hash21(i.add(vec2(1.0, 0.0))), u.x),
      mix(hash21(i.add(vec2(0.0, 1.0))), hash21(i.add(vec2(1.0, 1.0))), u.x),
      u.y,
    );
  };
  const fbm2 = p => noise2(p).mul(0.65).add(noise2(p.mul(2.13).add(vec2(5.2, 1.7))).mul(0.35));

  // Rotate vector `v` by unit quaternion `q = vec4(qx, qy, qz, qw)`
  const quatRotate = (q, v) => {
    const qxyz = q.xyz;
    const t = cross(qxyz, v).mul(2.0);
    return v.add(t.mul(q.w)).add(cross(qxyz, t));
  };

  // Cyclic ring-buffer spawn test
  const inRingSpan = (idF, startF, countF, capF) => {
    const delta = idF.sub(startF).add(capF).mod(capF);
    return countF.greaterThan(0.5).and(delta.lessThan(countF));
  };

  // All ten emitters share one spawn path per layer. Keep the last matching
  // span, just as repeated writes did when the ring wrapped. Form the hash
  // offsets in JS so each is rounded to f32 once, as in the original shader.
  const emitFromRing = (idF, capF, spans, [x, y, z = 0], spawn) => {
    const hit = vec4(-1, 0, 0, 0).toVar();
    for (let w = 0; w < EMITTER_SLOTS; w++) {
      const span = spans.element(w);
      If(inRingSpan(idF, span.x, span.y, capF), () => {
        hit.assign(vec4(w, w * x, w * y, w * z));
      });
    }
    return If(hit.x.greaterThanEqual(0), () => {
      const index = uint(hit.x);
      spawn(uWPosSurf.element(index), uWVelDepth.element(index), spans.element(index), hit.yzw);
    });
  };

  // GPU Solid-Vehicle Aerodynamic Deflection (zero glass/metal penetration!)
  const deflectParticleGpu = (posW, velW, padM) => {
    If(uHasCar.greaterThan(0.5), () => {
      const pL = uCarInvMat.mul(vec4(posW, 1.0)).xyz.toVar();
      If(
        abs(pL.x).lessThan(2.35).and(abs(pL.z).lessThan(1.25)).and(pL.y.greaterThan(0.05)).and(pL.y.lessThan(1.80)),
        () => {
          const lx0 = float(-1.97).sub(padM), lx1 = float(1.94).add(padM);
          const ly0 = float(0.18), ly1 = float(0.89).add(padM);
          const lz0 = float(-0.84).sub(padM), lz1 = float(0.84).add(padM);
          If(
            pL.x.greaterThan(lx0).and(pL.x.lessThan(lx1))
              .and(pL.y.greaterThan(ly0)).and(pL.y.lessThan(ly1))
              .and(pL.z.greaterThan(lz0)).and(pL.z.lessThan(lz1)),
            () => {
              const sideSign = select(pL.z.greaterThanEqual(0.0), float(1.0), float(-1.0));
              const dSide = select(pL.z.greaterThanEqual(0.0), lz1.sub(pL.z), pL.z.sub(lz0));
              const dTop = ly1.sub(pL.y);
              If(dSide.lessThan(dTop), () => {
                pL.z.assign(select(sideSign.greaterThan(0.0), lz1.add(0.03), lz0.sub(0.03)));
              }).Else(() => {
                pL.y.assign(ly1.add(0.03));
              });
              posW.assign(uCarMat.mul(vec4(pL, 1.0)).xyz);
              velW.y.assign(max(velW.y, float(0.35)));
            },
          );
          If(uCabinOpen.lessThan(0.5), () => {
            const gx0 = float(-1.42).sub(padM), gx1 = float(0.75).add(padM);
            const gy0 = float(0.84), gy1 = float(1.44).add(padM);
            const gz0 = float(-0.72).sub(padM), gz1 = float(0.72).add(padM);
            If(
              pL.x.greaterThan(gx0).and(pL.x.lessThan(gx1))
                .and(pL.y.greaterThan(gy0)).and(pL.y.lessThan(gy1))
                .and(pL.z.greaterThan(gz0)).and(pL.z.lessThan(gz1)),
              () => {
                const sideSign = select(pL.z.greaterThanEqual(0.0), float(1.0), float(-1.0));
                const dSide = select(pL.z.greaterThanEqual(0.0), gz1.sub(pL.z), pL.z.sub(gz0));
                const dTop = gy1.sub(pL.y);
                If(dTop.lessThan(dSide), () => {
                  pL.y.assign(gy1.add(0.04));
                }).Else(() => {
                  pL.z.assign(select(sideSign.greaterThan(0.0), gz1.add(0.04), gz0.sub(0.04)));
                });
                posW.assign(uCarMat.mul(vec4(pL, 1.0)).xyz);
                velW.y.addAssign(1.1);
              },
            );
          });
        },
      );
    });
  };

  // Surface-specific physically calibrated AgX palettes & PBR roughnesses
  const surfaceSolidColorRough = (sid, toneVar) => {
    const out = vec4(0.45, 0.43, 0.40, 0.85).toVar();
    If(sid.greaterThan(0.5).and(sid.lessThan(1.5)), () => { // 1: Torn grass & earth clods
      out.assign(vec4(mix(float(0.24), float(0.38), toneVar), mix(float(0.34), float(0.46), toneVar), float(0.14), 0.90));
    });
    If(sid.greaterThan(1.5).and(sid.lessThan(2.5)), () => { // 2: Authentic dark-earth & slate Gravel pebbles
      const g = float(0.20).add(toneVar.mul(0.16));
      out.assign(vec4(g.mul(1.06), g.mul(0.96), g.mul(0.84), 0.88));
    });
    If(sid.greaterThan(2.5).and(sid.lessThan(3.5)), () => { // 3: Placerville Sierra Brown Earth/Cushion clods (ZERO pale beige dots!)
      out.assign(vec4(float(0.20).add(toneVar.mul(0.07)), float(0.12).add(toneVar.mul(0.045)), float(0.058).add(toneVar.mul(0.022)), 0.84));
    });
    If(sid.greaterThan(3.5).and(sid.lessThan(4.5)), () => { // 4: Wet glistening dark espresso-chocolate Mud clods!
      out.assign(vec4(float(0.055).add(toneVar.mul(0.032)), float(0.032).add(toneVar.mul(0.018)), float(0.016).add(toneVar.mul(0.010)), 0.14));
    });
    If(sid.greaterThan(4.5).and(sid.lessThan(5.5)), () => { // 5: Soil-moisture-coupled Sierra brown clay clods (authentic brown dry -> espresso wet!)
      const dryClay = vec4(float(0.19).add(toneVar.mul(0.075)), float(0.115).add(toneVar.mul(0.045)), float(0.056).add(toneVar.mul(0.022)), 0.92);
      const wetClay = vec4(float(0.055).add(toneVar.mul(0.032)), float(0.032).add(toneVar.mul(0.018)), float(0.016).add(toneVar.mul(0.010)), 0.16);
      out.assign(mix(dryClay, wetClay, soilWetT));
    });
    If(sid.greaterThan(5.5).and(sid.lessThan(6.5)), () => { // 6: Crushed Snow & Ice chunks!
      out.assign(vec4(float(0.90).add(toneVar.mul(0.09)), float(0.94).add(toneVar.mul(0.05)), float(0.99), 0.34));
    });
    // Rain/soil moisture darkens porous solid clods (grass, gravel, sand) & adds wet specular sheen (SOIL handled above!)
    const isPorous = sid.greaterThan(0.5).and(sid.lessThan(4.5));
    If(isPorous.and(effMoistGpu.greaterThan(0.02)), () => {
      out.xyz.mulAssign(float(1.0).sub(effMoistGpu.mul(0.36)));
      out.w.assign(mix(out.w, float(0.16), effMoistGpu.mul(0.82)));
    });
    return out;
  };

  const surfacePlumeColor = sid => {
    const col = vec3(0.84, 0.86, 0.90).toVar(); // 0: Hot rubber tyre smoke
    If(sid.greaterThan(0.5).and(sid.lessThan(1.5)), () => { col.assign(vec3(0.56, 0.50, 0.36)); }); // 1: Grass/earth dust
    If(sid.greaterThan(1.5).and(sid.lessThan(2.5)), () => { col.assign(vec3(0.74, 0.68, 0.58)); }); // 2: Gravel dust
    If(sid.greaterThan(2.5).and(sid.lessThan(3.5)), () => { col.assign(vec3(0.80, 0.67, 0.48)); }); // 3: Sunlit Sierra sand/cushion dust
    If(sid.greaterThan(3.5).and(sid.lessThan(4.5)), () => { col.assign(vec3(0.28, 0.21, 0.14)); }); // 4: Rich dark earthy brown Mud mist
    If(sid.greaterThan(4.5).and(sid.lessThan(5.5)), () => { // 5: Dry sunlit tan dust -> damp earthy brown mist
      col.assign(mix(vec3(0.80, 0.68, 0.50), vec3(0.42, 0.32, 0.22), soilWetT));
    });
    If(sid.greaterThan(5.5).and(sid.lessThan(6.5)), () => { col.assign(vec3(0.95, 0.98, 1.00)); }); // 6: Luminous Snow powder!
    If(sid.greaterThan(6.5).and(sid.lessThan(7.5)), () => { col.assign(vec3(0.84, 0.87, 0.85)); }); // 7: Translucent river/pond splash mist
    If(sid.greaterThan(7.5), () => { col.assign(vec3(0.78, 0.84, 0.90)); });                        // 8: Wet highway mist
    // Moisture darkens dusty earth/sand/grass mist into heavier damp spray; snow cover lifts winter haze!
    const isDustSurf = sid.greaterThan(0.5).and(sid.lessThan(4.5));
    If(isDustSurf.and(effMoistGpu.greaterThan(0.02)), () => {
      col.mulAssign(float(1.0).sub(effMoistGpu.mul(0.32)));
    });
    If(sid.lessThan(5.5).and(uSnowCover.greaterThan(0.15)), () => {
      col.assign(mix(col, vec3(0.92, 0.96, 1.00), uSnowCover.mul(0.55)));
    });
    return col;
  };

  // =========================================================================
  // LAYER 1: 1,536 TRUE 3D TUMBLING PBR INSTANCED DEBRIS MESHES (1 DRAW CALL)
  // =========================================================================
  const dPosAttr = new T.StorageBufferAttribute(new Float32Array(DEBRIS_COUNT * 4), 4);
  const dVelAttr = new T.StorageBufferAttribute(new Float32Array(DEBRIS_COUNT * 4), 4);
  const dQuatAttr = new T.StorageBufferAttribute(new Float32Array(DEBRIS_COUNT * 4), 4);
  const dAngAttr = new T.StorageBufferAttribute(new Float32Array(DEBRIS_COUNT * 4), 4); // xyz=angVel, w=roadY
  const dColAttr = new T.StorageBufferAttribute(new Float32Array(DEBRIS_COUNT * 4), 4); // rgb, roughness
  const dMetaAttr = new T.StorageBufferAttribute(new Float32Array(DEBRIS_COUNT * 4), 4); // sx, sy, sz, surfId

  const dPosBuf = storage(dPosAttr, 'vec4', DEBRIS_COUNT);
  const dVelBuf = storage(dVelAttr, 'vec4', DEBRIS_COUNT);
  const dQuatBuf = storage(dQuatAttr, 'vec4', DEBRIS_COUNT);
  const dAngBuf = storage(dAngAttr, 'vec4', DEBRIS_COUNT);
  const dColBuf = storage(dColAttr, 'vec4', DEBRIS_COUNT);
  const dMetaBuf = storage(dMetaAttr, 'vec4', DEBRIS_COUNT);

  const computeDebrisClear = Fn(() => {
    const id = instanceIndex;
    dPosBuf.element(id).assign(vec4(0.0, -120.0, 0.0, 99.0));
    dVelBuf.element(id).assign(vec4(0.0, 0.0, 0.0, 1.0));
    dQuatBuf.element(id).assign(vec4(0.0, 0.0, 0.0, 1.0));
    dAngBuf.element(id).assign(vec4(0.0, 0.0, 0.0, 0.0));
    dColBuf.element(id).assign(vec4(0.4, 0.4, 0.4, 0.8));
    dMetaBuf.element(id).assign(vec4(0.001, 0.001, 0.001, 0.0));
  })().compute(DEBRIS_COUNT);

  const computeDebrisStep = Fn(() => {
    const id = instanceIndex;
    const idF = float(id);
    const capF = float(DEBRIS_COUNT);

    const posAge = dPosBuf.element(id).toVar();
    const velMax = dVelBuf.element(id).toVar();
    const quat = dQuatBuf.element(id).toVar();
    const angRoad = dAngBuf.element(id).toVar();
    const colRgh = dColBuf.element(id).toVar();
    const meta = dMetaBuf.element(id).toVar();

    emitFromRing(idF, capF, uWDebrisSpan, [61.7, 43.1, 19.3], (wps, wvd, span, seed) => {
      const sid = wps.w;
      const depth = wvd.w;
      const roadY = span.w;

      const r1 = hash31(idF.add(uFrameSeed.mul(11.3)).add(seed.x));
      const r2 = hash31(idF.mul(1.91).add(uFrameSeed.mul(27.7)).add(seed.y));
      const r3 = hash31(idF.mul(2.53).add(uFrameSeed.mul(41.9)).add(seed.z));

      const isEarthDebris = sid.greaterThan(0.5).and(sid.lessThan(5.5));
      const spawnP = wps.xyz.add(vec3(r1.x.sub(0.5).mul(0.24), r1.y.mul(0.08), r1.z.sub(0.5).mul(0.24)));
      const speedMul = float(0.34).add(pow(max(float(1e-4), r2.x), 1.30).mul(0.88));
      const latSpread = select(isEarthDebris, float(1.65), float(2.65));
      // Wave F3: Low ballistic clod arc behind rear wheels (peak y < 0.72 m — NEVER floats near car roof/sides!)
      const earthVy = clamp(wvd.y.mul(float(0.26).add(r2.z.mul(0.36))).add(r1.y.mul(0.52)), float(0.25), float(2.35));
      const otherVy = wvd.y.mul(float(0.40).add(r2.z.mul(0.82))).add(r1.y.mul(1.10));
      const spawnV = vec3(
        wvd.x.mul(speedMul).add(r2.y.sub(0.5).mul(latSpread)),
        select(isEarthDebris, earthVy, otherVy),
        wvd.z.mul(speedMul).add(r1.x.sub(0.5).mul(latSpread)),
      );

      // Size & lifespan tuned per surface material (real physical pebble/fleck dimensions!)
      const baseSz = float(0.020).toVar();
      const maxLife = float(0.52).add(r3.x.mul(0.42)).toVar();
      If(sid.greaterThan(1.5).and(sid.lessThan(2.5)), () => { baseSz.assign(float(0.010).add(pow(max(float(1e-4), r3.y), 1.70).mul(0.018))); }); // Gravel pebbles 1.0-2.8cm
      If(sid.greaterThan(2.5).and(sid.lessThan(3.5)), () => { baseSz.assign(float(0.010).add(pow(max(float(1e-4), r3.y), 1.65).mul(0.016))); }); // Sand clods
      If(sid.greaterThan(3.5).and(sid.lessThan(4.5)), () => { baseSz.assign(float(0.010).add(pow(max(float(1e-4), r3.y), 1.60).mul(0.018)).add(depth.mul(0.020))); }); // Small wet mud globs
      If(sid.greaterThan(4.5).and(sid.lessThan(5.5)), () => { baseSz.assign(float(0.009).add(pow(max(float(1e-4), r3.y), 1.65).mul(0.016))); }); // Small dark Sierra clay clods (0.9-2.5cm!)
      If(sid.greaterThan(5.5).and(sid.lessThan(6.5)), () => {
        baseSz.assign(float(0.026).add(pow(max(float(1e-4), r3.y), 1.35).mul(0.062)));
        maxLife.assign(float(0.85).add(r3.x.mul(0.70)));
      }); // Snow chunks!

      // Random non-uniform 3D chunk proportions (so NO TWO chunks look alike!)
      const sx = baseSz.mul(float(0.68).add(r1.x.mul(0.75)));
      const sy = baseSz.mul(float(0.55).add(r2.y.mul(0.70)));
      const sz = baseSz.mul(float(0.68).add(r3.z.mul(0.75)));

      // Random initial unit quaternion + vigorous 3D tumbling spin!
      const initQ = normalize(vec4(r1.x.sub(0.5), r2.y.sub(0.5), r3.z.sub(0.5), r1.z.add(0.15)));
      const angVel = vec3(r3.x.sub(0.5), r3.y.sub(0.5), r3.z.sub(0.5)).mul(18.0);

      posAge.assign(vec4(spawnP, 0.001));
      velMax.assign(vec4(spawnV, maxLife));
      quat.assign(initQ);
      angRoad.assign(vec4(angVel, roadY));
      colRgh.assign(surfaceSolidColorRough(sid, r2.x));
      meta.assign(vec4(sx, sy, sz, sid));
    }).Else(() => {
      const age = posAge.w.add(uDt);
      const maxLife = max(float(0.1), velMax.w);
      If(age.lessThan(maxLife), () => {
        const pos = posAge.xyz.toVar();
        const vel = velMax.xyz.toVar();
        const ang = angRoad.xyz.toVar();
        const roadY = angRoad.w;
        const sid = meta.w;

        const grav = select(sid.greaterThan(3.5).and(sid.lessThan(4.5)), float(13.8),
          select(sid.greaterThan(5.5).and(sid.lessThan(6.5)), float(8.2), float(12.2)));
        const drag = exp(uDt.mul(-0.42));
        vel.x.mulAssign(drag);
        vel.z.mulAssign(drag);
        vel.y.subAssign(grav.mul(uDt));
        pos.addAssign(vel.mul(uDt));

        // Exact GPU quaternion angular velocity integration: dq = 0.5 * dt * (w, 0) * q
        const wq = vec4(ang.mul(uDt.mul(0.5)), 0.0);
        const dq = vec4(
          wq.x.mul(quat.w).add(wq.y.mul(quat.z)).sub(wq.z.mul(quat.y)),
          wq.y.mul(quat.w).add(wq.z.mul(quat.x)).sub(wq.x.mul(quat.z)),
          wq.z.mul(quat.w).add(wq.x.mul(quat.y)).sub(wq.y.mul(quat.x)),
          wq.x.mul(quat.x).add(wq.y.mul(quat.y)).add(wq.z.mul(quat.z)).negate(),
        );
        quat.assign(normalize(quat.add(dq)));

        // Ground contact: pebbles/snow bounce & tumble; wet mud splats and flattens!
        const floorY = roadY.add(meta.y.mul(0.35));
        If(pos.y.lessThan(floorY).and(vel.y.lessThan(0.0)), () => {
          pos.y.assign(floorY);
          const isMud = sid.greaterThan(3.5).and(sid.lessThan(4.5));
          If(isMud, () => {
            vel.y.assign(0.0);
            vel.x.mulAssign(0.32);
            vel.z.mulAssign(0.32);
            ang.mulAssign(0.15);
          }).Else(() => {
            vel.y.assign(vel.y.negate().mul(0.38));
            vel.x.mulAssign(0.68);
            vel.z.mulAssign(0.68);
            ang.mulAssign(0.65);
          });
        });

        deflectParticleGpu(pos, vel, float(0.10));

        posAge.assign(vec4(pos, age));
        velMax.xyz.assign(vel);
        angRoad.xyz.assign(ang);
      }).Else(() => {
        posAge.y.assign(-120.0);
        posAge.w.assign(99.0);
        meta.xyz.assign(vec3(0.001, 0.001, 0.001));
      });
    });

    dPosBuf.element(id).assign(posAge);
    dVelBuf.element(id).assign(velMax);
    dQuatBuf.element(id).assign(quat);
    dAngBuf.element(id).assign(angRoad);
    dColBuf.element(id).assign(colRgh);
    dMetaBuf.element(id).assign(meta);
  })().compute(DEBRIS_COUNT);

  // =========================================================================
  // LAYER 2: 12,288 ULTRA-DENSE MICRO-GRAINS & SPARKLING WATER/SNOW DROPLETS
  // =========================================================================
  const gPosAttr = new T.StorageBufferAttribute(new Float32Array(GRAIN_COUNT * 4), 4);
  const gVelAttr = new T.StorageBufferAttribute(new Float32Array(GRAIN_COUNT * 4), 4);
  const gColAttr = new T.StorageBufferAttribute(new Float32Array(GRAIN_COUNT * 4), 4); // rgb, sparklePhase
  const gMetaAttr = new T.StorageBufferAttribute(new Float32Array(GRAIN_COUNT * 4), 4); // sizeM, roadY, stretch, surfId

  const gPosBuf = storage(gPosAttr, 'vec4', GRAIN_COUNT);
  const gVelBuf = storage(gVelAttr, 'vec4', GRAIN_COUNT);
  const gColBuf = storage(gColAttr, 'vec4', GRAIN_COUNT);
  const gMetaBuf = storage(gMetaAttr, 'vec4', GRAIN_COUNT);

  const computeGrainClear = Fn(() => {
    const id = instanceIndex;
    gPosBuf.element(id).assign(vec4(0.0, -120.0, 0.0, 99.0));
    gVelBuf.element(id).assign(vec4(0.0, 0.0, 0.0, 1.0));
    gColBuf.element(id).assign(vec4(1.0, 1.0, 1.0, 0.0));
    gMetaBuf.element(id).assign(vec4(0.001, 0.0, 0.0, 0.0));
  })().compute(GRAIN_COUNT);

  const computeGrainStep = Fn(() => {
    const id = instanceIndex;
    const idF = float(id);
    const capF = float(GRAIN_COUNT);

    const posAge = gPosBuf.element(id).toVar();
    const velMax = gVelBuf.element(id).toVar();
    const colSpk = gColBuf.element(id).toVar();
    const meta = gMetaBuf.element(id).toVar();

    emitFromRing(idF, capF, uWGrainSpan, [79.3, 37.9], (wps, wvd, span, seed) => {
      const sid = wps.w;
      const depth = wvd.w;
      const roadY = span.w;

      const r1 = hash31(idF.add(uFrameSeed.mul(13.1)).add(seed.x));
      const r2 = hash31(idF.mul(1.61).add(uFrameSeed.mul(31.7)).add(seed.y));

      const isEarthGrain = sid.greaterThan(0.5).and(sid.lessThan(5.5));
      const spawnP = wps.xyz.add(vec3(r1.x.sub(0.5).mul(0.22), r1.y.mul(0.08), r1.z.sub(0.5).mul(0.22)));
      const fan = select(
        sid.greaterThan(6.5).and(sid.lessThan(7.5)),
        float(3.4).add(depth.mul(3.6)),
        select(isEarthGrain, float(1.85).add(min(float(4), depth.mul(170))), float(2.2)),
      );
      const spdM = select(isEarthGrain, float(0.42).add(r2.x.mul(0.68)), float(0.55).add(r2.x.mul(0.95)));
      // Small drops break away above the denser sheet.
      const earthGrainVy = clamp(wvd.y.mul(float(0.42).add(r2.z.mul(0.80))).add(r1.y.mul(0.72)), float(0.18), float(5.1));
      const otherGrainVy = wvd.y.mul(float(0.46).add(r2.z.mul(0.84))).add(r1.y.mul(1.35));
      const spawnV = vec3(
        wvd.x.mul(spdM).add(r2.y.sub(0.5).mul(fan)),
        select(isEarthGrain, earthGrainVy, otherGrainVy),
        wvd.z.mul(spdM).add(r1.x.sub(0.5).mul(fan)),
      );

      const sz = float(0.009).toVar();
      const stretch = float(0.14).toVar();
      const maxLife = float(0.24).add(r1.z.mul(0.20)).toVar();
      const col = vec3(0.16, 0.095, 0.050).toVar();

      If(sid.greaterThan(2.5).and(sid.lessThan(3.5)), () => { // Rich Sierra brown earth/cushion grit (ZERO pale beige confetti!)
        sz.assign(float(0.0042).add(r2.x.mul(0.0058)));
        stretch.assign(0.14);
        col.assign(vec3(float(0.20).add(r1.x.mul(0.07)), float(0.115).add(r1.y.mul(0.042)), float(0.056).add(r1.z.mul(0.022))));
      });
      If(sid.greaterThan(3.5).and(sid.lessThan(4.5)), () => { // Glossy dark espresso-chocolate wet Mud droplets!
        sz.assign(float(0.013).add(pow(max(float(1e-4), r2.x), 1.45).mul(0.018)));
        stretch.assign(0.22);
        maxLife.assign(float(0.26).add(r1.z.mul(0.22)));
        col.assign(vec3(float(0.058).add(r1.x.mul(0.032)), float(0.034).add(r1.y.mul(0.018)), float(0.017).add(r1.z.mul(0.010))));
      });
      If(sid.greaterThan(5.5).and(sid.lessThan(6.5)), () => { // Sparkling Snow crystals & flakes!
        sz.assign(float(0.016).add(r2.x.mul(0.028)));
        stretch.assign(0.08);
        maxLife.assign(float(0.75).add(r1.z.mul(0.65)));
        col.assign(vec3(0.95, 0.98, 1.00));
      });
      If(sid.greaterThan(6.5).and(sid.lessThan(7.5)), () => { // Sparkling Water micro-droplets!
        sz.assign(float(0.014).add(r2.x.mul(0.024)));
        stretch.assign(0.26);
        maxLife.assign(float(0.40).add(r1.z.mul(0.34)));
        col.assign(vec3(0.88, 0.95, 1.00));
      });
      If(sid.greaterThan(7.5), () => { // Highway wet rain spray droplets!
        sz.assign(float(0.012).add(r2.x.mul(0.020)));
        stretch.assign(0.26);
        maxLife.assign(float(0.35).add(r1.z.mul(0.30)));
        col.assign(vec3(0.82, 0.90, 0.96));
      });
      If(sid.greaterThan(0.5).and(sid.lessThan(2.5)), () => { // Dark gravel grit & earth turf specks
        sz.assign(float(0.0055).add(r2.x.mul(0.0075)));
        stretch.assign(0.12);
        col.assign(select(sid.lessThan(1.5), vec3(0.12, 0.17, 0.06), vec3(0.18, 0.145, 0.11)));
      });
      If(sid.greaterThan(4.5).and(sid.lessThan(5.5)), () => { // Soil-moisture-coupled: authentic Sierra brown earth -> dark espresso wet mud!
        const drySz = float(0.0072).add(r2.x.mul(0.0098));
        const wetSz = float(0.0060).add(pow(max(float(1e-4), r2.x), 1.40).mul(0.011));
        sz.assign(mix(drySz, wetSz, soilWetT));
        stretch.assign(mix(float(0.10), float(0.24), soilWetT));
        const dryCol = vec3(float(0.18).add(r1.x.mul(0.075)), float(0.108).add(r1.y.mul(0.044)), float(0.054).add(r1.z.mul(0.022)));
        const wetCol = vec3(float(0.055).add(r1.x.mul(0.030)), float(0.032).add(r1.y.mul(0.017)), float(0.016).add(r1.z.mul(0.009)));
        col.assign(mix(dryCol, wetCol, soilWetT));
      });

      posAge.assign(vec4(spawnP, 0.001));
      velMax.assign(vec4(spawnV, maxLife));
      colSpk.assign(vec4(col, r2.y.mul(6.28318)));
      meta.assign(vec4(sz, roadY, stretch, sid));
    }).Else(() => {
      const age = posAge.w.add(uDt);
      const maxLife = max(float(0.08), velMax.w);
      If(age.lessThan(maxLife), () => {
        const pos = posAge.xyz.toVar();
        const vel = velMax.xyz.toVar();
        const roadY = meta.y;
        const sid = meta.w;

        const isSnow = sid.greaterThan(5.5).and(sid.lessThan(6.5));
        const isEarthG = sid.greaterThan(0.5).and(sid.lessThan(5.5));
        const grav = select(isSnow, float(4.2), select(isEarthG, float(12.6), float(9.81)));
        const drag = exp(uDt.mul(select(isSnow, float(-1.8), select(isEarthG, float(-1.55), float(-1.15)))));
        // Light snow follows the wind more readily than ballistic mud.
        const windGain = select(isSnow,float(.86),select(sid.greaterThan(6.5),float(.56),float(.10)));
        const entrain = drag.oneMinus().mul(windGain);
        vel.x.assign(vel.x.mul(drag).add(entrain.mul(uWindVec.x)));
        vel.z.assign(vel.z.mul(drag).add(entrain.mul(uWindVec.y)));
        If(isSnow, () => {
          // Gentle snow crystal flutter in wake breeze
          vel.x.addAssign(sin(uTime.mul(4.0).add(colSpk.w)).mul(uDt.mul(1.2)));
          vel.z.addAssign(cos(uTime.mul(3.5).add(colSpk.w)).mul(uDt.mul(1.2)));
        });
        vel.y.subAssign(grav.mul(uDt));
        pos.addAssign(vel.mul(uDt));

        If(pos.y.lessThan(roadY.add(0.01)).and(vel.y.lessThan(0.0)), () => {
          pos.y.assign(roadY.add(0.01));
          vel.y.assign(vel.y.negate().mul(0.22));
          vel.x.mulAssign(0.55);
          vel.z.mulAssign(0.55);
        });

        deflectParticleGpu(pos, vel, float(0.10));

        posAge.assign(vec4(pos, age));
        velMax.xyz.assign(vel);
      }).Else(() => {
        posAge.y.assign(-120.0);
        posAge.w.assign(99.0);
        meta.x.assign(0.001);
      });
    });

    gPosBuf.element(id).assign(posAge);
    gVelBuf.element(id).assign(velMax);
    gColBuf.element(id).assign(colSpk);
    gMetaBuf.element(id).assign(meta);
  })().compute(GRAIN_COUNT);

  // =========================================================================
  // LAYER 3: 2,048 PROCEDURAL FBM-TORN FLUID SHEETS & WATER RIBBONS (1 DRAW CALL)
  // =========================================================================
  const sPosAttr = new T.StorageBufferAttribute(new Float32Array(SHEET_COUNT * 4), 4);
  const sVelAttr = new T.StorageBufferAttribute(new Float32Array(SHEET_COUNT * 4), 4);
  const sColAttr = new T.StorageBufferAttribute(new Float32Array(SHEET_COUNT * 4), 4); // rgb, noiseSeed
  const sMetaAttr = new T.StorageBufferAttribute(new Float32Array(SHEET_COUNT * 4), 4); // widthM, roadY, stretch, surfId

  const sPosBuf = storage(sPosAttr, 'vec4', SHEET_COUNT);
  const sVelBuf = storage(sVelAttr, 'vec4', SHEET_COUNT);
  const sColBuf = storage(sColAttr, 'vec4', SHEET_COUNT);
  const sMetaBuf = storage(sMetaAttr, 'vec4', SHEET_COUNT);

  const computeSheetClear = Fn(() => {
    const id = instanceIndex;
    sPosBuf.element(id).assign(vec4(0.0, -120.0, 0.0, 99.0));
    sVelBuf.element(id).assign(vec4(0.0, 0.0, 0.0, 1.0));
    sColBuf.element(id).assign(vec4(1.0, 1.0, 1.0, 0.0));
    sMetaBuf.element(id).assign(vec4(0.001, 0.0, 0.0, 0.0));
  })().compute(SHEET_COUNT);

  const computeSheetStep = Fn(() => {
    const id = instanceIndex;
    const idF = float(id);
    const capF = float(SHEET_COUNT);

    const posAge = sPosBuf.element(id).toVar();
    const velMax = sVelBuf.element(id).toVar();
    const colSeed = sColBuf.element(id).toVar();
    const meta = sMetaBuf.element(id).toVar();

    emitFromRing(idF, capF, uWSheetSpan, [53.1, 29.7], (wps, wvd, span, seed) => {
      const sid = wps.w;
      const depth = wvd.w;
      const roadY = span.w;

      const r1 = hash31(idF.add(uFrameSeed.mul(17.9)).add(seed.x));
      const r2 = hash31(idF.mul(2.23).add(uFrameSeed.mul(37.3)).add(seed.y));

      const spawnP = wps.xyz.add(vec3(r1.x.sub(0.5).mul(0.26), r1.y.mul(0.10), r1.z.sub(0.5).mul(0.26)));
      const isFluidMud = sid.greaterThan(3.5).and(sid.lessThan(5.5)); // BOTH FX_SURF.MUD (4) & wet FX_SURF.SOIL (5)!
      const fan = select(
        sid.greaterThan(6.5).and(sid.lessThan(7.5)),
        float(3.4).add(depth.mul(3.6)),
        select(isFluidMud, float(1.55).add(min(depth.mul(85), float(2.6))), float(2.0)),
      );
      const spdM = float(0.44).add(pow(max(float(1e-4), r2.x), 1.25).mul(0.82));
      // A thin film atomises low. In a deeper cut the outer fan clears
      // the tyre, with the fastest sheet still below the cabin roof.
      const kick = smoothstep(0.004, 0.024, depth).mul(r2.z);
      const mudSheetVy = clamp(wvd.y.mul(float(0.32).add(r2.z.mul(0.65))).add(r1.y.mul(0.52))
        .add(kick.mul(2.15)), float(0.22), float(5.2));
      const otherSheetVy = wvd.y.mul(float(0.46).add(r2.z.mul(0.84))).add(r1.y.mul(1.15));
      const spawnV = vec3(
        wvd.x.mul(spdM).add(r2.y.sub(0.5).mul(fan)),
        select(isFluidMud, mudSheetVy, otherSheetVy),
        wvd.z.mul(spdM).add(r1.x.sub(0.5).mul(fan)),
      );

      const widthM = float(0.11).add(r2.x.mul(0.16)).toVar();
      const stretch = float(0.22).toVar();
      const maxLife = float(0.40).add(r1.z.mul(0.38)).toVar();
      const col = vec3(0.90, 0.96, 1.00).toVar();

      If(sid.greaterThan(6.5).and(sid.lessThan(7.5)), () => { // Deep Water Bow-Wave Fluid Sheet!
        widthM.assign(float(0.13).add(r2.x.mul(0.22)).add(depth.mul(0.24)));
        stretch.assign(float(0.24).add(r2.y.mul(0.16)));
        maxLife.assign(float(0.46).add(r1.z.mul(0.42)));
        col.assign(vec3(0.88, 0.94, 0.99));
      });
      If(sid.greaterThan(7.5), () => { // Soft Atomized Wet Highway Spray Ribbon
        widthM.assign(float(0.12).add(r2.x.mul(0.18)));
        stretch.assign(0.30);
        maxLife.assign(float(0.34).add(r1.z.mul(0.26)));
        col.assign(vec3(0.84, 0.90, 0.95));
      });
      If(sid.greaterThan(2.5).and(sid.lessThan(3.5)), () => { // Golden Sand Roostertail Jet
        widthM.assign(float(0.10).add(r2.x.mul(0.15)));
        stretch.assign(0.18);
        col.assign(vec3(0.86, 0.69, 0.42));
      });
      If(isFluidMud, () => { // Sticky Viscous Liquid Mud Splash Fan (active on MUD and ONLY wet SOIL >= 0.30!)
        const isSoilOnly = sid.greaterThan(4.5).and(sid.lessThan(5.5));
        const soilLiquidGate = select(isSoilOnly, smoothstep(0.28, 0.58, effMoistGpu), float(1.0));
        widthM.assign(float(0.05).add(r2.x.mul(0.070)).add(min(depth.mul(2.6), float(0.075))).mul(soilLiquidGate));
        stretch.assign(float(0.34).add(r2.y.mul(0.22)));
        maxLife.assign(float(0.32).add(r1.z.mul(0.28)));
        col.assign(vec3(float(0.11).add(r1.x.mul(0.06)), float(0.062).add(r1.y.mul(0.036)), float(0.030).add(r1.z.mul(0.020))));
      });
      If(sid.greaterThan(5.5).and(sid.lessThan(6.5)), () => { // Snow Rooster-Tail Spray Ribbon
        widthM.assign(float(0.13).add(r2.x.mul(0.16)));
        stretch.assign(0.18);
        col.assign(vec3(0.96, 0.98, 1.00));
      });

      posAge.assign(vec4(spawnP, 0.001));
      velMax.assign(vec4(spawnV, maxLife));
      colSeed.assign(vec4(col, r2.z.mul(97.0).add(idF.mul(0.37))));
      meta.assign(vec4(widthM, roadY, stretch, sid));
    }).Else(() => {
      const age = posAge.w.add(uDt);
      const maxLife = max(float(0.08), velMax.w);
      If(age.lessThan(maxLife), () => {
        const pos = posAge.xyz.toVar();
        const vel = velMax.xyz.toVar();
        const roadY = meta.y;
        const sid = meta.w;
        const isMudSheet = sid.greaterThan(3.5).and(sid.lessThan(5.5));
        const drag = exp(uDt.mul(select(isMudSheet, float(-1.25), float(-1.65))));
        vel.x.mulAssign(drag);
        vel.z.mulAssign(drag);
        vel.y.subAssign(select(isMudSheet, float(11.6), float(10.2)).mul(uDt));
        pos.addAssign(vel.mul(uDt));

        If(pos.y.lessThan(roadY.add(0.02)).and(vel.y.lessThan(0.0)), () => {
          pos.y.assign(roadY.add(0.02));
          vel.y.assign(vel.y.negate().mul(0.10));
          vel.x.mulAssign(0.40);
          vel.z.mulAssign(0.40);
        });

        deflectParticleGpu(pos, vel, float(0.14));

        posAge.assign(vec4(pos, age));
        velMax.xyz.assign(vel);
      }).Else(() => {
        posAge.y.assign(-120.0);
        posAge.w.assign(99.0);
        meta.x.assign(0.001);
      });
    });

    sPosBuf.element(id).assign(posAge);
    sVelBuf.element(id).assign(velMax);
    sColBuf.element(id).assign(colSeed);
    sMetaBuf.element(id).assign(meta);
  })().compute(SHEET_COUNT);

  // =========================================================================
  // LAYER 4: 2,560 NORMAL-MAPPED 6-WAY-LIT VOLUMETRIC PLUMES (1 DRAW CALL)
  // =========================================================================
  const pPosAttr = new T.StorageBufferAttribute(new Float32Array(PLUME_COUNT * 4), 4);
  const pVelAttr = new T.StorageBufferAttribute(new Float32Array(PLUME_COUNT * 4), 4);
  const pColAttr = new T.StorageBufferAttribute(new Float32Array(PLUME_COUNT * 4), 4); // rgb, baseOp
  const pMetaAttr = new T.StorageBufferAttribute(new Float32Array(PLUME_COUNT * 4), 4); // baseScale, angleRad, tileIdx, surfId

  const pPosBuf = storage(pPosAttr, 'vec4', PLUME_COUNT);
  const pVelBuf = storage(pVelAttr, 'vec4', PLUME_COUNT);
  const pColBuf = storage(pColAttr, 'vec4', PLUME_COUNT);
  const pMetaBuf = storage(pMetaAttr, 'vec4', PLUME_COUNT);

  const computePlumeClear = Fn(() => {
    const id = instanceIndex;
    pPosBuf.element(id).assign(vec4(0.0, -120.0, 0.0, 99.0));
    pVelBuf.element(id).assign(vec4(0.0, 0.0, 0.0, 1.0));
    pColBuf.element(id).assign(vec4(1.0, 1.0, 1.0, 0.0));
    pMetaBuf.element(id).assign(vec4(0.001, 0.0, 0.0, 0.0));
  })().compute(PLUME_COUNT);

  const computePlumeStep = Fn(() => {
    const id = instanceIndex;
    const idF = float(id);
    const capF = float(PLUME_COUNT);

    const posAge = pPosBuf.element(id).toVar();
    const velMax = pVelBuf.element(id).toVar();
    const colOp = pColBuf.element(id).toVar();
    const meta = pMetaBuf.element(id).toVar();

    emitFromRing(idF, capF, uWPlumeSpan, [71.3, 37.0], (wps, wvd, span, seed) => {
      const sid = wps.w;
      const flux = span.z;
      const rnd = hash31(idF.add(uFrameSeed.mul(13.7)).add(seed.x));
      const rnd2 = hash31(idF.mul(1.73).add(uFrameSeed.mul(29.1)).add(seed.y));

      // Continuous sub-frame swept spawn jitter + rear-biased slipstream launch (never sprays forward around car hood!)
      const sweepJitter = wvd.xyz.mul(rnd2.x.sub(0.5).mul(uDt).mul(2.4));
      const isDust = sid.greaterThan(0.5).and(sid.lessThan(3.5)).or(sid.greaterThan(4.5).and(sid.lessThan(5.5)));
      const isWaterCloud = sid.greaterThan(6.5);
      // Offset dust slightly along tyre eject trajectory so plumes form cleanly behind the wheel arch & rear wake
      const ejectDir = wvd.xyz.div(max(float(0.6), length(wvd.xyz)));
      const aftOffset = select(isDust, ejectDir.mul(float(0.32).add(rnd2.z.mul(0.45))), vec3(0.0, 0.0, 0.0));
      const spawnP = wps.xyz.add(aftOffset).add(sweepJitter).add(vec3(rnd.x.sub(0.5).mul(0.36), rnd.y.mul(0.20), rnd.z.sub(0.5).mul(0.36)));
      const spread = select(isWaterCloud, float(2.50), select(isDust, float(1.15), float(1.50)));
      const velRand = float(0.42).add(pow(max(float(1e-4), rnd2.x), 1.15).mul(0.68));
      const spawnV = wvd.xyz.mul(velRand).add(vec3(
        rnd2.y.sub(0.5).mul(spread),
        rnd2.z.mul(select(isDust, float(0.42), float(0.95))).add(select(isDust, float(0.14), float(0.15))),
        rnd.x.sub(0.5).mul(spread),
      ));

      const maxLife = float(2.4).add(pow(max(float(1e-4), rnd.y), 1.35).mul(1.8)).toVar();
      const bScale = float(0.36).add(rnd2.z.mul(0.20)).toVar();
      const bOp = float(0.10).toVar();
      If(sid.greaterThan(0.5).and(sid.lessThan(1.5)), () => { // Soft meadow earth dust mist
        maxLife.assign(float(2.8).add(pow(max(float(1e-4), rnd.y), 1.25).mul(1.9)));
        bScale.assign(float(0.32).add(flux.mul(0.24)).add(rnd2.z.mul(0.14)));
        bOp.assign(float(0.032).add(flux.mul(0.034)));
      });
      If(sid.greaterThan(1.5).and(sid.lessThan(2.5)), () => { // Translucent lingering gravel dust veil
        maxLife.assign(float(3.4).add(pow(max(float(1e-4), rnd.y), 1.25).mul(2.2)));
        bScale.assign(float(0.36).add(flux.mul(0.28)).add(rnd2.z.mul(0.16)));
        bOp.assign(float(0.038).add(flux.mul(0.038)));
      });
      If(sid.greaterThan(2.5).and(sid.lessThan(3.5)), () => { // Subtle backlit dry Sierra sand/cushion dust veil
        maxLife.assign(float(3.8).add(pow(max(float(1e-4), rnd.y), 1.2).mul(2.2)));
        bScale.assign(float(0.32).add(flux.mul(0.24)).add(rnd2.z.mul(0.14)));
        bOp.assign(float(0.030).add(flux.mul(0.036)));
      });
      If(sid.greaterThan(3.5).and(sid.lessThan(4.5)), () => { // Heavy low wet Mud spray mist (settles faster, subtle & dark)
        maxLife.assign(float(0.39).add(rnd.y.mul(0.48)));
        bScale.assign(float(0.28).add(flux.mul(0.21)).add(rnd2.z.mul(0.12)));
        bOp.assign(float(0.07).add(flux.mul(0.17)).mul(uAmbientLight.mul(0.82).add(0.18)));
      });
      If(sid.greaterThan(4.5).and(sid.lessThan(5.5)), () => { // Restrained, translucent Sierra clay dust -> zero when soaked!
        const dryBoost = smoothstep(0.12, 0.46, effMoistGpu).oneMinus();
        maxLife.assign(float(4.4).add(pow(max(float(1e-4), rnd.y), 1.2).mul(2.6)).mul(float(1.0).add(dryBoost.mul(0.30))));
        bScale.assign(float(0.36).add(flux.mul(0.28)).add(rnd2.z.mul(0.14)).mul(float(1.0).add(dryBoost.mul(0.14))));
        // Opacity grows on dry clay without increasing particle count or quad area.
        bOp.assign(float(0.12).add(flux.mul(0.235)).mul(float(1.0).add(dryBoost.mul(0.77))));
      });
      If(sid.greaterThan(5.5).and(sid.lessThan(6.5)), () => { // Swirling WRC Snow Powder Vortex!
        maxLife.assign(float(2.30).add(pow(max(float(1e-4), rnd.y), 1.3).mul(1.90)));
        bScale.assign(float(0.40).add(flux.mul(0.38)).add(rnd2.z.mul(0.18)));
        bOp.assign(float(0.13).add(flux.mul(0.16)));
      });
      If(sid.greaterThan(6.5).and(sid.lessThan(7.5)), () => { // Crisp Translucent River/Pond Bow-Wave Mist!
        maxLife.assign(float(1.05).add(pow(max(float(1e-4), rnd.y), 1.25).mul(0.85)));
        bScale.assign(float(0.42).add(flux.mul(0.46)).add(rnd2.z.mul(0.22)));
        bOp.assign(float(0.085).add(flux.mul(0.105)));
      });
      If(sid.greaterThan(7.5), () => { // Gran Turismo / F1 Volumetric Wet Highway Spray Cloud (scales with saturation!)
        const satGain = clamp(uWaterSat.mul(0.85).add(0.18), 0.15, 1.05);
        maxLife.assign(float(1.25).add(pow(max(float(1e-4), rnd.y), 1.3).mul(1.20)).mul(float(0.65).add(satGain.mul(0.45))));
        bScale.assign(float(0.46).add(flux.mul(0.54)).add(rnd2.z.mul(0.26)).mul(float(0.55).add(satGain.mul(0.55))));
        bOp.assign(float(0.08).add(flux.mul(0.13)).mul(satGain));
      });
      If(sid.lessThan(0.5), () => { // Heat-coupled tyre smoke: subtle small wisps on cold skids -> dense billowing clouds on hot burnouts!
        const heatCurve = pow(max(float(1e-4), clamp(flux, 0.0, 1.0)), 1.35);
        maxLife.assign(float(0.62).add(heatCurve.mul(2.35)).add(rnd.y.mul(0.45)));
        bScale.assign(float(0.16).add(heatCurve.mul(0.56)).add(rnd2.z.mul(0.10)));
        bOp.assign(float(0.065).add(heatCurve.mul(0.28)));
      });

      // Suppress billowing dry dust plumes sharply in wet mud/rain -> 0.0 by effMoistGpu >= 0.78!
      const isDryEarthPlume = sid.greaterThan(0.5).and(sid.lessThan(3.5)).or(sid.greaterThan(4.5).and(sid.lessThan(5.5)));
      If(isDryEarthPlume, () => {
        const dustWetKill = smoothstep(0.42, 0.78, effMoistGpu).oneMinus();
        bOp.mulAssign(dustWetKill);
        maxLife.mulAssign(mix(float(0.30), float(1.0), dustWetKill));
      });

      const mist = sid.greaterThan(3.5).and(sid.lessThan(4.5));
      const baseCol = mix(surfacePlumeColor(sid), vec3(0.78, 0.64, 0.49),
        select(mist, smoothstep(0.001, 0.018, wvd.w), float(0))).mul(float(0.85).add(rnd2.x.mul(0.28)));
      const tileIdx = floor(rnd.z.mul(8.0));

      posAge.assign(vec4(spawnP, 0.001));
      velMax.assign(vec4(spawnV, maxLife));
      colOp.assign(vec4(baseCol, bOp));
      meta.assign(vec4(bScale, rnd2.y.mul(6.28318), tileIdx, sid));
    }).Else(() => {
      const age = posAge.w.add(uDt);
      const maxLife = max(float(0.1), velMax.w);
      If(age.lessThan(maxLife), () => {
        const pos = posAge.xyz.toVar();
        const vel = velMax.xyz.toVar();
        const sid = meta.w;

        // 3D Wake Curl-Vortex Swirl Field + Ambient Weather Wind Drift (Dust & Spray drift organically in the breeze!)
        const t = uTime.mul(1.35);
        const ageFrac = clamp(age.div(maxLife), 0.0, 1.0);
        const curlX = sin(pos.y.mul(1.85).add(pos.z.mul(1.25)).add(t)).mul(1.25);
        const curlY = cos(pos.x.mul(1.55).sub(pos.z.mul(1.75)).add(t.mul(0.75))).mul(0.58);
        const curlZ = cos(pos.x.mul(1.35).add(pos.y.mul(2.05)).sub(t)).mul(1.25);

        // Air drag decelerates dust quickly behind the car so it stays in the wake, then drifts on the valley breeze!
        // The tyre wake entrains fine spray with a 56% relaxation
        // every 250 ms, matching the Rust packet model across frame rates.
        const waterMist = sid.greaterThan(6.5);
        const drag = exp(uDt.mul(select(waterMist,float(-3.284),float(-2.25))));
        const windPull = drag.oneMinus().mul(select(waterMist,float(1),ageFrac.mul(.45).add(.48)));
        vel.x.assign(vel.x.mul(drag).add(curlX.mul(.75).mul(uDt)).add(uWindVec.x.mul(windPull)));
        vel.z.assign(vel.z.mul(drag).add(curlZ.mul(.75).mul(uDt)).add(uWindVec.y.mul(windPull)));

        // Dust billows upward gently early, then hangs suspended as a thin atmospheric fog veil before settling!
        const vertAccel = mix(float(0.28), float(-0.04), ageFrac).toVar();
        If(sid.lessThan(0.5), () => { vertAccel.assign(0.52); }); // Warm tyre smoke rises
        If(sid.greaterThan(3.5).and(sid.lessThan(4.5)), () => { vertAccel.assign(-1.6); }); // Heavy mud mist settles quickly
        If(waterMist, () => {
          // Initial lift gives way to two terminal speeds as turbulence decays.
          const fall = select(fract(idF.mul(.618034)).lessThan(.32),float(.72),float(.27));
          vertAccel.assign(mix(float(.42),fall.mul(-1.35),smoothstep(.03,.40,ageFrac)));
        });
        vel.y.assign(vel.y.mul(exp(uDt.mul(-1.35))).add(vertAccel.add(curlY.mul(0.65)).mul(uDt)));

        pos.addAssign(vel.mul(uDt));
        If(pos.y.lessThan(-0.48), () => {
          pos.y.assign(-0.48);
          vel.y.assign(max(vel.y, float(0.05)));
        });

        deflectParticleGpu(pos, vel, float(0.24));

        const spinDir = select(fract(idF.mul(0.5)).greaterThan(0.25), float(1.0), float(-1.0));
        meta.y.addAssign(uDt.mul(0.92).mul(spinDir));

        posAge.assign(vec4(pos, age));
        velMax.xyz.assign(vel);
      }).Else(() => {
        posAge.y.assign(-120.0);
        posAge.w.assign(99.0);
        colOp.w.assign(0.0);
      });
    });

    pPosBuf.element(id).assign(posAge);
    pVelBuf.element(id).assign(velMax);
    pColBuf.element(id).assign(colOp);
    pMetaBuf.element(id).assign(meta);
  })().compute(PLUME_COUNT);

  // =========================================================================
  // RENDER MESHES (4 INSTANCED DRAW CALLS FOR ALL 18,432 GPU PARTICLES!)
  // =========================================================================
  const idMat = new T.Matrix4();
  const quadGeom = new T.PlaneGeometry(1, 1);

  // --- MESH 1: True 3D PBR Tumbling Debris Meshes (`MeshStandardNodeMaterial`) ---
  const debrisGeom = buildCraggyDebrisGeometry(T);
  const debrisMat = new T.MeshStandardNodeMaterial();
  debrisMat.name = 'WEBGPU_3D_PBR_DEBRIS_TSL';
  debrisMat.metalness = 0.02;

  const dIdx = instanceIndex;
  const dPA = dPosBuf.element(dIdx);
  const dVM = dVelBuf.element(dIdx);
  const dQ = dQuatBuf.element(dIdx);
  const dCR = dColBuf.element(dIdx);
  const dMt = dMetaBuf.element(dIdx);

  const dFrac = clamp(dPA.w.div(max(float(0.1), dVM.w)), 0.0, 1.0);
  const dAlive = select(dPA.w.lessThan(dVM.w).and(dMt.x.greaterThan(0.003)), float(1.0), float(0.0));
  const dCamFade = smoothstep(0.95, 1.85, length(cameraPosition.sub(dPA.xyz)));
  const dShrink = float(1.0).sub(smoothstep(0.72, 1.0, dFrac)).mul(dCamFade);
  const dScaledLocal = positionLocal.mul(dMt.xyz).mul(dShrink).mul(dAlive);
  const dWorldPos = quatRotate(dQ, dScaledLocal).add(dPA.xyz);
  const dWorldNrm = normalize(quatRotate(dQ, normalLocal));

  debrisMat.positionNode = dWorldPos;
  debrisMat.normalNode = transformNormalToView(dWorldNrm);
  debrisMat.colorNode = dCR.xyz;
  debrisMat.roughnessNode = dCR.w;

  const debrisMesh = new T.InstancedMesh(debrisGeom, debrisMat, DEBRIS_COUNT);
  debrisMesh.name = 'GPU_3D_TUMBLING_DEBRIS';
  debrisMesh.frustumCulled = false;
  debrisMesh.castShadow = false;
  debrisMesh.receiveShadow = true;
  for (let i = 0; i < DEBRIS_COUNT; i++) debrisMesh.setMatrixAt(i, idMat);
  debrisMesh.instanceMatrix.needsUpdate = true;
  group.add(debrisMesh);

  // --- MESH 2: 12,288 Ultra-Dense Velocity-Stretched Micro-Grains & Sparkling Droplets ---
  const grainMat = new T.MeshBasicNodeMaterial();
  grainMat.name = 'WEBGPU_MICRO_GRAINS_TSL';
  grainMat.transparent = true;
  grainMat.depthWrite = false;
  grainMat.side = T.DoubleSide;
  grainMat.forceSinglePass = true;

  const gIdx = instanceIndex;
  const gPA = gPosBuf.element(gIdx);
  const gVM = gVelBuf.element(gIdx);
  const gCS = gColBuf.element(gIdx);
  const gMt = gMetaBuf.element(gIdx);

  const gFrac = clamp(gPA.w.div(max(float(0.06), gVM.w)), 0.0, 1.0);
  const gAlive = select(gPA.w.lessThan(gVM.w).and(gMt.x.greaterThan(0.002)), float(1.0), float(0.0));
  const gSpd = length(gVM.xyz);
  const gVDir = gVM.xyz.div(max(float(0.05), gSpd));
  const gToCam = normalize(cameraPosition.sub(gPA.xyz));
  const gRawSide = cross(gToCam, gVDir);
  const gSideLen = length(gRawSide);
  const gSide = select(
    gSideLen.greaterThan(0.02),
    gRawSide.div(max(float(0.02), gSideLen)),
    normalize(cross(vec3(0.0, 1.0, 0.0), gToCam)),
  );
  const gAlong = select(gSpd.greaterThan(0.25), gVDir, cross(gToCam, gSide));

  const gCamFade = smoothstep(1.25, 2.40, length(cameraPosition.sub(gPA.xyz)));
  const isWaterGrain = gMt.w.greaterThan(6.5);
  const isSandGrain = gMt.w.greaterThan(2.5).and(gMt.w.lessThan(3.5));
  const isEarthGrainRender = gMt.w.greaterThan(0.5).and(gMt.w.lessThan(5.5));
  const isMudGrainRender = gMt.w.greaterThan(3.5).and(gMt.w.lessThan(4.5));
  const gW = gMt.x.mul(select(isWaterGrain, float(0.40), select(isSandGrain, float(0.62), float(0.88)))).mul(gAlive).mul(gCamFade);
  const gStretchMul = select(isWaterGrain, float(2.8), select(isEarthGrainRender, float(1.15), float(1.0)));
  const gL = gW.mul(
    select(isWaterGrain, float(2.4), float(1.0))
      .add(min(select(isWaterGrain, float(10.0), select(isEarthGrainRender, float(3.05), float(3.4))), gSpd.mul(gMt.z).mul(gStretchMul))),
  );
  grainMat.positionNode = gPA.xyz
    .add(gSide.mul(positionLocal.x.mul(gW)))
    .add(gAlong.mul(positionLocal.y.mul(gL)));

  // ZERO sparkle on dirt/clay/mud/sand (eliminates white TV-snow confetti dots!); sparkle ONLY on snow/water!
  const isSnowGrain = gMt.w.greaterThan(5.5).and(gMt.w.lessThan(6.5));
  const gSparkle = pow(max(float(1e-4), abs(sin(uTime.mul(16.0).add(gCS.w)))), 12.0)
    .mul(select(isWaterGrain, float(0.08), select(isSnowGrain, float(0.45), float(0.0))))
    .mul(clamp(uSunDir.y.mul(3.0), 0.0, 1.0));
  const earthLitMul = select(isEarthGrainRender, float(0.74), float(1.0));
  const gSunLit = vec3(float(0.22).mul(uAmbientLight)).add(uSunColor.mul(float(0.52).mul(clamp(uSunDir.y.mul(1.8).add(0.20), 0.08, 0.88)))).mul(earthLitMul);
  const gBaseTint = select(isWaterGrain, mix(gCS.xyz, vec3(0.66, 0.70, 0.74), 0.45), gCS.xyz);

  // Specular flashes are strongest looking through the fan toward the sun.
  const glint = pow(clamp(dot(normalize(gPA.xyz.sub(cameraPosition)), uSunDir), 0.001, 1.0), 5.0)
    .mul(smoothstep(0.0, 0.12, uSunDir.y))
    .mul(select(isMudGrainRender, soilWetT.mul(1.65), select(isWaterGrain, float(1.2), float(0))));
  // In car space the tail lamps sit just above and outboard of each tyre.
  // Evaluate once per vertex so the light stays local as spray leaves the car.
  const sprayLight = pos => {
    const local = uCarInvMat.mul(vec4(pos, 1)).xyz;
    const delta = vec3(local.x.add(2.1), local.y.sub(0.67), abs(local.z).sub(0.72));
    const red = smoothstep(0.05, 2.6, dot(delta, delta)).oneMinus().mul(uSprayLight.y).mul(uHasCar);
    return vec3(1.35, 0.045, 0.01).mul(red).add(vec3(0.95, 0.93, 0.88).mul(uSprayLight.x));
  };
  const vGrainRgb = varying(gBaseTint.mul(gSunLit).add(uSunColor.mul(gSparkle.add(glint)))
    .add(sprayLight(gPA.xyz).mul(select(isMudGrainRender.or(isWaterGrain), soilWetT, float(0)))), 'vGrainRgb');
  const gPeakOp = select(
    isWaterGrain,
    float(0.18),
    select(isSnowGrain, float(0.62), select(isMudGrainRender, float(0.67), float(0.44))),
  );
  const vGrainOp = varying(
    smoothstep(0.0, 0.06, gFrac).mul(float(1.0).sub(smoothstep(0.65, 1.0, gFrac))).mul(gPeakOp).mul(gAlive),
    'vGrainOp',
  );
  const gDist = length(uv().sub(0.5).mul(2.0));
  grainMat.colorNode = vGrainRgb;
  // W1 WGSL Fix: Strictly ascending smoothstep (revives all 12,288 fine mud/water droplets!)
  grainMat.opacityNode = smoothstep(0.25, 1.0, gDist).oneMinus().mul(vGrainOp);

  const grainMesh = new T.InstancedMesh(quadGeom, grainMat, GRAIN_COUNT);
  grainMesh.name = 'GPU_MICRO_GRAINS_AND_DROPLETS';
  grainMesh.frustumCulled = false;
  grainMesh.renderOrder = 6;
  for (let i = 0; i < GRAIN_COUNT; i++) grainMesh.setMatrixAt(i, idMat);
  grainMesh.instanceMatrix.needsUpdate = true;
  group.add(grainMesh);

  // --- MESH 3: 2,048 Procedural FBM-Torn Fluid Sheets & Liquid Ribbons (Zero Repeating Cards!) ---
  const sheetMat = new T.MeshBasicNodeMaterial();
  sheetMat.name = 'WEBGPU_FBM_FLUID_SHEETS_TSL';
  sheetMat.transparent = true;
  sheetMat.depthWrite = false;
  sheetMat.side = T.DoubleSide;
  sheetMat.forceSinglePass = true;

  const sIdx = instanceIndex;
  const sPA = sPosBuf.element(sIdx);
  const sVM = sVelBuf.element(sIdx);
  const sCS = sColBuf.element(sIdx);
  const sMt = sMetaBuf.element(sIdx);

  const sFrac = clamp(sPA.w.div(max(float(0.08), sVM.w)), 0.0, 1.0);
  const sAlive = select(sPA.w.lessThan(sVM.w).and(sMt.x.greaterThan(0.004)), float(1.0), float(0.0));
  const sSpd = length(sVM.xyz);
  const sVDir = sVM.xyz.div(max(float(0.05), sSpd));
  const sToCam = normalize(cameraPosition.sub(sPA.xyz));
  const sRawSide = cross(sToCam, sVDir);
  const sSideLen = length(sRawSide);
  const sSide = select(
    sSideLen.greaterThan(0.02),
    sRawSide.div(max(float(0.02), sSideLen)),
    normalize(cross(vec3(0.0, 1.0, 0.0), sToCam)),
  );
  const sAlong = select(sSpd.greaterThan(0.25), sVDir, cross(sToCam, sSide));

  const sCamFade = smoothstep(1.45, 2.75, length(cameraPosition.sub(sPA.xyz)));
  const sW = sMt.x.mul(float(0.72).add(sFrac.mul(1.85))).mul(sAlive).mul(sCamFade);
  const sL = sW.mul(float(1.15).add(min(float(4.2), sSpd.mul(sMt.z))));
  sheetMat.positionNode = sPA.xyz
    .add(sSide.mul(positionLocal.x.mul(sW)))
    .add(sAlong.mul(positionLocal.y.mul(sL)));

  const sBacklit = pow(max(float(1e-4), clamp(dot(sToCam.negate(), uSunDir), 0.0, 1.0)), 3.0).mul(clamp(uSunDir.y.mul(3.2), 0.0, 1.0));
  const sSunLit = min(
    vec3(1.18, 1.18, 1.18),
    vec3(float(0.34).mul(uAmbientLight))
      .add(uSunColor.mul(float(0.70).mul(clamp(uSunDir.y.mul(1.8).add(0.28), 0.12, 1.0))))
      .add(uSunColor.mul(sBacklit.mul(0.34))),
  );

  const mudFilm = select(sMt.w.greaterThan(3.5).and(sMt.w.lessThan(4.5)), soilWetT, float(0));
  const vSheetRgb = varying(sCS.xyz.mul(sSunLit).add(uSunColor.mul(sBacklit.add(0.09)).mul(mudFilm).mul(0.84)).add(sprayLight(sPA.xyz).mul(mudFilm).mul(0.62)), 'vSheetRgb');
  const vSheetInfo = varying(vec4(sCS.w, sFrac, sAlive, sMt.w), 'vSheetInfo');

  // LIVE RAYLEIGH-TAYLOR PROCEDURAL FBM SHEET TEARING & DROPLET ATOMIZATION IN FRAGMENT SHADER!
  const sUv = uv();
  const sSeed = vSheetInfo.x;
  const sAgeF = vSheetInfo.y;
  const sEllip = length(vec2(sUv.x.sub(0.5).mul(2.1), sUv.y.sub(0.5).mul(2.05)));
  // W1 WGSL Fix: Strictly ascending smoothstep (revives all 2,048 stretched liquid mud spray fans!)
  const sBaseShape = smoothstep(0.15, 1.0, sEllip).oneMinus();
  // Per-particle animated domain-warped FBM tears organic lacy holes & droplets through the liquid sheet!
  const fbmCoord = vec2(sUv.x.mul(3.4).add(sSeed), sUv.y.mul(5.2).sub(sAgeF.mul(2.4)).add(sSeed.mul(0.7)));
  const sBreakup = fbm2(fbmCoord);
  const sFineDrops = fbm2(fbmCoord.mul(2.4).add(vec2(11.3, 4.7)));
  const erodeCut = mix(float(0.24), float(0.76), sAgeF);
  const lacyMask = smoothstep(erodeCut, erodeCut.add(0.28), sBreakup.mul(0.68).add(sFineDrops.mul(0.45)).mul(sBaseShape.add(0.28)));
  const sPeakOp = select(
    vSheetInfo.w.greaterThan(7.5),
    float(0.16), // Soft translucent wet highway spray ribbon (main look is the volumetric mist cloud!)
    select(
      vSheetInfo.w.greaterThan(6.5),
      float(0.19), // Delicate translucent lacy river/pond bow-wave liquid curtain (never solid white glare!)
      select(vSheetInfo.w.greaterThan(3.5).and(vSheetInfo.w.lessThan(5.5)), float(0.46), float(0.38)), // Viscous dark wet mud!
    ),
  );
  // Gate SOIL liquid mud sheets strictly off when soil is dry (< 0.30)!
  const isSoilSheetFrag = vSheetInfo.w.greaterThan(4.5).and(vSheetInfo.w.lessThan(5.5));
  const soilSheetGateFrag = select(isSoilSheetFrag, smoothstep(0.28, 0.56, effMoistGpu), float(1.0));
  const sAlpha = sBaseShape.mul(lacyMask)
    .mul(smoothstep(0.0, 0.08, sAgeF))
    .mul(float(1.0).sub(smoothstep(0.56, 1.0, sAgeF)))
    .mul(sPeakOp)
    .mul(soilSheetGateFrag)
    .mul(vSheetInfo.z);
  // Subtle frothy rim highlights on water AND wet specular glint on glossy liquid mud sheets!
  const isMudSheetFrag = vSheetInfo.w.greaterThan(3.5).and(vSheetInfo.w.lessThan(5.5));
  const foamRim = smoothstep(0.36, 0.80, sFineDrops).mul(select(isMudSheetFrag, float(0.08), float(0.11)));
  sheetMat.colorNode = vSheetRgb.add(select(isMudSheetFrag, vec3(0.22, 0.16, 0.11), vec3(1.0, 1.0, 1.0)).mul(foamRim));
  sheetMat.opacityNode = sAlpha;

  const sheetMesh = new T.InstancedMesh(quadGeom, sheetMat, SHEET_COUNT);
  sheetMesh.name = 'GPU_FBM_FLUID_SHEETS';
  sheetMesh.frustumCulled = false;
  sheetMesh.renderOrder = 6;
  for (let i = 0; i < SHEET_COUNT; i++) sheetMesh.setMatrixAt(i, idMat);
  sheetMesh.instanceMatrix.needsUpdate = true;
  group.add(sheetMesh);

  // --- MESH 4: 2,560 Normal-Mapped 6-Way-Lit Volumetric Plumes with FBM Edge Erosion ---
  const { albedoTex: plumeAlbedoTex, normalTex: plumeNormalTex } = createVolumetricPlumeAtlases(T, plumePixels);
  const plumeMat = new T.MeshBasicNodeMaterial();
  plumeMat.name = 'WEBGPU_6WAY_VOLUMETRIC_PLUMES_TSL';
  plumeMat.transparent = true;
  plumeMat.depthWrite = false;
  plumeMat.side = T.DoubleSide;
  plumeMat.forceSinglePass = true;

  const pIdx = instanceIndex;
  const pPA = pPosBuf.element(pIdx);
  const pVM = pVelBuf.element(pIdx);
  const pCO = pColBuf.element(pIdx);
  const pMt = pMetaBuf.element(pIdx);

  const pFrac = clamp(pPA.w.div(max(float(0.1), pVM.w)), 0.0, 1.0);
  const pAlive = select(pPA.w.lessThan(pVM.w).and(pCO.w.greaterThan(0.001)), float(1.0), float(0.0));
  const pCamFade = smoothstep(1.35, 3.6, length(cameraPosition.sub(pPA.xyz)));
  // Volumetric Fog Expansion: dust starts compact behind tyres and expands broadly (~7.5x!) as it thins into sunlit atmospheric fog!
  const isDryDustP = pMt.w.greaterThan(0.5).and(pMt.w.lessThan(5.5));
  const pExpandMul = select(
    isDryDustP,
    float(3.75),
    select(pMt.w.greaterThan(7.5), float(3.4), select(pMt.w.greaterThan(6.5), float(3.8), float(4.0))),
  );
  const pScale = pMt.x.mul(float(0.42).add(pow(max(float(1e-4), pFrac), 0.56).mul(pExpandMul))).mul(pAlive).mul(pCamFade);
  // Velocity-sheared streaming aspect ratio + organic per-puff aspect jitter
  const pSpd = length(pVM.xyz);
  const pAspectVar = float(0.84).add(fract(pMt.y.mul(3.17)).mul(0.36));
  const pStretch = pAspectVar.mul(float(1.0).add(min(float(0.92), pSpd.mul(0.12)).mul(float(1.0).sub(pFrac.mul(0.72)))));

  const pToCam = normalize(cameraPosition.sub(pPA.xyz));
  const pUpRef = select(abs(pToCam.y).greaterThan(0.98), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0));
  const pRight = normalize(cross(pUpRef, pToCam));
  const pUp = cross(pToCam, pRight);

  const cA = cos(pMt.y), sA = sin(pMt.y);
  // Rotated billboard tangent basis for exact 6-way normal-map sun lighting!
  const rotRight = pRight.mul(cA).add(pUp.mul(sA));
  const rotUp = pUp.mul(cA).sub(pRight.mul(sA));
  plumeMat.positionNode = pPA.xyz
    .add(rotRight.mul(positionLocal.x.mul(pScale).mul(pStretch)))
    .add(rotUp.mul(positionLocal.y.mul(pScale)));

  const pTile = pMt.z;
  const pColI = pTile.mod(4.0);
  const pRowI = float(1.0).sub(floor(pTile.div(4.0)));
  const pAtlasUv = vec2(pColI.add(uv().x).div(4.0), pRowI.add(uv().y).div(2.0));

  // Project sun direction into the rotated billboard tangent space for genuine 6-way relief + Henyey-Greenstein forward scattering!
  const sunTang = vec3(dot(uSunDir, rotRight), dot(uSunDir, rotUp), dot(uSunDir, pToCam));
  const cosThetaS = clamp(dot(pToCam.negate(), uSunDir), -1.0, 1.0);
  // RD-3: Physical Henyey-Greenstein (g=0.60) backlit solar scatter so golden-hour sunbeams glow through terracotta clay roost!
  const gHg = float(0.60);
  const hgDenom = pow(max(float(0.08), float(1.0).add(gHg.mul(gHg)).sub(gHg.mul(2.0).mul(cosThetaS))), 1.5);
  const hgPhase = clamp(float(1.0).sub(gHg.mul(gHg)).div(hgDenom).mul(0.28), 0.0, 1.85);
  const pBacklit = hgPhase.mul(clamp(uSunDir.y.mul(3.4).add(0.18), 0.0, 1.0));

  const vPlumeCol = varying(pCO.xyz, 'vPlumeCol');
  const vPlumeSunT = varying(sunTang, 'vPlumeSunT');
  const vPlumeMeta = varying(vec4(pCO.w, pFrac, pBacklit, pAlive), 'vPlumeMeta');
  const vPlumeUv = varying(pAtlasUv, 'vPlumeUv');
  const vPlumeLoc = varying(uv(), 'vPlumeLoc');

  // Fine breakup is already in the atlas. A single advected octave
  // combined with its normal channel gives a cheaper moving edge.
  const pWarpA = noise2(vPlumeUv.mul(13.0).add(vec2(vPlumeMeta.y.mul(1.4), vPlumeMeta.y.negate().mul(0.9))));
  const pColS = plumeAlbedoTex ? texture(plumeAlbedoTex, vPlumeUv) : vec4(1.0, 1.0, 1.0, 0.5);
  const pNrmS = plumeNormalTex ? texture(plumeNormalTex, vPlumeUv).xyz.mul(2.0).sub(1.0) : vec3(0.0, 0.0, 1.0);

  // 6-Way Volumetric Lighting: live uSunColor x 1:1 cloud shadow transmittance (zero hardcoded orange sssAmber!)
  const duskPlumeDim = clamp(uSunDir.y.mul(4.5).add(0.36), 0.24, 1.0);
  const nDotSun = dot(normalize(pNrmS), normalize(vPlumeSunT));
  const sunWrap = clamp(nDotSun.mul(0.58).add(0.48), 0.12, 1.12).mul(clamp(uSunDir.y.mul(2.1).add(0.16), 0.06, 1.0));
  const hemiSky = mix(float(0.28), float(0.54), clamp(pNrmS.y.mul(0.5).add(0.5), 0.0, 1.0)).mul(uAmbientLight).mul(duskPlumeDim);
  const rimTrans = mix(float(1.58), float(0.58), smoothstep(0.09, 0.92, pColS.a));
  const skyAmbTint = mix(vec3(0.58, 0.64, 0.76), vec3(0.92, 0.89, 0.85), clamp(uSunDir.y.mul(2.5), 0.0, 1.0));

  // Soft outer safety falloff + smooth volumetric fog thinning (clouds widen & soften into fog instead of breaking up & vanishing abruptly!)
  const pEdgeR = length(vPlumeLoc.sub(0.5).mul(2.0));
  const pSoftEdge = smoothstep(0.12, 1.0, pEdgeR).oneMinus();
  const pFilament = pWarpA.mul(0.68).add(pNrmS.x.mul(0.16)).add(0.16);
  // As age advances, filament contrast smooths out so old clouds merge seamlessly into uniform atmospheric haze!
  const fogSmooth = mix(float(0.46).add(pFilament.mul(0.84)), float(0.82).add(pFilament.mul(0.24)), smoothstep(0.25, 0.85, vPlumeMeta.y));
  const pRawDensity = pColS.a.mul(pSoftEdge).mul(fogSmooth);
  const pCut = mix(float(0.06), float(0.22), vPlumeMeta.y);
  const pErodedA = smoothstep(pCut, pCut.add(0.52), pRawDensity);
  // Silky optical fog dissipation: slow thinning as the clouds spread.
  // Clay lifts promptly at the contact patch, then spreads into a
  // thinner veil. Use seconds so long-lived dust does not appear late.
  const vAge = varying(pPA.w, 'vPlumeAge');
  const pIsSpray = varying(select(pMt.w.greaterThan(3.5).and(pMt.w.lessThan(4.5)).or(pMt.w.greaterThan(6.5)), float(1), float(0)), 'vSpray');
  const pFadeIn = smoothstep(0.0, mix(float(0.095), float(0.035), pIsSpray), vAge);
  const pFogDecay = pow(max(float(1e-4), float(1.0).sub(vPlumeMeta.y)), float(1.38));
  const pEnv = pFadeIn.mul(pFogDecay);

  function bindPlumeColorNode() {
    const pCloudTrans = activeCloudUniforms
      ? clamp(cloudDirect(vec2(pPA.x, pPA.z), activeCloudUniforms), float(0.16), float(1.05))
      : float(1.0);
    // Sample at the centre of each puff in the vertex stage. Attenuate
    // direct and transmitted light together while keeping ambient fill.
    const transmission = dustField?.texture ? Fn(() => {
      const light = float(1).toVar();
      If(pAlive.greaterThan(0).and(isDryDustP).and(effMoistGpu.lessThan(0.7)), () => {
        light.assign(exp(tslCommon.dustOpticalDepth(dustField, pPA.xyz, uSunDir).negate()));
      });
      return light;
    })() : float(1);
    const vPlumeCloud = varying(pCloudTrans.mul(transmission), 'vPlumeCloud');
    const directSunLit = uSunColor.mul(vPlumeCloud);
    const sssLive = directSunLit.mul(vPlumeMeta.z).mul(rimTrans).mul(1.05).mul(duskPlumeDim);
    plumeMat.colorNode = vPlumeCol.mul(pColS.rgb)
      .mul(skyAmbTint.mul(hemiSky).add(directSunLit.mul(sunWrap.mul(0.84))))
      .add(vPlumeCol.mul(sssLive)).add(varying(sprayLight(pPA.xyz)).mul(pIsSpray).mul(0.62));
    plumeMat.needsUpdate = true;
  }
  bindPlumeColorNode();
  // Soft volumetric depth-faded particle contact (1.15 m) blends dust smoothly into ground & bodywork without killing low wake fog!
  let pSoftDepth = float(1.0);
  if (TSL.viewportLinearDepth && TSL.linearDepth && TSL.cameraFar) {
    const sceneLinZ = TSL.viewportLinearDepth.mul(TSL.cameraFar);
    const fragLinZ = TSL.linearDepth().mul(TSL.cameraFar);
    pSoftDepth = smoothstep(0.0, mix(float(1.15), float(0.42), pIsSpray), sceneLinZ.sub(fragLinZ));
  }
  plumeMat.opacityNode = pErodedA.mul(vPlumeMeta.x).mul(pEnv).mul(vPlumeMeta.w).mul(pSoftDepth);

  const plumeMesh = new T.InstancedMesh(quadGeom, plumeMat, PLUME_COUNT);
  plumeMesh.name = 'GPU_6WAY_VOLUMETRIC_PLUMES';
  plumeMesh.frustumCulled = false;
  plumeMesh.renderOrder = 5;
  for (let i = 0; i < PLUME_COUNT; i++) plumeMesh.setMatrixAt(i, idMat);
  plumeMesh.instanceMatrix.needsUpdate = true;
  group.add(plumeMesh);

  scene.add(group);

  // --- Runtime Ring Cursors & Prewarm (Zero GC!) ---
  let initialized = false;
  let debrisCursor = 0, grainCursor = 0, sheetCursor = 0, plumeCursor = 0;
  const acc = {
    debris: [0, 0, 0, 0],
    grain: [0, 0, 0, 0],
    sheet: [0, 0, 0, 0],
    plume: [0, 0, 0, 0],
  };
  let elapsed = 0;
  let frameCounter = 0;
  let qualityScale = 1.0;
  let lastTick = -1;
  let totalDebrisSpawned = 0, totalGrainsSpawned = 0, totalSheetsSpawned = 0, totalPlumesSpawned = 0;
  const invCarTmp = new T.Matrix4();
  const adaptedWfx = new Float32Array(40);
  const wheelSlipsBuf = new Float32Array(4);

  const contact = {};
  const rivalAcc = {
    sheet: new Float32Array(6),
    debris: [0, 0, 0, 0, 0, 0],
    grain: [0, 0, 0, 0, 0, 0],
    plume: [0, 0, 0, 0, 0, 0],
  };

  // Conservative upper bounds in simulation seconds for each spawn
  // kernel. The final dispatch retires the last slot before a layer sleeps.
  const layers = [
    { mesh: debrisMesh, kernel: computeDebrisStep, spans: wDebrisSpanArr, life: 1.6 },
    { mesh: grainMesh, kernel: computeGrainStep, spans: wGrainSpanArr, life: 1.5 },
    { mesh: sheetMesh, kernel: computeSheetStep, spans: wSheetSpanArr, life: 0.95 },
    { mesh: plumeMesh, kernel: computePlumeStep, spans: wPlumeSpanArr, life: 9.2 },
  ];
  const pending = [];

  function clear() {
    if (initialized) {
      renderer.compute([computeDebrisClear, computeGrainClear, computeSheetClear, computePlumeClear]);
    }
    for (const layer of layers) layer.remaining = 0;
    debrisMesh.visible = false;
    grainMesh.visible = false;
    sheetMesh.visible = false;
    plumeMesh.visible = false;
    debrisCursor = grainCursor = sheetCursor = plumeCursor = 0;
    acc.debris.fill(0); acc.grain.fill(0); acc.sheet.fill(0); acc.plume.fill(0);
    rivalAcc.sheet.fill(0); rivalAcc.debris.fill(0); rivalAcc.grain.fill(0); rivalAcc.plume.fill(0);
    for (let i = 0; i < EMITTER_SLOTS; i++) {
      wDebrisSpanArr[i].set(0, 0, 0, 0);
      wGrainSpanArr[i].set(0, 0, 0, 0);
      wSheetSpanArr[i].set(0, 0, 0, 0);
      wPlumeSpanArr[i].set(0, 0, 0, 0);
    }
  }

  function setFxQuality(q) {
    qualityScale = q === 'low' ? 0.42 : (q === 'medium' ? 0.72 : 1.0);
  }

  function setCloudUniforms(cu) {
    if (cu && cu !== activeCloudUniforms) {
      activeCloudUniforms = cu;
      bindPlumeColorNode();
    }
  }

  function prewarm(enable) {
    if (enable) {
      if (!initialized) {
        renderer.compute([computeDebrisClear, computeGrainClear, computeSheetClear, computePlumeClear]);
        initialized = true;
      }
      uDt.value = 0.016;
      renderer.compute([computeDebrisStep, computeGrainStep, computeSheetStep, computePlumeStep]);
      debrisMesh.visible = true;
      grainMesh.visible = true;
      sheetMesh.visible = true;
      plumeMesh.visible = true;
    } else {
      clear();
    }
  }

  function update(dtSec, {
    state = null,
    carRoot = null,
    sunDirVec = null,
    sunColor = null,
    cloudUniforms: nextCloudUniforms = null,
    darkness = 0,
    floodDemand = 0,
    wetness = 0,
    soilMoisture = null,
    puddleLevel = null,
    snowCover = 0,
    roadC = -5,
    iceAt = null, snowAt = null,
    windWorldX = WIND_DIR_X * 1.4,
    windWorldZ = WIND_DIR_Z * 1.4,
    carSpeedMps = 0,
    activeMapId = 0,
    derbyRivals = null,
    rivalStride = 16,
  } = {}) {
    if (nextCloudUniforms && nextCloudUniforms !== activeCloudUniforms) {
      setCloudUniforms(nextCloudUniforms);
    }
    if (!initialized) {
      renderer.compute([computeDebrisClear, computeGrainClear, computeSheetClear, computePlumeClear]);
      initialized = true;
    }

    const dt = Math.min(0.05, Math.max(0.0, dtSec || 0));
    if (dt <= 0) return;
    elapsed += dt;
    frameCounter++;

    const tick = state?.tick ?? 0;
    if (tick < lastTick && tick <= 2) {
      clear();
    }
    lastTick = tick;

    const effWet = Math.max(0, Math.min(1, wetness || 0));
    const effSoilMoist = (soilMoisture !== null && soilMoisture !== undefined && Number.isFinite(soilMoisture))
      ? Math.max(0, Math.min(1, Math.max(soilMoisture, effWet)))
      : effWet;
    const effPuddle = puddleLevel !== null ? puddleLevel : effWet;
    const waterSaturation = Math.max(0, Math.min(1, effPuddle * 0.74 + effWet * 0.34));

    uDt.value = dt;
    uTime.value = elapsed;
    uSprayLight.value.set(floodDemand, Math.max(floodDemand * 0.72, (state?.cockpit?.[15] ?? 0) > 0.15 ? 1 : 0));
    uFrameSeed.value = (frameCounter % 4096) + 1.0;
    if (sunDirVec) uSunDir.value.copy(sunDirVec).normalize();
    else if (activeCloudUniforms?.uLightDir?.value) uSunDir.value.copy(activeCloudUniforms.uLightDir.value).normalize();
    else if (activeCloudUniforms?.uSunDir?.value) uSunDir.value.copy(activeCloudUniforms.uSunDir.value).normalize();

    if (sunColor?.isColor) {
      uSunColor.value.copy(sunColor);
    } else if (Array.isArray(sunColor) && sunColor.length >= 3) {
      uSunColor.value.setRGB(sunColor[0], sunColor[1], sunColor[2]);
    } else if (activeCloudUniforms?.uSunColor?.value?.isColor) {
      uSunColor.value.copy(activeCloudUniforms.uSunColor.value);
    } else {
      // Elevation-based fallback Kelvin if caller didn't pass explicit sunColor: midday white -> golden hour -> twilight cool
      const sy = Math.max(0, Math.min(1, uSunDir.value.y));
      const highT = Math.max(0, Math.min(1, (sy - 0.14) / 0.42));
      const lowR = 1.0, lowG = 0.64, lowB = 0.34;
      const hiR = 1.0, hiG = 0.96, hiB = 0.90;
      const ovcT = Math.max(0, Math.min(1, darkness * 0.85));
      const r = (lowR + (hiR - lowR) * highT) * (1 - ovcT * 0.42) + 0.56 * ovcT * 0.42;
      const g = (lowG + (hiG - lowG) * highT) * (1 - ovcT * 0.36) + 0.62 * ovcT * 0.36;
      const b = (lowB + (hiB - lowB) * highT) * (1 - ovcT * 0.25) + 0.72 * ovcT * 0.25;
      uSunColor.value.setRGB(r, g, b);
    }

    uAmbientLight.value = Math.max(0.18, 1.0 - darkness * 0.76);
    uWetness.value = effWet;
    uSoilMoisture.value = effSoilMoist;
    uWaterSat.value = waterSaturation;
    uSnowCover.value = Math.max(0, Math.min(1, snowCover));
    // The worker already supplies the sheltered horizontal wind in world
    // coordinates. Preserve calm conditions and the sign of both components.
    uWindVec.value.set(windWorldX, windWorldZ);

    if (carRoot) {
      carRoot.updateWorldMatrix(true, false);
      uCarMat.value.copy(carRoot.matrixWorld);
      invCarTmp.copy(carRoot.matrixWorld).invert();
      uCarInvMat.value.copy(invCarTmp);
      uHasCar.value = 1.0;
      const openings = extractCabinOpenings(state);
      uCabinOpen.value = openings.windscreenGone ? 1.0 : 0.0;
    } else {
      uHasCar.value = 0.0;
    }

    const rawWfx = state?.wheelFx;
    const rawSoft = state?.softTerrain;
    for (let i = 0; i < 4; i++) {
      const lonS = rawSoft && rawSoft.length >= 40 ? Math.abs(rawSoft[i * 10 + 5] || 0) : 0;
      const latS = rawSoft && rawSoft.length >= 46 ? Math.abs(rawSoft[42 + i] || 0) : 0;
      wheelSlipsBuf[i] = Math.max(lonS, latS * 0.85);
    }
    const spdAbs = Math.abs(carSpeedMps || 0);
    let wfx = rawWfx;
    if (rawWfx && rawWfx.length >= 40) {
      adaptedWfx.set(rawWfx.subarray(0, 40));
      // 4-Surface Placerville Arena: strictly honor Rust's authoritative 4-surface FX_SURF (Tarmac, Sand, Grass, Loam/Mud, Water)!
      if (activeMapId === 0) {
        for (let i = 0; i < 4; i++) {
          const b = i * 10;
          const wx = adaptedWfx[b], wy = adaptedWfx[b + 1];
          const origSurf = Math.round(adaptedWfx[b + 8] || 0);
          const onTarmac = tarmacPadMask(wx, wy) > 0.45;
          const onSandWash = sandWashMask(wx, wy) > 0.35;
          const water = state.waterDepths?.[i] || 0;
          const localCover = snowAt?.(wx, wy) ?? snowCover;
          if (localCover > 0.18 && origSurf !== FX_SURF.WATER) {
            adaptedWfx[b + 8] = FX_SURF.SNOW;
          } else if (iceAt?.(wx, wy) >= 1 && water < 0.001) {
            adaptedWfx[b + 6] = adaptedWfx[b + 7] = 0;
          } else if (water >= 0.003 && origSurf !== FX_SURF.WATER) {
            const flux = tyreSpray(spdAbs, wheelSlipsBuf[i], 0, water, 0, 0);
            adaptedWfx[b + 8] = water > 0.015 || onTarmac ? FX_SURF.WATER : FX_SURF.MUD;
            adaptedWfx[b + 9] = water;
            adaptedWfx[b + 6] = Math.max(flux, adaptedWfx[b + 6] * 0.5);
            adaptedWfx[b + 7] = Math.max(flux, adaptedWfx[b + 7] * 0.5);
          } else if (onTarmac && origSurf !== FX_SURF.WATER) {
            // Cracked rally tarmac paddock: dry tire smoke or fine wet-asphalt spray (NEVER mud/grass remap!)
            if (waterSaturation > 0.14 && spdAbs > 4.5) {
              adaptedWfx[b + 8] = FX_SURF.WET_ASPHALT;
              const speedNorm = Math.max(0, Math.min(1, (spdAbs - 4.2) / 22.0));
              const sprayFlux = Math.min(1.0, speedNorm * speedNorm * (i >= 2 ? 1.15 : 0.75) * (0.45 + waterSaturation * 0.75));
              adaptedWfx[b + 6] = Math.max(adaptedWfx[b + 6], sprayFlux);
              adaptedWfx[b + 7] = Math.max(adaptedWfx[b + 7], sprayFlux * 0.68);
            }
          } else if (origSurf === FX_SURF.SOIL || origSurf === FX_SURF.MUD || origSurf === FX_SURF.SAND || origSurf === FX_SURF.GRASS) {
            const off = ovalSignedOffset(wx, wy);
            let mappedSurf = origSurf;
            if (onSandWash || (off > OVAL_HALF_WIDTH && off <= OVAL_SAND_OUTER)) {
              mappedSurf = effSoilMoist > 0.68 ? FX_SURF.MUD : FX_SURF.SAND;
            } else if ((origSurf === FX_SURF.SOIL || origSurf === FX_SURF.MUD) && effSoilMoist > 0.56) {
              mappedSurf = FX_SURF.MUD;
            }
            adaptedWfx[b + 8] = mappedSurf;
            // Subtle ground-hugging dust wake starts gently at cruising speed; solid clod/grit roost gated strictly to > 7.8 m/s OR hard wheelspin!
            const dustDriveFlux = Math.max(0, Math.min(1, (spdAbs - 2.4) / 13.0));
            if (dustDriveFlux > 0.04) {
              adaptedWfx[b + 6] = Math.max(adaptedWfx[b + 6], dustDriveFlux * (effSoilMoist > 0.55 ? 0.28 : 0.78));
            }
            const roostGate = Math.max(
              Math.max(0, Math.min(1, (spdAbs - 7.8) / 8.5)),
              Math.max(0, Math.min(1, (wheelSlipsBuf[i] - 0.34) / 0.36)),
            );
            if (roostGate > 0.02) {
              const rearScale = i >= 2 ? 1.0 : 0.22;
              adaptedWfx[b + 7] = Math.max(adaptedWfx[b + 7] * roostGate, roostGate * rearScale * (mappedSurf === FX_SURF.MUD ? 0.72 : 0.52));
              // Low ballistic lift behind the rear tyres (y < 0.75 m — NEVER 4.5 m/s straight up into the sky/camera!)
              adaptedWfx[b + 5] = Math.min(2.3, Math.max(0.55, adaptedWfx[b + 5] * 0.52 + roostGate * 0.95));
            } else {
              adaptedWfx[b + 7] = 0.0;
              adaptedWfx[b + 5] = Math.min(1.4, adaptedWfx[b + 5] * 0.45);
            }
            if (mappedSurf === FX_SURF.MUD && localCover < 0.45) {
              const hydro = lidarHydrologyBlender(wx, wy);
              const basin = Math.min(1, hydro.puddleBasin + hydro.runoffChannel * 0.35);
              const spray = tyreSpray(spdAbs, wheelSlipsBuf[i], effSoilMoist, state.waterDepths?.[i] || 0,
                sampleTyreCut?.(wx, wy) ?? 0, basin);
              // The simulation's mud channel carries sinkage, not liquid
              // depth. Feed the GPU an equivalent film for the splash.
              adaptedWfx[b + 9] = spray * 0.025;
              adaptedWfx[b + 6] = Math.max(adaptedWfx[b + 6] * 0.45, spray);
              adaptedWfx[b + 7] = Math.max(adaptedWfx[b + 7], spray);
              adaptedWfx[b + 5] = Math.min(4.3, adaptedWfx[b + 5] + spray * 2.3);
            }
          }
        }
      } else {
        // Off-road / rally maps (e.g. Gatorback): enrich high-speed dry clay dust & wet mud/river flux without overriding Rust FX_SURF!
        for (let i = 0; i < 4; i++) {
          const b = i * 10;
          const origSurf = Math.round(adaptedWfx[b + 8] || 0);
          if ((snowAt?.(adaptedWfx[b], adaptedWfx[b+1]) ?? snowCover) > .18 && origSurf !== FX_SURF.WATER) {
            adaptedWfx[b + 8] = FX_SURF.SNOW;
          }
          const driveFlux = Math.max(0, Math.min(1, (spdAbs - 2.6) / 14.0));
          const roostGate = Math.max(
            Math.max(0, Math.min(1, (spdAbs - 7.8) / 8.5)),
            Math.max(0, Math.min(1, (wheelSlipsBuf[i] - 0.34) / 0.36)),
          );
          const rearBoost = i >= 2 ? 1.15 : 0.25;
          if (origSurf === FX_SURF.SOIL || origSurf === FX_SURF.SAND || origSurf === FX_SURF.MUD || origSurf === FX_SURF.GRASS) {
            if (driveFlux > 0.04) {
              adaptedWfx[b + 6] = Math.min(1.0, Math.max(adaptedWfx[b + 6] * 0.85, driveFlux * rearBoost * (effSoilMoist > 0.55 ? 0.28 : 0.76)));
            }
            adaptedWfx[b + 7] = roostGate > 0.02
              ? Math.min(1.0, Math.max(adaptedWfx[b + 7] * roostGate, roostGate * rearBoost * (origSurf === FX_SURF.MUD ? 0.75 : 0.56)))
              : 0.0;
            adaptedWfx[b + 5] = Math.min(2.3, Math.max(0.45, adaptedWfx[b + 5] * 0.52));
          }
        }
      }
      // Keep dust plumes & roost trailing cleanly from the REAR wake rather than enveloping the front fenders/doors!
      for (let i = 0; i < 4; i++) {
        const b = i * 10;
        const sId = Math.round(adaptedWfx[b + 8] || 0);
        // Rust zeros the launch vector when the tyre loses contact.
        // Surface remapping must not turn a jump into four spray emitters.
        if (!rawWfx[b+5] && !rawWfx[b+3] && !rawWfx[b+4]) {
          adaptedWfx[b+6] = adaptedWfx[b+7] = 0;
          continue;
        }
        if (sId === FX_SURF.SNOW) {
          // A light dusting cannot supply a full plume even on a fast lap.
          // A partial layer may still carry an underlying soil ejection velocity.
          const cover = snowAt?.(adaptedWfx[b],adaptedWfx[b+1]) ?? snowCover;
          const spin = Math.min(1, Math.max(0, (wheelSlipsBuf[i] - .12) / .7));
          const flux = Math.min(1, Math.max(0,(spdAbs-1)/20) + spin*.64) * cover;
          adaptedWfx[b+5] = Math.min(adaptedWfx[b+5], .8 + spdAbs*.08 + spin*1.35);
          adaptedWfx[b+6] = flux * (i < 2 ? .36 : 1);
          adaptedWfx[b+7] = flux * (i < 2 ? .22 : .68);
        }
        if (i >= 2) continue;
        if (sId === FX_SURF.SOIL || sId === FX_SURF.SAND || sId === FX_SURF.GRAVEL || sId === FX_SURF.GRASS || sId === FX_SURF.MUD) {
          adaptedWfx[b + 6] *= 0.26;
          adaptedWfx[b + 7] *= 0.20;
        }
      }
      wfx = adaptedWfx;
    }
    const budgets = computeWheelSpawnBudgets(wfx, dt, acc, qualityScale, {
      waterSaturation,
      gustPhase: elapsed,
      soilMoisture: effSoilMoist,
      carSpeedMps: spdAbs,
      wheelSlips: wheelSlipsBuf,
      roadC, waterDepths: state?.waterDepths,
    });
    for (let i = 0; i < 4; i++) {
      const b = i * 10;
      const { debrisN, grainN, sheetN, plumeN, surfId } = budgets[i];
      if (wfx && wfx.length >= b + 10 && (debrisN > 0 || grainN > 0 || sheetN > 0 || plumeN > 0)) {
        const wx = wfx[b], wy = wfx[b + 1], wz = wfx[b + 2];
        const vx = wfx[b + 3], vy = wfx[b + 4], vz = wfx[b + 5];
        const pFlux = wfx[b + 6], cFlux = wfx[b + 7], depth = wfx[b + 9];
        const roadY = wz - 0.04;

        wPosSurfArr[i].set(wx, wz, -wy, surfId);
        // Direct the displaced film outwards along the actual axle, also in a slide.
        const lateral = surfId === FX_SURF.MUD ? Math.min(3.8, depth * 158) * (i % 2 ? 1 : -1) : 0;
        const yaw = state?.current?.[2] ?? 0;
        wVelDepthArr[i].set(vx + lateral * Math.sin(yaw), vz, -vy + lateral * Math.cos(yaw), depth);

        wDebrisSpanArr[i].set(debrisCursor, debrisN, cFlux, roadY);
        wGrainSpanArr[i].set(grainCursor, grainN, Math.max(cFlux, pFlux), roadY);
        wSheetSpanArr[i].set(sheetCursor, sheetN, cFlux, roadY);
        wPlumeSpanArr[i].set(plumeCursor, plumeN, pFlux, roadY);

        debrisCursor = (debrisCursor + debrisN) % DEBRIS_COUNT;
        grainCursor = (grainCursor + grainN) % GRAIN_COUNT;
        sheetCursor = (sheetCursor + sheetN) % SHEET_COUNT;
        plumeCursor = (plumeCursor + plumeN) % PLUME_COUNT;

        totalDebrisSpawned += debrisN;
        totalGrainsSpawned += grainN;
        totalSheetsSpawned += sheetN;
        totalPlumesSpawned += plumeN;
      } else {
        wDebrisSpanArr[i].set(0, 0, 0, 0);
        wGrainSpanArr[i].set(0, 0, 0, 0);
        wSheetSpanArr[i].set(0, 0, 0, 0);
        wPlumeSpanArr[i].set(0, 0, 0, 0);
      }
    }

    // Phase 4 (REF-06): All 6 active AI derby rivals kick 3D clay clods, grit & backlit golden roost from rear tyres!
    const nRivals = (derbyRivals && derbyRivals.length >= rivalStride)
      ? Math.min(6, Math.floor(derbyRivals.length / rivalStride))
      : 0;
    for (let ri = 0; ri < 6; ri++) {
      const slot = 4 + ri;
      wSheetSpanArr[slot].set(0, 0, 0, 0);
      if (ri >= nRivals) {
        wDebrisSpanArr[slot].set(0, 0, 0, 0);
        wGrainSpanArr[slot].set(0, 0, 0, 0);
        wPlumeSpanArr[slot].set(0, 0, 0, 0);
        continue;
      }
      const rb = ri * rivalStride;
      const rx = derbyRivals[rb];
      const ry = derbyRivals[rb + 1];
      const yaw = derbyRivals[rb + 3];
      const rvx = derbyRivals[rb + 6] || 0;
      const rvy = derbyRivals[rb + 7] || 0;
      const spd = Math.hypot(rvx, rvy);
      const wrecked = (derbyRivals[rb + 11] || 0) > 0.5;
      const off = ovalSignedOffset(rx, ry);
      const right = (frameCounter + ri) & 1;
      const {x:wx, y:wy, z, scrub, surface, water} = rearContact(contact, derbyRivals, rivalStride, ri, right);
      const localCover = snowAt?.(wx, wy) ?? snowCover;
      const frozen = localCover <= .18 && iceAt?.(wx, wy) >= 1 && water < .001;
      if (frozen || wrecked || (spd < 2.2 && scrub < .45) || off > OVAL_BARRIER_OFFSET) {
        wSheetSpanArr[slot].set(0, 0, 0, 0);
        wDebrisSpanArr[slot].set(0, 0, 0, 0);
        wGrainSpanArr[slot].set(0, 0, 0, 0);
        wPlumeSpanArr[slot].set(0, 0, 0, 0);
        continue;
      }
      const speedNorm = Math.max(0, Math.min(1, (spd - 2.0) / 16.0));
      const cx = Math.cos(yaw), sy = Math.sin(yaw);
      const snow = localCover > .18 && water < .024;
      const powder = snow ? powderFraction(roadC, water) : 0;
      const wet = effSoilMoist > .56;
      const surfId = snow ? FX_SURF.SNOW : water > .015 ? FX_SURF.WATER
        : surface === FX_SURF.DRY_ASPHALT ? (wet ? FX_SURF.WET_ASPHALT : FX_SURF.DRY_ASPHALT)
        : wet && surface === FX_SURF.SOIL ? FX_SURF.MUD : surface;
      // Share the player's film response. Dry asphalt does not emit clay.
      const spray = snow ? (1 - powder) * speedNorm * .42 : tyreSpray(spd, scrub, effSoilMoist, water, scrub*.65, 0);
      const flux = Math.min(1, speedNorm * .84 + scrub*.70 + spray*.36) * (snow ? localCover : 1);
      const roadY = z;
      const ejectBack = 3.2 + spd * .40 + scrub * 2;
      const ejectUp = .9 + speedNorm * 1.15 + scrub*.86 + spray*.7;
      const solid = surfId === 0 || surfId >= 7 ? 0 :
        Math.min(1, Math.max(scrub, (spd-7.8)/8)) * (1-spray*.7);
      const dry = snow ? powder : surfId === 0 || surfId >= 7 ? 0 :
        Math.max(0, Math.min(1.35,(.78-effSoilMoist)/.30));
      rivalAcc.debris[ri] += dt * flux * solid * 26 * qualityScale;
      rivalAcc.grain[ri] += dt * flux * (solid*58 + spray*44) * qualityScale;
      rivalAcc.plume[ri] += dt * flux * (dry*24 + spray*22) * qualityScale;
      rivalAcc.sheet[ri] += dt * flux * spray * 18 * qualityScale;
      const sN = Math.min(4, Math.floor(rivalAcc.sheet[ri]));
      rivalAcc.sheet[ri] -= sN;
      wSheetSpanArr[slot].set(sheetCursor, sN, flux, roadY);
      sheetCursor = (sheetCursor+sN) % SHEET_COUNT;
      totalSheetsSpawned += sN;
      const dN = Math.min(8, Math.floor(rivalAcc.debris[ri]));
      const gN = Math.min(20, Math.floor(rivalAcc.grain[ri]));
      const pN = Math.min(8, Math.floor(rivalAcc.plume[ri]));
      rivalAcc.debris[ri] -= dN;
      rivalAcc.grain[ri] -= gN;
      rivalAcc.plume[ri] -= pN;

      const sideJet = (right ? 1 : -1) * (spray*3.4 + scrub*1.45);
      wPosSurfArr[slot].set(wx, z + .055, -wy, surfId);
      wVelDepthArr[slot].set(-cx*ejectBack + sy*sideJet, ejectUp, sy*ejectBack + cx*sideJet,
        Math.min(.14, Math.max(water, spray*.027)));
      wDebrisSpanArr[slot].set(debrisCursor, dN, flux, roadY);
      wGrainSpanArr[slot].set(grainCursor, gN, flux, roadY);
      wPlumeSpanArr[slot].set(plumeCursor, pN, flux * 0.85, roadY);

      debrisCursor = (debrisCursor + dN) % DEBRIS_COUNT;
      grainCursor = (grainCursor + gN) % GRAIN_COUNT;
      plumeCursor = (plumeCursor + pN) % PLUME_COUNT;
      totalDebrisSpawned += dN;
      totalGrainsSpawned += gN;
      totalPlumesSpawned += pN;
    }

    pending.length = 0;
    for (const layer of layers) {
      const alive = advanceParticleLayer(layer, dt);
      layer.mesh.visible = alive;
      if (alive) pending.push(layer.kernel);
    }
    if (pending.length) renderer.compute(pending);
  }

  function getStats() {
    return {
      layers: 4,
      drawCalls: layers.filter(layer => layer.mesh.visible).length,
      debrisCapacity: DEBRIS_COUNT,
      grainCapacity: GRAIN_COUNT,
      sheetCapacity: SHEET_COUNT,
      plumeCapacity: PLUME_COUNT,
      totalGpuParticles: TOTAL_GPU_PARTICLES,
      totalDebrisSpawned,
      totalGrainsSpawned,
      totalSheetsSpawned,
      totalPlumesSpawned,
      qualityScale,
    };
  }

  function dispose() {
    scene.remove(group);
    debrisGeom.dispose();
    quadGeom.dispose();
    debrisMat.dispose();
    grainMat.dispose();
    sheetMat.dispose();
    plumeMat.dispose();
    plumeAlbedoTex?.dispose?.();
    plumeNormalTex?.dispose?.();
  }

  return { group, prewarm, update, clear, setFxQuality, setCloudUniforms, getStats, dispose };
}

// A new particle starts at age zero in its spawn dispatch. Subsequent
// dispatches advance age by the same dt as the GPU, including slow motion.
export function advanceParticleLayer(layer, dt) {
  for (const span of layer.spans) {
    if (span.y > 0) {
      layer.remaining = layer.life;
      return true;
    }
  }
  if (!(layer.remaining > 0)) return false;
  layer.remaining = Math.max(0, layer.remaining - dt);
  return true;
}
