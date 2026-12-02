-- Parent accounts: one record per family (the parent's WhatsApp number), kept for later use by NM Office and Books
-- (event news, book offers). Filled from the admission and the family's registration form, and kept up to date when the
-- family changes their details. Families who never signed in still get a record (created from their child's admission).
ALTER TABLE families ADD COLUMN parent_name TEXT;
ALTER TABLE families ADD COLUMN relationship TEXT;
ALTER TABLE families ADD COLUMN email TEXT;
ALTER TABLE families ADD COLUMN location TEXT;
ALTER TABLE families ADD COLUMN family_tz TEXT;
ALTER TABLE families ADD COLUMN address TEXT;
ALTER TABLE families ADD COLUMN events_optin TEXT;
ALTER TABLE families ADD COLUMN events_channels TEXT;
ALTER TABLE families ADD COLUMN updated_at TEXT;
