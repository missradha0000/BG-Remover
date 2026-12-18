const DEFAULT_WEBAPP_URL = 'https://missradha0000.github.io/BG-Remover';
const OFFICIAL_CHANNEL_URL = 'https://t.me/emotch';
const REQUIRED_CHANNEL_HANDLE = '@emotch';
const MAX_PNG_BYTES = 15 * 1024 * 1024;
const INIT_DATA_MAX_AGE_SECONDS = 86400;
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const RESPONSES = {
  start:
    'Welcome to Twiggy BG! Open the background remover web view below, join @emotch, or send a message here—our team will reply directly to you.',
  enquiry:
    'Send your enquiry or message here. It will be forwarded to our admin channel and we will reply to you directly here.',
  business:
    'Share your partnership, business, or custom ad details here. Our team will review and reply directly to you.',
  channel: `Join our official channel: ${OFFICIAL_CHANNEL_URL}`,
  support:
    'Send your tool help question or support message here. We will reply directly to you.',
  forwarded:
    'Your message has been sent to our team. We will reply directly to you here.',
};

function getWebAppUrl(env) {
  const configured = typeof env?.WEBAPP_URL === 'string' ? env.WEBAPP_URL.trim() : '';
  return configured || DEFAULT_WEBAPP_URL;
}

function getBotToken(env) {
  return (
    (typeof env?.BOT_TOKEN === 'string' && env.BOT_TOKEN.trim()) ||
    (typeof process !== 'undefined' && typeof process.env?.BOT_TOKEN === 'string' && process.env.BOT_TOKEN.trim()) ||
    ''
  );
}

function getAllowedOrigin(request, env) {
  const origin = request.headers.get('Origin') || '';
  if (!origin) return null;

  const allowed = new Set([
    'https://missradha0000.github.io',
    'http://localhost:3000',
    'http://127.0.0.1:3000',
  ]);

  try {
    allowed.add(new URL(getWebAppUrl(env)).origin);
  } catch {
    // Ignore malformed WEBAPP_URL
  }

  return allowed.has(origin) ? origin : null;
}

