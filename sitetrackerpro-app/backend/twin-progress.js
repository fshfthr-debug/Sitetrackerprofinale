'use strict';
/**
 * 4D digital twin: the project's footprint, its storeys and the quantities that roll up by
 * floor.
 *
 * The twin screen draws a building; this module is the only place that decides what has been
 * built on each level. Three inputs meet here:
 *
 *   project_storeys      what was designed (index, name, elevation) and what has been logged
 *                        (completion_pct, status) — the floor-by-floor state the renderer reads;
 *   boq_measurements     measured quantities, each now carrying storey_id, joined to the BOQ
 *                        line that prices it;
 *   bim_components       the imported take-off, each row now carrying storey_id, so the planned
 *                        quantities of a floor come from the model rather than from a guess.
 *
 * Everything returned is a roll-up of rows that already exist. No quantity is invented: a floor
 * with no measurements reports zero measured work and says so, rather than borrowing from the
 * floor above.
 */

const { namesFor } = require('./materials-bilingual');

const STOREY_STATUSES = ['not_started', 'in_progress', 'completed', 'verified'];
const MAX_STOREYS = 200;
const DEFAULT_STOREY_HEIGHT_M = 3.2;

/** 'G', 'G+1', 'G+2' … the name a site engineer would write on the hoarding. */
function storeyName(index) {
  const level = Number(index);
  if (!Number.isInteger(level) || level < 0) return 'G';
  return level === 0 ? 'G' : `G+${level}`;
}

/** The levels a project with this many storeys should have, with their elevations. */
function planStoreyRows({ totalStoreys, heightM } = {}) {
  const total = Number(totalStoreys);
  const rows = [];
  if (!Number.isInteger(total) || total < 1) return rows;
  const height = Number(heightM);
  const storeyHeight = Number.isFinite(height) && height > 0 ? height : DEFAULT_STOREY_HEIGHT_M;
  for (let index = 0; index < Math.min(total, MAX_STOREYS); index += 1) {
    rows.push({
      index,
      name: storeyName(index),
      elevationM: Math.round(index * storeyHeight * 1000) / 1000
    });
  }
  return rows;
}

/** A completion percentage as a number in 0..100, or null when it is not a number. */
function normalisePercent(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.min(100, Math.max(0, Math.round(number * 100) / 100));
}

/**
 * What a progress edit is allowed to say, worked out once so the route and the tests agree.
 *
 * Status and percentage cannot disagree: 'completed' and 'verified' mean 100, and a level taken
 * to 100 by hand is complete. A level returned to a lower percentage cannot stay verified — the
 * certificate that verified it is a document, but the claim it made is now false.
 */
