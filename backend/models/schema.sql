-- Waynur Competitive — schema (idempotent: safe to run again on every deploy).
-- One database serves many coaching centres; every row that belongs to a
-- centre carries centre_id, and every query is scoped by the centre in the
-- signed-in user's token (never by an id from the request body).

CREATE TABLE IF NOT EXISTS centres (
  id          SERIAL PRIMARY KEY,
  name        TEXT NOT NULL,
  city        TEXT,
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Staff: the owner / academic head buys, teachers use it daily.
CREATE TABLE IF NOT EXISTS users (
  id             SERIAL PRIMARY KEY,
  centre_id      INT NOT NULL REFERENCES centres(id) ON DELETE CASCADE,
  name           TEXT NOT NULL,
  email          TEXT NOT NULL UNIQUE,
  phone          TEXT,
  password_hash  TEXT NOT NULL,
  role           TEXT NOT NULL CHECK (role IN ('owner', 'academic_head', 'teacher')),
  active         BOOLEAN NOT NULL DEFAULT true,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Students log in with their mobile number + a password the centre sets.
CREATE TABLE IF NOT EXISTS students (
  id             SERIAL PRIMARY KEY,
  centre_id      INT NOT NULL REFERENCES centres(id) ON DELETE CASCADE,
  name           TEXT NOT NULL,
  phone          TEXT NOT NULL,
  roll_no        TEXT,
  password_hash  TEXT NOT NULL,
  active         BOOLEAN NOT NULL DEFAULT true,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (centre_id, phone)
);

-- Versioned exam patterns. centre_id NULL = a shared template (SSC CGL,
-- RRB NTPC…) every centre can use; a centre can add its own.
CREATE TABLE IF NOT EXISTS exam_patterns (
  id              SERIAL PRIMARY KEY,
  centre_id       INT REFERENCES centres(id) ON DELETE CASCADE,
  code            TEXT NOT NULL,
  name            TEXT NOT NULL,
  version         TEXT NOT NULL,
  duration_min    INT NOT NULL CHECK (duration_min > 0),
  marks_correct   NUMERIC(5,2) NOT NULL CHECK (marks_correct > 0),
  marks_wrong     NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (marks_wrong >= 0), -- deducted per wrong answer
  sections        JSONB NOT NULL DEFAULT '[]', -- [{ subject, questions }]
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS exam_patterns_code_version
  ON exam_patterns (COALESCE(centre_id, 0), code, version);

CREATE TABLE IF NOT EXISTS batches (
  id               SERIAL PRIMARY KEY,
  centre_id        INT NOT NULL REFERENCES centres(id) ON DELETE CASCADE,
  name             TEXT NOT NULL,
  exam_pattern_id  INT REFERENCES exam_patterns(id) ON DELETE SET NULL,
  active           BOOLEAN NOT NULL DEFAULT true,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (centre_id, name)
);
CREATE TABLE IF NOT EXISTS batch_students (
  batch_id    INT NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
  student_id  INT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  PRIMARY KEY (batch_id, student_id)
);
CREATE TABLE IF NOT EXISTS batch_teachers (
  batch_id  INT NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
  user_id   INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (batch_id, user_id)
);

-- Syllabus: subject → topic map, owned by the centre.
CREATE TABLE IF NOT EXISTS topics (
  id          SERIAL PRIMARY KEY,
  centre_id   INT NOT NULL REFERENCES centres(id) ON DELETE CASCADE,
  subject     TEXT NOT NULL,
  name        TEXT NOT NULL,
  notes       TEXT, -- centre-owned teaching notes; the AI tutor stays inside these
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (centre_id, subject, name)
);

-- Question bank. Only 'approved' questions go into tests and practice.
CREATE TABLE IF NOT EXISTS questions (
  id             SERIAL PRIMARY KEY,
  centre_id      INT NOT NULL REFERENCES centres(id) ON DELETE CASCADE,
  topic_id       INT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  stem           TEXT NOT NULL,
  options        JSONB NOT NULL, -- ["A text", "B text", ...] 2–6 options
  correct_index  INT NOT NULL CHECK (correct_index >= 0),
  explanation    TEXT,
  difficulty     INT NOT NULL DEFAULT 2 CHECK (difficulty BETWEEN 1 AND 3),
  status         TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'retired')),
  source         TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'csv', 'ai')),
  created_by     INT REFERENCES users(id) ON DELETE SET NULL,
  approved_by    INT REFERENCES users(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS questions_topic ON questions (centre_id, topic_id, status);

-- Tests: an exit ticket after class, a scheduled test, or the re-test that
-- checks whether an intervention worked (parent_test_id = the original).
CREATE TABLE IF NOT EXISTS tests (
  id              SERIAL PRIMARY KEY,
  centre_id       INT NOT NULL REFERENCES centres(id) ON DELETE CASCADE,
  batch_id        INT NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
  title           TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('exit_ticket', 'scheduled', 'retest')),
  mode            TEXT NOT NULL DEFAULT 'online' CHECK (mode IN ('online', 'paper')),
  parent_test_id  INT REFERENCES tests(id) ON DELETE SET NULL,
  duration_min    INT NOT NULL CHECK (duration_min > 0),
  marks_correct   NUMERIC(5,2) NOT NULL,
  marks_wrong     NUMERIC(5,2) NOT NULL DEFAULT 0,
  status          TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'closed')),
  created_by      INT REFERENCES users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS test_questions (
  test_id      INT NOT NULL REFERENCES tests(id) ON DELETE CASCADE,
  question_id  INT NOT NULL REFERENCES questions(id) ON DELETE RESTRICT,
  position     INT NOT NULL,
  PRIMARY KEY (test_id, question_id)
);

