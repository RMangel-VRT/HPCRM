-- Ticket-owned pricing; section names are intentional frozen document snapshots.
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS quoted_price_cents integer;
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS quoted_by_id varchar;
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS quoted_at timestamp;
ALTER TABLE invoice_lines ADD COLUMN IF NOT EXISTS section_label text;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'tickets'::regclass AND conname = 'tickets_quoted_price_check') THEN
    ALTER TABLE tickets ADD CONSTRAINT tickets_quoted_price_check CHECK (quoted_price_cents IS NULL OR quoted_price_cents >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'tickets'::regclass AND conname = 'tickets_quoted_by_id_fkey') THEN
    ALTER TABLE tickets ADD CONSTRAINT tickets_quoted_by_id_fkey FOREIGN KEY (quoted_by_id) REFERENCES users(id) ON DELETE SET NULL;
  END IF;
END $$;
