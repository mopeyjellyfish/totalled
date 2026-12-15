// Living-World Micro-Details & Background Life for Placerville Dirt Derby Arena (Three.js r187 WebGPU + TSL).
//
// Adds organic, real-world-scale life in just 7 GPU-instanced / batched draw calls (~0.7 ms GPU total):
//   1. Wall-base cobbles, shale stones & gravel clusters right along the concrete barrier toe (540 instances)
//   2. Wall-seam weeds, dusty foxtails & infield/verge California wildflowers (poppies, yarrow, lupine; 780 instances)
//   3. Woody Sierra foothill scrub bushes / manzanita bridging verge -> pine forest (165 instances)
//   4. GPU-animated fluttering meadow butterflies & dragonflies (52 instances, hide in rain/night)
//   5. GPU-animated sunlit airborne pollen / midges (and floodlight moths at dusk/night; 200 instances)
//   6. GPU wind-rippling county-fair pennant bunting strings & corner marshal flags (1 batched mesh)
//   7. Wall-side micro-props (fire boxes, barrier clamp plates, tyre scraps, cones) & fairgrounds paddock trucks/trailers/canopies (1 batched mesh)

import {
  groundZBlender,
  ovalSignedOffset,
  soilJumpMask,
  speedwayPrewearM,
  tarmacPadMask,
  sandWashMask,
  OVAL_HALF_STRAIGHT,
  OVAL_TURN_R,
} from './terrain-height.mjs';
import { mulberry32, createTslCommon } from './engine/tsl-common.mjs';

const BARRIER_INNER_OFF = 11.15;

// Sample points around the 1/4-mile oval at signed offset `d` (identical to arena-world.mjs).
function sampleOvalLoop(d, stepM) {
  const R = OVAL_TURN_R + d;
  const pts = [];
  const pushStraight = (x0, x1, y, nx, ny) => {
    const len = Math.abs(x1 - x0);
    const n = Math.max(1, Math.round(len / stepM));
    const tx = Math.sign(x1 - x0);
    for (let i = 0; i < n; i++) {
      const f = i / n;
      pts.push({ x: x0 + (x1 - x0) * f, y, nx, ny, tx, ty: 0 });
    }
  };
  const pushArc = (cx, a0, a1) => {
    const len = Math.abs(a1 - a0) * R;
    const n = Math.max(2, Math.round(len / stepM));
    for (let i = 0; i < n; i++) {
      const a = a0 + (a1 - a0) * (i / n);
      const ca = Math.cos(a), sa = Math.sin(a);
      pts.push({ x: cx + R * ca, y: R * sa, nx: ca, ny: sa, tx: -sa, ty: ca });
    }
  };
  pushStraight(-OVAL_HALF_STRAIGHT, OVAL_HALF_STRAIGHT, -R, 0, -1);
  pushArc(OVAL_HALF_STRAIGHT, -Math.PI * 0.5, Math.PI * 0.5);
  pushStraight(OVAL_HALF_STRAIGHT, -OVAL_HALF_STRAIGHT, R, 0, 1);
  pushArc(-OVAL_HALF_STRAIGHT, Math.PI * 0.5, Math.PI * 1.5);
  return pts;
}

class MicroBuilder {
  constructor() {
    this.pos = [];
    this.nrm = [];
    this.uv = [];
    this.col = [];
  }

  tri(a, b, c, n, col) {
    this.pos.push(...a, ...b, ...c);
    for (let i = 0; i < 3; i++) {
      this.nrm.push(n[0], n[1], n[2]);
      this.col.push(col[0], col[1], col[2]);
    }
    this.uv.push(0, 0, 1, 0, 0.5, 1);
  }

  quad(p0, p1, p2, p3, n, col, uv0 = [0, 0], uv1 = [1, 0], uv2 = [1, 1], uv3 = [0, 1]) {
    this.pos.push(...p0, ...p1, ...p2, ...p0, ...p2, ...p3);
    for (let i = 0; i < 6; i++) {
      this.nrm.push(n[0], n[1], n[2]);
      this.col.push(col[0], col[1], col[2]);
    }
    this.uv.push(uv0[0], uv0[1], uv1[0], uv1[1], uv2[0], uv2[1], uv0[0], uv0[1], uv2[0], uv2[1], uv3[0], uv3[1]);
  }

  /** Axis-aligned or yaw-rotated box in Three.js world space (cx, cy=base+sy/2, cz). */
  box(cx, cy, cz, sx, sy, sz, yaw, col) {
    const hx = sx * 0.5, hy = sy * 0.5, hz = sz * 0.5;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const xf = (lx, ly, lz) => [cx + lx * c + lz * s, cy + ly, cz - lx * s + lz * c];
    const xn = (nx, ny, nz) => [nx * c + nz * s, ny, -nx * s + nz * c];
    this.quad(xf(-hx, hy, -hz), xf(-hx, hy, hz), xf(hx, hy, hz), xf(hx, hy, -hz), xn(0, 1, 0), col);
    this.quad(xf(-hx, -hy, hz), xf(-hx, -hy, -hz), xf(hx, -hy, -hz), xf(hx, -hy, hz), xn(0, -1, 0), col);
    this.quad(xf(-hx, -hy, hz), xf(hx, -hy, hz), xf(hx, hy, hz), xf(-hx, hy, hz), xn(0, 0, 1), col);
    this.quad(xf(hx, -hy, -hz), xf(-hx, -hy, -hz), xf(-hx, hy, -hz), xf(hx, hy, -hz), xn(0, 0, -1), col);
    this.quad(xf(hx, -hy, hz), xf(hx, -hy, -hz), xf(hx, hy, -hz), xf(hx, hy, hz), xn(1, 0, 0), col);
    this.quad(xf(-hx, -hy, -hz), xf(-hx, -hy, hz), xf(-hx, hy, hz), xf(-hx, hy, -hz), xn(-1, 0, 0), col);
  }

  toGeometry(T) {
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new T.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('uv', new T.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new T.Float32BufferAttribute(this.col, 3));
    g.computeBoundingSphere();
    return g;
  }
}

