// Pure domain rules (no DOM, no I/O). Runs in the browser and inside the API server.

export const POINTS = { A: 4, 'A-': 3.7, 'B+': 3.3, B: 3, 'B-': 2.7, 'C+': 2.3, C: 2, 'C-': 1.7, 'D+': 1.3, D: 1, F: 0 };
export const GRADES = [...Object.keys(POINTS), 'W', 'I', 'P'];
export const DAYS = ['Sat', 'Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
export const MAJORS = ['CS', 'SE', 'CY', 'CIS', 'BIT', 'DSAI'];
// Letter (Latin or Arabic), digit and symbol, all required. Shared by the server check and the signup form.
export const strongPassword = (p) => /[A-Za-zء-ي]/.test(p) && /[0-9٠-٩]/.test(p) && /[^A-Za-z0-9ء-ي٠-٩\s]/.test(p);
export const ROW_TERM = /^\d{4}-[12S]$/;
export const OFFER_TERM = /^(\d{4}-[12S]|S)$/;
export const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
export const isSummer = (term) => /S$/.test(term || '');

const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
export const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
export const fromMin = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');

/* ---------- CSV ---------- */
export function parseCSV(text) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  const src = String(text).replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const head = (rows.shift() || []).map((h) => h.trim().toLowerCase());
  return rows.filter((r) => r.some((x) => x.trim())).map((r) => {
    const o = {};
    head.forEach((h, i) => { o[h] = (r[i] || '').trim(); });
    return o;
  });
}

/* ---------- Transcript rows ---------- */
// Right-to-left PDFs flip signs ("-A"), and scans confuse a few glyphs.
export function normGrade(g) {
  let s = String(g ?? '').trim().toUpperCase().replace(/[−–—]/g, '-').replace(/\s/g, '');
  const m = s.match(/^([+-])([A-D])$/);
  if (m) s = m[2] + m[1];
  return s;
}

const termKey = (t) => (ROW_TERM.test(t) ? Number(t.slice(0, 4)) * 10 + (t[5] === 'S' ? 3 : Number(t[5])) : 0);
// Arabic letter variants folded together, for matching course names typed by students.
export const bareText = (s) => bare(s);
const bare = (s) => String(s || '').replace(/[إأآا]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[^\u0621-\u064Aa-zA-Z0-9]/g, '').toLowerCase();

function distance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

export function suggestCourses(code, name, courses, preferred = []) {
  const c = String(code || '').replace(/\s/g, ''), n = bare(name);
  const pref = new Set(preferred);
  return Object.values(courses).map((k) => {
    let score = 0;
    if (c.length >= 3 && k.code.startsWith(c)) score += 6;
    if (c.length >= 5) { const d = distance(c, k.code); if (d <= 3) score += 7 - d * 1.5; }
    if (n.length >= 3) {
      const kn = bare(k.name);
      if (kn === n) score += 9; else if (kn.includes(n) || n.includes(kn)) score += 5;
    }
    if (score && pref.has(k.code)) score += 1;
    return { code: k.code, name: k.name, name_en: k.name_en, credits: k.credits, score };
  }).filter((x) => x.score >= 2.5).sort((a, b) => b.score - a.score || (a.code < b.code ? -1 : 1)).slice(0, 4);
}

// Returns { rows, file_errors }. A row with an error is left out of every calculation until it is fixed.
export function validateRows(rawRows, courses, preferred = []) {
  const errors = [];
  const rows = rawRows.map((r) => ({ ...r, code: String(r.code || '').trim(), grade: normGrade(r.grade), term: String(r.term || '').trim().toUpperCase() }));
  const groups = {};
  for (const r of rows) {
    if (!courses[r.code]) {
      const suggestions = suggestCourses(r.code, r.name, courses, preferred);
      const partial = r.code.length < 9 || suggestions.some((s) => r.code && s.code !== r.code && s.code.startsWith(r.code));
      errors.push({ row: r.id, field: 'code', type: partial ? 'incomplete_code' : 'unknown_code', suggestions });
    }
    if (!GRADES.includes(r.grade)) errors.push({ row: r.id, field: 'grade', type: 'invalid_grade', suggestions: [] });
    if (!ROW_TERM.test(r.term)) errors.push({ row: r.id, field: 'term', type: 'invalid_term', suggestions: [] });
    if (r.code) (groups[r.code + '|' + r.term] ||= []).push(r);
  }
  // The same course twice in one term is a file error; in different terms it is a retake (Article 12).
  for (const g of Object.values(groups)) if (g.length > 1) for (const r of g) errors.push({ row: r.id, field: 'grade', type: 'duplicate_grade', suggestions: [] });
  return { rows, file_errors: errors };
}

