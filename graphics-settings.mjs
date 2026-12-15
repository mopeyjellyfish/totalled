// Persistent Graphics, Atmosphere & World Settings model for TOTALLED.
// Pure ES module (no DOM or Three.js required) so it stays unit-testable and cleanly drives
// Pause Menu UI, Lighting/Sky/Weather/Shadows, Glass/Fluid FX budgets, and Renderer config.

export const GRAPHICS_STORAGE_KEY = 'totalled.graphics.v1';

export const DEFAULT_GRAPHICS_SETTINGS = Object.freeze({
  preset: 'high',           // 'low' | 'medium' | 'high' | 'ultra' | 'custom'
  shadows: 'high',          // 'off' | 'low' | 'high'
  reflections: true,        // Sun-stripped PMREM sky/cloud IBL reflections
  skyAndClouds: true,       // Rayleigh/Mie physical sky + drifting cumulus/cirrus clouds
  cloudCoverage: 0.36,      // 0..1 @p0tatoWX sculpted cumulus towers with deep sky pockets & crisp 5:1 sunlight!
  timeOfDay: 19.0,          // Hours 0..24 (default 19.0 = 7:00 PM RDR 2 Golden-Hour California Sierra Foothills!)
  timeSpeed: 30,            // 0 = paused | 1 = real-time | 30 = scenic | 120 = fast | 600 = timelapse
  dynamicWeather: true,     // Organic evolving sky, cloud drift & seasonal weather cycles
  season: 'summer',         // 'spring' | 'summer' | 'autumn' | 'winter'
  weather: 'clear',         // 'clear' | 'windy' | 'rain' | 'storm' | 'sleet' | 'snow'
  weatherIntensity: 0.72,   // 0..1 precipitation/wind intensity
  vehicleLights: true,      // Real dynamic SpotLight headlamps + brake/reverse PointLights
  toneMapping: 'gt7',       // 'gt7' | 'agx' | 'aces' | 'neutral' | 'off'
  fxQuality: 'high',        // 'low' | 'high' (glass fracture shards, fluid droplets & puddles)
  mirrors: true,            // Cockpit planar rear-view mirrors
  racingLine: 'off',        // 'full' | 'braking' | 'off' (diegetic wet-mud groove guides naturally; press G to toggle AR line)
  pixelRatioScale: 1.0,     // 0.75 | 1.0 | 1.25 | 2.0 (1.0 locks 60 FPS on 2x Retina Safari/Apple Silicon!)
});

export const TIME_PRESETS = Object.freeze([
  { id: 'dawn', label: 'Dawn', hours: 6.15 },
  { id: 'morning', label: 'Morning', hours: 9.25 },
  { id: 'midday', label: 'Midday', hours: 12.75 },
  { id: 'afternoon', label: 'Afternoon', hours: 15.5 },
  { id: 'evening', label: 'Golden Hour', hours: 19.0 },
  { id: 'dusk', label: 'Dusk Heat', hours: 20.28 },
  { id: 'night', label: 'Night', hours: 22.5 },
]);

export const GRAPHICS_PRESETS = Object.freeze({
  low: Object.freeze({
    shadows: 'off',
    reflections: false,
    skyAndClouds: false,
    vehicleLights: false,
    toneMapping: 'gt7',
    fxQuality: 'low',
    mirrors: false,
    pixelRatioScale: 0.75,
  }),
  medium: Object.freeze({
    shadows: 'low',
    reflections: true,
    skyAndClouds: true,
    vehicleLights: true,
    toneMapping: 'gt7',
    fxQuality: 'low',
    mirrors: true,
    pixelRatioScale: 1.0,
  }),
  high: Object.freeze({
    shadows: 'high',
    reflections: true,
    skyAndClouds: true,
    vehicleLights: true,
    toneMapping: 'gt7',
    fxQuality: 'high',
    mirrors: true,
    pixelRatioScale: 1.0,
  }),
  ultra: Object.freeze({
    shadows: 'high',
    reflections: true,
    skyAndClouds: true,
    vehicleLights: true,
    toneMapping: 'gt7',
    fxQuality: 'high',
    mirrors: true,
    pixelRatioScale: 2.0,
  }),
});

const SHADOW_OPTS = new Set(['off', 'low', 'high']);
const SEASON_OPTS = new Set(['spring', 'summer', 'autumn', 'winter']);
const WEATHER_OPTS = new Set(['clear', 'windy', 'rain', 'storm', 'sleet', 'snow']);
const TONE_OPTS = new Set(['gt7', 'agx', 'aces', 'neutral', 'off']);
const FX_OPTS = new Set(['low', 'high']);
const RACING_LINE_OPTS = new Set(['full', 'braking', 'off']);
const TIME_SPEED_OPTS = [0, 1, 30, 120, 600];
const RATIO_OPTS = [0.75, 1.0, 1.25, 2.0];

