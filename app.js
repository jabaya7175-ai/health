import { install } from './features.js?v=41';
// ?demo=1 runs the app on made-up, in-memory data (used by the iPhone-simulator test); nothing reaches the real database.
const DEMO = new URLSearchParams(location.search).has('demo');
const { createClient } = DEMO ? await import('./demo.js?v=41') : await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm');
if (DEMO) document.documentElement.classList.add('demo');

// Public, browser-safe credentials. Row-level security limits every row to its owner.
const SUPABASE_URL = 'https://hiuyhasmwukqiclsdcsj.supabase.co';
const SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImhpdXloYXNtd3VrcWljbHNkY3NqIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYzMjA3NTMsImV4cCI6MjExMTg5Njc1M30.8N0cWFdbm2uIlFtJztq2A4StVSKeulI2go4CyTDLvEI';
const sb = createClient(SUPABASE_URL, SUPABASE_KEY);

// ---------- helpers ----------
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (s, n) => { const [y, m, d] = s.split('-').map(Number); const t = new Date(y, m - 1, d + n); return ymd(t); };
const todayStr = () => ymd(new Date());
const fmt = (v, d = 0) => (v == null || isNaN(v) ? '—' : Number(v).toFixed(d));
const mean = (a) => { const x = a.filter((v) => v != null && !isNaN(v)); return x.length ? x.reduce((s, v) => s + +v, 0) / x.length : null; };
const sd = (a) => { const x = a.filter((v) => v != null && !isNaN(v)); if (x.length < 2) return null; const m = mean(x); return Math.sqrt(x.reduce((s, v) => s + (v - m) ** 2, 0) / (x.length - 1)); };
const hm = (min) => (min == null ? '—' : `${Math.floor(min / 60)}:${pad(Math.round(min % 60))}`);
const timeOf = (iso) => { const d = new Date(iso); return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };
const entryDay = (e) => ymd(new Date(e.logged_at));
function toast(msg, action) {
  const t = $('#toast'); t.innerHTML = esc(msg) + (action ? ` <button id="toast-act" class="btn" style="height:30px;padding:0 8px;background:#0B0D10;color:#E8ECEF;margin-left:8px">${esc(action.label)}</button>` : '');
  t.classList.add('show'); t.style.pointerEvents = action ? 'auto' : 'none';
  if (action) $('#toast-act').onclick = () => { action.run(); t.classList.remove('show'); };
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.classList.remove('show'); t.style.pointerEvents = 'none'; }, action ? 8000 : 2200);
}

const CAT = {
  water: ['Water'],
  caffeine: ['Coffee', 'Espresso', 'Tea', 'Energy drink', 'Pre-workout'],
  alcohol: ['Beer', 'Wine', 'Cocktail', 'Liquor', 'Seltzer (alcoholic)'],
  nicotine: ['Nicotine pouch', 'Vape', 'Cigarette', 'Cigar'],
};
const catOf = (item) => Object.keys(CAT).find((k) => CAT[k].includes(item));
const QUICK = {
  'Water': { kind: 'drink', unit: 'glass', kcal: 0 },
  'Coffee': { kind: 'drink', unit: 'cup', kcal: 5 },
  'Protein shake': { kind: 'food', kcal: 160, protein_g: 30 },
  'Snack': { kind: 'food', kcal: 200, protein_g: 5 },
  'Beer': { kind: 'drink', unit: 'drink', kcal: 150 },
  'Wine': { kind: 'drink', unit: 'glass', kcal: 125 },
  'Cocktail': { kind: 'drink', unit: 'drink', kcal: 200 },
  'Soda': { kind: 'drink', unit: 'can', kcal: 140 },
  'Nicotine pouch': { kind: 'vice', unit: 'pouch' },
};
const WATER_GLASS_L = 0.25;

// ---------- state ----------
const S = { user: null, settings: null, daily: [], workouts: [], entries: [], habits: [], dayOffset: 0, trendDays: 30 };

async function fetchAll(table, cols, order) {
  let out = [], from = 0;
  for (;;) {
    const { data, error } = await sb.from(table).select(cols).order(order, { ascending: true }).range(from, from + 999);
    if (error) throw error;
    out = out.concat(data); if (data.length < 1000) return out; from += 1000;
  }
}
async function loadAll() {
  const since = new Date(); since.setDate(since.getDate() - 400);
  const [settings, daily, workouts, habits, entries] = await Promise.all([
    sb.from('settings').select('*').maybeSingle(),
    fetchAll('daily_metrics', '*', 'date'),
    fetchAll('workouts', '*', 'started_at'),
    fetchAll('habit_log', 'date,item,answered_yes', 'date'),
    sb.from('entries').select('*').gte('logged_at', since.toISOString()).order('logged_at', { ascending: true }).limit(5000),
  ]);
  if (settings.error) throw settings.error;
  if (entries.error) throw entries.error;
  S.settings = settings.data;
  if (!S.settings) { const r = await sb.from('settings').insert({}).select().single(); S.settings = r.data; }
  // Deleted entries sit in the trash for 30 days (deleted_at set), then are removed for good.
  const cutoff = Date.now() - 30 * 86400000, all = entries.data || [];
  const expired = all.filter((e) => e.deleted_at && Date.parse(e.deleted_at) < cutoff).map((e) => e.id);
  if (expired.length) sb.from('entries').delete().in('id', expired).then(() => {});
  Object.assign(S, { daily, workouts, habits, entries: all.filter((e) => !e.deleted_at), trash: all.filter((e) => e.deleted_at && Date.parse(e.deleted_at) >= cutoff) });
  if (ctx.loadExtra) await ctx.loadExtra();
}

// ---------- data views ----------
const metricsFor = (d) => S.daily.filter((r) => r.date === d).sort((a, b) => (a.source === 'garmin' ? -1 : 1))[0];
const latestMetrics = () => S.daily[S.daily.length - 1];
function baseline(field, d, days = 30, source) {
  const from = addDays(d, -days);
  const xs = S.daily.filter((r) => r.date < d && r.date >= from && (!source || r.source === source)).map((r) => r[field]);
  return { m: mean(xs), s: sd(xs), n: xs.filter((v) => v != null).length };
}
const entriesOn = (d) => S.entries.filter((e) => entryDay(e) === d);
const countCat = (list, c) => list.filter((e) => catOf(e.item) === c).reduce((s, e) => s + (+e.amount || 1), 0);
const bpEntries = () => S.entries.filter((e) => e.kind === 'bp' && e.systolic);

