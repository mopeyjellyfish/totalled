// Downstream-only generic event-driven recorded audio engine.
// Neither the DSP thread nor browser playback state can modify the deterministic
// Rust physics snapshot. New sounds can be added declaratively via AUDIO_CUES
// or `audio.registerCue(id, def)` and triggered via `audio.emit(id, payload)`.
import { createAudioControls, engineResponse, highLoadMix, redlineMix } from './engine/audio-controls.mjs';
import {
  BUILTIN_AUDIO_CUES,
  DEFAULT_USER_MIX,
  DYNAMIC_RANGE_PRESETS,
  MIX_SNAPSHOTS,
  computeSpatialCue,
  createAudioEventBus,
} from './engine/audio-events.mjs';
import { createPowertrainBank, createSampleBank, createSpaceIR, resolveVehicleBank, VEHICLE_BANK_BY_ID } from './engine/audio-samples.mjs';

const SLOT_BANKS = Object.values(VEHICLE_BANK_BY_ID);

export const IMPACT_MATERIAL = Object.freeze({
  METAL: 0,
  CONCRETE: 1,
  TYRE: 2,
  CAR: 3,
  POST: 4,
  STEEL: 5,
  GROUND: 6,
});

const MATERIAL_CUE_BY_CODE = Object.freeze([
  'impact.metal',
  'impact.concrete',
  'impact.tyre',
  'impact.car',
  'impact.post',
  'impact.steel',
  'impact.ground',
]);

// Per-vehicle 4-zone (idle/mid/rev/decel) sonic personality + full-body warmth + horn
const VEHICLE_PERSONALITY = Object.freeze({
  asti: {
    idleRpm: 920, redline: 7400, idleGain: 0.36, midGain: 0.44, revGain: 0.48, decelGain: 0.38,
    lpfMin: 1250, lpfMax: 7800, chestDb: 4.5, bodyHz: 330, bodyDb: 3.2,
    hasFlutter: true, flutterGain: 0.34,
    backfireGain: 0.42, shiftClunkGain: 0.30, hornRate: 1.0, rearEngine: false,
  },
  ironclad: {
    intakeFloor: .52, intakeGain: .86,
    idleRpm: 760, redline: 6400, idleGain: 0.44, midGain: 0.48, revGain: 0.52, decelGain: 0.43,
    lpfMin: 1120, lpfMax: 7200, chestDb: 5.8, bodyHz: 250, bodyDb: 3.8,
    hasFlutter: false, flutterGain: 0.0,
    backfireGain: 0.38, shiftClunkGain: 0.26, hornRate: 0.9, rearEngine: false,
  },
  sierra: {
    idleRpm: 680, redline: 5400, idleGain: 0.43, midGain: 0.47, revGain: 0.50, decelGain: 0.40,
    lpfMin: 1020, lpfMax: 6400, chestDb: 5.6, bodyHz: 220, bodyDb: 3.6,
    hasFlutter: true, flutterGain: 0.20,
    backfireGain: 0.16, shiftClunkGain: 0.24, hornRate: 0.71, rearEngine: false,
  },
  viper: {
    idleRpm: 1050, redline: 7900, idleGain: 0.38, midGain: 0.45, revGain: 0.49, decelGain: 0.40,
    lpfMin: 1450, lpfMax: 8600, chestDb: 4.3, bodyHz: 390, bodyDb: 3.4,
    hasFlutter: false, flutterGain: 0.0,
    backfireGain: 0.32, shiftClunkGain: 0.28, hornRate: 1.07, rearEngine: true,
  },
  bison: {
    intakeFloor: .36, intakeGain: .72,
    idleRpm: 660, redline: 5200, idleGain: 0.44, midGain: 0.48, revGain: 0.52, decelGain: 0.42,
    lpfMin: 980, lpfMax: 6200, chestDb: 6.0, bodyHz: 230, bodyDb: 3.9,
    hasFlutter: false, flutterGain: 0.0,
    backfireGain: 0.24, shiftClunkGain: 0.22, hornRate: 0.68, rearEngine: false,
  },
  valkyrie: {
    intakeFloor: .28, intakeGain: .62,
    idleRpm: 1080, redline: 8200, idleGain: 0.38, midGain: 0.46, revGain: 0.50, decelGain: 0.40,
    lpfMin: 1550, lpfMax: 9000, chestDb: 4.6, bodyHz: 410, bodyDb: 3.5,
    hasFlutter: true, flutterGain: 0.36,
    backfireGain: 0.44, shiftClunkGain: 0.32, hornRate: 1.04, rearEngine: true,
  },
});

// Order follows wheelFx. Level trims compensate for the crest factor of
// each recording (loose gravel has much sharper peaks than rubber).
const SKID_SURFACES = [
  ['Tarmac', 'tarmac', 0.36, 5400],
  ['Grass', 'grass', 0.41, 6400],
  ['Gravel', 'gravel', 0.76, 7600],
  ['Sand', 'sand', 0.38, 4800],
  ['Mud', 'mud', 0.56, 3800],
  ['Soil', 'soil', 0.45, 4200],
  ['Snow', 'snow', 0.39, 5500],
  ['Water', 'water', 0.41, 9000],
  ['WetTarmac', 'wet_tarmac', 0.38, 7100],
].map(([name, file, level, lpHz]) => ({
  id: 'tyreSkid' + name, sample: 'tyre_skid_' + file + '_loop', level, lpHz, hpHz: 90, panner: true,
}));
const CONTINUOUS_LOOP_DEFS = Object.freeze({
  transmission:      { sample: 'transmission_loop', bus: 'mech', hpHz: 200, lpHz: 4400 },
  compressor:        { sample: 'compressor_loop', bus: 'engine', hpHz: 900, lpHz: 8200 },
  horn:              { sample: 'horn_loop',                 bus: 'mech',    lpHz: 5400 },
  tyreRollDirt:      { sample: 'tyre_roll_dirt_loop',       bus: 'tyres',   lpHz: 3200 },
  tyreRollTarmac:    { sample: 'tyre_roll_tarmac_loop',     bus: 'tyres',   lpHz: 3600 },
  brakePadGrind:     { sample: 'brake_pad_grind_loop',      bus: 'tyres', panner: true, hpHz: 140,  lpHz: 5200 },
  brakeSqueal:       { sample: 'brake_squeal_loop',         bus: 'tyres', panner: true, hpHz: 650,  lpHz: 7500 },
  cabinChassisRumble:{ sample: 'cabin_chassis_rumble_loop', bus: 'engine',  lpHz: 260 },
  aeroWindRush:      { sample: 'aero_wind_rush_loop',       bus: 'weather', hpHz: 85,   lpHz: 5200 },
  scrapeMetal:       { sample: 'scrape_metal_loop',         bus: 'scrape',  hpHz: 180 },
  scrapeTyre:        { sample: 'scrape_tyre_loop',          bus: 'scrape',  lpHz: 1200 },
  sparks:            { sample: 'sparks_crackle_loop',       bus: 'scrape',  hpHz: 850 },
  bumperDrag:        { sample: 'bumper_drag_loop',          bus: 'scrape',  hpHz: 140 },
  radiatorSteam:     { sample: 'radiator_steam_loop',       bus: 'mech',    hpHz: 340 },
  flatTyreRim:       { sample: 'flat_tyre_rim_loop',        bus: 'mech',    lpHz: 3200 },
  waterSpray:        { sample: 'water_spray_loop',          bus: 'weather', hpHz: 180 },
  rainExt:           { sample: 'rain_storm_ext_loop',       bus: 'weather', lpHz: 9500 },
  rainCabin:         { sample: 'rain_cabin_roof_loop',      bus: 'weather', lpHz: 4200 },
  windStorm:         { sample: 'wind_storm_pine_loop',      bus: 'weather', lpHz: 6800 },
  cessnaProp:        { sample: 'cessna_prop_loop',          bus: 'world',   lpHz: 2600, panner: true },
  valleyBirds:       { sample: 'valley_birds_loop',         bus: 'world',   hpHz: 380 },
  garageAmbience:    { sample: 'env_garage_ambience_loop',  bus: 'world',   lpHz: 4200 },
  valleyWindCalm:    { sample: 'env_valley_wind_calm_loop', bus: 'world',   lpHz: 6200 },
  nightCrickets:     { sample: 'env_night_crickets_loop',   bus: 'world',   hpHz: 550 },
  arenaCrowd:        { sample: 'env_arena_crowd_loop',      bus: 'world',   lpHz: 2400 },
});

// Gentle asymmetric warm-tube harmonic curve ONLY for the engine body bus (never on master!)
function makeWarmthCurve(samples = 1024) {
  const curve = new Float32Array(samples);
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / (samples - 1) - 1;
    // Slight even-harmonic asymmetry (+0.07*x^2) + smooth soft-knee rounding
    const asym = x + 0.07 * x * x;
    curve[i] = Math.tanh(asym * 1.45) / Math.tanh(1.45);
  }
  return curve;
}

const clamp01 = (x) => Math.max(0, Math.min(1, Number(x) || 0));
const clampRange = (x, lo, hi) => Math.max(lo, Math.min(hi, Number(x) || 0));

// Loaded rubber slipping against the road, in either direction.
// Ignore unloaded wheels and decouple the cue from steering input.
export function tyreFeedback(terrain, speed) {
  if (!terrain || terrain.length < 40) return 0;
  let slip = 0;
  for (let i = 0; i < 4; i++) {
    const load = Math.min(1, Math.max(0, (terrain[i * 10 + 4] || 0) / 1600));
    slip = Math.max(slip, load * Math.hypot(terrain[i * 10 + 5] || 0, terrain[42 + i] || 0));
  }
  return Math.min(1, Math.abs(speed) / 4) * Math.max(0, Math.min(1, (slip - 0.12) * 1.65));
}

// Snapshot arrays may point into recycled worker memory. Store a private
// copy of the four integrity readings and two attachment states. The
// strongest newly crushed piece determines the metallic attack.
export function createGuardMonitor() {
  const previous = new Float64Array(7);
  let valid = false;
  return (a, reset, contact) => {
    if (!a || a.length < 7) { valid = false; return; }
    let ring;
    if (valid && !reset && contact && previous[0] === a[0]) {
      let slot = 0, loss = 0;
      for (let i = 1; i <= 4; i++) {
        const attach = i === 1 ? 5 : i === 4 ? 6 : 0;
        if (attach && previous[attach] === 2) continue;
        const breakaway = attach && previous[attach] < a[attach];
        const change = previous[i] - a[i] + (breakaway ? 1 : 0);
        if (change > loss) { loss = change; slot = i; }
      }
      if (slot) {
        const attachment = slot === 1 ? a[5] : slot === 4 ? a[6] : 0;
        const hz = [462, 338, 243][a[0]] * (slot === 2 || slot === 3 ? 1.26 : 1);
        ring = {
          hz: hz * (0.82 + 0.18 * previous[slot]),
          duration: attachment === 2 ? 0.052 : attachment === 1 ? 0.105 : 0.185,
          detached: attachment === 2,
        };
      }
    }
    for (let i = 0; i < 7; i++) previous[i] = a[i];
    valid = true;
    return ring;
  };
}

