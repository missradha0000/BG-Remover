import * as ort from 'onnxruntime-web';
import type { BackdropId, ModelQuality } from '../types/telegram';
import {
  clearPersistentModelCache,
  getModelBinaryWithCache,
  hasCachedModelBinary,
  installPersistentModelCache,
} from './modelAssetCache';

export const MAX_BYTES = 20 * 1024 * 1024;
export const MAX_DIMENSION_DESKTOP = 2048;
export const MAX_DIMENSION_MOBILE = 1280;
export const MAX_DIMENSION_MOBILE_LOW_RAM = 960;
export const MAX_DIMENSION = MAX_DIMENSION_DESKTOP;

export const isMobileDevice = (): boolean => {
  if (typeof navigator === 'undefined') return false;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
};

export interface DeviceCapacityProfile {
  isMobile: boolean;
  lowMemory: boolean;
  maxDimensionFast: number;
  maxDimensionHigh: number;
  tensorSizeFast: number;
  tensorSizeHigh: number;
}

export function getDeviceCapacityProfile(): DeviceCapacityProfile {
  const mobile = isMobileDevice();
  const deviceMemory =
    typeof navigator !== 'undefined' && 'deviceMemory' in navigator
      ? Number((navigator as Navigator & { deviceMemory?: number }).deviceMemory)
      : undefined;
  const cores =
    typeof navigator !== 'undefined' && navigator.hardwareConcurrency
      ? navigator.hardwareConcurrency
      : 4;

  const lowMemory =
    mobile && ((typeof deviceMemory === 'number' && deviceMemory <= 3) || cores <= 4);

  if (!mobile) {
    return {
      isMobile: false,
      lowMemory: false,
      maxDimensionFast: 1600,
      maxDimensionHigh: MAX_DIMENSION_DESKTOP,
      tensorSizeFast: 512,
      tensorSizeHigh: 768,
    };
  }

  if (lowMemory) {
    return {
      isMobile: true,
      lowMemory: true,
      maxDimensionFast: MAX_DIMENSION_MOBILE_LOW_RAM,
      maxDimensionHigh: MAX_DIMENSION_MOBILE_LOW_RAM,
      tensorSizeFast: 512,
      tensorSizeHigh: 512,
    };
  }

  return {
    isMobile: true,
    lowMemory: false,
    maxDimensionFast: 1024,
    maxDimensionHigh: MAX_DIMENSION_MOBILE,
    tensorSizeFast: 512,
    tensorSizeHigh: 640,
  };
}

export function getMaxDimensionForDevice(model: ModelQuality = 'isnet_fp16'): number {
  const profile = getDeviceCapacityProfile();
  return model === 'isnet' ? profile.maxDimensionHigh : profile.maxDimensionFast;
}

/**
 * Yields to the browser paint loop so CSS spinners and status messages
 * render immediately without main-thread stutter.
 */
function yieldToPaint(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => window.setTimeout(resolve, 0));
    } else {
      window.setTimeout(resolve, 16);
    }
  });
}

/**
 * Safely releases GPU memory buffers allocated to an HTMLCanvasElement
 * without waiting for asynchronous garbage collection.
 */
export function releaseCanvas(canvas: HTMLCanvasElement | null): void {
  if (!canvas) return;
  try {
    const ctx = canvas.getContext('2d');
    if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    canvas.width = 0;
    canvas.height = 0;
  } catch {
    // Ignore canvas context cleanup quirks
  }
}

/**
 * High-precision standard model: IS-Net general use (FP16 ONNX)
 */
export const ISNET_GENERAL_USE_REMOTE_URL =
  'https://huggingface.co/Ko033/isnet-general-use-onnx/resolve/main/onnx/model_fp16.onnx';

export const RMBG_FP16_REMOTE_URL =
  'https://huggingface.co/briaai/RMBG-1.4/resolve/main/onnx/model_fp16.onnx';

export const RMBG_QUANT_REMOTE_URL =
  'https://huggingface.co/briaai/RMBG-1.4/resolve/main/onnx/model_quantized.onnx';

export const LOCAL_MODEL_CANDIDATES = [
  './isnet-general-use.onnx',
  './model_fp16.onnx',
  './model_quantized.onnx',
];

// Enable safe WASM execution in ONNX Runtime Web
if (typeof window !== 'undefined') {
  ort.env.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.21.0/dist/';
  ort.env.wasm.simd = true;
  if (isMobileDevice()) {
    // Mobile WebViews lack COOP/COEP headers for SharedArrayBuffer; keep single-threaded without proxy worker deadlocks
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
  } else {
    ort.env.wasm.numThreads =
      typeof navigator !== 'undefined' && navigator.hardwareConcurrency
        ? Math.min(4, navigator.hardwareConcurrency)
        : 2;
  }
}

