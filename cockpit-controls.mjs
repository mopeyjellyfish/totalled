// Binds the authored 07c-rig cockpit control nodes (steering column spline,
// throttle/brake/clutch pedal pivots, and H-pattern shifter ball) to real Rust
// cockpit telemetry. All transforms apply relative to authored rest quaternions.

const CONTROL_IDS = {
  column: 'asti.cockpit/06.Column spline',
  throttle: 'asti.cockpit/06.Pedal pivot.throttle',
  brake: 'asti.cockpit/06.Pedal pivot.brake',
  clutch: 'asti.cockpit/06.Pedal pivot.clutch',
  shifter: 'asti.cockpit/06.Shifter ball',
};

// H-pattern gear gate [fore/aft pitch rad, left/right roll rad] around shifter ball.
const GEAR_GATES = {
  [-1]: [-0.17, 0.15], // R (right-rear)
  0: [0.0, 0.0],       // N
  1: [0.17, -0.14],    // 1 (left-front)
  2: [-0.17, -0.14],   // 2 (left-rear)
  3: [0.17, 0.0],      // 3 (centre-front)
  4: [-0.17, 0.0],     // 4 (centre-rear)
  5: [0.17, 0.14],     // 5 (right-front)
};

export function bindCockpitControls(T, root) {
  const found = new Map();
  root.traverse(node => {
    const id = node.userData.part_id;
    if (id && Object.values(CONTROL_IDS).includes(id)) found.set(id, node);
  });

  const bind = key => {
    const node = found.get(CONTROL_IDS[key]) ?? null;
    return node ? { node, rest: node.quaternion.clone() } : null;
  };
  const column = bind('column');
  const throttle = bind('throttle');
  const brake = bind('brake');
  const clutch = bind('clutch');
  const shifter = bind('shifter');

  // Column spline rim lies in local X-Z; its shaft axis is local +Y (pointing toward driver).
  // Pedal arms hang below their pins (-Y), so +Z rotation swings pads forward (+X) into depression.
  const colAxis = new T.Vector3(0, 1, 0);
  const pedalAxis = new T.Vector3(0, 0, 1);
  const shiftForeAxis = new T.Vector3(0, 0, 1);
  const shiftSideAxis = new T.Vector3(1, 0, 0);
  const q1 = new T.Quaternion();
  const q2 = new T.Quaternion();

  return {
    update(cockpit) {
      if (!cockpit || cockpit.length < 18) return;
      const steerColRad = cockpit[13];
      const th = Math.max(0, Math.min(1, cockpit[14]));
      const br = Math.max(0, Math.min(1, cockpit[15]));
      const cl = Math.max(0, Math.min(1, cockpit[16]));
      const gear = Math.round(cockpit[17]);

      if (column && Number.isFinite(steerColRad)) {
        column.node.quaternion.copy(column.rest).multiply(q1.setFromAxisAngle(colAxis, -steerColRad));
      }
      if (throttle) {
        throttle.node.quaternion.copy(throttle.rest).multiply(q1.setFromAxisAngle(pedalAxis, 0.26 * th));
      }
      if (brake) {
        brake.node.quaternion.copy(brake.rest).multiply(q1.setFromAxisAngle(pedalAxis, 0.22 * br));
      }
      if (clutch) {
        clutch.node.quaternion.copy(clutch.rest).multiply(q1.setFromAxisAngle(pedalAxis, 0.25 * cl));
      }
      if (shifter) {
        const [fore, side] = GEAR_GATES[gear] ?? GEAR_GATES[0];
        q1.setFromAxisAngle(shiftForeAxis, -fore);
        q2.setFromAxisAngle(shiftSideAxis, side);
        shifter.node.quaternion.copy(shifter.rest).multiply(q1).multiply(q2);
      }
    },
    dispose() {
      for (const item of [column, throttle, brake, clutch, shifter]) {
        if (item) item.node.quaternion.copy(item.rest);
      }
    },
  };
}