/* ---------- Academic summary ---------- */
export function summarize(rows, courses) {
  const list = rows.map((r, i) => ({ ...r, i, credits: courses[r.code]?.credits ?? Number(r.credits) })).sort((a, b) => termKey(a.term) - termKey(b.term) || a.i - b.i);
  const latest = {}, passed = {}, strong = {}, incomplete = {};
  for (const r of list) {
    if (r.grade in POINTS) { latest[r.code] = r; delete incomplete[r.code]; }
    if (r.grade === 'I') incomplete[r.code] = r;
    if (POINTS[r.grade] >= 1 || r.grade === 'P') passed[r.code] = r.credits;
    if (POINTS[r.grade] >= 2 || r.grade === 'P') strong[r.code] = true;
  }
  const counted = Object.values(latest);
  const hours = counted.reduce((s, r) => s + r.credits, 0);
  const points = counted.reduce((s, r) => s + r.credits * POINTS[r.grade], 0);
  return {
    gpa: hours ? round2(points / hours) : null, counted_hours: hours, points: round2(points),
    completed_hours: Object.values(passed).reduce((s, c) => s + c, 0),
    latest: Object.fromEntries(counted.map((r) => [r.code, r.grade])),
    passed: Object.keys(passed), strong: Object.keys(strong), incomplete: Object.keys(incomplete),
  };
}

export const isProbation = (gpa) => gpa !== null && gpa !== undefined && gpa < 2;
export function standing(gpa) {
  if (gpa === null || gpa === undefined) return 'none';
  return gpa >= 3.65 ? 'excellent' : gpa >= 3 ? 'very_good' : gpa >= 2.5 ? 'good' : gpa >= 2 ? 'pass' : 'probation';
}

export function mismatches({ rows, good, stated, summary, courses, major }) {
  const out = [], s = stated || {};
  const hasErrors = good.length !== rows.length;
  if (s.gpa != null && summary.gpa != null && Math.abs(s.gpa - summary.gpa) > 0.01) out.push({ id: 'gpa', params: { stated: s.gpa, computed: summary.gpa }, partial: hasErrors });
  if (s.hours != null && s.hours !== summary.completed_hours) out.push({ id: 'hours', params: { stated: s.hours, computed: summary.completed_hours }, partial: hasErrors });
  if (s.major && s.major !== major) out.push({ id: 'major', params: { stated: s.major, selected: major } });
  const seen = {};
  for (const r of [...good].sort((a, b) => termKey(a.term) - termKey(b.term))) {
    const c = courses[r.code];
    if (r.credits !== '' && r.credits != null && Number(r.credits) !== c.credits) out.push({ id: 'credits', params: { code: r.code, stated: Number(r.credits), catalog: c.credits } });
    if (!c.placement_exempt) for (const p of c.prereqs || []) {
      const ok = good.some((x) => x.code === p && termKey(x.term) < termKey(r.term) && (POINTS[x.grade] >= 1 || x.grade === 'P'));
      if (!ok) out.push({ id: 'prereq', params: { code: r.code, prereq: p } });
    }
    if (seen[r.code] >= 2 && r.grade !== 'W') out.push({ id: 'retake', params: { code: r.code } });
    if (POINTS[r.grade] !== undefined) seen[r.code] = Math.max(seen[r.code] || 0, POINTS[r.grade]);
  }
  return out;
}

