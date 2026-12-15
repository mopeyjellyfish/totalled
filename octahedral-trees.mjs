// GTA 6-Style Botanical Leaf-Card Branching Trees + 8-Strip Hemi-Octahedral Impostors (WebGPU + TSL).
//
// Upgrades trees from solid low-poly blobs to AAA natural botanical trees:
// 1. Recursive organic trunks, root flares, primary boughs & twigs wrapped in real scanned
//    CC0 Poly Haven bark PBR (`bark_brown_02`, `pine_bark`) + procedural Silver Birch lenticel bark.
// 2. High-resolution procedural botanical leaf-spray alpha-cutout cards (512x512 per species:
//    lobed European Oak leaves, bristling Scots Pine needle fans, drooping Silver Birch twigs)
//    mounted across 115–155 angled curved crossed cards per 3D hero tree!
// 3. Dome Normal Transfer (volumetric canopy shading), internal branch AO, 2-tier macro+flutter
//    wind animation, and backlit Subsurface Scattering (SSS) sun translucency in pure TSL!
// 4. GPU Hemi-Octahedral Atlas Baker renders these detailed leaf-card trees from 8x8 = 64 upper-
//    hemisphere views into RGBA16F Albedo+Alpha & Object-Space Normal atlases, then renders 950+
//    distant forest trees on GTA 6 8-strip (16-triangle) silhouette cutout meshes in 3 draw calls!

import { createTslCommon, mulberry32 } from './engine/tsl-common.mjs';

export const OCT_GRID_N = 8;
export const OCT_ATLAS_SIZE = 4096; // Full 512x512 per view at RGBA8 (50% less VRAM than HalfFloat, zero quality loss!)
export const SILHOUETTE_STRIPS = 8;

// Exact bijection between upper-hemisphere unit direction (dy >= 0) and hemi-octahedral UV in [0, 1]^2.
export function encodeHemiOctahedron(dx, dy, dz) {
  const y = Math.max(0, dy);
  const invL1 = 1.0 / Math.max(1e-6, Math.abs(dx) + y + Math.abs(dz));
  const ox = dx * invL1;
  const oz = dz * invL1;
  return [0.5 * (ox - oz) + 0.5, 0.5 * (ox + oz) + 0.5];
}

export function decodeHemiOctahedron(u, v) {
  const tx = u - 0.5;
  const tz = v - 0.5;
  const ox = tx + tz;
  const oz = tz - tx;
  const oy = Math.max(0.0, 1.0 - Math.abs(ox) - Math.abs(oz));
  const len = Math.hypot(ox, oy, oz) || 1.0;
  return [ox / len, oy / len, oz / len];
}

// Paint high-resolution botanical leaf-branch spray textures (512x512 RGBA) for crisp alpha cutouts!
function createBotanicalLeafCardTexture(T, speciesIndex) {
  if (typeof document === 'undefined') return null;
  const S = 512;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  ctx.clearRect(0, 0, S, S);
  const rand = mulberry32(42001 + speciesIndex * 31337);

  if (speciesIndex === 0) {
    // --- European Oak: dark woody branching twigs + ~56 deeply lobed individual oak leaves ---
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#3b2c1d';
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(S * 0.5, S * 0.94);
    ctx.quadraticCurveTo(S * 0.48, S * 0.62, S * 0.51, S * 0.22);
    ctx.stroke();

    const twigs = [
      [0.50, 0.76, 0.22, 0.58], [0.50, 0.72, 0.78, 0.54],
      [0.49, 0.54, 0.16, 0.36], [0.50, 0.50, 0.84, 0.34],
      [0.50, 0.36, 0.28, 0.16], [0.51, 0.34, 0.74, 0.18],
    ];
    ctx.lineWidth = 4;
    for (const [x0, y0, x1, y1] of twigs) {
      ctx.beginPath();
      ctx.moveTo(x0 * S, y0 * S);
      ctx.quadraticCurveTo((x0 + x1) * 0.5 * S, (y0 + y1) * 0.5 * S + 14, x1 * S, y1 * S);
      ctx.stroke();
    }

    const drawOakLeaf = (cx, cy, ang, len, wid, shade) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(ang);
      const r = Math.round((46 + shade * 38) * (0.88 + rand() * 0.22));
      const g = Math.round((86 + shade * 58) * (0.88 + rand() * 0.22));
      const b = Math.round((28 + shade * 20) * (0.88 + rand() * 0.22));
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      // Classic lobed oak silhouette
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.bezierCurveTo(-wid * 0.35, -len * 0.18, -wid * 0.95, -len * 0.28, -wid * 0.55, -len * 0.42);
      ctx.bezierCurveTo(-wid * 1.05, -len * 0.55, -wid * 0.92, -len * 0.75, -wid * 0.45, -len * 0.78);
      ctx.bezierCurveTo(-wid * 0.55, -len * 0.94, -wid * 0.18, -len * 1.04, 0, -len);
      ctx.bezierCurveTo(wid * 0.18, -len * 1.04, wid * 0.55, -len * 0.94, wid * 0.45, -len * 0.78);
      ctx.bezierCurveTo(wid * 0.92, -len * 0.75, wid * 1.05, -len * 0.55, wid * 0.55, -len * 0.42);
      ctx.bezierCurveTo(wid * 0.95, -len * 0.28, wid * 0.35, -len * 0.18, 0, 0);
      ctx.closePath();
      ctx.fill();
      // Subtle sunlit central midrib vein
      ctx.strokeStyle = `rgba(${Math.min(255, r + 35)},${Math.min(255, g + 42)},${Math.min(255, b + 15)},0.55)`;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(0, -2);
      ctx.lineTo(0, -len * 0.88);
      ctx.stroke();
      ctx.restore();
    };

    for (let i = 0; i < 74; i++) {
      const a = rand() * Math.PI * 2;
      const rad = Math.pow(rand(), 0.62) * (S * 0.39);
      const cx = S * 0.5 + Math.cos(a) * rad;
      const cy = S * 0.50 + Math.sin(a) * rad * 0.94;
      const outAng = Math.atan2(cy - S * 0.55, cx - S * 0.5) + Math.PI * 0.5 + (rand() - 0.5) * 0.9;
      const len = 46 + rand() * 34;
      const wid = len * (0.44 + rand() * 0.14);
      const shade = 0.25 + 0.75 * (1.0 - cy / S) * 0.65 + (rad / (S * 0.42)) * 0.35;
      drawOakLeaf(cx, cy, outAng, len, wid, shade);
    }
  } else if (speciesIndex === 1) {
    // --- Scots Pine: radiating woody shoots bristling with hundreds of crisp evergreen pine needles ---
    ctx.lineCap = 'round';
    const shoots = [
      [0.50, 0.92, 0.50, 0.12],
      [0.50, 0.76, 0.16, 0.44], [0.50, 0.76, 0.84, 0.44],
      [0.50, 0.54, 0.14, 0.24], [0.50, 0.54, 0.86, 0.24],
      [0.50, 0.36, 0.26, 0.12], [0.50, 0.36, 0.74, 0.12],
    ];
    for (const [x0, y0, x1, y1] of shoots) {
      ctx.strokeStyle = '#473120';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(x0 * S, y0 * S);
      ctx.lineTo(x1 * S, y1 * S);
      ctx.stroke();

      const dx = (x1 - x0) * S;
      const dy = (y1 - y0) * S;
      const baseAng = Math.atan2(dy, dx);
      const nNeedles = 68;
      for (let k = 0; k < nNeedles; k++) {
        const t = 0.10 + (k / nNeedles) * 0.92;
        const bx = x0 * S + dx * t + (rand() - 0.5) * 6;
        const by = y0 * S + dy * t + (rand() - 0.5) * 6;
        for (const side of [-1, 1]) {
          const nAng = baseAng + side * (0.48 + rand() * 0.62);
          const nLen = (34 + rand() * 34) * (1.05 - t * 0.28);
          const shade = 0.35 + t * 0.55 + rand() * 0.25;
          const r = Math.round(28 + shade * 30);
          const g = Math.round(64 + shade * 54);
          const b = Math.round(38 + shade * 28);
          ctx.strokeStyle = `rgb(${r},${g},${b})`;
          ctx.lineWidth = 2.6 + rand() * 1.4;
          ctx.beginPath();
          ctx.moveTo(bx, by);
          ctx.lineTo(bx + Math.cos(nAng) * nLen, by + Math.sin(nAng) * nLen);
          ctx.stroke();
        }
      }
    }
  } else {
    // --- Silver Birch: delicate drooping fine twigs + ~88 sunlit diamond birch leaves ---
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#4a3f34';
    ctx.lineWidth = 3.5;
    for (let s = 0; s < 5; s++) {
      const sx = S * (0.24 + s * 0.13);
      ctx.beginPath();
      ctx.moveTo(S * 0.5, S * 0.10);
      ctx.quadraticCurveTo(sx, S * 0.45, sx + (s - 2) * 26, S * 0.88);
      ctx.stroke();
    }
    for (let i = 0; i < 96; i++) {
      const a = rand() * Math.PI * 2;
      const rad = Math.pow(rand(), 0.65) * (S * 0.40);
      const cx = S * 0.5 + Math.cos(a) * rad;
      const cy = S * 0.50 + Math.sin(a) * rad * 0.95;
      const ang = (rand() - 0.5) * Math.PI * 2;
      const len = 30 + rand() * 22;
      const wid = len * 0.58;
      const shade = 0.40 + 0.60 * rand();
      const r = Math.round(78 + shade * 52);
      const g = Math.round(122 + shade * 62);
      const b = Math.round(32 + shade * 24);
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(ang);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(-wid * 0.72, -len * 0.35, 0, -len);
      ctx.quadraticCurveTo(wid * 0.72, -len * 0.35, 0, 0);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }

  const tex = new T.CanvasTexture(c);
  tex.colorSpace = T.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

// Procedural papery white Silver Birch bark with dark horizontal lenticel bands
function createBirchBarkTexture(T) {
  if (typeof document === 'undefined') return null;
  const W = 256, H = 512;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  const rand = mulberry32(998877);
  ctx.fillStyle = '#dddad2';
  ctx.fillRect(0, 0, W, H);
  // Subtle warm cream & grey papery bands
  for (let y = 0; y < H; y += 3) {
    const v = 205 + Math.round((rand() - 0.5) * 28);
    ctx.fillStyle = `rgb(${v},${v - 2},${v - 8})`;
    ctx.fillRect(0, y, W, 3);
  }
  // Characteristic dark horizontal lenticel dashes & rough dark base cracks
  for (let i = 0; i < 240; i++) {
    const x = rand() * W;
    const y = rand() * H;
    const w = 10 + rand() * 44;
    const h = 1.5 + rand() * 3.5;
    ctx.fillStyle = rand() > 0.25 ? 'rgba(42,38,34,0.78)' : 'rgba(92,76,62,0.55)';
    ctx.fillRect(x, y, w, h);
  }
  const tex = new T.CanvasTexture(c);
  tex.wrapS = tex.wrapT = T.RepeatWrapping;
  tex.colorSpace = T.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function mergeGeometryList(T, list) {
  let totalVerts = 0;
  for (const g of list) totalVerts += g.attributes.position.count;
  const posOut = new Float32Array(totalVerts * 3);
  const nrmOut = new Float32Array(totalVerts * 3);
  const uvOut = new Float32Array(totalVerts * 2);
  const colOut = new Float32Array(totalVerts * 3);

  let off = 0;
  for (const g of list) {
    const n = g.attributes.position.count;
    posOut.set(g.attributes.position.array, off * 3);
    nrmOut.set(g.attributes.normal.array, off * 3);
    uvOut.set(g.attributes.uv.array, off * 2);
    colOut.set(g.attributes.color.array, off * 3);
    off += n;
    g.dispose();
  }
  const out = new T.BufferGeometry();
  out.setAttribute('position', new T.BufferAttribute(posOut, 3));
  out.setAttribute('normal', new T.BufferAttribute(nrmOut, 3));
  out.setAttribute('uv', new T.BufferAttribute(uvOut, 2));
  out.setAttribute('color', new T.BufferAttribute(colOut, 3));
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

function addTaperedLimb(T, list, p0, p1, r0, r1, segs, uvVStart = 0) {
  const dir = new T.Vector3().subVectors(p1, p0);
  const len = dir.length();
  if (len < 1e-4) return;
  const raw = new T.CylinderGeometry(r1, r0, len, segs, 2, false);
  const mid = new T.Vector3().addVectors(p0, p1).multiplyScalar(0.5);
  const q = new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 1, 0), dir.clone().normalize());
  raw.applyMatrix4(new T.Matrix4().compose(mid, q, new T.Vector3(1, 1, 1)));

  // Scale UVs to physical meters (~1.2 m circumference wrap) so scanned Poly Haven bark looks razor-sharp!
  const uv = raw.attributes.uv;
  const circum = Math.max(0.5, Math.PI * (r0 + r1));
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) * circum, uvVStart + uv.getY(i) * len);
  }
  const g = raw.index ? raw.toNonIndexed() : raw;
  if (raw.index) raw.dispose();
  const pos = g.attributes.position;
  const cols = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    const rootAo = 0.62 + 0.38 * Math.min(1, Math.max(0, y / 1.8));
    cols[i * 3] = rootAo;
    cols[i * 3 + 1] = rootAo;
    cols[i * 3 + 2] = rootAo;
  }
  g.setAttribute('color', new T.BufferAttribute(cols, 3));
  list.push(g);
}