function normaliseStoreyUpdate(body, current = {}) {
  const patch = body && typeof body === 'object' ? body : {};
  const next = {
    status: current.status || 'not_started',
    completionPct: normalisePercent(current.completion_pct ?? current.completionPct) ?? 0
  };

  // Storey name and elevation are edited from the 3D twin drawer. Both are optional so a
  // progress update from the timeline keeps the stored name and elevation unchanged.
  const rawName = patch.name !== undefined ? patch.name
    : (patch.storeyName !== undefined ? patch.storeyName : patch.storey_name);
  if (rawName !== undefined) {
    const name = String(rawName).trim();
    if (!name || name.length > 60) {
      throw Object.assign(new Error('name must be 1 to 60 characters'), { statusCode: 400 });
    }
    next.name = name;
  }

  // elevationM is the stored height above the project datum; heightM is accepted as its alias.
  const rawElevation = patch.elevationM !== undefined ? patch.elevationM
    : (patch.elevation_m !== undefined ? patch.elevation_m : patch.heightM);
  if (rawElevation !== undefined) {
    const elevation = rawElevation === '' || rawElevation === null ? NaN : Number(rawElevation);
    if (!Number.isFinite(elevation) || elevation < -1000 || elevation > 5000) {
      throw Object.assign(new Error('elevationM (storey height) must be a number in metres from -1000 to 5000'), { statusCode: 400 });
    }
    next.elevationM = Math.round(elevation * 1000) / 1000;
  }

  if (patch.status !== undefined) {
    const status = String(patch.status);
    if (!STOREY_STATUSES.includes(status)) {
      throw Object.assign(new Error(`status must be one of ${STOREY_STATUSES.join(', ')}`), { statusCode: 400 });
    }
    next.status = status;
  }

  const givenPct = normalisePercent(patch.completionPct ?? patch.completion_pct);
  if ((patch.completionPct ?? patch.completion_pct) !== undefined && givenPct === null) {
    throw Object.assign(new Error('completionPct must be a number between 0 and 100'), { statusCode: 400 });
  }
  if (givenPct !== null) next.completionPct = givenPct;

  const statusGiven = patch.status !== undefined;

  if (statusGiven && (next.status === 'completed' || next.status === 'verified')) {
    // Saying "this floor is complete" is a statement about the whole floor, so it carries 100%.
    next.completionPct = 100;
  } else if (next.completionPct >= 100) {
    next.completionPct = 100;
    if (next.status === 'not_started' || next.status === 'in_progress') next.status = 'completed';
  } else if (next.status === 'completed' || next.status === 'verified') {
    // A completed floor taken back below 100 cannot keep claiming to be complete: the progress
    // was withdrawn, so the status follows the number rather than disagreeing with it.
    next.status = next.completionPct > 0 ? 'in_progress' : 'not_started';
  } else if (next.completionPct > 0 && next.status === 'not_started') {
    next.status = 'in_progress';
  } else if (next.completionPct === 0 && next.status === 'in_progress') {
    // Work logged and then withdrawn: the floor is back to not started rather than "started, 0%".
    next.status = 'not_started';
  }

  return next;
}

/** ETB value of a measured line, to the cent. */
function amountEtb(qty, rate) {
  const quantity = Number(qty);
  const unitRate = Number(rate);
  if (!Number.isFinite(quantity) || !Number.isFinite(unitRate)) return 0;
  return Math.round(quantity * unitRate * 100) / 100;
}

/**
 * Merge the two sources of material information on one floor into single rows.
 *
 * A planned row comes from the imported take-off (bim_components.material_type); a measured row
 * comes from the BOQ line a quantity was logged against (boq_items.description). They are
 * matched on name and unit, case-insensitively, because an IFC take-off and a priced BOQ seldom
 * use exactly the same wording. Anything unmatched stays its own row: a quantity that has been
 * measured but never priced must still be visible, at zero value.
 */
