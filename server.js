// AI Olam — Telegram Mini App + bot. Node 18+, no npm dependencies.
// Settings: see .env.example and README.md
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

// Load .env if present (simple KEY=VALUE lines)
try {
  for (const l of fs.readFileSync(path.join(__dirname, ".env"), "utf8").split(/\r?\n/)) {
    const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
} catch (_) {}

const { CFG, BUILDING_KINDS, YARD_ITEMS } = require("./lib/config");
const store = require("./lib/store");
const { db } = store;
const { tg, checkInitData, HOOK_SECRET } = require("./lib/tg");
const hub = require("./lib/hub");
const city = require("./lib/city");
const voice = require("./lib/voice");
const bot = require("./lib/bot");
const pricing = require("./lib/pricing");

const PUBLIC = path.join(__dirname, "public");
const SHELL = '<!doctype html><html lang="uz"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,user-scalable=no"></head><body>';

function readBody(req) {
  return new Promise((res, rej) => {
    let s = "";
    req.on("data", c => { s += c; if (s.length > 1200000) { rej(new Error("too big")); req.destroy(); } });
    req.on("end", () => { try { res(s ? JSON.parse(s) : {}); } catch (e) { rej(e); } });
  });
}
function send(req, res, code, obj) {
  const body = JSON.stringify(obj);
  const gz = body.length > 2048 && /gzip/.test(req.headers["accept-encoding"] || "");
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", ...(gz ? { "content-encoding": "gzip" } : {}) });
  res.end(gz ? zlib.gzipSync(body) : body);
}
function sessionUser(req) {
  return hub.userByToken(req.headers["x-session"]);
}
function loginUser(req) {
  const u = checkInitData(req.headers["x-init-data"]);
  if (u) return u;
  if (CFG.dev && req.headers["x-dev-user"]) {
    const id = +req.headers["x-dev-user"];
    if (id > 0) return { id, first_name: "Test " + id, username: "test" + id };
  }
  return null;
}

const routes = {
  "GET /api/config": () => ({
    ownerIg: CFG.ownerIg, maxFloors: CFG.maxFloors, extraBuilding: CFG.extraBuilding, plotCount: CFG.plotCount,
    maxBuildingsPerUser: CFG.maxBuildingsPerUser, floorTable: pricing.table(), kinds: BUILDING_KINDS, stageLimit: CFG.stageLimit,
    yardPrice: CFG.yardPrice, yardItems: YARD_ITEMS, adMinFloors: CFG.adMinFloors, monitorMinFloors: city.MONITOR_MIN, balloonPrices: CFG.balloonPrices, defaultAd: CFG.defaultAd, ownerContact: CFG.ownerContact,
  }),
  "GET /api/state": () => ({ buildings: db.buildings.map(city.publicBuilding), billboards: db.billboards || [], screens: db.screens || {}, balloons: city.balloonView(), chat: db.chat.slice(-80), online: hub.clients.size, voice: voice.view() }),
  "POST /api/session": (req) => {
    const u = loginUser(req);
    if (!u) throw new city.Fail("auth");
    const token = hub.createSession(u);
    return { token, me: { id: u.id, name: u.first_name, nick: city.userNick(u.id), admin: hub.isAdmin(u.id), owner: city.isOwner(u.id), username: u.username || null, stars: city.starsOf(u.id), refReward: city.refReward(), refLink: bot.refLink(u.id), banned: city.isBanned(u.id), mutedUntil: city.muteLeft(u.id) }, mine: city.ownedBy(u.id).map(city.publicBuilding) };
  },
  "POST /api/quote": (req, uid, body) => { const p = city.plan(uid, body); return { quote: withCredit(uid, p.quote) }; },
  "POST /api/build": async (req, uid, body) => {
    const p = city.plan(uid, body), q = withCredit(uid, p.quote);
    if (q.pay === 0) {
      const b = city.apply(uid, p, true);
      if (q.credit) city.addStars(uid, -q.credit);
      return { status: "built", building: city.publicBuilding(b), stars: city.starsOf(uid) };
    }
    const { link } = await bot.createBuildingInvoice(uid, body, p, q.credit);
    return { status: "invoice", stars: q.pay, credit: q.credit, link };
  },
  "POST /api/chat": (req, uid, body) => { city.postChat(uid, body.text); return { ok: true }; },
  "POST /api/chat/delete": (req, uid, body) => { city.deleteChat(uid, body.id); return { ok: true }; },
  "POST /api/voice/join": (req, uid) => voice.join(uid),
  "POST /api/voice/leave": (req, uid) => { voice.leave(uid); return { ok: true }; },
  "POST /api/voice/hand": (req, uid, body) => { voice.hand(uid, !!body.up); return { ok: true }; },
  "POST /api/voice/mic": (req, uid, body) => { voice.mic(uid, !!body.on); return { ok: true }; },
  "POST /api/voice/stepdown": (req, uid) => { voice.stepDown(uid); return { ok: true }; },
  "POST /api/voice/signal": (req, uid, body) => { voice.signal(uid, body.to, body.data); return { ok: true }; },
  "POST /api/admin/stage": (req, uid, body) => { voice.stage(uid, +body.uid, !!body.on); return { ok: true }; },
  "POST /api/admin/clear-ad": (req, uid, body) => { city.clearAd(uid, body.id); return { ok: true }; },
  "POST /api/owner/billboard": (req, uid, body) => ({ billboard: city.setBillboard(uid, body) }),
  "POST /api/owner/billboard/delete": (req, uid, body) => { city.deleteBillboard(uid, body.id); return { ok: true }; },
  "POST /api/admin/building": (req, uid, body) => { city.punishBuilding(uid, body.id, body.action, body.floors, body.reason); return { ok: true }; },
  "POST /api/admin/ban": (req, uid, body) => { city.setBan(uid, body.uid, body.on !== false, body.reason); return { ok: true }; },
  "POST /api/owner/screen": async (req, uid, body) => ({ screen: await city.setScreen(uid, body) }),
  "POST /api/balloon/book": async (req, uid, body) => {
    const k = await city.bookBalloon(uid, body);
    if (k.status === "paid") return { status: "booked", booking: k };
    if (k.stars > 0 && city.starsOf(uid) >= k.stars) {          // referral stars cover it
      city.addStars(uid, -k.stars);
      return { status: "booked", booking: city.confirmBalloon(k.id, "ref-stars"), fromCredit: true };
    }
    const link = await bot.createBalloonInvoice(k);
    return { status: "invoice", stars: k.stars, link, booking: { id: k.id, balloon: k.balloon, start: k.start, end: k.end } };
  },
  "POST /api/balloon/mine": (req, uid) => ({ bookings: city.myBookings(uid) }),
  "POST /api/admin/balloon-clear": (req, uid, body) => { city.clearBalloon(uid, body.balloon); return { ok: true }; },
  "POST /api/owner/balloons": (req, uid, body) => { city.setBalloons(uid, body); return { ok: true }; },
  "POST /api/owner/screen/delete": async (req, uid, body) => { await city.deleteScreen(uid, body.slot); return { ok: true }; },
  "POST /api/admin/mute": (req, uid, body) => ({ until: voice.mute(uid, +body.uid, Math.max(0, Math.min(10080, +body.minutes || 0))) }),
};
// Referral stars pay for as much of the price as they cover; the rest is a Telegram Stars invoice.
function withCredit(uid, q) {
  const credit = Math.min(city.starsOf(uid), q.stars);
  return { ...q, credit, pay: q.stars - credit };
}
const PUBLIC_ROUTES = new Set(["GET /api/config", "GET /api/state", "POST /api/session"]);
const ERR_CODES = { banned: 403, auth: 401, forbidden: 403, not_found: 404, taken: 409, slow: 429, muted: 403 };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  try {
    if (req.method === "POST" && url.pathname === "/tg/" + HOOK_SECRET) {
      const u = await readBody(req);
      res.writeHead(200); res.end("ok");
      bot.onUpdate(u).catch(e => console.error("update:", e));
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/events") {
      const u = hub.userByToken(url.searchParams.get("t"));
      return hub.openStream(req, res, u ? u.id : null);
    }
    const key = req.method + " " + url.pathname;
    const fn = routes[key];
    if (fn) {
      let uid = null;
      if (!PUBLIC_ROUTES.has(key)) { const u = sessionUser(req); if (!u) throw new city.Fail("auth"); uid = u.id; }
      const body = req.method === "POST" ? await readBody(req) : {};
      return send(req, res, 200, await fn(req, uid, body));
    }
    if (url.pathname.startsWith("/api/")) return send(req, res, 404, { error: "not_found" });
    if (req.method === "GET" && url.pathname.startsWith("/img/")) {
      const img = await store.getImage(url.pathname.slice(5).replace(/\.jpg$/, ""));
      if (!img) { res.writeHead(404); return res.end(); }
      const type = img[0] === 0x89 ? "image/png" : img[0] === 0x52 ? "image/webp" : "image/jpeg";
      res.writeHead(200, { "content-type": type, "cache-control": "public, max-age=86400" });
      return res.end(img);
    }
    if (url.pathname === "/health") { res.writeHead(200); return res.end("ok · saqlash: " + (store.MODE === "fayl" ? "fayl (vaqtinchalik!)" : store.MODE) + " · binolar: " + db.buildings.length); }
    // static files
    let file = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
    const full = path.join(PUBLIC, path.normalize(file));
    if (!full.startsWith(PUBLIC + path.sep) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); return res.end("Topilmadi"); }
    const ext = path.extname(full);
    const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon" };
    res.writeHead(200, { "content-type": types[ext] || "application/octet-stream", "cache-control": ext === ".html" ? "no-cache" : "max-age=3600" });
    if (ext === ".html") return res.end(SHELL + fs.readFileSync(full, "utf8") + "</body></html>");
    fs.createReadStream(full).pipe(res);
  } catch (e) {
    if (e instanceof city.Fail) {
      const { message, stack, ...extra } = e;
      return send(req, res, ERR_CODES[e.code] || 400, { error: e.code, ...extra });
    }
    console.error(e);
    send(req, res, 500, { error: "server" });
  }
});