// Add a gently bowed crossed pair of botanical alpha-cutout leaf cards with Dome Normal Transfer!
function addCrossedLeafSpray(T, list, center, crownCenter, sizeW, sizeH, yaw, pitch, roll, aoTint) {
  const q = new T.Quaternion().setFromEuler(new T.Euler(pitch, yaw, roll, 'YXZ'));
  const m = new T.Matrix4().compose(center, q, new T.Vector3(1, 1, 1));
  const vTmp = new T.Vector3();
  const domeN = new T.Vector3();

  // Two intersecting gently curved planes (2x2 subdivisions = 4 quads = 8 tris per spray -> 3D from ALL angles!)
  const angles = [0, Math.PI * 0.48];
  for (let pIdx = 0; pIdx < angles.length; pIdx++) {
    const plane = new T.PlaneGeometry(sizeW, sizeH, 2, 2);
    const pAttr = plane.attributes.position;
    // Slight organic cup/arch so cards never read as flat ruler planes
    for (let i = 0; i < pAttr.count; i++) {
      const px = pAttr.getX(i);
      const py = pAttr.getY(i);
      const nx = px / (sizeW * 0.5);
      const ny = py / (sizeH * 0.5);
      const archZ = -0.14 * sizeW * (nx * nx + ny * ny * 0.6);
      pAttr.setZ(i, archZ);
    }
    if (pIdx === 1) {
      plane.rotateY(angles[pIdx]);
      plane.rotateX(0.24);
    }
    plane.applyMatrix4(m);
    plane.computeVertexNormals();

    const g = plane.toNonIndexed();
    plane.dispose();
    const pos = g.attributes.position;
    const nrm = g.attributes.normal;
    const cols = new Float32Array(pos.count * 3);

    for (let i = 0; i < pos.count; i++) {
      vTmp.set(pos.getX(i), pos.getY(i), pos.getZ(i));
      // GTA 6 Dome Normal Transfer: 74% volumetric outward canopy normal + 26% card normal!
      domeN.subVectors(vTmp, crownCenter);
      domeN.y = domeN.y * 0.85 + 1.15;
      domeN.normalize();
      const bx = domeN.x * 0.74 + nrm.getX(i) * 0.26;
      const by = domeN.y * 0.74 + nrm.getY(i) * 0.26;
      const bz = domeN.z * 0.74 + nrm.getZ(i) * 0.26;
      const bl = Math.hypot(bx, by, bz) || 1.0;
      nrm.setXYZ(i, bx / bl, by / bl, bz / bl);

      // Canopy cavity AO (deeper shaded interior -> bright warm sunlit outer rim!)
      const rOut = vTmp.distanceTo(crownCenter);
      const ao = Math.min(1.16, Math.max(0.42, 0.44 + rOut * 0.16 + Math.max(0, domeN.y) * 0.22));
      cols[i * 3] = ao * aoTint[0];
      cols[i * 3 + 1] = ao * aoTint[1];
      cols[i * 3 + 2] = ao * aoTint[2];
    }
    g.setAttribute('color', new T.BufferAttribute(cols, 3));
    list.push(g);
  }
}

// Build detailed botanical 3D hero prototypes for 3 European woodland species.
export function buildHeroTreePrototype(T, speciesIndex) {
  const rand = mulberry32(1337 + speciesIndex * 7919);
  const trunkList = [];
  const foliageList = [];

  if (speciesIndex === 0) {
    // --- Species 0: Mature European Oak (gnarled root-flared trunk, wide boughs, 64 crossed oak leaf sprays = 128 cards!) ---
    const crownCenter = new T.Vector3(0.0, 6.2, 0.0);
    // Fluted root buttresses + curved organic trunk
    addTaperedLimb(T, trunkList, new T.Vector3(0, -0.20, 0), new T.Vector3(0.06, 1.35, -0.04), 0.54, 0.35, 9, 0.0);
    addTaperedLimb(T, trunkList, new T.Vector3(0.06, 1.30, -0.04), new T.Vector3(0.14, 3.15, 0.07), 0.35, 0.25, 8, 1.4);
    addTaperedLimb(T, trunkList, new T.Vector3(0.14, 3.08, 0.07), new T.Vector3(-0.05, 5.15, 0.02), 0.25, 0.13, 7, 3.2);
    for (let rb = 0; rb < 4; rb++) {
      const ra = (rb / 4) * Math.PI * 2 + 0.35;
      addTaperedLimb(T, trunkList, new T.Vector3(Math.cos(ra) * 0.62, -0.22, Math.sin(ra) * 0.62), new T.Vector3(Math.cos(ra) * 0.16, 0.95, Math.sin(ra) * 0.16), 0.18, 0.09, 6, 0.0);
    }

    const branchTips = [];
    // 7 spreading primary boughs -> 14 secondary limbs
    for (let b = 0; b < 7; b++) {
      const ang = (b / 7) * Math.PI * 2 + (rand() - 0.5) * 0.32;
      const startY = 2.65 + (b % 3) * 0.72;
      const reach = 2.55 + rand() * 1.15;
      const endY = startY + 1.85 + rand() * 1.35;
      const p0 = new T.Vector3(0.08, startY, 0.02);
      const p1 = new T.Vector3(Math.cos(ang) * reach, endY, Math.sin(ang) * reach);
      addTaperedLimb(T, trunkList, p0, p1, 0.16, 0.075, 6, 2.0);
      branchTips.push(p1.clone());

      for (const side of [-1, 1]) {
        const ang2 = ang + side * (0.42 + rand() * 0.28);
        const p2 = p1.clone().add(new T.Vector3(Math.cos(ang2) * (1.25 + rand() * 0.6), 0.75 + rand() * 0.85, Math.sin(ang2) * (1.25 + rand() * 0.6)));
        addTaperedLimb(T, trunkList, p1, p2, 0.075, 0.032, 5, 3.8);
        branchTips.push(p2.clone());
      }
    }
    // Upper crown leader branches
    for (let t = 0; t < 4; t++) {
      const ang = (t / 4) * Math.PI * 2 + 0.5;
      const p0 = new T.Vector3(0, 4.9, 0);
      const p1 = new T.Vector3(Math.cos(ang) * 1.85, 7.6 + rand() * 1.1, Math.sin(ang) * 1.85);
      addTaperedLimb(T, trunkList, p0, p1, 0.11, 0.04, 5, 4.5);
      branchTips.push(p1.clone());
    }

    // Mount lush crossed oak leaf sprays at every branch tip + layered canopy dome
    for (let ti = 0; ti < branchTips.length; ti++) {
      const tip = branchTips[ti];
      const nClusters = ti < 10 ? 3 : 2;
      for (let k = 0; k < nClusters; k++) {
        const off = new T.Vector3((rand() - 0.5) * 1.65, (rand() - 0.35) * 1.25, (rand() - 0.5) * 1.65);
        const cPos = tip.clone().add(off);
        const sz = 2.40 + rand() * 1.05;
        const warm = 0.90 + rand() * 0.22;
        addCrossedLeafSpray(T, foliageList, cPos, crownCenter, sz, sz * 0.92, rand() * Math.PI * 2, (rand() - 0.5) * 0.55, (rand() - 0.5) * 0.45, [warm, 1.0, 0.92]);
      }
    }
    // Fill upper crown center
    for (let i = 0; i < 12; i++) {
      const a = rand() * Math.PI * 2;
      const r = rand() * 2.1;
      const cPos = new T.Vector3(Math.cos(a) * r, 6.8 + rand() * 2.2, Math.sin(a) * r);
      const sz = 2.45 + rand() * 0.95;
      addCrossedLeafSpray(T, foliageList, cPos, crownCenter, sz, sz * 0.90, rand() * Math.PI * 2, (rand() - 0.5) * 0.4, (rand() - 0.5) * 0.4, [1.04, 1.05, 0.94]);
    }
  } else if (speciesIndex === 1) {
    // --- Species 1: Tall Scots / Appalachian Pine (11 organically staggered overlapping bough tiers — zero ladder gaps!) ---
    const crownCenter = new T.Vector3(0.0, 7.2, 0.0);
    addTaperedLimb(T, trunkList, new T.Vector3(0, -0.25, 0), new T.Vector3(0.04, 5.2, -0.02), 0.39, 0.22, 8, 0.0);
    addTaperedLimb(T, trunkList, new T.Vector3(0.04, 5.1, -0.02), new T.Vector3(0.0, 12.2, 0.0), 0.22, 0.04, 7, 5.0);

    const tiers = [
      { y: 2.7,  rad: 2.75, n: 7, sz: 2.35 },
      { y: 3.6,  rad: 2.65, n: 7, sz: 2.25 },
      { y: 4.5,  rad: 2.48, n: 7, sz: 2.15 },
      { y: 5.4,  rad: 2.28, n: 6, sz: 2.05 },
      { y: 6.3,  rad: 2.05, n: 6, sz: 1.92 },
      { y: 7.2,  rad: 1.82, n: 6, sz: 1.80 },
      { y: 8.1,  rad: 1.56, n: 5, sz: 1.66 },
      { y: 9.0,  rad: 1.30, n: 5, sz: 1.50 },
      { y: 9.9,  rad: 1.02, n: 5, sz: 1.35 },
      { y: 10.8, rad: 0.72, n: 4, sz: 1.18 },
      { y: 11.6, rad: 0.44, n: 4, sz: 1.02 },
    ];
    for (let ti = 0; ti < tiers.length; ti++) {
      const tier = tiers[ti];
      for (let b = 0; b < tier.n; b++) {
        const ang = (b / tier.n) * Math.PI * 2 + ti * 1.18 + (rand() - 0.5) * 0.36;
        const r = tier.rad * (0.80 + rand() * 0.34);
        const yJitter = (rand() - 0.5) * 0.42;
        const p0 = new T.Vector3(0, tier.y + yJitter + 0.14, 0);
        const p1 = new T.Vector3(Math.cos(ang) * r, tier.y + yJitter - 0.28 + (ti * 0.05), Math.sin(ang) * r);
        addTaperedLimb(T, trunkList, p0, p1, 0.072 * (1 - ti * 0.06), 0.024, 5, ti);
        const mid = p0.clone().lerp(p1, 0.52).add(new T.Vector3(0, 0.14, 0));
        const tip = p1.clone().add(new T.Vector3(Math.cos(ang) * 0.22, 0.04, Math.sin(ang) * 0.22));
        addCrossedLeafSpray(T, foliageList, mid, crownCenter, tier.sz * 0.98, tier.sz * 0.88, ang + Math.PI * 0.5, 0.24 + (rand() - 0.5) * 0.25, (rand() - 0.5) * 0.3, [0.92, 0.96, 0.98]);
        addCrossedLeafSpray(T, foliageList, tip, crownCenter, tier.sz * 1.04, tier.sz * 0.92, ang + Math.PI * 0.5, 0.18 + (rand() - 0.5) * 0.25, (rand() - 0.5) * 0.3, [0.98, 1.02, 1.0]);
      }
    }
    // Natural conical conifer apex tuft
    addCrossedLeafSpray(T, foliageList, new T.Vector3(0, 12.15, 0), crownCenter, 1.25, 1.85, 0.4, 0.0, 0.0, [0.98, 1.04, 0.98]);
    addCrossedLeafSpray(T, foliageList, new T.Vector3(0, 11.4, 0), crownCenter, 1.55, 1.65, 1.9, 0.1, 0.0, [0.96, 1.02, 0.96]);
  } else {
    // --- Species 2: Silver Birch (slender pale white trunk, delicate forked boughs, 54 airy drooping leaf sprays!) ---
    const crownCenter = new T.Vector3(0.0, 6.9, 0.0);
    addTaperedLimb(T, trunkList, new T.Vector3(0, -0.20, 0), new T.Vector3(0.09, 3.1, 0.04), 0.28, 0.18, 8, 0.0);
    addTaperedLimb(T, trunkList, new T.Vector3(0.09, 3.0, 0.04), new T.Vector3(-0.14, 6.8, -0.06), 0.18, 0.08, 7, 3.0);
    addTaperedLimb(T, trunkList, new T.Vector3(-0.14, 6.7, -0.06), new T.Vector3(0.04, 9.6, 0.03), 0.08, 0.025, 6, 6.8);

    const tips = [];
    for (let b = 0; b < 8; b++) {
      const ang = (b / 8) * Math.PI * 2 + (rand() - 0.5) * 0.35;
      const startY = 3.4 + (b / 8) * 4.4;
      const reach = 1.45 + (1.0 - Math.abs(b - 3.5) / 4.2) * 1.1;
      const p0 = new T.Vector3(0, startY, 0);
      const p1 = new T.Vector3(Math.cos(ang) * reach, startY + 1.45 + rand() * 0.8, Math.sin(ang) * reach);
      addTaperedLimb(T, trunkList, p0, p1, 0.075, 0.022, 5, startY);
      tips.push(p1);
    }
    for (let ti = 0; ti < tips.length; ti++) {
      const tip = tips[ti];
      for (let k = 0; k < 5; k++) {
        const off = new T.Vector3((rand() - 0.5) * 1.45, (rand() - 0.5) * 1.45, (rand() - 0.5) * 1.45);
        const sz = 1.65 + rand() * 0.72;
        addCrossedLeafSpray(T, foliageList, tip.clone().add(off), crownCenter, sz, sz * 1.12, rand() * Math.PI * 2, (rand() - 0.5) * 0.45, (rand() - 0.5) * 0.45, [1.02, 1.05, 0.90]);
      }
    }
    for (let i = 0; i < 12; i++) {
      const a = rand() * Math.PI * 2;
      const r = rand() * 1.3;
      const cPos = new T.Vector3(Math.cos(a) * r, 7.6 + rand() * 2.5, Math.sin(a) * r);
      const sz = 1.6 + rand() * 0.6;
      addCrossedLeafSpray(T, foliageList, cPos, crownCenter, sz, sz * 1.05, rand() * Math.PI * 2, (rand() - 0.5) * 0.4, (rand() - 0.5) * 0.4, [1.05, 1.08, 0.92]);
    }
  }

  const trunkGeom = mergeGeometryList(T, trunkList);
  const foliageGeom = mergeGeometryList(T, foliageList);

  const box = new T.Box3();
  box.union(trunkGeom.boundingBox);
  box.union(foliageGeom.boundingBox);
  const minY = Math.min(0, box.min.y);
  const maxY = box.max.y;
  const height = maxY - minY;
  const centerY = 0.5 * (minY + maxY);
  const maxHoriz = Math.max(
    Math.abs(box.min.x), Math.abs(box.max.x),
    Math.abs(box.min.z), Math.abs(box.max.z),
  );
  const radius = Math.max(height * 0.5, maxHoriz) * 1.06;

  const speciesNames = ['European Oak', 'Scots Pine', 'Silver Birch'];
  return {
    speciesIndex,
    speciesName: speciesNames[speciesIndex] || 'Tree',
    trunkGeom,
    foliageGeom,
    minY,
    maxY,
    height,
    centerY,
    radius,
  };
}

