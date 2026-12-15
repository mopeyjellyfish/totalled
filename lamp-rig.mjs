import {aimHeadlamp} from './engine/track-light.mjs';
// Generic 3D breakable front/rear lamp rig:
// - Volumetric headlamp beam cones & tail/brake/reverse/indicator emissive halos attached to the car
// - Physically twisted aim vectors from bent corner steel mounts (`lampDetails[c*4 + 1..3]`)
// - Ballistic 3D colored lens shard bursts (clear/amber front, ruby/amber rear) on shatter
// - Per-corner circuit outage when lens/wiring fails (never global toggle).

import { ASTI_89_SPEC } from './vehicle-spec.mjs';

export function bindLampRig(T, car, worldScene, spec = ASTI_89_SPEC, TSL = null) {
  const lampDefs = spec.lamps ?? [];
  const lampGroup = new T.Group();
  car.add(lampGroup);

  // Soft radial glow sprite texture for crisp headlamp lenses, brake lamps, and turn signals.
  let haloTex = null;
  if (typeof document !== 'undefined') {
    const c = document.createElement('canvas');
    c.width = 64; c.height = 64;
    const ctx = c.getContext('2d', {willReadFrequently: true});
    if (ctx) {
      const g = ctx.createRadialGradient(32, 32, 1, 32, 32, 31);
      g.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
      g.addColorStop(0.35, 'rgba(255, 255, 255, 0.45)');
      g.addColorStop(1, 'rgba(255, 255, 255, 0.0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 64, 64);
      haloTex = new T.CanvasTexture(c);
    }
  }

  // Measure exact 3D car-local left/right centers of the authored lens meshes (`Tail_Stop_Lamps`,
  // `Tail_Reverse`, `Tail_Indicators`, `Nose_Lamps`) so emitted light and lens bloom originate
  // DIRECTLY from the actual glass bulb housings (not floating detached behind the bumper!).
  car.updateWorldMatrix(true, true);
  const rootInv = new T.Matrix4().copy(car.matrixWorld).invert();
  const findPartRoot = partId => {
    let found = null;
    car.traverse(o => { if (!found && o.userData?.part_id === partId) found = o; });
    return found;
  };
  const collectPartMeshes = partId => {
    const root = findPartRoot(partId);
    if (!root) return [];
    const list = [];
    if (root.isMesh) list.push(root);
    root.traverse(o => { if (o !== root && o.isMesh) list.push(o); });
    return list;
  };
  const measureLeftRightCenters = partId => {
    const meshes = collectPartMeshes(partId);
    const sumL = new T.Vector3(), sumR = new T.Vector3();
    let cntL = 0, cntR = 0;
    const p = new T.Vector3();
    const mToCar = new T.Matrix4();
    for (const m of meshes) {
      const pos = m.geometry?.attributes?.position;
      if (!pos) continue;
      mToCar.multiplyMatrices(rootInv, m.matrixWorld);
      for (let i = 0; i < pos.count; i++) {
        p.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(mToCar);
        // Three.js car-local: -Z is left, +Z is right
        if (p.z < 0) { sumL.add(p); cntL++; }
        else { sumR.add(p); cntR++; }
      }
    }
    return {
      left: cntL > 0 ? sumL.divideScalar(cntL) : null,
      right: cntR > 0 ? sumR.divideScalar(cntR) : null,
    };
  };

  const stopCenters = measureLeftRightCenters('asti.asset07/Tail_Stop_Lamps');
  const revCenters = measureLeftRightCenters('asti.asset07/Tail_Reverse');
  const indCenters = measureLeftRightCenters('asti.asset07/Tail_Indicators');
  const headCenters = measureLeftRightCenters('asti.asset07/Nose_Lamps');

  // Bind TSL uniform emissiveNode directly onto each authored lens NodeMaterial so the actual
  // 3D headlamp, ruby brake, crystal reverse, and amber indicator lenses glow from within
  // while preserving their faceted prismatic Fresnel optic cells (`nb_target_02`/`04`)!
  const bindEmissivePart = (partId, fallbackHex = 0x000000) => {
    const uCol = TSL ? TSL.uniform(new T.Color(fallbackHex)) : null;
    const mats = [];
    let hasNodeMat = false;
    for (const m of collectPartMeshes(partId)) {
      const arr = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of arr) {
        if (!mat || mats.includes(mat)) continue;
        mats.push(mat);
        if (uCol && mat.isNodeMaterial) {
          const lensTex = mat.emissiveMap || mat.map;
          if (lensTex && TSL.texture && TSL.uv) {
            // Multiply directly by the baked faceted lens texture so matte-black horizontal
            // housing divider bars & perimeter bezels stay pitch-black even under HDR braking!
            const facetSample = TSL.texture(lensTex, TSL.uv()).rgb;
            mat.emissiveNode = uCol.mul(facetSample);
          } else {
            mat.emissiveNode = uCol;
          }
          mat.needsUpdate = true;
          hasNodeMat = true;
        }
      }
    }
    return { uCol: hasNodeMat ? uCol : null, mats };
  };

  const frontLensEm = bindEmissivePart('asti.asset07/Nose_Lamps');
  const stopLensEm = bindEmissivePart('asti.asset07/Tail_Stop_Lamps');
  const revLensEm = bindEmissivePart('asti.asset07/Tail_Reverse');
  const indLensEm = bindEmissivePart('asti.asset07/Tail_Indicators');
  const tailOuterEm = bindEmissivePart('asti.asset07/Tail_Lenses');

  // Cone geometry oriented along +X (car forward) starting from apex at x = 0.
  const beamGeom = new T.ConeGeometry(0.95, 5.4, 18, 1, true);
  beamGeom.translate(0, -2.7, 0);
  beamGeom.rotateZ(Math.PI / 2);

  const units = lampDefs.map(def => {
    const [bx, by, bz] = def.posBlender;
    const isLeft = def.index % 2 === 0;
    const measuredMain = def.isFront
      ? (isLeft ? headCenters.left : headCenters.right)
      : (isLeft ? stopCenters.left : stopCenters.right);
    const pivot = new T.Group();
    if (measuredMain) {
      pivot.position.copy(measuredMain);
    } else {
      pivot.position.set(bx, bz, -by);
    }
    lampGroup.add(pivot);

    let beamMesh = null;
    let beamMat = null;
    let beamOpacityUniform = null;
    let spotLight = null;
    let spotTarget = null;
    let rearLight = null;
    let rearTarget = null;
    let reverseLight = null;
    let reverseTarget = null;
    let reverseSprite = null;
    let reverseMat = null;
    if (def.isFront) {
      // Pure WebGPU/TSL smooth axial + Fresnel-faded atmospheric headlamp beam (zero hard cone edge!)
      if (TSL && T.MeshBasicNodeMaterial) {
        const { float, uniform, uv, normalView, positionViewDirection, dot, abs, max, pow, smoothstep } = TSL;
        beamOpacityUniform = uniform(0.08);
        const uBeamColor = uniform(new T.Color(0xffe6ad));
        const vUv = uv();
        // W1 WGSL Fix: Strictly ascending smoothstep + guarded pow (revives volumetric dusk/night headlamp light cones!)
        const axial = smoothstep(0.02, 0.92, vUv.y).mul(smoothstep(0.94, 1.0, vUv.y).oneMinus());
        const fresnel = pow(max(float(1e-4), abs(dot(normalView, positionViewDirection))), 1.75);
        beamMat = new T.MeshBasicNodeMaterial();
        beamMat.colorNode = uBeamColor;
        beamMat.opacityNode = beamOpacityUniform.mul(axial).mul(axial).mul(fresnel);
        beamMat.transparent = true;
        beamMat.depthWrite = false;
        beamMat.blending = T.AdditiveBlending;
        beamMat.side = T.DoubleSide;
      } else {
        beamMat = new T.MeshBasicMaterial({
          color: 0xfff1c9,
          transparent: true,
          opacity: 0.08,
          depthWrite: false,
          blending: T.AdditiveBlending,
          side: T.DoubleSide,
        });
      }
      beamMesh = new T.Mesh(beamGeom, beamMat);
      pivot.add(beamMesh);

      // Real physical warm-halogen SpotLight (3200 K, inverse-square decay = 2) aligned directly
      // to the corner lamp pivot so a bent/drooped mount physically twists the beam on the asphalt!
      spotLight = new T.SpotLight(0xffe7c2, 0, 56, Math.PI * 0.24, 0.48, 2.0);
      spotLight.userData.projector = true;
      spotLight.position.set(0.06, 0, 0);
      spotTarget = new T.Object3D();
      spotTarget.position.set(16.0, -1.65, 0);
      pivot.add(spotLight);
      pivot.add(spotTarget);
      spotLight.target = spotTarget;
    } else {
      // Real physical rearward-facing crimson brake/tail SpotLight positioned RIGHT AT the actual
      // Tail_Stop_Lamps lens face so light visibly originates from the glowing ruby bulb and casts
      // across the bumper lip, quarter panel, wet tarmac, rain, and nearby walls (never into cabin!).
      rearLight = new T.SpotLight(0xff140a, 0, 20.0, Math.PI * 0.46, 0.72, 2.0);
      rearLight.position.set(-0.04, 0.0, 0.0);
      rearTarget = new T.Object3D();
      rearTarget.position.set(-8.0, -2.0, 0.0);
      pivot.add(rearLight);
      pivot.add(rearTarget);
      rearLight.target = rearTarget;

      // Real physical rearward-facing warm-white Reverse SpotLight mounted RIGHT AT this side's
      // actual Tail_Reverse crystal lens pocket!
      const revPos = isLeft ? revCenters.left : revCenters.right;
      const revOff = revPos ? revPos.clone().sub(pivot.position) : new T.Vector3(0, -0.01, (isLeft ? 1 : -1) * 0.12);
      reverseLight = new T.SpotLight(0xf6f9ff, 0, 22.0, Math.PI * 0.40, 0.62, 2.0);
      reverseLight.position.set(revOff.x - 0.04, revOff.y, revOff.z);
      reverseTarget = new T.Object3D();
      reverseTarget.position.set(revOff.x - 10.0, revOff.y - 2.2, revOff.z);
      pivot.add(reverseLight);
      pivot.add(reverseTarget);
      reverseLight.target = reverseTarget;

      if (haloTex) {
        reverseMat = new T.SpriteMaterial({
          map: haloTex,
          color: 0xf6f9ff,
          transparent: true,
          opacity: 0.0,
          depthWrite: false,
          blending: T.AdditiveBlending,
        });
        reverseSprite = new T.Sprite(reverseMat);
        reverseSprite.scale.set(0.20, 0.15, 1);
        reverseSprite.position.set(revOff.x - 0.03, revOff.y, revOff.z);
        pivot.add(reverseSprite);
      }
    }

    let glowSprite = null;
    let glowMat = null;
    let indSprite = null;
    let indMat = null;
    if (haloTex) {
      glowMat = new T.SpriteMaterial({
        map: haloTex,
        color: def.isFront ? 0xfff2cc : 0xff2218,
        transparent: true,
        opacity: def.isFront ? 0.42 : 0.20,
        depthWrite: false,
        blending: T.AdditiveBlending,
      });
      glowSprite = new T.Sprite(glowMat);
      glowSprite.scale.set(def.isFront ? 0.36 : 0.30, def.isFront ? 0.24 : 0.22, 1);
      glowSprite.position.set(def.isFront ? 0.04 : -0.04, 0, 0);
      pivot.add(glowSprite);

      indMat = new T.SpriteMaterial({
        map: haloTex,
        color: 0xffa61a,
        transparent: true,
        opacity: 0.0,
        depthWrite: false,
        blending: T.AdditiveBlending,
      });
      indSprite = new T.Sprite(indMat);
      indSprite.scale.set(0.20, 0.16, 1);
      const indPos = !def.isFront ? (isLeft ? indCenters.left : indCenters.right) : null;
      if (indPos) {
        const indOff = indPos.clone().sub(pivot.position);
        indSprite.position.set(indOff.x - 0.03, indOff.y, indOff.z);
      } else {
        const sideOut = (isLeft ? -1 : 1) * 0.14;
        indSprite.position.set(def.isFront ? 0.03 : -0.03, -0.02, sideOut);
      }
      pivot.add(indSprite);
    }

    return {
      def,
      pivot,
      restPos: pivot.position.clone(),
      beamMesh,
      beamMat,
      beamOpacityUniform,
      spotLight,
      spotTarget,
      rearLight,
      rearTarget,
      reverseLight,
      reverseTarget,
      reverseSprite,
      reverseMat,
      glowSprite,
      glowMat,
      indSprite,
      indMat,
      lastStage: 0,
    };
  });

  let dynamicLightsEnabled = true;

  // Wave F5: Subtle warm license-plate recess illumination for `#88` at golden hour / sunset / night!
  let rearPlateMesh = null;
  let plateGlowSprite = null;
  let plateGlowMat = null;
  if (haloTex) {
    plateGlowMat = new T.SpriteMaterial({
      map: haloTex,
      color: 0xffdf9c,
      transparent: true,
      opacity: 0.0,
      depthWrite: false,
      blending: T.AdditiveBlending,
    });
    plateGlowSprite = new T.Sprite(plateGlowMat);
    plateGlowSprite.scale.set(0.46, 0.16, 1);
    plateGlowSprite.visible = false;
    const hatchNode = car.getObjectByName?.('Hatch');
    if (hatchNode?.add) {
      plateGlowSprite.position.set(-0.675, -0.515, 0.005);
      hatchNode.add(plateGlowSprite);
    } else {
      plateGlowSprite.position.set(-1.915, 0.812, 0.005);
      lampGroup.add(plateGlowSprite);
    }
  }

  // Ballistic colored 3D lens shard pool (InstancedMesh with per-instance lens colors).
  const MAX_SHARDS = 96;
  let shardMesh = null;
  let shardGeom = null;
  let shardMat = null;
  const shards = Array.from({ length: MAX_SHARDS }, () => ({
    alive: false,
    life: 0,
    pos: new T.Vector3(),
    vel: new T.Vector3(),
    rot: new T.Euler(),
    omega: new T.Vector3(),
    scale: 1,
    color: new T.Color(0xffffff),
  }));
  let shardCursor = 0;
  let activeShards = 0;
  let lastMs = 0;
  const dummy = new T.Object3D();
  const worldPos = new T.Vector3();
  if (worldScene) {
    shardGeom = new T.OctahedronGeometry(0.024, 0);
    shardGeom.scale(1.3, 0.22, 0.95);
    shardMat = new T.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.18,
      metalness: 0.15,
      transparent: true,
      opacity: 0.85,
    });
    shardMesh = new T.InstancedMesh(shardGeom, shardMat, MAX_SHARDS);
    shardMesh.frustumCulled = false;
    // Pre-allocate instanceColor + 1 offscreen dummy instance so USE_INSTANCING_COLOR compiles at load, not on impact!
    const initCol = new T.Color(0xffffff);
    dummy.position.set(0, -100, 0);
    dummy.scale.setScalar(0.001);
    dummy.updateMatrix();
    for (let i = 0; i < MAX_SHARDS; i++) {
      shardMesh.setMatrixAt(i, dummy.matrix);
      shardMesh.setColorAt(i, initCol);
    }
    shardMesh.count = 1;
    shardMesh.instanceMatrix.needsUpdate = true;
    if (shardMesh.instanceColor) shardMesh.instanceColor.needsUpdate = true;
    worldScene.add(shardMesh);
  }

  function spawnLensBurst(unit, carVelWorld) {
    if (!shardMesh) return;
    unit.pivot.updateWorldMatrix(true, false);
    worldPos.setFromMatrixPosition(unit.pivot.matrixWorld);
    const hexes = unit.def.shardHex ?? [0xffffff];
    const count = 22;
    for (let k = 0; k < count; k++) {
      const s = shards[shardCursor];
      shardCursor = (shardCursor + 1) % MAX_SHARDS;
      s.alive = true;
      s.life = 2.8 + (k % 5) * 0.22;
      const a = k * 2.3999632;
      const r = 0.04 + ((k * 13) % 8) * 0.018;
      s.pos.set(
        worldPos.x + Math.cos(a) * r,
        Math.max(0.08, worldPos.y + ((k % 5) - 2) * 0.04),
        worldPos.z + Math.sin(a) * r,
      );
      const spd = 1.5 + ((k * 11) % 7) * 0.42;
      s.vel.set(
        carVelWorld.x * 0.55 + Math.cos(a) * spd,
        1.1 + (k % 4) * 0.55,
        carVelWorld.z * 0.55 + Math.sin(a) * spd,
      );
      s.rot.set(k * 0.8, k * 1.3, k * 0.5);
      s.omega.set(7 + (k % 4) * 3.5, -8 + (k % 5) * 2.5, 6 - (k % 3) * 4);
      s.scale = 0.65 + ((k * 7) % 8) * 0.09;
      s.color.setHex(hexes[k % hexes.length]);
    }
    activeShards = MAX_SHARDS;
  }

  function clearShards() {
    for (const s of shards) s.alive = false;
    activeShards = 0;
    if (shardMesh) shardMesh.count = 0;
  }

  function stepShards(nowMs) {
    if (!shardMesh || activeShards === 0) return;
    const dt = lastMs > 0 ? Math.min(0.05, Math.max(0.0, (nowMs - lastMs) * 0.001)) : 0.016;
    lastMs = nowMs;
    let visible = 0;
    for (let i = 0; i < MAX_SHARDS; i++) {
      const s = shards[i];
      if (!s.alive) continue;
      s.life -= dt;
      if (s.life <= 0) {
        s.alive = false;
        continue;
      }
      s.vel.y -= 9.81 * dt;
      s.pos.addScaledVector(s.vel, dt);
      if (s.pos.y < 0.012) {
        s.pos.y = 0.012;
        if (s.vel.y < -0.22) s.vel.y *= -0.25;
        else s.vel.y = 0;
        const drag = Math.exp(-6.5 * dt);
        s.vel.x *= drag;
        s.vel.z *= drag;
        s.omega.multiplyScalar(drag);
      }
      s.rot.x += s.omega.x * dt;
      s.rot.y += s.omega.y * dt;
      s.rot.z += s.omega.z * dt;
      dummy.position.copy(s.pos);
      dummy.rotation.copy(s.rot);
      dummy.scale.setScalar(s.scale * Math.min(1, s.life * 1.5));
      dummy.updateMatrix();
      shardMesh.setMatrixAt(visible, dummy.matrix);
      shardMesh.setColorAt(visible, s.color);
      visible++;
    }
    shardMesh.count = visible;
    activeShards = visible;
    if (visible > 0) {
      shardMesh.instanceMatrix.needsUpdate = true;
      if (shardMesh.instanceColor) shardMesh.instanceColor.needsUpdate = true;
    }
  }

  const setEmissive = (em, r, g, b) => {
    if (em.uCol) {
      em.uCol.value.setRGB(r, g, b);
    }
    for (const m of em.mats) {
      if (!m.isNodeMaterial && m.emissive) {
        m.emissive.setRGB(r, g, b);
        m.emissiveIntensity = 1.0;
      }
    }
  };

  return {
    setDynamicLightsEnabled(enabled) {
      dynamicLightsEnabled = !!enabled;
      if (!dynamicLightsEnabled) {
        for (const u of units) {
          if (u.spotLight) u.spotLight.intensity = 0;
          if (u.rearLight) u.rearLight.intensity = 0;
          if (u.reverseLight) u.reverseLight.intensity = 0;
        }
      }
    },
    prewarm(enable) {
      // Reset can zero the instance count before the track compiles.
      if (shardMesh) shardMesh.count = enable ? Math.max(1, activeShards) : activeShards;
      for (const u of units) {
        if (u.spotLight) u.spotLight.intensity = enable ? 2.0 : 0.0;
        if (u.rearLight) u.rearLight.intensity = enable ? 2.0 : 0.0;
        if (u.reverseLight) u.reverseLight.intensity = enable ? 2.0 : 0.0;
        if (u.beamMesh) u.beamMesh.visible = !!enable;
        if (u.glowSprite) u.glowSprite.visible = !!enable;
        if (u.reverseSprite) u.reverseSprite.visible = !!enable;
        if (u.indSprite) u.indSprite.visible = !!enable;
      }
      if (plateGlowSprite) plateGlowSprite.visible = !!enable;
    },
    apply(state, nowMs = performance.now(), ambientDarkness = 0, atmoHint = null, warmBeams = false) {
      const details = state.lampDetails;
      const lamps = state.lamps;
      const cockpit = state.cockpit;
      const powerOn = cockpit ? cockpit[0] > 0.5 : true;
      // 3-stage automotive headlamp stalk: 0 = Off, 1 = Dipped + Tail, 2 = Main/High Beam + Tail
      const headlightMode = cockpit ? Math.round(cockpit[9]) : 0;
      const dippedOn = headlightMode >= 1;
      const mainBeam = headlightMode >= 2;
      const sigLeft = cockpit ? cockpit[10] > 0.5 : false;
      const sigRight = cockpit ? cockpit[11] > 0.5 : false;
      const sigPulse = cockpit ? cockpit[12] > 0.5 : false;
      const brakePedal = cockpit ? cockpit[15] : 0;
      const gear = cockpit ? cockpit[17] : 1;
      const braking = brakePedal > 0.04;
      const hardBraking = brakePedal > 0.15;
      const reversing = gear < 0;
      const lowLight = Math.max(0, Math.min(1, ambientDarkness));
      const duskRearEnv = Math.max(0, Math.min(1, (lowLight - 0.24) / 0.38));
      const goldenT = Math.max(0, Math.min(1, atmoHint?.goldenT ?? 0));
      const cloudDark = Math.max(0, Math.min(1, atmoHint?.cloudDarkness ?? 0));
      // Wave F5: Automatically illuminate running tail lamps whenever ambientDarkness > 0.06 OR dusk/golden-hour/overcast!
      const autoTailLevel = Math.max(
        lowLight > 0.06 ? Math.min(1.0, 0.48 + (lowLight - 0.06) / 0.34) : 0,
        goldenT > 0.14 ? Math.min(0.94, 0.46 + goldenT * 0.48) : 0,
        cloudDark > 0.25 ? Math.min(0.84, 0.38 + (cloudDark - 0.25) * 0.62) : 0,
      );
      const tailOn = dippedOn || mainBeam || autoTailLevel > 0.05;
      const runTailGain = (dippedOn || mainBeam) ? Math.max(0.90, autoTailLevel) : Math.max(0.62, autoTailLevel);

      if ((state.tick ?? 0) === 0 && (!lamps || lamps.every(v => v === 0))) {
        clearShards();
      }

      const spd = state.current?.[3] ?? 0;
      const yaw = state.current?.[2] ?? 0;
      const carVelWorld = { x: Math.cos(yaw) * spd, y: 0, z: -Math.sin(yaw) * spd };
      let frontAliveCount = 0;
      let rearAliveCount = 0;
      let rearMaxCrackedDim = 0;

      for (const u of units) {
        const idx = u.def.index;
        const stage = details && details.length >= (idx + 1) * 4
          ? details[idx * 4]
          : (lamps?.[idx] ? 2 : 0);
        const aimYaw = details && details.length >= (idx + 1) * 4 ? details[idx * 4 + 1] : 0;
        const aimPitch = details && details.length >= (idx + 1) * 4 ? details[idx * 4 + 2] : 0;
        const droop = details && details.length >= (idx + 1) * 4 ? details[idx * 4 + 3] : 0;

        if (stage >= 2 && u.lastStage < 2) {
          spawnLensBurst(u, carVelWorld);
        }
        u.lastStage = stage;

        // Physically droop & misalign the 3D lamp pivot from its bent chassis mount.
        u.pivot.position.set(u.restPos.x, u.restPos.y - droop, u.restPos.z);
        u.pivot.rotation.set(0, aimYaw, aimPitch, 'YXZ');

        const lit = powerOn && stage < 2;
        const crackedDim = stage >= 1 ? 0.52 : 1.0;

        if (u.def.isFront) {
          if (lit) frontAliveCount++;
          if (u.beamMesh && u.beamMat) {
            // Compile both sides of the launch-view beams during the covered
            // first frame, even with the daytime garage lights.
            const showBeam = lit && (mainBeam || (dippedOn && lowLight > 0.18));
            u.beamMesh.visible = showBeam || warmBeams;
            if (showBeam) {
              const beamOp = mainBeam
                ? (0.10 + 0.14 * lowLight)
                : (0.045 + 0.085 * lowLight);
              if (u.beamOpacityUniform) u.beamOpacityUniform.value = beamOp * crackedDim;
              else u.beamMat.opacity = beamOp * crackedDim;
              u.beamMesh.scale.set(mainBeam ? 1.65 : 0.94, mainBeam ? 1.18 : 0.78, mainBeam ? 1.18 : 0.78);
            } else if (warmBeams) {
              if (u.beamOpacityUniform) u.beamOpacityUniform.value = 0;
              else u.beamMat.opacity = 0;
            }
          }
          if (u.spotLight && u.spotTarget) {
            if (dynamicLightsEnabled && lit && (mainBeam || dippedOn)) {
              aimHeadlamp(u.spotLight,u.spotTarget,mainBeam,lowLight,crackedDim);
            } else {
              u.spotLight.intensity = 0;
            }
          }
          if (u.glowSprite && u.glowMat) {
            u.glowSprite.visible = lit && (dippedOn || mainBeam);
            if (u.glowSprite.visible) {
              u.glowMat.color.setHex(mainBeam ? 0xfff8e6 : 0xffe8bf);
              u.glowMat.opacity = (mainBeam ? 0.84 : (0.42 + 0.28 * lowLight)) * crackedDim;
            }
          }
        } else {
          if (lit) {
            rearAliveCount++;
            if (crackedDim > rearMaxCrackedDim) rearMaxCrackedDim = crackedDim;
          }
          // Per-corner rearward-facing crimson brake/tail SpotLight strictly gated to dusk/night (`lowLight > 0.45`)
          // OR active hard braking (`brakePedal > 0.15`) — stays 0.0 during daytime/golden-hour driving (zero pink ground blotch!)
          // and stays subtle & classy at sunset (zero red fire streaks on wet lugs!).
          if (u.rearLight) {
            if (dynamicLightsEnabled && lit && (hardBraking || (tailOn && duskRearEnv > 0.001))) {
              u.rearLight.color.setHex(hardBraking ? 0xe80c06 : 0xb80804);
              u.rearLight.distance = hardBraking ? 6.2 : 3.8;
              const brakeInt = hardBraking ? (0.85 + 6.5 * lowLight) : 0.0;
              const tailInt = (tailOn && duskRearEnv > 0.001) ? (2.4 * duskRearEnv * runTailGain) : 0.0;
              u.rearLight.intensity = Math.max(brakeInt, tailInt) * crackedDim;
            } else {
              u.rearLight.intensity = 0;
            }
          }
          // Per-corner rearward-facing white Reverse SpotLight right on Tail_Reverse!
          if (u.reverseLight) {
            if (dynamicLightsEnabled && lit && reversing) {
              u.reverseLight.intensity = (18.0 + 44.0 * lowLight) * crackedDim;
            } else {
              u.reverseLight.intensity = 0;
            }
          }
          if (u.glowSprite && u.glowMat) {
            const wantRearHalo = lit && (hardBraking || (tailOn && duskRearEnv > 0.05));
            u.glowSprite.visible = wantRearHalo;
            if (wantRearHalo) {
              u.glowMat.color.setHex(hardBraking ? 0xe61008 : 0xb80804);
              u.glowMat.opacity = (hardBraking ? (0.28 + 0.20 * lowLight) : (0.37 * duskRearEnv * runTailGain)) * crackedDim;
              const s = hardBraking ? 0.96 : 0.72;
              u.glowSprite.scale.set(0.44 * s, 0.32 * s, 1);
            }
          }
          if (u.reverseSprite && u.reverseMat) {
            u.reverseSprite.visible = lit && reversing;
            if (u.reverseSprite.visible) {
              u.reverseMat.opacity = (0.72 + 0.18 * lowLight) * crackedDim;
            }
          }
        }

        if (u.indSprite && u.indMat) {
          const isLeft = idx % 2 === 0;
          const blink = lit && sigPulse && (isLeft ? sigLeft : sigRight);
          u.indSprite.visible = blink;
          if (blink) u.indMat.opacity = 0.82 * crackedDim;
        }
      }

      // Live HDR emissive TSL illumination on the ACTUAL 3D headlamp, ruby stop/tail, crystal
      // reverse, and amber indicator lens meshes — light visibly originates inside each bulb!
      const fActive = powerOn && frontAliveCount > 0 && (dippedOn || mainBeam);
      if (fActive) {
        if (mainBeam) setEmissive(frontLensEm, 5.5, 4.8, 3.4);
        else setEmissive(frontLensEm, 2.2, 1.75, 1.05);
      } else {
        setEmissive(frontLensEm, 0, 0, 0);
      }

      // Wave F5 (Iter 4): Jewel-like divided dark-ruby crimson taillight clusters (`nb_target_02`/`03`/`04`)!
      // Deep saturated ruby emissive `vec3(0.95, 0.04, 0.02)` avoids GT7/AgX salmon-pink highlight desaturation!
      const rAlive = powerOn && rearAliveCount > 0;
      const rearCracked = rearMaxCrackedDim > 0 ? rearMaxCrackedDim : 1.0;
      if (rAlive) {
        if (hardBraking || braking) {
          const brakeSurge = (1.0 + Math.min(1.0, brakePedal) * 0.40) * rearCracked;
          setEmissive(stopLensEm, 4.2 * brakeSurge, 0.075 * brakeSurge, 0.03 * brakeSurge);
        } else if (tailOn) {
          const g = (0.68 + 0.32 * runTailGain) * rearCracked;
          setEmissive(stopLensEm, (1.16 + duskRearEnv * 1.88) * g, 0.04 * g, 0.02 * g);
        } else {
          // Bright midday deep dark-ruby jewel acrylic gleam (matches `nb_target_03`, NEVER salmon-pink!)
          setEmissive(stopLensEm, 0.28 * rearCracked, 0.012 * rearCracked, 0.006 * rearCracked);
        }
      } else {
        setEmissive(stopLensEm, 0, 0, 0);
      }

      if (rAlive && reversing) {
        setEmissive(revLensEm, 5.4 * rearCracked, 5.8 * rearCracked, 6.2 * rearCracked);
      } else if (rAlive) {
        // Crisp cool silver-crystal reflector gleam so bottom-inner reverse lens stays cleanly differentiated!
        const revIdle = (tailOn ? 0.08 * runTailGain : 0.04) * rearCracked;
        setEmissive(revLensEm, revIdle, revIdle * 1.02, revIdle * 1.06);
      } else {
        setEmissive(revLensEm, 0, 0, 0);
      }

      if (rAlive && sigPulse && (sigLeft || sigRight)) {
        setEmissive(indLensEm, 4.4 * rearCracked, 1.65 * rearCracked, 0.06 * rearCracked);
      } else if (rAlive) {
        // Deep burnt-amber internal optical prism gleam clearly separated from the ruby stop cells!
        const indIdle = (tailOn ? 0.14 * runTailGain : 0.06) * rearCracked;
        setEmissive(indLensEm, indIdle, indIdle * 0.36, indIdle * 0.02);
      } else {
        setEmissive(indLensEm, 0, 0, 0);
      }

      // Keep outer clearcoated smoked cover (`Tail_Lenses`) crystal-clear (ZERO red fog smearing over amber/reverse/dividers!)
      if (rAlive && (hardBraking || reversing)) {
        const redR = hardBraking ? 0.08 * rearCracked : 0;
        const redG = hardBraking ? 0.003 * rearCracked : 0;
        const revAdd = reversing ? 0.24 * rearCracked : 0;
        setEmissive(tailOuterEm, redR + revAdd, redG + revAdd, revAdd * 1.05);
      } else {
        setEmissive(tailOuterEm, 0, 0, 0);
      }

      // Wave F5: Subtle warm `#88` license-plate recess illumination at golden hour / sunset / overcast / night!
      if (!rearPlateMesh || !rearPlateMesh.parent) {
        rearPlateMesh = car.getObjectByName?.('Bruiser_Rear_Race_Plate') || null;
      }
      const plateRecessLevel = powerOn ? Math.max(autoTailLevel, lowLight, tailOn ? 0.55 : 0.0) : 0.0;
      if (rearPlateMesh?.material) {
        const pm = rearPlateMesh.material;
        if (pm.map && !pm.emissiveMap) {
          pm.emissiveMap = pm.map;
          pm.needsUpdate = true;
        }
        if (pm.emissive?.setRGB) {
          pm.emissive.setRGB(1.0, 0.88, 0.66);
          pm.emissiveIntensity = powerOn ? Math.min(0.58, 0.10 + plateRecessLevel * 0.44) : 0.0;
        }
      }
      if (plateGlowSprite && plateGlowMat) {
        const wantPlateGlow = powerOn && plateRecessLevel > 0.18;
        plateGlowSprite.visible = wantPlateGlow;
        if (wantPlateGlow) {
          plateGlowMat.opacity = Math.min(0.24, 0.06 + plateRecessLevel * 0.18);
        }
      }

      stepShards(nowMs);
    },
    dispose() {
      car.remove(lampGroup);
      if (plateGlowSprite?.parent) plateGlowSprite.parent.remove(plateGlowSprite);
      plateGlowMat?.dispose?.();
      beamGeom.dispose();
      haloTex?.dispose?.();
      for (const u of units) {
        u.beamMat?.dispose?.();
        u.glowMat?.dispose?.();
        u.reverseMat?.dispose?.();
        u.indMat?.dispose?.();
      }
      if (shardMesh && worldScene) {
        worldScene.remove(shardMesh);
        shardMesh.dispose?.();
        shardGeom?.dispose?.();
        shardMat?.dispose?.();
      }
    },
  };
}
