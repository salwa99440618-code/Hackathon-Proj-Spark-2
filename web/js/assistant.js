import { html, useState, useEffect, useRef } from '../vendor/preact-htm.js';
import { MAJORS } from '../core/engine.js';
import { t, pick, fmtDate, errText } from './i18n.js';
import { api } from './client.js';
import { Icon, Badge, Busy, Field, confirmBox, toast, toastErr, useAction, saveFile } from './ui.js';
import { navigate } from './main.js';
import { readTranscript, isImage, ReadError } from './upload.js';
import { exportPdf, icsText } from './export.js';
import { nameOf, PolicyBadges, ConflictBadge, WeekGrid, statusOf } from './schedule.js';
import { Robot } from './robot.js';
import { firstName, botName } from './welcome.js';

const QUICK = ['chat_q_upload', 'chat_q_gpa', 'chat_q_suggest', 'chat_q_free', 'chat_q_15', 'chat_q_helper', 'chat_q_approve'];

// The student's assistant: a profile with their figures on top, the conversation below.
export function AssistantPage({ user, setUser }) {
  const [messages, setMessages] = useState(null), [st, setSt] = useState(null), [cat, setCat] = useState(null);
  const [text, setText] = useState(''), [sending, setSending] = useState(false), [reading, setReading] = useState(''), [mode, setMode] = useState(null), [failed, setFailed] = useState(false);
  const box = useRef(), file = useRef();
  const load = async () => {
    setFailed(false);
    try { const [c, s, k] = await Promise.all([api('GET', 'student/chat'), api('GET', 'student/state'), api('GET', 'catalog')]); setMessages(c.messages); setSt(s); setCat(k); } catch (e) { setFailed(true); toastErr(e); }
  };
  useEffect(() => { load(); }, []);
  // The conversation scrolls inside its own box, so the profile and figures above stay in view.
  useEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight; }, [messages, sending, st]);

  const send = async (raw) => {
    const said = (raw ?? text).trim();
    if (!said || sending) return;
    setText(''); setSending(true);
    setMessages((m) => [...m, { role: 'user', text: said, at: Date.now() }]);
    try { const r = await api('POST', 'student/chat', { text: said }); setMessages(r.messages); setSt(r.state); setMode(r.assistant); }
    catch (e) { toastErr(e); setMessages((m) => m.slice(0, -1)); setText(said); }
    finally { setSending(false); }
  };
  // Records an action taken with a button, so the conversation shows it like any other turn.
  const note = async (userText, botText, show) => { const r = await api('POST', 'student/assistant/log', { user: userText, assistant: botText, show }); setMessages(r.messages); setSt(r.state); };

  const upload = async (f) => {
    if (!f || reading) return;
    if (st.plan && !(await confirmBox(t('replace_q'), t('continue')))) return;
    setReading(t(isImage(f) ? 'reading_image' : 'reading'));
    try {
      const data = await readTranscript(f);
      setSt(await api('PUT', 'student/plan', data)); // the figures on top update right away
      toast(t(data.source === 'image' ? 'read_image_ok' : 'read_ok', { n: data.rows.length }));
      setReading('');
      await send(t('chat_uploaded_msg'));
    } catch (e) { if (e instanceof ReadError) toast(t(e.message), 'bad'); else toastErr(e); }
    finally { setReading(''); if (file.current) file.current.value = ''; }
  };
  const [approve, approving] = useAction(async (s) => {
    const name = t('k_' + s.key);
    setSt(await api('POST', 'student/decision', { key: s.key }));
    await note(t('chat_approved_user', { name }), t('chat_approved_bot', { name, credits: s.eval.credits }), 'approved');
  });
  const [changeMajor, changing] = useAction(async (m) => {
    if (m === user.major || (st.offer && !(await confirmBox(t('major_change'), t('continue'))))) return;
    setSt(await api('PUT', 'student/major', { major: m })); setUser({ ...user, major: m });
  });
  const [clear] = useAction(async () => { if (await confirmBox(t('chat_clear_q'), t('chat_clear'), true)) setMessages((await api('DELETE', 'student/chat')).messages); });

  if (failed) return html`<main class="wrap empty"><button type="button" class="btn primary" onClick=${load}>${t('retry')}</button></main>`;
  if (!messages || !st || !cat) return html`<${Busy} />`;

  const bot = botName(user), first = firstName(user);
  // Only the newest assistant message carries its panel; older ones stay plain text.
  const lastBot = messages.map((m) => m.role).lastIndexOf('assistant');
  const widget = (show) => {
    if (show === 'upload') return html`<${UploadBox} reading=${reading} onFile=${upload} />`;
    if (show === 'schedules' || show === 'decide') return html`<${ScheduleCards} st=${st} cat=${cat} busy=${approving} onApprove=${approve} onHelper=${() => send(t('chat_q_helper'))} ask=${true} />`;
    if (show === 'helper') return html`<${HelperForm} st=${st} onSent=${async () => note(t('chat_helper_user'), t('chat_helper_bot'), null)} />`;
    if (show === 'approved') return html`<${ApprovedCard} st=${st} />`;
    return null;
  };
  const initial = (first || user.username || '?').trim().charAt(0).toUpperCase();

  return html`<main class="wrap chat-page">
    <section class="assist-head">
      <div class="assist-id">
        <${Robot} size=${68} mood=${sending ? 'think' : 'idle'} label=${bot} />
        <div class="assist-who"><p class="eyebrow">${t('nav_assistant')}</p><h1>${bot}</h1>
          <p class="muted">${first ? t('assist_for', { name: first }) + ' · ' : ''}<label class="inline-select"><span class="sr">${t('major')}</span><select value=${user.major || ''} disabled=${changing} onChange=${(e) => changeMajor(e.target.value)}>${MAJORS.map((m) => html`<option value=${m}>${t(m)}</option>`)}</select></label></p></div>
        <div class="assist-actions">${mode && html`<${Badge} kind=${mode === 'ai' ? 'good' : 'warn'} icon=${mode === 'ai' ? 'spark' : 'info'} title=${t(mode === 'ai' ? 'chat_mode_ai' : 'chat_mode_rules')}>${t(mode === 'ai' ? 'chat_mode_ai_short' : 'chat_mode_rules_short')}<//>`}
          ${messages.length > 0 && html`<button type="button" class="btn small" onClick=${clear}>${t('chat_clear')}</button>`}</div>
      </div>
      <${StatsTiles} st=${st} cat=${cat} user=${user} onUpload=${() => file.current?.click()} reading=${reading} />
      ${st.review && html`<${ReviewCard} st=${st} />`}
    </section>

    <section class="chat panel" aria-live="polite" ref=${box}>
      <${Bubble} who="bot" bot=${bot}><p>${first ? t('chat_hello_named', { name: first, bot }) : t('chat_hello_bot', { bot })}</p>${!st.plan && !messages.length && html`<${UploadBox} reading=${reading} onFile=${upload} />`}<//>
      ${messages.map((m, i) => html`<${Bubble} key=${i} who=${m.role === 'user' ? 'me' : 'bot'} bot=${bot} initial=${initial}><p dir="auto">${m.text}</p>${i === lastBot && m.show && widget(m.show)}<//>`)}
      ${sending && html`<${Bubble} who="bot" bot=${bot} thinking=${true}><p class="dots" aria-label=${t('chat_typing')}><i></i><i></i><i></i></p><//>`}
    </section>
    <div class="quick">${QUICK.map((k) => html`<button type="button" class="chip" disabled=${sending} onClick=${() => (k === 'chat_q_upload' ? file.current?.click() : send(t(k)))}>${t(k)}</button>`)}</div>
    <form class="composer" onSubmit=${(e) => { e.preventDefault(); send(); }}>
      <input ref=${file} type="file" class="sr" accept=".pdf,.png,.jpg,.jpeg,.webp,.csv" onChange=${(e) => upload(e.target.files[0])} />
      <button type="button" class="btn-icon" aria-label=${t('chat_attach')} title=${t('chat_attach')} disabled=${!!reading} onClick=${() => file.current?.click()}><${Icon} n="upload" /></button>
      <input class="grow" dir="auto" maxlength="2000" placeholder=${t('chat_ph_bot', { bot })} aria-label=${t('chat_ph_bot', { bot })} value=${text} onInput=${(e) => setText(e.target.value)} />
      <button class="btn primary" disabled=${sending || !text.trim()} aria-label=${t('chat_send')}><${Icon} n="send" /><span class="hide-sm">${t('chat_send')}</span></button>
    </form>
    ${reading && html`<${Busy} text=${reading} />`}
  </main>`;
}

function Bubble({ who, bot, initial, thinking, children }) {
  return html`<div class="msg ${who}">${who === 'bot' ? html`<span class="avatar"><${Robot} size=${34} mood=${thinking ? 'think' : 'idle'} /></span>` : html`<span class="avatar me" aria-hidden="true">${initial}</span>`}
    <div class="bubble">${who === 'bot' && html`<span class="who-name">${bot}</span>`}${children}</div></div>`;
}

// GPA, hours done and left, and the allowed load; shown as soon as a plan is uploaded.
function StatsTiles({ st, cat, user, onUpload, reading }) {
  if (!st.plan) {
    return html`<div class="tiles"><button type="button" class="tile wide action" disabled=${!!reading} onClick=${onUpload}><${Icon} n="upload" size=${26} /><span><b>${t('tile_upload')}</b><small>${t('tile_upload_sub')}</small></span></button></div>`;
  }
  const s = st.summary, total = cat.curricula.find((c) => c.major === user.major && c.active)?.total_hours;
  const pct = (v, max) => Math.max(0, Math.min(100, (v / max) * 100)) + '%';
  const bad = new Set(st.file_errors.map((e) => e.row)).size;
  return html`<div class="tiles">
      <div class="tile ${st.standing === 'probation' ? 'bad' : ''}"><span>${t('gpa')}</span><b>${s.gpa === null ? '—' : s.gpa.toFixed(2)}</b>
        <i class="meter"><em style=${{ inlineSize: pct(s.gpa || 0, 4) }}></em></i><small>${t('st_' + st.standing)}</small></div>
      <div class="tile"><span>${t('hours_done')}</span><b>${s.completed_hours}${total ? html`<small class="of"> / ${total}</small>` : ''}</b>
        ${total && html`<i class="meter"><em style=${{ inlineSize: pct(s.completed_hours, total) }}></em></i>`}<small>${st.remaining_hours !== null ? t('hours_left_n', { n: st.remaining_hours }) : t('hours_unit')}</small></div>
      <div class="tile"><span>${t('load_allowed')}</span><b><bdi dir="ltr">${st.limits.min === st.limits.max ? st.limits.max : `${st.limits.min}–${st.limits.max}`}</bdi></b><small>${st.limits.graduating ? t('tile_graduating') : st.limits.probation ? t('st_probation') : t('hours_unit')}</small></div>
      <div class="tile"><span>${t('nav_my_schedule')}</span><b>${st.offer?.decision ? html`<${Icon} n="check" size=${26} />` : '—'}</b><small>${st.offer?.decision ? t('k_' + st.offer.decision.key) : t('tile_not_yet')}</small></div>
    </div>
    ${bad > 0 && html`<p class="note"><${Icon} n="alert" /><span>${t('tile_rows_skipped', { n: bad })}</span></p>`}`;
}

function ReviewCard({ st }) {
  const r = st.review;
  return html`<div class="review-card ${r.status}"><${Icon} n="chat" /><div><b>${t(r.status === 'replied' ? 'review_replied' : 'review_open')}</b>
    ${r.reply && html`<p dir="auto">${r.reply.text}</p>${r.reply.recommended && html`<${Badge} kind="star" icon="star">${t('advisor_pick')}: ${t('k_' + r.reply.recommended)}<//>`}`}</div></div>`;
}

