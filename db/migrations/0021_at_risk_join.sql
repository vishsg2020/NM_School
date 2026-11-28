-- At-risk students: "Called the family" keeps a note and hides the student for 14 days unless a new sign appears.
ALTER TABLE students ADD COLUMN risk_checked_at TEXT;
ALTER TABLE students ADD COLUMN risk_check_note TEXT;
ALTER TABLE students ADD COLUMN risk_checked_by INTEGER REFERENCES users(id);
ALTER TABLE students ADD COLUMN risk_signs TEXT;          -- the signs seen when the family was called, e.g. 'misses,fee'
-- Join tracking: when the family taps "Join class" on their student page (IST 'YYYY-MM-DDTHH:MM').
ALTER TABLE classes ADD COLUMN family_joined_at TEXT;