/* ---------- Conflicts and policy ---------- */
export function overlap(a, b) {
  if (!a.start || !b.start) return [];
  const from = Math.max(toMin(a.start), toMin(b.start)), to = Math.min(toMin(a.end), toMin(b.end));
  if (to <= from) return [];
  return a.days.filter((d) => b.days.includes(d)).map((day) => ({ a: a.id, b: b.id, code_a: a.code, code_b: b.code, day, from: fromMin(from), to: fromMin(to), minutes: to - from }));
}
export function findConflicts(sections) {
  const out = [];
  for (let i = 0; i < sections.length; i++) for (let j = i + 1; j < sections.length; j++) out.push(...overlap(sections[i], sections[j]));
  return out;
}

// A student who can finish the plan this term with 21 hours or fewer counts as graduating.
export const GRADUATING_MAX = 21;
export const isGraduating = (remaining) => remaining !== null && remaining !== undefined && remaining > 0 && remaining <= GRADUATING_MAX;

// Main term: 12-18 hours. A graduating student may take up to 21 directly; GPA >= 3.0 may reach 21 with advisor approval.
export function limits(gpa, term, remaining = null) {
  const probation = isProbation(gpa);
  if (isSummer(term)) return { probation, min: 0, max: 9, absolute: 9, hard: probation ? 1 : 2, overload: false, graduating: false };
  if (probation) return { probation, min: 12, max: 12, absolute: 12, hard: 1, overload: false, graduating: false };
  const overload = gpa !== null && gpa !== undefined && gpa >= 3, graduating = isGraduating(remaining);
  return { probation, min: 12, max: graduating ? GRADUATING_MAX : 18, absolute: overload || graduating ? 21 : 18, hard: 2, overload, graduating };
}
// The catalog lists only part of a plan's hours (no electives), so the hours stated on the transcript count when higher.
export const remainingHours = (curriculum, summary, stated) => (curriculum?.total_hours ? curriculum.total_hours - Math.max(summary.completed_hours, stated?.hours ?? 0) : null);

export const isFull = (s) => s.capacity != null && s.enrolled != null && s.enrolled >= s.capacity;
const diffOf = (s, courses) => s.difficulty ?? courses[s.code]?.difficulty ?? null;

function prereqState(course, summary) {
  if (!course || course.prereq_status === 'unknown') return { ok: true, unverified: true, missing: [] };
  const missing = course.prereqs.filter((p) => !summary.passed.includes(p));
  if (missing.length && course.placement_exempt) return { ok: true, unverified: true, missing: [] };
  const hours = course.min_hours && summary.completed_hours < course.min_hours;
  return { ok: !missing.length && !hours, missing, hours: hours ? course.min_hours : null };
}

