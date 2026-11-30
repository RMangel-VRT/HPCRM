-- Interpretations only: the contract's snow_triggers wording remains authoritative.
-- No customer backfill.
BEGIN;
ALTER TABLE agreement_terms ADD COLUMN IF NOT EXISTS snow_walks_inches numeric(4,1);
ALTER TABLE agreement_terms ADD COLUMN IF NOT EXISTS snow_drives_inches numeric(4,1);
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'agreement_terms'::regclass AND conname = 'agreement_terms_snow_walks_inches_check') THEN
    ALTER TABLE agreement_terms ADD CONSTRAINT agreement_terms_snow_walks_inches_check
      CHECK (snow_walks_inches IS NULL OR (snow_walks_inches >= 0 AND snow_walks_inches <= 48));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'agreement_terms'::regclass AND conname = 'agreement_terms_snow_drives_inches_check') THEN
    ALTER TABLE agreement_terms ADD CONSTRAINT agreement_terms_snow_drives_inches_check
      CHECK (snow_drives_inches IS NULL OR (snow_drives_inches >= 0 AND snow_drives_inches <= 48));
  END IF;
END $$;
COMMIT;
