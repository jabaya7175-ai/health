// Coach, food photos, labs, challenge, weekly report and the blood-pressure estimate.
// Installed by app.js, which passes in its shared state and helpers.
export function install(c) {
  const { S, sb, $, esc, fmt, mean, addDays, todayStr, ymd, entryDay, entriesOn, countCat, catOf, metricsFor, bpEntries, line, bars, donut, VIEWS, render, toast, insertEntry } = c;
  Object.assign(S, { labs: [], chat: [], busy: '', weeklyText: '' });
  const pad = (n) => String(n).padStart(2, '0');
  const range = (a, b) => S.entries.filter((e) => { const d = entryDay(e); return d >= a && d <= b; });
  const sum = (xs, f) => xs.reduce((s, e) => s + (+e[f] || 0), 0);
  const garmin = (d) => S.daily.find((r) => r.date === d && r.source === 'garmin');

  c.loadExtra = async () => {
    const hrSince = new Date(Date.now() - 60 * 86400000).toISOString();
    const [labs, chat, hr] = await Promise.all([
      sb.from('labs').select('*').order('drawn_on', { ascending: true }).limit(3000),
      sb.from('coach_messages').select('*').order('created_at', { ascending: false }).limit(60),
      sb.from('hr_30').select('ts,hr').gte('ts', hrSince).order('ts', { ascending: true }).limit(5000),
    ]);
    S.labs = labs.data || []; S.chat = (chat.data || []).reverse(); S.hr = hr.data || [];
  };

  // ---------- context sent to the coach ----------
  function context() {
    const t = todayStr(), st = S.settings, es = entriesOn(t);
    const wk = range(addDays(t, -6), t);
    const w = S.daily.filter((r) => r.source === 'whoop');
    const wts = S.entries.filter((e) => e.kind === 'weight' && e.weight_lb);
    return {
      now: new Date().toString().slice(0, 21), today: t,
      note: 'Food and drinks are not tracked in this app; do not ask about or estimate meals, calories, water, caffeine or alcohol.',
      targets: { steps: st.steps_target },
      today_logged: es.filter((e) => !['food', 'drink', 'activity'].includes(e.kind)).map((e) => ({ time: new Date(e.logged_at).toTimeString().slice(0, 5), kind: e.kind, item: e.item, amount: +e.amount })),
      last_7_days_logged: { nicotine: countCat(wk, 'nicotine') },
      garmin_last_14_days: S.daily.filter((r) => r.source === 'garmin' && r.date >= addDays(t, -13)).map((r) => ({ date: r.date, sleep_score: r.sleep_performance_pct, asleep_min: r.asleep_min, nap_min: r.nap_min || undefined, bedtime: r.sleep_onset?.slice(11, 16), hrv_ms: r.hrv_ms, rhr: r.rhr_bpm, stress_avg: r.stress_avg, body_battery_high: r.body_battery_high, steps: r.steps })),
      workouts_last_14_days: S.workouts.filter((x) => String(x.started_at).slice(0, 10) >= addDays(t, -13)).map((x) => ({ start: x.started_at, activity: x.activity, min: x.duration_min, avg_hr: x.avg_hr, source: x.source })),
      medication_doses_last_14: S.entries.filter((e) => e.kind === 'dose').slice(-14).map((e) => ({ at: new Date(e.logged_at).toString().slice(0, 21), med: e.item, mg: e.amount })),
      bp_estimate_inputs: (() => { try { const m = dayModel(); return { using: m.using, tested_not_helping: m.tested, waiting_for_data: m.waiting, typical_miss_mmHg: m.errS && { sys: +m.errS.model.toFixed(1), dia: +m.errD.model.toFixed(1), guessing_average_sys: +m.errS.naive.toFixed(1) } }; } catch { return null; } })(),
      bp_estimate_today_every_30min: (() => { try { const m = dayModel(); return m.slots?.slice(-16).map((p) => ({ at: new Date(p.ms).toTimeString().slice(0, 5), est: `${Math.round(p.sys)}/${Math.round(p.dia)}`, hr: p.hr && Math.round(p.hr) })) ?? []; } catch { return []; } })(),
      bp_readings_last_40: bpEntries().slice(-40).map((e) => ({ at: new Date(e.logged_at).toString().slice(0, 21), sys: e.systolic, dia: e.diastolic, pulse: e.pulse, notes: e.notes || undefined, source: e.source && e.source !== 'app' ? e.source : undefined })),
      weight: { latest_lb: wts.at(-1)?.weight_lb ?? null, avg7_lb: mean(wts.filter((e) => entryDay(e) > addDays(t, -7)).map((e) => +e.weight_lb)), start_lb: st.start_weight_lb, goal_lb: st.goal_weight_lb },
      whoop_history_baseline: w.length ? { nights: w.length, from: w[0].date, to: w.at(-1).date, hrv_ms: Math.round(mean(w.map((r) => r.hrv_ms))), rhr: Math.round(mean(w.map((r) => r.rhr_bpm))), asleep_min: Math.round(mean(w.map((r) => r.asleep_min))), recovery_pct: Math.round(mean(w.map((r) => r.recovery_pct))) } : null,
      labs_latest: latestLabs().map((l) => ({ marker: l.marker, value: +l.value, unit: l.unit, range: l.ref_text, date: l.drawn_on, previous: l.prev ? +l.prev.value : null })),
    };
  }
  async function callCoach(body) {
    const { data, error } = await sb.functions.invoke('coach', { body });
    if (error) { let msg = error.message; try { msg = (await error.context.json()).error || msg; } catch {} throw new Error(msg); }
    if (data?.error) throw new Error(data.error);
    return data;
  }
  async function saveMsg(role, content, kind = 'chat') {
    const { data } = await sb.from('coach_messages').insert({ role, content, kind }).select().single();
    S.chat.push(data || { role, content, kind, created_at: new Date().toISOString() });
  }
  async function ask(mode, text) {
    if (S.busy) return;
    S.busy = mode; S.chatError = ''; S.lastMode = mode;
    if (text) await saveMsg('user', text);
    const stay = mode === 'weekly' || mode === 'labfocus';
    if (!stay && location.hash !== '#coach') location.hash = '#coach'; else render();
    try {
      const r = await callCoach({ mode, context: mode === 'weekly' ? { ...context(), week: weekStats() } : context(), messages: S.chat.slice(-12).map((m) => ({ role: m.role, content: m.content })) });
      await saveMsg('assistant', r.text, mode);
      if (mode === 'weekly') S.weeklyText = r.text;
      if (mode === 'labfocus') S.labFocus = r.text;
    } catch (e) { S.chatError = e.message; }
    S.busy = ''; render();
    if (!stay) requestAnimationFrame(() => window.scrollTo(0, document.body.scrollHeight));
  }

  // ---------- files ----------
  const b64 = (blob) => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.onerror = rej; fr.readAsDataURL(blob); });
  async function shrink(file, max = 1400) {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const cv = document.createElement('canvas'); cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
    cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
    const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.82));
    return { media_type: 'image/jpeg', data: await b64(blob) };
  }
  function sheet(title, html) { $('#sheet').hidden = false; $('#sheet-title').textContent = title; $('#sheet-body').innerHTML = html; }

  async function foodPhoto(file) {
    sheet('Meal photo', '<p class="muted">Estimating from your photo…</p>');
    try {
      const { data: d } = await callCoach({ mode: 'food', file: await shrink(file) });
      if (d.error) throw new Error('That does not look like food. Try another photo.');
      sheet('Confirm meal', `<form id="food-confirm">
        <p class="soft small">${esc((d.items || []).map((i) => `${i.name} (${i.portion})`).join(', '))}</p>
        <p class="small muted">Photo estimates are rough (often ±20–40%). ${esc(d.note || '')} Confidence: ${esc(d.confidence || 'low')}.</p>
        <label for="fc-name">Meal</label><input id="fc-name" name="item" value="${esc(d.name || 'Meal')}" required>
        <div class="grid2"><div><label for="fc-k">kcal</label><input id="fc-k" name="kcal" type="number" value="${Math.round(d.kcal || 0)}"></div><div><label for="fc-p">Protein g</label><input id="fc-p" name="protein_g" type="number" value="${Math.round(d.protein_g || 0)}"></div></div>
        <label for="fc-portion">How much of it you ate</label><select id="fc-portion" name="portion"><option value="1">All of it</option><option value="0.75">Three quarters</option><option value="0.5">Half</option><option value="0.25">A quarter</option></select>
        <button class="btn primary block" style="margin-top:14px">Save to log</button></form>`);
    } catch (e) { sheet('Meal photo', `<p>${esc(e.message)}</p>`); }
  }
  async function labFile(file) {
    sheet('Lab report', '<p class="muted">Reading the report… this can take up to a minute.</p>');
    try {
      const f = file.type === 'application/pdf' ? { media_type: 'application/pdf', data: await b64(file) } : await shrink(file, 2000);
      if (f.data.length > 5_500_000) throw new Error('That file is too large (over about 4 MB). Try a photo of each page instead.');
      const { data: d } = await callCoach({ mode: 'labs', file: f });
      const ms = (d.markers || []).filter((m) => m.marker && Number.isFinite(+m.value));
      if (!ms.length) throw new Error('No numeric results found in that file.');
      S.labDraft = ms;
      sheet('Confirm lab results', `<form id="labs-confirm"><p class="small muted">Check each value against the report before saving. A misread decimal would carry into every chart.</p>
        <label for="lc-date">Collection date</label><input id="lc-date" name="date" type="date" value="${esc(d.drawn_on || todayStr())}" required>
        <div class="list" style="margin-top:8px">${ms.map((m, i) => `<div class="item"><div style="flex:1"><div>${esc(m.marker)}</div><div class="small muted">${esc(m.ref_text || 'no range printed')} ${esc(m.unit || '')}</div></div><input name="v${i}" type="number" step="any" value="${esc(m.value)}" aria-label="${esc(m.marker)} value" style="width:96px"></div>`).join('')}</div>
        <button class="btn primary block" style="margin-top:14px">Save ${ms.length} results</button></form>`);
    } catch (e) { sheet('Lab report', `<p>${esc(e.message)}</p>`); }
  }

  // ---------- labs ----------
  function latestLabs() {
    const by = {};
    for (const l of S.labs) (by[l.marker] = by[l.marker] || []).push(l);
    return Object.values(by).map((xs) => ({ ...xs.at(-1), prev: xs.length > 1 ? xs.at(-2) : null })).sort((a, b) => a.marker.localeCompare(b.marker));
  }
  function labStatus(l) {
    const lo = l.ref_low == null ? null : +l.ref_low, hi = l.ref_high == null ? null : +l.ref_high, v = +l.value;
    if (lo == null && hi == null) return 'none';
    if ((lo != null && v < lo) || (hi != null && v > hi)) return 'out';
    const span = lo != null && hi != null ? hi - lo : Math.abs(hi ?? lo) || 1, edge = span * 0.1;
    if ((lo != null && v - lo < edge) || (hi != null && hi - v < edge)) return 'edge';
    return 'in';
  }
  const SC = { in: 'var(--accent)', edge: '#8CC3CF', out: 'var(--amber)', none: '#5B6670' };
  function labBar(l) {
    const lo = l.ref_low == null ? null : +l.ref_low, hi = l.ref_high == null ? null : +l.ref_high, v = +l.value;
    if (lo == null && hi == null) return '';
    const a = lo ?? 0, b = hi ?? (lo * 2 || 1), span = (b - a) || 1, min = a - span * 0.4, max = b + span * 0.4;
    const P = (x) => Math.max(0, Math.min(100, ((x - min) / (max - min)) * 100));
    return `<div class="range"><div class="band" style="left:${lo == null ? 0 : P(a)}%;width:${(hi == null ? 100 : P(b)) - (lo == null ? 0 : P(a))}%"></div><div class="dot" style="left:${P(v)}%;background:${SC[labStatus(l)]}"></div></div>`;
  }
  const labFocusText = () => S.labFocus ?? [...S.chat].reverse().find((m) => m.kind === 'labfocus' && m.role === 'assistant')?.content ?? '';
  VIEWS.labs = () => {
    const ls = latestLabs(), n = { in: 0, edge: 0, out: 0, none: 0 };
    ls.forEach((l) => n[labStatus(l)]++);
    const dates = [...new Set(S.labs.map((l) => l.drawn_on))];
    const order = { out: 0, edge: 1, in: 2, none: 3 };
    return `<div class="topbar"><div class="h1">Labs</div><span></span></div>
    ${ls.length ? `<div class="card" style="border:1px solid var(--accent-d)"><div class="row eyebrow"><span>What to focus on</span><button class="btn ghost" style="height:32px;padding:0 10px;font-size:12px" data-ask="labfocus">${S.busy === 'labfocus' ? 'Reading…' : labFocusText() ? 'Refresh' : 'Analyze'}</button></div>
      ${labFocusText() ? `<div class="soft" style="white-space:pre-wrap;margin-top:8px">${esc(labFocusText())}</div>` : '<div class="empty">Tap Analyze: the coach reads your latest labs with your blood pressure and Garmin data and ranks what to work on.</div>'}
      ${S.chatError && S.busy === '' && S.lastMode === 'labfocus' ? `<div class="small" style="color:var(--amber);margin-top:6px">${esc(S.chatError)}</div>` : ''}</div>` : ''}
    <div class="card"><div class="eyebrow">Add a lab report</div><p class="soft small">PDF or photo of the report. Results are read by Claude, then you confirm each value. The file itself is not stored.</p>
      <label for="lab-file">Lab report</label><input id="lab-file" type="file" accept="application/pdf,image/*"></div>
    ${ls.length ? `<div class="card"><div class="row"><div><div class="big">${ls.length} <span class="small muted">markers</span></div><div class="small muted">${dates.length} draw${dates.length > 1 ? 's' : ''} · latest ${esc(dates.at(-1))}</div></div>
      <div style="text-align:right" class="small"><div style="color:${SC.in}">${n.in} in range</div><div style="color:${SC.edge}">${n.edge} near an edge</div><div style="color:${SC.out}">${n.out} out of range</div></div></div>
      <div class="small muted" style="margin-top:8px">Ranges are your lab's own, as printed. "Near an edge" means inside the range but within 10% of a limit.</div></div>
    <div class="card list">${ls.sort((a, b) => order[labStatus(a)] - order[labStatus(b)] || a.marker.localeCompare(b.marker)).map((l) => {
      const d = l.prev ? +l.value - +l.prev.value : null;
      return `<div class="item" style="display:block"><div class="row"><span>${esc(l.marker)}</span><span class="num" style="color:${SC[labStatus(l)]}">${esc(+l.value)} <span class="small muted">${esc(l.unit)}${d == null ? '' : ` · ${d > 0 ? '▲' : d < 0 ? '▼' : '='} ${esc(Math.abs(+d.toFixed(2)))}`}</span></span></div>${labBar(l)}<div class="small muted" style="margin-top:6px">${esc(l.ref_text ? 'Lab range ' + l.ref_text : 'No range printed')} · ${esc(l.drawn_on)}</div></div>`;
    }).join('')}</div>
    <div class="card"><button class="btn ghost block" data-lab-del="${esc(dates.at(-1))}">Delete the ${esc(dates.at(-1))} draw</button></div>` : '<div class="card"><div class="empty">No lab results yet.</div></div>'}
    <div class="note">Ranges are your lab's own. The focus list is an AI reading of your numbers, not a diagnosis; take it to your doctor, especially anything out of range.</div>`;
  };

  // ---------- challenge ----------
  function dayPoints(d) {
    const es = entriesOn(d), st = S.settings, g = garmin(d), out = [];
    const add = (ok, label, pts) => out.push({ ok: !!ok, label, pts });
    add(es.some((e) => e.kind === 'weight'), 'Morning weigh-in', 5);
    add(g?.steps >= st.steps_target, `${Number(st.steps_target).toLocaleString()} steps`, 15);
    add(g?.asleep_min >= 420, '7+ hours asleep', 10);
    add(!es.some((e) => catOf(e.item) === 'nicotine'), 'No nicotine', 25);
    return out;
  }
  const avg7 = (d) => mean(S.entries.filter((e) => e.kind === 'weight' && e.weight_lb && entryDay(e) > addDays(d, -7) && entryDay(e) <= d).map((e) => +e.weight_lb));
  function challenge() {
    const st = S.settings, t = todayStr(), start = st.challenge_start;
    const days = []; for (let d = start; d <= t; d = addDays(d, 1)) days.push(d);
    const behav = days.reduce((s, d) => s + dayPoints(d).filter((p) => p.ok).reduce((a, p) => a + p.pts, 0), 0);
    const now = avg7(t), elapsedWk = Math.max(days.length / 7, 1 / 7), lost = now != null && st.start_weight_lb ? st.start_weight_lb - now : null;
    const cap = st.start_weight_lb * 0.01 * elapsedWk; // loss beyond 1% of body weight a week earns nothing
    const wpts = lost == null ? 0 : Math.max(0, Math.round(Math.min(lost, cap) * 50));
    const before = avg7(addDays(t, -14)), pace = now != null && before != null ? ((before - now) / before) * 100 / 2 : null;
    let streak = 0, freeze = 1, miss = 0;
    for (let d = entriesOn(t).length ? t : addDays(t, -1); d >= start; d = addDays(d, -1)) { if (entriesOn(d).length) { streak++; } else if (miss < 1) { miss++; freeze = 0; streak++; } else break; }
    const xp = behav + wpts, week = Math.min(st.challenge_weeks, Math.floor((days.length - 1) / 7) + 1);
    return { xp, level: Math.floor(xp / 400) + 1, into: xp % 400, lost, now, pace, streak: Math.max(0, streak - miss), freeze, week, days, wpts, over: pace != null && pace > 1 };
  }
  VIEWS.challenge = () => {
    const st = S.settings, head = `<div class="topbar"><div class="h1">Challenge</div><a href="#more" class="muted" style="padding:12px 0">Back</a></div>`;
    if (!st.challenge_start) return head + `<form class="card" id="challenge-form"><div class="eyebrow">Start a weight-loss challenge</div>
      <p class="soft small">Points come mostly from daily habits. Weight points use your 7-day average, and loss faster than 1% of body weight a week earns nothing extra.</p>
      <label for="ch-s">Starting weight (lb)</label><input id="ch-s" name="start" type="number" step="0.1" required>
      <label for="ch-g">Goal weight (lb)</label><input id="ch-g" name="goal" type="number" step="0.1" required>
      <label for="ch-w">Length (weeks)</label><input id="ch-w" name="weeks" type="number" value="12" min="4" max="26" required>
      <button class="btn primary block" style="margin-top:14px">Start today</button></form>`;
    const ch = challenge(), today = dayPoints(todayStr());
    const wts = S.entries.filter((e) => e.kind === 'weight' && e.weight_lb && entryDay(e) >= st.challenge_start);
    const toGo = ch.now != null ? ch.now - st.goal_weight_lb : null;
    return head + `<div class="small muted">Week ${ch.week} of ${st.challenge_weeks} · started ${esc(st.challenge_start)}</div>
    <div class="card"><div class="row"><span class="eyebrow">Level ${ch.level}</span><span class="num">${ch.into} / 400 XP</span></div>
      <div style="height:8px;background:var(--line);border-radius:4px;margin-top:8px"><div style="width:${(ch.into / 400) * 100}%;height:8px;background:var(--amber);border-radius:4px"></div></div>
      <div class="small muted" style="margin-top:6px">${ch.xp} XP total · ${ch.wpts} from weight</div></div>
    <div class="card"><div class="row" style="align-items:flex-end"><div><div class="eyebrow">7-day avg weight</div><div class="big">${fmt(ch.now, 1)} <span class="small muted">lb</span></div></div>
      <div style="text-align:right"><div class="num" style="color:var(--accent)">${ch.lost == null ? '—' : (ch.lost >= 0 ? '−' : '+') + fmt(Math.abs(ch.lost), 1) + ' lb'}</div><div class="small muted">since start${toGo != null ? ` · ${fmt(Math.max(0, toGo), 1)} to goal` : ''}</div></div></div>
      ${line([wts.map((e) => +e.weight_lb)], { empty: 'Weigh in on two mornings to see the trend.' })}
      <div class="small ${ch.over ? '' : 'muted'}" style="${ch.over ? 'color:var(--amber)' : ''}">${ch.pace == null ? 'Pace appears after two weeks of weigh-ins.' : `Pace ${fmt(ch.pace, 1)}% a week. ${ch.over ? 'That is faster than the 1% cap; ease off, the extra earns nothing.' : 'Inside the 1% cap.'}`}</div></div>
    <div class="card list"><div class="eyebrow" style="padding:6px 0">Today's points</div>${today.map((p) => `<div class="item"><span><span style="color:${p.ok ? 'var(--accent)' : '#5B6670'}">${p.ok ? '✓' : '○'}</span>&nbsp; ${esc(p.label)}</span><span class="num muted">+${p.pts}</span></div>`).join('')}</div>
    <div class="grid2" style="margin-top:12px"><div class="card" style="margin:0"><div class="big">${ch.streak}</div><div class="small muted">day logging streak</div></div><div class="card" style="margin:0"><div class="big">${ch.freeze}</div><div class="small muted">streak freeze left</div></div></div>
    <div class="card"><button class="btn ghost block" data-ch-reset="1">End this challenge</button></div>`;
  };

  // ---------- weekly report ----------
  function weekStats() {
    const end = addDays(todayStr(), -1), start = addDays(end, -6), pS = addDays(start, -28), pE = addDays(start, -1);
    const days = (a, n) => Array.from({ length: n }, (_, i) => addDays(a, i));
    const band = (a, n, f) => mean(days(a, n).map((d) => metricsFor(d)?.[f]));
    const cur = range(start, end), prev = range(pS, pE);
    const perDay = (list, f, n) => { const byD = {}; list.forEach((e) => { byD[entryDay(e)] = (byD[entryDay(e)] || 0) + (+e[f] || 0); }); const v = Object.values(byD); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
    const st = S.settings;
    const row = (label, a, b, dp = 0, unit = '') => ({ label, cur: a, prev: b, dp, unit });
    const bpAvg = (a, b, f) => mean(bpEntries().filter((e) => entryDay(e) >= a && entryDay(e) <= b).map((e) => e[f]));
    return { start, end, rows: [
      row('Sleep (h)', band(start, 7, 'asleep_min') / 60 || null, band(pS, 28, 'asleep_min') / 60 || null, 1),
      row('Sleep score / performance', band(start, 7, 'sleep_performance_pct'), band(pS, 28, 'sleep_performance_pct')),
      row('HRV (ms)', band(start, 7, 'hrv_ms'), band(pS, 28, 'hrv_ms')),
      row('Resting HR', band(start, 7, 'rhr_bpm'), band(pS, 28, 'rhr_bpm')),
      row('Body Battery high', band(start, 7, 'body_battery_high'), band(pS, 28, 'body_battery_high')),
      row('Steps / day', band(start, 7, 'steps'), band(pS, 28, 'steps')),
      row('Nicotine / day', countCat(cur, 'nicotine') / 7, countCat(prev, 'nicotine') / 28, 1),
      row('Systolic (cuff)', bpAvg(start, end, 'systolic'), bpAvg(pS, pE, 'systolic')),
      row('Diastolic (cuff)', bpAvg(start, end, 'diastolic'), bpAvg(pS, pE, 'diastolic')),
      row('Weight 7-day avg (lb)', avg7(end), avg7(pE), 1),
    ],
      workouts: S.workouts.filter((w) => { const d = String(w.started_at).slice(0, 10); return d >= start && d <= end; }).map((w) => ({ activity: w.activity, min: w.duration_min })) };
  }
  VIEWS.weekly = () => {
    const w = weekStats();
    return `<div class="topbar"><div class="h1">Weekly report</div><a href="#more" class="muted" style="padding:12px 0">Back</a></div>
    <div class="small muted">${esc(w.start)} to ${esc(w.end)} · compared with the 4 weeks before</div>
    <div class="grid3" style="margin-top:12px">${[w.rows[0], w.rows[5], w.rows[9]].map((r) => `<div class="card" style="margin:0"><div class="big">${fmt(r.cur, r.dp)}</div><div class="small muted">${esc(r.label)}</div></div>`).join('')}</div>
    <div class="card table"><div class="tr eyebrow" style="border-top:0"><span>Metric</span><span>This week</span><span>Prior 4 wk</span></div>
      ${w.rows.map((r) => `<div class="tr"><span>${esc(r.label)}</span><span>${fmt(r.cur, r.dp)}</span><span class="muted">${fmt(r.prev, r.dp)}</span></div>`).join('')}
      <div class="tr"><span>Workouts</span><span>${w.workouts.length}</span><span></span></div></div>
    <div class="card"><div class="row eyebrow"><span>Coach summary</span><button class="btn ghost" style="height:32px;padding:0 10px;font-size:12px" data-ask="weekly">${S.busy === 'weekly' ? 'Writing…' : 'Write it'}</button></div>
      ${S.weeklyText ? `<div class="soft" style="white-space:pre-wrap;margin-top:8px">${esc(S.weeklyText)}</div>` : '<div class="empty">Tap "Write it" for a short read of the week.</div>'}</div>
    <div class="note">A dash means nothing was recorded for that row. The report is built when you open it; it is not sent as a notification.</div>`;
  };

  // ---------- coach ----------
  VIEWS.coach = () => `<div class="topbar"><div class="h1">Coach</div><span class="small muted">${S.settings.last_garmin_sync ? 'Data synced ' + new Date(S.settings.last_garmin_sync).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''}</span></div>
    <div class="pills"><button class="pill" data-ask="brief">Read my blood pressure</button><button class="pill" data-ask="labfocus">Lab focus</button></div>
    <div style="display:flex;flex-direction:column;gap:10px;margin-top:12px;padding-bottom:70px">
      ${S.chat.length ? S.chat.map((m) => `<div class="bubble ${m.role === 'user' ? 'me' : 'ai'}">${m.kind !== 'chat' && m.role === 'assistant' ? `<div class="eyebrow" style="color:var(--accent)">${esc({ brief: 'Blood pressure read', labfocus: 'Lab focus', meal: 'Next meal', weekly: 'Weekly summary', food: 'Meal logged' }[m.kind] || '')}</div>` : ''}${esc(m.content)}</div>`).join('') : '<div class="card"><div class="empty">Ask about your blood pressure, Garmin data or labs, e.g. "Is my BP lower after nights with more sleep?"</div></div>'}
      ${S.busy && S.busy !== 'weekly' ? '<div class="muted small">Thinking…</div>' : ''}
      ${S.chatError ? `<div class="card" style="border:1px solid var(--amber)">${esc(S.chatError)}</div>` : ''}
    </div>
    <form id="chat-form" style="position:fixed;left:0;right:0;bottom:calc(58px + env(safe-area-inset-bottom));background:rgba(11,13,16,.94);-webkit-backdrop-filter:blur(20px);backdrop-filter:blur(20px);padding:8px 12px"><div style="max-width:520px;margin:0 auto"><div class="field">
      <label for="chat-text" style="position:absolute;left:-9999px">Ask your coach</label><input id="chat-text" name="text" placeholder="Ask your coach" autocomplete="off">
      <button class="send" aria-label="Send"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6"/></svg></button></div></div></form>`;

  VIEWS.more = () => `<div class="topbar"><div class="h1">More</div></div><div class="card list">
    ${[['trends', 'Trends', '7, 30 and 90 days'], ['weekly', 'Weekly report', 'Last 7 days against the prior 4 weeks'], ['labs', 'Labs', `${latestLabs().length} markers`], ['challenge', 'Challenge', S.settings.challenge_start ? 'In progress' : 'Not started'], ['history', 'Whoop history', `${S.daily.filter((r) => r.source === 'whoop').length} nights`], ['settings', 'Settings', 'Targets, Garmin, import']].map(([h, t, s]) => `<a class="item" href="#${h}" style="text-decoration:none;color:inherit;min-height:44px"><div><div>${t}</div><div class="small muted">${esc(s)}</div></div><span class="muted">›</span></a>`).join('')}</div>`;

  // ---------- blood-pressure estimate ----------
  const FEATS = ['rhr_bpm', 'hrv_ms', 'asleep_min', 'sleep_performance_pct', 'stress_avg'];
  function solve(A, b) { // Gaussian elimination
    const n = b.length, M = A.map((r, i) => [...r, b[i]]);
    for (let i = 0; i < n; i++) { let p = i; for (let r = i + 1; r < n; r++) if (Math.abs(M[r][i]) > Math.abs(M[p][i])) p = r; [M[i], M[p]] = [M[p], M[i]]; if (Math.abs(M[i][i]) < 1e-9) return null; for (let r = 0; r < n; r++) if (r !== i) { const f = M[r][i] / M[i][i]; for (let k = i; k <= n; k++) M[r][k] -= f * M[i][k]; } }
    return M.map((r, i) => r[n] / r[i]);
  }
  function fit(X, y, lam = 1) { // ridge on standardized features, intercept unpenalized
    const p = X[0].length, mu = [], sg = [];
    for (let j = 0; j < p; j++) { const col = X.map((r) => r[j]); mu[j] = mean(col); sg[j] = Math.sqrt(mean(col.map((v) => (v - mu[j]) ** 2))) || 1; }
    const Z = X.map((r) => r.map((v, j) => (v - mu[j]) / sg[j])), ym = mean(y);
    const A = Array.from({ length: p }, (_, i) => Array.from({ length: p }, (_, j) => Z.reduce((s, r) => s + r[i] * r[j], 0) + (i === j ? lam : 0)));
    const w = solve(A, Array.from({ length: p }, (_, i) => Z.reduce((s, r, k) => s + r[i] * (y[k] - ym), 0)));
    return w && ((x) => ym + x.reduce((s, v, j) => s + w[j] * ((v - mu[j]) / sg[j]), 0));
  }

  // ---------- through-the-day blood-pressure estimate ----------
  // A personal model fitted to every cuff reading. Every Garmin signal is a candidate input; one only counts once it
  // makes the estimate better at predicting readings it was not fitted on (leave-one-out), so with few readings the
  // estimate stays near your average and inputs are earned as readings add up. Heavily regularised throughout.
  const SLOT = 1800000;
  let slotIdx = null, slotIdxOf = null;
  function slotAt(ms) { // this half-hour and the one before, averaged per signal
    if (!S.hr?.length) return null;
    if (slotIdxOf !== S.hr) { slotIdx = new Map(S.hr.map((r) => [Date.parse(r.ts), r])); slotIdxOf = S.hr; }
    const k = Math.floor(ms / SLOT) * SLOT, a = slotIdx.get(k), b = slotIdx.get(k - SLOT);
    if (!a && !b) return null;
    const av = (f) => { const v = [a?.[f], b?.[f]].filter((x) => x != null).map(Number); return v.length ? mean(v) : null; };
    return { hr: av('hr') };
  }
  const hrAt = (ms) => slotAt(ms)?.hr ?? null;
  function restingOn(ms) {
    const g = garmin(ymd(new Date(ms)));
    if (g?.rhr_bpm != null) return +g.rhr_bpm;
    const day = S.hr.filter((r) => r.hr != null && Math.abs(Date.parse(r.ts) - ms) < 86400000).map((r) => +r.hr).sort((a, b) => a - b);
    return day.length ? day[Math.floor(day.length * 0.1)] : null;
  }
  const localMs = (v) => (v ? Date.parse(String(v).replace(' ', 'T')) : NaN);
  const doses = () => S.entries.filter((e) => e.kind === 'dose').map((e) => Date.parse(e.logged_at)).sort((a, b) => a - b);
  function hoursSinceDose(ms, ds) { let last = null; for (const d of ds) { if (d <= ms) last = d; else break; } return last == null ? null : (ms - last) / 3600000; }
  function dev(field, d) { // that day's value against the 30 days before it
    const v = garmin(d)?.[field]; if (v == null) return null;
    const prev = S.daily.filter((r) => r.source === 'garmin' && r.date < d && r.date >= addDays(d, -30) && r[field] != null).map((r) => +r[field]);
    return prev.length >= 3 ? +v - mean(prev) : null;
  }
  const num = (v) => (v == null || !Number.isFinite(+v) ? null : +v);
  // Each candidate input, from the situation at a moment (c).
  const CANDS = [
    { k: 'hr', label: 'heart rate', f: (c) => (c.s?.hr != null && c.rhr != null ? c.s.hr - c.rhr : null) },
    // Garmin's Personal API gives stress, body battery, breathing and steps only as daily summaries (no all-day timelines).
    { k: 'stress', label: 'yesterday’s stress', f: (c) => num(garmin(addDays(c.d, -1))?.stress_avg) },
    { k: 'bb', label: 'morning body battery', f: (c) => num(c.g?.body_battery_high) },
    { k: 'resp', label: 'overnight breathing rate', f: (c) => num(c.g?.resp_rate) },
    { k: 'steps', label: 'yesterday’s steps', f: (c) => { const v = num(garmin(addDays(c.d, -1))?.steps); return v == null ? null : v / 1000; } },
    { k: 'workout', label: 'time since a workout', f: (c) => c.sinceWorkout },
    { k: 'sleep', label: 'last night’s sleep', f: (c) => (c.g?.asleep_min != null ? c.g.asleep_min / 60 : null) },
    { k: 'sleepScore', label: 'sleep score', f: (c) => (c.g?.sleep_performance_pct != null ? +c.g.sleep_performance_pct : null) },
    { k: 'hrv', label: 'overnight HRV vs your usual', f: (c) => dev('hrv_ms', c.d) },
    { k: 'rhr', label: 'resting heart rate vs your usual', f: (c) => dev('rhr_bpm', c.d) },
    { k: 'load', label: 'yesterday’s training', f: (c) => { const y = garmin(addDays(c.d, -1)); return y?.intensity_min != null ? +y.intensity_min : null; } },
    { k: 'awake', label: 'hours since waking', f: (c) => c.awake },
    { k: 'dose', label: 'time since dose', f: (c) => (c.hs == null ? null : Math.min(c.hs, 12)) },
    { k: 'conf', label: 'caffeine, nicotine or exercise flag', f: (c) => c.conf },
  ];
  function featuresAt(ms, ds, conf = 0) {
    const d = ymd(new Date(ms)), g = garmin(d), wake = localMs(g?.wake_time);
    const ends = S.workouts.map((w) => localMs(w.started_at) + (+w.duration_min || 0) * 60000).filter((t) => t <= ms);
    const c = { ms, d, g, s: slotAt(ms), rhr: restingOn(ms), hs: hoursSinceDose(ms, ds), conf,
      sinceWorkout: ends.length ? Math.min(24, (ms - Math.max(...ends)) / 3600000) : null,
      awake: Number.isFinite(wake) && wake <= ms && ms - wake < 20 * 3600000 ? (ms - wake) / 3600000 : null };
    const f = {}; for (const k of CANDS) { const v = k.f(c); f[k.k] = v == null || !Number.isFinite(+v) ? null : +v; }
    return { f, hr: c.s?.hr ?? null, h: new Date(ms).getHours() + new Date(ms).getMinutes() / 60 };
  }
  // Ridge fit on chosen inputs; a missing value counts as that input's average (neutral).
  function trainer(keys, data, key, lam) {
    const base = mean(data.map((r) => r[key]));
    if (!keys.length || data.length < 4) return () => base;
    const mu = Object.fromEntries(keys.map((k) => { const v = data.map((r) => r.f[k]).filter((x) => x != null); return [k, v.length ? mean(v) : 0]; }));
    const vec = (f) => keys.map((k) => f[k] ?? mu[k]);
    const fn = fit(data.map((r) => vec(r.f)), data.map((r) => r[key]), lam);
    return fn ? (f) => fn(vec(f)) : () => base;
  }
  let memo = { key: '', m: null };
  function dayModel() {
    const ds = doses(), bp = bpEntries();
    const key = [bp.length, bp.at(-1)?.logged_at, bp.at(-1)?.systolic, S.hr.length, S.daily.length, S.workouts.length, ds.length, Math.floor(Date.now() / SLOT)].join('|');
    if (memo.key === key) return memo.m;
    const rows = bp.map((e) => { const ms = Date.parse(e.logged_at), x = featuresAt(ms, ds, /confounded/.test(e.notes || '') ? 1 : 0); return { ...x, ms, sys: +e.systolic, dia: +e.diastolic }; });
    const n = rows.length;
    if (!n) return (memo = { key, m: { n: 0 } }).m;
    const lam = Math.max(4, 60 / n);
    // Inputs the readings can test: present on most readings, and varying across them.
    const avail = CANDS.filter((c) => {
      const v = rows.map((r) => r.f[c.k]).filter((x) => x != null);
      if (v.length < Math.max(4, Math.ceil(n * 0.6))) return false;
      if (c.k === 'conf') return v.filter(Boolean).length >= 2 && v.filter((x) => !x).length >= 2;
      return new Set(v.map((x) => Math.round(x * 10))).size >= 3;
    });
    const loo = (keys, key) => rows.reduce((s, r, i) => { const rest = rows.filter((_, k) => k !== i); return s + Math.abs(trainer(keys, rest, key, lam)(r.f) - r[key]); }, 0) / n;
    const both = (keys) => loo(keys, 'sys') + loo(keys, 'dia');
    // Forward selection: add the input that most reduces the out-of-sample miss, while it reduces it meaningfully.
    const chosen = [];
    if (n >= 6) {
      let best = both([]);
      const maxK = Math.min(6, Math.floor(n / 5));
      while (chosen.length < maxK) {
        let bk = null, bv = best;
        for (const c of avail) if (!chosen.includes(c.k)) { const v = both([...chosen, c.k]); if (v < bv - 0.4) { bv = v; bk = c.k; } }
        if (!bk) break;
        chosen.push(bk); best = bv;
      }
    }
    const label = (k) => CANDS.find((c) => c.k === k).label;
    const sysAll = rows.map((r) => r.sys), diaAll = rows.map((r) => r.dia), mS = mean(sysAll), mD = mean(diaAll);
    const sdOf = (xs, m) => Math.sqrt(xs.reduce((t, v) => t + (v - m) ** 2, 0) / Math.max(1, xs.length - 1));
    const sdS = sdOf(sysAll, mS), sdD = sdOf(diaAll, mD);
    const clampS = (v) => Math.min(mS + 2.5 * sdS + 8, Math.max(mS - 2.5 * sdS - 8, v));
    const clampD = (v) => Math.min(mD + 2.5 * sdD + 6, Math.max(mD - 2.5 * sdD - 6, v));
    const fS0 = trainer(chosen, rows, 'sys', lam), fD0 = trainer(chosen, rows, 'dia', lam);
    const out = { n, withHr: rows.filter((r) => r.hr != null).length, doses: ds.length,
      using: chosen.map(label), tested: avail.filter((c) => !chosen.includes(c.k)).map((c) => c.label),
      waiting: CANDS.filter((c) => !avail.includes(c)).map((c) => c.label),
      fS: (f) => clampS(fS0(f)), fD: (f) => clampD(fD0(f)) };
    if (n >= 6) { out.errS = { model: loo(chosen, 'sys'), naive: loo([], 'sys') }; out.errD = { model: loo(chosen, 'dia'), naive: loo([], 'dia') }; }
    // Honest band: never tighter than 8 mmHg until there are 20+ readings.
    out.pm = Math.round(Math.max(n >= 20 ? 5 : 8, (out.errS?.model ?? sdS ?? 10) * 1.25, n < 6 ? 12 : 0));
    const day0 = new Date(); day0.setHours(0, 0, 0, 0);
    const awakeHr = S.hr.filter((r) => { const t = Date.parse(r.ts), h = new Date(t).getHours(); return r.hr != null && t > Date.now() - 14 * 86400000 && h >= 8 && h < 22; }).map((r) => +r.hr).sort((a, b) => a - b);
    out.usual = awakeHr.length ? awakeHr[Math.floor(awakeHr.length / 2)] : null;
    out.slots = S.hr.filter((r) => Date.parse(r.ts) >= day0.getTime() && r.hr != null).map((r) => {
      const ms = Date.parse(r.ts) + SLOT / 2, x = featuresAt(ms, ds, 0), over = out.usual != null && x.hr != null ? x.hr - out.usual : 0;
      let sys = out.fS(x.f), dia = out.fD(x.f);
      if (dia > sys - 20) dia = sys - 20;
      return { ms, hr: x.hr, over, sys, dia, up: over >= 15 };
    });
    return (memo = { key, m: out }).m;
  }
  // For the home-screen widget: the latest half-hour estimate.
  c.estimateNow = () => {
    const m = dayModel(), p = m.slots?.at(-1);
    if (!p) return null;
    return { label: 'Estimate now', value: `${Math.round(p.sys)}/${Math.round(p.dia)}`, sub: `±${m.pm} · ${new Date(Math.min(Date.now(), p.ms + SLOT / 2)).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` };
  };
  function dayChart(m) {
    const W = 340, H = 120, X = (ms) => { const d = new Date(ms); return ((d.getHours() + d.getMinutes() / 60) / 24) * W; };
    const pts = m.slots, t0 = new Date(); t0.setHours(0, 0, 0, 0);
    const cuff = bpEntries().filter((e) => Date.parse(e.logged_at) >= t0.getTime());
    const vals = [...pts.flatMap((p) => [p.sys, p.dia]), ...cuff.flatMap((e) => [+e.systolic, +e.diastolic]), 80, 130];
    const lo = Math.min(...vals) - 6, hi = Math.max(...vals) + 6, Y = (v) => H - ((v - lo) / (hi - lo)) * H;
    const path = (k) => pts.map((p, i) => `${i ? 'L' : 'M'}${X(p.ms).toFixed(1)},${Y(p[k]).toFixed(1)}`).join('');
    const up = pts.filter((p) => p.up).map((p) => `<rect x="${(X(p.ms) - (W / 96)).toFixed(1)}" y="0" width="${(W / 48).toFixed(1)}" height="${H}" fill="#F5A524" opacity=".12"/>`).join('');
    const doseLines = S.entries.filter((e) => e.kind === 'dose' && Date.parse(e.logged_at) >= t0.getTime()).map((e) => `<line x1="${X(Date.parse(e.logged_at))}" x2="${X(Date.parse(e.logged_at))}" y1="0" y2="${H}" stroke="#B9C2CA" stroke-dasharray="3 3"/>`).join('');
    const dots = cuff.map((e) => `<circle cx="${X(Date.parse(e.logged_at))}" cy="${Y(+e.systolic)}" r="3.5" fill="#E8ECEF"/><circle cx="${X(Date.parse(e.logged_at))}" cy="${Y(+e.diastolic)}" r="3.5" fill="#E8ECEF"/>`).join('');
    const guide = (v) => `<line x1="0" x2="${W}" y1="${Y(v)}" y2="${Y(v)}" stroke="#1F262D" stroke-dasharray="2 4"/><text x="${W}" y="${Y(v) - 3}" text-anchor="end" fill="#5B6670" font-size="9">${v}</text>`;
    return `<svg viewBox="0 0 ${W} ${H + 16}" width="100%" role="img" aria-label="Estimated blood pressure through today">${up}${guide(130)}${guide(80)}${doseLines}
      <path d="${path('sys')}" fill="none" stroke="var(--accent)" stroke-width="2"/><path d="${path('dia')}" fill="none" stroke="var(--blue)" stroke-width="2"/>${dots}
      <g fill="#8A949E" font-size="9"><text x="0" y="${H + 13}">12a</text><text x="${W / 4}" y="${H + 13}" text-anchor="middle">6a</text><text x="${W / 2}" y="${H + 13}" text-anchor="middle">12p</text><text x="${(W * 3) / 4}" y="${H + 13}" text-anchor="middle">6p</text></g></svg>`;
  }
  function bpCard() {
    const m = dayModel();
    if (!m.n) return `<div class="card"><div class="eyebrow">Estimated blood pressure</div><div class="empty">Log a cuff reading to start the estimate.</div></div>`;
    const now = m.slots.at(-1), clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const quality = m.errS ? (m.errS.model < m.errS.naive - 0.3
        ? `Tested on your ${m.n} readings: typical miss ${fmt(m.errS.model, 1)} mmHg, against ${fmt(m.errS.naive, 1)} for just guessing your average.`
        : `Tested on your ${m.n} readings it is no better than your average yet (${fmt(m.errS.model, 1)} vs ${fmt(m.errS.naive, 1)} mmHg miss), so treat movement in the line loosely.`)
      : `Built from ${m.n} reading${m.n > 1 ? 's' : ''} so far, so it is mostly your average; it learns how heart rate and doses move your pressure as readings add up.`;
    const using = m.using.length ? ` Using: ${m.using.join(', ')}.` : ' No Garmin input has improved it yet, so the line stays at your average.';
    const tested = m.tested.length ? ` Tested, not helping yet: ${m.tested.join(', ')}.` : '';
    const waiting = m.waiting.length ? ` Waiting for more readings with: ${m.waiting.join(', ')}.` : '';
    const list = m.slots.slice(-12).reverse().map((p) => `<div class="item"><div><div>${esc(clock(p.ms - SLOT / 2))}</div><div class="small muted">HR ${p.hr == null ? '—' : Math.round(p.hr)}${p.up ? ` · <span style="color:var(--amber)">raised +${Math.round(p.over)}</span>` : ''}</div></div><span class="num small">${Math.round(p.sys)}/${Math.round(p.dia)}</span></div>`).join('');
    return `<div class="card">
      <div class="row eyebrow"><span>Estimated blood pressure · today</span><span>${now ? `as of ${esc(clock(Math.min(Date.now(), now.ms + SLOT / 2)))}` : ''}</span></div>
      ${now ? `<div class="row" style="margin-top:6px;align-items:flex-end"><div class="big">${Math.round(now.sys)}/${Math.round(now.dia)} <span class="small muted">±${m.pm}</span></div>
        <div class="small muted" style="text-align:right">HR ${Math.round(now.hr)}${now.up ? `<br><span style="color:var(--amber)">raised: +${Math.round(now.over)} over your usual</span>` : ''}</div></div>
        <div style="margin-top:8px">${dayChart(m)}</div>
        <div class="small muted">Lines: estimate every 30 minutes (green systolic, blue diastolic). Dots: your cuff readings. Dashed: doses. Shaded: heart rate 15+ over your usual waking rate${m.usual ? ` (${Math.round(m.usual)})` : ''}.</div>
        <details style="margin-top:8px"><summary class="small">Every 30 minutes</summary><div class="list" style="margin-top:4px">${list}</div></details>`
      : `<div class="empty">No heart-rate data from Garmin for today yet. It arrives after the band syncs with Garmin Connect and this app syncs.</div>`}
      <div class="small muted" style="margin-top:8px">${quality}${using}${tested}${waiting} Garmin data reaches the app with a delay (band → Garmin Connect → this app). An estimate, not a measurement: never adjust medication from it; the cuff is the real number.</div></div>`;
  }

  // ---------- extend existing screens ----------
  const home0 = VIEWS.home;
  VIEWS.home = () => home0().replace('<!--estimate-->', bpCard()).replace('<!--coach-->',
    `<div class="card"><div class="row eyebrow"><span>Coach</span><a href="#coach" style="color:var(--muted);text-decoration:none">›</a></div><div class="pills" style="margin-top:8px"><button class="pill primary" data-ask="brief">Read my blood pressure</button><a class="pill" href="#labs" style="display:flex;align-items:center;text-decoration:none">Lab focus</a></div></div>`);
  // Screens retired when the app narrowed to blood pressure, coach and labs (their data is kept).
  for (const v of ['more', 'weekly', 'challenge']) delete VIEWS[v];

  // ---------- events ----------
  document.addEventListener('click', async (ev) => {
    const t = ev.target.closest('[data-ask],[data-lab-del],[data-ch-reset]'); if (!t) return;
    if (t.dataset.ask) return ask(t.dataset.ask);
    if (t.dataset.labDel || t.dataset.chReset) {
      if (t.dataset.armed !== '1') { t.dataset.armed = '1'; t.textContent = 'Tap again to confirm'; return; }
      if (t.dataset.labDel) { const { error } = await sb.from('labs').delete().eq('drawn_on', t.dataset.labDel); if (error) return toast(error.message); S.labs = S.labs.filter((l) => l.drawn_on !== t.dataset.labDel); }
      else { const { data, error } = await sb.from('settings').update({ challenge_start: null }).eq('owner', S.user.id).select().single(); if (error) return toast(error.message); S.settings = data; }
      render();
    }
  });
  document.addEventListener('change', (ev) => {
    const f = ev.target.files?.[0]; if (!f) return;
    if (ev.target.id === 'food-file' || ev.target.id === 'home-food-file') { foodPhoto(f); ev.target.value = ''; }
    if (ev.target.id === 'lab-file') { labFile(f); ev.target.value = ''; }
  });
  document.addEventListener('submit', async (ev) => {
    const f = ev.target, fd = Object.fromEntries(new FormData(f));
    if (f.id === 'chat-form') { ev.preventDefault(); const text = (fd.text || '').trim(); if (text) ask('chat', text); }
    if (f.id === 'food-confirm') {
      ev.preventDefault(); const k = +fd.portion || 1;
      const e = await insertEntry({ kind: 'food', item: fd.item.trim(), kcal: Math.round((+fd.kcal || 0) * k), protein_g: Math.round((+fd.protein_g || 0) * k), amount: k, notes: 'photo estimate', logged_at: new Date().toISOString() });
      if (e) { $('#sheet').hidden = true; toast('Meal logged'); }
    }
    if (f.id === 'labs-confirm') {
      ev.preventDefault();
      const seen = new Set(), rows = [];
      S.labDraft.forEach((m, i) => { const v = +fd['v' + i], name = String(m.marker).trim(); if (!Number.isFinite(v) || fd['v' + i] === '' || seen.has(name)) return; seen.add(name); rows.push({ drawn_on: fd.date, marker: name, value: v, unit: m.unit || '', ref_low: m.ref_low ?? null, ref_high: m.ref_high ?? null, ref_text: m.ref_text || '' }); });
      const { error } = await sb.from('labs').upsert(rows, { onConflict: 'owner,drawn_on,marker' });
      if (error) return toast('Could not save: ' + error.message);
      await c.loadExtra(); $('#sheet').hidden = true; toast(`${rows.length} results saved`); render();
    }
    if (f.id === 'challenge-form') {
      ev.preventDefault();
      const { data, error } = await sb.from('settings').update({ challenge_start: todayStr(), challenge_weeks: +fd.weeks, start_weight_lb: +fd.start, goal_weight_lb: +fd.goal }).eq('owner', S.user.id).select().single();
      if (error) return toast(error.message); S.settings = data; render();
    }
  });
}
