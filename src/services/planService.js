const db = require('../db');
const { parseCsv } = require('../lib/csv');
const { normalizeGrade, isValidGrade, isPassing, summarizeTranscript } = require('../lib/grades');
const { normalizeMajor } = require('../lib/platform');
const { loadCatalog } = require('./catalogService');
const { cite } = require('./policySources');

const SEMESTER_RE = /^\d{4}-(1|2|S)$/;

/**
 * Accepts { courses: [...] } JSON or { csv: "code,grade,semester,credits" } and returns raw entries.
 * Never throws on bad content — ingest is non-blocking; problems surface as file_errors.
 */
function extractEntries(body) {
  if (typeof body.csv === 'string') {
    return { format: 'csv', entries: parseCsv(body.csv).map((r) => ({ row: r._row, code: r.code, grade: r.grade, credits: r.credits, semester: r.semester })) };
  }
  const list = Array.isArray(body.courses) ? body.courses : Array.isArray(body.entries) ? body.entries : [];
  return { format: 'json', entries: list.map((c, i) => ({ row: i + 1, ...(c && typeof c === 'object' ? c : { code: c }) })) };
}

function normalizeEntry(raw, entryId) {
  const creditsNum = raw.credits === undefined || raw.credits === null || raw.credits === '' ? null : Number(raw.credits);
  return {
    entry_id: entryId,
    row: raw.row ?? null,
    code: raw.code === undefined || raw.code === null ? '' : String(raw.code).trim(),
    grade: normalizeGrade(raw.grade),
    credits: Number.isFinite(creditsNum) ? creditsNum : raw.credits ?? null,
    semester: raw.semester ? String(raw.semester).trim() : null,
  };
}

const msg = (en, ar) => ({ en, ar });

/**
 * Validates entries against the catalog. Blocking file_errors keep the plan in `needs_review`;
 * non-blocking ones are informational (e.g. credits differing from the catalog — catalog wins).
 */
function validateEntries(entries, catalog, header = {}) {
  const errors = [];
  let n = 0;
  const add = (e) => errors.push({ id: `FE${++n}`, ...e });
  const seen = new Map();
  for (const e of entries) {
    const course = catalog.get(e.code);
    if (!e.code) {
      add({ entry_id: e.entry_id, row: e.row, field: 'code', blocking: true, message: msg('Missing course code', 'رمز المادة مفقود') });
    } else if (!course) {
      add({ entry_id: e.entry_id, row: e.row, field: 'code', code: e.code, blocking: true, message: msg(`Course ${e.code} is not in catalog.csv`, `المادة ${e.code} غير موجودة في الخطة`) });
    }
    if (!isValidGrade(e.grade)) {
      add({ entry_id: e.entry_id, row: e.row, field: 'grade', code: e.code, blocking: true, message: msg(`Invalid grade "${e.grade}" (Article 15 scale, or W/I/P)`, `تقدير غير صالح "${e.grade}"`), source: cite(15) });
    }
    if (e.semester && !SEMESTER_RE.test(e.semester)) {
      add({ entry_id: e.entry_id, row: e.row, field: 'semester', code: e.code, blocking: true, message: msg(`Semester "${e.semester}" must look like 2025-1, 2025-2 or 2025-S`, `صيغة الفصل غير صحيحة "${e.semester}"`), source: cite(2) });
    }
    if (course && e.credits !== null && e.credits !== undefined && Number(e.credits) !== course.credits) {
      add({ entry_id: e.entry_id, row: e.row, field: 'credits', code: e.code, blocking: false, message: msg(`File lists ${e.credits} credits for ${e.code}; catalog says ${course.credits}. Catalog value is used.`, `عدد الساعات في الملف لا يطابق الخطة`) });
    }
    if (e.code) {
      const key = `${e.code}|${e.semester || ''}`;
      if (seen.has(key)) {
        add({ entry_id: e.entry_id, row: e.row, field: 'semester', code: e.code, blocking: true, message: msg(`Duplicate attempt of ${e.code}${e.semester ? ` in ${e.semester}` : ' without a semester'} — add the semester or remove one`, `تكرار المادة ${e.code} دون تمييز الفصل`), source: cite(12) });
      }
      seen.set(key, true);
    }
  }
  if (header.stated_gpa !== undefined && header.stated_gpa !== null) {
    const g = Number(header.stated_gpa);
    if (!Number.isFinite(g) || g < 0 || g > 4) add({ field: 'stated_gpa', blocking: true, message: msg('stated_gpa must be between 0 and 4', 'المعدل يجب أن يكون بين 0 و 4') });
  }
  if (header.major_raw && !header.major) {
    add({ field: 'major', blocking: true, message: msg(`Unknown major "${header.major_raw}" (CS, SE, CYS)`, 'تخصص غير معروف') });
  }
  return errors;
}

