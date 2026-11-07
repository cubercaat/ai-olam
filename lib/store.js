"use strict";
// Storage. Three modes:
//  * File: data/db.json on disk. Good for a VPS.
//  * Telegram backup (automatic when BOT_TOKEN and OWNER_ID are set and Upstash is not): the whole
//    database is kept as one gzipped file in a pinned message of the bot's chat with the owner,
//    edited in place every ~20 s. Survives restarts on free hosts with nothing else to set up.
//  * Upstash Redis (UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN): for free hosts like Render,
//    whose disk is wiped on every restart. Buildings and users are stored one record per key,
//    so only what changed is sent (keeps within the free 500K commands / 10 GB per month).
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const DATA_DIR = path.join(__dirname, "..", "data");
const FILE = path.join(DATA_DIR, "db.json");
const IMG_DIR = path.join(DATA_DIR, "img");
const R_URL = (process.env.UPSTASH_REDIS_REST_URL || "").replace(/\/$/, "");
const R_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || "";
const REDIS = !!(R_URL && R_TOKEN);
const OWNER = +process.env.OWNER_ID || 0;
const TGB = !REDIS && !!process.env.BOT_TOKEN && OWNER > 0 && process.env.TG_BACKUP !== "0";
const MODE = REDIS ? "upstash" : TGB ? "telegram" : "fayl";
const TAG = "AIOLAM-DB";
const NS = process.env.REDIS_PREFIX || "aiolam";

const db = {
  buildings: [], orders: {}, starOrders: {}, chat: [], mutes: {}, bans: {}, users: {},
  images: {}, billboards: [], screens: {}, balloons: [], balloonBookings: [], settings: {}, supportMap: {}, topups: {}, nextPlot: 0, seq: 0,
};
const MISC_KEYS = ["orders", "starOrders", "mutes", "bans", "billboards", "screens", "balloons", "balloonBookings", "settings", "supportMap", "topups", "nextPlot", "seq"];

/* ---------------- Redis REST helpers ---------------- */
async function redis(cmds) {
  const r = await fetch(R_URL + "/pipeline", { method: "POST", headers: { authorization: "Bearer " + R_TOKEN, "content-type": "application/json" }, body: JSON.stringify(cmds) });
  if (!r.ok) throw new Error("Upstash HTTP " + r.status);
  const out = await r.json();
  for (const x of out) if (x.error) throw new Error("Upstash: " + x.error);
  return out.map(x => x.result);
}
const hashToObjects = arr => { const o = {}; for (let i = 0; arr && i < arr.length; i += 2) o[arr[i]] = JSON.parse(arr[i + 1]); return o; };

/* ---------------- Telegram backup helpers ---------------- */
const TG_API = () => "https://api.telegram.org/bot" + process.env.BOT_TOKEN;
async function tgCall(method, body, form) {
  const r = await fetch(TG_API() + "/" + method, form ? { method: "POST", body: form } : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!j.ok) { const e = new Error(method + ": " + j.description); e.desc = j.description || ""; throw e; }
  return j.result;
}
async function tgDownload(fileId) {
  const f = await tgCall("getFile", { file_id: fileId });
  const r = await fetch("https://api.telegram.org/file/bot" + process.env.BOT_TOKEN + "/" + f.file_path);
  if (!r.ok) throw new Error("download HTTP " + r.status);
  return Buffer.from(await r.arrayBuffer());
}
const docForm = (fields, name, buf) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, typeof v === "string" ? v : JSON.stringify(v));
  fd.append("f", new Blob([buf]), name);
  return fd;
};
let backupMsg = 0, tgDirty = false, tgReady = false;

