-- Keep the previous issued version effective while its revision is edited.
-- Create the stricter replacement guards BEFORE dropping the old guard.
BEGIN;
CREATE UNIQUE INDEX IF NOT EXISTS invoices_issued_number_idx
  ON invoices (company_id, invoice_prefix, invoice_seq)
  WHERE status IN ('issued', 'void');
CREATE UNIQUE INDEX IF NOT EXISTS invoices_draft_number_idx
  ON invoices (company_id, invoice_prefix, invoice_seq)
  WHERE status = 'draft';
DROP INDEX IF EXISTS invoices_live_number_idx;
COMMIT;
