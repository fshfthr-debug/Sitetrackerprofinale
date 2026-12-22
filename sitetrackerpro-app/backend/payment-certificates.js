'use strict';

/**
 * Payment certificates: the rated contract BOQ, its measurements, and the valuation that turns
 * measured work into a payable amount.
 *
 * Why it exists: everything else in this product measures work - progress percentages, BIM
 * quantities, terrain volumes, deliveries. None of it could be certified. This module is the
 * part a contractor actually gets paid for: a BOQ line is measured for a period, valued at its
 * contract rate, and rolled into an interim certificate with retention, advance recovery, VAT and
 * withholding deducted.
 *
 * The arithmetic is the contract, so it is written once, here, in plain JavaScript, and tested
 * against the worked example in files/payment-certificates-design.md (504,680.00). The database
 * stores what this computes; it never recomputes a signed certificate.
 *
 * Tables: database/migrations/2026-12-04-payment-certificates.sql.
 *
 * Load-bearing decisions:
 *   - Certificate lines snapshot item number, description, unit, rate and previous amount, so
 *     re-pricing the BOQ next month cannot change a certificate that was already signed.
 *   - This period's value is (cumulative qty x rate) - previous amount, which stays correct
 *     across a re-pricing because the previous amount was stored at the rate that applied then.
 *   - Measurements are period quantities and are claimed by a certificate. Once the certificate
 *     leaves draft the claim is final: the same work cannot be certified twice.
 *   - Only draft certificates are recalculated. Everything later is frozen.
 */

const { createLinkedMeasurement } = require('./earthwork-records');

const DEFAULT_TERMS = {
  currency: 'ETB',
  retentionPercent: 5,
  retentionCapAmount: null,
  advanceAmount: 0,
  advanceRecoveryPercent: 0,
  vatPercent: 15,
  vatOnGross: true,
  withholdingPercent: 2
};

const MAX_ITEMS = 5000;
const MAX_TEXT = 2000;

// ==================== NUMERIC HELPERS ====================

const round2 = value => {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
};

const toNumber = (value, fallback = 0) => {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

const toQty = value => {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 1000) / 1000;
};

class CertificateError extends Error {
  constructor(status, message, code, details) {
    super(message);
    this.status = status;
    this.code = code || undefined;
    this.details = details;
  }
}

// ==================== THE ARITHMETIC ====================

/**
 * One line, this period. See design note 5.1.
 *
 * `previousAmount` is what was certified on this line before, at the rates that applied then.
 * Subtracting it (rather than multiplying the period quantity by today's rate) is what makes a
 * re-pricing correct: the difference between two stored amounts is the value of this period's
 * work under the contract as it stood.
 */
function valueLine({ rate, previousQty = 0, periodQty = 0, previousAmount = 0 }) {
  const r = toNumber(rate);
  const cumulativeQty = toQty(toNumber(previousQty) + toNumber(periodQty));
  const cumulativeAmount = round2(cumulativeQty * r);
  const amountThisPeriod = round2(cumulativeAmount - toNumber(previousAmount));
  return { cumulativeQty, cumulativeAmount, amountThisPeriod };
}

/**
 * Certificate totals. See design note 5.2.
 *
 * Order matters and is deliberate:
 *   retention  is capped by what is left of a project-wide money ceiling, not by a percentage
 *              of this certificate;
 *   advance    is recovered from the gross value, and stops when the advance is repaid;
 *   VAT        is charged on the value of the supply, so retention and advance recovery (which
 *              change when money moves, not the price) do not shrink the base;
 *   withholding is a tax on the same gross value.
 */
function computeTotals({ gross, terms, heldRetention = 0, recoveredAdvance = 0, otherDeductions = 0 }) {
  const t = { ...DEFAULT_TERMS, ...(terms || {}) };
  const g = round2(gross);

  const retentionCeiling = t.retentionCapAmount === null || t.retentionCapAmount === undefined
    ? Infinity
    : Math.max(0, round2(t.retentionCapAmount) - round2(heldRetention));
  const retention = round2(Math.min(round2(g * toNumber(t.retentionPercent) / 100), retentionCeiling));

  const advanceOutstanding = Math.max(0, round2(t.advanceAmount) - round2(recoveredAdvance));
  const advance = round2(Math.min(round2(g * toNumber(t.advanceRecoveryPercent) / 100), advanceOutstanding));

  const vatBase = t.vatOnGross ? g : round2(g - retention);
  const vat = round2(vatBase * toNumber(t.vatPercent) / 100);
  const withholding = round2(g * toNumber(t.withholdingPercent) / 100);
  const net = round2(g + vat - retention - advance - withholding - round2(otherDeductions));

  return { gross: g, retention, advance, vat, withholding, net };
}

/**
 * A whole certificate from its lines, without touching the database. Kept separate from the SQL
 * so the numbers can be tested on their own, and so the same code can one day price a draft
 * before it is saved.
 */
function computeCertificate({ lines, terms, heldRetention = 0, recoveredAdvance = 0, otherDeductions = 0, cumulativeGrossBefore = 0 }) {
  const valued = lines.map(line => {
    const money = valueLine(line);
    return { ...line, ...money };
  });
  const gross = round2(valued.reduce((sum, line) => sum + line.amountThisPeriod, 0));
  const totals = computeTotals({ gross, terms, heldRetention, recoveredAdvance, otherDeductions });
  return {
    lines: valued,
    ...totals,
    cumulativeGross: round2(toNumber(cumulativeGrossBefore) + totals.gross)
  };
}

/** Warnings a draft may carry: over-measurement and the two ceilings. */
function certificateWarnings({ lines, terms, heldRetention = 0, recoveredAdvance = 0 }) {
  const warnings = [];
  lines.forEach(line => {
    const contractQty = toNumber(line.contractQty);
    if (contractQty > 0 && line.cumulativeQty > contractQty + 1e-9) {
      warnings.push({
        code: 'over_contract_qty',
        itemNo: line.itemNo,
        message: line.itemNo + ' is measured at ' + line.cumulativeQty + ' ' + line.unit +
          ' against a contract quantity of ' + contractQty + ' (' +
          Math.round((line.cumulativeQty / contractQty) * 100) + '%).'
      });
    }
  });

  const t = { ...DEFAULT_TERMS, ...(terms || {}) };
  const gross = round2(lines.reduce((sum, line) => sum + line.amountThisPeriod, 0));
  if (t.retentionCapAmount !== null && t.retentionCapAmount !== undefined) {
    const remaining = round2(t.retentionCapAmount) - round2(heldRetention);
    if (remaining <= round2(gross * toNumber(t.retentionPercent) / 100)) {
      warnings.push({
        code: 'retention_cap',
        message: 'Retention reaches its ' + round2(t.retentionCapAmount) + ' ceiling on this certificate.'
      });
    }
  }
  const outstanding = round2(t.advanceAmount) - round2(recoveredAdvance);
  if (outstanding > 0 && outstanding <= round2(gross * toNumber(t.advanceRecoveryPercent) / 100)) {
    warnings.push({
      code: 'advance_repaid',
      message: 'The advance is fully recovered on this certificate.'
    });
  }
  return warnings;
}

// ==================== CONTRACT TERMS ====================

function termsFromRow(row) {
  if (!row) return null;
  return {
    projectId: row.project_id,
    currency: row.currency,
    contractSum: toNumber(row.contract_sum),
    retentionPercent: toNumber(row.retention_percent),
    retentionCapAmount: row.retention_cap_amount === null ? null : toNumber(row.retention_cap_amount),
    advanceAmount: toNumber(row.advance_amount),
    advanceRecoveryPercent: toNumber(row.advance_recovery_percent),
    vatPercent: toNumber(row.vat_percent),
    vatOnGross: Boolean(row.vat_on_gross),
    withholdingPercent: toNumber(row.withholding_percent),
    updatedAt: row.updated_at || null
  };
}

/** Sum of the active contract and approved-variation lines: the contract sum is derived, never typed. */
async function contractSum(db, projectId) {
  const result = await db.query(
    `SELECT COALESCE(SUM(ROUND(i.contract_qty * i.rate, 2)), 0) AS total
       FROM boq_items i
       LEFT JOIN boq_variations v ON v.id = i.variation_id
      WHERE i.project_id = $1
        AND i.status <> 'cancelled'
        AND (i.variation_id IS NULL OR v.status = 'approved')`,
    [projectId]
  );
  return round2(result.rows[0].total);
}

