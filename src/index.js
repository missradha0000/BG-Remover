const WEBAPP_DEFAULT_URL = "https://missradha0000.github.io/BG-Remover";
const CHANNEL_URL = "https://t.me/emotch";

const userModes = new Map();
const userLastActive = new Map();

async function tgApi(token, method, payload) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return res.json();
}

function mainMenuKeyboard(env) {
  const appUrl = env.WEBAPP_URL || WEBAPP_DEFAULT_URL;
  return {
    inline_keyboard: [
      [{ text: "Remove BG", web_app: { url: appUrl } }],
      [{ text: "Enquiry & Messages", callback_data: "mode_enquiry" }],
      [{ text: "Business, Partner & Ads", callback_data: "mode_business" }],
      [{ text: "Join @emotch Channel", url: CHANNEL_URL }],
      [{ text: "Support & Tool Help", callback_data: "mode_support" }],
    ],
  };
}

function extractUserId(text) {
  const match = text.match(/User ID:\s*(\d+)/i);
  return match ? match[1] : null;
}

async function handleCallback(cq, env) {
  const token = env.BOT_TOKEN;
  const chatId = cq.message?.chat?.id;
  const userId = cq.from?.id;
  const data = cq.data;

  await tgApi(token, "answerCallbackQuery", { callback_query_id: cq.id });
  if (!chatId || !userId) return;

  if (data === "mode_enquiry") {
    userModes.set(userId, "Enquiry & Messages");
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: "Please write your enquiry or message in English and send it here. We will reply soon.",
    });
  } else if (data === "mode_business") {
    userModes.set(userId, "Business, Partner & Ads");
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: "Please share your partnership, business, or custom advertisement details in English and send it here.",
    });
  } else if (data === "mode_support") {
    userModes.set(userId, "Support & Tool Help");
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: "Please write your tool help question or how you would like to support upcoming tools.",
    });
  }
}

async function handleMessage(msg, env) {
  const token = env.BOT_TOKEN;
  const adminChannelId = env.ADMIN_CHANNEL_ID;
  const adminUserId = String(env.ADMIN_USER_ID || "");
  const chatId = msg.chat?.id;
  const from = msg.from;
  if (!chatId || !from) return;

  if (String(from.id) === adminUserId && msg.reply_to_message?.text) {
    const targetId = extractUserId(msg.reply_to_message.text);
    if (targetId && msg.text) {
      await tgApi(token, "sendMessage", {
        chat_id: targetId,
        text: `Reply from Twiggy BG:\n\n${msg.text}`,
      });
      await tgApi(token, "sendMessage", {
        chat_id: chatId,
        text: `Sent reply to User ID: ${targetId}`,
      });
      return;
    }
  }

  const text = (msg.text || "").trim();

  if (text === "/start") {
    userModes.delete(from.id);
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text:
        "Welcome to Twiggy BG!\n" +
        "Remove backgrounds quickly right in Telegram (2 free images, then join @emotch for continued free access).\n\n" +
        "Choose an option below:\n" +
        "• Remove BG — Open the background remover\n" +
        "• Enquiry & Messages — Ask a general question or send a message\n" +
        "• Business, Partner & Ads — Partnerships, business or custom ads\n" +
        "• Join @emotch Channel — Join https://t.me/emotch\n" +
        "• Support & Tool Help — Get help or support new tools",
      reply_markup: mainMenuKeyboard(env),
    });
    return;
  }

  if (text === "/enquiry") {
    userModes.set(from.id, "Enquiry & Messages");
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: "Please write your enquiry or message in English and send it here. We will reply soon.",
    });
    return;
  }

  if (text === "/business") {
    userModes.set(from.id, "Business, Partner & Ads");
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: "Please share your partnership, business, or custom advertisement details in English and send it here.",
    });
    return;
  }

  if (text === "/channel") {
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: `Join our official channel: ${CHANNEL_URL}`,
    });
    return;
  }

  if (text === "/support") {
    userModes.set(from.id, "Support & Tool Help");
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: "Please write your tool help question or how you would like to support upcoming tools.",
    });
    return;
  }

  if (!text) return;

  const now = Date.now();
  const prev = userLastActive.get(from.id) || 0;
  if (now - prev < 2000) {
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: "Please wait a moment before sending another message.",
    });
    return;
  }
  userLastActive.set(from.id, now);

  const category = userModes.get(from.id) || "Enquiry & Messages";
  const fullName = [from.first_name, from.last_name].filter(Boolean).join(" ") || "User";
  const handle = from.username ? `@${from.username}` : "none";

  const adminLogText = [
    `Category: ${category}`,
    `Name: ${fullName}`,
    `Username: ${handle}`,
    `User ID: ${from.id}`,
    `Message:`,
    text,
  ].join("\n");

  if (adminChannelId) {
    await tgApi(token, "sendMessage", {
      chat_id: adminChannelId,
      text: adminLogText,
    });
  }

  userModes.delete(from.id);
  await tgApi(token, "sendMessage", {
    chat_id: chatId,
    text: "Your message has been received. Our team will reply to you here shortly.",
    reply_markup: mainMenuKeyboard(env),
  });
}

async function handleChannelReply(post, env) {
  const token = env.BOT_TOKEN;
  const adminChannelId = String(env.ADMIN_CHANNEL_ID || "");
  const adminUserId = String(env.ADMIN_USER_ID || "");

  if (String(post.chat?.id) !== adminChannelId) return;
  if (!post.reply_to_message?.text || !post.text) return;

  const senderId = post.from?.id || post.sender_chat?.id;
  if (adminUserId && senderId && String(senderId) !== adminUserId && String(senderId) !== adminChannelId) {
    return;
  }

  const targetUserId = extractUserId(post.reply_to_message.text);
  if (!targetUserId) return;

  const res = await tgApi(token, "sendMessage", {
    chat_id: targetUserId,
    text: `Reply from Twiggy BG:\n\n${post.text}`,
  });

  await tgApi(token, "sendMessage", {
    chat_id: adminChannelId,
    reply_to_message_id: post.message_id,
    text: res.ok ? `Delivered to User ID: ${targetUserId}` : `Failed to deliver to User ID: ${targetUserId}`,
  });
}

export default {
  async fetch(request, env) {
    if (request.method !== "POST") {
      return new Response("Twiggy BG Cloudflare Worker Active", { status: 200 });
    }

    if (!env.BOT_TOKEN) {
      return new Response(JSON.stringify({ ok: false, error: "BOT_TOKEN missing" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    }

    let update = {};
    try {
      update = await request.json();
    } catch {
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    try {
      if (update.callback_query) {
        await handleCallback(update.callback_query, env);
      } else if (update.message) {
        await handleMessage(update.message, env);
      } else if (update.channel_post) {
        await handleChannelReply(update.channel_post, env);
      }
    } catch (err) {
      console.error("Worker error:", err);
    }

    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  },
};
