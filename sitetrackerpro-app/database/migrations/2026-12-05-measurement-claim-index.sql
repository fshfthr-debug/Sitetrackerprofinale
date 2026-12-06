-- ==================== MIGRATION: MEASUREMENT CLAIM INDEX ====================
-- Removes a partial unique index that was too strict to be true.
--
-- boq_measurements_claimed_idx allowed only one *claimed* measurement per
-- (boq_item_id, period_end). Two measurements of the same line in the same period are normal in
-- practice - a hand measurement and an imported one, a second visit, or a correction recorded
-- while the draft is still open - and recalculating a draft claims every unclaimed measurement in
-- its period. With the index in place that recalculation failed with:
--
--   duplicate key value violates unique constraint "boq_measurements_claimed_idx"
--
-- and the API answered 500. The index protected nothing the other rules do not already protect:
--
--   * a measurement row has one certificate_id, so a row can be claimed once, ever;
--   * recalculate only claims rows where certificate_id IS NULL;
--   * two certificates may not cover overlapping periods (checked when one is created), so a
--     quantity dated to one period can only ever be certified by the certificate covering it.
--
-- Fresh installs get the corrected definition from database/schema.sql.
--
--   psql "$DATABASE_URL" -1 -v ON_ERROR_STOP=1 \
--     -f database/migrations/2026-12-05-measurement-claim-index.sql

DROP INDEX IF EXISTS boq_measurements_claimed_idx;

-- The lookup index stays: it serves the "unclaimed measurements in this period" query that
-- recalculate runs on every draft.
CREATE INDEX IF NOT EXISTS boq_measurements_item_idx
  ON boq_measurements (boq_item_id, period_end);

-- ==================== END OF MIGRATION: MEASUREMENT CLAIM INDEX ====================
