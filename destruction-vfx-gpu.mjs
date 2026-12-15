import {staticMap} from './engine/static-map.mjs';
// AAA Destruction Derby Pure WebGPU Compute VFX System (Zero GC, 2 Draw Calls):
// 1. 2,048 Ballistic Bouncing HDR Metal-Scraping Sparks (3500K white-gold -> 1800K molten orange embers)
//    with real ground bouncing, velocity stretching & HDR bloom luminance!
// 2. 512 Under-Hood Pressurized Radiator Steam, Thick Oily Engine Smoke & Flickering HDR Engine-Bay Fire
//    coupled 1:1 to Rust `state.mechanical` + a live flickering orange fire PointLight!

export const SPARK_COUNT = 2048;
export const HAZARD_COUNT = 512;

// Pure helper exported for unit testing: compute event-driven spark, impact-dust, steam, smoke & flame
// spawn budgets strictly coupled to real Rust impact events and severe mechanical failure (ZERO endless
// phantom sparking or cheap smoke on lightly bumped cars!).
export function computeDestructionVfxBudgets({
  impactContacts = 0,
  lastContacts = 0,
  impactImpulseNs = 0,
  impactG = 0,
  scrapeHoldSec = 0,
  carSpeedMps = 0,
  radDamage = 0,
  engineHealth = 1.0,
  steamLevel = 0,
  oilLeak = 0,
  dtSec = 0.016,
  acc = null,
} = {}) {
  const dt = Math.min(0.05, Math.max(0, dtSec || 0));
  const newContact = impactContacts > lastContacts;
  const spd = Math.abs(carSpeedMps || 0);

  let sparkBurstN = 0;
  let impactDustN = 0;
  let flashBoost = 0;

  if (newContact && (impactImpulseNs > 240 || impactG > 1.8)) {
    const energy = Math.max(impactImpulseNs / 3000, impactG / 14.0);
    // Crisp, punchy 1-shot impact burst scaling strongly with real crash kinetic energy (bigger mega-hit showers!)
    sparkBurstN = Math.min(360, Math.max(20, Math.round(32 + Math.pow(Math.min(3.2, energy), 1.25) * 195)));
    if (impactImpulseNs > 750 || impactG > 3.5) {
      impactDustN = Math.min(24, Math.max(4, Math.round(5 + Math.min(2.6, energy) * 8)));
      flashBoost = Math.min(1.0, 0.40 + energy * 0.58);
    }
  } else if (scrapeHoldSec > 0 && spd > 2.8) {
    // Brief active barrier/chassis grinding tail ONLY while actively sliding in contact (<150 ms window)
    const scrapeRate = Math.min(260, 45 + spd * 10);
    if (acc) {
      acc.spark = (acc.spark || 0) + scrapeRate * dt;
      sparkBurstN = Math.min(36, Math.floor(acc.spark));
      acc.spark -= sparkBurstN;
    } else {
      sparkBurstN = Math.min(36, Math.round(scrapeRate * dt));
    }
  }

  // Strictly gate under-hood hazards to genuine mechanical damage (no cheap smoke on minor bumps!)
  const effSteam = Math.max(
    (steamLevel || 0) > 0.28 ? ((steamLevel - 0.28) / 0.72) : 0,
    Math.max(0, (radDamage || 0) - 0.45) / 0.55,
  );
  const smokeDemand = Math.max(
    Math.max(0, 0.44 - (engineHealth ?? 1.0)) / 0.44,
    Math.max(0, (oilLeak || 0) - 0.32) * 1.15,
  );
  const fireIntensity = Math.max(
    0,
    Math.min(
      1.0,
      Math.max(
        (0.24 - (engineHealth ?? 1.0)) / 0.22,
        ((radDamage || 0) > 0.85 && (engineHealth ?? 1.0) < 0.34) ? ((0.34 - (engineHealth ?? 1.0)) / 0.26) : 0,
      ),
    ),
  );

  const stepAcc = (key, rate, cap) => {
    if (rate <= 0.01) return 0;
    if (!acc) return Math.min(cap, Math.floor(rate * dt));
    acc[key] = (acc[key] || 0) + rate * dt;
    const n = Math.min(cap, Math.floor(acc[key]));
    acc[key] -= n;
    return n;
  };

  const steamN = stepAcc('steam', effSteam * 25, 4);
  const smokeN = stepAcc('smoke', smokeDemand * 30, 5);
  const flameN = stepAcc('flame', fireIntensity * 52, 9);

  return {
    sparkBurstN,
    impactDustN,
    flashBoost,
    steamN,
    smokeN,
    flameN,
    fireIntensity,
    steamIntensity: Math.min(1, effSteam),
  };
}

