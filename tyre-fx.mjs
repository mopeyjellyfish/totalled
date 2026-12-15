// Preallocated zero-GC 3D tyre smoke, off-course turf dust, and persistent asphalt rubber
// skid-mark system. Strictly driven by Rust's per-corner physical friction dissipation
// (`smoke_intensity` and `surface_kind` at corners[i * stride + 12..13]) so smoke ONLY
// pours from whichever wheels are physically slipping under load (FL/FR on FWD burnouts,
// RL/RR on RWD burnouts & donuts, all 4 on AWD slides or locked-brake skids).
//
// Solid-vehicle aerodynamic deflection: every particle treats all registered vehicle bodies
// (player car, parked/AI cars, future vehicles) as solid 3D hulls (floorpan/lower body +
// upper cabin greenhouse) so smoke & dust flow cleanly UNDER the floorpan and OUT around
// the front, rear, and sides — NEVER rising through the floor, doors, or cabin!

const WHEEL_NAMES = ['Upright_FL', 'Upright_FR', 'Upright_RL', 'Upright_RR'];

// Default 2-box stepped hull in car-root Three.js space (+X forward, +Y up, -Z left)
// matching the solid floorpan/body & cabin greenhouse; future vehicles may override via
// `spec.particleHullBoxes` or auto-derived bounding boxes.
export const DEFAULT_SOLID_HULL_BOXES = [
  // Lower body: floorpan, sills, engine bay, front & rear bumpers/fenders
  { minX: -1.97, maxX: 1.94, minY: 0.21, maxY: 0.89, minZ: -0.84, maxZ: 0.84, isFloor: true },
  // Upper cabin greenhouse: windscreen, doors/pillars, roof
  { minX: -1.42, maxX: 0.72, minY: 0.86, maxY: 1.40, minZ: -0.70, maxZ: 0.70, isFloor: false },
];

/**
 * Extract which cabin faces are physically open (fully shattered glass `glazing[k] >= 2` or
 * opened/detached closure). Cracked laminated windscreen (`glazing[0] === 1`) stays 100% SOLID!
 */
export function extractCabinOpenings(state) {
  const g = state?.glazing;
  const doors = state?.doors;
  const dStride = state?.doorStride ?? 0;
  const dCount = state?.doorCount ?? 0;
  const doorOpen = idx => {
    if (!doors || !dStride || idx >= dCount) return false;
    const base = idx * dStride;
    const mask = doors[base + 1];
    if (mask === 0) return true; // detached
    if (mask < 7) {
      // Unlatched: check if door/hatch actually swung away from body (origin or yaw shifted)
      const ax0 = doors[base + 6]; // local X col X component (1.0 when closed)
      if (Math.abs(ax0) < 0.96) return true;
    }
    return false;
  };
  return {
    windscreenGone: !!(g && g[0] >= 2),
    leftFrontOpen: !!(g && g[1] >= 2) || doorOpen(0),
    rightFrontOpen: !!(g && g[2] >= 2) || doorOpen(1),
    leftRearOpen: !!(g && (g[3] >= 2 || g[5] >= 2)) || doorOpen(2),
    rightRearOpen: !!(g && (g[4] >= 2 || g[6] >= 2)) || doorOpen(3),
    rearHatchOpen: !!(g && g[7] >= 2) || doorOpen(5),
  };
}

/**
 * Pure, zero-allocation solid-body aerodynamic particle deflection in a vehicle's local coordinate
 * frame (+X forward, +Y up, -Z left). Exported for unit testing and shared across tyre smoke,
 * rain/snow weather, radiator steam, and burning-oil smoke!
 *
 * - Floorpan, sills, engine bay, roof, and intact metal/glass are strictly impenetrable:
 *   air and particles flow smoothly UNDER the floorpan, UP and OVER the windscreen/roof,
 *   and OUT around the fenders & A-pillars.
 * - Particles may ONLY enter the upper cabin greenhouse if the specific face they cross has
 *   fully broken/missing glass (`glazing[k] >= 2`) or an opened/detached door/hatch.
 */
