// Reads a transcript on the device. Only course rows and the stated totals leave this module:
// the lines holding the name and university ID are never returned.
import { parseCSV, normGrade } from '../core/engine.js';

const V = '/vendor/';
export class ReadError extends Error {}

const isTerm = (s) => /^\d{4}-[12S]$/i.test(s);
const GRADE = /^[+\-−–]?[A-FIPW][+\-−–]?$/;

// `line` is a list of tokens. A course row has a term and a run of 4+ digits.
function rowFrom(tokens) {
  const term = tokens.find(isTerm);
  const codes = tokens.filter((x) => /^\d{4,12}$/.test(x)).sort((a, b) => b.length - a.length);
  if (!term || !codes.length) return null;
  const grade = tokens.find((x) => GRADE.test(x));
  // Names can end in a digit ("Calculus 1"), so take the digit nearest the grade.
  const at = tokens.indexOf(grade ?? term);
  const credits = tokens.map((x, i) => [x, Math.abs(i - at)]).filter(([x]) => /^\d$/.test(x)).sort((p, q) => p[1] - q[1])[0]?.[0];
  const name = tokens.filter((x) => /[\u0600-\u06FF]/.test(x)).join(' ');
  return { code: codes[0], name, credits: credits ? Number(credits) : null, grade: normGrade(grade || ''), term: term.toUpperCase() };
}
function statedFrom(lines) {
  const out = { gpa: null, hours: null, major: null };
  for (const l of lines) {
    if (rowFrom(l.split(/\s+/))) continue;
    // Kerning can shift the spaces inside Arabic labels, so match the unbroken part.
    if (/تراكمي|GPA/i.test(l.replace(/\s/g, ''))) {
      const g = l.match(/(?<![\d.])[0-4]\.\d{1,2}(?!\d)/); if (g) out.gpa = Number(g[0]);
      const h = l.replace(/\d+\.\d+/g, ' ').match(/(?<!\d)\d{1,3}(?!\d)/); if (h) out.hours = Number(h[0]);
    }
    if (/التخصص|major/i.test(l)) out.major = /علم الحاسو?ب|Computer Science/i.test(l) ? 'CS' : /هندسة البرمجيات|Software/i.test(l) ? 'SE' : /السيبراني|Cyber/i.test(l) ? 'CY' : /نظم المعلومات|أنظمة المعلومات|Information Systems/i.test(l) ? 'CIS' : /تكنولوجيا معلومات الأعمال|Business Information/i.test(l) ? 'BIT' : /علم البيانات|الذكاء الاصطناعي|Data Science/i.test(l) ? 'DSAI' : out.major;
  }
  return out;
}

