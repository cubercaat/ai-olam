"use strict";
// Stars delivery provider. Fill this in with your provider's API (the one
// you get the API key from). Two modes:
//   STARS_PROVIDER=manual  – the bot asks the admin to send the Stars by hand
//                            (e.g. via Fragment) and press "Yuborildi".
//   STARS_PROVIDER=http    – the bot calls STARS_API_URL automatically.
//
// IMPORTANT: every provider has its own request format. Check their docs and
// adjust `buildRequest` and `isSuccess` below. The default sends:
//   POST STARS_API_URL
//   Authorization: Bearer STARS_API_KEY
//   {"username":"durov","quantity":50,"order_id":"s12ab"}
const { CFG } = require("./config");
const { db } = require("./store");
// Settings saved from the bot's admin panel win over .env
const conf = () => {
  const st = db.settings || {};
  const url = st.starsApiUrl || CFG.starsApiUrl, key = st.starsApiKey || CFG.starsApiKey;
  return { url, key, mode: (st.starsApiUrl && st.starsApiKey) ? "http" : CFG.starsProvider };
};

function buildRequest({ username, quantity, orderId }) {
  return {
    url: conf().url,
    init: {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + conf().key },
      body: JSON.stringify({ username, quantity, order_id: orderId }),
    },
  };
}
function isSuccess(httpOk, json) {
  return httpOk && json && (json.ok === true || json.success === true || json.status === "success" || json.status === "ok");
}

// Returns {ok:true, ref}, {manual:true} or {ok:false, error}
async function sendStars({ username, quantity, orderId }) {
  const c = conf();
  if (c.mode !== "http") return { manual: true };
  if (!c.url || !c.key) return { ok: false, error: "STARS_API_URL yoki STARS_API_KEY berilmagan" };
  const { url, init } = buildRequest({ username, quantity, orderId });
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 30000);
  try {
    const r = await fetch(url, { ...init, signal: ctrl.signal });
    let json = null; try { json = await r.json(); } catch (_) {}
    if (isSuccess(r.ok, json)) return { ok: true, ref: (json && (json.id || json.transaction_id || json.ref)) || null };
    return { ok: false, error: (json && (json.error || json.message)) || "HTTP " + r.status };
  } catch (e) {
    return { ok: false, error: e.name === "AbortError" ? "javob kelmadi (30s)" : e.message };
  } finally { clearTimeout(t); }
}

module.exports = { sendStars, conf };
