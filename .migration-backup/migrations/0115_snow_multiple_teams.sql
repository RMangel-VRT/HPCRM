-- SN6: owner-approved removal of only the old one-method constraint.
ALTER TABLE snow_plan_needs DROP CONSTRAINT IF EXISTS snow_plan_needs_season_customer_method_key;
CREATE UNIQUE INDEX IF NOT EXISTS snow_plan_needs_assigned_key
 ON snow_plan_needs(season_id, customer_id, method, team_id) WHERE team_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS snow_plan_needs_unassigned_key
 ON snow_plan_needs(season_id, customer_id, method) WHERE team_id IS NULL;
