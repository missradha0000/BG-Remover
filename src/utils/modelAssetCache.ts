const CACHE_STORAGE_NAME = 'twiggy-bg-model-cache-v1';
const IDB_NAME = 'twiggy-bg-model-cache-v1';
const IDB_STORE_NAME = 'assets';

const MODEL_ASSET_HOST_RE = /^https:\/\/staticimgly\.com\/@imgly\/background-removal-data\//i;
const MODEL_BINARY_EXT_RE = /\.(onnx|wasm|mjs|json)(\?.*)?$/i;

interface StoredAssetRecord {
  url: string;
  contentType: string;
  buffer: ArrayBuffer;
  storedAt: number;
}

let isInstalled = false;
let nativeFetch: typeof window.fetch | null = null;
const inFlightRequests = new Map<string, Promise<Response>>();
let idbPromise: Promise<IDBDatabase | null> | null = null;

function isCacheableModelAsset(url: string): boolean {
  if (url.includes('isnet') || url.includes('IS-Net') || url.includes('model_fp16')) return true;
  if (url.includes('model_quantized.onnx') || url.includes('RMBG-1.4') || url.includes('BiRefNet')) return true;
  if (url.includes('onnxruntime-web')) return true;
  if (MODEL_ASSET_HOST_RE.test(url)) return true;
  if (url.includes('background-removal-data') && MODEL_BINARY_EXT_RE.test(url)) return true;
  if (MODEL_BINARY_EXT_RE.test(url)) return true;
  return false;
}

function getIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (idbPromise) return idbPromise;

  idbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const request = indexedDB.open(IDB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(IDB_STORE_NAME)) {
          db.createObjectStore(IDB_STORE_NAME, { keyPath: 'url' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        idbPromise = null;
        resolve(null);
      };
    } catch {
      idbPromise = null;
      resolve(null);
    }
  });

  return idbPromise;
}

async function readFromCacheStorage(url: string): Promise<Response | null> {
  if (typeof window === 'undefined' || !('caches' in window)) return null;
  try {
    const cache = await window.caches.open(CACHE_STORAGE_NAME);
    const match = await cache.match(url);
    return match ? match.clone() : null;
  } catch {
    return null;
  }
}

async function writeToCacheStorage(url: string, response: Response): Promise<boolean> {
  if (typeof window === 'undefined' || !('caches' in window)) return false;
  try {
    const cache = await window.caches.open(CACHE_STORAGE_NAME);
    await cache.put(url, response.clone());
    return true;
  } catch {
    return false;
  }
}

async function readFromIndexedDb(url: string): Promise<Response | null> {
  const db = await getIdb();
  if (!db) return null;

  return new Promise<Response | null>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE_NAME, 'readonly');
      const store = tx.objectStore(IDB_STORE_NAME);
      const req = store.get(url);
      req.onsuccess = () => {
        const record = req.result as StoredAssetRecord | undefined;
        if (!record || !(record.buffer instanceof ArrayBuffer) || record.buffer.byteLength === 0) {
          resolve(null);
          return;
        }
        resolve(
          new Response(record.buffer.slice(0), {
            status: 200,
            headers: {
              'Content-Type': record.contentType || 'application/octet-stream',
              'Content-Length': String(record.buffer.byteLength),
            },
          })
        );
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function writeToIndexedDb(url: string, response: Response): Promise<void> {
  const db = await getIdb();
  if (!db) return;

  try {
    const buffer = await response.clone().arrayBuffer();
    if (buffer.byteLength === 0) return;
    const contentType = response.headers.get('Content-Type') || 'application/octet-stream';

    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE_NAME, 'readwrite');
        const store = tx.objectStore(IDB_STORE_NAME);
        const record: StoredAssetRecord = {
          url,
          contentType,
          buffer,
          storedAt: Date.now(),
        };
        store.put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  } catch {
    // Gracefully ignore storage quota errors in constrained WebViews
  }
}

async function fetchModelAssetWithPersistence(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  url: string
): Promise<Response> {
  // 1. Check Cache Storage first (fastest native binary cache)
  const cacheHit = await readFromCacheStorage(url);
  if (cacheHit) return cacheHit;

  // 2. Fallback to IndexedDB (survives some WebViews where Cache API is disabled)
  const idbHit = await readFromIndexedDb(url);
  if (idbHit) {
    // Opportunistically repopulate Cache Storage
    void writeToCacheStorage(url, idbHit.clone());
    return idbHit;
  }

  // 3. Deduplicate concurrent network fetches for the same chunk
  const existing = inFlightRequests.get(url);
  if (existing) {
    const shared = await existing;
    return shared.clone();
  }

  const baseFetch = nativeFetch ?? window.fetch.bind(window);
  const networkPromise = baseFetch(input, init).then(async (response) => {
    if (response.ok) {
      // Persist cleanly in the background; gracefully ignore eviction/quota issues
      const storedInCache = await writeToCacheStorage(url, response.clone());
      if (!storedInCache) {
        await writeToIndexedDb(url, response.clone());
      }
    }
    return response;
  });

  inFlightRequests.set(url, networkPromise);
  try {
    const response = await networkPromise;
    return response.clone();
  } finally {
    inFlightRequests.delete(url);
  }
}

