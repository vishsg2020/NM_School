-- Teacher registration: how many steps were saved, so opening the link again carries on where the teacher stopped.
ALTER TABLE teacher_codes ADD COLUMN steps_done INTEGER NOT NULL DEFAULT 0;
