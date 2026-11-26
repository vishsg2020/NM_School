-- Round 2: teacher leave (families choose substitute or move), academy holidays, Meet links for regular classes,
-- and a read-only copy of leave and holidays from NM Office (when NM_OFFICE_URL is set).

-- Holidays. source 'school' = added here; 'nm_office' = copy from NM Office (replaced on each sync).
CREATE TABLE holidays (
  id         SERIAL PRIMARY KEY,
  date       TEXT NOT NULL CHECK (date ~ '^\d{4}-\d{2}-\d{2}$'),
  name       TEXT NOT NULL,
  source     TEXT NOT NULL DEFAULT 'school' CHECK (source IN ('school', 'nm_office')),
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT now_iso(),
  UNIQUE (date, source)
);
ALTER TABLE holidays ENABLE ROW LEVEL SECURITY;

-- What the academy does on a holiday date (kept apart from the synced copy so a sync never loses it).
-- closed + move: classes that day move to the end of each course; closed + cancel: no make-up; open: classes run.
CREATE TABLE holiday_decisions (
  date        TEXT PRIMARY KEY,
  decision    TEXT NOT NULL CHECK (decision IN ('closed', 'open')),
  handling    TEXT CHECK (handling IN ('move', 'cancel')),
  classes     INTEGER NOT NULL DEFAULT 0,          -- classes moved or cancelled when it was applied
  decided_by  INTEGER REFERENCES users(id),
  decided_at  TEXT NOT NULL DEFAULT now_iso(),
  CHECK (decision = 'open' OR handling IS NOT NULL)
);
ALTER TABLE holiday_decisions ENABLE ROW LEVEL SECURITY;

-- Teacher leave. source 'nm_office' rows are a copy (replaced on each sync); office_id is NM Office's id.
CREATE TABLE teacher_leave (
  id          SERIAL PRIMARY KEY,
  teacher_id  INTEGER NOT NULL REFERENCES teachers(id),
  date_from   TEXT NOT NULL,
  date_to     TEXT NOT NULL,
  day_part    TEXT NOT NULL DEFAULT 'full' CHECK (day_part IN ('full', 'first_half', 'second_half')),
  kind        TEXT NOT NULL DEFAULT 'leave' CHECK (kind IN ('leave', 'unavailable')),
  status      TEXT NOT NULL DEFAULT 'approved' CHECK (status IN ('approved', 'pending')),
  reason      TEXT,
  source      TEXT NOT NULL DEFAULT 'school' CHECK (source IN ('school', 'nm_office')),
  office_id   INTEGER,
  created_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT now_iso(),
  CHECK (date_from <= date_to)
);
CREATE INDEX ix_teacher_leave_t ON teacher_leave(teacher_id, date_from);
ALTER TABLE teacher_leave ENABLE ROW LEVEL SECURITY;

-- Handling one leave: which classes it hits and what each family chose.
CREATE TABLE leave_cases (
  id             SERIAL PRIMARY KEY,
  teacher_id     INTEGER NOT NULL REFERENCES teachers(id),
  date_from      TEXT NOT NULL,
  date_to        TEXT NOT NULL,
  day_part       TEXT NOT NULL DEFAULT 'full',
  source         TEXT NOT NULL DEFAULT 'school' CHECK (source IN ('school', 'nm_office')),
  leave_id       INTEGER REFERENCES teacher_leave(id) ON DELETE SET NULL,   -- school leave
  office_id      INTEGER,                                                  -- NM Office leave
  default_action TEXT NOT NULL DEFAULT 'substitute' CHECK (default_action IN ('substitute', 'move')),
  status         TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'changed', 'cancelled')),
  change_note    TEXT,
  created_by     INTEGER REFERENCES users(id),
  created_at     TEXT NOT NULL DEFAULT now_iso()
);
ALTER TABLE leave_cases ENABLE ROW LEVEL SECURITY;

-- One row per student (1:1) or per group session (3:1 / 10:1, decided by the Manager, no link).
CREATE TABLE leave_choices (
  id             SERIAL PRIMARY KEY,
  case_id        INTEGER NOT NULL REFERENCES leave_cases(id) ON DELETE CASCADE,
  enrollment_id  INTEGER REFERENCES enrollments(id),
  is_group       INTEGER NOT NULL DEFAULT 0 CHECK (is_group IN (0, 1)),
  label          TEXT NOT NULL,
  class_ids      TEXT NOT NULL,                 -- comma separated
  first_at       TEXT NOT NULL,                 -- first affected class 'YYYY-MM-DDTHH:MM'
  substitute_id  INTEGER REFERENCES teachers(id),
  token          TEXT UNIQUE,
  pin_fails      INTEGER NOT NULL DEFAULT 0,
  answer         TEXT CHECK (answer IN ('substitute', 'move', 'cancel')),
  answered_by    TEXT CHECK (answered_by IN ('family', 'manager', 'default')),
  answered_at    TEXT,
  result_note    TEXT
);
CREATE INDEX ix_leave_choices_case ON leave_choices(case_id);
ALTER TABLE leave_choices ENABLE ROW LEVEL SECURITY;

-- Classes moved or lost because of leave or a holiday (status Cancelled). 'leave' and 'holiday' moves add a class at
-- the end of the course; 'lost' is a holiday class cancelled without make-up.
ALTER TABLE classes ADD COLUMN moved_for TEXT CHECK (moved_for IS NULL OR moved_for IN ('leave', 'holiday', 'lost'));
ALTER TABLE classes ADD COLUMN makeup_of INTEGER REFERENCES classes(id);  -- the class this one replaces

-- Google Meet link for a course (a 3:1 / 10:1 group shares one).
ALTER TABLE enrollments ADD COLUMN meet_link TEXT;
ALTER TABLE enrollments ADD COLUMN meet_event_id TEXT;
