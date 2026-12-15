// Generic, data-driven Audio Cue Registry, Layered Event Bus, Voice Pool,
// 3D Spatializer, and Dynamic Context Mix Snapshots for TOTALLED.
//
// Adding a new sound to the game requires ONLY a declarative cue entry in
// AUDIO_CUES (or calling `bus.registerCue(id, def)`) and `audio.emit(id, payload)`.

const clamp01 = (x) => Math.max(0, Math.min(1, Number(x) || 0));
const clampRange = (x, lo, hi) => Math.max(lo, Math.min(hi, Number(x) || 0));
const lerp = (a, b, t) => a + (b - a) * t;

function evalRange(val, intensity = 0.5, jitter = false) {
  if (Array.isArray(val)) {
    const lo = val[0], hi = val[1];
    return jitter ? lo + Math.random() * (hi - lo) : lerp(lo, hi, clamp01(intensity));
  }
  return Number(val) || 0;
}

// Declarative context mix snapshots (interpolated smoothly by gameplay state)
export const MIX_SNAPSHOTS = Object.freeze({
  garage: Object.freeze({
    engine: 0.86, tyres: 0.0, impact: 0.65, scrape: 0.0, weather: 0.18, thunder: 0.30, mech: 0.92, world: 0.30, ui: 1.0,
    spacePreset: 'garage', spaceWet: 0.34,
  }),
  race_exterior: Object.freeze({
    engine: 1.0, tyres: 1.0, impact: 1.0, scrape: 1.0, weather: 1.0, thunder: 1.0, mech: 1.0, world: 1.0, ui: 1.0,
    spacePreset: 'valley', spaceWet: 0.28,
  }),
  race_cockpit: Object.freeze({
    engine: 0.96, tyres: 0.86, impact: 0.88, scrape: 0.78, weather: 0.88, thunder: 0.78, mech: 1.08, world: 0.48, ui: 1.0,
    spacePreset: 'cabin', spaceWet: 0.16,
  }),
  airborne: Object.freeze({
    engine: 0.96, tyres: 0.12, impact: 1.0, scrape: 0.0, weather: 1.24, thunder: 1.0, mech: 0.92, world: 1.05, ui: 1.0,
    spacePreset: 'valley', spaceWet: 0.32,
  }),
  damaged_critical: Object.freeze({
    engine: 0.94, tyres: 0.96, impact: 1.04, scrape: 1.0, weather: 0.95, thunder: 1.0, mech: 1.18, world: 0.88, ui: 1.0,
    spacePreset: 'valley', spaceWet: 0.28,
  }),
  replay_slowmo: Object.freeze({
    engine: 0.88, tyres: 0.90, impact: 1.05, scrape: 0.85, weather: 0.72, thunder: 0.90, mech: 0.85, world: 0.78, ui: 0.55,
    spacePreset: 'valley', spaceWet: 0.36,
  }),
});

export const DEFAULT_USER_MIX = Object.freeze({
  master: 0.85,
  engine: 1.0,
  tyres: 1.0,
  impacts: 1.0,
  weather: 1.0,
  ui: 0.9,
});

// Master dynamic range presets for Headphones, Speakers, and late-night listening.
export const DYNAMIC_RANGE_PRESETS = Object.freeze({
  headphones: Object.freeze({
    label: 'Headphones',
    threshold: -14,
    knee: 9,
    ratio: 3.0,
    attack: 0.006,
    release: 0.16,
    concussionDepth: 1.0,
    spaceBoost: 1.0,
  }),
  speakers: Object.freeze({
    label: 'Speakers',
    threshold: -11,
    knee: 7,
    ratio: 4.0,
    attack: 0.005,
    release: 0.14,
    concussionDepth: 0.85,
    spaceBoost: 0.90,
  }),
  night: Object.freeze({
    label: 'Night Mode',
    threshold: -22,
    knee: 12,
    ratio: 6.5,
    attack: 0.003,
    release: 0.12,
    concussionDepth: 0.45,
    spaceBoost: 0.78,
  }),
});