// Pure helper exported for unit testing: accumulate mud & road dust on car paint off-road and wash clean in rain/water!
export function stepCarGrimeLevels(grime, {
  dtSec = 0.016,
  speedMps = 0,
  onMud = false,
  onDust = false,
  rainIntensity = 0, snowIntensity = 0, snowUnderTyres = 0, incomingSpray = 0,
  panelC = 10, frozenMm = 0, yaw = 0, windX = 0, windZ = 0,
  waterDepth = 0, panelFilmMm, wheelDepths, mudMask = onMud ? 15 : 0,
} = {}) {
  const dt = Math.min(0.05, Math.max(0, dtSec || 0));
  if (dt === 0 && grime) return grime;
  const spd = Math.abs(speedMps || 0);
  const moveFactor = Math.min(1.5, spd / 14.0);

  let mud = grime?.mud ?? 0;
  let dust = grime?.dust ?? 0;
  // Wheel wash reaches the sills before it can splash the glass. A film
  // remains after leaving a pool and drains faster in the slipstream.
  const spray = Math.min(1, waterDepth / 0.018) * Math.min(1, moveFactor);
  const skin = Number.isFinite(panelFilmMm) ? panelFilmMm / 0.12 : rainIntensity;
  // Powder sticks to cold upper surfaces. Wheel-thrown slush can remain
  // on sheltered arches after the roof has shed its load. Rust supplies
  // actual frozen water on the paint, including any refrozen rain.
  const clamp01 = x => Math.min(1, Math.max(0,x));
  const cold = clamp01((2-panelC)/3);
  const wake = clamp01(incomingSpray);
  // Resolve the wind in body axes. Positive lateral flow travels to
  // vehicle left, so the right side takes most of the driving rain.
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const across = -windX*s - windZ*c;
  const along = speedMps - windX*c + windZ*s;
  const air2 = Math.min(3600, along*along + across*across);
  const sideRain = Math.max(-.72, Math.min(.72, across / (9 + .3*Math.abs(along))));
  const frozen = clamp01(frozenMm/.8);
  // Salts and loose material wash readily. The frozen layer shields
  // trapped soil until the body warms or pressure strips it.
  const mobility = 1 - .88 * frozen * cold;
  const thaw = Math.max(0,panelC)*.022 + (rainIntensity*.30 + wake*.18)*(1-.9*cold);
  const powder = grime?.snow ?? 0;
  // Damp snow bonds to a wet panel. Once the film freezes, packed
  // deposits shear off more slowly than loose dry powder.
  const bond = clamp01(frozen + (grime?.film ?? 0)*cold*.65);
  const build = snowIntensity*cold*.13*(1+.35*bond);
  const snow = clamp01(powder + dt*(build*(1-powder) -
    powder*(thaw + (.00012*air2 + spray*.12)*(1-.74*bond))));
  const slush0 = grime?.slush ?? 0;
  const slush = clamp01(slush0 + dt*(clamp01(snowUnderTyres)*Math.max(0,moveFactor-.04)*.32*(1-slush0) -
    slush0*(thaw*.65 + (spray*.48 + spd*.002)*mobility)));
  const melt = powder*thaw + slush0*thaw*.65;
  const supply = clamp01(skin + spray*.85 + wake*.72 + melt);
  const previous = grime?.film ?? 0;
  const rate = supply > previous ? 2.6 + spray * 7 : 0.14 + moveFactor * 0.24;
  const film = supply + (previous - supply) * Math.exp(-rate * dt);

  if (onMud && spd > 1.2) {
    mud = Math.min(1.0, mud + dt * 0.14 * (0.4 + moveFactor));
    dust = Math.max(0, dust - dt * 0.10);
  } else if (onDust && spd > 1.5) {
    dust = Math.min(1.0, dust + dt * 0.11 * (0.35 + moveFactor));
  }

  // Water pond wading washes mud & dust off rapidly; rain rinses bodywork smoothly over time!
  const waterWash = waterDepth > 0.04 ? (0.45 + Math.min(1.0, waterDepth * 3.0) * 0.85) * (0.4 + moveFactor) : 0;
  const rainWash = rainIntensity > 0.05 ? rainIntensity * (0.045 + moveFactor * 0.04) : 0;
  // Falling liquid inventory can include evaporation. Count only the
  // fast part of that loss on a wet, moving vehicle as draining water.
  const liquid = Math.max(0, panelFilmMm ?? 0);
  const loss = Math.max(0,(grime?.liquidMm ?? liquid)-liquid);
  // Air snapshots arrive at 4 Hz. Drain a pulse over multiple frames
  // rather than applying a per-frame cap to the whole snapshot delta.
  const inventory = (grime?.drainingMm ?? 0) + loss*clamp01(spd/9)*(1-frozen);
  const drainingMm = inventory*Math.exp(-dt/.32);
  const drain = .85*(inventory-drainingMm)/dt;
  const runoff = wake*.19 + melt*.40 + drain;
  const totalWash = mobility * (waterWash + rainWash + runoff + spray * (onMud ? 0.018 : 0.095));
  // First wetting binds some loose dust into a paste. Further runoff
  // erodes the deposit. A dry car cannot spontaneously gain material.
  const bound = dust * (1 - Math.exp(-dt*film*1.1));
  dust -= bound;
  mud = clamp01(mud + bound*.56);
  if (totalWash > 0) {
    mud = Math.max(0, mud - dt * totalWash * 0.85);
    dust = Math.max(0, dust - dt * totalWash * 1.45);
  }

  // Four persistent deposits (FL, FR, RL, RR). Follow the trailing
  // axle in either gear. Side winds move some of that spray across the
  // wake instead of building a symmetric stripe on both sides.
  const reverse = speedMps < -0.5;
  const drift = Math.max(-.55, Math.min(.55, across / (12 + spd)));
  const panels = new Array(4), channels = new Array(4);
  for (let i = 0; i < 4; i++) {
    const under = wheelDepths?.[i] ?? waterDepth;
    const rear = i >= 2;
    const hit = (mudMask & (1 << i)) !== 0;
    const trailing = rear !== reverse;
    const sameSide = (mudMask >> (i ^ 2)) & 1;
    const opposite = (mudMask >> (i ^ 3)) & 1;
    const leeward = (i & 1) ? -drift : drift;
    const plume = sameSide * (1 + Math.min(0, leeward)) + opposite * Math.max(0, leeward);
    const carried = hit ? 1 : .08 + (trailing ? .57 * plume : 0);
    const add = onMud && spd > 1.2 ? 0.14 * (0.4 + moveFactor) * carried : 0;
    const exposure = 1 + ((i & 1) ? sideRain : -sideRain);
    const leading = !trailing;
    const rinse = mobility * (rainWash * exposure * (leading ? 1.12 : .62) + runoff * (leading ? 1.25 : .42)
      + Math.min(1, under / .018) * moveFactor * (hit ? .015 : .12)
      + (under > .04 ? waterWash : 0));
    const old = grime?.panels?.[i] ?? grime?.mud ?? 0;
    panels[i] = clamp01(old + bound*.56 + dt*(add - rinse*(.38+.62*old)));
    const path = grime?.channels?.[i] ?? 0;
    channels[i] = clamp01(path + dt*(rinse*2.7*(1-path) - path*(add + (onDust ? .09*moveFactor : 0))));
  }
  // A channel stays clean after its water evaporates until fresh dirt
  // fills it. Dry heat alone cannot restore the washed-off dirt.
  const streak = Math.min(1, Math.max(0, (grime?.streak ?? 0)
    + dt * (totalWash * 2 - (onMud || onDust ? 0.16 * moveFactor : 0))));
  return { mud, dust, film, panels, streak, channels, snow, slush, frost:frozen, liquidMm:liquid, drainingMm };
}

// Procedural 4x2 6-Way Directional Lightmap Smoke & Dust Atlas (EmberGen / Unreal Niagara method!):
// Generates TWO packed 512x256 RGBA CanvasTextures at boot (~4 ms):
// - posTex: R = +X Right, G = +Y Top, B = +Z Front irradiance, A = turbulent FBM cloud density
// - negTex: R = -X Left,  G = -Y Bot, B = -Z Back  irradiance, A = FBM edge-erosion height
// Shading smoke against the REAL scene sun direction with 6-way maps + Henyey-Greenstein backlit SSS
// completely eliminates flat 2D circular sprites!
export function bakeSmokePixels() {
  const COLS = 4, ROWS = 2, CELL = 128;
  const W = COLS * CELL, H = ROWS * CELL;
  const pixels = new Uint8ClampedArray(8 * W * H);
  const dP = pixels.subarray(0, 4 * W * H);
  const dN = pixels.subarray(4 * W * H);
  const hash = (ix, iy, seed) => {
    let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041);
    n = (n ^ (n >>> 13)) * 1274126177;
    return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
  };
  const vNoise = (x, y, seed) => {
    const ix = Math.floor(x), iy = Math.floor(y);
    const fx = x - ix, fy = y - iy;
    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
    const a = hash(ix, iy, seed), b = hash(ix + 1, iy, seed);
    const c = hash(ix, iy + 1, seed), d = hash(ix + 1, iy + 1, seed);
    return (a + (b - a) * ux) * (1 - uy) + (c + (d - c) * ux) * uy;
  };
  const fbm = (x, y, seed) => {
    let v = 0, amp = 0.52, f = 1.0;
    for (let o = 0; o < 4; o++) {
      v += amp * vNoise(x * f, y * f, seed + o * 17);
      f *= 2.04; amp *= 0.5;
    }
    return v;
  };

  for (let row = 0; row < ROWS; row++) {
    for (let col = 0; col < COLS; col++) {
      const seed = 101 + (row * COLS + col) * 37;
      // 4 overlapping billowy sub-lobes per cell for natural asymmetric cauliflower cloud silhouettes
      const lobes = [];
      for (let k = 0; k < 5; k++) {
        lobes.push({
          cx: (hash(k, 1, seed) - 0.5) * 0.44,
          cy: (hash(k, 2, seed) - 0.5) * 0.44,
          r: 0.34 + hash(k, 3, seed) * 0.24,
        });
      }
      const field = new Float32Array(CELL * CELL);
      for (let py = 0; py < CELL; py++) {
        const ny = (py + 0.5) / CELL * 2 - 1;
        for (let px = 0; px < CELL; px++) {
          const nx = (px + 0.5) / CELL * 2 - 1;
          const distEdge = Math.hypot(nx, ny);
          if (distEdge >= 0.99) { field[py * CELL + px] = 0; continue; }
          let base = 0;
          for (let k = 0; k < lobes.length; k++) {
            const lb = lobes[k];
            const d = Math.hypot(nx - lb.cx, ny - lb.cy) / lb.r;
            if (d < 1.0) {
              const s = 1.0 - d * d;
              base = Math.max(base, s * s);
            }
          }
          const wx = fbm(nx * 2.2 + 4.1, ny * 2.2 + 1.7, seed + 5) - 0.5;
          const wy = fbm(nx * 2.2 + 9.3, ny * 2.2 + 6.4, seed + 9) - 0.5;
          const turb = fbm((nx + wx * 0.55) * 3.1, (ny + wy * 0.55) * 3.1, seed);
          const edgeFade = Math.max(0, 1.0 - Math.pow(distEdge / 0.98, 2.4));
          const dens = Math.max(0, Math.min(1, (base * 0.85 + turb * 0.62 - 0.26) * 1.45 * edgeFade));
          field[py * CELL + px] = dens;
        }
      }
      // Bake true 6-way directional transmission/scattering gradients (+X,-X,+Y,-Y,+Z,-Z)
      const sampleF = (x, y) => field[Math.max(0, Math.min(CELL - 1, y)) * CELL + Math.max(0, Math.min(CELL - 1, x))];
      for (let py = 0; py < CELL; py++) {
        const gy = row * CELL + py;
        for (let px = 0; px < CELL; px++) {
          const gx = col * CELL + px;
          const idx = (gy * W + gx) * 4;
          const d = field[py * CELL + px];
          // Optical depth integration from each of the 4 planar cardinal directions (multi-tap raymarch)
          let occR = 0, occL = 0, occT = 0, occB = 0;
          for (let s = 1; s <= 5; s++) {
            const step = s * 4;
            occR += sampleF(px + step, py) * (0.28 / s);
            occL += sampleF(px - step, py) * (0.28 / s);
            occT += sampleF(px, py - step) * (0.28 / s); // canvas Y=0 is Top (+Y in world!)
            occB += sampleF(px, py + step) * (0.28 / s);
          }
          const lPosX = Math.exp(-occR * 2.4);
          const lNegX = Math.exp(-occL * 2.4);
          const lPosY = Math.exp(-occT * 2.4);
          const lNegY = Math.exp(-occB * 2.4);
          const lPosZ = Math.min(1, 0.42 + d * 0.58);
          const lNegZ = Math.exp(-d * 1.85); // backlit thin edges glow brightest!
          const erodeH = Math.min(1, d * 0.72 + fbm(px * 0.085, py * 0.085, seed + 23) * 0.38);

          dP[idx] = Math.round(lPosX * 255);
          dP[idx + 1] = Math.round(lPosY * 255);
          dP[idx + 2] = Math.round(lPosZ * 255);
          dP[idx + 3] = Math.round(d * 255);

          dN[idx] = Math.round(lNegX * 255);
          dN[idx + 1] = Math.round(lNegY * 255);
          dN[idx + 2] = Math.round(lNegZ * 255);
          dN[idx + 3] = Math.round(erodeH * 255);
        }
      }
    }
  }
  return pixels;
}

