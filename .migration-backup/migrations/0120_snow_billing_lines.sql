-- Additive SB2: storm accumulation-check settings and editable contract-priced snow billing lines.
ALTER TABLE snow_events ADD COLUMN IF NOT EXISTS accumulation_check_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE snow_events ADD COLUMN IF NOT EXISTS accumulation_check_cents integer;
ALTER TABLE snow_events ADD COLUMN IF NOT EXISTS accumulation_check_scope text NOT NULL DEFAULT 'unserviced';

DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='snow_events'::regclass AND conname='snow_events_accumulation_check_cents_check') THEN
  ALTER TABLE snow_events ADD CONSTRAINT snow_events_accumulation_check_cents_check CHECK(accumulation_check_cents >= 0);
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='snow_events'::regclass AND conname='snow_events_accumulation_check_scope_check') THEN
  ALTER TABLE snow_events ADD CONSTRAINT snow_events_accumulation_check_scope_check CHECK(accumulation_check_scope IN ('unserviced','all'));
 END IF;
END $$;

CREATE TABLE IF NOT EXISTS snow_billing_lines (
 id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
 company_id varchar NOT NULL,
 snow_event_id varchar NOT NULL,
 customer_id varchar NOT NULL,
 term_id varchar,
 kind text NOT NULL,
 stop_work_id varchar,
 stop_id varchar,
 method text,
 rate_key text,
 description text NOT NULL,
 detail text,
 quantity numeric(12,2) NOT NULL,
 unit text NOT NULL,
 rate_cents integer,
 computed_quantity numeric(12,2),
 computed_rate_cents integer,
 edited boolean NOT NULL DEFAULT false,
 included boolean NOT NULL DEFAULT true,
 flags text[] NOT NULL DEFAULT '{}'::text[],
 sort_order integer NOT NULL DEFAULT 0,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT snow_billing_lines_company_fk FOREIGN KEY(company_id) REFERENCES companies(id) ON DELETE CASCADE,
 CONSTRAINT snow_billing_lines_event_fk FOREIGN KEY(snow_event_id) REFERENCES snow_events(id) ON DELETE CASCADE,
 CONSTRAINT snow_billing_lines_customer_fk FOREIGN KEY(customer_id) REFERENCES customers(id) ON DELETE CASCADE,
 CONSTRAINT snow_billing_lines_term_fk FOREIGN KEY(term_id) REFERENCES agreement_terms(id) ON DELETE SET NULL,
 CONSTRAINT snow_billing_lines_stop_work_fk FOREIGN KEY(stop_work_id) REFERENCES snow_stop_work(id) ON DELETE SET NULL,
 CONSTRAINT snow_billing_lines_stop_fk FOREIGN KEY(stop_id) REFERENCES snow_run_stops(id) ON DELETE SET NULL,
 CONSTRAINT snow_billing_lines_kind_check CHECK(kind IN ('service','ice_melt','check','added')),
 CONSTRAINT snow_billing_lines_method_check CHECK(method IS NULL OR method IN ('hand','snowblower','atv','plow','skid','ice_melt')),
 CONSTRAINT snow_billing_lines_quantity_check CHECK(quantity >= 0),
 CONSTRAINT snow_billing_lines_rate_cents_check CHECK(rate_cents >= 0),
 CONSTRAINT snow_billing_lines_computed_rate_cents_check CHECK(computed_rate_cents >= 0)
);

CREATE INDEX IF NOT EXISTS snow_billing_lines_event_customer_order_idx
  ON snow_billing_lines(snow_event_id, customer_id, sort_order);
