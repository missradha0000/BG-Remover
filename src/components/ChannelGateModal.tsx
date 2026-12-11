import { useState } from 'react';
import { CheckCircle2, ExternalLink, Loader2, Lock, X } from 'lucide-react';
import { getApiBaseUrl } from '../data/siteConfig';
import {
  FREE_IMAGE_LIMIT,
  getTelegramWebApp,
  TELEGRAM_CHANNEL_HANDLE,
  TELEGRAM_CHANNEL_NAME,
  TELEGRAM_CHANNEL_URL,
} from '../types/telegram';

interface ChannelGateModalProps {
  open: boolean;
  onClose: () => void;
  onUnlocked: () => void;
  serverBotConfigured: boolean | null;
}

export function ChannelGateModal({
  open,
  onClose,
  onUnlocked,
  serverBotConfigured,
}: ChannelGateModalProps) {
  const [clickedJoin, setClickedJoin] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  if (!open) return null;

  const tg = getTelegramWebApp();
  const hasTelegramInitData = Boolean(tg?.initData && tg.initData.length > 0);

  const handleJoinClick = () => {
    setClickedJoin(true);
    setErrorText(null);
    if (tg && typeof tg.openTelegramLink === 'function' && hasTelegramInitData) {
      tg.openTelegramLink(TELEGRAM_CHANNEL_URL);
    }
  };

  const handleVerify = async () => {
    setErrorText(null);

    if (!clickedJoin && !hasTelegramInitData) {
      setErrorText(
        `Please open and join ${TELEGRAM_CHANNEL_NAME} (${TELEGRAM_CHANNEL_HANDLE}) first.`
      );
      return;
    }

    setVerifying(true);
    try {
      if (hasTelegramInitData && serverBotConfigured !== false) {
        const res = await fetch(`${getApiBaseUrl()}/api/verify-channel`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ initData: tg?.initData ?? '' }),
        });

        const payload = (await res.json().catch(() => null)) as {
          ok?: boolean;
          joined?: boolean;
          error?: string;
        } | null;

        if (!res.ok || !payload?.ok) {
          setErrorText(
            payload?.error || 'Could not verify channel membership. Please try again.'
          );
          return;
        }

        if (!payload.joined) {
          setErrorText(
            payload.error ||
              `You haven't joined ${TELEGRAM_CHANNEL_NAME} (${TELEGRAM_CHANNEL_HANDLE}) yet. Join and tap Verify again.`
          );
          return;
        }

        onUnlocked();
        return;
      }

      // Web browser or server without bot token: unlock once user opened the channel link
      onUnlocked();
    } catch {
      setErrorText('Network error while verifying. Please try again.');
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-stone-950/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="channel-gate-title"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-2xl border border-stone-200 p-5 sm:p-6 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="w-10 h-1 bg-stone-300 rounded-full mx-auto mb-4 sm:hidden"
          aria-hidden="true"
        />

        <div className="flex items-start justify-between gap-4">
          <div className="w-11 h-11 rounded-2xl bg-[#FEF08A] text-stone-950 flex items-center justify-center shrink-0">
            <Lock className="w-5 h-5" aria-hidden="true" />
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="min-h-[40px] min-w-[40px] rounded-xl hover:bg-stone-100 text-stone-500 inline-flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div className="mt-4 space-y-2">
          <h2 id="channel-gate-title" className="text-lg font-extrabold text-stone-950">
            Unlock Unlimited Free Cutouts
          </h2>
          <p className="text-sm text-stone-600 leading-relaxed">
            You have used your {FREE_IMAGE_LIMIT} free images. Join our Telegram channel to remove
            backgrounds for <span className="font-semibold text-stone-950">unlimited images free</span>.
          </p>
        </div>

        <div className="mt-4 p-3.5 rounded-xl bg-[#FEFCE8] border border-[#FDE047] flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-sm font-bold text-stone-950 truncate">{TELEGRAM_CHANNEL_NAME}</div>
            <div className="text-xs font-mono text-stone-600">{TELEGRAM_CHANNEL_HANDLE}</div>
          </div>
          <span className="text-xs font-semibold text-[#15803D] shrink-0">Unlimited Free</span>
        </div>

        {errorText && (
          <p role="alert" className="mt-3 text-xs font-semibold text-red-700 leading-relaxed">
            {errorText}
          </p>
        )}

        <div className="mt-5 space-y-2.5">
          {hasTelegramInitData && tg?.openTelegramLink ? (
            <button
              type="button"
              onClick={handleJoinClick}
              className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-stone-950 hover:bg-stone-800 text-white text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <span>Join {TELEGRAM_CHANNEL_NAME}</span>
              <ExternalLink className="w-4 h-4 shrink-0" aria-hidden="true" />
            </button>
          ) : (
            <a
              href={TELEGRAM_CHANNEL_URL}
              target="_blank"
              rel="noopener noreferrer"
              onClick={handleJoinClick}
              className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-stone-950 hover:bg-stone-800 text-white text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors"
            >
              <span>Join {TELEGRAM_CHANNEL_NAME}</span>
              <ExternalLink className="w-4 h-4 shrink-0" aria-hidden="true" />
            </a>
          )}

          <button
            type="button"
            disabled={verifying}
            onClick={handleVerify}
            className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-[#15803D] hover:bg-[#166534] text-white text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-60 cursor-pointer"
          >
            {verifying ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />
                Checking membership...
              </>
            ) : (
              <>
                <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                I&apos;ve Joined — Unlock Unlimited
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
