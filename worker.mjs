export default {
  async fetch(request, env, ctx) {
    if (request.method === "GET") return new Response("OK", { status: 200 });
    if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
    if (env.WEBHOOK_SECRET) {
      const got = request.headers.get("x-telegram-bot-api-secret-token");
      if (got !== env.WEBHOOK_SECRET) return new Response("Forbidden", { status: 403 });
    }
    let update;
    try { update = await request.json(); } catch { return new Response("Bad Request", { status: 400 }); }
    const work = (async () => {
      try { await handleUpdate(update, env, ctx); } catch (e) { console.error(e); }
    })();
    if (ctx && ctx.waitUntil) ctx.waitUntil(work);
    else await work;
    return new Response("OK", { status: 200 });
  }
};

const DEFAULT_LOCKS = {
  links: true, forward: true, bots: true, video: false, voice: false,
  photo: false, sticker: false, username: false, long_text: false
};
const LOCK_LABELS = {
  links: "لینک", forward: "فوروارد", bots: "ربات", video: "ویدیو",
  voice: "ویس", photo: "عکس", sticker: "استیکر/گیف", username: "منشن/یوزرنیم",
  long_text: "متن طولانی"
};
const LOCK_KEYS = Object.keys(LOCK_LABELS);
const DEFAULT_GROUP = {
  warn_limit: 3,
  warn_action: "mute",
  mute_minutes: 60,
  welcome_enabled: 1,
  welcome_text: "گلب من خوش اومدی {name}! قوانین رو رعایت کن.",
  rules_text: "گلب من قوانین رو رعایت کن\nاسپم و چوس پم و پم پم و تبلیغ نداریم",
  anti_flood: 1
};
const URL_REGEX = /(https?:\/\/\S+|t\.me\/\S+|telegram\.me\/\S+|www\.\S+)/i;
const MENTION_REGEX = /@\w+/;
const FLOOD_LIMIT = 6;
const FLOOD_WINDOW_MS = 8000;
const FLOOD_MUTE_MIN = 15;
const floodTracker = new Map();

async function tg(env, method, payload) {
  const res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload)
  });
  const data = await res.json().catch(() => ({ ok: false }));
  if (!res.ok || !data.ok) console.error(method, res.status, JSON.stringify(data).slice(0, 300));
  return data;
}

async function kvGet(env, key) {
  try {
    if (env.WARN_KV) return await env.WARN_KV.get(key);
    const res = await caches.default.match(new Request(`https://kv.internal/${encodeURIComponent(key)}`));
    return res ? await res.text() : null;
  } catch { return null; }
}

async function kvPut(env, key, val) {
  try {
    if (env.WARN_KV) {
      if (val === null) await env.WARN_KV.delete(key);
      else await env.WARN_KV.put(key, val);
      return;
    }
    const req = new Request(`https://kv.internal/${encodeURIComponent(key)}`);
    if (val === null) await caches.default.delete(req);
    else await caches.default.put(req, new Response(val, { headers: { "cache-control": "max-age=7776000" } }));
  } catch {}
}

async function getGroupSettings(env, chatId) {
  const raw = await kvGet(env, `group:${chatId}`);
  const obj = { ...DEFAULT_GROUP };
  if (raw) {
    try { Object.assign(obj, JSON.parse(raw)); } catch {}
  } else {
    const legacy = await kvGet(env, `welcome:${chatId}`);
    if (legacy !== null) obj.welcome_enabled = legacy === "1" ? 1 : 0;
  }
  return obj;
}

async function saveGroupSettings(env, chatId, obj) {
  await kvPut(env, `group:${chatId}`, JSON.stringify(obj));
}

async function getWelcomeEnabled(env, chatId) {
  const grp = await getGroupSettings(env, chatId);
  return !!grp.welcome_enabled;
}

async function setWelcomeEnabled(env, chatId, enabled) {
  const grp = await getGroupSettings(env, chatId);
  grp.welcome_enabled = enabled ? 1 : 0;
  await saveGroupSettings(env, chatId, grp);
  await kvPut(env, `welcome:${chatId}`, enabled ? "1" : "0");
}

async function getLocks(env, chatId) {
  const raw = await kvGet(env, `locks:${chatId}`);
  const out = { ...DEFAULT_LOCKS };
  if (raw) {
    try { Object.assign(out, JSON.parse(raw)); } catch {}
  }
  return out;
}