// ctx: { courses, summary, term, curriculum }
export function evaluate(sections, ctx, missingSections = []) {
  const { courses, summary, term, curriculum } = ctx;
  const remaining = remainingHours(curriculum, summary, ctx.stated);
  const lim = limits(summary.gpa, term, remaining);
  const credits = sections.reduce((s, x) => s + courses[x.code].credits, 0);
  const codes = sections.map((s) => s.code);
  const diffs = sections.map((s) => diffOf(s, courses));
  const hard = diffs.filter((d) => d >= 4).length;
  const conflicts = findConflicts(sections);
  const checks = [];
  const add = (id, status, params = {}, rule = id) => checks.push({ id, status, params, rule });

  // Credit load
  let needsApproval = false;
  if (isSummer(term)) add('summer', credits > 9 ? 'block' : 'ok', { credits, max: 9 });
  else if (lim.probation) add('probation', credits > 12 ? 'block' : 'ok', { credits, max: 12, gpa: summary.gpa });
  else if (credits > 21) add('overload_max', 'block', { credits, max: 21 });
  else if (credits > 18 && lim.graduating) add('graduating_load', 'ok', { credits, max: GRADUATING_MAX, remaining });
  else if (credits > 18) { needsApproval = lim.overload; add('overload', lim.overload ? 'warn' : 'block', { credits, gpa: summary.gpa ?? '—' }); }
  else add('credit_max', 'ok', { credits, max: 18 });
  if (lim.min) {
    const graduating = remaining !== null && remaining <= credits;
    add('credit_min', credits >= lim.min || graduating ? 'ok' : 'block', { credits, min: lim.min });
  }
  // Difficulty
  const unknownDiff = diffs.filter((d) => d == null).length;
  add('difficulty', hard > lim.hard ? 'block' : hard + unknownDiff > lim.hard ? 'unverified' : 'ok', { hard, max: lim.hard, unknown: unknownDiff }, lim.probation ? 'difficulty_probation' : 'difficulty');
  // Time, sections, seats
  add('conflict', conflicts.length ? 'block' : 'ok', { count: conflicts.length, pairs: (sections.length * (sections.length - 1)) / 2 });
  const dup = codes.filter((c, i) => codes.indexOf(c) !== i);
  if (dup.length) add('one_section', 'block', { codes: dup });
  const full = sections.filter(isFull).map((s) => s.code);
  const noSeats = sections.filter((s) => s.capacity == null || s.enrolled == null).length;
  add('capacity', full.length ? 'block' : noSeats ? 'unverified' : 'ok', { codes: full, unknown: noSeats });
  if (missingSections.length) add('offered', 'block', { count: missingSections.length });
  // Eligibility
  const unverified = [];
  for (const code of new Set(codes)) {
    const p = prereqState(courses[code], summary);
    if (p.unverified) unverified.push(code);
    else if (!p.ok) add('prereq', 'block', { code, missing: p.missing, hours: p.hours });
    const co = (courses[code].coreqs || []).filter((c) => !codes.includes(c) && !summary.passed.includes(c));
    if (co.length) add('coreq', 'block', { code, missing: co });
    if (summary.strong.includes(code)) add('retake', 'block', { code });
  }
  if (unverified.length) add('fallback', 'unverified', { codes: unverified });
  else add('prereq', checks.some((c) => c.id === 'prereq') ? 'skip' : 'ok', { missing: [] });

  const slots = {};
  for (const s of sections) for (const d of s.days) if (s.start) (slots[d] ||= []).push([toMin(s.start), toMin(s.end)]);
  let gaps = 0;
  for (const d of Object.values(slots)) { d.sort((a, b) => a[0] - b[0]); for (let i = 1; i < d.length; i++) gaps += Math.max(0, d[i][0] - d[i - 1][1]); }
  const known = diffs.filter((d) => d != null);
  const shown = checks.filter((c) => c.status !== 'skip');
  return {
    credits, hard, conflicts, checks: shown, needs_approval: needsApproval,
    blocked: shown.some((c) => c.status === 'block'),
    days: DAYS.filter((d) => slots[d]), gap_minutes: gaps,
    avg_difficulty: known.length ? round2(known.reduce((a, b) => a + b, 0) / known.length) : null,
  };
}

/* ---------- Schedule generation ---------- */
function dependents(code, courses, pool) {
  const seen = new Set();
  const walk = (c) => { for (const k of pool) if (!seen.has(k) && courses[k]?.prereqs?.includes(c)) { seen.add(k); walk(k); } };
  walk(code);
  return seen.size;
}

// Whether a section respects the student's wishes: days kept free and the hours they want to be on campus.
export function fitsPrefs(s, prefs) {
  if (!prefs) return true;
  if (prefs.avoid_days?.length && s.days.some((d) => prefs.avoid_days.includes(d))) return false;
  if (prefs.earliest && s.start && toMin(s.start) < toMin(prefs.earliest)) return false;
  if (prefs.latest && s.end && toMin(s.end) > toMin(prefs.latest)) return false;
  return true;
}

