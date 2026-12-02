-- Offers and events for families (the Offers tab of the family login), added by the team in Settings → Offers & events.
-- A family can tap "I'm interested" on an event; the team sees the count and the families.
CREATE TABLE family_offers (
  id          SERIAL PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('offer', 'event', 'news')),
  title       TEXT NOT NULL,
  body        TEXT,
  event_at    TEXT,                       -- 'YYYY-MM-DDTHH:MM' IST, for events
  starts_on   TEXT,                       -- shown from (IST day); empty = now
  ends_on     TEXT,                       -- shown until (IST day); empty = no end
  link_url    TEXT,
  link_label  TEXT,
  audience    TEXT NOT NULL DEFAULT 'all' CHECK (audience IN ('all', 'active')),
  active      INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT now_iso(),
  updated_at  TEXT NOT NULL DEFAULT now_iso()
);
CREATE TABLE family_offer_interest (
  offer_id   INTEGER NOT NULL REFERENCES family_offers(id) ON DELETE CASCADE,
  family_id  INTEGER NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  at         TEXT NOT NULL DEFAULT now_iso(),
  PRIMARY KEY (offer_id, family_id)
);
ALTER TABLE family_offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE family_offer_interest ENABLE ROW LEVEL SECURITY;
