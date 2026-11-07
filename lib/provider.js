"use strict";
// Stars delivery provider. Three modes:
//   manual – the bot asks the admin to send the Stars by hand (e.g. via Fragment) and press "Yuborildi".
//   smm    – an SMM panel with the standard ".../api/v2" API (smmupper.com and most other panels):
//            POST key, action=add, service=<Stars service ID>, link=<recipient>, quantity=<stars>
//   http   – any other JSON API: POST url, Authorization: Bearer key, {username, quantity, order_id}
// URL, key and service ID are set from the bot's admin panel (they win over .env).
const { CFG } = require("./config");
const { db } = require("./store");

const conf = () => {
  const st = db.settings || {};
  const url = st.starsApiUrl || CFG.starsApiUrl, key = st.starsApiKey || CFG.starsApiKey;
  const smm = !!url && (/\/api\/v2\/?$/.test(url) || st.starsApiType === "smm");
  return {
    url, key, smm,
    service: st.starsServiceId || process.env.STARS_SERVICE_ID || "",
    linkFmt: st.starsLinkFmt || process.env.STARS_LINK_FORMAT || "@{username}",
    mode: url && key ? (smm ? "smm" : "http") : CFG.starsProvider,
  };
};

async function call(url, init) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 30000);
  try {
    const r = await fetch(url, { ...init, signal: ctrl.signal });
    let json = null; try { json = await r.json(); } catch (_) {}
    return { httpOk: r.ok, status: r.status, json };
  } catch (e) {
    return { httpOk: false, json: null, error: e.name === "AbortError" ? "javob kelmadi (30s)" : e.message };
  } finally { clearTimeout(t); }
}

// SMM panel API v2: form-encoded POST
function smm(params) {
  const c = conf();
  return call(c.url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ key: c.key, ...params }).toString(),
  });
}

// Returns {ok:true, ref, pending?}, {manual:true} or {ok:false, error}
async function sendStars({ username, quantity, orderId }) {
  const c = conf();
  if (c.mode === "smm") {
    if (!c.service) return { ok: false, error: "Admin panelda Stars xizmati ID raqami kiritilmagan" };
    const link = c.linkFmt.replace("{username}", username);
    const r = await smm({ action: "add", service: String(c.service), link, quantity: String(quantity) });
    if (r.json && r.json.order) return { ok: true, ref: String(r.json.order), pending: true };
    return { ok: false, error: (r.json && r.json.error) || r.error || "HTTP " + r.status };
  }
  if (c.mode !== "http") return { manual: true };
  if (!c.url || !c.key) return { ok: false, error: "API manzili yoki kaliti berilmagan" };
  const r = await call(c.url, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + c.key },
    body: JSON.stringify({ username, quantity, order_id: orderId }),
  });
  const j = r.json;
  if (r.httpOk && j && (j.ok === true || j.success === true || j.status === "success" || j.status === "ok"))
    return { ok: true, ref: j.id || j.transaction_id || j.ref || null };
  return { ok: false, error: (j && (j.error || j.message)) || r.error || "HTTP " + r.status };
}

// Panel order status: "Pending" | "In progress" | "Processing" | "Completed" | "Partial" | "Canceled"
async function orderStatus(ref) {
  if (conf().mode !== "smm") return null;
  const r = await smm({ action: "status", order: String(ref) });
  return r.json && r.json.status ? r.json : null;
}

// For the admin panel's "test" button
async function check() {
  const c = conf();
  if (c.mode !== "smm") return { ok: false, error: c.mode === "http" ? "Bu turdagi API uchun tekshiruv yo'q" : "API ulanmagan" };
  const r = await smm({ action: "balance" });
  if (r.json && r.json.balance != null) {
    let service = null;
    if (c.service) {
      const s = await smm({ action: "services" });
      if (Array.isArray(s.json)) service = s.json.find(x => String(x.service) === String(c.service)) || false;
    }
    return { ok: true, balance: r.json.balance, currency: r.json.currency || "", service };
  }
  return { ok: false, error: (r.json && r.json.error) || r.error || "HTTP " + r.status };
}

module.exports = { sendStars, orderStatus, check, conf };
