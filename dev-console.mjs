// Top-of-Screen Drop-Down Developer, QA & Bombastic Trailer Studio Console (opened with backtick `` ` ``).
//
// Features:
// - Inline as-you-type ghost autocomplete + 1-line inline option chips (zero bulky dropdown!)
// - Full Trailer Studio: `/slomo`, `/freeze`, `/step`, `/stunt`, `/cinema`, `/bloom`, `/exposure`,
//   `/doors`, `/shot`, `/hud`, `/director`, `/cam` (13 presets, 5 sequences, orbit, dolly zoom,
//   Dutch roll, handheld shake, Catmull-Rom keyframes & export), `/record` (60 fps WebM)
// - Full Engineering & QA Debug Suite: `/qa`, `/weather`, `/time`, `/clouds`, `/preset`, `/teleport`,
//   `/god`, `/repair`, `/reset`, `/unlock`, `/drive`, `/lights`, `/wipers`, `/debug` (every render &
//   world subsystem toggle + wireframe + X-Ray + scene audit + frame capture), `/stats`, `/fps`,
//   `/mem`, `/telemetry`, `/gc`, `/errors`, `/crashes`, `/printlog`, `/report`.

import { PLACERVILLE_ARENA_SPEC } from './engine/map-registry.mjs';
import { OVAL_HALF_STRAIGHT, OVAL_HALF_WIDTH, OVAL_TURN_R, CENTER_POND_X, CENTER_POND_Y, CENTER_POND_RX } from './terrain-height.mjs';
import { CAMERA_PRESETS, CINEMATIC_SEQUENCES } from './trailer-director.mjs';

export const QA_CASE_ALIASES = [
  { id: 0,  key: 'front',    label: 'Front wall impact' },
  { id: 1,  key: 'offset',   label: 'Offset barrier impact' },
  { id: 2,  key: 'side',     label: 'Side pole/barrier impact' },
  { id: 3,  key: 'rear',     label: 'Rear impact' },
  { id: 4,  key: 'rear_qtr', label: 'Rear quarter impact' },
  { id: 5,  key: 'wedge',    label: 'Rollover wedge launch' },
  { id: 6,  key: 'roof',     label: 'Roof drop test' },
  { id: 7,  key: 'car',      label: 'Car-to-car impact' },
  { id: 8,  key: 'pole',     label: 'Steel pole impact' },
  { id: 9,  key: 'tyres',    label: 'Tyre wall impact' },
  { id: 10, key: 'jersey',   label: 'Jersey barrier impact' },
  { id: 11, key: 'gravel',   label: 'Gravel trap arrest' },
  { id: 12, key: 'soft',     label: 'Soft terrain arena' },
  { id: 13, key: 'pond',     label: 'Water pond wading' },
];

const [gridX,gridY,gridYaw]=PLACERVILLE_ARENA_SPEC.spawnPose;
export const TELEPORT_SPOTS = {
  start: {xy:[gridX,gridY],yaw:gridYaw,desc:'South front straight starting grid'},
  t1: {xy:[OVAL_HALF_STRAIGHT,-OVAL_TURN_R],yaw:0,desc:'Turn 1 entry'},
  t2: {xy:[OVAL_HALF_STRAIGHT+OVAL_TURN_R,0],yaw:Math.PI/2,desc:'East apex'},
  backstretch: {xy:[20,OVAL_TURN_R],yaw:Math.PI,desc:'North back straight'},
  t3: {xy:[-OVAL_HALF_STRAIGHT,OVAL_TURN_R],yaw:Math.PI,desc:'Turn 3 entry'},
  t4: {xy:[-OVAL_HALF_STRAIGHT-OVAL_TURN_R,0],yaw:-Math.PI/2,desc:'West apex'},
  pond: {xy:[CENTER_POND_X-CENTER_POND_RX,CENTER_POND_Y],yaw:0,desc:'West bank of the infield pond'},
  gravel: {xy:[OVAL_HALF_STRAIGHT+OVAL_TURN_R+OVAL_HALF_WIDTH+.55,0],yaw:Math.PI/2,desc:'Outside shoulder of the east turn'},
  gbstart:     { xy: [ 24.0, -138.0], yaw: Math.PI,        desc: 'Gatorback Cypress MX-Rally start straight (Timber Gantry)' },
  tabletop:    { xy: [-148.0,  22.0], yaw: 0.55,           desc: 'Gatorback Main Tabletop Jump approach' },
  stepdown:    { xy: [ 72.0,  138.0], yaw: -0.58,          desc: 'Big Cypress Ridge Step-Down toward river valley' },
  ford1:       { xy: [126.0,   98.0], yaw: -0.52,          desc: 'Upper Suwannee Cypress River Ford crossing' },
  ford2:       { xy: [182.0,  -90.0], yaw: -2.92,          desc: 'Lower Flooded Slough Ford crossing' },
  bowl:        { xy: [112.0, -112.0], yaw: -1.95,          desc: '18.5 deg Final Terracotta Power-Slide Bowl' },
};

export const UNLOCK_CATALOG = [
  { id: 'asti_rally_livery',    label: 'Rook XR ’89 Heritage Rally Livery' },
  { id: 'night_endurance',      label: 'Night Endurance Floodlight Event' },
  { id: 'north_wilkesboro_pro', label: 'North Wilkesboro Pro Time Trial' },
  { id: 'free_camera',          label: 'Cinematic Trailer Director Suite' },
];

const UNLOCK_STORAGE_KEY = 'totalled_unlocks_v1';

