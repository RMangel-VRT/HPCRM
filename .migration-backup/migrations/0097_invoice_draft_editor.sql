-- IC2: additive draft settings and frozen rate provenance. Rerunnable.
-- Remove all historical prefix CHECK names, including PostgreSQL inline names.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.conrelid::regclass AS relation, c.conname
    FROM pg_constraint c
    WHERE c.contype = 'c'
      AND ((c.conrelid = 'invoices'::regclass AND
            (SELECT attnum FROM pg_attribute WHERE attrelid = c.conrelid AND attname = 'invoice_prefix') = ANY(c.conkey))
        OR (c.conrelid = 'invoice_number_sequences'::regclass AND
            (SELECT attnum FROM pg_attribute WHERE attrelid = c.conrelid AND attname = 'prefix') = ANY(c.conkey)))
  LOOP EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.relation, r.conname); END LOOP;
END $$;
ALTER TABLE invoices ADD CONSTRAINT invoices_invoice_prefix_v2_check CHECK (invoice_prefix IN ('MA','SN','PR'));
ALTER TABLE invoice_number_sequences ADD CONSTRAINT invoice_number_sequences_prefix_v2_check CHECK (prefix IN ('MA','SN','PR'));

ALTER TABLE invoices
  ADD COLUMN IF NOT EXISTS labor_discount_kind text,
  ADD COLUMN IF NOT EXISTS labor_discount_value integer,
  ADD COLUMN IF NOT EXISTS labor_discount_label text,
  ADD COLUMN IF NOT EXISTS total_discount_kind text,
  ADD COLUMN IF NOT EXISTS total_discount_value integer,
  ADD COLUMN IF NOT EXISTS total_discount_label text,
  ADD COLUMN IF NOT EXISTS labor_discount_cents integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_discount_cents integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS pre_tax_total_cents integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS work_location_label text,
  ADD COLUMN IF NOT EXISTS work_location_description text;
ALTER TABLE invoices DROP CONSTRAINT IF EXISTS invoices_labor_discount_check;
ALTER TABLE invoices ADD CONSTRAINT invoices_labor_discount_check CHECK (
  (labor_discount_kind IS NULL AND labor_discount_value IS NULL AND labor_discount_label IS NULL)
  OR (labor_discount_kind IS NOT NULL AND labor_discount_value IS NOT NULL AND (
    (labor_discount_kind = 'percent' AND labor_discount_value BETWEEN 1 AND 10000)
    OR (labor_discount_kind = 'amount' AND labor_discount_value >= 1))));
ALTER TABLE invoices DROP CONSTRAINT IF EXISTS invoices_total_discount_check;
ALTER TABLE invoices ADD CONSTRAINT invoices_total_discount_check CHECK (
  (total_discount_kind IS NULL AND total_discount_value IS NULL AND total_discount_label IS NULL)
  OR (total_discount_kind IS NOT NULL AND total_discount_value IS NOT NULL AND (
    (total_discount_kind = 'percent' AND total_discount_value BETWEEN 1 AND 10000)
    OR (total_discount_kind = 'amount' AND total_discount_value >= 1))));
ALTER TABLE invoices DROP CONSTRAINT IF EXISTS invoices_discount_amounts_check;
ALTER TABLE invoices ADD CONSTRAINT invoices_discount_amounts_check CHECK (
  labor_discount_cents >= 0 AND total_discount_cents >= 0 AND pre_tax_total_cents >= 0);
-- Never overwrite a subsequently discounted invoice when replayed.
UPDATE invoices SET pre_tax_total_cents = subtotal_cents
WHERE status = 'draft' AND labor_discount_kind IS NULL AND total_discount_kind IS NULL
  AND labor_discount_cents = 0 AND total_discount_cents = 0
  AND pre_tax_total_cents IS DISTINCT FROM subtotal_cents;

ALTER TABLE invoice_lines
  ADD COLUMN IF NOT EXISTS rate_key text,
  ADD COLUMN IF NOT EXISTS term_id varchar REFERENCES agreement_terms(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS rate_source text,
  ADD COLUMN IF NOT EXISTS resolved_rate_cents integer;
ALTER TABLE invoice_lines DROP CONSTRAINT IF EXISTS invoice_lines_rate_source_check;
ALTER TABLE invoice_lines ADD CONSTRAINT invoice_lines_rate_source_check CHECK (
  rate_source IS NULL OR rate_source IN ('contract','rate_card','quoted','estimate'));
ALTER TABLE invoice_lines DROP CONSTRAINT IF EXISTS invoice_lines_resolved_rate_check;
ALTER TABLE invoice_lines ADD CONSTRAINT invoice_lines_resolved_rate_check CHECK (
  resolved_rate_cents IS NULL OR resolved_rate_cents >= 0);
