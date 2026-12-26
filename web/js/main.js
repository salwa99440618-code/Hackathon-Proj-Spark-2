import { html, render, useState, useEffect, useCallback } from '../vendor/preact-htm.js';
import { t, applyLang, getLang, onLang } from './i18n.js';
import { api, boot, getMode, onMode, reconnect, goOffline } from './client.js';
import { Icon, Toasts, ConfirmHost, Busy, Field, toast, toastErr, confirmBox, useAction } from './ui.js';
import { AuthPage } from './auth.js';
import { WelcomePage, botName } from './welcome.js';
import { AssistantPage, MySchedule } from './assistant.js';
import { AdminDashboard, TABS as ADMIN_TABS } from './admin.js';
import { HelperDashboard } from './helper.js';

// Students start on the welcome page; the assistant and their approved schedule are one click away.
const HOME = { student: '/welcome', admin: '/admin-dashboard', helper: '/helper-dashboard' };
const PAGES = { '/welcome': ['student', WelcomePage], '/assistant': ['student', AssistantPage], '/my-schedule': ['student', MySchedule], '/admin-dashboard': ['admin', AdminDashboard], '/helper-dashboard': ['helper', HelperDashboard] };
// Old addresses that moved.
const MOVED = { '/student-portal': '/assistant' };
const ADMIN_ICONS = { requests: 'inbox', curricula: 'book', courses: 'layers', sections: 'calendar', students: 'users', audit: 'list' };

export function navigate(to, replace) {
  if (to !== location.pathname + location.search) history[replace ? 'replaceState' : 'pushState'](null, '', to);
  dispatchEvent(new PopStateEvent('popstate'));
}

/* ---------- light / dark ---------- */
// 'auto' follows the device; a saved choice is applied early by theme.js to avoid a flash.
const readTheme = () => { try { return localStorage.getItem('hact_theme') || 'auto'; } catch { return 'auto'; } };
const systemDark = () => matchMedia('(prefers-color-scheme: dark)').matches;
export function setTheme(choice) {
  try { if (choice === 'auto') localStorage.removeItem('hact_theme'); else localStorage.setItem('hact_theme', choice); } catch { /* not saved; still applied */ }
  if (choice === 'auto') document.documentElement.removeAttribute('data-theme'); else document.documentElement.setAttribute('data-theme', choice);
  dispatchEvent(new Event('themechange'));
}
const isDark = () => { const c = readTheme(); return c === 'dark' || (c === 'auto' && systemDark()); };

function ThemeToggle() {
  const [, redraw] = useState(0);
  useEffect(() => { const f = () => redraw((n) => n + 1); addEventListener('themechange', f); return () => removeEventListener('themechange', f); }, []);
  const dark = isDark();
  return html`<button type="button" class="btn-icon" aria-pressed=${dark} aria-label=${t(dark ? 'theme_light' : 'theme_dark')} title=${t(dark ? 'theme_light' : 'theme_dark')} onClick=${() => setTheme(dark ? 'light' : 'dark')}><${Icon} n=${dark ? 'sun' : 'moon'} /></button>`;
}

function LangToggle({ onChange }) {
  const l = getLang();
  return html`<div class="lang" role="group" aria-label=${t('set_lang')}>${['ar', 'en'].map((x) => html`<button type="button" lang=${x} aria-pressed=${l === x} onClick=${() => l !== x && onChange(x)}>${x.toUpperCase()}</button>`)}</div>`;
}

// The pages each role can move between. `on` marks the link for the page being shown.
function navItems(user) {
  const path = location.pathname.replace(/\/$/, '') || '/', q = new URLSearchParams(location.search);
  const item = (to, label, icon, on) => ({ to, label, icon, on });
  const settings = item('/settings', 'settings', 'gear', path === '/settings');
  if (!user) {
    const helper = q.get('role') === 'helper';
    return [item('/login', 'login', 'login', path === '/login'), item('/signup', 'signup', 'plus', path === '/signup' && !helper), item('/signup?role=helper', 'request_access', 'chat', path === '/signup' && helper)];
  }
  if (user.role === 'student') {
    return [item('/welcome', 'nav_home', 'home', path === '/welcome'), item('/assistant', 'nav_assistant', 'spark', path === '/assistant'), item('/my-schedule', 'nav_my_schedule', 'calendar', path === '/my-schedule'), settings];
  }
  if (user.role === 'admin') {
    const tab = ADMIN_TABS.includes(q.get('tab')) ? q.get('tab') : 'requests';
    return [...ADMIN_TABS.map((x) => item('/admin-dashboard?tab=' + x, 'ad_' + x, ADMIN_ICONS[x] || 'list', path === '/admin-dashboard' && tab === x)), settings];
  }
  return [item('/helper-dashboard', 'h_title', 'inbox', path === '/helper-dashboard'), settings];
}

function NavBar({ user }) {
  if (user === undefined) return null; // still loading: who is signed in is not known yet
  const link = (to) => (e) => { e.preventDefault(); navigate(to); scrollTo(0, 0); };
  return html`<nav class="mainnav" aria-label=${t('nav_main')}><div class="wrap">${navItems(user).map((x) => html`<a href=${x.to} aria-current=${x.on ? 'page' : undefined} onClick=${link(x.to)}><${Icon} n=${x.icon} /><span>${t(x.label)}</span></a>`)}</div></nav>`;
}

