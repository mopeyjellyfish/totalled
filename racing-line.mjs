// Forza / Gran Turismo-Style Dynamic 3D Projected Racing Line (WebGPU + TSL).
//
// Projects a silky-smooth C2 optimal racing-line ribbon directly onto the 3D North Wilkesboro
// Speedway LiDAR oval surface (`apronElevationBlender + 0.048 m` + `polygonOffset`), complete with:
// - Optimal CCW oval trajectory: high straightaway entry (+4.5 m) -> low banked apex kiss (-5.5 m)
//   -> high exit track-out (+4.4 m)
// - 100% Car-Speed-Relative physics braking color: computes real curvature + banking cornering
//   speed limits & backward braking deceleration envelopes around the loop, then compares LIVE
//   car speed (+ rain grip scaling) against every point ahead:
//     * GREEN  = at or below safe speed (full throttle / right speed)
//     * AMBER  = approaching limit (lift / feather brake)
//     * RED    = carrying excess speed for that point (BRAKE NOW — shrinks back to green as you slow!)
// - Animated forward-pointing chevron arrows (`>>>`) flowing in the counter-clockwise driving direction
// - Modes: `full` (whole oval), `braking` (only yellow/red braking zones), `off` (hidden).

import {
  OVAL_HALF_STRAIGHT,
  OVAL_TURN_R,
  apronElevationBlender,
} from './terrain-height.mjs';

// Sample the optimal counter-clockwise Placerville 1/4-Mile Dirt Oval racing line at normalized s ∈ [0, 1).
// Returns `{ bx, by, tx, ty, ox, oy, bankRad }`.
export function sampleOptimalRacingLine(sNorm) {
  const HS = OVAL_HALF_STRAIGHT; // 52 m
  const R = OVAL_TURN_R;         // 31 m
  const Lstr = 2.0 * HS;         // 104 m
  const Larc = Math.PI * R;      // 97.39 m
  const Ltot = 2.0 * Lstr + 2.0 * Larc; // 402.78 m
  const s = (((sNorm % 1) + 1) % 1) * Ltot;

  const smooth = (e0, e1, x) => {
    const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };

  let bx = 0, by = 0, tx = 1, ty = 0, ox = 0, oy = -1;
  let radialOff = 2.2;
  let bankRad = 0.0;

  if (s < Lstr) {
    // South Frontstretch (-HS -> +HS, heading +X East toward Turn 1)
    const u = s / Lstr;
    bx = -HS + s;
    const trackOut = smooth(0.0, 0.28, u);
    const turnIn = smooth(0.72, 1.0, u);
    radialOff = 1.6 + trackOut * 1.6 - turnIn * 1.8;
    by = -(R + radialOff);
    tx = 1; ty = 0; ox = 0; oy = -1;
    bankRad = 0.049;
  } else if (s < Lstr + Larc) {
    // East Banked Turns 1-2 (angle -PI/2 -> +PI/2, 15 deg clay banking)
    const u = (s - Lstr) / Larc;
    const a = -Math.PI * 0.5 + u * Math.PI;
    const ca = Math.cos(a), sa = Math.sin(a);
    const sSin = Math.sin(u * Math.PI);
    const dipShape = sSin * sSin;
    const baseOff = 1.4 * (1 - u) + 1.6 * u;
    radialOff = baseOff * (1 - dipShape) + (-2.8) * dipShape;
    const r = R + radialOff;
    bx = HS + ca * r;
    by = sa * r;
    tx = -sa; ty = ca; ox = ca; oy = sa;
    bankRad = (18.5 * Math.PI / 180) * dipShape;
  } else if (s < 2.0 * Lstr + Larc) {
    // North Backstretch (+HS -> -HS, heading -X West toward Turn 3)
    const u = (s - Lstr - Larc) / Lstr;
    bx = HS - (s - Lstr - Larc);
    const trackOut = smooth(0.0, 0.28, u);
    const turnIn = smooth(0.72, 1.0, u);
    radialOff = 1.6 + trackOut * 1.6 - turnIn * 1.8;
    by = R + radialOff;
    tx = -1; ty = 0; ox = 0; oy = 1;
    bankRad = 0.049;
  } else {
    // West Banked Turns 3-4 (angle +PI/2 -> +3*PI/2, 15 deg clay banking)
    const u = (s - 2.0 * Lstr - Larc) / Larc;
    const a = Math.PI * 0.5 + u * Math.PI;
    const ca = Math.cos(a), sa = Math.sin(a);
    const sSin = Math.sin(u * Math.PI);
    const dipShape = sSin * sSin;
    const baseOff = 1.4 * (1 - u) + 1.6 * u;
    radialOff = baseOff * (1 - dipShape) + (-2.8) * dipShape;
    const r = R + radialOff;
    bx = -HS + ca * r;
    by = sa * r;
    tx = -sa; ty = ca; ox = ca; oy = sa;
    bankRad = (18.5 * Math.PI / 180) * dipShape;
  }

  return { bx, by, tx, ty, ox, oy, bankRad };
}

