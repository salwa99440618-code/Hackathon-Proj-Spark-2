/**
 * Builds three alternative schedules (balanced / fastest progress / GPA-safe) from eligible
 * offered sections, then validates each one through the policy engine.
 */
const db = require('../db');
const { POINTS } = require('../lib/grades');
const { sectionsConflict, toMinutes } = require('../lib/time');
const { evaluateSchedule, creditCeiling, creditFloor, maxHardFor, isSummer, LIMITS, checkRequestedLoad } = require('./policyEngine');
const { cite } = require('./policySources');

const m = (en, ar) => ({ en, ar });

function loadSections(semester) {
  return db.get().prepare(`
    SELECT o.*, c.code AS course_code, c.name_en, c.name_ar, c.credits, c.difficulty, c.is_graduation_project
    FROM offered_courses o JOIN courses c ON c.id = o.course_id
    WHERE o.semester = ? ORDER BY c.code, o.section_number`).all(semester);
}

function loadSectionsByIds(ids) {
  if (!ids.length) return [];
  return db.get().prepare(`
    SELECT o.*, c.code AS course_code, c.name_en, c.name_ar, c.credits, c.difficulty, c.is_graduation_project
    FROM offered_courses o JOIN courses c ON c.id = o.course_id
    WHERE o.id IN (${ids.map(() => '?').join(',')})`).all(...ids);
}

function curriculumInfo(major) {
  const rows = db.get().prepare(`
    SELECT c.code, pc.is_required, pc.recommended_year, pc.recommended_semester
    FROM curriculum_plan_courses pc JOIN curriculum_plans p ON p.id = pc.curriculum_plan_id
    JOIN courses c ON c.id = pc.course_id
    WHERE p.major = ? AND p.plan_year = (SELECT MAX(plan_year) FROM curriculum_plans WHERE major = ?)`).all(major, major);
  return new Map(rows.map((r) => [r.code, r]));
}

/** Number of courses transitively unlocked by passing `code` — a critical-path weight. */
function unlockDepth(catalog, code, memo = new Map(), seen = new Set()) {
  if (memo.has(code)) return memo.get(code);
  if (seen.has(code)) return 0;
  seen.add(code);
  const direct = catalog.get(code)?.unlocks || [];
  const all = new Set(direct);
  for (const d of direct) {
    unlockDepth(catalog, d, memo, seen);
    for (const x of memo.get(`set:${d}`) || []) all.add(x);
  }
  memo.set(`set:${code}`, all);
  memo.set(code, all.size);
  return all.size;
}

function sectionAllowedByPrefs(s, prefs) {
  if (prefs.avoid_days?.length && s.days.split(',').some((d) => prefs.avoid_days.includes(d))) return false;
  if (prefs.earliest_start && toMinutes(s.start_time) < toMinutes(prefs.earliest_start)) return false;
  if (prefs.latest_end && toMinutes(s.end_time) > toMinutes(prefs.latest_end)) return false;
  return true;
}

/**
 * Eligible "bundles": a course plus any not-yet-passed corequisites (Art. 7) that must go with it.
 * Each bundle lists the candidate sections for each member.
 */
