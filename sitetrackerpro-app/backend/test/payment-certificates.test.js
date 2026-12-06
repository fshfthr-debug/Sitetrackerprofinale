'use strict';
// Payment certificates: the migration and the 504,680 worked example, exercised against a real
// PostgreSQL. The fixture in database/fixtures/ is the single source of the numbers - this test
// reads the rows back and computes certificate 4 with the arithmetic from
// files/payment-certificates-design.md section 5, so the assertion cannot drift from the data.
//
// It needs a database, and the rest of the suite does not, so it is skipped unless one is named:
//
//   TEST_DATABASE_URL=postgres://user:pass@localhost:5432/test node --test test/payment-certificates.test.js
//
// Everything runs inside a transaction that is rolled back, in a throwaway schema, so it is safe
// against a shared development database: no rows and no tables survive.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { Client, Pool } = require('pg');

const pc = require('../payment-certificates');

const DATABASE_URL = (process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || '').trim();
const pgTest = DATABASE_URL ? test : test.skip;

const ROOT = path.join(__dirname, '..', '..');
const MIGRATION = fs.readFileSync(
  path.join(ROOT, 'database', 'migrations', '2026-12-04-payment-certificates.sql'), 'utf8');
// The follow-up migration that drops the over-strict measurement claim index.
const CLAIM_MIGRATION = fs.readFileSync(
  path.join(ROOT, 'database', 'migrations', '2026-12-05-measurement-claim-index.sql'), 'utf8');
const SCHEMA = fs.readFileSync(path.join(ROOT, 'database', 'schema.sql'), 'utf8');
const FIXTURE = fs.readFileSync(
  path.join(ROOT, 'database', 'fixtures', 'payment-certificates-example.sql'), 'utf8');

function sslOption(url) {
  return /[?&]sslmode=(require|verify-ca|verify-full)/i.test(url) ? { rejectUnauthorized: false } : undefined;
}

// A schema of its own, so `CREATE TABLE IF NOT EXISTS` cannot collide with tables that already
// exist in `public`, and so the rollback leaves nothing behind.
async function withScratchSchema(fn) {
  const client = new Client({ connectionString: DATABASE_URL, ssl: sslOption(DATABASE_URL) });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query('CREATE SCHEMA pc_fixture');
    await client.query('SET LOCAL search_path TO pc_fixture');
    // Minimum of the two tables the migration references.
    await client.query(`
      CREATE TABLE users (
        id SERIAL PRIMARY KEY,
        email VARCHAR(255) UNIQUE NOT NULL,
        password VARCHAR(255) NOT NULL,
        full_name VARCHAR(255),
        role VARCHAR(20) NOT NULL DEFAULT 'viewer'
      );
      CREATE TABLE projects (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id),
        name VARCHAR(255) NOT NULL,
        description TEXT
      );
    `);
    return await fn(client);
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    await client.end();
  }
}

async function loadFixture(client) {
  await client.query(MIGRATION);
  await client.query(CLAIM_MIGRATION);
  await client.query(FIXTURE);
}

// A failed statement aborts the surrounding transaction, which would make the next query fail with
// "current transaction is aborted". Each expected refusal runs in its own savepoint.
async function assertRejected(client, sql, pattern, message) {
  await client.query('SAVEPOINT attempt');
  try {
    await assert.rejects(() => client.query(sql), pattern, message);
  } finally {
    await client.query('ROLLBACK TO SAVEPOINT attempt');
  }
}

// The arithmetic of design note section 5, written once. Certificate 4 is a draft: this period's
// quantity is the measurement the fixture leaves unclaimed.
const CERTIFICATE_4_SQL = `
WITH item AS (
  SELECT id, rate, contract_qty FROM boq_items WHERE project_id = 900001 AND item_no = '1.3'
), prev AS (
  SELECT COALESCE(SUM(l.period_qty), 0)      AS qty,
         COALESCE(SUM(l.amount_this_period), 0) AS amount
    FROM payment_certificate_lines l
    JOIN payment_certificates c ON c.id = l.certificate_id
   WHERE l.boq_item_id = (SELECT id FROM item)
     AND c.status IN ('approved', 'paid')
), measured AS (
  SELECT COALESCE(SUM(m.qty), 0) AS qty
    FROM boq_measurements m
   WHERE m.boq_item_id = (SELECT id FROM item)
     AND m.certificate_id IS NULL
), held AS (
  SELECT COALESCE(SUM(retention_amount), 0)   AS retention,
         COALESCE(SUM(advance_recovered), 0)  AS advance,
         COALESCE(SUM(gross_amount), 0)       AS gross
    FROM payment_certificates
   WHERE project_id = 900001 AND status IN ('approved', 'paid')
), line AS (
  SELECT (SELECT rate FROM item)                       AS rate,
         (SELECT qty FROM prev) + (SELECT qty FROM measured) AS cumulative_qty,
         ROUND(((SELECT qty FROM prev) + (SELECT qty FROM measured)) * (SELECT rate FROM item), 2)
           - (SELECT amount FROM prev)                  AS amount_this_period
), totals AS (
  SELECT t.retention_percent, t.retention_cap_amount, t.advance_amount,
         t.advance_recovery_percent, t.vat_percent, t.vat_on_gross, t.withholding_percent,
         l.rate, l.cumulative_qty, l.amount_this_period
    FROM project_contract_terms t, line l
   WHERE t.project_id = 900001
)
SELECT
  rate,
  cumulative_qty,
  amount_this_period                                              AS gross_amount,
  LEAST(ROUND(amount_this_period * retention_percent / 100, 2),
        retention_cap_amount - (SELECT retention FROM held))       AS retention_amount,
  LEAST(ROUND(amount_this_period * advance_recovery_percent / 100, 2),
        advance_amount - (SELECT advance FROM held))               AS advance_recovered,
  ROUND(amount_this_period * vat_percent / 100, 2)                 AS vat_amount,
  ROUND(amount_this_period * withholding_percent / 100, 2)         AS withholding_amount,
  amount_this_period
    + ROUND(amount_this_period * vat_percent / 100, 2)
    - LEAST(ROUND(amount_this_period * retention_percent / 100, 2),
            retention_cap_amount - (SELECT retention FROM held))
    - LEAST(ROUND(amount_this_period * advance_recovery_percent / 100, 2),
            advance_amount - (SELECT advance FROM held))
    - ROUND(amount_this_period * withholding_percent / 100, 2)     AS net_payable,
  (SELECT gross FROM held) + amount_this_period                    AS cumulative_gross
FROM totals;
`;

