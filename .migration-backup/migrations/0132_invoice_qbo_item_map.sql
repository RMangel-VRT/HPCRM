-- RC2: Issued invoices keep the QuickBooks items they first posted to.
-- Nullable { postingKey: qboItemId } map. Idempotent DDL only; no data backfill.
-- Invoices issued before RC2 are filled by the admin "Freeze issued invoices"
-- action, never automatically.

ALTER TABLE invoices
  ADD COLUMN IF NOT EXISTS qbo_item_map jsonb;
