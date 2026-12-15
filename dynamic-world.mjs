// Dynamic Time-of-Day Progression & Seasonal Weather Evolution Engine.
// Pure ES module (no DOM or Three.js required) so it stays deterministic and unit-testable.
//
// Features:
// - Smooth clock progression (`timeSpeed`: 0 = paused, 1 = real-time, 30 = scenic, 120 = fast, 600 = timelapse)
// - Organic cloud cover breathing & natural drifting over time
// - Season-aware dynamic weather evolution cycling realistically across clear, windy, rain, storm, sleet & snow
// - Human-readable phase labels (`Dawn`, `Morning`, `Midday`, `Afternoon`, `Evening`, `Dusk`, `Night`)

export const SEASONS = Object.freeze(['spring', 'summer', 'autumn', 'winter']);
export const WEATHERS = Object.freeze(['clear', 'windy', 'rain', 'storm', 'sleet', 'snow']);

const SEASON_WEATHER_CHAINS = {
  spring: [
    { weather: 'clear', cloud: 0.34, intensity: 0.45, durSec: 65 },
    { weather: 'windy', cloud: 0.56, intensity: 0.65, durSec: 45 },
    { weather: 'rain',  cloud: 0.86, intensity: 0.68, durSec: 55 },
    { weather: 'clear', cloud: 0.28, intensity: 0.40, durSec: 60 },
  ],
  summer: [
    { weather: 'clear', cloud: 0.32, intensity: 0.50, durSec: 70 },
    { weather: 'windy', cloud: 0.58, intensity: 0.72, durSec: 40 },
    // A warm humid boundary supplies vapour. Rust decides whether
    // convection fires, with no prescribed rain during this interval.
    { weather: 'windy', cloud: 0.63, humidity: 0.19, intensity: 0.88, durSec: 48 },
    { weather: 'rain',  cloud: 0.82, intensity: 0.52, durSec: 36 },
  ],
  autumn: [
    { weather: 'clear', cloud: 0.40, intensity: 0.50, durSec: 55 },
    { weather: 'windy', cloud: 0.64, intensity: 0.82, durSec: 55 },
    { weather: 'rain',  cloud: 0.88, intensity: 0.72, durSec: 50 },
    { weather: 'clear', cloud: 0.48, intensity: 0.45, durSec: 50 },
  ],
  winter: [
    { weather: 'clear', cloud: 0.36, intensity: 0.45, durSec: 55 },
    { weather: 'sleet', cloud: 0.88, intensity: 0.76, durSec: 48 },
    { weather: 'snow',  cloud: 0.92, intensity: 0.82, durSec: 60 },
    { weather: 'windy', cloud: 0.62, intensity: 0.74, durSec: 42 },
  ],
};

export function getDayPhaseLabel(hours) {
  const h = ((Number(hours) || 0) % 24 + 24) % 24;
  if (h < 5.2 || h >= 21.0) return 'Night';
  if (h < 7.2) return 'Dawn';
  if (h < 11.2) return 'Morning';
  if (h < 14.0) return 'Midday';
  if (h < 17.5) return 'Afternoon';
  if (h < 19.6) return 'Evening';
  return 'Dusk';
}