function buildBundles(ctx, sections, curriculum, prefs) {
  const { catalog } = ctx;
  const byCode = new Map();
  for (const s of sections) {
    if (s.enrolled_count >= s.capacity) continue; // Art. 10
    if (!sectionAllowedByPrefs(s, prefs)) continue;
    if (!byCode.has(s.course_code)) byCode.set(s.course_code, []);
    byCode.get(s.course_code).push(s);
  }
  const ineligible = [];
  const eligibleCourse = (code) => {
    const c = catalog.get(code);
    if (!c) return false;
    if (ctx.retakeBlocked.has(code)) return false; // Art. 12
    if (ctx.incomplete.has(code)) return false; // Art. 14 — complete, don't re-register
    if (c.prerequisites.some((p) => !ctx.passed.has(p))) return false; // Art. 6
    if (c.min_completed_credits && ctx.completedCredits < c.min_completed_credits) return false;
    return true;
  };
  const bundles = new Map();
  const memo = new Map();
  for (const code of new Set(sections.map((s) => s.course_code))) {
    if (!eligibleCourse(code)) continue;
    // Plain retakes of D/D+/C- are only proposed by the GPA-safe strategy.
    const isImprovementRetake = ctx.passed.has(code);
    const members = [code];
    for (let i = 0; i < members.length; i += 1) {
      for (const co of catalog.get(members[i]).corequisites) {
        if (!ctx.passed.has(co) && !members.includes(co)) members.push(co);
      }
    }
    if (!members.every((x) => eligibleCourse(x) && byCode.has(x))) {
      ineligible.push({ code, reason: members.every((x) => byCode.has(x)) ? 'corequisite_ineligible' : 'no_open_section' });
      continue;
    }
    const key = [...members].sort().join('+');
    if (bundles.has(key)) continue;
    const info = members.map((x) => catalog.get(x));
    const cur = curriculum.get(code);
    bundles.set(key, {
      key,
      codes: members,
      credits: info.reduce((s, c) => s + c.credits, 0),
      hardCount: info.filter((c) => c.difficulty >= LIMITS.hardDifficulty).length,
      maxDifficulty: Math.max(...info.map((c) => c.difficulty)),
      avgDifficulty: info.reduce((s, c) => s + c.difficulty * c.credits, 0) / Math.max(1, info.reduce((s, c) => s + c.credits, 0)),
      year: cur?.recommended_year ?? catalog.get(code).catalog_year ?? 4,
      semesterHint: cur?.recommended_semester ?? 1,
      required: cur ? Boolean(cur.is_required) : false,
      unlocks: members.reduce((s, x) => s + unlockDepth(catalog, x, memo), 0),
      failedRetake: members.some((x) => ctx.failed.has(x)),
      improvementRetake: isImprovementRetake,
      isGraduationProject: info.some((c) => c.is_graduation_project),
      sectionsByCode: new Map(members.map((x) => [x, byCode.get(x)])),
    });
  }
  return { bundles: [...bundles.values()], ineligible };
}

const STRATEGIES = [
  {
    id: 'balanced',
    title: m('Balanced plan', 'خطة متوازنة'),
    description: m('Follows the recommended study-plan order while spreading difficulty.', 'يتبع تسلسل الخطة الدراسية مع توزيع الصعوبة'),
    includeImprovementRetakes: false,
    score: (b) => (b.failedRetake ? 100 : 0) + (b.required ? 20 : 0) - b.year * 10 - b.semesterHint * 2 + b.unlocks * 1.5 - b.avgDifficulty * 2,
  },
  {
    id: 'fast_track',
    title: m('Fastest progress', 'أسرع تقدم نحو التخرج'),
    description: m('Prioritises courses that unlock the most future courses (critical path) and the graduation project.', 'يقدّم المواد التي تفتح أكبر عدد من المواد اللاحقة ومشروع التخرج'),
    includeImprovementRetakes: false,
    score: (b) => (b.failedRetake ? 60 : 0) + b.unlocks * 6 + (b.isGraduationProject ? 40 : 0) - b.year * 3 + b.credits,
    reverseSections: true,
  },
  {
    id: 'gpa_safe',
    title: m('GPA-safe plan', 'خطة حماية المعدل'),
    description: m('Lighter difficulty mix, retakes of low grades to lift the GPA (Art. 12: the latest grade counts).', 'مواد أخف صعوبة وإعادة المواد ذات التقدير المنخفض لرفع المعدل'),
    includeImprovementRetakes: true,
    score: (b, ctx) => (b.failedRetake ? 80 : 0) + (b.improvementRetake ? 30 + (2 - (POINTS[ctx.latestGrade.get(b.codes[0])] ?? 2)) * 20 : 0) - b.avgDifficulty * 12 - b.year * 2,
    targetCredits: (ceiling, floor) => Math.max(floor, Math.min(ceiling, 15)),
  },
];

const SEARCH_NODE_LIMIT = 20000;

/**
 * Greedy fill in priority order; if that falls short of maxCredits (e.g. below the Art. 3 minimum),
 * a bounded include/skip search over the same order looks for a fuller combination.
 */