let sessionInstance: ort.InferenceSession | null = null;
let sessionLoadingPromise: Promise<ort.InferenceSession> | null = null;
type SessionProgressListener = (stage: 'fetch' | 'compute', pct: number, detail?: string) => void;
const sessionProgressListeners = new Set<SessionProgressListener>();

function emitSessionProgress(stage: 'fetch' | 'compute', pct: number, detail?: string): void {
  for (const listener of sessionProgressListeners) {
    try {
      listener(stage, pct, detail);
    } catch {
      // Ignore subscriber error
    }
  }
}

let cachedResolvedModelUrl: string | null = null;

async function resolveModelUrl(): Promise<string> {
  if (cachedResolvedModelUrl) return cachedResolvedModelUrl;
  if (typeof window === 'undefined') return ISNET_GENERAL_USE_REMOTE_URL;

  for (const candidate of LOCAL_MODEL_CANDIDATES) {
    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 800);
      const headCheck = await fetch(candidate, { method: 'HEAD', signal: controller.signal });
      window.clearTimeout(timer);
      if (headCheck.ok) {
        cachedResolvedModelUrl = candidate;
        return candidate;
      }
    } catch {
      // Check next candidate or timed out quickly
    }
  }
  cachedResolvedModelUrl = ISNET_GENERAL_USE_REMOTE_URL;
  return ISNET_GENERAL_USE_REMOTE_URL;
}

/**
 * Loads and initializes the ONNX inference session.
 * Shares progress across concurrent callers (e.g. background warmup + active upload)
 * so the progress bar never freezes at 15% on mobile.
 */
async function getOrInitInferenceSession(
  onProgress?: SessionProgressListener,
  abortSignal?: AbortSignal
): Promise<ort.InferenceSession> {
  if (sessionInstance) {
    return sessionInstance;
  }

  if (onProgress) {
    sessionProgressListeners.add(onProgress);
  }

  try {
    if (!sessionLoadingPromise) {
      sessionLoadingPromise = (async () => {
        installPersistentModelCache();

        const modelUrl = await resolveModelUrl();
        emitSessionProgress('fetch', 5, 'Connecting to neural model cache...');

        const modelBuffer = await getModelBinaryWithCache(modelUrl, (pct) => {
          emitSessionProgress('fetch', pct, `Downloading AI model (${pct}%)...`);
        });

        emitSessionProgress('compute', 15, 'Compiling neural network...');
        await yieldToPaint();

        const isMobile = isMobileDevice();
        const executionProviders = isMobile ? ['wasm'] : ['webgpu', 'wasm'];

        let session: ort.InferenceSession;
        try {
          session = await ort.InferenceSession.create(modelBuffer, {
            executionProviders,
            graphOptimizationLevel: 'all',
          });
        } catch (primaryError) {
          console.warn('Primary execution provider failed, falling back to WASM:', primaryError);
          session = await ort.InferenceSession.create(modelBuffer, {
            executionProviders: ['wasm'],
            graphOptimizationLevel: 'all',
          });
        }

        sessionInstance = session;
        return session;
      })();
    }

    if (abortSignal?.aborted) {
      throw new DOMException('Background removal was cancelled.', 'AbortError');
    }

    if (abortSignal) {
      const abortPromise = new Promise<never>((_resolve, reject) => {
        const onAbort = () => {
          reject(new DOMException('Background removal was cancelled.', 'AbortError'));
        };
        if (abortSignal.aborted) {
          onAbort();
        } else {
          abortSignal.addEventListener('abort', onAbort, { once: true });
        }
      });
      return await Promise.race([sessionLoadingPromise, abortPromise]);
    }

    return await sessionLoadingPromise;
  } catch (err) {
    // Only reset shared loading promise if it actually rejected
    if (sessionLoadingPromise) {
      void sessionLoadingPromise.catch(() => {
        sessionLoadingPromise = null;
      });
    }
    throw err;
  } finally {
    if (onProgress) {
      sessionProgressListeners.delete(onProgress);
    }
  }
}

/**
 * Warms up the ONNX inference session silently.
 * On mobile, only pre-warms if the model binary is ALREADY cached locally,
 * avoiding a surprise 88 MB download/compile freeze right when the user picks a photo.
 */
