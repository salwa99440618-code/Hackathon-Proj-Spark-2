import { DAYS, toMin, isSummer } from '../core/engine.js';
import { t, pick, getLang, fmtDate } from './i18n.js';
import { saveFile } from './ui.js';

/* ---------- iCalendar ---------- */
const escIcs = (s) => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
function fold(line) { // RFC 5545: at most 75 octets per line
  const enc = new TextEncoder();
  let out = '', size = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (size + n > 74) { out += '\r\n '; size = 1; }
    out += ch; size += n;
  }
  return out;
}
export function icsText(sections, courses, start, term) {
  const weeks = isSummer(term) ? 8 : 16, js = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], pad = (n) => String(n).padStart(2, '0');
  const [y, m, d] = start.split('-').map(Number);
  const stamp = new Date().toISOString().replace(/[-:]|\.\d+/g, '');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Smart Academic Advisor//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
  for (const s of sections.filter((x) => x.start && x.days.length)) {
    let first = null; // DTSTART has to fall on one of the lecture days
    for (let i = 0; i < 7 && !first; i++) { const x = new Date(y, m - 1, d + i); if (s.days.includes(js[x.getDay()])) first = x; }
    const date = `${first.getFullYear()}${pad(first.getMonth() + 1)}${pad(first.getDate())}`;
    // No time zone: lecture times are campus wall-clock times.
    lines.push('BEGIN:VEVENT', `UID:${s.id}-${start}@smart-advisor`, `DTSTAMP:${stamp}`, `DTSTART:${date}T${s.start.replace(':', '')}00`, `DTEND:${date}T${s.end.replace(':', '')}00`,
      `RRULE:FREQ=WEEKLY;COUNT=${weeks * s.days.length};BYDAY=${s.days.map((x) => x.slice(0, 2).toUpperCase()).join(',')}`,
      `SUMMARY:${escIcs(pick(courses[s.code]))}`, `LOCATION:${escIcs(s.room)}`, `DESCRIPTION:${escIcs(`${s.code} / ${s.section}${s.instructor ? '\n' + s.instructor : ''}`)}`, 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return { text: lines.map(fold).join('\r\n') + '\r\n', weeks };
}

/* ---------- PDF ---------- */
// The page is drawn on a canvas, where the browser shapes Arabic correctly, then wrapped in a one-page PDF.
export async function exportPdf({ schedule, courses, user, summary, term, decision }) {
  await Promise.all(['400', '700'].map((w) => document.fonts.load(`${w} 20px "IBM Plex Sans Arabic"`, 'أA')));
  const W = 1240, H = 1754, M = 80, rtl = getLang() === 'ar', c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
  g.direction = rtl ? 'rtl' : 'ltr';
  const X = (x) => (rtl ? W - x : x); // x is measured from the reading edge
  const box = (x, y, w, h, color) => { g.fillStyle = color; g.fillRect(rtl ? W - x - w : x, y, w, h); };
  const text = (s, x, y, { size = 22, bold, color = '#111827', max = 9999, ltr } = {}) => {
    g.font = `${bold ? 700 : 400} ${size}px "IBM Plex Sans Arabic", sans-serif`; g.fillStyle = color; g.textAlign = rtl ? 'right' : 'left';
    g.direction = ltr ? 'ltr' : rtl ? 'rtl' : 'ltr';
    let v = String(s);
    if (g.measureText(v).width > max) { while (v && g.measureText(v + '…').width > max) v = v.slice(0, -1); v += '…'; }
    g.fillText(v, X(x), y);
  };
  const ev = schedule.eval;
  box(0, 0, W, 14, '#F97316');
  text(t('uni'), M, 80, { size: 22, color: '#4B5563' });
  text(`${t('sheet_title')} ${term}`, M, 130, { size: 40, bold: true });
  text(`${user.anonymized_id}  |  ${t(user.major)}  |  ${t('credits_n', { n: ev.credits })}  |  ${t('gpa')} ${summary.gpa ?? '—'}`, M, 175);
  text(decision ? `${t('approved')} ${t('approved_at', { date: fmtDate(decision.at) })}` : t('draft'), M, 212, { bold: true });

  // Weekly grid
  const days = DAYS.filter((d) => ev.days.includes(d) || ['Sun', 'Mon', 'Tue', 'Wed', 'Thu'].includes(d));
  const timed = schedule.sections.filter((s) => s.start);
  const lo = Math.floor(Math.min(...timed.map((s) => toMin(s.start))) / 60), hi = Math.ceil(Math.max(...timed.map((s) => toMin(s.end))) / 60);
  const top = 290, axis = 80, cw = (W - 2 * M - axis) / days.length, hh = Math.min(76, 640 / (hi - lo));
  days.forEach((d, i) => text(t(d), M + axis + i * cw + 10, top - 14, { bold: true, size: 20 }));
  for (let h = lo; h <= hi; h++) { box(M + axis, top + (h - lo) * hh, W - 2 * M - axis, 1, '#D1D5DB'); text(`${String(h).padStart(2, '0')}:00`, M, top + (h - lo) * hh + 7, { size: 17, color: '#4B5563', ltr: true }); }
  for (const s of timed) for (const d of s.days) {
    const x = M + axis + days.indexOf(d) * cw, y = top + (toMin(s.start) / 60 - lo) * hh, h = ((toMin(s.end) - toMin(s.start)) / 60) * hh;
    box(x + 3, y + 2, cw - 6, h - 3, '#FFF7ED'); box(x + 3, y + 2, 5, h - 3, '#F97316');
    text(pick(courses[s.code]), x + 16, y + 28, { size: 17, bold: true, max: cw - 26 });
    if (h > 52) text(`\u2066${s.start}–${s.end}\u2069`, x + 16, y + 52, { size: 15, max: cw - 26 });
  }
  // Section list
  let y = top + (hi - lo) * hh + 70;
  const cols = [[0, 'course', 400], [420, 'section', 80], [510, 'time', 260], [780, 'room', 300]];
  box(M, y - 30, W - 2 * M, 44, '#111827');
  cols.forEach(([x, k, w]) => text(t(k), M + 12 + x, y, { size: 19, bold: true, color: '#fff', max: w }));
  for (const s of schedule.sections) {
    y += 48;
    text(pick(courses[s.code]), M + 12, y - 5, { size: 19, max: 400 }); text(s.code, M + 12, y + 16, { size: 14, color: '#4B5563' });
    text(s.section, M + 432, y, { size: 18 });
    text(s.days.map(t).join(rtl ? '، ' : ', '), M + 522, y - 5, { size: 16, max: 250 }); if (s.start) text(`\u2066${s.start}–${s.end}\u2069`, M + 522, y + 16, { size: 16 });
    text(s.room || t('tba'), M + 792, y, { size: 16, max: W - 2 * M - 800 });
    box(M, y + 24, W - 2 * M, 1, '#D1D5DB');
  }
  y = Math.max(y + 80, H - 100);
  text(t('not_final'), M, y, { size: 18, max: W - 2 * M });

  const jpeg = new Uint8Array(await (await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.93))).arrayBuffer());
  const enc = new TextEncoder(), parts = [], offsets = [];
  let size = 0;
  const add = (x) => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); size += b.length; };
  const obj = (n, body) => { offsets[n] = size; add(`${n} 0 obj\n${body}\nendobj\n`); };
  add('%PDF-1.4\n');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  obj(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /I 5 0 R >> >> /Contents 4 0 R >>');
  const draw = 'q 595 0 0 842 0 0 cm /I Do Q';
  obj(4, `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
  offsets[5] = size;
  add(`5 0 obj\n<< /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`);
  add(jpeg); add('\nendstream\nendobj\n');
  const xref = size;
  add(`xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  saveFile(`schedule-${term}.pdf`, new Blob(parts, { type: 'application/pdf' }));
}