function UploadBox({ reading, onFile }) {
  const input = useRef(), [over, setOver] = useState(false);
  return html`<label class="drop small ${over ? 'over' : ''}" onDragOver=${(e) => { e.preventDefault(); setOver(true); }} onDragLeave=${() => setOver(false)} onDrop=${(e) => { e.preventDefault(); setOver(false); onFile(e.dataTransfer.files[0]); }}>
    <input ref=${input} type="file" class="sr" accept=".pdf,.png,.jpg,.jpeg,.webp,.csv" disabled=${!!reading} onChange=${(e) => onFile(e.target.files[0])} />
    ${reading ? html`<${Busy} text=${reading} />` : html`<${Icon} n="upload" size=${24} /><b>${t('upload_cta')}</b><span class="muted">${t('upload_types')}</span>`}</label>`;
}

// The three suggestions, each with its courses and an approve button; then the advisor-or-approve question.
function ScheduleCards({ st, cat, busy, onApprove, onHelper, ask }) {
  const list = st.offer?.schedules || [];
  if (!list.length) return null;
  const decided = st.offer.decision?.key, sum = st.summary, total = cat.curricula.find((c) => c.major === st.user.major && c.active)?.total_hours;
  const p = st.offer.prefs || {}, conds = [
    p.target && t('credits_n', { n: p.target }),
    ...(p.avoid_days || []).map((d) => t('chat_free_day', { day: t(d) })),
    p.earliest && t('chat_after', { time: p.earliest }), p.latest && t('chat_before', { time: p.latest }),
    ...(p.include || []).map((c) => '+ ' + nameOf(cat.courses, c)), ...(p.exclude || []).map((c) => '− ' + nameOf(cat.courses, c)),
  ].filter(Boolean);
  return html`<div class="chat-cards">
    <dl class="chat-stats"><div><dt>${t('gpa')}</dt><dd>${sum.gpa === null ? '—' : sum.gpa.toFixed(2)}</dd></div><div><dt>${t('hours_done')}</dt><dd>${total ? t('hours_of', { n: sum.completed_hours, total }) : sum.completed_hours}</dd></div>${st.remaining_hours !== null && st.remaining_hours !== undefined && html`<div><dt>${t('chat_remaining')}</dt><dd>${st.remaining_hours}</dd></div>`}<div><dt>${t('load_allowed')}</dt><dd>${st.limits.min === st.limits.max ? t('credits_n', { n: st.limits.max }) : t('load_range', { min: st.limits.min, max: st.limits.max })}</dd></div></dl>
    ${conds.length > 0 && html`<p class="chat-conds"><span class="muted">${t('chat_conditions')}</span> ${conds.map((c) => html`<${Badge}>${c}<//>`)}</p>`}
    ${list.map((s) => {
    const [kind, label] = statusOf(s), wait = s.eval.needs_approval && !s.advisor_approved;
    return html`<article class="ccard ${decided === s.key ? 'on' : ''}" key=${s.key}>
      <div class="row between"><b>${t('k_' + s.key)}</b><${Badge} kind=${kind}>${t(label)}<//></div>
      <p class="ccredits"><b>${s.eval.credits}</b> ${t('hours_unit')} · ${s.eval.days.map((d) => t(d)).join(' · ')}</p>
      <${ConflictBadge} ev=${s.eval} />
      <ul class="ccourses">${s.sections.map((x) => html`<li><span>${nameOf(cat.courses, x.code)}</span><span class="muted">${x.days.map((d) => t(d)).join(' ')} <bdi dir="ltr">${x.start}–${x.end}</bdi></span></li>`)}</ul>
      ${s.eval.checks.some((c) => c.status === 'block' || c.status === 'warn') && html`<${PolicyBadges} checks=${s.eval.checks.filter((c) => c.status === 'block' || c.status === 'warn')} courses=${cat.courses} />`}
      ${decided === s.key ? html`<${Badge} kind="good" icon="check">${t('approved')}<//>` : html`<button type="button" class="btn primary small" disabled=${busy || s.eval.blocked || wait} title=${s.eval.blocked ? t('e_schedule_blocked') : wait ? t('e_overload_needs_approval') : ''} onClick=${() => onApprove(s)}><${Icon} n="check" />${t('chat_approve_this')}</button>`}
    </article>`;
  })}
  ${ask && !decided && html`<div class="chat-ask"><p>${t('chat_decide_q')}</p><div class="row"><button type="button" class="btn" onClick=${onHelper}><${Icon} n="chat" />${t('chat_yes_helper')}</button><span class="muted">${t('chat_no_approve')}</span></div></div>`}</div>`;
}

