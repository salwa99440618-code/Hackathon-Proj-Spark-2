const fs = require('node:fs');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const db = require('./index');
const config = require('../config');
const { parseGuide } = require('../lib/policyDocs');
const { generateAnonymizedId, audit } = require('../lib/platform');
const catalogService = require('../services/catalogService');
const planService = require('../services/planService');
const { buildContext } = require('../services/policyEngine');
const { generateSchedules } = require('../services/scheduler');
const { toAdvisorInput } = require('../services/anonymizer');

const readData = (f) => fs.readFileSync(path.join(config.dataDir, f), 'utf8');

function seedPolicies() {
  const articles = parseGuide(readData('registration-guide.md'));
  const ins = db.get().prepare(`
    INSERT INTO policy_documents (source_file, version, effective_semester, article_number, chapter, title, content_text)
    VALUES ('registration-guide.md', '2026', '2026-2', ?, ?, ?, ?)
    ON CONFLICT (source_file, version, article_number) DO UPDATE SET
      chapter = excluded.chapter, title = excluded.title, content_text = excluded.content_text`);
  for (const a of articles) ins.run(a.article_number, a.chapter, a.title, a.content_text);
  return articles.length;
}

function createUser({ role, full_name, university_id = null, email, password, major = null, status = 'active', language_pref = 'ar' }) {
  const anon = generateAnonymizedId(role);
  const info = db.get().prepare(`INSERT INTO users (role, anonymized_id, full_name, university_id, email, password_hash, major, status, language_pref)
                                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(role, anon, full_name, university_id, email, bcrypt.hashSync(password, 10), major, status, language_pref);
  return db.get().prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
}

function uploadPlan(user, body) {
  const r = planService.ingest(user, body);
  const info = db.get().prepare(`INSERT INTO student_plans (student_id, anonymized_id, major, declared_major, source_format, entries, stated_gpa, stated_completed_credits)
                                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(user.id, user.anonymized_id, r.planMajor, r.declaredMajor, r.format, JSON.stringify(r.entries), r.statedGpa, r.statedCredits);
  planService.savePlanDerived(info.lastInsertRowid, r.derived);
  return planService.activePlan(user.id);
}

const g = (code, grade, semester, extra = {}) => ({ code, grade, semester, ...extra });

const SEED_PASSWORD = 'Student@2026';

/** Seeds reference data (always idempotent) and demo users/plans (only into an empty users table). */
function seed({ log = console.log } = {}) {
  const articles = seedPolicies();
  const catalog = catalogService.importCatalog(readData('catalog.csv'));
  const sections = catalogService.importSections(readData('sections-2026-2.csv'));
  log(`policies: ${articles} articles; courses: ${catalog.imported} (${catalog.errors.length} catalog warnings); sections: ${sections.imported} (${sections.errors.length} errors)`);
  if (sections.errors.length) log(JSON.stringify(sections.errors, null, 2));

  if (db.get().prepare('SELECT COUNT(*) AS n FROM users').get().n > 0) {
    log('users already present — demo accounts not re-seeded');
    return;
  }

  db.transaction(() => {
    const admin = createUser({ role: 'admin', full_name: 'System Administrator', email: config.seedAdmin.email, password: config.seedAdmin.password, language_pref: 'en' });
    createUser({ role: 'helper', full_name: 'Huda Approved Helper', email: 'helper.cs@northfield.edu', password: 'Helper@2026', major: 'CS' });
    createUser({ role: 'helper', full_name: 'Pending Helper Applicant', email: 'pending.helper@northfield.edu', password: 'Helper@2026', major: 'SE', status: 'pending' });

    // 1) CS student in good standing; has a D+ that can be retaken.
    const cs = createUser({ role: 'student', full_name: 'Lina Good-Standing', university_id: '2026001', email: 'student.cs@northfield.edu', password: SEED_PASSWORD, major: 'CS' });
    uploadPlan(cs, {
      stated_gpa: 3.07,
      courses: [
        g('1910011100', 'A', '2025-1'), g('1910011101', 'A', '2025-1'), g('121601099', 'P', '2025-1'), g('121602099', 'P', '2025-1'),
        g('110101152', 'B', '2025-1'), g('110108101', 'B-', '2025-1'), g('1714041118', 'A', '2025-1'),
        g('1910011110', 'B+', '2025-2'), g('1910011111', 'A-', '2025-2'), g('121601101', 'B', '2025-2'), g('121602101', 'B+', '2025-2'),
        g('1910011123', 'C+', '2025-2'), g('110101102', 'C', '2025-2'), g('110108103', 'A-', '2025-2'),
        g('1910011250', 'B', '2026-1'), g('151002240', 'B+', '2026-1'), g('151002241', 'A', '2026-1'),
        g('1910011212', 'B', '2026-1'), g('1910011213', 'A-', '2026-1'), g('110101241', 'D+', '2026-1'),
      ],
    });

    // 2) Edge case: probation (GPA < 2.0) + cross-validation mismatches (major, GPA, credits, prerequisite history).
    const prob = createUser({ role: 'student', full_name: 'Omar Probation-Case', university_id: '2026002', email: 'student.probation@northfield.edu', password: SEED_PASSWORD, major: 'CS', language_pref: 'en' });
    uploadPlan(prob, {
      major: 'SE',
      stated_gpa: 2.4,
      stated_completed_credits: 40,
      courses: [
        g('1910011100', 'D', '2025-1'), g('1910011101', 'C', '2025-1'), g('110101152', 'F', '2025-1'), g('110108101', 'D', '2025-1'),
        g('121601099', 'P', '2025-1'), g('121602099', 'P', '2025-1'),
        g('1910011110', 'F', '2025-2'), g('1910011111', 'D', '2025-2'), g('121601101', 'C-', '2025-2'), g('121602101', 'D+', '2025-2'),
        g('110108103', 'C', '2025-2'), g('1910011250', 'B', '2025-2'), g('1714041118', 'I', '2026-1'),
      ],
    });

    // 3) Sample upload with blocking file_errors → needs_review.
    const se = createUser({ role: 'student', full_name: 'Sara Needs-Review', university_id: '2026003', email: 'student.se@northfield.edu', password: SEED_PASSWORD, major: 'SE' });
    uploadPlan(se, {
      csv: [
        'code,grade,semester,credits',
        '1910011100,B++,2025-1,3',
        '1910011101,A,2025-1,3',
        '9999999999,A,2025-1,3',
        '110101152,B,2025/1,3',
        '110108101,C+,2025-1,3',
        '121601099,P,2025-1,3',
      ].join('\n'),
    });

    // 4) Cybersecurity student, GPA ≥ 3.0 and ≥ 80 credits (overload- and graduation-project-eligible).
    const cys = createUser({ role: 'student', full_name: 'Yara Cyber-Senior', university_id: '2026004', email: 'student.cys@northfield.edu', password: SEED_PASSWORD, major: 'CYS' });
    const A = ['A', 'A-', 'B+', 'B', 'A'];
    const senior = [
      '1910011100', '1910011101', '1910011110', '1910011111', '121601099', '121601101', '121602099', '121602101', '110101152',
      '1910011123', '110108101', '110101102', '110108103', '1714041117', '1714041118', '1910011250', '151002240', '151002241',
      '1910011212', '1910011213', '1910011240', '110101241', '1701081136', '110102102', '110102103', '1910011320',
      '1910011460', '1910011351', '151002471', '110408240',
    ];
    uploadPlan(cys, {
      stated_completed_credits: 80,
      courses: senior.map((code, i) => g(code, code.endsWith('099') ? 'P' : A[i % A.length], i < 13 ? '2024-1' : i < 25 ? '2025-1' : '2026-1')),
    });

    // One pending helper review request (student explicitly shared the schedule — Article 18).
    const csPlan = planService.activePlan(cs.id);
    const ctx = buildContext(toAdvisorInput(cs, csPlan), catalogService.loadCatalog());
    const gen = generateSchedules(ctx, { semester: config.currentSemester });
    const suggested = gen.schedules.map((s) => ({ ...s, sources: s.sources.map((x) => x.article_number) }));
    db.get().prepare(`INSERT INTO helper_requests (student_id, anonymized_student_id, major, gpa, question, request_type, schedule_shared,
                        mismatch_alerts, policy_violations, suggested_schedules)
                      VALUES (?, ?, ?, ?, ?, 'review', 1, ?, ?, ?)`)
      .run(cs.id, cs.anonymized_id, 'CS', ctx.gpa, 'Which of these schedules is best if I also want to retake Linear Algebra?',
        JSON.stringify(csPlan.mismatch_alerts), JSON.stringify([]), JSON.stringify(suggested));

    audit(admin, 'database_seeded', 'all', { students: 4, helpers: 2 });
  });
  log(`demo users seeded (admin ${config.seedAdmin.email}, students password ${SEED_PASSWORD})`);
}

module.exports = { seed, seedPolicies };
