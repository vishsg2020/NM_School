-- Awards: spot awards, Star of the month and Teacher of the quarter (given by the Manager/Admin, with an amount), the automatic
-- renewal award to a teacher, and parent appreciation badges (no money; the Manager can turn one into a paid spot award).
CREATE TABLE awards (
  id             SERIAL PRIMARY KEY,
  kind           TEXT NOT NULL CHECK (kind IN ('spot', 'star_month', 'teacher_quarter', 'renewal', 'parent_badge')),
  user_id        INTEGER REFERENCES users(id),
  teacher_id     INTEGER REFERENCES teachers(id),
  amount         INTEGER NOT NULL DEFAULT 0 CHECK (amount >= 0),
  reason         TEXT,
  badges         TEXT,                               -- parent badges, comma separated
  family_id      INTEGER REFERENCES families(id) ON DELETE SET NULL,
  student_id     INTEGER REFERENCES students(id) ON DELETE SET NULL,
  enrollment_id  INTEGER REFERENCES enrollments(id) ON DELETE SET NULL,
  from_award_id  INTEGER REFERENCES awards(id) ON DELETE SET NULL,  -- a paid spot award made from a parent badge
  given_by       INTEGER REFERENCES users(id),
  month          TEXT NOT NULL,                      -- 'YYYY-MM' (IST) it counts in
  seen_at        TEXT,
  created_at     TEXT NOT NULL DEFAULT now_iso(),
  CHECK (user_id IS NOT NULL OR teacher_id IS NOT NULL)
);
CREATE INDEX awards_month ON awards (month);
CREATE UNIQUE INDEX awards_renewal_once ON awards (enrollment_id) WHERE kind = 'renewal';
CREATE UNIQUE INDEX awards_badge_once ON awards (family_id, teacher_id, month) WHERE kind = 'parent_badge';
CREATE UNIQUE INDEX awards_paid_once ON awards (from_award_id) WHERE from_award_id IS NOT NULL;

-- Parents rate the team: the salesperson who helped them join and the Project Manager who looks after their classes.
CREATE TABLE team_ratings (
  id          SERIAL PRIMARY KEY,
  family_id   INTEGER NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  student_id  INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  role        TEXT NOT NULL CHECK (role IN ('sales', 'pm')),
  stars       INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
  comment     TEXT,
  created_at  TEXT NOT NULL DEFAULT now_iso(),
  updated_at  TEXT NOT NULL DEFAULT now_iso(),
  UNIQUE (family_id, student_id, role)
);
ALTER TABLE awards ENABLE ROW LEVEL SECURITY;
ALTER TABLE team_ratings ENABLE ROW LEVEL SECURITY;
