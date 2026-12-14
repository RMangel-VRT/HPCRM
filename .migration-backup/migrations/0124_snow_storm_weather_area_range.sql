-- SB4b: Area-range snowfall columns on snow_storm_weather.
ALTER TABLE public.snow_storm_weather
  ADD COLUMN IF NOT EXISTS snowfall_low_in numeric(5,1),
  ADD COLUMN IF NOT EXISTS snowfall_high_in numeric(5,1),
  ADD COLUMN IF NOT EXISTS snowfall_observer_count integer,
  ADD COLUMN IF NOT EXISTS snowfall_flags text[] NOT NULL DEFAULT '{}';
