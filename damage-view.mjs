import { finishWindscreen } from './vehicles/glazing.mjs';
import { sideAtlasUV, paneRainUV, fitWiperArms } from './window-rain-gpu.mjs';
import { deformCoachwork, strongestOffsets } from './vehicles/coachwork.mjs';
// Binds all six closures (FL, FR, RL, RR doors, Bonnet, Hatch), GPU-accelerated
// 36-node chassis + multi-hit 3D body-shell deformation with analytical creased normals
// across all exterior/subframe/wheelhouse/radiator/lamp meshes, detachable Front/Rear
// bumper covers, knock-off door mirrors, zero-stall laminated windscreen cracks,
// ballistic tempered-glass shard bursts, and 4-corner exterior lamp failure darkening.

import { ASTI_89_SPEC } from './vehicle-spec.mjs';
import { batchStaticMeshesByMaterial } from './engine/static-batcher.mjs';
import {
  createGlassDebrisSystem,
  createLaminatedFractureTextures,
  createRetainedSealTeeth,
} from './glass-fracture.mjs';
import {
  attachTslDeform,
  attachTslWindscreen,
  attachTslSideWindowRain,
  clearPaintTransfers,
  cloneToNodeMaterial,
  computeTyreBulgeM,
  copyTslDeformBank,
  bindTyreContact,
  createTslDeformBank,
  recordPaintTransfer as stampPaintTransfer,
  resetTslDeformBank,
} from './tsl-deform.mjs';

const CLOSURE_DEFS = [
  { key: 'FL', id: 'asti.asset07/Door_FL', surfaces: ['Outer', 'Hem'], cardId: 'asti.cockpit/Card.FL', inwardDir: [0, -1, 0], gridAxes: [0, 2] },
  { key: 'FR', id: 'asti.asset07/Door_FR', surfaces: ['Outer', 'Hem'], cardId: 'asti.cockpit/Card.FR', inwardDir: [0, 1, 0], gridAxes: [0, 2] },
  { key: 'RL', id: 'asti.asset07/Door_RL', surfaces: ['Outer', 'Hem'], cardId: 'asti.cockpit/Card.RL', inwardDir: [0, -1, 0], gridAxes: [0, 2] },
  { key: 'RR', id: 'asti.asset07/Door_RR', surfaces: ['Outer', 'Hem'], cardId: 'asti.cockpit/Card.RR', inwardDir: [0, 1, 0], gridAxes: [0, 2] },
  { key: 'Bonnet', id: 'asti.asset07/Bonnet', surfaces: ['Outer', 'Liner'], cardId: null, inwardDir: [0, 0, -1], gridAxes: [0, 1] },
  { key: 'Hatch', id: 'asti.asset07/Hatch', surfaces: ['Outer', 'Liner'], cardId: null, inwardDir: [1, 0, 0], gridAxes: [1, 2] },
];

const NX = 5, NZ = 3;
const MAX_NODES = 24;
const MAX_IMPS = 10;

const BUMPER_OWNER_IDS = [
  'asti.asset07/Bumper_Front',
  'asti.asset07/Bumper_Rear',
];

const MIRROR_PIVOT_IDS = [
  'asti.cockpit/06.Mirror pivot.left',
  'asti.cockpit/06.Mirror pivot.right',
];

const GLAZING_IDS = [
  'asti.asset07/Windscreen_Glass',
  'asti.asset07/Door_FL_Glass',
  'asti.asset07/Door_FR_Glass',
  'asti.asset07/Door_RL_Glass',
  'asti.asset07/Door_RR_Glass',
  'asti.asset07/Door_RL_Glass_Quarter',
  'asti.asset07/Door_RR_Glass_Quarter',
  'asti.asset07/Hatch_Glass',
];

function blenderToMatrix4(T, m, buf, base) {
  const ox = buf[base + 3], oy = buf[base + 4], oz = buf[base + 5];
  const x0 = buf[base + 6], x1 = buf[base + 7], x2 = buf[base + 8];
  const y0 = buf[base + 9], y1 = buf[base + 10], y2 = buf[base + 11];
  const z0 = buf[base + 12], z1 = buf[base + 13], z2 = buf[base + 14];
  m.set(
    x0, z0, -y0, ox,
    x2, z2, -y2, oz,
    -x1, -z1, y1, -oy,
    0, 0, 0, 1,
  );
}

function evalBilinear(modes, offset, b0, b1, c0, c1, uVal, vVal) {
  const su = Math.max(1e-9, b1 - b0), sv = Math.max(1e-9, c1 - c0);
  const tu = Math.max(0, Math.min(NX - 1, (uVal - b0) / su * (NX - 1)));
  const tv = Math.max(0, Math.min(NZ - 1, (vVal - c0) / sv * (NZ - 1)));
  const i = Math.min(NX - 2, Math.floor(tu)), u = tu - i;
  const j = Math.min(NZ - 2, Math.floor(tv)), v = tv - j;
  const k = offset + j * NX + i;
  return (1 - u) * (1 - v) * modes[k]
    + u * (1 - v) * modes[k + 1]
    + (1 - u) * v * modes[k + NX]
    + u * v * modes[k + NX + 1];
}

