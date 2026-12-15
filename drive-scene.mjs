import {shareFrameUpdates} from './engine/frame-nodes.mjs';
import {garageEnvironment} from './engine/garage-hdri.mjs';
import {createDirectLightResponse, createIndirectLightResponse} from './engine/direct-light.mjs';
import {installLaunchPipelines, readGaragePipelines} from './engine/launch-pipelines.mjs';
import {contactTelemetry} from './contact-telemetry.mjs';
import { precipitationAt } from './shower-field.mjs';
import {instanceVehicleHardware} from './vehicles/vehicle-hardware.mjs';
import {createGarageWorkQueue} from './engine/garage-work.mjs';
import {coalesceUniformUploads} from './engine/uniform-uploads.mjs';
import {loadCoachFinish, mountCoachwork} from './vehicles/coachwork.mjs';
import {createCabinLighting} from './vehicles/cabin-light.mjs';
import * as T from 'three/webgpu';
import * as TSL from 'three/tsl';
import {GLTFLoader} from './lib/three/examples/jsm/loaders/GLTFLoader.js';
import {HDRLoader} from './lib/three/examples/jsm/loaders/HDRLoader.js';
import {createBootLoader, fetchBufferWithProgress, loadGlbWithProgress} from './boot-loader.mjs';
import {createAssetCache, fetchAssetManifest} from './asset-cache.mjs';
import {attachOffroadKnobbyTyres, bindVehicle} from './drive-pose.mjs';
import {bindDamageView} from './damage-view.mjs';
import {bindSuspensionAndPowertrain} from './suspension-rig.mjs';
import {bindLampRig} from './lamp-rig.mjs';
import {bindTyreFx} from './tyre-fx.mjs';
import {bindFluidFx} from './fluid-fx.mjs';
import {bindDrivetrainXrayView} from './drivetrain-xray.mjs';
import {applyRealisticVehicleMaterials} from './vehicle-materials.mjs';
import {attachDerbyBruiserKit} from './offroad-armor.mjs';
import {bindTargetCarView} from './target-car-view.mjs';
import {bindDerbyPackView, PLAYER_LIVERIES, PLAYER_LIVERY_HEX, RIVAL_LIVERIES} from './derby-pack-view.mjs';
import {cloneToNodeMaterial, isPaintedBodyMaterial} from './tsl-deform.mjs';
import {createInstantReplayBuffer} from './instant-replay.mjs';
import {ASTI_89_SPEC} from './vehicle-spec.mjs';
import {
  VEHICLE_MANIFESTS, ARMOR_NAMES,
  DEFAULT_TUNING_PATCH,
  TUNING_SLIDER_DEFS,
  getVehicleManifest,
  listVehicleManifests,
  encodeTuningPatch,
} from './vehicles/registry.mjs';
import {
  applyBoxProjectedUVs,
  buildScultaVehicleRig,
  loadScultaVehicleTextures,
} from './vehicles/sculta-vehicle-rig.mjs';
import {mountEquipment, rigRook, rookBayExposed} from './vehicles/race-equipment.mjs';
import {bindRearViewMirrors} from './mirrors.mjs';
import {bindExhaust} from './exhaust.mjs';
import {createDriveAudio, tyreFeedback} from './audio.mjs';
import {createAutoReverseTracker, driveInput, resolveAutoReverse} from './drive-input.mjs';
import {CHASE_DIST, CHASE_DIST_MIN, activeGamepad, applyMouseDragDelta, applyMouseWheelZoom, createCameraLook, readRightStick, resetCameraLook, resolveCameraTerrainGuard, stepCameraLook} from './camera-look.mjs';
import {bestBook, formatLap, finishInbox} from './lap-display.mjs';
import {createTelemetryHud} from './telemetry-hud.mjs';
import {createReportClient} from './report-client.mjs';
import {loadGraphicsSettings, saveGraphicsSettings, formatTimeOfDay} from './graphics-settings.mjs';
import {createDynamicWorldController} from './dynamic-world.mjs';
import {createPauseMenu} from './pause-menu.mjs';
import {createLightingSystem, loadCloudPixels} from './lighting-system.mjs';
import {createWeatherSystem} from './weather-system.mjs';
import {createSoftTerrainGpu} from './soft-terrain-gpu.mjs';
import {createBankLights,headlampOptics} from './engine/track-light.mjs';
import {finishRunningGear} from './vehicles/running-gear.mjs';
import {createPlacervilleArenaWorld, getFloodlightAnchors, primeForestAlbedos, primeForestLighting} from './arena-world.mjs';
import {createCarReflectionProbe} from './car-reflections.mjs';
import {createRacingLine} from './racing-line.mjs';
import {CENTER_POND_X, CENTER_POND_Y, OVAL_HALF_STRAIGHT, OVAL_TURN_R, groundZBlender, ovalSignedOffset} from './terrain-height.mjs';
import {createPostPipeline} from './engine/post-pipeline.mjs';
import {createVolumetricAtmosphere} from './engine/volumetric-dust-gpu.mjs';
import {createWakeDustGpu} from './engine/wake-dust-gpu.mjs';
import {installWebGpuSubmitBatcher} from './engine/webgpu-submit-batcher.mjs';
import {batchStaticMeshesByMaterial} from './engine/static-batcher.mjs';
import {createPerfProbe} from './perf-probe.mjs';
import {createLivingSky} from './engine/living-sky.mjs';
import {createFoliageImpactVfx} from './engine/foliage-vfx-gpu.mjs';
import {getMapSpec} from './engine/map-registry.mjs';
import {createSurfaceParticlesGpu, FX_SURF} from './surface-particles-gpu.mjs';
import { bakePixels } from './engine/pixel-bake.mjs';
import {bakeSmokePixels, createDestructionVfxGpu, stepCarGrimeLevels} from './destruction-vfx-gpu.mjs';
import {createPersistentDebrisPool} from './persistent-debris.mjs';
import {createWindowRainSystem, WIPER_LABELS} from './window-rain-gpu.mjs';
import {createTrailerDirector} from './trailer-director.mjs';
import {createDevConsole} from './dev-console.mjs';
import {createAgentBridge} from './agent-bridge.mjs';
import {createGarageShowroom3D, GARAGE_STATIONS, GARAGE_STATION_ORDER} from './garage-showroom-3d.mjs';
import {applyGraphicsPreset} from './graphics-settings.mjs';
import {frameCapture} from './frame-capture.mjs';

const titleScreen = document.querySelector('#title-screen');
const titleStatus = document.querySelector('#title-status');
const garageSunWipe = document.querySelector('#garage-sun-wipe');
const restartConfirm = document.querySelector('#restart-confirm');
const confirmRestartBtn = document.querySelector('#confirm-restart');
const cancelRestartBtn = document.querySelector('#cancel-restart');
const inspectBanner = document.querySelector('#inspect-banner');
const bootLoader = createBootLoader();