// Compute tight horizontal silhouette profile across `SILHOUETTE_STRIPS` (8) vertical bands
export function computeEightStripProfile(proto, strips = SILHOUETTE_STRIPS) {
  const halfExtent = proto.radius;
  const yBottom = proto.centerY - halfExtent;
  const ySpan = halfExtent * 2.0;
  const bandMaxR = new Float32Array(strips);

  const scanGeom = geom => {
    const pos = geom.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const v = (y - yBottom) / ySpan;
      const band = Math.max(0, Math.min(strips - 1, Math.floor(v * strips)));
      const rNorm = Math.hypot(x, z) / ySpan;
      if (rNorm > bandMaxR[band]) bandMaxR[band] = rNorm;
    }
  };
  scanGeom(proto.trunkGeom);
  scanGeom(proto.foliageGeom);

  const rowHalfW = new Float32Array(strips + 1);
  for (let r = 0; r <= strips; r++) {
    const bBelow = r > 0 ? bandMaxR[r - 1] : bandMaxR[0];
    const bAbove = r < strips ? bandMaxR[r] : bandMaxR[strips - 1];
    const w = Math.max(bBelow, bAbove) + 0.036;
    rowHalfW[r] = Math.min(0.50, Math.max(0.085, w));
  }

  let stripArea = 0;
  for (let k = 0; k < strips; k++) {
    stripArea += (rowHalfW[k] + rowHalfW[k + 1]) * (1.0 / strips);
  }
  return {
    strips,
    rowHalfW,
    areaRatioVsQuad: stripArea,
    overdrawSavedPct: (1.0 - stripArea) * 100.0,
  };
}

export function buildEightStripSilhouetteGeometry(T, proto, strips = SILHOUETTE_STRIPS) {
  const profile = computeEightStripProfile(proto, strips);
  const { rowHalfW } = profile;
  const size = proto.radius * 2.0;

  const vertCount = (strips + 1) * 2;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices = new Uint16Array(strips * 6);

  for (let r = 0; r <= strips; r++) {
    const v = r / strips;
    const y = (v - 0.5) * size;
    const hw = rowHalfW[r];
    const iL = r * 2;
    const iR = r * 2 + 1;
    positions[iL * 3] = -hw * size; positions[iL * 3 + 1] = y; positions[iL * 3 + 2] = 0;
    positions[iR * 3] = hw * size;  positions[iR * 3 + 1] = y; positions[iR * 3 + 2] = 0;
    normals[iL * 3] = 0; normals[iL * 3 + 1] = 0; normals[iL * 3 + 2] = 1;
    normals[iR * 3] = 0; normals[iR * 3 + 1] = 0; normals[iR * 3 + 2] = 1;
    uvs[iL * 2] = 0.5 - hw; uvs[iL * 2 + 1] = v;
    uvs[iR * 2] = 0.5 + hw; uvs[iR * 2 + 1] = v;

    if (r < strips) {
      const idx = r * 6;
      const bL = r * 2, bR = r * 2 + 1, tL = (r + 1) * 2, tR = (r + 1) * 2 + 1;
      indices[idx] = bL; indices[idx + 1] = bR; indices[idx + 2] = tR;
      indices[idx + 3] = bL; indices[idx + 4] = tR; indices[idx + 5] = tL;
    }
  }

  const geom = new T.BufferGeometry();
  geom.setAttribute('position', new T.BufferAttribute(positions, 3));
  geom.setAttribute('normal', new T.BufferAttribute(normals, 3));
  geom.setAttribute('uv', new T.BufferAttribute(uvs, 2));
  geom.setIndex(new T.BufferAttribute(indices, 1));
  geom.computeBoundingSphere();
  return { geom, profile };
}

/**
 * Build a tight GTA 6 8-strip (16-triangle) silhouette cutout mesh directly from Cycles-measured
 * per-band horizontal UV bounds `strips = [[uMin, uMax], ...]` (length 8, bottom-to-top).
 * Cuts prebaked impostor transparent overdraw by ~45-60% vs a full 2R x 2R square quad!
 */
export function buildEightStripFromUvBounds(T, radius, stripBounds) {
  const strips = Array.isArray(stripBounds) && stripBounds.length >= 2 ? stripBounds.length : SILHOUETTE_STRIPS;
  const size = radius * 2.0;
  const vertCount = (strips + 1) * 2;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices = new Uint16Array(strips * 6);

  const rowU0 = new Float32Array(strips + 1);
  const rowU1 = new Float32Array(strips + 1);
  for (let r = 0; r <= strips; r++) {
    const bBelow = r > 0 ? stripBounds[r - 1] : stripBounds[0];
    const bAbove = r < strips ? stripBounds[r] : stripBounds[strips - 1];
    rowU0[r] = Math.max(0.0, Math.min(0.45, Math.min(bBelow[0], bAbove[0])));
    rowU1[r] = Math.min(1.0, Math.max(0.55, Math.max(bBelow[1], bAbove[1])));
  }

  let stripArea = 0;
  for (let r = 0; r <= strips; r++) {
    const v = r / strips;
    const y = (v - 0.5) * size;
    const u0 = rowU0[r];
    const u1 = rowU1[r];
    const iL = r * 2;
    const iR = r * 2 + 1;
    positions[iL * 3] = (u0 - 0.5) * size; positions[iL * 3 + 1] = y; positions[iL * 3 + 2] = 0;
    positions[iR * 3] = (u1 - 0.5) * size; positions[iR * 3 + 1] = y; positions[iR * 3 + 2] = 0;
    normals[iL * 3] = 0; normals[iL * 3 + 1] = 0; normals[iL * 3 + 2] = 1;
    normals[iR * 3] = 0; normals[iR * 3 + 1] = 0; normals[iR * 3 + 2] = 1;
    uvs[iL * 2] = u0; uvs[iL * 2 + 1] = v;
    uvs[iR * 2] = u1; uvs[iR * 2 + 1] = v;

    if (r < strips) {
      stripArea += 0.5 * ((u1 - u0) + (rowU1[r + 1] - rowU0[r + 1])) * (1.0 / strips);
      const idx = r * 6;
      const bL = r * 2, bR = r * 2 + 1, tL = (r + 1) * 2, tR = (r + 1) * 2 + 1;
      indices[idx] = bL; indices[idx + 1] = bR; indices[idx + 2] = tR;
      indices[idx + 3] = bL; indices[idx + 4] = tR; indices[idx + 5] = tL;
    }
  }

  const geom = new T.BufferGeometry();
  geom.setAttribute('position', new T.BufferAttribute(positions, 3));
  geom.setAttribute('normal', new T.BufferAttribute(normals, 3));
  geom.setAttribute('uv', new T.BufferAttribute(uvs, 2));
  geom.setIndex(new T.BufferAttribute(indices, 1));
  geom.computeBoundingSphere();
  return {
    geom,
    profile: {
      strips,
      areaRatioVsQuad: stripArea,
      overdrawSavedPct: Math.max(0, (1.0 - stripArea) * 100.0),
    },
  };
}

// Shared species chlorophyll balance so Hero 3D trees and Distant Octahedral Impostors match 100%!
function speciesFoliageTintNode(TSL, speciesIndex) {
  return speciesIndex === 1
    ? TSL.vec3(0.70, 0.84, 0.66)
    : speciesIndex === 0
      ? TSL.vec3(0.84, 0.92, 0.78)
      : TSL.vec3(0.92, 0.96, 0.82);
}

