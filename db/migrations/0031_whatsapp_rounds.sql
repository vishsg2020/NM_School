-- WhatsApp to many families, one by one: what was done for each family in a round (Opened or Skipped), kept on the
-- student or the lead, so nobody gets the same kind of message twice by mistake within 30 days.
-- The app sends nothing itself: Opened means WhatsApp was opened with the message typed in.
CREATE TABLE wa_sends (
  id          SERIAL PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('event', 'renewal', 'after_course', 'fees', 'own')),
  student_id  INTEGER REFERENCES students(id) ON DELETE CASCADE,
  lead_id     INTEGER REFERENCES leads(id) ON DELETE CASCADE,
  outcome     TEXT NOT NULL CHECK (outcome IN ('Opened', 'Skipped')),
  list        TEXT,                                   -- where the round started ('finishing', 'events', 'later', …)
  by_user     INTEGER REFERENCES users(id),
  at          TEXT NOT NULL DEFAULT now_iso(),
  CHECK ((student_id IS NULL) <> (lead_id IS NULL))
);
CREATE INDEX ix_wa_sends_student ON wa_sends(student_id, kind, at);
CREATE INDEX ix_wa_sends_lead ON wa_sends(lead_id, kind, at);
ALTER TABLE wa_sends ENABLE ROW LEVEL SECURITY;
