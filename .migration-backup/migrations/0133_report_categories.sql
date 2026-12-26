-- RC4: frozen report category on estimate and invoice lines.
-- Nullable, no backfill: legacy lines display the posting key's label.
ALTER TABLE estimate_lines ADD COLUMN IF NOT EXISTS report_category text;
ALTER TABLE invoice_lines ADD COLUMN IF NOT EXISTS report_category text;
