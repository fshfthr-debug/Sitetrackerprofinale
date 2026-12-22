'use strict';

/**
 * Persistent earthwork evidence: saved calculation records, versions, BOQ links and variance.
 *
 * One row in earthwork_calculations is one completed calculation version. Inputs, snapshots,
 * method, results and assumptions are never updated. A lineage (UUID) groups versions; the
 * current version is the highest non-voided version number (derived, never stored).
 *
 * A calculation is engineering evidence. A link records a variance decision against a BOQ item
 * and a measurement. Nothing here approves a measurement, changes a BOQ quantity or creates or
 * changes a payment certificate. Certification stays in the existing certificate workflow.
 *
 * Tables: database/migrations/2026-12-22-earthwork-calculations.sql.
 * The calculation arithmetic lives in backend/cut-fill.js and backend/terrain.js; this module
 * calls terrainEngine.computeCutFillForProject so both the old endpoint and a saved record run
 * exactly the same code.
 */

const crypto = require('crypto');

const CALCULATOR_VERSION = 'v1';
const METHOD = 'grid_cell_centre_v1';
const BASIS_KEYS = ['cut', 'fill', 'net'];
const BASIS_COLUMN = { cut: 'cut_volume_m3', fill: 'fill_volume_m3', net: 'net_volume_m3' };
const DEFAULT_MIN_VARIANCE_M3 = 0;
const DEFAULT_EXPLANATION_MIN_CHARS = 10;
const MAX_TEXT = 2000;
const MAX_MEASUREMENT_QTY = 1e12;

class EarthworkError extends Error {
  constructor(status, message, code, details) {
    super(message);
    this.name = 'EarthworkError';
    this.status = status;
    this.code = code || undefined;
    this.details = details || undefined;
  }
}

// ==================== NUMERIC AND TEXT HELPERS ====================

const toNumberOrNull = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

const roundTo = (value, digits) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const factor = 10 ** digits;
  return Math.round((n + Number.EPSILON) * factor) / factor;
};
const round2 = value => roundTo(value, 2);
const round3 = value => roundTo(value, 3);

const isoTime = value => (value ? new Date(value).toISOString() : null);
const cleanText = (value, max) => {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text ? text.slice(0, max) : null;
};

// ==================== PURE LOGIC ====================

/**
 * BOQ units that mean cubic metres. Anything else (m2, tonnes, kg, nr, ...) is refused: no
 * conversion factor is applied until an approved conversion table exists.
 */
function normaliseVolumeUnit(unit) {
  const raw = String(unit === undefined || unit === null ? '' : unit)
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '');
  if (['m3', 'm³', 'm^3', 'cu.m', 'cu.m.', 'cum', 'm3.'].includes(raw)) return 'm³';
  return null;
}

function basisVolume(row, basis) {
  const column = BASIS_COLUMN[basis];
  if (!column || !row) return null;
  const value = Number(row[column]);
  return Number.isFinite(value) ? value : null;
}

/**
 * Variance between a measured quantity and a calculated volume. Computed on the server only.
 *
 *   variance_qty = measured - calculated
 *   variance_pct = variance_qty / |calculated| * 100   (null when calculated = 0 and measured != 0)
 *
 * The threshold is exceeded when |variance_pct| > threshold_pct AND |variance_qty| > min_m3.
 * A null percentage with a non-zero measured quantity has no comparison basis; it is always
 * flagged as exceeded so it must be explained.
 */
function computeVariance({ calculatedQty, measuredQty, thresholdPct = 5, minVarianceM3 = 0 }) {
  const calc = round3(calculatedQty);
  const meas = round3(measuredQty);
  const varianceQty = round3(meas - calc);
  let variancePct;
  if (calc !== 0) variancePct = round2((varianceQty / Math.abs(calc)) * 100);
  else variancePct = meas === 0 ? 0 : null;

  const threshold = Number(thresholdPct);
  const minimum = Number(minVarianceM3);
  let thresholdExceeded;
  if (variancePct === null) thresholdExceeded = meas !== 0;
  else thresholdExceeded = Math.abs(variancePct) > threshold && Math.abs(varianceQty) > minimum;

  let classification;
  if (variancePct === null) classification = 'insufficient_basis';
  else if (!thresholdExceeded) classification = 'within_tolerance';
  else classification = varianceQty > 0 ? 'over_measurement' : 'under_measurement';

  return {
    calculatedQty: calc,
    measuredQty: meas,
    varianceQty,
    variancePct,
    thresholdPct: threshold,
    minVarianceM3: minimum,
    thresholdExceeded,
    classification
  };
}

/** Null when the explanation is acceptable, otherwise the message to show. */
function explanationProblem(explanation, minChars = DEFAULT_EXPLANATION_MIN_CHARS) {
  const text = typeof explanation === 'string' ? explanation.trim() : '';
  const minimum = Number.isFinite(Number(minChars)) ? Math.max(0, Number(minChars)) : DEFAULT_EXPLANATION_MIN_CHARS;
  if (!text) return 'The measured quantity differs from the calculated volume beyond the threshold, so an explanation is required.';
  if (text.length < minimum) return `The explanation must be at least ${minimum} characters.`;
  return null;
}

/** Deterministic JSON: object keys sorted, array order kept. */
function canonicalJson(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(Number(value.toFixed(6))) : 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
}

/** SHA-256 over the inputs that determine the volume: survey, design surface, polygon, method. */
function buildInputFingerprint(inputs) {
  return crypto.createHash('sha256').update(canonicalJson(inputs)).digest('hex');
}

/**
 * Version planning for one lineage.
 *   - no lineage yet                      -> create version 1
 *   - same fingerprint, no reason given   -> unchanged (re-submitting the same save is safe)
 *   - same fingerprint, explicit reason   -> new version (an explicitly requested version)
 *   - different inputs, short/no reason   -> reason_required
 *   - different inputs, reason given      -> new version superseding the current one
 */
function planVersion({ lineageId, currentVersion, reason, fingerprint }) {
  const cleanReason = typeof reason === 'string' ? reason.trim() : '';
  if (!lineageId || !currentVersion) {
    return { action: 'create', versionNo: 1, supersedesId: null, reason: cleanReason || null };
  }
  if (currentVersion.voided) {
    return { action: 'error', status: 409, code: 'calculation_voided', message: 'This calculation is voided. Save a new calculation instead of adding a version.' };
  }
  const same = currentVersion.fingerprint === fingerprint;
  if (same && !cleanReason) {
    return { action: 'unchanged', versionNo: currentVersion.versionNo };
  }
  if (cleanReason.length < 3) {
    return { action: 'error', status: 400, code: 'reason_required', message: 'A new calculation version needs a reason (at least 3 characters).' };
  }
  return {
    action: 'new_version',
    versionNo: currentVersion.versionNo + 1,
    supersedesId: currentVersion.id,
    reason: cleanReason
  };
}

/** Normalises a GeoJSON Polygon / MultiPolygon / Feature / FeatureCollection to a geometry. */
function normalisePolygon(geojson) {
  const numeric = value => {
    const n = Number(value);
    if (!Number.isFinite(n)) throw new EarthworkError(400, 'The polygon has a coordinate that is not a number.', 'invalid_polygon');
    return n;
  };
  const cleanRing = ring => {
    if (!Array.isArray(ring) || ring.length < 4) {
      throw new EarthworkError(400, 'A polygon ring needs at least four positions (first and last equal).', 'invalid_polygon');
    }
    const points = ring.map(point => {
      if (!Array.isArray(point) || point.length < 2) throw new EarthworkError(400, 'The polygon has an invalid position.', 'invalid_polygon');
      return [numeric(point[0]), numeric(point[1])];
    });
    const first = points[0];
    const last = points[points.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) points.push([first[0], first[1]]);
    return points;
  };
  const cleanPolygon = polygon => {
    if (!Array.isArray(polygon) || polygon.length === 0) throw new EarthworkError(400, 'The polygon has no rings.', 'invalid_polygon');
    return polygon.map(cleanRing);
  };
  const collect = geometry => {
    if (!geometry) return [];
    if (geometry.type === 'FeatureCollection') return (geometry.features || []).flatMap(feature => collect(feature && feature.geometry));
    if (geometry.type === 'Feature') return collect(geometry.geometry);
    if (geometry.type === 'Polygon') return [cleanPolygon(geometry.coordinates)];
    if (geometry.type === 'MultiPolygon') return (geometry.coordinates || []).map(cleanPolygon);
    throw new EarthworkError(400, 'polygon must be a GeoJSON Polygon or MultiPolygon (a Feature is accepted).', 'invalid_polygon');
  };
  const polygons = collect(geojson);
  if (polygons.length === 0) throw new EarthworkError(400, 'polygon is required: a GeoJSON Polygon or MultiPolygon (a Feature is accepted).', 'invalid_polygon');
  return polygons.length === 1
    ? { type: 'Polygon', coordinates: polygons[0] }
    : { type: 'MultiPolygon', coordinates: polygons };
}

function envThreshold() {
  const raw = process.env.EARTHWORK_VARIANCE_THRESHOLD_PCT;
  if (raw === undefined || raw === null || String(raw).trim() === '') return 5;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : 5;
}

function defaultSettings() {
  return {
    varianceThresholdPct: envThreshold(),
    minVarianceM3: DEFAULT_MIN_VARIANCE_M3,
    explanationMinChars: DEFAULT_EXPLANATION_MIN_CHARS,
    isDefault: true,
    updatedAt: null,
    updatedBy: null
  };
}

// ==================== ROW SHAPES ====================

