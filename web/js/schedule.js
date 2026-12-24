// Schedule views shared by the student and helper pages.
import { html } from '../vendor/preact-htm.js';
import { DAYS, toMin, fromMin } from '../core/engine.js';
import { ARTICLES } from '../core/articles.js';
import { t, pick, has, getLang } from './i18n.js';
import { Badge, Icon } from './ui.js';

export const nameOf = (courses, code) => (courses[code] ? pick(courses[code]) : code);
const names = (courses, list) => (list || []).map((c) => nameOf(courses, c)).join(getLang() === 'ar' ? '، ' : ', ');
export const duration = (m) => (m < 60 ? t('minutes', { n: m }) : m % 60 === 0 ? t('hours_only', { h: m / 60 }) : t('hm', { h: Math.floor(m / 60), m: m % 60 }));

export function checkText(c, courses) {
  const p = { ...c.params };
  if (c.id === 'prereq' && c.status === 'block' && !p.missing.length) return t('c_prereq_hours', { code: nameOf(courses, p.code), hours: p.hours });
  if (p.code) p.code = nameOf(courses, p.code);
  if (p.missing) p.missing = names(courses, p.missing);
  if (p.codes) { p.n = p.codes.length; p.codes = names(courses, p.codes); }
  const key = `c_${c.id}_${c.status}`;
  return t(has(key) ? key : 'c_' + c.id, p);
}
const KIND = { ok: ['good', 'check'], block: ['bad', 'x'], warn: ['warn', 'alert'], unverified: ['warn', 'info'] };
export function PolicyBadges({ checks, courses }) {
  const order = { block: 0, warn: 1, unverified: 2, ok: 3 };
  return html`<ul class="badges">${[...checks].sort((a, b) => order[a.status] - order[b.status]).map((c) => html`<li><${Badge} kind=${KIND[c.status][0]} icon=${KIND[c.status][1]} title=${ARTICLES[c.rule] ? t('src_guide', { n: ARTICLES[c.rule].article, p: ARTICLES[c.rule].page }) : ''}>${checkText(c, courses)}<//></li>`)}</ul>`;
}
export function ConflictBadge({ ev }) {
  const n = ev.conflicts.length;
  return html`<${Badge} kind=${n ? 'bad' : 'good'} icon=${n ? 'alert' : 'check'}>${n ? t('conflict_bad', { n }) : t('conflict_ok')}<//>`;
}
export const statusOf = (s) => (s.eval.blocked ? ['bad', 'blocked_status'] : s.eval.needs_approval && !s.advisor_approved ? ['warn', 'approval_status'] : s.eval.checks.some((c) => c.id === 'fallback' && c.status === 'unverified') ? ['warn', 'confirm_status'] : ['good', 'ok_status']);

export function ConflictList({ ev, courses }) {
  if (!ev.conflicts.length) return null;
  return html`<ul class="conflicts">${ev.conflicts.map((c) => html`<li><${Icon} n="alert" />${t('conflict_line', { a: nameOf(courses, c.code_a), b: nameOf(courses, c.code_b), day: t(c.day), from: c.from, to: c.to, n: c.minutes })}</li>`)}</ul>`;
}

export function WeekGrid({ schedule, courses }) {
  const timed = schedule.sections.filter((s) => s.start);
  if (!timed.length) return null;
  const days = DAYS.filter((d) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu'].includes(d) || schedule.eval.days.includes(d));
  const lo = Math.floor(Math.min(...timed.map((s) => toMin(s.start))) / 60) * 60, hi = Math.ceil(Math.max(...timed.map((s) => toMin(s.end))) / 60) * 60;
  const pct = (m) => ((m - lo) / (hi - lo)) * 100;
  const hours = [];
  for (let m = lo; m <= hi; m += 60) hours.push(m);
  const clash = (s, d) => schedule.eval.conflicts.some((c) => c.day === d && (c.a === s.id || c.b === s.id));
  return html`<div class="week" style=${{ '--days': days.length, '--hours': (hi - lo) / 60 }}>
    <div class="week-axis" aria-hidden="true">${hours.map((m) => html`<span style=${{ top: pct(m) + '%' }}>${fromMin(m)}</span>`)}</div>
    ${days.map((d) => {
      const list = timed.filter((s) => s.days.includes(d)).sort((a, b) => toMin(a.start) - toMin(b.start));
      return html`<section class="week-day ${list.length ? '' : 'free'}"><h4>${t(d)}</h4><div class="week-col">${list.map((s, i) => {
        const bad = clash(s, d), half = bad && list.slice(0, i).some((x) => clash(x, d) && toMin(x.end) > toMin(s.start));
        return html`<article class="slot ${bad ? 'clash' : ''} ${half ? 'shift' : ''} ${toMin(s.end) - toMin(s.start) < 50 ? 'short' : ''}" style=${{ '--top': pct(toMin(s.start)) + '%', '--h': pct(toMin(s.end)) - pct(toMin(s.start)) + '%' }} title=${`${nameOf(courses, s.code)}\n${s.start}–${s.end}\n${s.room}`}>
          <b>${nameOf(courses, s.code)}</b><span dir="ltr">${s.start}–${s.end}</span></article>`;
      })}</div></section>`;
    })}</div>`;
}

export function Citations({ schedule, courses, summary, counted }) {
  const rules = [...new Set([...schedule.eval.checks.map((c) => c.rule), ...schedule.reasons.map((r) => r.rule)])].filter((r) => ARTICLES[r]).sort((a, b) => ARTICLES[a].article - ARTICLES[b].article);
  const inCatalog = schedule.sections.filter((s) => courses[s.code]?.source === 'catalog.csv').length;
  return html`<details class="cites"><summary>${t('sources')} (${rules.length + 2 + (inCatalog ? 1 : 0)})</summary><ul>
    ${rules.map((r) => html`<li><div class="src"><code>registration-guide.md</code> ${t('src_guide', { n: ARTICLES[r].article, p: ARTICLES[r].page })}</div><q>${ARTICLES[r][getLang()]}</q></li>`)}
    ${inCatalog > 0 && html`<li><div class="src"><code>catalog.csv</code> ${t('src_catalog', { n: inCatalog })}</div></li>`}
    <li><div class="src"><code>timetable_2026-2.csv</code> ${t('src_timetable', { n: schedule.sections.length })}</div></li>
    <li><div class="src"><b>${t('src_record')}</b> ${t('src_record_text', { n: counted, gpa: summary.gpa ?? '—' })}</div></li></ul>
    <p class="row"><a href="/data/registration-guide.md" target="_blank" rel="noopener">registration-guide.md</a> <a href="/data/catalog.csv" target="_blank" rel="noopener">catalog.csv</a></p></details>`;
}

export function reasonText(r, courses) {
  const p = { ...r.params };
  if (p.code) p.code = nameOf(courses, p.code);
  if (p.with) p.with = names(courses, p.with);
  return t('r_' + r.id, p);
}
export function mismatchText(m, courses) {
  const p = { ...m.params };
  if (m.id === 'major') { p.stated = t(p.stated); p.selected = t(p.selected); }
  if (p.code) p.code = nameOf(courses, p.code);
  if (p.prereq) p.prereq = nameOf(courses, p.prereq);
  return t('mm_' + m.id, p);
}