// Smooth sampled closed-loop centerline points so curvature is C2-continuous at all 4 turn joins.
export function smoothRacingLinePoints(pts, passes = 8) {
  const n = pts.length;
  let cur = pts.map(p => ({ ...p }));
  for (let pass = 0; pass < passes; pass++) {
    const next = new Array(n);
    for (let i = 0; i < n; i++) {
      const p0 = cur[(i - 1 + n) % n];
      const p1 = cur[i];
      const p2 = cur[(i + 1) % n];
      next[i] = {
        ...p1,
        bx: 0.25 * p0.bx + 0.50 * p1.bx + 0.25 * p2.bx,
        by: 0.25 * p0.by + 0.50 * p1.by + 0.25 * p2.by,
        bankRad: 0.25 * p0.bankRad + 0.50 * p1.bankRad + 0.25 * p2.bankRad,
      };
    }
    cur = next;
  }
  return cur;
}

// Compute physically accurate safe cornering + backward braking speed profile (m/s)
// around the closed racing-line loop so colors respond purely relative to live car speed!
export function computeSafeSpeedProfile(rawPts, {
  muCorner = 0.58,      // realistic road/rally-tyre comfortable cornering grip (~0.90 G w/ banking)
  brakeDecelMps2 = 6.2, // comfortable braking deceleration (~0.63 G)
  maxSpeedMps = 62.0,   // ~223 km/h open-straight ceiling
} = {}) {
  const n = rawPts.length;
  const segLen = new Float64Array(n);
  const vSafe = new Float64Array(n);

  // 1. Local curvature cornering grip limit (using wider +/-3 stencil for clean noise-free curvature)
  for (let i = 0; i < n; i++) {
    const p0 = rawPts[(i - 3 + n) % n];
    const p1 = rawPts[i];
    const p2 = rawPts[(i + 3) % n];
    const pNext = rawPts[(i + 1) % n];
    segLen[i] = Math.hypot(pNext.bx - p1.bx, pNext.by - p1.by);

    const ax = p1.bx - p0.bx, ay = p1.by - p0.by;
    const bx = p2.bx - p1.bx, by = p2.by - p1.by;
    const cx = p2.bx - p0.bx, cy = p2.by - p0.by;
    const la = Math.hypot(ax, ay);
    const lb = Math.hypot(bx, by);
    const lc = Math.hypot(cx, cy);
    const area2 = Math.abs(ax * by - ay * bx);
    const kappa = (la > 1e-4 && lb > 1e-4 && lc > 1e-4) ? (2.0 * area2 / (la * lb * lc)) : 0.0;

    if (kappa > 1e-4) {
      const rEff = 1.0 / kappa;
      const tanB = Math.tan(p1.bankRad || 0.0);
      const latGrip = (muCorner + tanB) / Math.max(0.25, 1.0 - muCorner * tanB);
      vSafe[i] = Math.min(maxSpeedMps, Math.sqrt(rEff * 9.81 * latGrip));
    } else {
      vSafe[i] = maxSpeedMps;
    }
  }

  // 2. Two closed-loop backward braking-envelope sweeps:
  //    v_safe[i] <= sqrt(v_safe[i+1]^2 + 2 * a_brake * ds)
  for (let pass = 0; pass < 2; pass++) {
    for (let i = n - 1; i >= 0; i--) {
      const nextV = vSafe[(i + 1) % n];
      const maxBrakeEntry = Math.sqrt(nextV * nextV + 2.0 * brakeDecelMps2 * segLen[i]);
      if (maxBrakeEntry < vSafe[i]) vSafe[i] = maxBrakeEntry;
    }
  }

  // 3. Light cyclic smoothing for silky-smooth green -> amber -> red transitions
  const smoothV = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    smoothV[i] = 0.25 * vSafe[(i - 1 + n) % n] + 0.50 * vSafe[i] + 0.25 * vSafe[(i + 1) % n];
  }
  return smoothV;
}

