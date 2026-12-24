import { html, useState, useEffect, useMemo } from '../vendor/preact-htm.js';
import { DAYS } from '../core/engine.js';
import { t, pick, fmtDate, errText, has } from './i18n.js';
import { api } from './client.js';
import { Icon, Badge, Busy, Modal, Field, confirmBox, toast, toastErr, useAction } from './ui.js';
import { navigate } from './main.js';

const TABS = ['requests', 'curricula', 'courses', 'sections', 'import', 'students', 'audit'];
const MAJORS = ['CS', 'SE', 'CY'];

export function AdminDashboard() {
  const [data, setData] = useState(null);
  const [load, busy] = useAction(async () => { const [o, c] = await Promise.all([api('GET', 'admin/overview'), api('GET', 'catalog')]); setData({ ...o, ...c }); });
  useEffect(() => { load(); }, []);
  if (!data) return busy ? html`<${Busy} />` : html`<main class="wrap empty"><button type="button" class="btn primary" onClick=${load}>${t('retry')}</button></main>`;
  const q = new URLSearchParams(location.search).get('tab'), tab = TABS.includes(q) ? q : 'requests', pending = data.helpers.filter((h) => h.status === 'pending').length;
  const View = { requests: Requests, curricula: Curricula, courses: Courses, sections: Sections, import: Import, students: Students, audit: Audit }[tab];
  return html`<main class="wrap admin"><nav class="side" aria-label=${t('role_admin')}>${TABS.map((x) => html`<button type="button" aria-current=${x === tab ? 'page' : undefined} onClick=${() => navigate('/admin-dashboard?tab=' + x)}>${t('ad_' + x)}${x === 'requests' && pending > 0 && html`<span class="count">${pending}</span>`}</button>`)}</nav>
    <div class="admin-main"><${View} data=${data} reload=${load} /></div></main>`;
}

/* ---------- Helper requests ---------- */
function Requests({ data, reload }) {
  const [mail, setMail] = useState(null);
  const [act, busy] = useAction(async (h, verb) => {
    if (verb === 'reject' && !(await confirmBox(t('reject_q', { name: h.full_name }), t('reject_h'), true))) return;
    const r = await api('POST', `admin/helpers/${h.id}/${verb}`);
    toast(t(verb === 'approve' ? 'h_approved_toast' : 'h_rejected_toast')); setMail(r.email); await reload();
  });
  const pending = data.helpers.filter((h) => h.status === 'pending'), rest = data.helpers.filter((h) => h.status !== 'pending'), kind = mail?.kind.replace('helper_', '');
  const params = mail && { name: mail.params.name, major: t(mail.params.major) };
  return html`<h1>${t('ad_requests')}</h1>${!pending.length ? html`<div class="panel empty">${t('no_requests')}</div>` : html`<ul class="reqs">${pending.map((h) => html`<li class="panel" key=${h.id}><div><b>${h.full_name}</b><span class="muted"><bdi>${h.email}</bdi></span><span>${t(h.major)} · ${t('employee_id')} <bdi>${h.employee_id}</bdi> · ${fmtDate(h.created_at)}</span></div>
      <div class="row"><button type="button" class="btn primary" disabled=${busy} onClick=${() => act(h, 'approve')}>${t('approve_h')}</button><button type="button" class="btn" disabled=${busy} onClick=${() => act(h, 'reject')}>${t('reject_h')}</button></div></li>`)}</ul>`}
    ${rest.length > 0 && html`<h2>${t('handled')}</h2><div class="panel scroll"><table><thead><tr><th>${t('full_name')}</th><th>${t('major')}</th><th>${t('anon_id')}</th><th>${t('cmp_status')}</th></tr></thead><tbody>${rest.map((h) => html`<tr><td>${h.full_name}</td><td>${t(h.major)}</td><td><bdi>${h.anonymized_id}</bdi></td><td><${Badge} kind=${h.status === 'active' ? 'good' : 'bad'}>${t('hs_' + h.status)}<//></td></tr>`)}</tbody></table></div>`}
    ${mail && html`<${Modal} title=${t('mail_preview')} onClose=${() => setMail(null)} footer=${html`<button type="button" class="btn primary" onClick=${() => setMail(null)}>${t('close')}</button>`}><div class="note"><${Icon} n="info" /><span>${t('mail_note')}</span></div><p><span class="muted">${t('mail_to')}:</span> <bdi>${mail.to}</bdi></p><div class="mail"><b>${t('mail_sub_' + kind)}</b><p>${t('mail_body_' + kind, params)}</p></div><//>`}`;
}

