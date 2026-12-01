-- Class day 2: the teacher starts the class, confirms the family joined, says they are running late;
-- and a once-a-day setup check (camera, microphone, sound, internet, light). Only results are kept, never pictures or sound.
ALTER TABLE classes ADD COLUMN teacher_started_at TEXT;        -- 'YYYY-MM-DDTHH:MM' IST, first Start class
ALTER TABLE classes ADD COLUMN join_confirmed TEXT CHECK (join_confirmed IN ('yes', 'no'));
ALTER TABLE classes ADD COLUMN join_confirmed_at TEXT;
ALTER TABLE classes ADD COLUMN join_confirmed_by INTEGER REFERENCES users(id);
ALTER TABLE classes ADD COLUMN late_minutes INTEGER CHECK (late_minutes BETWEEN 1 AND 60);
ALTER TABLE classes ADD COLUMN late_at TEXT;

CREATE TABLE setup_checks (
  id          SERIAL PRIMARY KEY,
  teacher_id  INTEGER NOT NULL REFERENCES teachers(id),
  user_id     INTEGER REFERENCES users(id),
  day         TEXT NOT NULL,                       -- IST date
  checked_at  TEXT NOT NULL DEFAULT now_iso(),
  result      TEXT NOT NULL CHECK (result IN ('pass', 'tips', 'fail', 'skipped')),
  reason      TEXT,                                -- why it was skipped
  details     TEXT                                 -- JSON: camera, mic, speaker, mbps, ping_ms, light, face, battery, browser
);
CREATE INDEX ix_setup_checks_teacher_day ON setup_checks(teacher_id, day);
ALTER TABLE setup_checks ENABLE ROW LEVEL SECURITY;
