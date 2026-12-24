import { html, useState, useEffect, useMemo, useRef } from '../vendor/preact-htm.js';
import { GRADES, POINTS, validateRows, simulateGpa, standing as standingOf, overlap } from '../core/engine.js';
import { SAMPLES } from '../core/samples.js';
import { t, pick, fmtDate } from './i18n.js';
import { api } from './client.js';
import { Icon, Badge, Busy, Modal, Field, confirmBox, toast, toastErr, useAction, saveFile } from './ui.js';
import { navigate } from './main.js';
import { readTranscript, isImage, ReadError } from './upload.js';
import { exportPdf, icsText } from './export.js';
import { nameOf, PolicyBadges, ConflictBadge, ConflictList, WeekGrid, Citations, reasonText, mismatchText, statusOf, duration } from './schedule.js';

const MAJORS = ['CS', 'SE', 'CY'];

export function StudentPortal({ user, setUser }) {
  const [st, setSt] = useState(null), [cat, setCat] = useState(null), [failed, setFailed] = useState(false), [selected, setSelected] = useState(null), [review, setReview] = useState(false);
  const load = async () => {
    setFailed(false);
    try { const [s, c] = await Promise.all([api('GET', 'student/state'), api('GET', 'catalog')]); setCat(c); setSt(s); } catch (e) { setFailed(true); toastErr(e); }
  };
  useEffect(() => { load(); }, []);
  if (failed) return html`<main class="wrap empty"><button type="button" class="btn primary" onClick=${load}>${t('retry')}</button></main>`;
  if (!st || !cat) return html`<${Busy} />`;

  const asked = Number(new URLSearchParams(location.search).get('step'));
  const step = [1, 2, 3].includes(asked) ? asked : st.offer?.decision ? 3 : st.plan ? 2 : 1;
  const goStep = (n) => { navigate('/student-portal?step=' + n); scrollTo(0, 0); };
  const offer = st.offer, key = offer?.schedules.some((s) => s.key === selected) ? selected : offer?.decision?.key || offer?.schedules[0]?.key;
  const p = { st, setSt, cat, user, setUser, goStep, schedule: offer?.schedules.find((s) => s.key === key), selectedKey: key, setSelected, openReview: () => setReview(true) };
  const View = [Step1, Step2, Step3][step - 1];
  return html`<main class="wrap">
    <nav class="steps" aria-label=${t('week')}><ol>${[1, 2, 3].map((n) => html`<li><button type="button" aria-current=${n === step ? 'step' : undefined} onClick=${() => goStep(n)}><b>${n}</b><span>${t('step' + n)}</span></button></li>`)}</ol></nav>
    <${View} ...${p} />
    ${offer?.schedules.length > 0 && step > 1 && html`<button type="button" class="fab" onClick=${() => setReview(true)}><${Icon} n="chat" />${t('ask_helper')}${st.review?.status === 'replied' && html`<i class="dot"></i>`}</button>`}
    ${review && html`<${ReviewModal} ...${p} onClose=${() => setReview(false)} />`}
  </main>`;
}