// ---------- svg pieces ----------
function ring(pct, color, label, sub) {
  const C = 2 * Math.PI * 42, ok = pct != null && Number.isFinite(pct), v = ok ? Math.max(0, Math.min(1, pct)) : 0;
  if (!ok) color = '#1F262D';
  return `<svg width="96" height="96" viewBox="0 0 100 100" role="img" aria-label="${esc(sub)}">
    <circle cx="50" cy="50" r="42" fill="none" stroke="#1F262D" stroke-width="8"/>
    ${v > 0 ? `<circle cx="50" cy="50" r="42" fill="none" stroke="${color}" stroke-width="8" stroke-linecap="round" stroke-dasharray="${(C * v).toFixed(0)} ${C.toFixed(0)}" transform="rotate(-90 50 50)"/>` : ''}
    ${ok ? `<text x="50" y="57" text-anchor="middle" fill="#E8ECEF" font-family="JetBrains Mono, monospace" font-size="20" font-weight="600">${esc(label)}</text>`
      : `<text x="50" y="54" text-anchor="middle" fill="#8A949E" font-size="10" font-weight="600" letter-spacing="1">NO DATA</text>`}</svg><b class="rv">${ok ? esc(label) : '—'}</b>`;
}
function donut(frac, center, color = 'var(--accent)') {
  const C = 2 * Math.PI * 30, v = Math.max(0, Math.min(1, frac || 0));
  return `<svg width="72" height="72" viewBox="0 0 72 72" aria-hidden="true"><circle cx="36" cy="36" r="30" fill="none" stroke="#1F262D" stroke-width="7"/>
    ${v > 0 ? `<circle cx="36" cy="36" r="30" fill="none" stroke="${color}" stroke-width="7" stroke-linecap="round" stroke-dasharray="${(C * v).toFixed(0)} ${C.toFixed(0)}" transform="rotate(-90 36 36)"/>` : ''}
    <text x="36" y="41" text-anchor="middle" fill="#E8ECEF" font-family="JetBrains Mono, monospace" font-size="14" font-weight="600">${esc(center)}</text></svg>`;
}
function glasses(n, filled, color, label) {
  n = Math.max(n, Math.ceil(filled));
  const w = Math.min(15, Math.floor(180 / n));
  return `<svg width="${n * w}" height="18" viewBox="0 0 ${n * w} 18" role="img" aria-label="${esc(label)}">${Array.from({ length: n }, (_, i) => `<rect x="${i * w}" y="0" width="${w - 4}" height="18" rx="3" fill="${i < filled ? color : '#1F262D'}"/>`).join('')}</svg>`;
}
function bars(vals, labels, { h = 110, color = () => '#5B6670', fmtv = (v) => fmt(v), max } = {}) {
  const W = 340, n = vals.length || 1, step = W / n, bw = Math.max(4, Math.min(40, step * 0.62));
  const mx = max ?? Math.max(1, ...vals.filter((v) => v != null));
  const showV = n <= 14;
  return `<svg viewBox="0 0 ${W} ${h}" width="100%" height="${h}" preserveAspectRatio="none" role="img" aria-label="Bar chart">${vals.map((v, i) => {
    if (v == null) return '';
    const bh = (v / mx) * (h - 34), x = i * step + (step - bw) / 2, y = h - 18 - bh;
    return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="3" fill="${color(v, i)}"/>` +
      (showV ? `<text x="${(x + bw / 2).toFixed(1)}" y="${(y - 4).toFixed(1)}" text-anchor="middle" fill="#B9C2CA" font-size="9">${esc(fmtv(v))}</text>` : '');
  }).join('')}${labels.map((l, i) => { if (!l) return ''; const x = i * step + step / 2; const a = x < 18 ? 'start' : x > W - 18 ? 'end' : 'middle'; return `<text x="${(a === 'start' ? 0 : a === 'end' ? W : x).toFixed(1)}" y="${h - 4}" text-anchor="${a}" fill="#8A949E" font-size="10">${esc(l)}</text>`; }).join('')}</svg>`;
}
function line(series, { h = 90, lo, hi, colors = ['var(--accent)', 'var(--blue)'], empty = 'Not enough readings yet.' } = {}) {
  const all = series.flat().filter((v) => v != null);
  if (Math.max(...series.map((x) => x.filter((v) => v != null).length)) < 2) return empty ? `<div class="empty">${esc(empty)}</div>` : '';
  const W = 340, mn = lo ?? Math.min(...all) - 4, mx = hi ?? Math.max(...all) + 4, n = Math.max(...series.map((s) => s.length));
  const X = (i) => 6 + (i * (W - 12)) / Math.max(1, n - 1), Y = (v) => h - 8 - ((v - mn) / (mx - mn)) * (h - 16);
  return `<svg viewBox="0 0 ${W} ${h}" width="100%" height="${h}" preserveAspectRatio="none" role="img" aria-label="Line chart">${series.map((s, k) => {
    const pts = s.map((v, i) => (v == null ? null : `${X(i).toFixed(1)},${Y(v).toFixed(1)}`)).filter(Boolean).join(' ');
    return `<polyline points="${pts}" fill="none" stroke="${colors[k]}" stroke-width="2.2" vector-effect="non-scaling-stroke"/>`;
  }).join('')}</svg>`;
}
const battColor = (v) => (v >= 60 ? 'var(--accent)' : v >= 30 ? 'var(--amber)' : '#E5484D');
const recColor = (v) => (v >= 67 ? 'var(--accent)' : v < 34 ? '#E5484D' : v < 60 ? 'var(--amber)' : '#5B6670');

// ---------- views ----------
// Strain estimate for Garmin days, on Whoop's 0-21 scale. Garmin has no strain score, so this maps
// active calories through a curve fitted to 288 of his Whoop days (typical miss 1.6 points on Whoop's own data).
function garminStrain(m, d) {
  if (m?.active_kcal == null) return null;
  const now = new Date(), frac = d === todayStr() ? (now.getHours() * 60 + now.getMinutes()) / 1440 : 1;
  return 21 * (1 - Math.exp(-(+m.active_kcal + 300 * frac) / 1350));
}
function viewHome() {
  const d = addDays(todayStr(), S.dayOffset), m = metricsFor(d), latest = latestMetrics(), st = S.settings;
  const label = S.dayOffset === 0 ? 'TODAY' : S.dayOffset === -1 ? 'YESTERDAY' : new Date(d + 'T12:00').toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }).toUpperCase();
  const es = entriesOn(d);
  const bp = bpEntries(), lastBp = bp[bp.length - 1];
  const wts = S.entries.filter((e) => e.kind === 'weight' && e.weight_lb), lastW = wts[wts.length - 1];
  const wAvg = mean(wts.filter((e) => entryDay(e) > addDays(d, -7) && entryDay(e) <= d).map((e) => +e.weight_lb));

  // brief: plain rules until the coach arrives
  let brief = [];
  if (m) {
    const bh = baseline('hrv_ms', d, 30, m.source);
    if (bh.n < 14) brief.push(`Building your ${cap(m.source)} baseline: ${bh.n} of 14 nights.`);
    else if (m.hrv_ms && bh.m) { const p = Math.round(((m.hrv_ms - bh.m) / bh.m) * 100); brief.push(p <= -10 ? `HRV is ${-p}% under your 30-day baseline. Keep today easy.` : p >= 10 ? `HRV is ${p}% above baseline. Good day to push.` : 'HRV is at your baseline.'); }
    if (m.asleep_min != null && m.asleep_min < 390) brief.push(`Only ${hm(m.asleep_min)} asleep; aim for bed before 1 am tonight.`);
  } else brief.push(latest ? `No band data for this day yet. Latest is ${new Date(latest.date + 'T12:00').toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })} (${cap(latest.source)}).` : 'No band data yet. Import your Whoop history in Settings.');

  const logEntries = es.filter((e) => !HIDDEN_KINDS.includes(e.kind)).reverse();
  const wkts = S.workouts.filter((w) => String(w.started_at).slice(0, 10) === d);
  const pills = quickItems().map((q) => `<button class="pill" data-quick="${esc(q)}">${esc(q)}</button>`).join('');

  return `
  <div class="topbar home">
    <button class="small muted sync" data-sync="2" aria-label="Sync with Garmin now" ><svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg><span>${syncLabel() || 'Sync'}</span></button>
    <div class="daynav"><button data-day="-1" aria-label="Previous day">‹</button><span class="d">${esc(label)}</span><button data-day="1" aria-label="Next day" ${S.dayOffset >= 0 ? 'disabled' : ''}>›</button></div>
    <a href="#settings" class="icon-btn gear" aria-label="Settings"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h0a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h0a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v0a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg></a>
  </div>
  ${syncNote()}
  <div class="rings-hold"><div class="rings" id="rings">
    <a class="ring" href="#trends">${ring(m?.sleep_performance_pct == null ? null : m.sleep_performance_pct / 100, 'var(--blue)', m ? fmt(m.sleep_performance_pct) + '%' : '—', 'Sleep')}<span>SLEEP ›</span></a>
    ${m?.source === 'garmin'
      ? `<a class="ring" href="#trends">${ring(m.body_battery_high == null ? null : m.body_battery_high / 100, battColor(m.body_battery_high), fmt(m.body_battery_high), 'Body Battery')}<span>BATTERY ›</span></a>
         <a class="ring" href="#trends">${ring(garminStrain(m, d) == null ? null : garminStrain(m, d) / 21, 'var(--amber)', garminStrain(m, d) != null ? garminStrain(m, d).toFixed(1) : '—', 'Estimated strain')}<span>STRAIN ›</span></a>`
      : `<a class="ring" href="#trends">${ring(m?.recovery_pct == null ? null : m.recovery_pct / 100, m ? recColor(m.recovery_pct) : '#1F262D', m ? fmt(m.recovery_pct) + '%' : '—', 'Recovery')}<span>RECOVERY ›</span></a>
         <a class="ring" href="#trends">${ring(m?.day_strain == null ? null : m.day_strain / 21, 'var(--amber)', m ? fmt(m.day_strain, 1) : '—', 'Strain')}<span>STRAIN ›</span></a>`}
  </div></div>
  ${myDay(d, m, wkts, es)}
  <div class="card"><div class="h2">${S.dayOffset === 0 ? greet() : 'Summary'}</div><div class="soft" style="margin-top:4px">${brief.map(esc).join(' ')}</div></div>

  <div class="grid2" style="margin-top:12px">
    <a href="#health" class="card" style="margin:0;text-decoration:none;color:inherit">
      <div class="row eyebrow"><span>Blood pressure</span><span>›</span></div>
      <div class="big" style="margin-top:6px">${lastBp ? `${lastBp.systolic}/${lastBp.diastolic}` : '—'}</div>
      <div class="small muted">${lastBp ? `cuff · ${new Date(lastBp.logged_at).toLocaleDateString([], { month: 'short', day: 'numeric' })}` : 'no readings yet'}</div>
      ${line([bp.slice(-14).map((e) => e.systolic)], { h: 40, empty: '' })}
    </a>
    <a href="#health" class="card" style="margin:0;text-decoration:none;color:inherit">
      <div class="row eyebrow"><span>Weight</span><span>›</span></div>
      <div class="big" style="margin-top:6px">${lastW ? fmt(lastW.weight_lb, 1) : '—'}</div>
      <div class="small muted">${wAvg ? `7-day avg ${fmt(wAvg, 1)} lb` : 'log a weigh-in'}</div>
      ${line([wts.slice(-14).map((e) => +e.weight_lb)], { h: 40, empty: '' })}
    </a>
  </div>

  <!--coach-->
  <div class="row" style="margin-top:18px"><div class="h1">Logged</div><span class="small muted">${logEntries.length || ''}</span></div>
  ${pills ? `<div class="pills" style="margin:4px 0 10px">${pills}</div>` : ''}
  <div class="card list">
    ${logEntries.map(entryRow).join('') || '<div class="empty">Nothing logged yet. Tap + to log blood pressure, weight or a note.</div>'}
  </div>`;
}
const cap = (s) => String(s).replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
function greet() { const h = new Date().getHours(); return h < 12 ? 'Morning, Joshua.' : h < 18 ? 'Afternoon, Joshua.' : 'Evening, Joshua.'; }
const XICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
// One row per reading or dose, on a fixed grid (dot · details · value · delete) so the numbers always line up.
function entryRow(e) {
  const when = `${new Date(e.logged_at).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })} · ${timeOf(e.logged_at)}`;
  const del = e.source && e.source !== 'app' ? '<span></span>' : `<button class="del" data-del="${e.id}" aria-label="Delete ${e.kind === 'bp' ? `${e.systolic}/${e.diastolic}` : esc(e.item)}">${XICON}</button>`;
  if (e.kind === 'bp' || e.kind === 'dose') {
    const notes = String(e.notes || '').replace(/(^|\s·\s)?confounded/, '').replace(/^via Connect$/, '').trim();
    const meta = e.kind === 'bp'
      ? [e.pulse ? `pulse ${esc(e.pulse)}` : '', /confounded/.test(e.notes || '') ? 'caffeine, nicotine or exercise' : '', e.source === 'apple_health' ? 'Apple Health' : e.source === 'garmin' ? 'Garmin' : ''].filter(Boolean).join(' · ')
      : esc(e.item);
    const dot = e.kind === 'bp' ? CAT_FILL[bpCat(+e.systolic, +e.diastolic)[0]] : '#5B6670';
    const val = e.kind === 'bp' ? `${e.systolic}/${e.diastolic}` : e.amount ? `${+e.amount} mg` : 'taken';
    return `<div class="r"><span class="dot" style="background:${dot}"></span><div><div class="when">${esc(when)}</div>${meta ? `<div class="meta">${meta}</div>` : ''}${notes ? `<div class="note">${esc(notes)}</div>` : ''}</div><span class="val">${esc(val)}</span>${del}</div>`;
  }
  return `<div class="r"><span class="dot" style="background:#5B6670"></span><div><div class="when">${esc(e.item)}</div><div class="meta">${esc(when)}</div></div><span class="val"></span>${del}</div>`;
}
const clock = (t) => t.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const localDate = (v) => new Date(String(v).replace(' ', 'T').slice(0, 19));
const ICON = {
  sleep: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
  move: '<path d="M3 12h4l2.5-6 4 12 2.5-6h5"/>',
};
const glyph = (k) => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[k]}</svg>`;
function dayActivities(d, wkts, es) {
  const out = wkts.map((w) => { const st = localDate(w.started_at); return { name: cap(String(w.activity).replace(/_v\d+$/, '')), start: st, min: +w.duration_min || null, sub: [w.avg_hr ? `${fmt(w.avg_hr)} bpm avg` : '', w.energy_kcal ? `${fmt(w.energy_kcal)} kcal` : '', w.strain ? `load ${fmt(w.strain, 1)}` : '', cap(w.source)].filter(Boolean).join(' · ') }; });
  for (const e of es.filter((x) => x.kind === 'activity')) out.push({ name: e.item, start: new Date(e.logged_at), min: +e.amount || null, sub: ['logged by you', e.notes].filter(Boolean).join(' · '), id: e.id });
  return out.sort((a, b) => a.start - b.start);
}
function myDay(d, m, wkts, es) {
  const acts = dayActivities(d, wkts, es), st = S.settings, g = m?.source === 'garmin';
  const row = (tile, color, name, sub, big, small, extra = '') => `<div class="act"><span class="tile" style="color:${color}">${tile}</span><div class="mid"><div>${esc(name)}</div><div class="small muted">${esc(sub)}</div></div><div class="end"><div class="num">${esc(big)}</div><div class="small muted">${esc(small)}</div></div>${extra}</div>`;
  let rows = '';
  if (m?.asleep_min != null) {
    const on = m.sleep_onset && localDate(m.sleep_onset), wk = m.wake_time && localDate(m.wake_time);
    rows += row(glyph('sleep'), 'var(--blue)', 'Sleep', [m.sleep_performance_pct != null ? `score ${fmt(m.sleep_performance_pct)}` : '', m.deep_min != null ? `deep ${hm(m.deep_min)}` : '', m.rem_min != null ? `REM ${hm(m.rem_min)}` : ''].filter(Boolean).join(' · '), hm(m.asleep_min), on && wk ? `${clock(on)} – ${clock(wk)}` : '');
  }
  for (const n of m?.naps || []) {
    const on = localDate(n.start);
    rows += row(glyph('sleep'), 'var(--blue)', 'Nap', `detected by ${cap(m.source)}`, hm(n.min), `${clock(on)} – ${clock(new Date(on.getTime() + n.min * 60000))}`);
  }
  for (const a of acts) {
    const end = a.min ? new Date(a.start.getTime() + a.min * 60000) : null;
    rows += row(glyph('move'), 'var(--accent)', a.name, a.sub, a.min ? hm(a.min) : '—', end ? `${clock(a.start)} – ${clock(end)}` : clock(a.start), a.id ? `<button class="del" data-del="${a.id}" aria-label="Delete ${esc(a.name)}">×</button>` : '');
  }
  if (!rows) rows = `<div class="empty">${m ? 'No sleep or activity recorded for this day.' : 'No band data for this day yet.'}</div>`;
  const stat = (v, l) => `<div><div class="num">${v}</div><div class="small muted">${l}</div></div>`;
  const stats = g ? `<div class="daystats">
      ${stat(m.steps != null ? Number(m.steps).toLocaleString() : '—', `of ${Number(st.steps_target).toLocaleString()} steps`)}
      ${stat(m.distance_m != null ? (m.distance_m / 1609.34).toFixed(1) : '—', 'miles')}
      ${stat(m.active_kcal != null ? fmt(m.active_kcal) : fmt(m.energy_kcal), m.active_kcal != null ? 'active kcal' : 'kcal burned')}
      ${stat(m.intensity_min != null ? fmt(m.intensity_min) : '—', 'intensity min')}
    </div>` : m ? `<div class="daystats">${stat(fmt(m.day_strain, 1), 'day strain')}${stat(fmt(m.energy_kcal), 'kcal burned')}${stat(String(acts.length), acts.length === 1 ? 'activity' : 'activities')}${stat(hm(acts.reduce((s, a) => s + (a.min || 0), 0)), 'active time')}</div>` : '';
  return `<div class="card">
    <div class="eyebrow">My day</div>
    ${((t) => t ? `<div style="margin-top:8px">${t}</div>` : '')(timeline(d, m, wkts, es))}
    <div class="acts">${rows}</div>
    ${stats}
  </div>`;
}
function timeline(d, m, wkts, es) {
  const W = 340, X = (h) => (h / 24) * W;
  let segs = '';
  if (m?.sleep_onset && m?.wake_time) {
    const on = localDate(m.sleep_onset), wk = localDate(m.wake_time);
    const start = ymd(on) === d ? on.getHours() + on.getMinutes() / 60 : 0;
    const end = wk.getHours() + wk.getMinutes() / 60;
    segs += `<rect x="${X(start)}" y="12" width="${Math.max(2, X(end) - X(start))}" height="16" rx="4" fill="var(--blue)"/>`;
  }
  for (const n of m?.naps || []) { const on = localDate(n.start), h = on.getHours() + on.getMinutes() / 60; segs += `<rect x="${X(h)}" y="12" width="${Math.max(3, X(n.min / 60))}" height="16" rx="2" fill="var(--blue)" opacity=".7"/>`; }
  for (const a of dayActivities(d, wkts, es)) { const h = a.start.getHours() + a.start.getMinutes() / 60; segs += `<rect x="${X(h)}" y="12" width="${Math.max(3, Math.min(W - X(h), X((a.min || 10) / 60)))}" height="16" rx="2" fill="var(--accent)"/>`; }
  for (const e of es.filter((x) => x.kind !== 'activity')) { const t = new Date(e.logged_at); const h = t.getHours() + t.getMinutes() / 60; const c = catOf(e.item); segs += `<circle cx="${X(h)}" cy="38" r="3.5" fill="${c === 'alcohol' ? 'var(--amber)' : c === 'caffeine' ? 'var(--coffee)' : c === 'water' ? 'var(--blue)' : '#B9C2CA'}"/>`; }
  if (!segs && d !== todayStr()) return '';
  const now = d === todayStr() ? (() => { const t = new Date(); return `<line x1="${X(t.getHours() + t.getMinutes() / 60)}" y1="4" x2="${X(t.getHours() + t.getMinutes() / 60)}" y2="44" stroke="#E8ECEF" stroke-width="2"/>`; })() : '';
  return `<svg viewBox="0 0 ${W} 62" width="100%" height="62" role="img" aria-label="Day timeline"><rect x="0" y="12" width="${W}" height="16" rx="4" fill="#1F262D"/>${segs}${now}
    <g fill="#8A949E" font-size="10"><text x="0" y="58">12a</text><text x="${X(6)}" y="58" text-anchor="middle">6a</text><text x="${X(12)}" y="58" text-anchor="middle">12p</text><text x="${X(18)}" y="58" text-anchor="middle">6p</text><text x="${W}" y="58" text-anchor="end">12a</text></g></svg>`;
}


