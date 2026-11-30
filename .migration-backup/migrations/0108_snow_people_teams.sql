-- SN2: independent snow rosters; no customer or mockup-data backfill.
CREATE TABLE IF NOT EXISTS subcontractors (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(), company_id varchar NOT NULL,
  name text NOT NULL, contact_name text, phone text, email text,
  handles text[] NOT NULL DEFAULT '{}', has_app_login boolean NOT NULL DEFAULT false,
  user_id varchar, coi_expires_on date, coi_file_path text,
  is_active boolean NOT NULL DEFAULT true, notes text,
  created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT subcontractors_company_id_id_key UNIQUE(company_id,id),
  CONSTRAINT subcontractors_name_check CHECK(length(trim(name)) > 0),
  CONSTRAINT subcontractors_company_id_fkey FOREIGN KEY(company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT subcontractors_user_id_fkey FOREIGN KEY(user_id) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS snow_people (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(), company_id varchar NOT NULL,
  name text NOT NULL, phone text, roles text[] NOT NULL DEFAULT '{}', user_id varchar,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT snow_people_company_id_id_key UNIQUE(company_id,id),
  CONSTRAINT snow_people_company_user_key UNIQUE(company_id,user_id),
  CONSTRAINT snow_people_name_check CHECK(length(trim(name)) > 0),
  CONSTRAINT snow_people_roles_check CHECK(roles <@ ARRAY['shoveler','truck_driver','skid_driver','atv_driver']::text[]),
  CONSTRAINT snow_people_company_id_fkey FOREIGN KEY(company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT snow_people_user_id_fkey FOREIGN KEY(user_id) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS snow_teams (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(), company_id varchar NOT NULL,
  season_id varchar NOT NULL, name text NOT NULL, color text, kind text NOT NULL,
  leader_person_id varchar, subcontractor_id varchar, methods text[] NOT NULL DEFAULT '{}',
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT snow_teams_company_id_id_key UNIQUE(company_id,id),
  CONSTRAINT snow_teams_name_check CHECK(length(trim(name)) > 0),
  CONSTRAINT snow_teams_kind_check CHECK(
    (kind = 'crew' AND leader_person_id IS NOT NULL AND subcontractor_id IS NULL) OR
    (kind = 'subcontractor' AND subcontractor_id IS NOT NULL AND leader_person_id IS NULL)),
  CONSTRAINT snow_teams_methods_check CHECK(methods <@ ARRAY['hand','snowblower','atv','plow','skid','ice_melt']::text[]),
  CONSTRAINT snow_teams_company_id_fkey FOREIGN KEY(company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT snow_teams_company_season_fkey FOREIGN KEY(company_id,season_id) REFERENCES seasons(company_id,id) ON DELETE CASCADE,
  CONSTRAINT snow_teams_company_leader_fkey FOREIGN KEY(company_id,leader_person_id) REFERENCES snow_people(company_id,id),
  CONSTRAINT snow_teams_company_subcontractor_fkey FOREIGN KEY(company_id,subcontractor_id) REFERENCES subcontractors(company_id,id)
);
CREATE INDEX IF NOT EXISTS snow_teams_company_season_idx ON snow_teams(company_id,season_id);
CREATE TABLE IF NOT EXISTS snow_team_members (
  company_id varchar NOT NULL, team_id varchar NOT NULL, person_id varchar NOT NULL,
  CONSTRAINT snow_team_members_pkey PRIMARY KEY(team_id,person_id),
  CONSTRAINT snow_team_members_company_id_fkey FOREIGN KEY(company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT snow_team_members_company_team_fkey FOREIGN KEY(company_id,team_id) REFERENCES snow_teams(company_id,id) ON DELETE CASCADE,
  CONSTRAINT snow_team_members_company_person_fkey FOREIGN KEY(company_id,person_id) REFERENCES snow_people(company_id,id)
);
CREATE INDEX IF NOT EXISTS snow_team_members_company_person_idx ON snow_team_members(company_id,person_id);
CREATE TABLE IF NOT EXISTS snow_team_equipment (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(), company_id varchar NOT NULL, team_id varchar NOT NULL,
  equipment_id varchar, season_equipment_id varchar,
  CONSTRAINT snow_team_equipment_one_item_check CHECK((equipment_id IS NOT NULL) <> (season_equipment_id IS NOT NULL)),
  CONSTRAINT snow_team_equipment_company_id_fkey FOREIGN KEY(company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT snow_team_equipment_company_team_fkey FOREIGN KEY(company_id,team_id) REFERENCES snow_teams(company_id,id) ON DELETE CASCADE,
  CONSTRAINT snow_team_equipment_equipment_id_fkey FOREIGN KEY(equipment_id) REFERENCES equipment(id) ON DELETE CASCADE,
  CONSTRAINT snow_team_equipment_season_equipment_id_fkey FOREIGN KEY(season_equipment_id) REFERENCES snow_season_equipment(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS snow_team_equipment_company_team_idx ON snow_team_equipment(company_id,team_id);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='snow_season_equipment'::regclass AND conname='snow_season_equipment_company_subcontractor_fkey') THEN
    ALTER TABLE snow_season_equipment ADD CONSTRAINT snow_season_equipment_company_subcontractor_fkey
      FOREIGN KEY(company_id,subcontractor_id) REFERENCES subcontractors(company_id,id);
  END IF;
END $$;