async function readPdf(file) {
  const pdfjs = await import(V + 'pdfjs/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = V + 'pdfjs/pdf.worker.min.mjs';
  let doc;
  try { doc = await pdfjs.getDocument({ data: await file.arrayBuffer(), isEvalSupported: false }).promise; } catch { throw new ReadError('read_fail'); }
  const lines = [];
  for (let p = 1; p <= Math.min(doc.numPages, 10); p++) {
    const page = await doc.getPage(p), found = [];
    for (const it of (await page.getTextContent()).items) {
      if (!it.str?.trim()) continue;
      const x = it.transform[4], y = it.transform[5];
      let line = found.find((l) => Math.abs(l.y - y) < 4);
      if (!line) found.push((line = { y, items: [] }));
      line.items.push({ x, w: it.width, s: it.str });
    }
    found.sort((a, b) => b.y - a.y);
    for (const l of found) {
      l.items.sort((a, b) => a.x - b.x);
      let text = '', end = null; // glue fragments of one cell ("B" + "+")
      for (const i of l.items) { text += (end !== null && i.x - end > 2.5 ? ' ' : '') + i.s; end = i.x + i.w; }
      lines.push(text.normalize('NFKC').trim());
    }
  }
  // Many PDFs store Arabic in visual order, so every word arrives backwards.
  const all = lines.join('\n');
  if (!/(التقدير|المادة|الفصل)/.test(all) && /(ريدقتلا|ةداملا|لصفلا)/.test(all)) lines.forEach((l, i) => { lines[i] = l.replace(/[\u0600-\u06FF]+(?: +[\u0600-\u06FF]+)*/g, (s) => [...s].reverse().join('')); });
  const rows = lines.map((l) => rowFrom(l.split(/\s+/))).filter(Boolean);
  if (rows.length) return { rows, stated: statedFrom(lines), source: 'pdf' };
  // No text layer: a scanned page saved as PDF.
  const page = await doc.getPage(1), view = page.getViewport({ scale: 2.5 }), c = document.createElement('canvas');
  c.width = view.width; c.height = view.height;
  await page.render({ canvasContext: c.getContext('2d'), viewport: view }).promise;
  return readCanvas(c);
}

async function readImage(file) {
  let img;
  try { img = await createImageBitmap(file); } catch { throw new ReadError('read_fail'); }
  const k = Math.min(3, Math.max(1, 2500 / img.width)), c = document.createElement('canvas');
  c.width = img.width * k; c.height = img.height * k;
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return readCanvas(c);
}

// Whitens speckle and erases long table rules, which otherwise get read as characters.
function clean(canvas) {
  const g = canvas.getContext('2d', { willReadFrequently: true }), { width: w, height: h } = canvas;
  g.filter = 'blur(1.2px)'; g.drawImage(canvas, 0, 0); g.filter = 'none';
  const im = g.getImageData(0, 0, w, h), d = im.data, ink = new Uint8Array(w * h);
  for (let i = 0; i < ink.length; i++) ink[i] = d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11 < 135 ? 1 : 0;
  const kill = new Uint8Array(w * h), minH = Math.round(w / 14), minV = Math.round(h / 45);
  for (let y = 0; y < h; y++) for (let x = 0, s = 0; x <= w; x++) if (x === w || !ink[y * w + x]) { if (x - s >= minH) kill.fill(1, y * w + s, y * w + x); s = x + 1; }
  for (let x = 0; x < w; x++) for (let y = 0, s = 0; y <= h; y++) if (y === h || !ink[y * w + x]) { if (y - s >= minV) for (let k = s; k < y; k++) kill[k * w + x] = 1; s = y + 1; }
  for (let i = 0; i < ink.length; i++) { const v = ink[i] && !kill[i] ? 0 : 255; d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v; d[i * 4 + 3] = 255; }
  g.putImageData(im, 0, 0);
  return canvas;
}

function script(src) {
  return new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = no; document.head.append(s); });
}
async function readCanvas(canvas) {
  if (!window.Tesseract) await script(V + 'tesseract/tesseract.min.js');
  const base = location.origin + V + 'tesseract/';
  const w = await window.Tesseract.createWorker('eng', 1, { workerPath: base + 'worker.min.js', corePath: base + 'tesseract-core-simd-lstm.wasm.js', langPath: base, workerBlobURL: false, cacheMethod: 'none' });
  try {
    await w.setParameters({ tessedit_pageseg_mode: '6', tessedit_char_whitelist: '0123456789ABCDFIPW+-. ' });
    const { data } = await w.recognize(clean(canvas));
    const found = data.lines.map((l) => ({ line: l, row: scanRow(l.text.trim()) }));
    const rows = found.filter((x) => x.row);
    if (!rows.length) throw new ReadError('read_fail');
    await readGrades(w, canvas, rows);
    const last = found.filter((x) => !x.row).map((x) => x.line.text.match(/(?<![\d.])([0-4]\.\d{2})(?!\d)/)).filter(Boolean).pop();
    return { rows: rows.map((x) => x.row), stated: { gpa: last ? Number(last[1]) : null, hours: null, major: null }, source: 'image' };
  } finally { await w.terminate(); }
}
// Arabic names come out as stray Latin letters, so take the code from the start and the term from the end.
// A line that starts with a course code always yields a row: what could not be read stays blank and is flagged.
function scanRow(line) {
  const m = line.match(/^\W*(\d{7,12})\b(.*)$/);
  if (!m) return null;
  const end = m[2].match(/\b(20\d\d)\s*-?\s*([12S])\d?\W*$/);
  const mid = (end ? m[2].slice(0, end.index) : m[2]).trim().match(/(?:^|\s)(\d)\s+(?:[A-Z]+\s+)?([A-DFIPW]\s?[+-]?)\s*$/);
  return { code: m[1], name: '', credits: mid ? Number(mid[1]) : null, grade: mid ? normGrade(mid[2]) : '', term: end ? `${end[1]}-${end[2]}` : '' };
}

