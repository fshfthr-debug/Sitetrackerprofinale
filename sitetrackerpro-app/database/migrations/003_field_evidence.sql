-- 003_field_evidence.sql — Field Evidence & persistent object storage
--
-- 002_multitenant_and_tiers.sql already shipped an `evidence_attachments` table, but it pointed
-- at its parents with one nullable foreign key per table (delivery_id, safety_incident_id,
-- machinery_log_id). The evidence API needs one pointer for every kind of evidence, including
-- kinds with no table of their own yet (payment-certificate proof, measurement sheets, the site
-- diary), so this migration reconciles the table to `entity_type` + `entity_id` instead of
-- creating a second, competing table.
--
-- It is written to run on both histories:
--   * a database where 002 created the table (the ALTER path below), and
--   * a database where someone runs only the new files (CREATE IF NOT EXISTS gives the target
--     shape directly).
-- Rows that exist under the old columns are copied across before those columns are dropped, so
-- no evidence is lost either way. Re-running the file is safe: every step is guarded.
--
-- Column types follow the project's conventions: SERIAL integer primary keys, and TIMESTAMPTZ
-- for the two evidence timestamps (002 used TIMESTAMP, which silently drops the offset that a
-- phone on site sends).

BEGIN;

-- ---------------------------------------------------------------------------------------------
-- 1. The table, in its final shape, for a database that never ran 002.
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS evidence_attachments (
  id               SERIAL PRIMARY KEY,
  company_id       INTEGER NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  project_id       INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  entity_type      VARCHAR(20) NOT NULL,
  entity_id        INTEGER,
  file_key         VARCHAR(512) NOT NULL,
  original_filename VARCHAR(255),
  mime_type        VARCHAR(120) NOT NULL,
  file_size_bytes  BIGINT,
  sha256_hash      CHAR(64) NOT NULL,
  gps_lat          NUMERIC(10,7),
  gps_lng          NUMERIC(10,7),
  gps_accuracy_m   NUMERIC(8,2),
  captured_at      TIMESTAMPTZ,
  caption          VARCHAR(280),
  uploaded_by      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  metadata         JSONB NOT NULL DEFAULT '{}'::jsonb
);

-- ---------------------------------------------------------------------------------------------
-- 2. Columns the 002 shape does not have.
-- ---------------------------------------------------------------------------------------------
ALTER TABLE evidence_attachments ADD COLUMN IF NOT EXISTS entity_type       VARCHAR(20);
ALTER TABLE evidence_attachments ADD COLUMN IF NOT EXISTS entity_id         INTEGER;
ALTER TABLE evidence_attachments ADD COLUMN IF NOT EXISTS original_filename VARCHAR(255);
ALTER TABLE evidence_attachments ADD COLUMN IF NOT EXISTS mime_type         VARCHAR(120);
ALTER TABLE evidence_attachments ADD COLUMN IF NOT EXISTS file_size_bytes   BIGINT;
ALTER TABLE evidence_attachments ADD COLUMN IF NOT EXISTS gps_accuracy_m    NUMERIC(8,2);
ALTER TABLE evidence_attachments ADD COLUMN IF NOT EXISTS caption           VARCHAR(280);

-- uploaded_at (002) is the creation time; the API and the audit trail call it created_at.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_name = 'evidence_attachments' AND column_name = 'uploaded_at'
  ) AND NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_name = 'evidence_attachments' AND column_name = 'created_at'
  ) THEN
    ALTER TABLE evidence_attachments RENAME COLUMN uploaded_at TO created_at;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_name = 'evidence_attachments' AND column_name = 'created_at'
  ) THEN
    ALTER TABLE evidence_attachments ADD COLUMN created_at TIMESTAMPTZ;
  END IF;
END $$;