/* ---------- Shared form ---------- */
function EditForm({ title, init, onSave, onClose, children }) {
  const [v, setV] = useState(init), [errs, setErrs] = useState({}), [busy, setBusy] = useState(false), [msg, setMsg] = useState('');
  const save = async (e) => {
    e.preventDefault(); setErrs({}); setMsg(''); setBusy(true);
    try { await onSave(v); toast(t('saved')); onClose(); } catch (x) { if (x.field) setErrs({ [x.field]: errText(x) }); else setMsg(errText(x)); } finally { setBusy(false); }
  };
  const up = (x) => setV({ ...v, ...x });
  const input = (f, label, a = {}) => html`<${Field} label=${label} error=${errs[f]} hint=${a.hint} optional=${a.optional}><input type=${a.type || 'text'} dir=${a.ltr || a.type ? 'ltr' : undefined} min=${a.min} max=${a.max} disabled=${a.disabled} list=${a.list} value=${v[f] ?? ''} onInput=${(e) => up({ [f]: e.target.value })} /><//>`;
  return html`<${Modal} title=${title} wide onClose=${onClose}><form class="edit" onSubmit=${save} noValidate>${children({ v, up, input, errs })}${msg && html`<p class="err box" role="alert">${msg}</p>`}<div class="row end"><button type="button" class="btn" onClick=${onClose}>${t('cancel')}</button><button class="btn primary" disabled=${busy}>${t('save')}</button></div></form><//>`;
}
function useRemove(reload) {
  return useAction(async (path, label) => { if (await confirmBox(t('del_q', { x: label }), t('del'), true)) { await api('DELETE', path); toast(t('deleted')); await reload(); } })[0];
}
function useSearch(list, text, size = 50) {
  const [q, setQ] = useState(''), [n, setN] = useState(size);
  const hits = useMemo(() => { const k = q.trim().toLowerCase(); return k ? list.filter((x) => text(x).toLowerCase().includes(k)) : list; }, [list, q]);
  return { shown: hits.slice(0, n), count: hits.length, box: html`<input class="search" type="search" placeholder=${t('search')} aria-label=${t('search')} value=${q} onInput=${(e) => { setQ(e.target.value); setN(size); }} />`, more: hits.length > n && html`<button type="button" class="btn" onClick=${() => setN(n + size)}>${t('more', { n: hits.length - n })}</button>` };
}
const RowActions = ({ onEdit, onDelete, name }) => html`<td class="acts"><button type="button" class="btn-icon" aria-label=${`${t('edit')} ${name}`} title=${t('edit')} onClick=${onEdit}><${Icon} n="edit" /></button><button type="button" class="btn-icon" aria-label=${`${t('del')} ${name}`} title=${t('del')} onClick=${onDelete}><${Icon} n="trash" /></button></td>`;