// Command metadata powering `/help` and inline as-you-type autocomplete!
export const COMMAND_SPECS = [
  { name: 'help',      cat: 'General',     usage: '/help [command]', desc: 'Show available commands or help for one command', args: [] },
  { name: 'clear',     cat: 'General',     usage: '/clear', desc: 'Clear console output buffer', args: [] },
  { name: 'version',   cat: 'General',     usage: '/version', desc: 'Show build version, sim hash & WebGPU info', args: [] },

  // World & Atmosphere
  { name: 'map',        cat: 'World',       usage: '/map <oval|gatorback>', desc: 'Switch active world map between North Wilkesboro Oval and Gatorback Cypress MX-Rally', args: [['oval', 'gatorback']] },
  { name: 'weather',    cat: 'World',       usage: '/weather <clear|windy|rain|storm|sleet|snow> [0..1]', desc: 'Switch weather system & intensity', args: [['clear', 'windy', 'rain', 'storm', 'sleet', 'snow'], ['0.3', '0.7', '1.0']] },
  { name: 'humidity', cat: 'World', usage: '/humidity <10..100|auto>', desc: 'Incoming relative humidity in percent', args: [['auto','35','85']] },
  { name: 'wind', cat: 'World', usage: '/wind <degrees|auto> [m/s]', desc: 'Wind travels clockwise from east (90 south), speed 0 to 16 m/s', args: [['auto','0','90','180','270']] },
  { name: 'temperature', cat: 'World', usage: '/temperature <-50..55|auto>', desc: 'Set air temperature in °C or follow seasonal weather', args: [['auto', '-8', '5', '20']] },
  { name: 'season',     cat: 'World',       usage: '/season <spring|summer|autumn|winter>', desc: 'Switch world season (foliage, sun arc, atmosphere)', args: [['spring', 'summer', 'autumn', 'winter']] },
  { name: 'time',       cat: 'World',       usage: '/time <0..24|dawn|morning|midday|afternoon|evening|dusk|night>', desc: 'Set clock time of day', args: [['dawn', 'morning', 'midday', 'afternoon', 'evening', 'dusk', 'night', '14.5']] },
  { name: 'timespeed',  cat: 'World',       usage: '/timespeed <0|1|30|120|600>', desc: 'Set dynamic clock progression speed (0 = paused)', args: [['0', '1', '30', '120', '600']] },
  { name: 'dynweather', cat: 'World',       usage: '/dynweather <on|off>', desc: 'Toggle automatic evolving weather & cloud drift', args: [['on', 'off']] },
  { name: 'clouds',     cat: 'World',       usage: '/clouds <0..1>', desc: 'Set cloud coverage (0 clear .. 1 overcast)', args: [['0.0', '0.35', '0.75', '1.0']] },
  { name: 'preset',    cat: 'World',       usage: '/preset <low|medium|high|ultra>', desc: 'Apply graphics quality preset', args: [['low', 'medium', 'high', 'ultra']] },

  // Trailer & Cinema Studio
  { name: 'cam',       cat: 'Trailer & Cam', usage: '/cam <preset|move|pos|orbit|dolly|mark|play|seq|roll|shake|fov|target|speed|export|clear|reset>', desc: 'Direct cinematic camera angles, coordinates, orbits, dolly zooms & splines', args: [
    ['preset', 'move', 'pos', 'orbit', 'dolly', 'mark', 'play', 'seq', 'roll', 'shake', 'fov', 'target', 'speed', 'list', 'export', 'clear', 'reset'],
    [...Object.keys(CAMERA_PRESETS), ...Object.keys(CINEMATIC_SEQUENCES), 'car', 'free', 'pond', 'gantry', 'here'],
    Object.keys(CAMERA_PRESETS),
  ] },
  { name: 'director',  cat: 'Trailer & Cam', usage: '/director [on|off|toggle]', desc: 'Toggle free-fly cinematic camera director (hides UI)', args: [['on', 'off', 'toggle']] },
  { name: 'slomo',     cat: 'Trailer & Cam', usage: '/slomo <0.1|0.25|0.5|1|2|off>', desc: 'Scale physics & VFX time while camera stays 60 fps real time', args: [['0.1', '0.25', '0.5', '1', '1.5', '2', 'off']] },
  { name: 'freeze',    cat: 'Trailer & Cam', usage: '/freeze [on|off|toggle]', desc: 'Bullet-time freeze frame (physics frozen, camera flies free!)', args: [['on', 'off', 'toggle']] },
  { name: 'step',      cat: 'Trailer & Cam', usage: '/step [frames]', desc: 'Advance frozen simulation by N frames (1/60s each)', args: [['1', '3', '10', '30']] },
  { name: 'stunt',     cat: 'Trailer & Cam', usage: '/stunt <off|oval|drift|launch|donut|brake>', desc: 'Autonomous stunt driver so you can film moving trailer shots', args: [['oval', 'drift', 'launch', 'donut', 'brake', 'off']] },
  { name: 'cinema',    cat: 'Trailer & Cam', usage: '/cinema <off|2.39|2.35|1.85>', desc: 'GPU Cinemascope anamorphic letterbox bars (baked into clips!)', args: [['2.39', '2.35', '1.85', 'off']] },
  { name: 'bloom',     cat: 'Trailer & Cam', usage: '/bloom <0..1.5|reset>', desc: 'Tune HDR headlight, spark & wet-reflection glow gain', args: [['0', '0.18', '0.45', '0.85', '1.2', 'reset']] },
  { name: 'exposure',  cat: 'Trailer & Cam', usage: '/exposure <0.5..2.0|reset>', desc: 'Tune filmic tone-mapping exposure live', args: [['0.8', '1.05', '1.25', '1.5', 'reset']] },
  { name: 'hud',       cat: 'Trailer & Cam', usage: '/hud <off|on|toggle>', desc: 'Hide or show all driving UI cleanly', args: [['off', 'on', 'toggle']] },
  { name: 'shot',      cat: 'Trailer & Cam', usage: '/shot [name]', desc: 'Save clean lossless PNG still from WebGPU canvas', args: [['hero', 'crash', 'pond', 'oval']] },
  { name: 'record',    cat: 'Trailer & Cam', usage: '/record <start [sec]|stop|seq <name> [sec]>', desc: 'Record clean 60 fps WebM trailer clips directly from canvas', args: [['start', 'stop', 'seq'], ['intro', 'hero', 'trackside', 'crash_reel', 'orbital', '8', '12']] },
  { name: 'doors',     cat: 'Trailer & Cam', usage: '/doors <all|hood|trunk|fl|fr|rl|rr>', desc: 'Pop open/close hood, trunk & doors for reveals', args: [['all', 'hood', 'trunk', 'fl', 'fr', 'rl', 'rr']] },

  // QA & Gameplay Testing
  { name: 'derby',     cat: 'QA & Testing', usage: '/derby <race|figure8|arena|off>', desc: 'Start Oval Derby Race, Figure-8 Thunderbowl, Demolition Bowl, or exit', args: [['race', 'figure8', 'arena', 'off']] },
  { name: 'replay',    cat: 'Trailer & Cam', usage: '/replay [on|off|toggle]', desc: 'Open 10-second Crash Instant Replay with 0.1x bullet-time & orbit camera (F8)', args: [['on', 'off', 'toggle']] },
  { name: 'photo',     cat: 'Trailer & Cam', usage: '/photo [on|off|toggle]', desc: 'Freeze action in Free-Orbit Photo Mode with PNG snapshot (F7)', args: [['on', 'off', 'toggle']] },
  { name: 'recover',   cat: 'QA & Testing', usage: '/recover', desc: 'Right vehicle cleanly back onto the track preserving battle scars', args: [] },
  { name: 'qa',        cat: 'QA & Testing', usage: '/qa <front|offset|side|rear|wedge|roof|car|pole|tyres|jersey|gravel|soft|pond|list>', desc: 'Launch a QA crash or terrain test scenario', args: [['list', ...QA_CASE_ALIASES.map(c => c.key)]] },
  { name: 'teleport',  cat: 'QA & Testing', usage: '/teleport <start|t1|t2|backstretch|t3|t4|pond|gravel|x y [yaw] [kmh]>', desc: 'Warp vehicle onto LiDAR ground (optionally with launch speed km/h)', args: [Object.keys(TELEPORT_SPOTS)] },
  { name: 'velocity',  cat: 'QA & Testing', usage: '/velocity <kmh>', desc: 'Instantly launch vehicle forward at exact speed (km/h)', args: [['40', '70', '100', '140', '0']] },
  { name: 'props',     cat: 'QA & Testing', usage: '/props <status|reset>', desc: 'Inspect knocked track cones/signs/cabinets or reset all 37 props', args: [['status', 'reset']] },
  { name: 'god',       cat: 'QA & Testing', usage: '/god [on|off|toggle]', desc: 'Toggle invulnerability / zero-damage god mode', args: [['on', 'off', 'toggle']] },
  { name: 'repair',    cat: 'QA & Testing', usage: '/repair', desc: 'Repair vehicle damage immediately', args: [] },
  { name: 'reset',     cat: 'QA & Testing', usage: '/reset <car|progress>', desc: 'Reset car to start grid or wipe saved progress & PBs', args: [['car', 'progress']] },
  { name: 'unlock',    cat: 'QA & Testing', usage: '/unlock <list|all|id>', desc: 'Inspect or unlock progression items', args: [['list', 'all', ...UNLOCK_CATALOG.map(u => u.id)]] },
  { name: 'drive',     cat: 'QA & Testing', usage: '/drive <fwd|rwd|awd>', desc: 'Switch drivetrain layout', args: [['fwd', 'rwd', 'awd']] },
  { name: 'lights',    cat: 'QA & Testing', usage: '/lights <off|low|high>', desc: 'Set vehicle headlights', args: [['off', 'low', 'high']] },
  { name: 'wipers',    cat: 'QA & Testing', usage: '/wipers <auto|off|low|high>', desc: 'Set windshield wipers mode', args: [['auto', 'off', 'low', 'high']] },
  { name: 'line',      cat: 'QA & Testing', usage: '/line <full|braking|off>', desc: 'Set Forza-style 3D dynamic braking racing line', args: [['full', 'braking', 'off']] },

  // Engineering & Diagnostics
  { name: 'debug',     cat: 'Diagnostics', usage: '/debug <crashlab|offroad|figure8|arena|status|all|scene|shadows|sky|reflections|lights|mirrors|tonemap|gtao|autoexp|ca|fx|res|wireframe|xray|fog|foliage|water|dressing|particles|hitchpopup|capture> [val]', desc: 'Run debug/test maps or inspect/toggle any render or world subsystem setting', args: [
    ['crashlab', 'offroad', 'figure8', 'arena', 'status', 'all', 'scene', 'shadows', 'sky', 'reflections', 'lights', 'mirrors', 'tonemap', 'gtao', 'autoexp', 'ca', 'fx', 'res', 'wireframe', 'xray', 'fog', 'foliage', 'water', 'dressing', 'particles', 'hitchpopup', 'capture'],
    ['wall', 'pole', 'car', 'ramp', 'gravel', 'tyres', 'pond', 'on', 'off', 'toggle', 'low', 'high', 'agx', 'aces', '0.75', '1', '1.25', '2', 'start', 'stop', 'save'],
  ] },
  { name: 'stats',     cat: 'Diagnostics', usage: '/stats <all|fps|mem|telemetry|perf|forest|water|particles|car|off>', desc: 'Show live stats or toggle stat HUD overlays', args: [['all', 'fps', 'mem', 'telemetry', 'perf', 'forest', 'water', 'particles', 'car', 'off']] },
  { name: 'fps',       cat: 'Diagnostics', usage: '/fps [on|off|toggle]', desc: 'Toggle live FPS & frame-time corner badge', args: [['on', 'off', 'toggle']] },
  { name: 'mem',       cat: 'Diagnostics', usage: '/mem [on|off|toggle]', desc: 'Toggle live memory & GPU draw-call badge', args: [['on', 'off', 'toggle']] },
  { name: 'telemetry', cat: 'Diagnostics', usage: '/telemetry [off|hud|chassis|suspension|xray|contact|cycle]', desc: 'Control live vehicle telemetry & X-Ray panel', args: [['cycle', 'off', 'hud', 'chassis', 'suspension', 'xray', 'contact']] },
  { name: 'gc',        cat: 'Diagnostics', usage: '/gc', desc: 'Flush transient GPU/particle caches & trigger JS GC if exposed', args: [] },
  { name: 'errors',    cat: 'Diagnostics', usage: '/errors [count]', desc: 'Show captured runtime error & warning logs', args: [['10', '25', 'all']] },
  { name: 'crashes',   cat: 'Diagnostics', usage: '/crashes [count]', desc: 'Show vehicle crash/impact & frame-hitch logs', args: [['10', '25', 'all']] },
  { name: 'printlog',  cat: 'Diagnostics', usage: '/printlog', desc: 'Print full diagnostic & error log to DevTools + clipboard', args: [] },
  { name: 'report',    cat: 'Diagnostics', usage: '/report [optional note]', desc: 'Open Report modal or submit diagnostic report with note', args: [] },
];

export function tokenizeCommand(input) {
  const s = String(input || '').trim();
  if (!s) return { cmd: '', args: [], raw: '' };
  const tokens = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) { tokens.push(cur); cur = ''; }
    } else {
      cur += ch;
    }
  }
  if (cur) tokens.push(cur);
  const rawCmd = (tokens[0] || '').replace(/^\/+/, '').toLowerCase();
  return { cmd: rawCmd, args: tokens.slice(1), raw: s };
}