async function setLock(env, chatId, key, state) {
  if (!(key in LOCK_LABELS)) return false;
  const locks = await getLocks(env, chatId);
  locks[key] = !!state;
  await kvPut(env, `locks:${chatId}`, JSON.stringify(locks));
  return locks[key];
}

async function getBadWords(env, chatId) {
  const raw = await kvGet(env, `badwords:${chatId}`);
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}

async function saveBadWords(env, chatId, words) {
  await kvPut(env, `badwords:${chatId}`, JSON.stringify(words));
}

function buildPanelKeyboard(chatId, locks, grp) {
  const rows = [];
  for (let i = 0; i < LOCK_KEYS.length; i += 2) {
    const row = [];
    for (const k of LOCK_KEYS.slice(i, i + 2)) {
      row.push({
        text: `${locks[k] ? "🔒" : "🔓"} ${LOCK_LABELS[k]}`,
        callback_data: `lock:${chatId}:${k}`
      });
    }
    rows.push(row);
  }
  const floodIcon = grp.anti_flood ? "🛡️ روشن" : "⚪ خاموش";
  const welIcon = grp.welcome_enabled ? "👋 روشن" : "⚪ خاموش";
  rows.push([
    { text: `ضداسپم: ${floodIcon}`, callback_data: `cfg:${chatId}:flood` },
    { text: `خوش‌آمد: ${welIcon}`, callback_data: `cfg:${chatId}:welcome` }
  ]);
  rows.push([
    { text: "🔒 قفل همه", callback_data: `bulk:${chatId}:all_on` },
    { text: "🔓 باز کردن همه", callback_data: `bulk:${chatId}:all_off` }
  ]);
  return { inline_keyboard: rows };
}

async function handleCallback(query, env) {
  if (!query || !query.data || !query.message) return;
  const chat = query.message.chat;
  const user = query.from_user;
  if (!chat || !user) return;
  const chatId = chat.id;
  let allowed = String(user.id) === String(env.ADMIN_ID || "").trim();
  if (!allowed) {
    const role = await chatRole(env, chatId, user.id);
    allowed = role === "creator" || role === "administrator";
  }
  if (!allowed) {
    await tg(env, "answerCallbackQuery", { callback_query_id: query.id, text: "فقط ادمین‌ها اجازه تغییر دارند.", show_alert: true });
    return;
  }
  const parts = String(query.data).split(":");
  if (parts.length !== 3) return;
  const [action, , target] = parts;
  if (action === "lock") {
    const locks = await getLocks(env, chatId);
    if (target in LOCK_LABELS) await setLock(env, chatId, target, !locks[target]);
  } else if (action === "cfg") {
    const grp = await getGroupSettings(env, chatId);
    if (target === "flood") {
      grp.anti_flood = grp.anti_flood ? 0 : 1;
      await saveGroupSettings(env, chatId, grp);
    } else if (target === "welcome") {
      await setWelcomeEnabled(env, chatId, !grp.welcome_enabled);
    } else return;
  } else if (action === "bulk") {
    const state = target === "all_on";
    for (const k of LOCK_KEYS) await setLock(env, chatId, k, state);
  } else return;
  const locks2 = await getLocks(env, chatId);
  const grp2 = await getGroupSettings(env, chatId);
  await tg(env, "editMessageReplyMarkup", {
    chat_id: chatId,
    message_id: query.message.message_id,
    reply_markup: buildPanelKeyboard(chatId, locks2, grp2)
  });
  await tg(env, "answerCallbackQuery", { callback_query_id: query.id, text: "به‌روزرسانی شد." });
}

