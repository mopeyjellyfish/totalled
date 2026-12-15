// Zero-dependency ESM visual & runtime vehicle manifest registry.
// Keeps web assets, Sculta wheel rigs, Garage UI cards, chase camera, particle/lamp emitters,
// audio synthesis hints, and live `?tune=1` FFI tuning sliders in 1:1 sync with Rust
// `sim/src/vehicle_blueprint.rs`.

export const TUNING_PATCH_LEN = 12;

export const DEFAULT_TUNING_PATCH = Object.freeze({
  frontArbScale: 1.0,
  rearArbScale: 1.0,
  damperBumpScale: 1.0,
  damperReboundScale: 1.0,
  awdRearBias: 0.62,
  countersteerAssist: 0.32,
  muLongScale: 1.0,
  muLatScale: 1.0,
  handbrakeDecouplesRear: true,
  lsdAccelLock: 0.58,
  rearBrakeScale: 1.0,
  coldPressureKpa: 195.0,
});

/**
 * Declarative UI slider/toggle descriptors for live `?tune=1` runtime iteration.
 * Ordered identically to the 12-lane `Float64Array` consumed by Rust
 * `VehicleTuningPatch::from_f64_slice`.
 */
export const TUNING_SLIDER_DEFS = Object.freeze([
  Object.freeze({
    index: 0,
    key: 'frontArbScale',
    snakeKey: 'front_arb_scale',
    label: 'Front ARB Stiffness',
    type: 'range',
    min: 0.2,
    max: 2.5,
    step: 0.05,
    unit: 'x',
    defaultValue: DEFAULT_TUNING_PATCH.frontArbScale,
  }),
  Object.freeze({
    index: 1,
    key: 'rearArbScale',
    snakeKey: 'rear_arb_scale',
    label: 'Rear ARB Stiffness',
    type: 'range',
    min: 0.2,
    max: 2.5,
    step: 0.05,
    unit: 'x',
    defaultValue: DEFAULT_TUNING_PATCH.rearArbScale,
  }),
  Object.freeze({
    index: 2,
    key: 'damperBumpScale',
    snakeKey: 'damper_bump_scale',
    label: 'Damper Bump',
    type: 'range',
    min: 0.3,
    max: 2.5,
    step: 0.05,
    unit: 'x',
    defaultValue: DEFAULT_TUNING_PATCH.damperBumpScale,
  }),
  Object.freeze({
    index: 3,
    key: 'damperReboundScale',
    snakeKey: 'damper_rebound_scale',
    label: 'Damper Rebound',
    type: 'range',
    min: 0.3,
    max: 2.5,
    step: 0.05,
    unit: 'x',
    defaultValue: DEFAULT_TUNING_PATCH.damperReboundScale,
  }),
  Object.freeze({
    index: 4,
    key: 'awdRearBias',
    snakeKey: 'awd_rear_bias',
    label: 'AWD Rear Torque Bias',
    type: 'range',
    min: 0.0,
    max: 1.0,
    step: 0.02,
    unit: '',
    defaultValue: DEFAULT_TUNING_PATCH.awdRearBias,
  }),
  Object.freeze({
    index: 5,
    key: 'countersteerAssist',
    snakeKey: 'countersteer_assist',
    label: 'Countersteer Assist',
    type: 'range',
    min: 0.0,
    max: 1.0,
    step: 0.02,
    unit: '',
    defaultValue: DEFAULT_TUNING_PATCH.countersteerAssist,
  }),
  Object.freeze({
    index: 6,
    key: 'muLongScale',
    snakeKey: 'mu_long_scale',
    label: 'Longitudinal Grip',
    type: 'range',
    min: 0.5,
    max: 1.8,
    step: 0.02,
    unit: 'x',
    defaultValue: DEFAULT_TUNING_PATCH.muLongScale,
  }),
  Object.freeze({
    index: 7,
    key: 'muLatScale',
    snakeKey: 'mu_lat_scale',
    label: 'Lateral Grip',
    type: 'range',
    min: 0.5,
    max: 1.8,
    step: 0.02,
    unit: 'x',
    defaultValue: DEFAULT_TUNING_PATCH.muLatScale,
  }),
  Object.freeze({
    index: 8,
    key: 'handbrakeDecouplesRear',
    snakeKey: 'handbrake_decouples_rear',
    label: 'Handbrake Decouples Rear',
    type: 'toggle',
    min: 0,
    max: 1,
    step: 1,
    unit: '',
    defaultValue: DEFAULT_TUNING_PATCH.handbrakeDecouplesRear,
  }),
  Object.freeze({
    index: 9,
    key: 'lsdAccelLock',
    snakeKey: 'lsd_accel_lock',
    label: '1.5-Way LSD Power Lock',
    type: 'range',
    min: 0.0,
    max: 0.85,
    step: 0.02,
    unit: '',
    defaultValue: DEFAULT_TUNING_PATCH.lsdAccelLock,
  }),
  Object.freeze({
    index: 10,
    key: 'rearBrakeScale',
    snakeKey: 'rear_brake_scale',
    label: 'Rear Trail-Brake Bias',
    type: 'range',
    min: 0.4,
    max: 1.8,
    step: 0.05,
    unit: 'x',
    defaultValue: DEFAULT_TUNING_PATCH.rearBrakeScale,
  }),
  Object.freeze({
    index: 11,
    key: 'coldPressureKpa',
    snakeKey: 'cold_pressure_kpa',
    label: 'Cold Tyre Pressure',
    type: 'range',
    min: 110,
    max: 280,
    step: 5,
    unit: 'kPa',
    defaultValue: DEFAULT_TUNING_PATCH.coldPressureKpa,
  }),
]);

