-- Committed before external writes; survives issue-transaction rollback.
ALTER TABLE invoice_qbo_pushes ADD COLUMN IF NOT EXISTS request_snapshot jsonb;
ALTER TABLE invoice_qbo_pushes ADD COLUMN IF NOT EXISTS qbo_realm_id text;
ALTER TABLE invoice_qbo_pushes ADD COLUMN IF NOT EXISTS qbo_environment text;
