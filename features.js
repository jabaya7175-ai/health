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
    const [labs, chat] = await Promise.all([
      sb.from('labs').select('*').order('drawn_on', { ascending: true }).limit(3000),
      sb.from('coach_messages').select('*').order('created_at', { ascending: false }).limit(60),
    ]);
    S.labs = labs.data || []; S.chat = (chat.data || []).reverse();
  };

  // ---------- context sent to the coach ----------
  function context() {
    const t = todayStr(), st = S.settings, es = entriesOn(t);
    const eaten = sum(es, 'kcal'), prot = sum(es, 'protein_g'), wk = range(addDays(t, -6), t);
    const w = S.daily.filter((r) => r.source === 'whoop');
    const wts = S.entries.filter((e) => e.kind === 'weight' && e.weight_lb);
    const foods = {}; for (const e of S.entries.filter((e) => e.kind === 'food')) foods[e.item] = (foods[e.item] || 0) + 1;
    return {
      now: new Date().toString().slice(0, 21), today: t,
      targets: { kcal: st.kcal_target, protein_g: st.protein_target_g, steps: st.steps_target, water_l: st.water_target_l, caffeine_limit: st.caffeine_limit, weekly_alcohol_limit: st.weekly_alcohol_limit },
      today_so_far: { kcal_eaten: Math.round(eaten), kcal_remaining: Math.round(st.kcal_target - eaten), protein_eaten_g: Math.round(prot), protein_remaining_g: Math.round(st.protein_target_g - prot), entries: es.map((e) => ({ time: new Date(e.logged_at).toTimeString().slice(0, 5), kind: e.kind, item: e.item, amount: +e.amount, kcal: e.kcal, protein_g: e.protein_g })) },
      last_7_days_logged: { alcohol_drinks: countCat(wk, 'alcohol'), nicotine: countCat(wk, 'nicotine'), caffeine: countCat(wk, 'caffeine'), water_glasses: countCat(wk, 'water') },
      garmin_last_14_days: S.daily.filter((r) => r.source === 'garmin' && r.date >= addDays(t, -13)).map((r) => ({ date: r.date, sleep_score: r.sleep_performance_pct, asleep_min: r.asleep_min, bedtime: r.sleep_onset?.slice(11, 16), hrv_ms: r.hrv_ms, rhr: r.rhr_bpm, stress_avg: r.stress_avg, body_battery_high: r.body_battery_high, steps: r.steps })),
      workouts_last_14_days: S.workouts.filter((x) => String(x.started_at).slice(0, 10) >= addDays(t, -13)).map((x) => ({ start: x.started_at, activity: x.activity, min: x.duration_min, avg_hr: x.avg_hr, source: x.source })),
      bp_cuff_last_10: bpEntries().slice(-10).map((e) => ({ at: e.logged_at.slice(0, 16), sys: e.systolic, dia: e.diastolic, pulse: e.pulse, notes: e.notes })),
      weight: { latest_lb: wts.at(-1)?.weight_lb ?? null, avg7_lb: mean(wts.filter((e) => entryDay(e) > addDays(t, -7)).map((e) => +e.weight_lb)), start_lb: st.start_weight_lb, goal_lb: st.goal_weight_lb },
      whoop_history_baseline: w.length ? { nights: w.length, from: w[0].date, to: w.at(-1).date, hrv_ms: Math.round(mean(w.map((r) => r.hrv_ms))), rhr: Math.round(mean(w.map((r) => r.rhr_bpm))), asleep_min: Math.round(mean(w.map((r) => r.asleep_min))), recovery_pct: Math.round(mean(w.map((r) => r.recovery_pct))) } : null,
      labs_latest: latestLabs().map((l) => ({ marker: l.marker, value: +l.value, unit: l.unit, range: l.ref_text, date: l.drawn_on, previous: l.prev ? +l.prev.value : null })),
      foods_logged_most: Object.entries(foods).sort((a, b) => b[1] - a[1]).slice(0, 12).map((x) => x[0]),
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
    S.busy = mode; S.chatError = '';
    if (text) await saveMsg('user', text);
    if (mode !== 'weekly' && location.hash !== '#coach') location.hash = '#coach'; else render();
    try {
      const r = await callCoach({ mode, context: mode === 'weekly' ? { ...context(), week: weekStats() } : context(), messages: S.chat.slice(-12).map((m) => ({ role: m.role, content: m.content })) });
      await saveMsg('assistant', r.text, mode);
      if (mode === 'weekly') S.weeklyText = r.text;
    } catch (e) { S.chatError = e.message; }
    S.busy = ''; render();
    if (mode !== 'weekly') requestAnimationFrame(() => window.scrollTo(0, document.body.scrollHeight));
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
  VIEWS.labs = () => {
    const ls = latestLabs(), n = { in: 0, edge: 0, out: 0, none: 0 };
    ls.forEach((l) => n[labStatus(l)]++);
    const dates = [...new Set(S.labs.map((l) => l.drawn_on))];
    const order = { out: 0, edge: 1, in: 2, none: 3 };
    return `<div class="topbar"><div class="h1">Labs</div><a href="#more" class="muted" style="padding:12px 0">Back</a></div>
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
    <div class="note">This screen shows what your lab printed and how it changed. It does not interpret results. Ask your doctor about anything out of range.</div>`;
  };

  // ---------- challenge ----------
  function dayPoints(d) {
    const es = entriesOn(d), st = S.settings, g = garmin(d), out = [];
    const add = (ok, label, pts) => out.push({ ok: !!ok, label, pts });
    add(es.some((e) => e.kind === 'weight'), 'Morning weigh-in', 5);
    add(es.filter((e) => e.kind === 'food').length >= 2, 'Logged at least 2 meals', 10);
    add(sum(es, 'protein_g') >= st.protein_target_g, `Protein ${st.protein_target_g} g`, 20);
    add(g?.steps >= st.steps_target, `${Number(st.steps_target).toLocaleString()} steps`, 15);
    add(g?.asleep_min >= 420, '7+ hours asleep', 10);
    add(es.length > 0 && !es.some((e) => ['alcohol', 'nicotine'].includes(catOf(e.item))), 'No alcohol or nicotine', 25);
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
      row('Drinks / week', countCat(cur, 'alcohol'), countCat(prev, 'alcohol') / 4, 1),
      row('Nicotine / day', countCat(cur, 'nicotine') / 7, countCat(prev, 'nicotine') / 28, 1),
      row('Caffeine / day', countCat(cur, 'caffeine') / 7, countCat(prev, 'caffeine') / 28, 1),
      row('kcal / logged day', perDay(cur.filter((e) => e.kcal), 'kcal', 7), perDay(prev.filter((e) => e.kcal), 'kcal', 28)),
      row('Protein g / logged day', perDay(cur.filter((e) => e.protein_g), 'protein_g', 7), perDay(prev.filter((e) => e.protein_g), 'protein_g', 28)),
      row('Systolic (cuff)', bpAvg(start, end, 'systolic'), bpAvg(pS, pE, 'systolic')),
      row('Diastolic (cuff)', bpAvg(start, end, 'diastolic'), bpAvg(pS, pE, 'diastolic')),
      row('Weight 7-day avg (lb)', avg7(end), avg7(pE), 1),
    ], protein_days_hit: days(start, 7).filter((d) => sum(entriesOn(d), 'protein_g') >= st.protein_target_g).length,
      workouts: S.workouts.filter((w) => { const d = String(w.started_at).slice(0, 10); return d >= start && d <= end; }).map((w) => ({ activity: w.activity, min: w.duration_min })) };
  }
  VIEWS.weekly = () => {
    const w = weekStats();
    return `<div class="topbar"><div class="h1">Weekly report</div><a href="#more" class="muted" style="padding:12px 0">Back</a></div>
    <div class="small muted">${esc(w.start)} to ${esc(w.end)} · compared with the 4 weeks before</div>
    <div class="grid3" style="margin-top:12px">${[w.rows[0], w.rows[6], w.rows[13]].map((r) => `<div class="card" style="margin:0"><div class="big">${fmt(r.cur, r.dp)}</div><div class="small muted">${esc(r.label)}</div></div>`).join('')}</div>
    <div class="card table"><div class="tr eyebrow" style="border-top:0"><span>Metric</span><span>This week</span><span>Prior 4 wk</span></div>
      ${w.rows.map((r) => `<div class="tr"><span>${esc(r.label)}</span><span>${fmt(r.cur, r.dp)}</span><span class="muted">${fmt(r.prev, r.dp)}</span></div>`).join('')}
      <div class="tr"><span>Protein target hit</span><span>${w.protein_days_hit} / 7</span><span></span></div>
      <div class="tr"><span>Workouts</span><span>${w.workouts.length}</span><span></span></div></div>
    <div class="card"><div class="row eyebrow"><span>Coach summary</span><button class="btn ghost" style="height:32px;padding:0 10px;font-size:12px" data-ask="weekly">${S.busy === 'weekly' ? 'Writing…' : 'Write it'}</button></div>
      ${S.weeklyText ? `<div class="soft" style="white-space:pre-wrap;margin-top:8px">${esc(S.weeklyText)}</div>` : '<div class="empty">Tap "Write it" for a short read of the week.</div>'}</div>
    <div class="note">A dash means nothing was recorded for that row. The report is built when you open it; it is not sent as a notification.</div>`;
  };

  // ---------- coach ----------
  VIEWS.coach = () => `<div class="topbar"><div class="h1">Coach</div><span class="small muted">${S.settings.last_garmin_sync ? 'Data synced ' + new Date(S.settings.last_garmin_sync).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''}</span></div>
    <div class="pills"><button class="pill" data-ask="brief">Morning brief</button><button class="pill" data-ask="meal">Next meal</button><a class="pill" href="#weekly" style="display:flex;align-items:center;text-decoration:none">Weekly report</a></div>
    <div style="display:flex;flex-direction:column;gap:10px;margin-top:12px;padding-bottom:70px">
      ${S.chat.length ? S.chat.map((m) => `<div style="align-self:${m.role === 'user' ? 'flex-end' : 'flex-start'};max-width:88%;background:${m.role === 'user' ? 'var(--accent-d)' : 'var(--card)'};border-radius:16px;padding:10px 14px;white-space:pre-wrap">${m.kind !== 'chat' && m.role === 'assistant' ? `<div class="eyebrow" style="color:var(--accent)">${esc({ brief: 'Morning brief', meal: 'Next meal', weekly: 'Weekly summary', food: 'Meal logged' }[m.kind] || '')}</div>` : ''}${esc(m.content)}</div>`).join('') : '<div class="card"><div class="empty">Ask about your own data, e.g. "How did my sleep compare on drinking nights?" Or send a photo of a meal to log it.</div></div>'}
      ${S.busy && S.busy !== 'weekly' ? '<div class="muted small">Thinking…</div>' : ''}
      ${S.chatError ? `<div class="card" style="border:1px solid var(--amber)">${esc(S.chatError)}</div>` : ''}
    </div>
    <form id="chat-form" style="position:fixed;left:0;right:0;bottom:calc(64px + env(safe-area-inset-bottom));background:var(--bg);border-top:1px solid var(--line);padding:8px 12px"><div style="max-width:520px;margin:0 auto;display:flex;gap:8px;align-items:center">
      <label for="food-file" class="btn ghost" style="display:flex;align-items:center;margin:0;color:var(--ink);font-size:13px">Photo</label><input id="food-file" type="file" accept="image/*" style="position:absolute;left:-9999px;width:1px">
      <label for="chat-text" style="position:absolute;left:-9999px">Ask your coach</label><input id="chat-text" name="text" placeholder="Ask about your data…" autocomplete="off">
      <button class="btn primary">Send</button></div></form>`;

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
  function bpModel() {
    const byDay = {};
    for (const e of bpEntries()) { if (new Date(e.logged_at).getHours() >= 11 || /confounded/.test(e.notes || '')) continue; (byDay[entryDay(e)] = byDay[entryDay(e)] || []).push(e); }
    const pairs = [];
    for (const [d, es] of Object.entries(byDay)) { const g = garmin(d); if (!g || FEATS.some((f) => g[f] == null)) continue; pairs.push({ x: FEATS.map((f) => +g[f]), sys: mean(es.map((e) => e.systolic)), dia: mean(es.map((e) => e.diastolic)) }); }
    const out = { n: pairs.length, need: 30 };
    if (pairs.length < 30) return out;
    const loo = (key) => { let em = 0, en = 0; pairs.forEach((p, i) => { const rest = pairs.filter((_, k) => k !== i), f = fit(rest.map((r) => r.x), rest.map((r) => r[key])); em += Math.abs((f ? f(p.x) : mean(rest.map((r) => r[key]))) - p[key]); en += Math.abs(mean(rest.map((r) => r[key])) - p[key]); }); return { model: em / pairs.length, naive: en / pairs.length }; };
    out.errS = loo('sys'); out.errD = loo('dia');
    out.useful = out.errS.model < out.errS.naive - 0.3;
    const g = garmin(todayStr());
    if (g && FEATS.every((f) => g[f] != null)) { const x = FEATS.map((f) => +g[f]); out.sys = out.useful ? fit(pairs.map((p) => p.x), pairs.map((p) => p.sys))(x) : mean(pairs.map((p) => p.sys)); out.dia = out.useful && out.errD.model < out.errD.naive ? fit(pairs.map((p) => p.x), pairs.map((p) => p.dia))(x) : mean(pairs.map((p) => p.dia)); }
    return out;
  }
  function bpCard() {
    const m = bpModel();
    if (m.n < m.need) return `<div class="card"><div class="eyebrow">Estimated blood pressure</div><div class="row" style="margin-top:6px"><div class="big muted">Locked</div><div class="num">${m.n} / ${m.need}</div></div>
      <div style="height:6px;background:var(--line);border-radius:3px;margin-top:8px"><div style="width:${(m.n / m.need) * 100}%;height:6px;background:var(--accent);border-radius:3px"></div></div>
      <div class="small muted" style="margin-top:8px">Needs ${m.need} mornings that have both a clean cuff reading (before 11 am, not marked confounded) and a full night of Garmin data.</div></div>`;
    const e = Math.round(m.useful ? m.errS.model : m.errS.naive);
    return `<div class="card"><div class="eyebrow">Estimated blood pressure · today</div>
      <div class="big" style="margin-top:6px">${m.sys == null ? '—' : `${Math.round(m.sys)}/${Math.round(m.dia)}`} <span class="small muted">±${e} mmHg</span></div>
      <div class="small muted" style="margin-top:6px">${m.sys == null ? 'No complete Garmin night for today yet. ' : ''}${m.useful ? `From last night's Garmin data, trained on ${m.n} of your mornings. Typical miss ${fmt(m.errS.model, 1)} mmHg, against ${fmt(m.errS.naive, 1)} for simply guessing your average.` : `Your Garmin data does not predict your morning reading better than your own average (${fmt(m.errS.model, 1)} vs ${fmt(m.errS.naive, 1)} mmHg miss over ${m.n} mornings), so this shows your average.`} An estimate, not a measurement; the cuff is the real number.</div></div>`;
  }

  // ---------- extend existing screens ----------
  const home0 = VIEWS.home, health0 = VIEWS.health;
  VIEWS.home = () => home0().replace('<div class="row" style="margin-top:18px"><div class="h1">My Day</div>',
    `<div class="card"><div class="row eyebrow"><span>Coach</span><a href="#coach" style="color:var(--muted);text-decoration:none">›</a></div><div class="pills" style="margin-top:8px"><button class="pill primary" data-ask="meal">Next meal</button><button class="pill" data-ask="brief">Morning brief</button><label for="home-food-file" class="pill" style="display:flex;align-items:center;margin:0;color:var(--ink)">Meal photo</label><input id="home-food-file" type="file" accept="image/*" style="position:absolute;left:-9999px;width:1px"></div></div>
     <div class="row" style="margin-top:18px"><div class="h1">My Day</div>`);
  VIEWS.health = () => health0().replace('<a class="card" href="#history"', bpCard() + `<a class="card" href="#labs" style="display:flex;justify-content:space-between;text-decoration:none;color:inherit"><span>Labs <span class="small muted">· ${latestLabs().length} markers</span></span><span class="muted">›</span></a><a class="card" href="#history"`);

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
