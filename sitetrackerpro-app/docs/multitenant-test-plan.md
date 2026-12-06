# Multi-tenant test plan

Companion to `database/migrations/002_multitenant_and_tiers.sql` and
`backend/authorization.js`. Written to slot into the existing suite (`node --test test/*.test.js`
against `TEST_DATABASE_URL`), which already asserts behaviour against a real PostgreSQL rather
than mocks. Two accounts in two companies are enough for every isolation test; the fixture below
creates them.

Nothing here has been run yet: the middleware is not wired into `backend-v3-enhanced.js`, so
these are the tests to add with that wiring, not a record of passing results.

## 0. Fixture

Seed once per test file, inside the transaction or the throwaway database the suite already uses.

| Object | Value |
|---|---|
| Company A | `Alpha Construction PLC`, tier `pro`, max_seats 5, status `active` |
| Company B | `Beta Consulting PLC`, tier `premium`, max_seats 25, status `active` |
| Company C | `Gamma Bank`, tier `enterprise`, max_seats NULL, status `active` |
| `a_admin` | company A, `company_role = owner`, legacy role `admin` |
| `a_user` | company A, `member`, legacy role `analyst` |
| `b_admin` | company B, `owner`, legacy role `admin` |
| `b_user` | company B, `member`, legacy role `viewer` |
| `c_bank` | company C, `member`, legacy role `viewer` |
| Project P1 | owned by company A (`company_id = A`), budget 1,000,000 |
| Project P2 | owned by company B |
| Grant | `project_members(P1, B, NULL, 'consultant')` |
| Grant | `project_members(P1, C, c_bank, 'bank_auditor')` |

Tokens are minted with `authz.tokenClaims(user)` so they carry `tv`.

## 1. Migration and backfill (run against a copy of production data)

- [ ] `psql "$DATABASE_URL" -1 -v ON_ERROR_STOP=1 -f database/migrations/002_multitenant_and_tiers.sql` exits 0 on a fresh database loaded from `database/schema.sql`.
- [ ] Re-running the same file exits 0 and changes nothing (idempotency).
- [ ] Run against a production dump: `SELECT count(*) FROM users WHERE company_id IS NULL` returns 0; the migration raises and rolls back if it would not.
- [ ] A user whose `users.company` was `Alpha Construction PLC` and one whose text was `alpha construction plc ` land in the **same** company (case/space-insensitive grouping).
- [ ] Two users with no company text both land in `Unassigned (migrated)`, and that company's `max_seats` is at least the number of users it holds.
- [ ] Every project gets `company_id` equal to its owner's company; `created_by` equals `user_id`; no project name or budget changed (`SELECT md5(string_agg(name || budget::text, ',' ORDER BY id)) FROM projects` before/after is identical).
- [ ] Child tables: `SELECT count(*) FROM deliveries WHERE company_id IS NULL` is 0 (same for `workers`, `safety_incidents`, `delivery_schedule`).
- [ ] `audit_events.company_id` is backfilled for every row whose `actor_id` still exists.
- [ ] The preflight `NOTICE` lines appear and report the same counts as direct queries.

## 2. Project constraints (unit, SQL level)

- [ ] `INSERT INTO projects (user_id, name, budget) VALUES (…, '   ', 1)` fails with `projects_name_not_blank`.
- [ ] `INSERT … budget = -1` fails with `projects_budget_non_negative`.
- [ ] `UPDATE projects SET budget = -0.01 WHERE id = P1` fails.
- [ ] `INSERT … budget = NULL` succeeds (an unset budget is allowed; the dashboard already treats it as unknown).
- [ ] `INSERT … name = 'A'` succeeds — the rule rejects blank, not short.
- [ ] After correction, `ALTER TABLE projects VALIDATE CONSTRAINT projects_name_not_blank` succeeds.

## 3. Token revocation

