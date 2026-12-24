const db = require('../db');
const { parseCatalog } = require('../lib/catalog');
const { parseCsv } = require('../lib/csv');
const { isHHMM, normalizeDays, sectionsConflict } = require('../lib/time');
const { MAJORS } = require('../lib/platform');

/** Loads every course with its requisite codes, keyed by code. */
function loadCatalog() {
  const d = db.get();
  const courses = d.prepare('SELECT * FROM courses').all();
  const byId = new Map(courses.map((c) => [c.id, c]));
  const byCode = new Map();
  for (const c of courses) {
    byCode.set(c.code, { ...c, prerequisites: [], corequisites: [], unlocks: [] });
  }
  for (const r of d.prepare('SELECT course_id, prerequisite_course_id FROM course_prerequisites').all()) {
    const c = byCode.get(byId.get(r.course_id).code);
    const p = byId.get(r.prerequisite_course_id).code;
    c.prerequisites.push(p);
    byCode.get(p).unlocks.push(c.code);
  }
  for (const r of d.prepare('SELECT course_id, corequisite_course_id FROM course_corequisites').all()) {
    byCode.get(byId.get(r.course_id).code).corequisites.push(byId.get(r.corequisite_course_id).code);
  }
  return byCode;
}

function setRequisites(courseId, prereqCodes = [], coreqCodes = []) {
  const d = db.get();
  const idOf = d.prepare('SELECT id FROM courses WHERE code = ?');
  const resolve = (codes, kind) => codes.map((code) => {
    const row = idOf.get(String(code));
    if (!row) throw Object.assign(new Error(`Unknown ${kind} course ${code}`), { status: 422 });
    return row.id;
  });
  const pre = resolve(prereqCodes, 'prerequisite');
  const co = resolve(coreqCodes, 'corequisite');
  d.prepare('DELETE FROM course_prerequisites WHERE course_id = ?').run(courseId);
  d.prepare('DELETE FROM course_corequisites WHERE course_id = ?').run(courseId);
  const insPre = d.prepare('INSERT OR IGNORE INTO course_prerequisites (course_id, prerequisite_course_id) VALUES (?, ?)');
  const insCo = d.prepare('INSERT OR IGNORE INTO course_corequisites (course_id, corequisite_course_id) VALUES (?, ?)');
  pre.forEach((p) => insPre.run(courseId, p));
  co.forEach((c) => insCo.run(courseId, c));
}

/**
 * Upserts catalog.csv into courses + requisites and attaches every course to each major's
 * curriculum plan (catalog.csv is a shared core; it carries no per-major split).
 */
function importCatalog(csvText, { majors = MAJORS, planYear = 2026 } = {}) {
  const { courses, errors } = parseCatalog(csvText);
  return db.transaction((d) => {
    const upsert = d.prepare(`
      INSERT INTO courses (code, name_ar, name_en, major, credits, difficulty, is_graduation_project, is_remedial,
                           min_completed_credits, catalog_year, description)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (code) DO UPDATE SET
        name_ar = excluded.name_ar, name_en = excluded.name_en, major = excluded.major, credits = excluded.credits,
        difficulty = excluded.difficulty, is_graduation_project = excluded.is_graduation_project,
        is_remedial = excluded.is_remedial, min_completed_credits = excluded.min_completed_credits,
        catalog_year = excluded.catalog_year, description = excluded.description`);
    for (const c of courses) {
      upsert.run(c.code, c.name_ar, c.name_en, c.major, c.credits, c.difficulty, c.is_graduation_project,
        c.is_remedial, c.min_completed_credits, c.catalog_year, c.description);
    }
    const idOf = d.prepare('SELECT id FROM courses WHERE code = ?');
    for (const c of courses) setRequisites(idOf.get(c.code).id, c.prerequisites, c.corequisites);

    const planIds = majors.map((major) => {
      d.prepare(`INSERT INTO curriculum_plans (major, plan_year, graduation_credits_required) VALUES (?, ?, 132)
                 ON CONFLICT (major, plan_year) DO UPDATE SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`)
        .run(major, planYear);
      return d.prepare('SELECT id FROM curriculum_plans WHERE major = ? AND plan_year = ?').get(major, planYear).id;
    });
    const linkPlan = d.prepare(`
      INSERT INTO curriculum_plan_courses (curriculum_plan_id, course_id, is_required, recommended_year, recommended_semester)
      VALUES (?, ?, 1, ?, ?)
      ON CONFLICT (curriculum_plan_id, course_id) DO UPDATE SET
        recommended_year = excluded.recommended_year, recommended_semester = excluded.recommended_semester`);
    const yearOf = new Map(courses.map((c) => [c.code, c.catalog_year]));
    for (const c of courses) {
      // A prerequisite in the same catalog year pushes the course to that year's second semester.
      const sameYearPrereq = c.prerequisites.some((p) => yearOf.get(p) === c.catalog_year);
      const semester = sameYearPrereq ? 2 : 1;
      for (const planId of planIds) linkPlan.run(planId, idOf.get(c.code).id, c.catalog_year, semester);
    }
    return { imported: courses.length, errors, plans: planIds.length };
  });
}

