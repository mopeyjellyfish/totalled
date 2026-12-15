// Full-Arena Pure Three.js r187 WebGPU + TSL 4-Surface Persistent Terramechanics & Hydrology Engine (V4 Overhaul).
//
// Grounded in primary engineering literature & matched 1:1 with `sim/src/soft_terrain.rs` & `sim/src/water_terrain.rs`:
//   1. Permanent Full-Arena Impression & Track Canvas (`2048 × 1024` @ `9.375 cm`/texel, `RGBA16F` `persistTex`):
//      - Soft Soil/Sand/Mud: R = permanent `dh_m` (`-0.22..+0.16 m`), G = directional V-chevron lugs, BA = wheel heading
//      - Infield Grass:      R = permanent `dh_m`, G = permanent `turfTear [0..1]`, BA = blade bend heading
//      - Cracked Tarmac:     R = `0.0` (strictly rigid!), G = decaying brown mud/sand carry-out `[0..1]`,
//                            length(BA) encodes crisp high-slip rubber skidmarks (`0.45 + 1.15 * skid`)!
//   2. Hardware-Filtered Macro & Hydrology Texture (`512 × 256` `RGBA16F` `macroHydroTex`):
//      - R = macro `deltaH`, G = `moisture [0..1]`, B = `hardness [0..1]`. Liquid and ice arrive separately in the 384 × 192 RG8 surface.
//      - Slashes terrain fragment bandwidth from 71 → ~24 taps/px on Apple Silicon M4 TBDR (ZERO StorageBuffer fragment reads!).
//   3. WebGPU-Native 3-Ring Geomorphing CDLOD Clipmap (Losasso & Hoppe 2004 / Strugar 2009):
//      - Ring 0 (`±12 m`, `16.6 cm` verts) + Ring 1 (`±36 m`, `50 cm` verts, hollow cutout) + Ring 2 (`192×96 m`, `75 cm` verts)
//      - ALL THREE RINGS sample `persistTex` in `positionNode` -> 3D ruts & extruded ridges NEVER collapse at 6.2 m!
//   4. Authentic 4-Surface PBR and packed wheel wear:
//      - Munsell `10YR 5/3` Light Warm Brown Dry Loam -> `10YR 2/2` Rich Dark Espresso Wet Mud (Lekner & Dorf / Lagarde porosity)
//      - Interactive Torn California Fairgrounds Grass · Warm Buff-Tan Granular Sand · Cracked Weathered Rally Tarmac
//      - Morten Mikkelsen (JCGT 2022) stochastic anti-tiling + Height-Lerp splatting + PersistTex 4-step sun self-shadowing
//      - Beer-Lambert turbid amber-brown muddy puddles + shadowed Schlick Fresnel (`F0=0.02`) + 4-tap Lagarde rain ripples!

import { meadowNode } from './engine/meadow.mjs';
import { bakeTrackWear, tyreCutAt, WEAR_WIDTH_M } from './engine/track-wear.mjs';
import {
  CENTER_POND_RX,
  CENTER_POND_RY,
  CENTER_POND_X,
  CENTER_POND_Y,
  OVAL_BARRIER_OFFSET,
  OVAL_HALF_STRAIGHT,
  OVAL_HALF_WIDTH,
  OVAL_TURN_R,
  apronElevationBlender,
  centerPondNormR,
  ovalSignedOffset,
  sandWashMask,
  soilJumpMask,
  speedwayPrewearM,
  tarmacPadMask,
} from './terrain-height.mjs';
import { rearContact } from './vehicles/rival-contact.mjs';
import { createTslCommon } from './engine/tsl-common.mjs';

export const ARENA_X_MIN = -96.0;
export const ARENA_X_MAX = 96.0;
export const ARENA_Y_MIN = -48.0; // Blender Y -> Three Z = -Y ∈ [-48, 48]
export const ARENA_Y_MAX = 48.0;
export const ARENA_W_M = ARENA_X_MAX - ARENA_X_MIN; // 192 m
export const ARENA_H_M = ARENA_Y_MAX - ARENA_Y_MIN; // 96 m
export const ARENA_SIZE_M = ARENA_W_M;

export const GRID_X = 512;
export const GRID_Y = 256;
export const GRID_N = GRID_X;
export const CELL_M = ARENA_W_M / GRID_X; // 0.375 m

// Permanent Full-Arena Impression Field (2048 × 1024 over 192 × 96 m = 9.375 cm/texel!)
export const PERSIST_W = 2048;
export const PERSIST_H = 1024;
export const PERSIST_CELL_M = ARENA_W_M / PERSIST_W; // 0.09375 m (9.375 cm)
export const NEAR_GRID_N = PERSIST_W;
export const NEAR_SIZE_M = ARENA_W_M;
export const NEAR_CELL_M = PERSIST_CELL_M;

// 3-Ring Nested CDLOD Clipmap geometry sizes (no WebGPU hardware tessellation needed!)
export const NEAR_PATCH_SIZE_M = 24.0; // Ring 0: ±12 m around car
export const NEAR_PATCH_SEGS = 144;    // 16.6 cm crisp 3D ruts & extruded ridges
const MID_PATCH_SIZE_M = 72.0;         // Ring 1: ±36 m around car (hollow cutout inside ±10.0 m)
const MID_PATCH_SEGS = 144;            // 50 cm geomorphed permanent ruts

const MAX_STAMP_WHEELS = 16; // 4 player wheels + 2 axle-pair stamps × 6 rival cars

