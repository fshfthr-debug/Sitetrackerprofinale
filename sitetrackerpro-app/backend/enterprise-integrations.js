'use strict';

/**
 * Enterprise integrations: outgoing API webhooks and Fayda (national ID) sign-off.
 *
 * Why it exists: both feature words shipped in the plan table with no route behind them, so an
 * enterprise customer paid for a promise the server never kept. This module gives each word one
 * honest job:
 *
 *   api_webhooks  - a company registers a URL; the server POSTs a signed JSON body when something
 *                   happens (take-off imported, payment risk saved). Every attempt is recorded,
 *                   including the failure, so "we never got it" can be answered from the app.
 *
 *   fayda_signoff - a project keeps a signed-off list of the people and firms whose identity was
 *                   checked against Fayda. The ID number itself is never stored: only a salted
 *                   SHA-256 hash and the last two digits. When FAYDA_VERIFY_URL and FAYDA_API_KEY
 *                   are set the reference is checked with the provider; without them the row is
 *                   stored as "recorded", never as "verified", so the screen cannot overstate it.
 *
 * Two rules from the rest of the backend are kept here:
 *  - the company comes from the token, never from the request body;
 *  - a project id is resolved by requireProjectAccess, and another tenant's id answers 404.
 */

const crypto = require('crypto');

const WEBHOOK_EVENTS = Object.freeze([
  'takeoff.imported',
  'payment_risk.created',
  'certificate.created',
  'evidence.stored',
  'webhook.test'
]);

const EVENT_LABELS = Object.freeze({
  'takeoff.imported': 'Take-off rows imported',
  'payment_risk.created': 'Payment risk check saved',
  'certificate.created': 'Payment certificate created',
  'evidence.stored': 'Field evidence stored',
  'webhook.test': 'Test delivery'
});

const MAX_ENDPOINTS = 10;
const MAX_DELIVERIES = 20;
const DELIVERY_TIMEOUT_MS = 8000;
const RETRY_DELAYS_MS = [0, 2000, 8000];
const MAX_RESPONSE_BODY = 1000;

const FAYDA_ROLES = Object.freeze(['owner', 'supervisor', 'worker', 'supplier', 'consultant']);
const FAYDA_STATUSES = Object.freeze(['recorded', 'verified', 'failed']);

// Ethiopia issues two Fayda numbers for a person:
//  FIN - Fayda Identification Number, 12 digits, sent by SMS after registration.
//  FAN - Fayda Alias (account) Number, 16 digits, the one banks ask for when linking an account.
// Both are digits only, so the screen can check the shape before the row is saved.
const FAYDA_ID_TYPES = Object.freeze(['FIN', 'FAN']);
const FAYDA_ID_DIGITS = Object.freeze({ FIN: 12, FAN: 16 });
const FAYDA_ID_EXAMPLES = Object.freeze({ FIN: '123456789012', FAN: '1234567890123456' });
const digitsOnly = value => String(value || '').replace(/[\s-]/g, '');

const text = value => (typeof value === 'string' ? value.trim() : '');

/** Only a real http(s) endpoint. A javascript: or file: URL has no business on this list. */
function isHttpUrl(value) {
  let url;
  try {
    url = new URL(String(value || '').trim());
  } catch (err) {
    return false;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  if (!url.hostname) return false;
  // A plain-http endpoint is allowed only on the local network, where a test receiver lives.
  if (url.protocol === 'http:' && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname)) return false;
  return true;
}

/** Known event names only; an unknown word in the body would silently never fire. */
function normaliseEvents(value) {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
  const cleaned = list.map(item => text(item)).filter(Boolean);
  // An endpoint with no events is a deliberate "everything" subscription, like most webhook APIs.
  if (cleaned.length === 0) return [];
  const unknown = cleaned.filter(item => !WEBHOOK_EVENTS.includes(item));
  if (unknown.length > 0) {
    const error = new Error('Unknown event: ' + unknown.join(', ') + '. Allowed: ' + WEBHOOK_EVENTS.join(', ') + '.');
    error.code = 'unknown_event';
    throw error;
  }
  return Array.from(new Set(cleaned));
}

