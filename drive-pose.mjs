// Rust body axes: +X forward, +Y left, +Z up. The imported glTF already
// uses Three axes (+X forward, -Z left, +Y up); transform only snapshots.
// Rust rotation Rz(yaw) * Ry(pitch) * Rx(roll) maps under C(x,y,z)=(x,z,-y)
// to Three.js Ry(yaw) * Rz(-pitch) * Rx(roll) => Euler order 'YZX'.
import { makeContactShadowTexture } from './derby-pack-view.mjs';
import { OFFROAD_LIFT_M } from './offroad-armor.mjs';

const TAU = Math.PI * 2;

let _sharedKnobbyGeom = null;
let _sharedKnobbyMat = null;

function buildKnobbyTreadGeometry(T, { baseR = 0.284, lugH = 0.022, halfW = 0.112, lugCount = 22 } = {}) {
  const pos = [];
  const nrm = [];
  const pushBox = (cx, cy, cz, sx, sy, sz, rotZ, tiltY = 0) => {
    const hx = sx * 0.5, hy = sy * 0.5, hz = sz * 0.5;
    const czR = Math.cos(rotZ), szR = Math.sin(rotZ);
    const cyT = Math.cos(tiltY), syT = Math.sin(tiltY);
    const xform = (lx, ly, lz) => {
      // Optional slight chevron yaw around radial axis (Y before rotZ)
      const tx = lx * cyT + lz * syT;
      const tz = -lx * syT + lz * cyT;
      return [
        cx + tx * czR - ly * szR,
        cy + tx * szR + ly * czR,
        cz + tz,
      ];
    };
    const xformN = (nx, ny, nz) => {
      const tx = nx * cyT + nz * syT;
      const tz = -nx * syT + nz * cyT;
      return [tx * czR - ny * szR, tx * szR + ny * czR, tz];
    };
    const faces = [
      [[0, 1, 0], [[-hx, hy, -hz], [-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz]]],
      [[0, -1, 0], [[-hx, -hy, hz], [-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz]]],
      [[1, 0, 0], [[hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz], [hx, -hy, hz]]],
      [[-1, 0, 0], [[-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz], [-hx, -hy, -hz]]],
      [[0, 0, 1], [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]]],
      [[0, 0, -1], [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]]],
    ];
    for (const [fn, q] of faces) {
      const wn = xformN(fn[0], fn[1], fn[2]);
      const p0 = xform(...q[0]), p1 = xform(...q[1]), p2 = xform(...q[2]), p3 = xform(...q[3]);
      pos.push(...p0, ...p1, ...p2, ...p0, ...p2, ...p3);
      for (let k = 0; k < 6; k++) nrm.push(wn[0], wn[1], wn[2]);
    }
  };

  for (let i = 0; i < lugCount; i++) {
    const a0 = (i / lugCount) * TAU;
    const a1 = ((i + 0.5) / lugCount) * TAU;
    // Left & right staggered chunky shoulder blocks (with protruding mud-terrain side biters!)
    for (const [ang, zSide, chevron] of [
      [a0, -halfW * 0.60, 0.24],
      [a1,  halfW * 0.60, -0.24],
    ]) {
      const rMid = baseR + lugH * 0.52;
      pushBox(Math.cos(ang) * rMid, Math.sin(ang) * rMid, zSide, 0.044, lugH, 0.088, ang - Math.PI * 0.5, chevron);
      // Aggressive side-biter shoulder lug biting down onto sidewall
      const rSide = baseR - 0.012;
      const zOut = Math.sign(zSide) * (halfW + 0.008);
      pushBox(Math.cos(ang) * rSide, Math.sin(ang) * rSide, zOut, 0.036, 0.038, 0.022, ang - Math.PI * 0.5, 0);
    }
    // Center alternating mud-terrain cleat blocks
    const ac = ((i + 0.25) / lugCount) * TAU;
    const zCenter = (i % 2 === 0 ? -1 : 1) * 0.016;
    const rC = baseR + lugH * 0.48;
    pushBox(Math.cos(ac) * rC, Math.sin(ac) * rC, zCenter, 0.042, lugH * 0.92, 0.068, ac - Math.PI * 0.5, (i % 2 === 0 ? 0.18 : -0.18));
  }

  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new T.Float32BufferAttribute(nrm, 3));
  g.computeBoundingSphere();
  return g;
}

