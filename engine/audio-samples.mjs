// Lazy 44.1 kHz sample bank loader, gapless MP3 loop splicer, anti-repeat
// variant picker, and stereo Velvet-noise space IR generator for TOTALLED.
// Decoding is asynchronous and never holds up rendering or launch.

export const VEHICLE_BANK_BY_ID = Object.freeze({
  'asti-89': 'asti',
  'ironclad-v8': 'ironclad',
  'sierra-4x4': 'sierra',
  'dune-viper-92': 'viper',
  'bison-v8-74': 'bison',
  'valkyrie-85': 'valkyrie',
});

export function resolveVehicleBank(profile) {
  if (!profile) return 'asti';
  if (profile.sampleBank) return profile.sampleBank;
  if (profile.id && VEHICLE_BANK_BY_ID[profile.id]) return VEHICLE_BANK_BY_ID[profile.id];
  const hz = Number(profile.basePitchHz) || 46;
  const cyl = Number(profile.cylinders) || 4;
  if (cyl === 4) return 'asti';
  if (cyl === 6) return hz >= 54 ? 'viper' : 'valkyrie';
  if (hz >= 31) return 'ironclad';
  if (hz >= 27) return 'sierra';
  return 'bison';
}

// Trim MP3 priming/padding frames and crossfade tail into head with equal-power
// cos/sin windowing so every decoded loop repeats seamlessly with zero clicks.
export function makeSeamlessLoopBuffer(ctx, srcBuf, xfadeSec = 0.16) {
  const sr = srcBuf.sampleRate;
  const chCount = srcBuf.numberOfChannels;
  const trimHead = Math.min(Math.floor(sr * 0.045), Math.floor(srcBuf.length * 0.1));
  const trimTail = Math.min(Math.floor(sr * 0.065), Math.floor(srcBuf.length * 0.1));
  const usable = srcBuf.length - trimHead - trimTail;
  const xf = Math.min(Math.floor(sr * xfadeSec), Math.floor(usable * 0.25));
  const outLen = usable - xf;
  if (outLen < Math.floor(sr * 0.25) || xf < 16) return srcBuf;

  const out = ctx.createBuffer(chCount, outLen, sr);
  for (let c = 0; c < chCount; c++) {
    const src = srcBuf.getChannelData(c);
    const dst = out.getChannelData(c);
    dst.set(src.subarray(trimHead, trimHead + outLen));
    for (let i = 0; i < xf; i++) {
      const angle = (i / xf) * Math.PI * 0.5;
      const fadeIn = Math.sin(angle);
      const fadeOut = Math.cos(angle);
      const tailSample = src[trimHead + outLen + i];
      dst[i] = dst[i] * fadeIn + tailSample * fadeOut;
    }
  }
  return out;
}

// Deterministic PRNG for reproducible stereo Velvet-noise impulse responses.
function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// Procedural Stereo Space Convolver IRs (zero downloads, studio-clean):
// - 'valley': Placerville foothill amphitheater slapback + warm pine valley air
// - 'garage': Corrugated steel & concrete race bay tight metallic room
// - 'cabin':  Damped roll-caged interior box resonance
export function createSpaceIR(ctx, preset = 'valley') {
  const sr = ctx.sampleRate;
  const cfg =
    preset === 'garage'
      ? { dur: 0.52, rt60: 0.42, density: 1850, lpfHz: 3400, seed: 0x47524147, early: [
          [0.008, 0.34, 0.22], [0.015, 0.20, 0.31], [0.024, 0.24, 0.17],
          [0.036, 0.14, 0.21], [0.052, 0.11, 0.09],
        ] }
      : preset === 'cabin'
        ? { dur: 0.16, rt60: 0.12, density: 2600, lpfHz: 1450, seed: 0x43414249, early: [
            [0.004, 0.28, 0.26], [0.009, 0.16, 0.19], [0.017, 0.09, 0.08],
          ] }
        : { dur: 0.92, rt60: 0.78, density: 1400, lpfHz: 2400, seed: 0x56414c4c, early: [
            [0.019, 0.26, 0.14], [0.034, 0.14, 0.25], [0.058, 0.18, 0.11],
            [0.092, 0.10, 0.16], [0.138, 0.09, 0.08], [0.210, 0.06, 0.07],
          ] };

  const len = Math.max(64, Math.floor(sr * cfg.dur));
  const buf = ctx.createBuffer(2, len, sr);
  const L = buf.getChannelData(0);
  const R = buf.getChannelData(1);
  const rng = makeRng(cfg.seed);

  // Sparse early boundary reflections
  for (const [tSec, gL, gR] of cfg.early) {
    const idx = Math.floor(tSec * sr);
    if (idx > 0 && idx < len) {
      L[idx] += gL;
      R[idx] += gR;
    }
  }

  // Velvet-noise diffuse late tail (exponentially decaying signed +/-1 pulses)
  const grid = Math.max(4, Math.floor(sr / cfg.density));
  const decayTau = cfg.rt60 / 6.907755;
  for (let ch = 0; ch < 2; ch++) {
    const dst = ch === 0 ? L : R;
    for (let base = Math.floor(0.012 * sr); base + grid < len; base += grid) {
      const pos = base + Math.floor(rng() * grid);
      const t = pos / sr;
      const env = Math.exp(-t / decayTau) * 0.22;
      const sign = rng() < 0.5 ? -1 : 1;
      dst[pos] += sign * env;
    }
    // Single-pole air-absorption lowpass darkening the tail smoothly
    const alpha = Math.min(0.95, (2 * Math.PI * cfg.lpfHz) / (2 * Math.PI * cfg.lpfHz + sr));
    let lp = 0;
    for (let i = 0; i < len; i++) {
      lp += (dst[i] - lp) * alpha;
      dst[i] = lp;
    }
  }

  // Normalize IR energy to prevent ConvolverNode level blowup across sample rates
  let energy = 0;
  for (let i = 0; i < len; i++) energy += L[i] * L[i] + R[i] * R[i];
  const norm = energy > 1e-6 ? 0.55 / Math.sqrt(energy * 0.5) : 1;
  for (let i = 0; i < len; i++) {
    L[i] *= norm;
    R[i] *= norm;
  }
  return buf;
}