export function deflectLocalParticleFromHull(
  pLocal,
  vLocal,
  boxes,
  padM = 0.16,
  roadLocalY = 0.02,
  openings = null,
) {
  let deflected = false;
  for (let bi = 0; bi < boxes.length; bi++) {
    const b = boxes[bi];
    const x0 = b.minX - padM, x1 = b.maxX + padM;
    const z0 = b.minZ - padM, z1 = b.maxZ + padM;
    const y0 = b.minY - (b.isFloor ? Math.min(0.06, padM * 0.4) : padM * 0.45);
    const y1 = b.maxY + padM;

    if (pLocal.x <= x0 || pLocal.x >= x1 || pLocal.z <= z0 || pLocal.z >= z1 || pLocal.y <= y0 || pLocal.y >= y1) {
      continue;
    }

    const dLeft = pLocal.z - z0;   // exit -Z (left side)
    const dRight = z1 - pLocal.z;  // exit +Z (right side)
    const dRear = pLocal.x - x0;   // exit -X (rear hatch)
    const dFront = x1 - pLocal.x;  // exit +X (front / windscreen)
    const dBot = pLocal.y - y0;    // exit -Y (under floorpan)
    const dTop = y1 - pLocal.y;    // exit +Y (over bonnet/roof)

    // Underbody channel: if particle entered from underneath the floorpan, NEVER let it pop up
    // into the interior — hold it beneath the floor and channel it out the nearest side/end!
    if (b.isFloor && pLocal.y < b.minY + 0.16 && dBot <= dTop * 0.85) {
      deflected = true;
      pLocal.y = Math.max(roadLocalY + 0.03, y0 - 0.005);
      if (vLocal.y > 0) vLocal.y = -vLocal.y * 0.15;
      const minSide = Math.min(dLeft, dRight);
      const minEnd = Math.min(dRear, dFront);
      if (minSide <= minEnd) {
        const dirZ = dLeft <= dRight ? -1 : 1;
        vLocal.z += dirZ * 1.45;
        pLocal.z += dirZ * 0.035;
      } else {
        const dirX = dRear <= dFront ? -1 : 1;
        vLocal.x += dirX * 1.45;
        pLocal.x += dirX * 0.035;
      }
      continue;
    }

    // Nearest exterior face normal
    let minD = dLeft, nx = 0, ny = 0, nz = -1;
    if (dRight < minD) { minD = dRight; nx = 0; ny = 0; nz = 1; }
    if (dRear < minD) { minD = dRear; nx = -1; ny = 0; nz = 0; }
    if (dFront < minD) { minD = dFront; nx = 1; ny = 0; nz = 0; }
    if (dTop < minD) { minD = dTop; nx = 0; ny = 1; nz = 0; }
    if (!b.isFloor && dBot < minD) { minD = dBot; nx = 0; ny = -1; nz = 0; }

    // Upper cabin greenhouse: check if this specific glass/door aperture is FULLY broken/open!
    // Roof (ny > 0) and floor/lower body (b.isFloor) are ALWAYS solid metal.
    if (!b.isFloor && openings && ny === 0) {
      let throughBrokenAperture = false;
      if (nx > 0 && openings.windscreenGone) throughBrokenAperture = true;
      else if (nx < 0 && openings.rearHatchOpen) throughBrokenAperture = true;
      else if (nz < 0 && (pLocal.x > -0.35 ? openings.leftFrontOpen : openings.leftRearOpen)) throughBrokenAperture = true;
      else if (nz > 0 && (pLocal.x > -0.35 ? openings.rightFrontOpen : openings.rightRearOpen)) throughBrokenAperture = true;
      if (throughBrokenAperture) continue;
    }

    deflected = true;
    pLocal.x += nx * (minD + 0.008);
    pLocal.y += ny * (minD + 0.008);
    pLocal.z += nz * (minD + 0.008);

    const vn = vLocal.x * nx + vLocal.y * ny + vLocal.z * nz;
    if (vn < 0) {
      const push = -vn * 1.12;
      vLocal.x += nx * push;
      vLocal.y += ny * push;
      vLocal.z += nz * push;
    }
    // Aerodynamic windscreen upwash & A-pillar outward slipstream: air hitting the front of the
    // cabin or bonnet flows smoothly UP over the roof and AROUND the side pillars!
    if (!b.isFloor && nx > 0) {
      vLocal.y += 1.35;
      const sideDir = pLocal.z >= 0 ? 1 : -1;
      vLocal.z += sideDir * 0.85;
    } else if (nz !== 0) {
      vLocal.z += nz * 0.38;
    }
  }
  return deflected;
}

