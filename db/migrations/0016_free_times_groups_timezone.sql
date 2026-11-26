-- Round 1: Free class times, suggested groups, suggested teachers, family time zone.

-- What the family wants (asked on the first call): class days, time (IST), class mode, and where they live.
ALTER TABLE candidates ADD COLUMN pref_days TEXT CHECK (pref_days IS NULL OR pref_days ~ '^[0-6](,[0-6])*$');
ALTER TABLE candidates ADD COLUMN pref_time TEXT CHECK (pref_time IS NULL OR pref_time ~ '^[0-2][0-9]:[0-5][0-9]$');
ALTER TABLE candidates ADD COLUMN wanted_mode TEXT CHECK (wanted_mode IS NULL OR wanted_mode IN ('1:1', '3:1', '10:1'));
ALTER TABLE candidates ADD COLUMN family_tz TEXT;            -- IANA zone, e.g. 'Asia/Dubai'; NULL = India

-- Courses a teacher teaches (comma separated). NULL = all levels.
ALTER TABLE teachers ADD COLUMN levels TEXT;

-- A planned 3:1 group / 10:1 batch: waiting students put together with one teacher at one weekly time.
CREATE TABLE group_plans (
  id          SERIAL PRIMARY KEY,
  format      TEXT NOT NULL CHECK (format IN ('3:1', '10:1')),
  course      TEXT CHECK (course IS NULL OR course IN ('Starter','Reader','Writer','Malayalam Master')),
  teacher_id  INTEGER NOT NULL REFERENCES teachers(id),
  slot_days   TEXT NOT NULL CHECK (slot_days ~ '^[0-6](,[0-6])*$'),
  slot_time   TEXT NOT NULL,
  notes       TEXT,
  created_by  INTEGER NOT NULL REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT now_iso()
);
ALTER TABLE group_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE candidates ADD COLUMN group_plan_id INTEGER REFERENCES group_plans(id) ON DELETE SET NULL;
CREATE INDEX ix_cand_group_plan ON candidates(group_plan_id);

-- "Not a match": a suggested group (its exact set of candidates) that the Manager dismissed.
CREATE TABLE group_dismissals (
  key          TEXT PRIMARY KEY,                -- sorted candidate ids, e.g. '12,15,31'
  dismissed_by INTEGER NOT NULL REFERENCES users(id),
  dismissed_at TEXT NOT NULL DEFAULT now_iso()
);
ALTER TABLE group_dismissals ENABLE ROW LEVEL SECURITY;
