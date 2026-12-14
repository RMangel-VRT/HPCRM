-- IC18: Photos on any invoice (direct uploads or links to ticket, extra-billable campaign item, or snow storm photos).
CREATE TABLE IF NOT EXISTS invoice_photos (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id varchar NOT NULL,
  invoice_id varchar NOT NULL,
  source_type text NOT NULL,
  source_ref text NOT NULL,
  placement text NOT NULL DEFAULT 'pages',
  caption text,
  sort_order integer NOT NULL DEFAULT 0,
  taken_at timestamptz,
  added_by_id varchar,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT invoice_photos_company_id_fkey FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT invoice_photos_invoice_id_fkey FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE,
  CONSTRAINT invoice_photos_added_by_id_fkey FOREIGN KEY (added_by_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT invoice_photos_source_type_check CHECK (source_type IN ('upload', 'ticket_photo', 'campaign_item_photo', 'snow_storm_photo')),
  CONSTRAINT invoice_photos_placement_check CHECK (placement IN ('memo', 'pages')),
  CONSTRAINT invoice_photos_sort_order_check CHECK (sort_order >= 0),
  CONSTRAINT invoice_photos_invoice_source_unique UNIQUE (invoice_id, source_type, source_ref)
);

CREATE INDEX IF NOT EXISTS invoice_photos_company_invoice_order_idx
  ON invoice_photos (company_id, invoice_id, sort_order, created_at, id);

CREATE UNIQUE INDEX IF NOT EXISTS invoice_photos_one_memo_per_invoice_idx
  ON invoice_photos (invoice_id)
  WHERE placement = 'memo';