function smoothstepJS(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

// Analytical mirror of `sim/src/soft_terrain.rs::base_height_m` (Blender XY metres)
export function evalBaseHeightBlender(x, y) {
  return apronElevationBlender(x, y) + speedwayPrewearM(x, y);
}

const THETA1_DEG = [30.5, 50.0, 38.0, 35.0, 42.5];
const THETA2_DEG = [34.5, 55.5, 42.5, 39.0, 47.0];

// Exact 1:1 analytical mirror of `sim/src/soft_terrain.rs::terrain_props_at` (4-Surface World)
export function evalTerrainMixBlender(x, y) {
  const off = ovalSignedOffset(x, y);
  if (x < ARENA_X_MIN || x > ARENA_X_MAX || y < ARENA_Y_MIN || y > ARENA_Y_MAX || off > OVAL_BARRIER_OFFSET) {
    return {
      softness: 0.0,
      weights: [0, 0, 1, 0, 0],
      tanTheta1: Math.tan((38 * Math.PI) / 180),
      tanTheta2: Math.tan((42.5 * Math.PI) / 180),
      inCushion: 0,
      inInfield: 0,
      onOval: 0,
      grassMask: 0,
      jumpMask: 0,
      tarmacMask: 0,
      sandMask: 0,
    };
  }
  const tarmacM = tarmacPadMask(x, y);
  const sandWash = sandWashMask(x, y);
  if (tarmacM > 0.55) {
    return {
      softness: 0.0,
      weights: [0, 0, 0, 0, 0],
      tanTheta1: Math.tan((83 * Math.PI) / 180),
      tanTheta2: Math.tan((85 * Math.PI) / 180),
      inCushion: 0,
      inInfield: 1,
      onOval: 0,
      grassMask: 0,
      jumpMask: 0,
      tarmacMask: tarmacM,
      sandMask: 0,
    };
  }
  const wallFade = 1.0 - smoothstepJS(OVAL_BARRIER_OFFSET - 0.65, OVAL_BARRIER_OFFSET, off);
  const tarmacFade = 1.0 - smoothstepJS(0.15, 0.55, tarmacM);
  const jumpM = soilJumpMask(x, y);
  const inCushion = smoothstepJS(6.6, 8.8, off);
  const inSand = Math.max(inCushion, sandWash * (1.0 - tarmacM));
  const inInfield = (1.0 - smoothstepJS(-10.5, -7.2, off)) * (1.0 - jumpM * 0.92);
  const onOval = (1.0 - inCushion) * (1.0 - inInfield);

  const mdx = (x + 32.0) / 9.0;
  const mdy = y / 6.5;
  const mudHollow = Math.exp(-(mdx * mdx + mdy * mdy)) * inInfield;
  // Exact 1:1 parity with Rust `soft_terrain.rs:305-311` (lobed spring pond mud bed + shoreline collar!)
  const cpr = centerPondNormR(x, y);
  const pondMud = cpr < 1.28 ? Math.max(0, Math.min(1, (1.28 - cpr) / 0.34)) : 0.0;
  const wetMudZone = Math.max(mudHollow, pondMud * 0.92);
  // Softness matches Rust `soft_terrain.rs:289` 1:1 (dry baseline `0.34` on oval, `0.64..1.0` infield, `1.0` sand!)
  const softness = Math.max(
    0,
    Math.min(1, wallFade * tarmacFade * (inSand * 1.0 + onOval * (1.0 - inSand) * 0.34 + inInfield * (1.0 - sandWash) * (0.64 + 0.36 * wetMudZone))),
  );
  const nVar = 0.5 + 0.5 * Math.sin(x * 0.055 + 0.7) * Math.cos(y * 0.072 - 0.4);

  const wSand = inSand * 0.85 + onOval * (1.0 - inSand) * (0.36 + 0.10 * nVar) + inInfield * (1.0 - wetMudZone) * (1.0 - sandWash) * 0.14;
  const wMud = wetMudZone * 0.88 + onOval * (1.0 - inSand) * (0.04 + 0.04 * (1.0 - nVar)) + inInfield * (1.0 - wetMudZone) * 0.10;
  const wSoil = onOval * (1.0 - inSand) * (0.54 - 0.06 * nVar) + inInfield * (1.0 - wetMudZone) * (1.0 - sandWash) * 0.72 + inSand * 0.08;
  const wGravel = inCushion * 0.07 + onOval * 0.06 + inInfield * 0.04;
  const sum = Math.max(1e-9, wSand + wMud + wSoil + wGravel);
  const w = [wSand / sum, wMud / sum, wSoil / sum, wGravel / sum, 0.0];

  let th1 = 0, th2 = 0;
  for (let i = 0; i < 5; i++) {
    th1 += w[i] * THETA1_DEG[i];
    th2 += w[i] * THETA2_DEG[i];
  }
  const grassMask = Math.max(0, Math.min(1, inInfield * (1.0 - wetMudZone * 0.88) * (1.0 - sandWash * 0.92) * (1.0 - tarmacM)));
  return {
    softness,
    weights: w, // [sand, mud, soil, gravel, snow]
    tanTheta1: Math.tan((th1 * Math.PI) / 180),
    tanTheta2: Math.tan((th2 * Math.PI) / 180),
    inCushion,
    inInfield,
    onOval,
    grassMask,
    jumpMask: jumpM,
    tarmacMask: tarmacM,
    sandMask: inSand,
  };
}

export function buildStaticArenaArrays() {
  const count = GRID_X * GRID_Y;
  const staticGeom = new Float32Array(count * 4); // [baseH, tanTheta1, tanTheta2, softness]
  const staticMix = new Float32Array(count * 4);  // [sandMask, wMud, grassMask, tarmacMask]

  for (let iy = 0; iy < GRID_Y; iy++) {
    const by = ARENA_Y_MIN + (iy + 0.5) * CELL_M;
    for (let ix = 0; ix < GRID_X; ix++) {
      const bx = ARENA_X_MIN + (ix + 0.5) * CELL_M;
      const baseH = evalBaseHeightBlender(bx, by);
      const m = evalTerrainMixBlender(bx, by);
      const k = (iy * GRID_X + ix) * 4;
      staticGeom[k] = baseH;
      staticGeom[k + 1] = m.tanTheta1;
      staticGeom[k + 2] = m.tanTheta2;
      staticGeom[k + 3] = m.softness;

      staticMix[k] = m.sandMask;
      staticMix[k + 1] = m.weights[1];
      staticMix[k + 2] = m.grassMask;
      staticMix[k + 3] = m.tarmacMask;
    }
  }
  const wear = bakeTrackWear(4 * OVAL_HALF_STRAIGHT + Math.PI * 2 * OVAL_TURN_R);
  return { staticGeom, staticMix, wear };
}

function loadTiledPbrTex(T, relPath, { srgb = false, assetCache = null } = {}) {
  if (assetCache?.loadTexture) {
    return assetCache.loadTexture(T, relPath, {
      srgb,
      wrapS: T.RepeatWrapping,
      wrapT: T.RepeatWrapping,
      anisotropy: 4,
    });
  }
  const tex = new T.TextureLoader().load(relPath);
  tex.wrapS = T.RepeatWrapping;
  tex.wrapT = T.RepeatWrapping;
  tex.anisotropy = 4;
  if (srgb) tex.colorSpace = T.SRGBColorSpace;
  return tex;
}

export function createSoftTerrainGpu(T, TSL, renderer, scene, { assetCache = null, cloudUniforms = null, terrain = null } = {}) {
  const {
    Fn, Loop, If, instanceIndex, instancedArray, uniform, uniformArray, texture, storageTexture, textureStore,
    packHalf2x16, unpackHalf2x16, dFdx, dFdy, ivec2,
    int, uint, float, vec2, vec3, vec4, max, min, abs, sign, sqrt, exp, clamp, mix, smoothstep,
    sin, cos, atan, fract, floor, dot, normalize, select, pow, positionLocal, positionWorld, cameraPosition, length,
  } = TSL;
  const tslCommon = createTslCommon(TSL);
  const { fbm2, noise2: hNoise2, perturbWorldNormalRNM } = tslCommon;
  const cloudDirect = tslCommon.evalCloudShadowDirect
    ?? ((wxz, cu) => tslCommon.evalCloudShadow(wxz, cu.uCloudOffset, cu.uLightDir ?? cu.uSunDir, cu.uCloudCover, cu.uDaylight));

  const uPuddleReflectorGain = uniform(0.92);
  // Zero-MRT Analytical Puddle Reflection Uniforms (only blended via physical Schlick Fresnel F0=0.02!)
  const uReflZenith = uniform(new T.Color(0.14, 0.24, 0.44));
  const uReflHorizon = uniform(new T.Color(0.86, 0.56, 0.30));
  const uReflSunCol = uniform(new T.Color(1.0, 0.78, 0.46));
  const uReflDusk = uniform(0.0);
  const uHeroCenter = uniform(new T.Vector3(0, 0.72, 31.0));
  const uHeroFwd = uniform(new T.Vector3(1, 0, 0));
  const uHeroRight = uniform(new T.Vector3(0, 0, 1));
  const uHeroCol = uniform(new T.Color(0x6e1018));
  const uLampL = uniform(new T.Vector4(2.0, 0.72, 30.35, 0.0));
  const uLampR = uniform(new T.Vector4(2.0, 0.72, 31.65, 0.0));
  const uTailR = uniform(new T.Vector4(-2.0, 0.76, 31.0, 0.0));
  const uTailL = uniform(new T.Vector4(-2.0, 0.76, 31.0, 0.0));
  // All eight pools are fixed to the venue. They must not pop as the
  // two nearest high-frequency specular reflectors change at mid-straight.
  const poolSites = Array.from({ length: 8 }, () => new T.Vector4());
  const uPools = TSL.uniformArray(poolSites, 'vec4');
  let poolLayout;
  const floorL=uniform(new T.Vector4(0,0,0,0)), floorR=uniform(new T.Vector4(0,0,0,0));
  const uFlood0 = uniform(new T.Vector4(-40.0, 18.2, 47.0, 0.0));
  const uFlood1 = uniform(new T.Vector4(40.0, 18.2, 47.0, 0.0));
  const uRival0Pos = uniform(new T.Vector4(0, -100, 0, 0));
  const uRival0Col = uniform(new T.Color(0x285478));
  const uRival1Pos = uniform(new T.Vector4(0, -100, 0, 0));
  const uRival1Col = uniform(new T.Color(0xb8641c));

  const count = GRID_X * GRID_Y;
  const persistCount = PERSIST_W * PERSIST_H;
  const { staticGeom, staticMix, wear } = terrain ?? buildStaticArenaArrays();

  // Macro ping-pong dynamic state buffers: vec4(liveDeltaH, flowState, compaction, trackMask)
  const bufA = instancedArray(count, 'vec4');
  const bufB = instancedArray(count, 'vec4');
  const bufStaticGeom = instancedArray(staticGeom, 'vec4');
  const bufStaticMix = instancedArray(staticMix, 'vec4');
  // Per-cell Dynamic Hydrology & Mei (2007) Shallow-Water Rut Field (512 × 256, ping-pong A/B — ZERO GPU data race!):
  // vec4(moisture [0..1], hardness [0..1], rutWaterDepth [0..0.16 m], naturalDrainBias [0..1])
  const bufHydroA = instancedArray(count, 'vec4');
  const bufHydroB = instancedArray(count, 'vec4');

  // Permanent Full-Arena Impression Canvas (2048 × 1024 @ 9.375 cm/texel = 16 MB read_write + 16 MB RGBA16F StorageTexture)
  const persistBufA = instancedArray(persistCount, 'uint'); // packHalf2x16(vec2(dh, chev/turfTear/mudCarry))
  const persistBufB = instancedArray(persistCount, 'uint'); // packHalf2x16(vec2(dirX, dirY))
  const canStorageTex = typeof T.StorageTexture === 'function'
    && typeof storageTexture === 'function'
    && typeof textureStore === 'function';

  let persistTex = null;
  let persistStorage = null;
  let macroHydroTex = null;
  let macroHydroStorage = null;
  if (canStorageTex) {
    persistTex = new T.StorageTexture(PERSIST_W, PERSIST_H);
    persistTex.name = 'PLACERVILLE_PERSIST_IMPRESSIONS_TEX';
    persistTex.type = T.HalfFloatType;
    persistTex.format = T.RGBAFormat;
    persistTex.minFilter = T.LinearFilter;
    persistTex.magFilter = T.LinearFilter;
    persistTex.wrapS = T.ClampToEdgeWrapping;
    persistTex.wrapT = T.ClampToEdgeWrapping;
    persistTex.generateMipmaps = false;
    persistTex.flipY = false;
    persistStorage = storageTexture(persistTex);

    // T1A + T6A: Hardware L1-cached macro + hydrology texture (replaces 32 manual StorageBuffer reads/px with 3 taps!)
    macroHydroTex = new T.StorageTexture(GRID_X, GRID_Y);
    macroHydroTex.name = 'PLACERVILLE_MACRO_HYDRO_TEX';
    macroHydroTex.type = T.HalfFloatType;
    macroHydroTex.format = T.RGBAFormat;
    macroHydroTex.minFilter = T.LinearFilter;
    macroHydroTex.magFilter = T.LinearFilter;
    macroHydroTex.wrapS = T.ClampToEdgeWrapping;
    macroHydroTex.wrapT = T.ClampToEdgeWrapping;
    macroHydroTex.generateMipmaps = false;
    macroHydroTex.flipY = false;
    macroHydroStorage = storageTexture(macroHydroTex);
  }

  // Live weather & soil drying / moisture uniforms (default realistic mixed dry-sunlit outer -> damp inner groove!)
  const uSoilMoistureInit = uniform(0.28);
  const uEvapRate = uniform(0.0028);
  const uRainInflow = uniform(0.0);
  const uHydroDt = uniform(0.016);
  const uSoilHumidityTarget = uniform(0.24);

  // 3-Ring Nested CDLOD car-following snapped patch centers (Three.js XZ)
  const uNearPatchX = uniform(-14.0);
  const uNearPatchZ = uniform(31.0);
  const uMidPatchX = uniform(-14.0);
  const uMidPatchZ = uniform(31.0);

  const wheelPoseArr = Array.from({ length: MAX_STAMP_WHEELS }, () => new T.Vector4(0, 0, 1, 0));
  const wheelPrevArr = Array.from({ length: MAX_STAMP_WHEELS }, () => new T.Vector4(0, 0, 0, 0)); // [prevX, prevY, hasPrev, latSlip]
  const wheelDynArr = Array.from({ length: MAX_STAMP_WHEELS }, () => new T.Vector4(0, 0, 0, 0));  // [sinkM, bermVol, slipNorm, active]
  const wheelMetaArr = Array.from({ length: MAX_STAMP_WHEELS }, () => new T.Vector4(0, 0, 0, 0)); // [mudPack, turfTear, surfCode, rubberSkid]
  const uWheelPose = uniformArray(wheelPoseArr, 'vec4');
  const uWheelPrev = uniformArray(wheelPrevArr, 'vec4');
  const uWheelDyn = uniformArray(wheelDynArr, 'vec4');
  const uWheelMeta = uniformArray(wheelMetaArr, 'vec4');
  const uStampCount = uniform(0, 'int');

  const bowPosArr = Array.from({ length: 4 }, () => new T.Vector4(0, 0, 0, 0));
  const bowDirArr = Array.from({ length: 4 }, () => new T.Vector4(1, 0, 0, 0));
  const uBowPos = uniformArray(bowPosArr, 'vec4');
  const uBowDir = uniformArray(bowDirArr, 'vec4');
  const uHullGougeA = uniform(new T.Vector4(0, 0, 1, 0));
  const uHullGougeB = uniform(new T.Vector4(0.75, 0.60, 0.0, 0.0));

  // Deduplicated Active Tile-List Compaction (`tileSkip`!)
  const PERSIST_TILE_SIZE = 16;
  const PERSIST_TILES_X = PERSIST_W / PERSIST_TILE_SIZE; // 128
  const PERSIST_TILES_Y = PERSIST_H / PERSIST_TILE_SIZE; // 64
  const MAX_PERSIST_TILES = 192;
  const PERSIST_TILE_DISPATCH = MAX_PERSIST_TILES * PERSIST_TILE_SIZE * PERSIST_TILE_SIZE;
  const persistTileArr = Array.from({ length: MAX_PERSIST_TILES }, () => new T.Vector4(0, 0, 0, 0));
  const uPersistTiles = uniformArray(persistTileArr, 'vec4');
  const uPersistTileCount = uniform(0, 'int');
  const persistTileSeen = new Uint8Array(PERSIST_TILES_X * PERSIST_TILES_Y);
  const persistTileUsed = new Int32Array(MAX_PERSIST_TILES);

  const MACRO_TILE_SIZE = 8;
  const MACRO_TILES_X = GRID_X / MACRO_TILE_SIZE; // 64
  const MACRO_TILES_Y = GRID_Y / MACRO_TILE_SIZE; // 32
  const MAX_MACRO_TILES = 128;
  const MACRO_TILE_DISPATCH = MAX_MACRO_TILES * MACRO_TILE_SIZE * MACRO_TILE_SIZE;
  const macroTileArr = Array.from({ length: MAX_MACRO_TILES }, () => new T.Vector4(0, 0, 0, 0));
  const uMacroTiles = uniformArray(macroTileArr, 'vec4');
  const uMacroTileCount = uniform(0, 'int');
  const macroTileSeen = new Uint8Array(MACRO_TILES_X * MACRO_TILES_Y);
  const macroTileUsed = new Int32Array(MAX_MACRO_TILES);

  // Shared analytical TSL masks (exact 1:1 mirror of Rust `water_terrain.rs` — ZERO StorageBuffer reads in fragment!)
  const evalTarmacMaskTSL = Fn(([bx, by]) => {
    const rbox = (cx, cy, hx, hy, r) => {
      const qx = abs(bx.sub(cx)).sub(float(hx - r));
      const qy = abs(by.sub(cy)).sub(float(hy - r));
      return length(vec2(max(float(0.0), qx), max(float(0.0), qy))).add(min(float(0.0), max(qx, qy))).sub(float(r));
    };
    const dMain = rbox(-4.0, -15.1, 15.5, 7.3, 2.4);
    const dEast = rbox(15.5, -19.2, 7.5, 3.4, 1.8);
    const d = min(dMain, dEast);
    const edgeWobble = sin(bx.mul(0.42).add(by.mul(0.37))).mul(0.24).add(cos(bx.mul(0.91).sub(by.mul(0.76))).mul(0.14));
    return clamp(smoothstep(-0.65, 0.95, d.add(edgeWobble)).oneMinus(), 0.0, 1.0);
  });

  const evalSandWashMaskTSL = Fn(([bx, by]) => {
    const dx = bx.add(14.0).div(11.5);
    const dy = by.sub(11.5).div(6.2);
    const ang = atan(dy, dx);
    const lobe = float(1.0).add(sin(ang.mul(2.0).sub(0.5)).mul(0.12)).add(cos(ang.mul(3.0).add(1.1)).mul(0.06));
    const r = length(vec2(dx, dy)).div(lobe);
    return clamp(smoothstep(0.68, 1.12, r).oneMinus(), 0.0, 1.0);
  });

  const evalJumpMaskTSL = Fn(([bx, by]) => {
    const cxC = clamp(bx, float(-OVAL_HALF_STRAIGHT), float(OVAL_HALF_STRAIGHT));
    const off = length(vec2(bx.sub(cxC), by)).sub(float(OVAL_TURN_R));
    const ovalW = smoothstep(-10.8, -8.2, off).mul(smoothstep(9.2, 11.2, off).oneMinus());
    const backY = smoothstep(14.0, 21.0, by);
    const rise = smoothstep(-20.0, -2.0, bx);
    const fall = smoothstep(4.0, 19.0, bx).oneMinus();
    const h = float(2.35).mul(rise).mul(fall).mul(ovalW).mul(backY);
    return clamp(h.div(0.35), 0.0, 1.0);
  });

  // Helper to mirror macro state + hydrology into L1-cached RGBA16F StorageTexture
  const storeMacroHydro = (ix, iy, dh, moist, hard, waterD) => {
    if (macroHydroStorage) {
      textureStore(macroHydroStorage, ivec2(ix, iy), vec4(dh, moist, hard, waterD));
    }
  };

  // 1. Clear compute shader: seeds realistic dry-outer / damp-groove moisture & hardened initial patina
  const computeClear = Fn(() => {
    const idx = instanceIndex;
    const ix = int(idx.mod(uint(GRID_X)));
    const iy = int(idx.div(uint(GRID_X)));
    const sg = bufStaticGeom.element(idx);
    const sm = bufStaticMix.element(idx);
    const soft = sg.w;
    const wGrass = sm.z;
    const wTarmac = sm.w;
    const initSt = vec4(0.0, 0.0, 0.0, 0.0).toVar();
    const initHydro = vec4(0.16, 0.65, 0.0, 0.15).toVar();

    If(soft.greaterThan(0.04).or(wTarmac.greaterThan(0.1)), () => {
      const wx = float(ARENA_X_MIN).add(float(ix).add(0.5).mul(CELL_M));
      const wy = float(ARENA_Y_MIN).add(float(iy).add(0.5).mul(CELL_M));
      const cxC = clamp(wx, float(-OVAL_HALF_STRAIGHT), float(OVAL_HALF_STRAIGHT));
      const off = length(vec2(wx.sub(cxC), wy)).sub(float(OVAL_TURN_R));
      const wJump = evalJumpMaskTSL(wx, wy);
      const onDirt = float(1.0).sub(wGrass).mul(float(1.0).sub(wJump.mul(0.85))).mul(float(1.0).sub(wTarmac));

      const w1 = sin(wx.mul(0.085).add(wy.mul(0.062))).mul(0.90)
        .add(cos(wx.mul(0.19).sub(wy.mul(0.14))).mul(0.48))
        .add(sin(wx.mul(0.37).add(wy.mul(0.29))).mul(0.22));
      const wOff = off.add(w1);

      const laneA = smoothstep(0.0, 0.95, abs(wOff.add(5.0))).oneMinus();
      const laneB = smoothstep(0.0, 1.05, abs(wOff.add(1.6))).oneMinus();
      const laneC = smoothstep(0.0, 1.00, abs(wOff.sub(1.9))).oneMinus();
      const laneD = smoothstep(0.0, 0.95, abs(wOff.sub(5.0))).oneMinus();
      const twinA = sin(wOff.mul(2.4).add(w1.mul(2.8)));
      const twinB = cos(wOff.mul(5.1).sub(w1.mul(3.4)));
      const preRutWave = twinA.mul(0.55).add(twinB.mul(0.45));
      const preDh = preRutWave.mul(0.015).mul(onDirt);
      const preTrack = clamp(max(max(laneA, laneB), max(laneC, laneD)).mul(0.58).mul(onDirt), 0.0, 1.0);
      initSt.assign(vec4(preDh, 0.0, preTrack.mul(0.68), preTrack));

      // Natural spatial drainage: outer high banks & sand dry fastest; inner flat racing groove & west mud hollow hold moisture!
      const flatDrain = smoothstep(3.2, 7.6, off).oneMinus().mul(smoothstep(-8.8, -6.4, off));
      const hollowWave = sin(wx.mul(0.092).add(0.8)).mul(cos(wy.mul(0.115).sub(0.5))).mul(0.5).add(0.5);
      const hollowMicro = sin(wx.mul(0.24).sub(wy.mul(0.21))).mul(0.5).add(0.5);
      const drainBasin = clamp(
        flatDrain.mul(float(0.30).add(hollowWave.mul(0.46)).add(hollowMicro.mul(0.24)))
          .add(sm.y.mul(0.76)),
        0.0,
        1.0,
      );
      const initMoist = clamp(uSoilMoistureInit.mul(float(0.22).add(drainBasin.mul(1.55))), 0.04, 0.92);
      const initHard = clamp(float(1.0).sub(initMoist.mul(0.85)).mul(0.68).add(preTrack.mul(0.20)), 0.14, 0.94);
      const initWater = float(0);
      initHydro.assign(vec4(initMoist, initHard, initWater, drainBasin));
    });

    bufA.element(idx).assign(initSt);
    bufB.element(idx).assign(initSt);
    bufHydroA.element(idx).assign(initHydro);
    bufHydroB.element(idx).assign(initHydro);
    storeMacroHydro(ix, iy, initSt.x, initHydro.x, initHydro.y, initHydro.z);
  })().compute(count);

  // 1b. Persistent full-arena 2048×1024 impression clear (runs ONLY on boot / explicit track reset!)
  const computePersistClear = Fn(() => {
    const idx = instanceIndex;
    persistBufA.element(idx).assign(uint(0));
    persistBufB.element(idx).assign(uint(0));
    if (persistStorage) {
      const tx = int(idx.mod(uint(PERSIST_W)));
      const ty = int(idx.div(uint(PERSIST_W)));
      textureStore(persistStorage, ivec2(tx, ty), vec4(0.0, 0.0, 0.0, 0.0));
    }
  })().compute(persistCount);

  // Rust owns hydraulic head and phase changes. Only pore moisture
  // and surface hardening still need to run in this GPU pass.
  function buildHydroPass(srcHydro, dstHydro, writeTex) {
    return Fn(() => {
      const idx = instanceIndex;
      const ix = int(idx.mod(uint(GRID_X)));
      const iy = int(idx.div(uint(GRID_X)));
      const sg = bufStaticGeom.element(idx);
      const sm = bufStaticMix.element(idx);
      const st = bufA.element(idx);
      const hy = srcHydro.element(idx);
      const moist = hy.x.toVar();
      const hard = hy.y.toVar();
      const waterD = hy.z.toVar();
      const bias = hy.w;

      If(sg.w.greaterThan(0.02).or(sm.w.greaterThan(0.1)), () => {
        const rutCut = max(float(0.0), st.x.negate());
        const rainAdd = uRainInflow.mul(float(0.62).add(bias.mul(0.50)).add(rutCut.mul(7.0))).mul(uHydroDt);
        const evapFactor = float(1.48).sub(bias.mul(0.62)).sub(clamp(rutCut.mul(5.0), 0.0, 0.48));
        const eqTarget = clamp(uSoilHumidityTarget.mul(float(0.22).add(bias.mul(1.42))), 0.03, 0.96);
        const dryDelta = max(float(0.0), moist.sub(eqTarget)).mul(uEvapRate).mul(evapFactor).mul(uHydroDt);
        const humidDrift = eqTarget.sub(moist).mul(min(float(0.32), uHydroDt.mul(0.16)));
        moist.assign(clamp(moist.add(rainAdd).sub(dryDelta).add(select(uRainInflow.greaterThan(0.001), float(0.0), humidDrift.mul(0.14))), 0.02, 0.98));

        const targetHard = mix(
          clamp(float(0.62).add(st.z.mul(0.26)).add(rutCut.mul(3.5)), 0.58, 0.96),
          float(0.12),
          smoothstep(0.18, 0.68, moist),
        );
        const hardenSpeed = select(targetHard.greaterThan(hard), uEvapRate.mul(3.2).add(0.018), uRainInflow.mul(4.5).add(0.08));
        hard.assign(clamp(mix(hard, targetHard, clamp(hardenSpeed.mul(uHydroDt), 0.0, 0.28)), 0.10, 0.96));
      });

      dstHydro.element(idx).assign(vec4(moist, hard, waterD, bias));
      if (writeTex) {
        storeMacroHydro(ix, iy, st.x, moist, hard, waterD);
      }
    })().compute(count);
  }
  const computeHydroAtoB = buildHydroPass(bufHydroA, bufHydroB, false);
  const computeHydroBtoA = buildHydroPass(bufHydroB, bufHydroA, true);

  // Instant moisture preset resetter preserving 100% of carved ruts & berms!
  const uSoilPresetTarget = uniform(0.28);
  const computeHydroPreset = Fn(() => {
    const idx = instanceIndex;
    const ix = int(idx.mod(uint(GRID_X)));
    const iy = int(idx.div(uint(GRID_X)));
    const sg = bufStaticGeom.element(idx);
    const sm = bufStaticMix.element(idx);
    const st = bufA.element(idx);
    const hy = bufHydroA.element(idx);
    const bias = hy.w;
    const rutCut = max(float(0.0), st.x.negate());
    const newMoist = clamp(uSoilPresetTarget.mul(float(0.22).add(bias.mul(1.48)).add(rutCut.mul(2.8))), 0.03, 0.96).toVar();
    const newHard = mix(clamp(float(0.72).add(st.z.mul(0.22)), 0.68, 0.95), float(0.14), smoothstep(0.18, 0.68, newMoist));
    const newWater = float(0);
    If(sg.w.greaterThan(0.02).or(sm.w.greaterThan(0.1)), () => {
      const outHy = vec4(newMoist, newHard, newWater, bias);
      bufHydroA.element(idx).assign(outHy);
      bufHydroB.element(idx).assign(outHy);
    });
    storeMacroHydro(ix, iy, st.x, newMoist, newHard, newWater);
  })().compute(count);

  // 2. Macro swept-capsule tyre footprint stamp via Deduplicated 8×8 Tile-List (`tileSkip`)
  const computeStamp = Fn(() => {
    const localIdx = int(instanceIndex);
    const cellsPerTile = int(MACRO_TILE_SIZE * MACRO_TILE_SIZE);
    const tileSlot = localIdx.div(cellsPerTile);
    If(
      tileSlot.lessThan(uMacroTileCount)
        .and(uStampCount.greaterThan(int(0)).or(uHullGougeB.w.greaterThan(0.5))),
      () => {
        const inTile = localIdx.mod(cellsPerTile);
        const lx = inTile.mod(int(MACRO_TILE_SIZE));
        const ly = inTile.div(int(MACRO_TILE_SIZE));
        const tileInfo = uMacroTiles.element(tileSlot);
        const ix = int(tileInfo.x).mul(int(MACRO_TILE_SIZE)).add(lx);
        const iy = int(tileInfo.y).mul(int(MACRO_TILE_SIZE)).add(ly);
        const idx = uint(iy.mul(int(GRID_X)).add(ix));
        const st = bufA.element(idx).toVar();
        const sg = bufStaticGeom.element(idx);
        const soft = sg.w;

        If(soft.greaterThan(0.02), () => {
          const wx = float(ARENA_X_MIN).add(float(ix).add(0.5).mul(CELL_M));
          const wy = float(ARENA_Y_MIN).add(float(iy).add(0.5).mul(CELL_M));

          const dh = st.x.toVar();
          const flow = st.y.toVar();
          const comp = st.z.toVar();
          const track = st.w.toVar();
          const hy = bufHydroA.element(idx).toVar();
          const moist = hy.x.toVar();
          const hard = hy.y.toVar();
          const waterD = hy.z.toVar();
          const deformEase = mix(float(1.0), float(0.42), smoothstep(0.38, 0.94, hard));

          Loop({ start: int(0), end: uStampCount, type: 'int' }, ({ i }) => {
            const dyn = uWheelDyn.element(i);
            const meta = uWheelMeta.element(i);
            // Skip tarmac rigid stamps (`surfCode < 0.5`) from macro soil displacement!
            If(dyn.w.greaterThan(0.5).and(meta.z.greaterThan(0.5)), () => {
              const wp = uWheelPose.element(i);
              const pr = uWheelPrev.element(i);
              const curP = vec2(wp.x, wp.y);
              const prevP = select(pr.z.greaterThan(0.5), vec2(pr.x, pr.y), curP);
              const seg = curP.sub(prevP);
              const segLenSq = dot(seg, seg);
              const tSeg = select(
                segLenSq.greaterThan(1e-5),
                clamp(dot(vec2(wx, wy).sub(prevP), seg).div(segLenSq), 0.0, 1.0),
                float(1.0),
              );
              const closeP = mix(prevP, curP, tSeg);
              const rx = wx.sub(closeP.x);
              const ry = wy.sub(closeP.y);
              const along = rx.mul(wp.z).add(ry.mul(wp.w));
              const acrossSigned = rx.mul(wp.w).sub(ry.mul(wp.z));
              const across = abs(acrossSigned);

              If(across.lessThan(0.38).and(abs(along).lessThan(0.46)), () => {
                const wLat = float(1.0).sub(smoothstep(0.08, 0.38, across));
                const wLon = float(1.0).sub(smoothstep(0.16, 0.46, abs(along)));
                const w = wLat.mul(wLon);
                const slipBoost = float(1.0).add(clamp(dyn.z, 0.0, 1.0).mul(0.68));
                const effSoft = clamp(soft.mul(1.45).mul(deformEase), 0.18, 1.0);
                // T1A: Wired directly to real Rust Bekker-Wong sinkage `dyn.x` (up to -16 cm macro trench!)
                const targetDepth = dyn.x.mul(0.68).mul(effSoft).mul(slipBoost).mul(float(0.48).add(w.mul(0.52)));
                const targetH = targetDepth.negate();
                If(dh.greaterThan(targetH), () => {
                  const stepCut = dh.sub(targetH).mul(clamp(w.mul(0.62), 0.14, 0.62));
                  dh.assign(max(-0.16, dh.sub(stepCut)));
                  flow.assign(1.0);
                  // Freshly sliced wheel cut exposes damp dark-brown subsurface clay beneath dry tan crust!
                  const cutStrength = smoothstep(0.002, 0.022, stepCut);
                  const subMoist = mix(float(0.46), float(0.76), hy.w);
                  moist.assign(max(moist, mix(moist, subMoist, cutStrength.mul(0.78))));
                  hard.assign(max(float(0.14), hard.sub(cutStrength.mul(0.35))));
                });
                comp.assign(min(1.0, comp.add(w.mul(0.32).mul(slipBoost))));
                const tearGain = float(0.48).add(clamp(dyn.z, 0.0, 1.0).mul(0.75));
                track.assign(max(track, smoothstep(0.04, 0.38, w).mul(tearGain).min(1.0)));
              });

              // Asymmetric flanking lateral Pouliquen drift berm extrusion (`lat_slip` NOW LIVE via 64-float ABI!)
              If(across.greaterThanEqual(0.26).and(across.lessThan(0.86)).and(along.greaterThan(-0.44)).and(along.lessThan(0.48)), () => {
                const wbLat = float(1.0).sub(clamp(abs(across.sub(0.50)).div(0.34), 0.0, 1.0));
                const wbLon = float(1.0).sub(clamp(abs(along.sub(0.04)).div(0.46), 0.0, 1.0));
                const slipBerm = float(1.0).add(clamp(dyn.z, 0.0, 1.0).mul(0.78));
                const driftBias = clamp(float(1.0).add(sign(acrossSigned).mul(pr.w).mul(0.75)), 0.25, 1.75);
                const wb = wbLat.mul(wbLon).mul(clamp(soft.mul(1.35).mul(deformEase), 0.15, 1.0)).mul(slipBerm).mul(driftBias);
                const addBerm = dyn.y.mul(0.72).mul(wb);
                If(addBerm.greaterThan(1e-5), () => {
                  dh.assign(min(0.12, dh.add(addBerm)));
                  flow.assign(min(1.0, flow.add(0.65)));
                });
              });
            });
          });

          // Hull / belly / bumper crash mud gouge stamp (`hullPrints` NOW LIVE via 64-float ABI!)
          If(uHullGougeB.w.greaterThan(0.5), () => {
            const hRx = wx.sub(uHullGougeA.x);
            const hRy = wy.sub(uHullGougeA.y);
            const hAlong = abs(hRx.mul(uHullGougeA.z).add(hRy.mul(uHullGougeA.w)));
            const hAcross = abs(hRx.mul(uHullGougeA.w).sub(hRy.mul(uHullGougeA.z)));
            const hl = uHullGougeB.x;
            const hw = uHullGougeB.y;
            const hDepth = uHullGougeB.z;
            If(hAlong.lessThan(hl.add(0.25)).and(hAcross.lessThan(hw.add(0.20))), () => {
              const wLon = smoothstep(hl.mul(0.60), hl.add(0.25), hAlong).oneMinus();
              const wLat = smoothstep(hw.mul(0.60), hw.add(0.20), hAcross).oneMinus();
              const hwMask = wLon.mul(wLat);
              const goalH = hDepth.mul(0.75).mul(soft).mul(deformEase).mul(hwMask).negate();
              If(dh.greaterThan(goalH), () => {
                dh.assign(max(-0.16, mix(dh, goalH, hwMask.mul(0.72))));
                flow.assign(1.0);
                moist.assign(max(moist, mix(moist, float(0.68), hwMask.mul(0.60))));
                track.assign(max(track, hwMask.mul(0.95)));
              });
            });
            If(hAlong.lessThan(hl.add(0.35)).and(hAcross.greaterThanEqual(hw.mul(0.92))).and(hAcross.lessThan(hw.add(0.62))), () => {
              const heaveRim = smoothstep(hw.mul(0.92), hw.add(0.22), hAcross)
                .mul(smoothstep(hw.add(0.26), hw.add(0.62), hAcross).oneMinus())
                .mul(smoothstep(hl.mul(0.75), hl.add(0.35), hAlong).oneMinus());
              dh.assign(min(0.12, dh.add(hDepth.mul(0.45).mul(heaveRim).mul(soft))));
              flow.assign(min(1.0, flow.add(0.75)));
            });
          });

          bufA.element(idx).assign(vec4(dh, flow, comp, track));
          bufHydroA.element(idx).assign(vec4(moist, hard, waterD, hy.w));
          storeMacroHydro(ix, iy, dh, moist, hard, waterD);
        });
      },
    );
  })().compute(MACRO_TILE_DISPATCH);

  // 2b. T1A + T2A + T5A: Persistent Full-Arena 2048×1024 (9.375 cm) Multi-Surface Stamp!
  //   - Soil / Sand / Mud: true Rust Bekker-Wong sinkage (-22 cm) + extruded cloddy ridges (+16 cm) + wall V-chevrons!
  //   - Infield Grass:     player & rival wheel depression + permanent turfTear [0..1] + blade bend heading!
  //   - Cracked Tarmac:    ZERO vertical displacement (`dh=0`), stamps brown mud/sand carry-out + crisp rubber skids!
  const computePersistStamp = Fn(() => {
    const localIdx = int(instanceIndex);
    const cellsPerTile = int(PERSIST_TILE_SIZE * PERSIST_TILE_SIZE);
    const tileSlot = localIdx.div(cellsPerTile);
    If(
      tileSlot.lessThan(uPersistTileCount)
        .and(uStampCount.greaterThan(int(0)).or(uHullGougeB.w.greaterThan(0.5))),
      () => {
        const inTile = localIdx.mod(cellsPerTile);
        const lx = inTile.mod(int(PERSIST_TILE_SIZE));
        const ly = inTile.div(int(PERSIST_TILE_SIZE));
        const tileInfo = uPersistTiles.element(tileSlot);
        const tx = int(tileInfo.x).mul(int(PERSIST_TILE_SIZE)).add(lx);
        const ty = int(tileInfo.y).mul(int(PERSIST_TILE_SIZE)).add(ly);
        const idx = uint(ty.mul(int(PERSIST_W)).add(tx));
        const wx = float(ARENA_X_MIN).add(float(tx).add(0.5).mul(PERSIST_CELL_M));
        const wy = float(ARENA_Y_MIN).add(float(ty).add(0.5).mul(PERSIST_CELL_M));

        const cxC = clamp(wx, float(-OVAL_HALF_STRAIGHT), float(OVAL_HALF_STRAIGHT));
        const off = length(vec2(wx.sub(cxC), wy)).sub(float(OVAL_TURN_R));

        If(off.lessThan(float(OVAL_BARRIER_OFFSET - 0.15)), () => {
          const curA = unpackHalf2x16(persistBufA.element(idx));
          const curB = unpackHalf2x16(persistBufB.element(idx));
          const dh = curA.x.toVar();
          const chev = curA.y.toVar();
          const dirX = curB.x.toVar();
          const dirY = curB.y.toVar();
          const touched = float(0.0).toVar();

          const tarmacM = evalTarmacMaskTSL(wx, wy);
          const isTarmac = tarmacM.greaterThan(0.52);

          // Organic cloddy ridge modulation (gives chunky MudRunner extruded ridges instead of smooth hoses!)
          const clodRoll = float(0.88)
            .add(sin(wx.mul(6.4).add(wy.mul(5.1))).mul(0.16))
            .add(cos(wx.mul(10.8).sub(wy.mul(9.2))).mul(0.10));
          const clodMult = clamp(clodRoll, 0.68, 1.22);

          const mIx = int(clamp(wx.sub(ARENA_X_MIN).div(CELL_M), 0.0, float(GRID_X - 1)));
          const mIy = int(clamp(wy.sub(ARENA_Y_MIN).div(CELL_M), 0.0, float(GRID_Y - 1)));
          const mIdx = uint(mIy.mul(int(GRID_X)).add(mIx));
          const localHard = bufHydroA.element(mIdx).y;
          const localMoist = bufHydroA.element(mIdx).x;
          const localGrass = bufStaticMix.element(mIdx).z;
          // Wet mud carves deeply (`1.25x`), sun-baked dry loam resists excessive sinkage (`0.46x`) while keeping crisp cuts!
          const nearSoftMul = mix(float(1.18), float(0.46), smoothstep(0.32, 0.92, localHard))
            .mul(float(0.82).add(localMoist.mul(0.38)));

          Loop({ start: int(0), end: uStampCount, type: 'int' }, ({ i }) => {
            const dyn = uWheelDyn.element(i);
            If(dyn.w.greaterThan(0.5), () => {
              const wp = uWheelPose.element(i);
              const pr = uWheelPrev.element(i);
              const meta = uWheelMeta.element(i); // [mudPack, turfTear, surfCode, rubberSkid]
              const curP = vec2(wp.x, wp.y);
              const prevP = select(pr.z.greaterThan(0.5), vec2(pr.x, pr.y), curP);

              const minX = min(curP.x, prevP.x).sub(0.62);
              const maxX = max(curP.x, prevP.x).add(0.62);
              const minY = min(curP.y, prevP.y).sub(0.62);
              const maxY = max(curP.y, prevP.y).add(0.62);
              If(
                wx.greaterThan(minX).and(wx.lessThan(maxX))
                  .and(wy.greaterThan(minY)).and(wy.lessThan(maxY)),
                () => {
                  const seg = curP.sub(prevP);
                  const segLenSq = dot(seg, seg);
                  const tSeg = select(
                    segLenSq.greaterThan(1e-5),
                    clamp(dot(vec2(wx, wy).sub(prevP), seg).div(segLenSq), 0.0, 1.0),
                    float(1.0),
                  );
                  const closeP = mix(prevP, curP, tSeg);
                  const rx = wx.sub(closeP.x);
                  const ry = wy.sub(closeP.y);
                  const along = rx.mul(wp.z).add(ry.mul(wp.w));
                  const acrossSigned = rx.mul(wp.w).sub(ry.mul(wp.z));
                  const across = abs(acrossSigned);
                  const slipBoost = float(1.0).add(clamp(dyn.z, 0.0, 1.0).mul(0.95));

                  If(isTarmac, () => {
                    // T2A: Rigid Cracked Tarmac — ZERO vertical rutting; stamps brown mud carry-out & crisp rubber skids!
                    If(across.lessThan(0.155).and(abs(along).lessThan(0.28)), () => {
                      const wLat = smoothstep(0.085, 0.152, across).oneMinus();
                      const wLon = smoothstep(0.13, 0.28, abs(along)).oneMinus();
                      const w = wLat.mul(wLon);
                      const carryIn = meta.x.mul(w);
                      const skidIn = meta.w.mul(w);
                      If(carryIn.greaterThan(0.02).or(skidIn.greaterThan(0.02)), () => {
                        dh.assign(0.0);
                        chev.assign(max(chev, clamp(carryIn, 0.0, 1.0)));
                        const curSkid = clamp(length(vec2(dirX, dirY)).sub(0.45).div(1.15), 0.0, 1.0);
                        const nextSkid = max(curSkid, clamp(skidIn, 0.0, 1.0));
                        const dirScale = float(0.45).add(nextSkid.mul(1.15));
                        dirX.assign(wp.z.mul(dirScale));
                        dirY.assign(wp.w.mul(dirScale));
                        touched.assign(1.0);
                      });
                    });
                  }).Else(() => {
                    // Soft Soil / Mud / Sand / Grass: true Bekker-Wong sinkage `dyn.x` + volume-conserving extruded ridges!
                    const isGrassCell = localGrass.greaterThan(0.45);
                    If(across.lessThan(0.195).and(abs(along).lessThan(0.36)), () => {
                      const wLat = smoothstep(0.105, 0.192, across).oneMinus();
                      const wLon = smoothstep(0.16, 0.36, abs(along)).oneMinus();
                      const w = wLat.mul(wLon);
                      // Respect actual Rust Bekker-Wong sinkage `dyn.x` (NO forced 5.5 cm floor that floats tyres on dry clay!)
                      const rustSink = clamp(dyn.x, float(0.0), float(0.22));
                      const cutTarget = rustSink.negate().mul(min(float(1.35), slipBoost)).mul(nearSoftMul).mul(w);

                      // Directional V-chevron knobby tread imprint (bounded target blend — NEVER drifts/ratchets across frames!)
                      const worldAlong = wx.mul(wp.z).add(wy.mul(wp.w));
                      const chevPhase = worldAlong.mul(34.0).sub(across.mul(24.0));
                      const chevWave = sin(chevPhase);
                      const chevEdge = smoothstep(0.015, 0.130, across).mul(smoothstep(0.130, 0.185, across).oneMinus());
                      const lugMask = smoothstep(-0.18, 0.44, chevWave).mul(w).mul(float(0.68).add(chevEdge.mul(0.32)));
                      const lugDepthGate = smoothstep(0.004, 0.025, rustSink);
                      const cutTargetWithLug = cutTarget.add(chevWave.mul(0.0045).mul(w).mul(lugDepthGate));
                      const nextCut = mix(dh, cutTargetWithLug, clamp(w.mul(0.75), 0.18, 0.75));
                      dh.assign(select(dh.greaterThan(cutTargetWithLug), nextCut, dh));

                      // On infield grass, G accumulates permanent turf tearing (0.28 flatten -> 1.0 torn bare brown loam!)
                      const grassTearAdd = float(0.28).add(dyn.z.mul(0.55)).add(meta.y.mul(0.60)).mul(w);
                      const nextG = select(
                        isGrassCell,
                        clamp(max(chev.add(grassTearAdd.mul(0.42)), meta.y.mul(w)), 0.0, 1.0),
                        max(chev, clamp(lugMask, 0.0, 1.0)),
                      );
                      chev.assign(nextG);
                      dirX.assign(wp.z);
                      dirY.assign(wp.w);
                      touched.assign(1.0);
                    });

                    // Extruded cloddy flanking ridges/berms: respect actual Rust `dyn.y` (`bermVol`) & cap proportional to cut depth!
                    If(across.greaterThanEqual(0.145).and(across.lessThan(0.50)).and(abs(along).lessThan(0.38)), () => {
                      const rustBerm = max(float(0.0), dyn.y);
                      If(rustBerm.greaterThan(1e-5), () => {
                        const rimBell = smoothstep(0.145, 0.265, across)
                          .mul(smoothstep(0.295, 0.50, across).oneMinus());
                        const wLon = smoothstep(0.18, 0.38, abs(along)).oneMinus();
                        const driftSide = clamp(float(1.0).add(sign(acrossSigned).mul(pr.w).mul(0.75)), 0.25, 1.75);
                        const addLip = rustBerm.mul(rimBell).mul(wLon).mul(nearSoftMul).mul(clodMult).mul(driftSide);
                        const bermCeiling = clamp(dyn.x.mul(0.85).mul(nearSoftMul).mul(clodMult).mul(driftSide), float(0.0), float(0.16));
                        If(addLip.greaterThan(1e-5).and(dh.lessThan(bermCeiling)), () => {
                          dh.assign(min(bermCeiling, dh.add(addLip)));
                          // Stamp outer shoulder lug teeth up onto inner extruded mud ridge walls!
                          If(across.lessThan(0.27).and(isGrassCell.not()), () => {
                            chev.assign(max(chev, rimBell.mul(wLon).mul(0.58)));
                            dirX.assign(wp.z);
                            dirY.assign(wp.w);
                          });
                          touched.assign(1.0);
                        });
                      });
                    });
                  });
                },
              );
            });
          });

          // 3) Persistent 9.375 cm Hull / Belly / Bumper Gouge Stamp (`hullPrints` NOW LIVE!)
          If(uHullGougeB.w.greaterThan(0.5).and(isTarmac.not()), () => {
            const hRx = wx.sub(uHullGougeA.x);
            const hRy = wy.sub(uHullGougeA.y);
            const hAlong = abs(hRx.mul(uHullGougeA.z).add(hRy.mul(uHullGougeA.w)));
            const hAcross = abs(hRx.mul(uHullGougeA.w).sub(hRy.mul(uHullGougeA.z)));
            const hl = uHullGougeB.x;
            const hw = uHullGougeB.y;
            const hDepth = uHullGougeB.z;
            If(hAlong.lessThan(hl).and(hAcross.lessThan(hw)), () => {
              const wLon = smoothstep(hl.mul(0.68), hl, hAlong).oneMinus();
              const wLat = smoothstep(hw.mul(0.68), hw, hAcross).oneMinus();
              const hwMask = wLon.mul(wLat);
              const cutGoal = hDepth.mul(0.95).mul(nearSoftMul).mul(hwMask).negate();
              dh.assign(min(dh, mix(dh, cutGoal, hwMask.mul(0.85))));
              touched.assign(1.0);
            });
            If(hAlong.lessThan(hl.add(0.24)).and(hAcross.greaterThanEqual(hw.mul(0.90))).and(hAcross.lessThan(hw.add(0.45))), () => {
              const rimB = smoothstep(hw.mul(0.90), hw.add(0.14), hAcross)
                .mul(smoothstep(hw.add(0.18), hw.add(0.45), hAcross).oneMinus())
                .mul(smoothstep(hl.mul(0.75), hl.add(0.24), hAlong).oneMinus());
              dh.assign(min(0.16, dh.add(hDepth.mul(0.55).mul(rimB).mul(nearSoftMul).mul(clodMult))));
              touched.assign(1.0);
            });
          });

          If(touched.greaterThan(0.5), () => {
            // Synced 1:1 with Rust Bekker-Wong bounds `[-0.22, +0.16]` m!
            const dhC = select(isTarmac, float(0.0), clamp(dh, -0.22, 0.16));
            const chevC = clamp(chev, 0.0, 1.0);
            persistBufA.element(idx).assign(packHalf2x16(vec2(dhC, chevC)));
            persistBufB.element(idx).assign(packHalf2x16(vec2(dirX, dirY)));
            if (persistStorage) {
              textureStore(persistStorage, ivec2(tx, ty), vec4(dhC, chevC, dirX, dirY));
            }
          });
        });
      },
    );
  })().compute(PERSIST_TILE_DISPATCH);

  // 3. Symmetric mass-conserving Pouliquen (1999) granular avalanche relaxation (fixed banked-slope downhill flow!)
  function buildPouliquenPass(srcBuf, dstBuf, writeTex) {
    return Fn(() => {
      const idx = instanceIndex;
      const st = srcBuf.element(idx);
      const sg = bufStaticGeom.element(idx);
      const soft = sg.w;
      const outState = st.toVar();
      const ix = int(idx.mod(uint(GRID_X)));
      const iy = int(idx.div(uint(GRID_X)));

      If(
        soft.greaterThan(0.04)
          .and(ix.greaterThan(int(0))).and(ix.lessThan(int(GRID_X - 1)))
          .and(iy.greaterThan(int(0))).and(iy.lessThan(int(GRID_Y - 1))),
        () => {
          const hSelf = st.x;
          const baseSelf = sg.x;
          const flowSelf = st.y;
          const compSelf = st.z;
          const tanSelf = mix(sg.z, sg.y, flowSelf).mul(float(1.0).add(compSelf.mul(0.24)));

          const netDelta = float(0.0).toVar();
          const wakeFlow = float(0.0).toVar();

          const exchangeNbr = (dx, dy, distScale) => {
            const nIdx = uint(iy.add(int(dy)).mul(int(GRID_X)).add(ix.add(int(dx))));
            const nSt = srcBuf.element(nIdx);
            const nSg = bufStaticGeom.element(nIdx);
            If(nSg.w.greaterThan(0.04), () => {
              const hNbr = nSt.x;
              const baseNbr = nSg.x;
              const tanNbr = mix(nSg.z, nSg.y, nSt.y).mul(float(1.0).add(nSt.z.mul(0.24)));
              const dist = float(CELL_M * distScale);
              const effTan = tanSelf.add(tanNbr).mul(0.5);
              const thresh = effTan.mul(dist);
              // Include 25% of static banking slope only when loose soil is mobilized so berms avalanche downhill on turns!
              const bankBias = baseSelf.sub(baseNbr).mul(0.25).mul(max(flowSelf, nSt.y));
              const diff = hSelf.sub(hNbr).add(bankBias);

              If(diff.greaterThan(thresh), () => {
                const ex = diff.sub(thresh);
                const flux = min(0.018, ex.mul(0.10));
                netDelta.subAssign(flux);
                wakeFlow.assign(max(wakeFlow, clamp(ex.mul(18.0), 0.0, 1.0)));
              });
              If(diff.lessThan(thresh.negate()), () => {
                const ex = diff.negate().sub(thresh);
                const flux = min(0.018, ex.mul(0.10));
                netDelta.addAssign(flux);
                wakeFlow.assign(max(wakeFlow, clamp(ex.mul(18.0), 0.0, 1.0)));
              });
            });
          };

          exchangeNbr(1, 0, 1.0);
          exchangeNbr(-1, 0, 1.0);
          exchangeNbr(0, 1, 1.0);
          exchangeNbr(0, -1, 1.0);
          exchangeNbr(1, 1, 1.4142135);
          exchangeNbr(-1, 1, 1.4142135);
          exchangeNbr(1, -1, 1.4142135);
          exchangeNbr(-1, -1, 1.4142135);

          const nextH = clamp(st.x.add(netDelta), -0.22, 0.16);
          const nextFlow = select(
            wakeFlow.greaterThan(0.01),
            min(1.0, max(flowSelf.mul(0.88), wakeFlow)),
            max(0.0, flowSelf.mul(0.82)),
          );
          outState.assign(vec4(nextH, nextFlow, compSelf, st.w));
        },
      );

      dstBuf.element(idx).assign(outState);
      if (writeTex) {
        const hy = bufHydroA.element(idx);
        storeMacroHydro(ix, iy, outState.x, hy.x, hy.y, hy.z);
      }
    })().compute(count);
  }

  const computePouliquenAtoB = buildPouliquenPass(bufA, bufB, false);
  const computePouliquenBtoA = buildPouliquenPass(bufB, bufA, true);

  // -------------------------------------------------------------------------
  // T1A: 3-Ring Nested Geomorphing CDLOD Geometries (ALL 3 RINGS sample persistTex!)
  //   Ring 0 (`nearMesh`): 24 × 24 m (±12 m), 144 × 144 quads (16.6 cm verts)
  //   Ring 1 (`midMesh`):  72 × 72 m (±36 m), 144 × 144 quads (50 cm verts, hollow center cutout inside ±10 m!)
  //   Ring 2 (`mesh`):     192 × 96 m full arena, 256 × 128 quads (75 cm verts, oval-culled)
  // -------------------------------------------------------------------------
  const rawGeom = new T.PlaneGeometry(ARENA_W_M, ARENA_H_M, 256, 128);
  rawGeom.rotateX(-Math.PI / 2);
  {
    const posAttr = rawGeom.attributes.position;
    const oldIdx = rawGeom.index.array;
    const kept = [];
    for (let i = 0; i < oldIdx.length; i += 3) {
      const a = oldIdx[i], b = oldIdx[i + 1], c = oldIdx[i + 2];
      const oa = ovalSignedOffset(posAttr.getX(a), -posAttr.getZ(a));
      const ob = ovalSignedOffset(posAttr.getX(b), -posAttr.getZ(b));
      const oc = ovalSignedOffset(posAttr.getX(c), -posAttr.getZ(c));
      if (Math.min(oa, ob, oc) <= OVAL_BARRIER_OFFSET + 1.2) kept.push(a, b, c);
    }
    rawGeom.setIndex(kept);
  }

  const midGeom = new T.PlaneGeometry(MID_PATCH_SIZE_M, MID_PATCH_SIZE_M, MID_PATCH_SEGS, MID_PATCH_SEGS);
  midGeom.rotateX(-Math.PI / 2);
  {
    // Hollow center cutout strictly inside ±9.5 m so zero overdraw underneath Ring 0 (±12 m)!
    const posAttr = midGeom.attributes.position;
    const oldIdx = midGeom.index.array;
    const kept = [];
    for (let i = 0; i < oldIdx.length; i += 3) {
      const a = oldIdx[i], b = oldIdx[i + 1], c = oldIdx[i + 2];
      const cx = (posAttr.getX(a) + posAttr.getX(b) + posAttr.getX(c)) / 3;
      const cz = (posAttr.getZ(a) + posAttr.getZ(b) + posAttr.getZ(c)) / 3;
      if (Math.max(Math.abs(cx), Math.abs(cz)) >= 9.5) kept.push(a, b, c);
    }
    midGeom.setIndex(kept);
  }

  const nearGeom = new T.PlaneGeometry(NEAR_PATCH_SIZE_M, NEAR_PATCH_SIZE_M, NEAR_PATCH_SEGS, NEAR_PATCH_SEGS);
  nearGeom.rotateX(-Math.PI / 2);

  // Vertex-stage bilinear sampler for static geometry height `baseH` (Vertex stage ONLY — ZERO in fragment!)
  const sampleGeomVertex = Fn(([wx, wz]) => {
    const by = wz.negate();
    const fx = clamp(wx.sub(ARENA_X_MIN).div(CELL_M).sub(0.5), 0.0, float(GRID_X - 2));
    const fy = clamp(by.sub(ARENA_Y_MIN).div(CELL_M).sub(0.5), 0.0, float(GRID_Y - 2));
    const x0 = int(floor(fx));
    const y0 = int(floor(fy));
    const tx = fract(fx);
    const ty = fract(fy);
    const vAt = (cx, cy) => bufStaticGeom.element(uint(cy.mul(int(GRID_X)).add(cx)));
    return mix(
      mix(vAt(x0, y0), vAt(x0.add(int(1)), y0), tx),
      mix(vAt(x0, y0.add(int(1))), vAt(x0.add(int(1)), y0.add(int(1))), tx),
      ty,
    );
  });

  // L1-cached hardware bilinear sampler for permanent `2048×1024` impression canvas (`persistTex`)
  const samplePersist = Fn(([wx, wz]) => {
    const by = wz.negate();
    if (persistTex) {
      const u = clamp(wx.sub(ARENA_X_MIN).div(ARENA_W_M), 0.0, 1.0);
      const v = clamp(by.sub(ARENA_Y_MIN).div(ARENA_H_M), 0.0, 1.0);
      return texture(persistTex, vec2(u, v)).level(0);
    }
    return vec4(0.0, 0.0, 0.0, 0.0);
  });

  // L1-cached hardware bilinear sampler for `512×256` macro + hydrology texture (`macroHydroTex`: dh, moist, hard, waterD)
  const sampleMacroHydro = Fn(([wx, wz]) => {
    const by = wz.negate();
    if (macroHydroTex) {
      const u = clamp(wx.sub(ARENA_X_MIN).div(ARENA_W_M), 0.0, 1.0);
      const v = clamp(by.sub(ARENA_Y_MIN).div(ARENA_H_M), 0.0, 1.0);
      return texture(macroHydroTex, vec2(u, v)).level(0);
    }
    return vec4(0.0, 0.28, 0.55, 0.0);
  });

  const hash21 = Fn(([p]) => fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453)));
  const noise2 = Fn(([p]) => {
    const i = floor(p);
    const f = fract(p);
    const u = f.mul(f).mul(float(3.0).sub(f.mul(2.0)));
    return mix(
      mix(hash21(i), hash21(i.add(vec2(1.0, 0.0))), u.x),
      mix(hash21(i.add(vec2(0.0, 1.0))), hash21(i.add(vec2(1.0, 1.0))), u.x),
      u.y,
    );
  });

  // =========================================================================
  // Four tiled surface pairs and one lap of packed wheel wear.
  //   - *_albh_1k.webp : sRGB Albedo (RGB) + Linear Height/Disp (A)
  //   - *_nra_1k.webp  : OpenGL Normal XY (RG) + Roughness (B) + AO (A)
  // =========================================================================
  const soilAlbH   = loadTiledPbrTex(T, 'textures/terrain_v4/dry_brown_loam_albh_1k.webp', { srgb: true, assetCache });
  const soilNra    = loadTiledPbrTex(T, 'textures/terrain_v4/dry_brown_loam_nra_1k.webp',  { srgb: false, assetCache });
  const lapLength = 4 * OVAL_HALF_STRAIGHT + Math.PI * 2 * OVAL_TURN_R;
  const wearTexture = new T.DataTexture(wear.pixels, wear.width, wear.rows, T.RGBAFormat, T.UnsignedByteType);
  wearTexture.wrapT = T.RepeatWrapping;
  wearTexture.magFilter = T.LinearFilter;
  wearTexture.minFilter = T.LinearMipmapLinearFilter;
  wearTexture.generateMipmaps = true;
  wearTexture.anisotropy = 4;
  wearTexture.needsUpdate = true;
  const sandAlbH   = loadTiledPbrTex(T, 'textures/terrain_v4/golden_sand_albh_1k.webp',    { srgb: true, assetCache });
  const sandNra    = loadTiledPbrTex(T, 'textures/terrain_v4/golden_sand_nra_1k.webp',     { srgb: false, assetCache });
  const grassAlbH  = loadTiledPbrTex(T, 'textures/terrain_v4/meadow_grass_albh_1k.webp',   { srgb: true, assetCache });
  const grassNra   = loadTiledPbrTex(T, 'textures/terrain_v4/meadow_grass_nra_1k.webp',    { srgb: false, assetCache });
  const tarmacAlbH = loadTiledPbrTex(T, 'textures/terrain_v4/cracked_tarmac_albh_1k.webp', { srgb: true, assetCache });
  const tarmacNra  = loadTiledPbrTex(T, 'textures/terrain_v4/cracked_tarmac_nra_1k.webp',  { srgb: false, assetCache });

  // Two independently filtered channels prevent averaging a frozen edge
  // into liquid water. Row 0 corresponds to the south edge in the solver.
  // The terrain already uses all 16 fragment samplers. Stack powder
  // below RG water/ice in the same texture and clamp to texel centres.
  const pageBytes = 384 * 192 * 2;
  // Reserve 12 extra rows for the 24 x 12 rain and film field. No
  // additional fragment sampler or per-ground-cell JS expansion.
  const surface = new T.DataTexture(new Uint8Array(384 * 396 * 2), 384, 396, T.RGFormat, T.UnsignedByteType);
  surface.minFilter = surface.magFilter = T.LinearFilter;
  surface.needsUpdate = true;
  const localSnow = uniform(0.);
  let pools = false;
  const uLocalRain = uniform(0.);
  const uMeanWetting = uniform(0.);
  function setSurface(bytes, snowMap, air) {
    const map = air?.map;
    uLocalRain.value = map ? 1 : 0;
    uMeanWetting.value = air?.meanWetting ?? 0;
    if (map) {
      const target = surface.image.data;
      for (let y = 0; y < 12; y++) {
        const row = pageBytes * 2 + y * 384 * 2;
        for (let x = 0; x < 24; x++) {
          const i = (y * 24 + x) * 4;
          target[row + x*2] = map[i];
          target[row + x*2 + 1] = map[i+3];
        }
      }
    }
    if (bytes.length !== pageBytes) throw Error('Invalid track water texture');
    if (snowMap) {
      if (snowMap.length !== pageBytes / 2) throw Error('Invalid snow texture');
      const target = surface.image.data;
      for (let i = 0; i < snowMap.length; i++) target[pageBytes + 2 * i] = snowMap[i];
    }
    localSnow.value = snowMap ? 1 : 0;
    surface.image.data.set(bytes);
    surface.needsUpdate = true;
    pools = bytes.some(v => v >= 12);
  }
  function surfaceStats() {
    const data = surface.image.data;
    let water = 0, ice = 0, pooledCells = 0, icyCells = 0;
    for (let i = 0; i < pageBytes; i += 2) {
      water += data[i];
      ice += data[i + 1];
      if (data[i] >= 12) pooledCells++;
      if (data[i + 1] >= 20) icyCells++;
    }
    return { pooledCells, icyCells, meanWaterMm: water / (384 * 192 * 4), meanIceMm: ice / (384 * 192 * 20) };
  }
  const uWeatherWet = uniform(0.0);
  const uWeatherSnow = uniform(0.0);
  const uRainRate = uniform(0.0);
  const uRainTime = uniform(0.0);
  const uLapWear = uniform(0.0);

  // Morten Mikkelsen (JCGT 2022) inspired contrast-preserving rotated stochastic UV anti-tiling
  const stochRotUv = (uvIn, scaleMul = 0.83, ox = 0.37, oy = 0.71) => {
    const c60 = float(0.5);
    const s60 = float(0.8660254);
    const rUv = vec2(uvIn.x.mul(c60).sub(uvIn.y.mul(s60)), uvIn.x.mul(s60).add(uvIn.y.mul(c60)));
    return rUv.mul(scaleMul).add(vec2(ox, oy));
  };

  // Unpack XY normal from packed NRA texture (RG = XY, B = Roughness, A = AO)
  const unpackNrm = (nraSample) => {
    const xy = nraSample.xy.mul(2.0).sub(1.0);
    const nz = sqrt(max(float(0.05), float(1.0).sub(dot(xy, xy))));
    return vec3(xy.x, xy.y, nz);
  };

  // C1-continuous oval arc-length around straights & 180-deg banked turns
  const evalOvalArcLength = (wx, by, cxClamp) => {
    const H = float(OVAL_HALF_STRAIGHT);
    const R = float(OVAL_TURN_R);
    const dx = wx.sub(cxClamp);
    const ang = atan(by, dx);
    const sSouth = wx;
    const sEast = H.add(ang.add(Math.PI * 0.5).mul(R));
    const sNorth = H.add(R.mul(Math.PI)).add(H.sub(wx));
    const angWest = select(ang.lessThan(0.0), ang.add(Math.PI * 2.0), ang);
    const sWest = H.mul(3.0).add(R.mul(Math.PI)).add(angWest.sub(Math.PI * 0.5).mul(R));
    const onStraight = select(by.lessThan(0.0), sSouth, sNorth);
    const onEast = select(wx.greaterThan(H), sEast, onStraight);
    return select(wx.lessThan(H.negate()), sWest, onEast);
  };

  // Shared TSL material builder for Ring 0 (ringIdx=0), Ring 1 (ringIdx=1), and Ring 2 (ringIdx=2)!
  function buildSpeedwayMaterial(ringIdx) {
    const m = new T.MeshPhysicalNodeMaterial({
      metalness: 0.0,
      specularIntensity: 0.16,
    });
    m.name = ringIdx === 0 ? 'PLACERVILLE_RING0_NEAR_TSL' : ringIdx === 1 ? 'PLACERVILLE_RING1_MID_TSL' : 'PLACERVILLE_RING2_ARENA_TSL';
    m.metalness = 0.0;
    m.envMapIntensity = 0.38;

    // -----------------------------------------------------------------------
    // VERTEX STAGE: 3-Ring Nested CDLOD — ALL 3 RINGS displace from permanent persistTex!
    // -----------------------------------------------------------------------
    const vWX = ringIdx === 0 ? positionLocal.x.add(uNearPatchX) : ringIdx === 1 ? positionLocal.x.add(uMidPatchX) : positionLocal.x;
    const vWZ = ringIdx === 0 ? positionLocal.z.add(uNearPatchZ) : ringIdx === 1 ? positionLocal.z.add(uMidPatchZ) : positionLocal.z;
    const vBy = vWZ.negate();

    const vBaseG = sampleGeomVertex(vWX, vWZ);
    const vMacroH = sampleMacroHydro(vWX, vWZ).x;
    const vPersistH = samplePersist(vWX, vWZ).x;
    const vTarmac = evalTarmacMaskTSL(vWX, vBy);
    const vSoftGate = float(1.0).sub(smoothstep(0.35, 0.72, vTarmac));

    const pDx = abs(vWX.sub(uNearPatchX));
    const pDz = abs(vWZ.sub(uNearPatchZ));
    const pBoxNear = max(pDx, pDz);
    const mDx = abs(vWX.sub(uMidPatchX));
    const mDz = abs(vWZ.sub(uMidPatchZ));
    const pBoxMid = max(mDx, mDz);

    // Combine persistent fine ruts (9.375 cm) + macro height smoothly without double-counting canals
    const vDispTotal = vPersistH.add(vMacroH.mul(0.32)).mul(vSoftGate);

    // Analytical 4-wheel bow-wave push mound ahead of ploughing tires (Ring 0 only)
    const evalBowWaveAt = (wxIn, wzIn) => {
      const byIn = wzIn.negate();
      let hSum = float(0.0);
      let dxSum = float(0.0);
      let dzSum = float(0.0);
      for (let bi = 0; bi < 4; bi++) {
        const bp = uBowPos.element(bi);
        const bd = uBowDir.element(bi);
        const rx = wxIn.sub(bp.x);
        const ry = byIn.sub(bp.y);
        const fx = bd.x;
        const fy = bd.y;
        const along = rx.mul(fx).add(ry.mul(fy));
        const across = rx.mul(fy).sub(ry.mul(fx));
        const sink = bp.z;
        const chord = sqrt(max(float(1e-4), sink.mul(0.61).sub(sink.mul(sink)))).add(0.065);
        const dA = along.sub(chord).div(0.18);
        const dC = across.sub(bd.z.mul(0.08)).div(0.22);
        const g = exp(dA.mul(dA).add(dC.mul(dC)).negate());
        const amp = bp.w.mul(clamp(sink.mul(0.55), 0.0, 0.056));
        const h = amp.mul(g);
        const dH_dAlong = h.mul(dA).mul(-2.0 / 0.18);
        const dH_dAcross = h.mul(dC).mul(-2.0 / 0.22);
        hSum = hSum.add(h);
        dxSum = dxSum.add(dH_dAlong.mul(fx).add(dH_dAcross.mul(fy)));
        dzSum = dzSum.sub(dH_dAlong.mul(fy).sub(dH_dAcross.mul(fx)));
      }
      return { h: hSum, dhdx: dxSum, dhdz: dzSum };
    };

    let vFinalH;
    if (ringIdx === 0) {
      const rimFade = smoothstep(10.2, 11.9, pBoxNear).oneMinus();
      const rimTuck = smoothstep(11.2, 12.0, pBoxNear).mul(0.016);
      const vCxC = clamp(vWX, float(-OVAL_HALF_STRAIGHT), float(OVAL_HALF_STRAIGHT));
      const vOff = length(vec2(vWX.sub(vCxC), vBy)).sub(float(OVAL_TURN_R));
      const wallCull = smoothstep(float(OVAL_BARRIER_OFFSET - 0.1), float(OVAL_BARRIER_OFFSET + 0.8), vOff).mul(0.28);
      // Give old ruts real silhouettes at tyre height. The same lap map
      // drives shading. Fade relief out before the first clipmap join and
      // let the simulation own fresh deformations at the contact patch.
      const vArc = evalOvalArcLength(vWX, vBy, vCxC);
      const vWearUV = vec2(vOff.div(WEAR_WIDTH_M).add(0.5), vArc.div(lapLength));
      const oldBed = texture(wearTexture, vWearUV).level(0).a.sub(0.62);
      const channel = smoothstep(5.6, 8.3, abs(vOff)).oneMinus()
        .mul(vSoftGate).mul(evalJumpMaskTSL(vWX, vBy).oneMinus())
        .mul(smoothstep(0.006, 0.030, abs(vPersistH)).oneMinus());
      const relief = oldBed.mul(channel).mul(rimFade).mul(uWeatherWet.mul(0.028).add(0.039));
      const vBow = evalBowWaveAt(vWX, vWZ);
      vFinalH = vBaseG.x.add(vDispTotal).add(relief).add(vBow.h.mul(rimFade).mul(vSoftGate)).sub(rimTuck).sub(wallCull);
    } else if (ringIdx === 1) {
      // Ring 1 (±36 m): smooth inner overlap tuck under Ring 0 + outer tuck into Ring 2!
      const innerTuck = smoothstep(9.5, 11.2, pBoxNear).oneMinus().mul(0.022);
      const outerTuck = smoothstep(34.0, 36.0, pBoxMid).mul(0.020);
      const vCxC = clamp(vWX, float(-OVAL_HALF_STRAIGHT), float(OVAL_HALF_STRAIGHT));
      const vOff = length(vec2(vWX.sub(vCxC), vBy)).sub(float(OVAL_TURN_R));
      const wallCull = smoothstep(float(OVAL_BARRIER_OFFSET - 0.1), float(OVAL_BARRIER_OFFSET + 0.8), vOff).mul(0.28);
      vFinalH = vBaseG.x.add(vDispTotal).sub(innerTuck).sub(outerTuck).sub(wallCull);
    } else {
      // Ring 2 (Full Arena): displaces from permanent persistTex everywhere + tucks cleanly under Ring 0/1!
      const underMidTuck = smoothstep(32.5, 35.5, pBoxMid).oneMinus().mul(0.036);
      vFinalH = vBaseG.x.add(vDispTotal).sub(underMidTuck);
    }
    m.positionNode = vec3(vWX, vFinalH, vWZ);

    // -----------------------------------------------------------------------
    // FRAGMENT STAGE: ~24 TAPS/PX (ZERO StorageBuffer reads!), 4-Surface PBR + Beer-Lambert Puddles!
    // -----------------------------------------------------------------------
    const fWX = positionWorld.x;
    const fWZ = positionWorld.z;
    const fBy = fWZ.negate();
    const p2 = vec2(fWX, fWZ);

    // Analytical oval & 4-surface coordinates (pure ALU, zero memory reads!)
    const cxClamp = clamp(fWX, float(-OVAL_HALF_STRAIGHT), float(OVAL_HALF_STRAIGHT));
    const radVecB = vec2(fWX.sub(cxClamp), fBy);
    const radLenB = max(float(0.001), length(radVecB));
    const outDirB = radVecB.div(radLenB);
    const tanXZ = vec2(outDirB.y.negate(), outDirB.x.negate());
    const radXZ = vec2(outDirB.x, outDirB.y.negate());
    const ovalOff = radLenB.sub(float(OVAL_TURN_R));

    const wTarmacRaw = evalTarmacMaskTSL(fWX, fBy);
    const wSandWash = evalSandWashMaskTSL(fWX, fBy);
    const wJump = evalJumpMaskTSL(fWX, fBy);
    const inCushion = smoothstep(6.6, 8.8, ovalOff);
    const inInfield = smoothstep(-10.5, -7.2, ovalOff).oneMinus().mul(float(1.0).sub(wJump.mul(0.92)));
    const mdx = fWX.add(32.0).div(9.0);
    const mdy = fBy.div(6.5);
    const mudHollow = exp(mdx.mul(mdx).add(mdy.mul(mdy)).negate()).mul(inInfield);
    // Exact lobed `center_pond_norm_r` matching Rust `water_terrain.rs:278-284` & `soft_terrain.rs:305-311` 1:1!
    const pondDx = fWX.sub(float(CENTER_POND_X)).div(float(CENTER_POND_RX));
    const pondDy = fBy.sub(float(CENTER_POND_Y)).div(float(CENTER_POND_RY));
    const pondAng = atan(pondDy, pondDx);
    const pondLobe = float(1.0)
      .add(sin(pondAng.mul(2.0).add(0.6)).mul(0.14))
      .add(cos(pondAng.mul(3.0).sub(0.9)).mul(0.08));
    const pondR = length(vec2(pondDx, pondDy)).div(pondLobe);
    const pondMudBank = clamp(float(1.28).sub(pondR).div(0.34), 0.0, 1.0).mul(inInfield);
    const wSandRaw = max(inCushion, wSandWash.mul(float(1.0).sub(wTarmacRaw)));
    const wMudZone = clamp(max(mudHollow, pondMudBank.mul(0.92)), 0.0, 1.0);
    const wGrassRaw = clamp(inInfield.mul(float(1.0).sub(wMudZone.mul(0.88))).mul(float(1.0).sub(wSandWash.mul(0.92))).mul(float(1.0).sub(wTarmacRaw)), 0.0, 1.0);
    const wOval = float(1.0).sub(wGrassRaw).mul(float(1.0).sub(wTarmacRaw));

    // Hardware L1-cached macro + hydrology sample (3 taps total, replacing 32 StorageBuffer reads!)
    const fMH = sampleMacroHydro(fWX, fWZ);
    const fMacroDh = fMH.x;
    const cellMoist = fMH.y;
    const cellHard = fMH.z;


    // Hardware L1-cached permanent 9.375 cm impression sample (3 taps for center + C1 finite-diff normals!)
    const fNear = samplePersist(fWX, fWZ);
    const nEps = float(PERSIST_CELL_M * 1.05);
    const nhXp = samplePersist(fWX.add(nEps), fWZ).x;
    const nhZp = samplePersist(fWX, fWZ.add(nEps)).x;
    const dhdxNear = clamp(nhXp.sub(fNear.x).div(nEps).mul(1.15), -1.05, 1.05);
    const dhdzNear = clamp(nhZp.sub(fNear.x).div(nEps).mul(1.15), -1.05, 1.05);

    const mEps = float(CELL_M * 0.85);
    const mhXp = sampleMacroHydro(fWX.add(mEps), fWZ).x;
    const mhZp = sampleMacroHydro(fWX, fWZ.add(mEps)).x;
    const dhdxMacro = clamp(mhXp.sub(fMacroDh).div(mEps).mul(0.75), -0.65, 0.65);
    const dhdzMacro = clamp(mhZp.sub(fMacroDh).div(mEps).mul(0.75), -0.65, 0.65);

    const dhdx = clamp(dhdxNear.add(dhdxMacro), -1.25, 1.25);
    const dhdz = clamp(dhdzNear.add(dhdzMacro), -1.25, 1.25);

    // Analytic banking slope for dry-bank drainage & texture unstretching (0 extra memory reads!)
    const bankSlopeApprox = smoothstep(38.0, 58.0, abs(fWX)).mul(smoothstep(-8.0, 9.0, ovalOff)).mul(0.28);
    const macroSlope = max(bankSlopeApprox, length(vec2(dhdxMacro, dhdzMacro)));

    const viewVec = cameraPosition.sub(positionWorld);
    const camDist = length(viewVec);
    const vDir = viewVec.div(max(float(0.001), camDist));
    const detailFade = smoothstep(32.0, 108.0, camDist).oneMinus();
    const pomFade = smoothstep(14.0, 28.0, camDist).oneMinus();
    const microClose = smoothstep(16.0, 34.0, camDist).oneMinus();

    // Sample broad fields at the displaced vertices. Both octaves vary
    // over metres, even on the coarsest ring. Keep the clods and shoreline
    // per pixel so the moving clipmap never drags small details with it.
    const vertexXZ = vec2(vWX, vWZ);
    const field = (freq, x, y) => fbm2(vertexXZ.mul(freq).add(vec2(x, y)));
    const soilFields = TSL.varying(vec2(field(0.085, 3.1, 7.4), field(0.105, 8.3, 2.9)));
    const basinFields = TSL.varying(vec3(
      field(0.11, 11.4, 6.2), field(0.10, 1.3, 4.7), field(0.09, 9.2, 2.1),
    ));
    const nCoarse = soilFields.x;
    const nFine = noise2(p2.mul(2.6));
    const nClod = noise2(p2.mul(10.5));


    // Organic speedway racing zones
    const lineWarp = sin(fWX.mul(0.085).add(fBy.mul(0.062))).mul(0.90)
      .add(cos(fWX.mul(0.19).sub(fBy.mul(0.14))).mul(0.45));
    const wOvalOff = ovalOff.add(lineWarp);
    const blueGroove = smoothstep(0.6, 3.6, abs(wOvalOff.add(0.4))).oneMinus()
      .mul(wOval).mul(float(1.0).sub(wJump.mul(0.85)));
    const cushionZone = smoothstep(5.2, 8.0, wOvalOff).mul(wOval);

    // Track-aligned UV for sculpted rut relief + fast 2-step steep POM (uses packed AlbH.a!)
    const bankUnstretch = radXZ.mul(positionWorld.y.mul(0.44)).mul(smoothstep(0.08, 0.28, macroSlope));
    const uvBase = p2.add(bankUnstretch).mul(0.48);
    const alongOvalPre = evalOvalArcLength(fWX, fBy, cxClamp);
    // The lap coordinate wraps once. Use the short derivative across the
    // join to avoid selecting the coarsest mip for a single row of pixels.
    const rutLanePresence = smoothstep(5.6, 8.3, abs(ovalOff)).oneMinus()
      .mul(wOval).mul(float(1.0).sub(wJump.mul(0.85)));
    const wearUV = vec2(ovalOff.add(nFine.sub(0.5).mul(0.082)).div(WEAR_WIDTH_M).add(0.5),
      alongOvalPre.div(lapLength));
    const wrapGradient = d => vec2(d.x, d.y.sub(floor(d.y.add(0.5))));
    const worn = texture(wearTexture, wearUV).grad(wrapGradient(dFdx(wearUV)), wrapGradient(dFdy(wearUV)));
    const rutH = worn.a;
    // A thin layer of loose fines buries sections of older wheel marks.
    // Preserve the silhouette in wet clay, where water clears the fines.
    const exposedClay = smoothstep(0.19, 0.78, nCoarse.mul(0.55).add(nFine.mul(0.45)));
    const scar = mix(float(0.24), float(0.93), exposedClay);
    const cutStrength = mix(scar, float(1), uWeatherWet);
    const wheelCut = worn.b.mul(rutLanePresence).mul(cutStrength);
    const pomScale = float(0.025).mul(pomFade).mul(float(1.0).sub(wGrassRaw.mul(0.65))).mul(float(1.0).sub(wTarmacRaw.mul(0.82)));
    const pomRay = vec2(vDir.x, vDir.z).div(max(float(0.34), abs(vDir.y))).mul(pomScale);
    const h0Soil = texture(soilAlbH, uvBase).a;
    const dH0 = mix(h0Soil, rutH, rutLanePresence.mul(0.72));
    const uvNear = uvBase.sub(pomRay.mul(float(1.0).sub(dH0).mul(0.85)));
    // Morten Mikkelsen (JCGT 2022) contrast-preserving stochastic rotated anti-tiling weights!
    const rawStoch = soilFields.y;
    const stochMask = smoothstep(0.32, 0.68, rawStoch);
    const uvNearB = stochRotUv(uvNear, 0.83, 0.37, 0.71);
    const uvSand = uvNear.mul(1.12);
    const uvGrassA = p2.mul(0.24);
    const uvGrassB = stochRotUv(uvGrassA, 0.77, 0.43, 0.81);
    const uvTarmac = p2.mul(0.36);

    // Sample all 5 packed PBR pairs (10 textures total -> ~13 taps!)
    const soilSampleA = texture(soilAlbH, uvNear);
    const soilSampleB = texture(soilAlbH, uvNearB);
    const soilRawCol = mix(soilSampleA.rgb, soilSampleB.rgb, stochMask);
    const soilH = mix(soilSampleA.a, soilSampleB.a, stochMask);



    const sandSample = texture(sandAlbH, uvSand);
    const sandRawCol = sandSample.rgb;
    const sandH = sandSample.a;

    const grassSampleA = texture(grassAlbH, uvGrassA);
    const grassSampleB = texture(grassAlbH, uvGrassB);
    const grassRawCol = mix(grassSampleA.rgb, grassSampleB.rgb, stochMask);
    const grassH = mix(grassSampleA.a, grassSampleB.a, stochMask);

    const tarmacSample = texture(tarmacAlbH, uvTarmac);
    const tarmacRawCol = tarmacSample.rgb;
    const tarmacH = tarmacSample.a;

    // Packed NRA (Normal XY + Roughness B + AO A)
    const soilNraA = texture(soilNra, uvNear);
    const soilNraB = texture(soilNra, uvNearB);
    // Transform the second normal back from its 60 degree rotated UV frame.
    const nB = unpackNrm(soilNraB);
    const soilN = mix(unpackNrm(soilNraA), vec3(nB.x.mul(0.5).add(nB.y.mul(0.8660254)),
      nB.y.mul(0.5).sub(nB.x.mul(0.8660254)), nB.z), stochMask);
    const soilRough = mix(soilNraA.b, soilNraB.b, stochMask);
    const soilAo = mix(soilNraA.a, soilNraB.a, stochMask);

    const rutRawN = unpackNrm(worn);
    const rutNWorld = vec3(
      radXZ.x.mul(rutRawN.x).add(tanXZ.x.mul(rutRawN.y)),
      radXZ.y.mul(rutRawN.x).add(tanXZ.y.mul(rutRawN.y)),
      rutRawN.z,
    );
    const sandNraS = texture(sandNra, uvSand);
    const sandN = unpackNrm(sandNraS);
    const grassNraS = texture(grassNra, uvGrassA);
    const grassN = unpackNrm(grassNraS);
    const tarmacNraS = texture(tarmacNra, uvTarmac);
    const tarmacN = unpackNrm(tarmacNraS);

    // -----------------------------------------------------------------------
    // T5A: 4-Step Sun-Directed Horizon Self-Shadowing DIRECTLY on PersistTex!
    // Uses true `tan(elev) = uSunDir.y / length(sunDirXZ)` + `uDaylight` gate so midday ruts cast
    // crisp short shadows and night ruts NEVER cast phantom shadows toward an underground sun!
    // -----------------------------------------------------------------------
    const activeSunDir = cloudUniforms ? (cloudUniforms.uLightDir ?? cloudUniforms.uSunDir) : vec3(0.72, 0.28, 0.64);
    const sunDirXZ = vec2(activeSunDir.x, activeSunDir.z);
    const sunHorizLen = max(length(sunDirXZ), float(0.08));
    const sunHorizNorm = sunDirXZ.div(sunHorizLen);
    const sunTanSlope = clamp(activeSunDir.y.div(sunHorizLen), float(0.08), float(3.5));
    const rutDayGate = cloudUniforms?.uDaylight != null
      ? clamp(cloudUniforms.uDaylight, float(0.0), float(1.0))
      : clamp(activeSunDir.y.mul(4.0), float(0.0), float(1.0));
    const nearShadowGate = smoothstep(18.0, 32.0, camDist).oneMinus().mul(detailFade).mul(float(1.0).sub(wTarmacRaw)).mul(rutDayGate);
    const evalPersistHorizonShadow = Fn(() => {
      const fineOcc = float(0.0).toVar();
      If(nearShadowGate.greaterThan(0.01), () => {
        const tapDists = [0.11, 0.24, 0.42, 0.68];
        const tapWeights = [1.0, 0.90, 0.74, 0.52];
        for (let ti = 0; ti < tapDists.length; ti++) {
          const dTap = tapDists[ti];
          const hTap = samplePersist(fWX.add(sunHorizNorm.x.mul(dTap)), fWZ.add(sunHorizNorm.y.mul(dTap))).x;
          const riseOverRay = hTap.sub(fNear.x.add(sunTanSlope.mul(dTap)));
          fineOcc.assign(max(fineOcc, clamp(riseOverRay.mul(14.5), 0.0, 1.0).mul(tapWeights[ti])));
        }
      });
      return fineOcc;
    });
    const fineShadow = float(1.0).sub(evalPersistHorizonShadow().mul(0.68).mul(nearShadowGate));
    const rutHorizonTint = mix(vec3(0.42, 0.34, 0.26), vec3(1.0, 1.0, 1.0), fineShadow);

    // -----------------------------------------------------------------------
    // Combined Permanent Rut Depth, Extruded Berm Height, Turf Tear & Tarmac Carry-Out/Skids!
    // -----------------------------------------------------------------------
    const raggedEdge = nClod.mul(0.62).add(soilH.mul(0.38)).sub(0.5);
    const softGate = float(1.0).sub(smoothstep(0.35, 0.72, wTarmacRaw));
    const totalDeltaH = fNear.x.add(fMacroDh.mul(0.32)).add(raggedEdge.mul(0.012).mul(smoothstep(0.005, 0.028, abs(fNear.x))).mul(microClose)).mul(softGate);
    const rutDepth = max(float(0.0), totalDeltaH.negate());
    const bermHeight = max(float(0.0), totalDeltaH);
    const liveTrackMask = clamp(smoothstep(0.006, 0.042, rutDepth).add(fNear.y.mul(0.65)), 0.0, 1.0).mul(softGate);

    // T2A: Decode tarmac carry-out (`fNear.y`) & crisp rubber skidmarks (`length(fNear.zw)` in 0.45..1.60)!
    const tarmacMudCarry = clamp(fNear.y, 0.0, 1.0).mul(wTarmacRaw);
    const tarmacDirLen = length(vec2(fNear.z, fNear.w));
    const tarmacRubberSkid = smoothstep(0.56, 1.44, tarmacDirLen).mul(wTarmacRaw);

    // T2A: Permanent grass turf tear (`fNear.y` + physical rut depth!)
    const turfTear = clamp(max(fNear.y, rutDepth.mul(8.5)), 0.0, 1.0).mul(wGrassRaw);

    // Procedural parallax micro-clods strictly along freshly extruded mud ridges & rut rims (zero extra textures!)
    const clodZone = clamp(smoothstep(0.008, 0.036, bermHeight).add(smoothstep(0.012, 0.045, rutDepth).mul(0.45)), 0.0, 1.0)
      .mul(smoothstep(10.0, 22.0, camDist).oneMinus()).mul(softGate);
    // An irregular, compact mound has h=(1-r²)² inside its footprint.
    // Differentiate it directly instead of re-evaluating every neighbouring
    // cell twice. Keep the support inside the cell to avoid hard seams.
    const clodProfile = (grid, scale) => {
      const cell = floor(grid);
      const seed = tslCommon.hash22(cell);
      const radius = seed.x.mul(0.19).add(0.16);
      const centre = seed.sub(0.5).mul(radius.mul(-2).add(1)).add(0.5);
      const rel = fract(grid).sub(centre).div(radius);
      const t = max(float(0), dot(rel, rel).oneMinus());
      const amount = smoothstep(0.20, 0.72, seed.y);
      return vec3(rel.mul(t).mul(amount).mul(scale), t.mul(t).mul(amount));
    };
    // Cluster loose chips on the high edges. Deform the lattice with
    // existing metre-scale fields to avoid regularly spaced stones.
    const fineClod = clodProfile(p2.mul(12.5).add(vec2(nFine, nCoarse).mul(1.7)), 2.6);
    const chips = smoothstep(0.29, 0.71, nFine.mul(0.6).add(nCoarse.mul(0.4)))
      .mul(rutLanePresence).mul(microClose).mul(wheelCut.oneMinus());
    const clodNx = fineClod.x.mul(clodZone);
    const clodNz = fineClod.y.mul(clodZone);

    const wetClodGate = smoothstep(0.32, 0.72, max(cellMoist, uWeatherWet))
      .mul(clamp(rutLanePresence.mul(0.85).add(liveTrackMask.mul(0.75)).add(0.22), 0.0, 1.0))
      .mul(smoothstep(14.0, 36.0, camDist).oneMinus())
      .mul(softGate)
      .mul(float(1.0).sub(wGrassRaw.mul(0.88)));
    // A slow distortion keeps ridges from revealing the cell grid.
    const wetGrid = p2.mul(5.8).add(vec2(nFine, nCoarse).mul(0.84));
    const wetClod = clodProfile(wetGrid, 2.05);
    const wetClodH = wetClod.z;
    const wetClodNx = wetClod.x.mul(wetClodGate);
    const wetClodNz = wetClod.y.mul(wetClodGate);

    // =========================================================================
    // T2A: TRUE 4-SURFACE ALBEDO PALETTE (MUNSELL LIGHT->DARK BROWN SOIL, GRASS, SAND, TARMAC!)
    //   ZERO terracotta orange tinting — natural earthy Munsell 10YR 5/3 dry -> 10YR 2/2 wet!
    // =========================================================================
    const dryCrustMask = smoothstep(0.14, 0.42, cellMoist).oneMinus();
    const bakedHardMask = dryCrustMask.mul(smoothstep(0.42, 0.88, cellHard));
    const dH4 = mix(soilH, rutH, rutLanePresence.mul(0.72));
    // Wave F4 (Iter 4): Deep dry/damp tire-groove cavity darkening so every carved groove casts sharp 3D contrast!
    const preRutTrough = rutLanePresence.mul(smoothstep(0.28, 0.84, rutH.oneMinus())).mul(0.19).mul(cutStrength);
    const cavityAo = float(1.0).sub(clamp(rutDepth.mul(7.2).add(liveTrackMask.mul(0.32)).add(preRutTrough), 0.0, 0.72))
      .mul(mix(float(0.54), float(1.16), soilAo));
    const bermCrest = clamp(bermHeight.mul(9.5), 0.0, 1.0);

    // 1) Natural Warm Sierra Loam/Clay Soil (golden-brown dry -> rich dark chocolate-espresso wet!)
    // Compaction exposes dark fines. Retain the underlying grain across a cut.
    const rim = smoothstep(0.64, 0.88, rutH).mul(rutLanePresence);
    const soilBlended = soilRawCol.mul(wheelCut.mul(-0.17).add(rim.mul(0.15)).add(1.0));
    const dryClayWarmth = mix(vec3(1.0, 1.0, 1.0), vec3(1.04, 0.99, 0.91), dryCrustMask.mul(0.76));
    const midSoilCol = soilBlended
      .mul(dryClayWarmth)
      .mul(mix(float(0.84), float(1.14), nCoarse))
      .mul(cavityAo)
      .add(vec3(0.042, 0.031, 0.018).mul(bermCrest).mul(dryCrustMask.mul(0.65).add(0.35)));
    // Compacted Blue Groove (richer compacted brown earth, never crushed black)
    const blueGrooveCol = soilBlended.mul(vec3(0.74, 0.67, 0.58))
      .mul(mix(float(0.86), float(1.12), nCoarse))
      .mul(cavityAo);
    const grooveMix = clamp(blueGroove.mul(float(0.72).add(uLapWear.mul(0.20))), 0.0, 0.88);
    const aggregates = mix(float(0.53), float(1.54), smoothstep(0.22, 0.78, soilH));
    const mineralVeins = mix(vec3(0.86, 0.86, 0.86), vec3(1.18, 1.12, 1.04), stochMask);
    const ovalSoilCol = mix(midSoilCol, blueGrooveCol, grooveMix)
      .mul(mineralVeins).mul(mix(float(1), aggregates, detailFade));
    // Natural dark wet chocolate-espresso clay pockets (west hollow + pond silt collar)
    const mudPocketCol = soilRawCol.mul(vec3(0.40, 0.29, 0.20)).mul(cavityAo);

    // 2) Granular Warm Buff-Tan Sand (Outer Cushion Berm + North-West Infield Sand Wash!)
    const sandCol = sandRawCol
      .mul(mix(float(0.88), float(1.10), nCoarse))
      .mul(mix(float(0.78), float(1.08), sandNraS.a))
      .mul(float(1.0).sub(clamp(rutDepth.mul(3.4), 0.0, 0.42)));

    // 3) Fairgrounds Meadow Grass + Clover Halo + Torn Brown Subsoil!
    const pondLushHalo = smoothstep(0.92, 1.55, pondR).oneMinus().mul(inInfield);
    const grassLiving = mix(
      grassRawCol.mul(mix(float(0.86), float(1.12), nCoarse)),
      grassRawCol.mul(vec3(0.76, 1.06, 0.68)),
      pondLushHalo.mul(0.65),
    ).mul(mix(float(0.72), float(1.12), grassNraS.a));
    // Torn brown damp earth exposed whenever player or rivals slide/spin across grass!
    const tornLoamCol = soilRawCol.mul(vec3(0.58, 0.50, 0.42)).mul(cavityAo);
    const grassWithPondBank = mix(grassLiving, mudPocketCol, pondMudBank.mul(0.85));
    // Expose dry soil in the same gaps used for card scattering and blades.
    // Interpolate the broad field with the other displaced vertex attributes.
    const cover = TSL.varying(meadowNode(TSL,vWX,vWZ));
    const gap = smoothstep(.10,.38,cover.add(nFine.sub(.5).mul(.14))).oneMinus();
    const thatch = mix(grassWithPondBank,soilRawCol.mul(vec3(.84,.77,.63)),gap.mul(.74));
    const grassCol = mix(thatch, tornLoamCol, smoothstep(0.18, 0.72, turfTear));

    // 4) Weathered Cracked Rally Tarmac + Decaying Brown Mud Carry-Out + Crisp Black Rubber Skids!
    const tarmacClean = tarmacRawCol.mul(vec3(1.87, 1.76, 1.54))
      .mul(mix(float(0.86), float(1.12), nCoarse))
      .mul(mix(float(0.74), float(1.10), tarmacNraS.a));
    // Tire tread lug modulation on tarmac carry-out tracks!
    const carryDirXZ = vec2(fNear.z, fNear.w.negate());
    const carryDirSafe = select(tarmacDirLen.greaterThan(0.08), carryDirXZ.div(max(float(0.08), tarmacDirLen)), tanXZ);
    const carryAlong = dot(p2, carryDirSafe);
    const carryTread = smoothstep(-0.35, 0.45, sin(carryAlong.mul(32.0))).mul(0.45).add(0.55);
    const carryMudTone = mix(soilRawCol.mul(vec3(0.55, 0.45, 0.35)), sandRawCol.mul(0.75), float(0.18));
    let tarmacCol = mix(tarmacClean, carryMudTone, clamp(tarmacMudCarry.mul(carryTread).mul(0.92), 0.0, 0.88));
    // Crisp dark rubber skidmarks (stronger when clean & dry!)
    tarmacCol = mix(tarmacCol, vec3(0.024, 0.025, 0.027), tarmacRubberSkid.mul(float(1.0).sub(tarmacMudCarry.mul(0.65))).mul(0.82));

    // Height-Lerp Material Splatting across ALL 4 Surfaces (Forza / Far Cry 5 style organic borders!)
    const edgeBreak = nCoarse.sub(0.5).mul(0.28).add(nFine.sub(0.5).mul(0.14));
    const sandBlend = smoothstep(0.18, 0.78, clamp(wSandRaw.add(sandH.sub(dH4).mul(0.38).mul(wSandRaw)), 0.0, 1.0));
    const dirtAndSand = mix(ovalSoilCol, sandCol, sandBlend);
    const dirtSandMud = mix(dirtAndSand, mudPocketCol, clamp(wMudZone.mul(0.88), 0.0, 0.92));
    const grassBlend = smoothstep(0.16, 0.78, clamp(wGrassRaw.add(edgeBreak.mul(smoothstep(0.04, 0.96, wGrassRaw))).add(grassH.sub(dH4).mul(0.42).mul(wGrassRaw)), 0.0, 1.0));
    const landNoTarmac = mix(dirtSandMud, grassCol, grassBlend);
    // Crumbling cracked asphalt edge height-lerped directly into brown soil & grass with realistic dusty shoulder!
    const tarmacBlend = smoothstep(0.20, 0.76, clamp(wTarmacRaw.add(tarmacH.sub(dH4).mul(0.45).mul(smoothstep(0.04, 0.96, wTarmacRaw))), 0.0, 1.0));
    const tarmacEdgeDust = smoothstep(0.08, 0.46, tarmacBlend).mul(smoothstep(0.60, 0.98, tarmacBlend).oneMinus());
    const tarmacDusted = mix(tarmacCol, mix(ovalSoilCol, tarmacCol, float(0.42)), tarmacEdgeDust.mul(0.68));
    let albedo = mix(landNoTarmac, tarmacDusted, tarmacBlend);

    // Sun-bleached tips and iron-rich clay in the cut. Keep the palette
    // change off standing water, grass, sand and the asphalt apron.
    const clayMask = wOval.mul(dryCrustMask).mul(grassBlend.oneMinus())
      .mul(tarmacBlend.oneMinus()).mul(sandBlend.oneMinus());
    albedo = albedo.mul(mix(vec3(1), vec3(0.78, 0.54, 0.44), clayMask));
    // Narrow service tracks worn into the meadow from the paddock.
    const serviceAxis = fWZ.sub(sin(fWX.mul(0.070)).mul(3.4)).sub(10.6);
    const serviceRuts = smoothstep(0.14, 0.46, abs(abs(serviceAxis).sub(0.82)).add(edgeBreak.mul(0.13))).oneMinus()
      .mul(smoothstep(35, 51, abs(fWX)).oneMinus()).mul(grassBlend);
    albedo = mix(albedo, ovalSoilCol.mul(0.58), serviceRuts.mul(0.82));

    // Subtle desiccation cracks on sun-baked hardened dry clay
    const crkA = abs(noise2(p2.mul(5.8).add(vec2(nFine.mul(0.9), nCoarse.mul(1.1)))).sub(0.5));
    const crkB = abs(noise2(p2.mul(12.2).add(vec2(7.2, 3.8))).sub(0.5));
    const dryCracks = smoothstep(0.012, 0.052, min(crkA, crkB)).oneMinus().mul(bakedHardMask).mul(microClose).mul(wOval);
    albedo = albedo.mul(float(1.0).sub(dryCracks.mul(0.36)));

    // Subtle weathered lime-chalk Start/Finish stripe strictly inside the South racing lane (no oversized tiles!)
    const southStraight = smoothstep(24.5, 26.8, fWZ).mul(smoothstep(6.2, 7.6, abs(ovalOff)).oneMinus()).mul(float(1.0).sub(tarmacBlend));
    const sfBand = smoothstep(0.22, 0.36, abs(fWX)).oneMinus().mul(southStraight);
    const sfChalkWear = smoothstep(0.26, 0.74, nFine).mul(float(1.0).sub(liveTrackMask.mul(0.55))).mul(0.18);
    albedo = mix(albedo, vec3(0.74, 0.70, 0.62), sfBand.mul(sfChalkWear));

    // =========================================================================
    // T4A: PHYSICALLY BASED POROUS WET DARKENING (Lekner & Dorf 1988 / Sébastien Lagarde!)
    //   - Soil porosity 0.84 -> Munsell 10YR 5/3 light brown (Y=0.21) darkens smoothly to 10YR 2/2 rich dark brown (Y=0.052)!
    //   - Sand porosity 0.85 -> Pale warm tan (Y=0.29) darkens to compact ochre-brown (Y=0.11)!
    //   - Grass porosity 0.48 -> Natural olive-green darkens gently to deep rain-slick green!
    //   - Tarmac porosity 0.68 -> Matte charcoal (Y=0.105) darkens to wet dark asphalt (Y=0.036)!
    // =========================================================================
    const liveNearCut = smoothstep(0.010, 0.055, max(float(0.0), fNear.x.negate())).mul(softGate);
    const freshCutDamp = liveNearCut.mul(mix(float(0.44), float(0.82), cellMoist));
    const surfaceUV = vec2(fWX.sub(ARENA_X_MIN).div(ARENA_W_M), fWZ.negate().sub(ARENA_Y_MIN).div(ARENA_H_M));
    const pageUV = vec2(surfaceUV.x, clamp(surfaceUV.y, 0.5 / 192, 191.5 / 192).mul(192 / 396));
    const snowHere = mix(uWeatherSnow, texture(surface, pageUV.add(vec2(0, 192 / 396))).level(0).r, localSnow);
    const showerUV = vec2(clamp(surfaceUV.x.mul(24), 0.5, 23.5).div(384),
      clamp(surfaceUV.y.mul(12), 0.5, 11.5).add(384).div(396));
    const shower = texture(surface, showerUV).level(0);
    const rainHere = mix(uRainRate, shower.r.mul(1.3), uLocalRain);
    const wetDelta = shower.g.sub(uMeanWetting).mul(uLocalRain).mul(0.85);
    const wetHere = clamp(uWeatherWet.add(wetDelta), 0, 1);
    const effectiveMoist = clamp(
      max(cellMoist.add(wetDelta), max(wetHere.mul(float(0.74).add(nCoarse.mul(0.30))), freshCutDamp)),
      0.0,
      1.0,
    ).mul(float(1.0).sub(snowHere.mul(0.85)));

    const matPorosity = mix(
      mix(mix(float(0.90), float(0.84), sandBlend), float(0.50), grassBlend),
      float(0.70),
      tarmacBlend,
    );
    const wetDarkFrac = clamp(smoothstep(0.06, 0.86, effectiveMoist).mul(matPorosity), 0.0, 0.94);
    // Wave F4 (Iter 4): Deep chunky SnowRunner dark chocolate-espresso wet clay (`#2a180d`, NEVER flat grey-brown!)
    const porosityTint = mix(vec3(1.0, 1.0, 1.0), vec3(0.265, 0.192, 0.15), wetDarkFrac);
    const dryDustCrest = dryCrustMask.mul(smoothstep(0.46, 0.86, dH4).add(bermCrest.mul(0.58))).mul(wOval).mul(float(1.0).sub(tarmacBlend));
    albedo = albedo.mul(porosityTint).add(vec3(0.052, 0.038, 0.022).mul(clamp(dryDustCrest, 0.0, 1.0)));

    // Apply PersistTex 4-step sun-directed horizon self-shadowing + dappled cloud shadows (floor 0.68 keeps midday sunny!)
    const groundCloudShade = cloudUniforms
      ? mix(float(0.68), float(1.06), clamp(cloudDirect(p2, cloudUniforms), 0.0, 1.0))
      : float(1.0);
    // Dry grooves collect darker fines where the tread compresses the soil.
    const grooveAO = wheelCut
      .mul(detailFade).mul(wetDarkFrac.oneMinus());
    albedo = albedo.mul(rutHorizonTint).mul(groundCloudShade).mul(grooveAO.mul(0.19).oneMinus());

    // =========================================================================
    // Sample at the same cell centres as the tyres. Only fine relief can
    // poke through the waterline, never generate a pool on dry ground.
    const snowPuddleKill = smoothstep(0.15, 0.55, snowHere).oneMinus();
    const flatDrainMask = smoothstep(0.06, 0.16, macroSlope).oneMinus();
    const phase = texture(surface, pageUV).level(0);
    const shoreHeight = mix(soilH, dH4, float(0.27))
      .add(wetClodH.mul(wetClodGate).mul(0.31)).add(nFine.sub(0.5).mul(0.60));
    const clods = smoothstep(0.28, 0.76, shoreHeight).mul(0.006)
      .mul(tarmacBlend.oneMinus()).mul(smoothstep(0.028, 0.068, rutDepth).oneMinus());
    const poolDepth = max(float(0), phase.r.mul(0.06375).sub(clods));
    const liquidPool = smoothstep(0.002, 0.012, poolDepth).mul(snowPuddleKill);
    const iceSheet = smoothstep(0.0002, 0.0025, phase.g.mul(0.01275)).mul(snowPuddleKill);
    const standingPuddle = max(liquidPool, iceSheet);
    const shorelineMeniscus = smoothstep(0.0018, 0.010, poolDepth).mul(smoothstep(0.010, 0.028, poolDepth).oneMinus()).mul(snowPuddleKill);

    // 4-Tap Staggered Sébastien Lagarde Raindrop Ripple Normals (`Water Drop 2a/2b`!)
    const evalRippleLayer = (uvScale, speed, seedOff) => {
      const rUv = p2.mul(uvScale).add(seedOff);
      const rCell = floor(rUv);
      const rLoc = fract(rUv).sub(0.5);
      const rndA = hash21(rCell);
      const rndB = hash21(rCell.add(vec2(17.3, 31.7)));
      const ph = fract(uRainTime.mul(speed).add(rndA));
      const dl = rLoc.sub(vec2(rndA, rndB).sub(0.5).mul(0.46));
      const dist = length(dl);
      const ring = sin(dist.mul(28.0).sub(ph.mul(16.0)))
        .mul(smoothstep(0.04, 0.44, dist).oneMinus())
        .mul(float(1.0).sub(ph));
      return vec3(dl.x.div(dist.add(0.002)).mul(ring), dl.y.div(dist.add(0.002)).mul(ring), ring);
    };
    const ripplePair = Fn(() => {
      const a = vec3(0.0).toVar();
      const b = vec3(0.0).toVar();
      If(rainHere.greaterThan(0.001).and(liquidPool.greaterThan(0.0)), () => {
        a.assign(evalRippleLayer(2.15, 1.45, vec2(0.0, 0.0)));
        b.assign(evalRippleLayer(3.10, 1.75, vec2(11.3, 7.9)));
      });
      return vec3(a.xy.add(b.xy.mul(0.72)), max(a.z, b.z));
    })();
    const ripGrad = ripplePair.xy;
    const ripStr = liquidPool.mul(clamp(rainHere, 0.0, 1.0)).mul(0.40).mul(detailFade);

    // Physical Beer-Lambert optical thickness & DEEP DARK turbid umber-brown muddy puddle bed (NEVER pale grey/matte!)
    const NdotV = clamp(vDir.y, 0.05, 1.0);
    const pathLen = poolDepth.div(max(NdotV, float(0.14)));
    // Water absorbs red slowest & blue fastest; suspended dark clay silt keeps puddles deep, liquid dark umber-brown!
    const mudTrans = exp(vec3(-7.6, -13.8, -24.0).mul(pathLen));
    const clearTrans = exp(vec3(-1.2, -1.8, -2.6).mul(pathLen));
    const waterTrans = mix(mudTrans, clearTrans, tarmacBlend);
    const siltScatter = vec3(0.015, 0.010, 0.006).mul(rutHorizonTint).mul(groundCloudShade);
    const scatterAmt = float(1.0).sub(exp(pathLen.mul(-13.0))).mul(float(1.0).sub(tarmacBlend.mul(0.82)));
    const refractedFloor = mix(albedo.mul(waterTrans), siltScatter, scatterAmt);
    // Wet darkened meniscus collar hugging exposed clods around puddle edge
    albedo = albedo.mul(float(1.0).sub(shorelineMeniscus.mul(0.38)));
    albedo = mix(albedo, refractedFloor, liquidPool);
    albedo = mix(albedo, albedo.mul(vec3(0.54, 0.65, 0.72)).add(vec3(0.075, 0.105, 0.13).mul(nFine)),
      iceSheet.mul(liquidPool.oneMinus()));
    albedo = mix(albedo, vec3(0.84, 0.86, 0.88), snowHere.mul(float(0.65).add(nFine.mul(0.20))));

    // Physical Schlick Fresnel (`F0 = 0.026` water-air interface -> dark deep umber straight down, crisp mirror ahead!)
    const schlickFresnel = float(0.026).add(pow(max(float(1e-4), float(1.0).sub(NdotV)), 4.2).mul(0.974));

    // Analytical Puddle Mirror (live sky + warm 2600K sunset horizon band + pine-ridge silhouette + grandstand bulbs + #88/rivals!)
    const evalAnalyticalPuddleMirror = Fn(() => {
      const outRefl = vec3(0.0, 0.0, 0.0).toVar();
      // Wet tarmac rain film also reflects headlamps/floodlights at grazing angles (suppressed under snow!)
      const tarmacSheen = tarmacBlend.mul(smoothstep(0.32, 0.85, wetHere)).mul(0.65).mul(snowPuddleKill);
      const gate = max(standingPuddle, tarmacSheen).mul(uPuddleReflectorGain).mul(snowPuddleKill);
      If(gate.greaterThan(0.01), () => {
        const wRipX = sin(p2.x.mul(7.5).add(p2.y.mul(4.2)).add(uRainTime.mul(1.8))).mul(0.009).mul(detailFade);
        const wRipZ = cos(p2.x.mul(5.8).sub(p2.y.mul(8.1)).sub(uRainTime.mul(1.5))).mul(0.009).mul(detailFade);
        const puddleN = normalize(vec3(ripGrad.x.mul(ripStr).mul(0.30).add(wRipX), float(1.0), ripGrad.y.mul(ripStr).mul(0.30).add(wRipZ)));
        const R = normalize(vDir.negate().add(puddleN.mul(dot(puddleN, vDir).mul(2.0))));
        const rUp = clamp(R.y, 0.0, 1.0);

        // Live sky zenith-to-horizon gradient + rich golden-amber-copper sunset reflection (NEVER pale cool grey-white!)
        const sunDirN = normalize(activeSunDir);
        const sunsetLowT = smoothstep(0.04, 0.46, sunDirN.y).oneMinus().mul(smoothstep(-0.08, 0.03, sunDirN.y));
        const skyPow = pow(max(float(1e-4), float(1.0).sub(rUp)), 2.4);
        const skyBaseGain = mix(float(0.66), float(0.42), sunsetLowT);
        const skyBase = mix(uReflZenith, uReflHorizon, skyPow).mul(skyBaseGain);
        const horizonBand = smoothstep(0.04, 0.54, rUp).oneMinus();
        const rHoriz = vec2(R.x, R.z).div(max(float(1e-4), length(vec2(R.x, R.z))));
        const sHoriz = vec2(sunDirN.x, sunDirN.z).div(max(float(1e-4), length(vec2(sunDirN.x, sunDirN.z))));
        const sunAzAlign = pow(max(float(1e-4), clamp(dot(rHoriz, sHoriz), 0.0, 1.0)), 2.2);
        const warmSunsetBand = vec3(1.18, 0.60, 0.20).mul(horizonBand).mul(float(0.50).add(sunAzAlign.mul(0.92))).mul(sunsetLowT.mul(0.90).add(0.10));
        const rDotSun = clamp(dot(R, sunDirN), 0.0, 1.0);
        const sunBroadGlow = pow(max(float(1e-4), rDotSun), 4.0).mul(0.42);
        const sunSpecCore = pow(max(float(1e-4), rDotSun), 24.0).mul(0.55);
        const skyCol = skyBase.add(warmSunsetBand).add(uReflSunCol.mul(sunBroadGlow.add(sunSpecCore)))
          .mul(mix(float(0.62), float(1.00), groundCloudShade));

        // Crisp multi-harmonic dark pine-ridge treeline silhouette contrasting cleanly against luminous amber-gold sunset sky!
        const az = atan(R.z, R.x);
        const treeLineY = float(0.105)
          .add(sin(az.mul(7.0).add(0.8)).mul(0.044))
          .add(cos(az.mul(17.0).sub(1.1)).mul(0.028))
          .add(sin(az.mul(31.0).add(2.4)).mul(0.018));
        const aboveTrees = smoothstep(treeLineY.sub(0.022), treeLineY.add(0.036), rUp);
        const darkCanopy = mix(vec3(0.042, 0.032, 0.018), vec3(0.010, 0.013, 0.018), uReflDusk);
        const refl = mix(darkCanopy, skyCol, aboveTrees).toVar();

        // Subtle warm grandstand eave Edison string-bulb glints reflected right inside the carved wet ruts!
        If(abs(R.z).greaterThan(0.05), () => {
          const eaveZ = select(R.z.greaterThan(0.0), float(OVAL_TURN_R + 17.05), float(-(OVAL_TURN_R + 17.05)));
          const tEave = eaveZ.sub(positionWorld.z).div(R.z);
          const hitX = positionWorld.x.add(R.x.mul(tEave));
          const hitY = positionWorld.y.add(R.y.mul(tEave));
          const inSpanX = smoothstep(28.0, 32.5, abs(hitX)).oneMinus();
          const inBandY = smoothstep(0.12, 1.35, abs(hitY.sub(8.1))).oneMinus();
          const validHit = smoothstep(1.5, 4.5, tEave).mul(smoothstep(42.0, 76.0, tEave).oneMinus());
          const bulbWave = pow(max(float(1e-4), cos(hitX.mul(Math.PI / 1.1)).mul(0.5).add(0.5)), 24.0);
          const bulbGain = float(0.45).add(uReflDusk.mul(0.95)).add(sunsetLowT.mul(0.65));
          refl.addAssign(vec3(1.25, 0.78, 0.30).mul(bulbWave).mul(inSpanX).mul(inBandY).mul(validHit).mul(bulbGain).mul(0.92));
        });

        // Ray-OBB reflection of crimson Hero Car #88
        const oRel = positionWorld.sub(uHeroCenter);
        const oL = vec3(dot(oRel, uHeroFwd), oRel.y, dot(oRel, uHeroRight));
        const dL = vec3(dot(R, uHeroFwd), R.y, dot(R, uHeroRight));
        const invX = float(1.0).div(select(abs(dL.x).greaterThan(1e-4), dL.x, float(1e-4)));
        const invY = float(1.0).div(select(abs(dL.y).greaterThan(1e-4), dL.y, float(1e-4)));
        const invZ = float(1.0).div(select(abs(dL.z).greaterThan(1e-4), dL.z, float(1e-4)));
        const hx = float(2.14), hy = float(0.66), hz = float(0.95);
        const t1x = hx.negate().sub(oL.x).mul(invX), t2x = hx.sub(oL.x).mul(invX);
        const t1y = hy.negate().sub(oL.y).mul(invY), t2y = hy.sub(oL.y).mul(invY);
        const t1z = hz.negate().sub(oL.z).mul(invZ), t2z = hz.sub(oL.z).mul(invZ);
        const tMin = max(max(min(t1x, t2x), min(t1y, t2y)), min(t1z, t2z));
        const tMax = min(min(max(t1x, t2x), max(t1y, t2y)), max(t1z, t2z));
        const tEnter = max(float(0.05), tMin);
        const heroHit = smoothstep(0.0, 0.14, tMax.sub(tEnter)).mul(smoothstep(0.0, 14.0, tEnter).oneMinus());
        If(heroHit.greaterThan(0.01), () => {
          const hp = oL.add(dL.mul(tEnter));
          const isLowerArmor = smoothstep(-0.22, -0.06, hp.y).oneMinus();
          const isCabinGlass = smoothstep(0.18, 0.34, hp.y);
          const bodyLit = mix(float(0.92), float(0.60), uReflDusk);
          let carCol = uHeroCol.mul(bodyLit).add(skyCol.mul(0.18));
          carCol = mix(carCol, vec3(0.035, 0.038, 0.042), isLowerArmor.mul(0.86));
          carCol = mix(carCol, mix(vec3(0.05, 0.06, 0.09), skyCol.mul(0.40), float(0.35)), isCabinGlass.mul(0.80));
          refl.assign(mix(refl, carCol, heroHit.mul(0.86)));
        });

        // 2 nearest derby rivals
        const evalRivalRefl = (rPos, rCol) => {
          If(rPos.w.greaterThan(0.5), () => {
            const toR = rPos.xyz.sub(positionWorld);
            const proj = dot(toR, R);
            const perp2 = max(float(0.0), dot(toR, toR).sub(proj.mul(proj)));
            const hitR = smoothstep(1.35, 2.25, perp2).oneMinus().mul(smoothstep(0.1, 1.5, proj)).mul(smoothstep(2.0, 22.0, proj).oneMinus());
            refl.assign(mix(refl, rCol.mul(0.75).add(skyCol.mul(0.12)), hitR.mul(0.76)));
          });
        };
        evalRivalRefl(uRival0Pos, uRival0Col);
        evalRivalRefl(uRival1Pos, uRival1Col);

        // Anisotropic stretched headlamp, brake-lamp & floodlight reflection streaks on wet puddles & wet tarmac!
        const addLampPillar = (lampV4, tintRgb, sharpExp, broadExp, rangeScale, boost) => {
          If(lampV4.w.greaterThan(0.01), () => {
            const toL = lampV4.xyz.sub(positionWorld);
            const dL2 = dot(toL, toL);
            const dirL = toL.div(max(float(0.2), sqrt(dL2)));
            const rStretched = normalize(vec3(R.x, R.y.mul(0.68), R.z));
            const lStretched = normalize(vec3(dirL.x, dirL.y.mul(0.68), dirL.z));
            const al = clamp(dot(rStretched, lStretched), 0.0, 1.0);
            const core = pow(max(float(1e-4), al), float(sharpExp)).mul(2.5);
            const halo = pow(max(float(1e-4), al), float(broadExp)).mul(0.55);
            const atten = float(1.0).div(float(1.0).add(dL2.mul(rangeScale)));
            refl.addAssign(tintRgb.mul(core.add(halo)).mul(atten).mul(lampV4.w).mul(boost));
          });
        };
        addLampPillar(uLampL, vec3(1.0, 0.80, 0.44), 68.0, 12.0, 0.022, 1.55);
        addLampPillar(uLampR, vec3(1.0, 0.80, 0.44), 68.0, 12.0, 0.022, 1.55);
        addLampPillar(uTailL, vec3(1.0, 0.028, 0.01), 114.0, 28.0, 0.15, 2.55);
        addLampPillar(uTailR, vec3(1.0, 0.028, 0.01), 114.0, 28.0, 0.15, 2.55);
        If(abs(positionWorld.x).lessThan(14),()=>{
          addLampPillar(floorL,vec3(1,.49,.12),96,19,.11,2.35);
          addLampPillar(floorR,vec3(1,.49,.12),96,19,.11,2.35);
        });
        addLampPillar(uFlood0, vec3(1.0, 0.90, 0.72), 140.0, 18.0, 0.00045, 3.15);
        addLampPillar(uFlood1, vec3(1.0, 0.90, 0.72), 140.0, 18.0, 0.00045, 3.15);

        // `bottle-sea` Distance-Adaptive GGX Microfacet Sun Glitter on standing puddles & wet tarmac film (`0` new samplers!)
        const ggxAlpha = sqrt(float(0.0022).add(smoothstep(14.0, 220.0, camDist).mul(0.014)));
        const ggxH = normalize(vDir.add(sunDirN));
        const ggxNoH = clamp(dot(puddleN, ggxH), 0.0, 1.0);
        const ggxA2 = ggxAlpha.mul(ggxAlpha);
        const ggxDen = ggxNoH.mul(ggxNoH).mul(ggxA2.sub(1.0)).add(1.0);
        const ggxD = ggxA2.div(max(float(1e-5), ggxDen.mul(ggxDen).mul(Math.PI)));
        const ggxVdotH = clamp(dot(vDir, ggxH), 0.0, 1.0);
        const ggxFh = float(0.02).add(pow(max(float(1e-4), float(1.0).sub(ggxVdotH)), 5.0).mul(0.98));
        const puddleNoV = max(dot(puddleN, vDir), float(0.02));
        const ggxSunUp = smoothstep(0.0, 0.04, sunDirN.y).mul(rutDayGate);
        const ggxSpec = min(ggxD.mul(ggxFh).mul(0.22).div(max(puddleNoV.mul(0.75).add(0.25), float(0.1))), float(12.0));
        const ggxSunGlint = uReflSunCol.mul(ggxSpec).mul(ggxSunUp).mul(groundCloudShade);

        // Crisp Schlick-Fresnel-gated mirror reflection + distance-adaptive GGX liquid-gold sun glitter!
        const rutMirrorEase = mix(vec3(0.76, 0.72, 0.68), vec3(1.0, 1.0, 1.0), rutHorizonTint);
        const murkyTint = mix(vec3(0.94, 0.70, 0.44), vec3(0.90, 0.88, 0.90), max(uReflDusk, tarmacBlend));
        const mirrorGain = mix(float(0.20), float(0.60), standingPuddle);
        const mirrorRefl = refl.mul(murkyTint).mul(rutMirrorEase).mul(schlickFresnel).mul(gate).mul(mirrorGain);
        const puddleGlint = ggxSunGlint.mul(rutMirrorEase).mul(gate).mul(mix(float(0.32), float(1.0), standingPuddle));
        outRefl.assign(mirrorRefl.add(puddleGlint));
      });
      return outRefl;
    });

    // Subtle silica/quartz grit specular micro-glint on dry/damp clay at grazing low-sun angles (`nb_target_02`!)
    const sunNForGrit = normalize(activeSunDir);
    const halfVGrit = normalize(vDir.add(sunNForGrit));
    const ndhGrit = clamp(halfVGrit.y, 0.0, 1.0);
    const lowSunGritGate = smoothstep(0.02, 0.14, sunNForGrit.y).mul(smoothstep(0.18, 0.62, sunNForGrit.y).oneMinus());
    const gritSpark = smoothstep(0.84, 0.985, noise2(p2.mul(44.0).add(vec2(nFine.mul(3.1), nClod.mul(2.7)))))
      .mul(pow(max(float(1e-4), ndhGrit), 10.0))
      .mul(smoothstep(0.10, 0.55, float(1.0).sub(NdotV)))
      .mul(lowSunGritGate)
      .mul(dryCrustMask.mul(0.85).add(0.15))
      .mul(float(1.0).sub(standingPuddle))
      .mul(float(1.0).sub(grassBlend))
      .mul(float(1.0).sub(tarmacBlend))
      .mul(microClose)
      .mul(groundCloudShade);
    const gritGlint = uReflSunCol.mul(gritSpark).mul(0.24);

    const ripCrest = pow(max(float(1e-4), ripplePair.z), 2.0);
    const rippleGlint = vec3(0.06, 0.055, 0.045).mul(ripCrest).mul(liquidPool).mul(clamp(rainHere, 0.0, 1.0)).mul(detailFade);
    // Ground the chassis on uneven banks. The soft footprint follows the
    // vehicle axes and fades with clearance so jumps leave the track lit.
    if (ringIdx === 0) {
      const rel = positionWorld.sub(uHeroCenter);
      const side = abs(dot(rel, uHeroRight));
      const front = abs(dot(rel, uHeroFwd));
      const contact = smoothstep(0.69, 1.37, side).oneMinus()
        .mul(smoothstep(1.63, 2.68, front).oneMinus())
        .mul(smoothstep(0.92, 1.94, rel.y.negate()).oneMinus());
      albedo = albedo.mul(contact.mul(0.74).oneMinus());
    }
    // Contact shadows on the lee side of loose stones. Use the same
    // profile for colour and normal, so wet shorelines interrupt both.
    const chipNormal = dot(fineClod.xy, sunHorizNorm);
    const chipLight = fineClod.z.mul(0.86).add(chipNormal.mul(0.72).mul(rutDayGate));
    const gritMask = chips.mul(standingPuddle.oneMinus()).mul(snowHere.oneMinus());
    // Broken polished racing groove and lighter, loose shoulder fines.
    // All masks share the height and wear samples already used for normals.
    const exposedTrack = wOval.mul(grassBlend.oneMinus()).mul(tarmacBlend.oneMinus())
      .mul(standingPuddle.oneMinus()).mul(snowHere.oneMinus());
    const polishedClay = blueGroove.mul(exposedTrack).mul(stochMask.mul(.38).add(.62))
      .mul(clamp(wheelCut.mul(.78).add(preRutTrough).add(.32), 0, 1));
    const looseClay = cushionZone.mul(exposedTrack).mul(dryCrustMask)
      .mul(smoothstep(.29,.75,dH4)).mul(stochMask.mul(.62).add(.38));
    const patina = vec3(1).sub(vec3(.32,.235,.158).mul(polishedClay))
      .add(vec3(.23,.19,.14).mul(looseClay));
    m.colorNode = albedo.mul(patina).mul(chipLight.mul(gritMask).add(1));

    // -----------------------------------------------------------------------
    // COMBINED 4-SURFACE NORMAL + DIRECTIONAL KNOBBY V-CHEVRON LUG TEETH + RAIN RIPPLES!
    // -----------------------------------------------------------------------
    const soilAndRutN = normalize(soilN.add(vec3(rutNWorld.xy.mul(rutLanePresence).mul(cutStrength).mul(0.79), 0.0)));
    const landN = mix(mix(soilAndRutN, sandN, sandBlend), grassN, grassBlend);
    const pbrN = mix(landN, tarmacN, tarmacBlend);

    const puddleFlat = float(1.0).sub(standingPuddle.mul(0.96));
    // Dampen relief as the clay saturates and water fills the pores.
    const clayNormScale = mix(float(1.58), float(1.12), smoothstep(0.38, 0.82, effectiveMoist));
    const surfNormScale = mix(mix(clayNormScale, float(1.55), grassBlend), float(1.3), tarmacBlend);
    const nStrength = surfNormScale.mul(detailFade).mul(puddleFlat);

    // Directional V-Chevron Knobby Tread Relief aligned to exact wheel heading on BOTH rut floor & extruded walls!
    const nearDirXZ = vec2(fNear.z, fNear.w.negate());
    const nearDirLen = length(nearDirXZ);
    const safeNearDir = select(nearDirLen.greaterThan(0.08), nearDirXZ.div(max(float(0.08), nearDirLen)), tanXZ);
    const nearAlong = dot(p2, safeNearDir);
    const nearAcross = dot(p2, vec2(safeNearDir.y.negate(), safeNearDir.x));
    const nearVPhase = nearAlong.mul(34.0).add(abs(fract(nearAcross.mul(1.85)).sub(0.5)).mul(16.0));
    const nearLugRibs = sin(nearVPhase).mul(smoothstep(0.12, 0.85, cos(nearAcross.mul(24.0)).mul(0.5).add(0.5)).mul(0.55).add(0.45));
    const lugMaskActive = fNear.y.mul(softGate).mul(float(1.0).sub(grassBlend.mul(float(1.0).sub(turfTear))));
    const nearChevGrad = nearLugRibs.mul(1.26).mul(nClod.mul(0.8).add(0.6)).mul(lugMaskActive).mul(detailFade).mul(puddleFlat);

    // Sculpted knobby tire-tread indentations along pre-worn oval mud troughs (broad low-alias teeth, ZERO gravel sparkle!)
    const preLugPhase = alongOvalPre.mul(26.0).add(abs(fract(wOvalOff.mul(0.75)).sub(0.5)).mul(10.0));
    const preLugWave = sin(preLugPhase).mul(smoothstep(0.18, 0.64, float(1.0).sub(rutH)));
    const preLugGate = rutLanePresence.mul(smoothstep(14.0, 34.0, camDist).oneMinus()).mul(softGate).mul(float(1.0).sub(grassBlend)).mul(puddleFlat);
    const preLugGrad = preLugWave.mul(0.16).mul(preLugGate).mul(stochMask);

    const fBow = ringIdx === 0 ? evalBowWaveAt(fWX, fWZ) : { dhdx: float(0.0), dhdz: float(0.0) };
    // Pure-ALU dual-frequency gravel/pebble micro-relief on dry clay (strongly damped on wet mud -> NO white noise sparkle!)
    const pebbleWetDamp = float(1.0).sub(smoothstep(0.32, 0.76, effectiveMoist).mul(0.86));
    const pebbleGain = float(0.34).mul(pebbleWetDamp).mul(detailFade).mul(puddleFlat).mul(float(1.0).sub(tarmacBlend.mul(0.45))).mul(float(1.0).sub(grassBlend.mul(0.55)));
    const chipGain = pebbleGain.mul(0.46).add(gritMask.mul(0.48));
    const gritX = soilH.sub(0.5).mul(pebbleGain).add(fineClod.x.mul(chipGain));
    const gritZ = nClod.sub(0.5).mul(pebbleGain).add(fineClod.y.mul(chipGain));

    const detX = clamp(
      dhdx.negate().sub(fBow.dhdx).mul(softGate).mul(puddleFlat)
        .add(pbrN.x.mul(nStrength))
        .add(clodNx.add(wetClodNx).mul(puddleFlat))
        .add(safeNearDir.x.mul(nearChevGrad))
        .add(tanXZ.x.mul(preLugGrad))
        .add(gritX)
        .add(ripGrad.x.mul(ripStr)),
      -1.82,
      1.82,
    );
    const detZ = clamp(
      dhdz.negate().sub(fBow.dhdz).mul(softGate).mul(puddleFlat)
        .add(pbrN.y.mul(nStrength))
        .add(clodNz.add(wetClodNz).mul(puddleFlat))
        .add(safeNearDir.y.mul(nearChevGrad))
        .add(tanXZ.y.mul(preLugGrad))
        .add(gritZ)
        .add(ripGrad.y.mul(ripStr)),
      -1.82,
      1.82,
    );
    const surfNormalW = perturbWorldNormalRNM(detX.negate(), detZ);
    // NodeMaterial lighting expects view-space normals. Keep the world
    // normal for the analytic sun glint and project it only at this boundary.
    m.normalNode = TSL.transformNormalToView(surfNormalW);

    // -----------------------------------------------------------------------
    // PHYSICALLY CALIBRATED 4-SURFACE ROUGHNESS + SNOWRUNNER GLOSSY WET CLAY + SPECULAR AA
    // -----------------------------------------------------------------------
    const basePbrRough = mix(
      mix(mix(soilRough, sandNraS.b, sandBlend), grassNraS.b, grassBlend),
      tarmacNraS.b,
      tarmacBlend,
    );
    const wetTargetRough = mix(
      mix(mix(float(0.24), float(0.30), sandBlend), float(0.42), grassBlend),
      float(0.12),
      tarmacBlend,
    );
    // Steep 18.5-deg banked clay drains faster than flat bottom ruts, while wet extruded rims & lug walls glisten warmly (`0.22..0.34`)!
    const bankDrainRough = smoothstep(0.10, 0.28, macroSlope).mul(0.20).mul(float(1.0).sub(tarmacBlend));
    let rough = max(mix(basePbrRough, wetTargetRough, smoothstep(0.14, 0.84, effectiveMoist)), bankDrainRough.add(0.24).mul(smoothstep(0.10, 0.26, macroSlope)));
    // Wave F4 (Iter 4): Understated glistening dark chocolate mud (`0.22..0.34`) — never flat grey-brown or plastic!
    const wetClayFactor = smoothstep(0.32, 0.78, effectiveMoist)
      .mul(float(1.0).sub(grassBlend.mul(0.86)))
      .mul(float(1.0).sub(tarmacBlend))
      .mul(snowPuddleKill);
    const rimWallMask = clamp(
      smoothstep(0.005, 0.032, bermHeight)
        .add(smoothstep(0.006, 0.036, rutDepth))
        .add(lugMaskActive.mul(0.65))
        .add(rim.mul(0.68)).add(wheelCut.mul(0.46)),
      0.0,
      1.0,
    );
    const slickMudRough = mix(
      float(0.34),
      float(0.22),
      clamp(rimWallMask.mul(0.72).add(shorelineMeniscus.mul(0.65)).add(smoothstep(0.55, 0.92, effectiveMoist).mul(0.30)), 0.0, 1.0),
    );
    rough = mix(rough, slickMudRough, wetClayFactor);
    rough = mix(rough, max(float(.32), rough.mul(.78)), polishedClay.mul(dryCrustMask));
    rough = mix(rough, float(.93), looseClay.mul(.62));

    // `bottle-sea` Distance-Adaptive GGX Microfacet Sun Glitter on glistening wet mud rims & meniscus collars (`0` new samplers!)
    const mudRimN = normalize(mix(vec3(0.0, 1.0, 0.0), surfNormalW, float(0.68)));
    const mudGgxAlpha = sqrt(float(0.036).add(smoothstep(12.0, 160.0, camDist).mul(0.048)));
    const mudNoH = clamp(dot(mudRimN, halfVGrit), 0.0, 1.0);
    const mudA2 = mudGgxAlpha.mul(mudGgxAlpha);
    const mudDen = mudNoH.mul(mudNoH).mul(mudA2.sub(1.0)).add(1.0);
    const mudD = mudA2.div(max(float(1e-5), mudDen.mul(mudDen).mul(Math.PI)));
    const mudVdotH = clamp(dot(vDir, halfVGrit), 0.0, 1.0);
    const mudFh = float(0.025).add(pow(max(float(1e-4), float(1.0).sub(mudVdotH)), 5.0).mul(0.975));
    const mudRimGate = wetClayFactor
      .mul(clamp(rimWallMask.mul(0.68).add(shorelineMeniscus.mul(0.92)), 0.0, 1.0))
      .mul(float(1.0).sub(standingPuddle));
    const mudSunUp = smoothstep(0.0, 0.05, sunNForGrit.y).mul(rutDayGate);
    const mudGlintSpec = min(mudD.mul(mudFh).mul(0.16).div(max(NdotV.mul(0.75).add(0.25), float(0.1))), float(2.2));
    const mudRimGlint = uReflSunCol.mul(mudGlintSpec).mul(mudRimGate).mul(mudSunUp).mul(groundCloudShade).mul(fineShadow).mul(0.86);
    // Evaluate the broad diffuse footprint in the vertex stage. Detail and
    // contact shadow come from the same albedo as the unlit portion of the track.
    const pools = Fn(() => {
      const irradiance = float(0).toVar();
      If(uFlood0.w.greaterThan(0.001), () => {
        TSL.Loop(8, ({ i }) => {
          const site = uPools.element(i);
          const offset = positionWorld.xz.sub(site.xy);
          const along = dot(offset, site.zw);
          const r2 = dot(offset, offset).sub(along.mul(along).mul(0.58));
          irradiance.addAssign(smoothstep(0, 240, r2).oneMinus());
        });
      });
      return irradiance.mul(uFlood0.w);
    });
    // A hood over each low guide light clips the spill behind its lens.
    const apron = lamp => {
      const d=lamp.xyz.sub(positionWorld);
      const width=clamp(d.x.mul(.61).add(.55),.55,2.8);
      return smoothstep(-.1,.5,d.x).mul(smoothstep(.08,1,abs(d.z).div(width)).oneMinus())
        .mul(smoothstep(1,6,d.x).oneMinus()).mul(lamp.w).div(dot(d,d).add(.42));
    };
    const amber=TSL.varying(apron(floorL).add(apron(floorR))).mul(vec3(4.8,2.15,.55));
    const fill = TSL.varying(pools()).mul(vec3(.74,.69,.619)).add(amber).mul(albedo);
    let trackLight = evalAnalyticalPuddleMirror().add(rippleGlint).add(gritGlint).add(mudRimGlint).add(fill);
    if (ringIdx === 0) {
      // Diffuse rear light on the water film between puddles. Keep it local
      // to the lenses, and let grit and the displaced surface break it up.
      const delta = positionWorld.sub(uHeroCenter);
      const behind = dot(delta, uHeroFwd).negate().sub(1.98);
      const across = abs(dot(delta, uHeroRight)).sub(0.70);
      const falloff = behind.mul(behind).mul(0.14).add(across.mul(across).mul(2.8));
      const footprint = smoothstep(-0.24, 0.38, behind).mul(smoothstep(0, 1, falloff).oneMinus())
        .mul(smoothstep(0.88, 1.94, abs(delta.y)).oneMinus());
      const film = max(standingPuddle, wetClayFactor.mul(0.64))
        .mul(clamp(surfNormalW.x.mul(2.6).add(nFine).add(0.26), 0.07, 1.2));
      trackLight = trackLight.add(vec3(0.78, 0.008, 0.002).mul(footprint).mul(film).mul(uTailL.w));
    }
    m.emissiveNode = trackLight;
    // Mud carry-out on tarmac adds rough matte dirt texture on glossy wet asphalt
    rough = mix(rough, float(0.72), tarmacMudCarry.mul(0.68));
    // Puddle meniscus rim glisten + mirror-smooth standing muddy water (`0.032` roughness!)
    rough = mix(rough, float(0.16), shorelineMeniscus.mul(0.72));
    rough = mix(rough, mix(float(0.032), float(0.145), iceSheet.mul(liquidPool.oneMinus())), standingPuddle);
    rough = mix(rough, float(0.82), snowHere.mul(0.72));

    // Kaplanyan/Hill Screen-Space Specular AA (kills distant micro-glint fireflies while preserving close wet-mud gloss!)
    const specAaFloor = smoothstep(26.0, 74.0, camDist).mul(0.22).mul(float(1.0).sub(standingPuddle.mul(0.92)));
    let roughWithAa = max(rough, specAaFloor);
    if (typeof dFdx === 'function' && typeof dFdy === 'function') {
      const dxN = dFdx(detX);
      const dyN = dFdy(detX);
      const dzX = dFdx(detZ);
      const dzY = dFdy(detZ);
      const nVar = min(float(0.16), dxN.mul(dxN).add(dyN.mul(dyN)).add(dzX.mul(dzX)).add(dzY.mul(dzY)).mul(0.20));
      const aaSuppress = float(1.0).sub(max(standingPuddle.mul(0.94), wetClayFactor.mul(0.48)));
      roughWithAa = sqrt(max(float(1e-4), roughWithAa.mul(roughWithAa).add(nVar.mul(aaSuppress))));
    }
    m.roughnessNode = clamp(roughWithAa, 0.032, 1.0);
    const landSpecInt = mix(
      mix(float(0.090), float(0.26), smoothstep(0.28, 0.80, effectiveMoist).mul(flatDrainMask.mul(0.72).add(0.28))),
      float(0.05),
      grassBlend.mul(float(1.0).sub(turfTear)),
    );
    const tarmacSpecInt = mix(float(0.26), float(0.64), smoothstep(0.24, 0.82, effectiveMoist));
    // Water IOR 1.333 => crisp wet Fresnel specular without overcast IBL bleaching our amber sunset puddle mirrors!
    m.specularIntensityNode = mix(mix(landSpecInt, tarmacSpecInt, tarmacBlend), float(0.46), standingPuddle);
    // Opaque FP16 scene colour stores puddle coverage above alpha 1.
    // The normal alpha range stays available for foliage and particles.
    // The display pass always writes opaque alpha.
    const waterMask = standingPuddle.mul(smoothstep(22, 42, camDist).oneMinus());
    m.outputNode = vec4(TSL.output.rgb, waterMask.add(1));
    return m;
  }

  const nearMat = buildSpeedwayMaterial(0);
  const midMat = buildSpeedwayMaterial(1);
  const mat = buildSpeedwayMaterial(2);

  const mesh = new T.Mesh(rawGeom, mat);
  mesh.name = 'PLACERVILLE_TERRAFORM_ARENA';
  mesh.receiveShadow = true;
  mesh.castShadow = false;

  const midMesh = new T.Mesh(midGeom, midMat);
  midMesh.name = 'PLACERVILLE_MID_CDLOD_RING';
  midMesh.receiveShadow = true;
  midMesh.castShadow = false;
  midMesh.frustumCulled = false;

  const nearMesh = new T.Mesh(nearGeom, nearMat);
  nearMesh.name = 'PLACERVILLE_NEAR_CLIPMAP_PATCH';
  nearMesh.receiveShadow = true;
  nearMesh.castShadow = false;
  nearMesh.frustumCulled = false;

  // Resolve the detailed patch first so depth can reject hidden ring fragments.
  nearMesh.renderOrder = -3;
  midMesh.renderOrder = -2;
  mesh.renderOrder = -1;

  const group = new T.Group();
  group.name = 'SOFT_TERRAIN_PROVE_GROUP';
  group.add(mesh);
  group.add(midMesh);
  group.add(nearMesh);
  scene.add(group);

  let initialized = false;
  let lastResetGen = -1;
  let activeComputeSteps = 0;
  let relaxFrameParity = 0;
  let hydroStepTick = 0;
  let lastPersistTiles = 0;
  let lastMacroTiles = 0;
  const lastWheelXY = new Array(MAX_STAMP_WHEELS).fill(null);

  function updateNearWindowCenter(carBx, carBy) {
    // Snap Ring 0 to 0.50 m and Ring 1 to 1.0 m in Three.js XZ (permanent heightfield NEVER shifts or erases!)
    uNearPatchX.value = Math.round(carBx * 2.0) * 0.5;
    uNearPatchZ.value = Math.round(-carBy * 2.0) * 0.5;
    uMidPatchX.value = Math.round(carBx);
    uMidPatchZ.value = Math.round(-carBy);
  }

  const contact = {};
  function step(softTelemetry, derbyRivals = null, rivalStride = 16, opts = {}) {
    const allowStamp = opts?.allowStamp !== false;
    const frameBatch = [];
    if (!initialized) {
      frameBatch.push(computeClear, computePersistClear);
      initialized = true;
    }

    const resetGen = softTelemetry && softTelemetry.length >= 42 ? Math.round(softTelemetry[40] || 0) : lastResetGen;
    if (lastResetGen >= 0 && resetGen !== lastResetGen) {
      frameBatch.push(computeClear, computePersistClear);
      activeComputeSteps = 0;
      lastWheelXY.fill(null);
    }
    if (resetGen >= 0) lastResetGen = resetGen;

    if (softTelemetry && softTelemetry.length >= 40) {
      let sx = 0, sy = 0, nW = 0;
      for (let i = 0; i < 4; i++) {
        const b = i * 10;
        const wx = softTelemetry[b];
        const wy = softTelemetry[b + 1];
        if (Number.isFinite(wx) && Number.isFinite(wy) && (wx !== 0 || wy !== 0)) {
          sx += wx;
          sy += wy;
          nW++;
        }
      }
      if (nW > 0) updateNearWindowCenter(sx / nW, sy / nW);
    }

    let stampIdx = 0;
    let pTileCount = 0;
    let mTileCount = 0;
    const markActiveBox = (x0, y0, x1, y1, pad = 0.72) => {
      const minX = Math.min(x0, x1) - pad;
      const maxX = Math.max(x0, x1) + pad;
      const minY = Math.min(y0, y1) - pad;
      const maxY = Math.max(y0, y1) + pad;

      const pt0x = Math.max(0, Math.min(PERSIST_TILES_X - 1, Math.floor((minX - ARENA_X_MIN) / (PERSIST_CELL_M * PERSIST_TILE_SIZE))));
      const pt1x = Math.max(0, Math.min(PERSIST_TILES_X - 1, Math.floor((maxX - ARENA_X_MIN) / (PERSIST_CELL_M * PERSIST_TILE_SIZE))));
      const pt0y = Math.max(0, Math.min(PERSIST_TILES_Y - 1, Math.floor((minY - ARENA_Y_MIN) / (PERSIST_CELL_M * PERSIST_TILE_SIZE))));
      const pt1y = Math.max(0, Math.min(PERSIST_TILES_Y - 1, Math.floor((maxY - ARENA_Y_MIN) / (PERSIST_CELL_M * PERSIST_TILE_SIZE))));
      for (let ty = pt0y; ty <= pt1y; ty++) {
        for (let tx = pt0x; tx <= pt1x; tx++) {
          const flat = ty * PERSIST_TILES_X + tx;
          if (!persistTileSeen[flat] && pTileCount < MAX_PERSIST_TILES) {
            persistTileSeen[flat] = 1;
            persistTileUsed[pTileCount] = flat;
            persistTileArr[pTileCount].set(tx, ty, 0, 0);
            pTileCount++;
          }
        }
      }

      const mt0x = Math.max(0, Math.min(MACRO_TILES_X - 1, Math.floor((minX - ARENA_X_MIN) / (CELL_M * MACRO_TILE_SIZE))));
      const mt1x = Math.max(0, Math.min(MACRO_TILES_X - 1, Math.floor((maxX - ARENA_X_MIN) / (CELL_M * MACRO_TILE_SIZE))));
      const mt0y = Math.max(0, Math.min(MACRO_TILES_Y - 1, Math.floor((minY - ARENA_Y_MIN) / (CELL_M * MACRO_TILE_SIZE))));
      const mt1y = Math.max(0, Math.min(MACRO_TILES_Y - 1, Math.floor((maxY - ARENA_Y_MIN) / (CELL_M * MACRO_TILE_SIZE))));
      for (let ty = mt0y; ty <= mt1y; ty++) {
        for (let tx = mt0x; tx <= mt1x; tx++) {
          const flat = ty * MACRO_TILES_X + tx;
          if (!macroTileSeen[flat] && mTileCount < MAX_MACRO_TILES) {
            macroTileSeen[flat] = 1;
            macroTileUsed[mTileCount] = flat;
            macroTileArr[mTileCount].set(tx, ty, 0, 0);
            mTileCount++;
          }
        }
      }
    };

    if (!allowStamp) {
      lastWheelXY.fill(null);
      uStampCount.value = 0;
      uPersistTileCount.value = 0;
      uMacroTileCount.value = 0;
      uHullGougeB.value.w = 0.0;
      for (let i = 0; i < 4; i++) bowPosArr[i].w = 0.0;
      if (frameBatch.length > 0) renderer.compute(frameBatch);
      return;
    }

    const hasExtended = softTelemetry && softTelemetry.length >= 54;
    const hasFull64 = softTelemetry && softTelemetry.length >= 64;

    // 1) Player 4 wheels — ALL 4 SURFACES enabled (`code >= 0`! Fixes the old `code >= 2` grass skip!)
    if (softTelemetry && softTelemetry.length >= 42) {
      for (let i = 0; i < 4; i++) {
        const b = i * 10;
        const wx = softTelemetry[b];
        const wy = softTelemetry[b + 1];
        const fx = softTelemetry[b + 2];
        const fy = softTelemetry[b + 3];
        const loadN = softTelemetry[b + 4];
        const slipRatio = softTelemetry[b + 5];
        const sinkM = softTelemetry[b + 6];
        const bermVol = softTelemetry[b + 7];
        const code = softTelemetry[b + 9];
        const latSlip = hasExtended ? (softTelemetry[42 + i] || 0.0) : 0.0;
        const mudPack = hasFull64 ? (softTelemetry[54 + i] || 0.0) : 0.0;
        const turfTear = hasFull64 ? (softTelemetry[58 + i] || 0.0) : 0.0;

        if (loadN > 80 && (wx !== 0 || wy !== 0)) {
          const prev = lastWheelXY[i];
          const segDist = prev ? Math.hypot(wx - prev[0], wy - prev[1]) : 0.0;
          lastWheelXY[i] = [wx, wy];
          const moving = prev !== null && segDist > 0.015 && segDist < 4.5;
          const spinning = Math.abs(slipRatio) > 0.14 || Math.abs(latSlip) > 0.25;
          const spdGate = Math.max(0.0, Math.min(1.0, (segDist / 0.08) + (spinning ? 0.55 : 0.0)));
          if (code >= 1) {
            bowPosArr[i].set(wx, wy, Math.max(0.025, Math.min(0.20, sinkM + 0.024)), spdGate);
            bowDirArr[i].set(fx, fy, latSlip, spdGate);
          } else {
            bowPosArr[i].w = 0.0;
          }
          if (!moving && !spinning) continue;
          if (moving) wheelPrevArr[stampIdx].set(prev[0], prev[1], 1.0, latSlip);
          else wheelPrevArr[stampIdx].set(wx, wy, 0.0, latSlip);
          wheelPoseArr[stampIdx].set(wx, wy, fx, fy);
          const slipNorm = Math.max(0.0, Math.min(1.0, (Math.abs(slipRatio) - 0.12) / 0.55));
          const rubberSkid = code < 0.5
            ? Math.max(0.0, Math.min(1.0, (Math.max(Math.abs(slipRatio), Math.abs(latSlip) * 0.85) - 0.16) / 0.45))
            : 0.0;
          const targetSink = code < 0.5 ? 0.0 : Math.max(0.0, Math.min(0.22, sinkM * (1.0 + slipNorm * 0.25)));
          const bermAdd = code < 0.5 ? 0.0 : (bermVol > 1e-6 ? Math.min(0.065, bermVol * 145.0) : 0.0);
          wheelDynArr[stampIdx].set(targetSink, bermAdd, slipNorm, 1.0);
          wheelMetaArr[stampIdx].set(mudPack, turfTear, code, rubberSkid);
          markActiveBox(wx, wy, moving ? prev[0] : wx, moving ? prev[1] : wy, 0.78);
          stampIdx++;
        } else {
          lastWheelXY[i] = null;
          bowPosArr[i].w = 0.0;
        }
      }
    }

    // 1b) Active Hull / Belly / Bumper Crash Gouge (`hullPrints` NOW LIVE via 64-float ABI!)
    let hullActive = false;
    if (hasExtended && softTelemetry[53] > 0.5) {
      const gx = softTelemetry[46];
      const gy = softTelemetry[47];
      const hfx = softTelemetry[48];
      const hfy = softTelemetry[49];
      const hl = softTelemetry[50];
      const hw = softTelemetry[51];
      const hDepth = softTelemetry[52];
      uHullGougeA.value.set(gx, gy, hfx, hfy);
      uHullGougeB.value.set(hl, hw, hDepth, 1.0);
      markActiveBox(gx, gy, gx, gy, Math.max(hl, hw) + 0.65);
      hullActive = true;
    } else {
      uHullGougeB.value.w = 0.0;
    }

    // 2) All 6 rival derby cars stamp permanent left & right tracks across the full 192×96 m arena!
    if (derbyRivals && derbyRivals.length >= rivalStride) {
      const nRivals = Math.min(6, Math.floor(derbyRivals.length / rivalStride));
      for (let ri = 0; ri < nRivals && stampIdx + 1 < MAX_STAMP_WHEELS; ri++) {
        const b = ri * rivalStride;
        const rx = derbyRivals[b];
        const ry = derbyRivals[b + 1];
        const yaw = derbyRivals[b + 3];
        const rvx = derbyRivals[b + 6] || 0;
        const rvy = derbyRivals[b + 7] || 0;
        const spd = Math.hypot(rvx, rvy);
        const wrecked = derbyRivals[b + 11] > 0.5;
        const cx = Math.cos(yaw), sy = Math.sin(yaw);
        if (!wrecked && spd > 0.6 && ovalSignedOffset(rx, ry) <= OVAL_BARRIER_OFFSET) {
          for (let side = 0; side < 2; side++) {
            const slot = 4 + ri * 2 + side;
            const {x:wx, y:wy, pressure, scrub, surface} =
              rearContact(contact, derbyRivals, rivalStride, ri, side);
            const code = uWeatherSnow.value > .45 && surface !== 0 ? 6 : surface;
            const prev = lastWheelXY[slot];
            const segDist = prev ? Math.hypot(wx - prev[0], wy - prev[1]) : 99;
            const hasPrev = Boolean(prev && segDist < 4.5);
            if (hasPrev) wheelPrevArr[stampIdx].set(prev[0], prev[1], 1.0, 0.0);
            else wheelPrevArr[stampIdx].set(wx, wy, 0.0, 0.0);
            lastWheelXY[slot] = [wx, wy];
            wheelPoseArr[stampIdx].set(wx, wy, cx, sy);
            const sink = code === 0 ? 0 : Math.min(.106, (.029 + .048*scrub) * pressure);
            wheelDynArr[stampIdx].set(sink, sink*.28, scrub, 1);
            wheelMetaArr[stampIdx].set(code === 4 ? .69 : .12, .18+.65*scrub, code, scrub);
            markActiveBox(wx, wy, hasPrev ? prev[0] : wx, hasPrev ? prev[1] : wy, 0.72);
            stampIdx++;
          }
        } else {
          lastWheelXY[4 + ri * 2] = null;
          lastWheelXY[4 + ri * 2 + 1] = null;
        }
      }
    }

    for (let k = 0; k < pTileCount; k++) persistTileSeen[persistTileUsed[k]] = 0;
    for (let k = 0; k < mTileCount; k++) macroTileSeen[macroTileUsed[k]] = 0;

    uStampCount.value = stampIdx;
    uPersistTileCount.value = pTileCount;
    uMacroTileCount.value = mTileCount;
    lastPersistTiles = pTileCount;
    lastMacroTiles = mTileCount;

    if (stampIdx > 0 || hullActive) {
      activeComputeSteps = 4;
      if (pTileCount > 0) frameBatch.push(computePersistStamp);
      if (mTileCount > 0) frameBatch.push(computeStamp);
      relaxFrameParity = (relaxFrameParity + 1) & 3;
      if (relaxFrameParity === 0) {
        frameBatch.push(computePouliquenAtoB, computePouliquenBtoA);
      }
    } else if (activeComputeSteps > 0) {
      relaxFrameParity = (relaxFrameParity + 1) & 3;
      if (relaxFrameParity === 0) {
        frameBatch.push(computePouliquenAtoB, computePouliquenBtoA);
        activeComputeSteps--;
      }
    }

    const hydroMask = (stampIdx === 0 && !hullActive && uRainRate.value < 0.01) ? 31 : 7;
    hydroStepTick = (hydroStepTick + 1) & hydroMask;
    let hydroRestoreDt = null;
    if (hydroStepTick === 0) {
      hydroRestoreDt = uHydroDt.value;
      // 2 ping-pong half-steps A->B->A at dt * 0.5 (100% race-free, exact 1.0x time step!)
      uHydroDt.value = Math.min(0.6, (hydroRestoreDt || 0.016) * (hydroMask + 1)) * 0.5;
      frameBatch.push(computeHydroAtoB, computeHydroBtoA);
    }
    if (frameBatch.length > 0) {
      renderer.compute(frameBatch);
    }
    if (hydroRestoreDt !== null) uHydroDt.value = hydroRestoreDt;
  }

  function clearWheelHistory() {
    lastWheelXY.fill(null);
  }

  function reset() {
    if (initialized) {
      renderer.compute([computeClear, computePersistClear]);
    }
    activeComputeSteps = 0;
    lastWheelXY.fill(null);
  }

  function prewarm() {
    uStampCount.value = 0;
    uHullGougeB.value.w = 0.0;
    uPersistTileCount.value = 1;
    uMacroTileCount.value = 1;
    persistTileArr[0].set(0, 0, 0, 0);
    macroTileArr[0].set(0, 0, 0, 0);
    renderer.compute([
      computeClear,
      computePersistClear,
      computePersistStamp,
      computeStamp,
      computePouliquenAtoB,
      computePouliquenBtoA,
      computeHydroAtoB,
      computeHydroBtoA,
      computeHydroPreset,
      computeClear,
    ]);
    uPersistTileCount.value = 0;
    uMacroTileCount.value = 0;
    initialized = true;
    activeComputeSteps = 0;
  }

  let currentSoilMoisture = 0.28;
  let soilPresetLock = false;

  function setWeather(wetness = 0, snowCover = 0, rainIntensity = 0, dtSec = 0.016, atmo = null) {
    const dt = Math.min(0.05, Math.max(0.001, dtSec || 0.016));
    uWeatherWet.value = wetness;
    uWeatherSnow.value = snowCover;
    const rain = Math.max(0, Math.min(1.5, rainIntensity || 0));
    uRainRate.value = rain;
    uRainTime.value += dt;
    uHydroDt.value = dt;
    uRainInflow.value = rain * 0.16;

    const elevDeg = Number.isFinite(atmo?.elevDeg) ? Math.max(0, atmo.elevDeg) : 12.0;
    const wind = Number.isFinite(atmo?.windStrength) ? atmo.windStrength : 0.75;
    const seasonTempMul = atmo?.season === 'summer' ? 1.40 : atmo?.season === 'winter' ? 0.50 : 0.90;
    const sunDryMul = 0.35 + Math.min(1.0, elevDeg / 40.0) * 1.45;
    const evap = rain > 0.05 ? 0.0002 : (0.0018 * sunDryMul * seasonTempMul * (0.75 + wind * 0.45));
    uEvapRate.value = evap;

    if (!soilPresetLock) {
      // T4A Fix: Clear weather truly dries down to light warm brown (`0.06..0.18`), rain saturates up to `0.95`!
      const naturalEq = rain > 0.05
        ? Math.max(0.76, Math.min(0.96, 0.72 + wetness * 0.25))
        : Math.max(0.06, Math.min(0.88, wetness * 0.88 + (1.0 - Math.min(1.0, elevDeg / 26.0)) * 0.14));
      uSoilHumidityTarget.value = naturalEq;
      currentSoilMoisture = currentSoilMoisture + (naturalEq - currentSoilMoisture) * Math.min(1.0, dt * (rain > 0.05 ? 0.40 : 0.035));
    }
  }

  function unlockSoilMoisture() {
    soilPresetLock = false;
    return currentSoilMoisture;
  }

  function setSoilMoisture(modeOrVal = 'damp') {
    if (modeOrVal === null || modeOrVal === undefined) {
      return unlockSoilMoisture();
    }
    let target = 0.28;
    if (typeof modeOrVal === 'string') {
      const s = modeOrVal.trim().toLowerCase();
      if (s === 'dry' || s === 'baked') target = 0.07;
      else if (s === 'damp' || s === 'mixed' || s === 'watered') target = 0.36;
      else if (s === 'wet' || s === 'muddy' || s === 'puddles') target = 0.74;
      else if (s === 'soaked' || s === 'rain' || s === 'storm') target = 0.94;
      else if (s === 'auto' || s === 'unlock') {
        return unlockSoilMoisture();
      } else {
        const parsed = Number(s);
        if (Number.isFinite(parsed)) target = Math.max(0.02, Math.min(0.96, parsed));
      }
    } else if (Number.isFinite(Number(modeOrVal))) {
      target = Math.max(0.02, Math.min(0.96, Number(modeOrVal)));
    }
    soilPresetLock = true;
    currentSoilMoisture = target;
    uSoilMoistureInit.value = target;
    uSoilHumidityTarget.value = target;
    uSoilPresetTarget.value = target;
    if (initialized) {
      renderer.compute(computeHydroPreset);
    }
    return target;
  }

  function setPuddleReflectorGain(gain = 0.92) {
    uPuddleReflectorGain.value = Math.max(0, Math.min(1.5, Number(gain) || 0));
  }

  function setPuddleSceneReflectors({
    zenith = null,
    horizon = null,
    sunColor = null,
    dusk = 0,
    heroCenter = null,
    heroYaw = 0,
    heroHex = 0x6e1018,
    headlampsOn = 0,
    tailBrake = 0,
    floorLights = null, projectors = null,
    floodAnchors = null,
    floodIntensity = 0,
    rivals = null,
  } = {}) {
    if (zenith) uReflZenith.value.setRGB(zenith[0], zenith[1], zenith[2]);
    if (horizon) uReflHorizon.value.setRGB(horizon[0], horizon[1], horizon[2]);
    if (sunColor) uReflSunCol.value.setRGB(sunColor[0], sunColor[1], sunColor[2]);
    uReflDusk.value = Math.max(0, Math.min(1, dusk || 0));
    if (heroCenter) {
      const fx = Math.cos(heroYaw);
      const fz = -Math.sin(heroYaw);
      const rx = -fz;
      const rz = fx;
      const cy = (heroCenter.y ?? 0) + 0.68;
      uHeroCenter.value.set(heroCenter.x, cy, heroCenter.z);
      uHeroFwd.value.set(fx, 0, fz);
      uHeroRight.value.set(rx, 0, rz);
      uHeroCol.value.setHex(heroHex || 0x6e1018);
      uLampL.value.set(heroCenter.x + fx * 1.98 - rx * 0.62, cy + 0.04, heroCenter.z + fz * 1.98 - rz * 0.62, Math.max(0, headlampsOn || 0));
      uLampR.value.set(heroCenter.x + fx * 1.98 + rx * 0.62, cy + 0.04, heroCenter.z + fz * 1.98 + rz * 0.62, Math.max(0, headlampsOn || 0));
      uTailL.value.set(heroCenter.x - fx * 1.98 - rx * 0.70, cy, heroCenter.z - fz * 1.98 - rz * 0.70, tailBrake);
      uTailR.value.set(heroCenter.x - fx * 1.98 + rx * 0.70, cy, heroCenter.z - fz * 1.98 + rz * 0.70, tailBrake);
    }
    if (projectors && heroCenter) {
      for(let i=0;i<2;i++){
        const lamp=projectors[i]?.source, image=i===0?uLampL.value:uLampR.value;
        if(!lamp?.userData.projector || lamp.intensity<=0){ image.w=0; continue; }
        if(image.w>0) {
          lamp.updateWorldMatrix(true,false);
          const e=lamp.matrixWorld.elements;
          image.set(e[12],e[13],e[14],image.w);
        }
      }
    }
    if(floorLights?.length===2){
      const l=floorLights[0],r=floorLights[1];
      floorL.value.set(l.x,l.y,l.z,floodIntensity/2.35);
      floorR.value.set(r.x,r.y,r.z,floodIntensity/2.35);
    }
    if (Array.isArray(floodAnchors) && floodAnchors.length > 0 && heroCenter) {
      if (poolLayout !== floodAnchors) {
        poolLayout = floodAnchors;
        poolSites.forEach((site, i) => {
          const light = floodAnchors[i];
          if (light) site.set(light.aimX, light.aimZ, (light.aimX - light.x) / 14, (light.aimZ - light.z) / 14);
          else site.set(1e4, 1e4, 0, 0);
        });
      }
      let b0 = -1, d0 = Infinity, b1 = -1, d1 = Infinity;
      for (let i = 0; i < floodAnchors.length; i++) {
        const a = floodAnchors[i];
        const d2 = (a.x - heroCenter.x) ** 2 + (a.z - heroCenter.z) ** 2;
        if (d2 < d0) { d1 = d0; b1 = b0; d0 = d2; b0 = i; }
        else if (d2 < d1) { d1 = d2; b1 = i; }
      }
      if (b0 >= 0) { const a = floodAnchors[b0]; uFlood0.value.set(a.x, a.y, a.z, Math.max(0, floodIntensity || 0)); }
      if (b1 >= 0) { const a = floodAnchors[b1]; uFlood1.value.set(a.x, a.y, a.z, Math.max(0, floodIntensity || 0)); }
    }
    if (Array.isArray(rivals) && rivals.length > 0 && heroCenter) {
      let r0 = null, rd0 = Infinity, r1 = null, rd1 = Infinity;
      for (let i = 0; i < rivals.length; i++) {
        const rv = rivals[i];
        const d2 = (rv.x - heroCenter.x) ** 2 + (rv.z - heroCenter.z) ** 2;
        if (d2 < rd0) { rd1 = rd0; r1 = r0; rd0 = d2; r0 = rv; }
        else if (d2 < rd1) { rd1 = d2; r1 = rv; }
      }
      if (r0) { uRival0Pos.value.set(r0.x, (r0.y ?? heroCenter.y) + 0.68, r0.z, 1.0); if (r0.hex != null) uRival0Col.value.setHex(r0.hex); }
      else uRival0Pos.value.w = 0.0;
      if (r1) { uRival1Pos.value.set(r1.x, (r1.y ?? heroCenter.y) + 0.68, r1.z, 1.0); if (r1.hex != null) uRival1Col.value.setHex(r1.hex); }
      else uRival1Pos.value.w = 0.0;
    } else {
      uRival0Pos.value.w = 0.0;
      uRival1Pos.value.w = 0.0;
    }
  }

  function sampleTurfTear(worldXZ) {
    const p = samplePersist(worldXZ.x, worldXZ.y);
    return clamp(max(p.y, max(float(0.0), p.x.negate()).mul(8.5)), 0.0, 1.0);
  }

  function sampleGroundHeight(wx, wz) {
    return sampleGeomVertex(wx, wz).x.add(samplePersist(wx, wz).x).add(sampleMacroHydro(wx, wz).x.mul(0.32));
  }

  function setLapWear(wear01 = 0) {
    uLapWear.value = Math.max(0, Math.min(1, Number(wear01) || 0));
  }

  return {
    group,
    mesh,
    midMesh,
    nearMesh,
    persistTex,
    macroHydroTex,
    setSurface,
    surfaceStats,
    hasPools: () => pools,
    snowAt(x, y) {
      const col = Math.floor((x - ARENA_X_MIN) * 2), row = Math.floor((y - ARENA_Y_MIN) * 2);
      if (!localSnow.value || col < 0 || row < 0 || col >= 384 || row >= 192) return uWeatherSnow.value;
      return surface.image.data[pageBytes + 2 * (row * 384 + col)] / 255;
    },
    iceAt(x, y) {
      const col = Math.floor((x - ARENA_X_MIN) * 2), row = Math.floor((y - ARENA_Y_MIN) * 2);
      if (col < 0 || row < 0 || col >= 384 || row >= 192) return 0;
      return surface.image.data[2 * (row * 384 + col) + 1] * 0.05;
    },
    step,
    reset,
    clearWheelHistory,
    prewarm,
    setWeather,
    setSoilMoisture,
    unlockSoilMoisture,
    isSoilMoistureLocked: () => soilPresetLock,
    setPuddleReflectorGain,
    setPuddleSceneReflectors,
    getPuddleReflectorGain: () => uPuddleReflectorGain.value,
    getSoilMoistureLevel: () => currentSoilMoisture,
    sampleTyreCut: (x, y) => tyreCutAt(wear, x, y),
    setLapWear,
    samplePersist,
    sampleTurfTear,
    sampleGroundHeight,
    getStats() {
      return {
        gridX: GRID_X,
        gridY: GRID_Y,
        cellM: CELL_M,
        persistW: PERSIST_W,
        persistH: PERSIST_H,
        persistCellM: PERSIST_CELL_M,
        persistentFullArena: true,
        hardwarePersistTex: !!persistTex,
        hardwareMacroHydroTex: !!macroHydroTex,
        cdlodRings: 3,
        nearGridN: NEAR_GRID_N,
        nearCellM: NEAR_CELL_M,
        nearPatchSizeM: NEAR_PATCH_SIZE_M,
        nearPatchSegs: NEAR_PATCH_SEGS,
        arenaW: ARENA_W_M,
        arenaH: ARENA_H_M,
        vramMb: +((((count * 16 * 6) + (persistCount * 8) + (persistTex ? persistCount * 8 : 0) + (macroHydroTex ? count * 8 : 0)) / (1024 * 1024)).toFixed(2)),
        maxPersistTiles: MAX_PERSIST_TILES,
        lastPersistTiles,
        lastMacroTiles,
        activeComputeSteps,
        lastResetGen,
        soilMoisture: +currentSoilMoisture.toFixed(3),
        evapRate: +uEvapRate.value.toFixed(5),
        puddlesSupported: currentSoilMoisture >= 0.36 || uWeatherWet.value >= 0.34,
      };
    },
    dispose() {
      persistTex?.dispose?.();
      macroHydroTex?.dispose?.();
      surface.dispose();
      wearTexture.dispose();
      rawGeom.dispose();
      midGeom.dispose();
      nearGeom.dispose();
      mat.dispose();
      midMat.dispose();
      nearMat.dispose();
      scene.remove(group);
    },
  };
}
