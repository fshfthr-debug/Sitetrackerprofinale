-- ==================== MIGRATION 002: MULTI-TENANT AND TIERS ====================
--
-- Turns a single-tenant deployment into a company-scoped SaaS:
--
--   * companies            - the billing and licensing boundary (tier, seats, subscription)
--   * users.company_id     - every account belongs to exactly one company
--   * users.token_version  - server-side JWT revocation counter
--   * projects.company_id  - the owning company; projects.user_id stays as "created by"
--   * project_members      - cross-company collaboration on one project, with a project role
--   * evidence_attachments - geotagged photo/document evidence with a content hash
--   * tenant columns on deliveries / workers / safety_incidents / delivery_schedule
--   * CHECK constraints on projects (non-blank name, non-negative budget)
--
-- HOW TO RUN (single transaction, stop on first error):
--
--   psql "$DATABASE_URL" -1 -v ON_ERROR_STOP=1 \
--     -f database/migrations/002_multitenant_and_tiers.sql
--
-- DESIGN RULES THIS FILE FOLLOWS
--
--   1. Idempotent. Every object is created IF NOT EXISTS or behind a catalog check, so a
--      re-run after a partial failure is safe.
--   2. No silent data invention. Existing users and projects are moved into companies built
--      from the company text they already carry. Financial figures and project names are
--      never rewritten; the new constraints are added NOT VALID so they bind every new write
--      immediately, and old rows are validated explicitly once an operator has cleaned them
--      (see the VALIDATE block at the end, left switched off on purpose).
--   3. Tenant columns are nullable only where a legacy row has no tenant to inherit. The
--      middleware refuses tenantless accounts; see backend/authorization.js.
--   4. Enumerations are real types so a typo in a role or a tier cannot be stored.
--
-- ROLLBACK: this migration is additive. The only destructive step is DROP of the objects it
-- created, which the commented block at the very end performs, in reverse order.

-- ==================== 1. ENUMERATIONS ====================

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'company_tier') THEN
    CREATE TYPE company_tier AS ENUM ('pro', 'premium', 'enterprise');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'company_role') THEN
    CREATE TYPE company_role AS ENUM ('owner', 'admin', 'member');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'project_role') THEN
    CREATE TYPE project_role AS ENUM ('contractor', 'consultant', 'client', 'bank_auditor', 'viewer');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'subscription_status') THEN
    CREATE TYPE subscription_status AS ENUM ('trial', 'active', 'past_due', 'suspended', 'cancelled');
  END IF;
END $$;

-- ==================== 2. COMPANIES ====================

CREATE TABLE IF NOT EXISTS companies (
  id SERIAL PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  -- Tax Identification Number issued by the Ministry of Revenue.
  tin_number VARCHAR(20),
  -- Ethiopian Construction Authority licence, and the grade it was issued at.
  eca_license_number VARCHAR(60),
  eca_grade VARCHAR(20),
  tier company_tier NOT NULL DEFAULT 'pro',
  -- NULL means unlimited (enterprise only). Enforced by enforce_company_seats() below and by
  -- requireTierFeature/enforceSeatLimit in the API.
  max_seats INTEGER,
  subscription_status subscription_status NOT NULL DEFAULT 'trial',
  trial_ends_on DATE,
  billing_email VARCHAR(255),
  notes TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT companies_name_not_blank CHECK (length(btrim(name)) > 0),
  CONSTRAINT companies_seats_positive CHECK (max_seats IS NULL OR max_seats > 0),
  CONSTRAINT companies_enterprise_unlimited CHECK (NOT (tier = 'enterprise' AND max_seats < 1))
);

-- One company per TIN. Case- and space-insensitive, because "0012345678" and " 0012345678"
-- are the same taxpayer.
CREATE UNIQUE INDEX IF NOT EXISTS companies_tin_uq
  ON companies (upper(btrim(tin_number)))
  WHERE tin_number IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS companies_eca_uq
  ON companies (upper(btrim(eca_license_number)))
  WHERE eca_license_number IS NOT NULL;

