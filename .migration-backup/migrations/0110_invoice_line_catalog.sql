-- IC12: invoice lines use the estimate line editor.
-- Adds the estimate line identity (type, detail, catalog references, cost) to
-- invoice lines and widens the rate source to the estimate price sources.
-- Additive and idempotent; existing rows keep NULL line_type (edited like custom).

ALTER TABLE invoice_lines ADD COLUMN IF NOT EXISTS line_type text;
ALTER TABLE invoice_lines ADD COLUMN IF NOT EXISTS detail text;
ALTER TABLE invoice_lines ADD COLUMN IF NOT EXISTS plant_catalog_item_id varchar;
ALTER TABLE invoice_lines ADD COLUMN IF NOT EXISTS hardscape_catalog_item_id varchar;
ALTER TABLE invoice_lines ADD COLUMN IF NOT EXISTS irrigation_catalog_item_id varchar;
ALTER TABLE invoice_lines ADD COLUMN IF NOT EXISTS quick_item_id varchar;
ALTER TABLE invoice_lines ADD COLUMN IF NOT EXISTS unit_cost_cents integer;

ALTER TABLE invoice_lines DROP CONSTRAINT IF EXISTS invoice_lines_line_type_check;
ALTER TABLE invoice_lines ADD CONSTRAINT invoice_lines_line_type_check CHECK (
  line_type IS NULL OR line_type IN ('plant','hardscape','irrigation','labor','service','equipment','fee','custom'));
ALTER TABLE invoice_lines DROP CONSTRAINT IF EXISTS invoice_lines_unit_cost_check;
ALTER TABLE invoice_lines ADD CONSTRAINT invoice_lines_unit_cost_check CHECK (
  unit_cost_cents IS NULL OR unit_cost_cents >= 0);

-- Remove every historical rate-source check name before adding the widened one.
ALTER TABLE invoice_lines DROP CONSTRAINT IF EXISTS invoice_lines_rate_source_check;
ALTER TABLE invoice_lines DROP CONSTRAINT IF EXISTS invoice_lines_rate_source_check1;
ALTER TABLE invoice_lines DROP CONSTRAINT IF EXISTS invoice_lines_rate_source_v2_check;
ALTER TABLE invoice_lines ADD CONSTRAINT invoice_lines_rate_source_v2_check CHECK (
  rate_source IS NULL OR rate_source IN ('contract','rate_card','quoted','estimate','catalog','quick_list','manual'));

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'invoice_lines_plant_catalog_item_id_fkey') THEN
    ALTER TABLE invoice_lines ADD CONSTRAINT invoice_lines_plant_catalog_item_id_fkey
      FOREIGN KEY (plant_catalog_item_id) REFERENCES plant_catalog_items(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'invoice_lines_hardscape_catalog_item_id_fkey') THEN
    ALTER TABLE invoice_lines ADD CONSTRAINT invoice_lines_hardscape_catalog_item_id_fkey
      FOREIGN KEY (hardscape_catalog_item_id) REFERENCES hardscape_catalog_items(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'invoice_lines_irrigation_catalog_item_id_fkey') THEN
    ALTER TABLE invoice_lines ADD CONSTRAINT invoice_lines_irrigation_catalog_item_id_fkey
      FOREIGN KEY (irrigation_catalog_item_id) REFERENCES irrigation_catalog_items(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'invoice_lines_quick_item_id_fkey') THEN
    ALTER TABLE invoice_lines ADD CONSTRAINT invoice_lines_quick_item_id_fkey
      FOREIGN KEY (quick_item_id) REFERENCES estimate_quick_items(id) ON DELETE SET NULL;
  END IF;
END $$;