export function createDriveAudio(
  workletUrl = new URL('./engine/audio-dsp.mjs', import.meta.url).href,
  options = {},
) {
  const controls = createAudioControls();
  const powerBanks = createPowertrainBank(options?.resolveUrl);
  const sampleBank = createSampleBank(options?.resolveUrl ?? null);
  let mixer = null,
    limiterNode = null,
    meters = [],
    meterData = null,
    suspendTimer,
    frame = null;
  let garage = true,
    loading = false,
    paused = false,
    disposed = false,
    muted = false,
    error = '';
  const preference = 'totalled.audio.v1';
  const mixPreference = 'totalled.audio.mix.v1';
  const rangePreference = 'totalled.audio.range.v1';
  let userMix = { ...DEFAULT_USER_MIX };
  let rangePreset = 'headphones';
  try {
    muted = localStorage.getItem(preference) === 'muted';
    const savedMix = JSON.parse(localStorage.getItem(mixPreference) || 'null');
    if (savedMix && typeof savedMix === 'object') {
      for (const k of Object.keys(DEFAULT_USER_MIX)) {
        if (typeof savedMix[k] === 'number' && Number.isFinite(savedMix[k])) {
          userMix[k] = clamp01(savedMix[k]);
        }
      }
    }
    const savedRange = localStorage.getItem(rangePreference);
    if (savedRange && DYNAMIC_RANGE_PRESETS[savedRange]) rangePreset = savedRange;
  } catch {}

  let prepared = null;
  let ctx = null,
    master = null,
    masterMix = null,
    masterConcussionFilter = null,
    bedDuckBus = null,
    bedDuckEq = null,
    eventBus = null,
    engineBus = null,
    tyresBus = null,
    impactBus = null,
    scrapeBus = null,
    thunderBus = null,
    mechBus = null,
    weatherBus = null,
    worldBus = null,
    uiBus = null,
    motorIntake = null,
    engineIntakeHp = null,
    engineIntakeFilter = null,
    engineIntakeBus = null,
    engineExhaustHp = null,
    engineExhaustFilter = null,
    engineExhaustEdge = null,
    engineExhaustBus = null,
    engineExhaustSpace = null,
    engineBodySum = null,
    engineChestShelf = null,
    engineMidBodyEq = null,
    engineWarmthDrive = null,
    engineWarmthShaper = null,
    engineWarmthPost = null,
    engineAirShelf = null,
    engineReflections = null,
    spaceSend = null,
    spaceConvolverA = null,
    spaceConvolverB = null,
    spaceGainA = null,
    spaceGainB = null,
    activeConvolverSlot = 0,
    spaceReturn = null,
    glueComp = null,
    fallbackLimiter = null,
    fallbackCeiling = null,
    meterTap = null;

  let hornActive = false;
  let raceScene = null;
  const rivalLoops = Array(6).fill(null);
  const loopVoices = new Map();
  const engLoops = { bank: null, idle: null, mid: null, rev: null, decel: null };
  const playerMotor = {};
  let engineMix = null;
  let lastRub = 0;
  const playerPaths = [];
  let playerDelay = 0;
  const loopTelemetry = {};
  const spaceIRs = { valley: null, garage: null, cabin: null };
  let activeSpace = 'valley';
  let activeSnapshotName = 'garage';
  let lastCameraPose = null;
  let hasCameraListener = false;
  let engineHeat = 0;
  let nextExhaustTickAt = 0;
  let lastAudioEventsTick = -1;
  let lastCarHitMs = 0;
  let prevLatG = 0;
  let prevCessnaPos = null;
  const debrisPrevZ = new Float64Array(64);
  const debrisPrevVz = new Float64Array(64);
  const debrisTracked = new Uint8Array(64);

  let enabled = false,
    shiftUntil = 0;
  let audioProfile = {
    id: 'asti-89',
    cylinders: 4,
    basePitchHz: 46,
    turboWhine: 0.72,
    exhaustRasp: 0.58,
  };
  let vehicleBank = 'asti';
  const guardMonitor = createGuardMonitor();

  // Live listener & physics edge-detection trackers
  let lastPose = null;
  let lastInside = false;
  let lastShatteredCount = 0;
  let lastRateScale = 1.0;
  let lastContacts = 0;
  let lastShattered = 0;
  let lastWindscreenCracks = 0;
  let lastGear = 0;
  let prevWaterDepth = 0;
  let prevHandbrake = 0;
  let prevEngineHealth = 1.0;
  let prevLapCount = 0;
  let prevBestLapMs = Infinity;
  let airborneSec = 0;
  let prevAirborne = false;
  let scrapeDecay = 0,
    scrapeMatSmooth = 0,
    scrapeSpeedSmooth = 0,
    previousAudioTime = 0;
  let lastImpactMaterial = 0;
  let thunderCount = 0;
  const rivalPrevHealth = new Float64Array(6).fill(-1);
  const rivalPrevRev = new Float64Array(6).fill(-1);
  const rivalPrevWrecked = new Uint8Array(6);
  const prevDoorMasks = new Int8Array(6).fill(-1);
  const prevBumperStates = new Int8Array(2).fill(-1);
  const prevMirrors = new Int8Array(2).fill(-1);
  const prevBeadSeated = new Int8Array(4).fill(-1);

  function getBusNode(name) {
    switch (name) {
      case 'engine': return engineBus;
      case 'tyres': return tyresBus || engineBus;
      case 'impact': return impactBus;
      case 'scrape': return scrapeBus;
      case 'thunder': return thunderBus;
      case 'mech': return mechBus;
      case 'weather': return weatherBus;
      case 'world': return worldBus;
      case 'ui': return uiBus;
      default: return impactBus || masterMix;
    }
  }

  // A changing delay produces the pass-by pitch shift. Snap on camera
  // cuts rather than sweeping through the intervening distance.
  function setTravelTime(node, seconds, now, reset) {
    const target = clampRange(seconds, 0, 0.49);
    if (reset || Math.abs(target - node.delayTime.value) > 0.035) {
      node.delayTime.setValueAtTime(target, now);
    } else {
      node.delayTime.setTargetAtTime(target, now, 0.035);
    }
  }

  function playerPath(source) {
    if (!ctx.createDelay) return source;
    const delay = ctx.createDelay(0.5);
    source.connect(delay);
    playerPaths.push(delay);
    return delay;
  }

  function createLoopVoice(buf, dest, { hpHz = 0, lpHz = 0, panner = false, input = 0, travel = false } = {}) {
    if (!ctx || !buf || !dest) return null;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    let tail = src;
    let filter = null;
    let panNode = null;
    if (hpHz > 0) {
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = hpHz;
      tail.connect(hp);
      tail = hp;
    }
    if (lpHz > 0) {
      filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = lpHz;
      tail.connect(filter);
      tail = filter;
    }
    if (panner && typeof ctx.createStereoPanner === 'function') {
      panNode = ctx.createStereoPanner();
      panNode.pan.value = 0;
      tail.connect(panNode);
      tail = panNode;
    }
    tail.connect(gain);
    const delay = travel && ctx.createDelay ? ctx.createDelay(0.5) : null;
    if (delay) gain.connect(delay);
    (delay || gain).connect(dest, 0, input);
    src.start(0, Math.random() * Math.max(0.05, buf.duration * 0.5));
    return { src, gain, filter, panNode, delay };
  }

  function createSplitEngineLoop(buf) {
    if (!ctx || !buf || !engineIntakeHp || !engineExhaustHp) return null;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const intakeSend = ctx.createGain();
    intakeSend.gain.value = 0.5;
    const exhaustSend = ctx.createGain();
    exhaustSend.gain.value = 0.85;
    src.connect(gain);
    gain.connect(intakeSend);
    gain.connect(exhaustSend);
    intakeSend.connect(engineIntakeHp);
    exhaustSend.connect(engineExhaustHp);
    src.start(0, Math.random() * Math.max(0.05, buf.duration * 0.5));
    return { src, gain, intakeSend, exhaustSend };
  }

  // A voice owns the render clock, the decoded data are cached per spec.
  // Guard the async completion against garage returns and rapid car changes.
  function stopMotor(voice) {
    voice.pending = null;
    if (voice.node) {
      voice.node.port.postMessage('stop');
      voice.node.disconnect();
      voice.node.port.close();
      voice.node = null;
    }
  }

  // Bring the recorded firing harmonics forward before saturation and
  // distance filtering. Keep a single crank source at sustained high RPM.
  function createExhaustShelf(dest) {
    const shelf = ctx.createBiquadFilter();
    shelf.type = 'highshelf';
    shelf.frequency.value = 1100;
    shelf.connect(dest);
    return shelf;
  }

  function driveMotor(voice, bank, dest, rpm, load, level, speed, bite, cut) {
    if (!mixer) return false;
    if (voice.bank !== bank) {
      stopMotor(voice);
      voice.bank = bank;
      voice.failed = false;
    }
    if (!voice.node && !voice.pending && !voice.failed && level > 0) {
      const job = voice.pending = powerBanks.load(ctx, bank);
      job.then(data => {
        if (voice.pending !== job || !ctx || !mixer || garage) return;
        const player = voice === playerMotor;
        const node = new AudioWorkletNode(ctx, 'totalled-powertrain', {
          numberOfInputs: 0, numberOfOutputs: player ? 2 : 1,
          outputChannelCount: player ? [1, 1] : [1], processorOptions: data,
        });
        node.onprocessorerror = () => {
          if (voice.node !== node) return;
          stopMotor(voice);
          voice.failed = true;
          error = 'Powertrain stopped: ' + bank;
        };
        node.connect(dest);
        if (player) node.connect(motorIntake, 1);
        voice.node = node;
        voice.pending = null;
      }).catch(e => {
        if (voice.pending !== job) return;
        voice.pending = null;
        voice.failed = true;
        error = String(e);
      });
    }
    if (!voice.node) return false;
    const params = voice.node.parameters;
    params.get('rpm').value = rpm;
    params.get('load').value = load;
    params.get('speed').value = speed;
    params.get('level').value = level;
    params.get('bite').value = bite;
    params.get('cut').value = cut;
    return true;
  }

  function stopLoopVoice(voice) {
    if (!voice) return;
    stopMotor(voice);
    try { voice.src.stop(); } catch {}
    try {
      voice.src.disconnect();
      voice.gain.disconnect();
      voice.intakeSend?.disconnect();
      voice.exhaustSend?.disconnect();
      voice.bed?.disconnect();
      voice.edge?.disconnect();
      voice.filter?.disconnect();
      voice.delay?.disconnect();
      voice.panNode?.disconnect();
    } catch {}
  }

  function setLoop(id, { gain = 0, rate = 1.0, lpHz = 0, pan = 0, tau = 0.04 } = {}) {
    const v = loopVoices.get(id);
    const gVal = clamp01(gain);
    loopTelemetry[id] = Math.round(gVal * 1000) / 1000;
    if (!v || !ctx) return false;
    const now = ctx.currentTime;
    v.gain.gain.setTargetAtTime(gVal, now, tau);
    if (rate > 0) v.src.playbackRate.setTargetAtTime(clampRange(rate, 0.35, 2.2), now, tau);
    if (lpHz > 0 && v.filter) v.filter.frequency.setTargetAtTime(clampRange(lpHz, 160, 18500), now, tau);
    if (v.panNode) v.panNode.pan.setTargetAtTime(clampRange(pan, -0.90, 0.90), now, tau);
    return true;
  }

  function tuneZone(voice, rate, level, intake, exhaust, now, tau) {
    if (!voice) return;
    voice.src.playbackRate.setTargetAtTime(clampRange(rate, 0.42, 3.6), now, tau);
    voice.gain.gain.setTargetAtTime(level, now, tau);
    voice.intakeSend.gain.setTargetAtTime(intake, now, 0.05);
    voice.exhaustSend.gain.setTargetAtTime(exhaust, now, 0.05);
  }

  function syncEngineSampleLoops() {
    if (garage || !ctx || !engineIntakeHp || !engineExhaustHp) return;
    if (engLoops.bank !== vehicleBank) {
      stopMotor(playerMotor);
      for (const z of ['idle', 'mid', 'rev', 'decel']) {
        stopLoopVoice(engLoops[z]);
        engLoops[z] = null;
      }
      engLoops.bank = vehicleBank;
    }
    for (const z of ['idle', 'mid', 'rev', 'decel']) {
      if (!engLoops[z]) {
        const buf = sampleBank.get(`eng_${vehicleBank}_${z}`);
        if (buf) engLoops[z] = createSplitEngineLoop(buf);
      }
    }
  }

  function syncGarageAmbience() {
    if (!ctx) return;
    const active = enabled && !paused && garage && !loading;
    setLoop('garageAmbience', { gain: active ? 0.24 : 0, tau: 0.25 });
  }

  function syncContinuousLoops(sample) {
    if (!ctx) return;
    for (const [id, def] of Object.entries(CONTINUOUS_LOOP_DEFS)) {
      if (sample && sample !== def.sample) continue;
      if (garage !== (id === 'garageAmbience') || loopVoices.has(id)) continue;
      const buf = sampleBank.get(def.sample);
      const dest = getBusNode(def.bus);
      if (buf && dest) {
        loopVoices.set(id, createLoopVoice(buf, dest, def));
      }
    }
    syncGarageAmbience();
  }

  // Glitch-free Dual Parallel Convolver Crossfader (150 ms ramp, zero tail clicks!)
  function updateSpaceConvolver(preset, wetOverride = null) {
    if (!ctx || !spaceConvolverA || !spaceConvolverB || !spaceReturn) return;
    const now = ctx.currentTime;
    const needsSwitch = activeSpace !== preset || (!spaceConvolverA.buffer && !spaceConvolverB.buffer);
    if (needsSwitch) {
      activeSpace = preset;
      if (!spaceIRs[preset]) {
        spaceIRs[preset] = createSpaceIR(ctx, preset);
      }
      const nextSlot = activeConvolverSlot === 0 ? 1 : 0;
      const incomingConv = nextSlot === 0 ? spaceConvolverA : spaceConvolverB;
      const incomingGain = nextSlot === 0 ? spaceGainA : spaceGainB;
      const outgoingGain = nextSlot === 0 ? spaceGainB : spaceGainA;
      incomingConv.buffer = spaceIRs[preset];
      incomingGain.gain.cancelScheduledValues(now);
      outgoingGain.gain.cancelScheduledValues(now);
      incomingGain.gain.setTargetAtTime(1.0, now, 0.048);
      outgoingGain.gain.setTargetAtTime(0.0, now, 0.048);
      activeConvolverSlot = nextSlot;
    }
    const presetCfg = DYNAMIC_RANGE_PRESETS[rangePreset] || DYNAMIC_RANGE_PRESETS.headphones;
    const baseWet = wetOverride ?? (preset === 'garage' ? 0.34 : preset === 'cabin' ? 0.14 : 0.26);
    spaceReturn.gain.setTargetAtTime(baseWet * presetCfg.spaceBoost, now, 0.08);
  }

  function applyRangePreset(nextPreset = rangePreset) {
    const key = DYNAMIC_RANGE_PRESETS[nextPreset] ? nextPreset : 'headphones';
    rangePreset = key;
    if (!ctx || !glueComp) return;
    const cfg = DYNAMIC_RANGE_PRESETS[key];
    const now = ctx.currentTime;
    glueComp.threshold.setTargetAtTime(cfg.threshold, now, 0.04);
    glueComp.knee.setTargetAtTime(cfg.knee, now, 0.04);
    glueComp.ratio.setTargetAtTime(cfg.ratio, now, 0.04);
    glueComp.attack.setTargetAtTime(cfg.attack, now, 0.04);
    glueComp.release.setTargetAtTime(cfg.release, now, 0.04);
    updateSpaceConvolver(activeSpace);
  }

  function syncCameraListener(cam) {
    if (!cam || !Number.isFinite(cam.camX)) {
      hasCameraListener = false;
      lastCameraPose = null;
      return;
    }
    lastCameraPose = cam;
    hasCameraListener = true;
    const l = ctx?.listener;
    if (!l) return;
    const now = ctx.currentTime;
    if (l.positionX && l.forwardX && l.upX) {
      l.positionX.setTargetAtTime(cam.camX, now, 0.015);
      l.positionY.setTargetAtTime(cam.camY, now, 0.015);
      l.positionZ.setTargetAtTime(cam.camZ, now, 0.015);
      l.forwardX.setTargetAtTime(cam.fwdX, now, 0.015);
      l.forwardY.setTargetAtTime(cam.fwdY, now, 0.015);
      l.forwardZ.setTargetAtTime(cam.fwdZ, now, 0.015);
      l.upX.setTargetAtTime(cam.upX ?? 0, now, 0.015);
      l.upY.setTargetAtTime(cam.upY ?? 1, now, 0.015);
      l.upZ.setTargetAtTime(cam.upZ ?? 0, now, 0.015);
    } else if (typeof l.setPosition === 'function') {
      l.setPosition(cam.camX, cam.camY, cam.camZ);
      l.setOrientation?.(cam.fwdX, cam.fwdY, cam.fwdZ, cam.upX ?? 0, cam.upY ?? 1, cam.upZ ?? 0);
    }
  }

  // Smoothly apply active dynamic mix snapshot * user bus mix preferences
  function applyMixSnapshot(snapshotName, extra = {}) {
    activeSnapshotName = snapshotName;
    if (!ctx) return;
    const snap = MIX_SNAPSHOTS[snapshotName] || MIX_SNAPSHOTS.race_exterior;
    const now = ctx.currentTime;
    const tau = 0.07;
    engineBus?.gain.setTargetAtTime(snap.engine * userMix.engine, now, tau);
    tyresBus?.gain.setTargetAtTime((snap.tyres ?? 1.0) * (userMix.tyres ?? 1.0), now, tau);
    impactBus?.gain.setTargetAtTime(snap.impact * userMix.impacts, now, tau);
    scrapeBus?.gain.setTargetAtTime(snap.scrape * userMix.impacts, now, tau);
    mechBus?.gain.setTargetAtTime(snap.mech * userMix.impacts * (extra.mechBoost ?? 1.0), now, tau);
    weatherBus?.gain.setTargetAtTime(snap.weather * userMix.weather * (extra.weatherBoost ?? 1.0), now, tau);
    thunderBus?.gain.setTargetAtTime(snap.thunder * userMix.weather, now, tau);
    worldBus?.gain.setTargetAtTime(snap.world * userMix.weather, now, tau);
    uiBus?.gain.setTargetAtTime(snap.ui * userMix.ui, now, tau);
    const spacePreset = extra.spacePreset || snap.spacePreset;
    updateSpaceConvolver(spacePreset, extra.spaceWet ?? snap.spaceWet);
  }

  // Frequency-selective sidechain ducking: carves 230 Hz low-end for punchy crashes/thunder
  // while applying only gentle broadband trim so crisp upper harmonics stay alive.
  function duckBed(duckDb = 4.5, delaySec = 0, holdSec = 0.07, releaseSec = 0.22) {
    if (!ctx || !bedDuckBus) return;
    const t0 = ctx.currentTime + Math.max(0, delaySec);
    const broadDb = Math.min(3.5, Math.abs(duckDb) * 0.42);
    const linear = Math.pow(10, -broadDb / 20);
    const g = bedDuckBus.gain;
    g.cancelScheduledValues(t0);
    g.setTargetAtTime(linear, t0, 0.012);
    g.setTargetAtTime(1.0, t0 + 0.025 + holdSec, Math.max(0.05, releaseSec * 0.45));
    if (bedDuckEq) {
      const lowScoopDb = -Math.min(9.0, Math.abs(duckDb) * 1.15);
      const eqG = bedDuckEq.gain;
      eqG.cancelScheduledValues(t0);
      eqG.setTargetAtTime(lowScoopDb, t0, 0.010);
      eqG.setTargetAtTime(0.0, t0 + 0.025 + holdSec, Math.max(0.06, releaseSec * 0.55));
    }
  }

  // Catastrophic wreck / huge slam concussion filter (brief master LPF dip & recovery)
  function triggerConcussion(severity = 0.7, delay = 0) {
    if (!ctx || !masterConcussionFilter || !enabled || paused) return;
    const presetCfg = DYNAMIC_RANGE_PRESETS[rangePreset] || DYNAMIC_RANGE_PRESETS.headphones;
    const depth = clamp01(severity) * presetCfg.concussionDepth;
    if (depth < 0.2) return;
    const now = ctx.currentTime + delay;
    const minHz = 1600 - depth * 1050; // down to ~550 Hz on maximum wreck
    const f = masterConcussionFilter.frequency;
    f.cancelScheduledValues(now);
    f.setTargetAtTime(Math.max(480, minHz), now, 0.022);
    f.setTargetAtTime(19500, now + 0.16 + depth * 0.18, 0.24 + depth * 0.16);
  }

  function playBufferOneShot(buf, dest, {
    gain = 0.5,
    rate = 1.0,
    delay = 0,
    pan = 0,
    world3D = null,
    maxDistM = 72,
    lpHz = 0,
    hpHz = 0,
    spaceAmount = 0,
    maxDur = 0,
  } = {}) {
    if (!ctx || !buf || !dest) return false;
    const t0 = ctx.currentTime + Math.max(0, delay);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.setValueAtTime(Math.max(0.35, Math.min(2.2, rate)), t0);
    let tail = src;
    if (hpHz > 0) {
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(hpHz, t0);
      tail.connect(hp);
      tail = hp;
    }
    if (lpHz > 0 && lpHz < 19500) {
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(lpHz, t0);
      tail.connect(lp);
      tail = lp;
    }
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(Math.max(0.0005, gain), t0 + 0.004);
    tail.connect(g);
    tail = g;

    // True WebAudio HRTF 3D spatialization when world3D + camera listener are live!
    if (world3D && hasCameraListener && typeof ctx.createPanner === 'function') {
      const p3 = ctx.createPanner();
      p3.panningModel = 'HRTF';
      p3.distanceModel = 'linear';
      p3.refDistance = 1;
      p3.maxDistance = Math.max(200, maxDistM * 10);
      p3.rolloffFactor = 0; // Distance/air-absorption handled explicitly by computeSpatialCue
      if (p3.positionX) {
        p3.positionX.setValueAtTime(world3D[0], t0);
        p3.positionY.setValueAtTime(world3D[1], t0);
        p3.positionZ.setValueAtTime(world3D[2], t0);
      } else {
        p3.setPosition?.(world3D[0], world3D[1], world3D[2]);
      }
      tail.connect(p3);
      tail = p3;
    } else if (pan !== 0 && typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(clampRange(pan, -0.92, 0.92), t0);
      tail.connect(panner);
      tail = panner;
    }
    tail.connect(dest);
    // The auxiliary send branches before the dry mix fader.
    if (dest === uiBus) spaceAmount *= userMix.ui;
    if (dest === engineBus) spaceAmount *= userMix.engine;
    if (spaceAmount > 0.005 && spaceSend) {
      const sendG = ctx.createGain();
      sendG.gain.setValueAtTime(spaceAmount, t0);
      tail.connect(sendG);
      sendG.connect(spaceSend);
    }
    if (maxDur > 0 && maxDur < buf.duration / rate) {
      g.gain.setValueAtTime(Math.max(0.0005, gain), t0 + Math.max(0.01, maxDur - 0.04));
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + maxDur);
      src.start(t0);
      src.stop(t0 + maxDur + 0.01);
    } else {
      src.start(t0);
    }
    return () => {
      try { src.stop(); } catch {}
    };
  }

  // Generic declarative event bus connecting physics/visuals/UI -> multi-layer audio
  const bus = createAudioEventBus({
    getContext: () => (enabled && !paused ? ctx : null),
    getBusNode,
    sampleBank,
    playBuffer: playBufferOneShot,
    duckBed,
    getListenerState: () => ({
      pose: lastPose,
      cameraPose: lastCameraPose,
      hasCameraListener,
      inside: lastInside,
      cabinOpen: Math.min(1, lastShatteredCount / 2),
      rateScale: lastRateScale,
      soundSpeed: frame?.soundSpeed,
    }),
  });

  // Opening the device can block the first pointer handler. Reserve a
  // silent context during the boot fade. Keep the graph, worklet, sources
  // and resume inside the trusted gesture, including the WebKit path.
  function prepare() {
    if (muted || disposed || ctx || prepared) return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    try {
      prepared = new AudioCtx();
      if (garage) sampleBank.warmup(prepared, vehicleBank, 'garage');
      if (prepared.state === 'running') prepared.suspend().catch(() => {});
    } catch {
      prepared = null;
    }
  }

  function ensureContext() {
    if (ctx) return true;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return false;
    ctx = prepared && prepared.state !== 'closed' ? prepared : new AudioCtx();
    prepared = null;

    masterMix = ctx.createGain();
    masterMix.gain.value = 1.0;

    bedDuckBus = ctx.createGain();
    bedDuckBus.gain.value = 1.0;
    bedDuckEq = ctx.createBiquadFilter();
    bedDuckEq.type = 'lowshelf';
    bedDuckEq.frequency.value = 230;
    bedDuckEq.gain.value = 0.0;
    bedDuckBus.connect(bedDuckEq);
    bedDuckEq.connect(masterMix);

    engineBus = ctx.createGain();
    engineBus.connect(bedDuckBus);

    tyresBus = ctx.createGain();
    const tyreOutput = playerPath(tyresBus);
    tyreOutput.connect(bedDuckBus);

    weatherBus = ctx.createGain();
    weatherBus.connect(bedDuckBus);

    worldBus = ctx.createGain();
    worldBus.connect(bedDuckBus);

    eventBus = ctx.createGain();
    eventBus.connect(masterMix);

    impactBus = ctx.createGain();
    impactBus.connect(masterMix);

    scrapeBus = ctx.createGain();
    const scrapeOutput = playerPath(scrapeBus);
    scrapeOutput.connect(masterMix);

    thunderBus = ctx.createGain();
    thunderBus.connect(masterMix);

    mechBus = ctx.createGain();
    mechBus.connect(eventBus);

    uiBus = ctx.createGain();
    uiBus.connect(masterMix);

    // Full-Body Rounded Car Engine Mastering Chain:
    // Intake + Exhaust + Combustion Sub -> Chest Low-Shelf -> Baritone Body EQ ->
    // Subtle Load-Reactive Soft-Tube Warmth -> Silk Air Shelf -> Direct + arena reflections -> engineBus
    engineBodySum = ctx.createGain();
    engineBodySum.gain.value = 1.0;

    engineChestShelf = ctx.createBiquadFilter();
    engineChestShelf.type = 'lowshelf';
    engineChestShelf.frequency.value = 125;
    engineChestShelf.gain.value = 4.6;

    engineMidBodyEq = ctx.createBiquadFilter();
    engineMidBodyEq.type = 'peaking';
    engineMidBodyEq.frequency.value = 320;
    engineMidBodyEq.Q.value = 0.85;
    engineMidBodyEq.gain.value = 3.2;

    engineWarmthDrive = ctx.createGain();
    engineWarmthDrive.gain.value = 1.0;

    engineWarmthPost = ctx.createGain();
    engineWarmthPost.gain.value = 1.0;

    engineAirShelf = ctx.createBiquadFilter();
    engineAirShelf.type = 'highshelf';
    engineAirShelf.frequency.value = 5800;
    engineAirShelf.gain.value = -2.2;

    engineBodySum.connect(engineChestShelf);
    engineChestShelf.connect(engineMidBodyEq);
    engineMidBodyEq.connect(engineWarmthDrive);
    if (typeof ctx.createWaveShaper === 'function') {
      engineWarmthShaper = ctx.createWaveShaper();
      engineWarmthShaper.curve = makeWarmthCurve();
      engineWarmthShaper.oversample = '2x';
      engineWarmthDrive.connect(engineWarmthShaper);
      engineWarmthShaper.connect(engineWarmthPost);
    } else {
      engineWarmthDrive.connect(engineWarmthPost);
    }
    playerPath(engineWarmthPost).connect(engineAirShelf);

    // Keep the direct sound coherent on both speakers. Delaying one
    // channel by 1.15 ms cancelled the 435 Hz harmonic in mono. The
    // moving wall returns and stereo space send provide the width.
    engineAirShelf.connect(engineBus);
    engineReflections = ctx.createBiquadFilter();
    engineReflections.type = 'lowshelf';
    engineReflections.frequency.value = 550;
    engineReflections.gain.value = -10;
    engineAirShelf.connect(engineReflections);

    // Front-Intake vs. Rear-Exhaust Spatial Engine Split + Straight-Cut Dogbox Whine
    engineIntakeHp = ctx.createBiquadFilter();
    engineIntakeHp.type = 'highpass';
    engineIntakeHp.frequency.value = 115;
    motorIntake = ctx.createGain();
    motorIntake.gain.value = 0;
    motorIntake.connect(engineIntakeHp);
    engineIntakeFilter = ctx.createBiquadFilter();
    engineIntakeFilter.type = 'lowpass';
    engineIntakeFilter.frequency.value = 5200;
    engineIntakeBus = ctx.createGain();
    engineIntakeBus.gain.value = 0.78;
    engineIntakeHp.connect(engineIntakeFilter);
    engineIntakeFilter.connect(engineIntakeBus);
    engineIntakeBus.connect(engineBodySum);

    engineExhaustHp = ctx.createBiquadFilter();
    engineExhaustHp.type = 'highpass';
    engineExhaustHp.frequency.value = 34;
    engineExhaustFilter = ctx.createBiquadFilter();
    engineExhaustFilter.type = 'lowpass';
    engineExhaustFilter.frequency.value = 3800;
    engineExhaustBus = ctx.createGain();
    engineExhaustBus.gain.value = 0.98;
    engineExhaustEdge = createExhaustShelf(engineExhaustFilter);
    engineExhaustHp.connect(engineExhaustEdge);
    engineExhaustFilter.connect(engineExhaustBus);
    engineExhaustBus.connect(engineBodySum);

    // Dual Parallel Velvet-noise Space Convolver Crossfader (Valley / Garage / Cabin — zero clicks!)
    spaceSend = ctx.createGain();
    spaceSend.gain.value = 1.0;
    spaceConvolverA = ctx.createConvolver();
    spaceConvolverA.normalize = false;
    spaceConvolverB = ctx.createConvolver();
    spaceConvolverB.normalize = false;
    spaceGainA = ctx.createGain();
    spaceGainA.gain.value = 1.0;
    spaceGainB = ctx.createGain();
    spaceGainB.gain.value = 0.0;
    activeConvolverSlot = 0;
    spaceReturn = ctx.createGain();
    spaceReturn.gain.value = 0.26;
    spaceSend.connect(spaceConvolverA);
    spaceSend.connect(spaceConvolverB);
    spaceConvolverA.connect(spaceGainA);
    spaceConvolverB.connect(spaceGainB);
    spaceGainA.connect(spaceReturn);
    spaceGainB.connect(spaceReturn);
    spaceReturn.connect(masterMix);

    // Exhaust bloom send into valley/garage space convolver
    engineExhaustSpace = ctx.createGain();
    engineExhaustSpace.gain.value = 0.22;
    engineAirShelf.connect(engineExhaustSpace);
    engineExhaustSpace.connect(spaceSend);

    const scrapeSpace = ctx.createGain();
    scrapeSpace.gain.value = 0.14;
    scrapeOutput.connect(scrapeSpace);
    scrapeSpace.connect(spaceSend);

    const tyresSpace = ctx.createGain();
    tyresSpace.gain.value = 0.14;
    tyreOutput.connect(tyresSpace);
    tyresSpace.connect(spaceSend);

    // Catastrophic wreck concussion LPF -> Master output -> 22 Hz DC block -> Glue Comp -> Look-Ahead Limiter
    masterConcussionFilter = ctx.createBiquadFilter();
    masterConcussionFilter.type = 'lowpass';
    masterConcussionFilter.frequency.value = 19500;
    masterConcussionFilter.Q.value = 0.85;

    master = ctx.createGain();
    master.gain.value = 0.0;

    const dcBlock = ctx.createBiquadFilter();
    dcBlock.type = 'highpass';
    dcBlock.frequency.value = 22;
    dcBlock.Q.value = 0.707;

    glueComp = ctx.createDynamicsCompressor();
    const initRange = DYNAMIC_RANGE_PRESETS[rangePreset] || DYNAMIC_RANGE_PRESETS.headphones;
    glueComp.threshold.value = initRange.threshold;
    glueComp.knee.value = initRange.knee;
    glueComp.ratio.value = initRange.ratio;
    glueComp.attack.value = initRange.attack;
    glueComp.release.value = initRange.release;

    fallbackLimiter = ctx.createDynamicsCompressor();
    fallbackLimiter.threshold.value = -3;
    fallbackLimiter.knee.value = 0;
    fallbackLimiter.ratio.value = 20;
    fallbackLimiter.attack.value = 0.001;
    fallbackLimiter.release.value = 0.085;

    meterTap = ctx.createGain();
    // Match the worklet limiter’s measured level under a full derby load.
    meterTap.gain.value = .82;

    masterMix.connect(masterConcussionFilter);
    masterConcussionFilter.connect(master);
    master.connect(dcBlock);
    dcBlock.connect(glueComp);
    glueComp.connect(fallbackLimiter);
    // A native compressor has finite attack. Catch simultaneous close passes
    // and hits on browsers without the lookahead processor.
    fallbackCeiling = ctx.createWaveShaper();
    fallbackCeiling.curve = Float32Array.from({length: 2049}, (_, i) => {
      const x = i / 1024 - 1;
      return Math.abs(x) < .78 ? x : Math.sign(x) * (.78 + .11 * Math.tanh((Math.abs(x) - .78) / .11));
    });
    fallbackLimiter.connect(fallbackCeiling);
    fallbackCeiling.connect(meterTap);
    meterTap.connect(ctx.destination);

    const channels = ctx.createChannelSplitter(2);
    meterTap.connect(channels);
    for (let i = 0; i < 2; i++) {
      const meter = ctx.createAnalyser();
      meter.fftSize = 2048;
      channels.connect(meter, i);
      meters.push(meter);
    }
    meterData = meters.map((m) => new Float32Array(m.fftSize));

    applyMixSnapshot(garage ? 'garage' : 'race_exterior');
    sampleBank.setOnReady((id, buf, meta) => {
      if (meta.category === 'engine') syncEngineSampleLoops();
      else if (meta.loop) syncContinuousLoops(id);
    });
    // Some samples may have decoded on the suspended context before unlock.
    syncContinuousLoops();
    return true;
  }

  let mixerStarted = false;
  function prepareRace(racing) {
    const scene = racing ? 'derby' : 'practice';
    if (!ctx || !enabled || raceScene === scene) return;
    raceScene = scene;
    if (ctx.audioWorklet) powerBanks.load(ctx, vehicleBank).catch(e => { error = String(e); });
    sampleBank.warmup(ctx, vehicleBank, scene);
    if (!mixerStarted) {
      mixerStarted = true;
      startMixer(ctx);
    }
  }

  async function startMixer(context) {
    try {
      if (!context.audioWorklet) throw new Error('AudioWorklet unavailable');
      await context.audioWorklet.addModule(workletUrl);
      if (context !== ctx) return;
      stopRivals(); // replace any temporary direct paths created while the module loaded
      mixer = new AudioWorkletNode(ctx, 'totalled-race-mixer', {
        numberOfInputs: 7,
        channelCount: 1,
        channelCountMode: 'explicit',
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      mixer.onprocessorerror = () => fallbackMixer(context, 'Audio processor stopped');
      eventBus.connect(mixer);
      engineReflections.connect(mixer);
      mixer.connect(engineBus);
      mixer.port.postMessage({ type: 'scene', garage, loading });
      if (frame) mixer.port.postMessage(frame);

      try {
        limiterNode = new AudioWorkletNode(ctx, 'totalled-lookahead-limiter', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
          channelCount: 2,
          channelCountMode: 'explicit',
        });
        glueComp.disconnect(fallbackLimiter);
        fallbackLimiter.disconnect(fallbackCeiling);
        fallbackCeiling.disconnect(meterTap);
        glueComp.connect(limiterNode);
        limiterNode.connect(meterTap);
        meterTap.gain.setTargetAtTime(1, ctx.currentTime, .03);
      } catch {
        limiterNode = null;
      }
    } catch (e) {
      fallbackMixer(context, String(e));
    }
  }

  function fallbackMixer(context, reason) {
    if (context !== ctx) return;
    error = reason;
    if (mixer) {
      eventBus.disconnect(mixer);
      engineReflections.disconnect(mixer);
      mixer.disconnect();
      mixer = null;
      stopMotor(playerMotor);
      stopRivals();
    }
  }

  function stopRivals() {
    for (const voice of rivalLoops) stopLoopVoice(voice);
    rivalLoops.fill(null);
  }

  function syncVolume() {
    clearTimeout(suspendTimer);
    if (!ctx) return;
    const audible = enabled && !paused;
    const targetMaster = audible ? (loading ? 0.14 : 0.92) * userMix.master : 0;
    master.gain.setTargetAtTime(targetMaster, ctx.currentTime, 0.019);
    if (audible) ctx.resume().catch(() => {});
    else
      suspendTimer = setTimeout(() => {
        if (ctx && (!enabled || paused)) ctx.suspend().catch(() => {});
      }, 135);
  }

  function silenceContinuousLoops() {
    if (!ctx) return;
    const now = ctx.currentTime;
    for (const v of [engLoops.idle, engLoops.mid, engLoops.rev, engLoops.decel, ...rivalLoops, ...loopVoices.values()]) {
      v?.gain.gain.setTargetAtTime(0, now, 0.03);
    }
    for (const k of Object.keys(loopTelemetry)) loopTelemetry[k] = 0;
    hornActive = false;
  }

  // Let the gain ramps above finish, then release sources from the old
  // scene. Keep decoded buffers for the next race.
  function releaseInactiveLoops() {
    if (!ctx) return;
    const retire = (voice) => {
      if (!voice) return;
      voice.src.onended = () => stopLoopVoice(voice);
      voice.src.stop(ctx.currentTime + 0.2);
    };
    for (const [id, voice] of loopVoices) {
      if (garage === (id === 'garageAmbience')) continue;
      retire(voice);
      loopVoices.delete(id);
    }
    if (!garage) return;
    for (const zone of ['idle', 'mid', 'rev', 'decel']) {
      retire(engLoops[zone]);
      engLoops[zone] = null;
    }
    rivalLoops.forEach(retire);
    rivalLoops.fill(null);
    stopMotor(playerMotor);
  }

  function resetTrackers() {
    scrapeDecay = shiftUntil = scrapeSpeedSmooth = airborneSec = prevLatG = 0;
    engineMix = null;
    lastRub = 0;
    lastCarHitMs = -Infinity;
    prevAirborne = false;
    lastAudioEventsTick = -1;
    prevCessnaPos = null;
    rivalPrevHealth.fill(-1);
    rivalPrevRev.fill(-1);
    rivalPrevWrecked.fill(0);
    prevDoorMasks.fill(-1);
    prevBumperStates.fill(-1);
    prevMirrors.fill(-1);
    prevBeadSeated.fill(-1);
    debrisPrevZ.fill(0);
    debrisPrevVz.fill(0);
    debrisTracked.fill(0);
  }

  function syncScene() {
    controls.reset();
    if (garage) bus.reset();
    frame = null;
    resetTrackers();
    mixer?.port.postMessage({ type: 'scene', garage, loading });
    silenceContinuousLoops();
    if (playerMotor.node) playerMotor.node.parameters.get('level').value = 0;
    releaseInactiveLoops();
    syncContinuousLoops();
    syncEngineSampleLoops();
    applyMixSnapshot(garage ? 'garage' : lastInside ? 'race_cockpit' : 'race_exterior');
    syncGarageAmbience();
    syncVolume();
  }

  function unlock() {
    if (disposed || muted) return false;
    if (enabled && ctx?.state === 'running') return true;
    if (!ensureContext()) return false;
    enabled = true;
    if (garage && !raceScene) sampleBank.warmup(ctx, vehicleBank, 'garage');
    if (!garage && !raceScene) prepareRace(false);
    syncGarageAmbience();
    syncVolume();
    return true;
  }

  function setHorn(active) {
    const want = !!active && enabled && !paused && !garage && !loading;
    if (want === hornActive) return;
    const rate = (VEHICLE_PERSONALITY[vehicleBank] || VEHICLE_PERSONALITY.asti).hornRate;
    hornActive = setLoop('horn', { gain: want ? (lastInside ? 0.26 : 0.4) : 0,
      rate, tau: want ? 0.012 : 0.04 }) && want;
  }

  // The contact ring carries signed lateral position in units of 0.95 m.
  // For car-to-car collisions the derby snapshot also has the contact point.
  function playerContact(pan) {
    if (!lastPose) return null;
    const side = 0.95 * pan;
    const yaw = lastPose.yaw || 0;
    return [lastPose.x + side * Math.sin(yaw), (lastPose.heave || 0) + 0.58,
      lastPose.z + side * Math.cos(yaw)];
  }

  function emitAtCar(cue, payload) {
    return bus.emit(cue, { ...payload, worldPos: playerContact(payload.pan ?? 0) });
  }

  function triggerImpact(impulseNs, ring, materialCode, pan, inside, cabinOpen, racing, carContact) {
    if (!ctx || !enabled) return;
    const mat = Math.round(materialCode) || 0;
    lastImpactMaterial = mat;
    const strength = Math.min(1.32, Math.max(0.18, impulseNs / 4200));
    const cueId = MATERIAL_CUE_BY_CODE[mat] || 'impact.metal';
    const worldPos = mat === IMPACT_MATERIAL.CAR && carContact ? carContact : playerContact(pan);
    const fired = bus.emit(cueId, { intensity: strength, pan, inside, cabinOpen, worldPos,
      sourceId: Math.round(pan) });
    if (!fired) return;
    const path = computeSpatialCue(worldPos, lastCameraPose || lastPose, 72, frame.soundSpeed);
    if (mat === IMPACT_MATERIAL.CAR) lastCarHitMs = performance.now();
    // Catastrophic hit concussion LPF dip on huge impacts (> 6,400 N*s)
    if (impulseNs > 6400) {
      triggerConcussion(clamp01((impulseNs - 5500) / 7000) * path.gainScale, path.delaySec);
    }
    // Grandstand crowd gasp on huge derby collisions
    if (racing && impulseNs > 5200) {
      bus.emit('world.crowd_gasp', { intensity: clamp01(impulseNs / 9500), delay: 0.16 + path.delaySec, inside, cabinOpen });
    }

    // Steel armor bullbar mount ring (tight damped steel bar resonance on bar yield or shear)
    if (ring) {
      playBufferOneShot(sampleBank.pick('part_snap_metal'), impactBus, {
        gain: path.gainScale * strength * (ring.detached ? 0.19 : 0.09), rate: ring.hz / 354,
        maxDur: ring.duration, pan: path.pan, spaceAmount: 0.14, delay: path.delaySec,
        lpHz: path.airLpHz, world3D: hasCameraListener ? worldPos : null,
      });
    }
  }

  function triggerLightning({ distanceM = 520, azimuth = 0, intensity = 1.0 } = {}) {
    if (!ctx || !enabled || paused || garage || loading) return;
    const dist = Math.max(40, Number(distanceM) || 520);
    const pan = Math.sin(azimuth || 0) * 0.78;
    const str = clampRange(intensity, 0.35, 1.35);
    thunderCount++;
    bus.emit(dist < 720 ? 'weather.thunder_close' : 'weather.thunder_distant', {
      intensity: str,
      distanceM: dist,
      pan,
    });
  }

  function triggerHaySmash(speed = 10, pan = 0) {
    if (!ctx || !enabled || paused || garage || loading) return;
    bus.emit('impact.hay', { intensity: clamp01(speed / 18), pan, worldPos: playerContact(pan) });
  }

  function triggerSplash(speed = 10, depth = 0.08, pan = 0) {
    if (!ctx || !enabled || paused || garage || loading) return;
    bus.emit('weather.water_splash', { intensity: clamp01((speed / 16) * (0.55 + depth * 4.5)), pan, worldPos: playerContact(pan) });
  }

  function getStats() {
    let peak = 0,
      energy = 0,
      mono = 0,
      difference = 0;
    const running = enabled && !paused && ctx?.state === 'running';
    if (running) {
      const [l, r] = meterData;
      meters[0].getFloatTimeDomainData(l);
      meters[1].getFloatTimeDomainData(r);
      for (let i = 0; i < l.length; i++) {
        peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]));
        energy += l[i] * l[i] + r[i] * r[i];
        mono += (l[i] + r[i]) ** 2 * 0.25;
        difference += l[i] * l[i] - r[i] * r[i];
      }
    }
    return {
      enabled,
      running,
      state: ctx?.state ?? 'locked',
      garage,
      loading,
      mixer: mixer ? 'worklet' : ctx ? 'samples' : 'idle',
      limiter: limiterNode ? 'worklet' : 'fallback',
      error,
      peak,
      rms: running ? Math.sqrt(energy / (2 * meterData[0].length)) : 0,
      monoRms: running ? Math.sqrt(mono / meterData[0].length) : 0,
      balance: energy ? difference / energy : 0,
      returns: frame ? Array.from(frame.returns) : [],
      road: frame?.road,
      rain: frame?.rain,
      rpm: frame?.rpm,
      gear: frame?.gear,
      load: frame?.load,
      signedLoad: frame?.signedLoad,
      boost: frame?.boost,
      shiftPhase: frame?.shiftPhase,
      cut: frame?.cut,
      engineTorque: frame?.engineTorque,
      inputShaftRpm: frame?.inputShaftRpm,
      powertrain: playerMotor.node ? 'granular' : 'loops',
      rivalBanks: rivalLoops.map(v => v?.bank ?? null),
      granularRivals: rivalLoops.filter(v => v?.node).length,
      engineMix: engineMix && { ...engineMix },
      soundSpeed: frame?.soundSpeed,
      playerDelay,
      inside: !!frame?.inside,
      activeRivals: frame?.activeRivals ?? 0,
      screenedRivals: frame?.screenedRivals ?? 0,
      rivalEchoes: frame?.rivalEchoes ?? 0,
      screenedEchoes: frame?.screenedEchoes ?? 0,
      cylinders: audioProfile.cylinders,
      vehicleBank,
      samplesLoaded: sampleBank.loadedCount,
      samplesTotal: sampleBank.totalCount,
      lastImpactMaterial,
      scrapeSpeed: scrapeSpeedSmooth,
      thunderCount,
      mixSnapshot: activeSnapshotName,
      rangePreset,
      hrtfActive: hasCameraListener,
      dualConvolver: !!(spaceConvolverA && spaceConvolverB),
      engineZonesLoaded: ['idle', 'mid', 'rev', 'decel'].filter((z) => !!engLoops[z]).length,
      activeVoices: bus.getActiveVoiceCount(),
      cueCount: bus.listCues().length,
      loops: { ...loopTelemetry },
      userMix: { ...userMix },
    };
  }

  return {
    get enabled() {
      return enabled;
    },
    // Generic declarative audio event API
    emit: (cueId, payload) => {
      if (!enabled || !ctx || paused) return false;
      return bus.emit(cueId, payload);
    },
    registerCue: (id, def) => bus.registerCue(id, def),
    listCues: () => bus.listCues(),
    getRecentEvents: (limit = 20) => bus.getRecentEvents(limit),
    subscribeEvents: (fn) => bus.subscribe(fn),
    getMixVolumes: () => ({ ...userMix }),
    setMixVolumes(partial = {}) {
      for (const k of Object.keys(DEFAULT_USER_MIX)) {
        if (typeof partial[k] === 'number' && Number.isFinite(partial[k])) {
          userMix[k] = clamp01(partial[k]);
        }
      }
      try { localStorage.setItem(mixPreference, JSON.stringify(userMix)); } catch {}
      applyMixSnapshot(activeSnapshotName);
      syncVolume();
      return { ...userMix };
    },
    getRangePreset: () => rangePreset,
    setRangePreset(next) {
      const key = DYNAMIC_RANGE_PRESETS[next] ? next : 'headphones';
      rangePreset = key;
      try { localStorage.setItem(rangePreference, key); } catch {}
      applyRangePreset(key);
      return rangePreset;
    },
    triggerConcussion,
    setHorn,
    setVehicleAudioProfile(profile) {
      if (!profile || typeof profile !== 'object') return;
      audioProfile = {
        id: profile.id,
        sampleBank: profile.sampleBank,
        cylinders: Math.max(4, Number(profile.cylinders) || 4),
        basePitchHz: Math.max(18, Number(profile.basePitchHz) || 46),
        turboWhine: Math.max(0, Math.min(1, Number(profile.turboWhine) || 0)),
        exhaustRasp: Math.max(0, Math.min(1, Number(profile.exhaustRasp) || 0.58)),
      };
      vehicleBank = resolveVehicleBank(audioProfile);
      sampleBank.prioritizeVehicle(vehicleBank);
      syncEngineSampleLoops();
      shiftUntil = 0;
    },
    playExhaust(pulse, profile, gain, inside, player, rival = -1) {
      if (!enabled || !ctx || paused || garage || loading || ctx.state !== 'running') return;
      const t = ctx.currentTime;
      const scale = gain * pulse.strength;
      const cut = pulse.kind === 'upshift';

      if (player) {
        const persona = VEHICLE_PERSONALITY[vehicleBank] || VEHICLE_PERSONALITY.asti;
        if (!cut && scale > 0.16) {
          emitAtCar('mech.backfire', { intensity: clamp01(scale * 3.3 * persona.backfireGain), inside });
        }
        if (cut) shiftUntil = t + 0.09;
      }

      if (!player && !cut) {
        const voice = rivalLoops[rival];
        if (!voice) return;
        playBufferOneShot(sampleBank.pick('backfire_pop'), voice.gain, {
          gain: Math.min(1, pulse.strength), rate: profile.cylinders === 8 ? 0.84 : 1.05,
          maxDur: 0.15, lpHz: inside ? 2200 : 5200,
        });
      }
    },
    triggerLightning,
    triggerHaySmash,
    triggerSplash,
    prepare,
    prepareRace,
    unlock,
    getStats,
    setGarage(next) {
      if (garage === !!next && !(next && paused)) return;
      garage = !!next;
      if (garage) {
        paused = false;
        raceScene = null;
        if (ctx && enabled) sampleBank.warmup(ctx, vehicleBank, 'garage');
      } else if (!raceScene) prepareRace(false);
      syncScene();
    },
    setLoading(next) {
      if (loading === !!next) return;
      loading = !!next;
      syncScene();
    },
    setSuspended(suspended) {
      paused = !!suspended;
      if (paused) setHorn(false);
      syncGarageAmbience();
      syncVolume();
    },
    toggle() {
      muted = enabled;
      try {
        localStorage.setItem(preference, muted ? 'muted' : 'enabled');
      } catch {}
      if (!muted) return unlock();
      enabled = false;
      setHorn(false);
      syncGarageAmbience();
      syncVolume();
      return false;
    },
    update(state, pose, slip = 0, wetness = 0, options = {}) {
      if (!enabled || !ctx || paused || garage || loading) return;
      if (options.racing && raceScene !== 'derby') prepareRace(true);
      frame = controls.update(state, pose, slip, wetness, options, ctx.currentTime < shiftUntil);
      mixer?.port.postMessage(frame);

      const now = ctx.currentTime;
      const elapsed = Math.max(0, Math.min(0.1, now - previousAudioTime));
      previousAudioTime = now;
      const speed = Math.abs(pose.speed);
      const inside = !!options.inside;
      const replayActive = !!options.replayActive;
      const replaySpeed = replayActive ? clampRange(options.replaySpeed ?? 0.5, 0.25, 1.5) : 1.0;
      const rateScale = replayActive ? clampRange(0.55 + replaySpeed * 0.45, 0.55, 1.25) : 1.0;
      const contacts = state.impact?.[4] ?? 0;
      let shattered = 0;
      if (state.glazing) for (const pane of state.glazing) if (pane >= 2) shattered++;
      const wsCrackCount = state.windscreenCracks
        ? Math.floor(state.windscreenCracks.length / 3)
        : state.glazing?.[0] === 1
          ? 1
          : 0;
      lastPose = pose;
      const previousInside = lastInside;
      lastInside = inside;
      lastShatteredCount = shattered;
      lastRateScale = rateScale;
      const cabinOpen = Math.min(1, shattered / 2);

      // Sync WebAudio 3D HRTF Listener to actual Three.js camera orientation!
      syncCameraListener(options.camera ?? null);
      const cam = lastCameraPose;
      const metres = cam ? Math.hypot(cam.camX - pose.x, cam.camY - (pose.heave || 0) - 0.85, cam.camZ - pose.z) || 0 : 0;
      playerDelay = metres / frame.soundSpeed;
      for (const path of playerPaths) setTravelTime(path, playerDelay, now, frame.reset || inside !== previousInside);
      // Keep normal chase framing full, then roll off as the camera retreats.
      const beyondChase = Math.max(0, metres - 6);
      const distanceGain = 1 / (1 + 0.085 * beyondChase);
      engineAirShelf.gain.setTargetAtTime(-2.2 - Math.min(21, beyondChase * 0.7), now, 0.04);

      // Determine dynamic context mix snapshot from live gameplay state!
      let groundedWheels = 0;
      if (state.corners && state.cornerStride >= 17) {
        for (let i = 0; i < 4; i++) {
          if ((state.corners[i * state.cornerStride + 16] || 0) > 80) groundedWheels++;
        }
      } else {
        groundedWheels = 4;
      }
      const isAirborneNow = groundedWheels === 0 && speed > 3.5;
      if (isAirborneNow) airborneSec += elapsed;
      else if (prevAirborne && airborneSec > 0.24) {
        emitAtCar('jump.landing', { intensity: clamp01(airborneSec * 1.15), inside, cabinOpen });
        airborneSec = 0;
      } else {
        airborneSec = 0;
      }
      prevAirborne = isAirborneNow;

      const engineHealth =
        state.mechanical && state.mechanical.length >= 3 ? clamp01(state.mechanical[2]) : 1.0;
      const steamAmt =
        state.mechanical && state.mechanical.length >= 5 ? clamp01(state.mechanical[4]) : 0;

      const nextSnap = replayActive && replaySpeed < 0.85
        ? 'replay_slowmo'
        : airborneSec > 0.20
          ? 'airborne'
          : inside
            ? 'race_cockpit'
            : engineHealth < 0.30 || steamAmt > 0.55
              ? 'damaged_critical'
              : 'race_exterior';
      applyMixSnapshot(nextSnap, {
        spacePreset: inside && cabinOpen < 0.5 ? 'cabin' : 'valley',
        spaceWet: inside ? 0.14 + cabinOpen * 0.12 : undefined,
      });

      if (frame.reset) {
        lastContacts = contacts;
        lastShattered = shattered;
        lastWindscreenCracks = wsCrackCount;
        lastGear = state.driveline?.[1] ?? 0;
        prevWaterDepth = 0;
        prevHandbrake = state.driveline?.[3] ?? 0;
        prevEngineHealth = engineHealth;
        prevLapCount = state.timing?.[3] ?? 0;
        resetTrackers();
      }

      syncEngineSampleLoops();
      syncContinuousLoops();

      const rpm = state.driveline?.[0] ?? 850;
      const gear = frame.gear;
      const handbrake = state.driveline?.[3] ?? 0;
      const exhaustLeak =
        state.mechanical && state.mechanical.length >= 11 ? clamp01(state.mechanical[10]) : 0;
      const running = frame.running;

      // The fixed-step simulation owns idle, limiter and redline on live runs.
      const persona = VEHICLE_PERSONALITY[vehicleBank] || VEHICLE_PERSONALITY.asti;
      engineMix = engineResponse(frame, frame.idleRpm || persona.idleRpm, frame.redline || persona.redline);
      const rpmNorm = engineMix.rev;
      const smoothLoad = frame.load;
      // Only the crank and replay clock set pitch, including after damage.
      const healthGain = 1 - .30 * Math.max(0, .65 - engineHealth);

      // Track thermal manifold soak for delicate cooling ticks when parked or wrecked
      if (running && rpm > 2600) {
        engineHeat = Math.min(1.0, engineHeat + elapsed * (0.04 + rpmNorm * 0.08));
      } else {
        engineHeat = Math.max(0.0, engineHeat - elapsed * 0.018);
      }

      // Above idle the phase-aligned recording carries the engine note.
      // Do not layer an independent prerecorded acceleration over it.
      const motorBlend = .58 + .42 * clamp01(rpmNorm * 7);
      const edge = engineMix.redlineMix;
      const attack = Math.max(0, frame.rpmSlope) * (1 - edge);
      const motorLevel = running ? healthGain * motorBlend
        * (.31 + .245 * smoothLoad + .075 * rpmNorm + .06 * attack + .1 * frame.blip)
        * (1 + exhaustLeak * .35) * (frame.shifting > 0 ? .35 + .65 * frame.clutch : 1) : 0;
      // Bass-heavy recordings need audible induction under torque even
      // before the final climb to redline. A real shift closes this path.
      const inlet = frame.shifting ? 0 : Math.max(engineMix.bite, (persona.intakeFloor ?? 0) * smoothLoad);
      const motor = driveMotor(playerMotor, vehicleBank, engineExhaustHp, rpm,
        frame.shifting ? 0 : frame.signedLoad, motorLevel, rateScale, inlet, engineMix.limiter);

      // Compute camera-relative Front-Intake vs. Rear-Exhaust spatial directivity!
      // camFrontDot = +1 when camera is in front of car nose, -1 when chase camera is behind tail.
      let camFrontDot = inside ? 0.65 : -0.75;
      if (!inside && lastCameraPose) {
        const toCamX = lastCameraPose.camX - (pose.x || 0);
        const toCamZ = lastCameraPose.camZ - (pose.z || 0);
        const dCam = Math.hypot(toCamX, toCamZ);
        if (dCam > 0.25) {
          const carFwdX = Math.cos(pose.yaw || 0);
          const carFwdZ = -Math.sin(pose.yaw || 0);
          camFrontDot = clampRange((toCamX * carFwdX + toCamZ * carFwdZ) / dCam, -1, 1);
        }
      }
      const frontBias = persona.rearEngine ? -camFrontDot * 0.45 : camFrontDot;
      const intakeSpatial = inside
        ? 0.90
        : clampRange(0.70 + frontBias * 0.36, 0.46, 1.08);
      const exhaustSpatial = inside
        ? 0.54 + cabinOpen * 0.34
        : clampRange(0.88 - frontBias * 0.28, 0.62, 1.12);

      if (engineIntakeBus && engineExhaustBus) {
        motorIntake.gain.setTargetAtTime((persona.intakeGain ?? .48) * Math.max(frame.throttle, frame.blip), now, .014);
        engineIntakeBus.gain.setTargetAtTime(intakeSpatial, now, 0.045);
        engineExhaustEdge.gain.setTargetAtTime(8.5 * edge, now, .018);
        engineExhaustBus.gain.setTargetAtTime(exhaustSpatial * (1 - .15 * edge), now, .045);
        engineExhaustSpace?.gain.setTargetAtTime(inside ? 0.10 + cabinOpen * 0.16 : 0.28, now, 0.06);
      }
      // Dynamic per-car acoustic body fullness: chest low-shelf, baritone mid-body peak, and load-coupled warm saturation
      if (engineChestShelf && engineMidBodyEq) {
        const dynChest = (persona.chestDb ?? 4.6) + smoothLoad * 2.4 + (inside ? 1.0 : 0.0)
          - 1.5 * engineMix.bite;
        engineChestShelf.gain.setTargetAtTime(dynChest, now, 0.05);
        // Keep the exhaust body audible under the separate intake recording.
        const body = persona.bodyHz ?? 320;
        engineMidBodyEq.frequency.setTargetAtTime(body + 95 * engineMix.bite, now, .04);
        engineMidBodyEq.gain.setTargetAtTime((persona.bodyDb ?? 3.2) + smoothLoad * 1.1 + (motor ? -2 : 3) * engineMix.bite, now, 0.05);
      }
      if (engineWarmthDrive && engineWarmthPost) {
        const drive = 0.90 + smoothLoad * 0.68 + rpmNorm * 0.18 + .25 * edge;
        engineWarmthDrive.gain.setTargetAtTime(drive, now, 0.05);
        engineWarmthPost.gain.setTargetAtTime(distanceGain / Math.pow(drive, 0.68), now, 0.05);
      }
      if (engLoops.idle || engLoops.mid || engLoops.rev || engLoops.decel) {
        const cabinAtten = inside ? 0.78 + 0.16 * cabinOpen : 1.0;
        const commonMul = running ? (1 + exhaustLeak * 0.52) * cabinAtten * healthGain : 0;
        const pitch = engineMix.pitch * rateScale;
        const fallback = motor ? 0 : commonMul;
        const coast = engLoops.decel ? engineMix.coast : 0;
        const shiftTau = frame.shifting ? 0.012 : 0.028;
        // Preserve a continuous motor note while the loaded recordings
        // come in, including during the first asynchronous decodes.
        tuneZone(engLoops.idle, pitch * 0.90,
          commonMul * (motor ? 1 - motorBlend : 1) * persona.idleGain * (engLoops.mid ? engineMix.idle : 0.76), 0.55, 0.85, now, shiftTau);
        tuneZone(engLoops.mid, pitch * 0.45,
          fallback * persona.midGain * engineMix.mid, .74, .82, now, shiftTau);
        tuneZone(engLoops.rev, pitch * 0.36,
          fallback * persona.revGain * engineMix.high, .86, .92, now, shiftTau);
        tuneZone(engLoops.decel, pitch * 0.47,
          fallback * persona.decelGain * coast, .32, 1.05, now, shiftTau);

        const exhaustLp =
          (persona.lpfMin + (persona.lpfMax - persona.lpfMin) * (0.28 + 0.44 * rpmNorm + 0.36 * smoothLoad)) *
          (inside ? 0.52 + 0.38 * cabinOpen : 1.0) *
          (1 + exhaustLeak * 0.32);
        const intakeLp =
          (persona.lpfMin * 1.35 + (persona.lpfMax * 1.25 - persona.lpfMin) * (0.34 + 0.42 * rpmNorm + 0.34 * smoothLoad)) *
          (inside ? 0.78 + 0.20 * cabinOpen : 1.0);
        engineExhaustFilter?.frequency.setTargetAtTime(clampRange(exhaustLp, 420, 14500), now, 0.035);
        engineIntakeFilter?.frequency.setTargetAtTime(clampRange(intakeLp, 620, 16500), now, 0.035);
      }

      // Solid car body shell / floorpan structural rumble (makes the car feel weighty and grounded!)
      const bumpPeak = Math.max(frame.bumpL || 0, frame.bumpR || 0);
      setLoop('cabinChassisRumble', {
        gain: (running || speed > 1.2)
          ? clamp01((clamp01(speed / 26) * 0.26 + smoothLoad * 0.09 + bumpPeak * 0.16) * (inside ? 1.28 : 0.78))
          : 0,
        rate: (0.78 + clamp01(speed / 36) * 0.46) * rateScale,
        tau: 0.06,
      });

      // Rolling and skidding use independent per-contact mixes. A tyre
      // crossing onto a verge should not colour a skid on the other side.
      const surfaces = frame.surface;
      const tarmac = (surfaces[0] + surfaces[8] + surfaces[9] + surfaces[17]) * 0.5;
      let dirt = 0;
      for (let i = 1; i <= 5; i++) dirt += (surfaces[i] + surfaces[i + 9]) * 0.5;
      const rollSpd = clamp01((speed - 1.2) / 24);
      const tyreCabin = inside ? 0.68 + 0.28 * cabinOpen : distanceGain;
      setLoop('tyreRollDirt', {
        gain: rollSpd * dirt * 0.37 * tyreCabin,
        rate: (0.72 + clamp01(speed / 34) * 0.58) * rateScale,
        tau: 0.055,
      });
      setLoop('tyreRollTarmac', {
        gain: rollSpd * tarmac * 0.24 * tyreCabin,
        rate: (0.74 + clamp01(speed / 36) * 0.56) * rateScale,
        tau: 0.055,
      });
      for (let i = 0; i < SKID_SURFACES.length; i++) {
        const def = SKID_SURFACES[i];
        const left = frame.skid[i], right = frame.skid[i + 9];
        const shear = left + right;
        if (!shear && !loopTelemetry[def.id]) continue;
        // Decode in the race bank but create a source only on first use.
        if (!loopVoices.has(def.id)) {
          if (shear < 0.01) continue;
          const buf = sampleBank.get(def.sample);
          if (!buf) continue;
          loopVoices.set(def.id, createLoopVoice(buf, tyresBus, def));
        }
        const intensity = clamp01(shear * 0.48);
        setLoop(def.id, {
          gain: intensity * def.level * tyreCabin,
          rate: (0.76 + frame.slip * 0.35 + clamp01(speed / 38) * 0.24) * rateScale,
          pan: 0.68 * (right - left) / Math.max(0.05, shear),
          tau: intensity > 0 ? 0.023 : 0.055,
        });
      }

      // A locked wheel still slides but there is no rotor friction on that corner.
      const brakeActive = clamp01(frame.brakeL + frame.brakeR);
      const brakePan = 0.6 * (frame.brakeR - frame.brakeL) / Math.max(0.05, frame.brakeL + frame.brakeR);
      setLoop('brakePadGrind', {
        gain: brakeActive * 0.15 * (inside ? 0.78 + 0.20 * cabinOpen : distanceGain),
        rate: (0.76 + clamp01(speed / 32) * 0.50) * rateScale,
        pan: brakePan,
      });
      const rotorHeat = clamp01((frame.discC - 135) / 260 + brakeActive * 0.32);
      setLoop('brakeSqueal', {
        gain: clamp01(frame.pavedBrake) * rotorHeat * (1 - frame.rain * 0.45) * 0.16 * tyreCabin,
        rate: (0.90 + clamp01(speed / 28) * 0.22) * rateScale,
        pan: brakePan, tau: 0.06,
      });
      if (frame.lockup) emitAtCar('mech.brake_lockup', { intensity: clamp01(speed / 24), inside, cabinOpen });

      // High-speed aerodynamic wind rush over A-pillars & mirrors
      const aeroSpd = clamp01((speed - 12) / 34) + (isAirborneNow ? 0.28 : 0);
      setLoop('aeroWindRush', {
        gain: clamp01(aeroSpd) * (inside ? 0.14 + 0.16 * cabinOpen : 0.20),
        rate: (0.82 + clamp01(speed / 42) * 0.48) * rateScale,
        tau: 0.10,
      });

      // --- 2. Vehicle & Cockpit Mechanical Events ---
      if (running && !frame.reset && gear !== lastGear && gear !== 0) {
        emitAtCar('mech.shift_clunk', {
          intensity: (inside ? 0.76 : 0.46) + frame.load * 0.22,
          rateScale: rateScale * (frame.shift < 0 ? 0.86 : 1.06), inside, cabinOpen,
        });
      }
      if (!frame.reset && handbrake > 0.55 && prevHandbrake <= 0.25) {
        bus.emit('cockpit.handbrake', { intensity: inside ? 0.95 : 0.55, inside, cabinOpen });
      }
      if (!frame.reset && prevEngineHealth > 0.05 && engineHealth <= 0.05) {
        emitAtCar('mech.engine_seize', { intensity: 1.0, inside, cabinOpen });
        triggerConcussion(0.65);
      }
      // Hydraulic rally damper whoosh on sharp suspension compression
      if (!frame.reset && groundedWheels > 0) {
        if ((frame.bumpL || 0) > 0.36) {
          emitAtCar('mech.damper_whoosh', { intensity: clamp01(frame.bumpL * 0.9), pan: -0.58, inside, cabinOpen });
        }
        if ((frame.bumpR || 0) > 0.36) {
          emitAtCar('mech.damper_whoosh', { intensity: clamp01(frame.bumpR * 0.9), pan: 0.58, inside, cabinOpen });
        }
      }
      // Subtle strained bent-chassis creak when severely bent car twists through corners
      const maxCrush = state.impact?.[11] ?? 0;
      const latG = Math.abs(pose.steer || 0) * speed * 0.08;
      if (!frame.reset && maxCrush > 0.14 && Math.abs(latG - prevLatG) > 0.18 && speed > 2.5) {
        emitAtCar('mech.chassis_creak', { intensity: clamp01(maxCrush * 2.2), inside, cabinOpen });
      }
      prevLatG = latG;
      // Delicate hot exhaust manifold cooling ticks when parked/idle or wrecked after hard driving
      if (engineHeat > 0.22 && ((speed < 1.3 && rpm < 1450) || !running) && now >= nextExhaustTickAt) {
        emitAtCar('mech.exhaust_tick', {
          intensity: clamp01(engineHeat * 0.85),
          pan: (Math.random() - 0.5) * 0.35,
          inside,
          cabinOpen,
        });
        nextExhaustTickAt = now + 1.1 + Math.random() * 2.3;
      }
      // Only a loaded patch on loose stone or wet clay can throw these fragments.
      const wfx = state.wheelFx;
      const mudMask = options.mudMask | 0;
      if (!frame.reset && speed > 3.2 && groundedWheels > 0 && wfx && wfx.length >= 40) {
        for (let i = 0; i < 4; i++) {
          const sId = Math.round(wfx[i * 10 + 8] || 0);
          const wheelPan = i % 2 === 0 ? -0.68 : 0.68;
          const wheelLoad = state.corners?.[i * state.cornerStride + 16] ?? 2400;
          if (wheelLoad <= 80 || sId === 6 || sId === 7 || sId === 8 || options.snow > 0.5) continue;
          const muddy = sId === 4 || (mudMask & (1 << i)) !== 0;
          if (sId === 2 && !muddy) {
            const pPing = elapsed * clamp01(speed / 24) * (1.8 + slip * 7.5);
            if (Math.random() < pPing) {
              emitAtCar('surface.gravel_ping', {
                intensity: clamp01(0.32 + (speed / 30) * 0.5 + slip * 0.35),
                pan: wheelPan,
                inside,
                cabinOpen,
              });
            }
          }
          if (muddy) {
            const pMud = elapsed * clamp01(speed / 18) * (1.2 + slip * 4.2);
            if (Math.random() < pMud) {
              emitAtCar('surface.mud_squelch', {
                intensity: clamp01(0.38 + (speed / 24) * 0.45 + slip * 0.3),
                pan: wheelPan,
                inside,
                cabinOpen,
              });
            }
          }
        }
      }
      const shaft = frame.inputShaftRpm;
      const torque = clamp01(Math.abs(frame.clutchTorque) / 380);
      const reverse = gear < 0;
      setLoop('transmission', {
        gain: gear ? clamp01(shaft / 1400) * (.04 + .105 * torque + (reverse ? .09 : 0))
          * (inside ? 1 : .56) : 0,
        rate: (.48 + Math.min(1.6, shaft / 5200)) * rateScale, tau: .026,
      });
      const boost = persona.hasFlutter ? frame.boost : 0;
      setLoop('compressor', {
        gain: running ? boost * boost * audioProfile.turboWhine * (inside ? .065 : .085) : 0,
        rate: (.52 + .52 * boost) * rateScale,
        lpHz: 2800 + 5800 * boost, tau: .035,
      });
      if (running && persona.hasFlutter && frame.release) {
        emitAtCar('mech.turbo_flutter', { intensity: frame.release, inside, cabinOpen });
      }
      // Exhaust pulses belong to the shared flash tracker in exhaust.mjs.
      lastGear = gear;
      prevHandbrake = handbrake;
      prevEngineHealth = engineHealth;

      // --- 3. Detaching Doors, Bumpers, Mirrors & Tyre Blowouts (Synced 1:1 to Rust!) ---
      let bonnetDetached = false;
      if (state.doors && state.doorCount && state.doorStride) {
        for (let i = 0; i < Math.min(6, state.doorCount); i++) {
          const mask = Math.round(state.doors[i * state.doorStride + 1] ?? 7);
          if (i === 4 && mask === 0) bonnetDetached = true;
          if (prevDoorMasks[i] > 0 && mask === 0) {
            const pan = i === 0 || i === 2 ? -0.75 : i === 1 || i === 3 ? 0.75 : 0;
            emitAtCar('part.door_detach', { intensity: 0.92, pan, inside, cabinOpen });
          }
          prevDoorMasks[i] = mask;
        }
      }
      let draggingBumper = false;
      if (state.bumpers && state.bumperCount && state.bumperStride) {
        for (let i = 0; i < Math.min(2, state.bumperCount); i++) {
          const st = Math.round(state.bumpers[i * state.bumperStride] ?? 0);
          if (st === 1) draggingBumper = true;
          if (prevBumperStates[i] >= 0 && st > prevBumperStates[i]) {
            if (st === 1) emitAtCar('part.bumper_loose', { intensity: 0.70, inside, cabinOpen });
            else if (st >= 2) emitAtCar('part.bumper_detach', { intensity: 0.95, inside, cabinOpen });
          }
          prevBumperStates[i] = st;
        }
      }
      if (state.mirrors && state.mirrors.length >= 2) {
        for (let i = 0; i < 2; i++) {
          const intact = state.mirrors[i] ? 1 : 0;
          if (prevMirrors[i] === 1 && intact === 0) {
            emitAtCar('part.mirror_snap', { intensity: 0.80, pan: i === 0 ? -0.82 : 0.82, inside, cabinOpen });
          }
          prevMirrors[i] = intact;
        }
      }
      let flatWheelCount = 0;
      if (state.corners && state.cornerStride >= 10) {
        for (let i = 0; i < 4; i++) {
          const seated = state.corners[i * state.cornerStride + 9] > 0.5 ? 1 : 0;
          if (!seated) flatWheelCount++;
          if (prevBeadSeated[i] === 1 && seated === 0) {
            emitAtCar('tyre.blowout', { intensity: 0.95, pan: i % 2 === 0 ? -0.72 : 0.72, inside, cabinOpen });
          }
          prevBeadSeated[i] = seated;
        }
      }

      // Continuous damage loops: hood steam hiss, loose dragging bumper, blown flat-tyre rim clank!
      setLoop('radiatorSteam', {
        gain: steamAmt > 0.04 ? clamp01(steamAmt * 0.42 * (bonnetDetached ? 1.25 : 1.0) * (inside ? 0.85 : 1.0)) : 0,
        rate: (0.90 + steamAmt * 0.25) * rateScale,
      });
      setLoop('bumperDrag', {
        gain: draggingBumper && speed > 2.0 ? clamp01((speed / 16) * 0.34 * (inside ? 0.65 + 0.35 * cabinOpen : 1.0)) : 0,
        rate: (0.80 + Math.min(0.60, speed * 0.028)) * rateScale,
      });
      setLoop('flatTyreRim', {
        gain: flatWheelCount > 0 && speed > 1.6 && groundedWheels > 0
          ? clamp01((speed / 14) * (0.28 + flatWheelCount * 0.08) * (inside ? 0.85 : 1.0))
          : 0,
        rate: (0.62 + Math.min(1.15, speed * 0.048)) * rateScale,
      });

      // --- 5. Storm Rain, Pine Wind, Overhead Cessna & Sierra Birds ---
      const rainAmt = clamp01(options.rain ?? frame.rain ?? 0);
      const windAmt = clamp01(frame.wind ?? 0);
      setLoop('rainExt', {
        gain: rainAmt * (inside ? 0.08 + 0.18 * cabinOpen : 0.24),
        lpHz: inside ? 1800 + cabinOpen * 6200 : 9500,
        tau: 0.12,
      });
      setLoop('rainCabin', {
        gain: rainAmt * (inside ? 0.30 : 0.0),
        tau: 0.10,
      });
      const stormWind = clamp01(windAmt * 0.85 + rainAmt * 0.35 + (isAirborneNow ? 0.25 : 0));
      setLoop('windStorm', {
        gain: stormWind * (inside ? 0.05 + 0.14 * cabinOpen : 0.22),
        rate: (0.86 + stormWind * 0.32) * rateScale,
        tau: 0.15,
      });
      // Living sky: overhead Cessna prop plane spatialized with true 3D radial-velocity Doppler!
      const cessna = options.cessna;
      if (cessna?.visible) {
        let cessnaVel = null;
        if (prevCessnaPos && elapsed > 0.002) {
          cessnaVel = [
            (cessna.x - prevCessnaPos[0]) / elapsed,
            (cessna.y - prevCessnaPos[1]) / elapsed,
            (cessna.z - prevCessnaPos[2]) / elapsed,
          ];
        }
        prevCessnaPos = [cessna.x, cessna.y, cessna.z];
        const sp = computeSpatialCue([cessna.x, cessna.y, cessna.z], lastCameraPose || pose, 340, frame.soundSpeed, cessnaVel);
        setLoop('cessnaProp', {
          gain: sp.audible ? sp.gainScale * 0.19 * (inside ? 0.35 + 0.45 * cabinOpen : 1.0) : 0,
          rate: (sp.dopplerRate ?? 1.0) * rateScale,
          lpHz: Math.min(2600, sp.airLpHz),
          pan: sp.pan,
          tau: 0.14,
        });
      } else {
        prevCessnaPos = null;
        setLoop('cessnaProp', { gain: 0, tau: 0.2 });
      }
      // Subtle living Sierra foothills environment ambience with auto-presence breathing:
      // Lush and rich at idle/cruise, gracefully yielding -4 dB under full-throttle racing so the mix never gets muddy!
      const daylight = clamp01(options.daylight ?? 0.8);
      const carActivity = clamp01(rpmNorm * 0.50 + smoothLoad * 0.28 + clamp01(speed / 34) * 0.32);
      const worldBreath = 1.0 - carActivity * 0.42;
      const extCalm = (1 - rainAmt) * (1 - inside * 0.72);
      const quietDrive = 1 - clamp01((rpm - 1400) / 3800);
      setLoop('valleyBirds', { gain: daylight * extCalm * quietDrive * worldBreath * 0.13, tau: 0.35 });
      setLoop('valleyWindCalm', {
        gain: (1 - stormWind * 0.85) * extCalm * (0.085 + 0.05 * quietDrive) * worldBreath,
        tau: 0.40,
      });
      const nightAmt = clamp01((0.62 - daylight) / 0.42);
      setLoop('nightCrickets', {
        gain: nightAmt * (1 - rainAmt * 0.9) * (1 - inside * 0.78) * (0.10 + 0.06 * quietDrive) * worldBreath,
        tau: 0.45,
      });
      setLoop('arenaCrowd', {
        gain: options.racing ? (inside ? 0.04 + cabinOpen * 0.045 : 0.105) * (1 - rainAmt * 0.35) * (0.75 + 0.25 * worldBreath) : 0,
        tau: 0.45,
      });
      setLoop('garageAmbience', { gain: 0, tau: 0.25 });

      // --- 6. Deep Water / Pond Splash & Continuous Aquaplane Spray Roar ---
      let maxWaterD = 0;
      if (state.waterDepths) {
        for (let i = 0; i < state.waterDepths.length; i++) {
          if (state.waterDepths[i] > maxWaterD) maxWaterD = state.waterDepths[i];
        }
      }
      if (maxWaterD > 0.045 && prevWaterDepth <= 0.045 && speed > 4.2) {
        triggerSplash(speed, maxWaterD, 0);
      }
      setLoop('waterSpray', {
        gain: maxWaterD > 0.008 && speed > 2.2
          ? clamp01(Math.min(1, maxWaterD * 14) * clamp01(speed / 16)) * (inside ? 0.18 + 0.14 * cabinOpen : 0.34)
          : 0,
        rate: (0.86 + Math.min(0.45, speed * 0.02)) * rateScale,
        tau: 0.06,
      });
      prevWaterDepth = maxWaterD;

      // --- 7. Material-Aware Multi-Impact Ring Draining + Live Velocity-Driven Scrape & Spark Shower ---
      scrapeDecay = Math.max(0, scrapeDecay - 3.6 * elapsed);
      const impArr = state.impact;
      const liveScrapeSpeed = impArr && impArr.length >= 14 ? Number(impArr[13]) || 0 : 0;
      const liveScrapeMat = impArr && impArr.length >= 15 ? Math.round(impArr[14] || 0) : 0;
      const impMat = impArr && impArr.length >= 13 ? Math.round(impArr[12] || 0) : 0;
      const impPan = impArr && impArr.length >= 16 ? Number(impArr[15]) || 0 : 0;

      // Paint transfer gives both participants and a world-space point.
      // Consume a sequence once, even if several draws reuse the same tick.
      const dm = options.racing ? state.derbyMeta : null;
      const rub = dm?.[16] || 0;
      const newContact = !frame.reset && rub > lastRub && dm.length >= 24;
      lastRub = rub;
      const carContact = newContact ? [dm[19], dm[21], -dm[20]] : null;
      const playerHit = newContact && dm[17] === -1 ? carContact : null;
      if (newContact && dm[17] >= 0 && dm[18] >= 0) {
        bus.emit('impact.rival_crash', {
          intensity: clamp01(dm[22]), worldPos: carContact, inside, cabinOpen,
          sourceId: Math.min(dm[17], dm[18]),
        });
      }
      const ring = guardMonitor(state.armor, frame.reset, contacts > lastContacts);
      const evArr = state.audioEvents;
      const evStride = state.audioEventStride || 4;
      const stateTick = state.tick ?? -1;
      if (evArr && evArr.length >= evStride && stateTick !== lastAudioEventsTick) {
        lastAudioEventsTick = stateTick;
        let usedRing = false;
        for (let off = 0; off + evStride <= evArr.length; off += evStride) {
          const eImp = evArr[off];
          const eMat = Math.round(evArr[off + 1] || 0);
          const ePan = evArr[off + 2] || 0;
          triggerImpact(eImp, !usedRing ? ring : null, eMat, ePan, inside, cabinOpen, !!options.racing, playerHit);
          usedRing = true;
        }
      } else if (contacts > lastContacts) {
        const impNs = impArr?.[5] ?? 400;
        triggerImpact(impNs, ring, impMat, impPan, inside, cabinOpen, !!options.racing, playerHit);
      }

      if (liveScrapeSpeed > 0.55) {
        scrapeSpeedSmooth += (liveScrapeSpeed - scrapeSpeedSmooth) * Math.min(1, elapsed * 24 + 0.25);
        scrapeMatSmooth = liveScrapeMat;
        scrapeDecay = Math.max(scrapeDecay, clamp01(liveScrapeSpeed / 14));
      } else {
        scrapeSpeedSmooth = Math.max(0, scrapeSpeedSmooth - elapsed * 24);
      }

      const effScrapeSpeed = Math.max(scrapeSpeedSmooth, scrapeDecay * speed * 0.75);
      const scraping = effScrapeSpeed > 0.75 && scrapeDecay > 0.02;
      const isRubberScrape = scrapeMatSmooth === IMPACT_MATERIAL.TYRE;
      const scrapeCabinMul = inside ? 0.65 + 0.35 * cabinOpen : distanceGain;

      if (loopVoices.has('scrapeMetal') || loopVoices.has('scrapeTyre')) {
        setLoop('scrapeMetal', {
          gain: scraping && !isRubberScrape ? clamp01(effScrapeSpeed / 14) * 0.42 * scrapeCabinMul : 0,
          rate: (0.78 + Math.min(0.62, effScrapeSpeed * 0.032)) * rateScale,
          tau: 0.03,
        });
        setLoop('scrapeTyre', {
          gain: scraping && isRubberScrape ? clamp01(effScrapeSpeed / 12) * 0.36 * scrapeCabinMul : 0,
          rate: (0.84 + Math.min(0.40, effScrapeSpeed * 0.024)) * rateScale,
          tau: 0.035,
        });
        setLoop('sparks', {
          gain: scraping && !isRubberScrape && effScrapeSpeed > 3.2
            ? clamp01((effScrapeSpeed - 3.2) / 13) * 0.34 * scrapeCabinMul
            : 0,
          rate: (0.90 + Math.min(0.38, effScrapeSpeed * 0.02)) * rateScale,
          tau: 0.03,
        });
      }

      // Every rival owns a spatial path in both mixer modes.
      const r = state.derbyRivals;
      const stride = state.derbyRivalStride;
      const nowMs = performance.now();
      if ((!options.racing || !r || stride < 39) && rivalLoops.some(Boolean)) stopRivals();
      if (options.racing && r && stride >= 15) {
        const fleetList = Array.isArray(options.fleet) ? options.fleet : [];
        for (let i = 0; i < 6 && (i + 1) * stride <= r.length; i++) {
          const b = i * stride;
          const h = r[b + 10];
          const wrecked = r[b + 11] > 0.5 ? 1 : 0;
          const rev = r[b + 13];
          const prevH = rivalPrevHealth[i];
          const prevR = rivalPrevRev[i];
          const prevW = rivalPrevWrecked[i];
          rivalPrevHealth[i] = h;
          rivalPrevRev[i] = rev;
          rivalPrevWrecked[i] = wrecked;

          // Rust assigns specs by slot. Snapshot field 15 is lap progress in metres.
          if (stride >= 39) {
            const bank = fleetList[i] ? resolveVehicleBank(fleetList[i]) : SLOT_BANKS[i];
            const buf = sampleBank.get(`eng_${bank}_mid`);
            let voice = rivalLoops[i];
            if (voice && voice.src.buffer !== buf) {
              stopLoopVoice(voice);
              rivalLoops[i] = voice = null;
            }
            const level = frame.rivals[i * 6 + 2];
            if (level && buf && !voice) {
              rivalLoops[i] = voice = createLoopVoice(buf, mixer || engineBus, {
                input: mixer ? i + 1 : 0, panner: !mixer, lpHz: 4600, travel: true,
              });
              voice.bank = bank;
              voice.bed = ctx.createGain();
              voice.src.disconnect();
              voice.src.connect(voice.bed);
              voice.edge = createExhaustShelf(voice.filter);
              voice.bed.connect(voice.edge);
            }
            if (voice) {
              const travel = frame.rivalDelays[i];
              if (voice.delay && level) setTravelTime(voice.delay, travel, now, frame.reset || inside !== previousInside);
              const rpm = voice.delay ? r[b + 36] : frame.rivals[i * 6];
              const load = frame.rivals[i * 6 + 1];
              const base = 12 * (i + 1);
              const signed = state.powertrain?.[base + 3] ?? load;
              const pressure = state.powertrain?.[base + 4] ?? 0;
              const spec = VEHICLE_PERSONALITY[bank];
              const redline = state.powertrain?.[base + 1] || spec?.redline || 6800;
              const rev = clamp01(rpm / redline);
              const distance = travel * frame.soundSpeed;
              const detail = level ? clamp01((82 - distance) / 45) * clamp01((rev - .10) * 5) : 0;
              const shifting = state.powertrain?.[base + 7] < 1;
              const cut = shifting ? 0 : (state.powertrain?.[base + 11] ?? 0) * clamp01(r[b + 38]);
              const bite = shifting ? 0 : Math.max(highLoadMix(rev, Math.max(load, cut)), (spec?.intakeFloor ?? 0) * load);
              const edge = shifting ? 0 : redlineMix(rpm, redline, r[b + 38]);
              voice.edge.gain.setTargetAtTime(8.5 * edge, now, .018);
              const hasMotor = driveMotor(voice, bank, voice.edge, rpm, signed,
                detail * (.7 + .2 * pressure), rateScale, bite, cut);
              voice.bed.gain.setTargetAtTime(1 - (hasMotor ? detail : 0), now, .03);
              const blocked = mixer ? 0 : frame.blocked[i];
              voice.panNode?.pan.setTargetAtTime(frame.rivals[i * 6 + 3], now, .025);
              voice.filter.frequency.setTargetAtTime((4200 + load * 2200) / (1 + .047 * distance + blocked * 4), now, .045);
              voice.src.playbackRate.setTargetAtTime((.51 + rev * 1.12) * rateScale, now, .04);
              voice.gain.gain.setTargetAtTime(level * (1.85 + load) * (1 - .64 * blocked) * (1 - .15 * edge), now, .035);
            }
          }

          if (prevH >= 0 && !prevW && wrecked) {
            bus.emit('world.rival_wreck', { intensity: 1.0, sourceId: i, worldPos: [r[b], r[b + 2] + 0.65, -r[b + 1]], inside, cabinOpen });
            bus.emit('world.crowd_gasp', { intensity: 0.85, delay: 0.22, inside, cabinOpen });
            if (nowMs - lastCarHitMs < 1800) {
              bus.emit('stinger.takedown', { intensity: 0.92, delay: 0.06 });
            }
            continue;
          }
          if (prevH < 0 || (newContact && (dm[17] === i || dm[18] === i))) continue;
          const dh = prevH - h;
          if (dh > 0.018 || rev > prevR) {
            bus.emit('impact.rival_crash', {
              intensity: clamp01(Math.max(dh * 6.5, 0.35)),
              sourceId: i, worldPos: [r[b], r[b + 2] + 0.65, -r[b + 1]],
              inside,
              cabinOpen,
            });
          }
        }
      }
      // --- 8b. Per-Chunk Localized 3D Bouncing Metal Debris Sync ---
      const deb = state.derbyDebris;
      const debStride = state.derbyDebrisStride || 8;
      if (options.racing && deb && debStride >= 8 && elapsed > 0.002) {
        const count = Math.min(64, Math.floor(deb.length / debStride));
        for (let i = 0; i < count; i++) {
          const b = i * debStride;
          const active = deb[b + 7] > 0.5;
          if (!active) {
            debrisTracked[i] = 0;
            continue;
          }
          const dx = deb[b], dy = deb[b + 1], dz = deb[b + 2];
          if (debrisTracked[i] >= 1) {
            const vz = (dz - debrisPrevZ[i]) / elapsed;
            if (debrisTracked[i] >= 2 && debrisPrevVz[i] < -1.8 && vz > 0.2 && dz < 1.35) {
              bus.emit('debris.bounce', {
                intensity: clamp01(Math.abs(debrisPrevVz[i]) / 8.0),
                worldPos: [dx, dz, -dy],
                inside,
                cabinOpen,
              });
            }
            debrisPrevVz[i] = vz;
            debrisTracked[i] = 2;
          } else {
            debrisTracked[i] = 1;
          }
          debrisPrevZ[i] = dz;
        }
      }

      // --- 9. Lap Completion / Best Lap & Glass Events ---
      const lapCount = state.timing?.[3] ?? 0;
      const lastLapMs = state.timing?.[4] ?? 0;
      if (!frame.reset && lapCount > prevLapCount && lastLapMs > 1000) {
        const isBest = lastLapMs < prevBestLapMs;
        if (isBest) prevBestLapMs = lastLapMs;
        bus.emit(isBest ? 'race.best_lap' : 'race.lap_complete', { intensity: 0.85 });
      }
      prevLapCount = lapCount;

      if (wsCrackCount > lastWindscreenCracks) bus.emit('glass.crack', { intensity: 0.85, pan: impPan * 0.5, worldPos: playerContact(impPan), inside, cabinOpen });
      if (shattered > lastShattered) bus.emit('glass.shatter', { intensity: 0.95, pan: impPan, worldPos: playerContact(impPan), inside, cabinOpen });
      lastContacts = contacts;
      lastShattered = shattered;
      lastWindscreenCracks = wsCrackCount;
    },
    playStartTone(isGo = false) {
      if (!ctx || !enabled || paused) return;
      bus.emit(isGo ? 'stinger.start_go' : 'stinger.start_beep', { intensity: isGo ? 0.95 : 0.85 });
    },
    playWreckChime(isVictory = false) {
      if (!ctx || !enabled || paused) return;
      bus.emit(isVictory ? 'race.best_lap' : 'stinger.takedown');
    },
    playGarageCue(kind = 'pin') {
      if (!ctx || !enabled || paused || !garage || loading) return;
      const motor = kind === 'rev' || kind === 'launch';
      const pitch = clampRange(Math.sqrt(audioProfile.basePitchHz / 46), 0.74, 1.18);
      bus.emit('garage.' + kind, { inside: false, rateScale: motor ? pitch : 1 });
    },
    dispose() {
      enabled = false;
      disposed = true;
      setHorn(false);
      prepared?.close().catch(() => {});
      prepared = null;
      clearTimeout(suspendTimer);
      stopLoopVoice(engLoops.idle);
      stopLoopVoice(engLoops.mid);
      stopLoopVoice(engLoops.rev);
      stopLoopVoice(engLoops.decel);
      stopMotor(playerMotor);
      powerBanks.clear();
      engLoops.idle = engLoops.mid = engLoops.rev = engLoops.decel = null;
      for (const v of loopVoices.values()) stopLoopVoice(v);
      loopVoices.clear();
      stopRivals();
      bus.reset();
      sampleBank.dispose();
      mixer?.port.close();
      if (mixer) {
        try { eventBus.disconnect(mixer); } catch {}
      }
      mixer?.disconnect();
      mixer = null;
      limiterNode?.disconnect();
      limiterNode = null;
      meters = [];
      if (ctx) {
        ctx.close().catch(() => {});
        ctx = null;
      }
    },
  };
}

export { BUILTIN_AUDIO_CUES, DEFAULT_USER_MIX, DYNAMIC_RANGE_PRESETS, MIX_SNAPSHOTS };
