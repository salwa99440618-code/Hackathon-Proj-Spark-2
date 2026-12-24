const express = require('express');
const db = require('../db');
const config = require('../config');
const { requireAuth } = require('../middleware/auth');
const { notFound, conflict, unprocessable, badRequest, HttpError } = require('../lib/errors');
const { audit } = require('../lib/platform');
const { isHHMM, normalizeDays } = require('../lib/time');
const { buildIcs } = require('../lib/ics');
const planService = require('../services/planService');
const { loadCatalog } = require('../services/catalogService');
const { buildContext, evaluateSchedule, LIMITS } = require('../services/policyEngine');
const { generateSchedules, loadSectionsByIds, publicSection, estimateGpa } = require('../services/scheduler');
const { toAdvisorInput } = require('../services/anonymizer');

const router = express.Router();
router.use(requireAuth('student'));

const planView = (p) => ({
  id: p.id,
  anonymized_id: p.anonymized_id,
  major: p.major,
  validation_status: p.validation_status,
  file_errors: p.file_errors,
  blocking_error_count: p.file_errors.filter((e) => e.blocking).length,
  mismatch_alerts: p.mismatch_alerts,
  entries: p.entries,
  completed_courses: p.completed_courses,
  failed_courses: p.failed_courses,
  current_gpa: p.current_gpa,
  completed_credits: p.completed_credits,
  probation_flag: p.probation_flag,
  stated_gpa: p.stated_gpa,
  stated_completed_credits: p.stated_completed_credits,
  declared_major: p.declared_major,
  uploaded_at: p.uploaded_at,
  last_corrected_at: p.last_corrected_at,
});

function requirePlan(userId) {
  const plan = planService.activePlan(userId);
  if (!plan) throw notFound('No study plan uploaded — use POST /api/student/upload-plan first');
  return plan;
}

/** Gate for anything that reasons over the plan (generation, approval, helper review). */
function requireValidPlan(userId) {
  const plan = requirePlan(userId);
  const blocking = plan.file_errors.filter((e) => e.blocking);
  if (blocking.length) {
    throw new HttpError(409, 'PLAN_NEEDS_REVIEW', `Plan has ${blocking.length} unresolved file error(s); fix them via PATCH /api/student/plan/entries`, { file_errors: blocking });
  }
  return plan;
}

function parseSemester(raw) {
  const s = raw || config.currentSemester;
  if (!/^(\d{4}-[123]|\d{4}-S|S)$/.test(s)) throw unprocessable('semester must look like 2026-2 or S');
  return s;
}

function parsePreferences(p = {}) {
  const prefs = {};
  if (p.avoid_days) {
    const d = normalizeDays(p.avoid_days);
    if (!d) throw unprocessable('preferences.avoid_days contains an unknown day');
    prefs.avoid_days = d.split(',');
  }
  for (const k of ['earliest_start', 'latest_end']) {
    if (p[k] !== undefined) {
      if (!isHHMM(p[k])) throw unprocessable(`preferences.${k} must be HH:MM`);
      prefs[k] = p[k];
    }
  }
  return prefs;
}

router.get('/me', (req, res) => {
  const plan = planService.activePlan(req.user.id);
  res.json({ anonymized_id: req.user.anonymized_id, major: req.user.major, language_pref: req.user.language_pref, has_plan: Boolean(plan), plan_status: plan?.validation_status ?? null });
});

