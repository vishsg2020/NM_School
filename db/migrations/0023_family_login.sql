-- Family login: one login per family (the parent's WhatsApp number). No password: the team sends a link that carries a
-- one-time sign-in code; the family types their WhatsApp number to use it.
CREATE TABLE families (
  id             SERIAL PRIMARY KEY,
  phone          TEXT NOT NULL,
  phone_norm     TEXT NOT NULL UNIQUE,
  created_at     TEXT NOT NULL DEFAULT now_iso(),
  last_login_at  TEXT
);
CREATE TABLE family_codes (
  id          SERIAL PRIMARY KEY,
  family_id   INTEGER NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  code_hash   TEXT NOT NULL UNIQUE,
  expires_at  TEXT NOT NULL,
  used_at     TEXT,
  tries       INTEGER NOT NULL DEFAULT 0,
  created_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT now_iso()
);
CREATE TABLE family_sessions (
  token_hash  TEXT PRIMARY KEY,
  family_id   INTEGER NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  created_at  TEXT NOT NULL DEFAULT now_iso(),
  expires_at  TEXT NOT NULL
);
CREATE INDEX ix_family_sessions_family ON family_sessions(family_id);
ALTER TABLE families ENABLE ROW LEVEL SECURITY;
ALTER TABLE family_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE family_sessions ENABLE ROW LEVEL SECURITY;

-- Registration form (after admission): what the family adds.
ALTER TABLE students ADD COLUMN dob TEXT;
ALTER TABLE students ADD COLUMN ml_home TEXT CHECK (ml_home IS NULL OR ml_home IN ('Speaks well','Speaks a little','Understands, doesn''t speak','None'));
ALTER TABLE students ADD COLUMN instagram TEXT;
ALTER TABLE students ADD COLUMN photo_consent INTEGER CHECK (photo_consent IN (0,1));
ALTER TABLE students ADD COLUMN registered_at TEXT;
ALTER TABLE students ADD COLUMN terms_accepted_at TEXT;

-- Families add the photo and rate a class themselves, so these are not always a staff user.
ALTER TABLE pretest_files ALTER COLUMN uploaded_by DROP NOT NULL;
ALTER TABLE feedback ALTER COLUMN created_by DROP NOT NULL;
