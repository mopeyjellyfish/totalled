// Realistic 3D Multi-Fluid Leak System (Engine Oil, Coolant, Fuel, Brake Fluid):
// - Ballistic falling liquid streams & droplets from exact ruptured underbody origins
//   (sump, radiator core, rear fuel tank, and severed corner brake lines)
// - Expanding glossy sky-reflecting ground puddles & continuous slick trails on the asphalt
// - Subtle bluish-grey burning-oil smoke wisps when hot engine oil drips onto the exhaust manifold.

const FLUID_TYPES = {
  oil:     { id: 0, color: 0x0b0c10, dropColor: 0x1a150e, maxR: 0.92, spread: 0.24, alpha: 0.92 },
  coolant: { id: 1, color: 0x129a5e, dropColor: 0x20d686, maxR: 0.85, spread: 0.30, alpha: 0.80 },
  fuel:    { id: 2, color: 0x455866, dropColor: 0xc2b88a, maxR: 1.05, spread: 0.42, alpha: 0.62 },
  brake:   { id: 3, color: 0x866820, dropColor: 0xdca834, maxR: 0.45, spread: 0.20, alpha: 0.78 },
};

// Car-local emitter coordinates in Three.js space (+X forward, +Y up, -Z left)
const CORNER_BRAKE_LOCAL = [
  [1.22, 0.28, -0.68],  // FL
  [1.22, 0.28,  0.68],  // FR
  [-1.24, 0.28, -0.68], // RL
  [-1.24, 0.28,  0.68], // RR
];

import { DEFAULT_SOLID_HULL_BOXES, deflectLocalParticleFromHull, extractCabinOpenings } from './tyre-fx.mjs';