export function createDynamicWorldController(initial = {}) {
  let timeOfDay = Number.isFinite(initial.timeOfDay) ? initial.timeOfDay : 14.5;
  let season = SEASONS.includes(initial.season) ? initial.season : 'summer';
  let weather = WEATHERS.includes(initial.weather) ? initial.weather : 'clear';
  let cloudCoverage = Number.isFinite(initial.cloudCoverage) ? initial.cloudCoverage : 0.35;
  let weatherIntensity = Number.isFinite(initial.weatherIntensity) ? initial.weatherIntensity : 0.72;
  let timeSpeed = Number.isFinite(initial.timeSpeed) ? initial.timeSpeed : 30;
  let dynamicWeather = typeof initial.dynamicWeather === 'boolean' ? initial.dynamicWeather : true;

  let elapsedSec = 0;
  let stageIdx = 0;
  let stageTimer = 0, inflow = 0;
  // Continuous meteorological front state:
  // - `cloudFront` (0..1): approaching cloud bank rolling across the sky dome from the windward horizon
  // - `weatherBlend` (0..1): smooth atmospheric darkening/fog envelope (zero instant sky pops!)
  // - `precipFactor` (0..1): live rain/snow rate gated behind cloud buildup (clouds roll in BEFORE rain starts!)
  const isPrecipWeather = w => w === 'rain' || w === 'storm' || w === 'sleet' || w === 'snow';
  let activePrecipWeather = isPrecipWeather(weather) ? weather : null;
  let cloudFront = isPrecipWeather(weather) ? 1.0 : 0.0;
  let weatherBlend = isPrecipWeather(weather) ? 1.0 : 0.0;
  let precipFactor = isPrecipWeather(weather) ? 1.0 : 0.0;
  let cloudVariety = 0.48;
  let varietySeed = 1.7 + Math.random() * 5.0;
  let manualTransition = false;

  function syncFromSettings(settings = {}) {
    if (Number.isFinite(settings.timeOfDay)) timeOfDay = ((settings.timeOfDay % 24) + 24) % 24;
    if (SEASONS.includes(settings.season)) season = settings.season;
    if (WEATHERS.includes(settings.weather)) {
      if (settings.weather !== weather) {
        const wasPrecip = isPrecipWeather(weather);
        const nowPrecip = isPrecipWeather(settings.weather);
        if (nowPrecip) activePrecipWeather = settings.weather;
        else if (wasPrecip) activePrecipWeather = weather;
        weather = settings.weather;
        stageTimer = 0;
        const chain = SEASON_WEATHER_CHAINS[season] || SEASON_WEATHER_CHAINS.summer;
        const match = chain.findIndex(s => s.weather === weather);
        stageIdx = match >= 0 ? match : 0;
        if (!settings.immediate && elapsedSec > 0.25 && (!wasPrecip && nowPrecip)) {
          // Roll clouds in naturally across the sky BEFORE rain starts (even on menu switch!)
          cloudFront = Math.min(cloudFront, 0.08);
          weatherBlend = Math.min(weatherBlend, 0.06);
          precipFactor = 0.0;
          manualTransition = true;
        } else if (!settings.immediate && elapsedSec > 0.25 && (wasPrecip && !nowPrecip)) {
          // Taper rain off first, then part the clouds gradually!
          manualTransition = true;
        } else {
          cloudFront = nowPrecip ? 1.0 : 0.0;
          weatherBlend = nowPrecip ? 1.0 : 0.0;
          precipFactor = nowPrecip ? 1.0 : 0.0;
          if (!nowPrecip) activePrecipWeather = null;
          manualTransition = false;
        }
      } else if (settings.immediate) {
        const nowPrecip = isPrecipWeather(weather);
        cloudFront = nowPrecip ? 1.0 : 0.0;
        weatherBlend = nowPrecip ? 1.0 : 0.0;
        precipFactor = nowPrecip ? 1.0 : 0.0;
        if (!nowPrecip) activePrecipWeather = null;
        manualTransition = false;
      }
    }
    if (Number.isFinite(settings.cloudCoverage)) cloudCoverage = Math.max(0, Math.min(1, settings.cloudCoverage));
    if (Number.isFinite(settings.weatherIntensity)) weatherIntensity = Math.max(0, Math.min(1, settings.weatherIntensity));
    if (Number.isFinite(settings.timeSpeed)) timeSpeed = Math.max(0, Math.min(1200, settings.timeSpeed));
    if (typeof settings.dynamicWeather === 'boolean') dynamicWeather = settings.dynamicWeather;
  }

  function step(dtSec) {
    const dt = Math.min(0.25, Math.max(0, Number(dtSec) || 0));
    if (dt <= 0) return { changed: false, weatherChanged: false, state: getState() };
    elapsedSec += dt;

    let changed = false;
    let weatherChanged = false;

    // 1. Smooth real-world clock progression (`timeSpeed = 1` => 1 game sec per real sec; `30` => 1 day in 48 min)
    if (timeSpeed > 0) {
      timeOfDay = (timeOfDay + (dt * timeSpeed) / 3600.0) % 24.0;
      changed = true;
    }

    // 2. Organic sky cloud breathing + natural rolling weather fronts
    const chain = SEASON_WEATHER_CHAINS[season] || SEASON_WEATHER_CHAINS.summer;
    if (dynamicWeather) {
      const curStage = chain[stageIdx % chain.length];
      stageTimer += dt * (timeSpeed >= 120 ? 2.2 : 1.0);
      inflow += ((curStage.humidity ?? 0) - inflow) * (1 - Math.exp(-dt * 0.18));
      if (stageTimer >= curStage.durSec) {
        stageTimer = 0;
        stageIdx = (stageIdx + 1) % chain.length;
        const nextStage = chain[stageIdx];
        if (nextStage.weather !== weather) {
          if (isPrecipWeather(nextStage.weather)) activePrecipWeather = nextStage.weather;
          else if (isPrecipWeather(weather)) activePrecipWeather = weather;
          weather = nextStage.weather;
          weatherChanged = true;
          manualTransition = false;
        }
        changed = true;
      }
    }

    const wantPrecip = isPrecipWeather(weather);
    // Natural front rolls across over ~14-18s; manual menu click rolls in briskly over ~7-9s
    const frontRate = manualTransition ? 0.145 : (timeSpeed >= 120 ? 0.14 : 0.068);
    if (wantPrecip) {
      // Stage A: Clouds sweep across sky from windward horizon first (`cloudFront: 0 -> 1`)
      cloudFront = Math.min(1.0, cloudFront + dt * frontRate * 1.15);
      // Stage B: Sky & lighting darken progressively as cloud deck thickens overhead
      const targetBlend = Math.max(0.0, Math.min(1.0, (cloudFront - 0.12) / 0.78));
      weatherBlend += (targetBlend - weatherBlend) * Math.min(1.0, dt * (manualTransition ? 0.65 : 0.35));
      // Stage C: Drizzle begins ONLY once the cloud deck covers >48% of the sky, then swells to full rain!
      const cloudGate = Math.max(0.0, Math.min(1.0, (cloudCoverage - 0.50) / 0.36));
      const frontGate = Math.max(0.0, Math.min(1.0, (cloudFront - 0.42) / 0.52));
      const targetPrecip = cloudGate * frontGate;
      precipFactor += (targetPrecip - precipFactor) * Math.min(1.0, dt * (manualTransition ? 0.55 : 0.28));
      if (cloudFront > 0.99 && precipFactor > 0.96) manualTransition = false;
    } else {
      // Clearing front: precipitation tapers off FIRST, then clouds break & pull back!
      precipFactor = Math.max(0.0, precipFactor - dt * frontRate * 2.1);
      const targetBlend = precipFactor * 0.45 + Math.max(0.0, cloudFront - 0.25) * 0.55;
      weatherBlend += (targetBlend - weatherBlend) * Math.min(1.0, dt * 0.45);
      if (precipFactor < 0.22) {
        cloudFront = Math.max(0.0, cloudFront - dt * frontRate * 0.95);
      }
      if (cloudFront < 0.01 && precipFactor < 0.01 && weatherBlend < 0.02) {
        manualTransition = false;
        activePrecipWeather = null;
      }
    }

    if (dynamicWeather || manualTransition) {
      const targetStage = chain[stageIdx % chain.length];
      const baseCloud = wantPrecip
        ? (weather === 'storm' ? 0.95 : weather === 'snow' ? 0.90 : 0.86)
        : (weather === 'windy' ? 0.60 : (targetStage?.cloud ?? 0.34));
      const breath = 0.07 * Math.sin(elapsedSec * 0.045) + 0.045 * Math.cos(elapsedSec * 0.023 + 1.3);
      const targetCloud = Math.max(0.08, Math.min(0.98, baseCloud + breath));
      const targetInt = Math.max(0.25, Math.min(0.98, (targetStage?.intensity ?? weatherIntensity) + breath * 0.4));
      const cloudSlew = manualTransition ? 0.22 : 0.10;
      cloudCoverage += (targetCloud - cloudCoverage) * Math.min(1, dt * cloudSlew);
      if (dynamicWeather) {
        weatherIntensity += (targetInt - weatherIntensity) * Math.min(1, dt * 0.10);
      }
      // Continuous organic random cloud archetype drift (cumulus towers <-> fair puffs <-> stratocumulus sheets)
      const varWave = 0.50 + 0.30 * Math.sin(elapsedSec * 0.021 + varietySeed) + 0.20 * Math.cos(elapsedSec * 0.013 + varietySeed * 1.618);
      const targetVariety = Math.max(0.08, Math.min(0.96, varWave * (1.0 - weatherBlend * 0.35) + weatherBlend * 0.78));
      cloudVariety += (targetVariety - cloudVariety) * Math.min(1, dt * 0.15);
      changed = true;
    }

    return { changed, weatherChanged, state: getState() };
  }

  function getState() {
    return {
      timeOfDay,
      dayPhase: getDayPhaseLabel(timeOfDay),
      season,
      weather,
      effectiveWeather: (isPrecipWeather(weather) || !activePrecipWeather || (weatherBlend < 0.02 && precipFactor < 0.01))
        ? weather
        : activePrecipWeather,
      cloudCoverage,
      cloudVariety,
      weatherIntensity,
      cloudFront,
      weatherBlend,
      precipFactor,
      timeSpeed,
      dynamicWeather,
    };
  }

  return { syncFromSettings, step, getState, inflowHumidity: () => dynamicWeather ? inflow : 0 };
}
