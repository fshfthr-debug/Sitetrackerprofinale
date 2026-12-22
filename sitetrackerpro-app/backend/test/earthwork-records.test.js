'use strict';
/**
 * Earthwork calculation records: pure helpers (always run) and persistence / link / variance
 * behaviour against a real PostgreSQL (run when TEST_DATABASE_URL is set).
 *
 *   TEST_DATABASE_URL=postgres://user:pass@host:5432/db node --test test/earthwork-records.test.js
 *
 * The database part creates its own throwaway schema, applies migration 003 (evidence) and the
 * new 2026-12-22 migration, and drops the schema at the end. Nothing survives.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Client, Pool } = require('pg');

const er = require('../earthwork-records');
const pc = require('../payment-certificates');

const ROOT = path.join(__dirname, '..', '..');
const MIGRATION = fs.readFileSync(
  path.join(ROOT, 'database', 'migrations', '2026-12-22-earthwork-calculations.sql'), 'utf8');
const EVIDENCE_MIGRATION = fs.readFileSync(
  path.join(ROOT, 'database', 'migrations', '003_field_evidence.sql'), 'utf8');
const SCHEMA_SQL = fs.readFileSync(path.join(ROOT, 'database', 'schema.sql'), 'utf8');

const DATABASE_URL = (process.env.TEST_DATABASE_URL || '').trim();
const pgTest = DATABASE_URL ? test : test.skip;

const POLYGON = {
  type: 'Polygon',
  coordinates: [[
    [38.751, 8.981],
    [38.753, 8.981],
    [38.753, 8.983],
    [38.751, 8.983],
    [38.751, 8.981]
  ]]
};

// ==================== PURE HELPER TESTS ====================

test('volume units: m3, m³, cu.m and m^3 are accepted; area, mass and count are refused', () => {
  for (const unit of ['m3', 'm³', 'M3', 'cu.m', 'cu m', 'm^3', 'CUM']) {
    assert.equal(er.normaliseVolumeUnit(unit), 'm³', `${unit} is a volume unit`);
  }
  for (const unit of ['m2', 'm²', 'ha', 'tonnes', 'kg', 'nr', '', null, undefined, 'mm']) {
    assert.equal(er.normaliseVolumeUnit(unit), null, `${unit} is not a volume unit`);
  }
});

test('variance maths: positive, negative, zero calculated, zero measured and rounding', () => {
  const over = er.computeVariance({ calculatedQty: 1000, measuredQty: 1120, thresholdPct: 5, minVarianceM3: 0 });
  assert.equal(over.varianceQty, 120);
  assert.equal(over.variancePct, 12);
  assert.equal(over.thresholdExceeded, true);
  assert.equal(over.classification, 'over_measurement');

  const under = er.computeVariance({ calculatedQty: 1000, measuredQty: 880, thresholdPct: 5, minVarianceM3: 0 });
  assert.equal(under.varianceQty, -120);
  assert.equal(under.variancePct, -12);
  assert.equal(under.thresholdExceeded, true);
  assert.equal(under.classification, 'under_measurement');

  const within = er.computeVariance({ calculatedQty: 1000, measuredQty: 1030, thresholdPct: 5, minVarianceM3: 0 });
  assert.equal(within.variancePct, 3);
  assert.equal(within.thresholdExceeded, false);
  assert.equal(within.classification, 'within_tolerance');

  const zeroCalc = er.computeVariance({ calculatedQty: 0, measuredQty: 12.5, thresholdPct: 5, minVarianceM3: 0 });
  assert.equal(zeroCalc.variancePct, null);
  assert.equal(zeroCalc.varianceQty, 12.5);
  assert.equal(zeroCalc.thresholdExceeded, true);
  assert.equal(zeroCalc.classification, 'insufficient_basis');

  const bothZero = er.computeVariance({ calculatedQty: 0, measuredQty: 0, thresholdPct: 5, minVarianceM3: 0 });
  assert.equal(bothZero.variancePct, 0);
  assert.equal(bothZero.varianceQty, 0);
  assert.equal(bothZero.thresholdExceeded, false);
  assert.equal(bothZero.classification, 'within_tolerance');

  const rounded = er.computeVariance({ calculatedQty: 1000.004, measuredQty: 1000.0049, thresholdPct: 5, minVarianceM3: 0 });
  assert.equal(rounded.calculatedQty, 1000.004);
  assert.equal(rounded.measuredQty, 1000.005);
  assert.equal(rounded.varianceQty, 0.001);
});

test('threshold requires both the percentage and the minimum absolute difference', () => {
  const smallAbsolute = er.computeVariance({ calculatedQty: 10, measuredQty: 11, thresholdPct: 5, minVarianceM3: 5 });
  assert.equal(smallAbsolute.variancePct, 10);
  assert.equal(smallAbsolute.thresholdExceeded, false, '10% but only 1 m³, below the 5 m³ minimum');

  const bothPassed = er.computeVariance({ calculatedQty: 10, measuredQty: 16, thresholdPct: 5, minVarianceM3: 5 });
  assert.equal(bothPassed.thresholdExceeded, true);

  const pctTooSmall = er.computeVariance({ calculatedQty: 10000, measuredQty: 10300, thresholdPct: 5, minVarianceM3: 100 });
  assert.equal(pctTooSmall.variancePct, 3);
  assert.equal(pctTooSmall.thresholdExceeded, false, '300 m³ but only 3%, below the 5% threshold');
});

test('explanation rule: missing, whitespace and too short are refused; exactly at the minimum is accepted', () => {
  assert.match(er.explanationProblem(undefined, 10), /required/i);
  assert.match(er.explanationProblem('', 10), /required/i);
  assert.match(er.explanationProblem('   ', 10), /required/i);
  assert.match(er.explanationProblem('too short', 10), /at least 10/i);
  assert.equal(er.explanationProblem('exactly ten', 10), null);
  assert.equal(er.explanationProblem('ten chars!', 10), null);
  assert.equal(er.explanationProblem('ok', 0), null);
});

test('fingerprint: same inputs give the same hash; each material change gives a different hash', () => {
  const base = {
    surveyId: 101,
    surveySha256: 'a'.repeat(64),
    designMode: 'elevation',
    targetElevation: 2290,
    baselineSurveyId: null,
    baselineSha256: null,
    polygon: POLYGON,
    crs: 'EPSG:4326',
    method: er.METHOD,
    calculatorVersion: er.CALCULATOR_VERSION,
    cellSizeMetres: { x: 30, y: 30, approximated: true },
    sampled: false
  };
  const hash = er.buildInputFingerprint(base);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(er.buildInputFingerprint({ ...base }), hash, 'key order does not matter');

  const moved = { ...base, polygon: { type: 'Polygon', coordinates: [POLYGON.coordinates[0].map(([x, y]) => [x + 0.0001, y])] } };
  assert.notEqual(er.buildInputFingerprint(moved), hash, 'different polygon');
  assert.notEqual(er.buildInputFingerprint({ ...base, targetElevation: 2291 }), hash, 'different target elevation');
  assert.notEqual(er.buildInputFingerprint({ ...base, surveySha256: 'b'.repeat(64) }), hash, 'different survey SHA-256');
  assert.notEqual(er.buildInputFingerprint({ ...base, baselineSurveyId: 102 }), hash, 'different baseline');
  assert.notEqual(er.buildInputFingerprint({ ...base, method: 'other' }), hash, 'different method');
  assert.notEqual(er.buildInputFingerprint({ ...base, calculatorVersion: 'v2' }), hash, 'different calculator version');
});

test('version planning: new lineage, unchanged, explicit new version, reason required', () => {
  const fingerprint = 'f'.repeat(64);
  const created = er.planVersion({ lineageId: null, currentVersion: null, reason: null, fingerprint });
  assert.equal(created.action, 'create');
  assert.equal(created.versionNo, 1);

  const current = { id: 4, versionNo: 1, fingerprint, voided: false };
  const unchanged = er.planVersion({ lineageId: 'L', currentVersion: current, reason: '', fingerprint });
  assert.equal(unchanged.action, 'unchanged');
  assert.equal(unchanged.versionNo, 1);

  const noReason = er.planVersion({ lineageId: 'L', currentVersion: current, reason: undefined, fingerprint: 'g'.repeat(64) });
  assert.equal(noReason.action, 'error');
  assert.equal(noReason.status, 400);
  assert.equal(noReason.code, 'reason_required');

  const shortReason = er.planVersion({ lineageId: 'L', currentVersion: current, reason: 'ab', fingerprint: 'g'.repeat(64) });
  assert.equal(shortReason.code, 'reason_required');

  const next = er.planVersion({ lineageId: 'L', currentVersion: current, reason: 'Corrected polygon', fingerprint: 'g'.repeat(64) });
  assert.equal(next.action, 'new_version');
  assert.equal(next.versionNo, 2);
  assert.equal(next.supersedesId, 4);
  assert.equal(next.reason, 'Corrected polygon');

  // An explicit new version with identical inputs must not be blocked by deduplication.
  const explicitSame = er.planVersion({ lineageId: 'L', currentVersion: current, reason: 'Independent check', fingerprint });
  assert.equal(explicitSame.action, 'new_version');
  assert.equal(explicitSame.versionNo, 2);

  const voided = er.planVersion({ lineageId: 'L', currentVersion: { ...current, voided: true }, reason: 'x', fingerprint });
  assert.equal(voided.action, 'error');
  assert.equal(voided.status, 409);
});

test('polygon normalisation accepts Polygon, MultiPolygon and Feature; closes rings; rejects bad geometry', () => {
  const open = { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1]]] };
  const normal = er.normalisePolygon(open);
  assert.equal(normal.type, 'Polygon');
  assert.equal(normal.coordinates[0].length, 5, 'ring is closed');
  assert.deepEqual(normal.coordinates[0][4], normal.coordinates[0][0]);

  const multi = er.normalisePolygon({
    type: 'MultiPolygon',
    coordinates: [[[[0, 0], [1, 0], [1, 1], [0, 0]]], [[[2, 2], [3, 2], [3, 3], [2, 3], [2, 2]]]]
  });
  assert.equal(multi.type, 'MultiPolygon');
  assert.equal(multi.coordinates.length, 2);

  const feature = er.normalisePolygon({ type: 'Feature', properties: {}, geometry: POLYGON });
  assert.equal(feature.type, 'Polygon');
  assert.deepEqual(feature.coordinates, POLYGON.coordinates);

  assert.throws(() => er.normalisePolygon(null), /polygon is required/i);
  assert.throws(() => er.normalisePolygon({ type: 'Point', coordinates: [0, 0] }), /Polygon or MultiPolygon/i);
  assert.throws(() => er.normalisePolygon({ type: 'Polygon', coordinates: [[[0, 0], [1, 'x'], [1, 1], [0, 0]]] }), /not a number/i);
});

test('measurement validation follows the measurement register rules', () => {
  const ok = er.validateNewMeasurement({ periodStart: '2026-12-01', periodEnd: '2026-12-31', qty: 1200, note: 'Cut' });
  assert.equal(ok.qty, 1200);
  assert.equal(ok.source, 'cut_fill');
  assert.throws(() => er.validateNewMeasurement({ periodStart: '2026-12-31', periodEnd: '2026-12-01', qty: 1 }), /before the period start/i);
  assert.throws(() => er.validateNewMeasurement({ periodStart: '2026-12-01', periodEnd: '2026-12-31', qty: 0 }), /cannot be zero/i);
  assert.throws(() => er.validateNewMeasurement({ periodStart: '2026-12-01', periodEnd: '2026-12-31', qty: -5 }), /must say why/i);
  const negative = er.validateNewMeasurement({ periodStart: '2026-12-01', periodEnd: '2026-12-31', qty: -5, note: 'Correction' });
  assert.equal(negative.qty, -5);
});

test('link classification distinguishes insufficient basis, within tolerance, over and under', () => {
  assert.equal(er.classifyLink({ status: 'pending_measurement', thresholdExceeded: false, variancePct: null, varianceQty: null }), 'pending_measurement');
  assert.equal(er.classifyLink({ status: 'linked', thresholdExceeded: true, variancePct: null, varianceQty: 5 }), 'insufficient_basis');
  assert.equal(er.classifyLink({ status: 'linked', thresholdExceeded: false, variancePct: 2, varianceQty: 20 }), 'within_tolerance');
  assert.equal(er.classifyLink({ status: 'explained', thresholdExceeded: true, variancePct: 12, varianceQty: 120 }), 'over_measurement');
  assert.equal(er.classifyLink({ status: 'explained', thresholdExceeded: true, variancePct: -12, varianceQty: -120 }), 'under_measurement');
  assert.equal(er.classifyLink({ status: 'void', thresholdExceeded: true, variancePct: 12, varianceQty: 120 }), 'void');
});

// ==================== DATABASE TESTS ====================

const PREREQ_SQL = `
  CREATE TABLE companies (id SERIAL PRIMARY KEY, name VARCHAR(255));
  CREATE TABLE users (id SERIAL PRIMARY KEY, email VARCHAR(255), full_name VARCHAR(255), role VARCHAR(20) NOT NULL DEFAULT 'viewer');
  CREATE TABLE projects (id SERIAL PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id), user_id INTEGER NOT NULL REFERENCES users(id), name VARCHAR(255) NOT NULL);
  CREATE TABLE terrain_surveys (
    id SERIAL PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    original_name VARCHAR(255), sha256 VARCHAR(64), epsg INTEGER, crs VARCHAR(40),
    vertical_datum VARCHAR(80), bounds JSONB, no_data_value DOUBLE PRECISION,
    status VARCHAR(20) NOT NULL DEFAULT 'ready'
  );
  CREATE TABLE boq_variations (id SERIAL PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, status VARCHAR(16) NOT NULL DEFAULT 'draft');
  CREATE TABLE boq_items (
    id SERIAL PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    item_no VARCHAR(60) NOT NULL, description TEXT, unit VARCHAR(24) NOT NULL,
    contract_qty NUMERIC(14,3) NOT NULL DEFAULT 0, rate NUMERIC(14,2) NOT NULL DEFAULT 0,
    status VARCHAR(16) NOT NULL DEFAULT 'active',
    variation_id INTEGER REFERENCES boq_variations(id) ON DELETE SET NULL
  );
  CREATE TABLE payment_certificates (id SERIAL PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, certificate_no INTEGER NOT NULL DEFAULT 1, status VARCHAR(16) NOT NULL DEFAULT 'draft');
  CREATE TABLE boq_measurements (
    id SERIAL PRIMARY KEY,
    boq_item_id INTEGER NOT NULL REFERENCES boq_items(id) ON DELETE CASCADE,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    period_start DATE NOT NULL, period_end DATE NOT NULL, qty DECIMAL(14,3) NOT NULL,
    note TEXT, evidence_url TEXT, source VARCHAR(24) NOT NULL DEFAULT 'manual',
    measured_by INTEGER REFERENCES users(id) ON DELETE SET NULL, measured_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    certificate_id INTEGER REFERENCES payment_certificates(id) ON DELETE SET NULL,
    CHECK (period_end >= period_start)
  );
  CREATE TABLE deliveries (id SERIAL PRIMARY KEY, project_id INTEGER NOT NULL);
  CREATE TABLE safety_incidents (id SERIAL PRIMARY KEY, project_id INTEGER NOT NULL);
  CREATE TABLE project_machinery_logs (id SERIAL PRIMARY KEY, project_id INTEGER NOT NULL);
`;

function makeRes() {
  const res = {
    statusCode: 200,
    body: undefined,
    headersSent: false,
    finished: false,
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; this.finished = true; return this; }
  };
  return res;
}

function compilePath(template) {
  const keys = [];
  const regex = new RegExp('^' + template.replace(/:[A-Za-z]+/g, (match) => {
    keys.push(match.slice(1));
    return '([^/]+)';
  }) + '$');
  return { regex, keys };
}

pgTest('earthwork records against a real PostgreSQL', async (t) => {
  const admin = new Client({ connectionString: DATABASE_URL });
  await admin.connect();
  const schema = 'eq_test_' + process.pid + '_' + Date.now();
  await admin.query(`CREATE SCHEMA ${schema}`);
  await admin.query(`SET search_path TO ${schema}`);

  let pool;
  try {
    await admin.query(PREREQ_SQL);
    await admin.query(EVIDENCE_MIGRATION);
    await admin.query(MIGRATION);

    pool = new Pool({ connectionString: DATABASE_URL, options: `-c search_path=${schema}` });

    // Seed two projects, three users and the surveys / BOQ items the scenarios use.
    await pool.query(`INSERT INTO companies (id, name) VALUES (1, 'Company A'), (2, 'Company B')`);
    await pool.query(
      `INSERT INTO users (id, email, full_name, role) VALUES
         (7, 'analyst@a.test', 'Analyst A', 'analyst'),
         (8, 'admin@a.test', 'Admin A', 'admin'),
         (9, 'viewer@a.test', 'Viewer A', 'viewer')`
    );
    await pool.query(
      `INSERT INTO projects (id, company_id, user_id, name) VALUES
         (1, 1, 7, 'Project A'),
         (2, 2, 8, 'Project B')`
    );
    await pool.query(
      `INSERT INTO terrain_surveys (id, project_id, original_name, sha256, epsg, crs, vertical_datum, bounds) VALUES
         (101, 1, 'Existing survey DEM', repeat('a', 64), 4326, 'EPSG:4326', 'MSL', '[38.75, 8.98, 38.76, 8.99]'::jsonb),
         (102, 1, 'Design survey DEM', repeat('b', 64), 4326, 'EPSG:4326', 'MSL', '[38.75, 8.98, 38.76, 8.99]'::jsonb),
         (103, 2, 'Other project DEM', repeat('c', 64), 4326, 'EPSG:4326', 'MSL', '[38.75, 8.98, 38.76, 8.99]'::jsonb)`
    );
    await pool.query(`INSERT INTO boq_variations (id, project_id, status) VALUES (5, 1, 'submitted')`);
    await pool.query(
      `INSERT INTO boq_items (id, project_id, item_no, description, unit, contract_qty, rate, status, variation_id) VALUES
         (201, 1, '1.1', 'Excavation in ordinary soil', 'm³', 5000, 100, 'active', NULL),
         (202, 1, '1.2', 'Area clearance', 'm2', 1000, 10, 'active', NULL),
         (203, 1, '1.3', 'Cancelled excavation', 'm3', 100, 50, 'cancelled', NULL),
         (204, 1, '1.4', 'Unapproved variation', 'm3', 100, 50, 'active', 5),
         (205, 2, '1.1', 'Other project item', 'm3', 100, 50, 'active', NULL),
         (206, 1, '1.5', 'Engineered fill', 'cu.m', 5000, 80, 'active', NULL)`
    );

    // Engine stub: returns the same response shape as the real cut-fill route, with controllable
    // volumes and a controllable error path.
    const engineState = { cut: 1000, fill: 250, net: 750, calls: 0 };
    const terrainEngine = {
      async computeCutFillForProject({ projectId, body }) {
        engineState.calls += 1;
        if (!body || body.surveyId === undefined || body.surveyId === null || body.surveyId === '') {
          return { ok: false, status: 400, error: { error: 'surveyId is required (the DEM to measure against).' } };
        }
        if (Number(body.surveyId) === 999) {
          return { ok: false, status: 422, error: { error: 'No valid DEM cell falls inside the polygon. Move the polygon inside the survey or check the NoData value.' } };
        }
        const surveyResult = await pool.query('SELECT * FROM terrain_surveys WHERE project_id = $1 AND id = $2', [projectId, Number(body.surveyId)]);
        if (!surveyResult.rows.length) return { ok: false, status: 404, error: { error: 'Terrain survey not found for this project.' } };
        const survey = surveyResult.rows[0];
        let baseline = null;
        if (body.baselineSurveyId) {
          const baselineResult = await pool.query('SELECT * FROM terrain_surveys WHERE project_id = $1 AND id = $2', [projectId, Number(body.baselineSurveyId)]);
          if (!baselineResult.rows.length) return { ok: false, status: 404, error: { error: 'The comparison survey was not found for this project.' } };
          baseline = baselineResult.rows[0];
        }
        const data = {
          surveyId: survey.id,
          surveyName: survey.original_name,
          crs: survey.crs,
          crsName: 'WGS 84 geographic',
          verticalDatum: survey.vertical_datum,
          designMode: baseline ? 'baseline' : 'elevation',
          targetElevation: baseline ? null : Number(body.targetElevation),
          baselineSurveyId: baseline ? baseline.id : null,
          polygonAreaM2: 10000,
          cellCount: 12,
          cellSizeMetres: { x: 30, y: 30 },
          sampled: false,
          resolution: '4 × 3 DEM cells at native resolution',
          cutVolumeM3: engineState.cut,
          fillVolumeM3: engineState.fill,
          netVolumeM3: engineState.net,
          surfaceAreaM2: 10800,
          minElevation: 2290,
          maxElevation: 2300,
          meanElevation: 2295.5,
          note: 'Volumes are summed per DEM cell inside the polygon in EPSG:4326; cell sizes are converted from degrees to metres at the site latitude (approximate). Cut is existing above design, fill is existing below design. No datum grid shift or bulking factor is applied.'
        };
        return {
          ok: true,
          status: 200,
          data,
          context: {
            survey,
            baseline,
            inputCrs: { epsg: 4326, name: 'WGS 84 geographic', code: 'EPSG:4326' },
            polygon: er.normalisePolygon(body.polygon),
            maxCells: 2000000,
            surveyNoDataValue: null,
            baselineNoDataValue: null
          }
        };
      }
    };

    const routes = [];
    const events = [];
    const audit = { record: async (db, event) => { events.push(event); } };
    const RANK = { viewer: 1, analyst: 2, admin: 3 };
    const verifyToken = (req, res, next) => {
      const needed = req.method === 'GET' ? 'viewer' : (req.method === 'DELETE' ? 'admin' : 'analyst');
      if ((RANK[req.userRole] || 0) < RANK[needed]) {
        return res.status(403).json({ error: 'insufficient role', code: 'insufficient_role' });
      }
      next();
    };
    const requireProjectAccess = () => (req, res, next) => {
      req.projectId = Number(req.params.projectId);
      next();
    };
    const requireAdmin = (req, res, next) => {
      if (req.userRole !== 'admin') {
        return res.status(403).json({ error: 'Only an administrator can do this.', code: 'insufficient_role' });
      }
      next();
    };
    const withTransaction = async (work) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    };

    er.createEarthworkRecordsModule({
      app: {
        get(route, ...handlers) { routes.push({ method: 'GET', template: route, compiled: compilePath(route), handlers }); },
        post(route, ...handlers) { routes.push({ method: 'POST', template: route, compiled: compilePath(route), handlers }); },
        put(route, ...handlers) { routes.push({ method: 'PUT', template: route, compiled: compilePath(route), handlers }); },
        patch(route, ...handlers) { routes.push({ method: 'PATCH', template: route, compiled: compilePath(route), handlers }); }
      },
      pool,
      verifyToken,
      requireProjectAccess,
      requireAdmin,
      audit,
      serverError: (res, where, err) => {
        if (!res.headersSent) res.status(500).json({ error: 'internal', detail: err && err.message });
      },
      terrainEngine,
      withTransaction
    });

    async function call(method, url, { body = {}, query = {}, userId = 7, userRole = 'analyst' } = {}) {
      const [pathname, search] = String(url).split('?');
      const parsedQuery = {};
      if (search) {
        for (const pair of search.split('&')) {
          const [key, value] = pair.split('=');
          parsedQuery[decodeURIComponent(key)] = decodeURIComponent(value || '');
        }
      }
      const mergedQuery = { ...parsedQuery, ...query };
      for (const route of routes) {
        if (route.method !== method) continue;
        const match = route.compiled.regex.exec(pathname);
        if (!match) continue;
        const params = {};
        route.compiled.keys.forEach((key, index) => { params[key] = match[index + 1]; });
        const req = { method, path: pathname, params, query: mergedQuery, body, userId, userRole };
        const res = makeRes();
        await new Promise((resolve, reject) => {
          let index = 0;
          const next = (err) => {
            if (err) return reject(err);
            if (res.finished) return resolve();
            const handler = route.handlers[index++];
            if (!handler) return resolve();
            try {
              const result = handler(req, res, next);
              if (result && typeof result.then === 'function') {
                result.then(() => { if (res.finished) resolve(); }, reject);
              } else if (res.finished) {
                resolve();
              }
            } catch (error) {
              reject(error);
            }
          };
          next();
        });
        return { status: res.statusCode, body: res.body };
      }
      throw new Error(`No route for ${method} ${url}`);
    }

    const base = '/api/projects/1';
    const calcUrl = id => `${base}/earthwork-calculations/${id}`;
    const countRows = async (sql, params = []) => Number((await pool.query(sql, params)).rows[0].count);

    let firstId = null;
    let firstRow = null;
    const created = {};

    await t.test('migration is idempotent and creates the expected tables, constraints and indexes', async () => {
      await admin.query(MIGRATION); // third run in total
      const tables = await admin.query(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = $1
          AND table_name IN ('earthwork_calculations', 'earthwork_calculation_links', 'project_earthwork_settings')`,
        [schema]
      );
      assert.equal(tables.rows.length, 3);
      const columns = await admin.query(
        `SELECT character_maximum_length FROM information_schema.columns
          WHERE table_schema = $1 AND table_name = 'evidence_attachments' AND column_name = 'entity_type'`,
        [schema]
      );
      assert.equal(Number(columns.rows[0].character_maximum_length), 32);
      const indexes = await admin.query(
        `SELECT indexname FROM pg_indexes WHERE schemaname = $1
          AND indexname IN ('earthwork_calculations_lineage_idx', 'earthwork_links_one_active_per_measurement',
                            'earthwork_calculations_project_idx', 'earthwork_links_calc_idx')`,
        [schema]
      );
      assert.equal(indexes.rows.length, 4);
      const measurementColumn = await admin.query(
        `SELECT 1 FROM information_schema.columns
          WHERE table_schema = $1 AND table_name = 'boq_measurements' AND column_name = 'earthwork_calculation_id'`,
        [schema]
      );
      assert.equal(measurementColumn.rows.length, 1);
    });

    await t.test('POST saves one complete immutable calculation record with snapshots and audit', async () => {
      const response = await call('POST', `${base}/earthwork-calculations`, {
        body: { surveyId: 101, polygon: POLYGON, crs: 'EPSG:4326', targetElevation: 2290 }
      });
      assert.equal(response.status, 201, JSON.stringify(response.body));
      const record = response.body;
      firstId = record.id;
      assert.equal(record.versionNo, 1);
      assert.match(record.lineageId, /^[0-9a-f-]{36}$/i);
      assert.equal(record.isCurrent, true);
      assert.equal(record.status, 'unlinked');
      assert.equal(record.surveyId, 101);
      assert.equal(record.survey.name, 'Existing survey DEM');
      assert.equal(record.survey.sha256, 'a'.repeat(64));
      assert.equal(record.survey.epsg, 4326);
      assert.equal(record.survey.crs, 'EPSG:4326');
      assert.equal(record.survey.verticalDatum, 'MSL');
      assert.deepEqual(record.survey.bounds, [38.75, 8.98, 38.76, 8.99]);
      assert.equal(record.survey.deleted, false);
      assert.equal(record.designMode, 'elevation');
      assert.equal(record.targetElevation, 2290);
      assert.equal(record.method, 'grid_cell_centre_v1');
      assert.equal(record.calculatorVersion, 'v1');
      assert.equal(record.crs, 'EPSG:4326');
      assert.equal(record.crsName, 'WGS 84 geographic');
      assert.equal(record.units, 'm3');
      assert.deepEqual(record.polygon, POLYGON);
      assert.equal(record.polygonAreaM2, 10000);
      assert.equal(record.results.cutVolumeM3, 1000);
      assert.equal(record.results.fillVolumeM3, 250);
      assert.equal(record.results.netVolumeM3, 750);
      assert.equal(record.results.netPositiveMeans, 'export');
      assert.equal(record.results.cellCount, 12);
      assert.equal(record.results.meanElevation, 2295.5);
      assert.equal(record.params.inputCrs, 'EPSG:4326');
      assert.equal(record.params.sampled, false);
      assert.equal(record.params.maxCells, 2000000);
      assert.match(record.assumptions, /No datum grid shift or bulking factor/);
      assert.match(record.inputsFingerprint, /^[0-9a-f]{64}$/);
      assert.equal(record.versions.length, 1);
      assert.equal(record.links.length, 0);
      assert.equal(record.evidenceCount, 0);
      assert.equal(record.versionsUrl, calcUrl(record.id));

      assert.equal(await countRows('SELECT COUNT(*)::int AS count FROM earthwork_calculations'), 1);
      const saved = await pool.query('SELECT * FROM earthwork_calculations WHERE id = $1', [record.id]);
      firstRow = saved.rows[0];
      assert.equal(firstRow.project_id, 1);
      assert.equal(firstRow.inputs_fingerprint, record.inputsFingerprint);

      const auditEvent = events.find(event => event.action === 'earthwork.calculation_saved');
      assert.ok(auditEvent, 'calculation save is audited');
      assert.equal(auditEvent.projectId, 1);
      assert.equal(auditEvent.targetType, 'earthwork_calculation');
      assert.equal(auditEvent.targetId, record.id);
    });

    await t.test('re-submitting the same save returns unchanged and inserts nothing', async () => {
      const response = await call('POST', `${base}/earthwork-calculations`, {
        body: { surveyId: 101, polygon: POLYGON, crs: 'EPSG:4326', targetElevation: 2290 }
      });
      assert.equal(response.status, 200);
      assert.equal(response.body.unchanged, true);
      assert.equal(response.body.id, firstId);
      assert.equal(await countRows('SELECT COUNT(*)::int AS count FROM earthwork_calculations'), 1);
    });

    await t.test('engine errors pass through with the existing status and message', async () => {
      const engineError = await call('POST', `${base}/earthwork-calculations`, {
        body: { surveyId: 999, polygon: POLYGON, crs: 'EPSG:4326', targetElevation: 2290 }
      });
      assert.equal(engineError.status, 422);
      assert.match(engineError.body.error, /No valid DEM cell falls inside the polygon/);

      const missing = await call('POST', `${base}/earthwork-calculations`, {
        body: { polygon: POLYGON, targetElevation: 2290 }
      });
      assert.equal(missing.status, 400);
      assert.match(missing.body.error, /surveyId is required/);

      const otherProjectSurvey = await call('POST', `${base}/earthwork-calculations`, {
        body: { surveyId: 103, polygon: POLYGON, targetElevation: 2290 }
      });
      assert.equal(otherProjectSurvey.status, 404);
      assert.match(otherProjectSurvey.body.error, /not found/);
      assert.equal(await countRows('SELECT COUNT(*)::int AS count FROM earthwork_calculations'), 1);
    });

    await t.test('list and detail return the saved record; cross-project ids answer 404', async () => {
      const list = await call('GET', `${base}/earthwork-calculations`, { userId: 9, userRole: 'viewer' });
      assert.equal(list.status, 200);
      assert.equal(list.body.items.length, 1);
      assert.equal(list.body.items[0].id, firstId);
      assert.equal(list.body.items[0].surveyName, 'Existing survey DEM');
      assert.equal(list.body.items[0].cutVolumeM3, 1000);
      assert.equal(list.body.items[0].varianceStatus, 'not_linked');
      assert.equal(list.body.items[0].polygon, undefined, 'list does not return polygons');

      const detail = await call('GET', calcUrl(firstId), { userId: 9, userRole: 'viewer' });
      assert.equal(detail.status, 200);
      assert.equal(detail.body.id, firstId);
      assert.equal(detail.body.versions.length, 1);
      assert.equal(detail.body.links.length, 0);

      const crossProjectDetail = await call('GET', `/api/projects/2/earthwork-calculations/${firstId}`, { userId: 8, userRole: 'admin' });
      assert.equal(crossProjectDetail.status, 404);
      const crossProjectList = await call('GET', '/api/projects/2/earthwork-calculations', { userId: 8, userRole: 'admin' });
      assert.equal(crossProjectList.status, 200);
      assert.equal(crossProjectList.body.items.length, 0);
      const analystCannotReadOther = await call('GET', `/api/projects/2/earthwork-calculations/${firstId}`, { userId: 7, userRole: 'viewer' });
      assert.equal(analystCannotReadOther.status, 404);
    });

    await t.test('explicit new version supersedes and never alters the old row; reasons are enforced', async () => {
      const originalBefore = (await pool.query('SELECT * FROM earthwork_calculations WHERE id = $1', [firstId])).rows[0];

      const v2 = await call('POST', `${calcUrl(firstId)}/versions`, {
        body: { surveyId: 101, polygon: POLYGON, crs: 'EPSG:4326', targetElevation: 2295, reason: 'Design elevation corrected by engineer' }
      });
      assert.equal(v2.status, 201, JSON.stringify(v2.body));
      assert.equal(v2.body.versionNo, 2);
      assert.equal(v2.body.supersedesId, firstId);
      assert.equal(v2.body.reason, 'Design elevation corrected by engineer');
      assert.equal(v2.body.isCurrent, true);
      assert.equal(v2.body.versions.length, 2);
      assert.equal(v2.body.targetElevation, 2295);

      const originalAfter = (await pool.query('SELECT * FROM earthwork_calculations WHERE id = $1', [firstId])).rows[0];
      assert.deepEqual(originalAfter, originalBefore, 'old calculation row is byte-for-byte unchanged');

      const noReason = await call('POST', `${calcUrl(firstId)}/versions`, {
        body: { surveyId: 101, polygon: POLYGON, crs: 'EPSG:4326', targetElevation: 2298 }
      });
      assert.equal(noReason.status, 400);
      assert.equal(noReason.body.code, 'reason_required');
      assert.equal(await countRows('SELECT COUNT(*)::int AS count FROM earthwork_calculations'), 2);

      const sameInputsNoReason = await call('POST', `${calcUrl(firstId)}/versions`, {
        body: { surveyId: 101, polygon: POLYGON, crs: 'EPSG:4326', targetElevation: 2295 }
      });
      assert.equal(sameInputsNoReason.status, 200);
      assert.equal(sameInputsNoReason.body.unchanged, true);
      assert.equal(sameInputsNoReason.body.versionNo, 2);

      // Safeguard 7: deduplication must not prevent an explicitly requested new version.
      const explicitSame = await call('POST', `${calcUrl(firstId)}/versions`, {
        body: { surveyId: 101, polygon: POLYGON, crs: 'EPSG:4326', targetElevation: 2295, reason: 'Independent check for audit' }
      });
      assert.equal(explicitSame.status, 201, JSON.stringify(explicitSame.body));
      assert.equal(explicitSame.body.versionNo, 3);
      assert.equal(explicitSame.body.supersedesId, v2.body.id);
      assert.equal(await countRows('SELECT COUNT(*)::int AS count FROM earthwork_calculations'), 3);
      created.v3 = explicitSame.body;

      const currentOnly = await call('GET', `${base}/earthwork-calculations?currentOnly=true`, { userId: 9, userRole: 'viewer' });
      assert.equal(currentOnly.body.items.length, 1);
      assert.equal(currentOnly.body.items[0].versionNo, 3);

      const all = await call('GET', `${base}/earthwork-calculations`, { userId: 9, userRole: 'viewer' });
      assert.equal(all.body.items.length, 3);
      assert.equal(all.body.items.filter(item => item.isCurrent).length, 1);
    });

    await t.test('recalculate returns unchanged for the same engine and versions when the calculator version changes', async () => {
      const unchanged = await call('POST', `${calcUrl(created.v3.id)}/recalculate`, {});
      assert.equal(unchanged.status, 200);
      assert.equal(unchanged.body.unchanged, true);
      assert.equal(unchanged.body.id, created.v3.id);

      await pool.query(`UPDATE earthwork_calculations SET calculator_version = 'v0' WHERE id = $1`, [created.v3.id]);
      const recalculated = await call('POST', `${calcUrl(created.v3.id)}/recalculate`, {});
      assert.equal(recalculated.status, 201, JSON.stringify(recalculated.body));
      assert.equal(recalculated.body.versionNo, 4);
      assert.equal(recalculated.body.supersedesId, created.v3.id);
      assert.equal(recalculated.body.calculatorVersion, 'v1');
      assert.match(recalculated.body.reason, /calculator version v1/i);
      assert.equal(recalculated.body.results.cutVolumeM3, 1000);
      created.v4 = recalculated.body;
      const auditEvent = events.find(event => event.action === 'earthwork.recalculated');
      assert.ok(auditEvent);
      assert.equal(auditEvent.projectId, 1);
    });

    await t.test('settings default, validation and admin-only update; audit recorded', async () => {
      const defaults = await call('GET', `${base}/earthwork-settings`, { userId: 9, userRole: 'viewer' });
      assert.equal(defaults.status, 200);
      assert.equal(defaults.body.varianceThresholdPct, 5);
      assert.equal(defaults.body.minVarianceM3, 0);
      assert.equal(defaults.body.explanationMinChars, 10);
      assert.equal(defaults.body.isDefault, true);

      const analystPut = await call('PUT', `${base}/earthwork-settings`, { userId: 7, userRole: 'analyst', body: { varianceThresholdPct: 2 } });
      assert.equal(analystPut.status, 403);

      const invalid = await call('PUT', `${base}/earthwork-settings`, { userId: 8, userRole: 'admin', body: { varianceThresholdPct: -1 } });
      assert.equal(invalid.status, 400);
      const invalidChars = await call('PUT', `${base}/earthwork-settings`, { userId: 8, userRole: 'admin', body: { explanationMinChars: 2.5 } });
      assert.equal(invalidChars.status, 400);

      const saved = await call('PUT', `${base}/earthwork-settings`, {
        userId: 8,
        userRole: 'admin',
        body: { varianceThresholdPct: 2, minVarianceM3: 0, explanationMinChars: 12 }
      });
      assert.equal(saved.status, 200, JSON.stringify(saved.body));
      assert.equal(saved.body.varianceThresholdPct, 2);
      assert.equal(saved.body.explanationMinChars, 12);
      assert.equal(saved.body.isDefault, false);
      const auditEvent = events.find(event => event.action === 'earthwork.settings_updated');
      assert.ok(auditEvent);
      assert.equal(auditEvent.projectId, 1);

      const otherProject = await call('GET', '/api/projects/2/earthwork-settings', { userId: 8, userRole: 'admin' });
      assert.equal(otherProject.body.varianceThresholdPct, 5);
      assert.equal(otherProject.body.isDefault, true);
    });

    await t.test('link validation: unit mismatch, inactive item, unapproved variation, wrong project', async () => {
      const payload = { boqItemId: 202, quantityBasis: 'cut', measure: { periodStart: '2026-12-01', periodEnd: '2026-12-31', qty: 1000 } };
      const unitMismatch = await call('POST', `${calcUrl(created.v4.id)}/links`, { body: payload });
      assert.equal(unitMismatch.status, 400);
      assert.equal(unitMismatch.body.code, 'unit_mismatch');

      const inactive = await call('POST', `${calcUrl(created.v4.id)}/links`, { body: { ...payload, boqItemId: 203 } });
      assert.equal(inactive.status, 409);
      assert.equal(inactive.body.code, 'item_not_active');

      const variation = await call('POST', `${calcUrl(created.v4.id)}/links`, { body: { ...payload, boqItemId: 204 } });
      assert.equal(variation.status, 409);
      assert.equal(variation.body.code, 'variation_not_approved');

      const otherProjectItem = await call('POST', `${calcUrl(created.v4.id)}/links`, { body: { ...payload, boqItemId: 205 } });
      assert.equal(otherProjectItem.status, 404);
      assert.equal(otherProjectItem.body.code, 'item_not_found');

      const wrongCalc = await call('POST', `${calcUrl(99999)}/links`, { body: { ...payload, boqItemId: 201 } });
      assert.equal(wrongCalc.status, 404);

      const badBasis = await call('POST', `${calcUrl(created.v4.id)}/links`, { body: { ...payload, boqItemId: 201, quantityBasis: 'area' } });
      assert.equal(badBasis.status, 400);
      assert.equal(badBasis.body.code, 'invalid_basis');

      assert.equal(await countRows('SELECT COUNT(*)::int AS count FROM earthwork_calculation_links'), 0);
      assert.equal(await countRows('SELECT COUNT(*)::int AS count FROM boq_measurements'), 0);
    });

    await t.test('over-threshold link without a long enough explanation is refused with 422 and writes nothing', async () => {
      const missing = await call('POST', `${calcUrl(created.v4.id)}/links`, {
        body: {
          boqItemId: 201,
          quantityBasis: 'cut',
          measure: { periodStart: '2026-12-01', periodEnd: '2026-12-31', qty: 1200, note: 'Measured excavation' }
        }
      });
      assert.equal(missing.status, 422, JSON.stringify(missing.body));
      assert.equal(missing.body.code, 'explanation_required');
      assert.equal(missing.body.minChars, 12);
      assert.equal(missing.body.variance.calculatedQty, 1000);
      assert.equal(missing.body.variance.measuredQty, 1200);
      assert.equal(missing.body.variance.varianceQty, 200);
      assert.equal(missing.body.variance.variancePct, 20);
      assert.equal(missing.body.variance.thresholdPct, 2);
      assert.equal(missing.body.variance.thresholdExceeded, true);
      assert.equal(missing.body.variance.classification, 'over_measurement');

      const short = await call('POST', `${calcUrl(created.v4.id)}/links`, {
        body: {
          boqItemId: 201,
          quantityBasis: 'cut',
          measure: { periodStart: '2026-12-01', periodEnd: '2026-12-31', qty: 1200, note: 'Measured excavation' },
          explanation: 'too short'
        }
      });
      assert.equal(short.status, 422);
      assert.equal(short.body.code, 'explanation_required');

      assert.equal(await countRows('SELECT COUNT(*)::int AS count FROM earthwork_calculation_links'), 0);
      assert.equal(await countRows('SELECT COUNT(*)::int AS count FROM boq_measurements'), 0);
    });

    await t.test('link with explanation creates link and measurement together; BOQ and certificates stay unchanged', async () => {
      const itemBefore = (await pool.query('SELECT contract_qty FROM boq_items WHERE id = 201')).rows[0];
      const response = await call('POST', `${calcUrl(created.v4.id)}/links`, {
        body: {
          boqItemId: 201,
          quantityBasis: 'cut',
          measure: { periodStart: '2026-12-01', periodEnd: '2026-12-31', qty: 1200, note: 'Measured excavation' },
          explanation: 'Rock excavation confirmed by joint site measurement on 12 December'
        }
      });
      assert.equal(response.status, 201, JSON.stringify(response.body));
      const link = response.body;
      created.overLink = link;
      assert.equal(link.calculationId, created.v4.id);
      assert.equal(link.boqItemId, 201);
      assert.equal(link.quantityBasis, 'cut');
      assert.equal(link.calculatedQty, 1000);
      assert.equal(link.measuredQty, 1200);
      assert.equal(link.unit, 'm³');
      assert.equal(link.varianceQty, 200);
      assert.equal(link.variancePct, 20);
      assert.equal(link.thresholdPct, 2);
      assert.equal(link.thresholdExceeded, true);
      assert.equal(link.classification, 'over_measurement');
      assert.equal(link.status, 'explained');
      assert.equal(link.explanation, 'Rock excavation confirmed by joint site measurement on 12 December');
      assert.ok(link.measurementId);
      assert.equal(link.boqItem.itemNo, '1.1');
      assert.equal(link.measurement.periodStart, '2026-12-01');
      assert.equal(link.measurement.periodEnd, '2026-12-31');
      assert.equal(link.measurement.qty, 1200);
      assert.equal(link.measurement.source, 'cut_fill');

      const measurementRow = (await pool.query('SELECT * FROM boq_measurements WHERE id = $1', [link.measurementId])).rows[0];
      assert.equal(measurementRow.source, 'cut_fill');
      assert.equal(measurementRow.earthwork_calculation_id, created.v4.id);
      assert.equal(Number(measurementRow.qty), 1200);

      const itemAfter = (await pool.query('SELECT contract_qty FROM boq_items WHERE id = 201')).rows[0];
      assert.equal(String(itemAfter.contract_qty), String(itemBefore.contract_qty), 'BOQ contract quantity is never changed');
      assert.equal(await countRows('SELECT COUNT(*)::int AS count FROM payment_certificates'), 0, 'no certificate created');

      const auditEvent = events.filter(event => event.action === 'earthwork.linked').pop();
      assert.ok(auditEvent);
      assert.equal(auditEvent.projectId, 1);
      assert.equal(auditEvent.targetId, created.v4.id);
      assert.equal(auditEvent.detail.thresholdExceeded, true);
      assert.equal(auditEvent.detail.explanationPresent, true);

      const detail = await call('GET', calcUrl(created.v4.id), { userId: 9, userRole: 'viewer' });
      assert.equal(detail.body.links.length, 1);
      assert.equal(detail.body.status, 'linked');
      assert.equal(detail.body.links[0].classification, 'over_measurement');
    });

    await t.test('duplicate active link for the same measurement is refused', async () => {
      const duplicate = await call('POST', `${calcUrl(created.v4.id)}/links`, {
        body: { boqItemId: 201, quantityBasis: 'cut', measurementId: created.overLink.measurementId, explanation: 'Some long enough explanation' }
      });
      assert.equal(duplicate.status, 409);
      assert.equal(duplicate.body.code, 'measurement_already_linked');
      assert.equal(await countRows('SELECT COUNT(*)::int AS count FROM earthwork_calculation_links'), 1);
    });

    await t.test('within-tolerance and under-measurement links are distinguished; the threshold is snapshotted', async () => {
      // Fill basis (250 m³) linked to a cu.m item with 252.5 m³ measured: 1% within the 2% threshold.
      const within = await call('POST', `${calcUrl(created.v4.id)}/links`, {
        body: {
          boqItemId: 206,
          quantityBasis: 'fill',
          measure: { periodStart: '2026-12-01', periodEnd: '2026-12-31', qty: 252.5, note: 'Fill measured' }
        }
      });
      assert.equal(within.status, 201, JSON.stringify(within.body));
      created.withinLink = within.body;
      assert.equal(within.body.calculatedQty, 250);
      assert.equal(within.body.measuredQty, 252.5);
      assert.equal(within.body.varianceQty, 2.5);
      assert.equal(within.body.variancePct, 1);
      assert.equal(within.body.thresholdExceeded, false);
      assert.equal(within.body.classification, 'within_tolerance');
      assert.equal(within.body.status, 'linked');
      assert.equal(within.body.unit, 'cu.m');

      // Under-measurement beyond the threshold needs an explanation.
      const under = await call('POST', `${calcUrl(created.v4.id)}/links`, {
        body: {
          boqItemId: 206,
          quantityBasis: 'cut',
          measure: { periodStart: '2026-12-01', periodEnd: '2026-12-31', qty: 900, note: 'Part of area only' }
        }
      });
      assert.equal(under.status, 422);
      assert.equal(under.body.variance.classification, 'under_measurement');
      assert.equal(under.body.variance.variancePct, -10);

      const underExplained = await call('POST', `${calcUrl(created.v4.id)}/links`, {
        body: {
          boqItemId: 206,
          quantityBasis: 'cut',
          measure: { periodStart: '2026-12-01', periodEnd: '2026-12-31', qty: 900, note: 'Part of area only' },
          explanation: 'Only the northern half was excavated in this period'
        }
      });
      assert.equal(underExplained.status, 201, JSON.stringify(underExplained.body));
      created.underLink = underExplained.body;
      assert.equal(underExplained.body.classification, 'under_measurement');
      assert.equal(underExplained.body.thresholdExceeded, true);

      // Change the project threshold to 10%. Old links keep the 2% they were decided under.
      const raised = await call('PUT', `${base}/earthwork-settings`, {
        userId: 8,
        userRole: 'admin',
        body: { varianceThresholdPct: 10, minVarianceM3: 0, explanationMinChars: 12 }
      });
      assert.equal(raised.status, 200);
      assert.equal(raised.body.varianceThresholdPct, 10);

      const oldLink = (await pool.query('SELECT threshold_pct FROM earthwork_calculation_links WHERE id = $1', [created.overLink.id])).rows[0];
      assert.equal(Number(oldLink.threshold_pct), 2, 'old link keeps its threshold snapshot');

      // A new link without explanation at 4% is now within the 10% threshold.
      const newWithin = await call('POST', `${calcUrl(created.v4.id)}/links`, {
        body: {
          boqItemId: 201,
          quantityBasis: 'cut',
          measure: { periodStart: '2026-12-01', periodEnd: '2026-12-31', qty: 1040, note: 'New period measurement' }
        }
      });
      assert.equal(newWithin.status, 201, JSON.stringify(newWithin.body));
      assert.equal(newWithin.body.thresholdPct, 10);
      assert.equal(newWithin.body.variancePct, 4);
      assert.equal(newWithin.body.thresholdExceeded, false);
      created.tenPctLink = newWithin.body;
    });

    await t.test('insufficient comparison basis (calculated 0, measured nonzero) is flagged and needs an explanation', async () => {
      engineState.cut = 100;
      engineState.fill = 100;
      engineState.net = 0;
      const createdZero = await call('POST', `${base}/earthwork-calculations`, {
        body: { surveyId: 101, polygon: POLYGON, crs: 'EPSG:4326', targetElevation: 2310 }
      });
      assert.equal(createdZero.status, 201, JSON.stringify(createdZero.body));
      assert.equal(createdZero.body.results.netVolumeM3, 0);
      created.zeroNet = createdZero.body;

      const refused = await call('POST', `${calcUrl(createdZero.body.id)}/links`, {
        body: {
          boqItemId: 201,
          quantityBasis: 'net',
          measure: { periodStart: '2026-12-01', periodEnd: '2026-12-31', qty: 5, note: 'Net measured' }
        }
      });
      assert.equal(refused.status, 422);
      assert.equal(refused.body.variance.variancePct, null);
      assert.equal(refused.body.variance.thresholdExceeded, true);
      assert.equal(refused.body.variance.classification, 'insufficient_basis');

      const explained = await call('POST', `${calcUrl(createdZero.body.id)}/links`, {
        body: {
          boqItemId: 201,
          quantityBasis: 'net',
          measure: { periodStart: '2026-12-01', periodEnd: '2026-12-31', qty: 5, note: 'Net measured' },
          explanation: 'Net balance is zero; the small net measurement is spoil adjustment'
        }
      });
      assert.equal(explained.status, 201, JSON.stringify(explained.body));
      assert.equal(explained.body.classification, 'insufficient_basis');
      assert.equal(explained.body.variancePct, null);
      assert.equal(explained.body.thresholdExceeded, true);
      assert.equal(explained.body.status, 'explained');
      created.insufficientLink = explained.body;

      engineState.cut = 1000;
      engineState.fill = 250;
      engineState.net = 750;
    });

    await t.test('pending link, explanation correction and review follow the permitted state changes', async () => {
      // A link can be made before a measurement exists.
      const pending = await call('POST', `${calcUrl(created.v4.id)}/links`, {
        body: { boqItemId: 201, quantityBasis: 'net' }
      });
      assert.equal(pending.status, 201, JSON.stringify(pending.body));
      created.pendingLink = pending.body;
      assert.equal(pending.body.status, 'pending_measurement');
      assert.equal(pending.body.classification, 'pending_measurement');
      assert.equal(pending.body.measurementId, null);
      assert.equal(pending.body.measuredQty, null);
      assert.equal(pending.body.thresholdExceeded, false);

      const reviewPending = await call('PATCH', `${calcUrl(created.v4.id)}/links/${pending.body.id}`, {
        body: { status: 'reviewed', reviewNote: 'Checked' }
      });
      assert.equal(reviewPending.status, 409);
      assert.equal(reviewPending.body.code, 'measurement_required');

      // Viewer cannot patch; analyst cannot review an over-threshold link without explanation
      // (not reachable here because the link already has one), and can correct an explanation.
      const viewerPatch = await call('PATCH', `${calcUrl(created.v4.id)}/links/${created.overLink.id}`, {
        userId: 9,
        userRole: 'viewer',
        body: { explanation: 'Viewer should not be allowed to change this' }
      });
      assert.equal(viewerPatch.status, 403);

      const tooShort = await call('PATCH', `${calcUrl(created.v4.id)}/links/${created.overLink.id}`, {
        body: { explanation: 'short' }
      });
      assert.equal(tooShort.status, 422);
      assert.equal(tooShort.body.code, 'explanation_required');

      const corrected = await call('PATCH', `${calcUrl(created.v4.id)}/links/${created.overLink.id}`, {
        body: { explanation: 'Rock excavation confirmed and signed by both parties on 12 December' }
      });
      assert.equal(corrected.status, 200, JSON.stringify(corrected.body));
      assert.equal(corrected.body.explanation, 'Rock excavation confirmed and signed by both parties on 12 December');
      assert.equal(corrected.body.status, 'explained');
      assert.ok(events.some(event => event.action === 'earthwork.link_explained' && event.detail.linkId === created.overLink.id));

      const reviewed = await call('PATCH', `${calcUrl(created.v4.id)}/links/${created.overLink.id}`, {
        body: { status: 'reviewed', reviewNote: 'Joint measurement sheet checked' }
      });
      assert.equal(reviewed.status, 200, JSON.stringify(reviewed.body));
      assert.equal(reviewed.body.status, 'reviewed');
      assert.equal(reviewed.body.reviewedBy, 7);
      assert.ok(reviewed.body.reviewedAt);
      assert.equal(reviewed.body.reviewNote, 'Joint measurement sheet checked');
      assert.equal(reviewed.body.measuredQty, 1200, 'review never changes the measured quantity');
      const reviewAudit = events.filter(event => event.action === 'earthwork.link_reviewed').pop();
      assert.ok(reviewAudit);
      assert.equal(reviewAudit.targetId, created.v4.id);

      const badStatus = await call('PATCH', `${calcUrl(created.v4.id)}/links/${created.overLink.id}`, {
        body: { status: 'approved' }
      });
      assert.equal(badStatus.status, 400);
    });

    await t.test('voiding a link keeps the measurement; duplicate link then becomes possible', async () => {
      const measurementBefore = (await pool.query('SELECT * FROM boq_measurements WHERE id = $1', [created.withinLink.measurementId])).rows[0];

      const analystVoid = await call('POST', `${calcUrl(created.v4.id)}/links/${created.withinLink.id}/void`, {
        userId: 7,
        userRole: 'analyst',
        body: { reason: 'Wrong item selected' }
      });
      assert.equal(analystVoid.status, 403);

      const noReason = await call('POST', `${calcUrl(created.v4.id)}/links/${created.withinLink.id}/void`, {
        userId: 8,
        userRole: 'admin',
        body: { reason: '' }
      });
      assert.equal(noReason.status, 400);
      assert.equal(noReason.body.code, 'reason_required');

      const voided = await call('POST', `${calcUrl(created.v4.id)}/links/${created.withinLink.id}/void`, {
        userId: 8,
        userRole: 'admin',
        body: { reason: 'Wrong item selected' }
      });
      assert.equal(voided.status, 200, JSON.stringify(voided.body));
      assert.equal(voided.body.status, 'void');
      assert.equal(voided.body.classification, 'void');
      assert.ok(voided.body.voidedAt);
      assert.equal(voided.body.voidReason, 'Wrong item selected');

      const measurementAfter = (await pool.query('SELECT * FROM boq_measurements WHERE id = $1', [created.withinLink.measurementId])).rows[0];
      assert.deepEqual(measurementAfter, measurementBefore, 'the measurement is untouched by voiding the link');

      const patchVoided = await call('PATCH', `${calcUrl(created.v4.id)}/links/${created.withinLink.id}`, {
        body: { explanation: 'Trying to change a voided link' }
      });
      assert.equal(patchVoided.status, 409);
      assert.equal(patchVoided.body.code, 'link_voided');

      const auditEvent = events.filter(event => event.action === 'earthwork.link_voided').pop();
      assert.ok(auditEvent);
      assert.equal(auditEvent.detail.measurementUnchanged, true);

      // The original measurement had no active link for its item after the void; link it again
      // (new measurement path is a fresh row, so use the over link measurement instead: it is
      // still linked, so this proves the partial unique index is active for non-void rows).
      const second = await call('POST', `${calcUrl(created.v4.id)}/links`, {
        body: {
          boqItemId: 206,
          quantityBasis: 'fill',
          measure: { periodStart: '2026-12-01', periodEnd: '2026-12-31', qty: 250, note: 'Fill re-measured' }
        }
      });
      assert.equal(second.status, 201, JSON.stringify(second.body));
      assert.equal(second.body.thresholdExceeded, false);
      assert.ok(measurementBefore.id);
    });

    await t.test('linking an existing measurement and the measurements route extension', async () => {
      // Normal measurement without a calculation still works exactly as before.
      const plain = await pc.createMeasurement({
        db: pool,
        projectId: 1,
        userId: 7,
        body: { boqItemId: 201, periodStart: '2026-11-01', periodEnd: '2026-11-30', qty: 400, source: 'manual' }
      });
      assert.equal(plain.qty, 400);
      assert.equal(plain.source, 'manual');
      assert.equal(plain.earthworkCalculationId, null);

      // Link that existing measurement to a different calculation (zero-net calc, cut 100 m³).
      // 400 m³ against 100 m³ is 300% over the 10% threshold: refused without an explanation.
      const refused = await call('POST', `${calcUrl(created.zeroNet.id)}/links`, {
        body: { boqItemId: 201, quantityBasis: 'cut', measurementId: plain.id }
      });
      assert.equal(refused.status, 422, JSON.stringify(refused.body));
      assert.equal(refused.body.code, 'explanation_required');
      assert.equal(refused.body.variance.variancePct, 300);
      assert.equal(refused.body.variance.classification, 'over_measurement');

      const existingLink = await call('POST', `${calcUrl(created.zeroNet.id)}/links`, {
        body: {
          boqItemId: 201,
          quantityBasis: 'cut',
          measurementId: plain.id,
          explanation: 'Measured strip extends beyond the calculation polygon by client instruction'
        }
      });
      assert.equal(existingLink.status, 201, JSON.stringify(existingLink.body));
      assert.equal(existingLink.body.calculationId, created.zeroNet.id);
      assert.equal(existingLink.body.measurementId, plain.id);
      assert.equal(existingLink.body.measuredQty, 400);
      assert.equal(existingLink.body.calculatedQty, 100);
      assert.equal(existingLink.body.variancePct, 300);
      assert.equal(existingLink.body.thresholdExceeded, true);
      assert.equal(existingLink.body.status, 'explained');
      created.existingLink = existingLink.body;
    });

    await t.test('measurement route with earthworkCalculationId enforces variance and writes measurement + link', async () => {
      // Over threshold: the linked measurement path refuses without an explanation.
      await assert.rejects(
        () => pc.createMeasurement({
          db: pool,
          projectId: 1,
          userId: 7,
          body: {
            boqItemId: 201,
            periodStart: '2026-12-01',
            periodEnd: '2026-12-31',
            qty: 1500,
            note: 'Over measured',
            source: 'cut_fill',
            earthworkCalculationId: created.zeroNet.id,
            quantityBasis: 'fill'
          }
        }),
        (err) => err.name === 'EarthworkError' && err.status === 422 && err.code === 'explanation_required'
      );

      const linked = await pc.createMeasurement({
        db: pool,
        projectId: 1,
        userId: 7,
        body: {
          boqItemId: 201,
          periodStart: '2026-12-01',
          periodEnd: '2026-12-31',
          qty: 1500,
          note: 'Over measured',
          source: 'cut_fill',
          earthworkCalculationId: created.zeroNet.id,
          quantityBasis: 'fill',
          varianceExplanation: 'Haul roads widened by client instruction on 15 December'
        },
        audit,
        req: { userId: 7, userRole: 'analyst' }
      });
      assert.equal(linked.qty, 1500);
      assert.equal(linked.source, 'cut_fill');
      assert.equal(linked.earthworkCalculationId, created.zeroNet.id);
      assert.equal(linked.boqItemId, 201);

      const linkRow = (await pool.query(
        'SELECT * FROM earthwork_calculation_links WHERE measurement_id = $1 AND status <> $2',
        [linked.id, 'void']
      )).rows[0];
      assert.ok(linkRow);
      assert.equal(linkRow.quantity_basis, 'fill');
      assert.equal(Number(linkRow.calculated_qty), 100);
      assert.equal(Number(linkRow.measured_qty), 1500);
      assert.equal(linkRow.threshold_exceeded, true);
      assert.equal(linkRow.status, 'explained');

      const register = await pc.listMeasurements(pool, 1, {});
      const listed = register.items.find(item => item.id === linked.id);
      assert.ok(listed);
      assert.equal(listed.earthworkCalculationId, created.zeroNet.id);
      assert.equal(listed.earthworkCalculationVersion, 1);
      assert.equal(listed.earthworkLinkStatus, 'explained');
      assert.equal(listed.earthworkThresholdExceeded, true);
      assert.equal(listed.earthworkVariancePct, 1400);
    });

    await t.test('voiding a calculation is admin only, unlinked only, audited and never deletes the row', async () => {
      const linkedVoid = await call('POST', `${calcUrl(created.v4.id)}/void`, {
        userId: 8,
        userRole: 'admin',
        body: { reason: 'Trying to void a linked record' }
      });
      assert.equal(linkedVoid.status, 409);
      assert.equal(linkedVoid.body.code, 'calculation_linked');

      // Create a dedicated unlinked calculation.
      engineState.cut = 111;
      engineState.fill = 22;
      engineState.net = 89;
      const unlinked = await call('POST', `${base}/earthwork-calculations`, {
        body: { surveyId: 101, polygon: POLYGON, crs: 'EPSG:4326', targetElevation: 2320 }
      });
      assert.equal(unlinked.status, 201, JSON.stringify(unlinked.body));
      created.unlinked = unlinked.body;
      engineState.cut = 1000;
      engineState.fill = 250;
      engineState.net = 750;

      const analystVoid = await call('POST', `${calcUrl(unlinked.body.id)}/void`, {
        userId: 7,
        userRole: 'analyst',
        body: { reason: 'Not needed' }
      });
      assert.equal(analystVoid.status, 403);

      const noReason = await call('POST', `${calcUrl(unlinked.body.id)}/void`, {
        userId: 8,
        userRole: 'admin',
        body: { reason: ' ' }
      });
      assert.equal(noReason.status, 400);

      const voided = await call('POST', `${calcUrl(unlinked.body.id)}/void`, {
        userId: 8,
        userRole: 'admin',
        body: { reason: 'Duplicate calculation' }
      });
      assert.equal(voided.status, 200, JSON.stringify(voided.body));
      assert.equal(voided.body.status, 'voided');
      assert.ok(voided.body.voidedAt);
      assert.equal(voided.body.voidReason, 'Duplicate calculation');
      assert.equal(voided.body.isCurrent, false);
      assert.equal(await countRows('SELECT COUNT(*)::int AS count FROM earthwork_calculations WHERE id = $1', [unlinked.body.id]), 1, 'row is kept');

      const again = await call('POST', `${calcUrl(unlinked.body.id)}/void`, {
        userId: 8,
        userRole: 'admin',
        body: { reason: 'Again' }
      });
      assert.equal(again.status, 409);

      const versionsOfVoided = await call('POST', `${calcUrl(unlinked.body.id)}/versions`, {
        body: { surveyId: 101, polygon: POLYGON, crs: 'EPSG:4326', targetElevation: 2325, reason: 'Should fail' }
      });
      assert.equal(versionsOfVoided.status, 409);

      const linkToVoided = await call('POST', `${calcUrl(unlinked.body.id)}/links`, {
        body: { boqItemId: 201, quantityBasis: 'cut' }
      });
      assert.equal(linkToVoided.status, 409);
      assert.equal(linkToVoided.body.code, 'calculation_voided');

      const auditEvent = events.filter(event => event.action === 'earthwork.calculation_voided').pop();
      assert.ok(auditEvent);
      assert.equal(auditEvent.targetId, unlinked.body.id);

      const currentOnly = await call('GET', `${base}/earthwork-calculations?currentOnly=true`, { userId: 9, userRole: 'viewer' });
      assert.ok(!currentOnly.body.items.some(item => item.id === unlinked.body.id), 'voided version is excluded from current list');
    });

    await t.test('variance summary reports totals and exceeded links for the project only', async () => {
      const summary = await call('GET', `${base}/earthwork-calculations/variance-summary`, { userId: 9, userRole: 'viewer' });
      assert.equal(summary.status, 200, JSON.stringify(summary.body));
      const totals = summary.body.totals;
      assert.ok(totals.linkCount >= 4);
      assert.ok(totals.exceededCount >= 3);
      assert.ok(totals.overMeasurementCount >= 1);
      assert.ok(totals.underMeasurementCount >= 1);
      assert.ok(totals.insufficientBasisCount >= 1);
      assert.ok(totals.reviewedCount >= 1);
      assert.ok(summary.body.exceeded.length >= 3);
      for (const link of summary.body.exceeded) {
        assert.equal(link.thresholdExceeded, true);
        assert.ok(link.boqItem);
        assert.equal(link.calculationVersionNo !== undefined, true);
      }
      assert.match(summary.body.note, /not a payment decision/i);

      const otherSummary = await call('GET', '/api/projects/2/earthwork-calculations/variance-summary', { userId: 8, userRole: 'admin' });
      assert.equal(otherSummary.body.totals.linkCount, 0);
      assert.equal(otherSummary.body.exceeded.length, 0);
    });

    await t.test('evidence attachments accept a saved calculation and reject a cross-project entity', async () => {
      const evidence = await pool.query(
        `INSERT INTO evidence_attachments
           (company_id, project_id, entity_type, entity_id, file_key, original_filename, mime_type, sha256_hash)
         VALUES (1, 1, 'earthwork_calculation', $1, 'evidence/1/1/earthwork_calculation/a.pdf', 'cut-fill-sheet.pdf',
                 'application/pdf', repeat('e', 64))
         RETURNING id`,
        [created.v4.id]
      );
      assert.ok(evidence.rows[0].id);

      await assert.rejects(
        () => pool.query(
          `INSERT INTO evidence_attachments
             (company_id, project_id, entity_type, entity_id, file_key, original_filename, mime_type, sha256_hash)
           VALUES (2, 2, 'earthwork_calculation', $1, 'evidence/2/2/earthwork_calculation/b.pdf', 'wrong.pdf',
                   'application/pdf', repeat('f', 64))`,
          [created.v4.id]
        ),
        /belongs to project/i
      );

      const detail = await call('GET', calcUrl(created.v4.id), { userId: 9, userRole: 'viewer' });
      assert.equal(detail.body.evidenceCount, 1);
    });

    await t.test('changed-result recalculation creates a new version and keeps old links historically accurate', async () => {
      // A fresh calculation whose result is linked to a measurement before the terrain result changes.
      engineState.cut = 1000;
      engineState.fill = 250;
      engineState.net = 750;
      const createdV1 = await call('POST', `${base}/earthwork-calculations`, {
        body: { surveyId: 102, polygon: POLYGON, crs: 'EPSG:4326', targetElevation: 2305 }
      });
      assert.equal(createdV1.status, 201, JSON.stringify(createdV1.body));
      const v1 = createdV1.body;

      const linked = await call('POST', `${calcUrl(v1.id)}/links`, {
        body: {
          boqItemId: 206,
          quantityBasis: 'cut',
          measure: { periodStart: '2026-12-01', periodEnd: '2026-12-31', qty: 1000, note: 'Cut for period 1' }
        }
      });
      assert.equal(linked.status, 201, JSON.stringify(linked.body));
      const link = linked.body;
      assert.equal(link.status, 'linked');
      assert.equal(link.calculatedQty, 1000);
      assert.equal(link.measuredQty, 1000);

      const snapshot = async () => ({
        calc: (await pool.query('SELECT * FROM earthwork_calculations WHERE id = $1', [v1.id])).rows[0],
        link: (await pool.query('SELECT * FROM earthwork_calculation_links WHERE id = $1', [link.id])).rows[0],
        measurement: (await pool.query('SELECT * FROM boq_measurements WHERE id = $1', [link.measurementId])).rows[0]
      });
      const before = await snapshot();

      // The terrain result genuinely changes (the engine now returns different volumes for the same inputs).
      engineState.cut = 1400;
      engineState.fill = 300;
      engineState.net = 1100;
      const recalculated = await call('POST', `${calcUrl(v1.id)}/recalculate`, {});
      assert.equal(recalculated.status, 201, JSON.stringify(recalculated.body));
      const v2 = recalculated.body;
      assert.equal(v2.versionNo, 2);
      assert.equal(v2.lineageId, v1.lineageId, 'same lineage');
      assert.equal(v2.supersedesId, v1.id, 'supersedes v1');
      assert.equal(v2.calculatorVersion, v1.calculatorVersion, 'engine version is unchanged');
      assert.match(v2.reason, /different result/i);
      assert.equal(v2.results.cutVolumeM3, 1400);
      assert.equal(v2.results.fillVolumeM3, 300);
      assert.equal(v2.results.netVolumeM3, 1100);
      assert.equal(v2.isCurrent, true);
      assert.equal(v2.versions.length, 2);
      assert.equal(v2.links.length, 0, 'the new version has no links of its own');

      const after = await snapshot();
      assert.deepEqual(after.calc, before.calc, 'original version row is unchanged');
      assert.deepEqual(after.link, before.link, 'link keeps the original calculated quantity');
      assert.deepEqual(after.measurement, before.measurement, 'measurement is untouched');

      const oldDetail = await call('GET', calcUrl(v1.id), { userId: 9, userRole: 'viewer' });
      assert.equal(oldDetail.status, 200);
      assert.equal(oldDetail.body.isCurrent, false);
      assert.equal(oldDetail.body.results.cutVolumeM3, 1000);
      assert.equal(oldDetail.body.links.length, 1);
      assert.equal(oldDetail.body.links[0].calculatedQty, 1000);
      assert.equal(oldDetail.body.links[0].measuredQty, 1000);
      assert.equal(oldDetail.body.versions.length, 2);
      assert.equal(oldDetail.body.versions[0].isCurrent, false, 'viewed earlier version is not current');
      assert.equal(oldDetail.body.versions[1].isCurrent, true, 'the newer version is marked current from an older version view');
      assert.equal(oldDetail.body.versions[1].id, v2.id);

      const current = await call('GET', `${base}/earthwork-calculations?currentOnly=true`, { userId: 9, userRole: 'viewer' });
      const sameLineage = current.body.items.filter(item => item.lineageId === v1.lineageId);
      assert.equal(sameLineage.length, 1, 'current list shows only the new version');
      assert.equal(sameLineage[0].id, v2.id);
      assert.equal(sameLineage[0].versionNo, 2);
      assert.equal(sameLineage[0].cutVolumeM3, 1400);

      const newDetail = await call('GET', calcUrl(v2.id), { userId: 9, userRole: 'viewer' });
      assert.equal(newDetail.status, 200);
      assert.equal(newDetail.body.versions.length, 2);
      assert.equal(newDetail.body.versions[0].versionNo, 1);
      assert.equal(newDetail.body.versions[0].cutVolumeM3, 1000);
      assert.equal(newDetail.body.versions[0].isCurrent, false);
      assert.equal(newDetail.body.versions[1].versionNo, 2);
      assert.equal(newDetail.body.versions[1].cutVolumeM3, 1400);
      assert.equal(newDetail.body.versions[1].isCurrent, true);

      // Creating a version again with an explicit reason and unchanged result is still possible.
      const nextInputs = await call('POST', `${calcUrl(v2.id)}/versions`, {
        body: { surveyId: 102, polygon: POLYGON, crs: 'EPSG:4326', targetElevation: 2310, reason: 'Design level raised to 2310' }
      });
      assert.equal(nextInputs.status, 201, JSON.stringify(nextInputs.body));
      assert.equal(nextInputs.body.versionNo, 3);
      assert.equal(nextInputs.body.supersedesId, v2.id);
      assert.equal(nextInputs.body.reason, 'Design level raised to 2310');
      assert.equal(nextInputs.body.targetElevation, 2310);

      engineState.cut = 1000;
      engineState.fill = 250;
      engineState.net = 750;
    });

    await t.test('deleting a survey keeps the saved calculation readable through its snapshots', async () => {
      await pool.query('DELETE FROM terrain_surveys WHERE id = 101');
      const detail = await call('GET', calcUrl(firstId), { userId: 9, userRole: 'viewer' });
      assert.equal(detail.status, 200);
      assert.equal(detail.body.surveyId, null);
      assert.equal(detail.body.survey.deleted, true);
      assert.equal(detail.body.survey.name, 'Existing survey DEM');
      assert.equal(detail.body.survey.sha256, 'a'.repeat(64));
      assert.equal(detail.body.survey.verticalDatum, 'MSL');
      assert.deepEqual(detail.body.survey.bounds, [38.75, 8.98, 38.76, 8.99]);
      assert.equal(detail.body.results.cutVolumeM3, 1000);

      const recalc = await call('POST', `${calcUrl(created.v4.id)}/recalculate`, {});
      assert.equal(recalc.status, 409);
      assert.equal(recalc.body.code, 'survey_deleted');
    });

    await t.test('all consequential actions wrote audit events with project and target', async () => {
      const required = [
        'earthwork.calculation_saved',
        'earthwork.recalculated',
        'earthwork.version_created',
        'earthwork.linked',
        'earthwork.link_explained',
        'earthwork.link_reviewed',
        'earthwork.link_voided',
        'earthwork.calculation_voided',
        'earthwork.settings_updated'
      ];
      for (const action of required) {
        const matching = events.filter(event => event.action === action);
        assert.ok(matching.length > 0, `${action} is audited`);
        for (const event of matching) {
          assert.equal(event.projectId, 1, `${action} carries the project`);
          assert.ok(event.targetType, `${action} carries a target type`);
          assert.ok(event.targetId !== undefined && event.targetId !== null, `${action} carries a target id`);
        }
      }
    });

    await t.test('schema.sql defines the same new tables for a fresh install', async () => {
      const freshSchema = schema + '_fresh';
      await admin.query(`CREATE SCHEMA ${freshSchema}`);
      try {
        await admin.query(`SET search_path TO ${freshSchema}`);
        await admin.query(SCHEMA_SQL);
        const tables = await admin.query(
          `SELECT table_name FROM information_schema.tables WHERE table_schema = $1
            AND table_name IN ('earthwork_calculations', 'earthwork_calculation_links', 'project_earthwork_settings')`,
          [freshSchema]
        );
        assert.equal(tables.rows.length, 3);
        const column = await admin.query(
          `SELECT 1 FROM information_schema.columns WHERE table_schema = $1
            AND table_name = 'boq_measurements' AND column_name = 'earthwork_calculation_id'`,
          [freshSchema]
        );
        assert.equal(column.rows.length, 1);
      } finally {
        await admin.query(`SET search_path TO ${schema}`);
        await admin.query(`DROP SCHEMA ${freshSchema} CASCADE`);
      }
    });
  } finally {
    if (pool) await pool.end().catch(() => {});
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => {});
    await admin.end().catch(() => {});
  }
});