/* ---------- Courses ---------- */
function Courses({ data, reload }) {
  const list = useMemo(() => Object.values(data.courses).sort((a, b) => (a.source === 'timetable') - (b.source === 'timetable') || (a.code < b.code ? -1 : 1)), [data]);
  const s = useSearch(list, (c) => `${c.code} ${c.name} ${c.name_en}`), [edit, setEdit] = useState(null), remove = useRemove(reload);
  const blank = { code: '', name: '', name_en: '', credits: 3, prereqs: '', coreqs: '', min_hours: '', year: '', difficulty: '', notes: '', prereq_status: 'verified' };
  const open = (c) => setEdit({ ...c, prereqs: c.prereqs.join(' '), coreqs: c.coreqs.join(' ') });
  return html`<div class="row between"><h1>${t('ad_courses')}</h1><button type="button" class="btn primary" onClick=${() => setEdit(blank)}><${Icon} n="plus" />${t('new_course')}</button></div>
    <div class="row">${s.box}<span class="muted" aria-live="polite">${t('results_n', { n: s.count })}</span></div>
    <div class="panel scroll"><table><thead><tr><th>${t('code')}</th><th>${t('course')}</th><th>${t('credits')}</th><th>${t('difficulty')}</th><th>${t('prereqs')}</th><th>${t('coreqs')}</th><th></th></tr></thead><tbody>${s.shown.map((c) => html`<tr key=${c.code}><td><bdi>${c.code}</bdi></td><td>${pick(c)}</td><td>${c.credits}</td><td>${c.difficulty ?? html`<span class="muted">${t('unknown')}</span>`}</td>
      <td>${c.prereq_status === 'unknown' ? html`<${Badge} kind="warn">${t('undocumented')}<//>` : [...c.prereqs.map((p) => pick(data.courses[p]) || p), c.min_hours && t('credits_n', { n: c.min_hours })].filter(Boolean).join(' · ') || '—'}</td><td>${c.coreqs.map((p) => pick(data.courses[p]) || p).join(' · ') || '—'}</td><${RowActions} name=${pick(c)} onEdit=${() => open(c)} onDelete=${() => remove('admin/courses/' + c.code, pick(c))} /></tr>`)}</tbody></table>${!s.count && html`<p class="empty">${t('no_results')}</p>`}</div>${s.more}
    ${edit && html`<${EditForm} title=${t(edit.id ? 'edit_course' : 'new_course')} init=${edit} onClose=${() => setEdit(null)} onSave=${async (v) => { await api(edit.id ? 'PUT' : 'POST', edit.id ? 'admin/courses/' + edit.id : 'admin/courses', v); await reload(); }}>${({ v, up, input }) => html`<div class="grid2">
      ${input('code', t('code'), { ltr: true, disabled: !!edit.id })}${input('credits', t('credits'), { type: 'number', min: 0, max: 12 })}${input('name', t('name_ar'))}${input('name_en', t('name_en'), { ltr: true, optional: true })}
      ${input('prereqs', t('prereqs'), { ltr: true, hint: t('codes_help') })}${input('coreqs', t('coreqs'), { ltr: true, hint: t('codes_help') })}${input('difficulty', `${t('difficulty')} (1–5)`, { type: 'number', min: 1, max: 5, optional: true })}${input('year', t('year'), { type: 'number', min: 1, max: 5, optional: true })}${input('min_hours', t('min_hours'), { type: 'number', min: 0, optional: true })}${input('notes', t('notes'), { optional: true })}</div>
      <label class="check"><input type="checkbox" checked=${v.prereq_status !== 'unknown'} onChange=${(e) => up({ prereq_status: e.target.checked ? 'verified' : 'unknown' })} />${t('prereq_ok')}</label>`}<//>`}`;
}