export async function warmUpBackgroundRemovalModel(_model?: ModelQuality): Promise<void> {
  try {
    installPersistentModelCache();
    const modelUrl = await resolveModelUrl();
    if (isMobileDevice()) {
      const alreadyCached = await hasCachedModelBinary(modelUrl);
      if (!alreadyCached) {
        return; // Wait until user actually triggers photo processing
      }
    }
    await getOrInitInferenceSession();
  } catch (err) {
    console.warn('Background model warmup note:', err);
  }
}

export interface PreparedImage {
  blob: Blob;
  previewUrl: string;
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

/**
 * Loads an image element via ObjectURL or FileReader DataURL fallback.
 * FileReader fallback rescues Android/Telegram WebView content:// URIs where blob: URLs fail.
 */
function loadHtmlImageFromBlob(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(blob);

    const tryDataUrlFallback = () => {
      if (typeof FileReader === 'undefined') {
        reject(new Error('Could not read the selected photo. Please try a JPG or PNG image.'));
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result !== 'string') {
          reject(new Error('Could not read the selected photo.'));
          return;
        }
        const fallbackImg = new Image();
        fallbackImg.onload = () => resolve(fallbackImg);
        fallbackImg.onerror = () =>
          reject(new Error('Unsupported photo format. Please select a JPG, PNG, or WebP photo.'));
        fallbackImg.src = reader.result;
      };
      reader.onerror = () => {
        reject(new Error('Could not read the selected photo from device storage.'));
      };
      reader.readAsDataURL(blob);
    };

    img.onload = async () => {
      URL.revokeObjectURL(objectUrl);
      try {
        if (typeof img.decode === 'function') {
          await img.decode();
        }
      } catch {
        // Proceed even if decode() rejects on already-loaded image
      }
      resolve(img);
    };

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      img.src = '';
      tryDataUrlFallback();
    };

    img.src = objectUrl;
  });
}

function computeScaledDimensions(
  srcWidth: number,
  srcHeight: number,
  maxDimension: number
): { width: number; height: number } {
  if (srcWidth <= 0 || srcHeight <= 0) {
    throw new Error('Selected photo has invalid dimensions.');
  }
  if (srcWidth <= maxDimension && srcHeight <= maxDimension) {
    return { width: srcWidth, height: srcHeight };
  }
  if (srcWidth > srcHeight) {
    return {
      width: maxDimension,
      height: Math.max(1, Math.round((srcHeight * maxDimension) / srcWidth)),
    };
  }
  return {
    width: Math.max(1, Math.round((srcWidth * maxDimension) / srcHeight)),
    height: maxDimension,
  };
}

/**
 * Decodes ANY mobile photo (gallery, camera JPEG, PNG, WebP, Android content:// URI)
 * cleanly off the main thread when createImageBitmap is available, with automatic fallback
 * to ObjectURL and FileReader DataURL. Draws directly into a bounded HTMLCanvasElement once.
 */
async function decodePhotoToBoundedCanvas(
  file: Blob,
  maxDimension: number
): Promise<{ canvas: HTMLCanvasElement; width: number; height: number }> {
  // Strategy 1: Hardware-accelerated createImageBitmap (non-blocking C++ decoder, EXIF-aware)
  if (typeof createImageBitmap === 'function') {
    let probeBitmap: ImageBitmap | null = null;
    try {
      probeBitmap = await createImageBitmap(file);
      const { width, height } = computeScaledDimensions(
        probeBitmap.width,
        probeBitmap.height,
        maxDimension
      );

      let drawSource: ImageBitmap = probeBitmap;
      if (width !== probeBitmap.width || height !== probeBitmap.height) {
        try {
          const resizedBitmap = await createImageBitmap(probeBitmap, {
            resizeWidth: width,
            resizeHeight: height,
            resizeQuality: 'high',
          });
          probeBitmap.close();
          probeBitmap = null;
          drawSource = resizedBitmap;
        } catch {
          // Some Safari builds lack resizeWidth options; fall back to canvas drawImage scaling
        }
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        drawSource.close();
        throw new Error('Could not initialize image canvas.');
      }
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(drawSource, 0, 0, width, height);
      drawSource.close();
      return { canvas, width, height };
    } catch (bitmapErr) {
      if (probeBitmap) {
        try {
          probeBitmap.close();
        } catch {
          // Ignore
        }
      }
      console.warn('createImageBitmap fallback triggered:', bitmapErr);
    }
  }

  // Strategy 2 & 3: HTMLImageElement via ObjectURL -> FileReader DataURL fallback
  const img = await loadHtmlImageFromBlob(file);
  const srcWidth = img.naturalWidth || img.width;
  const srcHeight = img.naturalHeight || img.height;
  const { width, height } = computeScaledDimensions(srcWidth, srcHeight, maxDimension);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    img.src = '';
    throw new Error('Could not initialize image canvas.');
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, width, height);
  img.src = '';
  return { canvas, width, height };
}

