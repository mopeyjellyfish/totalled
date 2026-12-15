// Persistent 6-DOF Hay-Straw & Trackside Prop Debris Pool (1 Single InstancedMesh Draw Call).
//
// Strictly spawns physically causal dry straw tufts when infield hay bales are smashed (NEVER
// fake generic metal panel squares popping out of intact cars — car crashes use real detached
// 3D bullbars, crash bars, mirrors, safety-glass dice, lamp shards & bouncing sparks!).

import { apronElevationBlender } from './terrain-height.mjs';

const MAX_DEBRIS = 96;

function buildStrawTuftGeometry(T) {
  // Slender curved organic straw-stalk tuft (matte golden hay, zero boxy metal squares!)
  const g = new T.CylinderGeometry(0.012, 0.024, 0.34, 5, 3, false);
  g.rotateZ(Math.PI * 0.5);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const bend = (x * x) * 0.42;
    pos.setXYZ(i, x, y + bend, z + Math.sin(x * 12.0) * 0.016);
  }
  g.computeVertexNormals();
  return g;
}

export function createPersistentDebrisPool(T, scene) {
  const geom = buildStrawTuftGeometry(T);
  const mat = new T.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.94,
    metalness: 0.0,
  });
  const mesh = new T.InstancedMesh(geom, mat, MAX_DEBRIS);
  mesh.name = 'PERSISTENT_6DOF_TRACK_DEBRIS';
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;

  const active = new Uint8Array(MAX_DEBRIS);
  const sleeping = new Uint8Array(MAX_DEBRIS);
  const px = new Float32Array(MAX_DEBRIS);
  const py = new Float32Array(MAX_DEBRIS);
  const pz = new Float32Array(MAX_DEBRIS);
  const vx = new Float32Array(MAX_DEBRIS);
  const vy = new Float32Array(MAX_DEBRIS);
  const vz = new Float32Array(MAX_DEBRIS);
  const rx = new Float32Array(MAX_DEBRIS);
  const ry = new Float32Array(MAX_DEBRIS);
  const rz = new Float32Array(MAX_DEBRIS);
  const wx = new Float32Array(MAX_DEBRIS);
  const wy = new Float32Array(MAX_DEBRIS);
  const wz = new Float32Array(MAX_DEBRIS);
  const sx = new Float32Array(MAX_DEBRIS);
  const sy = new Float32Array(MAX_DEBRIS);
  const sz = new Float32Array(MAX_DEBRIS);

  const tmpPos = new T.Vector3();
  const tmpQuat = new T.Quaternion();
  const tmpEuler = new T.Euler();
  const tmpScale = new T.Vector3();
  const tmpMat = new T.Matrix4();
  const tmpCol = new T.Color();
  const hideMat = new T.Matrix4().makeTranslation(0, -120, 0).scale(new T.Vector3(0.0001, 0.0001, 0.0001));

  for (let i = 0; i < MAX_DEBRIS; i++) {
    mesh.setMatrixAt(i, hideMat);
    mesh.setColorAt(i, tmpCol.setHex(0x4a4642));
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  scene.add(mesh);

  let cursor = 0;
  let dirty = false;
  let colorDirty = false;
  let seed = 1337;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  function writeMatrix(i) {
    tmpPos.set(px[i], py[i], pz[i]);
    tmpEuler.set(rx[i], ry[i], rz[i], 'YXZ');
    tmpQuat.setFromEuler(tmpEuler);
    tmpScale.set(sx[i], sy[i], sz[i]);
    tmpMat.compose(tmpPos, tmpQuat, tmpScale);
    mesh.setMatrixAt(i, tmpMat);
    dirty = true;
  }

  function spawnBurst(x, y, z, {
    count = 8,
    baseVx = 0,
    baseVz = 0,
    speed = 7.5,
    palette = [0x46423d, 0x6a1d1f, 0x262422, 0x8d5b32, 0xb88f3d],
    scaleRange = [0.65, 1.55],
  } = {}) {
    const n = Math.min(24, Math.max(1, count));
    for (let k = 0; k < n; k++) {
      const i = cursor;
      cursor = (cursor + 1) % MAX_DEBRIS;
      active[i] = 1;
      sleeping[i] = 0;
      const ang = rand() * Math.PI * 2;
      const spd = speed * (0.45 + rand() * 0.95);
      px[i] = x + (rand() - 0.5) * 0.9;
      py[i] = y + 0.25 + rand() * 0.55;
      pz[i] = z + (rand() - 0.5) * 0.9;
      vx[i] = baseVx * 0.45 + Math.cos(ang) * spd;
      vy[i] = 2.6 + rand() * (speed * 0.62);
      vz[i] = baseVz * 0.45 + Math.sin(ang) * spd;
      rx[i] = rand() * Math.PI * 2;
      ry[i] = rand() * Math.PI * 2;
      rz[i] = rand() * Math.PI * 2;
      wx[i] = (rand() - 0.5) * 14.0;
      wy[i] = (rand() - 0.5) * 12.0;
      wz[i] = (rand() - 0.5) * 14.0;
      const sc = scaleRange[0] + rand() * (scaleRange[1] - scaleRange[0]);
      sx[i] = sc * (0.75 + rand() * 0.55);
      sy[i] = sc * (0.75 + rand() * 0.45);
      sz[i] = sc * (0.70 + rand() * 0.55);
      const hex = palette[Math.floor(rand() * palette.length)] ?? 0x4a4540;
      mesh.setColorAt(i, tmpCol.setHex(hex));
      colorDirty = true;
      writeMatrix(i);
    }
  }

  function update(dtSec, vehicles = null) {
    const dt = Math.min(0.05, Math.max(0.001, dtSec));
    const vLen = vehicles ? vehicles.length : 0;

    for (let i = 0; i < MAX_DEBRIS; i++) {
      if (!active[i]) continue;

      // Wake & re-kick resting debris when any fast car drives right over it!
      if (sleeping[i]) {
        if (vLen > 0) {
          for (let vi = 0; vi < vLen; vi++) {
            const car = vehicles[vi];
            const spd = car.speed ?? 0;
            if (spd < 5.0) continue;
            const dx = px[i] - car.x;
            const dz = pz[i] - car.z;
            if (dx * dx + dz * dz < 1.85) {
              sleeping[i] = 0;
              const kick = Math.min(11.0, spd * 0.55);
              vx[i] = (car.vx ?? 0) * 0.35 + (dx * 2.4 + (rand() - 0.5) * 3.0);
              vy[i] = 2.0 + kick * 0.32;
              vz[i] = (car.vz ?? 0) * 0.35 + (dz * 2.4 + (rand() - 0.5) * 3.0);
              wx[i] = (rand() - 0.5) * 12.0;
              wy[i] = (rand() - 0.5) * 10.0;
              wz[i] = (rand() - 0.5) * 12.0;
              break;
            }
          }
        }
        continue;
      }

      vy[i] -= 14.2 * dt;
      px[i] += vx[i] * dt;
      py[i] += vy[i] * dt;
      pz[i] += vz[i] * dt;
      rx[i] += wx[i] * dt;
      ry[i] += wy[i] * dt;
      rz[i] += wz[i] * dt;

      const gY = apronElevationBlender(px[i], -pz[i]) + 0.032;
      if (py[i] <= gY) {
        py[i] = gY;
        if (Math.abs(vy[i]) > 1.15) {
          vy[i] = -vy[i] * 0.34;
          vx[i] *= 0.66;
          vz[i] *= 0.66;
          wx[i] *= 0.62;
          wy[i] *= 0.62;
          wz[i] *= 0.62;
        } else {
          vy[i] = 0;
          vx[i] *= 0.72;
          vz[i] *= 0.72;
          // Flatten gently onto the clay surface as it settles
          rx[i] *= 0.78;
          rz[i] *= 0.78;
          wx[i] *= 0.5;
          wy[i] *= 0.5;
          wz[i] *= 0.5;
          if (vx[i] * vx[i] + vz[i] * vz[i] < 0.06) {
            sleeping[i] = 1;
          }
        }
      }
      writeMatrix(i);
    }

    if (dirty) {
      mesh.instanceMatrix.needsUpdate = true;
      dirty = false;
    }
    if (colorDirty && mesh.instanceColor) {
      mesh.instanceColor.needsUpdate = true;
      colorDirty = false;
    }
  }

  function clear() {
    active.fill(0);
    sleeping.fill(0);
    cursor = 0;
    for (let i = 0; i < MAX_DEBRIS; i++) mesh.setMatrixAt(i, hideMat);
    mesh.instanceMatrix.needsUpdate = true;
    dirty = false;
  }

  function dispose() {
    scene.remove(mesh);
    geom.dispose();
    mat.dispose();
  }

  return { mesh, spawnBurst, update, clear, dispose };
}
