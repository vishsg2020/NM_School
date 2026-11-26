-- PT-03: Student Onboarding. A candidate follows one of three processes:
--   demo   = Demo requested (the existing pre-test: date/time in pretest_at, teacher, Meet link, result)
--   direct = Direct admission (admission date/time in target_at; the first class is an evaluation)
--   group  = Group demo suggested (inform the family by the date in target_at)
ALTER TABLE candidates ADD COLUMN onboarding TEXT NOT NULL DEFAULT 'demo' CHECK (onboarding IN ('demo', 'direct', 'group'));
ALTER TABLE candidates ADD COLUMN target_at TEXT;          -- direct: 'YYYY-MM-DDTHH:MM' IST; group: 'YYYY-MM-DD'
ALTER TABLE candidates ADD COLUMN address TEXT;
-- Manager's "Needs attention" steps, and the tele team's WhatsApp group.
ALTER TABLE candidates ADD COLUMN teacher_contacted_at TEXT;
ALTER TABLE candidates ADD COLUMN teacher_contacted_by INTEGER REFERENCES users(id);
ALTER TABLE candidates ADD COLUMN arranged_at TEXT;
ALTER TABLE candidates ADD COLUMN arranged_by INTEGER REFERENCES users(id);
ALTER TABLE candidates ADD COLUMN whatsapp_group_at TEXT;
ALTER TABLE candidates ADD COLUMN whatsapp_group_by INTEGER REFERENCES users(id);
ALTER TABLE candidates ADD COLUMN whatsapp_link TEXT;
ALTER TABLE candidates ADD COLUMN alerted_at TEXT;         -- when Admin and Manager were alerted (red)
ALTER TABLE candidates ADD COLUMN reminded_at TEXT;        -- group: when the sales rep was reminded on the inform-by date

ALTER TABLE candidates DROP CONSTRAINT candidates_status_check;
ALTER TABLE candidates ADD CONSTRAINT candidates_status_check
  CHECK (status IN ('Scheduled','Time Required','Needs Review','Completed','Cancelled','Follow-up','Direct Admission','Group Demo'));

-- Existing candidates already had their pre-test arranged; they never show as needing attention.
UPDATE candidates SET arranged_at = created_at;

-- Calls: "Pre Test Booked" is now "Demo requested".
UPDATE lead_calls SET response = 'Demo requested' WHERE response = 'Pre Test Booked';
