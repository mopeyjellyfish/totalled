import { fits } from './vehicles/race-equipment.mjs';

// Racing exhaust transients, clocked by the 240 Hz simulation. Accumulated
// high-load running primes a single pulse on a cut or a quick lift. A brief
// reapplication under boost gets a softer response. No random idle pops.
export function exhaustTracker() {
  let previous = -1,
    lastGear,
    lastRPM,
    lastLoad,
    charge,
    blockedUntil,
    liftedAt;
  function reset() {
    previous = -1;
  }
  function sample(tick, rpm, gear, load, limit, profile, running = true, boost = 1, pedal = load) {
    if (!running || gear < 1 || rpm < 450) {
      reset();
      return null;
    }
    if (tick === previous) return null;
    const ticks = tick - previous;
    if (previous < 0 || ticks <= 0 || ticks > 60) {
      charge = 0;
      blockedUntil = tick;
      liftedAt = -Infinity;
    } else {
      const revs = Math.min(1, Math.max(lastRPM, rpm) / limit);
      const full = load > 0.55 && revs > 0.46;
      const shift = gear === lastGear + 1 && lastLoad > 0.46 && revs > 0.56;
      const lift = gear === lastGear && pedal < 0.24 && load < 0.24 && lastLoad >= 0.24 && revs > 0.54;
      const catchBoost =
        tick - liftedAt < 168 && lastLoad < 0.55 && load >= 0.55 && revs > 0.52 && profile.turboWhine > 0.5 && boost > .25;
      if (lift && charge > 0.28) liftedAt = tick;
      if (tick >= blockedUntil && ((charge > 0.21 && (shift || lift)) || catchBoost)) {
        const strength =
          (shift ? 1 : lift ? 0.68 : 0.43) *
          (0.48 + 0.52 * revs) *
          (0.68 + 0.32 * profile.exhaustRasp) *
          (0.7 + 0.3 * charge);
        blockedUntil = tick + (shift ? 62 : 46);
        charge *= 0.2;
        if (!lift) liftedAt = -Infinity;
        previous = tick;
        lastGear = gear;
        lastLoad = load;
        lastRPM = rpm;
        return { kind: shift ? 'upshift' : lift ? 'lift' : 'boost', strength };
      }
      charge = Math.min(1, Math.max(0, charge + ticks * (full ? load / 90 : -1 / 130)));
    }
    previous = tick;
    lastGear = gear;
    lastLoad = load;
    lastRPM = rpm;
    return null;
  }
  return { sample, reset };
}

