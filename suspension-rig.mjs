// Generic, descriptor-driven 3D mechanical suspension & fastener rig.
// Every linkage obeys its exact bolted/welded mechanical DOFs:
//   - Lower A-arms: strict 1-DOF bolted hinge around coaxial subframe bushings `(Arm_Front -> Arm_Rear)`
//   - MacPherson struts & rear dampers: rigid lower steel damper tube + axial sliding chrome piston/upper mount
//     + coil spring compressing strictly between lower and upper seats (ZERO rubber-stretching!)
//   - CV half-shafts: anchored to non-spinning Upright hub centerline & live Front_Differential flange;
//     0.0 mm gap while bolted, transitioning to damped gravity pendulum ONLY when sheared/unbolted!
//   - Tie rods & ARB drop links: point-to-point bolted constraints with zero free wobble.

import { ASTI_89_SPEC } from './vehicle-spec.mjs';
import { DEFAULT_SOLID_HULL_BOXES, deflectLocalParticleFromHull, extractCabinOpenings } from './tyre-fx.mjs';
import { OFFROAD_LIFT_M } from './offroad-armor.mjs';

export function bindSuspensionAndPowertrain(T, car, worldScene, spec = ASTI_89_SPEC) {
  const parts = new Map();
  car.traverse(o => { if (o.userData?.part_id) parts.set(o.userData.part_id, o); });
  const opt = id => (id ? (parts.get(id) ?? null) : null);

  car.updateMatrixWorld(true);
  const restCarInv = new T.Matrix4().copy(car.matrixWorld).invert();
  const restCarQuatInv = new T.Quaternion();
  const _tmpPos = new T.Vector3();
  const _tmpScale = new T.Vector3();
  car.matrixWorld.decompose(_tmpPos, restCarQuatInv, _tmpScale);
  restCarQuatInv.invert();

  function posInRestCar(node) {
    if (!node) return null;
    return new T.Vector3().setFromMatrixPosition(node.matrixWorld).applyMatrix4(restCarInv);
  }

  function posInRestNode(targetNode, frameNode) {
    if (!targetNode || !frameNode) return null;
    const inv = new T.Matrix4().copy(frameNode.matrixWorld).invert();
    return new T.Vector3().setFromMatrixPosition(targetNode.matrixWorld).applyMatrix4(inv);
  }

  function capture(node) {
    if (!node) return null;
    const restPosCar = posInRestCar(node);
    const wq = new T.Quaternion();
    node.getWorldQuaternion(wq);
    const restQuatCar = restCarQuatInv.clone().multiply(wq);
    return {
      node,
      restPos: node.position.clone(),
      restQuat: node.quaternion.clone(),
      restScale: node.scale.clone(),
      restPosCar,
      restQuatCar,
    };
  }

  /** Capture a generic 2-point linkage spanning `restPinA -> restPinB` in car-root space. */
  function captureLink(node, restPinA, restPinB) {
    const base = capture(node);
    if (!base || !restPinA || !restPinB) return base;
    const restVec = restPinB.clone().sub(restPinA);
    const restLen = restVec.length();
    if (restLen < 1e-4) return base;
    const restDir = restVec.clone().divideScalar(restLen);
    const restOffsetFromA = base.restPosCar.clone().sub(restPinA);
    const localDir = restDir.clone().applyQuaternion(base.restQuatCar.clone().invert()).normalize();
    const ax = Math.abs(localDir.x), ay = Math.abs(localDir.y), az = Math.abs(localDir.z);
    const stretchAxis = ay >= ax && ay >= az ? 1 : (ax >= az ? 0 : 2);
    return {
      ...base,
      restPinA: restPinA.clone(),
      restPinB: restPinB.clone(),
      restDir,
      restLocalDir: localDir,
      restLen,
      restOffsetFromA,
      stretchAxis,
    };
  }

  /**
   * Capture a strict 1-DOF bolted hinge wishbone (`Lower_Arm_FL/FR`) anchored by two coaxial
   * subframe bolts (`restFront`, `restRear`) and carrying an outer ball joint (`restBall`).
   */
  function captureHingeArm(node, restFront, restRear, restBall) {
    const base = capture(node);
    if (!base || !restFront || !restRear || !restBall) return base;
    const hingeVec = restFront.clone().sub(restRear);
    const hingeLen = hingeVec.length();
    if (hingeLen < 1e-4) return base;
    const restAxis = hingeVec.clone().divideScalar(hingeLen);
    const restMid = restFront.clone().add(restRear).multiplyScalar(0.5);
    const toBall = restBall.clone().sub(restMid);
    const proj = toBall.dot(restAxis);
    const restPerp = toBall.clone().addScaledVector(restAxis, -proj);
    const restPerpLen = restPerp.length();
    if (restPerpLen < 1e-4) return base;
    restPerp.divideScalar(restPerpLen);
    return {
      ...base,
      restMid,
      restAxis,
      restPerp,
      restOffsetFromMid: base.restPosCar.clone().sub(restMid),
    };
  }

  const rackBar = capture(opt(spec.steeringRackBar));
  const arbBarObj = capture(opt(spec.frontArb?.bar));
  const arbBushL = posInRestCar(opt(spec.frontArb?.bushLeft));
  const arbBushR = posInRestCar(opt(spec.frontArb?.bushRight));
  const arbPivotCar = (arbBushL && arbBushR) ? arbBushL.clone().add(arbBushR).multiplyScalar(0.5) : null;
  const arbOffsetFromPivot = (arbBarObj && arbPivotCar) ? arbBarObj.restPosCar.clone().sub(arbPivotCar) : null;
  const arbLeverM = spec.frontArb?.armLeverM ?? 0.096;
  const engineObj = capture(opt(spec.powertrain?.engine));
  const gearboxObj = capture(opt(spec.powertrain?.gearbox));
  const diffObj = capture(opt(spec.powertrain?.differential));
  const coolingObj = opt(spec.powertrain?.coolingPack);
  const exhaustMidObj = capture(car.getObjectByName('Exhaust_Mid_Assembly'));
  const exhaustRearObj = capture(car.getObjectByName('Exhaust_Rear_Assembly'));

  const frontCorners = (spec.frontCorners ?? []).map(fc => {
    const hp = fc.hardpoints ?? {};
    const uprightNode = opt(fc.upright);
    const diffOutNode = opt(hp.diffOut);
    const outerCvNode = opt(hp.outerCv);
    // Capture outer CV hub center in NON-SPINNING Upright frame so wheel spin causes 0.0 mm CV wobble!
    const outerCvInUpright = posInRestNode(outerCvNode, uprightNode);
    const armFrontPos = posInRestCar(opt(hp.armFront));
    const armRearPos = posInRestCar(opt(hp.armRear));
    const lowerBallNode = opt(hp.lowerBall);
    const strutFootNode = opt(hp.strutFoot);
    const strutHeadPos = posInRestCar(opt(hp.strutHead));
    const tieInnerPos = posInRestCar(opt(hp.tieInner));
    const tieOuterNode = opt(hp.tieOuter);
    const arbBarNode = opt(hp.arbBar);
    const arbBarPos = posInRestCar(arbBarNode);
    const arbStrutNode = opt(hp.arbStrut);

    const strutSlidingUpper = (fc.strutSlidingUpper ?? [])
      .map(id => capture(opt(id)))
      .filter(Boolean);

    return {
      ...fc,
      uprightNode,
      diffOutNode,
      outerCvInUpright,
      armFrontPos,
      armRearPos,
      lowerBallNode,
      strutFootNode,
      strutHeadPos,
      tieInnerPos,
      tieOuterNode,
      arbBarNode,
      arbBarPos,
      arbStrutNode,
      lowerArmObj: captureHingeArm(opt(fc.lowerArm), armFrontPos, armRearPos, posInRestCar(lowerBallNode)),
      strutObj: captureLink(opt(fc.strut), posInRestCar(strutFootNode), strutHeadPos),
      strutCoilObj: capture(opt(fc.strutCoil)),
      strutSlidingUpper,
      strutCoilYRange: fc.strutCoilYRange ?? [0.20, 0.365],
      tieRodObj: captureLink(opt(fc.tieRod), tieInnerPos, posInRestCar(tieOuterNode)),
      halfshaftObj: captureLink(opt(fc.halfshaft), posInRestCar(diffOutNode), posInRestCar(outerCvNode)),
      // Anchor ARB drop link at its strut ball-joint (`arbStrut`) so the strut end stays 0.0 mm locked
      // while the lower end meets the rotating Front_Antiroll_Bar arm!
      arbLinkObj: captureLink(opt(fc.arbDropLink), posInRestCar(arbStrutNode), arbBarPos),
      // Gravity pendulum state ONLY active once CV shaft or ARB link is physically sheared/unbolted!
      cvDroopRad: 0,
      cvDroopVel: 0,
      arbDroopRad: 0,
      arbDroopVel: 0,
    };
  });

  const rearCorners = (spec.rearCorners ?? []).map(rc => {
    const hp = rc.hardpoints ?? {};
    const trailingArmNode = opt(rc.trailingArm);
    const damperFootNode = opt(hp.damperFoot);
    const damperHeadPos = posInRestCar(opt(hp.damperHead));
    const springLowerNode = opt(hp.springLower);
    const springLowerPosCar = posInRestCar(springLowerNode);
    const springUpperPos = posInRestCar(opt(hp.springUpper));
    const springLowerInArm = posInRestNode(springLowerNode, trailingArmNode);
    const damperSlidingUpper = (rc.damperSlidingUpper ?? [])
      .map(id => capture(opt(id)))
      .filter(Boolean);

    return {
      ...rc,
      damperFootNode,
      damperHeadPos,
      springLowerInArm,
      springUpperPos,
      damperSlidingUpper,
      trailingArmObj: capture(trailingArmNode),
      springObj: captureLink(opt(rc.spring), springLowerPosCar, springUpperPos),
      damperObj: captureLink(opt(rc.damper), posInRestCar(damperFootNode), damperHeadPos),
    };
  });

  // Radiator steam is rendered exclusively by the unified WebGPU volumetric vapor system
  // (`web/destruction-vfx-gpu.mjs`), avoiding duplicate legacy circular 2D sprite puffs.
  const puffs = [];
  let steamGroup = null;
  let steamTex = null;
  let lastMs = 0;

  // Reusable scratch math objects (zero per-frame GC allocations)
  const axisX = new T.Vector3(1, 0, 0);
  const axisY = new T.Vector3(0, 1, 0);
  const axisZ = new T.Vector3(0, 0, 1);
  const qTmp = new T.Quaternion();
  const qTmp2 = new T.Quaternion();
  const qDelta = new T.Quaternion();
  const qHinge = new T.Quaternion();
  const qTargetCar = new T.Quaternion();
  const qParentCar = new T.Quaternion();
  const vLiveA = new T.Vector3();
  const vLiveB = new T.Vector3();
  const vSpan = new T.Vector3();
  const vDir = new T.Vector3();
  const vOff = new T.Vector3();
  const vNodeCar = new T.Vector3();
  const vAux1 = new T.Vector3();
  const vAux2 = new T.Vector3();
  const vHingeAxis = new T.Vector3();
  const vPerp0 = new T.Vector3();
  const vPerp1 = new T.Vector3();
  const vCross = new T.Vector3();
  const mCarInv = new T.Matrix4();
  const mParentCar = new T.Matrix4();
  const mParentInv = new T.Matrix4();
  const vDummyP = new T.Vector3();
  const vDummyS = new T.Vector3();

  function livePosInCar(node, out) {
    if (!node) return false;
    node.updateWorldMatrix(true, false);
    out.setFromMatrixPosition(node.matrixWorld).applyMatrix4(mCarInv);
    return true;
  }

  function applyCarTransformToNode(node, posCar, quatCar) {
    node.parent.updateWorldMatrix(true, false);
    mParentCar.copy(mCarInv).multiply(node.parent.matrixWorld);
    mParentInv.copy(mParentCar).invert();
    mParentCar.decompose(vDummyP, qParentCar, vDummyS);
    node.position.copy(posCar).applyMatrix4(mParentInv);
    node.quaternion.copy(qParentCar).invert().multiply(quatCar);
  }

  /** Exact smoothstep-blended 52-node chassis displacement matching the GPU deform shader 1:1. */
  function addChassisDeformCar(restCarPos, cn, cnStride, out) {
    out.copy(restCarPos);
    if (!cn || cnStride < 6) return out;
    const count = Math.floor(cn.length / cnStride);
    const bx = restCarPos.x;
    const by = -restCarPos.z;
    const bz = restCarPos.y;
    const FRAME_R = 0.46;
    const FRAME_R2 = FRAME_R * FRAME_R;
    const INV_R = 1.0 / FRAME_R;
    let fx = 0, fy = 0, fz = 0, wSum = 0;
    for (let i = 0; i < count; i++) {
      const b = i * cnStride;
      const dx = bx - cn[b];
      const dy = by - cn[b + 1];
      const dz = bz - cn[b + 2];
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= FRAME_R2) continue;
      const d = Math.sqrt(d2);
      const u = 1.0 - d * INV_R;
      const w = u * u * (3.0 - 2.0 * u);
      fx += cn[b + 3] * w;
      fy += cn[b + 4] * w;
      fz += cn[b + 5] * w;
      wSum += w;
    }
    if (wSum > 1.0) {
      const inv = 1.0 / wSum;
      fx *= inv; fy *= inv; fz *= inv;
    }
    out.x += fx;
    out.y += fz;
    out.z -= fy;
    return out;
  }

  /**
   * Solve a rigid or elastic 2-point linkage (`pinA -> pinB`) in car-root space.
   * Returns `liveLen - restLen` (axial stroke delta) so telescoping piston/spring children can
   * slide mechanically without rubber-stretching rigid steel tubes!
   */
  function solveTwoPointLink(link, pinACar, pinBCar, stretchWhole = false) {
    if (!link?.node || !link.restDir || !link.node.parent) return 0;
    vSpan.copy(pinBCar).sub(pinACar);
    const liveLen = vSpan.length();
    if (liveLen < 1e-4) return 0;
    vDir.copy(vSpan).divideScalar(liveLen);

    qDelta.setFromUnitVectors(link.restDir, vDir);
    qTargetCar.copy(qDelta).multiply(link.restQuatCar);

    const ratio = stretchWhole ? Math.max(0.48, Math.min(1.40, liveLen / link.restLen)) : 1.0;
    vOff.copy(link.restOffsetFromA).applyQuaternion(qDelta);
    if (stretchWhole) {
      const proj = vOff.dot(vDir);
      vOff.addScaledVector(vDir, proj * (ratio - 1.0));
    }
    vNodeCar.copy(pinACar).add(vOff);

    applyCarTransformToNode(link.node, vNodeCar, qTargetCar);
    if (stretchWhole) {
      link.node.scale.set(
        link.restScale.x * (link.stretchAxis === 0 ? ratio : 1.0),
        link.restScale.y * (link.stretchAxis === 1 ? ratio : 1.0),
        link.restScale.z * (link.stretchAxis === 2 ? ratio : 1.0),
      );
    } else {
      link.node.scale.copy(link.restScale);
    }
    link.node.updateMatrixWorld(true);
    return liveLen - link.restLen;
  }

  /**
   * Solve a strict 1-DOF bolted hinge wishbone (`Lower_Arm_FL/FR`):
   * Locks BOTH front & rear subframe bushing bolts (`liveFront`, `liveRear`) to their chassis
   * brackets and rotates STRICTLY around their coaxial bolt hinge axis to meet `liveBall`!
   * Eliminates all bushing wobble & free bounce!
   */
  function solveHingeArm(arm, liveFront, liveRear, liveBall) {
    if (!arm?.node || !arm.restAxis || !arm.node.parent) return;
    vHingeAxis.copy(liveFront).sub(liveRear);
    const axisLen = vHingeAxis.length();
    if (axisLen < 1e-4) return;
    vHingeAxis.divideScalar(axisLen);

    // 1. Align the wishbone's bolted hinge line to the live subframe bolt line
    qDelta.setFromUnitVectors(arm.restAxis, vHingeAxis);
    vPerp0.copy(arm.restPerp).applyQuaternion(qDelta);

    // 2. Project live outer ball joint perpendicular to the hinge line -> exact 1-DOF swing angle
    vNodeCar.copy(liveFront).add(liveRear).multiplyScalar(0.5);
    vSpan.copy(liveBall).sub(vNodeCar);
    vPerp1.copy(vSpan).addScaledVector(vHingeAxis, -vSpan.dot(vHingeAxis));
    const p1Len = vPerp1.length();
    if (p1Len > 1e-4) {
      vPerp1.divideScalar(p1Len);
      vCross.crossVectors(vPerp0, vPerp1);
      const sinA = vCross.dot(vHingeAxis);
      const cosA = Math.max(-1, Math.min(1, vPerp0.dot(vPerp1)));
      const swingRad = Math.atan2(sinA, cosA);
      qHinge.setFromAxisAngle(vHingeAxis, swingRad);
      qDelta.premultiply(qHinge);
    }

    qTargetCar.copy(qDelta).multiply(arm.restQuatCar);
    vOff.copy(arm.restOffsetFromMid).applyQuaternion(qDelta);
    vNodeCar.add(vOff);

    applyCarTransformToNode(arm.node, vNodeCar, qTargetCar);
    arm.node.scale.copy(arm.restScale);
    arm.node.updateMatrixWorld(true);
  }

  /**
   * Slide the upper piston/mount assembly rigidly along the strut/damper local axis by `deltaL`
   * while keeping the lower steel damper body 100% rigid (scale = 1)!
   */
  function slideUpperAssembly(link, slidingParts, deltaL) {
    const clamped = Math.max(-0.22, Math.min(0.24, deltaL));
    const ax = link.restLocalDir;
    for (const part of slidingParts) {
      part.node.position.set(
        part.restPos.x + ax.x * clamped,
        part.restPos.y + ax.y * clamped,
        part.restPos.z + ax.z * clamped,
      );
      part.node.scale.copy(part.restScale);
    }
  }

  function clearSteam() {}

  function stepSteam(_intensity, nowMs) {
    const dt = lastMs > 0 ? Math.min(0.05, Math.max(0.0, (nowMs - lastMs) * 0.001)) : 0.016;
    lastMs = nowMs;
    return dt;
  }

  return {
    hasRearTrailingArms: rearCorners.some(rc => !!rc.trailingArmObj),
    auditJointGapsMm() {
      car.updateMatrixWorld(true);
      const pairs = [
        ['FL_Diff_CV', 'asti.asset07/Hardpoint_FL_Diff_Output_A', 'asti.asset07/Hardpoint_FL_Diff_Output_B'],
        ['FL_Outer_CV', 'asti.asset07/Hardpoint_FL_Outer_CV_A', 'asti.asset07/Hardpoint_FL_Outer_CV_B'],
        ['FL_Lower_Ball', 'asti.asset07/Hardpoint_FL_Lower_Ball_A', 'asti.asset07/Hardpoint_FL_Lower_Ball_B'],
        ['FL_Strut_Foot', 'asti.asset07/Hardpoint_FL_Strut_Foot_A', 'asti.asset07/Hardpoint_FL_Strut_Foot_B'],
        ['FL_Tie_Outer', 'asti.asset07/Hardpoint_FL_Tie_Outer_A', 'asti.asset07/Hardpoint_FL_Tie_Outer_B'],
        ['FL_ARB_Strut', 'asti.asset07/Hardpoint_FL_Drop_Link_Strut_A', 'asti.asset07/Hardpoint_FL_Drop_Link_Strut_B'],
        ['FR_Diff_CV', 'asti.asset07/Hardpoint_FR_Diff_Output_A', 'asti.asset07/Hardpoint_FR_Diff_Output_B'],
        ['FR_Outer_CV', 'asti.asset07/Hardpoint_FR_Outer_CV_A', 'asti.asset07/Hardpoint_FR_Outer_CV_B'],
        ['FR_Lower_Ball', 'asti.asset07/Hardpoint_FR_Lower_Ball_A', 'asti.asset07/Hardpoint_FR_Lower_Ball_B'],
        ['FR_Strut_Foot', 'asti.asset07/Hardpoint_FR_Strut_Foot_A', 'asti.asset07/Hardpoint_FR_Strut_Foot_B'],
        ['FR_Tie_Outer', 'asti.asset07/Hardpoint_FR_Tie_Outer_A', 'asti.asset07/Hardpoint_FR_Tie_Outer_B'],
        ['RL_Damper_Foot', 'asti.asset07/Hardpoint_07_RL_Damper_Foot_A', 'asti.asset07/Hardpoint_07_RL_Damper_Foot_B'],
        ['RR_Damper_Foot', 'asti.asset07/Hardpoint_07_RR_Damper_Foot_A', 'asti.asset07/Hardpoint_07_RR_Damper_Foot_B'],
      ];
      const out = {};
      const pa = new T.Vector3(), pb = new T.Vector3();
      for (const [label, idA, idB] of pairs) {
        const a = opt(idA), b = opt(idB);
        if (!a || !b) continue;
        pa.setFromMatrixPosition(a.matrixWorld);
        pb.setFromMatrixPosition(b.matrixWorld);
        out[label] = +(pa.distanceTo(pb) * 1000).toFixed(2);
      }
      return out;
    },
    apply(state, nowMs = performance.now()) {
      const corners = state.corners;
      const cStride = state.cornerStride || 10;
      const mech = state.mechanical;
      const mountShift = mech ? mech[3] : 0;
      const steam = mech ? mech[4] : 0;
      const shaftMask = mech ? (mech[5] | 0) : 15;
      const arbMask = mech ? (mech[7] | 0) : 3;
      const rackM = state.rackTravelM ?? 0;

      if ((state.tick ?? 0) === 0 && (!mech || mech[0] === 0)) {
        clearSteam();
        for (const fc of frontCorners) {
          fc.cvDroopRad = 0; fc.cvDroopVel = 0;
          fc.arbDroopRad = 0; fc.arbDroopVel = 0;
        }
      }

      const spd = state.current?.[3] ?? 0;
      const yaw = state.current?.[2] ?? 0;
      const dt = stepSteam(steam, nowMs, { x: Math.cos(yaw) * spd, y: 0, z: -Math.sin(yaw) * spd }, state);

      const cn = state.chassisNodes;
      const cnStride = state.chassisNodeStride || 6;
      const frontArbOk = (arbMask & 1) !== 0;
      const readNodeDisp = idx => {
        if (idx === undefined || !cn || cn.length < (idx + 1) * cnStride) return [0, 0, 0];
        const nb = idx * cnStride;
        return [cn[nb + 3], cn[nb + 4], cn[nb + 5]];
      };

      const flSub = readNodeDisp(frontCorners[0]?.chassisSubframeNode ?? 6);
      const frSub = readNodeDisp(frontCorners[1]?.chassisSubframeNode ?? 7);
      const subAvgX = 0.5 * (flSub[0] + frSub[0]);
      const subAvgY = 0.5 * (flSub[1] + frSub[1]);
      const subAvgZ = 0.5 * (flSub[2] + frSub[2]);

      // 1. Move powertrain (Engine + Transaxle Gearbox + Front Differential) rigidly together as one
      //    bolted assembly anchored on its 3 powertrain mounts!
      const subYawTwist = Math.max(-0.24, Math.min(0.24, (flSub[0] - frSub[0]) * 1.15));
      const engShiftX = Math.max(-0.24, Math.min(0.08, -mountShift * 0.085 + subAvgX * 0.72));
      const engShiftY = Math.max(-0.10, Math.min(0.08, -mountShift * 0.036 + subAvgZ * 0.55));
      const engShiftZ = Math.max(-0.14, Math.min(0.14, -subAvgY * 0.72));

      for (const ptObj of [engineObj, gearboxObj, diffObj]) {
        if (!ptObj) continue;
        ptObj.node.position.set(
          ptObj.restPos.x + engShiftX,
          ptObj.restPos.y + engShiftY,
          ptObj.restPos.z + engShiftZ,
        );
        ptObj.node.quaternion
          .copy(ptObj.restQuat)
          .multiply(qTmp.setFromAxisAngle(axisZ, mountShift * 0.16 - subAvgX * 0.45))
          .multiply(qTmp2.setFromAxisAngle(axisY, subYawTwist));
        if (ptObj === engineObj) {
          ptObj.node.quaternion.multiply(qTmp.setFromAxisAngle(axisX, mountShift * 0.09 + subAvgY * 0.4));
        }
      }

      // 2. Steering rack bar translates with bent front subframe + steering rack travel.
      const rackDx = Math.max(-0.22, Math.min(0.12, subAvgX));
      const rackDy = Math.max(-0.10, Math.min(0.10, subAvgZ));
      const rackDz = -rackM - Math.max(-0.14, Math.min(0.14, subAvgY));
      if (rackBar) {
        rackBar.node.position.set(
          rackBar.restPos.x + rackDx,
          rackBar.restPos.y + rackDy,
          rackBar.restPos.z + rackDz,
        );
      }

      // 2a. Modular rear-exit exhaust: droops smoothly from its bolted front flange / rear slip-joint
      //     when EPDM rubber hangers tear, and detaches cleanly on severe rear-end smashes!
      const exhaustMask = mech && mech.length >= 9 ? (mech[8] | 0) : 15;
      const exhaustDroop = mech && mech.length >= 10 ? mech[9] : 0;
      const exhaustRearAttached = (exhaustMask & 8) !== 0;
      const exhaustMidOk = (exhaustMask & 2) !== 0;
      if (exhaustMidObj) {
        const midSag = exhaustMidOk ? 0 : Math.min(0.085, exhaustDroop * 0.35 + 0.03);
        exhaustMidObj.node.position.set(
          exhaustMidObj.restPos.x + engShiftX * 0.55,
          exhaustMidObj.restPos.y + engShiftY * 0.45,
          exhaustMidObj.restPos.z + engShiftZ * 0.45,
        );
        exhaustMidObj.node.quaternion
          .copy(exhaustMidObj.restQuat)
          .multiply(qTmp.setFromAxisAngle(axisZ, midSag));
      }
      if (exhaustRearObj) {
        exhaustRearObj.node.visible = exhaustRearAttached;
        if (exhaustRearAttached) {
          exhaustRearObj.node.position.copy(exhaustRearObj.restPos);
          exhaustRearObj.node.quaternion
            .copy(exhaustRearObj.restQuat)
            .multiply(qTmp.setFromAxisAngle(axisZ, exhaustDroop));
        }
      }

      // Update full parent-to-car world chain so `mCarInv` is always on the current frame's rig pose!
      car.updateWorldMatrix(true, false);
      mCarInv.copy(car.matrixWorld).invert();

      // 2b. Pivot Front_Antiroll_Bar around its bolted subframe bushing axis (`arbPivotCar`) to
      //     follow average front wheel vertical jounce (matching a real torsion sway bar!).
      if (arbBarObj && arbPivotCar && arbOffsetFromPivot && corners && corners.length >= 2 * cStride) {
        const jAvg = 0.5 * (corners[0] + corners[cStride]);
        const arbAngle = Math.atan2(jAvg, arbLeverM);
        addChassisDeformCar(arbPivotCar, cn, cnStride, vAux1);
        qDelta.setFromAxisAngle(axisZ, arbAngle);
        qTargetCar.copy(qDelta).multiply(arbBarObj.restQuatCar);
        vOff.copy(arbOffsetFromPivot).applyQuaternion(qDelta);
        vNodeCar.copy(vAux1).add(vOff);
        applyCarTransformToNode(arbBarObj.node, vNodeCar, qTargetCar);
        arbBarObj.node.updateMatrixWorld(true);
      }

      // 3. Front MacPherson bolted suspension solve (strict mechanical DOFs — ZERO free bounce!)
      for (const fc of frontCorners) {
        const ci = fc.cornerIndex;
        const shaftOk = (shaftMask & (1 << ci)) !== 0;

        // 3a. MacPherson Strut: RIGID lower steel tube bolted to Upright clevis, sliding upper
        //     piston/top-mount bolted flush to deformed Chassis_Tower_Seat, coil compressing strictly
        //     between lower and upper spring seats!
        if (fc.strutObj && fc.strutFootNode && fc.strutHeadPos) {
          if (livePosInCar(fc.strutFootNode, vLiveA)) {
            addChassisDeformCar(fc.strutHeadPos, cn, cnStride, vLiveB);
            const deltaL = solveTwoPointLink(fc.strutObj, vLiveA, vLiveB, false);
            slideUpperAssembly(fc.strutObj, fc.strutSlidingUpper, deltaL);
            if (fc.strutCoilObj) {
              const [y0, y1] = fc.strutCoilYRange;
              const hRest = Math.max(0.08, y1 - y0);
              const clampedD = Math.max(-hRest * 0.55, Math.min(hRest * 0.95, deltaL));
              const coilRatio = (hRest + clampedD) / hRest;
              fc.strutCoilObj.node.scale.set(
                fc.strutCoilObj.restScale.x,
                fc.strutCoilObj.restScale.y * coilRatio,
                fc.strutCoilObj.restScale.z,
              );
              fc.strutCoilObj.node.position.set(
                fc.strutCoilObj.restPos.x,
                fc.strutCoilObj.restPos.y + y0 * (1.0 - coilRatio),
                fc.strutCoilObj.restPos.z,
              );
            }
            fc.strutObj.node.updateMatrixWorld(true);
          }
        }

        // 3b. Lower A-arm: strict 1-DOF bolted hinge around coaxial subframe bushings `(Arm_Front -> Arm_Rear)`!
        if (fc.lowerArmObj && fc.armFrontPos && fc.armRearPos && fc.lowerBallNode) {
          addChassisDeformCar(fc.armFrontPos, cn, cnStride, vAux1);
          addChassisDeformCar(fc.armRearPos, cn, cnStride, vAux2);
          if (livePosInCar(fc.lowerBallNode, vLiveB)) {
            solveHingeArm(fc.lowerArmObj, vAux1, vAux2, vLiveB);
          }
        }

        // 3c. Steering Tie Rod: bolted to live Steering Rack inner joint -> live steered Upright arm!
        if (fc.tieRodObj && fc.tieInnerPos && fc.tieOuterNode) {
          vLiveA.set(
            fc.tieInnerPos.x + rackDx,
            fc.tieInnerPos.y + rackDy,
            fc.tieInnerPos.z + rackDz,
          );
          if (livePosInCar(fc.tieOuterNode, vLiveB)) {
            solveTwoPointLink(fc.tieRodObj, vLiveA, vLiveB, false);
          }
        }

        // 3d. Front CV Half-Shaft: bolted to live Front_Differential flange & non-spinning Upright
        //     hub center (0.0 mm wobble while bolted!). ONLY if sheared/unbolted does gravity swing
        //     the detached outer shaft down as a damped pendulum!
        if (fc.halfshaftObj && fc.diffOutNode && fc.uprightNode && fc.outerCvInUpright) {
          if (livePosInCar(fc.diffOutNode, vLiveA)) {
            if (shaftOk) {
              fc.cvDroopRad = 0;
              fc.cvDroopVel = 0;
              fc.uprightNode.updateWorldMatrix(true, false);
              vLiveB.copy(fc.outerCvInUpright)
                .applyMatrix4(fc.uprightNode.matrixWorld)
                .applyMatrix4(mCarInv);
              solveTwoPointLink(fc.halfshaftObj, vLiveA, vLiveB, false);
            } else {
              // Real damped gravity pendulum from intact differential cup once sheared/unbolted
              const targetDroop = 0.56;
              const accel = (9.81 / Math.max(0.25, fc.halfshaftObj.restLen)) * Math.sin(targetDroop - fc.cvDroopRad) - 7.5 * fc.cvDroopVel;
              fc.cvDroopVel += accel * dt;
              fc.cvDroopRad = Math.max(0.0, Math.min(0.68, fc.cvDroopRad + fc.cvDroopVel * dt));
              const len = fc.halfshaftObj.restLen;
              vLiveB.set(
                vLiveA.x - 0.02 * Math.sin(fc.cvDroopRad),
                Math.max(0.12, vLiveA.y - len * Math.sin(fc.cvDroopRad)),
                vLiveA.z - fc.sideSign * len * Math.cos(fc.cvDroopRad),
              );
              solveTwoPointLink(fc.halfshaftObj, vLiveA, vLiveB, false);
            }
          }
        }

        // 3e. Front ARB Drop Link: bolted between live solved Strut tab (`pinA`) & live rotating ARB arm (`pinB`)!
        if (fc.arbLinkObj && fc.arbStrutNode && (fc.arbBarNode || fc.arbBarPos)) {
          if (livePosInCar(fc.arbStrutNode, vLiveA)) {
            if (frontArbOk && (fc.arbBarNode ? livePosInCar(fc.arbBarNode, vLiveB) : (addChassisDeformCar(fc.arbBarPos, cn, cnStride, vLiveB), true))) {
              fc.arbDroopRad = 0;
              fc.arbDroopVel = 0;
              solveTwoPointLink(fc.arbLinkObj, vLiveA, vLiveB, false);
            } else {
              const targetA = 1.45;
              const accel = 28.0 * (targetA - fc.arbDroopRad) - 8.0 * fc.arbDroopVel;
              fc.arbDroopVel += accel * dt;
              fc.arbDroopRad = Math.max(0.0, Math.min(1.55, fc.arbDroopRad + fc.arbDroopVel * dt));
              const len = fc.arbLinkObj.restLen;
              vLiveB.set(
                vLiveA.x,
                Math.max(0.14, vLiveA.y - len * Math.sin(fc.arbDroopRad)),
                vLiveA.z - fc.sideSign * len * Math.cos(fc.arbDroopRad),
              );
              solveTwoPointLink(fc.arbLinkObj, vLiveA, vLiveB, false);
            }
          }
        }
      }

      // 4. Rear trailing arms (1-DOF bolted pivot) + telescoping rear damper & compressing coil spring!
      for (const rc of rearCorners) {
        const ci = rc.cornerIndex;
        const jounce = corners && corners.length >= (ci + 1) * cStride ? corners[ci * cStride] : 0;
        const loadedR = corners && corners.length >= (ci + 1) * cStride ? corners[ci * cStride + 1] : 0.305;
        const contactBlend = Math.max(0, Math.min(1, (0.3050 - loadedR) / 0.004));
        const rideSeat = -(0.305 - loadedR) * contactBlend;
        const deltaY = jounce - OFFROAD_LIFT_M + rideSeat;
        const [rsx, rsy, rsz] = readNodeDisp(rc.chassisSillNode ?? (ci === 2 ? 24 : 25));
        const [rqx, rqy, rqz] = readNodeDisp(rc.chassisQuarterNode ?? (ci === 2 ? 26 : 27));
        const rearBendX = Math.max(-0.20, Math.min(0.22, rsx + 0.35 * rqx));
        const rearBendY = Math.max(-0.18, Math.min(0.18, rsy + 0.35 * rqy));
        const rearBendZ = Math.max(-0.12, Math.min(0.12, (rsz + 0.25 * rqz) * 0.65));

        if (rc.trailingArmObj) {
          const swingRad = -Math.atan2(deltaY, rc.armLengthM);
          const armTwistY = Math.max(-0.22, Math.min(0.22, -rearBendY * 0.95));
          const armRollX = Math.max(-0.20, Math.min(0.20, rc.sideSign * rearBendZ * 0.95));
          rc.trailingArmObj.node.position.set(
            rc.trailingArmObj.restPos.x + rearBendX,
            rc.trailingArmObj.restPos.y + rearBendZ,
            rc.trailingArmObj.restPos.z - rearBendY,
          );
          rc.trailingArmObj.node.quaternion
            .copy(rc.trailingArmObj.restQuat)
            .multiply(qTmp.setFromAxisAngle(axisZ, swingRad))
            .multiply(qTmp2.setFromAxisAngle(axisY, armTwistY))
            .multiply(qTmp.setFromAxisAngle(axisX, armRollX));
          rc.trailingArmObj.node.updateWorldMatrix(true, true);
        }
        // Rear coil spring compresses strictly between trailing arm seat & deformed rear upper perch
        if (rc.springObj && rc.trailingArmObj && rc.springLowerInArm && rc.springUpperPos) {
          vLiveA.copy(rc.springLowerInArm)
            .applyMatrix4(rc.trailingArmObj.node.matrixWorld)
            .applyMatrix4(mCarInv);
          addChassisDeformCar(rc.springUpperPos, cn, cnStride, vLiveB);
          solveTwoPointLink(rc.springObj, vLiveA, vLiveB, true);
        }
        // Rear hydraulic damper: RIGID lower steel body bolted to trailing arm + sliding upper piston/eye!
        if (rc.damperObj && rc.damperFootNode && rc.damperHeadPos) {
          if (livePosInCar(rc.damperFootNode, vLiveA)) {
            addChassisDeformCar(rc.damperHeadPos, cn, cnStride, vLiveB);
            const deltaL = solveTwoPointLink(rc.damperObj, vLiveA, vLiveB, false);
            slideUpperAssembly(rc.damperObj, rc.damperSlidingUpper, deltaL);
            rc.damperObj.node.updateMatrixWorld(true);
          }
        }
      }
    },
    prewarm(enable) {
      for (let i = 0; i < puffs.length; i++) {
        const p = puffs[i];
        if (!p?.sprite) continue;
        if (enable) {
          p.sprite.visible = true;
          p.sprite.position.set(0, -100, 0);
          p.sprite.scale.set(0.01, 0.01, 1);
        } else if (!p.alive) {
          p.sprite.visible = false;
        }
      }
    },
    dispose() {
      const all = [
        rackBar,
        arbBarObj,
        engineObj,
        gearboxObj,
        diffObj,
        ...frontCorners.flatMap(fc => [
          fc.lowerArmObj, fc.strutObj, fc.strutCoilObj, ...fc.strutSlidingUpper,
          fc.tieRodObj, fc.halfshaftObj, fc.arbLinkObj,
        ]),
        ...rearCorners.flatMap(rc => [
          rc.trailingArmObj, rc.springObj, rc.damperObj, ...rc.damperSlidingUpper,
        ]),
      ];
      for (const item of all) {
        if (!item) continue;
        item.node.position.copy(item.restPos);
        item.node.quaternion.copy(item.restQuat);
        item.node.scale.copy(item.restScale);
      }
      if (steamGroup && worldScene) {
        worldScene.remove(steamGroup);
        for (const p of puffs) p.mat?.dispose?.();
        steamTex?.dispose?.();
      }
    },
  };
}
