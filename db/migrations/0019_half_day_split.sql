-- Half-day leave: NM Office sends the time that splits the day (half_day_split, e.g. '13:00') with its leave feed.
-- Kept on each leave row and leave case, so a later change in NM Office never re-reads old leave differently.
-- NULL = the usual 13:00.
ALTER TABLE teacher_leave ADD COLUMN half_split TEXT;
ALTER TABLE leave_cases ADD COLUMN half_split TEXT;
