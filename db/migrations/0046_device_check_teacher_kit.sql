-- Family device check: a link the family opens on the device the student will use for class (camera, microphone, sound,
-- internet, device, headphones). Nothing is recorded; only the results are kept. One link per candidate.
CREATE TABLE family_device_checks (
  id           SERIAL PRIMARY KEY,
  candidate_id INTEGER NOT NULL UNIQUE REFERENCES candidates(id) ON DELETE CASCADE,
  token        TEXT NOT NULL UNIQUE,
  created_by   INTEGER REFERENCES users(id),
  created_at   TEXT NOT NULL DEFAULT now_iso(),
  sent_at      TEXT,
  done_at      TEXT,
  result       TEXT CHECK (result IN ('pass', 'tips', 'fail')),
  details      TEXT                                  -- JSON: each check's state and text
);
ALTER TABLE family_device_checks ENABLE ROW LEVEL SECURITY;

-- Teacher kit: learning aids by level (a file or a link), picked by the Academy or suggested by a teacher.
CREATE TABLE learning_aids (
  id           SERIAL PRIMARY KEY,
  title        TEXT NOT NULL,
  description  TEXT,
  levels       TEXT NOT NULL DEFAULT '',             -- comma list of levels; empty = all levels
  lessons      TEXT,                                 -- e.g. "lessons 1-3"
  url          TEXT,                                 -- a link (YouTube, Drive …), or
  file         BYTEA,                                -- an uploaded file
  file_mime    TEXT,
  file_name    TEXT,
  status       TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Suggested', 'Declined', 'Archived')),
  suggested_by INTEGER REFERENCES teachers(id) ON DELETE SET NULL,
  note         TEXT,                                 -- the Manager's note on a declined suggestion
  created_by   INTEGER REFERENCES users(id),
  created_at   TEXT NOT NULL DEFAULT now_iso(),
  updated_at   TEXT NOT NULL DEFAULT now_iso(),
  CHECK (url IS NOT NULL OR file IS NOT NULL)
);
ALTER TABLE learning_aids ENABLE ROW LEVEL SECURITY;

-- The Academy's own Meet background and logo for teachers (when replaced; otherwise the built-in ones are used).
CREATE TABLE kit_files (
  kind        TEXT PRIMARY KEY CHECK (kind IN ('background', 'logo')),
  file        BYTEA NOT NULL,
  file_mime   TEXT NOT NULL,
  updated_by  INTEGER REFERENCES users(id),
  updated_at  TEXT NOT NULL DEFAULT now_iso()
);
ALTER TABLE kit_files ENABLE ROW LEVEL SECURITY;

-- Onboarding checklist for a new teacher: the steps ticked by hand (automatic steps are worked out from the record).
CREATE TABLE teacher_onboarding_ticks (
  teacher_id  INTEGER NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  step_id     TEXT NOT NULL,
  done_by     INTEGER REFERENCES users(id),
  done_at     TEXT NOT NULL DEFAULT now_iso(),
  PRIMARY KEY (teacher_id, step_id)
);
ALTER TABLE teacher_onboarding_ticks ENABLE ROW LEVEL SECURITY;
