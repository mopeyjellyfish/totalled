// Full-Car 1,792-Droplet Non-Uniform Aerodynamic Lagrangian WebGPU Window Rain & 3D Wipers.
//
// Inspired by Assetto Corsa CSP RainFX & Driveclub — ZERO uniform sliding textures, ZERO
// rotating grids, and distinct real-world aerodynamics on EVERY window of the Asti '89:
//
// 1. FRONT WINDSHIELD (`1,024` Independent Lagrangian GPU Droplets + 384x192 Persistent Wet
//    Trails & Twin-Wiper Film + 512x256 HalfFloat Metaball Dome RenderTarget):
//    - Non-uniform aerodynamic vector field: bottom cowl stagnation zone (`y < 0.14 m`),
//      accelerating upward mid/upper slipstream, curved outward A-pillar split flow, and
//      roof-header drip-down runoff!
//    - Spatial glass micro-roughness map (`glassRough(x, y)`) so individual drops snag,
//      hesitate, wobble, coalesce, surge, and re-pin asynchronously!
//    - Real 3D split tandem wiper arms sweeping 0 -> 103 deg, clearing individual droplets &
//      trails in twin arcs, pushing water ridges ahead of the rubber, leaving subtle imperfect
//      radial rubber micro-streaks, and letting water drip back down from the upper arc rim!
//
// 2. ALL 7 SIDE & REAR WINDOWS (`768` Independent Lagrangian GPU Droplets -> 512x256 Multi-Zone
//    Side/Rear HalfFloat Metaball Dome RenderTarget):
//    - Left & Right Front/Rear/Quarter Side Windows (`74 deg` near-vertical parallel glass):
//      * Wing Mirror Wake Shadow & Swirling Horseshoe Vortex behind each door mirror!
//      * A-Pillar Runoff Spillover onto upper front door glass at speed!
//      * Low parallel shear vs strong gravity (bulbous hanging drops at city speed, diagonal
//        rearward & vortex-curled migration at highway speed, windward/leeward crosswind!).
//    - Rear Hatch Window (`52 deg` rear-facing hatchback glass):
//      * Roof-spoiler upper shadow at speed + turbulent recirculating rear-wake curl eddies
//        + lateral-G cornering sway!

export const DROP_COUNT = 2560;
export const SIDE_DROP_COUNT = 1536;
export const TRAIL_W = 512;
export const TRAIL_H = 256;
export const DOME_RT_W = 1024;
export const DOME_RT_H = 512;
export const SIDE_RT_W = 1024;
export const SIDE_RT_H = 768;

// Backwards-compatible aliases
export const WS_SIM_W = TRAIL_W;
export const WS_SIM_H = TRAIL_H;

// Multi-zone Side/Rear Atlas stacked VERTICALLY for isotropic ~3mm/px square texels in 512x512 RT!
export const SIDE_ATLAS = {
  totalW: 1.72,
  totalH: 1.38,
  leftY0: 0.02,  leftSpan: 1.68, // Left windows (Door_FL, Door_RL, Quarter_L)
  rightY0: 0.48, rightSpan: 1.68, // Right windows (Door_FR, Door_RR, Quarter_R)
  rearY0: 0.94,  rearSpan: 1.24, // Rear Hatch_Glass
};

// Bake the affine pane transform into a separate vertex attribute. Every
// pane can use one optical shader while retaining its own wet trail region.
export function sideAtlasUV(uv, glazingIdx, fullDoor = false) {
  const rear = glazingIdx === 7;
  const left = glazingIdx % 2 === 1;
  const start = rear || fullDoor || glazingIdx <= 2 ? 0 : glazingIdx <= 4 ? 0.84 : 1.43;
  const span = rear ? SIDE_ATLAS.rearSpan : fullDoor ? SIDE_ATLAS.leftSpan
    : glazingIdx <= 2 ? 0.84 : glazingIdx <= 4 ? 0.59 : 0.25;
  const base = rear ? SIDE_ATLAS.rearY0 : left ? SIDE_ATLAS.leftY0 : SIDE_ATLAS.rightY0;
  const coords = new Float32Array(uv.length);
  for (let i = 0; i < uv.length; i += 2) {
    coords[i] = (uv[i] * span + .02 + start) / SIDE_ATLAS.totalW;
    coords[i+1] = (uv[i+1] * (rear ? .35 : .41) + base) / SIDE_ATLAS.totalH;
  }
  return coords;
}

// Exact Asti '89 windshield geometry in `Windscreen` local coordinates (verified from car.glb):
export const WS_PLANE = {
  widthM: 1.384,
  slopeHeightM: 0.732,
  normal: [0.611, 0.792, 0.0],
  pivotLeft: { x: -0.517, y: 0.014, rMin: 0.012, rMax: 0.580 },
  pivotRight: { x: 0.072, y: 0.014, rMin: 0.012, rMax: 0.580 },
  maxSweepRad: 1.80, // ~103 degrees
};

export const WIPER_PARK_RAD = 0.065;
const PARK = WIPER_PARK_RAD;

// Project each pane into the shared droplet atlas in vehicle coordinates.
// Individual doors may have different origins, scales or hinge rotations.
export function paneRainUV(T, position, meshToBody, rear) {
  const p = new T.Vector3();
  const out = new Float32Array(position.count * 2);
  let left = Infinity, bottom = Infinity, right = -Infinity, top = -Infinity;
  for (let i = 0; i < position.count; i++) {
    p.fromBufferAttribute(position, i).applyMatrix4(meshToBody);
    const u = Math.fround(rear ? p.z : -p.x);
    p.y = Math.fround(p.y);
    out[2*i] = u;
    out[2*i+1] = p.y;
    left = Math.min(left, u);
    right = Math.max(right, u);
    bottom = Math.min(bottom, p.y);
    top = Math.max(top, p.y);
  }
  for (let i = 0; i < out.length; i += 2) {
    out[i] = (out[i] - left) / Math.max(1e-5, right - left);
    out[i+1] = (out[i+1] - bottom) / Math.max(1e-5, top - bottom);
  }
  return out;
}

// The enclosed fleet rigs have a glazed windscreen whose static wipers hide
// once live rain sweeps begin. Fit the two sweep radii and pivots to the
// actual outer glass laminate plane so blades glide clear of glass and cowl.
export function fitWiperArms(T, mesh) {
  mesh.geometry.computeBoundingBox();
  const { min, max } = mesh.geometry.boundingBox;
  const pos = mesh.geometry.attributes?.position;
  const nrm = mesh.geometry.attributes?.normal;
  // Measure the outer glass face (normal +X/+Y) so glass thickness never tilts
  // the wiper sweep plane backward through the windscreen or cowl.
  let botX = -Infinity, botY = min.y, topX = -Infinity, topY = max.y;
  let hasOuter = false;
  if (pos && nrm) {
    const spanY = Math.max(1e-4, max.y - min.y);
    for (let i = 0; i < pos.count; i++) {
      if (nrm.getX(i) > 0.32 && nrm.getY(i) > 0.25 && Math.abs(nrm.getZ(i)) <= 0.38) {
        const x = pos.getX(i), y = pos.getY(i);
        const h = (y - min.y) / spanY;
        if (h < 0.20 && x > botX) { botX = x; botY = y; hasOuter = true; }
        if (h > 0.80 && x > topX) { topX = x; topY = y; hasOuter = true; }
      }
    }
  }
  const baseX = hasOuter && Number.isFinite(botX) ? botX : max.x;
  const baseY = hasOuter && Number.isFinite(botX) ? botY : min.y;
  const headX = hasOuter && Number.isFinite(topX) ? topX : min.x;
  const headY = hasOuter && Number.isFinite(topX) ? topY : max.y;
  const along = new T.Vector3(0, 0, 1);
  const up = new T.Vector3(headX - baseX, headY - baseY, 0);
  const slopeLen = Math.max(1e-4, up.length());
  up.divideScalar(slopeLen);
  const inward = along.clone().cross(up); // points into cabin (-X, -Y)
  const outward = inward.clone().negate();
  const frame = new T.Group();
  frame.name = 'Glass sweep plane';
  frame.position.set(baseX, baseY, (min.z + max.z) / 2)
    .addScaledVector(up, 0.012)
    .addScaledVector(outward, 0.015);
  frame.scale.set((max.z - min.z) / WS_PLANE.widthM, slopeLen / WS_PLANE.slopeHeightM, 1);
  frame.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(along, up, inward));
  mesh.add(frame);
  const material = new T.MeshStandardMaterial({ color: 0x14171b, roughness: 0.52, metalness: 0.25 });
  const box = new T.BoxGeometry();
  const arms = [WS_PLANE.pivotLeft, WS_PLANE.pivotRight].map(p => {
    const pivot = new T.Group();
    pivot.position.set(p.x, p.y, 0);
    const blade = new T.Mesh(box, material);
    blade.position.x = (p.rMin + p.rMax) / 2;
    blade.scale.set(p.rMax - p.rMin, 0.014, 0.011);
    const arm = new T.Mesh(box, material);
    // -Z in frame local space is outward along the glass normal, keeping the arm clear of the pane.
    arm.position.set(blade.position.x / 2, -0.008, -0.011);
    arm.scale.set(blade.position.x, 0.010, 0.010);
    pivot.add(blade, arm);
    frame.add(pivot);
    pivot.rotation.z = PARK;
    return pivot;
  });
  return {
    frame,
    setAngle(angle) { for (const arm of arms) arm.rotation.z = PARK + angle; },
    dispose() { frame.removeFromParent(); box.dispose(); material.dispose(); },
  };
}

export const WIPER_MODES = ['auto', 'off', 'slow', 'fast'];
export const WIPER_LABELS = {
  auto: 'Wipers: Auto (V)',
  off: 'Wipers: Off (V)',
  slow: 'Wipers: Slow (V)',
  fast: 'Wipers: Fast (V)',
};