const GEAR = `<a href="#settings" class="icon-btn gear" aria-label="Settings"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h0a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h0a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v0a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg></a>`;
// ---------- blood pressure (home) ----------
// AHA categories for a single reading.
function bpCat(sys, dia) {
  if (sys >= 180 || dia >= 120) return ['Severe', '#E5484D'];
  if (sys >= 140 || dia >= 90) return ['Stage 2', '#E5484D'];
  if (sys >= 130 || dia >= 80) return ['Stage 1', 'var(--amber)'];
  if (sys >= 120) return ['Elevated', 'var(--amber)'];
  return ['Normal', 'var(--accent)'];
}
// ---- Gauge: one arc spaced by the numbers themselves (systolic 90→190), diastolic mapped onto the same
// scale (80↔130, 90↔140, 120↔180). Whichever number is worse places the marker. Same maths in the widget.
const GAUGE_SEGS = [[0, .3, '#3DDC97'], [.3, .4, '#F2A600'], [.4, .5, '#F47230'], [.5, .9, '#EC4647'], [.9, 1, '#8E1B1F']];
function bpEq(s, d) {
  const de = d < 80 ? Math.min(119, 90 + (d - 50)) : d < 90 ? 130 + (d - 80) : 140 + (d - 90) * 4 / 3;
  return { e: Math.max(s, de), by: de > s ? 'diastolic' : s > de ? 'systolic' : 'both' };
}
const gaugeFrac = (s, d) => Math.max(0, Math.min(1, (bpEq(s, d).e - 90) / 100));
function bpDriver(s, d) {
  const c = bpCat(s, d)[0];
  if (c === 'Normal') return 'Normal';
  const sc = bpCat(s, 0)[0], dc = bpCat(0, d)[0];
  return `${c === 'Severe' ? 'Crisis range' : c} · ${sc === c && dc === c ? 'both numbers' : dc === c ? 'diastolic' : 'systolic'}`;
}
function bpGauge(main, est, W = 300) {
  const H = W * 0.56, cx = W / 2, cy = H - 10, r = W * 0.4, sw = W * 0.038;
  const pt = (f) => [cx + r * Math.cos(Math.PI * (1 + f)), cy + r * Math.sin(Math.PI * (1 + f))];
  const arc = ([a, b, col]) => { const [x0, y0] = pt(a), [x1, y1] = pt(b); return `<path d="M${x0.toFixed(1)} ${y0.toFixed(1)} A${r} ${r} 0 0 1 ${x1.toFixed(1)} ${y1.toFixed(1)}" fill="none" stroke="${col}" stroke-width="${sw}"/>`; };
  const dot = (v, big) => { if (!v) return ''; const [x, y] = pt(gaugeFrac(v.s, v.d)); return big ? `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${sw * .85}" fill="#fff" stroke="var(--card)" stroke-width="3"/>` : `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${sw * .55}" fill="var(--card)" stroke="#fff" stroke-width="2"/>`; };
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" style="display:block;max-width:${W}px;margin:0 auto" role="img" aria-label="Blood pressure gauge from normal to crisis">${GAUGE_SEGS.map(arc).join('')}${dot(est, false)}${dot(main, true)}
    <text x="${(cx - r).toFixed(0)}" y="${H}" text-anchor="middle" font-size="10" fill="#8A949E">Normal</text><text x="${(cx + r).toFixed(0)}" y="${H}" text-anchor="middle" font-size="10" fill="#8A949E">Crisis</text></svg>`;
}
// The last 7 days, each day's average of every reading (null when nothing was logged).
function bpWeek(today = todayStr()) {
  const bp = bpEntries();
  return Array.from({ length: 7 }, (_, i) => {
    const day = addDays(today, i - 6), xs = bp.filter((e) => entryDay(e) === day);
    const label = i === 6 ? 'Today' : new Date(day + 'T12:00').toLocaleDateString([], { weekday: 'short' });
    return xs.length ? { d: label, s: Math.round(mean(xs.map((e) => +e.systolic))), di: Math.round(mean(xs.map((e) => +e.diastolic))), n: xs.length } : { d: label, s: null, di: null, n: 0 };
  });
}
// Each reading as a bar from diastolic (bottom) to systolic (top), filled with its AHA category colour and labelled
// at both ends. The latest reading is bright; earlier ones are dimmed. Dashed lines mark the 130/80 goal.
const CAT_FILL = { Normal: '#3DDC97', Elevated: '#F2A600', 'Stage 1': '#F47230', 'Stage 2': '#EC4647', Severe: '#EC4647' };
function bpBars(list, W = 340) {
  if (!list.length) return '';
  const H = 170, top = 18, bot = 22, vals = list.flatMap((e) => [+e.systolic, +e.diastolic]).concat([130, 80]);
  const lo = Math.min(...vals) - 6, hi = Math.max(...vals) + 6, Y = (v) => top + (1 - (v - lo) / (hi - lo)) * (H - top - bot);
  const left = 28, step = (W - left) / list.length, bw = Math.min(26, step * 0.62);
  const guide = (v) => `<line x1="${left}" x2="${W}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}" stroke="#5B6670" stroke-dasharray="3 4"/><text x="${left - 4}" y="${(Y(v) + 4).toFixed(1)}" text-anchor="end" font-size="10" fill="#8A949E">${v}</text>`;
  const bars = list.map((e, i) => {
    const s = +e.systolic, d = +e.diastolic, last = i === list.length - 1, x = left + step * i + (step - bw) / 2, cx = x + bw / 2;
    const fill = CAT_FILL[bpCat(s, d)[0]], op = last ? 1 : 0.38;
    return `<g opacity="${op}"><rect x="${x.toFixed(1)}" y="${Y(s).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(3, Y(d) - Y(s)).toFixed(1)}" rx="${Math.min(7, bw / 3).toFixed(1)}" fill="${fill}"/>
      <text x="${cx.toFixed(1)}" y="${(Y(s) - 4).toFixed(1)}" text-anchor="middle" font-size="${last ? 12 : 10}" fill="#E8ECEF" font-family="JetBrains Mono, monospace">${s}</text>
      <text x="${cx.toFixed(1)}" y="${(Y(d) + 12).toFixed(1)}" text-anchor="middle" font-size="${last ? 12 : 10}" fill="#E8ECEF" font-family="JetBrains Mono, monospace">${d}</text></g>`;
  }).join('');
  const day = (e) => new Date(e.logged_at).toLocaleDateString([], { month: 'short', day: 'numeric' });
  const labels = list.map((e, i) => i === list.length - 1 || ((i === 0 || day(e) !== day(list[i - 1])) && i % Math.ceil(list.length / 5) === 0 && i < list.length - 2) ? `<text x="${(left + step * i + step / 2).toFixed(1)}" y="${H + 10}" text-anchor="middle" font-size="10" fill="#8A949E">${esc(i === list.length - 1 ? 'latest' : day(e))}</text>` : '').join('');
  return `<svg viewBox="0 0 ${W} ${H + 14}" width="100%" role="img" aria-label="Last ${list.length} blood-pressure readings as bars from diastolic to systolic, coloured by category">${guide(130)}${guide(80)}${bars}${labels}</svg>`;
}
function viewBP() {
  const bp = bpEntries(), last = bp.at(-1), t = todayStr();
  const morningAvg = (days) => { const xs = bp.filter((e) => entryDay(e) > addDays(t, -days) && new Date(e.logged_at).getHours() < 11); return xs.length ? { s: mean(xs.map((e) => +e.systolic)), d: mean(xs.map((e) => +e.diastolic)), n: xs.length } : null; };
  const a7 = morningAvg(7), a30 = morningAvg(30);
  const crisis = bp.slice(-3).some((e) => e.systolic >= 180 || e.diastolic >= 120);
  const g = metricsFor(t), gm = g?.source === 'garmin' ? g : null, hb = gm ? baseline('hrv_ms', t, 30, 'garmin') : { m: null };
  const cell = (k, v, sub) => `<div><div class="small muted">${k}</div><div class="num" style="font-size:17px;margin-top:4px">${v}</div><div class="small muted">${sub}</div></div>`;
  const avg = (a, label) => `<div><div class="big" style="font-size:26px">${a ? `${Math.round(a.s)}/${Math.round(a.d)}` : '—'}</div><div class="small muted">${label}${a ? ` · ${a.n} readings` : ''}</div></div>`;
  const estS = (() => { try { return ctx.estimateNow?.() || null; } catch { return null; } })();
  const est = estS ? (([s, d]) => ({ s: +s, d: +d }))(estS.value.split('/')) : null;
  const hero = a7 ? { label: '7-day morning average', s: Math.round(a7.s), d: Math.round(a7.d), n: a7.n } : last ? { label: 'Latest reading', s: +last.systolic, d: +last.diastolic } : null;
  return `
  <div class="topbar home">
    <button class="small muted sync" data-sync="2" aria-label="Sync with Garmin now"><svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg><span>${syncLabel() || 'Sync'}</span></button>
    <div class="daynav"><span class="d">BLOOD PRESSURE</span></div>
    <span></span>
  </div>
  ${syncNote()}
  ${crisis ? `<div class="card" style="border:1px solid #E5484D"><div class="h2" style="color:#FF8A8D">Reading at or above 180/120</div><div class="soft small">Re-check after 5 minutes seated. If it stays there, or you have chest pain, shortness of breath, or vision or speech changes, call 911. Otherwise contact your doctor today.</div></div>` : ''}
  <div class="card">
    <div class="row eyebrow"><span>${hero ? hero.label : 'Blood pressure'}</span><span>${a30 && a7 && a30.n > a7.n ? `30-day ${Math.round(a30.s)}/${Math.round(a30.d)}` : ''}</span></div>
    <div style="position:relative;margin-top:4px">
      ${bpGauge(hero, est)}
      <div style="position:absolute;left:0;right:0;bottom:16%;text-align:center">
        <div class="big" style="font-size:40px;line-height:1.1">${hero ? `${hero.s}/${hero.d}` : '—'}</div>
        <div class="small" style="color:${hero ? CAT_FILL[bpCat(hero.s, hero.d)[0]] : 'var(--muted)'}">${hero ? esc(bpDriver(hero.s, hero.d)) : 'Log a reading to start'}</div>
        ${hero?.n ? `<div class="small muted">${hero.n} reading${hero.n === 1 ? '' : 's'}</div>` : ''}
      </div>
    </div>
    <div class="grid2" style="margin-top:10px">
      <div class="tile"><div class="small muted"><span class="hollow"></span>Estimate now${estS ? ` ${esc(estS.sub.split(' · ')[0])}` : ''}</div><div class="num" style="font-size:18px">${est ? `${est.s}/${est.d}` : '—'}</div></div>
      <div class="tile"><div class="small muted">Latest cuff${last ? ` · ${esc(timeOf(last.logged_at))}` : ''}</div><div class="num" style="font-size:18px">${last ? `${last.systolic}/${last.diastolic}` : '—'}</div></div>
    </div>
    <div class="week">${bpWeek().map((w) => `<div><div class="small ${w.d === 'Today' ? '' : 'muted'}">${esc(w.d)}</div><div class="wd" style="${w.s ? `background:${CAT_FILL[bpCat(w.s, w.di)[0]]}` : 'border:1.5px dashed #3A424B'}"></div><div class="num" style="font-size:11px;line-height:1.25">${w.s ? `${w.s}<br>${w.di}` : '&nbsp;'}</div></div>`).join('')}</div>
    <button class="btn primary block" data-open="bp" style="margin-top:12px">Log reading</button>
  </div>
  <div class="card">
    <div class="eyebrow">Recent readings</div>
    <div style="margin-top:8px">${bpBars(bp.slice(-12))}</div>
    <div class="small muted">Last ${Math.min(12, bp.length)} readings: each bar runs from diastolic (bottom) to systolic (top). Colour = AHA category (<span style="color:#3DDC97">normal</span>, <span style="color:#F2A600">elevated</span>, <span style="color:#F47230">stage 1</span>, <span style="color:#EC4647">stage 2</span>); dashed lines = 130/80 goal. Your doctor judges averages, not one reading.</div>
  </div>
  <div class="card">
    <div class="row eyebrow"><span>Last night · Garmin</span><span>${gm ? '' : 'no data yet'}</span></div>
    <div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;margin-top:10px">
      ${cell('Sleep', gm?.asleep_min != null ? hm(gm.asleep_min) : '—', gm?.sleep_performance_pct != null ? `score ${fmt(gm.sleep_performance_pct)}` : '')}
      ${cell('HRV', gm?.hrv_ms != null ? `${fmt(gm.hrv_ms)}` : '—', hb.m ? `avg ${fmt(hb.m)}` : 'ms')}
      ${cell('Resting HR', gm?.rhr_bpm != null ? fmt(gm.rhr_bpm) : '—', 'bpm')}
      ${cell('Battery', gm?.body_battery_high != null ? fmt(gm.body_battery_high) : '—', gm?.stress_avg != null ? `stress ${fmt(gm.stress_avg)}` : '')}
    </div>
  </div>
  <!--estimate-->
  ${(() => { const ds = S.entries.filter((e) => e.kind === 'dose'), last = ds.at(-1), today = ds.filter((e) => entryDay(e) === t);
    return `<div class="card"><div class="row eyebrow"><span>Medication</span><button class="btn ghost" style="height:32px;padding:0 10px;font-size:12px" data-open="dose">Log dose</button></div>
      <div class="small" style="margin-top:6px">${last ? `Last: ${esc(last.item)}${last.amount ? ` ${+last.amount} mg` : ''} · ${esc(new Date(last.logged_at).toLocaleDateString([], { month: 'short', day: 'numeric' }))} ${esc(timeOf(last.logged_at))} (${fmt((Date.now() - new Date(last.logged_at)) / 3600000, 1)} h ago)` : 'No doses logged yet. Logging each dose lets the estimate learn how your pressure moves after it.'}</div>
      ${today.length ? `<div class="rlist" style="margin-top:6px">${today.slice().reverse().map(entryRow).join('')}</div>` : ''}</div>`; })()}
  <!--coach-->
  <div class="row" style="margin-top:18px"><div class="h1">Readings</div><a href="#trash" class="small muted" style="text-decoration:none">${(S.trash || []).length ? `Trash (${S.trash.length})` : ''}</a></div>
  <div class="card rlist">${bp.slice(-30).reverse().map(entryRow).join('') || '<div class="empty">Take 2 readings each morning: seated 5 minutes, same arm, before coffee or nicotine. Tap Log reading.</div>'}</div>`;
}

function viewHealth() {
  const m = latestMetrics();
  const vit = [['RESP', 'resp_rate', 1, ''], ['SPO₂', 'spo2_pct', 0, '%'], ['RHR', 'rhr_bpm', 0, ''], ['HRV', 'hrv_ms', 0, ''], ['TEMP', 'skin_temp_c', 1, '°']];
  const cells = vit.map(([k, f, dp, u]) => {
    const b = m ? baseline(f, m.date, 30, m.source) : { m: null }; const v = m?.[f];
    let dot = '';
    if (v != null && b.m != null && b.s) { const lo = b.m - 2 * b.s, hi = b.m + 2 * b.s; const pos = Math.max(0, Math.min(100, ((v - lo) / (hi - lo)) * 100)); dot = `<div class="range"><div class="band" style="left:25%;width:50%"></div><div class="dot" style="left:${pos}%;background:${pos < 25 || pos > 75 ? 'var(--amber)' : 'var(--accent)'}"></div></div>`; }
    return `<div style="text-align:center"><div class="small muted">${k}</div><div class="num" style="font-size:16px;margin-top:6px">${fmt(v, dp)}${u}</div>${dot}</div>`;
  }).join('');
  const bp = bpEntries(), last30 = bp.filter((e) => entryDay(e) >= addDays(todayStr(), -30));
  const morning = last30.filter((e) => new Date(e.logged_at).getHours() < 11);
  const crisis = bp.slice(-5).some((e) => e.systolic >= 180 || e.diastolic >= 120);
  const wts = S.entries.filter((e) => e.kind === 'weight' && e.weight_lb);
  return `
  <div class="topbar"><div class="h1">Health</div><a href="#settings" class="icon-btn gear" aria-label="Settings"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h0a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h0a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v0a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg></a></div>
  ${crisis ? `<div class="card" style="border:1px solid #E5484D"><div class="h2" style="color:#FF8A8D">Reading at or above 180/120</div><div class="soft small">Re-check after 5 minutes seated. If it stays there, or you have chest pain, shortness of breath, or vision or speech changes, call 911. Otherwise contact your doctor today.</div></div>` : ''}
  <div class="card">
    <div class="row eyebrow"><span>Health monitor</span><span>${m ? esc(new Date(m.date + 'T12:00').toLocaleDateString([], { month: 'short', day: 'numeric' })) + ' · ' + esc(cap(m.source)) : ''}</span></div>
    <div style="display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:4px;margin-top:12px">${cells}</div>
    <div class="small muted" style="margin-top:10px">Dot = last night; green band = your normal (30-day ±2 SD).</div>
  </div>
  <div class="card">
    <div class="row eyebrow"><span>Blood pressure</span><button class="btn ghost" style="height:32px;padding:0 10px;font-size:12px" data-open="bp">Log cuff</button></div>
    <div class="row" style="margin-top:6px;align-items:flex-end">
      <div><div class="big">${morning.length ? `${fmt(mean(morning.map((e) => e.systolic)))}/${fmt(mean(morning.map((e) => e.diastolic)))}` : '—'}</div><div class="small muted">30-day morning average</div></div>
      <div style="text-align:right"><div class="num">${bp.length} / 30</div><div class="small muted">readings to unlock estimate</div></div>
    </div>
    <div style="margin-top:8px">${line([bp.slice(-30).map((e) => e.systolic), bp.slice(-30).map((e) => e.diastolic)])}</div>
    <div class="small muted">Green systolic, blue diastolic · last 30 readings</div>
    <div class="list" style="margin-top:6px">${bp.slice(-5).reverse().map(entryRow).join('') || '<div class="empty">Take 2 readings each morning, seated 5 min, same arm, before coffee or nicotine.</div>'}</div>
  </div>
  <div class="card">
    <div class="row eyebrow"><span>Weight</span><button class="btn ghost" style="height:32px;padding:0 10px;font-size:12px" data-open="weight">Log</button></div>
    ${line([wts.slice(-60).map((e) => +e.weight_lb)])}
  </div>
  <a class="card" href="#history" style="display:flex;justify-content:space-between;text-decoration:none;color:inherit"><span>Whoop history</span><span class="muted">›</span></a>`;
}

function viewTrends() {
  const n = S.trendDays, end = todayStr(), start = addDays(end, -(n - 1));
  const days = Array.from({ length: n }, (_, i) => addDays(start, i));
  const md = days.map((d) => metricsFor(d));
  const lab = (i) => (n <= 7 ? new Date(days[i] + 'T12:00').toLocaleDateString([], { weekday: 'narrow' }) : i % Math.ceil(n / 6) === 0 ? days[i].slice(5).replace('-', '/') : '');
  const hasBand = md.some(Boolean);
  const inRange = (a, b) => S.entries.filter((e) => { const d = entryDay(e); return d >= a && d <= b; });
  const prevStart = addDays(start, -28), prevEnd = addDays(start, -1);
  const cur = inRange(start, end), prev = inRange(prevStart, prevEnd);
  const perDay = (list, c, len) => countCat(list, c) / len;
  const exMin = (a, b, len) => (S.workouts.filter((w) => { const d = String(w.started_at).slice(0, 10); return d >= a && d <= b; }).reduce((s, w) => s + (+w.duration_min || 0), 0) + inRange(a, b).filter((e) => e.kind === 'activity').reduce((s, e) => s + (+e.amount || 0), 0)) / len;
  const tennis = (a, b) => S.workouts.filter((w) => w.activity === 'tennis' && String(w.started_at).slice(0, 10) >= a && String(w.started_at).slice(0, 10) <= b).length + inRange(a, b).filter((e) => e.kind === 'activity' && /tennis/i.test(e.item)).length;
  const rows = [
    ['Nicotine / day', perDay(cur, 'nicotine', n), perDay(prev, 'nicotine', 28), 1],
    ['Exercise min / day', exMin(start, end, n), exMin(prevStart, prevEnd, 28), 0],
    ['Tennis / week', (tennis(start, end) / n) * 7, (tennis(prevStart, prevEnd) / 28) * 7, 1],
  ];
  return `
  <div class="topbar"><div class="h1">Trends</div><div class="seg">${[7, 30, 90].map((k) => `<button data-trend="${k}" class="${k === n ? 'on' : ''}">${k}D</button>`).join('')}</div></div>
  <a class="card" href="#history" style="display:flex;justify-content:space-between;text-decoration:none;color:inherit;border:1px solid var(--accent-d)"><span>Whoop history <span class="small muted">· ${S.daily.filter((r) => r.source === 'whoop').length} nights</span></span><span style="color:var(--accent)">›</span></a>
  ${hasBand ? `
  <div class="card"><div class="row eyebrow"><span>Recovery / Body Battery</span><span class="num">avg ${fmt(mean(md.map((r) => r?.recovery_pct ?? r?.body_battery_high)))}</span></div>${bars(md.map((r) => r?.recovery_pct ?? r?.body_battery_high ?? null), days.map((_, i) => lab(i)), { max: 100, color: recColor })}</div>
  <div class="card"><div class="row eyebrow"><span>Overnight HRV</span><span class="num">avg ${fmt(mean(md.map((r) => r?.hrv_ms)))} ms</span></div>${bars(md.map((r) => r?.hrv_ms ?? null), days.map((_, i) => lab(i)))}</div>
  <div class="card"><div class="row eyebrow"><span>Sleep</span><span class="num">avg ${hm(mean(md.map((r) => r?.asleep_min)))}</span></div>${bars(md.map((r) => (r?.asleep_min != null ? r.asleep_min / 60 : null)), days.map((_, i) => lab(i)), { color: (v) => (v >= 7 ? 'var(--blue)' : '#5B6670'), fmtv: (v) => v.toFixed(1) })}</div>`
  : `<div class="card"><div class="empty">No band data in the last ${n} days. Garmin sync arrives in the next phase; your Whoop data is on the History screen.</div></div>`}
  <div class="card table">
    <div class="tr eyebrow" style="border-top:0"><span>Averages</span><span>Last ${n}d</span><span>Prior 4 wk</span></div>
    ${rows.map(([k, a, b, dp]) => `<div class="tr"><span>${k}</span><span>${fmt(a, dp)}</span><span class="muted">${fmt(b, dp)}</span></div>`).join('')}
  </div>
  <div class="note">Nicotine counts only what you log here; exercise and tennis come from Garmin workouts.</div>`;
}

function viewHistory() {
  const w = S.daily.filter((r) => r.source === 'whoop');
  if (!w.length) return `<div class="topbar"><div class="h1">History</div></div><div class="card"><p>No Whoop history yet.</p><a class="btn primary" href="#settings" style="display:inline-flex;align-items:center;text-decoration:none">Import Whoop export</a></div>`;
  const mo = {};
  for (const r of w) { const k = r.date.slice(0, 7); (mo[k] = mo[k] || []).push(r); }
  const months = Object.keys(mo).filter((k) => mo[k].length >= 7);
  const recM = months.map((k) => mean(mo[k].map((r) => r.recovery_pct)));
  const bed = (r) => { if (!r.sleep_onset) return null; const h = +r.sleep_onset.slice(11, 13) + +r.sleep_onset.slice(14, 16) / 60; return h < 12 ? h + 24 : h; };
  const buckets = [['<12a', 0, 24], ['12–1', 24, 25], ['1–2', 25, 26], ['2–3', 26, 27], ['3a+', 27, 99]];
  const bv = buckets.map(([, a, b]) => mean(w.filter((r) => { const x = bed(r); return x != null && x >= a && x < b; }).map((r) => r.recovery_pct)));
  const bedMed = (() => { const xs = w.map(bed).filter((x) => x != null).sort((a, b) => a - b); const x = xs[Math.floor(xs.length / 2)]; if (x == null) return '—'; const h = Math.floor(x % 24), mi = Math.round((x % 1) * 60); return `${((h + 11) % 12) + 1}:${pad(mi)} ${h < 12 ? 'am' : 'pm'}`; })();
  const byDate = Object.fromEntries(w.map((r) => [r.date, r]));
  const alc = S.habits.filter((h) => h.item === 'alcohol' && byDate[h.date]);
  const yes = alc.filter((h) => h.answered_yes).map((h) => byDate[h.date]), no = alc.filter((h) => !h.answered_yes).map((h) => byDate[h.date]);
  const dH = mean(yes.map((r) => r.hrv_ms)) - mean(no.map((r) => r.hrv_ms)), dR = mean(yes.map((r) => r.rhr_bpm)) - mean(no.map((r) => r.rhr_bpm));
  const ten = S.workouts.filter((x) => x.source === 'whoop' && x.activity === 'tennis');
  const zones = [w.filter((r) => r.recovery_pct >= 67).length, w.filter((r) => r.recovery_pct >= 34 && r.recovery_pct < 67).length, w.filter((r) => r.recovery_pct < 34).length].map((x) => Math.round((x / w.length) * 100));
  const b = (f) => ({ m: mean(w.map((r) => r[f])), s: sd(w.map((r) => r[f])) });
  const rhr = b('rhr_bpm'), hrv = b('hrv_ms'), resp = b('resp_rate');
  const MN = 'JFMAMJJASOND';
  return `
  <div class="topbar"><div class="h1">History</div><span class="small muted" style="border:1px solid var(--line);padding:4px 8px;border-radius:999px">Source: Whoop</span></div>
  <div class="small muted">${esc(w[0].date)} – ${esc(w[w.length - 1].date)} · ${w.length} nights · ${S.workouts.filter((x) => x.source === 'whoop').length} workouts</div>
  <div class="card"><div class="eyebrow">Your baselines</div><div class="grid4" style="margin-top:8px">
    <div><div class="big" style="font-size:18px">${fmt(rhr.m)}</div><div class="small muted">RHR bpm<br>${fmt(rhr.m - rhr.s)}–${fmt(rhr.m + rhr.s)}</div></div>
    <div><div class="big" style="font-size:18px">${fmt(hrv.m)}</div><div class="small muted">HRV ms<br>${fmt(hrv.m - hrv.s)}–${fmt(hrv.m + hrv.s)}</div></div>
    <div><div class="big" style="font-size:18px">${fmt(resp.m, 1)}</div><div class="small muted">Resp /min<br>±${fmt(resp.s, 1)}</div></div>
    <div><div class="big" style="font-size:18px">${hm(mean(w.map((r) => r.asleep_min)))}</div><div class="small muted">Avg asleep<br>${Math.round((w.filter((r) => r.asleep_min < 420).length / w.length) * 100)}% &lt; 7h</div></div>
  </div></div>
  <div class="card"><div class="row eyebrow"><span>Recovery by month</span><span class="num">avg ${fmt(mean(w.map((r) => r.recovery_pct)))}%</span></div>
    ${bars(recM, months.map((k) => MN[+k.slice(5) - 1]), { max: 100, color: recColor })}
    <div style="display:flex;height:10px;border-radius:5px;overflow:hidden;margin-top:6px"><div style="width:${zones[0]}%;background:var(--accent)"></div><div style="width:${zones[1]}%;background:#5B6670"></div><div style="width:${zones[2]}%;background:#E5484D"></div></div>
    <div class="row small muted" style="margin-top:4px"><span>${zones[0]}% green</span><span>${zones[1]}% middle</span><span>${zones[2]}% red</span></div></div>
  <div class="card"><div class="eyebrow">Recovery by bedtime</div>${bars(bv, buckets.map((x) => x[0]), { max: 100, color: recColor, fmtv: (v) => Math.round(v) + '%' })}
    <div class="soft small">Typical bedtime ${bedMed}.</div></div>
  <div class="grid2" style="margin-top:12px">
    <div class="card" style="margin:0"><div class="eyebrow">Alcohol days</div>${alc.length ? `<div class="big" style="color:var(--amber);margin-top:6px">${dH > 0 ? '+' : ''}${fmt(dH)} <span class="small muted">ms HRV</span></div><div class="big" style="color:var(--amber)">${dR > 0 ? '+' : ''}${fmt(dR)} <span class="small muted">bpm RHR</span></div><div class="small muted">${yes.length} drinking vs ${no.length} dry days</div>` : '<div class="empty">No journal data.</div>'}</div>
    <div class="card" style="margin:0"><div class="eyebrow">Tennis</div><div class="big" style="margin-top:6px">${ten.length} <span class="small muted">sessions</span></div><div class="big">${fmt(ten.reduce((s, x) => s + (+x.duration_min || 0), 0) / 60, 1)} <span class="small muted">hours</span></div><div class="small muted">${ten.filter((x) => x.strain >= 17).length} hard (strain 17+)</div></div>
  </div>
  <div class="note">Whoop and Garmin calculate HRV and recovery differently, so Garmin data will start a new line rather than continue this one. Habits logged "yes" almost every day (nicotine, caffeine) can't be measured from this history.</div>`;
}

