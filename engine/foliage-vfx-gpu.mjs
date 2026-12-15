// TOTALLED Unified AAA Vehicle-Foliage Plowing & Shredding Debris VFX Engine (Pure WebGPU + TSL).
//
// Whenever EITHER the player car OR ANY of the 6 AI rival cars plows into bushes, saw palmettos,
// ferns, wildflowers, saplings, or speeds through thick tall grass, this engine erupts realistic
// 3D tumbling & aerodynamically fluttering leaves, torn frond shards, snapped wooden twigs, and
// wildflower petals in ONE instanced draw call (1,536 particles, zero runtime GC!).

export const FOLIAGE_VFX_COUNT = 1536;

// Kind palette IDs:
//   0 = bush/tree leaves (warm olive-emerald)
//   1 = saw palmetto / fern frond shreds (deep leathery forest green)
//   2 = wildflower petals (golden yellow, white chamomile, lavender)
//   3 = snapped woody bark/twig chips (dark weathered brown)
//   4 = chopped wild grass blades (olive & dry golden straw)
const KIND_PALETTES = [
  [[0.22, 0.36, 0.11], [0.30, 0.44, 0.14], [0.16, 0.28, 0.08], [0.38, 0.46, 0.16]], // leaves
  [[0.18, 0.32, 0.10], [0.24, 0.38, 0.12], [0.14, 0.24, 0.08], [0.28, 0.36, 0.14]], // palmetto/fern
  [[0.96, 0.78, 0.14], [0.95, 0.93, 0.84], [0.76, 0.48, 0.86], [0.94, 0.56, 0.16]], // flower petals
  [[0.28, 0.20, 0.12], [0.36, 0.26, 0.16], [0.20, 0.14, 0.09], [0.42, 0.32, 0.20]], // bark/twigs
  [[0.26, 0.38, 0.11], [0.48, 0.44, 0.18], [0.20, 0.32, 0.09], [0.56, 0.48, 0.20]], // grass blades
];

