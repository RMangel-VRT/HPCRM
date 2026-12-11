-- Additive SB1: storm entry mode, optional team_id ("Our crew"), office-entered done stops without clock times, and per-stop work rows.
ALTER TABLE snow_events ADD COLUMN IF NOT EXISTS entry_mode text NOT NULL DEFAULT 'run_sheets';
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='snow_events'::regclass AND conname='snow_events_entry_mode_check') THEN
  ALTER TABLE snow_events ADD CONSTRAINT snow_events_entry_mode_check CHECK(entry_mode IN ('run_sheets','log'));
 END IF;
END $$;

ALTER TABLE snow_run_stops ALTER COLUMN team_id DROP NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS snow_run_stops_event_our_crew_customer_key
  ON snow_run_stops(snow_event_id, customer_id) WHERE team_id IS NULL;

-- Widen times check under a new constraint name so office-entered work rows can mark a stop done without clock times.
ALTER TABLE snow_run_stops DROP CONSTRAINT IF EXISTS snow_run_stops_times_check;
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='snow_run_stops'::regclass AND conname='snow_run_stops_times_v2_check') THEN
  ALTER TABLE snow_run_stops ADD CONSTRAINT snow_run_stops_times_v2_check CHECK(
   (status<>'on_site' OR (arrived_at IS NOT NULL AND left_at IS NULL)) AND
   (status<>'done' OR entered_by_office OR (arrived_at IS NOT NULL AND left_at IS NOT NULL)) AND
   (left_at IS NULL OR (arrived_at IS NOT NULL AND left_at>=arrived_at)));
 END IF;
END $$;

CREATE TABLE IF NOT EXISTS snow_stop_work (
 id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
 company_id varchar NOT NULL,
 stop_id varchar NOT NULL,
 method text NOT NULL,
 people integer NOT NULL DEFAULT 1,
 hours numeric(6,2) NOT NULL,
 created_by_id varchar,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT snow_stop_work_company_fk FOREIGN KEY(company_id) REFERENCES companies(id) ON DELETE CASCADE,
 CONSTRAINT snow_stop_work_stop_fk FOREIGN KEY(stop_id) REFERENCES snow_run_stops(id) ON DELETE CASCADE,
 CONSTRAINT snow_stop_work_created_by_fk FOREIGN KEY(created_by_id) REFERENCES users(id) ON DELETE SET NULL,
 CONSTRAINT snow_stop_work_method_check CHECK(method IN ('hand','snowblower','atv','plow','skid','ice_melt')),
 CONSTRAINT snow_stop_work_people_check CHECK(people >= 1),
 CONSTRAINT snow_stop_work_hours_check CHECK(hours >= 0 AND hours <= 99),
 CONSTRAINT snow_stop_work_stop_method_key UNIQUE(stop_id, method)
);
CREATE INDEX IF NOT EXISTS snow_stop_work_company_stop_idx ON snow_stop_work(company_id, stop_id);
