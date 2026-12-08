// garmin-sync: pulls the signed-in owner's Garmin Personal API data into Supabase.
// The Garmin key lives only in the function secret GARMIN_API_KEY (set in the
// Supabase dashboard); it is never sent to the browser or stored in code.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const GARMIN = "https://personal.connectapi.garmin.com";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const ymd = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (s: string, n: number) => { const d = new Date(s + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };

// Find the first numeric value under any of the given keys, searching nested objects.
function pick(obj: unknown, keys: string[], depth = 0): number | null {
  if (!obj || typeof obj !== "object" || depth > 4) return null;
  const o = obj as Record<string, unknown>;
  for (const k of keys) { const v = o[k]; if (typeof v === "number" && Number.isFinite(v) && v >= 0) return v; }
  for (const v of Object.values(o)) { if (v && typeof v === "object" && !Array.isArray(v)) { const r = pick(v, keys, depth + 1); if (r != null) return r; } }
  return null;
}
const asList = (b: unknown): Record<string, unknown>[] => {
  if (Array.isArray(b)) return b as Record<string, unknown>[];
  if (b && typeof b === "object") {
    for (const k of ["data", "hrvSummaries", "dailySleepSummaries", "summaries", "activities", "items"]) {
      const v = (b as Record<string, unknown>)[k]; if (Array.isArray(v)) return v as Record<string, unknown>[];
    }
  }
  return [];
};
const dateOf = (r: Record<string, unknown>) => String(r.calendarDate ?? r.calendar_date ?? r.date ?? "").slice(0, 10);
const localTs = (v: unknown) => {
  if (typeof v === "number") return new Date(v).toISOString().slice(0, 19).replace("T", " "); // Garmin "local" epoch ms
  if (typeof v === "string" && v) return v.slice(0, 19).replace("T", " ");
  return null;
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const apiKey = Deno.env.get("GARMIN_API_KEY")?.trim();
  if (!apiKey) return json({ error: "GARMIN_API_KEY secret is not set in Supabase." }, 400);

  const auth = req.headers.get("Authorization") ?? "";
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } } });
  const { data: u } = await sb.auth.getUser();
  if (!u?.user) return json({ error: "Not signed in." }, 401);
  // Personal app: only the owner may use the Garmin and Anthropic keys behind this function.
  if (u.user.id !== "c26e947d-4b92-46ca-b59d-2619acc905cf") return json({ error: "This account is not allowed to use this function." }, 403);

  let days = 7, given = "", clientToken = false;
  try {
    const b = await req.json();
    days = Math.min(365, Math.max(1, Number(b?.days) || 7));
    given = typeof b?.token === "string" ? b.token : "";
    clientToken = b?.clientToken === true;
  } catch { /* default */ }
  const end = ymd(new Date()), start = addDays(end, -(days - 1));
  const report: Record<string, string> = {};
  const errs0: string[] = [];

  // 1. Access token. Garmin's tokens last 24 hours, so one is kept (server-side only) and reused instead of
  //    asking for a new one on every sync. After a failure the function waits before asking Garmin again.
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: saved } = await admin.from("garmin_auth").select("*").eq("owner", u.user.id).maybeSingle();
  const now = Date.now();
  const WAIT_MIN = 10;
  async function freshToken(): Promise<{ token?: string; error?: string }> {
    const tr = await fetch(`${GARMIN}/personalapitoken-service/personal-api/personal-api-key/token`, { method: "POST", headers: { Authorization: `ApiKey ${apiKey}` } });
    const body = (await tr.text()).trim();
    if (!tr.ok) {
      const hint = tr.status === 401 || tr.status === 403 ? "Garmin rejected the API key; it may have been replaced or revoked."
        : tr.status === 429 ? "Garmin says too many requests."
        : tr.status >= 500 ? "Garmin refused the request from the sync server; it has done this to cloud hosts since Dec 3. Get the token from the iPhone app instead." : "";
      // Tell a general Garmin failure from one tied to this key: ask once with a key that cannot be valid.
      let probe = "";
      if (tr.status >= 500) {
        try { const pr = await fetch(`${GARMIN}/personalapitoken-service/personal-api/personal-api-key/token`, { method: "POST", headers: { Authorization: "ApiKey invalid-probe-key" } }); await pr.body?.cancel(); probe = ` [probe: a made-up key gets HTTP ${pr.status}]`; } catch { probe = " [probe: no answer]"; }
      }
      const msg = `Garmin token request failed (HTTP ${tr.status}). ${hint} ${body.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").slice(0, 160)}`.trim() + probe;
      await admin.from("garmin_auth").upsert({ owner: u.user.id, token: null, token_expires: null, last_fail: new Date().toISOString(), last_fail_msg: msg, updated_at: new Date().toISOString() });
      return { error: msg };
    }
    return await keep(body);
  }
  // Store a token (Garmin returns it as plain text) with its expiry, read from the JWT when possible.
  async function keep(text: string): Promise<{ token: string }> {
    const t = text.trim().replace(/^"|"$/g, "");
    let exp = Date.now() + 23 * 3600 * 1000;
    try { const p = JSON.parse(atob(t.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))); if (p.exp) exp = p.exp * 1000; } catch { /* not a readable JWT: assume 23 hours */ }
    await admin.from("garmin_auth").upsert({ owner: u.user.id, token: t, token_expires: new Date(exp).toISOString(), last_fail: null, last_fail_msg: null, updated_at: new Date().toISOString() });
    return { token: t };
  }
  let token: string | undefined = saved?.token && saved.token_expires && new Date(saved.token_expires).getTime() - now > 10 * 60 * 1000 ? saved.token : undefined;
  if (given) {
    // A token the iPhone app fetched from its own connection.
    const t = given.trim().replace(/^"|"$/g, "");
    if (t.length < 20 || t.length > 20000 || /\s/.test(t)) return json({ error: "The token from the iPhone looks wrong: " + t.slice(0, 80) }, 400);
    token = (await keep(t)).token;
  } else if (!token && clientToken) {
    return json({ needToken: true }, 428);   // the app will get one from the phone and call again
  }
  if (!token) {
    const since = saved?.last_fail ? (now - new Date(saved.last_fail).getTime()) / 60000 : Infinity;
    if (since < WAIT_MIN) return json({ error: `${saved.last_fail_msg} Waiting ${Math.ceil(WAIT_MIN - since)} more min before asking Garmin again.`, waiting: true }, 429);
    const r = await freshToken();
    if (!r.token) return json({ error: r.error }, 502);
    token = r.token;
  }
  let H = { Authorization: `Bearer ${token}`, Accept: "application/json" };
  // A kept token Garmin no longer accepts: swap it for a new one once.
  {
    const probe = await fetch(`${GARMIN}/usersummary-service/v2/dailysummaries?startDate=${end}&endDate=${end}`, { headers: H });
    await probe.body?.cancel();
    if (probe.status === 401 || probe.status === 403) {
      if (clientToken && !given) { await admin.from("garmin_auth").update({ token: null, token_expires: null }).eq("owner", u.user.id); return json({ needToken: true }, 428); }
      const r = await freshToken();
      if (!r.token) return json({ error: r.error }, 502);
      H = { Authorization: `Bearer ${r.token}`, Accept: "application/json" };
    }
  }

  async function get(kind: string, path: string) {
    const r = await fetch(GARMIN + path, { headers: H });
    report[kind] = `HTTP ${r.status}`;
    if (!r.ok) return null;
    const txt = await r.text();
    try { return JSON.parse(txt); } catch { report[kind] += " (not JSON)"; return null; }
  }
  // chunk a range into windows of at most `max` days
  const windows = (max: number) => { const out: [string, string][] = []; let s = start; while (s <= end) { const e = addDays(s, max - 1) < end ? addDays(s, max - 1) : end; out.push([s, e]); s = addDays(e, 1); } return out; };

  const day: Record<string, Record<string, unknown>> = {};
  const raw: { kind: string; date: string; payload: unknown }[] = [];
  const row = (d: string) => (day[d] ??= { date: d, source: "garmin" });

  // 2. daily summaries (28-day windows): steps, resting HR, stress, body battery, calories, SpO2
  for (const [s, e] of windows(28)) {
    for (const r of asList(await get("daily", `/usersummary-service/v2/dailysummaries?startDate=${s}&endDate=${e}`))) {
      const d = dateOf(r); if (!d) continue; raw.push({ kind: "daily", date: d, payload: r });
      const x = row(d);
      // Field paths confirmed against real Personal API responses (Dec 2026).
      const g = (path: string) => { let v: unknown = r; for (const k of path.split(".")) v = (v as Record<string, unknown> | null)?.[k]; return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null; };
      x.steps = g("movement.steps.value") ?? pick(r, ["totalSteps"]);
      x.rhr_bpm = g("heartRate.restingValue") ?? pick(r, ["restingHeartRate"]);
      x.stress_avg = g("stress.avgLevel") ?? pick(r, ["averageStressLevel"]);
      x.body_battery_high = g("bodyBattery.maxValue");
      x.body_battery_low = g("bodyBattery.minValue");
      x.energy_kcal = g("calories.burnedTotal") ?? pick(r, ["totalKilocalories"]);
      x.spo2_pct = g("pulseOx.avgValue") ?? g("pulseOx.averageValue");
      x.resp_rate = g("respiration.avgValue");
      x.distance_m = g("movement.steps.distanceInMeters");
      x.active_kcal = g("calories.burnedActive");
      const im = (r as { intensityMinutes?: { moderate?: number; vigorous?: number } }).intensityMinutes;
      x.intensity_min = im ? (im.moderate ?? 0) + 2 * (im.vigorous ?? 0) : null;
      x.max_hr = g("heartRate.maxValue");
    }
  }
  // 3. sleep
  for (const [s, e] of windows(28)) {
    for (const r of asList(await get("sleep", `/sleep-service/sleep/dailySleepSummariesByDate?startDate=${s}&endDate=${e}`))) {
      const d = dateOf(r); if (!d) continue; raw.push({ kind: "sleep", date: d, payload: r });
      const x = row(d);
      const sec = (k: string[]) => { const v = pick(r, k); return v == null ? null : Math.round(v / 60); };
      x.deep_min = sec(["deepSleepSeconds", "deepSleepDurationInSeconds"]);
      x.light_min = sec(["lightSleepSeconds", "lightSleepDurationInSeconds"]);
      x.rem_min = sec(["remSleepSeconds", "remSleepInSeconds", "remSleepDurationInSeconds"]);
      x.awake_min = sec(["awakeSleepSeconds", "awakeDurationInSeconds"]);
      const total = sec(["sleepTimeSeconds", "durationInSeconds"]);
      x.asleep_min = total ?? ([x.deep_min, x.light_min, x.rem_min].every((v) => v != null) ? (x.deep_min as number) + (x.light_min as number) + (x.rem_min as number) : null);
      const scores = (r as { sleepScores?: { overall?: { value?: number } } }).sleepScores;
      x.sleep_performance_pct = scores?.overall?.value ?? pick(r, ["overallSleepScore", "sleepScore"]);
      x.resp_rate = pick(r, ["averageRespirationValue", "avgSleepRespirationValue", "averageRespiration"]) ?? x.resp_rate ?? null;
      x.sleep_onset = localTs(r.sleepStartTimestampLocal ?? r.startTimeLocal);
      x.wake_time = localTs(r.sleepEndTimestampLocal ?? r.endTimeLocal);
      // naps Garmin detected that day: GMT start plus the offset in minutes gives local time
      const naps = (Array.isArray(r.dailyNapDTOS) ? r.dailyNapDTOS as Record<string, unknown>[] : []).map((n) => {
        const g = Date.parse(String(n.napStartTimestampGMT ?? "") + "Z"), sec = Number(n.napTimeSec);
        if (!Number.isFinite(g) || !Number.isFinite(sec)) return null;
        return { start: new Date(g + (Number(n.napStartTimeOffset) || 0) * 60000).toISOString().slice(0, 19).replace("T", " "), min: Math.round(sec / 60) };
      }).filter(Boolean) as { start: string; min: number }[];
      x.naps = naps.length ? naps : null;
      x.nap_count = naps.length;
      x.nap_min = naps.reduce((s, n) => s + n.min, 0);
    }
  }
  // 4. HRV (path dates; up to a year per call)
  for (const r of asList(await get("hrv", `/hrv-service/hrv/daily/${start}/${end}`))) {
    const d = dateOf(r); if (!d) continue; raw.push({ kind: "hrv", date: d, payload: r });
    row(d).hrv_ms = pick(r, ["lastNightAvg", "lastNightAverage", "weeklyAvg"]);
  }
  // 5. activities -> workouts
  const acts = asList(await get("activities", `/activitylist-service/activities/search/activities?startDate=${start}&endDate=${end}&limit=200`));
  const workouts = acts.map((a) => {
    const t = (a.activityType as { typeKey?: string } | undefined)?.typeKey ?? String(a.activityName ?? "activity");
    const z = (n: number) => { const v = pick(a, [`hrTimeInZone_${n}`]); const dur = pick(a, ["duration"]); return v != null && dur ? Math.round((v / dur) * 100) : null; };
    const st = localTs(a.startTimeLocal);
    const dur = pick(a, ["duration"]);
    return st && {
      source: "garmin", started_at: st,
      activity: String(t).toLowerCase().replace(/\s+/g, "_"),
      duration_min: dur != null ? Math.round(dur / 60) : null,
      energy_kcal: pick(a, ["calories"]), avg_hr: pick(a, ["averageHR"]), max_hr: pick(a, ["maxHR"]),
      strain: pick(a, ["activityTrainingLoad"]),
      z1_pct: z(1), z2_pct: z(2), z3_pct: z(3), z4_pct: z(4), z5_pct: z(5),
    };
  }).filter(Boolean);
  for (const a of acts) { const st = localTs(a.startTimeLocal); if (st) raw.push({ kind: "activity", date: st.slice(0, 10) + "", payload: a }); }

  // Blood pressure is not part of Garmin's Personal API (the request returns 404), so BP is logged in the app.

  // 5b. all-day signals -> 30-minute blocks (feed the through-the-day BP estimate): heart rate, stress, body battery,
  //     breathing rate and steps. A few requests per day, so only the most recent days (up to 14) are fetched.
  type Slot = { ts: string; hr: number | null; n: number; stress: number | null; bb: number | null; resp: number | null; steps: number | null };
  const slots = new Map<number, { hr: number[]; stress: number[]; bb: number[]; resp: number[]; steps: number }>();
  const slot = (ms: number) => { const k = Math.floor(ms / 1800000) * 1800000; return slots.get(k) ?? slots.set(k, { hr: [], stress: [], bb: [], resp: [], steps: -1 }).get(k)!; };
  const pairs = (arr: unknown) => (Array.isArray(arr) ? arr : []).filter((v) => Array.isArray(v) && typeof v[0] === "number") as unknown[][];
  const seen: Record<string, number> = { hr: 0, stress: 0, bb: 0, resp: 0, steps: 0 };
  for (let i = 0; i <= Math.min(days, 14); i++) {
    const d = addDays(end, -i);
    const hrb = await get("hr_day", `/wellness-service/wellness/dailyHeartRate?date=${d}`) as { heartRateValues?: unknown } | null;
    for (const v of pairs(hrb?.heartRateValues)) if (typeof v[1] === "number" && v[1] > 0) { slot(v[0] as number).hr.push(v[1]); seen.hr++; }
    // stress: [ms, level] with -1/-2 meaning not measured (moving, or no signal); body battery: [ms, status, level, version]
    const st = await get("stress_day", `/wellness-service/wellness/dailyStress/${d}`) as { stressValuesArray?: unknown; bodyBatteryValuesArray?: unknown } | null;
    for (const v of pairs(st?.stressValuesArray)) if (typeof v[1] === "number" && v[1] >= 0) { slot(v[0] as number).stress.push(v[1]); seen.stress++; }
    for (const v of pairs(st?.bodyBatteryValuesArray)) { const lvl = v.find((x, j) => j > 0 && typeof x === "number"); if (typeof lvl === "number" && lvl >= 0) { slot(v[0] as number).bb.push(lvl); seen.bb++; } }
    const rs = await get("resp_day", `/wellness-service/wellness/daily/respiration/${d}`) as { respirationValuesArray?: unknown } | null;
    for (const v of pairs(rs?.respirationValuesArray)) if (typeof v[1] === "number" && v[1] > 0) { slot(v[0] as number).resp.push(v[1]); seen.resp++; }
    // steps come as 15-minute intervals with GMT start times
    const sc = await get("steps_day", `/wellness-service/wellness/dailySummaryChart?date=${d}`) as unknown;
    for (const iv of (Array.isArray(sc) ? sc : []) as Record<string, unknown>[]) {
      const t = Date.parse(String(iv.startGMT ?? "").replace(" ", "T") + "Z"), n = Number(iv.steps);
      if (Number.isFinite(t) && Number.isFinite(n)) { const sl = slot(t); sl.steps = Math.max(0, sl.steps) + n; seen.steps++; }
    }
  }
  const avg = (xs: number[]) => xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : null;
  const hrRows: Slot[] = [...slots].map(([k, v]) => ({ ts: new Date(k).toISOString(), hr: avg(v.hr), n: v.hr.length, stress: avg(v.stress), bb: avg(v.bb), resp: avg(v.resp), steps: v.steps < 0 ? null : v.steps }));
  if (hrRows.length) report.all_day = `${hrRows.length} half-hours (points: hr ${seen.hr}, stress ${seen.stress}, battery ${seen.bb}, breathing ${seen.resp}, steps ${seen.steps})`;

  // 6. save (RLS: rows land under the signed-in owner)
  if (report.daily?.startsWith("HTTP 5") && !Object.keys(day).length) errs0.push("Garmin also refused the data requests from the sync server (" + report.daily + ").");
  const rows = Object.values(day).filter((x) => Object.entries(x).some(([k, v]) => k !== "date" && k !== "source" && v != null));
  const errs: string[] = [...errs0];
  if (rows.length) { const { error } = await sb.from("daily_metrics").upsert(rows, { onConflict: "owner,date,source" }); if (error) errs.push("daily_metrics: " + error.message); }
  if (hrRows.length) { const { error } = await sb.from("hr_30").upsert(hrRows, { onConflict: "owner,ts" }); if (error) errs.push("hr_30: " + error.message); }
  if (workouts.length) { const { error } = await sb.from("workouts").upsert(workouts, { onConflict: "owner,source,started_at" }); if (error) errs.push("workouts: " + error.message); }
  // raw: one row per kind+date (last wins)
  const rawMap = new Map(raw.map((r) => [r.kind + r.date, r]));
  if (rawMap.size) { const { error } = await sb.from("garmin_raw").upsert([...rawMap.values()].map((r) => ({ ...r, fetched_at: new Date().toISOString() })), { onConflict: "owner,kind,date" }); if (error) errs.push("garmin_raw: " + error.message); }
  await sb.from("settings").update({ last_garmin_sync: new Date().toISOString() }).eq("owner", u.user.id);

  return json({ range: [start, end], days: rows.length, workouts: workouts.length, hr_slots: hrRows.length, all_day: seen, endpoints: report, errors: errs });
});
