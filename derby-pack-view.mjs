import { reflectorMap } from './vehicle-materials.mjs';
import { precipitationAt } from './shower-field.mjs';
import { stepCarGrimeLevels } from './destruction-vfx-gpu.mjs';
import { FX_SURF } from './surface-particles-gpu.mjs';
import { instanceVehicleHardware } from './vehicles/vehicle-hardware.mjs';
import { deformCoachwork } from './vehicles/coachwork.mjs';
// Pure WebGPU + TSL Multi-Car Soft-Body Destruction Derby Pack Renderer (6 Rivals).
// Each rival gets:
// - Distinct motorsport/banger paint livery + roof racing number plate
// - Live 24-node chassis + 12-impression GPU vertex deformation, GTA 6 bent-metal normals & bare-metal scuffing
// - Dynamic spinning & steering 3D wheels (`Spin_FL/FR/RL/RR` + `Upright_FL/FR`)
// - Grounded underbody contact shadow AO quad + live brake lamp illumination
// - Live smoking/burning engine-bay hazard reporting into `destructionVfxGpu`

import {
  attachTslDeform,
  clearPaintTransfers,
  bindTyreContact,
  createTslDeformBank,
  recordPaintTransfer as stampPaintTransfer,
  resetTslDeformBank,
} from './tsl-deform.mjs';
import { batchStaticMeshesByMaterial, bakeRigidColors } from './engine/static-batcher.mjs';
import { RIVAL_STRIDE, RIVAL_MOUNT_SLOT } from './instant-replay.mjs';
import { listVehicleManifests } from './vehicles/registry.mjs';
import { applyBoxProjectedUVs } from './vehicles/sculta-vehicle-rig.mjs';
import { OFFROAD_LIFT_M } from './offroad-armor.mjs';

export const DERBY_RIVAL_COUNT = 6;
export const PLAYER_LIVERY_HEX = 0x6e1518;

// Single-model multi-livery skin catalog for the player's hero Asti '89 Group-B Bruiser!
export const PLAYER_LIVERIES = [
  { id: 'oxblood',  name: 'Oxblood #88',  number: '88', hex: 0x6e1518, baseHex: '#6e1518', accent: '#ebb438', stripeStyle: 'hazard',  sponsor: 'SIERRA IRONWORKS',  roughness: 0.22, metalness: 0.16, seed: 88 },
  { id: 'carbon',   name: 'Carbon #12',   number: '12', hex: 0x16191e, baseHex: '#16191e', accent: '#e84c22', stripeStyle: 'double',  sponsor: 'BLACKTOP WRECKERS', roughness: 0.26, metalness: 0.42, seed: 12 },
  { id: 'olive',    name: 'Warhog #47',   number: '47', hex: 0x3e482b, baseHex: '#3e482b', accent: '#eab322', stripeStyle: 'hazard',  sponsor: "RUSTY'S GARAGE",    roughness: 0.36, metalness: 0.20, seed: 47 },
  { id: 'cobalt',   name: 'Cobalt #18',   number: '18', hex: 0x17418c, baseHex: '#17418c', accent: '#e63c2c', stripeStyle: 'scallop', sponsor: 'SIERRA WRECKERS',   roughness: 0.20, metalness: 0.32, seed: 18 },
  { id: 'ochre',    name: 'Hazard #73',   number: '73', hex: 0xb87c10, baseHex: '#b87c10', accent: '#181b1e', stripeStyle: 'hazard',  sponsor: 'ACE FEED & SEED',   roughness: 0.28, metalness: 0.22, seed: 73 },
  { id: 'rust',     name: 'Iron #55',     number: '55', hex: 0x9c3612, baseHex: '#9c3612', accent: '#f2e8d2', stripeStyle: 'double',  sponsor: 'FOOTHILL SALVAGE',  roughness: 0.32, metalness: 0.28, seed: 55 },
];
const MAX_RIVAL_NODES = 24;
const MAX_RIVAL_IMPS = 10;

// Slot, collision paint and race numbers follow the player vehicle registry.
// The second Rook gets a distinct silver entry and matching stencils.
export const RIVAL_LIVERIES = listVehicleManifests().map((spec, slot) => {
  const baseHex = slot === 0 ? '#8d9598' : spec.livery.paintHex;
  return { name: spec.name, number: slot === 0 ? '18' : spec.livery.number,
    baseHex, hex: parseInt(baseHex.slice(1), 16), roughness: .29, metalness: .38 };
});