function HelperForm({ st, onSent }) {
  const [q, setQ] = useState(''), [pref, setPref] = useState(''), [err, setErr] = useState(''), [done, setDone] = useState(false);
  const [send, busy] = useAction(async () => {
    if (q.trim().length < 5) return setErr(t('e_question_required'));
    try { await api('POST', 'student/review', { question: q, preferred: pref }); } catch (e) { setErr(errText(e)); return; }
    setDone(true); toast(t('review_sent')); await onSent();
  });
  if (!st.offer?.schedules.length) return null;
  if (done || st.review?.status === 'open') return html`<p class="note"><${Icon} n="info" /><span>${t('review_open')}</span></p>`;
  return html`<div class="chat-form"><${Field} label=${t('question')} error=${err}><textarea rows="3" maxlength="1000" placeholder=${t('question_ph')} value=${q} onInput=${(e) => { setQ(e.target.value); setErr(''); }}></textarea><//>
    <${Field} label=${t('preferred')}><select value=${pref} onChange=${(e) => setPref(e.target.value)}><option value="">${t('no_pref')}</option>${st.offer.schedules.map((s) => html`<option value=${s.key}>${t('k_' + s.key)}</option>`)}</select><//>
    <button type="button" class="btn primary" disabled=${busy} onClick=${send}>${t('send')}</button></div>`;
}