/**
 * Prepares a fast, mobile-safe bounded image + preview URL from the user's upload.
 * Using JPEG/WebP/PNG appropriately avoids slow 2-3s main-thread PNG encoding on raw 12MP photos.
 */
export async function prepareHighDetailImage(
  file: Blob,
  maxDimension = getMaxDimensionForDevice()
): Promise<PreparedImage> {
  const { canvas, width, height } = await decodePhotoToBoundedCanvas(file, maxDimension);
  const previewBlob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => {
        releaseCanvas(canvas);
        if (b) resolve(b);
        else reject(new Error('Could not prepare image preview.'));
      },
      'image/jpeg',
      0.92
    );
  });

  const previewUrl = URL.createObjectURL(previewBlob);
  return {
    blob: previewBlob,
    previewUrl,
    width,
    height,
  };
}

/**
 * Executes high-precision background removal optimized for mobile speed and capacity:
 * 1. Decodes user upload once with multi-layer Android/iOS fallback (zero "Could not read photo" on content:// URIs).
 * 2. Adapts resolution & ONNX input size to phone RAM/CPU capacity.
 * 3. Never freezes UI progress when warmup download is in flight.
 * 4. Runs ONNX inference + Min-Max alpha matting + crisp high-res compositing.
 * 5. Immediately releases all intermediate canvases to prevent WebKit/Telegram OOM crashes.
 */
