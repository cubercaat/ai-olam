"use strict";
// Storage. Two modes:
//  * File (default): data/db.json on disk. Good for a VPS.
//  * Upstash Redis (UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN): for free hosts like Render,
//    whose disk is wiped on every restart. Buildings and users are stored one record per key,
//    so only what changed is sent (keeps within the free 500K commands / 10 GB per month).
const fs = require("fs");
const path = require("path");

const DATA_DIR = path.join(__dirname, "..", "data");
const FILE = path.join(DATA_DIR, "db.json");
const IMG_DIR = path.join(DATA_DIR, "img");
const R_URL = (process.env.UPSTASH_REDIS_REST_URL || "").replace(/\/$/, "");
const R_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || "";
const REDIS = !!(R_URL && R_TOKEN);
const NS = process.env.REDIS_PREFIX || "aiolam";

const db = {
  buildings: [], orders: {}, starOrders: {}, chat: [], mutes: {}, bans: {}, users: {},
  billboards: [], screens: {}, balloons: [], balloonBookings: [], settings: {}, supportMap: {}, topups: {}, nextPlot: 0, seq: 0,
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

/* ---------------- load ---------------- */
async function load() {
  fs.mkdirSync(IMG_DIR, { recursive: true });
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

const save = () => (REDIS ? (dirty.misc = true) : fileSave());
const saveBuilding = id => (REDIS ? dirty.b.add(id) : fileSave());
const deleteBuilding = id => (REDIS ? (dirty.b.delete(id), dirty.bDel.add(id)) : fileSave());
const saveUser = id => (REDIS ? dirty.u.add(id) : fileSave());
const saveChat = () => (REDIS ? (dirty.chat = true) : fileSave());

/* ---------------- images (wall screens) ---------------- */
async function putImage(id, buf) {
  if (REDIS) await redis([["SET", NS + ":img:" + id, buf.toString("base64")]]);
  else fs.writeFileSync(path.join(IMG_DIR, id + ".jpg"), buf);
}
async function getImage(id) {
  if (!/^[a-z0-9]+$/i.test(id)) return null;
  if (REDIS) { const [v] = await redis([["GET", NS + ":img:" + id]]); return v ? Buffer.from(v, "base64") : null; }
  try { return fs.readFileSync(path.join(IMG_DIR, id + ".jpg")); } catch (_) { return null; }
}
async function deleteImage(id) {
  if (!id) return;
  if (REDIS) await redis([["DEL", NS + ":img:" + id]]).catch(() => {});
  else fs.rm(path.join(IMG_DIR, id + ".jpg"), () => {});
}

async function shutdown() {
  if (REDIS) { dirty.misc = true; await flushRedis(true); } else flushFile();
}
process.on("SIGINT", () => shutdown().finally(() => process.exit(0)));
process.on("SIGTERM", () => shutdown().finally(() => process.exit(0)));

const nextId = prefix => prefix + (++db.seq).toString(36) + Math.random().toString(36).slice(2, 6);

module.exports = { db, load, save, saveBuilding, deleteBuilding, saveUser, saveChat, putImage, getImage, deleteImage, nextId, REDIS };
