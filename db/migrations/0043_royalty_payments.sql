-- Royalty payments: what was paid to the royalty receiver for a period of fees received, and whether he approved it.
-- He approves from a WhatsApp link (/r/<token>) with the last 4 digits of his number, or says something's not right.
CREATE TABLE royalty_payments (
  id            SERIAL PRIMARY KEY,
  period_from   TEXT NOT NULL,                 -- 'YYYY-MM-DD', fees received from this day …
  period_to     TEXT NOT NULL,                 -- … to this day ("paid till")
  fees_received INTEGER NOT NULL,              -- Paid fees by the date received in the period (worked out when saved)
  fee_count     INTEGER NOT NULL DEFAULT 0,
  rate          TEXT,                          -- '20' or 'mixed' when the period spans a rate change
  royalty       INTEGER NOT NULL,              -- worked out: fees × rate, month by month
  amount        INTEGER NOT NULL CHECK (amount >= 0),  -- what was actually paid
  paid_on       TEXT NOT NULL,
  method        TEXT,
  reference     TEXT,
  status        TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'approved', 'queried', 'cancelled')),
  token_hash    TEXT,                          -- the approval link (one at a time), sha256 of the token
  link_expires  TEXT,
  tries         INTEGER NOT NULL DEFAULT 0,    -- wrong last-4 tries on the current link
  approved_at   TEXT,
  query_note    TEXT,
  queried_at    TEXT,
  answer        TEXT,
  answered_at   TEXT,
  created_by    INTEGER REFERENCES users(id),
  created_at    TEXT NOT NULL DEFAULT now_iso(),
  CHECK (period_to >= period_from)
);
CREATE INDEX ix_royalty_payments_to ON royalty_payments (period_to) WHERE status <> 'cancelled';
CREATE UNIQUE INDEX ux_royalty_payments_token ON royalty_payments (token_hash) WHERE token_hash IS NOT NULL;
ALTER TABLE royalty_payments ENABLE ROW LEVEL SECURITY;
