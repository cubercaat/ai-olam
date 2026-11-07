"use strict";
// Telegram bot: menu, Mini App payments for buildings, and the Stars shop.
const { CFG } = require("./config");
const { db, save, nextId } = require("./store");
const { tgSafe } = require("./tg");
const { isAdmin } = require("./hub");
const city = require("./city");
const { sendStars } = require("./provider");

const flow = new Map();   // userId -> {step, oid}
const som = n => n.toLocaleString("ru-RU").replace(/,/g, " ") + " so'm";
const USER_RE = /^@?([a-zA-Z][a-zA-Z0-9_]{3,31})$/;
const ACTIVE = ["recipient", "awaiting_receipt", "awaiting_admin", "processing", "manual", "failed"];
const STATUS = {
  recipient: "Qabul qiluvchi kutilmoqda", awaiting_receipt: "To'lov cheki kutilmoqda", awaiting_admin: "Admin tekshirmoqda",
  processing: "Yuborilmoqda", manual: "Admin yubormoqda", failed: "Admin tekshirmoqda", completed: "Yuborildi ✅",
  rejected: "Rad etildi ❌", cancelled: "Bekor qilindi",
};

const mainMenu = () => ({
  inline_keyboard: [
    ...(CFG.publicUrl ? [[{ text: "🏙 Shaharni ochish", web_app: { url: CFG.publicUrl + "/" } }]] : []),
    [{ text: "⭐ Stars sotib olish", callback_data: "shop" }],
    [{ text: "📦 Buyurtmalarim", callback_data: "orders" }],
  ],
});
const send = (chat_id, text, reply_markup) => tgSafe("sendMessage", { chat_id, text, parse_mode: "HTML", reply_markup, disable_web_page_preview: true });
const esc = s => String(s).replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
const activeOrder = uid => Object.values(db.starOrders).find(o => o.userId === uid && ACTIVE.includes(o.status));
const adminTargets = () => CFG.adminChatId ? [CFG.adminChatId] : CFG.adminIds;

/* ======================= Stars shop ======================= */
function packagesKeyboard() {
  return { inline_keyboard: [
    ...CFG.starsPackages.map(p => [{ text: `⭐ ${p.stars} — ${som(p.som)}`, callback_data: "pkg:" + p.stars }]),
    [{ text: "⬅️ Orqaga", callback_data: "menu" }],
  ] };
}
async function askRecipient(chatId, from, o) {
  const kb = [];
  if (from.username) kb.push([{ text: `👤 O'zimga (@${from.username})`, callback_data: "to:me:" + o.id }]);
  kb.push([{ text: "✖️ Bekor qilish", callback_data: "cancel:" + o.id }]);
  await send(chatId, `⭐ <b>${o.stars} Stars</b> — ${som(o.som)}\n\nStars kimga yuborilsin? Telegram username'ni yozing (masalan <code>@durov</code>)` + (from.username ? " yoki pastdagi tugmani bosing." : "."), { inline_keyboard: kb });
}
async function askPayment(chatId, o) {
  o.status = "awaiting_receipt"; save();
  flow.set(o.userId, { step: "receipt", oid: o.id });
  const card = CFG.payCard ? `\n💳 Karta: <code>${esc(CFG.payCard)}</code>${CFG.payCardHolder ? "\n👤 " + esc(CFG.payCardHolder) : ""}` : "\n(Admin karta raqamini hali kiritmagan)";
  await send(chatId,
    `🧾 Buyurtma <b>#${o.id}</b>\n⭐ ${o.stars} Stars → @${esc(o.recipient)}\n💰 To'lov: <b>${som(o.som)}</b>\n${card}\n\nKartaga aynan shu summani o'tkazing va <b>chekni rasm qilib</b> shu yerga yuboring. Admin tekshirgach Stars avtomatik yuboriladi.`,
    { inline_keyboard: [[{ text: "✖️ Bekor qilish", callback_data: "cancel:" + o.id }]] });
}
function adminCaption(o) {
  return `🧾 <b>Stars buyurtma #${o.id}</b>\n` +
    `👤 Mijoz: ${esc(o.userName)}${o.userUsername ? " (@" + esc(o.userUsername) + ")" : ""} · id <code>${o.userId}</code>\n` +
    `⭐ ${o.stars} Stars → @${esc(o.recipient)}\n💰 ${som(o.som)}\n` +
    `📌 Holat: <b>${STATUS[o.status] || o.status}</b>` + (o.error ? `\n⚠️ ${esc(o.error)}` : "");
}
function adminKeyboard(o) {
  if (o.status === "awaiting_admin") return { inline_keyboard: [[{ text: "✅ Tasdiqlash", callback_data: "adm:ok:" + o.id }, { text: "❌ Rad etish", callback_data: "adm:no:" + o.id }]] };
  if (o.status === "manual") return { inline_keyboard: [[{ text: "✅ Qo'lda yuborildi", callback_data: "adm:done:" + o.id }]] };
  if (o.status === "failed") return { inline_keyboard: [[{ text: "🔁 Qayta urinish", callback_data: "adm:retry:" + o.id }, { text: "✅ Qo'lda yuborildi", callback_data: "adm:done:" + o.id }], [{ text: "❌ Rad etish (pul qaytariladi)", callback_data: "adm:no:" + o.id }]] };
  return { inline_keyboard: [] };
}
async function refreshAdminMessages(o) {
  for (const m of o.adminMsgs || []) {
    await tgSafe("editMessageCaption", { chat_id: m.chat_id, message_id: m.message_id, caption: adminCaption(o), parse_mode: "HTML", reply_markup: adminKeyboard(o) });
  }
}
async function deliver(o) {
  o.status = "processing"; o.error = null; save(); await refreshAdminMessages(o);
  const r = await sendStars({ username: o.recipient, quantity: o.stars, orderId: o.id });
  if (r.manual) { o.status = "manual"; }
  else if (r.ok) { o.status = "completed"; o.ref = r.ref; o.doneAt = Date.now(); await send(o.chatId, `✅ <b>${o.stars} Stars</b> @${esc(o.recipient)} ga yuborildi! Rahmat 🙌`, mainMenu()); }
  else { o.status = "failed"; o.error = r.error; }
  save(); await refreshAdminMessages(o);
}