CREATE TABLE IF NOT EXISTS attempts (
  id            SERIAL PRIMARY KEY,
  test_id       INT NOT NULL REFERENCES tests(id) ON DELETE CASCADE,
  student_id    INT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  source        TEXT NOT NULL DEFAULT 'online' CHECK (source IN ('online', 'paper')),
  started_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  submitted_at  TIMESTAMPTZ,
  score         NUMERIC(7,2),
  UNIQUE (test_id, student_id)
);
CREATE TABLE IF NOT EXISTS responses (
  attempt_id    INT NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  question_id   INT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  chosen_index  INT,          -- NULL = skipped
  is_correct    BOOLEAN NOT NULL DEFAULT false,
  time_ms       INT,
  PRIMARY KEY (attempt_id, question_id)
);

-- The Loop's output: what the teacher does next class, and who gets practice.
CREATE TABLE IF NOT EXISTS interventions (
  id           SERIAL PRIMARY KEY,
  centre_id    INT NOT NULL REFERENCES centres(id) ON DELETE CASCADE,
  test_id      INT NOT NULL REFERENCES tests(id) ON DELETE CASCADE,
  topic_id     INT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK (kind IN ('reteach', 'practice')),
  accuracy     NUMERIC(5,2),   -- topic accuracy that triggered it (0–100)
  note         TEXT NOT NULL,  -- the next-class action, in plain words
  status       TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (test_id, topic_id, kind)
);
CREATE TABLE IF NOT EXISTS practice_sets (
  id               SERIAL PRIMARY KEY,
  intervention_id  INT NOT NULL REFERENCES interventions(id) ON DELETE CASCADE,
  student_id       INT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  question_ids     INT[] NOT NULL,
  answers          JSONB NOT NULL DEFAULT '{}', -- { questionId: chosenIndex }
  completed_at     TIMESTAMPTZ,
  UNIQUE (intervention_id, student_id)
);

