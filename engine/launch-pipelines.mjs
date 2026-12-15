// Bake portable descriptors for the main material sweep as well as the
// shadow, bundle and atmospheric passes Three discovers on the first draw.
// Each adapter still compiles its own pipelines.
export const launchFile = 'launch-pipelines.json';
export const garageFile = 'garage-pipelines.json';
export const vehicleFile = 'vehicle-pipelines.json';

export function createLaunchPipelines(device, groups = new WeakMap()) {
  const indices = new Map();
  const ready = new Map();
  const pending = new Map();
  const validated = new Map();
  const stats = {submitted: 0, ready: 0, hits: 0, failed: 0};
  let disposed = false;
  function layout(handle, entries) {
    groups.set(handle, structuredClone(entries));
  }
  // Large writeTexture calls can stall the main thread behind shader
  // compilation. Fill a fresh mapped buffer and queue the copy in order.
  // Three calls this once per mip and layer and still handles any Y flip.
  let stagingAvailable = true;
  function upload(data, {offset = 0, bytesPerRow}, target, extent) {
    const size = bytesPerRow * extent.height;
    if (disposed || !stagingAvailable || !Number.isSafeInteger(offset) || offset < 0 ||
        !Number.isSafeInteger(size) || size < 512 * 1024 || bytesPerRow % 256 !== 0 ||
        size > device.limits.maxBufferSize || !ArrayBuffer.isView(data) ||
        offset + size > data.byteLength || extent.depthOrArrayLayers !== 1) return false;
    const start = performance.now();
    const source = device.createBuffer({size, usage: GPUBufferUsage.COPY_SRC, mappedAtCreation:true});
    try {
      const bytes = new Uint8Array(data.buffer, data.byteOffset + offset, size);
      const mapped = source.getMappedRange();
      if (mapped.byteLength < size) {
        // Let Three upload this layer through writeTexture. Avoid repeated
        // temporary allocations when the browser cannot map the full size.
        stagingAvailable = false;
        return false;
      }
      new Uint8Array(mapped).set(bytes);
      source.unmap();
      const encoder = device.createCommandEncoder();
      encoder.copyBufferToTexture({buffer:source, bytesPerRow}, target, extent);
      device.queue.submit([encoder.finish()]);
    } finally {
      source.destroy();
    }
    const cost = stats.staging ??= {copies:0, bytes:0, totalMs:0, maxMs:0};
    const elapsed = performance.now() - start;
    cost.copies++;
    cost.bytes += size;
    cost.totalMs += elapsed;
    cost.maxMs = Math.max(cost.maxMs, elapsed);
    return true;
  }
  function lookup(descriptor, handles, first, second, canWait = false) {
    if (disposed || !(ready.size || (canWait && pending.size))) return;
    const module = indices.get(first);
    if (module === undefined) return;
    const layout = handles.map(handle => groups.get(handle));
    if (layout.includes(undefined)) return;
    const exact = {...descriptor, layout, label: undefined};
    if (descriptor.compute) {
      exact.compute = {...descriptor.compute, module};
    } else {
      const fragment = indices.get(second);
      if (fragment === undefined) return;
      exact.vertex = {...descriptor.vertex, module};
      exact.fragment = {...descriptor.fragment, module: fragment};
    }
    // Compare the full descriptor, including depth state, sample count,
    // blending and binding visibility. A changed layout is a normal miss.
    const key = JSON.stringify(exact);
    const pipeline = ready.get(key);
    if (pipeline) {
      stats.hits++;
      return pipeline;
    }
    const job = canWait && !descriptor.compute && pending.get(key);
    if (!job) return;

    // Three immediately resets the descriptor, including its nested
    // multisample state. Keep an independent dictionary for fallback,
    // retaining the original device handles only.
    const retry = structuredClone(exact);
    retry.layout = descriptor.layout;
    retry.label = descriptor.label;
    retry.vertex.module = descriptor.vertex.module;
    retry.fragment.module = descriptor.fragment.module;
    stats.waits = (stats.waits ?? 0) + 1;
    return job.then(async () => {
      const finished = ready.get(key);
      if (finished) {
        stats.hits++;
        return finished;
      }
      // A rejected warmup or disposal must not invalidate Three's request.
      // Its original scope has already been closed before this callback.
      stats.retries = (stats.retries ?? 0) + 1;
      device.pushErrorScope('validation');
      let work, validation;
      try {
        work = device.createRenderPipelineAsync(retry);
      } finally {
        validation = device.popErrorScope();
      }
      const [result, error] = await Promise.all([work, validation]);
      if (error) throw error;
      return result;
    });
  }
  async function prime({codes, pipes}, covered = false, concurrency = Infinity, rollout = null) {
    const modules = new Map();
    codes.forEach((code, i) => indices.set(code, i));
    function shader(i) {
      if (!modules.has(i)) modules.set(i, device.createShaderModule({code: codes[i]}));
      return modules.get(i);
    }
    async function compile(record, key) {
      stats.submitted++;
      let work;
      // Pop before yielding. The ordinary renderer also uses error scopes.
      device.pushErrorScope('validation');
      try {
        const bindGroupLayouts = record.layout.map(entries => device.createBindGroupLayout({entries}));
        const desc = {...record, layout: device.createPipelineLayout({bindGroupLayouts})};
        for (const stage of ['vertex', 'fragment', 'compute']) {
          if (record[stage]) desc[stage] = {...record[stage], module: shader(record[stage].module)};
        }
        work = desc.compute ? device.createComputePipelineAsync(desc) : device.createRenderPipelineAsync(desc);
      } finally {
        const validation = device.popErrorScope();
        if (work) {
          const [pipeline, error] = await Promise.all([work, validation]);
          if (error) throw error;
          if (!disposed) {
            // Reuse only modules from a validated pipeline on this device.
            for (const stage of ['vertex', 'fragment', 'compute']) {
              const i = record[stage]?.module;
              if (i !== undefined) validated.set(codes[i], modules.get(i));
            }
            ready.set(key, pipeline);
            stats.ready++;
          }
        } else await validation;
      }
    }
    let cursor = 0;
    function submit(record) {
      const key = JSON.stringify(record);
      if (ready.has(key) || pending.has(key)) return;
      const job = compile(record, key).catch(() => { stats.failed++; });
      pending.set(key, job);
      job.then(() => pending.delete(key));
      return job;
    }
    // The small compute passes at the front of the pack can use spare
    // time as the car rolls out. Never fill the queue behind a slow GPU.
    // The cover releases the remaining jobs even if no other frame arrives.
    while (rollout?.active && !disposed && cursor < pipes.length) {
      await new Promise(resolve => { rollout.resume = resolve; });
      if (!rollout.active || disposed) break;
      for (let i = 0; i < 2 && pending.size < 4 && pipes[cursor]?.compute; i++) {
        if (submit(pipes[cursor++])) stats.duringRollout++;
      }
    }
    if (covered) {
      async function issue() {
        while (cursor < pipes.length && !disposed) {
          const job = submit(pipes[cursor++]);
          if (job) await job;
        }
      }
      await Promise.all(Array.from({length:Math.min(concurrency, pipes.length)}, issue));
    } else {
      const jobs = [];
      for (let i = 0; i < pipes.length && !disposed; i++) {
        jobs.push(submit(pipes[i]));
        if (i % 6 === 5) await new Promise(resolve => setTimeout(resolve, 10));
      }
      await Promise.all(jobs);
    }
  }
  function dispose() {
    disposed = true;
    ready.clear();
    pending.clear();
    validated.clear();
    indices.clear();
  }
  return {layout, lookup, upload, prime, dispose, stats, moduleFor: code => validated.get(code)};
}

