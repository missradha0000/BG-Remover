/**
 * Cloudflare Worker for Tveezal BG (tveezalbg)
 * 
 * Features:
 * 1. POST /send-file (also /send-to-chat, /api/send-file):
 *    - Validates Telegram WebApp initData HMAC-SHA256 signature with env.BOT_TOKEN
 *    - Forwards binary PNG/document via Telegram Bot API sendDocument to verified user.id
 *    - Attaches optional sponsored inline button to env.SHOPPING_CHANNEL_URL
 * 2. Telegram Bot Webhook (POST /):
 *    - Handles /start, /contact, /advertise, /joinchannel, /support
 *    - Forwards user enquiries and ad requests to env.PRIVATE_CHANNEL_ID
 *    - 2-way anonymous admin replies: reply to any forwarded message in the private channel
 *      to send a direct reply back to the user
 * 3. Channel membership verification (POST /verify-channel)
 * 4. Temporary download proxy for Telegram WebApp (POST /prepare-download & GET /download-file)
 * 
 * Environment variables:
 * - BOT_TOKEN: Telegram Bot Token from @BotFather (Required)
 * - PRIVATE_CHANNEL_ID: Admin/Private channel ID where enquiries are logged (e.g. -100...)
 * - SHOPPING_CHANNEL_URL: Deals/Shopping channel URL (e.g. https://t.me/emotch)
 * - WEBAPP_URL: WebApp URL (Default: https://missradha0000.github.io/BG-Remover/)
 * - WEBHOOK_SECRET: Optional secret token configured in setWebhook
 */

const DEFAULT_WEBAPP_URL = 'https://missradha0000.github.io/BG-Remover/';
const DEFAULT_SHOPPING_CHANNEL_URL = 'https://t.me/emotch';
const DEFAULT_REQUIRED_CHANNEL = '@emotch';
const MAX_PNG_BYTES = 15 * 1024 * 1024; // 15 MB
const INIT_DATA_MAX_AGE_SECONDS = 86400; // 24 hours
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function getBotToken(env) {
  return (
    (typeof env?.BOT_TOKEN === 'string' && env.BOT_TOKEN.trim()) ||
    (typeof env?.TELEGRAM_BOT_TOKEN === 'string' && env.TELEGRAM_BOT_TOKEN.trim()) ||
    (typeof process !== 'undefined' && typeof process.env?.BOT_TOKEN === 'string' && process.env.BOT_TOKEN.trim()) ||
    ''
  );
}

function getPrivateChannelId(env) {
  return (
    (typeof env?.PRIVATE_CHANNEL_ID === 'string' && env.PRIVATE_CHANNEL_ID.trim()) ||
    (typeof env?.ADMIN_CHANNEL_ID === 'string' && env.ADMIN_CHANNEL_ID.trim()) ||
    ''
  );
}

function getShoppingChannelUrl(env) {
  return (
    (typeof env?.SHOPPING_CHANNEL_URL === 'string' && env.SHOPPING_CHANNEL_URL.trim()) ||
    (typeof env?.OFFICIAL_CHANNEL_URL === 'string' && env.OFFICIAL_CHANNEL_URL.trim()) ||
    DEFAULT_SHOPPING_CHANNEL_URL
  );
}

function getWebAppUrl(env) {
  return (typeof env?.WEBAPP_URL === 'string' && env.WEBAPP_URL.trim()) || DEFAULT_WEBAPP_URL;
}

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowedOrigins = new Set([
    'https://missradha0000.github.io',
    'http://localhost:3000',
    'http://127.0.0.1:3000',
  ]);

  try {
    allowedOrigins.add(new URL(getWebAppUrl(env)).origin);
  } catch {
    // Ignore URL parse errors
  }

  let matchedOrigin = 'https://missradha0000.github.io';
  if (allowedOrigins.has(origin) || origin.endsWith('.github.io') || origin.endsWith('.run.app')) {
    matchedOrigin = origin;
  }

  return {
    'Access-Control-Allow-Origin': matchedOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Requested-With, Authorization',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function jsonResponse(data, status, request, env) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders(request, env),
    },
  });
}

async function tgApi(token, method, payload) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return res.json().catch(() => ({ ok: false }));
}

