"use strict";
// Buildings, yards, ads, billboards, text chat and moderation (mutes).
const crypto = require("crypto");
const { CFG, BUILDING_KINDS, HOUSE_STYLES, DECORS, YARD_ITEMS } = require("./config");
const { db, save, saveBuilding, deleteBuilding, saveUser, saveChat, putImage, deleteImage, nextId } = require("./store");
const { tgSafe } = require("./tg");
const { quote } = require("./pricing");
const { broadcast, isAdmin } = require("./hub");
const L = require("../public/layout.js");

const NICK_RE = /^(?!.*\.\.)(?!\.)(?!.*\.$)[a-z0-9._]{1,30}$/;
const TG_RE = /^[a-z][a-z0-9_]{3,31}$/;
const COLOR_RE = /^#[0-9a-f]{6}$/i;
class Fail extends Error { constructor(code, extra) { super(code); this.code = code; Object.assign(this, extra); } }
const MONITOR_MIN = +(process.env.MONITOR_MIN_FLOORS || 20);

const isOwner = uid => !!CFG.ownerId && +uid === CFG.ownerId;
const publicBuilding = ({ ownerId, ...b }) => (isOwner(ownerId) ? { ...b, byOwner: true } : b);
const ownedBy = uid => db.buildings.filter(b => b.ownerId === uid);
const userNick = uid => (db.users[uid] && db.users[uid].nick) || null;
// What people see: Instagram nick, else Telegram username
const handle = b => (b.nick ? "@" + b.nick : b.tg ? "@" + b.tg : "Mehmon");

/* ---------------- stars credit (referral rewards), spent in the Mini App or withdrawn in the bot ---------------- */
const starsOf = uid => (db.users[uid] && db.users[uid].stars) || 0;
function addStars(uid, delta) {
  db.users[uid] = { ...(db.users[uid] || {}), stars: Math.max(0, starsOf(uid) + delta) };
  saveUser(uid);
  require("./hub").sendTo(uid, "stars", { n: db.users[uid].stars });
  return db.users[uid].stars;
}
const refReward = () => (db.settings && db.settings.refReward != null ? +db.settings.refReward : CFG.refReward);
// The friend opened the Mini App and built his first house: now the invite counts.
function creditReferral(uid) {
  const u = db.users[uid];
  if (!u || !u.refBy || u.refPaid) return;
  const ref = u.refBy, n = refReward();
  u.refPaid = Date.now(); saveUser(uid);
  if (isBanned(ref) || !db.users[ref]) return;
  const r = db.users[ref];
  r.refCount = (r.refCount || 0) + 1; r.refEarned = (r.refEarned || 0) + n;
  const left = n > 0 ? addStars(ref, n) : starsOf(ref);
  saveUser(ref);
  tgSafe("sendMessage", { chat_id: ref, text: `🎉 Do'stingiz ${handle({ nick: u.nick, tg: u.tg }) !== "Mehmon" ? handle({ nick: u.nick, tg: u.tg }) : (u.name || "")} AI Olam'da uy qurdi!` + (n > 0 ? `\n⭐ +${n} Stars. Referal balansingiz: ${left} ⭐` : "") });
}
const oneLine = (v, n) => String(v || "").replace(/\s+/g, " ").trim().slice(0, n);

