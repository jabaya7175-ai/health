// Whoop export importer: reads the export .zip (or its CSVs) on the device and
// upserts into the owner's tables. Nothing is uploaded anywhere but Supabase.
import Papa from 'https://cdn.jsdelivr.net/npm/papaparse@5.4.1/+esm';
import JSZip from 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/+esm';

const num = (v) => (v === '' || v == null || isNaN(+v) ? null : +v);
const ts = (v) => (v ? String(v).slice(0, 19) : null);
const day = (v) => (v ? String(v).slice(0, 10) : null);

const QMAP = {
  'Have any alcoholic drinks?': 'alcohol', 'Consumed nicotine?': 'nicotine', 'Used tobacco in any form?': 'tobacco',
  'Consumed caffeine?': 'caffeine', 'Experienced stress?': 'stress', 'Ate food close to bedtime?': 'late_meal',
  'Worked late?': 'worked_late', 'Hydrated sufficiently?': 'hydrated', 'Took a warm bath?': 'warm_bath',
  'Walked after a meal?': 'post_meal_walk', 'Following a dairy-free diet?': 'dairy_free', 'Consumed protein?': 'protein',
  'Read (non-screened device) while in bed?': 'read_in_bed', 'Used social media?': 'social_media',
  'Experienced excessive gas?': 'gas', 'Took blood pressure medication?': 'bp_medication',
  'Took anti-anxiety medication?': 'anxiety_medication', 'Engaged in sexual activity?': 'sexual_activity',
};

async function readFiles(fileList) {
  const out = {};
  for (const f of fileList) {
    if (/\.zip$/i.test(f.name)) {
      const zip = await JSZip.loadAsync(f);
      for (const name of Object.keys(zip.files)) {
        if (/\.csv$/i.test(name)) out[name.split('/').pop()] = await zip.files[name].async('string');
      }
    } else if (/\.csv$/i.test(f.name)) {
      out[f.name] = await f.text();
    }
  }
  const pick = (w) => Object.entries(out).find(([n]) => n.includes(w))?.[1];
  const parse = (t) => (t ? Papa.parse(t, { header: true, skipEmptyLines: true }).data : []);
  return {
    cycles: parse(pick('physiological_cycles')), sleeps: parse(pick('sleeps')),
    workouts: parse(pick('workouts')), journal: parse(pick('journal')),
  };
}

export function mapWhoop({ cycles, sleeps, workouts, journal }) {
  const naps = {};
  for (const s of sleeps) {
    if (String(s['Nap']).toLowerCase() !== 'true') continue;
    const d = day(s['Sleep onset']);
    naps[d] = naps[d] || { n: 0, m: 0, list: [] };
    naps[d].list.push({ start: String(s['Sleep onset']).slice(0, 19), min: Math.round(num(s['Asleep duration (min)']) || 0) });
    naps[d].n += 1; naps[d].m += num(s['Asleep duration (min)']) || 0;
  }
  const byDate = {};
  const cycleDay = {};
  for (const c of cycles) {
    if (c['Recovery score %'] === '' || !c['Wake onset']) continue;
    const d = day(c['Wake onset']);
    cycleDay[c['Cycle start time']] = d;
    const row = {
      date: d, source: 'whoop',
      recovery_pct: num(c['Recovery score %']), rhr_bpm: num(c['Resting heart rate (bpm)']),
      hrv_ms: num(c['Heart rate variability (ms)']), resp_rate: num(c['Respiratory rate (rpm)']),
      spo2_pct: num(c['Blood oxygen %']), skin_temp_c: num(c['Skin temp (celsius)']),
      day_strain: num(c['Day Strain']), energy_kcal: num(c['Energy burned (cal)']),
      sleep_onset: ts(c['Sleep onset']), wake_time: ts(c['Wake onset']),
      asleep_min: num(c['Asleep duration (min)']), in_bed_min: num(c['In bed duration (min)']),
      light_min: num(c['Light sleep duration (min)']), deep_min: num(c['Deep (SWS) duration (min)']),
      rem_min: num(c['REM duration (min)']), awake_min: num(c['Awake duration (min)']),
      sleep_performance_pct: num(c['Sleep performance %']), sleep_efficiency_pct: num(c['Sleep efficiency %']),
      sleep_consistency_pct: num(c['Sleep consistency %']), sleep_need_min: num(c['Sleep need (min)']),
      sleep_debt_min: num(c['Sleep debt (min)']), cycle_start: ts(c['Cycle start time']),
      nap_count: naps[d]?.n || 0, nap_min: naps[d]?.m || 0, naps: naps[d]?.list?.length ? naps[d].list.sort((a, b) => a.start.localeCompare(b.start)) : null,
    };
    if (!byDate[d] || (row.asleep_min || 0) > (byDate[d].asleep_min || 0)) byDate[d] = row;
  }
  const seenW = new Set();
  const wk = [];
  for (const w of workouts) {
    const start = ts(w['Workout start time']);
    if (!start || seenW.has(start)) continue;
    seenW.add(start);
    wk.push({
      source: 'whoop', started_at: start, ended_at: ts(w['Workout end time']),
      activity: String(w['Activity name'] || 'activity').toLowerCase().replace(/\s+/g, '_'),
      duration_min: num(w['Duration (min)']), strain: num(w['Activity Strain']), energy_kcal: num(w['Energy burned (cal)']),
      max_hr: num(w['Max HR (bpm)']), avg_hr: num(w['Average HR (bpm)']),
      z1_pct: num(w['HR Zone 1 %']), z2_pct: num(w['HR Zone 2 %']), z3_pct: num(w['HR Zone 3 %']),
      z4_pct: num(w['HR Zone 4 %']), z5_pct: num(w['HR Zone 5 %']),
    });
  }
  const seenJ = new Set();
  const hb = [];
  for (const j of journal) {
    const d = cycleDay[j['Cycle start time']];
    if (!d) continue;
    const q = j['Question text'];
    const item = QMAP[q] || String(q).toLowerCase().replace(/[^a-z]+/g, '_').replace(/^_|_$/g, '');
    const k = d + item;
    if (seenJ.has(k)) continue;
    seenJ.add(k);
    hb.push({ date: d, source: 'whoop', item, answered_yes: String(j['Answered yes']).toLowerCase() === 'true', note: j['Notes'] || '' });
  }
  return { daily: Object.values(byDate), workouts: wk, habits: hb };
}

async function upsert(sb, table, rows, onConflict, progress) {
  for (let i = 0; i < rows.length; i += 250) {
    const { error } = await sb.from(table).upsert(rows.slice(i, i + 250), { onConflict });
    if (error) throw new Error(`${table}: ${error.message}`);
    progress(`${table} ${Math.min(i + 250, rows.length)} / ${rows.length}`);
  }
}

export async function importWhoop(sb, fileList, progress = () => {}) {
  progress('Reading files…');
  const raw = await readFiles(fileList);
  if (!raw.cycles.length) throw new Error('No physiological_cycles.csv found in what you picked.');
  const { daily, workouts, habits } = mapWhoop(raw);
  await upsert(sb, 'daily_metrics', daily, 'owner,date,source', progress);
  await upsert(sb, 'workouts', workouts, 'owner,source,started_at', progress);
  await upsert(sb, 'habit_log', habits, 'owner,date,item,source', progress);
  return { daily: daily.length, workouts: workouts.length, habits: habits.length };
}