pgTest('certificate 4 of the worked example comes to 504,680.00', async () => {
  await withScratchSchema(async client => {
    await loadFixture(client);

    // The fixture itself: three approved certificates of 300 + 200 + 120 m2.
    const prior = await client.query(`
      SELECT SUM(period_qty)::float8 AS qty, SUM(amount_this_period)::float8 AS amount
        FROM payment_certificate_lines WHERE boq_item_id = 900001`);
    assert.equal(prior.rows[0].qty, 620);
    assert.equal(prior.rows[0].amount, 1147000);

    const { rows } = await client.query(CERTIFICATE_4_SQL);
    assert.equal(rows.length, 1);
    const cert = rows[0];

    assert.equal(Number(cert.rate), 1850);
    assert.equal(Number(cert.cumulative_qty), 930, '620 certified + 310 measured');
    assert.equal(Number(cert.gross_amount), 573500, '930 x 1,850 - 1,147,000');
    assert.equal(Number(cert.retention_amount), 28675, '5% of the period value, cap not reached');
    assert.equal(Number(cert.advance_recovered), 114700, '20% of gross, 1,010,600 still outstanding');
    assert.equal(Number(cert.vat_amount), 86025, 'VAT on the gross value');
    assert.equal(Number(cert.withholding_amount), 11470, '2% on the gross value');
    assert.equal(Number(cert.net_payable), 504680, 'the number the design note commits to');
    assert.equal(Number(cert.cumulative_gross), 1720500, '1,147,000 already certified + 573,500');
  });
});

pgTest('retention stops at its cap and the advance stops at what is owed', async () => {
  await withScratchSchema(async client => {
    await loadFixture(client);

    // Leave only 10,000 of the retention ceiling and 10,000 of the advance unrecovered
    // (610,000 held of the 620,000 cap; 1,230,000 recovered of the 1,240,000 advance).
    await client.query(`
      UPDATE payment_certificates
         SET retention_amount = CASE WHEN id = 900003 THEN 610000 ELSE 0 END,
             advance_recovered = CASE WHEN id = 900003 THEN 1230000 ELSE 0 END
       WHERE project_id = 900001`);

    const { rows } = await client.query(CERTIFICATE_4_SQL);
    assert.equal(Number(rows[0].retention_amount), 10000, '5% would be 28,675; the cap allows 10,000');
    assert.equal(Number(rows[0].advance_recovered), 10000, '20% would be 114,700; 10,000 is still owed');
    // 573,500 + 86,025 - 10,000 - 10,000 - 11,470
    assert.equal(Number(rows[0].net_payable), 628055);
  });
});

pgTest('the schema refuses the two mistakes that cost money', async () => {
  await withScratchSchema(async client => {
    await loadFixture(client);

    // Two measurements of the same line and period may both be claimed by one certificate: a
    // second visit or an imported quantity is normal. The claim index that used to forbid this
    // made recalculating a draft fail, so it is dropped by
    // database/migrations/2026-12-05-measurement-claim-index.sql.
    const index = await client.query(
      `SELECT 1 FROM pg_indexes WHERE schemaname = 'pc_fixture' AND indexname = 'boq_measurements_claimed_idx'`);
    assert.equal(index.rows.length, 0, 'the over-strict claim index is gone');

    await client.query(`
      INSERT INTO boq_measurements (boq_item_id, project_id, period_start, period_end, qty, certificate_id)
      VALUES (900001, 900001, '2026-11-01', '2026-11-30', 5.000, 900003),
             (900001, 900001, '2026-11-01', '2026-11-30', 2.000, 900003)`);
    const claimed = await client.query(
      'SELECT COUNT(*)::int AS n FROM boq_measurements WHERE certificate_id = 900003');
    assert.equal(claimed.rows[0].n, 2, 'one certificate can own two measurements of the same period');

    // An approved certificate must carry its approval timestamp.
    await assertRejected(
      client,
      `INSERT INTO payment_certificates
         (project_id, certificate_no, period_start, period_end, status, retention_percent,
          advance_recovery_percent, vat_percent, withholding_percent)
       VALUES (900001, 99, '2026-12-01', '2026-12-31', 'approved', 5, 20, 15, 2)`,
      /check constraint/i,
      'approved without an approval timestamp is refused'
    );

    // A line cannot be re-priced into a different project's BOQ twice.
    await assertRejected(
      client,
      `INSERT INTO boq_items (project_id, item_no, description, unit, contract_qty, rate)
       VALUES (900001, '1.3', 'Duplicate item number', 'm2', 10, 100)`,
      /duplicate key/i,
      'an item number is unique within a project'
    );
  });
});

pgTest('the migration is safe to run twice', async () => {
  await withScratchSchema(async client => {
    await client.query(MIGRATION);
    await client.query(MIGRATION);
    await client.query(CLAIM_MIGRATION);
    await client.query(CLAIM_MIGRATION);

    const { rows } = await client.query(`
      SELECT COUNT(*)::int AS n FROM information_schema.tables
       WHERE table_schema = 'pc_fixture'
         AND table_name IN ('project_contract_terms', 'boq_variations', 'boq_items',
                            'payment_certificates', 'payment_certificate_lines',
                            'boq_measurements', 'certificate_payments')`);
    assert.equal(rows[0].n, 7, 'seven tables, created once');
  });
});

// ==================== THE ARITHMETIC, WITHOUT A DATABASE ====================
// These run in the ordinary suite: the numbers are the contract, and a change to them should fail
// on a laptop as loudly as on the build server.

const EXAMPLE_TERMS = {
  retentionPercent: 5,
  retentionCapAmount: 620000,
  advanceAmount: 1240000,
  advanceRecoveryPercent: 20,
  vatPercent: 15,
  vatOnGross: true,
  withholdingPercent: 2
};

test('a line is valued at its rate against what was already certified', () => {
  const line = pc.valueLine({ rate: 1850, previousQty: 620, periodQty: 310, previousAmount: 1147000 });
  assert.equal(line.cumulativeQty, 930);
  assert.equal(line.cumulativeAmount, 1720500);
  assert.equal(line.amountThisPeriod, 573500, '930 x 1,850 - 1,147,000');
});

test('a mid-contract re-pricing values this period at the new rate, not the old one', () => {
  // 620 m2 certified at 1,850; the contract is re-priced to 2,000 before the next measurement.
  const line = pc.valueLine({ rate: 2000, previousQty: 620, periodQty: 310, previousAmount: 1147000 });
  assert.equal(line.cumulativeAmount, 1860000, '930 x 2,000');
  assert.equal(line.amountThisPeriod, 713000, '1,860,000 - 1,147,000 already certified');
});

