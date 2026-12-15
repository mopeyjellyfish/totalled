// Generic color-coded Drivetrain & Suspension X-Ray debug view (Telemetry Mode 4/4 under '`').
// Turns bodywork, interior, and tyres into a clean translucent ghost shell while lighting up
// every mechanical subsystem in distinct high-contrast colors so you can observe CV shafts,
// struts, coil springs, dampers, wishbones, steering rack, anti-roll bars, engine/gearbox,
// and live buckled wheels working in real time!

export const XRAY_LEGEND = [
  { key: 'engine', label: 'Engine & Cooling', hex: '#f97316' },
  { key: 'exhaust', label: 'Exhaust Line (Red=Leak)', hex: '#f59e0b' },
  { key: 'gearbox', label: 'Gearbox & Diff', hex: '#fde047' },
  { key: 'cv', label: 'CV Half-Shafts (Red=Snap)', hex: '#06b6d4' },
  { key: 'spring', label: 'Springs (Coil/Leaf/Air)', hex: '#22c55e' },
  { key: 'damper', label: 'Shocks / Dampers', hex: '#3b82f6' },
  { key: 'arm', label: 'Arms & Subframe', hex: '#a855f7' },
  { key: 'steering', label: 'Steering Rack & Ties', hex: '#ec4899' },
  { key: 'arb', label: 'Anti-Roll Bar & Links', hex: '#14b8a6' },
  { key: 'upright', label: 'Uprights, Hubs & Brakes', hex: '#f43f5e' },
];

function classifyPart(pid) {
  if (!pid) return 'ghost';
  if (pid.includes('Halfshaft')) return 'cv';
  if (pid.includes('Transaxle_Gearbox') || pid.includes('Front_Differential')) return 'gearbox';
  if (pid.includes('Exhaust_')) return 'exhaust';
  if (pid.includes('Engine_Transverse') || pid.includes('Electrical_and_Intake') || pid.includes('Cooling_Pack') || pid.includes('Powertrain_Mounts')) return 'engine';
  if (pid.includes('_Coil') || pid.includes('Rear_Spring_')) return 'spring';
  if (pid.includes('Strut_') || pid.includes('Rear_Damper_')) return 'damper';
  if (pid.includes('Steering_Rack') || pid.includes('Tie_Rod_')) return 'steering';
  if (pid.includes('ARB_') || pid.includes('Antiroll')) return 'arb';
  if (pid.includes('Lower_Arm_') || pid.includes('Rear_Trailing_Arm_') || pid.includes('Rear_Twist_Beam') || pid.includes('Front_Subframe') || pid.includes('Chassis_Tower_')) return 'arm';
  if (pid.includes('Upright_') || pid.includes('Brake_') || pid.includes('Rear_Brake_') || pid.includes('Hub_')) return 'upright';
  if (pid.includes('Tyre_') || pid.includes('Rim_')) return 'wheel_ghost';
  return 'ghost';
}

