-- Well-wishers: our happiest families. The team adds a student's family with labels (ready for a testimonial, real
-- events, supporting Nalla Malayalam, referring friends, or the Admin's own labels in app_settings 'ww_labels').
-- Teachers can suggest a "happy family"; the Manager adds or declines. Things to share (an event from Offers & events,
-- or news the team adds) go to the well-wishers one by one by WhatsApp or a call, and each contact is kept.
CREATE TABLE well_wishers (
  student_id  INTEGER PRIMARY KEY REFERENCES students(id) ON DELETE CASCADE,
  labels      TEXT NOT NULL DEFAULT '',          -- 'testimonial,events,support,refer'
  note        TEXT,
  added_by    INTEGER REFERENCES users(id),
  added_at    TEXT NOT NULL DEFAULT now_iso(),
  updated_at  TEXT NOT NULL DEFAULT now_iso()
);

CREATE TABLE well_wisher_suggestions (
  id          SERIAL PRIMARY KEY,
  student_id  INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  teacher_id  INTEGER REFERENCES teachers(id),
  by_user     INTEGER REFERENCES users(id),
  note        TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'Waiting' CHECK (status IN ('Waiting', 'Added', 'Declined')),
  decided_by  INTEGER REFERENCES users(id),
  decided_at  TEXT,
  created_at  TEXT NOT NULL DEFAULT now_iso()
);
CREATE UNIQUE INDEX ux_ww_suggest_waiting ON well_wisher_suggestions(student_id) WHERE status = 'Waiting';

CREATE TABLE ww_shares (
  id          SERIAL PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('event', 'news', 'other')),
  title       TEXT NOT NULL,
  message     TEXT NOT NULL,
  event_at    TEXT,                               -- 'YYYY-MM-DDTHH:MM' IST, for events
  audience    TEXT NOT NULL DEFAULT 'all',        -- 'all' or a label key
  offer_id    INTEGER UNIQUE REFERENCES family_offers(id) ON DELETE SET NULL,
  created_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT now_iso(),
  closed_at   TEXT,
  closed_by   INTEGER REFERENCES users(id)
);

CREATE TABLE ww_share_contacts (
  share_id    INTEGER NOT NULL REFERENCES ww_shares(id) ON DELETE CASCADE,
  student_id  INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  outcome     TEXT NOT NULL CHECK (outcome IN ('WhatsApp', 'Called', 'Skipped')),
  note        TEXT,
  by_user     INTEGER REFERENCES users(id),
  at          TEXT NOT NULL DEFAULT now_iso(),
  PRIMARY KEY (share_id, student_id)
);
CREATE INDEX ix_ww_contacts_student ON ww_share_contacts(student_id, at);

ALTER TABLE well_wishers ENABLE ROW LEVEL SECURITY;
ALTER TABLE well_wisher_suggestions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ww_shares ENABLE ROW LEVEL SECURITY;
ALTER TABLE ww_share_contacts ENABLE ROW LEVEL SECURITY;