/* ---------- Step 1 ---------- */
function Step1({ st, setSt, user, setUser, goStep, cat }) {
  const [reading, setReading] = useState(''), [error, setError] = useState(''), [over, setOver] = useState(false);
  const input = useRef();
  const curriculum = cat.curricula.find((c) => c.major === st.user.major && c.active);
  const okToReplace = async () => !st.plan || confirmBox(t('replace_q'), t('continue'));
  const store = async (data) => { setSt(await api('PUT', 'student/plan', data)); goStep(2); };
  const read = async (file) => {
    if (!file || reading || !(await okToReplace())) return;
    setError(''); setReading(t(isImage(file) ? 'reading_image' : 'reading'));
    try {
      const data = await readTranscript(file);
      await store(data);
      toast(t(data.source === 'image' ? 'read_image_ok' : 'read_ok', { n: data.rows.length }));
    } catch (e) { if (e instanceof ReadError) setError(t(e.message)); else if (e.code && e.status !== undefined) toastErr(e); else { console.error(e); setError(t('read_fail')); } } finally { setReading(''); if (input.current) input.current.value = ''; }
  };
  const [sample] = useAction(async (k) => { if (await okToReplace()) await store({ ...SAMPLES[k], source: 'sample' }); });
  const [major, busy] = useAction(async (m) => {
    if (m === st.user.major || (st.offer && !(await confirmBox(t('major_change'), t('continue'))))) return;
    const s = await api('PUT', 'student/major', { major: m }); setSt(s); setUser({ ...user, major: m });
  });
  const [wipe, wiping] = useAction(async () => { if (await confirmBox(t('delete_plan_q'), t('delete_plan'), true)) { setSt(await api('DELETE', 'student/plan')); toast(t('plan_deleted')); } });

  return html`<h1>${t('s1_title')}</h1>
    <section class="panel"><h2 id="mq">${t('major_q')}</h2>
      <div class="choices three" role="radiogroup" aria-labelledby="mq">${MAJORS.map((m) => html`<label class="choice"><input type="radio" name="major" checked=${st.user.major === m} disabled=${busy} onClick=${(e) => { if (m !== st.user.major) { e.preventDefault(); major(m); } }} /><span>${t(m)}</span></label>`)}</div>
      ${curriculum?.status === 'provisional' && html`<div class="note"><${Icon} n="info" /><span>${t('provisional_note')}</span></div>`}</section>
    <section class="panel"><h2>${t('upload_title')}</h2>
      ${st.plan && html`<div class="saved"><div><b>${t('plan_saved')}</b><span class="muted">${t('plan_facts', { n: st.plan.rows.length, date: fmtDate(st.plan.uploaded_at) })}</span></div>
        <div class="row"><button type="button" class="btn danger" disabled=${wiping} onClick=${wipe}><${Icon} n="trash" />${t('delete_plan')}</button><button type="button" class="btn primary" onClick=${() => goStep(2)}>${t('next')}</button></div></div>`}
      <label class="drop ${over ? 'over' : ''}" onDragOver=${(e) => { e.preventDefault(); setOver(true); }} onDragLeave=${() => setOver(false)} onDrop=${(e) => { e.preventDefault(); setOver(false); read(e.dataTransfer.files[0]); }}>
        <input ref=${input} type="file" class="sr" accept=".pdf,.png,.jpg,.jpeg,.webp,.csv" disabled=${!!reading} onChange=${(e) => read(e.target.files[0])} />
        ${reading ? html`<${Busy} text=${reading} />` : html`<${Icon} n="upload" size=${28} /><b>${t('upload_cta')}</b><span class="muted">${t('upload_types')}</span>`}</label>
      ${error && html`<p class="err box" role="alert">${error}</p>`}
      <p class="muted">${t('upload_privacy')}</p>
      <div class="row samples"><button type="button" class="btn" onClick=${async () => { if (await okToReplace()) goManual(setSt, goStep, st).catch(toastErr); }}><${Icon} n="edit" />${t('manual')}</button>
        <span class="muted">${t('samples')}</span>${Object.keys(SAMPLES).map((k) => html`<button type="button" class="chip" onClick=${() => sample(k)}>${t('sample_' + k)}</button>`)}</div></section>`;
}
async function goManual(setSt, goStep, st) {
  if (st.plan) setSt(await api('DELETE', 'student/plan'));
  sessionStorage.setItem('hact_manual', '1');
  goStep(2);
}

