import { useCallback, useEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Loader2,
  RotateCcw,
  Send,
  Share2,
  Upload,
} from 'lucide-react';
import { ChannelGateModal } from './components/ChannelGateModal';
import { CompareCanvas } from './components/CompareCanvas';
import { PromoBannerCarousel } from './components/PromoBannerCarousel';
import { SaveImageModal } from './components/SaveImageModal';
import { SiteFooter } from './components/SiteFooter';
import {
  AD_CONTACT,
  getApiBaseUrl,
  PROMO_BANNERS,
  SITE_BRAND_NAME,
} from './data/siteConfig';
import {
  FREE_IMAGE_LIMIT,
  getTelegramWebApp,
  isInsideTelegramContext,
  loadUsageState,
  saveUsageState,
  TELEGRAM_CHANNEL_HANDLE,
  TELEGRAM_CHANNEL_NAME,
  TELEGRAM_CHANNEL_URL,
  type BackdropId,
  type CompareMode,
  type ModelQuality,
  type UsageState,
} from './types/telegram';
import { sendCutoutToTelegramChat } from './utils/telegramDelivery';
import {
  buildCutoutFileName,
  exportPngWithBackdrop,
  formatFileSize,
  getMaxDimensionForDevice,
  isMobileDevice,
  MAX_BYTES,
  prepareHighDetailImage,
  runBackgroundRemoval,
  warmUpBackgroundRemovalModel,
} from './utils/imageProcessing';
import { installPersistentModelCache } from './utils/modelAssetCache';

type BannerKind = 'info' | 'success' | 'error';

interface FeedbackBanner {
  kind: BannerKind;
  text: string;
}

function BrandWordmark({ name }: { name: string }) {
  const match = name.trim().match(/^(.*?)(\s+BG)$/i);
  if (match && match[1]) {
    return (
      <>
        <span className="text-stone-950">{match[1]}</span>{' '}
        <span className="text-[#EAB308]">{match[2].trim()}</span>
      </>
    );
  }
  return <span className="text-stone-950">{name}</span>;
}