async function handleUpdate(update, env, ctx) {
  if (update.callback_query) { await handleCallback(update.callback_query, env); return; }
  const msg = update.message || update.edited_message;
  if (!msg || !msg.chat) return;
  const chatId = msg.chat.id;
  const chatType = msg.chat.type;
  if (chatType === "private") { await handlePrivate(msg, env); return; }
  if (chatType !== "group" && chatType !== "supergroup") return;

  if (update.message && Array.isArray(msg.new_chat_members)) {
    const locks = await getLocks(env, chatId);
    const botId = Number(String(env.BOT_TOKEN || "").split(":")[0]);
    for (const member of msg.new_chat_members) {
      if (member.is_bot) {
        if (locks.bots && member.id !== botId) {
          await tg(env, "banChatMember", { chat_id: chatId, user_id: member.id });
        }
        continue;
      }
      if (await getWelcomeEnabled(env, chatId)) {
        const grp = await getGroupSettings(env, chatId);
        const text = String(grp.welcome_text || "").split("{name}").join(member.first_name || "کاربر");
        if (text) await tg(env, "sendMessage", { chat_id: chatId, text });
      }
    }
    return;
  }

  if (!update.message) return;
  const text = (msg.text || "").trim();
  const normalized = text.replace(/ي/g, "ی").replace(/ك/g, "ک");
  const faMap = { "اخطار": "warn", "بن": "ban", "اخراج": "kick", "خوش‌آمد": "welcome", "خوش آمد": "welcome" };
  const faMatch = normalized.match(/^(اخطار|بن|اخراج|خوش‌آمد|خوش آمد)(?:\s+([\s\S]+))?$/);
  const enMatch = text.match(/^\/(warn|kick|ban|unban|info|reload|welcome|panel|lock|unlock|addword|delword|setrules|rules|setwelcome|unwarn|mute|unmute|del)(@\w+)?(?:\s+([\s\S]+))?$/);
  if (!faMatch && !enMatch) {
    await guardMessage(msg, env, ctx);
    return;
  }
  const cmd = faMatch ? faMap[faMatch[1]] : enMatch[1];
  const arg = (faMatch ? (faMatch[2] || "") : (enMatch[3] || "")).trim();
  const isAnonymousAdmin = !!(msg.sender_chat && msg.sender_chat.id === chatId);
  const fromId = (msg.from && msg.from.id) || (isAnonymousAdmin ? chatId : null);
  if (!fromId) return;
  if (cmd !== "info" && cmd !== "rules" && !isAnonymousAdmin) {
    const senderRole = await chatRole(env, chatId, fromId);
    if (senderRole !== "creator" && senderRole !== "administrator") return;
  }

  if (cmd === "rules") {
    const grp = await getGroupSettings(env, chatId);
    await tg(env, "sendMessage", { chat_id: chatId, text: `📜 قوانین گروه:\n\n${grp.rules_text}` });
    return;
  }
  if (cmd === "panel") {
    const locks = await getLocks(env, chatId);
    const grp = await getGroupSettings(env, chatId);
    await tg(env, "sendMessage", {
      chat_id: chatId,
      text: "⚙️ <b>پنل مدیریت و قفل‌های گروه</b>\nبرای تغییر وضعیت هر قفل کلیک کن:",
      parse_mode: "HTML",
      reply_markup: buildPanelKeyboard(chatId, locks, grp)
    });
    return;
  }
  if (cmd === "lock" || cmd === "unlock") {
    const key = (arg.split(/\s+/)[0] || "").toLowerCase();
    if (!(key in LOCK_LABELS)) {
      await tg(env, "sendMessage", { chat_id: chatId, text: "قفل معتبر نیست. گزینه‌ها: " + LOCK_KEYS.join(", ") });
      return;
    }
    const state = cmd === "lock";
    await setLock(env, chatId, key, state);
    await tg(env, "sendMessage", {
      chat_id: chatId,
      text: state ? `🔒 قفل «${LOCK_LABELS[key]}» فعال شد.` : `🔓 قفل «${LOCK_LABELS[key]}» غیرفعال شد.`
    });
    return;
  }
  if (cmd === "addword" || cmd === "delword") {
    const word = arg.trim().toLowerCase();
    if (!word) return;
    const words = await getBadWords(env, chatId);
    if (cmd === "addword") {
      if (!words.includes(word)) words.push(word);
      await saveBadWords(env, chatId, words);
      await tg(env, "sendMessage", { chat_id: chatId, text: `✅ کلمه «${word}» به لیست ممنوعه اضافه شد.` });
    } else {
      await saveBadWords(env, chatId, words.filter((w) => w !== word));
      await tg(env, "sendMessage", { chat_id: chatId, text: `🗑 کلمه «${word}» از لیست ممنوعه حذف شد.` });
    }
    return;
  }
  if (cmd === "setrules") {
    if (!arg) return;
    const grp = await getGroupSettings(env, chatId);
    grp.rules_text = arg;
    await saveGroupSettings(env, chatId, grp);
    await tg(env, "sendMessage", { chat_id: chatId, text: "✅ قوانین گروه ذخیره شد." });
    return;
  }
  if (cmd === "setwelcome") {
    if (!arg) return;
    const grp = await getGroupSettings(env, chatId);
    grp.welcome_text = arg;
    await saveGroupSettings(env, chatId, grp);
    await tg(env, "sendMessage", { chat_id: chatId, text: "✅ متن خوش‌آمدگویی ذخیره شد." });
    return;
  }
  if (cmd === "reload") {
    await tg(env, "sendMessage", { chat_id: chatId, text: "لیست مدیران بروزرسانی شد" });
    return;
  }
  if (cmd === "welcome") {
    const val = arg.trim().toLowerCase();
    if (val === "on" || val === "روشن" || val === "1" || val === "فعال") {
      await setWelcomeEnabled(env, chatId, true);
      await tg(env, "sendMessage", { chat_id: chatId, text: "پیام خوش‌آمد روشن شد" });
    } else if (val === "off" || val === "خاموش" || val === "0" || val === "غیرفعال") {
      await setWelcomeEnabled(env, chatId, false);
      await tg(env, "sendMessage", { chat_id: chatId, text: "پیام خوش‌آمد خاموش شد" });
    } else {
      const on = await getWelcomeEnabled(env, chatId);
      await tg(env, "sendMessage", { chat_id: chatId, text: on ? "پیام خوش‌آمد روشن است" : "پیام خوش‌آمد خاموش است" });
    }
    return;
  }
  if (cmd === "del") {
    const reply = msg.reply_to_message;
    if (reply) {
      try { await tg(env, "deleteMessage", { chat_id: chatId, message_id: reply.message_id }); } catch {}
      try { await tg(env, "deleteMessage", { chat_id: chatId, message_id: msg.message_id }); } catch {}
    }
    return;
  }

  const targetId = (await resolveTargetId(env, msg, arg)) || (cmd === "info" ? fromId : null);
  if (!targetId) {
    if (cmd === "warn") {
      await tg(env, "sendMessage", { chat_id: chatId, text: "روی پیام کاربر ریپلای کن و /warn بزن." });
    }
    return;
  }
  if (cmd === "info") {
    const data = await tg(env, "getChatMember", { chat_id: chatId, user_id: targetId });
    const m = data && data.result;
    if (m && m.user) {
      const u = m.user;
      const lines = [
        `نام: ${u.first_name || ""} ${u.last_name || ""}`.trim(),
        `یوزرنیم: ${u.username ? "@" + u.username : "-"}`,
        `آیدی: ${u.id}`,
        `وضعیت: ${m.status}`
      ];
      await tg(env, "sendMessage", { chat_id: chatId, text: lines.join("\n") });
    }
    return;
  }
  if (cmd === "unban") {
    await tg(env, "unbanChatMember", { chat_id: chatId, user_id: targetId });
    return;
  }
  if (cmd === "unwarn") {
    await setWarn(env, chatId, targetId, 0);
    await tg(env, "sendMessage", { chat_id: chatId, text: "✅ اخطارهای کاربر صفر شد." });
    return;
  }
  if (cmd === "unmute") {
    const perms = {
      can_send_messages: true, can_send_audios: true, can_send_documents: true,
      can_send_photos: true, can_send_videos: true, can_send_video_notes: true,
      can_send_voice_notes: true, can_send_polls: true, can_send_other_messages: true,
      can_add_web_page_previews: true
    };
    await tg(env, "restrictChatMember", { chat_id: chatId, user_id: targetId, permissions: perms });
    const data = await tg(env, "getChatMember", { chat_id: chatId, user_id: targetId });
    const firstName = data && data.result && data.result.user ? data.result.user.first_name : "";
    await tg(env, "sendMessage", { chat_id: chatId, text: `🔊 محدودیت ${firstName} برداشته شد.` });
    return;
  }
  const targetRole = await chatRole(env, chatId, targetId);
  if (targetRole === "creator" || targetRole === "administrator") return;
  if (cmd === "kick") {
    await tg(env, "banChatMember", { chat_id: chatId, user_id: targetId });
    await tg(env, "unbanChatMember", { chat_id: chatId, user_id: targetId, only_if_banned: true });
    return;
  }
  if (cmd === "ban") {
    await tg(env, "banChatMember", { chat_id: chatId, user_id: targetId });
    return;
  }
  if (cmd === "mute") {
    let minutes = 60;
    let rest = arg;
    const parts = arg.split(/\s+/).filter(Boolean);
    if (parts.length && /^\d+$/.test(parts[0])) {
      minutes = Math.max(1, Number(parts[0]));
      rest = parts.slice(1).join(" ");
      const altId = await resolveTargetId(env, msg, rest);
      if (!altId) return;
      if (altId !== targetId) return;
    }
    await tg(env, "restrictChatMember", {
      chat_id: chatId, user_id: targetId,
      permissions: { can_send_messages: false },
      until_date: Math.floor(Date.now() / 1000) + minutes * 60
    });
    await tg(env, "sendMessage", { chat_id: chatId, text: "لال" });
    return;
  }
  // warn
  const grp = await getGroupSettings(env, chatId);
  const reply = msg.reply_to_message;
  if (reply && reply.from && reply.from.id === targetId) {
    await tg(env, "deleteMessage", { chat_id: chatId, message_id: reply.message_id });
  }
  const count = (await getWarn(env, chatId, targetId)) + 1;
  const limit = Number(grp.warn_limit) || 3;
  if (count >= limit) {
    await setWarn(env, chatId, targetId, 0);
    if (grp.warn_action === "ban") {
      await tg(env, "banChatMember", { chat_id: chatId, user_id: targetId });
      const data = await tg(env, "getChat", { chat_id: targetId });
      const firstName = data && data.result ? data.result.first_name || "" : "";
      await tg(env, "sendMessage", { chat_id: chatId, text: `⛔️ ${firstName} به دلیل رسیدن به ${limit} اخطار بن شد.` });
    } else if (grp.warn_action === "mute") {
      await tg(env, "restrictChatMember", {
        chat_id: chatId, user_id: targetId,
        permissions: { can_send_messages: false },
        until_date: Math.floor(Date.now() / 1000) + (Number(grp.mute_minutes) || 60) * 60
      });
      await tg(env, "sendMessage", { chat_id: chatId, text: "لال" });
    } else {
      await tg(env, "sendMessage", { chat_id: chatId, text: "گلب من سری بعد با تیپا پرت میشی بیرون" });
      await tg(env, "banChatMember", { chat_id: chatId, user_id: targetId });
      await tg(env, "unbanChatMember", { chat_id: chatId, user_id: targetId, only_if_banned: true });
    }
  } else {
    await setWarn(env, chatId, targetId, count);
    const outText = count === 1 ? "گلب من مراعات کن" : "گلب من سری بعد با تیپا پرت میشی بیرون";
    await tg(env, "sendMessage", { chat_id: chatId, text: outText });
  }
}