/* ---------- Step 2 ---------- */
function Step2(p) {
  const { st, cat, goStep } = p;
  const [manual] = useState(() => { const m = sessionStorage.getItem('hact_manual'); sessionStorage.removeItem('hact_manual'); return !!m; });
  if (!st.plan && !manual) return html`<div class="empty panel"><p>${t('no_plan')}</p><button type="button" class="btn primary" onClick=${() => goStep(1)}>${t('go_step1')}</button></div>`;
  const cur = cat.curricula.find((c) => c.major === st.user.major && c.active), s = st.summary;
  return html`<h1>${t('s2_title')}</h1>
    ${st.plan && html`<dl class="stats"><div><dt>${t('gpa')}</dt><dd>${s.gpa === null ? '—' : s.gpa.toFixed(2)}</dd></div><div><dt>${t('standing')}</dt><dd class=${st.standing === 'probation' ? 'alarm' : ''}>${t('st_' + st.standing)}</dd></div>
      <div><dt>${t('hours_done')}</dt><dd>${cur?.total_hours ? t('hours_of', { n: s.completed_hours, total: cur.total_hours }) : s.completed_hours}</dd></div><div><dt>${t('load_allowed')}</dt><dd>${st.limits.min === st.limits.max ? t('credits_n', { n: st.limits.max }) : t('load_range', { min: st.limits.min, max: st.limits.max })}</dd></div></dl>`}
    ${st.mismatch_alerts.length > 0 && html`<section class="mismatch" role="alert"><h2><${Icon} n="alert" />${t('mm_title')}</h2><ul>${st.mismatch_alerts.map((m) => html`<li>${mismatchText(m, cat.courses)} ${m.partial && html`<span class="muted">${t('mm_partial')}</span>`}</li>`)}</ul><p>${t('mm_ref')}</p></section>`}
    <${RowEditor} ...${p} key=${st.plan?.uploaded_at || 'new'} />
    ${st.plan && html`<${Alerts} ...${p} /><${Generator} ...${p} />${st.offer && html`<${Offer} ...${p} />`}`}`;
}

function RowEditor({ st, setSt, cat }) {
  const seq = useRef(0);
  const fresh = () => ({ id: 'n' + ++seq.current, code: '', name: '', credits: null, grade: '', term: '' });
  const [rows, setRows] = useState(() => st.plan?.rows || [fresh()]);
  const [dirty, setDirty] = useState(false), [open, setOpen] = useState(!st.plan);
  const preferred = useMemo(() => cat.curricula.find((c) => c.major === st.user.major && c.active)?.courses || [], [cat, st.user.major]);
  const { file_errors: errors } = useMemo(() => validateRows(rows, cat.courses, preferred), [rows, cat]);
  const bad = new Set(errors.map((e) => e.row));
  const change = (list) => { setRows(list); setDirty(true); };
  const patch = (id, x) => change(rows.map((r) => (r.id === id ? { ...r, ...x } : r)));
  const [save, saving] = useAction(async () => {
    if (st.offer && !(await confirmBox(t('rows_reset'), t('save_rows')))) return;
    const s = await api('PUT', 'student/plan', { rows });
    setSt(s); setRows(s.plan.rows); setDirty(false); toast(t('saved'));
  });
  const shown = open ? rows : rows.filter((r) => bad.has(r.id));
  const chooseCourse = (id, c) => patch(id, { code: c.code, name: '', credits: c.credits });

  return html`<section class="panel"><div class="row between"><h2>${t('rec_title')}</h2><${Badge} kind=${bad.size ? 'warn' : 'good'} icon=${bad.size ? 'alert' : 'check'}>${bad.size ? t('rec_errors', { n: bad.size }) : t('rec_ok')}<//></div>
    ${bad.size > 0 && html`<p class="muted">${t('rec_help')}</p>`}
    <datalist id="codes">${Object.values(cat.courses).map((c) => html`<option value=${c.code}>${pick(c)}</option>`)}</datalist>
    ${shown.length > 0 && html`<div class="rows"><div class="rows-head" aria-hidden="true"><span>${t('code')}</span><span>${t('course')}</span><span>${t('grade')}</span><span>${t('term')}</span><span></span></div>
      ${shown.map((r) => {
        const es = errors.filter((e) => e.row === r.id), on = (f) => (es.some((e) => e.field === f) ? 'true' : undefined), known = cat.courses[r.code];
        return html`<div class="rrow ${es.length ? 'has-err' : ''}" key=${r.id}>
          <input dir="ltr" aria-label=${t('code')} list="codes" inputmode="numeric" value=${r.code} aria-invalid=${on('code')} onInput=${(e) => { const c = cat.courses[e.target.value.trim()]; patch(r.id, { code: e.target.value.trim(), ...(c ? { credits: c.credits } : {}) }); }} />
          <span class="rname">${known ? pick(known) : r.name || '—'}${known && html` <span class="muted">(${known.credits})</span>`}</span>
          <select dir="ltr" aria-label=${t('grade')} value=${GRADES.includes(r.grade) ? r.grade : ''} aria-invalid=${on('grade')} onChange=${(e) => patch(r.id, { grade: e.target.value })}>${!GRADES.includes(r.grade) && html`<option value="">${r.grade || '—'}</option>`}${GRADES.map((g) => html`<option value=${g}>${g}</option>`)}</select>
          <input dir="ltr" aria-label=${t('term')} value=${r.term} placeholder="2026-1" maxlength="6" aria-invalid=${on('term')} onInput=${(e) => patch(r.id, { term: e.target.value.toUpperCase() })} />
          <button type="button" class="btn-icon" aria-label=${t('remove_row')} title=${t('remove_row')} onClick=${() => change(rows.filter((x) => x.id !== r.id))}><${Icon} n="trash" /></button>
          ${es.length > 0 && html`<div class="rerr">${es.map((e) => html`<p>${t('fe_' + e.type)}${e.suggestions.length > 0 && html` <span>${t('did_you_mean')}</span>`} ${e.suggestions.map((c) => html`<button type="button" class="chip" onClick=${() => chooseCourse(r.id, c)}>${pick(c)} <bdi class="muted">${c.code}</bdi></button>`)}
            ${e.type === 'duplicate_grade' && html`<button type="button" class="chip" onClick=${() => change(rows.filter((x) => x.id === r.id || x.code !== r.code || x.term !== r.term))}>${t('keep_this')}</button>`}</p>`)}</div>`}</div>`;
      })}</div>`}
    <div class="row between"><div class="row">${rows.length > 0 && html`<button type="button" class="link" aria-expanded=${open} onClick=${() => setOpen(!open)}>${t(open ? 'show_err_rows' : 'show_all_rows')} (${open ? bad.size : rows.length})</button>`}<button type="button" class="link" onClick=${() => { setOpen(true); change([...rows, fresh()]); }}>${t('add_row')}</button></div>
      ${dirty && html`<div class="row"><span class="muted">${t('unsaved')}</span>${st.plan && html`<button type="button" class="btn" onClick=${() => { setRows(st.plan.rows); setDirty(false); }}>${t('discard')}</button>`}<button type="button" class="btn primary" disabled=${saving || !rows.length} onClick=${save}>${t('save_rows')}</button></div>`}</div></section>`;
}

