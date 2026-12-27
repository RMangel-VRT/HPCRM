-- EQ1: equipment foundation. Additive and safe to re-run. No data statements:
-- default service plans are created by the app when a company first reads them.

ALTER TABLE equipment
  ADD COLUMN IF NOT EXISTS meter_type text,
  ADD COLUMN IF NOT EXISTS gvwr_lbs integer,
  ADD COLUMN IF NOT EXISTS fuel_card text,
  ADD COLUMN IF NOT EXISTS registration_state text,
  ADD COLUMN IF NOT EXISTS title_holder text,
  ADD COLUMN IF NOT EXISTS lien_holder text,
  ADD COLUMN IF NOT EXISTS toll_on_account boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS toll_transponder text,
  ADD COLUMN IF NOT EXISTS purchased_from text,
  ADD COLUMN IF NOT EXISTS purchase_price_cents integer,
  ADD COLUMN IF NOT EXISTS current_value_cents integer,
  ADD COLUMN IF NOT EXISTS current_value_as_of date,
  ADD COLUMN IF NOT EXISTS retired_on date,
  ADD COLUMN IF NOT EXISTS sale_price_cents integer,
  ADD COLUMN IF NOT EXISTS retired_note text,
  ADD COLUMN IF NOT EXISTS shop_opinion text,
  ADD COLUMN IF NOT EXISTS shop_opinion_at timestamp,
  ADD COLUMN IF NOT EXISTS shop_opinion_by_id varchar,
  ADD COLUMN IF NOT EXISTS replacement_decision text,
  ADD COLUMN IF NOT EXISTS replacement_decision_at timestamp,
  ADD COLUMN IF NOT EXISTS replacement_decision_by_id varchar;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_meter_type_check' AND conrelid = 'equipment'::regclass) THEN
    ALTER TABLE equipment ADD CONSTRAINT equipment_meter_type_check CHECK (meter_type IS NULL OR meter_type IN ('miles','hours','none'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_purchase_price_check' AND conrelid = 'equipment'::regclass) THEN
    ALTER TABLE equipment ADD CONSTRAINT equipment_purchase_price_check CHECK (purchase_price_cents IS NULL OR purchase_price_cents >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_current_value_check' AND conrelid = 'equipment'::regclass) THEN
    ALTER TABLE equipment ADD CONSTRAINT equipment_current_value_check CHECK (current_value_cents IS NULL OR current_value_cents >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_sale_price_check' AND conrelid = 'equipment'::regclass) THEN
    ALTER TABLE equipment ADD CONSTRAINT equipment_sale_price_check CHECK (sale_price_cents IS NULL OR sale_price_cents >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_shop_opinion_check' AND conrelid = 'equipment'::regclass) THEN
    ALTER TABLE equipment ADD CONSTRAINT equipment_shop_opinion_check CHECK (shop_opinion IS NULL OR shop_opinion IN ('keep','one_more_season','replace'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_replacement_decision_check' AND conrelid = 'equipment'::regclass) THEN
    ALTER TABLE equipment ADD CONSTRAINT equipment_replacement_decision_check CHECK (replacement_decision IS NULL OR replacement_decision IN ('keep','one_more_season','replace'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_shop_opinion_by_id_fkey' AND conrelid = 'equipment'::regclass) THEN
    ALTER TABLE equipment ADD CONSTRAINT equipment_shop_opinion_by_id_fkey FOREIGN KEY (shop_opinion_by_id) REFERENCES users(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_replacement_decision_by_id_fkey' AND conrelid = 'equipment'::regclass) THEN
    ALTER TABLE equipment ADD CONSTRAINT equipment_replacement_decision_by_id_fkey FOREIGN KEY (replacement_decision_by_id) REFERENCES users(id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS equipment_meter_checks (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id varchar NOT NULL,
  done_on date NOT NULL,
  done_by_id varchar,
  created_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT equipment_meter_checks_company_id_fkey FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT equipment_meter_checks_done_by_id_fkey FOREIGN KEY (done_by_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS equipment_meter_checks_company_done_idx ON equipment_meter_checks (company_id, done_on);

CREATE TABLE IF NOT EXISTS equipment_readings (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id varchar NOT NULL,
  equipment_id varchar NOT NULL,
  meter_type text NOT NULL,
  value numeric(10,1) NOT NULL,
  read_on date NOT NULL,
  source text NOT NULL,
  note text,
  meter_check_id varchar,
  job_id varchar,
  created_by_id varchar,
  created_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT equipment_readings_company_id_fkey FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT equipment_readings_equipment_id_fkey FOREIGN KEY (equipment_id) REFERENCES equipment(id) ON DELETE CASCADE,
  CONSTRAINT equipment_readings_meter_check_id_fkey FOREIGN KEY (meter_check_id) REFERENCES equipment_meter_checks(id) ON DELETE SET NULL,
  CONSTRAINT equipment_readings_created_by_id_fkey FOREIGN KEY (created_by_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT equipment_readings_meter_type_check CHECK (meter_type IN ('miles','hours')),
  CONSTRAINT equipment_readings_value_check CHECK (value >= 0),
  CONSTRAINT equipment_readings_source_check CHECK (source IN ('check','job','correction'))
);
CREATE INDEX IF NOT EXISTS equipment_readings_company_equipment_read_idx ON equipment_readings (company_id, equipment_id, read_on DESC);

CREATE TABLE IF NOT EXISTS equipment_service_tasks (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id varchar NOT NULL,
  equipment_type text NOT NULL,
  default_key text,
  name text NOT NULL,
  every_meter integer,
  every_months integer,
  position integer NOT NULL DEFAULT 0,
  archived_at timestamp,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT equipment_service_tasks_company_id_fkey FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT equipment_service_tasks_limit_check CHECK (every_meter IS NOT NULL OR every_months IS NOT NULL),
  CONSTRAINT equipment_service_tasks_every_meter_check CHECK (every_meter IS NULL OR every_meter > 0),
  CONSTRAINT equipment_service_tasks_every_months_check CHECK (every_months IS NULL OR every_months > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS equipment_service_tasks_default_key ON equipment_service_tasks (company_id, equipment_type, default_key) WHERE default_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS equipment_service_tasks_company_idx ON equipment_service_tasks (company_id);

CREATE TABLE IF NOT EXISTS equipment_service_records (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id varchar NOT NULL,
  equipment_id varchar NOT NULL,
  task_id varchar NOT NULL,
  done_on date NOT NULL,
  meter_value numeric(10,1),
  source text NOT NULL,
  job_id varchar,
  created_by_id varchar,
  created_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT equipment_service_records_company_id_fkey FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT equipment_service_records_equipment_id_fkey FOREIGN KEY (equipment_id) REFERENCES equipment(id) ON DELETE CASCADE,
  CONSTRAINT equipment_service_records_task_id_fkey FOREIGN KEY (task_id) REFERENCES equipment_service_tasks(id) ON DELETE CASCADE,
  CONSTRAINT equipment_service_records_created_by_id_fkey FOREIGN KEY (created_by_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT equipment_service_records_source_check CHECK (source IN ('job','baseline')),
  CONSTRAINT equipment_service_records_meter_value_check CHECK (meter_value IS NULL OR meter_value >= 0)
);
CREATE INDEX IF NOT EXISTS equipment_service_records_company_equipment_idx ON equipment_service_records (company_id, equipment_id, task_id);

CREATE TABLE IF NOT EXISTS equipment_settings (
  company_id varchar PRIMARY KEY,
  shop_rate_cents integer NOT NULL DEFAULT 4500,
  meter_check_days integer NOT NULL DEFAULT 14,
  toll_account_number text,
  auto_policy_carrier text,
  auto_policy_number text,
  auto_policy_document_id varchar,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT equipment_settings_company_id_fkey FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT equipment_settings_auto_policy_document_id_fkey FOREIGN KEY (auto_policy_document_id) REFERENCES company_documents(id) ON DELETE SET NULL,
  CONSTRAINT equipment_settings_shop_rate_check CHECK (shop_rate_cents >= 0),
  CONSTRAINT equipment_settings_meter_check_days_check CHECK (meter_check_days > 0)
);
