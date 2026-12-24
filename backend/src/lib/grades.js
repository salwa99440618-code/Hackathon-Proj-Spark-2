// Article 15 grade scale.
const POINTS = {
  'A': 4.0, 'A-': 3.7, 'B+': 3.3, 'B': 3.0, 'B-': 2.7, 'C+': 2.3,
  'C': 2.0, 'C-': 1.7, 'D+': 1.3, 'D': 1.0, 'F': 0,
};
// Marks that never enter the GPA (Article 15); P = pass / placement-exam exemption.
const NON_GPA_MARKS = new Set(['W', 'I', 'P']);
const VALID_GRADES = new Set([...Object.keys(POINTS), ...NON_GPA_MARKS]);

const normalizeGrade = (g) => String(g ?? '').trim().toUpperCase();
const isValidGrade = (g) => VALID_GRADES.has(normalizeGrade(g));

/** Article 6: D or higher (or P) passes a prerequisite; F, W, I do not. */
const isPassing = (g) => {
  const grade = normalizeGrade(g);
  return grade === 'P' || (grade in POINTS && POINTS[grade] >= 1.0);
};

/** Article 12: a course passed with C or higher may not be retaken. */
const blocksRetake = (g) => {
  const grade = normalizeGrade(g);
  return grade === 'P' || (grade in POINTS && POINTS[grade] >= 2.0);
};

const compareSemester = (a, b) => String(a || '').localeCompare(String(b || ''), 'en', { numeric: true });

/**
 * Reduces raw transcript entries to the latest attempt per course (Article 12: last grade counts,
 * credits counted once) and computes cumulative GPA (Article 15) and earned credits.
 * entries: [{ code, grade, credits, semester }] — credits must already be resolved.
 */
function summarizeTranscript(entries) {
  const byCode = new Map();
  entries.forEach((e, order) => {
    const prev = byCode.get(e.code);
    const cmp = prev ? compareSemester(e.semester, prev.entry.semester) : 1;
    if (!prev || cmp > 0 || (cmp === 0 && order > prev.order)) byCode.set(e.code, { entry: e, order });
  });
  const latest = [...byCode.values()].map((v) => v.entry);
  let qualityPoints = 0;
  let gpaCredits = 0;
  let earned = 0;
  const completed = [];
  const failed = [];
  const incomplete = [];
  for (const e of latest) {
    const grade = normalizeGrade(e.grade);
    if (grade in POINTS) {
      qualityPoints += POINTS[grade] * e.credits;
      gpaCredits += e.credits;
    }
    if (isPassing(grade)) {
      earned += e.credits;
      completed.push({ code: e.code, grade, credits: e.credits, semester: e.semester || null });
    } else if (grade === 'F') {
      failed.push({ code: e.code, grade, credits: e.credits, semester: e.semester || null });
    } else if (grade === 'I') {
      incomplete.push({ code: e.code, grade, credits: e.credits, semester: e.semester || null });
    }
  }
  const gpa = gpaCredits ? Math.round((qualityPoints / gpaCredits) * 100) / 100 : null;
  return { latest, completed, failed, incomplete, gpa, gpaCredits, qualityPoints, earnedCredits: earned };
}

/** Article 15 cumulative classification. */
function classify(gpa) {
  if (gpa === null || gpa === undefined) return null;
  if (gpa >= 3.65) return { ar: 'ممتاز', en: 'Excellent' };
  if (gpa >= 3.0) return { ar: 'جيد جداً', en: 'Very Good' };
  if (gpa >= 2.5) return { ar: 'جيد', en: 'Good' };
  if (gpa >= 2.0) return { ar: 'مقبول', en: 'Pass' };
  return { ar: 'تحت الإنذار', en: 'Below 2.0 (probation)' };
}

module.exports = { POINTS, VALID_GRADES, normalizeGrade, isValidGrade, isPassing, blocksRetake, summarizeTranscript, classify };