// Read and parse the garage descriptors alongside the car. Waiting until
// renderer.init() can leave the fetch queued behind the first draw, even
// from a warm IndexedDB cache. Never stall the garage on speculative work.
export function readGaragePipelines(cache) {
  if (!cache.getHash(launchFile) || !cache.getHash(garageFile)) return;
  return cache.getBinary(garageFile, './' + garageFile)
    .then(({buffer}) => JSON.parse(new TextDecoder().decode(buffer)))
    .catch(() => null);
}

export function installLaunchPipelines(backend, cache) {
  if (!backend.device?.createRenderPipelineAsync || !cache.getHash(launchFile)) return;
  // Descriptors refer to indices local to each pack. Share just the
  // device layout handles, which can outlive the first garage frame.
  const layouts = new WeakMap();
  const library = createLaunchPipelines(backend.device, layouts);
  let transient, swapped = false;
  backend.launchPipelines = library;
  function warmTransient(file, prepared) {
    if (transient || !cache.getHash(file)) return;
    const pack = transient = createLaunchPipelines(backend.device, layouts);
    backend.launchPipelines = pack;
    const input = prepared ?? cache.getBinary(file, './' + file)
      .then(({buffer}) => JSON.parse(new TextDecoder().decode(buffer)));
    input.then(data => {
      if (transient !== pack) return;
      if (!data) { pack.stats.failed++; return; }
      // The garage is behind the loading screen. Don't insert a timer
      // between groups while the main thread constructs the first frame.
      return pack.prime(data, file === garageFile);
    }).catch(() => { pack.stats.failed++; });
    return pack.stats;
  }
  function warmGarage(startup, prepared) {
    if (!started && !transient) startup.garagePipelines = warmTransient(garageFile, prepared);
  }
  function warmVehicle(stats) {
    if (!started || swapped) return;
    swapped = true;
    stats.pipelines = warmTransient(vehicleFile);
  }
  function finishGarage() {
    transient?.dispose();
    transient = null;
    backend.launchPipelines = library;
  }
  let download, started = false;
  function request() {
    // Only fetch while browsing. Parse the pack once the player commits.
    download ??= cache.getBinary(launchFile, './' + launchFile).catch(() => null);
    return download;
  }
  const rollout = {active:false, resume:null};
  function afterRolloutFrame() {
    const resume = rollout.resume;
    rollout.resume = null;
    resume?.();
  }
  function endRollout() {
    rollout.active = false;
    afterRolloutFrame();
  }
  function start(stats, withGrid = false, rolling = false) {
    if (!rolling) endRollout();
    if (started) return;
    if (rolling) {
      rollout.active = true;
      library.stats.duringRollout = 0;
    }
    started = true;
    finishGarage();
    stats.pipelines = library.stats;
    request().then(file => {
      if (!file) return;
      const pack = JSON.parse(new TextDecoder().decode(file.buffer));
      const mode = withGrid && pack.grid ? pack.grid : pack;
      const swept = stats.surfaces && stats.precompiled === stats.surfaces
        ? new Set(mode.sweep) : null;
      const pipes = [];
      for (const [i,entry] of mode.pipes.entries()) {
        if (!swept?.has(i)) pipes.push(typeof entry === 'number' ? pack.pipes[entry] : entry);
      }
      // Bound the speculative queue ahead of terrain and atlas uploads.
      return library.prime({codes:pack.codes,pipes}, true, 32, rollout);
    }).catch(() => { library.stats.failed++; });
  }
  function stop() {
    endRollout();
    finishGarage();
    library.dispose();
    delete backend.launchPipelines;
    download = null;
  }
  return {request, start, afterRolloutFrame, stop, warmGarage, finishGarage, warmVehicle};
}
