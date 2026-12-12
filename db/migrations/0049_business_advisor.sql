-- Business page (Admin, Dec 2026): what Nalla Malayalam Language Academy earns and spends each month, marketing and
-- sales figures, and the Advisor (built-in checks that suggest what to do, turned into plans and checked 30 days later).

-- Sales staff: a fixed monthly salary (Admin only), counted with the incentive.
ALTER TABLE users ADD COLUMN monthly_salary INTEGER CHECK (monthly_salary IS NULL OR monthly_salary >= 0);

-- Costs the Admin enters: ads by channel and other named costs. A repeating cost counts every month from `month`
-- until `stop_month` (that month and later are not counted).
CREATE TABLE business_costs (
  id          SERIAL PRIMARY KEY,
  month       TEXT NOT NULL CHECK (month ~ '^[0-9]{4}-[0-9]{2}$'),
  kind        TEXT NOT NULL CHECK (kind IN ('ads', 'other')),
  channel     TEXT,                    -- ads: 'meta' | 'google' | 'youtube' | 'other'
  name        TEXT,                    -- other: what it is
  amount      INTEGER NOT NULL CHECK (amount > 0),
  note        TEXT,
  repeats     INTEGER NOT NULL DEFAULT 0,
  stop_month  TEXT CHECK (stop_month IS NULL OR stop_month ~ '^[0-9]{4}-[0-9]{2}$'),
  created_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT now_iso(),
  updated_at  TEXT NOT NULL DEFAULT now_iso()
);
CREATE INDEX ix_business_costs_month ON business_costs(month);

-- Advisor: suggestions set aside ("Not now"), and plans made from suggestions.
CREATE TABLE advisor_dismissals (
  rule_key    TEXT PRIMARY KEY,
  until       TEXT NOT NULL,           -- 'YYYY-MM-DD': suggested again after this day
  reason      TEXT,
  by_user     INTEGER REFERENCES users(id),
  at          TEXT NOT NULL DEFAULT now_iso()
);
CREATE TABLE advisor_plans (
  id          SERIAL PRIMARY KEY,
  rule_key    TEXT,
  title       TEXT NOT NULL,
  why         TEXT,
  owner_id    INTEGER REFERENCES users(id),
  due         TEXT,                    -- 'YYYY-MM-DD'
  status      TEXT NOT NULL DEFAULT 'To do' CHECK (status IN ('To do', 'In progress', 'Done', 'Dropped')),
  note        TEXT,
  metric      TEXT,                    -- the figure checked after 30 days (a key of the Advisor's metrics)
  metric_label TEXT,
  better      TEXT CHECK (better IS NULL OR better IN ('up', 'down')),
  baseline    NUMERIC,
  result      NUMERIC,
  checked_at  TEXT,
  created_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT now_iso(),
  done_at     TEXT
);

ALTER TABLE business_costs ENABLE ROW LEVEL SECURITY;
ALTER TABLE advisor_dismissals ENABLE ROW LEVEL SECURITY;
ALTER TABLE advisor_plans ENABLE ROW LEVEL SECURITY;
