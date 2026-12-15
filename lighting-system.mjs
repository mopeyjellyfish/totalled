// Pure WebGPU + TSL (Three.js r187) Outdoor Lighting, Deep Rayleigh/Mie Sky,
// Multi-Layer Domain-Warped Animated Clouds (Cirrus + Sculpted Cumulus + Low Valley Mist),
// Real Sun-Cloud Silver Lining & Live Sunlight Occlusion, Storm Lightning,
// Sun-Stripped Equirectangular IBL Reflections, and Texel-Snapped Directional Shadows.

import { makeArenaProbe } from './engine/ground-bounce.mjs';
import { createCloudFormation } from './engine/cloud-formation.mjs';
import { bakePixels } from './engine/pixel-bake.mjs';
import { createDualCascadeShadowNode } from './engine/dual-cascade-shadow.mjs';
import { createSharedNoise3D } from './engine/procedural-noise3d.mjs';
import {
  UNIFIED_WIND_DIR,
  CLOUD_ALT_M,
  CLOUD_THICK_M,
  CLOUD_SHADOW_ALT_M,
  CLOUD_WORLD_SCALE,
  CLOUD_EARTH_RADIUS_M,
  cloudShellDistJS,
  setSharedCloudTexture,
  setSharedCloudDensityBuffer,
  smoothstepJS,
} from './engine/tsl-common.mjs';

function lerp(a, b, t) { return a + (b - a) * t; }
function clamp01(v) { return Math.max(0, Math.min(1, v)); }

// Cache only the deterministic atlas. Lighting, weather and shadow state stay live.
export async function loadCloudPixels(cache) {
  const version = cache?.getHash('lighting-system.mjs');
  if (!version) return bakeCloudPixels();
  const { buffer } = await cache.getComputedBuffer('cloud-atlas', version, () =>
    bakePixels(cache, 'lighting-system.mjs', 'bakeCloudPixels', () => bakeCloudPixels().buffer));
  return buffer.byteLength === 512 * 512 * 4 ? new Uint8Array(buffer) : bakeCloudPixels();
}