// GPU Hemi-Octahedral Atlas Baker: bakes 8x8 = 64 ultra-crisp (512x512 px!) mipmapped views of the
// REAL branching + 1024px alpha-cutout leaf-card tree with:
// - Identical Poly Haven scanned bark & species chlorophyll `spTint` as the 3D Hero trees
// - Deep volumetric interior canopy Ambient Occlusion (AO) baked into albedo for natural 3D depth!
// - Real 1024px botanical leaf-cluster micro-normals blended into smooth crown dome normals!
// - Species-matched clear color (ZERO black cartoon/PS1 edge outline!)
function bakeOctahedralAtlases(T, TSL, renderer, proto, barkDiffTex, leafCardTex, leafNormalTex = null, gridN = OCT_GRID_N, atlasSize = OCT_ATLAS_SIZE, { deferInitialBake = false } = {}) {
  const cellPx = Math.floor(atlasSize / gridN);
  const actualSize = cellPx * gridN;

  const rtOpts = {
    minFilter: T.LinearMipmapLinearFilter,
    magFilter: T.LinearFilter,
    generateMipmaps: true,
    depthBuffer: true,
    type: T.UnsignedByteType,
  };
  const albedoRT = new T.RenderTarget(actualSize, actualSize, rtOpts);
  const normalRT = new T.RenderTarget(actualSize, actualSize, rtOpts);
  albedoRT.texture.colorSpace = T.NoColorSpace;
  normalRT.texture.colorSpace = T.NoColorSpace;
  albedoRT.texture.anisotropy = 4;
  normalRT.texture.anisotropy = 4;

  const bakeScene = new T.Scene();
  const R = proto.radius * 0.97;
  const orthoCam = new T.OrthographicCamera(-R, R, R, -R, 0.1, R * 6.0);

  const { texture: bTex, uv: bUv, attribute: bAttr, positionLocal: bPos, normalLocal: bNrmLocal, vec3, float, normalize, length, clamp, mix } = TSL;
  const spTint = proto.tintRgb
    ? vec3(proto.tintRgb[0], proto.tintRgb[1], proto.tintRgb[2])
    : speciesFoliageTintNode(TSL, proto.speciesIndex);
  const crownCenterY = proto.crownCenterY ?? (proto.speciesIndex === 0 ? 6.2 : proto.speciesIndex === 1 ? 7.2 : 6.9);
  const crownRad = proto.crownRad ?? (proto.speciesIndex === 0 ? 4.4 : proto.speciesIndex === 1 ? 3.2 : 3.4);

  // Volumetric 3D canopy Ambient Occlusion: deep inner core & underside shaded naturally, outer sunlit tufts bright!
  const relCrownVec = vec3(bPos.x, bPos.y.sub(crownCenterY).mul(0.85), bPos.z);
  const radialNorm = clamp(length(relCrownVec).div(crownRad), 0.0, 1.15);
  const heightNorm = clamp(bPos.y.sub(crownCenterY - crownRad).div(crownRad * 2.1), 0.0, 1.0);
  const canopyAO = mix(float(0.46), float(1.08), clamp(radialNorm.mul(0.64).add(heightNorm.mul(0.44)), 0.0, 1.0));

  // Albedo pass materials: exact same scanned bark & species-tinted foliage + baked canopy AO!
  const trunkAlbedoMat = new T.MeshBasicNodeMaterial();
  const fallbackBark = proto.speciesIndex === 1
    ? vec3(0.24, 0.15, 0.10)
    : proto.speciesIndex === 2
      ? vec3(0.76, 0.74, 0.69)
      : vec3(0.20, 0.15, 0.11);
  const trunkLin = (barkDiffTex
    ? bTex(barkDiffTex, bUv()).rgb.mul(bAttr('color', 'vec3'))
    : bAttr('color', 'vec3').mul(fallbackBark)).mul(mix(float(0.58), float(0.95), clamp(bPos.y.div(5.5), 0.0, 1.0)));
  trunkAlbedoMat.colorNode = clamp(trunkLin, vec3(0.002), vec3(1.0));
  trunkAlbedoMat.side = T.DoubleSide;

  const foliageAlbedoMat = new T.MeshBasicNodeMaterial();
  const leafSample = leafCardTex ? bTex(leafCardTex, bUv()) : TSL.vec4(0.16, 0.28, 0.10, 1.0);
  // Clean single botanical AO + species chlorophyll tint (NO pow hack -> ZERO 1-px black edge outline!)
  const vAoSoft = mix(vec3(0.64, 0.68, 0.60), vec3(1.06, 1.08, 1.00), bAttr('color', 'vec3'));
  const foliageLin = leafSample.rgb.mul(vAoSoft).mul(spTint).mul(mix(float(0.72), float(1.06), clamp(canopyAO.sub(0.45).div(0.65), 0.0, 1.0)));
  foliageAlbedoMat.colorNode = clamp(foliageLin, vec3(0.002), vec3(1.0));
  foliageAlbedoMat.opacityNode = leafSample.a;
  foliageAlbedoMat.alphaTest = 0.30;
  foliageAlbedoMat.side = T.DoubleSide;

  // Volumetric Object-Space Dome Normals + 1024px Botanical Leaf-Cluster Micro-Normals!
  const trunkNormalMat = new T.MeshBasicNodeMaterial();
  const trunkDomeN = normalize(vec3(bPos.x, float(0.22), bPos.z).add(bNrmLocal.mul(0.25)));
  trunkNormalMat.colorNode = trunkDomeN.mul(0.5).add(0.5);
  trunkNormalMat.side = T.DoubleSide;

  const foliageNormalMat = new T.MeshBasicNodeMaterial();
  const relCrown = vec3(bPos.x, bPos.y.sub(crownCenterY).mul(0.78).add(1.35), bPos.z);
  const baseDomeN = normalize(normalize(relCrown).mul(0.76).add(normalize(bNrmLocal).mul(0.24)));
  let finalBakeN = baseDomeN;
  if (leafNormalTex) {
    const microN = bTex(leafNormalTex, bUv()).rgb.mul(2.0).sub(1.0);
    // Inject crisp botanical leaf-tuft relief into object-space dome normal so sunlight models individual boughs!
    finalBakeN = normalize(baseDomeN.add(vec3(microN.x.mul(0.36), microN.y.mul(0.28), microN.x.mul(-0.22))));
  }
  foliageNormalMat.colorNode = finalBakeN.mul(0.5).add(0.5);
  foliageNormalMat.opacityNode = leafSample.a;
  foliageNormalMat.alphaTest = 0.30;
  foliageNormalMat.side = T.DoubleSide;

  // Species-matched mid-evergreen clear color (alpha=0) prevents both black AND beige edge halos!
  const clearCanopyHex = proto.speciesIndex === 1 ? 0x223b1e : proto.speciesIndex === 2 ? 0x284220 : 0x324622;

  const trunkMesh = new T.Mesh(proto.trunkGeom, trunkAlbedoMat);
  const foliageMesh = new T.Mesh(proto.foliageGeom, foliageAlbedoMat);
  trunkMesh.position.y = -proto.centerY;
  foliageMesh.position.y = -proto.centerY;
  bakeScene.add(trunkMesh, foliageMesh);

  const prevTarget = renderer.getRenderTarget();
  const prevClearColor = new T.Color();
  renderer.getClearColor(prevClearColor);
  const prevClearAlpha = renderer.getClearAlpha();
  const prevAutoClear = renderer.autoClear;
  const prevScissorTest = renderer.getScissorTest();
  const prevToneMapping = renderer.toneMapping;

  renderer.toneMapping = T.NoToneMapping;
  renderer.autoClear = false;
  renderer.setScissorTest(true);

  const renderGridPass = (targetRT, clearRgb, clearA, matTrunk, matFoliage) => {
    trunkMesh.material = matTrunk;
    foliageMesh.material = matFoliage;
    targetRT.viewport.set(0, 0, actualSize, actualSize);
    targetRT.scissor.set(0, 0, actualSize, actualSize);
    targetRT.scissorTest = false;
    renderer.setRenderTarget(targetRT);
    renderer.setClearColor(clearRgb, clearA);
    renderer.clear(true, true, false);

    targetRT.scissorTest = true;
    const prevMipAuto = targetRT.texture.mipmapsAutoUpdate;
    // CRITICAL WebGPU perf fix: suppress 4096x4096 mipmap pyramid regeneration on cells 0..62,
    // enabling it ONLY on the final cell (64x fewer full-atlas mipmap passes, bit-identical output!).
    for (let cy = 0; cy < gridN; cy++) {
      for (let cx = 0; cx < gridN; cx++) {
        const isLastCell = (cy === gridN - 1 && cx === gridN - 1);
        targetRT.texture.mipmapsAutoUpdate = isLastCell ? prevMipAuto : false;
        const u = cx / (gridN - 1);
        const v = cy / (gridN - 1);
        const [dx, dy, dz] = decodeHemiOctahedron(u, v);
        orthoCam.position.set(dx * R * 2.5, dy * R * 2.5, dz * R * 2.5);
        orthoCam.up.set(dy > 0.996 ? 0 : 0, dy > 0.996 ? 0 : 1, dy > 0.996 ? -1 : 0);
        orthoCam.lookAt(0, 0, 0);
        orthoCam.updateMatrixWorld(true);

        const vx = cx * cellPx;
        const vy = cy * cellPx;
        targetRT.viewport.set(vx, vy, cellPx, cellPx);
        targetRT.scissor.set(vx, vy, cellPx, cellPx);
        renderer.render(bakeScene, orthoCam);
      }
    }
    targetRT.texture.mipmapsAutoUpdate = prevMipAuto;
    targetRT.viewport.set(0, 0, actualSize, actualSize);
    targetRT.scissor.set(0, 0, actualSize, actualSize);
    targetRT.scissorTest = false;
  };

  if (!deferInitialBake) {
    renderGridPass(albedoRT, clearCanopyHex, 0.0, trunkAlbedoMat, foliageAlbedoMat);
    renderGridPass(normalRT, 0x80ea80, 0.0, trunkNormalMat, foliageNormalMat);
  }

  renderer.setScissorTest(prevScissorTest);
  renderer.setRenderTarget(prevTarget);
  renderer.setClearColor(prevClearColor, prevClearAlpha);
  renderer.autoClear = prevAutoClear;
  renderer.toneMapping = prevToneMapping;
  const size = new T.Vector2();
  renderer.getSize(size);
  renderer.setViewport(0, 0, size.x, size.y);

  function rebake() {
    const pTarget = renderer.getRenderTarget();
    const pClearCol = new T.Color();
    renderer.getClearColor(pClearCol);
    const pClearA = renderer.getClearAlpha();
    const pAutoClear = renderer.autoClear;
    const pScissor = renderer.getScissorTest();
    const pTone = renderer.toneMapping;

    renderer.toneMapping = T.NoToneMapping;
    renderer.autoClear = false;
    renderer.setScissorTest(true);
    renderGridPass(albedoRT, clearCanopyHex, 0.0, trunkAlbedoMat, foliageAlbedoMat);
    renderGridPass(normalRT, 0x80ea80, 0.0, trunkNormalMat, foliageNormalMat);
    renderer.setScissorTest(pScissor);
    renderer.setRenderTarget(pTarget);
    renderer.setClearColor(pClearCol, pClearA);
    renderer.autoClear = pAutoClear;
    renderer.toneMapping = pTone;
    const vp = new T.Vector2();
    renderer.getSize(vp);
    renderer.setViewport(0, 0, vp.x, vp.y);
  }

  return { albedoRT, normalRT, gridN, atlasSize: actualSize, rebake };
}

