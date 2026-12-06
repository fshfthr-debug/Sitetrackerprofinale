-- 005_4d_digital_twin_progress.sql — 4D progress: the real footprint, its storeys, and the
-- quantities that roll up by floor.
--
-- The map already stores geometry as GeoJSON in JSONB (gis_datasets), deliberately without
-- PostGIS, so the building footprint lives the same way: exact corner coordinates in
-- projects.footprint_geojson, in EPSG:4326, as a Polygon or MultiPolygon.
--
-- A storey row is the join between three things that used to be unrelated: the IFC storey the
-- model was authored with (ifc_storey_guid), the level a site engineer logs progress against
-- (completion_pct, status) and the money measured for it (boq_measurements.storey_id).
--
-- Applied by hand, in filename order, after a backup (DEPLOYMENT.md section 10). Re-running the
-- file changes nothing.

-- ---------------------------------------------------------------------------
-- 1. The site: exact footprint and the level count the building was designed with
-- ---------------------------------------------------------------------------
ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS footprint_geojson JSONB,
  -- G + 5 is six levels, because Ground is a level: storey_index 0 .. 5.
  ADD COLUMN IF NOT EXISTS total_storeys INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS typical_storey_height_m NUMERIC(6,3) NOT NULL DEFAULT 3.2;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'projects_total_storeys_range') THEN
    ALTER TABLE projects
      ADD CONSTRAINT projects_total_storeys_range
      CHECK (total_storeys BETWEEN 1 AND 200) NOT VALID;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'projects_storey_height_range') THEN
    ALTER TABLE projects
      ADD CONSTRAINT projects_storey_height_range
      CHECK (typical_storey_height_m > 0 AND typical_storey_height_m <= 10) NOT VALID;
  END IF;

  -- Enough structure to refuse a number or an array where a geometry was expected, and to
  -- refuse a geometry with no type. The ring coordinates themselves are validated by the API,
  -- which is the only writer.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'projects_footprint_is_geojson') THEN
    ALTER TABLE projects
      ADD CONSTRAINT projects_footprint_is_geojson
      CHECK (
        footprint_geojson IS NULL
        OR (jsonb_typeof(footprint_geojson) = 'object' AND footprint_geojson ? 'type')
      ) NOT VALID;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2. Storeys of a project
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'storey_status') THEN
    CREATE TYPE storey_status AS ENUM ('not_started', 'in_progress', 'completed', 'verified');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS project_storeys (
  id              SERIAL PRIMARY KEY,
  project_id      INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  -- 0 is Ground, 1 is G+1. The twin draws the building in this order, never by name.
  storey_index    INTEGER NOT NULL,
  storey_name     VARCHAR(40) NOT NULL,
  elevation_m     NUMERIC(12,3) NOT NULL DEFAULT 0,
  completion_pct  NUMERIC(5,2) NOT NULL DEFAULT 0,
  status          storey_status NOT NULL DEFAULT 'not_started',
  -- The IfcBuildingStorey this level came from, when the project has an IFC model. Kept as the
  -- authored GUID so a re-import can match levels instead of duplicating them.
  ifc_storey_guid VARCHAR(64),
  created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (project_id, storey_index),
  CHECK (storey_index >= 0 AND storey_index <= 200),
  CHECK (completion_pct >= 0 AND completion_pct <= 100)
);

CREATE INDEX IF NOT EXISTS idx_project_storeys_project
  ON project_storeys(project_id, storey_index);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'project_storeys_completed_is_100') THEN
    -- A storey called complete that is 40% done is a reporting bug, not a state.
    ALTER TABLE project_storeys
      ADD CONSTRAINT project_storeys_completed_is_100
      CHECK (status NOT IN ('completed', 'verified') OR completion_pct = 100) NOT VALID;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 3. Give the quantities a floor
-- ---------------------------------------------------------------------------
-- Both tables are guarded: this file is alphabetically before the 2026-* migrations, and on a
-- database that has not run 2026-12-04-payment-certificates.sql yet boq_measurements does not
-- exist. Order therefore does not matter, which is what "safe to apply" has to mean when each
-- file is run by hand.
DO $$
BEGIN
  IF to_regclass('public.boq_measurements') IS NOT NULL THEN
    ALTER TABLE boq_measurements
      ADD COLUMN IF NOT EXISTS storey_id INTEGER REFERENCES project_storeys(id) ON DELETE SET NULL;
    CREATE INDEX IF NOT EXISTS idx_boq_measurements_storey
      ON boq_measurements(storey_id) WHERE storey_id IS NOT NULL;
  ELSE
    RAISE NOTICE 'boq_measurements does not exist yet; run this file again after 2026-12-04-payment-certificates.sql';
  END IF;

  IF to_regclass('public.bim_components') IS NOT NULL THEN
    ALTER TABLE bim_components
      ADD COLUMN IF NOT EXISTS storey_id INTEGER REFERENCES project_storeys(id) ON DELETE SET NULL;
    CREATE INDEX IF NOT EXISTS idx_bim_components_storey
      ON bim_components(storey_id) WHERE storey_id IS NOT NULL;
  ELSE
    RAISE NOTICE 'bim_components does not exist yet; run this file again after database/schema.sql';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 4. Levels for projects that already set their storey count, so the twin has floors to draw
-- ---------------------------------------------------------------------------
INSERT INTO project_storeys (project_id, storey_index, storey_name, elevation_m, completion_pct, status)
SELECT p.id,
       level.i,
       CASE WHEN level.i = 0 THEN 'G' ELSE 'G+' || level.i END,
       ROUND((level.i * p.typical_storey_height_m)::numeric, 3),
       0,
       'not_started'::storey_status
  FROM projects p
  CROSS JOIN LATERAL generate_series(0, p.total_storeys - 1) AS level(i)
 WHERE p.total_storeys > 1
   AND NOT EXISTS (SELECT 1 FROM project_storeys s WHERE s.project_id = p.id)
ON CONFLICT (project_id, storey_index) DO NOTHING;
