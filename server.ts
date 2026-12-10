import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express from 'express';
import multer from 'multer';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3000;
const MAX_PNG_BYTES = 15 * 1024 * 1024;
const INIT_DATA_MAX_AGE_SECONDS = 86_400; // 24 hours
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

interface VerifiedTelegramUser {
  id: number;
  first_name?: string;
  username?: string;
}

/**
 * Verifies Telegram WebApp initData using HMAC-SHA256 per Telegram's official specification:
 * https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 */
function verifyTelegramInitData(
  initData: string,
  botToken: string
): { valid: true; user: VerifiedTelegramUser } | { valid: false; reason: string } {
  if (!initData || typeof initData !== 'string') {
    return { valid: false, reason: 'Missing Telegram WebApp initData.' };
  }

  const params = new URLSearchParams(initData);
  const providedHash = params.get('hash');
  if (!providedHash || !/^[a-f0-9]{64}$/i.test(providedHash)) {
    return { valid: false, reason: 'Invalid Telegram verification signature.' };
  }

  const authDateRaw = params.get('auth_date');
  const authDate = authDateRaw ? Number(authDateRaw) : NaN;
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(authDate) || nowSeconds - authDate > INIT_DATA_MAX_AGE_SECONDS) {
    return { valid: false, reason: 'Telegram session expired. Please reopen the app.' };
  }

  const entries: Array<[string, string]> = [];
  params.forEach((value, key) => {
    if (key !== 'hash') {
      entries.push([key, value]);
    }
  });
  entries.sort(([a], [b]) => a.localeCompare(b));
  const dataCheckString = entries.map(([k, v]) => `${k}=${v}`).join('\n');

  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const computedHash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest();
  const providedBuf = Buffer.from(providedHash, 'hex');

  if (
    computedHash.length !== providedBuf.length ||
    !crypto.timingSafeEqual(computedHash, providedBuf)
  ) {
    return { valid: false, reason: 'Telegram initData verification failed.' };
  }

  const userRaw = params.get('user');
  if (!userRaw) {
    return { valid: false, reason: 'Telegram user information not found.' };
  }

  try {
    const parsedUser = JSON.parse(userRaw) as VerifiedTelegramUser;
    if (!parsedUser || typeof parsedUser.id !== 'number' || !Number.isInteger(parsedUser.id)) {
      return { valid: false, reason: 'Invalid Telegram user ID.' };
    }
    return { valid: true, user: parsedUser };
  } catch {
    return { valid: false, reason: 'Unable to parse Telegram user data.' };
  }
}

function sanitizePngFileName(rawName: unknown): string {
  const base = typeof rawName === 'string' ? rawName : 'cutout.png';
  const cleaned = base
    .replace(/[/\\:*?"<>|\x00-\x1f]/g, '')
    .replace(/\s+/g, '-')
    .replace(/[^a-zA-Z0-9._-]/g, '')
    .slice(0, 80);

  const withoutExt = cleaned.replace(/\.png$/i, '') || 'cutout';
  return `${withoutExt}.png`;
}

function isValidPngBuffer(buf: Buffer): boolean {
  return buf.length >= PNG_SIGNATURE.length && buf.subarray(0, 8).equals(PNG_SIGNATURE);
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_PNG_BYTES,
    files: 1,
    fields: 10,
  },
});

