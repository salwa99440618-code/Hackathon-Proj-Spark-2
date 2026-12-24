-- 001_init: platform + academic schema
-- Website & platform tables -------------------------------------------------

CREATE TABLE users (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  role           TEXT    NOT NULL CHECK (role IN ('student', 'admin', 'helper')),
  anonymized_id  TEXT    NOT NULL UNIQUE,
  full_name      TEXT    NOT NULL,
  university_id  TEXT    UNIQUE CHECK (university_id IS NULL OR (length(university_id) = 7 AND university_id NOT GLOB '*[^0-9]*')),
  email          TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  password_hash  TEXT    NOT NULL,
  major          TEXT    CHECK (major IS NULL OR major IN ('CS', 'SE', 'CYS')),
  status         TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('active', 'pending', 'rejected')),
  language_pref  TEXT    NOT NULL DEFAULT 'ar' CHECK (language_pref IN ('ar', 'en')),
  created_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_users_role_status ON users (role, status);

CREATE TABLE otp_codes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  email       TEXT    NOT NULL COLLATE NOCASE,
  code        TEXT    NOT NULL CHECK (length(code) = 6 AND code NOT GLOB '*[^0-9]*'),
  expires_at  TEXT    NOT NULL,
  verified    INTEGER NOT NULL DEFAULT 0 CHECK (verified IN (0, 1)),
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_otp_email ON otp_codes (email, verified);

CREATE TABLE helper_requests (
  id                      INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id              INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  anonymized_student_id   TEXT    NOT NULL,
  major                   TEXT    NOT NULL CHECK (major IN ('CS', 'SE', 'CYS')),
  gpa                     REAL,
  question                TEXT    NOT NULL,
  request_type            TEXT    NOT NULL DEFAULT 'review' CHECK (request_type IN ('question', 'review', 'overload')),
  schedule_shared         INTEGER NOT NULL DEFAULT 0 CHECK (schedule_shared IN (0, 1)),
  mismatch_alerts         TEXT    NOT NULL DEFAULT '[]',
  policy_violations       TEXT    NOT NULL DEFAULT '[]',
  suggested_schedules     TEXT,
  helper_reply            TEXT,
  recommended_schedule_id TEXT,
  replied_by              INTEGER REFERENCES users (id) ON DELETE SET NULL,
  status                  TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'replied', 'approved')),
  created_at              TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at              TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_helper_requests_major_status ON helper_requests (major, status);
CREATE INDEX idx_helper_requests_student ON helper_requests (student_id);

CREATE TABLE policy_documents (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  source_file         TEXT    NOT NULL DEFAULT 'registration-guide.md',
  version             TEXT    NOT NULL DEFAULT '2026',
  effective_semester  TEXT    NOT NULL DEFAULT '2026-2',
  article_number      INTEGER NOT NULL,
  chapter             TEXT,
  title               TEXT,
  content_text        TEXT    NOT NULL,
  UNIQUE (source_file, version, article_number)
);

