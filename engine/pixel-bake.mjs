// Off-thread only on a cache miss. A restricted worker policy or a startup
// failure falls back to the exact same pixel generator on the main thread.
export async function bakePixels(cache, file, name, fallback, size) {
  if (typeof Worker === 'undefined' || !cache?.getVersionedUrl) return fallback();
  const url = key => cache.getVersionedUrl(key, new URL('../'+key, import.meta.url).href);
  let worker, timer;
  try {
    worker = new Worker(url('engine/pixel-bake-worker.mjs'), {type:'module'});
    return await new Promise((resolve,reject) => {
      timer = setTimeout(reject, 4000);
      worker.onerror = worker.onmessageerror = reject;
      worker.onmessage = ({data}) => data instanceof ArrayBuffer ? resolve(data) : reject();
      worker.postMessage({moduleUrl:url(file), name, size});
    });
  } catch {
    return fallback();
  } finally {
    clearTimeout(timer);
    worker?.terminate();
  }
}