async function ensureTerms(db, projectId) {
  const existing = await db.query('SELECT * FROM project_contract_terms WHERE project_id = $1', [projectId]);
  if (existing.rows[0]) return termsFromRow(existing.rows[0]);

  const inserted = await db.query(
    `INSERT INTO project_contract_terms
       (project_id, currency, contract_sum, retention_percent, retention_cap_amount,
        advance_amount, advance_recovery_percent, vat_percent, vat_on_gross, withholding_percent)
     VALUES ($1, $2, 0, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (project_id) DO NOTHING
     RETURNING *`,
    [projectId, DEFAULT_TERMS.currency, DEFAULT_TERMS.retentionPercent, DEFAULT_TERMS.retentionCapAmount,
      DEFAULT_TERMS.advanceAmount, DEFAULT_TERMS.advanceRecoveryPercent, DEFAULT_TERMS.vatPercent,
      DEFAULT_TERMS.vatOnGross, DEFAULT_TERMS.withholdingPercent]
  );
  if (inserted.rows[0]) return termsFromRow(inserted.rows[0]);

  // Another request created them between the SELECT and the INSERT.
  const again = await db.query('SELECT * FROM project_contract_terms WHERE project_id = $1', [projectId]);
  return termsFromRow(again.rows[0]);
}

function validateTerms(body) {
  const pick = (key, fallback) => (body[key] === undefined ? fallback : body[key]);

  const percent = (key, fallback, max, label) => {
    const raw = pick(key, fallback);
    const n = toNumber(raw, NaN);
    if (!Number.isFinite(n) || n < 0 || n > max) {
      throw new CertificateError(400, label + ' must be a number between 0 and ' + max + '.', 'invalid_terms');
    }
    return round2(n);
  };

  const money = (key, fallback, label) => {
    const raw = pick(key, fallback);
    if (raw === null) return null;
    const n = toNumber(raw, NaN);
    if (!Number.isFinite(n) || n < 0) {
      throw new CertificateError(400, label + ' must be zero or a positive amount.', 'invalid_terms');
    }
    return round2(n);
  };

  return {
    currency: String(pick('currency', DEFAULT_TERMS.currency) || 'ETB').slice(0, 8).toUpperCase(),
    retentionPercent: percent('retentionPercent', DEFAULT_TERMS.retentionPercent, 100, 'Retention'),
    retentionCapAmount: money('retentionCapAmount', DEFAULT_TERMS.retentionCapAmount, 'The retention cap'),
    advanceAmount: money('advanceAmount', DEFAULT_TERMS.advanceAmount, 'The advance'),
    advanceRecoveryPercent: percent('advanceRecoveryPercent', DEFAULT_TERMS.advanceRecoveryPercent, 100,
      'The advance recovery percentage'),
    vatPercent: percent('vatPercent', DEFAULT_TERMS.vatPercent, 100, 'VAT'),
    vatOnGross: pick('vatOnGross', DEFAULT_TERMS.vatOnGross) !== false,
    withholdingPercent: percent('withholdingPercent', DEFAULT_TERMS.withholdingPercent, 100, 'Withholding')
  };
}

async function saveTerms(db, projectId, body) {
  const terms = validateTerms(body || {});
  const sum = await contractSum(db, projectId);

  const result = await db.query(
    `INSERT INTO project_contract_terms
       (project_id, currency, contract_sum, retention_percent, retention_cap_amount,
        advance_amount, advance_recovery_percent, vat_percent, vat_on_gross, withholding_percent,
        updated_at, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, CURRENT_TIMESTAMP, $11)
     ON CONFLICT (project_id) DO UPDATE SET
       currency = EXCLUDED.currency,
       contract_sum = EXCLUDED.contract_sum,
       retention_percent = EXCLUDED.retention_percent,
       retention_cap_amount = EXCLUDED.retention_cap_amount,
       advance_amount = EXCLUDED.advance_amount,
       advance_recovery_percent = EXCLUDED.advance_recovery_percent,
       vat_percent = EXCLUDED.vat_percent,
       vat_on_gross = EXCLUDED.vat_on_gross,
       withholding_percent = EXCLUDED.withholding_percent,
       updated_at = CURRENT_TIMESTAMP,
       updated_by = EXCLUDED.updated_by
     RETURNING *`,
    [projectId, terms.currency, sum, terms.retentionPercent, terms.retentionCapAmount,
      terms.advanceAmount, terms.advanceRecoveryPercent, terms.vatPercent, terms.vatOnGross,
      terms.withholdingPercent, body.updatedBy || null]
  );
  return termsFromRow(result.rows[0]);
}

// ==================== BOQ ====================

function itemFromRow(row) {
  return {
    id: row.id,
    itemNo: row.item_no,
    section: row.section || null,
    description: row.description,
    unit: row.unit,
    contractQty: toNumber(row.contract_qty),
    rate: toNumber(row.rate),
    contractAmount: toNumber(row.contract_amount),
    status: row.status,
    variationId: row.variation_id === null ? null : row.variation_id,
    certifiedQty: toNumber(row.certified_qty),
    certifiedAmount: toNumber(row.certified_amount)
  };
}

/**
 * The BOQ with what has been certified against each line so far, which is the number a quantity
 * surveyor reads before measuring: 930 of 1,240 m2 leaves 310.
 */
async function listBoq(db, projectId) {
  const result = await db.query(
    `SELECT i.*,
            COALESCE(c.qty, 0)    AS certified_qty,
            COALESCE(c.amount, 0) AS certified_amount
       FROM boq_items i
       LEFT JOIN (
         SELECT l.boq_item_id,
                SUM(l.period_qty) AS qty,
                SUM(l.amount_this_period) AS amount
           FROM payment_certificate_lines l
           JOIN payment_certificates c ON c.id = l.certificate_id
          WHERE c.project_id = $1 AND c.status IN ('approved', 'paid')
          GROUP BY l.boq_item_id
       ) c ON c.boq_item_id = i.id
      WHERE i.project_id = $1
      ORDER BY i.section NULLS FIRST, i.item_no, i.id`,
    [projectId]
  );

  const items = result.rows.map(itemFromRow);
  const sum = round2(items.filter(item => item.status !== 'cancelled').reduce((total, item) => total + item.contractAmount, 0));
  const certified = round2(items.reduce((total, item) => total + item.certifiedAmount, 0));
  return {
    items,
    contractSum: sum,
    certifiedToDate: certified,
    percentCertified: sum > 0 ? round2((certified / sum) * 100) : 0
  };
}

function validateItem(body) {
  const text = (key, max, label, required) => {
    const raw = body[key];
    if (raw === undefined || raw === null || String(raw).trim() === '') {
      if (required) throw new CertificateError(400, label + ' is required.', 'invalid_boq_item');
      return null;
    }
    return String(raw).trim().slice(0, max);
  };

  const itemNo = text('itemNo', 40, 'The item number', true);
  const description = text('description', MAX_TEXT, 'The description', true);
  const unit = text('unit', 24, 'The unit', true);

  const contractQty = toNumber(body.contractQty, NaN);
  if (!Number.isFinite(contractQty) || contractQty < 0) {
    throw new CertificateError(400, 'The contract quantity must be zero or more.', 'invalid_boq_item');
  }
  const rate = toNumber(body.rate, NaN);
  if (!Number.isFinite(rate) || rate < 0) {
    throw new CertificateError(400, 'The rate must be zero or more.', 'invalid_boq_item');
  }

  return {
    itemNo,
    section: text('section', 120, 'The section', false),
    description,
    unit,
    contractQty: toQty(contractQty),
    rate: round2(rate),
    variationId: body.variationId === undefined || body.variationId === null ? null : Number(body.variationId)
  };
}

