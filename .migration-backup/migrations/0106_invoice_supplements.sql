-- IC10: supplements are separate numbered invoices, not revisions.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS supplements_invoice_id varchar;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
    WHERE conrelid = 'invoices'::regclass AND conname = 'invoices_supplements_invoice_id_fkey') THEN
    ALTER TABLE invoices ADD CONSTRAINT invoices_supplements_invoice_id_fkey
      FOREIGN KEY (supplements_invoice_id) REFERENCES invoices(id) ON DELETE SET NULL;
  END IF;
END $$;
