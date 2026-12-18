-- Offline field capture: idempotency keys for site records.
-- Evidence attachments keep the same client key in metadata->>'clientUuid', so no column is needed there.
-- Safe to run more than once.

BEGIN;

ALTER TABLE IF EXISTS deliveries ADD COLUMN IF NOT EXISTS client_uuid VARCHAR(64);
ALTER TABLE IF EXISTS workers ADD COLUMN IF NOT EXISTS client_uuid VARCHAR(64);
ALTER TABLE IF EXISTS safety_incidents ADD COLUMN IF NOT EXISTS client_uuid VARCHAR(64);

CREATE UNIQUE INDEX IF NOT EXISTS idx_deliveries_client_uuid
  ON deliveries(project_id, client_uuid) WHERE client_uuid IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_workers_client_uuid
  ON workers(project_id, client_uuid) WHERE client_uuid IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_safety_incidents_client_uuid
  ON safety_incidents(project_id, client_uuid) WHERE client_uuid IS NOT NULL;

COMMIT;
