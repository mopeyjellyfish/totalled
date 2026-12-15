// Pure WebGPU / Three.js r187 3D Diegetic Garage Showroom & C1 Camera Director for TOTALLED.
// Mounts 4 watertight Sculta garage kits (`garage-shell`, `garage-corkboard`, `garage-map-table`,
// `garage-props`) + Nano Banana PBR surfaces + interactive raycasted 3D Race Flyers, Lap Tickets,
// Placerville Topo Map, Weather Polaroids, Time-of-Day tags, motorized steel turntable,
// ←/→ Roll-In/Roll-Out vehicle swap (reusing real playable `car.scene` & Sculta fleet rigs with
// zero duplicate car meshes!), live exterior open-bay lighting/weather preview, and Bay Roll-Out launch.

import { buildPitEquipment, garageTexture } from './garage-props.mjs';
import { applyBoxProjectedUVs } from './vehicles/sculta-vehicle-rig.mjs';

export const GARAGE_TURNTABLE_POS = Object.freeze({ x: 2.0, y: 0.012, z: 1.2 });
export const GARAGE_TURNTABLE_HERO_YAW = -1.92; // Classic 3/4 front-left automotive showcase showing nose + side profile + door #
export const GARAGE_TURNTABLE_LAUNCH_YAW = 0.0; // Nose pointing straight East (+X) out open Hero Bay Door

export const GARAGE_STATION_ORDER = Object.freeze(['establishing', 'corkboard', 'map', 'garage', 'confirm']);

export const GARAGE_STATIONS = Object.freeze({
  establishing: Object.freeze({
    id: 'establishing',
    stepNum: 1,
    badge: '01 · ENTRY',
    label: 'Garage Overview',
    pos: [-6.92, 1.87, 5.37],
    target: [0.21, 1.43, -1.68],
    fov: 43,
    turntableYaw: GARAGE_TURNTABLE_HERO_YAW,
  }),
  corkboard: Object.freeze({
    id: 'corkboard',
    stepNum: 2,
    badge: '02 · MODE',
    label: 'Notice Board',
    pos: [-3.00, 1.69, -2.83],
    target: [-3.00, 1.69, -5.85],
    fov: 32,
    turntableYaw: GARAGE_TURNTABLE_HERO_YAW,
  }),
  map: Object.freeze({
    id: 'map',
    stepNum: 3,
    badge: '03 · MAP',
    label: 'Track Map',
    pos: [-1.07, 2.48, -1.05],
    target: [-1.58, 0.94, -2.51],
    fov: 35,
    turntableYaw: GARAGE_TURNTABLE_HERO_YAW,
  }),
  garage: Object.freeze({
    id: 'garage',
    stepNum: 4,
    badge: '04 · GARAGE',
    label: 'Vehicle Bay',
    pos: [-3.74, 1.58, 5.16],
    target: [1.65, 0.78, 0.53],
    fov: 35,
    turntableYaw: GARAGE_TURNTABLE_HERO_YAW,
  }),
  confirm: Object.freeze({
    id: 'confirm',
    stepNum: 5,
    badge: '05 · ROLL-OUT',
    label: 'Confirm & Go',
    pos: [-2.95, 1.58, 3.45],
    target: [5.80, 0.96, 1.12],
    fov: 41,
    turntableYaw: GARAGE_TURNTABLE_LAUNCH_YAW,
  }),
});

export const MODE_FLYER_DEFS = Object.freeze([
  { id: 'oval',     mode: 1, label: 'Dirt Oval Derby',  tex: 'flyer_oval.webp',     x: -0.43, y:  0.23, rotZ:  0.032, pinColor: 0xd93025 },
  { id: 'bowl',     mode: 2, label: 'Demolition Bowl',  tex: 'flyer_bowl.webp',     x:  0.43, y:  0.24, rotZ: -0.026, pinColor: 0xd93025 },
  { id: 'figure8',  mode: 3, label: 'Figure-8 Thunder', tex: 'flyer_figure8.webp',  x: -0.42, y: -0.22, rotZ: -0.028, pinColor: 0xe6a122 },
  { id: 'practice', mode: 0, label: 'Free Practice',    tex: 'flyer_practice.webp', x:  0.44, y: -0.21, rotZ:  0.022, pinColor: 0x2462a8 },
]);

export const LAP_TICKET_DEFS = Object.freeze([
  { laps: 3, label: '3 LAPS', sub: 'SPRINT',   x: -0.44 },
  { laps: 5, label: '5 LAPS', sub: 'STANDARD', x:  0.00 },
  { laps: 8, label: '8 LAPS', sub: 'ENDURO',   x:  0.44 },
]);

export const WEATHER_POLAROID_DEFS = Object.freeze([
  { id: 'dry',  label: 'DRY SUN',   tex: 'polaroid_dry.webp',  x: -0.48, rotY:  0.05 },
  { id: 'damp', label: 'DAMP CUT',  tex: 'polaroid_damp.webp', x: -0.16, rotY: -0.03 },
  { id: 'wet',  label: 'WET MUD',   tex: 'polaroid_wet.webp',  x:  0.16, rotY:  0.04 },
  { id: 'rain', label: 'RAINSTORM', tex: 'polaroid_rain.webp', x:  0.48, rotY: -0.05 },
]);

export const TOD_TAG_DEFS = Object.freeze([
  { hours: 9.5,   label: 'MORNING', sub: '09:30', x: -0.28 },
  { hours: 18.25, label: 'GOLDEN',  sub: '18:15', x:  0.02 },
  { hours: 19.35, label: 'DUSK',    sub: '19:20', x:  0.32 },
]);

/** Smooth cubic ease-in-out with zero velocity discontinuity at t=0 and t=1 (C1 continuous). */
export function easeInOutCubic(t) {
  const u = Math.max(0, Math.min(1, t));
  return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
}

/** Smooth ease-out cubic for snappy yet weighty arrivals. */
export function easeOutCubic(t) {
  const u = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - u, 3);
}

/** Quadratic Bezier evaluation in 3D scalar arrays `[x, y, z]`. */
export function evalQuadBezier3(p0, p1, p2, t) {
  const u = Math.max(0, Math.min(1, t));
  const m = 1 - u;
  return [
    m * m * p0[0] + 2 * m * u * p1[0] + u * u * p2[0],
    m * m * p0[1] + 2 * m * u * p1[1] + u * u * p2[1],
    m * m * p0[2] + 2 * m * u * p1[2] + u * u * p2[2],
  ];
}

/**
 * Compute a safe curved arc midpoint between two stations so camera transitions
 * glide smoothly around the drafting table and active vehicle with zero wall/prop clipping.
 */
export function computeTransitionArcMid(fromId, toId, fromPos, toPos) {
  const mx = (fromPos[0] + toPos[0]) * 0.5;
  const my = Math.max(fromPos[1], toPos[1]) + 0.22;
  const mz = (fromPos[2] + toPos[2]) * 0.5;
  const pair = `${fromId}->${toId}`;
  if (pair === 'corkboard->map' || pair === 'map->corkboard') {
    return [mx - 0.35, my + 0.18, mz + 0.45];
  }
  if (pair === 'map->garage' || pair === 'garage->map') {
    return [-2.35, 1.95, 1.55];
  }
  if (pair === 'garage->confirm' || pair === 'confirm->garage') {
    return [-2.25, 1.32, 3.65];
  }
  if (pair === 'corkboard->garage' || pair === 'garage->corkboard') {
    return [-3.40, 1.75, 0.80];
  }
  return [mx, my, mz];
}

// Interpolate in polar coordinates when leaving an inspection orbit. A straight
// lerp between opposite sides of the bay passes through the engine and cabin.
function orbitDelta(fromX, fromZ, toX, toZ) {
  const { x, z } = GARAGE_TURNTABLE_POS;
  const d = Math.atan2(toZ - z, toX - x) - Math.atan2(fromZ - z, fromX - x);
  return Math.atan2(Math.sin(d), Math.cos(d));
}

function orbitArc(out, fromX, fromZ, toX, toZ, delta, t) {
  const { x, z } = GARAGE_TURNTABLE_POS;
  const yaw = Math.atan2(fromZ - z, fromX - x) + delta * t;
  const r = (1 - t) * Math.hypot(fromX - x, fromZ - z) + t * Math.hypot(toX - x, toZ - z);
  out.x = Math.max(-7.2, Math.min(7.3, x + Math.cos(yaw) * r));
  out.z = Math.max(-5.2, Math.min(5.2, z + Math.sin(yaw) * r));
}

// Integrate smooth acceleration and braking ramps around a constant-speed
// middle. A cubic ease-in-out peaks at 3x average speed, skipping the most
// important part of a short move on a 60 Hz display.
function travel(u, acceleration = 0.20, braking = 0.36) {
  const speed = 1 / (1 - (acceleration + braking) / 2);
  if (u < acceleration) {
    const t = u / acceleration;
    return speed * acceleration * t * t * t * (1 - 0.5 * t);
  }
  if (u > 1 - braking) {
    const t = (1 - u) / braking;
    return 1 - speed * braking * t * t * t * (1 - 0.5 * t);
  }
  return speed * (u - acceleration / 2);
}

const CAR_SPACING = 6.6;
const SWAP_SECONDS = 0.18;

// Keep both cars a fixed distance apart throughout the swap, including reversals.
export function evalCarSwapMotion(tNorm, dir = 1, wheelRadiusM = 0.33, startX = 0) {
  const u = Math.max(0, Math.min(1, tNorm));
  const s = dir >= 0 ? 1 : -1;
  const distance = s * CAR_SPACING - startX;
  const moved = distance * travel(u, 0.15, 0.40);
  const outX = startX + moved;
  const inX = outX - s * CAR_SPACING;
  const outVisible = u < 1;
  const outSpinRad = -moved / Math.max(0.18, wheelRadiusM);
  const inSpinRad = outSpinRad;

  // Suspension settle oscillation kicks in as brakes grab (u in [0.58, 1.0])
  let settlePitch = 0;
  let settleHeave = 0;
  if (u > 0.56) {
    const k = (u - 0.56) / 0.44;
    const env = Math.exp(-5.4 * k) * Math.sin(k * Math.PI * 2.2);
    settlePitch = -s * 0.024 * env * (1 - k);
    settleHeave = -0.018 * (1 - k) * Math.abs(Math.exp(-4.8 * k) * Math.sin(k * Math.PI * 1.4));
  }
  return { outX, outVisible, outSpinRad, inX, inSpinRad, settlePitch, settleHeave };
}