function TopBar({ user, onLang: change, onLogout }) {
  const link = (to) => (e) => { e.preventDefault(); navigate(to); };
  const name = user && (user.role === 'student' ? user.display_name || user.username : user.anonymized_id);
  return html`<header class="topbar"><div class="wrap">
    <a class="brand" href=${user ? HOME[user.role] : '/login'} onClick=${link(user ? HOME[user.role] : '/login')}><span class="brand-mark"><img src="/icon.svg" width="22" height="22" alt="" /></span><span class="brand-name">${t('app')}</span></a>
    <div class="top-actions">
      ${user && html`<div class="who"><span class="avatar me" aria-hidden="true">${String(name || '?').trim().charAt(0).toUpperCase()}</span><span class="who-text"><b><bdi>${name}</bdi></b><small>${t('role_' + user.role)}${user.major ? ' · ' + t(user.major) : ''}</small></span></div>`}
      <${LangToggle} onChange=${change} />
      <${ThemeToggle} />
      ${user && html`<button type="button" class="logout" onClick=${onLogout} title=${t('logout')}><${Icon} n="out" /><span>${t('logout')}</span></button>`}
    </div></div><${NavBar} user=${user} /></header>`;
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

function Settings({ user, setUser, onLang: change }) {
  const [theme, setChoice] = useState(readTheme()), [bot, setBot] = useState(user.assistant_name || ''), [botErr, setBotErr] = useState('');
  const wipe = async () => {
    if (!(await confirmBox(t('delete_plan_q'), t('delete_plan'), true))) return;
    try { await api('DELETE', 'student/plan'); toast(t('plan_deleted')); } catch (e) { toastErr(e); }
  };
  const [saveBot, saving] = useAction(async () => {
    if (bot.trim().length < 2) return setBotErr(t('e_assistant_name'));
    const r = await api('PATCH', 'me', { assistant_name: bot }); setUser({ ...user, ...r.user }); toast(t('bot_named', { name: r.user.assistant_name }));
  });
  return html`<main class="wrap narrow"><h1>${t('settings')}</h1>
    <section class="panel"><h2>${t('set_lang')}</h2><p class="muted">${t('set_lang_help')}</p>
      <div class="choices two">${[['ar', 'العربية'], ['en', 'English']].map(([l, n]) => html`<label class="choice"><input type="radio" name="lang" checked=${getLang() === l} onChange=${() => change(l)} /><span lang=${l}>${n}</span></label>`)}</div></section>
    <section class="panel"><h2>${t('set_theme')}</h2>
      <div class="choices three">${[['auto', 'theme_auto'], ['light', 'theme_light_name'], ['dark', 'theme_dark_name']].map(([v, k]) => html`<label class="choice"><input type="radio" name="theme" checked=${theme === v} onChange=${() => { setChoice(v); setTheme(v); }} /><span>${t(k)}</span></label>`)}</div></section>
    ${user.role === 'student' && html`<section class="panel"><h2>${t('bot_name_q')}</h2><div class="row end-field"><${Field} label=${t('bot_name')} error=${botErr}><input maxlength="24" dir="auto" placeholder=${botName(user)} value=${bot} onInput=${(e) => { setBot(e.target.value); setBotErr(''); }} /><//><button type="button" class="btn primary" disabled=${saving} onClick=${saveBot}>${t('save')}</button></div></section>`}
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
    // Following the device: repaint when it switches between light and dark.
    const mq = matchMedia('(prefers-color-scheme: dark)'), sys = () => dispatchEvent(new Event('themechange'));
    mq.addEventListener?.('change', sys);
    return () => { removeEventListener('popstate', f); off(); mq.removeEventListener?.('change', sys); };
  }, []);

  // The account's language wins once it is set; otherwise the device's choice is saved to the account.
  const enter = useCallback((u) => {
    setUser(u); bump((n) => n + 1);
    if (!u) return;
    if (u.language_pref) { if (u.language_pref !== getLang()) applyLang(u.language_pref); }
    else api('PATCH', 'me', { language_pref: getLang() }).catch(() => {});
  }, []);
  // Signing in (rather than reloading a page) always opens the welcome page.
  const login = useCallback((u) => { if (u) history.replaceState(null, '', HOME[u.role]); enter(u); }, [enter]);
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
  if (MOVED[path]) { history.replaceState(null, '', MOVED[path]); path = MOVED[path]; }
  if (failed) page = html`<main class="wrap empty"><p>${t('e_server')}</p><button type="button" class="btn primary" onClick=${start}>${t('retry')}</button></main>`;
  else if (user === undefined) page = html`<${Busy} />`;
  else {
    const isAuth = path === '/login' || path === '/signup', known = PAGES[path];
    let go = null;
    if (!user && !isAuth) go = '/login';
    else if (user && (isAuth || path === '/' || (known && known[0] !== user.role))) go = HOME[user.role];
    if (go) { history.replaceState(null, '', go); path = go; }
    const target = PAGES[path];
    if (!user) page = html`<${AuthPage} mode=${path.slice(1)} demo=${demo} onLogin=${login} />`;
    else if (path === '/settings') page = html`<${Settings} user=${user} setUser=${setUser} onLang=${change} />`;
    else if (target) page = html`<${target[1]} key=${epoch} user=${user} setUser=${setUser} />`;
    else page = html`<main class="wrap empty"><p>${t('not_found_page')}</p><button type="button" class="btn" onClick=${() => navigate(HOME[user.role])}>${t('back_home')}</button></main>`;
  }
  return html`<${TopBar} user=${user} onLang=${change} onLogout=${logout} /><${ConnectionBanner} onUser=${enter} />${page}<${Toasts} /><${ConfirmHost} />`;
}

applyLang(getLang());
render(html`<${App} />`, document.getElementById('app'));