export default function App() {
  const [usage, setUsage] = useState<UsageState>(() => loadUsageState());
  const [serverBotConfigured, setServerBotConfigured] = useState<boolean | null>(null);
  const [channelGateOpen, setChannelGateOpen] = useState(false);
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [saveModalUrl, setSaveModalUrl] = useState<string | null>(null);
  const [saveModalBlob, setSaveModalBlob] = useState<Blob | null>(null);

  const [sourceBlob, setSourceBlob] = useState<Blob | null>(null);
  const [originalUrl, setOriginalUrl] = useState<string | null>(null);
  const [resultUrl, setResultUrl] = useState<string | null>(null);
  const [cutoutBlob, setCutoutBlob] = useState<Blob | null>(null);
  const [dimensions, setDimensions] = useState<{ width: number; height: number } | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState<number | null>(null);

  // On mobile devices, default to 'isnet_fp16' (Fast 512x512) mode to prevent 25% freeze
  const [modelQuality, setModelQuality] = useState<ModelQuality>(() =>
    isMobileDevice() ? 'isnet_fp16' : 'isnet'
  );
  const [compareMode, setCompareMode] = useState<CompareMode>('side-by-side');
  const [backdrop, setBackdrop] = useState<BackdropId>('transparent');

  const [studioActive, setStudioActive] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [statusMessage, setStatusMessage] = useState('');
  const [isStalled, setIsStalled] = useState(false);

  const [isSendingToChat, setIsSendingToChat] = useState(false);
  const [sentToChat, setSentToChat] = useState(false);
  const [banner, setBanner] = useState<FeedbackBanner | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const jobIdRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const watchdogTimerRef = useRef<number | null>(null);
  const originalUrlRef = useRef<string | null>(null);
  const resultUrlRef = useRef<string | null>(null);
  const pendingActionRef = useRef<{ type: 'picker' } | { type: 'blob'; blob: Blob } | null>(null);

  const requiresChannelJoin = !usage.unlimitedUnlocked && usage.usedCount >= FREE_IMAGE_LIMIT;
  const tg = getTelegramWebApp();
  const isInsideTelegram = isInsideTelegramContext(tg);

  useEffect(() => {
    installPersistentModelCache();

    const tg = getTelegramWebApp();
    if (tg) {
      tg.ready();
      tg.expand();
    }

    // Quietly warm up cached model/session after initial paint so first cutout is fast
    const idleTimer = window.setTimeout(() => {
      void warmUpBackgroundRemovalModel(isMobileDevice() ? 'isnet_fp16' : 'isnet');
    }, 600);

    let cancelled = false;
    fetch(`${getApiBaseUrl()}/api/telegram-status`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { configured?: boolean } | null) => {
        if (!cancelled) {
          setServerBotConfigured(Boolean(data?.configured));
        }
      })
      .catch(() => {
        if (!cancelled) setServerBotConfigured(false);
      });

    return () => {
      cancelled = true;
      window.clearTimeout(idleTimer);
    };
  }, []);

  useEffect(() => {
    document.title = `${SITE_BRAND_NAME} — Background Remover`;
  }, []);

  const saveModalUrlRef = useRef<string | null>(null);
  saveModalUrlRef.current = saveModalUrl;

  useEffect(() => {
    return () => {
      if (originalUrlRef.current) URL.revokeObjectURL(originalUrlRef.current);
      if (resultUrlRef.current) URL.revokeObjectURL(resultUrlRef.current);
      if (saveModalUrlRef.current) URL.revokeObjectURL(saveModalUrlRef.current);
    };
  }, []);

  const replaceOriginalUrl = (nextUrl: string | null) => {
    if (originalUrlRef.current) {
      URL.revokeObjectURL(originalUrlRef.current);
    }
    originalUrlRef.current = nextUrl;
    setOriginalUrl(nextUrl);
  };

  const replaceResultUrl = (nextUrl: string | null) => {
    if (resultUrlRef.current) {
      URL.revokeObjectURL(resultUrlRef.current);
    }
    resultUrlRef.current = nextUrl;
    setResultUrl(nextUrl);
  };

  const processBlob = useCallback(async (file: Blob, quality: ModelQuality, countUsage = true) => {
    if (file.type && !file.type.startsWith('image/') && file.type !== 'application/octet-stream') {
      setBanner({
        kind: 'error',
        text: 'Please choose a photo (JPG, PNG, WebP, or gallery image).',
      });
      return;
    }
    if (file.size > MAX_BYTES) {
      setBanner({
        kind: 'error',
        text: 'File is larger than 20 MB. Please select a smaller image.',
      });
      return;
    }

    // Cancel any previous in-flight task
    abortControllerRef.current?.abort();
    if (watchdogTimerRef.current !== null) {
      window.clearTimeout(watchdogTimerRef.current);
      watchdogTimerRef.current = null;
    }

    const abortController = new AbortController();
    abortControllerRef.current = abortController;
    const currentJobId = ++jobIdRef.current;

    // Immediately switch UI into Studio view so screen never looks frozen for 2-3s while decoding
    setStudioActive(true);
    setIsStalled(false);
    setBanner(null);
    setSentToChat(false);
    setIsSendingToChat(false);
    setCutoutBlob(null);
    setElapsedSeconds(null);
    setDimensions(null);
    setSourceBlob(file);
    replaceOriginalUrl(null);
    replaceResultUrl(null);
    setCompareMode('side-by-side');

    setIsProcessing(true);
    setProgressPct(3);
    setStatusMessage('Reading selected photo...');

    // Yield one animation frame so React paints the studio loading screen immediately
    await new Promise<void>((resolve) => {
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => window.setTimeout(resolve, 0));
      } else {
        window.setTimeout(resolve, 16);
      }
    });

    if (jobIdRef.current !== currentJobId || abortController.signal.aborted) return;

    // Mobile watchdog: trigger stall warning if processing exceeds 28s
    watchdogTimerRef.current = window.setTimeout(() => {
      if (jobIdRef.current === currentJobId) {
        setIsStalled(true);
      }
    }, 28000);

    try {
      // Decode & downscale once cleanly with createImageBitmap + FileReader fallback
      const maxDim = getMaxDimensionForDevice(quality);
      const prepared = await prepareHighDetailImage(file, maxDim);

      if (jobIdRef.current !== currentJobId || abortController.signal.aborted) {
        URL.revokeObjectURL(prepared.previewUrl);
        return;
      }

      replaceOriginalUrl(prepared.previewUrl);
      setSourceBlob(prepared.blob);

      const result = await runBackgroundRemoval(
        prepared.blob,
        quality,
        (_stage, pct, detail) => {
          if (jobIdRef.current !== currentJobId) return;
          setProgressPct(pct);
          if (detail) {
            setStatusMessage(detail);
          }
        },
        abortController.signal
      );

      if (jobIdRef.current !== currentJobId) return;

      setCutoutBlob(result.blob);
      setDimensions({ width: result.width, height: result.height });
      setElapsedSeconds(result.elapsedSeconds);
      replaceResultUrl(URL.createObjectURL(result.blob));
      setProgressPct(100);
      setIsProcessing(false);
      setIsStalled(false);

      if (countUsage) {
        setUsage((prev) => {
          const next: UsageState = {
            usedCount: prev.usedCount + 1,
            unlimitedUnlocked: prev.unlimitedUnlocked,
          };
          saveUsageState(next);
          return next;
        });
      }

      setBanner({
        kind: 'success',
        text: isInsideTelegram
          ? 'High-quality PNG cutout is ready. Tap "Send PNG to Chat" to receive it directly in Telegram.'
          : 'High-quality PNG cutout is ready. Tap Download PNG to save it.',
      });
    } catch (err) {
      if (jobIdRef.current !== currentJobId) return;
      setIsProcessing(false);
      setProgressPct(0);
      setIsStalled(false);

      if (err instanceof DOMException && err.name === 'AbortError') {
        setBanner({
          kind: 'info',
          text: 'Background removal was cancelled.',
        });
        return;
      }

      const msg = err instanceof Error && err.message ? err.message : 'Background removal failed.';
      if (!originalUrlRef.current) {
        setStudioActive(false);
      }
      setBanner({
        kind: 'error',
        text: msg,
      });
    } finally {
      if (watchdogTimerRef.current !== null) {
        window.clearTimeout(watchdogTimerRef.current);
        watchdogTimerRef.current = null;
      }
    }
  }, [isInsideTelegram]);

  const handleCancel = useCallback(() => {
    abortControllerRef.current?.abort();
    if (watchdogTimerRef.current !== null) {
      window.clearTimeout(watchdogTimerRef.current);
      watchdogTimerRef.current = null;
    }
    if (!originalUrlRef.current) {
      setStudioActive(false);
    }
    setIsProcessing(false);
    setProgressPct(0);
    setStatusMessage('');
    setIsStalled(false);
    setBanner({
      kind: 'info',
      text: 'Background removal cancelled.',
    });
  }, []);

  const handleRetryFast = useCallback(() => {
    handleCancel();
    setModelQuality('isnet_fp16');
    if (sourceBlob) {
      window.setTimeout(() => {
        void processBlob(sourceBlob, 'isnet_fp16', false);
      }, 100);
    }
  }, [handleCancel, processBlob, sourceBlob]);

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        if (item.type.startsWith('image/')) {
          const pastedFile = item.getAsFile();
          if (pastedFile) {
            e.preventDefault();
            if (requiresChannelJoin) {
              pendingActionRef.current = { type: 'blob', blob: pastedFile };
              setChannelGateOpen(true);
            } else {
              void processBlob(pastedFile, modelQuality, true);
            }
            break;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [modelQuality, processBlob, requiresChannelJoin]);

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      if (requiresChannelJoin) {
        pendingActionRef.current = { type: 'blob', blob: file };
        setChannelGateOpen(true);
      } else {
        void processBlob(file, modelQuality, true);
      }
    }
    e.target.value = '';
  };

  const handleDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      if (requiresChannelJoin) {
        pendingActionRef.current = { type: 'blob', blob: file };
        setChannelGateOpen(true);
      } else {
        void processBlob(file, modelQuality, true);
      }
    }
  };

  const handleQualityChange = (nextQuality: ModelQuality) => {
    if (nextQuality === modelQuality) return;
    setModelQuality(nextQuality);
    if (sourceBlob && !isProcessing) {
      void processBlob(sourceBlob, nextQuality, false);
    }
  };

  const handleReset = () => {
    jobIdRef.current += 1;
    abortControllerRef.current?.abort();
    if (watchdogTimerRef.current !== null) {
      window.clearTimeout(watchdogTimerRef.current);
      watchdogTimerRef.current = null;
    }
    setStudioActive(false);
    setIsProcessing(false);
    setProgressPct(0);
    setStatusMessage('');
    setIsStalled(false);
    setSourceBlob(null);
    setCutoutBlob(null);
    setDimensions(null);
    setElapsedSeconds(null);
    setSentToChat(false);
    setIsSendingToChat(false);
    setBanner(null);
    setBackdrop('transparent');
    setSaveModalOpen(false);
    if (saveModalUrl) {
      URL.revokeObjectURL(saveModalUrl);
      setSaveModalUrl(null);
    }
    setSaveModalBlob(null);
    replaceOriginalUrl(null);
    replaceResultUrl(null);
  };

  const handleDownloadPng = async () => {
    if (!cutoutBlob) return;
    try {
      const tg = getTelegramWebApp();
      const exportBlob = await exportPngWithBackdrop(cutoutBlob, backdrop);
      const fileName = 'removed-bg.png';
      const isMobile = isMobileDevice();

      // Level 1: Native Mobile Save via Web Share API
      // Works in modern iOS Safari & Android WebView inside Telegram with ZERO server dependency!
      if (
        isMobile &&
        typeof navigator !== 'undefined' &&
        typeof navigator.share === 'function' &&
        typeof File !== 'undefined'
      ) {
        try {
          const file = new File([exportBlob], fileName, { type: 'image/png' });
          if (navigator.canShare && navigator.canShare({ files: [file] })) {
            await navigator.share({
              files: [file],
              title: `${SITE_BRAND_NAME} PNG Cutout`,
            });
            setBanner({
              kind: 'success',
              text: 'Image saved successfully!',
            });
            return;
          }
        } catch (shareErr) {
          if (shareErr instanceof Error && shareErr.name === 'AbortError') {
            return; // User dismissed share dialog
          }
          console.warn('Share sheet skipped, trying alternative download method:', shareErr);
        }
      }

      // Level 2: Inside Telegram or on Mobile - Open In-App Save Modal (Tap & Hold to Save)
      // Guarantees 100% of users can save the transparent PNG to Photos/Gallery on any phone!
      if (isMobile || isInsideTelegramContext(tg)) {
        if (saveModalUrl) {
          URL.revokeObjectURL(saveModalUrl);
        }
        const previewUrl = URL.createObjectURL(exportBlob);
        setSaveModalUrl(previewUrl);
        setSaveModalBlob(exportBlob);
        setSaveModalOpen(true);
        return;
      }

      // Level 3: Standard Desktop Browser download via anchor element
      const downloadUrl = URL.createObjectURL(exportBlob);
      const link = document.createElement('a');
      link.href = downloadUrl;
      link.download = buildCutoutFileName(SITE_BRAND_NAME, backdrop);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1500);

      setBanner({
        kind: 'success',
        text: 'PNG downloaded successfully!',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'PNG download failed.';
      const tg = getTelegramWebApp();
      if (tg && typeof tg.showAlert === 'function') {
        tg.showAlert(msg);
      }
      setBanner({
        kind: 'error',
        text: msg,
      });
    }
  };

  const handleSendToChat = async () => {
    if (!cutoutBlob || isSendingToChat) return;

    const tg = getTelegramWebApp();
    const isMobile = isMobileDevice();
    const isInsideTelegram = isInsideTelegramContext(tg);

    setIsSendingToChat(true);
    setBanner({
      kind: 'info',
      text: 'Preparing PNG to send...',
    });

    try {
      const exportBlob = await exportPngWithBackdrop(cutoutBlob, backdrop);
      const fileName = 'removed-bg.png';

      // 1. If inside Telegram WebApp, dispatch directly via Cloudflare Worker POST /send-file
      if (isInsideTelegram) {
        const delivery = await sendCutoutToTelegramChat({
          blob: exportBlob,
          fileName,
          brandName: SITE_BRAND_NAME,
        });

        if (delivery.ok) {
          setSentToChat(true);
          setBanner({
            kind: 'success',
            text: 'PNG sent directly to your Telegram chat! Check your bot chat.',
          });
          return;
        }

        // If Telegram initData was available and bot delivery failed, show clear error directly
        if (tg?.initData) {
          setBanner({
            kind: 'error',
            text:
              delivery.error ||
              'Could not send PNG to chat. Please make sure you started the bot with /start and try again.',
          });
          return;
        }

        // Otherwise (opened from plain link without initData), fall through gracefully
        setBanner({
          kind: 'info',
          text: delivery.error || 'Opening share sheet to send PNG...',
        });
      }

      // 2. Fallback: Native Mobile Web Share API
      if (
        isMobile &&
        typeof navigator !== 'undefined' &&
        typeof navigator.share === 'function' &&
        typeof File !== 'undefined'
      ) {
        try {
          const file = new File([exportBlob], fileName, { type: 'image/png' });
          if (navigator.canShare && navigator.canShare({ files: [file] })) {
            await navigator.share({
              files: [file],
              title: `${SITE_BRAND_NAME} PNG Cutout`,
            });
            setSentToChat(true);
            setBanner({
              kind: 'success',
              text: 'PNG shared successfully!',
            });
            return;
          }
        } catch (shareErr) {
          if (shareErr instanceof Error && shareErr.name === 'AbortError') {
            return;
          }
        }
      }

      // 3. Fallback: Inside Telegram or on mobile -> Open in-app save modal
      if (isMobile || isInsideTelegram) {
        if (saveModalUrlRef.current) {
          URL.revokeObjectURL(saveModalUrlRef.current);
        }
        const previewUrl = URL.createObjectURL(exportBlob);
        setSaveModalUrl(previewUrl);
        setSaveModalBlob(exportBlob);
        setSaveModalOpen(true);
        return;
      }

      // 4. Desktop fallback: trigger file download
      const downloadUrl = URL.createObjectURL(exportBlob);
      const link = document.createElement('a');
      link.href = downloadUrl;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1500);

      setBanner({
        kind: 'success',
        text: 'PNG downloaded successfully!',
      });
    } catch (err) {
      console.warn('Send to chat error, opening fallback save modal:', err);
      if (cutoutBlob) {
        if (saveModalUrlRef.current) {
          URL.revokeObjectURL(saveModalUrlRef.current);
        }
        const fallbackUrl = URL.createObjectURL(cutoutBlob);
        setSaveModalUrl(fallbackUrl);
        setSaveModalBlob(cutoutBlob);
        setSaveModalOpen(true);
      }
      setBanner({
        kind: 'info',
        text: 'Save or copy the image below to share in your Telegram chat.',
      });
    } finally {
      setIsSendingToChat(false);
    }
  };

  const openFilePicker = () => {
    if (requiresChannelJoin) {
      pendingActionRef.current = { type: 'picker' };
      setChannelGateOpen(true);
      return;
    }
    fileInputRef.current?.click();
  };

  const handleChannelUnlocked = () => {
    const nextUsage: UsageState = {
      usedCount: usage.usedCount,
      unlimitedUnlocked: true,
    };
    setUsage(nextUsage);
    saveUsageState(nextUsage);
    setChannelGateOpen(false);
    setBanner({
      kind: 'success',
      text: `Unlimited free cutouts unlocked! Thanks for joining ${TELEGRAM_CHANNEL_NAME}.`,
    });

    const pending = pendingActionRef.current;
    pendingActionRef.current = null;
    if (!pending) return;

    if (pending.type === 'picker') {
      window.setTimeout(() => fileInputRef.current?.click(), 100);
    } else if (pending.type === 'blob') {
      void processBlob(pending.blob, modelQuality, true);
    }
  };

  const hasResult = Boolean(cutoutBlob && resultUrl && !isProcessing);

  return (
    <div className="min-h-screen bg-[#FDE047] text-[#1C1917] flex flex-col">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        onChange={handleFileChange}
        className="hidden"
        aria-label="Upload a photo"
      />

      {/* Minimal White Top Bar */}
      <header className="lg:sticky lg:top-0 z-30 bg-white border-b border-stone-900/10">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-center sm:justify-start">
          <a
            href="#studio"
            onClick={(e) => {
              if (originalUrl) {
                e.preventDefault();
                handleReset();
              }
            }}
            className="text-lg sm:text-xl font-extrabold tracking-tight whitespace-nowrap shrink-0"
          >
            <BrandWordmark name={SITE_BRAND_NAME} />
          </a>
        </div>
      </header>

      {/* Main Yellow Home Canvas */}
      <main
        id="studio"
        className={`flex-1 w-full max-w-5xl mx-auto px-4 sm:px-6 pt-8 sm:pt-12 flex flex-col justify-center ${
          hasResult ? 'pb-28 lg:pb-12' : 'pb-12'
        }`}
      >
        {!studioActive && !originalUrl ? (
          <div className="w-full space-y-10 sm:space-y-12">
            {/* Hero Title & Subtitle */}
            <div className="text-center max-w-xl mx-auto space-y-2.5">
              <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-stone-950 leading-tight [text-wrap:balance]">
                Remove Image Background
              </h1>
              <p className="text-sm sm:text-base text-stone-800">
                Fast, crisp transparent PNG cutouts—right in your browser or Telegram chat.
              </p>
            </div>

            {banner && (
              <div
                role={banner.kind === 'error' ? 'alert' : 'status'}
                className="max-w-xl mx-auto rounded-xl px-4 py-3 bg-white border border-stone-900/15 text-xs sm:text-sm font-medium text-stone-900 flex items-start gap-2.5 shadow-xs"
              >
                {banner.kind === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 text-[#15803D] shrink-0 mt-0.5" aria-hidden="true" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
                )}
                <span>{banner.text}</span>
              </div>
            )}

            {/* Larger, Clean Solid White Upload Box */}
            <div className="w-full max-w-xl mx-auto space-y-3.5">
              <div
                onClick={openFilePicker}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    openFilePicker();
                  }
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={handleDrop}
                role="button"
                tabIndex={0}
                aria-label="Upload a photo to remove background"
                className={`w-full rounded-3xl px-6 py-12 sm:px-12 sm:py-14 text-center shadow-md shadow-yellow-900/10 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-950 ${
                  isDragging ? 'bg-stone-100' : 'bg-white hover:bg-stone-50/90'
                }`}
              >
                <div className="w-14 h-14 rounded-2xl bg-[#FEF08A] text-stone-950 flex items-center justify-center mx-auto mb-5">
                  <Upload className="w-6 h-6" aria-hidden="true" />
                </div>

                <div className="inline-flex items-center justify-center min-h-[48px] px-8 py-3 rounded-xl bg-stone-950 text-white text-base font-bold">
                  {requiresChannelJoin ? 'Unlock Unlimited Free' : 'Upload Photo'}
                </div>

                <p className="mt-5 text-xs sm:text-sm text-stone-600 leading-relaxed">
                  {AD_CONTACT.text}{' '}
                  <a
                    href={AD_CONTACT.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => {
                      e.stopPropagation();
                      const tg = getTelegramWebApp();
                      if (
                        isInsideTelegramContext(tg) &&
                        tg &&
                        typeof tg.openTelegramLink === 'function' &&
                        /^https:\/\/t\.me\//i.test(AD_CONTACT.url)
                      ) {
                        e.preventDefault();
                        tg.openTelegramLink(AD_CONTACT.url);
                      }
                    }}
                    className="font-semibold text-stone-950 underline underline-offset-4 hover:text-[#CA8A04] transition-colors"
                  >
                    {AD_CONTACT.linkLabel}
                  </a>
                </p>
              </div>

              <div className="text-center">
                <a
                  href={TELEGRAM_CHANNEL_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => {
                    const tg = getTelegramWebApp();
                    if (
                      isInsideTelegramContext(tg) &&
                      tg &&
                      typeof tg.openTelegramLink === 'function'
                    ) {
                      e.preventDefault();
                      tg.openTelegramLink(TELEGRAM_CHANNEL_URL);
                    }
                  }}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 text-sm font-semibold text-stone-950 hover:text-stone-700 transition-colors"
                >
                  <span>Join</span>
                  <span className="underline underline-offset-4">
                    {TELEGRAM_CHANNEL_NAME} ({TELEGRAM_CHANNEL_HANDLE})
                  </span>
                </a>
              </div>
            </div>

            {/* Auto-Scrolling Clickable Promotional Banners */}
            <div className="space-y-4">
              <PromoBannerCarousel banners={PROMO_BANNERS} />

              <p className="text-center text-xs sm:text-sm text-stone-900 leading-relaxed">
                {AD_CONTACT.text}{' '}
                <a
                  href={AD_CONTACT.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => {
                    const tg = getTelegramWebApp();
                    if (
                      isInsideTelegramContext(tg) &&
                      tg &&
                      typeof tg.openTelegramLink === 'function' &&
                      /^https:\/\/t\.me\//i.test(AD_CONTACT.url)
                    ) {
                      e.preventDefault();
                      tg.openTelegramLink(AD_CONTACT.url);
                    }
                  }}
                  className="font-bold text-stone-950 underline underline-offset-4 hover:text-stone-700 transition-colors"
                >
                  {AD_CONTACT.linkLabel}
                </a>
              </p>
            </div>
          </div>
        ) : (
          /* Active Cutout Studio */
          <div className="w-full space-y-5">
            {banner && (
              <div
                role={banner.kind === 'error' ? 'alert' : 'status'}
                aria-live="polite"
                className={`rounded-xl px-4 py-3 bg-white border text-sm font-medium flex items-start gap-2.5 shadow-xs ${
                  banner.kind === 'error'
                    ? 'border-red-300 text-red-900'
                    : banner.kind === 'success'
                      ? 'border-emerald-300 text-emerald-950'
                      : 'border-stone-900/15 text-stone-900'
                }`}
              >
                {banner.kind === 'error' ? (
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
                ) : banner.kind === 'success' ? (
                  <CheckCircle2
                    className="w-4 h-4 text-[#15803D] shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                ) : (
                  <span
                    className="w-4 h-4 rounded-full border-2 border-stone-300 border-t-stone-900 gpu-spinner shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                )}
                <span>{banner.text}</span>
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              <div className="lg:col-span-8">
                <CompareCanvas
                  key={originalUrl}
                  originalUrl={originalUrl}
                  resultUrl={resultUrl}
                  isProcessing={isProcessing}
                  statusMessage={statusMessage}
                  progressPct={progressPct}
                  elapsedSeconds={elapsedSeconds}
                  compareMode={compareMode}
                  onCompareModeChange={setCompareMode}
                  backdrop={backdrop}
                  onBackdropChange={setBackdrop}
                  onCancel={handleCancel}
                  isStalled={isStalled}
                  onRetryFast={handleRetryFast}
                />
              </div>

              <aside className="lg:col-span-4 bg-white border border-stone-900/10 rounded-2xl p-5 shadow-xs space-y-5">
                <div>
                  <span className="block text-xs font-semibold text-stone-500 mb-2">
                    Cutout Quality
                  </span>
                  <div
                    className="grid grid-cols-2 gap-1.5 p-1 bg-stone-100 rounded-xl"
                    role="radiogroup"
                    aria-label="Cutout quality"
                  >
                    <button
                      type="button"
                      role="radio"
                      aria-checked={modelQuality === 'isnet'}
                      disabled={isProcessing}
                      onClick={() => handleQualityChange('isnet')}
                      className={`min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer disabled:opacity-60 ${
                        modelQuality === 'isnet'
                          ? 'bg-white text-stone-950 shadow-xs'
                          : 'text-stone-600 hover:text-stone-950'
                      }`}
                    >
                      High Detail
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={modelQuality === 'isnet_fp16'}
                      disabled={isProcessing}
                      onClick={() => handleQualityChange('isnet_fp16')}
                      className={`min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer disabled:opacity-60 ${
                        modelQuality === 'isnet_fp16'
                          ? 'bg-white text-stone-950 shadow-xs'
                          : 'text-stone-600 hover:text-stone-950'
                      }`}
                    >
                      Fast
                    </button>
                  </div>
                </div>

                <dl className="pt-4 border-t border-stone-200/80 space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-stone-500">Resolution</dt>
                    <dd className="font-mono tabular-nums font-medium text-stone-900">
                      {dimensions ? `${dimensions.width} × ${dimensions.height} px` : '—'}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-stone-500">PNG Size</dt>
                    <dd className="font-mono tabular-nums font-medium text-stone-900">
                      {cutoutBlob ? formatFileSize(cutoutBlob.size) : '—'}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-stone-500">Time</dt>
                    <dd className="font-mono tabular-nums font-medium text-stone-900">
                      {elapsedSeconds !== null ? `${elapsedSeconds.toFixed(1)}s` : '—'}
                    </dd>
                  </div>
                </dl>

                <div className="pt-4 border-t border-stone-200/80 space-y-2.5">
                  {isInsideTelegram ? (
                    <button
                      type="button"
                      disabled={!hasResult || isSendingToChat}
                      onClick={handleSendToChat}
                      className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-[#15803D] hover:bg-[#166534] text-white text-sm font-bold inline-flex items-center justify-center gap-2 whitespace-nowrap transition-colors active:scale-[0.99] disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                    >
                      {isSendingToChat ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />
                          Sending to Chat...
                        </>
                      ) : sentToChat ? (
                        <>
                          <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                          Sent to Chat! Send Again
                        </>
                      ) : (
                        <>
                          <Send className="w-4 h-4 shrink-0" aria-hidden="true" />
                          Send PNG to Chat
                        </>
                      )}
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={!hasResult}
                      onClick={handleDownloadPng}
                      className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-stone-950 hover:bg-stone-800 text-white text-sm font-bold inline-flex items-center justify-center gap-2 whitespace-nowrap transition-colors active:scale-[0.99] disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                    >
                      <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
                      Download PNG
                    </button>
                  )}

                  <div className="grid grid-cols-1 gap-2.5">
                    <button
                      type="button"
                      disabled={!studioActive && !originalUrl && !isProcessing}
                      onClick={handleReset}
                      className="min-h-[44px] px-3 py-2 rounded-xl bg-stone-100 hover:bg-stone-200 text-stone-900 text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      New Photo
                    </button>
                  </div>
                </div>
              </aside>
            </div>
          </div>
        )}
      </main>

      {/* Minimal Footer */}
      <SiteFooter brandName={SITE_BRAND_NAME} />

      {/* Mobile Sticky Action Bar when PNG cutout is ready */}
      {hasResult && (
        <div className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-stone-200 px-4 pt-2.5 pb-safe">
          <div className="flex items-center gap-2.5 max-w-md mx-auto">
            {isInsideTelegram ? (
              <button
                type="button"
                disabled={isSendingToChat}
                onClick={handleSendToChat}
                className="flex-1 min-h-[48px] px-4 py-2.5 rounded-xl bg-[#15803D] hover:bg-[#166534] text-white text-sm font-bold inline-flex items-center justify-center gap-2 whitespace-nowrap active:scale-[0.98] transition-transform disabled:opacity-60 cursor-pointer"
              >
                {isSendingToChat ? (
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />
                ) : sentToChat ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                ) : (
                  <Send className="w-4 h-4 shrink-0" aria-hidden="true" />
                )}
                <span>
                  {isSendingToChat
                    ? 'Sending to Chat...'
                    : sentToChat
                      ? 'Sent to Chat! Send Again'
                      : 'Send PNG to Chat'}
                </span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={handleDownloadPng}
                  className="flex-1 min-h-[48px] px-4 py-2.5 rounded-xl bg-stone-950 hover:bg-stone-800 text-white text-sm font-bold inline-flex items-center justify-center gap-2 whitespace-nowrap active:scale-[0.98] transition-transform cursor-pointer"
                >
                  <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Download PNG</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (cutoutBlob) {
                      if (saveModalUrlRef.current) URL.revokeObjectURL(saveModalUrlRef.current);
                      const url = URL.createObjectURL(cutoutBlob);
                      setSaveModalUrl(url);
                      setSaveModalBlob(cutoutBlob);
                      setSaveModalOpen(true);
                    }
                  }}
                  aria-label="Save or Share"
                  className="min-h-[48px] min-w-[48px] px-3 rounded-xl bg-stone-100 hover:bg-stone-200 text-stone-900 inline-flex items-center justify-center active:scale-[0.98] transition-transform cursor-pointer"
                >
                  <Share2 className="w-5 h-5" aria-hidden="true" />
                </button>
              </>
            )}
          </div>
        </div>
      )}

      <ChannelGateModal
        key={channelGateOpen ? 'gate-open' : 'gate-closed'}
        open={channelGateOpen}
        onClose={() => {
          pendingActionRef.current = null;
          setChannelGateOpen(false);
        }}
        onUnlocked={handleChannelUnlocked}
        serverBotConfigured={serverBotConfigured}
      />

      <SaveImageModal
        open={saveModalOpen}
        imageUrl={saveModalUrl}
        imageBlob={saveModalBlob}
        fileName="removed-bg.png"
        onClose={() => {
          setSaveModalOpen(false);
          if (saveModalUrl) {
            URL.revokeObjectURL(saveModalUrl);
            setSaveModalUrl(null);
          }
          setSaveModalBlob(null);
        }}
      />
    </div>
  );
}