// Pure helper exported for unit testing: exact volume-conserving droplet collision & coalescence!
// When two water drops collide on glass, volume adds (`mNew = mA + mB`), radius grows via cube-root
// law (`r ~ cbrt(m)`), and linear momentum transfers smoothly (`vNew = (mA*vA + mB*vB) / mNew`).
export function computeDropRadiusM(mass) {
  const m = Math.max(0.05, Math.min(3.4, mass || 0.05));
  return 0.00088 + Math.pow(m, 0.38) * 0.00215;
}

export function computeCoalescedDrop(massA, vxA, vyA, massB, vxB = 0, vyB = 0) {
  const mA = Math.max(0, massA || 0);
  const mB = Math.max(0, massB || 0);
  const rawSum = mA + mB;
  const mass = Math.min(3.4, rawSum);
  const inv = rawSum > 1e-6 ? 1.0 / rawSum : 0.0;
  return {
    mass,
    radiusM: computeDropRadiusM(mass),
    vx: (mA * vxA + mB * vxB) * inv,
    vy: (mA * vyA + mB * vyB) * inv,
  };
}

// Pure helper exported for unit testing: compute physically distinct aerodynamic, gravity &
// 3-axis G-force telemetry across windshield (37.7°), side windows (74°), and rear hatch (52°)!
export function computeGlassFlowForces({
  speedMps = 0,
  yawRad = 0,
  yawRateRadS = 0,
  longAccelMps2 = 0,
  verticalJoltG = 0,
  windWorldX = 1.1,
  windWorldZ = 0.5,
} = {}) {
  const c = Math.cos(yawRad), s = Math.sin(yawRad);
  const windFwd = windWorldX * c - windWorldZ * s;
  const windRight = windWorldX * s + windWorldZ * c;

  const relHeadAir = speedMps - windFwd;

  // 1. Windshield (37.7° raked forward-facing):
  //    - Standstill (0 km/h): gravity (`-1.18`) pulls heavy drops downward.
  //    - Balance speed (~35 km/h / 9.6 m/s): aerodynamic stagnation pressure balances gravity -> drops stall & shudder!
  //    - Highway speed (70-140 km/h): quadratic aero drag (`½ ρ Cd v²`) overpowers gravity & sweeps drops UP & OUT toward A-pillars!
  const gravDown = -1.18;
  const aeroUp = relHeadAir >= 0
    ? Math.min(5.8, 0.0128 * relHeadAir * relHeadAir)
    : -Math.min(1.6, 0.0085 * relHeadAir * relHeadAir);
  // Launch acceleration pushes drops UP/BACK on raked glass; hard braking lurches loose drops DOWN/FORWARD!
  const longInertia = Math.max(-2.8, Math.min(2.8, longAccelMps2 * 0.22));

  // Cornering lateral G (`yawRate * speed`) & real ambient crosswind deflect streaming drops diagonally!
  const latG = Math.max(-3.2, Math.min(3.2, yawRateRadS * speedMps * 0.26));
  const crossWindPush = Math.max(-1.6, Math.min(1.6, windRight * 0.16));

  const wsFx = latG + crossWindPush;
  const wsFy = gravDown + aeroUp + longInertia;

  // 2. Side windows (74° near-vertical, parallel to free stream):
  //    Lower parallel shear than raked windshield, stronger gravity (`sin(74°) = 0.96`),
  //    plus windward/leeward crosswind asymmetry!
  const sideBackAir = relHeadAir >= 0
    ? Math.min(4.4, 0.0062 * relHeadAir * relHeadAir + 0.068 * relHeadAir)
    : Math.max(-1.8, -0.0045 * relHeadAir * relHeadAir + 0.055 * relHeadAir);
  const sideDown = -1.48;
  // Windward multiplier (>1 when wind blows onto that side of the car, <1 on sheltered leeward side!)
  const leftWindward = Math.max(0.40, Math.min(1.75, 1.0 + windRight * 0.18));
  const rightWindward = Math.max(0.40, Math.min(1.75, 1.0 - windRight * 0.18));

  // Kerb/bump suspension shock temporarily weakens surface-tension pinning so hesitant drops break free!
  const bumpShake = Math.max(0.0, Math.min(0.62, Math.abs(verticalJoltG || 0) * 0.28));

  return {
    wsFx,
    wsFy,
    aeroDiverge: relHeadAir > 2.5 ? Math.min(2.6, 0.0075 * relHeadAir * relHeadAir) : 0,
    relHeadAir,
    longInertia,
    latG,
    sideBackAir,
    sideDown,
    leftWindward,
    rightWindward,
    bumpShake,
  };
}

export function stepWiperController(ctrl, dtSec, rainIntensity = 0, splashBurst = 0, windscreenBroken = false) {
  const dt = Math.min(0.05, Math.max(0, dtSec || 0));
  ctrl.prevAngle = ctrl.angle;

  let freqHz = 0;
  let pauseSec = 0;
  const wetDemand = Math.max(rainIntensity, splashBurst * 1.25);

  if (!windscreenBroken) {
    if (ctrl.mode === 'fast') {
      freqHz = 1.38;
    } else if (ctrl.mode === 'slow') {
      freqHz = 0.82;
    } else if (ctrl.mode === 'auto') {
      if (wetDemand > 0.65) {
        freqHz = 1.32;
      } else if (wetDemand > 0.25) {
        freqHz = 0.84;
      } else if (wetDemand > 0.04) {
        freqHz = 0.78;
        pauseSec = 1.5;
      }
    }
  }

  if (freqHz <= 0) {
    if (ctrl.phase > 0.001 && ctrl.phase < 1.0) {
      ctrl.phase = Math.min(1.0, ctrl.phase + dt * 0.95);
      if (ctrl.phase >= 1.0) {
        ctrl.phase = 0;
        ctrl.dwellTimer = 0;
      }
    } else {
      ctrl.phase = 0;
      ctrl.dwellTimer = 0;
    }
  } else {
    if (ctrl.dwellTimer > 0) {
      ctrl.dwellTimer = Math.max(0, ctrl.dwellTimer - dt);
    } else {
      ctrl.phase += dt * freqHz;
      if (ctrl.phase >= 1.0) {
        ctrl.phase = pauseSec > 0 ? 0 : (ctrl.phase - 1.0);
        ctrl.dwellTimer = pauseSec;
      }
    }
  }

  const s = 0.5 - 0.5 * Math.cos(ctrl.phase * Math.PI * 2.0);
  ctrl.angle = s * WS_PLANE.maxSweepRad;
  return ctrl.angle;
}

// Split `asti.asset07/Windscreen_Wipers` into 2 real 3D animated tandem wiper arms!
function rig3DWiperArms(T, carScene) {
  let srcMesh = null;
  carScene?.traverse(o => {
    if (o.isMesh && (o.userData?.part_id === 'asti.asset07/Windscreen_Wipers' || o.name === 'Windscreen_Wipers')) {
      srcMesh = o;
    }
  });
  if (!srcMesh || !srcMesh.geometry?.attributes?.position) {
    return { leftPivot: null, rightPivot: null, setAngle: () => {} };
  }

  const parent = srcMesh.parent;
  const srcGeom = srcMesh.geometry.index ? srcMesh.geometry.toNonIndexed() : srcMesh.geometry;
  const posAttr = srcGeom.attributes.position;
  const nrmAttr = srcGeom.attributes.normal;
  const uvAttr = srcGeom.attributes.uv;

  const buildSideArm = (name, isLeft, blade) => {
    const pOut = [], nOut = [], uOut = [];
    for (let i = 0; i < posAttr.count; i += 3) {
      const cz = (posAttr.getZ(i) + posAttr.getZ(i + 1) + posAttr.getZ(i + 2)) / 3.0;
      if (isLeft ? cz >= 0.02 : cz < 0.02) continue;
      for (let k = 0; k < 3; k++) {
        const vi = i + k;
        pOut.push(
          posAttr.getX(vi), posAttr.getY(vi), posAttr.getZ(vi),
        );
        if (nrmAttr) nOut.push(nrmAttr.getX(vi), nrmAttr.getY(vi), nrmAttr.getZ(vi));
        else nOut.push(0, 1, 0);
        if (uvAttr) uOut.push(uvAttr.getX(vi), uvAttr.getY(vi));
        else uOut.push(0, 0);
      }
    }
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.BufferAttribute(new Float32Array(pOut), 3));
    g.setAttribute('normal', new T.BufferAttribute(new Float32Array(nOut), 3));
    g.setAttribute('uv', new T.BufferAttribute(new Float32Array(uOut), 2));
    // Keep the authored cross section and fit its length to the rubber
    // contact interval used by the drop, film and ridge shaders.
    g.computeBoundingBox();
    const centre = g.boundingBox.getCenter(new T.Vector3());
    const span = g.boundingBox.max.z - g.boundingBox.min.z;
    g.translate(-centre.x, -centre.y, -g.boundingBox.min.z);
    g.scale(1, 1, (blade.rMax - blade.rMin) / Math.max(0.001, span));
    g.translate(0, 0, blade.rMin);
    g.computeBoundingSphere();

    const mat = new T.MeshStandardMaterial({ color: 0x16181c, roughness: 0.42, metalness: 0.35 });
    const mesh = new T.Mesh(g, mat);
    mesh.name = name;
    mesh.castShadow = true;
    mesh.receiveShadow = true;

    const pivot = new T.Group();
    pivot.name = `${name}_Pivot`;
    // Bottom edge of the glass in the Rook glazing parent, offset
    // along the outer normal to clear the laminated pane.
    const [nx, ny] = WS_PLANE.normal;
    pivot.position.set(0.299 - blade.y * ny + nx * 0.016, -0.282 + blade.y * nx + ny * 0.016, blade.x);
    pivot.add(mesh);
    parent?.add(pivot);
    return pivot;
  };

  const leftPivot = buildSideArm('Wiper_Arm_Left', true, WS_PLANE.pivotLeft);
  const rightPivot = buildSideArm('Wiper_Arm_Right', false, WS_PLANE.pivotRight);
  srcMesh.visible = false;
  if (srcGeom !== srcMesh.geometry) srcGeom.dispose();

  const sweepAxis = new T.Vector3(...WS_PLANE.normal).normalize();
  const qTmp = new T.Quaternion();

  function setAngle(angleRad) {
    qTmp.setFromAxisAngle(sweepAxis, -(angleRad + PARK));
    leftPivot.quaternion.copy(qTmp);
    rightPivot.quaternion.copy(qTmp);
  }

  setAngle(0);
  return { leftPivot, rightPivot, setAngle };
}