function viewSettings() {
  const st = S.settings, phone = !!garminBridge();
  const f = (k, l, step = 1) => `<label for="s-${k}">${l}</label><input id="s-${k}" name="${k}" type="number" inputmode="decimal" step="${step}" value="${esc(st[k])}">`;
  return `
  <div class="topbar"><div class="h1">Settings</div><span></span></div>
  <div class="card">
    <div class="eyebrow">Garmin</div>
    <p class="soft small">Last sync: ${S.settings.last_garmin_sync ? esc(new Date(S.settings.last_garmin_sync).toLocaleString()) : 'never'}. The app syncs when you open it and every 5 minutes while it is open.</p>
    <div class="grid2"><button class="btn primary" data-sync="7">Sync now</button><button class="btn ghost" data-sync="120">Backfill 120 days</button></div>
    <p id="sync-status" class="small muted" role="status"></p>
  </div>
  ${healthBridge() ? `<div class="card">
    <div class="eyebrow">Apple Health</div>
    <p class="soft small">Brings in blood-pressure readings from Apple Health, including ones you log in Garmin Connect if it writes to Apple Health. Read-only: nothing is written back. Log each reading in one place only.</p>
    ${healthOn() ? `<p class="small">Connected. Readings come in with each sync.</p><div class="grid2"><button class="btn primary" data-hk-import>Import now</button><button class="btn ghost" data-hk-off>Turn off</button></div>`
      : `<button class="btn primary block" data-hk-connect>Connect Apple Health</button>`}
    <p id="hk-status" class="small muted" role="status"></p>
  </div>` : ''}
  ${phone ? `<div class="card">
    <div class="eyebrow">Garmin key on this iPhone</div>
    <p class="soft small">Garmin refuses token requests from the sync server, so this iPhone asks for the token itself. The key stays in this iPhone's keychain and is never shown again.</p>
    ${S.garminKey ? `<p class="small">Key saved on this iPhone.</p><button class="btn ghost" data-gkey-clear>Remove key</button>`
      : `<form id="gkey-form"><label for="gkey">Personal API key (from Garmin Connect › Settings › Personal API Key)</label><input id="gkey" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" required><button class="btn primary block" style="margin-top:8px">Save key on this iPhone</button></form>`}
  </div>` : ''}
  <div class="card">
    <div class="eyebrow">Whoop history</div>
    <p class="soft small">${S.daily.filter((r) => r.source === 'whoop').length} nights imported. To add a newer export: in the Whoop app go to More › App Settings › Data Export, then pick the .zip you receive (or its CSV files). Re-importing updates nights instead of duplicating them.</p>
    <label for="whoop-file">Whoop export</label><input id="whoop-file" type="file" accept=".zip,.csv" multiple>
    <p id="import-status" class="small muted" role="status"></p>
  </div>
  ${window.webkit?.messageHandlers?.widget ? `<div class="card"><div class="eyebrow">Home-screen widget</div><div class="small ${S.widgetErr ? '' : 'muted'}" style="margin-top:6px;${S.widgetErr ? 'color:var(--amber)' : ''}">${S.widgetSaved ? `Widget updated ${esc(S.widgetSaved.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))}.` : S.widgetErr ? `Widget not updated: ${esc(S.widgetErr)}` : 'The widget updates each time this screen or the BP screen redraws.'}</div></div>` : ''}
  <a class="card" href="#trash" style="display:flex;justify-content:space-between;text-decoration:none;color:inherit"><span>Trash <span class="small muted">· ${(S.trash || []).length} item${(S.trash || []).length === 1 ? '' : 's'}</span></span><span class="muted">›</span></a>
  <div class="card"><div class="eyebrow">Change password</div>${pwForm('New password (at least 8 characters)')}</div>
  <div class="card"><div class="small muted">Signed in as ${esc(S.user?.email)}</div><button class="btn ghost block" id="signout" style="margin-top:10px">Sign out</button></div>`;
}