function ApprovedCard({ st }) {
  const s = st.offer?.schedules.find((x) => x.key === st.offer.decision?.key);
  if (!s) return null;
  return html`<div class="chat-ask"><p><${Badge} kind="good" icon="check">${t('k_' + s.key)} · ${t('credits_n', { n: s.eval.credits })}<//></p><button type="button" class="btn primary" onClick=${() => navigate('/my-schedule')}><${Icon} n="calendar" />${t('chat_open_my')}</button></div>`;
}

/* ---------- My approved schedule ---------- */
export function MySchedule() {
  const [st, setSt] = useState(null), [cat, setCat] = useState(null), [start, setStart] = useState(''), [startErr, setStartErr] = useState('');
  const [load, loading] = useAction(async () => { const [s, c] = await Promise.all([api('GET', 'student/state'), api('GET', 'catalog')]); setSt(s); setCat(c); });
  useEffect(() => { load(); }, []);
  const [pdf, busy] = useAction(async () => { await exportPdf({ schedule, courses: cat.courses, user: st.user, summary: st.summary, term: st.offer.term, decision: st.offer.decision }); toast(t('pdf_done')); });
  if (!st || !cat) return loading ? html`<${Busy} />` : html`<main class="wrap empty"><button type="button" class="btn primary" onClick=${load}>${t('retry')}</button></main>`;
  const schedule = st.offer?.schedules.find((x) => x.key === st.offer.decision?.key);
  if (!schedule) return html`<main class="wrap narrow"><h1>${t('my_title')}</h1><div class="panel empty"><${Robot} size=${84} /><p>${t('my_empty')}</p><button type="button" class="btn primary" onClick=${() => navigate('/assistant')}><${Icon} n="spark" />${t('my_go_chat')}</button></div></main>`;
  const ics = () => {
    if (!start) { setStartErr(t('e_required')); document.getElementById('term-start')?.focus(); return; }
    const { text, weeks } = icsText(schedule.sections, cat.courses, start, st.offer.term);
    saveFile(`schedule-${st.offer.term}.ics`, text, 'text/calendar;charset=utf-8'); toast(t('ics_done', { n: weeks }));
  };
  return html`<main class="wrap"><h1>${t('my_title')}</h1>
    <section class="panel done"><div class="row between"><div><h2>${t('k_' + schedule.key)} · ${st.offer.term}</h2><p class="muted">${t('credits_n', { n: schedule.eval.credits })} · ${t('days_n', { n: schedule.eval.days.length })} · ${t('approved_at', { date: fmtDate(st.offer.decision.at) })}</p></div><${ConflictBadge} ev=${schedule.eval} /></div>
      <${WeekGrid} schedule=${schedule} courses=${cat.courses} />
      <div class="scroll"><table><thead><tr><th>${t('code')}</th><th>${t('course')}</th><th>${t('credits')}</th><th>${t('section')}</th><th>${t('time')}</th><th>${t('room')}</th><th>${t('instructor')}</th></tr></thead>
        <tbody>${schedule.sections.map((s) => html`<tr><td><bdi>${s.code}</bdi></td><td>${pick(cat.courses[s.code])}</td><td>${cat.courses[s.code]?.credits}</td><td>${s.section}</td><td>${s.days.map((d) => t(d)).join(' ')} <bdi class="nw">${s.start}–${s.end}</bdi></td><td>${s.room || t('tba')}</td><td>${s.instructor || t('tba')}</td></tr>`)}</tbody></table></div>
      <div class="note"><${Icon} n="info" /><span>${t('not_final')}</span></div></section>
    <section class="panel"><h2>${t('export')}</h2><div class="row"><button type="button" class="btn" disabled=${busy} onClick=${pdf}>${t('export_pdf')}</button><button type="button" class="btn" onClick=${() => print()}>${t('print')}</button></div>
      <div class="ics"><div class="field"><label for="term-start">${t('term_start')}</label><input id="term-start" type="date" value=${start} aria-invalid=${startErr ? 'true' : undefined} onInput=${(e) => { setStart(e.target.value); setStartErr(''); }} />${startErr && html`<p class="err" role="alert">${startErr}</p>`}</div><button type="button" class="btn" onClick=${ics}><${Icon} n="calendar" />${t('export_ics')}</button></div><p class="hint">${t('term_start_help')}</p></section></main>`;
}
