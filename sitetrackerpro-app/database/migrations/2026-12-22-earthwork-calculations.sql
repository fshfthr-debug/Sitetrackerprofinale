-- ==================== MIGRATION: EARTHWORK CALCULATION RECORDS ====================
-- Turns the DEM cut-and-fill result into a saved, versioned, auditable engineering record that
-- can be linked to a BOQ item and a measurement.
--
--   earthwork_calculations        one row = one immutable calculation version
--   earthwork_calculation_links   append-only evidence <-> commercial link with variance decision
--   project_earthwork_settings    per-project variance threshold and explanation rule
--
-- Also adds one nullable column to boq_measurements and widens the evidence entity_type check
-- so photos can be attached to a saved calculation.
--
-- Safe to re-run: every statement is IF NOT EXISTS or guarded, so a second run changes nothing.
-- Apply with:
--   psql "$DATABASE_URL" -1 -f database/migrations/2026-12-22-earthwork-calculations.sql
-- A fresh install gets the same tables from database/schema.sql; keep the two in step.
-- There is no backfill. Existing projects simply have no saved calculations until one is saved.
--
-- ROLLBACK (down) — run by hand from the companion file, which also restores the old evidence
-- trigger function and refuses to drop history when earthwork evidence rows still exist:
--   psql "$DATABASE_URL" -1 -f database/migrations/2026-12-22-earthwork-calculations-down.sql

-- ---------------------------------------------------------------------------------------------
-- 1. Project earthwork settings (thresholds)
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS project_earthwork_settings (
  project_id              INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  variance_threshold_pct  NUMERIC(6,3)  NOT NULL DEFAULT 5.0 CHECK (variance_threshold_pct >= 0),
  min_variance_m3         NUMERIC(14,3) NOT NULL DEFAULT 0   CHECK (min_variance_m3 >= 0),
  explanation_min_chars   INTEGER       NOT NULL DEFAULT 10  CHECK (explanation_min_chars >= 0),
  updated_at              TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_by              INTEGER REFERENCES users(id) ON DELETE SET NULL
);