// Complete declarative cue library: multi-timescale layering, material routing,
// automatic cabin low-pass, sidechain ducking, and recorded material tails.
export const BUILTIN_AUDIO_CUES = Object.freeze({
  'garage.pin': {
    bus: 'ui', cooldownMs: 38, maxVoices: 3, priority: 7, spaceSend: 0.12,
    layers: [{ sample: 'garage_pin', gain: 0.34, pitch: [0.92, 1.04] }],
  },
  'garage.stamp': {
    bus: 'ui', cooldownMs: 50, maxVoices: 4, priority: 7, spaceSend: 0.22,
    layers: [
      { sample: 'garage_stamp', gain: 0.48, pitch: [0.86, 0.99] },
      { sample: 'garage_paper', gain: 0.23, delay: 0.018, panJitter: 0.12 },
    ],
  },
  'garage.paper': {
    bus: 'ui', cooldownMs: 42, maxVoices: 4, priority: 7, spaceSend: 0.09,
    layers: [
      { sample: 'garage_paper', gain: 0.27, pitch: [1.04, 1.2] },
      { sample: 'garage_pin', gain: 0.26, delay: 0.032 },
    ],
  },
  'garage.latch': {
    bus: 'ui', cooldownMs: 45, maxVoices: 2, priority: 7, spaceSend: 0.25,
    layers: [{ sample: 'garage_latch', gain: 0.36, pitch: [0.89, 1.04] }],
  },
  'garage.rev': {
    bus: 'engine', cooldownMs: 95, maxVoices: 1, priority: 6, spaceSend: 0.32,
    layers: [{ sample: 'garage_rev', gain: 0.29, maxDur: 0.72 }],
  },
  'garage.launch': {
    bus: 'engine', cooldownMs: 400, maxVoices: 2, priority: 9, spaceSend: 0.38,
    layers: [
      { sample: 'starter_crank', gain: 0.43, maxDur: 0.67 },
      { sample: 'garage_rev', gain: 0.52, delay: 0.28, maxDur: 1.12 },
    ],
  },
  // --- 1. Material-Aware Collisions (3-Timescale Onset + Mass Body + Debris Tail) ---
  'impact.metal': {
    bus: 'impact', cooldownMs: 80, maxVoices: 4, priority: 9,
    duckDb: [0, 5.5], duckMinIntensity: 0.42, spaceSend: 0.28, cabinLpHz: 1550,
    layers: [
      { sample: 'crash_metal_light', gain: [0.42, 0.74], pitch: [0.93, 1.08], maxIntensity: 0.38 },
      { sample: 'crash_metal_med', gain: [0.54, 0.86], pitch: [0.92, 1.07], minIntensity: 0.38, maxIntensity: 0.78 },
      { sample: 'crash_metal_heavy', gain: [0.76, 0.98], pitch: [0.89, 1.03], minIntensity: 0.78 },
      { sample: 'debris_metal_tail', gain: [0.09, 0.21], pitch: [0.90, 1.12], delay: [0.075, 0.12], minIntensity: 0.46, panJitter: 0.32, spaceMul: 0.75 },
    ],
  },
  'impact.concrete': {
    bus: 'impact', cooldownMs: 80, maxVoices: 4, priority: 9,
    duckDb: [0, 6.0], duckMinIntensity: 0.40, spaceSend: 0.30, cabinLpHz: 1500,
    layers: [
      { sample: 'crash_concrete', gain: [0.50, 0.96], pitch: [0.92, 1.06] },
      { sample: 'crash_metal_heavy', gain: [0.30, 0.64], pitch: [0.90, 1.02], delay: 0.012, minIntensity: 0.70 },
      { sample: 'debris_metal_tail', gain: [0.09, 0.21], pitch: [0.90, 1.12], delay: [0.08, 0.12], minIntensity: 0.48, panJitter: 0.30 },
    ],
  },
  'impact.tyre': {
    bus: 'impact', cooldownMs: 85, maxVoices: 3, priority: 8,
    duckDb: [0, 3.2], duckMinIntensity: 0.55, spaceSend: 0.16, cabinLpHz: 1200,
    layers: [
      { sample: 'crash_tyre', gain: [0.46, 0.88], pitch: [0.92, 1.06], lpHz: 1900 },
    ],
  },
  'impact.car': {
    bus: 'impact', cooldownMs: 80, maxVoices: 4, priority: 9,
    duckDb: [0, 6.0], duckMinIntensity: 0.40, spaceSend: 0.28, cabinLpHz: 1550,
    layers: [
      { sample: 'crash_metal_light', gain: [0.45, 0.74], pitch: [0.93, 1.08], maxIntensity: 0.36 },
      { sample: 'crash_metal_med', gain: [0.56, 0.88], pitch: [0.92, 1.06], minIntensity: 0.36, maxIntensity: 0.74 },
      { sample: 'crash_metal_heavy', gain: [0.78, 0.98], pitch: [0.89, 1.03], minIntensity: 0.74 },
      { sample: 'debris_metal_tail', gain: [0.09, 0.21], pitch: [0.88, 1.12], delay: [0.075, 0.12], minIntensity: 0.44, panJitter: 0.35 },
    ],
  },
  'impact.post': {
    bus: 'impact', cooldownMs: 85, maxVoices: 3, priority: 7,
    duckDb: [0, 2.5], duckMinIntensity: 0.60, spaceSend: 0.22, cabinLpHz: 1700,
    layers: [
      { sample: 'crash_post_wood', gain: [0.46, 0.86], pitch: [0.90, 1.12] },
    ],
  },
  'impact.steel': {
    bus: 'impact', cooldownMs: 80, maxVoices: 4, priority: 9,
    duckDb: [0, 5.2], duckMinIntensity: 0.45, spaceSend: 0.32, cabinLpHz: 1650,
    layers: [
      { sample: 'crash_steel_struct', gain: [0.52, 0.95], pitch: [0.90, 1.08] },
      { sample: 'debris_metal_tail', gain: [0.09, 0.21], pitch: [0.90, 1.12], delay: [0.08, 0.13], minIntensity: 0.45, panJitter: 0.32 },
    ],
  },
  'impact.ground': {
    bus: 'impact', cooldownMs: 110, maxVoices: 3, priority: 8,
    duckDb: [0, 3.8], duckMinIntensity: 0.55, spaceSend: 0.18, cabinLpHz: 1400,
    layers: [
      { sample: 'crash_skidplate', gain: [0.48, 0.92], pitch: [0.90, 1.08] },
    ],
  },
  'impact.hay': {
    bus: 'impact', cooldownMs: 130, maxVoices: 3, priority: 5,
    spaceSend: 0.14, cabinLpHz: 1800,
    layers: [
      { sample: 'crash_hay', gain: [0.32, 0.72], pitch: [0.90, 1.12] },
    ],
  },
  'impact.rival_crash': {
    bus: 'impact', cooldownMs: 120, maxVoices: 3, priority: 6,
    spaceSend: 0.36, cabinLpHz: 1500, maxDistM: 64,
    layers: [
      { sample: 'crash_metal_med', gain: [0.38, 0.72], pitch: [0.90, 1.10], maxIntensity: 0.58 },
      { sample: 'crash_metal_heavy', gain: [0.56, 0.86], pitch: [0.88, 1.06], minIntensity: 0.58 },
      { sample: 'debris_metal_tail', gain: [0.09, 0.21], pitch: [0.88, 1.12], delay: 0.08, minIntensity: 0.50 },
    ],
  },

  // --- 2. Glass & Detaching Body Parts (Synced 1:1 to Rust doors/bumpers/mirrors/glazing) ---
  'glass.crack': {
    bus: 'impact', cooldownMs: 90, maxVoices: 2, priority: 7,
    spaceSend: 0.10, cabinLpHz: 6000,
    layers: [
      { sample: 'glass_crack', gain: [0.46, 0.62], pitch: [0.95, 1.08] },
    ],
  },
  'glass.shatter': {
    bus: 'impact', cooldownMs: 110, maxVoices: 3, priority: 8,
    duckDb: 2.2, spaceSend: 0.18, cabinLpHz: 7500,
    layers: [
      { sample: 'glass_shatter', gain: [0.52, 0.74], pitch: [0.93, 1.08] },
    ],
  },
  'part.door_detach': {
    bus: 'impact', cooldownMs: 140, maxVoices: 3, priority: 8,
    duckDb: 2.4, spaceSend: 0.24, cabinLpHz: 1850,
    layers: [
      { sample: 'part_snap_metal', gain: [0.56, 0.84], pitch: [0.90, 1.08] },
      { sample: 'debris_metal_tail', gain: [0.09, 0.21], pitch: [0.86, 1.08], delay: [0.09, 0.15], panJitter: 0.30 },
    ],
  },
  'part.bumper_loose': {
    bus: 'impact', cooldownMs: 160, maxVoices: 2, priority: 7,
    spaceSend: 0.20, cabinLpHz: 1800,
    layers: [
      { sample: 'part_snap_metal', gain: [0.36, 0.60], pitch: [0.96, 1.12] },
    ],
  },
  'part.bumper_detach': {
    bus: 'impact', cooldownMs: 160, maxVoices: 2, priority: 8,
    duckDb: 2.2, spaceSend: 0.24, cabinLpHz: 1800,
    layers: [
      { sample: 'part_snap_metal', gain: [0.58, 0.86], pitch: [0.86, 1.02] },
      { sample: 'debris_metal_tail', gain: [0.09, 0.21], pitch: [0.84, 1.04], delay: 0.11, panJitter: 0.28 },
    ],
  },
  'part.mirror_snap': {
    bus: 'impact', cooldownMs: 120, maxVoices: 2, priority: 6,
    spaceSend: 0.12, cabinLpHz: 2600,
    layers: [
      { sample: 'part_plastic_snap', gain: [0.40, 0.62], pitch: [0.94, 1.12] },
    ],
  },

  // --- 3. Mechanical & Tyre Failures + Jumps ---
  'tyre.blowout': {
    bus: 'mech', cooldownMs: 220, maxVoices: 2, priority: 9,
    duckDb: 3.5, spaceSend: 0.24, cabinLpHz: 2400,
    layers: [
      { sample: 'tyre_blowout', gain: [0.64, 0.90], pitch: [0.92, 1.08] },
    ],
  },
  'mech.shaft_snap': {
    bus: 'mech', cooldownMs: 260, maxVoices: 2, priority: 9,
    duckDb: 3.2, spaceSend: 0.22, cabinLpHz: 2400,
    layers: [
      { sample: 'shaft_snap', gain: [0.64, 0.88], pitch: [0.92, 1.06] },
    ],
  },
  'mech.engine_seize': {
    bus: 'mech', cooldownMs: 800, maxVoices: 1, priority: 10,
    duckDb: 4.0, spaceSend: 0.24, cabinLpHz: 2600,
    layers: [
      { sample: 'engine_seize', gain: [0.68, 0.92], pitch: [0.94, 1.04] },
    ],
  },
  'mech.shift_clunk': {
    bus: 'mech', cooldownMs: 170, maxVoices: 2, priority: 5,
    spaceSend: 0.08, cabinLpHz: 4200,
    layers: [
      { sample: 'gear_shift_clunk', gain: [0.42, 0.62], pitch: [0.92, 1.08] },
    ],
  },
  'mech.turbo_flutter': {
    bus: 'mech', cooldownMs: 360, maxVoices: 2, priority: 6,
    spaceSend: 0.14, cabinLpHz: 4200,
    layers: [
      { sample: 'turbo_flutter', gain: [0.15, 0.28], pitch: [0.94, 1.08] },
    ],
  },
  'mech.backfire': {
    bus: 'mech', cooldownMs: 180, maxVoices: 3, priority: 7,
    spaceSend: 0.32, cabinLpHz: 2200,
    layers: [
      { sample: 'backfire_pop', gain: [0.23, 0.42], pitch: [0.90, 1.12] },
    ],
  },
  'mech.starter': {
    bus: 'mech', cooldownMs: 500, maxVoices: 1, priority: 7,
    spaceSend: 0.36, cabinLpHz: 3200,
    layers: [
      { sample: 'starter_crank', gain: [0.38, 0.52], pitch: [0.96, 1.04], maxDur: 1.2 },
    ],
  },
  'jump.landing': {
    bus: 'impact', cooldownMs: 240, maxVoices: 2, priority: 8,
    duckDb: [0, 3.6], duckMinIntensity: 0.45, spaceSend: 0.22, cabinLpHz: 1450,
    layers: [
      { sample: 'crash_skidplate', gain: [0.42, 0.88], pitch: [0.88, 1.06] },
    ],
  },

  // --- 4. Storm, Thunder, Weather & Living World ---
  'weather.thunder_close': {
    bus: 'thunder', cooldownMs: 350, maxVoices: 3, priority: 10,
    duckDb: [3.2, 5.4], duckHoldSec: 0.18, duckReleaseSec: 0.44, spaceSend: 0.42, cabinLpHz: 1450,
    layers: [
      { sample: 'thunder_close', gain: [0.58, 0.90], pitch: [0.92, 1.06] },
      { sample: 'thunder_distant', gain: [0.28, 0.44], pitch: [0.88, 1.00], delay: 0.42, panJitter: 0.45, spaceMul: 1.2 },
    ],
  },
  'weather.thunder_distant': {
    bus: 'thunder', cooldownMs: 350, maxVoices: 3, priority: 8,
    spaceSend: 0.48, cabinLpHz: 1150,
    layers: [
      { sample: 'thunder_distant', gain: [0.36, 0.68], pitch: [0.90, 1.06] },
    ],
  },
  'weather.water_splash': {
    bus: 'mech', cooldownMs: 580, maxVoices: 2, priority: 7,
    spaceSend: 0.22, cabinLpHz: 2400,
    layers: [
      { sample: 'water_splash', gain: [0.34, 0.84], pitch: [0.90, 1.08] },
    ],
  },
  'world.rival_wreck': {
    bus: 'impact', cooldownMs: 220, maxVoices: 3, priority: 9,
    duckDb: [0, 3.0], duckMinIntensity: 0.60, spaceSend: 0.40, cabinLpHz: 1650, maxDistM: 75,
    layers: [
      { sample: 'rival_wreck', gain: [0.56, 0.92], pitch: [0.90, 1.08] },
    ],
  },

  // --- 5. Cockpit Tactility & Race UI Feedback ---
  'cockpit.wiper': {
    bus: 'mech', cooldownMs: 180, maxVoices: 2, priority: 4,
    spaceSend: 0.04, cabinLpHz: 7500,
    layers: [
      { sample: 'wiper_wet', gain: [0.16, 0.26], pitch: [0.94, 1.06], requireTag: 'wet' },
      { sample: 'wiper_dry', gain: [0.14, 0.22], pitch: [0.95, 1.06], excludeTag: 'wet' },
    ],
  },
  'cockpit.handbrake': {
    bus: 'mech', cooldownMs: 260, maxVoices: 2, priority: 5,
    spaceSend: 0.05, cabinLpHz: 6500,
    layers: [
      { sample: 'handbrake_pull', gain: [0.26, 0.38], pitch: [0.95, 1.06] },
    ],
  },
  'cockpit.switch': {
    bus: 'ui', cooldownMs: 70, maxVoices: 2, priority: 4,
    spaceSend: 0.02,
    layers: [
      { sample: 'switch_click', gain: [0.18, 0.26], pitch: [0.94, 1.08] },
    ],
  },
  'race.lap_complete': {
    bus: 'ui', cooldownMs: 800, maxVoices: 1, priority: 6,
    layers: [
      { sample: 'lap_bell', gain: 0.24, pitch: 0.93 },
    ],
  },
  'race.best_lap': {
    bus: 'ui', cooldownMs: 800, maxVoices: 1, priority: 7,
    layers: [
      { sample: 'lap_bell', gain: 0.26, pitch: 1.0 },
      { sample: 'lap_bell', gain: 0.23, pitch: 1.25, delay: 0.14 },
    ],
  },

  // --- 6. AAA Surface Micro-Foley, Chassis Tactility, Living Arena & Stingers ---
  'surface.gravel_ping': {
    bus: 'mech', cooldownMs: 36, maxVoices: 4, priority: 4,
    spaceSend: 0.08, cabinLpHz: 3400,
    layers: [
      { sample: 'gravel_ping', gain: [0.10, 0.26], pitch: [0.88, 1.24] },
    ],
  },
  'surface.mud_squelch': {
    bus: 'mech', cooldownMs: 95, maxVoices: 3, priority: 4,
    spaceSend: 0.10, cabinLpHz: 2100,
    layers: [
      { sample: 'mud_squelch', gain: [0.14, 0.34], pitch: [0.88, 1.16] },
    ],
  },
  'mech.damper_whoosh': {
    bus: 'mech', cooldownMs: 120, maxVoices: 2, priority: 5,
    spaceSend: 0.08, cabinLpHz: 3000,
    layers: [
      { sample: 'damper_whoosh', gain: [0.16, 0.38], pitch: [0.90, 1.12] },
    ],
  },
  'mech.chassis_creak': {
    bus: 'mech', cooldownMs: 650, maxVoices: 1, priority: 4,
    spaceSend: 0.06, cabinLpHz: 2800,
    layers: [
      { sample: 'chassis_creak_1', gain: [0.12, 0.26], pitch: [0.90, 1.10] },
    ],
  },
  'mech.exhaust_tick': {
    bus: 'mech', cooldownMs: 420, maxVoices: 2, priority: 3,
    spaceSend: 0.14, cabinLpHz: 4600,
    layers: [
      { sample: 'hot_exhaust_tick', gain: [0.10, 0.22], pitch: [0.88, 1.18] },
    ],
  },
  'mech.brake_lockup': {
    bus: 'tyres', cooldownMs: 260, maxVoices: 2, priority: 6,
    spaceSend: 0.14, cabinLpHz: 2800,
    layers: [
      { sample: 'brake_lockup_crunch', gain: [0.22, 0.48], pitch: [0.90, 1.12] },
    ],
  },
  'mech.rev_limiter': {
    bus: 'mech', cooldownMs: 56, maxVoices: 2, priority: 7,
    spaceSend: 0.22, cabinLpHz: 2400,
    layers: [
      { sample: 'backfire_pop', gain: [0.20, 0.36], pitch: [1.05, 1.22], maxDur: 0.14 },
    ],
  },
  'debris.bounce': {
    bus: 'impact', cooldownMs: 75, maxVoices: 4, priority: 5,
    spaceSend: 0.28, cabinLpHz: 2600, maxDistM: 58,
    layers: [
      { sample: 'debris_metal_tail', gain: [0.09, 0.21], pitch: [0.88, 1.28], maxDur: 0.42 },
    ],
  },
  'world.crowd_gasp': {
    bus: 'world', cooldownMs: 2400, maxVoices: 1, priority: 6,
    spaceSend: 0.45, cabinLpHz: 1400,
    layers: [
      { sample: 'env_crowd_gasp_1', gain: [0.22, 0.46], pitch: [0.95, 1.05] },
    ],
  },
  'stinger.start_beep': {
    bus: 'ui', cooldownMs: 80, maxVoices: 2, priority: 8,
    spaceSend: 0.12,
    layers: [
      { sample: 'stinger_start_beep_1', gain: [0.28, 0.36], pitch: [0.98, 1.02] },
    ],
  },
  'stinger.start_go': {
    bus: 'ui', cooldownMs: 80, maxVoices: 2, priority: 9,
    spaceSend: 0.18,
    layers: [
      { sample: 'stinger_start_go_1', gain: [0.36, 0.46], pitch: [0.99, 1.01] },
    ],
  },
  'stinger.takedown': {
    bus: 'ui', cooldownMs: 500, maxVoices: 1, priority: 9,
    duckDb: 2.5, spaceSend: 0.26,
    layers: [
      { sample: 'stinger_takedown_1', gain: [0.34, 0.48], pitch: [0.96, 1.04] },
    ],
  },
});