// ---------- log sheet ----------
// Food, drinks and workouts are not logged here: workouts come from Garmin, and food/drink tracking was dropped.
const LOG_KINDS = { bp: 'Blood pressure', dose: 'Medication' };
const HIDDEN_KINDS = ['food', 'drink', 'activity'];
const quickItems = () => { const v = (S.settings?.quick_items || []).filter((q) => (QUICK[q]?.kind || (catOf(q) === 'nicotine' ? 'vice' : 'drink')) === 'vice'); return v.length ? v : ['Nicotine pouch']; };
function nowLocalInput(d) {
  const base = d && d !== todayStr() ? new Date(d + 'T12:00') : new Date();
  return `${ymd(base)}T${pad(base.getHours())}:${pad(base.getMinutes())}`;
}
function sheetForm(kind) {
  const day = addDays(todayStr(), S.dayOffset);
  if (kind === 'bp' || kind === 'dose') {
    const lastDose = S.entries.filter((e) => e.kind === 'dose').at(-1);
    const fld = (id, label, input, unit = '') => `<div class="fld"><label for="${id}">${label}</label>${input}${unit ? `<span class="unit">${unit}</span>` : ''}</div>`;
    const top = kind === 'bp'
      ? fld('f-sys', 'Systolic', '<input id="f-sys" name="systolic" type="number" inputmode="numeric" required min="60" max="260" placeholder="120">', 'mmHg')
        + fld('f-dia', 'Diastolic', '<input id="f-dia" name="diastolic" type="number" inputmode="numeric" required min="30" max="180" placeholder="80">', 'mmHg')
        + fld('f-pulse', 'Pulse', '<input id="f-pulse" name="pulse" type="number" inputmode="numeric" min="30" max="220" placeholder="Optional">', 'bpm')
      : fld('f-item', 'Medication', `<input id="f-item" class="txt" name="item" required value="${esc(lastDose?.item || '')}" placeholder="Benazepril" autocapitalize="words">`)
        + fld('f-amt', 'Dose', `<input id="f-amt" name="dose_mg" type="number" inputmode="decimal" step="0.5" value="${esc(lastDose?.amount ?? '')}" placeholder="Optional">`, 'mg');
    const conf = kind === 'bp' ? `<div class="fld"><label for="f-conf">Caffeine, nicotine or exercise<div class="small muted">in the last 30 minutes</div></label><span class="switch"><input id="f-conf" type="checkbox" name="confound"><span></span></span></div>` : '';
    return `<form id="log-form" data-kind="${kind}">
      <div class="group">${top}</div>
      <div class="group">${conf}${fld('f-time', 'Time', `<input id="f-time" name="time" type="datetime-local" value="${nowLocalInput(day)}">`)}${fld('f-notes', 'Notes', '<input id="f-notes" class="txt" name="notes" placeholder="Optional">')}</div>
      <button class="btn primary block">Save</button></form>`;
  }
  const t = `<label for="f-time">${kind === 'activity' ? 'Started at' : 'Time'}</label><input id="f-time" name="time" type="datetime-local" value="${nowLocalInput(day)}">`;
  const opts = (xs) => xs.map((x) => `<option>${esc(x)}</option>`).join('');
  const body = {
    food: `<label for="f-item">What</label><input id="f-item" name="item" required placeholder="Chicken, rice, broccoli"><div class="grid2"><div><label for="f-kcal">kcal</label><input id="f-kcal" name="kcal" type="number" inputmode="numeric"></div><div><label for="f-p">Protein g</label><input id="f-p" name="protein_g" type="number" inputmode="numeric"></div></div>`,
    drink: `<label for="f-item">Drink</label><select id="f-item" name="item">${opts(['Water', 'Coffee', 'Espresso', 'Tea', 'Energy drink', 'Beer', 'Wine', 'Cocktail', 'Liquor', 'Seltzer (alcoholic)', 'Soda', 'Protein shake', 'Other'])}</select><div class="grid2"><div><label for="f-amt">How many</label><input id="f-amt" name="amount" type="number" value="1" min="0.5" step="0.5"></div><div><label for="f-kcal">kcal (optional)</label><input id="f-kcal" name="kcal" type="number"></div></div>`,
    vice: `<label for="f-item">What</label><select id="f-item" name="item">${opts(['Nicotine pouch', 'Vape', 'Cigarette', 'Cigar', 'Other'])}</select><label for="f-amt">How many</label><input id="f-amt" name="amount" type="number" value="1" min="1">`,
    bp: `<div class="grid3"><div><label for="f-sys">Systolic</label><input id="f-sys" name="systolic" type="number" inputmode="numeric" required min="60" max="260"></div><div><label for="f-dia">Diastolic</label><input id="f-dia" name="diastolic" type="number" inputmode="numeric" required min="30" max="180"></div><div><label for="f-pulse">Pulse</label><input id="f-pulse" name="pulse" type="number" inputmode="numeric"></div></div>
      <label style="display:flex;gap:8px;align-items:center;font-size:14px;color:var(--ink)"><input type="checkbox" name="confound" style="width:20px;height:20px"> Nicotine, caffeine or exercise in the last 30 min</label>`,
    weight: `<label for="f-w">Weight (lb)</label><input id="f-w" name="weight_lb" type="number" step="0.1" inputmode="decimal" required>`,
    activity: `<label for="f-item">Activity</label><select id="f-item" name="item">${opts(['Tennis', 'Walk', 'Weights', 'Run', 'Bike', 'Swim', 'Golf', 'Pickleball', 'Yoga', 'Hike', 'Other'])}</select><label for="f-amt">Minutes</label><input id="f-amt" name="amount" type="number" inputmode="numeric" value="60" min="1">`,
    dose: `<label for="f-item">Medication</label><input id="f-item" name="item" required value="${esc(S.entries.filter((e) => e.kind === 'dose').at(-1)?.item || '')}" placeholder="e.g. Benazepril" autocapitalize="words">
      <label for="f-amt">Dose (mg, optional)</label><input id="f-amt" name="dose_mg" type="number" inputmode="decimal" step="0.5" value="${esc(S.entries.filter((e) => e.kind === 'dose').at(-1)?.amount ?? '')}">`,
    note: `<label for="f-item">Note</label><textarea id="f-item" name="item" required></textarea>`,
  }[kind];
  return `<form id="log-form" data-kind="${kind}">${body}${kind === 'note' ? '' : `<label for="f-notes">Notes</label><input id="f-notes" name="notes">`}${t}<button class="btn primary block" style="margin-top:14px">Save</button></form>`;
}
function openSheet(kind = 'bp') {
  $('#sheet').hidden = false;
  $('#sheet-title').textContent = 'Log';
  $('#sheet-title').textContent = 'Log';
  $('#sheet-body').innerHTML = `<div class="segc" role="tablist">${Object.entries(LOG_KINDS).map(([k, l]) => `<button type="button" role="tab" aria-selected="${k === kind}" class="${k === kind ? 'on' : ''}" data-kind-tab="${k}">${l}</button>`).join('')}</div>${sheetForm(kind)}`;
}
const closeSheet = () => { $('#sheet').hidden = true; };