-- 002 stored both timestamps as TIMESTAMP. Rewrite them as TIMESTAMPTZ, reading the old values
-- as UTC (which is what the server wrote), so a phone's +03:00 capture time survives.
DO $$
BEGIN
  IF (SELECT data_type FROM information_schema.columns
       WHERE table_name = 'evidence_attachments' AND column_name = 'captured_at') = 'timestamp without time zone' THEN
    ALTER TABLE evidence_attachments
      ALTER COLUMN captured_at TYPE TIMESTAMPTZ USING captured_at AT TIME ZONE 'UTC';
  END IF;
  IF (SELECT data_type FROM information_schema.columns
       WHERE table_name = 'evidence_attachments' AND column_name = 'created_at') = 'timestamp without time zone' THEN
    ALTER TABLE evidence_attachments
      ALTER COLUMN created_at TYPE TIMESTAMPTZ USING created_at AT TIME ZONE 'UTC';
  END IF;
END $$;

-- The 002 trigger refuses any row that names both a project and a child record, and the backfill
-- in step 3 does exactly that while it works. It is replaced by the entity check in step 6, so it
-- goes first; the same applies to the two constraints that police the old columns.
DROP TRIGGER IF EXISTS trg_evidence_tenant ON evidence_attachments;
DROP FUNCTION IF EXISTS evidence_set_tenant();
ALTER TABLE evidence_attachments DROP CONSTRAINT IF EXISTS evidence_one_parent;
ALTER TABLE evidence_attachments DROP CONSTRAINT IF EXISTS evidence_project_direct;

-- ---------------------------------------------------------------------------------------------
-- 3. Copy the 002 values across before dropping those columns.
-- ---------------------------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_name = 'evidence_attachments' AND column_name = 'file_type') THEN
    EXECUTE $sql$
      UPDATE evidence_attachments
         SET mime_type = COALESCE(mime_type, NULLIF(file_type, ''), 'application/octet-stream')
       WHERE mime_type IS NULL
    $sql$;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_name = 'evidence_attachments' AND column_name = 'file_name') THEN
    EXECUTE $sql$
      UPDATE evidence_attachments
         SET original_filename = COALESCE(original_filename, NULLIF(file_name, ''))
       WHERE original_filename IS NULL
    $sql$;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_name = 'evidence_attachments' AND column_name = 'file_bytes') THEN
    EXECUTE $sql$
      UPDATE evidence_attachments
         SET file_size_bytes = COALESCE(file_size_bytes, file_bytes)
       WHERE file_size_bytes IS NULL
    $sql$;
  END IF;

  -- One parent column per table becomes one entity_type/entity_id pair.
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_name = 'evidence_attachments' AND column_name = 'delivery_id') THEN
    EXECUTE $sql$
      UPDATE evidence_attachments
         SET entity_type = CASE
               WHEN delivery_id IS NOT NULL THEN 'delivery'
               WHEN safety_incident_id IS NOT NULL THEN 'safety_incident'
               WHEN machinery_log_id IS NOT NULL THEN 'machinery_log'
               ELSE 'site_diary'
             END,
             entity_id = COALESCE(delivery_id, safety_incident_id, machinery_log_id)
       WHERE entity_type IS NULL
    $sql$;
  END IF;
END $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Remove the 002-only columns, constraints and trigger.
-- ---------------------------------------------------------------------------------------------
ALTER TABLE evidence_attachments DROP COLUMN IF EXISTS delivery_id;
ALTER TABLE evidence_attachments DROP COLUMN IF EXISTS safety_incident_id;
ALTER TABLE evidence_attachments DROP COLUMN IF EXISTS machinery_log_id;
ALTER TABLE evidence_attachments DROP COLUMN IF EXISTS file_type;
ALTER TABLE evidence_attachments DROP COLUMN IF EXISTS file_name;
ALTER TABLE evidence_attachments DROP COLUMN IF EXISTS file_bytes;

-- `project_id` was nullable in 002 because it could be derived from the parent row. It is the
-- tenant key now, so it has to be present on every row.
DO $$
DECLARE orphans INTEGER;
BEGIN
  SELECT COUNT(*) INTO orphans FROM evidence_attachments WHERE project_id IS NULL;
  IF orphans > 0 THEN
    RAISE EXCEPTION 'evidence_attachments has % rows without a project_id; attach or remove them before running 003', orphans;
  END IF;
END $$;
ALTER TABLE evidence_attachments ALTER COLUMN project_id SET NOT NULL;

