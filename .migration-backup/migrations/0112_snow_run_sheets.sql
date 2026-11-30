-- Additive SN5. No historical events or real-customer backfill.
ALTER TABLE snow_events ADD COLUMN IF NOT EXISTS timing text NOT NULL DEFAULT 'overnight';
ALTER TABLE snow_events ADD COLUMN IF NOT EXISTS trigger_inches numeric(4,1);
ALTER TABLE snow_events ADD COLUMN IF NOT EXISTS season_id varchar;
ALTER TABLE snow_event_property_impacts ADD COLUMN IF NOT EXISTS run_sheet_managed boolean NOT NULL DEFAULT false;
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='snow_events'::regclass AND conname='snow_events_company_id_id_key') THEN
  ALTER TABLE snow_events ADD CONSTRAINT snow_events_company_id_id_key UNIQUE(company_id,id);
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='snow_events'::regclass AND conname='snow_events_company_season_fk') THEN
  ALTER TABLE snow_events ADD CONSTRAINT snow_events_company_season_fk FOREIGN KEY(company_id,season_id) REFERENCES seasons(company_id,id);
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='snow_events'::regclass AND conname='snow_events_timing_check') THEN
  ALTER TABLE snow_events ADD CONSTRAINT snow_events_timing_check CHECK(timing IN ('overnight','daytime','weekend'));
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='snow_events'::regclass AND conname='snow_events_depth_check') THEN
  ALTER TABLE snow_events ADD CONSTRAINT snow_events_depth_check CHECK(trigger_inches >= 0);
 END IF;
END $$;
CREATE TABLE IF NOT EXISTS snow_run_stops (
 id varchar PRIMARY KEY DEFAULT gen_random_uuid(), company_id varchar NOT NULL,
 snow_event_id varchar NOT NULL, team_id varchar NOT NULL, customer_id varchar NOT NULL,
 methods text[] NOT NULL, sort_order integer NOT NULL, status text NOT NULL DEFAULT 'waiting',
 arrived_at timestamptz, left_at timestamptz, entered_by_office boolean NOT NULL DEFAULT false, skip_reason text,
 moved_from_team_id varchar, one_off boolean NOT NULL DEFAULT false, one_off_reason text,
 ice_melt_lbs numeric, unclear_trigger boolean NOT NULL DEFAULT false,
 scope_notes jsonb NOT NULL DEFAULT '{}'::jsonb, priority_tag text, site_notes text,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT snow_run_stops_company_fk FOREIGN KEY(company_id) REFERENCES companies(id) ON DELETE CASCADE,
 CONSTRAINT snow_run_stops_event_team_customer_key UNIQUE(snow_event_id,team_id,customer_id),
 CONSTRAINT snow_run_stops_event_fk FOREIGN KEY(company_id,snow_event_id) REFERENCES snow_events(company_id,id) ON DELETE CASCADE,
 CONSTRAINT snow_run_stops_team_fk FOREIGN KEY(company_id,team_id) REFERENCES snow_teams(company_id,id),
 CONSTRAINT snow_run_stops_from_team_fk FOREIGN KEY(company_id,moved_from_team_id) REFERENCES snow_teams(company_id,id),
 CONSTRAINT snow_run_stops_customer_fk FOREIGN KEY(company_id,customer_id) REFERENCES customers(company_id,id),
 CONSTRAINT snow_run_stops_status_check CHECK(status IN ('waiting','on_site','done','skipped')),
 CONSTRAINT snow_run_stops_methods_check CHECK(cardinality(methods)>0 AND methods <@ ARRAY['hand','snowblower','atv','plow','skid','ice_melt']::text[]),
 CONSTRAINT snow_run_stops_order_check CHECK(sort_order>=0),
 CONSTRAINT snow_run_stops_ice_check CHECK(ice_melt_lbs>=0),
 CONSTRAINT snow_run_stops_times_check CHECK(
  (status<>'on_site' OR (arrived_at IS NOT NULL AND left_at IS NULL)) AND
  (status<>'done' OR (arrived_at IS NOT NULL AND left_at IS NOT NULL)) AND
  (left_at IS NULL OR (arrived_at IS NOT NULL AND left_at>=arrived_at))),
 CONSTRAINT snow_run_stops_reasons_check CHECK(
  (status<>'skipped' OR (skip_reason IS NOT NULL AND length(trim(skip_reason))>0)) AND
  (NOT one_off OR (one_off_reason IS NOT NULL AND length(trim(one_off_reason))>0)))
);
CREATE UNIQUE INDEX IF NOT EXISTS snow_run_stops_one_on_site_idx ON snow_run_stops(company_id,snow_event_id,team_id) WHERE status='on_site';
CREATE TABLE IF NOT EXISTS snow_event_log (
 id varchar PRIMARY KEY DEFAULT gen_random_uuid(), company_id varchar NOT NULL,
 snow_event_id varchar NOT NULL, at timestamptz NOT NULL DEFAULT now(), user_id varchar NOT NULL, text text NOT NULL,
 CONSTRAINT snow_event_log_company_fk FOREIGN KEY(company_id) REFERENCES companies(id) ON DELETE CASCADE,
 CONSTRAINT snow_event_log_user_fk FOREIGN KEY(user_id) REFERENCES users(id),
 CONSTRAINT snow_event_log_event_fk FOREIGN KEY(company_id,snow_event_id) REFERENCES snow_events(company_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS snow_event_log_event_at_idx ON snow_event_log(company_id,snow_event_id,at);
-- Log entries are inserted only by appendStormLog. No entry update/delete API.
-- Event deletion cascades its history, preserving the existing Delete behavior.
