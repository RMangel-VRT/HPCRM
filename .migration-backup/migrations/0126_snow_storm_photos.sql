-- SB5: Optional measurement photo per property per snow storm (one per customer per storm).
CREATE TABLE IF NOT EXISTS snow_storm_photos (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id varchar NOT NULL,
  snow_event_id varchar NOT NULL,
  customer_id varchar NOT NULL,
  storage_object_path text NOT NULL,
  mime_type text NOT NULL DEFAULT 'image/jpeg',
  file_size integer NOT NULL,
  original_file_name text,
  caption text,
  taken_at timestamptz NOT NULL DEFAULT now(),
  uploaded_by_id varchar,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT snow_storm_photos_company_id_fkey FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT snow_storm_photos_snow_event_id_fkey FOREIGN KEY (snow_event_id) REFERENCES snow_events(id) ON DELETE CASCADE,
  CONSTRAINT snow_storm_photos_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE,
  CONSTRAINT snow_storm_photos_uploaded_by_id_fkey FOREIGN KEY (uploaded_by_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT snow_storm_photos_event_customer_key UNIQUE (snow_event_id, customer_id),
  CONSTRAINT snow_storm_photos_mime_type_check CHECK (mime_type = 'image/jpeg'),
  CONSTRAINT snow_storm_photos_file_size_check CHECK (file_size > 0)
);

CREATE INDEX IF NOT EXISTS snow_storm_photos_company_event_idx
  ON snow_storm_photos (company_id, snow_event_id);
