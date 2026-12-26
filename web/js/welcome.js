import { html, useState, useEffect } from '../vendor/preact-htm.js';
import { MAJORS } from '../core/engine.js';
import { t, getLang } from './i18n.js';
import { api } from './client.js';
import { Icon, Busy, Field, confirmBox, toast, useAction } from './ui.js';
import { navigate } from './main.js';
import { Robot } from './robot.js';

const NAME_IDEAS = { ar: ['سند', 'نور', 'رفيق', 'ذكي', 'مرشد'], en: ['Sanad', 'Nour', 'Buddy', 'Robo', 'Atlas'] };
export const firstName = (user) => (user.display_name || '').trim().split(/\s+/)[0] || '';
export const botName = (user) => user.assistant_name || t('bot_default');

// First page after a student signs in: who they are, their major, a name for their assistant, then the chat.
export function WelcomePage({ user, setUser }) {
  const [st, setSt] = useState(null), [name, setName] = useState(user.assistant_name || ''), [err, setErr] = useState('');
  useEffect(() => { api('GET', 'student/state').then(setSt).catch(() => setSt(false)); }, []);
  const [saveName, saving] = useAction(async (value) => {
    const r = await api('PATCH', 'me', { assistant_name: value });
    setUser({ ...user, ...r.user }); setErr(''); toast(t('bot_named', { name: r.user.assistant_name }));
    return r.user;
  });
  const [changeMajor, changing] = useAction(async (m) => {
    if (m === user.major || (st?.offer && !(await confirmBox(t('major_change'), t('continue'))))) return;
    setSt(await api('PUT', 'student/major', { major: m })); setUser({ ...user, major: m });
  });
  const start = async () => {
    const value = (name || '').trim() || t('bot_default');
    if (value.length < 2) return setErr(t('e_assistant_name'));
    if (value !== user.assistant_name && !(await saveName(value))) return;
    navigate('/assistant');
  };
  const first = firstName(user), s = st?.summary;

  return html`<main class="wrap welcome">
    <section class="welcome-hero">
      <${Robot} size=${132} mood="wave" />
      <div class="welcome-text">
        <p class="eyebrow">${t('uni')}</p>
        <h1>${first ? t('welcome_name', { name: first }) : t('welcome_plain')}</h1>
        <p class="welcome-major"><${Icon} n="book" />${user.major ? t(user.major) : t('e_major_required')}</p>
        <p class="muted">${t('welcome_sub', { bot: botName(user) })}</p>
      </div>
    </section>

    ${st === null ? html`<${Busy} />` : st && html`<section class="tiles">${st.plan
      ? html`<div class="tile"><span>${t('gpa')}</span><b>${s.gpa === null ? '—' : s.gpa.toFixed(2)}</b><small>${t('st_' + st.standing)}</small></div>
        <div class="tile"><span>${t('hours_done')}</span><b>${s.completed_hours}</b><small>${st.remaining_hours !== null ? t('hours_left_n', { n: st.remaining_hours }) : ''}</small></div>
        <div class="tile"><span>${t('load_allowed')}</span><b><bdi dir="ltr">${st.limits.min === st.limits.max ? st.limits.max : `${st.limits.min}–${st.limits.max}`}</bdi></b><small>${t('hours_unit')}</small></div>
        ${st.offer?.decision && html`<div class="tile good"><span>${t('nav_my_schedule')}</span><b><${Icon} n="check" size=${26} /></b><small>${t('k_' + st.offer.decision.key)}</small></div>`}`
      : html`<div class="tile wide"><span>${t('welcome_no_plan')}</span><small>${t('welcome_no_plan_sub')}</small></div>`}</section>`}

    <div class="welcome-grid">
      <section class="panel"><h2 id="wm">${t('major_q')}</h2>
        <div class="choices two" role="radiogroup" aria-labelledby="wm">${MAJORS.map((m) => html`<label class="choice"><input type="radio" name="major" checked=${user.major === m} disabled=${changing} onClick=${(e) => { if (m !== user.major) { e.preventDefault(); changeMajor(m); } }} /><span>${t(m)}</span></label>`)}</div></section>
      <section class="panel"><h2>${t('bot_name_q')}</h2><p class="muted">${t('bot_name_help')}</p>
        <${Field} label=${t('bot_name')} error=${err}><input maxlength="24" dir="auto" placeholder=${t('bot_default')} value=${name} onInput=${(e) => { setName(e.target.value); setErr(''); }} /><//>
        <div class="row">${NAME_IDEAS[getLang()].map((n) => html`<button type="button" class="chip" aria-pressed=${name === n} onClick=${() => setName(n)}>${n}</button>`)}</div></section>
    </div>

    <div class="row welcome-go"><button type="button" class="btn primary big" disabled=${saving} onClick=${start}><${Icon} n="spark" />${t('welcome_start', { bot: (name || '').trim() || botName(user) })}</button>
      ${st?.offer?.decision && html`<button type="button" class="btn" onClick=${() => navigate('/my-schedule')}><${Icon} n="calendar" />${t('nav_my_schedule')}</button>`}</div>
  </main>`;
}
