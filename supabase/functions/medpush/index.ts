// Finora: push notice to Yahia's and his sister's phones when Mom's medicine is about to run out,
// to Buthaina's phone for her daily message (morning) and the cat (evening), general text only,
// to the other phone of the cat chat on each new message ("you have a message", never its words),
// and to every user who keeps it on: an end-of-day reminder to log expenses at their chosen hour.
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
const thour = () => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Tripoli", hour: "2-digit", hourCycle: "h23" }).format(new Date()));
const dif = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / 864e5);
const msg = (days) => days <= 0 ? "دواء أمي خلص، لازم شريط جديد" : "دواء أمي قرب يكمل، يكفي " + (days === 1 ? "يوم واحد" : days === 2 ? "يومين" : days + " أيام");

async function deliver(v, rows, obj, today, tb = "med_push", col = "dn") {
  let n = 0;
  for (const x of rows) {
    let st = 0;
    try { st = await send(v, x.sub, typeof obj === "function" ? obj(x) : obj); } catch (_) { st = 0; }
    const ep = encodeURIComponent(x.ep);
    if (st === 404 || st === 410) await db(tb + "?ep=eq." + ep, { method: "DELETE" });
    else if (st >= 200 && st < 300) { n++; if (today) await db(tb + "?ep=eq." + ep, { method: "PATCH", body: JSON.stringify({ [col]: today }) }); }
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
    if (b.mtest && typeof b.mtest === "string") { // Buthaina's test button: only her own phone
      const rows = await (await db("msg_push?ep=eq." + encodeURIComponent(b.mtest) + "&select=ep,sub")).json();
      return new Response(JSON.stringify({ sent: await deliver(v, rows, { t: "Finora", b: "تجربة: الإشعارات خدامة 🤍", g: "fbz" }, null, "msg_push") }), { headers: cors });
    }
    if (b.run) { // daily 09:00 Tripoli from pg_cron: medicine + Buthaina's daily message
      const t = tday();
      const rows = await (await db(`med_push?lo=lte.${t}&en=gte.${t}&or=(dn.is.null,dn.lt.${t})&select=ep,sub,en`)).json();
      const sent = await deliver(v, rows, (x) => ({ t: "Finora", b: msg(dif(x.en, t)) }), t);
      const ms = await (await db(`msg_push?or=(da.is.null,da.lt.${t})&select=ep,sub`)).json();
      const mm = await deliver(v, Array.isArray(ms) ? ms : [], { t: "Finora", b: "رسالة اليوم من يحيى وصلت 🤍", g: "fbz" }, t, "msg_push", "da");
      return new Response(JSON.stringify({ sent, msg: mm }), { headers: cors });
    }
    if (b.ev) { // every hour from pg_cron: end-of-day reminder at each user's hour, the cat at 19:00 Tripoli
      const t = tday(), h = thour(), arr = async (q) => { const r = await (await db(q)).json(); return Array.isArray(r) ? r : []; };
      const ev = await deliver(v, await arr(`day_push?hr=eq.${h}&or=(dd.is.null,dd.lt.${t})&select=ep,sub,en`),
        (x) => x.en ? { t: "Finora", b: "📝 Logged today's expenses? It takes a minute", g: "fev" } : { t: "Finora", b: "📝 سجلت مصاريف اليوم؟ خذ دقيقة وسجلهم", g: "fev" }, t, "day_push", "dd");
      const ct = h === 19 ? await deliver(v, await arr(`msg_push?or=(dp.is.null,dp.lt.${t})&select=ep,sub`), { t: "Finora", b: "🐈 القط عنده كلام ليك، تعالي شوفيه", g: "fcat" }, t, "msg_push", "dp") : 0;
      return new Response(JSON.stringify({ h, ev, cat: ct }), { headers: cors });
    }
    if (typeof b.cm === "string" && /^[0-9a-f]{64}$/.test(b.cm)) { // a new message in the cat chat: the other phone(s) of that chat, text only
      let q = "chat_push?g=eq." + b.cm + "&select=ep,sub,w";
      if (typeof b.ep === "string" && b.ep) q += "&ep=neq." + encodeURIComponent(b.ep);
      const r = await (await db(q)).json();
      const txt = (x) => x.w === 1 ? "💌 يحيى بعتلك رسالة" : x.w === 2 ? "💌 بثينة بعتتلك رسالة" : "💌 عندك رسالة جديدة";
      return new Response(JSON.stringify({ sent: await deliver(v, Array.isArray(r) ? r : [], (x) => ({ t: "Finora", b: txt(x), g: "fch" }), null, "chat_push") }), { headers: cors });
    }
    if (b.etest && typeof b.etest === "string") { // settings test button: only that phone
      const rows = await (await db("day_push?ep=eq." + encodeURIComponent(b.etest) + "&select=ep,sub,en")).json();
      return new Response(JSON.stringify({ sent: await deliver(v, rows, (x) => ({ t: "Finora", b: x.en ? "Test: notifications work 🤍" : "تجربة: الإشعارات خدامة 🤍", g: "fev" }), null, "day_push") }), { headers: cors });
    }
    return new Response(JSON.stringify({ k: v.pub }), { headers: cors });
  } catch (e) {
    return new Response(JSON.stringify({ error: String(e && e.message || e) }), { status: 500, headers: cors });
  }
});
