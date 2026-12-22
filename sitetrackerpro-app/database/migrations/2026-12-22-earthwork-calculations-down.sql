-- ==================== ROLLBACK: EARTHWORK CALCULATION RECORDS ====================
-- Reverts 2026-12-22-earthwork-calculations.sql. Not run automatically.
--
--   psql "$DATABASE_URL" -1 -f database/migrations/2026-12-22-earthwork-calculations-down.sql
--
-- Run it in one transaction (-1). The evidence check is restored first: if evidence rows with
-- entity_type = 'earthwork_calculation' still exist, adding the old constraint fails and the
-- whole rollback is cancelled, so no history is silently lost. Delete or re-type those rows
-- first if you really intend to roll back.
--
-- The evidence_attachments.entity_type column stays VARCHAR(32) after rollback. Widening it is
-- harmless to old code, and shrinking it again is not possible while values longer than 20
-- characters could exist. The old evidence_check_entity() function is restored.
--
-- New table data is lost by a rollback. Take a backup first.

DO $$
BEGIN
  IF to_regclass('evidence_attachments') IS NOT NULL THEN
    ALTER TABLE evidence_attachments DROP CONSTRAINT IF EXISTS evidence_entity_type_check;
    ALTER TABLE evidence_attachments
      ADD CONSTRAINT evidence_entity_type_check CHECK (
        entity_type IN ('measurement', 'certificate', 'delivery', 'machinery_log',
                        'safety_incident', 'site_diary')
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
        END $body$ LANGUAGE plpgsql;
      $fn$;
    END IF;
  END IF;
END $$;

ALTER TABLE boq_measurements DROP COLUMN IF EXISTS earthwork_calculation_id;
DROP TABLE IF EXISTS earthwork_calculation_links;
DROP TABLE IF EXISTS project_earthwork_settings;
DROP TABLE IF EXISTS earthwork_calculations;

-- ==================== END OF ROLLBACK ====================