// Only plain web links are allowed in ads (no javascript:, no tel: etc.)
function cleanLink(v) {
  const s = String(v || "").trim();
  if (!s) return "";
  let u;
  try { u = new URL(/^https?:\/\//i.test(s) ? s : "https://" + s); } catch (_) { throw new Fail("bad_link"); }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Fail("bad_link");
  return u.href.slice(0, 200);
}

/* ---------------- lots ---------------- */
function occupied() {
  const set = new Set();
  for (const b of db.buildings) { set.add(b.plot); if (b.yard) set.add(b.yard.plot); }
  return set;
}
function nextFreePlot() {           // demolished lots are reused first, nearest the centre
  const occ = occupied();
  for (let i = 0; i < CFG.plotCount; i++) if (!occ.has(i)) return i;
  return -1;
}
const isBanned = uid => !!(db.bans && db.bans[uid]);
function freeNeighbor(plot) {
  const occ = occupied();
  return L.neighbors(plot).find(n => n < CFG.plotCount && !occ.has(n));
}

function clean(body, existing, uid) {
  // Instagram nick and Telegram username are both optional, but one of them is needed
  const nick = oneLine(body.nick, 40).toLowerCase().replace(/^@/, "").replace(/^(https?:\/\/)?(www\.)?instagram\.com\//, "").replace(/\/.*$/, "") || null;
  if (nick && !NICK_RE.test(nick)) throw new Fail("bad_nick");
  let tg = oneLine(body.tg, 40).toLowerCase().replace(/^@/, "").replace(/^(https?:\/\/)?t\.me\//, "") || null;
  if (tg && !TG_RE.test(tg)) throw new Fail("bad_tg");
  // the Telegram username must be the user's own (Telegram tells us who he is)
  const own = (db.users[uid] && db.users[uid].username || "").toLowerCase();
  if (tg && !isOwner(uid) && tg !== own) throw new Fail("tg_not_yours", { own: own || null });
  if (!nick && !tg) throw new Fail("need_handle");
  const kind = BUILDING_KINDS[body.kind] ? body.kind : "uy";
  const floors = Math.max(1, Math.min(CFG.maxFloors, Math.floor(+body.floors || 1)));
  const out = {
    nick, tg, kind, floors,
    style: kind === "uy" ? (HOUSE_STYLES.includes(body.style) ? body.style : "kulba") : null,
    wall: COLOR_RE.test(body.wall) ? body.wall : "#f3e6cf",
    roof: COLOR_RE.test(body.roof) ? body.roof : "#2fb3b0",
    decor: Array.isArray(body.decor) ? [...new Set(body.decor.filter(d => DECORS.includes(d)))] : [],
    name: null, info: null, adText: null, adLink: null, monitorText: null,
  };
  if (BUILDING_KINDS[kind].biz) {
    out.name = oneLine(body.name, 24);
    if (!out.name) throw new Fail("need_name");
    out.info = oneLine(body.info, 140);
  }
  if (floors >= CFG.adMinFloors) {
    out.adText = oneLine(body.adText, 40) || null;
    out.adLink = out.adText ? (cleanLink(body.adLink) || null) : null;
  }
  if (floors >= MONITOR_MIN) {
    out.monitorText = oneLine(body.monitorText, 40) || null;
    if (out.monitorText && !out.adLink) out.adLink = cleanLink(body.adLink) || null;
  }
  const items = Array.isArray(body.yardItems) ? [...new Set(body.yardItems.filter(i => YARD_ITEMS.includes(i)))] : [];
  out.wantYard = !!body.yard || !!(existing && existing.yard);
  out.yardItems = items;
  return out;
}

// Validate a build/edit request and price it. Changes nothing.
function plan(uid, body) {
  const mine = ownedBy(uid);
  let existing = null;
  if (body.id) {
    existing = mine.find(b => b.id === body.id);
    if (!existing) throw new Fail("not_found");
  }
  if (isBanned(uid)) throw new Fail("banned");
  const data = clean(body, existing, uid);
  const owner = isOwner(uid);
  // One Instagram nick belongs to one Telegram account.
  if (data.nick && db.buildings.some(b => b.nick === data.nick && b.ownerId !== uid)) throw new Fail("taken");
  if (data.tg && db.buildings.some(b => b.tg === data.tg && b.ownerId !== uid)) throw new Fail("taken_tg");
  // once a house stands, its Instagram nick can't be swapped for someone else's
  const myNick = userNick(uid);
  if (myNick && data.nick !== myNick && mine.length && !owner) throw new Fail("nick_locked", { nick: myNick });
  if (!existing) {
    if (!owner && CFG.maxBuildingsPerUser && mine.length >= CFG.maxBuildingsPerUser) throw new Fail("limit");
    if (nextFreePlot() < 0) throw new Fail("city_full");
  }
  let newYard = false;
  if (data.wantYard && !(existing && existing.yard)) {
    newYard = true;
    // the yard plot is checked against the building's (future) lot
    const plot = existing ? existing.plot : nextFreePlot();
    if (freeNeighbor(plot) == null) throw new Fail("yard_none");
  }
  const q = quote({ floors: data.floors, unlocked: existing ? existing.unlockedFloors : 1, isNew: !existing, ownedCount: mine.length, newYard, owner });
  return { data, existing, newYard, quote: q };
}

function apply(uid, p, paid) {
  const now = Date.now();
  let b = p.existing && db.buildings.find(x => x.id === p.existing.id);
  const plot = b ? b.plot : nextFreePlot();
  if (plot < 0) throw new Fail("city_full");
  const { wantYard, yardItems, ...fields } = p.data;
  let yardPlot = null;
  if (wantYard && !(b && b.yard)) {           // check everything before changing anything
    yardPlot = freeNeighbor(plot);
    if (yardPlot == null) throw new Fail("yard_none");
  }
  const firstHouse = !b && !ownedBy(uid).length;
  if (!b) {
    b = { id: nextId("b"), ownerId: uid, plot, createdAt: now, unlockedFloors: 1 };
    db.buildings.push(b);
  }
  Object.assign(b, fields, { updatedAt: now });
  if (wantYard) {
    if (!b.yard) b.yard = { plot: yardPlot, items: yardItems };
    else b.yard.items = yardItems;
  }
  if (paid || p.quote.stars === 0) b.unlockedFloors = Math.max(b.unlockedFloors || 1, p.data.floors);
  db.users[uid] = { ...(db.users[uid] || {}), nick: p.data.nick || userNick(uid), tg: p.data.tg };
  saveBuilding(b.id); saveUser(uid);
  if (firstHouse) creditReferral(uid);
  broadcast("building", publicBuilding(b));
  require("./hub").sendTo(uid, "mine", publicBuilding(b));
  return b;
}

// Admin removes an ad from a rooftop flag.
function clearAd(adminId, id) {
  if (!isAdmin(adminId)) throw new Fail("forbidden");
  const b = db.buildings.find(x => x.id === id);
  if (!b) throw new Fail("not_found");
  if (isOwner(b.ownerId) && !isOwner(adminId)) throw new Fail("forbidden");
  b.adText = null; b.adLink = null; b.monitorText = null; b.updatedAt = Date.now();
  saveBuilding(b.id); broadcast("building", publicBuilding(b));
  tgSafe("sendMessage", { chat_id: b.ownerId, text: `⚠️ Admin "${b.name || handle(b)}" binosidagi reklamani qoidalarga zid deb olib tashladi.` });
}

/* ---------------- punishments: shrink, demolish, ban ---------------- */
// Admins can act on anyone except admins; only the owner can act on admins. Nobody touches the owner.
function canPunish(adminId, targetUid) {
  if (!isAdmin(adminId)) return false;
  if (isOwner(targetUid)) return false;
  if (isAdmin(targetUid) && !isOwner(adminId)) return false;
  return +targetUid !== +adminId;
}
function removeBuilding(b) {
  db.buildings = db.buildings.filter(x => x.id !== b.id);
  deleteBuilding(b.id);
  broadcast("building_del", { id: b.id });
}
function punishBuilding(adminId, id, action, floors, reason) {
  const b = db.buildings.find(x => x.id === id);
  if (!b) throw new Fail("not_found");
  if (!canPunish(adminId, b.ownerId)) throw new Fail("forbidden");
  const why = oneLine(reason, 120);
  const name = b.name || handle(b);
  let text;
  if (action === "shrink") {
    const n = Math.max(1, Math.min(b.floors - 1, Math.floor(+floors || 1)));
    if (n >= b.floors) throw new Fail("bad_floors");
    b.floors = n; b.unlockedFloors = Math.min(b.unlockedFloors || 1, n);
    if (n < CFG.adMinFloors) { b.adText = null; b.adLink = null; }
    if (n < MONITOR_MIN) b.monitorText = null;
    b.updatedAt = Date.now(); saveBuilding(b.id); broadcast("building", publicBuilding(b));
    text = `⚠️ Admin "${name}" binosini ${n} qavatgacha qisqartirdi.`;
  } else if (action === "demolish") {
    removeBuilding(b);
    text = `⚠️ Admin "${name}" binosini buzib tashladi.`;
  } else if (action === "ban") {
    setBan(adminId, b.ownerId, true, why);
    return;
  } else throw new Fail("bad_action");
  if (why) text += "\nSabab: " + why;
  tgSafe("sendMessage", { chat_id: b.ownerId, text });
}
function setBan(adminId, uid, on, reason) {
  uid = +uid;
  if (!canPunish(adminId, uid)) throw new Fail("forbidden");
  if (on) {
    db.bans[uid] = { by: adminId, at: Date.now(), reason: oneLine(reason, 120) };
    for (const b of ownedBy(uid)) removeBuilding(b);
    db.chat = db.chat.filter(m => m.uid !== uid); saveChat();
    broadcast("chat_purge", { uid });
    const h = require("./hub"); if (h.listeners.ban) h.listeners.ban(uid);
    tgSafe("sendMessage", { chat_id: uid, text: "⛔ Siz AI Olam shahridan chetlatildingiz: binolaringiz buzildi, chatda yoza olmaysiz." + (reason ? "\nSabab: " + oneLine(reason, 120) : "") });
  } else delete db.bans[uid];
  save();
}

/* ---------------- city wall screens (owner only) ---------------- */
async function setScreen(uid, body) {
  if (!isOwner(uid)) throw new Fail("forbidden");
  const slot = L.SCREENS.find(x => x.id === body.slot);
  if (!slot) throw new Fail("bad_spot");
  const old = db.screens[slot.id] || {};
  const sc = { text: oneLine(body.text, 40), sub: oneLine(body.sub, 70), link: cleanLink(body.link) || null,
    color: COLOR_RE.test(body.color) ? body.color : "#f2b544", client: oneLine(body.client, 60), until: oneLine(body.until, 20), img: old.img || null, updatedAt: Date.now() };
  if (body.removeImage) { await deleteImage(old.img); sc.img = null; }
  if (body.image) {
    const m = /^data:image\/(jpeg|png|webp);base64,(.+)$/.exec(String(body.image));
    if (!m) throw new Fail("bad_image");
    const buf = Buffer.from(m[2], "base64");
    if (buf.length > 600 * 1024) throw new Fail("image_big");
    const id = nextId("img").replace(/[^a-z0-9]/gi, "");
    await putImage(id, buf); await deleteImage(old.img); sc.img = id;
  }
  if (!sc.text && !sc.img) throw new Fail("need_name");
  db.screens[slot.id] = sc;
  save(); broadcast("screens", db.screens);
  return sc;
}
/* ---------------- ad balloons in the sky (owner only) ---------------- */
// body: {index, ad}  -> one balloon;  {all: true, ad} -> the same ad on every balloon;  ad = null clears
function setBalloons(uid, body) {
  if (!isOwner(uid)) throw new Fail("forbidden");
  const n = L.BALLOONS;
  if (!Array.isArray(db.balloons)) db.balloons = [];
  let ad = null;
  if (body.ad) {
    ad = { text: oneLine(body.ad.text, 30), sub: oneLine(body.ad.sub, 50), link: cleanLink(body.ad.link) || null,
      color: COLOR_RE.test(body.ad.color) ? body.ad.color : "#e84393", client: oneLine(body.ad.client, 60), updatedAt: Date.now() };
    if (!ad.text) throw new Fail("need_name");
  }
  if (body.all) for (let i = 0; i < n; i++) db.balloons[i] = ad && { ...ad };
  else {
    const i = Math.floor(+body.index);
    if (!(i >= 0 && i < n)) throw new Fail("bad_spot");
    db.balloons[i] = ad;
  }
  db.balloons.length = n;
  save(); broadcast("balloons", balloonView());
}

/* ---------------- paid balloon ads: hourly packages, queue bookings ---------------- */
const HOLD_MS = 15 * 60e3;          // an unpaid booking keeps its slot this long
const liveBooking = (k, now) => k.status === "paid" || (k.status === "pending" && k.holdUntil > now);
function balloonFreeAt(i, now = Date.now(), exceptId) {
  let t = now;
  for (const k of db.balloonBookings) if (k.balloon === i && k.id !== exceptId && liveBooking(k, now) && k.end > t) t = Math.max(t, k.end);
  return t;
}
function currentBooking(i, now = Date.now()) {
  return db.balloonBookings.find(k => k.balloon === i && k.status === "paid" && k.start <= now && k.end > now) || null;
}
function balloonView(now = Date.now()) {
  const out = [];
  for (let i = 0; i < L.BALLOONS; i++) {
    const cur = currentBooking(i, now);
    const queue = db.balloonBookings.filter(k => k.balloon === i && liveBooking(k, now) && k.start > now).length;
    out.push({ ad: cur ? cur.ad : ((db.balloons || [])[i] || null), paid: !!cur, until: cur ? cur.end : null, freeAt: balloonFreeAt(i, now), queue });
  }
  return out;
}
function cleanBalloonAd(a) {
  const ad = { text: oneLine(a && a.text, 30), sub: oneLine(a && a.sub, 50), link: cleanLink(a && a.link) || null, color: COLOR_RE.test(a && a.color) ? a.color : "#e84393" };
  if (!ad.text && !(a && a.image)) throw new Fail("need_name");
  return ad;
}
// Brand picture (logo or photo) sent from the Mini App as a data URL
async function saveAdImage(dataUrl) {
  if (!dataUrl) return null;
  const m = /^data:image\/(jpeg|png|webp);base64,(.+)$/.exec(String(dataUrl));
  if (!m) throw new Fail("bad_image");
  const buf = Buffer.from(m[2], "base64");
  if (buf.length > 400 * 1024) throw new Fail("image_big");
  const id = nextId("img").replace(/[^a-z0-9]/gi, "");
  await putImage(id, buf);
  return id;
}
// Reserve a balloon. balloon = index, or "any" for the one that frees up first.
async function bookBalloon(uid, body) {
  if (isBanned(uid)) throw new Fail("banned");
  const pkg = CFG.balloonPrices.find(p => p.hours === +body.hours);
  if (!pkg) throw new Fail("bad_package");
  const now = Date.now();
  let i = body.balloon === "any" ? -1 : Math.floor(+body.balloon);
  if (i === -1) { let best = Infinity; for (let k = 0; k < L.BALLOONS; k++) { const t = balloonFreeAt(k, now); if (t < best) { best = t; i = k; } } }
  if (!(i >= 0 && i < L.BALLOONS)) throw new Fail("bad_spot");
  if (db.balloonBookings.filter(k => k.uid === uid && k.status === "pending" && k.holdUntil > now).length >= 3) throw new Fail("slow");
  const start = balloonFreeAt(i, now), owner = isOwner(uid);
  const ad = cleanBalloonAd(body.ad);
  ad.img = await saveAdImage(body.ad && body.ad.image);
  const k = { id: nextId("k"), balloon: i, uid, ad, hours: pkg.hours, stars: owner ? 0 : pkg.stars,
    start, end: start + pkg.hours * 3600e3, createdAt: now, status: owner ? "paid" : "pending", holdUntil: now + HOLD_MS };
  db.balloonBookings.push(k);
  pruneBookings();
  save(); if (owner) broadcast("balloons", balloonView());
  return k;
}
// Payment arrived (from the bot). If the hold expired and someone took the slot, move to the next free time.
function confirmBalloon(id, chargeId) {
  const k = db.balloonBookings.find(x => x.id === id);
  if (!k || k.status !== "pending") return null;
  const now = Date.now(), len = k.end - k.start;
  let start = Math.max(k.start, now);
  const paid = db.balloonBookings.filter(x => x.balloon === k.balloon && x.id !== k.id && x.status === "paid");
  // if a paid ad already overlaps this slot, move to right after the last paid ad
  if (paid.some(x => x.start < start + len && x.end > start)) start = Math.max(start, ...paid.map(x => x.end));
  k.start = start; k.end = start + len;
  k.status = "paid"; k.chargeId = chargeId; k.paidAt = now;
  save(); broadcast("balloons", balloonView());
  return k;
}
function clearBalloon(adminId, i) {
  if (!isAdmin(adminId)) throw new Fail("forbidden");
  const k = currentBooking(+i);
  if (!k) throw new Fail("not_found");
  if (isOwner(k.uid) && !isOwner(adminId)) throw new Fail("forbidden");
  k.status = "removed"; k.removedBy = adminId; save(); broadcast("balloons", balloonView());
  tgSafe("sendMessage", { chat_id: k.uid, text: `⚠️ ${i + 1}-havo sharidagi "${k.ad.text}" reklamangiz qoidalarga zid deb olib tashlandi.` });
}
const myBookings = uid => db.balloonBookings.filter(k => k.uid === uid && k.status !== "pending").sort((a, b) => b.start - a.start).slice(0, 10);
function pruneBookings() {
  const now = Date.now(), weekAgo = now - 7 * 864e5;
  db.balloonBookings = db.balloonBookings.filter(k => !(k.status === "pending" && k.holdUntil < now - 864e5) && !(k.end < weekAgo && k.status !== "pending"));
}
// Ads start and end on their own: tell everyone when what is shown changes.
let lastSig = "";
setInterval(() => {
  const v = balloonView(), sig = JSON.stringify(v.map(x => [x.ad && x.ad.text, x.until, x.queue]));
  if (sig !== lastSig) { lastSig = sig; broadcast("balloons", v); }
}, 20000).unref();

async function deleteScreen(uid, slotId) {
  if (!isOwner(uid)) throw new Fail("forbidden");
  const old = db.screens[slotId];
  if (old) { await deleteImage(old.img); delete db.screens[slotId]; save(); broadcast("screens", db.screens); }
}

/* ---------------- crossroads billboards (owner only) ---------------- */
function setBillboard(uid, body) {
  if (!isOwner(uid)) throw new Fail("forbidden");
  const text = oneLine(body.text, 40);
  if (!text) throw new Fail("need_name");
  const x = +body.x, z = +body.z;
  if (!L.isCrossing(x, z)) throw new Fail("bad_spot");
  let bb = body.id && db.billboards.find(b => b.id === body.id);
  if (!bb) {
    if (db.billboards.length >= CFG.maxBillboards) throw new Fail("limit");
    if (db.billboards.some(b => b.x === x && b.z === z)) throw new Fail("spot_taken");
    bb = { id: nextId("ad") }; db.billboards.push(bb);
  }
  Object.assign(bb, { x, z, text, sub: oneLine(body.sub, 60), link: cleanLink(body.link) || null, color: COLOR_RE.test(body.color) ? body.color : "#f2b544", updatedAt: Date.now() });
  save(); broadcast("billboards", db.billboards);
  return bb;
}
function deleteBillboard(uid, id) {
  if (!isOwner(uid)) throw new Fail("forbidden");
  db.billboards = db.billboards.filter(b => b.id !== id);
  save(); broadcast("billboards", db.billboards);
}

/* ---------------- moderation ---------------- */
function muteLeft(uid) {
  const until = db.mutes[uid] || 0;
  return until > Date.now() ? until : 0;
}
function setMute(adminId, uid, minutes) {
  if (!isAdmin(adminId)) throw new Fail("forbidden");
  if (isAdmin(uid)) throw new Fail("forbidden");
  if (minutes > 0) db.mutes[uid] = Date.now() + minutes * 60e3; else delete db.mutes[uid];
  save();
  return db.mutes[uid] || 0;
}

/* ---------------- text chat ---------------- */
const lastMsg = new Map();
function senderInfo(uid) {
  const u = db.users[uid] || {};
  const home = db.buildings.find(b => b.ownerId === uid);
  const h = home ? handle(home) : u.nick ? "@" + u.nick : null;
  return { uid, name: h || u.name || "Mehmon", nick: (home && (home.nick || home.tg)) || u.nick || null, home: home ? home.id : null, admin: isAdmin(uid), owner: isOwner(uid) };
}
function postChat(uid, text) {
  const t = String(text || "").replace(/\s+/g, " ").trim().slice(0, 300);
  if (!t) throw new Fail("empty");
  if (isBanned(uid)) throw new Fail("banned");
  if (muteLeft(uid)) throw new Fail("muted", { until: muteLeft(uid) });
  if (Date.now() - (lastMsg.get(uid) || 0) < 2000) throw new Fail("slow");
  lastMsg.set(uid, Date.now());
  const msg = { id: crypto.randomBytes(6).toString("hex"), ...senderInfo(uid), text: t, ts: Date.now() };
  db.chat.push(msg);
  if (db.chat.length > 300) db.chat.splice(0, db.chat.length - 300);
  saveChat();
  broadcast("chat", msg);
  return msg;
}
function deleteChat(adminId, id) {
  if (!isAdmin(adminId)) throw new Fail("forbidden");
  const i = db.chat.findIndex(m => m.id === id);
  if (i >= 0) { db.chat.splice(i, 1); saveChat(); }
  broadcast("chat_del", { id });
}

module.exports = { handle, starsOf, addStars, refReward, balloonView, bookBalloon, confirmBalloon, clearBalloon, myBookings, setBalloons, isBanned, punishBuilding, setBan, setScreen, deleteScreen, MONITOR_MIN, Fail, plan, apply, publicBuilding, ownedBy, userNick, isOwner, muteLeft, setMute, postChat, deleteChat, senderInfo, clearAd, setBillboard, deleteBillboard };
