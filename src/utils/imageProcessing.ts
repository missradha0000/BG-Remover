import * as ort from 'onnxruntime-web';
import type { BackdropId, ModelQuality } from '../types/telegram';
import {
  clearPersistentModelCache,
  getModelBinaryWithCache,
  installPersistentModelCache,
} from './modelAssetCache';

export const MAX_BYTES = 12 * 1024 * 1024;
export const MAX_DIMENSION = 2048;

/**
 * BRIA RMBG-1.4 (Quantized ONNX, ~44 MB)
 * Default remote URL from Hugging Face, with fallback/support for a locally hosted file.
 */
export const RMBG_MODEL_REMOTE_URL =
  'https://huggingface.co/briaai/RMBG-1.4/resolve/main/onnx/model_quantized.onnx';
export const RMBG_MODEL_LOCAL_URL = './model_quantized.onnx';

// Configure ONNX Runtime Web WASM assets and single-thread safety for mobile WebViews
if (typeof window !== 'undefined') {
  ort.env.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.21.0/dist/';
  if (typeof crossOriginIsolated === 'undefined' || !crossOriginIsolated) {
    ort.env.wasm.numThreads = 1;
  }
}

let sessionInstance: ort.InferenceSession | null = null;
let sessionLoadingPromise: Promise<ort.InferenceSession> | null = null;

/**
 * Resolves the active model URL.
 * Checks if a locally hosted `model_quantized.onnx` file exists in the web root / public folder;
 * otherwise uses the direct Hugging Face CDN URL.
 */
async function resolveModelUrl(): Promise<string> {
  if (typeof window === 'undefined') return RMBG_MODEL_REMOTE_URL;
  try {
    const headCheck = await fetch(RMBG_MODEL_LOCAL_URL, { method: 'HEAD' });
    if (headCheck.ok) {
      return RMBG_MODEL_LOCAL_URL;
    }
  } catch {
    // Continue with remote URL
  }
  return RMBG_MODEL_REMOTE_URL;
}

/**
 * Loads and initializes the BRIA RMBG-1.4 ONNX inference session.
 * Reuses browser Cache Storage and IndexedDB so the 44MB model is fetched only once.
 * Enables WebGPU with WASM fallback for optimal mobile inference speed.
 */
async function getOrInitRmbgSession(
  onProgress?: (stage: 'fetch' | 'compute', pct: number) => void
): Promise<ort.InferenceSession> {
  if (sessionInstance) {
    return sessionInstance;
  }

  if (sessionLoadingPromise) {
    return sessionLoadingPromise;
  }

  sessionLoadingPromise = (async () => {
    installPersistentModelCache();

    const modelUrl = await resolveModelUrl();
    onProgress?.('fetch', 5);

    const modelBuffer = await getModelBinaryWithCache(modelUrl, (pct) => {
      onProgress?.('fetch', pct);
    });

    onProgress?.('compute', 10);

    // Optimize mobile speed: try WebGPU execution provider first, then WASM fallback
    let session: ort.InferenceSession;
    try {
      session = await ort.InferenceSession.create(modelBuffer, {
        executionProviders: ['webgpu', 'wasm'],
        graphOptimizationLevel: 'all',
      });
    } catch (gpuError) {
      console.warn('WebGPU execution provider failed, falling back to WASM:', gpuError);
      session = await ort.InferenceSession.create(modelBuffer, {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all',
      });
    }

    sessionInstance = session;
    return session;
  })();

  try {
    return await sessionLoadingPromise;
  } finally {
    sessionLoadingPromise = null;
  }
}

/**
 * Warms up the BRIA RMBG-1.4 ONNX inference session in the background
 * shortly after the web view loads.
 */
