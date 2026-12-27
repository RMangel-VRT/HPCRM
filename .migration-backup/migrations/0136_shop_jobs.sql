-- EQ2: shop jobs. Additive and safe to re-run. No data statements.

CREATE TABLE IF NOT EXISTS shop_jobs (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id varchar NOT NULL,
  job_number integer NOT NULL,
  equipment_id varchar NOT NULL,
  kind text NOT NULL,
  title text NOT NULL,
  status text NOT NULL,
  system text,
  note text NOT NULL DEFAULT '',
  reported_by_name text,
  opened_on date NOT NULL,
  started_on date,
  finished_on date,
  down_from date,
  hours numeric(6,2),
  labor_rate_cents integer,
  vendor_name text,
  vendor_cost_cents integer,
  other_cost_cents integer,
  found_in_job_id varchar,
  legacy_equipment_ticket_id varchar,
  created_by_id varchar,
  finished_by_id varchar,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT shop_jobs_company_job_number_key UNIQUE (company_id, job_number),
  CONSTRAINT shop_jobs_legacy_equipment_ticket_id_key UNIQUE (legacy_equipment_ticket_id),
  CONSTRAINT shop_jobs_company_id_fkey FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  -- NO ACTION: a unit with history cannot be deleted, a whole company still can.
  CONSTRAINT shop_jobs_equipment_id_fkey FOREIGN KEY (equipment_id) REFERENCES equipment(id) ON DELETE NO ACTION,
  CONSTRAINT shop_jobs_found_in_job_id_fkey FOREIGN KEY (found_in_job_id) REFERENCES shop_jobs(id) ON DELETE SET NULL,
  CONSTRAINT shop_jobs_created_by_id_fkey FOREIGN KEY (created_by_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT shop_jobs_finished_by_id_fkey FOREIGN KEY (finished_by_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT shop_jobs_kind_check CHECK (kind IN ('service','repair')),
  CONSTRAINT shop_jobs_status_check CHECK (status IN ('next','in_shop','waiting_parts','done','canceled')),
  CONSTRAINT shop_jobs_system_check CHECK (system IS NULL OR system IN ('engine','cooling','transmission','brakes','electrical','drivetrain','hydraulics','steering_suspension','tires','deck','body','other')),
  CONSTRAINT shop_jobs_hours_check CHECK (hours IS NULL OR hours >= 0),
  CONSTRAINT shop_jobs_labor_rate_check CHECK (labor_rate_cents IS NULL OR labor_rate_cents >= 0),
  CONSTRAINT shop_jobs_vendor_cost_check CHECK (vendor_cost_cents IS NULL OR vendor_cost_cents >= 0),
  CONSTRAINT shop_jobs_other_cost_check CHECK (other_cost_cents IS NULL OR other_cost_cents >= 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS shop_jobs_open_service_key ON shop_jobs (equipment_id) WHERE kind = 'service' AND status NOT IN ('done','canceled');
CREATE INDEX IF NOT EXISTS shop_jobs_company_status_idx ON shop_jobs (company_id, status);
CREATE INDEX IF NOT EXISTS shop_jobs_equipment_idx ON shop_jobs (equipment_id);

CREATE TABLE IF NOT EXISTS shop_job_items (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id varchar NOT NULL,
  job_id varchar NOT NULL,
  kind text NOT NULL,
  task_id varchar,
  label text NOT NULL,
  position integer NOT NULL DEFAULT 0,
  result text,
  CONSTRAINT shop_job_items_company_id_fkey FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT shop_job_items_job_id_fkey FOREIGN KEY (job_id) REFERENCES shop_jobs(id) ON DELETE CASCADE,
  CONSTRAINT shop_job_items_task_id_fkey FOREIGN KEY (task_id) REFERENCES equipment_service_tasks(id) ON DELETE SET NULL,
  CONSTRAINT shop_job_items_kind_check CHECK (kind IN ('service','check')),
  CONSTRAINT shop_job_items_result_check CHECK (result IS NULL OR (kind = 'service' AND result IN ('done','skipped')) OR (kind = 'check' AND result IN ('good','needs_work')))
);
CREATE INDEX IF NOT EXISTS shop_job_items_job_idx ON shop_job_items (job_id);

CREATE TABLE IF NOT EXISTS shop_job_parts (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id varchar NOT NULL,
  job_id varchar NOT NULL,
  name text NOT NULL,
  quantity numeric(8,2) NOT NULL,
  unit_cost_cents integer,
  state text NOT NULL,
  position integer NOT NULL DEFAULT 0,
  CONSTRAINT shop_job_parts_company_id_fkey FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT shop_job_parts_job_id_fkey FOREIGN KEY (job_id) REFERENCES shop_jobs(id) ON DELETE CASCADE,
  CONSTRAINT shop_job_parts_quantity_check CHECK (quantity > 0),
  CONSTRAINT shop_job_parts_unit_cost_check CHECK (unit_cost_cents IS NULL OR unit_cost_cents >= 0),
  CONSTRAINT shop_job_parts_state_check CHECK (state IN ('need','ordered','here'))
);
CREATE INDEX IF NOT EXISTS shop_job_parts_job_idx ON shop_job_parts (job_id);

CREATE TABLE IF NOT EXISTS shop_job_events (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id varchar NOT NULL,
  job_id varchar NOT NULL,
  from_status text,
  to_status text NOT NULL,
  by_id varchar,
  note text,
  created_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT shop_job_events_company_id_fkey FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT shop_job_events_job_id_fkey FOREIGN KEY (job_id) REFERENCES shop_jobs(id) ON DELETE CASCADE,
  CONSTRAINT shop_job_events_by_id_fkey FOREIGN KEY (by_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT shop_job_events_from_status_check CHECK (from_status IS NULL OR from_status IN ('next','in_shop','waiting_parts','done','canceled')),
  CONSTRAINT shop_job_events_to_status_check CHECK (to_status IN ('next','in_shop','waiting_parts','done','canceled'))
);
CREATE INDEX IF NOT EXISTS shop_job_events_job_idx ON shop_job_events (job_id);

ALTER TABLE equipment_files
  ADD COLUMN IF NOT EXISTS job_id varchar,
  ADD COLUMN IF NOT EXISTS document_kind text;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_files_document_kind_check' AND conrelid = 'equipment_files'::regclass) THEN
    ALTER TABLE equipment_files ADD CONSTRAINT equipment_files_document_kind_check CHECK (document_kind IS NULL OR document_kind IN ('registration','title','insurance','manual','photo','invoice','other'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_files_job_id_fkey' AND conrelid = 'equipment_files'::regclass) THEN
    ALTER TABLE equipment_files ADD CONSTRAINT equipment_files_job_id_fkey FOREIGN KEY (job_id) REFERENCES shop_jobs(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_readings_job_id_fkey' AND conrelid = 'equipment_readings'::regclass) THEN
    ALTER TABLE equipment_readings ADD CONSTRAINT equipment_readings_job_id_fkey FOREIGN KEY (job_id) REFERENCES shop_jobs(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_service_records_job_id_fkey' AND conrelid = 'equipment_service_records'::regclass) THEN
    ALTER TABLE equipment_service_records ADD CONSTRAINT equipment_service_records_job_id_fkey FOREIGN KEY (job_id) REFERENCES shop_jobs(id) ON DELETE SET NULL;
  END IF;
END $$;
