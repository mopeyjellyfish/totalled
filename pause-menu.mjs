import {ARMOR_KG as armorKg, ARMOR_NAMES as armorNames} from './vehicles/registry.mjs';
// Accessible ESC Pause & Live Graphics/World Settings Menu (game-ui-ux compliant).
// Owns focus trap, Tab navigation, live setting updates with instant visual preview behind
// the frosted backdrop, and clean single-layer ESC dismissal.

import {
  DEFAULT_GRAPHICS_SETTINGS,
  TIME_PRESETS,
  applyGraphicsPreset,
  formatTimeOfDay,
  normalizeGraphicsSettings,
} from './graphics-settings.mjs';

export function createPauseMenu({
  initialSettings,
  versionText = '',
  getAudioEnabled,
  getAudioMix,
  getAudioRangePreset,
  onSettingsChange,
  onResume,
  onToggleAudio,
  onAudioMixChange,
  onAudioRangePresetChange,
  onVehicleChange,
  onArmorPresetChange,
  onLiveryChange,
  onReport,
  onRestart,
  onReturnTitle,
} = {}) {
  const overlay = document.getElementById('pause-modal');
  if (!overlay) {
    return {
      open: () => {},
      close: () => {},
      isOpen: () => false,
      getSettings: () => normalizeGraphicsSettings(initialSettings),
      syncAudio: () => {},
    };
  }

  let settings = normalizeGraphicsSettings(initialSettings);
  let open = false;
  let activeTab = 'pause'; // 'pause' | 'graphics' | 'controls'
  let restoreFocusEl = null;

  const tabBtns = Array.from(overlay.querySelectorAll('[data-pause-tab]'));
  const tabPanels = Array.from(overlay.querySelectorAll('[data-pause-panel]'));
  const resumeBtn = document.getElementById('pause-resume');
  const audioBtn = document.getElementById('pause-audio');
  const mixSliders = {
    master: document.getElementById('mix-master'),
    engine: document.getElementById('mix-engine'),
    tyres: document.getElementById('mix-tyres'),
    impacts: document.getElementById('mix-impacts'),
    weather: document.getElementById('mix-weather'),
    ui: document.getElementById('mix-ui'),
  };
  const audioRangeBtns = Array.from(overlay.querySelectorAll('[data-audio-range]'));
  const reportBtn = document.getElementById('pause-report');
  const restartBtn = document.getElementById('pause-restart');
  const titleBtn = document.getElementById('pause-title');
  const toGraphicsBtn = document.getElementById('pause-open-graphics');
  const versionEl = document.getElementById('pause-version');
  if (versionEl && versionText) versionEl.textContent = versionText;
  const resetDefaultsBtn = document.getElementById('gfx-reset-defaults');
  const presetBtns = Array.from(overlay.querySelectorAll('[data-gfx-preset]'));
  const pauseVehicleBtns = Array.from(overlay.querySelectorAll('[data-pause-vehicle]'));
  const pauseVehicleBadge = document.getElementById('pause-vehicle-badge');
  let activeVehicleId = 'asti-89';
  function syncVehicle(manifestOrId) {
    const id = typeof manifestOrId === 'string' ? manifestOrId : (manifestOrId?.id || 'asti-89');
    activeVehicleId = id;
    for (const b of pauseVehicleBtns) {
      b.classList.toggle('active', b.dataset.pauseVehicle === activeVehicleId);
    }
    if (pauseVehicleBadge && typeof manifestOrId === 'object' && manifestOrId?.name) {
      curbKg = manifestOrId.curbMassKg;
      syncArmorPreset(activeArmorPreset);
      pauseVehicleBadge.textContent = `#${manifestOrId.livery?.number || ''} ${manifestOrId.name.toUpperCase()}`.trim();
    }
  }
  const pauseArmorBtns = Array.from(overlay.querySelectorAll('[data-pause-armor]'));
  const pauseArmorBadge = document.getElementById('pause-armor-badge');
  let curbKg = 992;
  let activeArmorPreset = 1;
  function syncArmorPreset(presetId) {
    activeArmorPreset = Math.max(0, Math.min(2, Number(presetId) | 0));
    for (const b of pauseArmorBtns) {
      const index = Number(b.dataset.pauseArmor);
      b.textContent = `${armorNames[index]} (${curbKg + armorKg[index]} kg)`;
      b.classList.toggle('active', index === activeArmorPreset);
    }
    if (pauseArmorBadge) pauseArmorBadge.textContent = `${armorNames[activeArmorPreset].toUpperCase()} · ${curbKg + armorKg[activeArmorPreset]} KG`;
  }
  const pauseLiveryBtns = Array.from(overlay.querySelectorAll('[data-pause-livery]'));
  const pauseLiveryBadge = document.getElementById('pause-livery-badge');
  const LIVERY_BADGES = ['OXBLOOD #88', 'CARBON #12', 'WARHOG #47', 'COBALT #18', 'HAZARD #73', 'IRON #55'];
  let activeLiveryIdx = 0;
  function syncLivery(idx) {
    activeLiveryIdx = Math.max(0, Math.min(5, Number(idx) | 0));
    for (const b of pauseLiveryBtns) {
      b.classList.toggle('active', Number(b.dataset.pauseLivery) === activeLiveryIdx);
    }
    if (pauseLiveryBadge) pauseLiveryBadge.textContent = LIVERY_BADGES[activeLiveryIdx] ?? LIVERY_BADGES[0];
  }
  const seasonBtns = Array.from(overlay.querySelectorAll('[data-season-opt]'));
  const timePresetBtns = Array.from(overlay.querySelectorAll('[data-time-preset]'));
  const weatherBtns = Array.from(overlay.querySelectorAll('[data-weather-opt]'));

  const elTimeRange = document.getElementById('gfx-time-range');
  const elTimeVal = document.getElementById('gfx-time-val');
  const elTimeSpeed = document.getElementById('gfx-time-speed');
  const elDynWeather = document.getElementById('gfx-dynamic-weather');
  const elCloudRange = document.getElementById('gfx-cloud-range');
  const elCloudVal = document.getElementById('gfx-cloud-val');
  const elWeatherIntRange = document.getElementById('gfx-weather-int-range');
  const elWeatherIntVal = document.getElementById('gfx-weather-int-val');
  const elShadows = document.getElementById('gfx-shadows');
  const elSky = document.getElementById('gfx-sky');
  const elRefl = document.getElementById('gfx-reflections');
  const elVehLights = document.getElementById('gfx-veh-lights');
  const elTone = document.getElementById('gfx-tonemap');
  const elFx = document.getElementById('gfx-fx');
  const elMirrors = document.getElementById('gfx-mirrors');
  const elRacingLine = document.getElementById('gfx-racing-line');
  const elRes = document.getElementById('gfx-res');
  const elPresetBadge = document.getElementById('gfx-preset-badge');

  function setTab(next) {
    activeTab = next;
    for (const b of tabBtns) {
      const sel = b.dataset.pauseTab === next;
      b.classList.toggle('active', sel);
      b.setAttribute('aria-selected', sel ? 'true' : 'false');
    }
    for (const p of tabPanels) {
      p.classList.toggle('active', p.dataset.pausePanel === next);
    }
  }

  function syncAudio() {
    if (audioBtn) {
      const on = !!getAudioEnabled?.();
      audioBtn.textContent = on ? 'Audio: On (M)' : 'Audio: Muted (M)';
    }
    const mix = getAudioMix?.();
    if (mix) {
      for (const [k, el] of Object.entries(mixSliders)) {
        if (el && typeof mix[k] === 'number') el.value = String(Math.round(mix[k] * 100));
      }
    }
    const range = getAudioRangePreset?.() || 'headphones';
    for (const b of audioRangeBtns) {
      b.classList.toggle('active', b.dataset.audioRange === range);
    }
  }

  function syncControlsFromSettings() {
    if (elTimeRange) elTimeRange.value = String(settings.timeOfDay);
    if (elTimeVal) elTimeVal.textContent = formatTimeOfDay(settings.timeOfDay);
    if (elTimeSpeed) elTimeSpeed.value = String(settings.timeSpeed ?? 30);
    if (elDynWeather) elDynWeather.checked = !!settings.dynamicWeather;
    if (elCloudRange) elCloudRange.value = String(Math.round(settings.cloudCoverage * 100));
    if (elCloudVal) elCloudVal.textContent = `${Math.round(settings.cloudCoverage * 100)}%`;
    if (elWeatherIntRange) elWeatherIntRange.value = String(Math.round(settings.weatherIntensity * 100));
    if (elWeatherIntVal) elWeatherIntVal.textContent = `${Math.round(settings.weatherIntensity * 100)}%`;
    if (elShadows) elShadows.value = settings.shadows;
    if (elSky) elSky.checked = settings.skyAndClouds;
    if (elRefl) elRefl.checked = settings.reflections;
    if (elVehLights) elVehLights.checked = settings.vehicleLights;
    if (elTone) elTone.value = settings.toneMapping;
    if (elFx) elFx.value = settings.fxQuality;
    if (elMirrors) elMirrors.checked = settings.mirrors;
    if (elRacingLine) elRacingLine.value = settings.racingLine;
    if (elRes) elRes.value = String(settings.pixelRatioScale);
    if (elPresetBadge) elPresetBadge.textContent = settings.preset.toUpperCase();

    for (const b of presetBtns) {
      b.classList.toggle('active', b.dataset.gfxPreset === settings.preset);
    }
    for (const b of seasonBtns) {
      b.classList.toggle('active', b.dataset.seasonOpt === settings.season);
    }
    for (const b of weatherBtns) {
      b.classList.toggle('active', b.dataset.weatherOpt === settings.weather);
    }
    for (const b of timePresetBtns) {
      const tp = TIME_PRESETS.find(t => t.id === b.dataset.timePreset);
      const near = tp ? Math.abs(tp.hours - settings.timeOfDay) < 0.35 : false;
      b.classList.toggle('active', near);
    }
    syncAudio();
  }

  function commit(patch) {
    settings = normalizeGraphicsSettings({ ...settings, ...patch });
    syncControlsFromSettings();
    onSettingsChange?.(settings);
  }

  // Wire tab buttons
  for (const b of tabBtns) {
    b.addEventListener('click', () => setTab(b.dataset.pauseTab));
  }
  toGraphicsBtn?.addEventListener('click', () => setTab('graphics'));
  resumeBtn?.addEventListener('click', () => closeModal(true));
  audioBtn?.addEventListener('click', () => {
    onToggleAudio?.();
    syncAudio();
  });
  for (const [k, el] of Object.entries(mixSliders)) {
    el?.addEventListener('input', () => {
      onAudioMixChange?.({ [k]: Number(el.value) / 100 });
    });
  }
  for (const b of audioRangeBtns) {
    b.addEventListener('click', () => {
      const preset = b.dataset.audioRange;
      if (!preset) return;
      onAudioRangePresetChange?.(preset);
      syncAudio();
    });
  }
  reportBtn?.addEventListener('click', () => {
    closeModal(false);
    onReport?.();
  });
  restartBtn?.addEventListener('click', () => {
    closeModal(false);
    onRestart?.();
  });
  titleBtn?.addEventListener('click', () => {
    closeModal(false);
    onReturnTitle?.();
  });

  // Wire vehicle garage, armor, livery & graphics controls
  for (const b of pauseVehicleBtns) {
    b.addEventListener('click', () => {
      const id = b.dataset.pauseVehicle;
      if (!id) return;
      syncVehicle(id);
      onVehicleChange?.(id);
    });
  }
  for (const b of pauseArmorBtns) {
    b.addEventListener('click', () => {
      const id = Number(b.dataset.pauseArmor) | 0;
      syncArmorPreset(id);
      onArmorPresetChange?.(id);
    });
  }
  for (const b of pauseLiveryBtns) {
    b.addEventListener('click', () => {
      const id = Number(b.dataset.pauseLivery) | 0;
      syncLivery(id);
      onLiveryChange?.(id);
    });
  }
  for (const b of presetBtns) {
    b.addEventListener('click', () => {
      settings = applyGraphicsPreset(settings, b.dataset.gfxPreset);
      syncControlsFromSettings();
      onSettingsChange?.(settings);
    });
  }
  for (const b of seasonBtns) {
    b.addEventListener('click', () => commit({ season: b.dataset.seasonOpt }));
  }
  for (const b of timePresetBtns) {
    b.addEventListener('click', () => {
      const tp = TIME_PRESETS.find(t => t.id === b.dataset.timePreset);
      if (tp) commit({ timeOfDay: tp.hours });
    });
  }
  for (const b of weatherBtns) {
    b.addEventListener('click', () => commit({ weather: b.dataset.weatherOpt }));
  }

  elTimeRange?.addEventListener('input', () => commit({ timeOfDay: Number(elTimeRange.value) }));
  elTimeSpeed?.addEventListener('change', () => commit({ timeSpeed: Number(elTimeSpeed.value) }));
  elDynWeather?.addEventListener('change', () => commit({ dynamicWeather: elDynWeather.checked }));
  elCloudRange?.addEventListener('input', () => commit({ cloudCoverage: Number(elCloudRange.value) / 100 }));
  elWeatherIntRange?.addEventListener('input', () => commit({ weatherIntensity: Number(elWeatherIntRange.value) / 100 }));
  elShadows?.addEventListener('change', () => commit({ shadows: elShadows.value }));
  elSky?.addEventListener('change', () => commit({ skyAndClouds: elSky.checked }));
  elRefl?.addEventListener('change', () => commit({ reflections: elRefl.checked }));
  elVehLights?.addEventListener('change', () => commit({ vehicleLights: elVehLights.checked }));
  elTone?.addEventListener('change', () => commit({ toneMapping: elTone.value }));
  elFx?.addEventListener('change', () => commit({ fxQuality: elFx.value }));
  elMirrors?.addEventListener('change', () => commit({ mirrors: elMirrors.checked }));
  elRacingLine?.addEventListener('change', () => commit({ racingLine: elRacingLine.value }));
  elRes?.addEventListener('change', () => commit({ pixelRatioScale: Number(elRes.value) }));
  resetDefaultsBtn?.addEventListener('click', () => {
    settings = normalizeGraphicsSettings(DEFAULT_GRAPHICS_SETTINGS);
    syncControlsFromSettings();
    onSettingsChange?.(settings);
  });

  // Keyboard focus trap inside modal when open
  overlay.addEventListener('keydown', e => {
    if (!open || e.key !== 'Tab') return;
    const focusables = Array.from(
      overlay.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled)')
    ).filter(el => el.offsetParent !== null);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  });

  function openModal(initialTab = 'pause', fromTitle = false) {
    if (open) {
      setTab(initialTab);
      return;
    }
    restoreFocusEl = document.activeElement;
    open = true;
    overlay.classList.add('open');
    if (restartBtn) restartBtn.style.display = fromTitle ? 'none' : '';
    if (titleBtn) titleBtn.style.display = fromTitle ? 'none' : '';
    if (resumeBtn) resumeBtn.textContent = fromTitle ? 'Back to Title (Esc)' : 'Resume Driving (Esc)';
    setTab(initialTab);
    syncControlsFromSettings();
    setTimeout(() => {
      if (initialTab === 'graphics' && presetBtns[2]) presetBtns[2].focus();
      else resumeBtn?.focus();
    }, 0);
  }

  function closeModal(notifyResume = true) {
    if (!open) return;
    open = false;
    overlay.classList.remove('open');
    if (restoreFocusEl && typeof restoreFocusEl.focus === 'function' && document.contains(restoreFocusEl)) {
      restoreFocusEl.focus();
    }
    restoreFocusEl = null;
    if (notifyResume) onResume?.();
  }

  syncControlsFromSettings();

  return {
    open: openModal,
    close: closeModal,
    isOpen: () => open,
    getSettings: () => ({ ...settings }),
    syncExternalSettings(next) {
      settings = normalizeGraphicsSettings(next);
      syncControlsFromSettings();
    },
    syncVehicle,
    syncArmorPreset,
    syncLivery,
    syncAudio,
  };
}