function Alerts({ st, cat }) {
  const text = (a) => { const p = { ...a.params }; if (p.code) p.code = nameOf(cat.courses, p.code); if (p.codes) p.n = p.codes.length; return t('a_' + a.id, p); };
  return html`<section class="panel"><h2>${t('alerts')}</h2>${!st.alerts.length ? html`<p class="muted">${t('no_alerts')}</p>` : html`<ul class="alerts">${st.alerts.map((a) => html`<li class=${a.level}><${Icon} n=${a.level === 'low' ? 'info' : 'alert'} /><div>${a.params.codes ? html`<details><summary>${text(a)}</summary>${a.params.codes.map((c) => nameOf(cat.courses, c)).join(' · ')}</details>` : text(a)}</div></li>`)}</ul>`}</section>`;
}

function Generator({ st, setSt, setSelected }) {
  const [term, setTerm] = useState(st.offer?.term || '2026-2'), [target, setTarget] = useState(st.offer?.target || '');
  const probation = st.standing === 'probation', overload = st.limits.overload && term !== 'S' || (term !== 'S' && st.summary.gpa >= 3);
  const options = term === 'S' ? [9, 6, 3] : probation ? [12] : [...(overload ? [21, 20, 19] : []), 18, 17, 16, 15, 14, 13, 12];
  const max = term === 'S' ? 9 : probation ? 12 : 18;
  const [run, busy] = useAction(async () => {
    if ((st.offer?.decision || st.review) && !(await confirmBox(t('regen_q'), t('regen_btn'), true))) return;
    setSelected(null);
    setSt(await api('POST', 'student/schedules', { term, target: Number(target) || max }));
  });
  return html`<section class="panel gen"><h2>${t('gen_title')}</h2><div class="gen-row">
    <${Field} label=${t('gen_term')}><select value=${term} onChange=${(e) => { setTerm(e.target.value); setTarget(''); }}><option value="2026-2">${t('term_2')}</option><option value="S">${t('term_S')}</option></select><//>
    <${Field} label=${t('gen_target')}><select value=${String(target || max)} onChange=${(e) => setTarget(Number(e.target.value))}>${options.map((n) => html`<option value=${String(n)}>${n > 18 ? t('gen_overload', { n }) : n}</option>`)}</select><//>
    <button type="button" class="btn primary" disabled=${busy} onClick=${run}>${busy ? t('generating') : t(st.offer ? 'regen_btn' : 'gen_btn')}</button></div></section>`;
}