- [ ] A token minted with the current `tv` is accepted: `GET /api/projects` returns 200.
- [ ] `POST /auth/change-password` (correct current password) then reusing the **old** token returns **401 `token_revoked`**, not 403 and not 200.
- [ ] The token issued by the *login that follows* the password change works.
- [ ] `POST /auth/reset-password` with a valid reset token increments `token_version`; every pre-reset session is dead.
- [ ] "Sign out everywhere" (`UPDATE users SET token_version = token_version + 1`) kills existing tokens.
- [ ] A token with no `tv` claim (simulating a token issued before the migration) is refused with 401, proving the cutover is complete.
- [ ] Changing `users.role` from analyst to viewer takes effect on the next request with the *same* token (role is read from the DB, not the token).
- [ ] A user deleted mid-session gets 401, not 500.

## 4. Cross-tenant isolation — the leak this migration exists to close

Every row below must be **404** for the foreign tenant and **200** for the owner. 403 is a
failure for the read cases: it confirms the row exists.

| Request | As | Expected |
|---|---|---|
| `GET /api/users` | `a_admin` | 200, every row `company_id = A`, no `b_*` account present |
| `GET /api/users?company_id=B` | `a_admin` | 403 `cross_tenant_denied` |
| `PATCH /api/users/:b_user/role` | `a_admin` | 404 (target is outside the tenant) |
| `DELETE /api/users/:b_admin` | `a_admin` | 404 |
| `GET /api/audit` | `a_admin` | 200, only events with `company_id = A` |
| `GET /api/audit/export.csv` | `a_admin` | 200, header rows only for company A; no B actor email anywhere in the file |
| `GET /api/projects/:P2` | `a_admin` | 404 |
| `POST /api/projects/:P2/boq/items` | `a_admin` | 404 |
| `GET /health` | anonymous | 200 (health stays public; confirm it exposes no company name) |
| `GET /auth/me` | `a_admin` | 200 with `company.id = A`, `company.tier = 'pro'` |

Additional assertions:

- [ ] `GET /api/users` as `a_admin` never returns `audit_events` ids, cost data or projects of company B (check the response for any `b_` prefix; a schema-level test is better than reading the JSON).
- [ ] Row-level: for every tenant table, `SELECT count(*) FROM <table> WHERE company_id <> $A AND company_id IS NOT NULL` is reachable only through an owner-scoped query — assert by running the production query with company A and checking the count is 0.
- [ ] An admin cannot raise their own `company_role` to `owner`, and cannot change their own role at all (existing rule kept).

## 5. Project access and collaboration

| Case | Token | Route | Expected |
|---|---|---|---|
| Owning company reads | `a_user` | `GET /api/projects/:P1` | 200 |
| Owning company writes | `a_user` | `POST /api/projects/:P1/certificates` | 403 `insufficient_role` (analyst cannot delete/approve) |
| Consultant reads | `b_user` (company B, grant `consultant`) | `GET /api/projects/:P1` | 200 |
| Consultant writes a measurement | `b_user` | `POST /api/projects/:P1/measurements` with `['contractor','consultant']` | 200 |
| Consultant tries to approve the certificate | `b_user` | `POST …/certificates/:id/approve` (owner-only) | 404 `Project not found` |
| Bank auditor reads | `c_bank` | `GET /api/projects/:P1/boq` | 200 |
| Bank auditor writes | `c_bank` | `POST …/boq/items` | 403 `insufficient_project_role` |
| Revoked grant | after `revokeProjectMember` | `GET /api/projects/:P1` as `b_user` | 404 |
| Company-wide grant | `project_members(P1, B, NULL, 'viewer')` | `GET` as any B user | 200; `POST` as B user | 403 |
| User in a company with no grant | `b_admin` | `GET /api/projects/:P1` | 404 |
| Grant written for a foreign user | SQL: `INSERT project_members` with `user_id` from company A but `company_id = B` | — | trigger raises `check_violation` |

## 6. Tier gating and seats

