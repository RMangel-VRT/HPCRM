-- Keep the existing index and company/season FK intact. Represent its key as a
-- UNIQUE constraint so offline declaration replay creates it before the FK.
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'seasons'::regclass AND conname = 'seasons_company_id_id_key'
  ) THEN
    ALTER TABLE seasons ADD CONSTRAINT seasons_company_id_id_key
      UNIQUE USING INDEX seasons_company_id_id_key;
  END IF;
END $$;
