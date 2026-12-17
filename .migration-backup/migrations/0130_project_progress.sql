-- PC1: Project progress records. "Update progress" (or a bill that moved progress)
-- records complete-to-date per accepted estimate line without billing it.
-- Owner of the "complete to date" fact; invoice_lines.progress_done_to_date stays
-- the separate billed-to-date fact.
CREATE TABLE IF NOT EXISTS project_progress_updates (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id varchar NOT NULL,
  estimate_id varchar NOT NULL,
  source text NOT NULL,
  invoice_id varchar,
  note text,
  recorded_by_id varchar,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT project_progress_updates_company_id_fkey FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT project_progress_updates_estimate_id_fkey FOREIGN KEY (estimate_id) REFERENCES estimates(id) ON DELETE CASCADE,
  CONSTRAINT project_progress_updates_invoice_id_fkey FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE SET NULL,
  CONSTRAINT project_progress_updates_recorded_by_id_fkey FOREIGN KEY (recorded_by_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT project_progress_updates_source_check CHECK (source IN ('update', 'invoice')),
  CONSTRAINT project_progress_updates_invoice_source_check CHECK (source = 'invoice' OR invoice_id IS NULL)
);

CREATE INDEX IF NOT EXISTS project_progress_updates_company_estimate_recorded_idx
  ON project_progress_updates (company_id, estimate_id, recorded_at DESC, id);

CREATE TABLE IF NOT EXISTS project_line_progress (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id varchar NOT NULL,
  update_id varchar NOT NULL,
  estimate_line_id varchar NOT NULL,
  complete_fraction numeric(9,6) NOT NULL,
  CONSTRAINT project_line_progress_company_id_fkey FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT project_line_progress_update_id_fkey FOREIGN KEY (update_id) REFERENCES project_progress_updates(id) ON DELETE CASCADE,
  CONSTRAINT project_line_progress_estimate_line_id_fkey FOREIGN KEY (estimate_line_id) REFERENCES estimate_lines(id) ON DELETE CASCADE,
  CONSTRAINT project_line_progress_complete_fraction_check CHECK (complete_fraction BETWEEN 0 AND 1),
  CONSTRAINT project_line_progress_update_line_unique UNIQUE (update_id, estimate_line_id)
);

CREATE INDEX IF NOT EXISTS project_line_progress_company_line_idx
  ON project_line_progress (company_id, estimate_line_id);