-- Tier -> default seat allowance. Kept in SQL so a database restored without application code
-- still gets the commercial rule right.
CREATE OR REPLACE FUNCTION tier_default_seats(p_tier company_tier)
RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_tier
           WHEN 'pro' THEN 5
           WHEN 'premium' THEN 25
           WHEN 'enterprise' THEN NULL   -- unlimited
         END;
$$;

-- A company created without an explicit max_seats gets its tier's allowance.
CREATE OR REPLACE FUNCTION companies_set_default_seats()
RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.max_seats IS NULL AND NEW.tier <> 'enterprise' THEN
    NEW.max_seats := tier_default_seats(NEW.tier);
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_companies_default_seats ON companies;
CREATE TRIGGER trg_companies_default_seats
  BEFORE INSERT OR UPDATE OF tier, max_seats ON companies
  FOR EACH ROW EXECUTE FUNCTION companies_set_default_seats();

-- ==================== 3. USERS ====================

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS company_id INTEGER REFERENCES companies(id) ON DELETE RESTRICT,
  -- Company-level role, separate from the legacy users.role (viewer/analyst/admin), which
  -- keeps governing what an account may do inside a project.
  ADD COLUMN IF NOT EXISTS company_role company_role,
  -- Incremented on password change, password reset, sign-out everywhere, MFA disable and
  -- role changes. Every access token carries the value it was issued with; a mismatch is a
  -- revoked token. Starts at 1 so tokens minted before this migration (no claim) are refused.
  ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 1,
  -- Fayda (Ethiopian national ID) is personal data: only a salted hash is stored, never the
  -- number itself. CHAR(64) is the hex SHA-256 the application computes.
  ADD COLUMN IF NOT EXISTS fayda_id_hash CHAR(64),
  ADD COLUMN IF NOT EXISTS professional_license_no VARCHAR(60),
  ADD COLUMN IF NOT EXISTS license_expiry_date DATE;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_token_version_positive') THEN
    ALTER TABLE users ADD CONSTRAINT users_token_version_positive CHECK (token_version >= 1);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_fayda_hash_format') THEN
    ALTER TABLE users ADD CONSTRAINT users_fayda_hash_format
      CHECK (fayda_id_hash IS NULL OR fayda_id_hash ~ '^[0-9a-f]{64}$');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_license_expiry_sane') THEN
    ALTER TABLE users ADD CONSTRAINT users_license_expiry_sane
      CHECK (license_expiry_date IS NULL OR license_expiry_date > DATE '1900-01-01');
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_users_company ON users(company_id);
-- One Fayda identity per account. Partial, so the many NULLs do not collide.
CREATE UNIQUE INDEX IF NOT EXISTS users_fayda_uq
  ON users (fayda_id_hash) WHERE fayda_id_hash IS NOT NULL;

-- Seat enforcement in the database, not only in the API: two simultaneous invites must not
-- both slip past a middleware count. The company row is locked FOR UPDATE, so the second
-- transaction waits and then sees the first insert.
CREATE OR REPLACE FUNCTION enforce_company_seats()
RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_limit INTEGER;
  v_used  INTEGER;
BEGIN
  IF NEW.company_id IS NULL THEN
    RETURN NEW;                       -- tenantless accounts are the API's problem, not the seat rule
  END IF;

  SELECT max_seats INTO v_limit FROM companies WHERE id = NEW.company_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'company % does not exist', NEW.company_id USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF v_limit IS NULL THEN
    RETURN NEW;                       -- enterprise: unlimited
  END IF;

  SELECT count(*) INTO v_used
    FROM users
   WHERE company_id = NEW.company_id
     AND (TG_OP = 'INSERT' OR id <> NEW.id);

  IF v_used >= v_limit THEN
    RAISE EXCEPTION 'seat_limit_reached: company % already uses % of % seats',
      NEW.company_id, v_used, v_limit
      USING ERRCODE = 'check_violation',
            HINT = 'Upgrade the company tier or free a seat before inviting another account.';
  END IF;

  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_users_seat_limit ON users;
CREATE TRIGGER trg_users_seat_limit
  BEFORE INSERT OR UPDATE OF company_id ON users
  FOR EACH ROW EXECUTE FUNCTION enforce_company_seats();

