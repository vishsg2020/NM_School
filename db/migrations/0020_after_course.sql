-- After the course: a family can ask to hear about Nalla Malayalam events and workshops (and how), and staff can
-- note that the family joined the WhatsApp community. The course-complete message records when it was sent.
ALTER TABLE students ADD COLUMN events_optin TEXT CHECK (events_optin IS NULL OR events_optin IN ('yes', 'no'));
ALTER TABLE students ADD COLUMN events_channels TEXT;      -- 'whatsapp,email,call'
ALTER TABLE students ADD COLUMN events_email TEXT;
ALTER TABLE students ADD COLUMN events_at TEXT;
ALTER TABLE students ADD COLUMN community_joined_at TEXT;
ALTER TABLE students ADD COLUMN community_by INTEGER REFERENCES users(id);
ALTER TABLE enrollments ADD COLUMN complete_msg_at TEXT;
ALTER TABLE enrollments ADD COLUMN complete_msg_by INTEGER REFERENCES users(id);