async function onCallback(q) {
  const uid = q.from.id, chatId = q.message ? q.message.chat.id : uid, data = q.data || "";
  const answer = (text, alert) => tgSafe("answerCallbackQuery", { callback_query_id: q.id, text, show_alert: !!alert });

  if (data === "menu") { await answer(); return send(chatId, "Asosiy menyu:", mainMenu()); }
  if (data === "shop") {
    await answer();
    if (!CFG.starsPackages.length) return send(chatId, "Hozircha Stars sotuvda yo'q.");
    return send(chatId, "⭐ <b>Telegram Stars do'koni</b>\nKerakli miqdorni tanlang:", packagesKeyboard());
  }
  if (data === "orders") {
    await answer();
    const mine = Object.values(db.starOrders).filter(o => o.userId === uid).sort((a, b) => b.createdAt - a.createdAt).slice(0, 5);
    if (!mine.length) return send(chatId, "Sizda hali buyurtma yo'q.", mainMenu());
    return send(chatId, "📦 <b>Oxirgi buyurtmalar</b>\n\n" + mine.map(o => `#${o.id} · ⭐ ${o.stars} → @${esc(o.recipient || "—")} · ${STATUS[o.status] || o.status}`).join("\n"), mainMenu());
  }
  if (data.startsWith("pkg:")) {
    const pkg = CFG.starsPackages.find(p => p.stars === +data.slice(4));
    if (!pkg) return answer("Paket topilmadi", true);
    const act = activeOrder(uid);
    if (act && act.status !== "recipient" && act.status !== "awaiting_receipt") return answer(`Sizda #${act.id} buyurtma tekshirilmoqda. Tugashini kuting.`, true);
    if (act) { act.status = "cancelled"; }
    const o = { id: nextId("s"), userId: uid, chatId, userName: q.from.first_name || "", userUsername: q.from.username || null, stars: pkg.stars, som: pkg.som, status: "recipient", createdAt: Date.now() };
    db.starOrders[o.id] = o; save();
    flow.set(uid, { step: "recipient", oid: o.id });
    await answer();
    return askRecipient(chatId, q.from, o);
  }
  if (data.startsWith("to:me:")) {
    const o = db.starOrders[data.slice(6)];
    if (!o || o.userId !== uid || o.status !== "recipient") return answer("Buyurtma eskirgan", true);
    if (!q.from.username) return answer("Sizda Telegram username yo'q. Sozlamalardan qo'ying yoki boshqa username yozing.", true);
    o.recipient = q.from.username; await answer();
    return askPayment(chatId, o);
  }
  if (data.startsWith("cancel:")) {
    const o = db.starOrders[data.slice(7)];
    if (!o || o.userId !== uid || !["recipient", "awaiting_receipt"].includes(o.status)) return answer("Bu buyurtmani bekor qilib bo'lmaydi", true);
    o.status = "cancelled"; save(); flow.delete(uid); await answer("Bekor qilindi");
    return send(chatId, "Buyurtma bekor qilindi.", mainMenu());
  }
  if (data.startsWith("adm:")) {
    if (!isAdmin(uid)) return answer("Faqat adminlar uchun", true);
    const [, action, oid] = data.split(":");
    const o = db.starOrders[oid];
    if (!o) return answer("Buyurtma topilmadi", true);
    o.handledBy = uid;
    if (action === "ok" && o.status === "awaiting_admin") { await answer("Yuborilmoqda…"); return deliver(o); }
    if (action === "retry" && o.status === "failed") { await answer("Qayta urinilmoqda…"); return deliver(o); }
    if (action === "done" && ["manual", "failed"].includes(o.status)) {
      o.status = "completed"; o.doneAt = Date.now(); save(); await answer("Belgilandi");
      await send(o.chatId, `✅ <b>${o.stars} Stars</b> @${esc(o.recipient)} ga yuborildi! Rahmat 🙌`, mainMenu());
      return refreshAdminMessages(o);
    }
    if (action === "no" && ["awaiting_admin", "failed"].includes(o.status)) {
      o.status = "rejected"; save(); await answer("Rad etildi");
      await send(o.chatId, `❌ #${o.id} buyurtma rad etildi. To'lov topilmadi yoki chek noto'g'ri. Savol bo'lsa adminga yozing.`, mainMenu());
      return refreshAdminMessages(o);
    }
    return answer("Bu holatda bu amal mumkin emas", true);
  }
  return answer();
}