export async function runBackgroundRemoval(
  sourceBlob: Blob,
  model: ModelQuality,
  onProgress: (stage: 'fetch' | 'compute', pct: number, detail?: string) => void,
  abortSignal?: AbortSignal
): Promise<CutoutResult> {
  const checkAborted = () => {
    if (abortSignal?.aborted) {
      throw new DOMException('Background removal was cancelled.', 'AbortError');
    }
  };

  checkAborted();
  const t0 = performance.now();
  const profile = getDeviceCapacityProfile();

  // 1. Decode and bound oversized photo ONCE directly to an offscreen canvas
  onProgress('compute', 6, 'Reading photo into studio...');
  await yieldToPaint();
  checkAborted();

  const maxDim = model === 'isnet' ? profile.maxDimensionHigh : profile.maxDimensionFast;
  const { canvas: sourceCanvas, width: origWidth, height: origHeight } =
    await decodePhotoToBoundedCanvas(sourceBlob, maxDim);

  try {
    checkAborted();

    // 2. Load or reuse cached ONNX session (sharing live progress if warmup was in progress)
    onProgress('compute', 15, 'Initializing neural engine...');
    await yieldToPaint();
    checkAborted();

    let session: ort.InferenceSession;
    try {
      session = await getOrInitInferenceSession((stage, pct, detail) => {
        if (abortSignal?.aborted) return;
        if (stage === 'fetch') {
          onProgress('fetch', pct, detail || `Downloading AI model (${pct}%)...`);
        } else {
          const mapped = Math.round(15 + (pct / 100) * 15);
          onProgress('compute', mapped, detail || 'Compiling neural model...');
        }
      }, abortSignal);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw err;
      }
      checkAborted();
      // If cached model was corrupted, clear local cache and retry once cleanly
      sessionLoadingPromise = null;
      await clearPersistentModelCache();
      session = await getOrInitInferenceSession(onProgress, abortSignal);
    }

    checkAborted();
    onProgress('compute', 34, 'Preparing neural tensor...');
    await yieldToPaint();

    // 3. Build NCHW float32 tensor directly from already-decoded sourceCanvas (skipping redundant encode/decode!)
    const preferredSize = model === 'isnet' ? profile.tensorSizeHigh : profile.tensorSizeFast;
    let inputSize = preferredSize;
    let results: ort.InferenceSession.OnnxValueMapType;

    const buildInputTensor = (size: number) => {
      const tensorCanvas = document.createElement('canvas');
      tensorCanvas.width = size;
      tensorCanvas.height = size;
      const ctx = tensorCanvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('Could not create 2D canvas context for inference.');

      ctx.drawImage(sourceCanvas, 0, 0, size, size);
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

      releaseCanvas(tensorCanvas);
      return new ort.Tensor('float32', floatData, [1, 3, size, size]);
    };

    onProgress('compute', 48, 'Extracting background...');
    await yieldToPaint();
    checkAborted();

    const inputName = session.inputNames[0] || 'input_image';
    const outputName = session.outputNames[0] || 'output_image';

    let currentComputePct = 50;
    const progressTicker = window.setInterval(() => {
      if (currentComputePct < 78) {
        currentComputePct += 2;
        const detail =
          currentComputePct < 60
            ? 'Neural network segmenting subject...'
            : currentComputePct < 70
              ? 'Detecting fine hair and transparent boundaries...'
              : 'Generating matte alpha silhouette...';
        onProgress('compute', currentComputePct, detail);
      }
    }, 350);

    try {
      const inputTensor = buildInputTensor(inputSize);
      results = await session.run({ [inputName]: inputTensor });
    } catch (dimErr) {
      if (inputSize !== 1024) {
        inputSize = 1024;
        const inputTensor = buildInputTensor(1024);
        results = await session.run({ [inputName]: inputTensor });
      } else {
        throw dimErr;
      }
    } finally {
      window.clearInterval(progressTicker);
    }

    checkAborted();
    onProgress('compute', 80, 'Refining edge contrast...');
    await yieldToPaint();

    // 4. Postprocess alpha mask
    const outputTensor = results[outputName];
    const rawMask = outputTensor.data as Float32Array;
    const numPixels = inputSize * inputSize;

    let minVal = Infinity;
    let maxVal = -Infinity;
    for (let i = 0; i < numPixels; i++) {
      const v = rawMask[i];
      if (v < minVal) minVal = v;
      if (v > maxVal) maxVal = v;
    }
    const range = maxVal - minVal || 1.0;

    const UPPER_THRESHOLD = 0.80;
    const LOWER_THRESHOLD = 0.20;
    const THRESHOLD_SPAN = UPPER_THRESHOLD - LOWER_THRESHOLD;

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
        alpha = 255;
      } else if (norm <= LOWER_THRESHOLD) {
        alpha = 0;
      } else {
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

    checkAborted();
    onProgress('compute', 90, 'Compositing transparent cutout...');
    await yieldToPaint();

    // 5. Composite alpha mask over full-resolution sourceCanvas directly
    const outCanvas = document.createElement('canvas');
    outCanvas.width = origWidth;
    outCanvas.height = origHeight;
    const outCtx = outCanvas.getContext('2d');
    if (!outCtx) {
      releaseCanvas(maskCanvas);
      throw new Error('Could not create output canvas context.');
    }

    outCtx.imageSmoothingEnabled = true;
    outCtx.imageSmoothingQuality = 'high';
    outCtx.drawImage(sourceCanvas, 0, 0, origWidth, origHeight);

    outCtx.globalCompositeOperation = 'destination-in';
    outCtx.drawImage(maskCanvas, 0, 0, origWidth, origHeight);
    releaseCanvas(maskCanvas);

    checkAborted();
    onProgress('compute', 97, 'Encoding transparent PNG...');
    await yieldToPaint();

    const outputBlob = await new Promise<Blob>((resolve, reject) => {
      outCanvas.toBlob(
        (blob) => {
          releaseCanvas(outCanvas);
          if (blob) resolve(blob);
          else reject(new Error('Failed to generate PNG cutout.'));
        },
        'image/png',
        1.0
      );
    });

    checkAborted();
    onProgress('compute', 100, 'Done!');

    const elapsedSeconds = Number(((performance.now() - t0) / 1000).toFixed(1));
    return {
      blob: outputBlob,
      width: origWidth,
      height: origHeight,
      elapsedSeconds,
    };
  } finally {
    releaseCanvas(sourceCanvas);
  }
}

export async function exportPngWithBackdrop(
  cutoutBlob: Blob,
  backdropId: BackdropId
): Promise<Blob> {
  const chosen = BACKDROP_OPTIONS.find((item) => item.id === backdropId);
  if (!chosen || !chosen.hex) {
    return cutoutBlob;
  }

  const img = await loadHtmlImageFromBlob(cutoutBlob);
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth || img.width;
  canvas.height = img.naturalHeight || img.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    img.src = '';
    throw new Error('Could not generate PNG output.');
  }
  ctx.fillStyle = chosen.hex;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0);
  img.src = '';

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        releaseCanvas(canvas);
        if (blob) resolve(blob);
        else reject(new Error('Could not export PNG file.'));
      },
      'image/png',
      1.0
    );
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
