import {driveClock} from './drive-clock.mjs';
let clock;
// Serialize initialization with later messages, including reset during loading.
let queue = Promise.resolve();
self.onmessage = ({data}) => {
  queue = queue.then(async () => {
    let state, prepareSurface;
    if (data.type === 'init') {
      clock = undefined;
      let wasmBuf = data.wasmBytes instanceof ArrayBuffer ? data.wasmBytes : null;
      if (!wasmBuf) {
        const wasmUrl = data.wasmUrl ? new URL(data.wasmUrl, import.meta.url) : new URL('./drive.wasm', import.meta.url);
        const response = await fetch(wasmUrl);
        if (!response.ok) throw Error(`Drive core load failed (${response.status})`);
        wasmBuf = await response.arrayBuffer();
      }
      const {instance} = await WebAssembly.instantiate(wasmBuf, {});
      prepareSurface = instance.exports.drive_prepare_surface;
      clock = driveClock(instance.exports);
      state = clock.reset(...data.pose);
    } else {
      if (!clock) throw Error('Drive core is not ready');
      if (data.type === 'reset') state = clock.reset(...data.pose);
      else if (data.type === 'qa') state = clock.qaStart(data.caseId);
      else if (data.type === 'startDerby') state = clock.startDerby(data.mode, data.laps, data.seed);
      else if (data.type === 'setMap') state = clock.setMap(data.mapId);
      else if (data.type === 'recoverTrack') state = clock.recoverTrack();
      else if (data.type === 'closure') state = clock.closureToggle(data.index);
      else if (data.type === 'frame') state = clock.frame(data.ms, data.input[0], data.input[1], data.input[2], data.changes, data.input[3] ?? 0);
      else if (data.type === 'gear') state = clock.gear(data.reverse, !!data.forceForward);
      else if (data.type === 'layout') state = clock.setLayout(data.layout);
      else if (data.type === 'armorPreset') state = clock.setArmorPreset(data.presetId);
      else if (data.type === 'selectVehicleSpec') state = clock.selectVehicleSpec(data.specIndex);
      else if (data.type === 'patchVehicleTuning') state = clock.patchVehicleTuning(data.values);
      else if (data.type === 'signals') state = clock.cockpitSignals(data.mainBeam, data.turnSignal);
      else if (data.type === 'weather') state = clock.setWeather(data.wetness, data.rain, data.snow ?? 0, data.airC, data.melt, data.front);
      else if (data.type === 'speed') state = clock.setSpeed(data.speedMps);
      else if (data.type === 'resetProps') state = clock.resetTrackProps();
      else if (data.type === 'inspect') state = clock.setInspect(!!data.active);
      else if (data.type === 'pause') state = clock.pause();
      else if (data.type === 'suspend') state = clock.suspend();
      else throw Error('Unknown drive command');
    }
    const transfers = [state.previous.buffer, state.current.buffer];
    if (state.prevDoors) transfers.push(state.prevDoors.buffer);
    if (state.doors) transfers.push(state.doors.buffer);
    if (state.air?.cloudMap) transfers.push(state.air.cloudMap.buffer);
    if (state.air?.map) transfers.push(state.air.map.buffer);
    if (state.snowMap) transfers.push(state.snowMap.buffer);
    if (state.surface) transfers.push(state.surface.buffer);
    if (state.bodyZones) transfers.push(state.bodyZones.buffer);
    if (state.impressions) transfers.push(state.impressions.buffer);
    if (state.prevBumpers) transfers.push(state.prevBumpers.buffer);
    if (state.bumpers) transfers.push(state.bumpers.buffer);
    if (state.corners) transfers.push(state.corners.buffer);
    if (state.driveline) transfers.push(state.driveline.buffer);
    if (state.powertrain) transfers.push(state.powertrain.buffer);
    if (state.cockpit) transfers.push(state.cockpit.buffer);
    if (state.wheelFx) transfers.push(state.wheelFx.buffer);
    if (state.trackProps) transfers.push(state.trackProps.buffer);
    if (state.derbyMeta) transfers.push(state.derbyMeta.buffer);
    if (state.derbyRivals) transfers.push(state.derbyRivals.buffer);
    if (state.derbyImpressions) transfers.push(state.derbyImpressions.buffer);
    if (state.derbyChassis) transfers.push(state.derbyChassis.buffer);
    if (state.derbyDebris) transfers.push(state.derbyDebris.buffer);
    if (state.gbSaplings) transfers.push(state.gbSaplings.buffer);
    if (state.armor) transfers.push(state.armor.buffer);
    if (state.audioEvents) transfers.push(state.audioEvents.buffer);
    self.postMessage({type: 'state', id: data.id, ...state}, transfers);
    // Schedule the static survey after publishing the first menu pose.
    prepareSurface?.();
  }).catch(error => {
    clock = undefined;
    self.postMessage({type: 'error', id: data.id, command: data.type,
      message: String(error.message || error), stack: error.stack});
  });
};