function calculationFromRow(row, extras = {}) {
  const results = {
    cutVolumeM3: toNumberOrNull(row.cut_volume_m3),
    fillVolumeM3: toNumberOrNull(row.fill_volume_m3),
    netVolumeM3: toNumberOrNull(row.net_volume_m3),
    netPositiveMeans: 'export',
    surfaceAreaM2: toNumberOrNull(row.surface_area_m2),
    cellCount: row.cell_count === null || row.cell_count === undefined ? null : Number(row.cell_count),
    minElevation: toNumberOrNull(row.min_elevation),
    maxElevation: toNumberOrNull(row.max_elevation),
    meanElevation: toNumberOrNull(row.mean_elevation)
  };
  const activeLinks = Number(row.active_link_count || 0);
  const isCurrent = extras.isCurrent !== undefined ? Boolean(extras.isCurrent) : Boolean(row.is_current);
  const voided = Boolean(row.voided_at);

  return {
    id: row.id,
    projectId: row.project_id,
    lineageId: row.lineage_id,
    versionNo: Number(row.version_no),
    supersedesId: row.supersedes_id === null || row.supersedes_id === undefined ? null : Number(row.supersedes_id),
    reason: row.reason || null,
    surveyId: row.terrain_survey_id === null || row.terrain_survey_id === undefined ? null : Number(row.terrain_survey_id),
    survey: {
      id: row.terrain_survey_id === null || row.terrain_survey_id === undefined ? null : Number(row.terrain_survey_id),
      name: row.survey_name || null,
      sha256: row.survey_sha256 || null,
      epsg: row.survey_epsg === null || row.survey_epsg === undefined ? null : Number(row.survey_epsg),
      crs: row.survey_crs || null,
      verticalDatum: row.survey_vertical_datum || null,
      bounds: row.survey_bounds || null,
      deleted: row.terrain_survey_id === null || row.terrain_survey_id === undefined
    },
    baselineSurveyId: row.baseline_survey_id === null || row.baseline_survey_id === undefined ? null : Number(row.baseline_survey_id),
    baseline: row.design_mode === 'dem'
      ? {
          id: row.baseline_survey_id === null || row.baseline_survey_id === undefined ? null : Number(row.baseline_survey_id),
          name: row.baseline_name || null,
          sha256: row.baseline_sha256 || null,
          epsg: row.baseline_epsg === null || row.baseline_epsg === undefined ? null : Number(row.baseline_epsg),
          deleted: row.baseline_survey_id === null || row.baseline_survey_id === undefined
        }
      : null,
    designMode: row.design_mode,
    targetElevation: toNumberOrNull(row.target_elevation),
    method: row.method,
    calculatorVersion: row.calculator_version,
    crs: row.crs,
    crsName: row.crs_name || null,
    units: row.units || 'm3',
    polygon: extras.includePolygon === false ? undefined : (row.polygon || null),
    polygonAreaM2: toNumberOrNull(row.polygon_area_m2),
    results,
    params: row.params || {},
    assumptions: row.assumptions || '',
    inputsFingerprint: row.inputs_fingerprint,
    source: row.source,
    createdBy: row.created_by === null || row.created_by === undefined ? null : Number(row.created_by),
    createdByName: row.created_by_name || null,
    createdAt: isoTime(row.created_at),
    voidedAt: isoTime(row.voided_at),
    voidedBy: row.voided_by === null || row.voided_by === undefined ? null : Number(row.voided_by),
    voidReason: row.void_reason || null,
    isCurrent,
    status: voided ? 'voided' : (activeLinks > 0 ? 'linked' : 'unlinked'),
    activeLinkCount: activeLinks
  };
}

function classifyLink({ status, thresholdExceeded, variancePct, varianceQty }) {
  if (status === 'void') return 'void';
  if (status === 'pending_measurement') return 'pending_measurement';
  if (variancePct === null || variancePct === undefined) return 'insufficient_basis';
  if (!thresholdExceeded) return 'within_tolerance';
  return Number(varianceQty) > 0 ? 'over_measurement' : 'under_measurement';
}

function linkFromRow(row, extras = {}) {
  const variancePct = toNumberOrNull(row.variance_pct);
  const varianceQty = toNumberOrNull(row.variance_qty);
  const status = row.status;
  const thresholdExceeded = Boolean(row.threshold_exceeded);
  const link = {
    id: row.id,
    projectId: row.project_id,
    calculationId: Number(row.calculation_id),
    boqItemId: Number(row.boq_item_id),
    measurementId: row.measurement_id === null || row.measurement_id === undefined ? null : Number(row.measurement_id),
    quantityBasis: row.quantity_basis,
    calculatedQty: toNumberOrNull(row.calculated_qty),
    measuredQty: toNumberOrNull(row.measured_qty),
    unit: row.unit,
    varianceQty,
    variancePct,
    thresholdPct: toNumberOrNull(row.threshold_pct),
    thresholdExceeded,
    classification: classifyLink({ status, thresholdExceeded, variancePct, varianceQty }),
    explanation: row.explanation || null,
    status,
    createdBy: row.created_by === null || row.created_by === undefined ? null : Number(row.created_by),
    createdByName: row.created_by_name || null,
    createdAt: isoTime(row.created_at),
    reviewedBy: row.reviewed_by === null || row.reviewed_by === undefined ? null : Number(row.reviewed_by),
    reviewedByName: row.reviewed_by_name || null,
    reviewedAt: isoTime(row.reviewed_at),
    reviewNote: row.review_note || null,
    voidedAt: isoTime(row.voided_at),
    voidedBy: row.voided_by === null || row.voided_by === undefined ? null : Number(row.voided_by),
    voidReason: row.void_reason || null
  };
  if (row.item_no !== undefined) {
    link.boqItem = {
      id: Number(row.boq_item_id),
      itemNo: row.item_no,
      description: row.item_description || null,
      unit: row.item_unit || null
    };
  }
  if (row.measurement_period_start !== undefined && row.measurement_id !== null && row.measurement_id !== undefined) {
    link.measurement = {
      id: Number(row.measurement_id),
      periodStart: row.measurement_period_start ? new Date(row.measurement_period_start).toISOString().slice(0, 10) : null,
      periodEnd: row.measurement_period_end ? new Date(row.measurement_period_end).toISOString().slice(0, 10) : null,
      qty: toNumberOrNull(row.measurement_qty),
      source: row.measurement_source || null,
      certificateId: row.measurement_certificate_id === null || row.measurement_certificate_id === undefined ? null : Number(row.measurement_certificate_id)
    };
  }
  return link;
}

function varianceStatusFromRow(row) {
  const active = Number(row.active_link_count || 0);
  if (active === 0) return 'not_linked';
  if (Number(row.unexplained_link_count || 0) > 0) return 'explanation_required';
  if (Number(row.pending_link_count || 0) > 0) return 'pending_measurement';
  if (Number(row.exceeded_link_count || 0) > 0) return 'explained';
  return 'within_tolerance';
}

// ==================== MEASUREMENT VALIDATION (same rules as the measurement register) ====================

const toDateOnly = (value) => {
  if (!value) return null;
  const text = String(value).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const date = new Date(text + 'T00:00:00Z');
  return Number.isNaN(date.getTime()) ? null : text;
};

function validateNewMeasurement(body) {
  const source = body || {};
  const periodStart = toDateOnly(source.periodStart);
  const periodEnd = toDateOnly(source.periodEnd);
  if (!periodStart || !periodEnd) {
    throw new EarthworkError(400, 'A measurement needs a period start and end date (YYYY-MM-DD).', 'invalid_measurement');
  }
  if (periodEnd < periodStart) {
    throw new EarthworkError(400, 'The period end cannot be before the period start.', 'invalid_measurement');
  }
  const rawQty = Number(source.qty);
  if (!Number.isFinite(rawQty) || Math.abs(rawQty) > MAX_MEASUREMENT_QTY) {
    throw new EarthworkError(400, 'The measured quantity must be a number.', 'invalid_measurement');
  }
  const qty = round3(rawQty);
  if (qty === 0) {
    throw new EarthworkError(400, 'A measurement cannot be zero: it would not value any work. Remove the row instead.', 'invalid_measurement');
  }
  const note = source.note === undefined || source.note === null ? null : (String(source.note).trim().slice(0, MAX_TEXT) || null);
  if (qty < 0 && !note) {
    throw new EarthworkError(400, 'A negative measurement is a correction, so it must say why in the note.', 'invalid_measurement');
  }
  return {
    periodStart,
    periodEnd,
    qty,
    note,
    source: 'cut_fill',
    evidenceUrl: source.evidenceUrl === undefined || source.evidenceUrl === null ? null : String(source.evidenceUrl).trim().slice(0, 1000)
  };
}

// ==================== DATABASE HELPERS ====================

async function readSettings(db, projectId) {
  const result = await db.query('SELECT * FROM project_earthwork_settings WHERE project_id = $1', [projectId]);
  if (!result.rows.length) return defaultSettings();
  const row = result.rows[0];
  return {
    varianceThresholdPct: toNumberOrNull(row.variance_threshold_pct) ?? envThreshold(),
    minVarianceM3: toNumberOrNull(row.min_variance_m3) ?? DEFAULT_MIN_VARIANCE_M3,
    explanationMinChars: row.explanation_min_chars === null || row.explanation_min_chars === undefined
      ? DEFAULT_EXPLANATION_MIN_CHARS : Number(row.explanation_min_chars),
    isDefault: false,
    updatedAt: isoTime(row.updated_at),
    updatedBy: row.updated_by === null || row.updated_by === undefined ? null : Number(row.updated_by)
  };
}

async function loadCalculationRow(db, projectId, calculationId) {
  const result = await db.query(
    'SELECT * FROM earthwork_calculations WHERE project_id = $1 AND id = $2',
    [projectId, calculationId]
  );
  if (!result.rows.length) throw new EarthworkError(404, 'Earthwork calculation not found.', 'calculation_not_found');
  return result.rows[0];
}

async function currentRowOfLineage(db, projectId, lineageId) {
  const result = await db.query(
    `SELECT * FROM earthwork_calculations
      WHERE project_id = $1 AND lineage_id = $2
      ORDER BY version_no DESC
      LIMIT 1`,
    [projectId, lineageId]
  );
  return result.rows[0] || null;
}

