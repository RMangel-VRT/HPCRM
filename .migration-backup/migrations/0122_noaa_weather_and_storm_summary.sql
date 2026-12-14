-- Additive SB4: NOAA weather station lookup cache and per-property snow storm weather + invoice summary.

CREATE TABLE IF NOT EXISTS weather_station_cache (
  lat4 numeric(8,4) NOT NULL,
  lng4 numeric(9,4) NOT NULL,
  stations jsonb NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT weather_station_cache_pkey PRIMARY KEY (lat4, lng4)
);

CREATE TABLE IF NOT EXISTS snow_storm_weather (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id varchar NOT NULL,
  snow_event_id varchar NOT NULL,
  customer_id varchar NOT NULL,
  lat real,
  lng real,
  obs_station_id text,
  obs_station_name text,
  obs_distance_mi numeric(5,1),
  snow_station_id text,
  snow_station_name text,
  snow_distance_mi numeric(5,1),
  snowfall_in numeric(5,1),
  snowfall_status text NOT NULL DEFAULT 'none_nearby',
  snow_started_at timestamptz,
  snow_ended_at timestamptz,
  low_temp_f integer,
  peak_gust_mph integer,
  refreeze boolean,
  facts jsonb,
  summary_text text,
  generated_summary_text text,
  summary_edited boolean NOT NULL DEFAULT false,
  weather_updated_after_edit boolean NOT NULL DEFAULT false,
  error_code text,
  error_message text,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT snow_storm_weather_event_customer_key UNIQUE (snow_event_id, customer_id),
  CONSTRAINT snow_storm_weather_company_fk FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT snow_storm_weather_event_fk FOREIGN KEY (snow_event_id) REFERENCES snow_events(id) ON DELETE CASCADE,
  CONSTRAINT snow_storm_weather_customer_fk FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE,
  CONSTRAINT snow_storm_weather_snowfall_status_check CHECK (snowfall_status IN ('reported','trace','waiting','none_nearby')),
  CONSTRAINT snow_storm_weather_error_code_check CHECK (error_code IS NULL OR error_code IN ('no_location','weather_failed'))
);

CREATE INDEX IF NOT EXISTS snow_storm_weather_company_event_idx
  ON snow_storm_weather(company_id, snow_event_id);
