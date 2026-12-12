-- Dec 2026: the Monitor (progress) page is on for every student and shows in the family app; the Manager can still
-- switch it off for one family (monitor_off keeps it off). The class WhatsApp group is the family group link already
-- kept on the candidate (candidates.whatsapp_link).
-- Fee follow-ups record when and how the family was followed up and where things stand.
ALTER TABLE students ADD COLUMN monitor_off INTEGER NOT NULL DEFAULT 0;

UPDATE students SET monitor_token = md5(random()::text || id::text || clock_timestamp()::text) || substr(md5(random()::text), 1, 8)
  WHERE monitor_token IS NULL AND archived_at IS NULL;

ALTER TABLE payment_followups ADD COLUMN contacted_on TEXT;     -- 'YYYY-MM-DD'
ALTER TABLE payment_followups ADD COLUMN follow_status TEXT;    -- Promised to pay, Asked for more time, ...
ALTER TABLE payment_followups ADD COLUMN follow_how TEXT CHECK (follow_how IS NULL OR follow_how IN ('call', 'whatsapp', 'class'));

-- Sales: their own students (view) and chasing fees, unless the Admin has set these already.
UPDATE app_settings SET value = jsonb_set(jsonb_set(value::jsonb, '{sales,students}',
    to_jsonb(CASE WHEN value::jsonb #>> '{sales,students}' IN ('view', 'edit') THEN value::jsonb #>> '{sales,students}' ELSE 'view' END)),
    '{sales,chase}', '"edit"')::text
  WHERE key = 'role_access' AND value IS NOT NULL AND value <> '' AND (value::jsonb ? 'sales');