// Pure WebGPU TSL Octahedral Impostor Material with 3-view barycentric blending,
// decoded object-space normals, TRUE Raytraced Cycles Interior AO + SSS Translucency, gusting wind sway,
// 6-species Sierra colorimetry, and complementary IGN screen-door LOD1 fade-in for Hero 3D twins!
function createOctahedralImpostorMaterial(T, TSL, speciesIndex, albedoTex, normalTex, treePosAttr, treeMetaAttr, uTime, uSnowCover, uSunDir, uTreeWind, uSeasonTint, uSeasonAutumn, gridN = OCT_GRID_N, cloudUniforms = null, sssTex = null, isEvergreen = (speciesIndex !== 0 && speciesIndex !== 5), lodMinAttr = null, lodFadeSpan = 28.0, protoRadius = 10.5, uLodRangeScale = null, uMainCameraPos = null, uHasMainCam = null) {
  const {
    float, vec2, vec3, vec4,
    positionGeometry, positionWorld, uv, cameraPosition, screenCoordinate,
    cameraProjectionMatrix, cameraViewMatrix,
    instancedBufferAttribute, varying, texture,
    dFdx, dFdy, If, Fn, struct,
    sin, cos, abs, floor, fract, sqrt, clamp, mix, smoothstep, normalize, cross, max, dot, pow, step, select, length,
  } = TSL;
  const { treeWindOffset, evalCloudShadow, canopyLight } = createTslCommon(TSL);

  const mat = new T.MeshBasicNodeMaterial({ side: T.DoubleSide });
  // Hardware 4x MSAA Alpha-to-Coverage with distance-cleaned sub-pixel alpha (ZERO blocky ridge cutout pixels!)
  mat.alphaTest = 0.08;
  mat.alphaToCoverage = true;

  const aTreePos = instancedBufferAttribute(treePosAttr);
  const aTreeMeta = instancedBufferAttribute(treeMetaAttr);
  const aLodMin = lodMinAttr ? instancedBufferAttribute(lodMinAttr) : float(0.0);

  const centerW = aTreePos.xyz;
  const scale = aTreePos.w;
  const yaw = aTreeMeta.x;
  const tintShift = aTreeMeta.y;
  const aspectY = max(float(0.75), aTreeMeta.w);

  const toEyeW = cameraPosition.sub(centerW);
  const eyeDistSq = max(float(1.0), dot(toEyeW, toEyeW));
  const eyeDist3D = sqrt(eyeDistSq);
  const viewDir = toEyeW.div(eyeDist3D);
  const safeUp = select(viewDir.y.greaterThan(0.996), vec3(0.0, 0.0, -1.0), vec3(0.0, 1.0, 0.0));
  const camRight = normalize(cross(safeUp, viewDir));
  const camUp = cross(viewDir, camRight);

  // ProcThreeTree perspective bounding-sphere zoom (`1 / sqrt(max(0.5, 1 - (R*scale)^2 / d^2))`):
  // Prevents close hillside conifers from clipping their front-most boughs against the flat quad edge!
  const invProtoRad = float(1.0 / Math.max(0.1, protoRadius));
  const extent = float(protoRadius).mul(scale).mul(max(float(1.0), aspectY));
  const sphereZoom = float(1.0).div(sqrt(max(float(0.5), float(1.0).sub(extent.mul(extent).div(eyeDistSq)))));

  const localUV = uv();
  // Coherent physical cantilever trunk-and-crown wind sway (matched 1:1 with hero-trees-gpu.mjs):
  // - Trunk base pinned dead-still (`localUV.y <= 0.10` -> 0 sway)
  // - Whole upper crown leans smoothly in rolling world-space wind gusts (NO vertical flame ripple, NO horizontal accordion stretch!)
  const impWind = treeWindOffset(vec2(centerW.x, centerW.z), uTime, uTreeWind);
  const canopyFlex = smoothstep(0.10, 0.98, localUV.y);
  // Match the world displacement of the 3D twin through its fade. An
  // independent screen-space wobble used to change direction on camera cuts.
  const windScale = select(aLodMin.greaterThan(0.5), float(1), scale);
  const sway = impWind.mul(canopyFlex.mul(canopyFlex)).mul(windScale);
  const arcDrop = clamp(dot(sway, sway).mul(0.09), 0.0, 0.20);

  // Vertex-stage culling for Hero Ring LOD1 twins when camera is well inside LOD0 range (`dist < effLodMin - 4 m`)!
  const lodScale = uLodRangeScale ?? float(1.0);
  const lodCam = (uMainCameraPos && uHasMainCam)
    ? select(uHasMainCam.greaterThan(0.5), uMainCameraPos, cameraPosition)
    : cameraPosition;
  const treeCamDistPre = length(vec2(lodCam.x.sub(centerW.x), lodCam.z.sub(centerW.z)));
  const billPos = centerW
    .add(camRight.mul(positionGeometry.x.mul(scale).mul(sphereZoom)))
    .add(camUp.mul(positionGeometry.y.mul(scale).mul(aspectY).mul(sphereZoom)))
    .add(vec3(sway.x, arcDrop.negate(), sway.y));
  if (lodMinAttr) {
    const cullNearTwin = aLodMin.greaterThan(0.5).and(treeCamDistPre.lessThan(aLodMin.mul(lodScale).sub(4.0)));
    mat.positionNode = select(cullNearTwin, vec3(0.0, -9999.0, 0.0), billPos);
  } else {
    mat.positionNode = billPos;
  }

  const cy = cos(yaw);
  const sy = sin(yaw);
  // M1: Transform BOTH billboard displacement AND eye vector by the exact inverse instance scale
  // `diag(invRadXZ, invRadY, invRadXZ)` BEFORE `-yaw` rotation so non-uniform `aspectY` stays
  // 100% consistent across elevated/downward views AND capture-cell selection!
  // CRITICAL: MUST read `positionGeometry` (raw `[-R..+R]` billboard vertex), NEVER `positionLocal` (which
  // `mat.positionNode = billPos` overwrites with world-space `(wx, wy, wz)` before varyings are written!).
  const invRadXZ = invProtoRad.div(max(float(0.1), scale));
  const invRadY = invRadXZ.div(aspectY);
  const billOffW = camRight.mul(positionGeometry.x.mul(scale).mul(sphereZoom))
    .add(camUp.mul(positionGeometry.y.mul(scale).mul(aspectY).mul(sphereZoom)));
  const ptNormW = vec3(billOffW.x.mul(invRadXZ), billOffW.y.mul(invRadY), billOffW.z.mul(invRadXZ));
  const localPt = vec3(
    ptNormW.x.mul(cy).sub(ptNormW.z.mul(sy)),
    ptNormW.y,
    ptNormW.x.mul(sy).add(ptNormW.z.mul(cy)),
  );
  const eyeNormW = vec3(toEyeW.x.mul(invRadXZ), toEyeW.y.mul(invRadY), toEyeW.z.mul(invRadXZ));
  const localEye = vec3(
    eyeNormW.x.mul(cy).sub(eyeNormW.z.mul(sy)),
    eyeNormW.y,
    eyeNormW.x.mul(sy).add(eyeNormW.z.mul(cy)),
  );
  const localEyeLen = max(float(1e-4), length(localEye));
  const localDir = vec3(
    localEye.x.div(localEyeLen),
    max(float(0.0), localEye.y.div(localEyeLen)),
    localEye.z.div(localEyeLen),
  );
  const invL1 = float(1.0).div(max(float(1e-5), abs(localDir.x).add(localDir.y).add(abs(localDir.z))));
  const ox = localDir.x.mul(invL1);
  const oz = localDir.z.mul(invL1);
  const octU = clamp(ox.sub(oz).mul(0.5).add(0.5), 0.0, 0.9999);
  const octV = clamp(ox.add(oz).mul(0.5).add(0.5), 0.0, 0.9999);

  const gMax = float(gridN - 1);
  const gx = octU.mul(gMax);
  const gy = octV.mul(gMax);
  const c0x = clamp(floor(gx), 0.0, float(gridN - 2));
  const c0y = clamp(floor(gy), 0.0, float(gridN - 2));
  const fx = gx.sub(c0x);
  const fy = gy.sub(c0y);
  // Nearest discrete octahedral view for Wave P1 adaptive distant 2-tap path & 1-tap shadow cutout
  const nCx = clamp(floor(gx.add(0.5)), 0.0, gMax);
  const nCy = clamp(floor(gy.add(0.5)), 0.0, gMax);

  const upperTri = step(fy, fx);
  const c1x = c0x.add(upperTri);
  const c1y = c0y.add(float(1.0).sub(upperTri));
  const c2x = c0x.add(1.0);
  const c2y = c0y.add(1.0);

  // Balanced 3-view barycentric weights (`pow 3.6`) keep pine needles crisp while smoothing drive-by view swaps!
  const w0Raw = mix(float(1.0).sub(fy), float(1.0).sub(fx), upperTri);
  const w1Raw = mix(fy.sub(fx), fx.sub(fy), upperTri);
  const w2Raw = mix(fx, fy, upperTri);
  const w0p = pow(max(float(0.001), w0Raw), 3.6);
  const w1p = pow(max(float(0.001), w1Raw), 3.6);
  const w2p = pow(max(float(0.001), w2Raw), 3.6);
  const wInv = float(1.0).div(w0p.add(w1p).add(w2p));
  const w0 = w0p.mul(wInv);
  const w1 = w1p.mul(wInv);
  const w2 = w2p.mul(wInv);

  // Wave P1 (ProcThreeTree `ADAPTIVE_VIEW` shaders.js:105-109):
  // Compute projected screen-height fraction in the vertex stage so small distant hillside trees
  // smoothly drop from 3-view capture-frame ray-march down to 1-view nearest cell (2 fetches/px)!
  const projY = abs(cameraProjectionMatrix.mul(vec4(0.0, 1.0, 0.0, 0.0)).y);
  const screenFrac = extent.mul(projY).div(eyeDist3D);
  const vImpDetail = varying(smoothstep(0.085, 0.165, screenFrac), 'vImpDetail');
  const vNearCell = varying(vec2(nCx, nCy), 'vOctNear');

  const vLocalPoint = varying(localPt, 'vOctLocalPt');
  const vLocalEye = varying(localEye, 'vOctLocalEye');

  const vCell01 = varying(vec4(c0x, c0y, c1x, c1y), 'vOctCell01');
  const vCell2W = varying(vec4(c2x, c2y, w0, w1), 'vOctCell2W');
  const vMeta = varying(vec4(w2, yaw, tintShift, localUV.y), 'vOctMeta');
  const vWorldXZ = varying(vec2(centerW.x, centerW.z), 'vOctWXZ');
  // Camera distance + height + per-instance LOD1 minimum distance (0 = always visible hillside tree, >0 = Hero 3D twin)
  const treeCamDist = treeCamDistPre;
  const vDepthFog = varying(vec3(treeCamDist, centerW.y, aLodMin), 'vOctDepthFog');
  // True 3D volumetric crown dome normal in world space (blended cleanly with Cycles baked object-space normals!)
  const crownDx = localUV.x.sub(0.5).mul(1.75);
  const crownDy = localUV.y.sub(0.46).mul(1.65);
  const crownDz = sqrt(max(float(0.14), float(1.0).sub(clamp(crownDx.mul(crownDx).add(crownDy.mul(crownDy)).mul(0.60), 0.0, 0.86))));
  const vCrownDomeN = varying(
    normalize(camRight.mul(crownDx).add(camUp.mul(crownDy)).add(viewDir.mul(crownDz)).add(vec3(0.0, 0.24, 0.0))),
    'vOctDomeN',
  );
  // True physical forward-scattering backlit sun translucency: only glows when camera looks THROUGH crown TOWARD sun!
  const vBacklit = varying(
    pow(max(dot(viewDir, uSunDir.negate()), float(0.0001)), float(3.2)).mul(clamp(uSunDir.y.mul(3.0), 0.0, 1.0)),
    'vOctBacklit',
  );

  // WebGPU RenderTarget UV.y = 0 is TOP, while billboard localUV.y = 0 is BOTTOM (tree base).
  const invN = float(1.0 / gridN);
  const invGMax = float(1.0 / Math.max(1, gridN - 1));
  const padUV = vec2(
    clamp(localUV.x, 0.008, 0.992),
    clamp(float(1.0).sub(localUV.y), 0.008, 0.992),
  );
  const uvNearBase = vec2(vNearCell.x, float(gridN - 1).sub(vNearCell.y)).add(padUV).mul(invN);

  // Wave P1 + Smart Impostor v2: Exact Capture-Frame Ray Reprojection + Depth-Field Ray-March:
  // - Distant small trees (`vImpDetail <= 0.001`): ONLY 2 atlas fetches/px (`albedo + normal`; skips `sssTex`)!
  // - Close/mid trees (`vImpDetail > 0.001`): projects per-pixel `vLocalPoint` and perspective `ray` directly into
  //   each octahedral cell's exact Blender Cycles ortho capture basis `transpose(basis(dCell))`, marches along
  //   the ray to the baked linear depth `z = 1 - 2 * nd.a`, and guards disocclusions cleanly (7 fetches/px)!
  // `.toVar().toStack()` materializes `(dx, dy)` in uniform control flow BEFORE any `If`, satisfying strict WGSL uniformity!
  const materialize = (node) => {
    const v = node.toVar();
    return typeof v.toStack === 'function' ? v.toStack() : v;
  };
  const cellUvFromXY = (cellXY, xy) => {
    const uIn = clamp(xy.x.mul(0.5).add(0.5), 0.004, 0.996);
    const vIn = clamp(float(0.5).sub(xy.y.mul(0.5)), 0.004, 0.996);
    return vec2(cellXY.x.add(uIn), float(gridN - 1).sub(cellXY.y).add(vIn)).mul(invN);
  };
  // Exact TSL inverse of `decode_hemi_octahedron` + capture camera basis matching `bake_gta6_forest_impostors.py:1126-1141`!
  const decodeCellBasis = (cellXY) => {
    const tx = cellXY.x.mul(invGMax).sub(0.5);
    const tz = cellXY.y.mul(invGMax).sub(0.5);
    const oxC = tx.add(tz);
    const ozC = tz.sub(tx);
    const oyC = max(float(0.0), float(1.0).sub(abs(oxC)).sub(abs(ozC)));
    const dCell = normalize(vec3(oxC, oyC, ozC));
    const safeCellUp = select(dCell.y.greaterThan(0.996), vec3(0.0, 0.0, -1.0), vec3(0.0, 1.0, 0.0));
    const cRight = normalize(cross(safeCellUp, dCell));
    const cUp = cross(dCell, cRight);
    return { cRight, cUp, dCell };
  };

  const ImpSample = struct({ rgba: 'vec4', nrmDepth: 'vec4', sss: 'vec2' }, `ImpSampleSp${speciesIndex}`);
  const impSample = Fn(() => {
    const dx = materialize(dFdx(uvNearBase));
    const dy = materialize(dFdy(uvNearBase));
    const analyticAo = smoothstep(0.14, 0.90, vMeta.w);
    const analyticSss = smoothstep(0.32, 0.88, vMeta.w);
    const out = ImpSample(
      vec4(0.0, 0.0, 0.0, 0.0),
      vec4(0.0, 1.0, 0.0, 0.5),
      vec2(analyticAo, analyticSss),
    ).toVar();

    If(vImpDetail.lessThanEqual(float(0.001)), () => {
      const aNear = texture(albedoTex, uvNearBase).grad(dx, dy);
      const ndNear = texture(normalTex, uvNearBase).grad(dx, dy);
      out.get('rgba').assign(aNear);
      out.get('nrmDepth').assign(vec4(ndNear.rgb.mul(2.0).sub(1.0), ndNear.a));
    }).Else(() => {
      const ray = normalize(vLocalEye.sub(vLocalPoint));
      const parallaxGain = float(0.68).mul(vImpDetail);

      const probeCell = (cellXY, viewW) => {
        const { cRight, cUp, dCell } = decodeCellBasis(cellXY);
        const q = vec3(dot(vLocalPoint, cRight), dot(vLocalPoint, cUp), dot(vLocalPoint, dCell));
        const v = vec3(dot(ray, cRight), dot(ray, cUp), dot(ray, dCell));
        const uv0 = cellUvFromXY(cellXY, q.xy);
        const nd0 = texture(normalTex, uv0).grad(dx, dy);
        const n0 = nd0.rgb.mul(2.0).sub(1.0);
        // Exact capture-frame depth intersection: `nd0.a = 0` is front (+1), `nd0.a = 1` is back (-1)
        const zCell = float(1.0).sub(nd0.a.mul(2.0));
        const tStep = clamp(zCell.sub(q.z).mul(parallaxGain).div(max(float(0.38), v.z)), float(-0.26), float(0.26));
        const nextXY = q.xy.add(v.xy.mul(tStep));
        const uv1 = cellUvFromXY(cellXY, nextXY);
        const inBounds1 = float(1.0).sub(smoothstep(0.985, 1.02, max(abs(nextXY.x), abs(nextXY.y))));
        const aHit = texture(albedoTex, uv1).grad(dx, dy);
        const aUse = vec4(aHit.rgb, aHit.a.mul(inBounds1)).toVar();
        const nUse = n0.toVar();
        const dUse = nd0.a.toVar();
        const uvUse = uv1.toVar();
        const wDamp = viewW.toVar();
        If(aUse.a.lessThanEqual(float(0.05)), () => {
          const inBounds0 = float(1.0).sub(smoothstep(0.985, 1.02, max(abs(q.x), abs(q.y))));
          const aBase = texture(albedoTex, uv0).grad(dx, dy);
          aUse.assign(vec4(aBase.rgb, aBase.a.mul(inBounds0)));
          uvUse.assign(uv0);
          wDamp.mulAssign(float(1.0).sub(vImpDetail.mul(0.28)));
        }).Else(() => {
          // M2: Resample normal+depth at accepted hit UV whenever ray-march shifts > 1 texel (~0.004)
          If(abs(tStep).greaterThan(float(0.004)), () => {
            const nd1 = texture(normalTex, uv1).grad(dx, dy);
            nUse.assign(nd1.rgb.mul(2.0).sub(1.0));
            dUse.assign(nd1.a);
          });
        });
        return { a: aUse, n: nUse, depth: dUse, uv: uvUse, w: wDamp };
      };

      const s0 = probeCell(vec2(vCell01.x, vCell01.y), vCell2W.z);
      const s1 = probeCell(vec2(vCell01.z, vCell01.w), vCell2W.w);
      const s2 = probeCell(vec2(vCell2W.x, vCell2W.y), vMeta.x);

      const wa0 = s0.a.a.mul(s0.w);
      const wa1 = s1.a.a.mul(s1.w);
      const wa2 = s2.a.a.mul(s2.w);
      const aSum = wa0.add(wa1).add(wa2);
      const invA = float(1.0).div(max(float(1e-4), aSum));

      const rgb3 = s0.a.rgb.mul(wa0).add(s1.a.rgb.mul(wa1)).add(s2.a.rgb.mul(wa2)).mul(invA);
      const nrm3 = s0.n.mul(wa0).add(s1.n.mul(wa1)).add(s2.n.mul(wa2)).mul(invA);
      const dep3 = s0.depth.mul(wa0).add(s1.depth.mul(wa1)).add(s2.depth.mul(wa2)).mul(invA);

      if (sssTex) {
        // M2: Sample AO + SSS from the dominant cell's accepted ray-marched UV so albedo, normal & AO agree!
        const domUv = select(wa0.greaterThanEqual(max(wa1, wa2)), s0.uv, select(wa1.greaterThanEqual(wa2), s1.uv, s2.uv));
        const sDom = texture(sssTex, domUv).grad(dx, dy).rgb;
        const aoTex = pow(max(clamp(sDom.r, 0.0, 1.0), float(0.0001)), float(0.85));
        const sssVal = clamp(sDom.g, 0.0, 1.0);
        out.get('sss').assign(vec2(mix(analyticAo, aoTex, vImpDetail), mix(analyticSss, sssVal, vImpDetail)));
      }

      If(vImpDetail.lessThan(float(0.999)), () => {
        const aNear = texture(albedoTex, uvNearBase).grad(dx, dy);
        const ndNear = texture(normalTex, uvNearBase).grad(dx, dy);
        const nNear = ndNear.rgb.mul(2.0).sub(1.0);
        out.get('rgba').assign(vec4(mix(aNear.rgb, rgb3, vImpDetail), mix(aNear.a, aSum, vImpDetail)));
        out.get('nrmDepth').assign(vec4(mix(nNear, nrm3, vImpDetail), mix(ndNear.a, dep3, vImpDetail)));
      }).Else(() => {
        out.get('rgba').assign(vec4(rgb3, aSum));
        out.get('nrmDepth').assign(vec4(nrm3, dep3));
      });
    });

    return out;
  })().toVar();

  const impColorAlpha = impSample.get('rgba');
  const impNrmDepth = impSample.get('nrmDepth');
  const impSss = impSample.get('sss');
  const impNrmVar = impNrmDepth.xyz;

  const blendedRgb = impColorAlpha.rgb;
  const alphaSum = impColorAlpha.a;
  // Organic individual tree hue & value diversity (matched 1:1 with hero-trees-gpu.mjs!)
  const tCent = vMeta.z.sub(0.5);
  const worldSeed = sin(vWorldXZ.x.mul(0.073).add(vWorldXZ.y.mul(0.091))).mul(0.5).add(0.5);
  const valJitter = mix(float(0.84), float(1.04), worldSeed.mul(0.55).add(vMeta.z.mul(0.45)));
  const tintVec = vec3(
    float(1.0).add(tCent.mul(0.22)),
    float(1.0).add(tCent.mul(0.14)),
    float(1.0).sub(tCent.mul(0.18)),
  ).mul(valJitter);
  // Evergreen conifers stay deep emerald; Black Oak & Golden Oak turn russet/gold in Autumn!
  const isDeciduous = float(isEvergreen ? 0.0 : 1.0);
  const autumnTreeHue = clamp(vMeta.z.mul(2.4).add(0.5), 0.0, 1.0);
  const autumnCol = mix(vec3(0.96, 0.36, 0.12), vec3(1.22, 0.78, 0.18), autumnTreeHue);
  const seasonMul = mix(uSeasonTint, autumnCol, uSeasonAutumn.mul(isDeciduous));
  const crownOnly = TSL.smoothstep(0.14, 0.32, vMeta.w);
  const tintedRgb = blendedRgb.mul(tintVec).mul(mix(vec3(1.0, 1.0, 1.0), seasonMul, crownOnly));

  // True Pure-VectorMath Baked Object-Space Bent Normals blended with volumetric spherical/conical crown dome!
  const rawN = impNrmVar;
  const rawNLen = length(rawN);
  const blendedN = rawN.div(max(float(0.08), rawNLen));
  const fcy = cos(vMeta.y);
  const fsy = sin(vMeta.y);
  const rotN = vec3(
    blendedN.x.mul(fcy).add(blendedN.z.mul(fsy)),
    clamp(blendedN.y, float(-0.12), float(1.0)),
    blendedN.z.mul(fcy).sub(blendedN.x.mul(fsy)),
  );
  const bakedWorldN = rotN.div(max(float(0.08), length(rotN)));
  const validN = smoothstep(0.18, 0.52, rawNLen);
  const worldN = sssTex
    ? normalize(mix(vCrownDomeN, bakedWorldN, validN.mul(0.48)))
    : normalize(mix(vCrownDomeN, bakedWorldN, validN.mul(0.65)));

  // Radiometric 1:1 parity with Hero 3D trees: Cycles-baked albedo already includes raytraced interior bounce darkening
  const radialCore = length(vec2(localUV.x.sub(0.5).mul(2.0), localUV.y.sub(0.50).mul(1.75)));
  const radialVolumeAo = mix(float(0.80), float(1.04), smoothstep(0.16, 0.88, radialCore));
  const cyclesAoFactor = impSss.x;
  const needleSssMask = impSss.y;
  const crownDepthCol = mix(vec3(0.66, 0.74, 0.72), vec3(1.04, 1.04, 0.98), clamp(cyclesAoFactor.mul(radialVolumeAo), 0.0, 1.0));

  const snowMask = clamp(worldN.y.sub(0.18).mul(1.6), 0.0, 1.0).mul(uSnowCover).mul(vMeta.w);
  const impRootAO = float(0.78).add(smoothstep(0.0, 0.24, vMeta.w).mul(0.22));
  const cloudShade = cloudUniforms
    ? evalCloudShadow(vWorldXZ, cloudUniforms.uCloudOffset, cloudUniforms.uSunDir, cloudUniforms.uCloudCover, cloudUniforms.uDaylight)
    : float(1.0);
  const dayGate = cloudUniforms?.uDaylight ?? clamp(uSunDir.y.mul(3.0), 0.0, 1.0);
  // 1:1 6-Species Sierra Nevada calibration matching our 6-species Cycles bakes & Hero 3D GLB!
  const speciesRichness = sssTex
    ? (speciesIndex === 0
      ? vec3(1.00, 0.98, 0.84)   // California Black Oak
      : speciesIndex === 5
        ? vec3(1.06, 1.00, 0.74) // Sierra Foothill Golden Oak
        : speciesIndex === 2
          ? vec3(0.92, 0.98, 0.94) // Incense Cedar
          : speciesIndex === 4
            ? vec3(0.88, 0.98, 0.96) // Alpine Douglas Fir / Blue Spruce
            : speciesIndex === 3
              ? vec3(0.98, 0.98, 0.90) // Old-Growth Wide Pine
              : vec3(0.94, 0.98, 0.92)) // Ponderosa Pine Spire
    : vec3(0.78, 0.90, 0.82);
  const impostorAlbedoLift = sssTex ? float(1.62) : float(1.15);
  const warmImpostorRgb = clamp(
    tintedRgb.mul(impostorAlbedoLift).mul(speciesRichness).mul(impRootAO).mul(crownDepthCol),
    vec3(0.0),
    vec3(0.55),
  ).mul(cloudShade);

  // Physical radiative-transfer distance aerial perspective on far ridge impostors (restrained warm-blue haze — ZERO pastel cyan strip!)
  const sunElevImp = clamp(uSunDir.y.mul(3.2), 0.0, 1.0).mul(dayGate);
  const distM = vDepthFog.x;
  const aerialT = smoothstep(95.0, 510.0, distM).mul(0.32);
  const highSunImp = smoothstep(0.14, 0.55, uSunDir.y);
  const aerialCol = mix(vec3(0.20, 0.18, 0.19), vec3(0.13, 0.17, 0.21), highSunImp);
  const crownLight = smoothstep(-0.28, 0.80, dot(worldN, uSunDir)).mul(crownOnly);
  const relief = mix(vec3(0.79, 0.83, 0.83), vec3(1.42, 1.23, 1.02), crownLight);
  const baseImpostorCol = mix(warmImpostorRgb.mul(relief), vec3(0.84, 0.89, 0.94), snowMask.mul(0.75));
  const diffuse = baseImpostorCol.mul(float(1.0).sub(aerialT.mul(0.32)));

  const outerCrownEdge = clamp(needleSssMask.mul(0.60).add(smoothstep(0.34, 0.88, radialCore).mul(0.32)), 0.0, 0.90)
    .mul(smoothstep(0.18, 0.65, vMeta.w));
  const impUpSky = clamp(worldN.y.mul(0.5).add(0.5), 0.30, 1.0);
  const impShadowSide = clamp(dot(worldN, uSunDir).negate().mul(0.5).add(0.5), 0.0, 1.0);
  const skyBounceFill = warmImpostorRgb.mul(vec3(0.18, 0.23, 0.19))
    .add(vec3(0.004, 0.009, 0.008).mul(impUpSky).mul(float(0.55).add(impShadowSide.mul(0.45))))
    .mul(sunElevImp);
  const backRim = vec3(0.78, 0.64, 0.20)
    .mul(warmImpostorRgb)
    .mul(clamp(vBacklit, 0.0, 1.0).mul(0.55))
    .mul(sunElevImp)
    .mul(outerCrownEdge);
  // L3: Subtle species-calibrated waxy conifer vs matte oak grazing needle specular sheen,
  // gated by direct solar transmittance (`uSunCloudTrans`) & guarded half-vector normalization!
  const fragViewDir = normalize(cameraPosition.sub(positionWorld));
  const sunDirN = normalize(uSunDir);
  const hRaw = fragViewDir.add(sunDirN);
  const halfVec = hRaw.div(max(float(1e-4), length(hRaw)));
  const nDotL = max(dot(worldN, sunDirN), float(0.0));
  const specPow = float(isEvergreen ? 22.0 : 10.0);
  const specGain = float(isEvergreen ? 0.072 : 0.026);
  const sunSpecCol = cloudUniforms?.uSunColor ?? vec3(1.0, 0.90, 0.72);
  const sunSpecTrans = cloudUniforms?.uSunCloudTrans ?? float(1.0);
  const needleSpec = sunSpecCol
    .mul(pow(max(dot(worldN, halfVec), float(1e-4)), specPow))
    .mul(nDotL)
    .mul(specGain)
    .mul(sunElevImp)
    .mul(sunSpecTrans)
    .mul(cloudShade)
    .mul(crownOnly)
    .mul(float(1.0).sub(snowMask.mul(0.8)));
  const aerialVeil = aerialCol.mul(aerialT).mul(sunElevImp);
  mat.colorNode = diffuse.mul(canopyLight(worldN, uSunDir, sunElevImp, cloudUniforms))
    .add(skyBounceFill.mul(0.61)).add(backRim).add(needleSpec).add(aerialVeil);

  // Omit custom `depthNode` (`@builtin(frag_depth)`) so hardware Early-Z remains available across overlapping hillside cards.
  // Distance-adaptive alpha edge cleanup eliminates pixelated low-mip cutout blocks along far mountain ridges
  // while preserving smooth 4x MSAA alphaToCoverage feathery edges!
  const distRidgeT = smoothstep(140.0, 420.0, distM);
  const alphaLo = mix(float(0.05), float(0.18), distRidgeT);
  const alphaHi = mix(float(0.76), float(0.66), distRidgeT);
  const finalAlpha = smoothstep(alphaLo, alphaHi, clamp(alphaSum, 0.0, 1.0));
  mat.opacityNode = finalAlpha;
  if (lodMinAttr) {
    const lodMin = vDepthFog.z;
    const useLod = smoothstep(0.5, 1.5, lodMin);
    const effMin = lodMin.mul(lodScale);
    const effSpan = max(float(1.0), float(Math.max(1.0, lodFadeSpan)).mul(lodScale));
    const fadeInT = smoothstep(0.0, 1.0, vDepthFog.x.sub(effMin).div(effSpan));
    const px = floor(screenCoordinate.xy);
    const ign = fract(float(52.9829189).mul(fract(dot(px, vec2(0.06711056, 0.00583715)))));
    // Route complementary IGN dissolve (`ign >= 1 - fadeInT`) through `maskNode` (NOT `opacityNode`!)
    // so `alphaToCoverage`'s `fwidth(DiffuseColor.w)` differentiates smooth botanical `finalAlpha`
    // instead of checkerboard 0<->1 jumps that would crush kept pixel coverage by 50%!
    mat.maskNode = useLod.lessThanEqual(0.5).or(ign.greaterThanEqual(float(1.0).sub(fadeInT)));
  }

  return mat;
}