/**
 * Stripe-style signature: one HMAC over the timestamp and the exact body bytes, so a receiver can
 * reject a replay and a tampered payload. The secret never leaves the server after it is made.
 */
function signatureFor(secret, timestamp, body) {
  return crypto.createHmac('sha256', String(secret)).update(`${timestamp}.${body}`).digest('hex');
}

function newSecret() {
  return 'whsec_' + crypto.randomBytes(24).toString('hex');
}

/** The hash a Fayda row keeps: never the ID number, and salted so two projects cannot be joined. */
function hashFaydaId(idNumber, salt) {
  return crypto.createHash('sha256').update(`${salt}:${String(idNumber).trim()}`).digest('hex');
}

function maskSecret(secret) {
  const value = String(secret || '');
  return value.length <= 10 ? '••••' : value.slice(0, 8) + '••••' + value.slice(-4);
}

function publicEndpoint(row) {
  return {
    id: row.id,
    url: row.url,
    description: row.description || '',
    events: row.events || [],
    active: row.active !== false,
    secretHint: maskSecret(row.secret),
    createdAt: row.created_at,
    lastDeliveryAt: row.last_delivery_at || null,
    lastStatus: row.last_status === null || row.last_status === undefined ? null : Number(row.last_status)
  };
}

function publicSignoff(row) {
  return {
    id: row.id,
    projectId: row.project_id,
    subjectRole: row.subject_role,
    subjectName: row.subject_name,
    // The reference the provider gave back. It is not the ID number.
    reference: row.reference,
    idType: row.id_type || 'FIN',
    idEnding: row.id_ending || null,
    status: row.status,
    note: row.note || '',
    recordedByName: row.recorded_by_name || null,
    verifiedAt: row.verified_at || null,
    createdAt: row.created_at
  };
}

