-- A rejected certificate has to say why, and the reason belongs on the certificate rather than in
-- the audit log alone: it is what the quantity surveyor reads before redrafting.
--
-- 2026-12-04-payment-certificates.sql put rejected_reason on boq_variations but not on
-- payment_certificates, so an existing database needs this column added.
--
-- Idempotent: safe to run more than once, and a no-op on a database built from schema.sql, which
-- now creates the column directly.
ALTER TABLE payment_certificates ADD COLUMN IF NOT EXISTS rejected_reason TEXT;
