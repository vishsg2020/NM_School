-- Round 3: receipts (PDF, numbered per financial year) with GST, Razorpay payment links, scheduled fee reminders.

-- Online payments are recorded as method 'Razorpay'.
ALTER TABLE payments DROP CONSTRAINT payments_method_check;
ALTER TABLE payments ADD CONSTRAINT payments_method_check
  CHECK (method IS NULL OR method IN ('UPI', 'Bank Transfer', 'Cash', 'Card', 'Other', 'Razorpay'));

-- Receipt for a Paid fee: number (e.g. NMLA/2026-27/0142), a random token for the family's link, and GST as it
-- applied when the receipt was issued (amount stays the course fee; gst_amount is on top when gst_mode = exclusive).
ALTER TABLE payments ADD COLUMN receipt_no TEXT;
ALTER TABLE payments ADD COLUMN receipt_token TEXT;
ALTER TABLE payments ADD COLUMN receipt_at TEXT;
ALTER TABLE payments ADD COLUMN gst_percent NUMERIC(5, 2);
ALTER TABLE payments ADD COLUMN gst_amount INTEGER CHECK (gst_amount IS NULL OR gst_amount >= 0);
ALTER TABLE payments ADD COLUMN gst_mode TEXT CHECK (gst_mode IS NULL OR gst_mode IN ('inclusive', 'exclusive'));
CREATE UNIQUE INDEX ux_payments_receipt_no ON payments (receipt_no) WHERE receipt_no IS NOT NULL;
CREATE UNIQUE INDEX ux_payments_receipt_token ON payments (receipt_token) WHERE receipt_token IS NOT NULL;

-- Receipt numbers run per financial year (April–March) and never repeat.
CREATE TABLE receipt_counters (
  fy   TEXT PRIMARY KEY,               -- '2026-27'
  last INTEGER NOT NULL DEFAULT 0
);
ALTER TABLE receipt_counters ENABLE ROW LEVEL SECURITY;

-- Razorpay payment links (one live link per pending fee at a time).
CREATE TABLE payment_links (
  id             SERIAL PRIMARY KEY,
  payment_id     INTEGER NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  rzp_link_id    TEXT NOT NULL UNIQUE,
  short_url      TEXT NOT NULL,
  amount         INTEGER NOT NULL,      -- whole rupees charged (fee + GST when GST is added on top)
  mode           TEXT NOT NULL CHECK (mode IN ('test', 'live')),
  status         TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'paid', 'expired', 'cancelled')),
  expires_at     TEXT NOT NULL,         -- 'YYYY-MM-DD' (end of that day, IST)
  rzp_payment_id TEXT,
  paid_via       TEXT,                  -- upi / card / netbanking …
  created_by     INTEGER REFERENCES users(id),
  created_at     TEXT NOT NULL DEFAULT now_iso(),
  paid_at        TEXT
);
CREATE INDEX ix_payment_links_payment ON payment_links(payment_id);
ALTER TABLE payment_links ENABLE ROW LEVEL SECURITY;

-- Scheduled reminders: automatic emails have no person; record the channel and which rule sent it.
ALTER TABLE payment_followups ALTER COLUMN created_by DROP NOT NULL;
ALTER TABLE payment_followups ADD COLUMN channel TEXT CHECK (channel IS NULL OR channel IN ('whatsapp', 'email'));
ALTER TABLE payment_followups ADD COLUMN rule TEXT;

-- Optional email of the family (automatic email reminders and receipts).
ALTER TABLE candidates ADD COLUMN email TEXT;
