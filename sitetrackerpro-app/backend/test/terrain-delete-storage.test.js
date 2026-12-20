'use strict';
/**
 * Deleting a terrain survey must remove both stored objects: the clipped GeoTIFF and its
 * preview grid. This exercises the route against an S3-compatible storage stub so a change
 * that only deletes the database row fails here.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const createTerrainModule = require('../terrain');
const { createS3Storage, normaliseS3Config } = require('../storage');

function mockSdk() {
  const sent = [];
  class Command {
    constructor(input) { this.input = input; this.name = this.constructor.name; }
  }
  class DeleteObjectCommand extends Command {}
  class S3Client {
    async send(command) { sent.push(command); return {}; }
  }
  return { sdk: { S3Client, DeleteObjectCommand }, sent };
}

test('deleting a terrain survey removes the GeoTIFF and preview from S3', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stp-terrain-delete-'));
  const storageKey = 'projects/12/terrain/uuid-site.tif';
  const previewKey = `${storageKey}.preview.f32`;
  const survey = {
    id: 5,
    project_id: 12,
    original_name: 'Test site DEM',
    storage_key: storageKey,
    preview_key: previewKey,
    status: 'ready'
  };

  const routes = {};
  const app = {
    post() {},
    get() {},
    delete(route, ...handlers) { routes[`DELETE ${route}`] = handlers[handlers.length - 1]; },
    use() {}
  };

  const queries = [];
  const client = {
    async query(sql, params) { queries.push({ sql, params }); return { rows: [] }; },
    release() {}
  };
  const pool = {
    async query(sql, params = []) {
      if (/FROM terrain_surveys WHERE project_id = \$1 AND id = \$2/.test(sql)) {
        const match = Number(params[0]) === survey.project_id && Number(params[1]) === survey.id;
        return { rows: match ? [survey] : [] };
      }
      return { rows: [] };
    },
    async connect() { return client; }
  };

  const { sdk, sent } = mockSdk();
  const storage = createS3Storage({
    config: normaliseS3Config({
      S3_BUCKET: 'site-files',
      S3_ACCESS_KEY_ID: 'access-key',
      S3_SECRET_ACCESS_KEY: 'secret-key'
    }),
    sdk
  });

  createTerrainModule({
    app,
    pool,
    verifyToken: (req, res, next) => next && next(),
    requireProjectAccess: () => (req, res, next) => next && next(),
    uploadDir: dir,
    storage,
    baselineFallbackPath: null
  });

  const handler = routes['DELETE /api/terrain/:projectId/:surveyId'];
  assert.ok(handler, 'terrain delete route is registered');

  let status = 200;
  let payload = null;
  const res = {
    headersSent: false,
    status(code) { status = code; return res; },
    json(data) { payload = data; return res; }
  };
  await handler({ params: { projectId: String(survey.project_id), surveyId: String(survey.id) }, projectId: survey.project_id, body: {} }, res);

  assert.equal(status, 200, JSON.stringify(payload));
  assert.deepEqual(payload, { success: true, deleted: 1 });

  const deletes = sent.filter(command => command.name === 'DeleteObjectCommand');
  assert.equal(deletes.length, 2, 'both stored objects are deleted');
  assert.deepEqual(
    deletes.map(command => command.input).sort((a, b) => a.Key.localeCompare(b.Key)),
    [
      { Bucket: 'site-files', Key: previewKey },
      { Bucket: 'site-files', Key: storageKey }
    ].sort((a, b) => a.Key.localeCompare(b.Key))
  );

  // The survey row is removed after the objects have been deleted.
  const rowDelete = queries.find(entry => /DELETE FROM terrain_surveys/.test(entry.sql));
  assert.ok(rowDelete, 'the terrain survey row is deleted');
  assert.deepEqual(rowDelete.params, [survey.id, survey.project_id]);
});