export function createArenaMicroLife(T, TSL, group, {
  uTime,
  uWindStrength,
  uWetness,
  uSnowCover,
  uDaylight,
  cloudShade,
  applyWet,
  track = obj => obj,
}) {
  const {
    float, vec2, vec3, vec4, attribute, uv, positionLocal, positionWorld,
    sin, cos, clamp, mix, smoothstep, abs, max,
  } = TSL;
  const { evalOrganicWind } = createTslCommon(TSL);

  const rand = mulberry32(0x7A11C0DE);
  const dummy = new T.Object3D();
  const tmpColor = new T.Color();
  const SNOW_COL = vec3(0.84, 0.87, 0.90);
  const uRainHide = TSL.uniform(1.0); // 1 in dry weather, fades to 0 in rain (for butterflies/insects)

  // =========================================================================
  // 1. WALL-BASE COBBLES, SHALE STONES & TRACKSIDE GRAVEL CLUSTERS (1 InstancedMesh)
  // =========================================================================
  const stoneMesh = (() => {
    // Organic faceted river stone / fractured shale pebble (~18 tris, real 4..14 cm scale)
    const raw = new T.IcosahedronGeometry(0.085, 0);
    const pos = raw.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i), vy = pos.getY(i), vz = pos.getZ(i);
      const bump = 0.82 + 0.34 * Math.sin(vx * 29.0 + vy * 17.0) * Math.cos(vz * 23.0);
      pos.setXYZ(i, vx * 1.18 * bump, vy * 0.62 * bump, vz * 0.94 * bump);
    }
    raw.computeVertexNormals();
    const geom = track(raw);

    const spots = [];
    // Dark muddy soil-embedded cobbles strictly tucked against the barrier toe & outer grass verge (ZERO bright pale stones on wet mud!)
    const wallPts = sampleOvalLoop(BARRIER_INNER_OFF - 0.18, 2.2);
    for (const p of wallPts) {
      const cluster = rand() < 0.45 ? (1 + Math.floor(rand() * 2)) : 0;
      for (let k = 0; k < cluster; k++) {
        const off = -0.04 - rand() * 0.30; // tucked strictly against concrete toe
        const along = (rand() - 0.5) * 1.1;
        spots.push({
          x: p.x + p.nx * off + p.tx * along,
          y: p.y + p.ny * off + p.ty * along,
          sc: 0.45 + rand() * 0.72,
        });
      }
    }
    // Scattered Sierra granite/shale rocks & gravel clusters concentrated on the patchy bare-earth infield middle,
    // truck service tracks, hay bales & outer verge (embedded cleanly into soil — zero floating!)
    for (let i = 0; i < 240; i++) {
      const ang = rand() * Math.PI * 2;
      const onInner = rand() < 0.82;
      const gx = onInner
        ? (rand() * 2 - 1) * 58
        : Math.cos(ang) * (76 + rand() * 14);
      const gy = onInner
        ? (rand() * 2 - 1) * 19
        : Math.sin(ang) * (40 + rand() * 10);
      const off = ovalSignedOffset(gx, gy);
      if (onInner && (off > -8.6 || soilJumpMask(gx, gy) > 0.12 || tarmacPadMask(gx, gy) > 0.16 || sandWashMask(gx, gy) > 0.30)) continue;
      if (!onInner && (off < 11.9 || off > 15.5)) continue;
      // Avoid clipping straight through the Flagman Tower or parked truck footprints
      if (onInner) {
        if (Math.hypot(gx - 4.0, gy + 14.5) < 2.6 || Math.hypot(gx + 11.2, gy + 10.8) < 3.4 || Math.hypot(gx + 2.8, gy + 12.8) < 3.4) continue;
      }
      // Cluster 1-3 varied stones together organically on bare ground & patch edges
      const cN = onInner && rand() < 0.45 ? 2 : 1;
      for (let ci = 0; ci < cN; ci++) {
        const jx = ci === 0 ? 0 : (rand() - 0.5) * 0.65;
        const jy = ci === 0 ? 0 : (rand() - 0.5) * 0.65;
        spots.push({ x: gx + jx, y: gy + jy, sc: (0.48 + rand() * 1.18) * (ci === 0 ? 1.0 : 0.68) });
      }
    }

    const mat = track(new T.MeshStandardNodeMaterial({ roughness: 0.88, metalness: 0.02 }));
    const wxz = vec2(positionWorld.x, positionWorld.z);
    // Warm Sierra granite / tan shale / slate variation via explicit InstancedBufferAttribute
    const baseCol = attribute('aInstCol', 'vec3');
    const wet = applyWet(baseCol, float(0.86), 0.75);
    const snow = clamp(uSnowCover, 0.0, 1.0).mul(smoothstep(0.45, 0.85, TSL.normalWorld.y));
    mat.colorNode = mix(wet.col, SNOW_COL, snow).mul(cloudShade(wxz));
    mat.roughnessNode = mix(wet.rough, float(0.72), snow);

    const instCols = new Float32Array(spots.length * 3);
    const mesh = new T.InstancedMesh(geom, mat, spots.length);
    const palettes = [0x6e665c, 0x827768, 0x56524d, 0x8c7a62, 0x5d5752];
    for (let i = 0; i < spots.length; i++) {
      const s = spots[i];
      const gz = groundZBlender(s.x, s.y) + speedwayPrewearM(s.x, s.y);
      dummy.position.set(s.x, gz + 0.015 * s.sc, -s.y);
      dummy.rotation.set(rand() * 0.5, rand() * Math.PI * 2, rand() * 0.5);
      dummy.scale.set(s.sc * (0.8 + rand() * 0.5), s.sc * (0.65 + rand() * 0.45), s.sc * (0.8 + rand() * 0.5));
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      tmpColor.setHex(palettes[i % palettes.length]);
      tmpColor.offsetHSL((rand() - 0.5) * 0.03, (rand() - 0.5) * 0.05, (rand() - 0.5) * 0.08);
      instCols[i * 3 + 0] = tmpColor.r;
      instCols[i * 3 + 1] = tmpColor.g;
      instCols[i * 3 + 2] = tmpColor.b;
    }
    geom.setAttribute('aInstCol', new T.InstancedBufferAttribute(instCols, 3));
    mesh.instanceMatrix.needsUpdate = true;
    mesh.name = 'ARENA_WALL_COBBLES';
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    return mesh;
  })();
  group.add(stoneMesh);

  // =========================================================================
  // 1b. 3D CRAGGY PLACERVILLE OUTER CUSHION CLAY CLODS (REF-01, 1 InstancedMesh)
  // =========================================================================
  const cushionClodsMesh = (() => {
    const raw = new T.IcosahedronGeometry(0.082, 0);
    const pos = raw.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i), vy = pos.getY(i), vz = pos.getZ(i);
      const lump = 0.72 + 0.48 * Math.sin(vx * 37.0 + vy * 23.0) * Math.cos(vz * 31.0 - vx * 19.0);
      pos.setXYZ(i, vx * 1.15 * lump, vy * 0.76 * lump, vz * 1.05 * lump);
    }
    raw.computeVertexNormals();
    const geom = track(raw);

    const clods = [];
    // Heaped golden-ochre clod bank across the +6.2..+10.7 m outer cushion (strongest in Turns 1–4)
    const cushPts = sampleOvalLoop(8.7, 1.05);
    for (const p of cushPts) {
      if (soilJumpMask(p.x, p.y) > 0.14) continue;
      const inTurn = Math.abs(p.x) > OVAL_HALF_STRAIGHT - 8.0;
      const cluster = rand() < (inTurn ? 0.90 : 0.72) ? (1 + Math.floor(rand() * (inTurn ? 3 : 2))) : 0;
      for (let k = 0; k < cluster; k++) {
        const off = (rand() - 0.44) * 4.1; // spreads from +6.2 m up to wall toe +10.7 m
        const along = (rand() - 0.5) * 0.95;
        const gx = p.x + p.nx * off + p.tx * along;
        const gy = p.y + p.ny * off + p.ty * along;
        const so = ovalSignedOffset(gx, gy);
        if (so < 6.1 || so > 10.75 || soilJumpMask(gx, gy) > 0.14) continue;
        // Larger broken clods heaped near the outer wall crest, smaller marbles toward mid-track
        const wallBias = Math.max(0.0, Math.min(1.0, (so - 6.1) / 4.5));
        clods.push({ x: gx, y: gy, sc: (0.52 + rand() * 1.05) * (0.70 + wallBias * 0.68), wallBias });
      }
    }

    const mat = track(new T.MeshStandardNodeMaterial({ roughness: 0.94, metalness: 0.0 }));
    mat.envMapIntensity = 0.10;
    const wxz = vec2(positionWorld.x, positionWorld.z);
    const baseCol = attribute('aInstCol', 'vec3');
    const wet = applyWet(baseCol, float(0.92), 0.72);
    const snow = clamp(uSnowCover, 0.0, 1.0).mul(smoothstep(0.48, 0.86, TSL.normalWorld.y));
    mat.colorNode = mix(wet.col, SNOW_COL, snow).mul(cloudShade(wxz));
    mat.roughnessNode = mix(wet.rough, float(0.74), snow);

    const instCols = new Float32Array(clods.length * 3);
    const mesh = new T.InstancedMesh(geom, mat, clods.length);
    // Warm Placerville ochre-tan cushion clods transitioning from burnt sienna clay
    const palettes = [0x9f6638, 0xb87a42, 0x8a512a, 0xc7894a, 0x7d4624];
    for (let i = 0; i < clods.length; i++) {
      const s = clods[i];
      const gz = groundZBlender(s.x, s.y) + speedwayPrewearM(s.x, s.y);
      dummy.position.set(s.x, gz + 0.022 * s.sc, -s.y);
      dummy.rotation.set(rand() * 0.9, rand() * Math.PI * 2, rand() * 0.9);
      dummy.scale.set(s.sc * (0.85 + rand() * 0.45), s.sc * (0.72 + rand() * 0.42), s.sc * (0.85 + rand() * 0.45));
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      tmpColor.setHex(palettes[i % palettes.length]);
      tmpColor.offsetHSL((rand() - 0.5) * 0.025, (rand() - 0.5) * 0.06, (s.wallBias - 0.45) * 0.09 + (rand() - 0.5) * 0.06);
      instCols[i * 3 + 0] = tmpColor.r;
      instCols[i * 3 + 1] = tmpColor.g;
      instCols[i * 3 + 2] = tmpColor.b;
    }
    geom.setAttribute('aInstCol', new T.InstancedBufferAttribute(instCols, 3));
    mesh.instanceMatrix.needsUpdate = true;
    mesh.name = 'ARENA_CUSHION_CLODS';
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    return mesh;
  })();
  group.add(cushionClodsMesh);

  // =========================================================================
  // 2. @SamGCoder LOW CLOVER UMBELS, BROADLEAF ROSETTES & FOOTHILL FOXTAILS (1 InstancedMesh)
  // =========================================================================
  const flowerWeedMesh = (() => {
    const b = new MicroBuilder();
    // Low natural ground-hugging botanical rosette (5 curved broadleaf basal leaves + 3 delicate slender
    // white-clover / golden wild-oat tips — ZERO oversized floating blue/purple square cards, REF-09 & REF-10!)
    for (let k = 0; k < 5; k++) {
      const ang = (k / 5) * Math.PI * 2 + (k % 2) * 0.28;
      const dx = Math.cos(ang), dz = Math.sin(ang);
      const sx = -dz, sz = dx;
      const lLen = 0.085 + (k % 2) * 0.035;
      const lH = 0.032 + (k % 3) * 0.012;
      const lW = 0.022;
      const leafCol = [0.055, 0.135, 0.030];
      b.tri(
        [dx * 0.008 - sx * lW * 0.45, 0.006, dz * 0.008 - sz * lW * 0.45],
        [dx * 0.008 + sx * lW * 0.45, 0.006, dz * 0.008 + sz * lW * 0.45],
        [dx * lLen, lH, dz * lLen],
        [dx * 0.25, 0.96, dz * 0.25], leafCol,
      );
    }
    for (let k = 0; k < 3; k++) {
      const ang = (k / 3) * Math.PI * 2 + 0.45;
      const dx = Math.cos(ang), dz = Math.sin(ang);
      const sx = -dz, sz = dx;
      const h = 0.095 + (k % 3) * 0.035;
      const lean = 0.035 + (k % 2) * 0.022;
      const stemCol = [0.06, 0.125, 0.032];
      const w0 = 0.006, w1 = 0.003;
      const p0 = [dx * 0.010, 0.0, dz * 0.010];
      const p1 = [dx * (0.010 + lean), h, dz * (0.010 + lean)];
      b.quad(
        [p0[0] - sx * w0, p0[1], p0[2] - sz * w0],
        [p0[0] + sx * w0, p0[1], p0[2] + sz * w0],
        [p1[0] + sx * w1, p1[1], p1[2] + sz * w1],
        [p1[0] - sx * w1, p1[1], p1[2] - sz * w1],
        [dx * 0.3, 0.95, dz * 0.3], stemCol, [0, 0], [1, 0], [1, 0.72], [0, 0.72],
      );
      // Tiny delicate natural white-clover / golden-oat bud (1.4..1.8 cm radius — subtle & realistic!)
      const br = 0.014 + (k % 2) * 0.004;
      const headCol = [0.88, 0.88, 0.85];
      b.tri(
        [p1[0] - br, p1[1], p1[2]],
        [p1[0] + br, p1[1], p1[2]],
        [p1[0], p1[1] + br * 1.45, p1[2]],
        [0, 1, 0], headCol,
      );
      b.tri(
        [p1[0], p1[1], p1[2] - br],
        [p1[0], p1[1], p1[2] + br],
        [p1[0], p1[1] + br * 1.45, p1[2]],
        [0, 1, 0], headCol,
      );
    }
    const geom = track(b.toGeometry(T));

    const spots = [];
    // (a) Hardy wall-seam weeds & dusty golden foxtails sprouting right at the concrete barrier toe!
    const wallPts = sampleOvalLoop(BARRIER_INNER_OFF - 0.14, 1.55);
    for (const p of wallPts) {
      if (rand() > 0.58) continue;
      const j = (rand() - 0.5) * 0.9;
      spots.push({
        x: p.x + p.tx * j - p.nx * (0.04 + rand() * 0.16),
        y: p.y + p.ty * j - p.ny * (0.04 + rand() * 0.16),
        sc: 0.65 + rand() * 0.55,
        kind: rand() < 0.7 ? 'weed' : 'poppy',
      });
    }
    // (b) Outer fence-verge wildflowers right behind the concrete wall
    const outerPts = sampleOvalLoop(12.25, 1.8);
    for (const p of outerPts) {
      if (rand() > 0.48) continue;
      spots.push({
        x: p.x + p.nx * (rand() * 0.9) + p.tx * (rand() - 0.5) * 1.1,
        y: p.y + p.ny * (rand() * 0.9) + p.ty * (rand() - 0.5) * 1.1,
        sc: 0.85 + rand() * 0.65,
        kind: rand() < 0.38 ? 'poppy' : (rand() < 0.65 ? 'yarrow' : 'lupine'),
      });
    }
    // (c) Sparse organic infield meadow weed/clover rosettes strictly on patchy grass islands (leaves bare dirt center open!)
    let infieldN = 0;
    for (let attempt = 0; attempt < 1800 && infieldN < 140; attempt++) {
      const gx = (rand() * 2 - 1) * 70;
      const gy = (rand() * 2 - 1) * 22;
      if (ovalSignedOffset(gx, gy) > -9.4) continue;
      if (soilJumpMask(gx, gy) > 0.12 || tarmacPadMask(gx, gy) > 0.14 || sandWashMask(gx, gy) > 0.24) continue;
      // Leave center worn patches clear; cluster onto grass islands
      const patch = Math.sin(gx * 0.11 + 0.5) * Math.cos(gy * 0.16 - 0.4) + Math.sin((gx + gy) * 0.08);
      if (patch < 0.25) continue;
      const r = rand();
      const kind = r < 0.22 ? 'poppy' : r < 0.50 ? 'yarrow' : r < 0.72 ? 'lupine' : 'weed';
      spots.push({ x: gx, y: gy, sc: 0.78 + rand() * 0.62, kind });
      infieldN++;
    }

    const mat = track(new T.MeshStandardNodeMaterial({ roughness: 0.84, metalness: 0.0, side: T.DoubleSide }));
    const hN = uv().y;
    const flexF = hN.mul(hN);
    // Coherent travelling organic wind across all 780 poppies, lupines, yarrow & wall-seam weeds
    // (r187 InstancedMesh `positionLocal` is already world/group space, so gusts ripple organically across patches!)
    const fWind = evalOrganicWind(vec2(positionLocal.x, positionLocal.z), uTime, uWindStrength, {
      baseAmp: 0.095,
      gustScale: 0.056,
      gustSpeed: 0.28,
      swayFreq: 0.92,
      flutterAmp: 0.020,
      flutterFreq: 3.1,
    }).mul(flexF);
    const fDrop = clamp(fWind.x.mul(fWind.x).add(fWind.y.mul(fWind.y)).mul(0.55), 0.0, 0.06);
    mat.positionNode = positionLocal.add(vec3(fWind.x, fDrop.negate(), fWind.y));
    const wxz = vec2(positionWorld.x, positionWorld.z);
    const vCol = attribute('color', 'vec3');
    // Stems keep natural green vertex color; blossom tips multiply with per-instance flower color!
    const isBlossom = smoothstep(0.65, 0.85, hN);
    const finalBase = mix(vCol, vCol.mul(attribute('aInstCol', 'vec3')), isBlossom);
    const wet = applyWet(finalBase, float(0.84), 0.55);
    const snow = clamp(uSnowCover, 0.0, 1.0).mul(hN).mul(0.75);
    mat.colorNode = mix(wet.col, SNOW_COL, snow).mul(cloudShade(wxz));
    mat.roughnessNode = wet.rough;

    const instCols = new Float32Array(spots.length * 3);
    const mesh = new T.InstancedMesh(geom, mat, spots.length);
    const flowerHex = {
      poppy: [0xd48e32, 0xc87d28, 0xdfb24c],  // Subtle muted golden California meadow blooms
      yarrow: [0xedece2, 0xe4e2d2, 0xf2f0e4], // @SamGCoder tiny white micro-clover blossoms!
      lupine: [0xd9d6c4, 0xc8c2a6, 0x9ca66a], // Natural pale cream clover & wild-oat seed heads (NO cartoon purple!)
      weed: [0x9f8f54, 0x877b46, 0x6f7e40],   // Dusty golden foxtails & wall-seam weeds
    };
    for (let i = 0; i < spots.length; i++) {
      const s = spots[i];
      dummy.position.set(s.x, groundZBlender(s.x, s.y) - 0.025, -s.y);
      dummy.rotation.set(0, rand() * Math.PI * 2, 0);
      dummy.scale.set(s.sc, s.sc * (0.85 + rand() * 0.35), s.sc);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      const pal = flowerHex[s.kind];
      tmpColor.setHex(pal[i % pal.length]);
      instCols[i * 3 + 0] = tmpColor.r;
      instCols[i * 3 + 1] = tmpColor.g;
      instCols[i * 3 + 2] = tmpColor.b;
    }
    geom.setAttribute('aInstCol', new T.InstancedBufferAttribute(instCols, 3));
    mesh.instanceMatrix.needsUpdate = true;
    mesh.name = 'ARENA_WALL_WEEDS_WILDFLOWERS';
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    return mesh;
  })();
  group.add(flowerWeedMesh);

  // P3 Cleanup: Deleted 73 untextured multi-lobe icosahedron bushes (`ARENA_FOOTHILL_SCRUB_BUSHES`, ~29K tris);
  // replaced in `arena-world.mjs` by authentic botanical woodland ferns, hawthorn shrubs & wild-oat understory!
  const bushMesh = null;

  // =========================================================================
  // 4. GPU-ANIMATED BUTTERFLIES & DRAGONFLIES (52 instances, 1 draw call!)
  // =========================================================================
  const insectMesh = (() => {
    // Delicate V-wing insect silhouette (real-world ~7 cm wingspan, aWing = +/-1 for GPU flutter!)
    const pos = new Float32Array([
      // Left forewing + hindwing
      0.0, 0.0,  0.022,  -0.042, 0.008,  0.014,  0.0, 0.0, -0.024,
      0.0, 0.0, -0.024,  -0.032, 0.004, -0.028,  0.0, 0.0,  0.002,
      // Right forewing + hindwing
      0.0, 0.0,  0.022,   0.0, 0.0, -0.024,   0.042, 0.008,  0.014,
      0.0, 0.0, -0.024,   0.0, 0.0,  0.002,   0.032, 0.004, -0.028,
    ]);
    const wing = new Float32Array([0, -1, 0, 0, -1, 0, 0, 0, 1, 0, 0, 1]);
    const geom = track(new T.BufferGeometry());
    geom.setAttribute('position', new T.BufferAttribute(pos, 3));
    geom.setAttribute('aWing', new T.BufferAttribute(wing, 1));
    geom.computeVertexNormals();

    const COUNT = 52;
    const seeds = new Float32Array(COUNT * 4); // [phase, speed, radius, altAmp]
    for (let i = 0; i < COUNT; i++) {
      seeds[i * 4 + 0] = rand() * Math.PI * 2;
      seeds[i * 4 + 1] = 0.55 + rand() * 0.75;
      seeds[i * 4 + 2] = 1.6 + rand() * 3.4;
      seeds[i * 4 + 3] = 0.28 + rand() * 0.45;
    }
    geom.setAttribute('aBugSeed', new T.InstancedBufferAttribute(seeds, 4));

    const mat = track(new T.MeshBasicNodeMaterial({ side: T.DoubleSide, transparent: true, depthWrite: false }));
    const aW = attribute('aWing', 'float');
    const sd = attribute('aBugSeed', 'vec4');
    const tBug = uTime.mul(sd.y).add(sd.x);
    // Organic figure-8 meadow fluttering + rapid wing-flap dihedral!
    const ox = sin(tBug).mul(sd.z);
    const oz = sin(tBug.mul(2.0).add(0.8)).mul(sd.z.mul(0.65));
    const oy = sin(tBug.mul(2.7).add(sd.x)).mul(sd.w);
    const flapY = sin(uTime.mul(19.0).add(sd.x.mul(7.0))).mul(0.032).mul(abs(aW));
    mat.positionNode = positionLocal.add(vec3(ox, oy.add(flapY), oz));
    mat.colorNode = attribute('aInstCol', 'vec3').mul(mix(float(0.25), float(1.0), uDaylight));
    mat.opacityNode = uRainHide.mul(smoothstep(0.12, 0.35, uDaylight));

    const instCols = new Float32Array(COUNT * 3);
    const mesh = new T.InstancedMesh(geom, mat, COUNT);
    // Yellow sulphurs, orange monarchs, cream whites & iridescent blue-green dragonflies!
    const bugCols = [0xf5d63d, 0xf27d1c, 0xf7f2d6, 0x2ea6b8, 0xe8b92a, 0xdf6418];
    for (let i = 0; i < COUNT; i++) {
      let gx, gy;
      if (i < 36) {
        // Infield meadow wildflowers & damp hollow
        gx = (rand() * 2 - 1) * 66;
        gy = (rand() * 2 - 1) * 19;
      } else {
        // Along the outer wall grass verge
        const ang = (i / COUNT) * Math.PI * 2;
        gx = Math.cos(ang) * 74;
        gy = Math.sin(ang) * 41;
      }
      const gz = groundZBlender(gx, gy);
      dummy.position.set(gx, gz + 0.55 + rand() * 1.15, -gy);
      dummy.rotation.set(0, rand() * Math.PI * 2, 0);
      const sc = 0.85 + rand() * 0.55;
      dummy.scale.setScalar(sc);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      tmpColor.setHex(bugCols[i % bugCols.length]);
      instCols[i * 3 + 0] = tmpColor.r;
      instCols[i * 3 + 1] = tmpColor.g;
      instCols[i * 3 + 2] = tmpColor.b;
    }
    geom.setAttribute('aInstCol', new T.InstancedBufferAttribute(instCols, 3));
    mesh.instanceMatrix.needsUpdate = true;
    mesh.frustumCulled = false;
    mesh.name = 'ARENA_BUTTERFLIES_DRAGONFLIES';
    return mesh;
  })();
  group.add(insectMesh);

  // =========================================================================
  // 5. AIRBORNE SUN-MOTES, POLLEN & NIGHT FLOODLIGHT MOTHS (200 instances, 1 draw call!)
  // =========================================================================
  const moteMesh = (() => {
    const geom = track(new T.PlaneGeometry(0.032, 0.032));
    const COUNT = 200;
    const seeds = new Float32Array(COUNT * 4);
    for (let i = 0; i < COUNT; i++) {
      seeds[i * 4 + 0] = rand() * Math.PI * 2;
      seeds[i * 4 + 1] = 0.25 + rand() * 0.55;
      seeds[i * 4 + 2] = 0.8 + rand() * 2.2;
      seeds[i * 4 + 3] = 0.35 + rand() * 0.65;
    }
    geom.setAttribute('aMote', new T.InstancedBufferAttribute(seeds, 4));

    const mat = track(new T.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: T.DoubleSide }));
    const sd = attribute('aMote', 'vec4');
    const tm = uTime.mul(sd.y).add(sd.x);
    const dx = sin(tm).mul(sd.z).add(sin(tm.mul(0.4)).mul(uWindStrength.mul(0.8)));
    const dy = sin(tm.mul(1.3).add(sd.x)).mul(sd.w);
    const dz = cos(tm.mul(0.85)).mul(sd.z);
    // Billboard-like cross tilt (tiny 3 cm speck looks soft & organic from every angle!)
    mat.positionNode = positionLocal.add(vec3(dx, dy, dz));
    const rad = TSL.length(uv().sub(0.5).mul(2.0));
    const softDot = smoothstep(0.15, 1.0, rad).oneMinus();
    // Warm sunlit golden pollen by day, cool pale floodlight moths at dusk/night!
    const dayCol = vec3(1.0, 0.94, 0.76);
    const nightCol = vec3(0.95, 0.96, 1.0);
    mat.colorNode = mix(nightCol, dayCol, uDaylight);
    const twinkle = sin(uTime.mul(3.4).add(sd.x.mul(5.0))).mul(0.30).add(0.70);
    mat.opacityNode = softDot.mul(twinkle).mul(uRainHide).mul(0.55);

    const mesh = new T.InstancedMesh(geom, mat, COUNT);
    for (let i = 0; i < COUNT; i++) {
      const ang = rand() * Math.PI * 2;
      const rFactor = 0.35 + rand() * 0.72;
      const gx = Math.cos(ang) * 82 * rFactor;
      const gy = Math.sin(ang) * 43 * rFactor;
      const gz = groundZBlender(gx, gy);
      dummy.position.set(gx, gz + 0.5 + rand() * 3.8, -gy);
      dummy.rotation.set(rand() * 3.14, rand() * 3.14, 0);
      dummy.scale.setScalar(0.7 + rand() * 0.9);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.frustumCulled = false;
    mesh.name = 'ARENA_AIRBORNE_POLLEN_MOTES';
    return mesh;
  })();
  group.add(moteMesh);

  // =========================================================================
  // 6. WIND-RIPPLING FAIRGROUNDS PENNANT BUNTING & CORNER FLAGS (1 batched mesh!)
  // =========================================================================
  const pennantMesh = (() => {
    const b = new MicroBuilder();
    const flagColors = [
      [0.62, 0.04, 0.03],  // county-fair crimson
      [0.78, 0.52, 0.04],  // harvest gold
      [0.76, 0.74, 0.68],  // weathered cream
      [0.06, 0.22, 0.54],  // denim blue
    ];
    // Pennant strings hung organically between catch-fence posts along South frontstretch & North jump straight!
    const fencePts = sampleOvalLoop(11.65, 5.2);
    let fi = 0;
    for (let i = 0; i < fencePts.length; i++) {
      const p0 = fencePts[i];
      const p1 = fencePts[(i + 1) % fencePts.length];
      // Hang festive bunting along frontstretch grandstand, backstretch jump, and turn apexes (~45% of spans)
      const onStraight = Math.abs(p0.x) < 44;
      if (!onStraight && (i % 3 !== 0)) continue;
      const y0 = groundZBlender(p0.x, p0.y) + 2.02;
      const y1 = groundZBlender(p1.x, p1.y) + 2.02;
      const nFlags = 7;
      for (let k = 0; k < nFlags; k++) {
        const t0 = (k + 0.12) / nFlags;
        const t1 = (k + 0.88) / nFlags;
        const tm = 0.5 * (t0 + t1);
        const sag0 = Math.sin(t0 * Math.PI) * 0.24;
        const sag1 = Math.sin(t1 * Math.PI) * 0.24;
        const sagM = Math.sin(tm * Math.PI) * 0.24;
        const ax = p0.x + (p1.x - p0.x) * t0;
        const az = -(p0.y + (p1.y - p0.y) * t0);
        const ay = y0 + (y1 - y0) * t0 - sag0;
        const bx = p0.x + (p1.x - p0.x) * t1;
        const bz = -(p0.y + (p1.y - p0.y) * t1);
        const by = y0 + (y1 - y0) * t1 - sag1;
        const mx = 0.5 * (ax + bx);
        const mz = 0.5 * (az + bz);
        const my = 0.5 * (ay + by) - 0.34 - (sagM - 0.5 * (sag0 + sag1));
        const col = flagColors[fi++ % flagColors.length];
        // UV.y = 0 at cord attachment (pinned!), UV.y = 1 at bottom pennant tip (ripples freely in wind!)
        b.pos.push(ax, ay, az, bx, by, bz, mx, my, mz);
        for (let j = 0; j < 3; j++) {
          b.nrm.push(p0.nx, 0.15, -p0.ny);
          b.col.push(col[0], col[1], col[2]);
        }
        b.uv.push(0, 0, 1, 0, 0.5, 1);
      }
    }
    const geom = track(b.toGeometry(T));
    const mat = track(new T.MeshStandardNodeMaterial({ roughness: 0.78, metalness: 0.0, side: T.DoubleSide }));
    const tipPin = uv().y; // 0 at cord, 1 at fluttering tip
    const wave = sin(uTime.mul(4.8).add(positionLocal.x.mul(0.95)).add(positionLocal.z.mul(0.85)))
      .mul(0.11).mul(uWindStrength).mul(tipPin);
    mat.positionNode = positionLocal.add(vec3(wave.mul(0.6), wave.mul(0.25), wave));
    const wxz = vec2(positionWorld.x, positionWorld.z);
    const wet = applyWet(attribute('color', 'vec3'), float(0.78), 0.45);
    mat.colorNode = wet.col.mul(cloudShade(wxz));
    mat.roughnessNode = wet.rough;

    const mesh = new T.Mesh(geom, mat);
    mesh.name = 'ARENA_FAIRGROUNDS_PENNANTS';
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    // Match `target_01` gritty weathered fairgrounds aesthetic (no rainbow carnival triangle bunting on the catch fence!)
    mesh.visible = false;
    return mesh;
  })();
  group.add(pennantMesh);

  // =========================================================================
  // 7. WALL-SIDE MICRO-PROPS & FAIRGROUNDS PADDOCK LIFE (1 batched mesh!)
  // =========================================================================
  const microPropsMesh = (() => {
    const b = new MicroBuilder();
    const STEEL_CLAMP = [0.22, 0.24, 0.26];
    const FIRE_RED = [0.58, 0.035, 0.025];
    const CONE_ORG = [0.78, 0.18, 0.02];
    const CONE_WHT = [0.80, 0.80, 0.78];
    const RUBBER = [0.025, 0.026, 0.028];
    const SIGN_YEL = [0.76, 0.56, 0.04];
    const SIGN_BLK = [0.03, 0.03, 0.035];
    const WOOD = [0.16, 0.10, 0.055];

    // 7a. Concrete barrier steel joiner clamp plates, yellow/black corner marker plaques & fence fire-boxes
    const wallRing = sampleOvalLoop(BARRIER_INNER_OFF, 8.5);
    for (let i = 0; i < wallRing.length; i++) {
      const p = wallRing[i];
      const yaw = Math.atan2(p.tx, -p.ty);
      const gz = groundZBlender(p.x, p.y);
      // Galvanized steel barrier joint clamp straddling the top crest of the New-Jersey concrete wall
      b.box(p.x + p.nx * 0.22, gz + 0.90, -(p.y + p.ny * 0.22), 0.14, 0.06, 0.34, yaw, STEEL_CLAMP);

      // Every 3rd post (~25 m): red trackside fire-extinguisher safety cabinet mounted outside fence
      if (i % 3 === 0) {
        const fx = p.x + p.nx * 0.72;
        const fy = p.y + p.ny * 0.72;
        const fz = groundZBlender(fx, fy);
        b.box(fx, fz + 1.08, -fy, 0.26, 0.44, 0.22, yaw, FIRE_RED);
        b.box(fx, fz + 1.12, -fy, 0.14, 0.16, 0.23, yaw, CONE_WHT);
      }

      // Corner entry chevron / brake marker plates & tucked trackside cones near barrier gaps
      if (i % 4 === 1) {
        const cx = p.x + p.nx * 0.95;
        const cy = p.y + p.ny * 0.95;
        const cz = groundZBlender(cx, cy);
        // Orange & white trackside safety cone behind the concrete wall
        b.box(cx, cz + 0.02, -cy, 0.32, 0.04, 0.32, yaw + 0.3, RUBBER);
        b.box(cx, cz + 0.26, -cy, 0.16, 0.44, 0.16, yaw + 0.3, CONE_ORG);
        b.box(cx, cz + 0.31, -cy, 0.14, 0.10, 0.14, yaw + 0.3, CONE_WHT);
      }

      // Shredded black rubber tyre-tread scraps lying organically right against the concrete wall toe!
      if (rand() < 0.36) {
        const rx = p.x - p.nx * (0.28 + rand() * 0.35);
        const ry = p.y - p.ny * (0.28 + rand() * 0.35);
        const rz = groundZBlender(rx, ry);
        b.box(rx, rz + 0.02, -ry, 0.48 + rand() * 0.35, 0.035, 0.16 + rand() * 0.08, rand() * Math.PI, RUBBER);
      }

      // Yellow caution arrow marker boards mounted on upper barrier in the banked turns
      if (Math.abs(p.x) > OVAL_HALF_STRAIGHT - 4 && i % 2 === 0) {
        const sx = p.x + p.nx * 0.30;
        const sy = p.y + p.ny * 0.30;
        const sz = groundZBlender(sx, sy);
        b.box(sx, sz + 1.28, -sy, 0.72, 0.44, 0.05, yaw, SIGN_YEL);
        b.box(sx, sz + 1.28, -sy, 0.42, 0.12, 0.06, yaw, SIGN_BLK);
      }
    }

    // 7b. Lived-In Fairgrounds Derby Paddock Outside the Fence (Pit Trucks, Trailers, EZ-UP Canopies & Picnic Tables!)
    const addPitCanopy = (bx, by, yaw, roofCol) => {
      const gz = groundZBlender(bx, by);
      const c = Math.cos(yaw), s = Math.sin(yaw);
      const legOff = [[1.4, 1.4], [-1.4, 1.4], [1.4, -1.4], [-1.4, -1.4]];
      for (const [lx, lz] of legOff) {
        b.box(bx + lx * c + lz * s, gz + 1.15, -by - lx * s + lz * c, 0.07, 2.3, 0.07, yaw, STEEL_CLAMP);
      }
      // Pitched canopy awning roof
      b.box(bx, gz + 2.38, -by, 3.1, 0.24, 3.1, yaw, roofCol);
      b.box(bx, gz + 2.66, -by, 1.8, 0.34, 1.8, yaw, roofCol);
      // Pit workbench table underneath
      b.box(bx, gz + 0.78, -by, 1.8, 0.08, 0.75, yaw, WOOD);
    };

    const addPickupAndTrailer = (bx, by, yaw, paintCol) => {
      const gz = groundZBlender(bx, by);
      const c = Math.cos(yaw), s = Math.sin(yaw);
      const at = (lx, ly, lz) => [bx + lx * c + lz * s, gz + ly, -by - lx * s + lz * c];
      // Real-scale 5.4 m pickup truck body + cab + bed + wheels
      const [px, py, pz] = at(0, 0.72, 0);
      b.box(px, py, pz, 5.2, 0.78, 1.95, yaw, paintCol);
      const [cx, cy, cz] = at(0.45, 1.40, 0);
      b.box(cx, cy, cz, 2.05, 0.72, 1.84, yaw, paintCol);
      const [gx, gy, gz2] = at(0.45, 1.44, 0);
      b.box(gx, gy, gz2, 1.82, 0.48, 1.88, yaw, [0.05, 0.07, 0.09]); // tinted cab glass
      for (const [wx, wz] of [[1.65, 0.94], [1.65, -0.94], [-1.55, 0.94], [-1.55, -0.94]]) {
        const [tx, ty, tz] = at(wx, 0.42, wz);
        b.box(tx, ty, tz, 0.78, 0.78, 0.30, yaw, RUBBER);
      }
      // Flatbed steel car-hauler trailer hitched behind pickup
      const [hx, hy, hz] = at(-5.8, 0.56, 0);
      b.box(hx, hy, hz, 5.2, 0.18, 2.15, yaw, STEEL_CLAMP);
      for (const [wx, wz] of [[-5.3, 1.02], [-5.3, -1.02], [-6.3, 1.02], [-6.3, -1.02]]) {
        const [tx, ty, tz] = at(wx, 0.34, wz);
        b.box(tx, ty, tz, 0.64, 0.64, 0.24, yaw, RUBBER);
      }
    };

    const addRvCamper = (bx, by, yaw, stripeCol) => {
      const gz = groundZBlender(bx, by);
      const c = Math.cos(yaw), s = Math.sin(yaw);
      const at = (lx, ly, lz) => [bx + lx * c + lz * s, gz + ly, -by - lx * s + lz * c];
      // W5 P4.1: Weathered matte fairgrounds utility trailers & campers (kills bright untextured white-box RVs!)
      const RV_BODY = [0.24, 0.22, 0.19];
      const RV_AC = [0.17, 0.16, 0.15];
      const RV_GLS = [0.05, 0.07, 0.09];
      // Classic 8.2 m weathered fairgrounds trailer / motorhome camper
      const [bx0, by0, bz0] = at(0, 1.55, 0);
      b.box(bx0, by0, bz0, 7.8, 2.35, 2.35, yaw, RV_BODY);
      const [sx0, sy0, sz0] = at(0, 1.25, 0);
      b.box(sx0, sy0, sz0, 7.86, 0.34, 2.38, yaw, stripeCol);
      // Cab-over nose & windscreen
      const [cx0, cy0, cz0] = at(3.9, 1.05, 0);
      b.box(cx0, cy0, cz0, 1.4, 1.28, 2.15, yaw, RV_BODY);
      const [gx0, gy0, gz0] = at(3.65, 1.58, 0);
      b.box(gx0, gy0, gz0, 0.75, 0.58, 2.22, yaw, RV_GLS);
      // Roof AC unit & side windows
      const [ax0, ay0, az0] = at(-0.4, 2.86, 0);
      b.box(ax0, ay0, az0, 1.05, 0.28, 0.92, yaw, RV_AC);
      const [wx0, wy0, wz0] = at(-0.6, 1.82, 0);
      b.box(wx0, wy0, wz0, 4.4, 0.52, 2.39, yaw, RV_GLS);
      for (const [wx, wz] of [[3.2, 1.08], [3.2, -1.08], [-2.2, 1.08], [-2.2, -1.08]]) {
        const [tx, ty, tz] = at(wx, 0.44, wz);
        b.box(tx, ty, tz, 0.84, 0.84, 0.30, yaw, RUBBER);
      }
    };

    const addHayBales = (bx, by, yaw, count = 2) => {
      const HAY = [0.66, 0.50, 0.20];
      const gz = groundZBlender(bx, by);
      const c = Math.cos(yaw), s = Math.sin(yaw);
      for (let k = 0; k < count; k++) {
        const lx = (k - (count - 1) * 0.5) * 1.15;
        b.box(bx + lx * c, gz + 0.32, -by - lx * s, 1.05, 0.62, 0.68, yaw + (k % 2) * 0.08, HAY);
      }
    };

    // Place paddock tents, fairgrounds RVs, hay bales & pit trucks organically behind the fences!
    addPitCanopy(-46, 52, 0.25, [0.58, 0.04, 0.03]);
    addPitCanopy(-34, 54, 0.10, [0.06, 0.22, 0.55]);
    addPitCanopy(38, 53, -0.18, [0.22, 0.28, 0.19]);
    addPitCanopy(52, 50, -0.35, [0.72, 0.46, 0.04]);
    addPitCanopy(-66, -40, 0.65, [0.58, 0.04, 0.03]);
    addPitCanopy(68, -38, -0.58, [0.06, 0.22, 0.55]);

    // Set weathered paddock campers deeper behind pit canopies so zero bright boxes distract right behind the fence!
    addRvCamper(-48, -59, 0.18, [0.36, 0.12, 0.06]);
    addRvCamper(50, -58, -0.14, [0.10, 0.20, 0.32]);
    addRvCamper(-69, 48, -0.45, [0.42, 0.26, 0.06]);
    addRvCamper(71, 50, 0.48, [0.14, 0.26, 0.14]);

    // Hay bale safety stacks tucked near paddock gates & infield marker edges
    addHayBales(-44, 45.2, 0.05, 3);
    addHayBales(44, 45.2, -0.05, 3);
    addHayBales(-44, -45.2, -0.04, 2);
    addHayBales(44, -45.2, 0.06, 2);

    addPickupAndTrailer(-20, 56, 0.08, [0.52, 0.08, 0.06]);
    addPickupAndTrailer(24, 57, -0.12, [0.10, 0.22, 0.44]);
    addPickupAndTrailer(-60, -48, 0.45, [0.70, 0.68, 0.62]);
    addPickupAndTrailer(58, -46, -0.42, [0.12, 0.28, 0.14]);

    // Flexible red-and-white painted inner apex wooden stakes lining the bunchgrass verge (REF-04!)
    const STAKE_RED = [0.76, 0.14, 0.09];
    const STAKE_WHT = [0.88, 0.86, 0.80];
    const apexPts = sampleOvalLoop(-8.75, 8.2);
    for (let ai = 0; ai < apexPts.length; ai++) {
      const p = apexPts[ai];
      if (soilJumpMask(p.x, p.y) > 0.08) continue;
      // Extra marker density in Turns 1–4, sparser along straights
      if (Math.abs(p.x) < OVAL_HALF_STRAIGHT - 6.0 && (ai % 2) === 1) continue;
      const gz = groundZBlender(p.x, p.y) + speedwayPrewearM(p.x, p.y);
      const yaw = Math.atan2(p.ny, p.nx);
      b.box(p.x, gz + 0.18, -p.y, 0.075, 0.36, 0.075, yaw, STAKE_RED);
      b.box(p.x, gz + 0.50, -p.y, 0.075, 0.28, 0.075, yaw, STAKE_WHT);
      b.box(p.x, gz + 0.72, -p.y, 0.075, 0.16, 0.075, yaw, STAKE_RED);
    }

    const geom = track(b.toGeometry(T));
    const mat = track(new T.MeshStandardNodeMaterial({ roughness: 0.72, metalness: 0.12 }));
    const wxz = vec2(positionWorld.x, positionWorld.z);
    const wet = applyWet(attribute('color', 'vec3'), float(0.72), 0.55);
    const snow = clamp(uSnowCover, 0.0, 1.0).mul(smoothstep(0.55, 0.90, TSL.normalWorld.y));
    mat.colorNode = mix(wet.col, SNOW_COL, snow).mul(cloudShade(wxz));
    mat.roughnessNode = mix(wet.rough, float(0.72), snow);

    const mesh = new T.Mesh(geom, mat);
    mesh.name = 'ARENA_WALL_PROPS_AND_PADDOCK';
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    return mesh;
  })();
  group.add(microPropsMesh);

  // =========================================================================
  // 1c. PATCHY INFIELD GROUND DEBRIS (weathered timber scraps, twigs & rusty plates — 1 InstancedMesh, ~1.1K tris)
  // =========================================================================
  const infieldDebrisMesh = (() => {
    const geom = track(new T.BoxGeometry(0.42, 0.036, 0.11));
    const spots = [];
    for (let i = 0; i < 160 && spots.length < 95; i++) {
      const gx = (rand() * 2 - 1) * 60;
      const gy = (rand() * 2 - 1) * 20;
      const off = ovalSignedOffset(gx, gy);
      if (off > -8.7 || soilJumpMask(gx, gy) > 0.12) continue;
      if (Math.hypot(gx - 4.0, gy + 14.5) < 2.8 || Math.hypot(gx + 11.2, gy + 10.8) < 3.6 || Math.hypot(gx + 2.8, gy + 12.8) < 3.6) continue;
      spots.push({
        x: gx,
        y: gy,
        sx: 0.45 + rand() * 1.15,
        sy: 0.65 + rand() * 0.95,
        sz: 0.45 + rand() * 1.35,
        yaw: rand() * Math.PI * 2,
        tilt: (rand() - 0.5) * 0.18,
      });
    }
    const mat = track(new T.MeshStandardNodeMaterial({ roughness: 0.90, metalness: 0.06 }));
    mat.envMapIntensity = 0.14;
    const wxz = vec2(positionWorld.x, positionWorld.z);
    const baseCol = attribute('aInstCol', 'vec3');
    const wet = applyWet(baseCol, float(0.88), 0.75);
    const snow = clamp(uSnowCover, 0.0, 1.0).mul(smoothstep(0.55, 0.90, TSL.normalWorld.y));
    mat.colorNode = mix(wet.col, SNOW_COL, snow).mul(cloudShade(wxz));
    mat.roughnessNode = mix(wet.rough, float(0.74), snow);

    const instCols = new Float32Array(spots.length * 3);
    const mesh = new T.InstancedMesh(geom, mat, spots.length);
    // Weathered dry cedar planks, sun-bleached pine sticks, dark rusted scrap metal & dry bark chips
    const palettes = [0x5a4634, 0x6e5b44, 0x4b3d30, 0x633926, 0x766854, 0x3b3632];
    for (let i = 0; i < spots.length; i++) {
      const s = spots[i];
      const gz = groundZBlender(s.x, s.y) + speedwayPrewearM(s.x, s.y);
      dummy.position.set(s.x, gz + 0.012, -s.y);
      dummy.rotation.set(s.tilt, s.yaw, (rand() - 0.5) * 0.12);
      dummy.scale.set(s.sx, s.sy, s.sz);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      tmpColor.setHex(palettes[i % palettes.length]);
      tmpColor.offsetHSL((rand() - 0.5) * 0.02, (rand() - 0.5) * 0.05, (rand() - 0.5) * 0.08);
      instCols[i * 3 + 0] = tmpColor.r;
      instCols[i * 3 + 1] = tmpColor.g;
      instCols[i * 3 + 2] = tmpColor.b;
    }
    geom.setAttribute('aInstCol', new T.InstancedBufferAttribute(instCols, 3));
    mesh.instanceMatrix.needsUpdate = true;
    mesh.name = 'ARENA_INFIELD_DEBRIS';
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    return mesh;
  })();
  group.add(infieldDebrisMesh);

  // Grandstand low-poly peg-crowd removed per visual direction (cleaner fairgrounds + ~240K fewer tris/frame!)
  const crowdMesh = null;

  function update({ wetness = 0 } = {}) {
    // Insects & dry airborne pollen tuck away smoothly when rain wets the arena
    uRainHide.value = Math.max(0.0, Math.min(1.0, 1.0 - wetness * 2.4));
  }

  return {
    stoneMesh,
    cushionClodsMesh,
    infieldDebrisMesh,
    flowerWeedMesh,
    bushMesh,
    insectMesh,
    moteMesh,
    pennantMesh,
    microPropsMesh,
    crowdMesh,
    update,
  };
}