// High-resolution 256x512 4-Wheel Tyre Contact Patch + Deep Underbody Ambient Occlusion Shadow!
// Anchors all 4 tyres & sills firmly to the tarmac/dirt in both direct sunlight and diffuse rain/overcast.
export function makeContactShadowTexture(T) {
  if (typeof document === 'undefined') return null;
  const W = 256, H = 512;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d', {willReadFrequently: true});
  if (!ctx) return null;
  ctx.clearRect(0, 0, W, H);

  // 1. Soft wide ambient penumbra beneath sills & bumpers
  const outer = ctx.createRadialGradient(W * 0.5, H * 0.5, 22, W * 0.5, H * 0.5, W * 0.52);
  outer.addColorStop(0.0, 'rgba(0,0,0,0.68)');
  outer.addColorStop(0.55, 'rgba(0,0,0,0.44)');
  outer.addColorStop(0.84, 'rgba(0,0,0,0.14)');
  outer.addColorStop(1.0, 'rgba(0,0,0,0.0)');
  ctx.save();
  ctx.translate(W * 0.5, H * 0.5);
  ctx.scale(0.95, 1.92);
  ctx.translate(-W * 0.5, -H * 0.5);
  ctx.fillStyle = outer;
  ctx.fillRect(0, 0, W, H);
  ctx.restore();

  // 2. Deep underbody floorpan occlusion core (crisp rounded car footprint)
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,0.52)';
  ctx.filter = 'blur(14px)';
  ctx.beginPath();
  ctx.roundRect(W * 0.19, H * 0.11, W * 0.62, H * 0.78, 34);
  ctx.fill();
  ctx.restore();

  // 3. Intense localized 4-wheel tyre contact patch shadows (FL, FR, RL, RR -> zero floating gap!)
  const wheelUVs = [
    [0.21, 0.24], // FL
    [0.79, 0.24], // FR
    [0.21, 0.76], // RL
    [0.79, 0.76], // RR
  ];
  for (const [ux, uy] of wheelUVs) {
    const cx = ux * W, cy = uy * H;
    const wg = ctx.createRadialGradient(cx, cy, 4, cx, cy, 34);
    wg.addColorStop(0.0, 'rgba(0,0,0,0.92)');
    wg.addColorStop(0.45, 'rgba(0,0,0,0.62)');
    wg.addColorStop(1.0, 'rgba(0,0,0,0.0)');
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(0.68, 1.38);
    ctx.translate(-cx, -cy);
    ctx.fillStyle = wg;
    ctx.fillRect(cx - 48, cy - 48, 96, 96);
    ctx.restore();
  }

  const tex = new T.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

// Sculta exports separate materials for painted, plated and bare trim.
// For opaque vertex-coloured parts with no textures, the UV pair is free
// to carry the exact metallic and roughness factors through the static
// batch. Do not change the original GLB, which also feeds the player rig.
export function packRivalTrim(T, TSL, mesh, materials) {
  const m = mesh.material;
  const src = mesh.geometry;
  const tint = src.attributes.color;
  if (!TSL || !m.isMeshStandardMaterial || m.isMeshPhysicalMaterial || m.isNodeMaterial ||
      !m.vertexColors || !tint || !src.attributes.normal || (tint.itemSize !== 3 && tint.itemSize !== 4) || m.transparent || m.flatShading ||
      m.alphaTest || m.emissive.r || m.emissive.g || m.emissive.b ||
      Object.values(m).some(value => value?.isTexture)) return;
  const key = m.side + '/' + tint.itemSize;
  let shared = materials.get(key);
  if (!shared) {
    shared = new T.MeshStandardNodeMaterial({vertexColors:true, side:m.side});
    shared.name = 'Rival trim';
    const finish = TSL.uv();
    shared.metalnessNode = finish.x;
    shared.roughnessNode = finish.y;
    materials.set(key, shared);
  }
  const geometry = new T.BufferGeometry();
  geometry.setIndex(src.index);
  geometry.setAttribute('position', src.attributes.position);
  geometry.setAttribute('normal', src.attributes.normal);
  const rgb = new T.BufferAttribute(new Float32Array(tint.itemSize * tint.count), tint.itemSize);
  const finish = new T.BufferAttribute(new Float32Array(2 * tint.count), 2);
  for (let i = 0; i < tint.count; i++) {
    rgb.setXYZ(i, tint.getX(i) * m.color.r, tint.getY(i) * m.color.g, tint.getZ(i) * m.color.b);
    if (tint.itemSize === 4) rgb.setW(i, tint.getW(i));
    finish.setXY(i, m.metalness, m.roughness);
  }
  geometry.setAttribute('color', rgb);
  geometry.setAttribute('uv', finish);
  mesh.geometry = geometry;
  mesh.material = shared;
}

// Live revisions use the sparse DerbyPack::write_rival_chassis ABI.
// Replay uses four compact mount vectors and the same rim suffix. Keep
// the live packet independent so returning from a seek needs no new hit.
export function syncRivalMounts(r, revision, packet, stride, slot) {
  if (revision < 0) {
    if (r.mountRevision === revision && r.replayMounts === packet) return;
    r.replayMounts = packet;
    stride = 3;
    slot = RIVAL_MOUNT_SLOT;
  } else {
    if (revision > 0 && !packet) {
      // On replay exit a newer worker revision may still be in flight.
      // Restore the last live fit immediately, leaving the newer revision
      // unacknowledged until its actual displacements are available.
      if (revision !== r.liveRevision && r.mountRevision >= 0) return;
      revision = r.liveRevision;
      packet = r.liveChassis;
    }
    if (!revision) packet = null;
    r.liveRevision = revision;
    r.liveChassis = packet;
    r.replayMounts = null;
  }
  r.mountRevision = revision;
  const rims = packet && packet.length >= DERBY_RIVAL_COUNT*(slot+RIVAL_MOUNT_SLOT)
    ? DERBY_RIVAL_COUNT*slot + r.index*RIVAL_MOUNT_SLOT : -1;
  r.equipment.setChassis(packet, stride, packet ? r.index*slot : 0, rims);
  for (let k=0; k<4; k++) {
    const w = r.wheels[k];
    const b = rims + k*3;
    const bend = rims >= 0 ? packet[b] : 0;
    const camber = rims >= 0 ? (k%2 ? 1 : -1)*packet[b+2] : 0;
    const tilt = k<2 ? Math.max(-.40, Math.min(.36, camber)) : Math.max(-.22, Math.min(.22, camber));
    w.upright.rotation.set(tilt, w.upright.rotation.y, 0, 'YXZ');
    if (bend > 1e-4) {
      const phase = packet[b+1], slope = Math.sin(bend*.5);
      w.bendX = slope*Math.cos(phase);
      w.bendY = slope*Math.sin(phase);
      w.bendW = Math.cos(bend*.5);
      w.lastAngle = NaN;
    } else if (w.bendW) {
      w.bendW = 0;
      w.spin.rotation.set(0,0,0);
    }
  }
}

