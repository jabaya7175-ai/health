// Demo mode (jabaya.me/health/?demo=1): an in-memory stand-in for Supabase with made-up data.
// Used by the automated iPhone-simulator test. Nothing here reaches the real database, Garmin or the coach.
const user = { id: 'demo', email: 'demo@example.com' };
const p2 = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const dayN = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d; };
const rnd = (() => { let s = 7; return () => ((s = (s * 16807) % 2147483647) / 2147483647); })();
const db = { settings: [], daily_metrics: [], workouts: [], habit_log: [], entries: [], labs: [], coach_messages: [] };
let idc = 1;
db.settings.push({ owner: user.id, steps_target: 9000, quick_items: ['Nicotine pouch'], last_garmin_sync: new Date(Date.now() - 4 * 60000).toISOString(), challenge_weeks: 12 });
for (let n = 29; n >= 0; n--) {
  const d = ymd(dayN(n)), prev = ymd(dayN(n + 1));
  db.daily_metrics.push({ owner: user.id, date: d, source: 'garmin', hrv_ms: Math.round(44 + rnd() * 16), rhr_bpm: Math.round(52 + rnd() * 6), resp_rate: 14 + Math.round(rnd() * 10) / 10,
    spo2_pct: 95 + Math.round(rnd() * 3), steps: Math.round(4000 + rnd() * 8000), body_battery_high: Math.round(55 + rnd() * 40), body_battery_low: Math.round(5 + rnd() * 25),
    stress_avg: Math.round(20 + rnd() * 20), sleep_performance_pct: Math.round(60 + rnd() * 35), asleep_min: Math.round(360 + rnd() * 120), deep_min: Math.round(50 + rnd() * 40),
    rem_min: Math.round(70 + rnd() * 40), light_min: 200, awake_min: 20, distance_m: Math.round(3000 + rnd() * 6000), active_kcal: Math.round(250 + rnd() * 500), intensity_min: Math.round(rnd() * 60),
    max_hr: 150, sleep_onset: `${prev} 23:${p2(Math.round(rnd() * 59))}:00`, wake_time: `${d} 07:${p2(Math.round(rnd() * 40))}:00`,
    naps: n % 5 === 0 ? [{ start: `${d} 13:05:00`, min: 35 }] : null, nap_min: n % 5 === 0 ? 35 : 0 });
  if (n % 3 === 0) db.workouts.push({ owner: user.id, source: 'garmin', started_at: `${d} 17:30:00`, activity: n % 2 ? 'tennis' : 'strength_training', duration_min: 60 + Math.round(rnd() * 30), avg_hr: 125 + Math.round(rnd() * 20), energy_kcal: 450, strain: null });
  if (n % 2 === 0) db.entries.push({ owner: user.id, id: idc++, kind: 'bp', item: 'Blood pressure', systolic: 118 + Math.round(rnd() * 14), diastolic: 74 + Math.round(rnd() * 10), pulse: 60, amount: 1, notes: '', logged_at: new Date(dayN(n).setHours(7, 30)).toISOString() });
  if (n % 2 === 1) db.entries.push({ owner: user.id, id: idc++, kind: 'weight', item: 'Weight', weight_lb: 186 - (29 - n) * 0.1 + rnd(), amount: 1, notes: '', logged_at: new Date(dayN(n).setHours(7, 0)).toISOString() });
}
// Half-hourly heart rate for the last 14 days, and a morning dose with readings before and after it.
db.hr_30 = [];
for (let n = 13; n >= 0; n--) {
  const base = dayN(n); base.setHours(0, 0, 0, 0);
  for (let k = 0; k < 48; k++) {
    const ms = base.getTime() + k * 1800000; if (ms > Date.now()) break;
    const h = k / 2, awake = h >= 7 && h < 23, active = (h >= 17.5 && h < 19) && n % 3 === 0;
    db.hr_30.push({ owner: user.id, ts: new Date(ms).toISOString(), hr: Math.round((awake ? 68 : 54) + (active ? 45 : 0) + rnd() * 8), n: 30 });
  }
  const at = (hh, mm) => { const d = dayN(n); d.setHours(hh, mm, 0, 0); return d.toISOString(); };
  if (dayN(n).setHours(8, 0) < Date.now()) db.entries.push({ owner: user.id, id: idc++, kind: 'dose', item: 'Benazepril', amount: 20, notes: '', logged_at: at(8, 0) });
  if (n % 2 === 0 && dayN(n).setHours(14, 0) < Date.now()) db.entries.push({ owner: user.id, id: idc++, kind: 'bp', item: 'Cuff reading', systolic: 117 + Math.round(rnd() * 8), diastolic: 74 + Math.round(rnd() * 6), pulse: 66, amount: 1, notes: '', logged_at: at(14, 0) });
  if (n % 3 === 0 && dayN(n).setHours(18, 30) < Date.now()) db.entries.push({ owner: user.id, id: idc++, kind: 'bp', item: 'Cuff reading', systolic: 132 + Math.round(rnd() * 8), diastolic: 84 + Math.round(rnd() * 5), pulse: 104, amount: 1, notes: 'after tennis', logged_at: at(18, 30) });
}
db.entries.sort((a, b) => a.logged_at.localeCompare(b.logged_at));
class Q {
  constructor(t) { this.t = t; this.op = 'select'; this.f = []; this.one = null; this.ord = null; this.rng = null; this.lim = null; }
  select() { return this; }
  order(c, { ascending = true } = {}) { this.ord = [c, ascending]; return this; }
  range(a, b) { this.rng = [a, b]; return this; }
  gte(c, v) { this.f.push((r) => r[c] >= v); return this; }
  lte(c, v) { this.f.push((r) => r[c] <= v); return this; }
  eq(c, v) { this.f.push((r) => String(r[c]) === String(v)); return this; }
  in(c, v) { this.f.push((r) => v.map(String).includes(String(r[c]))); return this; }
  limit(n) { this.lim = n; return this; }
  maybeSingle() { this.one = 'maybe'; return this; }
  single() { this.one = 'single'; return this; }
  insert(rows) { this.op = 'insert'; this.rows = [].concat(rows); return this; }
  update(o) { this.op = 'update'; this.patch = o; return this; }
  delete() { this.op = 'delete'; return this; }
  upsert(rows, { onConflict } = {}) { this.op = 'upsert'; this.rows = [].concat(rows); this.keys = (onConflict || 'owner').split(','); return this; }
  exec() {
    const T = (db[this.t] ??= []); let out = [];
    if (this.op === 'insert') for (const r of this.rows) { const row = { owner: user.id, id: idc++, created_at: new Date().toISOString(), ...(this.t === 'entries' ? { logged_at: new Date().toISOString(), amount: 1, notes: '' } : {}), ...r }; T.push(row); out.push(row); }
    else if (this.op === 'upsert') for (const r of this.rows) { const row = { owner: user.id, ...r }; const i = T.findIndex((x) => this.keys.every((k) => String(x[k]) === String(row[k]))); if (i >= 0) T[i] = { ...T[i], ...row }; else T.push(row); out.push(row); }
    else if (this.op === 'update') for (const r of T.filter((r) => this.f.every((f) => f(r)))) { Object.assign(r, this.patch); out.push(r); }
    else if (this.op === 'delete') { for (let i = T.length - 1; i >= 0; i--) if (this.f.every((f) => f(T[i]))) T.splice(i, 1); }
    else { out = T.filter((r) => this.f.every((f) => f(r))); if (this.ord) { const [c, a] = this.ord; out = out.slice().sort((x, y) => (x[c] > y[c] ? 1 : x[c] < y[c] ? -1 : 0) * (a ? 1 : -1)); } if (this.rng) out = out.slice(this.rng[0], this.rng[1] + 1); if (this.lim) out = out.slice(0, this.lim); }
    out = JSON.parse(JSON.stringify(out));
    if (this.one) return { data: out[0] ?? null, error: this.one === 'single' && !out[0] ? { message: 'no row' } : null };
    return { data: out, error: null };
  }
  then(res, rej) { return Promise.resolve(this.exec()).then(res, rej); }
}
export function createClient() {
  return {
    from: (t) => new Q(t),
    auth: {
      onAuthStateChange(cb) { setTimeout(() => cb('INITIAL_SESSION', { user }), 0); return { data: { subscription: { unsubscribe() {} } } }; },
      getSession: async () => ({ data: { session: { user } } }),
      signOut: async () => ({}), signInWithPassword: async () => ({ data: { session: { user } } }), signUp: async () => ({ data: { session: null } }),
      resetPasswordForEmail: async () => ({}), updateUser: async () => ({ data: { user }, error: null }),
    },
    functions: {
      invoke: async (name, { body }) => {
        if (name === 'coach') {
          if (body.mode === 'labs') return { data: { data: { drawn_on: ymd(dayN(30)), markers: [{ marker: 'LDL-C', value: 112, unit: 'mg/dL', ref_low: null, ref_high: 100, ref_text: '<100' }, { marker: 'HbA1c', value: 5.3, unit: '%', ref_low: null, ref_high: 5.7, ref_text: '<5.7' }] } }, error: null };
          return { data: { text: 'Demo mode: this is a placeholder reply. The real coach is not called.' }, error: null };
        }
        db.settings[0].last_garmin_sync = new Date().toISOString();
        return { data: { days: 0, workouts: 0, endpoints: {}, errors: [] }, error: null };
      },
    },
  };
}