test('the certificate totals match the 504,680 worked example', () => {
  const totals = pc.computeTotals({
    gross: 573500,
    terms: EXAMPLE_TERMS,
    heldRetention: 57350,
    recoveredAdvance: 229400
  });
  assert.deepEqual(totals, {
    gross: 573500,
    retention: 28675,
    advance: 114700,
    vat: 86025,
    withholding: 11470,
    net: 504680
  });
});

test('retention stops at its ceiling and the advance stops at what is owed', () => {
  const totals = pc.computeTotals({
    gross: 573500,
    terms: EXAMPLE_TERMS,
    heldRetention: 610000,       // 10,000 of the 620,000 cap left
    recoveredAdvance: 1230000    // 10,000 of the advance still owed
  });
  assert.equal(totals.retention, 10000, '5% would be 28,675; the cap allows 10,000');
  assert.equal(totals.advance, 10000, '20% would be 114,700; only 10,000 is owed');
  assert.equal(totals.net, 628055);
});

test('VAT on the net value is available for contracts that insist on it', () => {
  const totals = pc.computeTotals({
    gross: 573500,
    terms: { ...EXAMPLE_TERMS, vatOnGross: false },
    heldRetention: 57350,
    recoveredAdvance: 229400
  });
  assert.equal(totals.vat, 81723.75, '15% of (573,500 - 28,675)');
  assert.equal(totals.net, 500378.75);
});

test('a certificate is gross plus VAT, less retention, advance, withholding and deductions', () => {
  const result = pc.computeCertificate({
    lines: [
      { rate: 1850, previousQty: 620, periodQty: 310, previousAmount: 1147000 },
      { rate: 950, previousQty: 0, periodQty: 100, previousAmount: 0 }
    ],
    terms: EXAMPLE_TERMS,
    heldRetention: 57350,
    recoveredAdvance: 229400,
    otherDeductions: 5000,
    cumulativeGrossBefore: 1147000
  });
  assert.equal(result.gross, 668500, '573,500 + 95,000');
  assert.equal(result.retention, 33425);
  assert.equal(result.advance, 133700);
  assert.equal(result.vat, 100275);
  assert.equal(result.withholding, 13370);
  assert.equal(result.net, 668500 + 100275 - 33425 - 133700 - 13370 - 5000);
  assert.equal(result.cumulativeGross, 1815500);
  assert.equal(result.lines[1].cumulativeQty, 100);
});

test('over-measurement is reported, not refused', () => {
  const warnings = pc.certificateWarnings({
    lines: [{
      itemNo: '1.3', unit: 'm2', contractQty: 1240, cumulativeQty: 1340,
      amountThisPeriod: 185000
    }],
    terms: EXAMPLE_TERMS,
    heldRetention: 0,
    recoveredAdvance: 0
  });
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].code, 'over_contract_qty');
  assert.match(warnings[0].message, /108%/);
});

// ==================== THE MODULE AGAINST THE FIXTURE ====================
// The fixture runs in its own database so the module can use real transactions (BEGIN/COMMIT on a
// pooled client), which a savepoint inside a shared transaction cannot stand in for.

function urlForDatabase(database) {
  return DATABASE_URL.replace(/(postgresql?:\/\/[^/]*\/)[^/?]*/, '$1' + database);
}

pgTest('the module drafts certificate 4 from the fixture at 504,680.00', async () => {
  const database = 'pc_module_check_' + process.pid;
  const admin = new Client({ connectionString: urlForDatabase('postgres'), ssl: sslOption(DATABASE_URL) });
  await admin.connect();
  await admin.query('DROP DATABASE IF EXISTS ' + database);
  await admin.query('CREATE DATABASE ' + database);

  const pool = new Pool({ connectionString: urlForDatabase(database), ssl: sslOption(DATABASE_URL), max: 3 });
  try {
    await pool.query(SCHEMA);
    await pool.query(FIXTURE);

    const created = await pc.createCertificate({
      db: pool,
      projectId: 900001,
      periodStart: '2026-11-01',
      periodEnd: '2026-11-30',
      userId: 900001
    });

    assert.equal(created.certificate.certificateNo, 4, 'three certificates already exist');
    assert.equal(created.certificate.status, 'draft');
    assert.equal(created.certificate.grossAmount, 573500);
    assert.equal(created.certificate.retentionAmount, 28675);
    assert.equal(created.certificate.advanceRecovered, 114700);
    assert.equal(created.certificate.vatAmount, 86025);
    assert.equal(created.certificate.withholdingAmount, 11470);
    assert.equal(created.certificate.netPayable, 504680, 'the number the design note commits to');
    assert.equal(created.certificate.cumulativeGross, 1720500);

    assert.equal(created.lines.length, 1);
    const line = created.lines[0];
    assert.equal(line.itemNo, '1.3');
    assert.equal(line.previousQty, 620);
    assert.equal(line.periodQty, 310);
    assert.equal(line.cumulativeQty, 930);
    assert.equal(line.amountThisPeriod, 573500);
    assert.equal(line.rate, 1850);
    assert.deepEqual(created.reconciliation, { linesSum: 1720500, cumulativeSum: 1720500, ok: true });

    // The measurement now belongs to the certificate: it cannot be certified a second time.
    const claimed = await pool.query('SELECT certificate_id FROM boq_measurements WHERE id = 900001');
    assert.equal(claimed.rows[0].certificate_id, created.certificate.id);

    // Recalculating an untouched draft is idempotent - no doubled quantity, no doubled amount.
    const again = await pc.recalculate({ db: pool, projectId: 900001, certificateId: created.certificate.id });
    assert.equal(again.certificate.netPayable, 504680);
    assert.equal(again.lines.length, 1);
    const lineCount = await pool.query('SELECT COUNT(*)::int AS n FROM payment_certificate_lines WHERE certificate_id = $1', [created.certificate.id]);
    assert.equal(lineCount.rows[0].n, 1);

    // The same period cannot be certified twice.
    await assert.rejects(
      () => pc.createCertificate({ db: pool, projectId: 900001, periodStart: '2026-11-01', periodEnd: '2026-11-30' }),
      /already covers/
    );

    // Once approved, the certificate is history.
    await pool.query(
      "UPDATE payment_certificates SET status = 'approved', approved_at = CURRENT_TIMESTAMP, locked_at = CURRENT_TIMESTAMP WHERE id = $1",
      [created.certificate.id]
    );
    await assert.rejects(
      () => pc.recalculate({ db: pool, projectId: 900001, certificateId: created.certificate.id }),
      /can no longer be recalculated/
    );
  } finally {
    await pool.end();
    await admin.query('DROP DATABASE IF EXISTS ' + database);
    await admin.end();
  }
});

