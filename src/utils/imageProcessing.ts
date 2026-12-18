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
 * High-precision standard model: IS-Net general use (FP16 ONNX, ~88 MB)
 * Avoids INT8 quantization noise and prevents transparent holes/dots on faces & shirts.
 */
export const ISNET_GENERAL_USE_REMOTE_URL =
  'https://huggingface.co/Ko033/isnet-general-use-onnx/resolve/main/onnx/model_fp16.onnx';

export const RMBG_FP16_REMOTE_URL =
  'https://huggingface.co/briaai/RMBG-1.4/resolve/main/onnx/model_fp16.onnx';

export const RMBG_QUANT_REMOTE_URL =
  'https://huggingface.co/briaai/RMBG-1.4/resolve/main/onnx/model_quantized.onnx';

// Candidate local files in public/ folder (checked in order of preference)
export const LOCAL_MODEL_CANDIDATES = [
  './isnet-general-use.onnx',
  './model_fp16.onnx',
  './model_quantized.onnx',
];

export const isMobileDevice = (): boolean => {
  if (typeof navigator === 'undefined') return false;
  return /Android|iPhone|iPad/i.test(navigator.userAgent);
};

// Enable hardware acceleration in ONNX Runtime Web
if (typeof window !== 'undefined') {
  ort.env.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.21.0/dist/';
  ort.env.wasm.simd = true;
  // On mobile devices, force single-thread WASM to prevent SharedArrayBuffer/worker thread deadlocks in Telegram WebView
  if (isMobileDevice()) {
    ort.env.wasm.numThreads = 1;
  } else {
    ort.env.wasm.numThreads =
      typeof navigator !== 'undefined' && navigator.hardwareConcurrency
        ? Math.min(4, navigator.hardwareConcurrency)
        : 2;
  }
}

let sessionInstance: ort.InferenceSession | null = null;
let sessionLoadingPromise: Promise<ort.InferenceSession> | null = null;

/**
 * Resolves the active model URL.
 * Checks if a locally hosted model file exists in the public directory;
 * otherwise uses the high-precision IS-Net FP16 CDN URL.
 */
async function resolveModelUrl(): Promise<string> {
  if (typeof window === 'undefined') return ISNET_GENERAL_USE_REMOTE_URL;
  for (const candidate of LOCAL_MODEL_CANDIDATES) {
    try {
      const headCheck = await fetch(candidate, { method: 'HEAD' });
      if (headCheck.ok) {
        return candidate;
      }
    } catch {
      // Check next candidate
    }
  }
  return ISNET_GENERAL_USE_REMOTE_URL;
}

/**
 * Loads and initializes the ONNX inference session.
 * Reuses browser Cache Storage and IndexedDB so the model is fetched only once.
 * Enables WebGPU with WASM fallback and graphOptimizationLevel: 'all' for optimal mobile inference speed.
 */
