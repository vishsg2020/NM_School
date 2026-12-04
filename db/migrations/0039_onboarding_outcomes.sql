-- Onboarding outcomes: what happened when a demo didn't take place, or the family is not ready yet, or after a group
-- demo webinar. Every "Call again on" (from a demo that didn't happen, a family still deciding, or the demo result) makes
-- the same reminder for the sales rep. "Not interested" cancels the candidate with a reason (Edit can reopen it).
ALTER TABLE candidates ADD COLUMN call_again_at TEXT;      -- 'YYYY-MM-DD' or 'YYYY-MM-DDTHH:MM' IST
ALTER TABLE candidates ADD COLUMN call_reminded_at TEXT;   -- when the sales rep was reminded (once per date)
ALTER TABLE candidates ADD COLUMN outcome TEXT
  CHECK (outcome IS NULL OR outcome IN ('call_again', 'park', 'not_interested', 'other', 'rebooked', 'to_direct', 'to_demo', 'ready'));
ALTER TABLE candidates ADD COLUMN outcome_reason TEXT;
ALTER TABLE candidates ADD COLUMN outcome_note TEXT;
ALTER TABLE candidates ADD COLUMN outcome_at TEXT;
ALTER TABLE candidates ADD COLUMN outcome_by INTEGER REFERENCES users(id);
CREATE INDEX ix_cand_call_again ON candidates (call_again_at) WHERE call_again_at IS NOT NULL AND call_reminded_at IS NULL;
-- Calls: the child's name and the parent's name are asked separately (leads.name is the child's name).
ALTER TABLE leads ADD COLUMN parent_name TEXT;