async function onReceipt(m, o) {
  const photo = m.photo ? m.photo[m.photo.length - 1].file_id : null;
  const doc = !photo && m.document ? m.document.file_id : null;
  if (!photo && !doc) return send(m.chat.id, "Iltimos, to'lov chekini <b>rasm</b> qilib yuboring.");
  o.status = "awaiting_admin"; o.receipt = photo || doc; o.receiptAt = Date.now(); o.adminMsgs = [];
  save(); flow.delete(o.userId);
  await send(m.chat.id, `✅ Chek qabul qilindi. Buyurtma <b>#${o.id}</b> admin tomonidan tekshirilmoqda, odatda 5–15 daqiqa.`, mainMenu());
  for (const chat_id of adminTargets()) {
    const method = photo ? "sendPhoto" : "sendDocument";
    const res = await tgSafe(method, { chat_id, [photo ? "photo" : "document"]: o.receipt, caption: adminCaption(o), parse_mode: "HTML", reply_markup: adminKeyboard(o) });
    if (res) o.adminMsgs.push({ chat_id: res.chat.id, message_id: res.message_id });
  }
  save();
}

/* ======================= Admin commands ======================= */
async function onAdminCommand(m) {
  const [cmd, ...args] = m.text.trim().split(/\s+/);
  if (cmd === "/stats") {
    const day = Date.now() - 864e5;
    const done = Object.values(db.starOrders).filter(o => o.status === "completed");
    const today = done.filter(o => o.doneAt > day);
    const paidApp = Object.values(db.orders).filter(o => o.status === "paid");
    return send(m.chat.id,
      `📊 <b>Statistika</b>\n🏙 Binolar: ${db.buildings.length}\n👥 Foydalanuvchilar: ${Object.keys(db.users).length}\n` +
      `⭐ Mini App'dan tushgan Stars: ${paidApp.reduce((s, o) => s + o.stars, 0)}\n` +
      `🛒 Stars sotuvi (24 soat): ${today.length} ta · ${som(today.reduce((s, o) => s + o.som, 0))}\n` +
      `🛒 Stars sotuvi (jami): ${done.length} ta · ${som(done.reduce((s, o) => s + o.som, 0))}\n` +
      `⏳ Tekshiruvda: ${Object.values(db.starOrders).filter(o => ["awaiting_admin", "failed", "manual"].includes(o.status)).length}`);
  }
  if (cmd === "/mute" || cmd === "/unmute") {
    const id = +args[0], min = cmd === "/unmute" ? 0 : +(args[1] || 60);
    if (!id) return send(m.chat.id, "Ishlatish: <code>/mute USER_ID DAQIQA</code> yoki <code>/unmute USER_ID</code>");
    try { require("./voice").mute(m.from.id, id, min); return send(m.chat.id, min ? `🔇 ${id} ${min} daqiqaga ovozsiz qilindi.` : `🔊 ${id} ovozi qaytarildi.`); }
    catch (e) { return send(m.chat.id, "Bo'lmadi: " + e.code); }
  }
  if (cmd === "/ban" || cmd === "/unban") {
    const id = +args[0];
    if (!id) return send(m.chat.id, "Ishlatish: <code>/ban USER_ID sabab</code> yoki <code>/unban USER_ID</code>");
    try { city.setBan(m.from.id, id, cmd === "/ban", args.slice(1).join(" ")); return send(m.chat.id, cmd === "/ban" ? `⛔ ${id} ban qilindi, binolari buzildi.` : `✅ ${id} bandan chiqarildi.`); }
    catch (e) { return send(m.chat.id, "Bo'lmadi: " + e.code); }
  }
  if (cmd === "/admin") {
    return send(m.chat.id, "<b>Admin buyruqlari</b>\n/stats — statistika\n/mute ID DAQIQA — chatda ovozsiz qilish\n/unmute ID — ovozni qaytarish\n/ban ID sabab — binolarini buzib, chetlatish\n/unban ID — bandan chiqarish\n\nStars buyurtmalari cheklari shu chatga keladi.");
  }
  return false;
}