export async function warmUpBackgroundRemovalModel(_model?: ModelQuality): Promise<void> {
  try {
    await getOrInitRmbgSession();
  } catch (err) {
    console.warn('Background model warmup note:', err);
  }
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

/**
 * Executes BRIA RMBG-1.4 Quantized ONNX background removal directly on the client:
 * 1. Resizes input image to 1024x1024.
 * 2. Normalizes pixel values with mean [0.5, 0.5, 0.5] and std [1.0, 1.0, 1.0] (NCHW layout).
 * 3. Runs ONNX inference using WebGPU or WASM fallback.
 * 4. Applies output alpha mask back to original image resolution with GPU-accelerated canvas compositing.
 */
export async function runBackgroundRemoval(
  sourceBlob: Blob,
  _model: ModelQuality,
  onProgress: (stage: 'fetch' | 'compute', pct: number) => void
): Promise<CutoutResult> {
  const t0 = performance.now();

  // 1. Prepare and cap oversized source image to prevent mobile memory pressure
  onProgress('compute', 5);
  const prepared = await prepareHighDetailImage(sourceBlob);
  const { width: origWidth, height: origHeight } = prepared;

  // 2. Load or reuse cached BRIA RMBG-1.4 session
  let session: ort.InferenceSession;
  try {
    session = await getOrInitRmbgSession(onProgress);
  } catch (err) {
    // If cached model was corrupted, clear local cache and retry once cleanly
    await clearPersistentModelCache();
    session = await getOrInitRmbgSession(onProgress);
  }

  onProgress('compute', 25);

  // 3. Load prepared image into DOM element to draw onto 1024x1024 inference canvas
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    const url = URL.createObjectURL(prepared.blob);
    el.onload = () => {
      URL.revokeObjectURL(url);
      resolve(el);
    };
    el.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Failed to load image for inference.'));
    };
    el.src = url;
  });

  onProgress('compute', 35);

  // 4. Resize input image to 1024x1024 required by RMBG-1.4
  const inputSize = 1024;
  const canvas1024 = document.createElement('canvas');
  canvas1024.width = inputSize;
  canvas1024.height = inputSize;
  const ctx1024 = canvas1024.getContext('2d', { willReadFrequently: true });
  if (!ctx1024) throw new Error('Could not create 2D canvas context for inference.');

  ctx1024.drawImage(img, 0, 0, inputSize, inputSize);
  const { data: rgba } = ctx1024.getImageData(0, 0, inputSize, inputSize);

  onProgress('compute', 45);

  // 5. Normalize pixel values with mean [0.5, 0.5, 0.5] and std [1.0, 1.0, 1.0] in NCHW layout [1, 3, 1024, 1024]
  const numPixels = inputSize * inputSize;
  const floatData = new Float32Array(3 * numPixels);
  const rOffset = 0;
  const gOffset = numPixels;
  const bOffset = 2 * numPixels;

  for (let i = 0; i < numPixels; i++) {
    const pi = i * 4;
    floatData[rOffset + i] = rgba[pi] / 255.0 - 0.5;
    floatData[gOffset + i] = rgba[pi + 1] / 255.0 - 0.5;
    floatData[bOffset + i] = rgba[pi + 2] / 255.0 - 0.5;
  }

  const inputTensor = new ort.Tensor('float32', floatData, [1, 3, inputSize, inputSize]);

  onProgress('compute', 60);

  // 6. Run ONNX model inference
  const inputName = session.inputNames[0] || 'input';
  const feeds = { [inputName]: inputTensor };
  const results = await session.run(feeds);
  const outputName = session.outputNames[0] || 'output';
  const outputTensor = results[outputName];
  const rawMask = outputTensor.data as Float32Array;

  onProgress('compute', 80);

  // 7. Postprocess mask: min-max normalization per RMBG-1.4 specification
  let minVal = Infinity;
  let maxVal = -Infinity;
  for (let i = 0; i < numPixels; i++) {
    const v = rawMask[i];
    if (v < minVal) minVal = v;
    if (v > maxVal) maxVal = v;
  }
  const range = maxVal - minVal || 1.0;

  // Create 1024x1024 alpha mask canvas
  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = inputSize;
  maskCanvas.height = inputSize;
  const maskCtx = maskCanvas.getContext('2d');
  if (!maskCtx) throw new Error('Could not create mask canvas context.');

  const maskImageData = maskCtx.createImageData(inputSize, inputSize);
  const maskPixels = maskImageData.data;

  for (let i = 0; i < numPixels; i++) {
    const norm = (rawMask[i] - minVal) / range;
    const alpha = Math.max(0, Math.min(255, Math.round(norm * 255)));
    const pi = i * 4;
    maskPixels[pi] = 255;
    maskPixels[pi + 1] = 255;
    maskPixels[pi + 2] = 255;
    maskPixels[pi + 3] = alpha;
  }
  maskCtx.putImageData(maskImageData, 0, 0);

  onProgress('compute', 90);

  // 8. Apply output alpha mask back to original image resolution with bilinear smoothing
  const outCanvas = document.createElement('canvas');
  outCanvas.width = origWidth;
  outCanvas.height = origHeight;
  const outCtx = outCanvas.getContext('2d');
  if (!outCtx) throw new Error('Could not create output canvas context.');

  outCtx.imageSmoothingEnabled = true;
  outCtx.imageSmoothingQuality = 'high';

  // Draw full-resolution original image
  outCtx.drawImage(img, 0, 0, origWidth, origHeight);

  // Mask using the interpolated alpha mask
  outCtx.globalCompositeOperation = 'destination-in';
  outCtx.drawImage(maskCanvas, 0, 0, origWidth, origHeight);

  onProgress('compute', 98);

  // 9. Export transparent PNG blob
  const outputBlob = await new Promise<Blob>((resolve, reject) => {
    outCanvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Failed to generate PNG cutout.'));
      },
      'image/png',
      1.0
    );
  });

  onProgress('compute', 100);

  const elapsedSeconds = Number(((performance.now() - t0) / 1000).toFixed(1));
  return {
    blob: outputBlob,
    width: origWidth,
    height: origHeight,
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
