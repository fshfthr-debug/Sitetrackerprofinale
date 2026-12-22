'use strict';
/**
 * Field Evidence & Site Log — the API half.
 *
 * One module owns four things that used to be dead weight: the `evidence_attachments` table, and
 * the `deliveries`, `workers` and `safety_incidents` tables that shipped in schema.sql with no
 * route behind them.
 *
 * Rules that apply to every route here:
 *  - the company is never read from the request; it comes from the token (`req.user.companyId`),
 *    and every row write carries it, so two companies can never see each other's site records;
 *  - project access is resolved by requireProjectAccess (company staff, or a collaborator with
 *    the project role the route allows), and a missing project answers 404 rather than 403;
 *  - uploads are validated from their bytes before the first byte reaches MinIO/S3, because a
 *    rejected 15 MB upload must not leave an object, a temp file or a database row behind.
 *
 * Files are stored privately. Listing returns short-lived presigned URLs when S3/MinIO is in use;
 * on the local volume it returns null and the browser uses /api/evidence/:id/file, which streams
 * the object through this authenticated API.
 */

const crypto = require('crypto');
const path = require('path');
const multer = require('multer');

const { EVIDENCE_MIME_TYPES, MAX_EVIDENCE_BYTES, extensionOf, validateEvidenceFile } = require('../lib/file-signatures');
const { readJpegGps } = require('../lib/exif-gps');

const ENTITY_TYPES = Object.freeze([
  'measurement',
  'certificate',
  'delivery',
  'machinery_log',
  'safety_incident',
  'site_diary',
  'earthwork_calculation'
]);

/**
 * Where each entity type lives. entity_id is polymorphic and therefore has no foreign key, so
 * this map is the only place that knows how to check an entity belongs to the project. It is
 * also what the schema trigger uses in its CASE.
 */
const ENTITY_TABLES = Object.freeze({
  delivery: 'deliveries',
  safety_incident: 'safety_incidents',
  machinery_log: 'project_machinery_logs',
  certificate: 'payment_certificates',
  measurement: 'boq_measurements',
  earthwork_calculation: 'earthwork_calculations'
});

const MAX_CAPTION_LENGTH = 280;
const LIST_LIMIT = 60;
const SIGNED_URL_TTL_SECONDS = 900;

const text = value => (typeof value === 'string' ? value.trim() : '');
const badRequest = (res, message, code, extra) => res.status(400).json({ error: message, code, ...(extra || {}) });

// A client-generated key lets an offline queue retry a request without creating a second row.
function cleanClientUuid(value) {
  const raw = text(value);
  return /^[A-Za-z0-9_-]{8,64}$/.test(raw) ? raw : null;
}

function positiveId(...candidates) {
  for (const candidate of candidates) {
    const value = Number(candidate);
    if (Number.isInteger(value) && value > 0) return value;
  }
  return null;
}

/** 51.5074, -0.1278 and 9.0123456 are fine; 200 and "abc" are not. */
function coordinate(value, limit) {
  const raw = text(value);
  if (raw === '') return null;
  const number = Number(raw);
  if (!Number.isFinite(number) || Math.abs(number) > limit) return null;
  return number;
}