function Offer(p) {
  const { st, cat, setSelected, schedule, goStep } = p, list = st.offer.schedules, C = cat.courses;
  if (!list.length) return html`<section class="panel empty"><h2>${t('no_sched')}</h2><p>${t(st.offer.term === 'S' ? 'no_sched_S' : 'no_sched_2')}</p></section>`;
  const rec = st.review?.reply?.recommended, compare = [
    ['credits', (s) => s.eval.credits], ['cmp_courses', (s) => s.sections.length], ['cmp_days', (s) => s.eval.days.length], ['cmp_gaps', (s) => duration(s.eval.gap_minutes)],
    ['cmp_diff', (s) => s.eval.avg_difficulty ?? t('unknown')], ['cmp_hard', (s) => (s.eval.avg_difficulty === null ? t('unknown') : s.eval.hard)], ['cmp_conf', (s) => html`<${ConflictBadge} ev=${s.eval} />`], ['cmp_status', (s) => html`<${Badge} kind=${statusOf(s)[0]}>${t(statusOf(s)[1])}<//>`]];
  return html`<section class="offer"><h2>${list.length === 3 ? t('sched_title') : t('sched_title_n', { n: list.length })}</h2>${list.length < 3 && html`<p class="muted">${t('fewer_sched')}</p>`}
    <div class="cards">${list.map((s) => html`<button type="button" class="card" aria-pressed=${s.key === schedule.key} onClick=${() => setSelected(s.key)}>
      <span class="card-top"><b>${t('k_' + s.key)}</b>${s.edited && html`<${Badge}>${t('edited')}<//>`}</span>
      <span class="big">${t('credits_n', { n: s.eval.credits })}</span><span>${t('days_n', { n: s.eval.days.length })}: ${s.eval.days.map((d) => t(d)).join(' · ')}</span>
      <${ConflictBadge} ev=${s.eval} />${rec === s.key && html`<${Badge} kind="star" icon="star">${t('advisor_pick')}<//>`}</button>`)}</div>
    <div class="panel"><h3>${t('cmp_title')}</h3><div class="scroll"><table class="cmp"><thead><tr><th></th>${list.map((s) => html`<th scope="col" class=${s.key === schedule.key ? 'on' : ''}>${t('k_' + s.key)}</th>`)}</tr></thead>
      <tbody>${compare.map(([k, f]) => html`<tr><th scope="row">${t(k)}</th>${list.map((s) => html`<td class=${s.key === schedule.key ? 'on' : ''}>${f(s)}</td>`)}</tr>`)}</tbody></table></div></div>
    <div class="panel"><h3>${t('k_' + schedule.key)}</h3>
      <h4>${t('policy')}</h4><${PolicyBadges} checks=${schedule.eval.checks} courses=${C} /><${ConflictList} ev=${schedule.eval} courses=${C} />
      <${WeekGrid} schedule=${schedule} courses=${C} />
      <${SectionTable} ...${p} />
      <div class="split"><div><h4>${t('why')}</h4><ul class="why">${schedule.reasons.map((r) => html`<li>${reasonText(r, C)}</li>`)}</ul></div>
        <${Citations} schedule=${schedule} courses=${C} summary=${st.summary} counted=${st.plan.rows.length - new Set(st.file_errors.map((e) => e.row)).size} /></div></div>
    <${Simulator} ...${p} key=${schedule.key} />
    <div class="row end"><button type="button" class="btn primary" onClick=${() => goStep(3)}>${t('step3')}</button></div></section>`;
}

