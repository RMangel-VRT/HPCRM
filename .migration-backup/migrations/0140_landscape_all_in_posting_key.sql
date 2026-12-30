-- AI1: add the landscape_all_in posting key to the five posting-key CHECKs.
-- Idempotent DDL only. No production DML. ticket_work_lines is unchanged.

-- 1. estimate_lines.umbrella_key (14 estimate posting keys)
ALTER TABLE estimate_lines DROP CONSTRAINT IF EXISTS estimate_lines_umbrella_key_check;
ALTER TABLE estimate_lines DROP CONSTRAINT IF EXISTS estimate_lines_umbrella_check;
ALTER TABLE estimate_lines ADD CONSTRAINT estimate_lines_umbrella_check CHECK (
  umbrella_key IN (
    'plants', 'landscape_materials', 'irrigation_materials',
    'landscape_labor', 'irrigation_labor', 'fees_surcharges',
    'maintenance_labor', 'maintenance_materials', 'maintenance_equipment',
    'chemical_labor', 'chemical_materials',
    'landscape_equipment', 'irrigation_equipment',
    'landscape_all_in'
  )
);

-- 2. invoice_lines.category (all 20 posting keys)
ALTER TABLE invoice_lines DROP CONSTRAINT IF EXISTS invoice_lines_category_check;
ALTER TABLE invoice_lines ADD CONSTRAINT invoice_lines_category_check CHECK (
  category IN (
    'plants', 'landscape_materials', 'irrigation_materials',
    'landscape_labor', 'irrigation_labor', 'fees_surcharges',
    'grounds_contract', 'chemical_contract', 'snow_contract', 'snow_services',
    'maintenance_labor', 'maintenance_materials', 'maintenance_equipment',
    'chemical_labor', 'chemical_materials',
    'snow_materials', 'snow_equipment',
    'landscape_equipment', 'irrigation_equipment',
    'landscape_all_in'
  )
);

-- 3. qbo_umbrella_items.key (all 20 posting keys)
ALTER TABLE qbo_umbrella_items DROP CONSTRAINT IF EXISTS qbo_umbrella_items_key_check;
ALTER TABLE qbo_umbrella_items DROP CONSTRAINT IF EXISTS qbo_umbrella_items_key_v2_check;
ALTER TABLE qbo_umbrella_items DROP CONSTRAINT IF EXISTS qbo_umbrella_items_key_v3_check;
ALTER TABLE qbo_umbrella_items ADD CONSTRAINT qbo_umbrella_items_key_v3_check CHECK (
  key IN (
    'plants', 'landscape_materials', 'irrigation_materials',
    'landscape_labor', 'irrigation_labor', 'fees_surcharges',
    'grounds_contract', 'chemical_contract', 'snow_contract', 'snow_services',
    'maintenance_labor', 'maintenance_materials', 'maintenance_equipment',
    'chemical_labor', 'chemical_materials',
    'snow_materials', 'snow_equipment',
    'landscape_equipment', 'irrigation_equipment',
    'landscape_all_in'
  )
);

-- 4. estimate_quick_items.umbrella_key (14 estimate posting keys)
ALTER TABLE estimate_quick_items DROP CONSTRAINT IF EXISTS estimate_quick_items_umbrella_check;
ALTER TABLE estimate_quick_items DROP CONSTRAINT IF EXISTS estimate_quick_items_umbrella_key_check;
ALTER TABLE estimate_quick_items ADD CONSTRAINT estimate_quick_items_umbrella_key_check CHECK (
  umbrella_key IN (
    'plants', 'landscape_materials', 'irrigation_materials',
    'landscape_labor', 'irrigation_labor', 'fees_surcharges',
    'maintenance_labor', 'maintenance_materials', 'maintenance_equipment',
    'chemical_labor', 'chemical_materials',
    'landscape_equipment', 'irrigation_equipment',
    'landscape_all_in'
  )
);

-- 5. estimate_service_categories.default_umbrella_key (14 estimate posting keys)
ALTER TABLE estimate_service_categories DROP CONSTRAINT IF EXISTS estimate_service_categories_default_umbrella_key_check;
ALTER TABLE estimate_service_categories DROP CONSTRAINT IF EXISTS estimate_service_categories_key_check;
ALTER TABLE estimate_service_categories ADD CONSTRAINT estimate_service_categories_key_check CHECK (
  default_umbrella_key IN (
    'plants', 'landscape_materials', 'irrigation_materials',
    'landscape_labor', 'irrigation_labor', 'fees_surcharges',
    'maintenance_labor', 'maintenance_materials', 'maintenance_equipment',
    'chemical_labor', 'chemical_materials',
    'landscape_equipment', 'irrigation_equipment',
    'landscape_all_in'
  )
);
