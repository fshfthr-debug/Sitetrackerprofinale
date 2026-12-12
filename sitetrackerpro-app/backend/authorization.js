'use strict';
/**
 * Authorization for the multi-tenant edition.
 *
 * This module replaces the three ad-hoc guards the single-tenant build grew:
 * verifyToken() (JWT + role), requireAdmin() (any admin sees everything) and
 * requireProjectAccess() (owner of projects.user_id). Each rule below exists because the
 * previous one leaked across companies:
 *
 *   1. authenticateToken  - a token is only as good as its version. Password change, reset,
 *                           sign-out everywhere, MFA disable and a completed role change all
 *                           increment users.token_version, so every token minted earlier dies
 *                           on its next request instead of living out its seven days.
 *   2. requireTenantScope - an admin of company A is an admin of company A only. Any route
 *                           that takes an id from the URL, a query string or a body field goes
 *                           through this before it touches a row.
 *   3. requireProjectAccess - access to a project is: the owning company, or an explicit
 *                           project_members grant for your company (or you) with a role the
 *                           route allows. Nothing else.
 *   4. requireTierFeature - a company only gets what it pays for. Feature -> minimum tier is
 *                           data, not an `if` scattered through 85 routes.
 *   5. enforceSeatLimit   - counts seats inside the company, and refuses an invite past
 *                           max_seats. The database enforces the same rule (migration 002)
 *                           so two simultaneous invites cannot both win.
 *
 * Usage from backend-v3-enhanced.js:
 *
 *   const createAuthorization = require('./authorization');
 *   const authz = createAuthorization({ pool, jwt, secret: JWT_SECRET });
 *   const { authenticateToken, requireTenantScope, requireProjectAccess,
 *           requireTierFeature, enforceSeatLimit } = authz;
 *
 *   app.get('/api/users', authenticateToken, requireTenantScope(), guardAdmin(visibleUsers), handler);
 *   app.post('/api/projects/:projectId/boq/items', authenticateToken,
 *     requireProjectAccess(req => req.params.projectId, ['contractor', 'consultant']),
 *     requireTierFeature('cad_bim'), guardAdmin(visibleItems), handler);
 *
 * Everything in this file is a factory over `pool` so the tests can pass a database handle and
 * a stub jwt, exactly like the rest of the backend modules.
 */

// ==================== TIERS AND FEATURES ====================

const TIER_RANK = { pro: 1, premium: 2, enterprise: 3 };

// Seats are also stored on companies.max_seats; these are the defaults a new company gets.
// NULL means unlimited, which only enterprise may hold.
const TIER_SEATS = { pro: 5, premium: 25, enterprise: null };

// Feature -> the lowest tier that includes it. Adding a feature here is the whole change;
// routes ask for the key, never for the tier.
const FEATURES = {
  // pro - base/SME: core GIS, survey points, bilingual materials, progress and machinery logs
  core_gis: 'pro',
  survey_points: 'pro',
  materials_bilingual: 'pro',
  progress_logs: 'pro',
  machinery_logs: 'pro',
  project_register: 'pro',

  // premium - mid-size contractors and consultants
  cad_bim: 'premium',
  dwg_convert: 'premium',
  dem_terrain: 'premium',
  field_evidence: 'premium',
  cris_export: 'premium',
  local_rules_ai: 'premium',

  // enterprise - banks and tier-1
  fraud_engine: 'enterprise',
  market_price_benchmarks: 'enterprise',
  api_webhooks: 'enterprise',
  fayda_signoff: 'enterprise'
};

// A suspended or cancelled subscription keeps read access to nothing but the account screens:
// the data stays, the service stops. past_due still works, so a failed card does not take a
// site down mid-shift.
const BLOCKED_SUBSCRIPTION_STATUSES = new Set(['suspended', 'cancelled']);
const SELF_SERVICE_PATHS = new Set([
  '/auth/me', '/auth/change-password', '/auth/mfa', '/auth/mfa/setup',
  '/auth/mfa/enable', '/auth/mfa/disable', '/api/ai/chat'
]);

function tierRank(tier) {
  return TIER_RANK[tier] || 0;
}

/** Does `tier` include `featureKey`? An unknown feature or tier grants nothing. */
function tierAllows(tier, featureKey, table = FEATURES) {
  const needed = table[featureKey];
  if (!needed) return false;
  return tierRank(tier) >= tierRank(needed);
}

function seatsForTier(tier) {
  return Object.prototype.hasOwnProperty.call(TIER_SEATS, tier) ? TIER_SEATS[tier] : 0;
}