export function getAutocompleteSuggestions(rawInput, dynamicMarks = []) {
  const text = String(rawInput || '');
  const trimmedStart = text.trimStart();
  if (!trimmedStart) return [];

  const hasTrailingSpace = /\s$/.test(text);
  const trimmedBoth = trimmedStart.trimEnd();
  const parts = trimmedBoth ? trimmedBoth.split(/\s+/) : [];

  // Completing command name (triggers as soon as user types `/` or any letters!)
  if (parts.length === 0 || (parts.length === 1 && !hasTrailingSpace)) {
    const prefix = (parts[0] || '').replace(/^\/+/, '').toLowerCase();
    return COMMAND_SPECS
      .filter(s => !prefix || s.name.startsWith(prefix))
      .slice(0, 24)
      .map(s => ({
        insert: `/${s.name}`,
        label: `/${s.name}`,
        hint: s.usage,
        desc: s.desc,
        hasMoreArgs: (s.args?.length ?? 0) > 0,
      }));
  }

  // Completing arguments for a known command
  const cmdName = parts[0].replace(/^\/+/, '').toLowerCase();
  const spec = COMMAND_SPECS.find(s => s.name === cmdName);
  if (!spec) return [];

  const argIdx = hasTrailingSpace ? parts.length - 1 : parts.length - 2;
  const curFrag = hasTrailingSpace ? '' : (parts[parts.length - 1] || '').toLowerCase();
  let pool = [];
  if (cmdName === 'help' && argIdx === 0) {
    pool = COMMAND_SPECS.map(s => s.name);
  } else if (cmdName === 'cam' && argIdx >= 1) {
    const sub = (parts[1] || '').toLowerCase();
    if (sub === 'preset') pool = Object.keys(CAMERA_PRESETS);
    else if (sub === 'seq') pool = Object.keys(CINEMATIC_SEQUENCES);
    else if (sub === 'target') pool = ['car', 'free', 'pond', 'gantry'];
    else if (sub === 'move') pool = ['here', ...Object.keys(CAMERA_PRESETS), ...dynamicMarks];
    else if (sub === 'fov') pool = ['24', '32', '38', '45', '55', '68'];
    else if (sub === 'roll') pool = ['-12', '-6', '0', '6', '12'];
    else if (sub === 'shake') pool = ['0', '0.2', '0.45', '0.8'];
    else if (sub === 'orbit') pool = argIdx === 1 ? ['20', '35', '-28', '50'] : ['5', '7', '12'];
    else if (sub === 'dolly') pool = argIdx === 1 ? ['64', '26'] : ['24', '62'];
    else if (sub === 'speed') pool = ['6', '16', '32', '50'];
    else if (sub === 'play') pool = ['4', '8', '12', '16'];
  } else if (cmdName === 'debug' && argIdx === 1) {
    const sub = (parts[1] || '').toLowerCase();
    if (sub === 'shadows') pool = ['off', 'low', 'high'];
    else if (sub === 'tonemap') pool = ['agx', 'aces', 'off'];
    else if (sub === 'fx') pool = ['low', 'high'];
    else if (sub === 'res') pool = ['0.75', '1', '1.25', '2'];
    else if (sub === 'capture') pool = ['start', 'stop', 'save'];
    else if (sub !== 'status' && sub !== 'scene') pool = ['on', 'off', 'toggle'];
  } else if (cmdName === 'record' && argIdx === 1) {
    const sub = (parts[1] || '').toLowerCase();
    if (sub === 'seq') pool = Object.keys(CINEMATIC_SEQUENCES);
    else if (sub === 'start') pool = ['6', '10', '15'];
  } else {
    pool = spec.args?.[argIdx] || [];
  }

  const baseTokens = hasTrailingSpace ? parts : parts.slice(0, -1);
  const basePrefix = baseTokens.join(' ');
  return pool
    .filter(opt => !curFrag || opt.toLowerCase().startsWith(curFrag))
    .slice(0, 30)
    .map(opt => ({
      insert: `${basePrefix} ${opt}`,
      label: opt,
      hint: spec.usage,
      desc: spec.desc,
      hasMoreArgs: argIdx + 1 < (spec.args?.length ?? 0),
    }));
}

// Compute inline ghost text + matching inline option chips for zero-dropdown typing UX!
export function getInlineCompletion(rawInput, dynamicMarks = [], activeIdx = 0) {
  const text = String(rawInput || '');
  const options = getAutocompleteSuggestions(text, dynamicMarks);
  if (!text || options.length === 0) {
    return { typed: text, ghostRest: '', ghostMeta: '', options: [], activeIdx: 0, active: null };
  }
  const idx = ((activeIdx % options.length) + options.length) % options.length;
  const active = options[idx];
  let ghostRest = '';
  const lowerText = text.toLowerCase();
  const lowerInsert = active.insert.toLowerCase();
  if (lowerInsert.startsWith(lowerText)) {
    ghostRest = active.insert.slice(text.length);
  } else if (/\s$/.test(text)) {
    ghostRest = active.label;
  }
  // Show subtle parameter usage hint after the inline completion when completing the command name
  const isCompletingCmd = !/\s/.test(text.trimStart());
  let ghostMeta = '';
  if (isCompletingCmd && active.hint) {
    const spaceAt = active.hint.indexOf(' ');
    if (spaceAt > 0) ghostMeta = active.hint.slice(spaceAt + 1);
  }
  return { typed: text, ghostRest, ghostMeta, options, activeIdx: idx, active };
}

