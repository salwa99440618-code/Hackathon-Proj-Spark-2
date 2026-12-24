import { html, useState, useEffect } from '../vendor/preact-htm.js';
import { t, fmtDate, errText } from './i18n.js';
import { api } from './client.js';
import { Icon, Badge, Busy, Field, toast, toastErr, useAction } from './ui.js';
import { nameOf, checkText, PolicyBadges, ConflictBadge, ConflictList, WeekGrid, mismatchText } from './schedule.js';

export function HelperDashboard({ user }) {
  const [items, setItems] = useState(null), [courses, setCourses] = useState(null), [id, setId] = useState(null);
  const [load, busy] = useAction(async () => {
    const [inbox, cat] = await Promise.all([api('GET', 'helper/inbox'), courses ? { courses } : api('GET', 'catalog')]);
    setItems(inbox.items); setCourses(cat.courses);
  });
  useEffect(() => { load(); }, []);
  if (!items) return busy ? html`<${Busy} />` : html`<main class="wrap empty"><button type="button" class="btn primary" onClick=${load}>${t('retry')}</button></main>`;
  const item = items.find((x) => x.id === id);
  return html`<main class="wrap"><div class="row between"><div><h1>${t('h_title')}</h1><p class="muted">${t('h_scope', { major: t(user.major) })}</p></div><button type="button" class="btn" disabled=${busy} onClick=${load}>${t('refresh')}</button></div>
    ${!items.length ? html`<div class="panel empty"><h2>${t('h_empty')}</h2><p>${t('h_empty_sub')}</p></div>` : html`<div class="inbox ${item ? 'has-item' : ''}">
      <ul class="inbox-list">${items.map((r) => html`<li><button type="button" aria-pressed=${r.id === id} onClick=${() => { setId(r.id); scrollTo(0, 0); }}><span class="row between"><b><bdi>${r.anonymized_id}</bdi></b><${Badge} kind=${r.status === 'open' ? 'warn' : 'good'}>${t(r.status === 'open' ? 'h_open' : 'h_replied')}<//></span>
        <span class="clip">${r.question}</span><span class="muted">${t('gpa')} ${r.gpa ?? '—'} · ${fmtDate(r.at)}</span></button></li>`)}</ul>
      ${item ? html`<${Request} key=${item.id} item=${item} courses=${courses} onBack=${() => setId(null)} onSaved=${(x) => setItems(items.map((i) => (i.id === x.id ? x : i)))} />` : html`<div class="panel empty">${t('h_pick')}</div>`}</div>`}</main>`;
}

function Request({ item, courses, onBack, onSaved }) {
  const [view, setView] = useState(item.reply?.recommended || item.preferred || item.schedules[0].key);
  const [text, setText] = useState(item.reply?.text || ''), [rec, setRec] = useState(!!item.reply?.recommended), [key, setKey] = useState(item.reply?.recommended || ''), [errs, setErrs] = useState({}), [busy, setBusy] = useState(false);
  const s = item.schedules.find((x) => x.key === view), chosen = item.schedules.find((x) => x.key === key);
  const send = async (e) => {
    e.preventDefault(); setErrs({});
    if (text.trim().length < 2) return setErrs({ text: t('e_required') });
    setBusy(true);
    try { onSaved((await api('POST', `helper/reviews/${item.id}/reply`, { text, recommended: rec, schedule_key: key })).item); toast(t('h_sent')); }
    catch (x) { if (x.field) setErrs({ [x.field]: errText(x) }); else toastErr(x); } finally { setBusy(false); }
  };
  return html`<div class="request"><button type="button" class="link back" onClick=${onBack}>${t('back_inbox')}</button>
    <section class="panel"><h2><bdi>${item.anonymized_id}</bdi></h2><dl class="facts"><div><dt>${t('gpa')}</dt><dd>${item.gpa ?? '—'}</dd></div><div><dt>${t('standing')}</dt><dd>${t('st_' + item.standing)}</dd></div><div><dt>${t('hours_done')}</dt><dd>${item.completed_hours}</dd></div><div><dt>${t('term')}</dt><dd>${item.term}</dd></div></dl>
      <h3>${t('h_question')}</h3><blockquote dir="auto">${item.question}</blockquote>${item.preferred && html`<p class="muted">${t('h_pref', { s: t('k_' + item.preferred) })}</p>`}
      <div class="split"><div><h3>${t('h_mism')}</h3>${item.mismatch_alerts.length ? html`<ul class="alerts">${item.mismatch_alerts.map((m) => html`<li class="mid"><${Icon} n="alert" />${mismatchText(m, courses)}</li>`)}</ul>` : html`<p class="muted">${t('h_none')}</p>`}</div>
        <div><h3>${t('h_viol')}</h3>${item.policy_violations.length ? html`<ul class="alerts">${item.policy_violations.map((v) => html`<li class=${v.status === 'block' ? 'high' : 'mid'}><${Icon} n="alert" /><span><b>${t('k_' + v.schedule)}:</b> ${checkText(v, courses)}</span></li>`)}</ul>` : html`<p class="muted">${t('h_none')}</p>`}</div></div></section>
    <section class="panel"><div class="seg wide" role="group">${item.schedules.map((x) => html`<button type="button" aria-pressed=${x.key === view} onClick=${() => setView(x.key)}>${t('k_' + x.key)} · ${x.eval.credits}</button>`)}</div>
      <p><${ConflictBadge} ev=${s.eval} /></p><${PolicyBadges} checks=${s.eval.checks} courses=${courses} /><${ConflictList} ev=${s.eval} courses=${courses} /><${WeekGrid} schedule=${s} courses=${courses} />
      <ul class="secs plain">${s.sections.map((x) => html`<li><div><b>${nameOf(courses, x.code)}</b><span class="muted"><bdi>${x.code}</bdi> · ${t('section')} ${x.section}</span></div><div>${x.days.map((d) => t(d)).join(' · ')} <bdi>${x.start}–${x.end}</bdi></div></li>`)}</ul></section>
    <form class="panel" onSubmit=${send} noValidate><${Field} label=${t('h_reply')} error=${errs.text}><textarea rows="5" maxlength="2000" value=${text} onInput=${(e) => { setText(e.target.value); setErrs({}); }}></textarea><//>
      <label class="switch"><input type="checkbox" role="switch" checked=${rec} onChange=${(e) => { setRec(e.target.checked); if (e.target.checked && !key && !s.eval.blocked) setKey(view); setErrs({}); }} /><i></i><span><b>${t('h_rec')}</b><small class="muted">${t('h_rec_help')}</small></span></label>
      ${rec && html`<div class="choices three">${item.schedules.map((x) => html`<label class="choice ${x.eval.blocked ? 'off' : ''}"><input type="radio" name="rec" checked=${key === x.key} disabled=${x.eval.blocked} onChange=${() => { setKey(x.key); setErrs({}); }} /><span>${t('k_' + x.key)}</span></label>`)}</div>`}
      ${errs.schedule_key && html`<p class="err" role="alert">${errs.schedule_key}</p>`}${rec && chosen?.eval.needs_approval && html`<div class="note"><${Icon} n="alert" /><span>${t('h_overload')}</span></div>`}
      <button class="btn primary" disabled=${busy}>${t(item.reply ? 'h_update' : 'h_send')}</button></form></div>`;
}
