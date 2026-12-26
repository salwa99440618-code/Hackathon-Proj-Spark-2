// Application API: every route, permission check and privacy rule lives here.
// The server runs this file against SQLite; the browser runs it in memory only when the server is unreachable.
//
// host = { now(), hash(pw), verify(pw, hash), token(), sha(text), randomInt(max), demo: bool, adminPassword }
import * as E from './engine.js';
import { NAMES_EN } from './names-en.js';

const COLLECTIONS = ['users', 'sessions', 'otps', 'courses', 'sections', 'curricula', 'plans', 'offers', 'reviews', 'chats', 'audit', 'outbox', 'meta'];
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

  const catalog = E.parseCSV(catalogCsv), timetable = E.parseCSV(timetableCsv);
  const user = (o) => put('users', { language_pref: null, created_at: host.now(), status: 'active', demo: false, ...o });
  // Built-in admin login. HACT_ADMIN_PASSWORD overrides the password on the run that creates it.
  const ADMIN_EMAIL = 'admin@gmail.com', ADMIN_PASSWORD = 'AD2006';

  // One plan per major. Only CS has a published plan; the others start from offered department courses.
  function defaultCurricula() {
    const codes = (re) => [...new Set(timetable.map((r) => r.code).filter((c) => re.test(c)))].sort();
    const dept = (name) => [...new Set(timetable.filter((r) => (r.department || '').trim() === name).map((r) => r.code))].sort();
    return [
      ['CS', 'خطة علم الحاسوب 2026', 'Computer Science Plan 2026', 132, catalog.map((r) => r.code).filter((c) => !/099$/.test(c)), 'complete'],
      ['SE', 'خطة هندسة البرمجيات (مؤقتة)', 'Software Engineering Plan (provisional)', null, codes(/^2010031/), 'provisional'],
      ['CY', 'خطة الأمن السيبراني (مؤقتة)', 'Cybersecurity Plan (provisional)', null, codes(/^2010043/), 'provisional'],
      ['CIS', 'خطة نظم المعلومات الحاسوبية (مؤقتة)', 'Computer Information Systems Plan (provisional)', null, dept('انظمة المعلومات الحاسوبية'), 'provisional'],
      // No department of its own in the timetable: starts from the Information Technology department's courses.
      ['BIT', 'خطة تكنولوجيا معلومات الأعمال (مؤقتة)', 'Business Information Technology Plan (provisional)', null, dept('تكنولوجيا المعلومات'), 'provisional'],
      // No department of its own in the timetable: starts from the Computer Science department's courses.
      ['DSAI', 'خطة علم البيانات والذكاء الاصطناعي (مؤقتة)', 'Data Science & AI Plan (provisional)', null, dept('علم الحاسوب وتطبيقاته'), 'provisional'],
    ].map(([id, name, name_en, total_hours, courses, status]) => ({ id: id + '-2026', major: id, name, name_en, total_hours, courses, status, active: true }));
  }

  // Runs on every start, so databases created before a major or the admin login existed get them too.
  function ensureDefaults() {
    for (const c of defaultCurricula()) if (!all('curricula').some((x) => x.major === c.major)) put('curricula', c);
    if (!all('users').some((u) => u.role === 'admin' && u.email === ADMIN_EMAIL)) {
      user({ id: get('users', 'u_admin') ? newId('u') : 'u_admin', role: 'admin', username: 'admin', email: ADMIN_EMAIL, full_name: 'Registrar', password: host.hash(host.adminPassword || ADMIN_PASSWORD), anonymized_id: 'Admin #R001' });
    }
  }

  function seed() {
    for (const r of catalog) put('courses', courseFrom(r, 'catalog.csv'));
    for (const r of timetable) {
      if (!get('courses', r.code)) put('courses', courseFrom({ code: r.code, name: r.name, credits: r.credits }, 'timetable'));
      put('sections', sectionFrom(r));
    }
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
  ensureDefaults();
  const seedWrites = writes;
  writes = []; undo = [];

  /* ---------- identity ---------- */
  // The signed-in user's own profile. Students also get their own name (for the welcome page) and their assistant's name.
  const me = (u) => ({ role: u.role, status: u.status, anonymized_id: u.anonymized_id, language_pref: u.language_pref, major: u.major || null, demo: u.demo, ...(u.role === 'student' ? { username: u.full_name || u.username || u.email || u.university_id, display_name: u.full_name || null, assistant_name: u.assistant_name || null } : {}) });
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
  // New passwords: at least 8 characters with a letter, a digit and a symbol.
  const checkPassword = (b) => {
    if (typeof b.password !== 'string' || b.password.length < 8 || b.password.length > 128) fail(422, 'password_short', { field: 'password' });
    if (!E.strongPassword(b.password)) fail(422, 'password_weak', { field: 'password' });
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

  const remainingOf = (ctx) => E.remainingHours(ctx.curriculum, ctx.summary, ctx.stated);
  function studentState(u) {
    const offer = get('offers', u.id), term = offer?.term || '2026-2', ctx = context(u, term);
    const review = reviewOf(u.id);
    return {
      user: me(u),
      plan: ctx.plan ? { rows: ctx.rows, stated: ctx.plan.stated, source: ctx.plan.source, uploaded_at: ctx.plan.uploaded_at } : null,
      file_errors: ctx.file_errors, summary: ctx.summary, standing: E.standing(ctx.summary.gpa), limits: E.limits(ctx.summary.gpa, term, remainingOf(ctx)), remaining_hours: remainingOf(ctx),
      mismatch_alerts: ctx.plan ? E.mismatches(ctx) : [],
      alerts: ctx.plan ? E.smartAlerts(ctx) : [],
      offer: offer ? { term, target: offer.target, prefs: offer.prefs || null, excluded: offer.excluded, requested: offer.requested || [], generated_at: offer.generated_at, decision: offer.decision || null, schedules: offer.schedules.map((s) => ({ ...present(s, ctx), advisor_approved: overloadApproved(u.id, s.section_ids) })) } : null,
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
    if (body.assistant_name !== undefined) {
      // Letters, digits and spaces only, so the name is safe to show anywhere.
      // Explicit ranges rather than \p{L}: the server's JavaScript engine (Jint) may not support Unicode property escapes.
      const name = str(body.assistant_name, 24).replace(/[^A-Za-z0-9ء-ي٠-٩ ]/g, '').replace(/\s+/g, ' ').trim();
      if (name.length < 2) fail(422, 'assistant_name', { field: 'assistant_name' });
      u.assistant_name = name;
    }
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
  // Builds and stores three suggestions. Shared by the schedules page and both assistants.
  // The student's wishes for the suggestions, kept with the offer so a conversation can refine them step by step.
  function cleanPrefs(p = {}) {
    const codes = (v) => [...new Set(splitCodes(v))].filter((c) => /^\d{6,12}$/.test(c)).slice(0, 12);
    const time = (v) => (E.HHMM.test(String(v || '')) ? String(v) : null);
    const target = numOrNull(p.target);
    return {
      target: Number.isInteger(target) && target > 0 && target <= 21 ? target : null,
      include: codes(p.include), exclude: codes(p.exclude),
      avoid_days: [...new Set(splitCodes(p.avoid_days))].filter((d) => E.DAYS.includes(d)),
      earliest: time(p.earliest), latest: time(p.latest),
    };
  }
  // Builds and stores three suggestions. Shared by the schedules page and both assistants.
  function makeOffer(user, term, rawPrefs = {}) {
    if (!E.OFFER_TERM.test(term)) fail(422, 'term_invalid');
    if (!get('plans', user.id)) fail(409, 'plan_required');
    const prefs = cleanPrefs(rawPrefs), ctx = { ...context(user, term), prefs };
    const { schedules, excluded, requested } = E.generateSchedules(ctx, prefs.target, prefs.include.filter((c) => !prefs.exclude.includes(c)));
    clearDerived(user.id);
    put('offers', { id: user.id, term, target: prefs.target, prefs, schedules, excluded, requested, generated_at: host.now(), decision: null });
    return { ctx, requested, prefs };
  }
  route('POST', 'student/schedules', 'student', ({ user, body }) => {
    makeOffer(user, body.term, { target: body.target, include: body.include });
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

  /* ---------- student assistant ---------- */
  // Conversation per student. The server's Claude assistant and the built-in rule-based one both write here.
  const CHAT_KEEP = 60;
  const chatOf = (uid) => get('chats', uid)?.messages || [];
  function appendChat(uid, ...msgs) {
    const messages = [...chatOf(uid), ...msgs.map((m) => ({ role: m.role, text: str(m.text, 4000), show: m.show || null, at: host.now() }))].slice(-CHAT_KEEP);
    put('chats', { id: uid, messages });
    return messages;
  }
  const say = (u, ar, en) => ((u.language_pref || 'ar') === 'en' ? en : ar);
  const courseName = (u, c) => (c ? ((u.language_pref || 'ar') === 'en' ? c.name_en || c.name : c.name) : '');
  const DAY_NAMES = { Sat: ['السبت', 'Saturday'], Sun: ['الأحد', 'Sunday'], Mon: ['الاثنين', 'Monday'], Tue: ['الثلاثاء', 'Tuesday'], Wed: ['الأربعاء', 'Wednesday'], Thu: ['الخميس', 'Thursday'], Fri: ['الجمعة', 'Friday'] };
  const dayName = (u, d) => say(u, DAY_NAMES[d][0], DAY_NAMES[d][1]);
  const KEY_NAMES = { balanced: ['تقدّم متوازن', 'Balanced progress'], light: ['عبء أخف', 'Lighter load'], compact: ['أيام أقل', 'Fewer campus days'] };
  const keyName = (u, k) => say(u, KEY_NAMES[k][0], KEY_NAMES[k][1]);

  // Words that never identify a course on their own.
  const STOP = new Set(['بدي', 'اريد', 'ابغى', 'شيل', 'اشيل', 'احذف', 'ضيف', 'اضف', 'حط', 'زيد', 'اعيد', 'مادة', 'ماده', 'مواد', 'الماده', 'المواد', 'جدول', 'جداول', 'الجدول', 'ساعه', 'ساعات', 'متطلب', 'كمان', 'بدون', 'بلاش', 'ممكن', 'اسجل', 'سجل', 'نزل', 'please', 'course', 'courses', 'remove', 'add', 'retake', 'with', 'without', 'want', 'take', 'schedule', 'general', 'introduction', 'principles', 'عامه', 'مقدمه', 'مبادئ', 'مختبر', 'lab']);
  const words = (s) => fold(s).split(/[^ء-يa-z0-9]+/).map((w) => w.replace(/^(وال|بال|لل|ال|و)(?=..)/, '')).filter((w) => w.length >= 4 && !STOP.has(w));

  // Finds the courses a message names: by code, by full (Arabic or English) name, or by a short name
  // such as "الفيزياء" or "physics". Short names are looked up in `prefer` = { scheduled, plan }:
  // courses on the current schedules win; otherwise the first matching plan course.
  function findCourses(text, courses, prefer = null) {
    const found = new Set();
    for (const m of String(text).match(/\d{6,12}/g) || []) if (courses[m]) found.add(m);
    const b = E.bareText(text);
    const byName = Object.values(courses).filter((c) => [c.name, c.name_en].some((n) => { const k = E.bareText(n); return k.length >= 5 && b.includes(k); }));
    // "Programming 2" also contains "Programming": keep only the longest names.
    for (const c of byName) if (!byName.some((o) => o !== c && E.bareText(o.name).includes(E.bareText(c.name)) && o.name.length > c.name.length)) found.add(c.code);
    if (found.size || !prefer) return [...found];
    const said = new Set(words(text));
    if (!said.size) return [];
    const match = (list) => list.filter((code) => courses[code] && [...words(courses[code].name), ...words(courses[code].name_en)].some((w) => said.has(w)));
    const scheduled = match(prefer.scheduled || []);
    return scheduled.length ? scheduled : match(prefer.plan || []).slice(0, 1);
  }

  // What a course means for this student: in the plan? offered? passed, retake allowed? prerequisites? sections?
  function checkCourses(u, refs) {
    const ctx = context(u, get('offers', u.id)?.term || '2026-2'), out = [];
    for (const ref of refs) {
      const code = ctx.courses[ref] ? ref : findCourses(ref, ctx.courses)[0];
      const c = code && ctx.courses[code];
      if (!c) { out.push({ query: ref, status: 'unknown_course' }); continue; }
      const grade = ctx.summary.latest[code] || (ctx.summary.passed.includes(code) ? 'P' : null);
      const base = {
        code, name: c.name, name_en: c.name_en, credits: c.credits, difficulty: c.difficulty ?? null, grade,
        prereqs: (c.prereqs || []).map((p) => ({ code: p, name: ctx.courses[p]?.name, passed: ctx.summary.passed.includes(p) })), min_hours: c.min_hours || null,
        sections: ctx.sections.filter((s) => s.code === code).slice(0, 6).map((s) => ({ section: s.section, days: s.days, start: s.start, end: s.end, instructor: s.instructor, full: E.isFull(s) })),
      };
      if (!ctx.curriculum.courses.includes(code)) { out.push({ ...base, status: 'not_in_plan' }); continue; }
      // Article 12: C or higher cannot be retaken; below C (or F) can, and the new grade replaces the old one.
      if (ctx.summary.strong.includes(code)) { out.push({ ...base, status: 'passed', retake_allowed: false }); continue; }
      const offered = base.sections.length > 0;
      const missing = base.prereqs.filter((p) => !p.passed).map((p) => p.code);
      const hours = c.min_hours && ctx.summary.completed_hours < c.min_hours ? c.min_hours : null;
      const status = !offered ? 'not_offered' : missing.length || hours ? 'prereq_missing' : grade ? 'retake_allowed' : 'available';
      out.push({ ...base, status, missing, needs_hours: hours, retake_allowed: !!grade });
    }
    return out;
  }

  // Compact view of the current suggestions for the assistant to explain.
  function offerSummary(u) {
    const offer = get('offers', u.id);
    if (!offer) return null;
    const ctx = context(u, offer.term);
    return {
      term: offer.term, decision: offer.decision?.key || null, preferences: offer.prefs || null,
      requested: (offer.requested || []).map((r) => ({ ...r, name: ctx.courses[r.code]?.name || null })),
      schedules: offer.schedules.map((s) => {
        const p = present(s, ctx);
        return {
          key: s.key, credits: p.eval.credits, days: p.eval.days, blocked: p.eval.blocked, needs_advisor_approval: p.eval.needs_approval,
          problems: p.eval.checks.filter((c) => c.status === 'block').map((c) => c.id),
          courses: p.sections.map((x) => ({ code: x.code, name: ctx.courses[x.code]?.name, name_en: ctx.courses[x.code]?.name_en, credits: ctx.courses[x.code]?.credits, section: x.section, days: x.days, start: x.start, end: x.end, instructor: x.instructor })),
        };
      }),
    };
  }

  // Everything the AI assistant may know about the student. Pseudonym only: no name, university ID or email.
  function assistantContext(u) {
    const offer = get('offers', u.id), ctx = context(u, offer?.term || '2026-2'), remaining = remainingOf(ctx), review = reviewOf(u.id);
    const { units } = E.eligibleUnits(ctx);
    return {
      student: u.anonymized_id, assistant_name: u.assistant_name || null, major: u.major, major_plan: ctx.curriculum.name_en, plan_status: ctx.curriculum.status, language: u.language_pref || 'ar',
      transcript_uploaded: !!ctx.plan, transcript_errors: new Set(ctx.file_errors.map((e) => e.row)).size, transcript_stated: ctx.stated || null,
      gpa: ctx.summary.gpa, standing: E.standing(ctx.summary.gpa), completed_hours: ctx.summary.completed_hours,
      plan_total_hours: ctx.curriculum.total_hours, remaining_hours: remaining, limits: E.limits(ctx.summary.gpa, ctx.term, remaining),
      grades: ctx.summary.latest, passed_courses: ctx.summary.passed, incomplete_courses: ctx.summary.incomplete,
      failed_courses: Object.keys(ctx.summary.latest).filter((c) => ctx.summary.latest[c] === 'F'),
      plan_courses: ctx.curriculum.courses.map((code) => ({ code, name: ctx.courses[code]?.name, name_en: ctx.courses[code]?.name_en, credits: ctx.courses[code]?.credits, year: ctx.courses[code]?.year, difficulty: ctx.courses[code]?.difficulty })),
      can_take_this_term: units.flatMap((x) => x.codes),
      current_offer: offerSummary(u), helper_review: review ? { status: review.status, reply: review.reply?.text || null, recommended: review.reply?.recommended || null } : null,
    };
  }

  /* Built-in assistant: understands formal Arabic, Levantine colloquial and English with keyword rules,
     and runs the same actions as the AI assistant. Used offline and when no AI key is configured. */
  const fold = (s) => String(s || '').toLowerCase().replace(/[إأآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[ً-ْـ]/g, '');
  const DAY_RE = { Sat: /سبت|saturday|\bsat\b/, Sun: /الاحد|يوم احد|sunday|\bsun\b/, Mon: /اثنين|الاتنين|تنين|monday|\bmon\b/, Tue: /ثلاثاء|ثلاثا|تلاته|التلات|tuesday|\btue\b/, Wed: /اربعاء|اربعا|wednesday|\bwed\b/, Thu: /خميس|thursday|\bthu\b/, Fri: /جمعه|friday|\bfri\b/ };
  const RE = {
    approve: /اعتمد|اعتماد|ثبت|ثبتلي|تثبيت|approve|confirm|lock it/,
    helper: /مرشد|المساعد الاكاديمي|تواصل|احكي مع|حكي مع|helper|advisor|human|staff/,
    // Also with the attached "و" ("وما بدي", "ومش").
    no: /(^|\s)و?(لا|لأ|مش|مو|ما|بلاش|بدون|no|not|dont|don't|without)(\s|$)/,
    remove: /شيل|اشيل|شيلي|احذف|حذف|امسح|بلاش|ما بدي|مش بدي|مابدي|بدون|الغي|الغاء|طلع|remove|drop|delete|without|exclude|take out|get rid/,
    retake: /اعيد|اعاده|بعيد|برجع|ارجع|يرجع|رجع|تحسين|retake|repeat|again|improve/,
    free: /فاضي|فاضيه|عطله|اجازه|فراغ|بدون دوام|ما بدي دوام|مش بدي دوام|ما بدي اداوم|بلاش|off|free|no class|without class|avoid/,
    lighter: /خفف|اخف|ساعات اقل|اقل ساعات|اقل شوي|lighter|fewer hours|less hours|reduce/,
    heavier: /زيد الساعات|اكثر ساعات|ساعات اكثر|زيدلي|زود|more hours|heavier|increase/,
    reset: /من جديد|من الاول|ابدا من جديد|امسح الشروط|بدون شروط|reset|start over|clear (my )?(conditions|preferences)/,
    gpa: /معدل|gpa|average|grade point/,
    hours: /ساعات|ساعه|hours|credits/,
    done: /قطعت|خلصت|انجزت|منجز|مقطوع|اخذت|نجحت|معي|completed|done|earned|passed|finished/,
    left: /باقي|ضايل|ضل|متبقي|بقي|ظايل|left|remaining|to go/,
    limit: /بقدر|اقدر|مسموح|يحق|الحد|اقصى|اعلى|ادنى|اقل اشي|max|min|allowed|limit|can i take/,
    grad: /تخرج|اتخرج|خريج|graduat/,
    standing: /انذار|probation|standing|وضعي|حالتي|وضعي الاكاديمي|تقديري/,
    failed: /رسبت|راسب|ساقط|سقطت|failed|\bfail\b|\bf\b/,
    passedList: /(شو|ايش|وش|اي|which|what|list).*(مواد|مادة|courses).*(نجحت|اخذت|خلصت|passed|took|done)|(نجحت|اخذت|خلصت|passed|took).*(فيها|مواد|courses)/,
    canTake: /(شو|ايش|وش|اي|which|what).*(بقدر|اقدر|ممكن|مسموح|متاح|can|available).*(اخذ|اسجل|انزل|انزله|take|register)/,
    courseQ: /متطلب|متطلبات|prereq|requisite|وقت|موعد|امتى|متى|شعب|شعبه|مين بدرس|مين الدكتور|الدكتور|دكتور المادة|صعوبه|صعبه|صعب|ساعاتها|كم ساعه|section|time|when|instructor|difficult|hard|credits/,
    mySchedule: /جدولي المعتمد|المعتمد|approved schedule|my schedule/,
    showSched: /(وريني|اعرض|فرجيني|شوفني|ورجيني|show|display|see).*(جداول|جدول|schedule)/,
    schedule: /جدول|جداول|اقترح|اقتراح|سجل|سجللي|تسجيل|نزل|نزللي|انزل|schedule|suggest|register|plan my|options/,
    question: /[?؟]|(^|\s)(شو|ايش|وش|كم|قديش|قداش|متى|امتى|وين|مين|ليش|هل|كيف|شلون|what|how|when|where|who|which|why|is|are|do|does|can)(\s|$)/,
    thanks: /شكرا|يسلمو|مشكور|يعطيك العافيه|تسلم|thanks|thank you|thx/,
    hello: /^(مرحبا|مرحبتين|هلا|اهلا|السلام|سلام|صباح|مسا|hi|hello|hey|good (morning|evening))/,
  };
  const ORDINAL = [[/الاول|اول واحد|first|\b1\b|رقم 1/, 0], [/الثاني|التاني|second|\b2\b|رقم 2/, 1], [/الثالث|التالت|third|\b3\b|رقم 3/, 2]];

  // Times like "بعد 10" / "before 2pm". Hours up to 7 without am/pm are read as afternoon.
  function parseTimes(n) {
    const out = {};
    const hour = (h, m, pm) => { let x = Number(h); if (pm || (x >= 1 && x <= 7)) x = x < 12 ? x + 12 : x; return x >= 6 && x <= 22 ? String(x).padStart(2, '0') + ':' + (m || '00') : null; };
    const after = n.match(/(بعد|من بعد|ابلش|ابدا|بلش|start|after|from)\s*(الساعه|الساعة|at)?\s*(\d{1,2})(?::(\d{2}))?\s*(pm|م|مساء)?/);
    const before = n.match(/(قبل|لحد|لغايه|لغاية|حتى|اخلص|اروح|خلص|before|until|till|end by|finish by)\s*(الساعه|الساعة|at)?\s*(\d{1,2})(?::(\d{2}))?\s*(pm|م|مساء)?/);
    // "ما بدي محاضرات قبل 10" (nothing before 10) means start at 10; "no classes after 3" means end by 3.
    const negated = RE.no.test(n);
    if (after) out[negated ? 'latest' : 'earliest'] = hour(after[3], after[4], after[5]);
    if (before) out[negated ? 'earliest' : 'latest'] = hour(before[3], before[4], before[5]);
    if (!after && /(بكير|الصبح بكير|الصبح|early|morning)/.test(n) && RE.no.test(n)) out.earliest = '10:00';
    if (!before && /(متاخر|المسا|late|evening)/.test(n) && RE.no.test(n)) out.latest = '15:00';
    return out;
  }
  // Credit hours asked for: "15 ساعة", "18 hours", or a bare 9-21 when no time is being discussed.
  function parseCredits(n, hasTime) {
    const m = n.match(/(\d{1,2})\s*(ساعه|ساعات|hours?|credits?|ch)(?![a-z])/) || n.match(/(ساعات|hours|credits)\s*(\d{1,2})/);
    if (m) return Number(m[1].match(/\d/) ? m[1] : m[2]);
    if (hasTime) return null;
    const bare = n.match(/(^|\D)(\d{1,2})(\D|$)/);
    return bare && Number(bare[2]) >= 9 && Number(bare[2]) <= 30 ? Number(bare[2]) : null;
  }

  function approveKey(u, key) {
    const offer = get('offers', u.id), s = offer?.schedules.find((x) => x.key === key);
    if (!s) return { ok: false, text: say(u, 'لم أجد هذا الجدول.', 'I could not find that schedule.') };
    const ev = present(s, context(u, offer.term)).eval;
    if (ev.blocked) return { ok: false, text: say(u, `جدول "${keyName(u, key)}" يخالف قاعدة في الدليل ولا يمكن اعتماده. اختر جدولاً آخر أو اطلب تعديله.`, `The "${keyName(u, key)}" schedule breaks a rule and cannot be approved. Pick another or ask me to change it.`) };
    if (ev.needs_approval && !overloadApproved(u.id, s.section_ids)) return { ok: false, text: say(u, `جدول "${keyName(u, key)}" فيه أكثر من 18 ساعة، فيحتاج توصية المرشد الأكاديمي أولاً. هل أحوّلك إلى المرشد؟`, `"${keyName(u, key)}" has more than 18 hours, so an advisor must recommend it first. Shall I connect you with the advisor?`), show: 'helper' };
    put('offers', { ...offer, decision: { key, at: host.now() } });
    return { ok: true, text: say(u, `تم اعتماد جدول "${keyName(u, key)}" (${ev.credits} ساعة) وحُفظ في "جدولي المعتمد". تذكّر أن تثبّته في نظام التسجيل قبل انتهاء فترة السحب والإضافة.`, `The "${keyName(u, key)}" schedule (${ev.credits} hours) is approved and saved under "My approved schedule". Remember to confirm it in the registration system before add/drop ends.`), show: 'approved' };
  }

  function ruleReply(u, text) {
    const n = fold(text), has = (re) => re.test(n);
    const offer = get('offers', u.id), plan = get('plans', u.id);
    const ctx = context(u, offer?.term || '2026-2'), s = ctx.summary, remaining = remainingOf(ctx), lim = E.limits(s.gpa, ctx.term, remaining);
    const scheduled = [...new Set((offer?.schedules || []).flatMap((x) => x.section_ids.map((id) => get('sections', id)?.code)).filter(Boolean))];
    const named = findCourses(text, ctx.courses, { scheduled, plan: ctx.curriculum.courses });
    const times = parseTimes(n), credits = parseCredits(n, !!(times.earliest || times.latest));
    const days = Object.keys(DAY_RE).filter((d) => DAY_RE[d].test(n));
    const total = ctx.curriculum.total_hours;
    const gpaText = s.gpa === null ? say(u, 'غير محسوب بعد', 'not computed yet') : s.gpa.toFixed(2);
    const stateLine = () => say(u,
      `معدلك التراكمي: ${gpaText} · الساعات المنجزة: ${s.completed_hours}${total ? ` من ${total}` : ''}${remaining !== null ? ` · المتبقي: ${remaining} ساعة` : ''}`,
      `Cumulative GPA: ${gpaText} · Completed hours: ${s.completed_hours}${total ? ` of ${total}` : ''}${remaining !== null ? ` · Remaining: ${remaining} hours` : ''}`);
    const rangeText = () => say(u, `من ${lim.min} إلى ${lim.max} ساعة${lim.absolute > lim.max ? `، وحتى ${lim.absolute} بموافقة المرشد لأن معدلك 3.0 أو أكثر` : ''}${lim.graduating ? ' (متوقع تخرجك هذا الفصل)' : ''}${lim.probation ? ' (لأنك تحت الإنذار الأكاديمي)' : ''}`,
      `${lim.min} to ${lim.max} hours${lim.absolute > lim.max ? `, or up to ${lim.absolute} with advisor approval since your GPA is 3.0+` : ''}${lim.graduating ? ' (you are expected to graduate this term)' : ''}${lim.probation ? ' (you are on academic probation)' : ''}`);
    const needPlan = () => ({ text: say(u, 'أحتاج خطتك الدراسية أو كشف علاماتك أولاً. ارفعها من هنا (PDF أو صورة أو CSV):', 'I need your study plan or transcript first. Upload it here (PDF, image or CSV):'), show: 'upload' });
    const courseLine = (r) => {
      const name = courseName(u, ctx.courses[r.code]);
      const pre = r.prereqs?.length ? say(u, ` · المتطلب السابق: ${r.prereqs.map((p) => `${p.name || p.code} ${p.passed ? '✓' : '✗'}`).join('، ')}`, ` · Prerequisite: ${r.prereqs.map((p) => `${courseName(u, ctx.courses[p.code]) || p.code} ${p.passed ? '✓' : '✗'}`).join(', ')}`) : '';
      const secs = r.sections?.length ? say(u, `\n  الشعب: ${r.sections.slice(0, 3).map((x) => `${x.section}: ${x.days.map((d) => dayName(u, d)).join(' ')} ${x.start}-${x.end}${x.instructor ? ` (${x.instructor})` : ''}`).join(' | ')}`, `\n  Sections: ${r.sections.slice(0, 3).map((x) => `${x.section}: ${x.days.join(' ')} ${x.start}-${x.end}${x.instructor ? ` (${x.instructor})` : ''}`).join(' | ')}`) : '';
      const status = {
        not_in_plan: say(u, 'غير موجودة في خطتك الدراسية', 'not in your study plan'),
        passed: say(u, `نجحت فيها بتقدير ${r.grade}، ولا يجوز إعادتها لأن التقدير C أو أعلى (المادة 12)`, `passed with ${r.grade}; it cannot be retaken because the grade is C or higher (Article 12)`),
        retake_allowed: say(u, `أخذتها سابقاً بتقدير ${r.grade}، ويجوز إعادتها لتحسين التقدير وتُحتسب العلامة الأخيرة (المادة 12)`, `taken before with ${r.grade}; you may retake it and the new grade replaces the old one (Article 12)`),
        not_offered: say(u, 'غير مطروحة في هذا الفصل', 'not offered this term'),
        prereq_missing: say(u, `لا يمكنك تسجيلها الآن${r.needs_hours ? ` (تشترط إنهاء ${r.needs_hours} ساعة)` : ' (متطلب سابق غير منجز)'}`, `you cannot take it yet${r.needs_hours ? ` (needs ${r.needs_hours} completed hours)` : ' (prerequisite not passed)'}`),
        available: say(u, 'متاحة لك هذا الفصل', 'available to you this term'),
      }[r.status];
      return `• ${name} (${r.code}) - ${r.credits} ${say(u, 'ساعات', 'hours')}${r.difficulty ? say(u, ` · الصعوبة ${r.difficulty}/5`, ` · difficulty ${r.difficulty}/5`) : ''}: ${status}${pre}${secs}`;
    };

    // Changes the wishes, rebuilds the three suggestions and explains the result.
    const rebuild = (prefs, notes = []) => {
      const { requested, prefs: p } = makeOffer(u, offer?.term || '2026-2', prefs);
      const fresh = get('offers', u.id), list = fresh.schedules;
      for (const r of requested.filter((x) => x.status !== 'placed' && x.status !== 'not_in_plan')) {
        const why = { prereq: say(u, 'متطلب سابق غير منجز', 'prerequisite not passed'), passed: say(u, `نجحت فيها بتقدير ${r.grade} ولا تُعاد (المادة 12)`, `passed with ${r.grade}, cannot be retaken (Article 12)`), offered: say(u, 'غير مطروحة هذا الفصل', 'not offered this term'), prefs: say(u, 'لا توجد شعبة تناسب الأيام أو الأوقات التي طلبتها', 'no section fits the days or times you asked for'), capacity: say(u, 'كل الشعب ممتلئة', 'all sections are full') }[r.status] || say(u, 'لا يوجد وقت مناسب مع باقي المواد', 'no free slot alongside the other courses');
        notes.push(say(u, `لم أستطع وضع "${courseName(u, ctx.courses[r.code])}": ${why}.`, `I could not place "${courseName(u, ctx.courses[r.code])}": ${why}.`));
      }
      const conds = [];
      if (p.target) conds.push(say(u, `حتى ${p.target} ساعة`, `up to ${p.target} hours`));
      if (p.avoid_days.length) conds.push(say(u, `بدون دوام يوم ${p.avoid_days.map((d) => dayName(u, d)).join(' و')}`, `no classes on ${p.avoid_days.map((d) => dayName(u, d)).join(', ')}`));
      if (p.earliest) conds.push(say(u, `تبدأ بعد ${p.earliest}`, `starting after ${p.earliest}`));
      if (p.latest) conds.push(say(u, `تنتهي قبل ${p.latest}`, `ending by ${p.latest}`));
      if (p.include.length) conds.push(say(u, `مع ${p.include.map((c) => courseName(u, ctx.courses[c])).join('، ')}`, `with ${p.include.map((c) => courseName(u, ctx.courses[c])).join(', ')}`));
      if (p.exclude.length) conds.push(say(u, `بدون ${p.exclude.map((c) => courseName(u, ctx.courses[c])).join('، ')}`, `without ${p.exclude.map((c) => courseName(u, ctx.courses[c])).join(', ')}`));
      const evals = list.map((x) => present(x, ctx).eval);
      // Nothing that meets the rules: say why instead of presenting rule-breaking options as fine.
      if (list.length && evals.every((e) => e.blocked)) {
        const under = evals.every((e) => e.checks.some((c) => c.id === 'credit_min' && c.status === 'block'));
        const best = Math.max(...evals.map((e) => e.credits));
        return {
          text: [stateLine(), under
            ? say(u, `مع هذه الشروط أقصى ما أقدر أوصله ${best} ساعة، وهذا أقل من الحد الأدنى ${lim.min} ساعة (المادة 3). خفّف أحد الشروط، مثلاً اترك يوم الفراغ أو وسّع الأوقات.`, `With these conditions the most I can reach is ${best} hours, below the ${lim.min}-hour minimum (Article 3). Relax one condition, e.g. drop the free day or widen the hours.`)
            : say(u, 'الجداول الممكنة بهذه الشروط تخالف قاعدة في دليل التسجيل. خفّف أحد الشروط وسأعيد المحاولة.', 'The schedules possible with these conditions break a rule in the guide. Relax one condition and I will try again.'),
          conds.length ? say(u, `شروطك الحالية: ${conds.join(' · ')}`, `Your conditions: ${conds.join(' · ')}`) : '', ...notes].filter(Boolean).join('\n'),
          show: 'schedules',
        };
      }
      const head = list.length
        ? say(u, `جهزت لك ${list.length} جداول (${list.map((x) => `${keyName(u, x.key)}: ${present(x, ctx).eval.credits} ساعة`).join('، ')})، كلها خالية من التعارض وفق دليل التسجيل.`, `Here are ${list.length} schedules (${list.map((x) => `${keyName(u, x.key)}: ${present(x, ctx).eval.credits} h`).join(', ')}), all conflict-free under the Registration Guide.`)
        : say(u, 'لم أجد جداول تحقق كل هذه الشروط. جرّب تخفيف أحد الشروط (مثلاً يوم فراغ أقل أو وقت أوسع).', 'No schedule meets all of these conditions. Try relaxing one (fewer free days or a wider time window).');
      const lines = [stateLine(), head, conds.length ? say(u, `شروطك الحالية: ${conds.join(' · ')}`, `Your conditions: ${conds.join(' · ')}`) : '', ...notes,
        list.length ? say(u, 'بدك تعدّل شي؟ (مثلاً: "شيل الفيزياء"، "بدي الخميس فاضي"، "بعد الساعة 10") أو بتحب تتواصل مع المرشد الأكاديمي قبل الاعتماد، أو أعتمدلك واحد منهم؟', 'Want to change anything (e.g. "remove Physics", "keep Thursday free", "after 10")? Or contact the academic advisor first, or shall I approve one?') : ''];
      return { text: lines.filter(Boolean).join('\n'), show: list.length ? 'schedules' : null };
    };

    // 1. Approving, possibly a specific schedule ("اعتمد الأول", "approve the lighter one").
    if (has(RE.approve) && !(has(RE.no) && /(لا|مش|ما|no|dont|don't)\s*(تعتمد|اعتمد|approve)/.test(n))) {
      if (!offer?.schedules.length) return { text: say(u, 'لا توجد جداول لاعتمادها بعد. اطلب مني اقتراح الجداول أولاً.', 'There are no schedules to approve yet. Ask me to suggest some first.') };
      const byWord = has(/متوازن|balanced/) ? 'balanced' : has(/اخف|خفيف|light/) ? 'light' : has(/ايام اقل|اقل ايام|compact|fewer days/) ? 'compact' : null;
      const byOrder = ORDINAL.find(([re]) => re.test(n));
      const key = byWord || (byOrder && offer.schedules[byOrder[1]]?.key) || (offer.schedules.length === 1 ? offer.schedules[0].key : null);
      if (key) return approveKey(u, key);
      return { text: say(u, 'أي جدول بدك أعتمد؟ اضغط "اعتمد هذا الجدول" تحت الجدول، أو اكتب مثلاً "اعتمد الأول".', 'Which schedule should I approve? Press "Approve this schedule" under it, or write e.g. "approve the first one".'), show: 'decide' };
    }
    // 2. Advisor (unless the student is declining it: "لا ما بدي المرشد").
    if (has(RE.helper) && !has(RE.no)) {
      if (!offer?.schedules.length) return { text: say(u, 'بتقدر تتواصل مع المرشد الأكاديمي بعد ما أقترح عليك الجداول. اطلب مني الجداول أولاً.', 'You can contact the academic advisor once I have suggested schedules. Ask me for schedules first.'), show: plan ? null : 'upload' };
      return { text: say(u, 'اكتب سؤالك للمرشد الأكاديمي في النموذج تحت، وبوصله بدون اسمك أو رقمك الجامعي.', 'Write your question for the academic advisor below. It reaches them without your name or university ID.'), show: 'helper' };
    }
    if (has(RE.helper) && has(RE.no)) return offer?.schedules.length ? { text: say(u, 'تمام، بدون مرشد. أي جدول بدك أعتمد؟', 'Fine, no advisor. Which schedule should I approve?'), show: 'decide' } : { text: say(u, 'تمام. اطلب مني الجداول متى ما بدك.', 'Fine. Ask me for schedules whenever you like.') };
    if (has(RE.thanks)) return { text: say(u, 'العفو! إذا احتجت أي تعديل على جدولك أنا هون.', 'You are welcome! I am here if you need any change to your schedule.') };

    // 3. Questions about the student (answered even before schedules exist).
    if (!plan && (has(RE.gpa) || has(RE.hours) || has(RE.grad) || has(RE.schedule) || named.length)) return needPlan();
    const asking = has(RE.question);
    if (has(RE.gpa) && !has(RE.schedule)) {
      const st = E.standing(s.gpa);
      const label = { excellent: say(u, 'ممتاز', 'Excellent'), very_good: say(u, 'جيد جداً', 'Very good'), good: say(u, 'جيد', 'Good'), pass: say(u, 'مقبول', 'Pass'), probation: say(u, 'تحت الإنذار الأكاديمي', 'on academic probation'), none: '-' }[st];
      return { text: [stateLine(), say(u, `تقديرك: ${label}.`, `Standing: ${label}.`), st === 'probation' ? say(u, 'لأن معدلك أقل من 2.0 تقدر تسجّل 12 ساعة كحد أقصى ومادة صعبة وحدة فقط (المادة 5 و11).', 'Because your GPA is below 2.0 you may take at most 12 hours and one hard course (Articles 5 and 11).') : '', ctx.stated?.gpa != null && Math.abs(ctx.stated.gpa - (s.gpa ?? 0)) > 0.01 ? say(u, `ملاحظة: كشفك يذكر معدل ${ctx.stated.gpa}، والمحسوب من موادك ${gpaText}.`, `Note: your transcript states ${ctx.stated.gpa}; your courses compute to ${gpaText}.`) : ''].filter(Boolean).join('\n') };
    }
    if (has(RE.grad)) {
      const gp = Object.values(ctx.courses).find((c) => /مشروع تخرج 1|graduation project 1/i.test(c.name + ' ' + c.name_en));
      return { text: [stateLine(), remaining === null ? say(u, 'خطة تخصصك لا تحدد مجموع الساعات بعد، لذلك لا أستطيع حساب موعد تخرجك. راجع دائرة القبول والتسجيل.', 'Your major plan has no total hours yet, so I cannot work out your graduation. Please check with Admissions and Registration.') : lim.graduating ? say(u, `أنت متوقع تخرجك هذا الفصل (متبقٍ ${remaining} ساعة)، لذلك يحق لك تسجيل حتى 21 ساعة.`, `You are expected to graduate this term (${remaining} hours left), so you may take up to 21 hours.`) : say(u, `متبقٍ لك ${remaining} ساعة للتخرج. يشترط للتخرج معدل تراكمي لا يقل عن 2.0 واجتياز كل المواد الإجبارية ومنها مشروع التخرج (المادة 17).`, `You have ${remaining} hours left. Graduation also needs a cumulative GPA of at least 2.0 and every required course, including the graduation project (Article 17).`), gp && !s.passed.includes(gp.code) ? (s.completed_hours >= (gp.min_hours || 0) ? say(u, `يمكنك تسجيل ${gp.name} الآن.`, `You can register ${gp.name_en} now.`) : say(u, `تحتاج ${gp.min_hours - s.completed_hours} ساعة إضافية قبل تسجيل ${gp.name}.`, `You need ${gp.min_hours - s.completed_hours} more hours before ${gp.name_en}.`)) : ''].filter(Boolean).join('\n') };
    }
    if (has(RE.standing)) return { text: [stateLine(), lim.probation ? say(u, 'أنت تحت الإنذار الأكاديمي (معدل أقل من 2.0): الحد الأقصى 12 ساعة ومادة صعبة وحدة، ويرتفع الإنذار عندما يصبح معدلك 2.0 أو أكثر (المادة 5).', 'You are on academic probation (GPA below 2.0): at most 12 hours and one hard course; it is lifted once your GPA reaches 2.0 (Article 5).') : say(u, 'لست تحت الإنذار الأكاديمي.', 'You are not on academic probation.')].join('\n') };
    if (has(RE.hours) && (has(RE.limit) || (asking && !has(RE.done) && !has(RE.left) && credits === null))) return { text: say(u, `المسموح لك هذا الفصل: ${rangeText()}.`, `You may take ${rangeText()} this term.`) };
    if (has(RE.hours) && (has(RE.done) || has(RE.left)) && !named.length) return { text: stateLine() };
    if (has(RE.failed) && asking && !named.length) {
      const failed = Object.keys(s.latest).filter((c) => s.latest[c] === 'F');
      return { text: failed.length ? say(u, `المواد التي رسبت فيها: ${failed.map((c) => courseName(u, ctx.courses[c])).join('، ')}. يمكنك إعادتها، وتُحتسب العلامة الأخيرة في معدلك (المادة 12). بدك أضيفها للجدول؟`, `Failed courses: ${failed.map((c) => courseName(u, ctx.courses[c])).join(', ')}. You can retake them and the new grade replaces the old one (Article 12). Shall I add them?`) : say(u, 'ما في مواد راسب فيها. 👍', 'You have not failed any course. 👍') };
    }
    if (has(RE.passedList) && !named.length) {
      const list = s.passed.map((c) => `${courseName(u, ctx.courses[c]) || c} (${s.latest[c] || 'P'})`);
      return { text: [stateLine(), list.length ? say(u, `المواد التي نجحت فيها (${list.length}): ${list.join('، ')}`, `Courses you passed (${list.length}): ${list.join(', ')}`) : say(u, 'لا توجد مواد ناجحة في خطتك المرفوعة.', 'No passed courses in your uploaded plan.')].join('\n') };
    }
    if (has(RE.canTake) && !named.length) {
      const { units } = E.eligibleUnits(ctx), codes = units.flatMap((x) => x.codes);
      return { text: codes.length ? say(u, `المواد التي تستطيع تسجيلها هذا الفصل (${codes.length}): ${codes.map((c) => courseName(u, ctx.courses[c])).join('، ')}.\nبدك أبني منها جداول؟`, `Courses you can take this term (${codes.length}): ${codes.map((c) => courseName(u, ctx.courses[c])).join(', ')}.\nShall I build schedules from them?`) : say(u, 'لا توجد مواد متاحة لك هذا الفصل من خطتك.', 'No course from your plan is open to you this term.') };
    }
    if (has(RE.mySchedule) && !has(/اقترح|suggest/)) {
      const d = offer?.decision && offer.schedules.find((x) => x.key === offer.decision.key);
      return d ? { text: say(u, `جدولك المعتمد: "${keyName(u, d.key)}" (${present(d, ctx).eval.credits} ساعة).`, `Your approved schedule: "${keyName(u, d.key)}" (${present(d, ctx).eval.credits} hours).`), show: 'approved' } : { text: say(u, 'لم تعتمد جدولاً بعد.', 'You have not approved a schedule yet.'), show: offer?.schedules.length ? 'decide' : null };
    }
    // A question about specific courses ("شو متطلب تراكيب البيانات؟", "when is Algorithms?").
    if (named.length && asking && has(RE.courseQ) && !has(RE.remove) && !has(RE.retake)) return { text: checkCourses(u, named).map(courseLine).join('\n') };
    if (named.length && asking && !has(RE.schedule) && !has(RE.remove) && !has(RE.retake) && !/(ضيف|حط|زيد|بدي|اريد|add|include)/.test(n)) return { text: checkCourses(u, named).map(courseLine).join('\n') };

    // 4. Building and changing the suggestions.
    const p = { ...(offer?.prefs || {}), include: [...(offer?.prefs?.include || [])], exclude: [...(offer?.prefs?.exclude || [])], avoid_days: [...(offer?.prefs?.avoid_days || [])] };
    let changed = false;
    const notes = [];
    if (has(RE.reset)) { Object.assign(p, { target: null, include: [], exclude: [], avoid_days: [], earliest: null, latest: null }); changed = true; notes.push(say(u, 'مسحت كل الشروط السابقة.', 'I cleared your previous conditions.')); }
    if (credits !== null) {
      if (credits < lim.min || credits > lim.absolute) return { text: say(u, `ما بقدر أعمل جدول من ${credits} ساعة. المسموح لك ${rangeText()}.`, `I cannot build a ${credits}-hour schedule. You may take ${rangeText()}.`) };
      p.target = credits; changed = true;
      if (credits > lim.max) notes.push(say(u, 'أكثر من 18 ساعة يحتاج موافقة المرشد الأكاديمي قبل الاعتماد.', 'More than 18 hours needs academic advisor approval before you can approve it.'));
    } else if (has(RE.lighter)) { const cur = p.target || (offer ? Math.max(...offer.schedules.map((x) => present(x, ctx).eval.credits), lim.min) : lim.max); p.target = Math.max(lim.min, cur - 3); changed = true; }
    else if (has(RE.heavier)) { const cur = p.target || (offer ? Math.max(...offer.schedules.map((x) => present(x, ctx).eval.credits), lim.min) : lim.min); p.target = Math.min(lim.max, cur + 3); changed = true; }
    if (days.length) {
      const wantsOff = has(RE.free) || has(RE.no);
      if (wantsOff) p.avoid_days = [...new Set([...p.avoid_days, ...days])];
      else p.avoid_days = p.avoid_days.filter((d) => !days.includes(d));
      changed = true;
    }
    if (times.earliest) { p.earliest = times.earliest; changed = true; }
    if (times.latest) { p.latest = times.latest; changed = true; }
    if (named.length) {
      const checks = checkCourses(u, named);
      if (has(RE.remove) && !has(RE.retake)) {
        p.exclude = [...new Set([...p.exclude, ...named])]; p.include = p.include.filter((c) => !named.includes(c)); changed = true;
        notes.push(say(u, `شلت ${named.map((c) => courseName(u, ctx.courses[c])).join('، ')} من الجداول.`, `Removed ${named.map((c) => courseName(u, ctx.courses[c])).join(', ')} from the schedules.`));
      } else {
        for (const r of checks) {
          if (r.status === 'not_in_plan') notes.push(say(u, `مادة "${courseName(u, ctx.courses[r.code])}" (${r.code}) غير موجودة في خطتك الدراسية، لذلك لم أضفها.`, `"${courseName(u, ctx.courses[r.code])}" (${r.code}) is not in your study plan, so I did not add it.`));
          else if (r.status === 'passed') notes.push(say(u, `"${courseName(u, ctx.courses[r.code])}" نجحت فيها بتقدير ${r.grade}، وحسب المادة 12 من الدليل لا يجوز إعادة مادة نجحت فيها بتقدير C أو أعلى.`, `You passed "${courseName(u, ctx.courses[r.code])}" with ${r.grade}; under Article 12 a course passed with C or higher cannot be retaken.`));
          else {
            if (r.retake_allowed) notes.push(say(u, `أضفت "${courseName(u, ctx.courses[r.code])}" كإعادة (تقديرك السابق ${r.grade})؛ تُحتسب العلامة الأخيرة في معدلك (المادة 12).`, `Added "${courseName(u, ctx.courses[r.code])}" as a retake (previous grade ${r.grade}); the new grade replaces the old one (Article 12).`));
            p.include = [...new Set([...p.include, r.code])]; p.exclude = p.exclude.filter((c) => c !== r.code); changed = true;
          }
        }
      }
    }
    // Nothing could be changed (a course outside the plan, or passed with C or higher): explain why.
    if (!changed && notes.length && !has(RE.schedule)) return { text: notes.join('\n') };
    if (changed || has(RE.schedule) || has(RE.showSched)) {
      if (!changed && has(RE.showSched) && offer?.schedules.length) return { text: [stateLine(), say(u, 'هاي الجداول المقترحة حالياً:', 'Here are your current suggestions:')].join('\n'), show: 'schedules' };
      if (!changed && !has(RE.schedule) && notes.length) return { text: notes.join('\n') };
      return rebuild(p, notes);
    }
    // Greets by first name and introduces itself by the name the student chose.
    const first = (u.full_name || '').trim().split(/\s+/)[0] || '', bot = u.assistant_name || say(u, 'مساعدك', 'your assistant');
    if (has(RE.hello)) return { text: say(u, `أهلاً ${first ? first + '! ' : 'فيك! '}أنا ${bot}. ${plan ? stateLine() + '\n' : ''}بتقدر تسألني عن معدلك وساعاتك وموادك، أو تطلب مني 3 جداول وتعدّل عليها بأسلوبك.`, `Hi ${first || 'there'}! I am ${bot}. ${plan ? stateLine() + '\n' : ''}Ask me about your GPA, hours and courses, or ask for 3 schedules and adjust them in your own words.`) };
    // Not understood: say so (Article 19) and show what is possible.
    return { text: say(u, `ما فهمت طلبك تماماً. إذا كان سؤالك غير مذكور في دليل التسجيل، راجع دائرة القبول والتسجيل.\nبتقدر تسألني مثلاً:\n• "شو معدلي؟" / "قديش ضايلي ساعات؟"\n• "شو متطلب تراكيب البيانات؟"\n• "اقترحلي جدول 15 ساعة بدون الخميس"\n• "شيل الفيزياء" / "ضيف الخوارزميات" / "بدي أعيد مادة ..."\n• "اعتمد الأول" أو "بدي أتواصل مع المرشد"`, `I did not quite get that. If your question is not covered by the Registration Guide, please ask Admissions and Registration.\nYou can ask, for example:\n• "What is my GPA?" / "How many hours are left?"\n• "What is the prerequisite of Data Structures?"\n• "Suggest 15 hours with Thursday free"\n• "Remove Physics" / "Add Algorithms" / "I want to retake ..."\n• "Approve the first one" or "I want to contact the advisor"`) };
  }

  route('GET', 'student/chat', 'student', ({ user }) => ({ body: { messages: chatOf(user.id) } }));
  route('DELETE', 'student/chat', 'student', ({ user }) => { del('chats', user.id); return { body: { messages: [] } }; });
  route('POST', 'student/chat', 'student', ({ user, body }) => {
    const text = str(body.text, 2000);
    if (!text) fail(422, 'required', { field: 'text' });
    // Answer in the language the student wrote in; the account setting decides only for mixed or numeric text.
    const lang = /[ء-ي]/.test(text) ? 'ar' : /[a-z]{2}/i.test(text) ? 'en' : user.language_pref;
    const reply = ruleReply({ ...user, language_pref: lang }, text);
    const messages = appendChat(user.id, { role: 'user', text }, { role: 'assistant', text: reply.text, show: reply.show });
    return { body: { messages, state: studentState(user), assistant: 'rules' } };
  });
  // Used by the server's AI assistant: anonymized context, and the redacted message it may send onward.
  route('POST', 'student/assistant/context', 'student', ({ user, body }) => ({
    body: { context: assistantContext(user), message: redact(str(body.text, 2000), user), history: chatOf(user.id).slice(-20).map((m) => ({ role: m.role, text: redact(m.text, user) })) },
  }));
  route('POST', 'student/assistant/check-courses', 'student', ({ user, body }) => ({ body: { results: checkCourses(user, (Array.isArray(body.courses) ? body.courses : [body.courses]).map((x) => str(String(x ?? ''), 120)).filter(Boolean).slice(0, 10)) } }));
  // The AI sends the full set of wishes each time; courses outside the plan are reported, never scheduled.
  route('POST', 'student/assistant/schedules', 'student', ({ user, body }) => {
    const term = body.term || get('offers', user.id)?.term || '2026-2';
    const asked = [...new Set(splitCodes(body.include))].slice(0, 10);
    const checks = checkCourses(user, asked);
    const ok = checks.filter((c) => c.status !== 'not_in_plan' && c.status !== 'unknown_course' && c.status !== 'passed').map((c) => c.code);
    makeOffer(user, term, { target: body.target, include: ok, exclude: body.exclude, avoid_days: body.avoid_days, earliest: body.earliest, latest: body.latest });
    return { body: { offer: offerSummary(user), not_scheduled: checks.filter((c) => !ok.includes(c.code)).map((c) => ({ code: c.code, query: c.query, status: c.status, grade: c.grade })) } };
  });
  route('POST', 'student/assistant/approve', 'student', ({ user, body }) => {
    const r = approveKey(user, str(body.key, 12));
    return r.ok ? { body: { approved: body.key } } : { status: 409, body: { error: 'not_approved', reason: r.text } };
  });
  route('POST', 'student/assistant/log', 'student', ({ user, body }) => {
    const messages = appendChat(user.id, { role: 'user', text: str(body.user, 2000) }, { role: 'assistant', text: str(body.assistant, 4000), show: ['upload', 'schedules', 'decide', 'helper', 'approved'].includes(body.show) ? body.show : null });
    return { body: { messages, state: studentState(user), assistant: 'ai' } };
  });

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
