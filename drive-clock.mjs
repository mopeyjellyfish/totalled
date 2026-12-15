// The worker owns the Wasm instance. No typed view survives a call into Rust.
const RATE = 240;
export function driveClock(sim) {
  const snapLen = sim.drive_snapshot_len ? Number(sim.drive_snapshot_len()) : 12;
  const impLen = sim.drive_impact_len ? Number(sim.drive_impact_len()) : 6;
  const doorCount = sim.drive_doors_count ? Number(sim.drive_doors_count()) : 0;
  const doorStride = sim.drive_door_stride ? Number(sim.drive_door_stride()) : 0;
  const doorsLen = doorCount * doorStride;
  const zoneCount = sim.drive_body_zones_count ? Number(sim.drive_body_zones_count()) : 0;
  const zoneStride = sim.drive_body_zone_stride ? Number(sim.drive_body_zone_stride()) : 4;
  const zonesLen = zoneCount * zoneStride;
  const cornerStride = sim.drive_corners_stride ? Number(sim.drive_corners_stride()) : 0;
  const cornersLen = cornerStride ? 4 * cornerStride : 0;
  const drivelineLen = sim.drive_driveline_len ? Number(sim.drive_driveline_len()) : 0;
  const powertrainStride = Number(sim.drive_powertrain_v1_stride?.() || 0);
  const cockpitLen = sim.drive_cockpit_len ? Number(sim.drive_cockpit_len()) : 0;
  const glazingLen = sim.drive_glazing_len ? Number(sim.drive_glazing_len()) : 0;
  const lampsLen = sim.drive_lamps_len ? Number(sim.drive_lamps_len()) : 0;
  const impStride = sim.drive_impression_stride ? Number(sim.drive_impression_stride()) : 0;
  const bumperCount = sim.drive_bumpers_count ? Number(sim.drive_bumpers_count()) : 0;
  const bumperStride = sim.drive_bumpers_stride ? Number(sim.drive_bumpers_stride()) : 0;
  const bumpersLen = bumperCount * bumperStride;
  const mirrorsLen = sim.drive_mirrors_len ? Number(sim.drive_mirrors_len()) : 0;
  const chassisNodeCount = sim.drive_chassis_nodes_count ? Number(sim.drive_chassis_nodes_count()) : 0;
  const chassisNodeStride = sim.drive_chassis_nodes_stride ? Number(sim.drive_chassis_nodes_stride()) : 0;
  const chassisNodesLen = chassisNodeCount * chassisNodeStride;
  const mechanicalLen = sim.drive_mechanical_len ? Number(sim.drive_mechanical_len()) : 0;
  const lampDetailsLen = sim.drive_lamp_details_len ? Number(sim.drive_lamp_details_len()) : 0;
  const railBowLen = sim.drive_rail_bow_len ? Number(sim.drive_rail_bow_len()) : 0;
  const chassisMetaLen = sim.drive_chassis_meta_len ? Number(sim.drive_chassis_meta_len()) : 0;
  const targetCarLen = sim.drive_target_car_len ? Number(sim.drive_target_car_len()) : 0;
  const poleBendLen = sim.drive_pole_bend_len ? Number(sim.drive_pole_bend_len()) : 0;
  const fencePostsLen = sim.drive_fence_posts_len ? Number(sim.drive_fence_posts_len()) : 0;
  const tyreStacksLen = sim.drive_tyre_stacks_len ? Number(sim.drive_tyre_stacks_len()) : 0;
  const trackPropsLen = sim.drive_track_props_len ? Number(sim.drive_track_props_len()) : 0;
  const trackPropsStride = sim.drive_track_props_stride ? Number(sim.drive_track_props_stride()) : 8;
  const softTerrainLen = sim.drive_soft_terrain_len ? Number(sim.drive_soft_terrain_len()) : 0;
  const wheelFxLen = sim.drive_wheel_fx_len ? Number(sim.drive_wheel_fx_len()) : 0;
  const derbyMetaLen = sim.drive_derby_meta_len ? Number(sim.drive_derby_meta_len()) : 0;
  const derbyRivalCount = sim.drive_derby_rivals_count ? Number(sim.drive_derby_rivals_count()) : 0;
  const derbyRivalStride = sim.drive_derby_rivals_stride ? Number(sim.drive_derby_rivals_stride()) : 16;
  const derbyRivalsLen = derbyRivalCount * derbyRivalStride;
  const derbyImpLen = sim.drive_derby_rival_impressions_len ? Number(sim.drive_derby_rival_impressions_len()) : 0;
  const derbyChassisLen = sim.drive_derby_rival_chassis_len ? Number(sim.drive_derby_rival_chassis_len()) : 0;
  const derbyDebrisLen = sim.drive_derby_debris_len ? Number(sim.drive_derby_debris_len()) : 0;
  const derbyDebrisStride = sim.drive_derby_debris_stride ? Number(sim.drive_derby_debris_stride()) : 8;
  const gbSaplingsLen = sim.drive_gb_saplings_len ? Number(sim.drive_gb_saplings_len()) : 0;
  const armorLen = sim.drive_armor_len ? Number(sim.drive_armor_len()) : 0;
  const audioEventStride = sim.drive_audio_events_stride ? Number(sim.drive_audio_events_stride()) : 4;

  function readF32(ptrFn, count, label) {
    const ptr = ptrFn() >>> 0;
    const buffer = sim.memory.buffer;
    if (ptr % 4 || ptr + count * 4 > buffer.byteLength) throw Error(`Invalid ${label} pointer`);
    const copy = new Float32Array(buffer, ptr, count).slice();
    if (!copy.every(Number.isFinite)) throw Error(`Non-finite ${label}`);
    return copy;
  }

  function readF64(ptrFn, count, label) {
    const ptr = ptrFn() >>> 0;
    const buffer = sim.memory.buffer;
    if (ptr % 8 || ptr + count * 8 > buffer.byteLength) throw Error(`Invalid ${label} pointer`);
    const copy = new Float64Array(buffer, ptr, count).slice();
    if (!copy.every(Number.isFinite)) throw Error(`Non-finite ${label}`);
    return copy;
  }

  function readU8(ptrFn, count, label) {
    const ptr = ptrFn() >>> 0;
    const buffer = sim.memory.buffer;
    if (ptr + count > buffer.byteLength) throw Error(`Invalid ${label} pointer`);
    return Array.from(new Uint8Array(buffer, ptr, count));
  }

  // RG8 in positive-Y arena order. Never retain a view across a Wasm call.
  let lastSurfaceRevision = 0;
  function readSurface() {
    const revision = sim.drive_surface_revision?.() >>> 0;
    if (!revision || revision === lastSurfaceRevision) {
      if (!revision) lastSurfaceRevision = 0;
      return null;
    }
    const size = sim.drive_surface_len();
    const ptr = sim.drive_surface_ptr() >>> 0;
    const buffer = sim.memory.buffer;
    if (!ptr || size !== 384 * 192 * 2 || ptr + size > buffer.byteLength) {
      throw Error('Invalid track water grid');
    }
    lastSurfaceRevision = revision;
    return new Uint8Array(buffer, ptr, size).slice();
  }

  let lastAirRevision = 0;
  function readAir() {
    const revision = sim.drive_air_revision?.() >>> 0;
    if (revision === lastAirRevision) return null;
    lastAirRevision = revision;
    if (!revision) return null;
    const ptr = sim.drive_air_ptr() >>> 0;
    if (!ptr || ptr % 4 || ptr + 44 > sim.memory.buffer.byteLength) throw Error('Invalid atmosphere');
    const [windX, windZ, fog, humidity, cover, groundC, vapourMm, soilMm, solid, rate, airC] =
      new Float32Array(sim.memory.buffer, ptr, 11);
    const stormPtr = sim.drive_storm_ptr?.() >>> 0;
    if (stormPtr && (stormPtr%4 || stormPtr+16>sim.memory.buffer.byteLength)) throw Error('Invalid storm snapshot');
    const storm = stormPtr ? new Float32Array(sim.memory.buffer,stormPtr,4).slice() : null;
    const budgetPtr = sim.drive_water_budget_ptr?.() >>> 0;
    if (budgetPtr && (budgetPtr%8 || budgetPtr+56>sim.memory.buffer.byteLength)) throw Error('Invalid water budget');
    const waterBudget = budgetPtr ? new Float64Array(sim.memory.buffer,budgetPtr,7).slice() : null;
    const panels = sim.drive_vehicle_weather_ptr?.() >>> 0;
    // Paint °C, liquid mm, frost mm, windshield °C, frost mm and
    // side/rear frost mm, first the player then six rivals.
    const vehicles = panels ? new Float32Array(sim.memory.buffer, panels, 42).slice() : null;
    const wakePtr = sim.drive_wake_ptr?.() >>> 0;
    if (wakePtr && (wakePtr % 4 || wakePtr+7*16>sim.memory.buffer.byteLength)) throw Error('Invalid wake snapshot');
    const wakes = wakePtr ? new Float32Array(sim.memory.buffer,wakePtr,28).slice() : null;
    const windbreaks = !!sim.drive_has_windbreaks?.();
    const lift = sim.drive_storm_lift?.() ?? 0;
    const aloftX = sim.drive_aloft?.(0), aloftZ = sim.drive_aloft?.(1);
    const sprayPtr = sim.drive_spray_ptr?.() >>> 0;
    if (sprayPtr && (sprayPtr % 4 || sprayPtr + 56 > sim.memory.buffer.byteLength)) {
      throw Error('Invalid spray snapshot');
    }
    const spray = sprayPtr ? new Float32Array(sim.memory.buffer, sprayPtr, 14).slice() : null;
    const cloudOpacity = sim.drive_cloud_opacity?.() ?? 0;
    const air = {windX, windZ, fog, humidity, cover, groundC, vapourMm, soilMm, solid, rate, airC, vehicles, spray, cloudOpacity, wakes, windbreaks, lift, aloftX, aloftZ, storm, waterBudget};
    // One compact column profile per atmospheric update, independent of
    // the rain texture. No references into growable memory leave the worker.
    const cloudPtr = sim.drive_cloud_map_ptr?.() >>> 0;
    if (cloudPtr) {
      const size = 24 * 12 * 4;
      if (cloudPtr + size > sim.memory.buffer.byteLength) throw Error('Invalid cloud map');
      air.cloudMap = new Uint8Array(sim.memory.buffer, cloudPtr, size).slice();
    }
    const mapPtr = sim.drive_weather_map_ptr?.() >>> 0;
    if (mapPtr) {
      const size = 24 * 12 * 4;
      if (mapPtr + size > sim.memory.buffer.byteLength) throw Error('Invalid weather map');
      const map = new Uint8Array(sim.memory.buffer, mapPtr, size);
      let wet = 0, rain = 0, active = false;
      for (let i = 0; i < size; i += 4) {
        rain += map[i];
        wet += map[i+3];
        active ||= (map[i] | map[i+1] | map[i+2] | map[i+3]) !== 0;
      }
      // Only copy active fields. The mean rate drives arena-wide systems
      // independently of the camera or which line the player takes.
      air.map = active ? map.slice() : null;
      air.meanRain = rain * 1.3 / (24 * 12 * 255);
      air.meanWetting = wet / (24 * 12 * 255);
    }
    return air;
  }

  function readSnow() {
    const ptr = sim.drive_snow_ptr?.() >>> 0;
    if (!ptr) return null;
    if (ptr + 384 * 192 > sim.memory.buffer.byteLength) throw Error('Invalid snow grid');
    return new Uint8Array(sim.memory.buffer, ptr, 384 * 192).slice();
  }

  const snapshot = () => readF64(sim.drive_snapshot_ptr, snapLen, 'vehicle snapshot');
  const readDoors = () => (doorsLen && sim.drive_doors_ptr ? readF64(sim.drive_doors_ptr, doorsLen, 'doors') : null);
  const readZones = () => (zonesLen && sim.drive_body_zones_ptr ? readF64(sim.drive_body_zones_ptr, zonesLen, 'body zones') : null);
  const readCorners = () => (cornersLen && sim.drive_corners_ptr ? readF64(sim.drive_corners_ptr, cornersLen, 'corners') : null);
  const readDriveline = () => (drivelineLen && sim.drive_driveline_ptr ? readF64(sim.drive_driveline_ptr, drivelineLen, 'driveline') : null);
  const readCockpit = () => (cockpitLen && sim.drive_cockpit_ptr ? readF64(sim.drive_cockpit_ptr, cockpitLen, 'cockpit') : null);
  const readGlazing = () => (glazingLen && sim.drive_glazing_ptr ? readU8(sim.drive_glazing_ptr, glazingLen, 'glazing') : null);
  const readLamps = () => (lampsLen && sim.drive_lamps_ptr ? readU8(sim.drive_lamps_ptr, lampsLen, 'lamps') : null);
  const readImpressions = () => {
    if (!impStride || !sim.drive_impression_count || !sim.drive_impressions_ptr) return null;
    const count = Number(sim.drive_impression_count());
    return count > 0 ? readF64(sim.drive_impressions_ptr, count * impStride, 'impressions') : new Float64Array(0);
  };
  const readBumpers = () => (bumpersLen && sim.drive_bumpers_ptr ? readF64(sim.drive_bumpers_ptr, bumpersLen, 'bumpers') : null);
  const readMirrors = () => (mirrorsLen && sim.drive_mirrors_ptr ? readU8(sim.drive_mirrors_ptr, mirrorsLen, 'mirrors') : null);
  const readChassisNodes = () => (chassisNodesLen && sim.drive_chassis_nodes_ptr ? readF32(sim.drive_chassis_nodes_ptr, chassisNodesLen, 'chassis nodes') : null);
  const readChassisRevision = () => (sim.drive_chassis_revision ? Number(sim.drive_chassis_revision()) : 0);
  const readMechanical = () => (mechanicalLen && sim.drive_mechanical_ptr ? readF64(sim.drive_mechanical_ptr, mechanicalLen, 'mechanical') : null);
  const readRackTravel = () => (sim.drive_rack_travel_m ? Number(sim.drive_rack_travel_m()) : 0);
  const readLampDetails = () => (lampDetailsLen && sim.drive_lamp_details_ptr ? readF64(sim.drive_lamp_details_ptr, lampDetailsLen, 'lamp details') : null);
  const readWindscreenCracks = () => {
    if (!sim.drive_windscreen_crack_count || !sim.drive_windscreen_cracks_ptr) return null;
    const count = Number(sim.drive_windscreen_crack_count());
    return count > 0 ? readF64(sim.drive_windscreen_cracks_ptr, count * 3, 'windscreen cracks') : new Float64Array(0);
  };
  const readRailBow = () => (railBowLen && sim.drive_rail_bow_ptr ? readF64(sim.drive_rail_bow_ptr, railBowLen, 'rail bow') : null);
  const readChassisMeta = () => (chassisMetaLen && sim.drive_chassis_meta_ptr ? readF64(sim.drive_chassis_meta_ptr, chassisMetaLen, 'chassis meta') : null);
  const readTargetCar = () => (targetCarLen && sim.drive_target_car_ptr ? readF64(sim.drive_target_car_ptr, targetCarLen, 'target car') : null);
  const readTargetImpressions = () => {
    if (!impStride || !sim.drive_target_impression_count || !sim.drive_target_impressions_ptr) return null;
    const count = Number(sim.drive_target_impression_count());
    return count > 0 ? readF64(sim.drive_target_impressions_ptr, count * impStride, 'target impressions') : new Float64Array(0);
  };
  const readTargetChassisNodes = () => (chassisNodesLen && sim.drive_target_chassis_nodes_ptr ? readF32(sim.drive_target_chassis_nodes_ptr, chassisNodesLen, 'target chassis nodes') : null);
  const readTargetChassisRevision = () => (sim.drive_target_chassis_revision ? Number(sim.drive_target_chassis_revision()) : 0);
  const readPoleBend = () => (poleBendLen && sim.drive_pole_bend_ptr ? readF64(sim.drive_pole_bend_ptr, poleBendLen, 'pole bend') : null);
  const readFencePosts = () => (fencePostsLen && sim.drive_fence_posts_ptr ? readF64(sim.drive_fence_posts_ptr, fencePostsLen, 'fence posts') : null);
  const readTyreStacks = () => (tyreStacksLen && sim.drive_tyre_stacks_ptr ? readF64(sim.drive_tyre_stacks_ptr, tyreStacksLen, 'tyre stacks') : null);
  const readTrackProps = () => (trackPropsLen && sim.drive_track_props_ptr ? readF64(sim.drive_track_props_ptr, trackPropsLen, 'track props') : null);
  const readSoftTerrain = () => (softTerrainLen && sim.drive_soft_terrain_ptr ? readF64(sim.drive_soft_terrain_ptr, softTerrainLen, 'soft terrain') : null);
  const readWaterDepths = () => (sim.drive_water_depths_ptr ? Array.from(readF64(sim.drive_water_depths_ptr, 4, 'water depths')) : [0, 0, 0, 0]);
  const readWheelFx = () => (wheelFxLen && sim.drive_wheel_fx_ptr ? readF64(sim.drive_wheel_fx_ptr, wheelFxLen, 'wheel fx') : null);
  const readDerbyMeta = () => (derbyMetaLen && sim.drive_derby_meta_ptr ? readF64(sim.drive_derby_meta_ptr, derbyMetaLen, 'derby meta') : null);
  const readDerbyActive = (meta) => !!(meta && meta.length >= 2 && meta[0] > 0.5 && meta[1] > 0.5);
  const readDerbyRivals = (active) => (active && derbyRivalsLen && sim.drive_derby_rivals_ptr ? readF64(sim.drive_derby_rivals_ptr, derbyRivalsLen, 'derby rivals') : null);
  const readDerbyImpressions = (active) => (active && derbyImpLen && sim.drive_derby_rival_impressions_ptr ? readF64(sim.drive_derby_rival_impressions_ptr, derbyImpLen, 'derby impressions') : null);
  const readDerbyImpCounts = (active) => (active && derbyRivalCount && sim.drive_derby_rival_imp_counts_ptr ? readU8(sim.drive_derby_rival_imp_counts_ptr, derbyRivalCount, 'derby imp counts') : null);
  const readDerbyChassis = (active) => (active && derbyChassisLen && sim.drive_derby_rival_chassis_ptr ? readF32(sim.drive_derby_rival_chassis_ptr, derbyChassisLen, 'derby chassis') : null);
  const readDerbyDebris = (active) => (active && derbyDebrisLen && sim.drive_derby_debris_ptr ? readF64(sim.drive_derby_debris_ptr, derbyDebrisLen, 'derby debris') : null);
  const readMapId = () => (sim.drive_map_id ? Number(sim.drive_map_id()) : 0);
  const readGbSaplings = (mapId) => (mapId === 1 && gbSaplingsLen && sim.drive_gb_saplings_ptr ? readF64(sim.drive_gb_saplings_ptr, gbSaplingsLen, 'gb saplings') : null);
  const readArmor = () => (armorLen && sim.drive_armor_ptr ? readF64(sim.drive_armor_ptr, armorLen, 'armor') : null);
  const readAudioEvents = () => {
    if (!sim.drive_audio_events_count || !sim.drive_audio_events_ptr) return null;
    const count = Number(sim.drive_audio_events_count());
    if (count <= 0) return null;
    const copy = readF64(sim.drive_audio_events_ptr, count * audioEventStride, 'audio events');
    sim.drive_clear_audio_events?.();
    return copy;
  };

  let last = null, remainder = 0, tick = 0, prev, current, prevDoors = null, currDoors = null;
  let prevBumpers = null, currBumpers = null;
  let lastDerbyRevSum = -1;
  let held = [0, 0, 0, 0], samples = [];
  let publishedContacts = 0;
  const pair = (interrupted = false, peakImpulse = 0, peakMat = 0, peakPan = 0, peakScrape = 0, peakScrapeMat = 0) => {
    const impact = sim.drive_impact_ptr ? Array.from(readF64(sim.drive_impact_ptr, impLen, 'impact')) : null;
    if (impact && impLen >= 6) {
      publishedContacts = impact[4];
      if (peakImpulse > impact[5]) {
        impact[5] = peakImpulse;
        if (impLen >= 16) {
          impact[12] = peakMat;
          impact[15] = peakPan;
        }
      }
      if (impLen >= 15 && peakScrape > impact[13]) {
        impact[13] = peakScrape;
        impact[14] = peakScrapeMat;
      }
    }
    const surface = readSurface();
    const derbyMeta = readDerbyMeta();
    const derbyActive = readDerbyActive(derbyMeta);
    const derbyRivals = readDerbyRivals(derbyActive);
    let derbyDeformDirty = false;
    let derbyDeformRevSum = -1;
    if (derbyActive && derbyRivals && derbyRivals.length >= derbyRivalStride) {
      let revSum = 0;
      for (let i = 0; i < derbyRivalCount && (i + 1) * derbyRivalStride <= derbyRivals.length; i++) {
        const b = i * derbyRivalStride;
        revSum += (derbyRivals[b + 13] || 0) + (derbyRivals[b + 14] || 0);
      }
      derbyDeformRevSum = revSum;
      if (revSum !== lastDerbyRevSum) {
        lastDerbyRevSum = revSum;
        derbyDeformDirty = true;
      }
    } else {
      lastDerbyRevSum = -1;
    }
    return {
    tick,
    interrupted,
    reverse: !!sim.drive_reverse?.(-1),
    alpha: remainder,
    previous: prev.slice(),
    current: current.slice(),
    prevDoors: prevDoors ? prevDoors.slice() : null,
    doors: currDoors ? currDoors.slice() : null,
    doorCount,
    doorStride,
    bodyZones: readZones(),
    bodyZoneStride: zoneStride,
    impressions: readImpressions(),
    impressionStride: impStride,
    prevBumpers: prevBumpers ? prevBumpers.slice() : null,
    bumpers: currBumpers ? currBumpers.slice() : null,
    bumperCount,
    bumperStride,
    mirrors: readMirrors(),
    chassisNodes: readChassisNodes(),
    chassisNodeCount,
    chassisNodeStride,
    chassisRevision: readChassisRevision(),
    mechanical: readMechanical(),
    armor: readArmor(),
    rackTravelM: readRackTravel(),
    lampDetails: readLampDetails(),
    windscreenCracks: readWindscreenCracks(),
    railBow: readRailBow(),
    chassisMeta: readChassisMeta(),
    targetCar: readTargetCar(),
    targetImpressions: readTargetImpressions(),
    targetChassisNodes: readTargetChassisNodes(),
    targetChassisRevision: readTargetChassisRevision(),
    poleBend: readPoleBend(),
    fencePosts: readFencePosts(),
    tyreStacks: readTyreStacks(),
    trackProps: readTrackProps(),
    trackPropsStride,
    softTerrain: readSoftTerrain(),
    surface,
    snowMap: surface && readSnow(),
    air: readAir(),
    surfaceC: sim.drive_surface_temperature?.(),
    waterDepths: readWaterDepths(),
    wheelFx: readWheelFx(),
    derbyMeta,
    derbyRivals,
    derbyRivalCount,
    derbyRivalStride,
    derbyImpressions: readDerbyImpressions(derbyDeformDirty),
    derbyImpCounts: readDerbyImpCounts(derbyDeformDirty),
    derbyChassis: readDerbyChassis(derbyDeformDirty),
    derbyDeformRevSum,
    derbyDebris: readDerbyDebris(derbyActive),
    derbyDebrisStride,
    mapId: readMapId(),
    gbSaplings: readGbSaplings(readMapId()),
    corners: readCorners(),
    cornerStride,
    driveline: readDriveline(),
    powertrain: powertrainStride === 12 && sim.drive_powertrain_v1_ptr
      ? readF64(sim.drive_powertrain_v1_ptr, powertrainStride * (derbyActive ? 1 + derbyRivalCount : 1), 'powertrain v1')
      : null,
    cockpit: readCockpit(),
    glazing: readGlazing(),
    lamps: readLamps(),
    timing: sim.drive_timing_ptr ? Array.from(readF64(sim.drive_timing_ptr, 7, 'timing')) : null,
    impact,
    audioEvents: readAudioEvents(),
    audioEventStride,
  };
  };

  function suspend() {
    sim.drive_interrupt?.();
    last = null;
    remainder = 0;
    samples = [];
    prev = current;
    prevDoors = currDoors;
    prevBumpers = currBumpers;
    return pair(true);
  }

  function pause() {
    // Freeze accumulator cleanly without corrupting pose or triggering catch-up spikes on resume.
    last = null;
    remainder = 0;
    samples = [];
    prev = current;
    prevDoors = currDoors;
    prevBumpers = currBumpers;
    return pair(false);
  }

  return {
    reset(x, y, yaw) {
      if (![x, y, yaw].every(Number.isFinite)) throw Error('Invalid start pose');
      sim.drive_reset(x, y, yaw);
      prev = current = snapshot();
      prevDoors = currDoors = readDoors();
      prevBumpers = currBumpers = readBumpers();
      tick = 0;
      remainder = 0;
      last = null;
      samples = [];
      return pair();
    },
    qaStart(caseId) {
      if (!sim.drive_qa_start || !sim.drive_qa_start(caseId | 0)) throw Error(`Invalid QA start ${caseId}`);
      prev = current = snapshot();
      prevDoors = currDoors = readDoors();
      prevBumpers = currBumpers = readBumpers();
      tick = 0;
      remainder = 0;
      last = null;
      samples = [];
      return pair();
    },
    startDerby(mode, laps = 5, seedOverride) {
      const seed = Number.isInteger(seedOverride) ? seedOverride >>> 0 : ((Math.random() * 0xffffffff) ^ (Date.now() & 0xffffffff)) >>> 0;
      const nLaps = Math.max(1, Math.min(20, (laps | 0) || 5));
      if (sim.drive_start_derby_laps) sim.drive_start_derby_laps(mode | 0, seed, nLaps);
      else if (sim.drive_start_derby) sim.drive_start_derby(mode | 0, seed);
      prev = current = snapshot();
      prevDoors = currDoors = readDoors();
      prevBumpers = currBumpers = readBumpers();
      tick = 0;
      remainder = 0;
      last = null;
      samples = [];
      return pair();
    },
    setMap(mapId) {
      if (sim.drive_set_map) sim.drive_set_map(mapId >>> 0);
      prev = current = snapshot();
      prevDoors = currDoors = readDoors();
      prevBumpers = currBumpers = readBumpers();
      tick = 0;
      remainder = 0;
      last = null;
      samples = [];
      return pair();
    },
    recoverTrack() {
      if (sim.drive_recover_track) sim.drive_recover_track();
      prev = current = snapshot();
      prevDoors = currDoors = readDoors();
      prevBumpers = currBumpers = readBumpers();
      // Reset wall-clock accumulator so rapid R presses never trip >100 ms elapsed -> suspend() -> lap invalidation
      last = null;
      remainder = 0;
      samples = [];
      return pair();
    },
    closureToggle(index) {
      if (sim.drive_closure_toggle) {
        sim.drive_closure_toggle(index | 0);
        // Refresh and snap BOTH chassis and closure snapshot pairs together on topology change
        // so chassis and leaves never mix different ticks or topology generations.
        prev = current = snapshot();
        prevDoors = currDoors = readDoors();
        prevBumpers = currBumpers = readBumpers();
      }
      return pair();
    },
    suspend,
    pause,
    gear(reverse, forceForward = false) {
      const code = forceForward ? 2 : +reverse;
      const active = !!sim.drive_reverse?.(code);
      return { ...pair(), reverse: active };
    },
    cockpitSignals(mainBeam, turnSignal) {
      sim.drive_cockpit_signals?.(+mainBeam, turnSignal | 0);
      return pair();
    },
    setLayout(layout) {
      const active = sim.drive_set_layout ? Number(sim.drive_set_layout(layout | 0)) : 0;
      return { ...pair(), driveLayout: active };
    },
    setArmorPreset(presetId) {
      if (sim.drive_set_armor_preset) sim.drive_set_armor_preset((presetId | 0) >>> 0);
      prev = current = snapshot();
      return pair();
    },
    selectVehicleSpec(specIndex) {
      if (sim.drive_select_vehicle_spec) sim.drive_select_vehicle_spec((specIndex | 0) >>> 0);
      prev = current = snapshot();
      return pair();
    },
    patchVehicleTuning(vals) {
      const len = vals?.length ?? 0;
      if (sim.drive_patch_rally_tuning && len >= 12) {
        sim.drive_patch_rally_tuning(
          Number(vals[0]), Number(vals[1]), Number(vals[2]),
          Number(vals[3]), Number(vals[4]), Number(vals[5]),
          Number(vals[6]), Number(vals[7]), Number(vals[8]),
          Number(vals[9]), Number(vals[10]), Number(vals[11]),
        );
      } else if (sim.drive_patch_vehicle_tuning && len >= 9) {
        sim.drive_patch_vehicle_tuning(
          Number(vals[0]), Number(vals[1]), Number(vals[2]),
          Number(vals[3]), Number(vals[4]), Number(vals[5]),
          Number(vals[6]), Number(vals[7]), Number(vals[8]),
        );
      }
      return pair();
    },
    setInspect(active) {
      sim.drive_set_inspect?.(active ? 1 : 0);
      if (active) {
        last = null;
        remainder = 0;
        samples = [];
        prev = current;
        prevDoors = currDoors;
        prevBumpers = currBumpers;
      }
      return pair(active);
    },
    setWeather(wetness, rain, snow = 0, airC, melt = 0, front) {
      if (sim.drive_set_weather_ex) {
        sim.drive_set_weather_ex(Number(wetness) || 0, Number(rain) || 0, Number(snow) || 0);
      } else {
        sim.drive_set_weather?.(Number(wetness) || 0, Number(rain) || 0);
      }
      if (front?.auto && sim.drive_solar_air) {
        airC = sim.drive_solar_air(front.hour, front.rise, front.span, front.peak, front.season,
          front.cloud, front.kind, front.rate);
      }
      if (Number.isFinite(airC)) sim.drive_set_climate?.(airC, rain, melt);
      if (front && sim.drive_set_front) {
        if (front.windbreaks && sim.drive_windbreaks_ptr && !sim.drive_has_windbreaks()) {
          if (!(front.windbreaks instanceof Uint8Array) || front.windbreaks.length!==176*128) {
            throw Error('Invalid windbreak map');
          }
          const mapPtr = sim.drive_windbreaks_ptr() >>> 0;
          if (!mapPtr || mapPtr+176*128>sim.memory.buffer.byteLength) throw Error('Invalid windbreak address');
          new Uint8Array(sim.memory.buffer,mapPtr,176*128).set(front.windbreaks);
        }
        if (front.sunDir) sim.drive_set_sun_dir?.(front.sunDir[0],front.sunDir[1],front.sunDir[2]);
        sim.drive_set_canopy_season?.(front.season ?? 1);
        sim.drive_set_dynamic_air?.(front.dynamic ? 1 : 0);
        sim.drive_set_wind_heading?.(front.heading ?? NaN);
        const ptr = sim.drive_set_front(front.kind, front.rate, front.wind, front.sun, front.cloud, front.rh) >>> 0;
        if (ptr && front.shadows) {
          if (ptr % 4 || ptr + 128 > sim.memory.buffer.byteLength || front.shadows.length !== 32 ||
              !front.shadows.every(x => x >= 0 && x <= 1)) throw Error('Invalid cloud shadows');
          new Float32Array(sim.memory.buffer, ptr, 32).set(front.shadows);
        }
      }
      return pair();
    },
    setSpeed(speedMps) {
      sim.drive_set_speed?.(Number(speedMps) || 0);
      prev = current = snapshot();
      return pair();
    },
    resetTrackProps() {
      sim.drive_reset_track_props?.();
      return pair();
    },
    frame(ms, throttle, brake, steer, changes = [], handbrake = 0) {
      if (![ms, throttle, brake, steer, handbrake].every(Number.isFinite) || throttle < 0 || throttle > 1 || brake < 0 || brake > 1 || handbrake < 0 || handbrake > 1 || Math.abs(steer) > 1) {
        throw Error('Invalid drive frame');
      }
      if (!current) throw Error('Reset before first frame');
      const input = [throttle, brake, steer, handbrake];
      if (last === null) {
        last = ms;
        held = input;
        return pair();
      }
      const elapsed = ms - last, start = last - remainder * 1000 / RATE;
      last = ms;
      if (elapsed < 0 || elapsed > 100) return suspend();
      for (const ch of changes) {
        const [time, t, b, s, hb = 0] = ch;
        if (![time, t, b, s, hb].every(Number.isFinite) || time > ms || t < 0 || t > 1 || b < 0 || b > 1 || hb < 0 || hb > 1 || Math.abs(s) > 1) {
          throw Error('Invalid timed input');
        }
        samples.push([time, [t, b, s, hb]]);
      }
      samples.push([ms, input]);
      samples.sort((a, b) => a[0] - b[0]);
      remainder += elapsed * RATE / 1000;
      const steps = Math.floor(remainder + 1e-10);
      remainder = Math.max(0, remainder - steps);
      let contacts = publishedContacts, peakImpulse = 0, peakMat = 0, peakPan = 0, peakScrape = 0, peakScrapeMat = 0;
      for (let i = 0; i < steps; ++i) {
        const at = start + i * 1000 / RATE;
        while (samples.length && samples[0][0] <= at + 1e-8) held = samples.shift()[1];
        if (i < steps - 2 && sim.drive_tick_unpublished) sim.drive_tick_unpublished(...held);
        else if (sim.drive_tick_full) sim.drive_tick_full(...held);
        else sim.drive_tick(held[0], held[1], held[2]);
        ++tick;
        // A larger hit or scrape on an unpublished tick must survive a smaller
        // follow-up tick. Never keep a Wasm view across a tick or replay a prior peak.
        if (i < steps - 1 && sim.drive_impact_ptr && impLen >= 6) {
          const ptr = sim.drive_impact_ptr() >>> 0;
          const full = new Float64Array(sim.memory.buffer, ptr, impLen);
          if (full[4] > contacts) {
            if (!Number.isFinite(full[5])) throw Error('Non-finite impact');
            if (full[5] >= peakImpulse) {
              peakImpulse = full[5];
              if (impLen >= 16) {
                peakMat = full[12];
                peakPan = full[15];
              }
            }
            contacts = full[4];
          }
          if (impLen >= 15 && Number.isFinite(full[13]) && full[13] > peakScrape) {
            peakScrape = full[13];
            peakScrapeMat = full[14];
          }
        }
        if (i >= steps - 2) {
          prev = current;
          current = snapshot();
          prevDoors = currDoors;
          currDoors = readDoors();
          prevBumpers = currBumpers;
          currBumpers = readBumpers();
        }
      }
      return pair(false, peakImpulse, peakMat, peakPan, peakScrape, peakScrapeMat);
    },
  };
}
