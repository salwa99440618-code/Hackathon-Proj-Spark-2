// API client. Talks to the server; falls back to an in-memory copy of the same API only when it is unreachable.
// To point at another backend, set <meta name="api-base"> in index.html.
const BASE = document.querySelector('meta[name="api-base"]')?.content || '/api';

let mode = 'live'; // live | lost (server dropped mid-session) | mock
let mock = null, mockToken = null, mockAssets = null;
const listeners = new Set();
export const getMode = () => mode;
export const onMode = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const setMode = (m) => { if (m !== mode) { mode = m; listeners.forEach((f) => f()); } };

export class ApiFail extends Error {
  constructor(status, data) { super(data?.error || 'server'); this.status = status; this.code = data?.error || 'server'; this.field = data?.field; this.data = data; }
}
const offline = () => new ApiFail(0, { error: 'network' });

async function live(method, path, body) {
  let res, data;
  try {
    res = await fetch(`${BASE}/${path}`, { method, credentials: BASE.startsWith('http') ? 'include' : 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
    // A static host or proxy answering with HTML means there is no API behind it.
    if (!(res.headers.get('content-type') || '').includes('json')) throw offline();
    data = await res.json();
  } catch { throw offline(); }
  if (data?.error === 'login_required') dispatchEvent(new Event('session-ended'));
  if (!res.ok) throw new ApiFail(res.status, data);
  return data;
}

// Fetched early so the fallback still works if the server disappears later.
function loadMock() {
  mockAssets ||= Promise.all([import('../core/api.js'), ...['catalog.csv', 'timetable_2026-2.csv'].map((f) => fetch('/data/' + f).then((r) => (r.ok ? r.text() : Promise.reject(new Error(f)))))]).catch((e) => { mockAssets = null; throw e; });
  return mockAssets;
}
async function startMock() {
  const [{ createApp }, catalogCsv, timetableCsv] = await loadMock();
  const rnd = (n) => crypto.getRandomValues(new Uint32Array(1))[0] % n;
  // Nothing here is stored: accounts created offline vanish on reload.
  mock = createApp({ now: Date.now, token: () => crypto.randomUUID().replace(/-/g, ''), sha: (s) => s, randomInt: rnd, hash: (p) => p, verify: (p, h) => p === h, demo: true }, { catalogCsv, timetableCsv });
  mockToken = null;
  setMode('mock');
}

export async function api(method, path, body) {
  if (mode === 'mock') {
    const r = mock.handle({ method, path, body: body && JSON.parse(JSON.stringify(body)), token: mockToken });
    if (r.token !== undefined) mockToken = r.token;
    if (r.status >= 400) throw new ApiFail(r.status, r.body);
    return JSON.parse(JSON.stringify(r.body));
  }
  try {
    const data = await live(method, path, body);
    setMode('live');
    return data;
  } catch (e) {
    if (e.code === 'network') setMode('lost');
    throw e;
  }
}

// First request of the page: decides between the server and the fallback.
export async function boot() {
  try {
    const r = await live('GET', 'me');
    setMode('live');
    (window.requestIdleCallback || setTimeout)(() => loadMock().catch(() => {}));
    return r;
  } catch (e) {
    if (e.code !== 'network') throw e;
    await startMock();
    return api('GET', 'me');
  }
}
export async function goOffline() { await startMock(); return api('GET', 'me'); }
export async function reconnect() {
  const r = await live('GET', 'me'); // throws while the server is still down
  mock = null;
  setMode('live');
  return r;
}