function deepFreeze(obj) {
  if (obj && typeof obj === 'object' && !Object.isFrozen(obj)) {
    Object.freeze(obj);
    for (const value of Object.values(obj)) {
      deepFreeze(value);
    }
  }
  return obj;
}

// Total bolt-on steel, in preset order from sim/src/armor.rs.
export const ARMOR_KG = Object.freeze([58, 156, 262]);
export const ARMOR_NAMES = Object.freeze(['Interceptor', 'Bruiser', 'Juggernaut']);

/**
 * Canonical 6-vehicle visual, wheel-rig, Garage UI, audio, camera, and tuning manifests
 * keyed by vehicle slug ID.
 * `simSpecIndex` (0..5) and `wheelLayout` match `ALL_VEHICLE_SPECS` in
 * `sim/src/vehicle_blueprint.rs` 1:1.
 */
export const VEHICLE_MANIFESTS = deepFreeze({
  'asti-89': {
    id: 'asti-89',
    simSpecIndex: 0,
    name: "Rook XR '89",
    classTag: 'Group-B AWD',
    curbMassKg: 992,
    driveLabel: 'AWD',
    assets: {
      coachGlb: './vehicles/asti-89-coach.glb',
      bodyGlb: './car.glb',
      lod1Glb: './car-lod1.glb',
      wheelGlb: './knobby-wheel.glb',
      armorGlb: './vehicles/race-kit.glb',
      thumbImg: './textures/vehicles/asti-89/thumb.webp',
      isScultaRig: false,
    },
    wheelLayout: {
      frontX: 1.220911,
      rearX: -1.300981,
      frontHalfTrack: 0.717421,
      rearHalfTrack: 0.736017,
      radiusM: 0.305,
      widthM: 0.225,
      rimRadiusM: 0.224,
      maxDroopM: -0.15,
      maxBumpM: 0.145,
    },
    livery: {
      number: '88',
      paintHex: '#72191f',
      accentHex: '#f5f2ea',
      name: 'Oxblood Bruiser',
      tagline: 'Group-B AWD turbo gravel scalpel',
    },
    garageStats: {
      speed: 82,
      agility: 88,
      mud: 82,
      jumps: 74,
      derby: 54,
    },
    strengths: [
      'Explosive 38/62 AWD loose-dirt launches',
      'Crisp fly-off handbrake & neutral rally drift',
      'Turbo anti-lag snaps cleanly out of hairpins',
    ],
    weaknesses: [
      'Outrun on long open straights by V8 & aero coupes',
      'Light 992 kg chassis bullied in heavy derby rams',
    ],
    visualScale: [1.0, 1.0, 1.0],
    chaseCamera: {
      dist: 6.2,
      height: 1.95,
      lookAheadY: 0.72,
    },
    emitters: {
      exhausts: [[-2.112, .47, .211], [-2.112, .565, .211]],
      headlamps: [
        [1.85, 0.57, 0.65],
        [1.85, -0.57, 0.65],
      ],
      taillamps: [
        [-1.88, 0.62, 0.7],
        [-1.88, -0.62, 0.7],
      ],
    },
    audio: {
      cylinders: 4,
      basePitchHz: 46,
      turboWhine: 0.72,
      exhaustRasp: 0.58,
    },
    defaultTuning: {
      frontArbScale: 1.0,
      rearArbScale: 1.0,
      damperBumpScale: 1.0,
      damperReboundScale: 1.0,
      awdRearBias: 0.62,
      countersteerAssist: 0.32,
      muLongScale: 1.0,
      muLatScale: 1.0,
      handbrakeDecouplesRear: true,
      lsdAccelLock: 0.58,
      rearBrakeScale: 1.0,
      coldPressureKpa: 195.0,
    },
  },
  'ironclad-v8': {
    id: 'ironclad-v8',
    simSpecIndex: 1,
    name: "Ironclad V8 '78",
    classTag: 'RWD Muscle',
    curbMassKg: 1420,
    driveLabel: 'RWD',
    assets: {
      coachGlb: './vehicles/ironclad-v8-coach.glb',
      bodyGlb: './vehicles/ironclad-v8.glb',
      lod1Glb: './vehicles/ironclad-v8.glb',
      wheelGlb: './knobby-wheel.glb',
      wheelRimGlb: './vehicles/ironclad-v8-rim.glb',
      armorGlb: './vehicles/race-kit.glb',
      textureDir: './textures/vehicles/ironclad-v8',
      thumbImg: './textures/vehicles/ironclad-v8/thumb.webp',
      rimOuterAxis: '+Z',
      useFlatDecalPlate: true,
      clearcoat: 0.78,
      isScultaRig: true,
    },
    wheelLayout: {
      frontX: 1.36,
      rearX: -1.42,
      frontHalfTrack: 0.8,
      rearHalfTrack: 0.82,
      radiusM: 0.332,
      widthM: 0.255,
      rimRadiusM: 0.215,
      maxDroopM: -0.14,
      maxBumpM: 0.135,
    },
    livery: {
      number: '44',
      paintHex: '#b84a1e',
      accentHex: '#222428',
      name: 'Burnt Orange & Charcoal',
      tagline: '680 N·m blown big-block muscle fastback',
    },
    garageStats: {
      speed: 92,
      agility: 68,
      mud: 56,
      jumps: 58,
      derby: 82,
    },
    strengths: [
      'Blistering 680 N·m V8 top-end beats Rook on straights',
      'Heavy 1,420 kg steel fastback derby punch',
      'Smoky 1.5-way LSD power-oversteer drifts',
    ],
    weaknesses: [
      'RWD wheelspin off loose dirt standing launches',
      'Stiff leaf-spring rear over big tabletop jumps',
    ],
    visualScale: [1.0, 1.0, 1.0],
    driverEyeM: [-0.33, 1.14, -0.34],
    chaseCamera: {
      dist: 6.7,
      height: 2.05,
      lookAheadY: 0.76,
    },
    emitters: {
      exhausts: [[-.742, .898, .222], [-.832, .898, .222], [-.742, -.898, .222], [-.832, -.898, .222]],
      headlamps: [
        [2.26, 0.66, 0.64],
        [2.26, -0.66, 0.64],
      ],
      taillamps: [
        [-2.24, 0.68, 0.68],
        [-2.24, -0.68, 0.68],
      ],
    },
    audio: {
      cylinders: 8,
      basePitchHz: 34,
      turboWhine: 0.0,
      exhaustRasp: 0.85,
    },
    defaultTuning: {
      frontArbScale: 1.0,
      rearArbScale: 1.0,
      damperBumpScale: 1.0,
      damperReboundScale: 1.0,
      awdRearBias: 1.0,
      countersteerAssist: 0.35,
      muLongScale: 1.0,
      muLatScale: 1.0,
      handbrakeDecouplesRear: false,
      lsdAccelLock: 0.7,
      rearBrakeScale: 1.0,
      coldPressureKpa: 195.0,
    },
  },
  'sierra-4x4': {
    id: 'sierra-4x4',
    simSpecIndex: 2,
    name: 'Sierra 4x4 Bruiser',
    classTag: 'Lifted 4x4',
    curbMassKg: 1880,
    driveLabel: '4x4',
    assets: {
      coachGlb: './vehicles/sierra-4x4-coach.glb',
      bodyGlb: './vehicles/sierra-4x4.glb',
      lod1Glb: './vehicles/sierra-4x4.glb',
      wheelGlb: './knobby-wheel.glb',
      wheelRimGlb: './vehicles/sierra-4x4-rim.glb',
      armorGlb: './vehicles/race-kit.glb',
      textureDir: './textures/vehicles/sierra-4x4',
      thumbImg: './textures/vehicles/sierra-4x4/thumb.webp',
      rimOuterAxis: '-Z',
      useFlatDecalPlate: true,
      clearcoat: 0.45,
      isScultaRig: true,
    },
    wheelLayout: {
      frontX: 1.56,
      rearX: -1.56,
      frontHalfTrack: 0.88,
      rearHalfTrack: 0.89,
      radiusM: 0.39,
      widthM: 0.305,
      rimRadiusM: 0.228,
      maxDroopM: -0.22,
      maxBumpM: 0.21,
    },
    livery: {
      number: '12',
      paintHex: '#3d4730',
      accentHex: '#a38f6b',
      name: 'Olive Drab & Desert Tan',
      tagline: 'Lifted solid-axle mud & pond juggernaut',
    },
    garageStats: {
      speed: 56,
      agility: 52,
      mud: 98,
      jumps: 84,
      derby: 92,
    },
    strengths: [
      'Unstoppable 4x4 Torsen + locked rear spool in deep mud',
      '430 mm solid-axle travel & towering 0.39 m mud tyres',
      'Crushing 1,880 kg demolition momentum',
    ],
    weaknesses: [
      'High pickup aero drag caps open-straight top speed',
      'Heavy wheelbase inertia through tight chicanes',
    ],
    visualScale: [1.0, 1.0, 1.0],
    driverEyeM: [0.20, 1.57, -0.36],
    chaseCamera: {
      dist: 7.4,
      height: 2.55,
      lookAheadY: 1.05,
    },
    emitters: {
      exhausts: [[-2.46, .56, .41], [-2.46, -.56, .41]],
      headlamps: [
        [2.42, 0.74, 0.98],
        [2.42, -0.74, 0.98],
      ],
      taillamps: [
        [-2.42, 0.78, 1.02],
        [-2.42, -0.78, 1.02],
      ],
    },
    audio: {
      cylinders: 8,
      basePitchHz: 28,
      turboWhine: 0.42,
      exhaustRasp: 0.76,
    },
    defaultTuning: {
      frontArbScale: 1.0,
      rearArbScale: 1.0,
      damperBumpScale: 1.0,
      damperReboundScale: 1.0,
      awdRearBias: 0.5,
      countersteerAssist: 0.3,
      muLongScale: 1.0,
      muLatScale: 1.0,
      handbrakeDecouplesRear: false,
      lsdAccelLock: 0.78,
      rearBrakeScale: 1.0,
      coldPressureKpa: 175.0,
    },
  },
  'dune-viper-92': {
    id: 'dune-viper-92',
    simSpecIndex: 3,
    name: "Dune Viper '92",
    classTag: 'Baja Sand Rail',
    curbMassKg: 740,
    driveLabel: 'RR',
    assets: {
      coachGlb: './vehicles/dune-viper-92-coach.glb',
      bodyGlb: './vehicles/dune-viper-92.glb',
      lod1Glb: './vehicles/dune-viper-92.glb',
      wheelGlb: './knobby-wheel.glb',
      wheelRimGlb: './vehicles/dune-viper-92-rim.glb',
      armorGlb: './vehicles/race-kit.glb',
      textureDir: './textures/vehicles/dune-viper-92',
      thumbImg: './textures/vehicles/dune-viper-92/thumb.webp',
      rimOuterAxis: '-Z',
      useFlatDecalPlate: false,
      clearcoat: 0.45,
      isScultaRig: true,
    },
    wheelLayout: {
      frontX: 1.38,
      rearX: -1.24,
      frontHalfTrack: 0.86,
      rearHalfTrack: 0.88,
      radiusM: 0.355,
      widthM: 0.265,
      rimRadiusM: 0.215,
      maxDroopM: -0.23,
      maxBumpM: 0.23,
    },
    livery: {
      number: '07',
      paintHex: '#d18f24',
      accentHex: '#b8bcc4',
      name: 'Desert Ochre & Alloy',
      tagline: '740 kg 8,400 RPM Baja stunt sand rail',
    },
    garageStats: {
      speed: 78,
      agility: 96,
      mud: 64,
      jumps: 99,
      derby: 30,
    },
    strengths: [
      '460 mm Baja bypass travel cushions huge tabletop landings',
      'Featherweight 740 kg chassis with razor-sharp rally rack',
      'Screaming 8,400 RPM rear flat-6 with wide rollover-proof stance',
    ],
    weaknesses: [
      'Glass cannon in heavy demolition derby collisions',
      'Open-frame aero trails coupes on long open straights',
    ],
    visualScale: [1.0, 1.0, 1.0],
    driverEyeM: [-.275, 1.18, -.35],
    chaseCamera: {
      dist: 6.1,
      height: 1.9,
      lookAheadY: 0.7,
    },
    emitters: {
      exhausts: [[-1.594, .222, .974], [-1.594, -.222, .974]],
      headlamps: [
        [1.76, 0.34, 0.72],
        [1.76, -0.34, 0.72],
      ],
      taillamps: [
        [-1.78, 0.44, 0.82],
        [-1.78, -0.44, 0.82],
      ],
    },
    audio: {
      cylinders: 6,
      basePitchHz: 56,
      turboWhine: 0.0,
      exhaustRasp: 0.92,
    },
    defaultTuning: {
      frontArbScale: 1.0,
      rearArbScale: 1.0,
      damperBumpScale: 1.0,
      damperReboundScale: 1.0,
      awdRearBias: 1.0,
      countersteerAssist: 0.36,
      muLongScale: 1.0,
      muLatScale: 1.0,
      handbrakeDecouplesRear: false,
      lsdAccelLock: 0.62,
      rearBrakeScale: 1.0,
      coldPressureKpa: 165.0,
    },
  },
  'bison-v8-74': {
    id: 'bison-v8-74',
    simSpecIndex: 4,
    name: "Bison V8 '74",
    classTag: 'Derby Panel Van',
    curbMassKg: 2050,
    driveLabel: 'RWD',
    assets: {
      coachGlb: './vehicles/bison-v8-74-coach.glb',
      bodyGlb: './vehicles/bison-v8-74.glb',
      lod1Glb: './vehicles/bison-v8-74.glb',
      wheelGlb: './knobby-wheel.glb',
      wheelRimGlb: './vehicles/bison-v8-74-rim.glb',
      armorGlb: './vehicles/race-kit.glb',
      textureDir: './textures/vehicles/bison-v8-74',
      thumbImg: './textures/vehicles/bison-v8-74/thumb.webp',
      rimOuterAxis: '-Z',
      useFlatDecalPlate: true,
      clearcoat: 0.32,
      isScultaRig: true,
    },
    wheelLayout: {
      frontX: 1.48,
      rearX: -1.46,
      frontHalfTrack: 0.88,
      rearHalfTrack: 0.89,
      radiusM: 0.34,
      widthM: 0.265,
      rimRadiusM: 0.215,
      maxDroopM: -0.165,
      maxBumpM: 0.16,
    },
    livery: {
      number: '99',
      paintHex: '#3d807d',
      accentHex: '#ccc0a3',
      name: 'Vintage Turquoise & Cream',
      tagline: '2-ton armored demolition derby panel van',
    },
    garageStats: {
      speed: 50,
      agility: 46,
      mud: 66,
      jumps: 52,
      derby: 99,
    },
    strengths: [
      'Heaviest 2,050 kg demolition derby wrecking ball',
      '630 N·m big-block V8 ramming torque & 75% locking rear LSD',
      'Towering 2.08 m reinforced steel panel-van shell',
    ],
    weaknesses: [
      'Brick-wall slab aerodynamics (CdA 1.72) limit top speed',
      'Tall center of gravity brings heavy body roll & wide turns',
    ],
    visualScale: [1.0, 1.0, 1.0],
    driverEyeM: [1.00, 1.57, -0.39],
    chaseCamera: {
      dist: 7.7,
      height: 2.75,
      lookAheadY: 1.18,
    },
    emitters: {
      exhausts: [[-.848, .733, .305], [-.728, .733, .305], [-.848, -.733, .305], [-.728, -.733, .305]],
      headlamps: [
        [2.32, 0.72, 0.88],
        [2.32, -0.72, 0.88],
      ],
      taillamps: [
        [-2.36, 0.82, 0.96],
        [-2.36, -0.82, 0.96],
      ],
    },
    audio: {
      cylinders: 8,
      basePitchHz: 26,
      turboWhine: 0.0,
      exhaustRasp: 0.88,
    },
    defaultTuning: {
      frontArbScale: 1.0,
      rearArbScale: 1.0,
      damperBumpScale: 1.0,
      damperReboundScale: 1.0,
      awdRearBias: 1.0,
      countersteerAssist: 0.32,
      muLongScale: 1.0,
      muLatScale: 1.0,
      handbrakeDecouplesRear: false,
      lsdAccelLock: 0.75,
      rearBrakeScale: 1.0,
      coldPressureKpa: 210.0,
    },
  },
  'valkyrie-85': {
    id: 'valkyrie-85',
    simSpecIndex: 5,
    name: "Valkyrie '85",
    classTag: 'Group-B Mid-Engine',
    curbMassKg: 1080,
    driveLabel: 'MR',
    assets: {
      coachGlb: './vehicles/valkyrie-85-coach.glb',
      bodyGlb: './vehicles/valkyrie-85.glb',
      lod1Glb: './vehicles/valkyrie-85.glb',
      wheelGlb: './knobby-wheel.glb',
      wheelRimGlb: './vehicles/valkyrie-85-rim.glb',
      armorGlb: './vehicles/race-kit.glb',
      textureDir: './textures/vehicles/valkyrie-85',
      thumbImg: './textures/vehicles/valkyrie-85/thumb.webp',
      rimOuterAxis: '-Z',
      useFlatDecalPlate: false,
      clearcoat: 0.92,
      isScultaRig: true,
    },
    wheelLayout: {
      frontX: 1.28,
      rearX: -1.26,
      frontHalfTrack: 0.8,
      rearHalfTrack: 0.84,
      radiusM: 0.31,
      widthM: 0.245,
      rimRadiusM: 0.22,
      maxDroopM: -0.145,
      maxBumpM: 0.14,
    },
    livery: {
      number: '21',
      paintHex: '#1f408a',
      accentHex: '#dce0e6',
      name: 'Motorsport Cobalt & White',
      tagline: 'Mid-engine Group-B aero apex weapon',
    },
    garageStats: {
      speed: 99,
      agility: 94,
      mud: 44,
      jumps: 48,
      derby: 46,
    },
    strengths: [
      'Fastest outright aero top speed & Group-B wing downforce',
      'Mid-engine wedge balance with 1.03 lateral grip & active airbrake',
      'Screaming 8,200 RPM twin-cam forced-induction pull',
    ],
    weaknesses: [
      'Low 19 cm belly & RWD struggle in deep wet mud',
      'Firm short-travel suspension bottoms out on harsh drops',
    ],
    visualScale: [1.0, 1.0, 1.0],
    driverEyeM: [-0.20, 1.04, -0.34],
    chaseCamera: {
      dist: 6.3,
      height: 1.82,
      lookAheadY: 0.66,
    },
    emitters: {
      exhausts: [[-1.91, .105, .268], [-1.91, -.105, .268]],
      headlamps: [
        [2.08, 0.62, 0.56],
        [2.08, -0.62, 0.56],
      ],
      taillamps: [
        [-2.02, 0.68, 0.62],
        [-2.02, -0.68, 0.62],
      ],
    },
    audio: {
      cylinders: 6,
      basePitchHz: 52,
      turboWhine: 0.64,
      exhaustRasp: 0.74,
    },
    defaultTuning: {
      frontArbScale: 1.0,
      rearArbScale: 1.0,
      damperBumpScale: 1.0,
      damperReboundScale: 1.0,
      awdRearBias: 1.0,
      countersteerAssist: 0.34,
      muLongScale: 1.0,
      muLatScale: 1.0,
      handbrakeDecouplesRear: false,
      lsdAccelLock: 0.65,
      rearBrakeScale: 1.0,
      coldPressureKpa: 195.0,
    },
  },
});

