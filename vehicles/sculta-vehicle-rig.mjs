import { crownGlass, prepareWindscreen, finishWindscreen } from './glazing.mjs';
import { fitSealedBeams, reflectorMap } from '../vehicle-materials.mjs';
import {aimHeadlamp} from '../engine/track-light.mjs';
import { deformCoachwork, strongestOffsets } from './coachwork.mjs';
import { dentSurface } from './race-equipment.mjs';
// Pure WebGPU / TSL Sculta Vehicle Rig Builder for TOTALLED's playable multi-vehicle garage.
// Binds any Sculta `.glb` vehicle body + bespoke Sculta `-rim.glb` + 3D knobby mud tyres +
// Nano Banana PBR material packs (`paint_alb/nrm/arm`, `decal`, `shared/armor_alb/nrm/arm`)
// into the exact 240 Hz Rust suspension, contact-patch, 52-node chassis deformation,
// paint-transfer, weather-grime, and dynamic headlamp/taillamp loop.

import { bindVehicle } from '../drive-pose.mjs';
import { OFFROAD_LIFT_M } from '../offroad-armor.mjs';
import {
  attachTslDeform,
  clearPaintTransfers,
  cloneToNodeMaterial,
  bindTyreContact,
  createTslDeformBank,
  recordPaintTransfer as stampPaintTransfer,
  resetTslDeformBank,
} from '../tsl-deform.mjs';

const MAX_NODES = 24;
const MAX_IMPS = 10;
const KNOBBY_NATIVE_OUTER_R = 0.311;
const KNOBBY_NATIVE_BEAD_R = 0.196;
const KNOBBY_NATIVE_WIDTH_M = 0.247;

const _sharedArmorPackCache = new WeakMap();
const _vehicleTexPackCache = new WeakMap();

/**
 * Recompute uniform car-space box-projected UVs on a cloned geometry so Nano Banana
 * PBR scratches, metallic flake, rust freckles, and steel mill scale have consistent
 * physical texel density across every curved panel with zero LSCM scale seams.
 */
export function applyBoxProjectedUVs(T, geometry, tileMeters = 1.2) {
  const pos = geometry?.attributes?.position;
  if (!pos || pos.count === 0) return geometry;
  if (!geometry.attributes.normal && typeof geometry.computeVertexNormals === 'function') {
    geometry.computeVertexNormals();
  }
  const nrm = geometry.attributes.normal;
  const invTile = 1.0 / Math.max(0.05, tileMeters);
  const uvs = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const ax = nrm ? Math.abs(nrm.getX(i)) : 0;
    const ay = nrm ? Math.abs(nrm.getY(i)) : 0;
    const az = nrm ? Math.abs(nrm.getZ(i)) : 1;
    let u = 0;
    let v = 0;
    if (ay >= ax && ay >= az) {
      // Top / bottom surfaces (hood, roof, bed floor)
      u = x * invTile;
      v = z * invTile;
    } else if (ax >= az) {
      // Front / rear faces (grille, tailgate, bumpers)
      u = z * invTile;
      v = y * invTile;
    } else {
      // Left / right flanks (doors, quarters, fenders)
      u = x * invTile;
      v = y * invTile;
    }
    uvs[i * 2] = u;
    uvs[i * 2 + 1] = v;
  }
  geometry.setAttribute('uv', new T.BufferAttribute(uvs, 2));
  return geometry;
}

/**
 * Compute crisp outward-facing planar left-to-right decal UVs on thin 3D door plate meshes
 * (`Number_Plate_FL` at `-Z`, `Number_Plate_FR` at `+Z`).
 * Edge/back-face vertices (`|nz| < 0.5`) map to `(0.0, 0.0)` (transparent corner of `decal.webp`)
 * so only the outward painted stencil digits render with zero box rim!
 */
export function applyDoorDecalUVs(T, geometry, isLeftFlank) {
  const pos = geometry?.attributes?.position;
  if (!pos || pos.count === 0) return geometry;
  if (!geometry.attributes.normal && typeof geometry.computeVertexNormals === 'function') {
    geometry.computeVertexNormals();
  }
  const nrm = geometry.attributes.normal;
  let xMin = Infinity;
  let xMax = -Infinity;
  let yMin = Infinity;
  let yMax = -Infinity;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    if (x < xMin) xMin = x;
    if (x > xMax) xMax = x;
    if (y < yMin) yMin = y;
    if (y > yMax) yMax = y;
  }
  const dx = Math.max(1e-4, xMax - xMin);
  const dy = Math.max(1e-4, yMax - yMin);
  const uvs = new Float32Array(pos.count * 2);
  const wantNzSign = isLeftFlank ? -1 : 1;
  for (let i = 0; i < pos.count; i++) {
    const nz = nrm ? nrm.getZ(i) : wantNzSign;
    if (nz * wantNzSign < 0.45) {
      // Hide 5 mm side rim & inward back face using transparent corner texel
      uvs[i * 2] = 0.0;
      uvs[i * 2 + 1] = 0.0;
      continue;
    }
    const x = pos.getX(i);
    const y = pos.getY(i);
    // Left flank (-Z, viewed from -Z toward +Z): screen-left = +X (front), screen-right = -X (rear)
    // Right flank (+Z, viewed from +Z toward -Z): screen-left = -X (rear), screen-right = +X (front)
    const u = isLeftFlank ? (xMax - x) / dx : (x - xMin) / dx;
    const v = (y - yMin) / dy;
    uvs[i * 2] = Math.max(0.0, Math.min(1.0, u));
    uvs[i * 2 + 1] = Math.max(0.0, Math.min(1.0, v));
  }
  geometry.setAttribute('uv', new T.BufferAttribute(uvs, 2));
  return geometry;
}

/**
 * Compute exact radial & axial scales for a knobby mud tyre + bespoke Sculta wheel rim
 * so outer tyre diameter matches Rust `wheelLayout.radiusM` 1:1 and the rim outer lip
 * seats snugly into the tyre bead with zero air gap.
 */
export function computeWheelScales(wheelLayout, measuredRimRadiusM = null, measuredRimWidthM = null) {
  const radiusM = wheelLayout?.radiusM ?? 0.33;
  const widthM = wheelLayout?.widthM ?? 0.25;
  const rimR = measuredRimRadiusM && measuredRimRadiusM > 0.05
    ? measuredRimRadiusM
    : (wheelLayout?.rimRadiusM ?? 0.215);
  const rimW = measuredRimWidthM && measuredRimWidthM > 0.05 ? measuredRimWidthM : 0.23;

  const tyreRScale = radiusM / KNOBBY_NATIVE_OUTER_R;
  const tyreWScale = widthM / KNOBBY_NATIVE_WIDTH_M;
  const scaledBeadR = KNOBBY_NATIVE_BEAD_R * tyreRScale;
  // Ensure rim lip overlaps tyre inner bead by at least 8 mm so zero gap ever shows!
  const minRimOuterR = scaledBeadR + 0.008;
  const rimRScale = rimR < minRimOuterR ? (minRimOuterR / rimR) : 1.0;
  // Keep rim barrel comfortably inside tyre sidewall width (~88-94% of tyre section width)
  const targetRimW = Math.max(0.18, widthM * 0.90);
  const rimWScale = Math.max(0.82, Math.min(1.12, targetRimW / rimW));

  return { tyreRScale, tyreWScale, rimRScale, rimWScale };
}

