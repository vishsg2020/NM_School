-- Hot lead: a sales rep's mark for a lead very likely to join. Set or cleared on each positive call; "Not Interested" clears it.
ALTER TABLE leads ADD COLUMN hot INTEGER NOT NULL DEFAULT 0 CHECK (hot IN (0,1));
ALTER TABLE leads ADD COLUMN hot_at TEXT;
-- Teacher pipeline: freelance teachers checked and ready but not started. They stay inactive (out of every planner)
-- until "Start teaching".
ALTER TABLE teachers ADD COLUMN pipeline INTEGER NOT NULL DEFAULT 0 CHECK (pipeline IN (0,1));
ALTER TABLE teachers ADD COLUMN checked TEXT CHECK (checked IS NULL OR checked IN ('Not checked yet','Interview done','Demo class done'));
ALTER TABLE teachers ADD COLUMN can_teach TEXT;
