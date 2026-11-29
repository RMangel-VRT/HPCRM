-- Keep estimate umbrella constraints at six; only QBO bindings gain contract identities.
ALTER TABLE qbo_umbrella_items DROP CONSTRAINT IF EXISTS qbo_umbrella_items_key_check;
ALTER TABLE qbo_umbrella_items DROP CONSTRAINT IF EXISTS qbo_umbrella_items_check;
ALTER TABLE qbo_umbrella_items DROP CONSTRAINT IF EXISTS qbo_umbrella_items_key_v2_check;
ALTER TABLE qbo_umbrella_items ADD CONSTRAINT qbo_umbrella_items_key_v2_check
  CHECK (key IN ('plants','landscape_materials','irrigation_materials','landscape_labor',
    'irrigation_labor','fees_surcharges','grounds_contract','chemical_contract','snow_contract','snow_services'));

CREATE TABLE IF NOT EXISTS invoice_component_categories (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id varchar NOT NULL,
  component text NOT NULL,
  category text NOT NULL,
  CONSTRAINT invoice_component_categories_company_id_fkey FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT invoice_component_categories_name_check CHECK (component = trim(component) AND length(component) BETWEEN 1 AND 150),
  CONSTRAINT invoice_component_categories_category_check CHECK (category IN ('grounds_contract','chemical_contract','snow_contract'))
);
CREATE UNIQUE INDEX IF NOT EXISTS invoice_component_categories_company_name_idx
  ON invoice_component_categories(company_id, component);

INSERT INTO qbo_umbrella_items (company_id, key, label, description, sort_order)
SELECT c.id, v.key, v.label, v.description, v.sort_order FROM companies c
CROSS JOIN (VALUES
  ('grounds_contract','Contract - Grounds Maintenance','Monthly grounds contract billing.',6),
  ('chemical_contract','Contract - Chemical','Monthly chemical contract billing.',7),
  ('snow_contract','Contract - Snow','Monthly snow contract billing.',8),
  ('snow_services','Snow - Per Event','Per-event snow services; reserved for future billing.',9)
) AS v(key,label,description,sort_order)
ON CONFLICT (company_id,key) DO NOTHING;
