-- IC6: QuickBooks owns payment facts; this row alone owns company pull timing.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS paid_at timestamp;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS qbo_observed_sync_token text;
CREATE TABLE IF NOT EXISTS invoice_payment_pulls (
  company_id varchar PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  last_checked_at timestamp NOT NULL
);