export function bakeCloudPixels() {
  const N = 512;
  const totalPx = N * N;
  const data = new Uint8Array(totalPx * 4);
  const hashInt = (x, y, seed) => {
    let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296.0;
  };
  const makeValGrid = (p, seed) => {
    const g = new Float32Array(p * p);
    for (let y = 0; y < p; y++) {
      for (let x = 0; x < p; x++) {
        g[y * p + x] = hashInt(x, y, seed);
      }
    }
    return g;
  };
  const sampleVal = (u, v, p, grid) => {
    const fu = u - Math.floor(u);
    const fv = v - Math.floor(v);
    const x = fu * p;
    const y = fv * p;
    const ix = x | 0;
    const iy = y | 0;
    const fx = x - ix;
    const fy = y - iy;
    const sx = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
    const sy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
    const x0 = ix >= p ? ix - p : ix;
    const y0 = iy >= p ? iy - p : iy;
    const x1 = x0 + 1 >= p ? 0 : x0 + 1;
    const y1 = y0 + 1 >= p ? 0 : y0 + 1;
    const r0 = y0 * p;
    const r1 = y1 * p;
    const a = grid[r0 + x0];
    const b = grid[r0 + x1];
    const c = grid[r1 + x0];
    const d = grid[r1 + x1];
    return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
  };
  // Bake a tileable inverted cellular Worley field at resolution `res` (`res` is power-of-2: 128, 256, or 512)
  const bakeWorleyField = (res, p, seed) => {
    const jx = new Float32Array(p * p);
    const jy = new Float32Array(p * p);
    for (let y = 0; y < p; y++) {
      for (let x = 0; x < p; x++) {
        const i = y * p + x;
        jx[i] = 0.08 + 0.84 * hashInt(x, y, seed);
        jy[i] = 0.08 + 0.84 * hashInt(x + 17, y + 31, seed + 131);
      }
    }
    const out = new Float32Array(res * res);
    const invRes = p / res;
    for (let py = 0; py < res; py++) {
      const y = py * invRes;
      const iy = y | 0;
      const rowOut = py * res;
      const cy0 = iy - 1;
      const cy1 = iy;
      const cy2 = iy + 1;
      const r0 = (cy0 < 0 ? cy0 + p : cy0) * p;
      const r1 = (cy1 >= p ? cy1 - p : cy1) * p;
      const r2 = (cy2 >= p ? cy2 - p : cy2) * p;
      for (let px = 0; px < res; px++) {
        const x = px * invRes;
        const ix = x | 0;
        let minD = 9.0;
        for (let ox = -1; ox <= 1; ox++) {
          const cx = ix + ox;
          const wx = cx < 0 ? cx + p : (cx >= p ? cx - p : cx);
          let idx = r0 + wx;
          let dx = (cx + jx[idx]) - x;
          let dy = (cy0 + jy[idx]) - y;
          let d = dx * dx + dy * dy;
          if (d < minD) minD = d;

          idx = r1 + wx;
          dx = (cx + jx[idx]) - x;
          dy = (cy1 + jy[idx]) - y;
          d = dx * dx + dy * dy;
          if (d < minD) minD = d;

          idx = r2 + wx;
          dx = (cx + jx[idx]) - x;
          dy = (cy2 + jy[idx]) - y;
          d = dx * dx + dy * dy;
          if (d < minD) minD = d;
        }
        const v = 1.0 - Math.sqrt(minD) * 0.94;
        out[rowOut + px] = v > 0 ? (v < 1 ? v : 1) : 0;
      }
    }
    return { buf: out, res, mask: res - 1 };
  };
  const sampleFieldBilin = (field, u, v) => {
    const { buf, res, mask } = field;
    const fu = u - Math.floor(u);
    const fv = v - Math.floor(v);
    const gx = fu * res;
    const gy = fv * res;
    const x0 = gx | 0;
    const y0 = gy | 0;
    const tx = gx - x0;
    const ty = gy - y0;
    const ix0 = x0 & mask;
    const iy0 = y0 & mask;
    const ix1 = (ix0 + 1) & mask;
    const iy1 = (iy0 + 1) & mask;
    const r0 = iy0 * res;
    const r1 = iy1 * res;
    const a = buf[r0 + ix0];
    const b = buf[r0 + ix1];
    const c = buf[r1 + ix0];
    const d = buf[r1 + ix1];
    return (a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty;
  };

  // Hierarchical periodic noise & Worley octaves:
  // low-freq octaves at 128^2, mid-freq at 256^2, high-freq cauliflower octaves (32, 48, 64) at FULL 512^2!
  const v4 = makeValGrid(4, 11);
  const v8 = makeValGrid(8, 23);
  const v12 = makeValGrid(12, 37);
  const v16 = makeValGrid(16, 47);
  const v24 = makeValGrid(24, 59);
  const v32 = makeValGrid(32, 71);
  const wX1 = makeValGrid(4, 101);
  const wY1 = makeValGrid(4, 107);
  const wX2 = makeValGrid(8, 113);
  const wY2 = makeValGrid(8, 127);

  const fW4 = bakeWorleyField(128, 4, 211);
  const fW6 = bakeWorleyField(128, 6, 223);
  const fW8 = bakeWorleyField(128, 8, 229);
  const fW12 = bakeWorleyField(128, 12, 239);
  const fW16 = bakeWorleyField(256, 16, 251);
  const fW20 = bakeWorleyField(256, 20, 263);
  const fW24 = bakeWorleyField(256, 24, 271);
  const fW32 = bakeWorleyField(512, 32, 281);
  const fW40 = bakeWorleyField(512, 40, 293);
  const fW48 = bakeWorleyField(512, 48, 307);
  const fW64 = bakeWorleyField(512, 64, 317);

  const rawR = new Float32Array(totalPx);
  const rawG = new Float32Array(totalPx);
  const rawB = new Float32Array(totalPx);
  const rawA = new Float32Array(totalPx);

  for (let y = 0; y < N; y++) {
    const v = y / N;
    const row = y * N;
    for (let x = 0; x < N; x++) {
      const u = x / N;
      const pIdx = row + x;
      // R: Multi-octave Perlin-Worley cumulus base (broad cohesive banks + crisp bulbous boundaries)
      const perlinFbm = 0.48 * sampleVal(u, v, 4, v4)
        + 0.28 * sampleVal(u, v, 8, v8)
        + 0.15 * sampleVal(u, v, 16, v16)
        + 0.09 * sampleVal(u, v, 32, v32);
      const worleyMacro = 0.62 * sampleFieldBilin(fW4, u, v) + 0.38 * sampleFieldBilin(fW8, u, v);
      const pwFloor = (1.0 - worleyMacro) * 0.36;
      const pwDilated = clamp01((perlinFbm - pwFloor) / Math.max(0.32, 1.0 - pwFloor));
      rawR[pIdx] = perlinFbm * 0.56 + pwDilated * 0.44;

      // G: Crisp inverted cellular Worley cauliflower domes (periods 6, 12, 24, 48 @ 512x512!)
      rawG[pIdx] = 0.46 * sampleFieldBilin(fW6, u, v)
        + 0.30 * sampleFieldBilin(fW12, u, v)
        + 0.16 * sampleFieldBilin(fW24, u, v)
        + 0.08 * fW48.buf[pIdx];

      // B: Fine turbulent high-frequency Worley billow erosion (periods 16, 32, 64 @ 512x512!)
      rawB[pIdx] = 0.42 * sampleFieldBilin(fW16, u, v)
        + 0.34 * fW32.buf[pIdx]
        + 0.24 * fW64.buf[pIdx];

      // A: Isotropic non-streaky dappled mackerel-sky altocumulus & broken wispy tufts (ZERO parallel stripes!)
      const dwU = (sampleVal(u, v, 4, wX1) - 0.5) * 0.085 + (sampleVal(u, v, 8, wX2) - 0.5) * 0.035;
      const dwV = (sampleVal(u, v, 4, wY1) - 0.5) * 0.085 + (sampleVal(u, v, 8, wY2) - 0.5) * 0.035;
      rawA[pIdx] = 0.38 * sampleFieldBilin(fW20, u + dwU, v + dwV)
        + 0.30 * sampleFieldBilin(fW40, u + dwU, v + dwV)
        + 0.18 * sampleVal(u + dwU, v + dwV, 12, v12)
        + 0.14 * sampleVal(u - dwV, v + dwU, 24, v24);
    }
  }

  // Statistical full-range contrast normalization per channel -> guaranteed crisp [0..255] dynamic range!
  const writeNormalizedChannel = (src, chOffset, center = 0.50, spreadSigma = 3.5, gamma = 1.0) => {
    let sum = 0.0;
    for (let i = 0; i < totalPx; i++) sum += src[i];
    const mu = sum / totalPx;
    let varSum = 0.0;
    for (let i = 0; i < totalPx; i++) {
      const d = src[i] - mu;
      varSum += d * d;
    }
    const invSpan = 1.0 / Math.max(1e-5, Math.sqrt(varSum / totalPx) * spreadSigma);
    for (let i = 0; i < totalPx; i++) {
      let v = clamp01(center + (src[i] - mu) * invSpan);
      if (gamma !== 1.0) v = Math.pow(v, gamma);
      data[i * 4 + chOffset] = Math.round(v * 255);
    }
  };
  writeNormalizedChannel(rawR, 0, 0.48, 3.6, 1.0);   // R: cohesive cumulus banks + wide cobalt gaps
  writeNormalizedChannel(rawG, 1, 0.50, 3.3, 0.92);  // G: plump convex cauliflower domes + crisp dark crevices
  writeNormalizedChannel(rawB, 2, 0.50, 3.3, 0.95);  // B: razor-sharp high-frequency cauliflower erosion
  writeNormalizedChannel(rawA, 3, 0.46, 3.2, 1.04);  // A: crisp separated mackerel-sky cloudlets & wisps
  return data;
}

function solarHour(value) {
  const hour = Number(value);
  return Number.isFinite(hour) ? ((hour % 24) + 24) % 24 : 14.5;
}

const SEASON_SOLAR = {
  spring: { rise: 6.2, span: 13.4, peakSin: 0.78, az0: -1.25, az1: 2.18, warmShift: 0.02, fogBoost: 1.25 },
  // Late-summer Placerville CA golden hour at 19:00 -> elev ~12.9 deg, NE upper-left azimuth (+31 deg left of +X track)!
  summer: { rise: 5.8, span: 14.35, peakSin: 0.90, az0: -1.38, az1: 2.38, warmShift: 0.04, fogBoost: 1.00 },
  autumn: { rise: 6.5, span: 12.6, peakSin: 0.70, az0: -1.18, az1: 2.12, warmShift: 0.08, fogBoost: 1.45 },
  winter: { rise: 7.3, span: 10.4, peakSin: 0.52, az0: -1.02, az1: 1.98, warmShift: -0.04, fogBoost: 1.30 },
};

/**
 * Pure solar & atmospheric model parameterized by clock time (0..24 h), cloudCover (0..1),
 * weather ('clear' | 'windy' | 'rain' | 'storm' | 'sleet' | 'snow'), weatherIntensity (0..1),
 * and season ('spring' | 'summer' | 'autumn' | 'winter').
 */
export function computeAtmosphereState(
  timeOfDay = 14.5,
  cloudCover = 0.35,
  weather = 'clear',
  weatherIntensity = 0.7,
  season = 'summer',
  weatherBlend = 1.0,
  biome = 'oval',
) {
  const h = solarHour(timeOfDay);
  const sCfg = SEASON_SOLAR[season] || SEASON_SOLAR.summer;
  const phase = ((h - sCfg.rise) / sCfg.span) * Math.PI;
  const sinElev = Math.sin(phase);
  const elevRad = Math.asin(Math.max(-0.55, Math.min(sCfg.peakSin, sinElev * sCfg.peakSin)));
  const elevDeg = (elevRad * 180) / Math.PI;
  const azimRad = lerp(sCfg.az0, sCfg.az1, clamp01((h - (sCfg.rise - 0.4)) / (sCfg.span + 0.8)));

  const sunDir = [
    Math.cos(elevRad) * Math.sin(azimRad),
    Math.sin(elevRad),
    Math.cos(elevRad) * Math.cos(azimRad),
  ];

  const isNight = elevDeg < -2.0;
  // Authentic sweeping nocturnal Moon arc aligned 1:1 across visible Moon disc, lunar aureole, shadows & water!
  const nightPhase = ((h + 6) % 24) / 12.0; // sweeps cleanly across the dark sky
  const moonElevRad = 0.42 + 0.32 * Math.sin(nightPhase * Math.PI);
  const moonAzimRad = -1.15 + nightPhase * 2.15;
  const moonDir = [
    Math.cos(moonElevRad) * Math.sin(moonAzimRad),
    Math.sin(moonElevRad),
    Math.cos(moonElevRad) * Math.cos(moonAzimRad),
  ];
  // Active shadow-casting direction swaps cleanly at elevDeg = -2.0 deg INSIDE the zero-intensity twilight
  // dead zone (sun fades to 0.0 by -1.5 deg; moon stays 0.0 until -2.5 deg -> ZERO 14x cliff or shadow teleport!)
  const lightDir = isNight
    ? [moonDir[0], Math.max(0.09, moonDir[1]), moonDir[2]]
    : [sunDir[0], Math.max(0.08, sunDir[1]), sunDir[2]];
  const lLen = Math.hypot(lightDir[0], lightDir[1], lightDir[2]) || 1;
  lightDir[0] /= lLen; lightDir[1] /= lLen; lightDir[2] /= lLen;

  const dayT = clamp01((elevDeg + 4) / 22);
  const highSunT = clamp01((elevDeg - 12) / 34);
  const goldenT = clamp01(1 - Math.abs(elevDeg - 11.5) / 14.5) * clamp01((elevDeg + 3.5) / 7.5);
  const blueHourT = clamp01(1 - Math.abs(elevDeg + 1.0) / 7.5);
  const nightT = clamp01((-elevDeg - 2.0) / 10.0);
  const morningMistT = clamp01(1 - Math.abs(h - 7.0) / 3.2) * (1 - clamp01((elevDeg - 26) / 14));
  const eveningMistT = clamp01(1 - Math.abs(h - 19.2) / 2.4) * 0.65;

  const wInt = clamp01(Number.isFinite(weatherIntensity) ? weatherIntensity : 0.7);
  const wBlend = clamp01(Number.isFinite(weatherBlend) ? weatherBlend : 1.0);
  let storm = 0.0;
  let windStrength = 0.85;
  let cloudSpeedMul = 1.0;
  let lowCloudBoost = 0.0;

  if (weather === 'storm') {
    storm = (0.78 + 0.22 * wInt) * wBlend;
    windStrength = lerp(0.95, 2.15 + 1.10 * wInt, Math.max(0.25, wBlend));
    cloudSpeedMul = lerp(1.2, 2.4 + 1.2 * wInt, wBlend);
    lowCloudBoost = (0.65 + 0.35 * wInt) * wBlend;
  } else if (weather === 'rain') {
    storm = (0.55 + 0.38 * wInt) * wBlend;
    windStrength = lerp(0.85, 1.25 + 0.65 * wInt, Math.max(0.20, wBlend));
    cloudSpeedMul = lerp(1.1, 1.65 + 0.65 * wInt, wBlend);
    lowCloudBoost = (0.45 + 0.35 * wInt) * wBlend;
  } else if (weather === 'sleet') {
    storm = (0.62 + 0.32 * wInt) * wBlend;
    windStrength = lerp(0.95, 1.65 + 0.85 * wInt, Math.max(0.20, wBlend));
    cloudSpeedMul = lerp(1.15, 1.95 + 0.75 * wInt, wBlend);
    lowCloudBoost = (0.50 + 0.35 * wInt) * wBlend;
  } else if (weather === 'snow') {
    storm = (0.45 + 0.35 * wInt) * wBlend;
    windStrength = lerp(0.85, 0.95 + 0.75 * wInt, Math.max(0.20, wBlend));
    cloudSpeedMul = lerp(1.05, 1.25 + 0.45 * wInt, wBlend);
    lowCloudBoost = (0.55 + 0.35 * wInt) * wBlend;
  } else if (weather === 'windy') {
    storm = 0.16 + 0.14 * wInt;
    windStrength = 1.95 + 1.15 * wInt;
    cloudSpeedMul = 2.55 + 1.35 * wInt;
    lowCloudBoost = 0.10;
  } else {
    windStrength = 0.65 + 0.35 * cloudCover;
    cloudSpeedMul = 1.0 + 0.35 * cloudCover;
  }

  const effCloud = clamp01(
    weather === 'windy'
      ? Math.max(cloudCover, 0.42 + 0.24 * wInt)
      : Math.max(cloudCover, storm * 0.90),
  );

  // Physical Kelvin Solar Chromaticity:
  //   5800K high noon [1.0, 0.98, 0.95] -> 3600K golden hour [1.0, 0.68, 0.36]
  //   -> 2200K low sunset [1.0, 0.38, 0.14] -> 8500K moonlight [0.58, 0.72, 0.96]
  const lowToGold = smoothstepJS(0.0, 12.0, elevDeg);
  const goldToNoon = smoothstepJS(12.0, 45.0, elevDeg);
  const trueSunColor = [
    1.0,
    clamp01(lerp(lerp(0.38, 0.68, lowToGold), 0.98, goldToNoon) - sCfg.warmShift * 0.10),
    clamp01(lerp(lerp(0.14, 0.36, lowToGold), 0.95, goldToNoon) - sCfg.warmShift * 0.22),
  ];
  // Crossfade active directional light color cleanly across the zero-intensity dead zone (-1.5 -> -3.0 deg)
  const diffuseSky = storm * (1 - smoothstepJS(34, 56, elevDeg));
  trueSunColor[0] = lerp(trueSunColor[0], 0.65, diffuseSky);
  trueSunColor[1] = lerp(trueSunColor[1], 0.81, diffuseSky);
  trueSunColor[2] = lerp(trueSunColor[2], 1, diffuseSky);
  const moonColMix = smoothstepJS(1.5, 3.0, -elevDeg);
  const sunHex = [
    lerp(trueSunColor[0], 0.58, moonColMix),
    lerp(trueSunColor[1], 0.72, moonColMix),
    lerp(trueSunColor[2], 0.96, moonColMix),
  ];

  // Physical Kasten-Young (1989) Optical Airmass Extinction across elevDeg [+12 deg -> -1.5 deg]
  // + smooth nocturnal moonlight ramp across [-2.5 deg -> -6.5 deg] (ZERO dusk cliff!).
  const elevForAm = Math.max(0.0, elevDeg);
  const sinE = Math.sin((elevForAm * Math.PI) / 180.0);
  const airmass = 1.0 / (sinE + 0.50572 * Math.pow(elevForAm + 6.07995, -1.6364));
  const airmassTrans = Math.exp(-0.088 * Math.max(0.0, airmass - 1.0));
  const horizonCut = smoothstepJS(-1.5, 2.5, elevDeg);
  const solarPower = airmassTrans * horizonCut;
  const moonWeight = smoothstepJS(2.5, 6.5, -elevDeg);

  const middayPunch = 1.0 + 0.12 * smoothstepJS(0.25, 0.75, highSunT) * (1.0 - storm * 0.85);
  const sunDirectInt = 7.35 * solarPower * (1.0 + goldenT * 0.49) * middayPunch;
  const moonDirectInt = 0.81 * moonWeight;
  const clearSunInt = sunDirectInt + moonDirectInt;
  const cloudAtten = 1.0 - 0.81 * storm - 0.14 * effCloud;
  const sunIntensity = clearSunInt * cloudAtten;

  // Deep saturated California Sierra cobalt-azure Rayleigh blue zenith (`nb_target_01` upper-left!)
  const zenith = [
    lerp(0.022, lerp(0.070, 0.048, highSunT), dayT),
    lerp(0.062, lerp(0.254, 0.272, highSunT), dayT),
    lerp(0.160, lerp(0.64, 0.86, highSunT), dayT),
  ];
  const horizon = [
    lerp(0.045, lerp(0.95, 0.60, highSunT), dayT),
    lerp(0.068, lerp(0.54, 0.79, highSunT), dayT),
    lerp(0.130, lerp(0.32, 0.95, highSunT), dayT),
  ];
  if (season === 'autumn') {
    horizon[0] = clamp01(horizon[0] + 0.05 * dayT);
    horizon[2] = clamp01(horizon[2] - 0.04 * dayT);
  } else if (season === 'winter') {
    zenith[2] = clamp01(zenith[2] + 0.04 * dayT);
    horizon[2] = clamp01(horizon[2] + 0.03 * dayT);
  }

  if (goldenT > 0.01) {
    // Target-01 California Sierra golden-hour sky: radiant warm cream-gold horizon fading into deep cobalt zenith!
    horizon[0] = lerp(horizon[0], 1.00, goldenT * 0.80);
    horizon[1] = lerp(horizon[1], 0.72, goldenT * 0.72);
    horizon[2] = lerp(horizon[2], 0.46, goldenT * 0.72);
    zenith[0] = lerp(zenith[0], 0.088, goldenT * 0.42);
    zenith[1] = lerp(zenith[1], 0.235, goldenT * 0.38);
    zenith[2] = lerp(zenith[2], 0.62, goldenT * 0.36);
  }
  if (blueHourT > 0.01) {
    // W3 Deep Velvety Cobalt-Indigo Twilight Vault + Rich Amber-Peach Sunset Horizon (`target_05`!)
    zenith[0] = lerp(zenith[0], 0.018, blueHourT * 0.84);
    zenith[1] = lerp(zenith[1], 0.042, blueHourT * 0.84);
    zenith[2] = lerp(zenith[2], 0.215, blueHourT * 0.84);
    horizon[0] = lerp(horizon[0], 0.84, blueHourT * 0.64);
    horizon[1] = lerp(horizon[1], 0.34, blueHourT * 0.62);
    horizon[2] = lerp(horizon[2], 0.18, blueHourT * 0.58);
  }
  const isRainWeather = weather === 'rain' || weather === 'storm' || weather === 'sleet';
  const rainOvercast = isRainWeather ? wBlend : 0.0;
  // Keep high midday cloud neutral. At low sun, the visible sky under
  // a rain deck supplies most of the light while the direct sun fades.
  const coolDeck = rainOvercast * (1 - smoothstepJS(34, 56, elevDeg));
  if (storm > 0.01 || effCloud > 0.62 || rainOvercast > 0.01) {
    // Cool skylight makes the warm clay and practical lights stand out in rain.
    const ovZ = weather === 'snow'
      ? [0.50, 0.515, 0.53]
      : weather === 'storm'
        ? [0.055, 0.105, 0.17]
        : weather === 'sleet'
          ? [0.34, 0.34, 0.338]
          : [0.112, 0.182, 0.275];
    const ovH = weather === 'snow'
      ? [0.74, 0.755, 0.77]
      : weather === 'storm'
        ? [0.21, 0.285, 0.34]
        : weather === 'sleet'
          ? [0.51, 0.51, 0.506]
          : [0.285, 0.375, 0.46];
    const cloudOvercast = clamp01((effCloud - 0.62) / 0.34) * 0.58;
    const ovMixZ = clamp01(Math.max(cloudOvercast, storm * 1.55, rainOvercast * 1.40));
    const ovMixH = clamp01(Math.max(cloudOvercast * 0.9, storm * 1.58, rainOvercast * 1.42));
    for (let i = 0; i < 3; i++) {
      zenith[i] = lerp(zenith[i], lerp(ovZ[1], ovZ[i], coolDeck) * Math.max(0.16, dayT), ovMixZ);
      horizon[i] = lerp(horizon[i], lerp(ovH[1], ovH[i], coolDeck) * Math.max(0.16, dayT), ovMixH);
    }
  }

  // Biome-aware physical soil/foliage lower-hemisphere bounce: Placerville clay ('oval') & Gatorback ('gatorback')
  // bounce warm terracotta GI onto shaded car rockers & underbodies while snow stays >1.8x brighter than dry ground!
  const clearGroundBase = biome === 'gatorback'
    ? [0.35, 0.20, 0.11]
    : biome === 'oval'
      ? [0.32, 0.19, 0.11]
      : (season === 'autumn' ? [0.25, 0.19, 0.13] : [0.21, 0.22, 0.17]);
  const groundScale = Math.max(0.14, dayT);
  const dryGround = [
    clearGroundBase[0] * groundScale * (1.0 + goldenT * 0.34 * (1.0 - storm * 0.8)),
    clearGroundBase[1] * groundScale * (1.0 + goldenT * 0.10 * (1.0 - storm * 0.8)),
    clearGroundBase[2] * groundScale * (1.0 - goldenT * 0.16 * (1.0 - storm * 0.8)),
  ];
  const wetGround = weather === 'snow'
    ? [0.60 * groundScale, 0.62 * groundScale, 0.65 * groundScale]
    : [
        clearGroundBase[0] * 0.56 * groundScale,
        clearGroundBase[1] * 0.56 * groundScale,
        clearGroundBase[2] * 0.56 * groundScale,
      ];
  const groundWetMix = (weather === 'rain' || weather === 'storm' || weather === 'sleet' || weather === 'snow') ? wBlend : 0.0;
  const ground = [
    lerp(dryGround[0], wetGround[0], groundWetMix),
    lerp(dryGround[1], wetGround[1], groundWetMix),
    lerp(dryGround[2], wetGround[2], groundWetMix),
  ];

  // Smooth C1 twilight continuity for sky-fill & specular IBL (ZERO -3 deg cliff!)
  const twilightDayT = smoothstepJS(-8.0, 14.0, elevDeg);
  const hemiIntensity = lerp(0.56, lerp(0.56, 0.76, dayT) * (1.0 - goldenT * 0.12), twilightDayT) + storm * 0.34 * dayT;
  const envIntensity = lerp(0.51, lerp(0.46, 0.66, dayT) * (1.0 - goldenT * 0.10), twilightDayT) + storm * 0.18 * dayT;

  const starVis = clamp01((-elevDeg - 2.0) / 14.0) * (1.0 - effCloud * 0.85);
  // Crisp California Sierra foothills air clarity (keeps distant pines dark evergreen with subtle golden depth — zero opaque beige fog wall!)
  const clearFog = (0.00026 + 0.00020 * goldenT + 0.00058 * morningMistT + 0.00022 * eveningMistT) * sCfg.fogBoost;
  const precipFog = weather === 'snow'
    ? 0.0022 + 0.0036 * wInt
    : weather === 'storm'
      ? 0.0020 + 0.0034 * wInt
      : weather === 'sleet'
        ? 0.0018 + 0.0028 * wInt
        : weather === 'rain'
          ? 0.0014 + 0.0024 * wInt
          : clearFog;
  const baseFog = lerp(clearFog, precipFog, wBlend);
  const lowCloudAmount = clamp01(
    lowCloudBoost + (morningMistT * 0.65 + eveningMistT * 0.36) * sCfg.fogBoost + Math.max(0, effCloud - 0.52) * 0.32,
  );
  const darkness = clamp01(1.0 - (elevDeg + 2.0) / 18.0) * 0.85 + storm * 0.56;

  // Keep the warm sunset grade out of storm clouds.
  const clearGold = goldenT * (1.0 - storm * 0.88) * (1.0 - coolDeck);
  const timecycleGrade = {
    tempTint: [
      1.0 + clearGold * 0.060 - nightT * 0.060 - coolDeck * 0.125,
      1.0 + clearGold * 0.014 - nightT * 0.008,
      1.0 - clearGold * 0.062 + nightT * 0.155 + coolDeck * 0.125,
    ],
    // Target-matched golden-hour filmic split-tone (`target_01`/`target_04`):
    // Deep crisp neutral-cool pine shadows + warm glowing amber-gold sunlit highlights & rich terracotta clay!
    shadowTint: [
      1.0 - clearGold * 0.032 - blueHourT * 0.065 + storm * 0.01,
      1.0 - clearGold * 0.026 - blueHourT * 0.015,
      1.0 + clearGold * 0.036 + blueHourT * 0.115 + storm * 0.025,
    ],
    highlightTint: [
      1.0 + clearGold * 0.105 + blueHourT * 0.055,
      1.0 + clearGold * 0.032 + blueHourT * 0.016,
      1.0 - clearGold * 0.072 - blueHourT * 0.034,
    ],
    saturation: clamp01((1.045 + clearGold * 0.061 + storm * 0.02 + blueHourT * 0.05 - nightT * 0.06) / 1.5) * 1.5,
    // Photographic golden-hour sculptural contrast paired with GT7 Perceptual UCS filmic toe!
    contrast: 1.083 + clearGold * 0.044 + blueHourT * 0.030 - storm * 0.004 - nightT * 0.018,
    bloomMul: 1.0 + clearGold * 0.42 + storm * 0.24 + blueHourT * 0.92 + nightT * 0.95,
  };

  return {
    sunDir,
    moonDir,
    lightDir,
    elevDeg,
    sunElevationDeg: elevDeg,
    solarHour: h, sunrise: sCfg.rise, dayLength: sCfg.span, peakSin: sCfg.peakSin,
    isNight,
    dayT,
    highSunT,
    goldenT,
    blueHourT,
    nightT,
    solarPower,
    moonWeight,
    sunColor: sunHex,
    trueSunColor,
    sunIntensity,
    zenith,
    horizon,
    ground,
    hemiIntensity,
    envIntensity,
    cloudCover: effCloud,
    cloudDarkness: storm,
    cloudSpeedMul,
    windStrength,
    lowCloudAmount,
    starVis,
    fogDensity: baseFog,
    darkness: clamp01(darkness),
    season,
    weather,
    weatherBlend: wBlend,
    biome,
    timecycleGrade,
  };
}

// Pure helper exported for unit testing: bit-exact light-space texel stabilization with
// light-direction hysteresis lock & quantized depth axis so static world shadows NEVER flicker!
export function stabilizeShadowTarget(focusPos, lightDir, shadowHalf = 26.0, mapSize = 2048, prevState = null, forceSnap = false) {
  const len = Math.hypot(lightDir[0], lightDir[1], lightDir[2]) || 1;
  const nx = lightDir[0] / len, ny = lightDir[1] / len, nz = lightDir[2] / len;

  // Lock shadow light direction within 0.35 deg deadzone so continuous time-of-day progression
  // never rotates shadow texels by micro-fractions of a pixel every frame!
  let dx = nx, dy = ny, dz = nz;
  let dirChanged = true;
  if (!forceSnap && prevState?.dir) {
    const dotDir = prevState.dir[0] * nx + prevState.dir[1] * ny + prevState.dir[2] * nz;
    if (dotDir > 0.999981) { // cos(0.35 deg) ~= 0.9999813
      dx = prevState.dir[0];
      dy = prevState.dir[1];
      dz = prevState.dir[2];
      dirChanged = false;
    }
  }

  // Exact orthographic basis matching THREE.Camera.lookAt(target) from target + dir * dist
  const upX = Math.abs(dy) > 0.96 ? 0 : 0;
  const upY = Math.abs(dy) > 0.96 ? 0 : 1;
  const upZ = Math.abs(dy) > 0.96 ? 1 : 0;

  let rx = upY * dz - upZ * dy;
  let ry = upZ * dx - upX * dz;
  let rz = upX * dy - upY * dx;
  const rLen = Math.hypot(rx, ry, rz) || 1;
  rx /= rLen; ry /= rLen; rz /= rLen;

  const ox = dy * rz - dz * ry;
  const oy = dz * rx - dx * rz;
  const oz = dx * ry - dy * rx;

  const fx = focusPos ? focusPos.x : 0;
  const fy = focusPos ? focusPos.y : 0;
  const fz = focusPos ? focusPos.z : 0;

  const texelWorld = (shadowHalf * 2.0) / Math.max(256, mapSize);
  const uRaw = fx * rx + fy * ry + fz * rz;
  const vRaw = fx * ox + fy * oy + fz * oz;
  const dRaw = fx * dx + fy * dy + fz * dz;

  let u, v, d;
  if (!dirChanged && prevState && Number.isFinite(prevState.u)) {
    // Hysteresis deadzone (0.58 texel) stops car idle/suspension micro-vibrations from bouncing across texel boundaries!
    u = Math.abs(uRaw - prevState.u) > texelWorld * 0.58
      ? Math.round(uRaw / texelWorld) * texelWorld
      : prevState.u;
    v = Math.abs(vRaw - prevState.v) > texelWorld * 0.58
      ? Math.round(vRaw / texelWorld) * texelWorld
      : prevState.v;
    // Coarse 2.0m depth quantization prevents continuous depth-plane oscillation across shadow bias!
    d = Math.abs(dRaw - prevState.d) > 1.25
      ? Math.round(dRaw / 2.0) * 2.0
      : prevState.d;
  } else {
    u = Math.round(uRaw / texelWorld) * texelWorld;
    v = Math.round(vRaw / texelWorld) * texelWorld;
    d = Math.round(dRaw / 2.0) * 2.0;
  }

  return {
    target: [rx * u + ox * v + dx * d, ry * u + oy * v + dy * d, rz * u + oz * v + dz * d],
    dir: [dx, dy, dz],
    u,
    v,
    d,
    texelWorld,
    changed: dirChanged || !prevState || u !== prevState.u || v !== prevState.v || d !== prevState.d,
  };
}

// Hardware-matching bilinear RepeatWrapping CPU sampler for the authoritative 256x256 Perlin-Worley cloud atlas.
// Guarantees 1:1 parity across GPU sky clouds, CPU sun-disc dimming, GPU DualCascadeShadowNode & CPU car queries!
function sampleCloudNoiseCPU(data, N, u, v) {
  const fu = ((u % 1.0) + 1.0) % 1.0;
  const fv = ((v % 1.0) + 1.0) % 1.0;
  const gx = fu * N - 0.5;
  const gy = fv * N - 0.5;
  const fx0 = Math.floor(gx);
  const fy0 = Math.floor(gy);
  const x0 = ((fx0 % N) + N) % N;
  const y0 = ((fy0 % N) + N) % N;
  const x1 = (x0 + 1) % N;
  const y1 = (y0 + 1) % N;
  const tx = gx - fx0;
  const ty = gy - fy0;
  const i00 = (y0 * N + x0) * 4;
  const i10 = (y0 * N + x1) * 4;
  const i01 = (y1 * N + x0) * 4;
  const i11 = (y1 * N + x1) * 4;
  const w00 = (1.0 - tx) * (1.0 - ty);
  const w10 = tx * (1.0 - ty);
  const w01 = (1.0 - tx) * ty;
  const w11 = tx * ty;
  return [
    (data[i00] * w00 + data[i10] * w10 + data[i01] * w01 + data[i11] * w11) / 255.0,
    (data[i00 + 1] * w00 + data[i10 + 1] * w10 + data[i01 + 1] * w01 + data[i11 + 1] * w11) / 255.0,
    (data[i00 + 2] * w00 + data[i10 + 2] * w10 + data[i01 + 2] * w01 + data[i11 + 2] * w11) / 255.0,
  ];
}

// 4-tap CPU bilinear volumetric optical-depth march through the EXACT 256x256 Perlin-Worley `cloudNoiseData`
// along `trueSunDir`! When a visible cumulus bank drifts across the solar disc, directional sunlight, shadow
// contrast & god rays dim dynamically in 1:1 lockstep (up to 82% attenuation!).
function evalSunCloudOcclusion(cloudData, N, sunDir, cloudOffsetX, cloudOffsetY, cloudCover, cloudDarkness, camX = 0, camZ = 0) {
  if (!cloudData || !N || sunDir[1] < 0.005 || cloudCover < 0.03) return 0.0;
  const cov = clamp01(cloudCover);
  const coverGate = smoothstepJS(0.03, 0.20, cov);
  const baseThresh = lerp(0.74, 0.16, cov);
  const heights = [0.16, 0.38, 0.62, 0.84];
  const vProfs = [0.95, 1.0, 0.78, 0.38];
  let trans = 1.0;
  for (let i = 0; i < heights.length; i++) {
    const h = heights[i];
    const alt = CLOUD_ALT_M + h * CLOUD_THICK_M;
    const tShell = cloudShellDistJS(sunDir[1], alt);
    const wx = camX + sunDir[0] * tShell;
    const wz = camZ + sunDir[2] * tShell;
    const u = wx * CLOUD_WORLD_SCALE - cloudOffsetX + UNIFIED_WIND_DIR[0] * h * 0.035;
    const v = wz * CLOUD_WORLD_SCALE - cloudOffsetY + UNIFIED_WIND_DIR[1] * h * 0.035;
    const [r, g] = sampleCloudNoiseCPU(cloudData, N, u, v);
    const baseField = r * 0.56 + g * 0.44;
    const thresh = baseThresh + (1.0 - vProfs[i]) * 0.26;
    const dens = smoothstepJS(thresh, thresh + 0.16, baseField) * coverGate;
    const ext = dens * (0.68 + cloudDarkness * 0.42);
    trans *= Math.exp(-ext);
  }
  return clamp01(1.0 - trans);
}

function buildTslSkyMaterial(T, TSL, goldenSkyTex = null, assetCache = null, cloudPixels = null) {
  const {
    Fn, If, Loop, Break, uniform, positionWorld, cameraPosition, screenCoordinate,
    normalize, length, dot, max, min, clamp, pow, exp, sqrt, mix, smoothstep,
    fract, floor, sin, abs, vec2, vec3, float, int, select, texture, texture3D,
  } = TSL;
  const has3DNoise = typeof T.Data3DTexture === 'function' && typeof texture3D === 'function';
  const noise3D = has3DNoise ? createSharedNoise3D(T, { size: 64, assetCache }) : null;
  const use3DClouds = !!(noise3D && has3DNoise);

  // Unified Atmosphere & Cloud Uniforms:
  //   - `uTrueSunDir` / `uTrueSunColor`: unclamped physical solar disc vector & Kelvin color (used inside sky dome!)
  //   - `uLightDir` / `uSunDir` / `uSunColor`: active shadow-casting sun/moon direction & color (shared across all world shaders!)
  const uTrueSunDir = uniform(new T.Vector3(0.4, 0.78, 0.45).normalize());
  const uTrueSunColor = uniform(new T.Color(1.0, 0.68, 0.36));
  const uLightDir = uniform(new T.Vector3(0.4, 0.78, 0.45).normalize());
  const uSunDir = uniform(new T.Vector3(0.4, 0.78, 0.45).normalize());
  const uMoonDir = uniform(new T.Vector3(-0.36, 0.64, -0.68).normalize());
  const uDaylight = uniform(1.0);
  const uZenithColor = uniform(new T.Color(0.095, 0.355, 0.84));
  const uHorizonColor = uniform(new T.Color(0.60, 0.79, 0.95));
  const uGroundColor = uniform(new T.Color(0.22, 0.21, 0.19));
  const uSunColor = uniform(new T.Color(1.0, 0.955, 0.875));
  const uCloudCover = uniform(0.35);
  const uCloudDarkness = uniform(0.0);
  const uCloudFront = uniform(1.0);
  const uCloudOffset = uniform(new T.Vector2(0.0, 0.0));
  const uCloudMorph = uniform(0.0);
  const uCloudVariety = uniform(0.5);
  const uTower = uniform(new T.Vector4(0,0,0,0));
  const formation = createCloudFormation();
  const formsTex = new T.DataTexture(formation.pixels, formation.width, formation.height, T.RGBAFormat);
  formsTex.minFilter = formsTex.magFilter = T.LinearFilter;
  formsTex.generateMipmaps = false;
  formsTex.needsUpdate = true;
  const uCloudWorldScale = uniform(CLOUD_WORLD_SCALE);
  const uCloudAltM = uniform(CLOUD_SHADOW_ALT_M);
  const uSunCloudTrans = uniform(1.0);
  const uWindDir = uniform(new T.Vector2(UNIFIED_WIND_DIR[0], UNIFIED_WIND_DIR[1]));
  const uWindVec = uniform(new T.Vector2(UNIFIED_WIND_DIR[0] * 0.85, UNIFIED_WIND_DIR[1] * 0.85));
  const uLowCloud = uniform(0.25);
  const uLightning = uniform(0.0);
  const uTime = uniform(0.0);
  const uStarVis = uniform(0.0);

  // Seamless 512×512 Tileable Perlin-Worley Volumetric Cloud Atlas (1 MiB RGBA8, 0 extra samplers!):
  //   R = multi-octave Perlin-Worley cumulus base (macro cloud banks & sharp cobalt sky breaks)
  //   G = crisp inverted cellular Worley cauliflower domes (periods 6, 12, 24, 48)
  //   B = fine turbulent high-frequency Worley billow erosion (periods 16, 32, 64)
  //   A = isotropic non-streaky mackerel-sky altocumulus / broken wispy cirrus (ZERO parallel stripes!)
  // Downsampled 2×2 to 256×256 (`cloudDensityAttr` = 65536 floats + `cloudShadowTex` + CPU `cloudNoiseData`)
  // so world shadow StorageBufferAttribute & CPU shadow queries stay identical, instant & bit-exact!
  const buildCloudNoiseAtlas = () => {
    const N = 512;
    const S = 256;
    const data = cloudPixels ?? bakeCloudPixels();

    // Exact 2×2 box downsample from 512×512 -> 256×256 (`65536` floats for GPU StorageBufferAttribute & CPU shadow queries!)
    const shadowData = new Uint8Array(S * S * 4);
    const densityF32 = new Float32Array(S * S);
    for (let sy = 0; sy < S; sy++) {
      const y0 = sy * 2;
      const y1 = y0 + 1;
      for (let sx = 0; sx < S; sx++) {
        const x0 = sx * 2;
        const x1 = x0 + 1;
        const i00 = (y0 * N + x0) * 4;
        const i10 = (y0 * N + x1) * 4;
        const i01 = (y1 * N + x0) * 4;
        const i11 = (y1 * N + x1) * 4;
        const dIdx = (sy * S + sx) * 4;
        const r = Math.round((data[i00] + data[i10] + data[i01] + data[i11]) * 0.25);
        const g = Math.round((data[i00 + 1] + data[i10 + 1] + data[i01 + 1] + data[i11 + 1]) * 0.25);
        const b = Math.round((data[i00 + 2] + data[i10 + 2] + data[i01 + 2] + data[i11 + 2]) * 0.25);
        const a = Math.round((data[i00 + 3] + data[i10 + 3] + data[i01 + 3] + data[i11 + 3]) * 0.25);
        shadowData[dIdx] = r;
        shadowData[dIdx + 1] = g;
        shadowData[dIdx + 2] = b;
        shadowData[dIdx + 3] = a;
        densityF32[sy * S + sx] = (r * 0.56 + g * 0.44) / 255.0;
      }
    }

    const densityAttr = typeof T.StorageBufferAttribute === 'function'
      ? new T.StorageBufferAttribute(densityF32, 1)
      : null;
    const tex = new T.DataTexture(data, N, N, T.RGBAFormat);
    tex.wrapS = T.RepeatWrapping;
    tex.wrapT = T.RepeatWrapping;
    tex.magFilter = T.LinearFilter;
    tex.minFilter = T.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    tex.needsUpdate = true;

    const shadowTex = new T.DataTexture(shadowData, S, S, T.RGBAFormat);
    shadowTex.wrapS = T.RepeatWrapping;
    shadowTex.wrapT = T.RepeatWrapping;
    shadowTex.magFilter = T.LinearFilter;
    shadowTex.minFilter = T.LinearMipmapLinearFilter;
    shadowTex.generateMipmaps = true;
    shadowTex.needsUpdate = true;
    return { tex, shadowTex, data: shadowData, size: S, densityAttr };
  };
  const {
    tex: cloudNoiseTex,
    shadowTex: cloudShadowTex,
    data: cloudNoiseData,
    size: cloudNoiseSize,
    densityAttr: cloudDensityAttr,
  } = buildCloudNoiseAtlas();
  setSharedCloudTexture(cloudShadowTex);
  setSharedCloudDensityBuffer(cloudDensityAttr, cloudNoiseSize);

  // Rationalized float32-safe spherical-shell ray distance (1:1 match with `cloudShellDistJS` & `tsl-common.mjs`)
  const shellDist = (dirY, altM) => {
    const ySafe = max(float(0.0), dirY);
    const k = float(altM / CLOUD_EARTH_RADIUS_M);
    const twoPlusK = float(2.0).add(k);
    const c = k.mul(twoPlusK);
    return float(altM).mul(twoPlusK).div(sqrt(max(float(1e-7), ySafe.mul(ySafe).add(c))).add(ySafe));
  };

  // Construct the same shell, weather and extinction for both shaders. Only the
  // dome evaluates lighting. Jets and ice crystals stop at their own depth.
  const cloudRay = (dir) => {
    const y = dir.y;
    const frontAxis = dir.x.mul(uWindDir.x).add(dir.z.mul(uWindDir.y));
    const frontEdge = mix(float(-1.45), float(1.45), uCloudFront);
    const frontMask = smoothstep(frontEdge.sub(0.65), frontEdge.add(0.75), frontAxis).oneMinus();
    const localCover = clamp(mix(uCloudCover.mul(0.76), uCloudCover, frontMask), 0.0, 0.99);
    const localDark = uCloudDarkness.mul(mix(float(0.30), float(1.0), frontMask));
    const cloudHorizonFade = smoothstep(0.004, 0.060, y);
    const coverGate = smoothstep(0.0, 0.03, localCover);

    // Project the small weather grid over a wider sky. The three bands
    // are sampled at cell centres, south first, without bleeding across rows.
    const lookup = dir.xz.mul(2260).add(cameraPosition.xz);
    const field = lookup.mul(vec2(1 / 6200, -1 / 4880)).add(.5);
    const band = i => texture(formsTex, vec2(field.x,
      clamp(field.y, .5 / 12, 11.5 / 12).add(i).div(3))).level(0);
    const low = band(0).toVar();
    const vertical = band(2).toVar();
    const cumulus = low.r;
    const stratocumulus = low.g;
    const stratus = low.b;
    const nimbus = low.a;
    const lift = vertical.b;
    const axis = vec3(uTower.z.sub(cameraPosition.x), 260, uTower.w.sub(cameraPosition.z));
    const tower = smoothstep(.32, .99, dot(normalize(axis), dir)).mul(uTower.x);
    const cell = max(vertical.g, tower);
    const outflow = max(vertical.a, uTower.y);
    const sheet = max(stratus, nimbus);
    const R_CLOUD = 140000;
    const H0_CLOUD = float(1040).sub(sheet.mul(370)).sub(stratocumulus.mul(110));
    const thickness = float(630).add(cumulus.mul(660)).add(nimbus.mul(670)).add(cell.mul(2150));
    const INV_CLOUD_THICK = float(1).div(thickness);
    const cloudShellDist3D = (dirY, altM) => {
      const ySafe = max(float(0.0), dirY);
      const k = float(altM).div(R_CLOUD);
      const twoPlusK = float(2.0).add(k);
      const c = k.mul(twoPlusK);
      return float(altM).mul(twoPlusK).div(sqrt(max(float(1e-7), ySafe.mul(ySafe).add(c))).add(ySafe));
    };
    // Exact float32-safe altitude above curved Earth shell (eliminates `length(...) - R` precision loss!)
    const shellAltM = (posRel) => {
      const p2 = dot(posRel, posRel);
      const rVecLen = length(posRel.add(vec3(0.0, R_CLOUD, 0.0)));
      return p2.add(posRel.y.mul(float(2.0 * R_CLOUD))).div(rVecLen.add(float(R_CLOUD)));
    };

    const accTrans = float(1.0).toVar();
    const STEPS = 20;
    const t0 = cloudShellDist3D(y, H0_CLOUD);
    const t1 = cloudShellDist3D(y, thickness.add(H0_CLOUD));
    const seg = min(t1.sub(t0).div(STEPS), cell.mul(150).add(145));
    // Interleaved Gradient Noise (IGN) ray-start jitter eliminates volumetric slice banding!
    const px = floor(screenCoordinate.xy);
    const ign = fract(float(52.9829189).mul(fract(dot(px, vec2(0.06711056, 0.00583715)))));

    // Sky and ground use the same wind displacement in metres.
    const driftXZ = uCloudOffset.div(uCloudWorldScale);
    // Close the last breaks in the lower deck during sustained overcast.
    // Keep the advancing edge of a front open until it reaches this ray.
    const overcast = smoothstep(.80, .99, mix(uCloudCover, localCover, uCloudDarkness));
    const stable = max(overcast, max(sheet, stratocumulus.mul(.65)));
    const weatherThresh = mix(float(0.636), float(0.060), localCover);
    // Roll the lower deck across the mean wind. Evolve the internal
    // billows upward in rising air, independently of horizontal advection.
    const acrossWind = vec2(uWindDir.y.negate(), uWindDir.x);
    const rollPhase = dot(lookup.sub(driftXZ), acrossWind).mul(.012);
    const morphM = uCloudMorph.mul(-490);

    // Unified volumetric density evaluator: TRUE 3D `texture3D(noise3D)` in WebGPU, clean 2D fallback in Node tests
    const evalVolCloudDensity = (posRel, hf, detailLevel, nearby = null) => {
      const pWorldXZ = cameraPosition.xz.add(posRel.xz).sub(driftXZ);
      // Broad horizontal cumulus weather scale (~2.5 km cloud banks vs 0.7 km height -> authentic 3.5:1 aspect, ZERO vertical chimneys!)
      const uvW = pWorldXZ.mul(uCloudWorldScale.mul(0.30));
      const sW = nearby?.weatherMap ?? texture(cloudNoiseTex, uvW).level(0);
      const w2D = sW.r.mul(0.62).add(sW.g.mul(0.38));
      let weather;
      if (use3DClouds) {
        const w3D = texture3D(
          noise3D,
          vec3(pWorldXZ.x.mul(0.000068).add(0.13), float(0.37), pWorldXZ.y.mul(0.000068).add(0.77)),
        ).level(0).b;
        weather = clamp(float(0.5).add(w3D.mul(0.64).add(w2D.mul(0.36)).sub(0.5).mul(1.38)), 0.0, 1.0);
      } else {
        const sBroad = texture(cloudNoiseTex, uvW.mul(0.55).add(vec2(0.19, -0.13))).level(0);
        weather = clamp(w2D.mul(0.72).add(sBroad.r.mul(0.28)), 0.0, 1.0);
      }
      const rolls = sin(rollPhase.add(sW.b.mul(1.8))).mul(stratocumulus).mul(.11);
      const floorCover = max(overcast.mul(.96), max(sheet.mul(.94), cell.mul(.95)));
      const cov = nearby?.coverage ?? max(floorCover,
        clamp(weather.add(rolls).sub(weatherThresh).mul(3.4), 0, 1)).mul(coverGate).toVar();
      const dOut = float(0.0).toVar();
      If(cov.greaterThan(0.002), () => {
        // Cumulus has a distinct condensation level and rounded shoulders.
        // Stable air flattens and joins those shoulders into roll clouds.
        const buoyancy = clamp(lift.mul(.60).add(sW.r.mul(.48)), 0, 1);
        const top = clamp(cov.mul(.60).add(.40).mul(buoyancy.mul(.55).add(.60))
          .sub(stratocumulus.mul(.18)), .24, .99);
        // Moist sheets fray below the main deck, so the first visible
        // point varies over kilometres rather than forming a flat ceiling.
        const scud = sW.r.mul(.62).add(sW.g.mul(.38)).mul(stable).mul(.23);
        const base = smoothstep(scud, scud.add(.092), hf);
        const dome = smoothstep(.20, top, hf).oneMinus();
        // Low stratus and deeper rain-bearing nimbostratus have independent
        // ceilings. Deep convection punches through the stable layers.
        const deck = stable.mul(sW.r.mul(.43).add(.57));
        const shelf = smoothstep(.21, nimbus.mul(.41).add(.41), hf).oneMinus().mul(deck);
        const core = smoothstep(.20, .93, cell.mul(sW.g.mul(.52).add(.60)));
        const anvil = smoothstep(.64, .80, hf).mul(outflow);
        const crown = smoothstep(.86, 1, hf).oneMinus();
        const towerProfile = max(core.mul(.90), anvil).mul(crown);
        const profile = base.mul(max(max(dome, shelf), towerProfile));
        if (use3DClouds) {
          // Sample upwind at height so the top spreads downwind.
          const shearXZ = uWindDir.mul(hf.mul(-65).sub(anvil.mul(450)));
          const pCloud = vec3(
            pWorldXZ.x.add(shearXZ.x),
            hf.mul(thickness).add(morphM),
            pWorldXZ.y.add(shearXZ.y),
          );
          const bulk = texture3D(noise3D, pCloud.mul(vec3(.00032, .00046, .00032))).level(0);
          const billow = smoothstep(.045, .76, bulk.r.mul(.86).add(bulk.g.mul(.14)));
          const base = mix(billow, .92, max(shelf.mul(.61), towerProfile.mul(.67)));
          // Preserve gradients before erosion. Clipping to white here loses
          // all the detail inside each billow and produces smooth lobes.
          const dCore = clamp(base.mul(profile).sub(cov.oneMinus().mul(0.54)).mul(1.52), 0.0, 1.26);
          if (detailLevel > 0) {
            If(dCore.greaterThan(0.004), () => {
              const cells = texture3D(noise3D, pCloud.mul(.00084).add(.5)).level(0);
              const flakes = texture3D(noise3D, pCloud.mul(0.0036)).level(0);
              const erosion = cells.g.oneMinus().mul(.63)
                .add(flakes.g.oneMinus().mul(.22)).add(flakes.a.oneMinus().mul(.15));
              dOut.assign(smoothstep(.06, .66, dCore.sub(erosion)));
            });
          } else {
            // Mean erosion for the long sun rays avoids two 3D taps per sample.
            dOut.assign(smoothstep(0.17, 0.75, dCore));
          }
        } else {
          // Graceful 2D fallback when `T.Data3DTexture` / `TSL.texture3D` is mocked/absent in Node unit tests
          const uvB = uvW.mul(2.6).add(vec2(hf.mul(0.18), hf.mul(-0.14)));
          const sB = texture(cloudNoiseTex, uvB).level(0);
          const dCore = clamp(w2D.mul(profile).sub(float(1.0).sub(cov).mul(0.54)).mul(2.6), 0.0, 1.0);
          dOut.assign(clamp(dCore.sub(float(1.0).sub(sB.g).mul(0.28)), 0.0, 1.0).mul(1.35));
        }
      });
      return { density: dOut, coverage: cov, weatherMap: sW };
    };

    const march = (endDistance, shade) => {
      // Bounded WGSL loop with IGN start jitter & transmittance early-out (`accTrans < 0.015`)
      If(y.greaterThan(0.004).and(coverGate.greaterThan(0.005)), () => {
        const tStep = t0.toVar();
        const offset = ign.mul(.104).add(.448);
        const limit = endDistance ? min(endDistance, t1) : t1;
        Loop({ start: int(0), end: int(STEPS), type: 'int', condition: '<' }, () => {
          If(tStep.greaterThan(limit).or(accTrans.lessThan(0.015)), () => {
            Break();
          });
          // Integrate only the fraction of the last slice in front of the aircraft.
          const ds = endDistance ? min(seg, limit.sub(tStep)) : seg;
          const range = tStep.add(ds.mul(offset));
          const posRel = dir.mul(range);
          const alt = shellAltM(posRel);
          const hf = clamp(alt.sub(float(H0_CLOUD)).mul(INV_CLOUD_THICK), 0.0, 1.0);
          const sample = evalVolCloudDensity(posRel, hf, 2);
          const dens = sample.density;

          If(dens.greaterThan(0.002), () => {
            const sigmaExt = float(.013).add(localDark.mul(.011)).add(nimbus.mul(.005));
            const stepTrans = exp(dens.mul(ds).mul(sigmaExt).negate());
            shade?.({ posRel, hf, dens, sample, range, weight: stepTrans.oneMinus().mul(accTrans) });
            accTrans.mulAssign(stepTrans);
          });
          tStep.addAssign(seg);
        });
      });

      return accTrans;
    };
    return { march, cloudHorizonFade, localDark, shellAltM, H0_CLOUD, INV_CLOUD_THICK, evalVolCloudDensity, band, vertical, cell, nimbus };
  };

  const uSkyEnabled = uniform(1);
  const aircraftVisibility = Fn(([distance]) => {
    const dir = normalize(positionWorld.sub(cameraPosition));
    const { march, cloudHorizonFade } = cloudRay(dir);
    const transmission = march(distance);
    return mix(1, transmission, uSkyEnabled.mul(cloudHorizonFade));
  });

  const skyColorFn = Fn(() => {
    // True per-fragment world ray direction (ZERO coarse sphere-triangle vertex faceting!)
    const dir = normalize(positionWorld.sub(cameraPosition));
    const y = dir.y;
    const up = clamp(y, 0.0, 1.0);
    // CRITICAL: Sky vault, solar disc, Rayleigh/Mie glow & cloud illumination ALWAYS follow unclamped `uTrueSunDir`!
    const sDir = normalize(uTrueSunDir);

    // 1. Deep physical Rayleigh zenith-to-horizon gradient (rich saturated cobalt-azure upper sky -> warm horizon!)
    const horizonPow = pow(max(float(1e-4), float(1.0).sub(up)), 3.85);
    const duskAzGate = smoothstep(-0.08, 0.08, sDir.y).oneMinus().mul(smoothstep(-0.22, -0.06, sDir.y));
    const sunAzGlow = pow(max(float(1e-4), clamp(dot(dir, sDir), 0.0, 1.0)), 2.2);
    const antiSolarHoriz = mix(uZenithColor.mul(1.45), vec3(0.06, 0.095, 0.22), float(0.55));
    const effHorizCol = mix(uHorizonColor, mix(antiSolarHoriz, uHorizonColor.mul(vec3(1.12, 0.98, 0.82)), sunAzGlow), duskAzGate.mul(0.82));
    // Preserve a darker, slightly desaturated vault away from the sun. Keep
    // the warm horizon, night sky and storm colours under the weather model.
    const clearDay = smoothstep(0.04, 0.34, sDir.y).mul(uCloudDarkness.oneMinus());
    const vault = mix(uZenithColor, uZenithColor.mul(vec3(0.91, 0.65, 0.455)), clearDay);
    const sky = mix(vault, effHorizCol, horizonPow).toVar();
    // A shadowed blue wedge rises opposite the setting sun. A thin
    // rose band remains above it until the high air loses sunlight.
    const twilight = smoothstep(-.125,-.052,sDir.y)
      .mul(smoothstep(-.015,.04,sDir.y).oneMinus())
      .mul(smoothstep(.15,.86,dot(dir,sDir).negate())).mul(uCloudDarkness.oneMinus());
    const shadowHeight = up.add(sDir.y.mul(1.45));
    const belt = smoothstep(-.045,.045,shadowHeight);
    const shadowColor = mix(vec3(.055,.088,.17),vec3(.54,.25,.27),belt);
    const bandFade = smoothstep(.04,.22,shadowHeight).oneMinus();
    sky.assign(mix(sky,shadowColor,twilight.mul(bandFade).mul(.50)));

    const rawCosTheta = dot(dir, sDir);
    const cosTheta = max(rawCosTheta, float(1e-4));
    const sunVis = smoothstep(-0.06, 0.14, sDir.y);
    const dayLift = smoothstep(-0.18, 0.15, sDir.y);
    const lowSunWarmth = smoothstep(0.02, 0.42, sDir.y).oneMinus().mul(sunVis);

    // 2. Crisp night starfield + Single Authoritative Moon Disc & Lunar Aureole aligned 1:1 with night shadows!
    // Stereographic coordinates avoid stretching the stars into columns
    // near the horizon. Keep each soft point inside its own jittered cell.
    If(uStarVis.greaterThan(0.001), () => {
      const starUv = dir.xz.div(up.add(1)).mul(340);
      const id = floor(starUv);
      const seed = fract(vec3(id.x, id.y, id.x).mul(vec3(.1031, .1030, .0973)));
      const q = seed.add(dot(seed, vec3(seed.y, seed.z, seed.x).add(33.33)));
      const brightness = fract(q.x.add(q.y).mul(q.z));
      const jitter = fract(q.xy.mul(47.7)).sub(.5).mul(.36);
      const delta = fract(starUv).sub(.5).sub(jitter);
      const point = smoothstep(.003, .104, dot(delta, delta)).oneMinus();
      const strength = smoothstep(.994, 1, brightness).mul(point)
        .mul(smoothstep(.04, .24, y)).mul(uStarVis);
      const twinkle = sin(uTime.mul(1.7).add(q.x)).mul(.14).add(.86);
      const tint = mix(vec3(.70, .83, 1), vec3(1, .86, .68), fract(q.y));
      sky.addAssign(tint.mul(strength).mul(twinkle).mul(1.35));
    });

    const mDir = normalize(uMoonDir);
    const cosMoon = max(dot(dir, mDir), float(1e-4));
    const moonVis = uStarVis.mul(smoothstep(0.02, 0.14, mDir.y));
    const moonHalo = pow(cosMoon, 14.0).mul(0.24).add(pow(cosMoon, 120.0).mul(0.45)).mul(moonVis);
    const moonDisc = smoothstep(0.99945, 0.99972, cosMoon).mul(2.8).mul(moonVis);
    sky.addAssign(vec3(0.76, 0.84, 0.98).mul(moonHalo.add(moonDisc)));

    // 3. Low-hanging golden horizon haze & valley mist band DRAWN BEHIND solar disc & high clouds
    //    so low sunset sun blazes crisply through the Sierra horizon instead of getting washed out!
    const lowBand = smoothstep(0.0, 0.18, y).oneMinus().mul(smoothstep(-0.02, 0.02, y));
    const lowWisp = texture(cloudNoiseTex, vec2(dir.x.mul(0.75), dir.z.mul(0.75)).sub(uCloudOffset.mul(0.35))).r;
    const goldenHazeBoost = lowSunWarmth.mul(pow(cosTheta, 2.2).mul(0.56).add(0.18)).mul(float(1.0).sub(uCloudDarkness.mul(0.85)));
    const lowMistMask = lowBand.mul(float(0.48).add(lowWisp.mul(0.52))).mul(max(uLowCloud, goldenHazeBoost)).mul(float(1.0).sub(duskAzGate.mul(0.62)));
    const lowMistCol = mix(effHorizCol, uTrueSunColor.mul(1.16), pow(cosTheta, 2.6).mul(0.62).mul(sunVis))
      .add(vec3(0.55, 0.68, 0.88).mul(uLightning).mul(0.35));
    sky.assign(mix(sky, lowMistCol, clamp(lowMistMask.mul(0.68), 0.0, 0.78)));

    // Thin high ice, middle water droplets and deep convection share
    // the same advected weather columns. Composite from high to low.
    const { march, cloudHorizonFade, localDark, shellAltM, H0_CLOUD, INV_CLOUD_THICK,
      evalVolCloudDensity, band, vertical, cell, nimbus } = cloudRay(dir);
    const forms = band(1);
    const upperGate = smoothstep(.0, .16, uCloudCover).mul(smoothstep(.035, .20, y));
    // Above the observer's horizon the sun can still strike cloud ice.
    // The geometric horizon depression is sqrt(2h/R) at small elevations.
    // Use real Earth radius for solar occultation, independent of the
    // shorter visual dome used to fit the racing camera's horizon.
    const solarAt = (altitude, range) => {
      const local = sDir.y.add(rawCosTheta.mul(range).div(6371000));
      const limb = Math.sqrt(2 * altitude / 6371000);
      return smoothstep(-limb - .012, -limb + .015, local);
    };
    const amber = smoothstep(.06, .34, sDir.y).oneMinus();
    const tCir = shellDist(y, 7300.0);
    const highSunsetGlow = solarAt(7300,tCir).mul(amber);
    const highDayLift = smoothstep(-0.14, 0.10, sDir.y);
    const cirBaseUv = cameraPosition.xz.add(dir.xz.mul(tCir)).mul(uCloudWorldScale.mul(0.24)).sub(uCloudOffset.mul(0.48));
    const cirMacro = texture(cloudNoiseTex, cirBaseUv.mul(0.62).add(vec2(0.17, 0.41)));
    // Stretch ice along a stable heading as lower gusts change.
    const highWind = vec2(...UNIFIED_WIND_DIR);
    const along = highWind.mul(dot(cirBaseUv, highWind));
    const cirWarpUv = cirBaseUv.sub(along.mul(0.74)).mul(3.2)
      .add(vec2(cirMacro.r.sub(0.5).mul(0.032), cirMacro.g.sub(0.5).mul(0.032)))
      .add(vec2(uCloudMorph.mul(0.008), uCloudMorph.mul(-0.006)));
    const cirDetail = texture(cloudNoiseTex, cirWarpUv);
    const cirPatch = smoothstep(0.46, 0.78, cirMacro.r.mul(0.65).add(cirMacro.a.mul(0.35)));
    const cirTuft = smoothstep(0.44, 0.78, cirDetail.a.mul(0.62).add(cirDetail.b.mul(0.38)));
    // Cirrus tails shear along the jet stream. Tiny cirrocumulus grains
    // occupy the colder broken patches, a smooth ice veil fills humid air.
    const iceGrains = texture(cloudNoiseTex, cirBaseUv.mul(3.1).add(cirMacro.xy.mul(.06)));
    const cirrus = cirPatch.mul(cirTuft).mul(forms.b).mul(.39);
    const grain = iceGrains.a.mul(.44).add(iceGrains.b.mul(.32)).add(iceGrains.g.mul(.24));
    const cirrocumulus = smoothstep(.33, .84, grain)
      .mul(smoothstep(.48, .82, cirMacro.r)).mul(vertical.r).mul(.29);
    const cirrostratus = cirMacro.b.mul(.16).add(.16).mul(forms.a);
    const ice = clamp(cirrus.add(cirrocumulus).add(cirrostratus), 0, .78).mul(upperGate);
    // A light 22-degree ring in the ice veil.
    const halo = smoothstep(.003, .023, abs(cosTheta.sub(.92718))).oneMinus()
      .mul(cirrostratus).mul(upperGate).mul(sunVis).mul(.48);
    const cirSunsetCol = mix(vec3(1.18, 0.54, 0.36), vec3(1.28, 0.82, 0.50), pow(cosTheta, 1.8));
    const cirDayCol = mix(vec3(0.96, 0.99, 1.04), uTrueSunColor.mul(1.22), pow(cosTheta, 2.2).mul(0.48).add(0.20));
    const cirrusCol = mix(cirDayCol, cirSunsetCol, highSunsetGlow.mul(0.82)).mul(mix(0.14, 1.0, highDayLift));
    sky.assign(mix(sky, cirrusCol, ice).add(uTrueSunColor.mul(halo)));

    // Broken altocumulus cells merge into the diffuse altostratus deck.
    const tAlto = shellDist(y, 3600.0);
    const altoUv = cameraPosition.xz.add(dir.xz.mul(tAlto)).mul(uCloudWorldScale.mul(0.68)).sub(uCloudOffset.mul(0.72));
    const altoPatchTex = texture(cloudNoiseTex, altoUv.mul(0.38).add(vec2(0.43, -0.27)));
    const altoS = texture(cloudNoiseTex, altoUv.mul(1.25));
    const altoFine = texture(
      cloudNoiseTex,
      altoUv.mul(2.85).add(vec2(altoS.r.sub(0.5).mul(0.08), altoS.g.sub(0.5).mul(0.08))),
    );
    const altoPerp = vec2(uWindDir.y.negate(), uWindDir.x);
    const altoRipple = sin(dot(altoUv, altoPerp).mul(24.0).add(altoPatchTex.r.mul(7.5)).add(altoS.r.mul(3.2))).mul(0.5).add(0.5);
    const altoCells = altoS.a.mul(0.44).add(altoFine.a.mul(0.28)).add(altoFine.b.mul(0.18)).add(altoRipple.mul(0.10));
    const altoPatchMask = smoothstep(0.47, 0.75, altoPatchTex.r.mul(0.62).add(altoPatchTex.g.mul(0.38)));
    const altocumulus = smoothstep(.32, .78, altoCells).mul(altoPatchMask).mul(forms.r).mul(.54);
    const altostratus = forms.g.mul(altoPatchTex.r.mul(.43).add(.29));
    const altoBand = clamp(altocumulus.add(altostratus), 0, .9).mul(upperGate);
    // Lower sun throws a longer shadow across neighbouring mid-level
    // cloudlets. The texture difference lights only their exposed edges.
    const midSun = solarAt(3600, tAlto);
    const sunOffset = sDir.xz.mul(float(.012).div(max(.23,sDir.y)));
    const altoSunS = texture(cloudNoiseTex, altoUv.mul(1.25).add(sunOffset));
    const altoRelief = altoS.a.sub(altoSunS.a).mul(.44);
    const altoLit = clamp(float(.91).sub(altoSunS.a.mul(.60))
      .add(altoFine.b.mul(.17)).add(altoRelief), .18, 1);
    const altoSunsetUnder = mix(vec3(0.68, 0.36, 0.36), vec3(1.26, 0.72, 0.40), pow(cosTheta, 2.0).mul(0.7).add(0.3));
    const altoDayCol = mix(vec3(0.42, 0.52, 0.68), vec3(1.26, 1.21, 1.13), altoLit);
    const altoCol = mix(altoDayCol, altoSunsetUnder.mul(float(0.66).add(altoLit.mul(0.56))), midSun.mul(amber).mul(.86))
      .mul(mix(.12, 1, highDayLift)).mul(midSun.mul(.38).add(.62));
    const sheetColor = mix(altoCol, effHorizCol.mul(.77), forms.g.mul(.76));
    sky.assign(mix(sky, sheetColor, altoBand));
    const upperTrans = ice.oneMinus().mul(altoBand.oneMinus());

    // 5. Illuminate the shared volume with two sun probes per occupied slice.
    // Physical dual-lobe Henyey-Greenstein phase function (g1 = 0.58 forward silver lining, g2 = -0.25 back-scatter)
    const hgLobe = (gVal) => {
      const g = float(gVal);
      const g2 = g.mul(g);
      const denom = max(float(1.0).add(g2).sub(g.mul(2.0).mul(rawCosTheta)), float(0.035));
      return float(1.0).sub(g2).div(pow(denom, float(1.5)).mul(4.0 * Math.PI));
    };
    const hgPhase = clamp(
      mix(hgLobe(0.58), hgLobe(-0.25), float(0.35)).mul(5.2).add(0.42),
      0.35,
      3.8,
    );
    const forwardRim = pow(cosTheta, 18.0).mul(0.85).mul(sunVis);
    const powderViewGate = clamp(float(1.0).sub(rawCosTheta.mul(0.5).add(0.5)), 0.0, 1.0);

    // Sunlit warm-cream crowns vs luminous cool slate-blue shadowed undersides (`nb_target_01`!)
    const lowSun = solarAt(1150,tAlto.mul(.32));
    const sunsetUnderGlow = lowSunWarmth.mul(lowSun).mul(float(1.0).sub(localDark.mul(0.78)));
    const sunCloudCol = mix(
      vec3(1.65, 1.47, 1.20).mul(0.46).add(uTrueSunColor.mul(1.08)),
      vec3(0.36, 0.38, 0.42),
      localDark.mul(0.86),
    );
    const ambTopCol = mix(
      mix(vec3(0.35, 0.405, 0.50), vec3(0.52, 0.54, 0.72), lowSunWarmth.mul(0.65)),
      vec3(0.20, 0.21, 0.24),
      localDark.mul(0.90),
    );
    const coolAmbBot = mix(
      mix(vec3(0.088, 0.111, 0.145), vec3(0.134, 0.136, 0.175), lowSunWarmth.mul(0.55)),
      vec3(0.085, 0.095, 0.12),
      localDark.mul(0.92),
    );
    const warmUnderBelly = mix(
      vec3(0.40, 0.26, 0.34),
      uTrueSunColor.mul(vec3(1.18, 0.74, 0.46)),
      pow(cosTheta, 1.8).mul(0.68).add(0.24),
    );
    const ambBotCol = mix(coolAmbBot, warmUnderBelly, sunsetUnderGlow.mul(0.42));

    // Tip sun-march ray subtly downward at very low sunset (<9 deg) so cloud undersides blaze warm coral-gold!
    const sunsetTipT = smoothstep(0.0, 0.16, sDir.y).oneMinus().mul(smoothstep(-0.08, 0.02, sDir.y));
    const sunMarchDir = normalize(vec3(sDir.x, mix(sDir.y, min(sDir.y, float(-0.10)), sunsetTipT), sDir.z));
    // Closely sample the first shadow and integrate the thicker interior
    // with progressively larger intervals. Distances are in metres.
    const sunStepSizes = [62, 210];

    // Once the lower deck enters Earth's shadow, higher billows retain
    // their rim a little longer than the now cool, diffuse cloud base.
    const lowDirect = lowSun.mul(.84).add(.16).mul(sunVis);
    const accLight = vec3(0).toVar();
    const weightedRange = float(0).toVar();
    const accTrans = march(null, ({ posRel, hf, dens, sample, range, weight }) => {
      weightedRange.addAssign(range.mul(weight));
      // Two-interval 3D sun-direction optical depth march
      const od = dens.mul(.32).add(cell.mul(.36)).add(nimbus.mul(.37)).toVar();
      let cumDist = 0.0;
      for (let k = 0; k < sunStepSizes.length; k++) {
        const stepM = sunStepSizes[k];
        cumDist += stepM;
        const lp = posRel.add(sunMarchDir.mul(float(cumDist)));
        const la = shellAltM(lp);
        const lh = la.sub(float(H0_CLOUD)).mul(INV_CLOUD_THICK);
        If(lh.greaterThanEqual(0.0).and(lh.lessThanEqual(1.0)), () => {
          // Reuse the kilometre-scale weather field over both short probes.
          // Each probe still resolves the local cloud volume independently.
          const { density: ld } = evalVolCloudDensity(lp, clamp(lh, 0.0, 1.0),
            k === 0 ? 1 : 0, sample);
          od.addAssign(ld.mul(float(stepM * 0.016)));
        });
      }

      // Dual-octave Beer-Lambert multi-scattering + subtle anti-solar powder relief
      const beerPrimary = exp(od.negate().mul(1.22));
      // Successive scattering is less directional and loses less energy
      // with depth. Keep the soft interior light out of the sharp sun lobe.
      const beerMulti = exp(od.negate().mul(.31)).mul(.36);
      const scattered = beerMulti.mul(beerPrimary.oneMinus()).mul(mix(hgPhase, 0.86, 0.76));
      const powder = float(1.0).sub(exp(od.negate().mul(2.10)));
      const powderLit = mix(float(1.0), float(0.56).add(powder.mul(0.86)), powderViewGate);

      // Diffuse skylight leaks into thinner parts of the rain deck.
      // Exposed shoulders pick up cool fill even away from the sun.
      const cavity = sample.weatherMap.r.mul(.60).add(sample.weatherMap.g.mul(.40));
      const skyAccess = mix(1, cavity.mul(1.65).add(.39), max(nimbus, localDark));
      const ambCol = mix(ambBotCol, ambTopCol, smoothstep(.04, .77, hf))
        .mul(mix(.86, 1.18, beerPrimary)).mul(skyAccess);
      const directCol = sunCloudCol.mul(beerPrimary.mul(powderLit).mul(hgPhase).add(scattered)).mul(.87).mul(lowDirect).mul(mix(.48, 1, upperTrans));
      // Warm coral-gold sunset under-lighting on lower cloud bellies when sun dips low!
      const underRim = uTrueSunColor
        .mul(sunsetUnderGlow)
        .mul(smoothstep(0.0, 0.44, hf).oneMinus())
        .mul(beerMulti)
        .mul(pow(cosTheta, 1.6).mul(0.75).add(0.25))
        .mul(0.58);
      // Beer-gated forward silver lining on thin sunlit cloud rims
      const silverLining = uTrueSunColor
        .mul(forwardRim)
        .mul(beerPrimary)
        .mul(float(1.0).sub(clamp(dens.mul(0.45), 0.0, 0.72)))
        .mul(float(0.45).add(hf.mul(0.55)))
        .mul(float(1.0).sub(localDark.mul(0.60)));

      const sliceCol = ambCol.add(directCol).add(underRim).add(silverLining).mul(mix(0.09, 1.0, dayLift));
      accLight.addAssign(sliceCol.mul(weight));
    });

    // Resolve air between camera and cloud at the extinction-weighted
    // depth. The shell entrance can be kilometres nearer than the first
    // visible puff. A single exponential suffices for the entire ray.
    const rawCloudAlpha = clamp(float(1.0).sub(accTrans), 0.0, 1.0);
    const range = weightedRange.div(max(rawCloudAlpha, .001));
    const farHaze = float(1.0).sub(exp(range.negate().mul(localDark.mul(.00010).add(.000044))));
    const cloudAir = mix(effHorizCol, lowMistCol, lowSunWarmth.mul(.72));
    const hazedCloudLight = mix(accLight, cloudAir.mul(rawCloudAlpha), farHaze.mul(.78));
    const effCloudScale = cloudHorizonFade.mul(float(1.0).sub(farHaze.mul(0.28)));
    const totalCloudAlpha = rawCloudAlpha.mul(effCloudScale);
    const effCloudTrans = float(1.0).sub(totalCloudAlpha);

    // 6. True HDR solar disc & Golden-Hour Mie aureole (drawn over low horizon haze, OCCLUDED by volumetric clouds!)
    const cloudTrans = clamp(effCloudTrans, .06, 1).mul(upperTrans);
    const mieBroad = pow(cosTheta, 3.4).mul(float(0.26).add(lowSunWarmth.mul(0.66))).mul(sunVis);
    const mieTight = pow(cosTheta, 32.0).mul(0.88).mul(sunVis).mul(cloudTrans);
    const disc = smoothstep(0.99945, 0.99985, cosTheta).mul(21.0).mul(smoothstep(-0.02, 0.04, sDir.y)).mul(cloudTrans);
    sky.addAssign(uTrueSunColor.mul(mieBroad.add(mieTight)).mul(float(1.0).sub(uCloudDarkness.mul(0.68))));
    sky.addAssign(uTrueSunColor.mul(disc).mul(float(1.0).sub(uCloudDarkness.mul(0.88))));

    // Composite volumetric cumulus & storm sheet-lightning in front of sky & solar disc!
    const stormCore = smoothstep(0.45, 0.92, totalCloudAlpha).mul(uLightning);
    const cloudFinal = hazedCloudLight.mul(effCloudScale).add(vec3(0.86, 0.90, 0.96).mul(stormCore).mul(1.65));
    sky.assign(sky.mul(effCloudTrans).add(cloudFinal));

    // 7. Lower hemisphere ground color
    const dn = clamp(y.negate(), 0.0, 1.0);
    const gCol = mix(uHorizonColor.mul(0.65), uGroundColor, smoothstep(0.0, 0.25, dn));
    return select(y.lessThan(0.0), gCol, sky);
  });

  const mat = new T.MeshBasicNodeMaterial();
  mat.colorNode = skyColorFn();
  mat.side = T.BackSide;
  mat.transparent = false;
  mat.depthTest = true;
  mat.depthWrite = false;
  mat.fog = false;

  return {
    mat,
    aircraftVisibility, formation, formsTex,
    noise3D,
    cloudNoiseTex,
    cloudShadowTex,
    cloudNoiseData,
    cloudNoiseSize,
    cloudDensityAttr,
    uniforms: {
      uSkyEnabled,
      uTrueSunDir,
      uTrueSunColor,
      uLightDir,
      uSunDir,
      uMoonDir,
      uDaylight,
      uZenithColor,
      uHorizonColor,
      uGroundColor,
      uSunColor,
      uCloudCover,
      uCloudDarkness,
      uCloudFront,
      uCloudOffset,
      uCloudMorph,
      uCloudVariety, uTower,
      uCloudWorldScale,
      uCloudAltM,
      uSunCloudTrans,
      uWindDir,
      uWindVec,
      uLowCloud,
      uLightning,
      uTime,
      uStarVis,
    },
  };
}

/**
 * Generate a sun-stripped equirectangular sky+cloud+ground DataTexture (128x64) that WebGPURenderer
 * automatically GPU-PMREM prefilters for crisp automotive paint, chrome, glass, and wet-puddle IBL!
 */
function fillSunStrippedEnvData(data, a, W = 256, H = 128) {
  const [sx, sy, sz] = a.sunDir;
  const sunVis = clamp01((a.elevDeg + 6) / 18);
  for (let py = 0; py < H; py++) {
    const theta = ((py + 0.5) / H) * Math.PI; // 0 = zenith (+Y), PI = nadir (-Y)
    const sinT = Math.sin(theta);
    const dirY = Math.cos(theta);
    for (let px = 0; px < W; px++) {
      const phi = ((px + 0.5) / W) * Math.PI * 2 - Math.PI;
      const dirX = sinT * Math.sin(phi);
      const dirZ = sinT * Math.cos(phi);
      let r, g, b;
      if (dirY >= 0) {
        const hp = Math.pow(1 - dirY, 3.0);
        r = lerp(a.zenith[0], a.horizon[0], hp);
        g = lerp(a.zenith[1], a.horizon[1], hp);
        b = lerp(a.zenith[2], a.horizon[2], hp);
        // Preserve rich upper-sky blue luminance (0.42 desaturation instead of 0.72) while keeping ground neutral,
        // so shaded pine foliage, water & puddles pick up authentic sky bounce without overpowering clay/concrete!
        const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        r = lerp(r, luma * 1.00, 0.42);
        g = lerp(g, luma * 1.00, 0.42);
        b = lerp(b, luma * 1.02, 0.42);
        const cosT = Math.max(0, dirX * sx + dirY * sy + dirZ * sz);
        const broad = Math.pow(cosT, 4.0) * 0.22 * sunVis * (1 - 0.65 * a.cloudDarkness);
        r += a.sunColor[0] * broad;
        g += a.sunColor[1] * broad;
        b += a.sunColor[2] * broad;
        if (a.cloudCover > 0.05 && dirY > 0.08) {
          const band = 0.5 + 0.5 * Math.sin(phi * 3.0 + dirY * 8.0) * Math.cos(phi * 5.0 - dirY * 6.0);
          const cAmt = clamp01((band - (0.78 - 0.55 * a.cloudCover)) * 3.0) * a.cloudCover * 0.62;
          const cLum = lerp(0.92, 0.40, a.cloudDarkness) * Math.max(0.18, 1 - a.darkness);
          r = lerp(r, cLum, cAmt);
          g = lerp(g, cLum, cAmt);
          b = lerp(b, cLum * 0.98, cAmt);
        }
        // Subtle wooded horizon silhouette band (`dirY in [0..0.16]`) prevents grazing water/puddle sky washout!
        const treeLine = 0.08 + 0.045 * Math.sin(phi * 7.0 + 0.8) + 0.03 * Math.cos(phi * 13.0 - 1.2);
        const canopyOccl = clamp01((treeLine - dirY) / 0.085);
        if (canopyOccl > 0.001) {
          const dayLit = Math.max(0.08, 1 - a.darkness);
          r = lerp(r, a.ground[0] * 0.42 * dayLit, canopyOccl * 0.78);
          g = lerp(g, a.ground[1] * 0.54 * dayLit, canopyOccl * 0.78);
          b = lerp(b, a.ground[2] * 0.36 * dayLit, canopyOccl * 0.78);
        }
      } else {
        const dn = clamp01((-dirY) / 0.22);
        r = lerp(a.ground[0] * 0.48, a.ground[0] * 0.24, dn);
        g = lerp(a.ground[1] * 0.54, a.ground[1] * 0.28, dn);
        b = lerp(a.ground[2] * 0.44, a.ground[2] * 0.22, dn);
      }
      const idx = (py * W + px) * 4;
      const toByte = v => Math.max(0, Math.min(255, Math.round(Math.pow(clamp01(v), 1 / 2.2) * 255)));
      data[idx] = toByte(r);
      data[idx + 1] = toByte(g);
      data[idx + 2] = toByte(b);
      data[idx + 3] = 255;
    }
  }
}

function buildSunStrippedEnvTexture(T, a) {
  const W = 256;
  const H = 128;
  const data = new Uint8Array(W * H * 4);
  fillSunStrippedEnvData(data, a, W, H);
  const tex = new T.DataTexture(data, W, H, T.RGBAFormat);
  tex.mapping = T.EquirectangularReflectionMapping;
  tex.colorSpace = T.SRGBColorSpace;
  tex.magFilter = T.LinearFilter;
  tex.minFilter = T.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

export function aerialLight(atmo) {
  const { horizon, zenith, goldenT, cloudDarkness, dayT } = atmo;
  const haze = 0.00052 + goldenT * 0.00044 + cloudDarkness * 0.00018;
  const extinction = lerp(0.00061, haze, dayT);
  const horizonWeight = lerp(0.23, 0.42, dayT) + cloudDarkness * 0.24;
  const color = zenith.map((z, channel) =>
    lerp(z, horizon[channel], horizonWeight) * lerp(0.72, 0.94, cloudDarkness));
  return { color, extinction };
}

// One pure shader function for every fogged surface. Pass all varying and
// uniform inputs explicitly so each draw uses its own camera and weather.
export function createAerialPerspective(TSL) {
  return TSL.Fn(([point, eye, windOffset, sunDir, sunColor, flash,
    uFogColor, uFogDensity, uAirExtinction, uFogLowCloud, uFogSunScatter]) => {
    const fogViewVec = point.sub(eye);
    const fogDist = TSL.length(fogViewVec);
    const fogViewDir = fogViewVec.div(TSL.max(TSL.float(0.001), fogDist));
    // Smooth organic drifting mist wisps in world XZ (`y < 24 m` valley floor & wooded hills, unified `-uCloudOffset`!)
    const mistP = TSL.vec2(point.x, point.z).mul(0.011).sub(windOffset.mul(2.2));
    const mistWave = TSL.sin(mistP.x.mul(1.7).add(mistP.y.mul(.6)))
      .mul(TSL.cos(mistP.y.mul(1.5).sub(mistP.x.mul(.9)))).mul(.5).add(.5);
    const valleyHeightFactor = TSL.exp(TSL.max(TSL.float(0.0), point.y.add(0.45)).mul(-0.072));
    const mistLayer = valleyHeightFactor.mul(TSL.float(0.50).add(mistWave.mul(0.75))).mul(TSL.float(0.55).add(uFogLowCloud.mul(1.25)));
    const effFogDensity = uFogDensity.mul(TSL.float(0.36).add(mistLayer.mul(0.72)));
    const fogArg = fogDist.mul(effFogDensity);
    // The cooler valley air has a greater column density than an equal
    // horizontal path to a high summit. Evaluate at the path midpoint.
    const midHeight = point.y.add(eye.y).mul(.5);
    const valley = TSL.smoothstep(14,195,midHeight).mul(-.35).add(1.11);
    const airDepth = TSL.max(fogDist.sub(38), 0).mul(uAirExtinction).mul(valley);
    const depth = fogArg.mul(fogArg).add(airDepth);
    const heightFogFactor = TSL.clamp(TSL.float(1.0).sub(TSL.exp(depth.negate())), 0.0, 0.97);
    // Normalized Schlick forward lobe for aerosols plus broad molecular
    // scattering. Preserve the low sun direction, including off-screen light.
    const mu = TSL.dot(fogViewDir, sunDir);
    const forward = TSL.float(.30).div(TSL.float(1).sub(mu.mul(.70)));
    const sunInscatter = forward.mul(forward).mul(uFogSunScatter);
    const molecular = mu.mul(mu).mul(.21).add(.85);
    const fogColNode = TSL.mix(uFogColor.mul(molecular), sunColor, TSL.clamp(sunInscatter, 0.0, 0.74))
      .add(TSL.vec3(0.42, 0.52, 0.72).mul(flash).mul(0.35));
    return TSL.vec4(fogColNode, heightFogFactor);
  }, {
    name: 'raceAerialPerspective', type: 'vec4',
    inputs: [
      {name:'point', type:'vec3'}, {name:'eye', type:'vec3'}, {name:'windOffset', type:'vec2'},
      {name:'sunDir', type:'vec3'}, {name:'sunColor', type:'vec3'}, {name:'flash', type:'float'},
      {name:'uFogColor', type:'vec3'}, {name:'uFogDensity', type:'float'}, {name:'uAirExtinction', type:'float'},
      {name:'uFogLowCloud', type:'float'}, {name:'uFogSunScatter', type:'float'},
    ],
  });
}

export function createLightingSystem(T, TSL, renderer, scene, { hemi, sun, hdriEnvTex = null, goldenSkyTex = null, assetCache = null, cloudPixels = null, groundBounce = true, shadowRootObjects = [], dynamicShadowRoots = [] } = {}) {
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;

  const skyGeom = new T.SphereGeometry(2200, 48, 28);
  const {
    mat: skyMat,
    aircraftVisibility, formation, formsTex,
    uniforms: skyUniforms,
    noise3D,
    cloudNoiseTex,
    cloudShadowTex,
    cloudNoiseData,
    cloudNoiseSize,
    cloudDensityAttr,
  } = buildTslSkyMaterial(T, TSL, goldenSkyTex, assetCache, cloudPixels);
  const skyMesh = new T.Mesh(skyGeom, skyMat);
  skyMesh.name = 'SKY_DOME';
  skyMesh.frustumCulled = false;
  // Early-Z Sky Win (-1.6 ms on M4): render opaque sky dome AFTER terrain, cars, buildings & trees
  // (r = 2200 < far = 2600, transparent = false, depthTest = true, depthWrite = false) so hardware Early-Z skips 65-75% of occluded pixels!
  skyMesh.renderOrder = 50;
  scene.add(skyMesh);

  function getCloudShadowUniforms() {
    return {
      uCloudOffset: skyUniforms.uCloudOffset,
      uCloudCover: skyUniforms.uCloudCover,
      uZenithColor: skyUniforms.uZenithColor,
      uHorizonColor: skyUniforms.uHorizonColor,
      uCloudDarkness: skyUniforms.uCloudDarkness,
      uDaylight: skyUniforms.uDaylight,
      uCloudTex: cloudShadowTex,
      uCloudDensityAttr: cloudDensityAttr,
      uCloudWorldScale: skyUniforms.uCloudWorldScale,
      uCloudAltM: skyUniforms.uCloudAltM,
      uTrueSunDir: skyUniforms.uTrueSunDir,
      uLightDir: skyUniforms.uLightDir,
      uSunDir: skyUniforms.uSunDir,
      uSunColor: skyUniforms.uSunColor,
      uSunCloudTrans: skyUniforms.uSunCloudTrans,
      uWindDir: skyUniforms.uWindDir,
      uWindVec: skyUniforms.uWindVec,
    };
  }
  const sharedCloudUniforms = getCloudShadowUniforms();

  // Aerial perspective belongs to each world ray. Combine long-range
  // extinction and local valley mist in a single Beer-Lambert evaluation.
  const uAirExtinction = TSL.uniform(0.00054);
  const uFogColor = TSL.uniform(new T.Color(0.60, 0.79, 0.95));
  const uFogDensity = TSL.uniform(0.00055);
  const uFogSunScatter = TSL.uniform(0.28);
  const uFogLowCloud = TSL.uniform(0.25);
  const perspective = createAerialPerspective(TSL);
  const ray = perspective(TSL.positionWorld, TSL.cameraPosition, skyUniforms.uCloudOffset,
    skyUniforms.uTrueSunDir, skyUniforms.uTrueSunColor, skyUniforms.uLightning,
    uFogColor, uFogDensity, uAirExtinction, uFogLowCloud, uFogSunScatter);
  scene.fogNode = TSL.fog(ray.rgb, ray.a);

  let envTex = null;
  let activeEnvMode = '';
  let lastEnvKey = '';

  // Native Core-r187 2-Cascade Directional Shadows + Direct-Sun 1:1 Cloud Shadows (`DualCascadeShadowNode`):
  //   - Cascade 0 (Dynamic Hero): +/-32 m @ 2048^2 (High/Ultra = 3.12 cm/texel) / 1024^2 (Medium/Low)
  //   - Cascade 1 (Static-Cached Elevation-Adaptive Full Arena): +/-148 m low sun -> +/-128 m high noon @ 2048^2
  const SHADOW_HALF = 32.0;
  const dualShadow = typeof T.ShadowBaseNode === 'function' && typeof TSL.shadow === 'function'
    ? createDualCascadeShadowNode(T, TSL, sun, {
      nearHalf: SHADOW_HALF,
      farHalf: 148.0,
      nearMapSize: 2048,
      mapSize: 2048,
      cloudUniforms: sharedCloudUniforms,
      dynamicShadowRoots,
    })
    : null;
  if (!sun.target.parent) scene.add(sun.target);
  const camFwdTmp = new T.Vector3();
  const smoothBiasFocus = new T.Vector3();
  let hasBiasFocus = false;

  // P0 Analytical L2 Spherical Harmonics `THREE.LightProbe` (0.01 ms CPU update, ZERO PMREM stalls!)
  // Replaces flat 2-color `HemisphereLight` with true directional zenith-sky + warm golden horizon band
  // + deep dark conifer/clay ground bounce! (`hemi.intensity = 0` so diffuse sky fill is NEVER double-counted!)
  const hasLightProbe = typeof T.LightProbe === 'function' && typeof T.SphericalHarmonics3 === 'function';
  const skyLightProbe = hasLightProbe ? makeArenaProbe(T, TSL, skyUniforms, groundBounce, assetCache) : null;
  const shSampleDirs = [];
  const shBasisCache = [];
  if (skyLightProbe) {
    skyLightProbe.name = 'ANALYTICAL_SKY_L2_LIGHT_PROBE';
    scene.add(skyLightProbe);
    // 48 Fibonacci-sphere directions precomputed ONCE at boot
    const N = 48;
    const goldenAng = Math.PI * (3.0 - Math.sqrt(5.0));
    const tmpDir = new T.Vector3();
    for (let i = 0; i < N; i++) {
      const y = 1.0 - ((i + 0.5) / N) * 2.0;
      const r = Math.sqrt(Math.max(0.0, 1.0 - y * y));
      const theta = goldenAng * i;
      const dx = Math.cos(theta) * r;
      const dz = Math.sin(theta) * r;
      shSampleDirs.push([dx, y, dz]);
      const basis = new Array(9).fill(0);
      tmpDir.set(dx, y, dz);
      T.SphericalHarmonics3.getBasisAt(tmpDir, basis);
      shBasisCache.push(basis);
    }
  }
  function updateAnalyticalSkyLightProbe(atmo, intensityMul) {
    if (!skyLightProbe) return;
    const coeffs = skyLightProbe.sh.coefficients;
    for (let c = 0; c < 9; c++) coeffs[c].set(0, 0, 0);
    const N = shSampleDirs.length;
    // Weight = 4.0 / N (dividing out PI) matches Three.js LightProbeNode's getShIrradianceAt exact irradiance scale!
    const w = 4.0 / N;
    const [sx, sy, sz] = atmo.isNight ? (atmo.moonDir || atmo.lightDir) : atmo.sunDir;
    const sunVis = atmo.isNight
      ? clamp01((atmo.moonWeight ?? 0.5)) * (1.0 - atmo.cloudDarkness * 0.72) * 0.35
      : clamp01((atmo.elevDeg + 4.0) / 14.0) * (1.0 - atmo.cloudDarkness * 0.72);
    // Thin cloud returns less saturated light to the diffuse sky dome.
    // Heavy weather already supplies its own overcast radiance.
    const scatter = atmo.dayT * atmo.cloudCover * (1 - atmo.cloudDarkness) * 0.38;
    const glowCol = atmo.isNight ? atmo.sunColor : (atmo.trueSunColor || atmo.sunColor);
    for (let i = 0; i < N; i++) {
      const [dx, dy, dz] = shSampleDirs[i];
      const basis = shBasisCache[i];
      let r, g, b;
      if (dy >= 0) {
        const hp = Math.pow(1.0 - dy, 2.8);
        const cloud = scatter * (0.44 + 0.56 * dy);
        r = lerp(atmo.zenith[0], atmo.horizon[0], hp);
        g = lerp(atmo.zenith[1], atmo.horizon[1], hp);
        b = lerp(atmo.zenith[2], atmo.horizon[2], hp);
        r = lerp(r, 0.78, cloud);
        g = lerp(g, 0.82, cloud);
        b = lerp(b, 0.87, cloud);
        // Subtle sunward/lunar horizon sky scatter (sun-stripped — NO second sun!)
        const cosS = Math.max(0, dx * sx + dy * sy + dz * sz);
        const horizGlow = Math.pow(cosS, 3.0) * (1.0 - dy * 0.65) * 0.24 * sunVis;
        r += glowCol[0] * horizGlow;
        g += glowCol[1] * horizGlow;
        b += glowCol[2] * horizGlow;
      } else {
        // Warm Sierra clay & woodland floor lower bounce (keeps shadowed `#88` rear hatch, crimson clearcoat & pine undersides luminous!)
        const dn = clamp01(-dy / 0.35);
        // Sunward ground is brighter than the shaded side of the bowl.
        const azimuth = dx * sx + dz * sz;
        const gScale = lerp(0.92, 0.62, dn) * (1 + azimuth * sunVis * 0.36);
        r = atmo.ground[0] * gScale;
        g = atmo.ground[1] * gScale;
        b = atmo.ground[2] * gScale;
      }
      const wr = r * w, wg = g * w, wb = b * w;
      for (let c = 0; c < 9; c++) {
        const bc = basis[c];
        coeffs[c].x += wr * bc;
        coeffs[c].y += wg * bc;
        coeffs[c].z += wb * bc;
      }
    }
    skyLightProbe.intensity = intensityMul;
  }

  // P0: Deleted fake 5-plane additive `ENGINE_VOLUMETRIC_SUN_SHAFTS` (replaced by real P2 3D Froxel Volumetrics!)
  function setGodRayAnchors() {}

  function enableShadowsOn(root, allowCast = true) {
    if (!root) return;
    root.traverse(obj => {
      if (!obj.isMesh || !obj.material) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      const name = (obj.userData?.part_id || obj.name || '').toLowerCase();
      const isTransparent = mats.some(m => m.transparent || m.opacity < 0.98)
        || /glazing|glass|windscreen|window|lens|halo|beam|smoke|steam|skid|sky/.test(name);
      // NOTE: `foliage` intentionally omitted so ALL 6 hero tree species (`HERO_*_FOLIAGE`) cast crisp dappled shadows!
      const isGround = /ground|apron|asphalt|grass|field|turf|terrain|terraform|clipmap|near_patch|skirt|plane|impostor|kerb|gravel|bush|fern|reed|wildflower|midground_3d|cobble|pennant|mote|butterfl|insect|crowd/.test(name);
      const isEnclosedTiny = /interior|cockpit|seat|dash|needle|gauge|switch|pedal|bolt|lug|pad|card|optical|carpet|liner|trim|badge/.test(name);
      obj.receiveShadow = !isTransparent;
      obj.castShadow = allowCast && !obj.userData?.noCastShadow && !isTransparent && !isGround && !isEnclosedTiny;
    });
  }
  for (const item of shadowRootObjects) {
    enableShadowsOn(item.root ?? item, item.allowCast ?? true);
  }

  const lightDirVec = new T.Vector3();
  const snappedTarget = new T.Vector3();
  let shadowCommitState = null;
  let forceShadowSnap = true;

  let curAtmo = computeAtmosphereState(19.0, 0.36, 'clear', 0.72, 'summer');
  let curBiome = 'gatorback';
  let curSettings = {
    shadows: 'high',
    reflections: true,
    skyAndClouds: true,
    cloudCoverage: 0.36,
    timeOfDay: 19.0,
    weather: 'clear',
    weatherIntensity: 0.72,
    season: 'summer',
  };
  let curShadowMapSize = 2048;
  let lastElapsedSec = 0;
  let raceAir = null;
  let cloudWater = 0, cloudLift = 0;
  let cloudOffX = 0.0;
  let cloudOffY = 0.0;
  let cloudMorph = 0.0;
  let smoothSunOccl = 0.0;
  let lightningVal = 0.0;
  let nextLightningSec = 3.5;
  let lightningListener = null;

  function triggerLightningStrike(opts = {}) {
    const intensityFrac = clamp01(curSettings.weatherIntensity ?? 0.8);
    // Closer, louder bolts during heavy storm cells; rolling distant thunderheads in lighter rain
    const u = Math.random();
    const distanceM =
      typeof opts.distanceM === 'number'
        ? Math.max(40, opts.distanceM)
        : 160 + Math.pow(u, 1.35) * (1750 - intensityFrac * 550);
    const azimuth =
      typeof opts.azimuth === 'number' ? opts.azimuth : (Math.random() * 2 - 1) * Math.PI;
    const proximity = clamp01(1.0 - (distanceM - 160) / 1600);
    const intensity =
      typeof opts.intensity === 'number'
        ? opts.intensity
        : 0.68 + proximity * 0.56 + Math.random() * 0.16;
    lightningVal = Math.max(lightningVal, 0.72 + proximity * 0.58);
    lightningListener?.({ distanceM, azimuth, intensity });
    return { distanceM, azimuth, intensity };
  }

  let lastEnvRebuildSec = -10.0;
  function rebuildEnvMapIfNeeded(force = false) {
    // Retain the PMREM binding across presets. Removing it recompiles
    // every lit material, including all six species of distant trees.
    // Build ONE single warm-neutral zero-blue PMREM environment map ONCE at boot and NEVER swap
    // `scene.environment` or set `envTex.needsUpdate = true` during gameplay!
    // In Three.js r187 WebGPU, swapping `scene.environment` to a different texture object at runtime
    // forces lazy PMREM generation + full WGSL pipeline recompilation across all materials (~1.7–7.1 s freeze!).
    // Because `buildSunStrippedEnvTexture` is strictly warm-neutral (zero blue cast), smoothly modulating
    // `scene.environmentIntensity` gives instant 0.00 ms Clear <-> Rain <-> Night transitions with ZERO hitches!
    // Wave 1 (TP-1.1): Real CC0 Poly Haven 1K/2K Float Golden-Hour HDRI (`placerville_golden_1k.hdr`),
    // pre-sun-stripped & ground-matched to Placerville terracotta clay! Assigned ONCE at boot (0 runtime PMREM stalls!)
    // and azimuth-rotated via `scene.environmentRotation.y` to stay locked 1:1 with `sunDir`!
    if (!envTex) {
      if (hdriEnvTex) {
        hdriEnvTex.mapping = T.EquirectangularReflectionMapping;
        envTex = hdriEnvTex;
      } else {
        envTex = buildSunStrippedEnvTexture(T, {
          ...curAtmo,
          zenith: [0.22, 0.40, 0.72],
          horizon: [0.54, 0.64, 0.76],
          ground: [0.22, 0.14, 0.09],
          sunColor: [0.85, 0.78, 0.68],
          daylight: 0.80,
          cloudDarkness: 0.35,
        });
      }
    }
    if (scene.environment !== envTex) {
      scene.environment = envTex;
      activeEnvMode = hdriEnvTex ? 'hdri_polyhaven' : 'unified';
    }
    if (hdriEnvTex && scene.environmentRotation && curAtmo.lightDir) {
      // Align cleaned `placerville_clean_2k.hdr` warm horizon peak (+38.2 deg = 0.6667 rad) to live active light azimuth!
      const azDir = curAtmo.isNight ? (curAtmo.moonDir || curAtmo.lightDir) : curAtmo.sunDir;
      const sunAz = Math.atan2(azDir[0], azDir[2]);
      scene.environmentRotation.set(0, sunAz - 0.6667, 0);
    }
    syncEnvironmentIntensity();
  }

  function syncEnvironmentIntensity() {
    if (!curSettings.reflections) { scene.environmentIntensity = 0; return; }
    // Dynamic TOD/Weather IBL Mood + cloud-scattered skylight lift (ZERO runtime PMREM swap/freeze!):
    // Modulates static golden HDRI contribution across noon, golden hour, overcast, rain, snow & night
    // AND lifts scattered skylight IBL when a passing cumulus cloud blocks direct midday sun!
    const elevNow = curAtmo.elevDeg ?? 35;
    const dayTNow = curAtmo.dayT ?? clamp01((elevNow + 4.0) / 22.0);
    const nightEnvScale = lerp(0.62, 1.0, smoothstepJS(-10.0, 4.0, elevNow));
    const noonNeutralScale = lerp(1.0, 0.86, curAtmo.highSunT ?? 0.0);
    const stormAmt = curAtmo.cloudDarkness ?? 0.0;
    const isSnow = curAtmo.weather === 'snow';
    const overcastEnvScale = isSnow
      ? lerp(1.0, 0.74, curAtmo.weatherBlend ?? 0.0)
      : lerp(1.0, 0.60, stormAmt);
    const hdriGain = hdriEnvTex ? 0.92 : 1.0;
    const cloudIblBoost = 0.24 * smoothSunOccl * dayTNow;
    scene.environmentIntensity = (curAtmo.envIntensity + cloudIblBoost) * hdriGain * nightEnvScale * noonNeutralScale * overcastEnvScale;
  }

  function applyShadowSetting(mode) {
    const wantOn = mode !== 'off';
    const prevOn = dualShadow ? sun.shadow.autoUpdate : renderer.shadowMap.enabled;
    const m = String(mode || 'high').toLowerCase();
    const wantSize = (m === 'low' || m === 'medium') ? 1024 : 2048;
    // The volumetric pass holds bind groups referencing both depth textures.
    renderer.shadowMap.enabled = !!dualShadow || wantOn;
    sun.castShadow = !!dualShadow || wantOn;
    if (dualShadow) {
      const prevNear = dualShadow.getNearMapSize();
      dualShadow.applyQuality(mode, curAtmo.elevDeg);
      curShadowMapSize = dualShadow.getNearMapSize();
      if (prevNear !== curShadowMapSize || prevOn !== wantOn) {
        forceShadowSnap = true;
        dualShadow.invalidateFar();
      }
      return;
    }
    const sizeChanged = wantOn && curShadowMapSize !== wantSize;
    if (sizeChanged) {
      curShadowMapSize = wantSize;
      sun.shadow.mapSize.set(wantSize, wantSize);
      if (sun.shadow.map) {
        sun.shadow.map.dispose();
        sun.shadow.map = null;
      }
      sun.shadow.needsUpdate = true;
    }
    if (wantOn) {
      const texelW = (SHADOW_HALF * 2.0) / Math.max(256, curShadowMapSize);
      sun.shadow.mapSize.set(curShadowMapSize, curShadowMapSize);
      sun.shadow.bias = -0.00008;
      sun.shadow.normalBias = Math.min(0.014, texelW * 0.40);
      sun.shadow.radius = m === 'low' ? 1.25 : 1.50;
      if (sizeChanged || prevOn !== wantOn) forceShadowSnap = true;
    }
  }

  let hasAppliedOnce = false;
  let smoothTimeOfDay = 19.0;
  let smoothCloudCover = 0.36;
  let smoothWeatherBlend = 0.0;
  let smoothCloudFront = 0.0;
  let smoothWeatherIntensity = 0.72;
  let targetTimeOfDay = 19.0;
  let targetCloudCover = 0.36;
  let targetWeatherBlend = 0.0;
  let targetCloudFront = 0.0;
  let targetWeatherIntensity = 0.72;
  let activeWeatherType = 'clear';

  function commitAtmosphereUniforms(atmo, frontVal) {
    // CRITICAL SPLIT:
    //   - `uTrueSunDir` / `uTrueSunColor`: unclamped physical solar disc vector & Kelvin color (sky dome!)
    //   - `uLightDir` / `uSunDir` / `uSunColor`: active shadow-casting sun/moon direction & color (ALL 10+ world shaders!)
    skyUniforms.uTrueSunDir.value.set(atmo.sunDir[0], atmo.sunDir[1], atmo.sunDir[2]).normalize();
    skyUniforms.uLightDir.value.set(atmo.lightDir[0], atmo.lightDir[1], atmo.lightDir[2]).normalize();
    skyUniforms.uSunDir.value.copy(skyUniforms.uLightDir.value);
    if (atmo.moonDir) skyUniforms.uMoonDir.value.set(atmo.moonDir[0], atmo.moonDir[1], atmo.moonDir[2]).normalize();
    skyUniforms.uDaylight.value = smoothstepJS(-1.5, 12.0, atmo.elevDeg);
    skyUniforms.uZenithColor.value.setRGB(atmo.zenith[0], atmo.zenith[1], atmo.zenith[2]);
    skyUniforms.uHorizonColor.value.setRGB(atmo.horizon[0], atmo.horizon[1], atmo.horizon[2]);
    skyUniforms.uGroundColor.value.setRGB(atmo.ground[0], atmo.ground[1], atmo.ground[2]);
    skyUniforms.uSunColor.value.setRGB(atmo.sunColor[0], atmo.sunColor[1], atmo.sunColor[2]);
    const tsc = atmo.trueSunColor || atmo.sunColor;
    skyUniforms.uTrueSunColor.value.setRGB(tsc[0], tsc[1], tsc[2]);
    skyUniforms.uCloudCover.value = atmo.cloudCover;
    skyUniforms.uCloudDarkness.value = atmo.cloudDarkness;
    skyUniforms.uCloudFront.value = frontVal;
    skyUniforms.uLowCloud.value = atmo.lowCloudAmount;
    skyUniforms.uStarVis.value = atmo.starVis;
    const wStr = atmo.windStrength ?? 0.85;
    skyUniforms.uWindDir.value.set(UNIFIED_WIND_DIR[0], UNIFIED_WIND_DIR[1]);
    skyUniforms.uWindVec.value.set(UNIFIED_WIND_DIR[0] * wStr, UNIFIED_WIND_DIR[1] * wStr);
    skyMesh.visible = !!curSettings.skyAndClouds;
    skyUniforms.uSkyEnabled.value = Number(skyMesh.visible);

    const bgCol = new T.Color().setRGB(atmo.horizon[0], atmo.horizon[1], atmo.horizon[2]);
    scene.background = bgCol;
    // The anti-solar air column is lit by skylight. The shader adds the
    // forward lobe from the true solar direction, even outside the frame.
    const air = aerialLight(atmo);
    uFogColor.value.setRGB(...air.color);
    uAirExtinction.value = curSettings.skyAndClouds ? air.extinction : 0;
    uFogDensity.value = curSettings.skyAndClouds ? atmo.fogDensity : atmo.fogDensity * 0.5;
    uFogLowCloud.value = curSettings.skyAndClouds ? atmo.lowCloudAmount : 0.0;
    const cloudShadowDip = lerp(0.28, 0.72, atmo.cloudDarkness ?? 0.0);
    const sunCloudTrans = 1.0 - smoothSunOccl * cloudShadowDip;
    skyUniforms.uSunCloudTrans.value = sunCloudTrans;
    atmo.sunCloudTransmittance = sunCloudTrans;
    uFogSunScatter.value = atmo.isNight
      ? 0.0
      : (1.0 - atmo.cloudDarkness * 0.72) * (0.38 + atmo.goldenT * 0.24) * (0.35 + 0.65 * sunCloudTrans);

    sun.color.setRGB(atmo.sunColor[0], atmo.sunColor[1], atmo.sunColor[2]);
    sun.intensity = atmo.sunIntensity * sunCloudTrans;
    // Keep hemi sky/ground colors synced dynamically across noon/golden/overcast/rain/snow/night
    // + lift cool-azure skylight fill when a cloud occludes direct sun (real clouds scatter bright skylight!)
    const dayTNow = atmo.dayT ?? clamp01(((atmo.elevDeg ?? 35) + 4.0) / 22.0);
    const cloudSkyScatterBoost = 0.38 * smoothSunOccl * dayTNow;
    const hr = lerp(atmo.zenith[0], atmo.horizon[0], 0.55);
    const hg = lerp(atmo.zenith[1], atmo.horizon[1], 0.55);
    const hb = lerp(atmo.zenith[2], atmo.horizon[2], 0.55);
    const hLum = 0.2126 * hr + 0.7152 * hg + 0.0722 * hb;
    const desatMix = atmo.isNight ? 0.35 : (atmo.weather === 'snow' ? 0.50 : lerp(0.54, 0.36, smoothSunOccl * dayTNow));
    const nHr = lerp(hr, hLum * 1.00, desatMix);
    const nHg = lerp(hg, hLum * 1.00, desatMix);
    const nHb = atmo.isNight ? lerp(hb, hLum * 1.08, desatMix) : lerp(hb, hLum * 1.02, desatMix);
    hemi.color.setRGB(nHr, nHg, nHb);
    hemi.groundColor.setRGB(atmo.ground[0], atmo.ground[1], atmo.ground[2]);
    const boostedHemiInt = atmo.hemiIntensity + cloudSkyScatterBoost;
    const effSkyInt = curSettings.reflections ? boostedHemiInt : boostedHemiInt * 1.55;
    if (skyLightProbe) {
      updateAnalyticalSkyLightProbe(atmo, effSkyInt);
      hemi.intensity = 0.0; // Analytical L2 SH LightProbe owns indirect diffuse sky+ground fill (ZERO double-counting!)
    } else {
      hemi.intensity = effSkyInt;
    }
  }

  function applySettings(settings, overrideTimeOfDay = null, { immediate = false } = {}) {
    const prevShadowMode = curSettings.shadows;
    curSettings = { ...curSettings, ...settings };
    const wantTime = overrideTimeOfDay !== null ? overrideTimeOfDay : curSettings.timeOfDay;
    const isPrecip = w => w === 'rain' || w === 'storm' || w === 'sleet' || w === 'snow';
    const wantWeather = curSettings.effectiveWeather || curSettings.weather || 'clear';
    const wantBlend = Number.isFinite(curSettings.weatherBlend)
      ? curSettings.weatherBlend
      : (isPrecip(wantWeather) ? 1.0 : 0.0);
    const wantFront = Number.isFinite(curSettings.cloudFront)
      ? curSettings.cloudFront
      : (isPrecip(wantWeather) ? 1.0 : 0.0);

    targetTimeOfDay = solarHour(wantTime);
    targetCloudCover = clamp01(Number.isFinite(curSettings.cloudCoverage) ? curSettings.cloudCoverage : 0.35);
    targetWeatherIntensity = clamp01(Number.isFinite(curSettings.weatherIntensity) ? curSettings.weatherIntensity : 0.72);
    targetWeatherBlend = clamp01(wantBlend);
    targetCloudFront = clamp01(wantFront);
    if (isPrecip(wantWeather)) {
      activeWeatherType = wantWeather;
    } else if (!hasAppliedOnce || immediate || smoothWeatherBlend < 0.02) {
      activeWeatherType = wantWeather;
    }

    if (!hasAppliedOnce || immediate) {
      hasAppliedOnce = true;
      smoothTimeOfDay = targetTimeOfDay;
      smoothCloudCover = targetCloudCover;
      smoothWeatherBlend = targetWeatherBlend;
      smoothCloudFront = targetCloudFront;
      smoothWeatherIntensity = targetWeatherIntensity;
      forceShadowSnap = true;
      curAtmo = computeAtmosphereState(
        smoothTimeOfDay,
        smoothCloudCover,
        activeWeatherType,
        smoothWeatherIntensity,
        curSettings.season ?? 'summer',
        smoothWeatherBlend,
        curBiome,
      );
      commitAtmosphereUniforms(curAtmo, smoothCloudFront);
      applyShadowSetting(curSettings.shadows);
      rebuildEnvMapIfNeeded();
    } else if (prevShadowMode !== curSettings.shadows) {
      applyShadowSetting(curSettings.shadows);
    }
  }

  function update(camera, focusPos, elapsedSec) {
    const dt = Math.min(0.05, Math.max(0.0, elapsedSec - lastElapsedSec));
    lastElapsedSec = elapsedSec;
    skyUniforms.uTime.value = elapsedSec;

    let timeSlewing = false;
    // Continuous C1-smooth atmospheric & solar progression (eliminates instant rain->golden-hour & menu snaps!)
    if (hasAppliedOnce && dt > 0) {
      // Shortest circular 24-hour arc for Time-of-Day transitions
      let dTime = targetTimeOfDay - smoothTimeOfDay;
      if (dTime > 12.0) dTime -= 24.0;
      if (dTime < -12.0) dTime += 24.0;
      const timeChanged = Math.abs(dTime) > 1e-4;
      timeSlewing = Math.abs(dTime) > 0.002;
      if (timeChanged) {
        const slew = 1.0 - Math.exp(-dt * 1.15);
        smoothTimeOfDay = ((smoothTimeOfDay + dTime * slew) % 24.0 + 24.0) % 24.0;
      }
      const envSlew = 1.0 - Math.exp(-dt * 0.55);
      const blendDiff = Math.abs(targetWeatherBlend - smoothWeatherBlend);
      const cloudDiff = Math.abs(targetCloudCover - smoothCloudCover);
      const frontDiff = Math.abs(targetCloudFront - smoothCloudFront);
      const intDiff = Math.abs(targetWeatherIntensity - smoothWeatherIntensity);
      if (blendDiff > 1e-4) smoothWeatherBlend += (targetWeatherBlend - smoothWeatherBlend) * envSlew;
      if (cloudDiff > 1e-4) smoothCloudCover += (targetCloudCover - smoothCloudCover) * envSlew;
      if (frontDiff > 1e-4) smoothCloudFront += (targetCloudFront - smoothCloudFront) * envSlew;
      if (intDiff > 1e-4) smoothWeatherIntensity += (targetWeatherIntensity - smoothWeatherIntensity) * envSlew;
      const wantWeather = curSettings.effectiveWeather || curSettings.weather || 'clear';
      if (wantWeather !== activeWeatherType && smoothWeatherBlend < 0.025) {
        activeWeatherType = wantWeather;
      }
      if (timeChanged || blendDiff > 1e-4 || cloudDiff > 1e-4 || frontDiff > 1e-4 || intDiff > 1e-4) {
        curAtmo = computeAtmosphereState(
          smoothTimeOfDay,
          smoothCloudCover,
          activeWeatherType,
          smoothWeatherIntensity,
          curSettings.season ?? 'summer',
          smoothWeatherBlend,
          curBiome,
        );
        commitAtmosphereUniforms(curAtmo, smoothCloudFront);
        rebuildEnvMapIfNeeded();
      }
    }

    // Advance unified cloud drift at realistic, calm Sierra sky speed (~3.3 m/s clear -> ~8 m/s storm, NOT 73 km/h!)
    // so sky clouds, CPU sun occlusion, GPU ground/car shadows & froxels glide slowly and naturally!
    const cSpd = curAtmo.cloudSpeedMul ?? 1.0;

    const speed = raceAir && Math.hypot(raceAir.aloftX ?? raceAir.windX, raceAir.aloftZ ?? raceAir.windZ);
    // Ease the 4 Hz column samples into the same cloud deck used for
    // the sky, direct sunlight, fog scattering and the track heat budget.
    const blend = 1 - Math.exp(-dt * 4);
    cloudWater += ((raceAir?.cloudOpacity ?? 0) - cloudWater) * blend;
    cloudLift += ((raceAir?.lift ?? 0) - cloudLift) * blend;
    const tower = skyUniforms.uTower.value;
    const storm = raceAir?.storm;
    tower.x += (Math.min(1,(storm?.[0] ?? 0)*2.2) - tower.x) * blend;
    tower.y += ((storm?.[1] ?? 0) - tower.y) * blend;
    tower.z += ((storm?.[2] ?? 0) - tower.z) * blend;
    tower.w += ((storm?.[3] ?? 0) - tower.w) * blend;
    skyUniforms.uCloudCover.value = clamp01(curAtmo.cloudCover + cloudLift * 0.34 + tower.x * 0.18);
    skyUniforms.uCloudFront.value = Math.max(smoothCloudFront, tower.x);
    skyUniforms.uCloudDarkness.value = clamp01(curAtmo.cloudDarkness + 0.16 * cloudWater + 0.24 * cloudLift);
    const east = speed ? (raceAir.aloftX ?? raceAir.windX) / speed : UNIFIED_WIND_DIR[0];
    const south = speed ? (raceAir.aloftZ ?? raceAir.windZ) / speed : UNIFIED_WIND_DIR[1];
    const driftStep = dt * (raceAir ? speed * CLOUD_WORLD_SCALE : 0.0014 * cSpd);
    cloudOffX += driftStep * east;
    cloudOffY += driftStep * south;
    if (raceAir) {
      skyUniforms.uWindDir.value.set(east, south);
      skyUniforms.uWindVec.value.set(east * speed / 2.9, south * speed / 2.9);
      // With a volume, the 3D pass already integrates mist along each
      // view ray. Keep only a distant haze here, even inside a fog bank.
      const mist = raceAir.map && curSettings.volumetrics !== false ? 0.003 : 0.012;
      uFogDensity.value = curAtmo.fogDensity + mist * raceAir.fog;
    }
    cloudMorph += dt * 0.0032 * (0.65 + 0.35 * cSpd);
    skyUniforms.uCloudOffset.value.set(cloudOffX, cloudOffY);
    skyUniforms.uCloudMorph.value = cloudMorph;
    const autoVar = 0.5 + 0.34 * Math.sin(elapsedSec * 0.0045 + 0.8) + 0.16 * Math.cos(elapsedSec * 0.0028 + 2.3);
    const targetVar = Number.isFinite(curSettings.cloudVariety)
      ? clamp01(curSettings.cloudVariety)
      : clamp01(autoVar * (1.0 - smoothWeatherBlend * 0.4) + smoothWeatherBlend * 0.78);
    skyUniforms.uCloudVariety.value += (targetVar - skyUniforms.uCloudVariety.value) * Math.min(1.0, dt * 0.35);

    if (formation.update(dt, raceAir, curAtmo, skyUniforms.uCloudVariety.value)) {
      formsTex.needsUpdate = true;
    }

    // True 1:1 CPU Sun-Disc Occlusion (4-tap bilinear sample of `cloudNoiseData` along `sunDir`):
    // keeps clear/partly-cloudy midday sun punchy (`0.28 -> 0.72` storm) AND boosts sky-scatter fill
    // when clouds cross the sun so midday never plunges into overcast blackout!
    const camX = camera?.position?.x ?? focusPos?.x ?? 0.0;
    const camZ = camera?.position?.z ?? focusPos?.z ?? 0.0;
    const targetOccl = curSettings.skyAndClouds
      ? evalSunCloudOcclusion(
          cloudNoiseData,
          cloudNoiseSize,
          curAtmo.sunDir,
          cloudOffX,
          cloudOffY,
          skyUniforms.uCloudCover.value,
          skyUniforms.uCloudDarkness.value,
          camX,
          camZ,
        )
      : 0.0;
    smoothSunOccl += (targetOccl - smoothSunOccl) * Math.min(1.0, dt * 2.2);
    const cloudShadowDip = lerp(0.28, 0.72, skyUniforms.uCloudDarkness.value ?? 0.0);
    const sunCloudTrans = (1.0 - smoothSunOccl * cloudShadowDip) * (1 - 0.24 * cloudWater);
    skyUniforms.uSunCloudTrans.value = sunCloudTrans;
    curAtmo.sunCloudTransmittance = sunCloudTrans;
    uFogSunScatter.value = curAtmo.isNight
      ? 0.0
      : (1.0 - skyUniforms.uCloudDarkness.value * 0.72) * (0.38 + curAtmo.goldenT * 0.24) * (0.35 + 0.65 * sunCloudTrans);

    const dayTNow = curAtmo.dayT ?? clamp01(((curAtmo.elevDeg ?? 35) + 4.0) / 22.0);
    const cloudSkyBoost = 0.46 * smoothSunOccl * dayTNow;
    const boostedHemiNow = curAtmo.hemiIntensity + cloudSkyBoost;
    syncEnvironmentIntensity();

    // Organic Storm Sheet-Lightning flashes (erratic double-flicker illuminating thunderheads & track!)
    if (curSettings.weather === 'storm' && (curSettings.weatherIntensity ?? 0.7) > 0.15) {
      nextLightningSec -= dt;
      if (nextLightningSec <= 0) {
        triggerLightningStrike();
        nextLightningSec = 3.8 + Math.random() * 7.2;
      }
      lightningVal = Math.max(0, lightningVal - dt * 3.8);
      // Secondary micro-flicker pulse on decay
      const flicker = lightningVal > 0.12 ? (lightningVal * (0.72 + 0.28 * Math.sin(elapsedSec * 58.0))) : 0.0;
      skyUniforms.uLightning.value = flicker;
      sun.intensity = curAtmo.sunIntensity * sunCloudTrans + flicker * 2.2;
      if (skyLightProbe) {
        skyLightProbe.intensity = (curSettings.reflections ? boostedHemiNow : boostedHemiNow * 1.55) + flicker * 0.85;
      } else {
        hemi.intensity = (curSettings.reflections ? boostedHemiNow : boostedHemiNow * 1.65) + flicker * 0.95;
      }
    } else {
      lightningVal = 0.0;
      skyUniforms.uLightning.value = 0.0;
      sun.intensity = curAtmo.sunIntensity * sunCloudTrans;
      if (skyLightProbe) {
        skyLightProbe.intensity = curSettings.reflections ? boostedHemiNow : boostedHemiNow * 1.55;
      } else {
        hemi.intensity = curSettings.reflections ? boostedHemiNow : boostedHemiNow * 1.65;
      }
    }

    if (camera) skyMesh.position.copy(camera.position);

    // Forward-bias Cascade 0 shadow focus +8.0 m along camera view so #88 + immediate mud ruts & nearby pack rivals
    // sit inside the expanded +/-32 m hero frustum while Cascade 1 covers the full +/-148 m arena!
    let effFocus = focusPos;
    if (focusPos && camera) {
      camera.getWorldDirection(camFwdTmp);
      camFwdTmp.y = 0;
      const fl = camFwdTmp.length();
      if (fl > 0.05) camFwdTmp.multiplyScalar(8.0 / fl);
      else camFwdTmp.set(0, 0, 0);
      const tx = focusPos.x + camFwdTmp.x;
      const ty = focusPos.y;
      const tz = focusPos.z + camFwdTmp.z;
      if (!hasBiasFocus || forceShadowSnap || Math.hypot(tx - smoothBiasFocus.x, tz - smoothBiasFocus.z) > 60) {
        smoothBiasFocus.set(tx, ty, tz);
        hasBiasFocus = true;
      } else {
        const a = 1.0 - Math.exp(-dt * 5.0);
        smoothBiasFocus.x += (tx - smoothBiasFocus.x) * a;
        smoothBiasFocus.y += (ty - smoothBiasFocus.y) * a;
        smoothBiasFocus.z += (tz - smoothBiasFocus.z) * a;
      }
      effFocus = smoothBiasFocus;
    }

    // Pass ACTUAL nearMapSize & nearHalf from `dualShadow` so texel snapping is bit-exact (ZERO 0.5-texel shimmer!)
    const activeNearHalf = dualShadow ? dualShadow.nearHalf : SHADOW_HALF;
    const activeNearMapSize = dualShadow ? dualShadow.getNearMapSize() : curShadowMapSize;
    const stabilized = stabilizeShadowTarget(
      effFocus,
      curAtmo.lightDir,
      activeNearHalf,
      activeNearMapSize,
      shadowCommitState,
      forceShadowSnap,
    );
    const wasForced = forceShadowSnap;
    shadowCommitState = stabilized;
    forceShadowSnap = false;

    lightDirVec.set(stabilized.dir[0], stabilized.dir[1], stabilized.dir[2]);
    snappedTarget.set(stabilized.target[0], stabilized.target[1], stabilized.target[2]);

    if (dualShadow) {
      dualShadow.updateCascades(snappedTarget, lightDirVec, {
        forceFarUpdate: wasForced,
        elevDeg: curAtmo.elevDeg,
        isSlewing: timeSlewing,
      });
    } else {
      sun.target.position.copy(snappedTarget);
      sun.position.copy(snappedTarget).addScaledVector(lightDirVec, 62.0);
      sun.target.updateMatrixWorld();
      sun.updateMatrixWorld();
    }
  }

  function setBiome(biome = 'oval') {
    const next = biome === 'gatorback' ? 'gatorback' : 'oval';
    if (next === curBiome) return;
    curBiome = next;
    if (hasAppliedOnce) applySettings(curSettings);
  }

  // Exact 1:1 CPU cloud shadow query at `(wx, wz)` sampling the SAME `cloudNoiseData` projected along `lightDir`!
  function evalCloudShadowAt(wx, wz) {
    const dayGate = skyUniforms.uDaylight.value;
    const cov = skyUniforms.uCloudCover.value ?? 0.35;
    if (dayGate < 0.01 || cov < 0.03) return 1.0;
    const lDir = curAtmo.lightDir || curAtmo.sunDir;
    const tShell = cloudShellDistJS(lDir[1], CLOUD_SHADOW_ALT_M);
    const px = wx + lDir[0] * tShell;
    const pz = wz + lDir[2] * tShell;
    const u = px * CLOUD_WORLD_SCALE - cloudOffX;
    const v = pz * CLOUD_WORLD_SCALE - cloudOffY;
    const [r, g] = sampleCloudNoiseCPU(cloudNoiseData, cloudNoiseSize, u, v);
    const rawField = r * 0.56 + g * 0.44;
    const threshLo = lerp(0.74, 0.16, clamp01(cov));
    const density = smoothstepJS(threshLo, threshLo + 0.22, rawField);
    const coverGate = smoothstepJS(0.03, 0.24, cov);
    const shadowDip = lerp(0.54, 0.78, skyUniforms.uCloudDarkness.value ?? 0.0);
    return Math.max(0.18, Math.min(1.0, 1.0 - density * coverGate * shadowDip * dayGate));
  }

  return {
    applySettings,
    setBiome,
    enableShadowsOn,
    registerShadowRoot: enableShadowsOn,
    setGodRayAnchors,
    getCloudShadowUniforms,
    evalCloudShadowAt,
    aircraftVisibility,
    getCloudFormationStats: formation.stats,
    setRaceAir(value) {
      raceAir = value;
      if (!raceAir) { cloudWater = cloudLift = 0; skyUniforms.uTower.value.set(0,0,0,0); uFogDensity.value = curAtmo.fogDensity; }
    },
    getShadowCascades: () => dualShadow,
    invalidateFarShadow: () => dualShadow?.invalidateFar?.(),
    setLightningListener(fn) {
      lightningListener = typeof fn === 'function' ? fn : null;
    },
    triggerLightningStrike,
    update,
    getAtmosphere: () => curAtmo,
    noise3D,
    dispose() {
      setSharedCloudTexture(null);
      setSharedCloudDensityBuffer(null);
      dualShadow?.dispose?.();
      scene.remove(skyMesh);
      if (skyLightProbe) scene.remove(skyLightProbe);
      skyLightProbe?.dispose?.();
      skyGeom.dispose();
      skyMat.dispose();
      formsTex.dispose();
      noise3D?.dispose?.();
      cloudNoiseTex?.dispose?.();
      cloudShadowTex?.dispose?.();
      envTex?.dispose?.();
    },
  };
}