// ------------------------------------------------------------------ plan upload & fixes
router.post('/upload-plan', (req, res) => {
  const body = req.body || {};
  if (!Array.isArray(body.courses) && !Array.isArray(body.entries) && typeof body.csv !== 'string') {
    throw unprocessable('Send { courses: [{ code, grade, semester?, credits? }] } or { csv: "code,grade,semester,credits\\n..." }');
  }
  const result = planService.ingest(req.user, body);
  const plan = db.transaction((d) => {
    // A new upload supersedes the previous one.
    d.prepare("UPDATE student_plans SET deletion_requested_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), entries = '[]', completed_courses = '[]', failed_courses = '[]' WHERE student_id = ? AND deletion_requested_at IS NULL").run(req.user.id);
    const info = d.prepare(`INSERT INTO student_plans (student_id, anonymized_id, major, declared_major, source_format, entries, stated_gpa, stated_completed_credits)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(req.user.id, req.user.anonymized_id, result.planMajor, result.declaredMajor, result.format, JSON.stringify(result.entries),
        result.statedGpa === null ? null : Number(result.statedGpa), result.statedCredits === null ? null : Number(result.statedCredits));
    planService.savePlanDerived(info.lastInsertRowid, result.derived);
    audit(req.user, 'plan_uploaded', `student_plans:${info.lastInsertRowid}`, { status: result.derived.validation_status, file_errors: result.derived.file_errors.length });
    return planService.hydratePlan(d.prepare('SELECT * FROM student_plans WHERE id = ?').get(info.lastInsertRowid));
  });
  // Non-blocking ingest: always 201, even when the file needs manual review.
  res.status(201).json({
    plan: planView(plan),
    next_step: plan.validation_status === 'valid' ? 'POST /api/student/generate-schedules' : 'PATCH /api/student/plan/entries to fix file_errors',
  });
});

router.get('/plan', (req, res) => res.json({ plan: planView(requirePlan(req.user.id)) }));

router.patch('/plan/entries', (req, res) => {
  const body = req.body || {};
  const ops = body.operations;
  const headerKeys = ['stated_gpa', 'stated_completed_credits', 'declared_major'].filter((k) => k in body);
  if ((!Array.isArray(ops) || !ops.length) && !headerKeys.length) {
    throw unprocessable('Send { operations: [{ op: "update", entry_id, grade }, { op: "add", code, grade }, { op: "delete", entry_id }] }');
  }
  const plan = db.transaction((d) => {
    const current = planService.activePlan(req.user.id);
    if (!current) throw notFound('No study plan uploaded');
    const { entries, problems } = planService.applyEntryOps(current.entries, ops || []);
    if (problems.length) throw unprocessable('Some operations could not be applied; nothing was changed', problems); // rolls back
    const statedGpa = 'stated_gpa' in body ? body.stated_gpa : current.stated_gpa;
    const statedCredits = 'stated_completed_credits' in body ? body.stated_completed_credits : current.stated_completed_credits;
    const declaredMajor = 'declared_major' in body ? body.declared_major : current.declared_major;
    const derived = planService.evaluatePlan({ entries, accountMajor: req.user.major, declaredMajor, statedGpa, statedCredits });
    planService.savePlanDerived(current.id, derived, {
      entries: JSON.stringify(entries),
      declared_major: declaredMajor === null || declaredMajor === undefined ? null : String(declaredMajor),
      stated_gpa: statedGpa === null || statedGpa === undefined ? null : Number(statedGpa),
      stated_completed_credits: statedCredits === null || statedCredits === undefined ? null : Number(statedCredits),
      last_corrected_at: db.now(),
    });
    audit(req.user, 'plan_corrected', `student_plans:${current.id}`, { operations: (ops || []).length, status: derived.validation_status });
    return planService.hydratePlan(d.prepare('SELECT * FROM student_plans WHERE id = ?').get(current.id));
  });
  res.json({ plan: planView(plan), transitioned_to_valid: plan.validation_status === 'valid' });
});

router.delete('/plan', (req, res) => {
  const deletedAt = db.transaction((d) => {
    const plan = planService.activePlan(req.user.id);
    if (!plan) throw notFound('No study plan to delete');
    const ts = db.now();
    // Article 20: purge academic content; keep a tombstone row recording when deletion was requested.
    d.prepare(`UPDATE student_plans SET deletion_requested_at = ?, entries = '[]', completed_courses = '[]', failed_courses = '[]',
               file_errors = '[]', mismatch_alerts = '[]', current_gpa = NULL, completed_credits = 0, stated_gpa = NULL,
               stated_completed_credits = NULL WHERE student_id = ? AND deletion_requested_at IS NULL`).run(ts, req.user.id);
    audit(req.user, 'plan_deleted', `student_plans:${plan.id}`);
    return ts;
  });
  res.json({ deleted: true, deletion_requested_at: deletedAt, source: { source_file: 'registration-guide.md', article_number: 20 } });
});

// ------------------------------------------------------------------ schedule generation
function runGeneration(user, body) {
  const plan = requireValidPlan(user.id);
  const semester = parseSemester(body.semester);
  const requested = body.requested_credits === undefined ? null : Number(body.requested_credits);
  if (requested !== null && !(Number.isInteger(requested) && requested > 0 && requested <= 30)) throw unprocessable('requested_credits must be a positive integer');
  const catalog = loadCatalog();
  // Only the anonymized plan reaches the advisor (Article 20).
  const input = toAdvisorInput(user, plan);
  const ctx = buildContext(input, catalog);
  // Cross-validation is recomputed so alerts reflect the current catalog.
  const derived = planService.evaluatePlan({ entries: plan.entries, accountMajor: user.major, declaredMajor: plan.declared_major, statedGpa: plan.stated_gpa, statedCredits: plan.stated_completed_credits });
  const out = generateSchedules(ctx, { semester, requestedCredits: requested, preferences: parsePreferences(body.preferences) });
  return { plan, ctx, mismatchAlerts: derived.mismatch_alerts, out };
}

router.post('/generate-schedules', (req, res) => {
  const { ctx, mismatchAlerts, out } = runGeneration(req.user, req.body || {});
  audit(req.user, 'schedules_generated', 'student_plans', { semester: out.semester, count: out.schedules.length });
  res.json({
    anonymized_id: ctx.anonymized_id,
    student_summary: {
      major: ctx.major, current_gpa: ctx.gpa, completed_credits: ctx.completedCredits,
      remaining_credits: ctx.remainingCredits, graduation_credits: ctx.graduationCredits, probation: ctx.probation,
    },
    mismatch_alerts: mismatchAlerts,
    policy_violations: out.load_violations,
    ...out,
  });
});

// ------------------------------------------------------------------ helper review requests (student side)
router.post('/helper-requests', (req, res) => {
  const body = req.body || {};
  const type = body.request_type || 'question';
  if (!['question', 'review', 'overload'].includes(type)) throw unprocessable('request_type must be question, review or overload');
  if (!body.question || String(body.question).trim().length < 3) throw unprocessable('question is required');

  const { ctx, mismatchAlerts, out } = runGeneration(req.user, body);
  let suggested = null;
  let violations = out.load_violations;
  if (type !== 'question') {
    // Article 18: a helper only sees the schedule because the student asked for review/overload.
    suggested = out.schedules.map((s) => ({ ...s, sources: s.sources.map((x) => x.article_number) }));
    if (Array.isArray(body.section_ids) && body.section_ids.length) {
      const sections = loadSectionsByIds(body.section_ids.map(Number));
      const check = evaluateSchedule(ctx, sections, { semester: out.semester, helperApproved: false });
      suggested.push({
        schedule_id: 'CUSTOM', strategy: 'student_custom', section_ids: sections.map((s) => s.id), sections: sections.map(publicSection),
        total_credits: check.total_credits, requires_helper_approval: check.requires_helper_approval,
        policy_violations: check.violations, policy_warnings: check.warnings, gpa_estimate: estimateGpa(ctx, sections),
      });
      violations = [...violations, ...check.violations];
    }
    if (type === 'overload') {
      if (ctx.probation) throw new HttpError(422, 'POLICY_VIOLATION', 'Students on academic probation cannot request an overload (Article 5)');
      if (!suggested.some((s) => s.total_credits > LIMITS.maxMain)) {
        throw unprocessable('Overload requests need requested_credits > 18 or a custom section_ids selection above 18 credits');
      }
    }
  }
  const id = db.transaction((d) => {
    const info = d.prepare(`INSERT INTO helper_requests (student_id, anonymized_student_id, major, gpa, question, request_type, schedule_shared,
                              mismatch_alerts, policy_violations, suggested_schedules)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(req.user.id, req.user.anonymized_id, ctx.major, ctx.gpa, String(body.question).trim(), type, suggested ? 1 : 0,
        JSON.stringify(mismatchAlerts), JSON.stringify(violations), suggested ? JSON.stringify(suggested) : null);
    audit(req.user, 'helper_request_created', `helper_requests:${info.lastInsertRowid}`, { type });
    return info.lastInsertRowid;
  });
  res.status(201).json({ helper_request: helperRequestView(db.get().prepare('SELECT * FROM helper_requests WHERE id = ?').get(id)) });
});

const helperRequestView = (r) => ({
  id: r.id, request_type: r.request_type, question: r.question, status: r.status, schedule_shared: Boolean(r.schedule_shared),
  helper_reply: r.helper_reply, recommended_schedule_id: r.recommended_schedule_id,
  suggested_schedules: db.parseJson(r.suggested_schedules), created_at: r.created_at, updated_at: r.updated_at,
});

router.get('/helper-requests', (req, res) => {
  const rows = db.get().prepare('SELECT * FROM helper_requests WHERE student_id = ? ORDER BY id DESC').all(req.user.id);
  res.json({ helper_requests: rows.map(helperRequestView) });
});

// ------------------------------------------------------------------ approval & export
router.post('/approve-schedule', (req, res) => {
  const body = req.body || {};
  const semester = parseSemester(body.semester);
  let sectionIds = Array.isArray(body.section_ids) ? body.section_ids.map(Number) : null;
  let helperRequest = null;
  if (body.helper_request_id) {
    helperRequest = db.get().prepare('SELECT * FROM helper_requests WHERE id = ? AND student_id = ?').get(Number(body.helper_request_id), req.user.id);
    if (!helperRequest) throw notFound('Helper request not found');
    if (!sectionIds && helperRequest.recommended_schedule_id) {
      const rec = (db.parseJson(helperRequest.suggested_schedules, []) || []).find((s) => s.schedule_id === helperRequest.recommended_schedule_id);
      sectionIds = rec?.section_ids || null;
    }
  }
  if (!sectionIds || !sectionIds.length || sectionIds.some((x) => !Number.isInteger(x))) throw badRequest('section_ids (array of offered section ids) is required');
  if (new Set(sectionIds).size !== sectionIds.length) throw unprocessable('section_ids contains duplicates');

  const plan = requireValidPlan(req.user.id);
  const catalog = loadCatalog();
  const ctx = buildContext(toAdvisorInput(req.user, plan), catalog);

  const saved = db.transaction((d) => {
    const sections = loadSectionsByIds(sectionIds);
    if (sections.length !== sectionIds.length) {
      const found = new Set(sections.map((s) => s.id));
      throw unprocessable('Unknown section ids', sectionIds.filter((x) => !found.has(x)));
    }
    const previous = d.prepare('SELECT * FROM approved_schedules WHERE student_id = ? AND semester = ?').get(req.user.id, semester);
    const held = new Set(previous ? db.parseJson(previous.selected_sections, []).map((s) => s.section_id) : []);
    // Overload (> 18) is only confirmable with an approved helper request (Article 18).
    const helperApproved = Boolean(helperRequest && helperRequest.status === 'approved' && helperRequest.request_type === 'overload');
    const check = evaluateSchedule(ctx, sections, { semester, helperApproved, heldSectionIds: held });
    if (!check.is_valid) {
      throw new HttpError(422, 'POLICY_VIOLATION', 'Schedule violates registration-guide.md', { policy_violations: check.violations, policy_warnings: check.warnings });
    }
    // Release seats from a previous approval (Article 10 allows switching sections), then claim new ones.
    if (previous) {
      for (const id of held) d.prepare('UPDATE offered_courses SET enrolled_count = MAX(enrolled_count - 1, 0) WHERE id = ?').run(id);
      d.prepare('DELETE FROM approved_schedules WHERE id = ?').run(previous.id);
    }
    const claim = d.prepare('UPDATE offered_courses SET enrolled_count = enrolled_count + 1 WHERE id = ? AND enrolled_count < capacity');
    for (const s of sections) {
      if (!claim.run(s.id).changes) throw conflict(`Section ${s.course_code}/${s.section_number} filled up — choose another section`, { section_id: s.id });
    }
    const gpa = estimateGpa(ctx, sections);
    const info = d.prepare(`INSERT INTO approved_schedules (student_id, semester, selected_sections, total_credits, estimated_gpa_impact, helper_request_id)
                            VALUES (?, ?, ?, ?, ?, ?)`)
      .run(req.user.id, semester, JSON.stringify(sections.map(publicSection)), check.total_credits, gpa.estimated_gpa_impact, helperRequest?.id ?? null);
    audit(req.user, previous ? 'schedule_reapproved' : 'schedule_approved', `approved_schedules:${info.lastInsertRowid}`, { semester, credits: check.total_credits });
    return { id: info.lastInsertRowid, warnings: check.warnings, gpa };
  });
  res.status(201).json({
    approved_schedule: scheduleView(db.get().prepare('SELECT * FROM approved_schedules WHERE id = ?').get(saved.id)),
    policy_warnings: saved.warnings,
    gpa_estimate: saved.gpa,
    ics_url: `/api/student/schedule/${saved.id}/ics`,
  });
});

const scheduleView = (r) => ({
  id: r.id, semester: r.semester, selected_sections: db.parseJson(r.selected_sections, []), total_credits: r.total_credits,
  estimated_gpa_impact: r.estimated_gpa_impact, helper_request_id: r.helper_request_id, approved_at: r.approved_at,
});

router.get('/schedules', (req, res) => {
  const rows = db.get().prepare('SELECT * FROM approved_schedules WHERE student_id = ? ORDER BY semester DESC').all(req.user.id);
  res.json({ approved_schedules: rows.map(scheduleView) });
});

router.get('/schedule/:id/ics', (req, res) => {
  const row = db.get().prepare('SELECT * FROM approved_schedules WHERE id = ? AND student_id = ?').get(Number(req.params.id), req.user.id);
  if (!row) throw notFound('Approved schedule not found');
  const ics = buildIcs({
    scheduleId: row.id,
    semester: row.semester,
    sections: db.parseJson(row.selected_sections, []),
    startDate: config.semesterStartDate,
    weeks: config.semesterWeeks,
    calName: `Northfield ${row.semester}`,
  });
  res.set('Content-Type', 'text/calendar; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="schedule-${row.semester}.ics"`);
  res.send(ics);
});

module.exports = router;
