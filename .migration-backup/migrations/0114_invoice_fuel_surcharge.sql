-- Optional invoice-owned adjustment only. Existing money and issued outputs stay frozen.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS fuel_surcharge_kind text;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS fuel_surcharge_value integer;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS fuel_surcharge_label text;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS fuel_surcharge_cents integer NOT NULL DEFAULT 0;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'invoices'::regclass
    AND conname = 'invoices_fuel_surcharge_check') THEN
    ALTER TABLE invoices ADD CONSTRAINT invoices_fuel_surcharge_check CHECK (
      (fuel_surcharge_kind IS NULL AND fuel_surcharge_value IS NULL AND fuel_surcharge_label IS NULL)
      OR (fuel_surcharge_kind IS NOT NULL AND fuel_surcharge_value IS NOT NULL AND
        ((fuel_surcharge_kind = 'percent' AND fuel_surcharge_value BETWEEN 1 AND 10000)
          OR (fuel_surcharge_kind = 'amount' AND fuel_surcharge_value >= 1))));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'invoices'::regclass
    AND conname = 'invoices_fuel_surcharge_amount_check') THEN
    ALTER TABLE invoices ADD CONSTRAINT invoices_fuel_surcharge_amount_check CHECK (fuel_surcharge_cents >= 0);
  END IF;
END $$;