async function getOrInitInferenceSession(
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

    const isMobile = isMobileDevice();

    // On mobile devices, force pure WASM (disable WebGPU) to prevent mobile Telegram WebView freeze at 25%
    const executionProviders = isMobile ? ['wasm'] : ['webgpu', 'wasm'];

    let session: ort.InferenceSession;
    try {
      session = await ort.InferenceSession.create(modelBuffer, {
        executionProviders,
        graphOptimizationLevel: 'all',
      });
    } catch (primaryError) {
      console.warn('Primary execution provider failed, falling back to pure WASM:', primaryError);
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
 * Warms up the ONNX inference session in the background
 * shortly after the web view loads.
 */
export async function warmUpBackgroundRemovalModel(_model?: ModelQuality): Promise<void> {
  try {
    await getOrInitInferenceSession();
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
 * Executes high-precision background removal optimized for mobile speed:
 * 1. Resizes input tensor image to 512x512 (or 768x768 for high detail) for fast 2-5s mobile inference.
 * 2. Normalizes pixel values with mean [0.5, 0.5, 0.5] and std [1.0, 1.0, 1.0] (NCHW layout).
 * 3. Runs ONNX inference using SIMD, multi-threading, and WebGPU/WASM.
 * 4. Applies Min-Max normalization on the model's output tensor.
 * 5. Applies strict alpha clamping / thresholding:
 *    - normalized > 0.80 forced to 1.0 (alpha = 255) -> ZERO holes/dots inside face or clothing.
 *    - normalized < 0.20 forced to 0.0 (alpha = 0) -> ZERO background noise/halos.
 *    - values in between smoothly scaled for soft, natural edge feathering.
 * 6. Smoothly upscales alpha mask back to original resolution with GPU-accelerated canvas destination-in.
 */
export async function runBackgroundRemoval(
  sourceBlob: Blob,
  model: ModelQuality,
  onProgress: (stage: 'fetch' | 'compute', pct: number) => void
): Promise<CutoutResult> {
  const t0 = performance.now();

  // 1. Prepare and cap oversized source image to prevent mobile memory pressure
  onProgress('compute', 5);
  const prepared = await prepareHighDetailImage(sourceBlob);
  const { width: origWidth, height: origHeight } = prepared;

  // 2. Load or reuse cached session
  let session: ort.InferenceSession;
  try {
    session = await getOrInitInferenceSession(onProgress);
  } catch (err) {
    // If cached model was corrupted, clear local cache and retry once cleanly
    await clearPersistentModelCache();
    session = await getOrInitInferenceSession(onProgress);
  }

  onProgress('compute', 25);
  // Yield to browser main thread so Telegram WebView paints the 25% progress state smoothly
  await new Promise((resolve) => setTimeout(resolve, 10));

  // 3. Load prepared image into DOM element to draw onto inference canvas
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

  // 4. Optimize Model Input Size for Mobile Speed:
  // On mobile devices, force 512x512 "Fast" mode to complete inference in 2-4s without freezing.
  // On desktop, allow 768x768 for High Detail mode.
  const isMobile = isMobileDevice();
  const preferredSize = isMobile ? 512 : (model === 'isnet' ? 768 : 512);
  let inputSize = preferredSize;
  let results: ort.InferenceSession.OnnxValueMapType;

  const buildInputTensor = (size: number) => {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Could not create 2D canvas context for inference.');

    ctx.drawImage(img, 0, 0, size, size);
    const { data: rgba } = ctx.getImageData(0, 0, size, size);

    const numPixels = size * size;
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

    return new ort.Tensor('float32', floatData, [1, 3, size, size]);
  };

  onProgress('compute', 50);
  await new Promise((resolve) => setTimeout(resolve, 10));

  // 5. Run ONNX model inference (dynamically resolves input and output tensor names)
  const inputName = session.inputNames[0] || 'input_image';
  const outputName = session.outputNames[0] || 'output_image';

  try {
    const inputTensor = buildInputTensor(inputSize);
    results = await session.run({ [inputName]: inputTensor });
  } catch (dimErr) {
    // If the model enforces fixed 1024x1024 input (e.g. RMBG-1.4), fallback to 1024
    if (inputSize !== 1024) {
      inputSize = 1024;
      const inputTensor = buildInputTensor(1024);
      results = await session.run({ [inputName]: inputTensor });
    } else {
      throw dimErr;
    }
  }

  const outputTensor = results[outputName];
  const rawMask = outputTensor.data as Float32Array;
  const numPixels = inputSize * inputSize;

  onProgress('compute', 80);

  // 6. Postprocess mask: Min-Max normalization + strict alpha clamping (>0.80 -> 255, <0.20 -> 0)
  let minVal = Infinity;
  let maxVal = -Infinity;
  for (let i = 0; i < numPixels; i++) {
    const v = rawMask[i];
    if (v < minVal) minVal = v;
    if (v > maxVal) maxVal = v;
  }
  const range = maxVal - minVal || 1.0;

  // Strict clamping thresholds:
  // Any normalized value > 0.80 forced to 1.0 (alpha = 255) to completely fill tiny transparent dots in face/clothes.
  // Any normalized value < 0.20 forced to 0.0 (alpha = 0) to completely clean the background.
  const UPPER_THRESHOLD = 0.80;
  const LOWER_THRESHOLD = 0.20;
  const THRESHOLD_SPAN = UPPER_THRESHOLD - LOWER_THRESHOLD; // 0.60

  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = inputSize;
  maskCanvas.height = inputSize;
  const maskCtx = maskCanvas.getContext('2d');
  if (!maskCtx) throw new Error('Could not create mask canvas context.');

  const maskImageData = maskCtx.createImageData(inputSize, inputSize);
  const maskPixels = maskImageData.data;

  for (let i = 0; i < numPixels; i++) {
    const norm = (rawMask[i] - minVal) / range;
    let alpha: number;

    if (norm >= UPPER_THRESHOLD) {
      // Subject interior: 100% solid, zero holes or dots in face/clothes
      alpha = 255;
    } else if (norm <= LOWER_THRESHOLD) {
      // Background: 100% transparent, zero noise
      alpha = 0;
    } else {
      // Smooth feathering between 0.20 and 0.80 for soft hair and edges
      const smooth = (norm - LOWER_THRESHOLD) / THRESHOLD_SPAN;
      alpha = Math.max(0, Math.min(255, Math.round(smooth * 255)));
    }

    const pi = i * 4;
    maskPixels[pi] = 255;
    maskPixels[pi + 1] = 255;
    maskPixels[pi + 2] = 255;
    maskPixels[pi + 3] = alpha;
  }
  maskCtx.putImageData(maskImageData, 0, 0);

  onProgress('compute', 90);

  // 7. Smoothly upscale alpha mask back to original resolution with GPU-accelerated canvas destination-in
  const outCanvas = document.createElement('canvas');
  outCanvas.width = origWidth;
  outCanvas.height = origHeight;
  const outCtx = outCanvas.getContext('2d');
  if (!outCtx) throw new Error('Could not create output canvas context.');

  outCtx.imageSmoothingEnabled = true;
  outCtx.imageSmoothingQuality = 'high';

  // Draw full-resolution original image
  outCtx.drawImage(img, 0, 0, origWidth, origHeight);

  // Smoothly upscale and composite the alpha mask
  outCtx.globalCompositeOperation = 'destination-in';
  outCtx.drawImage(maskCanvas, 0, 0, origWidth, origHeight);

  onProgress('compute', 98);

  // 8. Export transparent PNG blob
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