- [ ] `pro` company hitting a `fraud_engine` route (Risk & fraud screen, `POST /api/fraud-detection/:id`): **403 `tier_feature_locked`**, body names `requiredTier: 'enterprise'`, and the audit trail records the refusal.
- [ ] `pro` company hitting `cad_bim` (BIM import, DWG convert, DEM terrain): 403 `tier_feature_locked`, `requiredTier: 'premium'`.
- [ ] `pro` company hitting `field_evidence`, `cris_export`, `local_rules_ai`: 403.
- [ ] `premium` company: `cad_bim`, `field_evidence`, `cris_export` 200; `fraud_engine` 403.
- [ ] `enterprise`: every feature 200.
- [ ] Unknown feature key passed to `requireTierFeature` throws at registration, not at request time (a typo must not silently disable a gate).
- [ ] A company whose tier was lowered (enterprise → pro) loses the enterprise routes on the **next request**, without a re-login (`tier` is read per request from `companies`).
- [ ] Seats: company A (max 5) invites up to 5 → 201 each; the 6th → **403 `seat_limit_reached`** with `used: 5, maxSeats: 5`.
- [ ] Two concurrent 6th invites (Promise.all) → exactly one succeeds; the other fails with 403 or the database's `seat_limit_reached` mapped to 403. Neither is a 500.
- [ ] `enterprise` (max_seats NULL) invites 40 accounts in a loop without a seat error.
- [ ] Removing an account frees a seat; the next invite succeeds.
- [ ] Direct SQL `INSERT INTO users (…, company_id = A)` past the limit raises `check_violation` (proves the trigger, not just the middleware).
- [ ] `subscription_status = 'suspended'` → every route except `/auth/*` answers **402 `company_subscription_inactive`**; `past_due` still works (a failed card must not stop a site).

## 7. Evidence attachments

- [ ] Upload with `project_id = P1` as `a_user` (tier `pro`, feature `field_evidence`) → 403 `tier_feature_locked`. Same request as `b_user` (premium, consultant) → 201.
- [ ] `company_id` is filled from the project by the trigger when the client omits it.
- [ ] Upload with `company_id = B` on a project owned by A → `check_violation`, not a stored row.
- [ ] Delivery-linked evidence: `delivery_id` of a P1 delivery, `project_id` NULL → row stored with `project_id = P1` derived.
- [ ] Two parents at once (`project_id` **and** `delivery_id`) → rejected by the `evidence_set_tenant` trigger with `check_violation` (the constraint cannot decide this, because the trigger legitimately fills `project_id` from the delivery).
- [ ] No parent at all → `evidence_one_parent` violation.
- [ ] `sha256_hash = 'xyz'` → format violation; a valid 64-hex hash → 201.
- [ ] Re-registering the same `file_key` in the same company → unique violation mapped to 409; the same key in another company → 201.
- [ ] `gps_lat = 91` → range violation; `gps_lat = NULL` accepted.
- [ ] `uploaded_by` survives deleting the uploader (`ON DELETE SET NULL`).

## 8. Regression — the product still works

- [ ] `node --test test/*.test.js` passes with `TEST_DATABASE_URL` set (277 tests before this change; the count must go up, not down).
- [ ] `npm run build` in `frontend/` exits 0.
- [ ] A single-company deployment (one company, one owner) can do the full payment-certificate flow end to end: BOQ item → measurement → certificate → approve → pay.
- [ ] The audit trail still names the actor after their account is deleted (snapshot columns retained).
- [ ] Login, MFA enrolment, forgot-password and reset all still work end to end on a tenant-scoped account.

## 9. Suggested order of work

1. Migration 002 on a database copy; fix any row the preflight reports.
2. Wire `authenticateToken` + `revokeUserTokens` into login/change-password/reset **first** — it is the security fix and changes no permissions.
3. Add `company_id` to every `WHERE` on tenant tables and convert `/api/users`, `/api/audit` to `requireTenantScope`.
4. Switch project routes to `requireProjectAccess` (owner-only routes to `requireProjectOwner`).
5. Add `requireTierFeature` and `enforceSeatLimit` to the invite and module routes.
6. Re-run this checklist; then `VALIDATE CONSTRAINT` on the two project checks.
