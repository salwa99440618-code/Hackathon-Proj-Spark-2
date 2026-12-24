const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'advisor-test-'));
process.env.DB_FILE = path.join(tmp, 'test.db');
process.env.NODE_ENV = 'test';
process.env.EXPOSE_OTP = '1';

const db = require('../src/db');
const { seed } = require('../src/db/seed');
const { createApp } = require('../src/app');
const { sectionsConflict } = require('../src/lib/time');

let server;
let base;

before(async () => {
  db.open();
  db.migrate();
  seed({ log: () => {} });
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function api(method, url, { token, body, raw } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text, json: raw ? null : text ? JSON.parse(text) : null };
}

const login = async (email, password) => (await api('POST', '/api/auth/login', { body: { email, password } })).json.token;
const admin = () => login('admin@northfield.edu', 'Admin@2026');
const student = (email) => login(email, 'Student@2026');

const sectionId = (code, number, semester = '2026-2') => db.get().prepare(
  'SELECT o.id FROM offered_courses o JOIN courses c ON c.id = o.course_id WHERE c.code = ? AND o.section_number = ? AND o.semester = ?',
).get(code, String(number), semester).id;

const PII = ['full_name', 'university_id', '"email"', 'Lina Good-Standing', '2026001', 'student.cs@northfield.edu'];

test('student signup enforces 7-digit ID, password and OTP verification', async () => {
  const bad = await api('POST', '/api/auth/student/signup', { body: { full_name: 'X Y', university_id: '123456', email: 'a@b.co', password: 'abc12345', major: 'CS' } });
  assert.equal(bad.status, 422);
  assert.ok(bad.json.error.details.some((e) => e.field === 'university_id'));

  const numeric = await api('POST', '/api/auth/student/signup', { body: { full_name: 'X Y', university_id: 1234567, email: 'a@b.co', password: 'abc12345', major: 'CS' } });
  assert.equal(numeric.status, 422, 'ID must be a 7-character digit string');

  const noPw = await api('POST', '/api/auth/student/signup', { body: { full_name: 'X Y', university_id: '1234567', email: 'a@b.co', major: 'CS' } });
  assert.equal(noPw.status, 422);

  const ok = await api('POST', '/api/auth/student/signup', { body: { full_name: 'New Student', university_id: '1234567', email: 'new@northfield.edu', password: 'Passw0rd!', major: 'cybersecurity' } });
  assert.equal(ok.status, 201);
  assert.match(ok.json.dev_otp, /^\d{6}$/);
  assert.match(ok.json.anonymized_id, /^Student #[A-Z]\d{3}$/);

  const early = await api('POST', '/api/auth/login', { body: { email: 'new@northfield.edu', password: 'Passw0rd!' } });
  assert.equal(early.status, 403);
  assert.equal(early.json.error.code, 'EMAIL_NOT_VERIFIED');

  const wrong = await api('POST', '/api/auth/student/verify-otp', { body: { email: 'new@northfield.edu', code: ok.json.dev_otp === '000000' ? '111111' : '000000' } });
  assert.equal(wrong.status, 401);

  const resend = await api('POST', '/api/auth/student/resend-otp', { body: { email: 'new@northfield.edu' } });
  assert.equal(resend.status, 429, 'resend has a cooldown');

  const verified = await api('POST', '/api/auth/student/verify-otp', { body: { email: 'new@northfield.edu', code: ok.json.dev_otp } });
  assert.equal(verified.status, 200);
  assert.ok(verified.json.token);
  assert.equal(verified.json.user.major, 'CYS');

  const dup = await api('POST', '/api/auth/student/signup', { body: { full_name: 'Dup', university_id: '1234567', email: 'other@northfield.edu', password: 'Passw0rd!', major: 'CS' } });
  assert.equal(dup.status, 409);
});

test('helper request → blocked login → admin approval with email + audit → access', async () => {
  const reqd = await api('POST', '/api/auth/helper/request', { body: { full_name: 'Kareem Helper', email: 'kareem@northfield.edu', password: 'Helper123', major: 'CYS' } });
  assert.equal(reqd.status, 201);
  assert.equal(reqd.json.status, 'pending');

  const blocked = await api('POST', '/api/auth/login', { body: { email: 'kareem@northfield.edu', password: 'Helper123' } });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.json.error.code, 'HELPER_PENDING');

  const seededPending = await api('POST', '/api/auth/login', { body: { email: 'pending.helper@northfield.edu', password: 'Helper@2026' } });
  assert.equal(seededPending.json.error.code, 'HELPER_PENDING');

  const token = await admin();
  const list = await api('GET', '/api/admin/helpers?status=pending', { token });
  assert.equal(list.status, 200);
  for (const p of PII) assert.ok(!list.text.includes(p), `admin helper list leaks ${p}`);
  assert.ok(!list.text.includes('kareem@northfield.edu'));
  const kareem = list.json.helpers.find((h) => h.anonymized_id === reqd.json.anonymized_id);

  const approved = await api('PATCH', `/api/admin/helpers/${kareem.id}/approve`, { token });
  assert.equal(approved.status, 200);
  assert.equal(approved.json.helper.status, 'active');

  const logs = await api('GET', '/api/admin/audit-logs', { token });
  const actions = logs.json.audit_logs.map((l) => l.action);
  assert.ok(actions.includes('helper_approved'));
  assert.ok(actions.includes('helper_acceptance_email_sent'));
  assert.ok(!logs.text.includes('kareem@northfield.edu'), 'audit log must not contain email');

  assert.ok(await login('kareem@northfield.edu', 'Helper123'));

  const pending = list.json.helpers.find((h) => h.anonymized_id !== reqd.json.anonymized_id);
  const rejected = await api('PATCH', `/api/admin/helpers/${pending.id}/reject`, { token });
  assert.equal(rejected.json.helper.status, 'rejected');
  const rLogin = await api('POST', '/api/auth/login', { body: { email: 'pending.helper@northfield.edu', password: 'Helper@2026' } });
  assert.equal(rLogin.json.error.code, 'HELPER_REJECTED');

  const forbidden = await api('GET', '/api/admin/helpers', { token: await student('student.cs@northfield.edu') });
  assert.equal(forbidden.status, 403);
});

test('needs_review plan blocks generation until fixed transactionally', async () => {
  const token = await student('student.se@northfield.edu');
  const plan = (await api('GET', '/api/student/plan', { token })).json.plan;
  assert.equal(plan.validation_status, 'needs_review');
  assert.ok(plan.file_errors.some((e) => e.field === 'credits' && e.blocking === false), 'credit mismatch is non-blocking');

  const gated = await api('POST', '/api/student/generate-schedules', { token, body: {} });
  assert.equal(gated.status, 409);
  assert.equal(gated.json.error.code, 'PLAN_NEEDS_REVIEW');

  // One bad op → whole PATCH rolls back.
  const bad = await api('PATCH', '/api/student/plan/entries', { token, body: { operations: [{ op: 'update', entry_id: 'e1', grade: 'B+' }, { op: 'delete', entry_id: 'e999' }] } });
  assert.equal(bad.status, 422);
  const unchanged = (await api('GET', '/api/student/plan', { token })).json.plan;
  assert.equal(unchanged.entries.find((e) => e.entry_id === 'e1').grade, 'B++');

  const blockingIds = plan.file_errors.filter((e) => e.blocking).map((e) => e.entry_id);
  const ops = [];
  for (const e of plan.entries.filter((x) => blockingIds.includes(x.entry_id))) {
    if (e.code === '9999999999') ops.push({ op: 'delete', entry_id: e.entry_id });
    else if (e.grade === 'B++') ops.push({ op: 'update', entry_id: e.entry_id, grade: 'B+' });
    else ops.push({ op: 'update', entry_id: e.entry_id, semester: '2025-1' });
  }
  const fixed = await api('PATCH', '/api/student/plan/entries', { token, body: { operations: ops } });
  assert.equal(fixed.status, 200, fixed.text);
  assert.equal(fixed.json.plan.validation_status, 'valid');
  assert.equal(fixed.json.transitioned_to_valid, true);
  assert.ok(fixed.json.plan.last_corrected_at);

  const gen = await api('POST', '/api/student/generate-schedules', { token, body: {} });
  assert.equal(gen.status, 200);
  assert.equal(gen.json.schedules.length, 3);
});

test('generated schedules: 3 distinct, conflict-free, policy-compliant with reasoning, sources, GPA estimate', async () => {
  const token = await student('student.cs@northfield.edu');
  const gen = await api('POST', '/api/student/generate-schedules', { token, body: { semester: '2026-2' } });
  assert.equal(gen.status, 200, gen.text);
  const { schedules } = gen.json;
  assert.equal(schedules.length, 3);
  assert.equal(new Set(schedules.map((s) => s.section_ids.slice().sort().join(','))).size, 3, 'schedules are distinct');
  for (const s of schedules) {
    assert.equal(s.policy_status, 'compliant', JSON.stringify(s.policy_violations));
    assert.ok(s.total_credits >= 12 && s.total_credits <= 18);
    assert.ok(s.hard_courses.length <= 2);
    for (let i = 0; i < s.sections.length; i += 1) {
      for (let j = i + 1; j < s.sections.length; j += 1) assert.equal(sectionsConflict(s.sections[i], s.sections[j]), false);
    }
    assert.ok(s.sections.every((x) => x.seats_left > 0));
    assert.ok(s.reasoning.length > 0);
    assert.ok(s.sources.some((x) => x.article_number === 9 && x.source_file === 'registration-guide.md' && x.version === '2026'));
    assert.equal(typeof s.gpa_estimate.projected_cumulative_gpa, 'number');
  }
  // Algorithms section 1 is full in the seed timetable.
  assert.ok(!schedules.flatMap((s) => s.section_ids).includes(sectionId('1910011351', 1)));
  assert.ok(gen.json.smart_alerts.some((a) => a.type === 'RETAKE_OPPORTUNITY'));
  assert.ok(gen.json.smart_alerts.some((a) => a.type === 'OVERLOAD_ELIGIBLE'));
  assert.ok(!gen.text.includes('Lina') && !gen.text.includes('2026001"'), 'no PII in advisor output');
});

test('probation + mismatch edge case', async () => {
  const token = await student('student.probation@northfield.edu');
  const gen = await api('POST', '/api/student/generate-schedules', { token, body: { requested_credits: 15 } });
  assert.equal(gen.status, 200, gen.text);
  assert.equal(gen.json.student_summary.probation, true);
  assert.equal(gen.json.limits.max_credits, 12);
  const types = gen.json.mismatch_alerts.map((a) => a.type);
  for (const t of ['MAJOR_MISMATCH', 'GPA_MISMATCH', 'CREDITS_MISMATCH', 'PREREQUISITE_HISTORY', 'INCOMPLETE_PENDING']) assert.ok(types.includes(t), t);
  assert.ok(gen.json.policy_violations.some((v) => v.rule === 'PROBATION_MAX_EXCEEDED' && v.article === 5));
  for (const s of gen.json.schedules) {
    assert.ok(s.total_credits <= 12);
    assert.ok(s.hard_courses.length <= 1);
  }
  assert.ok(gen.json.smart_alerts.some((a) => a.type === 'ACADEMIC_PROBATION'));
  // Failed courses are prioritised for retake.
  assert.ok(gen.json.schedules[0].sections.some((x) => ['1910011110', '110101152'].includes(x.course_code)));

  const overload = await api('POST', '/api/student/helper-requests', { token, body: { question: 'Can I take 19?', request_type: 'overload', requested_credits: 19 } });
  assert.equal(overload.status, 422);
});

test('approve-schedule enforces policy (minute-level conflict, prereqs, retake) and is transactional', async () => {
  const token = await student('student.cs@northfield.edu');
  // AI sec 1 is Sun/Tue/Thu 10:30-11:20; Systems Analysis sec 1 is 11:00-11:50 → 20-minute overlap.
  const conflict = await api('POST', '/api/student/approve-schedule', {
    token, body: { section_ids: [sectionId('1910011460', 1), sectionId('151002470', 1)] },
  });
  assert.equal(conflict.status, 422);
  const rules = conflict.json.error.details.policy_violations.map((v) => v.rule);
  assert.ok(rules.includes('TIME_CONFLICT'));
  assert.ok(rules.includes('BELOW_MINIMUM_LOAD'));

  const policy = await api('POST', '/api/student/approve-schedule', {
    token, body: { section_ids: [sectionId('1910011100', 1), sectionId('1910011214', 1), sectionId('1910011423', 1), sectionId('1910011351', 1)] },
  });
  const r2 = policy.json.error.details.policy_violations.map((v) => v.rule);
  for (const r of ['RETAKE_NOT_ALLOWED', 'COREQUISITE_MISSING', 'PREREQUISITE_NOT_MET', 'SECTION_FULL']) assert.ok(r2.includes(r), r);

  const gen = await api('POST', '/api/student/generate-schedules', { token, body: {} });
  const pick = gen.json.schedules[0];
  const before = db.get().prepare('SELECT id, enrolled_count FROM offered_courses').all();
  const ok = await api('POST', '/api/student/approve-schedule', { token, body: { section_ids: pick.section_ids } });
  assert.equal(ok.status, 201, ok.text);
  assert.equal(ok.json.approved_schedule.total_credits, pick.total_credits);
  const afterRows = new Map(db.get().prepare('SELECT id, enrolled_count FROM offered_courses').all().map((r) => [r.id, r.enrolled_count]));
  for (const b of before) assert.equal(afterRows.get(b.id), b.enrolled_count + (pick.section_ids.includes(b.id) ? 1 : 0));

  // Re-approving a different option releases the old seats.
  const alt = gen.json.schedules[1];
  const re = await api('POST', '/api/student/approve-schedule', { token, body: { section_ids: alt.section_ids } });
  assert.equal(re.status, 201, re.text);
  for (const id of pick.section_ids.filter((x) => !alt.section_ids.includes(x))) {
    assert.equal(db.get().prepare('SELECT enrolled_count FROM offered_courses WHERE id = ?').get(id).enrolled_count, before.find((b) => b.id === id).enrolled_count);
  }

  const ics = await api('GET', `/api/student/schedule/${re.json.approved_schedule.id}/ics`, { token, raw: true });
  assert.equal(ics.status, 200);
  assert.match(ics.text, /^BEGIN:VCALENDAR\r\n/);
  assert.match(ics.text, /RRULE:FREQ=WEEKLY;BYDAY=/);
  assert.equal((ics.text.match(/BEGIN:VEVENT/g) || []).length, alt.sections.length);

  const other = await student('student.cys@northfield.edu');
  const denied = await api('GET', `/api/student/schedule/${re.json.approved_schedule.id}/ics`, { token: other, raw: true });
  assert.equal(denied.status, 404);
});

test('helper sees only anonymized data; schedule only when shared; overload needs helper approval', async () => {
  const helper = await login('helper.cs@northfield.edu', 'Helper@2026');
  const list = await api('GET', '/api/helper/requests?major=CS', { token: helper });
  assert.equal(list.status, 200);
  assert.ok(list.json.requests.some((r) => r.status === 'pending' && r.schedule_shared && r.suggested_schedules.length === 3));
  for (const p of PII) assert.ok(!list.text.includes(p), `helper view leaks ${p}`);

  const cs = await student('student.cs@northfield.edu');
  const q = await api('POST', '/api/student/helper-requests', { token: cs, body: { question: 'Is Theory of Computation hard?', request_type: 'question' } });
  assert.equal(q.status, 201);
  const qView = (await api('GET', '/api/helper/requests', { token: helper })).json.requests.find((r) => r.id === q.json.helper_request.id);
  assert.equal(qView.suggested_schedules, null, 'no schedule exposed for a plain question');

  // Overload flow — CYS student, GPA ≥ 3.0.
  const cys = await student('student.cys@northfield.edu');
  const gen = await api('POST', '/api/student/generate-schedules', { token: cys, body: { requested_credits: 21 } });
  assert.equal(gen.status, 200, gen.text);
  const big = gen.json.schedules.find((s) => s.total_credits > 18);
  assert.ok(big, 'at least one schedule uses the overload');
  assert.equal(big.policy_status, 'needs_helper_approval');
  assert.ok(gen.json.smart_alerts.some((a) => a.type === 'GRADUATION_PROJECT_ELIGIBLE'));

  const noApproval = await api('POST', '/api/student/approve-schedule', { token: cys, body: { section_ids: big.section_ids } });
  assert.equal(noApproval.status, 422);
  assert.ok(noApproval.json.error.details.policy_violations.some((v) => v.rule === 'HELPER_APPROVAL_REQUIRED' && v.article === 18));

  const hr = await api('POST', '/api/student/helper-requests', { token: cys, body: { question: 'Please approve my 21-credit load', request_type: 'overload', requested_credits: 21 } });
  assert.equal(hr.status, 201, hr.text);
  const reqId = hr.json.helper_request.id;
  const chosen = hr.json.helper_request.suggested_schedules.find((s) => s.total_credits > 18);

  const csHelperOnCys = await api('GET', '/api/helper/requests?major=CYS', { token: helper });
  assert.ok(csHelperOnCys.json.requests.some((r) => r.id === reqId));

  const reply = await api('POST', `/api/helper/requests/${reqId}/reply`, { token: helper, body: { reply: 'Approved — keep an eye on the workload.', approve: true, recommended_schedule_id: chosen.schedule_id } });
  assert.equal(reply.status, 200, reply.text);
  assert.equal(reply.json.request.status, 'approved');

  const ok = await api('POST', '/api/student/approve-schedule', { token: cys, body: { helper_request_id: reqId } });
  assert.equal(ok.status, 201, ok.text);
  assert.ok(ok.json.approved_schedule.total_credits > 18 && ok.json.approved_schedule.total_credits <= 21);
});

test('admin curriculum + schedule CRUD with catalog import and exact HH:MM', async () => {
  const token = await admin();
  const imp = await api('POST', '/api/admin/curriculum/import', { token, body: {} });
  assert.equal(imp.status, 200);
  assert.equal(imp.json.imported, 42);

  const plans = await api('GET', '/api/admin/curriculum', { token });
  assert.deepEqual(plans.json.plans.map((p) => p.major).sort(), ['CS', 'CYS', 'SE']);
  assert.ok(plans.json.plans.every((p) => p.graduation_credits_required === 132));

  const courses = await api('GET', '/api/admin/curriculum/courses', { token });
  const gp1 = courses.json.courses.find((c) => c.code === '1910011490');
  assert.equal(gp1.is_graduation_project, true);
  assert.equal(gp1.min_completed_credits, 80);
  assert.equal(courses.json.courses.find((c) => c.code === '1910011100').corequisites[0], '1910011101');

  const created = await api('POST', '/api/admin/curriculum/courses', { token, body: { code: '1910011999', name_ar: 'أمن الشبكات', name_en: 'Network Security', major: 'CYS', credits: 3, difficulty: 4, prerequisites: ['1910011320'] } });
  assert.equal(created.status, 201, created.text);
  const upd = await api('PUT', `/api/admin/curriculum/courses/${created.json.course.id}`, { token, body: { difficulty: 5 } });
  assert.equal(upd.json.course.difficulty, 5);
  assert.deepEqual(upd.json.course.prerequisites, ['1910011320']);

  const badTime = await api('POST', '/api/admin/schedule', { token, body: { semester: '2026-2', course_code: '1910011999', section_number: '1', days: 'Sun,Tue', start_time: '8:00', end_time: '09:15', capacity: 30 } });
  assert.equal(badTime.status, 422);
  const clash = await api('POST', '/api/admin/schedule', { token, body: { semester: '2026-2', course_code: '1910011999', section_number: '1', days: 'Sun', start_time: '08:30', end_time: '09:45', room: 'IT-101', capacity: 30 } });
  assert.equal(clash.status, 409, 'room double-booking rejected');
  const sec = await api('POST', '/api/admin/schedule', { token, body: { semester: '2026-2', course_code: '1910011999', section_number: '1', days: 'Mon Wed', start_time: '15:30', end_time: '16:45', room: 'IT-130', capacity: 30 } });
  assert.equal(sec.status, 201, sec.text);
  assert.equal(sec.json.section.days, 'Mon,Wed');
  const put = await api('PUT', `/api/admin/schedule/${sec.json.section.id}`, { token, body: { end_time: '17:00' } });
  assert.equal(put.json.section.end_time, '17:00');
  assert.equal((await api('DELETE', `/api/admin/schedule/${sec.json.section.id}`, { token })).status, 204);
  assert.equal((await api('DELETE', `/api/admin/curriculum/courses/${created.json.course.id}`, { token })).status, 204);

  const csvImport = await api('POST', '/api/admin/schedule/import', { token, body: { csv: 'semester,course_code,section_number,days,start_time,end_time,room,instructor,capacity\n2026-2,1910011240,2,Mon,7:00,08:00,X,Y,10\n2026-2,1910011240,2,Mon,07:00,08:00,X-1,Y,10' } });
  assert.equal(csvImport.json.imported, 1);
  assert.equal(csvImport.json.errors[0].row, 2);
});

test('student can delete their plan (Article 20)', async () => {
  const token = await student('student.se@northfield.edu');
  const del = await api('DELETE', '/api/student/plan', { token });
  assert.equal(del.status, 200);
  assert.ok(del.json.deletion_requested_at);
  assert.equal((await api('GET', '/api/student/plan', { token })).status, 404);
  const row = db.get().prepare("SELECT entries, completed_courses FROM student_plans WHERE deletion_requested_at IS NOT NULL AND anonymized_id = (SELECT anonymized_id FROM users WHERE email = 'student.se@northfield.edu')").get();
  assert.equal(row.entries, '[]');
  assert.equal((await api('POST', '/api/student/generate-schedules', { token, body: {} })).status, 404);
});