-- Every AI call is metered so a centre's AI cost can be capped.
CREATE TABLE IF NOT EXISTS ai_usage (
  id          SERIAL PRIMARY KEY,
  centre_id   INT REFERENCES centres(id) ON DELETE CASCADE,
  feature     TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_usage_centre_day ON ai_usage (centre_id, created_at);

-- ── Super Admin (the Waynur team) ─────────────────────────────────────────
-- Not tied to any centre. Created with scripts/createSuperAdmin.js.
CREATE TABLE IF NOT EXISTS super_admins (
  id             SERIAL PRIMARY KEY,
  name           TEXT NOT NULL,
  email          TEXT NOT NULL UNIQUE,
  password_hash  TEXT NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Plan and limits per centre, set from the Super Admin panel.
ALTER TABLE centres ADD COLUMN IF NOT EXISTS plan TEXT NOT NULL DEFAULT 'trial';
ALTER TABLE centres ADD COLUMN IF NOT EXISTS student_limit INT;            -- NULL = no limit
ALTER TABLE centres ADD COLUMN IF NOT EXISTS valid_until DATE;             -- NULL = no end date
ALTER TABLE centres ADD COLUMN IF NOT EXISTS ai_daily_limit INT;           -- NULL = AI_DAILY_LIMIT_PER_CENTRE
ALTER TABLE centres ADD COLUMN IF NOT EXISTS contact_phone TEXT;
ALTER TABLE centres ADD COLUMN IF NOT EXISTS admin_notes TEXT;
DO $$ BEGIN
  ALTER TABLE centres ADD CONSTRAINT centres_plan_check CHECK (plan IN ('trial', 'basic', 'ai'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Parents get results on WhatsApp.
ALTER TABLE students ADD COLUMN IF NOT EXISTS parent_name TEXT;
ALTER TABLE students ADD COLUMN IF NOT EXISTS parent_phone TEXT;
CREATE INDEX IF NOT EXISTS students_parent_phone ON students (centre_id, parent_phone);
CREATE INDEX IF NOT EXISTS users_phone ON users (centre_id, phone);

-- ── WhatsApp (same model as Waynur) ───────────────────────────────────────
-- Every centre sends from ITS OWN WhatsApp Business number. The Super Admin
-- adds the Phone Number ID + a permanent access token; the token is stored
-- encrypted (services/secretBox.js) and is never returned by any API.
CREATE TABLE IF NOT EXISTS centre_whatsapp (
  centre_id         INT PRIMARY KEY REFERENCES centres(id) ON DELETE CASCADE,
  display_number    TEXT NOT NULL,
  phone_number_id   TEXT NOT NULL UNIQUE,
  waba_id           TEXT,
  verified_name     TEXT,
  access_token_enc  TEXT NOT NULL,
  token_hint        TEXT,
  connected_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  connected_by      INT REFERENCES super_admins(id) ON DELETE SET NULL
);

-- Every message in or out. Outgoing rows with a ref are unique per
-- recipient, so pressing "send" twice never messages anyone twice.
CREATE TABLE IF NOT EXISTS whatsapp_messages (
  id             SERIAL PRIMARY KEY,
  centre_id      INT NOT NULL REFERENCES centres(id) ON DELETE CASCADE,
  direction      TEXT NOT NULL CHECK (direction IN ('out', 'in')),
  phone          TEXT NOT NULL,           -- 10-digit Indian mobile
  kind           TEXT NOT NULL,           -- test_open, practice, result_parent, teacher_report, otp, reply, inbound
  ref_type       TEXT,
  ref_id         INT,
  template       TEXT,
  body           TEXT,
  status         TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'delivered', 'read', 'failed', 'skipped', 'received')),
  error          TEXT,
  wa_message_id  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_messages_once
  ON whatsapp_messages (centre_id, kind, ref_type, ref_id, phone) WHERE direction = 'out' AND ref_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS whatsapp_messages_centre ON whatsapp_messages (centre_id, created_at DESC);
CREATE INDEX IF NOT EXISTS whatsapp_messages_wamid ON whatsapp_messages (wa_message_id);

-- Student login codes sent on WhatsApp (hashed, 10 minutes, 5 tries).
CREATE TABLE IF NOT EXISTS login_codes (
  id          SERIAL PRIMARY KEY,
  centre_id   INT NOT NULL REFERENCES centres(id) ON DELETE CASCADE,
  phone       TEXT NOT NULL,
  code_hash   TEXT NOT NULL,
  attempts    INT NOT NULL DEFAULT 0,
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS login_codes_lookup ON login_codes (centre_id, phone, created_at DESC);

-- ── QA fixes (Nov 2026) ───────────────────────────────────────────────────
-- Centre code: a random 6-character code for the student login link and the
-- app (was the plain centre id, e.g. "3", which anyone could guess).
CREATE OR REPLACE FUNCTION wc_centre_code() RETURNS text LANGUAGE sql VOLATILE AS $$
  SELECT string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 1 + floor(random() * 32)::int, 1), '')
    FROM generate_series(1, 6)
$$;
ALTER TABLE centres ADD COLUMN IF NOT EXISTS code TEXT;
ALTER TABLE centres ALTER COLUMN code SET DEFAULT wc_centre_code();
UPDATE centres SET code = wc_centre_code() WHERE code IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS centres_code ON centres (code);

-- Staff whose password was set by someone else (owner, Super Admin) must
-- choose their own on first login.
ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT false;

-- Shared exam-pattern templates. Check marks and timing against each new
-- official notification before a batch relies on them; centres can add their own.
INSERT INTO exam_patterns (centre_id, code, name, version, duration_min, marks_correct, marks_wrong, sections) VALUES
  (NULL, 'SSC-CGL-T1', 'SSC CGL Tier 1', '2025', 60, 2, 0.5,
   '[{"subject":"General Intelligence & Reasoning","questions":25},{"subject":"General Awareness","questions":25},{"subject":"Quantitative Aptitude","questions":25},{"subject":"English Comprehension","questions":25}]'),
  (NULL, 'SSC-CHSL-T1', 'SSC CHSL Tier 1', '2025', 60, 2, 0.5,
   '[{"subject":"English Language","questions":25},{"subject":"General Intelligence","questions":25},{"subject":"Quantitative Aptitude","questions":25},{"subject":"General Awareness","questions":25}]'),
  (NULL, 'RRB-NTPC-CBT1', 'RRB NTPC CBT 1', '2025', 90, 1, 0.33,
   '[{"subject":"General Awareness","questions":40},{"subject":"Mathematics","questions":30},{"subject":"General Intelligence & Reasoning","questions":30}]'),
  (NULL, 'RRB-GROUP-D', 'RRB Group D CBT', '2025', 90, 1, 0.33,
   '[{"subject":"General Science","questions":25},{"subject":"Mathematics","questions":25},{"subject":"General Intelligence & Reasoning","questions":30},{"subject":"General Awareness & Current Affairs","questions":20}]')
ON CONFLICT (COALESCE(centre_id, 0), code, version) DO NOTHING;

-- ── Centre feedback (Dec 2026) ─────────────────────────────────────────────
-- Sections inside a batch (e.g. "Morning", "Evening", "A", "B"). A student
-- sits in at most one section of a batch; a test is for the whole batch
-- (section NULL) or for one section only.
ALTER TABLE batches ADD COLUMN IF NOT EXISTS sections TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE batch_students ADD COLUMN IF NOT EXISTS section TEXT;
ALTER TABLE tests ADD COLUMN IF NOT EXISTS section TEXT;

-- Platform settings the Super Admin sets from the panel (e.g. the Claude API
-- key). Secrets are stored encrypted (services/secretBox.js) and never returned.
CREATE TABLE IF NOT EXISTS platform_settings (
  key         TEXT PRIMARY KEY,
  value_enc   TEXT,           -- encrypted secret, or NULL
  value       TEXT,           -- plain, non-secret value
  hint        TEXT,           -- e.g. "sk-a…9xQz" so the admin can recognise it
  updated_by  INT REFERENCES super_admins(id) ON DELETE SET NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ── Syllabus, class plans, attendance (Dec 2026) ──────────────────────────
-- A batch's syllabus: the centre's topics in teaching order.
CREATE TABLE IF NOT EXISTS batch_syllabus (
  batch_id  INT NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
  topic_id  INT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  position  INT NOT NULL,
  PRIMARY KEY (batch_id, topic_id)
);

-- Date-wise class plan: which topic is taught when and by whom. Marking a
-- class "done" counts its topic as covered for the batch (or the section).
CREATE TABLE IF NOT EXISTS class_plans (
  id          SERIAL PRIMARY KEY,
  centre_id   INT NOT NULL REFERENCES centres(id) ON DELETE CASCADE,
  batch_id    INT NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
  section     TEXT,                      -- NULL = whole batch
  class_date  DATE NOT NULL,
  topic_id    INT REFERENCES topics(id) ON DELETE SET NULL,
  title       TEXT NOT NULL,             -- what is taught, e.g. "Percentages: successive change"
  notes       TEXT,                      -- homework, page numbers, anything for the teacher
  teacher_id  INT REFERENCES users(id) ON DELETE SET NULL,
  status      TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'done', 'cancelled')),
  done_at     TIMESTAMPTZ,
  created_by  INT REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS class_plans_batch ON class_plans (batch_id, class_date);

-- Attendance: one register per batch (or section) per day. The photo of the
-- paper register is read in memory and never stored.
CREATE TABLE IF NOT EXISTS attendance_sessions (
  id          SERIAL PRIMARY KEY,
  centre_id   INT NOT NULL REFERENCES centres(id) ON DELETE CASCADE,
  batch_id    INT NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
  section     TEXT,
  class_date  DATE NOT NULL,
  source      TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'photo')),
  taken_by    INT REFERENCES users(id) ON DELETE SET NULL,
  sent_at     TIMESTAMPTZ,               -- when parents of absent students were messaged
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS attendance_sessions_day ON attendance_sessions (batch_id, COALESCE(section, ''), class_date);
CREATE TABLE IF NOT EXISTS attendance (
  session_id  INT NOT NULL REFERENCES attendance_sessions(id) ON DELETE CASCADE,
  student_id  INT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  present     BOOLEAN NOT NULL,
  PRIMARY KEY (session_id, student_id)
);
CREATE INDEX IF NOT EXISTS attendance_student ON attendance (student_id);

-- Messages to parents that wait for the batch teacher's OK (on WhatsApp or
-- in the panel): the absent list from a register photo, a progress report.
CREATE TABLE IF NOT EXISTS approvals (
  id            SERIAL PRIMARY KEY,
  centre_id     INT NOT NULL REFERENCES centres(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('absent', 'progress')),
  batch_id      INT NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
  session_id    INT REFERENCES attendance_sessions(id) ON DELETE CASCADE,  -- kind = absent
  month         TEXT,                                                      -- kind = progress, "2026-11"
  approver_ids  INT[] NOT NULL DEFAULT '{}',   -- staff who may say OK
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'cancelled')),
  requested_by  INT REFERENCES users(id) ON DELETE SET NULL,
  decided_by    INT REFERENCES users(id) ON DELETE SET NULL,
  payload       JSONB,          -- exactly what parents get once approved
  result        JSONB,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS approvals_pending ON approvals (centre_id, status, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS approvals_progress_once ON approvals (batch_id, month) WHERE kind = 'progress' AND status <> 'cancelled';

-- What a teacher is in the middle of on WhatsApp (e.g. sent a register
-- photo, still has to say which batch). One row per teacher, short-lived.
CREATE TABLE IF NOT EXISTS wa_teacher_state (
  user_id     INT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  state       JSONB NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ── Centre feedback 2 (Dec 2026) ───────────────────────────────────────────
-- A class can be "in progress" (started, not finished). Completed = 'done'.
ALTER TABLE class_plans DROP CONSTRAINT IF EXISTS class_plans_status_check;
ALTER TABLE class_plans ADD CONSTRAINT class_plans_status_check CHECK (status IN ('planned', 'in_progress', 'done', 'cancelled'));

-- Negative marking with full precision: 1/3 is stored as 0.33333333, not
-- 0.33 (which made 2 right + 4 wrong = 0.68 instead of 0.67). Scores are
-- worked out with these and only the total is rounded to 2 decimals.
ALTER TABLE exam_patterns ALTER COLUMN marks_correct TYPE NUMERIC(12,8);
ALTER TABLE exam_patterns ALTER COLUMN marks_wrong TYPE NUMERIC(12,8);
ALTER TABLE tests ALTER COLUMN marks_correct TYPE NUMERIC(12,8);
ALTER TABLE tests ALTER COLUMN marks_wrong TYPE NUMERIC(12,8);
-- Values that were thirds cut to 2 decimals become exact thirds again, and the
-- scores of tests that used them are worked out again from the saved answers.
DO $$
DECLARE fixed INT[];
BEGIN
  UPDATE exam_patterns SET marks_wrong = 1.0/3 WHERE marks_wrong = 0.33;
  UPDATE exam_patterns SET marks_wrong = 2.0/3 WHERE marks_wrong IN (0.66, 0.67);
  UPDATE exam_patterns SET marks_correct = 1.0/3 WHERE marks_correct = 0.33;
  WITH t AS (
    UPDATE tests SET marks_wrong = CASE WHEN marks_wrong = 0.33 THEN 1.0/3 ELSE 2.0/3 END
     WHERE marks_wrong IN (0.33, 0.66, 0.67) RETURNING id)
  SELECT array_agg(id) INTO fixed FROM t;
  IF fixed IS NOT NULL THEN
    UPDATE attempts a SET score = round(x.score, 2)
      FROM (SELECT r.attempt_id,
                   sum(CASE WHEN r.is_correct THEN t.marks_correct WHEN r.chosen_index IS NOT NULL THEN -t.marks_wrong ELSE 0 END) AS score
              FROM responses r JOIN attempts a2 ON a2.id = r.attempt_id JOIN tests t ON t.id = a2.test_id
             WHERE t.id = ANY(fixed) GROUP BY r.attempt_id) x
     WHERE a.id = x.attempt_id AND a.submitted_at IS NOT NULL;
  END IF;
END $$;

-- ── Centre feedback 3 (2 Dec 2026) ─────────────────────────────────────────
-- Short WhatsApp login links: …/go/<20 characters>, looked up here. The long
-- JWT links got cut short on iPhones ("jwt malformed").
CREATE TABLE IF NOT EXISTS magic_links (
  token           TEXT PRIMARY KEY,
  student_id      INT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  centre_id       INT NOT NULL REFERENCES centres(id) ON DELETE CASCADE,
  path            TEXT NOT NULL DEFAULT '/',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at      TIMESTAMPTZ NOT NULL,
  opened_count    INT NOT NULL DEFAULT 0,
  last_opened_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS magic_links_expiry ON magic_links (expires_at);

-- ── Profile + white-label branding (4 Dec 2026) ────────────────────────────
-- Each centre can upload its own logo (owner, Settings). It is shown after
-- login with "Powered by Waynur Competitive" under it; before login the app
-- shows only Waynur Competitive branding. Kept in its own table so centre
-- lists never load the image bytes.
CREATE TABLE IF NOT EXISTS centre_logos (
  centre_id   INT PRIMARY KEY REFERENCES centres(id) ON DELETE CASCADE,
  mime        TEXT NOT NULL CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp', 'image/svg+xml')),
  data        BYTEA NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Students may add an email on their profile (optional; login stays the mobile number).
ALTER TABLE students ADD COLUMN IF NOT EXISTS email TEXT;