async function findCurrentByFingerprint(db, projectId, fingerprint) {
  const result = await db.query(
    `SELECT * FROM earthwork_calculations c
      WHERE c.project_id = $1 AND c.inputs_fingerprint = $2 AND c.voided_at IS NULL
        AND c.version_no = (
          SELECT MAX(c2.version_no) FROM earthwork_calculations c2
           WHERE c2.lineage_id = c.lineage_id AND c2.project_id = c.project_id AND c2.voided_at IS NULL
        )
      ORDER BY c.created_at DESC, c.id DESC
      LIMIT 1`,
    [projectId, fingerprint]
  );
  return result.rows[0] || null;
}

async function loadItemRow(db, projectId, boqItemId) {
  const result = await db.query(
    `SELECT i.*, v.status AS variation_status
       FROM boq_items i
       LEFT JOIN boq_variations v ON v.id = i.variation_id
      WHERE i.id = $1 AND i.project_id = $2`,
    [boqItemId, projectId]
  );
  if (!result.rows.length) throw new EarthworkError(404, 'That BOQ item is not in this project.', 'item_not_found');
  return result.rows[0];
}

/**
 * Validates a calculation link and computes its variance decision. Writes nothing.
 * Returns { calculationRow, itemRow, basis, calculatedQty, measuredQty, variance, settings,
 *           explanation, status, thresholdExceeded }.
 */
async function prepareLink(db, { projectId, calculationId, boqItemId, quantityBasis, explanation, measuredQty, itemRow }) {
  const calculationRow = await loadCalculationRow(db, projectId, calculationId);
  if (calculationRow.voided_at) {
    throw new EarthworkError(409, 'This calculation is voided and cannot be linked.', 'calculation_voided');
  }
  const basis = String(quantityBasis || '').trim().toLowerCase();
  if (!BASIS_KEYS.includes(basis)) {
    throw new EarthworkError(400, 'quantityBasis must be cut, fill or net.', 'invalid_basis');
  }
  const item = itemRow || await loadItemRow(db, projectId, Number(boqItemId));
  if (item.status !== 'active') {
    throw new EarthworkError(409, `Item ${item.item_no} is ${item.status}, so it cannot be linked to a calculation.`, 'item_not_active');
  }
  if (item.variation_id !== null && item.variation_id !== undefined && item.variation_status !== 'approved') {
    throw new EarthworkError(409, `Item ${item.item_no} is on a variation that is not approved, so its work cannot be certified yet.`, 'variation_not_approved');
  }
  if (!normaliseVolumeUnit(item.unit)) {
    throw new EarthworkError(400,
      `BOQ item ${item.item_no} is measured in "${item.unit}". Earthwork volumes can only be linked to a BOQ item measured in cubic metres (m³).`,
      'unit_mismatch', { itemUnit: item.unit });
  }
  const volume = basisVolume(calculationRow, basis);
  if (volume === null) {
    throw new EarthworkError(422, 'The calculation has no volume for the selected basis.', 'missing_volume');
  }
  const calculatedQty = round3(volume);
  const settings = await readSettings(db, projectId);
  const cleanExplanation = cleanText(explanation, MAX_TEXT);

  if (measuredQty === undefined || measuredQty === null || measuredQty === '') {
    return {
      calculationRow,
      itemRow: item,
      basis,
      calculatedQty,
      measuredQty: null,
      variance: null,
      settings,
      explanation: cleanExplanation,
      status: 'pending_measurement',
      thresholdExceeded: false
    };
  }

  const measured = round3(measuredQty);
  const variance = computeVariance({
    calculatedQty,
    measuredQty: measured,
    thresholdPct: settings.varianceThresholdPct,
    minVarianceM3: settings.minVarianceM3
  });

  if (variance.thresholdExceeded) {
    const problem = explanationProblem(cleanExplanation, settings.explanationMinChars);
    if (problem) {
      throw new EarthworkError(422, problem, 'explanation_required', {
        variance,
        minChars: settings.explanationMinChars
      });
    }
  }

  return {
    calculationRow,
    itemRow: item,
    basis,
    calculatedQty,
    measuredQty: measured,
    variance,
    settings,
    explanation: cleanExplanation,
    status: variance.thresholdExceeded ? 'explained' : 'linked',
    thresholdExceeded: variance.thresholdExceeded
  };
}

async function insertLinkRow(db, plan, { projectId, measurementId, userId }) {
  const result = await db.query(
    `INSERT INTO earthwork_calculation_links
       (project_id, calculation_id, boq_item_id, measurement_id, quantity_basis, calculated_qty,
        measured_qty, unit, variance_qty, variance_pct, threshold_pct, threshold_exceeded,
        explanation, status, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
     RETURNING *`,
    [
      projectId,
      plan.calculationRow.id,
      plan.itemRow.id,
      measurementId || null,
      plan.basis,
      plan.calculatedQty,
      plan.measuredQty,
      String(plan.itemRow.unit).trim().slice(0, 24),
      plan.variance ? plan.variance.varianceQty : null,
      plan.variance ? plan.variance.variancePct : null,
      plan.settings.varianceThresholdPct,
      plan.thresholdExceeded,
      plan.explanation,
      plan.status,
      userId || null
    ]
  );
  return result.rows[0];
}

const LINK_JOIN_SQL = `
  SELECT l.*, i.item_no, i.description AS item_description, i.unit AS item_unit,
         m.period_start AS measurement_period_start, m.period_end AS measurement_period_end,
         m.qty AS measurement_qty, m.source AS measurement_source,
         m.certificate_id AS measurement_certificate_id,
         cu.full_name AS created_by_name, ru.full_name AS reviewed_by_name
    FROM earthwork_calculation_links l
    JOIN boq_items i ON i.id = l.boq_item_id
    LEFT JOIN boq_measurements m ON m.id = l.measurement_id
    LEFT JOIN users cu ON cu.id = l.created_by
    LEFT JOIN users ru ON ru.id = l.reviewed_by`;

async function loadLinkRow(db, projectId, calculationId, linkId) {
  const result = await db.query(
    `${LINK_JOIN_SQL}
      WHERE l.project_id = $1 AND l.calculation_id = $2 AND l.id = $3`,
    [projectId, calculationId, linkId]
  );
  if (!result.rows.length) throw new EarthworkError(404, 'Earthwork link not found.', 'link_not_found');
  return result.rows[0];
}

async function listLinkRows(db, projectId, calculationId) {
  const result = await db.query(
    `${LINK_JOIN_SQL}
      WHERE l.project_id = $1 AND l.calculation_id = $2
      ORDER BY l.id ASC`,
    [projectId, calculationId]
  );
  return result.rows;
}

const CALCULATION_AGGREGATES_SQL = `
  (c.voided_at IS NULL AND c.version_no = (
     SELECT MAX(c2.version_no) FROM earthwork_calculations c2
      WHERE c2.lineage_id = c.lineage_id AND c2.project_id = c.project_id AND c2.voided_at IS NULL
  )) AS is_current,
  (SELECT COUNT(*)::int FROM earthwork_calculation_links l
    WHERE l.calculation_id = c.id AND l.status <> 'void') AS active_link_count,
  (SELECT COUNT(*)::int FROM earthwork_calculation_links l
    WHERE l.calculation_id = c.id AND l.status <> 'void' AND l.threshold_exceeded
      AND (l.explanation IS NULL OR btrim(l.explanation) = '')) AS unexplained_link_count,
  (SELECT COUNT(*)::int FROM earthwork_calculation_links l
    WHERE l.calculation_id = c.id AND l.status <> 'void' AND l.threshold_exceeded) AS exceeded_link_count,
  (SELECT COUNT(*)::int FROM earthwork_calculation_links l
    WHERE l.calculation_id = c.id AND l.status <> 'void' AND l.status = 'pending_measurement') AS pending_link_count`;

async function loadCalculationRowWithAggregates(db, projectId, calculationId) {
  const result = await db.query(
    `SELECT c.*, u.full_name AS created_by_name, ${CALCULATION_AGGREGATES_SQL}
       FROM earthwork_calculations c
       LEFT JOIN users u ON u.id = c.created_by
      WHERE c.project_id = $1 AND c.id = $2`,
    [projectId, calculationId]
  );
  if (!result.rows.length) throw new EarthworkError(404, 'Earthwork calculation not found.', 'calculation_not_found');
  return result.rows[0];
}

/**
 * Creates a measurement and its earthwork link in one transaction. Used by the measurements
 * route when earthworkCalculationId is supplied. `measurement` is the already-validated
 * measurement object from payment-certificates.js.
 */
// Actor and tenant snapshot for audit rows, taken from the authenticated request. Audit rows
// stay readable after an account is deleted because the fields are copied onto the row.
function actorFromRequest(req) {
  if (!req) return {};
  const fields = { req };
  if (Number.isInteger(req.userId)) {
    fields.actorId = req.userId;
    fields.userId = req.userId;
  }
  if (req.userEmail) fields.actorEmail = req.userEmail;
  if (req.userName) fields.actorName = req.userName;
  if (req.userRole) fields.actorRole = req.userRole;
  if (Number.isInteger(req.companyId)) fields.companyId = req.companyId;
  return fields;
}