function corsHeaders(request, env) {
  const origin = getAllowedOrigin(request, env);
  const headers = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Requested-With, Authorization',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
  if (origin) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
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

function startKeyboard(env) {
  return {
    inline_keyboard: [
      [{ text: 'Remove BG', web_app: { url: getWebAppUrl(env) } }],
      [{ text: 'Join @emotch', url: OFFICIAL_CHANNEL_URL }],
      [
        { text: 'Enquiry', callback_data: 'quick_enquiry' },
        { text: 'Business', callback_data: 'quick_business' },
        { text: 'Support', callback_data: 'quick_support' },
      ],
    ],
  };
}

function parseCommand(text) {
  const trimmed = (text || '').trim();
  if (!trimmed.startsWith('/')) return null;
  const firstToken = trimmed.split(/\s+/)[0];
  return firstToken.split('@')[0].toLowerCase();
}

function extractUserId(text) {
  if (typeof text !== 'string') return null;
  const match = text.match(/User ID:\s*(\d+)/i);
  return match ? match[1] : null;
}

function formatUserLog(msg, messageBody) {
  const from = msg.from || {};
  const fullName = [from.first_name, from.last_name].filter(Boolean).join(' ') || 'User';
  const username = from.username ? `@${from.username}` : 'none';
  return [
    `Name: ${fullName}`,
    `Username: ${username}`,
    `User ID: ${from.id}`,
    `Message:`,
    messageBody,
  ].join('\n');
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

function sanitizePngFileName(rawName) {
  const base = typeof rawName === 'string' ? rawName : 'cutout.png';
  const cleaned = base
    .replace(/[/\\:*?"<>|\x00-\x1f]/g, '')
    .replace(/\s+/g, '-')
    .replace(/[^a-zA-Z0-9._-]/g, '')
    .slice(0, 80);
  const stem = cleaned.replace(/\.png$/i, '') || 'cutout';
  return `${stem}.png`;
}

async function relayAdminReply(post, env) {
  const token = getBotToken(env);
  const adminChannelId = String(env.ADMIN_CHANNEL_ID || '');
  const adminUserId = String(env.ADMIN_USER_ID || '');

  const replyOriginText = post.reply_to_message?.text || post.reply_to_message?.caption || '';
  const replyText = (post.text || post.caption || '').trim();
  if (!replyOriginText || !replyText) return false;

  const chatIdStr = String(post.chat?.id || '');
  const fromIdStr = String(post.from?.id || '');
  const senderChatIdStr = String(post.sender_chat?.id || '');

  const isInAdminChannel = Boolean(adminChannelId) && chatIdStr === adminChannelId;
  const isAuthorizedAdmin =
    (Boolean(adminUserId) && fromIdStr === adminUserId) ||
    (isInAdminChannel && (!adminUserId || !fromIdStr || senderChatIdStr === adminChannelId));

  if (!isAuthorizedAdmin) return false;

  const targetUserId = extractUserId(replyOriginText);
  if (!targetUserId) return false;

  const delivery = await tgApi(token, 'sendMessage', {
    chat_id: targetUserId,
    text: replyText,
  });

  if (post.chat?.id) {
    await tgApi(token, 'sendMessage', {
      chat_id: post.chat.id,
      reply_to_message_id: post.message_id,
      text: delivery?.ok
        ? `Reply sent to User ID: ${targetUserId}`
        : `Failed to deliver reply to User ID: ${targetUserId}`,
    });
  }

  return true;
}

async function handleCallbackQuery(cq, env) {
  const token = getBotToken(env);
  const chatId = cq.message?.chat?.id;
  await tgApi(token, 'answerCallbackQuery', { callback_query_id: cq.id });
  if (!chatId) return;

  if (cq.data === 'quick_enquiry') {
    await tgApi(token, 'sendMessage', { chat_id: chatId, text: RESPONSES.enquiry });
  } else if (cq.data === 'quick_business') {
    await tgApi(token, 'sendMessage', { chat_id: chatId, text: RESPONSES.business });
  } else if (cq.data === 'quick_support') {
    await tgApi(token, 'sendMessage', { chat_id: chatId, text: RESPONSES.support });
  }
}

async function handleMessage(msg, env) {
  const token = getBotToken(env);
  const chatId = msg.chat?.id;
  if (!chatId) return;

  // Handle admin replies to forwarded logs (in admin channel/group or direct admin chat)
  if (msg.reply_to_message) {
    const handledReply = await relayAdminReply(msg, env);
    if (handledReply) return;
  }

  // Only handle commands and user forwarding in private chats
  if (msg.chat?.type !== 'private' || !msg.from) return;

  const rawText = (msg.text || '').trim();
  const cmd = parseCommand(rawText);

  if (cmd === '/start') {
    await tgApi(token, 'sendMessage', {
      chat_id: chatId,
      text: RESPONSES.start,
      reply_markup: startKeyboard(env),
    });
    return;
  }

  if (cmd === '/enquiry') {
    await tgApi(token, 'sendMessage', {
      chat_id: chatId,
      text: RESPONSES.enquiry,
    });
    return;
  }

  if (cmd === '/business') {
    await tgApi(token, 'sendMessage', {
      chat_id: chatId,
      text: RESPONSES.business,
    });
    return;
  }

  if (cmd === '/channel') {
    await tgApi(token, 'sendMessage', {
      chat_id: chatId,
      text: RESPONSES.channel,
    });
    return;
  }

  if (cmd === '/support') {
    await tgApi(token, 'sendMessage', {
      chat_id: chatId,
      text: RESPONSES.support,
    });
    return;
  }

  // Forward user text messages or photo captions/notes to ADMIN_CHANNEL_ID
  const caption = (msg.caption || '').trim();
  const hasPhoto = Array.isArray(msg.photo) && msg.photo.length > 0;
  const userMessage = rawText || caption || (hasPhoto ? '[Photo sent without caption]' : '');
  if (!userMessage) return;

  if (env.ADMIN_CHANNEL_ID) {
    await tgApi(token, 'sendMessage', {
      chat_id: env.ADMIN_CHANNEL_ID,
      text: formatUserLog(msg, userMessage),
    });
  }

  await tgApi(token, 'sendMessage', {
    chat_id: chatId,
    text: RESPONSES.forwarded,
  });
}

async function handleVerifyChannelRequest(request, env) {
  const token = getBotToken(env);
  if (!token) {
    return jsonResponse({ ok: false, joined: false, error: 'BOT_TOKEN is not configured.' }, 503, request, env);
  }

  const body = await request.json().catch(() => null);
  const initData = typeof body?.initData === 'string' ? body.initData : '';
  const verified = await verifyTelegramInitData(initData, token);
  if (!verified.valid) {
    return jsonResponse({ ok: false, joined: false, error: verified.reason }, 401, request, env);
  }

  const url = new URL(`https://api.telegram.org/bot${token}/getChatMember`);
  url.searchParams.set('chat_id', REQUIRED_CHANNEL_HANDLE);
  url.searchParams.set('user_id', String(verified.user.id));

  const tgRes = await fetch(url.toString(), { method: 'GET' });
  const tgJson = await tgRes.json().catch(() => null);
  if (!tgRes.ok || !tgJson?.ok || !tgJson.result) {
    return jsonResponse(
      {
        ok: false,
        joined: false,
        error: 'Could not verify membership right now. Ensure the bot is an admin in @emotch.',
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
        error: 'Please join Emotch Deals (@emotch) first, then tap Verify.',
      },
      200,
      request,
      env
    );
  }

  return jsonResponse({ ok: true, joined: true }, 200, request, env);
}

async function handlePrepareDownload(request, env) {
  const form = await request.formData().catch(() => null);
  if (!form) {
    return jsonResponse({ ok: false, error: 'Invalid form upload.' }, 400, request, env);
  }

  const file = form.get('document');
  if (!file || typeof file === 'string') {
    return jsonResponse({ ok: false, error: 'Missing document file.' }, 400, request, env);
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length === 0 || bytes.length > MAX_PNG_BYTES) {
    return jsonResponse({ ok: false, error: 'File exceeds 15 MB limit.' }, 400, request, env);
  }

  if (file.type !== 'image/png' || !isValidPngBytes(bytes)) {
    return jsonResponse({ ok: false, error: 'Only valid PNG image files are accepted.' }, 400, request, env);
  }

  const token = crypto.randomUUID();
  const reqUrl = new URL(request.url);
  const downloadUrl = `${reqUrl.origin}/api/download-file?token=${token}`;

  // Store in Cloudflare Cache API (caches.default) with 10-minute TTL (Cache-Control: public, max-age=600)
  // keyed by the generated download URL to prevent 404s across Worker isolates.
  const cacheResponse = new Response(bytes, {
    status: 200,
    headers: {
      'Content-Type': 'image/png',
      'Content-Disposition': 'attachment; filename="removed-bg.png"',
      'Content-Length': String(bytes.byteLength),
      'Cache-Control': 'public, max-age=600',
    },
  });

  const cache = typeof caches !== 'undefined' && caches.default ? caches.default : null;
  if (cache) {
    await cache.put(downloadUrl, cacheResponse);
  }

  return jsonResponse({ ok: true, downloadUrl, fileName: 'removed-bg.png' }, 200, request, env);
}

async function handleDownloadFile(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get('token') || '';
  if (!token) {
    return new Response('File token missing.', {
      status: 400,
      headers: corsHeaders(request, env),
    });
  }

  const canonicalUrl = `${url.origin}/api/download-file?token=${token}`;
  let match = null;

  const cache = typeof caches !== 'undefined' && caches.default ? caches.default : null;
  if (cache) {
    match = await cache.match(canonicalUrl);
    if (!match) {
      match = await cache.match(request.url);
    }
  }

  if (!match) {
    return new Response('Download link expired or not found.', {
      status: 404,
      headers: corsHeaders(request, env),
    });
  }

  const headers = new Headers(match.headers);
  const cors = corsHeaders(request, env);
  for (const [k, v] of Object.entries(cors)) {
    headers.set(k, v);
  }
  headers.set('Content-Disposition', 'attachment; filename="removed-bg.png"');

  return new Response(match.body, {
    status: 200,
    headers,
  });
}

async function handleSendPngRequest(request, env) {
  const token = getBotToken(env);
  if (!token) {
    return jsonResponse({ ok: false, error: 'BOT_TOKEN is not configured.' }, 503, request, env);
  }

  const form = await request.formData().catch(() => null);
  if (!form) {
    return jsonResponse({ ok: false, error: 'Invalid multipart upload.' }, 400, request, env);
  }

  // Strictly require and verify Telegram WebApp initData HMAC-SHA256 signature
  const initData = typeof form.get('initData') === 'string' ? String(form.get('initData')).trim() : '';
  if (!initData) {
    return jsonResponse(
      { ok: false, error: 'Telegram WebApp initData is required for authentication.' },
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

  // Strictly use the verified user ID from the cryptographic HMAC-SHA256 signature
  // (Reject unverified rawChatId fallbacks so no external caller can spoof a chat_id)
  const targetChatId = String(verified.user.id);

  const file = form.get('document');
  if (!file || typeof file === 'string') {
    return jsonResponse({ ok: false, error: 'PNG file was not received.' }, 400, request, env);
  }

  if (file.size === 0 || file.size > MAX_PNG_BYTES) {
    return jsonResponse({ ok: false, error: 'PNG file exceeds the 15 MB limit.' }, 400, request, env);
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (file.type !== 'image/png' || !isValidPngBytes(bytes)) {
    return jsonResponse({ ok: false, error: 'Only valid PNG image files are accepted.' }, 400, request, env);
  }

  const rawBrand = form.get('brandName');
  const brandName =
    typeof rawBrand === 'string' && rawBrand.trim() ? rawBrand.trim().slice(0, 60) : 'Twiggy BG';
  const safeFileName = 'removed-bg.png';

  const tgForm = new FormData();
  tgForm.append('chat_id', targetChatId);
  tgForm.append('caption', `${brandName} — High-Quality Transparent PNG Cutout`);
  tgForm.append('document', new Blob([bytes], { type: 'image/png' }), safeFileName);

  const tgRes = await fetch(`https://api.telegram.org/bot${token}/sendDocument`, {
    method: 'POST',
    body: tgForm,
  });
  const tgJson = await tgRes.json().catch(() => null);
  if (!tgRes.ok || !tgJson?.ok) {
    return jsonResponse(
      {
        ok: false,
        error:
          tgJson?.description ||
          'Could not send PNG to Telegram chat. Make sure you started the bot with /start.',
      },
      502,
      request,
      env
    );
  }

  return jsonResponse({ ok: true, fileName: safeFileName }, 200, request, env);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }

    if (request.method === 'GET') {
      if (url.pathname === '/status' || url.pathname === '/api/telegram-status') {
        return jsonResponse(
          { ok: true, configured: Boolean(getBotToken(env)) },
          200,
          request,
          env
        );
      }
      if (url.pathname === '/download-file' || url.pathname === '/api/download-file') {
        return await handleDownloadFile(request, env);
      }
      return new Response('Twiggy BG Cloudflare Worker is active.', {
        status: 200,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }

    if (request.method !== 'POST') {
      return new Response('Method Not Allowed', { status: 405 });
    }

    const contentType = request.headers.get('content-type') || '';
    const isMultipart = contentType.includes('multipart/form-data');

    // Prepare temporary download endpoint for Telegram WebApp native downloadFile
    if (url.pathname === '/prepare-download' || url.pathname === '/api/prepare-download') {
      return handlePrepareDownload(request, env);
    }

    // Channel membership verification endpoint
    if (url.pathname === '/verify-channel' || url.pathname === '/api/verify-channel') {
      return handleVerifyChannelRequest(request, env);
    }

    // Send PNG to Telegram Chat delivery:
    // Handles POST to root 'https://bg-remover.missradha0000.workers.dev' (with or without trailing slash)
    // as well as explicit /send-to-chat, /api/send-to-chat, /send-png, and /api/send-png endpoints.
    if (
      url.pathname === '/send-to-chat' ||
      url.pathname === '/api/send-to-chat' ||
      url.pathname === '/send-png' ||
      url.pathname === '/api/send-png' ||
      ((url.pathname === '/' || url.pathname === '') && isMultipart)
    ) {
      return handleSendPngRequest(request, env);
    }

    // Telegram Bot webhook handler
    const botToken = getBotToken(env);
    if (!botToken) {
      return new Response(JSON.stringify({ ok: false, error: 'BOT_TOKEN missing' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (env.WEBHOOK_SECRET) {
      const incomingSecret = request.headers.get('X-Telegram-Bot-Api-Secret-Token') || '';
      const expected = new TextEncoder().encode(String(env.WEBHOOK_SECRET));
      const actual = new TextEncoder().encode(incomingSecret);
      if (!timingSafeEqualBytes(expected, actual)) {
        return new Response('Unauthorized', { status: 401 });
      }
    }

    const update = await request.json().catch(() => null);
    if (!update) {
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    try {
      if (update.callback_query) {
        await handleCallbackQuery(update.callback_query, env);
      } else if (update.message) {
        await handleMessage(update.message, env);
      } else if (update.channel_post) {
        await relayAdminReply(update.channel_post, env);
      }
    } catch (err) {
      console.error('Twiggy BG webhook error:', err);
    }

    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  },
};