const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
// Full-page OCR tends to lose the thin "-" of "A-", which would silently raise a GPA. So each grade cell is
// read on its own: the letter by OCR, the sign from the shape of the ink beside it.
async function readGrades(w, canvas, rows) {
  const g = canvas.getContext('2d', { willReadFrequently: true });
  for (const x of rows) {
    const words = x.line.words;
    x.term = [...words].reverse().find((k) => /20\d\d/.test(k.text));
    const i = x.term ? words.indexOf(x.term) : -1;
    x.credit = i > 0 ? [...words.slice(1, i)].reverse().find((k) => /^\d$/.test(k.text.trim())) : null;
  }
  const credits = rows.filter((x) => x.credit && x.row.grade).map((x) => x.credit.bbox.x1), terms = rows.filter((x) => x.term).map((x) => x.term.bbox.x0);
  if (!credits.length || !terms.length) return;
  const left = median(credits) + 12, width = median(terms) - 12 - left;
  if (width < 20) return;
  await w.setParameters({ tessedit_pageseg_mode: '7', tessedit_char_whitelist: 'ABCDFIPW' });
  for (const x of rows) {
    if (!x.term) { x.row.grade = ''; continue; }
    const tall = x.term.bbox.y1 - x.term.bbox.y0, top = Math.max(0, x.term.bbox.y0 - 6), height = tall + 12;
    const px = g.getImageData(left, top, width, height).data, segs = [];
    for (let cx = 0, s = null; cx <= width; cx++) {
      let y0 = -1, y1 = -1;
      if (cx < width) for (let y = 0; y < height; y++) if (px[(y * width + cx) * 4] < 128) { if (y0 < 0) y0 = y; y1 = y; }
      if (y0 >= 0) { s ||= { x0: cx, y0, y1 }; s.x1 = cx; s.y0 = Math.min(s.y0, y0); s.y1 = Math.max(s.y1, y1); } else if (s) { segs.push({ ...s, w: s.x1 - s.x0 + 1, h: s.y1 - s.y0 + 1 }); s = null; }
    }
    const k = segs.findIndex((s) => s.h > tall * 0.6 && s.h < tall * 1.35), letter = segs[k];
    if (!letter) { x.row.grade = ''; continue; }
    const next = segs.slice(k + 1).find((s) => s.w > tall * 0.15 && s.x0 - letter.x1 < tall);
    const sign = !next ? '' : next.h < next.w * 0.6 ? '-' : next.h < tall * 0.95 ? '+' : null;
    const pad = 14, rect = { left: left + Math.max(0, letter.x0 - pad), top, width: Math.min(width - letter.x0 + pad, letter.w + 2 * pad), height };
    if (next) rect.width = Math.min(rect.width, next.x0 - Math.max(0, letter.x0 - pad));
    const seen = (await w.recognize(canvas, { rectangle: rect })).data.text.replace(/[^A-Z]/g, '');
    // Where the two readings disagree on the letter, leave it blank for the student to fill in.
    const before = x.row.grade[0], pick = seen.length === 1 && (!before || before === seen) ? seen : !seen ? before : '';
    x.row.grade = pick && sign !== null ? pick + sign : '';
  }
}
async function readCsv(file) {
  const rows = parseCSV(await file.text()).map((r) => ({ code: r.code || r['course code'] || '', name: r.name || '', credits: r.credits ? Number(r.credits) : null, grade: normGrade(r.grade), term: r.term || '' }));
  if (!rows.some((r) => r.code)) throw new ReadError('read_fail');
  return { rows, stated: {}, source: 'csv' };
}

export const isImage = (f) => /^image\//.test(f.type) || /\.(png|jpe?g|webp)$/i.test(f.name);
export function readTranscript(file) {
  if (file.size > 10 * 1024 * 1024) return Promise.reject(new ReadError('read_size'));
  if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') return readPdf(file);
  if (isImage(file)) return readImage(file);
  if (/\.csv$/i.test(file.name)) return readCsv(file);
  return Promise.reject(new ReadError('read_type'));
}
