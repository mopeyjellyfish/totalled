// Hash-Keyed Browser Binary Asset Cache (IndexedDB + Versioned HTTP Fallback).
//
// Caches heavy immutable binaries (`car.glb` 29 MB, `course.glb` 3.1 MB, `drive.wasm` 560 KB)
// directly in browser IndexedDB keyed by logical asset key -> `{ hash, buffer, storedAt }`.
//
// Invalidation guarantee:
// - Every page load fetches `asset-manifest.json` (`Cache-Control: no-cache`, ~1 KB).
// - A cached entry is ONLY returned when `cached.hash === manifest.files[key].hash` (exact SHA-256).
// - Whenever any asset updates, its SHA-256 hash changes -> cache misses immediately, fetches
//   `${url}?v=${hash}` (HTTP immutable!), overwrites the IndexedDB key with the new bytes, and
//   automatically prunes any obsolete keys no longer in the manifest.
// - Works reliably on macOS/iOS Safari & Chrome even over self-signed LAN HTTPS (unlike Service Workers).

import { attachCoveragePreservingMipsAsync } from './engine/foliage-mips.mjs';

const DB_NAME = 'totalled-asset-cache-v1';
const STORE_NAME = 'binaries';
const DB_VERSION = 1;

export function versionedUrl(url, hash) {
  if (!hash || typeof hash !== 'string') return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}v=${encodeURIComponent(hash)}`;
}

// Default IndexedDB storage adapter (returns null cleanly if IndexedDB is blocked or absent).
export function createIndexedDbStore(idb = typeof indexedDB !== 'undefined' ? indexedDB : null) {
  if (!idb || typeof idb.open !== 'function') return null;

  let dbPromise = null, connection;
  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      try {
        const req = idb.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME);
          }
        };
        req.onsuccess = () => { connection = req.result; resolve(connection); };
        req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
      } catch (err) {
        reject(err);
      }
    }).catch(() => null);
    return dbPromise;
  }

  return {
    async get(key) {
      const db = await openDb();
      if (!db) return null;
      return new Promise(resolve => {
        try {
          const tx = db.transaction(STORE_NAME, 'readonly');
          const req = tx.objectStore(STORE_NAME).get(key);
          req.onsuccess = () => resolve(req.result || null);
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
    },

    // IndexedDB clones the value during put(). With an open connection
    // avoid yielding before that call, so a caller can transfer its buffer
    // as soon as getBinary returns without an extra whole-file copy.
    get snapshotsOnPut() { return !!connection; },
    async put(key, value) {
      const db = connection ?? await openDb();
      if (!db) return false;
      return new Promise(resolve => {
        try {
          const tx = db.transaction(STORE_NAME, 'readwrite');
          tx.objectStore(STORE_NAME).put(value, key);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
          tx.onabort = () => resolve(false);
        } catch {
          resolve(false);
        }
      });
    },

    async keys() {
      const db = await openDb();
      if (!db) return null;
      return new Promise(resolve => {
        try {
          const tx = db.transaction(STORE_NAME, 'readonly');
          const req = tx.objectStore(STORE_NAME).getAllKeys();
          req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : null);
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
    },

    async del(key) {
      const db = await openDb();
      if (!db) return false;
      return new Promise(resolve => {
        try {
          const tx = db.transaction(STORE_NAME, 'readwrite');
          tx.objectStore(STORE_NAME).delete(key);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
        } catch {
          resolve(false);
        }
      });
    },

    async clear() {
      const db = await openDb();
      if (!db) return false;
      return new Promise(resolve => {
        try {
          const tx = db.transaction(STORE_NAME, 'readwrite');
          tx.objectStore(STORE_NAME).clear();
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
        } catch {
          resolve(false);
        }
      });
    },
  };
}

/**
 * Create a manifest-aware asset cache manager.
 * Accepts injectable `store` and `fetchBuffer` for 100% deterministic unit testing in Node.
 */
export function createAssetCache({
  manifest = null,
  store = createIndexedDbStore(),
  fetchBuffer = null,
  textureStart = null,
} = {}) {
  const files = (manifest && typeof manifest.files === 'object' && manifest.files) || {};
  const stats = {
    manifestVersion: manifest?.appVersion || null,
    hits: 0,
    misses: 0,
    invalidated: 0,
    savedBytes: 0,
    networkBytes: 0,
    entries: {},
  };
  // Pruning already reads the whole key inventory during garage startup.
  // A cold track load can skip the first lookup for each absent file instead
  // of queuing a read behind every outstanding IndexedDB write. Record local
  // requests even while keys() is pending so a late snapshot cannot mask them.
  const knownKeys = new Set();
  let indexed = false;
  const texturePool = new Map();
  const texturePromises = new Map();

  function getHash(key) {
    const entry = files[key];
    return typeof entry === 'string' ? entry : (entry?.hash || null);
  }

  function getVersionedUrl(key, fallbackUrl = key) {
    return versionedUrl(fallbackUrl, getHash(key));
  }

  // Prune any cached keys that are no longer referenced by the current manifest
  async function pruneObsolete(validKeys = Object.keys(files)) {
    if (!store || !validKeys.length) return 0;
    const validSet = new Set(validKeys);
    const existing = await store.keys();
    // A failed listing says nothing about which individual reads can hit.
    if (!Array.isArray(existing)) return 0;
    for (const key of existing) knownKeys.add(key);
    indexed = true;
    let removed = 0;
    for (const k of existing) {
      if (typeof k === 'string' && k.startsWith('computed:')) continue;
      if (!validSet.has(k)) {
        await store.del(k);
        removed++;
      }
    }
    return removed;
  }

  // Load a binary asset (`ArrayBuffer`) with exact SHA-256 hash verification against the manifest.
  async function getBinary(key, url, onProgress) {
    const expectedHash = getHash(key);
    const reqUrl = versionedUrl(url, expectedHash);
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();

    // 1. Check persistent IndexedDB cache ONLY when we have a manifest hash to validate against!
    if (store && expectedHash) {
      const check = !indexed || knownKeys.has(key);
      knownKeys.add(key);
      const cached = check ? await store.get(key) : null;
      if (cached && cached.hash === expectedHash && cached.buffer instanceof ArrayBuffer && cached.buffer.byteLength > 0) {
        const elapsedMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
        stats.hits++;
        stats.savedBytes += cached.buffer.byteLength;
        stats.entries[key] = {
          source: 'idb-cache',
          hash: expectedHash,
          bytes: cached.buffer.byteLength,
          ms: Math.round(elapsedMs * 10) / 10,
        };
        onProgress?.(cached.buffer.byteLength, cached.buffer.byteLength, true);
        return { buffer: cached.buffer, fromCache: true, hash: expectedHash };
      }
      if (cached && cached.hash !== expectedHash) {
        stats.invalidated++;
      }
    }

    // 2. Cache miss or hash changed -> fetch fresh bytes from content-addressed URL
    stats.misses++;
    let buffer;
    if (typeof fetchBuffer === 'function') {
      buffer = await fetchBuffer(reqUrl, onProgress ? (loaded, total) => onProgress(loaded, total, false) : undefined);
    } else {
      const res = await fetch(reqUrl);
      if (!res.ok) throw new Error(`Failed to fetch ${reqUrl} (${res.status})`);
      buffer = await res.arrayBuffer();
      onProgress?.(buffer.byteLength, buffer.byteLength, false);
    }

    const elapsedMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
    stats.networkBytes += buffer.byteLength;
    stats.entries[key] = {
      source: 'network',
      hash: expectedHash,
      bytes: buffer.byteLength,
      ms: Math.round(elapsedMs * 10) / 10,
    };

    // 3. Persist fresh bytes asynchronously (non-blocking if quota fails)
    if (store && expectedHash && buffer.byteLength > 0) {
      store.put(key, {
        hash: expectedHash,
        buffer: store.snapshotsOnPut ? buffer : buffer.slice(0),
        storedAt: Date.now(),
      }).catch(() => {});
    }

    return { buffer, fromCache: false, hash: expectedHash };
  }

  async function clear() {
    if (!store) return false;
    return store.clear();
  }

  function getStats() {
    return {
      ...stats,
      savedMb: Number((stats.savedBytes / (1024 * 1024)).toFixed(2)),
      networkMb: Number((stats.networkBytes / (1024 * 1024)).toFixed(2)),
    };
  }

  // Cache expensive deterministic procedural ArrayBuffers (e.g. terrain hydrology/rut grids) in IndexedDB!
  async function getComputedBuffer(key, version, computeFn) {
    const cacheKey = `computed:${key}`;
    const expected = String(version || 'v1');
    if (store) {
      const cached = await store.get(cacheKey);
      if (cached && cached.hash === expected && cached.buffer instanceof ArrayBuffer && cached.buffer.byteLength > 0) {
        stats.hits++;
        stats.savedBytes += cached.buffer.byteLength;
        return { buffer: cached.buffer, fromCache: true };
      }
    }
    const buffer = await computeFn();
    if (store && buffer instanceof ArrayBuffer && buffer.byteLength > 0) {
      store.put(cacheKey, {
        hash: expected,
        buffer: store.snapshotsOnPut ? buffer : buffer.slice(0),
        storedAt: Date.now(),
      }).catch(() => {});
    }
    return { buffer, fromCache: false };
  }

  // Decode a burst of static material maps in one short-lived worker.
  // Keep the compressed bytes available for browsers with no worker canvas.
  let decoder, serial = 0, idleTimer, disabled = false;
  const pending = new Map();
  function stopDecoder(failed) {
    disabled ||= failed;
    clearTimeout(idleTimer);
    decoder?.terminate();
    decoder = null;
    for (const resolve of pending.values()) resolve(null);
    pending.clear();
  }
  function decodePixels(buffer, flip) {
    if (disabled || typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') return null;
    try {
      clearTimeout(idleTimer);
      if (!decoder) {
        const file = 'engine/bitmap-worker.mjs';
        decoder = new Worker(getVersionedUrl(file, './'+file), {type:'module'});
        decoder.onerror = decoder.onmessageerror = () => stopDecoder(true);
        decoder.onmessage = ({data}) => {
          pending.get(data.id)?.(data.pixels ? data : null);
          pending.delete(data.id);
          if (!pending.size) {
            clearTimeout(idleTimer);
            idleTimer = setTimeout(() => stopDecoder(false), 3000);
          }
        };
      }
      const id = ++serial;
      const result = new Promise(resolve => pending.set(id, resolve));
      decoder.postMessage({id,buffer,flip});
      idleTimer = setTimeout(() => stopDecoder(true), 8000);
      return result;
    } catch {
      stopDecoder(true);
      return null;
    }
  }

  async function loadBitmapTexture(T, key, url) {
    const { buffer } = await getBinary(key, url);
    const coach = key.startsWith('textures/vehicles/shared/coach-');
    const staticMap = coach || key.startsWith('textures/garage/') ||
      /\/((paint|armor)_(alb|nrm|arm)|mill|oxblood|tread)\.webp$/.test(key);
    let bitmap;
    let decoded = staticMap && T.DataTexture && await decodePixels(buffer, !coach);
    if (!decoded) {
      bitmap = await createImageBitmap(new Blob([buffer]), {
        premultiplyAlpha:'none', colorSpaceConversion:'none',
      });
      if (staticMap && T.DataTexture && typeof OffscreenCanvas !== 'undefined') {
        try {
          const {width,height} = bitmap;
          const ctx = new OffscreenCanvas(width,height).getContext('2d',{willReadFrequently:true});
          if (!coach) ctx.setTransform(1,0,0,-1,0,height);
          ctx.drawImage(bitmap,0,0);
          decoded = {width,height,pixels:ctx.getImageData(0,0,width,height).data.buffer};
          bitmap.close();
        } catch { /* Keep bitmap for the native Texture fallback. */ }
      }
    }
    if (decoded) {
      const {width,height,pixels} = decoded;
      const tex = new T.DataTexture(new Uint8Array(pixels), width, height);
      tex.flipY = false;
      tex.magFilter = T.LinearFilter;
      tex.minFilter = T.LinearMipmapLinearFilter;
      tex.generateMipmaps = true;
      tex.needsUpdate = true;
      return tex;
    }
    const texture = new T.Texture(bitmap);
    texture.addEventListener('dispose', () => bitmap.close());
    texture.needsUpdate = true;
    return texture;
  }

  // Shared in-memory + IndexedDB-backed Texture loader (0 duplicate VRAM across Oval/Gatorback + 0 network on warm reload!)
  function loadTexture(T, relPath, {
    srgb = false,
    wrapS = null,
    wrapT = null,
    repeat = 1,
    anisotropy = 8,
    generateMipmaps = true,
    maxEdge = 0,
    foliageAlphaMips = null,
    trackArr = null,
  } = {}) {
    const cleanRel = String(relPath || '').replace(/^\.\//, '');
    const wS = wrapS ?? T.RepeatWrapping;
    const wT = wrapT ?? T.RepeatWrapping;
    const mipKey = foliageAlphaMips
      ? `fm${foliageAlphaMips.alphaCutoff ?? 0.29}_${foliageAlphaMips.tilesX ?? 1}x${foliageAlphaMips.tilesY ?? 1}_${foliageAlphaMips.maxScale ?? 2.6}`
      : '';
    const poolKey = `${cleanRel}|${srgb ? 1 : 0}|${wS}|${wT}|${repeat}|${maxEdge}|${mipKey}`;
    if (texturePool.has(poolKey)) {
      const existing = texturePool.get(poolKey);
      if (trackArr && texturePromises.has(poolKey)) trackArr.push(texturePromises.get(poolKey));
      return existing;
    }

    const url = getVersionedUrl(cleanRel, `./${cleanRel}`);
    if (typeof document === 'undefined' || typeof Blob === 'undefined') {
      let resolveDone;
      const done = new Promise(r => { resolveDone = r; });
      const tex = new T.TextureLoader().load(url, () => resolveDone(), undefined, () => resolveDone());
      tex.colorSpace = srgb ? T.SRGBColorSpace : T.NoColorSpace;
      tex.wrapS = wS;
      tex.wrapT = wT;
      if (repeat !== 1) tex.repeat.set(repeat, repeat);
      tex.anisotropy = anisotropy;
      tex.generateMipmaps = generateMipmaps;
      texturePool.set(poolKey, tex);
      texturePromises.set(poolKey, done);
      if (trackArr) trackArr.push(done);
      return tex;
    }

    const tex = new T.Texture();
    tex.colorSpace = srgb ? T.SRGBColorSpace : T.NoColorSpace;
    tex.wrapS = wS;
    tex.wrapT = wT;
    if (repeat !== 1) tex.repeat.set(repeat, repeat);
    tex.anisotropy = anisotropy;
    tex.generateMipmaps = generateMipmaps;

    const mime = cleanRel.endsWith('.webp')
      ? 'image/webp'
      : cleanRel.endsWith('.png')
        ? 'image/png'
        : 'image/jpeg';

    const done = (async () => {
      try {
        if (textureStart) await (typeof textureStart === 'function' ? textureStart() : textureStart);
        const { buffer } = await getBinary(cleanRel, `./${cleanRel}`);
        const blob = new Blob([buffer], { type: mime });
        const safeAttachFoliageMips = async (source, closeSourceOnReplace = null) => {
          if (!foliageAlphaMips || !source) return false;
          try {
            const ok = await attachCoveragePreservingMipsAsync(tex, source, {
              ...foliageAlphaMips,
              // This worker result has a single consumer. The original
              // compressed bytes remain available for the bitmap fallback.
              takeOwnership: source.data instanceof Uint8Array,
              minFilter: T.LinearMipmapLinearFilter,
            });
            if (ok && closeSourceOnReplace) {
              try { closeSourceOnReplace(); } catch {}
            }
            return ok;
          } catch {
            tex.mipmaps = [];
            tex.generateMipmaps = generateMipmaps;
            return false;
          }
        };
        // The impostor loader sets flipY synchronously on the shared texture.
        // Read it after the fetch. Upload pre-oriented raw levels directly so
        // WebGPU needn't synchronize its queue for every external-image mip.
        if (!maxEdge && T.DataTexture && (foliageAlphaMips || mime === 'image/jpeg' ||
            /_(normal_gl_1k|nrm|orm)\.webp$/i.test(cleanRel))) {
          const decoded = await decodePixels(buffer, tex.flipY);
          if (decoded) {
            const { width, height, pixels } = decoded;
            const image = { width, height, data: new Uint8Array(pixels) };
            if (!foliageAlphaMips || await safeAttachFoliageMips(image)) {
              if (!foliageAlphaMips) tex.image = image;
              tex.isDataTexture = true;
              tex.flipY = false;
              tex.needsUpdate = true;
              return;
            }
          }
        }
        if (!maxEdge && typeof createImageBitmap === 'function') {
          try {
            const bitmap = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
            tex.image = bitmap;
            const replaced = await safeAttachFoliageMips(bitmap, () => bitmap.close());
            if (!replaced) tex.addEventListener('dispose', () => bitmap.close());
            tex.needsUpdate = true;
            return;
          } catch { /* Fall back to the browser image decoder. */ }
        }
        const blobUrl = URL.createObjectURL(blob);
        const img = new Image();
        img.decoding = 'async';
        await new Promise((res, rej) => {
          img.onload = res;
          img.onerror = rej;
          img.src = blobUrl;
        });
        if (typeof img.decode === 'function') {
          try { await img.decode(); } catch { /* already loaded */ }
        }
        URL.revokeObjectURL(blobUrl);
        tex.image = img;
        let closeBitmap = null;
        // Reduce upload size only. The original in IndexedDB stays full size.
        const scale = maxEdge / Math.max(img.width, img.height);
        if (scale > 0 && scale < 1 && typeof createImageBitmap === 'function') {
          try {
            const reduced = await createImageBitmap(img, {
              resizeWidth: Math.round(img.width * scale), resizeHeight: Math.round(img.height * scale),
              resizeQuality: 'high', premultiplyAlpha: 'none', colorSpaceConversion: 'none',
            });
            tex.image = reduced;
            closeBitmap = () => reduced.close();
          } catch { /* Use the decoded original on unsupported devices. */ }
        }
        const replaced = await safeAttachFoliageMips(tex.image, closeBitmap);
        if (!replaced && closeBitmap) tex.addEventListener('dispose', closeBitmap);
        tex.needsUpdate = true;
      } catch {
        await new Promise(res => {
          const img = new Image();
          img.crossOrigin = 'anonymous';
          img.onload = async () => {
            try {
              tex.image = img;
              if (foliageAlphaMips) {
                try {
                  await attachCoveragePreservingMipsAsync(tex, img, {
                    ...foliageAlphaMips,
                    minFilter: T.LinearMipmapLinearFilter,
                  });
                } catch {
                  tex.mipmaps = [];
                  tex.generateMipmaps = generateMipmaps;
                }
              }
              tex.needsUpdate = true;
            } finally {
              res();
            }
          };
          img.onerror = () => res();
          img.src = url;
        });
      }
    })();

    texturePool.set(poolKey, tex);
    texturePromises.set(poolKey, done);
    if (trackArr) trackArr.push(done);
    return tex;
  }

  // Quietly pre-populate IndexedDB for secondary-track textures while idle (zero GPU allocation!)
  async function prefetchBinaries(relPaths = []) {
    if (!store) return 0;
    let prefetched = 0;
    for (let i = 0; i < relPaths.length; i++) {
      const cleanRel = String(relPaths[i] || '').replace(/^\.\//, '');
      const expected = getHash(cleanRel);
      if (!expected) continue;
      const existing = await store.get(cleanRel);
      if (existing && existing.hash === expected && existing.buffer instanceof ArrayBuffer && existing.buffer.byteLength > 0) {
        continue;
      }
      try {
        await getBinary(cleanRel, `./${cleanRel}`);
        prefetched++;
      } catch { /* ignore background prefetch failure */ }
    }
    return prefetched;
  }

  return {
    getHash,
    getVersionedUrl,
    getBinary,
    getComputedBuffer,
    loadBitmapTexture,
    loadTexture,
    texturesReady: () => Promise.all(texturePromises.values()),
    // Group decoded terrain uploads under the track loading cover.
    // Large queue.writeTexture calls made halfway through WebGPU pipeline
    // creation can block on the GPU process. Three owns the upload cache.
    primeTrackMaps(renderer) {
      for (const texture of texturePool.values()) {
        if (texture.version && texture.image?.width && !texture.mipmaps?.length) {
          renderer.initTexture(texture);
        }
      }
    },
    prefetchBinaries,
    pruneObsolete,
    clear,
    getStats,
  };
}

// The import map, the scene and the binary manifest must describe one release.
// Unstamped local previews have no build identifier. Older published pages
// only have the scene hash, and older scene modules don't pass their URL.
export function releaseRedirect(manifest, script, entryUrl, href) {
  if (!manifest?.appVersion || !script) return null;
  const build = script.dataset.build;
  const sceneHash = new URL(entryUrl || script.src).searchParams.get('v');
  const expected = manifest.files?.['drive-scene.mjs']?.hash;
  const mismatch = (build && (build !== manifest.appVersion || !entryUrl)) ||
    (sceneHash && expected && sceneHash !== expected);
  if (!mismatch) return null;
  const target = new URL(href);
  if (target.searchParams.has('_refresh')) {
    throw Error('Game update incomplete. Please retry when publishing finishes.');
  }
  target.searchParams.set('_refresh', manifest.appVersion);
  return target.href;
}

// A missing manifest is supported for local previews. Never start downloading
// cars with a known incompatible scene while the replacement page is loading.
export async function fetchAssetManifest(url = './asset-manifest.json', entryUrl) {
  let data;
  try {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) return null;
    data = await res.json();
  } catch {
    return null;
  }
  const script = globalThis.document?.querySelector('script[type="module"][src*="drive-scene.mjs"]');
  const redirect = releaseRedirect(data, script, entryUrl, globalThis.location?.href);
  if (redirect) {
    location.replace(redirect);
    return new Promise(() => {});
  }
  return data && typeof data === 'object' ? data : null;
}
