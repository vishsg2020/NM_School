-- Dec 2026: Sales ask the Admin to correct a fee (this fee only, or the whole course fee); the Admin approves or declines.
CREATE TABLE fee_change_requests (
  id            SERIAL PRIMARY KEY,
  payment_id    integer REFERENCES payments(id) ON DELETE SET NULL,
  enrollment_id integer NOT NULL REFERENCES enrollments(id) ON DELETE CASCADE,
  scope         text NOT NULL CHECK (scope IN ('fee', 'course')),
  old_amount    integer,
  new_amount    integer,
  old_total     integer NOT NULL,
  new_total     integer NOT NULL,
  reason        text NOT NULL,
  status        text NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Approved', 'Declined', 'Withdrawn')),
  requested_by  integer REFERENCES users(id) ON DELETE SET NULL,
  requested_at  text NOT NULL DEFAULT now_iso(),
  decided_by    integer REFERENCES users(id) ON DELETE SET NULL,
  decided_at    text,
  approved_amount integer,
  decision_note text
);
-- One open request per fee (and per course for course-fee requests).
CREATE UNIQUE INDEX ux_fee_change_open_payment ON fee_change_requests(payment_id) WHERE status = 'Pending' AND payment_id IS NOT NULL;
CREATE INDEX ix_fee_change_enrollment ON fee_change_requests(enrollment_id);
CREATE INDEX ix_fee_change_status ON fee_change_requests(status);
ALTER TABLE fee_change_requests ENABLE ROW LEVEL SECURITY;