// Dedicated 1-fetch orthographic Cascade-1 shadow-caster material for eligible hillside impostors:
// - Constant directional-light basis from `normalize(uSunDir)` (exact orthographic projection, zero perspective skew!)
// - Static non-swaying positions (zero transient motion baked into static-cached Cascade 1)
// - Minimal 1-fetch `maskShadowNode` with zero adaptive color/normal/SSS shader overhead
function createOctahedralShadowMaterial(T, TSL, albedoTex, treePosAttr, treeMetaAttr, uSunDir, gridN = OCT_GRID_N) {
  const {
    float, vec2, vec3, vec4,
    positionLocal, uv, cameraProjectionMatrix, instancedBufferAttribute, varying, texture,
    sin, cos, abs, floor, clamp, normalize, cross, max, select,
  } = TSL;

  const mat = new T.MeshBasicNodeMaterial({ side: T.DoubleSide });
  const aTreePos = instancedBufferAttribute(treePosAttr);
  const aTreeMeta = instancedBufferAttribute(treeMetaAttr);

  const centerW = aTreePos.xyz;
  const scale = aTreePos.w;
  const yaw = aTreeMeta.x;
  const aspectY = max(float(0.75), aTreeMeta.w);

  // Constant orthographic directional-light basis shared identically by every hillside tree in Cascade 1
  const sunDir = normalize(uSunDir);
  const safeUp = select(abs(sunDir.y).greaterThan(0.99), vec3(0.0, 0.0, -1.0), vec3(0.0, 1.0, 0.0));
  const sunRight = normalize(cross(safeUp, sunDir));
  const sunUp = cross(sunDir, sunRight);

  const sunBillPos = centerW
    .add(sunRight.mul(positionLocal.x.mul(scale)))
    .add(sunUp.mul(positionLocal.y.mul(scale).mul(aspectY)));

  // Never render into main color pass; skip narrow Cascade 0 frustum if ever visited by a near shadow light
  mat.positionNode = vec3(0.0, -9999.0, 0.0);
  if (mat.castShadowPositionNode !== undefined) {
    const projX = abs(cameraProjectionMatrix.mul(vec4(1.0, 0.0, 0.0, 0.0)).x);
    const isNearCascade = projX.greaterThan(float(0.015));
    mat.castShadowPositionNode = select(isNearCascade, vec3(0.0, -9999.0, 0.0), sunBillPos);
  }

  // Exact hemi-octahedral cell for `sunDir` rotated into the tree's local frame by `-yaw`
  const cy = cos(yaw);
  const sy = sin(yaw);
  const localSun = vec3(
    sunDir.x.mul(cy).sub(sunDir.z.mul(sy)),
    max(float(0.0), sunDir.y),
    sunDir.x.mul(sy).add(sunDir.z.mul(cy)),
  );
  const invL1 = float(1.0).div(max(float(1e-5), abs(localSun.x).add(localSun.y).add(abs(localSun.z))));
  const ox = localSun.x.mul(invL1);
  const oz = localSun.z.mul(invL1);
  const octU = clamp(ox.sub(oz).mul(0.5).add(0.5), 0.0, 0.9999);
  const octV = clamp(ox.add(oz).mul(0.5).add(0.5), 0.0, 0.9999);

  const gMax = float(gridN - 1);
  const nCx = clamp(floor(octU.mul(gMax).add(0.5)), 0.0, gMax);
  const nCy = clamp(floor(octV.mul(gMax).add(0.5)), 0.0, gMax);

  const localUV = uv();
  const invN = float(1.0 / gridN);
  const padUV = vec2(
    clamp(localUV.x, 0.008, 0.992),
    clamp(float(1.0).sub(localUV.y), 0.008, 0.992),
  );
  const vSunUv = varying(vec2(nCx, gMax.sub(nCy)).add(padUV).mul(invN), 'vOctSunUv');

  mat.colorNode = vec4(0.0, 0.0, 0.0, 1.0);
  mat.maskShadowNode = texture(albedoTex, vSunUv).a.greaterThan(float(0.36));
  return mat;
}

