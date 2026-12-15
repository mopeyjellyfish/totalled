// Single-Submit-Per-Frame WebGPU Queue Batcher (`sand-sim-racing` submitBatch architecture).
//
// In Safari WebKit / Apple Silicon Metal, every separate `GPUQueue.submit()` triggers an IPC
// roundtrip between WebContent and the GPU process plus a Metal command buffer commit.
// Batching all per-frame compute passes + shadow passes + main pass + post passes into ONE
// single `queue.submit(allCommandBuffers)` eliminates IPC overhead and alternating-frame stalls.

export function installWebGpuSubmitBatcher(renderer) {
  const device = renderer?.backend?.device;
  const queue = device?.queue;
  if (!queue || typeof queue.submit !== 'function') {
    return {
      installed: false,
      enabled: false,
      beginFrame() {},
      endFrame() {},
      flush() {},
      getStats: () => ({ installed: false, enabled: false, lastFrameBuffers: 0, lastFrameSubmits: 0 }),
    };
  }
  if (queue.__totalledBatcher) return queue.__totalledBatcher;

  const origSubmit = queue.submit.bind(queue);
  const origOnSubmitted = typeof queue.onSubmittedWorkDone === 'function'
    ? queue.onSubmittedWorkDone.bind(queue)
    : null;

  let enabled = true;
  let inFrame = false;
  let pending = [];
  let frameBuffers = 0;
  let frameSubmits = 0;
  let lastFrameBuffers = 0;
  let lastFrameSubmits = 0;

  function flush() {
    if (pending.length === 0) return;
    const toSend = pending;
    pending = [];
    frameSubmits++;
    origSubmit(toSend);
  }

  queue.submit = function batchedSubmit(commandBuffers) {
    if (!enabled || !inFrame) {
      if (pending.length > 0) flush();
      frameSubmits++;
      frameBuffers += commandBuffers?.length ?? 0;
      return origSubmit(commandBuffers);
    }
    if (commandBuffers && commandBuffers.length > 0) {
      for (let i = 0; i < commandBuffers.length; i++) {
        pending.push(commandBuffers[i]);
      }
      frameBuffers += commandBuffers.length;
    }
  };

  if (origOnSubmitted) {
    queue.onSubmittedWorkDone = function flushedOnSubmittedWorkDone() {
      flush();
      return origOnSubmitted();
    };
  }

  const batcher = {
    installed: true,
    get enabled() { return enabled; },
    set enabled(v) {
      enabled = !!v;
      if (!enabled) flush();
    },
    beginFrame() {
      frameBuffers = 0;
      frameSubmits = 0;
      inFrame = true;
    },
    endFrame() {
      inFrame = false;
      flush();
      lastFrameBuffers = frameBuffers;
      lastFrameSubmits = frameSubmits;
    },
    flush,
    getStats() {
      return {
        installed: true,
        enabled,
        lastFrameBuffers,
        lastFrameSubmits,
      };
    },
  };

  queue.__totalledBatcher = batcher;
  return batcher;
}
