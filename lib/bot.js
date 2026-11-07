"use strict";
// Telegram bot: menu, Mini App payments for buildings, and the Stars shop.
const { CFG } = require("./config");
const { db, save, saveUser, nextId } = require("./store");
const { tgSafe } = require("./tg");
const { isAdmin } = require("./hub");
const city = require("./city");
const { sendStars, orderStatus, check: providerCheck, conf: providerConf } = require("./provider");

const flow = new Map();   // userId -> {step, oid}
const som = n => n.toLocaleString("ru-RU").replace(/,/g, " ") + " so'm";
const USER_RE = /^@?([a-zA-Z][a-zA-Z0-9_]{3,31})$/;
const ACTIVE = ["recipient", "choose_pay", "awaiting_receipt", "awaiting_admin", "processing", "manual", "failed"];
const STATUS = {
  recipient: "Qabul qiluvchi kutilmoqda", choose_pay: "To'lov usuli tanlanmoqda", awaiting_receipt: "To'lov cheki kutilmoqda", awaiting_admin: "Admin tekshirmoqda",
  processing: "Yuborilmoqda", sending: "Panel yubormoqda ⏳", manual: "Admin yubormoqda", failed: "Admin tekshirmoqda", completed: "Yuborildi ✅",
  rejected: "Rad etildi ❌", cancelled: "Bekor qilindi",
};

// Bottom keyboard (always visible under the message box)
const BTN = { city: "🌆 AI OLAM", shop: "⭐ STARS sotib olish", orders: "📦 Buyurtmalarim", balance: "💰 Balans", ref: "👥 Referal", support: "👨‍💻 ADMIN bilan aloqa", panel: "⚙️ Admin panel", cancel: "❌ Bekor qilish" };
// Button colours (Bot API "style"): primary = blue, success = green, danger = red
const mainMenu = uid => ({
  keyboard: [
    [CFG.publicUrl ? { text: BTN.city, style: "primary", web_app: { url: CFG.publicUrl + "/" } } : { text: BTN.city, style: "primary" }],
    [{ text: BTN.shop, style: "success" }, { text: BTN.balance, style: "success" }],
    [{ text: BTN.ref, style: "primary" }, { text: BTN.orders }],
    [{ text: BTN.support }],
    ...(uid && isAdmin(uid) ? [[{ text: BTN.panel, style: "danger" }]] : []),
  ],
  resize_keyboard: true, is_persistent: true,
});
const cancelKb = { keyboard: [[{ text: BTN.cancel, style: "danger" }]], resize_keyboard: true };
// Colour inline buttons by what they do, so every screen looks the same
function paint(markup) {
  if (!markup || !markup.inline_keyboard) return markup;
  for (const row of markup.inline_keyboard) for (const b of row) {
    if (b.style) continue;
    const t = b.text || "";
    if (/^(✅|➕|💰|⭐|🔁|📤)/.test(t)) b.style = "success";
    else if (/^(❌|✖️|🗑|🔌)/.test(t)) b.style = "danger";
    else if (/^(💳|🟦|🟩|🟨|🟥|⬜|🔵|🟢|👤|👥|🏙|🔗|🔑|📦|✏️|📊|⏳)/.test(t)) b.style = "primary";
  }
  return markup;
}
// Settings from the admin panel win over .env
const S = () => {
  const st = db.settings || {};
  return {
    payCard: st.payCard || CFG.payCard, payCardHolder: st.payCardHolder || CFG.payCardHolder,
    packages: Array.isArray(st.packages) && st.packages.length ? st.packages : CFG.starsPackages,
    cards: Array.isArray(st.cards) && st.cards.length ? st.cards
      : (CFG.payCard ? [{ id: "env", type: "Karta", number: CFG.payCard, holder: CFG.payCardHolder }] : []),
  };
};
const CARD_TYPES = ["Uzcard", "Humo", "Visa", "Mastercard", "UnionPay", "Click", "Payme", "Boshqa"];
const CARD_ICON = { Uzcard: "🟦", Humo: "🟩", Visa: "🟨", Mastercard: "🟥", UnionPay: "⬜", Click: "🔵", Payme: "🟢" };
const cardLabel = c => `${CARD_ICON[c.type] || "💳"} ${c.type} · ${String(c.number).replace(/\s+/g, "").replace(/^(\d{4})\d+(\d{4})$/, "$1 •••• $2")}`;
const cardText = c => `${CARD_ICON[c.type] || "💳"} <b>${esc(c.type)}</b>: <code>${esc(c.number)}</code>${c.holder ? "\n👤 " + esc(c.holder) : ""}`;
/* ---- balance (so'm), kept on the user record ---- */
const balanceOf = uid => (db.users[uid] && db.users[uid].balance) || 0;
function addBalance(uid, delta) {
  db.users[uid] = { ...(db.users[uid] || {}), balance: Math.max(0, balanceOf(uid) + delta) };
  saveUser(uid);
  return db.users[uid].balance;
}
const canConfigure = uid => (CFG.ownerId ? +uid === CFG.ownerId : isAdmin(uid));
const send = (chat_id, text, reply_markup) => tgSafe("sendMessage", { chat_id, text, parse_mode: "HTML", reply_markup: paint(reply_markup), disable_web_page_preview: true });
const esc = s => String(s).replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
const activeOrder = uid => Object.values(db.starOrders).find(o => o.userId === uid && ACTIVE.includes(o.status));
const adminTargets = () => CFG.adminChatId ? [CFG.adminChatId] : CFG.adminIds;