/** Entries usable for GPA: valid code+grade, catalog credits. */
const usableEntries = (entries, catalog) => entries
  .filter((e) => catalog.has(e.code) && isValidGrade(e.grade))
  .map((e) => ({ ...e, credits: catalog.get(e.code).credits }));

/** Cross-validation between what the uploaded file claims and what the data actually shows. */
function crossValidate({ entries, catalog, summary, accountMajor, planMajor, statedGpa, statedCredits, planCourseCodes }) {
  const alerts = [];
  const add = (a) => alerts.push(a);
  if (planMajor && accountMajor && planMajor !== accountMajor) {
    add({ type: 'MAJOR_MISMATCH', severity: 'warning', message: msg(`Uploaded plan is for ${planMajor} but the account is registered in ${accountMajor}`, `الخطة المرفوعة لتخصص ${planMajor} بينما حساب الطالب في ${accountMajor}`) });
  }
  if (statedGpa !== null && statedGpa !== undefined && summary.gpa !== null && Math.abs(Number(statedGpa) - summary.gpa) > 0.01) {
    add({ type: 'GPA_MISMATCH', severity: 'warning', stated: Number(statedGpa), computed: summary.gpa, message: msg(`Stated GPA ${statedGpa} differs from computed GPA ${summary.gpa}`, `المعدل المذكور ${statedGpa} لا يطابق المعدل المحسوب ${summary.gpa}`), source: cite(15) });
  }
  if (statedCredits !== null && statedCredits !== undefined && Number(statedCredits) !== summary.earnedCredits) {
    add({ type: 'CREDITS_MISMATCH', severity: 'warning', stated: Number(statedCredits), computed: summary.earnedCredits, message: msg(`Stated completed credits ${statedCredits} differ from computed ${summary.earnedCredits}`, `الساعات المنجزة المذكورة لا تطابق المحسوبة`), source: cite(12) });
  }
  // Passed a course whose prerequisite was never passed (or only passed later).
  const passSemester = new Map();
  for (const e of entries) {
    if (isPassing(e.grade) && (!passSemester.has(e.code) || String(e.semester || '') < String(passSemester.get(e.code) || ''))) {
      passSemester.set(e.code, e.semester || '');
    }
  }
  for (const c of summary.completed) {
    const course = catalog.get(c.code);
    for (const p of course?.prerequisites || []) {
      if (!passSemester.has(p)) {
        add({ type: 'PREREQUISITE_HISTORY', severity: 'warning', code: c.code, prerequisite: p, message: msg(`${c.code} is recorded as passed but its prerequisite ${p} was never passed`, `المادة ${c.code} مسجلة كناجحة دون النجاح في متطلبها ${p}`), source: cite(6) });
      } else if (c.semester && passSemester.get(p) && passSemester.get(p) > c.semester) {
        add({ type: 'PREREQUISITE_ORDER', severity: 'warning', code: c.code, prerequisite: p, message: msg(`${c.code} was passed before its prerequisite ${p}`, `تم اجتياز ${c.code} قبل متطلبها ${p}`), source: cite(6) });
      }
    }
  }
  if (planCourseCodes) {
    const outside = summary.latest.filter((e) => !planCourseCodes.has(e.code)).map((e) => e.code);
    if (outside.length) add({ type: 'OUTSIDE_CURRICULUM', severity: 'info', codes: outside, message: msg(`Courses not in the ${accountMajor} curriculum: ${outside.join(', ')}`, `مواد خارج خطة التخصص: ${outside.join(', ')}`) });
  }
  for (const i of summary.incomplete) {
    add({ type: 'INCOMPLETE_PENDING', severity: 'warning', code: i.code, message: msg(`${i.code} is Incomplete (I) — it becomes F if not completed next main semester`, `المادة ${i.code} غير مكتملة وتتحول إلى F إن لم تُستكمل في الفصل التالي`), source: cite(14) });
  }
  return alerts;
}

function planCourseCodesFor(major) {
  const rows = db.get().prepare(`
    SELECT c.code FROM curriculum_plan_courses pc
    JOIN curriculum_plans p ON p.id = pc.curriculum_plan_id
    JOIN courses c ON c.id = pc.course_id
    WHERE p.major = ? AND p.plan_year = (SELECT MAX(plan_year) FROM curriculum_plans WHERE major = ?)`).all(major, major);
  return rows.length ? new Set(rows.map((r) => r.code)) : null;
}