// Compute listener-relative 3D spatial audio parameters (distance attenuation,
// speed-of-sound delay, physical air-absorption LPF, camera-relative azimuth/front-back,
// and optional radial-velocity Doppler pitch ratio).
export function computeSpatialCue(worldPos, listenerPose, maxDistM = 70, speedOfSound = 343, sourceVel = null) {
  if (!worldPos || !listenerPose) {
    return {
      audible: true, distM: 0, gainScale: 1, pan: 0, delaySec: 0, airLpHz: 19500,
      frontDot: 1, dopplerRate: 1, world3D: null,
    };
  }
  const wx = Number(worldPos[0]) || 0;
  // Support both sim 2D [simX, simY] and Three.js 3D [x, y, z] where simY = -z
  const is3D = worldPos.length >= 3;
  const wy3 = is3D ? (Number(worldPos[1]) || 0) : (Number(listenerPose.camY ?? listenerPose.y) || 1.2);
  const wz3 = is3D ? (Number(worldPos[2]) || 0) : -(Number(worldPos[1]) || 0);
  const world3D = [wx, wy3, wz3];

  const hasCamBasis = Number.isFinite(listenerPose.fwdX) && Number.isFinite(listenerPose.rightX);
  const lx = hasCamBasis ? (Number(listenerPose.camX) || 0) : (Number(listenerPose.x) || 0);
  const ly = hasCamBasis ? (listenerPose.camY ?? 1.5) : wy3;
  const lz = hasCamBasis ? (Number(listenerPose.camZ) || 0) : (Number(listenerPose.z) || 0);

  const dx = wx - lx;
  const dy = wy3 - ly;
  const dz = wz3 - lz;
  const distM = Math.hypot(dx, dy, dz);
  if (distM > maxDistM) {
    return {
      audible: false, distM, gainScale: 0, pan: 0, delaySec: 0, airLpHz: 500,
      frontDot: 0, dopplerRate: 1, world3D,
    };
  }

  let pan = 0;
  let frontDot = 1;
  if (hasCamBasis) {
    const invD = 1 / Math.max(2.0, distM);
    pan = clampRange((dx * listenerPose.rightX + dy * (listenerPose.rightY || 0) + dz * listenerPose.rightZ) * invD, -0.92, 0.92);
    const invUnit = 1 / Math.max(0.001, distM);
    frontDot = clampRange((dx * listenerPose.fwdX + dy * (listenerPose.fwdY || 0) + dz * listenerPose.fwdZ) * invUnit, -1, 1);
  } else {
    const dSimY = -dz;
    const cos = Math.cos(listenerPose.yaw || 0);
    const sin = Math.sin(listenerPose.yaw || 0);
    pan = clampRange((dx * sin - dSimY * cos) / Math.max(2.0, distM), -0.90, 0.90);
    frontDot = clampRange((dx * cos + dSimY * sin) / Math.max(0.001, distM), -1, 1);
  }

  // Optional radial-velocity Doppler pitch shift
  let dopplerRate = 1.0;
  if (sourceVel && distM > 0.5) {
    const rvx = (Number(sourceVel[0]) || 0) - (Number(listenerPose.vx) || 0);
    const rvy = (Number(sourceVel[1]) || 0) - (Number(listenerPose.vy) || 0);
    const rvz = (Number(sourceVel[2]) || 0) - (Number(listenerPose.vz) || 0);
    // Positive vRadial = moving away -> lower pitch; negative = approaching -> higher pitch
    const vRadial = (rvx * dx + rvy * dy + rvz * dz) / distM;
    const c = Math.max(280, speedOfSound);
    dopplerRate = clampRange(c / Math.max(80, c + vRadial), 0.78, 1.28);
  }

  const gainScale = (1 / (1 + distM * 0.08)) * Math.max(0, 1 - distM / maxDistM);
  const delaySec = clampRange(distM / Math.max(280, speedOfSound), 0, 4.4);
  // Subtle behind-listener pinna high-frequency absorption so rear sounds sit naturally behind the head
  const pinnaMul = frontDot < 0 ? 1 + frontDot * 0.24 : 1.0;
  const airLpHz = Math.max(460, (16000 / (1 + distM * 0.12)) * pinnaMul);
  return { audible: gainScale > 0.015, distM, gainScale, pan, delaySec, airLpHz, frontDot, dopplerRate, world3D };
}

