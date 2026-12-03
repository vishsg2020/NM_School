-- Teacher handover: when the teacher of a student changes (demo teacher → course teacher, a teacher change, a renewal
-- with another teacher), the old teacher writes a short note and taps Handed over, and the new teacher reads it and
-- taps Received. Until both have done that, Start class is locked for the new teacher. The Manager can remind either
-- side, or unlock Start class with a reason (kept in the history).
CREATE TABLE teacher_handovers (
  id              SERIAL PRIMARY KEY,
  enrollment_id   INTEGER NOT NULL REFERENCES enrollments(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL CHECK (kind IN ('demo', 'change', 'renewal')),
  from_teacher_id INTEGER NOT NULL REFERENCES teachers(id),
  to_teacher_id   INTEGER NOT NULL REFERENCES teachers(id),
  status          TEXT NOT NULL DEFAULT 'note' CHECK (status IN ('note', 'receipt', 'done', 'unlocked', 'replaced')),
  level           TEXT,                       -- the old teacher's note
  covered         TEXT,
  tips            TEXT,
  spoken          INTEGER NOT NULL DEFAULT 0 CHECK (spoken IN (0, 1)),
  handed_at       TEXT,
  handed_by       INTEGER REFERENCES users(id),
  received_at     TEXT,
  received_by     INTEGER REFERENCES users(id),
  question        TEXT,                       -- the new teacher's question (optional)
  unlocked_at     TEXT,
  unlocked_by     INTEGER REFERENCES users(id),
  unlock_reason   TEXT,
  reminded_at     TEXT,                       -- last reminder (the Manager's, or the automatic one the day before)
  auto_reminded   INTEGER NOT NULL DEFAULT 0 CHECK (auto_reminded IN (0, 1)),
  created_by      INTEGER REFERENCES users(id),
  created_at      TEXT NOT NULL DEFAULT now_iso()
);
CREATE INDEX ix_handovers_enrollment ON teacher_handovers (enrollment_id);
CREATE INDEX ix_handovers_open ON teacher_handovers (to_teacher_id) WHERE status IN ('note', 'receipt');
CREATE UNIQUE INDEX ux_handovers_open ON teacher_handovers (enrollment_id) WHERE status IN ('note', 'receipt');
ALTER TABLE teacher_handovers ENABLE ROW LEVEL SECURITY;