async function loadTelegram() {
  let lastErr;
  for (let i = 0; i < 5; i++) {
    try {
      const chat = await tgCall("getChat", { chat_id: OWNER });
      const pm = chat.pinned_message;
      if (pm && pm.document && (pm.caption || "").startsWith(TAG)) {
        const raw = zlib.gunzipSync(await tgDownload(pm.document.file_id));
        Object.assign(db, JSON.parse(raw.toString("utf8")));
        backupMsg = pm.message_id;
      }
      tgReady = true;
      console.log(`Ma'lumotlar: Telegram zaxira (${db.buildings.length} bino, ${Object.keys(db.users).length} foydalanuvchi)`);
      return;
    } catch (e) { lastErr = e; await new Promise(r => setTimeout(r, 3000)); }
  }
  // Never start empty: an empty database would overwrite the good backup.
  throw new Error("Telegram zaxirasini o'qib bo'lmadi: " + lastErr.message);
}
async function flushTelegram() {
  if (!tgReady || !tgDirty || flushing) return;
  flushing = true; tgDirty = false;
  try {
    const buf = zlib.gzipSync(JSON.stringify(db));
    const caption = `${TAG} · ${db.buildings.length} bino · ${new Date().toISOString().slice(0, 16).replace("T", " ")}\nBu xabarni o'chirmang va pindan olmang: AI Olam ma'lumotlari shu yerda.`;
    const media = { type: "document", media: "attach://f", caption };
    try {
      if (!backupMsg) throw Object.assign(new Error("new"), { desc: "new" });
      await tgCall("editMessageMedia", null, docForm({ chat_id: String(OWNER), message_id: String(backupMsg), media }, "aiolam-db.json.gz", buf));
    } catch (e) {
      if (/not modified/i.test(e.desc || "")) return;
      if (e.desc !== "new" && !/not found|can't be edited|MESSAGE_ID_INVALID/i.test(e.desc || "")) throw e;
      const m = await tgCall("sendDocument", null, docForm({ chat_id: String(OWNER), caption, disable_notification: "true" }, "aiolam-db.json.gz", buf));
      backupMsg = m.message_id;
      await tgCall("pinChatMessage", { chat_id: OWNER, message_id: backupMsg, disable_notification: true }).catch(err => console.error("Zaxirani pin qilib bo'lmadi:", err.message));
    }
  } catch (e) {
    console.error("Zaxira xatosi:", e.message); tgDirty = true;
  } finally { flushing = false; }
}
if (TGB) setInterval(() => flushTelegram(), 20000).unref();

/* ---------------- load ---------------- */
async function load() {
  fs.mkdirSync(IMG_DIR, { recursive: true });
  if (TGB) return loadTelegram();
  if (!REDIS) {
    try { Object.assign(db, JSON.parse(fs.readFileSync(FILE, "utf8"))); } catch (_) {}
    console.log("Ma'lumotlar: fayl (data/db.json)");
    return;
  }
  const [b, u, misc, chat] = await redis([["HGETALL", NS + ":b"], ["HGETALL", NS + ":u"], ["GET", NS + ":misc"], ["GET", NS + ":chat"]]);
  db.buildings = Object.values(hashToObjects(b));
  db.users = hashToObjects(u);
  if (misc) Object.assign(db, JSON.parse(misc));
  if (chat) db.chat = JSON.parse(chat);
  console.log(`Ma'lumotlar: Upstash Redis (${db.buildings.length} bino, ${Object.keys(db.users).length} foydalanuvchi)`);
}

/* ---------------- dirty tracking ---------------- */
const dirty = { b: new Set(), bDel: new Set(), u: new Set(), misc: false, chat: false };
let fileTimer = null, flushing = false, lastChat = 0;

function fileSave() {
  clearTimeout(fileTimer);
  fileTimer = setTimeout(flushFile, 400);
}
function flushFile() {
  clearTimeout(fileTimer);
  const tmp = FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(db));
  fs.renameSync(tmp, FILE);
}
async function flushRedis(force) {
  if (flushing) return;
  flushing = true;
  try {
    const cmds = [];
    const bs = [...dirty.b], dels = [...dirty.bDel], us = [...dirty.u];
    dirty.b.clear(); dirty.bDel.clear(); dirty.u.clear();
    if (bs.length) { const args = []; for (const id of bs) { const b = db.buildings.find(x => x.id === id); if (b) args.push(id, JSON.stringify(b)); } if (args.length) cmds.push(["HSET", NS + ":b", ...args]); }
    if (dels.length) cmds.push(["HDEL", NS + ":b", ...dels]);
    if (us.length) { const args = []; for (const id of us) if (db.users[id]) args.push(String(id), JSON.stringify(db.users[id])); if (args.length) cmds.push(["HSET", NS + ":u", ...args]); }
    if (dirty.misc) { dirty.misc = false; const m = {}; for (const k of MISC_KEYS) m[k] = db[k]; cmds.push(["SET", NS + ":misc", JSON.stringify(m)]); }
    // chat changes often but matters little: write at most once a minute
    if (dirty.chat && (force || Date.now() - lastChat > 60000)) { dirty.chat = false; lastChat = Date.now(); cmds.push(["SET", NS + ":chat", JSON.stringify(db.chat)]); }
    if (cmds.length) await redis(cmds);
  } catch (e) {
    console.error("Saqlash xatosi:", e.message);
    dirty.misc = true; dirty.chat = true;    // retry next round (buildings re-marked below)
    for (const b of db.buildings) if (b.updatedAt > Date.now() - 60000) dirty.b.add(b.id);
  } finally { flushing = false; }
}
if (REDIS) setInterval(() => flushRedis(false), 5000).unref();