async function guardMessage(msg, env, ctx) {
  const chatId = msg.chat.id;
  const user = msg.from;
  if (!user) return;
  if (msg.sender_chat && msg.sender_chat.id === chatId) return;
  const grp = await getGroupSettings(env, chatId);
  const locks = await getLocks(env, chatId);
  const text = (msg.text || msg.caption || "").trim();

  let floodHit = false;
  if (grp.anti_flood) {
    const now = Date.now();
    const key = `${chatId}:${user.id}`;
    let dq = floodTracker.get(key) || [];
    dq.push(now);
    dq = dq.filter((ts) => now - ts <= FLOOD_WINDOW_MS);
    if (dq.length >= FLOOD_LIMIT) { floodHit = true; dq = []; }
    floodTracker.set(key, dq);
  }

  let reason = null;
  if (locks.forward && (msg.forward_origin || msg.forward_date)) reason = "فوروارد";
  else if (locks.video && (msg.video || msg.video_note)) reason = "ویدیو";
  else if (locks.voice && msg.voice) reason = "ویس";
  else if (locks.photo && msg.photo) reason = "عکس";
  else if (locks.sticker && (msg.sticker || msg.animation)) reason = "استیکر/گیف";
  else if (locks.long_text && text.length > 1200) reason = "متن طولانی";
  else if (locks.links && URL_REGEX.test(text)) reason = "لینک";
  else if (locks.username && MENTION_REGEX.test(text)) reason = "منشن/یوزرنیم";
  if (!reason && text) {
    const lower = text.toLowerCase();
    const badWords = await getBadWords(env, chatId);
    if (badWords.some((w) => lower.includes(w))) reason = "کلمه ممنوعه";
  }
  if (!floodHit && !reason) return;

  const role = await chatRole(env, chatId, user.id);
  if (role === "creator" || role === "administrator") return;

  try { await tg(env, "deleteMessage", { chat_id: chatId, message_id: msg.message_id }); } catch {}
  if (floodHit) {
    await tg(env, "restrictChatMember", {
      chat_id: chatId, user_id: user.id,
      permissions: { can_send_messages: false },
      until_date: Math.floor(Date.now() / 1000) + FLOOD_MUTE_MIN * 60
    });
    await tg(env, "sendMessage", { chat_id: chatId, text: "لال" });
    return;
  }
  const notice = await tg(env, "sendMessage", {
    chat_id: chatId,
    text: `🗑 پیام ${user.first_name || ""} به دلیل «${reason}» حذف شد.`
  });
  const nid = notice && notice.result && notice.result.message_id;
  if (nid) {
    const del = () => tg(env, "deleteMessage", { chat_id: chatId, message_id: nid });
    if (ctx && ctx.waitUntil) ctx.waitUntil(new Promise((r) => setTimeout(r, 6000)).then(del));
    else setTimeout(del, 6000);
  }
}