async function insertEntry(row) {
  const { data, error } = await sb.from('entries').insert(row).select().single();
  if (error) { toast('Could not save: ' + error.message); return null; }
  S.entries.push(data); S.entries.sort((a, b) => new Date(a.logged_at) - new Date(b.logged_at));
  render();
  if (data.kind === 'bp' && (data.systolic >= 180 || data.diastolic >= 120)) location.hash = '#health';
  return data;
}
async function deleteEntry(id) {
  const gone = S.entries.find((e) => String(e.id) === String(id));
  const { data, error } = await sb.from('entries').update({ deleted_at: new Date().toISOString() }).eq('id', id).select().single();
  if (error) return toast('Could not delete: ' + error.message);
  S.entries = S.entries.filter((e) => String(e.id) !== String(id));
  S.trash = [...(S.trash || []), data || { ...gone, deleted_at: new Date().toISOString() }]; render();
  if (gone) toast(gone.kind === 'bp' ? `Moved ${gone.systolic}/${gone.diastolic} to trash` : 'Moved to trash', { label: 'Undo', run: () => restoreEntry(gone.id) });
}
// Take an entry back out of the trash, exactly as it was.
async function restoreEntry(id) {
  const { data, error } = await sb.from('entries').update({ deleted_at: null }).eq('id', id).select().single();
  if (error) return toast('Could not restore: ' + error.message);
  S.trash = (S.trash || []).filter((e) => String(e.id) !== String(id));
  S.entries.push(data); S.entries.sort((a, b) => new Date(a.logged_at) - new Date(b.logged_at)); render();
  toast('Restored');
}
async function purgeEntry(id) {
  const { error } = await sb.from('entries').delete().eq('id', id);
  if (error) return toast('Could not delete: ' + error.message);
  S.trash = (S.trash || []).filter((e) => String(e.id) !== String(id)); render();
}
function viewTrash() {
  const tr = (S.trash || []).slice().sort((a, b) => Date.parse(b.deleted_at) - Date.parse(a.deleted_at));
  const left = (e) => Math.max(0, 30 - Math.floor((Date.now() - Date.parse(e.deleted_at)) / 86400000));
  return `<div class="topbar"><div class="h1">Trash</div><a href="#settings" class="muted" style="padding:12px 0">Back</a></div>
  <div class="small muted" style="margin-bottom:8px">Deleted readings and doses stay here for 30 days, then are removed for good.</div>
  <div class="card list">${tr.map((e) => `<div class="item"><div><div>${e.kind === 'bp' ? `${e.systolic}/${e.diastolic}` : esc(e.item)}${e.kind === 'dose' && e.amount ? ` ${+e.amount} mg` : ''}</div>
    <div class="small muted">${esc(new Date(e.logged_at).toLocaleDateString([], { month: 'short', day: 'numeric' }))} ${esc(timeOf(e.logged_at))} · ${left(e)} day${left(e) === 1 ? '' : 's'} left</div></div>
    <div class="row" style="gap:6px"><button class="btn ghost" style="height:32px;padding:0 10px;font-size:12px" data-restore="${e.id}">Restore</button><button class="btn ghost" style="height:32px;padding:0 8px;font-size:12px" data-purge="${e.id}">Delete now</button></div></div>`).join('') || '<div class="empty">Trash is empty.</div>'}</div>`;
}
async function quickLog(name) {
  const q = QUICK[name] || { kind: catOf(name) === 'nicotine' ? 'vice' : 'drink' };
  const day = addDays(todayStr(), S.dayOffset);
  const at = S.dayOffset === 0 ? new Date() : new Date(day + 'T12:00');
  const e = await insertEntry({ kind: q.kind, item: name, amount: 1, unit: q.unit || null, kcal: q.kcal ?? null, protein_g: q.protein_g ?? null, logged_at: at.toISOString() });
  if (e) toast(`${name} logged`, { label: 'Undo', run: () => deleteEntry(e.id) });
}

