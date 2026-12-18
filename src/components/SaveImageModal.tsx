import { useEffect, useState } from 'react';
import { CheckCircle2, Download, Loader2, Send, Share2, X } from 'lucide-react';
import { getTelegramWebApp, isInsideTelegramContext } from '../types/telegram';
import { sendCutoutToTelegramChat } from '../utils/telegramDelivery';

interface SaveImageModalProps {
  open: boolean;
  imageUrl: string | null;
  imageBlob: Blob | null;
  fileName: string;
  onClose: () => void;
}

export function SaveImageModal({
  open,
  imageUrl,
  imageBlob,
  fileName,
  onClose,
}: SaveImageModalProps) {
  const [sharing, setSharing] = useState(false);
  const [sendingToChat, setSendingToChat] = useState(false);
  const [sentToChat, setSentToChat] = useState(false);
  const [chatFeedback, setChatFeedback] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    setSentToChat(false);
    setChatFeedback(null);
    setSendingToChat(false);
  }, [open, imageUrl]);

  if (!open || !imageUrl) return null;

  const tg = getTelegramWebApp();
  const insideTelegram = isInsideTelegramContext(tg);

  const handleSendToChatClick = async () => {
    if (!imageBlob || sendingToChat) return;

    setSendingToChat(true);
    setChatFeedback(null);

    const result = await sendCutoutToTelegramChat({
      blob: imageBlob,
      fileName,
    });

    setSendingToChat(false);

    if (result.ok) {
      setSentToChat(true);
      setChatFeedback({
        kind: 'success',
        text: 'PNG cutout delivered directly to your Telegram chat! Check your bot messages.',
      });
    } else {
      setChatFeedback({
        kind: 'error',
        text: result.error || 'Could not send PNG to Telegram chat. Please try again.',
      });
    }
  };

  const handleShareClick = async () => {
    if (!imageBlob || typeof navigator === 'undefined' || typeof navigator.share !== 'function') {
      return;
    }

    try {
      setSharing(true);
      const file = new File([imageBlob], fileName, { type: 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: 'Save Image',
        });
        onClose();
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        // User dismissed share dialog
        return;
      }
      console.warn('Share error:', err);
    } finally {
      setSharing(false);
    }
  };

  const canShare =
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    typeof File !== 'undefined';

  return (
    <div
      className="fixed inset-0 z-50 bg-stone-950/65 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="save-image-title"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-2xl border border-stone-200 p-5 sm:p-6 shadow-2xl max-h-[92vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="w-10 h-1 bg-stone-300 rounded-full mx-auto mb-4 sm:hidden shrink-0"
          aria-hidden="true"
        />

        <div className="flex items-start justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-[#FEF08A] text-stone-950 flex items-center justify-center shrink-0">
              <Download className="w-5 h-5" aria-hidden="true" />
            </div>
            <div>
              <h2 id="save-image-title" className="text-base font-extrabold text-stone-950">
                {insideTelegram ? 'Save or Send to Telegram' : 'Save Image to Gallery'}
              </h2>
              <p className="text-xs text-stone-600">
                {insideTelegram
                  ? 'Send directly to chat or save to photos'
                  : 'Tap and hold image to save directly to phone'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="min-h-[40px] min-w-[40px] rounded-xl hover:bg-stone-100 text-stone-500 inline-flex items-center justify-center cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {/* Feedback message banner */}
        {chatFeedback && (
          <div
            className={`mt-3.5 p-3 rounded-xl text-xs font-medium leading-relaxed shrink-0 flex items-start gap-2.5 ${
              chatFeedback.kind === 'success'
                ? 'bg-emerald-50 text-emerald-900 border border-emerald-200'
                : 'bg-red-50 text-red-900 border border-red-200'
            }`}
          >
            {chatFeedback.kind === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" aria-hidden="true" />
            ) : (
              <X className="w-4 h-4 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
            )}
            <span>{chatFeedback.text}</span>
          </div>
        )}

        {/* Image preview with native touch callout enabled */}
        <div className="mt-4 flex-1 min-h-[200px] max-h-[340px] rounded-2xl border border-stone-200 overflow-hidden flex items-center justify-center bg-checkerboard p-3 relative">
          <img
            src={imageUrl}
            alt="Removed Background Preview"
            className="max-h-full max-w-full object-contain rounded-lg select-auto pointer-events-auto shadow-xs"
            style={{
              WebkitTouchCallout: 'default',
              userSelect: 'auto',
            }}
          />
        </div>

        <div className="mt-3.5 p-2.5 rounded-xl bg-amber-50 border border-amber-200/80 text-xs text-amber-950 leading-relaxed shrink-0">
          <span className="font-bold">Mobile Tip:</span> Press & hold (long-press) on the photo above, then choose <span className="font-semibold">&quot;Save to Photos&quot;</span> or <span className="font-semibold">&quot;Download Image&quot;</span>.
        </div>

        <div className="mt-4 space-y-2 shrink-0">
          {/* Inside Telegram: Send PNG directly to user chat via Cloudflare Worker */}
          {insideTelegram && (
            <button
              type="button"
              disabled={sendingToChat}
              onClick={handleSendToChatClick}
              className="w-full min-h-[48px] px-4 py-2.5 rounded-xl bg-[#15803D] hover:bg-[#166534] text-white text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors active:scale-[0.99] disabled:opacity-60 cursor-pointer"
            >
              {sendingToChat ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />
                  <span>Sending to Telegram Chat...</span>
                </>
              ) : sentToChat ? (
                <>
                  <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Sent to Chat! Send Again</span>
                </>
              ) : (
                <>
                  <Send className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Send PNG to Telegram Chat</span>
                </>
              )}
            </button>
          )}

          {canShare && (
            <button
              type="button"
              disabled={sharing}
              onClick={handleShareClick}
              className="w-full min-h-[46px] px-4 py-2.5 rounded-xl bg-stone-950 hover:bg-stone-800 text-white text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <Share2 className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Save / Share via Phone Sheet</span>
            </button>
          )}

          <button
            type="button"
            onClick={onClose}
            className="w-full min-h-[44px] px-4 py-2 rounded-xl bg-stone-100 hover:bg-stone-200 text-stone-800 text-xs font-semibold inline-flex items-center justify-center transition-colors cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
