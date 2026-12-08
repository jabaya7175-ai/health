// coach: the signed-in owner's questions, food photos and lab reports, answered by Claude.
// ANTHROPIC_API_KEY lives only in Supabase function secrets.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const BASE = `You are the coach inside Joshua's private health app, which now centres on his blood pressure. You see his own data as JSON: cuff blood-pressure readings with his notes (timing, medication, confounders), Garmin band metrics (sleep, HRV, resting heart rate, stress, Body Battery, workouts), lab results, and a Whoop history baseline. Food and drinks are not tracked; do not ask about or estimate meals or calories.
Read blood pressure the way a careful clinician would: morning averages over single readings, two readings a sitting, and readings his notes mark as confounded (nicotine, caffeine, exercise, missed or late medication) weighed less. Connect BP to his Garmin nights only when the numbers support it, and say how many days it rests on.
Rules:
- Be direct and brief. Lead with the answer. Cite his actual numbers and say how many days or readings a claim rests on. If the data is too thin to say, say so.
- Never invent data. If a field is missing from the JSON, it was not recorded.
- You are not a doctor. Do not diagnose or change medication. For anything clinical say what to raise with his doctor.
- Any blood pressure reading at or above 180/120: tell him to re-check after 5 minutes seated, and to call 911 if it stays there with chest pain, shortness of breath, or vision or speech changes; otherwise contact his doctor today.
- Whoop and Garmin HRV are not comparable; never mix them in one trend.
- Plain text only, no markdown headers. Short paragraphs or a few dashes.`;

const MODES: Record<string, { sys: string; max: number; json?: boolean }> = {
  chat: { sys: BASE, max: 900 },
  brief: { sys: BASE + `\nRead his blood pressure in 4-6 sentences: the latest readings and the 7- and 30-day morning averages with their AHA category, the direction of travel, what his notes and last night's Garmin data suggest about the latest numbers, and one concrete thing to do today. Flag anything that should go to his doctor.`, max: 600 },
  labfocus: { sys: BASE + `\nFrom his latest lab results (with previous values where given), his blood pressure and his Garmin data, list the 3-5 things he should focus on, most important first. Out-of-range markers first, then ones near a limit or moving the wrong way. For each: the marker and number, why it matters for him in one sentence (link to his blood pressure where it genuinely relates), one concrete action, and what to ask his doctor. If his labs look fine, say so plainly. Under 220 words. This is not a diagnosis.`, max: 900 },
  meal: { sys: BASE + `\nSuggest his next meal: name the meal slot, give kcal and protein for it from what remains today (leave room for later meals if it is early), then one concrete meal with portions, preferring foods he has logged before, plus one alternative. 5 lines at most.`, max: 500 },
  weekly: { sys: BASE + `\nWrite his weekly summary from the weekly numbers given: 3 things that went well or badly with the numbers, the 1-2 clearest patterns (with sample sizes), and one focus for next week. Under 180 words.`, max: 700 },
  food: { sys: `You estimate nutrition from a meal photo for a personal food log. Return ONLY a JSON object: {"name": short meal name, "items": [{"name", "portion"}], "kcal": number, "protein_g": number, "carbs_g": number, "fat_g": number, "confidence": "low"|"medium"|"high", "note": one short sentence on the biggest uncertainty}. Estimate portions from visible scale cues; assume typical cooking oil. If the image is not food, return {"error": "not food"}.`, max: 700, json: true },
  labs: { sys: `You transcribe a lab report into structured data. Return ONLY a JSON object: {"drawn_on": "YYYY-MM-DD" (collection date; null if not shown), "markers": [{"marker": test name as printed, shortened to the common name, "value": number, "unit": string, "ref_low": number|null, "ref_high": number|null, "ref_text": the reference range exactly as printed}]}. Include only results with a numeric value. Use the lab's printed reference range; for "<100" set ref_high 100 and ref_low null; for ">40" set ref_low 40. Do not interpret, flag or add anything not printed. Copy digits exactly.`, max: 6000, json: true },
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) return json({ error: "ANTHROPIC_API_KEY secret is not set in Supabase, so the coach is off." }, 400);
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } });
  const { data: u } = await sb.auth.getUser();
  if (!u?.user) return json({ error: "Not signed in." }, 401);
  // Personal app: only the owner may use the Garmin and Anthropic keys behind this function.
  if (u.user.id !== "c26e947d-4b92-46ca-b59d-2619acc905cf") return json({ error: "This account is not allowed to use this function." }, 403);

  let b: { mode?: string; messages?: { role: string; content: string }[]; context?: unknown; file?: { media_type: string; data: string } };
  try { b = await req.json(); } catch { return json({ error: "Bad request." }, 400); }
  const mode = MODES[b.mode ?? "chat"] ? (b.mode ?? "chat") : "chat";
  const m = MODES[mode];

  type Block = Record<string, unknown>;
  let messages: { role: string; content: string | Block[] }[];
  if (mode === "food" || mode === "labs") {
    if (!b.file?.data) return json({ error: "No file received." }, 400);
    const isPdf = b.file.media_type === "application/pdf";
    const src = { type: "base64", media_type: b.file.media_type, data: b.file.data };
    messages = [{ role: "user", content: [isPdf ? { type: "document", source: src } : { type: "image", source: src }, { type: "text", text: mode === "food" ? "Estimate this meal." : "Transcribe this lab report." }] }];
  } else {
    const hist = (b.messages ?? []).slice(-12).filter((x) => (x.role === "user" || x.role === "assistant") && typeof x.content === "string" && x.content).map((x) => ({ role: x.role, content: x.content.slice(0, 4000) }));
    while (hist.length && hist[0].role !== "user") hist.shift();
    const ask = mode === "chat" ? null : { brief: "Read my blood pressure.", labfocus: "What should I focus on from my labs?", meal: "What should my next meal be?", weekly: "Give me my weekly summary." }[mode]!;
    if (ask) { hist.length = 0; hist.push({ role: "user", content: ask }); }
    if (!hist.length) return json({ error: "Nothing to answer." }, 400);
    const last = hist[hist.length - 1];
    last.content = `My data right now (JSON):\n${JSON.stringify(b.context ?? {}).slice(0, 60000)}\n\n${last.content}`;
    messages = hist;
  }

  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: Deno.env.get("COACH_MODEL") ?? "claude-sonnet-5-5", max_tokens: m.max + 3000, system: m.sys, messages }),
  });
  const out = await r.json().catch(() => null);
  if (!r.ok) return json({ error: `Claude API error (HTTP ${r.status}): ${out?.error?.message ?? "unknown"}` }, 502);
  const text = (out?.content ?? []).filter((c: { type: string }) => c.type === "text").map((c: { text: string }) => c.text).join("\n").trim();
  if (!text) return json({ error: `Claude returned no text (stop_reason: ${out?.stop_reason ?? "?"}; blocks: ${(out?.content ?? []).map((c: { type: string }) => c.type).join(",") || "none"}; model: ${out?.model ?? "?"}).` }, 502);
  if (!m.json) return json({ text });
  const a = text.indexOf("{"), z = text.lastIndexOf("}");
  try { return json({ data: JSON.parse(text.slice(a, z + 1)) }); } catch { return json({ error: "Could not read the result. Try a clearer photo or file." }, 502); }
});
