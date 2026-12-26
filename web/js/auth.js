import { html, useState, useEffect } from '../vendor/preact-htm.js';
import { t, errText, getLang } from './i18n.js';
import { api } from './client.js';
import { Field, Password, Icon, toast, toastErr } from './ui.js';
import { navigate } from './main.js';
import { MAJORS, strongPassword } from '../core/engine.js';

const ROLES = ['student', 'admin', 'helper'];
const isEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s);

// Same rules as the server, so mistakes show before a request is made.
function validate(v, fields) {
  const e = {};
  for (const f of fields) {
    const x = (v[f] || '').trim();
    if (f === 'university_id') { if (!/^\d{7}$/.test(x)) e[f] = t('e_university_id'); }
    else if (f === 'email') { if (!isEmail(x)) e[f] = t('e_email'); }
    else if (f === 'employee_id') { if (!/^[\w-]{3,20}$/.test(x)) e[f] = t('e_employee_id'); }
    else if (f === 'major') { if (!x) e[f] = t('e_major_required'); }
    else if (f === 'new_password') { const p = v.password || ''; if (p.length < 8) e.password = t('e_password_short'); else if (!strongPassword(p)) e.password = t('e_password_weak'); }
    else if (f === 'confirm') { if (v.confirm !== v.password || !v.confirm) e.confirm = t(v.confirm ? 'e_password_mismatch' : 'e_required'); }
    else if (!v[f]) e[f] = t('e_required');
  }
  return e;
}

function Otp({ pending, onDone, onBack }) {
  const [info, setInfo] = useState(pending), [code, setCode] = useState(''), [err, setErr] = useState(''), [wait, setWait] = useState(30), [busy, setBusy] = useState(false);
  useEffect(() => { if (!wait) return; const id = setTimeout(() => setWait(wait - 1), 1000); return () => clearTimeout(id); }, [wait]);
  const verify = async (e) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(code)) return setErr(t('e_otp_wrong'));
    setBusy(true);
    try { onDone((await api('POST', 'auth/otp/verify', { verify_id: info.verify_id, code })).user); } catch (x) { setErr(errText(x)); } finally { setBusy(false); }
  };
  const resend = async () => {
    try { setInfo({ ...info, ...(await api('POST', 'auth/otp/resend', { verify_id: info.verify_id })) }); setWait(30); setCode(''); setErr(''); toast(t('otp_new')); } catch (x) { setErr(errText(x)); if (x.data?.seconds) setWait(x.data.seconds); }
  };
  return html`<form onSubmit=${verify} noValidate><h2>${t('otp_title')}</h2><p class="muted">${t('otp_sent', { email: info.email })}</p>
    ${info.demo_code && html`<div class="note"><${Icon} n="info" /><span>${t('otp_demo')} <b class="code">${info.demo_code}</b></span></div>`}
    <${Field} label=${t('otp_code')} error=${err}><input class="otp" inputmode="numeric" autocomplete="one-time-code" maxlength="6" dir="ltr" value=${code} onInput=${(e) => { setCode(e.target.value.replace(/\D/g, '').slice(0, 6)); setErr(''); }} /><//>
    <button class="btn primary block" disabled=${busy}>${t('verify')}</button>
    <div class="row between"><button type="button" class="link" disabled=${wait > 0} onClick=${resend}>${wait > 0 ? t('resend_in', { s: wait }) : t('resend')}</button><button type="button" class="link" onClick=${onBack}>${t('change_email')}</button></div></form>`;
}