async function createLinkedMeasurement({ db, projectId, measurement, item, body, userId, audit, req }) {
  const calculationId = Number(body && body.earthworkCalculationId);
  if (!Number.isInteger(calculationId) || calculationId <= 0) {
    throw new EarthworkError(400, 'earthworkCalculationId must be a saved calculation id.', 'invalid_earthwork_calculation');
  }
  const ownedClient = typeof db.connect === 'function';
  const client = ownedClient ? await db.connect() : db;
  try {
    if (ownedClient) await client.query('BEGIN');

    const calcRow = await loadCalculationRow(client, projectId, calculationId);
    const plan = await prepareLink(client, {
      projectId,
      calculationId: calcRow.id,
      boqItemId: measurement.boqItemId,
      quantityBasis: body.quantityBasis,
      explanation: body.varianceExplanation,
      measuredQty: measurement.qty,
      itemRow: item
    });

    const inserted = await client.query(
      `INSERT INTO boq_measurements
         (boq_item_id, project_id, period_start, period_end, qty, note, evidence_url, source,
          measured_by, earthwork_calculation_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING *`,
      [measurement.boqItemId, projectId, measurement.periodStart, measurement.periodEnd,
        measurement.qty, measurement.note, measurement.evidenceUrl, 'cut_fill', userId || null, calcRow.id]
    );

    const linkRow = await insertLinkRow(client, plan, {
      projectId,
      measurementId: inserted.rows[0].id,
      userId
    });

    if (audit && typeof audit.record === 'function') {
      try {
        await audit.record(client, {
          action: 'earthwork.linked',
          targetType: 'earthwork_calculation',
          targetId: calcRow.id,
          projectId,
          summary: `Linked calculation #${calcRow.id} (${plan.basis}) to BOQ item ${plan.itemRow.item_no}`,
          detail: {
            calculationId: calcRow.id,
            boqItemId: plan.itemRow.id,
            measurementId: inserted.rows[0].id,
            basis: plan.basis,
            calculatedQty: plan.calculatedQty,
            measuredQty: plan.measuredQty,
            varianceQty: plan.variance ? plan.variance.varianceQty : null,
            variancePct: plan.variance ? plan.variance.variancePct : null,
            thresholdExceeded: plan.thresholdExceeded,
            explanationPresent: Boolean(plan.explanation)
          },
          ...actorFromRequest(req)
        });
      } catch (err) {
        console.error('[earthwork-records] audit write failed:', err && err.message);
      }
    }

    if (ownedClient) await client.query('COMMIT');
    return { row: inserted.rows[0], link: linkFromRow(linkRow) };
  } catch (err) {
    if (ownedClient) await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    if (ownedClient) client.release();
  }
}

// ==================== BUILD SAVED VALUES FROM THE ENGINE ====================

function buildCalculationValues({ projectId, body, result }) {
  const data = result.data;
  const context = result.context || {};
  const survey = context.survey;
  if (!survey) {
    throw new EarthworkError(500, 'The measured survey could not be read for saving.', 'survey_missing');
  }
  const baseline = context.baseline || null;
  const inputCrs = context.inputCrs || { epsg: 4326, name: 'WGS 84 geographic', code: 'EPSG:4326' };
  const designMode = data.designMode === 'baseline' ? 'dem' : 'elevation';
  const polygon = normalisePolygon(body.polygon);
  const targetElevation = designMode === 'elevation' ? Number(data.targetElevation) : null;

  const params = {
    inputCrs: inputCrs.code,
    cellSizeMetres: data.cellSizeMetres || null,
    sampled: Boolean(data.sampled),
    resolution: data.resolution || null,
    maxCells: context.maxCells === undefined ? null : context.maxCells,
    surveyNoDataValue: context.surveyNoDataValue === undefined ? null : context.surveyNoDataValue,
    baselineNoDataValue: context.baselineNoDataValue === undefined ? null : context.baselineNoDataValue,
    polygonGeometryType: polygon.type,
    netPositiveMeans: 'export'
  };

  const inputsFingerprint = buildInputFingerprint({
    surveyId: survey.id,
    surveySha256: survey.sha256 || null,
    designMode,
    targetElevation,
    baselineSurveyId: baseline ? baseline.id : null,
    baselineSha256: baseline ? (baseline.sha256 || null) : null,
    polygon,
    crs: inputCrs.code,
    method: METHOD,
    calculatorVersion: CALCULATOR_VERSION,
    cellSizeMetres: data.cellSizeMetres || null,
    sampled: Boolean(data.sampled)
  });

  return {
    projectId,
    surveyId: survey.id,
    surveyName: survey.original_name === undefined ? (data.surveyName || null) : survey.original_name,
    surveySha256: survey.sha256 || null,
    surveyEpsg: survey.epsg === undefined || survey.epsg === null ? null : Number(survey.epsg),
    surveyCrs: survey.crs || data.crs || null,
    surveyVerticalDatum: survey.vertical_datum === undefined ? (data.verticalDatum || null) : survey.vertical_datum,
    surveyBounds: survey.bounds || null,
    baselineSurveyId: baseline ? baseline.id : null,
    baselineName: baseline ? baseline.original_name : null,
    baselineSha256: baseline ? (baseline.sha256 || null) : null,
    baselineEpsg: baseline && baseline.epsg !== null && baseline.epsg !== undefined ? Number(baseline.epsg) : null,
    designMode,
    targetElevation,
    method: METHOD,
    calculatorVersion: CALCULATOR_VERSION,
    crs: inputCrs.code,
    crsName: inputCrs.name || null,
    units: 'm3',
    polygon,
    polygonAreaM2: data.polygonAreaM2 === undefined ? null : Number(data.polygonAreaM2),
    cutVolumeM3: Number(data.cutVolumeM3),
    fillVolumeM3: Number(data.fillVolumeM3),
    netVolumeM3: Number(data.netVolumeM3),
    surfaceAreaM2: data.surfaceAreaM2 === undefined ? null : Number(data.surfaceAreaM2),
    cellCount: data.cellCount === undefined ? null : Number(data.cellCount),
    minElevation: data.minElevation === undefined ? null : data.minElevation,
    maxElevation: data.maxElevation === undefined ? null : data.maxElevation,
    meanElevation: data.meanElevation === undefined ? null : data.meanElevation,
    params,
    assumptions: data.note || '',
    inputsFingerprint,
    source: 'api'
  };
}

async function insertCalculationRow(db, values, { lineageId, versionNo, supersedesId, reason, userId }) {
  const result = await db.query(
    `INSERT INTO earthwork_calculations
       (project_id, lineage_id, version_no, supersedes_id, reason,
        terrain_survey_id, survey_name, survey_sha256, survey_epsg, survey_crs, survey_vertical_datum, survey_bounds,
        baseline_survey_id, baseline_name, baseline_sha256, baseline_epsg,
        design_mode, target_elevation, method, calculator_version, crs, crs_name, units,
        polygon, polygon_area_m2, cut_volume_m3, fill_volume_m3, net_volume_m3,
        surface_area_m2, cell_count, min_elevation, max_elevation, mean_elevation,
        params, assumptions, inputs_fingerprint, source, created_by)
     VALUES ($1, $2, $3, $4, $5,
             $6, $7, $8, $9, $10, $11, $12,
             $13, $14, $15, $16,
             $17, $18, $19, $20, $21, $22, $23,
             $24, $25, $26, $27, $28,
             $29, $30, $31, $32, $33,
             $34, $35, $36, $37, $38)
     RETURNING *`,
    [
      values.projectId, lineageId, versionNo, supersedesId || null, reason || null,
      values.surveyId, values.surveyName, values.surveySha256, values.surveyEpsg, values.surveyCrs,
      values.surveyVerticalDatum, values.surveyBounds ? JSON.stringify(values.surveyBounds) : null,
      values.baselineSurveyId, values.baselineName, values.baselineSha256, values.baselineEpsg,
      values.designMode, values.targetElevation, values.method, values.calculatorVersion,
      values.crs, values.crsName, values.units,
      JSON.stringify(values.polygon), values.polygonAreaM2, values.cutVolumeM3, values.fillVolumeM3, values.netVolumeM3,
      values.surfaceAreaM2, values.cellCount, values.minElevation, values.maxElevation, values.meanElevation,
      JSON.stringify(values.params), values.assumptions, values.inputsFingerprint, values.source, userId || null
    ]
  );
  return result.rows[0];
}

function resultsMatch(row, data) {
  const pairs = [
    [row.cut_volume_m3, data.cutVolumeM3],
    [row.fill_volume_m3, data.fillVolumeM3],
    [row.net_volume_m3, data.netVolumeM3],
    [row.surface_area_m2, data.surfaceAreaM2]
  ];
  for (const [stored, fresh] of pairs) {
    if (stored === null || stored === undefined) { if (fresh !== null && fresh !== undefined) return false; continue; }
    if (fresh === null || fresh === undefined) return false;
    if (Math.abs(Number(stored) - Number(fresh)) > 0.005) return false;
  }
  if (Number(row.cell_count) !== Number(data.cellCount)) return false;
  const elev = [[row.min_elevation, data.minElevation], [row.max_elevation, data.maxElevation], [row.mean_elevation, data.meanElevation]];
  for (const [stored, fresh] of elev) {
    if (stored === null || stored === undefined) { if (fresh !== null && fresh !== undefined) return false; continue; }
    if (fresh === null || fresh === undefined) return false;
    if (Math.abs(Number(stored) - Number(fresh)) > 0.0015) return false;
  }
  return true;
}

// ==================== ROUTES ====================

