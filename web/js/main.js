import { html, render, useState, useEffect, useCallback } from '../vendor/preact-htm.js';
import { t, applyLang, getLang, onLang } from './i18n.js';
import { api, boot, getMode, onMode, reconnect, goOffline } from './client.js';
import { Icon, Toasts, ConfirmHost, Busy, toast, toastErr, confirmBox } from './ui.js';
import { AuthPage } from './auth.js';
import { StudentPortal } from './student.js';
import { AdminDashboard } from './admin.js';
import { HelperDashboard } from './helper.js';

const HOME = { student: '/student-portal', admin: '/admin-dashboard', helper: '/helper-dashboard' };
const PAGES = { '/student-portal': ['student', StudentPortal], '/admin-dashboard': ['admin', AdminDashboard], '/helper-dashboard': ['helper', HelperDashboard] };

export function navigate(to, replace) {
  if (to !== location.pathname + location.search) history[replace ? 'replaceState' : 'pushState'](null, '', to);
  dispatchEvent(new PopStateEvent('popstate'));
}

function LangToggle({ onChange }) {
  const l = getLang();
  return html`<div class="lang" role="group" aria-label=${t('set_lang')}>${['ar', 'en'].map((x) => html`<button type="button" lang=${x} aria-pressed=${l === x} onClick=${() => l !== x && onChange(x)}>${x.toUpperCase()}</button>`)}</div>`;
}

function TopBar({ user, onLang: change, onLogout }) {
  const link = (to) => (e) => { e.preventDefault(); navigate(to); };
  return html`<header class="topbar"><div class="wrap">
    <a class="brand" href=${user ? HOME[user.role] : '/login'} onClick=${link(user ? HOME[user.role] : '/login')}><img src="/icon.svg" width="26" height="26" alt="" /><span>${t('app')}</span></a>
    <div class="top-actions">
      ${user && html`<div class="who"><b>${t('role_' + user.role)}</b><bdi>${user.role === 'student' ? user.username : user.anonymized_id}</bdi></div>`}
      <${LangToggle} onChange=${change} />
      ${user && html`<a class="btn-icon" href="/settings" onClick=${link('/settings')} aria-label=${t('settings')} title=${t('settings')}><${Icon} n="gear" /></a>
        <button type="button" class="logout" onClick=${onLogout}><${Icon} n="out" /><span>${t('logout')}</span></button>`}
    </div></div></header>`;
}

function ConnectionBanner({ onUser }) {
  const [mode, set] = useState(getMode());
  useEffect(() => onMode(() => set(getMode())), []);
  if (mode === 'live') return null;
  const again = async () => { try { onUser((await reconnect()).user); toast(t('reconnected')); } catch { toast(t('still_offline'), 'bad'); } };
  const demo = async () => { try { onUser((await goOffline()).user); } catch (e) { toastErr(e); } };
  return html`<div class="offline" role="alert"><div class="wrap"><${Icon} n="alert" /><span>${t(mode === 'mock' ? 'offline_banner' : 'lost_banner')}</span>
    <button type="button" class="btn small" onClick=${again}>${t('reconnect')}</button>${mode === 'lost' && html`<button type="button" class="btn small" onClick=${demo}>${t('use_offline')}</button>`}</div></div>`;
}