//
// A deployment can lower one feature for every company without editing code: the Field Evidence
// module is premium by default, and FIELD_EVIDENCE_MIN_TIER=pro opens it to the SME plan on a
// server whose owners have decided they want it there. Only a real tier name is accepted, so a
// typo cannot accidentally unlock anything.
function featureTable(env = process.env) {
  const table = { ...FEATURES };
  const override = String((env && env.FIELD_EVIDENCE_MIN_TIER) || '').trim().toLowerCase();
  if (override && Object.prototype.hasOwnProperty.call(TIER_RANK, override)) {
    table.field_evidence = override;
  }
  return table;
}

// ==================== ERRORS ====================

// 404 rather than 403 where a row belongs to another tenant: a 403 confirms that the id
// exists, which is itself a cross-tenant leak. The single-tenant build already answered 404
// for someone else's project, and that behaviour is kept.
function notFound(res, what) {
  return res.status(404).json({ error: (what || 'Resource') + ' not found' });
}

function forbidden(res, message, code, extra) {
  return res.status(403).json(Object.assign({ error: message, code: code }, extra || {}));
}

// ==================== FACTORY ====================

function createAuthorization(options) {
  const { pool, jwt, secret, env = process.env } = options || {};
  const features = options && options.features ? options.features : featureTable(env);
  // Plans are off unless the deployment asks for them. The owner of a deployment that sells
  // nothing, or that has not written its plan sheet yet, must not be locked out of its own
  // modules. Set PLAN_ENFORCEMENT=on to make companies.pro gate features again. A suspended or
  // cancelled subscription still stops the service: that is a security rule, not a price.
  const plansEnforced = options && options.enforcePlans !== undefined
    ? Boolean(options.enforcePlans)
    : String((env && env.PLAN_ENFORCEMENT) || '').trim().toLowerCase() === 'on';
  if (!pool) throw new Error('authorization: a pg pool is required');
  if (!jwt || !secret) throw new Error('authorization: a jwt implementation and secret are required');

  function fail(res, err, where) {
    console.error('❌ Authorization error in ' + where + ':', err.message || err);
    if (!res.headersSent) res.status(500).json({ error: 'Could not verify access. Try again.' });
  }

  // ---------------------------------------------------------------- token revocation

  /**
   * Bumps the version counter, which is what revokes every token already issued to the user.
   * Call it on: password change, password reset, "sign out everywhere", MFA disable, a role
   * change, and deactivation. The optional db lets a caller pass a transaction client so the
   * password write and the revocation commit together.
   */
  async function revokeUserTokens(userId, db = pool) {
    const result = await db.query(
      'UPDATE users SET token_version = token_version + 1 WHERE id = $1 RETURNING token_version',
      [userId]
    );
    return result.rows[0] ? result.rows[0].token_version : null;
  }

  /** The claim every new token must carry. Keep the login routes using this one function. */
  function tokenClaims(user) {
    return { userId: user.id, tv: user.token_version };
  }

  // ---------------------------------------------------------------- authenticateToken

  /**
   * Verifies the JWT, then re-reads the account so a demotion, a password change or a
   * suspension takes effect on the next request rather than in seven days. The role is read
   * from the database for the same reason.
   */
  async function authenticateToken(req, res, next) {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) return res.status(401).json({ error: 'No token', code: 'no_token' });

    let decoded;
    try {
      decoded = jwt.verify(token, secret, { algorithms: ['HS256'] });
    } catch (err) {
      return res.status(401).json({ error: 'Invalid or expired token', code: 'invalid_token' });
    }

    // A password-only or MFA-challenge token is not a session token. It may reach the setup
    // and challenge routes and nothing else.
    const isPartial = decoded.mfa === 'setup' || decoded.mfa === 'challenge';

    try {
      const result = await pool.query(
        `SELECT u.id, u.email, u.full_name, u.role, u.company_id, u.company_role, u.token_version,
                c.name AS company_name, c.tier, c.max_seats, c.subscription_status
           FROM users u
           LEFT JOIN companies c ON c.id = u.company_id
          WHERE u.id = $1`,
        [decoded.userId]
      );
      if (result.rows.length === 0) {
        return res.status(401).json({ error: 'Invalid token', code: 'invalid_token' });
      }

      const row = result.rows[0];

      // The version comparison is the revocation check. Tokens minted before migration 002
      // carry no tv claim, so they compare as undefined/null against a value >= 1 and are
      // refused: everyone signs in once more, and no old token survives into the new model.
      if (Number(decoded.tv) !== Number(row.token_version)) {
        return res.status(401).json({
          error: 'Your session has ended. Sign in again.',
          code: 'token_revoked'
        });
      }

      if (row.company_id && BLOCKED_SUBSCRIPTION_STATUSES.has(row.subscription_status)
          && !SELF_SERVICE_PATHS.has(req.path)) {
        return res.status(402).json({
          error: 'This company subscription is ' + row.subscription_status + '. An owner can reopen it from Account.',
          code: 'company_subscription_inactive',
          subscriptionStatus: row.subscription_status
        });
      }

      if (isPartial) {
        const allowed = ['/auth/mfa', '/auth/mfa/setup', '/auth/mfa/enable', '/auth/login/mfa'];
        if (!allowed.includes(req.path)) {
          return res.status(403).json({ error: 'Finish two-factor setup first.', code: 'mfa_incomplete' });
        }
      }

      req.user = {
        id: row.id,
        email: row.email,
        fullName: row.full_name,
        // Legacy per-project role (viewer/analyst/admin); still governs HTTP methods.
        role: ['viewer', 'analyst', 'admin'].includes(row.role) ? row.role : 'viewer',
        companyId: row.company_id,
        companyRole: row.company_role,
        company: row.company_id ? {
          id: row.company_id,
          name: row.company_name,
          tier: row.tier,
          maxSeats: row.max_seats,
          subscriptionStatus: row.subscription_status
        } : null,
        tokenVersion: row.token_version
      };

      // Aliases kept so unmigrated routes that read req.userId / req.userRole keep working
      // while the routes are converted one at a time.
      req.userId = row.id;
      req.userRole = req.user.role;
      req.companyId = row.company_id;
      req.companyRole = row.company_role;

      if (isPartial) req.mfaStage = decoded.mfa;
      next();
    } catch (err) {
      fail(res, err, 'authenticateToken');
    }
  }

  // ---------------------------------------------------------------- tenant scope

  /**
   * Restricts an account-level route to the caller's own company.
   *
   * Call with no argument when the target is implicit (list users, list audit events: the
   * filter is the caller's company). Call with a getter when the target comes from the request:
   *
   *   requireTenantScope(req => req.params.companyId)
   *   requireTenantScope(req => req.body.company_id)
   *
   * A null target is a 400, not an "unscoped" read: forgetting the id must fail closed.
   */
  function requireTenantScope(getTargetCompanyId) {
    return async function tenantScope(req, res, next) {
      try {
        if (!req.user || !req.user.companyId) {
          return forbidden(res, 'This account is not attached to a company yet. Ask an owner to add it.',
            'no_company');
        }
        if (typeof getTargetCompanyId !== 'function') return next();

        const raw = await getTargetCompanyId(req);
        if (raw === undefined || raw === null || raw === '') {
          return res.status(400).json({ error: 'A company id is required for this request.', code: 'company_id_required' });
        }
        const target = Number(raw);
        if (!Number.isInteger(target) || target <= 0) {
          return res.status(400).json({ error: 'That company id is not valid.', code: 'company_id_invalid' });
        }
        if (target !== Number(req.user.companyId)) {
          return forbidden(res, 'You can only manage your own company.', 'cross_tenant_denied');
        }
        req.targetCompanyId = target;
        next();
      } catch (err) {
        fail(res, err, 'requireTenantScope');
      }
    };
  }

  /**
   * Company-level role check, for actions an ordinary member must not take (invite, remove,
   * change roles, billing). The owner role implies admin.
   */
  function requireCompanyRole(allowed) {
    const roles = Array.isArray(allowed) ? allowed : [allowed || 'admin'];
    const permitted = new Set(roles);
    if (permitted.has('admin')) permitted.add('owner');
    return function companyRole(req, res, next) {
      const role = req.user && req.user.companyRole;
      if (!role || !permitted.has(role)) {
        return forbidden(res, 'Only a company ' + roles.join(' or ') + ' can do this.',
          'insufficient_company_role', { companyRole: role || null, required: roles });
      }
      next();
    };
  }

  // ---------------------------------------------------------------- project access

  /**
   * Access to one project, however the route spells the id.
   *
   *   requireProjectAccess()                                  // any role, including viewer
   *   requireProjectAccess(['contractor', 'consultant'])      // writes that a client may not do
   *   requireProjectAccess(req => req.body.project_id, ['bank_auditor'])
   *
   * The owning company always passes; the allowed list only constrains collaborators. A route
   * that means "only the owner's own staff may certify" should say so with requireProjectOwner
   * (below) rather than by guessing a role name.
   */
  function requireProjectAccess(getProjectId, allowedRoles) {
    const roles = Array.isArray(allowedRoles) && allowedRoles.length > 0 ? new Set(allowedRoles) : null;
    const resolve = typeof getProjectId === 'function'
      ? getProjectId
      : (req => req.params.projectId || req.params.id || req.body?.projectId || req.query?.projectId);

    return async function projectAccess(req, res, next) {
      try {
        if (!req.user) return res.status(401).json({ error: 'No token', code: 'no_token' });

        const raw = await resolve(req);
        const projectId = Number(raw);
        if (!Number.isInteger(projectId) || projectId <= 0) {
          return res.status(400).json({ error: 'projectId is required', code: 'project_id_required' });
        }

        const result = await pool.query(
          `SELECT p.id, p.name, p.company_id, p.user_id,
                  (u.company_id IS NOT NULL AND u.company_id = p.company_id) AS same_company,
                  m.project_role
             FROM projects p
             JOIN users u ON u.id = $2
             LEFT JOIN project_members m
                    ON m.project_id = p.id
                   AND m.revoked_at IS NULL
                   AND (m.user_id = $2 OR (m.user_id IS NULL AND m.company_id = u.company_id))
            WHERE p.id = $1`,
          [projectId, req.user.id]
        );

        // Not found and not yours are the same answer on purpose.
        if (result.rows.length === 0) return notFound(res, 'Project');

        const row = result.rows[0];
        const viaOwnership = Boolean(row.same_company);
        const collaboratorRole = row.project_role || null;

        if (!viaOwnership && !collaboratorRole) return notFound(res, 'Project');

        // Collaborators must hold one of the roles the route allows. The owning company is
        // never filtered by project_role: its own staff are already bound by users.role.
        if (!viaOwnership && roles && !roles.has(collaboratorRole)) {
          return forbidden(res, 'Your role on this project (' + collaboratorRole + ') cannot do this.',
            'insufficient_project_role',
            { projectRole: collaboratorRole, allowed: Array.from(roles) });
        }

        req.projectId = projectId;
        req.project = {
          id: row.id,
          name: row.name,
          companyId: row.company_id,
          ownerUserId: row.user_id,
          viaOwnership,
          projectRole: viaOwnership ? 'owner_company' : collaboratorRole
        };
        next();
      } catch (err) {
        fail(res, err, 'requireProjectAccess');
      }
    };
  }

  /**
   * Stricter than requireProjectAccess: only accounts from the owning company. Use it where
   * collaboration would create a conflict of interest, e.g. a consultant approving the
   * certificate they measured, or the bank auditor deleting evidence.
   */
  function requireProjectOwner(getProjectId) {
    const resolve = typeof getProjectId === 'function' ? getProjectId : (req => req.params.projectId);
    return async function projectOwner(req, res, next) {
      try {
        const projectId = Number(await resolve(req));
        if (!Number.isInteger(projectId) || projectId <= 0) {
          return res.status(400).json({ error: 'projectId is required', code: 'project_id_required' });
        }
        const result = await pool.query(
          `SELECT p.id, p.name, p.company_id, p.user_id
             FROM projects p JOIN users u ON u.id = $2
            WHERE p.id = $1 AND u.company_id = p.company_id`,
          [projectId, req.user.id]
        );
        if (result.rows.length === 0) return notFound(res, 'Project');
        req.projectId = projectId;
        req.project = { id: result.rows[0].id, name: result.rows[0].name, companyId: result.rows[0].company_id, viaOwnership: true };
        next();
      } catch (err) {
        fail(res, err, 'requireProjectOwner');
      }
    };
  }

  // ---------------------------------------------------------------- tier gating

  /**
   * Enforces the company's plan for one feature key.
   *
   *   403 tier_feature_locked  - the plan does not include it (upgrade path in the response)
   *   402 tier_expired         - the trial ended, the plan is still askable
   *
   * Put it after authenticateToken; it needs req.user.company.
   */
  function requireTierFeature(featureKey) {
    if (!features[featureKey]) {
      throw new Error('authorization: unknown feature key "' + featureKey + '"');
    }
    const needed = features[featureKey];

    return function tierFeature(req, res, next) {
      if (!plansEnforced) return next();
      const company = req.user && req.user.company;
      if (!company) {
        return forbidden(res, 'This action needs a company plan.', 'no_company');
      }
      if (!tierAllows(company.tier, featureKey, features)) {
        return res.status(403).json({
          error: 'Your ' + company.tier + ' plan does not include ' + featureKey.replace(/_/g, ' ') + '.',
          code: 'tier_feature_locked',
          feature: featureKey,
          requiredTier: needed,
          currentTier: company.tier,
          upgradeTo: needed
        });
      }
      next();
    };
  }

  // ---------------------------------------------------------------- seats

  /**
   * Refuses an invite that would exceed the company's seat allowance. The database trigger in
   * migration 002 is the backstop for a race; this is the friendly error before a write.
   *
   * `countFn` is injectable so a test can stub the count without a database.
   */
  async function seatUsage(companyId, countFn) {
    if (typeof countFn === 'function') return countFn(companyId);
    const result = await pool.query('SELECT count(*)::int AS used FROM users WHERE company_id = $1', [companyId]);
    return result.rows[0].used;
  }

  function enforceSeatLimit(options2 = {}) {
    const countFn = options2.countFn;
    const getCompanyId = typeof options2.getCompanyId === 'function'
      ? options2.getCompanyId
      : (req => req.body?.companyId ?? req.body?.company_id ?? req.user.companyId);

    return async function seatLimit(req, res, next) {
      try {
        // With plans off there is no seat allowance to count against.
        if (!plansEnforced) {
          req.seatUsage = { used: null, maxSeats: null };
          return next();
        }
        if (!req.user || !req.user.company) {
          return forbidden(res, 'This action needs a company plan.', 'no_company');
        }
        const target = Number(await getCompanyId(req));
        if (target !== Number(req.user.companyId)) {
          return forbidden(res, 'You can only add accounts to your own company.', 'cross_tenant_denied');
        }

        const company = req.user.company;
        const used = await seatUsage(target, countFn);
        if (company.maxSeats === null || company.maxSeats === undefined) {
          req.seatUsage = { used, maxSeats: null };
          return next();                        // unlimited plan
        }
        if (used >= Number(company.maxSeats)) {
          return res.status(403).json({
            error: 'Your ' + company.tier + ' plan includes ' + company.maxSeats +
              ' seats and all of them are in use. Remove an account or upgrade the plan.',
            code: 'seat_limit_reached',
            used,
            maxSeats: company.maxSeats,
            currentTier: company.tier,
            upgradeTo: company.tier === 'pro' ? 'premium' : 'enterprise'
          });
        }
        req.seatUsage = { used, maxSeats: company.maxSeats };
        next();
      } catch (err) {
        fail(res, err, 'enforceSeatLimit');
      }
    };
  }

  // ---------------------------------------------------------------- project grants

  /**
   * Grants a collaborating company (or one person in it) a role on a project. Only the owning
   * company may grant, and only to a company it is not already in dispute with (no such table
   * yet; the hook is here so it stays one place).
   */
  async function grantProjectMember({ projectId, companyId, userId = null, projectRole, invitedBy }) {
    const result = await pool.query(
      `INSERT INTO project_members (project_id, company_id, user_id, project_role, invited_by)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (project_id, company_id, coalesce(user_id, 0))
       DO UPDATE SET project_role = EXCLUDED.project_role, revoked_at = NULL
       RETURNING *`,
      [projectId, companyId, userId, projectRole, invitedBy]
    );
    return result.rows[0];
  }

  async function revokeProjectMember({ projectId, companyId, userId = null }) {
    const result = await pool.query(
      `UPDATE project_members SET revoked_at = CURRENT_TIMESTAMP
        WHERE project_id = $1 AND company_id = $2
          AND coalesce(user_id, 0) = coalesce($3, 0) AND revoked_at IS NULL
        RETURNING *`,
      [projectId, companyId, userId]
    );
    return result.rows[0] || null;
  }

  return {
    authenticateToken,
    requireTenantScope,
    requireCompanyRole,
    requireProjectAccess,
    requireProjectOwner,
    requireTierFeature,
    enforceSeatLimit,
    seatUsage,
    revokeUserTokens,
    tokenClaims,
    grantProjectMember,
    revokeProjectMember,
    // Exposed so routes and tests read one definition of the plan.
    tierAllows,
    tierRank,
    seatsForTier,
    plansEnforced,
    FEATURES,
    TIER_SEATS
  };
}

module.exports = createAuthorization;
module.exports.FEATURES = FEATURES;
module.exports.TIER_RANK = TIER_RANK;
module.exports.TIER_SEATS = TIER_SEATS;
module.exports.tierAllows = tierAllows;
module.exports.tierRank = tierRank;
module.exports.seatsForTier = seatsForTier;
module.exports.BLOCKED_SUBSCRIPTION_STATUSES = BLOCKED_SUBSCRIPTION_STATUSES;