export function poseRivalWheels(r, steer, spin, data, base, extended, angles) {
  for (let k = 0; k < 4; k++) {
    const w = r.wheels[k];
    if (k < 2 && w.upright.rotation.y !== steer) w.upright.rotation.y = steer;
    w.upright.position.y = w.rest + (extended ? data[base+k] : 0);
    const fallback = extended && (r.awd || k >= 2) ? data[base+4] : spin;
    const angle = -(angles == null ? fallback : data[angles+k]);
    if (w.bendW) {
      if (w.lastAngle === angle) continue;
      w.lastAngle = angle;
      // q(-spin,Z) * q(phase,Z) * q(bend,X) * q(-phase,Z).
      // Phase and bend are constant between impacts. One quaternion write
      // avoids converting four intermediate results back to Euler angles.
      const c = Math.cos(angle*.5), s = Math.sin(angle*.5);
      w.spin.quaternion.set(c*w.bendX - s*w.bendY, s*w.bendX + c*w.bendY, s*w.bendW, c*w.bendW);
    } else if (w.spin.rotation.z !== angle) w.spin.rotation.z = angle;
  }
  if (r.bank?.uNodeCount.value || r.bank?.uImpCount.value) r.bank.updateTyres?.();
}

// Opponents retain one fixed hierarchy. Keep parent-before-child order
// and Three's exact matrix math. When a baked distance mesh replaces the
// guards and suspension, only the wheels still need their hidden instance
// sources. The player rig remains fully dynamic.
export function scheduleRigMatrices(T, body, running, wheels, detail) {
  const near = [], distant = [];
  const hidden = new Set(running);
  for (const mesh of detail) hidden.add(mesh);
  for (const {upright} of wheels) upright.traverse(node => hidden.delete(node));
  const identity = new T.Matrix4();
  body.traverse(node => {
    if (node === body || !node.matrixWorldAutoUpdate) return;
    // Only immutable identity mesh transforms can inherit directly.
    // The suspension solver writes affine matrices into manual groups.
    const inherit = node.isMesh && !node.matrixAutoUpdate && identity.equals(node.matrix);
    const row = {
      node, world: node.matrixWorld, parent: node.parent.matrixWorld,
      local: inherit ? null : node.matrix, compose: node.matrixAutoUpdate,
    };
    near.push(row);
    if (!hidden.has(node)) distant.push(row);
  });
  let rows = near;
  body.updateMatrixWorld = function(force) {
    this.updateWorldMatrix(false, false, force);
    for (let i=0; i<rows.length; i++) {
      const { node, local, world, parent, compose } = rows[i];
      if (compose) local.compose(node.position, node.quaternion, node.scale);
      if (local) world.multiplyMatrices(parent, local);
      else world.copy(parent);
      node.matrixWorldNeedsUpdate = false;
    }
  };
  return enabled => { rows = enabled ? distant : near; };
}

