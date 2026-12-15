// Three r187 splits a uniforms group at every clean field and alignment gap.
// Upload the span once for small groups. Unchanged bytes in these gaps are
// valid because the group is backed by a complete CPU-side Float32Array.
// Storage buffers and independently updated array uniforms stay with Three.
export function coalesceUniformUploads(renderer) {
  const backend = renderer?.backend;
  if (!backend?.isWebGPUBackend || typeof backend.updateBinding !== 'function' ||
      typeof backend.get !== 'function' || !backend.device?.queue?.writeBuffer) return;
  const update = backend.updateBinding;
  backend.updateBinding = function (binding) {
    const ranges = binding.isUniformsGroup && binding.updateRanges;
    if (ranges?.length > 1 && binding.buffer instanceof Float32Array) {
      let start = ranges[0].start;
      let end = start + ranges[0].count;
      for (let i = 1; i < ranges.length; i++) {
        const range = ranges[i];
        start = Math.min(start, range.start);
        end = Math.max(end, range.start + range.count);
      }
      const data = binding.buffer;
      const count = end - start;
      if (start >= 0 && end <= data.length && count > 0 && count <= 1024) {
        const buffer = this.get(binding)?.buffer;
        if (buffer) {
          this.device.queue.writeBuffer(buffer, start * 4, data, start, count);
          return;
        }
      }
    }
    return update.call(this, binding);
  };
}