/**
 * Installs a lightweight, idempotent fetch interceptor scoped strictly to
 * @imgly/background-removal model/runtime assets so Telegram WebView reuses
 * downloaded models across images and WebView re-opens.
 */
export function installPersistentModelCache(): void {
  if (typeof globalThis === 'undefined' || isInstalled) return;
  if (typeof globalThis.fetch !== 'function') return;

  isInstalled = true;
  nativeFetch = globalThis.fetch.bind(globalThis);

  const wrappedFetch: typeof window.fetch = (
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    const method = (
      init?.method ||
      (input instanceof Request ? input.method : 'GET')
    ).toUpperCase();

    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    if (method === 'GET' && isCacheableModelAsset(url)) {
      return fetchModelAssetWithPersistence(input, init, url);
    }

    return nativeFetch!(input, init);
  };

  try {
    const desc = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
    if (desc && desc.get && !desc.set) {
      if (desc.configurable) {
        Object.defineProperty(globalThis, 'fetch', {
          value: wrappedFetch,
          writable: true,
          configurable: true,
          enumerable: desc.enumerable ?? true,
        });
      }
      // If getter-only and non-configurable (e.g. sandboxed preview iframe),
      // skip patching cleanly and rely on HTTP force-cache + memoized ONNX session.
      return;
    }

    if (!desc || desc.writable) {
      globalThis.fetch = wrappedFetch;
    } else if (desc.configurable) {
      Object.defineProperty(globalThis, 'fetch', {
        value: wrappedFetch,
        writable: true,
        configurable: true,
        enumerable: desc.enumerable ?? true,
      });
    }
  } catch {
    // Gracefully skip fetch patching if the host environment locks globalThis.fetch
  }
}

/**
 * Clears cached AI model assets so a clean re-download can recover
 * from truncated/corrupted WebView storage.
 */
export async function clearPersistentModelCache(): Promise<void> {
  if (typeof window !== 'undefined' && 'caches' in window) {
    try {
      await window.caches.delete(CACHE_STORAGE_NAME);
    } catch {
      // Ignore cache deletion failures
    }
  }

  const db = await getIdb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE_NAME, 'readwrite');
      tx.objectStore(IDB_STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function hasCachedModelBinary(url: string): Promise<boolean> {
  try {
    const cached = await readFromCacheStorage(url);
    if (cached) return true;
  } catch {
    // Ignore
  }
  try {
    const idb = await readFromIndexedDb(url);
    if (idb) return true;
  } catch {
    // Ignore
  }
  return false;
}

/**
 * Loads a model binary from browser Cache Storage or IndexedDB if present;
 * otherwise fetches with streaming progress and persists it locally without
 * duplicating multi-megabyte buffers synchronously in mobile RAM.
 */
export async function getModelBinaryWithCache(
  url: string,
  onProgress?: (pct: number) => void
): Promise<ArrayBuffer> {
  // 1. Check native Cache Storage
  try {
    const cachedResponse = await readFromCacheStorage(url);
    if (cachedResponse) {
      const buffer = await cachedResponse.arrayBuffer();
      if (buffer.byteLength > 1024 * 1024) {
        onProgress?.(100);
        return buffer;
      }
    }
  } catch {
    // Continue to IDB
  }

  // 2. Check IndexedDB
  try {
    const idbResponse = await readFromIndexedDb(url);
    if (idbResponse) {
      const buffer = await idbResponse.arrayBuffer();
      if (buffer.byteLength > 1024 * 1024) {
        onProgress?.(100);
        return buffer;
      }
    }
  } catch {
    // Continue to network fetch
  }

  // 3. Network fetch with streaming progress
  onProgress?.(1);
  const response = await fetch(url, { mode: 'cors' });
  if (!response.ok) {
    throw new Error(`Failed to load model from ${url}: HTTP ${response.status}`);
  }

  const lengthHeader = response.headers.get('content-length');
  const totalBytes = lengthHeader ? parseInt(lengthHeader, 10) : 88_000_000;

  let arrayBuffer: ArrayBuffer;
  const reader = response.body?.getReader();

  if (reader && typeof ReadableStream !== 'undefined') {
    const chunks: Uint8Array[] = [];
    let receivedBytes = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        receivedBytes += value.length;
        if (totalBytes > 0 && onProgress) {
          const pct = Math.min(99, Math.max(1, Math.round((receivedBytes / totalBytes) * 100)));
          onProgress(pct);
        }
      }
    }

    const merged = new Uint8Array(receivedBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }
    chunks.length = 0; // Release chunk references immediately
    arrayBuffer = merged.buffer;
  } else {
    arrayBuffer = await response.arrayBuffer();
  }

  onProgress?.(100);

  // 4. Persist to Cache Storage first, falling back to IndexedDB only if Cache Storage fails
  window.setTimeout(() => {
    try {
      const storeResponse = new Response(arrayBuffer, {
        status: 200,
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(arrayBuffer.byteLength),
        },
      });
      void writeToCacheStorage(url, storeResponse.clone()).then((stored) => {
        if (!stored) {
          void writeToIndexedDb(url, storeResponse);
        }
      });
    } catch {
      // Ignore storage quota or restricted WebView errors
    }
  }, 50);

  return arrayBuffer;
}

