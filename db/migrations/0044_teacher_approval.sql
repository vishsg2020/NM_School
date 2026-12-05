-- A Regular teacher on a course of 1-3 days a week needs the Admin's approval (Freelance teachers are for short weeks).
-- Until then the course is saved but no classes can be booked.
ALTER TABLE enrollments ADD COLUMN teacher_ok TEXT CHECK (teacher_ok IN ('waiting', 'approved'));
ALTER TABLE enrollments ADD COLUMN teacher_ok_asked_by INTEGER REFERENCES users(id);
ALTER TABLE enrollments ADD COLUMN teacher_ok_by INTEGER REFERENCES users(id);
ALTER TABLE enrollments ADD COLUMN teacher_ok_at TEXT;