function mergeMaterials(plannedRows = [], measuredRows = []) {
  const rows = new Map();
  const keyFor = (name, unit) => `${String(name || '').trim().toLowerCase()}|${String(unit || '').trim().toLowerCase()}`;

  plannedRows.forEach((row) => {
    const name = String(row.material_type || row.component_name || 'Unnamed material').trim();
    const unit = String(row.unit || '').trim();
    const key = keyFor(name, unit);
    if (!rows.has(key)) rows.set(key, { name, unit, plannedQty: 0, measuredQty: 0, rate: null, amountEtb: 0, hasPlan: false, hasMeasurement: false });
    const entry = rows.get(key);
    entry.plannedQty += Number(row.qty) || 0;
    entry.hasPlan = true;
  });

  measuredRows.forEach((row) => {
    const name = String(row.description || 'Measured work').trim();
    const unit = String(row.unit || '').trim();
    const key = keyFor(name, unit);
    if (!rows.has(key)) rows.set(key, { name, unit, plannedQty: 0, measuredQty: 0, rate: null, amountEtb: 0, hasPlan: false, hasMeasurement: false });
    const entry = rows.get(key);
    const qty = Number(row.qty) || 0;
    const rate = Number(row.rate);
    entry.measuredQty += qty;
    entry.hasMeasurement = true;
    // One BOQ line per description in practice; if two rates meet on one name, the amount is
    // still the sum of what was actually measured, not a re-priced average.
    entry.amountEtb = Math.round((entry.amountEtb + amountEtb(qty, rate)) * 100) / 100;
    if (entry.rate === null && Number.isFinite(rate)) entry.rate = rate;
  });

  return [...rows.values()]
    .map((row) => {
      const names = namesFor(row.name);
      return {
        ...row,
        plannedQty: Math.round(row.plannedQty * 1000) / 1000,
        measuredQty: Math.round(row.measuredQty * 1000) / 1000,
        nameAm: names.am,
        nameOm: names.om
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The scrubber's data: for each level, what it looks like at that point in time and how much has
 * been spent by then. Days are not invented — a level's position on the slider is its index, and
 * the money is the measured value of the levels at or below it.
 */
function buildTimeline(storeys = []) {
  let cumulative = 0;
  return storeys.map((storey) => {
    cumulative = Math.round((cumulative + (Number(storey.amountEtb) || 0)) * 100) / 100;
    return {
      storeyIndex: storey.storeyIndex,
      name: storey.name,
      elevationM: storey.elevationM,
      status: storey.status,
      completionPct: storey.completionPct,
      amountEtb: storey.amountEtb,
      cumulativeEtb: cumulative
    };
  });
}

/** The status a renderer should give a level, from what was logged. */
function storeyVisualState(storey) {
  if (!storey) return 'not_started';
  if (storey.status === 'completed' || storey.status === 'verified') return 'complete';
  if (storey.status === 'in_progress' || (Number(storey.completionPct) || 0) > 0) return 'active';
  return 'not_started';
}

const validFootprint = (geojson) => {
  if (!geojson || typeof geojson !== 'object') return false;
  const type = String(geojson.type || '');
  if (type === 'Feature') return validFootprint(geojson.geometry);
  if (type === 'Polygon') {
    return Array.isArray(geojson.coordinates)
      && geojson.coordinates.length > 0
      && Array.isArray(geojson.coordinates[0])
      && geojson.coordinates[0].length >= 4
      && geojson.coordinates[0].every((point) => Array.isArray(point) && point.length >= 2
        && Number.isFinite(Number(point[0])) && Number.isFinite(Number(point[1])));
  }
  if (type === 'MultiPolygon') {
    return Array.isArray(geojson.coordinates)
      && geojson.coordinates.length > 0
      && geojson.coordinates.every((polygon) => validFootprint({ type: 'Polygon', coordinates: polygon }));
  }
  return false;
};

/** Validate what the map sends back when a footprint is drawn or saved. */
function normaliseFootprint(body) {
  const patch = body && typeof body === 'object' ? body : {};
  const result = {};

  if (patch.footprintGeojson !== undefined) {
    if (patch.footprintGeojson !== null && !validFootprint(patch.footprintGeojson)) {
      throw Object.assign(new Error('footprintGeojson must be a GeoJSON Polygon or MultiPolygon in EPSG:4326'), { statusCode: 400 });
    }
    result.footprintGeojson = patch.footprintGeojson;
  }

  if (patch.totalStoreys !== undefined) {
    const total = Number(patch.totalStoreys);
    if (!Number.isInteger(total) || total < 1 || total > MAX_STOREYS) {
      throw Object.assign(new Error(`totalStoreys must be a whole number from 1 to ${MAX_STOREYS}`), { statusCode: 400 });
    }
    result.totalStoreys = total;
  }

  if (patch.typicalStoreyHeightM !== undefined) {
    const height = Number(patch.typicalStoreyHeightM);
    if (!Number.isFinite(height) || height <= 0 || height > 10) {
      throw Object.assign(new Error('typicalStoreyHeightM must be above 0 and at most 10 metres'), { statusCode: 400 });
    }
    result.typicalStoreyHeightM = Math.round(height * 1000) / 1000;
  }

  return result;
}

// ---------------------------------------------------------------------------------------------
// Database reads
// ---------------------------------------------------------------------------------------------

function numericOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/**
 * Where the survey puts the building.
 *
 * gis_georeferencing holds the two numbers that decide how the twin is drawn: the anchor, which
 * is the model's own origin on the ground, and rotation_deg, which turns model axes onto grid
 * north. The twin screen places from those when they are saved. When they are not, the
 * footprint's centroid and its longest edge stay the fallback, and the response says so rather
 * than passing a guess off as a surveyed position.
 */
async function readPlacement(db, projectId) {
  // An older database has no georeferencing table; that is a project without a survey record,
  // not a failed twin read.
  const result = await db.query(
    `SELECT crs, anchor_lat, anchor_lon, anchor_elevation, rotation_deg, scale, north_reference
       FROM gis_georeferencing WHERE project_id = $1`,
    [projectId]
  ).catch(() => ({ rows: [] }));

  const row = result.rows[0];
  if (!row) {
    return { configured: false, usable: false, source: 'footprint', reason: null };
  }

  const anchorLat = numericOrNull(row.anchor_lat);
  const anchorLon = numericOrNull(row.anchor_lon);
  const rotationDeg = numericOrNull(row.rotation_deg);
  const scale = numericOrNull(row.scale);
  const usable = anchorLat !== null && anchorLon !== null && rotationDeg !== null;

  return {
    configured: true,
    usable,
    source: usable ? 'georeferencing' : 'footprint',
    crs: row.crs || null,
    northReference: row.north_reference === 'true' ? 'true' : 'grid',
    anchor: { lat: anchorLat, lon: anchorLon, elevation: numericOrNull(row.anchor_elevation) },
    rotationDeg,
    scale: scale !== null && scale > 0 ? scale : 1,
    reason: usable
      ? null
      : 'The survey record has no anchor or no rotation saved, so the building is placed from its footprint.'
  };
}

async function readProject(db, projectId) {
  const result = await db.query(
    `SELECT id, name, footprint_geojson, total_storeys, typical_storey_height_m
       FROM projects WHERE id = $1`,
    [projectId]
  );
  if (result.rows.length === 0) {
    throw Object.assign(new Error('Project not found'), { statusCode: 404 });
  }
  return result.rows[0];
}

async function listStoreys(db, projectId) {
  const result = await db.query(
    `SELECT id, storey_index, storey_name, elevation_m, completion_pct, status, ifc_storey_guid
       FROM project_storeys
      WHERE project_id = $1
      ORDER BY storey_index`,
    [projectId]
  );
  return result.rows;
}

/**
 * Make sure the project has the levels its storey count says it should, without touching levels
 * that already exist (their progress and their IFC link are the point of the row).
 */
async function provisionStoreys(db, projectId) {
  const project = await readProject(db, projectId);
  const plan = planStoreyRows({
    totalStoreys: project.total_storeys,
    heightM: project.typical_storey_height_m
  });
  if (plan.length === 0) return [];

  const existing = await listStoreys(db, projectId);
  const have = new Set(existing.map((row) => Number(row.storey_index)));
  const missing = plan.filter((row) => !have.has(row.index));
  if (missing.length === 0) return existing;

  const values = [];
  const params = [projectId];
  missing.forEach((row, offset) => {
    values.push(`($1, $${params.length + 1}, $${params.length + 2}, $${params.length + 3})`);
    params.push(row.index, row.name, row.elevationM);
    void offset;
  });

  await db.query(
    `INSERT INTO project_storeys (project_id, storey_index, storey_name, elevation_m)
     VALUES ${values.join(', ')}
     ON CONFLICT (project_id, storey_index) DO NOTHING`,
    params
  );
  return listStoreys(db, projectId);
}

async function updateStorey(db, projectId, storeyIndex, body) {
  const index = Number(storeyIndex);
  if (!Number.isInteger(index) || index < 0) {
    throw Object.assign(new Error('storeyIndex must be a whole number'), { statusCode: 400 });
  }

  await provisionStoreys(db, projectId);
  const current = await db.query(
    `SELECT id, storey_index, storey_name, elevation_m, completion_pct, status
       FROM project_storeys WHERE project_id = $1 AND storey_index = $2`,
    [projectId, index]
  );
  if (current.rows.length === 0) {
    throw Object.assign(new Error('Storey not found'), { statusCode: 404 });
  }

  const existing = current.rows[0];
  const next = normaliseStoreyUpdate(body, existing);
  const name = next.name !== undefined ? next.name : existing.storey_name;
  const elevationM = next.elevationM !== undefined ? next.elevationM : Number(existing.elevation_m);
  const result = await db.query(
    `UPDATE project_storeys
        SET completion_pct = $1, status = $2, storey_name = $3, elevation_m = $4,
            updated_at = CURRENT_TIMESTAMP
      WHERE project_id = $5 AND storey_index = $6
      RETURNING id, storey_index, storey_name, elevation_m, completion_pct, status, ifc_storey_guid`,
    [next.completionPct, next.status, name, elevationM, projectId, index]
  );
  return result.rows[0];
}

async function saveFootprint(db, projectId, body) {
  const patch = normaliseFootprint(body);
  const project = await readProject(db, projectId);

  const footprint = patch.footprintGeojson !== undefined ? patch.footprintGeojson : project.footprint_geojson;
  const total = patch.totalStoreys !== undefined ? patch.totalStoreys : project.total_storeys;
  const height = patch.typicalStoreyHeightM !== undefined
    ? patch.typicalStoreyHeightM
    : Number(project.typical_storey_height_m);

  const result = await db.query(
    `UPDATE projects
        SET footprint_geojson = $1, total_storeys = $2, typical_storey_height_m = $3,
            updated_at = CURRENT_TIMESTAMP
      WHERE id = $4
      RETURNING id, footprint_geojson, total_storeys, typical_storey_height_m`,
    [footprint, total, height, projectId]
  );

  await provisionStoreys(db, projectId);
  return result.rows[0];
}

/**
 * Everything the twin screen needs in one read: the site, the levels, and per level the
 * materials, the money and the evidence behind it.
 */
async function twinSummary(db, projectId) {
  const project = await readProject(db, projectId);
  const storeys = await provisionStoreys(db, projectId);

  const [planned, measured, certificates, evidence, model, placement] = await Promise.all([
    db.query(
      `SELECT storey_id, material_type, component_name, unit, SUM(quantity) AS qty, COUNT(*) AS rows
         FROM bim_components
        WHERE project_id = $1 AND storey_id IS NOT NULL
        GROUP BY storey_id, material_type, component_name, unit`,
      [projectId]
    ).catch(() => ({ rows: [] })),
    db.query(
      `SELECT m.storey_id, i.description, i.unit, i.rate, SUM(m.qty) AS qty, COUNT(*) AS rows
         FROM boq_measurements m
         JOIN boq_items i ON i.id = m.boq_item_id
        WHERE m.project_id = $1 AND m.storey_id IS NOT NULL
        GROUP BY m.storey_id, i.description, i.unit, i.rate`,
      [projectId]
    ).catch(() => ({ rows: [] })),
    db.query(
      `SELECT DISTINCT m.storey_id, pc.id, pc.certificate_no, pc.status, pc.net_payable
         FROM boq_measurements m
         JOIN payment_certificates pc ON pc.id = m.certificate_id
        WHERE m.project_id = $1 AND m.storey_id IS NOT NULL
        ORDER BY pc.certificate_no`,
      [projectId]
    ).catch(() => ({ rows: [] })),
    // Field evidence may not be installed on an older database; a missing table is not an error
    // here, it is a project with no photos yet.
    db.query(
      `SELECT m.storey_id, COUNT(*) AS photos
         FROM evidence_attachments e
         JOIN boq_measurements m ON e.entity_type = 'measurement' AND e.entity_id = m.id
        WHERE e.project_id = $1
          AND m.storey_id IS NOT NULL
          AND e.gps_lat IS NOT NULL
          AND e.gps_lng IS NOT NULL
        GROUP BY m.storey_id`,
      [projectId]
    ).catch(() => ({ rows: [] })),
    db.query(
      `SELECT id, file_name FROM bim_models WHERE project_id = $1 ORDER BY id DESC LIMIT 1`,
      [projectId]
    ).catch(() => ({ rows: [] })),
    readPlacement(db, projectId)
  ]);

  const byStorey = { planned: new Map(), measured: new Map(), certificates: new Map(), evidence: new Map() };
  planned.rows.forEach((row) => {
    if (!byStorey.planned.has(row.storey_id)) byStorey.planned.set(row.storey_id, []);
    byStorey.planned.get(row.storey_id).push(row);
  });
  measured.rows.forEach((row) => {
    if (!byStorey.measured.has(row.storey_id)) byStorey.measured.set(row.storey_id, []);
    byStorey.measured.get(row.storey_id).push(row);
  });
  certificates.rows.forEach((row) => {
    if (!byStorey.certificates.has(row.storey_id)) byStorey.certificates.set(row.storey_id, []);
    byStorey.certificates.get(row.storey_id).push({
      id: row.id,
      certificateNo: row.certificate_no,
      status: row.status,
      netPayable: Number(row.net_payable) || 0
    });
  });
  evidence.rows.forEach((row) => byStorey.evidence.set(row.storey_id, Number(row.photos) || 0));

  const levels = storeys.map((row) => {
    const materials = mergeMaterials(byStorey.planned.get(row.id) || [], byStorey.measured.get(row.id) || []);
    const amount = Math.round(materials.reduce((total, material) => total + (material.amountEtb || 0), 0) * 100) / 100;
    const certificateRows = byStorey.certificates.get(row.id) || [];
    return {
      id: row.id,
      storeyIndex: Number(row.storey_index),
      name: row.storey_name,
      elevationM: Number(row.elevation_m),
      completionPct: Number(row.completion_pct),
      status: row.status,
      visualState: storeyVisualState({
        status: row.status,
        completionPct: Number(row.completion_pct)
      }),
      ifcStoreyGuid: row.ifc_storey_guid || null,
      materials,
      amountEtb: amount,
      certificates: certificateRows,
      certificateCount: new Set(certificateRows.map((entry) => entry.id)).size,
      evidencePhotos: byStorey.evidence.get(row.id) || 0
    };
  });

  const totalAmount = Math.round(levels.reduce((total, level) => total + level.amountEtb, 0) * 100) / 100;
  const latestModel = model.rows[0] || null;

  return {
    project: {
      id: project.id,
      name: project.name,
      footprintGeojson: project.footprint_geojson,
      totalStoreys: Number(project.total_storeys),
      typicalStoreyHeightM: Number(project.typical_storey_height_m)
    },
    // Mode A when a model is linked, Mode B when only the footprint is known.
    mode: latestModel && /\.(ifc|glb|gltf)$/i.test(String(latestModel.file_name || '')) ? 'ifc' : 'parametric',
    // The survey anchor and rotation the stage places from, when the project has them.
    placement,
    model: latestModel ? { id: latestModel.id, fileName: latestModel.file_name } : null,
    storeys: levels,
    timeline: buildTimeline(levels),
    totals: {
      storeys: levels.length,
      completed: levels.filter((level) => level.visualState === 'complete').length,
      active: levels.filter((level) => level.visualState === 'active').length,
      measuredEtb: totalAmount,
      evidencePhotos: levels.reduce((total, level) => total + level.evidencePhotos, 0),
      certificates: new Set(levels.flatMap((level) => level.certificates.map((entry) => entry.id))).size
    }
  };
}

// ---------------------------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------------------------

function createTwinProgressModule({ app, pool, verifyToken, requireProjectAccess, requireAdmin, audit }) {
  const projectAccess = (req) => req.params.projectId;

  const fail = (res, error) => {
    const status = (error && error.statusCode) || 500;
    if (status >= 500) console.error('[twin-progress]', error && error.message);
    res.status(status).json({ error: status >= 500 ? 'The 4D progress request could not be completed.' : error.message });
  };

  const auditEvent = async (req, event) => {
    if (!audit || !audit.record) return;
    try {
      await audit.record(pool, { ...event, req });
    } catch (err) {
      // Progress is not lost because its audit line failed.
      console.error('[twin-progress] audit write failed:', err && err.message);
    }
  };

  // The whole screen in one response: site, levels, materials, money, evidence.
  app.get('/api/projects/:projectId/twin', verifyToken, requireProjectAccess(projectAccess), async (req, res) => {
    try {
      res.json(await twinSummary(pool, Number(req.params.projectId)));
    } catch (err) {
      fail(res, err);
    }
  });

  app.get('/api/projects/:projectId/storeys', verifyToken, requireProjectAccess(projectAccess), async (req, res) => {
    try {
      const rows = await provisionStoreys(pool, Number(req.params.projectId));
      res.json(rows.map((row) => ({
        id: row.id,
        storeyIndex: Number(row.storey_index),
        name: row.storey_name,
        elevationM: Number(row.elevation_m),
        completionPct: Number(row.completion_pct),
        status: row.status,
        ifcStoreyGuid: row.ifc_storey_guid || null
      })));
    } catch (err) {
      fail(res, err);
    }
  });

  app.patch('/api/projects/:projectId/storeys/:storeyIndex', verifyToken, requireProjectAccess(projectAccess), requireAdmin, async (req, res) => {
    const projectId = Number(req.params.projectId);
    try {
      const storey = await updateStorey(pool, projectId, req.params.storeyIndex, req.body);
      await auditEvent(req, {
        action: 'twin.storey_progress',
        targetType: 'project_storey',
        targetId: storey.id,
        projectId,
        summary: `Logged ${storey.storey_name} at ${storey.completion_pct}% (${storey.status})`,
        detail: { storeyIndex: storey.storey_index, completionPct: storey.completion_pct, status: storey.status }
      });
      res.json({
        id: storey.id,
        storeyIndex: Number(storey.storey_index),
        name: storey.storey_name,
        elevationM: Number(storey.elevation_m),
        completionPct: Number(storey.completion_pct),
        status: storey.status,
        ifcStoreyGuid: storey.ifc_storey_guid || null
      });
    } catch (err) {
      fail(res, err);
    }
  });

  // The footprint is drawn on the map; this is where it becomes the twin's site.
  app.put('/api/projects/:projectId/footprint', verifyToken, requireProjectAccess(projectAccess), requireAdmin, async (req, res) => {
    const projectId = Number(req.params.projectId);
    try {
      const saved = await saveFootprint(pool, projectId, req.body);
      await auditEvent(req, {
        action: 'twin.footprint_saved',
        targetType: 'project',
        targetId: projectId,
        projectId,
        summary: `Footprint and ${saved.total_storeys} storeys set for the twin`,
        detail: { totalStoreys: Number(saved.total_storeys), heightM: Number(saved.typical_storey_height_m) }
      });
      res.json({
        project: {
          id: saved.id,
          footprintGeojson: saved.footprint_geojson,
          totalStoreys: Number(saved.total_storeys),
          typicalStoreyHeightM: Number(saved.typical_storey_height_m)
        }
      });
    } catch (err) {
      fail(res, err);
    }
  });

  return { twinSummary, provisionStoreys, updateStorey, saveFootprint, listStoreys };
}

module.exports = {
  createTwinProgressModule,
  twinSummary,
  readPlacement,
  provisionStoreys,
  updateStorey,
  saveFootprint,
  listStoreys,
  // helpers worth testing on their own
  STOREY_STATUSES,
  MAX_STOREYS,
  DEFAULT_STOREY_HEIGHT_M,
  storeyName,
  planStoreyRows,
  normalisePercent,
  normaliseStoreyUpdate,
  normaliseFootprint,
  mergeMaterials,
  buildTimeline,
  storeyVisualState,
  validFootprint,
  amountEtb
};
