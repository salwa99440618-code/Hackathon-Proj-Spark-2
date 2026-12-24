const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const db = require('../db');
const config = require('../config');
const { requireAuth, stripPii } = require('../middleware/auth');
const { notFound, unprocessable, conflict, badRequest } = require('../lib/errors');
const { audit, sendMail, normalizeMajor, MAJORS } = require('../lib/platform');
const { isHHMM } = require('../lib/time');
const catalogService = require('../services/catalogService');

const router = express.Router();
router.use(requireAuth('admin'), stripPii);

const intId = (v) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw badRequest('id must be a positive integer');
  return n;
};

/** CSV comes either as text/csv body, as { csv: "..." }, or defaults to the bundled data file. */
function csvFrom(req, defaultFile) {
  if (typeof req.body === 'string' && req.body.trim()) return req.body;
  if (req.body && typeof req.body.csv === 'string') return req.body.csv;
  return fs.readFileSync(path.join(config.dataDir, defaultFile), 'utf8');
}

// ---------------------------------------------------------------- helpers
const helperView = (u) => ({ id: u.id, anonymized_id: u.anonymized_id, role: u.role, major: u.major, status: u.status, language_pref: u.language_pref, created_at: u.created_at });

router.get('/helpers', (req, res) => {
  const { status } = req.query;
  const rows = status
    ? db.get().prepare("SELECT * FROM users WHERE role = 'helper' AND status = ? ORDER BY created_at DESC").all(status)
    : db.get().prepare("SELECT * FROM users WHERE role = 'helper' ORDER BY created_at DESC").all();
  res.json({ helpers: rows.map(helperView) });
});

function setHelperStatus(req, status) {
  const id = intId(req.params.id);
  return db.transaction((d) => {
    const helper = d.prepare("SELECT * FROM users WHERE id = ? AND role = 'helper'").get(id);
    if (!helper) throw notFound('Helper not found');
    if (helper.status === status) throw conflict(`Helper is already ${status}`);
    d.prepare('UPDATE users SET status = ? WHERE id = ?').run(status, id);
    audit(req.user, status === 'active' ? 'helper_approved' : 'helper_rejected', `users:${id}`, { helper: helper.anonymized_id });
    if (status === 'active') {
      sendMail({
        to: helper.email,
        subject: 'Your helper account was approved / تمت الموافقة على حساب المرشد',
        text: 'Your Student Union academic helper account is now active. You can sign in.',
        actor: req.user,
        action: 'helper_acceptance_email_sent',
        target: `users:${id}`,
      });
    }
    return { ...helper, status };
  });
}

router.patch('/helpers/:id/approve', (req, res) => {
  const helper = setHelperStatus(req, 'active');
  res.json({ helper: helperView(helper), acceptance_email: 'sent' });
});

router.patch('/helpers/:id/reject', (req, res) => {
  res.json({ helper: helperView(setHelperStatus(req, 'rejected')) });
});

// ---------------------------------------------------------------- curriculum
function courseView(code, catalog) {
  const c = catalog.get(code);
  return c && { ...c, is_graduation_project: Boolean(c.is_graduation_project), is_remedial: Boolean(c.is_remedial) };
}

router.get('/curriculum', (req, res) => {
  const plans = db.get().prepare(`
    SELECT p.*, COUNT(pc.course_id) AS course_count, COALESCE(SUM(c.credits), 0) AS catalog_credits
    FROM curriculum_plans p
    LEFT JOIN curriculum_plan_courses pc ON pc.curriculum_plan_id = p.id
    LEFT JOIN courses c ON c.id = pc.course_id
    GROUP BY p.id ORDER BY p.major, p.plan_year`).all();
  res.json({ plans });
});

router.post('/curriculum/import', (req, res) => {
  const majors = Array.isArray(req.body?.majors) ? req.body.majors.map(normalizeMajor).filter(Boolean) : MAJORS;
  const result = catalogService.importCatalog(csvFrom(req, 'catalog.csv'), { majors });
  audit(req.user, 'curriculum_imported', 'courses', { imported: result.imported, errors: result.errors.length });
  res.json(result);
});

router.get('/curriculum/courses', (req, res) => {
  const catalog = catalogService.loadCatalog();
  let list = [...catalog.keys()].map((code) => courseView(code, catalog));
  if (req.query.major) list = list.filter((c) => c.major === String(req.query.major).toUpperCase());
  res.json({ courses: list.sort((a, b) => (a.catalog_year ?? 9) - (b.catalog_year ?? 9) || a.code.localeCompare(b.code)) });
});

