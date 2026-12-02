-- Push notifications to phones and computers (Web Push). An owner is 'u:<user id>' (staff) or 'f:<family id>' (a family).
CREATE TABLE push_devices (
  id          SERIAL PRIMARY KEY,
  owner       TEXT NOT NULL,
  endpoint    TEXT NOT NULL UNIQUE,
  p256dh      TEXT NOT NULL,
  auth        TEXT NOT NULL,
  label       TEXT,                       -- 'Android phone', 'iPhone', 'Mac computer'…
  created_at  TEXT NOT NULL DEFAULT now_iso(),
  last_ok_at  TEXT
);
CREATE INDEX ix_push_devices_owner ON push_devices(owner);

-- Kinds a person switched off (everything is on by default).
CREATE TABLE push_off (
  owner  TEXT NOT NULL,
  kind   TEXT NOT NULL,
  PRIMARY KEY (owner, kind)
);

-- Waiting to be sent (written in the same transaction as the event; sent right after, or by the 5-minute job).
CREATE TABLE push_queue (
  id          SERIAL PRIMARY KEY,
  owner       TEXT NOT NULL,
  kind        TEXT NOT NULL,
  title       TEXT NOT NULL,
  body        TEXT,
  url         TEXT,
  tag         TEXT,
  ttl         INTEGER NOT NULL DEFAULT 3600,
  created_at  TEXT NOT NULL DEFAULT now_iso()
);

-- Timed pushes already sent (class reminders), so nobody gets the same one twice.
CREATE TABLE push_sent (
  key      TEXT PRIMARY KEY,
  sent_at  TEXT NOT NULL DEFAULT now_iso()
);

ALTER TABLE push_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE push_off ENABLE ROW LEVEL SECURITY;
ALTER TABLE push_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE push_sent ENABLE ROW LEVEL SECURITY;
