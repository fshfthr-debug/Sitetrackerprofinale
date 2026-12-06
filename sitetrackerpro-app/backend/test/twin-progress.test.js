'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const twin = require('../twin-progress');

// ---------------------------------------------------------------------------------------------
// Levels
// ---------------------------------------------------------------------------------------------
test('a level index becomes the name a site engineer writes', () => {
  assert.equal(twin.storeyName(0), 'G');
  assert.equal(twin.storeyName(1), 'G+1');
  assert.equal(twin.storeyName(5), 'G+5');
});

test('G + 2 is three levels, because Ground counts', () => {
  const rows = twin.planStoreyRows({ totalStoreys: 3, heightM: 3.2 });
  assert.deepEqual(rows.map((row) => row.name), ['G', 'G+1', 'G+2']);
  assert.deepEqual(rows.map((row) => row.elevationM), [0, 3.2, 6.4]);
});

test('a non-numeric height falls back to the documented 3.2 m rather than NaN', () => {
  const rows = twin.planStoreyRows({ totalStoreys: 2, heightM: 'tall' });
  assert.equal(rows[1].elevationM, 3.2);
  assert.equal(twin.DEFAULT_STOREY_HEIGHT_M, 3.2);
});

test('an absurd storey count is capped, not drawn', () => {
  assert.equal(twin.planStoreyRows({ totalStoreys: 5000, heightM: 3 }).length, twin.MAX_STOREYS);
});

// ---------------------------------------------------------------------------------------------
// Progress edits
// ---------------------------------------------------------------------------------------------
test('marking a level complete sets it to 100', () => {
  const next = twin.normaliseStoreyUpdate({ status: 'completed' }, { completion_pct: 60, status: 'in_progress' });
  assert.equal(next.status, 'completed');
  assert.equal(next.completionPct, 100);
});

test('taking a level to 100 makes it complete without being told', () => {
  const next = twin.normaliseStoreyUpdate({ completionPct: 100 }, { completion_pct: 20, status: 'in_progress' });
  assert.equal(next.status, 'completed');
});

test('some work logged makes a level in progress; withdrawing it returns it to not started', () => {
  const started = twin.normaliseStoreyUpdate({ completionPct: 40 }, { completion_pct: 0, status: 'not_started' });
  assert.equal(started.status, 'in_progress');
  const withdrawn = twin.normaliseStoreyUpdate({ completionPct: 0 }, { completion_pct: 40, status: 'in_progress' });
  assert.equal(withdrawn.status, 'not_started');
});

test('a completed level pulled back below 100 stops claiming to be complete', () => {
  const next = twin.normaliseStoreyUpdate({ completionPct: 55 }, { completion_pct: 100, status: 'completed' });
  assert.equal(next.status, 'in_progress');
  assert.equal(next.completionPct, 55);
});

test('an unknown status and a non-numeric percentage are refused, not coerced', () => {
  assert.throws(() => twin.normaliseStoreyUpdate({ status: 'nearly' }), /status must be one of/);
  assert.throws(() => twin.normaliseStoreyUpdate({ completionPct: 'most' }), /completionPct must be a number/);
  try {
    twin.normaliseStoreyUpdate({ status: 'nearly' });
  } catch (err) {
    assert.equal(err.statusCode, 400);
  }
});

test('percentages outside 0..100 are clamped at the edge, not wrapped', () => {
  assert.equal(twin.normalisePercent(140), 100);
  assert.equal(twin.normalisePercent(-20), 0);
  assert.equal(twin.normalisePercent(null), null);
});

// ---------------------------------------------------------------------------------------------
// Materials and money
// ---------------------------------------------------------------------------------------------
test('planned and measured rows for the same material become one row', () => {
  const rows = twin.mergeMaterials(
    [{ material_type: 'Slab Rebar (Y10)', unit: 'kg', qty: '120.000' }],
    [{ description: 'slab rebar (y10)', unit: 'kg', rate: '95.50', qty: '110.000' }]
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].plannedQty, 120);
  assert.equal(rows[0].measuredQty, 110);
  assert.equal(rows[0].amountEtb, 10505);
  assert.ok(rows[0].nameAm, 'the standard library name should carry an Amharic translation');
  assert.ok(rows[0].nameOm);
});

test('a measured quantity with no matching plan row is still shown, priced at its own rate', () => {
  const rows = twin.mergeMaterials([], [{ description: 'Excavate to formation', unit: 'm3', rate: '310', qty: '42' }]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].hasPlan, false);
  assert.equal(rows[0].hasMeasurement, true);
  assert.equal(rows[0].amountEtb, 13020);
});