function SectionTable({ st, setSt, cat, schedule }) {
  const locked = !!st.offer.decision;
  const [swap, busy] = useAction(async (from, to) => setSt(await api('PUT', 'student/schedules/' + schedule.key, { section_ids: schedule.section_ids.map((id) => (id === from ? to : id)) })));
  const label = (s, others) => {
    const min = others.flatMap((o) => overlap(s, o)).reduce((n, c) => Math.max(n, c.minutes), 0);
    return `${s.section} · ${s.days.map((d) => t(d)).join(' ')} ${s.start}–${s.end}${min ? ` (${t('cmp_conf')} ${t('minutes', { n: min })})` : ''}`;
  };
  return html`<h4>${t('sections')}</h4>${locked && html`<p class="muted">${t('locked_note')}</p>`}<ul class="secs">${schedule.sections.map((s) => {
    const others = schedule.sections.filter((x) => x.id !== s.id), options = cat.sections.filter((x) => x.term === s.term && x.code === s.code && x.start);
    const c = cat.courses[s.code], d = s.difficulty ?? c.difficulty;
    return html`<li key=${s.id}><div><b>${pick(c)}</b><span class="muted"><bdi>${s.code}</bdi> · ${t('credits_n', { n: c.credits })} · ${t('difficulty')} ${d ?? t('unknown')}</span></div>
      <label><span class="sr">${t('change_section')} ${pick(c)}</span><select value=${s.id} disabled=${locked || busy} onChange=${(e) => swap(s.id, e.target.value)}>${options.map((o) => html`<option value=${o.id}>${label(o, others)}</option>`)}</select></label>
      <div class="muted place"><bdi>${s.room || t('tba')}</bdi><bdi>${s.instructor || t('tba')}</bdi></div></li>`;
  })}</ul>`;
}

function Simulator({ st, cat, schedule }) {
  const [g, setG] = useState({});
  const good = useMemo(() => { const bad = new Set(st.file_errors.map((e) => e.row)); return st.plan.rows.filter((r) => !bad.has(r.id)); }, [st]);
  const planned = schedule.sections.map((s) => ({ code: s.code, grade: g[s.code] || '' })), any = planned.some((x) => x.grade);
  const now = st.summary.gpa, after = any ? simulateGpa(good, planned, cat.courses).gpa : null, diff = after === null || now === null ? null : Math.round((after - now) * 100) / 100;
  const bar = (label, v, cls) => html`<div class="gbar"><span>${label}</span><div class="track"><i class=${cls} style=${{ inlineSize: (v / 4) * 100 + '%' }}></i><em></em></div><b>${v.toFixed(2)}</b></div>`;
  return html`<div class="panel sim"><div class="row between"><h3>${t('sim_title')}</h3><${Badge} kind="warn">${t('estimate')}<//></div><p class="muted">${t('sim_help')}</p>
    <div class="row">${['A', 'B', 'C', 'D'].map((x) => html`<button type="button" class="chip" onClick=${() => setG(Object.fromEntries(schedule.sections.map((s) => [s.code, x])))}>${t('sim_fill')} <bdi>${x}</bdi></button>`)}</div>
    <div class="split"><ul class="sim-list">${schedule.sections.map((s) => html`<li><label><span>${nameOf(cat.courses, s.code)}</span><select dir="ltr" value=${g[s.code] || ''} onChange=${(e) => setG({ ...g, [s.code]: e.target.value })}><option value="">—</option>${Object.keys(POINTS).map((x) => html`<option value=${x}>${x}</option>`)}</select></label></li>`)}</ul>
      <div class="sim-out" aria-live="polite">${now !== null && bar(t('sim_now'), now, 'old')}${after === null ? html`<p class="muted">${t('sim_pick')}</p>` : html`${bar(`${t('sim_after')} (${t('estimate')})`, after, after < 2 ? 'low' : '')}
        <p>${diff !== null && html`<b dir="ltr">${diff > 0 ? '+' : diff < 0 ? '−' : ''}${Math.abs(diff).toFixed(2)}</b> · `}${t('st_' + standingOf(after))}</p>`}</div></div></div>`;
}

