import { precipitationAt } from './shower-field.mjs';
// Coupled Precipitation & Affected Surfaces System (Clear / Rain / Snow).
// Follows threejs-precipitation-surfaces contract:
// - Single shared weather envelope (weather, intensity, shared wind vector, wetness/snow coverage)
// - Camera-wrapped zero-allocation rain ribbons (InstancedBufferGeometry) + ground splash rings (InstancedMesh)
// - Camera-wrapped soft snowflakes (Points) with shared wind & gentle turbulence
// - Solid-vehicle aerodynamic occlusion: raindrops, splashes & snowflakes flow AROUND intact metal
//   and glass (windscreen/roof/doors), never entering the cockpit unless a window/door is fully gone!
// - Coupled ground surface response: porous asphalt wet darkening + roughness compression in rain
//   (so sky, clouds & vehicle headlights reflect crisply in wet tarmac!) and snow dusting in snow.

import { DEFAULT_SOLID_HULL_BOXES, deflectLocalParticleFromHull, extractCabinOpenings } from './tyre-fx.mjs';
import { apronElevationBlender, pavedTrackDistBlender } from './terrain-height.mjs';

// The precipitation type describes the incoming front. Sleet pellets
// can survive a warm surface layer and melt after landing.
export function airTemperature(season, darkness, weather) {
  const mean = { spring: 11, summer: 24, autumn: 9, winter: -1 }[season] ?? 15;
  const air = mean + 3 - 7 * darkness;
  if (weather === 'snow') return Math.min(-2, air);
  if (weather === 'sleet') return Math.min(1, air);
  return air - (weather === 'storm' ? 3 : weather === 'rain' ? 2 : 0);
}

export function snowBalance(cover, weather, intensity, surfaceC, dt) {
  const incoming = (weather === 'snow' ? 0.052 : weather === 'sleet' ? 0.024 : 0) * intensity;
  const heat = Math.max(0, surfaceC) * 0.005;
  const wash = (weather === 'rain' || weather === 'storm') && surfaceC > 0 ? intensity * 0.02 : 0;
  const melt = Math.min(cover / Math.max(0.001, dt) + incoming, heat + wash);
  return { cover: Math.max(0, Math.min(1, cover + (incoming - melt) * dt)), melt };
}

// A persistent drop almost always stays inside the moving volume. Skip
// the first remainder there. The shifted remainder is in [0, 2*span],
// including the upper endpoint if the addition rounds up. Preserve the
// original order of operations down to the last bit at box edges.
export function wrapPrecipitation(value, span) {
  // The three box widths are integer metres. A whole-box displacement
  // is exactly representable over every practical camera position.
  const remainder = value > -span && value < span ? value
    : Math.abs(value) < 2 ** 52 ? value - Math.trunc(value / span) * span : value % span;
  const shifted = remainder + span;
  return shifted < span ? shifted : shifted === 2 * span ? 0 : shifted - span;
}

function wrap(val, center, span) {
  const half = span * 0.5;
  return center + (wrapPrecipitation(val - center + half, span) - half);
}

// Trace the rendered streak back from its leading drop to the first
// greenhouse face. An absent side pane cannot admit vertical rain through
// the roof, or expose the dashboard to a streak from the opposite side.
export function rainEntersCabin(head, midpoint, openings) {
  const [body, cabin] = DEFAULT_SOLID_HULL_BOXES;
  if (head.x <= cabin.minX || head.x >= cabin.maxX ||
      head.z <= cabin.minZ || head.z >= cabin.maxZ ||
      head.y <= body.maxY || head.y >= cabin.maxY) return false;
  const dx = midpoint.x - head.x, dz = midpoint.z - head.z;
  const tx = dx ? ((dx > 0 ? cabin.maxX : cabin.minX) - head.x) / dx : Infinity;
  const tz = dz ? ((dz > 0 ? cabin.maxZ : cabin.minZ) - head.z) / dz : Infinity;
  if (tx === tz) return false; // Vertical rain or a corner pillar.
  const entryY = head.y + (midpoint.y - head.y) * Math.min(tx, tz);
  if (entryY <= body.maxY || entryY >= cabin.maxY) return false;
  if (tx < tz) return dx > 0 ? openings.windscreenGone : openings.rearHatchOpen;
  const front = head.x + dx * tz > -0.35;
  if (dz < 0) return front ? openings.leftFrontOpen : openings.leftRearOpen;
  return front ? openings.rightFrontOpen : openings.rightRearOpen;
}

