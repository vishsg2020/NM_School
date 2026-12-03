-- Teacher registration: the Manager adds a teacher with just a name and WhatsApp number and sends a link with a code;
-- the teacher fills in the rest (about, teaching, hours, website panel, ID proof, login). After registering they wait in
-- Pipeline until the Manager starts them teaching. Also: teachers' suggestions, and requests to add or remove hours.
ALTER TABLE teachers ADD COLUMN dob TEXT;
ALTER TABLE teachers ADD COLUMN location TEXT;
ALTER TABLE teachers ADD COLUMN time_zone TEXT;
ALTER TABLE teachers ADD COLUMN address TEXT;
ALTER TABLE teachers ADD COLUMN qualifications TEXT;
ALTER TABLE teachers ADD COLUMN experience TEXT;
ALTER TABLE teachers ADD COLUMN ages TEXT;                 -- comma list: '4–7', '8–12', '13–17', 'Adults'
ALTER TABLE teachers ADD COLUMN languages TEXT;            -- comma list of languages they can explain in
ALTER TABLE teachers ADD COLUMN classes_per_day TEXT;
-- For the teachers panel on nallamalayalam.in (shown only when the teacher agrees and the Manager approves).
ALTER TABLE teachers ADD COLUMN display_name TEXT;
ALTER TABLE teachers ADD COLUMN name_ml TEXT;
ALTER TABLE teachers ADD COLUMN web_bio TEXT;
ALTER TABLE teachers ADD COLUMN specialities TEXT;
ALTER TABLE teachers ADD COLUMN motto_ml TEXT;
ALTER TABLE teachers ADD COLUMN favourite_work TEXT;
ALTER TABLE teachers ADD COLUMN web_photo BYTEA;
ALTER TABLE teachers ADD COLUMN web_photo_mime TEXT CHECK (web_photo_mime IS NULL OR web_photo_mime IN ('image/jpeg', 'image/png', 'image/webp'));
ALTER TABLE teachers ADD COLUMN show_on_website INTEGER NOT NULL DEFAULT 0 CHECK (show_on_website IN (0, 1));
ALTER TABLE teachers ADD COLUMN website_approved INTEGER NOT NULL DEFAULT 0 CHECK (website_approved IN (0, 1));
-- ID proof: seen only by the Manager and Admin.
ALTER TABLE teachers ADD COLUMN id_proof BYTEA;
ALTER TABLE teachers ADD COLUMN id_proof_mime TEXT CHECK (id_proof_mime IS NULL OR id_proof_mime IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf'));
ALTER TABLE teachers ADD COLUMN id_proof_name TEXT;
ALTER TABLE teachers ADD COLUMN registered_at TEXT;        -- when the teacher finished registration
ALTER TABLE teachers ADD COLUMN terms_at TEXT;
ALTER TABLE teachers ADD COLUMN parents_consent INTEGER NOT NULL DEFAULT 0 CHECK (parents_consent IN (0, 1));

-- One-time registration codes: valid for 7 days and until the teacher finishes; a newer code stops the older ones.
CREATE TABLE teacher_codes (
  id            SERIAL PRIMARY KEY,
  teacher_id    INTEGER NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  code_hash     TEXT NOT NULL UNIQUE,
  expires_at    TEXT NOT NULL,
  used_at       TEXT,                        -- registration finished
  opened_at     TEXT,                        -- first time the teacher got in with it
  tries         INTEGER NOT NULL DEFAULT 0,
  session_hash  TEXT,                        -- the teacher's registration session (cookie) while they fill it in
  created_by    INTEGER REFERENCES users(id),
  created_at    TEXT NOT NULL DEFAULT now_iso()
);
CREATE INDEX ix_teacher_codes_teacher ON teacher_codes (teacher_id);

CREATE TABLE teacher_suggestions (
  id          SERIAL PRIMARY KEY,
  teacher_id  INTEGER NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  topic       TEXT NOT NULL DEFAULT 'Other' CHECK (topic IN ('Classes & materials', 'Families', 'This app', 'Other')),
  body        TEXT NOT NULL,
  anonymous   INTEGER NOT NULL DEFAULT 0 CHECK (anonymous IN (0, 1)),   -- the Manager doesn't see who sent it
  source      TEXT NOT NULL DEFAULT 'app' CHECK (source IN ('app', 'registration')),
  status      TEXT NOT NULL DEFAULT 'New' CHECK (status IN ('New', 'Seen', 'Planned', 'Done', 'Not now')),
  reply       TEXT,
  replied_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT now_iso(),
  updated_at  TEXT NOT NULL DEFAULT now_iso()
);

CREATE TABLE teacher_hour_requests (
  id          SERIAL PRIMARY KEY,
  teacher_id  INTEGER NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('add', 'remove')),
  weekday     INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_time  TEXT NOT NULL,
  end_time    TEXT NOT NULL,
  reason      TEXT,
  status      TEXT NOT NULL DEFAULT 'Waiting' CHECK (status IN ('Waiting', 'Approved', 'Declined', 'Withdrawn')),
  note        TEXT,                          -- the Manager's note when deciding
  decided_by  INTEGER REFERENCES users(id),
  decided_at  TEXT,
  created_at  TEXT NOT NULL DEFAULT now_iso(),
  CHECK (start_time < end_time)
);
CREATE INDEX ix_hour_requests_open ON teacher_hour_requests (teacher_id) WHERE status = 'Waiting';

ALTER TABLE teacher_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE teacher_suggestions ENABLE ROW LEVEL SECURITY;
ALTER TABLE teacher_hour_requests ENABLE ROW LEVEL SECURITY;