test('two measured lines against one material add up instead of overwriting', () => {
  const rows = twin.mergeMaterials([], [
    { description: 'Cement (Type I OPC)', unit: 'kg', rate: '20', qty: '50' },
    { description: 'Cement (Type I OPC)', unit: 'kg', rate: '20', qty: '25' }
  ]);
  assert.equal(rows[0].measuredQty, 75);
  assert.equal(rows[0].amountEtb, 1500);
});

test('the timeline spends cumulatively and keeps each level’s own amount', () => {
  const timeline = twin.buildTimeline([
    { storeyIndex: 0, name: 'G', elevationM: 0, status: 'verified', completionPct: 100, amountEtb: 1000 },
    { storeyIndex: 1, name: 'G+1', elevationM: 3.2, status: 'in_progress', completionPct: 40, amountEtb: 250.5 }
  ]);
  assert.equal(timeline[0].cumulativeEtb, 1000);
  assert.equal(timeline[1].amountEtb, 250.5);
  assert.equal(timeline[1].cumulativeEtb, 1250.5);
});

// ---------------------------------------------------------------------------------------------
// Footprint validation
// ---------------------------------------------------------------------------------------------
const square = {
  type: 'Polygon',
  coordinates: [[[38.75, 8.98], [38.7502, 8.98], [38.7502, 8.9802], [38.75, 8.9802], [38.75, 8.98]]]
};

test('a closed polygon and a Feature wrapping one are both accepted', () => {
  assert.equal(twin.validFootprint(square), true);
  assert.equal(twin.validFootprint({ type: 'Feature', geometry: square }), true);
});

test('a point, a bare ring of three points and a number are refused', () => {
  assert.equal(twin.validFootprint({ type: 'Point', coordinates: [38.75, 8.98] }), false);
  assert.equal(twin.validFootprint({ type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1]]] }), false);
  assert.equal(twin.validFootprint(7), false);
});

test('the footprint save refuses a storey count of zero and a height of forty metres', () => {
  assert.throws(() => twin.normaliseFootprint({ totalStoreys: 0 }), /totalStoreys must be/);
  assert.throws(() => twin.normaliseFootprint({ typicalStoreyHeightM: 40 }), /typicalStoreyHeightM/);
});

// ---------------------------------------------------------------------------------------------
// The whole screen in one read
// ---------------------------------------------------------------------------------------------
function fakeDb() {
  return {
    async query(sql, params) {
      const text = String(sql);
      if (/FROM projects WHERE id = \$1/.test(text)) {
        return {
          rows: [{
            id: 7,
            name: 'Awash Site',
            footprint_geojson: square,
            total_storeys: 3,
            typical_storey_height_m: '3.200'
          }]
        };
      }
      if (/FROM project_storeys/.test(text) && /ORDER BY storey_index/.test(text)) {
        return {
          rows: [
            { id: 11, storey_index: 0, storey_name: 'G', elevation_m: '0.000', completion_pct: '100.00', status: 'verified', ifc_storey_guid: null },
            { id: 12, storey_index: 1, storey_name: 'G+1', elevation_m: '3.200', completion_pct: '40.00', status: 'in_progress', ifc_storey_guid: 'guid-1' },
            { id: 13, storey_index: 2, storey_name: 'G+2', elevation_m: '6.400', completion_pct: '0.00', status: 'not_started', ifc_storey_guid: null }
          ]
        };
      }
      if (/FROM bim_components/.test(text)) {
        return { rows: [{ storey_id: 11, material_type: 'Cement (Type I OPC)', unit: 'kg', qty: '100', rows: '2' }] };
      }
      if (/FROM boq_measurements m/.test(text) && /JOIN boq_items/.test(text)) {
        return { rows: [{ storey_id: 11, description: 'Cement (Type I OPC)', unit: 'kg', rate: '18.5', qty: '80', rows: '1' }] };
      }
      if (/JOIN payment_certificates/.test(text)) {
        return { rows: [{ storey_id: 11, id: 5, certificate_no: 4, status: 'approved', net_payable: '504680.00' }] };
      }
      if (/FROM evidence_attachments/.test(text)) {
        return { rows: [{ storey_id: 11, photos: '3' }] };
      }
      if (/FROM bim_models/.test(text)) {
        return { rows: [{ id: 2, file_name: 'block-c.ifc' }] };
      }
      if (/FROM gis_georeferencing/.test(text)) {
        return {
          rows: [{
            crs: 'EPSG:32637',
            anchor_lat: '8.98000000',
            anchor_lon: '38.75000000',
            anchor_elevation: '2410.500',
            rotation_deg: '17.5000',
            scale: '1.00000000',
            north_reference: 'grid'
          }]
        };
      }
      if (/INSERT INTO project_storeys/.test(text)) return { rows: [] };
      throw new Error(`unexpected query: ${text.slice(0, 60)}`);
    }
  };
}