// The route handlers, called directly: authentication is covered elsewhere (an unauthenticated
// request gets 401 from verifyToken), so what is checked here is registration, validation and the
// response shape a browser receives.
function fakeApp() {
  const routes = [];
  const record = method => (routePath, ...handlers) => routes.push({ method, routePath, handler: handlers[handlers.length - 1] });
  return { get: record('GET'), post: record('POST'), put: record('PUT'), patch: record('PATCH'), delete: record('DELETE'), routes };
}

async function callRoute(app, method, routePath, req = {}) {
  const route = app.routes.find(entry => entry.method === method && entry.routePath === routePath);
  assert.ok(route, 'route ' + method + ' ' + routePath + ' is registered');
  const res = {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
  await route.handler({ params: {}, body: {}, userId: 900001, userRole: 'admin', ...req }, res);
  return res;
}

pgTest('the endpoints draft a certificate at 504,680 and reject a bad BOQ line', async () => {
  const database = 'pc_routes_' + process.pid;
  const admin = new Client({ connectionString: urlForDatabase('postgres'), ssl: sslOption(DATABASE_URL) });
  await admin.connect();
  await admin.query('DROP DATABASE IF EXISTS ' + database);
  await admin.query('CREATE DATABASE ' + database);

  const pool = new Pool({ connectionString: urlForDatabase(database), ssl: sslOption(DATABASE_URL), max: 3 });
  try {
    await pool.query(SCHEMA);
    await pool.query(FIXTURE);

    const app = fakeApp();
    pc.createPaymentCertificatesModule({
      app,
      pool,
      verifyToken: (req, res, next) => next(),
      requireProjectAccess: () => (req, res, next) => next(),
      requireAdmin: (req, res, next) => next(),
      serverError: (res, where, err) => res.status(500).json({ error: 'server error: ' + err.message }),
      audit: null
    });

    // Seventeen routes (terms get/put, BOQ list/add/edit/delete/import, measurements list/add,
    // certificates list/create/read/recalculate and the four status steps), registered on the same
    // app the server boots.
    assert.equal(app.routes.length, 17);

    const created = await callRoute(app, 'POST', '/api/projects/:projectId/certificates', {
      params: { projectId: '900001' },
      body: { periodStart: '2026-11-01', periodEnd: '2026-11-30' }
    });
    assert.equal(created.statusCode, 201);
    assert.equal(created.body.certificate.netPayable, 504680);
    assert.equal(created.body.certificate.certificateNo, 4);
    assert.equal(created.body.lines.length, 1);
    assert.equal(created.body.reconciliation.ok, true);

    const read = await callRoute(app, 'GET', '/api/projects/:projectId/certificates/:certificateId', {
      params: { projectId: '900001', certificateId: String(created.body.certificate.id) }
    });
    assert.equal(read.statusCode, 200);
    assert.equal(read.body.certificate.netPayable, 504680);

    const boq = await callRoute(app, 'GET', '/api/projects/:projectId/boq', { params: { projectId: '900001' } });
    assert.equal(boq.statusCode, 200);
    assert.equal(boq.body.items.length, 1);
    assert.equal(boq.body.contractSum, 2294000);
    // 1,147,000 from certificates 1-3. The draft just created does not count: only approved and
    // paid certificates are certified value.
    assert.equal(boq.body.certifiedToDate, 1147000);

    const overlap = await callRoute(app, 'POST', '/api/projects/:projectId/certificates', {
      params: { projectId: '900001' },
      body: { periodStart: '2026-11-02', periodEnd: '2026-11-20' }
    });
    assert.equal(overlap.statusCode, 409);
    assert.equal(overlap.body.code, 'period_overlap');

    const negative = await callRoute(app, 'POST', '/api/projects/:projectId/boq/items', {
      params: { projectId: '900001' },
      body: { itemNo: '9.9', description: 'x', unit: 'm2', contractQty: -5, rate: 10 }
    });
    assert.equal(negative.statusCode, 400);
    assert.match(negative.body.error, /zero or more/);

    const added = await callRoute(app, 'POST', '/api/projects/:projectId/boq/items', {
      params: { projectId: '900001' },
      body: { itemNo: '2.1', section: 'Roofing', description: 'EGA 28g sheets', unit: 'm2', contractQty: 400, rate: 1450 }
    });
    assert.equal(added.statusCode, 201);
    assert.equal(added.body.contractAmount, 580000);

    const terms = await callRoute(app, 'PUT', '/api/projects/:projectId/contract-terms', {
      params: { projectId: '900001' },
      body: { retentionPercent: 10, advanceAmount: 50000, advanceRecoveryPercent: 20 }
    });
    assert.equal(terms.statusCode, 200);
    assert.equal(terms.body.retentionPercent, 10);
    assert.equal(terms.body.contractSum, 2874000, '2,294,000 + 580,000, recalculated from the BOQ');

    const badTerms = await callRoute(app, 'PUT', '/api/projects/:projectId/contract-terms', {
      params: { projectId: '900001' },
      body: { vatPercent: 140 }
    });
    assert.equal(badTerms.statusCode, 400);

    // Measurements: the fixture's 310 m2 is now claimed by certificate 4, so nothing is left to
    // certify on that line.
    const measured = await callRoute(app, 'GET', '/api/projects/:projectId/measurements', {
      params: { projectId: '900001' },
      query: {}
    });
    assert.equal(measured.statusCode, 200);
    assert.equal(measured.body.count, 1);
    assert.equal(measured.body.items[0].certificateNo, 4);
    assert.deepEqual(measured.body.unclaimed, []);

    const recorded = await callRoute(app, 'POST', '/api/projects/:projectId/measurements', {
      params: { projectId: '900001' },
      body: {
        boqItemId: added.body.id, periodStart: '2026-12-01', periodEnd: '2026-12-31',
        qty: 50, note: 'Roof area 1, measured 30 Nov'
      }
    });
    assert.equal(recorded.statusCode, 201);
    assert.equal(recorded.body.itemNo, '2.1');
    assert.equal(recorded.body.unit, 'm2');
    assert.equal(recorded.body.qty, 50);
    assert.equal(recorded.body.certificateId, null);

    const register = await callRoute(app, 'GET', '/api/projects/:projectId/measurements', {
      params: { projectId: '900001' },
      query: { boqItemId: String(added.body.id), unclaimed: 'true' }
    });
    assert.equal(register.statusCode, 200);
    assert.equal(register.body.count, 1);
    assert.equal(register.body.unclaimed[0].qty, 50);

    const unexplained = await callRoute(app, 'POST', '/api/projects/:projectId/measurements', {
      params: { projectId: '900001' },
      body: { boqItemId: added.body.id, periodStart: '2026-12-01', periodEnd: '2026-12-31', qty: -1 }
    });
    assert.equal(unexplained.statusCode, 400);
    assert.equal(unexplained.body.code, 'invalid_measurement');

    const nowhere = await callRoute(app, 'POST', '/api/projects/:projectId/measurements', {
      params: { projectId: '900001' },
      body: { boqItemId: 424242, periodStart: '2026-12-01', periodEnd: '2026-12-31', qty: 1 }
    });
    assert.equal(nowhere.statusCode, 404);

    // A priced bill arrives in one request, and the cached contract sum follows it.
    const imported = await callRoute(app, 'POST', '/api/projects/:projectId/boq/import', {
      params: { projectId: '900001' },
      body: {
        items: [
          { itemNo: '9.1', section: 'External works', description: 'Apron slab, 100mm', unit: 'm2', contractQty: 80, rate: 900 },
          { itemNo: '9.2', section: 'External works', description: 'Kerbing', unit: 'm', contractQty: 120, rate: 320 }
        ]
      }
    });
    assert.equal(imported.statusCode, 201);
    assert.equal(imported.body.imported, 2);
    assert.equal(imported.body.contractSum, 2984400, '2,874,000 + 72,000 + 38,400');

    const again = await callRoute(app, 'POST', '/api/projects/:projectId/boq/import', {
      params: { projectId: '900001' },
      body: { items: [{ itemNo: '9.1', description: 'Apron slab, 100mm', unit: 'm2', contractQty: 80, rate: 900 }] }
    });
    assert.equal(again.statusCode, 409);
    assert.deepEqual([...again.body.details.duplicates].sort(), ['9.1']);

    const unreadable = await callRoute(app, 'POST', '/api/projects/:projectId/boq/import', {
      params: { projectId: '900001' },
      body: { items: [{ itemNo: '9.3', description: 'Kerbing, second run', unit: 'm', contractQty: 10 }] }
    });
    assert.equal(unreadable.statusCode, 400);
    assert.equal(unreadable.body.code, 'invalid_rows');
  } finally {
    await pool.end();
    await admin.query('DROP DATABASE IF EXISTS ' + database);
    await admin.end();
  }
});

pgTest('BOQ and terms survive the round trip, and a certified line is frozen', async () => {
  const database = 'pc_module_terms_' + process.pid;
  const admin = new Client({ connectionString: urlForDatabase('postgres'), ssl: sslOption(DATABASE_URL) });
  await admin.connect();
  await admin.query('DROP DATABASE IF EXISTS ' + database);
  await admin.query('CREATE DATABASE ' + database);

  const pool = new Pool({ connectionString: urlForDatabase(database), ssl: sslOption(DATABASE_URL), max: 3 });
  try {
    await pool.query(SCHEMA);
    await pool.query("INSERT INTO users (id, email, password) VALUES (900001, 'terms@example.test', 'x')");
    await pool.query('INSERT INTO projects (id, user_id, name) VALUES (900001, 900001, $1)', ['Terms project']);

    const defaults = await pc.ensureTerms(pool, 900001);
    assert.equal(defaults.retentionPercent, 5);
    assert.equal(defaults.vatPercent, 15);
    assert.equal(defaults.contractSum, 0);

    const saved = await pc.saveTerms(pool, 900001, { retentionPercent: 10, advanceAmount: 50000, vatOnGross: false });
    assert.equal(saved.retentionPercent, 10);
    assert.equal(saved.advanceAmount, 50000);
    assert.equal(saved.vatOnGross, false);

    const item = await pc.createBoqItem(pool, 900001, {
      itemNo: '2.1', section: 'Roofing', description: 'EGA 28g sheets', unit: 'm2', contractQty: 400, rate: 1450
    });
    assert.equal(item.contractAmount, 580000, 'generated column: 400 x 1,450');

    await assert.rejects(
      () => pc.createBoqItem(pool, 900001, { itemNo: '2.1', description: 'duplicate', unit: 'm2', contractQty: 1, rate: 1 }),
      /already exists/
    );
    await assert.rejects(
      () => pc.createBoqItem(pool, 900001, { itemNo: '2.2', description: 'bad', unit: 'm2', contractQty: -1, rate: 10 }),
      /zero or more/
    );
    await assert.rejects(
      () => pc.saveTerms(pool, 900001, { retentionPercent: 140 }),
      /between 0 and 100/ 
    );

    const boq = await pc.listBoq(pool, 900001);
    assert.equal(boq.items.length, 1);
    assert.equal(boq.contractSum, 580000);
    assert.equal(boq.certifiedToDate, 0);

    await pool.query('UPDATE boq_items SET status = $1 WHERE id = $2', ['active', item.id]);
    const deleted = await pc.deleteBoqItem(pool, 900001, item.id);
    assert.equal(deleted, true);
  } finally {
    await pool.end();
    await admin.query('DROP DATABASE IF EXISTS ' + database);
    await admin.end();
  }
});

// ==================== MEASUREMENTS ====================

test('a measurement is checked before it is stored', () => {
  const base = { boqItemId: 7, periodStart: '2026-11-01', periodEnd: '2026-11-30', qty: 310 };
  const saved = pc.validateMeasurement(base);
  assert.equal(saved.boqItemId, 7);
  assert.equal(saved.qty, 310);
  assert.equal(saved.source, 'manual');

  assert.throws(() => pc.validateMeasurement({ ...base, boqItemId: undefined }), /boqItemId/);
  assert.throws(() => pc.validateMeasurement({ ...base, qty: 0 }), /cannot be zero/);
  assert.throws(() => pc.validateMeasurement({ ...base, qty: 'abc' }), /must be a number/);
  assert.throws(() => pc.validateMeasurement({ ...base, qty: -5 }), /correction/);
  assert.equal(
    pc.validateMeasurement({ ...base, qty: -5, note: 'Removed 5 m2 double counted' }).qty,
    -5,
    'a correction is accepted once it says why'
  );
  assert.throws(() => pc.validateMeasurement({ ...base, periodEnd: '2026-10-01' }), /before the period start/);
  assert.throws(() => pc.validateMeasurement({ ...base, periodStart: '30/11/2026' }), /YYYY-MM-DD/);
  assert.throws(() => pc.validateMeasurement({ ...base, source: 'guess' }), /must be one of/);
  assert.equal(
    pc.validateMeasurement({ ...base, source: 'BIM' }).source,
    'bim',
    'the source is normalised'
  );
});

pgTest('a measurement is recorded, certified at its rate, and claimed', async () => {
  const database = 'pc_measure_' + process.pid;
  const admin = new Client({ connectionString: urlForDatabase('postgres'), ssl: sslOption(DATABASE_URL) });
  await admin.connect();
  await admin.query('DROP DATABASE IF EXISTS ' + database);
  await admin.query('CREATE DATABASE ' + database);

  const pool = new Pool({ connectionString: urlForDatabase(database), ssl: sslOption(DATABASE_URL), max: 3 });
  try {
    await pool.query(SCHEMA);
    await pool.query("INSERT INTO users (id, email, password) VALUES (900001, 'measure@example.test', 'x')");
    await pool.query('INSERT INTO projects (id, user_id, name) VALUES (900001, 900001, $1)', ['Measure project']);

    const item = await pc.createBoqItem(pool, 900001, {
      itemNo: '3.1', section: 'Finishes', description: 'Ceramic floor tiles', unit: 'm2',
      contractQty: 100, rate: 1500
    });

    const measurement = await pc.createMeasurement({
      db: pool,
      projectId: 900001,
      userId: 900001,
      body: {
        boqItemId: item.id, periodStart: '2026-11-01', periodEnd: '2026-11-30',
        qty: 40, note: 'Level 1 floor, measured 30 Nov'
      }
    });
    assert.equal(measurement.qty, 40);
    assert.equal(measurement.itemNo, '3.1');
    assert.equal(measurement.unit, 'm2');
    assert.equal(measurement.periodEnd, '2026-11-30');
    assert.equal(measurement.certificateId, null, 'unclaimed, so the next certificate picks it up');
    assert.equal(measurement.measuredBy, 900001);

    const register = await pc.listMeasurements(pool, 900001);
    assert.equal(register.count, 1);
    assert.equal(register.unclaimed.length, 1);
    assert.equal(register.unclaimed[0].itemNo, '3.1');
    assert.equal(register.unclaimed[0].qty, 40);

    const filtered = await pc.listMeasurements(pool, 900001, {
      boqItemId: item.id, from: '2026-11-01', to: '2026-11-30', unclaimed: true
    });
    assert.equal(filtered.count, 1);
    await assert.rejects(() => pc.listMeasurements(pool, 900001, { from: 'nope' }), /YYYY-MM-DD/);

    // Default terms: retention 5%, no advance, VAT 15%, withholding 2%.
    const certificate = await pc.createCertificate({
      db: pool, projectId: 900001, periodStart: '2026-11-01', periodEnd: '2026-11-30', userId: 900001
    });
    assert.equal(certificate.certificate.grossAmount, 60000, '40 m2 x 1,500');
    assert.equal(certificate.certificate.retentionAmount, 3000);
    assert.equal(certificate.certificate.advanceRecovered, 0);
    assert.equal(certificate.certificate.vatAmount, 9000);
    assert.equal(certificate.certificate.withholdingAmount, 1200);
    assert.equal(certificate.certificate.netPayable, 64800, '60,000 + 9,000 - 3,000 - 1,200');
    assert.equal(certificate.lines.length, 1);
    assert.equal(certificate.lines[0].periodQty, 40);
    assert.equal(certificate.lines[0].amountThisPeriod, 60000);
    assert.equal(certificate.reconciliation.ok, true);

    const claimed = await pc.listMeasurements(pool, 900001);
    assert.equal(claimed.items[0].certificateId, certificate.certificate.id);
    assert.equal(claimed.items[0].certificateNo, 1);
    assert.deepEqual(claimed.unclaimed, [], 'the work on this line has been certified');

    // A period with nothing measured produces an empty draft, not a wrong one.
    const empty = await pc.createCertificate({
      db: pool, projectId: 900001, periodStart: '2026-12-01', periodEnd: '2026-12-31'
    });
    assert.equal(empty.certificate.grossAmount, 0);
    assert.equal(empty.lines.length, 0);

    // A correction is a negative row that explains itself.
    const correction = await pc.createMeasurement({
      db: pool, projectId: 900001, userId: 900001,
      body: {
        boqItemId: item.id, periodStart: '2026-12-01', periodEnd: '2026-12-31',
        qty: -2, note: '2 m2 re-measured as damaged'
      }
    });
    assert.equal(correction.qty, -2);

    // A variation line cannot be measured before its variation is approved: the work could never
    // be certified, so the row is refused rather than left unclaimed forever.
    const variation = await pool.query(
      `INSERT INTO boq_variations (project_id, ref, title, status)
       VALUES (900001, 'VO-1', 'Extra tiling to stair', 'draft') RETURNING id`);
    const variationItem = await pc.createBoqItem(pool, 900001, {
      itemNo: '3.2', description: 'Extra tiling to stair', unit: 'm2', contractQty: 20, rate: 1500,
      variationId: variation.rows[0].id
    });
    await assert.rejects(
      () => pc.createMeasurement({
        db: pool, projectId: 900001, userId: 900001,
        body: { boqItemId: variationItem.id, periodStart: '2026-12-01', periodEnd: '2026-12-31', qty: 5 }
      }),
      /not approved/
    );
    await pool.query("UPDATE boq_variations SET status = 'approved' WHERE id = $1", [variation.rows[0].id]);
    const approved = await pc.createMeasurement({
      db: pool, projectId: 900001, userId: 900001,
      body: { boqItemId: variationItem.id, periodStart: '2026-12-01', periodEnd: '2026-12-31', qty: 5 }
    });
    assert.equal(approved.qty, 5);

    // A cancelled line is refused too.
    await pool.query("UPDATE boq_items SET status = 'cancelled' WHERE id = $1", [variationItem.id]);
    await assert.rejects(
      () => pc.createMeasurement({
        db: pool, projectId: 900001, userId: 900001,
        body: { boqItemId: variationItem.id, periodStart: '2026-12-01', periodEnd: '2026-12-31', qty: 1 }
      }),
      /cancelled/
    );

    // An item in another project is refused, not silently measured.
    await assert.rejects(
      () => pc.createMeasurement({
        db: pool, projectId: 900001, userId: 900001,
        body: { boqItemId: 999999, periodStart: '2026-12-01', periodEnd: '2026-12-31', qty: 1 }
      }),
      /not in this project/
    );
  } finally {
    await pool.end();
    await admin.query('DROP DATABASE IF EXISTS ' + database);
    await admin.end();
  }
});

pgTest('a priced BOQ imports in one transaction, and one bad line changes nothing', async () => {
  const database = 'pc_import_' + process.pid;
  const admin = new Client({ connectionString: urlForDatabase('postgres'), ssl: sslOption(DATABASE_URL) });
  await admin.connect();
  await admin.query('DROP DATABASE IF EXISTS ' + database);
  await admin.query('CREATE DATABASE ' + database);

  const pool = new Pool({ connectionString: urlForDatabase(database), ssl: sslOption(DATABASE_URL), max: 3 });
  try {
    await pool.query(SCHEMA);
    await pool.query("INSERT INTO users (id, email, password) VALUES (900001, 'import@example.test', 'x')");
    await pool.query('INSERT INTO projects (id, user_id, name) VALUES (900001, 900001, $1)', ['Import project']);

    const rows = [
      { itemNo: '1.1', section: 'Substructure', description: 'Excavate to reduce level', unit: 'm3', contractQty: 120, rate: 450 },
      { itemNo: '1.2', section: 'Substructure', description: 'Hardcore filling, compacted', unit: 'm3', contractQty: 45.5, rate: 610 }
    ];

    const result = await pc.importBoqItems({ db: pool, projectId: 900001, items: rows });
    assert.equal(result.imported, 2);
    assert.equal(result.items[0].contractAmount, 54000, '120 x 450');
    assert.equal(result.items[1].contractAmount, 27755, '45.5 x 610');

    const boq = await pc.listBoq(pool, 900001);
    assert.equal(boq.items.length, 2);
    assert.equal(boq.contractSum, 81755);
    assert.equal(boq.certifiedToDate, 0);

    // The same item number twice in one file is refused before anything is written.
    await assert.rejects(
      () => pc.importBoqItems({ db: pool, projectId: 900001, items: [rows[0], { ...rows[0] }] }),
      /appears twice/
    );

    // A line that is already in the BOQ is refused, naming it.
    await assert.rejects(
      () => pc.importBoqItems({
        db: pool, projectId: 900001,
        items: [{ itemNo: '1.1', description: 'Excavate, again', unit: 'm3', contractQty: 10, rate: 450 }]
      }),
      err => {
        assert.equal(err.code, 'duplicate_item_no');
        assert.deepEqual(err.details.duplicates, ['1.1']);
        return true;
      }
    );

    // One unreadable row refuses the whole file: the count does not move.
    const before = await pool.query('SELECT COUNT(*)::int AS n FROM boq_items WHERE project_id = 900001');
    await assert.rejects(
      () => pc.importBoqItems({
        db: pool, projectId: 900001,
        items: [
          { itemNo: '2.1', description: 'Screed to floor', unit: 'm2', contractQty: 300, rate: 280 },
          { itemNo: '2.2', description: 'Skirting', unit: 'm', contractQty: 90, rate: 'free' }
        ]
      }),
      err => {
        assert.equal(err.code, 'invalid_rows');
        assert.equal(err.details.rows.length, 1);
        assert.equal(err.details.rows[0].row, 3, 'the header is line 1');
        assert.equal(err.details.rows[0].itemNo, '2.2');
        return true;
      }
    );
    const after = await pool.query('SELECT COUNT(*)::int AS n FROM boq_items WHERE project_id = 900001');
    assert.equal(after.rows[0].n, before.rows[0].n, 'a refused import writes nothing');

    await assert.rejects(() => pc.importBoqItems({ db: pool, projectId: 900001, items: [] }), /at least one/);
  } finally {
    await pool.end();
    await admin.query('DROP DATABASE IF EXISTS ' + database);
    await admin.end();
  }
});

pgTest('a measurement recorded while a draft exists recalculates into that draft', async () => {
  const database = 'pc_reclaim_' + process.pid;
  const admin = new Client({ connectionString: urlForDatabase('postgres'), ssl: sslOption(DATABASE_URL) });
  await admin.connect();
  await admin.query('DROP DATABASE IF EXISTS ' + database);
  await admin.query('CREATE DATABASE ' + database);

  const pool = new Pool({ connectionString: urlForDatabase(database), ssl: sslOption(DATABASE_URL), max: 3 });
  try {
    await pool.query(SCHEMA);
    await pool.query("INSERT INTO users (id, email, password) VALUES (900001, 'reclaim@example.test', 'x')");
    await pool.query('INSERT INTO projects (id, user_id, name) VALUES (900001, 900001, $1)', ['Reclaim project']);

    const item = await pc.createBoqItem(pool, 900001, {
      itemNo: '4.1', description: 'Concrete to raft', unit: 'm3', contractQty: 100, rate: 1500
    });

    // A first quantity, drafted into certificate 1 at 60,000.
    await pc.createMeasurement({
      db: pool, projectId: 900001, userId: 900001,
      body: { boqItemId: item.id, periodStart: '2026-11-01', periodEnd: '2026-11-30', qty: 40 }
    });
    const draft = await pc.createCertificate({
      db: pool, projectId: 900001, periodStart: '2026-11-01', periodEnd: '2026-11-30', userId: 900001
    });
    assert.equal(draft.certificate.grossAmount, 60000, '40 m3 x 1,500');

    // A second measurement for the same line and the same period end. This used to make the
    // recalculate below fail with a duplicate key on the old claim index.
    const second = await pc.createMeasurement({
      db: pool, projectId: 900001, userId: 900001,
      body: { boqItemId: item.id, periodStart: '2026-11-01', periodEnd: '2026-11-30', qty: 5, note: 'Second visit' }
    });
    assert.equal(second.certificateId, null);

    const recalculated = await pc.recalculate({
      db: pool, projectId: 900001, certificateId: draft.certificate.id
    });

    assert.equal(recalculated.certificate.grossAmount, 67500, '45 m3 x 1,500');
    assert.equal(recalculated.certificate.retentionAmount, 3375);
    assert.equal(recalculated.certificate.vatAmount, 10125);
    assert.equal(recalculated.certificate.withholdingAmount, 1350);
    assert.equal(recalculated.certificate.netPayable, 72900, '67,500 + 10,125 - 3,375 - 1,350');
    assert.equal(recalculated.lines.length, 1);
    assert.equal(recalculated.lines[0].periodQty, 45);
    assert.equal(recalculated.lines[0].cumulativeQty, 45);

    // Both measurements now belong to the one certificate, and nothing is left unclaimed.
    const claimed = await pool.query(
      'SELECT COUNT(*)::int AS n FROM boq_measurements WHERE certificate_id = $1',
      [draft.certificate.id]
    );
    assert.equal(claimed.rows[0].n, 2, 'the same certificate owns both measurements');

    const register = await pc.listMeasurements(pool, 900001);
    assert.deepEqual(register.unclaimed, [], 'nothing left to certify after the recalculation');

    // Recalculating again is still idempotent: neither measurement is counted twice.
    const again = await pc.recalculate({ db: pool, projectId: 900001, certificateId: draft.certificate.id });
    assert.equal(again.certificate.grossAmount, 67500);
    assert.equal(again.lines[0].periodQty, 45);
  } finally {
    await pool.end();
    await admin.query('DROP DATABASE IF EXISTS ' + database);
    await admin.end();
  }
});

pgTest('a certificate moves draft -> submitted -> approved -> paid, and refuses the shortcuts', async () => {
  const database = 'pc_status_' + process.pid;
  const admin = new Client({ connectionString: urlForDatabase('postgres'), ssl: sslOption(DATABASE_URL) });
  await admin.connect();
  await admin.query('DROP DATABASE IF EXISTS ' + database);
  await admin.query('CREATE DATABASE ' + database);

  const pool = new Pool({ connectionString: urlForDatabase(database), ssl: sslOption(DATABASE_URL), max: 3 });
  try {
    await pool.query(SCHEMA);
    await pool.query(FIXTURE);

    const draft = await pc.createCertificate({
      db: pool, projectId: 900001, periodStart: '2026-11-01', periodEnd: '2026-11-30', userId: 900001
    });
    const id = draft.certificate.id;
    assert.equal(draft.certificate.netPayable, 504680);

    const step = (name, overrides = {}) => pc.moveCertificate({
      db: pool, projectId: 900001, certificateId: id, step: name, userId: 900001, ...overrides
    });

    await assert.rejects(
      () => step('approve', { userId: 900001 }),
      err => err.status === 409 && err.code === 'invalid_transition',
      'a draft cannot be approved without being submitted'
    );
    await assert.rejects(
      () => step('pay', { userId: 900001 }),
      err => err.status === 409 && err.code === 'invalid_transition'
    );

    const submitted = await step('submit');
    assert.equal(submitted.certificate.status, 'submitted');
    assert.ok(submitted.certificate.submittedAt, 'submitted_at is stamped');
    assert.ok(submitted.certificate.lockedAt, 'the draft is locked on submit');

    await assert.rejects(
      () => pc.recalculate({ db: pool, projectId: 900001, certificateId: id }),
      err => err.code === 'certificate_locked',
      'a submitted certificate can no longer be recalculated'
    );
    await assert.rejects(() => step('submit'), err => err.code === 'invalid_transition');

    const approved = await step('approve', { userId: 900001 });
    assert.equal(approved.certificate.status, 'approved');
    assert.ok(approved.certificate.approvedAt, 'approved_at is stamped');
    assert.equal(approved.certificate.netPayable, 504680, 'approval does not change the valuation');

    await assert.rejects(
      () => step('reject', { userId: 900001, reason: 'too late' }),
      err => err.code === 'invalid_transition',
      'an approved certificate cannot be pushed back'
    );

    const paid = await step('pay', { userId: 900001 });
    assert.equal(paid.certificate.status, 'paid');
    assert.ok(paid.certificate.paidAt, 'paid_at is stamped');

    const receipt = await pool.query(
      'SELECT amount, paid_on, reference FROM certificate_payments WHERE certificate_id = $1',
      [id]
    );
    assert.equal(receipt.rows.length, 1, 'paying records the money received');
    assert.equal(Number(receipt.rows[0].amount), 504680);
    assert.ok(receipt.rows[0].paid_on, 'the receipt carries a payment date');

    // Paid is the end of the road.
    for (const name of ['submit', 'approve', 'reject', 'pay']) {
      await assert.rejects(
        () => step(name, { userId: 900001, reason: 'x' }),
        err => err.code === 'invalid_transition',
        'nothing follows paid'
      );
    }
  } finally {
    await pool.end();
    await admin.query('DROP DATABASE IF EXISTS ' + database);
    await admin.end();
  }
});

pgTest('rejecting a submitted certificate gives its measured work back', async () => {
  const database = 'pc_reject_' + process.pid;
  const connector = new Client({ connectionString: urlForDatabase('postgres'), ssl: sslOption(DATABASE_URL) });
  await connector.connect();
  await connector.query('DROP DATABASE IF EXISTS ' + database);
  await connector.query('CREATE DATABASE ' + database);

  const pool = new Pool({ connectionString: urlForDatabase(database), ssl: sslOption(DATABASE_URL), max: 3 });
  try {
    await pool.query(SCHEMA);
    await pool.query("INSERT INTO users (id, email, password) VALUES (900001, 'qs@example.test', 'x')");
    await pool.query("INSERT INTO projects (id, user_id, name) VALUES (900001, 900001, 'Reject project')");

    const item = await pc.createBoqItem(pool, 900001, {
      itemNo: '1.1', description: 'Excavate to formation', unit: 'm3', contractQty: 100, rate: 500
    });
    await pc.createMeasurement({
      db: pool, projectId: 900001, userId: 900001,
      body: { boqItemId: item.id, periodStart: '2026-11-01', periodEnd: '2026-11-30', qty: 10 }
    });
    const draft = await pc.createCertificate({
      db: pool, projectId: 900001, periodStart: '2026-11-01', periodEnd: '2026-11-30', userId: 900001
    });
    const id = draft.certificate.id;
    assert.equal(draft.certificate.grossAmount, 5000);

    await pc.moveCertificate({ db: pool, projectId: 900001, certificateId: id, step: 'submit', userId: 900001 });

    await assert.rejects(
      () => pc.moveCertificate({ db: pool, projectId: 900001, certificateId: id, step: 'reject', userId: 900001, reason: '   ' }),
      err => err.status === 400 && err.code === 'reason_required',
      'a rejection has to say why'
    );

    const rejected = await pc.moveCertificate({
      db: pool, projectId: 900001, certificateId: id, step: 'reject', userId: 900001, reason: 'Wrong period on the sheets'
    });
    assert.equal(rejected.certificate.status, 'rejected');
    assert.equal(rejected.certificate.rejectedReason, 'Wrong period on the sheets');

    // The measured work goes back into the register so a corrected certificate can value it.
    const register = await pc.listMeasurements(pool, 900001);
    assert.equal(register.unclaimed.length, 1);
    assert.equal(register.unclaimed[0].qty, 10);
    assert.equal(register.unclaimed[0].certificateId, null);

    // Nothing is certified until a replacement certificate is approved.
    const boq = await pc.listBoq(pool, 900001);
    assert.equal(boq.certifiedToDate, 0);
  } finally {
    await pool.end();
    await connector.query('DROP DATABASE IF EXISTS ' + database);
    await connector.end();
  }
});
