import { preload, removeBackground } from '@imgly/background-removal';
import type { BackdropId, ModelQuality } from '../types/telegram';
import { clearPersistentModelCache, installPersistentModelCache } from './modelAssetCache';

export const MAX_BYTES = 12 * 1024 * 1024;
export const MAX_DIMENSION = 2048;

type ProgressHandler = (stage: 'fetch' | 'compute', pct: number) => void;

const warmedModels = new Set<ModelQuality>();
const warmupPromises = new Map<ModelQuality, Promise<void>>();
const modelCacheMode = new Map<ModelQuality, RequestCache>();
let activeProgressHandler: ProgressHandler | null = null;

function dispatchProgress(key: string, current: number, total: number): void {
  if (!activeProgressHandler || total <= 0) return;
  const pct = Math.min(100, Math.max(0, Math.round((current / total) * 100)));
  activeProgressHandler(key.includes('fetch') ? 'fetch' : 'compute', pct);
}

function buildBaseConfig(model: ModelQuality, cacheMode?: RequestCache) {
  const effectiveCache = cacheMode ?? modelCacheMode.get(model) ?? 'force-cache';
  return {
    model,
    fetchArgs: {
      cache: effectiveCache,
    },
    output: {
      format: 'image/png' as const,
      quality: 1.0,
    },
    progress: dispatchProgress,
  };
}

/**
 * Warms up and caches the ONNX inference session + model assets once per quality level.
 * Reuses the memoized in-memory session across images and persistent Cache Storage/IndexedDB
 * across Telegram WebView re-opens.
 */
export function warmUpBackgroundRemovalModel(model: ModelQuality): Promise<void> {
  installPersistentModelCache();

  if (warmedModels.has(model)) {
    return Promise.resolve();
  }

  const existing = warmupPromises.get(model);
  if (existing) return existing;

  const task = preload(buildBaseConfig(model))
    .then(() => {
      warmedModels.add(model);
    })
    .catch(() => {
      warmedModels.delete(model);
      // Use a distinct cache mode on the next real run so lodash.memoize does not replay a rejected promise
      modelCacheMode.set(model, 'default');
    })
    .finally(() => {
      warmupPromises.delete(model);
    });

  warmupPromises.set(model, task);
  return task;
}

export interface PreparedImage {
  blob: Blob;
  width: number;
  height: number;
}

export interface CutoutResult {
  blob: Blob;
  width: number;
  height: number;
  elapsedSeconds: number;
}

export const BACKDROP_OPTIONS: ReadonlyArray<{
  id: BackdropId;
  label: string;
  hex: string | null;
  swatchClass: string;
}> = [
  { id: 'transparent', label: 'Transparent', hex: null, swatchClass: 'bg-checkerboard' },
  { id: 'white', label: 'White', hex: '#FFFFFF', swatchClass: 'bg-white' },
  { id: 'yellow', label: 'Yellow', hex: '#FDE047', swatchClass: 'bg-[#FDE047]' },
  { id: 'charcoal', label: 'Dark', hex: '#1C1917', swatchClass: 'bg-[#1C1917]' },
];

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

export function validateEndpointUrl(rawUrl: string): { valid: boolean; reason?: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: false, reason: 'Please enter a valid handler URL.' };
  }
  try {
    const parsed = new URL(trimmed);
    const isHttps = parsed.protocol === 'https:';
    const isLocalHttp =
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
    if (!isHttps && !isLocalHttp) {
      return { valid: false, reason: 'Only HTTPS URLs are allowed for security.' };
    }
    return { valid: true };
  } catch {
    return { valid: false, reason: 'Invalid URL format (example: https://example.com/send-png).' };
  }
}

export function prepareHighDetailImage(file: Blob): Promise<PreparedImage> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const tempUrl = URL.createObjectURL(file);

    img.onload = () => {
      URL.revokeObjectURL(tempUrl);
      let { width, height } = img;

      if (width <= MAX_DIMENSION && height <= MAX_DIMENSION) {
        resolve({ blob: file, width, height });
        return;
      }

      if (width > height) {
        height = Math.round((height * MAX_DIMENSION) / width);
        width = MAX_DIMENSION;
      } else {
        width = Math.round((width * MAX_DIMENSION) / height);
        height = MAX_DIMENSION;
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Could not initialize image canvas.'));
        return;
      }
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, width, height);

      canvas.toBlob(
        (blob) => {
          if (blob) {
            resolve({ blob, width, height });
          } else {
            reject(new Error('Could not prepare image for processing.'));
          }
        },
        'image/png',
        1.0
      );
    };

    img.onerror = () => {
      URL.revokeObjectURL(tempUrl);
      reject(new Error('Could not read the selected photo.'));
    };

    img.src = tempUrl;
  });
}

export async function runBackgroundRemoval(
  sourceBlob: Blob,
  model: ModelQuality,
  onProgress: (stage: 'fetch' | 'compute', pct: number) => void
): Promise<CutoutResult> {
  installPersistentModelCache();

  const t0 = performance.now();
  const prepared = await prepareHighDetailImage(sourceBlob);

  // If a background warmup for this model is already in flight, await it to avoid duplicate work
  const inFlightWarmup = warmupPromises.get(model);
  if (inFlightWarmup) {
    await inFlightWarmup;
  }

  let outputBlob: Blob;
  activeProgressHandler = onProgress;
  try {
    try {
      outputBlob = await removeBackground(prepared.blob, buildBaseConfig(model));
      warmedModels.add(model);
    } catch {
      // Recover cleanly if WebView cleared storage, evicted runtime buffers, or cached a broken chunk
      warmedModels.delete(model);
      await clearPersistentModelCache();
      modelCacheMode.set(model, 'reload');
      outputBlob = await removeBackground(prepared.blob, buildBaseConfig(model, 'reload'));
      warmedModels.add(model);
    }
  } finally {
    if (activeProgressHandler === onProgress) {
      activeProgressHandler = null;
    }
  }

  const elapsedSeconds = Number(((performance.now() - t0) / 1000).toFixed(1));
  return {
    blob: outputBlob,
    width: prepared.width,
    height: prepared.height,
    elapsedSeconds,
  };
}

export async function exportPngWithBackdrop(
  cutoutBlob: Blob,
  backdropId: BackdropId
): Promise<Blob> {
  const chosen = BACKDROP_OPTIONS.find((item) => item.id === backdropId);
  if (!chosen || !chosen.hex) {
    return cutoutBlob;
  }

  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(cutoutBlob);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth || img.width;
      canvas.height = img.naturalHeight || img.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Could not generate PNG output.'));
        return;
      }
      ctx.fillStyle = chosen.hex!;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0);
      canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(new Error('Could not export PNG file.'));
        },
        'image/png',
        1.0
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not load cutout image.'));
    };
    img.src = url;
  });
}

export function buildCutoutFileName(brandName: string, backdropId: BackdropId): string {
  const slug =
    brandName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'tveezal-bg';
  const suffix = backdropId === 'transparent' ? 'cutout' : `cutout-${backdropId}`;
  return `${slug}-${suffix}.png`;
}