async function resolveTargetId(env, msg, arg) {
  const reply = msg.reply_to_message;
  if (reply && reply.from && !reply.from.is_bot) return reply.from.id;
  if (!arg) return null;
  if (/^-?\d+$/.test(arg)) return Number(arg);
  if (arg.startsWith("@")) {
    const data = await tg(env, "getChat", { chat_id: arg });
    return data && data.result ? data.result.id : null;
  }
  return null;
}

async function chatRole(env, chatId, userId) {
  const data = await tg(env, "getChatMember", { chat_id: chatId, user_id: userId });
  return data && data.result ? data.result.status : "";
}

async function handlePrivate(msg, env) {
  const adminId = (env.ADMIN_ID || "").trim();
  const chatId = msg.chat.id;
  const isAdmin = String(chatId) === adminId;
  if (!isAdmin && adminId) {
    const from = msg.from || {};
    const name = from.first_name || "کاربر";
    const tag = from.username ? `@${from.username}` : "بدون یوزرنیم";
    await tg(env, "sendMessage", { chat_id: Number(adminId), text: `📩 پیام جدید از ${name} (${tag}) | id: ${chatId}` });
    await tg(env, "copyMessage", { chat_id: Number(adminId), from_chat_id: chatId, message_id: msg.message_id });
  }
  if (isAdmin) {
    const reply = msg.reply_to_message;
    const dest =
      (reply && reply.forward_from && reply.forward_from.id) ||
      (reply && reply.forward_from_chat && reply.forward_from_chat.id);
    if (dest && String(dest) !== adminId) {
      await tg(env, "copyMessage", { chat_id: dest, from_chat_id: chatId, message_id: msg.message_id });
    } else if (!reply) {
      await tg(env, "sendMessage", {
        chat_id: chatId,
        text: "برای جواب دادن به کاربر، روی پیام فوروارد شده‌اش در همین چت ریپلای بزن."
      });
    }
    return;
  }
  const text = (msg.text || "").trim();
  let reply;
  if (text === "/start") reply = "سلام! خوش اومدی. پیام خودت رو بفرست تا بررسی بشه.";
  else if (text.toLowerCase() === "سلام" || text.toLowerCase() === "salam") reply = "سلام! در خدمتم.";
  else if (text) reply = "پیامت رسید و برای ادمین فرستاده شد.";
  else reply = "فایلت رسید و برای ادمین فرستاده شد.";
  await tg(env, "sendMessage", { chat_id: chatId, text: reply });
}

async function getWarn(env, chatId, userId) {
  const v = await kvGet(env, `warn:${chatId}:${userId}`);
  return v ? parseInt(v, 10) || 0 : 0;
}

async function setWarn(env, chatId, userId, count) {
  await kvPut(env, `warn:${chatId}:${userId}`, count <= 0 ? null : String(count));
}