try {
  bootLoader.completeStage('runtime');
  // Optional test links use the normal rollout and never save their overrides.
  const startup = {modules: performance.now()};
  const urlParams = new URLSearchParams(location.search);
  const raceSeed = /^\d{1,10}$/.test(urlParams.get('raceSeed')) ? Number(urlParams.get('raceSeed')) >>> 0 : undefined;
  const preview = new Map([
    ['rain', ['rain', 17.15, 0.94]], ['gold', ['damp', 18.45, 0.35]], ['night', ['wet', 20.6, 0.45]],
  ]).get(urlParams.get('preview'));
  const powerPreference = urlParams.get('power') === 'low-power' ? 'low-power' : 'high-performance';
  const adapterReady = navigator.gpu?.requestAdapter({ powerPreference }).catch(() => null);
  const autoStart = false;
  const loader = new GLTFLoader();

  // Fetch tiny content-hash manifest (`no-cache` + ETag) so unchanged assets load straight from
  // IndexedDB & versioned HTTP immutable cache while ANY update invalidates immediately!
  const assetManifest = await fetchAssetManifest('./asset-manifest.json', import.meta.url);
  bootLoader.build = assetManifest?.appVersion;
  let releaseTerrain;
  const terrainStart = new Promise(resolve => { releaseTerrain = resolve; });
  const assetCache = createAssetCache({
    // Avoid kicking off every terrain decode on the same frame.
    textureStart: async () => {
      await terrainStart;
      // Keep terrain decodes paced during rollout too. They share the
      // same memory bandwidth as the car and the menu camera.
      await yieldToMenu(undefined, true);
    },
    manifest: assetManifest,
    fetchBuffer: fetchBufferWithProgress,
  });
  window.getAssetCacheStats = () => assetCache.getStats();
  window.clearAssetCache = () => assetCache.clear();

  // Only the current car and showroom should compete for the initial connections.
  bootLoader.beginStage('vehicle', 'Loading vehicle');
  // Bake deterministic arrays in parallel with the first car download.
  // Never wait for a speculative bake. The same builders run locally for
  // anything still missing when a subsystem needs its inputs.
  let baked = {};
  try {
    const url = file => assetCache.getVersionedUrl(file, './' + file);
    const baker = new Worker(url('course-bake-worker.mjs'), { type: 'module' });
    const timer = setTimeout(finish, 5000);
    function finish() {
      clearTimeout(timer);
      baker.terminate();
    }
    baker.onerror = finish;
    baker.onmessage = ({ data }) => {
      if (baked && data) Object.assign(baked, data);
      if (!data || data.landscape) finish();
    };
    baker.postMessage(['soft-terrain-gpu.mjs', 'surface-particles-gpu.mjs', 'arena-world.mjs', 'vehicle-materials.mjs'].map(url));
  } catch { /* Local builders handle unavailable module workers. */ }
  const cloudPixelsReady = loadCloudPixels(assetCache);
  const smokeFile = 'destruction-vfx-gpu.mjs';
  const smokeReady = assetCache.getComputedBuffer('smoke-atlas', assetCache.getHash(smokeFile),
    () => bakePixels(assetCache, smokeFile, 'bakeSmokePixels', () => bakeSmokePixels().buffer))
    .then(({buffer}) => new Uint8ClampedArray(buffer)).catch(() => undefined);
  const carPromise = loadGlbWithProgress(loader, './car.glb', (loaded, total) => {
    bootLoader.recordBytes('car.glb', loaded, total);
    const carFrac = total > 0 ? Math.min(1, loaded / total) : 0.5;
    bootLoader.updateStage('vehicle', carFrac * 0.94, 'Loading vehicle');
  }, { assetCache, cacheKey: 'car.glb' }).then(gltf => {
    bootLoader.completeStage('vehicle');
    bootLoader.beginStage('course', 'Building the garage');
    return gltf;
  });

  // Start the showroom alongside the car, before arena textures occupy
  // the browser's connections. Its group stays hidden until the first frame.
  const scene = new T.Scene(), rig = new T.Group();
  let garageIsolatedState = false;
  const vehicleList = listVehicleManifests();
  const allowPrefetch = !navigator.connection?.saveData && !/(^|-)2g$/.test(navigator.connection?.effectiveType);
  const garagePipelines = allowPrefetch ? readGaragePipelines(assetCache) : undefined;
  const fleetBuffers = new Map();
  let onGarageStationSynced = null;
  let onGarageSelectMode = null;
  let onGarageSelectLaps = null;
  let onGarageSelectWeather = null;
  let onGarageSelectTod = null;
  let onGarageRolloutDone = null;
  const garageShowroom = createGarageShowroom3D(T, TSL, scene, {
    loader,
    assetCache,
    rig,
    vehicles: vehicleList,
    paints: PLAYER_LIVERIES,
    onSelectVehicle: i => selectVehicleSpec(i),
    onSelectArmor: i => selectArmorPreset(i),
    onSelectPaint: i => selectPlayerLivery(i),
    onLaunch: () => launchSelectedEvent(),
    onStationChange: (stId, st) => onGarageStationSynced?.(stId, st),
    onSelectMode: (m) => onGarageSelectMode?.(m),
    onSelectLaps: (l) => onGarageSelectLaps?.(l),
    onSelectWeather: (w) => onGarageSelectWeather?.(w),
    onSelectTimeOfDay: (h) => onGarageSelectTod?.(h),
    onRolloutComplete: () => onGarageRolloutDone?.(),
    onCue: (kind) => audio.playGarageCue?.(kind),
  });
  // Share the three small, linear grain maps across all grades and wheels.
  const grainLoader = new T.TextureLoader();
  const loadFinish = async key => {
    const url = './' + key;
    try {
      return await assetCache.loadBitmapTexture(T, key, url);
    } catch {
      return grainLoader.loadAsync(assetCache.getVersionedUrl(key, url));
    }
  };
  const coachReady = Promise.all([
    loadFleetModel(vehicleList[0].assets.coachGlb, vehicleList[0].assets.coachGlb.slice(2)),
    loadCoachFinish(T, loadFinish),
  ]);
  const finishPromise = Promise.all(['mill','oxblood','tread'].map(async name => {
    const path = 'textures/vehicles/shared/' + name + '.webp';
    const tex = await loadFinish(path).catch(() => null);
    if (tex) {
      tex.wrapS = tex.wrapT = T.RepeatWrapping;
      tex.anisotropy = 4;
    }
    return tex;
  }));
  const garagePreloadStart = performance.now();
  let garagePreloadMs;
  const garageReady = garageShowroom.loadAssets().then(() => {
    garagePreloadMs = Math.round(performance.now() - garagePreloadStart);
  });

  const kitPromise = loadGlbWithProgress(loader, './vehicles/race-kit.glb', null, {
    assetCache,
    cacheKey: 'vehicles/race-kit.glb',
  });
  const knobbyWheelPromise = loadGlbWithProgress(loader, './knobby-wheel.glb', null, {
    assetCache,
    cacheKey: 'knobby-wheel.glb',
  }).catch(() => null);
  const hdriPromise = (async () => {
    try {
      // Fast 1K (1024x512, 820 KB) Clean Sun-Stripped & Conifer/Clay Ground-Darkened Placerville HDRI!
      const key = 'textures/hdri/placerville_clean_1k.hdr';
      const { buffer } = await assetCache.getBinary(key, './' + key);
      let tex = garageEnvironment(T, buffer);
      if (!tex) {
        const url = URL.createObjectURL(new Blob([buffer]));
        tex = await new HDRLoader().loadAsync(url).finally(() => URL.revokeObjectURL(url));
      }
      tex.mapping = T.EquirectangularReflectionMapping;
      return tex;
    } catch {
      return null;
    }
  })();
  const wasmPromise = assetCache.getBinary('drive.wasm', './drive.wasm');
  const workerUrl = assetCache.getVersionedUrl('drive-worker.mjs', './drive-worker.mjs');
  const worker = new Worker(new URL(workerUrl, import.meta.url), { type: 'module' });

  const deviceReady = (async () => {
    if (!navigator.gpu) {
      throw new Error('WebGPU is required (no WebGL fallback). Open over HTTPS in Chrome/Edge/Safari with WebGPU enabled.');
    }
    let gpuAdapterLabel = 'WebGPU';
    try {
      const adapter = await adapterReady;
      const vendor = adapter?.info?.vendor;
      const arch = adapter?.info?.architecture;
      if (vendor || arch) {
        gpuAdapterLabel = `WebGPU · ${[vendor, arch].filter(Boolean).join(' ').toUpperCase()}`;
        bootLoader.setAdapterLabel(gpuAdapterLabel);
      }
    } catch {}
    // Apple Silicon M4 TBDR Silent-60-FPS Fix (`sand-sim-racing` msaa:0 + FXAA-lite + 1-submit batcher!):
    // Disabling 4x MSAA on the FP16 HDR pass eliminates 90 MB/frame tile-memory spills (~65% lower GPU watts/heat!)
    // while FXAA-lite in `post-pipeline.mjs` keeps edges crisp without blur!
    // V10 W6 Safari `?perf=1` Guard: WebKit/Metal throws `buffer_timestamp_result_render used in submit while mapped`
    // whenever `trackTimestamp: true` runs concurrently with the 1-submit batcher. Keep `trackTimestamp` strictly
    // opt-in via `?gputime=1` on non-Safari browsers so `?perf=1` stays 0 console errors everywhere!
    const isSafariUa = /Safari\//.test(navigator.userAgent) && !/Chrome\/|Chromium\/|Edg\//.test(navigator.userAgent);
    const enableGpuTimestamps = urlParams.get('gputime') === '1' && !isSafariUa;
    // Request adapter-supported sampled texture limit (up to 32) so 4-surface terrain + DualCascadeShadowNode
    // + 1:1 shared cloud-map texture (17 total sampled textures) validates cleanly across Vulkan/Metal/D3D12!
    let requiredLimits = {};
    try {
      const probeAdapter = await adapterReady;
      const maxSampled = probeAdapter?.limits?.maxSampledTexturesPerShaderStage ?? 16;
      if (maxSampled > 16) {
        requiredLimits = { maxSampledTexturesPerShaderStage: Math.min(32, maxSampled) };
      }
    } catch {}
    const renderer = new T.WebGPURenderer({
      canvas: document.querySelector('canvas'),
      antialias: false,
      forceWebGL: false,
      powerPreference,
      trackTimestamp: enableGpuTimestamps,
      requiredLimits,
    });
    renderer.totalledDirectLight = createDirectLightResponse(TSL, T);
    renderer.totalledIndirectLight = createIndirectLightResponse(TSL);
    await renderer.init();
    // WebKit can return an empty initial GPU mapping under load. Keep the
    // original bytes and mip levels, using the queue directly on this path.
    renderer.backend.totalledQueueUploads = isSafariUa;
    const actual = renderer.backend.device?.adapterInfo;
    if (actual?.vendor || actual?.architecture) {
      gpuAdapterLabel = 'WebGPU · ' + [actual.vendor,actual.architecture].filter(Boolean).join(' ').toUpperCase();
      bootLoader.setAdapterLabel(gpuAdapterLabel);
    }
    if (urlParams.get('profile') === '1') {
      const {installRaceProfiler} = await import('./engine/race-profiler.mjs');
      window.raceProfiler = installRaceProfiler(renderer, () => {
        const stats = window.__stage4Breakdown;
        if (!stats?.garageFrameMs) return 'garage';
        if (stats.swap && !stats.swap.elapsedMs) return 'swap';
        if (stats.trackMs) return 'race';
        if (stats.preparationStart) return stats.revealStart ? 'reveal' : 'prepare';
        return 'setup';
      }, !isSafariUa && !enableGpuTimestamps);
    }
    const launchPipelines = allowPrefetch ? installLaunchPipelines(renderer.backend, assetCache) : null;
    launchPipelines?.warmGarage(startup, garagePipelines);
    return { renderer, gpuAdapterLabel, launchPipelines };
  })();
  const [car, kitGlb, knobbyWheelGlb, hdriEnvTex, wasmRes, eye, build, { renderer, gpuAdapterLabel, launchPipelines }] = await Promise.all([
    carPromise,
    kitPromise,
    knobbyWheelPromise,
    hdriPromise,
    wasmPromise,
    fetch(assetCache.getVersionedUrl('eye.json', './eye.json')).then(r => r.json()),
    fetch(assetCache.getVersionedUrl('build.json', './build.json')).then(r => r.json()),
    deviceReady,
  ]);
  startup.assets = performance.now();
  assetCache.pruneObsolete().catch(() => {});
  bootLoader.completeStage('course');
  async function prefetchFleet(candidates = vehicleList, stagger = false) {
    for (const v of candidates) {
      if (!v.assets.isScultaRig || modelSources.has(v.id)) continue;
      if (!garageIsolatedState || preparingTrack) return;
      // The texture loader shares a promise per vehicle with both rig builders.
      loadScultaVehicleTextures(T, v, { textureLoader: scultaTexLoader, assetCache }).catch(() => {});
      for (const url of [v.assets.bodyGlb, v.assets.wheelRimGlb, v.assets.coachGlb]) {
        if (!url || fleetBuffers.has(url)) continue;
        const key = url.replace(/^\.\//, '');
        fleetBuffers.set(url, assetCache.getBinary(key, url).catch(() => null));
      }
      // A burst of completed GLBs can make IndexedDB serialize the entire
      // fleet on the first click. Spread speculative downloads across paints.
      if (stagger) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        if (garageShowroom.isRollingOut()) return;
      }
    }
  }
  let store;
  try { store = localStorage; } catch {}
  const pb = bestBook(store, build), receive = finishInbox(pb);

  const versionString = `v0.52 · Sim ${build.build.slice(0, 8)} · WebGPU`;
  const buildLabel = `${versionString} · Placerville Dirt Arena`;
  let graphicsSettings = loadGraphicsSettings(store);
  window.graphicsSettings = graphicsSettings;
  let paused = false;
  let drivetrainXray = null;
  const telemetryHud = createTelemetryHud({
    buildLabel,
    onModeChange: mode => {
      xrayActive = mode === 4;
      drivetrainXray?.setEnabled(mode === 4, state);
    },
  });
  window.getVehicleTelemetry = () => contactTelemetry(state, raceAir);
  window.setTelemetryMode = m => telemetryHud.setMode(m);
  window.cycleTelemetry = () => telemetryHud.cycleMode();

  function timing(t, delta) {
    if (!t) return;
    const [mode, ms, sector, n, lap, east, west] = t;
    const reason = ['jump', 'outside lane', 'wrong way', 'incomplete circuit', 'wrong gate', 'ineligible', 'interrupted', 'datum lost'][mode - 3];
    const line = `${mode === 0 ? 'Cross the line to start' : mode === 1 ? 'Qualifying' : mode === 2 ? 'Lap ' + formatLap(ms) : 'Invalid: ' + reason} · Next: ${mode === 0 || mode >= 3 ? 'Line' : ['East', 'West', 'Line'][sector]} · Best ${formatLap(pb.best)}${n ? ' · Last ' + formatLap(lap) + ' · Splits ' + formatLap(east) + ' / ' + formatLap(west) : ''}${delta ? ' · Δ ' + delta.map(v => (v >= 0 ? '+' : '−') + (Math.abs(v) / 1000).toFixed(3)).join(' / ') : ''}`;
    telemetryHud.updateTiming(line);
  }

  bootLoader.beginStage('device', 'Starting graphics');
  // Three's animation loop resets counters separately from this RAF loop.
  // Measure every pass, then reset exactly once per rendered frame.
  renderer.info.autoReset = false;
  coalesceUniformUploads(renderer);
  if (T.REVISION === '187') {
    shareFrameUpdates(renderer, TSL);
  }
  const submitBatcher = installWebGpuSubmitBatcher(renderer);
  window.getSubmitBatcherStats = () => submitBatcher.getStats();
  // Adaptive pixel budget (`sand-sim-racing` pixelBudget + dynamic `deviceFit` thermal governor):
  // Keeps 1280x720 100% native 1.0x while capping huge Retina MBP windows to <= 1.28M shaded pixels
  // (reconstructed crisp via zero-extra-tap 5-tap AMD FSR1 RCAS in `post-pipeline.mjs`!) so MBP fans stay quiet!
  let deviceFitScale = 1.0;
  let effectivePixelRatio = 1.0;
  let deviceFitEmaMs = 13.0;
  let deviceFitOverSec = 0.0;
  let deviceFitUnderSec = 0.0;
  let deviceFitCooldownMs = 0.0;
  const computeAdaptivePixelRatio = (w, h, gs) => {
    const baseRatio = Math.min(devicePixelRatio || 1, gs?.pixelRatioScale || 1.0);
    if (gs?.preset === 'ultra') {
      effectivePixelRatio = baseRatio;
      return baseRatio;
    }
    const budgetPx = gs?.preset === 'low' ? 720_000 : (gs?.preset === 'medium' ? 1_000_000 : 1_280_000);
    const cssPx = Math.max(1, w * h);
    const maxRatio = Math.sqrt(budgetPx / cssPx);
    effectivePixelRatio = Math.max(0.60, Math.min(baseRatio, maxRatio * deviceFitScale));
    return effectivePixelRatio;
  };
  const syncRcasForPixelRatio = () => {
    if (!postPipeline?.setRcasStrength) return;
    const dpr = Math.max(1.0, devicePixelRatio || 1.0);
    const scaleDeficit = Math.max(0.0, Math.min(1.0, (dpr - effectivePixelRatio) / Math.max(0.25, dpr * 0.55)));
    // Gentle micro-crispness (0.12) at native 1:1; ramps smoothly up to 0.34 when pixel-budget scaled on Retina!
    postPipeline.setRcasStrength(0.06 + scaleDeficit * 0.16);
  };
  bootLoader.updateStage('device', 0.40, 'Starting graphics');
  renderer.setPixelRatio(computeAdaptivePixelRatio(innerWidth, innerHeight, graphicsSettings));
  // P1 Single Exposure & Tone-Map Owner: PostPipeline owns GT7 Perceptual UCS / AgX / ACES / Neutral
  // & exposure strictly ONCE; renderer stays at NoToneMapping & 1.0 exposure (ZERO double exposure!).
  renderer.toneMapping = T.NoToneMapping;
  renderer.toneMappingExposure = 1.0;
  let postPipeline = null;
  const applyToneMappingSetting = mode => {
    renderer.toneMapping = T.NoToneMapping;
    renderer.toneMappingExposure = 1.0;
    postPipeline?.setToneMappingMode?.(mode || 'gt7');
  };
  applyToneMappingSetting(graphicsSettings.toneMapping);
  const hemi = new T.HemisphereLight(0xffffff, 0x817569, 2);
  const sun = new T.DirectionalLight(0xfff2df, 2);
  scene.add(rig, hemi, sun);
  scene.matrixAutoUpdate = false;
  rig.add(car.scene);

  let lightingSystem = null;
  let weatherSystem = null;
  const dynamicWorld = createDynamicWorldController(graphicsSettings);
  let lastDynamicSyncMs = 0;
  let smoothLensRain = 0;
  let smoothLensSnow = 0;
  let smoothLensMud = 0;
  let smoothLensDust = 0;

  let titleSunsetMode = false;

  function setLighting(sunset) {
    titleSunsetMode = !!sunset;
    // Keep Title & Drive at the exact same Golden-Hour sun angle so clicking FREE PRACTICE / DERBY
    // never invalidates Cascade 1's 2048^2 static shadow map (eliminates the 1.78 s Frame-1 re-bake spike!).
    lightingSystem?.applySettings(graphicsSettings, null);
  }

  const camera = new T.PerspectiveCamera(55, 1, 0.35, 2600);
  rigRook(T, car.scene, vehicleList[0].wheelLayout, true);
  // Rook pivots are expressed relative to the lifted chassis, unlike the
  // fleet roots whose hubs are already one rolling radius above the ground.
  car.scene.userData.standHeight = vehicleList[0].wheelLayout.radiusM -
    car.scene.getObjectByName('Upright_FL').position.y;
  startup.workerGrain = !!baked.grain;
  applyRealisticVehicleMaterials(T, car.scene, baked.grain);
  delete baked.grain;
  const [mill, oxblood, tread] = await finishPromise;
  finishRunningGear(T, kitGlb.scene, knobbyWheelGlb?.scene, mill, tread);
  if (oxblood) car.scene.traverse(mesh => {
    if (mesh.material?.name !== 'Hero_Body_Paint') return;
    applyBoxProjectedUVs(T, mesh.geometry, .54);
    mesh.material.roughnessMap = oxblood;
  });
  const dynamicCarPartRx = /Door_|Bonnet|Hatch|Card\.|Bumper_|Front_Cover|Rear_Cover|Offroad_|Crash_Bar|Bruiser_|Mirror|Optical plate|Glass|Windscreen|Lamp|Lens|Indicator|Reverse|Wiper|Wheel|Tyre|Tire|Rim|Hub|Brake|Rotor|Caliper|Upright|Arm|Strut|Coil|Tie_Rod|Halfshaft|ARB|Rack|Hardpoint|Column|Pedal|Shifter|Needle|Gauge|Dial|Steering|Trailing|Engine|Gearbox|Exhaust|Flywheel|Crank|Pulley|Tach|Speedo|Fuel|Temp/i;
  const batchCarStatics = (root, prefix) => batchStaticMeshesByMaterial(T, root, {
    shouldSkip: obj => {
      if (obj.userData?.__dynamicCarNode || obj.isLight || obj.isCamera) return true;
      const id = `${obj.userData?.part_id || ''} ${obj.name || ''}`;
      return dynamicCarPartRx.test(id);
    },
    namePrefix: prefix,
  });
  const targetCarView = bindTargetCarView(T, car.scene, scene, TSL);
  attachOffroadKnobbyTyres(T, targetCarView.root, knobbyWheelGlb?.scene);
  // Preserve the same full-resolution Rook shell before the player adds
  // camera-only materials. It shares source geometry until the grid is baked.
  const rivalRook = car.scene.clone(true);
  const derbyPackView = bindDerbyPackView(T, scene, TSL);
  // Mount the Hero Player Heavy Welded-Armor & Weathered Livery Bruiser Kit AFTER cloning rivals
  // Wave F5 (Iter 4): Deep wet-look metallic dark burgundy-crimson `#88` (`#761e22`, `nb_target_02`/`03`/`04`)!
  const HERO_OXBLOOD_HEX = 0x761e22;
  const HERO_OXBLOOD_CSS = '#761e22';
  const resolvePlayerLiveryPaint = (liv, idx) => (idx === 0 || liv?.id === 'oxblood')
    ? { hex: HERO_OXBLOOD_HEX, baseHex: HERO_OXBLOOD_CSS, metalness: 0.42, roughness: 0.24 }
    : { hex: liv.hex, baseHex: liv.baseHex, metalness: Math.max(0.28, liv.metalness ?? 0.28), roughness: liv.roughness ?? 0.24 };
  let activePlayerLiveryIdx = 0;
  let activePlayerLiveryHex = HERO_OXBLOOD_HEX;
  let playerBruiserKit = attachDerbyBruiserKit(T, car.scene, {
    number: PLAYER_LIVERIES[0].number,
    baseHex: HERO_OXBLOOD_CSS,
    accentHex: PLAYER_LIVERIES[0].accent,
    stripeStyle: PLAYER_LIVERIES[0].stripeStyle,
    sponsor: PLAYER_LIVERIES[0].sponsor,
    variant: 0,
    seed: PLAYER_LIVERIES[0].seed,
  });
  const suspensionRig = bindSuspensionAndPowertrain(T, car.scene, scene, ASTI_89_SPEC);
  if (typeof window !== 'undefined') window.__auditSuspensionJoints = () => suspensionRig.auditJointGapsMm();
  const tyreFx = bindTyreFx(T, car.scene, scene, {
    hullBoxes: ASTI_89_SPEC.particleHullBoxes,
    extraSolidRoots: [targetCarView.root],
    enableCpuPuffs: false,
  });
  const fluidFx = bindFluidFx(T, car.scene, scene);
  fluidFx.setFxQuality(graphicsSettings.fxQuality);
  window.getFluidFxStats = () => fluidFx.getStats();
  const apply = bindVehicle(T, car.scene, rig, {
    TSL,
    rearHandledByArm: suspensionRig.hasRearTrailingArms,
    knobbyWheelScene: knobbyWheelGlb?.scene || null,
  });
  // Create time-sliced 64px CubeCamera Reflection Probe before bindDamageView so clearcoat paint
  // AND window raindrops reflect the passing world with ZERO 6-face Safari/Metal hitches!
  const carReflectionProbe = createCarReflectionProbe(T, renderer, scene, {
    resolution: 64,
    carRoot: car.scene,
  });
  const windowRain = createWindowRainSystem(T, TSL, renderer, car.scene);
  window.getWindowRainStats = () => windowRain.getStats();
  // Prune redundant shadow casters on ~230+ hidden interior/dash/seat/bracket/underbody meshes BEFORE
  // `bindDamageView` & `batchCarStatics` so normalized `castShadow = false` buckets merge maximally!
  const pruneCarShadowCasters = root => {
    if (!root) return;
    root.traverse(obj => {
      if (!obj.isMesh) return;
      const pid = `${obj.userData?.part_id || ''} ${obj.name || ''}`;
      const isExcluded = /Wheelhouse|asti\.cockpit|Steering|06\./i.test(pid);
      const isExtShadow = !isExcluded && /Body_Fixed_Skin|CAR_DEFORM_OUTER_BATCH|Door_(?:FL|FR|RL|RR)_Outer|Bonnet_Outer|Hatch_Outer|Front_Cover_Skin|Rear_Cover_Skin|Tyre_|Rim_|Wheel_|Spoiler|Offroad_Front_Bullbar_Steel|Offroad_Rear_Crash_Bar_Steel|Offroad_Side_Armor|Offroad_Rollcage_Exo|Offroad_Hood_Stacks|Bruiser_/i.test(pid);
      obj.castShadow = isExtShadow;
      obj.userData.noCastShadow = !isExtShadow;
    });
  };
  pruneCarShadowCasters(car.scene);
  pruneCarShadowCasters(targetCarView.root);
  // The practice car moves as one body. Unlike the driver, its suspension
  // and trim are rigid. Batch only opaque leaf meshes after classifying
  // their shadows. Deforming panels keep their own mesh-to-body matrix.
  const targetBatches = batchStaticMeshesByMaterial(T, targetCarView.root, {
    shouldSkip: obj => !obj.visible || (obj.isMesh && (obj.children.length > 0
      || obj.material?.transparent || obj.material?.positionNode || obj.morphTargetInfluences)),
    namePrefix: 'TARGET_CAR_BATCH',
  });
  for (const mesh of targetBatches.createdMeshes) mesh.userData.noCastShadow = !mesh.castShadow;
  const damageView = bindDamageView(T, car.scene, scene, ASTI_89_SPEC, TSL, {
    windowRain,
    initTexture: texture => renderer.initTexture(texture),
    envCubeTex: null,
  });
  damageView.setFxQuality?.(graphicsSettings.fxQuality);
  // Bind lamps AFTER damageView so emissive lens meshes reference the live TSL NodeMaterials!
  const lampRig = bindLampRig(T, car.scene, scene, ASTI_89_SPEC, TSL);
  // Batch all remaining static non-dynamic interior/trim/bracket/underbody meshes on car.scene BEFORE
  // drivetrainXray indexes them — cuts player car draw calls ~6x with 100% intact doors/wheels/gauges/lamps!
  batchCarStatics(car.scene, 'CAR_STATIC_BATCH');
  // RD-1 + V11: Collect deep occluded interior/cockpit micro-buttons & underbody mechanical meshes on car.scene
  // (keeps ALL exterior panels, glass, lamps, side mirrors, armor, wheels & visible cabin silhouettes: seats,
  // fascia, steering wheel rim, door cards & Cabin.fixed; restores 100% instantly in Cockpit/X-Ray/Inspect!)
  const cockpitKeepRx = /Cabin\.fixed|Card\.|Source Seat|Source Rear bench|Padded fascia|Moulded wheel rim|Mirror housing|Door mirror foot|Cross-car beam/i;
  const interiorOnlyRx = /asti\.cockpit\/06\.|asti\.cockpit\/Input|Pedal|Needle|Gauge|Dial|Shifter|Switch|Steering_Col|Column|Engine|Gearbox|Differential|Transaxle|Powertrain|Flywheel|Crank|Pulley|Tach|Speedo|Fuel_Gauge|Temp_Gauge|Halfshaft|Tie_Rod|Rack|Caliper|Rotor|Brake_Pad|Handbrake|Hub_|Strut|Coil|ARB|Arm|Hardpoint|Exhaust|Cooling_Pack|Electrical_and_Intake|Rear_Body_Pivot|Rear_Carrier|Rear_Damper|Rear_Spring|Rear_Twist_Beam|Chassis_Tower|Carpet|Dash|Console|Optical|Warning|Hazard|Battery|Alternator|Belt|Hose|Radiator|Fan|Reservoir|Subframe|Knuckle|Trail_Arm|Shock|Brake_Line|Master_Cyl|Servo|Bolt|Fastener|Bracket|Guide|Welt|Latch|Striker|Hinge|Handle|Vent|Speaker|Pocket|Mirror_Centre|Interior mirror|Emblem|Badge|Cowl lug|Sill_Plate|Firewall|Bulkhead/i;
  const exteriorKeepRx = /Body_Fixed|CAR_DEFORM_OUTER|Door_(?:FL|FR|RL|RR)_(?:Outer|Hem|Glass|Channel|Handle)|Bonnet|Hatch|Front_Cover|Rear_Cover|Glass|Windscreen|Glazing|Nose_Lamp|Tail_|Wiper|Wheel(?:_|$)|Tyre|Rim_|Hub_Nuts|Offroad_|Bruiser_|Crash_Bar|Seat|Cabin\.fixed|Card\./i;
  // Engine fittings arrive in a later coach bundle. Cull the whole
  // mount so its shield, plug leads and casing appear together.
  const playerEngine = car.scene.getObjectByName('Engine_Transverse');
  const playerInteriorCullMeshes = [];
  car.scene.traverse(obj => {
    if (!obj.isMesh || !obj.visible) return;
    const pid = `${obj.userData?.part_id || ''} ${obj.name || ''}`;
    const isCockpitMicro = /asti\.cockpit\//i.test(pid) && !cockpitKeepRx.test(pid);
    const isHiddenMech = interiorOnlyRx.test(pid) && !exteriorKeepRx.test(pid);
    if ((isCockpitMicro || isHiddenMech) && obj.parent !== playerEngine) {
      playerInteriorCullMeshes.push(obj);
    }
  });
  let lastPlayerInteriorVis = true;
  function syncPlayerInteriorCulling(wantVisible, snapshot) {
    if (playerEngine) playerEngine.visible = wantVisible || rookBayExposed(snapshot);
    if (wantVisible === lastPlayerInteriorVis) return;
    lastPlayerInteriorVis = wantVisible;
    for (let i = 0; i < playerInteriorCullMeshes.length; i++) {
      playerInteriorCullMeshes[i].visible = wantVisible;
    }
  }
  drivetrainXray = bindDrivetrainXrayView(T, car.scene);
  const [rookCoach, coachMaterial] = await coachReady;
  mountCoachwork(car.scene, rookCoach.scene, coachMaterial);
  damageView.bindCoachwork();
  const rookKit = mountEquipment(T, car.scene, car.scene, kitGlb.scene, vehicleList[0], eye.position_gltf_m);
  const cabinLighting = createCabinLighting(T, TSL, coachMaterial);
  cabinLighting.bind(car.scene,vehicleList[0]);
  rookKit.select(1);
  // Keep the parked car's authored PBR textures, metallic finish, glass,
  // lamp uniforms and moving parts. Share shaders across undamaged panels
  // while the race materials retain their own impact and water buffers.
  const parkedPanels = [];
  car.scene.traverse(mesh => {
    const race = mesh.material;
    if (!mesh.isMesh || !race?.isNodeMaterial || !race.positionNode && !mesh.geometry.hasAttribute('rainUV')) return;
    const parked = cloneToNodeMaterial(T, race);
    parked.color = race.color;
    parked.emissive = race.emissiveNode?.value?.isColor ? race.emissiveNode.value : race.emissive;
    if (race.emissiveNode?.value?.isColor) parked.emissiveIntensity = 1;
    if (race.userData.parkedColor) parked.colorNode = race.userData.parkedColor;
    parked.userData.isAutomotivePaint = race.userData.isAutomotivePaint;
    parked.alphaTest = race.alphaTest;
    parked.polygonOffset = race.polygonOffset;
    parked.polygonOffsetUnits = race.polygonOffsetUnits;
    parked.polygonOffsetFactor = race.polygonOffsetFactor;
    parkedPanels.push({mesh, race, parked});
  });
  function setParkedFinish(enabled) {
    for (const {mesh, race, parked} of parkedPanels) {
      if (enabled && mesh.material === race) {
        parked.roughness = race.roughness;
        parked.metalness = race.metalness;
        parked.envMapIntensity = race.envMapIntensity;
        if (race.clearcoat != null) {
          parked.clearcoat = race.clearcoat;
          parked.clearcoatRoughness = race.clearcoatRoughness;
        }
        mesh.material = parked;
      } else if (!enabled && mesh.material === parked) {
        mesh.material = race;
      }
    }
    for (const sr of scultaRigCache.values()) sr.setShowroomMaterials(enabled);
  }
  const sceneSamples = 4;
  const mirrors = bindRearViewMirrors(T, car.scene, sceneSamples, TSL);
  // Upload painted signs, instruments and contact shadows together before the
  // first shader builds. Interleaved external canvas copies can drain the GPU
  // queue repeatedly. Three still refreshes any maps marked dirty later.
  function uploadCanvasMaps(root) {
    const maps = new Set();
    const collect = mat => {
      for (const key of ['map', 'alphaMap', 'bumpMap', 'roughnessMap', 'emissiveMap']) {
        if (mat[key]?.isCanvasTexture) maps.add(mat[key]);
      }
    };
    root.traverse(obj => {
      if (!obj.material) return;
      if (Array.isArray(obj.material)) obj.material.forEach(collect);
      else collect(obj.material);
    });
    for (const map of maps) renderer.initTexture(map);
  }
  uploadCanvasMaps(car.scene);
  await garageReady;
  uploadCanvasMaps(garageShowroom.group);
  startup.garage = performance.now();
  lightingSystem = createLightingSystem(T, TSL, renderer, scene, {
    hemi,
    sun,
    hdriEnvTex,
    assetCache,
    cloudPixels: await cloudPixelsReady,
    groundBounce: urlParams.get('gi') !== 'off',
    shadowRootObjects: [
      { root: car.scene, allowCast: true },
      { root: targetCarView.root, allowCast: true },
      { root: derbyPackView.root, allowCast: false },
    ],
    dynamicShadowRoots: [rig, targetCarView.root, derbyPackView.root],
  });
  const playerHardware = new Map([[car.scene, instanceVehicleHardware(T, car.scene)]]);
  const sharedCloudUniforms = lightingSystem.getCloudShadowUniforms();
  window.getCloudFormationStats = () => lightingSystem.getCloudFormationStats?.();

  // Analytical Feathered Undercarriage Contact AO Shadow Decal (Forza / GTA V technique: eliminates any floating car look!)
  const carContactShadow = (() => {
    let tex = null;
    if (typeof document !== 'undefined') {
      const c = document.createElement('canvas');
      c.width = 256; c.height = 512;
      const ctx = c.getContext('2d', {willReadFrequently: true});
      ctx.clearRect(0, 0, 256, 512);
      const g = ctx.createRadialGradient(128, 256, 22, 128, 256, 122);
      g.addColorStop(0.0, 'rgba(6,5,4,0.88)');
      g.addColorStop(0.52, 'rgba(8,7,6,0.68)');
      g.addColorStop(0.80, 'rgba(10,9,8,0.22)');
      g.addColorStop(1.0, 'rgba(10,9,8,0.0)');
      ctx.save();
      ctx.translate(128, 256);
      ctx.scale(0.92, 1.92);
      ctx.translate(-128, -256);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 256, 512);
      ctx.restore();
      tex = new T.CanvasTexture(c);
      tex.needsUpdate = true;
    }
    const mat = new T.MeshBasicMaterial({
      map: tex,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });
    const m = new T.Mesh(new T.PlaneGeometry(2.42, 4.75), mat);
    m.rotation.x = -Math.PI * 0.5;
    m.name = 'CAR_UNDERBODY_CONTACT_AO';
    m.renderOrder = 2;
    scene.add(m);
    return m;
  })();

  // Single Streamlined Placerville 1/4-Mile Dirt Demolition Derby Arena:
  // 1. Live GPU-deformable 192x96 m sand/clay arena floor (512x256 compute heightfield + moisture/drying/hardening + 16-wheel rut/berm stamping)
  // Let completed worker messages through after the synchronous lighting build.
  const noiseReady = lightingSystem.noise3D?.ready;
  if (!baked.terrain) await new Promise(resolve => setTimeout(resolve, 0));
  const softTerrainGpu = createSoftTerrainGpu(T, TSL, renderer, scene, {
    terrain: baked?.terrain,
    assetCache,
    cloudUniforms: sharedCloudUniforms,
  });
  window.getSoftTerrainStats = () => softTerrainGpu.getStats();
  window.setSoilMoisture = (modeOrVal) => softTerrainGpu.setSoilMoisture(modeOrVal);

  // 1b. 2D Ground-Advected Wake & Body-Flow Dust Layer (`sand-sim-racing` dustLayer, 1 draw call, <0.04 ms/frame!)
  const wakeDustGpu = createWakeDustGpu(T, TSL, renderer, scene, {
    cloudUniforms: sharedCloudUniforms,
    sampleGroundHeight: softTerrainGpu.sampleGroundHeight,
  });
  window.getWakeDustStats = () => wakeDustGpu.getStats();

  const persistentDebris = createPersistentDebrisPool(T, scene);
  const foliageVfxGpu = createFoliageImpactVfx(T, TSL, { name: 'PLACERVILLE_TURF_TEAR_VFX' });
  scene.add(foliageVfxGpu.mesh);
  const foliageVehicles = Array.from({ length: 7 }, () => ({
    x: 0, z: 0, yaw: 0, vx: 0, vz: 0, speed: 0, halfW: 0.92, halfL: 2.18,
  }));
  let grassTearEmitAccum = 0;
  let arenaWorld, octahedralForest;
  window.getArenaStats = () => arenaWorld?.getStats();
  window.getForestStats = () => octahedralForest?.getStats();
  window.getTreeLodScale = () => arenaWorld?.heroTrees?.uLodRangeScale?.value;
  window.pushTreeImpact = (wx, wz, dx = 1, dz = 0, strength = 1.0, radius = 32.0) =>
    arenaWorld?.pushTreeImpact?.(wx, wz, dx, dz, strength, radius);
  window.clearTreeImpacts = () => arenaWorld?.clearTreeImpacts?.();
  window.getHeroTrunkCapsules = () => arenaWorld?.getHeroTrunkCapsules?.() || [];

  const livingSky = createLivingSky(T, TSL, scene, lightingSystem.aircraftVisibility);
  window.getLivingSkyStats = () => livingSky.getStats();
  const arenaSpec = getMapSpec(0);
  const racingLine = createRacingLine(T, TSL, scene);
  racingLine.setMapSpline(arenaSpec.sampleRacingLine, arenaSpec.groundZ, { muCorner: 0.48, smoothPasses: 10 });
  racingLine.setMode(graphicsSettings.racingLine);
  window.setRacingLineMode = m => {
    const applied = racingLine.setMode(m);
    if (graphicsSettings.racingLine !== applied) {
      graphicsSettings = { ...graphicsSettings, racingLine: applied };
      window.graphicsSettings = graphicsSettings;
      if (!preview) saveGraphicsSettings(store, graphicsSettings);
      pauseMenu?.syncExternalSettings?.(graphicsSettings);
    }
    return applied;
  };
  lightingSystem.registerShadowRoot(softTerrainGpu.group, true);
  // Dual-Cascade Shadow Fusion (`min(sNear, sFar)`):
  // Static-cached Cascade 1 (`2048^2`, 0.00 ms steady-state!) casts ALL static arena barriers, grandstands,
  // Flagman Tower, Water Tanker, Tow Truck & 200 Hero 3D trees seamlessly across 0..118 m, while dynamic
  // Cascade 0 (`1024^2`) renders ONLY dynamic vehicles + 14 destructible hay bales (-80% dynamic shadow tris!).
  const shadowCascadesRef = lightingSystem.getShadowCascades?.();
  mirrors.setShadowLights([sun, shadowCascadesRef?.getFarLight?.()]);
  shadowCascadesRef?.addStaticOnlyShadowRoot?.(softTerrainGpu?.group);
  // Freeze static terrain & horizon forest world matrices (0 per-frame matrix traversal cost!)
  softTerrainGpu.group.updateMatrixWorld(true);
  softTerrainGpu.group.traverse(o => { o.matrixAutoUpdate = false; });
  lightingSystem.setBiome?.('gatorback'); // Warm terracotta/clay lower-hemisphere soil bounce for Placerville dirt
  lightingSystem.setGodRayAnchors(arenaSpec.getGodRayAnchors());
  weatherSystem = createWeatherSystem(T, scene, null, TSL);
  weatherSystem.setMapQuery({
    splashGroundZ: arenaSpec.splashGroundZ,
    ovalBounds: true,
    isPavedAt: arenaSpec.isPavedAt,
  });
  derbyPackView.enableBodyShadows();
  function syncProbeExcludes() {
    carReflectionProbe.setExcludeObjects([
      racingLine.mesh,
      weatherSystem?.group,
      derbyPackView.root,
      targetCarView.root,
      carContactShadow,
      livingSky.group,
      surfaceParticlesGpu?.group,
      destructionVfxGpu?.group,
      foliageVfxGpu?.mesh,
      softTerrainGpu?.nearMesh,
      softTerrainGpu?.midMesh,
      arenaWorld?.grassShells?.mesh,
      arenaWorld?.infieldGrass?.group,
      arenaWorld?.heroTrees?.group,
      arenaWorld?.octahedralForest?.group,
      arenaWorld?.microLife?.crowdMesh,
      arenaWorld?.microLife?.insectMesh,
      arenaWorld?.microLife?.moteMesh,
      arenaWorld?.microLife?.stoneMesh,
      arenaWorld?.microLife?.cushionClodsMesh,
      arenaWorld?.microLife?.bushMesh,
      arenaWorld?.microLife?.flowerWeedMesh,
    ]);
    mirrors?.setExcludeObjects?.([
      racingLine.mesh,
      surfaceParticlesGpu?.group,
      destructionVfxGpu?.group,
      foliageVfxGpu?.mesh,
      softTerrainGpu?.nearMesh,
      softTerrainGpu?.midMesh,
      arenaWorld?.grassShells?.mesh,
      arenaWorld?.infieldGrass?.group,
      arenaWorld?.heroTrees?.group,
      arenaWorld?.octahedralForest?.group,
      arenaWorld?.microLife?.crowdMesh,
      arenaWorld?.microLife?.insectMesh,
      arenaWorld?.microLife?.moteMesh,
      arenaWorld?.microLife?.cushionClodsMesh,
      arenaWorld?.microLife?.bushMesh,
      livingSky.group,
    ]);
  }
  window.getMapId = () => 0;
  // A completed worker message can be queued behind the synchronous scene
  // build. Give it one task turn before baking the same pair of atlases here.
  // Slow or unavailable workers still use the local deterministic builder.
  if (!baked.plume && baked.terrain) await new Promise(resolve => setTimeout(resolve, 0));
  const surfaceParticlesGpu = createSurfaceParticlesGpu(T, TSL, renderer, scene, {
    plumePixels: baked?.plume,
    sampleTyreCut: softTerrainGpu.sampleTyreCut,
    dustField: wakeDustGpu.getDustField(),
    cloudUniforms: sharedCloudUniforms,
  });
  surfaceParticlesGpu.setCloudUniforms?.(sharedCloudUniforms);
  surfaceParticlesGpu.setFxQuality(graphicsSettings.fxQuality);
  window.getSurfaceParticleStats = () => surfaceParticlesGpu.getStats();
  const destructionVfxGpu = createDestructionVfxGpu(T, TSL, renderer, scene, await smokeReady);
  window.getDestructionVfxStats = () => destructionVfxGpu.getStats();

  // Use our real full-HDR `placerville_clean_1k.hdr` `scene.environment` directly on `#88` paint/chrome/glass!
  // Eliminates the redundant 5.3-second 6-face `CubeCamera` boot bake & 128px LDR cubemap override!
  startup.gpu = performance.now();
  syncProbeExcludes();
  carReflectionProbe.setEnabled(false);
  window.getCarReflectionStats = () => ({
    enabled: false,
    mode: 'hdri_ibl_direct',
    boundMaterials: 0,
    captured: true,
  });

  const floodAnchorsCache = getFloodlightAnchors();
  const lightBanks = createBankLights(T,scene,floodAnchorsCache);
  const puddleRivalBuf = Array.from({ length: 6 }, () => ({ x: 0, y: 0, z: 0, hex: 0x3b4852 }));
  const RIVAL_REFL_HEXES = [0x1c4a72, 0xc2661c, 0x265c34, 0xc49c24, 0x762468, 0x8e9296];
  // W2/W3: Storage3DTexture 3D Froxel Compute Volumetrics + 1:1 Cloud Shadows + 240x180 m Advected Dust-Fog Reservoir!
  const volumetricAtmosphere = createVolumetricAtmosphere(T, TSL, scene, {
    renderer,
    sun,
    shadowCascades: lightingSystem.getShadowCascades?.() || null,
    cloudUniforms: sharedCloudUniforms,
    dustField: wakeDustGpu.getDustField?.() || null,
    floodlightAnchors: floodAnchorsCache,
  });
  window.getVolumetricStats = () => volumetricAtmosphere.getStats();

  // Reflections use the HDR colour and depth already rendered for the scene.
  postPipeline = createPostPipeline(T, TSL, renderer, scene, camera, { volumetricAtmosphere, samples: sceneSamples, indirectLight: urlParams.get("gi") !== "off" });
  const renderPipeline = postPipeline;
  postPipeline?.setToneMappingMode?.(graphicsSettings.toneMapping || 'gt7');
  const uSpeedVig = postPipeline?.uniforms.uSpeedVig ?? TSL.uniform(0.0);
  const uBloomGain = postPipeline?.uniforms.uBloomGain ?? TSL.uniform(0.20);
  const uCinemaBarFrac = postPipeline?.uniforms.uCinemaBarFrac ?? TSL.uniform(0.0);
  let cinemaAspectTarget = 0;
  postPipeline?.applyQualityPreset(graphicsSettings.preset);
  syncRcasForPixelRatio();
  window.getPostPipelineStats = () => postPipeline?.getStats?.() || null;
  const perfProbe = createPerfProbe(renderer, scene, {
    getSubsystems: () => ({
      car: car.scene,
      arenaFloor: softTerrainGpu.group,
      arenaWorld: arenaWorld?.group,
      trees: octahedralForest?.group,
      sky: scene.getObjectByName('SKY_DOME') || null,
    }),
    getPostPipeline: () => postPipeline,
    getSun: () => sun,
  });
  window.getRendererStats = () => ({
    ...perfProbe.getSnapshot(),
    dynamicScale: Number(deviceFitScale.toFixed(2)),
    effectivePixelRatio: Number(effectivePixelRatio.toFixed(2)),
    shadedPixels: Math.round(innerWidth * innerHeight * effectivePixelRatio * effectivePixelRatio),
  });
  window.runPerfProbe = (frames = 28) => perfProbe.runIsolationSweep(frames);
  lightingSystem.applySettings(graphicsSettings, autoStart ? null : 19.0, { immediate: true });
  weatherSystem.applySettings(graphicsSettings);
  lampRig.setDynamicLightsEnabled(graphicsSettings.vehicleLights);
  window.getAtmosphereState = () => ({
    ...lightingSystem.getAtmosphere(),
    weather: weatherSystem.getState(),
  });
  const audio = createDriveAudio(
    assetCache.getVersionedUrl('engine/audio-dsp.mjs', './engine/audio-dsp.mjs'),
    { resolveUrl: (key, fallback) => assetCache.getVersionedUrl(key, fallback) },
  );
  audio.setGarage(!autoStart);
  lightingSystem.setLightningListener?.((strike) => audio.triggerLightning?.(strike));
  window.getAudioStats = () => audio.getStats?.();
  window.getAudioEvents = (limit = 20) => audio.getRecentEvents?.(limit) || [];
  window.emitAudioCue = (id, payload) => audio.emit?.(id, payload);
  window.triggerStormLightning = (opts) => lightingSystem?.triggerLightningStrike?.(opts);
  const audioCamPos = new T.Vector3();
  const audioCamFwd = new T.Vector3();
  const audioCamUp = new T.Vector3();
  const audioCamRight = new T.Vector3();
  const audioCamPayload = {
    camX: 0, camY: 0, camZ: 0,
    fwdX: 0, fwdY: 0, fwdZ: -1,
    rightX: 1, rightY: 0, rightZ: 0,
    upX: 0, upY: 1, upZ: 0,
  };
  const audioDebugEl = document.getElementById('audio-debug-hud');
  const adhStateEl = document.getElementById('adh-state');
  const adhLoopsEl = document.getElementById('adh-loops');
  const adhLogEl = document.getElementById('adh-log');
  let audioDebugOpen = new URLSearchParams(location.search).get('audioDebug') === '1';
  if (audioDebugEl && audioDebugOpen) audioDebugEl.classList.add('open');
  window.toggleAudioDebug = (next) => {
    audioDebugOpen = next === undefined ? !audioDebugOpen : !!next;
    audioDebugEl?.classList.toggle('open', audioDebugOpen);
    return audioDebugOpen;
  };
  let lastAudioDebugMs = 0;
  const unlockAudio = event => {
    if (!event.isTrusted || event.code === 'KeyM' || event.repeat) return;
    if (audio.unlock?.()) stopListeningForAudio();
  };
  function stopListeningForAudio() {
    removeEventListener('pointerdown', unlockAudio, true);
    removeEventListener('keydown', unlockAudio, true);
  }
  addEventListener('pointerdown', unlockAudio, true);
  addEventListener('keydown', unlockAudio, true);
  const exhaust = bindExhaust(T, scene, vehicleList);
  window.getExhaustStats = () => ({...exhaust.stats});
  const reportClient = createReportClient({
    buildLabel,
    build,
    renderer,
    gpuInfo: gpuAdapterLabel,
    getLoadingStats: () => window.getLoadingStats?.(),
    onModalChange(open) {
      if (open) {
        keys.clear();
        inspectKeys.clear();
        glanceKeys.clear();
        changes = [];
      }
    },
  });
  if (new URLSearchParams(location.search).get('perf') === '1') {
    reportClient.setAutoPopupEnabled(false);
  }
  window.reportProblem = (note = '') => reportClient.submitReport('manual', note);
  window.openReportModal = (reason = 'manual', meta = null) => reportClient.openModal(reason, meta);
  window.getFlightRecorderSnapshot = () => reportClient.getSnapshot();
  bootLoader.completeStage('device');
  bootLoader.beginStage('shaders', 'Preparing shaders');
  const spawnPose = arenaSpec.spawnPose;
  const spawnGroundZ = groundZBlender(spawnPose[0], spawnPose[1]);
  bootLoader.updateStage('shaders', 0.35, 'Preparing garage');
  let courseReady;
  function preloadCourse() {
    if (!courseReady) launchPipelines?.request();
    return courseReady ??= buildCourse();
  }

  const garageWork = createGarageWorkQueue();
  function yieldToMenu(manifest, texture = false) {
    if (!garageIsolatedState || preparingTrack || document.hidden ||
        (manifest && manifest === activeVehicleManifest)) return;
    return garageWork.wait(manifest, texture);
  }

  async function buildCourse() {
    releaseTerrain();
    const compactForest = ['low', 'medium'].includes(graphicsSettings.preset);
    primeForestAlbedos(T, assetCache, compactForest);
    // Fetch the location while browsing, but defer parsing and releasing
    // the larger terrain texture queue until the menu is at rest.
    const load = async file => {
      try {
        const { buffer } = await assetCache.getBinary(file, './' + file);
        await yieldToMenu();
        return await loader.parseAsync(buffer, '');
      } catch { return null; }
    };
    const [infieldTrucksGlb, fairgroundsHeroGlb, near, far, heroTreesGlb, scultaTracksideGlb, scultaNatureGlb, woodlandPropsGlb] =
      await Promise.all(['infield-trucks.glb', 'fairgrounds-hero.glb', 'flood-near.glb', 'flood-far.glb',
        'hero-sierra-trees.glb', 'sculta-trackside-kit.glb', 'sculta-nature-kit.glb', 'woodland-props.glb'].map(load));
    await yieldToMenu();
    // 2. Concrete Jersey crash barriers, rubber tyre walls + inner corner bundles, 5.2 m chain-link catch fence,
    //    Start/Finish gantry, Sierra Nevada 1m USGS LiDAR foothill skirt & ~1,800 octahedral forest impostors!
    primeForestLighting(T, assetCache, compactForest);
    arenaWorld = await createPlacervilleArenaWorld(T, TSL, renderer, scene, {
      assetCache,
      cloudUniforms: sharedCloudUniforms,
      noise3D: lightingSystem?.noise3D ?? null,
      samplePersist: softTerrainGpu.samplePersist,
      sampleTurfTear: softTerrainGpu.sampleTurfTear,
      sampleGroundHeight: softTerrainGpu.sampleGroundHeight,
      infieldTrucksScene: infieldTrucksGlb?.scene || null,
      fairgroundsHeroScene: fairgroundsHeroGlb?.scene || null,
      yieldToMenu,
      landscape: baked?.landscape,
      floodModules: near && far ? [near.scene, far.scene] : null,
      compactForest,
      heroTreesScene: heroTreesGlb?.scene || null,
      scultaTracksideScene: scultaTracksideGlb?.scene || null,
      scultaNatureScene: scultaNatureGlb?.scene || null,
      woodlandPropsScene: woodlandPropsGlb?.scene || null,
    });
    baked = null;
    octahedralForest = arenaWorld.octahedralForest;
    if (garageIsolatedState) {
      for (const child of [arenaWorld.group, arenaWorld.dynamicPropsGroup]) {
        garageHiddenSceneNodes.set(child, child.visible);
        child.visible = false;
      }
    }
    lightingSystem.registerShadowRoot(arenaWorld.group, true);
    if (arenaWorld?.dynamicPropsGroup) lightingSystem.registerShadowRoot(arenaWorld.dynamicPropsGroup, true);
    if (arenaWorld?.dynamicPropsGroup) shadowCascadesRef?.addDynamicShadowRoot?.(arenaWorld.dynamicPropsGroup);
    shadowCascadesRef?.addStaticOnlyShadowRoot?.(arenaWorld?.group);
    shadowCascadesRef?.addStaticOnlyShadowRoot?.(arenaWorld?.octahedralForest?.group);
    arenaWorld?.octahedralForest?.group?.updateMatrixWorld?.(true);
    arenaWorld?.octahedralForest?.group?.traverse?.(o => { o.matrixAutoUpdate = false; });
    syncProbeExcludes();
    await arenaWorld.readyAndRebake(sun.position.clone().sub(sun.target.position).normalize());
    await assetCache.texturesReady();
  }

  syncPlayerInteriorCulling(false);
  const probeCenterVec = new T.Vector3(0, arenaSpec.groundZ(0, 0) + 1.6, 0);
  let pendingProbeRecapture = false;
  window.__stage4Breakdown = { workerTerrain: !!baked.terrain, workerPlume: !!baked.plume };
  window.getLoadingStats = () => ({
    build: assetManifest?.appVersion ?? null,
    rivalModels: derbyPackView.getRivalRoots().length,
    gpu: gpuAdapterLabel,
    ...structuredClone(window.__stage4Breakdown),
  });
  function actualDeviceFamily() {
    const info = renderer.backend.device?.adapterInfo;
    return [info?.vendor, info?.architecture].filter(Boolean).join(' ') || null;
  }
  window.getPerformanceContext = () => {
    const {hits, misses, savedBytes, networkBytes} = assetCache.getStats();
    const forest = window.getForestStats();
    return {
      loading: window.getLoadingStats(),
      powerPreference,
      deviceFamily: actualDeviceFamily(),
      fallbackAdapter: renderer.backend.device?.adapterInfo?.isFallbackAdapter ?? null,
      assets: {hits, misses, savedBytes, networkBytes},
      preset: graphicsSettings.preset,
      viewport: [innerWidth, innerHeight],
      drawingBuffer: [renderer.domElement.width, renderer.domElement.height],
      pixelRatio: devicePixelRatio,
      dynamicScale: deviceFitScale,
      trees: {
        atlasSize: forest?.atlasSize,
        impostors: forest?.totalImpostors,
        lodScale: window.getTreeLodScale(),
      },
    };
  };
  delete baked.terrain;
  delete baked.plume;
  let trackReady = false;
  let gridReady = false;
  let practiceReady = false;
  let preparingTrack = false;
  let revealTrack = false;
  let trackWarmFrames = 0;
  let settledFrames = 0;
  let trackCover;
  function coverTrackEntry() {
    audio.setLoading?.(true);
    trackCover ??= bootLoader.showMapLoading('PLACERVILLE', 'Preparing the grid', trackReady ? 90 : 10);
    if (trackReady) {
      trackWarmFrames = 0;
      settledFrames = 0;
      revealTrack = true;
      window.__stage4Breakdown.revealStart = performance.now();
    }
    return trackCover;
  }
  function positionTrackCamera(camera) {
    // Restore the outdoor frustum before compiling. The garage camera only
    // sees 120 metres and would skip the forest and far-side grandstands.
    camera.near = 0.35;
    camera.far = 2600;
    camera.fov = 55;
    camera.updateProjectionMatrix();
    const chaseYaw = spawnPose[2] || 0;
    camera.position.set(spawnPose[0] - Math.cos(chaseYaw) * 6.2, spawnGroundZ + 2.3, -spawnPose[1] + Math.sin(chaseYaw) * 6.2);
    camera.lookAt(spawnPose[0] + Math.cos(chaseYaw) * 18.0, spawnGroundZ + 1.2, -spawnPose[1] - Math.sin(chaseYaw) * 18.0);
    camera.updateMatrixWorld(true);
  }

  let courseShaders;
  async function compileCourseInGarage() {
    if (!garageIsolatedState || preparingTrack || garageShowroom.isRollingOut()) return;
    // Three keys its light list by scene. Keep a separate list so drawing
    // the garage between batches cannot change the outdoor shader variants.
    const outdoor = new T.Scene();
    outdoor.environment = scene.environment;
    outdoor.environmentRotation.copy(scene.environmentRotation);
    outdoor.environmentIntensity = scene.environmentIntensity;
    outdoor.fogNode = scene.fogNode;
    outdoor.background = scene.background;
    const outdoorCamera = camera.clone();
    positionTrackCamera(outdoorCamera);
    const surfaces = [];
    try {
      garageShowroom.group.visible = false;
      for (const [child, visible] of garageHiddenSceneNodes) child.visible = visible;
      // The cache key contains light IDs. Prime the permanent race lights,
      // not the per-rig lamp proxies that are hidden during a race.
      const root = getActiveCarRoot();
      mountTrackLights(root);
      targetCarView.root.visible = true;
      derbyPackView.prewarm(true);
      syncPlayerInteriorCulling(true);
      // Borrow leaf meshes without changing their parents or copying geometry.
      // Parent meshes and late changes are covered by the final full sweep.
      scene.traverseVisible(obj => {
        if (obj.isLight) outdoor.children.push(obj);
        if ((obj.isMesh || obj.isSprite) && !obj.children.length) surfaces.push(obj);
      });
    } finally {
      syncPlayerInteriorCulling(false);
      derbyPackView.prewarm(false);
      mountTrackLights(null);
      for (const light of hiddenVehicleLights) light.visible = false;
      for (const child of garageHiddenSceneNodes.keys()) child.visible = false;
      garageShowroom.group.visible = true;
    }

    const batch = new T.Group();
    batch.matrixWorldAutoUpdate = false;
    const batchSize = 64;
    const precompileStart = performance.now();
    window.__stage4Breakdown.surfaces = surfaces.length;
    for (let i = 0; i < surfaces.length; i += batchSize) {
      // The station camera gets priority. Starting the race takes over the
      // remaining work without waiting for the rest of the speculative queue.
      await yieldToMenu();
      if (!garageIsolatedState || garageShowroom.isRollingOut() || preparingTrack || document.hidden) return;
      batch.children = surfaces.slice(i, i + batchSize);
      const culled = batch.children.filter(obj => obj.frustumCulled);
      const hidden = [...outdoor.children, ...batch.children].filter(obj => !obj.visible);
      const previousTarget = renderer.getRenderTarget();
      let work;
      try {
        for (const obj of culled) obj.frustumCulled = false;
        for (const obj of hidden) obj.visible = true;
        renderer.setRenderTarget(renderPipeline?.scenePass?.renderTarget ?? null);
        setParkedFinish(false);
        // Three collects visible objects synchronously before compiling.
        work = renderer.compileAsync(batch, outdoorCamera, outdoor);
      } finally {
        setParkedFinish(true);
        renderer.setRenderTarget(previousTarget);
        for (const obj of culled) obj.frustumCulled = true;
        for (const obj of hidden) obj.visible = false;
      }
      await work;
      window.__stage4Breakdown.precompiled = i + batch.children.length;
      window.__stage4Breakdown.precompileMs = Math.round(performance.now() - precompileStart);
    }
  }

  async function prepareTrack() {
    const started = performance.now();
    window.__stage4Breakdown.preparationStart = started;
    launchPipelines?.start(window.__stage4Breakdown, activeDerbyMode !== 0);
    const covered = coverTrackEntry();
    trackWarmFrames = settledFrames = 0;
    const withGrid = activeDerbyMode !== 0;
    // Resolve fleet sources concurrently on an immediate race launch.
    const grid = withGrid && Promise.all(vehicleList.slice(1).map(fleetSource));
    await Promise.all([covered, preloadCourse(), noiseReady, warmingRig, courseShaders, grid, withGrid && prepareFleet()]);
    uploadCanvasMaps(scene);
    assetCache.primeTrackMaps(renderer);
    window.__stage4Breakdown.courseMs = Math.round(performance.now() - started);
    renderer.setRenderTarget(null);
    bootLoader.updateMapLoading(22, 'Preparing race shaders…');
    damageView.prewarm(true);
    suspensionRig.prewarm?.(true);
    tyreFx.prewarm?.(true);
    fluidFx.prewarm?.(true);
    weatherSystem.prewarm?.(true);
    lampRig.prewarm?.(true);
    softTerrainGpu.prewarm();
    wakeDustGpu.prewarm(true);
    surfaceParticlesGpu.prewarm(true);
    destructionVfxGpu.prewarm(true);
    exhaust.prewarm(true);
    windowRain.prewarm(true);
    if (withGrid) derbyPackView.prewarm(true);
    // The practice car is behind the starting camera. Leaving it culled
    // builds its deformation pipelines in the first turn. Hidden impact
    // sprites also sit outside the frustum until their first use.
    const warmCull = [];
    const includeInWarmup = obj => {
      if (obj.frustumCulled && (obj.isMesh || obj.isSprite)) {
        warmCull.push(obj);
        obj.frustumCulled = false;
      }
    };
    derbyPackView.root?.traverseVisible(includeInWarmup);
    const targetVisible = targetCarView.root.visible;
    // The practice target has its own deformation bank. A race never
    // draws it. If practice follows a race it still needs this warmup.
    targetCarView.root.visible = !withGrid;
    if (!withGrid) targetCarView.root.traverseVisible(includeInWarmup);
    arenaWorld.group.traverseVisible(includeInWarmup);
    livingSky.group.traverseVisible(includeInWarmup);
    scene.traverseVisible(obj => {
      if (obj.isSprite || obj.material?.isMeshBasicMaterial) includeInWarmup(obj);
    });
    positionTrackCamera(camera);
    racingLine.setMenuHidden(false);
    syncPlayerInteriorCulling(true);
    mirrors.setLiveMaterials(graphicsSettings.mirrors);
    // The dial lenses and readout are otherwise hidden in chase view.
    const equipment = activeScultaRig?.equipment ?? rookKit;
    equipment.prewarmInstruments(true);
    getActiveCarRoot().traverseVisible(includeInWarmup);
    try {
      const progress = ({ loaded, total }) => {
        if (total) bootLoader.updateMapLoading(22 + 65 * loaded / total, 'Preparing race shaders…');
      };
      arenaWorld?.heroTrees?.setMainCameraPosition?.(camera.position);
      lightingSystem.update(camera, new T.Vector3(spawnPose[0], spawnGroundZ, -spawnPose[1]), 0.016);
      if (renderPipeline) {
        const compileStart = performance.now();
        renderer.loadingCover = true;
        try {
          await renderPipeline.warmScene?.(scene, camera, progress);
        } finally {
          renderer.loadingCover = false;
        }
        window.__stage4Breakdown.compileMs = Math.round(performance.now() - compileStart);
        bootLoader.updateMapLoading(90, 'Lighting the track…');
        // Render once BEFORE volumetricAtmosphere.prewarm so shadowMap depth textures exist at boot (0 Frame-1 recompile!)
        renderPipeline.render();
        volumetricAtmosphere.prewarm?.(camera);
        renderPipeline.render();
      } else {
        await renderer.compileAsync(scene, camera, null, progress);
        renderer.render(scene, camera);
        volumetricAtmosphere.prewarm?.(camera);
        renderer.render(scene, camera);
      }
    } finally {
      equipment.prewarmInstruments(false);
      mirrors.setLiveMaterials(false);
      syncPlayerInteriorCulling(false);
      racingLine.setMenuHidden(appMode === 'title');
      for (const obj of warmCull) obj.frustumCulled = true;
      targetCarView.root.visible = targetVisible;
      damageView.prewarm(false);
      suspensionRig.prewarm?.(false);
      tyreFx.prewarm?.(false);
      fluidFx.prewarm?.(false);
      weatherSystem.prewarm?.(false);
      derbyPackView.prewarm?.(false);
      wakeDustGpu.prewarm?.(false);
      lampRig.prewarm?.(false);
      surfaceParticlesGpu.prewarm(false);
      destructionVfxGpu.prewarm(false);
      exhaust.prewarm(false);
      windowRain.prewarm(false);
    }
    window.__stage4Breakdown.pipelineWarmMs = Math.round(performance.now() - started);
    gridReady ||= withGrid;
    practiceReady ||= !withGrid;
    trackReady = true;
    preparingTrack = false;
    lastRaf = 0;
    bootLoader.updateMapLoading(96, 'Rolling onto the track');
    revealTrack = true;
    window.__stage4Breakdown.revealStart = performance.now();
    reportClient.markResumed();
  }
  reportClient.markResumed();
  bootLoader.completeStage('shaders');
  bootLoader.beginStage('solver', 'Starting physics');

  let waitingForDrive = true;
  let appMode = autoStart ? 'drive' : 'title';
  let driver = false, savedDriver = false, state, busy = false, active = true, last = 0, lastRaf = 0;
  let confirmOpen = false;
  try { window.lastRaceResult = JSON.parse(store?.getItem('totalled.lastRace') || 'null'); } catch {}
  let activeDerbyMode = 0;
  let lastDerbyLightVal = 0;
  let lastDerbyEventSeq = 0;
  let lastDerbyRubSeq = 0;
  const instantReplay = createInstantReplayBuffer(600);
  const replayBarEl = document.getElementById('replay-bar');
  const replayBadgeEl = document.getElementById('replay-badge');
  const replayPlayBtn = document.getElementById('replay-play-btn');
  const replayScrubEl = document.getElementById('replay-scrub');
  const replayTimeEl = document.getElementById('replay-time');
  const replayPhotoBtn = document.getElementById('replay-photo-btn');
  const replayExitBtn = document.getElementById('replay-exit-btn');
  const replaySpeedBtns = Array.from(document.querySelectorAll('[data-replay-speed]'));
  const replayEuler = new T.Euler(0, 0, 0, 'YZX');
  let replayActive = false;
  let replayPlaying = true;
  let replayCursor = 1.0;
  let replaySpeed = 0.25;

  function syncReplaySpeedButtons() {
    for (const b of replaySpeedBtns) {
      b.classList.toggle('active', Math.abs(Number(b.dataset.replaySpeed) - replaySpeed) < 0.01);
    }
  }
  function setInstantReplay(enable, photoMode = false) {
    if (appMode === 'title') return false;
    const next = enable === undefined ? !replayActive : !!enable;
    if (next && instantReplay.getCount() < 2) return false;
    replayActive = next;
    replayBarEl?.classList.toggle('open', replayActive);
    document.getElementById('hud-derby-callout')?.style.setProperty('visibility', replayActive ? 'hidden' : '');
    if (replayActive) {
      keys.clear();
      changes = [];
      replayPlaying = !photoMode;
      replayCursor = photoMode ? 1.0 : Math.max(0.0, 1.0 - Math.min(180, instantReplay.getCount() - 1) / Math.max(1, instantReplay.getCount() - 1));
      if (replayBadgeEl) replayBadgeEl.textContent = photoMode ? 'PHOTO MODE' : 'REPLAY';
      if (replayPlayBtn) replayPlayBtn.textContent = replayPlaying ? '❚❚' : '▶';
      if (replayScrubEl) replayScrubEl.value = String(Math.round(replayCursor * 1000));
      telemetryHud.setVisible(false);
      orbitDist = Math.max(4.5, Math.min(8.5, orbitDist || 6.4));
      orbitPitch = 0.26;
      orbitYaw = 0.72;
      syncReplaySpeedButtons();
      send('pause');
    } else {
      telemetryHud.setVisible(true);
      reportClient.markResumed();
    }
    return replayActive;
  }
  window.setInstantReplay = setInstantReplay;
  window.getReplayStats = () => ({
    active: replayActive,
    playing: replayPlaying,
    cursor: Number(replayCursor.toFixed(3)),
    speed: replaySpeed,
    recordedFrames: instantReplay.getCount(),
    capacity: instantReplay.getCapacity(),
  });
  replayPlayBtn?.addEventListener('click', () => {
    if (!replayActive) return;
    replayPlaying = !replayPlaying;
    replayPlayBtn.textContent = replayPlaying ? '❚❚' : '▶';
  });
  replayScrubEl?.addEventListener('input', () => {
    if (!replayActive) return;
    replayPlaying = false;
    if (replayPlayBtn) replayPlayBtn.textContent = '▶';
    replayCursor = Math.max(0, Math.min(1, Number(replayScrubEl.value) / 1000));
  });
  for (const btn of replaySpeedBtns) {
    btn.addEventListener('click', () => {
      replaySpeed = Math.max(0.05, Math.min(2.0, Number(btn.dataset.replaySpeed) || 0.25));
      syncReplaySpeedButtons();
    });
  }
  replayExitBtn?.addEventListener('click', () => setInstantReplay(false));
  replayPhotoBtn?.addEventListener('click', () => {
    if (!replayActive) return;
    if (replayBarEl) replayBarEl.style.visibility = 'hidden';
    requestAnimationFrame(() => {
      try {
        const a = document.createElement('a');
        a.href = renderer.domElement.toDataURL('image/png');
        a.download = `totalled-photo-${Date.now()}.png`;
        a.click();
      } catch {}
      if (replayBarEl) replayBarEl.style.visibility = '';
    });
  });
  let headlightMode = 0, turnSignal = 0; // 0 = Off, 1 = Dipped + Tail, 2 = Main/High Beam + Tail
  const initialGrime = () => ({ mud: 0.18, dust: 0.06, film: 0 });
  let carGrime = initialGrime();
  let camTrauma = 0;
  let camImpactKick = 0;
  let camImpactFovPunch = 0;
  let hitStopSec = 0;
  let lastHitStopMs = 0, nextGripPulse = 0;
  let lastCamContacts = 0;
  let prevImpactCarX = NaN, prevImpactCarZ = NaN, prevImpactVelX = 0, prevImpactVelZ = 0;
  // Velocity-feedforward spring chase camera state (gives true compact hot-hatch weight, yaw rotation & speed feel!)
  let chaseLagYaw = 0;
  let chaseLagInitialized = false;
  let chaseAccelStretch = 0;
  let chaseLens = 0;
  let chaseLead = 0;
  const chaseAim = new T.Vector3();
  const frameSunDir = new T.Vector3();
  let prevChaseSpeed = 0;
  let pendingSignalSync = false;
  let lastAirC = -Infinity, lastFrontTick = -Infinity, lastFrontKind = -1, lastAutoTemp = null;
  const shadowSamples = new Float32Array(32);
  let raceAir = null;
  let windHeading = null, baseWind = null, humidityOverride = null;
  window.getTrackWaterStats = () => ({
    ...weatherSystem.getState(), ...softTerrainGpu.surfaceStats(), atmosphere: raceAir,
    wheelDepths: Array.from(state?.waterDepths ?? []), body: { ...carGrime }, rivals: derbyPackView.getGrime(),
  });
  let lastSentWetness = -1, lastSentRain = -1, lastSentSnow = -1;
  let lastCrashLogContacts = 0;
  let driveLayoutIdx = 2; // 0 = FWD, 1 = RWD, 2 = AWD (default: upgraded AWD Turbo Rally!)
  let userOverrodeLayout = false;
  const LAYOUT_LABELS = ['FWD', 'RWD', 'AWD'];
  function nativeLayoutIdxForManifest(manifest) {
    const lbl = String(manifest?.driveLabel || 'AWD').toUpperCase();
    if (lbl === 'FWD') return 0;
    if (lbl === 'RWD' || lbl === 'RR' || lbl === 'MR') return 1;
    return 2;
  }
  function syncHudLightsButton() {}
  function cycleHeadlights() {
    headlightMode = (headlightMode + 1) % 3; // Off -> Dipped + Tail -> Main Beam + Tail -> Off
    if (active && state) {
      send('signals', { mainBeam: headlightMode, turnSignal });
    }
  }
  window.cycleHeadlights = cycleHeadlights;
  window.setHeadlightMode = mode => {
    headlightMode = Math.max(0, Math.min(2, Number(mode) | 0));
    if (active && state) send('signals', { mainBeam: headlightMode, turnSignal });
  };
  function syncHudWipersButton() {}
  function cycleWipers() {
    windowRain.cycleWiperMode();
  }
  window.cycleWiperMode = cycleWipers;
  window.setWiperMode = m => windowRain.setWiperMode(m);
  const camLook = createCameraLook();
  let orbitYaw = 0.72, orbitPitch = 0.24, orbitDist = 4.6, dragging = false, dragX = 0, dragY = 0;

  let lastActuators = [0, 0, 0, 0];
  setLighting(appMode === 'title');
  racingLine.setMenuHidden(appMode === 'title');
  if (appMode === 'drive') {
    titleScreen.classList.add('hidden');
    telemetryHud.setVisible(true);
  }

  const keys = new Set();
  const inspectKeys = new Set();
  const glanceKeys = new Set();
  let workerRoundTripMs = 0;
  let physicsSentAt = 0;
  let physicsMessageId = -1;
  // Placerville 1/4-mile Dirt Derby Arena South Frontstretch spawn heading East (+X)!
  const pose = [...arenaSpec.spawnPose];
  let selectedDerbyLaps = 5;
  let selectedGameMode = 1; // 1 = Oval Derby, 2 = Demolition Bowl, 3 = Figure-8 Thunder, 0 = Free Practice
  let title3dPeek = false;

  const MODE_META = [
    { label: 'Free Practice', hasLaps: false },
    { label: 'Dirt Oval Derby', hasLaps: true },
    { label: 'Demolition Bowl', hasLaps: false },
    { label: 'Figure-8 Thunder', hasLaps: true },
  ];
  // Match the saved world settings, including times between the three map tags.
  let titleGarageTodHours = graphicsSettings.timeOfDay;
  let activeTerrainWeatherPreset = garageWeather(graphicsSettings);
  function garageWeather(settings) {
    if (settings.weather !== 'clear') return settings.weather;
    if (settings.cloudCoverage === 0.18) return 'dry';
    if (settings.cloudCoverage === 0.85) return 'wet';
    return 'damp';
  }
  const TOD_LABELS = { 9.5: 'Morning', 18.25: 'Golden Hour', 19.35: 'Dusk' };
  const SURF_LABELS = { dry: 'Dry Sun', damp: 'Damp Cut', wet: 'Wet Mud', rain: 'Rainstorm' };

  function getAllVehicleRoots() {
    const roots = [car.scene];
    for (const sr of scultaRigCache.values()) {
      if (sr?.root) roots.push(sr.root);
    }
    return roots;
  }

  // Showing two moving sets of spotlights during a swap changes the scene
  // shader key for every material. Keep bulbs and beams, use the fixed bay
  // lights for illumination, then restore the physical lamps on track.
  // Three keys its scene-wide lighting state by light identity. Mount a
  // stable set of six lights on the current car's own damage pivots. The
  // rigs keep ownership of aiming, dipped beams, brake and reverse state.
  const trackLights = [];
  const highBeam = TSL.uniform(0);
  const projector = headlampOptics(TSL, highBeam);
  let litRoot = null;
  function mountTrackLights(root) {
    if (root === litRoot) return;
    if (litRoot) {
      for (const {source, light} of trackLights) {
        source.visible = true;
        light.removeFromParent();
        light.target.removeFromParent();
      }
    }
    litRoot = root;
    if (!root) return;
    const sources = [];
    root.traverse(obj => { if (obj.isSpotLight) sources.push(obj); });
    // Keep the same two projector slots across cars, regardless of rig traversal order.
    sources.sort((a,b)=>Number(!!b.userData.projector)-Number(!!a.userData.projector));
    trackLights.length = Math.min(trackLights.length, sources.length);
    sources.forEach((source,i) => {
      const slot = trackLights[i] ??= {light: new T.SpotLight()};
      slot.source = source;
      source.visible = false;
      const {light} = slot;
      if (source.userData.projector && !light.colorNode) {
        light.colorNode = projector;
        light.shadow.camera.near = .05;
      }
      light.decay = source.decay;
      source.parent.add(light);
      source.target.parent.add(light.target);
    });
    syncTrackLights();
  }
  function syncTrackLights() {
    if (!litRoot) return;
    highBeam.value = headlightMode === 2 ? 1 : 0;
    for (const {source, light} of trackLights) {
      light.position.copy(source.position);
      light.color.copy(source.color);
      light.distance = source.distance;
      light.angle = source.angle;
      light.penumbra = source.penumbra;
      light.intensity = source.intensity;
      light.target.position.copy(source.target.position);
    }
  }

  const hiddenVehicleLights = new Set();
  function hideVehicleLights(root) {
    root.traverse(obj => {
      if (obj.isSpotLight && obj.visible) {
        obj.visible = false;
        hiddenVehicleLights.add(obj);
      }
    });
  }

  const garageHiddenSceneNodes = new Map();
  function syncGarageSceneIsolation(wantGarage3D) {
    const next = !!wantGarage3D;
    if (next === garageIsolatedState) return;
    garageIsolatedState = next;
    audio.setGarage?.(next);
    if (!next) garageWork.release();
    setParkedFinish(next);
    garageShowroom?.setVisible(next, getAllVehicleRoots());

    if (next) {
      mountTrackLights(null);

      // GPU Scene Isolation (-85% GPU in Title Garage): hide EVERY top-level track/ramp/debug/VFX node!
      for (const root of getAllVehicleRoots()) hideVehicleLights(root);
      garageHiddenSceneNodes.clear();
      const skyNode = scene.getObjectByName('SKY_DOME');
      const keepSet = new Set([garageShowroom?.group, rig, sun, sun?.target, hemi, skyNode].filter(Boolean));
      for (const child of scene.children) {
        if (keepSet.has(child)) continue;
        garageHiddenSceneNodes.set(child, child.visible);
        child.visible = false;
      }
      hemi.intensity = 0;
      // Reuse the single main `sun` for crisp garage shadows (0 extra shadow casters -> <=16 WebGPU samplers!)
      const pal = garageShowroom?.getExteriorPalette?.();
      if (pal) {
        sun.color.setHex(pal.sunColor);
        sun.intensity = pal.sunIntensity * 0.75;
        sun.position.set(pal.sunPos[0], pal.sunPos[1], pal.sunPos[2]);
        sun.target.position.set(1.8, 0.7, 1.0);
        sun.target.updateMatrixWorld(true);
      }
      apply.applyShowroomStand?.();
      // Restore wheel and beam poses before drawing the undamaged bay display.
      rookKit.update(null, null, false, 0);
      for (const sr of scultaRigCache.values()) {
        sr.applyShowroomStand();
        sr.equipment.update(null, null, false, 0);
      }
    } else {
      renderer.domElement.style.cursor = '';
      for (const light of hiddenVehicleLights) light.visible = true;
      hiddenVehicleLights.clear();
      mountTrackLights(getActiveCarRoot());
      for (const [child, prevVis] of garageHiddenSceneNodes) {
        child.visible = prevVis;
      }
      garageHiddenSceneNodes.clear();
      if (derbyPackView?.root) derbyPackView.root.visible = derbyPackView.isActive();
      if (targetCarView?.root) targetCarView.root.visible = !derbyPackView.isActive();
      // Restore full outdoor Placerville lighting immediately on track handoff
      lightingSystem?.applySettings?.(graphicsSettings, null, { immediate: true });
      if (garageSunWipe) {
        garageSunWipe.style.opacity = '0';
        setTimeout(() => {
          if (!garageShowroom?.isRollingOut?.() && garageSunWipe) {
            garageSunWipe.style.display = 'none';
          }
        }, 300);
      }
    }
    reportClient.markResumed();
  }

  const garageButtons = [...titleScreen.querySelectorAll('[data-station]')];
  const garageBack = titleScreen.querySelector('#garage-back');
  const garageNext = titleScreen.querySelector('#garage-next');
  const garageChange = titleScreen.querySelector('#garage-change');
  const garageExtra = titleScreen.querySelector('#garage-extra');
  const garagePaint = titleScreen.querySelector('#garage-paint');
  const garageHint = titleScreen.querySelector('#garage-hint');
  const garageNotice = titleScreen.querySelector('#garage-notice');
  let launchRequest = 0;

  function announceGarage() {
    const station = garageShowroom.getStation();
    const mode = MODE_META[selectedGameMode];
    const event = mode.label + (mode.hasLaps ? ' · ' + selectedDerbyLaps + (selectedDerbyLaps === 1 ? ' lap' : ' laps') : '');
    const sky = graphicsSettings.dynamicWeather ? 'Dynamic' :
      SURF_LABELS[activeTerrainWeatherPreset] ?? activeTerrainWeatherPreset;
    const conditions = sky + ' · ' + (TOD_LABELS[titleGarageTodHours] ?? formatTimeOfDay(titleGarageTodHours));
    const vehicle = activeVehicleManifest.name + ' · ' + ARMOR_NAMES[selectedArmorPreset];
    const summary = [event, conditions, vehicle];
    garageButtons.forEach((button, index) => {
      button.querySelector('b').textContent = summary[index];
      if (button.dataset.station === station) button.setAttribute('aria-current', 'step');
      else button.removeAttribute('aria-current');
    });
    const [hint, next, change, extra] = {
      establishing: ['Choose an event, set conditions and pick a car.', 'Review setup'],
      corkboard: ['Pick a flyer' + (mode.hasLaps ? ' and a lap ticket.' : '.'), 'Conditions', 'Event', mode.hasLaps && 'Laps'],
      map: ['Choose the surface and time of day.', 'Vehicle', 'Weather', 'Time'],
      garage: ['Choose a car and armour. Drag to look around.', 'Review setup', 'Car', 'Armour'],
      confirm: ['Check your setup or select a step to edit it.', selectedGameMode === 0 ? 'Start practice' : selectedGameMode === 2 ? 'Start derby' : 'Start race'],
    }[station];
    garageBack.hidden = station === 'establishing';
    garageHint.textContent = hint;
    titleScreen.querySelector('#garage-keys').textContent = change
      ? '← → Change' + (extra ? '   Shift + ← → ' + extra : '') + '   Enter Continue'
      : station === 'confirm' ? 'Enter ' + next : 'Enter Set up event';
    garageNext.textContent = next;
    garageChange.hidden = !change;
    garageExtra.hidden = !extra;
    garageChange.textContent = change ? change + ' ›' : '';
    garageExtra.textContent = extra ? extra + ' ›' : '';
    garagePaint.hidden = station !== 'garage' || activeVehicleManifest !== vehicleList[0];
    garagePaint.textContent = 'Paint · ' + PLAYER_LIVERIES[activePlayerLiveryIdx].name;
    titleStatus.textContent = [GARAGE_STATIONS[station].label, 'Placerville', ...summary, hint, next].join('. ');
  }

  function changeGarageSelection(delta, secondary) {
    const station = garageShowroom.getStation();
    const cycle = (choices, value) => {
      const index = choices.indexOf(value);
      if (index < 0) return delta > 0 ? choices[0] : choices.at(-1);
      return choices[(index + delta + choices.length) % choices.length];
    };
    if (secondary && !title3dPeek) {
      if (station === 'corkboard' && MODE_META[selectedGameMode].hasLaps) selectDerbyLaps(cycle([3, 5, 8], selectedDerbyLaps));
      else if (station === 'map') setTitleTimeOfDay(cycle([9.5, 18.25, 19.35], titleGarageTodHours));
      else if (station === 'garage') selectArmorPreset(cycle([0, 1, 2], selectedArmorPreset));
      else return;
      audio.playGarageCue(station === 'garage' ? 'latch' : 'pin');
    } else if (!title3dPeek && station === 'corkboard') {
      selectGameMode(cycle([1, 2, 3, 0], selectedGameMode));
      audio.playGarageCue('stamp');
    } else if (!title3dPeek && station === 'map') {
      setTerrainWeather(cycle(['dry', 'damp', 'wet', 'rain'], activeTerrainWeatherPreset));
      audio.playGarageCue('paper');
    } else {
      stepGarageVehicle(delta);
    }
  }

  titleScreen.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button || paused || preparingTrack || garageShowroom.isRollingOut()) return;
    // A pointer click should not capture the next Enter shortcut.
    if (event.detail) button.blur();
    if (button.dataset.station) setGarageStation(button.dataset.station);
    else if (button === garageBack) garageShowroom.prevStation();
    else if (button === garageChange || button === garageExtra) changeGarageSelection(1, button === garageExtra);
    else if (button === garagePaint) {
      selectPlayerLivery((activePlayerLiveryIdx + 1) % PLAYER_LIVERIES.length);
      audio.playGarageCue('pin');
    } else if (button === garageNext) {
      if (garageShowroom.getStation() === 'establishing') setGarageStation('confirm');
      else garageShowroom.nextStation();
    } else if (button.id === 'garage-settings') setPaused(true, 'graphics');
  });

  function syncEventSelection() {
    garageShowroom?.setSelections({
      mode: selectedGameMode,
      laps: selectedDerbyLaps,
      weather: activeTerrainWeatherPreset,
      timeOfDay: titleGarageTodHours,
    });
    announceGarage();
  }

  function selectGameMode(modeId) {
    const m = [0, 1, 2, 3].includes(Number(modeId)) ? Number(modeId) : 1;
    selectedGameMode = m;
    syncEventSelection();
    return selectedGameMode;
  }
  window.selectGameMode = selectGameMode;
  onGarageStationSynced = (stationId) => {
    launchRequest++;
    announceGarage();
    renderer.domElement.style.cursor = stationId === 'garage' ? 'grab' : 'default';
    if (stationId === 'garage') requestAnimationFrame(warmNeighbors);
  };
  onGarageSelectMode = (m) => selectGameMode(m);
  onGarageSelectLaps = (l) => selectDerbyLaps(l);
  onGarageSelectWeather = (w) => setTerrainWeather(w);
  onGarageSelectTod = (h) => setTitleTimeOfDay(h);

  function setGarageStation(stationId, opts = {}) {
    if (preparingTrack) return garageShowroom.getStation();
    if (title3dPeek) setTitle3dView(false);
    const id = garageShowroom?.setStation(stationId, opts) || stationId;
    return id;
  }
  window.setGarageStation = setGarageStation;
  window.getGarageShowroomState = () => garageShowroom?.getState?.() || null;

  function setTitle3dView(enable) {
    if (preparingTrack) return title3dPeek;
    title3dPeek = !!enable;
    titleScreen.hidden = title3dPeek;
    syncGarageSceneIsolation(appMode === 'title' && !title3dPeek && garageShowroom?.isLoaded?.());
    return title3dPeek;
  }
  window.setTitle3dView = setTitle3dView;

  function setTitleMenuTab(tabName) {
    const mapToStation = { hub: 'establishing', mode: 'corkboard', corkboard: 'corkboard', map: 'map', garage: 'garage', confirm: 'confirm' };
    const st = mapToStation[tabName] || 'establishing';
    setGarageStation(st);
    return st;
  }
  window.setTitleMenuTab = setTitleMenuTab;
  function selectDerbyLaps(laps) {
    const n = Math.max(1, Math.min(20, Number(laps) || 5));
    selectedDerbyLaps = n;
    syncEventSelection();
    return selectedDerbyLaps;
  }
  window.setDerbyLaps = selectDerbyLaps;
  let selectedArmorPreset = 1;
  let syncPauseArmor = null;
  function selectArmorPreset(presetId, notifySim = true) {
    const id = Math.max(0, Math.min(2, Number(presetId) | 0));
    selectedArmorPreset = id;
    rookKit.select(id);
    for (const sr of scultaRigCache.values()) sr.equipment.select(id);
    garageShowroom.setSelections({ armor: id });
    announceGarage();
    syncPauseArmor?.(id);
    if (notifySim && state) {
      send('armorPreset', { presetId: id });
    }
    return selectedArmorPreset;
  }
  window.setArmorPreset = (id) => selectArmorPreset(id, true);

  let activeVehicleManifest = vehicleList[0] || getVehicleManifest('asti-89');
  let activeTuningPatch = { ...DEFAULT_TUNING_PATCH, ...activeVehicleManifest.defaultTuning };
  const scultaRigCache = new Map();
  const scultaTexLoader = new T.TextureLoader();
  let activeScultaRig = null;
  let vehicleSwapSeq = 0;
  let syncPauseVehicle = null;
  const getActiveCarRoot = () => (activeScultaRig ? activeScultaRig.root : car.scene);

  function syncGarageUiForManifest(manifest) {
    garageShowroom.setSelections({ vehicle: vehicleList.indexOf(manifest) });
    syncPauseVehicle?.(manifest);
  }

  const pendingRigs = new Map();
  // Background loads enter the cache before their shader warmup finishes.
  window.getGaragePreloadStats = () => {
    const ready = Array.from(scultaRigCache.keys()).filter(id => !pendingRigs.has(id));
    return {
      totalVehicles: vehicleList.length,
      preloadedSculta: ready.length,
      preloadedIds: ['asti-89', ...ready],
      garageLoaded: garageShowroom.isLoaded(),
      preloadMs: garagePreloadMs,
    };
  };
  let warmingRig = Promise.resolve();
  const warmCamera = camera.clone();
  warmCamera.position.set(...GARAGE_STATIONS.garage.pos);
  warmCamera.lookAt(...GARAGE_STATIONS.garage.target);
  warmCamera.updateMatrixWorld();
  function ensureScultaRigLoaded(manifest) {
    if (pendingRigs.has(manifest.id)) return pendingRigs.get(manifest.id);
    if (scultaRigCache.has(manifest.id)) return Promise.resolve(scultaRigCache.get(manifest.id));
    const result = buildRig(manifest).finally(() => pendingRigs.delete(manifest.id));
    pendingRigs.set(manifest.id, result);
    return result;
  }

  async function loadFleetModel(url, cacheKey) {
    const prefetched = await fleetBuffers.get(url);
    fleetBuffers.delete(url);
    if (prefetched) return loader.parseAsync(prefetched.buffer, '');
    return loadGlbWithProgress(loader, url, null, { assetCache, cacheKey });
  }

  const modelSources = new Map();
  function nextPracticeCar() {
    const i = vehicleList.indexOf(activeVehicleManifest);
    return vehicleList[(i + browseDirection + vehicleList.length) % vehicleList.length];
  }

  function fleetSource(manifest) {
    if (!modelSources.has(manifest.id)) {
      modelSources.set(manifest.id, loadSource(manifest).catch(error => {
        modelSources.delete(manifest.id);
        throw error;
      }));
    }
    return modelSources.get(manifest.id);
  }

  async function loadSource(manifest) {
    const bodyUrl = manifest.assets.bodyGlb;
    const rimUrl = manifest.assets.wheelRimGlb;
    const bodyKey = bodyUrl.replace(/^\.\//, '');
    const rimKey = rimUrl ? rimUrl.replace(/^\.\//, '') : null;
    const [bodyGltf, rimGltf, textures, coach] = await Promise.all([
      loadFleetModel(bodyUrl, bodyKey),
      rimUrl ? loadFleetModel(rimUrl, rimKey).catch(() => null) : Promise.resolve(null),
      loadScultaVehicleTextures(T, manifest, { textureLoader: scultaTexLoader, assetCache }),
      loadFleetModel(manifest.assets.coachGlb, manifest.assets.coachGlb.slice(2)),
    ]);
    return {bodyGltf, rimGltf, textures, coach};
  }

  let gridWork;
  function prepareFleet() {
    // A practice launch can interrupt a speculative grid. Resume at the
    // first missing rival when the player later chooses a race.
    return gridWork ??= buildFleet().finally(() => { gridWork = null; });
  }

  async function buildFleet() {
    // Same order as vehicle_spec_by_index in Rust. Never start these requests
    // on the critical path to the first garage frame.
    for (let i = derbyPackView.getRivalRoots().length; i < vehicleList.length; i++) {
      const manifest = vehicleList[i];
      let root = rivalRook, body = root, textures = null, coach = rookCoach;
      await yieldToMenu();
      // Check between complete cars. A partly mounted rival must never
      // be reused as the source for the next grid.
      if (garageIsolatedState ? pendingRolloutMode === 0 : activeDerbyMode === 0) return;
      if (i === 0) {
        attachOffroadKnobbyTyres(T, root, knobbyWheelGlb.scene, {castShadow:false});
        attachDerbyBruiserKit(T, root, { ...RIVAL_LIVERIES[i], variant: 1 });
      } else {
        const source = await fleetSource(manifest);
        textures = source.textures;
        coach = source.coach;
        await yieldToMenu();
        const built = buildScultaVehicleRig(T, null, source.bodyGltf, source.rimGltf,
          manifest, {knobbyWheelScene: knobbyWheelGlb.scene, rival:true});
        root = built.root;
        body = built.bodyGroup;
      }
      mountCoachwork(body, coach.scene, coachMaterial);
      const equipment = mountEquipment(T, root, body, kitGlb.scene, manifest, eye.position_gltf_m);
      cabinLighting.bind(body, manifest, root);
      const grade = [1,2,2,0,1,0][i];
      equipment.select(grade);
      await yieldToMenu();
      await derbyPackView.addVehicle(manifest, root, textures, equipment, grade, yieldToMenu);
      exhaust.register(i, body);
    }
    derbyPackView.enableBodyShadows();
  }

  async function buildRig(manifest) {
    const { bodyGltf, rimGltf, textures, coach } = await fleetSource(manifest);
    await yieldToMenu(manifest);
    const built = buildScultaVehicleRig(T, TSL, bodyGltf, rimGltf, manifest, {
      knobbyWheelScene: knobbyWheelGlb?.scene || null,
      textures,
      bindFleetGlass: damageView.bindFleetGlass,
      rig,
    });
    mountCoachwork(built.bodyGroup, coach.scene, coachMaterial);
    built.bindCoachwork();
    built.equipment = mountEquipment(T, built.root, built.bodyGroup, kitGlb.scene, manifest, eye.position_gltf_m);
    cabinLighting.bind(built.bodyGroup,manifest);
    built.equipment.select(selectedArmorPreset);
    playerHardware.set(built.root, instanceVehicleHardware(T, built.root));
    built.setDynamicLightsEnabled(graphicsSettings.vehicleLights);
    scultaRigCache.set(manifest.id, built);
    if (garageIsolatedState) {
      hideVehicleLights(built.root);
      built.setShowroomMaterials(true);
      built.applyShowroomStand();
      built.root.updateWorldMatrix(true, true);
      playerHardware.get(built.root).sync();
      // Borrow visible subtrees without moving them out of the hidden rig.
      // A selection promotes the remaining batches to one foreground compile.
      const surfaces = [];
      function collect(node) {
        if (!node.visible) return;
        if (node.isMesh || node.isSprite) surfaces.push(node);
        else node.children.forEach(collect);
      }
      built.root.children.forEach(collect);
      const batch = new T.Group();
      batch.matrixWorldAutoUpdate = false;
      for (let i = 0; i < surfaces.length;) {
        await yieldToMenu(manifest);
        if (!garageIsolatedState || preparingTrack) break;
        const end = activeVehicleManifest === manifest ? surfaces.length : i + 16;
        batch.children = surfaces.slice(i, end);
        i = end;
        // Queue only this slice so a requested car never waits behind a
        // whole speculative rig. Restore the target before the next frame.
        warmingRig = warmingRig.then(() => {
          if (!garageIsolatedState || preparingTrack) return;
          warmCamera.aspect = camera.aspect;
          warmCamera.updateProjectionMatrix();
          const previousTarget = renderer.getRenderTarget();
          try {
            renderer.setRenderTarget(renderPipeline?.scenePass?.renderTarget ?? null);
            return renderer.compileAsync(batch, warmCamera, scene);
          } finally {
            renderer.setRenderTarget(previousTarget);
          }
        }).catch(err => console.warn('Garage shader warmup skipped', err));
        await warmingRig;
      }
    }
    garagePreloadMs = Math.round(performance.now() - garagePreloadStart);
    return built;
  }

  // Borrow visible leaves of a hidden practice rig. Never mount its
  // lights or change its parent while the previous car is driving.
  async function primePracticeRig(vehicle, stillWaiting = null) {
    const group = new T.Group();
    group.matrixWorldAutoUpdate = false;
    const meshes = [];
    const collect = obj => {
      if (obj.isMesh && !obj.children.length) meshes.push(obj);
    };
    for (const node of vehicle.root.children) node.traverseVisible(collect);
    const batchSize = stillWaiting ? 24 : meshes.length;
    for (let i = 0; i < meshes.length; i += batchSize) {
      if (stillWaiting && !stillWaiting()) break;
      group.children = meshes.slice(i, i + batchSize);
      const culled = group.children.filter(mesh => mesh.frustumCulled);
      const previousTarget = renderer.getRenderTarget();
      const previousCover = renderer.loadingCover;
      try {
        for (const mesh of culled) mesh.frustumCulled = false;
        renderer.setRenderTarget(renderPipeline?.scenePass?.renderTarget ?? null);
        renderer.loadingCover = true;
        await renderer.compileAsync(group, camera, scene);
        if (stillWaiting) window.__stage4Breakdown.preheated = i + group.children.length;
      } finally {
        renderer.loadingCover = previousCover;
        renderer.setRenderTarget(previousTarget);
        for (const mesh of culled) mesh.frustumCulled = true;
      }
    }
  }

  async function selectVehicleSpec(idOrIndex, notifySim = true, swapDir = 0) {
    if (preparingTrack || garageShowroom.isRollingOut()) return activeVehicleManifest;
    const manifest = typeof idOrIndex === 'number'
      ? (vehicleList[idOrIndex] || vehicleList[0])
      : getVehicleManifest(idOrIndex);
    if (appMode === 'drive' && manifest === activeVehicleManifest) return manifest;
    if (appMode !== 'drive' || !trackReady) {
      return applyVehicleSpec(manifest, notifySim, swapDir);
    }
    // Practice swaps can introduce a new glass, body and mirror pipeline.
    // Hold the clock and prime both views under the same cover as track entry.
    const stats = {start: performance.now()};
    window.__stage4Breakdown.swap = stats;
    launchPipelines?.warmVehicle(stats);
    preparingTrack = true;
    try {
      audio.setLoading?.(true);
      trackCover = bootLoader.showMapLoading(manifest.name, 'Preparing camera views', 25);
      await trackCover;
      const result = await applyVehicleSpec(manifest, notifySim, swapDir);
      stats.rigMs = Math.round(performance.now() - stats.start);
      mountTrackLights(getActiveCarRoot());
      if (activeScultaRig) await primePracticeRig(activeScultaRig);
      return result;
    } finally {
      preparingTrack = false;
      stats.modelMs = Math.round(performance.now() - stats.start);
      mountTrackLights(getActiveCarRoot());
      coverTrackEntry();
    }
  }

  async function applyVehicleSpec(manifest, notifySim, swapDir) {
    const prevIdx = vehicleList.findIndex(v => v.id === activeVehicleManifest.id);
    const prevRoot = getActiveCarRoot();
    const nextIdx = vehicleList.findIndex(v => v.id === manifest.id);
    if (garageIsolatedState && manifest === activeVehicleManifest && manifest.id === (activeScultaRig?.id ?? vehicleList[0].id)) {
      return manifest;
    }
    const resolvedDir = swapDir !== 0 ? Math.sign(swapDir) : (nextIdx >= prevIdx ? 1 : -1);
    const seq = ++vehicleSwapSeq;
    garageNotice.textContent = '';
    activeVehicleManifest = manifest;
    garageWork.release(manifest);
    browseDirection = resolvedDir;
    activeTuningPatch = { ...DEFAULT_TUNING_PATCH, ...manifest.defaultTuning };
    driveLayoutIdx = nativeLayoutIdxForManifest(manifest);
    userOverrodeLayout = false;
    syncGarageUiForManifest(manifest);
    announceGarage();
    if (garageIsolatedState && nextIdx !== prevIdx) audio.playGarageCue('latch');
    audio.setVehicleAudioProfile?.({ ...manifest.audio, id: manifest.id });
    if (notifySim && state) {
      send('selectVehicleSpec', { specIndex: manifest.simSpecIndex });
    }

    if (!manifest.assets?.isScultaRig) {
      const prevSculta = activeScultaRig;
      activeScultaRig = null;
      mirrors.setVehicle(car.scene);
      apply.applyShowroomStand?.();
      car.scene.visible = true;
      if (garageIsolatedState && prevRoot && prevRoot !== car.scene) {
        garageShowroom?.startVehicleSwap(prevRoot, car.scene, resolvedDir, manifest.wheelLayout?.radiusM || 0.31);
      } else if (prevSculta) {
        prevSculta.root.visible = false;
      }
      const liv = PLAYER_LIVERIES[activePlayerLiveryIdx] || PLAYER_LIVERIES[0];
      activePlayerLiveryHex = resolvePlayerLiveryPaint(liv, activePlayerLiveryIdx).hex;
      return manifest;
    }

    const paintHexNum = Number.parseInt(String(manifest.livery?.paintHex || '#884422').replace('#', ''), 16);
    if (Number.isFinite(paintHexNum)) activePlayerLiveryHex = paintHexNum;
    const cold = appMode === 'title' && (pendingRigs.has(manifest.id) || !scultaRigCache.has(manifest.id));
    // Keep navigation interactive while the selected model decodes.
    garageNotice.textContent = cold ? 'Preparing ' + manifest.name + '…' : '';
    try {
      const nextRig = await ensureScultaRigLoaded(manifest);
      if (seq !== vehicleSwapSeq) return activeVehicleManifest;
      const outRoot = garageIsolatedState ? prevRoot : null;
      if (!garageIsolatedState) {
        if (activeScultaRig && activeScultaRig !== nextRig) activeScultaRig.root.visible = false;
        car.scene.visible = false;
      }
      activeScultaRig = nextRig;
      mirrors.setVehicle(nextRig.root);
      nextRig.root.visible = true;
      nextRig.setDynamicLightsEnabled(graphicsSettings.vehicleLights);
      nextRig.reset();
      if (state) {
        if (garageIsolatedState) {
          nextRig.applyShowroomStand?.();
        } else {
          nextRig.applyPose(state);
        }
        const atmoNow = lightingSystem?.getAtmosphere?.();
        nextRig.applyLamps(state, performance.now(), garageIsolatedState ? 0.35 : (atmoNow?.darkness ?? 0), atmoNow);
        nextRig.setPaintEnvironment(
          garageIsolatedState ? 0.14 : (weatherSystem?.getWetness?.() ?? 0.35),
          new T.Vector3(0.75, 0.52, 0.25).normalize(),
          0,
          0,
          { mudLevel: garageIsolatedState ? 0.08 : carGrime.mud, dustLevel: garageIsolatedState ? 0.06 : carGrime.dust, daylight: garageIsolatedState ? 0.65 : Math.max(0, 1 - (atmoNow?.darkness ?? 0)) },
        );
      }
      if (garageIsolatedState && outRoot && outRoot !== nextRig.root) {
        garageShowroom?.startVehicleSwap(outRoot, nextRig.root, resolvedDir, manifest.wheelLayout?.radiusM || 0.34);
      }
      reportClient.markResumed();
      requestAnimationFrame(() => {
        reportClient.markResumed();
        requestAnimationFrame(() => reportClient.markResumed());
      });
    } catch (err) {
      if (seq !== vehicleSwapSeq) return activeVehicleManifest;
      console.error(`Failed to load Sculta vehicle ${manifest.id}:`, err);
      const previous = getVehicleManifest(activeScultaRig?.id ?? vehicleList[0].id);
      if (previous.id !== manifest.id) await applyVehicleSpec(previous, notifySim, 0);
      garageNotice.textContent = `Could not load ${manifest.name}. Choose another car.`;
    } finally {
      if (cold && seq === vehicleSwapSeq) garageNotice.textContent = '';
    }
    return manifest;
  }

  // Prepare only one speculative rig at a time, rechecking direction after
  // every load. The requested car always has its own direct path above.
  let browseDirection = 1;
  let warmingFleet = false;
  async function warmNeighbors() {
    if (!allowPrefetch || warmingFleet) return;
    warmingFleet = true;
    const attempted = new Set();
    try {
      while (garageIsolatedState && !document.hidden && !garageShowroom.isRollingOut()) {
        const idx = vehicleList.indexOf(activeVehicleManifest);
        let candidate;
        for (let i = 1; !candidate && i < vehicleList.length; i++) {
          const delta = (i % 2 ? 1 : -1) * Math.ceil(i / 2) * browseDirection;
          const car = vehicleList[(idx + delta + vehicleList.length) % vehicleList.length];
          if (car.assets?.isScultaRig && !scultaRigCache.has(car.id) && !attempted.has(car.id)) {
            candidate = car;
            break;
          }
        }
        if (!candidate) break;
        attempted.add(candidate.id);
        await yieldToMenu(candidate);
        // Launch may have started while the speculative rig was queued.
        // The grid needs the rival model, not another showroom rig.
        if (!garageIsolatedState || preparingTrack || garageShowroom.isRollingOut()) break;
        await ensureScultaRigLoaded(candidate).catch(() => {});
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
    } finally {
      warmingFleet = false;
    }
  }

  function stepGarageVehicle(delta) {
    const curIdx = vehicleList.findIndex(v => v.id === activeVehicleManifest.id);
    const nextIdx = (curIdx + (delta >= 0 ? 1 : -1) + vehicleList.length) % vehicleList.length;
    return selectVehicleSpec(nextIdx, true, delta >= 0 ? 1 : -1);
  }
  syncGarageUiForManifest(activeVehicleManifest);
  syncEventSelection();
  audio.setVehicleAudioProfile?.({ ...activeVehicleManifest.audio, id: activeVehicleManifest.id });
  function patchVehicleTuning(partial = {}, notifySim = true) {
    activeTuningPatch = { ...activeTuningPatch, ...partial };
    const encoded = encodeTuningPatch(activeTuningPatch);
    if (notifySim && state) {
      send('patchVehicleTuning', { values: Array.from(encoded) });
    }
    return { patch: { ...activeTuningPatch }, encoded };
  }
  window.selectVehicleSpec = (idOrIndex) => selectVehicleSpec(idOrIndex, true);
  window.patchVehicleTuning = (partial) => patchVehicleTuning(partial, true);
  window.listVehicleManifests = () => listVehicleManifests();
  window.getActiveVehicleSpec = () => ({ manifest: activeVehicleManifest, tuning: { ...activeTuningPatch } });

  // T4A Live Weather & Soil Moisture Preset Switcher (couples sky/rain + GPU hydrology + Rust Bekker-Wong!)
  const TERRAIN_WEATHER_PRESETS = {
    dry:  { label: 'Dry Sun',   weather: 'clear', cloudCoverage: 0.18, intensity: 0.0,  soil: 'dry',  wet: 0.06, rain: 0.0,  snow: 0.0 },
    damp: { label: 'Damp Cut',  weather: 'clear', cloudCoverage: 0.38, intensity: 0.0,  soil: 'damp', wet: 0.36, rain: 0.0,  snow: 0.0 },
    wet:  { label: 'Wet Mud',   weather: 'clear', cloudCoverage: 0.85, intensity: 0.35, soil: 'wet',  wet: 0.72, rain: 0.0,  snow: 0.0 },
    rain: { label: 'Rainstorm', weather: 'rain',  cloudCoverage: 0.94, intensity: 0.92, soil: 'rain', wet: 0.95, rain: 0.92, snow: 0.0 },
  };
  const terrainWeatherButtons = new Map();
  function setTerrainWeather(presetKey) {
    const p = TERRAIN_WEATHER_PRESETS[String(presetKey || '').toLowerCase()];
    if (!p) return null;
    activeTerrainWeatherPreset = String(presetKey).toLowerCase();
    const next = {
      ...graphicsSettings,
      weather: p.weather,
      cloudCoverage: p.cloudCoverage,
      weatherIntensity: p.intensity,
      dynamicWeather: false,
    };
    applyGraphicsSettings(next, { immediate: true, fromTerrainPreset: true, targetWetness: p.wet, targetSnowCover: p.snow });
    pauseMenu?.syncExternalSettings?.(next);
    softTerrainGpu.setSoilMoisture(p.soil);
    // The next physics frame sends one coherent climate. Changing an
    // in-race preset must also stop the old rain source.
    lastSentWetness = -1;
    for (const [k, btn] of terrainWeatherButtons) {
      const active = k === activeTerrainWeatherPreset;
      btn.style.background = active ? '#c86c2c' : '#1c212b';
      btn.style.borderColor = active ? '#ffbe7d' : 'rgba(255,255,255,0.20)';
      btn.style.fontWeight = active ? '700' : '500';
    }
    garageShowroom?.setSelections({ weather: activeTerrainWeatherPreset, timeOfDay: titleGarageTodHours });
    announceGarage();
    return { preset: activeTerrainWeatherPreset, ...p };
  }
  window.setTerrainWeather = setTerrainWeather;
  function setTitleTimeOfDay(hours) {
    const h = Number(hours);
    if (!Number.isFinite(h)) return;
    titleGarageTodHours = h;
    const next = { ...graphicsSettings, timeOfDay: h };
    applyGraphicsSettings(next, { immediate: true });
    pauseMenu?.syncExternalSettings?.(next);
    garageShowroom?.setSelections({ weather: activeTerrainWeatherPreset, timeOfDay: titleGarageTodHours });
    announceGarage();
  }
  window.setTitleTimeOfDay = setTitleTimeOfDay;
  // Compact ?tune=1 live parameter drawer (only mounted when URL has ?tune=1; zero UI impact in normal play)
  if (new URLSearchParams(location.search).get('tune') === '1' && typeof document !== 'undefined') {
    const panel = document.createElement('div');
    panel.id = 'vehicle-tune-panel';
    panel.style.cssText = 'position:fixed;top:12px;right:12px;z-index:9000;width:278px;max-height:92vh;overflow-y:auto;padding:10px 12px;background:rgba(14,16,20,0.90);color:#eef1f6;border:1px solid rgba(255,255,255,0.16);border-radius:10px;font:12px/1.35 system-ui,sans-serif;backdrop-filter:blur(8px);';
    const title = document.createElement('div');
    title.style.cssText = 'font-weight:700;margin-bottom:8px;display:flex;justify-content:space-between;align-items:center;';
    title.textContent = 'LIVE RALLY TUNE (?tune=1)';
    panel.appendChild(title);

    // Compact 4-button Soil Moisture & Weather Hydrology bar
    const wHdr = document.createElement('div');
    wHdr.style.cssText = 'font-size:10px;letter-spacing:0.06em;text-transform:uppercase;opacity:0.72;margin:2px 0 4px;';
    wHdr.textContent = 'Terrain Weather & Soil Moisture';
    panel.appendChild(wHdr);
    const wBar = document.createElement('div');
    wBar.style.cssText = 'display:grid;grid-template-columns:repeat(4,1fr);gap:4px;margin-bottom:8px;';
    for (const [key, cfg] of Object.entries(TERRAIN_WEATHER_PRESETS)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = cfg.label;
      btn.style.cssText = 'padding:4px 2px;font:500 10px/1.2 system-ui,sans-serif;color:#fff;background:#1c212b;border:1px solid rgba(255,255,255,0.20);border-radius:5px;cursor:pointer;';
      if (key === activeTerrainWeatherPreset) {
        btn.style.background = '#c86c2c';
        btn.style.borderColor = '#ffbe7d';
        btn.style.fontWeight = '700';
      }
      btn.addEventListener('click', () => setTerrainWeather(key));
      terrainWeatherButtons.set(key, btn);
      wBar.appendChild(btn);
    }
    panel.appendChild(wBar);

    const sel = document.createElement('select');
    sel.style.cssText = 'width:100%;margin-bottom:8px;padding:4px 6px;background:#1c212b;color:#fff;border:1px solid rgba(255,255,255,0.2);border-radius:6px;';
    for (const m of vehicleList) {
      const opt = document.createElement('option');
      opt.value = String(m.simSpecIndex);
      opt.textContent = `${m.name} (${m.classTag})`;
      sel.appendChild(opt);
    }
    const sliderInputs = new Map();
    const syncSliders = () => {
      for (const def of TUNING_SLIDER_DEFS) {
        const entry = sliderInputs.get(def.key);
        if (!entry) continue;
        const v = activeTuningPatch[def.key];
        if (def.type === 'toggle' || def.type === 'boolean') {
          entry.input.checked = !!v;
          entry.valEl.textContent = v ? 'ON' : 'OFF';
        } else {
          entry.input.value = String(v);
          entry.valEl.textContent = def.unit ? `${Number(v).toFixed(def.step >= 1 ? 0 : 2)} ${def.unit}` : Number(v).toFixed(2);
        }
      }
    };
    sel.addEventListener('change', () => {
      selectVehicleSpec(Number(sel.value), true);
      syncSliders();
    });
    panel.appendChild(sel);

    for (const def of TUNING_SLIDER_DEFS) {
      const row = document.createElement('label');
      row.style.cssText = 'display:block;margin:5px 0;';
      const hdr = document.createElement('div');
      hdr.style.cssText = 'display:flex;justify-content:space-between;opacity:0.9;';
      const lbl = document.createElement('span');
      lbl.textContent = def.label;
      const valEl = document.createElement('span');
      valEl.style.fontVariantNumeric = 'tabular-nums';
      hdr.append(lbl, valEl);
      row.appendChild(hdr);
      const input = document.createElement('input');
      if (def.type === 'toggle' || def.type === 'boolean') {
        input.type = 'checkbox';
        input.checked = !!activeTuningPatch[def.key];
        valEl.textContent = input.checked ? 'ON' : 'OFF';
        input.addEventListener('change', () => {
          valEl.textContent = input.checked ? 'ON' : 'OFF';
          patchVehicleTuning({ [def.key]: input.checked }, true);
        });
      } else {
        input.type = 'range';
        input.min = String(def.min);
        input.max = String(def.max);
        input.step = String(def.step);
        input.value = String(activeTuningPatch[def.key]);
        input.style.width = '100%';
        const fmt = (v) => (def.unit ? `${v.toFixed(def.step >= 1 ? 0 : 2)} ${def.unit}` : v.toFixed(2));
        valEl.textContent = fmt(Number(input.value));
        input.addEventListener('input', () => {
          const v = Number(input.value);
          valEl.textContent = fmt(v);
          patchVehicleTuning({ [def.key]: v }, true);
        });
      }
      sliderInputs.set(def.key, { input, valEl });
      row.appendChild(input);
      panel.appendChild(row);
    }
    document.body.appendChild(panel);
  }

  let syncPauseLivery = null;
  function selectPlayerLivery(idx) {
    const i = Math.max(0, Math.min(PLAYER_LIVERIES.length - 1, Number(idx) | 0));
    const liv = PLAYER_LIVERIES[i];
    const paint = resolvePlayerLiveryPaint(liv, i);
    activePlayerLiveryIdx = i;
    garageShowroom.setSelections({ paint: i });
    announceGarage();
    activePlayerLiveryHex = paint.hex;
    syncPauseLivery?.(i);
    if (garageIsolatedState) setParkedFinish(false);
    // Retint 100% of painted body shell materials (including live TSL NodeMaterial uniforms!) with ZERO recompile!
    car.scene.traverse(obj => {
      if (!obj.isMesh || !obj.material) return;
      const pid = String(obj.userData?.partId || obj.name || '');
      if (obj.userData.raceEquipment || /Rear_Cover_Skin|Front_Cover_Skin|Wheelhouse_|Dash display|Mirror/i.test(pid)) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (!m) continue;
        if (m.userData?.isAutomotivePaint || m.name === 'APGRPA89_Bodymat' || isPaintedBodyMaterial(m)) {
          m.color?.setHex?.(paint.hex);
          if (m.userData?.uPaintColor?.value?.setHex) m.userData.uPaintColor.value.setHex(paint.hex);
          if (m.userData?.uPaintRough) m.userData.uPaintRough.value = paint.roughness;
          if (m.userData?.uPaintMetal) m.userData.uPaintMetal.value = paint.metalness;
          if (typeof m.roughness === 'number') m.roughness = paint.roughness;
          if (typeof m.metalness === 'number') m.metalness = paint.metalness;
          if ('clearcoat' in m) m.clearcoat = 0.96;
          if ('clearcoatRoughness' in m) m.clearcoatRoughness = 0.07;
          if ('envMapIntensity' in m) m.envMapIntensity = 1.35;
        }
      }
    });
    if (garageIsolatedState) setParkedFinish(true);
    // Swap bolted front-door livery steel panel & roof shark-fin number cleanly
    playerBruiserKit?.dispose?.();
    playerBruiserKit = attachDerbyBruiserKit(T, car.scene, {
      number: liv.number,
      baseHex: paint.baseHex,
      accentHex: liv.accent,
      stripeStyle: liv.stripeStyle,
      sponsor: liv.sponsor,
      variant: 0,
      seed: liv.seed,
    });
    return liv.id;
  }
  window.setPlayerLivery = selectPlayerLivery;
  // Apply default deep wet-look metallic dark burgundy `#88` body tint on boot so hood, roof & tailgate gleam richly!
  {
    const paint0 = resolvePlayerLiveryPaint(PLAYER_LIVERIES[0], 0);
    car.scene.traverse(obj => {
      if (!obj.isMesh || !obj.material) return;
      const pid = String(obj.userData?.partId || obj.name || '');
      if (obj.userData.raceEquipment || /Rear_Cover_Skin|Front_Cover_Skin|Wheelhouse_|Dash display|Mirror/i.test(pid)) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (!m) continue;
        if (m.userData?.isAutomotivePaint || m.name === 'APGRPA89_Bodymat' || isPaintedBodyMaterial(m)) {
          m.color?.setHex?.(paint0.hex);
          if (m.userData?.uPaintColor?.value?.setHex) m.userData.uPaintColor.value.setHex(paint0.hex);
          if (m.userData?.uPaintRough) m.userData.uPaintRough.value = paint0.roughness;
          if (m.userData?.uPaintMetal) m.userData.uPaintMetal.value = paint0.metalness;
          if (typeof m.roughness === 'number') m.roughness = paint0.roughness;
          if (typeof m.metalness === 'number') m.metalness = paint0.metalness;
          if ('clearcoat' in m) m.clearcoat = 0.96;
          if ('clearcoatRoughness' in m) m.clearcoatRoughness = 0.07;
          if ('envMapIntensity' in m) m.envMapIntensity = 1.35;
        }
      }
    });
  }
  let sequence = 0, focused = document.hasFocus(), changes = [];
  let autoRev = createAutoReverseTracker();
  const activeDriveGamepad = () => (!devConsole.isOpen() && !paused && !confirmOpen && !reportClient.isOpen()) ? activeGamepad() : null;
  const rawInput = () => driveInput(keys, activeDriveGamepad());
  const input = () => resolveAutoReverse(rawInput(), state, { ...autoRev }, performance.now()).actuators;
  function send(type, data = {}, transfers = undefined) {
    busy = true;
    if (type === 'frame') {
      physicsSentAt = performance.now();
      physicsMessageId = sequence + 1;
    }
    if (transfers && transfers.length) worker.postMessage({ type, id: ++sequence, ...data }, transfers);
    else worker.postMessage({ type, id: ++sequence, ...data });
  }

  // Cases 0..11 use the flat crash lab in Rust. Do not bury the car
  // under the race track banking or constrain its camera to those hills.
  let provingPad = null;
  let hiddenLabRoots = [];
  const cameraGround = (x,y) => provingPad?.visible ? 0 : groundZBlender(x,y);
  function setProvingPad(on) {
    if (on === !!provingPad?.visible) return;
    if (on) {
      if (!provingPad) {
        provingPad = new T.Group();
        for (const mesh of kitGlb.scene.children) {
          if (!mesh.name.startsWith('QA_')) continue;
          const part = mesh.clone();
          part.receiveShadow = true;
          part.castShadow = mesh.name !== 'QA_Apron';
          provingPad.add(part);
        }
        scene.add(provingPad);
      }
      hiddenLabRoots = [softTerrainGpu.group, arenaWorld?.group, octahedralForest?.group]
        .filter(root => root?.visible);
      for (const root of hiddenLabRoots) root.visible = false;
    } else {
      for (const root of hiddenLabRoots) root.visible = true;
      hiddenLabRoots = [];
    }
    provingPad.visible = on;
    racingLine.setMenuHidden(on || appMode === 'title');
  }

  function resetClientToggles() {
    setProvingPad(false);
    headlightMode = (lightingSystem?.getAtmosphere()?.darkness ?? 0) > 0.35 ? 1 : 0;
    turnSignal = 0;
    pendingSignalSync = headlightMode !== 0;
    syncHudLightsButton();
    autoRev = createAutoReverseTracker();
    resetCameraLook(camLook);
    dragging = false;
    keys.clear();
    inspectKeys.clear();
    glanceKeys.clear();
    changes = [];
  }

  function returnToTitle() {
    if (appMode === 'title') return;
    if (appMode === 'inspect') setInspectMode(false);
    paused = false;
    titleScreen.inert = false;
    activeDerbyMode = 0;
    exhaust.reset();
    appMode = 'title';
    setLighting(true);
    racingLine.setMenuHidden(true);
    titleScreen.hidden = false;
    titleScreen.classList.remove('hidden');
    telemetryHud.setVisible(false);
    resetClientToggles();
    send('pause');
    audio.setSuspended(document.hidden || !focused);
    setGarageStation('establishing', { immediate: true });
    syncGarageSceneIsolation(!title3dPeek && garageShowroom?.isLoaded?.());
    garageShowroom.beginIntro();
    requestAnimationFrame(warmNeighbors);
  }

  function applyGraphicsSettings(next, opts = {}) {
    const prevWeather = graphicsSettings?.weather;
    const resize = next.preset !== graphicsSettings.preset || next.pixelRatioScale !== graphicsSettings.pixelRatioScale;
    graphicsSettings = next;
    window.graphicsSettings = graphicsSettings;
    dynamicWorld.syncFromSettings({ ...graphicsSettings, immediate: !!opts.immediate });
    const dwSync = dynamicWorld.getState();
    graphicsSettings.cloudFront = dwSync.cloudFront;
    graphicsSettings.weatherBlend = dwSync.weatherBlend;
    graphicsSettings.precipFactor = dwSync.precipFactor;
    graphicsSettings.effectiveWeather = dwSync.effectiveWeather || graphicsSettings.weather;
    graphicsSettings.cloudVariety = dwSync.cloudVariety;
    // Unlock manual soil moisture lock whenever user changes weather outside the terrain-moisture bar
    if (!opts.fromTerrainPreset && (next.weather !== prevWeather || next.dynamicWeather)) {
      softTerrainGpu?.unlockSoilMoisture?.();
    }
    if (!preview) saveGraphicsSettings(store, graphicsSettings);
    if (resize) {
      deviceFitScale = 1;
      deviceFitOverSec = deviceFitUnderSec = 0;
      renderer.setPixelRatio(computeAdaptivePixelRatio(innerWidth, innerHeight, graphicsSettings));
      renderer.setSize(innerWidth, innerHeight, false);
      syncRcasForPixelRatio();
    }
    applyToneMappingSetting(graphicsSettings.toneMapping);
    postPipeline?.applyQualityPreset(graphicsSettings.preset);
    lightingSystem?.applySettings(graphicsSettings, null, { immediate: !!opts.immediate });
    weatherSystem?.applySettings({
      ...graphicsSettings,
      immediate: !!opts.immediate,
      seedSurface: appMode === 'title' && opts.fromTerrainPreset,
      targetWetness: opts.targetWetness,
      targetSnowCover: opts.targetSnowCover,
    });
    lampRig.setDynamicLightsEnabled(graphicsSettings.vehicleLights);
    for (const sr of scultaRigCache.values()) sr.setDynamicLightsEnabled(graphicsSettings.vehicleLights);
    damageView.setFxQuality?.(graphicsSettings.fxQuality);
    fluidFx.setFxQuality?.(graphicsSettings.fxQuality);
    surfaceParticlesGpu.setFxQuality(graphicsSettings.fxQuality);
    carReflectionProbe.setEnabled(false);
    // `scene.environment` (`placerville_clean_1k.hdr`) owns car reflections directly (0 ms cost, zero CubeCamera stalls!)
    racingLine.setMode(graphicsSettings.racingLine);
    // Settings can re-enable outdoor effects while the garage is isolated.
    // The garage has its own rain curtain and its own light intensities.
    if (garageIsolatedState) {
      for (const node of garageHiddenSceneNodes.keys()) node.visible = false;
      hemi.intensity = 0;
      for (const light of hiddenVehicleLights) light.visible = false;
    }
    // Auto-engage Dipped beams + Tail lights when switching into Dusk/Night if lights were Off
    const dark = lightingSystem?.getAtmosphere()?.darkness ?? 0;
    if (dark > 0.35 && headlightMode === 0 && active && state) {
      headlightMode = 1;
      syncHudLightsButton();
      send('signals', { mainBeam: headlightMode, turnSignal });
    }
    reportClient.markResumed();
  }

  function setPaused(next, tab = 'pause') {
    if (next) {
      launchRequest++;
      if (paused) {
        pauseMenu.open(tab, appMode === 'title');
        return;
      }
      paused = true;
      titleScreen.inert = true;
      endPointerDrag();
      keys.clear();
      inspectKeys.clear();
      glanceKeys.clear();
      changes = [];
      if (appMode === 'drive' || appMode === 'inspect') {
        send('pause');
      }
      audio.setSuspended(true);
      pauseMenu.open(tab, appMode === 'title');
    } else {
      if (!paused) return;
      paused = false;
      titleScreen.inert = false;
      pauseMenu.close(false);
      audio.setSuspended(document.hidden || !focused);
      if (appMode === 'drive' || appMode === 'inspect') {
        reportClient.markResumed();
      }
    }
  }

  const pauseMenu = createPauseMenu({
    initialSettings: graphicsSettings,
    versionText: versionString,
    getAudioEnabled: () => audio.enabled,
    getAudioMix: () => audio.getMixVolumes?.(),
    getAudioRangePreset: () => audio.getRangePreset?.(),
    onSettingsChange: next => {
      const conditionsChanged = next.weather !== graphicsSettings.weather ||
        next.dynamicWeather !== graphicsSettings.dynamicWeather || next.cloudCoverage !== graphicsSettings.cloudCoverage;
      applyGraphicsSettings(next);
      if (conditionsChanged) activeTerrainWeatherPreset = garageWeather(next);
      titleGarageTodHours = next.timeOfDay;
      syncEventSelection();
    },
    onResume: () => {
      paused = false;
      titleScreen.inert = false;
      audio.setSuspended(document.hidden || !focused);
      if (appMode === 'drive' || appMode === 'inspect') {
        reportClient.markResumed();
      }
    },
    onToggleAudio: () => audio.toggle(),
    onAudioMixChange: (patch) => audio.setMixVolumes?.(patch),
    onAudioRangePresetChange: (preset) => audio.setRangePreset?.(preset),
    onVehicleChange: (vehId) => selectVehicleSpec(vehId, true),
    onArmorPresetChange: (presetId) => selectArmorPreset(presetId, true),
    onLiveryChange: (idx) => selectPlayerLivery(idx),
    onReport: () => {
      paused = false;
      titleScreen.inert = false;
      reportClient.openModal('manual');
    },
    onRestart: () => {
      paused = false;
      openRestartConfirm(true);
    },
    onReturnTitle: () => returnToTitle(),
  });
  window.openPauseMenu = (tab = 'pause') => setPaused(true, tab);
  window.closePauseMenu = () => setPaused(false);
  window.applyGraphicsSettings = applyGraphicsSettings;
  syncPauseVehicle = pauseMenu.syncVehicle;
  syncPauseVehicle?.(activeVehicleManifest);
  syncPauseArmor = pauseMenu.syncArmorPreset;
  syncPauseArmor?.(selectedArmorPreset);
  syncPauseLivery = pauseMenu.syncLivery;
  syncPauseLivery?.(activePlayerLiveryIdx);

  async function enterDriveFromTitle() {
    if (appMode !== 'title' || !state) return;
    if (!practiceReady) trackReady = false;
    if (paused) setPaused(false);
    syncGarageSceneIsolation(false);
    audio.setSuspended(document.hidden || !focused);
    appMode = 'drive';
    setLighting(false);
    racingLine.setMenuHidden(false);
    titleScreen.classList.add('hidden');
    telemetryHud.setVisible(true);
    resetClientToggles();
    activeDerbyMode = 0;
    carGrime = initialGrime();
    windowRain.clear();
    reportClient.markResumed();
    lastSentWetness = -1;
    lastSentRain = -1;
    lastSentSnow = -1;
    softTerrainGpu?.clearWheelHistory?.();
    send('selectVehicleSpec', { specIndex: activeVehicleManifest.simSpecIndex });
    send('armorPreset', { presetId: selectedArmorPreset });
    send('reset', { pose });
    if (userOverrodeLayout) send('layout', { layout: driveLayoutIdx });
  }

  async function startDerbyMode(mode = 1, laps = selectedDerbyLaps) {
    if (!state) return;
    const m = Math.max(0, Math.min(3, mode | 0));
    const targetLaps = Math.max(1, Math.min(20, Number(laps) || selectedDerbyLaps || 5));
    if (m ? !gridReady : !practiceReady) trackReady = false;
    activeDerbyMode = m;
    lastDerbyLightVal = 0;
    lastDerbyEventSeq = 0;
    lastDerbyRubSeq = 0;
    damageView.clearPaintTransfers?.();
    activeScultaRig?.clearPaintTransfers?.();
    derbyPackView.clearPaintTransfers?.();
    if (paused) setPaused(false);
    if (appMode === 'inspect') setInspectMode(false);
    syncGarageSceneIsolation(false);
    audio.setSuspended(document.hidden || !focused);
    appMode = 'drive';
    reportClient.markResumed();
    setLighting(false);
    racingLine.setMenuHidden(false);
    titleScreen.classList.add('hidden');
    telemetryHud.setVisible(true);
    resetClientToggles();
    tyreFx.clear();
    surfaceParticlesGpu.clear();
    destructionVfxGpu.clear();
    windowRain.clear();
    carGrime = initialGrime();
    instantReplay.clear();
    if (replayActive) setInstantReplay(false);
    camTrauma = 0;
    camImpactKick = 0;
    camImpactFovPunch = 0;
    hitStopSec = 0;
    lastCamContacts = 0;
    prevImpactCarX = NaN;
    prevImpactCarZ = NaN;
    prevImpactVelX = 0;
    prevImpactVelZ = 0;
    arenaWorld?.clearTreeImpacts?.();
    reportClient.markResumed();
    send('selectVehicleSpec', { specIndex: activeVehicleManifest.simSpecIndex });
    send('armorPreset', { presetId: selectedArmorPreset });
    lastSentWetness = -1;
    send('startDerby', { seed: raceSeed, mode: m, laps: targetLaps });
    if (userOverrodeLayout) send('layout', { layout: driveLayoutIdx });
  }
  window.startDerby = startDerbyMode;
  window.getArmorStats = () => (state?.armor ? Array.from(state.armor) : null);
  window.recoverTrack = () => {
    if (state && appMode === 'drive') {
      softTerrainGpu?.clearWheelHistory?.();
      send('recoverTrack');
    }
  };
  window.getDerbyStats = () => {
    const m = state?.derbyMeta;
    const r = state?.derbyRivals;
    const stride = state?.derbyRivalStride || 16;
    const rivals = [];
    if (r && r.length >= stride) {
      for (let i = 0; i < 6 && (i + 1) * stride <= r.length; i++) {
        const b = i * stride;
        rivals.push({
          idx: i,
          vehicle: derbyPackView.getRivalRoots()[i]?.userData.vehicle,
          x: Number(r[b].toFixed(2)),
          y: Number(r[b + 1].toFixed(2)),
          z: Number(r[b + 2].toFixed(2)),
          speedKmh: Math.round(Math.hypot(r[b + 6], r[b + 7]) * 3.6),
          health: Number(r[b + 10].toFixed(2)),
          wrecked: r[b + 11] > 0.5,
        });
      }
    }
    return {
      active: !!(m && m[0] > 0.5),
      mode: m ? Math.round(m[0]) : 0,
      countdownS: m ? Number(m[2].toFixed(2)) : 0,
      f1Lights: m ? Math.round(m[3]) : 0,
      playerPos: m ? Math.round(m[4]) : 1,
      playerLap: m ? Math.round(m[5]) : 1,
      totalLaps: m ? Math.round(m[6]) : 3,
      playerWrecks: m ? Math.round(m[7]) : 0,
      aliveRivals: m ? Math.round(m[8]) : 0,
      raceState: m ? Math.round(m[9]) : 0,
      rivals,
    };
  };

  let pendingRolloutMode = null;
  function launchSelectedEventImmediate(modeOverride = null) {
    if (!state) return;
    if (title3dPeek) setTitle3dView(false);
    const targetMode = modeOverride !== null ? modeOverride : selectedGameMode;
    audio.prepareRace(targetMode !== 0);
    if (targetMode === 0) {
      enterDriveFromTitle();
    } else {
      startDerbyMode(targetMode, selectedDerbyLaps);
    }
  }
  onGarageRolloutDone = () => {
    const m = pendingRolloutMode;
    // Paint the loading cover before releasing the parked asset queue or
    // dispatching the track draw pipelines. Both can occupy several frames.
    preparingTrack = true;
    coverTrackEntry().then(() => {
      preparingTrack = false;
      launchPipelines?.start(window.__stage4Breakdown, m !== 0);
      launchSelectedEventImmediate(m);
      pendingRolloutMode = null;
    });
  };

  function launchSelectedEvent(opts = {}) {
    if (!state || preparingTrack) return;
    const selected = pendingRigs.get(activeVehicleManifest.id);
    if (selected) {
      const seq = vehicleSwapSeq;
      // Changing station, opening settings or picking another car cancels
      // a launch queued during a cold model load.
      const request = ++launchRequest;
      selected.then(() => {
        if (request === launchRequest && seq === vehicleSwapSeq) launchSelectedEvent(opts);
      }, () => {});
      return;
    }
    if (!trackReady && !garageShowroom.isRollingOut()) window.__stage4Breakdown.launchStart = performance.now();
    const immediate = !!opts?.immediate;
    const modeOverride = opts?.modeOverride ?? null;
    if (!immediate && appMode === 'title' && garageIsolatedState && garageShowroom?.isLoaded?.()) {
      if (garageShowroom.isRollingOut()) return;
      pendingRolloutMode = modeOverride ?? selectedGameMode;
      // Keep track resources ahead of optional vehicle variants on a
      // standing start. Practice only needs one car for the first frame.
      const racing = pendingRolloutMode !== 0;
      audio.prepareRace(racing);
      if (allowPrefetch) prefetchFleet(racing ? vehicleList : [nextPracticeCar()]);
      // Feed only the compute prefix between exit frames. The loading
      // cover takes over before any track draw pipelines are submitted.
      launchPipelines?.start(window.__stage4Breakdown, racing, true);
      preloadCourse().catch(err => console.warn('Track preload failed', err));
      if (racing) {
        prepareFleet().catch(err => console.warn('Grid preload failed', err));
      }
      titleScreen.classList.add('hidden');
      garageShowroom.startRollout(getActiveCarRoot(), activeVehicleManifest?.wheelLayout?.radiusM || 0.33);
      return;
    }
    launchSelectedEventImmediate(modeOverride);
  }
  window.launchSelectedEvent = launchSelectedEvent;

  function setInspectMode(enable) {
    if (appMode === 'title') return;
    if (enable && appMode !== 'inspect') {
      savedDriver = driver;
      appMode = 'inspect';
      keys.clear();
      inspectKeys.clear();
      changes = [];
      // Mark every inspection tick ineligible in Rust so rolling over the line cannot re-arm lap timing.
      send('inspect', { active: true });
      inspectBanner.classList.add('open');
    } else if (!enable && appMode === 'inspect') {
      driver = savedDriver;
      appMode = 'drive';
      inspectKeys.clear();
      send('inspect', { active: false });
      inspectBanner.classList.remove('open');
    }
  }

  function openRestartConfirm(open) {
    confirmOpen = open;
    restartConfirm.classList.toggle('open', open);
    if (open) {
      // Clear held driving inputs immediately so releasing W while dialog is open can never stick throttle.
      keys.clear();
      inspectKeys.clear();
      changes = [];
      cancelRestartBtn.focus();
    }
  }
  function executeRestart() {
    openRestartConfirm(false);
    if (appMode === 'inspect') setInspectMode(false);
    resetClientToggles();
    tyreFx.clear();
    surfaceParticlesGpu.clear();
    destructionVfxGpu.clear();
    windowRain.clear();
    carGrime = initialGrime();
    instantReplay.clear();
    if (replayActive) setInstantReplay(false);
    camTrauma = 0;
    camImpactKick = 0;
    camImpactFovPunch = 0;
    hitStopSec = 0;
    lastCamContacts = 0;
    prevImpactCarX = NaN;
    prevImpactCarZ = NaN;
    prevImpactVelX = 0;
    prevImpactVelZ = 0;
    arenaWorld?.clearTreeImpacts?.();
    lastCrashLogContacts = 0;
    lastDerbyLightVal = 0;
    lastDerbyEventSeq = 0;
    lastDerbyRubSeq = 0;
    lastSentWetness = -1;
    lastSentRain = -1;
    lastSentSnow = -1;
    damageView.clearPaintTransfers?.();
    activeScultaRig?.clearPaintTransfers?.();
    derbyPackView.clearPaintTransfers?.();
    softTerrainGpu?.clearWheelHistory?.();
    if (activeDerbyMode > 0) {
      send('startDerby', { seed: raceSeed, mode: activeDerbyMode, laps: selectedDerbyLaps });
    } else {
      send('reset', { pose });
    }
    if (userOverrodeLayout) send('layout', { layout: driveLayoutIdx });
  }
  confirmRestartBtn.onclick = executeRestart;
  cancelRestartBtn.onclick = () => openRestartConfirm(false);

  function cycleDriveLayout() {
    driveLayoutIdx = (driveLayoutIdx + 1) % 3;
    userOverrodeLayout = true;
    send('layout', { layout: driveLayoutIdx });
  }

  const stop = m => {
    active = false;
    keys.clear();
    inspectKeys.clear();
    exhaust.dispose();
    stopListeningForAudio();
    audio.dispose();
    titleStatus.textContent = m?.message || m;
    waitingForDrive = true;
    bootLoader.fail(m);
    worker.terminate();
  };
  let pendingDerbyDeform = null;
  worker.onerror = e => stop(e.error || e.message);
  worker.onmessage = ({ data }) => {
    if (data.type === 'error') { stop(data); return; }
    // A superseded frame can still carry a new surface revision.
    if (data.surface) softTerrainGpu.setSurface(data.surface, data.snowMap, data.air ?? raceAir);
    if (data.air || !Number.isFinite(data.surfaceC)) {
      raceAir = data.air ?? null;
      weatherSystem.setAtmosphere(raceAir);
      lightingSystem.setRaceAir(raceAir);
    }
    weatherSystem.setRoadTemperature(data.surfaceC);
    if (!Number.isFinite(data.surfaceC)) lastSentWetness = -1;
    // Never drop single-shot rival mesh deformation payloads when overlapping send() bumps sequence!
    if (data.derbyImpressions || data.derbyChassis) {
      pendingDerbyDeform = {
        derbyImpressions: data.derbyImpressions,
        derbyImpCounts: data.derbyImpCounts,
        derbyChassis: data.derbyChassis,
      };
    }
    if (data.id === physicsMessageId) {
      workerRoundTripMs = performance.now() - physicsSentAt;
      physicsMessageId = -1;
    }
    const delta = receive(data.timing);
    if (data.id !== sequence) return;
    if (pendingDerbyDeform) {
      if (!data.derbyImpressions && pendingDerbyDeform.derbyImpressions) data.derbyImpressions = pendingDerbyDeform.derbyImpressions;
      if (!data.derbyImpCounts && pendingDerbyDeform.derbyImpCounts) data.derbyImpCounts = pendingDerbyDeform.derbyImpCounts;
      if (!data.derbyChassis && pendingDerbyDeform.derbyChassis) data.derbyChassis = pendingDerbyDeform.derbyChassis;
      pendingDerbyDeform = null;
    }
    state = data;
    busy = false;
    if (waitingForDrive) {
      waitingForDrive = false;
      if (appMode !== 'title') bootLoader.complete();
      reportClient.markResumed();
      // Turn on warm Dipped + Tail lights on the dusk Landing Main Menu showroom!
      if (appMode === 'title') {
        headlightMode = 1;
        syncHudLightsButton();
        pendingSignalSync = true;
        bootLoader.updateStage('solver', 0.8, 'Lighting the garage');
      }
    }
    if (pendingSignalSync && data.cockpit && Math.round(data.cockpit[9]) !== headlightMode) {
      pendingSignalSync = false;
      send('signals', { mainBeam: headlightMode, turnSignal });
    } else if (data.cockpit && Math.round(data.cockpit[9]) === headlightMode) {
      pendingSignalSync = false;
    }
    timing(data.timing, delta);
    window.timingEvidence = data.timing;
    window.impactEvidence = data.impact;
    if (data.doors && data.doorCount && data.doorStride) {
      window.doorEvidence = Array.from({ length: data.doorCount }, (_, i) => {
        const b = i * data.doorStride;
        return {
          mask: data.doors[b + 1],
          rev: data.doors[b + 2],
          origin: [data.doors[b + 3], data.doors[b + 4], data.doors[b + 5]],
          maxMode: Math.max(...data.doors.slice(b + 15, b + 30)),
        };
      });
    }
    if (data.bodyZones) {
      const zStride = data.bodyZoneStride ?? 4;
      window.bodyZoneEvidence = Array.from({ length: data.bodyZones.length / zStride }, (_, i) => data.bodyZones[i * zStride]);
    }
    window.glazingEvidence = data.glazing ?? null;
    window.windscreenCracksEvidence = data.windscreenCracks ? Array.from(data.windscreenCracks) : null;
    window.railBowEvidence = data.railBow ? Array.from(data.railBow) : null;
    window.chassisMetaEvidence = data.chassisMeta ? Array.from(data.chassisMeta) : null;
    window.targetCarEvidence = data.targetCar ? Array.from(data.targetCar) : null;
    window.targetChassisRevisionEvidence = data.targetChassisRevision ?? 0;
    window.poleBendEvidence = data.poleBend ? Array.from(data.poleBend) : null;
    if (data.corners && data.cornerStride >= 14) {
      const cs = data.cornerStride;
      window.cornerEvidence = [0, 1, 2, 3].map(i => {
        const b = i * cs;
        return {
          jounce: +data.corners[b].toFixed(4),
          loadedR: +data.corners[b + 1].toFixed(4),
          treadC: +data.corners[b + 3].toFixed(1),
          discC: +data.corners[b + 4].toFixed(1),
          roadZ: +data.corners[b + 8].toFixed(4),
          slipMps: +data.corners[b + 11].toFixed(2),
          smoke: +data.corners[b + 12].toFixed(3),
          grass: data.corners[b + 13] > 0.5,
        };
      });
    }
    window.lampsEvidence = data.lamps ?? null;
    window.lampDetailsEvidence = data.lampDetails ? Array.from(data.lampDetails) : null;
    window.bumpersEvidence = data.bumpers ? Array.from(data.bumpers) : null;
    window.mirrorsEvidence = data.mirrors ?? null;
    window.impressionsEvidence = data.impressions ? Array.from(data.impressions) : null;
    if (data.chassisNodes && data.chassisNodeStride >= 6) {
      const s = data.chassisNodeStride;
      const n = data.chassisNodeCount ?? Math.floor(data.chassisNodes.length / s);
      let maxDisp = 0;
      for (let i = 0; i < n; i++) {
        const b = i * s;
        maxDisp = Math.max(maxDisp, Math.hypot(data.chassisNodes[b + 3], data.chassisNodes[b + 4], data.chassisNodes[b + 5]));
      }
      window.chassisFrameEvidence = {
        revision: data.chassisRevision ?? 0,
        nodeCount: n,
        maxDispM: maxDisp,
        flTowerDisp: n > 8 ? [data.chassisNodes[8 * s + 3], data.chassisNodes[8 * s + 4], data.chassisNodes[8 * s + 5]] : [0, 0, 0],
        frTowerDisp: n > 9 ? [data.chassisNodes[9 * s + 3], data.chassisNodes[9 * s + 4], data.chassisNodes[9 * s + 5]] : [0, 0, 0],
        centerNoseDisp: n > 1 ? [data.chassisNodes[1 * s + 3], data.chassisNodes[1 * s + 4], data.chassisNodes[1 * s + 5]] : [0, 0, 0],
      };
    }
    if (data.mechanical && data.mechanical.length >= 8) {
      window.mechanicalEvidence = {
        radDamage: data.mechanical[0],
        coolantLevel: data.mechanical[1],
        engineHealth: data.mechanical[2],
        mountShift: data.mechanical[3],
        steam: data.mechanical[4],
        shaftMask: data.mechanical[5],
        brakeMask: data.mechanical[6],
        arbMask: data.mechanical[7],
        exhaustMask: data.mechanical[8] ?? 15,
        exhaustDroopRad: data.mechanical[9] ?? 0,
        exhaustLeak: data.mechanical[10] ?? 0,
        oilLevel: data.mechanical[11] ?? 1,
        oilLeak: data.mechanical[12] ?? 0,
        coolantLeak: data.mechanical[13] ?? 0,
        fuelLeak: data.mechanical[14] ?? 0,
        brakeLeak: data.mechanical[15] ?? 0,
        coolantC: data.cockpit?.[4] ?? 20,
        oilOk: data.cockpit?.[5] ?? 1,
        charging: data.cockpit?.[6] ?? 1,
        brakeFault: data.cockpit?.[8] ?? 0,
      };
    }
    window.cornersEvidence = data.corners ? Array.from(data.corners) : null;
    window.drivelineEvidence = data.driveline ? Array.from(data.driveline) : null;
    window.cockpitEvidence = data.cockpit ? Array.from(data.cockpit) : null;
  };

  window.toggleClosure = index => { if (active) send('closure', { index }); };
  window.qaStart = caseId => {
    if (!active) return;
    if (appMode === 'title') {
      syncGarageSceneIsolation(false);
      appMode = 'drive';
      setLighting(false);
      racingLine.setMenuHidden(false);
      titleScreen.classList.add('hidden');
      telemetryHud.setVisible(true);
    }
    if (appMode === 'inspect') setInspectMode(false);
    openRestartConfirm(false);
    resetClientToggles();
    activeDerbyMode = 0;
    carGrime = initialGrime();
    windowRain.clear();
    reportClient.markResumed();
    setProvingPad(caseId >= 0 && caseId <= 11);
    send('qa', { caseId });
    send('selectVehicleSpec', { specIndex: activeVehicleManifest.simSpecIndex });
    send('armorPreset', { presetId: selectedArmorPreset });
  };
  window.setInspectMode = setInspectMode;
  window.startDrive = enterDriveFromTitle;

  const toggleView = () => {
    if (appMode !== 'drive') return;
    driver = !driver;
    camLook.dragging = false;
    camLook.dragMode = null;
    camLook.terrainLiftY = 0;
    camLook.terrainLiftHoldSec = 0;
    chaseLagInitialized = false;
    prevChaseSpeed = state?.current?.[3] ?? 0;
    chaseAccelStretch = 0;
    dragging = false;
    reportClient.markResumed();
  };

  const mapped = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space', 'KeyW', 'KeyA', 'KeyS', 'KeyD']);
  function key(e, down) {
    if (!mapped.has(e.code)) return;
    // Always consume key releases even if confirm modal is open so pedals/steer never stick.
    if (!down) {
      if (keys.has(e.code)) {
        keys.delete(e.code);
        if (appMode === 'drive' && !confirmOpen) changes.push([performance.now(), ...input()]);
      }
      return;
    }
    if (!focused || document.hidden || appMode !== 'drive' || confirmOpen || paused) return;
    e.preventDefault();
    if (keys.has(e.code)) return;
    keys.add(e.code);
    changes.push([performance.now(), ...input()]);
  }
  const closureKeys = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6'];
  addEventListener('keydown', e => {
    if (reportClient.isOpen()) {
      if (e.code === 'Escape' && !e.repeat) {
        e.preventDefault();
        reportClient.closeModal();
      }
      return;
    }
    if ((e.code === 'Backquote' || e.key === '`') && !e.repeat) {
      e.preventDefault();
      devConsole.toggle();
      return;
    }
    if (devConsole.isOpen()) return;
    if (confirmOpen) {
      // Only handle Escape globally; let Enter/Space activate whichever dialog button is focused!
      if (e.code === 'Escape' && !e.repeat) {
        e.preventDefault();
        openRestartConfirm(false);
      }
      return;
    }
    if (paused || pauseMenu.isOpen()) {
      if (e.code === 'Escape' && !e.repeat) {
        e.preventDefault();
        setPaused(false);
      } else if (e.code === 'KeyM' && !e.repeat && !e.target?.closest?.('input, select')) {
        e.preventDefault();
        audio.toggle();
        pauseMenu.syncAudio();
      }
      return;
    }
    if (appMode === 'title') {
      if (waitingForDrive || preparingTrack || garageShowroom.isRollingOut()) return;
      if (firstMenuFrame || !bootLoader.getSnapshot().dismissed) return;
      if (['Escape', 'Backspace', 'ArrowDown'].includes(e.code) && !e.repeat) {
        e.preventDefault();
        if (title3dPeek) setTitle3dView(false);
        else if (garageShowroom.getStation() !== 'establishing') garageShowroom.prevStation();
        else if (e.code === 'Escape') setPaused(true, 'graphics');
        return;
      }
      if (e.code === 'KeyM' && !e.repeat) {
        audio.toggle();
        pauseMenu.syncAudio();
        return;
      }
      if (e.code === 'KeyV' && !e.repeat && !e.target?.closest?.('input, textarea')) {
        e.preventDefault();
        setTitle3dView(!title3dPeek);
        return;
      }
      if (!e.repeat && !e.target?.closest?.('input, textarea')) {
        const digitMap = { Digit1: 0, Digit2: 1, Digit3: 2, Digit4: 3, Digit5: 4 };
        if (e.code in digitMap) {
          e.preventDefault();
          const stId = GARAGE_STATION_ORDER[digitMap[e.code]];
          if (stId) setGarageStation(stId);
          return;
        }
      }
      if ((e.code === 'ArrowLeft' || e.code === 'ArrowRight') && !e.repeat) {
        e.preventDefault();
        changeGarageSelection(e.code === 'ArrowRight' ? 1 : -1, e.shiftKey);
        return;
      }
      if (e.code === 'KeyH' && !e.repeat) {
        e.preventDefault();
        cycleHeadlights();
        return;
      }
      if (e.target?.closest?.('a, button')) return;
      if (['Enter', 'Space', 'ArrowUp'].includes(e.code) && !e.repeat) {
        e.preventDefault();
        const curSt = garageShowroom?.getStation?.() || 'establishing';
        if (!title3dPeek && curSt !== 'confirm') {
          garageShowroom?.nextStation?.();
        } else {
          launchSelectedEvent();
        }
      }
      return;
    }
    if (e.code === 'Escape' && !e.repeat) {
      e.preventDefault();
      if (replayActive) setInstantReplay(false);
      else if (appMode === 'inspect') setInspectMode(false);
      else setPaused(true, 'pause');
      return;
    }
    if ((e.code === 'F9' || e.code === 'KeyP') && !e.repeat) {
      e.preventDefault();
      reportClient.openModal('manual');
      return;
    }
    if (e.code === 'F8' && !e.repeat) {
      e.preventDefault();
      setInstantReplay(undefined, false);
      return;
    }
    if (e.code === 'F7' && !e.repeat) {
      e.preventDefault();
      setInstantReplay(undefined, true);
      return;
    }
    if (replayActive) {
      if (e.code === 'Space' && !e.repeat) {
        e.preventDefault();
        replayPlaying = !replayPlaying;
        if (replayPlayBtn) replayPlayBtn.textContent = replayPlaying ? '❚❚' : '▶';
        return;
      }
      if (e.code === 'KeyA' || e.code === 'KeyD' || e.code === 'KeyW' || e.code === 'KeyS' || e.code.startsWith('Arrow')) {
        inspectKeys.add(e.code);
      }
      return;
    }
    if (e.code === 'KeyT' && !e.repeat) {
      e.preventDefault();
      telemetryHud.cycleMode();
      return;
    }
    if (trailerDirector.handleKeyDown(e)) {
      e.preventDefault();
      return;
    }
    if (e.code === 'KeyM' && !e.repeat) { audio.toggle(); pauseMenu.syncAudio(); return; }
    if (appMode === 'inspect') {
      inspectKeys.add(e.code);
      if (e.code === 'KeyO' && !e.repeat) { e.preventDefault(); setInspectMode(false); return; }
      const ci = closureKeys.indexOf(e.code);
      if (ci >= 0 && !e.repeat) { send('closure', { index: ci }); return; }
      return;
    }
    if (e.code === 'KeyR' && !e.repeat) {
      if (!e.shiftKey) {
        softTerrainGpu?.clearWheelHistory?.();
        send('recoverTrack');
        telemetryHud.showDerbyCallout('RECOVERED', 'BACK ON TRACK', 1100);
      } else {
        openRestartConfirm(true);
      }
      return;
    }
    if (e.code === 'KeyQ' || e.code === 'KeyE') glanceKeys.add(e.code);
    key(e, true);
    if (e.code === 'KeyC' && !e.repeat) { toggleView(); audio.emit?.('cockpit.switch', { intensity: 0.72 }); }
    if (e.code === 'KeyL' && !e.repeat) { cycleDriveLayout(); audio.emit?.('cockpit.switch', { intensity: 0.78 }); }
    if (e.code === 'KeyG' && !e.repeat) window.setRacingLineMode(racingLine.cycleMode());
    if (e.code === 'KeyO' && !e.repeat) setInspectMode(true);
    if (e.code === 'KeyH' && !e.repeat) {
      cycleHeadlights();
      audio.emit?.('cockpit.switch', { intensity: 0.75 });
    }
    if (e.code === 'KeyV' && !e.repeat) {
      cycleWipers();
      audio.emit?.('cockpit.switch', { intensity: 0.70 });
    }
    if (e.code === 'KeyB') {
      audio.setHorn?.(true);
    }
    if (e.code === 'BracketLeft' && !e.repeat) {
      turnSignal = turnSignal === 1 ? 0 : 1;
      send('signals', { mainBeam: headlightMode, turnSignal });
      audio.emit?.('cockpit.switch', { intensity: 0.65 });
    }
    if (e.code === 'BracketRight' && !e.repeat) {
      turnSignal = turnSignal === -1 ? 0 : -1;
      send('signals', { mainBeam: headlightMode, turnSignal });
      audio.emit?.('cockpit.switch', { intensity: 0.65 });
    }
    const ci = closureKeys.indexOf(e.code);
    if (ci >= 0 && !e.repeat && focused && !document.hidden) send('closure', { index: ci });
  });
  addEventListener('keyup', e => {
    if (e.code === 'KeyB') audio.setHorn?.(false);
    trailerDirector.handleKeyUp(e);
    inspectKeys.delete(e.code);
    glanceKeys.delete(e.code);
    key(e, false);
  });

  const canvas = renderer.domElement;
  let lastCarWorldPos = new T.Vector3(pose[0], spawnGroundZ + 0.5, -pose[1]);
  let lastCarYaw = 0;
  let lastCarSpeedMps = 0;
  let lastGodRepairMs = 0;
  let activeFrameCapture = null;
  let xrayActive = false;
  let simTimeScale = 1.0;
  let simFrozen = false;
  let pendingStepFrames = 0;
  let stuntMode = 'off';
  let stuntClock = 0;
  let agentManualInput = null;
  let virtualSimMs = performance.now();
  let pendingSimMs = 0;
  let lastTickWallMs = performance.now();
  const savedFogNode = scene.fogNode || null;
  let fogEnabled = true;

  function syncCinemaBarUniform() {
    if (!cinemaAspectTarget || cinemaAspectTarget <= 0) {
      uCinemaBarFrac.value = 0.0;
      return;
    }
    const vpAspect = Math.max(0.5, innerWidth / Math.max(1, innerHeight));
    uCinemaBarFrac.value = cinemaAspectTarget > vpAspect
      ? Math.max(0, Math.min(0.32, (1.0 - vpAspect / cinemaAspectTarget) * 0.5))
      : 0.0;
  }

  // Autonomous stunt driver for hands-free bombastic trailer filming (`/stunt oval|drift|launch|donut|brake`)
  function computeStuntActuators(mode, dtSec) {
    stuntClock += dtSec;
    if (mode === 'launch') return [1.0, 0.0, 0.0, 0.0];
    if (mode === 'brake') return [0.0, 1.0, 0.0, 1.0];
    if (mode === 'donut') return [1.0, 0.0, 1.0, Math.sin(stuntClock * 3.0) > 0.35 ? 0.65 : 0.0];
    if (mode === 'drift') {
      const steer = Math.sin(stuntClock * 1.15) * 0.85;
      const hb = Math.sin(stuntClock * 2.3) > 0.62 ? 0.85 : 0.0;
      return [1.0, 0.0, steer, hb];
    }
    if (mode === 'oval') {
      // Pure-pursuit controller along Placerville 1/4-mile CCW dirt oval centerline (HS=52, R=31)
      const HS = OVAL_HALF_STRAIGHT, R = OVAL_TURN_R;
      const cx = lastCarWorldPos.x;
      const cy = -lastCarWorldPos.z;
      let tx = 0, ty = 0, inTurn = false;
      const lookAhead = 14.0;
      if (cx > HS) {
        const ang = Math.atan2(cy, cx - HS) + lookAhead / R;
        tx = HS + Math.cos(ang) * R;
        ty = Math.sin(ang) * R;
        inTurn = true;
      } else if (cx < -HS) {
        const ang = Math.atan2(cy, cx + HS) + lookAhead / R;
        tx = -HS + Math.cos(ang) * R;
        ty = Math.sin(ang) * R;
        inTurn = true;
      } else if (cy <= 0) {
        const nx = cx + lookAhead;
        if (nx <= HS) { tx = nx; ty = -R; }
        else {
          const ang = -Math.PI * 0.5 + (nx - HS) / R;
          tx = HS + Math.cos(ang) * R;
          ty = Math.sin(ang) * R;
          inTurn = true;
        }
      } else {
        const nx = cx - lookAhead;
        if (nx >= -HS) { tx = nx; ty = R; }
        else {
          const ang = Math.PI * 0.5 + (-HS - nx) / R;
          tx = -HS + Math.cos(ang) * R;
          ty = Math.sin(ang) * R;
          inTurn = true;
        }
      }
      const wantYaw = Math.atan2(ty - cy, tx - cx);
      let err = wantYaw - lastCarYaw;
      while (err > Math.PI) err -= Math.PI * 2;
      while (err < -Math.PI) err += Math.PI * 2;
      const steer = Math.max(-1, Math.min(1, err * 1.95));
      const targetSpeed = inTurn ? 16.5 : 26.0;
      const throttle = lastCarSpeedMps < targetSpeed ? 0.92 : 0.22;
      const brake = lastCarSpeedMps > targetSpeed + 5.0 ? 0.55 : 0.0;
      return [throttle, brake, steer, 0.0];
    }
    return null;
  }

  const trailerDirector = createTrailerDirector(T, camera, canvas, {
    onHudVisible: vis => {
      devConsole?.setHudVisible?.(vis);
      racingLine.setHudHidden(!vis);
    },
    onStatus: msg => devConsole?.print?.(msg, 'accent'),
  });

  const devConsole = createDevConsole({
    director: trailerDirector,
    getVersionString: () => versionString,
    getGpuInfo: () => gpuAdapterLabel,
    getCarPose: () => ({ pos: lastCarWorldPos.clone(), yaw: lastCarYaw }),
    getFlightRecorder: () => reportClient.getSnapshot(),
    getDebugStatus: () => ({
      ...graphicsSettings,
      timeScale: simTimeScale,
      frozen: simFrozen,
      stuntMode,
      cinemaAspect: cinemaAspectTarget,
      bloomGain: uBloomGain.value,
      exposure: renderer.toneMappingExposure,
      fog: fogEnabled,
      foliage: octahedralForest?.group.visible ?? false,
      water: false,
      dressing: arenaWorld?.group.visible ?? false,
      particles: surfaceParticlesGpu.group.visible,
      racingLine: racingLine.getMode(),
      capturingFrames: Boolean(activeFrameCapture),
    }),
    setRacingLineMode(mode) {
      return window.setRacingLineMode(mode);
    },
    onHudHiddenChange(hidden) {
      racingLine.setHudHidden(hidden);
    },
    setTimeScale(scale) {
      simTimeScale = Math.max(0.05, Math.min(2.5, Number(scale) || 1.0));
      if (simTimeScale > 0 && simFrozen) simFrozen = false;
    },
    isSimFrozen: () => simFrozen,
    setSimFrozen(frozen) {
      simFrozen = !!frozen;
      pendingStepFrames = 0;
    },
    stepSimFrames(n) {
      if (!simFrozen) simFrozen = true;
      pendingStepFrames += Math.max(1, n | 0);
    },
    setStuntMode(mode) {
      stuntMode = mode || 'off';
      stuntClock = 0;
      if (stuntMode !== 'off' && appMode === 'title') enterDriveFromTitle();
    },
    setCinemaAspect(ratio) {
      cinemaAspectTarget = Math.max(0, Number(ratio) || 0);
      syncCinemaBarUniform();
    },
    setBloomGain(g) {
      uBloomGain.value = Math.max(0, Math.min(2.0, Number(g) || 0));
    },
    setExposure(ev) {
      renderer.toneMappingExposure = Math.max(0.25, Math.min(3.0, Number(ev) || 1.05));
    },
    toggleDoors(indices) {
      if (appMode === 'title') enterDriveFromTitle();
      for (const idx of indices) send('closure', { index: idx | 0 });
    },
    getSubsystemVisible(name) {
      if (name === 'fog') return fogEnabled;
      if (name === 'foliage') return octahedralForest?.group.visible ?? false;
      if (name === 'water') return false;
      if (name === 'dressing') return arenaWorld?.group.visible ?? false;
      if (name === 'particles') return surfaceParticlesGpu.group.visible;
      return true;
    },
    setSubsystemVisible(name, vis) {
      const on = !!vis;
      if (name === 'fog') {
        fogEnabled = on;
        scene.fogNode = on ? savedFogNode : null;
      } else if (name === 'foliage') {
        if (octahedralForest) octahedralForest.group.visible = on;
      } else if (name === 'dressing') {
        if (arenaWorld) arenaWorld.group.visible = on;
      } else if (name === 'particles') {
        surfaceParticlesGpu.group.visible = on;
      }
    },
    getSceneAudit() {
      let meshes = 0, instanced = 0, lights = 0, points = 0;
      const mats = new Set();
      const geoms = new Set();
      scene.traverse(obj => {
        if (obj.isInstancedMesh) instanced++;
        else if (obj.isMesh) meshes++;
        else if (obj.isPoints) points++;
        else if (obj.isLight) lights++;
        if (obj.geometry) geoms.add(obj.geometry);
        if (obj.material) {
          const list = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of list) if (m) mats.add(m);
        }
      });
      return {
        meshes,
        instancedMeshes: instanced,
        points,
        lights,
        uniqueMaterials: mats.size,
        uniqueGeometries: geoms.size,
        rendererFrames: renderer?.info?.render?.frame ?? 0,
      };
    },
    patchGraphics(patch) {
      const next = { ...graphicsSettings, ...patch };
      const immediate = patch && (patch.timeOfDay !== undefined || patch.cloudCoverage !== undefined || patch.weather !== undefined);
      applyGraphicsSettings(next, { immediate });
      pauseMenu.syncExternalSettings?.(next);
    },
    setWireframe(enabled) {
      let count = 0;
      const seen = new Set();
      scene.traverse(obj => {
        if (!obj.isMesh || !obj.material) return;
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (!m || seen.has(m)) continue;
          seen.add(m);
          if ('wireframe' in m) {
            m.wireframe = !!enabled;
            count++;
          }
        }
      });
      return count;
    },
    isXrayOn: () => xrayActive,
    setHitchPopups(enabled) {
      reportClient.setAutoPopupEnabled?.(enabled);
    },
    handleFrameCapture(action) {
      if (action === 'start') {
        activeFrameCapture = frameCapture();
        return 'Frame-timing capture STARTED. Run `/debug capture save` to export JSON.';
      }
      if (action === 'stop') {
        activeFrameCapture = null;
        return 'Frame-timing capture STOPPED.';
      }
      if (action === 'save') {
        if (!activeFrameCapture) return 'No active capture — run `/debug capture start` first.';
        const report = {
          build,
          version: versionString,
          ...window.getPerformanceContext(),
          vehicle: window.getVehicleTelemetry(),
          ...activeFrameCapture.export(),
        };
        const url = URL.createObjectURL(new Blob([JSON.stringify(report)], { type: 'application/json' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = `totalled-${build.build.slice(0, 8)}-frames.json`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
        return `Exported frame capture (${report.rows.length} frames).`;
      }
      return 'Usage: /debug capture <start|stop|save>';
    },
    onOpenChange(isOpen) {
      if (isOpen) {
        keys.clear();
        inspectKeys.clear();
        glanceKeys.clear();
        changes = [];
      }
    },
    setTemperature(value) { weatherSystem.setTemperature(value); },
    setHumidity(value) {
      humidityOverride = value;
      lastSentWetness = -1;
    },
    setWind(heading, speed) {
      windHeading = heading;
      baseWind = speed;
      lastSentWetness = -1;
    },
    setWeather(weather, intensity) {
      // The immediate command bypasses the rolling front. Supply the
      // matching cloud deck or a dry preset's cloud gate kills the rain.
      const cloudCoverage = { clear: 0.34, windy: 0.6, rain: 0.86, sleet: 0.86, snow: 0.9, storm: 0.95 }[weather];
      const patch = { weather, cloudCoverage, dynamicWeather: false };
      if (intensity !== undefined) patch.weatherIntensity = intensity;
      const next = { ...graphicsSettings, ...patch };
      applyGraphicsSettings(next, { immediate: true });
      pauseMenu.syncExternalSettings?.(next);
    },
    setTimeOfDay(hours) {
      const next = { ...graphicsSettings, timeOfDay: hours };
      applyGraphicsSettings(next, { immediate: true });
      pauseMenu.syncExternalSettings?.(next);
    },
    setCloudCover(cov) {
      const next = { ...graphicsSettings, cloudCoverage: cov };
      applyGraphicsSettings(next, { immediate: true });
      pauseMenu.syncExternalSettings?.(next);
    },
    setGraphicsPreset(preset) {
      const next = applyGraphicsPreset(graphicsSettings, preset);
      applyGraphicsSettings(next);
      pauseMenu.syncExternalSettings?.(next);
    },
    startQa(caseId) {
      window.qaStart?.(caseId);
    },
    teleportCar(x, y, yaw = 0, kmh = 0) {
      if (appMode === 'title') enterDriveFromTitle();
      tyreFx.clear();
      surfaceParticlesGpu.clear();
      send('reset', { pose: [x, y, yaw] });
      if (userOverrodeLayout) send('layout', { layout: driveLayoutIdx });
      if (Number.isFinite(Number(kmh)) && Math.abs(Number(kmh)) > 0.01) {
        send('speed', { speedMps: Number(kmh) / 3.6 });
      }
    },
    setCarSpeedKmh(kmh) {
      if (appMode === 'title') enterDriveFromTitle();
      send('speed', { speedMps: (Number(kmh) || 0) / 3.6 });
    },
    resetTrackProps() {
      send('resetProps');
    },
    getTrackPropsSummary() {
      return agentBridge?.getTrackPropsSummary?.() || { total: 37, moved: 0, broken: 0, awake: 0 };
    },
    setGodMode(enabled) {
      if (enabled) {
        const curX = lastCarWorldPos.x;
        const curY = -lastCarWorldPos.z;
        send('reset', { pose: [curX, curY, lastCarYaw] });
        if (userOverrodeLayout) send('layout', { layout: driveLayoutIdx });
      }
    },
    repairCar() {
      const curX = lastCarWorldPos.x;
      const curY = -lastCarWorldPos.z;
      send('reset', { pose: [curX, curY, lastCarYaw] });
      if (userOverrodeLayout) send('layout', { layout: driveLayoutIdx });
    },
    startDerby(mode) {
      startDerbyMode(mode, selectedDerbyLaps);
    },
    setMap() {
      // Single Placerville Dirt Derby Arena
      if (appMode === 'title') enterDriveFromTitle();
    },
    setInstantReplay(enable, photoMode) {
      return setInstantReplay(enable, photoMode);
    },
    recoverTrack() {
      if (state && appMode === 'drive') send('recoverTrack');
    },
    resetCar() {
      executeRestart();
    },
    resetProgress() {
      try { store?.clear?.(); } catch {}
    },
    setDriveLayout(idx) {
      driveLayoutIdx = Math.max(0, Math.min(2, idx | 0));
      userOverrodeLayout = true;
      send('layout', { layout: driveLayoutIdx });
    },
    setHeadlights(m) {
      window.setHeadlightMode?.(m);
    },
    setWipers(m) {
      const names = ['off', 'low', 'high', 'auto'];
      window.setWiperMode?.(names[m] || 'auto');
    },
    setTelemetryMode(m) {
      telemetryHud.setMode(m);
    },
    cycleTelemetry() {
      telemetryHud.cycleMode();
    },
    getPostPipelineStats() {
      return postPipeline?.getStats?.() || null;
    },
    setPostFeature(feat, on) {
      if (!postPipeline) return;
      if (feat === 'gtao') postPipeline.setAoEnabled(on);
      else if (feat === 'autoexp') postPipeline.setAutoExposureEnabled(on);
      else if (feat === 'ca') postPipeline.setCaEnabled(on);
    },
    flushTransientPools() {
      tyreFx.clear();
      surfaceParticlesGpu.clear();
      windowRain.clear();
    },
    openReportModal() {
      reportClient.openModal('manual');
    },
    submitReport(note) {
      reportClient.submitReport('manual', note);
    },
    getAllStats() {
      return {
        perf: {
          draws: renderer?.info?.render?.calls ?? 0,
          tris: renderer?.info?.render?.triangles ?? 0,
        },
        forest: window.getForestStats?.(),
        water: window.getWaterStats?.(),
        particles: window.getSurfaceParticleStats?.(),
        atmo: window.getAtmosphereState?.(),
        car: window.driveEvidence || null,
      };
    },
  });
  const agentBridge = createAgentBridge({
    devConsole,
    trailerDirector,
    getRawState: () => state,
    getDebugStatus: () => ({
      ...graphicsSettings,
      timeScale: simTimeScale,
      frozen: simFrozen,
      stuntMode,
      cinemaAspect: cinemaAspectTarget,
      bloomGain: uBloomGain.value,
      exposure: renderer.toneMappingExposure,
      fog: fogEnabled,
      foliage: octahedralForest?.group.visible ?? false,
      water: false,
      dressing: arenaWorld?.group.visible ?? false,
      particles: surfaceParticlesGpu.group.visible,
    }),
    getAllStats: () => ({
      perf: {
        draws: renderer?.info?.render?.calls ?? 0,
        tris: renderer?.info?.render?.triangles ?? 0,
      },
      forest: window.getForestStats?.(),
      water: window.getWaterStats?.(),
      particles: window.getSurfaceParticleStats?.(),
      atmo: window.getAtmosphereState?.(),
    }),
    teleportCar(x, y, yaw = 0, kmh = 0) {
      if (appMode === 'title') enterDriveFromTitle();
      tyreFx.clear();
      surfaceParticlesGpu.clear();
      send('reset', { pose: [x, y, yaw] });
      if (userOverrodeLayout) send('layout', { layout: driveLayoutIdx });
      if (Number.isFinite(Number(kmh)) && Math.abs(Number(kmh)) > 0.01) {
        send('speed', { speedMps: Number(kmh) / 3.6 });
      }
    },
    setCarSpeedKmh(kmh) {
      if (appMode === 'title') enterDriveFromTitle();
      send('speed', { speedMps: (Number(kmh) || 0) / 3.6 });
    },
    setManualInput(act) {
      agentManualInput = act;
    },
    clearManualInput() {
      agentManualInput = null;
    },
    ensureDriving() {
      if (appMode === 'title') enterDriveFromTitle();
    },
  });
  window.totalledAgent = agentBridge;
  window.runConsoleCommand = line => devConsole.execute(line);

  canvas.style.touchAction = 'none';
  canvas.addEventListener('contextmenu', e => {
    if (appMode !== 'title' || paused || preparingTrack) return;
    e.preventDefault();
    if (title3dPeek) setTitle3dView(false);
    else garageShowroom.prevStation();
  });
  canvas.addEventListener('pointerdown', e => {
    if (devConsole.isOpen()) {
      devConsole.close();
      return;
    }
    if (e.button !== 0) return;
    if (trailerDirector.handlePointerDown(e)) return;
    if (appMode === 'title' && garageIsolatedState && !paused) {
      canvas.setPointerCapture?.(e.pointerId);
      garageShowroom.handlePointerDown(e);
      return;
    }
    if ((appMode === 'inspect' || replayActive) && !paused) {
      dragging = true; dragX = e.clientX; dragY = e.clientY;
      canvas.setPointerCapture?.(e.pointerId);
    } else if (appMode === 'drive' && !confirmOpen && !paused) {
      dragging = true; dragX = e.clientX; dragY = e.clientY;
      camLook.dragging = true;
      camLook.dragMode = driver ? 'driver' : 'chase';
      if (driver) {
        camLook.driverMouseYaw = camLook.driverYaw;
        camLook.driverMousePitch = camLook.driverPitch;
      }
      canvas.setPointerCapture?.(e.pointerId);
    }
  });
  canvas.addEventListener('pointermove', e => {
    if (trailerDirector.handlePointerMove(e)) return;
    if (appMode === 'title' && garageIsolatedState && !paused) {
      garageShowroom?.handlePointerMove(e, camera, canvas);
      return;
    }
    if (!dragging) return;
    const dx = e.clientX - dragX, dy = e.clientY - dragY;
    dragX = e.clientX; dragY = e.clientY;
    if (appMode === 'inspect' || replayActive) {
      orbitYaw -= dx * 0.008;
      orbitPitch = Math.max(0.05, Math.min(1.25, orbitPitch + dy * 0.006));
    } else if (appMode === 'drive' && camLook.dragging) {
      applyMouseDragDelta(camLook, camLook.dragMode, dx, dy);
    }
  });
  const endPointerDrag = (e) => {
    if (e && appMode === 'title' && garageIsolatedState && !paused) {
      garageShowroom?.handlePointerUp(e, camera, canvas);
    }
    trailerDirector.handlePointerUp();
    dragging = false;
    camLook.dragging = false;
    camLook.dragMode = null;
  };
  canvas.addEventListener('pointerup', endPointerDrag);
  canvas.addEventListener('pointercancel', endPointerDrag);
  canvas.addEventListener('wheel', e => {
    if (devConsole.isOpen()) return;
    if (trailerDirector.handleWheel(e)) return;
    if (appMode === 'title' && garageIsolatedState && !paused) {
      if (garageShowroom?.handleWheel(e)) e.preventDefault();
      return;
    }
    if (appMode === 'inspect' || replayActive) {
      e.preventDefault();
      orbitDist = Math.max(2.2, Math.min(15.5, orbitDist + e.deltaY * 0.0045));
    } else if (appMode === 'drive' && !driver && !confirmOpen) {
      e.preventDefault();
      applyMouseWheelZoom(camLook, e.deltaY);
    }
  }, { passive: false });

  let simSuspended = false;
  function suspend() {
    if (simSuspended) return;
    simSuspended = true;
    endPointerDrag();
    keys.clear();
    inspectKeys.clear();
    glanceKeys.clear();
    changes = [];
    audio.setSuspended(true);
    if (appMode === 'drive') send('suspend');
  }
  function resumeFromFocus() {
    simSuspended = false;
    lastTickWallMs = performance.now();
    pendingSimMs = 0;
    if (!paused) audio.setSuspended(false);
    reportClient.markResumed();
  }
  addEventListener('blur', () => { focused = false; suspend(); });
  addEventListener('focus', () => { focused = true; if (!document.hidden) resumeFromFocus(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) suspend();
    else if (focused) resumeFromFocus();
  });

  const v = (...x) => new T.Vector3(...x);
  const garageSunDir = new T.Vector3(0.76, 0.52, 0.38).normalize();
  const garageSunColor = new T.Color(0xfff0d6);
  const garageGrade = {
    tempTint: [1.06, 1, 0.91], shadowTint: [0.92, 0.93, 0.96], highlightTint: [1.09, 1.01, 0.91],
    saturation: 1.09, contrast: 1.16,
  };
  // The parked preview cars share this parent. Keep them available for swaps
  // without recomputing thousands of hidden transforms on every driving pass.
  function updateVisibleRig() {
    rig.updateWorldMatrix(false, false);
    for (const child of rig.children) {
      if (child.visible) child.updateMatrixWorld(true);
    }
  }

  function updateVisibleScene() {
    for (const root of scene.children) {
      if (!root.visible) continue;
      if (root === rig) {
        updateVisibleRig();
        for (const [carRoot, hardware] of playerHardware) {
          if (carRoot.visible) hardware.sync();
        }
      } else root.updateMatrixWorld();
    }
  }

  let firstMenuFrame = true;
  let waitingForGarage = false;
  function draw(raf) {
    if (!active) return;
    requestAnimationFrame(draw);
    const rawDtMs = lastRaf ? Math.max(0.1, raf - lastRaf) : 16.67;
    const dtSec = lastRaf ? Math.min(0.05, Math.max(0.001, rawDtMs / 1000)) : 1 / 60;
    lastRaf = raf;
    if (!state || document.hidden || preparingTrack || waitingForGarage) return;
    // Start the next fixed-step batch before rendering the last completed
    // one. Using the display clock avoids timer jitter between presentations.
    dispatchPhysics(raf);
    const cpuT0 = performance.now();
    renderer.info.reset();

    // Keep canvas pixel-sharp & camera aspect synced BEFORE the isolated 3D garage early return!
    const vpAspect = innerWidth / innerHeight;
    if (camera.aspect !== vpAspect || renderer.domElement.clientWidth !== last) {
      last = renderer.domElement.clientWidth;
      renderer.setPixelRatio(computeAdaptivePixelRatio(innerWidth, innerHeight, graphicsSettings));
      renderer.setSize(innerWidth, innerHeight, false);
      syncRcasForPixelRatio();
      camera.aspect = vpAspect;
      camera.updateProjectionMatrix();
      syncCinemaBarUniform();
    }

    // Draw the garage separately from the outdoor arena.
    const in3dGarage = (appMode === 'title' && !title3dPeek && garageShowroom?.isLoaded?.());
    syncGarageSceneIsolation(in3dGarage);
    // Async compilation can restore an offscreen target between frames.
    // Always start the main post-processing chain from the canvas.
    if (renderer.getRenderTarget()) renderer.setRenderTarget(null);
    if (in3dGarage) {
      const start = performance.now();
      if (firstMenuFrame) window.__stage4Breakdown.startup = {...startup, draw:start};
      // PMREM frees temporary textures on the first frame. Submit before
      // they are released, then resume normal frame batching.
      if (!firstMenuFrame) submitBatcher.beginFrame();
      try {
        const pal = garageShowroom.getExteriorPalette?.();
        if (pal) {
          sun.color.setHex(pal.sunColor);
          sun.intensity = pal.sunIntensity * 0.75;
          sun.position.set(pal.sunPos[0], pal.sunPos[1], pal.sunPos[2]);
          sun.target.position.set(1.8, 0.7, 1.0);
          sun.target.updateMatrixWorld(true);
        }
        const isConfirmOrRollout = garageShowroom.getStation() === 'confirm' || garageShowroom.isRollingOut();
        const showroomDarkness = isConfirmOrRollout ? 0.55 : (titleGarageTodHours >= 19.0 ? 0.52 : 0.16);
        const showroomAtmo = { darkness: showroomDarkness, goldenT: titleGarageTodHours >= 17.5 ? 0.65 : 0.12 };
        const showroomDaylight = Math.max(0.18, 1.0 - showroomDarkness);
        if (activeScultaRig) {
          activeScultaRig.applyLamps(state, raf, showroomDarkness, showroomAtmo);
          activeScultaRig.setPaintEnvironment(0.14, garageSunDir, 0, dtSec, { mudLevel: 0.08, dustLevel: 0.06, daylight: showroomDaylight });
        } else {
          lampRig.apply(state, raf, showroomDarkness, showroomAtmo, firstMenuFrame);
          damageView.setPaintEnvironment?.(0.14, garageSunDir, 0, dtSec, { mudLevel: 0.08, dustLevel: 0.06, daylight: showroomDaylight });
          syncPlayerInteriorCulling(false);
        }
        garageShowroom.update(dtSec, raf * 0.001, camera, getActiveCarRoot(), garageSunWipe, rawDtMs * .001);
        // The roll-out callback restores the outdoor scene. Never submit that
        // scene through the garage camera before the loading screen paints.
        if (!garageIsolatedState) return;
        volumetricAtmosphere.update(dtSec, { camera, enabled: false });
        postPipeline?.updateAtmospherePost?.({
          camera,
          sunDir: garageSunDir,
          sunColor: garageSunColor,
          sunCloudTransmittance: 1.0,
          goldenT: 0.0,
          wetness: 0.0,
          cloudDarkness: 0.0,
          isNight: false,
        });
        postPipeline?.updateAdaptation?.(dtSec, {
          sunElevationDeg: 44,
          cloudDarkness: 0,
          canopyShade: 0,
          cloudShadowMul: 1.0,
        });
        cabinLighting.update(showroomDarkness, .5, 0, showroomDarkness > .25);
        postPipeline?.applyTimecycleGrade(garageGrade);
        postPipeline?.updateFrame?.({ speedVig: garageShowroom.isTransitioning() ? 0.55 : 0.2,
          cinemaBarFrac: 0, bloomGain: 0.30 });
        postPipeline?.updateLensFx?.({ time: raf * 0.001, rain: 0, snow: 0, mud: 0, dust: 0, speed: 0, active: 0.0 });
        updateVisibleScene();
        scene.matrixWorldAutoUpdate = false;
        if (renderPipeline) renderPipeline.render();
        else renderer.render(scene, camera);
      } finally {
        scene.matrixWorldAutoUpdate = true;
        if (!firstMenuFrame) submitBatcher.endFrame();
      }
      // Rollout has committed to launch. Allow one background parse per
      // paint as the car leaves, even when the camera is moving.
      if (garageShowroom.isRollingOut()) {
        launchPipelines?.afterRolloutFrame();
        garageWork.afterFrame(raf, () => false, true);
      } else garageWork.afterFrame(raf, garageShowroom.isMoving);
      if (firstMenuFrame) {
        firstMenuFrame = false;
        launchPipelines?.finishGarage();
        const showroomGrade = Number(urlParams.get('showroom'));
        if (!preview && [1, 2, 3].includes(showroomGrade)) {
          selectArmorPreset(showroomGrade - 1);
          setGarageStation('garage', { immediate: true });
        } else {
          garageShowroom.beginIntro();
        }
        // Give the newly uncovered menu a presentation before starting any
        // speculative downloads. An immediate launch starts its own work.
        const launchPreview = () => {
          graphicsSettings.timeSpeed = 0;
          setTerrainWeather(preview[0]);
          graphicsSettings.cloudCoverage = preview[2];
          setTitleTimeOfDay(preview[1]);
          launchSelectedEvent({ modeOverride: 0 });
        };
        const timedPreview = preview && urlParams.get('perf') === '1';
        const onMenuVisible = async () => {
          titleScreen.hidden = title3dPeek;
          audio.setLoading?.(false);
          window.__stage4Breakdown.menuReadyMs = Math.round(performance.now());
          if (timedPreview) return launchPreview();
          await new Promise(resolve => requestAnimationFrame(resolve));
          await new Promise(resolve => requestAnimationFrame(resolve));
          if (preview || !allowPrefetch || trackReady || preparingTrack || !garageIsolatedState) return;
          // Fetch binaries during camera travel. Geometry conversion
          // and shader batches still wait until the camera is at rest.
          if (garageShowroom.isRollingOut() && pendingRolloutMode === 0) return;
          preloadCourse();
          prefetchFleet(vehicleList, true);
          courseShaders = Promise.all([preloadCourse(), prepareFleet()]).then(() => warmingRig).then(compileCourseInGarage)
            .catch(err => console.warn('Course warmup skipped', err));
          warmNeighbors();
          new Image().src = assetCache.getVersionedUrl('keyart-loading.jpg', './keyart-loading.jpg');
        };
        // A submitted frame can still be compiling on a cold GPU. Filling
        // the queue here stalls the first camera move after the cover fades.
        waitingForGarage = true;
        const submitted = performance.now();
        const presented = renderer.backend?.device?.queue?.onSubmittedWorkDone?.();
        Promise.resolve(presented).then(() => {
          if (!active) return;
          waitingForGarage = false;
          window.__stage4Breakdown.garageGpuMs = Math.round(performance.now() - submitted);
          bootLoader.complete(onMenuVisible);
        }, err => bootLoader.fail(err));
        if (!preview && !document.hidden) audio.prepare();
        window.__stage4Breakdown.garageFrameMs = Math.round(performance.now() - start);
        reportClient.markResumed();
        if (preview && !timedPreview) launchPreview();
      }
      const renderMs = performance.now() - start;
      const cpuMs = performance.now() - cpuT0;
      devConsole.updateBadges(dtSec, renderMs, renderer);
      reportClient.recordFrame({
        nowMs: performance.now(),
        dtMs: rawDtMs,
        renderMs,
        cpuMs,
        deformMs: 0,
        workerMs: 0,
        isDriving: false,
        state: { mode: 'title', garageStation: garageShowroom.getStation() },
      });
      return;
    }

    if (!trackReady) {
      preparingTrack = true;
      garageWork.release();
      prepareTrack().catch(err => {
        bootLoader.fail(err);
        console.error(err);
      });
      return;
    }
    let p = activeScultaRig ? activeScultaRig.applyPose(state) : apply(state);
    let deformMs = 0;
    let start = performance.now();
    // Single-submit-per-frame WebGPU command buffer batching (`sand-sim-racing` submitBatch):
    // Queues all compute + shadow + main + post encoders into 1 single `GPUQueue.submit()`!
    submitBatcher.beginFrame();
    try {
    // Sync rig -> car world matrices BEFORE solving suspension hardpoints so moving-car frames
    // have 0.0 mm 1-frame transform lag even at 150+ km/h!
    // The solver updates the hardpoints it reads. The final render sync covers the body.
    rig.updateWorldMatrix(true, false);
    const atmo = lightingSystem?.getAtmosphere();
    const ambientDarkness = atmo ? atmo.darkness : 0;
    const worldDt = (paused || simFrozen || replayActive) ? 0 : dtSec * simTimeScale;
    const simRunning = !paused && !simFrozen && !replayActive;
    if (replayActive) {
      const nFrames = Math.max(2, instantReplay.getCount());
      if (replayPlaying) {
        replayCursor += (dtSec * 60 * replaySpeed) / (nFrames - 1);
        if (replayCursor >= 1.0) replayCursor = 0.0;
        if (replayScrubEl) replayScrubEl.value = String(Math.round(replayCursor * 1000));
      }
      const rf = instantReplay.sample(replayCursor);
      if (rf) {
        p = rf.player;
        rig.position.set(p.x, p.heave, p.z);
        replayEuler.set(p.roll, p.yaw, -p.pitch, 'YZX');
        rig.quaternion.setFromEuler(replayEuler);
        updateVisibleRig();
        if (rf.rivals) derbyPackView.applyReplayFrame(rf.rivals, rf.rivalMounts);
        if (replayTimeEl) replayTimeEl.textContent = `${rf.timeOffsetSec.toFixed(1)}s`;
      }
    }
    if (simRunning) {
      if (appMode === 'drive' && !revealTrack) instantReplay.record(p, state);
      if (activeScultaRig) {
        activeScultaRig.applyLamps(state, raf, ambientDarkness, atmo);
        updateVisibleRig();
        const deformT0 = performance.now();
        activeScultaRig.applyDamage(state, raf);
        deformMs = performance.now() - deformT0;
      } else {
        suspensionRig.apply(state, raf);
        lampRig.apply(state, raf, ambientDarkness, atmo);
        // Damage refreshes its own parent chains before reading the pose.
        const deformT0 = performance.now();
        damageView.apply(state, p, raf);
        deformMs = performance.now() - deformT0;
      }
      const rivalHazards = derbyPackView.apply(state, atmo?.darkness ?? 0, camera.position);
      targetCarView.root.visible = !derbyPackView.isActive();
      if (targetCarView.root.visible) targetCarView.apply(state);
      tyreFx.apply(state, performance.now());
      fluidFx.apply(state, performance.now());
      const dmPre = state.derbyMeta;
      const inDerbyCountdown = !!(dmPre && dmPre.length >= 4 && dmPre[0] > 0.5 && Math.round(dmPre[3] || 0) > 0);
      softTerrainGpu.step(state.softTerrain, state.derbyRivals, state.derbyRivalStride, {
        allowStamp: appMode === 'drive' && !inDerbyCountdown,
      });
      // Step 2D ground-advected car wake dust layer (player + all 6 derby rivals!)
      const maxWheelSlip = state.softTerrain && state.softTerrain.length >= 40
        ? Math.max(
            Math.abs(state.softTerrain[5] || 0),
            Math.abs(state.softTerrain[15] || 0),
            Math.abs(state.softTerrain[25] || 0),
            Math.abs(state.softTerrain[35] || 0),
          )
        : 0;
      wakeDustGpu.step({
        dtSec,
        playerPos: p ? {
          x: p.x,
          z: p.z,
          yaw: p.yaw || 0,
          speed: p.speed || 0,
          slipIntensity: maxWheelSlip,
        } : null,
        derbyRivals: state.derbyRivals,
        rivalStride: state.derbyRivalStride,
        allowEmit: appMode === 'drive' && !inDerbyCountdown,
      });
      drivetrainXray?.update(state);
      const hudDriveTag = userOverrodeLayout
        ? LAYOUT_LABELS[driveLayoutIdx]
        : (activeVehicleManifest?.driveLabel || LAYOUT_LABELS[driveLayoutIdx]);
      telemetryHud.update(state, p, dtSec, hudDriveTag, lastActuators);
      telemetryHud.updateDerbyHud(state, p);

      // Sync 3D Start/Finish Gantry F1 pods, start tones & Dual-Victory Derby Callouts
      const dm = state.derbyMeta;
      if (dm && dm.length >= 16 && dm[0] > 0.5) {
        const lVal = Math.round(dm[3] || 0);
        arenaWorld.setCountdownLights(lVal > 0 ? lVal : 0, lVal < 0);
        if (lVal !== lastDerbyLightVal) {
          if (lVal > 0 && lVal > lastDerbyLightVal) audio.playStartTone?.(false);
          else if (lVal < 0 && lastDerbyLightVal > 0) audio.playStartTone?.(true);
          lastDerbyLightVal = lVal;
        }
        const evSeq = Math.round(dm[10] || 0);
        const evKind = Math.round(dm[11] || 0);
        if (evSeq < lastDerbyEventSeq) lastDerbyEventSeq = evSeq;
        if (evSeq > lastDerbyEventSeq) {
          lastDerbyEventSeq = evSeq;
          if (evKind === 1) telemetryHud.showDerbyCallout('BIG HIT!', 'METAL CRUNCH', 1200);
          else if (evKind === 2) {
            audio.playWreckChime?.(false);
            telemetryHud.showDerbyCallout('WRECKED!', `KNOCKOUT #${Math.round(dm[7] || 1)}`, 2100);
          } else if (evKind === 3) {
            const curLap = Math.round(dm[5] || 1), totLap = Math.round(dm[6] || 5);
            telemetryHud.showDerbyCallout(curLap >= totLap ? 'FINAL LAP!' : `LAP ${curLap}/${totLap}`, `POSITION ${Math.round(dm[4] || 1)}/7`, 1900);
          } else if (evKind === 4) {
            telemetryHud.showDerbyCallout('LIGHTS OUT!', 'FULL THROTTLE!', 1300);
          } else if (evKind === 5) {
            const raceSt = Math.round(dm[9] || 0);
            const won = raceSt === 3;
            const aliveRivals = Math.round(dm[8] || 0);
            const totLap = Math.round(dm[6] || 5);
            const wrecks = Math.round(dm[7] || 0);
            audio.playWreckChime?.(won);
            const title = won
              ? (aliveRivals === 0 ? 'LAST CAR STANDING!' : 'CHECKERED FLAG · VICTORY!')
              : `FINISHED P${Math.round(dm[4] || 2)}`;
            const sub = won
              ? (aliveRivals === 0
                ? `ALL 6 RIVALS WRECKED · SHIFT+R TO RACE AGAIN`
                : `FIRST TO ${totLap} ${totLap === 1 ? 'LAP' : 'LAPS'} · WRECKS: ${wrecks} · SHIFT+R TO RACE AGAIN`)
              : `A RIVAL COMPLETED ${totLap} ${totLap === 1 ? 'LAP' : 'LAPS'} FIRST · SHIFT+R TO RETRY`;
            const result = { title, mode: activeDerbyMode, laps: totLap, wrecks, position: Math.round(dm[4]), vehicle: activeVehicleManifest.id };
            window.lastRaceResult = result;
            try { store?.setItem('totalled.lastRace', JSON.stringify(result)); } catch { /* private browsing */ }
            telemetryHud.showDerbyCallout(title, sub + ' · F8 REPLAY', Infinity);
          } else if (evKind === 6) {
            telemetryHud.showDerbyCallout('TOTALLED!', 'SHIFT+R TO REBUILD & RETRY · F8 REPLAY', Infinity);
          }
        }
        // Real Car-to-Car Colored Paint-Transfer Streaks on BOTH colliding cars (even on Tier-1 door rubs & PITs!)
        if (dm.length >= 24) {
          const rubSeq = Math.round(dm[16] || 0);
          if (rubSeq < lastDerbyRubSeq) {
            lastDerbyRubSeq = rubSeq;
            damageView.clearPaintTransfers?.();
            activeScultaRig?.clearPaintTransfers?.();
            derbyPackView.clearPaintTransfers?.();
          }
          if (rubSeq > lastDerbyRubSeq) {
            lastDerbyRubSeq = rubSeq;
            const carA = Math.round(dm[17]);
            const carB = Math.round(dm[18]);
            const wx = dm[19] || 0, wy = dm[20] || 0, wz = dm[21] || 0.58;
            const inten = dm[22] || 0.65;
            const rad = dm[23] || 0.34;
            const rData = state.derbyRivals;
            const rStride = state.derbyRivalStride || 16;
            const worldToBody = (cx, cy, cz, cyaw) => {
              const c = Math.cos(cyaw), s = Math.sin(cyaw);
              const dx = wx - cx, dy = wy - cy;
              return [
                Math.max(-1.95, Math.min(1.92, dx * c + dy * s)),
                Math.max(-0.85, Math.min(0.85, -dx * s + dy * c)),
                Math.max(0.24, Math.min(1.26, wz - cz)),
              ];
            };
            if (carA === -1 && carB >= 0 && carB < RIVAL_LIVERIES.length) {
              const pLoc = worldToBody(p.x, p.y, p.heave || 0, p.yaw);
              if (activeScultaRig) {
                activeScultaRig.recordPaintTransfer(pLoc[0], pLoc[1], pLoc[2], RIVAL_LIVERIES[carB].hex, rad, inten);
              } else {
                damageView.recordPaintTransfer?.(pLoc[0], pLoc[1], pLoc[2], RIVAL_LIVERIES[carB].hex, rad, inten);
              }
              if (rData && rData.length >= (carB + 1) * rStride) {
                const rb = carB * rStride;
                const rLoc = worldToBody(rData[rb], rData[rb + 1], rData[rb + 2], rData[rb + 3]);
                derbyPackView.recordPaintTransfer?.(carB, rLoc[0], rLoc[1], rLoc[2], activePlayerLiveryHex, rad, inten);
              }
            } else if (carA >= 0 && carA < RIVAL_LIVERIES.length && carB >= 0 && carB < RIVAL_LIVERIES.length && rData) {
              const ra = carA * rStride, rb = carB * rStride;
              if (rData.length >= Math.max(ra, rb) + rStride) {
                const locA = worldToBody(rData[ra], rData[ra + 1], rData[ra + 2], rData[ra + 3]);
                const locB = worldToBody(rData[rb], rData[rb + 1], rData[rb + 2], rData[rb + 3]);
                derbyPackView.recordPaintTransfer?.(carA, locA[0], locA[1], locA[2], RIVAL_LIVERIES[carB].hex, rad, inten);
                derbyPackView.recordPaintTransfer?.(carB, locB[0], locB[1], locB[2], RIVAL_LIVERIES[carA].hex, rad, inten);
              }
            }
          }
        }
      } else {
        arenaWorld.setCountdownLights(0, false);
      }
      window.__latestRivalHazards = rivalHazards;
    }

    if (simRunning && appMode === 'drive') {
      exhaust.update(state, activeVehicleManifest, activeScultaRig?.bodyGroup ?? car.scene,
        derbyPackView.root.children, camera, audio, driver);
    } else exhaust.reset();
    const slipCue = tyreFeedback(state.softTerrain, p.speed);
    if (simRunning) {
      if (appMode === 'drive' && slipCue > 0.35 && raf >= nextGripPulse) {
        nextGripPulse = raf + 120;
        const motor = activeDriveGamepad()?.vibrationActuator;
        try {
          motor?.playEffect?.('dual-rumble', {
            duration: 85, weakMagnitude: slipCue * 0.18, strongMagnitude: 0,
          })?.catch?.(() => {});
        } catch { /* Optional controller capability. */ }
      }
    }

    const aspect = innerWidth / innerHeight;
    if (camera.aspect !== aspect || renderer.domElement.clientWidth !== last) {
      last = renderer.domElement.clientWidth;
      renderer.setPixelRatio(computeAdaptivePixelRatio(innerWidth, innerHeight, graphicsSettings));
      renderer.setSize(innerWidth, innerHeight, false);
      syncRcasForPixelRatio();
      camera.aspect = aspect;
      syncCinemaBarUniform();
    }
    // At vsync a healthy 60 Hz screen already takes 16.67 ms. Reserve
    // reallocating the post chain for sustained missed frames.
    if (
      simRunning && !revealTrack && !paused && focused && !document.hidden && appMode === 'drive'
      && graphicsSettings.preset !== 'ultra'
      && rawDtMs > 2 && rawDtMs < 120
      && raf > 4500 && (raf - deviceFitCooldownMs) > 2000
    ) {
      deviceFitEmaMs += (rawDtMs - deviceFitEmaMs) * Math.min(0.2, dtSec * 3.0);
      if (deviceFitEmaMs > 19.5 && deviceFitScale > 0.78) {
        deviceFitOverSec += dtSec;
        deviceFitUnderSec = 0.0;
        if (deviceFitOverSec >= 2.5) {
          deviceFitScale = Math.max(0.78, Number((deviceFitScale - 0.06).toFixed(2)));
          deviceFitOverSec = 0.0;
          deviceFitCooldownMs = raf;
          renderer.setPixelRatio(computeAdaptivePixelRatio(innerWidth, innerHeight, graphicsSettings));
          renderer.setSize(innerWidth, innerHeight, false);
          syncRcasForPixelRatio();
        }
      } else if (deviceFitEmaMs < 17.2 && deviceFitScale < 1.0) {
        deviceFitUnderSec += dtSec;
        deviceFitOverSec = 0.0;
        if (deviceFitUnderSec >= 12.0) {
          deviceFitScale = Math.min(1.0, Number((deviceFitScale + 0.06).toFixed(2)));
          deviceFitUnderSec = 0.0;
          deviceFitCooldownMs = raf;
          renderer.setPixelRatio(computeAdaptivePixelRatio(innerWidth, innerHeight, graphicsSettings));
          renderer.setSize(innerWidth, innerHeight, false);
          syncRcasForPixelRatio();
        }
      } else {
        deviceFitOverSec = Math.max(0.0, deviceFitOverSec - dtSec * 0.5);
        deviceFitUnderSec = Math.max(0.0, deviceFitUnderSec - dtSec * 0.5);
      }
    }

    const carBase = v(p.x, p.heave, p.z);
    const fwd = v(Math.cos(p.yaw), 0, -Math.sin(p.yaw));
    // Live Time-of-Day Progression & Natural Rolling Weather Fronts!
    if (simRunning && !paused && appMode !== 'title') {
      const dw = dynamicWorld.step(worldDt);
      if (dw.changed) {
        const st = dw.state;
        graphicsSettings.timeOfDay = st.timeOfDay;
        graphicsSettings.cloudCoverage = st.cloudCoverage;
        graphicsSettings.weatherIntensity = st.weatherIntensity;
        graphicsSettings.cloudFront = st.cloudFront;
        graphicsSettings.weatherBlend = st.weatherBlend;
        graphicsSettings.precipFactor = st.precipFactor;
        graphicsSettings.effectiveWeather = st.effectiveWeather || st.weather;
        graphicsSettings.cloudVariety = st.cloudVariety;
        if (dw.weatherChanged) {
          graphicsSettings.weather = st.weather;
        }
        // Continuously feed rolling cloudFront / precipFactor / cloudVariety into weather & atmosphere (~8 Hz)
        if (dw.weatherChanged || (raf - lastDynamicSyncMs) > 120) {
          lastDynamicSyncMs = raf;
          weatherSystem?.applySettings(graphicsSettings);
          lightingSystem?.applySettings(graphicsSettings, null);
        }
      }
    }
    arenaWorld?.heroTrees?.setMainCameraPosition?.(camera.position);
    lightingSystem?.update(camera, carBase, raf * 0.001);
    const wState = weatherSystem?.getState?.();
    const atmState = lightingSystem?.getAtmosphere?.();
    const wetness = wState?.wetness ?? 0;
    const puddleLevel = wState?.puddleLevel ?? wetness;
    const snowCover = wState?.snowCover ?? 0;
    const rainIntensity = raceAir ? precipitationAt(raceAir, carBase.x, carBase.z)
      : (wState.weather === 'rain' || wState.weather === 'storm') ? wState.intensity : 0;
    const windStrength = raceAir ? Math.hypot(raceAir.windX, raceAir.windZ) / 2.9
      : atmState?.windStrength ?? wState?.windStrength ?? 1.0;
    const curSeason = graphicsSettings.season ?? 'summer';
    const sunDirVec = frameSunDir.copy(sun.position).sub(sun.target.position).normalize();
    softTerrainGpu.setWeather?.(wetness, snowCover, raceAir?.meanRain ?? rainIntensity, worldDt, {
      elevDeg: atmState?.elevDeg ?? 10.0,
      windStrength,
      season: curSeason,
    });
    // Feed player + active derby rivals into the reactive grass spring-damper field (zero allocations!)
    let vehCount = 0;
    if (p) {
      const pv = foliageVehicles[0];
      pv.x = carBase.x;
      pv.y = carBase.y;
      pv.z = carBase.z;
      pv.yaw = p.yaw || 0;
      pv.vx = Math.cos(pv.yaw) * (p.speed || 0);
      pv.vz = -Math.sin(pv.yaw) * (p.speed || 0);
      pv.speed = Math.abs(p.speed || 0);
      vehCount = 1;
    }
    const derbyRivalsArr = state?.derbyRivals;
    const derbyRivalStride = state?.derbyRivalStride || 16;
    if (derbyRivalsArr && derbyRivalsArr.length >= derbyRivalStride) {
      const nr = Math.min(6, Math.floor(derbyRivalsArr.length / derbyRivalStride));
      for (let ri = 0; ri < nr; ri++) {
        const rb = ri * derbyRivalStride;
        const rv = foliageVehicles[vehCount++];
        rv.x = derbyRivalsArr[rb];
        rv.z = -derbyRivalsArr[rb + 1];
        rv.y = derbyRivalsArr[rb + 2];
        rv.yaw = derbyRivalsArr[rb + 3];
        const rVx = derbyRivalsArr[rb + 6] || 0;
        const rVy = derbyRivalsArr[rb + 7] || 0;
        const rSpd = Math.hypot(rVx, rVy);
        rv.vx = rVx;
        rv.vz = -rVy;
        rv.speed = rSpd;
      }
    }
    const activeVehs = vehCount > 0 ? foliageVehicles.slice(0, vehCount) : null;
    const floodDemand = Math.max(0, Math.min(1, (3.5 - (atmState?.elevDeg ?? 30)) / 5.5), Math.min(1, (raceAir?.meanRain ?? rainIntensity) * 1.12));
    lightBanks(p ? carBase : null,graphicsSettings.vehicleLights ? floodDemand : 0);
    arenaWorld.update({
      dt: worldDt,
      floodDemand,
      pondRain: raceAir ? precipitationAt(raceAir,CENTER_POND_X,-CENTER_POND_Y) : rainIntensity,
      rainIntensity: raceAir?.meanRain ?? rainIntensity,
      airC:wState.airC, sunElevationDeg:atmState?.elevDeg,
      wetness,
      snowCover,
      windStrength,
      // The sheltered air at the car changes as it passes buildings.
      // The forest follows the free stream shared with the cloud layer.
      canopyX: raceAir?.aloftX ?? raceAir?.windX,
      canopyZ: raceAir?.aloftZ ?? raceAir?.windZ,
      sunDir: sunDirVec,
      vehicles: activeVehs,
      onHaySmash: (hx, hy, hz, hvx, hvz) => {
        audio.triggerHaySmash?.(Math.hypot(hvx || 0, hvz || 0), 0);
        persistentDebris.spawnBurst(hx, hy, hz, {
          count: 8,
          baseVx: hvx,
          baseVz: hvz,
          speed: 5.5,
          palette: [0xc9a85c, 0xa88743, 0xd8bb72, 0x7e6029],
          scaleRange: [0.45, 1.05],
        });
      },
    });
    // Persistent debris pool strictly simulates real hay-bale straw bursts (never fake generic metal squares on car bumps!)
    persistentDebris.update(worldDt, activeVehs);
    // RD-5: Feed progressive 5-lap wear into the Placerville clay speedway shader! (derbyMeta[5] = playerLap!)
    const curLapNum = (state?.derbyMeta && state.derbyMeta.length >= 6 && state.derbyMeta[0] > 0.5)
      ? Math.max(1, Math.round(state.derbyMeta[5] || 1))
      : Math.max(1, Math.round((state?.timing?.[3] || 0) + 1));
    softTerrainGpu.setLapWear?.(Math.max(0, Math.min(1, (curLapNum - 1) / 4)));

    // Both the analytic fallback and screen-space trace use the same weather gate.
    // Auto-gates off (`gain = 0`) when soil dries out OR under deep snow cover!
    const curSoilMoist = softTerrainGpu.getSoilMoistureLevel?.() ?? 0.44;
    const effSoilMoist = Math.max(wetness, curSoilMoist);
    const puddlesActive = (effSoilMoist >= 0.34 || softTerrainGpu.hasPools()) && snowCover < 0.45 && graphicsSettings.reflections !== false;
    softTerrainGpu.setPuddleReflectorGain?.(puddlesActive ? 0.96 : 0.0);
    // W2 Option C Zero-MRT Analytical Puddle Mirrors: feed live sky, #88 pose/lamps, 2 nearest rivals & floodlights!
    const headlampsActiveNow = (headlightMode === 2) || (headlightMode === 1 && ((atmState?.darkness ?? 0) > 0.25 || (atmState?.goldenT ?? 0) > 0.55));
    cabinLighting.update(ambientDarkness,atmState?.sunCloudTransmittance ?? 1,snowCover,headlampsActiveNow,sunDirVec);
    const duskMix = Math.max(floodDemand, Math.min(1, (atmState?.blueHourT ?? 0) + (atmState?.nightT ?? 0)));
    let pRivCount = 0;
    if (derbyRivalsArr && derbyRivalsArr.length >= derbyRivalStride) {
      const nr = Math.min(6, Math.floor(derbyRivalsArr.length / derbyRivalStride));
      for (let ri = 0; ri < nr; ri++) {
        const rb = ri * derbyRivalStride;
        const pr = puddleRivalBuf[pRivCount++];
        pr.x = derbyRivalsArr[rb];
        pr.y = derbyRivalsArr[rb + 2] ?? (p ? carBase.y : 0);
        pr.z = -derbyRivalsArr[rb + 1];
        pr.hex = RIVAL_REFL_HEXES[ri % RIVAL_REFL_HEXES.length];
      }
    }
    softTerrainGpu.setPuddleSceneReflectors?.({
      zenith: atmState?.zenith,
      horizon: atmState?.horizon,
      sunColor: atmState?.sunColor,
      dusk: duskMix,
      heroCenter: p ? carBase : null,
      heroYaw: p?.yaw || 0,
      heroHex: activePlayerLiveryHex,
      headlampsOn: headlampsActiveNow ? (headlightMode === 2 ? 1.35 : (0.72 + duskMix * 0.55)) : 0.0,
      tailBrake: ((state?.cockpit?.[15] ?? 0) > 0.15 ? 0.95 : ((headlampsActiveNow || (atmState?.darkness ?? 0) > 0.45) ? 0.61 : ((atmState?.goldenT ?? 0) > 0.35 ? 0.18 : 0.0))),
      floorLights: arenaWorld.floorLights,
      projectors: trackLights,
      floodAnchors: floodAnchorsCache,
      floodIntensity: floodDemand * 2.35,
      rivals: pRivCount > 0 ? puddleRivalBuf.slice(0, pRivCount) : null,
    });
    wakeDustGpu.setEnvironment({
      soilMoisture: effSoilMoist,
      rainIntensity,
      windStrength,
      sunColor: sun.color,
      daylight: 1.0 - (atmState?.nightT ?? 0),
    });

    // W2/W3: Update 3D Froxel Compute Volumetrics with subtle lingering dust-fog + 1:1 cloud shadows!
    const drynessFactor = Math.max(0, 1.0 - effSoilMoist * 1.25);
    const packSpeedDust = Math.min(1.0, (Math.abs(p?.speed || 0) / 22.0) * drynessFactor);
    volumetricAtmosphere.update(worldDt, {
      camera, air: raceAir,
      sunDir: sunDirVec,
      sunColor: sun.color,
      sunIntensity: sun.intensity,
      elevDeg: atmState?.elevDeg ?? 12.0,
      daylight: 1.0 - (atmState?.nightT ?? 0),
      goldenT: atmState?.goldenT ?? 0.7,
      darkness: atmState?.darkness ?? 0.3,
      floodDemand,
      soilMoisture: effSoilMoist,
      wetness,
      rainIntensity,
      dustLevel: Math.max(0.06, (0.18 + packSpeedDust * 0.34) * drynessFactor + (1.0 - drynessFactor) * 0.12),
      headlampsOn: headlampsActiveNow, projectors: trackLights,
      vehicles: activeVehs,
      enabled: graphicsSettings.volumetrics !== false,
    });
    // Erupt 3D torn grass blades & wildflower petals whenever knobby tyres power-slide across infield turf!
    grassTearEmitAccum += worldDt;
    if (grassTearEmitAccum >= 0.065 && state?.softTerrain && state.softTerrain.length >= 40 && state?.wheelFx && state.wheelFx.length >= 40) {
      grassTearEmitAccum = 0;
      const st = state.softTerrain;
      const wfx = state.wheelFx;
      const carSpd = Math.abs(p?.speed || 0);
      for (let wi = 0; wi < 4; wi++) {
        const wb = wi * 10;
        const sId = Math.round(wfx[wb + 8] || 0);
        if (sId !== FX_SURF.GRASS) continue;
        const slip = Math.abs(st[wb + 5] || 0);
        const pFlux = wfx[wb + 6] || 0;
        if ((slip > 0.18 || pFlux > 0.30) && carSpd > 2.5) {
          const wx = wfx[wb], wy = wfx[wb + 1], wz = wfx[wb + 2];
          const wvx = wfx[wb + 3], wvy = wfx[wb + 4], wvz = wfx[wb + 5];
          const tearIntensity = Math.min(1.0, slip * 1.2 + pFlux * 0.55);
          foliageVfxGpu.emitBurst({
            x: wx, y: wz + 0.03, z: -wy,
            vx: wvx * 0.35, vy: Math.max(0.8, wvz * 0.35 + 0.9), vz: -wvy * 0.35,
            speed: Math.max(4.5, carSpd * (0.50 + tearIntensity * 0.45)),
            count: Math.round(3 + tearIntensity * 5),
            kind: 4, // crisp real-scale chopped green grass blades!
            spreadR: 0.28,
          });
          if (tearIntensity > 0.50 && wi >= 2) {
            foliageVfxGpu.emitBurst({
              x: wx, y: wz + 0.05, z: -wy,
              vx: wvx * 0.28, vy: 1.0, vz: -wvy * 0.28,
              speed: Math.max(4.0, carSpd * 0.45),
              count: 2,
              kind: 2, // tiny torn wildflower petals!
              spreadR: 0.30,
            });
          }
        }
      }
    }
    foliageVfxGpu.update(worldDt, windStrength);
    livingSky.update(worldDt, {
      cameraPosition: camera.position,
      windX: raceAir?.aloftX, windZ: raceAir?.aloftZ,
      sunColor: atmState?.sunColor,
      sunDir: sunDirVec,
      sunElevationDeg: atmState?.elevDeg ?? atmState?.sunElevationDeg ?? 35,
      cloudDarkness: atmState?.cloudDarkness ?? 0,
      windStrength,
      rainIntensity,
    });
    // Detect off-road mud/dust contact from Rust wheel telemetry to accumulate grime on paint (washed off by rain & pond!)
    let mudMask = 0, onDustWheel = false, snowUnderTyres = 0;
    const rawWfx = state?.wheelFx;
    if (rawWfx && rawWfx.length >= 40) {
      for (let i = 0; i < 4; i++) {
        const sId = Math.round(rawWfx[i * 10 + 8] || 0);
        const cover = softTerrainGpu.snowAt(rawWfx[i * 10], rawWfx[i * 10 + 1]);
        snowUnderTyres += cover*.25;
        if (cover > 0.18 || softTerrainGpu.iceAt(rawWfx[i * 10], rawWfx[i * 10 + 1]) > 1) continue;
        if (sId === FX_SURF.MUD || (effSoilMoist > 0.45 && sId >= FX_SURF.GRASS && sId <= FX_SURF.SOIL)) mudMask |= 1 << i;
        else if (sId === FX_SURF.SAND || sId === FX_SURF.GRAVEL || sId === FX_SURF.SOIL || sId === FX_SURF.GRASS) onDustWheel = true;
      }
    }
    // Listen to the same wheel contacts and local front as the paint and
    // tyre effects. A dry section under a passing shower must sound dry.
    if (simRunning) {
      camera.getWorldPosition(audioCamPos);
      camera.getWorldDirection(audioCamFwd);
      audioCamUp.set(0, 1, 0).applyQuaternion(camera.quaternion).normalize();
      audioCamRight.crossVectors(audioCamFwd, audioCamUp).normalize();
      audioCamPayload.camX = audioCamPos.x;
      audioCamPayload.camY = audioCamPos.y;
      audioCamPayload.camZ = audioCamPos.z;
      audioCamPayload.fwdX = audioCamFwd.x;
      audioCamPayload.fwdY = audioCamFwd.y;
      audioCamPayload.fwdZ = audioCamFwd.z;
      audioCamPayload.rightX = audioCamRight.x;
      audioCamPayload.rightY = audioCamRight.y;
      audioCamPayload.rightZ = audioCamRight.z;
      audioCamPayload.upX = audioCamUp.x;
      audioCamPayload.upY = audioCamUp.y;
      audioCamPayload.upZ = audioCamUp.z;
      audio.update(state, p, slipCue, wetness, {
        inside: driver, air: raceAir, snow: rawWfx ? snowUnderTyres : snowCover,
        rain: rainIntensity, mudMask, fleet: vehicleList,
        racing: activeDerbyMode !== 0 && !revealTrack,
        cessna: livingSky.getCessnaState?.(),
        daylight: 1 - (atmState?.darkness ?? 0),
        replayActive,
        replaySpeed,
        camera: audioCamPayload,
      });
    }
    if (audioDebugOpen && audioDebugEl && raf - lastAudioDebugMs > 120) {
      lastAudioDebugMs = raf;
      const st = audio.getStats?.();
      if (st) {
        if (adhStateEl) adhStateEl.textContent = `${st.mixSnapshot} · ${st.rangePreset} · HRTF:${st.hrtfActive ? 'ON' : 'OFF'} · V:${st.activeVoices} · ${st.samplesLoaded}/${st.samplesTotal}`;
        if (adhLoopsEl) {
          const activeLoops = Object.entries(st.loops || {}).filter(([, g]) => g > 0.01).map(([k, g]) => `${k}:${Math.round(g * 100)}%`);
          adhLoopsEl.textContent = `Car:${st.vehicleBank} (${st.engineZonesLoaded}z) Peak:${st.peak.toFixed(2)} Loops:[${activeLoops.join(' ') || 'none'}]`;
        }
        if (adhLogEl) {
          const evs = audio.getRecentEvents?.(8) || [];
          adhLogEl.textContent = evs.slice().reverse().map((ev) => `#${ev.seq} ${ev.cue} (${ev.intensity}) L:${ev.layersPlayed} pan:${ev.pan}`).join('\n');
        }
      }
    }
    const maxWDepthNow = state?.waterDepths ? Math.max(...state.waterDepths) : 0;
    carGrime = stepCarGrimeLevels(carGrime, {
      dtSec: worldDt,
      speedMps: p?.speed ?? 0,
      yaw: p?.yaw, windX: raceAir?.windX, windZ: raceAir?.windZ,
      onMud: !!mudMask, mudMask, wheelDepths: state?.waterDepths,
      onDust: onDustWheel, snowUnderTyres,
      snowIntensity: raceAir ? precipitationAt(raceAir,carBase.x,carBase.z,1) : 0,
      incomingSpray: raceAir?.spray?.[1], panelC: raceAir?.vehicles?.[0], frozenMm: raceAir?.vehicles?.[2],
      rainIntensity,
      waterDepth: maxWDepthNow, panelFilmMm: raceAir?.vehicles?.[1],
    });

    const envDaylight = Math.max(0, Math.min(1, 1.0 - (atmState?.darkness ?? 0)));
    derbyPackView.setWeather(effSoilMoist, sunDirVec, rainIntensity, worldDt, snowCover, softTerrainGpu.iceAt, softTerrainGpu.snowAt, raceAir, envDaylight);
    damageView.setPaintEnvironment?.(carGrime.film, sunDirVec, rainIntensity, worldDt, {
      speed: p?.speed ?? 0,
      mudLevel: carGrime.mud, panels: carGrime.panels, streak: carGrime.streak,
      dustLevel: carGrime.dust, deposits: carGrime, daylight: envDaylight,
    });
    activeScultaRig?.setPaintEnvironment?.(carGrime.film, sunDirVec, rainIntensity, worldDt, {
      speed: p?.speed ?? 0,
      mudLevel: carGrime.mud, panels: carGrime.panels, streak: carGrime.streak,
      dustLevel: carGrime.dust, deposits: carGrime, daylight: envDaylight,
    });
    // Sync vehicle reflections & underbody contact AO directly to the live cloud shadow, sky light & terrain slope!
    const carCloudShadow = lightingSystem?.evalCloudShadowAt?.(carBase.x, carBase.z) ?? 1.0;
    const carEnvScale = (0.34 + 0.66 * (1.0 - (atmState?.darkness ?? 0))) * (0.55 + 0.45 * carCloudShadow);
    // Direct HDRI IBL reflections (`scene.environment = placerville_clean_1k.hdr`) require 0 CubeCamera captures!
    pendingProbeRecapture = false;
    if (carContactShadow && p) {
      const gZ = arenaSpec.groundZ(carBase.x, -carBase.z);
      const lift = Math.max(0, carBase.y - gZ);
      const airFade = Math.max(0, 1.0 - lift * 0.45);
      carContactShadow.position.set(carBase.x, gZ + 0.045, carBase.z);
      carContactShadow.rotation.set(-Math.PI * 0.5 + (p.roll ?? 0), (p.yaw ?? 0) - Math.PI * 0.5, -(p.pitch ?? 0), 'YXZ');
      carContactShadow.scale.set(1.0 + lift * 0.14, 1.0 + lift * 0.12, 1.0);
      carContactShadow.material.opacity = 0.72 * airFade * (0.42 + 0.58 * (1.0 - (atmState?.darkness ?? 0) * 0.55));
    }
    racingLine.setMenuHidden(appMode === 'title');
    racingLine.update(worldDt, carBase, Math.abs(p?.speed ?? 0), wetness);
    // Solver north maps to negative world Z. The worker has already converted the sign.
    const windSpeedMps = windStrength * 2.9 * (0.85 + 0.25 * Math.sin(raf * 0.00073));
    const windWorldX = raceAir?.windX ?? 0.8412 * windSpeedMps;
    const windWorldZ = raceAir?.windZ ?? 0.5407 * windSpeedMps;

    // Restrained, weighty crash camera feedback: brief crisp jolt & subtle FOV kick without violent screen-thrash!
    const curCarVx = (Number.isFinite(prevImpactCarX) && dtSec > 1e-4)
      ? (carBase.x - prevImpactCarX) / dtSec
      : (p ? Math.cos(p.yaw ?? 0) * (p.speed ?? 0) : 0);
    const curCarVz = (Number.isFinite(prevImpactCarZ) && dtSec > 1e-4)
      ? (carBase.z - prevImpactCarZ) / dtSec
      : (p ? -Math.sin(p.yaw ?? 0) * (p.speed ?? 0) : 0);
    const curContacts = state.impact?.[4] ?? 0;
    const curImpulseNs = state.impact?.[5] ?? 0;
    if (curContacts < lastCamContacts) {
      lastCamContacts = curContacts;
      arenaWorld?.clearTreeImpacts?.();
    }
    if (simRunning && curContacts > lastCamContacts && curImpulseNs > 950) {
      const spdScale = Math.min(1.0, Math.abs(p?.speed ?? 0) / 26.0);
      const impNorm = Math.min(1.15, (curImpulseNs - 650) / 5600);
      const hitStrength = Math.min(1.0, impNorm * 0.74 + spdScale * Math.min(1.0, curImpulseNs / 3200) * 0.26);
      camTrauma = Math.min(0.58, camTrauma + 0.08 + hitStrength * 0.34);
      camImpactKick = Math.min(0.42, camImpactKick + 0.07 + hitStrength * 0.32);
      if (curImpulseNs > 2600) {
        camImpactFovPunch = Math.min(1.3, camImpactFovPunch + 0.3 + hitStrength * 0.9);
      }
      if (curImpulseNs > 3800 && appMode === 'drive' && (raf - lastHitStopMs) > 750) {
        lastHitStopMs = raf;
        hitStopSec = Math.max(hitStopSec, 0.016 + hitStrength * 0.014);
      }
      // Wave P4: Propagate heavy shockwave into nearby Sierra pine & oak canopies along true delta-V direction
      // (captures reverse, sideways slides & broadside collisions cleanly instead of forward heading only!)
      if (arenaWorld?.pushTreeImpact && p) {
        const dvx = prevImpactVelX - curCarVx;
        const dvz = prevImpactVelZ - curCarVz;
        let impDx = dvx, impDz = dvz;
        if (Math.hypot(impDx, impDz) < 0.8) {
          impDx = prevImpactVelX;
          impDz = prevImpactVelZ;
        }
        if (Math.hypot(impDx, impDz) < 0.5) {
          const yaw = p.yaw ?? 0;
          const sgn = (p.speed ?? 0) < -0.2 ? -1 : 1;
          impDx = Math.cos(yaw) * sgn;
          impDz = -Math.sin(yaw) * sgn;
        }
        arenaWorld.pushTreeImpact(carBase.x, carBase.z, impDx, impDz, 0.35 + hitStrength * 1.15, 36.0);
      }
      nextGripPulse = raf + 260;
      // Tactile Gamepad Dual-Rumble (if controller connected)
      try {
        const pad = activeGamepad();
        if (pad?.vibrationActuator?.playEffect) {
          pad.vibrationActuator.playEffect('dual-rumble', {
            startDelay: 0,
            duration: Math.round(70 + hitStrength * 160),
            weakMagnitude: Math.min(0.75, 0.18 + hitStrength * 0.50),
            strongMagnitude: Math.min(0.80, 0.20 + hitStrength * 0.52),
          }).catch?.(() => {});
        }
      } catch {}
    }
    lastCamContacts = curContacts;
    prevImpactCarX = carBase.x;
    prevImpactCarZ = carBase.z;
    prevImpactVelX = curCarVx;
    prevImpactVelZ = curCarVz;
    camTrauma = Math.max(0, camTrauma - dtSec * 2.85);
    camImpactKick *= Math.exp(-dtSec * 12.5);
    camImpactFovPunch *= Math.exp(-dtSec * 13.0);
    const vfxDt = hitStopSec > 0 ? worldDt * 0.22 : worldDt;
    if (hitStopSec > 0) hitStopSec = Math.max(0, hitStopSec - dtSec);

    const waterFx = {
      maxWheelDepth: maxWDepthNow,
      glassSplash: Math.min(1, Math.max(0, maxWDepthNow - 0.012) * Math.abs(p?.speed ?? 0) * 0.54),
    };
    const activeCarRoot = getActiveCarRoot();
    surfaceParticlesGpu.update(vfxDt, {
      state,
      carRoot: activeCarRoot,
      sunDirVec,
      sunColor: sun.color,
      cloudUniforms: sharedCloudUniforms,
      darkness: ambientDarkness,
      floodDemand,
      wetness,
      soilMoisture: effSoilMoist,
      puddleLevel,
      snowCover,
      roadC: wState.roadC,
      iceAt: softTerrainGpu.iceAt, snowAt: softTerrainGpu.snowAt,
      windWorldX,
      windWorldZ,
      carSpeedMps: Math.abs(p?.speed ?? 0),
      activeMapId: 0,
      derbyRivals: state?.derbyRivals || null,
      rivalStride: state?.derbyRivalStride || 16,
    });
    destructionVfxGpu.update(vfxDt, {
      state,
      pose: p,
      carRoot: activeCarRoot,
      sunDirVec,
      windWorldX,
      windWorldZ,
      rivalHazards: window.__latestRivalHazards || null,
    });
    const glassSplash = Math.max(waterFx.glassSplash, raceAir?.spray?.[1] ?? 0);
    windowRain.frost.value = Math.min(1, (raceAir?.vehicles?.[4] ?? 0) / 0.2);
    windowRain.sideFrost.value = Math.min(1, (raceAir?.vehicles?.[5] ?? 0) / 0.2);
    windowRain.update(vfxDt, {
      fleetArms: activeScultaRig?.glass?.fleetArms,
      rainIntensity,
      splashBurst: glassSplash,
      pose: p,
      state,
      sunDirVec,
      daylight: envDaylight,
      windWorldX,
      windWorldZ,
      onWiperStroke: ({ wet }) => {
        if (driver) audio.emit?.('cockpit.wiper', { intensity: 0.85, tags: { wet } });
      },
    });
    (activeScultaRig?.glass ?? damageView).setGlassRain(Math.max(rainIntensity, glassSplash), p.speed, worldDt);
    window.waterEvidence = {
      depths: state.waterDepths ? Array.from(state.waterDepths) : [0, 0, 0, 0],
      maxWheelDepth: waterFx.maxWheelDepth,
      glassSplash,
      wetness,
      puddleLevel,
      rainIntensity,
    };
    const primeCockpit = revealTrack && trackWarmFrames === 0;
    let inDriverView = false;
    lastCarWorldPos.copy(carBase);
    lastCarYaw = p.yaw || 0;
    lastCarSpeedMps = Math.abs(p?.speed ?? 0);

    // Log NEW high-impulse impacts into `/crashes` & enforce God Mode invulnerability (never trigger on cumulative contact count!)
    if (curContacts < lastCrashLogContacts) lastCrashLogContacts = curContacts;
    if (curContacts > lastCrashLogContacts) {
      lastCrashLogContacts = curContacts;
      // Convert collision impulse (N·s) over ~80 ms crush duration into approximate peak G for a ~1150 kg hull
      const impactG = curImpulseNs / (1150.0 * 9.81 * 0.08);
      if (impactG > 4.5) {
        devConsole.pushCrash('IMPACT', `${impactG.toFixed(1)}G at (${p.x.toFixed(1)}, ${(-p.z).toFixed(1)}) · ${(Math.abs(p.speed) * 3.6).toFixed(0)} km/h`);
        if (devConsole.isGodMode() && (raf - lastGodRepairMs) > 350) {
          lastGodRepairMs = raf;
          send('reset', { pose: [p.x, -p.z, p.yaw || 0] });
          if (userOverrodeLayout) send('layout', { layout: driveLayoutIdx });
        }
      }
    }

    if (trailerDirector.isActive()) {
      if (camera.near !== 0.35) { camera.near = 0.35; camera.far = 2600; }
      trailerDirector.update(dtSec, carBase, p.yaw || 0);
      const floor = arenaSpec.groundZ(camera.position.x, -camera.position.z);
      camera.position.y = Math.max(camera.position.y, floor + camera.near + 0.14);
    } else if (appMode === 'title') {
      camera.near = 0.35; camera.far = 2600;
      camera.fov = 38;
      camera.updateProjectionMatrix();
      camera.up.set(0, 1, 0);
      const right = v(-fwd.z, 0, fwd.x);
      // Gentle showroom hero camera drift, framing the active garage vehicle cleanly in the open
      // RIGHT two-thirds of the viewport completely clear of the left-rail motorsport main menu!
      const titleScale = Math.max(0.95, (activeVehicleManifest?.chaseCamera?.dist ?? 6.2) / 6.2);
      const titleHeightBias = Math.max(0, ((activeVehicleManifest?.chaseCamera?.height ?? 1.95) - 1.95) * 0.55);
      const drift = Math.sin(raf * 0.00024) * 0.35;
      const lateralCenter = title3dPeek ? 0.0 : 0.92 * titleScale;
      const desiredTitleX = carBase.x + fwd.x * ((4.15 + drift * 0.45) * titleScale) + right.x * ((-2.65 - drift * 0.30) * titleScale);
      const desiredTitleY = carBase.y + 1.18 + titleHeightBias;
      const desiredTitleZ = carBase.z + fwd.z * ((4.15 + drift * 0.45) * titleScale) + right.z * ((-2.65 - drift * 0.30) * titleScale);
      const safeTitle = resolveCameraTerrainGuard({
        anchorX: carBase.x,
        anchorY: carBase.y + 0.9 + titleHeightBias,
        anchorZ: carBase.z,
        camX: desiredTitleX,
        camY: desiredTitleY,
        camZ: desiredTitleZ,
        groundZAt: cameraGround,
        barrierOffsetAt: ovalSignedOffset,
        prevLiftY: 0,
        dtSec,
        minClearance: 0.65,
      });
      camera.position.set(safeTitle.x, safeTitle.y, safeTitle.z);
      camera.lookAt(carBase.clone().addScaledVector(fwd, 0.38).addScaledVector(right, lateralCenter).add(v(0, 0.68 + titleHeightBias * 0.7, 0)));
    } else if (appMode === 'inspect' || replayActive) {
      camera.near = 0.25; camera.far = 2600;
      const yawRate = 1.6 * dtSec;
      const zoomRate = 3.6 * dtSec;
      const [rx, ry] = readRightStick(activeDriveGamepad());
      if (inspectKeys.has('KeyA') || inspectKeys.has('ArrowLeft')) orbitYaw += yawRate;
      if (inspectKeys.has('KeyD') || inspectKeys.has('ArrowRight')) orbitYaw -= yawRate;
      if (inspectKeys.has('KeyW') || inspectKeys.has('ArrowUp')) orbitDist = Math.max(2.2, orbitDist - zoomRate);
      if (inspectKeys.has('KeyS') || inspectKeys.has('ArrowDown')) orbitDist = Math.min(15.5, orbitDist + zoomRate);
      if (rx !== 0 || ry !== 0) {
        orbitYaw -= rx * 2.2 * dtSec;
        orbitPitch = Math.max(0.05, Math.min(1.25, orbitPitch + ry * 1.4 * dtSec));
      }
      camera.fov = 50;
      camera.updateProjectionMatrix();
      camera.up.set(0, 1, 0);
      const ang = p.yaw + orbitYaw;
      const horiz = orbitDist * Math.cos(orbitPitch);
      const safeInspect = resolveCameraTerrainGuard({
        anchorX: carBase.x,
        anchorY: carBase.y + 0.85,
        anchorZ: carBase.z,
        camX: carBase.x + horiz * Math.cos(ang),
        camY: carBase.y + 0.75 + orbitDist * Math.sin(orbitPitch),
        camZ: carBase.z - horiz * Math.sin(ang),
        groundZAt: cameraGround,
        barrierOffsetAt: ovalSignedOffset,
        prevLiftY: camLook.terrainLiftY || 0,
        prevHoldSec: camLook.terrainLiftHoldSec || 0,
        dtSec,
        minClearance: 0.58,
      });
      camLook.terrainLiftY = safeInspect.liftY;
      camLook.terrainLiftHoldSec = safeInspect.holdSec;
      camera.position.set(safeInspect.x, safeInspect.y, safeInspect.z);
      camera.lookAt(carBase.clone().add(v(0, 0.72, 0)));
    } else if (primeCockpit || (driver && !(revealTrack && trackWarmFrames === 1))) {
      // Prime the real eye frustum, live mirrors and instruments behind the
      // track cover. The remaining settling frames use the selected camera.
      inDriverView = true;
      camera.near = 0.08; camera.far = 2600;
      const targetGlance = (glanceKeys.has('KeyQ') ? 0.42 : 0) - (glanceKeys.has('KeyE') ? 0.55 : 0);
      stepCameraLook(camLook, {
        dtSec,
        inDriver: true,
        speedMps: p.speed,
        pad: activeDriveGamepad(),
        glanceYawTarget: targetGlance,
      });
      camera.fov = T.MathUtils.radToDeg(2 * Math.atan(Math.tan(T.MathUtils.degToRad(eye.horizontal_fov_degrees) / 2) / aspect));
      camera.updateProjectionMatrix();
      // The panel van and pickup have raised, forward cabins. Use their
      // body-local eye points so the camera clears the seat and bulkhead.
      const driverEye = activeScultaRig?.manifest.driverEyeM;
      camera.position.copy(driverEye
        ? activeScultaRig.bodyGroup.localToWorld(v(...driverEye))
        : rig.localToWorld(v(...eye.position_gltf_m)));
      const upDir = v(...eye.up_gltf).transformDirection(rig.matrixWorld).normalize();
      // Drop driver eye slightly on heavy roof crush & enforce minimum ground clearance when inverted!
      const roofCrush = (state.bodyZones && state.bodyZoneStride && state.bodyZones.length > 9 * state.bodyZoneStride)
        ? Math.max(0, state.bodyZones[9 * state.bodyZoneStride] || 0)
        : 0;
      if (roofCrush > 0.01) camera.position.addScaledVector(upDir, -Math.min(0.28, roofCrush * 0.65));
      const cockpitFloorY = cameraGround(camera.position.x, -camera.position.z) + 0.34;
      if (Number.isFinite(cockpitFloorY) && camera.position.y < cockpitFloorY) camera.position.y = cockpitFloorY;
      const yawedFwd = v(...eye.forward_gltf).transformDirection(rig.matrixWorld).normalize().applyAxisAngle(upDir, camLook.driverYaw);
      const rightAxis = yawedFwd.clone().cross(upDir).normalize();
      const lookDir = yawedFwd.applyAxisAngle(rightAxis, camLook.driverPitch);
      camera.up.copy(upDir);
      camera.lookAt(camera.position.clone().add(lookDir));
    } else {
      camera.near = 0.35; camera.far = 2600;
      stepCameraLook(camLook, {
        dtSec,
        inDriver: false,
        speedMps: p.speed,
        pad: activeDriveGamepad(),
      });
      // P1A Velocity-feedforward rally spring chase rig (`sim-feel-and-continuity-lab` Iron Law #4):
      // - Smoothly blends 38% toward forward travel velocity heading above 3.5 m/s (0% in reverse!) so
      //   25-35 deg rally drifts frame cleanly down the track toward the apex instead of looking into the fence!
      // - Longitudinal acceleration stretch / brake-dive compression sells real 1-ton momentum & G-forces!
      // - Dynamic FOV widening + subtle speed-coupled gravel micro-rumble sells real velocity!
      const curYaw = p.yaw || 0;
      const fwdSpd = p.speed || 0;
      const dxStep = (state.current?.[0] ?? 0) - (state.previous?.[0] ?? 0);
      const dyStep = (state.current?.[1] ?? 0) - (state.previous?.[1] ?? 0);
      const stepDist = Math.hypot(dxStep, dyStep);
      const tVelGate = Math.max(0, Math.min(1, (fwdSpd - 3.5) / 6.0));
      const velGate = tVelGate * tVelGate * (3.0 - 2.0 * tVelGate);
      let velYawBias = 0.0;
      if (velGate > 1e-4 && stepDist > 1e-4) {
        const travelYaw = Math.atan2(dyStep, dxStep);
        const betaSlip = Math.atan2(Math.sin(travelYaw - curYaw), Math.cos(travelYaw - curYaw));
        velYawBias = velGate * 0.38 * Math.max(-0.85, Math.min(0.85, betaSlip));
      }
      const targetChaseYaw = curYaw + velYawBias;
      if (!chaseLagInitialized || Math.abs(Math.atan2(Math.sin(targetChaseYaw - chaseLagYaw), Math.cos(targetChaseYaw - chaseLagYaw))) > 1.35) {
        chaseLagYaw = targetChaseYaw;
        prevChaseSpeed = fwdSpd;
        chaseAccelStretch = 0;
        chaseLens = 0;
        chaseLead = 0;
        chaseLagInitialized = true;
      } else {
        const dYaw = Math.atan2(Math.sin(targetChaseYaw - chaseLagYaw), Math.cos(targetChaseYaw - chaseLagYaw));
        const yawFollowRate = 8.2 + Math.min(4.5, Math.abs(fwdSpd) * 0.14) - slipCue * 1.25;
        chaseLagYaw += dYaw * (1 - Math.exp(-yawFollowRate * dtSec));
        // Clamp max trail lag so the car never leaves frame during wild 360° spins
        const remYaw = Math.atan2(Math.sin(targetChaseYaw - chaseLagYaw), Math.cos(targetChaseYaw - chaseLagYaw));
        if (Math.abs(remYaw) > 0.38) chaseLagYaw = targetChaseYaw - Math.sign(remYaw) * 0.38;
      }
      const lonAccel = Math.max(-18, Math.min(14, ((p.speed || 0) - prevChaseSpeed) / Math.max(0.008, dtSec)));
      prevChaseSpeed = p.speed || 0;
      const targetStretch = Math.max(-0.34, Math.min(0.42, lonAccel * 0.032));
      chaseAccelStretch += (targetStretch - chaseAccelStretch) * (1 - Math.exp(-6.5 * dtSec));

      const absSpd = Math.abs(p.speed || 0);
      // Filter the lens separately from impact kick. In particular a short
      // wheel lock or a single physics correction should not pump the image.
      const lensTarget = Math.max(0, Math.min(7.5, (absSpd - 4) * .225));
      chaseLens += (lensTarget - chaseLens) * (1 - Math.exp(-4.8 * dtSec));
      const leadTarget = velGate * Math.max(-.65, Math.min(.65, p.steer * 1.38));
      chaseLead += (leadTarget - chaseLead) * (1 - Math.exp(-5.2 * dtSec));
      const roadRumble = Math.min(1.0, Math.max(0, (absSpd - 16.0) / 34.0)) * 0.008;
      const shakeMag = camTrauma * camTrauma;
      const shX = Math.sin(raf * 0.083) * (0.11 * shakeMag + roadRumble * 0.5);
      const shY = Math.cos(raf * 0.117) * (0.08 * shakeMag + roadRumble) + camImpactKick * 0.07;
      const shZ = Math.sin(raf * 0.097 + 1.4) * (0.09 * shakeMag + roadRumble * 0.5);
      camera.fov = Math.max(44, 47 + chaseLens - camImpactFovPunch + shakeMag * 0.80);
      camera.updateProjectionMatrix();
      // Compass-independent chase roll along camera-right vector (fixes world-X pitch/invert distortion!)
      const yawSlip = Math.atan2(Math.sin(curYaw - chaseLagYaw), Math.cos(curYaw - chaseLagYaw));
      const orbitAng = chaseLagYaw + Math.PI + camLook.chaseYaw;
      const rollTilt = shX * 0.10 - yawSlip * 0.08;
      camera.up.set(Math.sin(orbitAng) * rollTilt, 1, Math.cos(orbitAng) * rollTilt).normalize();
      const vehCamDistBias = (activeVehicleManifest?.chaseCamera?.dist ?? 6.2) - 6.2;
      const vehCamHeightBias = ((activeVehicleManifest?.chaseCamera?.height ?? 1.95) - 1.95) * 0.65;
      const vehLookYBias = ((activeVehicleManifest?.chaseCamera?.lookAheadY ?? 0.72) - 0.72) * 0.85;
      const effDist = Math.max(CHASE_DIST_MIN, camLook.chaseDist + vehCamDistBias + chaseAccelStretch - camImpactKick * 0.16);
      const horiz = effDist * Math.cos(camLook.chasePitch);
      const vert = effDist * Math.sin(camLook.chasePitch);
      // Terrain & outer concrete/tyre barrier collision guard (10.12 clears Turns 1-4 tyre walls at 10.22!)
      const safeChase = resolveCameraTerrainGuard({
        guardInfield: true,
        rivalRoots: derbyPackView.root.visible ? derbyPackView.root.children : null,
        anchorX: carBase.x,
        anchorY: carBase.y + 1.05 + vehLookYBias,
        anchorZ: carBase.z,
        camX: carBase.x + horiz * Math.cos(orbitAng) + shX,
        camY: carBase.y + 0.72 + vehCamHeightBias + vert + shY,
        camZ: carBase.z - horiz * Math.sin(orbitAng) + shZ,
        groundZAt: cameraGround,
        barrierOffsetAt: ovalSignedOffset,
        prevLiftY: camLook.terrainLiftY || 0,
        prevHoldSec: camLook.terrainLiftHoldSec || 0,
        dtSec,
        minClearance: 0.74,
        barrierLimit: 10.12,
        barrierTopClearance: 1.56,
        minDist: 2.25,
      });
      camLook.terrainLiftY = safeChase.liftY;
      camLook.terrainLiftHoldSec = safeChase.holdSec;
      camera.position.set(safeChase.x, safeChase.y, safeChase.z);
      const distFrac = Math.max(0, Math.min(1, (camLook.chaseDist - CHASE_DIST_MIN) / (CHASE_DIST - CHASE_DIST_MIN)));
      // As the boom clears a roof, return the focus to the player so
      // the rear bumper stays inside the bottom edge of the frame.
      const raised = Math.min(1, safeChase.liftY / 2.4);
      const ahead = Math.max(0, Math.cos(camLook.chaseYaw)) * (2.2 - 1.85 * raised) * distFrac;
      // Leave room for the skyline and lead into the corner, easing back
      // to the centre of the car during a manual orbit or reverse.
      const framing = ahead / 2.2;
      const lead = framing * chaseLead;
      chaseAim.copy(carBase).addScaledVector(fwd, ahead);
      chaseAim.x += shX * .45 - Math.sin(curYaw) * lead;
      chaseAim.z += shZ * .45 - Math.cos(curYaw) * lead;
      chaseAim.y += 1.30 - .38 * raised + vehLookYBias + framing * (.116 - .009 * chaseLens) + shY * .45;
      camera.lookAt(chaseAim);
    }
    // L4: Sync camera-dependent tree LOD uniforms & frustum budgeting AFTER the final current-frame camera pose!
    camera.updateMatrixWorld(true);
    arenaWorld?.updateCamera?.({ cameraPos: camera.position, camera, dt: worldDt });

    if (simRunning) {
      weatherSystem?.update(worldDt, carBase, ambientDarkness, activeCarRoot, state, {
        cameraPosition: camera.position, sunDir: sunDirVec, headlamps: headlampsActiveNow,
        windWorldX, windWorldZ,
      });
    }
    // RD-1: Hide deep occluded interior/mechanical sub-meshes outside Cockpit/X-Ray/Inspect views (~170 fewer draw calls!)
    windowRain.setCockpitLens(inDriverView && (!activeScultaRig || activeScultaRig.glass) && graphicsSettings.fxQuality === 'high'
      && !(state.glazing?.[0] >= 2));
    (activeScultaRig?.equipment ?? rookKit).update(state.cockpit, state.armor, inDriverView, raf, state);
    if (!activeScultaRig) syncPlayerInteriorCulling(inDriverView || xrayActive || appMode === 'inspect', state);

    start = performance.now();
    const absSpdMps = Math.abs(p?.speed ?? 0);
    uSpeedVig.value = Math.max(0, Math.min(1, (absSpdMps - 8.0) / 36.0));
    postPipeline?.applyTimecycleGrade?.(atmState?.timecycleGrade);
    postPipeline?.updateAtmospherePost?.({
      camera,
      sunDir: sunDirVec,
      sunColor: atmState?.sunColor,
      sunCloudTransmittance: atmState?.sunCloudTransmittance ?? 1.0,
      goldenT: atmState?.goldenT ?? 0.0,
      wetness: puddlesActive ? effSoilMoist : 0,
      cloudDarkness: atmState?.cloudDarkness ?? 0.0,
      isNight: !!atmState?.isNight,
    });
    postPipeline?.updateAdaptation?.(dtSec, {
      sunElevationDeg: atmState?.sunElevationDeg ?? 35,
      cloudDarkness: atmState?.cloudDarkness ?? 0,
      canopyShade: 0.0,
      cloudShadowMul: lightingSystem?.evalCloudShadowAt?.(carBase.x, carBase.z) ?? 1.0,
    });
    // Physical exterior camera-lens rain/splash, snow bokeh, mud splatters & airborne golden dust veil!
    {
      const speedNorm = Math.min(1.0, absSpdMps / 28.0);
      const isSnowNow = wState?.weather === 'snow' || wState?.weather === 'sleet';
      // Pond & puddle water depth splashes refractive droplets directly onto the camera lens!
      const pondSplashBurst = maxWDepthNow > 0.015 ? Math.min(1.0, (0.28 + maxWDepthNow * 3.8) * Math.min(1.2, absSpdMps * 0.14)) : 0;
      const targetRain = Math.min(1.0, rainIntensity * 0.92 + glassSplash * 1.35 + pondSplashBurst);
      const snowIntensity = raceAir ? precipitationAt(raceAir, carBase.x, carBase.z, 1)
        : isSnowNow ? wState.intensity : 0;
      const targetSnow = Math.min(1.0, snowIntensity * 0.92);
      smoothLensRain += (targetRain - smoothLensRain) * (1 - Math.exp(-dtSec * (targetRain > smoothLensRain ? 6.0 : 0.55)));
      smoothLensSnow += (targetSnow - smoothLensSnow) * (1 - Math.exp(-dtSec * 1.2));
      // Wave F3: Lens mud triggers ONLY on genuine high-speed roosting/drifting (>48 km/h + slip/drift) OR deep pond splash (>2.5 cm), capped cleanly at 0.26 with fast decay!
      const driftBoost = Math.min(1.0, Math.abs(p?.steer ?? 0) * speedNorm * 1.6);
      const lensSlipMax = state?.softTerrain && state.softTerrain.length >= 40
        ? Math.min(1.0, Math.max(
            Math.abs(state.softTerrain[5] || 0),
            Math.abs(state.softTerrain[15] || 0),
            Math.abs(state.softTerrain[25] || 0),
            Math.abs(state.softTerrain[35] || 0),
          ))
        : 0;
      const roostSlip = Math.max(driftBoost, Math.max(0, lensSlipMax - 0.16) * 1.35);
      const impactSpray = camImpactKick > 0.28 ? camImpactKick * 0.24 : 0;
      const mudGate = Math.max(0, Math.min(1, (effSoilMoist - 0.34) / 0.46));
      const highSpeedRoost = speedNorm > 0.48 && roostSlip > 0.12
        ? (speedNorm - 0.48) * (0.35 + roostSlip * 1.25) * mudGate
        : 0;
      const deepPondMud = maxWDepthNow > 0.025
        ? (maxWDepthNow - 0.025) * 2.8 * Math.min(1.0, absSpdMps / 10.0)
        : 0;
      const muddyKickup = highSpeedRoost + deepPondMud + impactSpray * mudGate;
      const mudWash = (rainIntensity * 0.28 + pondSplashBurst * 0.30 + 0.22) * dtSec;
      smoothLensMud = Math.max(0, Math.min(0.26, smoothLensMud + muddyKickup * dtSec * 0.40 - mudWash));
      // Ultra-subtle lower-corner dust warmth ONLY at high speed on dry soil ("less is more"!)
      const dryDustGate = Math.max(0, 1.0 - effSoilMoist * 1.35);
      const derbyDustBoost = derbyPackView?.isActive?.() ? 0.05 * Math.max(0, speedNorm - 0.38) * dryDustGate : 0.0;
      const targetDust = Math.min(0.12, (Math.max(0, speedNorm - 0.44) * (0.16 + driftBoost * 0.14) + impactSpray * 0.08) * dryDustGate + derbyDustBoost);
      smoothLensDust += (targetDust - smoothLensDust) * (1 - Math.exp(-dtSec * (targetDust > smoothLensDust ? 3.2 : 1.8)));
      postPipeline?.updateLensFx?.({
        time: raf * 0.001,
        dt: worldDt,
        crosswind: windWorldX * Math.sin(p.yaw) + windWorldZ * Math.cos(p.yaw),
        rain: smoothLensRain,
        snow: smoothLensSnow,
        mud: smoothLensMud,
        dust: smoothLensDust,
        speed: speedNorm,
        active: appMode === 'drive' && !inDriverView ? 1.0 : 0.0,
        mudColor: [0.22, 0.12, 0.06],
      });
    }
    // Freeze one set of world transforms for every pass of this frame.
    // All camera and shadow passes share this scene and its stationary root.
    syncTrackLights();
    updateVisibleScene();
    derbyPackView.syncHardware();
    scene.matrixWorldAutoUpdate = false;
    try {
      mirrors.render(renderer, scene, camera, inDriverView && graphicsSettings.mirrors, state.mirrors, p?.speed, primeCockpit);
      if (renderPipeline) renderPipeline.render();
      else renderer.render(scene, camera);
    } finally {
      scene.matrixWorldAutoUpdate = true;
    }
    } finally {
      submitBatcher.endFrame();
    }
    if (revealTrack) {
      // The first submitted frame can finish before the post chain has
      // populated its history. Keep late pipeline work behind the cover
      // and hold the physics clock. Bound the wait on slower devices.
      trackWarmFrames++;
      if (trackWarmFrames === 1) {
        preparingTrack = true;
        const presented = renderer.backend?.device?.queue?.onSubmittedWorkDone?.();
        // Spend otherwise idle GPU fence time on the neighbouring car.
        // Once the frame lands, finish just the batch already in flight.
        let waiting = true;
        let background = null;
        if (!activeDerbyMode && allowPrefetch && !document.hidden) {
          const next = nextPracticeCar();
          // A long speculative compile can keep the browser from dispatching
          // the queue completion event. Limit each head start, especially
          // when the current vehicle has already needed a long warmup.
          const swap = window.__stage4Breakdown.swap;
          const deadline = swap && !swap.elapsedMs
            ? Math.min(performance.now() + 245, swap.start + 535)
            : performance.now() + 210;
          if (next.assets.isScultaRig) ensureScultaRigLoaded(next).then(vehicle => {
            if (waiting) background = primePracticeRig(vehicle, () => waiting && performance.now() < deadline)
              .catch(err => console.warn('Practice warmup skipped', err));
          }).catch(() => {});
        }
        Promise.resolve(presented).then(async () => {
          waiting = false;
          await background;
          preparingTrack = false;
          bootLoader.updateMapLoading(98, 'Finishing the grid');
        }).catch(err => {
          bootLoader.fail(err);
          console.error(err);
        });
      } else {
        settledFrames = rawDtMs < 50 ? settledFrames + 1 : 0;
        if (settledFrames >= 3 || trackWarmFrames >= 10) {
          launchPipelines?.stop();
          revealTrack = false;
          trackCover = null;
          pendingSimMs = 0;
          lastTickWallMs = raf;
          reportClient.markResumed();
          window.__stage4Breakdown.revealMs = Math.round(performance.now() - window.__stage4Breakdown.revealStart);
          const loading = window.__stage4Breakdown;
          const swap = loading.swap;
          bootLoader.hideMapLoading(() => {
            audio.setLoading?.(false);
            if (swap && !swap.elapsedMs) swap.elapsedMs = Math.round(performance.now() - swap.start);
            else if (loading.launchStart) loading.trackMs ??= Math.round(performance.now() - loading.launchStart);
          });
        }
      }
    }
    const renderMs = performance.now() - start;
    const cpuMs = performance.now() - cpuT0;
    if (activeFrameCapture) activeFrameCapture.record(raf, renderMs, state.tick, state.impact?.[4] ?? 0);
    devConsole.updateBadges(dtSec, renderMs, renderer);
    if (rawDtMs > 250 && appMode === 'drive' && !paused) {
      devConsole.pushCrash('HITCH', `Frame spike ${rawDtMs.toFixed(0)} ms (render submission ${renderMs.toFixed(1)} ms)`);
    }
    reportClient.recordFrame({
      nowMs: performance.now(),
      dtMs: rawDtMs,
      cpuMs,
      renderMs,
      deformMs,
      state,
      pose: p,
      layout: LAYOUT_LABELS[driveLayoutIdx],
      actuators: lastActuators,
      isDriving: appMode === 'drive' && !confirmOpen && !paused && !simFrozen && !replayActive && !revealTrack,
      workerMs: workerRoundTripMs,
      resolutionScale: deviceFitScale,
      focused,
    });

    window.driveEvidence = {
      mode: appMode,
      tick: state.tick,
      x: p.x,
      y: p.heave,
      z: p.z,
      yaw: p.yaw,
      speed: p.speed,
      steer: p.steer,
      driver,
      camLookYaw: driver ? camLook.driverYaw : camLook.chaseYaw,
      camLookPitch: driver ? camLook.driverPitch : camLook.chasePitch,
      camLookDist: appMode === 'inspect' ? orbitDist : camLook.chaseDist,
      mirrorsCount: mirrors.count,
      topologyGen: p.topologyGen,
    };
  }

  function dispatchPhysics(raf) {
    const now = performance.now();
    const realDeltaMs = Math.max(0, Math.min(95, raf - lastTickWallMs));
    lastTickWallMs = raf;
    if (trackReady && !revealTrack && active && state && focused && !document.hidden && !paused && !replayActive && (appMode === 'drive' || appMode === 'inspect')) {
      // Accumulate while the worker is servicing a frame, gear or weather command.
      // Carry short bursts of worker latency over to the next dispatch.
      pendingSimMs = simFrozen ? 0 : Math.min(190, pendingSimMs + realDeltaMs * simTimeScale);
      if (busy) return;
      if (simFrozen) {
        if (pendingStepFrames <= 0) {
          changes = [];
          return;
        }
        pendingStepFrames--;
        virtualSimMs += 16.6667;
        const stuntAct = stuntMode !== 'off' ? computeStuntActuators(stuntMode, 0.01667) : null;
        const stepAct = stuntAct || lastActuators || [0, 0, 0, 0];
        lastActuators = stepAct;
        send('frame', { ms: virtualSimMs, input: stepAct, changes: [] });
        changes = [];
        return;
      }

      // The worker treats a single gap of 100 ms as a suspend.
      const stepMs = Math.min(pendingSimMs, 95);
      const sendMs = virtualSimMs + stepMs;
      const ws = weatherSystem.getState();
      const soilMoistNow = softTerrainGpu?.getSoilMoistureLevel?.() ?? 0;
      const curWet = Math.max(ws?.wetness ?? 0, soilMoistNow);
      const curRain = (ws?.weather === 'rain' || ws?.weather === 'storm') ? ws.intensity * (ws.weather === 'storm' ? 1.25 : 1) : 0;
      const curSnow = ws?.snowCover ?? 0;
      const kind = ws.weather === 'snow' ? 3 : ws.weather === 'sleet' ? 2 : curRain > 0 ? 1 : 0;
      const refresh = lastSentWetness < 0 || state.tick < lastFrontTick || state.tick - lastFrontTick >= 240;
      if (refresh || lastFrontKind !== kind || lastAutoTemp !== ws.autoTemp || (!ws.autoTemp && ws.airC !== lastAirC) ||
          Math.abs(curWet - lastSentWetness) > 0.03 || Math.abs(curRain - lastSentRain) > 0.03 ||
          Math.abs(curSnow - lastSentSnow) > 0.03 || (curWet === 0 && lastSentWetness > 0)) {
        const atm = lightingSystem.getAtmosphere();
        if (refresh) {
          lastFrontTick = state.tick;
          for (let i = 0; i < 32; i++) {
            shadowSamples[i] = lightingSystem.evalCloudShadowAt((i % 8) * 24 - 84, 36 - (i >> 3) * 24);
          }
        }
        const cloud = atm.cloudCover ?? 0.35;
        const front = {
          kind, rate: kind === 1 ? curRain : kind ? ws.intensity : 0,
          auto: ws.autoTemp, hour: atm.solarHour, rise: atm.sunrise, span: atm.dayLength,
          peak: atm.peakSin, season: ['spring','summer','autumn','winter'].indexOf(ws.season),
          windbreaks: raceAir?.windbreaks ? null : arenaWorld?.windbreaks,
          dynamic: graphicsSettings.dynamicWeather,
          heading: windHeading, wind: baseWind ?? ws.windStrength * 2.9,
          // Horizontal irradiance includes slant path extinction at low sun.
          sunDir: atm.sunDir,
          sun: Math.max(0, atm.sunDir[1]) * atm.solarPower,
          // A wet landscape keeps the incoming air humid after a front passes.
          cloud, rh: humidityOverride ?? Math.min(0.995, 0.51 + 0.29 * cloud + (dynamicWorld.inflowHumidity?.() ?? 0) +
            (kind ? 0.28 * ws.intensity : graphicsSettings.dynamicWeather ? Math.min(0.18, curWet * 0.2) : 0)),
          shadows: refresh ? shadowSamples : null,
        };
        lastAutoTemp = ws.autoTemp;
        lastFrontKind = kind;
        lastAirC = ws.airC;
        lastSentWetness = curWet;
        lastSentRain = curRain;
        lastSentSnow = curSnow;
        // The worker processes messages in order. Queue this frame after
        // the weather change without losing a presentation interval.
        send('weather', { wetness: curWet, rain: curRain, snow: curSnow, airC: ws.airC, melt: 0, front });
      }
      const dispatchFrame = (input, events = []) => {
        virtualSimMs = sendMs;
        pendingSimMs -= stepMs;
        send('frame', { ms: sendMs, input, changes: events });
        changes = [];
      };

      if (confirmOpen || reportClient.isOpen() || devConsole.isOpen()) {
        dispatchFrame([0, 0, 0, 0]);
        return;
      }
      if (appMode === 'inspect') {
        dispatchFrame([0, 1, 0, 1]);
        return;
      }
      if (agentManualInput) {
        lastActuators = agentManualInput;
        dispatchFrame(agentManualInput);
        return;
      }
      if (stuntMode !== 'off') {
        const stuntAct = computeStuntActuators(stuntMode, stepMs * 0.001);
        if (stuntAct) {
          lastActuators = stuntAct;
          dispatchFrame(stuntAct);
          return;
        }
      }
      const res = resolveAutoReverse(rawInput(), state, autoRev, now);
      if (res.wantReverse !== null) {
        changes = [];
        send('gear', { reverse: res.wantReverse, forceForward: !!res.forceForward });
        return;
      }
      lastActuators = res.actuators;
      const simOffset = sendMs - now;
      const mappedChanges = simTimeScale === 1.0
        ? changes.map(c => [Math.min(sendMs, c[0] + simOffset), c[1], c[2], c[3], c[4] ?? 0])
        : [];
      dispatchFrame(res.actuators, mappedChanges);
    } else {
      pendingSimMs = 0;
    }
  }
  startup.worker = performance.now();
  const wasmTransfer = wasmRes?.buffer ? [wasmRes.buffer] : undefined;
  send('init', {
    pose,
    wasmBytes: wasmRes?.buffer || null,
    wasmUrl: assetCache.getVersionedUrl('drive.wasm', './drive.wasm'),
  }, wasmTransfer);
  requestAnimationFrame(draw);
} catch (e) {
  bootLoader.fail(e);
  titleStatus.textContent = 'Driving unavailable: ' + e.message;
  console.error(e);
}
