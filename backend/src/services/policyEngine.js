/**
 * Policy engine for registration-guide.md (2026 edition, effective 2026-2).
 * Every rule result carries the article it enforces and a citation pulled from policy_documents.
 */
const db = require('../db');
const { summarizeTranscript, isPassing, blocksRetake, isValidGrade } = require('../lib/grades');
const { sectionsConflict } = require('../lib/time');
const { cite } = require('./policySources');

const LIMITS = {
  minMain: 12, // Art. 3
  maxMain: 18, // Art. 4
  maxWithApproval: 21, // Art. 4
  overloadMinGpa: 3.0, // Art. 4
  maxSummer: 9, // Art. 4
  maxProbation: 12, // Art. 5
  probationGpa: 2.0, // Art. 5
  hardDifficulty: 4, // Art. 11
  maxHard: 2, // Art. 11
  maxHardProbation: 1, // Art. 11
  helperApprovalAbove: 18, // Art. 18
};

const isSummer = (semester) => /(^|-)S$/i.test(String(semester));

function graduationCreditsFor(major) {
  const row = db.get()
    .prepare('SELECT graduation_credits_required FROM curriculum_plans WHERE major = ? ORDER BY plan_year DESC LIMIT 1')
    .get(major);
  return row ? row.graduation_credits_required : 132;
}

/** Academic context derived only from the anonymized plan (no PII enters the engine). */
function buildContext(plan, catalog) {
  const usable = (plan.entries || [])
    .filter((e) => catalog.has(e.code) && isValidGrade(e.grade))
    .map((e) => ({ ...e, credits: catalog.get(e.code).credits }));
  const s = summarizeTranscript(usable);
  const latestGrade = new Map(s.latest.map((e) => [e.code, e.grade]));
  const passed = new Set(s.latest.filter((e) => isPassing(e.grade)).map((e) => e.code));
  const retakeBlocked = new Set(s.latest.filter((e) => blocksRetake(e.grade)).map((e) => e.code));
  const graduationCredits = graduationCreditsFor(plan.major);
  return {
    anonymized_id: plan.anonymized_id,
    major: plan.major,
    catalog,
    latestGrade,
    passed,
    retakeBlocked,
    incomplete: new Set(s.incomplete.map((e) => e.code)),
    failed: new Set(s.failed.map((e) => e.code)),
    gpa: s.gpa,
    gpaCredits: s.gpaCredits,
    qualityPoints: s.qualityPoints,
    completedCredits: s.earnedCredits,
    probation: s.gpa !== null && s.gpa < LIMITS.probationGpa,
    graduationCredits,
    remainingCredits: Math.max(0, graduationCredits - s.earnedCredits),
  };
}

const m = (en, ar) => ({ en, ar });

/** Allowed credit ceiling for this student/semester, before any helper approval. */
function creditCeiling(ctx, semester) {
  if (isSummer(semester)) return { max: LIMITS.maxSummer, overloadAllowed: false, article: 4 };
  if (ctx.probation) return { max: LIMITS.maxProbation, overloadAllowed: false, article: 5 };
  const overloadAllowed = ctx.gpa !== null && ctx.gpa >= LIMITS.overloadMinGpa;
  return { max: LIMITS.maxMain, overloadAllowed, overloadMax: overloadAllowed ? LIMITS.maxWithApproval : LIMITS.maxMain, article: 4 };
}

/** Article 3: main semester minimum, relaxed when fewer credits remain to graduate. */
function creditFloor(ctx, semester) {
  if (isSummer(semester)) return 0;
  return Math.min(LIMITS.minMain, ctx.remainingCredits);
}

const maxHardFor = (ctx) => (ctx.probation ? LIMITS.maxHardProbation : LIMITS.maxHard);

/**
 * Validates a concrete set of sections.
 * sections: offered_courses rows joined with course fields (course_code, credits, difficulty, ...).
 * opts: { semester, helperApproved, heldSectionIds } — heldSectionIds are seats the student already holds.
 */
