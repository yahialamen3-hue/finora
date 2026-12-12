// Finora receipt reader: photo (base64 JPEG) -> {shop,date,time,total,items}
// Uses the Gemini API (free tier). Key: Supabase secret GEMINI_API_KEY (never in this repo).
// Deploy: supabase functions deploy receipt --no-verify-jwt

const ORIGINS = ["https://yahialamen3-hue.github.io"];
const MAX_B64 = 1_500_000; // ~1.1 MB image
const PER_HOUR = 30; // per device, per running instance
// Fast model first; the stronger one only when the fast reading doesn't check out.
// model, thinking level, time limit (ms). Total stays under the app's 25s limit.
const MODELS: [string, string, number][] = [["gemini-3.5-flash-lite", "minimal", 8_000], ["gemini-3.8-flash", "low", 14_000]];
const KEY = Deno.env.get("GEMINI_API_KEY") || "";
const hits = new Map<string, number[]>();

const NUM = { type: "NUMBER" }, STR = { type: "STRING" };
const schema = {
  type: "OBJECT",
  required: ["shop", "date", "time", "total", "items"],
  propertyOrdering: ["shop", "date", "time", "total", "items"],
  properties: {
    shop: STR,
    date: { type: "STRING", description: "YYYY-MM-DD or empty" },
    time: { type: "STRING", description: "HH:MM or empty" },
    total: { type: "NUMBER", description: "amount paid, 0 if not found" },
    items: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        required: ["n", "q", "p", "t"],
        propertyOrdering: ["n", "q", "p", "t"],
        properties: { n: STR, q: NUM, p: NUM, t: NUM },
      },
    },
  },
};

const PROMPT =
  "This is a photo of a shop receipt (often Arabic, from Libya). Read it and return: shop name as printed, " +
  "date (YYYY-MM-DD) and time (HH:MM) if printed, the final total paid, and every item line with its full name " +
  "exactly as printed (join names that wrap onto a second line), quantity q, unit price p and line total t. " +
  "Use empty strings or 0 for anything you cannot read. If the image is not a receipt, return total 0 and no items.";

function cors(origin: string | null) {
  return {
    "Access-Control-Allow-Origin": origin && ORIGINS.includes(origin) ? origin : ORIGINS[0],
    "Access-Control-Allow-Headers": "content-type, apikey, authorization, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
  };
}

// deno-lint-ignore no-explicit-any
function clean(j: any) {
  const n = (v: unknown) => (Number.isFinite(+(v as number)) ? +(v as number) : 0);
  const s = (v: unknown) => String(v ?? "").slice(0, 80);
  const items = Array.isArray(j?.items) ? j.items.slice(0, 60) : [];
  return {
    shop: s(j?.shop), date: s(j?.date), time: s(j?.time), total: n(j?.total),
    // deno-lint-ignore no-explicit-any
    items: items.map((x: any) => ({ n: s(x?.n), q: n(x?.q), p: n(x?.p), t: n(x?.t) })),
  };
}

async function ask(model: string, level: string, ms: number, img: string) {
  return await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "x-goog-api-key": KEY, "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ inline_data: { mime_type: "image/jpeg", data: img } }, { text: PROMPT }] }],
      generationConfig: { responseMimeType: "application/json", responseSchema: schema, temperature: 0, thinkingConfig: { thinkingLevel: level } },
    }),
    signal: AbortSignal.timeout(ms),
  });
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");
  const h = { ...cors(origin), "Content-Type": "application/json" };
  if (req.method === "OPTIONS") return new Response(null, { headers: h });
  const out = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s, headers: h });
  if (req.method !== "POST" || !origin || !ORIGINS.includes(origin)) return out(403, { error: "forbidden" });
  if (!KEY) return out(503, { error: "no key" });

  let body: { img?: string; dev?: string };
  try { body = await req.json(); } catch { return out(400, { error: "bad json" }); }
  const img = String(body.img || "");
  if (!img || img.length > MAX_B64 || !/^[A-Za-z0-9+/=]+$/.test(img)) return out(400, { error: "bad image" });

  const dev = String(body.dev || req.headers.get("x-forwarded-for") || "x").slice(0, 64);
  const now = Date.now(), list = (hits.get(dev) || []).filter((t) => now - t < 3_600_000);
  if (list.length >= PER_HOUR) return out(429, { error: "too many" });
  list.push(now); hits.set(dev, list);

  // a reading is good when there is a total and the items (if any) add up to it
  // deno-lint-ignore no-explicit-any
  const good = (c: any) => c.total > 0 && (!c.items.length || Math.abs(c.items.reduce((a: number, x: any) => a + x.t, 0) - c.total) < 0.011);
  // deno-lint-ignore no-explicit-any
  let best: any = null;
  for (const [model, level, ms] of MODELS) {
    let r: Response;
    try { r = await ask(model, level, ms, img); } catch (e) { console.error(model, e); continue; }
    if (!r.ok) { console.error(model, r.status, (await r.text()).slice(0, 300)); continue; }
    try {
      const j = await r.json();
      if (j?.promptFeedback?.blockReason) return out(422, { error: "blocked" });
      // deno-lint-ignore no-explicit-any
      const txt = (j?.candidates?.[0]?.content?.parts || []).map((p: any) => p.text || "").join("");
      if (!txt) { console.error(model, "empty"); continue; }
      const c = clean(JSON.parse(txt));
      if (good(c)) return out(200, c);
      if (c.total > 0 || !best) best = c; // the later, stronger reading wins
    } catch (e) { console.error(model, e); continue; }
  }
  return best ? out(200, best) : out(502, { error: "ai failed" });
});
