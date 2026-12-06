-- ==================== MIGRATION: PAYMENT CERTIFICATES ====================
-- Adds the seven tables behind interim payment certificates: contract terms, variations, the
-- rated contract BOQ, period measurements, certificates, their immutable line snapshots, and the
-- receipts recorded against a certificate.
--
-- Safe to re-run: every statement is IF NOT EXISTS, so a second run changes nothing. It needs the
-- users and projects tables, which database/schema.sql already creates.
--
--   psql "$DATABASE_URL" -1 -f database/migrations/2026-12-04-payment-certificates.sql
--
-- -1 wraps the file in a single transaction: if any statement fails, nothing is applied. That
-- matters here because a half-applied BOQ would leave certificates pointing at nothing.
--
-- A fresh install gets the same tables from database/schema.sql; keep the two in step.
-- There is no backfill. An existing project simply has no contract terms and no BOQ until someone
-- fills one in, and no route reads these tables until that is done.

-- ---------- 1. Contract terms -------------------------------------------------
-- One row per project: the money rules a certificate is calculated with. Percentages and caps are
-- copied onto each certificate when it is created, so changing these later cannot rewrite a
-- certificate that has already been signed.
CREATE TABLE IF NOT EXISTS project_contract_terms (
  id                        SERIAL PRIMARY KEY,
  project_id                INTEGER NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
  currency                  VARCHAR(8)    NOT NULL DEFAULT 'ETB',
  -- Cached from the BOQ lines and recomputed on every change; never typed in independently.
  contract_sum              DECIMAL(18,2) NOT NULL DEFAULT 0,
  retention_percent         DECIMAL(6,3)  NOT NULL DEFAULT 5,
  -- NULL means no cap. When set, retention stops once this much has been held across the project.
  retention_cap_amount      DECIMAL(18,2),
  advance_amount            DECIMAL(18,2) NOT NULL DEFAULT 0,
  -- Percentage of each certificate's gross value recovered against the advance. A contract that
  -- recovers fixed monthly instalments instead cannot be represented yet: the certificate has
  -- other_deductions, but no route sets it, so such a contract needs SQL.
  advance_recovery_percent  DECIMAL(6,3)  NOT NULL DEFAULT 0,
  vat_percent               DECIMAL(6,3)  NOT NULL DEFAULT 15,
  -- VAT is charged on the value of the supply, so retention and advance recovery (payment timing)
  -- do not shrink the base. FALSE exists for contracts that insist otherwise; it is per project so
  -- the decision is visible rather than hidden in code.
  vat_on_gross              BOOLEAN       NOT NULL DEFAULT TRUE,
  withholding_percent       DECIMAL(6,3)  NOT NULL DEFAULT 2,
  updated_at                TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_by                INTEGER REFERENCES users(id) ON DELETE SET NULL
);

-- ---------- 2. Variations -----------------------------------------------------
-- Change orders. Their priced lines live in boq_items with variation_id set, so approving a
-- variation is a status change and a line never exists twice.
CREATE TABLE IF NOT EXISTS boq_variations (
  id              SERIAL PRIMARY KEY,
  project_id      INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  ref             VARCHAR(40)  NOT NULL,
  title           VARCHAR(200) NOT NULL,
  description     TEXT,
  status          VARCHAR(16)  NOT NULL DEFAULT 'draft',  -- draft|submitted|approved|rejected
  amount_etb      DECIMAL(18,2),                          -- quoted value, for the variation register
  approved_at     TIMESTAMP,
  approved_by     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  rejected_reason TEXT,
  created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (project_id, ref)
);