// ---------- garmin sync ----------
function syncLabel() {
  if (S.syncing) return 'Syncing…';
  const t = S.settings?.last_garmin_sync; if (!t) return '';
  return new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}
// 2. a failed sync is one quiet line under the header; tap it for Garmin's full message
function syncNote() {
  if (!S.syncErr) return '';
  const e = S.syncErr, short = /from this iPhone/.test(e) ? 'Garmin refused the token request from this iPhone.'
    : /HTTP 5\d\d|sync server/.test(e) ? (garminBridge() && !S.garminKey ? 'Garmin blocks the sync server. Add your Garmin key in Settings on this iPhone.' : garminBridge() ? 'Garmin sync failed. Retrying automatically.' : "Garmin blocks the sync server. Open the iPhone app to sync.")
    : /HTTP 40[13]|rejected/.test(e) ? 'Garmin rejected the API key. Replace it in Supabase.'
    : /HTTP 429|too many/.test(e) ? 'Garmin is rate-limiting. Retrying later.' : 'Garmin sync failed. Retrying automatically.';
  return `<button class="syncnote" data-syncnote aria-expanded="false"><span class="dot"></span><span class="s">${esc(short)}</span><span class="full">${esc(e)}</span></button>`;
}
// The iPhone app (native shell) can fetch Garmin's token from the phone's own connection; Garmin refuses the server's.
const garminBridge = () => (DEMO ? null : window.webkit?.messageHandlers?.garmin || null);
// Apple Health (iPhone app only): blood-pressure readings stored there, e.g. by Garmin Connect. Read-only.
const healthBridge = () => (DEMO ? null : window.webkit?.messageHandlers?.health || null);
const healthOn = () => { try { return localStorage.getItem('appleHealthBP') === '1'; } catch { return false; } };
async function importHealthBP(days = 30) {
  const h = healthBridge(); if (!h || !healthOn()) return 0;
  const r = await h.postMessage({ action: 'bp', days });
  const mine = S.entries.filter((e) => e.kind === 'bp' && (e.source || 'app') === 'app');
  const have = new Set([...S.entries, ...(S.trash || [])].map((e) => e.ext_id).filter(Boolean));
  // Key on time and values, not Apple's sample id: Garmin Connect deletes and rewrites its Apple Health samples on every sync.
  const key = (x) => `hk-${new Date(x.start).toISOString().slice(0, 16)}-${x.sys}-${x.dia}`;
  const rows = (r?.readings || []).filter((x) => !have.has(key(x)) && !have.has('hk-' + x.uuid)).filter((x) => !mine.some((e) => Math.abs(new Date(e.logged_at) - new Date(x.start)) < 10 * 60000 && +e.systolic === x.sys && +e.diastolic === x.dia))
    .map((x) => ({ kind: 'bp', item: 'Blood pressure', systolic: x.sys, diastolic: x.dia, amount: 1, notes: x.source ? `via ${x.source}` : '', logged_at: x.start, source: 'apple_health', ext_id: key(x) }));
  if (!rows.length) return 0;
  const { error } = await sb.from('entries').upsert(rows, { onConflict: 'owner,ext_id' });
  if (error) throw new Error('Apple Health: ' + error.message);
  return rows.length;
}
async function phoneKeyStatus() {
  const b = garminBridge(); if (!b) return false;
  if (S.garminKey == null) { try { S.garminKey = !!(await b.postMessage({ action: 'status' }))?.hasKey; } catch { S.garminKey = false; } }
  return S.garminKey;
}
async function invokeSync(body) {
  const { data, error } = await sb.functions.invoke('garmin-sync', { body });
  if (!error) return { data };
  let b = {}; try { b = await error.context.json(); } catch {}
  if (b.needToken) return { needToken: true };
  throw new Error(b.error || error.message);
}
async function garminSync(days = 7, quiet = true) {
  if (S.syncing) return; S.syncing = true; if (!quiet) render();
  const st = $('#sync-status'); if (st) st.textContent = `Syncing ${days} days…`;
  try {
    const phone = await phoneKeyStatus();
    let r = await invokeSync(phone ? { days, clientToken: true } : { days });
    if (r.needToken) {
      const t = await garminBridge().postMessage({ action: 'token' });
      if (t?.status !== 200) throw new Error(`Garmin token request from this iPhone failed (HTTP ${t?.status}). ${String(t?.body || '').replace(/<[^>]*>/g, ' ').slice(0, 140)}`);
      r = await invokeSync({ days, token: t.body });
      if (r.needToken) throw new Error('Garmin did not accept the token from this iPhone.');
    }
    const data = r.data;
    let hk = 0; try { hk = await importHealthBP(); } catch (e) { data.errors = [...(data.errors || []), e.message]; }
    S.syncErr = null;
    await loadAll();
    const bad = Object.entries(data.endpoints || {}).filter(([, v]) => !String(v).startsWith('HTTP 200')).map(([k, v]) => `${k} ${v}`);
    const msg = `Garmin: ${data.days} days, ${data.workouts} workouts${hk ? `; Apple Health: ${hk} BP readings` : ''}.` + (bad.length ? ` Problems: ${bad.join(', ')}` : '') + (data.errors?.length ? ` ${data.errors.join('; ')}` : '');
    if (st) st.textContent = msg; else if (!quiet || bad.length) toast(msg);
  } catch (e) {
    S.syncFailAt = Date.now(); S.syncErr = e.message;
    if (st) st.textContent = 'Sync failed: ' + e.message;
  } finally { S.syncing = false; if (!$('#sync-status')) render(); }
}

// ---------- routing & events ----------
const VIEWS = { home: viewBP, settings: viewSettings, trash: viewTrash };
const ctx = { S, sb, $, esc, fmt, mean, addDays, todayStr, ymd, entryDay, entriesOn, countCat, catOf, metricsFor, bpEntries, line, bars, donut, VIEWS, render, toast, insertEntry };
install(ctx);
function render() {
  const tab = (location.hash.slice(1) || 'home');
  const v = VIEWS[tab] ? tab : 'home';
  try { $('#view').innerHTML = VIEWS[v](); } catch (err) { console.error(err); $('#view').innerHTML = `<div class="card">Something went wrong drawing this screen: ${esc(err.message)}</div>`; }
  document.querySelectorAll('#tabs a').forEach((a) => a.classList.toggle('on', a.dataset.tab === v));
  pinRings();
  pushWidget();
  if (v === 'coach') requestAnimationFrame(() => window.scrollTo(0, document.documentElement.scrollHeight));
}
// Home-screen widget (iPhone app only): hand the shell a small summary of today; it keeps it for the widget.
function pushWidget() {
  const h = !DEMO && window.webkit?.messageHandlers?.widget;
  if (!h || !S.settings) return;
  const d = todayStr(), m = metricsFor(d), g = m?.source === 'garmin' ? m : null, num = (v) => (v == null ? null : +v);
  const sleepPct = num(m?.sleep_performance_pct), batt = num(g?.body_battery_high), strain = g ? garminStrain(g, d) : num(m?.day_strain);
  const bp = bpEntries().at(-1);
  const am7 = bpEntries().filter((e) => entryDay(e) > addDays(d, -7) && new Date(e.logged_at).getHours() < 11);
  const bp7 = am7.length ? { s: mean(am7.map((e) => +e.systolic)), d: mean(am7.map((e) => +e.diastolic)), n: am7.length } : null;
  const hb = m ? baseline('hrv_ms', d, 30, m.source) : { m: null };
  const short = (iso) => new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' });
  const on = m?.sleep_onset && localDate(m.sleep_onset), wk = m?.wake_time && localDate(m.wake_time);
  const snap = {
    v: 1, at: new Date().toISOString(), day: d, synced: syncLabel() || '',
    rings: [
      { label: 'Sleep', value: sleepPct == null ? '—' : `${Math.round(sleepPct)}%`, frac: sleepPct == null ? null : sleepPct / 100, color: 'blue' },
      g ? { label: 'Battery', value: batt == null ? '—' : String(Math.round(batt)), frac: batt == null ? null : batt / 100, color: batt == null ? 'gray' : batt >= 60 ? 'green' : batt >= 30 ? 'amber' : 'red' }
        : { label: 'Recovery', value: m?.recovery_pct == null ? '—' : `${Math.round(m.recovery_pct)}%`, frac: m?.recovery_pct == null ? null : m.recovery_pct / 100, color: 'green' },
      { label: 'Strain', value: strain == null ? '—' : strain.toFixed(1), frac: strain == null ? null : strain / 21, color: 'amber' },
    ],
    stats: [
      { label: 'Blood pressure', value: bp ? `${bp.systolic}/${bp.diastolic}` : '—', sub: bp ? short(bp.logged_at) : '' },
      { label: 'BP 7-day AM', value: bp7 ? `${Math.round(bp7.s)}/${Math.round(bp7.d)}` : '—', sub: bp7 ? `${bp7.n} readings` : '' },
      { label: 'Asleep', value: hm(m?.asleep_min), sub: on && wk ? `${clock(on)} – ${clock(wk)}` : '' },
      { label: 'HRV', value: m?.hrv_ms == null ? '—' : `${Math.round(m.hrv_ms)} ms`, sub: hb.m ? `30-day avg ${Math.round(hb.m)}` : '' },
      { label: 'Resting HR', value: m?.rhr_bpm == null ? '—' : `${Math.round(m.rhr_bpm)} bpm`, sub: '' },
      { label: 'Stress', value: g?.stress_avg == null ? '—' : String(Math.round(g.stress_avg)), sub: g?.stress_avg == null ? '' : 'avg today' },
    ],
    steps: g?.steps == null ? null : Math.round(g.steps), stepsGoal: +S.settings.steps_target || 9000,
    bp: (() => {
      const all = bpEntries(), am = (n) => { const xs = all.filter((e) => entryDay(e) > addDays(d, -n) && new Date(e.logged_at).getHours() < 11); return xs.length ? { label: `${n}-day AM`, value: `${Math.round(mean(xs.map((e) => +e.systolic)))}/${Math.round(mean(xs.map((e) => +e.diastolic)))}`, sub: `${xs.length} reading${xs.length > 1 ? 's' : ''}` } : null; };
      const c = bp ? bpCat(+bp.systolic, +bp.diastolic) : null, tone = { Normal: 'green', Elevated: 'amber', 'Stage 1': 'amber', 'Stage 2': 'red', Severe: 'red' };
      return {
        latest: bp ? { value: `${bp.systolic}/${bp.diastolic}`, sub: `${short(bp.logged_at)} · ${timeOf(bp.logged_at)}${bp.pulse ? ` · pulse ${bp.pulse}` : ''}`, cat: c[0], color: tone[c[0]] } : null,
        avg7: am(7), avg30: am(30), estimate: (() => { try { return ctx.estimateNow?.() || null; } catch { return null; } })(),
        series: all.slice(-14).map((e) => [+e.systolic, +e.diastolic]),
        week: bpWeek(d).map((w) => ({ d: w.d, s: w.s, di: w.di })),
      };
    })(),
    night: [
      { label: 'Sleep', value: hm(m?.asleep_min), sub: sleepPct == null ? '' : `score ${Math.round(sleepPct)}` },
      { label: 'HRV', value: m?.hrv_ms == null ? '—' : `${Math.round(m.hrv_ms)} ms`, sub: hb.m ? `avg ${Math.round(hb.m)}` : '' },
      { label: 'Resting HR', value: m?.rhr_bpm == null ? '—' : `${Math.round(m.rhr_bpm)} bpm`, sub: '' },
    ],
  };
  const key = JSON.stringify({ ...snap, at: '' });
  if (key === pushWidget.last) return;
  pushWidget.last = key;
  try {
    const r = h.postMessage(JSON.stringify(snap));
    if (r && typeof r.then === 'function') r.then((x) => { S.widgetSaved = x?.saved ? new Date() : null; S.widgetErr = x?.saved ? '' : (x?.error || 'not saved'); }).catch((e) => { S.widgetErr = String(e?.message || e); });
  } catch (e) { S.widgetErr = String(e?.message || e); }
}
window.addEventListener('hashchange', () => { window.scrollTo(0, 0); render(); });
// Home rings: once they reach the top they pin there and shrink over the next 90px of scroll.
function pinRings() {
  const r = $('#rings'); if (!r) return;
  const hold = r.parentElement, top = hold.getBoundingClientRect().top;
  // Keep the space the rings take while they are pinned; measure it fresh whenever they sit in the page.
  if (top > 0 && !r.classList.contains('pinned')) { hold.style.height = ''; hold.dataset.h = hold.offsetHeight; }
  else if (!hold.style.height) hold.style.height = (hold.dataset.h || hold.offsetHeight) + 'px';
  const k = Math.max(0, Math.min(1, -top / 90));
  r.classList.toggle('pinned', top <= 0);
  r.classList.toggle('compact', k > 0.55);
  r.style.setProperty('--s', (96 - 68 * k).toFixed(1) + 'px');
}
window.addEventListener('scroll', pinRings, { passive: true });
window.addEventListener('resize', () => { const r = $('#rings'); if (r) { r.parentElement.style.height = ''; delete r.parentElement.dataset.h; } pinRings(); });