test('the twin summary rolls quantities, money, certificates and photos onto the right floor', async () => {
  const summary = await twin.twinSummary(fakeDb(), 7);

  assert.equal(summary.project.totalStoreys, 3);
  assert.equal(summary.mode, 'ifc');
  assert.equal(summary.model.fileName, 'block-c.ifc');
  assert.equal(summary.storeys.length, 3);

  const ground = summary.storeys[0];
  assert.equal(ground.name, 'G');
  assert.equal(ground.visualState, 'complete');
  assert.equal(ground.materials[0].plannedQty, 100);
  assert.equal(ground.materials[0].measuredQty, 80);
  assert.equal(ground.materials[0].amountEtb, 1480);
  assert.equal(ground.amountEtb, 1480);
  assert.equal(ground.certificateCount, 1);
  assert.equal(ground.certificates[0].certificateNo, 4);
  assert.equal(ground.evidencePhotos, 3);

  assert.equal(summary.storeys[1].visualState, 'active');
  assert.equal(summary.storeys[2].visualState, 'not_started');

  // The survey record travels with the summary so the stage can place from it.
  assert.equal(summary.placement.configured, true);
  assert.equal(summary.placement.usable, true);
  assert.equal(summary.placement.source, 'georeferencing');
  assert.equal(summary.placement.anchor.lat, 8.98);
  assert.equal(summary.placement.anchor.lon, 38.75);
  assert.equal(summary.placement.anchor.elevation, 2410.5);
  assert.equal(summary.placement.rotationDeg, 17.5);
  assert.equal(summary.placement.scale, 1);
  assert.equal(summary.placement.northReference, 'grid');

  assert.deepEqual(summary.timeline.map((row) => row.cumulativeEtb), [1480, 1480, 1480]);
  assert.equal(summary.totals.measuredEtb, 1480);
  assert.equal(summary.totals.completed, 1);
  assert.equal(summary.totals.evidencePhotos, 3);
});

test('a project with no survey record says so, rather than inventing a placement', async () => {
  const db = fakeDb();
  const original = db.query;
  db.query = async (sql, params) => {
    if (/FROM gis_georeferencing/.test(String(sql))) return { rows: [] };
    return original(sql, params);
  };
  const summary = await twin.twinSummary(db, 7);
  assert.equal(summary.placement.configured, false);
  assert.equal(summary.placement.usable, false);
  assert.equal(summary.placement.source, 'footprint');
});

test('half a survey record is kept but not used to place the building', async () => {
  const db = fakeDb();
  const original = db.query;
  db.query = async (sql, params) => {
    if (/FROM gis_georeferencing/.test(String(sql))) {
      return { rows: [{ crs: 'EPSG:32637', anchor_lat: '8.98', anchor_lon: '38.75', rotation_deg: null, scale: null }] };
    }
    return original(sql, params);
  };
  const summary = await twin.twinSummary(db, 7);
  assert.equal(summary.placement.configured, true);
  assert.equal(summary.placement.usable, false);
  assert.equal(summary.placement.source, 'footprint');
  // A missing rotation is named, not replaced with a zero that would look surveyed.
  assert.equal(summary.placement.rotationDeg, null);
  assert.match(summary.placement.reason, /anchor or no rotation/);
});

test('a database without a georeferencing table reads as no survey record', async () => {
  const db = fakeDb();
  const original = db.query;
  db.query = async (sql, params) => {
    if (/FROM gis_georeferencing/.test(String(sql))) throw new Error('relation "gis_georeferencing" does not exist');
    return original(sql, params);
  };
  const summary = await twin.twinSummary(db, 7);
  assert.equal(summary.placement.configured, false);
});

test('a project with no linked model reports the parametric mode, not an empty IFC one', async () => {
  const db = fakeDb();
  const original = db.query;
  db.query = async (sql, params) => {
    if (/FROM bim_models/.test(String(sql))) return { rows: [] };
    return original(sql, params);
  };
  const summary = await twin.twinSummary(db, 7);
  assert.equal(summary.mode, 'parametric');
  assert.equal(summary.model, null);
});