export function bindFluidFx(T, car, worldScene) {
  const MAX_DROPS = 160;
  const MAX_PUDDLES = 160;
  const MAX_OIL_SMOKE = 20;
  let fxQuality = 'high';

  // Organic puddle mask texture (irregular wet-edge blotch, never a hard geometric disc!)
  let puddleTex = null;
  let smokeTex = null;
  if (typeof document !== 'undefined') {
    const pc = document.createElement('canvas');
    pc.width = 128; pc.height = 128;
    const pctx = pc.getContext('2d', {willReadFrequently: true});
    if (pctx) {
      pctx.clearRect(0, 0, 128, 128);
      pctx.save();
      pctx.translate(64, 64);
      pctx.beginPath();
      for (let i = 0; i <= 48; i++) {
        const a = (i / 48) * Math.PI * 2;
        const r = 48 + Math.sin(a * 3 + 0.7) * 6.5 + Math.cos(a * 5 - 1.2) * 4.2 + Math.sin(a * 7) * 2.4;
        const x = Math.cos(a) * r;
        const y = Math.sin(a) * r;
        if (i === 0) pctx.moveTo(x, y);
        else pctx.lineTo(x, y);
      }
      pctx.closePath();
      const grad = pctx.createRadialGradient(0, 0, 10, 0, 0, 60);
      grad.addColorStop(0.0, 'rgba(255, 255, 255, 0.96)');
      grad.addColorStop(0.72, 'rgba(255, 255, 255, 0.85)');
      grad.addColorStop(0.92, 'rgba(255, 255, 255, 0.35)');
      grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
      pctx.fillStyle = grad;
      pctx.fill();
      pctx.restore();
      puddleTex = new T.CanvasTexture(pc);
    }

    const sc = document.createElement('canvas');
    sc.width = 64; sc.height = 64;
    const sctx = sc.getContext('2d', {willReadFrequently: true});
    if (sctx) {
      const g = sctx.createRadialGradient(32, 32, 3, 32, 32, 30);
      g.addColorStop(0, 'rgba(150, 178, 206, 0.56)');
      g.addColorStop(0.55, 'rgba(135, 162, 188, 0.22)');
      g.addColorStop(1, 'rgba(120, 145, 170, 0.0)');
      sctx.fillStyle = g;
      sctx.fillRect(0, 0, 64, 64);
      smokeTex = new T.CanvasTexture(sc);
    }
  }

  // 1. Falling glossy liquid droplets (InstancedMesh with per-instance fluid colors)
  const dropGeom = new T.SphereGeometry(0.015, 6, 5);
  dropGeom.scale(0.85, 1.85, 0.85);
  const dropMat = new T.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.06,
    metalness: 0.15,
    envMapIntensity: 1.8,
    transparent: true,
    opacity: 0.90,
  });
  const dropMesh = worldScene ? new T.InstancedMesh(dropGeom, dropMat, MAX_DROPS) : null;
  const drops = Array.from({ length: MAX_DROPS }, () => ({
    alive: false,
    typeKey: 'oil',
    pos: new T.Vector3(),
    vel: new T.Vector3(),
    scale: 1,
    color: new T.Color(0x0b0c10),
  }));

  // 2. Expanding glossy ground puddles (sky-reflecting wet PBR sheen!)
  const puddleGeom = new T.PlaneGeometry(1.0, 1.0);
  puddleGeom.rotateX(-Math.PI / 2);
  const puddleMat = new T.MeshStandardMaterial({
    color: 0xffffff,
    alphaMap: puddleTex,
    roughness: 0.05,
    metalness: 0.28,
    envMapIntensity: 2.0,
    transparent: true,
    opacity: 0.90,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const puddleMesh = worldScene ? new T.InstancedMesh(puddleGeom, puddleMat, MAX_PUDDLES) : null;
  const puddles = Array.from({ length: MAX_PUDDLES }, () => ({
    alive: false,
    typeKey: 'oil',
    x: 0,
    z: 0,
    rotY: 0,
    radius: 0.12,
    targetRadius: 0.25,
    age: 0,
    color: new T.Color(0x0b0c10),
  }));

  // 3. Bluish-grey hot-exhaust oil smoke wisps
  const smokeGroup = worldScene ? new T.Group() : null;
  const smokePool = Array.from({ length: MAX_OIL_SMOKE }, () => {
    const mat = smokeTex
      ? new T.SpriteMaterial({ map: smokeTex, transparent: true, opacity: 0, depthWrite: false })
      : null;
    const sprite = mat ? new T.Sprite(mat) : null;
    if (sprite && smokeGroup) {
      sprite.visible = false;
      smokeGroup.add(sprite);
    }
    return {
      alive: false,
      age: 0,
      life: 1.4,
      pos: new T.Vector3(),
      vel: new T.Vector3(),
      sprite,
      mat,
    };
  });

  const dummy = new T.Object3D();
  const tmpWorld = new T.Vector3();
  const initCol = new T.Color(0xffffff);
  let dropCursor = 0;
  let puddleCursor = 0;
  let smokeCursor = 0;
  let activeDrops = 0;
  let activePuddles = 0;
  let activeSmoke = 0;
  let lastMs = 0;
  const smokeInvMat = new T.Matrix4();
  const smokeRotMat = new T.Matrix3();
  const smokeInvRotMat = new T.Matrix3();
  const smokePLocal = new T.Vector3();
  const smokeVLocal = new T.Vector3();
  const emitCarry = { oil: 0, coolant: 0, fuel: 0, brake: 0, oilSmoke: 0 };

  if (worldScene && dropMesh && puddleMesh) {
    dropMesh.frustumCulled = false;
    puddleMesh.frustumCulled = false;
    dummy.position.set(0, -100, 0);
    dummy.scale.setScalar(0.001);
    dummy.updateMatrix();
    dropMesh.setMatrixAt(0, dummy.matrix);
    dropMesh.setColorAt(0, initCol);
    dropMesh.count = 1;
    dropMesh.instanceMatrix.needsUpdate = true;
    if (dropMesh.instanceColor) dropMesh.instanceColor.needsUpdate = true;

    puddleMesh.setMatrixAt(0, dummy.matrix);
    puddleMesh.setColorAt(0, initCol);
    puddleMesh.count = 1;
    puddleMesh.instanceMatrix.needsUpdate = true;
    if (puddleMesh.instanceColor) puddleMesh.instanceColor.needsUpdate = true;

    worldScene.add(dropMesh);
    worldScene.add(puddleMesh);
    if (smokeGroup) worldScene.add(smokeGroup);
  }

  function clear() {
    for (const d of drops) d.alive = false;
    for (const p of puddles) p.alive = false;
    for (const s of smokePool) {
      s.alive = false;
      if (s.sprite) s.sprite.visible = false;
    }
    activeDrops = 0;
    activePuddles = 0;
    activeSmoke = 0;
    if (dropMesh) dropMesh.count = 0;
    if (puddleMesh) puddleMesh.count = 0;
    emitCarry.oil = emitCarry.coolant = emitCarry.fuel = emitCarry.brake = emitCarry.oilSmoke = 0;
  }

  function stampPuddle(x, z, typeKey) {
    const spec = FLUID_TYPES[typeKey];
    if (!spec) return;
    // Grow nearby puddle of the same fluid type smoothly before allocating a new puddle slot
    for (let i = 0; i < MAX_PUDDLES; i++) {
      const p = puddles[i];
      if (!p.alive || p.typeKey !== typeKey) continue;
      const dx = p.x - x, dz = p.z - z;
      if (dx * dx + dz * dz < 0.34 * 0.34) {
        p.targetRadius = Math.min(spec.maxR, p.targetRadius + 0.055);
        return;
      }
    }
    const p = puddles[puddleCursor];
    puddleCursor = (puddleCursor + 1) % MAX_PUDDLES;
    p.alive = true;
    p.typeKey = typeKey;
    p.x = x;
    p.z = z;
    p.rotY = (x * 7.3 + z * 11.1) % (Math.PI * 2);
    p.radius = 0.09;
    p.targetRadius = 0.22 + Math.random() * 0.14;
    p.age = 0;
    p.color.setHex(spec.color);
    activePuddles = MAX_PUDDLES;
  }

  function spawnDrop(localX, localY, localZ, typeKey, carVelWorld, pressureBoost = 0) {
    if (!dropMesh) return;
    const spec = FLUID_TYPES[typeKey];
    if (!spec) return;
    tmpWorld.set(
      localX + (Math.random() - 0.5) * 0.08,
      localY,
      localZ + (Math.random() - 0.5) * 0.08,
    ).applyMatrix4(car.matrixWorld);

    const d = drops[dropCursor];
    dropCursor = (dropCursor + 1) % MAX_DROPS;
    d.alive = true;
    d.typeKey = typeKey;
    d.pos.copy(tmpWorld);
    d.vel.set(
      carVelWorld.x * 0.85 + (Math.random() - 0.5) * (0.35 + pressureBoost),
      -0.65 - pressureBoost * 1.1 - Math.random() * 0.6,
      carVelWorld.z * 0.85 + (Math.random() - 0.5) * (0.35 + pressureBoost),
    );
    d.scale = 0.72 + Math.random() * 0.55;
    d.color.setHex(spec.dropColor);
    activeDrops = MAX_DROPS;
  }

  function spawnOilSmoke(carVelWorld) {
    if (!smokeTex || !smokeGroup) return;
    tmpWorld.set(1.24 + (Math.random() - 0.5) * 0.18, 0.42, -0.05 + (Math.random() - 0.5) * 0.22).applyMatrix4(car.matrixWorld);
    const s = smokePool[smokeCursor];
    smokeCursor = (smokeCursor + 1) % MAX_OIL_SMOKE;
    s.alive = true;
    s.age = 0;
    s.life = 1.2 + Math.random() * 0.6;
    s.pos.copy(tmpWorld);
    s.vel.set(
      carVelWorld.x * 0.32 + (Math.random() - 0.5) * 0.35,
      0.75 + Math.random() * 0.45,
      carVelWorld.z * 0.32 + (Math.random() - 0.5) * 0.35,
    );
    if (s.sprite) s.sprite.visible = true;
    activeSmoke = MAX_OIL_SMOKE;
  }

  return {
    setFxQuality(q) { fxQuality = q === 'low' ? 'low' : 'high'; },
    clear,
    prewarm(enable) {
      if (dropMesh && puddleMesh) {
        if (enable) {
          dummy.position.set(0, -100, 0);
          dummy.scale.setScalar(0.001);
          dummy.updateMatrix();
          dropMesh.setMatrixAt(0, dummy.matrix);
          dropMesh.count = 1;
          dropMesh.instanceMatrix.needsUpdate = true;
          puddleMesh.setMatrixAt(0, dummy.matrix);
          puddleMesh.count = 1;
          puddleMesh.instanceMatrix.needsUpdate = true;
        } else {
          dropMesh.count = activeDrops;
          puddleMesh.count = activePuddles;
        }
      }
      for (let i = 0; i < smokePool.length; i++) {
        const s = smokePool[i];
        if (!s?.sprite) continue;
        if (enable) {
          s.sprite.visible = true;
          s.sprite.position.set(0, -100, 0);
          s.sprite.scale.set(0.01, 0.01, 1);
          if (s.mat) s.mat.opacity = 0.01;
        } else if (!s.alive) {
          s.sprite.visible = false;
          if (s.mat) s.mat.opacity = 0;
        }
      }
    },
    apply(state, nowMs = performance.now()) {
      const dt = lastMs > 0 ? Math.min(0.05, Math.max(0.0, (nowMs - lastMs) * 0.001)) : 0.016;
      lastMs = nowMs;

      const mech = state.mechanical;
      const oilLeak = mech && mech.length >= 13 ? mech[12] : 0;
      const coolLeak = mech && mech.length >= 14 ? mech[13] : 0;
      const fuelLeak = mech && mech.length >= 15 ? mech[14] : 0;
      const brakeLeak = mech && mech.length >= 16 ? mech[15] : 0;
      const brakeMask = mech && mech.length >= 7 ? (mech[6] | 0) : 15;
      const engineTempC = state.cockpit?.[4] ?? 20;

      if ((state.tick ?? 0) === 0 && oilLeak === 0 && coolLeak === 0 && fuelLeak === 0 && brakeLeak === 0) {
        clear();
      }

      const spd = state.current?.[3] ?? 0;
      const yaw = state.current?.[2] ?? 0;
      const carVelWorld = { x: Math.cos(yaw) * spd, y: 0, z: -Math.sin(yaw) * spd };
      const qScale = fxQuality === 'low' ? 0.45 : 1.0;

      if (oilLeak > 0.005) {
        emitCarry.oil += (8 + oilLeak * 42) * qScale * dt;
        while (emitCarry.oil >= 1) {
          emitCarry.oil -= 1;
          spawnDrop(1.26, 0.24, -0.06, 'oil', carVelWorld, 0.15);
        }
      // Burning-oil smoke is rendered by the unified WebGPU volumetric system (`destruction-vfx-gpu.mjs`)
      // rather than duplicate 64x64 radial circle sprites.
      }
      if (coolLeak > 0.005) {
        emitCarry.coolant += (10 + coolLeak * 48) * qScale * dt;
        while (emitCarry.coolant >= 1) {
          emitCarry.coolant -= 1;
          spawnDrop(1.70, 0.30, 0.0, 'coolant', carVelWorld, 0.55);
        }
      }
      if (fuelLeak > 0.005) {
        emitCarry.fuel += (12 + fuelLeak * 45) * qScale * dt;
        while (emitCarry.fuel >= 1) {
          emitCarry.fuel -= 1;
          spawnDrop(-1.08, 0.28, 0.0, 'fuel', carVelWorld, 0.35);
        }
      }
      if (brakeLeak > 0.002) {
        emitCarry.brake += (6 + brakeLeak * 85) * qScale * dt;
        while (emitCarry.brake >= 1) {
          emitCarry.brake -= 1;
          for (let ci = 0; ci < 4; ci++) {
            if ((brakeMask & (1 << ci)) === 0) {
              const [lx, ly, lz] = CORNER_BRAKE_LOCAL[ci];
              spawnDrop(lx, ly, lz, 'brake', carVelWorld, 0.25);
            }
          }
        }
      }

      // Step falling liquid droplets
      if (dropMesh && activeDrops > 0) {
        let vis = 0;
        for (let i = 0; i < MAX_DROPS; i++) {
          const d = drops[i];
          if (!d.alive) continue;
          d.vel.y -= 9.81 * dt;
          d.pos.addScaledVector(d.vel, dt);
          if (d.pos.y <= 0.015) {
            d.alive = false;
            stampPuddle(d.pos.x, d.pos.z, d.typeKey);
            continue;
          }
          dummy.position.copy(d.pos);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.setScalar(d.scale);
          dummy.updateMatrix();
          dropMesh.setMatrixAt(vis, dummy.matrix);
          dropMesh.setColorAt(vis, d.color);
          vis++;
        }
        dropMesh.count = vis;
        activeDrops = vis;
        if (vis > 0) {
          dropMesh.instanceMatrix.needsUpdate = true;
          if (dropMesh.instanceColor) dropMesh.instanceColor.needsUpdate = true;
        }
      }

      // Step expanding ground puddles
      if (puddleMesh && activePuddles > 0) {
        let vis = 0;
        for (let i = 0; i < MAX_PUDDLES; i++) {
          const p = puddles[i];
          if (!p.alive) continue;
          p.age += dt;
          const spec = FLUID_TYPES[p.typeKey];
          // Fuel evaporates very slowly after ~45 s; oil & coolant persist
          if (p.typeKey === 'fuel' && p.age > 45.0) {
            p.targetRadius = Math.max(0, p.targetRadius - dt * 0.04);
            if (p.targetRadius < 0.04) { p.alive = false; continue; }
          }
          p.radius += (p.targetRadius - p.radius) * Math.min(1, dt * (spec.spread * 6.0));
          // Slight z-offset per puddle index to avoid z-fighting between overlapping spills
          dummy.position.set(p.x, 0.011 + (i % 7) * 0.0005, p.z);
          dummy.rotation.set(0, p.rotY, 0);
          dummy.scale.set(p.radius * 2.0, 1.0, p.radius * 2.0);
          dummy.updateMatrix();
          puddleMesh.setMatrixAt(vis, dummy.matrix);
          puddleMesh.setColorAt(vis, p.color);
          vis++;
        }
        puddleMesh.count = vis;
        activePuddles = vis;
        if (vis > 0) {
          puddleMesh.instanceMatrix.needsUpdate = true;
          if (puddleMesh.instanceColor) puddleMesh.instanceColor.needsUpdate = true;
        }
      }

      // Step burning oil smoke wisps (deflected around solid floorpan & intact cabin glass!)
      if (activeSmoke > 0) {
        car.updateWorldMatrix(true, false);
        smokeInvMat.copy(car.matrixWorld).invert();
        smokeRotMat.setFromMatrix4(car.matrixWorld);
        smokeInvRotMat.setFromMatrix4(smokeInvMat);
        const openings = extractCabinOpenings(state);
        let alive = 0;
        for (let i = 0; i < MAX_OIL_SMOKE; i++) {
          const s = smokePool[i];
          if (!s.alive) continue;
          s.age += dt;
          if (s.age >= s.life) {
            s.alive = false;
            if (s.sprite) s.sprite.visible = false;
            continue;
          }
          alive++;
          const frac = s.age / s.life;
          s.vel.x *= Math.exp(-1.8 * dt);
          s.vel.z *= Math.exp(-1.8 * dt);
          s.pos.addScaledVector(s.vel, dt);
          const sc = 0.28 + frac * 1.15;

          smokePLocal.copy(s.pos).applyMatrix4(smokeInvMat);
          if (Math.abs(smokePLocal.x) < 2.5 && Math.abs(smokePLocal.z) < 1.4 && smokePLocal.y < 2.0) {
            smokeVLocal.copy(s.vel).applyMatrix3(smokeInvRotMat);
            const padM = Math.min(0.36, Math.max(0.16, sc * 0.30));
            if (deflectLocalParticleFromHull(smokePLocal, smokeVLocal, DEFAULT_SOLID_HULL_BOXES, padM, 0.02, openings)) {
              s.pos.copy(smokePLocal).applyMatrix4(car.matrixWorld);
              s.vel.copy(smokeVLocal).applyMatrix3(smokeRotMat);
            }
          }

          if (s.sprite && s.mat) {
            s.sprite.position.copy(s.pos);
            s.sprite.scale.set(sc, sc, 1);
            s.mat.opacity = Math.max(0, Math.sin(frac * Math.PI) * 0.42);
          }
        }
        activeSmoke = alive;
      }
    },
    getStats: () => ({ activeDrops, activePuddles, activeSmoke }),
    dispose() {
      if (dropMesh && worldScene) {
        worldScene.remove(dropMesh);
        dropMesh.dispose?.();
      }
      if (puddleMesh && worldScene) {
        worldScene.remove(puddleMesh);
        puddleMesh.dispose?.();
      }
      if (smokeGroup && worldScene) worldScene.remove(smokeGroup);
      dropGeom.dispose();
      dropMat.dispose();
      puddleGeom.dispose();
      puddleMat.dispose();
      puddleTex?.dispose?.();
      smokeTex?.dispose?.();
      for (const s of smokePool) s.mat?.dispose?.();
    },
  };
}