function Settings({ user, onLang: change }) {
  const wipe = async () => {
    if (!(await confirmBox(t('delete_plan_q'), t('delete_plan'), true))) return;
    try { await api('DELETE', 'student/plan'); toast(t('plan_deleted')); } catch (e) { toastErr(e); }
  };
  return html`<main class="wrap narrow"><h1>${t('settings')}</h1>
    <section class="panel"><h2>${t('set_lang')}</h2><p class="muted">${t('set_lang_help')}</p>
      <div class="choices two">${[['ar', 'العربية'], ['en', 'English']].map(([l, n]) => html`<label class="choice"><input type="radio" name="lang" checked=${getLang() === l} onChange=${() => change(l)} /><span lang=${l}>${n}</span></label>`)}</div></section>
    <section class="panel"><h2>${t('set_account')}</h2><dl class="facts"><div><dt>${t('role')}</dt><dd>${t('role_' + user.role)}</dd></div>${user.major && html`<div><dt>${t('major')}</dt><dd>${t(user.major)}</dd></div>`}<div><dt>${t('anon_id')}</dt><dd><bdi>${user.anonymized_id}</bdi></dd></div></dl>${user.role === 'student' && html`<p class="muted">${t('anon_help')}</p>`}</section>
    ${user.role === 'student' && html`<section class="panel"><h2>${t('set_privacy')}</h2><p class="muted">${t('delete_plan_q')}</p><button type="button" class="btn danger" onClick=${wipe}><${Icon} n="trash" />${t('delete_plan')}</button></section>`}
    <button type="button" class="btn" onClick=${() => navigate(HOME[user.role])}>${t('back_home')}</button></main>`;
}

function App() {
  const [user, setUser] = useState(undefined);
  const [demo, setDemo] = useState(false);
  const [failed, setFailed] = useState(false);
  const [epoch, bump] = useState(0);
  const [, redraw] = useState(0);
  useEffect(() => {
    const f = () => redraw((n) => n + 1);
    addEventListener('popstate', f);
    const off = onLang(f);
    return () => { removeEventListener('popstate', f); off(); };
  }, []);

  // The account's language wins once it is set; otherwise the device's choice is saved to the account.
  const enter = useCallback((u) => {
    setUser(u); bump((n) => n + 1);
    if (!u) return;
    if (u.language_pref) { if (u.language_pref !== getLang()) applyLang(u.language_pref); }
    else api('PATCH', 'me', { language_pref: getLang() }).catch(() => {});
  }, []);
  const start = () => { setFailed(false); boot().then((r) => { setDemo(r.demo || getMode() === 'mock'); enter(r.user); }).catch((e) => { console.error(e); setFailed(true); }); };
  useEffect(start, []);
  useEffect(() => { // Any request that finds the session gone returns to login.
    const f = () => { setUser(null); toast(t('e_login_required'), 'bad'); };
    addEventListener('session-ended', f);
    return () => removeEventListener('session-ended', f);
  }, []);

  const change = (l) => { applyLang(l); if (user) { setUser({ ...user, language_pref: l }); api('PATCH', 'me', { language_pref: l }).catch(toastErr); } };
  const logout = async () => { try { await api('POST', 'auth/logout'); setUser(null); navigate('/login', true); } catch (e) { toastErr(e); } };

  let path = location.pathname.replace(/\/$/, '') || '/', page;
  if (failed) page = html`<main class="wrap empty"><p>${t('e_server')}</p><button type="button" class="btn primary" onClick=${start}>${t('retry')}</button></main>`;
  else if (user === undefined) page = html`<${Busy} />`;
  else {
    const isAuth = path === '/login' || path === '/signup', known = PAGES[path];
    let go = null;
    if (!user && !isAuth) go = '/login';
    else if (user && (isAuth || path === '/' || (known && known[0] !== user.role))) go = HOME[user.role];
    if (go) { history.replaceState(null, '', go); path = go; }
    const target = PAGES[path];
    if (!user) page = html`<${AuthPage} mode=${path.slice(1)} demo=${demo} onLogin=${enter} />`;
    else if (path === '/settings') page = html`<${Settings} user=${user} onLang=${change} />`;
    else if (target) page = html`<${target[1]} key=${epoch} user=${user} setUser=${setUser} />`;
    else page = html`<main class="wrap empty"><p>${t('not_found_page')}</p><button type="button" class="btn" onClick=${() => navigate(HOME[user.role])}>${t('back_home')}</button></main>`;
  }
  return html`<${TopBar} user=${user} onLang=${change} onLogout=${logout} /><${ConnectionBanner} onUser=${enter} />${page}<${Toasts} /><${ConfirmHost} />`;
}

applyLang(getLang());
render(html`<${App} />`, document.getElementById('app'));