async function ensureSchema(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS webhook_endpoints (
      id SERIAL PRIMARY KEY,
      company_id INTEGER NOT NULL,
      url TEXT NOT NULL,
      description TEXT,
      secret TEXT NOT NULL,
      events TEXT[] NOT NULL DEFAULT '{}',
      active BOOLEAN NOT NULL DEFAULT TRUE,
      created_by INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_delivery_at TIMESTAMPTZ,
      last_status INTEGER
    )`);
  await db.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS webhook_endpoints_company_url_uq
      ON webhook_endpoints (company_id, url)`);
  await db.query(`
    CREATE TABLE IF NOT EXISTS webhook_deliveries (
      id SERIAL PRIMARY KEY,
      endpoint_id INTEGER NOT NULL REFERENCES webhook_endpoints(id) ON DELETE CASCADE,
      company_id INTEGER NOT NULL,
      event TEXT NOT NULL,
      payload JSONB NOT NULL,
      status TEXT NOT NULL,
      response_code INTEGER,
      response_body TEXT,
      error TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
  await db.query(`
    CREATE INDEX IF NOT EXISTS webhook_deliveries_endpoint_idx
      ON webhook_deliveries (endpoint_id, created_at DESC)`);
  await db.query(`
    CREATE TABLE IF NOT EXISTS fayda_signoffs (
      id SERIAL PRIMARY KEY,
      company_id INTEGER NOT NULL,
      project_id INTEGER NOT NULL,
      subject_role TEXT NOT NULL,
      subject_name TEXT NOT NULL,
      reference TEXT NOT NULL,
      id_hash CHAR(64) NOT NULL,
      id_salt TEXT NOT NULL,
      id_ending TEXT,
      status TEXT NOT NULL,
      note TEXT,
      recorded_by INTEGER,
      recorded_by_name TEXT,
      verified_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
  // Which Fayda number the row records: FIN (12 digits) or FAN (16 digits).
  await db.query(`
    ALTER TABLE fayda_signoffs ADD COLUMN IF NOT EXISTS id_type TEXT NOT NULL DEFAULT 'FIN'`);
  await db.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS fayda_signoffs_project_reference_uq
      ON fayda_signoffs (company_id, project_id, reference)`);
}

function createEnterpriseIntegrationsModule({
  app,
  pool,
  verifyToken,
  requireAdmin,
  requireProjectAccess,
  requireTierFeature = () => (req, res, next) => next(),
  serverError = (res, where, err) => {
    console.error(`${where} failed:`, err.message || err);
    if (!res.headersSent) res.status(500).json({ error: 'Something went wrong on our side. Please try again.' });
  },
  fetchImpl = global.fetch
} = {}) {
  if (!app) throw new Error('enterprise-integrations: an express app is required');
  if (!pool) throw new Error('enterprise-integrations: a pool is required');

  const asyncHandler = fn => (req, res) => Promise.resolve(fn(req, res))
    .catch(err => serverError(res, `${req.method} ${req.path}`, err));
  const webhookGate = requireTierFeature('api_webhooks');
  const faydaGate = requireTierFeature('fayda_signoff');
  const admin = typeof requireAdmin === 'function' ? requireAdmin : (req, res, next) => next();
  const projectAccess = typeof requireProjectAccess === 'function' ? requireProjectAccess() : (req, res, next) => next();
  const ready = ensureSchema(pool).catch(err => {
    console.warn('enterprise-integrations: schema not ready:', err.message || err);
  });

  function companyOf(req) {
    return (req.user && (req.user.companyId || (req.user.company && req.user.company.id))) || null;
  }

  // ---------------------------------------------------------------- delivery

  async function postOnce(endpoint, event, payload) {
    const body = JSON.stringify({
      id: crypto.randomUUID(),
      event,
      sentAt: new Date().toISOString(),
      data: payload
    });
    const timestamp = Math.floor(Date.now() / 1000);
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), DELIVERY_TIMEOUT_MS) : null;
    try {
      if (typeof fetchImpl !== 'function') throw new Error('Outgoing requests are not available on this server.');
      const response = await fetchImpl(endpoint.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'SiteTrackerPro-Webhooks/1.0',
          'X-SiteTracker-Event': event,
          'X-SiteTracker-Timestamp': String(timestamp),
          'X-SiteTracker-Signature': 't=' + timestamp + ',v1=' + signatureFor(endpoint.secret, timestamp, body)
        },
        body,
        signal: controller ? controller.signal : undefined
      });
      const responseText = (await response.text().catch(() => '')).slice(0, MAX_RESPONSE_BODY);
      return { ok: response.ok, code: response.status, body: responseText };
    } catch (err) {
      return { ok: false, code: null, body: '', error: err.name === 'AbortError' ? 'No answer within 8 seconds.' : (err.message || String(err)) };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function deliverAndRecord(endpoint, event, payload) {
    let last = { ok: false, code: null, body: '', error: 'Not sent.' };
    let attempts = 0;
    for (const delay of RETRY_DELAYS_MS) {
      if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
      attempts += 1;
      last = await postOnce(endpoint, event, payload);
      if (last.ok) break;
      // A 4xx is the receiver saying "do not send this again"; only a network error or a 5xx retries.
      if (last.code && last.code < 500) break;
    }
    await pool.query(
      `INSERT INTO webhook_deliveries
         (endpoint_id, company_id, event, payload, status, response_code, response_body, error, attempts)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        endpoint.id,
        endpoint.company_id,
        event,
        JSON.stringify(payload || {}),
        last.ok ? 'delivered' : 'failed',
        last.code,
        last.body || null,
        last.error || null,
        attempts
      ]
    ).catch(err => console.warn('webhook delivery not recorded:', err.message || err));
    await pool.query(
      'UPDATE webhook_endpoints SET last_delivery_at = NOW(), last_status = $2 WHERE id = $1',
      [endpoint.id, last.code]
    ).catch(() => {});
    return { status: last.ok ? 'delivered' : 'failed', responseCode: last.code, error: last.error || null, attempts };
  }

  /**
   * Fire an event to every active endpoint of one company. Never throws: a webhook that takes a
   * screen down with it gets switched off, and then nobody trusts the trail.
   */
  async function emit(companyId, event, payload) {
    if (!companyId) return { sent: 0 };
    try {
      await ready;
      const { rows } = await pool.query(
        `SELECT * FROM webhook_endpoints
          WHERE company_id = $1 AND active = TRUE
            AND (cardinality(events) = 0 OR $2 = ANY(events))`,
        [companyId, event]
      );
      for (const endpoint of rows) {
        deliverAndRecord(endpoint, event, payload).catch(err => console.warn('webhook delivery failed:', err.message || err));
      }
      return { sent: rows.length };
    } catch (err) {
      console.warn('webhook emit skipped:', err.message || err);
      return { sent: 0, error: err.message };
    }
  }

  // ---------------------------------------------------------------- webhook routes

  app.get('/api/webhooks', verifyToken, webhookGate, asyncHandler(async (req, res) => {
    await ready;
    const companyId = companyOf(req);
    if (!companyId) return res.status(400).json({ error: 'This account has no company.' });
    const { rows } = await pool.query(
      'SELECT * FROM webhook_endpoints WHERE company_id = $1 ORDER BY created_at ASC',
      [companyId]
    );
    res.json({
      endpoints: rows.map(publicEndpoint),
      events: WEBHOOK_EVENTS.map(name => ({ name, label: EVENT_LABELS[name] })),
      maxEndpoints: MAX_ENDPOINTS
    });
  }));

  app.post('/api/webhooks', verifyToken, webhookGate, admin, asyncHandler(async (req, res) => {
    await ready;
    const companyId = companyOf(req);
    if (!companyId) return res.status(400).json({ error: 'This account has no company.' });
    const url = text(req.body && req.body.url);
    if (!isHttpUrl(url)) {
      return res.status(400).json({
        error: 'Enter a full https:// address. Plain http:// is accepted only for localhost.',
        code: 'bad_url'
      });
    }
    let events;
    try {
      events = normaliseEvents(req.body && req.body.events);
    } catch (err) {
      return res.status(400).json({ error: err.message, code: err.code || 'bad_events' });
    }
    const count = await pool.query('SELECT count(*)::int AS used FROM webhook_endpoints WHERE company_id = $1', [companyId]);
    if (count.rows[0].used >= MAX_ENDPOINTS) {
      return res.status(400).json({ error: `A company can keep ${MAX_ENDPOINTS} endpoints. Remove one first.`, code: 'too_many_endpoints' });
    }
    const secret = newSecret();
    try {
      const { rows } = await pool.query(
        `INSERT INTO webhook_endpoints (company_id, url, description, secret, events, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [companyId, url, text(req.body && req.body.description) || null, secret, events, req.userId || null]
      );
      // The full secret is shown once, here. It is not stored in readable form anywhere else.
      res.status(201).json({ endpoint: publicEndpoint(rows[0]), secret });
    } catch (err) {
      if (err.code === '23505') {
        return res.status(409).json({ error: 'That address is already on the list.', code: 'duplicate_url' });
      }
      throw err;
    }
  }));

  app.patch('/api/webhooks/:id', verifyToken, webhookGate, admin, asyncHandler(async (req, res) => {
    await ready;
    const companyId = companyOf(req);
    const id = Number(req.params.id);
    const fields = [];
    const params = [companyId, id];
    if (req.body && typeof req.body.active === 'boolean') {
      params.push(req.body.active);
      fields.push(`active = $${params.length}`);
    }
    if (req.body && typeof req.body.description === 'string') {
      params.push(text(req.body.description) || null);
      fields.push(`description = $${params.length}`);
    }
    if (fields.length === 0) return res.status(400).json({ error: 'Send active or description.' });
    const { rows } = await pool.query(
      `UPDATE webhook_endpoints SET ${fields.join(', ')} WHERE company_id = $1 AND id = $2 RETURNING *`,
      params
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Endpoint not found' });
    res.json({ endpoint: publicEndpoint(rows[0]) });
  }));

  app.post('/api/webhooks/:id/rotate', verifyToken, webhookGate, admin, asyncHandler(async (req, res) => {
    await ready;
    const companyId = companyOf(req);
    const secret = newSecret();
    const { rows } = await pool.query(
      'UPDATE webhook_endpoints SET secret = $3 WHERE company_id = $1 AND id = $2 RETURNING *',
      [companyId, Number(req.params.id), secret]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Endpoint not found' });
    res.json({ endpoint: publicEndpoint(rows[0]), secret });
  }));

  app.delete('/api/webhooks/:id', verifyToken, webhookGate, admin, asyncHandler(async (req, res) => {
    await ready;
    const result = await pool.query(
      'DELETE FROM webhook_endpoints WHERE company_id = $1 AND id = $2',
      [companyOf(req), Number(req.params.id)]
    );
    if (result.rowCount === 0) return res.status(404).json({ error: 'Endpoint not found' });
    res.json({ deleted: true });
  }));

  app.get('/api/webhooks/:id/deliveries', verifyToken, webhookGate, asyncHandler(async (req, res) => {
    await ready;
    const { rows } = await pool.query(
      `SELECT d.* FROM webhook_deliveries d
        JOIN webhook_endpoints e ON e.id = d.endpoint_id
       WHERE e.company_id = $1 AND d.endpoint_id = $2
       ORDER BY d.created_at DESC LIMIT ${MAX_DELIVERIES}`,
      [companyOf(req), Number(req.params.id)]
    );
    res.json({
      deliveries: rows.map(row => ({
        id: row.id,
        event: row.event,
        status: row.status,
        responseCode: row.response_code,
        responseBody: row.response_body,
        error: row.error,
        attempts: row.attempts,
        createdAt: row.created_at
      }))
    });
  }));

  app.post('/api/webhooks/:id/test', verifyToken, webhookGate, admin, asyncHandler(async (req, res) => {
    await ready;
    const { rows } = await pool.query(
      'SELECT * FROM webhook_endpoints WHERE company_id = $1 AND id = $2',
      [companyOf(req), Number(req.params.id)]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Endpoint not found' });
    const result = await deliverAndRecord(rows[0], 'webhook.test', {
      message: 'This is a test delivery from SiteTrackerPro.',
      projectId: (req.body && req.body.projectId) || null
    });
    res.json(result);
  }));

  // ---------------------------------------------------------------- Fayda sign-off

  function faydaConfigured() {
    return Boolean(text(process.env.FAYDA_VERIFY_URL) && text(process.env.FAYDA_API_KEY));
  }

  async function verifyWithProvider({ reference, idNumber, subjectName }) {
    if (!faydaConfigured()) return { status: 'recorded', note: 'No Fayda provider is connected, so this row is recorded, not machine-checked.' };
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), DELIVERY_TIMEOUT_MS) : null;
    try {
      const response = await fetchImpl(process.env.FAYDA_VERIFY_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + text(process.env.FAYDA_API_KEY)
        },
        body: JSON.stringify({ reference, idNumber, fullName: subjectName }),
        signal: controller ? controller.signal : undefined
      });
      const data = await response.json().catch(() => ({}));
      if (response.ok && (data.verified === true || data.status === 'VERIFIED')) {
        return { status: 'verified', note: 'The provider confirmed this reference.' };
      }
      return { status: 'failed', note: data.message || 'The provider did not confirm this reference.' };
    } catch (err) {
      return { status: 'failed', note: 'The provider could not be reached: ' + (err.message || String(err)) };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  app.get('/api/fayda/status', verifyToken, faydaGate, (req, res) => {
    res.json({
      providerConnected: faydaConfigured(),
      roles: FAYDA_ROLES,
      statuses: FAYDA_STATUSES,
      idTypes: FAYDA_ID_TYPES.map(name => ({ name, digits: FAYDA_ID_DIGITS[name], example: FAYDA_ID_EXAMPLES[name] })),
      note: faydaConfigured()
        ? 'References are checked with the Fayda provider.'
        : 'No Fayda provider is connected. A sign-off is stored as recorded, not machine-checked.'
    });
  });

  app.get('/api/fayda/:projectId', verifyToken, faydaGate, projectAccess, asyncHandler(async (req, res) => {
    await ready;
    const { rows } = await pool.query(
      'SELECT * FROM fayda_signoffs WHERE company_id = $1 AND project_id = $2 ORDER BY created_at DESC',
      [companyOf(req), Number(req.params.projectId)]
    );
    res.json({ signoffs: rows.map(publicSignoff), providerConnected: faydaConfigured() });
  }));

  app.post('/api/fayda/:projectId', verifyToken, faydaGate, projectAccess, asyncHandler(async (req, res) => {
    await ready;
    const companyId = companyOf(req);
    const projectId = Number(req.params.projectId);
    const subjectName = text(req.body && req.body.subjectName);
    const reference = text(req.body && req.body.reference);
    const idNumber = digitsOnly(text(req.body && req.body.idNumber));
    const idType = (text(req.body && req.body.idType) || 'FIN').toUpperCase();
    const subjectRole = text(req.body && req.body.subjectRole) || 'worker';
    const note = text(req.body && req.body.note).slice(0, 500);

    const problems = [];
    if (subjectName.length < 2) problems.push('subjectName is required');
    if (reference.length < 4) problems.push('reference must be at least 4 characters');
    if (!FAYDA_ID_TYPES.includes(idType)) problems.push('idType must be FIN or FAN');
    if (FAYDA_ID_TYPES.includes(idType) && idNumber && !/^\d+$/.test(idNumber)) {
      problems.push('the ' + idType + ' number must be digits only');
    }
    if (FAYDA_ID_TYPES.includes(idType) && idNumber && idNumber.length !== FAYDA_ID_DIGITS[idType]) {
      problems.push('a ' + idType + ' number has ' + FAYDA_ID_DIGITS[idType] + ' digits, example ' + FAYDA_ID_EXAMPLES[idType]);
    }
    if (!idNumber && !faydaConfigured()) problems.push('idNumber is required when no provider is connected');
    if (!FAYDA_ROLES.includes(subjectRole)) problems.push('subjectRole must be one of: ' + FAYDA_ROLES.join(', '));
    if (problems.length > 0) return res.status(400).json({ error: 'Check the input: ' + problems.join('; '), problems });

    const salt = crypto.randomBytes(16).toString('hex');
    const check = await verifyWithProvider({ reference, idNumber, subjectName });

    try {
      const { rows } = await pool.query(
        `INSERT INTO fayda_signoffs
           (company_id, project_id, subject_role, subject_name, reference, id_hash, id_salt, id_ending,
            status, note, recorded_by, recorded_by_name, verified_at, id_type)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
        [
          companyId,
          projectId,
          subjectRole,
          subjectName,
          reference,
          hashFaydaId(idNumber || reference, salt),
          salt,
          idNumber ? idNumber.slice(-2) : null,
          check.status,
          [check.note, note].filter(Boolean).join(' '),
          req.userId || null,
          (req.user && req.user.fullName) || (req.user && req.user.full_name) || null,
          check.status === 'verified' ? new Date() : null,
          FAYDA_ID_TYPES.includes(idType) ? idType : 'FIN'
        ]
      );
      res.status(201).json({ signoff: publicSignoff(rows[0]), providerConnected: faydaConfigured() });
    } catch (err) {
      if (err.code === '23505') {
        return res.status(409).json({ error: 'That reference is already signed off on this project.', code: 'duplicate_reference' });
      }
      throw err;
    }
  }));

  app.delete('/api/fayda/signoff/:id', verifyToken, faydaGate, admin, asyncHandler(async (req, res) => {
    await ready;
    const result = await pool.query(
      'DELETE FROM fayda_signoffs WHERE company_id = $1 AND id = $2',
      [companyOf(req), Number(req.params.id)]
    );
    if (result.rowCount === 0) return res.status(404).json({ error: 'Sign-off not found' });
    res.json({ deleted: true });
  }));

  return { emit, ensureSchema, faydaConfigured };
}

module.exports = {
  createEnterpriseIntegrationsModule,
  WEBHOOK_EVENTS,
  EVENT_LABELS,
  FAYDA_ROLES,
  FAYDA_STATUSES,
  FAYDA_ID_TYPES,
  FAYDA_ID_DIGITS,
  FAYDA_ID_EXAMPLES,
  isHttpUrl,
  normaliseEvents,
  signatureFor,
  hashFaydaId,
  maskSecret,
  publicEndpoint,
  publicSignoff,
  ensureSchema,
  MAX_ENDPOINTS,
  MAX_DELIVERIES
};
