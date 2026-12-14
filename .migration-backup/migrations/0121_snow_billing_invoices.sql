-- SB3: Allow snow_billing_line as an invoice line source type under a fresh constraint name,
-- and store company accumulation-check defaults in snow_billing_settings.
DO $$
BEGIN
  ALTER TABLE public.invoice_lines DROP CONSTRAINT IF EXISTS invoice_lines_source_type_check;
  ALTER TABLE public.invoice_lines DROP CONSTRAINT IF EXISTS invoice_lines_source_type_v2_check;
  ALTER TABLE public.invoice_lines DROP CONSTRAINT IF EXISTS invoice_lines_source_type_v3_check;
  ALTER TABLE public.invoice_lines
    ADD CONSTRAINT invoice_lines_source_type_v3_check
    CHECK (source_type IN (
      'estimate_line',
      'term_billing_month',
      'ticket',
      'ticket_work_line',
      'campaign_item',
      'snow_impact',
      'snow_billing_line',
      'manual'
    ));
END $$;

CREATE TABLE IF NOT EXISTS snow_billing_settings (
  company_id varchar PRIMARY KEY,
  accumulation_check_cents integer NOT NULL DEFAULT 7500,
  accumulation_check_detail text NOT NULL DEFAULT 'Storm near the trigger depth; property checked and measured, no service needed',
  updated_by_id varchar,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT snow_billing_settings_company_fk FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT snow_billing_settings_updated_by_fk FOREIGN KEY (updated_by_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT snow_billing_settings_cents_check CHECK (accumulation_check_cents >= 0)
);