UPDATE evidence_attachments SET mime_type = 'application/octet-stream' WHERE mime_type IS NULL;
UPDATE evidence_attachments SET created_at = NOW() WHERE created_at IS NULL;
ALTER TABLE evidence_attachments ALTER COLUMN mime_type  SET NOT NULL;
ALTER TABLE evidence_attachments ALTER COLUMN created_at SET NOT NULL;
ALTER TABLE evidence_attachments ALTER COLUMN created_at SET DEFAULT NOW();
ALTER TABLE evidence_attachments ALTER COLUMN entity_type SET NOT NULL;

-- ---------------------------------------------------------------------------------------------
-- 5. Constraints and indexes.
-- ---------------------------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'evidence_entity_type_check') THEN
    ALTER TABLE evidence_attachments
      ADD CONSTRAINT evidence_entity_type_check CHECK (
        entity_type IN ('measurement', 'certificate', 'delivery', 'machinery_log', 'safety_incident', 'site_diary')
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'evidence_entity_id_check') THEN
    ALTER TABLE evidence_attachments
      ADD CONSTRAINT evidence_entity_id_check CHECK (entity_id IS NULL OR entity_id > 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'evidence_caption_check') THEN
    ALTER TABLE evidence_attachments
      ADD CONSTRAINT evidence_caption_check CHECK (caption IS NULL OR char_length(caption) <= 280);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'evidence_file_size_check') THEN
    ALTER TABLE evidence_attachments
      ADD CONSTRAINT evidence_file_size_check CHECK (file_size_bytes IS NULL OR file_size_bytes > 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'evidence_gps_accuracy_check') THEN
    ALTER TABLE evidence_attachments
      ADD CONSTRAINT evidence_gps_accuracy_check CHECK (gps_accuracy_m IS NULL OR gps_accuracy_m >= 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'evidence_file_key_unique') THEN
    ALTER TABLE evidence_attachments ADD CONSTRAINT evidence_file_key_unique UNIQUE (company_id, file_key);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_evidence_project_created
  ON evidence_attachments (project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_evidence_entity
  ON evidence_attachments (entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_evidence_uploaded_by
  ON evidence_attachments (uploaded_by);

-- ---------------------------------------------------------------------------------------------
-- 6. Tenant + entity integrity.
--
-- company_id is always the project's company (never trusted from the request), and a pointer to
-- a delivery, incident, machine log, certificate or measurement must belong to the same
-- project. A polymorphic entity_id cannot carry a foreign key, so the check lives here, on
-- every insert and update, which is also what keeps one company's evidence from being attached
-- to another company's row.
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION evidence_check_entity() RETURNS trigger AS $$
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
      WHEN 'delivery'        THEN SELECT project_id INTO entity_project FROM deliveries            WHERE id = NEW.entity_id;
      WHEN 'safety_incident' THEN SELECT project_id INTO entity_project FROM safety_incidents       WHERE id = NEW.entity_id;
      WHEN 'machinery_log'   THEN SELECT project_id INTO entity_project FROM project_machinery_logs WHERE id = NEW.entity_id;
      WHEN 'certificate'     THEN SELECT project_id INTO entity_project FROM payment_certificates    WHERE id = NEW.entity_id;
      WHEN 'measurement'     THEN SELECT project_id INTO entity_project FROM boq_measurements        WHERE id = NEW.entity_id;
      ELSE entity_project := NEW.project_id;  -- site_diary: the project is the entity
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
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_evidence_check_entity ON evidence_attachments;
CREATE TRIGGER trg_evidence_check_entity
  BEFORE INSERT OR UPDATE ON evidence_attachments
  FOR EACH ROW EXECUTE FUNCTION evidence_check_entity();

-- ---------------------------------------------------------------------------------------------
-- 7. Machinery hour-meter photo: a stored evidence row instead of a typed external URL.
--    meter_photo_url stays for logs created before this migration.
-- ---------------------------------------------------------------------------------------------
ALTER TABLE project_machinery_logs
  ADD COLUMN IF NOT EXISTS evidence_attachment_id INTEGER
  REFERENCES evidence_attachments(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_machinery_evidence
  ON project_machinery_logs (evidence_attachment_id);

COMMIT;