/** Compute exterior open-bay lighting palette for any weather preset + time of day (hours). */
export function computeGarageExteriorPalette(weatherPreset = 'damp', timeOfDay = 9.5) {
  const h = Number.isFinite(timeOfDay) ? timeOfDay : 9.5;
  const isDusk = h >= 18.9 || h < 6.0;
  const isGolden = !isDusk && (h >= 16.5 || h <= 7.8);
  const w = String(weatherPreset || 'damp').toLowerCase();

  let sunColor = 0xfff0d8;
  let sunIntensity = 3.1;
  let sunPos = [15.5, 7.8, 3.2];
  let hemiSky = 0xeaf3ff;
  let hemiGround = 0xb89b7a;
  let hemiIntensity = 1.65;
  let vistaTint = [1.0, 1.0, 1.0];
  let apronRough = 0.68;
  let apronEnv = 0.85;
  let rainAlpha = 0.0;

  if (isGolden) {
    sunColor = 0xffb86c;
    sunIntensity = 3.3;
    sunPos = [16.0, 4.2, -3.5];
    hemiSky = 0xffd7a8;
    hemiGround = 0x997455;
    hemiIntensity = 1.42;
    vistaTint = [1.08, 0.86, 0.66];
  } else if (isDusk) {
    sunColor = 0xff8a5c;
    sunIntensity = 1.65;
    sunPos = [16.0, 2.2, -5.0];
    hemiSky = 0x6f84b8;
    hemiGround = 0x5c4c40;
    hemiIntensity = 1.05;
    vistaTint = [0.56, 0.58, 0.78];
  }

  if (w === 'dry') {
    apronRough = 0.78;
    apronEnv = 0.70;
    vistaTint = [vistaTint[0] * 1.05, vistaTint[1] * 1.01, vistaTint[2] * 0.92];
  } else if (w === 'wet') {
    sunIntensity *= 0.72;
    hemiSky = isDusk ? 0x5a6d96 : 0xcbd5e2;
    apronRough = 0.24;
    apronEnv = 1.65;
    vistaTint = [vistaTint[0] * 0.82, vistaTint[1] * 0.84, vistaTint[2] * 0.90];
  } else if (w === 'rain') {
    sunIntensity *= 0.48;
    hemiSky = isDusk ? 0x485675 : 0xa5b4c7;
    hemiIntensity *= 0.88;
    apronRough = 0.14;
    apronEnv = 1.95;
    vistaTint = [vistaTint[0] * 0.66, vistaTint[1] * 0.70, vistaTint[2] * 0.80];
    rainAlpha = 0.55;
  }

  return {
    sunColor,
    sunIntensity,
    sunPos,
    hemiSky,
    hemiGround,
    hemiIntensity,
    vistaTint,
    apronRough,
    apronEnv,
    rainAlpha,
    lampBoost: isDusk ? 1.55 : (w === 'rain' ? 1.32 : 1.0),
  };
}

function configureGarageTex(T, tex, { srgb = false, repeat = true } = {}) {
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
  const url = assetCache?.getVersionedUrl ? assetCache.getVersionedUrl(relKey, fallbackUrl) : fallbackUrl;
  if (assetCache?.loadBitmapTexture && typeof createImageBitmap === 'function' && T.Texture) {
    try {
      return configureGarageTex(T, await assetCache.loadBitmapTexture(T, relKey, fallbackUrl), opts);
    } catch { /* Fall back to Three's default decoder. */ }
  }
  return loader.loadAsync(url).then(t => configureGarageTex(T, t, opts)).catch(() => null);
}

function makeStandardNodeMat(T, params = {}) {
  const MatCtor = T.MeshStandardNodeMaterial || T.MeshStandardMaterial;
  const m = new MatCtor(params);
  return m;
}

function bindBoxPbrToMesh(T, mesh, pack, { tileMeters = 2.0, colorHex = 0xffffff, roughness = 0.85, metalness = 0.08, envMapIntensity = 0.85, normalScale = 0.85 } = {}) {
  if (!mesh?.geometry) return null;
  const g = mesh.geometry.clone();
  applyBoxProjectedUVs(T, g, tileMeters);
  if (g.attributes.uv && !g.attributes.uv1) {
    g.setAttribute('uv1', g.attributes.uv);
  }
  mesh.geometry = g;
  const m = makeStandardNodeMat(T, {
    color: colorHex,
    roughness: pack?.arm ? 1.0 : roughness,
    metalness: pack?.arm ? 1.0 : metalness,
    envMapIntensity,
  });
  if (pack?.alb) m.map = pack.alb;
  if (pack?.nrm) {
    m.normalMap = pack.nrm;
    if (m.normalScale?.set) m.normalScale.set(normalScale, normalScale);
  }
  if (pack?.arm) {
    m.aoMap = pack.arm;
    m.aoMapIntensity = 0.85;
    m.roughnessMap = pack.arm;
    m.metalnessMap = pack.arm;
  }
  mesh.material = m;
  return m;
}