async function createBoqItem(db, projectId, body) {
  const item = validateItem(body || {});

  const count = await db.query('SELECT COUNT(*)::int AS n FROM boq_items WHERE project_id = $1', [projectId]);
  if (count.rows[0].n >= MAX_ITEMS) {
    throw new CertificateError(400, 'A single BOQ is limited to ' + MAX_ITEMS + ' lines.', 'boq_too_large');
  }

  try {
    const result = await db.query(
      `INSERT INTO boq_items
         (project_id, variation_id, item_no, section, description, unit, contract_qty, rate)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [projectId, item.variationId, item.itemNo, item.section, item.description, item.unit,
        item.contractQty, item.rate]
    );
    const saved = itemFromRow(result.rows[0]);
    saved.certifiedQty = 0;
    saved.certifiedAmount = 0;
    return saved;
  } catch (err) {
    if (err.code === '23505') {
      throw new CertificateError(409, 'Item ' + item.itemNo + ' already exists in this BOQ.', 'duplicate_item_no');
    }
    if (err.code === '23503') {
      throw new CertificateError(400, 'That variation does not belong to this project.', 'invalid_variation');
    }
    throw err;
  }
}

/**
 * Imports a priced BOQ in one go.
 *
 * Every row is validated before anything is written, and the insert is a single transaction: one
 * unreadable line or one duplicate item number changes nothing. A half-imported bill is worse
 * than no import at all, because the contract sum would silently be wrong.
 */
async function importBoqItems({ db, projectId, items }) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new CertificateError(400, 'The import needs at least one BOQ line.', 'empty_import');
  }
  if (items.length > MAX_ITEMS) {
    throw new CertificateError(400,
      'A single BOQ is limited to ' + MAX_ITEMS + ' lines; this file has ' + items.length + '.',
      'boq_too_large');
  }

  const count = await db.query('SELECT COUNT(*)::int AS n FROM boq_items WHERE project_id = $1', [projectId]);
  const existingCount = count.rows[0].n;
  if (existingCount + items.length > MAX_ITEMS) {
    throw new CertificateError(400,
      'This BOQ already has ' + existingCount + ' lines, so at most ' +
      (MAX_ITEMS - existingCount) + ' more can be imported.',
      'boq_too_large');
  }

  const validated = [];
  const errors = [];
  const seen = new Set();
  items.forEach((raw, index) => {
    try {
      const item = validateItem(raw || {});
      if (seen.has(item.itemNo)) {
        throw new CertificateError(409,
          'Item ' + item.itemNo + ' appears twice in the file.', 'duplicate_item_no');
      }
      seen.add(item.itemNo);
      validated.push(item);
    } catch (err) {
      if (!(err instanceof CertificateError)) throw err;
      errors.push({
        row: index + 2, // the header is row 1, so the first line of the file is row 2
        itemNo: raw && raw.itemNo !== undefined && raw.itemNo !== null ? String(raw.itemNo) : null,
        error: err.message
      });
    }
  });

  if (errors.length > 0) {
    throw new CertificateError(400,
      errors.length === 1
        ? 'Line ' + errors[0].row + ' could not be read: ' + errors[0].error
        : errors.length + ' lines could not be read; nothing was imported.',
      'invalid_rows', { rows: errors });
  }

  const client = await db.connect();
  try {
    await client.query('BEGIN');

    const existing = await client.query(
      'SELECT item_no FROM boq_items WHERE project_id = $1 AND item_no = ANY($2::text[])',
      [projectId, validated.map(item => item.itemNo)]
    );
    if (existing.rows.length > 0) {
      const duplicates = existing.rows.map(row => row.item_no);
      throw new CertificateError(409,
        'These item numbers are already in the BOQ: ' + duplicates.join(', ') +
        '. Renumber them in the file, or delete the existing lines first.',
        'duplicate_item_no', { duplicates });
    }

    const columns = 8;
    const values = [];
    const placeholders = validated.map((item, index) => {
      const base = index * columns;
      values.push(projectId, item.variationId, item.itemNo, item.section, item.description,
        item.unit, item.contractQty, item.rate);
      return '(' + Array.from({ length: columns }, (_, offset) => '$' + (base + offset + 1)).join(', ') + ')';
    });

    const inserted = await client.query(
      `INSERT INTO boq_items
         (project_id, variation_id, item_no, section, description, unit, contract_qty, rate)
       VALUES ${placeholders.join(', ')}
       RETURNING *`,
      values
    );

    await client.query('COMMIT');

    return {
      imported: inserted.rows.length,
      items: inserted.rows.map(row => ({ ...itemFromRow(row), certifiedQty: 0, certifiedAmount: 0 }))
    };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) { /* the original error wins */ }
    throw err;
  } finally {
    client.release();
  }
}

/** Has this line been put on a certificate? If so its rate and quantity are history. */
async function lineIsCertified(db, projectId, itemId) {
  const result = await db.query(
    `SELECT 1
       FROM payment_certificate_lines l
       JOIN payment_certificates c ON c.id = l.certificate_id
      WHERE l.boq_item_id = $1 AND c.project_id = $2
      LIMIT 1`,
    [itemId, projectId]
  );
  return result.rows.length > 0;
}

async function findItem(db, projectId, itemId) {
  const result = await db.query('SELECT * FROM boq_items WHERE id = $1 AND project_id = $2', [itemId, projectId]);
  return result.rows[0] || null;
}

async function updateBoqItem(db, projectId, itemId, body) {
  const existing = await findItem(db, projectId, itemId);
  if (!existing) throw new CertificateError(404, 'BOQ item not found.', 'item_not_found');

  if (await lineIsCertified(db, projectId, itemId)) {
    throw new CertificateError(409,
      'Item ' + existing.item_no + ' is on a certificate, so it can no longer be edited. ' +
      'Add a variation line or correct it with a negative measurement.',
      'item_certified');
  }

  const merged = validateItem({
    itemNo: body.itemNo === undefined ? existing.item_no : body.itemNo,
    section: body.section === undefined ? existing.section : body.section,
    description: body.description === undefined ? existing.description : body.description,
    unit: body.unit === undefined ? existing.unit : body.unit,
    contractQty: body.contractQty === undefined ? existing.contract_qty : body.contractQty,
    rate: body.rate === undefined ? existing.rate : body.rate,
    variationId: existing.variation_id
  });

  try {
    const result = await db.query(
      `UPDATE boq_items
          SET item_no = $3, section = $4, description = $5, unit = $6,
              contract_qty = $7, rate = $8, updated_at = CURRENT_TIMESTAMP
        WHERE id = $1 AND project_id = $2
        RETURNING *`,
      [itemId, projectId, merged.itemNo, merged.section, merged.description, merged.unit,
        merged.contractQty, merged.rate]
    );
    const saved = itemFromRow(result.rows[0]);
    const certified = await db.query(
      `SELECT COALESCE(SUM(l.period_qty), 0) AS qty, COALESCE(SUM(l.amount_this_period), 0) AS amount
         FROM payment_certificate_lines l
         JOIN payment_certificates c ON c.id = l.certificate_id
        WHERE l.boq_item_id = $1 AND c.status IN ('approved', 'paid')`,
      [itemId]
    );
    saved.certifiedQty = toNumber(certified.rows[0].qty);
    saved.certifiedAmount = toNumber(certified.rows[0].amount);
    return saved;
  } catch (err) {
    if (err.code === '23505') {
      throw new CertificateError(409, 'Item ' + merged.itemNo + ' already exists in this BOQ.', 'duplicate_item_no');
    }
    throw err;
  }
}

async function deleteBoqItem(db, projectId, itemId) {
  const existing = await findItem(db, projectId, itemId);
  if (!existing) throw new CertificateError(404, 'BOQ item not found.', 'item_not_found');

  if (await lineIsCertified(db, projectId, itemId)) {
    throw new CertificateError(409,
      'Item ' + existing.item_no + ' is on a certificate and cannot be deleted. Set it to cancelled instead.',
      'item_certified');
  }
  const measured = await db.query('SELECT 1 FROM boq_measurements WHERE boq_item_id = $1 LIMIT 1', [itemId]);
  if (measured.rows.length > 0) {
    throw new CertificateError(409,
      'Item ' + existing.item_no + ' has measurements against it. Set it to cancelled instead of deleting it.',
      'item_measured');
  }

  await db.query('DELETE FROM boq_items WHERE id = $1 AND project_id = $2', [itemId, projectId]);
  return true;
}

// ==================== MEASUREMENTS ====================
// The input to a certificate: a period quantity against one BOQ line. Quantities are never
// cumulative, so a mistake is fixed by recording a negative row with a note rather than editing
// history - that is why delete is not offered, and why a negative row must say why.

const MAX_MEASUREMENT_QTY = 1e12;
const MEASUREMENT_SOURCES = ['manual', 'bim', 'cut_fill', 'import'];

const dateOut = value => (value ? new Date(value).toISOString().slice(0, 10) : null);

function measurementFromRow(row) {
  return {
    id: row.id,
    boqItemId: row.boq_item_id,
    itemNo: row.item_no,
    description: row.description,
    unit: row.unit,
    periodStart: dateOut(row.period_start),
    periodEnd: dateOut(row.period_end),
    qty: toQty(row.qty),
    note: row.note || null,
    evidenceUrl: row.evidence_url || null,
    source: row.source,
    measuredBy: row.measured_by === null || row.measured_by === undefined ? null : row.measured_by,
    measuredAt: row.measured_at || null,
    certificateId: row.certificate_id === null || row.certificate_id === undefined
      ? null : row.certificate_id,
    certificateNo: row.certificate_no === undefined || row.certificate_no === null
      ? null : row.certificate_no,
    earthworkCalculationId: row.earthwork_calculation_id === undefined || row.earthwork_calculation_id === null
      ? null : Number(row.earthwork_calculation_id)
  };
}

function validateMeasurement(body) {
  const boqItemId = Number(body.boqItemId);
  if (!Number.isInteger(boqItemId) || boqItemId <= 0) {
    throw new CertificateError(400, 'A measurement needs the BOQ item it measures (boqItemId).',
      'invalid_measurement');
  }

  const periodStart = toDateOnly(body.periodStart);
  const periodEnd = toDateOnly(body.periodEnd);
  if (!periodStart || !periodEnd) {
    throw new CertificateError(400,
      'A measurement needs a period start and end date (YYYY-MM-DD).', 'invalid_measurement');
  }
  if (periodEnd < periodStart) {
    throw new CertificateError(400, 'The period end cannot be before the period start.',
      'invalid_measurement');
  }

  const rawQty = toNumber(body.qty, NaN);
  if (!Number.isFinite(rawQty) || Math.abs(rawQty) > MAX_MEASUREMENT_QTY) {
    throw new CertificateError(400, 'The measured quantity must be a number.', 'invalid_measurement');
  }
  const qty = toQty(rawQty);
  if (qty === 0) {
    throw new CertificateError(400,
      'A measurement cannot be zero: it would not value any work. Remove the row instead.',
      'invalid_measurement');
  }

  const note = body.note === undefined || body.note === null
    ? null : (String(body.note).trim().slice(0, MAX_TEXT) || null);
  if (qty < 0 && !note) {
    throw new CertificateError(400,
      'A negative measurement is a correction, so it must say why in the note.',
      'invalid_measurement');
  }

  const source = body.source === undefined || body.source === null
    ? 'manual' : String(body.source).trim().toLowerCase();
  if (!MEASUREMENT_SOURCES.includes(source)) {
    throw new CertificateError(400,
      'The source must be one of ' + MEASUREMENT_SOURCES.join(', ') + '.', 'invalid_measurement');
  }

  return {
    boqItemId,
    periodStart,
    periodEnd,
    qty,
    note,
    source,
    evidenceUrl: body.evidenceUrl === undefined || body.evidenceUrl === null
      ? null : String(body.evidenceUrl).trim().slice(0, 1000)
  };
}

/**
 * Records what was measured. The line must be live and, if it is a variation line, approved -
 * otherwise the work could never appear on a certificate and the row would sit unclaimed forever.
 */
async function createMeasurement({ db, projectId, body, userId, audit, req }) {
  const measurement = validateMeasurement(body || {});

  const found = await db.query(
    `SELECT i.*, v.status AS variation_status
       FROM boq_items i
       LEFT JOIN boq_variations v ON v.id = i.variation_id
      WHERE i.id = $1 AND i.project_id = $2`,
    [measurement.boqItemId, projectId]
  );
  const item = found.rows[0];
  if (!item) {
    throw new CertificateError(404, 'That BOQ item is not in this project.', 'item_not_found');
  }
  if (item.status === 'cancelled') {
    throw new CertificateError(409,
      'Item ' + item.item_no + ' is cancelled, so it cannot be measured.', 'item_cancelled');
  }
  if (item.variation_id !== null && item.variation_status !== 'approved') {
    throw new CertificateError(409,
      'Item ' + item.item_no + ' is on a variation that is not approved, so its work cannot be ' +
      'certified yet.', 'variation_not_approved');
  }

  // Optional earthwork evidence link: the measurement and its link are written in one
  // transaction. The calculation never changes the quantity or certifies anything.
  const hasEarthworkLink = body && body.earthworkCalculationId !== undefined
    && body.earthworkCalculationId !== null && body.earthworkCalculationId !== '';
  if (hasEarthworkLink) {
    const linked = await createLinkedMeasurement({
      db,
      projectId,
      measurement,
      item,
      body,
      userId,
      audit,
      req
    });
    return measurementFromRow({
      ...linked.row,
      item_no: item.item_no,
      description: item.description,
      unit: item.unit
    });
  }

  const inserted = await db.query(
    `INSERT INTO boq_measurements
       (boq_item_id, project_id, period_start, period_end, qty, note, evidence_url, source, measured_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING *`,
    [measurement.boqItemId, projectId, measurement.periodStart, measurement.periodEnd,
      measurement.qty, measurement.note, measurement.evidenceUrl, measurement.source, userId || null]
  );

  return measurementFromRow({
    ...inserted.rows[0],
    item_no: item.item_no,
    description: item.description,
    unit: item.unit
  });
}

/**
 * The measurement register, newest period first, with what is still unclaimed per line - the
 * number that tells a quantity surveyor what the next certificate will actually pick up.
 */
async function listMeasurements(db, projectId, filters = {}) {
  const where = ['m.project_id = $1'];
  const values = [projectId];

  if (filters.boqItemId !== undefined && filters.boqItemId !== null && filters.boqItemId !== '') {
    const itemId = Number(filters.boqItemId);
    if (!Number.isInteger(itemId) || itemId <= 0) {
      throw new CertificateError(400, 'boqItemId must be a BOQ item id.', 'invalid_filter');
    }
    values.push(itemId);
    where.push('m.boq_item_id = $' + values.length);
  }

  if (filters.from) {
    const from = toDateOnly(filters.from);
    if (!from) throw new CertificateError(400, 'from must be a date (YYYY-MM-DD).', 'invalid_filter');
    values.push(from);
    where.push('m.period_end >= $' + values.length);
  }

  if (filters.to) {
    const to = toDateOnly(filters.to);
    if (!to) throw new CertificateError(400, 'to must be a date (YYYY-MM-DD).', 'invalid_filter');
    values.push(to);
    where.push('m.period_end <= $' + values.length);
  }

  if (filters.unclaimed === true || filters.unclaimed === 'true' || filters.unclaimed === '1') {
    where.push('m.certificate_id IS NULL');
  }

  const result = await db.query(
    `SELECT m.*, i.item_no, i.description, i.unit, c.certificate_no
       FROM boq_measurements m
       JOIN boq_items i ON i.id = m.boq_item_id
       LEFT JOIN payment_certificates c ON c.id = m.certificate_id
      WHERE ${where.join(' AND ')}
      ORDER BY m.period_end DESC, i.item_no, m.id DESC
      LIMIT 1000`,
    values
  );

  const unclaimed = await db.query(
    `SELECT i.id AS boq_item_id, i.item_no, i.unit,
            SUM(m.qty) AS unclaimed_qty, COUNT(*)::int AS measurement_count
       FROM boq_measurements m
       JOIN boq_items i ON i.id = m.boq_item_id
      WHERE m.project_id = $1 AND m.certificate_id IS NULL
      GROUP BY i.id, i.item_no, i.unit
      ORDER BY i.item_no`,
    [projectId]
  );

  const items = result.rows.map(measurementFromRow);

  // Variance shown next to a measurement is read from its active earthwork link. Wrapped so a
  // database that has not run the earthwork migration yet still lists measurements as before.
  try {
    const linkRows = await db.query(
      `SELECT l.id AS link_id, l.measurement_id, l.calculation_id, l.variance_pct, l.variance_qty,
              l.status, l.threshold_exceeded, c.version_no
         FROM earthwork_calculation_links l
         JOIN earthwork_calculations c ON c.id = l.calculation_id
        WHERE l.project_id = $1 AND l.measurement_id IS NOT NULL AND l.status <> 'void'`,
      [projectId]
    );
    const byMeasurement = new Map(linkRows.rows.map(row => [Number(row.measurement_id), row]));
    items.forEach(item => {
      const link = byMeasurement.get(Number(item.id));
      if (!link) return;
      item.earthworkLinkId = Number(link.link_id);
      item.earthworkCalculationId = item.earthworkCalculationId || Number(link.calculation_id);
      item.earthworkCalculationVersion = Number(link.version_no);
      item.earthworkVariancePct = link.variance_pct === null ? null : Number(link.variance_pct);
      item.earthworkVarianceQty = link.variance_qty === null ? null : Number(link.variance_qty);
      item.earthworkLinkStatus = link.status;
      item.earthworkThresholdExceeded = Boolean(link.threshold_exceeded);
    });
  } catch (err) {
    if (err.code !== '42P01') throw err;
  }

  return {
    items,
    count: items.length,
    unclaimed: unclaimed.rows.map(row => ({
      boqItemId: row.boq_item_id,
      itemNo: row.item_no,
      unit: row.unit,
      qty: toQty(row.unclaimed_qty),
      measurements: row.measurement_count
    }))
  };
}

// ==================== CERTIFICATES ====================

const toDateOnly = value => {
  if (!value) return null;
  const text = String(value).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const date = new Date(text + 'T00:00:00Z');
  return Number.isNaN(date.getTime()) ? null : text;
};

async function heldTotals(db, projectId) {
  const result = await db.query(
    `SELECT COALESCE(SUM(retention_amount), 0)  AS retention,
            COALESCE(SUM(advance_recovered), 0) AS advance,
            COALESCE(SUM(gross_amount), 0)      AS gross
       FROM payment_certificates
      WHERE project_id = $1 AND status IN ('approved', 'paid')`,
    [projectId]
  );
  return {
    heldRetention: toNumber(result.rows[0].retention),
    recoveredAdvance: toNumber(result.rows[0].advance),
    cumulativeGross: toNumber(result.rows[0].gross)
  };
}

/**
 * Rebuilds a draft certificate from the measurements nobody has claimed yet, inside its period.
 *
 * Everything happens in one transaction and the certificate row is locked first, so two clicks on
 * "recalculate" cannot both claim the same measurement.
 */
async function recalculate({ db, projectId, certificateId }) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');

    const certResult = await client.query(
      'SELECT * FROM payment_certificates WHERE id = $1 AND project_id = $2 FOR UPDATE',
      [certificateId, projectId]
    );
    const certificate = certResult.rows[0];
    if (!certificate) throw new CertificateError(404, 'Certificate not found.', 'certificate_not_found');
    if (certificate.status !== 'draft') {
      throw new CertificateError(409,
        'Certificate ' + certificate.certificate_no + ' is ' + certificate.status + ' and can no longer be recalculated.',
        'certificate_locked');
    }

    const rows = await client.query(
      `WITH measured AS (
         SELECT m.boq_item_id, SUM(m.qty) AS qty
           FROM boq_measurements m
          WHERE m.project_id = $1
            AND (m.certificate_id IS NULL OR m.certificate_id = $4)
            AND m.period_end >= $2 AND m.period_end <= $3
          GROUP BY m.boq_item_id
       ), prior AS (
         SELECT l.boq_item_id,
                SUM(l.period_qty)         AS qty,
                SUM(l.amount_this_period) AS amount
           FROM payment_certificate_lines l
           JOIN payment_certificates c ON c.id = l.certificate_id
          WHERE c.project_id = $1 AND c.status IN ('approved', 'paid')
          GROUP BY l.boq_item_id
       )
       SELECT i.id, i.item_no, i.description, i.unit, i.rate, i.contract_qty,
              COALESCE(pr.qty, 0)    AS previous_qty,
              COALESCE(pr.amount, 0) AS previous_amount,
              COALESCE(md.qty, 0)    AS period_qty
         FROM boq_items i
         JOIN measured md ON md.boq_item_id = i.id
         LEFT JOIN prior pr ON pr.boq_item_id = i.id
         LEFT JOIN boq_variations v ON v.id = i.variation_id
        WHERE i.project_id = $1
          AND i.status = 'active'
          AND (i.variation_id IS NULL OR v.status = 'approved')
        ORDER BY i.section NULLS FIRST, i.item_no, i.id`,
      [projectId, certificate.period_start, certificate.period_end, certificateId]
    );

    const lines = rows.rows.map(row => {
      const money = valueLine({
        rate: row.rate,
        previousQty: row.previous_qty,
        periodQty: row.period_qty,
        previousAmount: row.previous_amount
      });
      return {
        boqItemId: row.id,
        itemNo: row.item_no,
        description: row.description,
        unit: row.unit,
        rate: round2(row.rate),
        contractQty: toNumber(row.contract_qty),
        previousQty: toQty(row.previous_qty),
        periodQty: toQty(row.period_qty),
        previousAmount: round2(row.previous_amount),
        ...money
      };
    });

    const held = await heldTotals(client, projectId);
    const projectTerms = await ensureTerms(client, projectId);
    // The percentages are the certificate's own frozen copies; the advance balance and the VAT
    // basis stay live project settings, because neither is a rate the certificate fixed.
    const certificateTerms = {
      retentionPercent: toNumber(certificate.retention_percent),
      retentionCapAmount: certificate.retention_cap_amount === null
        ? null : toNumber(certificate.retention_cap_amount),
      advanceAmount: projectTerms.advanceAmount,
      advanceRecoveryPercent: toNumber(certificate.advance_recovery_percent),
      vatPercent: toNumber(certificate.vat_percent),
      vatOnGross: projectTerms.vatOnGross,
      withholdingPercent: toNumber(certificate.withholding_percent)
    };
    const computed = computeCertificate({
      lines,
      terms: certificateTerms,
      heldRetention: held.heldRetention,
      recoveredAdvance: held.recoveredAdvance,
      cumulativeGrossBefore: held.cumulativeGross,
      otherDeductions: toNumber(certificate.other_deductions)
    });

    await client.query('DELETE FROM payment_certificate_lines WHERE certificate_id = $1', [certificateId]);

    if (computed.lines.length > 0) {
      const columns = 14;
      const values = [];
      const placeholders = computed.lines.map((line, index) => {
        const base = index * columns;
        values.push(
          certificateId, line.boqItemId, line.itemNo, line.description, line.unit, line.rate,
          line.contractQty, line.previousQty, line.periodQty, line.cumulativeQty,
          line.previousAmount, line.amountThisPeriod, line.cumulativeAmount, index
        );
        return '(' + Array.from({ length: columns }, (_, offset) => '$' + (base + offset + 1)).join(', ') + ')';
      });

      await client.query(
        `INSERT INTO payment_certificate_lines
           (certificate_id, boq_item_id, item_no, description, unit, rate, contract_qty,
            previous_qty, period_qty, cumulative_qty, previous_amount, amount_this_period,
            cumulative_amount, position)
         VALUES ${placeholders.join(', ')}`,
        values
      );

      // Claim the measurements this certificate now accounts for. Only unclaimed rows are taken,
      // so a quantity cannot end up on two certificates; certificates may not overlap periods,
      // which is what keeps a second certificate from re-valuing the same work.
      await client.query(
        `UPDATE boq_measurements
            SET certificate_id = $1
          WHERE project_id = $2
            AND certificate_id IS NULL
            AND period_end >= $3 AND period_end <= $4
            AND boq_item_id = ANY($5::int[])`,
        [certificateId, projectId, certificate.period_start, certificate.period_end,
          computed.lines.map(line => line.boqItemId)]
      );
    }

    const updated = await client.query(
      `UPDATE payment_certificates
          SET gross_amount = $3, retention_amount = $4, advance_recovered = $5,
              vat_amount = $6, withholding_amount = $7, net_payable = $8, cumulative_gross = $9
        WHERE id = $1 AND project_id = $2
        RETURNING *`,
      [certificateId, projectId, computed.gross, computed.retention, computed.advance,
        computed.vat, computed.withholding, computed.net, computed.cumulativeGross]
    );

    await client.query('COMMIT');

    return {
      certificate: certificateFromRow(updated.rows[0]),
      lines: computed.lines.map(line => ({ ...line })),
      warnings: certificateWarnings({
        lines: computed.lines,
        terms: certificateTerms,
        heldRetention: held.heldRetention,
        recoveredAdvance: held.recoveredAdvance
      })
    };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) { /* the original error wins */ }
    throw err;
  } finally {
    client.release();
  }
}

function certificateFromRow(row) {
  return {
    id: row.id,
    certificateNo: row.certificate_no,
    kind: row.kind,
    periodStart: row.period_start ? new Date(row.period_start).toISOString().slice(0, 10) : null,
    periodEnd: row.period_end ? new Date(row.period_end).toISOString().slice(0, 10) : null,
    status: row.status,
    retentionPercent: toNumber(row.retention_percent),
    retentionCapAmount: row.retention_cap_amount === null ? null : toNumber(row.retention_cap_amount),
    advanceRecoveryPercent: toNumber(row.advance_recovery_percent),
    vatPercent: toNumber(row.vat_percent),
    withholdingPercent: toNumber(row.withholding_percent),
    grossAmount: toNumber(row.gross_amount),
    retentionAmount: toNumber(row.retention_amount),
    advanceRecovered: toNumber(row.advance_recovered),
    vatAmount: toNumber(row.vat_amount),
    withholdingAmount: toNumber(row.withholding_amount),
    otherDeductions: toNumber(row.other_deductions),
    netPayable: toNumber(row.net_payable),
    cumulativeGross: toNumber(row.cumulative_gross),
    notes: row.notes || null,
    rejectedReason: row.rejected_reason || null,
    createdAt: row.created_at || null,
    submittedAt: row.submitted_at || null,
    approvedAt: row.approved_at || null,
    paidAt: row.paid_at || null,
    lockedAt: row.locked_at || null
  };
}

/**
 * A draft certificate for a period. The terms are copied onto the header here, once, so a later
 * change to the contract terms cannot rewrite a certificate that has already been signed.
 */
async function createCertificate({ db, projectId, periodStart, periodEnd, userId, kind = 'interim' }) {
  const start = toDateOnly(periodStart);
  const end = toDateOnly(periodEnd);
  if (!start || !end) {
    throw new CertificateError(400, 'A certificate needs a period start and end date (YYYY-MM-DD).', 'invalid_period');
  }
  if (end < start) {
    throw new CertificateError(400, 'The period end cannot be before the period start.', 'invalid_period');
  }
  if (!['interim', 'retention_release', 'final'].includes(kind)) {
    throw new CertificateError(400, 'Unknown certificate kind.', 'invalid_kind');
  }

  const client = await db.connect();
  let createdId;
  try {
    await client.query('BEGIN');

    const terms = await ensureTerms(client, projectId);

    // Two certificates may not claim the same period: that would certify the same work twice.
    const overlap = await client.query(
      `SELECT certificate_no, period_start, period_end
         FROM payment_certificates
        WHERE project_id = $1 AND status <> 'rejected'
          AND period_start <= $3 AND period_end >= $2
        LIMIT 1`,
      [projectId, start, end]
    );
    if (overlap.rows[0]) {
      await client.query('ROLLBACK');
      throw new CertificateError(409,
        'Certificate ' + overlap.rows[0].certificate_no + ' already covers ' +
        new Date(overlap.rows[0].period_start).toISOString().slice(0, 10) + ' to ' +
        new Date(overlap.rows[0].period_end).toISOString().slice(0, 10) + '.',
        'period_overlap');
    }

    const next = await client.query(
      'SELECT COALESCE(MAX(certificate_no), 0) + 1 AS next FROM payment_certificates WHERE project_id = $1',
      [projectId]
    );

    const inserted = await client.query(
      `INSERT INTO payment_certificates
         (project_id, certificate_no, kind, period_start, period_end, status,
          retention_percent, retention_cap_amount, advance_recovery_percent, vat_percent,
          withholding_percent, created_by)
       VALUES ($1, $2, $3, $4, $5, 'draft', $6, $7, $8, $9, $10, $11)
       RETURNING id`,
      [projectId, next.rows[0].next, kind, start, end, terms.retentionPercent,
        terms.retentionCapAmount, terms.advanceRecoveryPercent, terms.vatPercent,
        terms.withholdingPercent, userId || null]
    );
    createdId = inserted.rows[0].id;
    await client.query('COMMIT');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) { /* the original error wins */ }
    throw err;
  } finally {
    client.release();
  }

  // Then value it from the unclaimed measurements in the period.
  const priced = await recalculate({ db, projectId, certificateId: createdId });
  const full = await getCertificate({ db, projectId, certificateId: createdId });
  return { ...full, warnings: priced.warnings };
}

const lineFromRow = row => ({
  id: row.id,
  boqItemId: row.boq_item_id,
  itemNo: row.item_no,
  description: row.description,
  unit: row.unit,
  rate: round2(row.rate),
  contractQty: toNumber(row.contract_qty),
  previousQty: toQty(row.previous_qty),
  periodQty: toQty(row.period_qty),
  cumulativeQty: toQty(row.cumulative_qty),
  previousAmount: round2(row.previous_amount),
  amountThisPeriod: round2(row.amount_this_period),
  cumulativeAmount: round2(row.cumulative_amount)
});

/**
 * The reconciliation from design note 6: the sum of every line's this-period amount across
 * approved certificates plus this one must equal the sum of their cumulative amounts. A mismatch
 * means a line was re-priced or a certificate rejected after approval.
 */
async function reconcile(db, projectId, certificateId) {
  // Per BOQ line: everything certified so far must equal that line's cumulative value on the most
  // recent certificate. Summing cumulative amounts across certificates would count earlier work
  // once per certificate, so only the latest line per item is used.
  const result = await db.query(
    `WITH included AS (
       SELECT l.boq_item_id, l.amount_this_period, l.cumulative_amount, c.certificate_no
         FROM payment_certificate_lines l
         JOIN payment_certificates c ON c.id = l.certificate_id
        WHERE c.project_id = $1
          AND (c.status IN ('approved', 'paid') OR c.id = $2)
     ), per_item AS (
       SELECT boq_item_id, SUM(amount_this_period) AS period_total
         FROM included GROUP BY boq_item_id
     ), latest AS (
       SELECT DISTINCT ON (boq_item_id) boq_item_id, cumulative_amount
         FROM included
        ORDER BY boq_item_id, certificate_no DESC
     )
     SELECT COALESCE((SELECT SUM(period_total) FROM per_item), 0)        AS period_total,
            COALESCE((SELECT SUM(cumulative_amount) FROM latest), 0)     AS cumulative_total`,
    [projectId, certificateId]
  );
  const periodTotal = round2(result.rows[0].period_total);
  const cumulativeTotal = round2(result.rows[0].cumulative_total);
  return {
    linesSum: periodTotal,
    cumulativeSum: cumulativeTotal,
    ok: Math.abs(periodTotal - cumulativeTotal) < 0.01
  };
}

async function getCertificate({ db, projectId, certificateId }) {
  const header = await db.query(
    'SELECT * FROM payment_certificates WHERE id = $1 AND project_id = $2',
    [certificateId, projectId]
  );
  const row = header.rows[0];
  if (!row) return null;

  const lines = await db.query(
    'SELECT * FROM payment_certificate_lines WHERE certificate_id = $1 ORDER BY position, id',
    [certificateId]
  );

  return {
    certificate: certificateFromRow(row),
    lines: lines.rows.map(lineFromRow),
    reconciliation: await reconcile(db, projectId, certificateId)
  };
}

// ==================== STATUS ====================

/**
 * The life of a certificate: draft -> submitted -> approved -> paid, with rejected as the way back
 * out of submitted.
 *
 * Why the steps exist at all: a draft is working paper, so it can be recalculated freely. Submitting
 * locks it and hands it over. Approval is what makes it count as certified work - it is the moment
 * retention and advance balances move - so it is refused unless the lines reconcile and the caller
 * is an administrator. Rejection releases its measurements, otherwise a rejected certificate would
 * strand the very work it was drawn up for. Payment records the money received.
 *
 * Separation of duties (a different person approving) is deliberately not enforced here: a project
 * is reachable only by its owner today, so refusing self-approval would make approval impossible.
 * When projects can be shared, the check belongs next to the ownership test in this file.
 */
const CERTIFICATE_STEPS = {
  submit: { from: ['draft'], to: 'submitted', verb: 'submitted' },
  approve: { from: ['submitted'], to: 'approved', verb: 'approved' },
  reject: { from: ['submitted'], to: 'rejected', verb: 'rejected' },
  pay: { from: ['approved'], to: 'paid', verb: 'marked as paid' }
};

async function moveCertificate({ db, projectId, certificateId, step, userId, reason }) {
  const rule = CERTIFICATE_STEPS[step];
  if (!rule) throw new CertificateError(400, 'Unknown certificate step: ' + step + '.', 'invalid_step');

  const client = await db.connect();
  try {
    await client.query('BEGIN');

    const found = await client.query(
      'SELECT * FROM payment_certificates WHERE id = $1 AND project_id = $2 FOR UPDATE',
      [certificateId, projectId]
    );
    const row = found.rows[0];
    if (!row) throw new CertificateError(404, 'Certificate not found.', 'certificate_not_found');

    const label = 'Certificate ' + row.certificate_no;
    if (!rule.from.includes(row.status)) {
      throw new CertificateError(409,
        label + ' is ' + row.status + ' and can no longer be ' + rule.verb + '.',
        'invalid_transition', { status: row.status });
    }

    if (step === 'submit') {
      const counted = await client.query(
        'SELECT COUNT(*)::int AS n FROM payment_certificate_lines WHERE certificate_id = $1',
        [certificateId]
      );
      if (counted.rows[0].n === 0) {
        throw new CertificateError(409,
          label + ' values nothing yet. Measure the work for its period, recalculate it, then submit.',
          'empty_certificate');
      }
    }

    if (step === 'approve') {
      const check = await reconcile(client, projectId, certificateId);
      if (!check.ok) {
        throw new CertificateError(409,
          label + ' does not reconcile: its lines add up to ' + round2(check.linesSum) +
          ' against ' + round2(check.cumulativeSum) + ' certified so far. Recalculate it before approving.',
          'reconcile_failed', check);
      }
    }

    if (step === 'submit') {
      await client.query(
        `UPDATE payment_certificates
            SET status = 'submitted', submitted_at = CURRENT_TIMESTAMP, locked_at = CURRENT_TIMESTAMP
          WHERE id = $1 AND project_id = $2`,
        [certificateId, projectId]
      );
    } else if (step === 'approve') {
      await client.query(
        `UPDATE payment_certificates
            SET status = 'approved', approved_at = CURRENT_TIMESTAMP, approved_by = $3
          WHERE id = $1 AND project_id = $2`,
        [certificateId, projectId, userId || null]
      );
    } else if (step === 'reject') {
      const why = String(reason || '').trim();
      if (!why) throw new CertificateError(400, 'A rejection has to say why.', 'reason_required');
      // Hand the measured work back, so a corrected certificate can certify it.
      await client.query('UPDATE boq_measurements SET certificate_id = NULL WHERE certificate_id = $1', [certificateId]);
      await client.query(
        `UPDATE payment_certificates SET status = 'rejected', rejected_reason = $3
          WHERE id = $1 AND project_id = $2`,
        [certificateId, projectId, why.slice(0, MAX_TEXT)]
      );
    } else if (step === 'pay') {
      await client.query(
        `UPDATE payment_certificates SET status = 'paid', paid_at = CURRENT_TIMESTAMP
          WHERE id = $1 AND project_id = $2`,
        [certificateId, projectId]
      );
      await client.query(
        `INSERT INTO certificate_payments (certificate_id, amount, paid_on, reference, recorded_by)
         VALUES ($1, $2, CURRENT_DATE, $3, $4)`,
        [certificateId, row.net_payable, label, userId || null]
      );
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  return getCertificate({ db, projectId, certificateId });
}

async function listCertificates(db, projectId) {
  const result = await db.query(
    `SELECT id, certificate_no, kind, period_start, period_end, status, gross_amount,
            retention_amount, advance_recovered, vat_amount, withholding_amount, net_payable,
            cumulative_gross, created_at, approved_at, paid_at
       FROM payment_certificates
      WHERE project_id = $1
      ORDER BY certificate_no DESC`,
    [projectId]
  );
  return result.rows.map(row => ({
    id: row.id,
    certificateNo: row.certificate_no,
    kind: row.kind,
    periodStart: new Date(row.period_start).toISOString().slice(0, 10),
    periodEnd: new Date(row.period_end).toISOString().slice(0, 10),
    status: row.status,
    grossAmount: round2(row.gross_amount),
    retentionAmount: round2(row.retention_amount),
    advanceRecovered: round2(row.advance_recovered),
    vatAmount: round2(row.vat_amount),
    withholdingAmount: round2(row.withholding_amount),
    netPayable: round2(row.net_payable),
    cumulativeGross: round2(row.cumulative_gross),
    createdAt: row.created_at || null,
    approvedAt: row.approved_at || null,
    paidAt: row.paid_at || null
  }));
}

// ==================== ROUTES ====================

function createPaymentCertificatesModule({ app, pool, verifyToken, requireProjectAccess, requireAdmin, serverError, audit }) {
  const guardAdmin = requireAdmin || ((req, res, next) => {
    if (req.userRole !== 'admin') {
      return res.status(403).json({ error: 'Only an administrator can change contract money.', code: 'insufficient_role' });
    }
    next();
  });

  const projectAccess = req => req.params.projectId;

  const auditEvent = async (req, event) => {
    if (!audit || !audit.record) return;
    try {
      await audit.record(pool, { ...event, req });
    } catch (err) {
      // A certificate is not lost because its audit line failed; the request still succeeds.
      console.error('[payment-certificates] audit write failed:', err && err.message);
    }
  };

  const fail = (res, err) => {
    if (err instanceof CertificateError) {
      return res.status(err.status).json({
        error: err.message,
        code: err.code,
        ...(err.details ? { details: err.details } : {})
      });
    }
    // Earthwork link errors come from the shared link service (unit mismatch, threshold,
    // explanation required). Their details are returned at the top level.
    if (err && err.name === 'EarthworkError') {
      return res.status(err.status).json({
        error: err.message,
        ...(err.code ? { code: err.code } : {}),
        ...(err.details || {})
      });
    }
    return serverError(res, 'payment certificates', err);
  };

  // ---- Contract terms -------------------------------------------------------
  app.get('/api/projects/:projectId/contract-terms', verifyToken, requireProjectAccess(projectAccess), async (req, res) => {
    try {
      const projectId = Number(req.params.projectId);
      const terms = await ensureTerms(pool, projectId);
      res.json({ ...terms, contractSum: await contractSum(pool, projectId) });
    } catch (err) {
      fail(res, err);
    }
  });

  app.put('/api/projects/:projectId/contract-terms', verifyToken, requireProjectAccess(projectAccess), guardAdmin, async (req, res) => {
    try {
      const projectId = Number(req.params.projectId);
      const terms = await saveTerms(pool, projectId, { ...req.body, updatedBy: req.userId });
      await auditEvent(req, {
        action: 'certificate.terms_updated',
        targetType: 'project',
        targetId: projectId,
        summary: 'Contract terms updated',
        detail: terms
      });
      res.json(terms);
    } catch (err) {
      fail(res, err);
    }
  });

  // ---- BOQ ------------------------------------------------------------------
  app.get('/api/projects/:projectId/boq', verifyToken, requireProjectAccess(projectAccess), async (req, res) => {
    try {
      res.json(await listBoq(pool, Number(req.params.projectId)));
    } catch (err) {
      fail(res, err);
    }
  });

  app.post('/api/projects/:projectId/boq/items', verifyToken, requireProjectAccess(projectAccess), guardAdmin, async (req, res) => {
    try {
      const projectId = Number(req.params.projectId);
      const item = await createBoqItem(pool, projectId, req.body);
      // The contract sum is derived, so refresh the cached copy the moment a line exists.
      await saveTerms(pool, projectId, { ...(await ensureTerms(pool, projectId)), updatedBy: req.userId });
      await auditEvent(req, {
        action: 'certificate.boq_item_added',
        targetType: 'project',
        targetId: projectId,
        summary: 'BOQ item ' + item.itemNo + ' added',
        detail: { itemNo: item.itemNo, unit: item.unit, contractQty: item.contractQty, rate: item.rate }
      });
      res.status(201).json(item);
    } catch (err) {
      fail(res, err);
    }
  });

  app.post('/api/projects/:projectId/boq/import', verifyToken, requireProjectAccess(projectAccess), guardAdmin, async (req, res) => {
    try {
      const projectId = Number(req.params.projectId);
      const result = await importBoqItems({
        db: pool,
        projectId,
        items: req.body && req.body.items
      });
      // The contract sum is cached on the terms row, so refresh it the moment the lines exist.
      const terms = await saveTerms(pool, projectId, {
        ...(await ensureTerms(pool, projectId)),
        updatedBy: req.userId
      });
      await auditEvent(req, {
        action: 'certificate.boq_imported',
        targetType: 'project',
        targetId: projectId,
        summary: result.imported + ' BOQ lines imported',
        detail: { imported: result.imported, contractSum: terms.contractSum }
      });
      res.status(201).json({ ...result, contractSum: terms.contractSum });
    } catch (err) {
      fail(res, err);
    }
  });

  app.patch('/api/projects/:projectId/boq/items/:itemId', verifyToken, requireProjectAccess(projectAccess), guardAdmin, async (req, res) => {
    try {
      const projectId = Number(req.params.projectId);
      const item = await updateBoqItem(pool, projectId, Number(req.params.itemId), req.body);
      await saveTerms(pool, projectId, { ...(await ensureTerms(pool, projectId)), updatedBy: req.userId });
      await auditEvent(req, {
        action: 'certificate.boq_item_updated',
        targetType: 'project',
        targetId: projectId,
        summary: 'BOQ item ' + item.itemNo + ' updated',
        detail: { itemNo: item.itemNo, contractQty: item.contractQty, rate: item.rate }
      });
      res.json(item);
    } catch (err) {
      fail(res, err);
    }
  });

  app.delete('/api/projects/:projectId/boq/items/:itemId', verifyToken, requireProjectAccess(projectAccess), guardAdmin, async (req, res) => {
    try {
      const projectId = Number(req.params.projectId);
      await deleteBoqItem(pool, projectId, Number(req.params.itemId));
      await saveTerms(pool, projectId, { ...(await ensureTerms(pool, projectId)), updatedBy: req.userId });
      await auditEvent(req, {
        action: 'certificate.boq_item_deleted',
        targetType: 'project',
        targetId: projectId,
        summary: 'BOQ item ' + req.params.itemId + ' deleted'
      });
      res.json({ success: true });
    } catch (err) {
      fail(res, err);
    }
  });

  // ---- Measurements ---------------------------------------------------------
  app.get('/api/projects/:projectId/measurements', verifyToken, requireProjectAccess(projectAccess), async (req, res) => {
    try {
      const query = req.query || {};
      res.json(await listMeasurements(pool, Number(req.params.projectId), {
        boqItemId: query.boqItemId,
        from: query.from,
        to: query.to,
        unclaimed: query.unclaimed
      }));
    } catch (err) {
      fail(res, err);
    }
  });

  app.post('/api/projects/:projectId/measurements', verifyToken, requireProjectAccess(projectAccess), guardAdmin, async (req, res) => {
    try {
      const projectId = Number(req.params.projectId);
      const measurement = await createMeasurement({
        db: pool,
        projectId,
        body: req.body,
        userId: req.userId,
        audit,
        req
      });
      await auditEvent(req, {
        action: 'certificate.measurement_recorded',
        targetType: 'boq_item',
        targetId: measurement.boqItemId,
        projectId,
        summary: 'Measured ' + measurement.qty + ' ' + measurement.unit +
          ' against item ' + measurement.itemNo + ' for ' +
          measurement.periodStart + ' to ' + measurement.periodEnd,
        detail: { qty: measurement.qty, note: measurement.note, source: measurement.source }
      });
      res.status(201).json(measurement);
    } catch (err) {
      fail(res, err);
    }
  });

  // ---- Certificates ---------------------------------------------------------
  app.get('/api/projects/:projectId/certificates', verifyToken, requireProjectAccess(projectAccess), async (req, res) => {
    try {
      res.json(await listCertificates(pool, Number(req.params.projectId)));
    } catch (err) {
      fail(res, err);
    }
  });

  app.post('/api/projects/:projectId/certificates', verifyToken, requireProjectAccess(projectAccess), guardAdmin, async (req, res) => {
    try {
      const projectId = Number(req.params.projectId);
      const result = await createCertificate({
        db: pool,
        projectId,
        periodStart: req.body.periodStart,
        periodEnd: req.body.periodEnd,
        kind: req.body.kind,
        userId: req.userId
      });
      await auditEvent(req, {
        action: 'certificate.created',
        targetType: 'certificate',
        targetId: result.certificate.id,
        projectId,
        summary: 'Certificate ' + result.certificate.certificateNo + ' drafted for ' +
          result.certificate.periodStart + ' to ' + result.certificate.periodEnd,
        detail: {
          gross: result.certificate.grossAmount,
          retention: result.certificate.retentionAmount,
          advance: result.certificate.advanceRecovered,
          vat: result.certificate.vatAmount,
          net: result.certificate.netPayable
        }
      });
      res.status(201).json(result);
    } catch (err) {
      fail(res, err);
    }
  });

  app.get('/api/projects/:projectId/certificates/:certificateId', verifyToken, requireProjectAccess(projectAccess), async (req, res) => {
    try {
      const result = await getCertificate({
        db: pool,
        projectId: Number(req.params.projectId),
        certificateId: Number(req.params.certificateId)
      });
      if (!result) return res.status(404).json({ error: 'Certificate not found.' });
      res.json(result);
    } catch (err) {
      fail(res, err);
    }
  });

  app.post('/api/projects/:projectId/certificates/:certificateId/recalculate', verifyToken, requireProjectAccess(projectAccess), guardAdmin, async (req, res) => {
    try {
      const projectId = Number(req.params.projectId);
      const certificateId = Number(req.params.certificateId);
      const result = await recalculate({ db: pool, projectId, certificateId });
      const full = await getCertificate({ db: pool, projectId, certificateId });
      await auditEvent(req, {
        action: 'certificate.recalculated',
        targetType: 'certificate',
        targetId: certificateId,
        projectId,
        summary: 'Certificate ' + result.certificate.certificateNo + ' recalculated',
        detail: { gross: result.certificate.grossAmount, net: result.certificate.netPayable }
      });
      res.json({ ...full, warnings: result.warnings });
    } catch (err) {
      fail(res, err);
    }
  });

  // ---- Status: submit, approve, reject, pay ---------------------------------
  const CERTIFICATE_SUMMARY = {
    submit: 'submitted for approval',
    approve: 'approved',
    reject: 'rejected',
    pay: 'marked as paid'
  };

  const transition = step => async (req, res) => {
    try {
      const projectId = Number(req.params.projectId);
      const certificateId = Number(req.params.certificateId);
      const result = await moveCertificate({
        db: pool,
        projectId,
        certificateId,
        step,
        userId: req.userId,
        reason: req.body && req.body.reason
      });
      await auditEvent(req, {
        action: 'certificate.' + step,
        targetType: 'certificate',
        targetId: certificateId,
        projectId,
        summary: 'Certificate ' + result.certificate.certificateNo + ' ' + CERTIFICATE_SUMMARY[step],
        detail: {
          status: result.certificate.status,
          net: result.certificate.netPayable,
          ...(step === 'reject' ? { reason: req.body && req.body.reason } : {})
        }
      });
      res.json(result);
    } catch (err) {
      fail(res, err);
    }
  };

  app.post('/api/projects/:projectId/certificates/:certificateId/submit', verifyToken, requireProjectAccess(projectAccess), guardAdmin, transition('submit'));
  app.post('/api/projects/:projectId/certificates/:certificateId/approve', verifyToken, requireProjectAccess(projectAccess), guardAdmin, transition('approve'));
  app.post('/api/projects/:projectId/certificates/:certificateId/reject', verifyToken, requireProjectAccess(projectAccess), guardAdmin, transition('reject'));
  app.post('/api/projects/:projectId/certificates/:certificateId/pay', verifyToken, requireProjectAccess(projectAccess), guardAdmin, transition('pay'));

  return {
    getTerms: (db, projectId) => ensureTerms(db, projectId),
    moveCertificate,
    saveTerms,
    listBoq,
    createBoqItem,
    importBoqItems,
    updateBoqItem,
    deleteBoqItem,
    createMeasurement,
    listMeasurements,
    createCertificate,
    recalculate,
    getCertificate,
    listCertificates,
    reconcile,
    valueLine,
    computeTotals,
    computeCertificate,
    certificateWarnings,
    CertificateError
  };
}

module.exports = {
  createPaymentCertificatesModule,
  // valuation
  valueLine,
  computeTotals,
  computeCertificate,
  certificateWarnings,
  // storage
  ensureTerms,
  saveTerms,
  contractSum,
  listBoq,
  createBoqItem,
  importBoqItems,
  updateBoqItem,
  deleteBoqItem,
  createMeasurement,
  listMeasurements,
  createCertificate,
  recalculate,
  moveCertificate,
  getCertificate,
  listCertificates,
  reconcile,
  CERTIFICATE_STEPS,
  // helpers worth testing on their own
  validateMeasurement,
  DEFAULT_TERMS,
  round2,
  CertificateError,
  MAX_ITEMS
};
