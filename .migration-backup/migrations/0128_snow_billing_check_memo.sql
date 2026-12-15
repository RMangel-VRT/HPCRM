-- SB4c: fixed invoice memo wording for accumulation-check-only snow invoices
ALTER TABLE snow_billing_settings
  ADD COLUMN IF NOT EXISTS accumulation_check_memo text NOT NULL
  DEFAULT 'Accumulation check: our crew visited and measured the property during this storm. Snow depth was not confirmed to meet your contract''s trigger at the time of the visit, so no plowing or shoveling was performed.';
