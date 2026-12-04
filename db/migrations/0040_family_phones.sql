-- Family sign-in on more than one phone: each signed-in phone is listed (a short device name), a signed-in family can
-- make a link for another phone, and the family types only the last 4 digits of their WhatsApp number.
ALTER TABLE family_sessions ADD COLUMN device TEXT;          -- 'iPhone', 'Android phone', 'Computer'…
ALTER TABLE family_sessions ADD COLUMN last_seen_at TEXT;
ALTER TABLE family_codes ADD COLUMN made_by_family INTEGER NOT NULL DEFAULT 0;
