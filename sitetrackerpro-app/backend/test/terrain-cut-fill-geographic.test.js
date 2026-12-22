'use strict';
/**
 * Cut and fill on a geographic (EPSG:4326) DEM.
 *
 * The stored raster is in degrees, but volumes and surface area must be in cubic and square
 * metres. Before the fix, a 100 m polygon produced a tiny degree-squared cell area, which
 * rounded the volume and surface area to zero even though the elevation values were right.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { encodeFloat32GeoTIFF } = require('../geotiff-write');
const createTerrainModule = require('../terrain');

function buildHarness(survey, tifPath, dir) {
  const routes = {};
  const app = {
    post(route, ...handlers) { routes[`POST ${route}`] = handlers[handlers.length - 1]; },
    get() {},
    delete() {},
    use() {}
  };
  const storage = {
    driver: 'stub',
    root: dir,
    objectKey: () => 'projects/1/terrain/test.tif',
    async materialise() { return { path: tifPath, cleanup: async () => {} }; },
    async writeBuffer() { return true; },
    async readBuffer() { return null; },
    async remove() { return true; },
    async removeProject() { return 0; }
  };
  const pool = {
    async query(sql, params = []) {
      if (/FROM terrain_surveys WHERE project_id = \$1 AND id = \$2/.test(sql)) {
        const match = Number(params[0]) === survey.project_id && Number(params[1]) === survey.id;
        return { rows: match ? [survey] : [] };
      }
      return { rows: [] };
    }
  };
  const terrain = createTerrainModule({
    app,
    pool,
    verifyToken: (req, res, next) => next && next(),
    requireProjectAccess: () => (req, res, next) => next && next(),
    uploadDir: dir,
    storage,
    baselineFallbackPath: null
  });

  async function call(body) {
    let status = 200;
    let payload = null;
    const res = {
      headersSent: false,
      status(code) { status = code; return res; },
      json(data) { payload = data; return res; }
    };
    const handler = routes['POST /api/projects/:id/terrain/cut-fill'];
    assert.ok(handler, 'cut-fill route is registered');
    await handler({ params: { id: String(survey.project_id) }, projectId: survey.project_id, body }, res);
    return { status, payload };
  }

  return { call, terrain };
}

test('cut and fill converts an EPSG:4326 cell from degrees to metres', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stp-cutf4326-'));
  const width = 40;
  const height = 40;
  const midLat = 8.98;
  const pixelY = 30 / 110540;
  const pixelX = 30 / (111320 * Math.cos((midLat * Math.PI) / 180));
  const west = 38.75;
  const north = 9.0;
  const values = new Float32Array(width * height).fill(2300); // flat 2300 m surface
  const tifPath = path.join(dir, 'dem.tif');
  fs.writeFileSync(tifPath, encodeFloat32GeoTIFF(values, { width, height, west, north, pixelX, pixelY }));

  const bounds = [west, north - height * pixelY, west + width * pixelX, north];
  const survey = {
    id: 9,
    project_id: 1,
    original_name: 'Test EPSG:4326 DEM',
    storage_key: 'projects/1/terrain/test.tif',
    preview_key: null,
    status: 'ready',
    epsg: 4326,
    crs: 'EPSG:4326',
    vertical_datum: null,
    width,
    height,
    pixel_size_x: pixelX,
    pixel_size_y: pixelY,
    bounds,
    no_data_value: null
  };
  const harness = buildHarness(survey, tifPath, dir);

  const centreLon = (bounds[0] + bounds[2]) / 2;
  const centreLat = (bounds[1] + bounds[3]) / 2;
  const half = 60; // 120 m × 120 m polygon, about 4 × 4 DEM cells
  const dLat = half / 110540;
  const dLon = half / (111320 * Math.cos((centreLat * Math.PI) / 180));
  const polygon = {
    type: 'Polygon',
    coordinates: [[
      [centreLon - dLon, centreLat - dLat],
      [centreLon + dLon, centreLat - dLat],
      [centreLon + dLon, centreLat + dLat],
      [centreLon - dLon, centreLat + dLat],
      [centreLon - dLon, centreLat - dLat]
    ]]
  };

  const { status, payload } = await harness.call({ surveyId: survey.id, targetElevation: 2290, polygon });
  assert.equal(status, 200, JSON.stringify(payload));

  // The shared engine entry point used by saved earthwork calculations must return exactly
  // the same response as the existing route.
  const shared = await harness.terrain.computeCutFillForProject({
    projectId: survey.project_id,
    body: { surveyId: survey.id, targetElevation: 2290, polygon }
  });
  assert.equal(shared.ok, true);
  assert.deepEqual(shared.data, payload, 'shared engine returns the same response as the old endpoint');
  assert.equal(shared.context.survey.id, survey.id);
  assert.equal(shared.context.polygon.type, 'Polygon');
  assert.equal(shared.context.inputCrs.code, 'EPSG:4326');

  const rejected = await harness.terrain.computeCutFillForProject({
    projectId: survey.project_id,
    body: { surveyId: 999, targetElevation: 2290, polygon }
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.status, 404);
  assert.match(rejected.error.error, /not found/i);
  assert.ok(payload.cellCount > 0, 'cells fall inside the polygon');
  assert.ok(payload.polygonAreaM2 > 14000 && payload.polygonAreaM2 < 14800,
    `polygon area is square metres, got ${payload.polygonAreaM2}`);
  assert.ok(payload.surfaceAreaM2 > 0, 'surface area is greater than zero');
  assert.ok(payload.cutVolumeM3 > 0, 'cut volume is greater than zero');
  assert.equal(payload.fillVolumeM3, 0);
  assert.ok(payload.cellSizeMetres.x > 25 && payload.cellSizeMetres.x < 35,
    `east-west cell size is metres, got ${payload.cellSizeMetres.x}`);
  assert.ok(payload.cellSizeMetres.y > 25 && payload.cellSizeMetres.y < 35,
    `north-south cell size is metres, got ${payload.cellSizeMetres.y}`);
  assert.equal(payload.minElevation, 2300);
  assert.equal(payload.maxElevation, 2300);
  assert.equal(payload.meanElevation, 2300);
  // 10 m of cut over the measured surface area.
  assert.ok(Math.abs(payload.cutVolumeM3 - payload.surfaceAreaM2 * 10) < 1,
    `cut volume matches 10 m over the surface area: ${payload.cutVolumeM3} vs ${payload.surfaceAreaM2 * 10}`);
});

test('cut and fill rejects a polygon smaller than one DEM cell', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stp-cutf-small-'));
  const width = 40;
  const height = 40;
  const midLat = 8.98;
  const pixelY = 30 / 110540;
  const pixelX = 30 / (111320 * Math.cos((midLat * Math.PI) / 180));
  const west = 38.75;
  const north = 9.0;
  const values = new Float32Array(width * height).fill(2300);
  const tifPath = path.join(dir, 'dem.tif');
  fs.writeFileSync(tifPath, encodeFloat32GeoTIFF(values, { width, height, west, north, pixelX, pixelY }));

  const bounds = [west, north - height * pixelY, west + width * pixelX, north];
  const survey = {
    id: 10,
    project_id: 1,
    original_name: 'Test EPSG:4326 DEM',
    storage_key: 'projects/1/terrain/test.tif',
    preview_key: null,
    status: 'ready',
    epsg: 4326,
    crs: 'EPSG:4326',
    vertical_datum: null,
    width,
    height,
    pixel_size_x: pixelX,
    pixel_size_y: pixelY,
    bounds,
    no_data_value: null
  };
  const harness = buildHarness(survey, tifPath, dir);

  // A 20 m × 20 m polygon around one cell quarter-centre: well under one 30 m cell.
  const lon = west + 10.25 * pixelX;
  const lat = north - 10.75 * pixelY;
  const dLat = 10 / 110540;
  const dLon = 10 / (111320 * Math.cos((lat * Math.PI) / 180));
  const polygon = {
    type: 'Polygon',
    coordinates: [[
      [lon - dLon, lat - dLat],
      [lon + dLon, lat - dLat],
      [lon + dLon, lat + dLat],
      [lon - dLon, lat + dLat],
      [lon - dLon, lat - dLat]
    ]]
  };

  const { status, payload } = await harness.call({ surveyId: survey.id, targetElevation: 2290, polygon });
  assert.equal(status, 400);
  assert.match(payload.error, /less than one DEM cell/i);
  assert.equal(payload.cutVolumeM3, undefined);
  assert.equal(payload.fillVolumeM3, undefined);
  assert.equal(payload.surfaceAreaM2, undefined);
});
