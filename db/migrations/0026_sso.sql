-- Single sign-in with NM Office, and sign-ins that last while they are used (30 days without use ends them).
-- last_used_at: when the sign-in was last renewed (at most once an hour).
-- nm_*: only for sign-ins that came from NM Office: its session, when it ends, when the app last checked it and how often to check.
ALTER TABLE sessions ADD COLUMN last_used_at TEXT;
ALTER TABLE sessions ADD COLUMN nm_session_id TEXT;
ALTER TABLE sessions ADD COLUMN nm_expires_at TEXT;
ALTER TABLE sessions ADD COLUMN nm_checked_at TEXT;
ALTER TABLE sessions ADD COLUMN nm_check_after INTEGER;
