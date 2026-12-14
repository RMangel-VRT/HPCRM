-- SB4a: Storm-level weather refresh status on snow_events.
ALTER TABLE public.snow_events
  ADD COLUMN IF NOT EXISTS weather_status text NOT NULL DEFAULT 'idle',
  ADD COLUMN IF NOT EXISTS weather_status_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'snow_events_weather_status_check'
  ) THEN
    ALTER TABLE public.snow_events
      ADD CONSTRAINT snow_events_weather_status_check
      CHECK (weather_status IN ('idle','running','done','failed'));
  END IF;
END $$;