function configureTexture(T, tex, { srgb = false, repeat = true } = {}) {
  if (!tex) return null;
  tex.colorSpace = srgb ? T.SRGBColorSpace : T.NoColorSpace;
  tex.wrapS = repeat ? T.RepeatWrapping : T.ClampToEdgeWrapping;
  tex.wrapT = repeat ? T.RepeatWrapping : T.ClampToEdgeWrapping;
  if ('anisotropy' in tex) tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

async function loadTexSafe(T, loader, assetCache, relKey, fallbackUrl, opts) {
  if (!loader || typeof loader.loadAsync !== 'function') return Promise.resolve(null);
  if (assetCache?.loadBitmapTexture && typeof createImageBitmap === 'function' && T.Texture) {
    try {
      return configureTexture(T, await assetCache.loadBitmapTexture(T, relKey, fallbackUrl), opts);
    } catch { /* Fall back to Three's default decoder. */ }
  }
  const url = assetCache?.getVersionedUrl ? assetCache.getVersionedUrl(relKey, fallbackUrl) : fallbackUrl;
  return loader.loadAsync(url).then(tex => configureTexture(T, tex, opts)).catch(() => null);
}

/**
 * Load & cache Nano Banana PBR packs for a Sculta vehicle (`paint_alb/nrm/arm`, `decal`)
 * plus the shared dark hot-rolled demolition steel pack (`shared/armor_alb/nrm/arm`).
 */
export async function loadScultaVehicleTextures(T, manifest, { textureLoader = null, assetCache = null } = {}) {
  const loader = textureLoader || (T.TextureLoader ? new T.TextureLoader() : null);
  if (!loader) {
    return { paintAlb: null, paintNrm: null, paintArm: null, decal: null, armorAlb: null, armorNrm: null, armorArm: null };
  }

  let sharedPromise = _sharedArmorPackCache.get(T);
  if (!sharedPromise) {
    sharedPromise = Promise.all([
      loadTexSafe(T, loader, assetCache, 'textures/vehicles/shared/armor_alb.webp', './textures/vehicles/shared/armor_alb.webp', { srgb: true, repeat: true }),
      loadTexSafe(T, loader, assetCache, 'textures/vehicles/shared/armor_nrm.webp', './textures/vehicles/shared/armor_nrm.webp', { srgb: false, repeat: true }),
      loadTexSafe(T, loader, assetCache, 'textures/vehicles/shared/armor_arm.webp', './textures/vehicles/shared/armor_arm.webp', { srgb: false, repeat: true }),
    ]).then(([armorAlb, armorNrm, armorArm]) => ({ armorAlb, armorNrm, armorArm }));
    _sharedArmorPackCache.set(T, sharedPromise);
  }

  let mapForT = _vehicleTexPackCache.get(T);
  if (!mapForT) {
    mapForT = new Map();
    _vehicleTexPackCache.set(T, mapForT);
  }

  const id = manifest.id;
  let vehPromise = mapForT.get(id);
  if (!vehPromise) {
    const dir = (manifest.assets?.textureDir || `./textures/vehicles/${id}`).replace(/\/+$/, '');
    const relPrefix = dir.replace(/^\.\//, '');
    vehPromise = Promise.all([
      loadTexSafe(T, loader, assetCache, `${relPrefix}/paint_alb.webp`, `${dir}/paint_alb.webp`, { srgb: true, repeat: true }),
      loadTexSafe(T, loader, assetCache, `${relPrefix}/paint_nrm.webp`, `${dir}/paint_nrm.webp`, { srgb: false, repeat: true }),
      loadTexSafe(T, loader, assetCache, `${relPrefix}/paint_arm.webp`, `${dir}/paint_arm.webp`, { srgb: false, repeat: true }),
      manifest.assets?.useFlatDecalPlate
        ? loadTexSafe(T, loader, assetCache, `${relPrefix}/decal.webp`, `${dir}/decal.webp`, { srgb: true, repeat: false })
        : Promise.resolve(null),
    ]).then(([paintAlb, paintNrm, paintArm, decal]) => ({ paintAlb, paintNrm, paintArm, decal }));
    mapForT.set(id, vehPromise);
  }

  const [shared, veh] = await Promise.all([sharedPromise, vehPromise]);
  return { ...veh, ...shared };
}

function classifyScultaMesh(nodeName, matName) {
  const n = String(nodeName || '');
  const m = String(matName || '').toLowerCase();

  if (/^Number_Plate_(FL|FR)$/i.test(n) || m === 'decal_plate' || m === 'number_plate') return 'decal_plate';
  if (/Glass/i.test(n) || m === 'glass_tinted') return 'glass';
  if (n === 'Roof_Lamps' && m === 'beacon_amber') return 'lamp_beacon';
  if (m === 'beacon_amber') return 'lamp_beacon';
  if (n === 'Roof_Lamps' && /lamp_head/.test(m)) return 'lamp_roof';
  if (m === 'lamp_head' || (n === 'Nose_Lamps' && !m)) return 'lamp_head';
  if (n === 'Tail_Stop_Lamps' || m === 'lamp_stop' || m === 'lamp_tail_red') return 'lamp_stop';
  if (n === 'Tail_Reverse' || m === 'lamp_reverse') return 'lamp_reverse';
  if (n === 'Tail_Indicators' || m === 'lamp_indicator' || m === 'lamp_amber' || m === 'lamp_marker_amber') return 'lamp_indicator';
  if (m === 'paint_primary') return 'paint_primary';
  if (m === 'paint_accent') return 'paint_accent';
  if (m === 'armor_steel' || m === 'skid_steel') return 'armor_steel';
  if (m === 'chrome_steel') return 'chrome';
  if (m === 'exhaust_steel') return 'exhaust';
  if (n === 'Interior_Cockpit') return 'interior';
  return 'trim';
}

function shouldCastScultaShadow(nodeName, kind) {
  if (kind === 'glass' || kind === 'decal_plate' || kind === 'interior') return false;
  if (/^lamp_/.test(kind)) return false;
  if (/Window_Mesh|Grille/i.test(nodeName || '')) return false;
  return true;
}

function measureRimBounds(T, rimScene) {
  if (!rimScene?.traverse) return { radiusM: null, widthM: null };
  let maxR = 0;
  let zMin = Infinity;
  let zMax = -Infinity;
  rimScene.traverse(o => {
    if (!o.isMesh || !o.geometry?.attributes?.position) return;
    const pos = o.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const r = Math.hypot(x, y);
      if (r > maxR) maxR = r;
      if (z < zMin) zMin = z;
      if (z > zMax) zMax = z;
    }
  });
  return {
    radiusM: maxR > 0.05 ? maxR : null,
    widthM: Number.isFinite(zMin) && zMax > zMin ? (zMax - zMin) : null,
  };
}

/**
 * Build a complete playable WebGPU Sculta vehicle rig wired to Rust physics,
 * TSL GPU crash deformation, Nano Banana PBR maps, dynamic weather grime,
 * live headlamps/taillamps/beacons, and 4 articulated knobby+Sculta-rim wheels.
 */
export function buildScultaVehicleRig(T, TSL, bodyGltf, rimGltf, manifest, {
  knobbyWheelScene = null,
  textures = null,
  bindFleetGlass = null,
  rival = false,
  rig,
} = {}) {
  const showroomPanels = [];
  const scultaRoot = new T.Group();
  scultaRoot.name = `ScultaVehicle_${manifest.id}`;
  scultaRoot.visible = false;

  // Offset Sculta body root by -OFFROAD_LIFT_M (-0.088 m) so Z=0 ground plane seats
  // identically to Rust equilibrium heave (+0.088 m) with zero floating!
  const bodyGroup = new T.Group();
  bodyGroup.name = `ScultaBody_${manifest.id}`;
  bodyGroup.position.set(0, -OFFROAD_LIFT_M, 0);
  const bodyScene = bodyGltf.scene.clone(true);
  // The detailed cabin includes the animated steering wheel, seats and dash.
  bodyScene.getObjectByName('Interior_Cockpit')?.removeFromParent();
  bodyGroup.add(bodyScene);
  scultaRoot.add(bodyGroup);

  const mainBank = TSL ? createTslDeformBank(T, TSL, MAX_NODES, MAX_IMPS) : null;
  const frontEngined = !rival && manifest.id !== 'dune-viper-92' && manifest.id !== 'valkyrie-85';
  let powerUnitBaseFrontX = null;
  let powerUnitHalfY = 0.34;
  if (mainBank && frontEngined) {
    // Stop front grille & nose skins from crushing past the rigid front-mounted Power unit.
    mainBank.engineFace = TSL.uniform(new T.Vector4(0, 0, 0, 0));
    mainBank.engineMinX = manifest.id === 'sierra-4x4' ? 1.54 : manifest.id === 'ironclad-v8' ? 1.36 : 1.18;
    mainBank.engineSumpZ = manifest.id === 'sierra-4x4' ? 0.30 : 0.16;
    mainBank.engineMidZ = manifest.id === 'sierra-4x4' ? 0.68 : 0.48;
    mainBank.engineVerticalBuckle = 0.12;
    mainBank.engineReliefSlope = 0.04;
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

  const lampUniforms = {
    head: TSL ? TSL.uniform(new T.Color(0x000000)) : null,
    roof: TSL ? TSL.uniform(new T.Color(0x000000)) : null,
    stop: TSL ? TSL.uniform(new T.Color(0x000000)) : null,
    indicator: TSL ? TSL.uniform(new T.Color(0x000000)) : null,
    reverse: TSL ? TSL.uniform(new T.Color(0x000000)) : null,
    beacon: TSL ? TSL.uniform(new T.Color(0x000000)) : null,
  };
  const fallbackLampMats = { head: [], roof: [], stop: [], indicator: [], reverse: [], beacon: [] };

  const ownedGeoms = [];
  const ownedMats = [];
  const panes = new Map();
  // Body shells are authored in a shared body space. Reuse a shader only
  // for the same original material, finish, attributes and exact rest pose
  // on this one car. Glass binds separate camera feeds and damage slots.
  const finishes = new Map();
  const paneSlots = { Windscreen_Glass: 0, Door_FL_Glass: 1, Door_FR_Glass: 2, Rear_Glass: 7 };

  scultaRoot.updateMatrixWorld(true);
  const rootInv = new T.Matrix4().copy(scultaRoot.matrixWorld).invert();
  const threeToBlender = new T.Matrix4().set(
    1, 0, 0, 0,
    0, 0, -1, 0,
    0, 1, 0, 0,
    0, 0, 0, 1,
  );

  const useFlatDecalPlate = !!manifest.assets?.useFlatDecalPlate;
  const specClearcoat = manifest.assets?.clearcoat ?? 0.60;

  bodyScene.traverse(obj => {
    if (!obj.isMesh || !obj.geometry) return;
    // glTF gives multi-material primitives generated child names.
    // Resolve the actual assembly for the roof bank and indicator lenses.
    const assembly = obj.parent?.name;
    const nodeName = assembly === 'Roof_Lamps' || assembly === 'Nose_Lamps'
      ? assembly : obj.name || assembly || '';
    const origMat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    const matName = origMat?.name || '';
    const kind = classifyScultaMesh(nodeName, matName);
    // The beam pivots are posed by suspension travel. A second chassis skin
    // would bend these rigid housings and double their wheel-end motion.
    if (nodeName === 'Beam_Front' || nodeName === 'Beam_Rear') {
      obj.userData.__dynamicCarNode = true;
      obj.receiveShadow = true;
      return;
    }
    const hasVCol = !!obj.geometry.attributes?.color;

    obj.userData.__dynamicCarNode = true;
    obj.castShadow = shouldCastScultaShadow(nodeName, kind);
    obj.receiveShadow = kind !== 'glass' && !/^lamp_/.test(kind);
    obj.userData.noCastShadow = !obj.castShadow;
    obj.frustumCulled = false;

    const meshToBody = threeToBlender.clone().multiply(rootInv).multiply(obj.matrixWorld);
    const bodyToMesh = meshToBody.clone().invert();

    // Clone geometry before mutating UVs so shared/instanced Sculta nodes (e.g., Sierra Number_Plate_FL/FR) never collide!
    const lens = kind === 'lamp_head' || kind === 'lamp_roof';
    // Preserve the lofted front and quarter glass on the muscle car
    // and coupé. The truck and van use flat Sculta plates.
    const windscreen = !rival && nodeName === 'Windscreen_Glass';
    const flatGlass = kind === 'glass' && (nodeName.startsWith('Door_') ||
      manifest.simSpecIndex === 2 || manifest.simSpecIndex === 4);
    const subdivideBody = !rival && /^(Body_Main|Body_Accent|Bonnet|Grille|Fender_Flares)/.test(nodeName);
    if (windscreen || flatGlass || lens || subdivideBody || kind === 'paint_primary' || kind === 'paint_accent' || kind === 'armor_steel' || (kind === 'decal_plate' && useFlatDecalPlate)) {
      let g = obj.geometry.clone();
      if (!rival && kind === 'decal_plate' && useFlatDecalPlate) {
        g = dentSurface(T, g, false, 0.09);
      } else if (subdivideBody) {
        g = dentSurface(T, g, false, 0.22);
      }
      ownedGeoms.push(g);
      if (windscreen) {
        prepareWindscreen(T, g, flatGlass);
      } else if (flatGlass) {
        crownGlass(g, nodeName);
      } else if (lens) {
        fitSealedBeams(T, g, manifest.simSpecIndex, kind === 'lamp_roof');
      } else if (kind === 'decal_plate' && useFlatDecalPlate) {
        const isLeft = /_FL$/i.test(nodeName);
        applyDoorDecalUVs(T, g, isLeft);
      } else if (kind === 'armor_steel') {
        applyBoxProjectedUVs(T, g, 0.78);
      } else if (kind === 'paint_primary' || kind === 'paint_accent') {
        applyBoxProjectedUVs(T, g, 1.24);
      }
      obj.geometry = g;
    }

    // Opponents use the same UVs, GLBs and wheel mounts. The pack batches
    // these surfaces before adding its per-car damage and lamp uniforms.
    if (rival) {
      obj.userData.finish = kind;
      return;
    }
    const key = TSL && origMat?.uuid && kind !== 'glass' && !kind.startsWith('lamp_')
      ? [kind, origMat.uuid, hasVCol, ...meshToBody.elements].join('|') : null;
    const shared = key && finishes.get(key);
    if (shared) {
      obj.material = shared.race;
      if (shared.parked) showroomPanels.push({mesh:obj, ...shared});
      return;
    }
    let nextMat = null;

    if (kind === 'decal_plate' && useFlatDecalPlate && textures?.decal) {
      const m = T.MeshStandardNodeMaterial ? new T.MeshStandardNodeMaterial() : new T.MeshStandardMaterial();
      m.name = `${manifest.id}_decal_plate`;
      m.color.setHex(0xffffff);
      m.map = textures.decal;
      m.transparent = true;
      m.alphaTest = 0.08;
      m.depthWrite = false;
      m.roughness = 0.56;
      m.metalness = 0.04;
      m.polygonOffset = true;
      m.polygonOffsetFactor = -2;
      m.polygonOffsetUnits = -2;
      m.vertexColors = false;
      nextMat = m;
      if (TSL && mainBank && m.isNodeMaterial) {
        attachTslDeform(T, TSL, m, mainBank, { meshToBody, bodyToMesh, useScuff: false, innerLayer: false, paintEnv });
      }
    } else if (kind === 'paint_primary' && T.MeshPhysicalNodeMaterial && TSL && mainBank) {
      const m = new T.MeshPhysicalNodeMaterial();
      m.name = `${manifest.id}_paint_primary`;
      if (textures?.paintAlb) {
        m.color.setHex(0xffffff);
        m.map = textures.paintAlb;
        m.userData.useAlbedoMapRGB = true;
      } else {
        m.color.set(manifest.livery?.paintHex || '#884422');
      }
      if (textures?.paintNrm) {
        m.normalMap = textures.paintNrm;
        m.normalScale.set(0.72, 0.72);
      }
      if (textures?.paintArm) {
        m.userData.armMap = textures.paintArm;
      }
      m.userData.isAutomotivePaint = true;
      m.roughness = textures?.paintArm ? 0.92 : 0.36;
      m.metalness = textures?.paintArm ? 0.68 : 0.30;
      m.clearcoat = specClearcoat;
      m.clearcoatRoughness = 0.085;
      m.ior = 1.52;
      m.reflectivity = 0.90;
      m.envMapIntensity = 1.18;
      m.vertexColors = hasVCol;
      attachTslDeform(T, TSL, m, mainBank, { meshToBody, bodyToMesh, useScuff: true, innerLayer: false, paintEnv });
      nextMat = m;
    } else if (kind === 'paint_accent' && T.MeshPhysicalNodeMaterial && TSL && mainBank) {
      const m = new T.MeshPhysicalNodeMaterial();
      m.name = `${manifest.id}_paint_accent`;
      if (origMat?.color) m.color.copy(origMat.color);
      else m.color.set(manifest.livery?.accentHex || '#222428');
      if (textures?.paintNrm) {
        m.normalMap = textures.paintNrm;
        m.normalScale.set(0.28, 0.28);
      }
      m.userData.isAutomotivePaint = true;
      m.userData.useAlbedoMapRGB = true;
      m.roughness = origMat?.roughness ?? 0.42;
      m.metalness = origMat?.metalness ?? 0.24;
      m.clearcoat = Math.min(0.72, specClearcoat * 0.85);
      m.clearcoatRoughness = 0.10;
      m.ior = 1.50;
      m.envMapIntensity = 1.12;
      m.vertexColors = hasVCol;
      attachTslDeform(T, TSL, m, mainBank, { meshToBody, bodyToMesh, useScuff: true, innerLayer: false, paintEnv });
      nextMat = m;
    } else if (kind === 'armor_steel' && T.MeshStandardNodeMaterial && TSL && mainBank) {
      const m = new T.MeshStandardNodeMaterial();
      m.name = `${manifest.id}_armor_steel`;
      if (textures?.armorAlb) {
        m.color.setHex(0xffffff);
        m.map = textures.armorAlb;
      } else if (origMat?.color) {
        m.color.copy(origMat.color);
      } else {
        m.color.setHex(0x282b30);
      }
      if (textures?.armorNrm) {
        m.normalMap = textures.armorNrm;
        m.normalScale.set(0.85, 0.85);
      }
      if (textures?.armorArm) {
        m.roughnessMap = textures.armorArm;
        m.metalnessMap = textures.armorArm;
        m.aoMap = textures.armorArm;
        m.aoMapIntensity = 0.65;
      }
      m.roughness = 0.90;
      m.metalness = 0.78;
      m.envMapIntensity = 1.08;
      m.vertexColors = hasVCol;
      attachTslDeform(T, TSL, m, mainBank, { meshToBody, bodyToMesh, useScuff: true, innerLayer: false, paintEnv });
      nextMat = m;
    } else if (kind === 'glass') {
      const slot = paneSlots[nodeName.replace(/_\d+$/, '')];
      if (slot != null && bindFleetGlass) panes.set(slot, obj);
      const m = T.MeshPhysicalNodeMaterial ? new T.MeshPhysicalNodeMaterial() : new T.MeshStandardMaterial();
      m.name = `${manifest.id}_glass`;
      m.userData.rainGlass = true;
      m.color.setHex(0x101820);
      m.roughness = 0.045;
      m.metalness = 0.06;
      if ('clearcoat' in m) {
        m.clearcoat = 1.0;
        m.clearcoatRoughness = 0.025;
        m.ior = 1.52;
      }
      m.transparent = true;
      m.opacity = 0.44;
      m.depthWrite = false;
      m.envMapIntensity = 1.45;
      m.side = T.FrontSide;
      if ((!bindFleetGlass || slot == null) && TSL && mainBank && m.isNodeMaterial) {
        attachTslDeform(T, TSL, m, mainBank, { meshToBody, bodyToMesh, useScuff: false, innerLayer: false, paintEnv });
      }
      if (windscreen) finishWindscreen(TSL, m);
      nextMat = m;
    } else if (kind.startsWith('lamp_')) {
      const bankKey = kind.slice(5); // head | roof | stop | indicator | reverse | beacon
      const m = T.MeshStandardNodeMaterial ? cloneToNodeMaterial(T, origMat, { allowAutoPaint: false }) : origMat?.clone?.();
      if (m) {
        if (bankKey === 'head' || bankKey === 'roof') {
          // Curved glass halogen headlamp lens with reflective chrome dish underneath
          m.map = reflectorMap(T);
          m.color.setHex(0xdce1e2);
          m.roughness = 0.09;
          m.metalness = 0.28;
          m.envMapIntensity = 1.65;
        } else {
          m.roughness = Math.min(0.22, origMat?.roughness ?? 0.16);
          m.metalness = Math.min(0.18, origMat?.metalness ?? 0.10);
          m.envMapIntensity = 1.25;
        }
        if (TSL && mainBank && m.isNodeMaterial) {
          attachTslDeform(T, TSL, m, mainBank, { meshToBody, bodyToMesh, useScuff: false, innerLayer: false, paintEnv });
          const uCol = lampUniforms[bankKey];
          if (uCol) m.emissiveNode = uCol;
        } else if (fallbackLampMats[bankKey]) {
          fallbackLampMats[bankKey].push(m);
        }
        nextMat = m;
      }
    } else {
      // Chrome, exhaust, shocks, sculpted 3D numbers, interior, grille, window mesh
      const m = T.MeshStandardNodeMaterial ? cloneToNodeMaterial(T, origMat, { allowAutoPaint: false }) : origMat?.clone?.();
      if (m) {
        if (kind === 'chrome') {
          m.metalness = 0.94;
          m.roughness = 0.14;
          m.envMapIntensity = 1.50;
        } else if (kind === 'exhaust') {
          m.metalness = 0.78;
          m.roughness = 0.36;
          m.envMapIntensity = 1.15;
        } else if (kind === 'interior') {
          m.roughness = Math.max(0.75, m.roughness ?? 0.85);
          m.metalness = Math.min(0.15, m.metalness ?? 0.08);
          m.envMapIntensity = 0.45;
        }
        if (TSL && mainBank && m.isNodeMaterial && kind !== 'interior') {
          attachTslDeform(T, TSL, m, mainBank, {
            meshToBody,
            bodyToMesh,
            useScuff: false,
            innerLayer: kind === 'interior',
            paintEnv,
          });
        }
        nextMat = m;
      }
    }

    if (nextMat) {
      const finish = {race:nextMat};
      if (key) finishes.set(key, finish);
      ownedMats.push(nextMat);
      obj.material = nextMat;
      // A parked, undamaged panel needs its authored PBR finish, but no per-mesh
      // impact buffers, bend Jacobians, scratches or weather accumulation.
      if (nextMat.positionNode) {
        const parked = cloneToNodeMaterial(T, nextMat);
        // All showroom bulbs use the same shader. Share the live uniform's
        // Color so changing lights still updates both modes.
        if (nextMat.emissiveNode?.value?.isColor) {
          parked.emissive = nextMat.emissiveNode.value;
          parked.emissiveIntensity = 1;
        }
        parked.alphaTest = nextMat.alphaTest;
        parked.polygonOffset = nextMat.polygonOffset;
        parked.polygonOffsetFactor = nextMat.polygonOffsetFactor;
        parked.polygonOffsetUnits = nextMat.polygonOffsetUnits;
        if (kind === 'paint_primary') {
          parked.map = textures?.paintAlb || null;
          parked.roughnessMap = parked.metalnessMap = parked.aoMap = textures?.paintArm || null;
          parked.aoMapIntensity = 0.4;
        }
        if (windscreen) finishWindscreen(TSL, parked);
        finish.parked = parked;
        ownedMats.push(parked);
        showroomPanels.push({ mesh: obj, race: nextMat, parked });
      }
    }
  });

  const parkedGlass = Array.from(panes.values(), mesh => ({mesh, parked:mesh.material}));
  const glass = panes.size ? bindFleetGlass(panes, mainBank, rootInv) : null;
  for (const rec of parkedGlass) showroomPanels.push({...rec, race:rec.mesh.material});

  // Mount 4 live wheel hubs (`Upright_FL/FR/RL/RR` -> `Spin_FL/FR/RL/RR`) matching Rust `wheelLayout` 1:1
  const wl = manifest.wheelLayout;
  const measuredRim = measureRimBounds(T, rimGltf?.scene);
  const { tyreRScale, tyreWScale, rimRScale, rimWScale } = computeWheelScales(
    wl,
    measuredRim.radiusM,
    measuredRim.widthM,
  );
  const rimNeedsFlip = (manifest.assets?.rimOuterAxis || '-Z') === '-Z';

  const parkedTyres = [];
  const cornerDefs = [
    { key: 'FL', x: wl.frontX, z: -wl.frontHalfTrack, isLeft: true },
    { key: 'FR', x: wl.frontX, z: wl.frontHalfTrack, isLeft: false },
    { key: 'RL', x: wl.rearX, z: -wl.rearHalfTrack, isLeft: true },
    { key: 'RR', x: wl.rearX, z: wl.rearHalfTrack, isLeft: false },
  ];

  for (const c of cornerDefs) {
    const upright = new T.Group();
    upright.name = `Upright_${c.key}`;
    upright.userData.part_id = `asti.asset07/Upright_${c.key}`;
    upright.position.set(c.x, wl.radiusM, c.z);

    const spin = new T.Group();
    spin.name = `Spin_${c.key}`;
    spin.userData.part_id = `asti.asset07/Spin_${c.key}`;
    upright.add(spin);

    const wheelHolder = new T.Group();
    wheelHolder.name = `Sculta_Wheel_${c.key}`;
    // Flip left wheels 180 deg around Y so outer rim face (+Z inside wheelHolder) points outward (-Z on left, +Z on right)!
    if (c.isLeft) wheelHolder.rotation.y = Math.PI;
    spin.add(wheelHolder);

    // 1. 3D knobby mud tyre (scaled to exact Rust radiusM & widthM; stock steelie hidden!)
    if (knobbyWheelScene?.clone) {
      const tyreClone = knobbyWheelScene.clone(true);
      tyreClone.name = `Sculta_Knobby_Tyre_${c.key}`;
      tyreClone.scale.set(tyreRScale, tyreRScale, tyreWScale);
      const toRemove = [];
      tyreClone.traverse(m => {
        if (!m.isMesh) return;
        const mn = m.name || '';
        if (mn.includes('Offroad_Knobby_Tyre')) {
          parkedTyres.push({ mesh: m, parked: m.material });
          m.userData.part_id = `asti.asset07/Tyre_${c.key}_Rubber`;
          m.userData.__dynamicCarNode = true;
          m.castShadow = true;
          m.receiveShadow = true;
        } else {
          toRemove.push(m);
        }
      });
      for (const dead of toRemove) dead.parent?.remove(dead);
      wheelHolder.add(tyreClone);
    }

    // 2. Bespoke Sculta wheel rim (oriented outward + sealed snugly into tyre bead!)
    if (rimGltf?.scene?.clone) {
      const rimClone = rimGltf.scene.clone(true);
      rimClone.name = `Sculta_Rim_${c.key}`;
      if (rimNeedsFlip) rimClone.rotation.y = Math.PI;
      rimClone.scale.set(rimRScale, rimRScale, rimWScale);
      rimClone.traverse(m => {
        if (!m.isMesh) return;
        m.userData.__dynamicCarNode = true;
        m.castShadow = true;
        m.receiveShadow = true;
        if (m.material && !rival) {
          const rm = T.MeshStandardNodeMaterial ? cloneToNodeMaterial(T, m.material, { allowAutoPaint: false }) : m.material.clone?.();
          if (rm) {
            const rn = (rm.name || '').toLowerCase();
            if (/chrome|machined|alloy|lug/.test(rn)) {
              rm.metalness = Math.max(0.82, rm.metalness ?? 0.85);
              rm.roughness = Math.min(0.24, rm.roughness ?? 0.20);
              rm.envMapIntensity = 1.45;
            } else if (/rally_white/.test(rn)) {
              rm.roughness = 0.28;
              rm.metalness = 0.14;
              rm.envMapIntensity = 1.10;
            }
            ownedMats.push(rm);
            m.material = rm;
          }
        }
      });
      wheelHolder.add(rimClone);
    }

    scultaRoot.add(upright);
  }

  if (rival) return { root: scultaRoot, bodyGroup };
  bindTyreContact(T, TSL, mainBank, scultaRoot, wl);

  // Dynamic physical headlamps & brake/reverse SpotLights + soft TSL beam cones attached to bodyGroup
  const lampRigGroup = new T.Group();
  lampRigGroup.name = `ScultaLamps_${manifest.id}`;
  bodyGroup.add(lampRigGroup);

  const beamGeom = T.ConeGeometry ? new T.ConeGeometry(0.92, 5.2, 16, 1, true) : null;
  if (beamGeom) {
    beamGeom.translate(0, -2.6, 0);
    beamGeom.rotateZ(Math.PI / 2);
    ownedGeoms.push(beamGeom);
  }
  let beamOpacityUniform = null;
  let beamMat = null;
  if (beamGeom && TSL && T.MeshBasicNodeMaterial) {
    const { float, uniform, uv, normalView, positionViewDirection, dot, abs, max, pow, smoothstep } = TSL;
    beamOpacityUniform = uniform(0.0);
    const uBeamColor = uniform(new T.Color(0xffe6ad));
    const vUv = uv();
    const axial = smoothstep(0.02, 0.92, vUv.y).mul(smoothstep(0.94, 1.0, vUv.y).oneMinus());
    const fresnel = pow(max(float(1e-4), abs(dot(normalView, positionViewDirection))), 1.75);
    beamMat = new T.MeshBasicNodeMaterial();
    beamMat.colorNode = uBeamColor;
    beamMat.opacityNode = beamOpacityUniform.mul(axial).mul(axial).mul(fresnel);
    beamMat.transparent = true;
    beamMat.depthWrite = false;
    beamMat.blending = T.AdditiveBlending;
    beamMat.side = T.DoubleSide;
    ownedMats.push(beamMat);
  }

  const headSpots = [];
  const headBeams = [];
  for (const [bx, by, bz] of manifest.emitters?.headlamps || []) {
    const pivot = new T.Group();
    pivot.position.set(bx, bz, -by);
    lampRigGroup.add(pivot);
    if (beamGeom && beamMat) {
      const bm = new T.Mesh(beamGeom, beamMat);
      bm.visible = false;
      bm.castShadow = false;
      bm.userData.noCastShadow = true;
      pivot.add(bm);
      headBeams.push(bm);
    }
    if (T.SpotLight) {
      const spot = new T.SpotLight(0xffe7c2, 0, 58, Math.PI * 0.25, 0.45, 2.0);
      spot.userData.projector = true;
      spot.position.set(0.05, 0, 0);
      const tgt = new T.Object3D();
      tgt.position.set(16.0, -1.7, 0);
      pivot.add(spot);
      pivot.add(tgt);
      spot.target = tgt;
      headSpots.push({ spot, tgt });
    }
  }

  const rearSpots = [], reverseSpots = [];
  for (const [bx, by, bz] of manifest.emitters?.taillamps || []) {
    const pivot = new T.Group();
    pivot.position.set(bx, bz, -by);
    lampRigGroup.add(pivot);
    if (T.SpotLight) {
      const rSpot = new T.SpotLight(0xe80c06, 0, 6.2, Math.PI * 0.46, 0.72, 2.0);
      rSpot.position.set(-0.04, 0, 0);
      const tgt = new T.Object3D();
      tgt.position.set(-8.0, -2.0, 0);
      pivot.add(rSpot);
      pivot.add(tgt);
      rSpot.target = tgt;
      rearSpots.push(rSpot);
      const reverse = new T.SpotLight(0xf6f9ff, 0, 22, Math.PI * 0.40, 0.62, 2);
      reverse.position.set(-0.04, -0.01, Math.sign(by) * 0.12);
      reverse.target = new T.Object3D();
      reverse.target.position.set(-10, -2.2, reverse.position.z);
      pivot.add(reverse);
      pivot.add(reverse.target);
      reverseSpots.push(reverse);
    }
  }

  // Footprint-matched grounded contact AO shadow owned directly by scultaRoot
  const footprintW = Math.max(2.15, (Math.max(wl.frontHalfTrack, wl.rearHalfTrack) * 2.0 + wl.widthM) * 1.18);
  const footprintL = Math.max(3.85, (wl.frontX - wl.rearX) * 1.62);

  if (rig?.add) rig.add(scultaRoot);

  const applyPose = bindVehicle(T, scultaRoot, rig, {
    rearHandledByArm: false,
    TSL,
    knobbyWheelScene: null,
    unloadedRadiusM: wl.radiusM,
    attachKnobby: false,
    contactShadowParent: scultaRoot,
    contactShadowSize: [footprintW, footprintL],
  });

  // bindVehicle installs independent tyre deformation nodes for driving.
  // Reuse the authored rubber on all four wheels while they are unloaded.
  for (const { mesh, parked } of parkedTyres) {
    showroomPanels.push({ mesh, parked, race: mesh.material });
  }

  let dynamicLightsEnabled = true;
  let lastBodyRevision = -1;
  let lastImpressionLen = -1;
  let lastChassisRevision = -1;
  const selectNodes = strongestOffsets(MAX_NODES);
  const selectDents = strongestOffsets(MAX_IMPS);

  function setEmissiveBank(key, r, g, b) {
    const u = lampUniforms[key];
    if (u) u.value.setRGB(r, g, b);
    const list = fallbackLampMats[key];
    if (list) {
      for (const m of list) {
        if (m.emissive) {
          m.emissive.setRGB(r, g, b);
          m.emissiveIntensity = 1.0;
        }
      }
    }
  }

  function applyDamage(state, nowMs) {
    glass?.apply(state, nowMs);
    if (!mainBank || !state) return;
    if (state.chassisRevision || state.impressions?.length) mainBank.updateTyres?.(state);
    if (mainBank.engineFace) {
      if (powerUnitBaseFrontX === null) {
        const pu = bodyGroup.getObjectByName('Power unit');
        if (pu) {
          scultaRoot.updateMatrixWorld(true);
          const inv = scultaRoot.matrixWorld.clone().invert();
          const box = new T.Box3();
          pu.traverse(m => {
            if (!m.isMesh) return;
            if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
            box.union(m.geometry.boundingBox.clone().applyMatrix4(inv.clone().multiply(m.matrixWorld)));
          });
          if (Number.isFinite(box.max.x)) {
            powerUnitBaseFrontX = box.max.x;
            powerUnitHalfY = Math.max(Math.abs(box.min.z), Math.abs(box.max.z));
          }
        }
      }
      if (powerUnitBaseFrontX !== null) {
        const cn = state.chassisNodes, cs = state.chassisNodeStride || 6;
        let shiftX = 0;
        if (cn && cs >= 6 && cn.length >= 10 * cs && Math.hypot(cn[8 * cs], cn[8 * cs + 1], cn[8 * cs + 2]) > 0.1) {
          const avgDx = 0.5 * (cn[6 * cs + 3] + cn[7 * cs + 3]);
          shiftX = Math.max(-0.18, Math.min(0.02, avgDx * 0.65));
        }
        mainBank.engineFace.value.set(powerUnitBaseFrontX + shiftX + 0.015, 0, 0, powerUnitHalfY + 0.03);
      }
    }
    const impressions = state.impressions;
    const impStride = state.impressionStride || 10;
    const revision = state.bodyRevision ?? 0;
    const chassisNodes = state.chassisNodes;
    const chassisNodeStride = state.chassisNodeStride || 6;
    const cRev = state.chassisRevision ?? 0;
    const impLen = impressions ? impressions.length : 0;

    if (revision === lastBodyRevision && impLen === lastImpressionLen && cRev === lastChassisRevision) return;
    const isReset = (revision === 0 || impLen === 0) && cRev === 0;
    lastBodyRevision = revision;
    lastImpressionLen = impLen;
    lastChassisRevision = cRev;

    if (isReset) {
      resetTslDeformBank(mainBank);
      return;
    }

    let nOut = 0;
    if (chassisNodes && chassisNodeStride >= 6) {
      const active = selectNodes(chassisNodes, chassisNodeStride, 9e-6);
      for (const nb of active) {
        mainBank.nodeRestArr[nOut].set(chassisNodes[nb], chassisNodes[nb + 1], chassisNodes[nb + 2], 0);
        mainBank.nodeDispArr[nOut].set(chassisNodes[nb + 3], chassisNodes[nb + 4], chassisNodes[nb + 5], 0);
        nOut++;
      }
    }
    mainBank.uNodeCount.value = nOut;

    let iOut = 0;
    if (impressions && impStride >= 8) {
      const active = selectDents(impressions, impStride);
      for (const b of active) {
        mainBank.impPosArr[iOut].set(impressions[b], impressions[b + 1], impressions[b + 2], impressions[b + 6]);
        mainBank.impDispArr[iOut].set(impressions[b + 3], impressions[b + 4], impressions[b + 5], impressions[b + 7]);
        const spanZ = impStride >= 10 ? impressions[b + 8] : 0.45;
        const shapeKind = impStride >= 10 ? impressions[b + 9] : 0.0;
        mainBank.impShapeArr[iOut].set(spanZ, shapeKind, 0, 0);
        iOut++;
      }
    }
    mainBank.uImpCount.value = iOut;
  }

  function applyLamps(state, nowMs = performance.now(), ambientDarkness = 0, atmoHint = null) {
    const cockpit = state?.cockpit;
    const lamps = state?.lamps;
    const powerOn = cockpit ? cockpit[0] > 0.5 : true;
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
    const duskRearEnv = lowLight > 0.45 ? Math.min(1.0, (lowLight - 0.45) / 0.45) : 0.0;
    const goldenT = Math.max(0, Math.min(1, atmoHint?.goldenT ?? 0));
    const cloudDark = Math.max(0, Math.min(1, atmoHint?.cloudDarkness ?? 0));
    const autoTailLevel = Math.max(
      lowLight > 0.06 ? Math.min(1.0, 0.48 + (lowLight - 0.06) / 0.34) : 0,
      goldenT > 0.14 ? Math.min(0.94, 0.46 + goldenT * 0.48) : 0,
      cloudDark > 0.25 ? Math.min(0.84, 0.38 + (cloudDark - 0.25) * 0.62) : 0,
    );
    const tailOn = dippedOn || mainBeam || autoTailLevel > 0.05;
    const runTailGain = (dippedOn || mainBeam) ? Math.max(0.90, autoTailLevel) : Math.max(0.62, autoTailLevel);

    const frontAlive = powerOn && (!lamps || lamps[0] < 2 || lamps[1] < 2);
    const rearAlive = powerOn && (!lamps || lamps[2] < 2 || lamps[3] < 2);

    // Front headlamps & roof lightbars
    if (frontAlive && (dippedOn || mainBeam)) {
      if (mainBeam) {
        setEmissiveBank('head', 5.2, 4.4, 3.0);
        setEmissiveBank('roof', 6.0, 5.2, 3.6);
      } else {
        setEmissiveBank('head', 2.4, 1.9, 1.15);
        setEmissiveBank('roof', 1.2, 0.95, 0.55);
      }
    } else if (frontAlive && (goldenT > 0.20 || lowLight > 0.15)) {
      // Subtle warm glass filament glint when headlamps are off at golden hour / dusk
      setEmissiveBank('head', 0.14, 0.10, 0.045);
      setEmissiveBank('roof', 0.10, 0.075, 0.035);
    } else {
      setEmissiveBank('head', 0, 0, 0);
      setEmissiveBank('roof', 0, 0, 0);
    }

    // Physical headlamp SpotLights & volumetric beam cones
    const beamVisible = scultaRoot.visible && frontAlive && (mainBeam || (dippedOn && lowLight > 0.18));
    if (beamOpacityUniform) {
      beamOpacityUniform.value = beamVisible
        ? (mainBeam ? (0.10 + 0.14 * lowLight) : (0.045 + 0.085 * lowLight))
        : 0.0;
    }
    for (let i=0;i<headBeams.length;i++) {
      const bm=headBeams[i];
      bm.visible = beamVisible && (lamps?.[i] ?? 0)<2;
      if (beamVisible) bm.scale.set(mainBeam ? 1.6 : 0.95, mainBeam ? 1.15 : 0.78, mainBeam ? 1.15 : 0.78);
    }
    for (let i = 0; i < headSpots.length; i++) {
      const { spot, tgt } = headSpots[i];
      const cornerOk = powerOn && (!lamps || (lamps[i] ?? 0) < 2);
      if (scultaRoot.visible && dynamicLightsEnabled && cornerOk && (mainBeam || dippedOn)) {
        aimHeadlamp(spot,tgt,mainBeam,lowLight,lamps?.[i]>=1 ? .52 : 1);
      } else {
        spot.intensity = 0;
      }
    }

    // Ruby tail & stop lamps
    if (rearAlive) {
      if (hardBraking || braking) {
        const surge = 1.0 + Math.min(1.0, brakePedal) * 0.42;
        setEmissiveBank('stop', 2.4 * surge, 0.08 * surge, 0.03 * surge);
      } else if (tailOn) {
        const g = 0.68 + 0.32 * runTailGain;
        setEmissiveBank('stop', 1.05 * g, 0.04 * g, 0.02 * g);
      } else {
        setEmissiveBank('stop', 0.26, 0.012, 0.006);
      }
    } else {
      setEmissiveBank('stop', 0, 0, 0);
    }

    for (let i = 0; i < rearSpots.length; i++) {
      const rSpot = rearSpots[i];
      const cornerOk = powerOn && (!lamps || (lamps[i + 2] ?? 0) < 2);
      reverseSpots[i].intensity = scultaRoot.visible && dynamicLightsEnabled && cornerOk && reversing
        ? 6 + 26 * lowLight : 0;
      if (scultaRoot.visible && dynamicLightsEnabled && cornerOk && (hardBraking || (tailOn && duskRearEnv > 0.001))) {
        rSpot.color.setHex(hardBraking ? 0xe80c06 : 0xb80804);
        rSpot.distance = hardBraking ? 6.2 : 3.8;
        const brakeInt = hardBraking ? (0.85 + 6.5 * lowLight) : 0.0;
        const tailInt = (tailOn && duskRearEnv > 0.001) ? (2.4 * duskRearEnv * runTailGain) : 0.0;
        rSpot.intensity = Math.max(brakeInt, tailInt);
      } else {
        rSpot.intensity = 0;
      }
    }

    // Reverse white lamps
    if (rearAlive && reversing) {
      setEmissiveBank('reverse', 4.8, 5.2, 5.6);
    } else {
      setEmissiveBank('reverse', 0.04, 0.04, 0.045);
    }

    // Amber turn indicators
    if (rearAlive && sigPulse && (sigLeft || sigRight)) {
      setEmissiveBank('indicator', 4.2, 1.55, 0.06);
    } else {
      setEmissiveBank('indicator', 0.14, 0.05, 0.005);
    }

    // Bison V8 '74 rotating amber roof hazard beacons!
    if (powerOn) {
      const strobe = 0.35 + 0.65 * Math.pow(0.5 + 0.5 * Math.sin(nowMs * 0.011), 3.0);
      const bScale = 0.75 + 1.85 * strobe * (0.45 + 0.55 * Math.max(goldenT, lowLight));
      setEmissiveBank('beacon', 2.4 * bScale, 0.88 * bScale, 0.05 * bScale);
    } else {
      setEmissiveBank('beacon', 0, 0, 0);
    }
  }

  function setPaintEnvironment(wetness, sunDir, rainIntensity = 0, dtSec = 0, grime = null) {
    if (!paintEnv) return;
    paintEnv.uWetness.value = Math.max(0, Math.min(1, wetness ?? 0));
    paintEnv.uRainIntensity.value = Math.max(0, Math.min(1, rainIntensity ?? 0));
    if (dtSec > 0) {
      paintEnv.uRainTime.value += dtSec;
      paintEnv.uRunoff.value += dtSec * Math.min(45, Math.max(-15, grime?.speed ?? 0)) * 0.011;
    }
    if (sunDir) paintEnv.uSunDir.value.copy(sunDir).normalize();
    if (grime) {
      if (typeof grime.daylight === 'number') paintEnv.uDaylight.value = Math.max(0, Math.min(1, grime.daylight));
      const layer = grime.deposits;
      paintEnv.uWinter.value.set(layer?.snow ?? 0,layer?.slush ?? 0,layer?.frost ?? 0);
      if (layer?.channels) paintEnv.uChannels.value.fromArray(layer.channels);
      else paintEnv.uChannels.value.setScalar(0);
      if (grime.panels) paintEnv.uPanelMud.value.fromArray(grime.panels);
      else paintEnv.uPanelMud.value.setScalar(grime.mudLevel ?? 0);
      paintEnv.uStreak.value = grime.streak ?? 0;
      if (typeof grime.mudLevel === 'number') paintEnv.uMudLevel.value = Math.max(0, Math.min(1, grime.mudLevel));
      if (typeof grime.dustLevel === 'number') paintEnv.uDustLevel.value = Math.max(0, Math.min(1, grime.dustLevel));
    }
  }

  function setDynamicLightsEnabled(enabled) {
    dynamicLightsEnabled = !!enabled;
    if (!dynamicLightsEnabled) {
      for (const h of headSpots) h.spot.intensity = 0;
      for (const r of rearSpots) r.intensity = 0;
      for (const r of reverseSpots) r.intensity = 0;
    }
  }

  function recordPaintTransfer(lx, ly, lz, hexColor, radius = 0.34, intensity = 0.85) {
    if (mainBank) stampPaintTransfer(T, mainBank, lx, ly, lz, hexColor, radius, intensity);
  }

  function clearTransfers() {
    if (mainBank) clearPaintTransfers(mainBank);
  }

  function reset() {
    lastBodyRevision = -1;
    lastImpressionLen = -1;
    lastChassisRevision = -1;
    if (mainBank) resetTslDeformBank(mainBank);
  }

  function dispose() {
    glass?.dispose();
    if (scultaRoot.parent) scultaRoot.parent.remove(scultaRoot);
    for (const g of ownedGeoms) g?.dispose?.();
    for (const m of ownedMats) m?.dispose?.();
  }

  return {
    id: manifest.id,
    manifest,
    root: scultaRoot,
    bindCoachwork() {
      const material = deformCoachwork(T, TSL, scultaRoot, mainBank);
      if (material) ownedMats.push(material);
      if (glass?.fleetArms) {
        const staticWipers = scultaRoot.getObjectByName('Coach_Wipers');
        if (staticWipers) staticWipers.visible = false;
      }
    },
    bodyGroup,
    applyPose,
    setShowroomMaterials(enabled) {
      for (const { mesh, race, parked } of showroomPanels) mesh.material = enabled ? parked : race;
      if (glass?.fleetArms) {
        const staticWipers = scultaRoot.getObjectByName('Coach_Wipers');
        if (staticWipers) staticWipers.visible = !!enabled;
        if (glass.fleetArms.frame) glass.fleetArms.frame.visible = !enabled;
      }
    },
    applyShowroomStand: () => applyPose?.applyShowroomStand?.(),
    applyDamage,
    glass,
    applyLamps,
    setPaintEnvironment,
    setDynamicLightsEnabled,
    recordPaintTransfer,
    clearPaintTransfers: clearTransfers,
    reset,
    dispose,
  };
}