export function createSampleBank(resolveUrl = null) {
  const buffers = new Map();
  const pending = new Map();
  const metaById = new Map();
  const variantsByPrefix = new Map();
  const lastPick = new Map();
  let manifestLoaded = false;
  let manifestPromise = null;
  let activeCtx = null;
  let activeBank = 'asti';
  let scene = null;
  let generation = 0;
  let onReadyCallback = null;

  function urlFor(relPath) {
    const clean = relPath.replace(/^\.\//, '');
    if (typeof resolveUrl === 'function') {
      return resolveUrl(clean, `./${clean}`);
    }
    return `./${clean}`;
  }

  function registerVariant(id) {
    const m = id.match(/^(.+)_(\d+)$/);
    const key = m ? m[1] : id;
    let list = variantsByPrefix.get(key);
    if (!list) {
      list = [];
      variantsByPrefix.set(key, list);
    }
    if (!list.includes(id)) list.push(id);
  }

  async function loadManifest() {
    if (manifestLoaded) return true;
    if (manifestPromise) return manifestPromise;
    manifestPromise = (async () => {
      try {
        const res = await fetch(urlFor('audio-samples/manifest.json'));
        if (!res.ok) return false;
        const json = await res.json();
        if (!Array.isArray(json?.clips)) return false;
        for (const clip of json.clips) {
          if (!clip?.id || !clip?.file) continue;
          metaById.set(clip.id, clip);
          registerVariant(clip.id);
        }
        manifestLoaded = true;
        return true;
      } catch {
        return false;
      }
    })();
    const result = await manifestPromise;
    if (!result) manifestPromise = null;
    return result;
  }

  async function loadClip(ctx, id) {
    if (!ctx || buffers.has(id)) return buffers.get(id) ?? null;
    if (pending.has(id)) return pending.get(id);
    const meta = metaById.get(id);
    if (!meta) return null;
    const job = (async () => {
      try {
        const res = await fetch(urlFor(`audio-samples/${meta.file}`));
        if (!res.ok) return null;
        const arr = await res.arrayBuffer();
        const decoded = await ctx.decodeAudioData(arr);
        if (ctx !== activeCtx || ctx.state === 'closed') return null;
        const finalBuf = meta.loop ? makeSeamlessLoopBuffer(ctx, decoded, 0.16) : decoded;
        buffers.set(id, finalBuf);
        onReadyCallback?.(id, finalBuf, meta);
        return finalBuf;
      } catch {
        return null;
      } finally {
        pending.delete(id);
      }
    })();
    pending.set(id, job);
    return job;
  }

  async function loadQueue(ctx, ids, token) {
    let cursor = 0;
    const workers = Array.from({ length: Math.min(ids.length, 4) }, async () => {
      while (cursor < ids.length && token === generation && ctx.state !== 'closed') {
        await loadClip(ctx, ids[cursor++]);
      }
    });
    await Promise.all(workers);
  }

  // The sound board still requests the whole library. Game scenes only need
  // the player's four zones and, for a grid, one motor bed per opponent.
  async function warmup(ctx, vehicleBank = 'asti', nextScene = 'all') {
    activeCtx = ctx;
    activeBank = vehicleBank;
    scene = nextScene;
    const token = ++generation;
    if (!await loadManifest() || token !== generation) return;
    const ids = [];
    if (scene === 'garage') {
      // First input can be a key press with no pointer-down lead time.
      ids.push('garage_pin_1', 'garage_stamp_1', 'garage_paper_1', 'switch_click_1');
    } else {
      ids.push(...vehicleIds(activeBank), 'stinger_start_beep_1', 'stinger_start_go_1', 'horn_loop');
    }
    for (const [id, meta] of metaById) {
      if (scene === 'garage' && meta.category !== 'garage') continue;
      if (scene !== 'all' && scene !== 'garage') {
        if (id.startsWith('eng_') && !(scene === 'derby' && id.endsWith('_mid'))) continue;
        if (id === 'compressor_loop') continue;
        if (id.startsWith('garage_') || id === 'env_garage_ambience_loop') continue;
      }
      if (!buffers.has(id) && !ids.includes(id)) ids.push(id);
    }
    await loadQueue(ctx, ids, token);
  }

  function vehicleIds(bank) {
    const ids = ['idle', 'mid', 'rev', 'decel'].map(zone => `eng_${bank}_${zone}`);
    if (['asti', 'sierra', 'valkyrie'].includes(bank)) ids.push('compressor_loop');
    return ids;
  }

  function prioritizeVehicle(bank) {
    activeBank = bank || 'asti';
    if (!activeCtx || scene === 'garage' || !manifestLoaded) return;
    for (const id of vehicleIds(activeBank)) loadClip(activeCtx, id);
  }

  function get(id) {
    return buffers.get(id) ?? null;
  }

  // Pick a random variation without playing the same take twice in a row.
  function pick(prefix) {
    const list = variantsByPrefix.get(prefix);
    if (!list || list.length === 0) return buffers.get(prefix) ?? null;
    const ready = list.filter((id) => buffers.has(id));
    if (ready.length === 0) return null;
    if (ready.length === 1) return buffers.get(ready[0]);
    const prev = lastPick.get(prefix);
    let choice = ready[Math.floor(Math.random() * ready.length)];
    if (choice === prev) {
      choice = ready[(ready.indexOf(choice) + 1 + Math.floor(Math.random() * (ready.length - 1))) % ready.length];
    }
    lastPick.set(prefix, choice);
    return buffers.get(choice);
  }

  return {
    warmup,
    prioritizeVehicle,
    get,
    pick,
    setOnReady(fn) {
      onReadyCallback = fn;
    },
    get loadedCount() {
      return buffers.size;
    },
    get totalCount() {
      return metaById.size;
    },
    dispose() {
      generation++;
      activeCtx = null;
      onReadyCallback = null;
      buffers.clear();
      pending.clear();
    },
  };
}

// This index and its MP3s are deliberately separate from the garage manifest.
// Keep regions intact (no seamless loop trim) and decode at the context rate.
export function createPowertrainBank(resolveUrl) {
  const jobs = new Map();
  let index;
  function url(name) {
    const key = 'audio-samples/' + name;
    return resolveUrl ? resolveUrl(key, './' + key) : './' + key;
  }
  async function request(name) {
    const response = await fetch(url(name));
    if (!response.ok) throw new Error('Missing audio bank ' + name);
    return response;
  }
  function load(ctx, bank) {
    if (jobs.has(bank)) return jobs.get(bank);
    index ??= request('powertrains.json').then(r => r.json()).catch(e => {
      index = null;
      throw e;
    });
    const job = index.then(async entries => {
      const meta = entries[bank];
      if (!meta) throw new Error('Unknown engine ' + bank);
      const response = await request(meta.file);
      const decoded = await ctx.decodeAudioData(await response.arrayBuffer());
      const expected = decoded.sampleRate * meta.regionSeconds * (meta.rpm.length * 2 + Number(meta.intake) + meta.cutRegions);
      if (!meta.intake || ![0, 2].includes(meta.cutRegions) || Math.abs(decoded.length - expected) > 2) throw new Error('Invalid grain timing for ' + bank);
      return { ...meta, samples: decoded.getChannelData(0) };
    }).catch(e => {
      jobs.delete(bank);
      throw e;
    });
    jobs.set(bank, job);
    return job;
  }
  return { load, clear: () => jobs.clear() };
}