function createEarthworkRecordsModule({
  app,
  pool,
  verifyToken,
  requireProjectAccess,
  requireAdmin,
  audit,
  serverError = (res, where, err) => {
    console.error(`${where} failed:`, err && (err.message || err));
    if (!res.headersSent) res.status(500).json({ error: 'Something went wrong on our side. Please try again.' });
  },
  terrainEngine,
  withTransaction
}) {
  const projectAccess = requireProjectAccess(req => req.params.projectId);
  const guardAdmin = requireAdmin || ((req, res, next) => {
    if (req.userRole !== 'admin') {
      return res.status(403).json({
        error: 'Only an administrator can do this.',
        code: 'insufficient_role',
        role: req.userRole,
        requiredRole: 'admin'
      });
    }
    next();
  });

  const runTx = work => {
    if (typeof withTransaction === 'function') return withTransaction(work);
    return (async () => {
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
    })();
  };

  const fail = (res, err) => {
    if (err instanceof EarthworkError) {
      return res.status(err.status).json({
        error: err.message,
        ...(err.code ? { code: err.code } : {}),
        ...(err.details || {})
      });
    }
    return serverError(res, 'earthwork records', err);
  };

  const auditEvent = async (db, req, event) => {
    if (!audit || typeof audit.record !== 'function') return;
    try {
      await audit.record(db, { ...event, ...actorFromRequest(req) });
    } catch (err) {
      console.error('[earthwork-records] audit write failed:', err && err.message);
    }
  };

  async function compute(projectId, body) {
    if (!terrainEngine || typeof terrainEngine.computeCutFillForProject !== 'function') {
      throw new Error('The terrain calculation engine is not available.');
    }
    return terrainEngine.computeCutFillForProject({ projectId, body: body || {} });
  }

  async function calculationDetail(projectId, calculationId) {
    const row = await loadCalculationRowWithAggregates(pool, projectId, calculationId);
    const versionRows = await pool.query(
      `SELECT id, version_no, supersedes_id, reason, created_at, voided_at, calculator_version, created_by,
              cut_volume_m3, fill_volume_m3, net_volume_m3
         FROM earthwork_calculations
        WHERE project_id = $1 AND lineage_id = $2
        ORDER BY version_no ASC`,
      [projectId, row.lineage_id]
    );
    // The current version of a lineage is its highest non-voided version, whichever version the
    // caller is viewing. Marking it on every detail response lets the UI show which version is
    // current while an older one is open.
    const currentVersion = versionRows.rows.reduce((latest, version) => (
      !version.voided_at && (!latest || Number(version.version_no) > Number(latest.version_no)) ? version : latest
    ), null);
    const currentVersionId = currentVersion ? currentVersion.id : null;
    const versions = versionRows.rows.map(version => ({
      id: version.id,
      versionNo: Number(version.version_no),
      supersedesId: version.supersedes_id === null ? null : Number(version.supersedes_id),
      reason: version.reason || null,
      createdAt: isoTime(version.created_at),
      voidedAt: isoTime(version.voided_at),
      calculatorVersion: version.calculator_version,
      cutVolumeM3: toNumberOrNull(version.cut_volume_m3),
      fillVolumeM3: toNumberOrNull(version.fill_volume_m3),
      netVolumeM3: toNumberOrNull(version.net_volume_m3),
      isCurrent: currentVersionId !== null && version.id === currentVersionId
    }));
    const links = (await listLinkRows(pool, projectId, calculationId)).map(link => linkFromRow(link));
    let evidenceCount = 0;
    try {
      const evidence = await pool.query(
        `SELECT COUNT(*)::int AS count FROM evidence_attachments
          WHERE project_id = $1 AND entity_type = 'earthwork_calculation' AND entity_id = $2`,
        [projectId, calculationId]
      );
      evidenceCount = Number(evidence.rows[0].count || 0);
    } catch (err) {
      if (err.code !== '42P01') throw err;
    }
    const record = calculationFromRow(row);
    return {
      ...record,
      versions,
      links,
      evidenceCount,
      versionsUrl: `/api/projects/${projectId}/earthwork-calculations/${record.id}`,
      note: 'Saved calculation records are engineering evidence. Linking to a BOQ item shows variance; it does not approve a measurement or certify payment.'
    };
  }

  // ---- 1. Save a calculation -------------------------------------------------
  app.post('/api/projects/:projectId/earthwork-calculations', verifyToken, projectAccess, async (req, res) => {
    try {
      const projectId = Number(req.params.projectId);
      const body = req.body || {};
      const result = await compute(projectId, body);
      if (!result.ok) return res.status(result.status).json(result.error || { error: 'The calculation could not be completed.' });
      const values = buildCalculationValues({ projectId, body, result });

      let lineageId = null;
      let plan = null;
      let current = null;
      if (body.lineageId !== undefined && body.lineageId !== null && body.lineageId !== '') {
        const rawLineage = String(body.lineageId).trim();
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawLineage)) {
          return res.status(400).json({ error: 'lineageId must be a calculation lineage UUID.', code: 'invalid_lineage' });
        }
        lineageId = rawLineage;
        current = await currentRowOfLineage(pool, projectId, lineageId);
        if (!current) return res.status(404).json({ error: 'Earthwork calculation lineage not found.', code: 'calculation_not_found' });
        plan = planVersion({
          lineageId,
          currentVersion: {
            id: current.id,
            versionNo: Number(current.version_no),
            fingerprint: current.inputs_fingerprint,
            voided: Boolean(current.voided_at)
          },
          reason: body.reason,
          fingerprint: values.inputsFingerprint
        });
        if (plan.action === 'error') return res.status(plan.status).json({ error: plan.message, code: plan.code });
        if (plan.action === 'unchanged') {
          const detail = await calculationDetail(projectId, current.id);
          return res.status(200).json({ ...detail, unchanged: true });
        }
      } else {
        const existing = await findCurrentByFingerprint(pool, projectId, values.inputsFingerprint);
        if (existing) {
          const detail = await calculationDetail(projectId, existing.id);
          return res.status(200).json({ ...detail, unchanged: true });
        }
        lineageId = crypto.randomUUID();
        plan = { action: 'create', versionNo: 1, supersedesId: null, reason: null };
      }

      let inserted;
      try {
        inserted = await insertCalculationRow(pool, values, {
          lineageId,
          versionNo: plan.versionNo,
          supersedesId: plan.action === 'new_version' ? plan.supersedesId : null,
          reason: plan.reason || null,
          userId: req.userId
        });
      } catch (err) {
        if (err.code === '23505') {
          // Concurrent save of the same version: return the current record if it matches.
          const latest = await currentRowOfLineage(pool, projectId, lineageId);
          if (latest && latest.inputs_fingerprint === values.inputsFingerprint) {
            const detail = await calculationDetail(projectId, latest.id);
            return res.status(200).json({ ...detail, unchanged: true });
          }
          return res.status(409).json({ error: 'Another calculation version was saved at the same time. Reload and try again.', code: 'version_conflict' });
        }
        throw err;
      }

      await auditEvent(pool, req, plan.action === 'new_version'
        ? {
            action: 'earthwork.version_created',
            targetType: 'earthwork_calculation',
            targetId: inserted.id,
            projectId,
            summary: `Earthwork calculation version ${plan.versionNo} created for lineage ${lineageId}`,
            detail: {
              calculationId: inserted.id,
              lineageId,
              versionNo: plan.versionNo,
              supersedesId: plan.supersedesId,
              reason: plan.reason,
              surveyId: values.surveyId,
              designMode: values.designMode,
              cutVolumeM3: values.cutVolumeM3,
              fillVolumeM3: values.fillVolumeM3,
              netVolumeM3: values.netVolumeM3
            }
          }
        : {
            action: 'earthwork.calculation_saved',
            targetType: 'earthwork_calculation',
            targetId: inserted.id,
            projectId,
            summary: `Earthwork calculation #${inserted.id} saved (cut ${values.cutVolumeM3}, fill ${values.fillVolumeM3} m³)`,
            detail: {
              calculationId: inserted.id,
              lineageId,
              versionNo: plan.versionNo,
              surveyId: values.surveyId,
              surveySha256: values.surveySha256,
              designMode: values.designMode,
              targetElevation: values.targetElevation,
              baselineSurveyId: values.baselineSurveyId,
              cutVolumeM3: values.cutVolumeM3,
              fillVolumeM3: values.fillVolumeM3,
              netVolumeM3: values.netVolumeM3,
              method: values.method,
              calculatorVersion: values.calculatorVersion,
              inputsFingerprint: values.inputsFingerprint
            }
          });

      const detail = await calculationDetail(projectId, inserted.id);
      return res.status(201).json(detail);
    } catch (err) {
      return fail(res, err);
    }
  });

  // ---- 2. List saved calculations -------------------------------------------
  app.get('/api/projects/:projectId/earthwork-calculations', verifyToken, projectAccess, async (req, res) => {
    try {
      const projectId = Number(req.params.projectId);
      const query = req.query || {};
      const where = ['c.project_id = $1'];
      const params = [projectId];

      if (query.boqItemId !== undefined && query.boqItemId !== null && query.boqItemId !== '') {
        const itemId = Number(query.boqItemId);
        if (!Number.isInteger(itemId) || itemId <= 0) {
          return res.status(400).json({ error: 'boqItemId must be a BOQ item id.', code: 'invalid_filter' });
        }
        params.push(itemId);
        where.push(`EXISTS (SELECT 1 FROM earthwork_calculation_links l
                              WHERE l.calculation_id = c.id AND l.boq_item_id = $${params.length}
                                AND l.status <> 'void')`);
      }
      if (query.from) {
        const from = toDateOnly(query.from);
        if (!from) return res.status(400).json({ error: 'from must be a date (YYYY-MM-DD).', code: 'invalid_filter' });
        params.push(from);
        where.push(`c.created_at >= $${params.length}::date`);
      }
      if (query.to) {
        const to = toDateOnly(query.to);
        if (!to) return res.status(400).json({ error: 'to must be a date (YYYY-MM-DD).', code: 'invalid_filter' });
        params.push(to);
        where.push(`c.created_at < ($${params.length}::date + interval '1 day')`);
      }
      const currentOnly = ['true', '1', 'yes'].includes(String(query.currentOnly || '').toLowerCase());
      if (currentOnly) {
        where.push(`c.voided_at IS NULL AND c.version_no = (
                       SELECT MAX(c2.version_no) FROM earthwork_calculations c2
                        WHERE c2.lineage_id = c.lineage_id AND c2.project_id = c.project_id AND c2.voided_at IS NULL
                     )`);
      }
      let limit = Number.parseInt(query.limit, 10);
      limit = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 200) : 50;
      let offset = Number.parseInt(query.offset, 10);
      offset = Number.isInteger(offset) && offset > 0 ? offset : 0;

      params.push(limit, offset);
      const limitIdx = params.length - 1;
      const offsetIdx = params.length;
      const result = await pool.query(
        `SELECT c.id, c.project_id, c.lineage_id, c.version_no, c.supersedes_id, c.reason,
                c.terrain_survey_id, c.survey_name, c.survey_sha256, c.survey_epsg, c.survey_crs,
                c.survey_vertical_datum, c.survey_bounds,
                c.baseline_survey_id, c.baseline_name, c.baseline_sha256, c.baseline_epsg,
                c.design_mode, c.target_elevation, c.method, c.calculator_version,
                c.crs, c.crs_name, c.units, c.polygon_area_m2,
                c.cut_volume_m3, c.fill_volume_m3, c.net_volume_m3, c.surface_area_m2, c.cell_count,
                c.min_elevation, c.max_elevation, c.mean_elevation,
                c.source, c.created_by, c.created_at, c.voided_at, c.voided_by, c.void_reason,
                u.full_name AS created_by_name, ${CALCULATION_AGGREGATES_SQL}
           FROM earthwork_calculations c
           LEFT JOIN users u ON u.id = c.created_by
          WHERE ${where.join(' AND ')}
          ORDER BY c.created_at DESC, c.id DESC
          LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
        params
      );

      const items = result.rows.map(row => ({
        id: row.id,
        projectId: row.project_id,
        lineageId: row.lineage_id,
        versionNo: Number(row.version_no),
        supersedesId: row.supersedes_id === null ? null : Number(row.supersedes_id),
        reason: row.reason || null,
        isCurrent: Boolean(row.is_current),
        createdAt: isoTime(row.created_at),
        createdBy: row.created_by === null ? null : Number(row.created_by),
        createdByName: row.created_by_name || null,
        surveyId: row.terrain_survey_id,
        surveyName: row.survey_name || null,
        surveyDeleted: row.terrain_survey_id === null,
        designMode: row.design_mode,
        targetElevation: toNumberOrNull(row.target_elevation),
        baselineSurveyId: row.baseline_survey_id,
        method: row.method,
        calculatorVersion: row.calculator_version,
        cutVolumeM3: toNumberOrNull(row.cut_volume_m3),
        fillVolumeM3: toNumberOrNull(row.fill_volume_m3),
        netVolumeM3: toNumberOrNull(row.net_volume_m3),
        netPositiveMeans: 'export',
        unit: 'm³',
        status: row.voided_at ? 'voided' : (Number(row.active_link_count) > 0 ? 'linked' : 'unlinked'),
        voidedAt: isoTime(row.voided_at),
        activeLinkCount: Number(row.active_link_count || 0),
        varianceStatus: varianceStatusFromRow(row)
      }));

      return res.json({ items, count: items.length, limit, offset });
    } catch (err) {
      return fail(res, err);
    }
  });

  // ---- 9. Variance summary (registered before /:calculationId) --------------
  app.get('/api/projects/:projectId/earthwork-calculations/variance-summary', verifyToken, projectAccess, async (req, res) => {
    try {
      const projectId = Number(req.params.projectId);
      const totalsResult = await pool.query(
        `SELECT COUNT(*)::int AS link_count,
                COUNT(*) FILTER (WHERE l.measurement_id IS NOT NULL)::int AS measured_link_count,
                COUNT(*) FILTER (WHERE l.status = 'pending_measurement')::int AS pending_count,
                COUNT(*) FILTER (WHERE l.threshold_exceeded)::int AS exceeded_count,
                COUNT(*) FILTER (WHERE l.threshold_exceeded AND (l.explanation IS NULL OR btrim(l.explanation) = ''))::int AS unexplained_count,
                COUNT(*) FILTER (WHERE l.threshold_exceeded AND l.explanation IS NOT NULL AND btrim(l.explanation) <> '')::int AS explained_count,
                COUNT(*) FILTER (WHERE l.status = 'reviewed')::int AS reviewed_count,
                COUNT(*) FILTER (WHERE l.threshold_exceeded AND l.variance_pct IS NULL)::int AS insufficient_basis_count,
                COUNT(*) FILTER (WHERE l.threshold_exceeded AND l.variance_qty > 0)::int AS over_measurement_count,
                COUNT(*) FILTER (WHERE l.threshold_exceeded AND l.variance_qty < 0)::int AS under_measurement_count,
                COALESCE(SUM(l.calculated_qty), 0) AS total_calculated_qty,
                COALESCE(SUM(l.measured_qty), 0) AS total_measured_qty
           FROM earthwork_calculation_links l
           JOIN earthwork_calculations c ON c.id = l.calculation_id
          WHERE l.project_id = $1 AND l.status <> 'void' AND c.voided_at IS NULL`,
        [projectId]
      );
      const t = totalsResult.rows[0] || {};
      const totals = {
        linkCount: Number(t.link_count || 0),
        measuredLinkCount: Number(t.measured_link_count || 0),
        pendingCount: Number(t.pending_count || 0),
        exceededCount: Number(t.exceeded_count || 0),
        unexplainedCount: Number(t.unexplained_count || 0),
        explainedCount: Number(t.explained_count || 0),
        reviewedCount: Number(t.reviewed_count || 0),
        insufficientBasisCount: Number(t.insufficient_basis_count || 0),
        overMeasurementCount: Number(t.over_measurement_count || 0),
        underMeasurementCount: Number(t.under_measurement_count || 0),
        totalCalculatedQty: toNumberOrNull(t.total_calculated_qty) ?? 0,
        totalMeasuredQty: toNumberOrNull(t.total_measured_qty) ?? 0
      };

      const exceededResult = await pool.query(
        `${LINK_JOIN_SQL.replace('SELECT l.*,', 'SELECT l.*, c.version_no, c.lineage_id,')}
           JOIN earthwork_calculations c ON c.id = l.calculation_id
          WHERE l.project_id = $1 AND l.status <> 'void' AND c.voided_at IS NULL AND l.threshold_exceeded
          ORDER BY l.created_at DESC, l.id DESC
          LIMIT 100`,
        [projectId]
      );
      const exceeded = exceededResult.rows.map(row => ({
        ...linkFromRow(row),
        calculationVersionNo: Number(row.version_no),
        calculationLineageId: row.lineage_id
      }));

      return res.json({
        totals,
        exceeded,
        savedCalculationCount: undefined,
        note: 'Variance is a review flag, not a payment decision. A calculation never approves a measurement or certifies payment.',
        generatedAt: new Date().toISOString()
      });
    } catch (err) {
      return fail(res, err);
    }
  });

  // ---- 10. Settings ----------------------------------------------------------
  app.get('/api/projects/:projectId/earthwork-settings', verifyToken, projectAccess, async (req, res) => {
    try {
      const settings = await readSettings(pool, Number(req.params.projectId));
      return res.json(settings);
    } catch (err) {
      return fail(res, err);
    }
  });

  app.put('/api/projects/:projectId/earthwork-settings', verifyToken, projectAccess, guardAdmin, async (req, res) => {
    try {
      const projectId = Number(req.params.projectId);
      const current = await readSettings(pool, projectId);
      const body = req.body || {};

      const next = {
        varianceThresholdPct: body.varianceThresholdPct === undefined ? current.varianceThresholdPct : Number(body.varianceThresholdPct),
        minVarianceM3: body.minVarianceM3 === undefined ? current.minVarianceM3 : Number(body.minVarianceM3),
        explanationMinChars: body.explanationMinChars === undefined ? current.explanationMinChars : Number(body.explanationMinChars)
      };
      if (!Number.isFinite(next.varianceThresholdPct) || next.varianceThresholdPct < 0 || next.varianceThresholdPct > 999.999) {
        return res.status(400).json({ error: 'varianceThresholdPct must be a number from 0 to 999.999.', code: 'invalid_settings' });
      }
      if (!Number.isFinite(next.minVarianceM3) || next.minVarianceM3 < 0 || next.minVarianceM3 > 99999999999.999) {
        return res.status(400).json({ error: 'minVarianceM3 must be a number of 0 or more.', code: 'invalid_settings' });
      }
      if (!Number.isInteger(next.explanationMinChars) || next.explanationMinChars < 0 || next.explanationMinChars > 200) {
        return res.status(400).json({ error: 'explanationMinChars must be a whole number from 0 to 200.', code: 'invalid_settings' });
      }

      const saved = await pool.query(
        `INSERT INTO project_earthwork_settings
           (project_id, variance_threshold_pct, min_variance_m3, explanation_min_chars, updated_at, updated_by)
         VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP, $5)
         ON CONFLICT (project_id) DO UPDATE
           SET variance_threshold_pct = EXCLUDED.variance_threshold_pct,
               min_variance_m3 = EXCLUDED.min_variance_m3,
               explanation_min_chars = EXCLUDED.explanation_min_chars,
               updated_at = CURRENT_TIMESTAMP,
               updated_by = EXCLUDED.updated_by
         RETURNING *`,
        [projectId, next.varianceThresholdPct, next.minVarianceM3, next.explanationMinChars, req.userId || null]
      );
      const row = saved.rows[0];
      const settings = {
        varianceThresholdPct: toNumberOrNull(row.variance_threshold_pct),
        minVarianceM3: toNumberOrNull(row.min_variance_m3),
        explanationMinChars: Number(row.explanation_min_chars),
        isDefault: false,
        updatedAt: isoTime(row.updated_at),
        updatedBy: row.updated_by === null ? null : Number(row.updated_by)
      };

      await auditEvent(pool, req, {
        action: 'earthwork.settings_updated',
        targetType: 'project',
        targetId: projectId,
        projectId,
        summary: 'Earthwork variance settings updated',
        detail: {
          varianceThresholdPct: settings.varianceThresholdPct,
          minVarianceM3: settings.minVarianceM3,
          explanationMinChars: settings.explanationMinChars,
          previous: {
            varianceThresholdPct: current.varianceThresholdPct,
            minVarianceM3: current.minVarianceM3,
            explanationMinChars: current.explanationMinChars
          }
        }
      });
      return res.json(settings);
    } catch (err) {
      return fail(res, err);
    }
  });

  // ---- 3. Detail -------------------------------------------------------------
  app.get('/api/projects/:projectId/earthwork-calculations/:calculationId', verifyToken, projectAccess, async (req, res) => {
    try {
      const projectId = Number(req.params.projectId);
      const calculationId = Number(req.params.calculationId);
      if (!Number.isInteger(calculationId) || calculationId <= 0) {
        return res.status(400).json({ error: 'calculationId must be a saved calculation id.', code: 'invalid_calculation_id' });
      }
      return res.json(await calculationDetail(projectId, calculationId));
    } catch (err) {
      return fail(res, err);
    }
  });

  // ---- 4. New version --------------------------------------------------------
  app.post('/api/projects/:projectId/earthwork-calculations/:calculationId/versions', verifyToken, projectAccess, async (req, res) => {
    try {
      const projectId = Number(req.params.projectId);
      const calculationId = Number(req.params.calculationId);
      const body = req.body || {};
      const source = await loadCalculationRow(pool, projectId, calculationId);
      if (source.voided_at) {
        return res.status(409).json({ error: 'This calculation is voided and cannot be versioned. Save a new calculation instead.', code: 'calculation_voided' });
      }
      const current = await currentRowOfLineage(pool, projectId, source.lineage_id);
      if (!current || current.voided_at) {
        return res.status(409).json({ error: 'The current version of this calculation is voided. Save a new calculation instead.', code: 'calculation_voided' });
      }

      const result = await compute(projectId, body);
      if (!result.ok) return res.status(result.status).json(result.error || { error: 'The calculation could not be completed.' });
      const values = buildCalculationValues({ projectId, body, result });

      const plan = planVersion({
        lineageId: source.lineage_id,
        currentVersion: {
          id: current.id,
          versionNo: Number(current.version_no),
          fingerprint: current.inputs_fingerprint,
          voided: Boolean(current.voided_at)
        },
        reason: body.reason,
        fingerprint: values.inputsFingerprint
      });
      if (plan.action === 'error') return res.status(plan.status).json({ error: plan.message, code: plan.code });
      if (plan.action === 'unchanged') {
        const detail = await calculationDetail(projectId, current.id);
        return res.json({ ...detail, unchanged: true });
      }

      const inserted = await insertCalculationRow(pool, values, {
        lineageId: source.lineage_id,
        versionNo: plan.versionNo,
        supersedesId: plan.supersedesId,
        reason: plan.reason,
        userId: req.userId
      });

      await auditEvent(pool, req, {
        action: 'earthwork.version_created',
        targetType: 'earthwork_calculation',
        targetId: inserted.id,
        projectId,
        summary: `Earthwork calculation version ${plan.versionNo} created from #${current.id}`,
        detail: {
          calculationId: inserted.id,
          lineageId: source.lineage_id,
          versionNo: plan.versionNo,
          supersedesId: plan.supersedesId,
          reason: plan.reason,
          surveyId: values.surveyId,
          designMode: values.designMode,
          cutVolumeM3: values.cutVolumeM3,
          fillVolumeM3: values.fillVolumeM3,
          netVolumeM3: values.netVolumeM3
        }
      });

      return res.status(201).json(await calculationDetail(projectId, inserted.id));
    } catch (err) {
      return fail(res, err);
    }
  });

  // ---- 4b. Recalculate with the stored inputs and current engine ------------
  app.post('/api/projects/:projectId/earthwork-calculations/:calculationId/recalculate', verifyToken, projectAccess, async (req, res) => {
    try {
      const projectId = Number(req.params.projectId);
      const calculationId = Number(req.params.calculationId);
      const source = await loadCalculationRow(pool, projectId, calculationId);
      if (source.voided_at) {
        return res.status(409).json({ error: 'This calculation is voided and cannot be recalculated.', code: 'calculation_voided' });
      }
      const current = await currentRowOfLineage(pool, projectId, source.lineage_id);
      if (!current || current.voided_at) {
        return res.status(409).json({ error: 'The current version of this calculation is voided. Save a new calculation instead.', code: 'calculation_voided' });
      }
      if (!source.terrain_survey_id) {
        return res.status(409).json({ error: 'The source survey has been deleted, so the calculation cannot be recalculated. Save a new calculation instead.', code: 'survey_deleted' });
      }

      const input = {
        surveyId: source.terrain_survey_id,
        polygon: source.polygon,
        crs: source.crs,
        ...(source.design_mode === 'dem'
          ? { baselineSurveyId: source.baseline_survey_id }
          : { targetElevation: Number(source.target_elevation) })
      };
      const result = await compute(projectId, input);
      if (!result.ok) return res.status(result.status).json(result.error || { error: 'The calculation could not be completed.' });
      const data = result.data;
      const unchanged = source.calculator_version === CALCULATOR_VERSION && resultsMatch(source, data);

      if (unchanged) {
        const detail = await calculationDetail(projectId, source.id);
        return res.json({ ...detail, unchanged: true });
      }

      const values = buildCalculationValues({ projectId, body: input, result });
      const reason = source.calculator_version !== CALCULATOR_VERSION
        ? `Recalculated with calculator version ${CALCULATOR_VERSION} (was ${source.calculator_version})`
        : 'Recalculated with the same inputs and the current engine produced a different result';
      const inserted = await insertCalculationRow(pool, values, {
        lineageId: source.lineage_id,
        versionNo: Number(current.version_no) + 1,
        supersedesId: current.id,
        reason,
        userId: req.userId
      });

      await auditEvent(pool, req, {
        action: 'earthwork.recalculated',
        targetType: 'earthwork_calculation',
        targetId: inserted.id,
        projectId,
        summary: `Earthwork calculation #${inserted.id} recalculated as version ${Number(current.version_no) + 1}`,
        detail: {
          calculationId: inserted.id,
          sourceCalculationId: source.id,
          lineageId: source.lineage_id,
          versionNo: Number(current.version_no) + 1,
          supersedesId: current.id,
          previousCalculatorVersion: source.calculator_version,
          calculatorVersion: CALCULATOR_VERSION,
          reason,
          cutVolumeM3: values.cutVolumeM3,
          fillVolumeM3: values.fillVolumeM3,
          netVolumeM3: values.netVolumeM3
        }
      });

      return res.status(201).json(await calculationDetail(projectId, inserted.id));
    } catch (err) {
      return fail(res, err);
    }
  });

  // ---- 5. Void a calculation (admin, unlinked only) --------------------------
  app.post('/api/projects/:projectId/earthwork-calculations/:calculationId/void', verifyToken, projectAccess, guardAdmin, async (req, res) => {
    try {
      const projectId = Number(req.params.projectId);
      const calculationId = Number(req.params.calculationId);
      const reason = cleanText(req.body && req.body.reason, MAX_TEXT);
      if (!reason || reason.length < 3) {
        return res.status(400).json({ error: 'Voiding a calculation needs a reason (at least 3 characters).', code: 'reason_required' });
      }
      const row = await loadCalculationRow(pool, projectId, calculationId);
      if (row.voided_at) {
        return res.status(409).json({ error: 'This calculation is already voided.', code: 'calculation_voided' });
      }
      const links = await pool.query(
        `SELECT COUNT(*)::int AS count FROM earthwork_calculation_links
          WHERE project_id = $1 AND calculation_id = $2 AND status <> 'void'`,
        [projectId, calculationId]
      );
      if (Number(links.rows[0].count || 0) > 0) {
        return res.status(409).json({
          error: 'This calculation has active BOQ links. Void the links first; history is kept and the measurement stays as it is.',
          code: 'calculation_linked'
        });
      }
      const updated = await pool.query(
        `UPDATE earthwork_calculations
            SET voided_at = NOW(), voided_by = $3, void_reason = $4
          WHERE project_id = $1 AND id = $2 AND voided_at IS NULL
          RETURNING id`,
        [projectId, calculationId, req.userId || null, reason]
      );
      if (!updated.rows.length) {
        return res.status(409).json({ error: 'This calculation is already voided.', code: 'calculation_voided' });
      }
      await auditEvent(pool, req, {
        action: 'earthwork.calculation_voided',
        targetType: 'earthwork_calculation',
        targetId: calculationId,
        projectId,
        summary: `Earthwork calculation #${calculationId} voided`,
        detail: { calculationId, reason, versionNo: Number(row.version_no), lineageId: row.lineage_id }
      });
      return res.json(await calculationDetail(projectId, calculationId));
    } catch (err) {
      return fail(res, err);
    }
  });

  // ---- 6. Link to a BOQ item / measurement -----------------------------------
  app.post('/api/projects/:projectId/earthwork-calculations/:calculationId/links', verifyToken, projectAccess, async (req, res) => {
    try {
      const projectId = Number(req.params.projectId);
      const calculationId = Number(req.params.calculationId);
      const body = req.body || {};
      const boqItemId = Number(body.boqItemId);
      if (!Number.isInteger(boqItemId) || boqItemId <= 0) {
        return res.status(400).json({ error: 'boqItemId is required.', code: 'invalid_link' });
      }
      const hasMeasurementId = body.measurementId !== undefined && body.measurementId !== null && body.measurementId !== '';
      const hasMeasure = body.measure !== undefined && body.measure !== null;
      if (hasMeasurementId && hasMeasure) {
        return res.status(400).json({ error: 'Send either measurementId (link an existing measurement) or measure (create a new one), not both.', code: 'invalid_link' });
      }

      const created = await runTx(async (client) => {
        const calcRow = await loadCalculationRow(client, projectId, calculationId);
        if (calcRow.voided_at) throw new EarthworkError(409, 'This calculation is voided and cannot be linked.', 'calculation_voided');
        const itemRow = await loadItemRow(client, projectId, boqItemId);

        let measuredQty = null;
        let measurementId = null;
        let measureToInsert = null;
        if (hasMeasurementId) {
          const existingMeasurementId = Number(body.measurementId);
          if (!Number.isInteger(existingMeasurementId) || existingMeasurementId <= 0) {
            throw new EarthworkError(400, 'measurementId must be a measurement id.', 'invalid_link');
          }
          const measurement = await client.query(
            `SELECT m.*, i.item_no, i.description, i.unit
               FROM boq_measurements m
               JOIN boq_items i ON i.id = m.boq_item_id
              WHERE m.id = $1 AND m.project_id = $2`,
            [existingMeasurementId, projectId]
          );
          if (!measurement.rows.length) throw new EarthworkError(404, 'Measurement not found for this project.', 'measurement_not_found');
          const mRow = measurement.rows[0];
          if (Number(mRow.boq_item_id) !== boqItemId) {
            throw new EarthworkError(400, 'That measurement belongs to a different BOQ item. Choose the item the measurement was recorded against.', 'measurement_item_mismatch');
          }
          const duplicate = await client.query(
            `SELECT id FROM earthwork_calculation_links
              WHERE project_id = $1 AND measurement_id = $2 AND status <> 'void' LIMIT 1`,
            [projectId, existingMeasurementId]
          );
          if (duplicate.rows.length) {
            throw new EarthworkError(409, 'That measurement is already linked to a calculation. Void the existing link first if it is wrong.', 'measurement_already_linked');
          }
          measuredQty = mRow.qty;
          measurementId = existingMeasurementId;
        } else if (hasMeasure) {
          measureToInsert = validateNewMeasurement(body.measure);
          measuredQty = measureToInsert.qty;
        }

        const explanation = body.explanation !== undefined ? body.explanation : body.varianceExplanation;
        const plan = await prepareLink(client, {
          projectId,
          calculationId,
          boqItemId,
          quantityBasis: body.quantityBasis,
          explanation,
          measuredQty,
          itemRow
        });

        if (hasMeasure) {
          const inserted = await client.query(
            `INSERT INTO boq_measurements
               (boq_item_id, project_id, period_start, period_end, qty, note, evidence_url, source,
                measured_by, earthwork_calculation_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
             RETURNING id`,
            [boqItemId, projectId, measureToInsert.periodStart, measureToInsert.periodEnd,
              measureToInsert.qty, measureToInsert.note, measureToInsert.evidenceUrl, 'cut_fill',
              req.userId || null, calcRow.id]
          );
          measurementId = inserted.rows[0].id;
        }

        const linkRow = await insertLinkRow(client, plan, { projectId, measurementId, userId: req.userId });
        const full = await loadLinkRow(client, projectId, calculationId, linkRow.id);

        await auditEvent(client, req, {
          action: 'earthwork.linked',
          targetType: 'earthwork_calculation',
          targetId: calculationId,
          projectId,
          summary: `Linked calculation #${calculationId} (${plan.basis}) to BOQ item ${plan.itemRow.item_no}`,
          detail: {
            linkId: linkRow.id,
            calculationId,
            boqItemId,
            measurementId,
            basis: plan.basis,
            calculatedQty: plan.calculatedQty,
            measuredQty: plan.measuredQty,
            varianceQty: plan.variance ? plan.variance.varianceQty : null,
            variancePct: plan.variance ? plan.variance.variancePct : null,
            thresholdPct: plan.settings.varianceThresholdPct,
            thresholdExceeded: plan.thresholdExceeded,
            explanationPresent: Boolean(plan.explanation)
          }
        });

        return linkFromRow(full);
      });

      return res.status(201).json(created);
    } catch (err) {
      if (err && err.code === '23505' && /one_active_per_measurement|earthwork_links_one_active_per_measurement/.test(String(err.constraint || '') + String(err.message || ''))) {
        return res.status(409).json({ error: 'That measurement is already linked to a calculation. Void the existing link first if it is wrong.', code: 'measurement_already_linked' });
      }
      return fail(res, err);
    }
  });

  // ---- 7. Explain or review a link (analyst) ---------------------------------
  app.patch('/api/projects/:projectId/earthwork-calculations/:calculationId/links/:linkId', verifyToken, projectAccess, async (req, res) => {
    try {
      const projectId = Number(req.params.projectId);
      const calculationId = Number(req.params.calculationId);
      const linkId = Number(req.params.linkId);
      const body = req.body || {};
      if (!Number.isInteger(linkId) || linkId <= 0) {
        return res.status(400).json({ error: 'linkId must be a link id.', code: 'invalid_link' });
      }

      const current = await loadLinkRow(pool, projectId, calculationId, linkId);
      if (current.status === 'void') {
        return res.status(409).json({ error: 'This link is voided and can no longer be changed.', code: 'link_voided' });
      }
      const settings = await readSettings(pool, projectId);
      const hasExplanation = body.explanation !== undefined;
      const wantsReview = body.status !== undefined && String(body.status).trim().toLowerCase() === 'reviewed';
      if (body.status !== undefined && !wantsReview) {
        return res.status(400).json({ error: 'status can only be set to reviewed.', code: 'invalid_link_update' });
      }
      if (!hasExplanation && !wantsReview) {
        return res.status(400).json({ error: 'Send an explanation or status "reviewed".', code: 'invalid_link_update' });
      }

      let nextExplanation = current.explanation || null;
      let nextStatus = current.status;
      let nextReviewNote = current.review_note || null;

      if (hasExplanation) {
        const clean = cleanText(body.explanation, MAX_TEXT);
        if (current.threshold_exceeded) {
          const problem = explanationProblem(clean, settings.explanationMinChars);
          if (problem) {
            return res.status(422).json({
              error: problem,
              code: 'explanation_required',
              minChars: settings.explanationMinChars,
              variance: {
                calculatedQty: toNumberOrNull(current.calculated_qty),
                measuredQty: toNumberOrNull(current.measured_qty),
                varianceQty: toNumberOrNull(current.variance_qty),
                variancePct: toNumberOrNull(current.variance_pct),
                thresholdPct: toNumberOrNull(current.threshold_pct),
                thresholdExceeded: Boolean(current.threshold_exceeded),
                classification: classifyLink(current)
              }
            });
          }
        }
        nextExplanation = clean;
        if (current.status === 'linked' && current.threshold_exceeded) nextStatus = 'explained';
        if (current.status === 'reviewed' && current.threshold_exceeded && nextStatus === 'linked') nextStatus = 'explained';
      }

      if (wantsReview) {
        if (current.status === 'pending_measurement' || !current.measurement_id) {
          return res.status(409).json({ error: 'A link needs a measurement before it can be reviewed.', code: 'measurement_required' });
        }
        if (current.threshold_exceeded) {
          const problem = explanationProblem(nextExplanation, settings.explanationMinChars);
          if (problem) {
            return res.status(422).json({ error: problem, code: 'explanation_required', minChars: settings.explanationMinChars });
          }
        }
        nextStatus = 'reviewed';
        nextReviewNote = cleanText(body.reviewNote, MAX_TEXT);
      }

      const updated = await pool.query(
        `UPDATE earthwork_calculation_links
            SET explanation = $4,
                status = $5,
                reviewed_by = CASE WHEN $6::boolean THEN $7 ELSE reviewed_by END,
                reviewed_at = CASE WHEN $6::boolean THEN NOW() ELSE reviewed_at END,
                review_note = CASE WHEN $6::boolean THEN $8 ELSE review_note END
          WHERE project_id = $1 AND calculation_id = $2 AND id = $3
          RETURNING id`,
        [projectId, calculationId, linkId, nextExplanation, nextStatus, wantsReview, req.userId || null, nextReviewNote]
      );
      if (!updated.rows.length) throw new EarthworkError(404, 'Earthwork link not found.', 'link_not_found');

      if (hasExplanation) {
        await auditEvent(pool, req, {
          action: 'earthwork.link_explained',
          targetType: 'earthwork_calculation',
          targetId: calculationId,
          projectId,
          summary: `Variance explanation updated on link #${linkId} of calculation #${calculationId}`,
          detail: {
            linkId,
            calculationId,
            explanationLength: nextExplanation ? nextExplanation.length : 0,
            thresholdExceeded: Boolean(current.threshold_exceeded),
            variancePct: toNumberOrNull(current.variance_pct),
            varianceQty: toNumberOrNull(current.variance_qty)
          }
        });
      }
      if (wantsReview) {
        await auditEvent(pool, req, {
          action: 'earthwork.link_reviewed',
          targetType: 'earthwork_calculation',
          targetId: calculationId,
          projectId,
          summary: `Link #${linkId} of calculation #${calculationId} reviewed`,
          detail: { linkId, calculationId, reviewNote: nextReviewNote }
        });
      }

      const full = await loadLinkRow(pool, projectId, calculationId, linkId);
      return res.json(linkFromRow(full));
    } catch (err) {
      return fail(res, err);
    }
  });

  // ---- 8. Void a link (admin); the measurement is never changed --------------
  app.post('/api/projects/:projectId/earthwork-calculations/:calculationId/links/:linkId/void', verifyToken, projectAccess, guardAdmin, async (req, res) => {
    try {
      const projectId = Number(req.params.projectId);
      const calculationId = Number(req.params.calculationId);
      const linkId = Number(req.params.linkId);
      const reason = cleanText(req.body && req.body.reason, MAX_TEXT);
      if (!reason || reason.length < 3) {
        return res.status(400).json({ error: 'Voiding a link needs a reason (at least 3 characters).', code: 'reason_required' });
      }
      const current = await loadLinkRow(pool, projectId, calculationId, linkId);
      if (current.status === 'void') {
        return res.status(409).json({ error: 'This link is already voided.', code: 'link_voided' });
      }
      await pool.query(
        `UPDATE earthwork_calculation_links
            SET status = 'void', voided_at = NOW(), voided_by = $4, void_reason = $5
          WHERE project_id = $1 AND calculation_id = $2 AND id = $3`,
        [projectId, calculationId, linkId, req.userId || null, reason]
      );
      await auditEvent(pool, req, {
        action: 'earthwork.link_voided',
        targetType: 'earthwork_calculation',
        targetId: calculationId,
        projectId,
        summary: `Link #${linkId} of calculation #${calculationId} voided`,
        detail: {
          linkId,
          calculationId,
          measurementId: current.measurement_id === null ? null : Number(current.measurement_id),
          reason,
          measurementUnchanged: true
        }
      });
      const full = await loadLinkRow(pool, projectId, calculationId, linkId);
      return res.json(linkFromRow(full));
    } catch (err) {
      return fail(res, err);
    }
  });

  return {
    calculationDetail,
    prepareLink,
    insertLinkRow,
    readSettings
  };
}

module.exports = {
  createEarthworkRecordsModule,
  // pure helpers and constants
  EarthworkError,
  CALCULATOR_VERSION,
  METHOD,
  BASIS_KEYS,
  normaliseVolumeUnit,
  basisVolume,
  computeVariance,
  explanationProblem,
  canonicalJson,
  buildInputFingerprint,
  planVersion,
  normalisePolygon,
  validateNewMeasurement,
  classifyLink,
  varianceStatusFromRow,
  defaultSettings,
  resultsMatch,
  // services used by payment-certificates.js
  createLinkedMeasurement
};
