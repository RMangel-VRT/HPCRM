-- Additive only. No existing seasonal dates, schedules or statuses are repaired.
ALTER TABLE agreement_terms ADD COLUMN IF NOT EXISTS ended_early_on date;
ALTER TABLE agreement_terms ADD COLUMN IF NOT EXISTS ended_early_reason text;
-- Preserve the complete annual pattern independently of its clipped obligations.
-- NULL means historical row-based recovery; no legacy pattern is invented.
ALTER TABLE agreement_terms ADD COLUMN IF NOT EXISTS payment_pattern jsonb;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
    WHERE conrelid = 'agreement_terms'::regclass AND conname = 'agreement_terms_ended_early_pair_v1_check') THEN
    ALTER TABLE agreement_terms ADD CONSTRAINT agreement_terms_ended_early_pair_v1_check
      CHECK ((ended_early_on IS NULL AND ended_early_reason IS NULL)
        OR (ended_early_on IS NOT NULL AND ended_early_reason IS NOT NULL));
  END IF;
END $$;