-- ---------- 3. Contract BOQ ---------------------------------------------------
-- The rated lines a certificate values. Distinct from `bom`, which is a generated cost estimate:
-- these carry the contract item number, unit, contract quantity and rate, and never change once
-- they appear on a certificate (that path is refused in the API, not by a trigger).
CREATE TABLE IF NOT EXISTS boq_items (
  id              SERIAL PRIMARY KEY,
  project_id      INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  -- NULL for an original contract line; set for a variation line.
  variation_id    INTEGER REFERENCES boq_variations(id) ON DELETE RESTRICT,
  item_no         VARCHAR(40)  NOT NULL,          -- '1.3', 'A.2.1' - as printed in the contract
  section         VARCHAR(120),                   -- 'Substructure', 'Blockwork'
  description     TEXT         NOT NULL,
  unit            VARCHAR(24)  NOT NULL,          -- m3, m2, m, no, kg, ls
  contract_qty    DECIMAL(14,3) NOT NULL,
  rate            DECIMAL(18,2) NOT NULL,
  contract_amount DECIMAL(18,2) GENERATED ALWAYS AS (ROUND(contract_qty * rate, 2)) STORED,
  status          VARCHAR(16)  NOT NULL DEFAULT 'active',  -- active|suspended|cancelled
  created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (project_id, item_no),
  CHECK (contract_qty >= 0),
  CHECK (rate >= 0)
);
CREATE INDEX IF NOT EXISTS boq_items_project_idx ON boq_items (project_id, section, item_no);

