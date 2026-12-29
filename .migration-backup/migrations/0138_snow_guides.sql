-- SG2: storm guide per property. Additive and safe to re-run.
-- No data statements: nothing is backfilled and no price or rate is stored.

CREATE TABLE IF NOT EXISTS snow_guides (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id varchar NOT NULL,
  season_id varchar NOT NULL,
  customer_id varchar NOT NULL,
  light_max_hand_hours numeric(8,2),
  approved_at timestamptz,
  approved_by_id varchar,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT snow_guides_company_season_customer_key UNIQUE (company_id, season_id, customer_id),
  CONSTRAINT snow_guides_company_id_key UNIQUE (company_id, id),
  CONSTRAINT snow_guides_company_fk FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT snow_guides_season_fk FOREIGN KEY (company_id, season_id) REFERENCES seasons(company_id, id) ON DELETE CASCADE,
  CONSTRAINT snow_guides_customer_fk FOREIGN KEY (company_id, customer_id) REFERENCES customers(company_id, id) ON DELETE CASCADE,
  CONSTRAINT snow_guides_approved_by_fk FOREIGN KEY (approved_by_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS snow_guide_standards (
  company_id varchar NOT NULL,
  guide_id varchar NOT NULL,
  level text NOT NULL,
  band text NOT NULL,
  measure text NOT NULL,
  quantity numeric(12,2) NOT NULL,
  source text NOT NULL,
  storms_used integer,
  CONSTRAINT snow_guide_standards_pkey PRIMARY KEY (guide_id, level, band, measure),
  CONSTRAINT snow_guide_standards_level_check CHECK (level IN ('light','full')),
  CONSTRAINT snow_guide_standards_band_check CHECK (band IN ('under_2','2_4','4_6','6_plus')),
  CONSTRAINT snow_guide_standards_measure_check CHECK (measure IN ('hand','snowblower','atv','plow','skid','ice_melt','ice_melt_lbs')),
  CONSTRAINT snow_guide_standards_quantity_check CHECK (quantity >= 0),
  CONSTRAINT snow_guide_standards_source_check CHECK (source IN ('history','manual')),
  CONSTRAINT snow_guide_standards_guide_fk FOREIGN KEY (company_id, guide_id) REFERENCES snow_guides(company_id, id) ON DELETE CASCADE
);

ALTER TABLE snow_billing_settings ADD COLUMN IF NOT EXISTS guide_tolerance_pct integer NOT NULL DEFAULT 20
  CONSTRAINT snow_billing_settings_guide_tolerance_check CHECK (guide_tolerance_pct BETWEEN 5 AND 50);