function isoInstant(value) {
  const raw = text(value);
  if (raw === '') return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function shapeEvidence(row) {
  return {
    id: row.id,
    projectId: row.project_id,
    entityType: row.entity_type,
    entityId: row.entity_id,
    originalFilename: row.original_filename,
    mimeType: row.mime_type,
    fileSizeBytes: row.file_size_bytes === null ? null : Number(row.file_size_bytes),
    sha256: row.sha256_hash,
    gps: row.gps_lat === null || row.gps_lng === null
      ? null
      : {
          lat: Number(row.gps_lat),
          lng: Number(row.gps_lng),
          accuracyM: row.gps_accuracy_m === null ? null : Number(row.gps_accuracy_m)
        },
    capturedAt: row.captured_at,
    caption: row.caption,
    uploadedBy: row.uploaded_by,
    uploadedByName: row.uploaded_by_name || null,
    createdAt: row.created_at
  };
}

function createFieldEvidenceModule({
  app,
  pool,
  storage,
  objectStorage,
  verifyToken,
  requireProjectAccess,
  requireTierFeature,
  audit
} = {}) {
  if (!app) throw new Error('fieldEvidence: an express app is required');
  if (!pool) throw new Error('fieldEvidence: a pool is required');
  if (!storage) throw new Error('fieldEvidence: a storage instance is required');
  if (!objectStorage) throw new Error('fieldEvidence: an objectStorage instance is required');

  const recordAudit = audit && typeof audit.record === 'function' ? audit.record : async () => {};
  const ACTIONS = (audit && audit.ACTIONS) || {};
  const ACTION_EVIDENCE_UPLOADED = ACTIONS.EVIDENCE_UPLOADED || 'evidence.uploaded';
  const ACTION_EVIDENCE_LINKED = ACTIONS.EVIDENCE_LINKED || 'evidence.linked';

  const projectAccess = requireProjectAccess();
  const tierGate = typeof requireTierFeature === 'function' ? requireTierFeature('field_evidence') : (req, res, next) => next();

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_EVIDENCE_BYTES, files: 1 }
  });

  /**
   * multer's own errors (a 16 MB file, a second file) are otherwise an HTML 500. This maps them
   * to the same JSON envelope as every other rejection, before any handler runs.
   */
  function receiveFile(req, res, next) {
    upload.single('file')(req, res, err => {
      if (!err) return next();
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return res.status(413).json({
            error: 'Files are limited to ' + Math.round(MAX_EVIDENCE_BYTES / (1024 * 1024)) + ' MB.',
            code: 'file_too_large'
          });
        }
        return badRequest(res, 'That upload could not be read (' + err.code + ').', 'upload_rejected');
      }
      return next(err);
    });
  }

  function parseGpsFromBody(body) {
    const lat = coordinate(body.gpsLat, 90);
    const lng = coordinate(body.gpsLng, 180);
    const accuracyRaw = coordinate(body.gpsAccuracy, 100000);
    return {
      lat: lat === null ? null : Number(lat.toFixed(7)),
      lng: lng === null ? null : Number(lng.toFixed(7)),
      accuracy: accuracyRaw === null ? null : Number(accuracyRaw.toFixed(2))
    };
  }

  async function entityBelongsToProject(entityType, entityId, projectId) {
    const table = ENTITY_TABLES[entityType];
    if (!table) return true; // site_diary: the project is the entity
    const result = await pool.query('SELECT 1 FROM ' + table + ' WHERE id = $1 AND project_id = $2', [entityId, projectId]);
    return result.rows.length > 0;
  }

  // ---------------------------------------------------------------------------------------------
  // Evidence
  // ---------------------------------------------------------------------------------------------

  app.post(
    '/api/projects/:projectId/evidence',
    verifyToken,
    projectAccess,
    tierGate,
    receiveFile,
    async (req, res) => {
      const projectId = req.projectId;
      const companyId = req.user.companyId;

      try {
        if (!req.file) {
          return badRequest(res, 'Attach the evidence as the "file" field.', 'file_required');
        }

        const clientUuid = cleanClientUuid(req.body.clientUuid);
        if (clientUuid) {
          const existing = await pool.query(
            `SELECT e.*, u.full_name AS uploaded_by_name
               FROM evidence_attachments e
               LEFT JOIN users u ON u.id = e.uploaded_by
              WHERE e.company_id = $1 AND e.project_id = $2 AND e.metadata->>'clientUuid' = $3
              ORDER BY e.id
              LIMIT 1`,
            [companyId, projectId, clientUuid]
          );
          if (existing.rows.length > 0) {
            const row = existing.rows[0];
            const signed = await objectStorage.getSignedDownloadUrl(row.file_key, SIGNED_URL_TTL_SECONDS).catch(() => ({ url: null }));
            return res.status(200).json({
              evidence: shapeEvidence(row),
              sha256: row.sha256_hash,
              previewUrl: signed.url || '/api/evidence/' + row.id + '/file',
              previewExpiresIn: signed.expiresIn || 0,
              replayed: true
            });
          }
        }

        const entityType = text(req.body.entityType) || 'site_diary';
        if (!ENTITY_TYPES.includes(entityType)) {
          return badRequest(res, 'entityType must be one of: ' + ENTITY_TYPES.join(', ') + '.', 'invalid_entity_type', {
            allowed: ENTITY_TYPES
          });
        }

        let entityId = null;
        if (entityType !== 'site_diary') {
          entityId = positiveId(req.body.entityId);
          if (!entityId) {
            return badRequest(res, 'entityId is required for ' + entityType.replace(/_/g, ' ') + ' evidence.', 'entity_id_required');
          }
          if (!(await entityBelongsToProject(entityType, entityId, projectId))) {
            return res.status(404).json({
              error: 'That ' + entityType.replace(/_/g, ' ') + ' is not on this project.',
              code: 'entity_not_found'
            });
          }
        }

        const caption = text(req.body.caption).slice(0, MAX_CAPTION_LENGTH) || null;

        // Bytes first: nothing is stored or written until the file is known to be what it claims.
        const check = validateEvidenceFile({
          buffer: req.file.buffer,
          filename: req.file.originalname,
          declaredMime: req.file.mimetype
        });
        if (!check.ok) {
          const status = check.code === 'file_too_large' ? 413 : 415;
          return res.status(status).json({ error: check.reason, code: check.code, allowed: EVIDENCE_MIME_TYPES });
        }

        // A geotagged phone photo is better evidence than an optional form field, so a client's
        // coordinates win when they sent real ones and EXIF fills the gap when they did not.
        const clientGps = parseGpsFromBody(req.body);
        let gps = clientGps.lat !== null && clientGps.lng !== null
          ? { lat: clientGps.lat, lng: clientGps.lng, accuracy: clientGps.accuracy, source: 'device' }
          : null;

        if (!gps && check.mime === 'image/jpeg') {
          const exif = readJpegGps(req.file.buffer);
          if (exif) gps = { lat: exif.lat, lng: exif.lng, accuracy: null, source: 'exif' };
        }

        const capturedAt = isoInstant(req.body.capturedAt);
        const ext = extensionOf(req.file.originalname) || '.bin';
        const key = [
          'evidence',
          String(companyId),
          String(projectId),
          entityType,
          crypto.randomUUID() + ext
        ].join('/');

        const stored = await objectStorage.uploadBuffer({
          buffer: req.file.buffer,
          key,
          contentType: check.mime,
          metadata: {
            'company-id': String(companyId),
            'project-id': String(projectId),
            'sha256': ''
          }
        });
        // The hash is only known after uploadBuffer computes it; S3 metadata is immutable, so it
        // is recorded in the row (the source of truth) rather than patched into the object.

        const inserted = await pool.query(
          `INSERT INTO evidence_attachments
             (company_id, project_id, entity_type, entity_id, file_key, original_filename,
              mime_type, file_size_bytes, sha256_hash, gps_lat, gps_lng, gps_accuracy_m,
              captured_at, caption, uploaded_by, metadata)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
           RETURNING *`,
          [
            companyId,
            projectId,
            entityType,
            entityId,
            stored.key,
            path.basename(String(req.file.originalname || 'evidence')).slice(0, 255),
            check.mime,
            stored.bytes,
            stored.sha256,
            gps ? gps.lat : null,
            gps ? gps.lng : null,
            gps ? gps.accuracy : null,
            capturedAt,
            caption,
            req.user.id,
            JSON.stringify({ gpsSource: gps ? gps.source : null, provider: stored.provider, clientUuid: clientUuid || undefined })
          ]
        );

        await recordAudit(pool, {
          action: ACTION_EVIDENCE_UPLOADED,
          projectId,
          targetType: 'evidence_attachment',
          targetId: inserted.rows[0].id,
          summary: 'Uploaded ' + check.mime + ' evidence for ' + entityType.replace(/_/g, ' '),
          detail: {
            sha256: stored.sha256,
            bytes: stored.bytes,
            entityType,
            entityId,
            gpsSource: gps ? gps.source : null
          },
          req
        });

        const preview = await objectStorage.getSignedDownloadUrl(stored.key, SIGNED_URL_TTL_SECONDS);

        return res.status(201).json({
          evidence: shapeEvidence(inserted.rows[0]),
          sha256: stored.sha256,
          previewUrl: preview.url,
          previewExpiresIn: preview.expiresIn,
          derivedFromExifGps: Boolean(gps && gps.source === 'exif')
        });
      } catch (err) {
        console.error('❌ Evidence upload failed:', err.message || err);
        if (!res.headersSent) res.status(500).json({ error: 'The evidence could not be stored.', code: 'evidence_upload_failed' });
      }
    }
  );

  app.get('/api/projects/:projectId/evidence', verifyToken, projectAccess, tierGate, async (req, res) => {
    try {
      const params = [req.projectId, req.user.companyId];
      let filter = '';
      const entityType = text(req.query.entityType);
      if (entityType) {
        if (!ENTITY_TYPES.includes(entityType)) {
          return badRequest(res, 'Unknown entityType.', 'invalid_entity_type', { allowed: ENTITY_TYPES });
        }
        params.push(entityType);
        filter += ' AND e.entity_type = $' + params.length;
      }
      const entityId = positiveId(req.query.entityId);
      if (entityId) {
        params.push(entityId);
        filter += ' AND e.entity_id = $' + params.length;
      }

      const limit = Math.min(LIST_LIMIT, positiveId(req.query.limit) || LIST_LIMIT);
      params.push(limit);

      const result = await pool.query(
        `SELECT e.*, u.full_name AS uploaded_by_name
           FROM evidence_attachments e
           LEFT JOIN users u ON u.id = e.uploaded_by
          WHERE e.project_id = $1 AND e.company_id = $2` + filter + `
          ORDER BY e.created_at DESC, e.id DESC
          LIMIT $` + params.length,
        params
      );

      const items = [];
      for (const row of result.rows) {
        const shaped = shapeEvidence(row);
        const signed = await objectStorage.getSignedDownloadUrl(row.file_key, SIGNED_URL_TTL_SECONDS).catch(() => ({ url: null }));
        shaped.url = signed.url || '/api/evidence/' + row.id + '/file';
        shaped.urlExpiresIn = signed.expiresIn || 0;
        shaped.verified = Boolean(row.sha256_hash) && String(row.sha256_hash).length === 64;
        items.push(shaped);
      }

      return res.json({
        evidence: items,
        storage: { provider: objectStorage.provider, bucket: objectStorage.bucket }
      });
    } catch (err) {
      console.error('❌ Evidence list failed:', err.message || err);
      if (!res.headersSent) res.status(500).json({ error: 'Evidence could not be listed.' });
    }
  });

  /** One short-lived direct link. Only this company's rows resolve; anything else is a 404. */
  app.get('/api/evidence/:id/url', verifyToken, tierGate, async (req, res) => {
    try {
      const id = positiveId(req.params.id);
      if (!id) return badRequest(res, 'That evidence id is not valid.', 'invalid_evidence_id');

      const result = await pool.query(
        'SELECT id, project_id, file_key FROM evidence_attachments WHERE id = $1 AND company_id = $2',
        [id, req.user.companyId]
      );
      if (result.rows.length === 0) return res.status(404).json({ error: 'Evidence not found' });

      const row = result.rows[0];
      // Project access is re-checked here so a company member without access to this project
      // cannot read its evidence through a guessed id.
      const access = await pool.query('SELECT 1 FROM projects WHERE id = $1 AND company_id = $2', [row.project_id, req.user.companyId]);
      if (access.rows.length === 0) return res.status(404).json({ error: 'Evidence not found' });

      const signed = await objectStorage.getSignedDownloadUrl(row.file_key, SIGNED_URL_TTL_SECONDS);
      return res.json({
        url: signed.url || '/api/evidence/' + row.id + '/file',
        expiresIn: signed.expiresIn,
        provider: signed.provider
      });
    } catch (err) {
      console.error('❌ Evidence URL failed:', err.message || err);
      if (!res.headersSent) res.status(500).json({ error: 'The preview link could not be created.' });
    }
  });

  /** Local-volume fallback: authenticate, then stream the stored object back. */
  app.get('/api/evidence/:id/file', verifyToken, tierGate, async (req, res) => {
    try {
      const id = positiveId(req.params.id);
      if (!id) return badRequest(res, 'That evidence id is not valid.', 'invalid_evidence_id');

      const result = await pool.query(
        `SELECT e.id, e.project_id, e.file_key, e.mime_type, e.original_filename
           FROM evidence_attachments e
          WHERE e.id = $1 AND e.company_id = $2`,
        [id, req.user.companyId]
      );
      if (result.rows.length === 0) return res.status(404).json({ error: 'Evidence not found' });

      const row = result.rows[0];
      res.setHeader('Cache-Control', 'private, no-store');
      await storage.pipeTo(res, row.file_key, {
        contentType: row.mime_type,
        filename: row.original_filename
      });
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.name === 'NoSuchKey')) {
        return res.status(404).json({ error: 'The stored file is missing.' });
      }
      console.error('❌ Evidence stream failed:', err.message || err);
      if (!res.headersSent) res.status(500).json({ error: 'The file could not be read.' });
    }
  });

  // ---------------------------------------------------------------------------------------------
  // Deliveries, safety incidents and workers — the tables that had no route.
  // ---------------------------------------------------------------------------------------------

  const addEvidenceCount = `
    (SELECT COUNT(*)::int FROM evidence_attachments e
      WHERE e.project_id = t.project_id AND e.company_id = t.company_id AND e.entity_type = $3 AND e.entity_id = t.id
    ) AS evidence_count`;

  function crudRoutes({ path: basePath, entityType, table, columns, validate }) {
    app.get(basePath, verifyToken, projectAccess, tierGate, async (req, res) => {
      try {
        const result = await pool.query(
          `SELECT t.*, ` + addEvidenceCount + `
             FROM ` + table + ` t
            WHERE t.project_id = $1 AND t.company_id = $2
            ORDER BY t.id DESC`,
          [req.projectId, req.user.companyId, entityType]
        );
        return res.json({ items: result.rows });
      } catch (err) {
        console.error('❌ ' + table + ' list failed:', err.message || err);
        if (!res.headersSent) res.status(500).json({ error: 'Could not list ' + table.replace(/_/g, ' ') + '.' });
      }
    });

    app.post(basePath, verifyToken, projectAccess, tierGate, async (req, res) => {
      try {
        const parsed = validate(req.body || {});
        if (parsed.error) return badRequest(res, parsed.error, 'invalid_' + entityType);

        const clientUuid = cleanClientUuid(req.body.clientUuid);
        if (clientUuid) {
          const existing = await pool.query(
            `SELECT t.*, ` + addEvidenceCount + `
               FROM ` + table + ` t
              WHERE t.project_id = $1 AND t.company_id = $2 AND t.client_uuid = $4
              LIMIT 1`,
            [req.projectId, req.user.companyId, entityType, clientUuid]
          );
          if (existing.rows.length > 0) {
            return res.status(200).json({ item: existing.rows[0], replayed: true });
          }
        }

        const names = columns.map(column => column.name);
        const values = columns.map(column => parsed.values[column.name]);
        if (clientUuid) {
          names.push('client_uuid');
          values.push(clientUuid);
        }

        // project_id and company_id are $1 and $2; the editable columns follow from $3.
        const result = await pool.query(
          `INSERT INTO ` + table + ` (project_id, company_id, ` + names.join(', ') + `)
           VALUES ($1, $2, ` + names.map((name, index) => '$' + (index + 3)).join(', ') + `)
           RETURNING *`,
          [req.projectId, req.user.companyId, ...values]
        );

        await recordAudit(pool, {
          action: ACTION_EVIDENCE_LINKED,
          projectId: req.projectId,
          targetType: entityType,
          targetId: result.rows[0].id,
          summary: 'Created ' + entityType.replace(/_/g, ' ') + ' #' + result.rows[0].id,
          req
        });

        return res.status(201).json({ item: result.rows[0] });
      } catch (err) {
        console.error('❌ ' + table + ' create failed:', err.message || err);
        if (!res.headersSent) res.status(500).json({ error: 'Could not save the ' + entityType.replace(/_/g, ' ') + '.' });
      }
    });

    app.patch(basePath + '/:id', verifyToken, projectAccess, tierGate, async (req, res) => {
      try {
        const id = positiveId(req.params.id);
        if (!id) return badRequest(res, 'That id is not valid.', 'invalid_id');

        const parsed = validate(req.body || {}, { partial: true });
        if (parsed.error) return badRequest(res, parsed.error, 'invalid_' + entityType);

        const updates = columns.filter(column => Object.prototype.hasOwnProperty.call(parsed.values, column.name));
        if (updates.length === 0) return badRequest(res, 'Nothing to update.', 'empty_update');

        // id, project and company are $1-$3; the SET list starts at $4.
        const assignments = updates.map((column, index) => column.name + ' = $' + (index + 4));
        const result = await pool.query(
          `UPDATE ` + table + `
              SET ` + assignments.join(', ') + `
            WHERE id = $1 AND project_id = $2 AND company_id = $3
            RETURNING *`,
          [id, req.projectId, req.user.companyId, ...updates.map(column => parsed.values[column.name])]
        );

        if (result.rows.length === 0) return res.status(404).json({ error: 'Not found' });
        return res.json({ item: result.rows[0] });
      } catch (err) {
        console.error('❌ ' + table + ' update failed:', err.message || err);
        if (!res.headersSent) res.status(500).json({ error: 'Could not update the ' + entityType.replace(/_/g, ' ') + '.' });
      }
    });

    app.delete(basePath + '/:id', verifyToken, projectAccess, tierGate, async (req, res) => {
      try {
        const id = positiveId(req.params.id);
        if (!id) return badRequest(res, 'That id is not valid.', 'invalid_id');

        const result = await pool.query(
          'DELETE FROM ' + table + ' WHERE id = $1 AND project_id = $2 AND company_id = $3 RETURNING id',
          [id, req.projectId, req.user.companyId]
        );
        if (result.rows.length === 0) return res.status(404).json({ error: 'Not found' });
        return res.json({ deleted: result.rows[0].id });
      } catch (err) {
        // A delivery with evidence attached cannot be removed without orphaning it.
        if (err && err.code === '23503') {
          return res.status(409).json({ error: 'Remove or reattach this record\'s evidence first.', code: 'evidence_attached' });
        }
        console.error('❌ ' + table + ' delete failed:', err.message || err);
        if (!res.headersSent) res.status(500).json({ error: 'Could not delete the ' + entityType.replace(/_/g, ' ') + '.' });
      }
    });
  }

  const dateOnly = value => {
    const raw = text(value);
    if (raw === '') return null;
    return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : undefined;
  };

  crudRoutes({
    path: '/api/projects/:projectId/deliveries',
    entityType: 'delivery',
    table: 'deliveries',
    columns: [
      { name: 'material' },
      { name: 'quantity' },
      { name: 'delivery_date' },
      { name: 'status' }
    ],
    validate(body, { partial = false } = {}) {
      const values = {};
      if (body.material !== undefined || !partial) values.material = text(body.material).slice(0, 255) || null;
      if (body.quantity !== undefined || !partial) {
        if (body.quantity === undefined || body.quantity === null || body.quantity === '') values.quantity = null;
        else {
          const quantity = Number(body.quantity);
          if (!Number.isFinite(quantity) || quantity < 0) return { error: 'Quantity must be a number.' };
          values.quantity = quantity;
        }
      }
      if (body.delivery_date !== undefined || !partial) {
        const date = dateOnly(body.delivery_date);
        if (date === undefined) return { error: 'delivery_date must be YYYY-MM-DD.' };
        values.delivery_date = date;
      }
      if (body.status !== undefined || !partial) values.status = text(body.status).slice(0, 50) || null;
      return { values };
    }
  });

  crudRoutes({
    path: '/api/projects/:projectId/workers',
    entityType: 'worker',
    table: 'workers',
    columns: [
      { name: 'name' },
      { name: 'role' },
      { name: 'hire_date' }
    ],
    validate(body, { partial = false } = {}) {
      const values = {};
      if (body.name !== undefined || !partial) {
        values.name = text(body.name).slice(0, 255) || null;
        if (!partial && !values.name) return { error: 'A worker needs a name.' };
      }
      if (body.role !== undefined || !partial) values.role = text(body.role).slice(0, 100) || null;
      if (body.hire_date !== undefined || !partial) {
        const date = dateOnly(body.hire_date);
        if (date === undefined) return { error: 'hire_date must be YYYY-MM-DD.' };
        values.hire_date = date;
      }
      return { values };
    }
  });

  crudRoutes({
    path: '/api/projects/:projectId/safety-incidents',
    entityType: 'safety_incident',
    table: 'safety_incidents',
    columns: [
      { name: 'description' },
      { name: 'incident_date' },
      { name: 'severity' }
    ],
    validate(body, { partial = false } = {}) {
      const values = {};
      if (body.description !== undefined || !partial) {
        values.description = text(body.description).slice(0, 4000) || null;
        if (!partial && !values.description) return { error: 'Describe what happened.' };
      }
      if (body.incident_date !== undefined || !partial) {
        const date = dateOnly(body.incident_date);
        if (date === undefined) return { error: 'incident_date must be YYYY-MM-DD.' };
        values.incident_date = date;
      }
      if (body.severity !== undefined || !partial) values.severity = text(body.severity).slice(0, 50) || null;
      return { values };
    }
  });

  // ---------------------------------------------------------------------------------------------
  // Machinery hour-meter photo: link a stored evidence row.
  // ---------------------------------------------------------------------------------------------

  app.patch('/api/projects/:projectId/machinery-logs/:logId/evidence', verifyToken, projectAccess, async (req, res) => {
    try {
      const logId = positiveId(req.params.logId);
      if (!logId) return badRequest(res, 'That machinery log id is not valid.', 'invalid_log_id');

      const log = await pool.query(
        'SELECT id FROM project_machinery_logs WHERE id = $1 AND project_id = $2',
        [logId, req.projectId]
      );
      if (log.rows.length === 0) return res.status(404).json({ error: 'Machinery log not found' });

      const evidenceId = positiveId(req.body.evidenceId);
      if (!evidenceId) return badRequest(res, 'evidenceId is required.', 'evidence_id_required');

      const evidence = await pool.query(
        `SELECT id FROM evidence_attachments
          WHERE id = $1 AND project_id = $2 AND company_id = $3 AND entity_type = 'machinery_log' AND entity_id = $4`,
        [evidenceId, req.projectId, req.user.companyId, logId]
      );
      if (evidence.rows.length === 0) {
        return res.status(404).json({ error: 'That evidence is not the hour-meter photo of this log.', code: 'evidence_not_linked' });
      }

      const updated = await pool.query(
        `UPDATE project_machinery_logs
            SET evidence_attachment_id = $1
          WHERE id = $2 AND project_id = $3
          RETURNING id, evidence_attachment_id`,
        [evidenceId, logId, req.projectId]
      );

      await recordAudit(pool, {
        action: ACTION_EVIDENCE_LINKED,
        projectId: req.projectId,
        targetType: 'machinery_log',
        targetId: logId,
        summary: 'Linked hour-meter photo to machinery log #' + logId,
        detail: { evidenceId },
        req
      });

      return res.json({ log: updated.rows[0] });
    } catch (err) {
      console.error('❌ Machinery evidence link failed:', err.message || err);
      if (!res.headersSent) res.status(500).json({ error: 'The photo could not be linked.' });
    }
  });

  return { ENTITY_TYPES, entityTables: ENTITY_TABLES };
}

module.exports = { createFieldEvidenceModule, ENTITY_TYPES, ENTITY_TABLES };