export function createWindowRainSystem(T, TSL, renderer, carScene) {
  const {
    Fn, If, float, int, uint, vec2, vec3, vec4,
    uniform, storage, instanceIndex,
    positionLocal, uv, texture, varying,
    sin, cos, exp, pow, atan, dot, fract, floor, abs, clamp, mix, smoothstep, min, max, length, select,
  } = TSL;

  // --- Shared Live Telemetry Uniforms ---
  const uDt = uniform(0.016);
  const uTime = uniform(0.0);
  const uFrameSeed = uniform(1.0);
  const uRainRate = uniform(0.0);
  const uSplashRate = uniform(0.0);
  const uFlowForce = uniform(new T.Vector2(0.0, -1.18));
  const uAeroDiverge = uniform(0.0);
  const uRelHeadAir = uniform(0.0);
  const uBumpShake = uniform(0.0);
  // These are the same Rust panel ice fractions used by the glass shader.
  const frost = uniform(0), sideFrost = uniform(0);
  const uSideFlow = uniform(new T.Vector4(0.0, -1.48, 1.0, 1.0)); // x=sideBackAir, y=sideDown, z=leftWind, w=rightWind
  const uSideInertia = uniform(new T.Vector2(0.0, 0.0));          // x=longInertia, y=latG
  const uWiperPrev = uniform(0.0);
  const uWiperCur = uniform(0.0);
  const uSunDir = uniform(new T.Vector3(0.45, 0.72, 0.52).normalize());
  const uDaylight = uniform(1.0);

  // Cube-root volume conservation radius law: fine beads ~1.5mm, coalesced heavy teardrops up to ~4.3mm!
  const dropRadiusTsl = m => float(0.00088).add(pow(clamp(m, 0.05, 3.4), 0.38).mul(0.00215));

  // Sin-free Dave Hoskins 2D GPU hash — ZERO fast-trig range-reduction banding on Vulkan/Metal/DX12!
  const hash12 = (a, b) => {
    const p3 = fract(vec3(a, b, a).mul(0.1031));
    const p3b = p3.add(dot(p3, vec3(p3.y, p3.z, p3.x).add(33.33)));
    return fract(p3b.x.add(p3b.y).mul(p3b.z));
  };
  const hash11 = p => hash12(p, p.mul(0.713).add(17.3));
  const hash32 = (a, b) => vec3(
    hash12(a.add(1.37), b.mul(1.13).add(3.7)),
    hash12(a.mul(2.17).add(19.3), b.mul(3.71).add(7.1)),
    hash12(a.mul(3.41).add(53.7), b.mul(5.23).add(23.9)),
  );

  // Static high-frequency isotropic glass micro-roughness (1.8cm wax/dust micro-patches, ZERO periodic bands!)
  const glassMicroFriction = (x, y) => {
    const cx = floor(x.mul(55.0));
    const cy = floor(y.mul(55.0));
    const h = hash12(cx.add(11.3), cy.add(29.7));
    return float(0.84).add(h.mul(0.34));
  };

  // =========================================================================
  // POOL A: 1,024 FRONT WINDSHIELD LAGRANGIAN DROPLETS + 384x192 TRAILS/WIPER
  // =========================================================================
  const dPosAttr = new T.StorageBufferAttribute(new Float32Array(DROP_COUNT * 4), 4);
  const dVelAttr = new T.StorageBufferAttribute(new Float32Array(DROP_COUNT * 4), 4);
  const dPosBuf = storage(dPosAttr, 'vec4', DROP_COUNT);
  const dVelBuf = storage(dVelAttr, 'vec4', DROP_COUNT);

  const trailCount = TRAIL_W * TRAIL_H;
  const trailAttr = new T.StorageBufferAttribute(new Float32Array(trailCount * 4), 4);
  const trailBuf = storage(trailAttr, 'vec4', trailCount);

  const computeDropClear = Fn(() => {
    const id = instanceIndex;
    dPosBuf.element(id).assign(vec4(0.0, -2.0, 0.001, 0.0));
    dVelBuf.element(id).assign(vec4(0.0, 0.0, 1.0, hash11(float(id)).mul(6.28318)));
  })().compute(DROP_COUNT);

  const computeTrailClear = Fn(() => {
    trailBuf.element(instanceIndex).assign(vec4(0.0, 0.0, 0.0, 0.0));
  })().compute(trailCount);

  const computeTrailStep = Fn(() => {
    const id = instanceIndex;
    const wU = uint(TRAIL_W);
    const ix = id.mod(wU);
    const iy = id.div(wU);
    const u = float(ix).add(0.5).div(float(TRAIL_W));
    const v = float(iy).add(0.5).div(float(TRAIL_H));
    const xm = u.sub(0.5).mul(WS_PLANE.widthM);
    const ym = v.mul(WS_PLANE.slopeHeightM);

    const cur = trailBuf.element(id).toVar();
    // Water reaching the rubber seal drains rapidly into the scuttle.
    const seal = smoothstep(0.0, 0.12, ym).oneMinus();
    cur.x.mulAssign(exp(uDt.mul(seal.mul(-5.5).sub(0.34)))); // glistening narrow wet rivulet trails
    cur.y.mulAssign(exp(uDt.mul(-2.85))); // smooth temporary rubber-wipe sheen
    cur.z.mulAssign(0.56);                // previous-frame stationary bead mass for 3x3 GPU coalescence!
    cur.w.mulAssign(0.36);                // previous-frame passing-runner sweeper mass!

    const parkOff = float(PARK); // matches 3D wiper resting pitch above horizontal
    const angMin = min(uWiperPrev, uWiperCur).add(parkOff);
    const angMax = max(uWiperPrev, uWiperCur).add(parkOff);
    const angDelta = uWiperCur.sub(uWiperPrev);
    const isSweeping = abs(angDelta).greaterThan(0.0004);
    const rainTotal = clamp(uRainRate.add(uSplashRate.mul(1.4)), 0.0, 1.5);

    const wipeArc = (px, py, rMin, rMax) => {
      const dx = xm.sub(px);
      const dy = ym.sub(py);
      const rad = length(vec2(dx, dy));
      const ang = atan(dy, dx);
      If(rad.greaterThan(rMin).and(rad.lessThan(rMax)).and(isSweeping).and(frost.lessThan(0.8)), () => {
        If(ang.greaterThan(angMin.sub(0.018)).and(ang.lessThan(angMax.add(0.018))), () => {
          const oldTrail = cur.x.toVar();
          cur.z.assign(0.0);
          cur.w.assign(0.0);
          // Subtle non-uniform radial rubber chatter on damp wipe film (no discrete frame spokes!)
          const rubberChatter = sin(rad.mul(165.0)).mul(cos(rad.mul(57.0))).mul(0.5).add(0.5);
          const streakKeep = rubberChatter.mul(rubberChatter).mul(0.06);
          cur.x.mulAssign(float(0.015).add(streakKeep));
          cur.y.assign(max(cur.y, clamp(oldTrail.mul(0.14).add(rainTotal.mul(0.035).mul(float(0.45).add(rubberChatter))), 0.0, 0.14)));
        });
      });
    };

    wipeArc(float(WS_PLANE.pivotLeft.x), float(WS_PLANE.pivotLeft.y), float(WS_PLANE.pivotLeft.rMin), float(WS_PLANE.pivotLeft.rMax));
    wipeArc(float(WS_PLANE.pivotRight.x), float(WS_PLANE.pivotRight.y), float(WS_PLANE.pivotRight.rMin), float(WS_PLANE.pivotRight.rMax));

    trailBuf.element(id).assign(cur);
  })().compute(trailCount);

  const computeDropStep = Fn(() => {
    const id = instanceIndex;
    const idF = float(id);

    const pos = dPosBuf.element(id).toVar();
    const vel = dVelBuf.element(id).toVar();

    const rainTotal = clamp(uRainRate.add(uSplashRate.mul(1.5)), 0.0, 1.6);
    const rnd = hash32(idF, uFrameSeed);
    const rnd2 = hash32(idF.add(719.3), uFrameSeed.add(131.7));
    const isAlive = pos.w.greaterThan(0.01);

    If(isAlive.not(), () => {
      const spawnChance = rainTotal.mul(uDt).mul(1.75);
      If(rainTotal.greaterThan(0.01).and(rnd.x.lessThan(spawnChance)), () => {
        // 10% of new drops are heavy roof-seal runoff drips along the upper header (`y_m ~ 0.66m`)!
        // Remaining 90% follow a true cubic power-law polydisperse size spectrum:
        // ~60% tiny crisp micro-mist beads (0.65-1.1mm), ~28% medium drops (1.1-1.8mm), ~12% heavy drops!
        const isRoofDrip = rnd2.z.greaterThan(0.91);
        const sx = rnd.y.sub(0.5).mul(WS_PLANE.widthM * 0.96);
        const sy = select(isRoofDrip, float(WS_PLANE.slopeHeightM - 0.045).add(rnd.z.mul(0.035)), rnd.z.mul(WS_PLANE.slopeHeightM * 0.96).add(0.015));
        const sizeCube = rnd2.x.mul(rnd2.x).mul(rnd2.x);
        const initMass = select(
          isRoofDrip,
          float(0.88).add(rnd2.x.mul(0.62)),
          float(0.10).add(sizeCube.mul(1.08)).add(uSplashRate.mul(0.38)),
        );
        const initRad = dropRadiusTsl(initMass);
        const pinThresh = float(0.42).add(rnd2.y.mul(1.42));

        pos.assign(vec4(sx, sy, initRad, initMass));
        vel.assign(vec4(0.0, 0.0, pinThresh, rnd2.z.mul(6.28318)));
      });
    }).Else(() => {
      const mass = pos.w.toVar();
      If(rainTotal.greaterThan(0.01), () => {
        const growthBoost = select(rnd.x.lessThan(rainTotal.mul(uDt).mul(3.8)), float(0.26), float(0.0));
        mass.assign(min(float(2.4), mass.add(rainTotal.mul(uDt).mul(0.085)).add(growthBoost)));
      }).Else(() => {
        mass.subAssign(uDt.mul(0.075).mul(frost.mul(0.9).oneMinus()));
      });

      const xm = pos.x.toVar();
      const ym = pos.y.toVar();
      const vx = vel.x.toVar();
      const vy = vel.y.toVar();
      const pinThresh = vel.z;
      const phase = vel.w;

      // NON-UNIFORM WINDSHIELD AERODYNAMIC VECTOR FIELD:
      // 1) Bottom cowl stagnation zone (`ym < 0.16 m`): air slows behind hood lip!
      // 2) Upper/outer slipstream bends outward toward the A-pillars (`xm * diverge`)!
      const cowlAeroMask = smoothstep(0.02, 0.24, ym);
      const localAeroUp = max(float(0.0), uFlowForce.y.add(1.18)).mul(float(0.30).add(cowlAeroMask.mul(0.80)));
      const localFy = float(-1.18).add(localAeroUp).add(min(float(0.0), uFlowForce.y.add(1.18)));
      const aPillarCurl = xm.mul(abs(xm)).mul(uAeroDiverge).mul(1.75).mul(cowlAeroMask);
      const localFx = uFlowForce.x.add(aPillarCurl);
      const forceMag = length(vec2(localFx, localFy));

      // Local static glass imperfection snagging + kerb/bump shock release!
      // Pinning drops away at the lower seal and A-pillar channels.
      // Drain even the unswept triangle between tandem arms.
      const edge = min(ym, float(WS_PLANE.widthM / 2).sub(abs(xm)));
      const retention = smoothstep(0.005, 0.145, edge);
      const localPin = pinThresh.mul(glassMicroFriction(xm, ym)).mul(float(1.0).sub(uBumpShake)).mul(retention);
      mass.mulAssign(exp(retention.oneMinus().mul(uDt).mul(-4.5)));
      const mobility = smoothstep(0.03, 0.84, frost).oneMinus();
      const driveScore = mass.mul(forceMag).mul(mobility);
      const braking = exp(mobility.oneMinus().mul(uDt).mul(-28));
      vx.mulAssign(braking);
      vy.mulAssign(braking);
      const speedCur = length(vec2(vx, vy));
      const detached = driveScore.greaterThan(localPin).or(speedCur.greaterThan(0.032)).and(mobility.greaterThan(0.01));

      // Cell coordinates in 512x256 trail & 3x3 coalescence spatial grid (~2.7mm/cell)
      const tu0 = clamp(xm.div(WS_PLANE.widthM).add(0.5), 0.004, 0.996);
      const tv0 = clamp(ym.div(WS_PLANE.slopeHeightM), 0.004, 0.996);
      const tix0 = int(floor(tu0.mul(float(TRAIL_W))));
      const tiy0 = int(floor(tv0.mul(float(TRAIL_H))));
      const tIdxAt = (ix, iy) => uint(clamp(iy, 0, TRAIL_H - 1).mul(TRAIL_W).add(clamp(ix, 0, TRAIL_W - 1)));
      const tIdx0 = tIdxAt(tix0, tiy0);
      const cell0 = trailBuf.element(tIdx0).toVar();

      If(detached, () => {
        const excess = max(float(0.0), driveScore.sub(localPin.mul(0.52)));
        const fDir = vec2(localFx, localFy).div(max(float(0.05), forceMag));
        // Chaotic asymmetric zig-zag per droplet from glass surface tension & micro-defects
        const wig = sin(ym.mul(48.0).add(xm.mul(35.0)).add(phase)).mul(0.36)
          .add(cos(ym.mul(86.0).sub(xm.mul(61.0)).add(phase.mul(1.7))).mul(0.16));
        const perpX = fDir.y.negate().mul(wig);
        const perpY = fDir.x.mul(wig);

        const accelScale = float(0.58).mul(excess);
        vx.assign(vx.add(fDir.x.add(perpX).mul(accelScale).mul(uDt)).mul(exp(uDt.mul(-4.1))));
        vy.assign(vy.add(fDir.y.add(perpY).mul(accelScale).mul(uDt)).mul(exp(uDt.mul(-4.1))));

        const spdNew = length(vec2(vx, vy));
        If(spdNew.greaterThan(0.82), () => {
          const sClamp = float(0.82).div(spdNew);
          vx.mulAssign(sClamp);
          vy.mulAssign(sClamp);
        });

        xm.addAssign(vx.mul(uDt));
        ym.addAssign(vy.mul(uDt));

        // Shed glistening wet rivulet trail & lose slight volume while running
        const moved = length(vec2(vx, vy)).mul(uDt);
        mass.subAssign(moved.mul(0.42));

        const tu = clamp(xm.div(WS_PLANE.widthM).add(0.5), 0.004, 0.996);
        const tv = clamp(ym.div(WS_PLANE.slopeHeightM), 0.004, 0.996);
        const tix = int(floor(tu.mul(float(TRAIL_W))));
        const tiy = int(floor(tv.mul(float(TRAIL_H))));

        // TRUE 3x3 NEIGHBORHOOD GPU DROPLET COLLISION & VOLUME-CONSERVING COALESCENCE:
        // Sweeps ~8.2mm x 8.2mm around the running drop, absorbing stationary beads in its path,
        // growing via cube-root volume law, deflecting subtly toward the merged bead, and surging!
        const absorbNeighbor = (ox, oy) => {
          const nIdx = tIdxAt(tix.add(ox), tiy.add(oy));
          const nVal = trailBuf.element(nIdx).toVar();
          If(nVal.z.greaterThan(0.045), () => {
            const gained = min(float(0.75), nVal.z.mul(0.88)).mul(mobility);
            mass.assign(min(float(3.4), mass.add(gained)));
            vx.assign(vx.mul(1.06).add(float(ox).mul(0.025)));
            vy.assign(vy.mul(1.06).add(float(oy).mul(0.025)));
            nVal.z.assign(max(float(0), nVal.z.sub(gained)));
          });
          nVal.w.assign(max(nVal.w, mass));
          If(ox.equal(0).and(oy.equal(0)), () => {
            nVal.x.assign(max(nVal.x, clamp(mass.mul(0.56), 0.24, 0.96)));
          }).Else(() => {
            // Heavy coalesced drops leave slightly wider glistening wet rivulets!
            If(mass.greaterThan(1.35), () => {
              nVal.x.assign(max(nVal.x, clamp(mass.mul(0.24), 0.0, 0.52)));
            });
          });
          trailBuf.element(nIdx).assign(nVal);
        };

        absorbNeighbor(int(0), int(0));
        absorbNeighbor(int(-1), int(0));
        absorbNeighbor(int(1), int(0));
        absorbNeighbor(int(0), int(-1));
        absorbNeighbor(int(0), int(1));
        absorbNeighbor(int(-1), int(-1));
        absorbNeighbor(int(1), int(1));
      }).Else(() => {
        vx.assign(0.0);
        vy.assign(0.0);

        // Check 3x3 neighborhood for a passing heavier runner that just collided with us!
        const cL = trailBuf.element(tIdxAt(tix0.sub(1), tiy0));
        const cR = trailBuf.element(tIdxAt(tix0.add(1), tiy0));
        const cD = trailBuf.element(tIdxAt(tix0, tiy0.sub(1)));
        const cU = trailBuf.element(tIdxAt(tix0, tiy0.add(1)));
        const maxSweeper = max(cell0.w, max(max(cL.w, cR.w), max(cD.w, cU.w)));

        If(maxSweeper.greaterThan(mass.add(0.04)), () => {
          // Cleanly swallowed by colliding heavier drop!
          mass.assign(0.0);
        }).Else(() => {
          // Stationary-to-stationary coalescence: when rain swells two neighboring beads until they touch,
          // the heavier bead absorbs the smaller neighbor & breaks free from surface tension!
          const maxAdjStat = max(max(cL.z, cR.z), max(cD.z, cU.z));
          If(maxAdjStat.greaterThan(0.18).and(mass.greaterThan(maxAdjStat.mul(0.95))).and(rnd2.x.lessThan(0.35)), () => {
            mass.assign(min(float(3.4), mass.add(maxAdjStat.mul(0.82))));
            cell0.w.assign(max(cell0.w, mass));
          });
          // Subtle aerodynamic micro-shudder right before surface-tension detachment (`0.72 * localPin`)!
          const nearDetach = smoothstep(localPin.mul(0.68), localPin, driveScore);
          If(nearDetach.greaterThan(0.05), () => {
            const fDir = vec2(localFx, localFy).div(max(float(0.05), forceMag));
            const jitter = sin(uTime.mul(28.0).add(phase)).mul(0.00028).mul(nearDetach);
            xm.addAssign(fDir.x.mul(jitter));
            ym.addAssign(fDir.y.mul(jitter));
          });
          cell0.z.assign(max(cell0.z, mass));
          trailBuf.element(tIdx0).assign(cell0);
        });
      });

      // Twin-wiper interaction (with realistic imperfect misses near tips + top-arc drip accumulation!)
      const parkOff = float(PARK);
      const angMin = min(uWiperPrev, uWiperCur).add(parkOff);
      const angMax = max(uWiperPrev, uWiperCur).add(parkOff);
      const angCurOff = uWiperCur.add(parkOff);
      const angDelta = uWiperCur.sub(uWiperPrev);
      const isSweeping = abs(angDelta).greaterThan(0.0004);

      const checkWiper = (px, py, rMin, rMax) => {
        const dx = xm.sub(px);
        const dy = ym.sub(py);
        const rad = length(vec2(dx, dy));
        const ang = atan(dy, dx);
        If(rad.greaterThan(rMin).and(rad.lessThan(rMax)).and(isSweeping).and(frost.lessThan(0.8)), () => {
          If(ang.greaterThan(angMin.sub(0.030)).and(ang.lessThan(angMax.add(0.030))), () => {
            // Near outer tip (r > rMax - 0.04), scooped water piles up into heavy drops that drip back down!
            const nearOuterRim = rad.greaterThan(rMax.sub(0.038));
            If(nearOuterRim.and(angDelta.greaterThan(0)).and(rnd2.y.greaterThan(0.72)), () => {
              mass.assign(min(float(1.55), mass.mul(0.9)));
              vx.assign(0.0);
              vy.assign(-0.08);
            }).Else(() => {
              If(rnd2.x.lessThan(0.80).or(angCurOff.lessThan(PARK + 0.14).and(angDelta.lessThan(0))), () => {
                mass.assign(0.0);
              }).Else(() => {
                const dirSign = select(angDelta.greaterThanEqual(0.0), float(1.0), float(-1.0));
                const pushAng = angCurOff.add(dirSign.mul(0.022));
                xm.assign(px.add(cos(pushAng).mul(rad)));
                ym.assign(py.add(sin(pushAng).mul(rad)));
                mass.mulAssign(0.85);
                vx.assign(sin(pushAng).negate().mul(dirSign).mul(0.20));
                vy.assign(cos(pushAng).mul(dirSign).mul(0.20));
              });
            });
          });
        });
      };

      checkWiper(float(WS_PLANE.pivotLeft.x), float(WS_PLANE.pivotLeft.y), float(WS_PLANE.pivotLeft.rMin), float(WS_PLANE.pivotLeft.rMax));
      checkWiper(float(WS_PLANE.pivotRight.x), float(WS_PLANE.pivotRight.y), float(WS_PLANE.pivotRight.rMin), float(WS_PLANE.pivotRight.rMax));

      const offGlass = abs(xm).greaterThan(WS_PLANE.widthM / 2).or(ym.lessThan(0.002)).or(ym.greaterThan(WS_PLANE.slopeHeightM));
      If(offGlass.or(mass.lessThan(0.04)), () => {
        pos.assign(vec4(0.0, -2.0, 0.001, 0.0));
        vel.xy.assign(vec2(0.0, 0.0));
      }).Else(() => {
        const radM = dropRadiusTsl(mass);
        pos.assign(vec4(xm, ym, radM, mass));
        vel.xy.assign(vec2(vx, vy));
      });
    });

    dPosBuf.element(id).assign(pos);
    dVelBuf.element(id).assign(vel);
  })().compute(DROP_COUNT);

  // =========================================================================
  // POOL B: 768 INDEPENDENT SIDE & REAR WINDOW LAGRANGIAN DROPLETS!
  //   - id 0..287:   Left Side Windows (Door_FL, Door_RL, Quarter_L) -> Mirror Wake Vortex + A-Pillar Runoff!
  //   - id 288..575: Right Side Windows (Door_FR, Door_RR, Quarter_R) -> Mirror Wake + Opposite Windward!
  //   - id 576..767: Rear Hatch Window (52° slope, Roof Spoiler Shadow + Rear-Wake Curl Eddies!)
  // =========================================================================
  const SIDE_GRID_W = 256;
  const SIDE_GRID_H = 192;
  const sideGridCount = SIDE_GRID_W * SIDE_GRID_H;
  const sideGridAttr = new T.StorageBufferAttribute(new Float32Array(sideGridCount * 4), 4);
  const sideGridBuf = storage(sideGridAttr, 'vec4', sideGridCount);

  const computeSideGridClear = Fn(() => {
    sideGridBuf.element(instanceIndex).assign(vec4(0.0, 0.0, 0.0, 0.0));
  })().compute(sideGridCount);

  const computeSideGridStep = Fn(() => {
    const id = instanceIndex;
    const g = sideGridBuf.element(id).toVar();
    g.x.mulAssign(exp(uDt.mul(-0.34))); // glistening wet side-window rivulet trail
    g.z.mulAssign(0.56);                // stationary bead mass for 3x3 GPU coalescence
    g.w.mulAssign(0.36);                // passing runner sweeper mass
    sideGridBuf.element(id).assign(g);
  })().compute(sideGridCount);

  const sPosAttr = new T.StorageBufferAttribute(new Float32Array(SIDE_DROP_COUNT * 4), 4);
  const sVelAttr = new T.StorageBufferAttribute(new Float32Array(SIDE_DROP_COUNT * 4), 4);
  const sPosBuf = storage(sPosAttr, 'vec4', SIDE_DROP_COUNT);
  const sVelBuf = storage(sVelAttr, 'vec4', SIDE_DROP_COUNT);

  const computeSideClear = Fn(() => {
    const id = instanceIndex;
    sPosBuf.element(id).assign(vec4(-5.0, -5.0, 0.001, 0.0));
    sVelBuf.element(id).assign(vec4(0.0, 0.0, 1.0, hash11(float(id).add(913.0)).mul(6.28318)));
  })().compute(SIDE_DROP_COUNT);

  const computeSideStep = Fn(() => {
    const id = instanceIndex;
    const idF = float(id);

    const pos = sPosBuf.element(id).toVar(); // (atlasX, atlasY, radius_m, mass)
    const vel = sVelBuf.element(id).toVar(); // (vx, vy, pinThreshold, seedPhase)

    const isLeft = idF.lessThan(576.0);
    const isRight = idF.greaterThanEqual(576.0).and(idF.lessThan(1152.0));
    const isRear = idF.greaterThanEqual(1152.0);

    const y0 = select(isLeft, float(SIDE_ATLAS.leftY0), select(isRight, float(SIDE_ATLAS.rightY0), float(SIDE_ATLAS.rearY0)));
    const xSpan = select(isRear, float(SIDE_ATLAS.rearSpan), float(SIDE_ATLAS.leftSpan));
    const ySpan = select(isRear, float(0.35), float(0.41));

    const rainBase = clamp(uRainRate.add(uSplashRate.mul(0.85)), 0.0, 1.4);
    const windwardMul = select(isLeft, uSideFlow.z, select(isRight, uSideFlow.w, float(1.0)));
    const rnd = hash32(idF.add(409.1), uFrameSeed.add(53.3));
    const rnd2 = hash32(idF.add(1187.7), uFrameSeed.add(211.9));

    const isAlive = pos.w.greaterThan(0.01);

    If(isAlive.not(), () => {
      // Side windows catch less direct vertical rain than raked windshield unless windward!
      const catchFactor = select(isRear, float(0.95), float(0.68).mul(windwardMul));
      const spawnChance = rainBase.mul(catchFactor).mul(uDt).mul(1.55);
      If(rainBase.greaterThan(0.01).and(rnd.x.lessThan(spawnChance)), () => {
        const localS = rnd.y.mul(xSpan.mul(0.96)).add(0.02).toVar();
        const localY = rnd.z.mul(ySpan.mul(0.94)).add(0.015).toVar();
        const sizeCube = rnd2.x.mul(rnd2.x).mul(rnd2.x);
        const initMass = float(0.08).add(sizeCube.mul(0.92)).toVar();

        // A-PILLAR RUNOFF SPILLOVER: At speed on Left/Right front doors, 18% of drops spill off
        // the windshield A-pillar onto the upper-front edge of the door glass!
        const speedNorm = clamp(uRelHeadAir.div(18.0), 0.0, 1.0);
        If(isRear.not().and(speedNorm.greaterThan(0.22)).and(rnd2.z.greaterThan(0.82)), () => {
          localS.assign(rnd.y.mul(0.10).add(0.01));
          localY.assign(float(0.18).add(rnd.z.mul(0.20)));
          initMass.assign(float(0.62).add(rnd2.x.mul(0.55)));
        });

        // MIRROR WAKE SHELTER (CSP RainFX!): Directly behind wing mirror (s~0.18, y~0.14),
        // 60% of direct raindrop impacts are shielded by the mirror housing!
        const skipSpawn = float(0.0).toVar();
        If(isRear.not(), () => {
          const dMirror = length(vec2(localS.sub(0.18), localY.sub(0.14)));
          If(dMirror.lessThan(0.14).and(rnd2.y.lessThan(0.58)), () => {
            skipSpawn.assign(1.0);
          });
        });
        // REAR ROOF SPOILER SHADOW: High speed deflects rain over upper rear hatch glass!
        If(isRear.and(speedNorm.greaterThan(0.35)).and(localY.greaterThan(0.20)).and(rnd2.y.lessThan(0.62)), () => {
          skipSpawn.assign(1.0);
        });

        If(skipSpawn.lessThan(0.5), () => {
          const radM = dropRadiusTsl(initMass);
          const pinThresh = float(0.52).add(rnd2.y.mul(1.42)); // bulbous beads cling stubbornly on side glass!
          pos.assign(vec4(localS.add(0.02), y0.add(localY), radM, initMass));
          vel.assign(vec4(0.0, 0.0, pinThresh, rnd2.z.mul(6.28318)));
        });
      });
    }).Else(() => {
      const mass = pos.w.toVar();
      If(rainBase.greaterThan(0.01), () => {
        const growthBoost = select(rnd.x.lessThan(rainBase.mul(uDt).mul(2.8)), float(0.22), float(0.0));
        mass.assign(min(float(2.3), mass.add(rainBase.mul(uDt).mul(0.062).mul(windwardMul)).add(growthBoost)));
      }).Else(() => {
        mass.subAssign(uDt.mul(0.07).mul(sideFrost.mul(0.9).oneMinus()));
      });

      const localS = pos.x.sub(0.02).toVar();
      const localY = pos.y.sub(y0).toVar();
      const vx = vel.x.toVar();
      const vy = vel.y.toVar();
      const pinThresh = vel.z;
      const phase = vel.w;

      // DISTINCT NON-UNIFORM AERODYNAMIC FIELD PER WINDOW TYPE!
      const fx = float(0.0).toVar();
      const fy = float(-1.45).toVar();

      If(isRear.not(), () => {
        // --- SIDE WINDOWS (74° near-vertical): Low parallel shear + Mirror Horseshoe Vortex + Rear Pillar Shelter! ---
        // Rear windows (s > 0.85) sit deeper in boundary layer -> calmer airflow!
        const rearShelter = smoothstep(0.55, 1.65, localS).oneMinus().mul(0.55).add(0.45);
        // Longitudinal braking/acceleration inertia along side window (`+localS` = rearward!)
        fx.assign(uSideFlow.x.mul(rearShelter).add(uSideInertia.x.mul(0.75)));
        fy.assign(uSideFlow.y);

        // WING MIRROR HORSESHOE VORTEX (s ~ 0.24 m, y ~ 0.14 m):
        // Swirling rotational eddy curls side-window droplets UP & AROUND behind the side mirror!
        const dmX = localS.sub(0.24);
        const dmY = localY.sub(0.14);
        const dMir = length(vec2(dmX, dmY));
        const vortexEnv = smoothstep(0.04, 0.28, dMir).oneMinus().mul(clamp(uRelHeadAir.div(14.0), 0.0, 1.5));
        If(vortexEnv.greaterThan(0.01), () => {
          // Counter-clockwise upward-and-back curl behind mirror housing + stagnant center bubble!
          const vRad = max(float(0.04), dMir);
          fx.addAssign(dmY.negate().div(vRad).mul(vortexEnv).mul(2.05));
          fy.addAssign(dmX.div(vRad).mul(vortexEnv).mul(2.35).add(vortexEnv.mul(0.70)));
        });
      }).Else(() => {
        // --- REAR HATCH WINDOW (52° hatchback rear wake): Turbulent Counter-Rotating Eddies + Lateral G! ---
        const wakeSpd = clamp(abs(uRelHeadAir).div(16.0), 0.0, 1.4);
        const relX = localS.sub(SIDE_ATLAS.rearSpan * 0.5);
        // Chaotic dual wake eddies curl upward along center & outward near C-pillars at speed!
        const eddyX = sin(localY.mul(16.0).add(uTime.mul(1.9))).mul(1.15).add(relX.mul(1.4));
        const eddyY = cos(localS.mul(12.0).sub(uTime.mul(1.6))).mul(0.95).add(0.85);
        fx.assign(uSideInertia.y.mul(0.85).add(eddyX.mul(wakeSpd)));
        fy.assign(float(-1.10).add(eddyY.mul(wakeSpd)));
      });

      const forceMag = length(vec2(fx, fy));
      const retention = smoothstep(0.002, 0.055, localY);
      mass.mulAssign(exp(retention.oneMinus().mul(uDt).mul(-4.0)));
      const localPin = pinThresh.mul(glassMicroFriction(localS, localY)).mul(float(1.0).sub(uBumpShake)).mul(retention);
      const mobility = smoothstep(0.03, 0.84, sideFrost).oneMinus();
      const driveScore = mass.mul(forceMag).mul(mobility);
      const braking = exp(mobility.oneMinus().mul(uDt).mul(-28));
      vx.mulAssign(braking);
      vy.mulAssign(braking);
      const speedCur = length(vec2(vx, vy));
      const detached = driveScore.greaterThan(localPin).or(speedCur.greaterThan(0.028)).and(mobility.greaterThan(0.01));

      const su0 = clamp(localS.add(0.02).div(SIDE_ATLAS.totalW), 0.004, 0.996);
      const sv0 = clamp(y0.add(localY).div(SIDE_ATLAS.totalH), 0.004, 0.996);
      const sgx0 = int(floor(su0.mul(float(SIDE_GRID_W))));
      const sgy0 = int(floor(sv0.mul(float(SIDE_GRID_H))));
      const sgIdxAt = (ix, iy) => uint(clamp(iy, 0, SIDE_GRID_H - 1).mul(SIDE_GRID_W).add(clamp(ix, 0, SIDE_GRID_W - 1)));
      const sgIdx0 = sgIdxAt(sgx0, sgy0);
      const sCell0 = sideGridBuf.element(sgIdx0).toVar();

      If(detached, () => {
        const excess = max(float(0.0), driveScore.sub(localPin.mul(0.55)));
        const fDir = vec2(fx, fy).div(max(float(0.05), forceMag));
        const wig = sin(localY.mul(48.0).add(localS.mul(39.0)).add(phase)).mul(0.36);
        const accel = float(0.52).mul(excess);
        vx.assign(vx.add(fDir.x.sub(fDir.y.mul(wig)).mul(accel).mul(uDt)).mul(exp(uDt.mul(-4.4))));
        vy.assign(vy.add(fDir.y.add(fDir.x.mul(wig)).mul(accel).mul(uDt)).mul(exp(uDt.mul(-4.4))));

        const spdNew = length(vec2(vx, vy));
        If(spdNew.greaterThan(0.66), () => {
          const sc = float(0.66).div(spdNew);
          vx.mulAssign(sc);
          vy.mulAssign(sc);
        });
        localS.addAssign(vx.mul(uDt));
        localY.addAssign(vy.mul(uDt));
        mass.subAssign(length(vec2(vx, vy)).mul(uDt).mul(0.38));

        // TRUE 3x3 NEIGHBORHOOD GPU COALESCENCE & WET TRAILS on all 7 side & rear windows!
        const su = clamp(localS.add(0.02).div(SIDE_ATLAS.totalW), 0.004, 0.996);
        const sv = clamp(y0.add(localY).div(SIDE_ATLAS.totalH), 0.004, 0.996);
        const sgx = int(floor(su.mul(float(SIDE_GRID_W))));
        const sgy = int(floor(sv.mul(float(SIDE_GRID_H))));

        const absorbSide = (ox, oy) => {
          const nIdx = sgIdxAt(sgx.add(ox), sgy.add(oy));
          const nCell = sideGridBuf.element(nIdx).toVar();
          If(nCell.z.greaterThan(0.045), () => {
            const gained = min(float(0.75), nCell.z.mul(0.88)).mul(mobility);
            mass.assign(min(float(3.4), mass.add(gained)));
            vx.assign(vx.mul(1.06).add(float(ox).mul(0.02)));
            vy.assign(vy.mul(1.06).add(float(oy).mul(0.02)));
            nCell.z.assign(max(float(0), nCell.z.sub(gained)));
          });
          nCell.w.assign(max(nCell.w, mass));
          If(ox.equal(0).and(oy.equal(0)), () => {
            nCell.x.assign(max(nCell.x, clamp(mass.mul(0.55), 0.20, 0.92)));
          });
          sideGridBuf.element(nIdx).assign(nCell);
        };
        absorbSide(int(0), int(0));
        absorbSide(int(-1), int(0));
        absorbSide(int(1), int(0));
        absorbSide(int(0), int(-1));
        absorbSide(int(0), int(1));
      }).Else(() => {
        vx.assign(0.0);
        vy.assign(0.0);
        const sL = sideGridBuf.element(sgIdxAt(sgx0.sub(1), sgy0));
        const sR = sideGridBuf.element(sgIdxAt(sgx0.add(1), sgy0));
        const sD = sideGridBuf.element(sgIdxAt(sgx0, sgy0.sub(1)));
        const sU = sideGridBuf.element(sgIdxAt(sgx0, sgy0.add(1)));
        const maxSweeper = max(sCell0.w, max(max(sL.w, sR.w), max(sD.w, sU.w)));

        If(maxSweeper.greaterThan(mass.add(0.04)), () => {
          mass.assign(0.0);
        }).Else(() => {
          const maxAdjStat = max(max(sL.z, sR.z), max(sD.z, sU.z));
          If(maxAdjStat.greaterThan(0.18).and(mass.greaterThan(maxAdjStat.mul(0.95))).and(rnd2.x.lessThan(0.35)), () => {
            mass.assign(min(float(3.4), mass.add(maxAdjStat.mul(0.82))));
            sCell0.w.assign(max(sCell0.w, mass));
          });
          sCell0.z.assign(max(sCell0.z, mass));
          sideGridBuf.element(sgIdx0).assign(sCell0);
        });
      });

      const offWin = localS.lessThan(-0.01).or(localS.greaterThan(xSpan.add(0.01))).or(localY.lessThan(0.002)).or(localY.greaterThan(ySpan.add(0.01)));
      If(offWin.or(mass.lessThan(0.04)), () => {
        pos.assign(vec4(-5.0, -5.0, 0.001, 0.0));
        vel.xy.assign(vec2(0.0, 0.0));
      }).Else(() => {
        const radM = dropRadiusTsl(mass);
        pos.assign(vec4(localS.add(0.02), y0.add(localY), radM, mass));
        vel.xy.assign(vec2(vx, vy));
      });
    });

    sPosBuf.element(id).assign(pos);
    sVelBuf.element(id).assign(vel);
  })().compute(SIDE_DROP_COUNT);

  // =========================================================================
  // HELPER: Build an Offscreen HalfFloat Analytical Metaball Dome Pass
  // =========================================================================
  // Both passes can share camera uniforms in a single WebGPU submission.
  // Bake each metric rectangle into its own shader and use one fixed camera.
  const domeCamera = new T.OrthographicCamera(-1, 1, 1, -1, -1, 1);
  function createDomeRasterPass(posBuf, velBuf, dropCount, rtW, rtH, xMin, xMax, yMin, yMax) {
    const rt = new T.RenderTarget(rtW, rtH, {
      minFilter: T.LinearFilter,
      magFilter: T.LinearFilter,
      generateMipmaps: false,
      depthBuffer: false,
      type: T.HalfFloatType, format: T.RedFormat,
    });
    rt.texture.colorSpace = T.NoColorSpace;

    const rScene = new T.Scene();
    const rCam = domeCamera;
    const quad = new T.PlaneGeometry(2, 2);
    const mat = new T.MeshBasicNodeMaterial();
    mat.transparent = true;
    mat.depthWrite = false;
    mat.depthTest = false;
    mat.side = T.DoubleSide;
    // R16F has no alpha channel. Fold the source coverage into height.
    mat.blending = T.CustomBlending;
    mat.blendSrc = T.OneFactor;
    mat.blendDst = T.OneFactor;

    const idx = instanceIndex;
    const dp = posBuf.element(idx);
    const dv = velBuf.element(idx);
    const alive = select(dp.w.greaterThan(0.03), float(1.0), float(0.0));
    const spd = length(dv.xy);
    const dir = select(spd.greaterThan(0.015), dv.xy.div(max(float(0.015), spd)), vec2(0.0, -1.0));
    // Right-handed basis (`det([perp, dir]) = +1`) so every droplet quad faces +Z toward rCam!
    const perp = vec2(dir.y, dir.x.negate());

    const rx = dp.z.mul(alive);
    const stretch = min(float(1.85), spd.mul(3.1));
    const ry = rx.mul(float(1.0).add(stretch));
    const lx = positionLocal.x.mul(rx);
    const ly = positionLocal.y.mul(ry);

    mat.positionNode = vec3(
      dp.x.add(perp.x.mul(lx)).add(dir.x.mul(ly)).sub(xMin).mul(2 / (xMax - xMin)).sub(1),
      dp.y.add(perp.y.mul(lx)).add(dir.y.mul(ly)).sub(yMin).mul(2 / (yMax - yMin)).sub(1),
      float(0.0),
    );

    // CRITICAL: use `uv()` (untouched by `mat.positionNode`) for exact local [-1..+1] droplet coordinates!
    const vLoc = varying(uv().mul(2.0).sub(1.0), 'vDomeLoc');
    const vInfo = varying(vec4(alive, clamp(dp.w, 0.28, 3.2), clamp(spd.mul(3.2), 0.0, 1.0), dv.w), 'vDomeInfo');
    // Organic non-circular contact-line irregularity per droplet (NO two droplets share the same shape!)
    const ang = atan(vLoc.y, vLoc.x);
    const phase = vInfo.w;
    const irreg = float(1.0)
      .add(sin(ang.mul(2.0).add(phase)).mul(0.11))
      .add(cos(ang.mul(3.0).sub(phase.mul(1.7))).mul(0.065));
    // Stationary beads sag slightly fuller on their lower meniscus; running drops form sleek teardrops
    // (bulbous rounded leading head + slender tapering trailing tail!)
    const gravSag = float(1.0).sub(vInfo.z).mul(clamp(vLoc.y.negate(), 0.0, 1.0)).mul(0.13);
    const taper = vInfo.z.mul(0.42);
    const qx = vLoc.x.mul(irreg).mul(float(1.0).add(clamp(vLoc.y.negate().mul(taper), -0.14, 0.56)));
    const qy = vLoc.y.mul(irreg).mul(float(1.0).add(gravSag));
    const inside = clamp(float(1.0).sub(qx.mul(qx).add(qy.mul(qy))), 0.0, 1.0);
    // Crisp hemispherical dome height scaled gently by droplet volume so coalesced drops stand taller!
    const domeH = pow(inside, 1.35).mul(vInfo.x).mul(float(0.55).add(vInfo.y.mul(0.45)));

    const coverage = select(inside.greaterThan(0.001), vInfo.x, float(0.0));
    mat.colorNode = vec3(domeH.mul(coverage));

    const inst = new T.InstancedMesh(quad, mat, dropCount);
    inst.frustumCulled = false;
    const idMat = new T.Matrix4();
    for (let i = 0; i < dropCount; i++) inst.setMatrixAt(i, idMat);
    inst.instanceMatrix.needsUpdate = true;
    rScene.add(inst);

    return { rt, rScene, rCam };
  }

  const wsDome = createDomeRasterPass(dPosBuf, dVelBuf, DROP_COUNT, DOME_RT_W, DOME_RT_H, -WS_PLANE.widthM * 0.5, WS_PLANE.widthM * 0.5, 0.0, WS_PLANE.slopeHeightM);
  const sideDome = createDomeRasterPass(sPosBuf, sVelBuf, SIDE_DROP_COUNT, SIDE_RT_W, SIDE_RT_H, 0.0, SIDE_ATLAS.totalW, 0.0, SIDE_ATLAS.totalH);

  function renderDomeRTs() {
    const prevTarget = renderer.getRenderTarget();
    const prevClear = new T.Color();
    renderer.getClearColor(prevClear);
    const prevClearA = renderer.getClearAlpha();
    const prevAutoClear = renderer.autoClear;
    const prevTone = renderer.toneMapping;

    renderer.toneMapping = T.NoToneMapping;
    renderer.autoClear = false;
    renderer.setClearColor(0x000000, 0.0);

    renderer.setRenderTarget(wsDome.rt);
    renderer.clear(true, false, false);
    renderer.render(wsDome.rScene, wsDome.rCam);

    renderer.setRenderTarget(sideDome.rt);
    renderer.clear(true, false, false);
    renderer.render(sideDome.rScene, sideDome.rCam);

    renderer.setRenderTarget(prevTarget);
    renderer.setClearColor(prevClear, prevClearA);
    renderer.autoClear = prevAutoClear;
    renderer.toneMapping = prevTone;
  }

  const sampleTrailBuf = (uN, vN) => {
    const gx = clamp(uN.mul(float(TRAIL_W - 1)), 0.0, float(TRAIL_W - 1.001));
    const gy = clamp(vN.mul(float(TRAIL_H - 1)), 0.0, float(TRAIL_H - 1.001));
    const x0 = int(floor(gx)), y0 = int(floor(gy));
    const x1 = min(x0.add(1), int(TRAIL_W - 1));
    const y1 = min(y0.add(1), int(TRAIL_H - 1));
    const fx = fract(gx), fy = fract(gy);
    const s00 = trailBuf.element(uint(y0.mul(TRAIL_W).add(x0)));
    const s10 = trailBuf.element(uint(y0.mul(TRAIL_W).add(x1)));
    const s01 = trailBuf.element(uint(y1.mul(TRAIL_W).add(x0)));
    const s11 = trailBuf.element(uint(y1.mul(TRAIL_W).add(x1)));
    return mix(mix(s00, s10, fx), mix(s01, s11, fx), fy);
  };

  function sampleWindshieldFluidTsl(vUv) {
    const sU = clamp(float(1.0).sub(vUv.x), 0.002, 0.998);
    const sV = clamp(float(1.0).sub(vUv.y), 0.002, 0.998);
    const rtU = sU;
    const rtV = clamp(vUv.y, 0.002, 0.998);
    const epsU = float(1.0 / DOME_RT_W);
    const epsV = float(1.0 / DOME_RT_H);

    const hC = texture(wsDome.rt.texture, vec2(rtU, rtV)).r;
    const hR = texture(wsDome.rt.texture, vec2(min(float(0.998), rtU.add(epsU)), rtV)).r;
    const hL = texture(wsDome.rt.texture, vec2(max(float(0.002), rtU.sub(epsU)), rtV)).r;
    const hUp = texture(wsDome.rt.texture, vec2(rtU, max(float(0.002), rtV.sub(epsV)))).r;
    const hDn = texture(wsDome.rt.texture, vec2(rtU, min(float(0.998), rtV.add(epsV)))).r;

    const gradX = hR.sub(hL).mul(4.6);
    const gradY = hUp.sub(hDn).mul(4.6);
    const tr = sampleTrailBuf(sU, sV);

    // Smooth real-time pushed water bead right along the live leading edge of each sweeping wiper blade (ZERO frame spokes!)
    const xm = sU.sub(0.5).mul(WS_PLANE.widthM);
    const ym = sV.mul(WS_PLANE.slopeHeightM);
    const angDelta = uWiperCur.sub(uWiperPrev);
    const sweepGain = smoothstep(0.0004, 0.008, abs(angDelta)).mul(clamp(uRainRate.add(uSplashRate), 0.0, 1.0));
    const dirSign = select(angDelta.greaterThanEqual(0.0), float(1.0), float(-1.0));
    const liveBladeRidge = (px, py, rMin, rMax) => {
      const dx = xm.sub(px);
      const dy = ym.sub(py);
      const rad = length(vec2(dx, dy));
      const ang = atan(dy, dx);
      const inR = smoothstep(rMin, rMin + 0.02, rad).mul(smoothstep(rMax - 0.02, rMax, rad).oneMinus());
      const ahead = ang.sub(uWiperCur.add(PARK)).mul(dirSign);
      return smoothstep(0.0, 0.005, ahead).mul(smoothstep(0.005, 0.018, ahead).oneMinus()).mul(inR);
    };
    const ridgeLive = max(
      liveBladeRidge(WS_PLANE.pivotLeft.x, WS_PLANE.pivotLeft.y, WS_PLANE.pivotLeft.rMin, WS_PLANE.pivotLeft.rMax),
      liveBladeRidge(WS_PLANE.pivotRight.x, WS_PLANE.pivotRight.y, WS_PLANE.pivotRight.rMin, WS_PLANE.pivotRight.rMax),
    ).mul(sweepGain).mul(0.42);

    const swept = p => {
      const dx = xm.sub(p.x), dy = ym.sub(p.y);
      const r = length(vec2(dx, dy)), a = atan(dy, dx);
      return smoothstep(p.rMin - 0.012, p.rMin, r).mul(smoothstep(p.rMax, p.rMax + 0.015, r).oneMinus())
        .mul(smoothstep(PARK - 0.03, PARK, a)).mul(smoothstep(PARK + WS_PLANE.maxSweepRad, PARK + WS_PLANE.maxSweepRad + 0.03, a).oneMinus());
    };
    const sweptMask = max(swept(WS_PLANE.pivotLeft), swept(WS_PLANE.pivotRight));
    return { domeH: hC, gradX, gradY, trailWet: tr.x, wipeFilm: tr.y, ridge: ridgeLive, sweptMask, uSunDir, uDaylight };
  }

  const sampleSideTrailBuf = (uN, vN) => {
    const gx = clamp(uN.mul(float(SIDE_GRID_W - 1)), 0.0, float(SIDE_GRID_W - 1.001));
    const gy = clamp(vN.mul(float(SIDE_GRID_H - 1)), 0.0, float(SIDE_GRID_H - 1.001));
    const x0 = int(floor(gx)), y0 = int(floor(gy));
    const x1 = min(x0.add(1), int(SIDE_GRID_W - 1));
    const y1 = min(y0.add(1), int(SIDE_GRID_H - 1));
    const fx = fract(gx), fy = fract(gy);
    const s00 = sideGridBuf.element(uint(y0.mul(SIDE_GRID_W).add(x0)));
    const s10 = sideGridBuf.element(uint(y0.mul(SIDE_GRID_W).add(x1)));
    const s01 = sideGridBuf.element(uint(y1.mul(SIDE_GRID_W).add(x0)));
    const s11 = sideGridBuf.element(uint(y1.mul(SIDE_GRID_W).add(x1)));
    return mix(mix(s00, s10, fx), mix(s01, s11, fx), fy);
  };

  // Sample exact vertical band of the 1024x768 Multi-Zone Side/Rear Lagrangian Dome RT for ANY of the 7 windows!
  // `glazingIdx`: 1=Door_FL, 2=Door_FR, 3=Door_RL, 4=Door_RR, 5=Quarter_L, 6=Quarter_R, 7=Hatch
  function sampleSideWindowFluidTsl(paneUV) {
    const su = clamp(paneUV.x, 0.002, 0.998);
    const sv = clamp(paneUV.y, 0.002, 0.998);
    const rtU = su;
    // WebGPU RT UV.y = 0 is TOP (atlasY = totalH), UV.y = 1 is BOTTOM (atlasY = 0)
    const rtV = clamp(float(1.0).sub(sv), 0.002, 0.998);
    const epsU = float(1.0 / SIDE_RT_W);
    const epsV = float(1.0 / SIDE_RT_H);

    const hC = texture(sideDome.rt.texture, vec2(rtU, rtV)).r;
    const hR = texture(sideDome.rt.texture, vec2(min(float(0.998), rtU.add(epsU)), rtV)).r;
    const hL = texture(sideDome.rt.texture, vec2(max(float(0.002), rtU.sub(epsU)), rtV)).r;
    const hUp = texture(sideDome.rt.texture, vec2(rtU, max(float(0.002), rtV.sub(epsV)))).r;
    const hDn = texture(sideDome.rt.texture, vec2(rtU, min(float(0.998), rtV.add(epsV)))).r;
    const tr = sampleSideTrailBuf(su, sv);

    return {
      domeH: hC,
      gradX: hR.sub(hL).mul(4.8),
      gradY: hUp.sub(hDn).mul(4.8),
      trailWet: tr.x,
      uSunDir,
      uDaylight,
    };
  }

  // Rig 3D tandem wiper arms
  const wiperRig = rig3DWiperArms(T, carScene);
  const wiperCtrl = { mode: 'auto', phase: 0, angle: 0, prevAngle: 0, dwellTimer: 0 };
  let initialized = false;
  let elapsed = 0;
  let frameCounter = 0;
  let lastSpeed = 0;
  let lastYaw = 0;
  let lastY = 0;
  let lastVy = 0;
  let hasPrevPose = false;
  let lastFlow = { wsFx: 0, wsFy: -1.18, sideBackAir: 0, sideDown: -1.48, bumpShake: 0 };

  let dryOffSeconds = 0;
  const sceneLens = uniform(0);


  function clear() {
    if (initialized) {
      renderer.compute([computeDropClear, computeTrailClear, computeSideClear, computeSideGridClear]);
      renderDomeRTs();
    }
    dryOffSeconds = 0;
    uRainRate.value = uSplashRate.value = uWiperPrev.value = uWiperCur.value = 0;
    sceneLens.value = 0;
    wiperCtrl.phase = 0;
    wiperCtrl.angle = 0;
    wiperCtrl.prevAngle = 0;
    wiperCtrl.dwellTimer = 0;
    wiperRig.setAngle(0);
    hasPrevPose = false;
  }

  function prewarm(enable) {
    if (enable) {
      if (!initialized) {
        renderer.compute([computeDropClear, computeTrailClear, computeSideClear, computeSideGridClear]);
        initialized = true;
      }
      uDt.value = 0.016;
      renderer.compute([computeTrailStep, computeDropStep, computeSideGridStep, computeSideStep]);
      renderDomeRTs();
    } else {
      clear();
    }
  }

  function setWiperMode(mode) {
    if (WIPER_MODES.includes(mode)) wiperCtrl.mode = mode;
    return wiperCtrl.mode;
  }

  function cycleWiperMode() {
    const idx = WIPER_MODES.indexOf(wiperCtrl.mode);
    wiperCtrl.mode = WIPER_MODES[(idx + 1) % WIPER_MODES.length];
    return wiperCtrl.mode;
  }

  let lastWiperDir = 0;

  function update(dtSec, {
    fleetArms = null,
    rainIntensity = 0,
    splashBurst = 0,
    pose = null,
    state = null,
    sunDirVec = null,
    daylight = 1.0,
    windWorldX = 1.1,
    windWorldZ = 0.5,
    onWiperStroke = null,
  } = {}) {
    if (!initialized) {
      renderer.compute([computeDropClear, computeTrailClear, computeSideClear, computeSideGridClear]);
      initialized = true;
    }
    if (dtSec <= 0) return;
    const dt = Math.min(0.05, Math.max(0.001, dtSec || 0.016));
    elapsed += dt;
    frameCounter++;

    const wsBroken = !!(state?.glazing && state.glazing[0] >= 2);
    stepWiperController(wiperCtrl, dt, rainIntensity, splashBurst, wsBroken);
    wiperRig.setAngle(wiperCtrl.angle);
    fleetArms?.setAngle(wiperCtrl.angle);
    const dAng = wiperCtrl.angle - wiperCtrl.prevAngle;
    const curWiperDir = dAng > 0.002 ? 1 : dAng < -0.002 ? -1 : 0;
    if (curWiperDir !== 0 && curWiperDir !== lastWiperDir && onWiperStroke) {
      onWiperStroke({ wet: rainIntensity > 0.03 || splashBurst > 0.04 || dryOffSeconds > 0.5, dir: curWiperDir });
    }
    if (curWiperDir !== 0) lastWiperDir = curWiperDir;
    else if (wiperCtrl.angle < 0.02) lastWiperDir = 0;
    // The mechanical sweep can run independently of the wet glass simulation.
    if (rainIntensity > 0.005 || splashBurst > 0.005) dryOffSeconds = 4;
    else if (dryOffSeconds <= 0) return;
    else if ((dryOffSeconds -= dt) <= 0) {
      renderer.compute([computeDropClear, computeTrailClear, computeSideClear, computeSideGridClear]);
      renderDomeRTs();
      hasPrevPose = false;
      return;
    }

    const speed = pose?.speed ?? 0;
    const yaw = pose?.yaw ?? 0;
    const curY = pose?.y ?? 0;
    let yawRate = 0, longAccel = 0, verticalJoltG = 0;
    if (hasPrevPose && dt > 1e-4) {
      let dYaw = yaw - lastYaw;
      while (dYaw > Math.PI) dYaw -= Math.PI * 2;
      while (dYaw < -Math.PI) dYaw += Math.PI * 2;
      yawRate = Math.max(-4.0, Math.min(4.0, dYaw / dt));
      longAccel = Math.max(-18.0, Math.min(18.0, (speed - lastSpeed) / dt));
      const vyNow = (curY - lastY) / dt;
      const ay = (vyNow - lastVy) / dt;
      verticalJoltG = Math.min(4.0, Math.abs(ay) / 9.81 + Math.max(0, (state?.impact?.[4] ?? 0) * 0.25));
      lastVy = vyNow;
    } else {
      lastVy = 0;
    }
    lastSpeed = speed;
    lastYaw = yaw;
    lastY = curY;
    hasPrevPose = true;

    const flow = computeGlassFlowForces({
      speedMps: speed,
      yawRad: yaw,
      yawRateRadS: yawRate,
      longAccelMps2: longAccel,
      verticalJoltG,
      windWorldX,
      windWorldZ,
    });
    lastFlow = flow;



    uDt.value = dt;
    uTime.value = elapsed;
    uFrameSeed.value = (frameCounter % 8192) + 1.0;
    uRainRate.value = Math.max(0, Math.min(1, rainIntensity));
    uSplashRate.value = Math.max(0, Math.min(1, splashBurst));
    uFlowForce.value.set(flow.wsFx, flow.wsFy);
    uAeroDiverge.value = flow.aeroDiverge;
    uRelHeadAir.value = flow.relHeadAir;
    uBumpShake.value = flow.bumpShake;
    uSideFlow.value.set(flow.sideBackAir, flow.sideDown, flow.leftWindward, flow.rightWindward);
    uSideInertia.value.set(flow.longInertia, flow.latG);
    uWiperPrev.value = wiperCtrl.prevAngle;
    uWiperCur.value = wiperCtrl.angle;
    if (sunDirVec) uSunDir.value.copy(sunDirVec).normalize();
    uDaylight.value = Math.max(0, Math.min(1, daylight));

    renderer.compute([computeTrailStep, computeDropStep, computeSideGridStep, computeSideStep]);
    renderDomeRTs();
  }

  function getStats() {
    return {
      windshieldDrops: DROP_COUNT,
      sideRearDrops: SIDE_DROP_COUNT,
      totalWindowDrops: DROP_COUNT + SIDE_DROP_COUNT,
      simGrid: `${TRAIL_W}x${TRAIL_H}`,
      domeRT: `${DOME_RT_W}x${DOME_RT_H}`,
      simulatingDrops: dryOffSeconds > 0,
      refractingScene: sceneLens.value > 0,
      wiperMode: wiperCtrl.mode,
      wiperAngleDeg: Number((wiperCtrl.angle * 180 / Math.PI).toFixed(1)),
      has3DWipers: !!(wiperRig.leftPivot && wiperRig.rightPivot),
      flowFx: Number(lastFlow.wsFx.toFixed(2)),
      flowFy: Number(lastFlow.wsFy.toFixed(2)),
      sideBackAir: Number(lastFlow.sideBackAir.toFixed(2)),
    };
  }

  return {
    sceneLens, frost, sideFrost,
    setCockpitLens(enabled) { sceneLens.value = enabled && dryOffSeconds > 0 ? 1 : 0; },
    sampleWindshieldFluidTsl,
    sampleSideWindowFluidTsl,
    prewarm,
    update,
    clear,
    setWiperMode,
    cycleWiperMode,
    getWiperMode: () => wiperCtrl.mode,
    getStats,
  };
}