/* ======================= Stars shop ======================= */
function packagesKeyboard() {
  return { inline_keyboard: [
    ...S().packages.map(p => [{ text: `⭐ ${p.stars} — ${som(p.som)}`, callback_data: "pkg:" + p.stars }]),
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
  o.status = "choose_pay"; save(); flow.delete(o.userId);
  const bal = balanceOf(o.userId), rows = [];
  if (bal >= o.som) rows.push([{ text: `💰 Balansdan to'lash (${som(bal)} bor)`, callback_data: "pay:bal:" + o.id }]);
  for (const c of S().cards) rows.push([{ text: cardLabel(c), callback_data: "pay:card:" + o.id + ":" + c.id }]);
  rows.push([{ text: "✖️ Bekor qilish", callback_data: "cancel:" + o.id }]);
  const noWay = rows.length === 1;
  await send(chatId,
    `🧾 Buyurtma <b>#${o.id}</b>\n⭐ ${o.stars} Stars → @${esc(o.recipient)}\n💵 Narxi: <b>${som(o.som)}</b>\n💰 Balansingiz: ${som(bal)}\n\n` +
    (noWay ? "Hozircha to'lov kartasi qo'shilmagan. Admin bilan bog'laning." : "To'lov usulini tanlang:"),
    { inline_keyboard: rows });
}
async function showCardForOrder(chatId, o, c) {
  o.status = "awaiting_receipt"; o.card = { type: c.type, number: c.number }; save();
  flow.set(o.userId, { step: "receipt", oid: o.id });
  await send(chatId,
    `🧾 Buyurtma <b>#${o.id}</b> · ⭐ ${o.stars} Stars\n\n${cardText(c)}\n\n❗️ Kartaga <b>aynan ${som(o.som)}</b> o'tkazing, ko'p ham emas, kam ham emas.\nKeyin <b>chekni rasm qilib</b> shu yerga yuboring.`,
    { inline_keyboard: [[{ text: "✖️ Bekor qilish", callback_data: "cancel:" + o.id }]] });
}
function adminCaption(o) {
  return `🧾 <b>Stars buyurtma #${o.id}</b>\n` +
    `👤 Mijoz: ${esc(o.userName)}${o.userUsername ? " (@" + esc(o.userUsername) + ")" : ""} · id <code>${o.userId}</code>\n` +
    `⭐ ${o.stars} Stars → @${esc(o.recipient)}\n` + (o.paidFrom === "ref" ? "👥 Referal Stars'ni yechib olish\n" : `💰 ${som(o.som)} · ${o.paidFrom === "balance" ? "balansdan to'langan" : (o.card ? esc(o.card.type) + " kartaga" : "karta")}\n`) +
    `📌 Holat: <b>${STATUS[o.status] || o.status}</b>` + (o.ref ? `\n🧾 Panel buyurtmasi: #${esc(o.ref)}` : "") + (o.error ? `\n⚠️ ${esc(o.error)}` : "");
}
function adminKeyboard(o) {
  if (o.status === "awaiting_admin") return { inline_keyboard: [[{ text: "✅ Tasdiqlash", callback_data: "adm:ok:" + o.id }, { text: "❌ Rad etish", callback_data: "adm:no:" + o.id }]] };
  if (o.status === "manual") return { inline_keyboard: [[{ text: "✅ Qo'lda yuborildi", callback_data: "adm:done:" + o.id }], [{ text: "❌ Rad etish" + (o.paidFrom === "balance" || o.paidFrom === "ref" ? " (balansga qaytadi)" : ""), callback_data: "adm:no:" + o.id }]] };
  if (o.status === "failed") return { inline_keyboard: [[{ text: "🔁 Qayta urinish", callback_data: "adm:retry:" + o.id }, { text: "✅ Qo'lda yuborildi", callback_data: "adm:done:" + o.id }], [{ text: "❌ Rad etish (pul qaytariladi)", callback_data: "adm:no:" + o.id }]] };
  return { inline_keyboard: [] };
}
async function refreshAdminMessages(o) {
  for (const m of o.adminMsgs || []) {
    if (o.receipt) await tgSafe("editMessageCaption", { chat_id: m.chat_id, message_id: m.message_id, caption: adminCaption(o), parse_mode: "HTML", reply_markup: paint(adminKeyboard(o)) });
    else await tgSafe("editMessageText", { chat_id: m.chat_id, message_id: m.message_id, text: adminCaption(o), parse_mode: "HTML", reply_markup: paint(adminKeyboard(o)) });
  }
}
// balance-paid orders: tell admins (no receipt to check) and start delivery
async function payFromBalance(chatId, o) {
  if (balanceOf(o.userId) < o.som) return send(chatId, "Balansingizda mablag' yetarli emas.");
  addBalance(o.userId, -o.som); o.paidFrom = "balance"; o.adminMsgs = []; flow.delete(o.userId);
  await send(chatId, `✅ ${som(o.som)} balansdan yechildi. Qoldiq: ${som(balanceOf(o.userId))}.\nStars yuborilmoqda…`, mainMenu(chatId));
  o.status = "processing"; save();
  for (const chat_id of adminTargets()) { const r = await send(chat_id, adminCaption(o), adminKeyboard(o)); if (r) o.adminMsgs.push({ chat_id: r.chat.id, message_id: r.message_id }); }
  return deliver(o);
}
// money back to balance when a balance-paid order is rejected
function refundIfBalance(o) {
  if (o.paidFrom === "balance" && !o.refunded) { o.refunded = true; addBalance(o.userId, o.som); return true; }
  if (o.paidFrom === "ref" && !o.refunded) { o.refunded = true; city.addStars(o.userId, o.stars); return true; }
  return false;
}
async function deliver(o) {
  o.status = "processing"; o.error = null; save(); await refreshAdminMessages(o);
  const r = await sendStars({ username: o.recipient, quantity: o.stars, orderId: o.id });
  if (r.manual) { o.status = "manual"; }
  else if (r.ok && r.pending) {      // SMM panel accepted the order; it is delivered within minutes, we check it below
    o.status = "sending"; o.ref = r.ref; o.sentAt = Date.now();
    await send(o.chatId, `⏳ <b>${o.stars} Stars</b> @${esc(o.recipient)} ga yuborilmoqda. Odatda 5–15 daqiqa ichida tushadi.`, mainMenu(o.chatId));
  }
  else if (r.ok) { o.status = "completed"; o.ref = r.ref; o.doneAt = Date.now(); await send(o.chatId, `✅ <b>${o.stars} Stars</b> @${esc(o.recipient)} ga yuborildi! Rahmat 🙌`, mainMenu(o.chatId)); }
  else { o.status = "failed"; o.error = r.error; }
  save(); await refreshAdminMessages(o);
}

// Follow SMM panel orders until they are completed or cancelled
async function pollPanel() {
  for (const o of Object.values(db.starOrders)) {
    if (o.status !== "sending" || !o.ref) continue;
    const st = await orderStatus(o.ref).catch(() => null);
    if (!st) continue;
    const s = String(st.status).toLowerCase();
    if (s === "completed") {
      o.status = "completed"; o.doneAt = Date.now(); save(); await refreshAdminMessages(o);
      await send(o.chatId, `✅ <b>${o.stars} Stars</b> @${esc(o.recipient)} ga yetib bordi! Rahmat 🙌`, mainMenu(o.chatId));
    } else if (s === "canceled" || s === "cancelled" || s === "partial" || s === "refunded") {
      o.status = "failed"; o.error = `Panel: ${st.status}` + (st.remains ? ` (yetkazilmadi: ${st.remains})` : ""); save(); await refreshAdminMessages(o);
    }
  }
}
setInterval(() => pollPanel().catch(e => console.error("panel:", e.message)), 120000).unref();

async function onCallback(q) {
  const uid = q.from.id, chatId = q.message ? q.message.chat.id : uid, data = q.data || "";
  const answer = (text, alert) => q.id ? tgSafe("answerCallbackQuery", { callback_query_id: q.id, text, show_alert: !!alert }) : (alert && text ? send(chatId, text) : null);
  if (data.startsWith("ap:")) return onPanel(q, chatId, data.slice(3), answer);

  if (data === "menu") { await answer(); return send(chatId, "Asosiy menyu:", mainMenu(chatId)); }
  if (data === "shop") {
    await answer();
    if (!S().packages.length) return send(chatId, "Hozircha Stars sotuvda yo'q.");
    return send(chatId, "⭐ <b>Telegram Stars do'koni</b>\nKerakli miqdorni tanlang:", packagesKeyboard());
  }
  if (data === "orders") {
    await answer();
    const mine = Object.values(db.starOrders).filter(o => o.userId === uid).sort((a, b) => b.createdAt - a.createdAt).slice(0, 5);
    if (!mine.length) return send(chatId, `Sizda hali buyurtma yo'q.\n💰 Balans: ${som(balanceOf(uid))}`, mainMenu(chatId));
    return send(chatId, "📦 <b>Oxirgi buyurtmalar</b>\n\n" + mine.map(o => `#${o.id} · ⭐ ${o.stars} → @${esc(o.recipient || "—")} · ${STATUS[o.status] || o.status}`).join("\n"), mainMenu(chatId));
  }
  if (data.startsWith("pkg:")) {
    const pkg = S().packages.find(p => p.stars === +data.slice(4));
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
  if (data.startsWith("pay:")) {
    const [, how, oid, cid] = data.split(":");
    const o = db.starOrders[oid];
    if (!o || o.userId !== uid || o.status !== "choose_pay") return answer("Buyurtma eskirgan", true);
    await answer();
    if (how === "bal") return payFromBalance(chatId, o);
    const c = S().cards.find(x => x.id === cid);
    if (!c) return answer("Karta topilmadi", true);
    return showCardForOrder(chatId, o, c);
  }
  if (data === "ref:out") return refWithdraw(q, chatId, answer);
  if (data.startsWith("tu:") || data.startsWith("tua:")) return onTopupCallback(q, chatId, data, answer);
  if (data.startsWith("cancel:")) {
    const o = db.starOrders[data.slice(7)];
    if (!o || o.userId !== uid || !["recipient", "choose_pay", "awaiting_receipt"].includes(o.status)) return answer("Bu buyurtmani bekor qilib bo'lmaydi", true);
    o.status = "cancelled"; save(); flow.delete(uid); await answer("Bekor qilindi");
    return send(chatId, "Buyurtma bekor qilindi.", mainMenu(chatId));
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
      await send(o.chatId, `✅ <b>${o.stars} Stars</b> @${esc(o.recipient)} ga yuborildi! Rahmat 🙌`, mainMenu(o.chatId));
      return refreshAdminMessages(o);
    }
    if (action === "no" && ["awaiting_admin", "failed", "manual"].includes(o.status)) {
      o.status = "rejected"; const back = refundIfBalance(o); save(); await answer("Rad etildi");
      await send(o.chatId, back ? `❌ #${o.id} buyurtma bajarilmadi, ${o.paidFrom === "ref" ? o.stars + " ⭐ referal balansingizga" : som(o.som) + " balansingizga"} qaytarildi.` : `❌ #${o.id} buyurtma rad etildi. To'lov topilmadi yoki chek noto'g'ri. Savol bo'lsa adminga yozing.`, mainMenu(o.chatId));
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
  await send(m.chat.id, `✅ Chek qabul qilindi. Buyurtma <b>#${o.id}</b> admin tomonidan tekshirilmoqda, odatda 5–15 daqiqa.`, mainMenu(m.chat.id));
  for (const chat_id of adminTargets()) {
    const method = photo ? "sendPhoto" : "sendDocument";
    const res = await tgSafe(method, { chat_id, [photo ? "photo" : "document"]: o.receipt, caption: adminCaption(o), parse_mode: "HTML", reply_markup: paint(adminKeyboard(o)) });
    if (res) o.adminMsgs.push({ chat_id: res.chat.id, message_id: res.message_id });
  }
  save();
}

/* ======================= Balance top-up ======================= */
const TOPUP_MIN = +(process.env.TOPUP_MIN || 5000);
if (!db.topups) db.topups = {};
const TU_STATUS = { choose_card: "Karta tanlanmoqda", awaiting_receipt: "Chek kutilmoqda", awaiting_admin: "Admin tekshirmoqda", approved: "Tasdiqlandi ✅", rejected: "Rad etildi ❌", cancelled: "Bekor qilindi" };
async function showBalance(chatId, uid) {
  const last = Object.values(db.topups).filter(t => t.userId === uid).sort((a, b) => b.createdAt - a.createdAt).slice(0, 3);
  return send(chatId, `💰 <b>Balansingiz: ${som(balanceOf(uid))}</b>\n\nBalansni to'ldirib, Stars'ni bir zumda, chek yubormasdan sotib olasiz.` +
    (last.length ? "\n\nOxirgi to'ldirishlar:\n" + last.map(t => `• ${som(t.credited || t.amount)} · ${TU_STATUS[t.status] || t.status}`).join("\n") : ""),
    { inline_keyboard: [[{ text: "➕ Balansni to'ldirish", callback_data: "tu:new" }]] });
}
const tuCaption = t => `💰 <b>Balans to'ldirish #${t.id}</b>\n👤 ${esc(t.userName)}${t.userUsername ? " (@" + esc(t.userUsername) + ")" : ""} · id <code>${t.userId}</code>\n` +
  `💵 Summa: <b>${som(t.amount)}</b>${t.card ? " · " + esc(t.card.type) + " kartaga" : ""}\n📌 Holat: <b>${TU_STATUS[t.status] || t.status}</b>` + (t.credited && t.credited !== t.amount ? `\n✏️ Hisoblangan: ${som(t.credited)}` : "");
const tuKb = t => t.status === "awaiting_admin" ? { inline_keyboard: [[{ text: `✅ ${som(t.amount)} tasdiqlash`, callback_data: "tua:ok:" + t.id }], [{ text: "✏️ Boshqa summa", callback_data: "tua:edit:" + t.id }, { text: "❌ Rad etish", callback_data: "tua:no:" + t.id }]] } : { inline_keyboard: [] };
async function tuRefresh(t) { for (const m of t.adminMsgs || []) await tgSafe(t.receiptIsPhoto === false ? "editMessageText" : "editMessageCaption", { chat_id: m.chat_id, message_id: m.message_id, [t.receiptIsPhoto === false ? "text" : "caption"]: tuCaption(t), parse_mode: "HTML", reply_markup: paint(tuKb(t)) }); }
async function approveTopup(t, amount, adminId) {
  t.status = "approved"; t.credited = amount; t.handledBy = adminId; t.doneAt = Date.now();
  const bal = addBalance(t.userId, amount); save();
  await send(t.chatId, `✅ Balansingiz <b>${som(amount)}</b> ga to'ldirildi!\n💰 Balans: ${som(bal)}`, mainMenu(t.chatId));
  return tuRefresh(t);
}
async function onTopupCallback(q, chatId, data, answer) {
  const uid = q.from.id, [kind, action, id, cid] = data.split(":");
  if (kind === "tu") {
    if (action === "new") { flow.set(uid, { step: "topup_amount" }); await answer(); return send(chatId, `💵 Qancha summaga to'ldirasiz? Faqat raqam yozing (kamida ${som(TOPUP_MIN)}).\nMasalan: <code>50000</code>`, cancelKb); }
    const t = db.topups[id];
    if (!t || t.userId !== uid) return answer("Topilmadi", true);
    if (action === "card" && t.status === "choose_card") {
      const c = S().cards.find(x => x.id === cid); if (!c) return answer("Karta topilmadi", true);
      t.card = { type: c.type, number: c.number }; t.status = "awaiting_receipt"; save();
      flow.set(uid, { step: "topup_receipt", tid: t.id }); await answer();
      return send(chatId, `💳 Balans to'ldirish <b>#${t.id}</b>\n\n${cardText(c)}\n\n❗️ Kartaga <b>aynan ${som(t.amount)}</b> o'tkazing va <b>chekni rasm qilib</b> shu yerga yuboring.`, cancelKb);
    }
    return answer();
  }
  // tua: admin decisions
  if (!isAdmin(uid)) return answer("Faqat adminlar uchun", true);
  const t = db.topups[id];
  if (!t || t.status !== "awaiting_admin") return answer("Bu so'rov allaqachon ko'rilgan", true);
  if (action === "ok") { await answer("Tasdiqlandi"); return approveTopup(t, t.amount, uid); }
  if (action === "edit") { flow.set(uid, { step: "tu_edit", tid: t.id }); await answer(); return send(chatId, `✏️ #${t.id} uchun chekda ko'ringan haqiqiy summani yozing (so'm):`); }
  if (action === "no") {
    t.status = "rejected"; t.handledBy = uid; save(); await answer("Rad etildi");
    await send(t.chatId, `❌ Balans to'ldirish #${t.id} rad etildi: to'lov topilmadi yoki chek noto'g'ri. Savol bo'lsa "👨‍💻 ADMIN bilan aloqa" ga yozing.`, mainMenu(t.chatId));
    return tuRefresh(t);
  }
  return answer();
}
async function onTopupText(m, f) {
  const uid = m.from.id;
  if (f.step === "topup_amount") {
    const n = Math.round(+String(m.text || "").replace(/[\s,.']/g, ""));
    if (!(n >= TOPUP_MIN) || n > 50000000) return send(m.chat.id, `Summani raqam bilan yozing, kamida ${som(TOPUP_MIN)}.`, cancelKb);
    const cards = S().cards;
    if (!cards.length) { flow.delete(uid); return send(m.chat.id, "Hozircha to'lov kartasi qo'shilmagan. Admin bilan bog'laning.", mainMenu(uid)); }
    const t = { id: nextId("t"), userId: uid, chatId: m.chat.id, userName: m.from.first_name || "", userUsername: m.from.username || null, amount: n, status: "choose_card", createdAt: Date.now() };
    db.topups[t.id] = t; save(); flow.delete(uid);
    await send(m.chat.id, `💵 ${som(n)}`, mainMenu(uid));
    return send(m.chat.id, "Qaysi kartaga to'laysiz? O'zingizga qulayini tanlang:", { inline_keyboard: cards.map(c => [{ text: cardLabel(c), callback_data: "tu:card:" + t.id + ":" + c.id }]) });
  }
  if (f.step === "topup_receipt") {
    const t = db.topups[f.tid]; if (!t || t.status !== "awaiting_receipt") { flow.delete(uid); return; }
    const photo = m.photo ? m.photo[m.photo.length - 1].file_id : null, doc = !photo && m.document ? m.document.file_id : null;
    if (!photo && !doc) return send(m.chat.id, "Iltimos, to'lov chekini <b>rasm</b> qilib yuboring.", cancelKb);
    t.status = "awaiting_admin"; t.receipt = photo || doc; t.adminMsgs = []; flow.delete(uid); save();
    await send(m.chat.id, `✅ Chek qabul qilindi. Admin tekshirgach balansingizga ${som(t.amount)} tushadi (odatda 5–15 daqiqa).`, mainMenu(uid));
    for (const chat_id of adminTargets()) {
      const r = await tgSafe(photo ? "sendPhoto" : "sendDocument", { chat_id, [photo ? "photo" : "document"]: t.receipt, caption: tuCaption(t), parse_mode: "HTML", reply_markup: paint(tuKb(t)) });
      if (r) t.adminMsgs.push({ chat_id: r.chat.id, message_id: r.message_id });
    }
    return save();
  }
  if (f.step === "tu_edit" && isAdmin(uid)) {
    const t = db.topups[f.tid]; flow.delete(uid);
    const n = Math.round(+String(m.text || "").replace(/[\s,.']/g, ""));
    if (!t || t.status !== "awaiting_admin") return send(m.chat.id, "Bu so'rov allaqachon ko'rilgan.");
    if (!(n > 0)) return send(m.chat.id, "Summa noto'g'ri, qaytadan ✏️ ni bosing.");
    await approveTopup(t, n, uid);
    return send(m.chat.id, `✅ #${t.id}: ${som(n)} balansga qo'shildi.`);
  }
}

/* ======================= Referrals ======================= */
// A friend counts only when he is new to the bot, opens the Mini App and builds his first house there
// (Telegram signs the Mini App login, so bots and fake accounts that only press /start earn nothing).
let botUsername = process.env.BOT_USERNAME || "";
async function init() {
  if (!CFG.token || botUsername) return;
  const me = await tgSafe("getMe", {});
  if (me && me.username) botUsername = me.username;
}
const refLink = uid => (botUsername ? `https://t.me/${botUsername}?start=ref_${uid}` : null);
function onStartRef(m, payload) {
  const uid = m.from.id, u = db.users[uid];
  const isNew = !u || (!u.started && !u.refBy && !db.buildings.some(b => b.ownerId === uid));
  const mm = /^ref_(\d{3,15})$/.exec(payload || "");
  const ref = mm ? +mm[1] : 0;
  db.users[uid] = { ...(u || {}), started: (u && u.started) || Date.now(), name: m.from.first_name || (u && u.name) || "", username: m.from.username || (u && u.username) || null };
  if (isNew && ref && ref !== uid && !m.from.is_bot && db.users[ref] && !city.isBanned(ref)) {
    db.users[uid].refBy = ref;
    const r = db.users[ref]; r.refJoined = (r.refJoined || 0) + 1; saveUser(ref);
  }
  saveUser(uid);
  return !!db.users[uid].refBy && isNew;
}
async function showRef(chatId, uid) {
  const u = db.users[uid] || {}, link = refLink(uid), n = city.refReward(), min = CFG.refMinWithdraw;
  const stars = city.starsOf(uid);
  const rows = [];
  if (link) rows.push([{ text: "📤 Do'stlarga yuborish", url: "https://t.me/share/url?url=" + encodeURIComponent(link) + "&text=" + encodeURIComponent("AI Olam shahrida o'zingizga bepul uy quring! 🏙") }]);
  rows.push([{ text: stars >= min ? `⭐ ${stars} Stars'ni yechib olish` : `⭐ Yechib olish (${min} ⭐ dan)`, callback_data: "ref:out" }]);
  return send(chatId,
    `👥 <b>Referal dasturi</b>\n\nDo'stingiz havolangiz orqali botga kirib, <b>AI OLAM'ni ochib uy qursa</b> sizga <b>${n} ⭐</b> beriladi.\n` +
    `Faqat bosib ketganlar hisoblanmaydi, shuning uchun bot va soxta akkauntlar ishlamaydi.\n\n` +
    `🔗 Havolangiz:\n${link ? "<code>" + esc(link) + "</code>" : "— (bot ulanmagan)"}\n\n` +
    `👣 Kirganlar: ${u.refJoined || 0}\n🏠 Uy qurganlar: <b>${u.refCount || 0}</b>\n⭐ Referal balans: <b>${stars} Stars</b>\n\n` +
    `Stars'ni AI OLAM'da qavat, hovli va havo shari uchun ishlatasiz yoki ${min} ⭐ dan boshlab Telegram'ingizga yechib olasiz.`,
    { inline_keyboard: rows });
}
async function refWithdraw(q, chatId, answer) {
  const uid = q.from.id, stars = city.starsOf(uid), min = CFG.refMinWithdraw;
  if (stars < min) return answer(`Yechib olish uchun kamida ${min} ⭐ kerak. Hozir: ${stars} ⭐`, true);
  if (!q.from.username) return answer("Stars yuborish uchun Telegram username kerak. Sozlamalardan qo'ying.", true);
  if (activeOrder(uid)) return answer("Sizda tugallanmagan buyurtma bor. Avval u tugasin.", true);
  city.addStars(uid, -stars);
  const o = { id: nextId("s"), userId: uid, chatId, userName: q.from.first_name || "", userUsername: q.from.username, recipient: q.from.username, stars, som: 0, paidFrom: "ref", status: "processing", createdAt: Date.now(), adminMsgs: [] };
  db.starOrders[o.id] = o; save();
  await answer("So'rov yuborildi");
  await send(chatId, `✅ ${stars} ⭐ yechib olish so'rovi qabul qilindi. Tez orada @${esc(o.recipient)} ga yuboriladi.`, mainMenu(uid));
  for (const chat_id of adminTargets()) { const r = await send(chat_id, adminCaption(o), adminKeyboard(o)); if (r) o.adminMsgs.push({ chat_id: r.chat.id, message_id: r.message_id }); }
  return deliver(o);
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
      `👥 Referal: ${Object.values(db.users).filter(u => u.refBy).length} kirgan · ${Object.values(db.users).filter(u => u.refPaid).length} uy qurgan · ${Object.values(db.users).reduce((s, u) => s + (u.refEarned || 0), 0)} ⭐ berilgan\n` +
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
  if (cmd === "/balance") {
    const id = +args[0], delta = Math.round(+String(args[1] || "").replace(/[\s,]/g, ""));
    if (!id || !delta) return send(m.chat.id, "Ishlatish: <code>/balance USER_ID +50000</code> yoki <code>/balance USER_ID -20000</code>");
    const bal = addBalance(id, delta); save();
    send(id, `💰 Admin balansingizni o'zgartirdi: ${delta > 0 ? "+" : ""}${som(delta)}. Balans: ${som(bal)}`);
    return send(m.chat.id, `✅ ${id} balansi: ${som(bal)}`);
  }
  if (cmd === "/admin") {
    await showPanel(m.chat.id, m.from.id);
    return send(m.chat.id, "<b>Admin buyruqlari</b>\n/stats — statistika\n/mute ID DAQIQA — chatda ovozsiz qilish\n/unmute ID — ovozni qaytarish\n/ban ID sabab — binolarini buzib, chetlatish\n/balance ID +SUMMA — balansni qo'lda o'zgartirish\n/unban ID — bandan chiqarish\n\nStars buyurtmalari cheklari shu chatga keladi.");
  }
  return false;
}

/* ======================= Admin panel (bottom button "⚙️ Admin panel") ======================= */
const mask = v => (v ? "•••• " + String(v).slice(-4) : "—");
function panelText() {
  const pc = providerConf(), st = S();
  const pending = Object.values(db.starOrders).filter(o => ["awaiting_admin", "failed", "manual"].includes(o.status)).length;
  return `⚙️ <b>Admin panel</b>\n\n` +
    `🔌 Stars API: ${pc.mode === "smm" ? "✅ SMM panel" : pc.mode === "http" ? "✅ ulangan" : "❌ ulanmagan (qo'lda yuboriladi)"}\n` +
    `   URL: ${pc.url ? esc(pc.url) : "—"}\n   Kalit: ${mask(pc.key)}\n` +
    (pc.smm ? `   Xizmat ID: ${pc.service ? "<b>" + esc(pc.service) + "</b>" : "❗️ kiritilmagan"} · Link: <code>${esc(pc.linkFmt)}</code>\n` : "") +
    `💳 Kartalar: ${st.cards.length ? st.cards.map(c => esc(c.type)).join(", ") : "—"}\n` +
    `💰 Balans to'ldirish so'rovlari: ${Object.values(db.topups || {}).filter(t => t.status === "awaiting_admin").length}\n` +
    `📦 Paketlar: ${st.packages.map(p => p.stars + "⭐=" + som(p.som)).join(", ") || "—"}\n` +
    `👥 Referal: har bir do'st uchun <b>${city.refReward()} ⭐</b> (yechish ${CFG.refMinWithdraw} ⭐ dan)\n` +
    `⏳ Tekshiruvdagi buyurtmalar: ${pending}`;
}
function panelKb(uid) {
  const rows = [[{ text: "📊 Statistika", callback_data: "ap:stats" }, { text: "⏳ Buyurtmalar", callback_data: "ap:pending" }]];
  if (canConfigure(uid)) {
    rows.push([{ text: "🔗 API manzili (URL)", callback_data: "ap:set:url" }, { text: "🔑 API kaliti", callback_data: "ap:set:key" }]);
    rows.push([{ text: "🆔 Stars xizmati ID", callback_data: "ap:set:svc" }, { text: "🔗 Link formati", callback_data: "ap:set:link" }]);
    rows.push([{ text: "🧪 API'ni tekshirish", callback_data: "ap:test" }]);
    rows.push([{ text: "💳 Kartalar", callback_data: "ap:cards" }, { text: "📦 Paketlar va narx", callback_data: "ap:set:pkgs" }]);
    rows.push([{ text: "👥 Referal narxi", callback_data: "ap:set:ref" }, { text: "🔌 API'ni uzish", callback_data: "ap:clear:api" }]);
  }
  return { inline_keyboard: rows };
}
const showPanel = (chatId, uid) => send(chatId, panelText(), panelKb(uid));
const PROMPTS = {
  svc: "🆔 SMM paneldagi <b>Telegram Stars</b> xizmatining ID raqamini yozing.\nSaytda <b>Servislar</b> bo'limida \"Account Stars\" qatoridagi raqam (smmupper.com da hozir <code>706</code>).",
  link: "🔗 Panelga qabul qiluvchi qanday yuborilsin? <code>{username}</code> o'rniga username qo'yiladi.\n\nVariantlar:\n<code>@{username}</code>\n<code>https://t.me/{username}</code>\n<code>{username}</code>\n\nPanelda xizmat tavsifida nima so'ralganini qarang.",
  url: "🔗 Stars sotuvchi saytning <b>API manzilini</b> yuboring (masalan <code>https://site.uz/api/v1/stars/send</code>).\nU sayt hujjatida \"endpoint\" yoki \"API URL\" deb yozilgan bo'ladi.",
  key: "🔑 Saytdan olgan <b>API kalitingizni</b> yuboring. Xavfsizlik uchun xabaringizni saqlagach darrov o'chirib tashlayman.",
  card: "💳 Karta raqami va egasining ismini yuboring:\n<code>8600 1234 5678 9012 | ZAFAR M.</code>",
  ref: "👥 Har bir referal (do'sti uy qursa) uchun necha ⭐ berilsin? Faqat raqam yozing, masalan <code>2</code>. 0 = referal o'chiq.",
  pkgs: "📦 Paketlarni <b>stars:so'm</b> ko'rinishida vergul bilan yuboring:\n<code>50:12000, 100:23000, 250:56000, 500:110000, 1000:215000</code>",
};
async function onPanel(q, chatId, action, answer) {
  const uid = q.from.id;
  if (!isAdmin(uid)) return answer("Faqat adminlar uchun", true);
  if (action === "stats") { await answer(); return onAdminCommand({ chat: { id: chatId }, from: q.from, text: "/stats" }); }
  if (action === "pending") {
    await answer();
    const list = Object.values(db.starOrders).filter(o => ["awaiting_admin", "failed", "manual"].includes(o.status)).slice(-10);
    if (!list.length) return send(chatId, "Tekshiruvda buyurtma yo'q ✅");
    for (const o of list) {
      if (o.receipt) await tgSafe("sendPhoto", { chat_id: chatId, photo: o.receipt, caption: adminCaption(o), parse_mode: "HTML", reply_markup: paint(adminKeyboard(o)) });
      else await send(chatId, adminCaption(o), adminKeyboard(o));
    }
    return;
  }
  if (!canConfigure(uid)) return answer("Buni faqat bot egasi o'zgartira oladi", true);
  if (action === "cards") {
    await answer();
    const cards = S().cards.filter(c => c.id !== "env");
    const rows = cards.map(c => [{ text: cardLabel(c), callback_data: "ap:noop" }, { text: "🗑", callback_data: "ap:carddel:" + c.id }]);
    rows.push([{ text: "➕ Karta qo'shish", callback_data: "ap:cardadd" }]);
    return send(chatId, `💳 <b>To'lov kartalari</b>\nMijozlar o'zlariga qulay kartani tanlab to'laydi.` + (cards.length ? "" : "\n\nHali karta qo'shilmagan."), { inline_keyboard: rows });
  }
  if (action === "cardadd") {
    await answer();
    const rows = []; for (let i = 0; i < CARD_TYPES.length; i += 2) rows.push(CARD_TYPES.slice(i, i + 2).map(t => ({ text: (CARD_ICON[t] || "💳") + " " + t, callback_data: "ap:cardtype:" + t })));
    return send(chatId, "Qaysi turdagi karta?", { inline_keyboard: rows });
  }
  if (action.startsWith("cardtype:")) {
    const type = action.slice(9); if (!CARD_TYPES.includes(type)) return answer();
    flow.set(uid, { step: "set:card", type }); await answer();
    return send(chatId, `${CARD_ICON[type] || "💳"} <b>${type}</b> karta raqami va egasining ismini yuboring:\n<code>8600 1234 5678 9012 | ZAFAR M.</code>`, cancelKb);
  }
  if (action.startsWith("carddel:")) {
    const id = action.slice(8);
    db.settings.cards = (db.settings.cards || []).filter(c => c.id !== id); save();
    await answer("O'chirildi"); return onPanel({ ...q, id: null }, chatId, "cards", () => null);
  }
  if (action === "noop") return answer();
  if (action === "clear:api") {
    db.settings.starsApiUrl = ""; db.settings.starsApiKey = ""; save();
    await answer("API uzildi");
    return showPanel(chatId, uid);
  }
  if (action === "test") {
    await answer("Tekshirilmoqda…");
    const r = await providerCheck();
    if (!r.ok) return send(chatId, `❌ API ishlamadi: ${esc(r.error)}`);
    const sv = r.service === null ? "\n⚠️ Stars xizmati ID kiritilmagan" : r.service === false ? "\n❌ Bu ID panelda topilmadi, qayta tekshiring" :
      `\n✅ Xizmat: ${esc(r.service.name)}\n   Narx: ${esc(r.service.rate)} / 1000 ⭐ · ${esc(r.service.min)}–${esc(r.service.max)}`;
    return send(chatId, `✅ API ulangan!\n💰 Panel balansi: <b>${esc(r.balance)} ${esc(r.currency)}</b>${sv}`);
  }
  const m = action.match(/^set:(url|key|card|pkgs|ref|svc|link)$/);
  if (m) { flow.set(uid, { step: "set:" + m[1] }); await answer(); return send(chatId, PROMPTS[m[1]], cancelKb); }
  return answer();
}
async function onSetting(m, what) {
  const uid = m.from.id, t = (m.text || "").trim();
  if (!t) return send(m.chat.id, "Matn ko'rinishida yuboring.", cancelKb);
  if (what === "url") {
    let u; try { u = new URL(t); } catch (_) { return send(m.chat.id, "Manzil noto'g'ri. <code>https://</code> bilan boshlanishi kerak.", cancelKb); }
    if (u.protocol !== "https:") return send(m.chat.id, "Faqat <code>https://</code> manzil qabul qilinadi.", cancelKb);
    db.settings.starsApiUrl = u.href;
  } else if (what === "key") {
    if (t.length < 8 || /\s/.test(t)) return send(m.chat.id, "Kalit noto'g'ri ko'rinadi. Saytdan qaytadan nusxalang.", cancelKb);
    db.settings.starsApiKey = t;
    tgSafe("deleteMessage", { chat_id: m.chat.id, message_id: m.message_id });   // don't leave the key in the chat
  } else if (what === "card") {
    const [card, holder] = t.split("|").map(x => x.trim());
    const digits = (card || "").replace(/\D/g, "");
    if (digits.length < 12 || digits.length > 19) return send(m.chat.id, "Karta raqami 16 ta raqam bo'lishi kerak.", cancelKb);
    const f = flow.get(uid) || {};
    db.settings.cards = [...(db.settings.cards || []), { id: nextId("c"), type: f.type || "Karta", number: digits.replace(/(\d{4})(?=\d)/g, "$1 "), holder: holder || "" }];
  } else if (what === "svc") {
    if (!/^\d{1,9}$/.test(t)) return send(m.chat.id, "Faqat raqam yozing, masalan <code>706</code>.", cancelKb);
    db.settings.starsServiceId = t;
  } else if (what === "link") {
    if (!t.includes("{username}") || t.length > 80) return send(m.chat.id, "Matnda <code>{username}</code> bo'lishi kerak.", cancelKb);
    db.settings.starsLinkFmt = t;
  } else if (what === "ref") {
    const n = Math.round(+t);
    if (!(n >= 0 && n <= 1000)) return send(m.chat.id, "0 dan 1000 gacha raqam yozing.", cancelKb);
    db.settings.refReward = n;
  } else if (what === "pkgs") {
    const list = t.split(",").map(x => x.trim().split(":").map(Number)).filter(([a, b]) => a > 0 && b > 0).map(([stars, som]) => ({ stars, som }));
    if (!list.length) return send(m.chat.id, "Format: <code>50:12000, 100:23000</code>", cancelKb);
    db.settings.packages = list.sort((a, b) => a.stars - b.stars);
  }
  save(); flow.delete(uid);
  await send(m.chat.id, "✅ Saqlandi.", mainMenu(uid));
  return showPanel(m.chat.id, uid);
}

/* ======================= Support: "👨‍💻 ADMIN bilan aloqa" ======================= */
async function toAdmins(m) {
  const who = `${esc(m.from.first_name || "")}${m.from.username ? " (@" + esc(m.from.username) + ")" : ""} · id <code>${m.from.id}</code>`;
  let sent = 0;
  for (const chat_id of adminTargets()) {
    await send(chat_id, `📩 <b>Murojaat</b> — ${who}\nJavob berish uchun pastdagi xabarga <b>reply</b> qiling.`);
    const r = await tgSafe("copyMessage", { chat_id, from_chat_id: m.chat.id, message_id: m.message_id });
    if (r) { db.supportMap[chat_id + ":" + r.message_id] = m.from.id; sent++; }
  }
  const keys = Object.keys(db.supportMap); if (keys.length > 500) for (const k of keys.slice(0, keys.length - 500)) delete db.supportMap[k];
  save();
  return sent;
}
async function adminReply(m) {
  const key = m.chat.id + ":" + m.reply_to_message.message_id, to = db.supportMap[key];
  if (!to) return false;
  await send(to, "👨‍💻 <b>Admin javobi:</b>");
  await tgSafe("copyMessage", { chat_id: to, from_chat_id: m.chat.id, message_id: m.message_id });
  await send(m.chat.id, "✅ Javob yuborildi.");
  return true;
}

/* ======================= Mini App building payments ======================= */
async function onPreCheckout(q) {
  const kb = (db.balloonBookings || []).find(k => k.id === q.invoice_payload);
  if (kb) {
    const ok = kb.status === "pending" && kb.uid === q.from.id && kb.stars === q.total_amount;
    return tgSafe("answerPreCheckoutQuery", ok ? { pre_checkout_query_id: q.id, ok: true } : { pre_checkout_query_id: q.id, ok: false, error_message: "Bron eskirgan. Mini App'da qaytadan bosing." });
  }
  const o = db.orders[q.invoice_payload];
  let ok = !!o && o.status === "pending" && o.userId === q.from.id && o.stars === q.total_amount && city.starsOf(o.userId) >= (o.credit || 0);
  if (ok) { try { city.plan(o.userId, o.body); } catch (_) { ok = false; } }
  await tgSafe("answerPreCheckoutQuery", ok ? { pre_checkout_query_id: q.id, ok: true }
    : { pre_checkout_query_id: q.id, ok: false, error_message: "Buyurtma eskirgan yoki nik band. Mini App'da qaytadan bosing." });
}
const hhmm = t => new Date(t).toLocaleString("ru-RU", { timeZone: process.env.TZ_NAME || "Asia/Tashkent", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
async function onPaid(m) {
  const sp = m.successful_payment;
  if ((db.balloonBookings || []).some(k => k.id === sp.invoice_payload)) {
    const k = city.confirmBalloon(sp.invoice_payload, sp.telegram_payment_charge_id);
    if (k) await send(m.chat.id, `🎈 To'lov qabul qilindi! "${esc(k.ad.text)}" reklamangiz ${k.balloon + 1}-havo sharida <b>${hhmm(k.start)}</b> dan <b>${hhmm(k.end)}</b> gacha shahar ustida uchadi.`, mainMenu(m.chat.id));
    return;
  }
  const o = db.orders[sp.invoice_payload];
  if (!o || o.status !== "pending") return;
  o.status = "paid"; o.chargeId = sp.telegram_payment_charge_id; o.paidAt = Date.now();
  let text;
  try {
    const p = city.plan(o.userId, o.body);
    const b = city.apply(o.userId, p, true);
    if (o.credit) city.addStars(o.userId, -Math.min(o.credit, city.starsOf(o.userId)));
    o.buildingId = b.id;
    text = `✅ To'lov qabul qilindi! ${esc(b.name || city.handle(b))} binosi ${b.floors} qavat bo'ldi.`;
  } catch (e) {
    o.status = "paid_unapplied"; o.error = e.code || e.message;
    text = "To'lov keldi, lekin binoni qurib bo'lmadi. Admin tez orada Stars'ni qaytaradi.";
    for (const chat_id of adminTargets()) send(chat_id, `⚠️ Mini App to'lovi qo'llanmadi. Order ${sp.invoice_payload}, user ${o.userId}, charge <code>${o.chargeId}</code>, sabab: ${esc(o.error)}. Qaytarish: refundStarPayment.`);
  }
  save();
  await send(m.chat.id, text, mainMenu(m.chat.id));
}

/* ======================= entry ======================= */
async function onUpdate(u) {
  if (u.pre_checkout_query) return onPreCheckout(u.pre_checkout_query);
  if (u.callback_query) return onCallback(u.callback_query);
  const m = u.message;
  if (!m || !m.from) return;
  if (m.successful_payment) return onPaid(m);
  const uid = m.from.id;
  if (m.reply_to_message && isAdmin(uid) && await adminReply(m)) return;
  if (m.chat.type !== "private" && !(m.text && m.text.startsWith("/"))) return;
  if (m.text && m.text.startsWith("/start")) {
    flow.delete(uid);
    const invited = m.chat.type === "private" && onStartRef(m, m.text.split(/\s+/)[1]);
    return send(m.chat.id, "🏙 <b>AI Olam</b>ga xush kelibsiz!\n\nInstagram nikingiz yoki Telegram username'ingiz bilan shaharda uy, do'kon, kafe yoki ofis quring, qo'shnilar bilan chat va ovozli xonada gaplashing.\n\n" +
      (invited ? "🎁 Sizni do'stingiz taklif qildi. <b>🌆 AI OLAM</b> tugmasini bosib birinchi uyingizni quring!\n\n" : "") +
      "⭐ Shu yerning o'zida Telegram Stars ham sotib olishingiz mumkin.", mainMenu(m.chat.id));
  }
  if (m.text && m.text.startsWith("/") && isAdmin(uid)) { const r = await onAdminCommand(m); if (r !== false) return; }
  const fake = data => onCallback({ id: null, from: m.from, message: { chat: m.chat }, data });
  if (m.text === BTN.cancel) { flow.delete(uid); return send(m.chat.id, "Bekor qilindi.", mainMenu(uid)); }
  if (m.text === BTN.shop) { flow.delete(uid); return fake("shop"); }
  if (m.text === BTN.orders) return fake("orders");
  if (m.text === BTN.balance) { flow.delete(uid); return showBalance(m.chat.id, uid); }
  if (m.text === BTN.ref) { flow.delete(uid); return showRef(m.chat.id, uid); }
  if (m.text === BTN.panel && isAdmin(uid)) return showPanel(m.chat.id, uid);
  if (m.text === BTN.city && !CFG.publicUrl) return send(m.chat.id, "Shahar hali ishga tushmagan.", mainMenu(uid));
  if (m.text === BTN.support) { flow.set(uid, { step: "support" }); return send(m.chat.id, "✍️ Savolingizni yozing yoki rasm yuboring, adminga yetkazaman.", cancelKb); }
  const f = flow.get(uid);
  if (f && f.step === "support") {
    flow.delete(uid);
    const n = await toAdmins(m);
    return send(m.chat.id, n ? "✅ Xabaringiz adminga yuborildi. Javob shu yerga keladi." : "Hozir admin bilan bog'lanib bo'lmadi, keyinroq urinib ko'ring.", mainMenu(uid));
  }
  if (f && f.step && f.step.startsWith("set:") && canConfigure(uid)) return onSetting(m, f.step.slice(4));
  if (f && ["topup_amount", "topup_receipt", "tu_edit"].includes(f.step)) return onTopupText(m, f);
  const o = f && db.starOrders[f.oid];
  if (o && f.step === "recipient" && o.status === "recipient" && m.text) {
    const mm = m.text.trim().match(USER_RE);
    if (!mm) return send(m.chat.id, "Username noto'g'ri. Masalan: <code>@durov</code> (5–32 belgi, lotin harflari, raqam, _).");
    o.recipient = mm[1]; save();
    return askPayment(m.chat.id, o);
  }
  if (o && f.step === "receipt" && o.status === "awaiting_receipt") return onReceipt(m, o);
  if (m.chat.type === "private") return send(m.chat.id, "Menyudan tanlang:", mainMenu(m.chat.id));
}

// Create a Stars invoice link for a Mini App building order.
async function createBuildingInvoice(uid, body, p, credit = 0) {
  const { tg } = require("./tg");
  const oid = nextId("o");
  db.orders[oid] = { userId: uid, body, stars: p.quote.stars - credit, credit, status: "pending", createdAt: Date.now() };
  save();
  const parts = [];
  if (p.quote.buildingFee) parts.push("yangi bino");
  if (p.quote.floorsCost) parts.push(`${p.data.floors} qavatgacha`);
  if (p.quote.yardFee) parts.push("hovli");
  const label = parts.join(" + ") || "bino";
  if (!CFG.token) return { oid, link: null };
  const link = await tg("createInvoiceLink", {
    title: (p.data.name || city.handle(p.data)).slice(0, 32),
    description: (`AI Olam: ${label}` + (credit ? ` (${credit} ⭐ referal balansdan)` : "")).slice(0, 255),
    payload: oid, currency: "XTR",
    prices: [{ label, amount: p.quote.stars - credit }],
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

module.exports = { onUpdate, createBuildingInvoice, createBalloonInvoice, mainMenu, refLink, init };