export function bindDerbyPackView(T, worldScene, TSL = null) {
  const packGroup = new T.Group();
  packGroup.name = 'DERBY_PACK_ROOT';
  packGroup.visible = false;
  worldScene.add(packGroup);

  const threeToBlender = new T.Matrix4().set(
    1, 0, 0, 0,
    0, 0, -1, 0,
    0, 1, 0, 0,
    0, 0, 0, 1,
  );
  const blenderToThree = threeToBlender.clone().invert();

  const contactTex = makeContactShadowTexture(T);
  // Width 2.18 m (car +/-Z) x Length 4.30 m (car +/-X) matching canvas W=256 x H=512!
  const contactGeom = new T.PlaneGeometry(2.18, 4.30);
  contactGeom.rotateX(-Math.PI * 0.5);
  contactGeom.rotateY(Math.PI * 0.5);
  const contactMat = new T.MeshBasicMaterial({
    map: contactTex,
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  const allClonedMats = [contactMat];
  const allClonedTex = contactTex ? [contactTex] : [];
  const rivals = [];
  const trimMaterials = new Map();

  // W5 P1.6/P4.2: Semi-translucent smoked motorsport glazing with sky Fresnel sheen (lets interior rollcage silhouette read cleanly!)
  const rivalSmokedGlassMat = new T.MeshStandardMaterial({
    color: 0x0d1218,
    roughness: 0.09,
    metalness: 0.26,
    envMapIntensity: 1.25,
    transparent: true,
    opacity: 0.58,
    depthWrite: true,
    side: T.DoubleSide,
  });
  allClonedMats.push(rivalSmokedGlassMat);

  async function addVehicle(manifest, clone, textures, equipment, grade, yieldToMenu) {
    // Keep the partially built rival off-scene until its entire rig is
    // ready. During rollout, give the camera a paint between heavy bakes.
    let sliceStart = performance.now();
    const paintEnv = TSL && {
      uWetness: TSL.uniform(0), uRainIntensity: TSL.uniform(0), uRainTime: TSL.uniform(0),
      uRunoff: TSL.uniform(0), uWinter: TSL.uniform(new T.Vector3()), uChannels: TSL.uniform(new T.Vector4(0,0,0,0)),
      uPanelMud: TSL.uniform(new T.Vector4(.14,.14,.14,.14)), uStreak: TSL.uniform(0),
      uMudLevel: TSL.uniform(.14), uDustLevel: TSL.uniform(.08),
      uSunDir: TSL.uniform(new T.Vector3(0, 1, 0)),
      uDaylight: TSL.uniform(1.0),
    };
    const i = rivals.length;
    if (manifest.simSpecIndex !== i) throw new Error('Rival slot does not match the simulation');
    const livery = RIVAL_LIVERIES[i];
    const root = new T.Group();
    root.name = `DERBY_RIVAL_${i}_${manifest.id}`;
    root.userData.vehicle = manifest.id;
    root.visible = false;
    clone.visible = true;
    root.add(clone);
    const layout = manifest.wheelLayout;
    const armor = new Float32Array([grade, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0]);
    const wheels = ['FL', 'FR', 'RL', 'RR'].map(key => {
      const upright = clone.getObjectByName('Upright_' + key);
      const spin = upright.getObjectByName('Spin_' + key);
      // Body space already includes the suspension lift on the hatchback.
      upright.position.y = layout.radiusM - OFFROAD_LIFT_M;

      return { upright, spin, rest: upright.position.y, bendX:0, bendY:0, bendW:0, lastAngle:NaN };
    });
    equipment.update(null, null, false, 0);
    clone.updateWorldMatrix(true, true);
    const bounds = new T.Box3().setFromObject(clone);
    root.userData.roof = {
      cx: (bounds.min.x + bounds.max.x) * .5,
      halfX: (bounds.max.x - bounds.min.x) * .5,
      halfZ: (bounds.max.z - bounds.min.z) * .5,
      top: bounds.max.y, yaw: 0,
    };
    const bank = TSL ? createTslDeformBank(T, TSL, MAX_RIVAL_NODES, MAX_RIVAL_IMPS) : null;
    bindTyreContact(T, TSL, bank, clone, layout);
    const coach = deformCoachwork(T, TSL, clone, bank);
    if (coach) allClonedMats.push(coach);
    const paintMats = [];
    const brakeMats = [];
    const rivalTailMat = new T.MeshStandardMaterial({
      color: 0x4a0d0a,
      emissive: 0x7a0a06,
      emissiveIntensity: 0.05,
      roughness: 0.28,
      metalness: 0.08,
    });
    brakeMats.push(rivalTailMat);
    allClonedMats.push(rivalTailMat);

    // W5 P1.6: Unified per-rival deformable paint (with lower-body dried mud grime gradient!) & weathered brushed steel armor!
    const rivalPaintDeformMat = (TSL && bank && T.MeshPhysicalNodeMaterial)
      ? new T.MeshPhysicalNodeMaterial({ color: livery.hex, roughness: Math.max(0.24, livery.roughness * 0.85), metalness: Math.min(0.20, livery.metalness), envMapIntensity: 1.05, side: T.DoubleSide })
      : new T.MeshStandardMaterial({ color: livery.hex, roughness: livery.roughness, metalness: livery.metalness, side: T.DoubleSide });
    rivalPaintDeformMat.name = `RIVAL_${i}_PAINT_DEFORM`;
    const rivalArmorDeformMat = (TSL && bank && T.MeshStandardNodeMaterial)
      ? new T.MeshStandardNodeMaterial({ color: 0x2c2f33, roughness: 0.48, metalness: 0.54, side: T.DoubleSide })
      : new T.MeshStandardMaterial({ color: 0x2c2f33, roughness: 0.48, metalness: 0.54, side: T.DoubleSide });
    rivalArmorDeformMat.name = `RIVAL_${i}_ARMOR_DEFORM`;
    if (textures?.paintAlb) {
      rivalPaintDeformMat.map = textures.paintAlb;
      rivalPaintDeformMat.color.setHex(0xffffff);
      rivalPaintDeformMat.normalMap = textures.paintNrm;
      rivalPaintDeformMat.normalScale.setScalar(.54);
    }
    if (textures?.armorAlb) {
      rivalArmorDeformMat.map = textures.armorAlb;
      rivalArmorDeformMat.normalMap = textures.armorNrm;
      rivalArmorDeformMat.color.setHex(0xa6a19a);
    }
    rivalPaintDeformMat.userData.isAutomotivePaint = true;
    rivalPaintDeformMat.userData.useAlbedoMapRGB = !!textures?.paintAlb;
    rivalPaintDeformMat.userData.armMap = textures?.paintArm;
    rivalPaintDeformMat.clearcoat = manifest.assets.clearcoat ?? .89;
    rivalPaintDeformMat.clearcoatRoughness = .085;
    if (textures?.paintArm) {
      rivalPaintDeformMat.roughness = .92;
      rivalPaintDeformMat.metalness = .68;
    }
    if (TSL && bank) {
      attachTslDeform(T, TSL, rivalPaintDeformMat, bank, {
        meshToBody: threeToBlender,
        bodyToMesh: blenderToThree,
        useScuff: true,
        innerLayer: false, paintEnv,
      });
      // Preserve the colour node installed by the dent shader. Replacing it
      // with a flat tint also erased scratches, paint transfers and the albedo.
      attachTslDeform(T, TSL, rivalArmorDeformMat, bank, {
        meshToBody: threeToBlender,
        bodyToMesh: blenderToThree,
        useScuff: true,
        innerLayer: false, paintEnv,
      });
    }
    paintMats.push(rivalPaintDeformMat);
    allClonedMats.push(rivalPaintDeformMat, rivalArmorDeformMat);

    const paintBase = rivalPaintDeformMat.color.clone();
    const running = new Set();
    for (const {upright} of wheels) upright.traverse(o => running.add(o));
    const links = ['FL','FR','RL','RR'].map(k => clone.getObjectByName('Suspension ' + k));
    for (const link of links) link.traverse(o => running.add(o));
    for (const key of ['Front', 'Rear']) {
      clone.getObjectByName('Beam_' + key)?.traverse(o => running.add(o));
    }
    // Keep the articulated guard in its own space. Its position and bend are
    // driven by the same zone health that the simulation uses for protection.
    for (const name of ['Front guard','Rear guard','Sill guard']) {
      for (const group of clone.getObjectsByProperty('name', name)) {
        group.traverse(o => running.add(o));
      }
    }
    const trim = [];
    const lamps = new T.MeshStandardMaterial({color:0xdce1e2, map:reflectorMap(T), roughness:.15, metalness:.24,
      emissive:0xffdf9f, emissiveIntensity:.18});
    const decal = textures?.decal && new T.MeshStandardMaterial({map:textures.decal, transparent:true,
      alphaTest:.08, depthWrite:false, polygonOffset:true, polygonOffsetFactor:-2, polygonOffsetUnits:-2});
    allClonedMats.push(lamps);
    if (decal) allClonedMats.push(decal);
    clone.traverseVisible(obj => {
      if (!obj.isMesh || !obj.material) return;
      const kind = obj.userData.finish;
      const mat = obj.material;
      obj.receiveShadow = true;
      obj.castShadow = false;
      obj.frustumCulled = true;
      if (running.has(obj)) return;
      if (kind === 'paint_primary' || mat.name === 'Hero_Body_Paint') {
        obj.material = rivalPaintDeformMat;
        obj.castShadow = true;
      } else if (kind === 'armor_steel' || /^(Blade|BoxRail|Bull|RubRail|Step|Plate|Light|RearLoop|CrashRail)$/.test(obj.name)) {
        if (!obj.geometry.attributes.uv) {
          obj.geometry = obj.geometry.clone();
          applyBoxProjectedUVs(T, obj.geometry, .78);
        }
        obj.material = rivalArmorDeformMat;
      } else if (kind === 'glass' || /_Glass$/.test(obj.name)) obj.material = rivalSmokedGlassMat;
      else if (kind === 'lamp_stop' || obj.name === 'Tail_Stop_Lamps') obj.material = rivalTailMat;
      else if (kind === 'lamp_head' || kind === 'lamp_roof' || obj.name === 'Nose_Lamps') obj.material = lamps;
      else if (kind === 'decal_plate' && decal) obj.material = decal;
      else if (kind && mat.vertexColors) packRivalTrim(T, TSL, obj, trimMaterials);
      else if (!mat.map && !mat.transparent && !mat.vertexColors && mat.color) trim.push(obj);
    });
    if (yieldToMenu && performance.now() - sliceStart >= 5) {
      await yieldToMenu();
      sliceStart = performance.now();
    }
    // Retain the complete cabins, trim and rims. Merge rigid colour groups in
    // their own coordinate frames so uprights can steer without spinning brakes.
    // Front and rear rims of the same handedness share their assembly.
    // Check every local transform and colour source, including the brake
    // disc. A staggered fitment must still get its own baked geometry.
    const rimTemplates = new Map();
    const rigid = (parent, parts, metalness, roughness, isRim = false) => {
      if (parts.length < 2) return;
      let key;
      if (isRim) {
        const inverse = parent.matrixWorld.clone().invert();
        const local = new T.Matrix4();
        key = parts.map(part => {
          local.multiplyMatrices(inverse, part.matrixWorld);
          return [part.geometry.id, part.material.id, ...local.elements.map(Math.fround)].join(',');
        }).join('/');
      }
      let mesh = isRim && rimTemplates.get(key)?.clone();
      if (!mesh) {
        const material = new T.MeshStandardMaterial({vertexColors:true, metalness, roughness, side:T.DoubleSide});
        allClonedMats.push(material);
        mesh = new T.Mesh(bakeRigidColors(T, parent, parts), material);
        if (isRim) rimTemplates.set(key, mesh);
      }
      mesh.name = 'Rival hardware';
      mesh.receiveShadow = true;
      for (const m of parts) m.removeFromParent();
      if (!isRim) packRivalTrim(T, TSL, mesh, trimMaterials);
      parent.add(mesh);
    };
    for (const {spin} of wheels) {
      const rim = [];
      spin.traverseVisible(o => {
        if (o.isMesh && !/Tyre/.test(o.name) && o.material.color) rim.push(o);
      });
      rigid(spin, rim, .72, .32, true);
    }
    rigid(clone, trim.filter(o=>o.material.metalness >= .45), .67, .34);
    rigid(clone, trim.filter(o=>o.material.metalness < .45), .13, .62);
    if (yieldToMenu && performance.now() - sliceStart >= 5) {
      await yieldToMenu();
      sliceStart = performance.now();
    }
    const batchRes = batchStaticMeshesByMaterial(T, clone, {
      shouldSkip: obj => !obj.visible || running.has(obj),
      namePrefix: `RIVAL_${i}_BATCH`,
      minBucketSize: 1,
    });
    for (const cm of batchRes.createdMeshes) {
      cm.userData.isRivalBodyShell = cm.material === rivalPaintDeformMat;
      if (cm.geometry.boundingSphere) cm.geometry.boundingSphere.radius += .45;
    }
    if (yieldToMenu && performance.now() - sliceStart >= 5) {
      await yieldToMenu();
      sliceStart = performance.now();
    }
    // Flush grounded 4-wheel tyre contact + underbody ambient occlusion shadow quad (drop by OFFROAD_LIFT_M to stay on the dirt!)
    const shadowQuad = new T.Mesh(contactGeom, contactMat);
    shadowQuad.position.set(0.0, 0.016 - OFFROAD_LIFT_M, 0.0);
    shadowQuad.renderOrder = 1;
    root.add(shadowQuad);

    shadowQuad.scale.set((layout.frontX-layout.rearX)/2.52,
      (layout.frontHalfTrack+layout.rearHalfTrack)/1.48, 1);
    // At racing distances a damper is only a couple of pixels wide. Bake
    // the fixed pose once, keeping body damage, glass and rolling hubs live.
    const detail = [];
    clone.traverseVisible(o => {
      if (!o.isMesh || !running.has(o) || !o.material.color || o.material.transparent) return;
      for (let p=o.parent; p; p=p.parent) if (p.name.startsWith('Upright_')) return;
      detail.push(o);
    });
    const farMat = new T.MeshStandardMaterial({vertexColors:true, roughness:.49, metalness:.45});
    allClonedMats.push(farMat);
    const far = new T.Mesh(bakeRigidColors(T, clone, detail,
      mesh => mesh.userData.farSteel ?? mesh.material.color), farMat);
    far.name = 'RIVAL_STATIC_LINKS';
    far.visible = false;
    far.receiveShadow = true;
    clone.add(far);
    // Opponents retain one preset and never switch to driver view. Detach
    // inactive equipment before instancing hides the live source meshes.
    // Empty transform groups left by the static bake no longer drive draws.
    const groups = [];
    clone.traverse(node => {
      if (node !== clone && node.isGroup && !node.userData.part_id) groups.push(node);
    });
    for (let k = groups.length - 1; k >= 0; k--) {
      const node = groups[k];
      if (!node.children.length || (!node.visible && (node.name === 'Instrument hardware' ||
          node.parent?.name.endsWith(' guard')))) node.removeFromParent();
    }
    const hardware = instanceVehicleHardware(T, clone, links, wheels, detail);
    // Only the telescoping spring and piston move as individual meshes.
    // Wheel, arm, guard and axle pivots still update their world transforms.
    clone.traverse(o => {
      if ((o.isMesh && o.name !== 'Spring' && o.name !== 'Piston') ||
          (o.isGroup && !running.has(o) && !o.name.endsWith('_Pivot'))) {
        o.updateMatrix();
        o.matrixAutoUpdate = false;
      }
    });
    const useBakedRig = scheduleRigMatrices(T, clone, running, wheels, detail);
    packGroup.add(root);
    rivals.push({
      paintEnv, grime: null, speed: 0, water: 0, loose: false, mud: false,
      index: i,
      livery,
      root,
      hardware, equipment, useBakedRig, lamps, paintBase, armor, far, detail, awd: ['AWD','4x4'].includes(manifest.driveLabel),
      bank,
      paintMats,
      brakeMats,
      wheels,
      lastImpRev: -1,
      lastChassisRev: -1,
      mountRevision: 0, liveChassis: null, liveRevision: 0, replayMounts: null,
      scorched: false,
    });
  }

  function updateArmor(r, data, start) {
    r.armor[1] = data[start];
    r.armor[2] = data[start+2];
    r.armor[3] = data[start+3];
    r.armor[4] = data[start+1];
    r.armor[10] = (1-r.armor[1]) * .18;
  }

  function setDistant(r, enabled) {
    if (r.far.visible === enabled) return;
    r.far.visible = !!enabled;
    r.useBakedRig(enabled);
    for (const mesh of r.detail) mesh.visible = !enabled;
  }

  const euler = new T.Euler(0, 0, 0, 'YZX');
  const activeHazards = [];
  let active = false;

  return {
    root: packGroup,
    addVehicle,
    setWeather(wet, sun, rain, dt, snow = 0, iceAt = null, snowAt = null, air = null, daylight = 1) {
      if (!active) return;
      for (let i = 0; i < rivals.length; i++) {
        const r = rivals[i];
        const env = r.paintEnv;
        if (!env || !r.root.visible) continue;
        const localRain = air ? precipitationAt(air, r.root.position.x, r.root.position.z) : rain;
        const snowUnderTyres = snowAt?.(r.root.position.x, -r.root.position.z) ?? snow;
        const exposed = snowUnderTyres < 0.18 && !(iceAt?.(r.root.position.x, -r.root.position.z) > 1);
        const muddy = r.mud || (r.loose && wet > 0.45);
        // Rivals export rear wheel contacts. Use each side independently.
        const dirty = s => s === FX_SURF.MUD || (s >= 1 && s <= 5 && wet > .45);
        r.grime = stepCarGrimeLevels(r.grime, {
          dtSec: dt, speedMps: r.signedSpeed, yaw: r.yaw,
          windX: air?.wakes?.[4*(i+1)+2] ?? air?.windX,
          windZ: air?.wakes?.[4*(i+1)+3] ?? air?.windZ,
          rainIntensity: localRain, waterDepth: r.water, panelFilmMm: air?.vehicles?.[6 * (i + 1) + 1],
          snowUnderTyres, snowIntensity: air ? precipitationAt(air,r.root.position.x,r.root.position.z,1) : 0,
          incomingSpray:air?.spray?.[2*i+3], panelC:air?.vehicles?.[6*(i+1)], frozenMm:air?.vehicles?.[6*(i+1)+2],
          wheelDepths:r.depths, mudMask:(dirty(r.leftSurface) ? 5 : 0) | (dirty(r.rightSurface) ? 10 : 0),
          onDust: exposed && r.loose && !muddy, onMud: exposed && muddy,
        });
        env.uWetness.value = r.grime.film;
        env.uRainIntensity.value = localRain;
        env.uRainTime.value += Math.min(dt, .05);
        env.uRunoff.value += Math.min(dt, .05) * Math.min(45, r.speed) * .011;
        env.uPanelMud.value.fromArray(r.grime.panels);
        env.uStreak.value = r.grime.streak;
        env.uChannels.value.fromArray(r.grime.channels);
        env.uWinter.value.set(r.grime.snow,r.grime.slush,r.grime.frost);
        env.uMudLevel.value = r.grime.mud;
        env.uDustLevel.value = r.grime.dust;
        if (sun) env.uSunDir.value.copy(sun).normalize();
        env.uDaylight.value = Math.max(0, Math.min(1, daylight));
      }
    },
    getGrime: () => rivals.map(r => r.grime && { ...r.grime }),
    getRivalRoots: () => rivals.map(r => r.root),
    isActive: () => active,
    syncHardware() {
      if (!packGroup.visible) return;
      for (const r of rivals) if (r.root.visible) r.hardware.sync();
    },
    enableBodyShadows() {
      packGroup.traverse(obj => {
        if (!obj.isMesh) return;
        // Strictly 1 shadow-casting merged body shell per rival (6 shadow draws instead of 72+!)
        obj.castShadow = obj.visible && !!obj.userData?.isRivalBodyShell;
        obj.receiveShadow = obj.visible;
      });
    },
    prewarm(enable) {
      // Make all 6 rival deform pipelines visible during boot `compileAsync` so WebGPU compiles
      // EVERY rival TSL deform shader upfront during the loading screen (ZERO first-contact hitch!).
      packGroup.visible = !!enable;
      for (let i = 0; i < rivals.length; i++) {
        const r = rivals[i];
        r.root.visible = !!enable;
        setDistant(r, false);
        // Upload the distance mesh alongside the articulated kit, before
        // opponents cross the LOD threshold on the opening straight.
        r.far.visible = !!enable;
        if (!r.bank) continue;
        if (enable) {
          r.root.position.set(16 + i * 2.5, 0.2, -4);
          r.bank.uNodeCount.value = 1;
          r.bank.uImpCount.value = 1;
          r.bank.nodeRestArr[0].set(1.9, 0, 0.4, 0);
          r.bank.nodeDispArr[0].set(-0.002, 0, 0, 0);
          r.bank.impPosArr[0].set(1.9, 0, 0.5, 0.3);
          r.bank.impDispArr[0].set(-0.002, 0, 0, 0.3);
        } else {
          resetTslDeformBank(r.bank);
          r.lastImpRev = -1;
          r.lastChassisRev = -1;
        }
      }
    },
    apply(state, darkness = 0, camera = null) {
      activeHazards.length = 0;
      const meta = state?.derbyMeta;
      const rData = state?.derbyRivals;
      const isLive = !!(meta && meta.length >= 2 && meta[0] > 0.5 && rData && rData.length >= 16);
      active = isLive && rivals.length === DERBY_RIVAL_COUNT;
      packGroup.visible = active;
      if (!active) return activeHazards;

      const stride = state.derbyRivalStride || 16;
      const count = Math.min(DERBY_RIVAL_COUNT, Math.floor(rData.length / stride));
      const allImps = state.derbyImpressions;
      const allImpCounts = state.derbyImpCounts;
      const allChassis = state.derbyChassis;
      const impStride = state.impressionStride || 10;
      const rustMaxImps = 12;
      const impSlotLen = rustMaxImps * impStride;
      const cnCount = state.chassisNodeCount || 36;
      const cnStride = state.chassisNodeStride || 6;
      const cnSlotLen = cnCount * cnStride;

      for (let i = 0; i < DERBY_RIVAL_COUNT; i++) {
        const r = rivals[i];
        if (i >= count) {
          r.root.visible = false;
          continue;
        }
        r.root.visible = true;
        const b = i * stride;
        const bx = rData[b];
        const by = rData[b + 1];
        const bz = rData[b + 2];
        const yaw = rData[b + 3];
        const roll = rData[b + 4];
        const pitch = rData[b + 5];
        const vx = rData[b + 6];
        const vy = rData[b + 7];
        r.speed = Math.hypot(vx, vy);
        const forwardX = Math.cos(yaw), forwardY = Math.sin(yaw);
        r.yaw = yaw;
        r.signedSpeed = vx*forwardX + vy*forwardY < 0 ? -r.speed : r.speed;
        if (stride >= 30) {
          const l = rData[b+26], h = rData[b+27];
          r.depths ??= new Float32Array(4);
          r.depths[0] = r.depths[2] = rData[b+28];
          r.depths[1] = r.depths[3] = rData[b+29];
          r.leftSurface = l;
          r.rightSurface = h;
          r.mud = l === FX_SURF.MUD || h === FX_SURF.MUD;
          r.loose = (l >= 1 && l <= 5) || (h >= 1 && h <= 5);
          r.water = Math.max(rData[b+28], rData[b+29]);
        }
        const steer = rData[b + 8];
        const spin = rData[b + 9];
        const health = rData[b + 10];
        const wrecked = rData[b + 11] > 0.5;
        const brakeLight = rData[b + 12];
        const impRev = Math.round(rData[b + 13] || 0);
        const cRev = Math.round(rData[b + 14] || 0);

        // Seat rival tyres cleanly into the tarmac/dirt (accounts for ~14 mm static tyre squish -> zero hover!)
        r.root.position.set(bx, bz - 0.014, -by);
        euler.set(roll, yaw, -pitch, 'YZX');
        r.root.quaternion.setFromEuler(euler);
        r.root.userData.roof.yaw = euler.y;

        setDistant(r, camera && r.root.position.distanceToSquared(camera) > (r.far.visible ? 26**2 : 32**2));
        if (r.mountRevision !== cRev) syncRivalMounts(r, cRev, allChassis, cnStride, cnSlotLen);
        poseRivalWheels(r, steer, spin, rData, b+16, stride >= 25, stride >= 34 ? b+30 : null);
        if (stride >= 25) updateArmor(r, rData, b+21);
        if (!r.far.visible) r.equipment.update(null, r.armor, false, 0);
        r.lamps.emissiveIntensity = wrecked ? 0 : .18 + 2.6 * darkness;
        // Brake lamp glow
        for (const bm of r.brakeMats) {
          bm.emissiveIntensity = wrecked ? 0.01 : (0.04 + brakeLight * 0.45);
        }

        // Scorch bodywork subtly when a rival is WRECKED!
        if (wrecked !== r.scorched) {
          r.scorched = wrecked;
          for (const pm of r.paintMats) {
            pm.color.copy(r.paintBase);
            if (wrecked && pm.color) {
              pm.color.multiplyScalar(0.54);
              pm.roughness = 0.62;
            } else {
              pm.roughness = r.livery.roughness;
            }
            pm.userData.uPaintColor?.value.copy(pm.color);
          }
        }

        // Upload live soft-body deformation uniforms ONLY when this rival's revision changed AND payload is present!
        const hasPayload = !!(allChassis || allImps || (impRev === 0 && cRev === 0));
        if (r.bank && hasPayload && (impRev !== r.lastImpRev || cRev !== r.lastChassisRev)) {
          r.lastImpRev = impRev;
          r.lastChassisRev = cRev;

          let nOut = 0;
          if (allChassis && cRev > 0) {
            const cBase = i * cnSlotLen;
            for (let ni = 0; ni < cnCount && nOut < MAX_RIVAL_NODES; ni++) {
              const nb = cBase + ni * cnStride;
              const dx = allChassis[nb + 3];
              const dy = allChassis[nb + 4];
              const dz = allChassis[nb + 5];
              if (dx * dx + dy * dy + dz * dz > 6.25e-6) {
                r.bank.nodeRestArr[nOut].set(allChassis[nb], allChassis[nb + 1], allChassis[nb + 2], 0);
                r.bank.nodeDispArr[nOut].set(dx, dy, dz, 0);
                nOut++;
              }
            }
          }
          r.bank.uNodeCount.value = nOut;

          const impCnt = allImpCounts ? Math.min(MAX_RIVAL_IMPS, allImpCounts[i] || 0) : 0;
          if (allImps && impCnt > 0) {
            const iBase = i * impSlotLen;
            for (let k = 0; k < impCnt; k++) {
              const kb = iBase + k * impStride;
              r.bank.impPosArr[k].set(allImps[kb], allImps[kb + 1], allImps[kb + 2], allImps[kb + 6]);
              r.bank.impDispArr[k].set(allImps[kb + 3], allImps[kb + 4], allImps[kb + 5], allImps[kb + 7]);
            }
          }
          r.bank.uImpCount.value = impCnt;
        }

        // Report ONLY severely damaged / wrecked rival engine bays (no constant cheap smoke on light bumps!)
        if (wrecked || health < 0.42) {
          activeHazards.push({
            x: bx + forwardX * 1.25,
            y: bz + 0.80,
            z: -by - forwardY * 1.25,
            vx,
            vz: -vy,
            steamN: (!wrecked && health < 0.42 && health >= 0.25) ? 1 : 0,
            smokeN: wrecked ? 4 : (health < 0.32 ? 2 : 1),
            flameN: wrecked ? 4 : (health < 0.20 ? 2 : 0),
          });
        }
      }

      return activeHazards;
    },
    recordPaintTransfer(rivalIdx, lx, ly, lz, hexColor, radius = 0.34, intensity = 0.85) {
      const r = rivals[rivalIdx];
      if (!r || !r.bank) return;
      stampPaintTransfer(T, r.bank, lx, ly, lz, hexColor, radius, intensity);
    },
    clearPaintTransfers() {
      for (const r of rivals) {
        r.grime = null;
        if (r.bank) clearPaintTransfers(r.bank);
      }
    },
    applyReplayFrame(rivalsBuf, mounts = null) {
      if (rivals.length !== DERBY_RIVAL_COUNT || !rivalsBuf || rivalsBuf.length < RIVAL_STRIDE) return;
      packGroup.visible = true;
      for (let i = 0; i < DERBY_RIVAL_COUNT; i++) {
        const r = rivals[i];
        const b = i * RIVAL_STRIDE;
        if (b + RIVAL_STRIDE > rivalsBuf.length) break;
        r.root.visible = true;
        r.root.position.set(rivalsBuf[b], rivalsBuf[b + 2] - .014, -rivalsBuf[b + 1]);
        euler.set(rivalsBuf[b + 4], rivalsBuf[b + 3], -rivalsBuf[b + 5], 'YZX');
        r.root.quaternion.setFromEuler(euler);
        r.root.userData.roof.yaw = euler.y;
        setDistant(r, false);
        syncRivalMounts(r, -1, mounts);
        poseRivalWheels(r, rivalsBuf[b+6], rivalsBuf[b+7], rivalsBuf, b+8, true, b+18);
        updateArmor(r, rivalsBuf, b+13);
        r.equipment.update(null, r.armor, false, 0);
        for (const mat of r.brakeMats) mat.emissiveIntensity = .04 + rivalsBuf[b+17] * .45;
      }
    },
    dispose() {
      worldScene.remove(packGroup);
      contactGeom.dispose();
      for (const r of rivals) r.hardware.dispose();
      packGroup.traverse(o => { if (o.name.startsWith('RIVAL_') || o.name === 'Rival hardware') o.geometry?.dispose(); });
      for (const m of allClonedMats) m.dispose?.();
      for (const m of trimMaterials.values()) m.dispose();
      for (const t of allClonedTex) t.dispose?.();
    },
  };
}