function validateSectionInput(s, catalog) {
  const errors = [];
  if (!s.semester || !/^(\d{4}-[123]|\d{4}-S|S)$/.test(s.semester)) errors.push('semester must look like 2026-2 or S');
  const course = catalog.get(String(s.course_code));
  if (!course) errors.push(`unknown course_code ${s.course_code}`);
  const days = normalizeDays(s.days);
  if (!days) errors.push(`invalid days "${s.days}"`);
  if (!isHHMM(s.start_time)) errors.push(`start_time must be exact HH:MM (got "${s.start_time}")`);
  if (!isHHMM(s.end_time)) errors.push(`end_time must be exact HH:MM (got "${s.end_time}")`);
  if (isHHMM(s.start_time) && isHHMM(s.end_time) && s.start_time >= s.end_time) errors.push('start_time must be before end_time');
  const capacity = Number(s.capacity);
  const enrolled = Number(s.enrolled_count ?? 0);
  if (!Number.isInteger(capacity) || capacity < 0) errors.push('capacity must be a non-negative integer');
  if (!Number.isInteger(enrolled) || enrolled < 0) errors.push('enrolled_count must be a non-negative integer');
  if (!s.section_number) errors.push('section_number is required');
  return {
    errors,
    value: errors.length ? null : {
      semester: s.semester,
      course_id: course.id,
      section_number: String(s.section_number),
      days,
      start_time: s.start_time,
      end_time: s.end_time,
      room: s.room || null,
      instructor: s.instructor || null,
      capacity,
      enrolled_count: enrolled,
    },
  };
}

/** Same room double-booked at overlapping times in the same semester. */
function findRoomClash(section, excludeId = null) {
  if (!section.room) return null;
  const others = db.get()
    .prepare('SELECT * FROM offered_courses WHERE semester = ? AND room = ? AND id IS NOT ?')
    .all(section.semester, section.room, excludeId);
  return others.find((o) => sectionsConflict(o, section)) || null;
}

/** Imports a sections CSV. Valid rows are upserted atomically; invalid rows are reported with their row number. */
function importSections(csvText) {
  const catalog = loadCatalog();
  const rows = parseCsv(csvText);
  const rowErrors = [];
  const valid = [];
  for (const r of rows) {
    const { errors, value } = validateSectionInput(r, catalog);
    if (errors.length) rowErrors.push({ row: r._row, errors });
    else valid.push(value);
  }
  return db.transaction((d) => {
    const upsert = d.prepare(`
      INSERT INTO offered_courses (semester, course_id, section_number, days, start_time, end_time, room, instructor, capacity, enrolled_count)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (semester, course_id, section_number) DO UPDATE SET
        days = excluded.days, start_time = excluded.start_time, end_time = excluded.end_time, room = excluded.room,
        instructor = excluded.instructor, capacity = excluded.capacity, enrolled_count = excluded.enrolled_count`);
    let imported = 0;
    for (const v of valid) {
      upsert.run(v.semester, v.course_id, v.section_number, v.days, v.start_time, v.end_time, v.room, v.instructor, v.capacity, v.enrolled_count);
      imported += 1;
    }
    return { imported, errors: rowErrors };
  });
}

module.exports = { loadCatalog, setRequisites, importCatalog, importSections, validateSectionInput, findRoomClash };
