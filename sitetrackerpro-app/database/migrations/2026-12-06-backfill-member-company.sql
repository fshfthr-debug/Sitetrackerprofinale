-- 2026-12-06-backfill-member-company.sql — give existing invited colleagues a company line
--
-- The Team list prints the free-text `users.company` column under each person's name. Sign-up
-- always wrote it, but the invite route used to drop it, so accounts created from the Team
-- screen joined a company (`company_id`, `company_role = 'member'`) and still showed no company.
-- The route now fills the column from the inviter's tenant name; this file corrects the rows
-- that were created before that change.
--
-- Scope: members only, and only rows whose column is still empty. An owner's row is written at
-- sign-up, and a name somebody typed deliberately is never overwritten. The value comes from the
-- company the row already belongs to, so no account changes tenant. Re-running the file finds
-- nothing left to do.

DO $$
DECLARE
  v_filled INTEGER;
BEGIN
  UPDATE users u
     SET company = c.name
    FROM companies c
   WHERE c.id = u.company_id
     AND u.company_role = 'member'
     AND (u.company IS NULL OR btrim(u.company) = '')
     AND c.name IS NOT NULL
     AND btrim(c.name) <> '';

  GET DIAGNOSTICS v_filled = ROW_COUNT;
  RAISE NOTICE 'backfill 2026-12-06: % colleague row(s) now show their company name', v_filled;
END $$;