/* ---------- Step 3 ---------- */
function Step3(p) {
  const { st, setSt, cat, user, schedule, goStep, openReview, setSelected } = p;
  const [start, setStart] = useState(''), [startErr, setStartErr] = useState('');
  const [approve, busy] = useAction(async () => setSt(await api('POST', 'student/decision', { key: schedule.key })));
  const [reopen, busy2] = useAction(async () => setSt(await api('DELETE', 'student/decision')));
  const [pdf, busy3] = useAction(async () => { await exportPdf({ schedule, courses: cat.courses, user: st.user, summary: st.summary, term: st.offer.term, decision: mine ? st.offer.decision : null }); toast(t('pdf_done')); });
  if (!schedule) return html`<div class="empty panel"><p>${t('need_sched')}</p><button type="button" class="btn primary" onClick=${() => goStep(2)}>${t('go_step2')}</button></div>`;
  const decision = st.offer.decision, mine = decision?.key === schedule.key, wait = schedule.eval.needs_approval && !schedule.advisor_approved, rec = st.review?.reply?.recommended;
  const ics = () => {
    if (!start) { setStartErr(t('e_required')); document.getElementById('term-start')?.focus(); return; }
    const { text, weeks } = icsText(schedule.sections, cat.courses, start, st.offer.term);
    saveFile(`schedule-${st.offer.term}.ics`, text, 'text/calendar;charset=utf-8'); toast(t('ics_done', { n: weeks }));
  };
  return html`<div class="screen"><h1>${t('s3_title')}</h1>
    <div class="seg wide" role="group">${st.offer.schedules.map((s) => html`<button type="button" aria-pressed=${s.key === schedule.key} onClick=${() => setSelected(s.key)}>${t('k_' + s.key)} · ${s.eval.credits}${rec === s.key ? ' ★' : ''}</button>`)}</div>
    <section class="panel ${mine ? 'done' : ''}"><div class="row between"><div><h2>${mine ? t('approved') : t('k_' + schedule.key)}</h2><p class="muted">${mine ? t('approved_at', { date: fmtDate(decision.at) }) : `${t('credits_n', { n: schedule.eval.credits })} · ${t('days_n', { n: schedule.eval.days.length })}`}</p></div>
        <div class="row"><${ConflictBadge} ev=${schedule.eval} />${rec === schedule.key && html`<${Badge} kind="star" icon="star">${t('advisor_pick')}<//>`}</div></div>
      ${schedule.eval.checks.some((c) => c.status !== 'ok') && html`<${PolicyBadges} checks=${schedule.eval.checks.filter((c) => c.status !== 'ok')} courses=${cat.courses} />`}
      <${WeekGrid} schedule=${schedule} courses=${cat.courses} />
      <div class="note"><${Icon} n="info" /><span>${t('not_final')}</span></div>
      ${schedule.eval.blocked ? html`<p class="err box">${t('e_schedule_blocked')}</p>` : wait ? html`<p class="err box">${t('e_overload_needs_approval')}</p>` : null}
      <div class="row">${decision ? html`<button type="button" class="btn" disabled=${busy2} onClick=${reopen}>${t('reopen')}</button>` : html`<button type="button" class="btn primary" disabled=${busy || schedule.eval.blocked || wait} onClick=${approve}><${Icon} n="check" />${t('approve')}</button>`}
        <button type="button" class="btn" onClick=${openReview}><${Icon} n="chat" />${t('ask_helper')}</button></div></section>
    ${st.review && html`<section class="panel"><${ReviewStatus} ...${p} /></section>`}
    <section class="panel"><h2>${t('export')}</h2><div class="row"><button type="button" class="btn" disabled=${busy3} onClick=${pdf}>${t('export_pdf')}</button><button type="button" class="btn" onClick=${() => print()}>${t('print')}</button></div>
      <div class="ics"><div class="field"><label for="term-start">${t('term_start')}</label><input id="term-start" type="date" value=${start} aria-invalid=${startErr ? 'true' : undefined} onInput=${(e) => { setStart(e.target.value); setStartErr(''); }} />${startErr && html`<p class="err" role="alert">${startErr}</p>`}</div><button type="button" class="btn" onClick=${ics}>${t('export_ics')}</button></div><p class="hint">${t('term_start_help')}</p></section></div>
    <${PrintSheet} st=${st} cat=${cat} schedule=${schedule} mine=${mine} />`;
}

function PrintSheet({ st, cat, schedule, mine }) {
  return html`<section class="print-sheet"><p>${t('uni')}</p><h1>${t('sheet_title')} ${st.offer.term}</h1><p><bdi>${st.user.anonymized_id}</bdi> | ${t(st.user.major)} | ${t('credits_n', { n: schedule.eval.credits })} | ${mine ? t('approved') : t('draft')}</p>
    <${WeekGrid} schedule=${schedule} courses=${cat.courses} />
    <table><thead><tr><th>${t('code')}</th><th>${t('course')}</th><th>${t('section')}</th><th>${t('time')}</th><th>${t('room')}</th><th>${t('instructor')}</th></tr></thead><tbody>${schedule.sections.map((s) => html`<tr><td>${s.code}</td><td>${nameOf(cat.courses, s.code)}</td><td>${s.section}</td><td>${s.days.map((d) => t(d)).join(' ')} <bdi class="nw">${s.start}–${s.end}</bdi></td><td>${s.room || t('tba')}</td><td>${s.instructor || t('tba')}</td></tr>`)}</tbody></table><p>${t('not_final')}</p></section>`;
}

/* ---------- Advisor review ---------- */
function ReviewStatus({ st, setSt }) {
  const r = st.review;
  const [refresh, busy] = useAction(async () => setSt(await api('GET', 'student/state')));
  return html`<div class="review"><div class="row between"><h2>${t(r.status === 'replied' ? 'review_replied' : 'review_open')}</h2>${r.status === 'open' && html`<button type="button" class="btn small" disabled=${busy} onClick=${refresh}>${t('refresh')}</button>`}</div>
    <blockquote dir="auto">${r.question}</blockquote>${r.reply && html`<div class="reply"><bdi class="muted">${r.reply.by}</bdi><p dir="auto">${r.reply.text}</p>${r.reply.recommended && html`<${Badge} kind="star" icon="star">${t('advisor_pick')}: ${t('k_' + r.reply.recommended)}<//>`}</div>`}</div>`;
}
function ReviewModal(p) {
  const { st, setSt, schedule, onClose } = p, [again, setAgain] = useState(false), [q, setQ] = useState(''), [pref, setPref] = useState(schedule?.key || ''), [err, setErr] = useState('');
  const compose = !st.review || again;
  const [send, busy] = useAction(async () => {
    if (q.trim().length < 5) return setErr(t('e_question_required'));
    setSt(await api('POST', 'student/review', { question: q, preferred: pref })); toast(t('review_sent')); onClose();
  });
  const [withdraw] = useAction(async () => { setSt(await api('DELETE', 'student/review')); onClose(); });
  const footer = compose ? html`<button type="button" class="btn" onClick=${onClose}>${t('cancel')}</button><button type="button" class="btn primary" disabled=${busy} onClick=${send}>${t('send')}</button>`
    : html`<button type="button" class="btn" onClick=${withdraw}>${t(st.review.status === 'open' ? 'withdraw' : 'del')}</button><button type="button" class="btn primary" onClick=${() => setAgain(true)}>${t('ask_again')}</button>`;
  return html`<${Modal} title=${t('review_title')} onClose=${onClose} footer=${footer}>${!compose ? html`<${ReviewStatus} ...${p} />` : html`<p class="muted">${t('review_opt')}</p>${again && html`<p class="muted">${t('review_replace')}</p>`}
    <${Field} label=${t('question')} error=${err}><textarea rows="4" maxlength="1000" placeholder=${t('question_ph')} value=${q} onInput=${(e) => { setQ(e.target.value); setErr(''); }}></textarea><//>
    <${Field} label=${t('preferred')}><select value=${pref} onChange=${(e) => setPref(e.target.value)}><option value="">${t('no_pref')}</option>${st.offer.schedules.map((s) => html`<option value=${s.key}>${t('k_' + s.key)}</option>`)}</select><//>`}<//>`;
}