/* ---------- Sections ---------- */
function Sections({ data, reload }) {
  const [term, setTerm] = useState('2026-2'), [edit, setEdit] = useState(null), remove = useRemove(reload);
  const terms = [...new Set(['2026-2', 'S', ...data.sections.map((s) => s.term)])];
  const list = useMemo(() => data.sections.filter((s) => s.term === term), [data, term]), name = (code) => pick(data.courses[code]) || code;
  const s = useSearch(list, (x) => `${x.code} ${data.courses[x.code]?.name} ${data.courses[x.code]?.name_en} ${x.instructor} ${x.room}`);
  const blank = { term, code: '', section: '1', days: [], start: '', end: '', room: '', instructor: '', difficulty: '', capacity: '', enrolled: '' };
  return html`<div class="row between"><h1>${t('ad_sections')}</h1><button type="button" class="btn primary" onClick=${() => setEdit(blank)}><${Icon} n="plus" />${t('new_section')}</button></div>
    <div class="row"><select class="fit" aria-label=${t('term')} value=${term} onChange=${(e) => setTerm(e.target.value)}>${terms.map((x) => html`<option value=${x}>${has('term_' + x) ? t('term_' + x) : x === '2026-2' ? t('term_2') : x}</option>`)}</select>${s.box}<span class="muted" aria-live="polite">${t('results_n', { n: s.count })}</span></div>
    <div class="panel scroll"><table><thead><tr><th>${t('course')}</th><th>${t('section')}</th><th>${t('time')}</th><th>${t('difficulty')}</th><th>${t('seats')}</th><th>${t('room')}</th><th>${t('instructor')}</th><th></th></tr></thead><tbody>${s.shown.map((x) => html`<tr key=${x.id}><td>${name(x.code)}<br /><bdi class="muted">${x.code}</bdi></td><td>${x.section}</td><td>${x.start ? html`${x.days.map((d) => t(d)).join(' · ')}<br /><bdi class="nw">${x.start}–${x.end}</bdi>` : html`<span class="muted">${t('no_time')}</span>`}</td><td>${x.difficulty ?? data.courses[x.code]?.difficulty ?? html`<span class="muted">${t('unknown')}</span>`}</td>
      <td>${x.capacity == null && x.enrolled == null ? html`<span class="muted">${t('unknown')}</span>` : html`<bdi>${x.enrolled ?? '—'} / ${x.capacity ?? '—'}</bdi>${x.capacity != null && x.enrolled >= x.capacity && html` <${Badge} kind="bad">${t('full')}<//>`}`}</td><td class="long" dir="auto">${x.room || html`<span class="muted">${t('tba')}</span>`}</td><td dir="auto">${x.instructor || html`<span class="muted">${t('tba')}</span>`}</td><${RowActions} name=${`${name(x.code)} ${x.section}`} onEdit=${() => setEdit(x)} onDelete=${() => remove('admin/sections/' + encodeURIComponent(x.id), `${name(x.code)} / ${x.section}`)} /></tr>`)}</tbody></table>${!s.count && html`<p class="empty">${t('no_results')}</p>`}</div>${s.more}
    <datalist id="all-codes">${Object.values(data.courses).map((c) => html`<option value=${c.code}>${pick(c)}</option>`)}</datalist>
    ${edit && html`<${EditForm} title=${t(edit.id ? 'edit_section' : 'new_section')} init=${edit} onClose=${() => setEdit(null)} onSave=${async (v) => { await api(edit.id ? 'PUT' : 'POST', edit.id ? 'admin/sections/' + encodeURIComponent(edit.id) : 'admin/sections', v); await reload(); }}>${({ v, up, input, errs }) => html`<div class="grid2">
      ${input('term', t('term'), { ltr: true, disabled: !!edit.id, hint: '2026-2 / S' })}${input('code', t('code'), { ltr: true, disabled: !!edit.id, list: 'all-codes', hint: data.courses[v.code] && pick(data.courses[v.code]) })}${input('section', t('section'), { ltr: true, disabled: !!edit.id })}${input('difficulty', `${t('difficulty')} (1–5)`, { type: 'number', min: 1, max: 5, optional: true, hint: `${t('diff_inherit')}: ${data.courses[v.code]?.difficulty ?? t('unknown')}` })}</div>
      <fieldset class="days"><legend>${t('days')}</legend>${DAYS.map((d) => html`<label class="check"><input type="checkbox" checked=${v.days.includes(d)} onChange=${(e) => up({ days: DAYS.filter((x) => (x === d ? e.target.checked : v.days.includes(x))) })} />${t(d)}</label>`)}${errs.days && html`<p class="err" role="alert">${errs.days}</p>`}</fieldset>
      <div class="grid2">${input('start', `${t('start')} (HH:MM)`, { type: 'time' })}${input('end', `${t('end')} (HH:MM)`, { type: 'time' })}${input('capacity', t('capacity'), { type: 'number', min: 0, optional: true })}${input('enrolled', t('enrolled'), { type: 'number', min: 0, optional: true })}${input('room', t('room'), { optional: true })}${input('instructor', t('instructor'), { optional: true })}</div>`}<//>`}`;
}

/* ---------- Curricula ---------- */
function Curricula({ data, reload }) {
  const [edit, setEdit] = useState(null), remove = useRemove(reload);
  const blank = { major: 'CS', name: '', name_en: '', total_hours: '', courses: [], status: 'provisional', active: false };
  return html`<div class="row between"><h1>${t('ad_curricula')}</h1><button type="button" class="btn primary" onClick=${() => setEdit(blank)}><${Icon} n="plus" />${t('new_cur')}</button></div>
    <div class="curs">${data.curricula.map((c) => html`<article class="panel" key=${c.id}><div class="row between"><h2>${pick(c)}</h2><div class="row"><button type="button" class="btn small" onClick=${() => setEdit(c)}>${t('edit')}</button>${!c.active && html`<button type="button" class="btn small" onClick=${() => remove('admin/curricula/' + c.id, pick(c))}>${t('del')}</button>`}</div></div>
      <p class="row"><${Badge}>${t(c.major)}<//><${Badge} kind=${c.status === 'complete' ? 'good' : 'warn'}>${t(c.status)}<//>${c.active && html`<${Badge} kind="good" icon="check">${t('active')}<//>`}</p><p class="muted">${t('courses_n', { n: c.courses.length })} · ${t('total_hours')}: ${c.total_hours ?? t('unknown')}</p>${c.status === 'provisional' && html`<p class="muted">${t('provisional_note')}</p>`}</article>`)}</div>
    <datalist id="all-codes">${Object.values(data.courses).map((c) => html`<option value=${c.code}>${pick(c)}</option>`)}</datalist>
    ${edit && html`<${EditForm} title=${t(edit.id ? 'edit_cur' : 'new_cur')} init=${edit} onClose=${() => setEdit(null)} onSave=${async (v) => { await api(edit.id ? 'PUT' : 'POST', edit.id ? 'admin/curricula/' + edit.id : 'admin/curricula', v); await reload(); }}>${({ v, up, input, errs }) => html`<div class="grid2">${input('name', t('name_ar'))}${input('name_en', t('name_en'), { ltr: true, optional: true })}
      <${Field} label=${t('major')} error=${errs.major}><select value=${v.major} disabled=${!!edit.id} onChange=${(e) => up({ major: e.target.value })}>${MAJORS.map((m) => html`<option value=${m}>${t(m)}</option>`)}</select><//>${input('total_hours', t('total_hours'), { type: 'number', min: 1, optional: true })}</div>
      <${Field} label=${`${t('cur_courses')} (${v.courses.length})`} error=${errs.courses}><input list="all-codes" placeholder=${t('add_course_ph')} onInput=${(e) => { const c = e.target.value.trim(); if (data.courses[c]) { if (!v.courses.includes(c)) up({ courses: [...v.courses, c] }); e.target.value = ''; } }} /><//>
      <ul class="tags">${v.courses.map((c) => html`<li key=${c}>${pick(data.courses[c]) || c}<button type="button" class="btn-icon" aria-label=${`${t('del')} ${pick(data.courses[c])}`} onClick=${() => up({ courses: v.courses.filter((x) => x !== c) })}><${Icon} n="x" size=${14} /></button></li>`)}</ul>
      <label class="check"><input type="checkbox" checked=${v.status === 'complete'} onChange=${(e) => up({ status: e.target.checked ? 'complete' : 'provisional' })} />${t('cur_complete')}</label><label class="check"><input type="checkbox" checked=${v.active} onChange=${(e) => up({ active: e.target.checked })} />${t('make_active')}</label>${errs.active && html`<p class="err" role="alert">${errs.active}</p>`}`}<//>`}`;
}

/* ---------- CSV import ---------- */
const COLS = { sections: 'term, code, section, days, start, end, room, instructor, difficulty, capacity, enrolled', catalog: 'code, name, credits, prerequisites, corequisites, year, difficulty, notes, name_en' };
function Import({ reload }) {
  const [kind, setKind] = useState('sections'), [csv, setCsv] = useState(null), [res, setRes] = useState(null), [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const send = async (text, commit, k = kind) => {
    setBusy(true); setErr('');
    try { const r = await api('POST', 'admin/import', { kind: k, csv: text, commit }); if (commit) { toast(t('imp_done', r)); setRes(null); setCsv(null); await reload(); } else setRes(r); } catch (e) { setRes(null); setErr(errText(e)); } finally { setBusy(false); }
  };
  const choose = async (e) => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; if (f.size > 3e6) return setErr(t('e_csv_large')); const text = await f.text(); setCsv({ name: f.name, text }); send(text, false); };
  return html`<h1>${t('ad_import')}</h1><section class="panel"><h2 id="ik">${t('imp_kind')}</h2><div class="choices two" role="radiogroup" aria-labelledby="ik">${['sections', 'catalog'].map((k) => html`<label class="choice"><input type="radio" name="kind" checked=${kind === k} onChange=${() => { setKind(k); setRes(null); setCsv(null); setErr(''); }} /><span>${t('imp_' + k)}</span></label>`)}</div>
    <p class="muted">${t('imp_cols')}: <code dir="ltr">${COLS[kind]}</code></p><label class="btn"><input type="file" class="sr" accept=".csv" disabled=${busy} onChange=${choose} /><${Icon} n="upload" />${t('imp_file')}</label>${csv && html` <bdi>${csv.name}</bdi>`}${err && html`<p class="err box" role="alert">${err}</p>`}
    ${res && html`<div class="preview"><p><b>${t('imp_preview', { ...res, n: res.problem_count })}</b></p>${res.problems.length > 0 && html`<p class="muted">${t('imp_skip')}</p><ul class="alerts">${res.problems.map((p) => html`<li class="mid"><${Icon} n="alert" /><span>${t('imp_line', p)}: <bdi>${p.code || '—'}</bdi> ${errText({ code: p.error, data: p })}</span></li>`)}</ul>`}<button type="button" class="btn primary" disabled=${busy || res.created + res.updated === 0} onClick=${() => send(csv.text, true)}>${t('imp_apply')}</button></div>`}</section>`;
}

/* ---------- Students and audit ---------- */
function Students({ data }) {
  return html`<h1>${t('ad_students')}</h1><p class="muted">${t('stu_note')}</p><div class="panel scroll">${!data.students.length ? html`<p class="empty">${t('no_students')}</p>` : html`<table><thead><tr><th>${t('anon_id')}</th><th>${t('major')}</th><th>${t('stage')}</th></tr></thead><tbody>${data.students.map((s) => html`<tr><td><bdi>${s.anonymized_id}</bdi></td><td>${t(s.major)}</td><td>${t('sg_' + s.stage)}</td></tr>`)}</tbody></table>`}</div>`;
}
function Audit({ data }) {
  const detail = (d) => [d.fields?.length && d.fields.join(', '), d.major && t(d.major), d.created !== undefined && `+${d.created} / ~${d.updated}`].filter(Boolean).join(' · ');
  return html`<h1>${t('ad_audit')}</h1><div class="panel scroll"><table><thead><tr><th>${t('au_when')}</th><th>${t('au_who')}</th><th>${t('au_what')}</th><th>${t('au_on')}</th></tr></thead><tbody>${data.audit.map((a) => html`<tr key=${a.id}><td>${fmtDate(a.at)}</td><td><bdi>${a.actor}</bdi></td><td>${t('au_' + a.action)}</td><td><bdi>${a.target}</bdi>${detail(a.detail) && html`<br /><span class="muted">${detail(a.detail)}</span>`}</td></tr>`)}</tbody></table></div>`;
}
