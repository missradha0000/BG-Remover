import { useEffect, useRef, useState } from 'react';
import { ExternalLink, Image as ImageIcon } from 'lucide-react';
import type { PromoBanner } from '../data/siteConfig';
import { getTelegramWebApp, isInsideTelegramContext } from '../types/telegram';

interface PromoBannerCarouselProps {
  banners: ReadonlyArray<PromoBanner>;
}

const SCROLL_SPEED_PX_PER_SEC = 42;

export function PromoBannerCarousel({ banners }: PromoBannerCarouselProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const isPausedRef = useRef(false);
  const resumeTimerRef = useRef<number | null>(null);
  const [failedIds, setFailedIds] = useState<Record<string, boolean>>({});

  // Duplicate items so scrolling wraps seamlessly in a continuous loop
  const loopItems = banners.length > 0 ? [...banners, ...banners] : [];

  useEffect(() => {
    const container = trackRef.current;
    if (!container || banners.length === 0) return;

    const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (reducedMotionQuery.matches) return;

    let frameId = 0;
    let lastTime = performance.now();
    let carry = 0;

    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;

      if (!isPausedRef.current) {
        const halfWidth = container.scrollWidth / 2;
        if (halfWidth > 0) {
          carry += SCROLL_SPEED_PX_PER_SEC * dt;
          if (carry >= 1) {
            const step = Math.floor(carry);
            carry -= step;
            container.scrollLeft += step;
            if (container.scrollLeft >= halfWidth) {
              container.scrollLeft -= halfWidth;
            }
          }
        }
      }

      frameId = window.requestAnimationFrame(tick);
    };

    frameId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(frameId);
      if (resumeTimerRef.current !== null) {
        window.clearTimeout(resumeTimerRef.current);
      }
    };
  }, [banners.length]);

  if (banners.length === 0) return null;

  const pauseNow = () => {
    if (resumeTimerRef.current !== null) {
      window.clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = null;
    }
    isPausedRef.current = true;
  };

  const scheduleResume = (delayMs = 1800) => {
    if (resumeTimerRef.current !== null) {
      window.clearTimeout(resumeTimerRef.current);
    }
    resumeTimerRef.current = window.setTimeout(() => {
      isPausedRef.current = false;
      resumeTimerRef.current = null;
    }, delayMs);
  };

  const handleManualScrollWrap = () => {
    const container = trackRef.current;
    if (!container) return;
    const halfWidth = container.scrollWidth / 2;
    if (halfWidth <= 0) return;
    if (container.scrollLeft >= halfWidth) {
      container.scrollLeft -= halfWidth;
    }
  };

  const handleBannerClick = (e: React.MouseEvent<HTMLAnchorElement>, link: string) => {
    pauseNow();
    scheduleResume(2600);

    const tg = getTelegramWebApp();
    if (
      isInsideTelegramContext(tg) &&
      tg &&
      typeof tg.openTelegramLink === 'function' &&
      /^https:\/\/t\.me\//i.test(link)
    ) {
      e.preventDefault();
      tg.openTelegramLink(link);
    }
  };

  return (
    <section aria-label="Featured banners" className="w-full">
      <div
        ref={trackRef}
        onMouseEnter={pauseNow}
        onMouseLeave={() => scheduleResume(300)}
        onPointerDown={pauseNow}
        onPointerUp={() => scheduleResume(2200)}
        onTouchStart={pauseNow}
        onTouchEnd={() => scheduleResume(2200)}
        onScroll={handleManualScrollWrap}
        className="flex gap-4 overflow-x-auto no-scrollbar py-1 px-1 cursor-grab active:cursor-grabbing select-none"
      >
        {loopItems.map((banner, index) => {
          const isFailed = Boolean(failedIds[banner.id]);
          const hasCaption = Boolean(banner.title || banner.subtitle);

          return (
            <a
              key={`${banner.id}-${index}`}
              href={banner.link}
              target="_blank"
              rel="noopener noreferrer"
              draggable={false}
              onClick={(e) => handleBannerClick(e, banner.link)}
              className="group relative shrink-0 w-[280px] sm:w-[340px] md:w-[380px] aspect-[16/9] rounded-2xl overflow-hidden bg-white border border-stone-900/10 shadow-sm hover:shadow-md transition-shadow focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-950"
            >
              {isFailed ? (
                <div className="w-full h-full flex flex-col items-center justify-center gap-2 bg-stone-900 text-[#FDE047] p-4 text-center">
                  <ImageIcon className="w-6 h-6" aria-hidden="true" />
                  <span className="text-sm font-bold">{banner.title || banner.alt}</span>
                </div>
              ) : (
                <img
                  src={banner.image}
                  alt={banner.alt}
                  loading="lazy"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  draggable={false}
                  onError={() =>
                    setFailedIds((prev) => ({
                      ...prev,
                      [banner.id]: true,
                    }))
                  }
                  className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                />
              )}

              {hasCaption && (
                <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-stone-950/85 via-stone-950/45 to-transparent px-4 pt-8 pb-3 flex items-end justify-between gap-3">
                  <div className="min-w-0">
                    {banner.title && (
                      <div className="text-sm font-bold text-white truncate">{banner.title}</div>
                    )}
                    {banner.subtitle && (
                      <div className="text-xs text-stone-200 truncate">{banner.subtitle}</div>
                    )}
                  </div>
                  <ExternalLink
                    className="w-4 h-4 text-[#FDE047] shrink-0 mb-0.5"
                    aria-hidden="true"
                  />
                </div>
              )}
            </a>
          );
        })}
      </div>
    </section>
  );
}
