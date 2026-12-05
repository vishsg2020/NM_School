-- Fee plan: one payment, or 2–4 instalments each with its own due date (reminder, payment link and receipt per row).
-- Instalment 1 keeps stage 'Advance' and the last keeps 'Final', so older courses, reports and incentives read as before;
-- the ones in between are 'Instalment'. inst_no / inst_of number the course-fee rows ("2 of 3"); Extra rows have neither.
ALTER TABLE payments DROP CONSTRAINT payments_stage_check;
ALTER TABLE payments ADD CONSTRAINT payments_stage_check CHECK (stage IN ('Advance', 'Instalment', 'Final', 'Extra'));
ALTER TABLE payments ADD COLUMN inst_no SMALLINT CHECK (inst_no IS NULL OR inst_no BETWEEN 1 AND 4);
ALTER TABLE payments ADD COLUMN inst_of SMALLINT CHECK (inst_of IS NULL OR inst_of BETWEEN 1 AND 4);
UPDATE payments p SET inst_no = CASE WHEN p.stage = 'Advance' THEN 1
    WHEN EXISTS (SELECT 1 FROM payments a WHERE a.enrollment_id = p.enrollment_id AND a.stage = 'Advance') THEN 2 ELSE 1 END
  WHERE p.stage IN ('Advance', 'Final');
UPDATE payments p SET inst_of = (SELECT COUNT(*) FROM payments x WHERE x.enrollment_id = p.enrollment_id AND x.stage IN ('Advance', 'Final'))
  WHERE p.stage IN ('Advance', 'Final');
CREATE UNIQUE INDEX ux_payments_inst ON payments (enrollment_id, inst_no) WHERE inst_no IS NOT NULL;
-- The 5% full-payment discount (staff's choice, single payment only): the rupees taken off; total_fee is after it.
ALTER TABLE enrollments ADD COLUMN full_pay_discount INTEGER CHECK (full_pay_discount IS NULL OR full_pay_discount >= 0);