/** Generate a crisp CanvasTexture for a wooden-ledge Lap Ticket or Time-of-Day tag card. */
function makeTicketCanvasTexture(T, title, sub, accentHex = '#c83e1b') {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d', {willReadFrequently:true});
  ctx.setTransform(1, 0, 0, -1, 0, ctx.canvas.height);
  // Warm manila cardstock base
  ctx.fillStyle = '#f5ebd6';
  ctx.fillRect(0, 0, 512, 256);
  // Perforated stub border
  ctx.strokeStyle = '#3a2c20';
  ctx.lineWidth = 8;
  ctx.strokeRect(14, 14, 484, 228);
  ctx.strokeStyle = accentHex;
  ctx.lineWidth = 4;
  ctx.strokeRect(26, 26, 460, 204);
  // Top color ribbon
  ctx.fillStyle = accentHex;
  ctx.fillRect(26, 26, 460, 48);
  ctx.fillStyle = '#fff9f0';
  ctx.font = '900 28px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(sub, 256, 51);
  // Main bold ticket number / title
  ctx.fillStyle = '#19202a';
  ctx.font = '900 84px system-ui, -apple-system, sans-serif';
  ctx.fillText(title, 256, 152);
  const tex = garageTexture(T, ctx);
  tex.colorSpace = T.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/** Generate a crisp transparent red "ENTERED" rubber ink stamp CanvasTexture for selected corkboard flyer. */
function makeEnteredStampTexture(T) {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d', {willReadFrequently:true});
  ctx.setTransform(1, 0, 0, -1, 0, ctx.canvas.height);
  ctx.clearRect(0, 0, 512, 256);
  ctx.save();
  ctx.translate(256, 128);
  ctx.rotate(-0.18);
  ctx.strokeStyle = 'rgba(208, 34, 22, 0.92)';
  ctx.lineWidth = 14;
  ctx.strokeRect(-210, -72, 420, 144);
  ctx.lineWidth = 5;
  ctx.strokeRect(-196, -58, 392, 116);
  ctx.fillStyle = 'rgba(208, 34, 22, 0.92)';
  ctx.font = '900 80px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('ENTERED', 0, 5);
  ctx.restore();
  const tex = garageTexture(T, ctx);
  tex.colorSpace = T.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/** Generate crisp white Polaroid frame bottom caption texture. */
function makePolaroidCaptionTexture(T, label) {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d', {willReadFrequently:true});
  ctx.setTransform(1, 0, 0, -1, 0, ctx.canvas.height);
  ctx.fillStyle = '#f8f5ee';
  ctx.fillRect(0, 0, 256, 64);
  ctx.fillStyle = '#202630';
  ctx.font = '800 30px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 128, 34);
  const tex = garageTexture(T, ctx);
  tex.colorSpace = T.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Cached wheel spin node lookup so ←/→ swap & bay roll-out never traverse scene graphs per frame! */
const _wheelSpinNodeCache = new WeakMap();
function getWheelSpinNodes(root) {
  if (!root) return [];
  let cached = _wheelSpinNodeCache.get(root);
  if (!cached) {
    cached = [];
    root.traverse(obj => {
      const n = obj.name || '';
      if (n === 'Spin_FL' || n === 'Spin_FR' || n === 'Spin_RL' || n === 'Spin_RR') {
        cached.push(obj);
      }
    });
    _wheelSpinNodeCache.set(root, cached);
  }
  return cached;
}

/** Helper to spin all 4 wheel `Spin_FL/FR/RL/RR` nodes on either `#88 Asti` or any Sculta rig during swap/roll-out! */
function spinVehicleWheels(root, deltaRad) {
  if (!root || !deltaRad) return;
  const nodes = getWheelSpinNodes(root);
  for (let i = 0; i < nodes.length; i++) {
    nodes[i].rotation.z += deltaRad;
  }
}

/** Generate a single shared soft radial contact-shadow CanvasTexture for static shop furniture grounding. */
function makePropAoTexture(T) {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d', {willReadFrequently:true});
  ctx.setTransform(1, 0, 0, -1, 0, ctx.canvas.height);
  const g = ctx.createRadialGradient(64, 64, 10, 64, 64, 62);
  g.addColorStop(0.0, 'rgba(12, 10, 8, 0.56)');
  g.addColorStop(0.55, 'rgba(12, 10, 8, 0.30)');
  g.addColorStop(1.0, 'rgba(12, 10, 8, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = garageTexture(T, ctx);
  tex.needsUpdate = true;
  return tex;
}

/** Generate a whisper-soft angled volumetric sunbeam shaft texture (0.01 ms GPU additive atmosphere!). */
function makeSunbeamShaftTexture(T) {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 256;
  const ctx = c.getContext('2d', {willReadFrequently:true});
  ctx.setTransform(1, 0, 0, -1, 0, ctx.canvas.height);
  const gradV = ctx.createLinearGradient(0, 0, 0, 256);
  gradV.addColorStop(0.0, 'rgba(255, 240, 206, 0.0)');
  gradV.addColorStop(0.18, 'rgba(255, 238, 200, 0.85)');
  gradV.addColorStop(0.72, 'rgba(255, 228, 180, 0.30)');
  gradV.addColorStop(1.0, 'rgba(255, 224, 170, 0.0)');
  ctx.fillStyle = gradV;
  ctx.fillRect(0, 0, 128, 256);
  // Soft horizontal bell-curve feather via destination-in mask
  ctx.globalCompositeOperation = 'destination-in';
  const gradH = ctx.createLinearGradient(0, 0, 128, 0);
  gradH.addColorStop(0.0, 'rgba(0,0,0,0.0)');
  gradH.addColorStop(0.28, 'rgba(0,0,0,0.85)');
  gradH.addColorStop(0.50, 'rgba(0,0,0,1.0)');
  gradH.addColorStop(0.72, 'rgba(0,0,0,0.85)');
  gradH.addColorStop(1.0, 'rgba(0,0,0,0.0)');
  ctx.fillStyle = gradH;
  ctx.fillRect(0, 0, 128, 256);
  const tex = garageTexture(T, ctx);
  tex.colorSpace = T.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function freezeStaticSubtree(root) {
  if (!root) return;
  root.updateMatrixWorld(true);
  root.traverse(o => {
    o.matrixAutoUpdate = false;
    o.updateMatrix();
  });
}

/** Reset any temporary garage local offset/pitch on a vehicle root before returning to live Rust drive-pose! */
function resetVehicleLocalTransform(root) {
  if (!root) return;
  root.position.set(0, 0, 0);
  root.rotation.set(0, 0, 0);
}

/**
 * Create the complete 3D Diegetic Garage Showroom + C1 Camera Director.
 */
export function createGarageShowroom3D(T, TSL, scene, opts = {}) {
  const {
    loader = null,
    assetCache = null,
    rig = null,
    onStationChange = null,
    onSelectMode = null,
    onSelectLaps = null,
    onSelectWeather = null,
    onSelectTimeOfDay = null,
    vehicles = [],
    paints = [],
    onSelectVehicle = null,
    onSelectArmor = null,
    onSelectPaint = null,
    onLaunch = null,
    onRolloutComplete = null,
    onCue = null,
  } = opts;

  const group = new T.Group();
  group.name = 'GARAGE_SHOWROOM_3D';
  group.visible = false;
  scene.add(group);

  const texLoader = T.TextureLoader ? new T.TextureLoader() : null;
  const raycaster = new T.Raycaster();
  const pointerNdc = new T.Vector2();

  // Camera director state (C1 single-stage Bezier position + Quaternion.slerp)
  let activeStation = 'establishing';
  let transition = null;
  const curCamPos = new T.Vector3(...GARAGE_STATIONS.establishing.pos);
  const curCamQuat = new T.Quaternion();
  let curCamFov = GARAGE_STATIONS.establishing.fov;
  const tmpCam = new T.PerspectiveCamera(37, 16 / 9, 0.2, 200);
  const tmpVecA = new T.Vector3();
  const tmpQuatA = new T.Quaternion();
  const previousPos = new T.Vector3();
  const previousQuat = new T.Quaternion();
  let previousFov = curCamFov;
  let previousDt = 0;

  function stationQuat(st) {
    tmpCam.position.set(st.pos[0], st.pos[1], st.pos[2]);
    tmpCam.up.set(0, 1, 0);
    tmpCam.lookAt(st.target[0], st.target[1], st.target[2]);
    return tmpCam.quaternion.clone();
  }
  curCamQuat.copy(stationQuat(GARAGE_STATIONS.establishing));

  // Garage Bay 360° Orbit state (only active when on `garage` station!)
  const orbitAim = new T.Vector3(...GARAGE_STATIONS.garage.target);
  let orbitYawOffset = 0;
  let orbitPitchOffset = 0;
  let orbitDistScale = 1.0;
  let isOrbitDragging = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let dragMovedPx = 0;

  // Turntable & Vehicle Swap state
  let turntablePivot = new T.Group();
  turntablePivot.name = 'Garage_Turntable_Pivot';
  turntablePivot.position.set(GARAGE_TURNTABLE_POS.x, GARAGE_TURNTABLE_POS.y, GARAGE_TURNTABLE_POS.z);
  group.add(turntablePivot);

  let turntableYaw = GARAGE_TURNTABLE_HERO_YAW;
  let turntableTargetYaw = GARAGE_TURNTABLE_HERO_YAW;
  let previousYaw = turntableYaw;
  let swapAnim = null;
  let rolloutAnim = null; // { activeRoot, wheelR, t, dur, dist, lastX, triggeredDone }

  // Selection state mirrored onto 3D props
  let selectedMode = 1; // 0=practice, 1=oval, 2=bowl, 3=figure8
  let selectedLaps = 5;
  let selectedWeather = 'damp';
  let selectedTimeOfDay = 9.5;
  let hoveredHit = null;

  // Interactive 3D target collections
  const interactables = [];
  let equipment;
  const selection = { vehicle: 0, armor: 1, paint: 0 };
  const history = [];
  let wheelUntil = 0;
  let wheelDirection = 0;
  let touchStart = null;
  let orbit = false;
  let wheelPatches = null;
  const patchPose = new T.Object3D();
  let intro = 0;
  const flyerItems = new Map();
  const ticketItems = new Map();
  const polaroidItems = new Map();
  const todItems = new Map();
  let enteredStampMesh = null;
  let mapPinObj = null;
  let mapPinBounceT = 0;
  let pinRestHeight = 0;
  let exteriorApronMat = null;
  let bayVistaMat = null;
  let rainStreaksMesh = null;
  let dustMotesMesh = null;
  let sunbeamShaftsGroup = null;
  let sunbeamShaftMat = null;
  let activeLights = null;
  let loaded = false;
  let loadPromise = null;

  // Warm Architectural Garage Lighting (zero extra shadow casters -> strictly <=16 WebGPU samplers!)
  // Reuses scene's existing `sun` for shadow casting while interior practicals add warm gallery contrast.
  const garageHemi = new T.HemisphereLight(0xeef5ff, 0xb89b7a, 1.55);
  garageHemi.position.set(0, 8, 0);
  const baySunLight = new T.DirectionalLight(0xfff0d8, 1.35);
  baySunLight.position.set(15.5, 7.8, 3.2);
  baySunLight.target.position.set(1.2, 0.7, 0.5);
  baySunLight.castShadow = false;
  const deskLampPt = new T.PointLight(0xffcf88, 2.2, 5.2, 2.0);
  deskLampPt.position.set(-1.95, 1.56, -2.75);
  const corkKeyPt = new T.PointLight(0xfff0d8, 2.1, 6.2, 1.8);
  corkKeyPt.position.set(-3.00, 2.35, -4.10);
  const bayFillPt = new T.PointLight(0xfff4e0, 1.5, 9.5, 1.7);
  bayFillPt.position.set(-0.78, 2.83, 2.76);
  group.add(garageHemi, baySunLight, baySunLight.target, deskLampPt, corkKeyPt, bayFillPt);
  activeLights = { garageHemi, baySunLight, deskLampPt, corkKeyPt, bayFillPt };

  let palette;
  const focusLights = [deskLampPt, corkKeyPt, bayFillPt];
  function focusIntensities() {
    return [
      activeStation === 'map' ? 1.55 : 0.85,
      activeStation === 'corkboard' ? 3.45 : 2.45,
      activeStation === 'garage' ? 16.8 : 8.2,
    ];
  }
  function syncExteriorLighting() {
    const pal = computeGarageExteriorPalette(selectedWeather, selectedTimeOfDay);
    palette = pal;
    baySunLight.color.setHex(pal.sunColor);
    baySunLight.intensity = pal.sunIntensity * 0.42;
    baySunLight.position.set(pal.sunPos[0], pal.sunPos[1], pal.sunPos[2]);
    garageHemi.color.setHex(pal.hemiSky);
    garageHemi.groundColor.setHex(pal.hemiGround);
    garageHemi.intensity = pal.hemiIntensity * 0.68;
    if (!transition) {
      const levels = focusIntensities();
      focusLights.forEach((light, i) => { light.intensity = levels[i] * pal.lampBoost; });
    }
    if (exteriorApronMat) {
      exteriorApronMat.roughness = pal.apronRough;
      exteriorApronMat.envMapIntensity = pal.apronEnv;
    }
    if (bayVistaMat) {
      bayVistaMat.color.setRGB(pal.vistaTint[0], pal.vistaTint[1], pal.vistaTint[2]);
    }
    if (rainStreaksMesh) {
      rainStreaksMesh.visible = pal.rainAlpha > 0.05;
      if (rainStreaksMesh.material) rainStreaksMesh.material.opacity = pal.rainAlpha;
    }
    if (sunbeamShaftMat && sunbeamShaftsGroup) {
      const clearSun = pal.rainAlpha < 0.05 && selectedWeather !== 'wet';
      const isGolden = selectedTimeOfDay >= 16.5 && selectedTimeOfDay < 18.9;
      const isDusk = selectedTimeOfDay >= 18.9 || selectedTimeOfDay < 6.0;
      sunbeamShaftsGroup.visible = clearSun && !isDusk;
      sunbeamShaftMat.opacity = isGolden ? 0.085 : 0.058;
      sunbeamShaftMat.color.setHex(isGolden ? 0xffcf88 : 0xfff0cc);
    }
  }

  function syncDiegeticSelections() {
    // 1. Move red ENTERED rubber stamp onto active mode flyer & highlight flyer border
    for (const [modeId, item] of flyerItems) {
      const sel = item.mode === selectedMode;
      item.selected = sel;
      if (item.borderMat) {
        item.borderMat.color.setHex(sel ? 0xd9481f : 0xf4efe6);
        item.borderMat.emissive?.setHex?.(sel ? 0x6b1a04 : 0x000000);
      }
      if (sel && enteredStampMesh && enteredStampMesh.parent !== item.group) {
        item.group.add(enteredStampMesh);
        enteredStampMesh.position.set(0.12, -0.104, 0.011);
        enteredStampMesh.visible = true;
      }
    }
    // 2. Highlight active Lap Ticket (dim slightly when mode doesn't use laps, e.g. Practice / Bowl)
    const lapsRelevant = selectedMode === 1 || selectedMode === 3;
    for (const [laps, item] of ticketItems) {
      item.selected = lapsRelevant && laps === selectedLaps;
      if (item.borderMat) {
        item.group.visible = lapsRelevant;
        item.borderMat.color.setHex(item.selected ? 0xd9481f : 0xdccbb2);
      }
    }
    // 3. Highlight active Weather Polaroid
    for (const [wId, item] of polaroidItems) {
      item.selected = wId === selectedWeather;
      if (item.borderMat) {
        item.borderMat.color.setHex(item.selected ? 0xd9481f : 0xfaf7f0);
        item.borderMat.emissive?.setHex?.(item.selected ? 0x5c1906 : 0x000000);
      }
    }
    // 4. Highlight active Time-of-Day Tag
    for (const [hKey, item] of todItems) {
      item.selected = Math.abs(item.hours - selectedTimeOfDay) < 0.35;
      if (item.borderMat) {
        item.borderMat.color.setHex(item.selected ? 0xd9481f : 0xede2cf);
      }
    }
    syncExteriorLighting();
  }

  async function loadAssets() {
    if (loaded) return true;
    if (loadPromise) return loadPromise;

    loadPromise = (async () => {
      const loadGlb = (rel) => {
        if (!loader) return Promise.resolve(null);
        const url = assetCache?.getVersionedUrl ? assetCache.getVersionedUrl(rel, `./${rel}`) : `./${rel}`;
        const model = assetCache?.getBinary && loader.parseAsync
          ? assetCache.getBinary(rel, './' + rel).then(({ buffer }) => loader.parseAsync(buffer, ''))
          : loader.loadAsync(url);
        return model.catch((err) => {
          console.warn(`[Garage3D] Failed to load ${rel}:`, err);
          return null;
        });
      };

      const loadPbrPack = async (base) => {
        const [alb, nrm, arm] = await Promise.all([
          loadTexSafe(T, texLoader, assetCache, `textures/garage/${base}_alb.webp`, `./textures/garage/${base}_alb.webp`, { srgb: true, repeat: true }),
          loadTexSafe(T, texLoader, assetCache, `textures/garage/${base}_nrm.webp`, `./textures/garage/${base}_nrm.webp`, { srgb: false, repeat: true }),
          loadTexSafe(T, texLoader, assetCache, `textures/garage/${base}_arm.webp`, `./textures/garage/${base}_arm.webp`, { srgb: false, repeat: true }),
        ]);
        return { alb, nrm, arm };
      };

      const [
        shellGltf,
        corkGltf,
        mapGltf,
        propsGltf,
        dressingGltf,
        concretePack,
        steelPack,
        clayPack,
        wallPack,
        corkPack,
        oakPack,
        topoTex,
        vistaTex,
        flyerTexList,
        polaroidTexList,
        signTexList,
      ] = await Promise.all([
        loadGlb('garage-shell.glb'),
        loadGlb('garage-corkboard.glb'),
        loadGlb('garage-map-table.glb'),
        loadGlb('garage-props.glb'),
        loadGlb('garage-dressing.glb'),
        loadPbrPack('concrete_floor'),
        loadPbrPack('brushed_steel'),
        loadPbrPack('clay_verge'),
        loadPbrPack('corrugated_wall'),
        loadPbrPack('cork_board'),
        loadPbrPack('oak_wood'),
        loadTexSafe(T, texLoader, assetCache, 'textures/garage/placerville_topo_map.webp', './textures/garage/placerville_topo_map.webp', { srgb: true, repeat: false }),
        loadTexSafe(T, texLoader, assetCache, 'textures/garage/bay_exterior_vista.webp', './textures/garage/bay_exterior_vista.webp', { srgb: true, repeat: false }),
        Promise.all(MODE_FLYER_DEFS.map(d =>
          loadTexSafe(T, texLoader, assetCache, `textures/garage/${d.tex}`, `./textures/garage/${d.tex}`, { srgb: true, repeat: false })
        )),
        Promise.all(WEATHER_POLAROID_DEFS.map(d =>
          loadTexSafe(T, texLoader, assetCache, `textures/garage/${d.tex}`, `./textures/garage/${d.tex}`, { srgb: true, repeat: false })
        )),
        Promise.all(['sign_records.webp', 'sign_racefab.webp', 'sign_oil.webp', 'sign_caution.webp'].map(f =>
          loadTexSafe(T, texLoader, assetCache, `textures/garage/${f}`, `./textures/garage/${f}`, { srgb: true, repeat: false })
        )),
      ]);

      // 1. Mount & texture Kit 1: Architectural Garage Shell v2
      if (shellGltf?.scene) {
        const sh = shellGltf.scene;
        sh.traverse(obj => {
          if (!obj.isMesh) return;
          const n = obj.name || '';
          obj.receiveShadow = true;
          obj.castShadow = n === 'Shell_Timber_Trusses' || n === 'Shell_Wainscot_Curb' || n === 'Shell_Safety_Yellow' || n === 'Shell_Exterior_Fence';
          if (n === 'Shell_Concrete_Floor') {
            bindBoxPbrToMesh(T, obj, concretePack, { tileMeters: 4.8, colorHex: 0xf4f0e8, roughness: 0.56, metalness: 0.04, envMapIntensity: 1.15, normalScale: 0.85 });
          } else if (n === 'Shell_Exterior_Apron') {
            exteriorApronMat = bindBoxPbrToMesh(T, obj, concretePack, { tileMeters: 4.6, colorHex: 0xede7dc, roughness: 0.66, metalness: 0.04, envMapIntensity: 0.90, normalScale: 0.80 });
          } else if (n === 'Shell_Exterior_Clay_Verge') {
            bindBoxPbrToMesh(T, obj, clayPack, { tileMeters: 3.6, colorHex: 0xf0e4d8, roughness: 0.88, metalness: 0.0, envMapIntensity: 0.40, normalScale: 1.05 });
          } else if (n === 'Shell_Exterior_Fence') {
            bindBoxPbrToMesh(T, obj, oakPack, { tileMeters: 1.8, colorHex: 0xb69572, roughness: 0.82, metalness: 0.0, envMapIntensity: 0.40, normalScale: 0.85 });
          } else if (n === 'Shell_Walls_Corrugated') {
            bindBoxPbrToMesh(T, obj, wallPack, { tileMeters: 2.6, colorHex: 0xfbf9f4, roughness: 0.56, metalness: 0.16, envMapIntensity: 0.78, normalScale: 1.0 });
          } else if (n === 'Shell_Timber_Trusses') {
            bindBoxPbrToMesh(T, obj, oakPack, { tileMeters: 2.2, colorHex: 0xc2986d, roughness: 0.78, metalness: 0.0, envMapIntensity: 0.50, normalScale: 0.80 });
          } else if (n === 'Shell_Bay_Doors_Steel') {
            bindBoxPbrToMesh(T, obj, steelPack, { tileMeters: 2.4, colorHex: 0xd4d8de, roughness: 0.36, metalness: 0.76, envMapIntensity: 1.10, normalScale: 0.65 });
          } else if (n === 'Shell_Clerestory_Glass') {
            obj.castShadow = false;
            obj.receiveShadow = false;
            obj.material = makeStandardNodeMat(T, {
              color: 0xdff0ff, roughness: 0.08, metalness: 0.1, transparent: true, opacity: 0.18, depthWrite: false,
            });
          } else if (n === 'Shell_Shop_Lamp_Bulbs') {
            obj.castShadow = false;
            obj.material = makeStandardNodeMat(T, {
              color: 0xfff1d4, emissive: 0xffd58a, emissiveIntensity: 2.8, roughness: 0.2,
            });
          }
        });
        group.add(sh);
        freezeStaticSubtree(sh);
      }

      // 2. Mount & dress Kit 2: Cork Notice Board (centered cleanly at X=-3.00 between timber posts at -4.5 & -1.5!)
      const corkMount = new T.Group();
      corkMount.name = 'Station_Corkboard';
      corkMount.position.set(-3.00, 1.72, -5.86);
      group.add(corkMount);
      if (corkGltf?.scene) {
        corkGltf.scene.traverse(obj => {
          if (!obj.isMesh) return;
          const n = obj.name || '';
          obj.receiveShadow = true;
          obj.castShadow = true;
          if (n === 'Corkboard_Cork_Slab') {
            bindBoxPbrToMesh(T, obj, corkPack, { tileMeters: 1.15, colorHex: 0xf4e3ca, roughness: 0.90, metalness: 0.0, envMapIntensity: 0.40, normalScale: 1.15 });
          } else if (n === 'Corkboard_Oak_Frame') {
            bindBoxPbrToMesh(T, obj, oakPack, { tileMeters: 1.35, colorHex: 0xd2a373, roughness: 0.60, metalness: 0.0, envMapIntensity: 0.55, normalScale: 0.78 });
          }
        });
        corkMount.add(corkGltf.scene);
      }

      // Broad hitbox on the corkboard itself so clicking it from Establishing view smoothly focuses Station 02!
      const corkOverviewHit = new T.Mesh(
        new T.BoxGeometry(2.26, 1.44, 0.12),
        new T.MeshBasicMaterial({ visible: false })
      );
      corkOverviewHit.name = 'Hit_Station_Corkboard';
      corkMount.add(corkOverviewHit);
      interactables.push({ mesh: corkOverviewHit, kind: 'station', id: 'corkboard', group: corkMount });

      // Dynamic red ENTERED rubber stamp mesh
      const stampTex = makeEnteredStampTexture(T);
      if (stampTex) {
        const stampMat = new T.MeshBasicMaterial({
          map: stampTex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4,
        });
        enteredStampMesh = new T.Mesh(new T.PlaneGeometry(0.22, 0.11), stampMat);
        enteredStampMesh.name = 'Flyer_Entered_Stamp';
      }

      // 4 Physical 3D Race Flyers pinned onto the corkboard
      MODE_FLYER_DEFS.forEach((def, idx) => {
        const fg = new T.Group();
        fg.name = `Flyer_${def.id}`;
        fg.position.set(def.x, def.y, 0.026);
        fg.rotation.z = def.rotZ;

        const borderMat = makeStandardNodeMat(T, { color: 0xf4efe6, roughness: 0.85, metalness: 0.0 });
        const backing = new T.Mesh(new T.BoxGeometry(0.43, 0.43, 0.008), borderMat);
        backing.castShadow = true;
        backing.receiveShadow = true;
        fg.add(backing);

        const artMat = makeStandardNodeMat(T, {
          color: 0xffffff,
          map: flyerTexList[idx] || null,
          roughness: 0.78,
          metalness: 0.0,
          envMapIntensity: 0.35,
        });
        const face = new T.Mesh(new T.PlaneGeometry(0.40, 0.40), artMat);
        face.position.z = 0.0055;
        fg.add(face);

        // 3D Pushpin holding top-center of flyer
        const pinMat = makeStandardNodeMat(T, { color: def.pinColor, roughness: 0.30, metalness: 0.12 });
        const pinHead = new T.Mesh(new T.CylinderGeometry(0.014, 0.011, 0.022, 14), pinMat);
        pinHead.rotation.x = Math.PI * 0.5;
        pinHead.position.set(0, 0.185, 0.014);
        fg.add(pinHead);

        corkMount.add(fg);
        const item = {
          mesh: backing,
          faceMesh: face,
          kind: 'mode',
          id: def.id,
          mode: def.mode,
          group: fg,
          borderMat,
          baseZ: 0.026,
          liftAxis: 'z',
          selected: false,
        };
        flyerItems.set(def.id, item);
        interactables.push(item);
        interactables.push({ ...item, mesh: face });
      });

      // 3 Physical Lap Tickets standing upright along the wooden bottom ledge
      LAP_TICKET_DEFS.forEach((def) => {
        const tg = new T.Group();
        tg.name = `LapTicket_${def.laps}`;
        tg.position.set(def.x, -0.59, 0.088);
        tg.rotation.x = -0.18;

        const borderMat = makeStandardNodeMat(T, { color: 0xdccbb2, roughness: 0.82, metalness: 0.0 });
        const stub = new T.Mesh(new T.BoxGeometry(0.32, 0.165, 0.012), borderMat);
        stub.castShadow = true;
        tg.add(stub);

        const tex = makeTicketCanvasTexture(T, def.label, def.sub, '#d9481f');
        const faceMat = makeStandardNodeMat(T, { color: 0xffffff, map: tex, roughness: 0.75, metalness: 0.0 });
        const face = new T.Mesh(new T.PlaneGeometry(0.30, 0.15), faceMat);
        face.position.z = 0.007;
        tg.add(face);

        corkMount.add(tg);
        const item = {
          mesh: stub,
          kind: 'laps',
          id: String(def.laps),
          laps: def.laps,
          group: tg,
          borderMat,
          baseY: -0.59,
          liftAxis: 'y',
          selected: false,
        };
        ticketItems.set(def.laps, item);
        interactables.push(item);
        interactables.push({ ...item, mesh: face });
      });

      // 3. Mount & dress Kit 3: Angled Sierra Drafting Table + 2K Placerville Topo Map + 4 Weather Polaroids + 3 ToD Tags
      const mapMount = new T.Group();
      mapMount.name = 'Station_MapTable';
      mapMount.position.set(-1.60, 0.0, -2.55);
      mapMount.rotation.y = 0.34;
      group.add(mapMount);

      if (mapGltf?.scene) {
        mapGltf.scene.traverse(obj => {
          if (!obj.isMesh) return;
          const n = obj.name || '';
          obj.receiveShadow = true;
          obj.castShadow = true;
          if (n === 'MapTable_Oak_Top') {
            bindBoxPbrToMesh(T, obj, oakPack, { tileMeters: 1.4, colorHex: 0xd8ab7b, roughness: 0.56, metalness: 0.0, envMapIntensity: 0.58, normalScale: 0.72 });
          } else if (n === 'MapTable_Lamp_Bulb') {
            obj.castShadow = false;
            obj.material = makeStandardNodeMat(T, { color: 0xfff2d6, emissive: 0xffd082, emissiveIntensity: 3.4, roughness: 0.15 });
          } else if (n === 'MapTable_Track_Pin') {
            mapPinObj = obj;
            pinRestHeight = obj.position.y;
          }
        });
        mapMount.add(mapGltf.scene);
      }

      // Tilted board surface container (+14 deg around X matches Sculta rot(+14, 0, 0) in Three.js Y-up!)
      const boardSurface = new T.Group();
      boardSurface.name = 'MapTable_Tilted_Surface';
      boardSurface.position.set(0.0, 0.96, 0.0);
      boardSurface.rotation.x = 14 * (Math.PI / 180);
      mapMount.add(boardSurface);

      // 2K Placerville Speedway Topographical Map Sheet resting flush on top of the 46mm oak board (+0.025m!)
      const mapMat = makeStandardNodeMat(T, {
        color: 0xe0dacf,
        map: topoTex || null,
        roughness: 0.82,
        metalness: 0.0,
        envMapIntensity: 0.30,
      });
      const mapSheet = new T.Mesh(new T.PlaneGeometry(1.16, 0.65), mapMat);
      mapSheet.rotation.x = -Math.PI * 0.5;
      mapSheet.position.set(0.0, 0.026, 0.12);
      mapSheet.receiveShadow = true;
      boardSurface.add(mapSheet);
      const mapOverview = new T.Mesh(new T.BoxGeometry(1.65, 0.16, 1.16), new T.MeshBasicMaterial({ visible: false }));
      boardSurface.add(mapOverview);
      interactables.push({ mesh: mapOverview, kind: 'station', id: 'map', group: mapMount });
      interactables.push({ mesh: mapSheet, station: 'map', kind: 'location', id: 'placerville', group: mapMount });

      // 4 Clipped Weather Polaroids lined along the upper drafting edge (Z_board = -0.35)
      WEATHER_POLAROID_DEFS.forEach((def, idx) => {
        const pg = new T.Group();
        pg.name = `Polaroid_${def.id}`;
        pg.position.set(def.x, 0.029, -0.35);
        pg.rotation.y = def.rotY;

        const borderMat = makeStandardNodeMat(T, { color: 0xfaf7f0, roughness: 0.72, metalness: 0.0 });
        const frame = new T.Mesh(new T.BoxGeometry(0.245, 0.008, 0.285), borderMat);
        frame.castShadow = true;
        pg.add(frame);

        const photoMat = makeStandardNodeMat(T, {
          color: 0xffffff,
          map: polaroidTexList[idx] || null,
          roughness: 0.42,
          metalness: 0.0,
          envMapIntensity: 0.45,
        });
        const photo = new T.Mesh(new T.PlaneGeometry(0.215, 0.205), photoMat);
        photo.rotation.x = -Math.PI * 0.5;
        photo.position.set(0, 0.005, -0.022);
        pg.add(photo);

        const capTex = makePolaroidCaptionTexture(T, def.label);
        if (capTex) {
          const cap = new T.Mesh(
            new T.PlaneGeometry(0.215, 0.052),
            makeStandardNodeMat(T, { color: 0xffffff, map: capTex, roughness: 0.80 })
          );
          cap.rotation.x = -Math.PI * 0.5;
          cap.position.set(0, 0.005, 0.106);
          pg.add(cap);
        }

        // Tiny dark-steel binder clip at top of Polaroid
        const clip = new T.Mesh(
          new T.BoxGeometry(0.042, 0.014, 0.022),
          makeStandardNodeMat(T, { color: 0x262a30, metalness: 0.82, roughness: 0.35 })
        );
        clip.position.set(0, 0.008, -0.140);
        pg.add(clip);

        boardSurface.add(pg);
        const item = {
          mesh: frame,
          kind: 'weather',
          id: def.id,
          group: pg,
          borderMat,
          baseY: 0.029,
          liftAxis: 'y',
          selected: false,
        };
        polaroidItems.set(def.id, item);
        interactables.push(item);
        interactables.push({ ...item, mesh: photo });
      });

      // 3 Time-of-Day Paper/Brass Tag Cards tucked along lower front strip of drafting table
      TOD_TAG_DEFS.forEach((def) => {
        const tg = new T.Group();
        tg.name = `TodTag_${def.label}`;
        tg.position.set(def.x, 0.029, 0.48);

        const borderMat = makeStandardNodeMat(T, { color: 0xede2cf, roughness: 0.78 });
        const card = new T.Mesh(new T.BoxGeometry(0.25, 0.008, 0.115), borderMat);
        card.castShadow = true;
        tg.add(card);

        const tex = makeTicketCanvasTexture(T, def.sub, def.label, '#1c4d7a');
        const face = new T.Mesh(
          new T.PlaneGeometry(0.235, 0.102),
          makeStandardNodeMat(T, { color: 0xffffff, map: tex, roughness: 0.74 })
        );
        face.rotation.x = -Math.PI * 0.5;
        face.position.y = 0.005;
        tg.add(face);

        boardSurface.add(tg);
        const item = {
          mesh: card,
          kind: 'tod',
          id: def.label,
          hours: def.hours,
          group: tg,
          borderMat,
          baseY: 0.029,
          liftAxis: 'y',
          selected: false,
        };
        todItems.set(def.label, item);
        interactables.push(item);
        interactables.push({ ...item, mesh: face });
      });

      // 4. Mount Kit 4: Motorized Brushed-Steel Turntable + Upgraded Shop Props
      if (propsGltf?.scene) {
        const pr = propsGltf.scene;
        const toReparentDeck = [];
        const toReparentRing = [];
        pr.traverse(obj => {
          if (!obj.isMesh) return;
          const n = obj.name || '';
          obj.receiveShadow = true;
          obj.castShadow = n !== 'Prop_Turntable_Deck' && n !== 'Prop_Turntable_Ring' && n !== 'Prop_Turntable_Glow';
          if (n === 'Prop_Workbench_Oak') {
            bindBoxPbrToMesh(T, obj, oakPack, { tileMeters: 1.6, colorHex: 0xd0a172, roughness: 0.62, metalness: 0.0, envMapIntensity: 0.55, normalScale: 0.78 });
          } else if (n === 'Prop_Turntable_Deck') {
            bindBoxPbrToMesh(T, obj, steelPack, { tileMeters: 2.4, colorHex: 0xdde1e7, roughness: 0.36, metalness: 0.72, envMapIntensity: 1.25, normalScale: 0.78 });
            toReparentDeck.push(obj);
          } else if (n === 'Prop_Turntable_Ring') {
            bindBoxPbrToMesh(T, obj, steelPack, { tileMeters: 1.8, colorHex: 0xb6bcc6, roughness: 0.30, metalness: 0.86, envMapIntensity: 1.30, normalScale: 0.70 });
            toReparentRing.push(obj);
          } else if (n === 'Prop_Turntable_Glow') {
            obj.receiveShadow = false;
            obj.material = makeStandardNodeMat(T, { color: 0xffd088, emissive: 0xffa638, emissiveIntensity: 1.5, roughness: 0.2 });
            toReparentRing.push(obj);
          }
        });
        group.add(pr);
        for (const ringObj of toReparentRing) {
          ringObj.position.set(GARAGE_TURNTABLE_POS.x, GARAGE_TURNTABLE_POS.y, GARAGE_TURNTABLE_POS.z);
          group.add(ringObj);
          freezeStaticSubtree(ringObj);
        }
        for (const deckObj of toReparentDeck) {
          deckObj.position.set(0, 0, 0);
          turntablePivot.add(deckObj);
        }
        freezeStaticSubtree(pr);
      }

      // 4b. Mount Kit 5: Lived-In Motorsport Shop Dressing (Compressor, Oil Drum, MIG Welder, Parts Rack, Pegboard, Air Hose)
      if (dressingGltf?.scene) {
        const dr = dressingGltf.scene;
        dr.traverse(obj => {
          if (!obj.isMesh) return;
          obj.receiveShadow = true;
          obj.castShadow = true;
        });
        group.add(dr);
        freezeStaticSubtree(dr);
      }

      // 4c. Mount 4 Crisp Beveled Vintage California Speedway Tin Wall Signs & Track Records Chalkboard!
      const signMounts = [
        { tex: signTexList[0], w: 1.12, h: 1.12, pos: [0.00, 2.42, -5.91], rotY: 0 },              // PLACERVILLE TRACK RECORDS (North wall center)
        { tex: signTexList[1], w: 0.96, h: 0.96, pos: [2.00, 2.42, -5.91], rotY: 0 },              // EL DORADO RACE FAB (above Red Tool Stack)
        { tex: signTexList[2], w: 0.86, h: 0.86, pos: [6.00, 2.34, -5.91], rotY: 0 },              // SIERRA CLAY RACING OIL (above MIG Welder)
        { tex: signTexList[3], w: 0.52, h: 0.52, pos: [7.91, 2.15, -1.60], rotY: -Math.PI * 0.5 }, // CAUTION HOT PIT LANE (flush inside 0.60m center pier!)
      ];
      const signGroup = new T.Group();
      signGroup.name = 'Garage_Vintage_Signs';
      const signBackMat = makeStandardNodeMat(T, { color: 0x26292e, metalness: 0.78, roughness: 0.42 });
      for (let i = 0; i < signMounts.length; i++) {
        const sm = signMounts[i];
        if (!sm.tex) continue;
        const sg = new T.Group();
        sg.position.set(sm.pos[0], sm.pos[1], sm.pos[2]);
        sg.rotation.y = sm.rotY;
        const backing = new T.Mesh(new T.BoxGeometry(sm.w + 0.04, sm.h + 0.04, 0.022), signBackMat);
        backing.castShadow = true;
        sg.add(backing);
        const face = new T.Mesh(
          new T.PlaneGeometry(sm.w, sm.h),
          makeStandardNodeMat(T, { color: 0xffffff, map: sm.tex, roughness: i === 0 ? 0.82 : 0.44, metalness: i === 0 ? 0.0 : 0.22, envMapIntensity: 0.65 })
        );
        face.position.z = 0.013;
        sg.add(face);
        signGroup.add(sg);
      }
      group.add(signGroup);
      freezeStaticSubtree(signGroup);

      // 4d. Grounded Baked Contact AO Shadow Decals beneath all static shop props (bolts furniture to floor!)
      const propAoTex = makePropAoTexture(T);
      if (propAoTex) {
        const aoGroup = new T.Group();
        aoGroup.name = 'Garage_Prop_Contact_AO';
        const aoMat = new T.MeshBasicMaterial({ map: propAoTex, transparent: true, opacity: 0.92, depthWrite: false });
        const aoSpots = [
          [-3.00, -5.45, 3.45, 1.30], // Oak Workbench
          [-1.60, -2.55, 2.15, 1.50], // Drafting Table
          [ 1.85, -5.52, 1.55, 1.05], // Red 2-Tier Tool Stack
          [ 0.45, -5.42, 0.92, 0.92], // Red Air Compressor
          [-5.40, -5.35, 1.05, 1.05], // 55-Gal Oil Drum
          [ 5.75, -5.35, 1.25, 1.25], // Blue MIG Welder Cart
          [-7.35, -2.20, 1.10, 2.30], // 4-Tier Parts Rack
          [ 5.35, -2.75, 1.05, 0.72], // Orange Floor Jack
        ];
        const aoGeo = new T.PlaneGeometry(1, 1);
        aoGeo.rotateX(-Math.PI * 0.5);
        for (const [ax, az, sx, sz] of aoSpots) {
          const m = new T.Mesh(aoGeo, aoMat);
          m.position.set(ax, 0.005, az);
          m.scale.set(sx, 1, sz);
          aoGroup.add(m);
        }
        group.add(aoGroup);
        freezeStaticSubtree(aoGroup);
      }

      // 4e. Whisper-Subtle Angled Morning Sunbeam Shafts slanting from Clerestory & Open Bay Doors (0.01 ms GPU!)
      const shaftTex = makeSunbeamShaftTexture(T);
      if (shaftTex) {
        sunbeamShaftsGroup = new T.Group();
        sunbeamShaftsGroup.name = 'Garage_Sunbeam_Shafts';
        sunbeamShaftMat = new T.MeshBasicMaterial({
          map: shaftTex,
          color: 0xfff0cc,
          transparent: true,
          opacity: 0.058,
          depthWrite: false,
          blending: T.AdditiveBlending,
          side: T.DoubleSide,
        });
        const shafts = [
          { pos: [4.2, 2.1,  1.2], size: [3.8, 5.2], rot: [0.0, 0.15, -0.52] },  // Main East Hero Bay sunbeam across car
          { pos: [4.6, 2.1, -3.1], size: [2.8, 4.8], rot: [0.0, 0.10, -0.52] },  // North Open Bay sunbeam
          { pos: [-1.4, 2.5, -3.5], size: [2.4, 4.2], rot: [0.42, 0.0, -0.18] }, // Clerestory shaft over Drafting Table
        ];
        for (const sf of shafts) {
          const m = new T.Mesh(new T.PlaneGeometry(sf.size[0], sf.size[1]), sunbeamShaftMat);
          m.position.set(sf.pos[0], sf.pos[1], sf.pos[2]);
          m.rotation.set(sf.rot[0], sf.rot[1], sf.rot[2]);
          sunbeamShaftsGroup.add(m);
        }
        group.add(sunbeamShaftsGroup);
        freezeStaticSubtree(sunbeamShaftsGroup);
      }

      // Hitbox cylinder around the turntable car so clicking the car from Establishing smoothly sweeps to Beat 04 Garage Bay!
      const carBayHit = new T.Mesh(
        new T.CylinderGeometry(2.35, 2.35, 1.9, 16),
        new T.MeshBasicMaterial({ visible: false })
      );
      carBayHit.position.set(GARAGE_TURNTABLE_POS.x, 0.95, GARAGE_TURNTABLE_POS.z);
      carBayHit.name = 'Hit_Station_GarageBay';
      group.add(carBayHit);
      interactables.push({ mesh: carBayHit, kind: 'station', id: 'garage', group: turntablePivot });

      // 5. Curved Sunlit Placerville Exterior Cyclorama strictly outside the East Open Bay Doors (+X > 8m!)
      // Three.js CylinderGeometry theta=0 is +Z, theta=PI/2 is +X (East!). Using BackSide faces inward cleanly!
      const vistaGeo = new T.CylinderGeometry(24, 24, 15.0, 44, 1, true, Math.PI * 0.14, Math.PI * 0.72);
      // Mirror U horizontally so the inner concave face reads cleanly left-to-right from inside the garage
      const vUv = vistaGeo.attributes?.uv;
      if (vUv) {
        for (let i = 0; i < vUv.count; i++) vUv.setX(i, 1.0 - vUv.getX(i));
        vUv.needsUpdate = true;
      }
      bayVistaMat = new T.MeshBasicMaterial({
        color: 0xffffff,
        map: vistaTex || null,
        side: T.BackSide,
        fog: false,
      });
      const bayVista = new T.Mesh(vistaGeo, bayVistaMat);
      bayVista.name = 'Garage_Exterior_Placerville_Vista';
      bayVista.position.set(5.5, 4.4, 0.5);
      group.add(bayVista);

      // 6. Subtle Sunlit Floating Dust Motes inside the East Bay Sunbeams (~120 particles, 1 tiny draw!)
      const moteCount = 120;
      const motePos = new Float32Array(moteCount * 3);
      for (let i = 0; i < moteCount; i++) {
        // Deterministic Halton-like scatter inside the sunlit bay corridor
        const h1 = ((i * 73 + 19) % 120) / 120;
        const h2 = ((i * 41 + 7) % 120) / 120;
        const h3 = ((i * 97 + 31) % 120) / 120;
        motePos[i * 3]     = -3.5 + h1 * 11.0;
        motePos[i * 3 + 1] = 0.45 + h2 * 3.15;
        motePos[i * 3 + 2] = -4.2 + h3 * 8.4;
      }
      const moteGeo = new T.BufferGeometry();
      moteGeo.setAttribute('position', new T.BufferAttribute(motePos, 3));
      const moteMat = new T.PointsMaterial({
        color: 0xffe8ba,
        size: 0.032,
        transparent: true,
        opacity: 0.42,
        depthWrite: false,
      });
      dustMotesMesh = new T.Points(moteGeo, moteMat);
      dustMotesMesh.name = 'Garage_Sunbeam_Dust';
      group.add(dustMotesMesh);

      // 7. Lightweight Exterior Rain Curtain outside the Open Bay Doors (only visible when Rainstorm is selected!)
      const rainCount = 90;
      const rainGeo = new T.BufferGeometry();
      const rainVerts = new Float32Array(rainCount * 6);
      for (let i = 0; i < rainCount; i++) {
        const rx = 8.8 + ((i * 37) % 90) / 90 * 6.5;
        const ry = 0.2 + ((i * 53) % 90) / 90 * 4.5;
        const rz = -5.5 + ((i * 29) % 90) / 90 * 11.0;
        rainVerts[i * 6]     = rx;
        rainVerts[i * 6 + 1] = ry;
        rainVerts[i * 6 + 2] = rz;
        rainVerts[i * 6 + 3] = rx - 0.06;
        rainVerts[i * 6 + 4] = ry - 0.58;
        rainVerts[i * 6 + 5] = rz;
      }
      rainGeo.setAttribute('position', new T.BufferAttribute(rainVerts, 3));
      rainStreaksMesh = new T.LineSegments(
        rainGeo,
        new T.LineBasicMaterial({ color: 0xcfe2f5, transparent: true, opacity: 0.52, depthWrite: false })
      );
      rainStreaksMesh.name = 'Garage_Exterior_Rain';
      rainStreaksMesh.visible = false;
      group.add(rainStreaksMesh);

      if (typeof document !== 'undefined') {
        equipment = buildPitEquipment(T, { group, cork: corkMount, table: boardSurface,
          hits: interactables, vehicles, paints, bay: GARAGE_STATIONS.garage });
      }
      // A broad, soft contact patch stays under the car while the deck rotates.
      if (propAoTex) {
        const shadow = new T.Mesh(new T.PlaneGeometry(5.6, 2.9), new T.MeshBasicMaterial({
          map: propAoTex, transparent: true, depthWrite: false,
        }));
        shadow.rotation.x = -Math.PI / 2;
        shadow.position.y = 0.035;
        turntablePivot.add(shadow);
        // Keep small, dense contact patches at the actual tyre footprints.
        // The four patches share one draw and disappear during vehicle travel.
        wheelPatches = new T.InstancedMesh(new T.PlaneGeometry(1, 1), shadow.material, 4);
        wheelPatches.name = 'Garage_Tyre_Contact';
        wheelPatches.frustumCulled = false;
        turntablePivot.add(wheelPatches);
      }
      loaded = true;
      syncDiegeticSelections();
      return true;
    })();

    return loadPromise;
  }

  function setStation(stationId, { immediate = false } = {}) {
    const targetSt = GARAGE_STATIONS[stationId];
    if (!targetSt || rolloutAnim) return activeStation;
    const prevId = activeStation;
    if (!immediate && prevId === stationId) return prevId;
    hoveredHit = null;
    intro = 0;
    if (stationId === 'establishing') history.length = 0;
    else if (history.at(-1) === stationId) history.pop();
    else if (prevId !== stationId) {
      // Number shortcuts can revisit arbitrary stops. Keep the return path bounded.
      const earlier = history.indexOf(stationId);
      if (earlier >= 0) history.length = earlier;
      else history.push(prevId);
    }
    if (!palette) syncExteriorLighting();
    const startLight = focusLights.map(light => light.intensity / palette.lampBoost);
    activeStation = stationId;
    turntableTargetYaw = targetSt.turntableYaw;
    if (stationId !== 'garage' || immediate) {
      orbitAim.set(...GARAGE_STATIONS.garage.target);
      orbit = false;
      orbitYawOffset = 0;
      orbitPitchOffset = 0;
      orbitDistScale = 1.0;
    }

    const toPos = new T.Vector3(...targetSt.pos);
    const toQuat = stationQuat(targetSt);

    if (immediate) {
      previousDt = 0;
      curCamPos.copy(toPos);
      curCamQuat.copy(toQuat);
      curCamFov = targetSt.fov;
      turntableYaw = turntableTargetYaw;
      transition = null;
      syncExteriorLighting();
    } else {
      const fromArr = [curCamPos.x, curCamPos.y, curCamPos.z];
      // A redirected move starts at the actual camera pose, which can be
      // several metres from the previous station's authored rail.
      const midArr = computeTransitionArcMid(transition ? '' : prevId, stationId, fromArr, targetSt.pos);
      const distance = curCamPos.distanceTo(toPos);
      const orbitAngle = orbitDelta(curCamPos.x, curCamPos.z, toPos.x, toPos.z);
      const aroundCar = Math.abs(orbitAngle) > 1.5;
      const dur = aroundCar ? 0.24 + Math.abs(orbitAngle) * 0.1 :
        Math.min(transition ? 0.25 : 0.38, 0.16 + 0.024 * distance + 0.028 * curCamQuat.angleTo(toQuat));
      const invDt = previousDt > 0 ? 1 / previousDt : 0;
      transition = {
        startLight, endLight: focusIntensities(),
        orbitAngle: aroundCar ? orbitAngle : 0,
        velocity: curCamPos.clone().sub(previousPos).multiplyScalar(invDt),
        rotationStep: previousQuat.clone().invert().multiply(curCamQuat),
        fovRate: (curCamFov - previousFov) * invDt,
        invDt,
        yawRate: (turntableYaw - previousYaw) * invDt,
        fromYaw: turntableYaw,
        fromPos: fromArr,
        midPos: midArr,
        toPos: targetSt.pos,
        fromQuat: curCamQuat.clone(),
        toQuat,
        fromFov: curCamFov,
        toFov: targetSt.fov,
        t: 0,
        dur,
      };
    }

    if (!immediate) onCue?.('pin');
    onStationChange?.(activeStation, targetSt);
    return activeStation;
  }

  const wheelRadii = new WeakMap();

  function startVehicleSwap(outRoot, inRoot, dir = 1, wheelRadiusM = 0.33) {
    if (!inRoot) return;
    dir = dir < 0 ? -1 : 1;
    wheelRadiusM = Math.max(0.18, wheelRadiusM || 0.33);
    wheelRadii.set(inRoot, wheelRadiusM);
    if (swapAnim) {
      // Keep only the last request. A reversal reuses both moving cars at
      // their current positions. A third car waits just long enough for
      // a slot to clear without ever drawing three rigs at once.
      if (swapAnim.next) swapAnim.next.root.visible = false;
      swapAnim.next = null;
      if (inRoot === swapAnim.inRoot) {
        inRoot.visible = true;
        return;
      }
      if (inRoot !== swapAnim.outRoot) {
        inRoot.visible = false;
        swapAnim.next = { root: inRoot, dir, wheelRadiusM };
        swapAnim.rate = Math.max(1, (swapAnim.dur - swapAnim.t) / 0.075);
        return;
      }
      outRoot = swapAnim.inRoot;
      dir = -swapAnim.dir;
    }
    if (!outRoot || outRoot === inRoot) {
      resetVehicleLocalTransform(inRoot);
      inRoot.visible = true;
      return;
    }
    const startX = swapAnim ? outRoot.position.x : 0;
    const startIn = startX - dir * CAR_SPACING;
    const fraction = Math.min(1, Math.abs(startIn) / CAR_SPACING);
    outRoot.visible = inRoot.visible = true;
    outRoot.position.x = startX;
    inRoot.position.x = startIn;
    swapAnim = {
      outRoot, inRoot, dir, startX, t: 0, rate: 1,
      dur: SWAP_SECONDS * Math.sqrt(Math.max(0.12, fraction)),
      outRadius: wheelRadii.get(outRoot) || 0.305,
      wheelR: wheelRadiusM,
      lastOutX: startX,
      lastInX: startIn,
    };
    onCue?.('rev');
  }

  function startRollout(activeRoot, wheelRadiusM = 0.33) {
    if (rolloutAnim) return;
    // Snap straight to confirm launch station if not already facing open bay doors
    if (activeStation !== 'confirm') {
      setStation('confirm', { immediate: false });
    }
    turntableTargetYaw = GARAGE_TURNTABLE_LAUNCH_YAW;
    rolloutAnim = {
      activeRoot: activeRoot || null,
      wheelR: wheelRadiusM || 0.33,
      t: 0,
      dur: 0.92,
      lastX: 0,
      triggeredDone: false,
    };
    onCue?.('launch');
  }

  function cancelAnimations(allVehicleRoots = []) {
    if (swapAnim) {
      swapAnim.outRoot.visible = false;
      swapAnim.inRoot.visible = !swapAnim.next;
      if (swapAnim.next) swapAnim.next.root.visible = true;
    }
    swapAnim = null;
    rolloutAnim = null;
    for (const r of allVehicleRoots) {
      resetVehicleLocalTransform(r);
    }
  }

  function setSelections({ mode, laps, weather, timeOfDay, vehicle, armor, paint } = {}) {
    if (Number.isInteger(vehicle)) selection.vehicle = vehicle;
    if (Number.isInteger(armor)) selection.armor = armor;
    if (Number.isInteger(paint)) selection.paint = paint;
    if (typeof mode === 'number') selectedMode = mode;
    if (typeof laps === 'number') selectedLaps = laps;
    if (typeof weather === 'string') selectedWeather = weather.toLowerCase();
    if (typeof timeOfDay === 'number' && Number.isFinite(timeOfDay)) selectedTimeOfDay = timeOfDay;
    syncDiegeticSelections();
  }

  function setVisible(vis, allVehicleRoots = []) {
    const next = !!vis;
    group.visible = next;
    if (!next) {
      cancelAnimations(allVehicleRoots);
      isOrbitDragging = false;
      hoveredHit = null;
    }
  }

  function pickAtClientXY(clientX, clientY, camera, domElement) {
    if (!group.visible || !camera || !domElement || rolloutAnim) return null;
    const rect = domElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointerNdc, camera);

    let nearest = Infinity;
    let pick = null;
    for (const item of interactables) {
      const owner = item.station ?? (item.kind === 'station' ? 'establishing' :
        item.kind === 'mode' || item.kind === 'laps' ? 'corkboard' : 'map');
      const bay = item.kind === 'station' && item.id === 'garage' &&
        (activeStation === 'garage' || activeStation === 'confirm');
      if (!bay && owner !== activeStation) continue;
      if (!item.group.visible || (item.kind === 'paint' && selection.vehicle !== 0)) continue;
      if (orbit && item.station === 'garage') continue;
      const first = raycaster.intersectObject(item.mesh, false)[0];
      if (!first) continue;
      // The broad car proxy extends in front of the pit board and starting tree.
      if (bay && pick) continue;
      if (pick?.kind !== 'station' && first.distance >= nearest) continue;
      nearest = first.distance;
      pick = item;
    }
    return pick;
  }

  function move(direction) {
    if (rolloutAnim) return;
    const i = GARAGE_STATION_ORDER.indexOf(activeStation);
    if (direction < 0 && orbit) {
      orbit = false;
      orbitYawOffset = orbitPitchOffset = 0;
      orbitDistScale = 1;
      return;
    }
    if (direction > 0 && activeStation === 'confirm') {
      onLaunch?.();
      return;
    }
    const target = direction < 0 ? history.at(-1) ?? 'establishing' : GARAGE_STATION_ORDER[i + 1];
    if (target !== activeStation) {
      setStation(target);
    }
  }

  function handlePointerMove(e, camera, domElement) {
    if (!group.visible || rolloutAnim) return false;
    if (isOrbitDragging && activeStation === 'garage') {
      const dx = e.clientX - dragStartX;
      const dy = e.clientY - dragStartY;
      dragMovedPx += Math.hypot(dx, dy);
      if (dragMovedPx <= 6) return true;
      orbit = true;
      dragStartX = e.clientX;
      dragStartY = e.clientY;
      orbitYawOffset -= dx * 0.0068;
      orbitPitchOffset = Math.max(-0.14, Math.min(0.46, orbitPitchOffset + dy * 0.0045));
      return true;
    }
    hoveredHit = pickAtClientXY(e.clientX, e.clientY, camera, domElement);
    if (domElement?.style) {
      domElement.style.cursor = hoveredHit ? 'pointer' : (activeStation === 'garage' ? 'grab' : 'default');
    }
    return !!hoveredHit;
  }

  function handlePointerDown(e) {
    if (!group.visible || rolloutAnim || e.button !== 0) return false;
    touchStart = e.pointerType === 'touch' && e.isPrimary !== false
      ? { x: e.clientX, y: e.clientY, id: e.pointerId } : null;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    dragMovedPx = 0;
    if (activeStation === 'garage') {
      isOrbitDragging = true;
    }
    return false;
  }

  function handlePointerUp(e, camera, domElement) {
    const wasDragging = isOrbitDragging && dragMovedPx > 6;
    isOrbitDragging = false;
    if (!group.visible || rolloutAnim || wasDragging || e.button !== 0 || e.type === 'pointercancel') return false;
    if (e.pointerType === 'touch') {
      const start = touchStart;
      touchStart = null;
      if (!start || start.id !== e.pointerId) return false;
      const dx = e.clientX - start.x, dy = e.clientY - start.y;
      // The car bay keeps drag-to-orbit. A swipe elsewhere can never launch.
      if (Math.abs(dx) >= 48 && Math.abs(dx) > 1.3 * Math.abs(dy)) {
        if (dx > 0 || activeStation !== 'confirm') move(-Math.sign(dx));
        return true;
      }
      if (Math.hypot(dx, dy) > 12) return false;
    }
    const hit = pickAtClientXY(e.clientX, e.clientY, camera, domElement);
    if (!hit) {
      if (transition) return false;
      if (activeStation !== 'establishing') move(-1);
      return true;
    }
    // A deliberate second tap on the car can redirect the camera before
    // the rail settles. Keep swatches and posters locked while in flight.
    const bay = hit.kind === 'station' && hit.id === 'garage' &&
      (activeStation === 'garage' || activeStation === 'confirm');
    if (transition && !bay && hit.kind !== 'start' && hit.kind !== 'travel') return false;
    if (hit.kind === 'travel') move(hit.id);
    else if (hit.kind === 'start' || hit.kind === 'location' ||
             (hit.kind === 'station' && activeStation !== 'establishing')) move(1);
    else if (hit.kind === 'vehicle') onSelectVehicle?.(hit.id);
    else if (hit.kind === 'paint' || hit.kind === 'armor') {
      if (hit.kind === 'paint') onSelectPaint?.(hit.id);
      else onSelectArmor?.(hit.id);
      onCue?.(hit.kind === 'armor' ? 'latch' : 'pin');
    } else if (hit.kind === 'station') {
      setStation(hit.id);
      return true;
    } else if (hit.kind === 'mode') {
      if (selectedMode === hit.mode) {
        move(1);
        return true;
      }
      selectedMode = hit.mode;
      syncDiegeticSelections();
      onSelectMode?.(hit.mode);
      onCue?.('stamp');
      return true;
    } else if (hit.kind === 'laps') {
      selectedLaps = hit.laps;
      syncDiegeticSelections();
      onSelectLaps?.(hit.laps);
      onCue?.('pin');
      return true;
    } else if (hit.kind === 'weather') {
      selectedWeather = hit.id;
      mapPinBounceT = 1.0;
      syncDiegeticSelections();
      onSelectWeather?.(hit.id);
      onCue?.('paper');
      return true;
    } else if (hit.kind === 'tod') {
      selectedTimeOfDay = hit.hours;
      syncDiegeticSelections();
      onSelectTimeOfDay?.(hit.hours);
      onCue?.('pin');
      return true;
    }
    return true;
  }

  function handleWheel(e) {
    if (!group.visible || rolloutAnim || !e.deltaY) return false;
    if (orbit || (e.ctrlKey && activeStation === 'garage')) {
      orbit = true;
      orbitDistScale = Math.max(0.76, Math.min(1.24, orbitDistScale + Math.sign(e.deltaY) * 0.06));
    } else {
      // Consume a trackpad fling as a single move. Scrolling never starts a race.
      const direction = -Math.sign(e.deltaY);
      const reversed = direction !== wheelDirection && (Math.abs(e.deltaY) >= 8 || e.deltaMode === 1);
      if (e.timeStamp >= wheelUntil || reversed) {
        wheelDirection = direction;
        if (direction < 0 || activeStation !== 'confirm') move(direction);
      }
      wheelUntil = e.timeStamp + 220;
    }
    return true;
  }

  /** Per-frame update when `group.visible === true`. Drives camera, turntable, car swap, dust/rain & bay roll-out! */
  function update(dtSec, elapsedSec, camera, activeVehicleRoot = null, wipeEl = null, elapsedFrame = dtSec) {
    if (!group.visible) return { rolloutProgress: 0 };
    const dt = Math.min(0.05, Math.max(0.001, dtSec || 0.016));

    // 1. Smoothly rotate motorized steel turntable + rig to target orientation
    previousYaw = turntableYaw;
    if (transition) {
      const tr = transition;
      // Follow the presentation clock through missed frames. Limit the
      // advance after a suspended tab, as for the rollout below.
      tr.t = Math.min(tr.dur, tr.t + Math.min(.10, Math.max(dt, elapsedFrame || 0)));
      const u = tr.t / tr.dur;
      tr.progress = travel(u);
      for (let i = 0; i < focusLights.length; i++) {
        focusLights[i].intensity = palette.lampBoost * (tr.startLight[i] + (tr.endLight[i] - tr.startLight[i]) * tr.progress);
      }
      tr.carry = tr.t * Math.pow(1 - u, 5);
      turntableYaw = tr.fromYaw + (turntableTargetYaw - tr.fromYaw) * tr.progress + tr.yawRate * tr.carry;
    } else {
      turntableYaw = turntableTargetYaw;
    }
    turntablePivot.rotation.y = turntableYaw;

    // Position the shared player `rig` directly onto the turntable center!
    if (rig) {
      rig.position.set(GARAGE_TURNTABLE_POS.x, GARAGE_TURNTABLE_POS.y + 0.016, GARAGE_TURNTABLE_POS.z);
      rig.rotation.set(0, turntableYaw, 0);
    }

    // 2. Drive ←/→ Roll-In / Roll-Out vehicle swap animation
    if (swapAnim) {
      swapAnim.t += dt * swapAnim.rate;
      const u = Math.min(1, swapAnim.t / swapAnim.dur);
      const m = evalCarSwapMotion(u, swapAnim.dir, swapAnim.wheelR, swapAnim.startX);
      const { outRoot, inRoot, next } = swapAnim;
      outRoot.visible = m.outVisible;
      outRoot.position.set(m.outX, outRoot.userData?.standHeight || 0, 0);
      outRoot.rotation.z = 0;
      spinVehicleWheels(outRoot, (swapAnim.lastOutX - m.outX) / swapAnim.outRadius);
      swapAnim.lastOutX = m.outX;
      inRoot.position.set(m.inX, (inRoot.userData?.standHeight || 0) + m.settleHeave, 0);
      inRoot.rotation.set(0, 0, m.settlePitch);
      spinVehicleWheels(inRoot, (swapAnim.lastInX - m.inX) / swapAnim.wheelR);
      swapAnim.lastInX = m.inX;
      if (u >= 1) {
        resetVehicleLocalTransform(outRoot);
        resetVehicleLocalTransform(inRoot);
        inRoot.position.y = inRoot.userData?.standHeight || 0;
        swapAnim = null;
        if (next) startVehicleSwap(inRoot, next.root, next.dir, next.wheelRadiusM);
      }
    } else if (rolloutAnim) {
      // 3. Drive Confirm & Bay Roll-Out Launch Choreography!
      // Keep the timed garage exit on the presentation clock while
      // resources decode. Bound a resumed tab to one short motion step.
      rolloutAnim.t += Math.min(.12, Math.max(dt, elapsedFrame || 0));
      const rt = rolloutAnim.t;
      const u = Math.min(1, rt / rolloutAnim.dur);
      const root = rolloutAnim.activeRoot || activeVehicleRoot;
      if (root) {
        if (rt < 0.20) {
          // Engine rev & squat before releasing clutch
          const revK = Math.sin((rt / 0.20) * Math.PI);
          root.position.set(0, (root.userData?.standHeight || 0) - 0.014 * revK, 0);
          root.rotation.set(0, 0, 0.016 * revK);
        } else {
          const launchU = Math.min(1, (rt - 0.20) / (rolloutAnim.dur - 0.20));
          const x = 11.2 * launchU * launchU;
          const dx = x - rolloutAnim.lastX;
          rolloutAnim.lastX = x;
          root.position.set(x, root.userData?.standHeight || 0, 0);
          root.rotation.set(0, 0, 0.024 * (1 - launchU * 0.5));
          spinVehicleWheels(root, -dx / Math.max(0.18, rolloutAnim.wheelR));
        }
      }
      // Warm sunlit exposure bloom wipe peaks smoothly over 0.56..0.90 s
      if (wipeEl) {
        const wipeAlpha = u > 0.55 ? Math.min(1, (u - 0.55) / 0.34) : 0;
        wipeEl.style.opacity = wipeAlpha.toFixed(3);
        wipeEl.style.display = wipeAlpha > 0.005 ? 'block' : 'none';
      }
      if (u >= 1 && !rolloutAnim.triggeredDone) {
        rolloutAnim.triggeredDone = true;
        const doneRoot = rolloutAnim.activeRoot || activeVehicleRoot;
        if (doneRoot) resetVehicleLocalTransform(doneRoot);
        rolloutAnim = null;
        onRolloutComplete?.();
        return { rolloutProgress: 1 };
      }
    } else if (activeVehicleRoot) {
      // Keep resting vehicle perfectly planted on the steel turntable
      activeVehicleRoot.position.set(0, activeVehicleRoot.userData?.standHeight || 0, 0);
      activeVehicleRoot.rotation.set(0, 0, 0);
    }

    // 4. Animate tactile hover/selected lift on 3D Flyers, Lap Tickets, Polaroids & Time Tags
    const liftLerp = 1 - Math.exp(-22 * dt);
    for (const item of flyerItems.values()) {
      const hov = hoveredHit && hoveredHit.group === item.group;
      const targetZ = item.baseZ + (hov ? 0.022 : (item.selected ? 0.011 : 0));
      const targetS = hov ? 1.045 : (item.selected ? 1.022 : 1.0);
      item.group.position.z += (targetZ - item.group.position.z) * liftLerp;
      const s = item.group.scale.x + (targetS - item.group.scale.x) * liftLerp;
      item.group.scale.set(s, s, 1);
    }
    for (const item of ticketItems.values()) {
      const hov = hoveredHit && hoveredHit.group === item.group;
      const targetY = item.baseY + (hov ? 0.024 : (item.selected ? 0.014 : 0));
      item.group.position.y += (targetY - item.group.position.y) * liftLerp;
    }
    for (const item of polaroidItems.values()) {
      const hov = hoveredHit && hoveredHit.group === item.group;
      const targetY = item.baseY + (hov ? 0.018 : (item.selected ? 0.009 : 0));
      const targetS = hov ? 1.06 : (item.selected ? 1.03 : 1.0);
      item.group.position.y += (targetY - item.group.position.y) * liftLerp;
      const s = item.group.scale.x + (targetS - item.group.scale.x) * liftLerp;
      item.group.scale.set(s, 1, s);
    }
    for (const item of todItems.values()) {
      const hov = hoveredHit && hoveredHit.group === item.group;
      const targetY = item.baseY + (hov ? 0.014 : (item.selected ? 0.008 : 0));
      item.group.position.y += (targetY - item.group.position.y) * liftLerp;
    }

    // Animate drafting table red track pin gentle bounce when weather changes
    if (mapPinObj && mapPinBounceT > 0.001) {
      mapPinBounceT = Math.max(0, mapPinBounceT - dt * 2.4);
      const b = Math.sin(mapPinBounceT * Math.PI * 2.0) * 0.032 * mapPinBounceT;
      mapPinObj.position.y = pinRestHeight + Math.max(0, b);
    }

    // 5. Subtle alive atmosphere: floating golden dust motes + falling rain streaks outside open bays
    if (dustMotesMesh) {
      dustMotesMesh.position.y = Math.sin(elapsedSec * 0.55) * 0.09;
      dustMotesMesh.position.x = Math.cos(elapsedSec * 0.32) * 0.14;
    }
    if (rainStreaksMesh && rainStreaksMesh.visible) {
      rainStreaksMesh.position.y = -((elapsedSec * 7.5) % 1.6);
    }

    // Carry velocity through a retarget, damping the old direction over
    // the first part of the new rail. Position, aim and lens land together.
    previousPos.copy(curCamPos);
    previousQuat.copy(curCamQuat);
    previousFov = curCamFov;
    previousDt = dt;
    if (transition) {
      const tr = transition;
      const e = tr.progress;
      const carry = tr.carry;
      const p = evalQuadBezier3(tr.fromPos, tr.midPos, tr.toPos, e);
      curCamPos.set(...p).addScaledVector(tr.velocity, carry);
      if (tr.orbitAngle) {
        orbitArc(curCamPos, tr.fromPos[0], tr.fromPos[2], tr.toPos[0], tr.toPos[2], tr.orbitAngle, e);
      }
      curCamQuat.slerpQuaternions(tr.fromQuat, tr.toQuat, e);
      tmpQuatA.identity().slerp(tr.rotationStep, carry * tr.invDt);
      curCamQuat.multiply(tmpQuatA);
      // Level the horizon during the steep change in pitch over the map.
      tmpVecA.set(0, 0, -1).applyQuaternion(curCamQuat).add(curCamPos);
      tmpCam.position.copy(curCamPos);
      tmpCam.lookAt(tmpVecA);
      curCamQuat.copy(tmpCam.quaternion);
      curCamFov = tr.fromFov + (tr.toFov - tr.fromFov) * e + tr.fovRate * carry;
      if (tr.t >= tr.dur) transition = null;
    } else if (activeStation === 'garage' && !rolloutAnim) {
      // Smooth bounded 360° orbit around the turntable vehicle inside the shop walls!
      const st = GARAGE_STATIONS.garage;
      const baseDx = st.pos[0] - st.target[0];
      const baseDy = st.pos[1] - st.target[1];
      const baseDz = st.pos[2] - st.target[2];
      // Once the stand retracts, centre the orbit on the car rather than the
      // midpoint between car and stand. Allow space for the van and pickup.
      const longBody = selection.vehicle === 2 || selection.vehicle === 4;
      const aimX = orbit ? GARAGE_TURNTABLE_POS.x : st.target[0];
      const aimY = orbit ? (longBody ? .895 : .694) : st.target[1];
      const aimZ = orbit ? GARAGE_TURNTABLE_POS.z : st.target[2];
      const framing = orbit ? (longBody ? .948 : .796) : 1;
      const baseDist = Math.hypot(baseDx, baseDy, baseDz) * orbitDistScale * framing;
      const baseYaw = Math.atan2(baseDz, baseDx) + (orbit ? .38 : 0) + orbitYawOffset + Math.sin(elapsedSec * 0.25) * 0.025;
      const basePitch = Math.max(0.08, Math.min(0.68, Math.asin(baseDy / Math.hypot(baseDx, baseDy, baseDz)) + orbitPitchOffset));
      const horiz = baseDist * Math.cos(basePitch);
      // Clamp cleanly inside the 16×12m garage interior walls with 0.65m safety margin
      const cx = Math.max(-7.2, Math.min(7.3, aimX + Math.cos(baseYaw) * horiz));
      const cy = Math.max(0.68, Math.min(3.55, aimY + Math.sin(basePitch) * baseDist));
      const cz = Math.max(-5.2, Math.min(5.2, aimZ + Math.sin(baseYaw) * horiz));
      const follow = 1 - Math.exp(-12 * dt);
      const delta = orbitDelta(curCamPos.x, curCamPos.z, cx, cz);
      orbitArc(curCamPos, curCamPos.x, curCamPos.z, cx, cz, delta, follow);
      curCamPos.y += (cy - curCamPos.y) * follow;
      tmpCam.position.copy(curCamPos);
      tmpCam.up.set(0, 1, 0);
      orbitAim.lerp(tmpVecA.set(aimX, aimY, aimZ), follow);
      tmpCam.lookAt(orbitAim);
      curCamQuat.copy(tmpCam.quaternion);
      curCamFov += (st.fov - curCamFov) * (1 - Math.exp(-10 * dt));
    } else if (rolloutAnim) {
      // Gentle chase-track behind accelerating car down the sunlit bay-door corridor
      const st = GARAGE_STATIONS.confirm;
      const u = Math.min(1, rolloutAnim.t / rolloutAnim.dur);
      const trackX = st.pos[0] + u * u * 3.4;
      curCamPos.lerp(tmpVecA.set(trackX, st.pos[1] - u * 0.08, st.pos[2] - u * 0.45), 1 - Math.exp(-8 * dt));
      tmpCam.position.copy(curCamPos);
      tmpCam.up.set(0, 1, 0);
      tmpCam.lookAt(st.target[0] + u * 4.5, st.target[1], st.target[2]);
      curCamQuat.slerp(tmpCam.quaternion, 1 - Math.exp(-8 * dt));
      curCamFov += (43 - curCamFov) * (1 - Math.exp(-4 * dt));
    } else {
      // Gentle living handheld micro-breathing (±5 cm) on static stations
      const st = GARAGE_STATIONS[activeStation] || GARAGE_STATIONS.establishing;
      intro = Math.max(0, intro - dt / 1.45);
      const settle = intro * intro;
      const amp = activeStation === 'establishing' ? 0.085 : 0.022;
      const bx = st.pos[0] + 0.35 * settle + Math.sin(elapsedSec * 0.48) * amp;
      const by = st.pos[1] + 0.82 * settle + Math.cos(elapsedSec * 0.37) * (amp * 0.55);
      const bz = st.pos[2] + Math.cos(elapsedSec * 0.41) * (amp * 0.65);
      const follow = intro > 0 ? 1 : 1 - Math.exp(-6 * dt);
      curCamPos.lerp(tmpVecA.set(bx, by, bz), follow);
      tmpCam.position.copy(curCamPos);
      tmpCam.up.set(0, 1, 0);
      tmpCam.lookAt(st.target[0] - settle * 1.5, st.target[1] + settle * 0.59, st.target[2] - settle * 0.7);
      curCamQuat.slerp(tmpCam.quaternion, follow);
      curCamFov += (st.fov - curCamFov) * (1 - Math.exp(-6 * dt));
    }

    if (wheelPatches) {
      const layout = vehicles[selection.vehicle]?.wheelLayout;
      wheelPatches.visible = !!layout && !swapAnim && !rolloutAnim;
      if (wheelPatches.visible && layout !== wheelPatches.userData.layout) {
        wheelPatches.userData.layout = layout;
        patchPose.rotation.x = -Math.PI / 2;
        patchPose.scale.set(2.15 * layout.radiusM, 2.3 * layout.widthM, 1);
        for (let i = 0; i < 4; i++) {
          const z = i < 2 ? layout.frontHalfTrack : layout.rearHalfTrack;
          patchPose.position.set(i < 2 ? layout.frontX : layout.rearX, .036, i % 2 ? z : -z);
          patchPose.updateMatrix();
          wheelPatches.setMatrixAt(i, patchPose.matrix);
        }
        wheelPatches.instanceMatrix.needsUpdate = true;
      }
    }
    equipment?.update(dt, elapsedSec, activeStation, hoveredHit, selection, !!rolloutAnim, orbit);
    if (camera) {
      // Preserve horizontal framing on narrow displays. Keep the authored lens on wide ones.
      const fov = 360 / Math.PI * Math.atan(Math.tan(curCamFov * Math.PI / 360) *
        Math.max(1, 1.81 / camera.aspect));
      if (camera.near !== 0.22 || camera.far !== 120 || Math.abs(camera.fov - fov) > 0.02) {
        camera.near = 0.22;
        camera.far = 120;
        camera.fov = fov;
        camera.updateProjectionMatrix();
      }
      camera.position.copy(curCamPos);
      camera.quaternion.copy(curCamQuat);
      camera.up.set(0, 1, 0);
    }

    return {
      station: activeStation,
      rolloutProgress: rolloutAnim ? Math.min(1, rolloutAnim.t / rolloutAnim.dur) : 0,
      swapping: !!swapAnim,
    };
  }

  return {
    group,
    loadAssets,
    isLoaded: () => loaded,
    setVisible,
    isVisible: () => group.visible,
    setStation,
    getStation: () => activeStation,
    beginIntro: () => {
      if (activeStation === 'establishing' && !transition && !globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) intro = 1;
    },
    nextStation: () => move(1),
    prevStation: () => move(-1),
    setSelections,
    getExteriorPalette: () => palette ?? computeGarageExteriorPalette(selectedWeather, selectedTimeOfDay),
    startVehicleSwap,
    startRollout,
    isTransitioning: () => !!transition,
    isMoving: () => !!(transition || intro > 0 || swapAnim || rolloutAnim || isOrbitDragging),
    isRollingOut: () => !!rolloutAnim,
    cancelAnimations,
    handlePointerMove,
    handlePointerDown,
    handlePointerUp,
    handleWheel,
    update,
    getState: () => ({
      loaded,
      transitioning: !!transition,
      visible: group.visible,
      station: activeStation,
      turntableYaw: Number(turntableYaw.toFixed(3)),
      selectedMode,
      selectedLaps,
      selectedWeather,
      selectedTimeOfDay,
      swapping: !!swapAnim,
      rollingOut: !!rolloutAnim,
      cameraPos: [Number(curCamPos.x.toFixed(2)), Number(curCamPos.y.toFixed(2)), Number(curCamPos.z.toFixed(2))],
      cameraFov: Number(curCamFov.toFixed(1)),
      hovered: hoveredHit ? [hoveredHit.kind, hoveredHit.id] : null,
      ...selection,
      interactableCount: interactables.length,
    }),
  };
}
