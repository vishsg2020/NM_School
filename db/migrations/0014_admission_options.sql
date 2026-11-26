-- PT-03 admission changes: 10:1 batch class mode, how classes are held, discount / special price, study material,
-- and the evaluation class of a Direct admission.
ALTER TABLE enrollments DROP CONSTRAINT enrollments_class_mode_check;
ALTER TABLE enrollments ADD CONSTRAINT enrollments_class_mode_check CHECK (class_mode IN ('1:1', '3:1', '10:1'));
ALTER TABLE classes DROP CONSTRAINT classes_format_check;
ALTER TABLE classes ADD CONSTRAINT classes_format_check CHECK (format IN ('1:1', '3:1', '10:1'));
ALTER TABLE teacher_slots DROP CONSTRAINT teacher_slots_format_check;
ALTER TABLE teacher_slots ADD CONSTRAINT teacher_slots_format_check CHECK (format IN ('Any', '1:1', '3:1', '10:1'));

ALTER TABLE enrollments ADD COLUMN platform TEXT;                 -- Google Meet / WhatsApp call / Botim / Other: <app>
ALTER TABLE enrollments ADD COLUMN price_type TEXT NOT NULL DEFAULT 'standard' CHECK (price_type IN ('standard', 'discount', 'special'));
ALTER TABLE enrollments ADD COLUMN rate_card_fee INTEGER;         -- the fee before a discount or special price
ALTER TABLE enrollments ADD COLUMN discount_kind TEXT CHECK (discount_kind IN ('percent', 'amount'));
ALTER TABLE enrollments ADD COLUMN discount_value INTEGER;
ALTER TABLE enrollments ADD COLUMN price_reason TEXT;

ALTER TABLE enrollments ADD COLUMN material_status TEXT CHECK (material_status IN ('Pending', 'Sent'));
ALTER TABLE enrollments ADD COLUMN material_address TEXT;
ALTER TABLE enrollments ADD COLUMN material_sent_at TEXT;
ALTER TABLE enrollments ADD COLUMN material_ref TEXT;             -- courier / tracking

ALTER TABLE enrollments ADD COLUMN evaluation TEXT CHECK (evaluation IN ('pending', 'submitted', 'done'));
ALTER TABLE enrollments ADD COLUMN eval_course TEXT;
ALTER TABLE enrollments ADD COLUMN eval_classes INTEGER;
ALTER TABLE enrollments ADD COLUMN eval_notes TEXT;
ALTER TABLE enrollments ADD COLUMN evaluated_by INTEGER REFERENCES users(id);
ALTER TABLE enrollments ADD COLUMN evaluated_at TEXT;
