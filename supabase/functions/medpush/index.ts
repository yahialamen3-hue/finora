// Finora: push notice to Yahia's and his sister's phones when Mom's medicine is about to run out.
// The phones send only dates (lo = 3 days left, en = runs out) and their push address, under a group id
// made from their shared encrypted box. The pill count itself never leaves the phones.
// Push keys (VAPID) are made here on the first call and kept in table med_cfg; nothing to paste.
// Deploy with Verify JWT off. Called every morning by pg_cron (see medpush.sql).

const URL0 = Deno.env.get("SUPABASE_URL") || "";
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_SECRET_KEY") || "";
const SUBJ = "https://yahialamen3-hue.github.io/finora/";
const ORIGINS = ["https://yahialamen3-hue.github.io"];
const te = new TextEncoder();

const b64u = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const ub64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };

function db(path, o = {}) {
  const h = { apikey: KEY, "Content-Type": "application/json", ...(o.headers || {}) };
  if (KEY.startsWith("eyJ")) h.Authorization = "Bearer " + KEY;
  return fetch(URL0 + "/rest/v1/" + path, { ...o, headers: h });
}

async function vapid() {
  const r = await db("med_cfg?k=eq.vapid&select=v");
  const rows = r.ok ? await r.json() : [];
  if (rows.length) return JSON.parse(rows[0].v);
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const v = { pub: b64u(await crypto.subtle.exportKey("raw", kp.publicKey)), jwk: await crypto.subtle.exportKey("jwk", kp.privateKey) };
  await db("med_cfg", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates" }, body: JSON.stringify({ k: "vapid", v: JSON.stringify(v) }) });
  const again = await (await db("med_cfg?k=eq.vapid&select=v")).json(); // two first calls at once: both use the stored one
  return again.length ? JSON.parse(again[0].v) : v;
}

// RFC 8291 (aes128gcm) payload encryption + RFC 8292 VAPID header, WebCrypto only
async function encrypt(sub, text) {
  const ua = ub64u(sub.keys.p256dh), auth = ub64u(sub.keys.auth), salt = crypto.getRandomValues(new Uint8Array(16));
  const as = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPub = new Uint8Array(await crypto.subtle.exportKey("raw", as.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", ua, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, as.privateKey, 256));
  const hk = async (ikm, s, info, bits) => new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: s, info }, await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]), bits));
  const ikm = await hk(ecdh, auth, cat(te.encode("WebPush: info\0"), ua, asPub), 256);
  const cek = await hk(ikm, salt, te.encode("Content-Encoding: aes128gcm\0"), 128);
  const nonce = await hk(ikm, salt, te.encode("Content-Encoding: nonce\0"), 96);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, cat(te.encode(text), new Uint8Array([2]))));
  return cat(salt, new Uint8Array([0, 0, 16, 0]), new Uint8Array([65]), asPub, ct);
}

async function send(v, sub, obj) {
  const ep = new URL(sub.endpoint);
  const hd = b64u(te.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const cl = b64u(te.encode(JSON.stringify({ aud: ep.origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: SUBJ })));
  const pk = await crypto.subtle.importKey("jwk", v.jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = b64u(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pk, te.encode(hd + "." + cl)));
  const r = await fetch(sub.endpoint, {
    method: "POST",
    headers: { Authorization: `vapid t=${hd}.${cl}.${sig}, k=${v.pub}`, TTL: "86400", Urgency: "high", "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream" },
    body: await encrypt(sub, JSON.stringify(obj)),
  });
  return r.status;
}

const tday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Tripoli", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const dif = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / 864e5);
const msg = (days) => days <= 0 ? "دواء أمي خلص، لازم شريط جديد" : "دواء أمي قرب يكمل، يكفي " + (days === 1 ? "يوم واحد" : days === 2 ? "يومين" : days + " أيام");

async function deliver(v, rows, obj, today) {
  let n = 0;
  for (const x of rows) {
    let st = 0;
    try { st = await send(v, x.sub, typeof obj === "function" ? obj(x) : obj); } catch (_) { st = 0; }
    const ep = encodeURIComponent(x.ep);
    if (st === 404 || st === 410) await db("med_push?ep=eq." + ep, { method: "DELETE" });
    else if (st >= 200 && st < 300) { n++; if (today) await db("med_push?ep=eq." + ep, { method: "PATCH", body: JSON.stringify({ dn: today }) }); }
  }
  return n;
}

Deno.serve(async (req) => {
  const org = req.headers.get("origin") || "";
  const cors = { "Access-Control-Allow-Origin": ORIGINS.includes(org) ? org : ORIGINS[0], "Access-Control-Allow-Headers": "content-type, apikey, authorization", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Content-Type": "application/json" };
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  try {
    const v = await vapid();
    const b = req.method === "POST" ? await req.json().catch(() => ({})) : {};
    if (b.test && typeof b.test === "string") { // the app's test button: only devices of this group
      const rows = await (await db("med_push?g=eq." + encodeURIComponent(b.test) + "&select=ep,sub")).json();
      return new Response(JSON.stringify({ sent: await deliver(v, rows, { t: "Finora", b: "تجربة: إشعارات دواء أمي خدامة 🤍" }) }), { headers: cors });
    }
    if (b.run) { // daily from pg_cron
      const t = tday();
      const rows = await (await db(`med_push?lo=lte.${t}&en=gte.${t}&or=(dn.is.null,dn.lt.${t})&select=ep,sub,en`)).json();
      return new Response(JSON.stringify({ sent: await deliver(v, rows, (x) => ({ t: "Finora", b: msg(dif(x.en, t)) }), t) }), { headers: cors });
    }
    return new Response(JSON.stringify({ k: v.pub }), { headers: cors });
  } catch (e) {
    return new Response(JSON.stringify({ error: String(e && e.message || e) }), { status: 500, headers: cors });
  }
});
