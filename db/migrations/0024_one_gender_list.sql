-- One gender list everywhere: Male, Female, Prefer not to say (call leads used "Other").
UPDATE leads SET gender = 'Prefer not to say' WHERE gender = 'Other';
DO $$
DECLARE c text;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint
           WHERE conrelid = 'leads'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ILIKE '%gender%'
  LOOP
    EXECUTE format('ALTER TABLE leads DROP CONSTRAINT %I', c);
  END LOOP;
END $$;
ALTER TABLE leads ADD CONSTRAINT leads_gender_check CHECK (gender IS NULL OR gender IN ('Male', 'Female', 'Prefer not to say'));