function validateCourse(body, partial) {
  const errors = [];
  const need = (k) => !partial || k in body;
  if (need('code') && !/^\d{6,12}$/.test(String(body.code ?? ''))) errors.push('code must be 6-12 digits');
  if (need('name_ar') && !body.name_ar) errors.push('name_ar is required');
  if (need('name_en') && !body.name_en) errors.push('name_en is required');
  if (need('major') && !['CS', 'SE', 'CYS', 'GEN'].includes(body.major)) errors.push('major must be CS, SE, CYS or GEN');
  if (need('credits') && !(Number.isInteger(body.credits) && body.credits >= 0 && body.credits <= 12)) errors.push('credits must be an integer 0-12');
  if (need('difficulty') && !(Number.isInteger(body.difficulty) && body.difficulty >= 1 && body.difficulty <= 5)) errors.push('difficulty must be an integer 1-5');
  if ('prerequisites' in body && !Array.isArray(body.prerequisites)) errors.push('prerequisites must be an array of course codes');
  if ('corequisites' in body && !Array.isArray(body.corequisites)) errors.push('corequisites must be an array of course codes');
  if (errors.length) throw unprocessable('Invalid course', errors);
}

const COURSE_FIELDS = ['code', 'name_ar', 'name_en', 'major', 'credits', 'difficulty', 'is_graduation_project', 'is_remedial', 'min_completed_credits', 'catalog_year', 'description'];

router.post('/curriculum/courses', (req, res) => {
  const body = req.body || {};
  validateCourse(body, false);
  const course = db.transaction((d) => {
    const info = d.prepare(`INSERT INTO courses (code, name_ar, name_en, major, credits, difficulty, is_graduation_project, is_remedial, min_completed_credits, catalog_year, description)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(String(body.code), body.name_ar, body.name_en, body.major, body.credits, body.difficulty, body.is_graduation_project ? 1 : 0,
        body.is_remedial ? 1 : 0, body.min_completed_credits || 0, body.catalog_year ?? null, body.description ?? null);
    catalogService.setRequisites(info.lastInsertRowid, body.prerequisites || [], body.corequisites || []);
    audit(req.user, 'course_created', `courses:${info.lastInsertRowid}`);
    return String(body.code);
  });
  res.status(201).json({ course: courseView(course, catalogService.loadCatalog()) });
});

const courseById = (id) => {
  const row = db.get().prepare('SELECT * FROM courses WHERE id = ?').get(id);
  if (!row) throw notFound('Course not found');
  return row;
};

router.get('/curriculum/courses/:id', (req, res) => {
  const row = courseById(intId(req.params.id));
  res.json({ course: courseView(row.code, catalogService.loadCatalog()) });
});

router.put('/curriculum/courses/:id', (req, res) => {
  const id = intId(req.params.id);
  const body = req.body || {};
  validateCourse(body, true);
  db.transaction((d) => {
    const existing = courseById(id);
    const fields = COURSE_FIELDS.filter((k) => k in body);
    if (fields.length) {
      const vals = fields.map((k) => (['is_graduation_project', 'is_remedial'].includes(k) ? (body[k] ? 1 : 0) : k === 'code' ? String(body[k]) : body[k]));
      d.prepare(`UPDATE courses SET ${fields.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...vals, id);
    }
    if ('prerequisites' in body || 'corequisites' in body) {
      const cat = catalogService.loadCatalog().get(body.code ? String(body.code) : existing.code);
      catalogService.setRequisites(id, body.prerequisites ?? cat.prerequisites, body.corequisites ?? cat.corequisites);
    }
    d.prepare("UPDATE curriculum_plans SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id IN (SELECT curriculum_plan_id FROM curriculum_plan_courses WHERE course_id = ?)").run(id);
    audit(req.user, 'course_updated', `courses:${id}`, { fields: Object.keys(body) });
  });
  res.json({ course: courseView(courseById(id).code, catalogService.loadCatalog()) });
});

router.delete('/curriculum/courses/:id', (req, res) => {
  const id = intId(req.params.id);
  db.transaction((d) => {
    courseById(id);
    d.prepare('DELETE FROM courses WHERE id = ?').run(id); // requisites, plan links and sections cascade
    audit(req.user, 'course_deleted', `courses:${id}`);
  });
  res.status(204).end();
});

