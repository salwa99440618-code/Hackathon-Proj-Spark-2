// Application API: every route, permission check and privacy rule lives here.
// The server runs this file against SQLite; the browser runs it in memory only when the server is unreachable.
//
// host = { now(), hash(pw), verify(pw, hash), token(), sha(text), randomInt(max), demo: bool, adminPassword }
import * as E from './engine.js';
import { NAMES_EN } from './names-en.js';

const COLLECTIONS = ['users', 'sessions', 'otps', 'courses', 'sections', 'curricula', 'plans', 'offers', 'reviews', 'audit', 'outbox', 'meta'];
const MAX_ROWS = 200;

class ApiError extends Error {
  constructor(status, code, extra) { super(code); this.status = status; this.code = code; this.extra = extra; }
}
const fail = (status, code, extra) => { throw new ApiError(status, code, extra); };
const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const isEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s);
const splitCodes = (v) => (Array.isArray(v) ? v : String(v || '').split(/[|;,\s]+/)).map((x) => String(x).trim()).filter(Boolean);
const numOrNull = (v) => (v === '' || v === null || v === undefined ? null : Number(v));

export function createApp(host, { stored, catalogCsv, timetableCsv }) {
  const db = Object.fromEntries(COLLECTIONS.map((c) => [c, new Map()]));
  let writes = [], undo = [];
  const attempts = {};

  /* ---------- store ---------- */
  const get = (c, id) => db[c].get(String(id));
  const all = (c) => [...db[c].values()];
  const put = (c, o) => {
    const id = String(o.id);
    undo.push([c, id, db[c].get(id)]);
    db[c].set(id, o);
    writes.push({ c, id, json: JSON.stringify(o) });
    return o;
  };
  const del = (c, id) => {
    id = String(id);
    if (!db[c].has(id)) return;
    undo.push([c, id, db[c].get(id)]);
    db[c].delete(id);
    writes.push({ c, id, json: null });
  };
  const rollback = () => { for (const [c, id, old] of undo.reverse()) if (old === undefined) db[c].delete(id); else db[c].set(id, old); };
  const newId = (p) => p + '_' + host.token().slice(0, 12);
  const audit = (actor, action, target, detail = {}) => {
    const seq = (get('meta', 'seq')?.value || 0) + 1;
    put('meta', { id: 'seq', value: seq });
    put('audit', { id: String(seq), at: host.now(), actor, action, target, detail });
  };

  /* ---------- seed ---------- */
  function courseFrom(r, source) {
    const pre = splitCodes(r.prerequisites), hours = pre.find((p) => /^\d+CH$/i.test(p));
    return {
      id: r.code, code: r.code, name: r.name, name_en: r.name_en || NAMES_EN[r.code] || r.name, credits: Number(r.credits),
      prereqs: pre.filter((p) => !/CH$/i.test(p)), min_hours: hours ? parseInt(hours, 10) : null, coreqs: splitCodes(r.corequisites),
      year: numOrNull(r.year), difficulty: numOrNull(r.difficulty), notes: r.notes || '', placement_exempt: /أو النجاح في امتحان المستوى/.test(r.notes || ''),
      prereq_status: source === 'timetable' ? 'unknown' : 'verified', source,
    };
  }
  const sectionFrom = (r) => ({
    id: `${r.term}-${r.code}-${r.section}`, term: r.term, code: r.code, section: String(r.section), days: splitCodes(r.days), start: r.start || '', end: r.end || '',
    room: r.room || '', instructor: r.instructor || '', difficulty: numOrNull(r.difficulty), capacity: numOrNull(r.capacity), enrolled: numOrNull(r.enrolled),
  });

  function seed() {
    const catalog = E.parseCSV(catalogCsv), timetable = E.parseCSV(timetableCsv);
    for (const r of catalog) put('courses', courseFrom(r, 'catalog.csv'));
    for (const r of timetable) {
      if (!get('courses', r.code)) put('courses', courseFrom({ code: r.code, name: r.name, credits: r.credits }, 'timetable'));
      put('sections', sectionFrom(r));
    }
    const codes = (re) => [...new Set(timetable.map((r) => r.code).filter((c) => re.test(c)))].sort();
    const cur = (id, name, name_en, total_hours, courses, status) => put('curricula', { id: id + '-2026', major: id, name, name_en, total_hours, courses, status, active: true });
    cur('CS', 'خطة علم الحاسوب 2026', 'Computer Science Plan 2026', 132, catalog.map((r) => r.code).filter((c) => !/099$/.test(c)), 'complete');
    // No published plan exists for these two majors: only their offered department courses are known.
    cur('SE', 'خطة هندسة البرمجيات (مؤقتة)', 'Software Engineering Plan (provisional)', null, codes(/^2010031/), 'provisional');
    cur('CY', 'خطة الأمن السيبراني (مؤقتة)', 'Cybersecurity Plan (provisional)', null, codes(/^2010043/), 'provisional');
    const user = (o) => put('users', { language_pref: null, created_at: host.now(), status: 'active', demo: false, ...o });
    if (host.adminPassword) user({ id: 'u_admin', role: 'admin', username: 'admin', email: 'admin@northfield.example', full_name: 'Registrar', password: host.hash(host.adminPassword), anonymized_id: 'Admin #R001' });
    if (host.demo) {
      user({ id: 'demo_student', role: 'student', demo: true, username: 'demo.student', university_id: '2240457', full_name: 'Demo Student', major: 'CS', anonymized_id: 'Student #A402' });
      user({ id: 'demo_admin', role: 'admin', demo: true, username: 'demo.admin', full_name: 'Demo Admin', anonymized_id: 'Admin #D001' });
      user({ id: 'demo_helper', role: 'helper', demo: true, email: 'demo.helper@northfield.example', full_name: 'Demo Helper', employee_id: 'E-1001', major: 'CS', anonymized_id: 'Helper #H201' });
      const pending = (id, full_name, email, employee_id, major, anon) => user({ id, role: 'helper', demo: true, status: 'pending', full_name, email, employee_id, major, anonymized_id: anon });
      pending('demo_pending_se', 'Applicant One (demo)', 'applicant.one@northfield.example', 'E-1044', 'SE', 'Helper #H318');
      pending('demo_pending_cy', 'Applicant Two (demo)', 'applicant.two@northfield.example', 'E-1052', 'CY', 'Helper #H327');
    }
    put('meta', { id: 'seeded', value: 1 });
    audit('System', 'seed', 'catalog.csv + timetable_2026-2.csv', { courses: db.courses.size, sections: db.sections.size });
  }
  for (const row of stored || []) db[row.c]?.set(row.id, JSON.parse(row.json));
  if (!get('meta', 'seeded')) seed();
  const seedWrites = writes;
  writes = []; undo = [];

  /* ---------- identity ---------- */
  const me = (u) => ({ role: u.role, status: u.status, anonymized_id: u.anonymized_id, language_pref: u.language_pref, major: u.major || null, demo: u.demo, ...(u.role === 'student' ? { username: u.full_name || u.username || u.email || u.university_id } : {}) });
  function openSession(u) {
    const token = host.token();
    for (const s of all('sessions')) if (s.expires < host.now()) del('sessions', s.id);
    put('sessions', { id: host.sha(token), user: u.id, expires: host.now() + 7 * 864e5 });
    return { body: { user: me(u) }, token };
  }
  function anonId(prefix, letters) {
    for (;;) {
      const id = `${prefix} #${letters[host.randomInt(letters.length)]}${100 + host.randomInt(900)}`;
      if (!all('users').some((u) => u.anonymized_id === id)) return id;
    }
  }
  function throttle(key) {
    const now = host.now(), a = (attempts[key] || []).filter((t) => now - t < 15 * 60e3);
    if (a.length >= 10) fail(429, 'too_many_attempts');
    a.push(now); attempts[key] = a;
  }
  const checkPassword = (b) => {
    if (typeof b.password !== 'string' || b.password.length < 8 || b.password.length > 128) fail(422, 'password_short', { field: 'password' });
    if (b.password !== b.confirm) fail(422, 'password_mismatch', { field: 'confirm' });
  };
  const checkMajor = (m) => (E.MAJORS.includes(m) ? m : fail(422, 'major_required', { field: 'major' }));
  const mail = (to, kind, params) => put('outbox', { id: newId('m'), at: host.now(), to, kind, params });

  function sendOtp(otp) {
    const code = String(host.randomInt(1e6)).padStart(6, '0');
    put('otps', { ...otp, code: host.sha(otp.id + code), tries: 0, sent_at: host.now(), expires: host.now() + 10 * 60e3 });
    // No mail service is connected, so demo mode returns the code to display. Never exposed otherwise.
    return { verify_id: otp.id, expires_in: 600, ...(host.demo ? { demo_code: code } : {}) };
  }

  /* ---------- students ---------- */
  const courseMap = () => Object.fromEntries(all('courses').map((c) => [c.code, c]));
  const curriculumFor = (major) => all('curricula').find((c) => c.major === major && c.active) || { id: 'none', major, courses: [], total_hours: null, status: 'provisional', name: '', name_en: '' };
  const termSections = (term) => all('sections').filter((s) => s.term === term);

  function context(u, term) {
    const plan = get('plans', u.id), courses = courseMap(), curriculum = curriculumFor(u.major);
    const checked = E.validateRows(plan?.rows || [], courses, curriculum.courses);
    const bad = new Set(checked.file_errors.map((e) => e.row));
    const good = checked.rows.filter((r) => !bad.has(r.id));
    const summary = E.summarize(good, courses);
    return { plan, courses, curriculum, ...checked, good, summary, term, sections: termSections(term), stated: plan?.stated, major: u.major };
  }
  function present(schedule, ctx) {
    const found = schedule.section_ids.map((id) => get('sections', id));
    const sections = found.filter(Boolean);
    return { ...schedule, sections, eval: E.evaluate(sections, ctx, schedule.section_ids.filter((id, i) => !found[i])) };
  }
  const publicReview = (r) => r && { id: r.id, status: r.status, question: r.question, at: r.at, preferred: r.preferred, reply: r.reply || null };
  const reviewOf = (uid) => all('reviews').filter((r) => r.student === uid).sort((a, b) => b.at - a.at)[0];
  const sameSet = (a, b) => a.length === b.length && [...a].sort().join() === [...b].sort().join();
  function overloadApproved(uid, ids) {
    const r = reviewOf(uid), key = r?.reply?.recommended;
    return !!key && sameSet(r.schedules.find((s) => s.key === key).section_ids, ids);
  }

  function studentState(u) {
    const offer = get('offers', u.id), term = offer?.term || '2026-2', ctx = context(u, term);
    const review = reviewOf(u.id);
    return {
      user: me(u),
      plan: ctx.plan ? { rows: ctx.rows, stated: ctx.plan.stated, source: ctx.plan.source, uploaded_at: ctx.plan.uploaded_at } : null,
      file_errors: ctx.file_errors, summary: ctx.summary, standing: E.standing(ctx.summary.gpa), limits: E.limits(ctx.summary.gpa, term),
      mismatch_alerts: ctx.plan ? E.mismatches(ctx) : [],
      alerts: ctx.plan ? E.smartAlerts(ctx) : [],
      offer: offer ? { term, target: offer.target, excluded: offer.excluded, generated_at: offer.generated_at, decision: offer.decision || null, schedules: offer.schedules.map((s) => ({ ...present(s, ctx), advisor_approved: overloadApproved(u.id, s.section_ids) })) } : null,
      review: publicReview(review),
    };
  }
  // Any change to the plan invalidates what was computed from it.
  function clearDerived(uid) {
    del('offers', uid);
    for (const r of all('reviews')) if (r.student === uid) del('reviews', r.id);
  }
  function cleanRows(rows) {
    if (!Array.isArray(rows)) fail(422, 'rows_invalid');
    if (rows.length > MAX_ROWS) fail(422, 'rows_too_many');
    return rows.map((r, i) => ({ id: 'r' + (i + 1), code: str(r.code, 20), name: str(r.name, 120), credits: r.credits === '' || r.credits == null ? null : Number(r.credits) || null, grade: str(r.grade, 4), term: str(r.term, 8) }));
  }
  const cleanStated = (s = {}) => {
    const n = (v, max) => (v === '' || v == null || !Number.isFinite(Number(v)) || Number(v) < 0 || Number(v) > max ? null : Number(v));
    return { gpa: n(s?.gpa, 4), hours: n(s?.hours, 300), major: E.MAJORS.includes(s?.major) ? s.major : null };
  };
  // Helpers must never learn who asked, even if the student types it into the question.
  function redact(text, u) {
    let t = text.replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '[•••]').replace(/(^|\D)(\d{7}|\d{4}-\d{4})(?!\d)/g, '$1[•••]');
    const names = [u.university_id, u.username, u.email, u.full_name, ...(u.full_name || '').split(/\s+/)].filter((x) => x && x.length > 2);
    for (const n of names) t = t.split(n).join('[•••]');
    return t;
  }

  /* ---------- admin validation ---------- */
  function cleanCourse(b, code) {
    const c = str(code || b.code, 20);
    if (!/^\d{6,12}$/.test(c)) fail(422, 'course_code', { field: 'code' });
    if (!str(b.name)) fail(422, 'required', { field: 'name' });
    const credits = Number(b.credits), difficulty = numOrNull(b.difficulty), year = numOrNull(b.year), min_hours = numOrNull(b.min_hours);
    if (b.credits === '' || b.credits == null || !(Number.isInteger(credits) && credits >= 0 && credits <= 12)) fail(422, 'credits_range', { field: 'credits' });
    if (difficulty !== null && !(Number.isInteger(difficulty) && difficulty >= 1 && difficulty <= 5)) fail(422, 'difficulty_range', { field: 'difficulty' });
    if (year !== null && !(Number.isInteger(year) && year >= 1 && year <= 5)) fail(422, 'year_range', { field: 'year' });
    if (min_hours !== null && !(Number.isInteger(min_hours) && min_hours >= 0 && min_hours <= 200)) fail(422, 'number_invalid', { field: 'min_hours' });
    const prereqs = splitCodes(b.prereqs), coreqs = splitCodes(b.coreqs);
    if (prereqs.includes(c)) fail(422, 'self_reference', { field: 'prereqs' });
    if (coreqs.includes(c)) fail(422, 'self_reference', { field: 'coreqs' });
    for (const [field, list] of [['prereqs', prereqs], ['coreqs', coreqs]]) for (const x of list) if (!get('courses', x)) fail(422, 'course_unknown', { field, value: x });
    // A cycle would make every course in it impossible to take.
    const stack = [...prereqs], seen = new Set();
    while (stack.length) { const x = stack.pop(); if (x === c) fail(422, 'prereq_cycle', { field: 'prereqs' }); if (!seen.has(x)) { seen.add(x); stack.push(...(get('courses', x)?.prereqs || [])); } }
    return { ...(get('courses', c) || { source: 'admin', placement_exempt: false }), id: c, code: c, name: str(b.name), name_en: str(b.name_en) || str(b.name), credits, prereqs, coreqs, min_hours, year, difficulty, notes: str(b.notes, 500), prereq_status: b.prereq_status === 'unknown' ? 'unknown' : 'verified' };
  }
  function cleanSection(b) {
    const s = sectionFrom({ ...b, term: str(b.term, 8).toUpperCase(), code: str(b.code, 20), section: str(String(b.section ?? ''), 6), days: b.days, start: str(b.start, 5), end: str(b.end, 5), room: str(b.room), instructor: str(b.instructor) });
    if (!E.OFFER_TERM.test(s.term)) fail(422, 'term_invalid', { field: 'term' });
    if (!get('courses', s.code)) fail(422, 'course_unknown', { field: 'code', value: s.code });
    if (!/^\w{1,6}$/.test(s.section)) fail(422, 'required', { field: 'section' });
    if (s.days.some((d) => !E.DAYS.includes(d))) fail(422, 'days_invalid', { field: 'days' });
    if (s.start || s.end || s.days.length) {
      if (!E.HHMM.test(s.start)) fail(422, 'time_invalid', { field: 'start' });
      if (!E.HHMM.test(s.end)) fail(422, 'time_invalid', { field: 'end' });
      if (E.toMin(s.end) <= E.toMin(s.start)) fail(422, 'time_order', { field: 'end' });
      if (!s.days.length) fail(422, 'days_invalid', { field: 'days' });
    }
    if (s.difficulty !== null && !(Number.isInteger(s.difficulty) && s.difficulty >= 1 && s.difficulty <= 5)) fail(422, 'difficulty_range', { field: 'difficulty' });
    for (const f of ['capacity', 'enrolled']) if (s[f] !== null && !(Number.isInteger(s[f]) && s[f] >= 0 && s[f] <= 2000)) fail(422, 'number_invalid', { field: f });
    return s;
  }
  function cleanCurriculum(b, id) {
    const courses = [...new Set(splitCodes(b.courses))], total = numOrNull(b.total_hours);
    if (!str(b.name)) fail(422, 'required', { field: 'name' });
    if (total !== null && !(Number.isInteger(total) && total > 0 && total <= 300)) fail(422, 'number_invalid', { field: 'total_hours' });
    for (const x of courses) if (!get('courses', x)) fail(422, 'course_unknown', { field: 'courses', value: x });
    return { id, major: checkMajor(b.major), name: str(b.name), name_en: str(b.name_en) || str(b.name), total_hours: total, courses, status: b.status === 'complete' ? 'complete' : 'provisional', active: !!b.active };
  }

  /* ---------- routes ---------- */
  const routes = [];
  const route = (method, path, role, fn) => routes.push({ method, parts: path.split('/'), role, fn });

  route('GET', 'health', null, () => ({ body: { ok: true, demo: host.demo } }));
  route('GET', 'me', null, ({ user }) => ({ body: { user: user ? me(user) : null, demo: host.demo } }));
  route('PATCH', 'me', '*', ({ user, body }) => {
    const u = { ...user };
    if (body.language_pref !== undefined) u.language_pref = ['ar', 'en'].includes(body.language_pref) ? body.language_pref : fail(422, 'invalid');
    put('users', u);
    return { body: { user: me(u) } };
  });

  route('POST', 'auth/signup/id', null, ({ body }) => {
    const id = str(body.university_id, 20);
    if (!/^\d{7}$/.test(id)) fail(422, 'university_id', { field: 'university_id' });
    checkPassword(body); checkMajor(body.major);
    if (all('users').some((u) => u.university_id === id)) fail(409, 'account_exists', { field: 'university_id' });
    const u = put('users', { id: newId('u'), role: 'student', status: 'active', demo: false, university_id: id, full_name: str(body.full_name, 80), major: body.major, password: host.hash(body.password), anonymized_id: anonId('Student', 'ABCDEFGHJK'), language_pref: ['ar', 'en'].includes(body.language_pref) ? body.language_pref : null, created_at: host.now() });
    return openSession(u);
  });
  route('POST', 'auth/signup/email', null, ({ body }) => {
    const email = str(body.email).toLowerCase();
    if (!isEmail(email)) fail(422, 'email', { field: 'email' });
    checkPassword(body); checkMajor(body.major);
    if (all('users').some((u) => u.email === email)) fail(409, 'account_exists', { field: 'email' });
    throttle('signup:' + email);
    for (const o of all('otps')) if (o.email === email || o.expires < host.now() - 864e5) del('otps', o.id);
    return { body: sendOtp({ id: host.token(), email, full_name: str(body.full_name, 80), major: body.major, password: host.hash(body.password), language_pref: ['ar', 'en'].includes(body.language_pref) ? body.language_pref : null }) };
  });
  route('POST', 'auth/otp/verify', null, ({ body }) => {
    const o = get('otps', str(body.verify_id));
    if (!o || o.expires < host.now()) fail(410, 'otp_expired', { field: 'code' });
    if (o.tries >= 5) fail(429, 'otp_locked', { field: 'code' });
    if (host.sha(o.id + str(body.code, 6)) !== o.code) {
      put('otps', { ...o, tries: o.tries + 1 });
      return { status: 422, body: { error: 'otp_wrong', field: 'code', left: 4 - o.tries } };
    }
    if (all('users').some((u) => u.email === o.email)) fail(409, 'account_exists');
    del('otps', o.id);
    const u = put('users', { id: newId('u'), role: 'student', status: 'active', demo: false, email: o.email, full_name: o.full_name, major: o.major, password: o.password, anonymized_id: anonId('Student', 'ABCDEFGHJK'), language_pref: o.language_pref, created_at: host.now() });
    return openSession(u);
  });
  route('POST', 'auth/otp/resend', null, ({ body }) => {
    const o = get('otps', str(body.verify_id));
    if (!o) fail(410, 'otp_expired', { field: 'code' });
    if (host.now() - o.sent_at < 30e3) fail(429, 'otp_wait', { field: 'code', seconds: Math.ceil((30e3 - (host.now() - o.sent_at)) / 1e3) });
    throttle('signup:' + o.email);
    return { body: sendOtp(o) };
  });
  route('POST', 'auth/login', null, ({ body }) => {
    const role = ['student', 'admin', 'helper'].includes(body.role) ? body.role : fail(422, 'invalid');
    const id = str(body.identifier).toLowerCase(), method = body.method;
    if (role === 'student' && method === 'id' && !/^\d{7}$/.test(id)) fail(422, 'university_id', { field: 'identifier' });
    if ((role === 'helper' || method === 'email') && !isEmail(id)) fail(422, 'email', { field: 'identifier' });
    if (!id) fail(422, 'required', { field: 'identifier' });
    if (!body.password) fail(422, 'required', { field: 'password' });
    throttle(role + ':' + id);
    const u = all('users').find((x) => x.role === role && x.password && [x.email, x.username, x.university_id].some((v) => v && v.toLowerCase() === id));
    if (!u || !host.verify(String(body.password).slice(0, 128), u.password)) fail(401, 'login_failed');
    delete attempts[role + ':' + id];
    if (u.status === 'pending') fail(403, 'pending_approval');
    if (u.status !== 'active') fail(403, 'access_rejected');
    return openSession(u);
  });
  route('POST', 'auth/helper-request', null, ({ body }) => {
    const email = str(body.email).toLowerCase();
    if (!str(body.full_name)) fail(422, 'required', { field: 'full_name' });
    if (!isEmail(email)) fail(422, 'email', { field: 'email' });
    if (!/^[\w-]{3,20}$/.test(str(body.employee_id))) fail(422, 'employee_id', { field: 'employee_id' });
    checkPassword(body); checkMajor(body.major);
    if (all('users').some((u) => u.email === email)) fail(409, 'account_exists', { field: 'email' });
    if (all('users').some((u) => u.employee_id === str(body.employee_id))) fail(409, 'account_exists', { field: 'employee_id' });
    const u = put('users', { id: newId('u'), role: 'helper', status: 'pending', demo: false, email, full_name: str(body.full_name, 80), employee_id: str(body.employee_id), major: body.major, password: host.hash(body.password), anonymized_id: anonId('Helper', 'H'), language_pref: null, created_at: host.now() });
    audit(u.anonymized_id, 'helper_requested', u.anonymized_id, { major: u.major });
    return { status: 201, body: { status: 'pending' } };
  });
  route('POST', 'auth/demo', null, ({ body }) => {
    const u = host.demo && get('users', 'demo_' + str(body.role));
    if (!u || u.status !== 'active') fail(404, 'demo_disabled');
    return openSession(u);
  });
  route('POST', 'auth/logout', null, ({ sessionId }) => { if (sessionId) del('sessions', sessionId); return { body: { ok: true }, token: '' }; });

  route('GET', 'catalog', '*', () => ({ body: { courses: courseMap(), curricula: all('curricula'), sections: all('sections') } }));

  /* student */
  route('GET', 'student/state', 'student', ({ user }) => ({ body: studentState(user) }));
  route('PUT', 'student/major', 'student', ({ user, body }) => {
    const u = { ...user, major: checkMajor(body.major) };
    if (u.major !== user.major) { put('users', u); clearDerived(u.id); }
    return { body: studentState(u) };
  });
  route('PUT', 'student/plan', 'student', ({ user, body }) => {
    const old = get('plans', user.id), rows = cleanRows(body.rows);
    if (!rows.length) fail(422, 'rows_empty');
    const source = ['pdf', 'image', 'csv', 'manual', 'sample'].includes(body.source) ? body.source : old?.source || 'manual';
    put('plans', { id: user.id, rows, stated: body.stated ? cleanStated(body.stated) : old?.stated || cleanStated(), source, uploaded_at: body.source || !old ? host.now() : old.uploaded_at });
    clearDerived(user.id);
    return { body: studentState(user) };
  });
  route('DELETE', 'student/plan', 'student', ({ user }) => { del('plans', user.id); clearDerived(user.id); return { body: studentState(user) }; });
  route('POST', 'student/schedules', 'student', ({ user, body }) => {
    const term = E.OFFER_TERM.test(body.term) ? body.term : fail(422, 'term_invalid');
    if (!get('plans', user.id)) fail(409, 'plan_required');
    const ctx = context(user, term), target = numOrNull(body.target);
    const { schedules, excluded } = E.generateSchedules(ctx, target && target > 0 ? target : null);
    clearDerived(user.id);
    put('offers', { id: user.id, term, target, schedules, excluded, generated_at: host.now(), decision: null });
    return { body: studentState(user) };
  });
  route('PUT', 'student/schedules/:key', 'student', ({ user, body, params }) => {
    const offer = get('offers', user.id), current = offer?.schedules.find((s) => s.key === params.key);
    if (!current) fail(404, 'not_found');
    if (offer.decision) fail(409, 'already_decided');
    const ids = Array.isArray(body.section_ids) ? body.section_ids.map(String) : [];
    const code = (id) => { const s = get('sections', id); return s && s.term === offer.term ? s.code : fail(422, 'section_unknown'); };
    // Only the section may change, not the set of courses.
    const before = current.section_ids.map((id) => get('sections', id)?.code).filter(Boolean);
    if (!sameSet(ids.map(code), before)) fail(422, 'section_unknown');
    put('offers', { ...offer, schedules: offer.schedules.map((s) => (s.key === params.key ? { ...s, section_ids: ids, edited: true } : s)) });
    return { body: studentState(user) };
  });
  route('POST', 'student/decision', 'student', ({ user, body }) => {
    const offer = get('offers', user.id), s = offer?.schedules.find((x) => x.key === body.key);
    if (!s) fail(404, 'not_found');
    const ev = present(s, context(user, offer.term)).eval;
    if (ev.blocked) fail(409, 'schedule_blocked');
    if (ev.needs_approval && !overloadApproved(user.id, s.section_ids)) fail(409, 'overload_needs_approval');
    put('offers', { ...offer, decision: { key: s.key, at: host.now() } });
    return { body: studentState(user) };
  });
  route('DELETE', 'student/decision', 'student', ({ user }) => {
    const offer = get('offers', user.id);
    if (offer) put('offers', { ...offer, decision: null });
    return { body: studentState(user) };
  });
  route('POST', 'student/review', 'student', ({ user, body }) => {
    const offer = get('offers', user.id), q = str(body.question, 1000);
    if (!offer?.schedules.length) fail(409, 'schedules_required');
    if (q.length < 5) fail(422, 'question_required', { field: 'question' });
    for (const r of all('reviews')) if (r.student === user.id) del('reviews', r.id);
    put('reviews', { id: newId('rv'), student: user.id, major: user.major, term: offer.term, question: redact(q, user), preferred: offer.schedules.some((s) => s.key === body.preferred) ? body.preferred : null, schedules: offer.schedules, status: 'open', at: host.now() });
    return { body: studentState(user) };
  });
  route('DELETE', 'student/review', 'student', ({ user }) => { for (const r of all('reviews')) if (r.student === user.id) del('reviews', r.id); return { body: studentState(user) }; });

  /* helper: only this whitelist ever leaves the server */
  function helperView(r) {
    const student = get('users', r.student), ctx = context(student, r.term);
    const schedules = r.schedules.map((s) => present(s, ctx));
    const policy_violations = schedules.flatMap((s) => s.eval.checks.filter((c) => c.status === 'block' || c.status === 'warn').map((c) => ({ ...c, schedule: s.key })));
    return {
      id: r.id, anonymized_id: student.anonymized_id, major: r.major, term: r.term, gpa: ctx.summary.gpa, completed_hours: ctx.summary.completed_hours, standing: E.standing(ctx.summary.gpa),
      question: r.question, preferred: r.preferred, at: r.at, status: r.status, reply: r.reply || null, mismatch_alerts: E.mismatches(ctx), policy_violations, schedules,
    };
  }
  route('GET', 'helper/inbox', 'helper', ({ user }) => ({ body: { major: user.major, items: all('reviews').filter((r) => r.major === user.major).sort((a, b) => (a.status === b.status ? b.at - a.at : a.status === 'open' ? -1 : 1)).map(helperView) } }));
  route('POST', 'helper/reviews/:id/reply', 'helper', ({ user, body, params }) => {
    const r = get('reviews', params.id);
    if (!r || r.major !== user.major) fail(404, 'not_found');
    const text = str(body.text, 2000);
    if (text.length < 2) fail(422, 'required', { field: 'text' });
    let recommended = null;
    if (body.recommended) {
      const v = helperView(r).schedules.find((s) => s.key === body.schedule_key);
      if (!v) fail(422, 'choose_schedule', { field: 'schedule_key' });
      if (v.eval.blocked) fail(409, 'recommend_blocked', { field: 'schedule_key' });
      recommended = v.key;
    }
    const saved = put('reviews', { ...r, status: 'replied', reply: { text, recommended, by: user.anonymized_id, at: host.now() } });
    return { body: { item: helperView(saved) } };
  });

  /* admin */
  route('GET', 'admin/overview', 'admin', () => ({
    body: {
      helpers: all('users').filter((u) => u.role === 'helper').sort((a, b) => b.created_at - a.created_at).map((u) => ({ id: u.id, full_name: u.full_name, email: u.email, employee_id: u.employee_id, major: u.major, status: u.status, anonymized_id: u.anonymized_id, created_at: u.created_at, demo: u.demo })),
      students: all('users').filter((u) => u.role === 'student').map((u) => {
        const o = get('offers', u.id), hasPlan = !!get('plans', u.id);
        return { anonymized_id: u.anonymized_id, major: u.major, stage: o?.decision ? 'approved' : reviewOf(u.id)?.status === 'open' ? 'in_review' : o ? 'schedules' : hasPlan ? 'plan' : 'new' };
      }),
      audit: all('audit').sort((a, b) => Number(b.id) - Number(a.id)).slice(0, 100),
    },
  }));
  for (const [verb, status] of [['approve', 'active'], ['reject', 'rejected']]) route('POST', `admin/helpers/:id/${verb}`, 'admin', ({ user, params }) => {
    const h = get('users', params.id);
    if (!h || h.role !== 'helper') fail(404, 'not_found');
    if (h.status !== 'pending') fail(409, 'already_handled');
    put('users', { ...h, status });
    audit(user.anonymized_id, 'helper_' + status, h.anonymized_id, { major: h.major });
    return { body: { email: mail(h.email, 'helper_' + status, { name: h.full_name, major: h.major }) } };
  });

  const log = (user, action, target, detail) => audit(user.anonymized_id, action, target, detail);
  route('POST', 'admin/courses', 'admin', ({ user, body }) => {
    const c = cleanCourse(body);
    if (get('courses', c.code)) fail(409, 'exists', { field: 'code' });
    put('courses', c); log(user, 'course_created', c.code);
    return { status: 201, body: { course: c } };
  });
  route('PUT', 'admin/courses/:id', 'admin', ({ user, body, params }) => {
    const old = get('courses', params.id) || fail(404, 'not_found'), c = cleanCourse(body, params.id);
    const changed = ['name', 'name_en', 'credits', 'prereqs', 'coreqs', 'min_hours', 'year', 'difficulty', 'notes', 'prereq_status'].filter((k) => JSON.stringify(old[k]) !== JSON.stringify(c[k]));
    put('courses', c); log(user, 'course_updated', c.code, { fields: changed });
    return { body: { course: c } };
  });
  route('DELETE', 'admin/courses/:id', 'admin', ({ user, params }) => {
    const code = params.id;
    if (!get('courses', code)) fail(404, 'not_found');
    const uses = all('sections').filter((s) => s.code === code).length + all('courses').filter((c) => c.prereqs.includes(code) || c.coreqs.includes(code)).length + all('curricula').filter((c) => c.courses.includes(code)).length + all('plans').filter((p) => p.rows.some((r) => r.code === code)).length;
    if (uses) fail(409, 'in_use', { count: uses });
    del('courses', code); log(user, 'course_deleted', code);
    return { body: { ok: true } };
  });
  route('POST', 'admin/sections', 'admin', ({ user, body }) => {
    const s = cleanSection(body);
    if (get('sections', s.id)) fail(409, 'exists', { field: 'section' });
    put('sections', s); log(user, 'section_created', s.id);
    return { status: 201, body: { section: s } };
  });
  route('PUT', 'admin/sections/:id', 'admin', ({ user, body, params }) => {
    const old = get('sections', params.id) || fail(404, 'not_found');
    const s = cleanSection({ ...body, term: old.term, code: old.code, section: old.section });
    put('sections', s); log(user, 'section_updated', s.id, { fields: Object.keys(s).filter((k) => JSON.stringify(old[k]) !== JSON.stringify(s[k])) });
    return { body: { section: s } };
  });
  route('DELETE', 'admin/sections/:id', 'admin', ({ user, params }) => {
    if (!get('sections', params.id)) fail(404, 'not_found');
    del('sections', params.id); log(user, 'section_deleted', params.id);
    return { body: { ok: true } };
  });
  const saveCurriculum = (c) => {
    if (c.active) for (const o of all('curricula')) if (o.major === c.major && o.id !== c.id && o.active) put('curricula', { ...o, active: false });
    return put('curricula', c);
  };
  route('POST', 'admin/curricula', 'admin', ({ user, body }) => { const c = saveCurriculum(cleanCurriculum(body, newId('cur'))); log(user, 'curriculum_created', c.name_en); return { status: 201, body: { curriculum: c } }; });
  route('PUT', 'admin/curricula/:id', 'admin', ({ user, body, params }) => {
    const old = get('curricula', params.id) || fail(404, 'not_found'), c = cleanCurriculum({ ...body, major: old.major }, old.id);
    if (old.active && !c.active) fail(409, 'active_required', { field: 'active' });
    saveCurriculum(c); log(user, 'curriculum_updated', c.name_en, { courses: c.courses.length });
    return { body: { curriculum: c } };
  });
  route('DELETE', 'admin/curricula/:id', 'admin', ({ user, params }) => {
    const c = get('curricula', params.id) || fail(404, 'not_found');
    if (c.active) fail(409, 'active_required');
    del('curricula', c.id); log(user, 'curriculum_deleted', c.name_en);
    return { body: { ok: true } };
  });
  // Preview first (commit: false), then apply. Bad lines are reported and skipped, never half-applied.
  route('POST', 'admin/import', 'admin', ({ user, body }) => {
    const kind = body.kind === 'catalog' ? 'catalog' : 'sections', lines = E.parseCSV(String(body.csv || '')), problems = [];
    const need = kind === 'catalog' ? ['code', 'name', 'credits'] : ['term', 'code', 'section', 'days', 'start', 'end'];
    if (!lines.length) fail(422, 'csv_empty');
    if (lines.length > 5000) fail(422, 'csv_large');
    const lacking = need.filter((h) => !(h in lines[0]));
    if (lacking.length) fail(422, 'csv_header', { value: lacking.join(', ') });
    let created = 0, updated = 0;
    const attempt = (r, i, fn) => { try { fn(); } catch (e) { if (!(e instanceof ApiError)) throw e; problems.push({ line: i + 2, code: r.code, error: e.code, ...e.extra }); } };
    if (kind === 'catalog') {
      const valid = lines.map((r, i) => ({ r, i })).filter(({ r, i }) => { const ok = /^\d{6,12}$/.test(r.code) && r.name; if (!ok) problems.push({ line: i + 2, code: r.code, error: 'course_code', field: 'code' }); return ok; });
      // Files may reference courses defined further down, so register placeholders before validating links.
      const fresh = new Set(valid.filter(({ r }) => !get('courses', r.code)).map(({ r }) => r.code));
      for (const { r } of valid) if (fresh.has(r.code) && !get('courses', r.code)) put('courses', courseFrom({ code: r.code, name: r.name, credits: 0 }, 'import'));
      for (const { r, i } of valid) attempt(r, i, () => {
        const f = courseFrom(r, 'import');
        put('courses', { ...cleanCourse({ ...f, name_en: r.name_en || get('courses', r.code)?.name_en }, r.code), source: 'import', placement_exempt: f.placement_exempt });
        if (fresh.delete(r.code)) created++; else updated++;
      });
      for (const code of fresh) del('courses', code);
    } else lines.forEach((r, i) => attempt(r, i, () => {
      const s = cleanSection(r), old = get('sections', s.id);
      // Columns missing from the file keep their current values.
      if (old) for (const k of ['room', 'instructor', 'difficulty', 'capacity', 'enrolled']) if (!(k in r)) s[k] = old[k];
      put('sections', s);
      if (old) updated++; else created++;
    }));
    const result = { created, updated, problems: problems.slice(0, 50), problem_count: problems.length };
    if (!body.commit) { rollback(); writes = []; undo = []; return { body: { ...result, preview: true } }; }
    log(user, 'csv_import', kind, { created, updated, skipped: problems.length });
    return { body: result };
  });

  /* ---------- dispatch ---------- */
  function handle({ method, path, body, token }) {
    writes = []; undo = [];
    let out;
    try {
      const parts = path.replace(/^\/+|\/+$/g, '').split('/');
      let params = {};
      const hit = routes.find((r) => {
        if (r.method !== method || r.parts.length !== parts.length) return false;
        const p = {};
        const ok = r.parts.every((x, i) => (x[0] === ':' ? ((p[x.slice(1)] = decodeURIComponent(parts[i])), true) : x === parts[i]));
        if (ok) params = p;
        return ok;
      });
      if (!hit) fail(404, 'not_found');
      const session = token ? get('sessions', host.sha(token)) : null;
      const user = session && session.expires > host.now() ? get('users', session.user) : null;
      if (hit.role) {
        if (!user) fail(401, 'login_required');
        if (user.status !== 'active' || (hit.role !== '*' && user.role !== hit.role)) fail(403, 'forbidden');
      }
      out = hit.fn({ user: user?.status === 'active' ? user : null, body: body && typeof body === 'object' ? body : {}, params, sessionId: session?.id });
    } catch (e) {
      rollback(); writes = [];
      if (!(e instanceof ApiError)) throw e;
      out = { status: e.status, body: { error: e.code, ...e.extra } };
    }
    return { status: out.status || 200, body: out.body, token: out.token, writes };
  }
  return { handle, seedWrites };
}