-- ---------------------------------------------------------------------------------------------
-- 2. Earthwork calculations: immutable calculation versions
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS earthwork_calculations (
  id                     SERIAL PRIMARY KEY,
  project_id             INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  lineage_id             UUID NOT NULL,
  version_no             INTEGER NOT NULL CHECK (version_no >= 1),
  supersedes_id          INTEGER REFERENCES earthwork_calculations(id) ON DELETE SET NULL,
  reason                 TEXT,

  -- Measured (current) survey, with a snapshot that survives survey deletion.
  terrain_survey_id      INTEGER REFERENCES terrain_surveys(id) ON DELETE SET NULL,
  survey_name            VARCHAR(255),
  survey_sha256          VARCHAR(64),
  survey_epsg            INTEGER,
  survey_crs             VARCHAR(40),
  survey_vertical_datum  VARCHAR(80),
  survey_bounds          JSONB,

  -- Comparison DEM, with a snapshot; NULL when the design surface is a fixed elevation.
  baseline_survey_id     INTEGER REFERENCES terrain_surveys(id) ON DELETE SET NULL,
  baseline_name          VARCHAR(255),
  baseline_sha256        VARCHAR(64),
  baseline_epsg          INTEGER,

  design_mode            VARCHAR(16) NOT NULL CHECK (design_mode IN ('elevation', 'dem')),
  target_elevation       NUMERIC(14,4),

  method                 VARCHAR(40) NOT NULL DEFAULT 'grid_cell_centre_v1',
  calculator_version     VARCHAR(20) NOT NULL DEFAULT 'v1',

  crs                    VARCHAR(40) NOT NULL,
  crs_name               VARCHAR(120),
  units                  VARCHAR(16) NOT NULL DEFAULT 'm3' CHECK (units = 'm3'),
  polygon                JSONB NOT NULL,
  polygon_area_m2        NUMERIC(18,4),

  cut_volume_m3          NUMERIC(18,4) NOT NULL,
  fill_volume_m3         NUMERIC(18,4) NOT NULL,
  net_volume_m3          NUMERIC(18,4) NOT NULL,
  surface_area_m2        NUMERIC(18,4),
  cell_count             INTEGER,
  min_elevation          NUMERIC(14,4),
  max_elevation          NUMERIC(14,4),
  mean_elevation         NUMERIC(14,4),

  params                 JSONB NOT NULL DEFAULT '{}'::jsonb,
  assumptions            TEXT NOT NULL DEFAULT '',
  inputs_fingerprint     CHAR(64) NOT NULL,
  source                 VARCHAR(24) NOT NULL DEFAULT 'api',
  created_by             INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  -- Controlled exception: an administrator may void an unlinked record. Rows are never deleted
  -- and results/inputs are never updated.
  voided_at              TIMESTAMPTZ,
  voided_by              INTEGER REFERENCES users(id) ON DELETE SET NULL,
  void_reason            TEXT,

  UNIQUE (lineage_id, version_no),
  CHECK (version_no = 1 OR (supersedes_id IS NOT NULL AND reason IS NOT NULL AND length(btrim(reason)) >= 3))
);
CREATE INDEX IF NOT EXISTS earthwork_calculations_project_idx
  ON earthwork_calculations (project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS earthwork_calculations_lineage_idx
  ON earthwork_calculations (lineage_id, version_no);
CREATE INDEX IF NOT EXISTS earthwork_calculations_survey_idx
  ON earthwork_calculations (terrain_survey_id);
CREATE INDEX IF NOT EXISTS earthwork_calculations_baseline_idx
  ON earthwork_calculations (baseline_survey_id);
CREATE INDEX IF NOT EXISTS earthwork_calculations_fingerprint_idx
  ON earthwork_calculations (project_id, inputs_fingerprint);

-- ---------------------------------------------------------------------------------------------
-- 3. Calculation links: evidence <-> BOQ item / measurement (append-only history)
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS earthwork_calculation_links (
  id                 SERIAL PRIMARY KEY,
  project_id         INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  calculation_id     INTEGER NOT NULL REFERENCES earthwork_calculations(id) ON DELETE RESTRICT,
  boq_item_id        INTEGER NOT NULL REFERENCES boq_items(id) ON DELETE RESTRICT,
  measurement_id     INTEGER REFERENCES boq_measurements(id) ON DELETE SET NULL,
  quantity_basis     VARCHAR(8) NOT NULL CHECK (quantity_basis IN ('cut', 'fill', 'net')),
  calculated_qty     NUMERIC(14,4) NOT NULL,
  measured_qty       NUMERIC(14,4),
  unit               VARCHAR(24) NOT NULL,
  variance_qty       NUMERIC(14,4),
  variance_pct       NUMERIC(10,4),
  threshold_pct      NUMERIC(6,3) NOT NULL,
  threshold_exceeded BOOLEAN NOT NULL DEFAULT FALSE,
  explanation        TEXT,
  status             VARCHAR(20) NOT NULL DEFAULT 'pending_measurement'
                       CHECK (status IN ('pending_measurement', 'linked', 'explained', 'reviewed', 'void')),
  created_by         INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_by        INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at        TIMESTAMPTZ,
  review_note        TEXT,
  voided_at          TIMESTAMPTZ,
  voided_by          INTEGER REFERENCES users(id) ON DELETE SET NULL,
  void_reason        TEXT
);
CREATE INDEX IF NOT EXISTS earthwork_links_project_idx ON earthwork_calculation_links (project_id);
CREATE INDEX IF NOT EXISTS earthwork_links_calc_idx ON earthwork_calculation_links (calculation_id);
CREATE INDEX IF NOT EXISTS earthwork_links_measurement_idx ON earthwork_calculation_links (measurement_id);
CREATE INDEX IF NOT EXISTS earthwork_links_boq_item_idx ON earthwork_calculation_links (boq_item_id);

-- One measurement can have at most one active earthwork link. Voided links keep history.
CREATE UNIQUE INDEX IF NOT EXISTS earthwork_links_one_active_per_measurement
  ON earthwork_calculation_links (measurement_id)
  WHERE measurement_id IS NOT NULL AND status <> 'void';

-- ---------------------------------------------------------------------------------------------
-- 4. Measurement back-pointer (nullable; existing measurement code ignores it)
-- ---------------------------------------------------------------------------------------------
ALTER TABLE boq_measurements
  ADD COLUMN IF NOT EXISTS earthwork_calculation_id INTEGER
  REFERENCES earthwork_calculations(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS boq_measurements_earthwork_calc_idx
  ON boq_measurements (earthwork_calculation_id);

-- ---------------------------------------------------------------------------------------------
-- 5. Evidence attachments: allow entity_type 'earthwork_calculation'
--    (entity_type is VARCHAR(20); 'earthwork_calculation' is 21 characters, so widen it first.)
-- ---------------------------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('evidence_attachments') IS NOT NULL THEN
    ALTER TABLE evidence_attachments ALTER COLUMN entity_type TYPE VARCHAR(32);
    ALTER TABLE evidence_attachments DROP CONSTRAINT IF EXISTS evidence_entity_type_check;
    ALTER TABLE evidence_attachments
      ADD CONSTRAINT evidence_entity_type_check CHECK (
        entity_type IN ('measurement', 'certificate', 'delivery', 'machinery_log',
                        'safety_incident', 'site_diary', 'earthwork_calculation')
      );
    IF to_regproc('evidence_check_entity') IS NOT NULL THEN
      EXECUTE $fn$
        CREATE OR REPLACE FUNCTION evidence_check_entity() RETURNS trigger AS $body$
        DECLARE
          project_company INTEGER;
          entity_project  INTEGER;
        BEGIN
          SELECT company_id INTO project_company FROM projects WHERE id = NEW.project_id;
          IF NOT FOUND THEN
            RAISE EXCEPTION 'project % does not exist', NEW.project_id;
          END IF;
          IF NEW.company_id IS NULL THEN
            NEW.company_id := project_company;
          ELSIF NEW.company_id <> project_company THEN
            RAISE EXCEPTION 'company % does not own project %', NEW.company_id, NEW.project_id;
          END IF;
          IF NEW.entity_id IS NOT NULL THEN
            CASE NEW.entity_type
              WHEN 'delivery'               THEN SELECT project_id INTO entity_project FROM deliveries               WHERE id = NEW.entity_id;
              WHEN 'safety_incident'        THEN SELECT project_id INTO entity_project FROM safety_incidents          WHERE id = NEW.entity_id;
              WHEN 'machinery_log'          THEN SELECT project_id INTO entity_project FROM project_machinery_logs   WHERE id = NEW.entity_id;
              WHEN 'certificate'            THEN SELECT project_id INTO entity_project FROM payment_certificates     WHERE id = NEW.entity_id;
              WHEN 'measurement'            THEN SELECT project_id INTO entity_project FROM boq_measurements         WHERE id = NEW.entity_id;
              WHEN 'earthwork_calculation'  THEN SELECT project_id INTO entity_project FROM earthwork_calculations   WHERE id = NEW.entity_id;
              ELSE entity_project := NEW.project_id;
            END CASE;
            IF entity_project IS NULL THEN
              RAISE EXCEPTION 'entity % % does not exist', NEW.entity_type, NEW.entity_id;
            END IF;
            IF entity_project <> NEW.project_id THEN
              RAISE EXCEPTION 'entity % % belongs to project %, not %',
                NEW.entity_type, NEW.entity_id, entity_project, NEW.project_id;
            END IF;
          END IF;
          NEW.created_at := COALESCE(NEW.created_at, NOW());
          RETURN NEW;
        END $body$ LANGUAGE plpgsql;
      $fn$;
    END IF;
  END IF;
END $$;

-- ==================== END OF MIGRATION: EARTHWORK CALCULATION RECORDS ====================