const LEGACY_ID_ALIASES = Object.freeze({
  'asti-stradale-89': 'asti-89',
});

/**
 * Look up a vehicle manifest by slug ID (supports legacy aliases and falls back to `'asti-89'`).
 */
export function getVehicleManifest(id) {
  if (typeof id === 'string') {
    if (Object.prototype.hasOwnProperty.call(VEHICLE_MANIFESTS, id)) {
      return VEHICLE_MANIFESTS[id];
    }
    if (Object.prototype.hasOwnProperty.call(LEGACY_ID_ALIASES, id)) {
      return VEHICLE_MANIFESTS[LEGACY_ID_ALIASES[id]];
    }
  }
  return VEHICLE_MANIFESTS['asti-89'];
}

/**
 * Return all registered vehicle manifests sorted by `simSpecIndex`.
 */
export function listVehicleManifests() {
  return Object.values(VEHICLE_MANIFESTS).sort((a, b) => a.simSpecIndex - b.simSpecIndex);
}

function readFiniteNumber(patch, camelKey, snakeKey, fallback) {
  if (!patch || typeof patch !== 'object') {
    return fallback;
  }
  const raw =
    patch[camelKey] !== undefined
      ? patch[camelKey]
      : patch[snakeKey] !== undefined
        ? patch[snakeKey]
        : fallback;
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : fallback;
}

