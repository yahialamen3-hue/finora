// Finora receipt reader: photo (base64 JPEG) -> {shop,date,time,total,items}
// Key: Supabase secret ANTHROPIC_API_KEY (never in this repo).
// Deploy: supabase functions deploy receipt --no-verify-jwt
import Anthropic from "npm:@anthropic-ai/sdk";

const ORIGINS = ["https://yahialamen3-hue.github.io"];
const MAX_B64 = 1_500_000; // ~1.1 MB image
const PER_HOUR = 30; // per device, per running instance
const hits = new Map<string, number[]>();

const client = new Anthropic({ apiKey: Deno.env.get("ANTHROPIC_API_KEY") });

const schema = {
  type: "object",
  additionalProperties: false,
  required: ["shop", "date", "time", "total", "items"],
  properties: {
    shop: { type: "string" },
    date: { type: "string", description: "YYYY-MM-DD or empty" },
    time: { type: "string", description: "HH:MM or empty" },
    total: { type: "number", description: "amount paid, 0 if not found" },
    items: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["n", "q", "p", "t"],
        properties: {
          n: { type: "string" },
          q: { type: "number" },
          p: { type: "number" },
          t: { type: "number" },
        },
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

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");
  const h = { ...cors(origin), "Content-Type": "application/json" };
  if (req.method === "OPTIONS") return new Response(null, { headers: h });
  const out = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s, headers: h });
  if (req.method !== "POST" || !origin || !ORIGINS.includes(origin)) return out(403, { error: "forbidden" });

  let body: { img?: string; dev?: string };
  try { body = await req.json(); } catch { return out(400, { error: "bad json" }); }
  const img = String(body.img || "");
  if (!img || img.length > MAX_B64 || !/^[A-Za-z0-9+/=]+$/.test(img)) return out(400, { error: "bad image" });

  const dev = String(body.dev || req.headers.get("x-forwarded-for") || "x").slice(0, 64);
  const now = Date.now(), list = (hits.get(dev) || []).filter((t) => now - t < 3_600_000);
  if (list.length >= PER_HOUR) return out(429, { error: "too many" });
  list.push(now); hits.set(dev, list);

  try {
    const r = await client.beta.messages.create({
      model: "claude-opus-5-5",
      max_tokens: 4000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low", format: { type: "json_schema", schema } },
      messages: [{
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/jpeg", data: img } },
          { type: "text", text: PROMPT },
        ],
      }],
    } as any);
    if (r.stop_reason === "refusal") return out(422, { error: "refused" });
    const txt = r.content.find((b: any) => b.type === "text") as any;
    return out(200, JSON.parse(txt?.text || "{}"));
  } catch (e) {
    console.error(e);
    return out(502, { error: "ai failed" });
  }
});
