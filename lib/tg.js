"use strict";
const crypto = require("crypto");
const { CFG } = require("./config");

async function tg(method, body) {
  if (!CFG.token) throw new Error("BOT_TOKEN yo'q");
  const r = await fetch(`https://api.telegram.org/bot${CFG.token}/${method}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}),
  });
  const j = await r.json();
  if (!j.ok) throw new Error(method + ": " + j.description);
  return j.result;
}
// Fire-and-forget variant: never throws, logs instead.
const tgSafe = (method, body) => tg(method, body).catch(e => { console.error("tg", e.message); return null; });

function checkInitData(initData) {
  if (!initData || !CFG.token) return null;
  const p = new URLSearchParams(initData);
  const hash = p.get("hash");
  if (!hash) return null;
  p.delete("hash");
  const dcs = [...p.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => k + "=" + v).join("\n");
  const secret = crypto.createHmac("sha256", "WebAppData").update(CFG.token).digest();
  const calc = crypto.createHmac("sha256", secret).update(dcs).digest("hex");
  if (calc.length !== hash.length || !crypto.timingSafeEqual(Buffer.from(calc), Buffer.from(hash))) return null;
  if (Date.now() / 1000 - (+p.get("auth_date") || 0) > 86400) return null;
  try { return JSON.parse(p.get("user")); } catch (_) { return null; }
}

const HOOK_SECRET = crypto.createHash("sha256").update("hook:" + CFG.token).digest("hex").slice(0, 32);

module.exports = { tg, tgSafe, checkInitData, HOOK_SECRET };