/**
 * Mounts hero Blender 5.3.0 3D off-road mud-terrain knobby tyres & deep stamped charcoal steelie rims
 * (`web/knobby-wheel.glb`, 2,772 tris/wheel — 74% lighter than stock smooth tyres + silver rims!)
 * onto all 4 spinning wheel hubs (`Spin_FL/FR/RL/RR`). Falls back to procedural lug ring in tests.
 */
export function attachOffroadKnobbyTyres(T, carRoot, knobbyWheelScene = null, { castShadow = true, stripLugs = false } = {}) {
  if (!T?.BufferGeometry || !T?.Mesh || !T?.MeshStandardMaterial || !carRoot?.traverse) return;
  const spins = new Map();
  const stockWheelMeshes = [];
  carRoot.traverse(o => {
    const pid = o.userData?.part_id || o.name || '';
    for (const c of ['FL', 'FR', 'RL', 'RR']) {
      if (pid.endsWith('Spin_' + c)) spins.set(c, o);
      if (o.isMesh && (pid.includes('Tyre_' + c + '_Rubber') || pid.includes('Rim_' + c + '_Alloy') || pid.includes('Rim_' + c + '_Lugs_and_Cap'))) {
        stockWheelMeshes.push({ mesh: o, corner: c, pid });
      }
    }
  });

  if (knobbyWheelScene?.clone) {
    // Replace smooth stock tyres + bright silver alloy rims with hero 3D knobby mud tyres + stamped steelies!
    for (const item of stockWheelMeshes) {
      item.mesh.visible = false;
      item.mesh.castShadow = false;
      item.mesh.receiveShadow = false;
      // Clear stock Tyre_* part_id so TSL contact-patch flattening binds cleanly to the new 3D knobby tyre!
      if (item.pid.includes('Tyre_')) item.mesh.userData.part_id = item.pid + '_HiddenStock';
    }
    for (const [c, spin] of spins) {
      if (spin.userData?.__hasKnobbyRing) continue;
      const wheelClone = knobbyWheelScene.clone(true);
      wheelClone.name = `Offroad_Knobby_Wheel_${c}`;
      wheelClone.userData.__dynamicCarNode = true;
      wheelClone.userData.__rivalDynamic = true;
      // Mirror Left wheels (FL/RL) via 180 deg Y rotation (preserves outward triangle winding & normals!)
      const isLeft = c === 'FL' || c === 'RL';
      if (isLeft) wheelClone.rotation.y = Math.PI;
      const toStrip = [];
      wheelClone.traverse(m => {
        if (!m.isMesh) return;
        const n = m.name || '';
        if (stripLugs && /Lug|Bolt|Nut|Hub|Cap/i.test(n)) {
          toStrip.push(m);
          return;
        }
        m.userData.__dynamicCarNode = true;
        m.userData.__rivalDynamic = true;
        m.castShadow = castShadow && (n.includes('Tyre') || n.includes('Rim'));
        m.receiveShadow = true;
        if (n.includes('Offroad_Knobby_Tyre')) {
          m.userData.part_id = `asti.asset07/Tyre_${c}_Rubber`;
        } else if (n.includes('Offroad_Steelie_Rim')) {
          m.userData.part_id = `asti.asset07/Rim_${c}_Alloy`;
        }
      });
      for (const dead of toStrip) dead.parent?.remove(dead);
      spin.add(wheelClone);
      spin.userData.__hasKnobbyRing = true;
    }
    return;
  }

  // Fallback for minimal headless unit tests without knobby-wheel.glb
  if (!_sharedKnobbyGeom) _sharedKnobbyGeom = buildKnobbyTreadGeometry(T);
  if (!_sharedKnobbyMat) {
    _sharedKnobbyMat = new T.MeshStandardMaterial({
      color: 0x2a1d14,
      roughness: 0.78,
      metalness: 0.04,
    });
  }
  for (const item of stockWheelMeshes) {
    if (item.pid.includes('Tyre_') && !item.mesh.userData.__offroadScaled) {
      item.mesh.scale.set(item.mesh.scale.x * 1.02, item.mesh.scale.y * 1.02, item.mesh.scale.z * 1.18);
      if (item.mesh.material && !Array.isArray(item.mesh.material) && item.mesh.material.color) {
        item.mesh.material.color.setHex(0x281e17);
        if (typeof item.mesh.material.roughness === 'number') item.mesh.material.roughness = 0.84;
      }
      item.mesh.userData.__offroadScaled = true;
    }
  }
  for (const [c, spin] of spins) {
    if (spin.userData?.__hasKnobbyRing) continue;
    const lugMesh = new T.Mesh(_sharedKnobbyGeom, _sharedKnobbyMat);
    lugMesh.name = `Offroad_Knobby_Tread_${c}`;
    lugMesh.userData.__dynamicCarNode = true;
    lugMesh.userData.__rivalDynamic = true;
    lugMesh.castShadow = false;
    lugMesh.receiveShadow = true;
    spin.add(lugMesh);
    spin.userData.__hasKnobbyRing = true;
  }
}

