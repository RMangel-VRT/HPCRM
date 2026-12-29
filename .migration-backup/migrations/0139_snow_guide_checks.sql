-- SG3: the office's answer when a storm bill is well above or below its guide.
-- Additive and safe to re-run. No data statements.

CREATE TABLE IF NOT EXISTS snow_guide_checks (
  company_id varchar NOT NULL,
  snow_event_id varchar NOT NULL,
  customer_id varchar NOT NULL,
  level text,
  reason text,
  reason_note text,
  reason_direction text,
  print_on_invoice boolean NOT NULL DEFAULT false,
  frozen_band text,
  frozen_level text,
  frozen_price_cents integer,
  frozen_low_cents integer,
  frozen_high_cents integer,
  frozen_at timestamptz,
  updated_by_id varchar,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT snow_guide_checks_pkey PRIMARY KEY (snow_event_id, customer_id),
  CONSTRAINT snow_guide_checks_level_check CHECK (level IN ('light','full')),
  CONSTRAINT snow_guide_checks_reason_check CHECK (reason IN ('drifting','more_snow','ice','parked_cars','extra_areas','less_work','other')),
  CONSTRAINT snow_guide_checks_reason_direction_check CHECK (reason_direction IN ('above','below')),
  CONSTRAINT snow_guide_checks_frozen_band_check CHECK (frozen_band IN ('under_2','2_4','4_6','6_plus')),
  CONSTRAINT snow_guide_checks_frozen_level_check CHECK (frozen_level IN ('light','full')),
  CONSTRAINT snow_guide_checks_company_fk FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT snow_guide_checks_event_fk FOREIGN KEY (company_id, snow_event_id) REFERENCES snow_events(company_id, id) ON DELETE CASCADE,
  CONSTRAINT snow_guide_checks_customer_fk FOREIGN KEY (company_id, customer_id) REFERENCES customers(company_id, id) ON DELETE CASCADE,
  CONSTRAINT snow_guide_checks_updated_by_fk FOREIGN KEY (updated_by_id) REFERENCES users(id) ON DELETE SET NULL
);