-- ---------- 4. Certificates ---------------------------------------------------
-- The header. Totals are stored, not derived on read: what was signed is what is shown.
CREATE TABLE IF NOT EXISTS payment_certificates (
  id                       SERIAL PRIMARY KEY,
  project_id               INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  certificate_no           INTEGER NOT NULL,                       -- 1, 2, 3 ... per project
  kind                     VARCHAR(24) NOT NULL DEFAULT 'interim', -- interim|retention_release|final
  period_start             DATE NOT NULL,
  period_end               DATE NOT NULL,
  status                   VARCHAR(16) NOT NULL DEFAULT 'draft',   -- draft|submitted|approved|rejected|paid
  -- Frozen copies of the terms this certificate was calculated with.
  retention_percent        DECIMAL(6,3)  NOT NULL,
  retention_cap_amount     DECIMAL(18,2),
  advance_recovery_percent DECIMAL(6,3)  NOT NULL,
  vat_percent              DECIMAL(6,3)  NOT NULL,
  withholding_percent      DECIMAL(6,3)  NOT NULL,
  -- Computed on create/recalculate and then fixed.
  gross_amount             DECIMAL(18,2) NOT NULL DEFAULT 0,
  retention_amount         DECIMAL(18,2) NOT NULL DEFAULT 0,
  advance_recovered        DECIMAL(18,2) NOT NULL DEFAULT 0,
  vat_amount               DECIMAL(18,2) NOT NULL DEFAULT 0,
  withholding_amount       DECIMAL(18,2) NOT NULL DEFAULT 0,
  other_deductions         DECIMAL(18,2) NOT NULL DEFAULT 0,
  net_payable              DECIMAL(18,2) NOT NULL DEFAULT 0,
  cumulative_gross         DECIMAL(18,2) NOT NULL DEFAULT 0,       -- including this certificate
  notes                    TEXT,
  created_by               INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at               TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  submitted_at             TIMESTAMP,
  approved_by              INTEGER REFERENCES users(id) ON DELETE SET NULL,
  approved_at              TIMESTAMP,
  paid_at                  TIMESTAMP,
  -- Set on submit. Nothing recalculates after this, which is what makes the document final.
  locked_at                TIMESTAMP,
  UNIQUE (project_id, certificate_no),
  CHECK (period_end >= period_start),
  CHECK (status <> 'approved' OR approved_at IS NOT NULL),
  CHECK (status <> 'paid' OR paid_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS payment_certificates_project_idx
  ON payment_certificates (project_id, period_end DESC);

-- ---------- 5. Certificate lines ---------------------------------------------
-- The signed snapshot. It duplicates item number, description, unit and rate on purpose: if the
-- BOQ is re-priced next month, certificate 4 must still print what was signed. previous_amount is
-- what makes a re-pricing calculable - this period's value is the difference of two stored
-- amounts, not a cumulative quantity multiplied by today's rate.
CREATE TABLE IF NOT EXISTS payment_certificate_lines (
  id                 SERIAL PRIMARY KEY,
  certificate_id     INTEGER NOT NULL REFERENCES payment_certificates(id) ON DELETE CASCADE,
  boq_item_id        INTEGER NOT NULL REFERENCES boq_items(id) ON DELETE RESTRICT,
  item_no            VARCHAR(40) NOT NULL,
  description        TEXT NOT NULL,
  unit               VARCHAR(24) NOT NULL,
  rate               DECIMAL(18,2) NOT NULL,
  contract_qty       DECIMAL(14,3) NOT NULL,
  previous_qty       DECIMAL(14,3) NOT NULL,
  period_qty         DECIMAL(14,3) NOT NULL,
  cumulative_qty     DECIMAL(14,3) NOT NULL,
  previous_amount    DECIMAL(18,2) NOT NULL,
  amount_this_period DECIMAL(18,2) NOT NULL,
  cumulative_amount  DECIMAL(18,2) NOT NULL,
  position           INTEGER NOT NULL DEFAULT 0,   -- print order, matches the BOQ
  UNIQUE (certificate_id, boq_item_id)
);
CREATE INDEX IF NOT EXISTS payment_certificate_lines_cert_idx
  ON payment_certificate_lines (certificate_id, position);

-- ---------- 6. Measurements ---------------------------------------------------
-- Period quantities, never cumulative: a correction is a negative row with a note, so the register
-- keeps its history and no certificate has to be rewritten to fix a typo.
-- certificate_id claims a measurement for a certificate. Once that certificate leaves draft the
-- claim is final, which is the guard against certifying the same quantity twice.
CREATE TABLE IF NOT EXISTS boq_measurements (
  id             SERIAL PRIMARY KEY,
  boq_item_id    INTEGER NOT NULL REFERENCES boq_items(id) ON DELETE CASCADE,
  project_id     INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  period_start   DATE NOT NULL,
  period_end     DATE NOT NULL,
  qty            DECIMAL(14,3) NOT NULL,
  note           TEXT,
  evidence_url   TEXT,
  source         VARCHAR(24) NOT NULL DEFAULT 'manual',  -- manual|bim|cut_fill|import
  measured_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  measured_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  certificate_id INTEGER REFERENCES payment_certificates(id) ON DELETE SET NULL,
  CHECK (period_end >= period_start)
);
CREATE INDEX IF NOT EXISTS boq_measurements_item_idx
  ON boq_measurements (boq_item_id, period_end);
-- This index is wrong and was dropped by 2026-12-05-measurement-claim-index.sql: two measurements
-- of one line in one period are normal, and a draft claims every unclaimed measurement in its
-- period, so the index made recalculation fail with a duplicate key. The claim is still safe
-- without it - a row has one certificate_id and certificates may not overlap periods. It stays in
-- this file because a database that already ran it needs the later migration to drop it.
CREATE UNIQUE INDEX IF NOT EXISTS boq_measurements_claimed_idx
  ON boq_measurements (boq_item_id, period_end) WHERE certificate_id IS NOT NULL;

-- ---------- 7. Receipts -------------------------------------------------------
-- A certificate becomes `paid` when the pay step writes one receipt for the whole net_payable,
-- dated today. The table can hold several receipts (partial payment is the normal case on site),
-- but nothing in the app records an instalment yet: that needs a payments route.
CREATE TABLE IF NOT EXISTS certificate_payments (
  id             SERIAL PRIMARY KEY,
  certificate_id INTEGER NOT NULL REFERENCES payment_certificates(id) ON DELETE CASCADE,
  amount         DECIMAL(18,2) NOT NULL CHECK (amount > 0),
  paid_on        DATE NOT NULL,
  reference      VARCHAR(120),
  recorded_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at     TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS certificate_payments_cert_idx ON certificate_payments (certificate_id, paid_on);

-- ==================== END OF MIGRATION: PAYMENT CERTIFICATES ====================