const REQUIRED_CHANNEL_USERNAME = '@emotch';

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '16kb' }));

  app.get('/api/telegram-status', (_req, res) => {
    const configured = Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim());
    res.json({ configured });
  });

  app.post('/api/verify-channel', async (req, res) => {
    const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
    if (!botToken) {
      res.json({
        ok: true,
        joined: true,
        mode: 'unverified_no_bot_token',
      });
      return;
    }

    const initData = typeof req.body?.initData === 'string' ? req.body.initData : '';
    const verified = verifyTelegramInitData(initData, botToken);
    if (!verified.valid) {
      res.status(401).json({ ok: false, joined: false, error: verified.reason });
      return;
    }

    try {
      const url = new URL(`https://api.telegram.org/bot${botToken}/getChatMember`);
      url.searchParams.set('chat_id', REQUIRED_CHANNEL_USERNAME);
      url.searchParams.set('user_id', String(verified.user.id));

      const tgRes = await fetch(url.toString(), { method: 'GET' });
      const tgJson = (await tgRes.json().catch(() => null)) as {
        ok?: boolean;
        result?: { status?: string; is_member?: boolean };
      } | null;

      if (!tgRes.ok || !tgJson?.ok || !tgJson.result) {
        res.status(502).json({
          ok: false,
          joined: false,
          error:
            'Could not verify membership right now. Make sure the bot is an admin in @emotch.',
        });
        return;
      }

      const status = tgJson.result.status;
      const isMember =
        status === 'member' ||
        status === 'administrator' ||
        status === 'creator' ||
        (status === 'restricted' && tgJson.result.is_member === true);

      if (!isMember) {
        res.json({
          ok: true,
          joined: false,
          error: 'Please join Emotch Deals (@emotch) first, then tap Verify.',
        });
        return;
      }

      res.json({ ok: true, joined: true });
    } catch {
      res.status(502).json({
        ok: false,
        joined: false,
        error: 'Could not reach Telegram API. Please try again.',
      });
    }
  });

  app.post('/api/send-png', (req, res) => {
    upload.single('document')(req, res, async (uploadErr) => {
      if (uploadErr) {
        const message =
          uploadErr instanceof multer.MulterError && uploadErr.code === 'LIMIT_FILE_SIZE'
            ? 'PNG file exceeds the 15 MB limit.'
            : 'Unable to process file upload.';
        res.status(400).json({ ok: false, error: message });
        return;
      }

      const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
      if (!botToken) {
        res.status(503).json({
          ok: false,
          code: 'BOT_NOT_CONFIGURED',
          error:
            'TELEGRAM_BOT_TOKEN is not configured on the server. Add your bot token in Settings → Secrets or set a custom handler URL.',
        });
        return;
      }

      const initData = typeof req.body?.initData === 'string' ? req.body.initData : '';
      const verified = verifyTelegramInitData(initData, botToken);
      if (!verified.valid) {
        res.status(401).json({ ok: false, error: verified.reason });
        return;
      }

      const file = req.file;
      if (!file || !file.buffer || file.buffer.length === 0) {
        res.status(400).json({ ok: false, error: 'PNG file was not received.' });
        return;
      }

      if (file.mimetype !== 'image/png' || !isValidPngBuffer(file.buffer)) {
        res.status(400).json({ ok: false, error: 'Only valid PNG image files are accepted.' });
        return;
      }

      const safeFileName = sanitizePngFileName(file.originalname || req.body?.fileName);
      const brandLabel =
        typeof req.body?.brandName === 'string' && req.body.brandName.trim()
          ? req.body.brandName.trim().slice(0, 60)
          : 'Tveezal BG';

      try {
        const tgForm = new FormData();
        tgForm.append('chat_id', String(verified.user.id));
        tgForm.append('caption', `${brandLabel} — High-Quality Transparent PNG Cutout`);
        const pngBlob = new Blob([new Uint8Array(file.buffer)], { type: 'image/png' });
        tgForm.append('document', pngBlob, safeFileName);

        const tgRes = await fetch(`https://api.telegram.org/bot${botToken}/sendDocument`, {
          method: 'POST',
          body: tgForm,
        });

        const tgJson = (await tgRes.json().catch(() => null)) as
          | { ok?: boolean; description?: string }
          | null;

        if (!tgRes.ok || !tgJson?.ok) {
          res.status(502).json({
            ok: false,
            error:
              'Could not send PNG to Telegram chat. Make sure you have started the bot with /start.',
          });
          return;
        }

        res.json({ ok: true, fileName: safeFileName });
      } catch {
        res.status(502).json({
          ok: false,
          error: 'Could not reach Telegram API. Please try again in a moment.',
        });
      }
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