store.load().then(() => server.listen(CFG.port, onListen)).catch(e => { console.error("Ma'lumotlarni yuklab bo'lmadi:", e.message); process.exit(1); });
async function onListen() {
  console.log(`AI Olam: http://localhost:${CFG.port}  dev=${CFG.dev}  binolar=${db.buildings.length}`);
  if (!CFG.adminIds.length) console.log("Diqqat: ADMIN_IDS berilmagan — chat moderatsiyasi va Stars buyurtmalarini tasdiqlash ishlamaydi.");
  if (CFG.token && CFG.publicUrl) {
    try {
      await tg("setWebhook", { url: `${CFG.publicUrl}/tg/${HOOK_SECRET}`, allowed_updates: ["message", "callback_query", "pre_checkout_query"] });
      await tg("setChatMenuButton", { menu_button: { type: "web_app", text: "AI OLAM", web_app: { url: CFG.publicUrl + "/" } } });
      await tg("setMyCommands", { commands: [{ command: "start", description: "Bosh menyu" }] });
      await bot.init();
      console.log("Bot ulandi: webhook va menyu tugmasi o'rnatildi.");
    } catch (e) { console.error("Telegram sozlash xatosi:", e.message); }
  } else console.log("BOT_TOKEN yoki PUBLIC_URL yo'q: bot ulanmagan, faqat sayt ishlaydi.");
}
