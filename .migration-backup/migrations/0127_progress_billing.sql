-- PB1: Progress billing columns on invoices and invoice_lines, plus live-source index swap for estimate lines.

ALTER TABLE invoices
  ADD COLUMN IF NOT EXISTS billing_stage text,
  ADD COLUMN IF NOT EXISTS progress_estimate_id varchar,
  ADD COLUMN IF NOT EXISTS progress_expected_cents integer;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'invoices_billing_stage_check'
      AND conrelid = 'invoices'::regclass
  ) THEN
    ALTER TABLE invoices
      ADD CONSTRAINT invoices_billing_stage_check
      CHECK (billing_stage IS NULL OR billing_stage IN ('deposit', 'progress', 'final'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'invoices_progress_estimate_id_fkey'
      AND conrelid = 'invoices'::regclass
  ) THEN
    ALTER TABLE invoices
      ADD CONSTRAINT invoices_progress_estimate_id_fkey
      FOREIGN KEY (progress_estimate_id) REFERENCES estimates(id) ON DELETE SET NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'invoices_progress_expected_cents_check'
      AND conrelid = 'invoices'::regclass
  ) THEN
    ALTER TABLE invoices
      ADD CONSTRAINT invoices_progress_expected_cents_check
      CHECK (progress_expected_cents IS NULL OR progress_expected_cents >= 0);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS invoices_company_progress_estimate_idx
  ON invoices (company_id, progress_estimate_id)
  WHERE progress_estimate_id IS NOT NULL;

ALTER TABLE invoice_lines
  ADD COLUMN IF NOT EXISTS progress_fraction numeric(9,6),
  ADD COLUMN IF NOT EXISTS progress_done_to_date numeric(9,6),
  ADD COLUMN IF NOT EXISTS progress_labor_discount_cents integer,
  ADD COLUMN IF NOT EXISTS progress_total_discount_cents integer;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'invoice_lines_progress_fraction_check'
      AND conrelid = 'invoice_lines'::regclass
  ) THEN
    ALTER TABLE invoice_lines
      ADD CONSTRAINT invoice_lines_progress_fraction_check
      CHECK (progress_fraction IS NULL OR (progress_fraction > 0 AND progress_fraction <= 1));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'invoice_lines_progress_done_to_date_check'
      AND conrelid = 'invoice_lines'::regclass
  ) THEN
    ALTER TABLE invoice_lines
      ADD CONSTRAINT invoice_lines_progress_done_to_date_check
      CHECK (progress_done_to_date IS NULL OR (progress_done_to_date >= 0 AND progress_done_to_date <= 1));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'invoice_lines_progress_labor_discount_cents_check'
      AND conrelid = 'invoice_lines'::regclass
  ) THEN
    ALTER TABLE invoice_lines
      ADD CONSTRAINT invoice_lines_progress_labor_discount_cents_check
      CHECK (progress_labor_discount_cents IS NULL OR progress_labor_discount_cents >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'invoice_lines_progress_total_discount_cents_check'
      AND conrelid = 'invoice_lines'::regclass
  ) THEN
    ALTER TABLE invoice_lines
      ADD CONSTRAINT invoice_lines_progress_total_discount_cents_check
      CHECK (progress_total_discount_cents IS NULL OR progress_total_discount_cents >= 0);
  END IF;
END $$;

DROP INDEX IF EXISTS invoice_lines_live_source_idx;

CREATE UNIQUE INDEX IF NOT EXISTS invoice_lines_live_source_v2_idx
  ON invoice_lines (company_id, source_type, source_id)
  WHERE live AND source_id IS NOT NULL AND source_type <> 'estimate_line';

CREATE UNIQUE INDEX IF NOT EXISTS invoice_lines_estimate_line_once_per_invoice_idx
  ON invoice_lines (invoice_id, source_id)
  WHERE live AND source_type = 'estimate_line';