export function readPose(state) {
  const a = state.previous, b = state.current;
  if (!(a?.length >= 12) || a.length !== b?.length || !(state.alpha >= 0 && state.alpha <= 1)) {
    throw Error('Invalid pose pair');
  }
  // Never interpolate across a topology change (e.g., door mount release).
  const topoChanged = a.length >= 14 && a[13] !== b[13];
  const t = topoChanged ? 1 : state.alpha;
  const lerp = i => a[i] + (b[i] - a[i]) * t;
  const wrapLerp = i => {
    const d = b[i] - a[i];
    return a[i] + t * Math.atan2(Math.sin(d), Math.cos(d));
  };
  return {
    x: lerp(0),
    z: -lerp(1),
    heave: a.length >= 13 ? lerp(12) : 0,
    yaw: wrapLerp(2),
    speed: lerp(3),
    steer: lerp(4),
    // Wheel angles are continuous (not wrapped) in the transport contract.
    spin: [5, 6, 7, 8].map(lerp),
    roll: wrapLerp(10),
    pitch: wrapLerp(11),
    prevEuler: [a[10], a[2], -a[11]],
    currEuler: [b[10], b[2], -b[11]],
    interpT: t,
    topologyGen: a.length >= 14 ? b[13] : 0,
    topoChanged,
  };
}

