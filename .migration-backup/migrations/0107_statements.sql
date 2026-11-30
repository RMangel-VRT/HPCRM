-- Selection/delivery owners only. No amount, balance, payment or allocation copies.
ALTER TABLE customers ADD COLUMN IF NOT EXISTS send_monthly_statement boolean NOT NULL DEFAULT false;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='customers'::regclass AND conname='customers_company_id_id_key') THEN
    ALTER TABLE customers ADD CONSTRAINT customers_company_id_id_key UNIQUE(company_id,id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='invoices'::regclass AND conname='invoices_company_id_id_key') THEN
    ALTER TABLE invoices ADD CONSTRAINT invoices_company_id_id_key UNIQUE(company_id,id);
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS statements (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(), company_id varchar NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  customer_id varchar NOT NULL, period_month date NOT NULL, number text NOT NULL,
  qbo_realm_id text NOT NULL, qbo_environment text NOT NULL, qbo_customer_id text NOT NULL,
  status text NOT NULL DEFAULT 'draft', sent_at timestamp, sent_by_id varchar REFERENCES users(id) ON DELETE SET NULL,
  pdf_object_key text, communication_id varchar REFERENCES communications(id) ON DELETE RESTRICT,
  created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT statements_company_id_id_key UNIQUE(company_id,id),
  CONSTRAINT statements_customer_month_key UNIQUE(company_id,customer_id,period_month),
  CONSTRAINT statements_company_customer_fkey FOREIGN KEY(company_id,customer_id) REFERENCES customers(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT statements_month_check CHECK(EXTRACT(DAY FROM period_month)=1),
  CONSTRAINT statements_number_check CHECK(number='ST-' || to_char(period_month,'YYYY-MM')),
  CONSTRAINT statements_status_check CHECK(status IN ('draft','sent')),
  CONSTRAINT statements_qbo_environment_check CHECK(qbo_environment IN ('sandbox','production')),
  CONSTRAINT statements_sent_check CHECK(status <> 'sent' OR (sent_at IS NOT NULL AND pdf_object_key IS NOT NULL AND communication_id IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS statement_items (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(), company_id varchar NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  statement_id varchar NOT NULL, invoice_id varchar, qbo_invoice_id text, qbo_doc_number text,
  included boolean NOT NULL DEFAULT true, sort_order integer NOT NULL DEFAULT 0,
  CONSTRAINT statement_items_company_statement_fkey FOREIGN KEY(company_id,statement_id) REFERENCES statements(company_id,id) ON DELETE CASCADE,
  CONSTRAINT statement_items_company_invoice_fkey FOREIGN KEY(company_id,invoice_id) REFERENCES invoices(company_id,id) ON DELETE RESTRICT,
  CONSTRAINT statement_items_identity_check CHECK(
    (invoice_id IS NOT NULL AND qbo_invoice_id IS NULL AND qbo_doc_number IS NULL)
    OR (invoice_id IS NULL AND qbo_invoice_id IS NOT NULL AND length(trim(qbo_invoice_id)) > 0
      AND qbo_doc_number IS NOT NULL AND length(trim(qbo_doc_number)) > 0))
);
CREATE UNIQUE INDEX IF NOT EXISTS statement_items_crm_unique ON statement_items(statement_id,invoice_id) WHERE invoice_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS statement_items_qbo_unique ON statement_items(statement_id,qbo_invoice_id) WHERE qbo_invoice_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS statement_items_order_idx ON statement_items(company_id,statement_id,sort_order);
