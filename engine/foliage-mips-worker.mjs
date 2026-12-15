// Dedicated Web Worker for off-main-thread foliage coverage-preserving mip generation.
// Uses transferable ArrayBuffers for zero-copy handoff to/from `foliage-mips.mjs`.

import { buildFoliageMipChain } from './foliage-mips.mjs';

self.onmessage = (ev) => {
  const { id, rgba, width, height, opts } = ev.data || {};
  try {
    const levels = buildFoliageMipChain(new Uint8ClampedArray(rgba), width, height, { ...opts, takeOwnership: true });
    const payload = levels.map(lv => ({
      buffer: lv.data.buffer,
      width: lv.width,
      height: lv.height,
    }));
    const transfers = payload.map(lv => lv.buffer);
    self.postMessage({ id, levels: payload }, transfers);
  } catch (err) {
    self.postMessage({ id, error: String(err?.message || err) });
  }
};