export function createWeatherSystem(T, worldScene, trackRoot, TSL) {
  const MAX_RAIN = 3000;
  const MAX_SNOW = 1100;
  const MAX_SPLASH = 128;
  const BOX_XZ = 28.0;
  const BOX_Y = 16.0;
  const WIND_X = 2.6;
  const WIND_Z = -1.3;

  // Map-agnostic ground elevation & paved-surface query (defaults to Oval, swapped cleanly via setMapQuery!)
  let mapSplashGroundZ = (bx, by) => apronElevationBlender(bx, by);
  let mapIsPavedAt = (bx, by) => pavedTrackDistBlender(bx, by) < 8.4;

  // A lazy 0.5 m broad phase bounds the static oval grade. Only test
  // the exact road height and paved mask for potential crossings.
  const heights = new Float32Array(384*192);
  let useBounds = false;
  function setMapQuery({ splashGroundZ = null, isPavedAt = null, ovalBounds = false } = {}) {
    useBounds = ovalBounds;
    heights.fill(NaN);
    if (typeof splashGroundZ === 'function') mapSplashGroundZ = splashGroundZ;
    if (typeof isPavedAt === 'function') mapIsPavedAt = isPavedAt;
  }

  function nearGround(x,y,z,travel) {
    if (!useBounds || x < -96 || x >= 96 || y < -48 || y >= 48) return true;
    const ix=(x*2+192)|0, iy=(y*2+96)|0, k=ix+384*iy;
    let h=heights[k];
    if (h!==h) h=heights[k]=mapSplashGroundZ(ix*0.5-95.75,iy*0.5-47.75);
    // The tabletop has a steeper blended shoulder than the banking.
    const margin = y>14 && Math.abs(x)<21 ? 0.85 : 0.42;
    return z<=h+margin && z+travel>=h-margin;
  }

  // Capture original ground/track material colors & roughness so Clear Sky restores 100% faithfully!
  const groundMats = [];
  const seenMats = new Set();
  if (trackRoot) {
    trackRoot.traverse(obj => {
      if (!obj.isMesh || !obj.material) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      const name = (obj.name || '').toLowerCase();
      const isGround = /apron|asphalt|road|track|surface|ground|grass|field|strip|course|pad/.test(name)
        || (obj.geometry?.boundingBox && (obj.geometry.boundingBox.max.y - obj.geometry.boundingBox.min.y) < 0.6);
      for (const m of mats) {
        if (!m || seenMats.has(m) || !m.color || m.roughness === undefined) continue;
        seenMats.add(m);
        if (isGround || m.roughness >= 0.55) {
          groundMats.push({
            mat: m,
            baseColor: m.color.clone(),
            baseRoughness: m.roughness,
            baseMetalness: m.metalness ?? 0,
            isGrass: /grass|field|lawn|turf/.test(name) || (m.color.g > m.color.r * 1.15 && m.color.g > m.color.b * 1.15),
          });
        }
      }
    });
  }

  // Deterministic pseudo-random helper
  const seedRand = i => {
    const x = Math.sin(i * 127.1 + 311.7) * 43758.5453;
    return x - Math.floor(x);
  };

  // One dynamic pair of endpoints per ribbon. The CPU handles cabin
  // collision and remembers each drop across changes of wind and speed.
  const rainSeeds = new Float32Array(MAX_RAIN * 4);
  const heads = new Float32Array(MAX_RAIN * 3);
  const tails = new Float32Array(MAX_RAIN * 3);
  const lastCamera = new T.Vector3();
  let haveCamera = false;
  let cameraVX = 0, cameraVZ = 0, splashCursor = 0;
  for (let i = 0; i < MAX_RAIN; i++) {
    rainSeeds[i * 4] = (seedRand(i * 3 + 1) - 0.5) * BOX_XZ;
    rainSeeds[i * 4 + 1] = seedRand(i * 3 + 2) * BOX_Y;
    rainSeeds[i * 4 + 2] = (seedRand(i * 3 + 3) - 0.5) * BOX_XZ;
    rainSeeds[i * 4 + 3] = 0.82 + seedRand(i * 5 + 7) * 0.38;
  }
  const rainGeom = new T.InstancedBufferGeometry();
  // Settings can enable rain before the first simulation frame fills the buffers.
  rainGeom.instanceCount = 0;
  rainGeom.setIndex([0, 1, 2, 2, 1, 3]);
  rainGeom.setAttribute('position', new T.Float32BufferAttribute([
    -1, 0, 0, 1, 0, 0, -1, 1, 0, 1, 1, 0,
  ], 3));
  const headAttr = new T.InstancedBufferAttribute(heads, 3).setUsage(T.DynamicDrawUsage);
  const tailAttr = new T.InstancedBufferAttribute(tails, 3).setUsage(T.DynamicDrawUsage);
  rainGeom.setAttribute('rainHead', headAttr);
  rainGeom.setAttribute('rainTail', tailAttr);
  const rainMat = new T.MeshBasicNodeMaterial({
    transparent: true, depthWrite: false, side: T.DoubleSide, forceSinglePass: true,
  });
  const { attribute, positionLocal, cameraPosition, vec3, varying, uniform, float,
    length, dot, cross, max, min, mix, smoothstep, abs, pow, clamp } = TSL;
  const uRainLight = uniform(new T.Vector3(0, 1, 0));
  const uCabin = uniform(new T.Matrix4());
  const uBeams = uniform(0);
  const uRainOpacity = uniform(0);
  const head = attribute('rainHead', 'vec3');
  const tail = attribute('rainTail', 'vec3');
  const eye = head.sub(cameraPosition);
  const range = max(length(eye), float(0.001));
  const sight = eye.div(range);
  const span = cross(sight, tail.sub(head));
  const across = span.div(max(length(span), float(0.001)));
  const width = min(float(0.024), range.mul(0.0012).add(0.0045));
  // positionLocal is rewritten by positionNode. Keep the original quad
  // coordinates as a separate attribute for the fragment falloff.
  rainGeom.setAttribute('uv', new T.Float32BufferAttribute([-1, 0, 1, 0, -1, 1, 1, 1], 2));
  const local = TSL.uv();
  rainMat.positionNode = mix(head, tail, positionLocal.y).add(across.mul(positionLocal.x).mul(width));
  // A thin luminous core widens near the lens. Only droplets in front of
  // the actual headlamps receive the extra warm light.
  const car = uCabin.mul(TSL.vec4(head, 1));
  const spread = max(float(0.3), car.x.mul(0.19));
  const beam = smoothstep(1.8, 2.8, car.x).mul(smoothstep(6, 15, car.x).oneMinus())
    .mul(smoothstep(0.15, 1, abs(abs(car.z).sub(0.65)).div(spread)).oneMinus())
    .mul(smoothstep(0.12, 0.95, abs(car.y.sub(0.6)).div(spread)).oneMinus()).mul(uBeams);
  const glint = pow(clamp(dot(sight, uRainLight), 0.001, 1), 8)
    .mul(smoothstep(0, 0.18, uRainLight.y));
  rainMat.colorNode = varying(vec3(0.6, 0.67, 0.73)
    .add(vec3(1, 0.76, 0.48).mul(glint.mul(0.94).add(beam.mul(2.2)))), 'rainLight');
  const fade = smoothstep(0.7, 2.4, range).mul(smoothstep(10, 14, range).oneMinus());
  const profile = smoothstep(0, 0.18, local.y).mul(smoothstep(0.22, 1, local.y).oneMinus())
    .mul(smoothstep(0, 1, abs(local.x)).oneMinus());
  rainMat.opacityNode = varying(fade.mul(uRainOpacity), 'rainFade').mul(profile);
  const rainLines = new T.Mesh(rainGeom, rainMat);
  rainLines.name = 'WEATHER_RAIN_RIBBONS';
  rainLines.frustumCulled = false;
  rainLines.visible = false;
  worldScene.add(rainLines);

  // Broken circular crowns with a raised outer lip. The initial vertical
  // impulse collapses as the wider ring dissipates on the clay.
  const splashGeom = new T.RingGeometry(0.74, 1, 18);
  splashGeom.rotateX(-Math.PI / 2);
  const lip = splashGeom.attributes.position;
  for (let i = 19; i < lip.count; i++) {
    lip.setY(i, 0.14 + 0.86 * seedRand(((i - 19) % 18) * 91 + 5));
  }
  const lipColour = [];
  for (let i = 0; i < lip.count; i++) {
    const shine = i < 19 ? 0 : 0.25 + 0.75 * lip.getY(i);
    lipColour.push(1, 1, 1, shine);
  }
  splashGeom.setAttribute('color', new T.Float32BufferAttribute(lipColour, 4));
  const splashMat = new T.MeshBasicMaterial({
    vertexColors: true,
    color: 0xe0dcd4,
    side: T.DoubleSide,
    forceSinglePass: true,
    transparent: true,
    opacity: 0.16,
    depthWrite: false,
  });
  const splashMesh = new T.InstancedMesh(splashGeom, splashMat, MAX_SPLASH);
  splashMesh.count = 0;
  splashMesh.frustumCulled = false;
  splashMesh.visible = false;
  const splashes = Array.from({ length: MAX_SPLASH }, () => ({
    x: 0, y: 0, z: 0, age: 1, speed: 1, radius: 0,
  }));
  worldScene.add(splashMesh);

  // 3. Soft Snowflakes (Points with procedural circular radial-gradient alpha texture)
  let snowTex = null;
  if (typeof document !== 'undefined') {
    const c = document.createElement('canvas');
    c.width = 32; c.height = 32;
    const ctx = c.getContext('2d', {willReadFrequently: true});
    if (ctx) {
      const g = ctx.createRadialGradient(16, 16, 1, 16, 16, 15);
      g.addColorStop(0, 'rgba(255, 255, 255, 0.96)');
      g.addColorStop(0.5, 'rgba(240, 248, 255, 0.65)');
      g.addColorStop(1, 'rgba(240, 248, 255, 0.0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 32, 32);
      snowTex = new T.CanvasTexture(c);
    }
  }
  const snowSeeds = new Float32Array(MAX_SNOW * 4);
  const snowPos = new Float32Array(MAX_SNOW * 3);
  const snowLight = new Float32Array(MAX_SNOW * 3).fill(1);
  for (let i = 0; i < MAX_SNOW; i++) {
    snowSeeds[i * 4] = (seedRand(i * 7 + 1) - 0.5) * BOX_XZ;
    snowSeeds[i * 4 + 1] = seedRand(i * 7 + 2) * BOX_Y;
    snowSeeds[i * 4 + 2] = (seedRand(i * 7 + 3) - 0.5) * BOX_XZ;
    snowSeeds[i * 4 + 3] = 0.72 + seedRand(i * 7 + 4) * 0.56;
  }
  const snowGeom = new T.BufferGeometry();
  const snowPosAttr = new T.BufferAttribute(snowPos, 3);
  snowPosAttr.setUsage(T.DynamicDrawUsage);
  snowGeom.setAttribute('position', snowPosAttr);
  const snowColorAttr = new T.BufferAttribute(snowLight,3);
  snowColorAttr.setUsage(T.DynamicDrawUsage);
  snowGeom.setAttribute('color',snowColorAttr);
  // Provide dummy UV attribute on Points geometry so WebGPU AttributeNode never warns on `map`!
  snowGeom.setAttribute('uv', new T.BufferAttribute(new Float32Array(MAX_SNOW * 2), 2));
  const snowMat = new T.PointsMaterial({
    color: 0xeef5fc, vertexColors: true,
    map: snowTex,
    size: 0.11,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0.76,
    depthWrite: false,
  });
  const snowPoints = new T.Points(snowGeom, snowMat);
  snowPoints.frustumCulled = false;
  snowPoints.visible = false;
  worldScene.add(snowPoints);

  const dummy = new T.Object3D();
  const snowTint = new T.Color(0xe6edf5);
  const tmpColor = new T.Color();
  const invCarMat = new T.Matrix4();
  const pLocal = new T.Vector3();
  const vLocalDummy = new T.Vector3();
  const pWorldTmp = new T.Vector3();

  let weather = 'clear';
  let season = 'summer';
  let intensity = 0.72;
  let precipFactor = 1.0;
  let fxQuality = 'high';
  let wetness = 0;
  let puddleLevel = 0;
  let snowCover = 0;
  let air = null, snowDriftX = 0, snowDriftZ = 0;
  let windStrength = 1.0;
  let simTime = 0;
  let airOverride = null, airC = 18, roadC = null, melt = 0, lastDarkness = 0;
  const refreshAir = () => { airC = airOverride ?? air?.airC ?? airTemperature(season, lastDarkness, weather); };
  let lastSurfaceKey = '';

  function updateGroundSurface(force = false) {
    const key = `${Math.round(wetness * 40)}|${Math.round(snowCover * 40)}`;
    if (!force && key === lastSurfaceKey) return;
    lastSurfaceKey = key;
    for (let i = 0; i < groundMats.length; i++) {
      const g = groundMats[i];
      tmpColor.copy(g.baseColor);
      let rough = g.baseRoughness;
      if (wetness > 0.005) {
        // Porous dielectric darkening + wet puddle specular roughness compression
        const dark = 1.0 - 0.44 * wetness;
        tmpColor.multiplyScalar(dark);
        rough = g.baseRoughness * (1.0 - wetness) + (g.isGrass ? 0.48 : 0.14) * wetness;
      }
      if (snowCover > 0.005) {
        // Upward-facing ground snow accumulation (grass covers deeper than swept tarmac)
        const mixSnow = g.isGrass ? snowCover * 0.88 : snowCover * 0.62;
        tmpColor.lerp(snowTint, mixSnow);
        rough = rough * (1.0 - mixSnow) + 0.64 * mixSnow;
      }
      g.mat.color.copy(tmpColor);
      g.mat.roughness = rough;
    }
  }

  function applySettings(settings) {
    // Use effectiveWeather when provided so clearing rain/storm/snow fades smoothly down with precipFactor!
    const nextWeather = settings.effectiveWeather || settings.weather || 'clear';
    const nextSeason = settings.season ?? 'summer';
    const nextInt = Math.max(0, Math.min(1, Number(settings.weatherIntensity ?? 0.72)));
    const nextPrecip = Number.isFinite(settings.precipFactor) ? Math.max(0, Math.min(1, settings.precipFactor)) : 1.0;
    const nextFx = settings.fxQuality ?? 'high';
    const changedWeather = nextWeather !== weather || nextSeason !== season;
    weather = nextWeather;
    season = nextSeason;
    refreshAir();
    intensity = nextInt;
    precipFactor = nextPrecip;
    fxQuality = nextFx;

    // Seasonal & weather-coupled wind envelope (wind rises ahead of incoming cloud fronts!)
    const frontFactor = Number.isFinite(settings.cloudFront) ? settings.cloudFront : precipFactor;
    windStrength = weather === 'storm'
      ? 1.15 + (1.05 + 1.1 * intensity) * Math.max(0.35, frontFactor)
      : weather === 'windy'
        ? 2.0 + 1.1 * intensity
        : weather === 'sleet'
          ? 1.05 + (0.60 + 0.85 * intensity) * Math.max(0.30, frontFactor)
          : weather === 'rain'
            ? 0.90 + (0.35 + 0.65 * intensity) * Math.max(0.25, frontFactor)
            : weather === 'snow'
              ? 0.85 + (0.15 + 0.75 * intensity) * Math.max(0.25, frontFactor)
              : 0.75;

    // Progressive hydrology across all 6 weather systems!
    // Seed only the initial conditions or a new garage selection.
    const effInt = intensity * precipFactor;
    const hasRain = weather === 'rain' || weather === 'storm' || weather === 'sleet';
    const hasSnow = weather === 'snow' || weather === 'sleet';
    const hasWindMotes = weather === 'windy';

    if (simTime === 0 || settings.seedSurface) {
      if (Number.isFinite(settings.targetWetness)) {
        wetness = Math.max(0, Math.min(1, settings.targetWetness));
        puddleLevel = Math.max(0, Math.min(1, wetness * (weather === 'rain' || weather === 'storm' ? 0.92 : 0.65)));
        snowCover = Number.isFinite(settings.targetSnowCover) ? Math.max(0, Math.min(1, settings.targetSnowCover)) : 0;
      } else if (weather === 'storm') {
        wetness = Math.max(wetness, (0.42 + 0.24 * intensity) * precipFactor);
        puddleLevel = Math.max(puddleLevel, 0.24 * effInt);
        snowCover = 0;
      } else if (weather === 'rain') {
        wetness = Math.max(wetness, (0.22 + 0.14 * intensity) * precipFactor);
        puddleLevel = Math.max(puddleLevel, 0.10 * effInt);
        snowCover = 0;
      } else if (weather === 'sleet') {
        wetness = Math.max(wetness, (0.30 + 0.18 * intensity) * precipFactor);
        puddleLevel = Math.max(puddleLevel, 0.12 * effInt);
        snowCover = Math.max(snowCover, (0.10 + 0.16 * intensity) * precipFactor);
      } else if (weather === 'snow') {
        wetness = 0;
        puddleLevel = 0;
        snowCover = Math.max(snowCover, (0.34 + 0.56 * intensity) * precipFactor);
      } else if (changedWeather) {
        wetness = 0;
        puddleLevel = 0;
        snowCover = 0;
      }
    }
    updateGroundSurface(changedWeather || simTime < 0.5 || !!settings.immediate);

    rainLines.visible = hasRain && effInt > 0.02;
    splashMesh.visible = hasRain && effInt > 0.02;
    snowPoints.visible = ((hasSnow && effInt > 0.02) || (hasWindMotes && intensity > 0.02));

    // Style particle material for Snow vs Sleet pellets vs Windy seasonal leaves/blossoms!
    if (weather === 'windy') {
      const moteCol = season === 'autumn'
        ? 0xd97424 // tumbling autumn amber/russet leaves!
        : season === 'spring'
          ? 0xf4e4ec // drifting pale spring blossom petals & pollen!
          : season === 'winter'
            ? 0xdde8f2 // blowing crisp frost spindrift!
            : 0xd4d0b2; // sunlit summer meadow seed motes!
      snowMat.color.setHex(moteCol);
      snowMat.size = season === 'autumn' ? 0.16 : 0.09;
    } else if (weather === 'sleet') {
      snowMat.color.setHex(0xd2e2f2);
      snowMat.size = 0.085;
    } else {
      snowMat.color.setHex(0xeef5fc);
      snowMat.size = 0.115;
    }
  }

  function update(dtSec, anchorPos, darkness = 0, carRoot = null, state = null, view = null) {
    const dt = Math.min(0.05, Math.max(0.001, dtSec));
    if (dtSec <= 0) return;
    simTime += dt;
    lastDarkness = darkness;
    refreshAir();

    // Progressive hydrology & saturation dynamics across all 6 weather systems!
    // Coupled directly to `effInt = intensity * precipFactor` so drizzle gently dampens tarmac first,
    // heavy rain fills low LiDAR basins, and clearing sun dries high crowns before low puddles evaporate!
    const effInt = intensity * precipFactor;
    const isWindy = weather === 'windy';
    // The same solid fraction that reaches the ground selects the visible
    // mix, including pellets that melt on the way through warmer air.
    const isSleet = weather === 'sleet';
    const isSnow = weather === 'snow';
    const incoming = isSnow || isSleet || weather === 'rain' || weather === 'storm';
    const solid = air?.solid ?? (isSnow ? 1 : isSleet ? 0.85 : 0);
    const px = anchorPos?.x ?? 0, pz = anchorPos?.z ?? 0;
    const rainAmount = air ? precipitationAt(air, px, pz) : incoming ? effInt * (1 - solid) : 0;
    const snowAmount = air ? precipitationAt(air, px, pz, 1) : (isSnow || isSleet) ? effInt * solid : 0;
    const isRainLike = rainAmount > 0.015;
    rainLines.visible = splashMesh.visible = isRainLike;
    snowPoints.visible = (snowAmount > 0.015) || (isWindy && intensity > 0.02);

    if (!rainLines.visible && haveCamera) {
      haveCamera = false;
      for (const splash of splashes) splash.age = 1;
    }
    if (!air) {
      const snow = snowBalance(snowCover, weather, effInt, roadC ?? airC, dt);
      snowCover = snow.cover;
      melt = snow.melt;
    }
    const rain = air?.meanRain ?? (isRainLike ? rainAmount * (weather === 'storm' ? 1.25 : 1) : 0);
    const supply = rain + 8 * melt;
    const dryRate = (0.007 + Math.max(0, airC) * 0.001) * (isWindy ? 1.5 : 1);
    wetness = Math.max(0, Math.min(1, wetness + dt * (supply * 0.20 - dryRate)));
    puddleLevel = Math.max(0, Math.min(1, puddleLevel + dt * (supply * 0.13 - dryRate * 0.60)));
    updateGroundSurface(false);
    if (!isRainLike && !snowPoints.visible) return;

    const cx = anchorPos ? anchorPos.x : 0;
    const cy = anchorPos ? anchorPos.y : 1.0;
    const cz = anchorPos ? anchorPos.z : 0;


    let hasCarOccl = false;
    let openings = null;
    if (carRoot) {
      carRoot.updateWorldMatrix(true, false);
      invCarMat.copy(carRoot.matrixWorld).invert();
      openings = extractCabinOpenings(state);
      hasCarOccl = true;
    }

    // Deflect a world-space raindrop/snowflake around the solid vehicle shell & intact glass!
    const deflectDrop = (wx, wy, wz, padM) => {
      if (!hasCarOccl) return null;
      const dx = wx - cx;
      const dz = wz - cz;
      if (dx * dx + dz * dz > 9.5 || wy > cy + 2.4) return null;
      pLocal.set(wx, wy, wz).applyMatrix4(invCarMat);
      if (Math.abs(pLocal.x) > 2.35 || Math.abs(pLocal.z) > 1.25 || pLocal.y > 1.75 || pLocal.y < 0.05) {
        return null;
      }
      vLocalDummy.set(-1.5, -3.0, 0);
      if (deflectLocalParticleFromHull(pLocal, vLocalDummy, DEFAULT_SOLID_HULL_BOXES, padM, 0.02, openings)) {
        return pWorldTmp.copy(pLocal).applyMatrix4(carRoot.matrixWorld);
      }
      return null;
    };

    if (rainLines.visible) {
      const budget = fxQuality === 'low' ? 360 : MAX_RAIN;
      const rainScale = weather === 'storm' ? 1.0 : weather === 'sleet' ? 0.62 : 0.85;
      // Sparse delicate drizzle drops when front first arrives, swelling smoothly into full downpour!
      const count = Math.max(18, Math.round(budget * Math.min(1, 0.12 + 0.88 * rainAmount) * rainScale));
      const fallSpd = 6.8 + 2.6 * effInt;
      const windMul = air ? 1 : weather === 'storm' ? 1.8 : weather === 'sleet' ? 1.2 : 1;
      const gustX = ((view?.windWorldX ?? WIND_X) + Math.sin(simTime * 0.65) * 0.84) * windMul;
      const gustZ = ((view?.windWorldZ ?? WIND_Z) + Math.cos(simTime * 0.52) * 0.65) * windMul;
      const cam = view?.cameraPosition ?? anchorPos;
      const ax = cam?.x ?? cx, ay = cam?.y ?? cy, az = cam?.z ?? cz;
      const vx = (ax - lastCamera.x) / dt, vz = (az - lastCamera.z) / dt;
      if (!haveCamera || vx * vx + vz * vz > 95 * 95) {
        cameraVX = 0;
        cameraVZ = 0;
      } else {
        const follow = 1 - Math.exp(-dt * 22);
        cameraVX += (vx - cameraVX) * follow;
        cameraVZ += (vz - cameraVZ) * follow;
      }
      lastCamera.set(ax, ay, az);
      haveCamera = true;
      if (view?.sunDir) uRainLight.value.copy(view.sunDir);
      if (hasCarOccl) uCabin.value.copy(invCarMat);
      uBeams.value = hasCarOccl && view?.headlamps ? 1 + 0.35 * (air?.spray?.[1] ?? 0) : 0;
      uRainOpacity.value = (0.19 + 0.26 * rainAmount) * (1 - darkness * 0.28);
      splashMat.opacity = (0.10 + 0.19 * rainAmount) * (1 - darkness * 0.45);
      const sCount = fxQuality === 'low' ? 28 : MAX_SPLASH;
      const hasOpening = openings && (openings.windscreenGone || openings.rearHatchOpen ||
        openings.leftFrontOpen || openings.leftRearOpen || openings.rightFrontOpen || openings.rightRearOpen);

      for (let i = 0; i < count; i++) {
        const sx = rainSeeds[i * 4];
        const sy = rainSeeds[i * 4 + 1];
        const sz = rainSeeds[i * 4 + 2];
        const sp = rainSeeds[i * 4 + 3];
        const vy = fallSpd * sp;
        const streakDt = 0.010 + (sp - 0.82) * 0.034;
        let x0 = wrap(sx + gustX * dt * sp, ax, BOX_XZ);
        let y0 = wrap(sy - vy * dt, ay + 1.5, 12);
        let z0 = wrap(sz + gustZ * dt * sp, az, BOX_XZ);
        rainSeeds[i * 4] = x0;
        rainSeeds[i * 4 + 1] = y0;
        rainSeeds[i * 4 + 2] = z0;
        let x1 = x0 - (gustX * sp - cameraVX) * streakDt;
        let y1 = y0 + vy * streakDt;
        let z1 = z0 - (gustZ * sp - cameraVZ) * streakDt;

        // Keep the conservative midpoint guard for long streaks. Only
        // examine entry paths inside that guard when a panel is gone.
        let clipHide = false, admitted = false;
        if (hasCarOccl) {
          const mx = 0.5 * (x0 + x1), my = 0.5 * (y0 + y1), mz = 0.5 * (z0 + z1);
          const dx = mx - cx, dz = mz - cz;
          if (dx * dx + dz * dz < 8.5 && my < cy + 2.2) {
            pLocal.set(mx, my, mz).applyMatrix4(invCarMat);
            if (Math.abs(pLocal.x) < 2.25 && Math.abs(pLocal.z) < 1.05 && pLocal.y > 0.15 && pLocal.y < 1.72) {
              if (hasOpening) {
                pWorldTmp.set(x0, y0, z0).applyMatrix4(invCarMat);
                admitted = rainEntersCabin(pWorldTmp, pLocal, openings);
              }
              clipHide = !admitted;
            }
          }
        }
        if (clipHide) {
          x0 = 0; y0 = -50; z0 = 0;
          x1 = 0; y1 = -50; z1 = 0;
        } else if (!admitted) {
          const def0 = deflectDrop(x0, y0, z0, 0.14);
          if (def0) {
            const shiftX = def0.x - x0;
            const shiftY = def0.y - y0;
            const shiftZ = def0.z - z0;
            x0 = def0.x; y0 = def0.y; z0 = def0.z;
            x1 += shiftX; y1 += shiftY; z1 += shiftZ;
          }
          const def1 = deflectDrop(x1, y1, z1, 0.14);
          if (def1) {
            x1 = def1.x; y1 = def1.y; z1 = def1.z;
          }
        }

        // Spawn once at a real surface crossing. Never attach a ring to a
        // moving car or leave a crown suspended as the camera moves away.
        if (!clipHide && !admitted && y0 < cy + 3.5 && y0 > cy - 3 && nearGround(x0,-z0,y0,vy*dt) && mapIsPavedAt(x0, -z0)) {
          const ground = mapSplashGroundZ(x0, -z0);
          if (y0 <= ground && y0 + vy * dt > ground && !clipHide) {
            if (hasCarOccl) pLocal.set(x0, ground, z0).applyMatrix4(invCarMat);
            if (!hasCarOccl || Math.abs(pLocal.x) > 2.25 || Math.abs(pLocal.z) > 1.12) {
              const splash = splashes[splashCursor++ % sCount];
              splash.x = x0; splash.y = ground + 0.012; splash.z = z0;
              splash.age = 0;
              splash.speed = 6.5 / sp;
              splash.radius = (0.031 + 0.042 * puddleLevel) * sp;
            }
          }
        }
        const o = i * 3;
        heads[o] = x0; heads[o + 1] = y0; heads[o + 2] = z0;
        tails[o] = x1; tails[o + 1] = y1; tails[o + 2] = z1;
      }
      rainGeom.instanceCount = count;
      for (const attr of [headAttr, tailAttr]) {
        attr.clearUpdateRanges();
        attr.addUpdateRange(0, count * 3);
        attr.needsUpdate = true;
      }
      let alive = 0;
      for (const sp of splashes) {
        if (sp.age >= 1) continue;
        const radius = sp.radius * Math.sqrt(sp.age + 0.06) * Math.min(1, (1 - sp.age) * 3);
        const lift = sp.radius * 0.72 * Math.sin(sp.age * Math.PI) * (1 - sp.age);
        dummy.position.set(sp.x, sp.y, sp.z);
        dummy.rotation.set(0, sp.x * 3.1 + sp.z * 2.7, 0);
        dummy.scale.set(radius, lift, radius);
        dummy.updateMatrix();
        splashMesh.setMatrixAt(alive++, dummy.matrix);
        sp.age += dt * sp.speed;
      }
      splashMesh.count = alive;
      splashMesh.instanceMatrix.needsUpdate = true;
    }
    if (snowPoints.visible) {
      const budget = fxQuality === 'low' ? 420 : MAX_SNOW;
      const pScale = isWindy ? 0.38 : isSleet ? 0.65 : 1.0;
      const curAmt = isWindy ? intensity : Math.min(1, snowAmount);
      const count = Math.max(30, Math.round(budget * (0.18 + 0.82 * curAmt) * pScale));
      const fallSpd = isSleet
        ? (6.8 + 3.2 * intensity)   // brisk heavy wet sleet pellets!
        : isWindy
          ? (0.55 + 0.45 * intensity) // gently tumbling airborne leaves/blossoms/pollen!
          : (1.65 + 1.15 * intensity);
      const driftMul = isWindy ? 0.85 : isSleet ? 0.35 : 0.70;
      snowDriftX += (view?.windWorldX ?? WIND_X) * driftMul * dt;
      snowDriftZ += (view?.windWorldZ ?? WIND_Z) * driftMul * dt;
      snowMat.opacity = (isWindy ? 0.68 : isSleet ? 0.58 : (0.58 + 0.32 * intensity)) * (1.0 - darkness * 0.22);

      for (let i = 0; i < count; i++) {
        const sx = snowSeeds[i * 4];
        const sy = snowSeeds[i * 4 + 1];
        const sz = snowSeeds[i * 4 + 2];
        const sp = snowSeeds[i * 4 + 3];
        const swayAmp = isWindy ? 1.45 : isSleet ? 0.28 : 0.65;
        const swayX = Math.sin(simTime * (isWindy ? 2.4 : 1.35) * sp + i * 0.7) * swayAmp;
        const swayZ = Math.cos(simTime * (isWindy ? 1.9 : 1.10) * sp + i * 1.1) * swayAmp;
        let x = wrap(sx + snowDriftX * sp + swayX, cx, BOX_XZ);
        let y = wrapPrecipitation(sy - fallSpd * sp * simTime, BOX_Y) + Math.max(0, cy - 1.5);
        let z = wrap(sz + snowDriftZ * sp + swayZ, cz, BOX_XZ);

        const defS = deflectDrop(x, y, z, 0.16);
        if (defS) {
          x = defS.x; y = defS.y; z = defS.z;
        }

        const o = i * 3;
        // Flakes backscatter in the twin headlight cones. Keep the
        // cockpit dark and use a warm highlight only in the lit volume.
        let lit = 0;
        if (hasCarOccl && view?.headlamps && !isWindy) {
          pLocal.set(x,y,z).applyMatrix4(invCarMat);
          const d = pLocal.x;
          if (d>1.8 && d<16) {
            const lateral = Math.abs(pLocal.z)-0.65, h=pLocal.y-0.6;
            const cone = Math.max(0,1-(lateral*lateral+1.5*h*h)/(0.04*d*d));
            lit = cone*cone*Math.min(1,d-1.8,(16-d)*0.2);
          }
        }
        snowLight[o]=1+lit*2.3;
        snowLight[o+1]=1+lit*1.8;
        snowLight[o+2]=1+lit*1.1;
        snowPos[o] = x;
        snowPos[o + 1] = y;
        snowPos[o + 2] = z;
      }
      snowGeom.setDrawRange(0, count);
      for (const attr of [snowColorAttr,snowPosAttr]) {
        attr.clearUpdateRanges();
        attr.addUpdateRange(0,count*3);
        attr.needsUpdate = true;
      }
    }
  }

  let prewarmSaved = null;
  function prewarm(enable) {
    if (enable) {
      prewarmSaved = {
        rain: rainLines.visible,
        splash: splashMesh.visible,
        snow: snowPoints.visible,
      };
      // Populate 1 hidden streak/splash/flake so Safari/Metal compiles rain & snow pipelines at boot!
      heads[1] = -80; tails[1] = -79.5;
      rainGeom.instanceCount = 1;
      headAttr.needsUpdate = tailAttr.needsUpdate = true;
      rainLines.visible = true;

      dummy.position.set(0, -80, 0);
      dummy.scale.setScalar(0.01);
      dummy.updateMatrix();
      splashMesh.setMatrixAt(0, dummy.matrix);
      splashMesh.count = 1;
      splashMesh.instanceMatrix.needsUpdate = true;
      splashMesh.visible = true;

      snowPos[0] = 0; snowPos[1] = -80; snowPos[2] = 0;
      snowGeom.setDrawRange(0, 1);
      snowPosAttr.needsUpdate = true;
      snowPoints.visible = true;
    } else if (prewarmSaved) {
      rainLines.visible = prewarmSaved.rain;
      splashMesh.visible = prewarmSaved.splash;
      snowPoints.visible = prewarmSaved.snow;
      prewarmSaved = null;
    }
  }

  return {
    applySettings,
    setMapQuery,
    update,
    prewarm,
    setTemperature(celsius) {
      airOverride = Number.isFinite(celsius) ? Math.max(-50, Math.min(55, celsius)) : null;
      refreshAir();
    },
    setAtmosphere(next) {
      air = next;
      refreshAir();
      if (next) {
        melt = Math.max(0, snowCover - next.cover) * 4;
        snowCover = next.cover;
      }
    },
    setRoadTemperature(value) { roadC = Number.isFinite(value) ? value : null; },
    getState: () => ({ airC, autoTemp: airOverride === null, roadC: roadC ?? airC, melt, rainDrops: rainLines.visible ? rainGeom.instanceCount : 0, rainImpacts: splashMesh.visible ? splashMesh.count : 0, weather, season, intensity: intensity * precipFactor, rawIntensity: intensity, precipFactor, wetness, puddleLevel, snowCover, windStrength }),
    dispose() {
      wetness = 0;
      snowCover = 0;
      updateGroundSurface(true);
      worldScene.remove(rainLines);
      worldScene.remove(splashMesh);
      worldScene.remove(snowPoints);
      rainGeom.dispose();
      rainMat.dispose();
      splashGeom.dispose();
      splashMat.dispose();
      snowGeom.dispose();
      snowMat.dispose();
      snowTex?.dispose?.();

    },
  };
}