function buildCurvedLeafShardGeom(T) {
  // Asymmetric cupped 4-triangle botanical leaf/petal/shard (reads as real tumbling foliage, NOT square confetti!)
  const pos = [
     0.00,  0.00, -0.09,
    -0.055, 0.014, -0.02,
     0.055, 0.014, -0.02,
    -0.042, 0.010,  0.05,
     0.042, 0.010,  0.05,
     0.00, -0.012,  0.11,
  ];
  const idx = [
    0, 1, 2,
    1, 3, 2,
    2, 3, 4,
    3, 5, 4,
  ];
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

export function createFoliageImpactVfx(T, TSL, {
  name = 'ENGINE_FOLIAGE_IMPACT_VFX',
  maxParticles = FOLIAGE_VFX_COUNT,
} = {}) {
  const {
    float, vec3, uniform,
    positionLocal, instancedBufferAttribute, varying,
    sin, cos, clamp, max, smoothstep,
  } = TSL;

  const geom = buildCurvedLeafShardGeom(T);

  // Per-instance live GPU buffers (updated only for active slots -> ~microseconds per frame!)
  const posScaleArr = new Float32Array(maxParticles * 4); // [x, y, z, scale]
  const rotArr      = new Float32Array(maxParticles * 4); // [rx, ry, rz, alpha/life]
  const colArr      = new Float32Array(maxParticles * 3); // [r, g, b]

  // CPU ring state (zero allocation after init)
  const velX  = new Float32Array(maxParticles);
  const velY  = new Float32Array(maxParticles);
  const velZ  = new Float32Array(maxParticles);
  const angX  = new Float32Array(maxParticles);
  const angY  = new Float32Array(maxParticles);
  const angZ  = new Float32Array(maxParticles);
  const life  = new Float32Array(maxParticles);
  const maxL  = new Float32Array(maxParticles);
  const drag  = new Float32Array(maxParticles);
  const floorY = new Float32Array(maxParticles);
  const seedA = new Float32Array(maxParticles);

  for (let i = 0; i < maxParticles; i++) {
    posScaleArr[i * 4 + 1] = -999;
    posScaleArr[i * 4 + 3] = 0;
    seedA[i] = (i * 1.6180339) % 6.283185;
  }

  const posScaleAttr = new T.InstancedBufferAttribute(posScaleArr, 4);
  const rotAttr      = new T.InstancedBufferAttribute(rotArr, 4);
  const colAttr      = new T.InstancedBufferAttribute(colArr, 3);
  posScaleAttr.setUsage?.(T.DynamicDrawUsage);
  rotAttr.setUsage?.(T.DynamicDrawUsage);
  colAttr.setUsage?.(T.DynamicDrawUsage);

  const uTime = uniform(0.0);
  const mat = new T.MeshStandardNodeMaterial();
  mat.name = `${name}_MAT`;
  mat.side = T.DoubleSide;
  mat.roughness = 0.68;
  mat.metalness = 0.0;

  const aPS  = instancedBufferAttribute(posScaleAttr);
  const aRot = instancedBufferAttribute(rotAttr);
  const aCol = instancedBufferAttribute(colAttr);

  const camCull = smoothstep(1.2, 2.8, TSL.length(TSL.cameraPosition.sub(aPS.xyz)));
  const sc = aPS.w.mul(smoothstep(0.0, 0.16, aRot.w)).mul(camCull);
  const p0 = positionLocal.mul(sc);

  // Full 3-axis Euler tumble in vertex TSL (crisp fluttering leaves & spinning snapped twigs!)
  const cx = cos(aRot.x), sx = sin(aRot.x);
  const cy = cos(aRot.y), sy = sin(aRot.y);
  const cz = cos(aRot.z), sz = sin(aRot.z);

  const p1 = vec3(p0.x, p0.y.mul(cx).sub(p0.z.mul(sx)), p0.y.mul(sx).add(p0.z.mul(cx)));
  const p2 = vec3(p1.x.mul(cy).add(p1.z.mul(sy)), p1.y, p1.z.mul(cy).sub(p1.x.mul(sy)));
  const p3 = vec3(p2.x.mul(cz).sub(p2.y.mul(sz)), p2.x.mul(sz).add(p2.y.mul(cz)), p2.z);

  mat.positionNode = aPS.xyz.add(p3);
  mat.colorNode = varying(aCol, 'vFolVfxCol');
  // Slight warm chlorophyll translucency so sunlit flying leaves pop vividly in the air!
  mat.emissiveNode = varying(aCol.mul(0.14), 'vFolVfxEmi');

  const mesh = new T.InstancedMesh(geom, mat, maxParticles);
  mesh.name = name;
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  const idMat = new T.Matrix4();
  for (let i = 0; i < maxParticles; i++) mesh.setMatrixAt(i, idMat);
  mesh.instanceMatrix.needsUpdate = true;

  let cursor = 0;
  let activeCount = 0;
  let rngState = 0x5EED1234;
  const rand = () => {
    rngState = (rngState + 0x6D2B79F5) >>> 0;
    let t = Math.imul(rngState ^ (rngState >>> 15), 1 | rngState);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  /**
   * Emit a directional burst of leaves, torn fronds, twigs, or flower petals when a vehicle
   * (player OR AI rival!) plows through undergrowth!
   */
  function emitBurst({
    x = 0,
    y = 0,
    z = 0,
    vx = 0,
    vy = 0,
    vz = 0,
    speed = 8,
    count = 26,
    kind = 0,
    spreadR = 0.85,
  } = {}) {
    const pal = KIND_PALETTES[kind] || KIND_PALETTES[0];
    const spdScale = Math.min(2.4, Math.max(0.55, speed / 12.0));
    const n = Math.min(72, Math.max(1, Math.round(count * spdScale)));

    for (let k = 0; k < n; k++) {
      const idx = cursor;
      cursor = (cursor + 1) % maxParticles;

      const isTwig = (kind === 0 || kind === 1) && k % 6 === 0;
      const effPal = isTwig ? KIND_PALETTES[3] : pal;
      const c = effPal[Math.floor(rand() * effPal.length)];
      const shade = 0.78 + rand() * 0.44;

      const ang = rand() * Math.PI * 2;
      const r = Math.sqrt(rand()) * spreadR;
      const o4 = idx * 4;
      const isGrass = kind === 4;
      const isPetal = kind === 2;
      posScaleArr[o4]     = x + Math.cos(ang) * r;
      posScaleArr[o4 + 1] = isGrass || isPetal ? (y + 0.02 + rand() * 0.14) : (y + 0.18 + rand() * 0.95);
      posScaleArr[o4 + 2] = z + Math.sin(ang) * r;
      posScaleArr[o4 + 3] = isGrass
        ? (0.22 + rand() * 0.20) // crisp 3..6 cm chopped grass-blade shreds!
        : isPetal
          ? (0.18 + rand() * 0.18) // tiny 2..4 cm wildflower petals
          : isTwig
            ? (0.70 + rand() * 0.85)
            : kind === 1
              ? (1.15 + rand() * 1.25)
              : (0.80 + rand() * 0.95);

      rotArr[o4]     = rand() * 6.283;
      rotArr[o4 + 1] = rand() * 6.283;
      rotArr[o4 + 2] = rand() * 6.283;
      rotArr[o4 + 3] = 1.0;

      colArr[idx * 3]     = c[0] * shade;
      colArr[idx * 3 + 1] = c[1] * shade;
      colArr[idx * 3 + 2] = c[2] * shade;

      // Directional car-wake throw: grass blades & petals roost low behind tyres; tall brush pops higher
      const outSpd = isGrass || isPetal
        ? (0.9 + rand() * 2.1) * Math.min(1.3, spdScale)
        : (1.6 + rand() * 4.4) * spdScale;
      velX[idx] = vx * (0.35 + rand() * 0.45) + Math.cos(ang) * outSpd;
      velY[idx] = isGrass || isPetal
        ? (vy * 0.18 + (0.70 + rand() * 1.35) * Math.min(1.25, spdScale))
        : (vy * 0.25 + (2.4 + rand() * 4.8) * Math.min(1.65, spdScale));
      velZ[idx] = vz * (0.35 + rand() * 0.45) + Math.sin(ang) * outSpd;

      angX[idx] = (rand() - 0.5) * 14.0;
      angY[idx] = (rand() - 0.5) * 14.0;
      angZ[idx] = (rand() - 0.5) * 14.0;

      const ttl = isGrass || isPetal ? (0.65 + rand() * 0.55) : isTwig ? (1.2 + rand() * 0.9) : (1.8 + rand() * 1.9);
      life[idx] = ttl;
      maxL[idx] = ttl;
      drag[idx] = isTwig ? 1.1 : (2.6 + rand() * 1.8); // leaves flutter slowly with high aerodynamic drag!
      floorY[idx] = y + 0.03;
    }
    posScaleAttr.needsUpdate = true;
    rotAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
  }

  let simTime = 0;
  function update(dtSec = 0.016, windStrength = 1.0) {
    const dt = Math.min(0.05, Math.max(0.0, dtSec || 0));
    if (dt <= 0) return;
    simTime += dt;
    uTime.value = simTime;

    let anyDirty = false;
    let alive = 0;
    const windDriftX = 0.95 * windStrength;
    const windDriftZ = 0.45 * windStrength;

    for (let i = 0; i < maxParticles; i++) {
      const rem = life[i];
      if (rem <= 0) continue;
      anyDirty = true;
      const nextRem = rem - dt;
      life[i] = nextRem;
      const o4 = i * 4;

      if (nextRem <= 0) {
        posScaleArr[o4 + 3] = 0;
        rotArr[o4 + 3] = 0;
        continue;
      }
      alive++;

      const dFactor = Math.exp(-drag[i] * dt);
      const flutter = Math.sin(simTime * 7.2 + seedA[i]) * (drag[i] > 2.0 ? 1.45 : 0.15);
      // Gravity modulated by aerodynamic leaf lift so leaves drift & flutter down naturally!
      const grav = drag[i] > 2.0 ? -3.8 : -9.2;

      velX[i] = velX[i] * dFactor + (windDriftX + flutter) * dt * 0.8;
      velY[i] = Math.max(-2.6, velY[i] * Math.exp(-drag[i] * 0.45 * dt) + grav * dt);
      velZ[i] = velZ[i] * dFactor + (windDriftZ + Math.cos(simTime * 6.4 + seedA[i]) * 0.9) * dt * 0.8;

      let nx = posScaleArr[o4] + velX[i] * dt;
      let ny = posScaleArr[o4 + 1] + velY[i] * dt;
      let nz = posScaleArr[o4 + 2] + velZ[i] * dt;

      if (ny <= floorY[i]) {
        ny = floorY[i];
        velX[i] *= 0.65;
        velY[i] = 0;
        velZ[i] *= 0.65;
        angX[i] *= 0.6;
        angY[i] *= 0.6;
        angZ[i] *= 0.6;
      } else {
        rotArr[o4]     += angX[i] * dt;
        rotArr[o4 + 1] += angY[i] * dt;
        rotArr[o4 + 2] += angZ[i] * dt;
      }

      posScaleArr[o4] = nx;
      posScaleArr[o4 + 1] = ny;
      posScaleArr[o4 + 2] = nz;
      rotArr[o4 + 3] = Math.min(1.0, nextRem / Math.max(0.1, maxL[i]));
    }

    activeCount = alive;
    if (anyDirty) {
      posScaleAttr.needsUpdate = true;
      rotAttr.needsUpdate = true;
    }
  }

  function clear() {
    for (let i = 0; i < maxParticles; i++) {
      life[i] = 0;
      posScaleArr[i * 4 + 3] = 0;
      rotArr[i * 4 + 3] = 0;
    }
    activeCount = 0;
    posScaleAttr.needsUpdate = true;
    rotAttr.needsUpdate = true;
  }

  return {
    mesh,
    emitBurst,
    update,
    clear,
    getStats() {
      return { maxParticles, activeCount };
    },
    dispose() {
      geom.dispose();
      mat.dispose();
    },
  };
}
