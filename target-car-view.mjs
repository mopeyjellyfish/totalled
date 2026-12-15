// Movable, deformable Rally White Target Car (pure WebGPU + TSL NodeMaterial).
// Clones the player Asti PBR hierarchy cleanly, trims invisible micro-interior parts,
// and drives live 52-node chassis + 16-impression body deformation via TSL WGSL.

import {
  attachTslDeform,
  cloneToNodeMaterial,
  createTslDeformBank,
  resetTslDeformBank,
} from './tsl-deform.mjs';

const MAX_TARGET_NODES = 24;
const MAX_TARGET_IMPS = 12;

export function bindTargetCarView(T, sourceCarScene, worldScene, TSL = null) {
  const root = new T.Group();
  const clone = sourceCarScene.clone(true);
  root.add(clone);
  worldScene.add(root);

  clone.updateWorldMatrix(true, true);
  const rootInv = new T.Matrix4().copy(clone.matrixWorld).invert();
  const threeToBlender = new T.Matrix4().set(
    1, 0, 0, 0,
    0, 0, -1, 0,
    0, 1, 0, 0,
    0, 0, 0, 1,
  );

  const bank = TSL ? createTslDeformBank(T, TSL, MAX_TARGET_NODES, MAX_TARGET_IMPS) : null;
  const clonedMats = [];
  // The target never articulates doors separately. Keep the original rest
  // transforms for each draw while sharing a shader per finish and layer.
  const layers = [new Map(), new Map()];
  const frames = new WeakMap();
  const transforms = bank && {
    toBody: TSL.uniform(new T.Matrix4()).onObjectUpdate(({object}) => frames.get(object).toBody),
    toMesh: TSL.uniform(new T.Matrix4()).onObjectUpdate(({object}) => frames.get(object).toMesh),
  };

  clone.traverse(obj => {
    if (!obj.isMesh || !obj.material) return;
    const pid = obj.userData?.part_id || obj.name || '';
    const isHiddenMicro =
      pid.includes('asti.cockpit/0') ||
      pid.includes('Gauge') ||
      pid.includes('Needle') ||
      pid.includes('Switch') ||
      pid.includes('Pedal') ||
      pid.includes('Powertrain_Mounts_') ||
      pid.includes('Electrical_and_Intake_') ||
      pid.includes('Exhaust_') ||
      pid.includes('Brake_Pad_') ||
      pid.includes('Hat_Bolt_');
    if (isHiddenMicro) {
      obj.visible = false;
      return;
    }

    const isOuterDeform =
      pid.includes('Body_Fixed_Skin') ||
      pid.includes('Front_Cover_Skin') ||
      pid.includes('Rear_Cover_Skin') ||
      pid.includes('Bonnet_Outer') ||
      pid.includes('Hatch_Outer') ||
      pid.includes('Door_FL_Outer') ||
      pid.includes('Door_FR_Outer') ||
      pid.includes('Door_RL_Outer') ||
      pid.includes('Door_RR_Outer') ||
      pid.includes('Nose_Lamps') ||
      pid.includes('Tail_Lenses') ||
      pid.includes('Windscreen') ||
      pid.includes('Glazing');
    const isInnerDeform =
      pid.includes('Chassis_') ||
      pid.includes('Front_Crash_Bar') ||
      pid.includes('Rear_Crash_Bar') ||
      pid.includes('Cooling_Pack_') ||
      pid.includes('Front_Subframe') ||
      pid.includes('Wheelhouse_') ||
      pid.includes('Bonnet_Liner') ||
      pid.includes('Hatch_Liner') ||
      pid.includes('Front_Cover_Backing') ||
      pid.includes('Rear_Cover_Backing') ||
      pid.includes('Card.') ||
      pid.includes('Cabin.fixed') ||
      pid.includes('Source Seat') ||
      pid.includes('Source Rear bench') ||
      pid.includes('Bolster') ||
      (pid.includes('Door_') && (pid.includes('_Channel') || pid.includes('_Handle')));
    const isDeformable = isOuterDeform || isInnerDeform;

    const layer = layers[isInnerDeform ? 1 : 0];
    if (isDeformable && bank) {
      const toBody = threeToBlender.clone().multiply(rootInv).multiply(obj.matrixWorld);
      frames.set(obj, {toBody, toMesh:toBody.clone().invert()});
    }

    const processMat = orig => {
      if (!orig) return orig;
      const isPaint = orig.name === 'APGRPA89_Bodymat';
      if (!isPaint && !isDeformable) return orig;
      if (isDeformable && bank && layer.has(orig)) return layer.get(orig);
      const mat = (isDeformable && TSL && bank) ? cloneToNodeMaterial(T, orig) : orig.clone?.();
      if (!mat) return orig;
      if (isPaint) {
        mat.color?.setHex?.(0xd8d6ce);
        mat.roughness = 0.24;
        mat.metalness = 0.16;
      }
      if (isDeformable && TSL && bank) {
        layer.set(orig, mat);
        attachTslDeform(T, TSL, mat, bank, {
          transforms,
          useScuff: isPaint,
          innerLayer: isInnerDeform,
        });
      }
      clonedMats.push(mat);
      return mat;
    };

    if (Array.isArray(obj.material)) obj.material = obj.material.map(processMat);
    else obj.material = processMat(obj.material);
  });

  const euler = new T.Euler(0, 0, 0, 'YZX');
  let lastRev = -1;
  let lastChassisRev = -1;

  return {
    root,
    prewarm(enable) {
      if (!bank) return;
      if (enable) {
        bank.uNodeCount.value = 1;
        bank.nodeRestArr[0].set(1.9, 0, 0.4, 0);
        bank.nodeDispArr[0].set(-0.002, 0, 0, 0);
      } else {
        resetTslDeformBank(bank);
        lastRev = -1;
        lastChassisRev = -1;
      }
    },
    apply(state) {
      const tc = state.targetCar;
      if (!tc || tc.length < 8) return;
      const [x, y, z, yaw, roll, pitch, rev] = tc;
      root.position.set(x, z, -y);
      euler.set(roll, yaw, -pitch, 'YZX');
      root.quaternion.setFromEuler(euler);

      const cRev = state.targetChassisRevision ?? 0;
      if (bank && (rev !== lastRev || cRev !== lastChassisRev)) {
        lastRev = rev;
        lastChassisRev = cRev;

        const cn = state.targetChassisNodes;
        const cnS = state.chassisNodeStride || 6;
        let nOut = 0;
        if (cn && cnS >= 6 && cRev > 0) {
          const nCount = Math.min(MAX_TARGET_NODES, Math.floor(cn.length / cnS));
          for (let ni = 0; ni < nCount; ni++) {
            const nb = ni * cnS;
            const dx = cn[nb + 3], dy = cn[nb + 4], dz = cn[nb + 5];
            if (dx * dx + dy * dy + dz * dz > 6.25e-6) {
              bank.nodeRestArr[nOut].set(cn[nb], cn[nb + 1], cn[nb + 2], 0);
              bank.nodeDispArr[nOut].set(dx, dy, dz, 0);
              nOut++;
            }
          }
        }
        bank.uNodeCount.value = nOut;

        const imps = state.targetImpressions;
        const iStride = state.impressionStride || 10;
        const count = imps ? Math.min(MAX_TARGET_IMPS, Math.floor(imps.length / iStride)) : 0;
        for (let i = 0; i < count; i++) {
          const b = i * iStride;
          bank.impPosArr[i].set(imps[b], imps[b + 1], imps[b + 2], imps[b + 6]);
          bank.impDispArr[i].set(imps[b + 3], imps[b + 4], imps[b + 5], imps[b + 7]);
        }
        bank.uImpCount.value = count;
      }
    },
    dispose() {
      worldScene.remove(root);
      for (const m of clonedMats) m.dispose?.();
    },
  };
}
