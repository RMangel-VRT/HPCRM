-- SN1: Company assets retain their role; seasonal rentals/subcontractor gear
-- have a separate owner. No sample data or customer backfill.
ALTER TABLE equipment ADD COLUMN IF NOT EXISTS snow_role text;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'equipment'::regclass AND conname = 'equipment_snow_role_check') THEN
    ALTER TABLE equipment ADD CONSTRAINT equipment_snow_role_check
      CHECK (snow_role IS NULL OR snow_role IN ('plow_truck','shovel_truck','skid_loader','atv','snowblower','spreader'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS seasons_company_id_id_key ON seasons(company_id, id);
CREATE TABLE IF NOT EXISTS snow_season_equipment (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id varchar NOT NULL,
  season_id varchar NOT NULL,
  name text NOT NULL,
  make_model text,
  snow_role text NOT NULL,
  ownership text NOT NULL,
  rental_vendor text,
  rental_rate text,
  rental_from date,
  rental_to date,
  subcontractor_id varchar,
  notes text,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT snow_season_equipment_company_id_fkey FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT snow_season_equipment_company_season_fkey FOREIGN KEY (company_id, season_id) REFERENCES seasons(company_id, id) ON DELETE CASCADE,
  CONSTRAINT snow_season_equipment_name_check CHECK (length(trim(name)) > 0),
  CONSTRAINT snow_season_equipment_role_check CHECK (snow_role IN ('plow_truck','shovel_truck','skid_loader','atv','snowblower','spreader')),
  CONSTRAINT snow_season_equipment_ownership_check CHECK (ownership IN ('rental','subcontractor')),
  CONSTRAINT snow_season_equipment_dates_check CHECK (rental_from IS NULL OR rental_to IS NULL OR rental_from <= rental_to)
);
CREATE INDEX IF NOT EXISTS snow_season_equipment_company_season_idx ON snow_season_equipment(company_id, season_id);
