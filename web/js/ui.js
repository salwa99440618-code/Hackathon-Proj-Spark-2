import { html, useState, useEffect, useRef, useCallback } from '../vendor/preact-htm.js';
import { t, errText } from './i18n.js';

const PATHS = {
  x: 'M6 6l12 12M18 6L6 18', check: 'M5 12.5l4.5 4.5L19 7.5', alert: 'M12 8v5m0 3.5v.01M12 3.5L2.5 20h19z', info: 'M12 11v6m0-9.5v.01M12 3a9 9 0 100 18 9 9 0 000-18z',
  eye: 'M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12zm10-2.8a2.8 2.8 0 100 5.6 2.8 2.8 0 000-5.6z', eyeoff: 'M4 4l16 16M9.5 5.8A11 11 0 0112 5.500c6.400 0 10 6.500 10 6.500a18 18 0 01-3.200 3.900M6 7.500A17 17 0 002 12s3.600 6.500 10 6.500a10.500 10.500 0 004.200-.900',
  upload: 'M12 16V4m-4.500 4.500L12 4l4.500 4.500M4 16v4h16v-4', chat: 'M4 5h16v11H10l-5 4v-4H4z', trash: 'M5 7h14M10 7V4h4v3m-7 0l1 13h8l1-13', plus: 'M12 5v14M5 12h14', gear: 'M12 9a3 3 0 100 6 3 3 0 000-6zm0-6v3m0 12v3M3 12h3m12 0h3M5.600 5.600l2.100 2.100m8.600 8.600l2.100 2.100m0-12.800l-2.100 2.100m-8.600 8.600l-2.100 2.100', out: 'M14 4h5v16h-5M4 12h10m-3.500-3.500L14 12l-3.500 3.500', star: 'M12 4l2.400 5.200 5.600.600-4.200 3.800 1.200 5.600L12 16.300l-5 2.900 1.200-5.600L4 9.800l5.600-.600z', edit: 'M4 20h4L19 9l-4-4L4 16z',
  moon: 'M20 14.5A8 8 0 019.5 4a8 8 0 1010.5 10.5z', sun: 'M12 8a4 4 0 100 8 4 4 0 000-8zm0-5v2m0 14v2M3 12h2m14 0h2M5.6 5.6L7 7m10 10l1.4 1.4m0-12.8L17 7M7 17l-1.4 1.4',
  home: 'M4 11l8-7 8 7v9h-5v-6H9v6H4z', calendar: 'M5 6h14v14H5zM5 10h14M9 3v4m6-4v4', spark: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.7 1.8 1.8.7-1.8.7L19 21l-.7-1.8-1.8-.7 1.8-.7z',
  inbox: 'M4 13l2-8h12l2 8v6H4zm0 0h5l1 2h4l1-2h5', book: 'M5 5a2 2 0 012-2h11v15H7a2 2 0 00-2 2zm0 15a2 2 0 002 2h11v-4', layers: 'M12 4l9 5-9 5-9-5zm-9 9l9 5 9-5',
  users: 'M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zm-6 9a6 6 0 0112 0m1-15.5a3.5 3.5 0 010 6.5m2 3a6 6 0 013 6', list: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01',
  send: 'M4 12l16-8-6 16-2.5-6.5z', login: 'M10 4H5v16h5m4-12l4 4-4 4m4-4H8',
};
export const Icon = ({ n, size = 18 }) => html`<svg class="icon i-${n}" width=${size} height=${size} viewBox="0 0 24 24" aria-hidden="true"><path d=${PATHS[n]} /></svg>`;

/* Toasts */
let push = () => {};
export const toast = (text, kind = 'ok') => push({ text, kind, id: Math.random() });
export const toastErr = (e) => { if (!e?.code) console.error(e); toast(errText(e), 'bad'); };
export function Toasts() {
  const [list, set] = useState([]);
  push = (x) => { set((l) => [...l.slice(-2), x]); setTimeout(() => set((l) => l.filter((y) => y.id !== x.id)), 5000); };
  return html`<div class="toasts" role="status" aria-live="polite">${list.map((x) => html`<div key=${x.id} class="toast ${x.kind}"><${Icon} n=${x.kind === 'ok' ? 'check' : 'alert'} />${x.text}</div>`)}</div>`;
}

/* Native <dialog>: focus trapping and Escape come with it. */
export function Modal({ title, onClose, children, wide, footer }) {
  const ref = useRef();
  useEffect(() => { ref.current.showModal(); }, []);
  return html`<dialog ref=${ref} class="modal ${wide ? 'wide' : ''}" onCancel=${(e) => { e.preventDefault(); onClose(); }} onMouseDown=${(e) => e.target === ref.current && onClose()} aria-labelledby="modal-title">
    <div class="modal-in">
      <header><h2 id="modal-title">${title}</h2><button type="button" class="btn-icon" onClick=${onClose} aria-label=${t('close')}><${Icon} n="x" /></button></header>
      <div class="modal-body">${children}</div>
      ${footer && html`<footer>${footer}</footer>`}
    </div>
  </dialog>`;
}

let ask = () => Promise.resolve(false);
export const confirmBox = (text, action, danger) => ask(text, action, danger);
export function ConfirmHost() {
  const [q, set] = useState(null);
  ask = (text, action, danger) => new Promise((done) => set({ text, action, danger, done }));
  if (!q) return null;
  const end = (v) => { set(null); q.done(v); };
  return html`<${Modal} title=${q.action} onClose=${() => end(false)} footer=${html`<button type="button" class="btn" onClick=${() => end(false)}>${t('cancel')}</button><button type="button" class="btn ${q.danger ? 'danger' : 'primary'}" onClick=${() => end(true)}>${q.action}</button>`}><p>${q.text}</p><//>`;
}

let uid = 0;
export function Field({ label, error, hint, children, optional }) {
  const id = useRef('f' + ++uid).current;
  const child = children;
  child.props.id = id;
  if (error) { child.props['aria-invalid'] = 'true'; child.props['aria-describedby'] = id + 'e'; }
  return html`<div class="field"><label for=${id}>${label}${optional && html` <span class="muted">(${t('optional')})</span>`}</label>${child}
    ${error ? html`<p class="err" id=${id + 'e'} role="alert">${error}</p>` : hint ? html`<p class="hint">${hint}</p>` : null}</div>`;
}
export function Password({ id, value, onInput, autocomplete, ...aria }) {
  const [show, set] = useState(false);
  return html`<div class="pw"><input id=${id} type=${show ? 'text' : 'password'} dir="ltr" value=${value} onInput=${onInput} autocomplete=${autocomplete} ...${aria} />
    <button type="button" class="btn-icon" aria-label=${t(show ? 'hide_pw' : 'show_pw')} aria-pressed=${show} onClick=${() => set(!show)}><${Icon} n=${show ? 'eyeoff' : 'eye'} /></button></div>`;
}

export const Busy = ({ text }) => html`<div class="busy"><span class="spin"></span>${text || t('loading')}</div>`;
export const Badge = ({ kind = '', icon, children, title }) => html`<span class="badge ${kind}" title=${title}>${icon && html`<${Icon} n=${icon} size=${14} />`}${children}</span>`;

// Runs an async action once at a time and reports failures as a toast.
export function useAction(fn) {
  const [busy, set] = useState(false);
  const ref = useRef(fn);
  ref.current = fn;
  const run = useCallback(async (...a) => {
    set(true);
    try { return await ref.current(...a); } catch (e) { toastErr(e); } finally { set(false); }
  }, []);
  return [run, busy];
}

export function saveFile(name, data, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