// Which curriculum courses the student could take this term, and why the rest are out.
// ctx.prefs (optional): { exclude: [codes], avoid_days: ['Thu'], earliest: 'HH:MM', latest: 'HH:MM' }.
export function eligibleUnits(ctx) {
  const { courses, summary, sections, curriculum, prefs } = ctx;
  const units = [], excluded = [], used = new Set(), dropped = new Set(prefs?.exclude || []);
  const byCode = {};
  for (const s of sections) (byCode[s.code] ||= []).push(s);
  const open = (code) => (byCode[code] || []).filter((s) => s.start && !isFull(s) && fitsPrefs(s, prefs));
  for (const code of curriculum.courses) {
    const c = courses[code];
    if (!c || used.has(code) || summary.strong.includes(code)) continue;
    if (dropped.has(code)) { excluded.push({ code, reason: 'excluded' }); continue; }
    const isPassed = summary.passed.includes(code);
    if (!byCode[code]) { if (!isPassed) excluded.push({ code, reason: 'offered' }); continue; }
    if (!open(code).length) {
      const free = byCode[code].filter((s) => s.start && !isFull(s));
      excluded.push({ code, reason: byCode[code].every(isFull) ? 'capacity' : free.length ? 'prefs' : 'no_time' });
      continue;
    }
    const p = prereqState(c, summary);
    if (!p.ok) { excluded.push({ code, reason: 'prereq', missing: p.missing, hours: p.hours }); continue; }
    const co = (c.coreqs || []).filter((x) => !summary.passed.includes(x));
    const bad = co.find((x) => !courses[x] || dropped.has(x) || !open(x).length);
    if (bad) { excluded.push({ code, reason: 'coreq', missing: [bad] }); continue; }
    // The corequisite comes along, so its own prerequisites have to hold too.
    const blockedCo = co.map((x) => prereqState(courses[x], summary)).find((x) => !x.ok);
    if (blockedCo) { excluded.push({ code, reason: 'prereq', missing: blockedCo.missing, hours: blockedCo.hours }); continue; }
    const group = [code, ...co];
    group.forEach((x) => used.add(x));

    // Sections with identical times are interchangeable, so keep one of each.
    let combos = [[]];
    for (const g of group) {
      const seen = new Set();
      const list = open(g).filter((s) => { const k = s.days.join() + s.start + s.end; return !seen.has(k) && seen.add(k); });
      const next = [];
      for (const base of combos) for (const s of list) if (!base.some((b) => overlap(b, s).length)) next.push([...base, s]);
      combos = next;
    }
    if (!combos.length) { excluded.push({ code, reason: 'conflict' }); continue; }
    const old = summary.latest[code];
    const unlocks = dependents(code, courses, curriculum.courses);
    const level = c.year ?? Number(code.slice(-3, -2)) ?? 3;
    units.push({
      codes: group, combos, unlocks, retake: old && POINTS[old] < 2 ? old : null, unverified: !!p.unverified,
      credits: group.reduce((s, g) => s + courses[g].credits, 0),
      hard: group.filter((g) => courses[g].difficulty >= 4).length,
      difficulty: Math.max(...group.map((g) => courses[g].difficulty ?? 3)),
      priority: Math.min(unlocks, 6) + (old === 'F' ? 5 : 0) + (5 - level) - (isPassed && old !== 'F' ? 3 : 0),
    });
  }
  units.sort((a, b) => b.priority - a.priority || (a.codes[0] < b.codes[0] ? -1 : 1));
  return { units, excluded };
}

const STRATEGIES = {
  balanced: { prio: 3, diff: 1, day: 1, gap: 0.01, under: 8, over: 8 },
  light: { prio: 1, diff: 5, day: 1, gap: 0.01, under: 12, over: 5 },
  compact: { prio: 1, diff: 1, day: 14, gap: 0.05, under: 7, over: 7 },
};

function spread(secs) {
  const slots = {};
  for (const s of secs) for (const d of s.days) (slots[d] ||= []).push([toMin(s.start), toMin(s.end)]);
  let gap = 0;
  const days = Object.values(slots);
  for (const d of days) { d.sort((a, b) => a[0] - b[0]); for (let i = 1; i < d.length; i++) gap += d[i][0] - d[i - 1][1]; }
  return { days: days.length, gap };
}