function fill(ordered, { maxCredits, maxHard, reverseSections, exclude = new Set() }) {
  const pool = ordered.filter((b) => !exclude.has(b.key));
  const greedy = [];
  let credits = 0;
  let hard = 0;
  for (const b of pool) {
    if (b.codes.some((c) => greedy.some((s) => s.course_code === c))) continue;
    if (credits + b.credits > maxCredits || hard + b.hardCount > maxHard) continue;
    const combo = pickSections(b, greedy, reverseSections);
    if (!combo) continue;
    greedy.push(...combo);
    credits += b.credits;
    hard += b.hardCount;
  }
  if (credits >= maxCredits) return greedy;

  let best = { sections: greedy, credits };
  let nodes = 0;
  const suffix = pool.map((_, i) => pool.slice(i).reduce((s, b) => s + b.credits, 0));
  const dfs = (i, chosen, cr, hd) => {
    if (cr > best.credits) best = { sections: [...chosen], credits: cr };
    if (best.credits >= maxCredits || i >= pool.length || nodes++ > SEARCH_NODE_LIMIT) return;
    if (cr + suffix[i] <= best.credits) return;
    const b = pool[i];
    const overlaps = b.codes.some((c) => chosen.some((s) => s.course_code === c));
    if (!overlaps && cr + b.credits <= maxCredits && hd + b.hardCount <= maxHard) {
      const combo = pickSections(b, chosen, reverseSections);
      if (combo) dfs(i + 1, [...chosen, ...combo], cr + b.credits, hd + b.hardCount);
    }
    dfs(i + 1, chosen, cr, hd);
  };
  dfs(0, [], 0, 0);
  return best.sections;
}

function pickSections(bundle, chosen, reverse) {
  const lists = bundle.codes.map((c) => {
    const l = [...bundle.sectionsByCode.get(c)];
    return reverse ? l.reverse() : l;
  });
  const out = [];
  const dfs = (i) => {
    if (i === lists.length) return true;
    for (const s of lists[i]) {
      if ([...chosen, ...out].some((x) => sectionsConflict(x, s))) continue;
      out.push(s);
      if (dfs(i + 1)) return true;
      out.pop();
    }
    return false;
  };
  return dfs(0) ? out : null;
}

/** Heuristic GPA estimate: expected points shift from the current GPA by course difficulty. */
function estimateGpa(ctx, sections) {
  const base = ctx.gpa ?? 2.5;
  let termQp = 0;
  let termCredits = 0;
  let qp = ctx.qualityPoints;
  let gpaCredits = ctx.gpaCredits;
  for (const s of sections) {
    const expected = Math.min(4, Math.max(0.5, base + (3 - s.difficulty) * 0.35));
    termQp += expected * s.credits;
    termCredits += s.credits;
    const prev = ctx.latestGrade.get(s.course_code);
    if (prev in POINTS) {
      // Art. 12: the new grade replaces the old one in the cumulative GPA.
      qp -= POINTS[prev] * s.credits;
      gpaCredits -= s.credits;
    }
    qp += expected * s.credits;
    gpaCredits += s.credits;
  }
  const r2 = (x) => Math.round(x * 100) / 100;
  const projected = gpaCredits ? r2(qp / gpaCredits) : null;
  return {
    expected_term_gpa: termCredits ? r2(termQp / termCredits) : null,
    projected_cumulative_gpa: projected,
    current_gpa: ctx.gpa,
    estimated_gpa_impact: projected !== null && ctx.gpa !== null ? r2(projected - ctx.gpa) : null,
    method: 'heuristic: expected points = current GPA + (3 − difficulty) × 0.35, clamped to [0.5, 4.0]; Art. 12 retake replacement; Art. 15 weighting',
  };
}

function reasonsFor(ctx, bundle) {
  const r = [];
  if (bundle.failedRetake) r.push({ article: 12, text: m('Previously failed — required retake', 'مادة راسبة سابقاً — إعادتها مطلوبة') });
  if (bundle.improvementRetake) r.push({ article: 12, text: m(`Retake to improve ${ctx.latestGrade.get(bundle.codes[0])}; latest grade replaces the old one`, 'إعادة لتحسين التقدير') });
  if (bundle.unlocks) r.push({ text: m(`Unlocks ${bundle.unlocks} later course(s)`, `تفتح ${bundle.unlocks} مادة لاحقة`) });
  r.push({ text: m(`Study plan year ${bundle.year}, semester ${bundle.semesterHint}`, `السنة ${bundle.year} الفصل ${bundle.semesterHint} في الخطة`) });
  if (bundle.codes.length > 1) r.push({ article: 7, text: m(`Registered together as corequisites: ${bundle.codes.join(' + ')}`, `متطلبات متزامنة: ${bundle.codes.join(' + ')}`) });
  if (bundle.isGraduationProject) r.push({ article: 17, text: m('Graduation project is mandatory for graduation', 'مشروع التخرج إجباري للتخرج') });
  return r;
}