/** Full (re)validation of a plan's entries; returns the derived columns for student_plans. */
function evaluatePlan({ entries, accountMajor, declaredMajor = null, statedGpa, statedCredits }) {
  const majorRaw = declaredMajor;
  const planMajor = declaredMajor ? normalizeMajor(declaredMajor) : accountMajor;
  const catalog = loadCatalog();
  const fileErrors = validateEntries(entries, catalog, { stated_gpa: statedGpa, major: planMajor, major_raw: majorRaw });
  const usable = usableEntries(entries, catalog);
  const summary = summarizeTranscript(usable);
  const mismatchAlerts = crossValidate({
    entries: usable, catalog, summary, accountMajor, planMajor, statedGpa, statedCredits,
    planCourseCodes: planCourseCodesFor(accountMajor),
  });
  const blocking = fileErrors.filter((e) => e.blocking);
  return {
    validation_status: blocking.length ? 'needs_review' : 'valid',
    file_errors: fileErrors,
    mismatch_alerts: mismatchAlerts,
    completed_courses: summary.completed,
    failed_courses: summary.failed,
    current_gpa: summary.gpa,
    completed_credits: summary.earnedCredits,
    probation_flag: summary.gpa !== null && summary.gpa < 2.0 ? 1 : 0,
  };
}

function ingest(user, body) {
  const { format, entries: raw } = extractEntries(body || {});
  const entries = raw.map((r, i) => normalizeEntry(r, `e${i + 1}`));
  const majorRaw = body?.major ?? null;
  const statedGpa = body?.stated_gpa ?? null;
  const statedCredits = body?.stated_completed_credits ?? null;
  const derived = evaluatePlan({ entries, accountMajor: user.major, declaredMajor: majorRaw, statedGpa, statedCredits });
  // The account major is authoritative; a different major in the file only raises MAJOR_MISMATCH.
  return { format, entries, planMajor: user.major, declaredMajor: majorRaw === null ? null : String(majorRaw), statedGpa, statedCredits, derived };
}

function activePlan(studentId) {
  const row = db.get()
    .prepare('SELECT * FROM student_plans WHERE student_id = ? AND deletion_requested_at IS NULL ORDER BY id DESC LIMIT 1')
    .get(studentId);
  return row ? hydratePlan(row) : null;
}

function hydratePlan(row) {
  const j = (v, f) => db.parseJson(v, f);
  return {
    ...row,
    entries: j(row.entries, []),
    file_errors: j(row.file_errors, []),
    mismatch_alerts: j(row.mismatch_alerts, []),
    completed_courses: j(row.completed_courses, []),
    failed_courses: j(row.failed_courses, []),
    probation_flag: Boolean(row.probation_flag),
  };
}

function savePlanDerived(planId, derived, extra = {}) {
  const sets = {
    validation_status: derived.validation_status,
    file_errors: JSON.stringify(derived.file_errors),
    mismatch_alerts: JSON.stringify(derived.mismatch_alerts),
    completed_courses: JSON.stringify(derived.completed_courses),
    failed_courses: JSON.stringify(derived.failed_courses),
    current_gpa: derived.current_gpa,
    completed_credits: derived.completed_credits,
    probation_flag: derived.probation_flag,
    ...extra,
  };
  const keys = Object.keys(sets);
  db.get().prepare(`UPDATE student_plans SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`)
    .run(...keys.map((k) => sets[k]), planId);
}

/**
 * Applies manual corrections. ops: [{ op: 'update', entry_id, code?, grade?, credits?, semester? },
 * { op: 'add', code, grade, credits?, semester? }, { op: 'delete', entry_id }]. Caller wraps in a transaction.
 */
function applyEntryOps(entries, ops) {
  const next = entries.map((e) => ({ ...e }));
  let maxId = next.reduce((m, e) => Math.max(m, Number(String(e.entry_id).slice(1)) || 0), 0);
  const problems = [];
  ops.forEach((op, i) => {
    const kind = op?.op;
    if (kind === 'add') {
      maxId += 1;
      next.push(normalizeEntry({ ...op, row: null }, `e${maxId}`));
      return;
    }
    const idx = next.findIndex((e) => e.entry_id === op?.entry_id);
    if (idx === -1) {
      problems.push({ index: i, message: `entry_id ${op?.entry_id} not found` });
      return;
    }
    if (kind === 'delete') {
      next.splice(idx, 1);
    } else if (kind === 'update') {
      const merged = { ...next[idx] };
      for (const k of ['code', 'grade', 'credits', 'semester']) if (k in op) merged[k] = op[k];
      next[idx] = { ...normalizeEntry(merged, merged.entry_id), row: next[idx].row };
    } else {
      problems.push({ index: i, message: `unknown op "${kind}" (use add, update, delete)` });
    }
  });
  return { entries: next, problems };
}

module.exports = { ingest, evaluatePlan, activePlan, hydratePlan, savePlanDerived, applyEntryOps, planCourseCodesFor };
