import { useEffect, useRef, useState } from 'react';
import { Columns2, Image as ImageIcon, SlidersHorizontal } from 'lucide-react';
import type { BackdropId, CompareMode } from '../types/telegram';
import { BACKDROP_OPTIONS } from '../utils/imageProcessing';

interface CompareCanvasProps {
  originalUrl: string | null;
  resultUrl: string | null;
  isProcessing: boolean;
  statusMessage: string;
  progressPct: number;
  elapsedSeconds: number | null;
  compareMode: CompareMode;
  onCompareModeChange: (mode: CompareMode) => void;
  backdrop: BackdropId;
  onBackdropChange: (backdrop: BackdropId) => void;
  onCancel?: () => void;
  isStalled?: boolean;
  onRetryFast?: () => void;
}

export function CompareCanvas({
  originalUrl,
  resultUrl,
  isProcessing,
  statusMessage,
  progressPct,
  elapsedSeconds,
  compareMode,
  onCompareModeChange,
  backdrop,
  onBackdropChange,
  onCancel,
  isStalled,
  onRetryFast,
}: CompareCanvasProps) {
  const [splitPct, setSplitPct] = useState(50);
  const [origFailed, setOrigFailed] = useState(false);
  const [resFailed, setResFailed] = useState(false);
  const sliderBoxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setOrigFailed(false);
  }, [originalUrl]);

  useEffect(() => {
    setResFailed(false);
  }, [resultUrl]);

  const selectedBackdrop =
    BACKDROP_OPTIONS.find((item) => item.id === backdrop) ?? BACKDROP_OPTIONS[0];

  const backdropSurfaceClass =
    selectedBackdrop.id === 'transparent'
      ? 'bg-checkerboard'
      : selectedBackdrop.id === 'white'
        ? 'bg-white'
        : selectedBackdrop.id === 'yellow'
          ? 'bg-[#FDE047]'
          : 'bg-[#1C1917]';

  const updateSplitFromClientX = (clientX: number) => {
    const el = sliderBoxRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setSplitPct(Math.max(4, Math.min(96, Math.round(pct))));
  };

  return (
    <div className="bg-white border border-stone-900/10 rounded-2xl p-4 sm:p-5 shadow-xs">
      {/* Toolbar: Compare View Mode + Backdrop Swatches */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 mb-4 border-b border-stone-200/80">
        <div
          className="inline-flex items-center gap-1 p-1 bg-stone-100 rounded-xl"
          role="tablist"
          aria-label="Preview mode"
        >
          <button
            type="button"
            role="tab"
            aria-selected={compareMode === 'side-by-side'}
            onClick={() => onCompareModeChange('side-by-side')}
            className={`min-h-[40px] px-3 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              compareMode === 'side-by-side'
                ? 'bg-white text-stone-950 shadow-xs'
                : 'text-stone-600 hover:text-stone-950'
            }`}
          >
            <Columns2 className="w-3.5 h-3.5" aria-hidden="true" />
            Side by Side
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={compareMode === 'slider'}
            disabled={!resultUrl}
            onClick={() => onCompareModeChange('slider')}
            className={`min-h-[40px] px-3 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
              compareMode === 'slider'
                ? 'bg-white text-stone-950 shadow-xs'
                : 'text-stone-600 hover:text-stone-950'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
            Slider
          </button>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-stone-500 whitespace-nowrap">Background:</span>
          <div className="flex items-center gap-1.5" role="radiogroup" aria-label="Preview background">
            {BACKDROP_OPTIONS.map((option) => {
              const isSelected = option.id === backdrop;
              return (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  aria-label={option.label}
                  title={option.label}
                  onClick={() => onBackdropChange(option.id)}
                  className={`min-h-[36px] px-2.5 py-1 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    isSelected
                      ? 'border-stone-950 bg-stone-100 text-stone-950'
                      : 'border-stone-200 bg-white text-stone-600 hover:border-stone-300'
                  }`}
                >
                  <span
                    className={`w-3.5 h-3.5 rounded-sm border border-stone-300 shrink-0 ${option.swatchClass}`}
                    aria-hidden="true"
                  />
                  <span className="hidden sm:inline">{option.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Processing Progress Bar with Hardware-Accelerated Spinner & Cancel Support */}
      {isProcessing && (
        <div
          className="mb-4 p-3.5 rounded-xl bg-[#FEFCE8] border border-[#FDE047]"
          role="status"
          aria-live="polite"
        >
          <div className="flex items-center justify-between gap-3 text-sm font-semibold text-stone-900">
            <span className="inline-flex items-center gap-2.5 min-w-0">
              <span
                className="w-4 h-4 rounded-full border-2 border-[#CA8A04]/25 border-t-[#CA8A04] gpu-spinner shrink-0"
                aria-hidden="true"
              />
              <span className="truncate text-xs sm:text-sm">{statusMessage}</span>
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <span className="font-mono text-xs tabular-nums text-stone-950 font-bold">{progressPct}%</span>
              {onCancel && (
                <button
                  type="button"
                  onClick={onCancel}
                  className="text-[11px] font-bold text-stone-600 hover:text-red-700 px-2 py-0.5 rounded-md hover:bg-stone-200/60 transition-colors cursor-pointer"
                >
                  Cancel
                </button>
              )}
            </div>
          </div>
          <div className="w-full h-2 bg-[#FEF08A] rounded-full overflow-hidden mt-2.5">
            <div
              className="h-full bg-stone-900 transition-transform duration-200 origin-left"
              style={{ transform: `scaleX(${Math.max(0.03, progressPct / 100)})` }}
            />
          </div>

          {isStalled && (
            <div className="mt-3 pt-2.5 border-t border-[#FDE047]/80 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-amber-950">Taking longer on this phone?</span>
              {onRetryFast && (
                <button
                  type="button"
                  onClick={onRetryFast}
                  className="font-bold text-[#15803D] hover:text-[#166534] underline underline-offset-2 cursor-pointer"
                >
                  Switch to Fast (512px) & Retry
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Side-by-Side Comparison View */}
      {compareMode === 'side-by-side' || !resultUrl ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <figure className="flex flex-col">
            <figcaption className="flex items-center justify-between text-xs font-semibold text-stone-500 mb-2">
              <span>Original</span>
              <span className="font-mono text-[11px] font-normal text-stone-400">Input</span>
            </figcaption>
            <div className="bg-stone-100 rounded-xl min-h-[220px] sm:min-h-[300px] max-h-[400px] flex items-center justify-center overflow-hidden border border-stone-200/80">
              {!originalUrl ? (
                <div className="flex flex-col items-center gap-2.5 p-6 text-stone-600 text-xs">
                  <span
                    className="w-6 h-6 rounded-full border-2 border-stone-300 border-t-stone-900 gpu-spinner shrink-0"
                    aria-hidden="true"
                  />
                  <span>Loading photo preview...</span>
                </div>
              ) : origFailed ? (
                <div className="flex flex-col items-center gap-2 p-6 text-stone-400 text-xs">
                  <ImageIcon className="w-7 h-7" aria-hidden="true" />
                  <span>Preview unavailable</span>
                </div>
              ) : (
                <img
                  key={originalUrl}
                  src={originalUrl}
                  alt="Uploaded original photo"
                  referrerPolicy="no-referrer"
                  onError={() => setOrigFailed(true)}
                  className="max-w-full max-h-[380px] w-auto h-auto object-contain block"
                />
              )}
            </div>
          </figure>

          <figure className="flex flex-col">
            <figcaption className="flex items-center justify-between text-xs font-semibold text-stone-500 mb-2">
              <span>
                {resultUrl ? 'PNG Cutout' : isProcessing ? 'Removing background...' : 'PNG Cutout'}
              </span>
              {elapsedSeconds !== null && (
                <span className="font-mono text-[11px] tabular-nums text-[#15803D]">
                  {elapsedSeconds.toFixed(1)}s
                </span>
              )}
            </figcaption>
            <div
              className={`${backdropSurfaceClass} rounded-xl min-h-[220px] sm:min-h-[300px] max-h-[400px] flex items-center justify-center overflow-hidden border border-stone-200/80 relative`}
            >
              {resultUrl && !resFailed ? (
                <img
                  src={resultUrl}
                  alt="Background removed PNG cutout"
                  referrerPolicy="no-referrer"
                  onError={() => setResFailed(true)}
                  className="max-w-full max-h-[380px] w-auto h-auto object-contain block"
                />
              ) : (
                <div className="flex flex-col items-center justify-center gap-2.5 p-5 text-center bg-white/90 rounded-xl border border-stone-200 mx-4">
                  {isProcessing ? (
                    <span
                      className="w-6 h-6 rounded-full border-2 border-stone-300 border-t-stone-900 gpu-spinner shrink-0"
                      aria-hidden="true"
                    />
                  ) : (
                    <ImageIcon className="w-6 h-6 text-stone-400" aria-hidden="true" />
                  )}
                  <span className="text-xs font-medium text-stone-700">
                    {isProcessing ? 'Refining hair and edges...' : 'Cutout preview'}
                  </span>
                </div>
              )}
            </div>
          </figure>
        </div>
      ) : (
        /* Interactive Split Slider View */
        <div className="space-y-3">
          <div className="flex items-center justify-between text-xs text-stone-500">
            <span className="font-semibold">Left: Original · Right: Cutout</span>
            {elapsedSeconds !== null && (
              <span className="font-mono tabular-nums text-[#15803D]">
                Done ({elapsedSeconds.toFixed(1)}s)
              </span>
            )}
          </div>

          <div
            ref={sliderBoxRef}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              updateSplitFromClientX(e.clientX);
            }}
            onPointerMove={(e) => {
              if (e.buttons !== 1) return;
              updateSplitFromClientX(e.clientX);
            }}
            className={`relative select-none touch-none rounded-xl overflow-hidden border border-stone-200 min-h-[260px] sm:min-h-[360px] max-h-[460px] flex items-center justify-center cursor-ew-resize ${backdropSurfaceClass}`}
          >
            <img
              src={resultUrl}
              alt="Background removed PNG cutout"
              referrerPolicy="no-referrer"
              className="max-w-full max-h-[440px] w-auto h-auto object-contain block pointer-events-none"
            />

            {originalUrl && (
              <div
                className="absolute inset-0 flex items-center justify-center pointer-events-none"
                style={{ clipPath: `inset(0 ${100 - splitPct}% 0 0)` }}
              >
                <img
                  src={originalUrl}
                  alt="Original photo comparison"
                  referrerPolicy="no-referrer"
                  className="max-w-full max-h-[440px] w-auto h-auto object-contain block"
                />
              </div>
            )}

            <div
              className="absolute top-0 bottom-0 w-0.5 bg-stone-950/85 pointer-events-none"
              style={{ left: `${splitPct}%` }}
            >
              <div className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-9 h-9 rounded-full bg-[#FDE047] border-2 border-stone-950 shadow-sm flex items-center justify-center text-stone-950 font-bold text-xs">
                ↔
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <label htmlFor="compare-range" className="text-xs font-medium text-stone-500 shrink-0">
              Split
            </label>
            <input
              id="compare-range"
              type="range"
              min={4}
              max={96}
              value={splitPct}
              onChange={(e) => setSplitPct(Number(e.target.value))}
              aria-label="Original and cutout comparison slider"
              className="w-full accent-stone-900 cursor-pointer h-2"
            />
            <span className="font-mono text-xs tabular-nums text-stone-500 w-10 text-right shrink-0">
              {splitPct}%
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