// Per-species Hero 3D Trunk (real scanned CC0 Poly Haven bark!) + Alpha-Cutout Leaf-Card Crown with SSS, gusting wind & 4-season foliage!
function createSpeciesHeroMaterials(T, TSL, speciesIndex, barkDiff, barkNrm, barkOrm, leafTex, leafNrmTex, uTime, uSnowCover, uSunDir, uWindStrength, uSeasonTint, uSeasonAutumn, cloudUniforms = null) {
  const {
    float, vec2, vec3, positionLocal, positionWorld, normalWorld, cameraPosition,
    uv, attribute, texture, luminance, sin, clamp, mix, smoothstep, dot, pow, normalize, length,
  } = TSL;
  const { fbm2, evalOrganicWind, evalCloudShadow } = createTslCommon(TSL);

  const trunkMat = new T.MeshStandardNodeMaterial();
  trunkMat.roughness = 0.92;
  trunkMat.metalness = 0.0;
  if (barkDiff) {
    trunkMat.colorNode = texture(barkDiff, uv()).rgb.mul(attribute('color', 'vec3'));
  } else {
    trunkMat.colorNode = attribute('color', 'vec3').mul(0.28);
  }
  if (barkNrm) {
    trunkMat.normalMap = barkNrm;
    trunkMat.normalScale = new T.Vector2(1.0, 1.0);
  }
  if (barkOrm) {
    trunkMat.roughnessNode = clamp(texture(barkOrm, uv()).g.mul(0.95).add(0.08), 0.65, 0.98);
  }

  const foliageMat = new T.MeshPhysicalNodeMaterial({
    roughness: 0.90,
    metalness: 0.0,
    specularIntensity: 0.06,
    side: T.DoubleSide,
    envMapIntensity: 0.20,
  });
  foliageMat.alphaTest = 0.34;

  // Subtle aperiodic travelling wind gusts + delicate localized tip rustle (ZERO fast rhythmic loop!)
  const heightFrac = clamp(positionLocal.y.sub(1.8).div(8.8), 0.0, 1.0);
  const hBend = heightFrac.mul(heightFrac);
  const heroWind = evalOrganicWind(vec2(positionWorld.x, positionWorld.z), uTime, uWindStrength, {
    baseAmp: 0.095,
    gustScale: 0.016,
    gustSpeed: 0.095,
    swayFreq: 0.33,
    flutterAmp: 0.014,
    flutterFreq: 1.75,
  });
  foliageMat.positionNode = positionLocal.add(vec3(
    heroWind.x.mul(hBend),
    heroWind.x.mul(0.08).mul(hBend),
    heroWind.y.mul(hBend),
  ));

  const leafSample = leafTex ? texture(leafTex, uv()) : TSL.vec4(0.20, 0.34, 0.12, 1.0);
  // Species-specific warm natural chlorophyll balance + world-space organic mottling + 4-season palette!
  const spTint = speciesIndex === 1
    ? vec3(0.76, 0.86, 0.56)
    : speciesIndex === 0
      ? vec3(0.90, 0.94, 0.66)
      : vec3(0.96, 0.96, 0.70);
  const isDeciduous = float(speciesIndex === 1 ? 0.0 : 1.0);
  const treeSeed = sin(positionWorld.x.mul(0.17).add(positionWorld.z.mul(0.23))).mul(0.5).add(0.5);
  const patchN = fbm2(vec2(positionWorld.x, positionWorld.z).mul(0.08).add(vec2(4.1, 9.3)));
  const autumnCol = speciesIndex === 2
    ? mix(vec3(1.22, 0.96, 0.24), vec3(1.30, 0.72, 0.16), treeSeed)
    : mix(vec3(0.98, 0.34, 0.12), vec3(1.24, 0.78, 0.18), treeSeed);
  const seasonMul = mix(uSeasonTint, autumnCol, uSeasonAutumn.mul(isDeciduous));
  const treeVar = mix(vec3(0.84, 0.92, 0.76), vec3(1.14, 1.04, 0.78), treeSeed.mul(0.6).add(patchN.mul(0.4)));
  // Deep volumetric canopy self-occlusion (dark shadowed inner boughs -> bright sunlit outer leaves!)
  const crownCenterY = speciesIndex === 0 ? 6.2 : speciesIndex === 1 ? 7.2 : 6.9;
  const crownRad = speciesIndex === 0 ? 4.4 : speciesIndex === 1 ? 3.2 : 3.4;
  const relCrown = vec3(positionLocal.x, positionLocal.y.sub(crownCenterY).mul(0.85), positionLocal.z);
  const radNorm = clamp(length(relCrown).div(crownRad), 0.0, 1.15);
  const hNorm = clamp(positionLocal.y.sub(crownCenterY - crownRad).div(crownRad * 2.1), 0.0, 1.0);
  const heroCrownAO = mix(float(0.28), float(1.18), smoothstep(0.08, 0.92, radNorm.mul(0.64).add(hNorm.mul(0.40))));
  const leafLuma = clamp(luminance(leafSample.rgb), 0.0, 1.0);
  const leafThinness = smoothstep(0.025, 0.24, leafLuma);
  const microRelief = float(0.78).add(smoothstep(0.04, 0.34, leafLuma).mul(0.44));
  const heroCloudShade = cloudUniforms
    ? evalCloudShadow(vec2(positionWorld.x, positionWorld.z), cloudUniforms.uCloudOffset, cloudUniforms.uSunDir, cloudUniforms.uCloudCover, cloudUniforms.uDaylight)
    : float(1.0);
  const baseLeafCol = leafSample.rgb.mul(vec3(1.03, 1.00, 0.80))
    .mul(attribute('color', 'vec3')).mul(spTint).mul(treeVar).mul(seasonMul).mul(heroCrownAO).mul(microRelief).mul(heroCloudShade);
  const snowMask = clamp(normalWorld.y.sub(0.20).mul(1.6), 0.0, 1.0).mul(uSnowCover);
  foliageMat.colorNode = mix(baseLeafCol, vec3(0.85, 0.90, 0.95), snowMask.mul(0.76));
  foliageMat.roughnessNode = mix(float(0.88), float(0.46), smoothstep(0.06, 0.34, leafLuma));

  // Mip-preserving distance-compensated alpha keeps distant 3D tree crowns lush & crisp!
  const camDist = length(positionWorld.sub(cameraPosition));
  foliageMat.opacityNode = clamp(leafSample.a.mul(float(1.0).add(clamp(camDist.mul(0.0042), 0.0, 0.32))), 0.0, 1.0);

  // Standard tangent-space PBR normal map preserves instanced world rotations cleanly!
  if (leafNrmTex) {
    foliageMat.normalMap = leafNrmTex;
    foliageMat.normalScale = new T.Vector2(0.62, 0.62);
  }

  // True Two-Sided Subsurface Translucency + Warm Canopy Bounce in emissiveNode (gated by real daylight!)
  const camToLeaf = normalize(positionWorld.sub(cameraPosition));
  const nW = normalize(normalWorld);
  const heroDayGate = cloudUniforms?.uDaylight ?? clamp(uSunDir.y.mul(3.2), 0.0, 1.0);
  const sunElev = clamp(uSunDir.y.mul(3.2), 0.0, 1.0).mul(heroDayGate);
  const backView = pow(max(float(1e-4), clamp(dot(camToLeaf, uSunDir), 0.0, 1.0)), 2.6);
  const backFace = clamp(dot(nW.negate(), uSunDir).mul(0.5).add(0.35), 0.0, 1.0);
  const transStrength = backView.mul(0.58).add(backFace.mul(0.16)).mul(sunElev).mul(leafThinness);
  const warmBounce = baseLeafCol.mul(vec3(0.14, 0.21, 0.18)).mul(sunElev);
  foliageMat.emissiveNode = baseLeafCol.mul(vec3(0.66, 0.88, 0.22)).mul(transStrength).add(warmBounce);

  return { trunkMat, foliageMat };
}