export function createDevConsole(ctx) {
  const root = document.getElementById('dev-console');
  const logEl = document.getElementById('dev-console-log');
  const inputEl = document.getElementById('dev-console-input');
  const ghostEl = document.getElementById('dev-console-ghost');
  const inlineOptsEl = document.getElementById('dev-console-inline-opts');
  const closeBtn = document.getElementById('dev-console-close');
  const helpBtn = document.getElementById('dev-console-btn-help');
  const clearBtn = document.getElementById('dev-console-btn-clear');
  const fpsPill = document.getElementById('stat-pill-fps');
  const memPill = document.getElementById('stat-pill-mem');
  const recBadge = document.getElementById('director-rec-badge');

  let open = false;
  let showFps = false;
  let showMem = false;
  let hudHidden = false;
  let godMode = false;
  let wireframeOn = false;
  let hitchPopupsEnabled = true;
  const history = [];
  let histIdx = -1;
  let inlineState = { typed: '', ghostRest: '', ghostMeta: '', options: [], activeIdx: 0, active: null };
  let activeOptIdx = 0;

  // Error & Crash ring buffers
  const errorLog = [];
  const crashLog = [];
  const MAX_LOG = 120;

  function nowTs() {
    return new Date().toISOString().slice(11, 19);
  }
  function pushError(level, message) {
    const entry = { ts: nowTs(), level, message: String(message) };
    errorLog.push(entry);
    if (errorLog.length > MAX_LOG) errorLog.shift();
    print(`${level}: ${entry.message}`, 'err');
  }
  function pushCrash(kind, detail) {
    const entry = { ts: nowTs(), kind, detail };
    crashLog.push(entry);
    if (crashLog.length > MAX_LOG) crashLog.shift();
    print(`${kind}: ${detail}`, 'warn');
  }

  // Capture runtime errors & unhandled rejections automatically
  if (typeof window !== 'undefined') {
    window.addEventListener('error', ev => {
      pushError('ERROR', ev.message || String(ev.error || 'Unknown error'));
    });
    window.addEventListener('unhandledrejection', ev => {
      pushError('PROMISE', ev.reason?.message || String(ev.reason || 'Unhandled rejection'));
    });
    const origErr = console.error.bind(console);
    console.error = (...a) => {
      pushError('CONSOLE.ERR', a.map(x => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(' '));
      origErr(...a);
    };
  }

  // Load/save progression unlocks
  function loadUnlocks() {
    try {
      const raw = localStorage.getItem(UNLOCK_STORAGE_KEY);
      if (raw) return new Set(JSON.parse(raw));
    } catch {}
    return new Set();
  }
  function saveUnlocks(set) {
    try { localStorage.setItem(UNLOCK_STORAGE_KEY, JSON.stringify([...set])); } catch {}
  }
  let unlocks = loadUnlocks();

  function print(text, cls = 'info') {
    if (!logEl) return;
    const row = document.createElement('div');
    row.className = `dc-line dc-${cls}`;
    const tsSpan = document.createElement('span');
    tsSpan.className = 'dc-ts';
    tsSpan.textContent = `[${nowTs()}]`;
    row.append(tsSpan, document.createTextNode(String(text)));
    logEl.append(row);
    while (logEl.children.length > 260) logEl.firstChild.remove();
    logEl.scrollTop = logEl.scrollHeight;
  }

  function setHudVisible(visible) {
    hudHidden = !visible;
    const hudRoot = document.getElementById('hud-root');
    if (hudRoot) hudRoot.classList.toggle('cinema-hidden', hudHidden);
    ctx.onHudHiddenChange?.(hudHidden);
  }

  function syncBadges() {
    if (fpsPill) fpsPill.classList.toggle('open', showFps);
    if (memPill) memPill.classList.toggle('open', showMem);
  }

  function renderInlineAutocomplete() {
    if (!inputEl) return;
    const val = inputEl.value;
    const marks = ctx.director?.getMarks?.() || [];
    inlineState = getInlineCompletion(val, marks, activeOptIdx);

    // 1. Render pixel-aligned inline ghost completion directly inside the input bar!
    if (ghostEl) {
      ghostEl.innerHTML = '';
      if (val && (inlineState.ghostRest || inlineState.ghostMeta)) {
        const sTyped = document.createElement('span');
        sTyped.className = 'dc-ghost-typed';
        sTyped.textContent = val;
        ghostEl.append(sTyped);
        if (inlineState.ghostRest) {
          const sRest = document.createElement('span');
          sRest.className = 'dc-ghost-rest';
          sRest.textContent = inlineState.ghostRest;
          ghostEl.append(sRest);
        }
        if (inlineState.ghostMeta) {
          const sMeta = document.createElement('span');
          sMeta.className = 'dc-ghost-meta';
          sMeta.textContent = inlineState.ghostMeta;
          ghostEl.append(sMeta);
        }
      }
    }

    // 2. Render compact 1-line inline option chips neatly inside the console bar (zero bulky dropdown!)
    if (inlineOptsEl) {
      inlineOptsEl.innerHTML = '';
      if (!val.trim()) {
        const quick = ['/cam', '/slomo', '/freeze', '/stunt', '/cinema', '/weather', '/time', '/qa', '/debug', '/record'];
        const lbl = document.createElement('span');
        lbl.className = 'dc-opt-desc';
        lbl.style.marginLeft = '0';
        lbl.textContent = 'Type / to autocomplete:';
        inlineOptsEl.append(lbl);
        for (const q of quick) {
          const chip = document.createElement('span');
          chip.className = 'dc-opt-chip';
          chip.textContent = q;
          chip.onmousedown = ev => {
            ev.preventDefault();
            inputEl.value = q + ' ';
            activeOptIdx = 0;
            renderInlineAutocomplete();
            inputEl.focus();
          };
          inlineOptsEl.append(chip);
        }
        return;
      }

      if (inlineState.options.length === 0) {
        const none = document.createElement('span');
        none.className = 'dc-opt-desc';
        none.style.marginLeft = '0';
        none.textContent = 'No matching options · Press Enter to run or /help';
        inlineOptsEl.append(none);
        return;
      }

      inlineState.options.forEach((opt, i) => {
        const chip = document.createElement('span');
        chip.className = `dc-opt-chip${i === inlineState.activeIdx ? ' active' : ''}`;
        chip.textContent = opt.label;
        chip.title = `${opt.hint} — ${opt.desc}`;
        chip.onmousedown = ev => {
          ev.preventDefault();
          inputEl.value = opt.insert + (opt.hasMoreArgs ? ' ' : '');
          activeOptIdx = 0;
          renderInlineAutocomplete();
          inputEl.focus();
        };
        inlineOptsEl.append(chip);
      });

      if (inlineState.active?.desc) {
        const desc = document.createElement('span');
        desc.className = 'dc-opt-desc';
        desc.textContent = `— ${inlineState.active.desc}`;
        inlineOptsEl.append(desc);
      }
    }
  }

  function parseToggle(arg, current) {
    const a = (arg || 'toggle').toLowerCase();
    if (a === 'on' || a === '1' || a === 'true') return true;
    if (a === 'off' || a === '0' || a === 'false') return false;
    return !current;
  }

  function execute(rawLine) {
    const line = String(rawLine || '').trim();
    if (!line) return '';
    if (history[0] !== line) history.unshift(line);
    if (history.length > 60) history.pop();
    histIdx = -1;

    print(`> ${line}`, 'cmd');
    const { cmd, args } = tokenizeCommand(line);
    const a0 = (args[0] || '').toLowerCase();
    const a1 = (args[1] || '').toLowerCase();
    const a2 = (args[2] || '').toLowerCase();

    let reply = '';
    let level = 'ok';

    switch (cmd) {
      case 'help': {
        if (a0) {
          const sp = COMMAND_SPECS.find(s => s.name === a0.replace(/^\/+/, ''));
          if (!sp) {
            reply = `No command named "/${a0}". Type /help to list all commands.`;
            level = 'err';
          } else {
            print(`${sp.usage}`, 'accent');
            print(`  ${sp.desc}`, 'info');
            if (sp.args?.[0]?.length) print(`  Options: ${sp.args[0].join(', ')}`, 'info');
          }
        } else {
          const cats = [...new Set(COMMAND_SPECS.map(s => s.cat))];
          for (const cat of cats) {
            print(`── ${cat} ──`, 'accent');
            for (const sp of COMMAND_SPECS.filter(s => s.cat === cat)) {
              print(`  ${sp.usage.padEnd(48)} ${sp.desc}`, 'info');
            }
          }
          print('Tip: Type / and press Tab or → to accept inline autocomplete · Shift+Tab cycles options.', 'info');
        }
        return;
      }

      case 'clear':
        if (logEl) logEl.innerHTML = '';
        return;

      case 'version':
        reply = `${ctx.getVersionString?.() || 'TOTALLED'} · ${ctx.getGpuInfo?.() || 'WebGPU'}`;
        break;

      case 'weather': {
        if (!['clear', 'windy', 'rain', 'storm', 'sleet', 'snow'].includes(a0)) {
          reply = 'Usage: /weather <clear|windy|rain|storm|sleet|snow> [intensity 0..1]';
          level = 'err';
          break;
        }
        const intensity = args[1] !== undefined ? Math.max(0, Math.min(1, Number(args[1]))) : undefined;
        ctx.setWeather?.(a0, Number.isFinite(intensity) ? intensity : undefined);
        reply = `Weather set to ${a0.toUpperCase()}${Number.isFinite(intensity) ? ` (${Math.round(intensity * 100)}%)` : ''}`;
        break;
      }

      case 'humidity': {
        const percent = Number(a0);
        if (a0 === 'auto') {
          ctx.setHumidity?.(null);
          reply = 'Weather controls humidity again';
        } else if (percent >= 10 && percent <= 100) {
          ctx.setHumidity?.(percent / 100);
          reply = 'Incoming humidity ' + percent + '%';
        } else {
          reply = 'Use /humidity auto or /humidity <10..100>';
          level = 'err';
        }
        break;
      }

      case 'wind': {
        const direction = Number(a0);
        const speed = args[1] === undefined ? null : Number(args[1]);
        if (a0 === 'auto') {
          ctx.setWind?.(null, null);
          reply = 'Weather controls wind again';
        } else if (a0 && Number.isFinite(direction) && (speed === null || (Number.isFinite(speed) && speed >= 0 && speed <= 16))) {
          const heading = ((direction % 360) + 360) % 360;
          ctx.setWind?.(heading, speed);
          reply = 'Wind toward ' + heading + '° clockwise from east' + (speed === null ? '' : ', base ' + speed + ' m/s');
        } else {
          reply = 'Use /wind auto or /wind <degrees> [0..16 m/s]';
          level = 'err';
        }
        break;
      }

      case 'temperature': {
        const c = Number(a0);
        if (a0 !== 'auto' && (!a0 || !Number.isFinite(c) || c < -50 || c > 55)) {
          reply = 'Use /temperature auto or enter a value from -50 to 55 °C';
          level = 'err';
          break;
        }
        ctx.setTemperature?.(a0 === 'auto' ? null : c);
        reply = a0 === 'auto' ? 'Seasonal air temperature' : `Air temperature ${c} °C`;
        break;
      }

      case 'season': {
        if (!['spring', 'summer', 'autumn', 'winter'].includes(a0)) {
          reply = 'Usage: /season <spring|summer|autumn|winter>';
          level = 'err';
          break;
        }
        ctx.patchGraphics?.({ season: a0 });
        reply = `Season set to ${a0.toUpperCase()}`;
        break;
      }

      case 'time': {
        const presets = { dawn: 6.15, morning: 9.25, midday: 12.75, noon: 12.75, afternoon: 15.5, golden: 18.2, evening: 18.4, dusk: 19.6, night: 22.5 };
        const hrs = presets[a0] !== undefined ? presets[a0] : Number(a0);
        if (!Number.isFinite(hrs)) {
          reply = 'Usage: /time <0..24|dawn|morning|midday|afternoon|evening|dusk|night>';
          level = 'err';
          break;
        }
        const wrapped = ((hrs % 24) + 24) % 24;
        ctx.setTimeOfDay?.(wrapped);
        reply = `Time of day set to ${wrapped.toFixed(1)}h`;
        break;
      }

      case 'timespeed': {
        const spd = Number(a0);
        if (!Number.isFinite(spd) || spd < 0 || spd > 1200) {
          reply = 'Usage: /timespeed <0|1|30|120|600>';
          level = 'err';
          break;
        }
        ctx.patchGraphics?.({ timeSpeed: spd });
        reply = spd === 0 ? 'Time progression PAUSED (0x).' : `Time progression set to ${spd}x.`;
        break;
      }

      case 'dynweather': {
        const next = parseToggle(a0, ctx.getGraphics?.()?.dynamicWeather ?? true);
        ctx.patchGraphics?.({ dynamicWeather: next });
        reply = `Dynamic weather evolution ${next ? 'ENABLED' : 'LOCKED (manual)'}.`;
        break;
      }

      case 'clouds': {
        const cov = Number(a0);
        if (!Number.isFinite(cov)) {
          reply = 'Usage: /clouds <0.0..1.0>';
          level = 'err';
          break;
        }
        const clamped = Math.max(0, Math.min(1, cov > 1 ? cov / 100 : cov));
        ctx.setCloudCover?.(clamped);
        reply = `Cloud coverage set to ${Math.round(clamped * 100)}%`;
        break;
      }

      case 'preset': {
        if (!['low', 'medium', 'high', 'ultra'].includes(a0)) {
          reply = 'Usage: /preset <low|medium|high|ultra>';
          level = 'err';
          break;
        }
        ctx.setGraphicsPreset?.(a0);
        reply = `Graphics quality preset set to ${a0.toUpperCase()}`;
        break;
      }

      case 'slomo': {
        if (!a0 || a0 === 'off' || a0 === 'reset') {
          ctx.setTimeScale?.(1.0);
          reply = 'Time scale reset to 1.0x (real time).';
          break;
        }
        const scale = Number(a0);
        if (!Number.isFinite(scale) || scale < 0.05 || scale > 2.5) {
          reply = 'Usage: /slomo <0.05..2.5|off> (e.g. /slomo 0.25)';
          level = 'err';
          break;
        }
        ctx.setTimeScale?.(scale);
        reply = `Time scale set to ${scale.toFixed(2)}x (Director camera remains 60 fps real time!)`;
        break;
      }

      case 'freeze': {
        const cur = ctx.isSimFrozen?.() ?? false;
        const next = parseToggle(a0, cur);
        ctx.setSimFrozen?.(next);
        reply = next
          ? 'BULLET-TIME FREEZE ON — physics & VFX frozen (fly/orbit camera freely or run /step!)'
          : 'Simulation RESUMED.';
        if (next) close();
        break;
      }

      case 'step': {
        const n = Math.max(1, Math.min(120, Math.round(Number(a0) || 1)));
        ctx.stepSimFrames?.(n);
        reply = `Stepped simulation forward by ${n} frame${n === 1 ? '' : 's'} (${(n * 16.67).toFixed(1)} ms).`;
        break;
      }

      case 'stunt': {
        const valid = ['off', 'oval', 'drift', 'launch', 'donut', 'brake'];
        if (!a0 || !valid.includes(a0)) {
          reply = `Usage: /stunt <${valid.join('|')}>`;
          level = 'err';
          break;
        }
        ctx.setStuntMode?.(a0);
        reply = a0 === 'off'
          ? 'Autonomous stunt driver OFF — manual controls restored.'
          : `Autonomous stunt driver active: ${a0.toUpperCase()} (open /cam or /director to film!)`;
        break;
      }

      case 'cinema': {
        if (!a0 || a0 === 'off') {
          ctx.setCinemaAspect?.(0);
          reply = 'Cinemascope letterbox OFF (full frame).';
          break;
        }
        const ratio = Number(a0);
        if (!Number.isFinite(ratio) || ratio < 1.3 || ratio > 3.2) {
          reply = 'Usage: /cinema <off|2.39|2.35|1.85>';
          level = 'err';
          break;
        }
        ctx.setCinemaAspect?.(ratio);
        reply = `GPU Cinemascope letterbox set to ${ratio.toFixed(2)}:1 (captured in /record & /shot!)`;
        break;
      }

      case 'bloom': {
        if (!a0 || a0 === 'reset') {
          ctx.setBloomGain?.(0.18);
          reply = 'HDR bloom gain reset to 0.18.';
          break;
        }
        const g = Number(a0);
        if (!Number.isFinite(g) || g < 0 || g > 2.0) {
          reply = 'Usage: /bloom <0..2.0|reset>';
          level = 'err';
          break;
        }
        ctx.setBloomGain?.(g);
        reply = `HDR bloom gain set to ${g.toFixed(2)}`;
        break;
      }

      case 'exposure': {
        if (!a0 || a0 === 'reset') {
          ctx.setExposure?.(1.05);
          reply = 'Tone-mapping exposure reset to 1.05.';
          break;
        }
        const ev = Number(a0);
        if (!Number.isFinite(ev) || ev < 0.25 || ev > 3.0) {
          reply = 'Usage: /exposure <0.25..3.0|reset>';
          level = 'err';
          break;
        }
        ctx.setExposure?.(ev);
        reply = `Tone-mapping exposure set to ${ev.toFixed(2)}`;
        break;
      }

      case 'shot': {
        const res = ctx.director?.takeScreenshot?.(args[0] || '');
        reply = res?.msg || 'Screenshot unavailable.';
        if (!res?.ok) level = 'err';
        break;
      }

      case 'doors': {
        const map = { fl: [0], fr: [1], rl: [2], rr: [3], hood: [4], trunk: [5], all: [0, 1, 2, 3, 4, 5] };
        const indices = map[a0];
        if (!indices) {
          reply = 'Usage: /doors <all|hood|trunk|fl|fr|rl|rr>';
          level = 'err';
          break;
        }
        ctx.toggleDoors?.(indices);
        reply = `Toggled vehicle panel(s): ${a0.toUpperCase()}`;
        break;
      }

      case 'map': {
        if (a0 === 'gatorback' || a0 === 'mx' || a0 === 'rally' || a0 === 'florida' || a0 === '1') {
          ctx.setMap?.(1);
          reply = 'Switched active map to Gatorback Cypress MX-Rally (Florida 1m LiDAR, jumps, berms & cypress river!).';
          close();
        } else if (a0 === 'oval' || a0 === 'asphalt' || a0 === 'wilkesboro' || a0 === '0') {
          ctx.setMap?.(0);
          reply = 'Switched active map to North Wilkesboro Oval (0.625 mi Asphalt Short Track).';
          close();
        } else {
          reply = 'Usage: /map <oval|gatorback>';
          level = 'err';
        }
        break;
      }

      case 'derby': {
        if (a0 === 'race' || a0 === 'oval' || a0 === '1') {
          ctx.startDerby?.(1);
          reply = 'Started 7-Car Banked Oval Banger Derby Race (3 Laps, F1 Standing Start!)';
          close();
        } else if (a0 === 'arena' || a0 === 'demo' || a0 === 'demolition' || a0 === '2') {
          ctx.startDerby?.(2);
          reply = 'Started 7-Car Infield Demolition Derby Arena (Last Car Running!)';
          close();
        } else if (a0 === 'figure8' || a0 === 'fig8' || a0 === 'f8' || a0 === '3') {
          ctx.startDerby?.(3);
          reply = 'Started 7-Car Figure-8 Thunderbowl Crossover Race (5 Laps — WATCH THE X-CROSSING!)';
          close();
        } else if (a0 === 'off' || a0 === '0') {
          ctx.startDerby?.(0);
          reply = 'Exited Derby mode (returned to solo Free Drive).';
          close();
        } else {
          reply = 'Usage: /derby <race|figure8|arena|off>';
          level = 'err';
        }
        break;
      }

      case 'replay': {
        const next = a0 === 'on' ? true : a0 === 'off' ? false : undefined;
        const on = ctx.setInstantReplay?.(next, false);
        reply = on ? 'Opened 10-Second Crash Instant Replay (Drag to orbit · Space play/pause · F8/Esc exit).' : 'Exited Instant Replay.';
        close();
        break;
      }

      case 'photo': {
        const next = a0 === 'on' ? true : a0 === 'off' ? false : undefined;
        const on = ctx.setInstantReplay?.(next, true);
        reply = on ? 'Opened Free-Orbit Photo Mode (Drag to orbit · Scroll to zoom · Click PNG to snap!).' : 'Exited Photo Mode.';
        close();
        break;
      }

      case 'recover': {
        ctx.recoverTrack?.();
        reply = 'Recovered vehicle upright onto track (preserving damage & race progress).';
        break;
      }

      case 'qa': {
        if (!a0 || a0 === 'list') {
          print('QA Scenarios (`/qa <name or id>`):', 'accent');
          for (const c of QA_CASE_ALIASES) {
            print(`  ${String(c.id).padStart(2)}  ${c.key.padEnd(10)} — ${c.label}`, 'info');
          }
          return;
        }
        const found = QA_CASE_ALIASES.find(c => c.key === a0 || String(c.id) === a0);
        if (!found) {
          reply = `Unknown QA scenario "${a0}". Run /qa list.`;
          level = 'err';
          break;
        }
        ctx.startQa?.(found.id);
        reply = `Started QA scenario #${found.id} (${found.key}: ${found.label})`;
        close();
        break;
      }

      case 'teleport': {
        if (TELEPORT_SPOTS[a0]) {
          const sp = TELEPORT_SPOTS[a0];
          const kmh = args[1] !== undefined ? Number(args[1]) : 0;
          ctx.teleportCar?.(sp.xy[0], sp.xy[1], sp.yaw, Number.isFinite(kmh) ? kmh : 0);
          reply = `Teleported to ${a0}: ${sp.desc}${kmh ? ` @ ${kmh} km/h` : ''}`;
          break;
        }
        const x = Number(args[0]);
        const y = Number(args[1]);
        const yaw = args[2] !== undefined ? Number(args[2]) : 0;
        const kmh = args[3] !== undefined ? Number(args[3]) : 0;
        if (Number.isFinite(x) && Number.isFinite(y)) {
          ctx.teleportCar?.(x, y, Number.isFinite(yaw) ? yaw : 0, Number.isFinite(kmh) ? kmh : 0);
          reply = `Teleported vehicle to (${x.toFixed(1)}, ${y.toFixed(1)}) yaw=${(yaw || 0).toFixed(2)}${kmh ? ` @ ${kmh} km/h` : ''}`;
        } else {
          reply = `Usage: /teleport <${Object.keys(TELEPORT_SPOTS).join('|')}|x y [yaw] [kmh]>`;
          level = 'err';
        }
        break;
      }

      case 'velocity': {
        const kmh = Number(a0);
        if (!Number.isFinite(kmh) || kmh < -120 || kmh > 260) {
          reply = 'Usage: /velocity <kmh> (e.g. /velocity 80)';
          level = 'err';
          break;
        }
        ctx.setCarSpeedKmh?.(kmh);
        reply = `Vehicle velocity set to ${kmh.toFixed(0)} km/h`;
        break;
      }

      case 'props': {
        if (a0 === 'reset') {
          ctx.resetTrackProps?.();
          reply = 'Reset all 37 dynamic track props (17 cones, 6 braking signs, 10 chevrons, 4 timing cabinets).';
          break;
        }
        const summary = ctx.getTrackPropsSummary?.() || { total: 37, broken: 0, awake: 0, moved: 0 };
        reply = `Track Props: ${summary.total} dynamic (moved: ${summary.moved}, sheared/broken: ${summary.broken}, moving: ${summary.awake})`;
        break;
      }

      case 'god': {
        godMode = parseToggle(a0, godMode);
        ctx.setGodMode?.(godMode);
        reply = `God mode (invulnerability) ${godMode ? 'ENABLED' : 'DISABLED'}`;
        break;
      }

      case 'repair':
        ctx.repairCar?.();
        reply = 'Vehicle repaired.';
        break;

      case 'reset': {
        if (a0 === 'car' || !a0) {
          ctx.resetCar?.();
          reply = 'Vehicle reset to North Wilkesboro start grid.';
        } else if (a0 === 'progress') {
          unlocks.clear();
          saveUnlocks(unlocks);
          ctx.resetProgress?.();
          reply = 'Reset all saved progress, personal best lap records & unlocks.';
        } else {
          reply = 'Usage: /reset <car|progress>';
          level = 'err';
        }
        break;
      }

      case 'unlock': {
        if (!a0 || a0 === 'list') {
          print('Progression Unlocks:', 'accent');
          for (const item of UNLOCK_CATALOG) {
            const has = unlocks.has(item.id);
            print(`  [${has ? 'UNLOCKED' : ' LOCKED '}] ${item.id.padEnd(22)} ${item.label}`, has ? 'ok' : 'info');
          }
          return;
        }
        if (a0 === 'all') {
          for (const item of UNLOCK_CATALOG) unlocks.add(item.id);
          saveUnlocks(unlocks);
          reply = `Unlocked ALL ${UNLOCK_CATALOG.length} items.`;
        } else {
          const item = UNLOCK_CATALOG.find(u => u.id === a0);
          if (!item) {
            reply = `Unknown unlock "${a0}". Run /unlock list.`;
            level = 'err';
          } else {
            unlocks.add(item.id);
            saveUnlocks(unlocks);
            reply = `Unlocked: ${item.label} (${item.id})`;
          }
        }
        break;
      }

      case 'drive': {
        const map = { fwd: 0, rwd: 1, awd: 2 };
        if (map[a0] === undefined) { reply = 'Usage: /drive <fwd|rwd|awd>'; level = 'err'; break; }
        ctx.setDriveLayout?.(map[a0]);
        reply = `Drivetrain set to ${a0.toUpperCase()}`;
        break;
      }

      case 'lights': {
        const map = { off: 0, low: 1, dipped: 1, high: 2, main: 2 };
        if (map[a0] === undefined) { reply = 'Usage: /lights <off|low|high>'; level = 'err'; break; }
        ctx.setHeadlights?.(map[a0]);
        reply = `Headlights set to ${a0.toUpperCase()}`;
        break;
      }

      case 'wipers': {
        const map = { auto: 3, off: 0, low: 1, slow: 1, high: 2, fast: 2 };
        if (map[a0] === undefined) { reply = 'Usage: /wipers <auto|off|low|high>'; level = 'err'; break; }
        ctx.setWipers?.(map[a0]);
        reply = `Windshield wipers set to ${a0.toUpperCase()}`;
        break;
      }

      case 'line': {
        if (!['full', 'braking', 'off'].includes(a0)) {
          reply = 'Usage: /line <full|braking|off>';
          level = 'err';
          break;
        }
        ctx.setRacingLineMode?.(a0);
        reply = `3D Racing Line set to ${a0.toUpperCase()}`;
        break;
      }

      case 'fps':
        showFps = parseToggle(a0, showFps);
        syncBadges();
        reply = `FPS overlay ${showFps ? 'ON' : 'OFF'}`;
        break;

      case 'mem':
        showMem = parseToggle(a0, showMem);
        syncBadges();
        reply = `Memory overlay ${showMem ? 'ON' : 'OFF'}`;
        break;

      case 'telemetry': {
        const modeMap = { off: 0, hud: 1, chassis: 2, suspension: 3, xray: 4, contact: 5 };
        if (!a0 || a0 === 'cycle') {
          ctx.cycleTelemetry?.();
          reply = 'Cycled vehicle telemetry mode.';
        } else if (modeMap[a0] !== undefined) {
          ctx.setTelemetryMode?.(modeMap[a0]);
          reply = `Telemetry mode set to ${a0.toUpperCase()}`;
        } else {
          reply = 'Usage: /telemetry [off|hud|chassis|suspension|xray|contact|cycle]';
          level = 'err';
        }
        break;
      }

      case 'debug': {
        if (a0 === 'crashlab') {
          const clMap = { wall: 0, front: 0, pole: 8, car: 7, ramp: 5, wedge: 5, gravel: 11, tyres: 9, pond: 13 };
          if (!a1 || clMap[a1] === undefined) {
            reply = 'Usage: /debug crashlab <wall|pole|car|ramp|gravel|tyres|pond>';
            level = 'err';
            break;
          }
          ctx.setMap?.(0);
          ctx.startQa?.(clMap[a1]);
          reply = `Launched Crash Lab debug map: ${a1.toUpperCase()} (QA #${clMap[a1]})`;
          close();
          break;
        }
        if (a0 === 'offroad') {
          ctx.setMap?.(0);
          ctx.startQa?.(12);
          reply = 'Launched legacy Off-Road soft-terrain sandbox test map (QA #12).';
          close();
          break;
        }
        if (a0 === 'figure8' || a0 === 'fig8') {
          ctx.setMap?.(0);
          ctx.startDerby?.(3);
          reply = 'Launched Figure-8 Thunderbowl debug/crossover derby mode.';
          close();
          break;
        }
        if (a0 === 'arena' || a0 === 'bowl' || a0 === 'demolition') {
          ctx.setMap?.(0);
          ctx.startDerby?.(2);
          reply = 'Launched Demolition Bowl arena debug mode.';
          close();
          break;
        }
        if (!a0 || a0 === 'status') {
          const st = ctx.getDebugStatus?.() || {};
          print('── Debug & Rendering Settings ──', 'accent');
          print(`  ${JSON.stringify({ ...st, wireframe: wireframeOn, godMode, fpsOverlay: showFps, memOverlay: showMem, hitchPopups: hitchPopupsEnabled })}`, 'info');
          return;
        }
        if (a0 === 'scene') {
          const audit = ctx.getSceneAudit?.() || {};
          print('── Live WebGPU Scene Graph Audit ──', 'accent');
          print(`  ${JSON.stringify(audit)}`, 'info');
          return;
        }
        if (a0 === 'all') {
          const on = parseToggle(a1, !(showFps && showMem));
          showFps = on;
          showMem = on;
          syncBadges();
          ctx.setTelemetryMode?.(on ? 1 : 0);
          reply = `Debug overlays (FPS, MEM, Telemetry) ${on ? 'ENABLED' : 'DISABLED'}`;
          break;
        }
        if (a0 === 'shadows') {
          if (!['off', 'low', 'high'].includes(a1)) { reply = 'Usage: /debug shadows <off|low|high>'; level = 'err'; break; }
          ctx.patchGraphics?.({ shadows: a1 });
          reply = `Sun shadows set to ${a1.toUpperCase()}`;
          break;
        }
        if (a0 === 'sky') {
          const cur = ctx.getDebugStatus?.()?.skyAndClouds ?? true;
          const on = parseToggle(a1, cur);
          ctx.patchGraphics?.({ skyAndClouds: on });
          reply = `Sky & clouds ${on ? 'ON' : 'OFF'}`;
          break;
        }
        if (a0 === 'reflections') {
          const cur = ctx.getDebugStatus?.()?.reflections ?? true;
          const on = parseToggle(a1, cur);
          ctx.patchGraphics?.({ reflections: on });
          reply = `Sky reflections (IBL) ${on ? 'ON' : 'OFF'}`;
          break;
        }
        if (a0 === 'lights') {
          const cur = ctx.getDebugStatus?.()?.vehicleLights ?? true;
          const on = parseToggle(a1, cur);
          ctx.patchGraphics?.({ vehicleLights: on });
          reply = `Vehicle dynamic lights ${on ? 'ON' : 'OFF'}`;
          break;
        }
        if (a0 === 'mirrors') {
          const cur = ctx.getDebugStatus?.()?.mirrors ?? true;
          const on = parseToggle(a1, cur);
          ctx.patchGraphics?.({ mirrors: on });
          reply = `Cockpit mirrors ${on ? 'ON' : 'OFF'}`;
          break;
        }
        if (a0 === 'tonemap') {
          if (!['agx', 'aces', 'off'].includes(a1)) { reply = 'Usage: /debug tonemap <agx|aces|off>'; level = 'err'; break; }
          ctx.patchGraphics?.({ toneMapping: a1 });
          reply = `Tone mapping set to ${a1.toUpperCase()}`;
          break;
        }
        if (a0 === 'fx') {
          if (!['low', 'high'].includes(a1)) { reply = 'Usage: /debug fx <low|high>'; level = 'err'; break; }
          ctx.patchGraphics?.({ fxQuality: a1 });
          reply = `FX quality set to ${a1.toUpperCase()}`;
          break;
        }
        if (a0 === 'res') {
          const scale = Number(a1);
          if (![0.75, 1, 1.25, 2].includes(scale)) { reply = 'Usage: /debug res <0.75|1|1.25|2>'; level = 'err'; break; }
          ctx.patchGraphics?.({ pixelRatioScale: scale });
          reply = `Resolution scale set to ${scale}x`;
          break;
        }
        if (a0 === 'wireframe') {
          wireframeOn = parseToggle(a1, wireframeOn);
          const cnt = ctx.setWireframe?.(wireframeOn) ?? 0;
          reply = `Wireframe debug ${wireframeOn ? 'ON' : 'OFF'} (${cnt} materials)`;
          break;
        }
        if (a0 === 'xray') {
          const on = parseToggle(a1, ctx.isXrayOn?.() ?? false);
          ctx.setTelemetryMode?.(on ? 4 : 0);
          reply = `Drivetrain & chassis X-Ray ${on ? 'ON' : 'OFF'}`;
          break;
        }
        if (['fog', 'foliage', 'water', 'dressing', 'particles'].includes(a0)) {
          const cur = ctx.getSubsystemVisible?.(a0) ?? true;
          const on = parseToggle(a1, cur);
          ctx.setSubsystemVisible?.(a0, on);
          reply = `World subsystem "${a0}" ${on ? 'ON' : 'OFF'}`;
          break;
        }
        if (a0 === 'gtao' || a0 === 'autoexp' || a0 === 'ca') {
          const stats = ctx.getPostPipelineStats?.() || {};
          const cur = a0 === 'gtao' ? (stats.aoEnabled ?? true) : (a0 === 'autoexp' ? (stats.autoExposureEnabled ?? true) : (stats.caEnabled ?? true));
          const on = parseToggle(a1, cur);
          ctx.setPostFeature?.(a0, on);
          reply = `Post-pipeline "${a0}" ${on ? 'ON' : 'OFF'}`;
          break;
        }
        if (a0 === 'hitchpopup') {
          hitchPopupsEnabled = parseToggle(a1, hitchPopupsEnabled);
          ctx.setHitchPopups?.(hitchPopupsEnabled);
          reply = `Automatic hitch report popups ${hitchPopupsEnabled ? 'ENABLED' : 'MUTED'}`;
          break;
        }
        if (a0 === 'capture') {
          const msg = ctx.handleFrameCapture?.(a1 || 'start') || 'Capture unavailable';
          reply = msg;
          break;
        }
        reply = 'Usage: /debug <status|all|scene|shadows|sky|reflections|lights|mirrors|tonemap|fx|res|wireframe|xray|fog|foliage|water|dressing|particles|hitchpopup|capture> [val]';
        level = 'err';
        break;
      }

      case 'stats': {
        if (!a0 || a0 === 'all') {
          showFps = true;
          showMem = true;
          syncBadges();
          const snap = ctx.getAllStats?.() || {};
          print('── Live System Stats ──', 'accent');
          for (const [k, v] of Object.entries(snap)) {
            print(`  ${k}: ${JSON.stringify(v)}`, 'info');
          }
          return;
        }
        if (a0 === 'off') {
          showFps = false; showMem = false;
          syncBadges();
          ctx.setTelemetryMode?.(0);
          reply = 'All stat & telemetry overlays hidden.';
          break;
        }
        if (a0 === 'fps') { showFps = !showFps; syncBadges(); reply = `FPS overlay ${showFps ? 'ON' : 'OFF'}`; break; }
        if (a0 === 'mem') { showMem = !showMem; syncBadges(); reply = `Memory overlay ${showMem ? 'ON' : 'OFF'}`; break; }
        if (a0 === 'telemetry') { ctx.cycleTelemetry?.(); reply = 'Toggled telemetry HUD.'; break; }
        const snap = ctx.getAllStats?.() || {};
        if (snap[a0] !== undefined) {
          print(`${a0}: ${JSON.stringify(snap[a0], null, 0)}`, 'ok');
          return;
        }
        reply = `Unknown stats category "${a0}". Try: all, fps, mem, telemetry, perf, forest, water, particles, car, off`;
        level = 'err';
        break;
      }

      case 'gc': {
        const beforeMb = performance?.memory ? (performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null;
        ctx.flushTransientPools?.();
        let triggered = false;
        if (typeof window !== 'undefined' && typeof window.gc === 'function') {
          window.gc();
          triggered = true;
        }
        const afterMb = performance?.memory ? (performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null;
        reply = `Flushed particle/skid pools${triggered ? ' & ran V8 GC' : ' (run Chrome with --js-flags=--expose-gc for forced JS GC)'}${beforeMb ? ` · Heap ${beforeMb} → ${afterMb} MB` : ''}`;
        break;
      }

      case 'errors': {
        const n = a0 === 'all' ? errorLog.length : Math.max(1, Number(a0) || 15);
        if (errorLog.length === 0) {
          reply = '0 runtime errors logged.';
          break;
        }
        print(`── Runtime Errors (${errorLog.length} total) ──`, 'accent');
        for (const e of errorLog.slice(-n)) {
          print(`  [${e.ts}] ${e.level}: ${e.message}`, 'err');
        }
        return;
      }

      case 'crashes': {
        const n = a0 === 'all' ? crashLog.length : Math.max(1, Number(a0) || 15);
        if (crashLog.length === 0) {
          reply = '0 vehicle crashes or frame hitches logged this session.';
          break;
        }
        print(`── Crash & Hitch Log (${crashLog.length} total) ──`, 'accent');
        for (const c of crashLog.slice(-n)) {
          print(`  [${c.ts}] ${c.kind}: ${c.detail}`, 'warn');
        }
        return;
      }

      case 'printlog': {
        const dump = {
          version: ctx.getVersionString?.(),
          gpu: ctx.getGpuInfo?.(),
          stats: ctx.getAllStats?.(),
          errors: errorLog,
          crashes: crashLog,
          flightRecorder: ctx.getFlightRecorder?.(),
        };
        console.log('[TOTALLED DIAGNOSTIC LOG]', dump);
        try {
          navigator.clipboard?.writeText(JSON.stringify(dump, null, 2));
          reply = `Printed full diagnostic log (${errorLog.length} errors, ${crashLog.length} crashes) to DevTools console & copied JSON to clipboard.`;
        } catch {
          reply = `Printed full diagnostic log (${errorLog.length} errors, ${crashLog.length} crashes) to DevTools console.`;
        }
        break;
      }

      case 'report': {
        const note = args.join(' ').trim();
        close();
        if (note) {
          ctx.submitReport?.(note);
          reply = `Downloading diagnostic report: "${note}"`;
        } else {
          ctx.openReportModal?.();
          return;
        }
        break;
      }

      case 'hud': {
        const wantVis = parseToggle(a0, !hudHidden);
        setHudVisible(wantVis);
        reply = `Driving HUD ${wantVis ? 'VISIBLE' : 'HIDDEN (clean cinema view)'}`;
        break;
      }

      case 'director': {
        const want = parseToggle(a0, ctx.director?.isActive?.() ?? false);
        ctx.director?.setActive?.(want, { hideHud: true });
        reply = want ? 'Trailer Director ON (WASD fly · Q/E up/down · Drag look · Wheel FOV)' : 'Trailer Director OFF';
        if (want) close();
        break;
      }

      case 'cam': {
        const dir = ctx.director;
        if (!dir) { reply = 'Camera director unavailable.'; level = 'err'; break; }
        if (!a0 || a0 === 'list') {
          print('Built-in Cinematic Presets (`/cam preset <name>`):', 'accent');
          for (const [k, v] of Object.entries(CAMERA_PRESETS)) {
            print(`  ${k.padEnd(14)} — ${v.desc}`, 'info');
          }
          print(`Sequences (\`/cam seq <name>\`): ${Object.keys(CINEMATIC_SEQUENCES).join(', ')}`, 'accent');
          print(`Saved marks (\`/cam mark [name]\`): ${dir.getMarks().join(', ') || '(none yet)'}`, 'info');
          return;
        }
        if (a0 === 'reset' || a0 === 'off') {
          dir.setActive(false);
          reply = 'Camera reset to standard driving view.';
        } else if (a0 === 'preset') {
          const p = ctx.getCarPose?.();
          const ok = dir.applyPreset(a1, p?.pos, p?.yaw ?? 0);
          reply = ok ? `Applied camera preset "${a1}"` : `Unknown preset "${a1}". Run /cam list.`;
          if (!ok) level = 'err';
          else close();
        } else if (a0 === 'pos') {
          const px = Number(args[1]), py = Number(args[2]), pz = Number(args[3]);
          if (![px, py, pz].every(Number.isFinite)) {
            reply = 'Usage: /cam pos <x> <y> <z> [targetX targetY targetZ | car]';
            level = 'err';
            break;
          }
          const hasTgt = args.length >= 7 && [Number(args[4]), Number(args[5]), Number(args[6])].every(Number.isFinite);
          const target = hasTgt ? [Number(args[4]), Number(args[5]), Number(args[6])] : (args[4] || 'car');
          dir.setPose({ pos: [px, py, pz], target });
          reply = `Director camera placed at (${px.toFixed(1)}, ${py.toFixed(1)}, ${pz.toFixed(1)})`;
          close();
        } else if (a0 === 'orbit') {
          const spd = Number(args[1]) || 28;
          const rad = Number(args[2]) || 6.2;
          const h = Number(args[3]) || 1.65;
          dir.startOrbit({ speedDeg: spd, radius: rad, height: h });
          reply = `Started 360° hero orbit (${spd}°/s, radius ${rad}m, height ${h}m)…`;
          close();
        } else if (a0 === 'dolly') {
          const f0 = Number(args[1]) || 62;
          const f1 = Number(args[2]) || 24;
          const dur = Number(args[3]) || 4.5;
          dir.startDollyZoom({ startFov: f0, endFov: f1, duration: dur });
          reply = `Started Vertigo dolly zoom (${f0}° → ${f1}° over ${dur}s)…`;
          close();
        } else if (a0 === 'roll') {
          const deg = Number(a1);
          dir.setRoll(Number.isFinite(deg) ? deg : 0);
          reply = `Camera Dutch roll set to ${(Number.isFinite(deg) ? deg : 0).toFixed(1)}°`;
        } else if (a0 === 'shake') {
          const amt = Number(a1);
          dir.setShake(Number.isFinite(amt) ? amt : 0);
          reply = `Handheld cinema shake set to ${Math.round(Math.max(0, Math.min(1, Number.isFinite(amt) ? amt : 0)) * 100)}%`;
        } else if (a0 === 'mark') {
          const p = ctx.getCarPose?.();
          const rel = args.includes('--car') || args.includes('car');
          const label = args[1] && !args[1].startsWith('--') && args[1] !== 'car' ? args[1] : null;
          const kf = dir.markCurrent(label, { relativeToCar: rel, carPos: p?.pos, carYaw: p?.yaw ?? 0 });
          reply = `Saved keyframe "${kf.name}" (${kf.mode}-anchored, FOV ${kf.fov.toFixed(0)}°, roll ${(kf.roll || 0).toFixed(0)}°) · Total marks: ${dir.getMarks().length}`;
        } else if (a0 === 'export') {
          const json = dir.exportMarksJson();
          console.log('[TOTALLED CAMERA MARKS]', json);
          try { navigator.clipboard?.writeText(json); } catch {}
          reply = `Exported ${dir.getMarks().length} camera keyframe(s) to DevTools & clipboard.`;
        } else if (a0 === 'clear') {
          dir.clearMarks();
          reply = 'Cleared all saved camera keyframes.';
        } else if (a0 === 'play') {
          const dur = Number(args[1]) || 8.0;
          const ease = args[2] || 'inout';
          const ok = dir.playMarks(dur, ease, args.includes('loop'));
          reply = ok ? `Playing smooth spline across ${dir.getMarks().length} keyframes (${dur}s, ${ease})…` : 'Need at least 2 saved marks (`/cam mark a`, `/cam mark b`).';
          if (!ok) level = 'err';
          else close();
        } else if (a0 === 'move') {
          const p = ctx.getCarPose?.();
          const dur = Number(args[3]) || 6.0;
          const ease = args[4] || 'inout';
          const ok = dir.moveBetween(a1, a2, dur, ease, p?.pos, p?.yaw ?? 0);
          reply = ok ? `Gliding smoothly from "${a1}" → "${a2}" (${dur}s)…` : 'Usage: /cam move <here|preset|mark> <preset|mark> [seconds]';
          if (!ok) level = 'err';
          else close();
        } else if (a0 === 'seq') {
          const dur = args[2] ? Number(args[2]) : null;
          const ok = dir.playSequence(a1, dur);
          reply = ok ? `Playing cinematic sequence "${a1}"…` : `Unknown sequence "${a1}". Options: ${Object.keys(CINEMATIC_SEQUENCES).join(', ')}`;
          if (!ok) level = 'err';
          else close();
        } else if (a0 === 'target') {
          if (!['car', 'free', 'pond', 'gantry'].includes(a1)) { reply = 'Usage: /cam target <car|free|pond|gantry>'; level = 'err'; break; }
          dir.setTarget(a1);
          reply = `Director camera target set to ${a1.toUpperCase()}`;
        } else if (a0 === 'fov') {
          dir.setFov(Number(a1));
          reply = `Director camera FOV set to ${Number(a1) || 45}°`;
        } else if (a0 === 'speed') {
          dir.setSpeed(Number(a1));
          reply = `Director fly speed set to ${Number(a1) || 16} m/s`;
        } else {
          reply = 'Usage: /cam <preset|move|orbit|dolly|mark|play|seq|roll|shake|fov|target|speed|list|export|clear|reset>';
          level = 'err';
        }
        break;
      }

      case 'record': {
        const dir = ctx.director;
        if (!dir) { reply = 'Clip recorder unavailable.'; level = 'err'; break; }
        if (a0 === 'stop') {
          const stopped = dir.stopRecording();
          if (recBadge) recBadge.classList.remove('open');
          reply = stopped ? 'Stopped recording — downloading WebM trailer clip.' : 'No recording active.';
        } else if (a0 === 'seq') {
          const sec = args[2] ? Number(args[2]) : 0;
          close();
          const res = dir.startRecording({ durationSec: sec, sequence: a1 || 'intro', hideHud: true });
          if (res.ok && recBadge) recBadge.classList.add('open');
          reply = res.msg;
          if (!res.ok) level = 'err';
        } else {
          const sec = a0 === 'start' ? (Number(args[1]) || 0) : (Number(a0) || 0);
          close();
          const res = dir.startRecording({ durationSec: sec, hideHud: true });
          if (res.ok && recBadge) recBadge.classList.add('open');
          reply = res.msg;
          if (!res.ok) level = 'err';
        }
        break;
      }

      default:
        reply = `Unknown command "/${cmd}". Type /help to see all commands.`;
        level = 'err';
    }

    if (reply) print(reply, level);
    return reply;
  }

  function openConsole() {
    if (open) return;
    open = true;
    root?.classList.add('open');
    ctx.onOpenChange?.(true);
    setTimeout(() => {
      inputEl?.focus();
      renderInlineAutocomplete();
    }, 10);
  }

  function close() {
    if (!open) return;
    open = false;
    root?.classList.remove('open');
    inputEl?.blur();
    ctx.onOpenChange?.(false);
  }

  function toggle() {
    if (open) close();
    else openConsole();
  }

  closeBtn?.addEventListener('click', () => close());
  helpBtn?.addEventListener('click', () => { execute('/help'); inputEl?.focus(); });
  clearBtn?.addEventListener('click', () => { execute('/clear'); inputEl?.focus(); });

  function acceptInlineCompletion() {
    if (!inputEl || !inlineState.active) return false;
    const pick = inlineState.active;
    const wantSpace = pick.hasMoreArgs || !/\s/.test(pick.insert.trim());
    inputEl.value = pick.insert + (wantSpace ? ' ' : '');
    activeOptIdx = 0;
    renderInlineAutocomplete();
    return true;
  }

  if (inputEl) {
    inputEl.addEventListener('input', () => {
      activeOptIdx = 0;
      renderInlineAutocomplete();
    });
    inputEl.addEventListener('keydown', e => {
      if (e.code === 'Backquote' || e.key === '`' || e.code === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close();
        return;
      }
      if (e.code === 'Tab') {
        e.preventDefault();
        if (e.shiftKey && inlineState.options.length > 1) {
          activeOptIdx = (activeOptIdx + 1) % inlineState.options.length;
          renderInlineAutocomplete();
        } else {
          acceptInlineCompletion();
        }
        return;
      }
      // Pressing Right Arrow at the very end of the typed line accepts the inline ghost completion!
      if (e.code === 'ArrowRight' && inputEl.selectionStart === inputEl.value.length && inlineState.ghostRest) {
        e.preventDefault();
        acceptInlineCompletion();
        return;
      }
      if (e.code === 'ArrowUp') {
        e.preventDefault();
        if (history.length > 0) {
          histIdx = Math.min(history.length - 1, histIdx + 1);
          inputEl.value = history[histIdx] || '';
          activeOptIdx = 0;
          renderInlineAutocomplete();
        }
        return;
      }
      if (e.code === 'ArrowDown') {
        e.preventDefault();
        if (histIdx > 0) {
          histIdx--;
          inputEl.value = history[histIdx] || '';
        } else {
          histIdx = -1;
          inputEl.value = '';
        }
        activeOptIdx = 0;
        renderInlineAutocomplete();
        return;
      }
      if (e.code === 'Enter') {
        e.preventDefault();
        const val = inputEl.value;
        inputEl.value = '';
        activeOptIdx = 0;
        execute(val);
        renderInlineAutocomplete();
      }
    });
  }

  // Live lightweight stat pill updater (~4 Hz, zero DOM thrash!)
  let statAccum = 0;
  let smoothFps = 60;
  let smoothMs = 16.6;
  let prevTotalCalls = 0;
  let prevTotalTris = 0;
  let prevFrames = 0;
  function updateBadges(dtSec, renderMs, renderer) {
    if (dtSec > 0.0005 && dtSec < 0.25) {
      smoothMs = smoothMs * 0.90 + (dtSec * 1000) * 0.10;
      smoothFps = 1000 / Math.max(1, smoothMs);
    }
    if (recBadge && !ctx.director?.isRecording?.()) {
      recBadge.classList.remove('open');
    }
    statAccum += dtSec;
    if (statAccum < 0.25) return;
    statAccum = 0;
    if (showFps && fpsPill) {
      fpsPill.textContent = `${smoothFps.toFixed(1)} FPS · ${smoothMs.toFixed(1)} ms (GPU ${renderMs.toFixed(1)} ms)`;
    }
    if (showMem && memPill) {
      const heap = performance?.memory
        ? `${(performance.memory.usedJSHeapSize / 1048576).toFixed(0)}/${(performance.memory.totalJSHeapSize / 1048576).toFixed(0)} MB`
        : 'Heap N/A';
      const info = renderer?.info?.render;
      const curFrames = info?.frame ?? 0;
      const curCalls = info?.drawCalls ?? info?.calls ?? 0;
      const curTris = info?.triangles ?? 0;
      const df = Math.max(1, curFrames - prevFrames);
      const callsPerFrame = curFrames > prevFrames && curCalls >= prevTotalCalls
        ? Math.round((curCalls - prevTotalCalls) / df)
        : curCalls;
      const trisPerFrame = curFrames > prevFrames && curTris >= prevTotalTris
        ? Math.round(((curTris - prevTotalTris) / df) / 1000)
        : Math.round(curTris / 1000);
      prevFrames = curFrames;
      prevTotalCalls = curCalls;
      prevTotalTris = curTris;
      memPill.textContent = `MEM ${heap} · ${callsPerFrame} draws/f · ${trisPerFrame}k tris/f`;
    }
  }

  // Welcome banner on first open
  print('TOTALLED Developer & Trailer Studio · Type / to autocomplete inline (Tab / →) · /help for all commands', 'accent');

  return {
    open: openConsole,
    close,
    toggle,
    isOpen: () => open,
    isGodMode: () => godMode,
    getDiagnostics: () => ({
      fps: Number(smoothFps.toFixed(1)),
      frameMs: Number(smoothMs.toFixed(2)),
      hudHidden,
      godMode,
      errorCount: errorLog.length,
      crashCount: crashLog.length,
      errors: errorLog.slice(-20),
      crashes: crashLog.slice(-20),
    }),
    execute,
    print,
    pushError,
    pushCrash,
    setHudVisible,
    updateBadges,
  };
}