function timingSafeEqualBytes(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function hexToBytes(hex) {
  if (typeof hex !== 'string' || !/^[a-f0-9]+$/i.test(hex) || hex.length % 2 !== 0) {
    return null;
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

async function hmacSha256(keyBytes, message) {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(message));
  return new Uint8Array(sig);
}

/**
 * Validates Telegram WebApp initData HMAC-SHA256 signature per official Telegram docs:
 * https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 */
async function verifyTelegramInitData(initData, botToken) {
  if (!initData || typeof initData !== 'string') {
    return { valid: false, reason: 'Missing Telegram WebApp initData.' };
  }

  const params = new URLSearchParams(initData);
  const providedHash = params.get('hash');
  const providedBytes = providedHash && providedHash.length === 64 ? hexToBytes(providedHash) : null;
  if (!providedBytes) {
    return { valid: false, reason: 'Invalid Telegram verification signature.' };
  }

  const authDate = Number(params.get('auth_date'));
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(authDate) || nowSeconds - authDate > INIT_DATA_MAX_AGE_SECONDS) {
    return { valid: false, reason: 'Telegram session expired. Please reopen the app.' };
  }

  const entries = [];
  params.forEach((value, key) => {
    if (key !== 'hash') entries.push([key, value]);
  });
  entries.sort(([a], [b]) => a.localeCompare(b));
  const dataCheckString = entries.map(([k, v]) => `${k}=${v}`).join('\n');

  const secretKey = await hmacSha256(new TextEncoder().encode('WebAppData'), botToken);
  const computedBytes = await hmacSha256(secretKey, dataCheckString);

  if (!timingSafeEqualBytes(computedBytes, providedBytes)) {
    return { valid: false, reason: 'Telegram initData verification failed.' };
  }

  const userRaw = params.get('user');
  if (!userRaw) {
    return { valid: false, reason: 'Telegram user information not found.' };
  }

  try {
    const user = JSON.parse(userRaw);
    if (!user || typeof user.id !== 'number' || !Number.isInteger(user.id)) {
      return { valid: false, reason: 'Invalid Telegram user ID.' };
    }
    return { valid: true, user };
  } catch {
    return { valid: false, reason: 'Unable to parse Telegram user data.' };
  }
}

function isValidPngBytes(bytes) {
  if (!bytes || bytes.length < PNG_MAGIC.length) return false;
  for (let i = 0; i < PNG_MAGIC.length; i += 1) {
    if (bytes[i] !== PNG_MAGIC[i]) return false;
  }
  return true;
}

function sanitizeFileName(rawName, isPdf = false) {
  const base = typeof rawName === 'string' ? rawName : isPdf ? 'cutout.pdf' : 'cutout.png';
  const cleaned = base
    .replace(/[/\\:*?"<>|\x00-\x1f]/g, '')
    .replace(/\s+/g, '-')
    .replace(/[^a-zA-Z0-9._-]/g, '')
    .slice(0, 80);
  const ext = isPdf ? '.pdf' : '.png';
  const stem = cleaned.replace(/\.(png|pdf)$/i, '') || 'cutout';
  return `${stem}${ext}`;
}

function extractUserId(text) {
  if (typeof text !== 'string') return null;
  const match = text.match(/User ID:\s*(\d+)/i);
  return match ? match[1] : null;
}

function formatForwardLog(category, msg, textBody) {
  const from = msg.from || {};
  const fullName = [from.first_name, from.last_name].filter(Boolean).join(' ') || 'User';
  const handle = from.username ? `@${from.username}` : 'none';
  return [
    `📩 New Message — ${category}`,
    `Name: ${fullName}`,
    `Username: ${handle}`,
    `User ID: ${from.id}`,
    `Message:`,
    textBody,
  ].join('\n');
}

/**
 * Handles 2-way anonymous replies from the private admin channel back to the user
 */
async function relayAdminReply(post, env) {
  const token = getBotToken(env);
  const privateChannelId = getPrivateChannelId(env);
  const adminUserId = String(env.ADMIN_USER_ID || '');

  const replyOriginText = post.reply_to_message?.text || post.reply_to_message?.caption || '';
  const replyText = (post.text || post.caption || '').trim();
  if (!replyOriginText || !replyText) return false;

  const chatIdStr = String(post.chat?.id || '');
  const fromIdStr = String(post.from?.id || '');
  const senderChatIdStr = String(post.sender_chat?.id || '');

  const isInPrivateChannel = Boolean(privateChannelId) && chatIdStr === privateChannelId;
  const isAuthorized =
    (Boolean(adminUserId) && fromIdStr === adminUserId) ||
    (isInPrivateChannel && (!adminUserId || !fromIdStr || senderChatIdStr === privateChannelId));

  if (!isAuthorized) return false;

  const targetUserId = extractUserId(replyOriginText);
  if (!targetUserId) return false;

  const delivery = await tgApi(token, 'sendMessage', {
    chat_id: targetUserId,
    text: `💬 Message from Tveezal BG Support:\n\n${replyText}`,
  });

  if (post.chat?.id) {
    await tgApi(token, 'sendMessage', {
      chat_id: post.chat.id,
      reply_to_message_id: post.message_id,
      text: delivery?.ok
        ? `✅ Reply delivered to User ID: ${targetUserId}`
        : `❌ Failed to deliver reply to User ID: ${targetUserId}`,
    });
  }

  return true;
}

/**
 * Handles POST /send-file from the frontend WebApp
 */
async function handleSendFile(request, env) {
  const token = getBotToken(env);
  if (!token) {
    return jsonResponse({ ok: false, error: 'BOT_TOKEN is not configured.' }, 503, request, env);
  }

  const form = await request.formData().catch(() => null);
  if (!form) {
    return jsonResponse({ ok: false, error: 'Invalid multipart form data.' }, 400, request, env);
  }

  // 1. Verify initData HMAC signature
  const initData = typeof form.get('initData') === 'string' ? String(form.get('initData')).trim() : '';
  if (!initData) {
    return jsonResponse(
      { ok: false, error: 'Telegram initData is required to authenticate file delivery.' },
      401,
      request,
      env
    );
  }

  const verified = await verifyTelegramInitData(initData, token);
  if (!verified.valid || !verified.user?.id) {
    return jsonResponse(
      { ok: false, error: verified.reason || 'Telegram initData verification failed.' },
      401,
      request,
      env
    );
  }

  // Strictly use the verified user ID from the cryptographic signature
  const targetChatId = String(verified.user.id);

  // 2. Validate file payload
  const file = form.get('document');
  if (!file || typeof file === 'string') {
    return jsonResponse({ ok: false, error: 'Image file was not received.' }, 400, request, env);
  }

  if (file.size === 0 || file.size > MAX_PNG_BYTES) {
    return jsonResponse({ ok: false, error: 'File exceeds the 15 MB limit.' }, 400, request, env);
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const isPdf = file.type === 'application/pdf' || String(form.get('fileName') || '').toLowerCase().endsWith('.pdf');
  if (!isPdf && !isValidPngBytes(bytes)) {
    return jsonResponse({ ok: false, error: 'Only valid PNG image files are supported.' }, 400, request, env);
  }

  const rawFileName = form.get('fileName') || file.name || (isPdf ? 'removed-bg.pdf' : 'removed-bg.png');
  const safeFileName = sanitizeFileName(rawFileName, isPdf);

  const rawCaption = form.get('caption');
  const caption =
    typeof rawCaption === 'string' && rawCaption.trim()
      ? rawCaption.trim().slice(0, 200)
      : 'Tveezal BG — High-Quality Transparent PNG Cutout';

  // 3. Prepare Telegram Bot API sendDocument request
  const tgForm = new FormData();
  tgForm.append('chat_id', targetChatId);
  tgForm.append('caption', caption);
  tgForm.append('document', new Blob([bytes], { type: isPdf ? 'application/pdf' : 'image/png' }), safeFileName);

  // Attach sponsored channel button and WebApp button
  const shoppingUrl = getShoppingChannelUrl(env);
  const webAppUrl = getWebAppUrl(env);
  const replyMarkup = {
    inline_keyboard: [
      [
        { text: '🛍️ Deals Channel: Emotch', url: shoppingUrl },
        { text: '✂️ Cut Out Another Photo', web_app: { url: webAppUrl } },
      ],
    ],
  };
  tgForm.append('reply_markup', JSON.stringify(replyMarkup));

  const tgRes = await fetch(`https://api.telegram.org/bot${token}/sendDocument`, {
    method: 'POST',
    body: tgForm,
  });

  const tgJson = await tgRes.json().catch(() => null);

  if (!tgRes.ok || !tgJson?.ok) {
    const errorMsg =
      tgJson?.description ||
      'Could not send image to Telegram chat. Please make sure you have started the bot with /start.';
    return jsonResponse({ ok: false, error: errorMsg }, 502, request, env);
  }

  return jsonResponse(
    {
      ok: true,
      messageId: tgJson?.result?.message_id,
      fileName: safeFileName,
    },
    200,
    request,
    env
  );
}

/**
 * Handles POST /verify-channel to check @emotch membership
 */
async function handleVerifyChannel(request, env) {
  const token = getBotToken(env);
  if (!token) {
    return jsonResponse({ ok: false, joined: false, error: 'BOT_TOKEN is not configured.' }, 503, request, env);
  }

  const body = await request.json().catch(() => null);
  const initData = typeof body?.initData === 'string' ? body.initData : '';
  const verified = await verifyTelegramInitData(initData, token);
  if (!verified.valid || !verified.user?.id) {
    return jsonResponse(
      { ok: false, joined: false, error: verified.reason || 'Verification failed.' },
      401,
      request,
      env
    );
  }

  const requiredChannel =
    (typeof env?.REQUIRED_CHANNEL === 'string' && env.REQUIRED_CHANNEL.trim()) ||
    DEFAULT_REQUIRED_CHANNEL;

  const url = new URL(`https://api.telegram.org/bot${token}/getChatMember`);
  url.searchParams.set('chat_id', requiredChannel);
  url.searchParams.set('user_id', String(verified.user.id));

  const tgRes = await fetch(url.toString(), { method: 'GET' });
  const tgJson = await tgRes.json().catch(() => null);
  if (!tgRes.ok || !tgJson?.ok || !tgJson.result) {
    return jsonResponse(
      {
        ok: false,
        joined: false,
        error: `Could not verify membership right now. Ensure the bot is an admin in ${requiredChannel}.`,
      },
      502,
      request,
      env
    );
  }

  const status = tgJson.result.status;
  const isMember =
    status === 'member' ||
    status === 'administrator' ||
    status === 'creator' ||
    (status === 'restricted' && tgJson.result.is_member === true);

  if (!isMember) {
    return jsonResponse(
      {
        ok: true,
        joined: false,
        error: `Please join ${requiredChannel} first, then tap Verify again.`,
      },
      200,
      request,
      env
    );
  }

  return jsonResponse({ ok: true, joined: true }, 200, request, env);
}

/**
 * Handles Telegram Bot updates (commands and user messages)
 */
async function handleBotUpdate(update, env) {
  const token = getBotToken(env);
  const privateChannelId = getPrivateChannelId(env);
  const shoppingUrl = getShoppingChannelUrl(env);
  const webAppUrl = getWebAppUrl(env);

  // 1. Channel post reply (2-way anonymous admin reply)
  if (update.channel_post) {
    await relayAdminReply(update.channel_post, env);
    return;
  }

  // 2. Callback queries
  if (update.callback_query) {
    const cq = update.callback_query;
    await tgApi(token, 'answerCallbackQuery', { callback_query_id: cq.id });
    const chatId = cq.message?.chat?.id;
    if (!chatId) return;

    if (cq.data === 'mode_contact') {
      await tgApi(token, 'sendMessage', {
        chat_id: chatId,
        text: '📝 Please write your message or enquiry here. Our team will review and reply directly to you.',
      });
    } else if (cq.data === 'mode_advertise') {
      await tgApi(token, 'sendMessage', {
        chat_id: chatId,
        text: '📢 Please share your partnership, advertising, or business enquiry details here. We will get back to you shortly.',
      });
    }
    return;
  }

  // 3. User message
  const msg = update.message;
  if (!msg) return;

  // Handle replies inside group/channel
  if (msg.reply_to_message) {
    const handled = await relayAdminReply(msg, env);
    if (handled) return;
  }

  if (msg.chat?.type !== 'private' || !msg.from) return;

  const chatId = msg.chat.id;
  const rawText = (msg.text || '').trim();
  const lower = rawText.toLowerCase();

  if (lower === '/start') {
    const welcomeText =
      '👋 Welcome to Tveezal BG!\n\n' +
      'Remove image backgrounds in 1-click and get crystal-clear transparent PNG cutouts directly in Telegram.\n\n' +
      '• Tap "Remove BG" below to start\n' +
      '• Join @emotch for daily tech offers & deals';

    await tgApi(token, 'sendMessage', {
      chat_id: chatId,
      text: welcomeText,
      reply_markup: {
        inline_keyboard: [
          [{ text: '✂️ Remove BG (Open Tool)', web_app: { url: webAppUrl } }],
          [{ text: '🛍️ Join @emotch Deals', url: shoppingUrl }],
          [
            { text: '✉️ Contact Us', callback_data: 'mode_contact' },
            { text: '📢 Advertise With Us', callback_data: 'mode_advertise' },
          ],
        ],
      },
    });
    return;
  }

  if (lower === '/contact' || lower === '/enquiry' || lower === '/support') {
    await tgApi(token, 'sendMessage', {
      chat_id: chatId,
      text: '📝 Send your enquiry or message here. It will be forwarded to our team and we will reply directly to you.',
    });
    return;
  }

  if (lower === '/advertise' || lower === '/business') {
    await tgApi(token, 'sendMessage', {
      chat_id: chatId,
      text: '📢 Share your partnership, advertising, or business enquiry details here. We will review and reply directly to you.',
    });
    return;
  }

  if (lower === '/joinchannel' || lower === '/channel') {
    await tgApi(token, 'sendMessage', {
      chat_id: chatId,
      text: `🛍️ Join our official deals channel: ${shoppingUrl}`,
    });
    return;
  }

  // Forward user message to PRIVATE_CHANNEL_ID
  const caption = (msg.caption || '').trim();
  const hasPhoto = Array.isArray(msg.photo) && msg.photo.length > 0;
  const content = rawText || caption || (hasPhoto ? '[Photo attached without text]' : '');

  if (content && privateChannelId) {
    await tgApi(token, 'sendMessage', {
      chat_id: privateChannelId,
      text: formatForwardLog('User Message', msg, content),
    });

    await tgApi(token, 'sendMessage', {
      chat_id: chatId,
      text: '✅ Your message has been sent to our team. We will reply to you directly here shortly.',
    });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Handle CORS preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }

    // Health check & status
    if (request.method === 'GET') {
      if (url.pathname === '/status' || url.pathname === '/api/telegram-status') {
        return jsonResponse(
          { ok: true, configured: Boolean(getBotToken(env)) },
          200,
          request,
          env
        );
      }
      return new Response('Tveezal BG Cloudflare Worker is active.', {
        status: 200,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }

    if (request.method !== 'POST') {
      return new Response('Method Not Allowed', { status: 405 });
    }

    const contentType = request.headers.get('content-type') || '';
    const isMultipart = contentType.includes('multipart/form-data');

    // Channel membership verification
    if (url.pathname === '/verify-channel' || url.pathname === '/api/verify-channel') {
      return handleVerifyChannel(request, env);
    }

    // POST /send-file (also /send-to-chat, /api/send-file, /send-png)
    if (
      url.pathname === '/send-file' ||
      url.pathname === '/api/send-file' ||
      url.pathname === '/send-to-chat' ||
      url.pathname === '/api/send-to-chat' ||
      url.pathname === '/send-png' ||
      url.pathname === '/api/send-png' ||
      ((url.pathname === '/' || url.pathname === '') && isMultipart)
    ) {
      return handleSendFile(request, env);
    }

    // Telegram Bot Webhook handler (POST /)
    const update = await request.json().catch(() => null);
    if (!update) {
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    try {
      await handleBotUpdate(update, env);
    } catch (err) {
      console.error('Webhook processing error:', err);
    }

    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  },
};