function search(units, cap, maxHard, target, w) {
  const WIDTH = 120;
  const clash = new Map();
  const clashes = (a, b) => {
    const k = a.id < b.id ? a.id + b.id : b.id + a.id;
    let v = clash.get(k);
    if (v === undefined) { v = overlap(a, b).length > 0; clash.set(k, v); }
    return v;
  };
  const score = (st) => {
    const { days, gap } = spread(st.secs);
    const short = target - st.credits;
    return st.prio * w.prio - st.diff * w.diff - days * w.day - gap * w.gap - (short > 0 ? short * w.under : -short * w.over);
  };
  const start = { secs: [], units: [], credits: 0, hard: 0, prio: 0, diff: 0 };
  start.score = score(start);
  let beam = [start];
  // Place the courses with the fewest options first; flexible ones can fit around them.
  for (const u of [...units].sort((a, b) => a.combos.length - b.combos.length || b.priority - a.priority)) {
    const next = [...beam];
    for (const st of beam) {
      if (st.credits + u.credits > cap || st.hard + u.hard > maxHard) continue;
      if (st.secs.some((s) => u.codes.includes(s.code))) continue; // already in, through a course it pairs with
      for (const combo of u.combos) {
        if (combo.some((c) => st.secs.some((s) => clashes(c, s)))) continue;
        const n = { secs: [...st.secs, ...combo], units: [...st.units, u], credits: st.credits + u.credits, hard: st.hard + u.hard, prio: st.prio + u.priority, diff: st.diff + Math.max(0, u.difficulty - 2) };
        n.score = score(n);
        next.push(n);
      }
    }
    next.sort((a, b) => b.score - a.score);
    const perSet = {};
    beam = [];
    for (const st of next) {
      const k = st.units.map((x) => x.codes[0]).join();
      if ((perSet[k] = (perSet[k] || 0) + 1) <= 8) beam.push(st);
      if (beam.length >= WIDTH) break;
    }
  }
  return beam.filter((s) => s.secs.length);
}

// Three suggestions with different goals. `target` lets a graduating student, or one with GPA ≥ 3.0, aim above 18.
// `include` lists courses the student asked for: they are placed first wherever they fit.
export function generateSchedules(ctx, target, include = []) {
  const lim = limits(ctx.summary.gpa, ctx.term, remainingHours(ctx.curriculum, ctx.summary, ctx.stated));
  const cap = Math.min(target || lim.max, lim.absolute);
  const { units: all, excluded } = eligibleUnits(ctx);
  const wanted = new Set(include);
  const units = all.map((u) => (u.codes.some((c) => wanted.has(c)) ? { ...u, priority: u.priority + 100 } : u));
  const goals = {
    balanced: cap,
    light: isSummer(ctx.term) ? Math.min(6, cap) : Math.min(12, cap),
    compact: isSummer(ctx.term) ? cap : Math.max(Math.min(15, cap), cap - 3),
  };
  const taken = new Set(), takenSets = new Set(), schedules = [];
  for (const key of Object.keys(STRATEGIES)) {
    const found = search(units, cap, lim.hard, goals[key], STRATEGIES[key]);
    const sig = (s) => s.secs.map((x) => x.id).sort().join();
    const setOf = (s) => s.units.map((x) => x.codes[0]).sort().join();
    const legal = found.filter((s) => s.credits >= lim.min);
    const pool = (legal.length ? legal : found).filter((s) => !taken.has(sig(s)));
    if (!pool.length) continue;
    // Prefer a different set of courses when it costs little, so the comparison is worth making.
    const dayLimit = key === 'compact' ? Math.min(...pool.map((s) => spread(s.secs).days)) : 7;
    const fits = pool.filter((s) => spread(s.secs).days <= dayLimit);
    // The balanced option promises to come close to the allowance, so credits come first there.
    if (key === 'balanced') fits.sort((a, b) => Math.abs(goals[key] - a.credits) - Math.abs(goals[key] - b.credits) || b.score - a.score);
    const pick = fits.find((s) => !takenSets.has(setOf(s)) && fits[0].score - s.score < 10) || fits[0];
    taken.add(sig(pick)); takenSets.add(setOf(pick));
    const reasons = [{ id: 'goal_' + key, params: { credits: pick.credits, target: goals[key] } }];
    const top = [...pick.units].filter((u) => u.unlocks).sort((a, b) => b.unlocks - a.unlocks)[0];
    if (top) reasons.push({ id: 'unlocks', params: { code: top.codes[0], count: top.unlocks }, cite: 'catalog' });
    for (const u of pick.units) if (u.retake) reasons.push({ id: 'retake', params: { code: u.codes[0], grade: u.retake }, rule: 'retake_gpa' });
    for (const u of pick.units) if (u.codes.length > 1) reasons.push({ id: 'pair', params: { code: u.codes[0], with: u.codes.slice(1) }, rule: 'coreq' });
    if (lim.probation) reasons.push({ id: 'probation', params: { gpa: ctx.summary.gpa }, rule: 'probation' });
    if (lim.graduating && pick.credits > 18) reasons.push({ id: 'graduating', params: { credits: pick.credits }, rule: 'graduating_load' });
    schedules.push({ key, section_ids: pick.secs.map((s) => s.id), reasons });
  }
  // Why each requested course is or is not in the suggestions.
  const placed = new Set(schedules.flatMap((s) => s.section_ids.map((id) => ctx.sections.find((x) => x.id === id)?.code)));
  const requested = include.map((code) => {
    if (!ctx.curriculum.courses.includes(code)) return { code, status: 'not_in_plan' };
    if (placed.has(code)) return { code, status: 'placed' };
    // Article 12: no retake after C or higher.
    if (ctx.summary.strong.includes(code)) return { code, status: 'passed', grade: ctx.summary.latest[code] || 'P' };
    if (!ctx.sections.some((s) => s.code === code)) return { code, status: 'offered' };
    const why = excluded.find((e) => e.code === code);
    return { code, status: why ? why.reason : 'no_room', missing: why?.missing, hours: why?.hours };
  });
  return { schedules, excluded, requested };
}