export function bindVehicle(T, car, rig, {
  rearHandledByArm = false,
  TSL = null,
  knobbyWheelScene = null,
  unloadedRadiusM = 0.305,
  attachKnobby = true,
  contactShadowParent = null,
  contactShadowSize = null,
} = {}) {
  if (attachKnobby) attachOffroadKnobbyTyres(T, car, knobbyWheelScene);
  // Pass 2: Dark mud-caked undercoat on inner wheelhouse liners (eliminates bright white semicircular arches above knobby tyres!)
  const darkWheelhouseMat = new T.MeshStandardMaterial({
    color: 0x120d0a,
    roughness: 0.94,
    metalness: 0.06,
  });
  car.traverse(o => {
    if (!o.isMesh) return;
    const n = `${o.name || ''} ${o.userData?.part_id || ''}`;
    if (/Wheelhouse_|Bonnet_Liner/i.test(n)) {
      o.material = darkWheelhouseMat;
    }
  });
  const parts = new Map();
  car.traverse(o => { if (o.userData.part_id) parts.set(o.userData.part_id, o); });
  const node = name => {
    const id = 'asti.asset07/' + name;
    const o = parts.get(id);
    if (!o) throw Error('Missing part ' + id);
    return o;
  };
  const opt = name => parts.get('asti.asset07/' + name) ?? null;

  const rotorNames = [
    'Brake_Rotor_FL_Swept_Ring',
    'Brake_Rotor_FR_Swept_Ring',
    'Rear_Brake_Rotor_RL_Swept_Ring',
    'Rear_Brake_Rotor_RR_Swept_Ring',
  ];
  car.updateWorldMatrix(true, true);
  const rootInv = new T.Matrix4().copy(car.matrixWorld).invert();
  const tmpPos = new T.Vector3();
  const ends = ['FL', 'FR', 'RL', 'RR'].map((c, i) => {
    const spin = node('Spin_' + c);
    // Upright_FL/FR/RL/RR own both Spin_* and Brake_Caliper_*, so steering and translating
    // the upright keeps every brake caliper aligned with its rotor!
    const upright = opt('Upright_' + c) ?? spin;
    // Measure rest wheel height in car-root space (NOT parent-local space, because Upright_RL/RR
    // live under Rear_Trailing_Arm_RL/RR with negative local Y!).
    tmpPos.setFromMatrixPosition(upright.matrixWorld).applyMatrix4(rootInv);
    const restCarY = tmpPos.y;
    const tyre = opt('Tyre_' + c + '_Rubber');
    let tyreUniforms = null;
    if (tyre?.material && TSL && T.MeshStandardNodeMaterial) {
      const origT = tyre.material;
      const tMat = new T.MeshStandardNodeMaterial();
      if (origT.color) tMat.color.copy(origT.color);
      if (origT.map) tMat.map = origT.map;
      if (origT.normalMap) tMat.normalMap = origT.normalMap;
      if (origT.normalScale) tMat.normalScale.copy(origT.normalScale);
      if (origT.roughnessMap) tMat.roughnessMap = origT.roughnessMap;
      if (origT.bumpMap) tMat.bumpMap = origT.bumpMap;
      if (origT.bumpScale !== undefined) tMat.bumpScale = origT.bumpScale;
      tMat.roughness = origT.roughness ?? 0.85;
      tMat.metalness = origT.metalness ?? 0.02;

      const { uniform, positionLocal, positionWorld, modelWorldMatrix, modelWorldMatrixInverse, vec3, vec4, float, abs, sign, sin, cos, length, clamp, mix, smoothstep, max, select, color, texture, normalize } = TSL;
      const uRoadZ = uniform(0.0);
      const uFlattenActive = uniform(0.0);
      const uBulge = uniform(0.0);
      const uContactDefl = uniform(0.0);
      const uMudPack = uniform(0.0);
      const uMudWet = uniform(0.35);

      // Compute contact-patch flattening and physical lower-sidewall bulge strictly in live
      // world space via modelWorldMatrix/modelWorldMatrixInverse (zero 1-frame lag or scale drift).
      const wp = modelWorldMatrix.mul(vec4(positionLocal, 1.0)).xyz;
      const wheelAxisW = normalize(modelWorldMatrix.mul(vec4(0.0, 0.0, 1.0, 0.0)).xyz);
      const maxFlatM = float(Math.max(0.04, unloadedRadiusM * 0.24));
      const flatAmt = clamp(uRoadZ.sub(wp.y), 0.0, maxFlatM);
      const doFlat = uFlattenActive.greaterThan(0.5).and(wp.y.lessThan(uRoadZ));
      const radialR = length(positionLocal.xy);
      const swMask = smoothstep(0.035, 0.095, abs(positionLocal.z));
      const hAboveRoad = max(0.0, wp.y.sub(uRoadZ));
      const lowerBand = smoothstep(0.13, 0.0, hAboveRoad).mul(smoothstep(0.18, 0.24, radialR));
      const bulgeDefl = max(flatAmt, uContactDefl.mul(lowerBand));
      const bulgeWorldM = clamp(bulgeDefl.mul(0.30).mul(uBulge), 0.0, 0.018).mul(swMask);
      const flatY = select(doFlat, wp.y.add(flatAmt), wp.y);
      const targetW = vec3(wp.x, flatY, wp.z).add(wheelAxisW.mul(sign(positionLocal.z).mul(bulgeWorldM)));
      // Three updates both transforms at draw time, after steering, suspension
      // travel and any replay correction have moved the wheel into place.
      const flatLocal = modelWorldMatrixInverse.mul(vec4(targetW, 1.0)).xyz;
      tMat.positionNode = select(uFlattenActive.greaterThan(0.5), flatLocal, positionLocal);

      // Soft Tyre-to-Mud Meniscus Contact Seam + T5A Dynamic Per-Wheel Knobby Tread Mud Caking (`uMudPack`):
      // Wheel-local tread groove & shoulder caking rotates physically with the knobby wheel and sheds cleanly on tarmac!
      const mudWave = sin(positionWorld.x.mul(19.0).add(positionWorld.z.mul(17.0))).mul(0.015)
        .add(cos(positionWorld.x.mul(37.0).sub(positionWorld.z.mul(29.0))).mul(0.008));
      const hAboveMud = positionWorld.y.sub(uRoadZ.add(mudWave));
      const mudMeniscus = smoothstep(-0.006, 0.055, hAboveMud).oneMinus().mul(uFlattenActive);
      const treadBand = smoothstep(0.185, 0.275, radialR);
      const lugClump = sin(positionLocal.x.mul(36.0).add(positionLocal.y.mul(28.0)))
        .mul(cos(positionLocal.z.mul(42.0).sub(positionLocal.x.mul(19.0)))).mul(0.24).add(0.76);
      const treadCake = clamp(uMudPack.mul(treadBand).mul(lugClump).mul(1.12), 0.0, 0.94);
      const mudCover = max(mudMeniscus.mul(0.84), treadCake);
      const dryCakeCol = vec3(0.195, 0.148, 0.106); // Munsell 10YR 5/3 dusty dried brown loam crust
      const wetCakeCol = vec3(0.068, 0.044, 0.028); // Munsell 10YR 2/2 rich dark wet brown mud
      const wetFrac = clamp(uMudWet, 0.0, 1.0);
      const cakeCol = mix(dryCakeCol, wetCakeCol, wetFrac);
      const cakeRough = mix(float(0.88), float(0.32), wetFrac);
      const rawRubberCol = tMat.map ? texture(tMat.map).rgb.mul(color(tMat.color)) : color(tMat.color);
      const rawRough = tMat.roughnessMap ? texture(tMat.roughnessMap).g.mul(float(tMat.roughness)) : float(tMat.roughness);
      // Wet clean vulcanized rubber deepens in value and picks up a low-roughness wet sheen.
      const baseRubberCol = rawRubberCol.mul(mix(float(1.0), float(0.68), wetFrac));
      const baseRough = mix(rawRough, rawRough.mul(0.46), wetFrac);
      tMat.colorNode = mix(baseRubberCol, cakeCol, mudCover);
      tMat.roughnessNode = mix(baseRough, cakeRough, mudCover.mul(0.85));

      tyre.material = tMat;
      tyreUniforms = { uRoadZ, uFlattenActive, uBulge, uContactDefl, uMudPack, uMudWet };
    }
    const rotor = opt(rotorNames[i]);
    let rotorMat = null;
    if (rotor?.material?.clone) {
      rotorMat = rotor.material.clone();
      rotor.material = rotorMat;
    }
    // Capture real 3D kingpin steering axis (`Lower_Ball_B -> Strut_Head_B`) and lower wishbone
    // circular arc radius from the vehicle's `.glb` hardpoints (falls back cleanly for minimal mocks).
    let kingpin = null;
    if (i < 2 && upright.parent) {
      const ballNode = opt('Hardpoint_' + c + '_Lower_Ball_B');
      const headNode = opt('Hardpoint_' + c + '_Strut_Head_B');
      const armF = opt('Hardpoint_' + c + '_Arm_Front_B');
      const armR = opt('Hardpoint_' + c + '_Arm_Rear_B');
      if (ballNode && headNode) {
        const pInv = new T.Matrix4().copy(upright.parent.matrixWorld).invert();
        const toParent = n => new T.Vector3().setFromMatrixPosition(n.matrixWorld).applyMatrix4(pInv);
        const ballRest = toParent(ballNode);
        const headRest = toParent(headNode);
        const axis = headRest.clone().sub(ballRest);
        if (axis.lengthSq() > 1e-6) {
          axis.normalize();
          let armRadius = 0.24;
          if (armF && armR) {
            const pf = toParent(armF), pr = toParent(armR);
            const hAxis = pf.clone().sub(pr).normalize();
            const mid = pf.clone().add(pr).multiplyScalar(0.5);
            const rel = ballRest.clone().sub(mid);
            const perp = rel.addScaledVector(hAxis, -rel.dot(hAxis));
            if (perp.length() > 0.08) armRadius = perp.length();
          }
          kingpin = {
            ballRest,
            axis,
            uprightOffsetFromBall: upright.position.clone().sub(ballRest),
            armRadius,
          };
        }
      }
    }
    return {
      spin,
      upright,
      uprightRestPos: upright.position.clone(),
      uprightRestCarY: restCarY,
      uprightRestQuat: upright.quaternion.clone(),
      spinRestQuat: spin.quaternion.clone(),
      kingpin,
      tyreUniforms,
      rotorMat,
    };
  });

  const turnAxis = new T.Vector3(0, 1, 0), camberAxis = new T.Vector3(1, 0, 0), spinAxis = new T.Vector3(0, 0, -1);
  const q = new T.Quaternion(), qCamber = new T.Quaternion(), qTotal = new T.Quaternion();
  const qBuckle = new T.Quaternion(), qBucklePhase = new T.Quaternion();
  const vBall = new T.Vector3(), vOff = new T.Vector3();
  const qA = new T.Quaternion(), qB = new T.Quaternion(), eA = new T.Euler(0, 0, 0, 'YZX'), eB = new T.Euler(0, 0, 0, 'YZX');

  // Grounded 4-Wheel Tyre Contact + Deep Underbody Ambient Occlusion Shadow for the player car!
  // Keeps the player car visually planted into tarmac/dirt in diffuse rain, overcast, tree shade & low sun!
  let playerContactShadow = null;
  let playerContactMat = null;
  if (T.PlaneGeometry && T.MeshBasicMaterial && T.Mesh) {
    const cTex = makeContactShadowTexture(T);
    if (cTex) {
      // Width (car +/-Z) x Length (car +/-X) matching canvas W=256 x H=512!
      const csW = contactShadowSize?.[0] ?? 2.20;
      const csL = contactShadowSize?.[1] ?? 4.32;
      const cGeom = new T.PlaneGeometry(csW, csL);
      cGeom.rotateX(-Math.PI / 2);
      cGeom.rotateY(Math.PI / 2);
      playerContactMat = new T.MeshBasicMaterial({
        map: cTex,
        transparent: true,
        opacity: 0.90,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });
      playerContactShadow = new T.Mesh(cGeom, playerContactMat);
      playerContactShadow.name = 'PLAYER_GROUNDED_CONTACT_AO';
      playerContactShadow.position.set(0.0, 0.014, 0.0);
      playerContactShadow.renderOrder = 1;
      playerContactShadow.castShadow = false;
      playerContactShadow.receiveShadow = false;
      playerContactShadow.userData.noCastShadow = true;
      const shadowHost = contactShadowParent ?? (typeof car?.add === 'function' ? car : rig);
      shadowHost.add(playerContactShadow);
    }
  }

  const applyFn = state => {
    const p = readPose(state);
    rig.position.set(p.x, p.heave, p.z);
    // Exact C * Rz(yaw) * Ry(pitch) * Rx(roll) * C^-1 = Ry(yaw) * Rz(-pitch) * Rx(roll),
    // interpolated by quaternion slerp so rollovers never wrap across +-180 deg.
    eA.set(p.prevEuler[0], p.prevEuler[1], p.prevEuler[2], 'YZX');
    eB.set(p.currEuler[0], p.currEuler[1], p.currEuler[2], 'YZX');
    qA.setFromEuler(eA);
    qB.setFromEuler(eB);
    rig.quaternion.copy(qA).slerp(qB, p.interpT);

    const corners = state.corners;
    const cStride = state.cornerStride || 8;
    ends.forEach((end, i) => {
      const wheelYaw = i < 2 ? (state.impact?.[i] ?? p.steer) : (state.impact?.[i + 4] ?? 0);
      // Visible structural camber tilt on all 4 corners (front McPherson strut-tower bends +
      // tie-rod plastic set, and rear trailing-arm pickup bend / chassis twist).
      const sideSign = i % 2 === 0 ? 1 : -1;
      const frontTieSet = i < 2 ? (state.impact?.[i + 2] ?? 0) : 0;
      const baseCorner = i * cStride;
      const structCamber = (corners && cStride >= 11 && corners.length >= baseCorner + 11)
        ? (-sideSign * corners[baseCorner + 10])
        : 0;
      const bentCamber = i < 2
        ? Math.max(-0.40, Math.min(0.36, structCamber + sideSign * Math.abs(frontTieSet) * 3.8))
        : Math.max(-0.22, Math.min(0.22, structCamber));
      // Spin Spin_* purely around wheel axle — and if the alloy rim is buckled, apply the exact
      // bent-rim tilt at its strike phase so rim + tyre visibly wobble in 3D at true wheel RPM!
      const wrappedSpin = ((p.spin[i] % TAU) + TAU) % TAU;
      end.spin.quaternion.copy(end.spinRestQuat);
      end.spin.quaternion.multiply(q.setFromAxisAngle(spinAxis, wrappedSpin));
      if (corners && cStride >= 16 && corners.length >= (i + 1) * cStride) {
        const buckleRad = corners[i * cStride + 14];
        if (buckleRad > 1e-4) {
          const bucklePhase = corners[i * cStride + 15];
          end.spin.quaternion.multiply(qBucklePhase.setFromAxisAngle(spinAxis, -bucklePhase));
          end.spin.quaternion.multiply(qBuckle.setFromAxisAngle(camberAxis, buckleRad));
          end.spin.quaternion.multiply(qBucklePhase.setFromAxisAngle(spinAxis, bucklePhase));
        }
      }

      let vertOffset = 0;
      let structDx = 0, structDy = 0, structDz = 0;
      if (corners && corners.length >= (i + 1) * cStride) {
        const base = i * cStride;
        const jounce = corners[base];
        const loadedR = corners[base + 1];
        const glowR = corners[base + 5], glowG = corners[base + 6], glowB = corners[base + 7];
        const roadZ = cStride >= 9 ? corners[base + 8] : 0.0;
        const beadSeated = cStride >= 10 ? corners[base + 9] : 1.0;

        // Place wheel hub at true simulated height (continuous, zero double-sag, zero sinking/clipping!)
        // AND couple front hub X/Z displacement directly to the bent front subframe & strut tower.
        const onRoad = loadedR < (unloadedRadiusM - 0.0005);
        const contactBlend = Math.max(0, Math.min(1, (unloadedRadiusM - loadedR) / 0.004));
        const rideSeat = -(end.uprightRestCarY - loadedR) * contactBlend;
        vertOffset = (i >= 2 && rearHandledByArm) ? 0 : (jounce - OFFROAD_LIFT_M + rideSeat);
        const cn = state.chassisNodes;
        const cnS = state.chassisNodeStride || 6;
        if (i < 2 && cn && cn.length >= 10 * cnS) {
          const subIdx = i === 0 ? 6 : 7;
          const towIdx = i === 0 ? 8 : 9;
          const sb = subIdx * cnS, tb = towIdx * cnS;
          // Exact 1:1 match with Rust `Vehicle::corner_hub_shift_body` (72% lower-arm subframe, 28% upper strut tower).
          const bx = 0.72 * cn[sb + 3] + 0.28 * cn[tb + 3];
          const by = 0.72 * cn[sb + 4] + 0.28 * cn[tb + 4];
          const bz = 0.50 * cn[sb + 5] + 0.50 * cn[tb + 5];
          structDx = Math.max(-0.28, Math.min(0.16, bx));
          structDy = Math.max(-0.14, Math.min(0.14, bz));
          structDz = Math.max(-0.22, Math.min(0.22, -by));
        }

        // World-space road-plane contact patch flattening & sidewall bulge (+6 mm flush seat into tarmac micro-relief!).
        // Plus T5A per-wheel mud-caking shader uniforms driven directly by Rust 64-float `softTerrain[54..58]` & `[63]`!
        if (end.tyreUniforms) {
          end.tyreUniforms.uRoadZ.value = roadZ + 0.006;
          end.tyreUniforms.uFlattenActive.value = onRoad ? 1.0 : 0.0;
          end.tyreUniforms.uBulge.value = onRoad && beadSeated > 0.5 ? 1.0 : 0.0;
          end.tyreUniforms.uContactDefl.value = onRoad ? Math.max(0.0, unloadedRadiusM - loadedR) : 0.0;
          const stArr = state.softTerrain;
          if (stArr && stArr.length >= 64) {
            end.tyreUniforms.uMudPack.value = Math.max(0.0, Math.min(1.0, stArr[54 + i] || 0));
            end.tyreUniforms.uMudWet.value = Math.max(0.0, Math.min(1.0, stArr[63] ?? 0.35));
          }
        }
        // Physical cast-iron brake rotor HDR thermal radiance above 798 K Draper point (blooms under heavy braking!).
        if (end.rotorMat?.emissive) {
          end.rotorMat.emissive.setRGB(glowR, glowG, glowB);
          end.rotorMat.emissiveIntensity = glowR > 0.01 ? 3.4 : 1.0;
        }
      }

      if (end.kingpin) {
        // Real MacPherson kinematics: lower ball joint travels on the exact circular arc of the
        // bolted lower wishbone, and Upright_* steers around the true 3D kingpin axis
        // (`Lower_Ball_B -> Strut_Head_B`) matching Rust `rail.rs` 1:1!
        const kp = end.kingpin;
        const r = kp.armRadius;
        const clampedV = Math.max(-r * 0.85, Math.min(r * 0.85, vertOffset));
        const arcInward = r - Math.sqrt(Math.max(1e-4, r * r - clampedV * clampedV));
        vBall.set(
          kp.ballRest.x + structDx,
          kp.ballRest.y + vertOffset + structDy,
          kp.ballRest.z + sideSign * arcInward + structDz,
        );
        qTotal.setFromAxisAngle(kp.axis, wheelYaw);
        if (Math.abs(bentCamber) > 1e-4) {
          qCamber.setFromAxisAngle(camberAxis, bentCamber);
          qTotal.multiply(qCamber);
        }
        vOff.copy(kp.uprightOffsetFromBall).applyQuaternion(qTotal);
        end.upright.position.copy(vBall).add(vOff);
        end.upright.quaternion.copy(qTotal).multiply(end.uprightRestQuat);
      } else {
        end.upright.quaternion.copy(end.uprightRestQuat);
        if (wheelYaw !== 0) end.upright.quaternion.multiply(q.setFromAxisAngle(turnAxis, wheelYaw));
        if (Math.abs(bentCamber) > 1e-4) end.upright.quaternion.multiply(q.setFromAxisAngle(camberAxis, bentCamber));
        if (corners && corners.length >= (i + 1) * cStride) {
          end.upright.position.set(
            end.uprightRestPos.x + structDx,
            end.uprightRestPos.y + vertOffset + structDy,
            end.uprightRestPos.z + structDz,
          );
        }
      }
    });

    // Keep player 4-wheel contact AO shadow glued strictly to the live road height & fade smoothly if airborne!
    if (playerContactShadow && playerContactMat && corners && cStride >= 9 && corners.length >= 4 * cStride) {
      const avgRoadZ = 0.25 * (corners[8] + corners[cStride + 8] + corners[2 * cStride + 8] + corners[3 * cStride + 8]);
      const localRoadY = (avgRoadZ - p.heave) + 0.014;
      const airGap = Math.max(0, p.heave - avgRoadZ);
      playerContactShadow.position.y = Math.max(-0.55, Math.min(0.18, localRoadY));
      // Fade & widen shadow softly when cresting ramps/airborne; crisp & tight when tyres are on tarmac!
      const groundTight = Math.max(0, 1.0 - airGap / 1.45);
      playerContactMat.opacity = 0.90 * groundTight * groundTight;
      const spread = 1.0 + airGap * 0.22;
      playerContactShadow.scale.set(spread, 1.0, spread);
    }
    return p;
  };
  applyFn.setRoadPlaneY = (y) => {
    ends.forEach((end) => {
      if (end.tyreUniforms) end.tyreUniforms.uRoadZ.value = y;
    });
  };
  applyFn.applyShowroomStand = () => {
    ends.forEach((end) => {
      end.upright.position.copy(end.uprightRestPos);
      end.upright.quaternion.copy(end.uprightRestQuat);
      if (end.tyreUniforms) {
        end.tyreUniforms.uFlattenActive.value = 0.0;
        end.tyreUniforms.uBulge.value = 0.0;
        end.tyreUniforms.uContactDefl.value = 0.0;
        end.tyreUniforms.uMudPack.value = 0.08;
      }
      if (end.rotorMat?.emissive) end.rotorMat.emissive.setRGB(0, 0, 0);
    });
    if (playerContactShadow && playerContactMat) {
      playerContactShadow.position.y = 0.012;
      playerContactShadow.scale.set(1.0, 1.0, 1.0);
      playerContactMat.opacity = 0.88;
    }
  };
  return applyFn;
}
