-- Royalty (rates live in app_settings), fee targets per sales rep, and pausing / restarting / terminating a course (ST-07).

-- Monthly fees-collected target (₹) next to the admissions target.
ALTER TABLE rep_targets ADD COLUMN fee_target INTEGER CHECK (fee_target IS NULL OR fee_target >= 0);

-- A course can be Terminated (closed early); a Pending fee of a terminated course can be Waived.
ALTER TABLE enrollments DROP CONSTRAINT enrollments_status_check;
ALTER TABLE enrollments ADD CONSTRAINT enrollments_status_check
  CHECK (status IN ('Active', 'Upcoming', 'Completed', 'Paused', 'Cancelled', 'Terminated'));
ALTER TABLE enrollments ADD COLUMN terminated_on TEXT;
ALTER TABLE enrollments ADD COLUMN termination_reason TEXT;
ALTER TABLE payments DROP CONSTRAINT payments_status_check;
ALTER TABLE payments ADD CONSTRAINT payments_status_check CHECK (status IN ('Paid', 'Pending', 'Waived'));

-- Pause periods: from paused_from until restarted_on (NULL while still paused).
CREATE TABLE enrollment_pauses (
  id            SERIAL PRIMARY KEY,
  enrollment_id INTEGER NOT NULL REFERENCES enrollments(id) ON DELETE CASCADE,
  paused_from   TEXT NOT NULL,
  restarted_on  TEXT,
  reason        TEXT NOT NULL,
  paused_by     INTEGER REFERENCES users(id),
  restarted_by  INTEGER REFERENCES users(id),
  created_at    TEXT NOT NULL DEFAULT now_iso(),
  CHECK (restarted_on IS NULL OR restarted_on >= paused_from)
);
CREATE INDEX ix_enrollment_pauses ON enrollment_pauses(enrollment_id, id);
CREATE UNIQUE INDEX ux_enrollment_pause_open ON enrollment_pauses(enrollment_id) WHERE restarted_on IS NULL;
ALTER TABLE enrollment_pauses ENABLE ROW LEVEL SECURITY;
