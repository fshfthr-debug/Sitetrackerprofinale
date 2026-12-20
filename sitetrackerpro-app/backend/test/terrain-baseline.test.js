'use strict';
/**
 * The Addis Ababa baseline clip.
 *
 * These tests exercise the real route against a synthetic 30 m GeoTIFF standing in for the
 * Copernicus GLO-30 tile, with a stub object store and a stub database. They check the two
 * things that can silently go wrong: the window not being 600 m on the ground, and the clip
 * being written with the wrong georeferencing (which would misplace every cut-and-fill cell).
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { fromFile } = require('geotiff');
const { encodeFloat32GeoTIFF } = require('../geotiff-write');

const createTerrainModule = require('../terrain');

const CELL_DEG = 30 / 111320;
const WEST = 38.70;
const NORTH = 9.05;
const SIZE = 400; // 400 × 30 m ≈ 12 km of square baseline

async function syntheticBaseline(dir) {
  const values = new Float32Array(SIZE * SIZE);
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) values[y * SIZE + x] = 2200 + (y * 0.2) + (x * 0.1);
  }
  const buffer = encodeFloat32GeoTIFF(values, {
    width: SIZE,
    height: SIZE,
    west: WEST,
    north: NORTH,
    pixelX: CELL_DEG,
    pixelY: CELL_DEG
  });
  const file = path.join(dir, 'addis_ababa_cop30.tif');
  fs.writeFileSync(file, buffer);
  return file;
}

function buildHarness({ baselineFile, position = { lon: 38.7578, lat: 8.9806 }, baselineFallbackPath = null }) {
  const routes = {};
  const writes = new Map();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stp-baseline-'));

  const storage = {
    driver: 'stub',
    root: dir,
    objectKey: ({ projectId, category, filename }) => `projects/${projectId}/${category}/test-${filename}`,
    async materialise(key) {
      if (!baselineFile) {
        const err = new Error('not found');
        err.notFound = true;
        throw err;
      }
      return { path: baselineFile, cleanup: async () => {} };
    },
    async writeBuffer(buffer, key) {
      writes.set(key, buffer);
      return key;
    },
    async readBuffer(key) {
      return writes.get(key);
    },
    async remove() { return true; }
  };

  const inserted = [];
  const pool = {
    async query(sql, params = []) {
      if (/AVG\(longitude\)/.test(sql)) {
        const row = position ? { lon: String(position.lon), lat: String(position.lat) } : { lon: null, lat: null };
        return { rows: [row] };
      }
      if (/INSERT INTO terrain_surveys/.test(sql)) {
        const row = {
          id: 11,
          project_id: params[0],
          original_name: params[1],
          storage_key: params[2],
          preview_key: params[3],
          file_bytes: params[4],
          crs: 'EPSG:4326',
          epsg: 4326,
          vertical_datum: params[5],
          width: params[6],
          height: params[7],
          pixel_size_x: params[8],
          pixel_size_y: params[9],
          bounds: JSON.parse(params[10]),
          band_count: 1,
          data_type: 'float 32-bit',
          no_data_value: params[11],
          z_min: params[12],
          z_max: params[13],
          z_mean: params[14],
          preview_width: params[15],
          preview_height: params[16],
          status: 'ready',
          source: params[17],
          licence: params[18],
          attribution: params[19],
          processing_history: JSON.parse(params[20]),
          preview_width_ok: true
        };
        inserted.push(row);
        return { rows: [row] };
      }
      return { rows: [] };
    }
  };

  const app = {
    post(route, ...handlers) { routes[`POST ${route}`] = handlers[handlers.length - 1]; },
    get(route, ...handlers) { routes[`GET ${route}`] = handlers[handlers.length - 1]; },
    delete(route, ...handlers) { routes[`DELETE ${route}`] = handlers[handlers.length - 1]; },
    use() {}
  };

  const module = createTerrainModule({
    app,
    pool,
    verifyToken: (req, res, next) => next && next(),
    requireProjectAccess: () => (req, res, next) => next && next(),
    uploadDir: dir,
    storage,
    baselineFallbackPath
  });

  async function call(route, { body = {}, projectId = 7 } = {}) {
    const handler = routes[`POST ${route}`];
    assert.ok(handler, `route ${route} is registered`);
    let status = 200;
    let payload = null;
    const res = {
      status(code) { status = code; return res; },
      json(data) { payload = data; return res; }
    };
    await handler({ params: { projectId: String(projectId) }, projectId, body }, res);
    return { status, payload };
  }

  return { module, call, writes, inserted, dir };
}

test('the 600 m window is 600 m on the ground, not 600 m of longitude', async () => {
  const harness = buildHarness({ baselineFile: null });
  assert.ok(harness.module.addisBaselineBounds);
  const [west, south, east, north] = harness.module.addisBaselineBounds(38.7578, 8.9806, 600);
  const metresNorth = (north - south) * 110540;
  const metresEast = (east - west) * 111320 * Math.cos((8.9806 * Math.PI) / 180);
  assert.ok(Math.abs(metresNorth - 600) < 1, `north–south is ${metresNorth} m`);
  assert.ok(Math.abs(metresEast - 600) < 1, `east–west is ${metresEast} m`);
});

test('a clip around the project is written, registered and georeferenced', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stp-cog-'));
  const baselineFile = await syntheticBaseline(dir);
  const harness = buildHarness({ baselineFile });

  const { status, payload } = await harness.call('/api/terrain/:projectId/baseline');

  assert.equal(status, 201, JSON.stringify(payload));
  assert.equal(payload.survey.epsg, 4326);
  assert.equal(payload.survey.source, 'Addis Ababa baseline (Copernicus GLO-30)');
  assert.ok(payload.survey.statistics.max > payload.survey.statistics.min);

  const [west, south, east, north] = payload.survey.bounds;
  const widthMetres = (east - west) * 111320 * Math.cos((8.9806 * Math.PI) / 180);
  const heightMetres = (north - south) * 110540;
  assert.ok(Math.abs(widthMetres - 600) < 40, `clip is ${widthMetres} m wide`);
  assert.ok(Math.abs(heightMetres - 600) < 40, `clip is ${heightMetres} m tall`);

  // The stored GeoTIFF must open with its own georeferencing, because cut & fill, benchmarks
  // and contours all read cells back from it by bounds rather than from the database.
  const clipKey = harness.inserted[0].storage_key;
  const stored = harness.writes.get(clipKey);
  assert.ok(stored && stored.length > 0, 'the clipped GeoTIFF was written');
  const clipFile = path.join(harness.dir, 'clip.tif');
  fs.writeFileSync(clipFile, stored);
  const tiff = await fromFile(clipFile);
  const image = await tiff.getImage();
  const clipBounds = image.getBoundingBox();
  assert.ok(Math.abs(clipBounds[0] - payload.survey.bounds[0]) < 1e-6, 'the TIFF west edge matches the row');
  assert.ok(Math.abs(clipBounds[3] - payload.survey.bounds[3]) < 1e-6, 'the TIFF north edge matches the row');
  assert.equal(image.getGeoKeys().GeographicTypeGeoKey, 4326);
  const [storedBand] = await image.readRasters({ samples: [0], interleave: false });
  assert.ok(Math.min(...storedBand) > 2000, 'stored clip keeps metre values instead of 8-bit clamping');
  assert.ok(Math.max(...storedBand) < 3000, 'stored clip keeps metre values in range');

  const previewKey = harness.inserted[0].preview_key;
  assert.ok(harness.writes.get(previewKey), 'the preview grid was written');
});

test('a missing baseline object is a clear 503 naming the bucket key', async () => {
  const harness = buildHarness({ baselineFile: null });
  const { status, payload } = await harness.call('/api/terrain/:projectId/baseline');
  assert.equal(status, 503);
  assert.match(payload.error, /basemaps\/terrain\/addis_ababa_cop30\.tif/);
  assert.equal(payload.baselineKey, 'basemaps/terrain/addis_ababa_cop30.tif');
});

test('the bundled baseline is used when the bucket copy is absent', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stp-cog-bundled-'));
  const baselineFile = await syntheticBaseline(dir);
  const harness = buildHarness({ baselineFile: null, baselineFallbackPath: baselineFile });
  const { status, payload } = await harness.call('/api/terrain/:projectId/baseline');
  assert.equal(status, 201, JSON.stringify(payload));
  assert.equal(payload.survey.source, 'Addis Ababa baseline (Copernicus GLO-30)');
  assert.ok(payload.survey.statistics.max > payload.survey.statistics.min);
});

test('a project outside Addis Ababa is refused with the extent', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stp-cog-outside-'));
  const baselineFile = await syntheticBaseline(dir);
  const harness = buildHarness({ baselineFile, position: { lon: 38.0, lat: 7.0 } });
  const { status, payload } = await harness.call('/api/terrain/:projectId/baseline');
  assert.equal(status, 422);
  assert.match(payload.error, /outside the Addis Ababa baseline extent/);
});

test('a project without coordinates is told what to add', async () => {
  const harness = buildHarness({ baselineFile: null, position: null });
  const { status, payload } = await harness.call('/api/terrain/:projectId/baseline');
  assert.equal(status, 422);
  assert.match(payload.error, /no coordinates/);
});