router.post('/curriculum/plans', (req, res) => {
  const major = normalizeMajor(req.body?.major);
  const year = Number(req.body?.plan_year);
  const credits = req.body?.graduation_credits_required ?? 132;
  if (!major || !Number.isInteger(year)) throw unprocessable('major (CS/SE/CYS) and integer plan_year are required');
  const info = db.get().prepare('INSERT INTO curriculum_plans (major, plan_year, graduation_credits_required) VALUES (?, ?, ?)').run(major, year, credits);
  audit(req.user, 'curriculum_plan_created', `curriculum_plans:${info.lastInsertRowid}`);
  res.status(201).json({ plan: db.get().prepare('SELECT * FROM curriculum_plans WHERE id = ?').get(info.lastInsertRowid) });
});

const planById = (id) => {
  const p = db.get().prepare('SELECT * FROM curriculum_plans WHERE id = ?').get(id);
  if (!p) throw notFound('Curriculum plan not found');
  return p;
};

router.get('/curriculum/plans/:id', (req, res) => {
  const plan = planById(intId(req.params.id));
  const courses = db.get().prepare(`
    SELECT c.id, c.code, c.name_ar, c.name_en, c.major, c.credits, c.difficulty, c.is_graduation_project,
           pc.is_required, pc.recommended_year, pc.recommended_semester
    FROM curriculum_plan_courses pc JOIN courses c ON c.id = pc.course_id
    WHERE pc.curriculum_plan_id = ? ORDER BY pc.recommended_year, pc.recommended_semester, c.code`).all(plan.id);
  res.json({ plan, courses, total_credits: courses.reduce((s, c) => s + c.credits, 0) });
});

router.put('/curriculum/plans/:id', (req, res) => {
  const id = intId(req.params.id);
  planById(id);
  const credits = req.body?.graduation_credits_required;
  const year = req.body?.plan_year;
  if (credits !== undefined && !(Number.isInteger(credits) && credits > 0)) throw unprocessable('graduation_credits_required must be a positive integer');
  db.get().prepare(`UPDATE curriculum_plans SET graduation_credits_required = COALESCE(?, graduation_credits_required),
                    plan_year = COALESCE(?, plan_year), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`)
    .run(credits ?? null, year ?? null, id);
  audit(req.user, 'curriculum_plan_updated', `curriculum_plans:${id}`);
  res.json({ plan: planById(id) });
});

router.delete('/curriculum/plans/:id', (req, res) => {
  const id = intId(req.params.id);
  planById(id);
  db.get().prepare('DELETE FROM curriculum_plans WHERE id = ?').run(id);
  audit(req.user, 'curriculum_plan_deleted', `curriculum_plans:${id}`);
  res.status(204).end();
});