export function createAudioEventBus({
  getContext,
  getBusNode,
  sampleBank,
  playBuffer,
  duckBed,
  getNoiseBuffer,
  getListenerState,
  globalVoiceLimit = 28,
} = {}) {
  const cues = new Map();
  for (const [id, def] of Object.entries(BUILTIN_AUDIO_CUES)) {
    cues.set(id, def);
  }
  const lastFiredMs = new Map();
  const activeVoices = []; // { cueId, priority, endTime, stop }
  const eventLog = [];
  const listeners = new Set();
  const MAX_LOG = 48;
  let seq = 0;

  function pruneVoices(now) {
    for (let i = activeVoices.length - 1; i >= 0; i--) {
      if (activeVoices[i].endTime <= now) activeVoices.splice(i, 1);
    }
  }

  function enforceVoiceBudget(cueId, cueMax, priority, now) {
    pruneVoices(now);
    // Per-cue polyphony limit
    let cueCount = 0;
    let oldestCueIdx = -1;
    for (let i = 0; i < activeVoices.length; i++) {
      if (activeVoices[i].cueId === cueId) {
        cueCount++;
        if (oldestCueIdx < 0) oldestCueIdx = i;
      }
    }
    if (cueMax > 0 && cueCount >= cueMax && oldestCueIdx >= 0) {
      const [stolen] = activeVoices.splice(oldestCueIdx, 1);
      try { stolen.stop(); } catch {}
    }
    // Global voice budget: steal oldest lower-or-equal priority voice
    if (activeVoices.length >= globalVoiceLimit) {
      let stealIdx = -1;
      let lowestPri = priority + 1;
      for (let i = 0; i < activeVoices.length; i++) {
        if (activeVoices[i].priority < lowestPri) {
          lowestPri = activeVoices[i].priority;
          stealIdx = i;
        }
      }
      if (stealIdx < 0) return false;
      const [stolen] = activeVoices.splice(stealIdx, 1);
      try { stolen.stop(); } catch {}
    }
    return true;
  }

  function recordEvent(entry) {
    eventLog.push(entry);
    if (eventLog.length > MAX_LOG) eventLog.shift();
    for (const fn of listeners) {
      try { fn(entry); } catch {}
    }
  }

  function playSynthLayer(ctx, dest, layer, intensity, delaySec, pan, lpHz, gainMul, endList) {
    const t0 = ctx.currentTime + delaySec;
    const dur = Math.max(0.03, Number(layer.dur) || 0.2);
    const peak = Math.max(0.0005, evalRange(layer.gain, intensity) * gainMul);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(peak, t0 + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0005, t0 + dur);

    let src = null;
    let tail = null;
    if (layer.synth === 'noise') {
      const buf = getNoiseBuffer?.();
      if (!buf) return false;
      src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = dur > buf.duration;
      const filt = ctx.createBiquadFilter();
      filt.type = 'bandpass';
      const [f0, f1] = Array.isArray(layer.freq) ? layer.freq : [800, 240];
      filt.frequency.setValueAtTime(Math.max(40, f0), t0);
      filt.frequency.exponentialRampToValueAtTime(Math.max(30, f1), t0 + dur);
      filt.Q.value = Number(layer.q) || 1.2;
      src.connect(filt);
      tail = filt;
    } else {
      src = ctx.createOscillator();
      src.type = layer.wave || (layer.synth === 'thump' ? 'sine' : 'triangle');
      const [f0, f1] = Array.isArray(layer.freq) ? layer.freq : [110, 26];
      src.frequency.setValueAtTime(Math.max(18, f0), t0);
      if (f1 !== f0) src.frequency.exponentialRampToValueAtTime(Math.max(18, f1), t0 + dur);
      tail = src;
    }

    if (lpHz > 0 && lpHz < 19000) {
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(lpHz, t0);
      tail.connect(lp);
      tail = lp;
    }
    tail.connect(g);
    let out = g;
    if (pan !== 0 && typeof ctx.createStereoPanner === 'function') {
      const p = ctx.createStereoPanner();
      p.pan.setValueAtTime(clampRange(pan, -0.92, 0.92), t0);
      out.connect(p);
      out = p;
    }
    out.connect(dest);
    src.start(t0);
    src.stop(t0 + dur + 0.015);
    endList.push({ endTime: t0 + dur + 0.02, stop: () => { try { src.stop(); } catch {} } });
    return true;
  }

  function registerCue(id, definition) {
    if (!id || typeof definition !== 'object') return false;
    cues.set(id, definition);
    return true;
  }

  function unregisterCue(id) {
    return cues.delete(id);
  }

  function emit(cueId, payload = {}) {
    const def = cues.get(cueId);
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (!def) {
      recordEvent({ seq: ++seq, timeMs: nowMs, cue: cueId, status: 'unknown', layersPlayed: 0 });
      return false;
    }
    const ctx = getContext?.();
    if (!ctx) {
      recordEvent({ seq: ++seq, timeMs: nowMs, cue: cueId, bus: def.bus, status: 'no_ctx', layersPlayed: 0 });
      return false;
    }
    const cooldown = Number(def.cooldownMs) || 0;
    const cooldownKey = payload.sourceId == null ? cueId : cueId + '/' + payload.sourceId;
    const prevMs = lastFiredMs.get(cooldownKey) ?? -Infinity;
    if (cooldown > 0 && nowMs - prevMs < cooldown) {
      return false;
    }

    const intensity = clampRange(payload.intensity ?? 0.65, 0.05, 1.35);
    const listener = getListenerState?.() || {};
    const inside = payload.inside ?? !!listener.inside;
    const cabinOpen = clamp01(payload.cabinOpen ?? listener.cabinOpen ?? 0);
    const rateScale = clampRange(payload.rateScale ?? listener.rateScale ?? 1.0, 0.45, 1.5);
    const tags = payload.tags || {};

    // Spatial calculation if worldPos provided; otherwise direct pan/delay
    let spatial = {
      audible: true, distM: 0, gainScale: 1, pan: payload.pan ?? 0, delaySec: payload.delay ?? 0,
      airLpHz: 19500, frontDot: 1, dopplerRate: 1, world3D: null,
    };
    const soundSpeed = listener.soundSpeed || 343;
    const listenerSpatialPose = listener.cameraPose || listener.pose;
    if (payload.worldPos && listenerSpatialPose) {
      spatial = computeSpatialCue(payload.worldPos, listenerSpatialPose, def.maxDistM ?? 72, soundSpeed, payload.worldVel ?? null);
      if (!spatial.audible) return false;
      if (typeof payload.delay === 'number') spatial.delaySec += payload.delay;
    } else if (typeof payload.distanceM === 'number') {
      const dist = Math.max(0, payload.distanceM);
      spatial.distM = dist;
      spatial.delaySec = typeof payload.delay === 'number' ? payload.delay : clampRange(dist / soundSpeed, 0, 4.4);
      spatial.airLpHz = Math.max(460, 7200 / (1 + dist * 0.0045));
      spatial.gainScale = Math.max(0.24, 1 - dist / 2600);
    }

    const dest = getBusNode?.(def.bus || 'impact');
    if (!dest) return false;

    const nowAudio = ctx.currentTime;
    const priority = Number(def.priority) || 5;
    if (!enforceVoiceBudget(cueId, def.maxVoices ?? 4, priority, nowAudio)) {
      recordEvent({ seq: ++seq, timeMs: nowMs, cue: cueId, bus: def.bus, status: 'culled', layersPlayed: 0 });
      return false;
    }
    lastFiredMs.set(cooldownKey, nowMs);

    const baseCabinLp = def.cabinLpHz ? (inside ? def.cabinLpHz + cabinOpen * (19500 - def.cabinLpHz) : 19500) : 19500;
    const effLp = Math.min(payload.lpHz ?? 19500, baseCabinLp, spatial.airLpHz);
    const cabinGainMul = inside && def.bus !== 'ui' && def.cabinLpHz && def.cabinLpHz < 2600 ? (0.68 + 0.32 * cabinOpen) : 1.0;
    const gainMul = (payload.gain ?? 1.0) * spatial.gainScale * cabinGainMul;
    const baseSpace = (def.spaceSend ?? 0) * (inside ? 0.25 + 0.75 * cabinOpen : 1.0);

    // Optional priority sidechain bed ducking
    if (def.duckDb && duckBed) {
      const minI = def.duckMinIntensity ?? 0;
      if (intensity >= minI) {
        const db = evalRange(def.duckDb, (intensity - minI) / Math.max(0.1, 1 - minI));
        if (db > 0.3) {
          duckBed(db * spatial.gainScale, spatial.delaySec, def.duckHoldSec ?? 0.06, def.duckReleaseSec ?? 0.22);
        }
      }
    }

    const spawned = [];
    let playedAnySample = false;
    const layers = Array.isArray(def.layers) ? def.layers : [];

    // Pass 1: Sample layers
    for (const layer of layers) {
      if (!layer.sample) continue;
      if (layer.minIntensity !== undefined && intensity < layer.minIntensity) continue;
      if (layer.maxIntensity !== undefined && intensity >= layer.maxIntensity) continue;
      if (layer.requireTag && !tags[layer.requireTag]) continue;
      if (layer.excludeTag && tags[layer.excludeTag]) continue;

      const buf = sampleBank?.pick?.(layer.sample) || sampleBank?.get?.(layer.sample);
      if (!buf) continue;
      const g = evalRange(layer.gain ?? 0.6, intensity) * gainMul;
      if (g < 0.008) continue;
      const rate = evalRange(layer.pitch ?? [0.95, 1.05], intensity, true) * rateScale * (spatial.dopplerRate ?? 1.0);
      const delay = spatial.delaySec + evalRange(layer.delay ?? 0, intensity, true);
      const jitterPan = layer.panJitter ? (Math.random() * 2 - 1) * layer.panJitter : 0;
      const pan = clampRange(spatial.pan + jitterPan, -0.92, 0.92);
      const lp = Math.min(effLp, layer.lpHz ?? 19500);
      const ok = playBuffer?.(buf, dest, {
        gain: Math.min(1.0, g),
        rate,
        delay,
        pan,
        world3D: payload.worldPos && listener.hasCameraListener ? spatial.world3D : null,
        maxDistM: def.maxDistM ?? 72,
        lpHz: lp,
        hpHz: layer.hpHz ?? 0,
        spaceAmount: baseSpace * (layer.spaceMul ?? 1.0),
        maxDur: layer.maxDur ?? 0,
      });
      if (ok) {
        playedAnySample = true;
        const dur = (layer.maxDur || buf.duration) / Math.max(0.4, rate);
        spawned.push({ endTime: nowAudio + delay + dur, stop: typeof ok === 'function' ? ok : () => {} });
      }
    }

    // Pass 2: Synth body / fallback layers
    for (const layer of layers) {
      if (!layer.synth) continue;
      if (layer.fallbackOnly && playedAnySample) continue;
      if (layer.minIntensity !== undefined && intensity < layer.minIntensity) continue;
      if (layer.maxIntensity !== undefined && intensity >= layer.maxIntensity) continue;
      if (layer.requireTag && !tags[layer.requireTag]) continue;
      if (layer.excludeTag && tags[layer.excludeTag]) continue;
      const delay = spatial.delaySec + evalRange(layer.delay ?? 0, intensity, true);
      playSynthLayer(ctx, dest, layer, intensity, delay, spatial.pan, effLp, gainMul, spawned);
    }

    for (const v of spawned) {
      activeVoices.push({ cueId, priority, endTime: v.endTime, stop: v.stop });
    }

    recordEvent({
      seq: ++seq,
      timeMs: nowMs,
      cue: cueId,
      bus: def.bus || 'impact',
      intensity: Number(intensity.toFixed(2)),
      layersPlayed: spawned.length,
      pan: Number(spatial.pan.toFixed(2)),
      distM: Number(spatial.distM.toFixed(1)),
      delaySec: Number(spatial.delaySec.toFixed(4)),
      distanceGain: Number(spatial.gainScale.toFixed(3)),
      cutoffHz: Math.round(effLp),
      status: spawned.length > 0 ? 'played' : 'empty',
    });
    return spawned.length > 0;
  }

  return {
    registerCue,
    unregisterCue,
    getCue: (id) => cues.get(id) ?? null,
    listCues: () => Array.from(cues.keys()),
    emit,
    getRecentEvents: (limit = 20) => eventLog.slice(-limit),
    getActiveVoiceCount: () => {
      const ctx = getContext?.();
      if (ctx) pruneVoices(ctx.currentTime);
      return activeVoices.length;
    },
    subscribe(fn) {
      if (typeof fn === 'function') listeners.add(fn);
      return () => listeners.delete(fn);
    },
    reset() {
      lastFiredMs.clear();
      for (const v of activeVoices) {
        try { v.stop(); } catch {}
      }
      activeVoices.length = 0;
    },
  };
}