export function bindDrivetrainXrayView(T, car) {
  const mats = {
    engine: new T.MeshStandardMaterial({ color: 0xf97316, emissive: 0x431407, roughness: 0.35, metalness: 0.3 }),
    exhaust: new T.MeshStandardMaterial({ color: 0xf59e0b, emissive: 0x451a03, roughness: 0.28, metalness: 0.45 }),
    exhaust_fail: new T.MeshStandardMaterial({ color: 0xef4444, emissive: 0x7f1d1d, roughness: 0.28, metalness: 0.25 }),
    gearbox: new T.MeshStandardMaterial({ color: 0xfde047, emissive: 0x422006, roughness: 0.35, metalness: 0.35 }),
    cv_fl: new T.MeshStandardMaterial({ color: 0x06b6d4, emissive: 0x083344, roughness: 0.25, metalness: 0.4 }),
    cv_fr: new T.MeshStandardMaterial({ color: 0x06b6d4, emissive: 0x083344, roughness: 0.25, metalness: 0.4 }),
    cv_fail: new T.MeshStandardMaterial({ color: 0xef4444, emissive: 0x7f1d1d, roughness: 0.25, metalness: 0.2 }),
    spring: new T.MeshStandardMaterial({ color: 0x22c55e, emissive: 0x052e16, roughness: 0.3, metalness: 0.3 }),
    damper: new T.MeshStandardMaterial({ color: 0x3b82f6, emissive: 0x172554, roughness: 0.28, metalness: 0.4 }),
    arm: new T.MeshStandardMaterial({ color: 0xa855f7, emissive: 0x3b0764, roughness: 0.35, metalness: 0.35 }),
    steering: new T.MeshStandardMaterial({ color: 0xec4899, emissive: 0x500724, roughness: 0.3, metalness: 0.3 }),
    arb: new T.MeshStandardMaterial({ color: 0x14b8a6, emissive: 0x042f2e, roughness: 0.3, metalness: 0.35 }),
    arb_fail: new T.MeshStandardMaterial({ color: 0xef4444, emissive: 0x7f1d1d, roughness: 0.3, metalness: 0.2 }),
    upright: new T.MeshStandardMaterial({ color: 0xf43f5e, emissive: 0x4c0519, roughness: 0.35, metalness: 0.4 }),
    wheel_ghost: new T.MeshStandardMaterial({
      color: 0x334155,
      transparent: true,
      opacity: 0.22,
      roughness: 0.7,
      metalness: 0.1,
      depthWrite: false,
    }),
    ghost: new T.MeshStandardMaterial({
      color: 0x94a3b8,
      transparent: true,
      opacity: 0.11,
      roughness: 0.5,
      metalness: 0.1,
      depthWrite: false,
    }),
  };

  const entries = [];
  car.traverse(obj => {
    if (!obj.isMesh || !obj.material) return;
    const pid = obj.userData?.part_id || obj.name || '';
    const cat = classifyPart(pid);
    const cvSide = cat === 'cv' ? (pid.includes('_FR') ? 1 : 0) : -1;
    entries.push({ obj, origMat: obj.material, cat, cvSide });
  });

  let active = false;
  let lastShaftMask = 15;
  let lastArbMask = 3;
  let lastExhaustMask = 15;

  function applyXrayMats(shaftMask, arbMask, exhaustMask) {
    const flOk = (shaftMask & 1) !== 0;
    const frOk = (shaftMask & 2) !== 0;
    const fArbOk = (arbMask & 1) !== 0;
    const exhOk = (exhaustMask & 7) === 7 && (exhaustMask & 8) !== 0;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      let m = mats[e.cat] ?? mats.ghost;
      if (e.cat === 'cv') {
        m = (e.cvSide === 0 ? flOk : frOk) ? (e.cvSide === 0 ? mats.cv_fl : mats.cv_fr) : mats.cv_fail;
      } else if (e.cat === 'arb') {
        m = fArbOk ? mats.arb : mats.arb_fail;
      } else if (e.cat === 'exhaust') {
        m = exhOk ? mats.exhaust : mats.exhaust_fail;
      }
      e.obj.material = m;
    }
    lastShaftMask = shaftMask;
    lastArbMask = arbMask;
    lastExhaustMask = exhaustMask;
  }

  return {
    setEnabled(enabled, state = null) {
      const next = !!enabled;
      if (next === active) return;
      active = next;
      if (active) {
        // Refresh cached original materials right before activating so any late-bound deform/tyre
        // material clones are faithfully restored on exit!
        for (let i = 0; i < entries.length; i++) {
          entries[i].origMat = entries[i].obj.material;
        }
        const mech = state?.mechanical;
        applyXrayMats(
          mech ? (mech[5] | 0) : 15,
          mech ? (mech[7] | 0) : 3,
          mech && mech.length >= 9 ? (mech[8] | 0) : 15,
        );
      } else {
        for (let i = 0; i < entries.length; i++) {
          entries[i].obj.material = entries[i].origMat;
        }
      }
    },
    update(state) {
      if (!active) return;
      const mech = state?.mechanical;
      const shaftMask = mech ? (mech[5] | 0) : 15;
      const arbMask = mech ? (mech[7] | 0) : 3;
      const exhaustMask = mech && mech.length >= 9 ? (mech[8] | 0) : 15;
      if (shaftMask !== lastShaftMask || arbMask !== lastArbMask || exhaustMask !== lastExhaustMask) {
        applyXrayMats(shaftMask, arbMask, exhaustMask);
      }
    },
    isEnabled: () => active,
    dispose() {
      if (active) {
        for (let i = 0; i < entries.length; i++) {
          entries[i].obj.material = entries[i].origMat;
        }
        active = false;
      }
      for (const m of Object.values(mats)) m.dispose?.();
    },
  };
}