function buildSixWaySmokeAtlases(T, pixels = bakeSmokePixels()) {
  if (typeof document === 'undefined') return { posTex: null, negTex: null };
  const W = 512, H = 256;
  const posTex = staticMap(T, pixels, W, H);
  const negTex = staticMap(T, pixels.subarray(4 * W * H), W, H);
  return { posTex, negTex };
}

export function createDestructionVfxGpu(T, TSL, renderer, scene, pixels) {
  const group = new T.Group();
  group.name = 'WEBGPU_DESTRUCTION_VFX_GPU';

  const {
    Fn, If, float, vec2, vec3, vec4,
    uniform, storage, instanceIndex,
    positionLocal, cameraPosition, uv, varying, texture,
    sin, cos, exp, fract, floor, abs, clamp, mix, smoothstep, min, max, dot, cross, length, normalize, pow, select,
  } = TSL;

  const uDt = uniform(0.016);
  const uTime = uniform(0.0);
  const uFrameSeed = uniform(1.0);
  const uWindVec = uniform(new T.Vector2(1.0, 0.4));
  const uSunDir = uniform(new T.Vector3(0.45, 0.72, 0.52).normalize());
  const { posTex: smoke6PosTex, negTex: smoke6NegTex } = buildSixWaySmokeAtlases(T, pixels);

  // Spark spawn ring uniforms
  const uSparkOrigin = uniform(new T.Vector3(0, -100, 0));
  const uSparkBaseVel = uniform(new T.Vector3(0, 2, 0));
  const uSparkSpan = uniform(new T.Vector4(0, 0, 0, 0)); // x=start, y=count, z=energy, w=groundY

  // Under-hood hazard (steam/smoke/fire/impact-dust) spawn uniforms
  const uHoodOrigin = uniform(new T.Vector3(0, -100, 0));
  const uCarVel = uniform(new T.Vector3(0, 0, 0));
  const uSteamSpan = uniform(new T.Vector2(0, 0)); // kind 0: radiator steam
  const uSmokeSpan = uniform(new T.Vector2(0, 0)); // kind 1: dark oil smoke
  const uFlameSpan = uniform(new T.Vector2(0, 0)); // kind 2: turbulent FBM engine fire
  const uDustSpan = uniform(new T.Vector2(0, 0));  // kind 3: crisp 1-shot impact dust/haze pop

  const hash31 = p => {
    const p3 = fract(vec3(p, p, p).mul(vec3(0.1031, 0.1030, 0.0973)));
    const p3b = p3.add(dot(p3, vec3(p3.y, p3.z, p3.x).add(33.33)));
    return fract(vec3(p3b.x.add(p3b.y), p3b.x.add(p3b.z), p3b.y.add(p3b.z)).mul(vec3(p3b.z, p3b.y, p3b.x)));
  };
  const inRingSpan = (idF, startF, countF, capF) => {
    const delta = idF.sub(startF).add(capF).mod(capF);
    return countF.greaterThan(0.5).and(delta.lessThan(countF));
  };

  // =========================================================================
  // LAYER A: 2,048 BALLISTIC BOUNCING HDR METAL SPARKS (1 DRAW CALL)
  // =========================================================================
  const spPosAttr = new T.StorageBufferAttribute(new Float32Array(SPARK_COUNT * 4), 4); // xyz, age
  const spVelAttr = new T.StorageBufferAttribute(new Float32Array(SPARK_COUNT * 4), 4); // xyz, maxLife
  const spMetaAttr = new T.StorageBufferAttribute(new Float32Array(SPARK_COUNT * 4), 4); // widthM, groundY, heat0, seed

  const spPosBuf = storage(spPosAttr, 'vec4', SPARK_COUNT);
  const spVelBuf = storage(spVelAttr, 'vec4', SPARK_COUNT);
  const spMetaBuf = storage(spMetaAttr, 'vec4', SPARK_COUNT);

  const computeSparkClear = Fn(() => {
    const id = instanceIndex;
    spPosBuf.element(id).assign(vec4(0.0, -120.0, 0.0, 99.0));
    spVelBuf.element(id).assign(vec4(0.0, 0.0, 0.0, 1.0));
    spMetaBuf.element(id).assign(vec4(0.001, 0.0, 0.0, 0.0));
  })().compute(SPARK_COUNT);

  const computeSparkStep = Fn(() => {
    const id = instanceIndex;
    const idF = float(id);
    const capF = float(SPARK_COUNT);

    const posAge = spPosBuf.element(id).toVar();
    const velMax = spVelBuf.element(id).toVar();
    const meta = spMetaBuf.element(id).toVar();

    If(inRingSpan(idF, uSparkSpan.x, uSparkSpan.y, capF), () => {
      const r1 = hash31(idF.add(uFrameSeed.mul(17.3)));
      const r2 = hash31(idF.mul(2.17).add(uFrameSeed.mul(41.9)));
      const theta = r1.x.mul(6.283185);
      const elev = r1.y.mul(1.05).sub(0.08);
      // Wide physical velocity variance (5..24 m/s): fast needle leaders + slower glowing ember shower!
      const speed = float(4.8).add(pow(r1.z, 1.45).mul(19.5).mul(clamp(uSparkSpan.z, 0.5, 2.2)));
      const dir = vec3(cos(theta).mul(cos(elev)), sin(elev).add(0.28), sin(theta).mul(cos(elev)));
      const jitterP = vec3(r2.x.sub(0.5).mul(0.28), r2.y.mul(0.24), r2.z.sub(0.5).mul(0.28));
      const spawnV = uSparkBaseVel.mul(0.42).add(dir.mul(speed));
      const maxLife = float(0.22).add(pow(r2.x, 1.55).mul(0.88));
      const widthM = float(0.008).add(r2.y.mul(0.011));

      posAge.assign(vec4(uSparkOrigin.add(jitterP), 0.001));
      velMax.assign(vec4(spawnV, maxLife));
      meta.assign(vec4(widthM, uSparkSpan.w, float(0.90).add(r2.z.mul(0.55)), r1.x.mul(6.28)));
    }).Else(() => {
      const age = posAge.w.add(uDt);
      const maxLife = max(float(0.05), velMax.w);
      If(age.lessThan(maxLife), () => {
        const pos = posAge.xyz.toVar();
        const vel = velMax.xyz.toVar();
        const groundY = meta.y;
        const lifeFrac = clamp(age.div(maxLife), 0.0, 1.0);
        // Strong aerodynamic air drag brakes fast needles into graceful ballistic ember arcs!
        const drag = exp(uDt.mul(-2.75));
        vel.x.mulAssign(drag);
        vel.z.mulAssign(drag);
        // Age-scaled 3D curl-noise micro-turbulence: straight at birth, erratic cooling swirl late!
        const curlAmt = smoothstep(0.18, 0.85, lifeFrac).mul(4.8);
        const cX = sin(pos.y.mul(6.2).add(uTime.mul(9.5)).add(meta.w)).mul(curlAmt);
        const cZ = cos(pos.x.mul(5.9).sub(uTime.mul(8.8)).add(meta.w)).mul(curlAmt);
        vel.x.addAssign(cX.mul(uDt));
        vel.z.addAssign(cZ.mul(uDt));
        vel.y.subAssign(float(12.8).mul(uDt));
        pos.addAssign(vel.mul(uDt));

        // Real bouncing metal sparks skittering & micro-scattering across tarmac!
        If(pos.y.lessThan(groundY.add(0.02)).and(vel.y.lessThan(0.0)), () => {
          const rBounce = hash31(idF.add(uFrameSeed.mul(5.7)));
          pos.y.assign(groundY.add(0.02));
          vel.y.assign(vel.y.negate().mul(float(0.32).add(rBounce.x.mul(0.30))));
          vel.x.assign(vel.x.mul(0.72).add(rBounce.y.sub(0.5).mul(3.4)));
          vel.z.assign(vel.z.mul(0.72).add(rBounce.z.sub(0.5).mul(3.4)));
          // Brief hot-white bounce scatter flash!
          meta.z.assign(min(float(1.65), meta.z.mul(1.22)));
        });

        posAge.assign(vec4(pos, age));
        velMax.xyz.assign(vel);
      }).Else(() => {
        posAge.y.assign(-120.0);
        posAge.w.assign(99.0);
        meta.x.assign(0.001);
      });
    });

    spPosBuf.element(id).assign(posAge);
    spVelBuf.element(id).assign(velMax);
    spMetaBuf.element(id).assign(meta);
  })().compute(SPARK_COUNT);

  const quadGeom = new T.PlaneGeometry(1, 1);
  const idMat = new T.Matrix4();

  const sparkMat = new T.MeshBasicNodeMaterial();
  sparkMat.name = 'WEBGPU_HDR_METAL_SPARKS_TSL';
  sparkMat.transparent = true;
  sparkMat.depthWrite = false;
  sparkMat.side = T.DoubleSide;
  sparkMat.blending = T.AdditiveBlending;

  const sIdx = instanceIndex;
  const sPA = spPosBuf.element(sIdx);
  const sVM = spVelBuf.element(sIdx);
  const sMt = spMetaBuf.element(sIdx);

  const sFrac = clamp(sPA.w.div(max(float(0.05), sVM.w)), 0.0, 1.0);
  const sAlive = select(sPA.w.lessThan(sVM.w).and(sMt.x.greaterThan(0.002)), float(1.0), float(0.0));
  const sSpd = length(sVM.xyz);
  const sDir = sVM.xyz.div(max(float(0.05), sSpd));
  const sToCam = normalize(cameraPosition.sub(sPA.xyz));
  const sRawSide = cross(sToCam, sDir);
  const sSide = select(
    length(sRawSide).greaterThan(0.02),
    normalize(sRawSide),
    normalize(cross(vec3(0.0, 1.0, 0.0), sToCam)),
  );
  const sAlong = select(sSpd.greaterThan(0.3), sDir, cross(sToCam, sSide));

  const sW = sMt.x.mul(float(1.0).sub(sFrac.mul(0.50))).mul(sAlive);
  // Dynamic speed-based needle stretching (collapses back into glowing pinpoint ember as air drag brakes it!)
  const sL = sW.mul(float(1.6).add(min(float(22.0), sSpd.mul(1.15))));
  sparkMat.positionNode = sPA.xyz
    .add(sSide.mul(positionLocal.x.mul(sW)))
    .add(sAlong.mul(positionLocal.y.mul(sL)));

  // True Blackbody thermal cooling ramp: blinding blue-white-gold -> lemon yellow -> molten orange -> blood red ember
  const whiteCore = vec3(5.6, 4.5, 2.6);
  const lemonCol = vec3(4.3, 2.7, 0.42);
  const orangeCol = vec3(2.9, 0.68, 0.05);
  const emberCol = vec3(0.85, 0.10, 0.01);
  const c01 = mix(whiteCore, lemonCol, smoothstep(0.0, 0.22, sFrac));
  const c12 = mix(c01, orangeCol, smoothstep(0.22, 0.56, sFrac));
  const sparkCol = mix(c12, emberCol, smoothstep(0.56, 0.96, sFrac)).mul(sMt.z);
  const sparkAlphaV = float(1.0).sub(smoothstep(0.62, 1.0, sFrac)).mul(sAlive);
  const vSpCol = varying(sparkCol, 'vSparkHdrCol');
  const vSpOp = varying(sparkAlphaV, 'vSparkOp');
  // Razor-sharp tapered plasma needle: bright incandescent leading head (v->1) tapering into thin tail (v->0)
  const spU = uv();
  const taperW = mix(float(0.32), float(1.0), smoothstep(0.05, 0.88, spU.y));
  const dxN = abs(spU.x.sub(0.5)).mul(2.0).div(taperW);
  const dyN = abs(spU.y.sub(0.5)).mul(2.0);
  const coreNeedle = smoothstep(0.08, 1.0, dxN).oneMinus().mul(smoothstep(0.12, 1.0, dyN).oneMinus());
  const headHot = smoothstep(0.55, 0.96, spU.y).mul(smoothstep(0.0, 0.85, dxN).oneMinus());
  sparkMat.colorNode = vSpCol.mul(float(0.82).add(headHot.mul(0.85)));
  sparkMat.opacityNode = coreNeedle.mul(vSpOp);

  const sparkMesh = new T.InstancedMesh(quadGeom, sparkMat, SPARK_COUNT);
  sparkMesh.name = 'GPU_HDR_METAL_SPARKS';
  sparkMesh.frustumCulled = false;
  sparkMesh.renderOrder = 8;
  for (let i = 0; i < SPARK_COUNT; i++) sparkMesh.setMatrixAt(i, idMat);
  sparkMesh.instanceMatrix.needsUpdate = true;
  group.add(sparkMesh);

  // =========================================================================
  // LAYER B: 512 UNDER-HOOD RADIATOR STEAM, OILY ENGINE SMOKE & HDR FIRE (1 DRAW CALL)
  //   kind: 0 = white steam, 1 = thick dark oil smoke, 2 = HDR flickering engine fire
  // =========================================================================
  const hPosAttr = new T.StorageBufferAttribute(new Float32Array(HAZARD_COUNT * 4), 4); // xyz, age
  const hVelAttr = new T.StorageBufferAttribute(new Float32Array(HAZARD_COUNT * 4), 4); // xyz, maxLife
  const hMetaAttr = new T.StorageBufferAttribute(new Float32Array(HAZARD_COUNT * 4), 4); // baseScale, angle, kind, seed

  const hPosBuf = storage(hPosAttr, 'vec4', HAZARD_COUNT);
  const hVelBuf = storage(hVelAttr, 'vec4', HAZARD_COUNT);
  const hMetaBuf = storage(hMetaAttr, 'vec4', HAZARD_COUNT);

  const computeHazardClear = Fn(() => {
    const id = instanceIndex;
    hPosBuf.element(id).assign(vec4(0.0, -120.0, 0.0, 99.0));
    hVelBuf.element(id).assign(vec4(0.0, 0.0, 0.0, 1.0));
    hMetaBuf.element(id).assign(vec4(0.001, 0.0, 0.0, 0.0));
  })().compute(HAZARD_COUNT);

  const computeHazardStep = Fn(() => {
    const id = instanceIndex;
    const idF = float(id);
    const capF = float(HAZARD_COUNT);

    const posAge = hPosBuf.element(id).toVar();
    const velMax = hVelBuf.element(id).toVar();
    const meta = hMetaBuf.element(id).toVar();
    const spawned = float(0.0).toVar();

    const spawnKind = (spanNode, kindVal, originNode) => {
      If(inRingSpan(idF, spanNode.x, spanNode.y, capF), () => {
        const r1 = hash31(idF.add(uFrameSeed.mul(23.1)).add(float(kindVal * 97.3)));
        const r2 = hash31(idF.mul(1.93).add(uFrameSeed.mul(53.7)).add(float(kindVal * 31.1)));
        const isSteam = float(kindVal).lessThan(0.5);
        const isFire = float(kindVal).greaterThan(1.5).and(float(kindVal).lessThan(2.5));
        const isDust = float(kindVal).greaterThan(2.5);
        // Radiator steam vents gently across a wide hood/grille seam and shears cleanly into the slipstream
        const spreadXZ = select(isFire, float(0.36), select(isDust, float(0.75), select(isSteam, float(0.84), float(0.58))));
        const pOff = vec3(
          r1.x.sub(0.5).mul(spreadXZ),
          r1.y.mul(select(isSteam, float(0.14), float(0.22))),
          r1.z.sub(0.5).mul(spreadXZ),
        );
        const upSpd = select(
          isFire,
          float(1.8).add(r2.y.mul(2.0)),
          select(
            isDust,
            float(0.8).add(r2.y.mul(1.5)),
            select(isSteam, float(0.68).add(r2.y.mul(1.05)), float(1.05).add(r2.y.mul(1.35))),
          ),
        );
        const latSpread = select(isDust, float(4.2), select(isSteam, float(1.55), float(1.15)));
        const velCarry = select(isFire, float(0.75), select(isDust, float(0.28), select(isSteam, float(0.34), float(0.46))));
        const vInit = uCarVel.mul(velCarry).add(vec3(
          r2.x.sub(0.5).mul(latSpread),
          upSpd,
          r2.z.sub(0.5).mul(latSpread),
        ));
        const life = select(
          isFire,
          float(0.22).add(r1.z.mul(0.22)),
          select(
            isDust,
            float(0.75).add(r1.z.mul(0.85)),
            select(isSteam, float(1.55).add(r1.z.mul(1.40)), float(1.40).add(r1.z.mul(1.45))),
          ),
        );
        const sz = select(
          isFire,
          float(0.20).add(r2.x.mul(0.18)),
          select(
            isDust,
            float(0.32).add(r2.x.mul(0.28)),
            select(isSteam, float(0.44).add(r2.x.mul(0.36)), float(0.30).add(r2.x.mul(0.26))),
          ),
        );

        posAge.assign(vec4(originNode.add(pOff), 0.001));
        velMax.assign(vec4(vInit, life));
        meta.assign(vec4(sz, r2.y.mul(6.28318), float(kindVal), floor(r1.x.mul(8.0))));
        spawned.assign(1.0);
      });
    };

    spawnKind(uSteamSpan, 0, uHoodOrigin);
    spawnKind(uSmokeSpan, 1, uHoodOrigin);
    spawnKind(uFlameSpan, 2, uHoodOrigin);
    spawnKind(uDustSpan, 3, uSparkOrigin);

    If(spawned.lessThan(0.5), () => {
      const age = posAge.w.add(uDt);
      const maxLife = max(float(0.05), velMax.w);
      If(age.lessThan(maxLife), () => {
        const pos = posAge.xyz.toVar();
        const vel = velMax.xyz.toVar();
        const kind = meta.z;
        const isSteam = kind.lessThan(0.5);
        const isFire = kind.greaterThan(1.5).and(kind.lessThan(2.5));
        const drag = exp(uDt.mul(select(isFire, float(-2.8), select(isSteam, float(-2.55), float(-1.95)))));
        const curlScale = select(isSteam, float(0.72), float(1.05));
        const curlX = sin(pos.y.mul(2.8).add(uTime.mul(3.1)).add(meta.w)).mul(curlScale);
        const curlZ = cos(pos.x.mul(2.6).sub(uTime.mul(2.8)).add(meta.w)).mul(curlScale);
        const windGain = select(isSteam, float(0.95), float(0.68));
        vel.x.assign(vel.x.mul(drag).add(curlX.add(uWindVec.x.mul(windGain)).mul(uDt)));
        vel.z.assign(vel.z.mul(drag).add(curlZ.add(uWindVec.y.mul(windGain)).mul(uDt)));
        vel.y.addAssign(select(isFire, float(3.4), select(isSteam, float(0.86), float(1.42))).mul(uDt));
        pos.addAssign(vel.mul(uDt));
        // Slow alternating CW/CCW drift (eliminates fake fast-spinning pinwheel billboard sprites!)
        const rotSign = select(meta.w.mod(2.0).greaterThan(0.5), float(1.0), float(-1.0));
        const rotRate = select(isSteam, float(0.22), float(0.46));
        meta.y.addAssign(uDt.mul(rotRate).mul(rotSign));
        posAge.assign(vec4(pos, age));
        velMax.xyz.assign(vel);
      }).Else(() => {
        posAge.y.assign(-120.0);
        posAge.w.assign(99.0);
        meta.x.assign(0.001);
      });
    });

    hPosBuf.element(id).assign(posAge);
    hVelBuf.element(id).assign(velMax);
    hMetaBuf.element(id).assign(meta);
  })().compute(HAZARD_COUNT);

  const hazMat = new T.MeshBasicNodeMaterial();
  hazMat.name = 'WEBGPU_ENGINE_FIRE_SMOKE_STEAM_TSL';
  hazMat.transparent = true;
  hazMat.depthWrite = false;
  hazMat.side = T.DoubleSide;

  const hIdx = instanceIndex;
  const hPA = hPosBuf.element(hIdx);
  const hVM = hVelBuf.element(hIdx);
  const hMt = hMetaBuf.element(hIdx);
  const hFrac = clamp(hPA.w.div(max(float(0.05), hVM.w)), 0.0, 1.0);
  const hAlive = select(hPA.w.lessThan(hVM.w).and(hMt.x.greaterThan(0.004)), float(1.0), float(0.0));
  const hIsSteam = hMt.z.lessThan(0.5);
  const hIsFire = hMt.z.greaterThan(1.5).and(hMt.z.lessThan(2.5));
  // Steam expands swiftly into wide, faint atmospheric mist as it disperses into the slipstream
  const hScale = hMt.x.mul(select(
    hIsFire,
    float(0.75).add(hFrac.mul(1.05)),
    select(
      hIsSteam,
      float(0.82).add(pow(max(float(1e-4), hFrac), 0.62).mul(3.95)),
      float(0.65).add(pow(max(float(1e-4), hFrac), 0.72).mul(3.4)),
    ),
  )).mul(hAlive);

  const hCamVec = cameraPosition.sub(hPA.xyz);
  const hCamDist = length(hCamVec);
  const hToCam = hCamVec.div(max(float(0.01), hCamDist));
  const hUpRef = select(abs(hToCam.y).greaterThan(0.98), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0));
  const hRight = normalize(cross(hUpRef, hToCam));
  const hUp = cross(hToCam, hRight);
  // Keep flames upright so licking tongues rise naturally; rotate smoke/steam/dust slowly!
  const hcA = select(hIsFire, float(1.0), cos(hMt.y));
  const hsA = select(hIsFire, float(0.0), sin(hMt.y));
  const hRotR = hRight.mul(hcA).add(hUp.mul(hsA));
  const hRotU = hUp.mul(hcA).sub(hRight.mul(hsA));
  hazMat.positionNode = hPA.xyz
    .add(hRotR.mul(positionLocal.x.mul(hScale)))
    .add(hRotU.mul(positionLocal.y.mul(hScale).mul(select(hIsFire, float(1.65), float(1.0)))));

  // Project live scene sun vector into billboard tangent frame for true 6-way directional lightmap shading!
  const sunL = normalize(uSunDir);
  const vSunTan = varying(vec3(dot(sunL, hRotR), dot(sunL, hRotU), dot(sunL, hToCam)), 'vHazSunTan');
  const vHazInfo = varying(vec4(hFrac, hMt.z, hMt.w, hAlive), 'vHazInfo');
  const vCamDist = varying(hCamDist, 'vHazCamDist');

  const hUv = uv();
  // Select one of the 8 asymmetric turbulent cloud cells in our 4x2 6-way lightmap atlas
  const cellIdx = clamp(floor(vHazInfo.z), 0.0, 7.0);
  const cellCol = cellIdx.mod(4.0);
  const cellRow = floor(cellIdx.div(4.0));
  const atlasUv = vec2(cellCol.add(hUv.x).div(4.0), cellRow.add(hUv.y).div(2.0));

  // Second gently drifting FBM lookup for steam so vapor wisps continuously morph instead of looking like static cards
  const cellIdx2 = cellIdx.add(3.0).mod(8.0);
  const cellCol2 = cellIdx2.mod(4.0);
  const cellRow2 = floor(cellIdx2.div(4.0));
  const driftUv = vec2(
    fract(hUv.x.mul(0.88).add(0.06).add(vHazInfo.x.mul(0.11))),
    fract(hUv.y.mul(0.88).add(0.06).sub(vHazInfo.x.mul(0.22))),
  );
  const atlasUv2 = vec2(cellCol2.add(driftUv.x).div(4.0), cellRow2.add(driftUv.y).div(2.0));

  const posSample = smoke6PosTex ? texture(smoke6PosTex, atlasUv) : vec4(0.7, 0.85, 0.75, smoothstep(0.2, 1.0, length(hUv.sub(0.5).mul(2.0))).oneMinus());
  const negSample = smoke6NegTex ? texture(smoke6NegTex, atlasUv) : vec4(0.4, 0.35, 0.55, 0.65);
  const driftSample = smoke6NegTex ? texture(smoke6NegTex, atlasUv2) : negSample;

  // True 6-Way Directional Lightmap Evaluation (Right/Left, Top/Bottom, Front/Back + Backlit Henyey-Greenstein SSS!)
  const sunR = max(float(0.0), vSunTan.x).mul(posSample.r).add(max(float(0.0), vSunTan.x.negate()).mul(negSample.r));
  const sunU = max(float(0.0), vSunTan.y).mul(posSample.g).add(max(float(0.0), vSunTan.y.negate()).mul(negSample.g));
  const sunF = max(float(0.0), vSunTan.z).mul(posSample.b).add(max(float(0.0), vSunTan.z.negate()).mul(negSample.b));
  const sunLit6 = clamp(sunR.add(sunU).add(sunF).mul(0.85), 0.0, 1.35);
  const skyFill = mix(float(0.32), float(0.68), posSample.g); // soft sky dome overhead, darker self-shadowed underside
  const totalLight = vec3(1.08, 1.00, 0.88).mul(sunLit6.mul(0.78)).add(vec3(0.58, 0.66, 0.78).mul(skyFill.mul(0.52)));

  // Soft isotropic + Henyey-Greenstein forward-scattered lighting for translucent water vapor (no dark clay shadows!)
  const steamBacklit = pow(max(float(1e-4), vSunTan.z.negate()), 3.0);
  const steamSunFactor = mix(float(0.56), float(1.02), clamp(sunLit6, 0.0, 1.0)).mul(0.56).add(steamBacklit.mul(0.36));
  const steamSkyFactor = mix(float(0.58), float(0.88), posSample.g).mul(0.48);
  const steamLight = vec3(1.05, 0.99, 0.91).mul(steamSunFactor).add(vec3(0.68, 0.74, 0.82).mul(steamSkyFactor));

  // Animated dissolving FBM edge erosion over particle age for heavy smoke & dust
  const erodeMask = smoothstep(vHazInfo.x.mul(0.68), vHazInfo.x.mul(0.68).add(0.34), negSample.a);
  const cloudAlpha = posSample.a.mul(erodeMask);

  // Ultra-diffuse, feathery vapor mask for radiator steam: Gaussian radial falloff * dual-layer soft FBM mist
  // (zero hard sprite circles, zero sharp flake erosion, silky exponential thinning into air!)
  const rDist = length(hUv.sub(0.5).mul(2.0));
  const softRad = pow(max(float(1e-4), clamp(float(1.0).sub(rDist), 0.0, 1.0)), 1.85);
  const vaporNoise = mix(float(0.28), float(1.0), posSample.a.mul(0.52).add(driftSample.a.mul(0.48)));
  const softMistDissolve = smoothstep(vHazInfo.x.mul(0.42), vHazInfo.x.mul(0.42).add(0.68), negSample.a.mul(0.55).add(driftSample.a.mul(0.45)));
  const steamAlpha = softRad.mul(vaporNoise).mul(mix(float(0.45), float(1.0), softMistDissolve));

  // Turbulent upward-scrolling FBM flame tongue silhouette (replaces flat orange circles!)
  const fY = hUv.y;
  const fX = hUv.x.sub(0.5).mul(2.0);
  const fScrollUv = vec2(fract(hUv.x.mul(1.5).add(vHazInfo.z.mul(0.17))), fract(hUv.y.mul(1.4).sub(uTime.mul(2.4)).sub(vHazInfo.x.mul(1.2))));
  const fTurb = smoke6NegTex ? texture(smoke6NegTex, vec2(fScrollUv.x.div(4.0), fScrollUv.y.div(2.0))).a : float(0.6);
  const flameWidth = mix(float(0.75), float(0.14), pow(max(float(1e-4), fY), 0.78));
  const flameBody = smoothstep(flameWidth.mul(0.18), flameWidth, abs(fX.add(fTurb.sub(0.5).mul(0.55)))).oneMinus().mul(smoothstep(0.0, 0.16, fY)).mul(smoothstep(0.35, 1.0, fY.add(fTurb.mul(0.28))).oneMinus());
  const flameCore = smoothstep(0.52, 0.92, flameBody.mul(float(1.0).sub(fY.mul(0.55))));

  const isSteamF = vHazInfo.y.lessThan(0.5);
  const isSmokeF = vHazInfo.y.greaterThan(0.5).and(vHazInfo.y.lessThan(1.5));
  const isFireF = vHazInfo.y.greaterThan(1.5).and(vHazInfo.y.lessThan(2.5));
  const isDustF = vHazInfo.y.greaterThan(2.5);
  const steamCol = vec3(0.90, 0.91, 0.92).mul(steamLight);
  const oilSmokeCol = mix(vec3(0.12, 0.11, 0.11), vec3(0.26, 0.25, 0.24), vHazInfo.x).mul(totalLight);
  const dustCol = vec3(0.58, 0.50, 0.40).mul(totalLight);
  const fireCol = mix(
    mix(vec3(0.45, 0.08, 0.02), vec3(2.8, 0.68, 0.06), smoothstep(0.12, 0.62, flameBody)),
    vec3(4.4, 2.9, 0.75),
    flameCore,
  );
  const outCol = select(isFireF, fireCol, select(isDustF, dustCol, select(isSmokeF, oilSmokeCol, steamCol)));
  const stdEnvOp = smoothstep(0.0, 0.12, vHazInfo.x).mul(float(1.0).sub(smoothstep(0.32, 1.0, vHazInfo.x)));
  const steamEnvOp = smoothstep(0.0, 0.18, vHazInfo.x).mul(pow(max(float(1e-4), clamp(float(1.0).sub(vHazInfo.x), 0.0, 1.0)), 1.65));
  const envOp = select(isSteamF, steamEnvOp, stdEnvOp);
  const peakOp = select(isFireF, float(0.92), select(isDustF, float(0.44), select(isSmokeF, float(0.52), float(0.13))));
  const shapeAlpha = select(isFireF, flameBody, select(isSteamF, steamAlpha, cloudAlpha));
  const camSoftFade = select(isFireF, float(1.0), smoothstep(1.05, 3.35, vCamDist));

  hazMat.colorNode = outCol;
  hazMat.opacityNode = shapeAlpha.mul(envOp).mul(peakOp).mul(camSoftFade).mul(vHazInfo.w);

  // Brief 65 ms Incandescent Impact Core Flash Sprite at exact 3D metal-shear locus on hard crashes!
  const flashMat = new T.MeshBasicNodeMaterial();
  flashMat.name = 'WEBGPU_IMPACT_FLASH_TSL';
  flashMat.transparent = true;
  flashMat.depthWrite = false;
  flashMat.blending = T.AdditiveBlending;
  const uFlashAlpha = uniform(0.0);
  const flR = length(uv().sub(0.5).mul(2.0));
  flashMat.colorNode = mix(vec3(4.5, 2.2, 0.45), vec3(6.5, 5.6, 3.8), smoothstep(0.0, 0.55, flR).oneMinus());
  flashMat.opacityNode = pow(max(float(1e-4), clamp(float(1.0).sub(flR), 0.0, 1.0)), 2.4).mul(uFlashAlpha);
  const flashSprite = new T.Sprite(flashMat);
  flashSprite.name = 'GPU_IMPACT_CORE_FLASH';
  flashSprite.renderOrder = 9;
  flashSprite.scale.set(1.6, 1.6, 1.6);
  flashSprite.position.set(0, -100, 0);
  group.add(flashSprite);

  const hazMesh = new T.InstancedMesh(quadGeom, hazMat, HAZARD_COUNT);
  hazMesh.name = 'GPU_ENGINE_FIRE_SMOKE_STEAM';
  hazMesh.frustumCulled = false;
  hazMesh.renderOrder = 7;
  for (let i = 0; i < HAZARD_COUNT; i++) hazMesh.setMatrixAt(i, idMat);
  hazMesh.instanceMatrix.needsUpdate = true;
  group.add(hazMesh);

  // Live flickering orange engine-bay fire PointLight illuminating crumpled hood & tarmac!
  // IMPORTANT: Keep `visible = true` ALWAYS and attach directly to `scene` (NEVER inside `group`, because
  // `puddleReflector`, `carReflectionProbe`, and `mirrors` temporarily hide `destructionVfxGpu.group`!).
  // Hiding ANY Light in Three.js r187 WebGPU mutates `lightsNode.getCacheKey(true)` and forces a synchronous
  // 1.3–4.4s full-scene WGSL/Metal pipeline recompile (`aaefafd4`)!
  const fireLight = new T.PointLight(0xff6b1a, 0.0, 9.5, 1.8);
  fireLight.name = 'ENGINE_FIRE_POINTLIGHT';
  fireLight.visible = true;
  scene.add(fireLight);

  scene.add(group);

  let initialized = false;
  let elapsed = 0;
  let frameCounter = 0;
  let sparkCursor = 0;
  let hazardCursor = 0;
  let lastContacts = 0;
  let scrapeHoldSec = 0;
  let flashTimerSec = 0;
  let lastDerbySparkSeq = 0;
  let rivalHazardCursor = 0;
  let totalSparksSpawned = 0;
  let totalFlamesSpawned = 0;
  const acc = { spark: 0, steam: 0, smoke: 0, flame: 0 };
  const tmpPt = new T.Vector3();

  let activeVfxFrames = 0;

  function clear() {
    if (initialized) {
      renderer.compute([computeSparkClear, computeHazardClear]);
    }
    activeVfxFrames = 0;
    sparkMesh.visible = false;
    hazMesh.visible = false;
    sparkCursor = 0;
    hazardCursor = 0;
    lastContacts = 0;
    scrapeHoldSec = 0;
    flashTimerSec = 0;
    uFlashAlpha.value = 0;
    flashSprite.position.set(0, -100, 0);
    lastDerbySparkSeq = 0;
    rivalHazardCursor = 0;
    acc.spark = acc.steam = acc.smoke = acc.flame = 0;
    fireLight.intensity = 0;
  }

  function prewarm(enable) {
    if (enable) {
      if (!initialized) {
        renderer.compute([computeSparkClear, computeHazardClear]);
        initialized = true;
      }
      uDt.value = 0.016;
      renderer.compute([computeSparkStep, computeHazardStep]);
      sparkMesh.visible = true;
      hazMesh.visible = true;
    } else {
      clear();
    }
  }

  function update(dtSec, {
    state = null,
    pose = null,
    carRoot = null,
    sunDirVec = null,
    windWorldX = 1.0,
    windWorldZ = 0.4,
    rivalHazards = null,
  } = {}) {
    if (!initialized) {
      renderer.compute([computeSparkClear, computeHazardClear]);
      initialized = true;
    }
    const dt = Math.min(0.05, Math.max(0.001, dtSec || 0.016));
    elapsed += dt;
    frameCounter++;
    if (sunDirVec) uSunDir.value.copy(sunDirVec).normalize();

    const impactContacts = state?.impact?.[4] ?? 0;
    const impactImpulseNs = state?.impact?.[5] ?? 0;
    const mech = state?.mechanical;
    const radDamage = mech && mech.length > 0 ? mech[0] : 0;
    const engineHealth = mech && mech.length > 2 ? mech[2] : 1.0;
    const steamLevel = mech && mech.length > 4 ? mech[4] : 0;
    const oilLeak = mech && mech.length > 12 ? mech[12] : 0;

    // Handle reset cleanly when contact counter drops back to 0
    if (impactContacts < lastContacts) {
      lastContacts = impactContacts;
      scrapeHoldSec = 0;
    }
    const newContact = impactContacts > lastContacts;
    if (newContact && impactImpulseNs > 240) {
      // Allow ONLY a brief 140 ms scraping tail after an actual new contact event (ZERO endless sparking!)
      scrapeHoldSec = 0.14;
    } else {
      scrapeHoldSec = Math.max(0, scrapeHoldSec - dt);
    }

    const budgets = computeDestructionVfxBudgets({
      impactContacts,
      lastContacts,
      impactImpulseNs,
      impactG: newContact ? Math.min(35, impactImpulseNs / 320) : 0,
      scrapeHoldSec,
      carSpeedMps: pose?.speed ?? 0,
      radDamage,
      engineHealth,
      steamLevel,
      oilLeak,
      dtSec: dt,
      acc,
    });
    lastContacts = impactContacts;

    const cx = pose?.x ?? 0;
    const cy = pose?.y ?? 0;
    const cz = pose?.z ?? 0;
    const yaw = pose?.yaw ?? 0;
    const fwdX = Math.cos(yaw), fwdZ = -Math.sin(yaw);
    const spd = pose?.speed ?? 0;

    // Compute exact 3D world-space spark origin from the most recent Rust body-space impression point!
    const imps = state?.impressions;
    const impStride = state?.impressionStride ?? 10;
    let foundImp = false;
    if (carRoot && imps && impStride >= 8 && imps.length >= impStride) {
      const nImp = Math.floor(imps.length / impStride);
      for (let i = nImp - 1; i >= 0; i--) {
        const b = i * impStride;
        const mag = Math.hypot(imps[b + 3], imps[b + 4], imps[b + 5]);
        if (mag > 0.005) {
          // Blender car-body (x, y, z) -> Three.js local (x, z, -y) -> world
          tmpPt.set(imps[b], imps[b + 2], -imps[b + 1]).applyMatrix4(carRoot.matrixWorld);
          uSparkOrigin.value.copy(tmpPt);
          foundImp = true;
          break;
        }
      }
    }
    if (!foundImp) {
      uSparkOrigin.value.set(cx + fwdX * 1.45, cy + 0.55, cz + fwdZ * 1.45);
    }
    uSparkBaseVel.value.set(fwdX * spd, 1.4, fwdZ * spd);
    let sparkBurstN = budgets.sparkBurstN;
    let impactDustN = budgets.impactDustN || 0;
    let flashBoost = budgets.flashBoost || 0;
    let sparkStrength = Math.max(0.6, Math.min(2.2, impactImpulseNs / 2400));
    let sparkFloorY = cy - 0.02;

    // Also burst HDR sparks + crisp impact dust pop + brief flash on ANY rival-to-rival collision!
    const dMeta = state?.derbyMeta;
    if (dMeta && dMeta.length >= 16 && dMeta[0] > 0.5) {
      const sSeq = Math.round(dMeta[12] || 0);
      if (sSeq < lastDerbySparkSeq) lastDerbySparkSeq = sSeq;
      if (sSeq > lastDerbySparkSeq && sparkBurstN === 0) {
        lastDerbySparkSeq = sSeq;
        uSparkOrigin.value.set(dMeta[13], dMeta[15], -dMeta[14]);
        uSparkBaseVel.value.set(0, 2.2, 0);
        sparkBurstN = 115;
        impactDustN = 9;
        flashBoost = 0.72;
        sparkStrength = 1.55;
        sparkFloorY = dMeta[15] - 0.52;
      } else {
        lastDerbySparkSeq = sSeq;
      }
    }

    // Crisp 65 ms incandescent impact core flash at exact metal-shear point
    if (flashBoost > 0.1) {
      flashTimerSec = 0.068;
      flashSprite.position.copy(uSparkOrigin.value);
      const fs = 1.1 + flashBoost * 1.4;
      flashSprite.scale.set(fs, fs, fs);
    }
    if (flashTimerSec > 0) {
      flashTimerSec = Math.max(0, flashTimerSec - dt);
      uFlashAlpha.value = Math.min(1.0, flashTimerSec / 0.068);
    } else {
      uFlashAlpha.value = 0;
      flashSprite.position.set(0, -100, 0);
    }

    uSparkSpan.value.set(
      sparkCursor,
      sparkBurstN,
      sparkStrength,
      sparkFloorY,
    );
    sparkCursor = (sparkCursor + sparkBurstN) % SPARK_COUNT;
    totalSparksSpawned += sparkBurstN;

    uDustSpan.value.set(hazardCursor, impactDustN);
    hazardCursor = (hazardCursor + impactDustN) % HAZARD_COUNT;

    // Under-hood emitter origin (Asti '89 engine bay sits at +1.28 m forward, +0.76 m up).
    // Round-robin damaged/wrecked Derby Rivals into the same zero-GC GPU hazard pool when active!
    let hoodX = cx + fwdX * 1.28;
    let hoodY = cy + 0.78;
    let hoodZ = cz + fwdZ * 1.28;
    let emitVelX = fwdX * spd;
    let emitVelZ = fwdZ * spd;
    let steamN = budgets.steamN;
    let smokeN = budgets.smokeN;
    let flameN = budgets.flameN;
    const playerHazardActive = (steamN + smokeN + flameN) > 0;
    if (rivalHazards && rivalHazards.length > 0 && (!playerHazardActive || (frameCounter & 1) === 1)) {
      const rh = rivalHazards[rivalHazardCursor % rivalHazards.length];
      rivalHazardCursor++;
      hoodX = rh.x;
      hoodY = rh.y;
      hoodZ = rh.z;
      emitVelX = rh.vx;
      emitVelZ = rh.vz;
      steamN = rh.steamN;
      smokeN = rh.smokeN;
      flameN = rh.flameN;
    }
    uHoodOrigin.value.set(hoodX, hoodY, hoodZ);
    uCarVel.value.set(emitVelX, 0.0, emitVelZ);

    uSteamSpan.value.set(hazardCursor, steamN);
    hazardCursor = (hazardCursor + steamN) % HAZARD_COUNT;
    uSmokeSpan.value.set(hazardCursor, smokeN);
    hazardCursor = (hazardCursor + smokeN) % HAZARD_COUNT;
    uFlameSpan.value.set(hazardCursor, flameN);
    hazardCursor = (hazardCursor + flameN) % HAZARD_COUNT;
    totalFlamesSpawned += flameN;

    // Flickering live engine fire PointLight (NEVER toggle `.visible` — modulate `intensity` only!)
    if (budgets.fireIntensity > 0.04) {
      const flick = 0.72 + 0.28 * Math.sin(elapsed * 37.0) * Math.cos(elapsed * 23.0);
      fireLight.position.set(hoodX, hoodY + 0.42, hoodZ);
      fireLight.intensity = budgets.fireIntensity * 5.8 * flick;
    } else {
      fireLight.intensity = 0;
    }

    uDt.value = dt;
    uTime.value = elapsed;
    uFrameSeed.value = (frameCounter % 8192) + 1.0;
    uWindVec.value.set(windWorldX, windWorldZ);

    const anySpawn = (uSparkSpan.value.y > 0) || (steamN > 0) || (smokeN > 0) || (flameN > 0) || (fireLight.intensity > 0.01);
    if (anySpawn) {
      activeVfxFrames = 190;
    } else if (activeVfxFrames > 0) {
      activeVfxFrames--;
    }
    const vfxActive = activeVfxFrames > 0;
    sparkMesh.visible = vfxActive;
    hazMesh.visible = vfxActive;
    if (vfxActive) {
      renderer.compute([computeSparkStep, computeHazardStep]);
    }
  }

  return {
    group,
    prewarm,
    update,
    clear,
    getStats: () => ({
      sparkCapacity: SPARK_COUNT,
      hazardCapacity: HAZARD_COUNT,
      totalSparksSpawned,
      totalFlamesSpawned,
      fireLightActive: fireLight.intensity > 0.01,
    }),
    dispose() {
      scene.remove(fireLight);
      scene.remove(group);
      quadGeom.dispose();
      sparkMat.dispose();
      hazMat.dispose();
      flashMat.dispose();
      smoke6PosTex?.dispose?.();
      smoke6NegTex?.dispose?.();
    },
  };
}
