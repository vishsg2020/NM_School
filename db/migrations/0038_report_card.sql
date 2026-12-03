-- Report card with the post-test: the teacher rates the student (1–5 stars per skill), writes strengths and what to
-- work on next and recommends the next step. The family sees it only after the Manager approves; the approved copy is
-- kept apart, so an edit after approval waits for approval again while the family keeps seeing the approved one.
ALTER TABLE post_tests ADD COLUMN ratings TEXT;              -- JSON {"speaking":4,"listening":5,...}
ALTER TABLE post_tests ADD COLUMN strengths TEXT;
ALTER TABLE post_tests ADD COLUMN work_next TEXT;
ALTER TABLE post_tests ADD COLUMN next_step TEXT;
ALTER TABLE post_tests ADD COLUMN card_status TEXT CHECK (card_status IS NULL OR card_status IN ('waiting', 'approved'));
ALTER TABLE post_tests ADD COLUMN card_shared TEXT;          -- JSON: the approved copy the family sees
ALTER TABLE post_tests ADD COLUMN approved_at TEXT;
ALTER TABLE post_tests ADD COLUMN approved_by INTEGER REFERENCES users(id);
-- The demo (pre-test) can rate the same skills, so the report card shows the progress.
ALTER TABLE pretest_results ADD COLUMN ratings TEXT;