/**
 * Biome-Agnostic GTA 6 8-Strip Hemi-Octahedral Impostor Forest Builder.
 * Lets ANY map (Florida Cypress Swamp, Appalachian Oval, future biomes) bake its own 3D tree
 * species into normal-mapped 64-view Hemi-Octahedral atlases and render 1,500+ distant horizon
 * trees in 1 draw call per species (16 triangles/tree, zero flat X-cross cards!).
 */
export function createBiomeOctahedralImpostors(T, TSL, renderer, {
  name = 'BIOME_OCTAHEDRAL_IMPOSTORS',
  speciesSpecs = [],
  placements = [],
  uTime,
  uSnowCover,
  uSunDir,
  uTreeWind = TSL.vec4(0),
  cloudUniforms = null,
  gridN = OCT_GRID_N,
  atlasSize = OCT_ATLAS_SIZE,
  lodFadeSpan = 60.0,
  uLodRangeScale = null,
  uMainCameraPos = null,
  uHasMainCam = null,
  deferInitialBake = true,
} = {}) {
  const group = new T.Group();
  group.name = name;

  const uSeasonTint = TSL.uniform(new T.Color(1.0, 1.0, 1.0));
  const uSeasonAutumn = TSL.uniform(0.0);

  const ensureVertexColor = (geom, r = 1, g = 1, b = 1) => {
    const clone = geom.clone();
    if (!clone.attributes.color) {
      const cnt = clone.attributes.position.count;
      const col = new Float32Array(cnt * 3);
      for (let i = 0; i < cnt; i++) {
        col[i * 3] = r;
        col[i * 3 + 1] = g;
        col[i * 3 + 2] = b;
      }
      clone.setAttribute('color', new T.BufferAttribute(col, 3));
    }
    return clone;
  };

  const entries = [];
  for (let sp = 0; sp < speciesSpecs.length; sp++) {
    const spec = speciesSpecs[sp];
    const subset = placements.filter(p => p.species === sp);
    if (!subset.length) continue;

    const hasPrebaked = !!(spec.prebakedAlbedo && spec.prebakedNormal);
    let trunkGeom = null;
    let foliageGeom = null;
    let centerY = spec.prebakedMeta?.centerY ?? 6.5;
    let radius = spec.prebakedMeta?.radius ?? 8.5;
    if (!hasPrebaked) {
      trunkGeom = ensureVertexColor(spec.trunkGeom, 0.58, 0.52, 0.44);
      foliageGeom = ensureVertexColor(spec.foliageGeom, 0.78, 0.80, 0.74);
      trunkGeom.computeBoundingBox();
      foliageGeom.computeBoundingBox();
      const box = new T.Box3().copy(trunkGeom.boundingBox).union(foliageGeom.boundingBox);
      centerY = spec.prebakedMeta?.centerY ?? (0.5 * (box.min.y + box.max.y));
      const halfY = 0.5 * (box.max.y - box.min.y);
      const halfX = Math.max(Math.abs(box.min.x), Math.abs(box.max.x));
      const halfZ = Math.max(Math.abs(box.min.z), Math.abs(box.max.z));
      radius = spec.prebakedMeta?.radius ?? (Math.max(halfY, Math.hypot(halfX, halfZ)) * 1.06);
    }

    const proto = {
      speciesIndex: sp,
      evergreen: !!spec.evergreen,
      speciesName: spec.name || `species_${sp}`,
      trunkGeom,
      foliageGeom,
      centerY,
      radius,
      crownCenterY: spec.crownCenterY ?? centerY,
      crownRad: spec.crownRad ?? radius * 0.52,
      tintRgb: spec.tintRgb || [0.80, 0.92, 0.68],
    };

    const { geom: stripGeom, profile } = hasPrebaked
      ? (Array.isArray(spec.prebakedMeta?.strips)
        ? buildEightStripFromUvBounds(T, radius, spec.prebakedMeta.strips)
        : { geom: new T.PlaneGeometry(radius * 2.0, radius * 2.0, 1, 1), profile: { overdrawSavedPct: 0.0 } })
      : buildEightStripSilhouetteGeometry(T, proto, SILHOUETTE_STRIPS);
    const posArr = new Float32Array(subset.length * 4);
    const metaArr = new Float32Array(subset.length * 4);
    const lodMinArr = new Float32Array(subset.length);
    let hasLodTwins = false;

    for (let i = 0; i < subset.length; i++) {
      const tr = subset[i];
      const o = i * 4;
      const sc = tr.scale ?? 1.0;
      const aspectY = tr.aspectY ?? 1.0;
      posArr[o] = tr.x;
      const baseDrop = tr.lodMinDist > 0 ? 0.30 : (0.65 + (tr.slopeDrop || 0));
      posArr[o + 1] = (tr.zBase - baseDrop) + centerY * sc * aspectY;
      posArr[o + 2] = -tr.y;
      posArr[o + 3] = sc;

      metaArr[o] = tr.yaw ?? 0;
      metaArr[o + 1] = tr.tint ?? 0;
      metaArr[o + 2] = (i * 1.6180339) % (Math.PI * 2);
      metaArr[o + 3] = aspectY;
      const lm = Number(tr.lodMinDist) || 0.0;
      lodMinArr[i] = lm;
      if (lm > 0.5) hasLodTwins = true;
    }

    const posAttr = new T.InstancedBufferAttribute(posArr, 4);
    const metaAttr = new T.InstancedBufferAttribute(metaArr, 4);
    const lodMinAttr = hasLodTwins ? new T.InstancedBufferAttribute(lodMinArr, 1) : null;
    const atlas = hasPrebaked
      ? {
          albedoRT: { texture: spec.prebakedAlbedo },
          normalRT: { texture: spec.prebakedNormal },
          sssTex: spec.prebakedSss || null,
          gridN: spec.prebakedMeta?.gridN ?? gridN,
          atlasSize: spec.prebakedMeta?.atlasSize ?? atlasSize,
          rebake: null, // Offline Blender Cycles RTX OptiX pre-baked -> 0 ms runtime bake!
        }
      : bakeOctahedralAtlases(
          T, TSL, renderer, proto,
          spec.barkDiff || null,
          spec.leafDiff || null,
          spec.leafNrm || null,
          gridN,
          atlasSize,
          { deferInitialBake },
        );

    const impMat = createOctahedralImpostorMaterial(
      T, TSL,
      proto.speciesIndex,
      atlas.albedoRT.texture,
      atlas.normalRT.texture,
      posAttr,
      metaAttr,
      uTime,
      uSnowCover,
      uSunDir,
      uTreeWind,
      uSeasonTint,
      uSeasonAutumn,
      atlas.gridN,
      cloudUniforms,
      atlas.sssTex || null,
      proto.evergreen,
      lodMinAttr,
      lodFadeSpan,
      proto.radius,
      uLodRangeScale,
      uMainCameraPos,
      uHasMainCam,
    );
    impMat.envMapIntensity = 0.48;

    const impMesh = new T.InstancedMesh(stripGeom, impMat, subset.length);
    impMesh.name = `${name}_SP${sp}`;
    impMesh.frustumCulled = false;
    impMesh.castShadow = false;
    impMesh.receiveShadow = false;
    const idMat = new T.Matrix4();
    for (let i = 0; i < subset.length; i++) impMesh.setMatrixAt(i, idMat);
    impMesh.instanceMatrix.needsUpdate = true;
    group.add(impMesh);

    // Compact Cascade-1 orthographic shadow proxy containing ONLY eligible non-twin hillside trees inside |x|,|z| <= 165 m
    // (cuts Cascade-1 submitted instances by ~72% and eliminates perspective billboard skew & color-graph leakage!).
    const shadowSubset = hasPrebaked
      ? subset.filter(tr => !(Number(tr.lodMinDist) > 0.5) && Math.abs(tr.x) <= 165.0 && Math.abs(-tr.y) <= 165.0)
      : [];
    let shadowMesh = null;
    if (shadowSubset.length > 0) {
      const shPosArr = new Float32Array(shadowSubset.length * 4);
      const shMetaArr = new Float32Array(shadowSubset.length * 4);
      for (let i = 0; i < shadowSubset.length; i++) {
        const tr = shadowSubset[i];
        const o = i * 4;
        const sc = tr.scale ?? 1.0;
        const aspectY = tr.aspectY ?? 1.0;
        const baseDrop = 0.65 + (tr.slopeDrop || 0);
        shPosArr[o] = tr.x;
        shPosArr[o + 1] = (tr.zBase - baseDrop) + centerY * sc * aspectY;
        shPosArr[o + 2] = -tr.y;
        shPosArr[o + 3] = sc;
        shMetaArr[o] = tr.yaw ?? 0;
        shMetaArr[o + 1] = 0;
        shMetaArr[o + 2] = 0;
        shMetaArr[o + 3] = aspectY;
      }
      const shPosAttr = new T.InstancedBufferAttribute(shPosArr, 4);
      const shMetaAttr = new T.InstancedBufferAttribute(shMetaArr, 4);
      const shMat = createOctahedralShadowMaterial(T, TSL, atlas.albedoRT.texture, shPosAttr, shMetaAttr, uSunDir, atlas.gridN);
      shadowMesh = new T.InstancedMesh(stripGeom, shMat, shadowSubset.length);
      shadowMesh.name = `${name}_SP${sp}_SHADOW`;
      shadowMesh.frustumCulled = false;
      shadowMesh.castShadow = true;
      shadowMesh.receiveShadow = false;
      for (let i = 0; i < shadowSubset.length; i++) shadowMesh.setMatrixAt(i, idMat);
      shadowMesh.instanceMatrix.needsUpdate = true;
      group.add(shadowMesh);
    }

    entries.push({
      species: proto.speciesName,
      count: subset.length,
      overdrawSavedPct: Number(profile.overdrawSavedPct.toFixed(1)),
      atlas,
      mesh: impMesh,
      trunkGeom,
      foliageGeom,
    });
  }

  return {
    group,
    rebakeAll() {
      for (let i = 0; i < entries.length; i++) entries[i].atlas?.rebake?.();
    },
    async rebakeAllAsync(onSpeciesDone = null) {
      const yieldFrame = () => (typeof requestAnimationFrame === 'function'
        ? new Promise(r => requestAnimationFrame(r))
        : Promise.resolve());
      for (let i = 0; i < entries.length; i++) {
        entries[i].atlas?.rebake?.();
        onSpeciesDone?.(i + 1, entries.length);
        await yieldFrame();
      }
    },
    getStats() {
      return {
        speciesCount: entries.length,
        totalImpostors: entries.reduce((s, e) => s + e.count, 0),
        gridN,
        atlasSize: entries[0]?.atlas?.atlasSize ?? atlasSize,
        species: entries.map(e => ({ species: e.species, count: e.count, overdrawSavedPct: e.overdrawSavedPct })),
      };
    },
  };
}
