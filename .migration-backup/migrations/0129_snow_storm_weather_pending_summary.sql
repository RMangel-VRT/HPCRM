-- SB4d: Store newly generated Storm summary text when work is corrected on Review after a manual summary edit
ALTER TABLE snow_storm_weather
  ADD COLUMN IF NOT EXISTS pending_summary_text text;