function createWindscreenCrackLayer(T) {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const tex = new T.CanvasTexture(canvas);
  tex.colorSpace = T.SRGBColorSpace;
  let lastSig = '';

  function drawLocus(cx, cy, sev, seed) {
    const s = Math.max(0.24, Math.min(1.0, sev));
    const coreR = (9 + 15 * s);
    const grad = ctx.createRadialGradient(cx, cy, 1.0, cx, cy, coreR);
    grad.addColorStop(0, `rgba(250, 254, 255, ${(0.55 + 0.38 * s).toFixed(2)})`);
    grad.addColorStop(0.45, `rgba(225, 240, 250, ${(0.22 + 0.28 * s).toFixed(2)})`);
    grad.addColorStop(1, 'rgba(220, 234, 244, 0.0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, coreR, 0, Math.PI * 2);
    ctx.fill();

    // Concentric cobweb delamination rings scaled by impact severity.
    const maxRing = 21 + 62 * s;
    const ringStep = 7 - 1.5 * s;
    for (let r = 4.5; r <= maxRing; r += ringStep + r * 0.14) {
      const alpha = r < maxRing * 0.45 ? (0.65 + 0.3 * s) : (0.35 + 0.3 * s);
      ctx.strokeStyle = `rgba(242, 250, 255, ${alpha.toFixed(2)})`;
      ctx.lineWidth = r < 17 ? 1.1 : 0.7;
      ctx.beginPath();
      for (let k = 0; k <= 20; k++) {
        const a = (k / 20) * Math.PI * 2;
        const jit = 1 + 0.09 * Math.sin(k * 5.7 + r + seed * 3.1);
        const px = cx + Math.cos(a) * r * jit;
        const py = cy + Math.sin(a) * r * 0.78 * jit;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.stroke();
    }

    // Radial star propagation rays.
    const rays = Math.round(12 + 12 * s);
    for (let k = 0; k < rays; k++) {
      const a = (k / rays) * Math.PI * 2 + Math.sin(k * 3.1 + seed * 1.9) * 0.14;
      const len = (26 + 58 * s) * (0.72 + ((k * 7 + seed) % 5) * 0.14);
      const major = k % 3 === 0;
      ctx.strokeStyle = major
        ? `rgba(255, 255, 255, ${(0.72 + 0.25 * s).toFixed(2)})`
        : `rgba(225, 240, 250, ${(0.40 + 0.28 * s).toFixed(2)})`;
      ctx.lineWidth = major ? 1.0 : 0.65;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      for (let seg = 1; seg <= 5; seg++) {
        const f = seg / 5;
        const bend = a + Math.sin(seg * 2.4 + k + seed) * 0.09;
        ctx.lineTo(cx + Math.cos(bend) * len * f, cy + Math.sin(bend) * len * f * 0.78);
      }
      ctx.stroke();
    }
  }

  function redraw(cracksBuf, isCracked) {
    if (!isCracked) {
      if (lastSig === 'clear') return;
      lastSig = 'clear';
      ctx.clearRect(0, 0, 256, 128);
      tex.needsUpdate = true;
      return;
    }
    const count = cracksBuf ? Math.floor(cracksBuf.length / 3) : 0;
    let sig = count > 0 ? '' : 'fallback';
    for (let i = 0; i < count; i++) {
      const b = i * 3;
      sig += `${Math.round(cracksBuf[b] * 50)},${Math.round(cracksBuf[b + 1] * 50)},${Math.round(cracksBuf[b + 2] * 25)};`;
    }
    if (sig === lastSig) return;
    lastSig = sig;
    ctx.clearRect(0, 0, 256, 128);
    ctx.fillStyle = 'rgba(200, 218, 230, 0.20)';
    ctx.fillRect(0, 0, 256, 128);
    if (count > 0) {
      for (let i = 0; i < count; i++) {
        const b = i * 3;
        const cx = (1.0 - cracksBuf[b]) * 256;
        const cy = (1.0 - cracksBuf[b + 1]) * 128;
        drawLocus(cx, cy, cracksBuf[b + 2], i + 1);
      }
    } else {
      drawLocus(128, 46, 0.65, 1);
    }
    tex.needsUpdate = true;
  }

  redraw(null, false);
  return { tex, redraw, dispose() { tex.dispose(); } };
}

// Pure WebGPU/TSL GPU deformation material wrapper (zero WebGL GLSL/onBeforeCompile!).
function attachGpuDeformMaterial(T, TSL, mesh, bank, meshToBody, bodyToMesh, scuff, inner = false, paintEnv = null) {
  const origMat = mesh.material;
  if (!origMat || !TSL) return null;

  const patchSingle = m => {
    const nm = cloneToNodeMaterial(T, m, { allowAutoPaint: !!scuff && !inner });
    if (!nm) return m;
    return attachTslDeform(T, TSL, nm, bank, {
      meshToBody,
      bodyToMesh,
      useScuff: !!scuff,
      innerLayer: !!inner,
      paintEnv,
    });
  };

  if (Array.isArray(origMat)) {
    const clonedMats = origMat.map(patchSingle);
    mesh.material = clonedMats;
    return { mesh, origMat, clonedMat: clonedMats };
  }
  const mat = patchSingle(origMat);
  mesh.material = mat;
  return { mesh, origMat, clonedMat: mat };
}

// Express the block's front plane as X = a + b*Y + c*Z in body space.
// GLB +X is forward, +Y is up, +Z is right. The damage field has +Y left.
export function writeEngineFace(out, axis, engine, bounds) {
  axis.set(1, 0, 0).applyQuaternion(engine.quaternion);
  const inv = 1 / Math.max(.1, axis.x);
  out.set((axis.dot(engine.position) + bounds.max.x) * inv, axis.z * inv, -axis.y * inv,
    Math.max(-bounds.min.z, bounds.max.z) + Math.abs(engine.position.z));
}

export function bindDamageView(T, car, worldScene = null, spec = ASTI_89_SPEC, TSL = null, { windowRain = null, envCubeTex = null, initTexture = null } = {}) {
  const parts = new Map();
  car.traverse(o => { if (o.userData.part_id) parts.set(o.userData.part_id, o); });

  const matA = new T.Matrix4(), matB = new T.Matrix4(), localMat = new T.Matrix4();
  const posA = new T.Vector3(), posB = new T.Vector3(), scaleA = new T.Vector3(), scaleB = new T.Vector3();
  const quatA = new T.Quaternion(), quatB = new T.Quaternion();

  // Compute exact rest-pose Three-to-Blender car-body matrices upfront so both GPU-deformed
  // multi-material groups (Front_Crash_Bar, Rear_Crash_Bar, Nose_Lamps, Tail_Lenses) AND
  // attached hinged closures (Bonnet, Doors, Hatch) deform in one unified car-body coordinate frame!
  car.updateWorldMatrix(true, true);
  const rootInvInit = new T.Matrix4().copy(car.matrixWorld).invert();
  const threeToBlender = new T.Matrix4().set(
    1, 0, 0, 0,
    0, 0, -1, 0,
    0, 1, 0, 0,
    0, 0, 0, 1,
  );
  const collectOwnedMeshes = node => {
    if (!node) return [];
    if (node.geometry?.attributes?.position) return [node];
    const out = [];
    for (const ch of node.children ?? []) {
      if (ch.userData?.part_id) continue;
      if (ch.geometry?.attributes?.position) out.push(ch);
    }
    return out;
  };
  const tmpBodyV = new T.Vector3();

  const doors = CLOSURE_DEFS.map(def => {
    const owner = parts.get(def.id);
    if (!owner || !owner.parent) throw Error(`Missing closure owner ${def.id}`);
    if (owner.matrixAutoUpdate) owner.updateMatrix();
    const restMatrix = owner.matrix.clone();
    const restWorld = owner.matrixWorld.clone();
    const buildClosureRec = (m, isInner, rest = m.matrixWorld) => {
      const orig = m.geometry;
      const cloned = orig.clone();
      m.geometry = cloned;
      const origMat = m.material;
      const pos = cloned.attributes.position;
      const restBlender = new Float32Array(pos.count * 3);
      const restBody = new Float32Array(pos.count * 3);
      const meshToBody = threeToBlender.clone().multiply(rootInvInit).multiply(rest);
      const bodyToMesh = meshToBody.clone().invert();
      for (let i = 0; i < pos.count; i++) {
        const px = pos.getX(i), py = pos.getY(i), pz = pos.getZ(i);
        restBlender[i * 3] = px;
        restBlender[i * 3 + 1] = -pz;
        restBlender[i * 3 + 2] = py;
        tmpBodyV.set(px, py, pz).applyMatrix4(meshToBody);
        restBody[i * 3] = tmpBodyV.x;
        restBody[i * 3 + 1] = tmpBodyV.y;
        restBody[i * 3 + 2] = tmpBodyV.z;
      }
      m.frustumCulled = false;
      return { mesh: m, orig, origMat, clonedMat: null, geom: cloned, restBlender, restBody, bodyToMesh, isInner };
    };
    const meshes = def.surfaces.map(suffix => {
      const m = parts.get(`${def.id}_${suffix}`);
      if (!m || !m.geometry?.attributes?.position) throw Error(`Missing closure surface ${def.id}_${suffix}`);
      return buildClosureRec(m, suffix === 'Liner');
    });
    // These thin pressings share hinge space with the skinned panels. Bend
    // them using the same permanent dent field rather than leaving rigid trim.
    const trim = def.key === 'Bonnet' ? ['Accent', 'Pressings', 'Pins', 'Scoop', 'ScoopLips', 'Clips', 'Extractors']
      : def.key === 'Hatch' ? ['Surround', 'Lock', 'Recess', 'Stripe', 'Louvres', 'Spoiler', 'Endplates', 'HighStop', 'Seal', 'Wiper']
      : ['Waist', 'Accent', 'Handle', 'Belt', 'Channel', 'Seal', 'Webbing'];
    for (const suffix of trim) {
      const mesh = parts.get(def.id + '_' + suffix);
      if (mesh?.geometry?.attributes?.position) meshes.push(buildClosureRec(mesh, false));
    }
    if (def.cardId) {
      const cardMesh = parts.get(def.cardId);
      if (cardMesh?.geometry?.attributes?.position) {
        meshes.push(buildClosureRec(cardMesh, true));
      }
    }
    const [a0, a1] = def.gridAxes;
    let b0 = Infinity, b1 = -Infinity, c0 = Infinity, c1 = -Infinity;
    let bx0 = Infinity, bx1 = -Infinity, by0 = Infinity, by1 = -Infinity, bz0 = Infinity, bz1 = -Infinity;
    for (const { restBlender, restBody } of meshes) {
      for (let i = 0; i < restBlender.length; i += 3) {
        const u = restBlender[i + a0], v = restBlender[i + a1];
        if (u < b0) b0 = u;
        if (u > b1) b1 = u;
        if (v < c0) c0 = v;
        if (v > c1) c1 = v;
        const bx = restBody[i], by = restBody[i + 1], bz = restBody[i + 2];
        if (bx < bx0) bx0 = bx; if (bx > bx1) bx1 = bx;
        if (by < by0) by0 = by; if (by > by1) by1 = by;
        if (bz < bz0) bz0 = bz; if (bz > bz1) bz1 = bz;
      }
    }
    return {
      ...def,
      // Replaced paint and plates use the same grid as the underlying panel.
      // Exclude them from its bounds, and use the closed hinge rest transform
      // even if the player swaps liveries with a door hanging open.
      syncMark() {
        const old = meshes.at(-1);
        if (old.mesh.userData.panelMark) {
          meshes.pop();
          old.mesh.geometry = old.orig;
          old.geom.dispose();
        }
        const mark = owner.children.find(child => child.userData.panelMark);
        if (mark) meshes.push(buildClosureRec(mark, false, restWorld));
        this.lastRevision = -1;
      },
      syncCoach() {
        const coachName = 'Coach_' + owner.name;
        const part = owner.getObjectByName(coachName);
        if (!part || !part.geometry?.attributes?.position) return;
        if (meshes.some(rec => rec.mesh === part)) return;
        part.updateMatrix();
        if (!part.matrix.equals(new T.Matrix4())) {
          part.geometry = part.geometry.clone();
          part.geometry.applyMatrix4(part.matrix);
          part.position.set(0, 0, 0);
          part.quaternion.identity();
          part.scale.setScalar(1);
          part.updateMatrix();
        }
        meshes.push(buildClosureRec(part, false, restWorld));
        this.lastRevision = -1;
      },
      owner,
      parent: owner.parent,
      restMatrix,
      meshes,
      bounds: [b0, b1, c0, c1],
      bodyBounds: [bx0, bx1, by0, by1, bz0, bz1],
      lastRevision: -1,
      lastBodyRev: -1,
      hadFrameDeform: false,
      releasedNodes: new Float32Array(MAX_NODES * 6),
      releasedCount: -1,
    };
  });

  // GPU deformation uniform banks: 1 main bank for fixed body/chassis/crash-bars/radiator/wheelhouses/lamps,
  // plus 2 independent banks for Front/Rear bumper covers that freeze cleanly on detachment!
  const mainBank = createTslDeformBank(T, TSL, MAX_NODES, MAX_IMPS);
  bindTyreContact(T, TSL, mainBank, car, car.userData.wheelLayout);
  // The engine block moves on its three damaged mounts. Keep a contact
  // plane in car coordinates so the radiator stack and grille wrap around
  // the solid block instead of passing through it during a frontal hit.
  const engine = parts.get(spec.powertrain?.engine);
  const block = engine?.getObjectByName('Engine_Block');
  const mountAxis = new T.Vector3();
  const bonnetToEngine = new T.Matrix4();
  let heldAgainstBlock = false;
  if (block && block.parent === engine) {
    block.geometry.computeBoundingBox();
    mainBank.engineFace = TSL.uniform(new T.Vector4());
  }
  const bumperBanks = [
    createTslDeformBank(T, TSL, MAX_NODES, MAX_IMPS),
    createTslDeformBank(T, TSL, MAX_NODES, MAX_IMPS),
  ];
  const bumperFrozen = [false, false];

  const deformableCfgs = [];
  const seenIds = new Set();
  for (const cfg of spec.deformableMeshes ?? []) {
    if (!seenIds.has(cfg.id)) {
      seenIds.add(cfg.id);
      deformableCfgs.push(cfg);
    }
  }
  for (const rule of spec.deformablePrefixes ?? []) {
    for (const [id] of parts) {
      if (!seenIds.has(id) && id.startsWith(rule.prefix)) {
        seenIds.add(id);
        deformableCfgs.push({ id, scuff: !!rule.scuff, inner: !!rule.inner, bumperIdx: -1 });
      }
    }
  }

  const paintEnv = TSL
    ? {
        uWetness: TSL.uniform(0.0),
        uRainIntensity: TSL.uniform(0.0),
        uRainTime: TSL.uniform(0.0),
        uRunoff: TSL.uniform(0.0),
        uMudLevel: TSL.uniform(0.0),
        uWinter: TSL.uniform(new T.Vector3()), uChannels: TSL.uniform(new T.Vector4(0,0,0,0)),
        uPanelMud: TSL.uniform(new T.Vector4(0,0,0,0)), uStreak: TSL.uniform(0),
        uDustLevel: TSL.uniform(0.0),
        uSunDir: TSL.uniform(new T.Vector3(0.45, 0.72, 0.52).normalize()),
        uDaylight: TSL.uniform(1.0),
      }
    : null;

  const gpuMatRecords = [];
  const gpuMatByMesh = new Map();
  const blenderToThree = threeToBlender.clone().invert();

  // Lossless Performance Optimization 1: batch all fixed inner deformable sub-meshes (`Cooling_Pack_*`,
  // `Wheelhouse_*`, `Front_Subframe_*`, `Chassis_*`, `Cabin.fixed`, etc.) by material into `car` root
  // space so ~160+ tiny static sub-meshes share ~6-10 NodeMaterials & draw calls with 100% identical
  // 3D GPU chassis deformation!
  const staticInnerSet = new Set();
  for (const cfg of deformableCfgs) {
    if ((cfg.bumperIdx ?? -1) >= 0 || !cfg.inner || cfg.scuff) continue;
    const owner = parts.get(cfg.id);
    if (!owner) continue;
    const owned = collectOwnedMeshes(owner);
    for (const mesh of owned) {
      if (mesh.isMesh && !mesh.isInstancedMesh && !Array.isArray(mesh.material) && mesh.material) {
        staticInnerSet.add(mesh);
      }
    }
  }
  if (staticInnerSet.size >= 2) {
    const innerBatch = batchStaticMeshesByMaterial(T, car, {
      shouldSkip: node => node.isMesh && !staticInnerSet.has(node),
      namePrefix: 'CAR_DEFORM_INNER_BATCH',
      minBucketSize: 2,
    });
    for (const bm of innerBatch.createdMeshes) {
      bm.userData.__dynamicCarNode = true;
      bm.userData.part_id = 'asti.asset07/Chassis_Inner_Batched';
      const rec = attachGpuDeformMaterial(T, TSL, bm, mainBank, threeToBlender.clone(), blenderToThree.clone(), false, true, paintEnv);
      if (rec) {
        gpuMatRecords.push(rec);
        gpuMatByMesh.set(bm, rec);
      }
    }
  }

  // Lossless Performance Optimization 2: batch fixed non-detaching outer deformable body/trim/crash-bar meshes
  // (`Body_Fixed_Skin`, `Body_Fixed_Badges`, `Offroad_Side_Armor`, `Front_Crash_Bar`, `Rear_Crash_Bar`)
  // strictly excluding detachable bumpers (`bumperIdx >= 0`), animated lamps/wipers, and variant-toggled exo/stacks!
  const FIXED_OUTER_BATCH_IDS = new Set([
    'asti.asset07/Body_Fixed_Skin',
    'asti.asset07/Body_Fixed_Badges',
    'asti.asset07/Offroad_Side_Armor',
    'asti.asset07/Front_Crash_Bar',
    'asti.asset07/Rear_Crash_Bar',
  ]);
  const staticOuterScuffSet = new Set();
  const staticOuterPlainSet = new Set();
  for (const cfg of deformableCfgs) {
    if ((cfg.bumperIdx ?? -1) >= 0 || cfg.inner || !(cfg.fixed || FIXED_OUTER_BATCH_IDS.has(cfg.id))) continue;
    const owner = parts.get(cfg.id);
    if (!owner) continue;
    const owned = collectOwnedMeshes(owner);
    for (const mesh of owned) {
      if (mesh.isMesh && !mesh.isInstancedMesh && !Array.isArray(mesh.material) && mesh.material) {
        if (cfg.scuff) staticOuterScuffSet.add(mesh);
        else staticOuterPlainSet.add(mesh);
      }
    }
  }
  for (const [targetSet, useScuff, prefix] of [
    [staticOuterScuffSet, true, 'CAR_DEFORM_OUTER_BATCH'],
    [staticOuterPlainSet, false, 'CAR_DEFORM_BADGE_BATCH'],
  ]) {
    if (targetSet.size < 2) continue;
    const outerBatch = batchStaticMeshesByMaterial(T, car, {
      shouldSkip: node => node.isMesh && !targetSet.has(node),
      namePrefix: prefix,
      minBucketSize: 2,
    });
    for (const bm of outerBatch.createdMeshes) {
      bm.userData.__dynamicCarNode = true;
      bm.userData.part_id = useScuff ? 'asti.asset07/Body_Fixed_Skin_Batched' : 'asti.asset07/Body_Fixed_Badges_Batched';
      const rec = attachGpuDeformMaterial(T, TSL, bm, mainBank, threeToBlender.clone(), blenderToThree.clone(), useScuff, false, paintEnv);
      if (rec) {
        gpuMatRecords.push(rec);
        gpuMatByMesh.set(bm, rec);
      }
    }
  }

  for (const cfg of deformableCfgs) {
    const owned = collectOwnedMeshes(parts.get(cfg.id));
    if (!owned.length) continue;
    const bIdx = cfg.bumperIdx ?? -1;
    const bank = bIdx >= 0 ? bumperBanks[bIdx] : mainBank;
    for (const mesh of owned) {
      if (!mesh.parent) continue; // already merged into static inner batch above
      mesh.userData.__dynamicCarNode = true;
      const meshToBody = threeToBlender.clone().multiply(rootInvInit).multiply(mesh.matrixWorld);
      const bodyToMesh = meshToBody.clone().invert();
      const rec = attachGpuDeformMaterial(T, TSL, mesh, bank, meshToBody, bodyToMesh, !!cfg.scuff, !!cfg.inner, paintEnv);
      if (rec) {
        gpuMatRecords.push(rec);
        gpuMatByMesh.set(mesh, rec);
      }
    }
  }

  // Bind detachable front & rear bumper owners (`Bumper_Front`, `Bumper_Rear`)
  const bumpers = BUMPER_OWNER_IDS.map(id => {
    const owner = parts.get(id);
    if (!owner || !owner.parent) return null;
    if (owner.matrixAutoUpdate) owner.updateMatrix();
    return {
      owner,
      parent: owner.parent,
      restMatrix: owner.matrix.clone(),
      lastState: 0,
    };
  });

  // Bind knock-off exterior door mirror pivots
  const mirrorPivots = MIRROR_PIVOT_IDS.map(id => parts.get(id) ?? null);
  const lastMirrors = [1, 1];

  const tmpV = new T.Vector3();
  const glassDebris = createGlassDebrisSystem(T, worldScene);

  // Each vehicle owns its fracture state. Pool flying glass and the rain
  // simulation once since only the selected vehicle can occupy the view.
  const wetGlass = new Map();
  function bindGlazing(parts, mainBank, rootInvInit, fleet = false) {
    // Bind 8 glazing panes with ZERO crash-frame material swap:
    // - Windscreen (idx 0): 512x256 Hertzian fracture + specular facet-glint maps + real 3D PVB vertex
    //   inward bowl-sag at each Rust fracture locus + outer-ply spall bursts.
    // - Tempered panes (idx 1..7): 28 ms stress-wave craze flash -> retained 3D jagged seal-edge teeth
    //   + distributed cuboidal safety-glass dice + micro-dust burst.
    const crackLayer = createLaminatedFractureTextures(T);
    const crackTex = crackLayer?.crackTex ?? null;
    const glintTex = crackLayer?.glintTex ?? null;
    const crackLociArr = [
      new T.Vector4(0.5, 0.5, 0, 0),
      new T.Vector4(0.5, 0.5, 0, 0),
      new T.Vector4(0.5, 0.5, 0, 0),
      new T.Vector4(0.5, 0.5, 0, 0),
    ];
    let wsRainUniforms = null;
    let wsRainElapsed = 0;
    const tmpV = new T.Vector3();
    const glazingPanes = GLAZING_IDS.map((id, idx) => {
      const mesh = parts.get(id);
      if (!mesh) return null;
      const origMat = mesh.material;
      const origGeom = mesh.geometry;
      let crackUniform = null;
      let crackedMat = null;
      let crackedGeom = null;
      let rainSideMat = null;
      let crazeMat = null;
      let sealTeeth = null;
      if (idx === 0 && origMat && origGeom?.attributes?.position && TSL && crackTex && glintTex) {
        // These samplers live inside the windscreen graph, outside material.map.
        initTexture?.(crackTex);
        initTexture?.(glintTex);
        crackedGeom = origGeom.clone();
        const pos = crackedGeom.attributes.position;
        const meshToBody = rootInvInit.clone().multiply(mesh.matrixWorld);
        let yMin = Infinity, yMax = -Infinity, zMin = Infinity, zMax = -Infinity;
        const byArr = new Float32Array(pos.count);
        const bzArr = new Float32Array(pos.count);
        for (let i = 0; i < pos.count; i++) {
          tmpV.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(meshToBody);
          const by = -tmpV.z, bz = tmpV.y;
          byArr[i] = by; bzArr[i] = bz;
          if (by < yMin) yMin = by;
          if (by > yMax) yMax = by;
          if (bz < zMin) zMin = bz;
          if (bz > zMax) zMax = bz;
        }
        const uvs = new Float32Array(pos.count * 2);
        const dy = Math.max(1e-4, yMax - yMin), dz = Math.max(1e-4, zMax - zMin);
        for (let i = 0; i < pos.count; i++) {
          uvs[i * 2] = (byArr[i] - yMin) / dy;
          uvs[i * 2 + 1] = 1.0 - (bzArr[i] - zMin) / dz;
        }
        crackedGeom.setAttribute('uv', new T.BufferAttribute(uvs, 2));
        mesh.geometry = crackedGeom;

        crackedMat = cloneToNodeMaterial(T, origMat);
        crackedMat.transparent = true;
        crackUniform = TSL.uniform(0.0);
        const wsMeshToBody = threeToBlender.clone().multiply(rootInvInit).multiply(mesh.matrixWorld);
        const wsBodyToMesh = wsMeshToBody.clone().invert();
        wsRainUniforms = attachTslWindscreen(T, TSL, crackedMat, mainBank, {
          meshToBody: wsMeshToBody,
          bodyToMesh: wsBodyToMesh,
          crackUniform,
          crackTex,
          glintTex,
          crackLociArr,
          windowRain,
          envCubeTex,
        });
        if (crackedGeom.attributes.laminate) finishWindscreen(TSL, crackedMat);
        mesh.material = crackedMat;
      } else if (idx > 0 && origMat) {
        if (TSL && windowRain?.sampleSideWindowFluidTsl) {
          crackedGeom = origGeom.clone();
          const toBody = rootInvInit.clone().multiply(mesh.matrixWorld);
          const rainUV = paneRainUV(T, origGeom.attributes.position, toBody, idx === 7);
          crackedGeom.setAttribute('uv', new T.BufferAttribute(rainUV, 2));
          mesh.geometry = crackedGeom;
          // Only stretch across the full 1.68 m side atlas when the pane itself spans >1.15 m
          // (avoids 2.1x horizontal raindrop squash on single cab doors like Sierra & Bison).
          origGeom.computeBoundingBox();
          const paneSpanX = origGeom.boundingBox ? (origGeom.boundingBox.max.x - origGeom.boundingBox.min.x) : 0.84;
          const useFullDoor = fleet && idx !== 7 && paneSpanX > 1.15;
          crackedGeom.setAttribute('rainUV', new T.BufferAttribute(sideAtlasUV(rainUV, idx, useFullDoor), 2));
          // Share the optical nodes, never the fracture state or material.
          rainSideMat = cloneToNodeMaterial(T, origMat);
          rainSideMat.transparent = true;
          const key = [origMat.color.r, origMat.color.g, origMat.color.b, origMat.opacity].join('/');
          if (!wetGlass.has(key)) {
            attachTslSideWindowRain(T, TSL, rainSideMat, {windowRain, envCubeTex});
            const {colorNode, opacityNode, roughnessNode, normalNode} = rainSideMat;
            wetGlass.set(key, {colorNode, opacityNode, roughnessNode, normalNode});
          } else {
            Object.assign(rainSideMat, wetGlass.get(key));
          }
          mesh.material = rainSideMat;
        }
        // Brief 28 ms high-speed tempered-glass craze flash material + retained 3D perimeter teeth!
        crazeMat = new T.MeshStandardMaterial({
          color: 0xeaf6ff,
          emissive: 0x3b6078,
          roughness: 0.22,
          metalness: 0.1,
          transparent: true,
          opacity: 0.82,
        });
        sealTeeth = createRetainedSealTeeth(T, mesh);
      }
      let localCenter = new T.Vector3();
      if (origGeom?.attributes?.position) {
        origGeom.computeBoundingBox();
        if (origGeom.boundingBox) origGeom.boundingBox.getCenter(localCenter);
      }
      return {
        mesh,
        origMat,
        origGeom,
        crackedMat,
        crackedGeom,
        rainSideMat,
        crazeMat,
        sealTeeth,
        crackUniform,
        localCenter,
        state: 0,
        crazeUntilMs: 0,
      };
    });

    function applyGlazing(glazing, state, nowMs) {
      if (!glazing || !glazing.length) return;
      let anyReset = false;
      const spd = state.current?.[3] ?? 0;
      const yaw = state.current?.[2] ?? 0;
      const carVelWorld = { x: Math.cos(yaw) * spd, y: 0, z: -Math.sin(yaw) * spd };
      for (let i = 0; i < glazingPanes.length && i < glazing.length; i++) {
        const pane = glazingPanes[i];
        if (!pane) continue;
        const next = glazing[i] | 0;
        if (i === 0) {
          pane.state = next;
          const isCracked = next === 1;
          if (pane.crackUniform) pane.crackUniform.value = isCracked ? 1.0 : 0.0;
          // Sync PVB sag loci uniforms directly from Rust fracture origins!
          const cbuf = state.windscreenCracks;
          const cnt = isCracked && cbuf ? Math.min(4, Math.floor(cbuf.length / 3)) : 0;
          for (let li = 0; li < 4; li++) {
            if (li < cnt) crackLociArr[li].set(cbuf[li * 3], cbuf[li * 3 + 1], cbuf[li * 3 + 2], 1.0);
            else crackLociArr[li].set(0.5, 0.5, 0.0, 0.0);
          }
          const res = crackLayer?.redraw(cbuf, isCracked);
          if (res?.newLocus) {
            glassDebris.spawnWindscreenSpall(pane.mesh, carVelWorld, pane.localCenter, res.newLocus[2]);
          }
          pane.mesh.visible = true;
          continue;
        }
        if (next !== pane.state) {
          const prev = pane.state;
          pane.state = next;
          if (next >= 2 && prev < 2) {
            // 28 ms high-speed stress-wave craze flash before explosive cuboidal shatter!
            pane.crazeUntilMs = nowMs + 28;
            if (pane.crazeMat) pane.mesh.material = pane.crazeMat;
            pane.mesh.visible = true;
            pane.sealTeeth?.setVisible(true);
            glassDebris.spawnTemperedShatter(pane.mesh, carVelWorld, pane.localCenter);
          } else if (next === 0 && prev >= 2) {
            pane.crazeUntilMs = 0;
            pane.mesh.material = pane.rainSideMat ?? pane.origMat;
            pane.mesh.visible = true;
            pane.sealTeeth?.setVisible(false);
            anyReset = true;
          }
        }
        if (pane.state >= 2 && pane.crazeUntilMs > 0 && nowMs >= pane.crazeUntilMs) {
          pane.crazeUntilMs = 0;
          pane.mesh.visible = false;
          pane.mesh.material = pane.rainSideMat ?? pane.origMat;
        }
      }
      if (anyReset) glassDebris.clear();
    }

    const fleetArms = fleet && glazingPanes[0] ? fitWiperArms(T, glazingPanes[0].mesh) : null;
    // Hide static showroom Coach_Wipers while animated live wiper arms sweep the glass.
    let staticWipers = null;
    if (fleetArms && glazingPanes[0]?.mesh) {
      let ancestor = glazingPanes[0].mesh;
      while (ancestor.parent && !ancestor.getObjectByName('Coach_Wipers')) ancestor = ancestor.parent;
      staticWipers = ancestor.getObjectByName('Coach_Wipers') ?? null;
      if (staticWipers) staticWipers.visible = false;
    }
    return {
      fleetArms,
      glazingPanes,
      apply(state, nowMs) {
        applyGlazing(state.glazing, state, nowMs);
        glassDebris.step(nowMs);
      },
      setGlassRain(rainAmount = 0, speedMps = 0, dtSec = 0.016) {
        if (!wsRainUniforms) return;
        wsRainElapsed += Math.min(0.05, Math.max(0, dtSec || 0));
        wsRainUniforms.uRainTime.value = wsRainElapsed;
        wsRainUniforms.uRainGlass.value = Math.max(0, Math.min(1, rainAmount));
        wsRainUniforms.uCarSpeed.value = Number(speedMps) || 0;
      },
      dispose() {
        fleetArms?.dispose();
        if (staticWipers) staticWipers.visible = true;
        for (const pane of glazingPanes) {
          if (!pane) continue;
          pane.mesh.visible = true;
          pane.mesh.geometry = pane.origGeom;
          pane.mesh.material = pane.origMat;
          pane.crackedMat?.dispose?.();
          pane.crackedGeom?.dispose?.();
          pane.rainSideMat?.dispose?.();
          pane.crazeMat?.dispose?.();
          pane.sealTeeth?.dispose?.();
        }
        crackLayer?.dispose?.();
      },
    };
  }
  const glass = bindGlazing(parts, mainBank, rootInvInit);
  const {glazingPanes} = glass;

  // Bind exterior front/rear lamp meshes for per-corner failure darkening (sharing GPU-deform material!).
  const lampGroups = [
    { ids: ['asti.asset07/Nose_Lamps'], leftIdx: 0, rightIdx: 1 },
    {
      ids: [
        'asti.asset07/Tail_Lenses',
        'asti.asset07/Tail_Stop_Lamps',
        'asti.asset07/Tail_Indicators',
        'asti.asset07/Tail_Reverse',
      ],
      leftIdx: 2,
      rightIdx: 3,
    },
  ];
  const lampMeshes = [];
  for (const grp of lampGroups) {
    for (const id of grp.ids) {
      for (const mesh of collectOwnedMeshes(parts.get(id))) {
        const origGeom = mesh.geometry;
        const clonedGeom = origGeom.clone();
        mesh.geometry = clonedGeom;
        const gpuRec = gpuMatByMesh.get(mesh);
        const cloneMatOrArr = m => (Array.isArray(m) ? m.map(x => (x?.clone ? x.clone() : x)) : (m?.clone ? m.clone() : m));
        const origLampMat = gpuRec ? gpuRec.origMat : mesh.material;
        const activeMat = gpuRec ? gpuRec.clonedMat : cloneMatOrArr(mesh.material);
        if (activeMat) {
          const list = Array.isArray(activeMat) ? activeMat : [activeMat];
          for (const m of list) {
            if (m) {
              m.vertexColors = true;
              m.needsUpdate = true;
            }
          }
          mesh.material = activeMat;
        }
        const pos = clonedGeom.attributes.position;
        const colors = new Float32Array(pos.count * 3).fill(1);
        clonedGeom.setAttribute('color', new T.BufferAttribute(colors, 3));
        const meshToBody = rootInvInit.clone().multiply(mesh.matrixWorld);
        const isLeft = new Uint8Array(pos.count);
        for (let i = 0; i < pos.count; i++) {
          tmpV.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(meshToBody);
          isLeft[i] = -tmpV.z >= 0 ? 1 : 0;
        }
        lampMeshes.push({
          mesh,
          origGeom,
          clonedGeom,
          sharedGpuMat: !!gpuRec,
          origMat: origLampMat,
          activeMat,
          isLeft,
          leftIdx: grp.leftIdx,
          rightIdx: grp.rightIdx,
        });
      }
    }
  }

  const lastLamps = [-1, -1, -1, -1];
  const quarterMarks = [];
  function clearQuarterMarks() {
    for (const {mesh, origMat, clonedMat} of quarterMarks) {
      mesh.material = origMat;
      if (clonedMat !== origMat) clonedMat.dispose();
    }
    quarterMarks.length = 0;
  }
  function syncQuarterMarks() {
    clearQuarterMarks();
    const kit = car.getObjectByName('DERBY_BRUISER_KIT');
    for (const mesh of kit?.children ?? []) {
      if (!mesh.name.startsWith('Bruiser_Quarter_Stencil_')) continue;
      mesh.updateMatrix();
      const toBody = threeToBlender.clone().multiply(mesh.matrix);
      const rec = attachGpuDeformMaterial(T, TSL, mesh, mainBank, toBody, toBody.clone().invert(), false);
      if (rec) quarterMarks.push(rec);
    }
  }
  let stencilVersion = -1;
  let lastBodyRevision = -1;
  let lastImpressionLen = -1;
  let lastChassisRevision = -1;
  const activeNodesBuf = new Float32Array(MAX_NODES * 6);
  let activeNodeCount = 0;
  const selectNodes = strongestOffsets(MAX_NODES);
  const selectDents = strongestOffsets(MAX_IMPS);

  function closureNearActiveNodes(d) {
    if (activeNodeCount === 0) return false;
    const [x0, x1, y0, y1, z0, z1] = d.bodyBounds;
    const pad = 0.46;
    for (let k = 0; k < activeNodeCount; k++) {
      const o = k * 6;
      const nx = activeNodesBuf[o], ny = activeNodesBuf[o + 1], nz = activeNodesBuf[o + 2];
      if (nx >= x0 - pad && nx <= x1 + pad && ny >= y0 - pad && ny <= y1 + pad && nz >= z0 - pad && nz <= z1 + pad) {
        return true;
      }
    }
    return false;
  }

  const wheelHubs = ['FL', 'FR', 'RL', 'RR'].map(key => car.getObjectByName('Upright_' + key));
  const tyreCarInv = new T.Matrix4();
  const doorToCar = new T.Matrix4();
  const carToDoor = new T.Matrix4();
  const tyreVert = new T.Vector3();
  const tyreAxis = new T.Vector3();
  const sillBox = new T.Box3();
  const doorCheckPt = new T.Vector3();

  function applyDoorSkin(d, buf, base, nodes, nodeN, state = null, currMask = 7) {
    const [b0, b1, c0, c1] = d.bounds;
    const [a0, a1] = d.gridAxes;
    const [ix, iy, iz] = d.inwardDir;
    const FRAME_R = 0.46;
    const FRAME_R2 = FRAME_R * FRAME_R;
    d.hadFrameDeform = nodeN > 0;
    // The bonnet is one sheet with a fixed rear hinge. Sample the
    // crossmember at its leading edge, then distribute shortening along
    // the skin. A local radial falloff shorter than the crush distance
    // inverts the triangles and threads the latch through the air intake.
    const bonnet = d.key === 'Bonnet';
    // Resolve contact only on a damage revision. Carry the last attached
    // frame through detachment, just like the frozen chassis node field.
    // The block rotates on its mounts, so world height isn't its top face.
    if (bonnet && mainBank.engineFace && d.releasedCount < 0) {
      heldAgainstBlock = nodeN > 0;
      if (heldAgainstBlock) {
        engine.updateWorldMatrix(true, false);
        bonnetToEngine.copy(engine.matrixWorld).invert().multiply(d.owner.matrixWorld);
      }
    }
    const m = bonnet && heldAgainstBlock ? bonnetToEngine.elements : null;
    const bounds = m && block.geometry.boundingBox;
    // Prepare swept (buckled + bulged) tyre exclusion cylinders for attached closures so
    // crushed hatches and rear/front doors wrap around the tyres instead of cutting into them.
    const layout = car.userData.wheelLayout;
    let wheelCyls = null;
    if (currMask > 0 && nodeN > 0 && layout && wheelHubs.every(Boolean)) {
      car.updateWorldMatrix(true, false);
      d.owner.updateWorldMatrix(true, false);
      tyreCarInv.copy(car.matrixWorld).invert();
      doorToCar.copy(tyreCarInv).multiply(d.owner.matrixWorld);
      carToDoor.copy(doorToCar).invert();
      const corners = state?.corners;
      const cStride = state?.cornerStride || 0;
      wheelCyls = wheelHubs.map((hub, wi) => {
        let buckle = 0, bulge = 0;
        if (corners && cStride >= 16 && corners.length >= (wi + 1) * cStride) {
          const cb = wi * cStride;
          buckle = Math.max(0, corners[cb + 14] || 0);
          bulge = computeTyreBulgeM(layout.radiusM, corners[cb + 1], corners[cb + 9]);
        }
        const sinB = Math.sin(buckle), cosB = Math.cos(buckle);
        const effR = Math.hypot(layout.radiusM, layout.widthM * 0.5 * sinB) + 0.016;
        const effHalf = layout.widthM * 0.5 * cosB + layout.radiusM * sinB + bulge + 0.014;
        tyreAxis.set(0, 0, 1).applyQuaternion(hub.quaternion).normalize();
        return {
          cx: hub.position.x, cy: hub.position.y, cz: hub.position.z,
          ax: tyreAxis.x, ay: tyreAxis.y, az: tyreAxis.z,
          invR2: 1 / (effR * effR), invH2: 1 / (effHalf * effHalf),
        };
      });
    }
    for (const { geom, restBlender, restBody, bodyToMesh, isInner } of d.meshes) {
      const pos = geom.attributes.position;
      const bm = bodyToMesh.elements;
      for (let i = 0; i < pos.count; i++) {
        const rx = restBlender[i * 3], ry = restBlender[i * 3 + 1], rz = restBlender[i * 3 + 2];
        const uVal = a0 === 0 ? rx : a0 === 1 ? ry : rz;
        const vVal = a1 === 0 ? rx : a1 === 1 ? ry : rz;
        const dent = evalBilinear(buf, base + 15, b0, b1, c0, c1, uVal, vVal);
        const absD = Math.abs(dent);
        const crease = (!isInner && absD > 0.008) ? (1 + 0.06 * Math.sin(uVal * 20 + vVal * 24)) : 1;
        let dScaled = dent * crease;
        if (isInner && absD > 0.004) {
          dScaled = dent < 0 ? dent * 0.90 : dent * 1.12;
        }
        let xT = rx + ix * dScaled;
        let yT = rz + iz * dScaled;
        let zT = -(ry + iy * dScaled);

        if (nodeN > 0) {
          const bx = restBody[i * 3], by = restBody[i * 3 + 1], bz = restBody[i * 3 + 2];
          let dxB = 0, dyB = 0, dzB = 0, wSum = 0;
          for (let k = 0; k < nodeN; k++) {
            const o = k * 6;
            const nx = (bonnet ? d.bodyBounds[1] : bx) - nodes[o];
            const ny = by - nodes[o + 1];
            const nz = (bonnet ? d.bodyBounds[4] - .16 : bz) - nodes[o + 2];
            const d2 = nx * nx + ny * ny + nz * nz;
            if (d2 >= FRAME_R2) continue;
            const u = 1 - Math.sqrt(d2) / FRAME_R;
            const w = u * u * (3 - 2 * u);
            dxB += nodes[o + 3] * w;
            dyB += nodes[o + 4] * w;
            dzB += nodes[o + 5] * w;
            wSum += w;
          }
          if (wSum > 1) {
            const inv = 1 / wSum;
            dxB *= inv; dyB *= inv; dzB *= inv;
          }
          const mag = Math.hypot(dxB, dyB, dzB);
          if (mag > 0.004) {
            const travel = Math.max(0, Math.min(1, rx / b1));
            const innerMul = bonnet ? travel * travel * (2 - travel) : isInner ? 0.92 : 1.0;
            const sc = (mag > 0.52 ? 0.52 / mag : 1.0) * innerMul;
            const sx = dxB * sc, sy = dyB * sc, sz = dzB * sc;
            xT += bm[0] * sx + bm[4] * sy + bm[8] * sz;
            yT += bm[1] * sx + bm[5] * sy + bm[9] * sz;
            zT += bm[2] * sx + bm[6] * sy + bm[10] * sz;
          }
        }
        if (m && rx > .05) {
          // Let the sheet fold over the block, retaining the original
          // shortening, side shear and ordering of the laminated layers.
          // Taper the response beyond the cast edges for the span between
          // vertices. Keep the rear hinge line fixed.
          const x = m[0]*xT + m[4]*yT + m[8]*zT + m[12];
          const y = m[1]*xT + m[5]*yT + m[9]*zT + m[13];
          const z = m[2]*xT + m[6]*yT + m[10]*zT + m[14];
          const edge = Math.max(0, x-bounds.max.x, bounds.min.x-x,
            z-bounds.max.z, bounds.min.z-z);
          const gap = bounds.max.y + .043 - y;
          if (gap > 0 && edge < .17) {
            const span = Math.min(1, (rx-.05)/.22, (.17-edge)/.12);
            const lift = gap * .86 * span * span * (3-2*span);
            xT += m[1]*lift;
            yT += m[5]*lift;
            zT += m[9]*lift;
          }
        }
        if (wheelCyls) {
          tyreVert.set(xT, yT, zT).applyMatrix4(doorToCar);
          const wi = (tyreVert.x > 0 ? 0 : 2) + (tyreVert.z < 0 ? 0 : 1);
          const cyl = wheelCyls[wi];
          const dx = tyreVert.x - cyl.cx, dy = tyreVert.y - cyl.cy, dz = tyreVert.z - cyl.cz;
          const along = dx * cyl.ax + dy * cyl.ay + dz * cyl.az;
          const d2 = dx * dx + dy * dy + dz * dz;
          const axialSq = along * along;
          const radSq = Math.max(0, d2 - axialSq);
          const reach = Math.max(radSq * cyl.invR2, axialSq * cyl.invH2);
          if (reach < 1.0 && reach > 1e-8) {
            const scale = 1 / Math.sqrt(reach);
            tyreVert.set(cyl.cx + dx * scale, cyl.cy + dy * scale, cyl.cz + dz * scale).applyMatrix4(carToDoor);
            xT = tyreVert.x; yT = tyreVert.y; zT = tyreVert.z;
          }
        }
        pos.setXYZ(i, xT, yT, zT);
      }
      pos.needsUpdate = true;
      geom.computeVertexNormals();
    }
  }

  // O(36 + 24) uniform upload ONLY — ZERO CPU vertex loops, ZERO GC, < 0.05 ms on crash frames!
  function updateBodyDeformUniforms(
    impressions,
    impStride,
    revision,
    bumperBuf,
    bumperStride,
    chassisNodes,
    chassisNodeStride,
    chassisRevision,
  ) {
    const impLen = impressions ? impressions.length : 0;
    const cRev = chassisRevision ?? 0;
    if (revision === lastBodyRevision && impLen === lastImpressionLen && cRev === lastChassisRevision) return;
    const isReset = (revision === 0 || impLen === 0) && cRev === 0;
    lastBodyRevision = revision;
    lastImpressionLen = impLen;
    lastChassisRevision = cRev;

    if (isReset) {
      resetTslDeformBank(mainBank);
      resetTslDeformBank(bumperBanks[0]);
      resetTslDeformBank(bumperBanks[1]);
      bumperFrozen[0] = false;
      bumperFrozen[1] = false;
      activeNodeCount = 0;
      return;
    }

    if (mainBank.engineFace) {
      writeEngineFace(mainBank.engineFace.value, mountAxis, engine, block.geometry.boundingBox);
    }
    // Pack only the top MAX_NODES (24) most-displaced chassis nodes (> 3 mm) into GPU uniforms
    // and into the compact activeNodesBuf for zero-overhead closure checks!
    let nOut = 0;
    if (chassisNodes && chassisNodeStride >= 6) {
      for (const nb of selectNodes(chassisNodes, chassisNodeStride, 9e-6)) {
        const rx = chassisNodes[nb], ry = chassisNodes[nb + 1], rz = chassisNodes[nb + 2];
        const dx = chassisNodes[nb + 3], dy = chassisNodes[nb + 4], dz = chassisNodes[nb + 5];
        mainBank.nodeRestArr[nOut].set(rx, ry, rz, 0);
        mainBank.nodeDispArr[nOut].set(dx, dy, dz, 0);
        const o = nOut * 6;
        activeNodesBuf[o] = rx; activeNodesBuf[o + 1] = ry; activeNodesBuf[o + 2] = rz;
        activeNodesBuf[o + 3] = dx; activeNodesBuf[o + 4] = dy; activeNodesBuf[o + 5] = dz;
        nOut++;
      }
    }
    mainBank.uNodeCount.value = nOut;
    activeNodeCount = nOut;

    // Pack localized shape-aware contact impressions into GPU uniforms.
    let iOut = 0;
    if (impressions && impStride >= 8) {
      for (const b of selectDents(impressions, impStride)) {
        mainBank.impPosArr[iOut].set(impressions[b], impressions[b + 1], impressions[b + 2], impressions[b + 6]);
        mainBank.impDispArr[iOut].set(impressions[b + 3], impressions[b + 4], impressions[b + 5], impressions[b + 7]);
        const spanZ = impStride >= 10 ? impressions[b + 8] : 0.45;
        const shapeKind = impStride >= 10 ? impressions[b + 9] : 0.0;
        mainBank.impShapeArr[iOut].set(spanZ, shapeKind, 0, 0);
        iOut++;
      }
    }
    mainBank.uImpCount.value = iOut;

    // Mirror to Front/Rear bumper uniform banks while attached; freeze permanently once released!
    for (let bi = 0; bi < 2; bi++) {
      if (bumperFrozen[bi]) continue;
      copyTslDeformBank(bumperBanks[bi], mainBank);
      if (bumperBuf && bumperStride >= 16 && bumperBuf[bi * bumperStride] >= 1) {
        bumperFrozen[bi] = true;
      }
    }
  }

  function applyBumpers(state, alpha) {
    if (!state.bumpers || !state.bumperCount || !state.bumperStride) return;
    const stride = state.bumperStride;
    const prevBuf = state.prevBumpers ?? state.bumpers;
    const currBuf = state.bumpers;
    for (let i = 0; i < bumpers.length && i < state.bumperCount; i++) {
      const b = bumpers[i];
      if (!b) continue;
      const base = i * stride;
      const prevState = prevBuf[base];
      const currState = currBuf[base];
      if (currState === 0) {
        if (b.lastState !== 0) {
          b.restMatrix.decompose(b.owner.position, b.owner.quaternion, b.owner.scale);
          b.owner.updateMatrix();
          b.owner.updateWorldMatrix(false, true);
          b.lastState = 0;
        }
        continue;
      }
      b.lastState = currState;
      const t = prevState !== currState ? 1 : alpha;
      blenderToMatrix4(T, matB, currBuf, base);
      if (t < 1 && prevBuf !== currBuf) {
        blenderToMatrix4(T, matA, prevBuf, base);
        matA.decompose(posA, quatA, scaleA);
        matB.decompose(posB, quatB, scaleB);
        posA.lerp(posB, t);
        quatA.slerp(quatB, t);
        matB.compose(posA, quatA, scaleB);
      }
      b.parent.updateWorldMatrix(true, false);
      localMat.copy(b.parent.matrixWorld).invert().multiply(matB);
      localMat.decompose(b.owner.position, b.owner.quaternion, b.owner.scale);
      b.owner.updateMatrix();
      b.owner.updateWorldMatrix(false, true);
    }
  }

  function applyMirrors(mirrorsBuf) {
    if (!mirrorsBuf || mirrorsBuf.length < 2) return;
    for (let i = 0; i < 2; i++) {
      const intact = mirrorsBuf[i] > 0 ? 1 : 0;
      if (intact === lastMirrors[i]) continue;
      lastMirrors[i] = intact;
      if (mirrorPivots[i]) mirrorPivots[i].visible = intact === 1;
    }
  }

  function applyLamps(lamps) {
    if (!lamps || lamps.length < 4) return;
    let changed = false;
    for (let i = 0; i < 4; i++) {
      const v = lamps[i] ? 1 : 0;
      if (v !== lastLamps[i]) {
        lastLamps[i] = v;
        changed = true;
      }
    }
    if (!changed) return;
    for (const lm of lampMeshes) {
      const lFail = lastLamps[lm.leftIdx] === 1;
      const rFail = lastLamps[lm.rightIdx] === 1;
      const col = lm.clonedGeom.attributes.color;
      for (let i = 0; i < col.count; i++) {
        const failed = lm.isLeft[i] ? lFail : rFail;
        const c = failed ? 0.14 : 1.0;
        col.setXYZ(i, c, c, c);
      }
      col.needsUpdate = true;
    }
  }

  return {
    bindCoachwork() {
      for (const door of doors) door.syncCoach();
      return deformCoachwork(T, TSL, car, mainBank);
    },
    bindFleetGlass(panes, bank, inverse) {
      const glazings = new Map();
      for (const [idx, mesh] of panes) glazings.set(GLAZING_IDS[idx], mesh);
      return bindGlazing(glazings, bank, inverse, true);
    },
    setFxQuality(q) {
      glassDebris.setFxQuality(q);
    },
    prewarm(enable) {
      if (enable) {
        mainBank.uNodeCount.value = 1;
        mainBank.nodeRestArr[0].set(1.9, 0, 0.4, 0);
        mainBank.nodeDispArr[0].set(-0.002, 0, 0, 0);
        mainBank.uImpCount.value = 1;
        mainBank.impPosArr[0].set(1.9, 0, 0.4, 0.25);
        mainBank.impDispArr[0].set(-0.002, 0, 0, 0);
        copyTslDeformBank(bumperBanks[0], mainBank);
        copyTslDeformBank(bumperBanks[1], mainBank);
        if (glazingPanes[0]?.crackUniform) glazingPanes[0].crackUniform.value = 0.02;
        // Prewarm tempered-glass craze flash material + retained seal teeth at boot so first crash NEVER freezes Safari!
        for (let i = 1; i < glazingPanes.length; i++) {
          const gp = glazingPanes[i];
          if (!gp) continue;
          if (gp.crazeMat && gp.mesh) {
            gp.__prewarmOrigMat = gp.mesh.material;
            gp.mesh.material = gp.crazeMat;
            if (gp.sealTeeth) gp.sealTeeth.visible = true;
            break;
          }
        }
        glassDebris.prewarm(true);
      } else {
        resetTslDeformBank(mainBank);
        resetTslDeformBank(bumperBanks[0]);
        resetTslDeformBank(bumperBanks[1]);
        if (glazingPanes[0]?.crackUniform) glazingPanes[0].crackUniform.value = 0.0;
        for (let i = 1; i < glazingPanes.length; i++) {
          const gp = glazingPanes[i];
          if (!gp) continue;
          if (gp.__prewarmOrigMat && gp.mesh) {
            gp.mesh.material = gp.__prewarmOrigMat;
            gp.__prewarmOrigMat = null;
          }
          if (gp.sealTeeth) gp.sealTeeth.visible = false;
        }
        glassDebris.prewarm(false);
        lastBodyRevision = -1;
        lastChassisRevision = -1;
      }
    },
    apply(state, poseInfo, nowMs = performance.now()) {
      if (!state.doors || !state.doorCount || !state.doorStride) return;

      // Update compact active-node GPU uniforms FIRST so closure broad-phase uses fresh activeNodesBuf!
      if (state.impact?.length >= 11) {
        updateBodyDeformUniforms(
          state.impressions,
          state.impressionStride ?? 8,
          state.impact[10],
          state.bumpers,
          state.bumperStride ?? 16,
          state.chassisNodes,
          state.chassisNodeStride ?? 6,
          state.chassisRevision ?? 0,
        );
      }

      if (stencilVersion !== car.userData.stencilVersion) {
        stencilVersion = car.userData.stencilVersion;
        for (const door of doors) door.syncMark();
        syncQuarterMarks();
      }
      if (activeNodeCount || mainBank.uImpCount.value) mainBank.updateTyres?.(state);
      const stride = state.doorStride;
      const prevBuf = state.prevDoors ?? state.doors;
      const currBuf = state.doors;
      const alpha = poseInfo.topoChanged ? 1 : state.alpha;
      const cRev = state.chassisRevision ?? 0;

      for (let i = 0; i < doors.length && i < state.doorCount; i++) {
        const d = doors[i];
        const base = i * stride;
        const prevMask = prevBuf[base + 1];
        const currMask = currBuf[base + 1];
        const revision = currBuf[base + 2];

        const t = prevMask !== currMask ? 1 : alpha;
        blenderToMatrix4(T, matB, currBuf, base);
        if (t < 1 && prevBuf !== currBuf) {
          blenderToMatrix4(T, matA, prevBuf, base);
          matA.decompose(posA, quatA, scaleA);
          matB.decompose(posB, quatB, scaleB);
          posA.lerp(posB, t);
          quatA.slerp(quatB, t);
          matB.compose(posA, quatA, scaleB);
        }
        d.parent.updateWorldMatrix(true, false);
        localMat.copy(d.parent.matrixWorld).invert().multiply(matB);
        localMat.decompose(d.owner.position, d.owner.quaternion, d.owner.scale);
        d.owner.updateMatrix();
        d.owner.updateWorldMatrix(false, true);

        // Keep hanging side doors from slicing straight through a fitted exterior Sill guard.
        if (i < 4 && currMask > 0 && currMask < 7) {
          const sideSign = i % 2 === 0 ? -1 : 1;
          const sills = car.getObjectsByProperty('name', 'Sill guard');
          const guard = sills.find(s => s.visible && Math.sign(s.position.z) === sideSign);
          const outer = d.meshes[0]?.mesh;
          if (guard && outer) {
            guard.updateWorldMatrix(true, true);
            sillBox.setFromObject(guard);
            const posAttr = outer.geometry.attributes.position;
            let maxOutPush = 0;
            for (let vi = 0; vi < posAttr.count; vi++) {
              doorCheckPt.fromBufferAttribute(posAttr, vi).applyMatrix4(outer.matrixWorld);
              if (sillBox.containsPoint(doorCheckPt)) {
                const needZ = sideSign < 0
                  ? (doorCheckPt.z - sillBox.min.z + 0.012)
                  : (sillBox.max.z - doorCheckPt.z + 0.012);
                if (needZ > maxOutPush) maxOutPush = needZ;
              }
            }
            if (maxOutPush > 0) {
              // Swing hanging door outward around its vertical hinge edge to clear the solid sill rail.
              const swingAngle = sideSign * Math.min(0.65, Math.atan2(maxOutPush, 0.45));
              d.owner.rotateY(swingAngle);
              d.owner.position.z += sideSign * Math.min(0.06, maxOutPush * 0.35);
              d.owner.updateMatrix();
              d.owner.updateWorldMatrix(false, true);
            }
          }
        }

        // Preserve the frame crease at separation. Subsequent ground hits
        // can change the panel modes but must never re-skin it against the
        // moving car, or erase its permanent fold on a paint change.
        const release = currMask === 0 && d.releasedCount < 0;
        if (release) {
          d.releasedNodes.set(activeNodesBuf);
          d.releasedCount = activeNodeCount;
        } else if (currMask > 0) {
          d.releasedCount = -1;
        }
        const frameChanged = currMask > 0 && cRev !== d.lastBodyRev;
        const needsFrameUpdate = frameChanged && (d.hadFrameDeform || closureNearActiveNodes(d));
        if (revision !== d.lastRevision || needsFrameUpdate || release) {
          if (currMask > 0) applyDoorSkin(d, currBuf, base, activeNodesBuf, activeNodeCount, state, currMask);
          else applyDoorSkin(d, currBuf, base, d.releasedNodes, d.releasedCount, state, currMask);
          d.lastRevision = revision;
        }
        if (currMask > 0 || cRev === 0) d.lastBodyRev = cRev;
      }

      applyBumpers(state, alpha);
      applyMirrors(state.mirrors);
      glass.apply(state, nowMs);
      applyLamps(state.lamps);
    },
    setGlassRain: glass.setGlassRain,
    setPaintEnvironment(wetness = 0, sunDirVec = null, rainIntensity = 0, dtSec = 0.016, { mudLevel = 0, dustLevel = 0, speed = 0, panels, streak = 0, deposits, daylight } = {}) {
      if (!paintEnv) return;
      paintEnv.uWetness.value = Math.max(0, Math.min(1, wetness || 0));
      paintEnv.uRainIntensity.value = Math.max(0, Math.min(1.5, rainIntensity || 0));
      paintEnv.uRunoff.value += Math.min(0.05, Math.max(0, dtSec || 0)) * Math.min(45, Math.max(-15, speed)) * 0.011;
      paintEnv.uRainTime.value += Math.min(0.05, Math.max(0, dtSec || 0));
      const layer = deposits;
      paintEnv.uWinter.value.set(layer?.snow ?? 0,layer?.slush ?? 0,layer?.frost ?? 0);
      if (layer?.channels) paintEnv.uChannels.value.fromArray(layer.channels);
      else paintEnv.uChannels.value.setScalar(0);
      if (panels) paintEnv.uPanelMud.value.fromArray(panels);
      else paintEnv.uPanelMud.value.setScalar(mudLevel);
      paintEnv.uStreak.value = streak;
      paintEnv.uMudLevel.value = Math.max(0, Math.min(1, mudLevel || 0));
      paintEnv.uDustLevel.value = Math.max(0, Math.min(1, dustLevel || 0));
      if (sunDirVec) paintEnv.uSunDir.value.copy(sunDirVec).normalize();
      if (typeof daylight === 'number') paintEnv.uDaylight.value = Math.max(0, Math.min(1, daylight));
    },
    recordPaintTransfer(lx, ly, lz, hexColor, radius = 0.34, intensity = 0.85) {
      stampPaintTransfer(T, mainBank, lx, ly, lz, hexColor, radius, intensity);
      if (lx > 1.0 && !bumperFrozen[0]) stampPaintTransfer(T, bumperBanks[0], lx, ly, lz, hexColor, radius, intensity);
      if (lx < -1.0 && !bumperFrozen[1]) stampPaintTransfer(T, bumperBanks[1], lx, ly, lz, hexColor, radius, intensity);
    },
    clearPaintTransfers() {
      clearPaintTransfers(mainBank);
      clearPaintTransfers(bumperBanks[0]);
      clearPaintTransfers(bumperBanks[1]);
    },
    dispose() {
      for (const d of doors) {
        d.restMatrix.decompose(d.owner.position, d.owner.quaternion, d.owner.scale);
        d.owner.matrix.copy(d.restMatrix);
        d.owner.matrixWorldNeedsUpdate = true;
        for (const m of d.meshes) {
          m.mesh.geometry = m.orig;
          if (m.clonedMat) {
            m.mesh.material = m.origMat;
            m.clonedMat.dispose();
          }
          m.geom.dispose();
        }
      }
      for (const b of bumpers) {
        if (!b) continue;
        b.restMatrix.decompose(b.owner.position, b.owner.quaternion, b.owner.scale);
        b.owner.matrix.copy(b.restMatrix);
        b.owner.matrixWorldNeedsUpdate = true;
      }
      for (const mp of mirrorPivots) {
        if (mp) mp.visible = true;
      }
      clearQuarterMarks();
      for (const rec of gpuMatRecords) {
        rec.mesh.material = rec.origMat;
        if (Array.isArray(rec.clonedMat)) {
          for (const m of rec.clonedMat) m?.dispose?.();
        } else {
          rec.clonedMat?.dispose?.();
        }
      }
      glass.dispose();
      for (const lm of lampMeshes) {
        lm.mesh.geometry = lm.origGeom;
        lm.clonedGeom.dispose();
        if (!lm.sharedGpuMat) {
          lm.mesh.material = lm.origMat;
          if (Array.isArray(lm.activeMat)) {
            for (const m of lm.activeMat) m?.dispose?.();
          } else {
            lm.activeMat?.dispose?.();
          }
        }
      }
      glassDebris.dispose();
    },
  };
}
