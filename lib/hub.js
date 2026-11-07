"use strict";
// Sessions (token per Telegram user) and live event streams (SSE).
const crypto = require("crypto");
const { CFG } = require("./config");
const { db, saveUser } = require("./store");

const sessions = new Map();   // token -> {user, exp}
const clients = new Set();    // {res, uid}
const listeners = { disconnect: [] };

function createSession(user) {
  const token = crypto.randomBytes(24).toString("hex");
  sessions.set(token, { user, exp: Date.now() + 24 * 3600e3 });
  const u = db.users[user.id] || {};
  db.users[user.id] = { ...u, name: user.first_name || u.name || "Mehmon", username: user.username || u.username || null };
  saveUser(user.id);
  return token;
}
function userByToken(token) {
  const s = token && sessions.get(token);
  if (!s) return null;
  if (s.exp < Date.now()) { sessions.delete(token); return null; }
  return s.user;
}
setInterval(() => { const now = Date.now(); for (const [k, s] of sessions) if (s.exp < now) sessions.delete(k); }, 3600e3).unref();

const isAdmin = id => CFG.adminIds.includes(+id);

function openStream(req, res, uid) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" });
  res.write("retry: 3000\n\n");
  const c = { res, uid };
  clients.add(c);
  broadcast("online", { n: clients.size });
  req.on("close", () => {
    clients.delete(c);
    broadcast("online", { n: clients.size });
    if (uid && ![...clients].some(x => x.uid === uid)) listeners.disconnect.forEach(fn => fn(uid));
  });
}
function line(type, data) { return `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`; }
function broadcast(type, data) { const l = line(type, data); for (const c of clients) c.res.write(l); }
function sendTo(uid, type, data) { const l = line(type, data); for (const c of clients) if (c.uid === uid) c.res.write(l); }
const isOnline = uid => [...clients].some(c => c.uid === uid);

setInterval(() => { for (const c of clients) c.res.write(": ping\n\n"); }, 20000).unref();

module.exports = { createSession, userByToken, isAdmin, openStream, broadcast, sendTo, isOnline, clients, listeners };