/* ======================= Mini App building payments ======================= */
async function onPreCheckout(q) {
  const kb = (db.balloonBookings || []).find(k => k.id === q.invoice_payload);
  if (kb) {
    const ok = kb.status === "pending" && kb.uid === q.from.id && kb.stars === q.total_amount;
    return tgSafe("answerPreCheckoutQuery", ok ? { pre_checkout_query_id: q.id, ok: true } : { pre_checkout_query_id: q.id, ok: false, error_message: "Bron eskirgan. Mini App'da qaytadan bosing." });
  }
  const o = db.orders[q.invoice_payload];
  let ok = !!o && o.status === "pending" && o.userId === q.from.id && o.stars === q.total_amount;
  if (ok) { try { city.plan(o.userId, o.body); } catch (_) { ok = false; } }
  await tgSafe("answerPreCheckoutQuery", ok ? { pre_checkout_query_id: q.id, ok: true }
    : { pre_checkout_query_id: q.id, ok: false, error_message: "Buyurtma eskirgan yoki nik band. Mini App'da qaytadan bosing." });
}
const hhmm = t => new Date(t).toLocaleString("ru-RU", { timeZone: process.env.TZ_NAME || "Asia/Tashkent", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
async function onPaid(m) {
  const sp = m.successful_payment;
  if ((db.balloonBookings || []).some(k => k.id === sp.invoice_payload)) {
    const k = city.confirmBalloon(sp.invoice_payload, sp.telegram_payment_charge_id);
    if (k) await send(m.chat.id, `🎈 To'lov qabul qilindi! "${esc(k.ad.text)}" reklamangiz ${k.balloon + 1}-havo sharida <b>${hhmm(k.start)}</b> dan <b>${hhmm(k.end)}</b> gacha shahar ustida uchadi.`, mainMenu());
    return;
  }
  const o = db.orders[sp.invoice_payload];
  if (!o || o.status !== "pending") return;
  o.status = "paid"; o.chargeId = sp.telegram_payment_charge_id; o.paidAt = Date.now();
  let text;
  try {
    const p = city.plan(o.userId, o.body);
    const b = city.apply(o.userId, p, true);
    o.buildingId = b.id;
    text = `✅ To'lov qabul qilindi! ${b.name ? esc(b.name) : "@" + b.nick} binosi ${b.floors} qavat bo'ldi.`;
  } catch (e) {
    o.status = "paid_unapplied"; o.error = e.code || e.message;
    text = "To'lov keldi, lekin binoni qurib bo'lmadi. Admin tez orada Stars'ni qaytaradi.";
    for (const chat_id of adminTargets()) send(chat_id, `⚠️ Mini App to'lovi qo'llanmadi. Order ${sp.invoice_payload}, user ${o.userId}, charge <code>${o.chargeId}</code>, sabab: ${esc(o.error)}. Qaytarish: refundStarPayment.`);
  }
  save();
  await send(m.chat.id, text, mainMenu());
}

/* ======================= entry ======================= */
async function onUpdate(u) {
  if (u.pre_checkout_query) return onPreCheckout(u.pre_checkout_query);
  if (u.callback_query) return onCallback(u.callback_query);
  const m = u.message;
  if (!m || !m.from) return;
  if (m.successful_payment) return onPaid(m);
  if (m.chat.type !== "private" && !(m.text && m.text.startsWith("/"))) return;
  const uid = m.from.id;
  if (m.text && m.text.startsWith("/start")) {
    flow.delete(uid);
    return send(m.chat.id, "🏙 <b>AI Olam</b>ga xush kelibsiz!\n\nInstagram nikingiz bilan shaharda uy, do'kon, kafe yoki ofis quring, qo'shnilar bilan chat va ovozli xonada gaplashing.\n\n⭐ Shu yerning o'zida Telegram Stars ham sotib olishingiz mumkin.", mainMenu());
  }
  if (m.text && m.text.startsWith("/") && isAdmin(uid)) { const r = await onAdminCommand(m); if (r !== false) return; }
  const f = flow.get(uid);
  const o = f && db.starOrders[f.oid];
  if (o && f.step === "recipient" && o.status === "recipient" && m.text) {
    const mm = m.text.trim().match(USER_RE);
    if (!mm) return send(m.chat.id, "Username noto'g'ri. Masalan: <code>@durov</code> (5–32 belgi, lotin harflari, raqam, _).");
    o.recipient = mm[1]; save();
    return askPayment(m.chat.id, o);
  }
  if (o && f.step === "receipt" && o.status === "awaiting_receipt") return onReceipt(m, o);
  if (m.chat.type === "private") return send(m.chat.id, "Menyudan tanlang:", mainMenu());
}

// Create a Stars invoice link for a Mini App building order.
async function createBuildingInvoice(uid, body, p) {
  const { tg } = require("./tg");
  const oid = nextId("o");
  db.orders[oid] = { userId: uid, body, stars: p.quote.stars, status: "pending", createdAt: Date.now() };
  save();
  const parts = [];
  if (p.quote.buildingFee) parts.push("yangi bino");
  if (p.quote.floorsCost) parts.push(`${p.data.floors} qavatgacha`);
  if (p.quote.yardFee) parts.push("hovli");
  const label = parts.join(" + ") || "bino";
  if (!CFG.token) return { oid, link: null };
  const link = await tg("createInvoiceLink", {
    title: (p.data.name || "@" + p.data.nick).slice(0, 32),
    description: `AI Olam: ${label}`.slice(0, 255),
    payload: oid, currency: "XTR",
    prices: [{ label, amount: p.quote.stars }],
  });
  return { oid, link };
}

async function createBalloonInvoice(k) {
  if (!CFG.token) return null;
  const { tg } = require("./tg");
  return tg("createInvoiceLink", {
    title: `${k.balloon + 1}-havo shari: ${k.hours} soat`,
    description: `"${k.ad.text}" reklamasi ${k.hours} soat davomida shahar ustida uchadi`.slice(0, 255),
    payload: k.id, currency: "XTR",
    prices: [{ label: `${k.hours} soat reklama`, amount: k.stars }],
  });
}

module.exports = { onUpdate, createBuildingInvoice, createBalloonInvoice, mainMenu };