export function bindTyreFx(T, car, worldScene, options = {}) {
  const parts = new Map();
  car.traverse(o => { if (o.userData?.part_id) parts.set(o.userData.part_id, o); });
  const hubs = WHEEL_NAMES.map(n => parts.get('asti.asset07/' + n) ?? null);
  const hullBoxes = options.hullBoxes ?? DEFAULT_SOLID_HULL_BOXES;

  // Registered solid vehicle roots that smoke/dust must flow around (player car + any AI/target cars)
  const solidVehicles = [{
    root: car,
    boxes: hullBoxes,
    invMat: new T.Matrix4(),
    rotMat: new T.Matrix3(),
    invRotMat: new T.Matrix3(),
  }];
  for (const extraRoot of (options.extraSolidRoots ?? [])) {
    if (extraRoot) {
      solidVehicles.push({
        root: extraRoot,
        boxes: hullBoxes,
        invMat: new T.Matrix4(),
        rotMat: new T.Matrix3(),
        invRotMat: new T.Matrix3(),
      });
    }
  }

  // Soft billowing radial smoke texture (created once at load, never allocated at runtime).
  let smokeTex = null;
  const MAX_PUFFS = 96;
  let smokeGroup = null;
  const puffs = Array.from({ length: MAX_PUFFS }, () => ({
    alive: false,
    age: 0,
    maxAge: 1.8,
    pos: new T.Vector3(),
    vel: new T.Vector3(),
    baseScale: 0.45,
    baseOpacity: 0.45,
    roadY: 0,
    sprite: null,
    mat: null,
  }));
  let puffCursor = 0;
  const emitAccum = [0, 0, 0, 0];

  const enableCpuPuffs = options.enableCpuPuffs !== false;
  if (enableCpuPuffs && worldScene && typeof document !== 'undefined') {
    const c = document.createElement('canvas');
    c.width = 64; c.height = 64;
    const ctx = c.getContext('2d', {willReadFrequently: true});
    if (ctx) {
      const g = ctx.createRadialGradient(32, 32, 3, 32, 32, 31);
      g.addColorStop(0, 'rgba(255, 255, 255, 0.85)');
      g.addColorStop(0.35, 'rgba(245, 248, 252, 0.50)');
      g.addColorStop(0.72, 'rgba(232, 238, 244, 0.16)');
      g.addColorStop(1, 'rgba(225, 232, 240, 0.0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 64, 64);
      smokeTex = new T.CanvasTexture(c);
      smokeGroup = new T.Group();
      for (let i = 0; i < MAX_PUFFS; i++) {
        const p = puffs[i];
        p.mat = new T.SpriteMaterial({
          map: smokeTex,
          color: 0xe6eaef,
          transparent: true,
          opacity: 0,
          depthWrite: false,
        });
        p.sprite = new T.Sprite(p.mat);
        p.sprite.position.set(0, -100, 0);
        // Keep slot 0 visible offscreen at load so Sprite shader compiles before first burnout!
        p.sprite.visible = i === 0;
        smokeGroup.add(p.sprite);
      }
      worldScene.add(smokeGroup);
    }
  }

  // Persistent dark rubber skid-mark ribbons laid onto asphalt beneath smoking tyres.
  const MAX_SKIDS = 360;
  let skidMesh = null;
  let skidGeom = null;
  let skidMat = null;
  let skidCursor = 0;
  let skidCount = 0;
  const lastSkidPos = [new T.Vector3(), new T.Vector3(), new T.Vector3(), new T.Vector3()];
  const hasLastSkid = [false, false, false, false];
  const skidDummy = new T.Object3D();

  if (worldScene) {
    // Organic feathered 4-rib tyre tread rubber texture (fades softly at shoulders & ends — zero rectangular blocks!)
    let skidTex = null;
    if (typeof document !== 'undefined') {
      const sc = document.createElement('canvas');
      sc.width = 64; sc.height = 64;
      const sctx = sc.getContext('2d', {willReadFrequently: true});
      if (sctx) {
        const img = sctx.createImageData(64, 64);
        const d = img.data;
        for (let py = 0; py < 64; py++) {
          const v = py / 63; // across tyre width
          // 4 longitudinal tread ribs + feathered outer shoulders
          const shoulder = Math.sin(Math.min(1, Math.max(0, v)) * Math.PI);
          const rib = 0.55 + 0.45 * Math.pow(Math.abs(Math.sin(v * Math.PI * 4.0)), 0.45);
          for (let px = 0; px < 64; px++) {
            const u = px / 63; // along tyre rolling length
            const endFade = Math.sin(Math.min(1, Math.max(0, u)) * Math.PI);
            const grit = 0.72 + 0.28 * Math.sin(px * 1.9 + py * 3.7) * Math.cos(px * 2.3 - py * 1.3);
            const a = Math.max(0, Math.min(255, Math.round(shoulder * Math.pow(endFade, 0.65) * rib * grit * 255)));
            const idx = (py * 64 + px) * 4;
            d[idx] = 20; d[idx + 1] = 21; d[idx + 2] = 24; d[idx + 3] = a;
          }
        }
        sctx.putImageData(img, 0, 0);
        skidTex = new T.CanvasTexture(sc);
        skidTex.colorSpace = T.SRGBColorSpace;
      }
    }
    skidGeom = new T.PlaneGeometry(0.54, 0.22);
    skidGeom.rotateX(-Math.PI / 2);
    skidMat = new T.MeshBasicMaterial({
      color: 0x16171a,
      map: skidTex,
      transparent: true,
      opacity: 0.46,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    skidMesh = new T.InstancedMesh(skidGeom, skidMat, MAX_SKIDS);
    skidMesh.frustumCulled = false;
    skidDummy.position.set(0, -100, 0);
    skidDummy.scale.setScalar(0.001);
    skidDummy.updateMatrix();
    for (let i = 0; i < MAX_SKIDS; i++) {
      skidMesh.setMatrixAt(i, skidDummy.matrix);
    }
    skidMesh.count = 1;
    skidMesh.instanceMatrix.needsUpdate = true;
    worldScene.add(skidMesh);
  }

  let lastMs = 0;
  const hubWorld = new T.Vector3();
  const pLocal = new T.Vector3();
  const vLocal = new T.Vector3();
  const vWorldVel = new T.Vector3();
  const ASPHALT_SMOKE = new T.Color(0xe5e9ee);
  const HOT_RUBBER_SMOKE = new T.Color(0xf2f4f7);
  const GRASS_DUST = new T.Color(0x8c7b58);
  const GRAVEL_SPRAY = new T.Color(0xb8a88d);
  const SAND_SPRAY = new T.Color(0xdeb878);
  const MUD_SPRAY = new T.Color(0x4a3420);
  const SOIL_SPRAY = new T.Color(0x7d5d3b);
  const SNOW_SPRAY = new T.Color(0xe6f1fa);

  function clear() {
    for (let i = 0; i < MAX_PUFFS; i++) {
      puffs[i].alive = false;
      if (puffs[i].sprite) puffs[i].sprite.visible = false;
    }
    emitAccum.fill(0);
    hasLastSkid.fill(false);
    skidCursor = 0;
    skidCount = 0;
    if (skidMesh) skidMesh.count = 0;
  }

  return {
    clear,
    addSolidVehicle(root, boxes = hullBoxes) {
      if (root) {
        solidVehicles.push({
          root,
          boxes,
          invMat: new T.Matrix4(),
          rotMat: new T.Matrix3(),
          invRotMat: new T.Matrix3(),
        });
      }
    },
    apply(state, nowMs = performance.now()) {
      const dt = lastMs > 0 ? Math.min(0.05, Math.max(0.0, (nowMs - lastMs) * 0.001)) : 0.016;
      lastMs = nowMs;

      if ((state.tick ?? 0) === 0 && (state.current?.[3] ?? 0) === 0) {
        clear();
      }

      const corners = state.corners;
      const cStride = state.cornerStride || 11;
      const yaw = state.current?.[2] ?? 0;
      const spd = state.current?.[3] ?? 0;
      const fwdX = Math.cos(yaw);
      const fwdZ = -Math.sin(yaw);
      // Right-hand lateral unit vector in Three.js world (+Z_local = right side of car)
      const rightX = Math.sin(yaw);
      const rightZ = Math.cos(yaw);
      const carVx = fwdX * spd;
      const carVz = fwdZ * spd;

      // Refresh solid-vehicle world transforms once per frame for zero-GC particle collision
      for (let si = 0; si < solidVehicles.length; si++) {
        const sv = solidVehicles[si];
        sv.root.updateWorldMatrix(true, false);
        sv.invMat.copy(sv.root.matrixWorld).invert();
        sv.rotMat.setFromMatrix4(sv.root.matrixWorld);
        sv.invRotMat.setFromMatrix4(sv.invMat);
      }

      let skidUpdated = false;
      if (corners && cStride >= 14 && corners.length >= 4 * cStride) {
        for (let i = 0; i < 4; i++) {
          const hub = hubs[i];
          if (!hub) continue;
          const base = i * cStride;
          const treadC = corners[base + 3];
          const roadZ = corners[base + 8];
          const slipSpd = corners[base + 11];
          const smoke = corners[base + 12];
          const surfKind = Math.round(corners[base + 13] || 0);
          const isGravel = surfKind === 2;
          const isGrass = surfKind === 1;
          const isSand = surfKind === 3;
          const isMud = surfKind === 4;
          const isSoil = surfKind === 5;
          const isSnow = surfKind === 6;
          const isSoftSpray = isGravel || isSand || isMud || isSoil || isSnow;
          const isLoose = isGrass || isSoftSpray;
          // Outward lateral sign in Three.js: FL/RL (i%2==0) are -right, FR/RR (i%2==1) are +right
          const outSign = i % 2 === 0 ? -1 : 1;

          if (smoke > 0.04) {
            hub.updateWorldMatrix(true, false);
            hubWorld.setFromMatrixPosition(hub.matrixWorld);
            const patchY = roadZ + 0.05;

            // Emit billowing tyre smoke, grass dust, or terrain-matched sand/mud/soil/gravel/snow roostertails
            // just outside the wheel contact patch / arch lip so plumes flow around the solid bodywork!
            if (smokeGroup) {
              const rate = isSoftSpray ? (18 + 28 * smoke) : (isGrass ? (10 + 18 * smoke) : (14 + 34 * smoke));
              emitAccum[i] += dt * rate;
              while (emitAccum[i] >= 1) {
                emitAccum[i] -= 1;
                const p = puffs[puffCursor];
                puffCursor = (puffCursor + 1) % MAX_PUFFS;
                const seed = puffCursor * 2.3999632 + i * 1.7;
                p.alive = true;
                p.age = 0;
                p.roadY = roadZ;
                p.maxAge = isMud
                  ? (0.58 + (puffCursor % 4) * 0.12)
                  : (isSoftSpray
                    ? (0.78 + (puffCursor % 4) * 0.16)
                    : (isGrass
                      ? (0.65 + (puffCursor % 4) * 0.14)
                      : (1.35 + smoke * 0.85 + (puffCursor % 5) * 0.18)));
                // Bias spawn slightly outboard of the tyre sidewall + behind contact patch
                const outOff = 0.18 + Math.abs(Math.sin(seed)) * 0.12;
                const aftOff = 0.14 + Math.cos(seed) * 0.08;
                p.pos.set(
                  hubWorld.x + rightX * outSign * outOff - fwdX * aftOff,
                  patchY + 0.03,
                  hubWorld.z + rightZ * outSign * outOff - fwdZ * aftOff,
                );
                // Kick smoke/roostertail rearward along contact patch + outward from wheel arch!
                const kick = isSoftSpray ? Math.min(4.6, 1.5 + Math.abs(spd) * 0.28 + slipSpd * 0.14) : Math.min(3.5, 0.9 + slipSpd * 0.14);
                const outVel = 0.65 + Math.abs(Math.sin(seed)) * 0.85;
                p.vel.set(
                  carVx * 0.30 - fwdX * kick + rightX * outSign * outVel + Math.cos(seed) * 0.28,
                  (isSoftSpray ? 1.05 : (isGrass ? 0.68 : 0.42)) + smoke * 0.58 + (puffCursor % 4) * 0.08,
                  carVz * 0.30 - fwdZ * kick + rightZ * outSign * outVel + Math.sin(seed) * 0.28,
                );
                p.baseScale = (isMud ? 0.28 : (isLoose ? 0.36 : 0.42)) + smoke * 0.44;
                p.baseOpacity = isSoftSpray ? (0.38 + 0.32 * smoke) : (isGrass ? (0.28 + 0.25 * smoke) : (0.30 + 0.40 * smoke));
                if (p.mat) {
                  if (isSand) p.mat.color.copy(SAND_SPRAY);
                  else if (isMud) p.mat.color.copy(MUD_SPRAY);
                  else if (isSoil) p.mat.color.copy(SOIL_SPRAY);
                  else if (isSnow) p.mat.color.copy(SNOW_SPRAY);
                  else if (isGravel) p.mat.color.copy(GRAVEL_SPRAY);
                  else if (isGrass) p.mat.color.copy(GRASS_DUST);
                  else p.mat.color.copy(treadC > 85 ? HOT_RUBBER_SMOKE : ASPHALT_SMOKE);
                }
              }
            }

            // Stamp persistent dark rubber skid marks ONLY on paved asphalt/concrete (never grass/gravel).
            if (skidMesh && !isLoose && smoke > 0.14) {
              const prev = lastSkidPos[i];
              const dx = hubWorld.x - prev.x;
              const dz = hubWorld.z - prev.z;
              const dist = Math.hypot(dx, dz);
              if (!hasLastSkid[i] || dist >= 0.34) {
                const segAngle = hasLastSkid[i] && dist > 0.08
                  ? Math.atan2(-dz, dx)
                  : yaw;
                skidDummy.position.set(hubWorld.x, roadZ + 0.012, hubWorld.z);
                skidDummy.rotation.set(0, segAngle, 0);
                skidDummy.scale.set(
                  hasLastSkid[i] ? Math.min(1.6, Math.max(0.85, dist / 0.42)) : 1.0,
                  1.0,
                  0.85 + 0.35 * smoke,
                );
                skidDummy.updateMatrix();
                skidMesh.setMatrixAt(skidCursor, skidDummy.matrix);
                skidCursor = (skidCursor + 1) % MAX_SKIDS;
                if (skidCount < MAX_SKIDS) skidCount++;
                skidMesh.count = skidCount;
                skidUpdated = true;
                prev.set(hubWorld.x, roadZ, hubWorld.z);
                hasLastSkid[i] = true;
              }
            }
          } else {
            hasLastSkid[i] = false;
            emitAccum[i] = Math.min(emitAccum[i], 0.5);
          }
        }
      }

      if (skidUpdated && skidMesh) {
        skidMesh.instanceMatrix.needsUpdate = true;
      }

      // Advance all active smoke & dust puffs with solid-vehicle collision & aerodynamic deflection!
      if (smokeGroup) {
        const playerOpenings = extractCabinOpenings(state);
        for (let i = 0; i < MAX_PUFFS; i++) {
          const p = puffs[i];
          if (!p.alive || !p.sprite) continue;
          p.age += dt;
          if (p.age >= p.maxAge) {
            p.alive = false;
            p.sprite.visible = false;
            continue;
          }
          const frac = p.age / p.maxAge;
          const drag = Math.exp(-2.4 * dt);
          p.vel.x *= drag;
          p.vel.z *= drag;
          p.vel.y = Math.max(0.24, p.vel.y * Math.exp(-0.75 * dt));
          p.pos.addScaledVector(p.vel, dt);
          if (p.pos.y < p.roadY + 0.04) {
            p.pos.y = p.roadY + 0.04;
            if (p.vel.y < 0) p.vel.y = 0;
          }

          const scale = p.baseScale * (0.48 + 2.35 * frac);
          // Generous visual billboard padding keeps soft smoke sprites from bleeding through glass in 1st-person view
          const padM = Math.min(0.42, Math.max(0.18, scale * 0.34));

          for (let si = 0; si < solidVehicles.length; si++) {
            const sv = solidVehicles[si];
            pLocal.copy(p.pos).applyMatrix4(sv.invMat);
            // Quick broad-phase reject before testing boxes
            if (Math.abs(pLocal.x) > 2.7 || Math.abs(pLocal.z) > 1.6 || pLocal.y > 2.2 || pLocal.y < -0.4) {
              continue;
            }
            // Convert particle velocity relative to vehicle (for player car subtract carVx/Vz)
            vWorldVel.copy(p.vel);
            if (si === 0) {
              vWorldVel.x -= carVx;
              vWorldVel.z -= carVz;
            }
            vLocal.copy(vWorldVel).applyMatrix3(sv.invRotMat);
            if (deflectLocalParticleFromHull(pLocal, vLocal, sv.boxes, padM, 0.02, si === 0 ? playerOpenings : null)) {
              p.pos.copy(pLocal).applyMatrix4(sv.root.matrixWorld);
              vWorldVel.copy(vLocal).applyMatrix3(sv.rotMat);
              if (si === 0) {
                vWorldVel.x += carVx;
                vWorldVel.z += carVz;
              }
              p.vel.copy(vWorldVel);
            }
          }

          const alpha = frac < 0.14
            ? (frac / 0.14)
            : Math.max(0, 1 - (frac - 0.14) / 0.86);
          p.sprite.visible = true;
          p.sprite.position.copy(p.pos);
          p.sprite.scale.set(scale, scale, 1);
          p.mat.opacity = alpha * p.baseOpacity;
        }
      }
    },
    prewarm(enable) {
      if (skidMesh) {
        if (enable) {
          skidMesh.count = Math.max(skidCount, 1);
          skidMesh.frustumCulled = false;
        } else {
          skidMesh.count = skidCount;
        }
      }
      if (puffs.length) {
        for (let i = 0; i < puffs.length; i++) {
          const p = puffs[i];
          if (!p?.sprite) continue;
          if (enable) {
            p.sprite.visible = true;
            p.sprite.position.set(0, -100, 0);
            p.sprite.scale.set(0.01, 0.01, 1);
            p.mat.opacity = 0.01;
          } else if (!p.alive) {
            p.sprite.visible = false;
            p.mat.opacity = 0;
          }
        }
      }
    },
    dispose() {
      if (smokeGroup && worldScene) {
        worldScene.remove(smokeGroup);
        for (const p of puffs) p.mat?.dispose?.();
        smokeTex?.dispose?.();
      }
      if (skidMesh && worldScene) {
        worldScene.remove(skidMesh);
        skidMesh.dispose?.();
        skidGeom?.dispose?.();
        skidMat?.dispose?.();
      }
    },
  };
}