function clamp(v, lo, hi, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fallback;
}

function snapRatio(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return DEFAULT_GRAPHICS_SETTINGS.pixelRatioScale;
  let best = RATIO_OPTS[0];
  let bestD = Math.abs(n - best);
  for (let i = 1; i < RATIO_OPTS.length; i++) {
    const d = Math.abs(n - RATIO_OPTS[i]);
    if (d < bestD) { bestD = d; best = RATIO_OPTS[i]; }
  }
  return best;
}

export function detectPreset(s) {
  for (const [name, p] of Object.entries(GRAPHICS_PRESETS)) {
    let match = true;
    for (const [k, v] of Object.entries(p)) {
      if (s[k] !== v) { match = false; break; }
    }
    if (match) return name;
  }
  return 'custom';
}

export function normalizeGraphicsSettings(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const d = DEFAULT_GRAPHICS_SETTINGS;
  const out = {
    preset: d.preset,
    shadows: SHADOW_OPTS.has(src.shadows) ? src.shadows : d.shadows,
    reflections: typeof src.reflections === 'boolean' ? src.reflections : d.reflections,
    skyAndClouds: typeof src.skyAndClouds === 'boolean' ? src.skyAndClouds : d.skyAndClouds,
    cloudCoverage: clamp(src.cloudCoverage, 0, 1, d.cloudCoverage),
    timeOfDay: ((clamp(src.timeOfDay, 0, 24, d.timeOfDay) % 24) + 24) % 24,
    timeSpeed: TIME_SPEED_OPTS.includes(Number(src.timeSpeed)) ? Number(src.timeSpeed) : d.timeSpeed,
    dynamicWeather: typeof src.dynamicWeather === 'boolean' ? src.dynamicWeather : d.dynamicWeather,
    season: SEASON_OPTS.has(src.season) ? src.season : d.season,
    weather: WEATHER_OPTS.has(src.weather) ? src.weather : d.weather,
    weatherIntensity: clamp(src.weatherIntensity, 0, 1, d.weatherIntensity),
    vehicleLights: typeof src.vehicleLights === 'boolean' ? src.vehicleLights : d.vehicleLights,
    toneMapping: TONE_OPTS.has(src.toneMapping) ? src.toneMapping : d.toneMapping,
    fxQuality: FX_OPTS.has(src.fxQuality) ? src.fxQuality : d.fxQuality,
    mirrors: typeof src.mirrors === 'boolean' ? src.mirrors : d.mirrors,
    racingLine: RACING_LINE_OPTS.has(src.racingLine) ? src.racingLine : d.racingLine,
    pixelRatioScale: snapRatio(src.pixelRatioScale),
  };
  out.preset = detectPreset(out);
  return out;
}

export function applyGraphicsPreset(current, presetName) {
  const base = normalizeGraphicsSettings(current);
  const p = GRAPHICS_PRESETS[presetName];
  if (!p) return base;
  return normalizeGraphicsSettings({ ...base, ...p, preset: presetName });
}

export function formatTimeOfDay(hours) {
  const hNorm = ((Number(hours) || 0) % 24 + 24) % 24;
  const hh = Math.floor(hNorm);
  const mm = Math.floor((hNorm - hh) * 60 + 0.5) % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function loadGraphicsSettings(store) {
  if (!store) return { ...DEFAULT_GRAPHICS_SETTINGS };
  try {
    const text = store.getItem(GRAPHICS_STORAGE_KEY);
    if (!text) return { ...DEFAULT_GRAPHICS_SETTINGS };
    const parsed = JSON.parse(text);
    // One-time migration for legacy v1 saves (where racingLine defaulted to 'full') -> turn racing line off by default!
    if (parsed && typeof parsed === 'object' && Number(parsed._v || 0) < 2) {
      parsed.racingLine = DEFAULT_GRAPHICS_SETTINGS.racingLine;
    }
    return normalizeGraphicsSettings(parsed);
  } catch {
    return { ...DEFAULT_GRAPHICS_SETTINGS };
  }
}

export function saveGraphicsSettings(store, settings) {
  if (!store) return false;
  try {
    store.setItem(GRAPHICS_STORAGE_KEY, JSON.stringify({ ...normalizeGraphicsSettings(settings), _v: 2 }));
    return true;
  } catch {
    return false;
  }
}