CREATE TABLE audit_logs (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_role     TEXT    NOT NULL,
  actor_anon_id  TEXT,
  action         TEXT    NOT NULL,
  target_entity  TEXT,
  details        TEXT,
  created_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_audit_created ON audit_logs (created_at);
CREATE INDEX idx_audit_action ON audit_logs (action);

-- Courses, curricula & scheduling ------------------------------------------

CREATE TABLE courses (
  id                     INTEGER PRIMARY KEY AUTOINCREMENT,
  code                   TEXT    NOT NULL UNIQUE,
  name_ar                TEXT    NOT NULL,
  name_en                TEXT    NOT NULL,
  major                  TEXT    NOT NULL CHECK (major IN ('CS', 'SE', 'CYS', 'GEN')),
  credits                INTEGER NOT NULL CHECK (credits BETWEEN 0 AND 12),
  difficulty             INTEGER NOT NULL CHECK (difficulty BETWEEN 1 AND 5),
  is_graduation_project  INTEGER NOT NULL DEFAULT 0 CHECK (is_graduation_project IN (0, 1)),
  is_remedial            INTEGER NOT NULL DEFAULT 0 CHECK (is_remedial IN (0, 1)),
  min_completed_credits  INTEGER NOT NULL DEFAULT 0,
  catalog_year           INTEGER,
  description            TEXT
);
CREATE INDEX idx_courses_major ON courses (major);

CREATE TABLE course_prerequisites (
  course_id               INTEGER NOT NULL REFERENCES courses (id) ON DELETE CASCADE,
  prerequisite_course_id  INTEGER NOT NULL REFERENCES courses (id) ON DELETE CASCADE,
  PRIMARY KEY (course_id, prerequisite_course_id),
  CHECK (course_id <> prerequisite_course_id)
);
CREATE INDEX idx_prereq_reverse ON course_prerequisites (prerequisite_course_id);

CREATE TABLE course_corequisites (
  course_id              INTEGER NOT NULL REFERENCES courses (id) ON DELETE CASCADE,
  corequisite_course_id  INTEGER NOT NULL REFERENCES courses (id) ON DELETE CASCADE,
  PRIMARY KEY (course_id, corequisite_course_id),
  CHECK (course_id <> corequisite_course_id)
);
CREATE INDEX idx_coreq_reverse ON course_corequisites (corequisite_course_id);

CREATE TABLE curriculum_plans (
  id                           INTEGER PRIMARY KEY AUTOINCREMENT,
  major                        TEXT    NOT NULL CHECK (major IN ('CS', 'SE', 'CYS')),
  plan_year                    INTEGER NOT NULL,
  graduation_credits_required  INTEGER NOT NULL DEFAULT 132,
  updated_at                   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (major, plan_year)
);

CREATE TABLE curriculum_plan_courses (
  curriculum_plan_id    INTEGER NOT NULL REFERENCES curriculum_plans (id) ON DELETE CASCADE,
  course_id             INTEGER NOT NULL REFERENCES courses (id) ON DELETE CASCADE,
  is_required           INTEGER NOT NULL DEFAULT 1 CHECK (is_required IN (0, 1)),
  recommended_year      INTEGER CHECK (recommended_year BETWEEN 1 AND 6),
  recommended_semester  INTEGER CHECK (recommended_semester IN (1, 2, 3)),
  PRIMARY KEY (curriculum_plan_id, course_id)
);
CREATE INDEX idx_plan_courses_course ON curriculum_plan_courses (course_id);

CREATE TABLE offered_courses (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  semester        TEXT    NOT NULL,
  course_id       INTEGER NOT NULL REFERENCES courses (id) ON DELETE CASCADE,
  section_number  TEXT    NOT NULL,
  days            TEXT    NOT NULL,
  start_time      TEXT    NOT NULL CHECK (start_time GLOB '[0-2][0-9]:[0-5][0-9]'),
  end_time        TEXT    NOT NULL CHECK (end_time GLOB '[0-2][0-9]:[0-5][0-9]'),
  room            TEXT,
  instructor      TEXT,
  capacity        INTEGER NOT NULL CHECK (capacity >= 0),
  enrolled_count  INTEGER NOT NULL DEFAULT 0 CHECK (enrolled_count >= 0),
  UNIQUE (semester, course_id, section_number),
  CHECK (start_time < end_time)
);
CREATE INDEX idx_offered_semester ON offered_courses (semester, course_id);

CREATE TABLE student_plans (
  id                     INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id             INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  anonymized_id          TEXT    NOT NULL,
  major                  TEXT    NOT NULL CHECK (major IN ('CS', 'SE', 'CYS')),
  source_format          TEXT    NOT NULL DEFAULT 'json',
  declared_major         TEXT,
  entries                TEXT    NOT NULL DEFAULT '[]',
  stated_gpa             REAL,
  stated_completed_credits INTEGER,
  validation_status      TEXT    NOT NULL DEFAULT 'needs_review' CHECK (validation_status IN ('valid', 'needs_review')),
  file_errors            TEXT    NOT NULL DEFAULT '[]',
  mismatch_alerts        TEXT    NOT NULL DEFAULT '[]',
  completed_courses      TEXT    NOT NULL DEFAULT '[]',
  failed_courses         TEXT    NOT NULL DEFAULT '[]',
  current_gpa            REAL,
  completed_credits      INTEGER NOT NULL DEFAULT 0,
  probation_flag         INTEGER NOT NULL DEFAULT 0 CHECK (probation_flag IN (0, 1)),
  uploaded_at            TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_corrected_at      TEXT,
  deletion_requested_at  TEXT
);
CREATE INDEX idx_student_plans_student ON student_plans (student_id, deletion_requested_at);

CREATE TABLE approved_schedules (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id            INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  semester              TEXT    NOT NULL,
  selected_sections     TEXT    NOT NULL,
  total_credits         INTEGER NOT NULL,
  estimated_gpa_impact  REAL,
  helper_request_id     INTEGER REFERENCES helper_requests (id) ON DELETE SET NULL,
  approved_at           TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (student_id, semester)
);