const publicSection = (s) => ({
  section_id: s.id,
  course_code: s.course_code,
  name_en: s.name_en,
  name_ar: s.name_ar,
  credits: s.credits,
  difficulty: s.difficulty,
  section_number: s.section_number,
  days: s.days,
  start_time: s.start_time,
  end_time: s.end_time,
  room: s.room,
  instructor: s.instructor,
  seats_left: s.capacity - s.enrolled_count,
});

function smartAlerts(ctx, semester, { sections, ineligible, schedules }) {
  const alerts = [];
  const a = (type, level, message, article) => alerts.push({ type, level, message, ...(article ? { source: cite(article) } : {}) });
  if (ctx.probation) a('ACADEMIC_PROBATION', 'critical', m(`GPA ${ctx.gpa} is below 2.0: load capped at 12 credits and at most one course with difficulty ≥ 4`, `معدلك ${ctx.gpa} أقل من 2.0: الحد الأقصى 12 ساعة ومادة صعبة واحدة`), 5);
  const ceiling = creditCeiling(ctx, semester);
  if (ceiling.overloadAllowed) a('OVERLOAD_ELIGIBLE', 'info', m('GPA ≥ 3.0: you may request up to 21 credits with academic advisor approval', 'يحق لك طلب حتى 21 ساعة بموافقة المرشد'), 4);
  for (const code of ctx.incomplete) a('INCOMPLETE_DEADLINE', 'warning', m(`${code} is Incomplete — finish it this main semester or it becomes F`, `أكمل ${code} هذا الفصل وإلا تتحول إلى F`), 14);
  const gp1 = [...ctx.catalog.values()].find((c) => c.is_graduation_project && c.min_completed_credits);
  if (gp1 && !ctx.passed.has(gp1.code)) {
    const gap = gp1.min_completed_credits - ctx.completedCredits;
    if (gap <= 0) a('GRADUATION_PROJECT_ELIGIBLE', 'info', m(`You meet the ${gp1.min_completed_credits}-credit requirement for ${gp1.name_en}`, `أنت مؤهل لتسجيل ${gp1.name_ar}`), 17);
    else if (gap <= 15) a('GRADUATION_PROJECT_SOON', 'info', m(`${gap} more credits until you can register ${gp1.name_en}`, `تبقى ${gap} ساعة لتسجيل ${gp1.name_ar}`), 17);
  }
  if (ctx.remainingCredits <= 18) a('NEAR_GRADUATION', 'info', m(`${ctx.remainingCredits} credits remain of ${ctx.graduationCredits}; graduation also needs cumulative GPA ≥ 2.0`, `تبقى ${ctx.remainingCredits} ساعة للتخرج ويشترط معدل 2.0`), 17);
  const retakeable = [...ctx.latestGrade.entries()].filter(([c, g]) => ctx.passed.has(c) && !ctx.retakeBlocked.has(c) && g !== 'P').map(([c]) => c);
  if (retakeable.length) a('RETAKE_OPPORTUNITY', 'info', m(`Courses below C you may retake to raise your GPA: ${retakeable.join(', ')}`, `مواد يمكن إعادتها لتحسين المعدل: ${retakeable.join('، ')}`), 12);
  const offeredCodes = new Set(sections.map((s) => s.course_code));
  const pendingFailed = [...ctx.failed].filter((c) => !offeredCodes.has(c));
  if (pendingFailed.length) a('FAILED_NOT_OFFERED', 'warning', m(`Failed course(s) not offered in ${semester}: ${pendingFailed.join(', ')}`, `مواد راسبة غير مطروحة هذا الفصل: ${pendingFailed.join('، ')}`), 8);
  const full = ineligible.filter((i) => i.reason === 'no_open_section').map((i) => i.code);
  if (full.length) a('NO_OPEN_SECTION', 'warning', m(`Eligible but no open section matching your preferences: ${full.join(', ')}`, `مواد مؤهل لها دون شعب متاحة: ${full.join('، ')}`), 10);
  const nearlyFull = new Set();
  for (const s of schedules.flatMap((x) => x.sections)) if (s.seats_left <= 3) nearlyFull.add(`${s.course_code}/${s.section_number}`);
  if (nearlyFull.size) a('SECTIONS_FILLING_UP', 'warning', m(`Only a few seats left in: ${[...nearlyFull].join(', ')} — confirm soon`, `مقاعد قليلة متبقية في: ${[...nearlyFull].join('، ')}`), 10);
  a('REGISTRATION_WINDOW', 'info', m('Suggestions are advisory; confirm your schedule yourself before add/drop closes (end of week 1)', 'الاقتراحات استشارية؛ ثبّت جدولك قبل نهاية فترة السحب والإضافة'), 16);
  return alerts;
}