const local = () => (TGB ? (tgDirty = true) : fileSave());
const save = () => (REDIS ? (dirty.misc = true) : local());
const saveBuilding = id => (REDIS ? dirty.b.add(id) : local());
const deleteBuilding = id => (REDIS ? (dirty.b.delete(id), dirty.bDel.add(id)) : local());
const saveUser = id => (REDIS ? dirty.u.add(id) : local());
const saveChat = () => (REDIS ? (dirty.chat = true) : local());

/* ---------------- images (wall screens) ---------------- */
const imgCache = new Map();
async function putImage(id, buf) {
  if (TGB) {      // keep the picture in Telegram, remember only its file_id
    const m = await tgCall("sendDocument", null, docForm({ chat_id: String(OWNER), disable_notification: "true" }, id + ".jpg", buf));
    db.images[id] = m.document.file_id; tgDirty = true; imgCache.set(id, buf);
    tgCall("deleteMessage", { chat_id: OWNER, message_id: m.message_id }).catch(() => {});
    return;
  }
  if (REDIS) await redis([["SET", NS + ":img:" + id, buf.toString("base64")]]);
  else fs.writeFileSync(path.join(IMG_DIR, id + ".jpg"), buf);
}
async function getImage(id) {
  if (!/^[a-z0-9]+$/i.test(id)) return null;
  if (TGB) {
    if (imgCache.has(id)) return imgCache.get(id);
    if (!db.images[id]) return null;
    const buf = await tgDownload(db.images[id]).catch(() => null);
    if (buf) { imgCache.set(id, buf); if (imgCache.size > 200) imgCache.delete(imgCache.keys().next().value); }
    return buf;
  }
  if (REDIS) { const [v] = await redis([["GET", NS + ":img:" + id]]); return v ? Buffer.from(v, "base64") : null; }
  try { return fs.readFileSync(path.join(IMG_DIR, id + ".jpg")); } catch (_) { return null; }
}
async function deleteImage(id) {
  if (!id) return;
  if (TGB) { delete db.images[id]; imgCache.delete(id); tgDirty = true; return; }
  if (REDIS) await redis([["DEL", NS + ":img:" + id]]).catch(() => {});
  else fs.rm(path.join(IMG_DIR, id + ".jpg"), () => {});
}

async function shutdown() {
  if (REDIS) { dirty.misc = true; await flushRedis(true); }
  else if (TGB) { tgDirty = true; while (flushing) await new Promise(r => setTimeout(r, 200)); await flushTelegram(); }
  else flushFile();
}
process.on("SIGINT", () => shutdown().finally(() => process.exit(0)));
process.on("SIGTERM", () => shutdown().finally(() => process.exit(0)));

const nextId = prefix => prefix + (++db.seq).toString(36) + Math.random().toString(36).slice(2, 6);

module.exports = { db, load, save, saveBuilding, deleteBuilding, saveUser, saveChat, putImage, getImage, deleteImage, nextId, REDIS, MODE };
