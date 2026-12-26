-- RC5: the QuickBooks income account ID behind each cached item.
-- Nullable, no backfill: rows fill in on the next "Pull items".
ALTER TABLE qbo_item_cache ADD COLUMN IF NOT EXISTS income_account_id text;
