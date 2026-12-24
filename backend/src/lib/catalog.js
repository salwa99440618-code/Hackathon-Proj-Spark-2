const { parseCsv } = require('./csv');

// catalog.csv ships Arabic names only; English names for the bilingual API.
const EN_NAMES = {
  1910011100: 'Introduction to Programming',
  1910011101: 'Introduction to Programming Lab',
  1910011110: 'Object-Oriented Programming 1',
  1910011111: 'Object-Oriented Programming 1 Lab',
  121601099: 'Arabic Language Placement (Remedial)',
  121601101: 'Arabic Language',
  121602099: 'English Language Placement (Remedial)',
  121602101: 'English Language',
  110101152: 'Discrete Mathematics',
  1910011123: 'Logic Design',
  110108101: 'Calculus 1',
  110101102: 'Calculus 2',
  110108103: 'Principles of Statistics',
  1714041117: 'Military Science',
  1714041118: 'National Education',
  1910011250: 'Data Structures',
  151002240: 'Introduction to Databases',
  151002241: 'Introduction to Databases Lab',
  1910011214: 'Visual Programming',
  1910011215: 'Visual Programming Lab',
  1910011212: 'Object-Oriented Programming 2',
  1910011213: 'Object-Oriented Programming 2 Lab',
  151003260: 'Principles of Software Engineering',
  1910011240: 'Theory of Computation',
  110101241: 'Linear Algebra 1',
  1910011460: 'Artificial Intelligence',
  1910011351: 'Algorithms',
  110101408: 'Numerical Methods',
  151002471: 'Information Systems Security',
  151002310: 'Internet Application Programming',
  1910011320: 'Computer Networks',
  110408240: 'Computer Design and Organization',
  110408343: 'Fundamentals of Computer Architecture',
  1701081136: 'General Physics 1',
  110102102: 'General Physics 2',
  110102103: 'General Physics Lab',
  1910011423: 'Parallel and Distributed Computing',
  151002470: 'Systems Analysis and Design',
  1910011480: 'Practical Training',
  1910011490: 'Graduation Project 1',
  1910011491: 'Graduation Project 2',
  1910011431: 'Operating Systems',
};

/** Owning department derived from the code prefix (catalog.csv has no major column). */
function majorForCode(code) {
  if (code === '151002471') return 'CYS';
  if (code.startsWith('1910011') || code.startsWith('110408')) return 'CS';
  if (code.startsWith('151002') || code.startsWith('151003')) return 'SE';
  return 'GEN';
}

const splitCodes = (s) => (s ? s.split(/[;|\s]+/).map((c) => c.trim()).filter(Boolean) : []);

/**
 * Parses catalog.csv into normalized course records.
 * Prerequisite tokens like "90CH" become min_completed_credits rather than course links.
 * Returns { courses, errors } — rows with bad data are reported, not thrown.
 */
function parseCatalog(text) {
  const rows = parseCsv(text);
  const courses = [];
  const errors = [];
  const seen = new Set();
  for (const r of rows) {
    const code = r.code;
    if (!/^\d{6,12}$/.test(code || '')) {
      errors.push({ row: r._row, field: 'code', message: `Invalid course code "${code}"` });
      continue;
    }
    if (seen.has(code)) {
      errors.push({ row: r._row, field: 'code', message: `Duplicate course code ${code}` });
      continue;
    }
    seen.add(code);
    const credits = Number(r.credits);
    const difficulty = Number(r.difficulty);
    if (!Number.isInteger(credits) || credits < 0) {
      errors.push({ row: r._row, field: 'credits', message: `Invalid credits for ${code}` });
      continue;
    }
    if (!Number.isInteger(difficulty) || difficulty < 1 || difficulty > 5) {
      errors.push({ row: r._row, field: 'difficulty', message: `Difficulty must be 1-5 for ${code}` });
      continue;
    }
    let minCredits = 0;
    const prerequisites = [];
    for (const token of splitCodes(r.prerequisites)) {
      const ch = /^(\d+)CH$/i.exec(token);
      if (ch) minCredits = Math.max(minCredits, Number(ch[1]));
      else prerequisites.push(token);
    }
    const nameAr = r.name || r.name_ar || code;
    courses.push({
      code,
      name_ar: nameAr,
      name_en: r.name_en || EN_NAMES[code] || nameAr,
      major: r.major || majorForCode(code),
      credits,
      difficulty,
      is_graduation_project: /مشروع تخرج|graduation project/i.test(nameAr) ? 1 : 0,
      is_remedial: /استدراكي/.test(nameAr) || code.endsWith('099') ? 1 : 0,
      min_completed_credits: minCredits,
      catalog_year: Number(r.year) || null,
      description: r.notes || null,
      prerequisites,
      corequisites: splitCodes(r.corequisites),
    });
  }
  const known = new Set(courses.map((c) => c.code));
  for (const c of courses) {
    for (const p of [...c.prerequisites, ...c.corequisites]) {
      if (!known.has(p)) errors.push({ field: 'requisites', message: `${c.code} references unknown course ${p}` });
    }
    c.prerequisites = c.prerequisites.filter((p) => known.has(p));
    c.corequisites = c.corequisites.filter((p) => known.has(p));
  }
  return { courses, errors };
}

module.exports = { parseCatalog, majorForCode, EN_NAMES };