/**
 * Main entry. opts: { semester, requestedCredits, preferences }.
 * Returns schedules (each validated), alerts, load violations and the policy sources applied.
 */
function generateSchedules(ctx, opts) {
  const semester = opts.semester;
  const prefs = opts.preferences || {};
  const sections = loadSections(semester);
  const curriculum = curriculumInfo(ctx.major);
  const { bundles, ineligible } = buildBundles(ctx, sections, curriculum, prefs);

  const ceiling = creditCeiling(ctx, semester);
  const floor = creditFloor(ctx, semester);
  const loadViolations = checkRequestedLoad(ctx, semester, opts.requestedCredits);
  let maxCredits = ceiling.max;
  let overloadRequested = false;
  if (opts.requestedCredits) {
    if (opts.requestedCredits > LIMITS.maxMain && ceiling.overloadAllowed && !isSummer(semester) && !loadViolations.length) {
      maxCredits = Math.min(opts.requestedCredits, LIMITS.maxWithApproval);
      overloadRequested = true;
    } else {
      maxCredits = Math.min(maxCredits, Math.max(opts.requestedCredits, floor));
    }
  }
  const maxHard = maxHardFor(ctx);

  const results = [];
  const seenKeys = new Set();
  for (const strat of STRATEGIES) {
    const pool = bundles.filter((b) => strat.includeImprovementRetakes || !b.improvementRetake);
    const ordered = [...pool].sort((x, y) => strat.score(y, ctx) - strat.score(x, ctx) || x.key.localeCompare(y.key));
    const target = strat.targetCredits && !overloadRequested ? strat.targetCredits(maxCredits, floor) : maxCredits;
    let picked = fill(ordered, { maxCredits: target, maxHard, reverseSections: strat.reverseSections });
    // Keep the three options distinct: drop the top course of a duplicate and refill.
    const exclude = new Set();
    for (let tries = 0; tries < 4; tries += 1) {
      const key = picked.map((s) => s.id).sort((a, b) => a - b).join(',');
      if (!seenKeys.has(key)) break;
      const firstBundle = ordered.find((b) => !exclude.has(b.key) && picked.some((s) => b.codes.includes(s.course_code)));
      if (!firstBundle) break;
      exclude.add(firstBundle.key);
      picked = fill(ordered, { maxCredits: target, maxHard, reverseSections: !strat.reverseSections, exclude });
    }
    seenKeys.add(picked.map((s) => s.id).sort((a, b) => a - b).join(','));

    const check = evaluateSchedule(ctx, picked, { semester, helperApproved: false });
    const byBundle = bundles.filter((b) => b.codes.every((c) => picked.some((s) => s.course_code === c)));
    results.push({
      schedule_id: `S${results.length + 1}`,
      strategy: strat.id,
      title: strat.title,
      description: strat.description,
      section_ids: picked.map((s) => s.id),
      sections: picked.map(publicSection),
      total_credits: check.total_credits,
      hard_courses: check.hard_courses,
      requires_helper_approval: check.requires_helper_approval,
      policy_status: check.violations.every((v) => v.rule === 'HELPER_APPROVAL_REQUIRED') ? (check.requires_helper_approval ? 'needs_helper_approval' : 'compliant') : 'non_compliant',
      policy_violations: check.violations,
      policy_warnings: check.warnings,
      gpa_estimate: estimateGpa(ctx, picked),
      reasoning: byBundle.map((b) => ({ courses: b.codes, reasons: reasonsFor(ctx, b) })),
      sources: [...new Set([3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 15, ...check.violations.map((v) => v.article)])].sort((a, b) => a - b).map(cite),
    });
  }

  return {
    semester,
    limits: { min_credits: floor, max_credits: ceiling.max, overload_allowed: ceiling.overloadAllowed, overload_requested: overloadRequested, max_hard_courses: maxHard },
    load_violations: loadViolations,
    schedules: results,
    smart_alerts: smartAlerts(ctx, semester, { sections, ineligible, schedules: results }),
    disclaimer: { ...m('Suggestions are not a registration; a schedule is final only after you confirm it yourself.', 'لا تُعدّ الاقتراحات تسجيلاً نهائياً، ولا يُعتمد الجدول إلا بعد أن تثبّته بنفسك.'), source: cite(19) },
  };
}

module.exports = { generateSchedules, loadSections, loadSectionsByIds, publicSection, estimateGpa };