function evaluateSchedule(ctx, sections, opts = {}) {
  const semester = opts.semester;
  const held = opts.heldSectionIds || new Set();
  const violations = [];
  const warnings = [];
  const v = (article, rule, message, extra = {}) => violations.push({ rule, article, severity: 'blocking', message, ...extra, source: cite(article) });
  const w = (article, rule, message, extra = {}) => warnings.push({ rule, article, severity: 'warning', message, ...extra, source: cite(article) });

  const codes = sections.map((s) => s.course_code);
  const codeSet = new Set(codes);
  const total = sections.reduce((sum, s) => sum + s.credits, 0);

  // Art. 8 — must be offered this semester.
  for (const s of sections) {
    if (semester && s.semester !== semester) {
      v(8, 'NOT_OFFERED', m(`${s.course_code} section ${s.section_number} belongs to ${s.semester}, not ${semester}`, `الشعبة ${s.section_number} للمادة ${s.course_code} ليست مطروحة في الفصل ${semester}`), { course_code: s.course_code, section_id: s.id });
    }
  }
  // Art. 10 — one section per course, no full sections.
  const dupes = codes.filter((c, i) => codes.indexOf(c) !== i);
  for (const c of new Set(dupes)) {
    v(10, 'DUPLICATE_COURSE', m(`More than one section of ${c} selected`, `لا يجوز التسجيل في أكثر من شعبة للمادة ${c}`), { course_code: c });
  }
  for (const s of sections) {
    if (!held.has(s.id) && s.enrolled_count >= s.capacity) {
      v(10, 'SECTION_FULL', m(`${s.course_code} section ${s.section_number} is full (${s.enrolled_count}/${s.capacity})`, `الشعبة ${s.section_number} للمادة ${s.course_code} مكتملة`), { course_code: s.course_code, section_id: s.id });
    }
  }
  // Art. 9 — minute-level conflicts: startA < endB && startB < endA on a shared day.
  for (let i = 0; i < sections.length; i += 1) {
    for (let j = i + 1; j < sections.length; j += 1) {
      const a = sections[i];
      const b = sections[j];
      if (sectionsConflict(a, b)) {
        v(9, 'TIME_CONFLICT', m(`${a.course_code} (${a.days} ${a.start_time}-${a.end_time}) overlaps ${b.course_code} (${b.days} ${b.start_time}-${b.end_time})`, `تعارض بين ${a.course_code} و ${b.course_code}`), { section_ids: [a.id, b.id] });
      }
    }
  }
  for (const s of sections) {
    const course = ctx.catalog.get(s.course_code);
    // Art. 6 — prerequisites passed with D or higher.
    const missing = (course?.prerequisites || []).filter((p) => !ctx.passed.has(p));
    if (missing.length) {
      v(6, 'PREREQUISITE_NOT_MET', m(`${s.course_code} requires ${missing.join(', ')} (passed with D or higher)`, `المادة ${s.course_code} تتطلب النجاح في ${missing.join('، ')}`), { course_code: s.course_code, missing });
    }
    if (course?.min_completed_credits && ctx.completedCredits < course.min_completed_credits) {
      v(6, 'CREDIT_HOURS_NOT_MET', m(`${s.course_code} requires ${course.min_completed_credits} completed credits (you have ${ctx.completedCredits})`, `المادة ${s.course_code} تشترط إنهاء ${course.min_completed_credits} ساعة معتمدة`), { course_code: s.course_code });
    }
    // Art. 7 — corequisites registered together unless already passed.
    const coMissing = (course?.corequisites || []).filter((c) => !ctx.passed.has(c) && !codeSet.has(c));
    if (coMissing.length) {
      v(7, 'COREQUISITE_MISSING', m(`${s.course_code} must be registered with ${coMissing.join(', ')}`, `يجب تسجيل ${coMissing.join('، ')} مع ${s.course_code} في الفصل نفسه`), { course_code: s.course_code, missing: coMissing });
    }
    // Art. 12 — no retake of C or higher; retakes below C allowed.
    if (ctx.retakeBlocked.has(s.course_code)) {
      v(12, 'RETAKE_NOT_ALLOWED', m(`${s.course_code} was already passed with ${ctx.latestGrade.get(s.course_code)} (C or higher)`, `لا يجوز إعادة ${s.course_code} بعد النجاح فيها بتقدير C أو أعلى`), { course_code: s.course_code });
    } else if (ctx.latestGrade.has(s.course_code) && ctx.passed.has(s.course_code)) {
      w(12, 'RETAKE_FOR_IMPROVEMENT', m(`Retaking ${s.course_code} (current ${ctx.latestGrade.get(s.course_code)}); the latest grade replaces the old one`, `إعادة ${s.course_code} لتحسين التقدير؛ تُحتسب العلامة الأخيرة`), { course_code: s.course_code });
    }
    if (ctx.incomplete.has(s.course_code)) {
      w(14, 'INCOMPLETE_COURSE', m(`${s.course_code} is Incomplete (I); complete its requirements rather than re-registering`, `المادة ${s.course_code} غير مكتملة`), { course_code: s.course_code });
    }
  }
  // Art. 11 — difficulty distribution.
  const hard = sections.filter((s) => s.difficulty >= LIMITS.hardDifficulty).map((s) => s.course_code);
  const maxHard = maxHardFor(ctx);
  if (hard.length > maxHard) {
    v(11, 'TOO_MANY_HARD_COURSES', m(`${hard.length} courses with difficulty ≥ 4 (${hard.join(', ')}); limit is ${maxHard}${ctx.probation ? ' while on probation' : ''}`, `عدد المواد الصعبة ${hard.length} والحد المسموح ${maxHard}`), { courses: hard });
  }
  // Art. 3 / 4 / 5 / 18 — load.
  const ceiling = creditCeiling(ctx, semester);
  let requiresHelperApproval = false;
  if (isSummer(semester)) {
    if (total > LIMITS.maxSummer) v(4, 'SUMMER_MAX_EXCEEDED', m(`${total} credits exceeds the summer maximum of 9`, `الحد الأعلى للفصل الصيفي 9 ساعات`));
  } else if (ctx.probation) {
    if (total > LIMITS.maxProbation) v(5, 'PROBATION_MAX_EXCEEDED', m(`GPA ${ctx.gpa} is below 2.0 — maximum load is 12 credits (requested ${total}); overload cannot be requested`, `الطالب تحت الإنذار: الحد الأقصى 12 ساعة`));
  } else if (total > LIMITS.maxWithApproval) {
    v(4, 'ABSOLUTE_MAX_EXCEEDED', m(`${total} credits exceeds the absolute maximum of 21`, `لا يجوز بأي حال تجاوز 21 ساعة`));
  } else if (total > LIMITS.maxMain) {
    if (!ceiling.overloadAllowed) {
      v(4, 'OVERLOAD_GPA_TOO_LOW', m(`Overload above 18 credits requires GPA ≥ 3.0 (current ${ctx.gpa ?? 'n/a'})`, `تجاوز 18 ساعة يتطلب معدلاً لا يقل عن 3.0`));
    } else {
      requiresHelperApproval = true;
      if (!opts.helperApproved) {
        v(18, 'HELPER_APPROVAL_REQUIRED', m(`${total} credits exceeds 18 — academic advisor (helper) approval is required before confirming`, `تجاوز 18 ساعة يتطلب موافقة المرشد الأكاديمي`));
      }
    }
  }
  const floor = creditFloor(ctx, semester);
  if (total < floor) {
    v(3, 'BELOW_MINIMUM_LOAD', m(`${total} credits is below the minimum of ${floor} for a main semester`, `العبء الدراسي أقل من الحد الأدنى ${floor} ساعة`));
  } else if (!isSummer(semester) && total < LIMITS.minMain) {
    w(3, 'GRADUATING_REDUCED_LOAD', m(`Below 12 credits is allowed because only ${ctx.remainingCredits} credits remain to graduate`, `يُسمح بأقل من 12 ساعة لأنها الساعات المتبقية للتخرج`));
  }

  return {
    total_credits: total,
    hard_courses: hard,
    requires_helper_approval: requiresHelperApproval,
    is_valid: violations.length === 0,
    violations,
    warnings,
  };
}

/** Checks a requested credit load (before any schedule exists) — e.g. "I want 20 credits". */
function checkRequestedLoad(ctx, semester, requested) {
  if (!requested) return [];
  const fake = [{ id: -1, semester, course_code: '__LOAD__', credits: requested, difficulty: 1, days: '', start_time: '00:00', end_time: '00:01', enrolled_count: 0, capacity: 1 }];
  const r = evaluateSchedule({ ...ctx, catalog: new Map(), retakeBlocked: new Set(), latestGrade: new Map(), incomplete: new Set() }, fake, { semester, helperApproved: true });
  return r.violations.filter((x) => [3, 4, 5].includes(x.article));
}

module.exports = { LIMITS, isSummer, buildContext, evaluateSchedule, creditCeiling, creditFloor, maxHardFor, checkRequestedLoad };