-- ==================== 4. PROJECTS: TENANT COLUMN AND CONSTRAINTS ====================

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS company_id INTEGER REFERENCES companies(id) ON DELETE RESTRICT,
  -- Who created the row. projects.user_id remains the legacy owner and is still used by
  -- code that has not been migrated; both are backfilled from each other below.
  ADD COLUMN IF NOT EXISTS created_by INTEGER REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_projects_company ON projects(company_id);

-- The strict CHECK constraints on projects (non-blank name, non-negative budget) are added at
-- the end of the file, after the backfill: a NOT VALID constraint still applies to every UPDATE,
-- and the backfill's own UPDATE would otherwise fail on the very legacy rows that need it.

-- ==================== 5. PROJECT MEMBERS (CROSS-COMPANY COLLABORATION) ====================

CREATE TABLE IF NOT EXISTS project_members (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  -- The collaborating company. May be the owning company (an explicit grant for a specific
  -- employee), but access never *requires* a row for the owning company.
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  -- NULL means the whole company is granted the role; a row with user_id pins it to one person.
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  project_role project_role NOT NULL DEFAULT 'viewer',
  invited_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at TIMESTAMP,
  CONSTRAINT project_members_revoked_after_created
    CHECK (revoked_at IS NULL OR revoked_at >= created_at)
);

-- One grant per (project, company, person). coalesce() because NULL user_id would otherwise be
-- distinct from itself and allow duplicate company-wide grants.
CREATE UNIQUE INDEX IF NOT EXISTS project_members_grant_uq
  ON project_members (project_id, company_id, coalesce(user_id, 0));

