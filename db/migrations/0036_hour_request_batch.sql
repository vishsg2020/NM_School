-- A teacher's hour change can cover several days at once (e.g. add 7–8 AM on Mon–Fri): the rows share a batch and the
-- Manager approves or declines them together.
ALTER TABLE teacher_hour_requests ADD COLUMN batch TEXT;
CREATE INDEX ix_hour_requests_batch ON teacher_hour_requests (batch);