router.put('/curriculum/plans/:id/courses/:courseId', (req, res) => {
  const planId = intId(req.params.id);
  const courseId = intId(req.params.courseId);
  planById(planId);
  courseById(courseId);
  const { is_required: req_ = true, recommended_year: y = null, recommended_semester: s = null } = req.body || {};
  db.transaction((d) => {
    d.prepare(`INSERT INTO curriculum_plan_courses (curriculum_plan_id, course_id, is_required, recommended_year, recommended_semester)
               VALUES (?, ?, ?, ?, ?) ON CONFLICT (curriculum_plan_id, course_id) DO UPDATE SET
               is_required = excluded.is_required, recommended_year = excluded.recommended_year, recommended_semester = excluded.recommended_semester`)
      .run(planId, courseId, req_ ? 1 : 0, y, s);
    d.prepare("UPDATE curriculum_plans SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run(planId);
    audit(req.user, 'curriculum_plan_course_set', `curriculum_plans:${planId}`, { course_id: courseId });
  });
  res.json({ ok: true });
});

router.delete('/curriculum/plans/:id/courses/:courseId', (req, res) => {
  const planId = intId(req.params.id);
  const courseId = intId(req.params.courseId);
  const info = db.get().prepare('DELETE FROM curriculum_plan_courses WHERE curriculum_plan_id = ? AND course_id = ?').run(planId, courseId);
  if (!info.changes) throw notFound('Course is not in this plan');
  audit(req.user, 'curriculum_plan_course_removed', `curriculum_plans:${planId}`, { course_id: courseId });
  res.status(204).end();
});

// ---------------------------------------------------------------- schedule (offered sections)
const SECTION_SELECT = `SELECT o.*, c.code AS course_code, c.name_en, c.name_ar, c.credits FROM offered_courses o JOIN courses c ON c.id = o.course_id`;

router.get('/schedule', (req, res) => {
  const semester = req.query.semester || config.currentSemester;
  const params = [semester];
  let sql = `${SECTION_SELECT} WHERE o.semester = ?`;
  if (req.query.course_code) {
    sql += ' AND c.code = ?';
    params.push(String(req.query.course_code));
  }
  res.json({ semester, sections: db.get().prepare(`${sql} ORDER BY c.code, o.section_number`).all(...params) });
});

router.post('/schedule/import', (req, res) => {
  const result = catalogService.importSections(csvFrom(req, 'sections-2026-2.csv'));
  audit(req.user, 'schedule_imported', 'offered_courses', { imported: result.imported, errors: result.errors.length });
  res.json(result);
});

function sectionInput(body, existing) {
  const catalog = catalogService.loadCatalog();
  let courseCode = body.course_code;
  if (!courseCode && body.course_id) courseCode = db.get().prepare('SELECT code FROM courses WHERE id = ?').get(body.course_id)?.code;
  if (!courseCode && existing) courseCode = existing.course_code;
  const merged = { ...(existing || {}), ...body, course_code: courseCode };
  for (const k of ['start_time', 'end_time']) {
    if (merged[k] !== undefined && !isHHMM(merged[k])) throw unprocessable(`${k} must be exact HH:MM (e.g. 08:00)`);
  }
  const { errors, value } = catalogService.validateSectionInput(merged, catalog);
  if (errors.length) throw unprocessable('Invalid section', errors);
  if (value.enrolled_count > value.capacity) throw unprocessable('enrolled_count cannot exceed capacity');
  const clash = catalogService.findRoomClash(value, existing?.id ?? null);
  if (clash) throw conflict(`Room ${value.room} is already booked by section ${clash.id} (${clash.days} ${clash.start_time}-${clash.end_time})`);
  return value;
}

const sectionById = (id) => {
  const s = db.get().prepare(`${SECTION_SELECT} WHERE o.id = ?`).get(id);
  if (!s) throw notFound('Section not found');
  return s;
};

router.post('/schedule', (req, res) => {
  const v = sectionInput(req.body || {});
  const info = db.get().prepare(`INSERT INTO offered_courses (semester, course_id, section_number, days, start_time, end_time, room, instructor, capacity, enrolled_count)
                                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(v.semester, v.course_id, v.section_number, v.days, v.start_time, v.end_time, v.room, v.instructor, v.capacity, v.enrolled_count);
  audit(req.user, 'section_created', `offered_courses:${info.lastInsertRowid}`);
  res.status(201).json({ section: sectionById(info.lastInsertRowid) });
});

router.get('/schedule/:id', (req, res) => res.json({ section: sectionById(intId(req.params.id)) }));

router.put('/schedule/:id', (req, res) => {
  const id = intId(req.params.id);
  const v = sectionInput(req.body || {}, sectionById(id));
  db.get().prepare(`UPDATE offered_courses SET semester = ?, course_id = ?, section_number = ?, days = ?, start_time = ?, end_time = ?,
                    room = ?, instructor = ?, capacity = ?, enrolled_count = ? WHERE id = ?`)
    .run(v.semester, v.course_id, v.section_number, v.days, v.start_time, v.end_time, v.room, v.instructor, v.capacity, v.enrolled_count, id);
  audit(req.user, 'section_updated', `offered_courses:${id}`);
  res.json({ section: sectionById(id) });
});

router.delete('/schedule/:id', (req, res) => {
  const id = intId(req.params.id);
  sectionById(id);
  db.get().prepare('DELETE FROM offered_courses WHERE id = ?').run(id);
  audit(req.user, 'section_deleted', `offered_courses:${id}`);
  res.status(204).end();
});

// ---------------------------------------------------------------- audit
router.get('/audit-logs', (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 100, 500);
  const offset = Number(req.query.offset) || 0;
  const rows = req.query.action
    ? db.get().prepare('SELECT * FROM audit_logs WHERE action = ? ORDER BY id DESC LIMIT ? OFFSET ?').all(String(req.query.action), limit, offset)
    : db.get().prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ? OFFSET ?').all(limit, offset);
  res.json({ audit_logs: rows.map((r) => ({ ...r, details: db.parseJson(r.details) })), limit, offset });
});

module.exports = router;
