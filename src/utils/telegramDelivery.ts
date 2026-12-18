import {
  DEFAULT_WORKER_URL,
  FALLBACK_WORKER_URL,
  getApiBaseUrl,
  SITE_BRAND_NAME,
} from '../data/siteConfig';
import {
  getTelegramInitData,
  getTelegramUserId,
  getTelegramWebApp,
  isInsideTelegramContext,
  SendFileResult,
} from '../types/telegram';

export interface SendCutoutParams {
  blob: Blob;
  fileName?: string;
  caption?: string;
  brandName?: string;
}

/**
 * Dispatches the processed PNG/image directly to the authenticated Telegram user's
 * chat via Cloudflare Worker POST /send-file using multipart/form-data.
 */
export async function sendCutoutToTelegramChat(
  params: SendCutoutParams
): Promise<SendFileResult> {
  const tg = getTelegramWebApp();
  const insideTelegram = isInsideTelegramContext(tg);
  const initData = getTelegramInitData(tg);
  const userId = getTelegramUserId(tg);

  if (!insideTelegram || !initData) {
    return {
      ok: false,
      error:
        'Telegram authentication data not detected. Please open this app inside Telegram using your bot.',
    };
  }

  const fileName = params.fileName || 'removed-bg.png';
  const brand = params.brandName || SITE_BRAND_NAME;
  const caption = params.caption || `${brand} — Transparent PNG Cutout`;

  const baseUrl = getApiBaseUrl();
  const endpointsToTry: string[] = [];

  if (baseUrl) {
    endpointsToTry.push(`${baseUrl}/send-file`);
    endpointsToTry.push(`${baseUrl}/api/send-file`);
    endpointsToTry.push(`${baseUrl}/send-to-chat`);
  } else {
    // Local development proxy routes
    endpointsToTry.push('/send-file');
    endpointsToTry.push('/api/send-file');
    endpointsToTry.push('/api/send-to-chat');
  }

  // Also include direct Cloudflare Worker fallback if main URL failed
  if (DEFAULT_WORKER_URL && !endpointsToTry.some((e) => e.startsWith(DEFAULT_WORKER_URL))) {
    endpointsToTry.push(`${DEFAULT_WORKER_URL}/send-file`);
  }
  if (FALLBACK_WORKER_URL && !endpointsToTry.some((e) => e.startsWith(FALLBACK_WORKER_URL))) {
    endpointsToTry.push(`${FALLBACK_WORKER_URL}/send-file`);
  }

  let lastError = 'Unable to send image to Telegram chat.';

  for (const endpoint of endpointsToTry) {
    try {
      const formData = new FormData();
      formData.append('document', params.blob, fileName);
      formData.append('initData', initData);
      if (userId) {
        formData.append('userId', String(userId));
        formData.append('chat_id', String(userId));
      }
      formData.append('caption', caption);
      formData.append('brandName', brand);
      formData.append('fileName', fileName);

      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 20000);

      const res = await fetch(endpoint, {
        method: 'POST',
        body: formData,
        signal: controller.signal,
      }).finally(() => {
        window.clearTimeout(timeoutId);
      });

      const payload = (await res.json().catch(() => null)) as
        | { ok?: boolean; messageId?: number; fileName?: string; error?: string }
        | null;

      if (res.ok && payload?.ok) {
        if (tg?.HapticFeedback?.notificationOccurred) {
          try {
            tg.HapticFeedback.notificationOccurred('success');
          } catch {
            // Ignore haptic errors
          }
        }
        return {
          ok: true,
          messageId: payload.messageId,
          fileName: payload.fileName || fileName,
        };
      }

      if (payload?.error) {
        lastError = payload.error;
      } else {
        lastError = `Server returned status ${res.status}`;
      }
    } catch (err) {
      if (err instanceof Error) {
        if (err.name === 'AbortError') {
          lastError = 'Delivery request timed out. Please check your internet connection.';
        } else {
          lastError = err.message || 'Network request failed';
        }
      }
      // Try next endpoint in candidate list
    }
  }

  if (tg?.HapticFeedback?.notificationOccurred) {
    try {
      tg.HapticFeedback.notificationOccurred('error');
    } catch {
      // Ignore haptic errors
    }
  }

  return {
    ok: false,
    error: lastError,
  };
}
