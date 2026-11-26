-- PT-03: flag a student (red flag, Admin alerted), remove (archive) a student, and the no-login monitor link.
ALTER TABLE students ADD COLUMN flagged_at TEXT;
ALTER TABLE students ADD COLUMN flagged_by INTEGER REFERENCES users(id);
ALTER TABLE students ADD COLUMN flag_note TEXT;
ALTER TABLE students ADD COLUMN archived_at TEXT;
ALTER TABLE students ADD COLUMN archived_by INTEGER REFERENCES users(id);
ALTER TABLE students ADD COLUMN archive_reason TEXT;
ALTER TABLE students ADD COLUMN monitor_token TEXT;
CREATE UNIQUE INDEX ux_students_monitor_token ON students (monitor_token) WHERE monitor_token IS NOT NULL;
