-- SN4: additive planning owners. Roster and plan writes share the company lock.
CREATE TABLE IF NOT EXISTS snow_site_settings (
 company_id varchar NOT NULL, customer_id varchar NOT NULL,
 priority_tag text, map_requested_on date, notes text,
 created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now(),
 CONSTRAINT snow_site_settings_pkey PRIMARY KEY(company_id, customer_id),
 CONSTRAINT snow_site_settings_priority_check CHECK(priority_tag IN ('open_by_7am','daytime_traffic')),
 CONSTRAINT snow_site_settings_company_fk FOREIGN KEY(company_id) REFERENCES companies(id) ON DELETE CASCADE,
 CONSTRAINT snow_site_settings_customer_fk FOREIGN KEY(company_id,customer_id) REFERENCES customers(company_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS snow_plan_needs (
 id varchar PRIMARY KEY DEFAULT gen_random_uuid(), company_id varchar NOT NULL,
 season_id varchar NOT NULL, customer_id varchar NOT NULL, method text NOT NULL,
 team_id varchar REFERENCES snow_teams(id) ON DELETE SET NULL,
 trigger_override_inches numeric(4,1), override_reason text, scope_note text,
 created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now(),
 CONSTRAINT snow_plan_needs_season_customer_method_key UNIQUE(season_id,customer_id,method),
 CONSTRAINT snow_plan_needs_method_check CHECK(method IN ('hand','snowblower','atv','plow','skid','ice_melt')),
 CONSTRAINT snow_plan_needs_override_check CHECK(
 (trigger_override_inches IS NULL AND override_reason IS NULL) OR
 (trigger_override_inches IS NOT NULL AND override_reason IS NOT NULL AND length(trim(override_reason))>0)),
 CONSTRAINT snow_plan_needs_depth_check CHECK(trigger_override_inches>=0 AND (method<>'ice_melt' OR trigger_override_inches IS NULL)),
 CONSTRAINT snow_plan_needs_company_fk FOREIGN KEY(company_id) REFERENCES companies(id) ON DELETE CASCADE,
 CONSTRAINT snow_plan_needs_season_fk FOREIGN KEY(company_id,season_id) REFERENCES seasons(company_id,id) ON DELETE CASCADE,
 CONSTRAINT snow_plan_needs_customer_fk FOREIGN KEY(company_id,customer_id) REFERENCES customers(company_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS snow_plan_needs_company_season_idx ON snow_plan_needs(company_id,season_id);
CREATE TABLE IF NOT EXISTS snow_team_stops (
 company_id varchar NOT NULL, team_id varchar NOT NULL, customer_id varchar NOT NULL, sort_order integer NOT NULL,
 CONSTRAINT snow_team_stops_pkey PRIMARY KEY(team_id,customer_id),
 CONSTRAINT snow_team_stops_order_check CHECK(sort_order>=0),
 CONSTRAINT snow_team_stops_company_fk FOREIGN KEY(company_id) REFERENCES companies(id) ON DELETE CASCADE,
 CONSTRAINT snow_team_stops_team_fk FOREIGN KEY(company_id,team_id) REFERENCES snow_teams(company_id,id) ON DELETE CASCADE,
 CONSTRAINT snow_team_stops_customer_fk FOREIGN KEY(company_id,customer_id) REFERENCES customers(company_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS snow_team_stops_company_team_order_idx ON snow_team_stops(company_id,team_id,sort_order);