export function AuthPage({ mode, demo, onLogin }) {
  const q = new URLSearchParams(location.search).get('role');
  const role = ROLES.includes(q) ? q : 'student', signup = mode === 'signup' && role !== 'admin';
  const [method, setMethod] = useState('id'), [v, setV] = useState({}), [errs, setErrs] = useState({}), [formErr, setFormErr] = useState(''), [busy, setBusy] = useState(false), [otp, setOtp] = useState(null), [pending, setPending] = useState(false);
  const go = (m, r) => { setErrs({}); setFormErr(''); setOtp(null); setPending(false); if (r !== role) setV({}); navigate(`/${m}?role=${r}`); };
  const set = (f) => (e) => { setV({ ...v, [f]: e.target.value }); setErrs({ ...errs, [f]: undefined }); setFormErr(''); };
  const idField = role === 'student' ? (method === 'id' ? 'university_id' : 'email') : role === 'helper' ? 'email' : 'identifier';
  const fields = !signup ? [idField, 'password'] : role === 'helper' ? ['full_name', 'email', 'employee_id', 'major', 'new_password', 'confirm'] : [idField, 'major', 'new_password', 'confirm'];

  const submit = async (e) => {
    e?.preventDefault();
    const found = validate(v, fields);
    setErrs(found); setFormErr('');
    if (Object.keys(found).length) { e?.target.querySelector?.(`[name=${Object.keys(found)[0]}]`)?.focus(); return; }
    setBusy(true);
    try {
      if (!signup) onLogin((await api('POST', 'auth/login', { role, method: role === 'student' ? method : undefined, identifier: v[idField], password: v.password })).user);
      else if (role === 'helper') { await api('POST', 'auth/helper-request', v); setPending(true); }
      else if (method === 'id') onLogin((await api('POST', 'auth/signup/id', { ...v, language_pref: getLang() })).user);
      else setOtp({ email: v.email, ...(await api('POST', 'auth/signup/email', { ...v, language_pref: getLang() })) });
    } catch (x) {
      if (x.code === 'pending_approval') setPending(true);
      else if (x.field) setErrs({ [x.field === 'identifier' ? idField : x.field]: errText(x) });
      else setFormErr(errText(x));
      if (pending && x.code === 'pending_approval') toast(t('e_pending_approval'), 'bad');
    } finally { setBusy(false); }
  };
  const demoLogin = async (r) => { setBusy(true); try { onLogin((await api('POST', 'auth/demo', { role: r })).user); } catch (x) { toastErr(x); } finally { setBusy(false); } };

  const input = (f, type = 'text', extra = {}) => html`<${Field} label=${t(f === 'identifier' ? 'email_or_user' : f)} error=${errs[f]} optional=${extra.optional}><input name=${f} type=${type} value=${v[f] || ''} onInput=${set(f)} inputmode=${extra.inputmode} maxlength=${extra.maxlength} autocomplete=${extra.ac} dir=${extra.ltr ? 'ltr' : undefined} /><//>`;
  const pw = (f, ac, hint) => html`<${Field} label=${t(f)} error=${errs[f]} hint=${hint}><${Password} name=${f} value=${v[f] || ''} onInput=${set(f)} autocomplete=${ac} /><//>`;
  const major = html`<${Field} label=${t('major')} error=${errs.major}><select name="major" value=${v.major || ''} onChange=${set('major')}><option value="">${t('choose')}</option>${MAJORS.map((m) => html`<option value=${m}>${t(m)}</option>`)}</select><//>`;

  let body;
  if (pending) body = html`<div class="pending"><${Icon} n="info" size=${28} /><h2>${t('pending_title')}</h2><p>${t('pending_text')}</p><button type="button" class="btn primary" disabled=${busy} onClick=${async () => {
    setBusy(true);
    try { onLogin((await api('POST', 'auth/login', { role: 'helper', identifier: v.email, password: v.password })).user); }
    catch (x) { toast(errText(x), 'bad'); if (x.code !== 'pending_approval' && x.code !== 'network') setPending(false); } finally { setBusy(false); }
  }}>${t('pending_check')}</button><button type="button" class="link" onClick=${() => go('login', 'helper')}>${t('login')}</button></div>`;
  else if (otp) body = html`<${Otp} pending=${otp} onDone=${onLogin} onBack=${() => setOtp(null)} />`;
  else body = html`
    ${role !== 'admin' && html`<div class="seg" role="group">${[['login', t('login')], ['signup', t(role === 'helper' ? 'request_access' : 'signup')]].map(([m, l]) => html`<button type="button" aria-pressed=${(m === 'signup') === signup} onClick=${() => go(m, role)}>${l}</button>`)}</div>`}
    <form onSubmit=${submit} noValidate>
      ${role === 'student' && html`<div class="choices two">${['id', 'email'].map((m) => html`<label class="choice"><input type="radio" name="method" checked=${method === m} onChange=${() => { setMethod(m); setErrs({}); }} /><span>${t('method_' + m)}</span></label>`)}</div>`}
      ${signup && input('full_name', 'text', { ac: 'name', optional: role === 'student' })}
      ${idField === 'university_id' ? input('university_id', 'text', { inputmode: 'numeric', ltr: true, ac: 'username' }) : idField === 'email' ? input('email', 'email', { ltr: true, ac: 'email' }) : input('identifier', 'text', { ltr: true, ac: 'username' })}
      ${signup && role === 'helper' && input('employee_id', 'text', { ltr: true })}
      ${signup && major}
      ${pw('password', signup ? 'new-password' : 'current-password', signup ? t('pw_hint') : '')}
      ${signup && pw('confirm', 'new-password')}
      ${formErr && html`<p class="err box" role="alert">${formErr}</p>`}
      <button class="btn primary block" disabled=${busy}>${t(!signup ? 'login' : role === 'helper' ? 'send_request' : 'signup')}</button>
      ${role === 'admin' && html`<p class="hint">${t('admin_note')}</p>`}
    </form>`;

  return html`<main class="auth">
    <section class="auth-side"><p class="uni">${t('uni')}</p><h1>${t('auth_head')}</h1><p>${t('auth_sub')}</p>
      <div class="motif" aria-hidden="true">${['a', 'b', 'a c', 'b', 'a'].map((c) => html`<div>${c.split(' ').map((x) => html`<i class=${x}></i>`)}</div>`)}</div></section>
    <section class="auth-main"><div class="auth-card">
      <div class="tabs" role="tablist">${ROLES.map((r) => html`<button type="button" role="tab" aria-selected=${r === role} onClick=${() => go(r === 'admin' ? 'login' : mode, r)}>${t('role_' + r)}</button>`)}</div>
      <div class="auth-body">${body}</div>
      ${demo && html`<div class="demo"><p>${t('demo_title')}</p><div>${ROLES.map((r) => html`<button type="button" class="btn" disabled=${busy} onClick=${() => demoLogin(r)}>${t('demo_' + r)}</button>`)}</div></div>`}
    </div></section></main>`;
}