CREATE INDEX IF NOT EXISTS idx_project_members_project ON project_members(project_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_project_members_user ON project_members(user_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_project_members_company ON project_members(company_id) WHERE revoked_at IS NULL;

-- A grant must name a company the user actually belongs to, and must point at the project's
-- own tenant for company-wide grants. Without this, an admin could grant a foreign user access
-- to a project by writing the row directly.
CREATE OR REPLACE FUNCTION validate_project_member()
RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_user_company INTEGER;
  v_project_company INTEGER;
BEGIN
  SELECT company_id INTO v_project_company FROM projects WHERE id = NEW.project_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'project % does not exist', NEW.project_id USING ERRCODE = 'foreign_key_violation';
  END IF;

  IF NEW.user_id IS NOT NULL THEN
    SELECT company_id INTO v_user_company FROM users WHERE id = NEW.user_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'user % does not exist', NEW.user_id USING ERRCODE = 'foreign_key_violation';
    END IF;
    IF v_user_company IS DISTINCT FROM NEW.company_id THEN
      RAISE EXCEPTION 'user % belongs to company %, not %', NEW.user_id, v_user_company, NEW.company_id
        USING ERRCODE = 'check_violation',
              HINT = 'A project grant must use the company the user belongs to.';
    END IF;
  ELSIF NEW.company_id = v_project_company THEN
    -- A company-wide grant to the owning company is redundant; the ownership check covers it.
    RAISE NOTICE 'grant % is for the owning company and has no effect', NEW.id;
  END IF;

  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_project_members_validate ON project_members;
CREATE TRIGGER trg_project_members_validate
  BEFORE INSERT OR UPDATE ON project_members
  FOR EACH ROW EXECUTE FUNCTION validate_project_member();

-- ==================== 6. TENANT COLUMNS ON THE EXISTING PROJECT CHILD TABLES ====================

-- deliveries, workers, safety_incidents and delivery_schedule already carry a NOT NULL FK to
-- projects(id); what they lacked was a tenant of their own, so a query could not be scoped
-- without a join. The column below is maintained by a trigger from the parent project, which
-- means an old code path that inserts without knowing about tenants still lands correctly.
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['deliveries', 'workers', 'safety_incidents', 'delivery_schedule']
  LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE %I ADD COLUMN IF NOT EXISTS company_id INTEGER REFERENCES companies(id) ON DELETE RESTRICT', t);
      EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON %I(company_id)', 'idx_' || t || '_company', t);
    END IF;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION set_company_from_project()
RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_company INTEGER;
BEGIN
  SELECT company_id INTO v_company FROM projects WHERE id = NEW.project_id;
  IF NEW.company_id IS NULL THEN
    NEW.company_id := v_company;
  ELSIF NEW.company_id IS DISTINCT FROM v_company THEN
    RAISE EXCEPTION 'company % does not own project %', NEW.company_id, NEW.project_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['deliveries', 'workers', 'safety_incidents', 'delivery_schedule']
  LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_company ON %I', t, t);
      EXECUTE format('CREATE TRIGGER trg_%s_company BEFORE INSERT OR UPDATE OF project_id, company_id ON %I
                      FOR EACH ROW EXECUTE FUNCTION set_company_from_project()', t, t);
    END IF;
  END LOOP;
END $$;

-- ==================== 7. EVIDENCE ATTACHMENTS ====================

-- One table for field evidence, whatever it proves: a geotagged site photo, a delivery note, a
-- signed safety report. It hangs off exactly one parent (enforced), inherits that parent's
-- tenant (enforced by trigger), and records a SHA-256 so a re-upload of the same bytes can be
-- detected rather than trusted twice.
CREATE TABLE IF NOT EXISTS evidence_attachments (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
  delivery_id INTEGER REFERENCES deliveries(id) ON DELETE CASCADE,
  safety_incident_id INTEGER REFERENCES safety_incidents(id) ON DELETE CASCADE,
  machinery_log_id INTEGER REFERENCES project_machinery_logs(id) ON DELETE CASCADE,
  -- Object-storage key (S3/MinIO on Ethio Telecom Cloud) or a relative path under UPLOAD_DIR.
  file_key VARCHAR(512) NOT NULL,
  file_type VARCHAR(120) NOT NULL,        -- MIME type as received
  file_name VARCHAR(255),
  file_bytes BIGINT,
  -- Where the device said it was when the file was captured. NULL when the device had no fix:
  -- an absent coordinate is honest, a guessed one is not.
  gps_lat NUMERIC(10,7),
  gps_lng NUMERIC(10,7),
  captured_at TIMESTAMP,
  sha256_hash CHAR(64) NOT NULL,
  uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  uploaded_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT evidence_one_parent CHECK (
    num_nonnulls(project_id, delivery_id, safety_incident_id, machinery_log_id) >= 1
  ),
  -- The "exactly one parent" rule cannot live here: the trigger below derives project_id from a
  -- child row so every attachment is listable per project, which makes this row legitimately
  -- carry two ids. evidence_set_tenant() rejects a caller that supplies both.
  CONSTRAINT evidence_gps_lat_range CHECK (gps_lat IS NULL OR gps_lat BETWEEN -90 AND 90),
  CONSTRAINT evidence_gps_lng_range CHECK (gps_lng IS NULL OR gps_lng BETWEEN -180 AND 180),
  CONSTRAINT evidence_sha256_format CHECK (sha256_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT evidence_file_type_shape CHECK (file_type ~ '^[a-z0-9.+-]+/[a-z0-9.+-]+$'),
  CONSTRAINT evidence_captured_not_future CHECK (captured_at IS NULL OR captured_at <= CURRENT_TIMESTAMP + INTERVAL '1 day'),
  CONSTRAINT evidence_bytes_non_negative CHECK (file_bytes IS NULL OR file_bytes >= 0)
);

-- The storage key is unique inside a tenant: two companies may legitimately use the same key
-- prefix, and the same key must never be registered twice.
CREATE UNIQUE INDEX IF NOT EXISTS evidence_file_key_uq ON evidence_attachments (company_id, file_key);
CREATE INDEX IF NOT EXISTS idx_evidence_project ON evidence_attachments(project_id) WHERE project_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_evidence_delivery ON evidence_attachments(delivery_id) WHERE delivery_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_evidence_incident ON evidence_attachments(safety_incident_id) WHERE safety_incident_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_evidence_machinery ON evidence_attachments(machinery_log_id) WHERE machinery_log_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_evidence_sha ON evidence_attachments(company_id, sha256_hash);
CREATE INDEX IF NOT EXISTS idx_evidence_uploaded ON evidence_attachments(uploaded_at DESC);

-- Fills the tenant from the parent chain and refuses a mismatched one. Also derives project_id
-- when the evidence hangs off a child row, so every attachment can be listed per project.
CREATE OR REPLACE FUNCTION evidence_set_tenant()
RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_project INTEGER;
  v_company INTEGER;
  v_parent_company INTEGER;
BEGIN
  -- One parent per attachment, decided on what the caller supplied: a project, or the one child
  -- row it was taken for. (project_id is then filled in below when it came from a child.)
  IF NEW.project_id IS NOT NULL
     AND num_nonnulls(NEW.delivery_id, NEW.safety_incident_id, NEW.machinery_log_id) > 0 THEN
    RAISE EXCEPTION 'evidence must name either a project or one child record, not both'
      USING ERRCODE = 'check_violation',
            HINT = 'Attach it to the delivery/incident/machinery log; project_id is derived.';
  END IF;

  IF NEW.project_id IS NOT NULL THEN
    v_project := NEW.project_id;
  ELSIF NEW.delivery_id IS NOT NULL THEN
    SELECT project_id INTO v_project FROM deliveries WHERE id = NEW.delivery_id;
  ELSIF NEW.safety_incident_id IS NOT NULL THEN
    SELECT project_id INTO v_project FROM safety_incidents WHERE id = NEW.safety_incident_id;
  ELSE
    SELECT project_id INTO v_project FROM project_machinery_logs WHERE id = NEW.machinery_log_id;
  END IF;

  IF v_project IS NULL THEN
    RAISE EXCEPTION 'evidence % has no resolvable project', NEW.id USING ERRCODE = 'check_violation';
  END IF;
  NEW.project_id := v_project;

  SELECT company_id INTO v_company FROM projects WHERE id = v_project;
  IF v_company IS NULL THEN
    RAISE EXCEPTION 'project % has no company; assign the project to a tenant first', v_project
      USING ERRCODE = 'check_violation';
  END IF;

  -- A child row may itself carry a tenant; if it disagrees with the project, something is wrong.
  IF NEW.delivery_id IS NOT NULL THEN
    SELECT company_id INTO v_parent_company FROM deliveries WHERE id = NEW.delivery_id;
  ELSIF NEW.safety_incident_id IS NOT NULL THEN
    SELECT company_id INTO v_parent_company FROM safety_incidents WHERE id = NEW.safety_incident_id;
  ELSIF NEW.machinery_log_id IS NOT NULL THEN
    SELECT company_id INTO v_parent_company FROM project_machinery_logs WHERE id = NEW.machinery_log_id;
  END IF;

  IF v_parent_company IS NOT NULL AND v_parent_company IS DISTINCT FROM v_company THEN
    RAISE EXCEPTION 'parent record belongs to company %, project % belongs to %',
      v_parent_company, v_project, v_company USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.company_id IS NULL THEN
    NEW.company_id := v_company;
  ELSIF NEW.company_id IS DISTINCT FROM v_company THEN
    RAISE EXCEPTION 'company % does not own project %', NEW.company_id, v_project
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_evidence_tenant ON evidence_attachments;
CREATE TRIGGER trg_evidence_tenant
  BEFORE INSERT OR UPDATE ON evidence_attachments
  FOR EACH ROW EXECUTE FUNCTION evidence_set_tenant();

-- ==================== 8. AUDIT TRAIL SCOPING ====================

-- audit_events is created by backend/audit.js on boot, so it may not exist when this file runs.
-- When it does, it gains the tenant column the audit screen must filter on; otherwise the
-- middleware's company filter would have nothing to compare.
DO $$
BEGIN
  IF to_regclass('public.audit_events') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE audit_events ADD COLUMN IF NOT EXISTS company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL';
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_audit_events_company ON audit_events(company_id, created_at DESC)';
  ELSE
    RAISE NOTICE 'audit_events not present yet; run this migration again after the server has booted once';
  END IF;
END $$;

-- ==================== 9. BACKFILL EXISTING DATA ====================

-- Every distinct users.company text becomes one company. Accounts with no company text land in
-- a single triage company named "Unassigned (migrated)" so nobody loses access, and its seat
-- allowance is raised to fit the accounts it holds (a pro company with 30 members would
-- otherwise violate its own licence from the first invite).
-- Session-scoped on purpose: the mapping must survive every statement of this file whether it
-- is run as one transaction (-1) or statement by statement, so it is dropped explicitly at the
-- end of section 9 rather than by ON COMMIT DROP.
DROP TABLE IF EXISTS _company_map;
CREATE TEMP TABLE _company_map (
  norm_key TEXT PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  user_count INTEGER NOT NULL,
  company_id INTEGER
);

INSERT INTO _company_map (norm_key, name, user_count)
SELECT lower(btrim(coalesce(nullif(btrim(company), ''), 'Unassigned (migrated)'))),
       min(coalesce(nullif(btrim(company), ''), 'Unassigned (migrated)')),
       count(*)
  FROM users
 GROUP BY 1;

-- preserve_company_order: never rename an existing company whose name already matches.
INSERT INTO companies (name, tier, max_seats, subscription_status)
SELECT m.name,
       'pro'::company_tier,
       GREATEST(coalesce(tier_default_seats('pro'::company_tier), 1), m.user_count),
       'active'::subscription_status
  FROM _company_map m
 WHERE NOT EXISTS (
   SELECT 1 FROM companies c WHERE lower(btrim(c.name)) = m.norm_key
 );

UPDATE _company_map m
   SET company_id = c.id
  FROM companies c
 WHERE lower(btrim(c.name)) = m.norm_key;

UPDATE users u
   SET company_id = m.company_id,
       -- The person who was an administrator of the whole deployment becomes the owner of the
       -- company their account carries. Everyone else starts as a member; an owner can raise
       -- them from Team & access.
       company_role = CASE WHEN u.role = 'admin' THEN 'owner'::company_role
                           ELSE 'member'::company_role END
  FROM _company_map m
 WHERE u.company_id IS NULL
   AND m.norm_key = lower(btrim(coalesce(nullif(btrim(u.company), ''), 'Unassigned (migrated)')));

-- Projects inherit the tenant of the account that owns them, and keep that account as creator.
UPDATE projects p
   SET company_id = u.company_id,
       created_by = coalesce(p.created_by, p.user_id)
  FROM users u
 WHERE u.id = p.user_id
   AND (p.company_id IS NULL OR p.created_by IS NULL);

-- Tenant column on the child tables follows the project.
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['deliveries', 'workers', 'safety_incidents', 'delivery_schedule']
  LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('UPDATE %I c SET company_id = p.company_id FROM projects p
                       WHERE p.id = c.project_id AND c.company_id IS NULL', t);
    END IF;
  END LOOP;
END $$;

-- Existing audit rows belong to the tenant of the actor.
DO $$
BEGIN
  IF to_regclass('public.audit_events') IS NOT NULL THEN
    EXECUTE 'UPDATE audit_events a SET company_id = u.company_id
               FROM users u
              WHERE u.id = a.actor_id AND a.company_id IS NULL';
  END IF;
END $$;

DROP TABLE IF EXISTS _company_map;

-- Refuse to finish if any account was left without a tenant: a tenantless account is a data
-- leak waiting for the first careless query, and the middleware cannot scope it.
DO $$
DECLARE
  v_orphans INTEGER;
BEGIN
  SELECT count(*) INTO v_orphans FROM users WHERE company_id IS NULL;
  IF v_orphans > 0 THEN
    RAISE EXCEPTION 'backfill left % user(s) without a company', v_orphans
      USING HINT = 'Set users.company before re-running, or investigate the rows listed by: SELECT id, email FROM users WHERE company_id IS NULL;';
  END IF;
END $$;

-- ==================== 10. STRICT PROJECT CONSTRAINTS ====================
--
-- Added here, after the backfill, for one reason: NOT VALID exempts the rows that already exist
-- but still binds every INSERT and UPDATE, and the backfill's own UPDATE of projects would hit
-- the blank-name legacy row and abort the migration. From this point on nothing new can be
-- stored with a blank name or a negative budget; the old rows stay inspectable and are reported
-- in section 11 until an operator decides what to do with them.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'projects_name_not_blank') THEN
    ALTER TABLE projects ADD CONSTRAINT projects_name_not_blank
      CHECK (length(btrim(name)) > 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'projects_budget_non_negative') THEN
    ALTER TABLE projects ADD CONSTRAINT projects_budget_non_negative
      CHECK (budget IS NULL OR budget >= 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'projects_timeline_length') THEN
    ALTER TABLE projects ADD CONSTRAINT projects_timeline_length
      CHECK (timeline IS NULL OR length(timeline) <= 100) NOT VALID;
  END IF;
END $$;

-- ==================== 11. PREFLIGHT REPORT AND OPTIONAL STRICTNESS ====================

DO $$
DECLARE
  v_companies INTEGER;
  v_users INTEGER;
  v_projects INTEGER;
  v_bad_name INTEGER;
  v_bad_budget INTEGER;
BEGIN
  SELECT count(*) INTO v_companies FROM companies;
  SELECT count(*) INTO v_users FROM users WHERE company_id IS NOT NULL;
  SELECT count(*) INTO v_projects FROM projects WHERE company_id IS NOT NULL;
  SELECT count(*) INTO v_bad_name FROM projects WHERE length(btrim(name)) = 0;
  SELECT count(*) INTO v_bad_budget FROM projects WHERE budget < 0;

  RAISE NOTICE 'migration 002: % companies, % tenant-scoped users, % tenant-scoped projects',
    v_companies, v_users, v_projects;
  IF v_bad_name > 0 THEN
    RAISE NOTICE 'migration 002: % project(s) still have a blank name; the CHECK is NOT VALID until they are corrected', v_bad_name;
  END IF;
  IF v_bad_budget > 0 THEN
    RAISE NOTICE 'migration 002: % project(s) still have a negative budget; the CHECK is NOT VALID until they are corrected', v_bad_budget;
  END IF;
END $$;

-- Run these once the old rows are clean. They are left commented because a single legacy row
-- would abort the whole file, and correcting a project name or a budget is a business
-- decision, not a migration's.
--
--   ALTER TABLE projects VALIDATE CONSTRAINT projects_name_not_blank;
--   ALTER TABLE projects VALIDATE CONSTRAINT projects_budget_non_negative;
--   ALTER TABLE projects VALIDATE CONSTRAINT projects_timeline_length;

-- Once every registration path creates a company (see backend/authorization.js,
-- "Registration must create the tenant"), make the tenant mandatory:
--
--   ALTER TABLE users ALTER COLUMN company_id SET NOT NULL;
--   ALTER TABLE users ALTER COLUMN company_role SET NOT NULL;

-- ==================== END OF MIGRATION 002 ====================

-- ROLLBACK (manual, reverse order; data in these tables is lost):
--
--   DROP TRIGGER IF EXISTS trg_evidence_tenant ON evidence_attachments;
--   DROP TABLE IF EXISTS evidence_attachments;
--   DROP TRIGGER IF EXISTS trg_project_members_validate ON project_members;
--   DROP TABLE IF EXISTS project_members;
--   DROP TRIGGER IF EXISTS trg_users_seat_limit ON users;
--   ALTER TABLE users DROP COLUMN IF EXISTS company_id, DROP COLUMN IF EXISTS company_role,
--     DROP COLUMN IF EXISTS token_version, DROP COLUMN IF EXISTS fayda_id_hash,
--     DROP COLUMN IF EXISTS professional_license_no, DROP COLUMN IF EXISTS license_expiry_date;
--   ALTER TABLE projects DROP COLUMN IF EXISTS company_id, DROP COLUMN IF EXISTS created_by;
--   DROP TABLE IF EXISTS companies;
--   DROP TYPE IF EXISTS project_role, company_role, subscription_status, company_tier;
