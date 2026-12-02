-- Graduation and post-test, per course level (Foundation, Reader, Writer, Malayalam Master).
-- A course is marked Graduated once all its classes are done or its end date has passed; then a post-test is
-- scheduled, or its result (score, level reached, notes, the paper) is added.
ALTER TABLE enrollments ADD COLUMN graduated_at TEXT;            -- 'YYYY-MM-DD' (IST day)
ALTER TABLE enrollments ADD COLUMN graduated_by INTEGER REFERENCES users(id);

CREATE TABLE post_tests (
  id             SERIAL PRIMARY KEY,
  enrollment_id  INTEGER NOT NULL UNIQUE REFERENCES enrollments(id) ON DELETE CASCADE,
  teacher_id     INTEGER REFERENCES teachers(id),
  scheduled_at   TEXT,                                           -- 'YYYY-MM-DDTHH:MM' IST, when planned
  status         TEXT NOT NULL DEFAULT 'Scheduled' CHECK (status IN ('Scheduled', 'Done')),
  done_on        TEXT,                                           -- 'YYYY-MM-DD'
  score          INTEGER CHECK (score IS NULL OR (score BETWEEN 0 AND 100)),
  level          TEXT CHECK (level IS NULL OR level IN ('Ready for the next level', 'Needs a few more classes', 'Course finished')),
  notes          TEXT,
  updated_by     INTEGER REFERENCES users(id),
  created_at     TEXT NOT NULL DEFAULT now_iso(),
  updated_at     TEXT NOT NULL DEFAULT now_iso()
);
ALTER TABLE post_tests ENABLE ROW LEVEL SECURITY;

-- The post-test paper or photo is kept with the other files (kind 'post_test').
ALTER TABLE pretest_files ADD COLUMN post_test_id INTEGER REFERENCES post_tests(id) ON DELETE CASCADE;
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT con.conname FROM pg_constraint con JOIN pg_class rel ON rel.oid = con.conrelid
    WHERE rel.relname = 'pretest_files' AND rel.relnamespace = current_schema()::regnamespace AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) LIKE '%kind%'
  LOOP EXECUTE format('ALTER TABLE pretest_files DROP CONSTRAINT %I', r.conname); END LOOP;
END $$;
ALTER TABLE pretest_files ADD CONSTRAINT pretest_files_kind_check CHECK (kind IN ('test_paper', 'student_photo', 'id_proof', 'post_test'));
