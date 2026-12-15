const partId = (kind, key) => `asti.cockpit/06.${kind}.${key}`;
const on = value => value === true || value === 1;
const off = value => value === false || value === 0;

// Asti cockpit sender drivers: [input, lower limit, upper limit, sweep in degrees].
// The speed face is in km/h; the input range is converted to simulation m/s.
const gauges = {
  speed: ['longitudinalSpeedMps', 0, 200 / 3.6, 250],
  rpm: ['rpm', 0, 8000, 250],
  fuel: ['fuel', 0, 1, 164],
  temp: ['temp', 50, 130, 164],
};
const lamps = {
  oil: s => off(s.oil_ok),
  charge: s => off(s.charging),
  brake: s => on(s.park) || on(s.brake_fault),
  main: s => on(s.main),
  left: s => on(s.left) && on(s.pulse),
  right: s => on(s.right) && on(s.pulse),
};

/**
 * Bind one 07c-rig cockpit. Call update(signals) with a full render sample,
 * not a patch. `longitudinalSpeedMps` is signed m/s, `rpm` is r/min,
 * `fuel` is a fraction, and `temp` is coolant °C. `power` and the lamp
 * switches above accept booleans or 0/1. Missing power parks the needles
 * and suppresses emission. With power, a missing sender stays parked or dark.
 * No value is held or inferred. Dispose before rebinding the root.
 */
export function bindCockpitInstruments(T, root) {
  const parts = new Map([
    ...Object.keys(gauges).map(key => [partId('Needle', key), null]),
    ...Object.keys(lamps).map(key => [partId('Lamp', key), null]),
  ]);
  const backlights = [];
  root.traverse(node => {
    const original = node.material;
    const scale = /^06\.Print (rpm|speed|fuel|temp)$/.test(original?.name);
    if (node.isMesh && ((scale && original.map) || original?.name === '06 orange enamel')) {
      const material = original.clone();
      // The printed face texture already masks the dial ticks and numbers.
      if (scale) material.emissiveMap = original.map;
      material.emissive.setHex(scale ? 0xffa34b : 0xff4108);
      material.emissiveIntensity = 0;
      node.material = material;
      backlights.push({ node, original, material });
    }
    const id = node.userData.part_id;
    if (!parts.has(id)) return;
    if (parts.get(id)) throw Error(`Duplicate cockpit part ${id}`);
    parts.set(id, node);
  });
  for (const [id, node] of parts) {
    if (!node) throw Error(`Missing cockpit part ${id}`);
  }

  const needles = Object.entries(gauges).map(([key, [input, low, high, degrees]]) => {
    const node = parts.get(partId('Needle', key));
    return { key, node, rest: node.quaternion.clone(), input, low, high, sweep: degrees * Math.PI / 180 };
  });
  const warnings = Object.entries(lamps).map(([key, enabled]) => {
    const id = partId('Lamp', key);
    const node = parts.get(id);
    const original = node.material;
    const tint = original?.userData?.warning_tint_linear;
    if (!node.isMesh || !original?.emissiveMap || !Array.isArray(tint) || tint.length !== 3 || !tint.every(Number.isFinite)) {
      throw Error(`Missing authored warning mask or tint for ${id}`);
    }
    return { node, original, tint, enabled };
  }).map(warning => {
    const material = warning.original.clone();
    material.emissive.setRGB(...warning.tint, T.LinearSRGBColorSpace);
    material.emissiveIntensity = 0;
    warning.node.material = material;
    return { ...warning, material };
  });

  // Asset export is parked at the low endpoint (speed/rpm +125°, fuel/temp
  // +82°). Blender Z maps to glTF +Y. Subtract the excursion about the
  // gauge parent's local axis, without changing the pivot or its hierarchy.
  const axis = new T.Vector3(0, 1, 0);
  const offset = new T.Quaternion();
  let disposed = false;
  return {
    update(signals = {}) {
      if (disposed) return;
      const powered = on(signals.power);
      const glow = powered ? 0.18 + 1.75 * Math.min(1, Math.max(0, signals.illumination ?? 0)) : 0;
      for (const light of backlights) light.material.emissiveIntensity = glow;
      for (const { key, node, rest, input, low, high, sweep } of needles) {
        const raw = signals[input];
        let fraction = 0;
        if (powered && Number.isFinite(raw)) {
          const value = key === 'speed' ? Math.abs(raw) : raw;
          fraction = Math.min(1, Math.max(0, (value - low) / (high - low)));
        }
        node.quaternion.copy(rest).premultiply(offset.setFromAxisAngle(axis, -sweep * fraction));
      }
      for (const { material, enabled } of warnings) {
        material.emissiveIntensity = powered && enabled(signals) ? 4 : 0;
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const { node, rest } of needles) node.quaternion.copy(rest);
      for (const { node, original, material } of [...warnings, ...backlights]) {
        node.material = original;
        material.dispose();
      }
    },
  };
}
