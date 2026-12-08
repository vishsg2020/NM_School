-- Teachers edit their own profile (My profile). Personal details save at once; changes to the photo, About, experience,
-- what they teach and the website card wait here for the Manager or Admin. One waiting change per part of the profile.
CREATE TABLE teacher_profile_requests (
  id          SERIAL PRIMARY KEY,
  teacher_id  INTEGER NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  section     TEXT NOT NULL CHECK (section IN ('about', 'teach', 'website', 'photo', 'web_photo')),
  changes     TEXT,                       -- JSON: the new values (only the fields that differ)
  before      TEXT,                       -- JSON: the values when the teacher asked
  file        BYTEA,                      -- a new photo
  file_mime   TEXT,
  status      TEXT NOT NULL DEFAULT 'Waiting' CHECK (status IN ('Waiting', 'Approved', 'Declined', 'Withdrawn')),
  note        TEXT,                       -- the Manager's note (needed to decline)
  asked_by    INTEGER REFERENCES users(id),
  decided_by  INTEGER REFERENCES users(id),
  decided_at  TEXT,
  created_at  TEXT NOT NULL DEFAULT now_iso()
);
CREATE UNIQUE INDEX teacher_profile_requests_one_waiting ON teacher_profile_requests (teacher_id, section) WHERE status = 'Waiting';
ALTER TABLE teacher_profile_requests ENABLE ROW LEVEL SECURITY;