document.addEventListener('click', async (ev) => {
  const t = ev.target.closest('button, a'); if (!t) return;
  if (t.id === 'fab') return openSheet('bp');
  if (t.id === 'sheet-close') return closeSheet();
  if (t.dataset.kindTab) return openSheet(t.dataset.kindTab);
  if (t.dataset.open) return openSheet(t.dataset.open);
  if (t.dataset.quick) return quickLog(t.dataset.quick);
  if (t.dataset.del) return deleteEntry(t.dataset.del);
  if (t.dataset.restore) return restoreEntry(t.dataset.restore);
  if (t.dataset.purge) { if (t.dataset.armed !== '1') { t.dataset.armed = '1'; t.textContent = 'Tap again'; return; } return purgeEntry(t.dataset.purge); }
  if (t.dataset.day) { S.dayOffset = Math.min(0, S.dayOffset + +t.dataset.day); return render(); }
  if (t.dataset.trend) { S.trendDays = +t.dataset.trend; return render(); }
  if ('hkConnect' in t.dataset || 'hkImport' in t.dataset) {
    const st = $('#hk-status');
    try {
      if ('hkConnect' in t.dataset) { await healthBridge().postMessage({ action: 'connect' }); try { localStorage.setItem('appleHealthBP', '1'); } catch {} }
      if (st) st.textContent = 'Reading Apple Health…';
      const n = await importHealthBP(365); await loadAll(); render();
      const s2 = $('#hk-status'); if (s2) s2.textContent = n ? `${n} blood-pressure readings imported.` : 'No new blood-pressure readings in Apple Health.';
    } catch (e) { const s2 = $('#hk-status'); if (s2) s2.textContent = 'Apple Health: ' + e.message; }
    return;
  }
  if ('hkOff' in t.dataset) { try { localStorage.removeItem('appleHealthBP'); } catch {} return render(); }
  if ('gkeyClear' in t.dataset) { await garminBridge()?.postMessage({ action: 'clearKey' }); S.garminKey = false; return render(); }
  if ('syncnote' in t.dataset) { t.setAttribute('aria-expanded', String(t.classList.toggle('open'))); return; }
  if (t.dataset.sync) return garminSync(+t.dataset.sync, false);
  if (t.id === 'signout') { await sb.auth.signOut(); location.hash = ''; return; }
});
$('#sheet').addEventListener('click', (e) => { if (e.target.id === 'sheet') closeSheet(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#sheet').hidden) closeSheet(); });

document.addEventListener('submit', async (ev) => {
  const f = ev.target;
  if (f.id === 'log-form') {
    ev.preventDefault();
    const fd = Object.fromEntries(new FormData(f));
    const kind = f.dataset.kind;
    const n = (k) => (fd[k] === '' || fd[k] == null ? null : +fd[k]);
    const row = { kind, item: (fd.item || '').trim() || LOG_KINDS[kind], amount: n('amount') ?? 1, kcal: n('kcal'), protein_g: n('protein_g'),
      systolic: n('systolic'), diastolic: n('diastolic'), pulse: n('pulse'), weight_lb: n('weight_lb'),
      notes: [fd.notes, fd.confound ? 'confounded' : ''].filter(Boolean).join(' · '), logged_at: new Date(fd.time).toISOString() };
    if (kind === 'bp') row.item = 'Cuff reading';
    if (kind === 'dose') row.amount = n('dose_mg');
    if (kind === 'weight') row.item = 'Weigh-in';
    if (kind === 'drink' && row.kcal == null && QUICK[row.item]) row.kcal = (QUICK[row.item].kcal || 0) * row.amount;
    if (await insertEntry(row)) { closeSheet(); toast('Saved'); }
  }
  if (f.id === 'settings-form') {
    ev.preventDefault();
    const fd = Object.fromEntries(new FormData(f));
    const upd = { steps_target: +fd.steps_target, quick_items: fd.quick.split(',').map((s) => s.trim()).filter(Boolean), updated_at: new Date().toISOString() };
    const { data, error } = await sb.from('settings').update(upd).eq('owner', S.user.id).select().single();
    if (error) return toast('Could not save: ' + error.message);
    S.settings = data; toast('Settings saved');
  }
});
document.addEventListener('change', async (ev) => {
  if (ev.target.id !== 'whoop-file' || !ev.target.files.length) return;
  const st = $('#import-status');
  try {
    const { importWhoop } = await import('./importer.js?v=41');
    const r = await importWhoop(sb, ev.target.files, (m) => { st.textContent = m; });
    st.textContent = `Imported ${r.daily} nights, ${r.workouts} workouts, ${r.habits} journal answers. Loading…`;
    await loadAll(); st.textContent = `Done: ${r.daily} nights, ${r.workouts} workouts, ${r.habits} journal answers.`;
  } catch (e) { st.textContent = 'Import failed: ' + e.message; }
});

// ---------- auth ----------
async function authSubmit(mode) {
  const email = $('#email').value.trim(), password = $('#password').value, msg = $('#auth-msg');
  if (!email || password.length < 8) { msg.textContent = 'Enter your email and a password of at least 8 characters.'; return; }
  msg.textContent = mode === 'up' ? 'Creating account…' : 'Signing in…';
  const { error, data } = mode === 'up' ? await sb.auth.signUp({ email, password }) : await sb.auth.signInWithPassword({ email, password });
  if (error) { msg.textContent = /private/i.test(error.message) || /Database error/i.test(error.message) ? 'This app is private to its owner.' : error.message; return; }
  if (mode === 'up' && !data.session) msg.textContent = 'Check your email and tap the confirmation link, then come back and sign in.';
}
$('#auth-form').addEventListener('submit', (e) => { e.preventDefault(); authSubmit('in'); });
$('#signup').addEventListener('click', () => authSubmit('up'));
// Forgotten password: Supabase emails a link that opens this app with a one-time recovery session.
$('#forgot').addEventListener('click', async () => {
  const email = $('#email').value.trim(), msg = $('#auth-msg');
  if (!email) { msg.textContent = 'Type your email above first, then tap Forgot password.'; return; }
  msg.textContent = 'Sending…';
  const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
  msg.textContent = error ? error.message : 'If that email has an account, a reset link is on its way. Open it on this device.';
});
const pwForm = (label) => `<form id="pw-form"><label for="new-pw">${label}</label><input id="new-pw" name="pw" type="password" autocomplete="new-password" minlength="8" required><label for="new-pw2">Repeat it</label><input id="new-pw2" name="pw2" type="password" autocomplete="new-password" minlength="8" required><p id="pw-msg" class="small muted" role="status"></p><button class="btn primary block" style="margin-top:8px">Save new password</button></form>`;
function openRecovery() {
  $('#sheet').hidden = false; $('#sheet-title').textContent = 'Set a new password';
  $('#sheet-body').innerHTML = pwForm('New password (at least 8 characters)');
}
document.addEventListener('submit', async (ev) => {
  if (ev.target.id !== 'gkey-form') return;
  ev.preventDefault();
  const inp = $('#gkey'), key = inp.value.trim(); inp.value = '';
  if (!key) return;
  try {
    const r = await garminBridge().postMessage({ action: 'setKey', key });
    if (!r?.ok) return toast('Could not save the key on this iPhone');
    S.garminKey = true; S.syncFailAt = 0; S.syncErr = null; toast('Key saved on this iPhone'); render();
    garminSync(7, false);
  } catch (e) { toast('Could not save the key: ' + e.message); }
});
document.addEventListener('submit', async (ev) => {
  if (ev.target.id !== 'pw-form') return;
  ev.preventDefault();
  const f = ev.target, msg = f.querySelector('#pw-msg'), a = f.pw.value, b = f.pw2.value;
  if (a.length < 8) { msg.textContent = 'Use at least 8 characters.'; return; }
  if (a !== b) { msg.textContent = 'The two entries do not match.'; return; }
  msg.textContent = 'Saving…';
  const { error } = await sb.auth.updateUser({ password: a });
  if (error) { msg.textContent = error.message; return; }
  f.reset(); msg.textContent = 'Password changed.'; toast('Password changed');
  if (!$('#sheet').hidden && $('#sheet-title').textContent === 'Set a new password') closeSheet();
});

async function start(session) {
  S.user = session?.user || null;
  const signedIn = !!S.user;
  $('#auth').hidden = signedIn; $('#main').hidden = !signedIn; $('#tabs').hidden = !signedIn;
  if (!signedIn) return;
  $('#view').innerHTML = '<div class="card muted">Loading your data…</div>';
  try {
    await loadAll(); render();
    const last = S.settings.last_garmin_sync ? new Date(S.settings.last_garmin_sync) : null;
    if (!last || Date.now() - last > SYNC_EVERY) garminSync(7, true);
  } catch (e) { $('#view').innerHTML = `<div class="card">Could not load data: ${esc(e.message)}</div>`; }
}
let started; // undefined until the first auth event, so a signed-out first load still shows the sign-in form
sb.auth.onAuthStateChange((evt, session) => {
  if (evt === 'PASSWORD_RECOVERY') setTimeout(openRecovery, 300);
  const id = session?.user?.id || null;
  if (id === started && evt !== 'SIGNED_OUT') return;
  started = id; start(session);
});
const SYNC_EVERY = 5 * 60 * 1000;
// while the app is open and on screen, pull from Garmin every 5 minutes (2 days is enough for a refresh)
setInterval(() => {
  if (document.visibilityState !== 'visible' || !S.user || !S.settings) return;
  const last = S.settings.last_garmin_sync ? new Date(S.settings.last_garmin_sync).getTime() : 0;
  if (document.activeElement?.closest?.('#view input, #view textarea')) return; // don't redraw the screen under his typing
  if (S.syncFailAt && Date.now() - S.syncFailAt < 10 * 60 * 1000) return; // Garmin just failed: leave it alone for 10 minutes
  if (Date.now() - last >= SYNC_EVERY - 5000) garminSync(2, true);
}, 60 * 1000);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !S.user || !S.settings) return;
  const last = S.settings.last_garmin_sync ? new Date(S.settings.last_garmin_sync) : 0;
  if (Date.now() - last > SYNC_EVERY) garminSync(7, true);
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