export function createRacingLine(T, TSL, scene) {
  const SEGS = 320;

  const sampled = [];
  for (let i = 0; i < SEGS; i++) {
    sampled.push(sampleOptimalRacingLine(i / SEGS));
  }
  const rawPts = smoothRacingLinePoints(sampled, 14);
  const safeSpeeds = computeSafeSpeedProfile(rawPts);

  // Build TWO layered 3D meshes so the racing line reads unmistakably as an elevated 3D AR-HUD projection:
  // 1) Floating 3D sculpted HUD channel (`+0.26..+0.36 m` above road, 5-vertex beveled trough cross-section
  //    with raised luminous side rails & hovering center deck)
  // 2) Soft asphalt under-glow projection (`+0.045 m`) grounding the floating 3D HUD to the tarmac!
  const PROFILE = [
    { lat: -0.86, dz: 0.10, u: 0.00 }, // left outer holographic skirt base
    { lat: -0.74, dz: 0.36, u: 0.12 }, // left raised 3D HUD rail peak
    { lat:  0.00, dz: 0.25, u: 0.50 }, // elevated floating center guide deck
    { lat:  0.74, dz: 0.36, u: 0.88 }, // right raised 3D HUD rail peak
    { lat:  0.86, dz: 0.10, u: 1.00 }, // right outer holographic skirt base
  ];
  const PCOUNT = PROFILE.length;

  const hudPos = new Float32Array((SEGS + 1) * PCOUNT * 3);
  const hudUv = new Float32Array((SEGS + 1) * PCOUNT * 2);
  const hudData = new Float32Array((SEGS + 1) * PCOUNT * 3); // (safeSpeedMps, heightNorm, arcDistM)
  const hudIdx = [];

  const gndPos = new Float32Array((SEGS + 1) * 2 * 3);
  const gndUv = new Float32Array((SEGS + 1) * 2 * 2);
  const gndData = new Float32Array((SEGS + 1) * 2 * 3);
  const gndIdx = [];

  let accDist = 0;
  for (let i = 0; i <= SEGS; i++) {
    const idx = i % SEGS;
    const pPrev = rawPts[(i - 1 + SEGS) % SEGS];
    const pCur = rawPts[idx];
    const pNext = rawPts[(i + 1) % SEGS];
    if (i > 0) {
      accDist += Math.hypot(pCur.bx - pPrev.bx, pCur.by - pPrev.by);
    }

    let dtx = pNext.bx - pPrev.bx;
    let dty = pNext.by - pPrev.by;
    const tl = Math.hypot(dtx, dty) || 1.0;
    dtx /= tl; dty /= tl;
    const rx = dty;
    const ry = -dtx;
    const vSafe = safeSpeeds[idx];

    // 1. Elevated 5-point 3D holographic HUD channel ring
    const baseV = i * PCOUNT;
    for (let k = 0; k < PCOUNT; k++) {
      const pr = PROFILE[k];
      const px = pCur.bx + rx * pr.lat;
      const py = pCur.by + ry * pr.lat;
      const pz = apronElevationBlender(px, py) + pr.dz;
      const vi = baseV + k;
      hudPos[vi * 3] = px; hudPos[vi * 3 + 1] = pz; hudPos[vi * 3 + 2] = -py;
      hudUv[vi * 2] = pr.u; hudUv[vi * 2 + 1] = accDist;
      hudData[vi * 3] = vSafe;
      hudData[vi * 3 + 1] = (pr.dz - 0.10) / 0.26; // 0 at skirt bottom -> 1 at rail crest
      hudData[vi * 3 + 2] = accDist;
    }
    if (i < SEGS) {
      for (let k = 0; k < PCOUNT - 1; k++) {
        const a = baseV + k;
        const b = baseV + k + 1;
        const c = baseV + PCOUNT + k + 1;
        const d = baseV + PCOUNT + k;
        hudIdx.push(a, b, c, a, c, d);
      }
    }

    // 2. Soft asphalt under-glow anchor strip directly beneath the floating 3D HUD
    const gL = i * 2;
    const gR = i * 2 + 1;
    const glx = pCur.bx - rx * 0.92;
    const gly = pCur.by - ry * 0.92;
    const grx = pCur.bx + rx * 0.92;
    const gry = pCur.by + ry * 0.92;
    const glz = apronElevationBlender(glx, gly) + 0.044;
    const grz = apronElevationBlender(grx, gry) + 0.044;
    gndPos[gL * 3] = glx; gndPos[gL * 3 + 1] = glz; gndPos[gL * 3 + 2] = -gly;
    gndPos[gR * 3] = grx; gndPos[gR * 3 + 1] = grz; gndPos[gR * 3 + 2] = -gry;
    gndUv[gL * 2] = 0.0; gndUv[gL * 2 + 1] = accDist;
    gndUv[gR * 2] = 1.0; gndUv[gR * 2 + 1] = accDist;
    gndData[gL * 3] = vSafe; gndData[gL * 3 + 1] = 0.0; gndData[gL * 3 + 2] = accDist;
    gndData[gR * 3] = vSafe; gndData[gR * 3 + 1] = 0.0; gndData[gR * 3 + 2] = accDist;
    if (i < SEGS) {
      gndIdx.push(gL, gR, gR + 2, gL, gR + 2, gL + 2);
    }
  }

  const hudGeom = new T.BufferGeometry();
  hudGeom.setAttribute('position', new T.BufferAttribute(hudPos, 3));
  hudGeom.setAttribute('uv', new T.BufferAttribute(hudUv, 2));
  hudGeom.setAttribute('aLineData', new T.BufferAttribute(hudData, 3));
  hudGeom.setIndex(hudIdx);
  hudGeom.computeVertexNormals();
  hudGeom.computeBoundingSphere();

  const gndGeom = new T.BufferGeometry();
  gndGeom.setAttribute('position', new T.BufferAttribute(gndPos, 3));
  gndGeom.setAttribute('uv', new T.BufferAttribute(gndUv, 2));
  gndGeom.setAttribute('aLineData', new T.BufferAttribute(gndData, 3));
  gndGeom.setIndex(gndIdx);
  gndGeom.computeBoundingSphere();

  function rebuildGeometry(sampleFn, groundZFn, { muCorner = 0.58, smoothPasses = 14 } = {}) {
    const smp = [];
    for (let i = 0; i < SEGS; i++) smp.push(sampleFn(i / SEGS));
    const pts = smoothRacingLinePoints(smp, smoothPasses);
    const spds = computeSafeSpeedProfile(pts, { muCorner });
    let dist = 0;
    for (let i = 0; i <= SEGS; i++) {
      const idx = i % SEGS;
      const pPrev = pts[(i - 1 + SEGS) % SEGS];
      const pCur = pts[idx];
      const pNext = pts[(i + 1) % SEGS];
      if (i > 0) dist += Math.hypot(pCur.bx - pPrev.bx, pCur.by - pPrev.by);
      let dtx = pNext.bx - pPrev.bx;
      let dty = pNext.by - pPrev.by;
      const tl = Math.hypot(dtx, dty) || 1.0;
      dtx /= tl; dty /= tl;
      const rx = dty;
      const ry = -dtx;
      const vSafe = spds[idx];
      const baseV = i * PCOUNT;
      for (let k = 0; k < PCOUNT; k++) {
        const pr = PROFILE[k];
        const px = pCur.bx + rx * pr.lat;
        const py = pCur.by + ry * pr.lat;
        const pz = groundZFn(px, py) + pr.dz;
        const vi = baseV + k;
        hudPos[vi * 3] = px; hudPos[vi * 3 + 1] = pz; hudPos[vi * 3 + 2] = -py;
        hudUv[vi * 2] = pr.u; hudUv[vi * 2 + 1] = dist;
        hudData[vi * 3] = vSafe;
        hudData[vi * 3 + 1] = (pr.dz - 0.10) / 0.26;
        hudData[vi * 3 + 2] = dist;
      }
      const gL = i * 2;
      const gR = i * 2 + 1;
      const glx = pCur.bx - rx * 0.92;
      const gly = pCur.by - ry * 0.92;
      const grx = pCur.bx + rx * 0.92;
      const gry = pCur.by + ry * 0.92;
      gndPos[gL * 3] = glx; gndPos[gL * 3 + 1] = groundZFn(glx, gly) + 0.044; gndPos[gL * 3 + 2] = -gly;
      gndPos[gR * 3] = grx; gndPos[gR * 3 + 1] = groundZFn(grx, gry) + 0.044; gndPos[gR * 3 + 2] = -gry;
      gndUv[gL * 2] = 0.0; gndUv[gL * 2 + 1] = dist;
      gndUv[gR * 2] = 1.0; gndUv[gR * 2 + 1] = dist;
      gndData[gL * 3] = vSafe; gndData[gL * 3 + 1] = 0.0; gndData[gL * 3 + 2] = dist;
      gndData[gR * 3] = vSafe; gndData[gR * 3 + 1] = 0.0; gndData[gR * 3 + 2] = dist;
    }
    hudGeom.attributes.position.needsUpdate = true;
    hudGeom.attributes.uv.needsUpdate = true;
    hudGeom.attributes.aLineData.needsUpdate = true;
    hudGeom.computeVertexNormals();
    hudGeom.computeBoundingSphere();
    gndGeom.attributes.position.needsUpdate = true;
    gndGeom.attributes.uv.needsUpdate = true;
    gndGeom.attributes.aLineData.needsUpdate = true;
    gndGeom.computeBoundingSphere();
  }

  const uScrollDist = TSL.uniform(0.0);
  const uFlowDist = TSL.uniform(0.0);
  const uCarSpeedMps = TSL.uniform(0.0);
  const uGripScale = TSL.uniform(1.0); // 1.0 dry -> 0.80 wet rain (warns earlier in rain!)
  const uCarPos = TSL.uniform(new T.Vector3(-24, 2.9, 84));
  const uMode = TSL.uniform(2.0); // 0 = off, 1 = braking only, 2 = full dynamic AR HUD line

  const {
    float, vec3, uv, attribute, positionWorld,
    abs, fract, clamp, mix, smoothstep, length, max, fwidth, sin,
  } = TSL;

  const colGreen = vec3(0.10, 0.92, 0.44);
  const colAmber = vec3(1.00, 0.78, 0.10);
  const colRed = vec3(1.00, 0.14, 0.12);
  const colHotWhite = vec3(0.95, 1.00, 0.98);

  // Shared car-speed-relative color + distance envelope builder
  const buildColorAndFade = () => {
    const lineAttr = attribute('aLineData', 'vec3');
    const safeSpeedMps = lineAttr.x.mul(uGripScale);
    const speedExcess = uCarSpeedMps.sub(safeSpeedMps);
    const amberT = smoothstep(-3.0, 1.2, speedExcess);
    const redT = smoothstep(1.0, 6.2, speedExcess);
    const baseCol = mix(mix(colGreen, colAmber, amberT), colRed, redT);
    const distFromCar = length(positionWorld.sub(uCarPos));
    const distFade = smoothstep(82.0, 205.0, distFromCar).oneMinus().mul(smoothstep(2.0, 5.5, distFromCar));
    const modeMask = mix(
      smoothstep(0.15, 0.45, amberT),
      float(1.0),
      smoothstep(1.2, 1.8, uMode),
    );
    return { lineAttr, baseCol, distFade, modeMask };
  };

  // --- Material 1: Elevated 3D AR-HUD Floating Channel + Sparse Forward Chevrons + Directional Flow Rails ---
  const hudC = buildColorAndFade();
  const hUv = uv();
  const hLat = abs(hUv.x.sub(0.5)).mul(2.0); // 0 = center, 0.76 = 3D rail crest, 1.0 = skirt bottom
  const hHeight = hudC.lineAttr.y;           // 0 = skirt base -> 1 = raised 3D side rail crest

  // Sparse, sleek forward-pointing chevrons (every 20.0 m, crisp 2.6 m tip + subtle comet tail!)
  const chevSpacing = float(20.0);
  const chevCoord = hUv.y.sub(uScrollDist).add(hLat.mul(2.4)).div(chevSpacing);
  const chevPhase = fract(chevCoord);
  const fwChev = max(float(0.008), fwidth(chevCoord).mul(1.35));
  // Leading crisp chevron blade (`0.72..0.85`) + tapered forward-motion tail behind it (`0.50..0.72`)
  const chevHead = smoothstep(0.72, float(0.72).add(fwChev), chevPhase)
    .mul(smoothstep(float(0.86).sub(fwChev), float(0.86), chevPhase).oneMinus());
  const chevTail = smoothstep(0.46, 0.74, chevPhase)
    .mul(smoothstep(0.76, 0.86, chevPhase).oneMinus())
    .mul(0.32);
  const chevWidthMask = smoothstep(0.62, 0.84, hLat).oneMinus();
  const chevronGlow = clamp(chevHead.add(chevTail), 0.0, 1.0).mul(chevWidthMask);

  // Continuous forward-flowing directional light stream on the raised 3D HUD rails + fine center beam!
  // Moves smoothly forward (`uFlowDist`) so the line's motion itself clearly shows direction of travel!
  const railDist = abs(hLat.sub(0.76));
  const railLine = smoothstep(0.015, 0.11, railDist).oneMinus();
  const flowCoord = hUv.y.sub(uFlowDist).div(5.2);
  const flowPhase = fract(flowCoord);
  // Asymmetric sawtooth comet pulses gliding forward (sharp leading edge, soft trailing tail!)
  const railPulse = smoothstep(0.18, 0.88, flowPhase).mul(smoothstep(0.90, 1.0, flowPhase).oneMinus());
  const railGlow = railLine.mul(float(0.34).add(railPulse.mul(0.66)));

  // Fine glowing directional centerline pulse stream
  const centerLine = smoothstep(0.015, 0.11, hLat).oneMinus();
  const centerFlow = fract(hUv.y.sub(uFlowDist.mul(1.25)).div(7.5));
  const centerPulse = smoothstep(0.25, 0.85, centerFlow).mul(smoothstep(0.88, 1.0, centerFlow).oneMinus());
  const centerGlow = centerLine.mul(float(0.18).add(centerPulse.mul(0.42)));

  // Translucent glassy HUD body fill + vertical holographic skirt gradient (fade cleanly toward skirt bottom)
  const skirtFade = smoothstep(0.0, 0.42, hHeight);
  const scanWave = sin(hUv.y.sub(uFlowDist.mul(0.8)).mul(2.4)).mul(0.5).add(0.5);
  const holoFill = smoothstep(0.45, 0.88, hLat).oneMinus().mul(float(0.08).add(scanWave.mul(0.05)));

  const hudIntensity = clamp(
    chevronGlow.mul(0.95).add(railGlow.mul(0.88)).add(centerGlow.mul(0.65)).add(holoFill),
    0.0,
    1.0,
  );
  // Crisp luminous HUD core highlight on chevron tips & raised 3D rails so it feels "in the HUD"
  const hotCore = clamp(chevHead.mul(chevWidthMask).mul(0.45).add(railLine.mul(railPulse).mul(0.50)), 0.0, 0.65);
  const hudRgb = mix(hudC.baseCol, colHotWhite, hotCore);
  const hudAlpha = hudIntensity.mul(skirtFade).mul(hudC.distFade).mul(hudC.modeMask).mul(0.84);

  const hudMat = new T.MeshBasicNodeMaterial();
  hudMat.name = 'Forza_3D_AR_HUD_Racing_Line_TSL';
  hudMat.transparent = true;
  hudMat.depthWrite = false;
  hudMat.side = T.DoubleSide;
  hudMat.colorNode = hudRgb;
  hudMat.opacityNode = hudAlpha;

  const hudMesh = new T.Mesh(hudGeom, hudMat);
  hudMesh.name = 'FORZA_RACING_LINE_3D_HUD';
  hudMesh.renderOrder = 6;
  hudMesh.frustumCulled = false;

  // --- Material 2: Subtle Diffused Ground Light Projection Anchoring the 3D HUD to the Tarmac ---
  const gndC = buildColorAndFade();
  const gUv = uv();
  const gLat = abs(gUv.x.sub(0.5)).mul(2.0);
  const gGlow = smoothstep(0.15, 1.0, gLat).oneMinus().mul(0.20);
  const gChevCoord = gUv.y.sub(uScrollDist).add(gLat.mul(2.4)).div(20.0);
  const gChevPhase = fract(gChevCoord);
  const gChev = smoothstep(0.58, 0.80, gChevPhase).mul(smoothstep(0.80, 0.90, gChevPhase).oneMinus()).mul(smoothstep(0.25, 0.95, gLat).oneMinus());
  const gndAlpha = clamp(gGlow.add(gChev.mul(0.24)), 0.0, 0.42).mul(gndC.distFade).mul(gndC.modeMask);

  const gndMat = new T.MeshBasicNodeMaterial();
  gndMat.name = 'Forza_3D_AR_HUD_GroundGlow_TSL';
  gndMat.transparent = true;
  gndMat.depthWrite = false;
  gndMat.side = T.DoubleSide;
  gndMat.polygonOffset = true;
  gndMat.polygonOffsetFactor = -3;
  gndMat.polygonOffsetUnits = -3;
  gndMat.colorNode = gndC.baseCol;
  gndMat.opacityNode = gndAlpha;

  const gndMesh = new T.Mesh(gndGeom, gndMat);
  gndMesh.name = 'FORZA_RACING_LINE_GROUND_GLOW';
  gndMesh.renderOrder = 4;
  gndMesh.frustumCulled = false;

  const group = new T.Group();
  group.name = 'FORZA_RACING_LINE_3D';
  group.add(gndMesh, hudMesh);
  scene.add(group);

  let mode = 'off'; // 'full' | 'braking' | 'off' (off by default; press G or Pause Menu to toggle)
  let hudHidden = false;
  let menuHidden = true; // Hidden by default on Main Menu until player enters driving mode!
  let scrollDist = 0;
  let flowDist = 0;
  let smoothSpeedMps = 0;

  function syncVisibility() {
    group.visible = !hudHidden && !menuHidden && mode !== 'off';
    uMode.value = mode === 'full' ? 2.0 : mode === 'braking' ? 1.0 : 0.0;
  }

  function setMode(next) {
    if (next === 'off' || next === 'braking' || next === 'full') {
      mode = next;
      syncVisibility();
    }
    return mode;
  }

  function cycleMode() {
    const order = ['full', 'braking', 'off'];
    const next = order[(order.indexOf(mode) + 1) % order.length];
    return setMode(next);
  }

  function setHudHidden(hidden) {
    hudHidden = !!hidden;
    syncVisibility();
  }

  function setMenuHidden(hidden) {
    menuHidden = !!hidden;
    syncVisibility();
  }

  function update(dt, carPos, carSpeedMps = 0, wetness = 0) {
    if (!group.visible) return;
    const clampedDt = Math.min(0.05, Math.max(0, dt || 0));
    const targetSpd = Math.abs(carSpeedMps || 0);
    const alpha = 1.0 - Math.exp(-clampedDt * 14.0);
    smoothSpeedMps += (targetSpd - smoothSpeedMps) * alpha;
    // Sparse chevrons glide smoothly forward; directional rail energy pulses flow briskly to show travel direction!
    scrollDist = (scrollDist + clampedDt * Math.max(8.5, smoothSpeedMps * 0.50)) % 20000.0;
    flowDist = (flowDist + clampedDt * Math.max(14.0, smoothSpeedMps * 0.85)) % 20000.0;
    uScrollDist.value = scrollDist;
    uFlowDist.value = flowDist;
    uCarSpeedMps.value = smoothSpeedMps;
    uGripScale.value = 1.0 - Math.max(0, Math.min(1, wetness || 0)) * 0.20;
    if (carPos) uCarPos.value.copy(carPos);
  }

  syncVisibility();
  return {
    mesh: group,
    setMode,
    cycleMode,
    getMode: () => mode,
    setHudHidden,
    setMenuHidden,
    setMapSpline: rebuildGeometry,
    update,
  };
}
