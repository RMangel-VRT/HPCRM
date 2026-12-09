-- TJ3: Allow ticket_work_line as an invoice line source type under a fresh constraint name.
-- Drops any historical constraint names so no narrower check remains alongside the widened one.
DO $$
BEGIN
  ALTER TABLE public.invoice_lines DROP CONSTRAINT IF EXISTS invoice_lines_source_type_check;
  ALTER TABLE public.invoice_lines DROP CONSTRAINT IF EXISTS invoice_lines_source_type_v2_check;
  ALTER TABLE public.invoice_lines
    ADD CONSTRAINT invoice_lines_source_type_v2_check
    CHECK (source_type IN (
      'estimate_line',
      'term_billing_month',
      'ticket',
      'ticket_work_line',
      'campaign_item',
      'snow_impact',
      'manual'
    ));
END $$;