export function bindExhaust(T, scene, fleet) {
  const slots = Array.from({ length: fleet.length + 1 }, () => ({ sensor: exhaustTracker(), end: -1 }));
  const stats = { player: 0, rivals: 0, last: null, tick: -1, visible: 0 };
  // All outlets share one prewarmed additive draw with depth testing.
  // No lighting pipeline changes and no per-event textures or scene nodes.
  const capacity = slots.length * 4 * 6;
  const pos = new T.BufferAttribute(new Float32Array(capacity * 12), 3).setUsage(T.DynamicDrawUsage);
  const color = new T.BufferAttribute(new Float32Array(capacity * 12), 3).setUsage(T.DynamicDrawUsage);
  const uv = [],
    indices = [];
  for (let i = 0; i < capacity; i++) {
    const n = 4 * i;
    uv.push(0, 0, 1, 0, 1, 1, 0, 1);
    indices.push(n, n + 1, n + 2, n, n + 2, n + 3);
  }
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', pos);
  geometry.setAttribute('color', color);
  geometry.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
  geometry.setIndex(indices);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d', {willReadFrequently: true}),
    g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  for (const [r, a] of [
    [0, 1],
    [0.23, 0.68],
    [0.5, 0.16],
    [1, 0],
  ])
    g.addColorStop(r, 'rgba(255,255,255,' + a + ')');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const map = new T.CanvasTexture(canvas);
  const material = new T.MeshBasicMaterial({
    map,
    vertexColors: true,
    transparent: true,
    blending: T.AdditiveBlending,
    depthWrite: false,
    side: T.DoubleSide,
    forceSinglePass: true,
  });
  const mesh = new T.Mesh(geometry, material);
  mesh.name = 'Exhaust pulses';
  mesh.frustumCulled = mesh.visible = false;
  scene.add(mesh);
  const p = new T.Vector3(),
    right = new T.Vector3(),
    up = new T.Vector3(),
    point = new T.Vector3();
  let count = 0;
  function flare(size, r, g, b) {
    for (let i = 0; i < 4; i++) {
      point
        .copy(p)
        .addScaledVector(right, i === 0 || i === 3 ? -size : size)
        .addScaledVector(up, i < 2 ? -size : size);
      pos.setXYZ(count, point.x, point.y, point.z);
      color.setXYZ(count++, r, g, b);
    }
  }
  function clear(slot) {
    slot.sensor.reset();
    slot.start = slot.end = -1;
  }
  function reset() {
    for (const slot of slots) clear(slot);
    stats.visible = 0;
    mesh.visible = false;
  }
  function update(state, active, body, rivals, camera, audio, driver) {
    const { tick, driveline: d, derbyRivals: data, derbyRivalStride: stride, mechanical } = state;
    if (!d) return reset();
    count = 0;
    right.setFromMatrixColumn(camera.matrixWorld, 0);
    up.setFromMatrixColumn(camera.matrixWorld, 1);
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i],
        isPlayer = i === 0,
        car = isPlayer ? active : fleet[i - 1];
      const root = isPlayer ? body : rivals[i - 1];
      const b = (i - 1) * stride;
      if (
        !root ||
        (!isPlayer && (!root.visible || !data || stride < 39 || b + 38 >= data.length || data[b + 11]))
      ) {
        clear(slot);
        continue;
      }
      if (slot.car !== car || tick < slot.start) {
        clear(slot);
        slot.car = car;
      }
      const motor = state.powertrain;
      const base = i * 12;
      const live = motor?.length >= base + 12;
      const demand = isPlayer ? d[5] : data[b + 38];
      // A torque reduction at the limiter is not a pedal lift. Require both
      // demand and delivered load to prime a pulse, and real pressure to re-fire.
      const load = live ? Math.min(Math.abs(demand), Math.max(0, motor[base + 3])) : demand;
      const pulse = slot.sensor.sample(
        tick,
        isPlayer ? d[0] : data[b + 36],
        isPlayer ? d[1] : data[b + 37],
        load,
        live ? motor[base + 1] : fits[car.id].rpm,
        car.audio,
        (!live || !!motor[base + 10]) && (!isPlayer || (state.cockpit?.[0] !== 0 && mechanical?.[2] !== 0)),
        live ? motor[base + 4] : 1,
        demand,
      );
      if (pulse) {
        const distance = isPlayer ? 0 : root.position.distanceTo(camera.position);
        if (distance > 36) continue;
        slot.start = tick;
        slot.end = tick + Math.round(9 + 17 * pulse.strength);
        slot.power = pulse.strength;
        const gain = isPlayer ? (driver ? 0.53 : 1) : 0.43 / (1 + distance * 0.13);
        audio.playExhaust(pulse, car.audio, gain, isPlayer && driver, isPlayer, i - 1);
        if (isPlayer) {
          stats.player++;
          stats.last = pulse.kind;
          stats.tick = tick;
        } else stats.rivals++;
      }
      if (tick >= slot.end || (isPlayer && !((mechanical?.[8] ?? 15) & 8))) continue;
      // The outlet is in the original body datum, including the off-road lift.
      const frame = isPlayer ? root : slot.body;
      if (!frame) continue;
      frame.updateWorldMatrix(true, false);
      const age = (tick - slot.start) / (slot.end - slot.start);
      const power = slot.power,
        brightness = power * (1 - age) ** 1.45;
      const side = car.id === 'ironclad-v8' || car.id === 'bison-v8-74';
      const raised = car.id === 'dune-viper-92';
      for (const [x, y, z] of car.emitters.exhausts) {
        const phase = tick * 1.3 + y * 97;
        const length =
          (0.09 + 0.31 * power) * (0.49 + 0.51 * Math.sin(Math.PI * age)) * (1 + 0.12 * Math.cos(phase));
        for (let k = 0; k < 5; k++) {
          const t = k * 0.25,
            s = 0.018 + length * t;
          p.set(
            x - s * (side ? 0.17 : raised ? 0.78 : 1),
            z + s * (raised ? 0.62 : 0.055) + 0.016 * t * Math.sin(phase + k),
            -y - Math.sign(y) * s * (side ? 0.985 : raised ? -0.11 : 0.02),
          ).applyMatrix4(frame.matrixWorld);
          const v = brightness * (1 - t * 0.85);
          if (k === 0) flare(0.24, 0.98 * v, 0.19 * v, 0.023 * v);
          flare(
            (0.084 + 0.04 * power) * (1 - 0.62 * t),
            v * (k ? 6 : 2),
            v * (k ? 1.32 : 2.25),
            v * (k ? 0.15 : 5),
          );
        }
      }
    }
    stats.visible = count / 4;
    mesh.visible = count > 0;
    if (count) {
      geometry.setDrawRange(0, count * 1.5);
      pos.needsUpdate = color.needsUpdate = true;
    }
  }
  return {
    update,
    reset,
    stats,
    register(i, body) {
      slots[i + 1].body = body;
    },
    prewarm(on) {
      mesh.visible = on;
    },
    dispose() {
      mesh.removeFromParent();
      geometry.dispose();
      material.dispose();
      map.dispose();
    },
  };
}
