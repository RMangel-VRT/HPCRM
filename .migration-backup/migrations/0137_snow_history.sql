-- SG1: snow billing history imported from QuickBooks. Additive and safe to re-run.
-- No data statements: nothing is backfilled and nothing here is billable.

CREATE TABLE IF NOT EXISTS snow_history_storms (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id varchar NOT NULL,
  start_date date NOT NULL,
  end_date date NOT NULL,
  snowfall_in numeric(5,1) NOT NULL,
  snowfall_low_in numeric(5,1) NOT NULL,
  snowfall_high_in numeric(5,1) NOT NULL,
  observer_count integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT snow_history_storms_company_start_key UNIQUE (company_id, start_date),
  CONSTRAINT snow_history_storms_company_id_key UNIQUE (company_id, id),
  CONSTRAINT snow_history_storms_dates_check CHECK (end_date >= start_date),
  CONSTRAINT snow_history_storms_company_fk FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS snow_history_invoices (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id varchar NOT NULL,
  qbo_invoice_id text NOT NULL,
  doc_number text NOT NULL,
  invoice_date date NOT NULL,
  qbo_customer_id text NOT NULL,
  qbo_customer_name text NOT NULL,
  storm_id varchar,
  match_status text NOT NULL,
  matched_by_id varchar,
  matched_at timestamptz,
  imported_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT snow_history_invoices_company_qbo_key UNIQUE (company_id, qbo_invoice_id),
  CONSTRAINT snow_history_invoices_company_id_key UNIQUE (company_id, id),
  CONSTRAINT snow_history_invoices_status_check CHECK (match_status IN ('auto','confirmed','needs_review','excluded')),
  CONSTRAINT snow_history_invoices_storm_required_check CHECK (match_status NOT IN ('auto','confirmed') OR storm_id IS NOT NULL),
  CONSTRAINT snow_history_invoices_company_fk FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT snow_history_invoices_storm_fk FOREIGN KEY (company_id, storm_id) REFERENCES snow_history_storms(company_id, id),
  CONSTRAINT snow_history_invoices_matched_by_fk FOREIGN KEY (matched_by_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS snow_history_invoices_company_status_idx ON snow_history_invoices (company_id, match_status);

CREATE TABLE IF NOT EXISTS snow_history_lines (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id varchar NOT NULL,
  history_invoice_id varchar NOT NULL,
  qbo_line_id text NOT NULL,
  item_name text NOT NULL,
  description text NOT NULL,
  measure text,
  kind text NOT NULL,
  quantity numeric(12,2),
  rate_cents integer,
  amount_cents integer NOT NULL,
  sort_order integer NOT NULL,
  CONSTRAINT snow_history_lines_invoice_line_key UNIQUE (history_invoice_id, qbo_line_id),
  CONSTRAINT snow_history_lines_kind_check CHECK (kind IN ('work','check','other')),
  CONSTRAINT snow_history_lines_measure_check CHECK (measure IS NULL OR measure IN ('hand','snowblower','atv','plow','skid','ice_melt','ice_melt_lbs')),
  CONSTRAINT snow_history_lines_measure_kind_check CHECK ((kind = 'work' AND measure IS NOT NULL) OR (kind <> 'work' AND measure IS NULL)),
  CONSTRAINT snow_history_lines_company_fk FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT snow_history_lines_invoice_fk FOREIGN KEY (company_id, history_invoice_id) REFERENCES snow_history_invoices(company_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS snow_history_customer_links (
  company_id varchar NOT NULL,
  qbo_customer_id text NOT NULL,
  customer_id varchar NOT NULL,
  created_by_id varchar,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT snow_history_customer_links_pkey PRIMARY KEY (company_id, qbo_customer_id),
  CONSTRAINT snow_history_customer_links_company_fk FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT snow_history_customer_links_customer_fk FOREIGN KEY (company_id, customer_id) REFERENCES customers(company_id, id) ON DELETE CASCADE,
  CONSTRAINT snow_history_customer_links_created_by_fk FOREIGN KEY (created_by_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS snow_history_imports (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id varchar NOT NULL,
  status text NOT NULL,
  from_winter integer NOT NULL,
  to_winter integer NOT NULL,
  counts jsonb,
  failed_part text,
  error text,
  started_by_id varchar,
  started_at timestamptz NOT NULL DEFAULT now(),
  heartbeat_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  CONSTRAINT snow_history_imports_status_check CHECK (status IN ('running','done','failed')),
  CONSTRAINT snow_history_imports_company_fk FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT snow_history_imports_started_by_fk FOREIGN KEY (started_by_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS snow_history_imports_one_running_idx ON snow_history_imports (company_id) WHERE status = 'running';
CREATE INDEX IF NOT EXISTS snow_history_imports_company_started_idx ON snow_history_imports (company_id, started_at);