/* ---------- Alerts and GPA simulation ---------- */
export function smartAlerts({ summary, courses, curriculum, sections, term }) {
  const out = [];
  const { units, excluded } = eligibleUnits({ summary, courses, curriculum, sections, term });
  if (isProbation(summary.gpa)) out.push({ id: 'probation', level: 'high', params: { gpa: summary.gpa }, rule: 'probation' });
  for (const code of summary.incomplete) out.push({ id: 'incomplete', level: 'high', params: { code }, rule: 'incomplete' });
  const blockers = units.filter((u) => u.unlocks >= 2).sort((a, b) => b.unlocks - a.unlocks).slice(0, 2);
  for (const u of blockers) out.push({ id: 'bottleneck', level: 'mid', params: { code: u.codes[0], count: u.unlocks }, cite: 'catalog' });
  const failed = Object.keys(summary.latest).filter((c) => summary.latest[c] === 'F');
  for (const code of failed) out.push({ id: sections.some((s) => s.code === code) ? 'failed_offered' : 'failed_not_offered', level: 'mid', params: { code }, rule: 'retake_gpa' });
  const absent = excluded.filter((e) => e.reason === 'offered').map((e) => e.code);
  if (absent.length) out.push({ id: 'not_offered', level: 'low', params: { codes: absent }, rule: 'offered' });
  for (const u of units) for (const code of u.codes) {
    const list = sections.filter((s) => s.code === code && s.capacity != null && s.enrolled != null);
    if (list.length && list.length === sections.filter((s) => s.code === code).length) {
      const left = list.reduce((n, s) => n + Math.max(0, s.capacity - s.enrolled), 0);
      if (left <= 5) out.push({ id: 'seats_low', level: 'high', params: { code, left }, rule: 'capacity' });
    }
  }
  if (curriculum.status === 'provisional') out.push({ id: 'provisional', level: 'mid', params: {}, rule: 'fallback' });
  return out;
}

export function simulateGpa(goodRows, planned, courses) {
  const rows = [...goodRows, ...planned.filter((p) => p.grade).map((p, i) => ({ id: 'sim' + i, code: p.code, grade: p.grade, term: '9999-1', credits: courses[p.code].credits }))];
  return summarize(rows, courses);
}