function readBoolFlag(patch, camelKey, snakeKey, fallback) {
  if (!patch || typeof patch !== 'object') {
    return fallback;
  }
  const raw =
    patch[camelKey] !== undefined
      ? patch[camelKey]
      : patch[snakeKey] !== undefined
        ? patch[snakeKey]
        : fallback;
  if (typeof raw === 'boolean') {
    return raw;
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw >= 0.5;
  }
  return fallback;
}

/**
 * Pack a tuning patch object into the exact 12-lane `Float64Array` consumed by
 * Rust `VehicleTuningPatch::from_f64_slice`.
 */
export function encodeTuningPatch(patch = DEFAULT_TUNING_PATCH) {
  const out = new Float64Array(TUNING_PATCH_LEN);
  out[0] = readFiniteNumber(patch, 'frontArbScale', 'front_arb_scale', DEFAULT_TUNING_PATCH.frontArbScale);
  out[1] = readFiniteNumber(patch, 'rearArbScale', 'rear_arb_scale', DEFAULT_TUNING_PATCH.rearArbScale);
  out[2] = readFiniteNumber(patch, 'damperBumpScale', 'damper_bump_scale', DEFAULT_TUNING_PATCH.damperBumpScale);
  out[3] = readFiniteNumber(
    patch,
    'damperReboundScale',
    'damper_rebound_scale',
    DEFAULT_TUNING_PATCH.damperReboundScale,
  );
  out[4] = readFiniteNumber(patch, 'awdRearBias', 'awd_rear_bias', DEFAULT_TUNING_PATCH.awdRearBias);
  out[5] = readFiniteNumber(
    patch,
    'countersteerAssist',
    'countersteer_assist',
    DEFAULT_TUNING_PATCH.countersteerAssist,
  );
  out[6] = readFiniteNumber(patch, 'muLongScale', 'mu_long_scale', DEFAULT_TUNING_PATCH.muLongScale);
  out[7] = readFiniteNumber(patch, 'muLatScale', 'mu_lat_scale', DEFAULT_TUNING_PATCH.muLatScale);
  out[8] = readBoolFlag(
    patch,
    'handbrakeDecouplesRear',
    'handbrake_decouples_rear',
    DEFAULT_TUNING_PATCH.handbrakeDecouplesRear,
  )
    ? 1.0
    : 0.0;
  out[9] = readFiniteNumber(patch, 'lsdAccelLock', 'lsd_accel_lock', DEFAULT_TUNING_PATCH.lsdAccelLock);
  out[10] = readFiniteNumber(patch, 'rearBrakeScale', 'rear_brake_scale', DEFAULT_TUNING_PATCH.rearBrakeScale);
  out[11] = readFiniteNumber(patch, 'coldPressureKpa', 'cold_pressure_kpa', DEFAULT_TUNING_PATCH.coldPressureKpa);
  return out;
}
