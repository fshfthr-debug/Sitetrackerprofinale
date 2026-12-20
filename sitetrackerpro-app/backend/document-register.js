'use strict';

/**
 * Controlled Document & Correspondence Register.
 *
 * One table holds both controlled documents (drawings, contracts, specifications) and formal
 * site correspondence (RFIs, site instructions, variation notices, transmittals). The screen
 * separates them into two tabs, while revision, approval, sender/recipient, due date and
 * response status all live on the same record so the register stays one auditable log.
 *
 * Attachments use the existing storage instance: files land under projects/<id>/documents and
 * are streamed back through this authenticated API, so the uploads volume or S3 bucket never
 * needs to be public.
 */

const fs = require('fs');
const path = require('path');

const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;

const DISCIPLINES = Object.freeze([
  'architectural',
  'structural',
  'civil_road',
  'mep',
  'contractual',
  'correspondence_rfi'
]);

const APPROVAL_STATUSES = Object.freeze([
  'draft',
  'under_review',
  'approved_ifc',
  'superseded'
]);

const CORRESPONDENCE_TYPES = Object.freeze([
  'rfi',
  'site_instruction',
  'variation_notice',
  'transmittal'
]);

const RESPONSE_STATUSES = Object.freeze([
  'awaiting',
  'responded',
  'closed'
]);

const ATTACHMENT_EXTENSIONS = new Set([
  '.pdf', '.dwg', '.dxf', '.ifc', '.rvt',
  '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
  '.txt', '.csv', '.rtf', '.odt', '.ods',
  '.jpg', '.jpeg', '.png', '.tif', '.tiff', '.webp',
  '.zip', '.rar', '.7z', '.eml', '.msg'
]);

const text = value => (typeof value === 'string' ? value.trim() : '');
const badRequest = (res, message, code, extra) => res.status(400).json({ error: message, code, ...(extra || {}) });

function todayIso() {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

/** YYYY-MM-DD only. Returns null for empty, undefined for an invalid date. */
function parseDateOnly(value) {
  const raw = text(value);
  if (!raw) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  if (!match) return undefined;
  const iso = `${match[1]}-${match[2]}-${match[3]}`;
  const date = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso) return undefined;
  return iso;
}

function dateOnly(value) {
  if (!value) return '';
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

function positiveId(value) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

function isAllowedAttachment(filename) {
  return ATTACHMENT_EXTENSIONS.has(path.extname(String(filename || '')).toLowerCase());
}

/** Accepts an http(s) link, with a bare domain upgraded to https. */
function parseExternalLink(value) {
  const raw = text(value);
  if (!raw) return '';
  if (raw.length > 2000) return undefined;
  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`;
  try {
    const url = new URL(candidate);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    return url.toString();
  } catch (err) {
    return undefined;
  }
}

function shapeRow(row) {
  return {
    id: row.id,
    projectId: row.project_id,
    kind: row.kind,
    discipline: row.discipline,
    docCode: row.doc_code || '',
    title: row.title || '',
    revision: row.revision || '',
    issueDate: dateOnly(row.issue_date),
    authorCompany: row.author_company || '',
    approvalStatus: row.approval_status || 'draft',
    description: row.description || '',
    correspondenceType: row.correspondence_type || '',
    sender: row.sender || '',
    recipient: row.recipient || '',
    dueDate: dateOnly(row.due_date),
    responseStatus: row.response_status || '',
    linkedReference: row.linked_reference || '',
    externalLink: row.external_link || '',
    fileName: row.file_name || '',
    fileMime: row.file_mime || '',
    fileSize: Number(row.file_size) || 0,
    hasAttachment: Boolean(row.file_key),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function shapeRevisionRow(row) {
  return {
    id: row.id,
    documentId: row.document_id,
    revision: row.revision || '',
    issueDate: dateOnly(row.issue_date),
    approvalStatus: row.approval_status || 'draft',
    authorCompany: row.author_company || '',
    description: row.description || '',
    externalLink: row.external_link || '',
    fileName: row.file_name || '',
    fileMime: row.file_mime || '',
    fileSize: Number(row.file_size) || 0,
    hasAttachment: Boolean(row.file_key),
    createdAt: row.created_at
  };
}

/** Validates a create request from either JSON or multipart fields. */
function validateDocumentInput(body = {}) {
  const kind = text(body.kind || body.entryKind);
  if (kind !== 'document' && kind !== 'correspondence') {
    return { error: 'Choose a document or correspondence entry.' };
  }

  const errors = [];
  const title = text(body.title);
  if (!title) errors.push('Enter a title or subject.');
  else if (title.length > 300) errors.push('Keep the title or subject under 300 characters.');

  const docCode = text(body.docCode);
  if (!docCode) errors.push('Enter a document code or reference number.');
  else if (docCode.length > 60) errors.push('Keep the document code under 60 characters.');

  let discipline = text(body.discipline);
  if (kind === 'correspondence' && !discipline) discipline = 'correspondence_rfi';
  if (!DISCIPLINES.includes(discipline)) errors.push('Choose a valid discipline.');

  const issueDate = parseDateOnly(body.issueDate);
  if (issueDate === undefined) errors.push('Issue date must be a valid date (YYYY-MM-DD).');

  const revision = (text(body.revision) || 'Rev 0').slice(0, 40);
  const authorCompany = text(body.authorCompany).slice(0, 200);
  const description = text(body.description).slice(0, 4000);
  const externalLink = parseExternalLink(body.externalLink);
  if (externalLink === undefined) errors.push('Enter a valid http or https link.');

  let approvalStatus = text(body.approvalStatus) || 'draft';
  if (kind === 'correspondence') approvalStatus = 'draft';
  else if (!APPROVAL_STATUSES.includes(approvalStatus)) errors.push('Choose a valid approval status.');

  let correspondenceType = '';
  let sender = '';
  let recipient = '';
  let dueDate = null;
  let responseStatus = '';
  let linkedReference = '';

  if (kind === 'correspondence') {
    correspondenceType = text(body.correspondenceType);
    if (!CORRESPONDENCE_TYPES.includes(correspondenceType)) errors.push('Choose a valid correspondence type.');
    sender = text(body.sender).slice(0, 200);
    recipient = text(body.recipient).slice(0, 200);
    if (!sender) errors.push('Enter the sender.');
    if (!recipient) errors.push('Enter the recipient.');
    dueDate = parseDateOnly(body.dueDate);
    if (dueDate === undefined) errors.push('Due date must be a valid date (YYYY-MM-DD).');
    responseStatus = text(body.responseStatus) || 'awaiting';
    if (!RESPONSE_STATUSES.includes(responseStatus)) errors.push('Choose a valid response status.');
    linkedReference = text(body.linkedReference).slice(0, 120);
  }

  if (errors.length > 0) return { error: errors[0], errors };

  const fallbackIssueDate = kind === 'correspondence' ? todayIso() : todayIso();
  return {
    values: {
      kind,
      discipline,
      doc_code: docCode,
      title,
      revision,
      issue_date: issueDate || fallbackIssueDate,
      author_company: authorCompany,
      approval_status: approvalStatus,
      description,
      correspondence_type: correspondenceType || null,
      sender: sender || null,
      recipient: recipient || null,
      due_date: dueDate,
      response_status: responseStatus || null,
      linked_reference: linkedReference || null,
      external_link: externalLink || null
    }
  };
}

/** Validates a new revision issue added to a controlled document. */
function validateRevisionInput(body = {}) {
  const errors = [];
  const revision = text(body.revision).slice(0, 40);
  if (!revision) errors.push('Choose a revision.');

  const issueDate = parseDateOnly(body.issueDate);
  if (issueDate === undefined) errors.push('Issue date must be a valid date (YYYY-MM-DD).');

  const approvalStatus = text(body.approvalStatus) || 'draft';
  if (!APPROVAL_STATUSES.includes(approvalStatus)) errors.push('Choose a valid approval status.');

  const authorCompany = text(body.authorCompany).slice(0, 200);
  const description = text(body.description).slice(0, 4000);
  const externalLink = parseExternalLink(body.externalLink);
  if (externalLink === undefined) errors.push('Enter a valid http or https link.');

  if (errors.length > 0) return { error: errors[0], errors };
  return {
    values: {
      revision,
      issue_date: issueDate || todayIso(),
      approval_status: approvalStatus,
      author_company: authorCompany,
      description,
      external_link: externalLink || null
    }
  };
}

/** Status updates from the register table. Only the status field for that entry kind is allowed. */
function validateStatusUpdate(body = {}, kind) {
  const hasApproval = Object.prototype.hasOwnProperty.call(body, 'approvalStatus');
  const hasResponse = Object.prototype.hasOwnProperty.call(body, 'responseStatus');

  if (kind === 'document') {
    if (hasResponse) return { error: 'Response status applies to correspondence entries only.' };
    if (!hasApproval) return { error: 'Choose an approval status to update.' };
    const approvalStatus = text(body.approvalStatus);
    if (!APPROVAL_STATUSES.includes(approvalStatus)) return { error: 'Choose a valid approval status.' };
    return { updates: { approval_status: approvalStatus } };
  }

  if (hasApproval) return { error: 'Approval status applies to controlled documents only.' };
  if (!hasResponse) return { error: 'Choose a response status to update.' };
  const responseStatus = text(body.responseStatus);
  if (!RESPONSE_STATUSES.includes(responseStatus)) return { error: 'Choose a valid response status.' };
  return { updates: { response_status: responseStatus } };
}

function createDocumentRegisterModule({
  app,
  pool,
  storage,
  upload,
  verifyToken,
  requireProjectAccess,
  serverError,
  audit
} = {}) {
  if (!app) throw new Error('document-register: an express app is required');
  if (!pool) throw new Error('document-register: a pool is required');
  if (!storage) throw new Error('document-register: a storage instance is required');
  if (!upload || typeof upload.single !== 'function') throw new Error('document-register: a multer upload instance is required');
  if (typeof verifyToken !== 'function') throw new Error('document-register: verifyToken is required');
  if (typeof requireProjectAccess !== 'function') throw new Error('document-register: requireProjectAccess is required');

  const projectAccess = requireProjectAccess(req => req.params.projectId);

  const auditEvent = async (req, event) => {
    if (!audit || typeof audit.record !== 'function') return;
    try {
      await audit.record(pool, { ...event, req });
    } catch (err) {
      console.error('[document-register] audit write failed:', err && err.message);
    }
  };

  // Turn multer's generic errors into JSON before the route handler runs.
  function receiveAttachment(req, res, next) {
    upload.single('file')(req, res, err => {
      if (!err) return next();
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          error: 'Attachments are limited to 100 MB.',
          code: 'file_too_large'
        });
      }
      return next(err);
    });
  }

  const discardStaged = req => (req.file && req.file.path
    ? fs.promises.unlink(req.file.path).catch(() => {})
    : Promise.resolve());

  const loadRevisionHistory = async (projectId, documentId) => {
    const result = await pool.query(
      `SELECT * FROM project_document_revisions
        WHERE project_id = $1 AND document_id = $2
        ORDER BY issue_date ASC NULLS LAST, id ASC`,
      [projectId, documentId]
    );
    return result.rows.map(shapeRevisionRow);
  };

  // GET /api/projects/:projectId/documents
  app.get('/api/projects/:projectId/documents', verifyToken, projectAccess, async (req, res) => {
    try {
      const projectId = Number(req.params.projectId);
      const result = await pool.query(
        `SELECT * FROM project_documents
          WHERE project_id = $1
          ORDER BY issue_date DESC NULLS LAST, id DESC`,
        [projectId]
      );
      const revisionResult = await pool.query(
        `SELECT * FROM project_document_revisions
          WHERE project_id = $1
          ORDER BY issue_date ASC NULLS LAST, id ASC`,
        [projectId]
      );
      const historyByDocument = new Map();
      for (const revisionRow of revisionResult.rows) {
        const shaped = shapeRevisionRow(revisionRow);
        const list = historyByDocument.get(revisionRow.document_id) || [];
        list.push(shaped);
        historyByDocument.set(revisionRow.document_id, list);
      }
      res.json({
        documents: result.rows.map(row => ({
          ...shapeRow(row),
          revisionHistory: historyByDocument.get(row.id) || []
        }))
      });
    } catch (err) {
      serverError(res, 'GET project documents', err);
    }
  });

  // POST /api/projects/:projectId/documents
  // Multipart form: metadata fields plus an optional "file" attachment.
  app.post('/api/projects/:projectId/documents', verifyToken, projectAccess, receiveAttachment, async (req, res) => {
    let storedKey = null;
    try {
      const projectId = Number(req.params.projectId);
      const parsed = validateDocumentInput(req.body || {});
      if (parsed.error) {
        await discardStaged(req);
        return badRequest(res, parsed.error, 'invalid_document', parsed.errors ? { errors: parsed.errors } : undefined);
      }

      let file = { key: null, name: null, mime: null, size: null };
      if (req.file) {
        const originalName = String(req.file.originalname || 'attachment').slice(0, 255);
        if (!isAllowedAttachment(originalName)) {
          await discardStaged(req);
          return res.status(415).json({
            error: 'Attach a PDF, Office file, drawing (DWG, DXF or IFC), image, archive or text file.',
            code: 'unsupported_attachment'
          });
        }
        const key = storage.objectKey({ projectId, category: 'documents', filename: originalName });
        await storage.putFromTemp(req.file.path, key, { contentType: req.file.mimetype });
        storedKey = key;
        file = {
          key,
          name: originalName,
          mime: req.file.mimetype || 'application/octet-stream',
          size: Number(req.file.size) || null
        };
      }

      const v = parsed.values;
      const client = await pool.connect();
      let row;
      let revisionHistory = [];
      try {
        await client.query('BEGIN');
        const result = await client.query(
          `INSERT INTO project_documents
            (project_id, kind, discipline, doc_code, title, revision, issue_date, author_company,
             approval_status, description, correspondence_type, sender, recipient, due_date,
             response_status, linked_reference, external_link, file_key, file_name, file_mime, file_size, uploaded_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)
           RETURNING *`,
          [
            projectId, v.kind, v.discipline, v.doc_code, v.title, v.revision, v.issue_date,
            v.author_company || null, v.approval_status, v.description || null,
            v.correspondence_type, v.sender, v.recipient, v.due_date, v.response_status,
            v.linked_reference, v.external_link, file.key, file.name, file.mime, file.size, req.userId || null
          ]
        );
        row = result.rows[0];
        if (v.kind === 'document') {
          const revisionResult = await client.query(
            `INSERT INTO project_document_revisions
              (project_id, document_id, revision, issue_date, approval_status, author_company,
               description, external_link, file_key, file_name, file_mime, file_size, recorded_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
             RETURNING *`,
            [
              projectId, row.id, row.revision || 'Rev 0', row.issue_date, row.approval_status,
              row.author_company, row.description, row.external_link,
              row.file_key, row.file_name, row.file_mime, row.file_size, req.userId || null
            ]
          );
          revisionHistory = revisionResult.rows.map(shapeRevisionRow);
        }
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
      storedKey = null;

      await auditEvent(req, {
        action: 'upload.document',
        targetType: 'project',
        targetId: projectId,
        summary: `${v.kind === 'correspondence' ? 'Logged correspondence' : 'Logged document'} ${v.doc_code}`,
        detail: { kind: v.kind, docCode: v.doc_code, title: v.title, hasAttachment: Boolean(file.key), hasExternalLink: Boolean(v.external_link) }
      });

      res.status(201).json({ document: { ...shapeRow(row), revisionHistory } });
    } catch (err) {
      if (storedKey) await storage.remove(storedKey).catch(() => {});
      await discardStaged(req);
      serverError(res, 'POST project document', err);
    }
  });

  // PATCH /api/projects/:projectId/documents/:documentId
  // Inline approval or response status change from the register table.
  app.patch('/api/projects/:projectId/documents/:documentId', verifyToken, projectAccess, async (req, res) => {
    try {
      const projectId = Number(req.params.projectId);
      const documentId = positiveId(req.params.documentId);
      if (!documentId) return badRequest(res, 'That register entry id is not valid.', 'invalid_document_id');

      const existing = await pool.query(
        'SELECT id, kind FROM project_documents WHERE id = $1 AND project_id = $2',
        [documentId, projectId]
      );
      if (existing.rows.length === 0) return res.status(404).json({ error: 'Register entry not found.' });

      const parsed = validateStatusUpdate(req.body || {}, existing.rows[0].kind);
      if (parsed.error) return badRequest(res, parsed.error, 'invalid_status');

      const keys = Object.keys(parsed.updates);
      const values = keys.map(key => parsed.updates[key]);
      const result = await pool.query(
        `UPDATE project_documents
            SET ${keys.map((key, index) => `${key} = $${index + 1}`).join(', ')}, updated_at = CURRENT_TIMESTAMP
          WHERE id = $${keys.length + 1} AND project_id = $${keys.length + 2}
          RETURNING *`,
        [...values, documentId, projectId]
      );

      const row = result.rows[0];
      if (row.kind === 'document') {
        await pool.query(
          `UPDATE project_document_revisions
              SET approval_status = $1
            WHERE project_id = $2 AND document_id = $3 AND revision = $4`,
          [row.approval_status, projectId, documentId, row.revision || 'Rev 0']
        );
      }
      const revisionHistory = row.kind === 'document' ? await loadRevisionHistory(projectId, documentId) : [];
      await auditEvent(req, {
        action: 'document.updated',
        targetType: 'project',
        targetId: projectId,
        summary: `${row.doc_code} updated`,
        detail: { documentId, changes: parsed.updates }
      });
      res.json({ document: { ...shapeRow(row), revisionHistory } });
    } catch (err) {
      serverError(res, 'PATCH project document', err);
    }
  });

  // DELETE /api/projects/:projectId/documents/:documentId
  app.delete('/api/projects/:projectId/documents/:documentId', verifyToken, projectAccess, async (req, res) => {
    try {
      const projectId = Number(req.params.projectId);
      const documentId = positiveId(req.params.documentId);
      if (!documentId) return badRequest(res, 'That register entry id is not valid.', 'invalid_document_id');

      const revisionFiles = await pool.query(
        'SELECT DISTINCT file_key FROM project_document_revisions WHERE project_id = $1 AND document_id = $2 AND file_key IS NOT NULL',
        [projectId, documentId]
      );
      const result = await pool.query(
        'DELETE FROM project_documents WHERE id = $1 AND project_id = $2 RETURNING id, doc_code, file_key',
        [documentId, projectId]
      );
      if (result.rows.length === 0) return res.status(404).json({ error: 'Register entry not found.' });

      const row = result.rows[0];
      const fileKeys = new Set([row.file_key, ...revisionFiles.rows.map(item => item.file_key)].filter(Boolean));
      for (const fileKey of fileKeys) await storage.remove(fileKey).catch(() => {});
      await auditEvent(req, {
        action: 'delete.document',
        targetType: 'project',
        targetId: projectId,
        summary: `${row.doc_code} removed from the document register`,
        detail: { documentId }
      });
      res.json({ success: true, id: documentId });
    } catch (err) {
      serverError(res, 'DELETE project document', err);
    }
  });

  // POST /api/projects/:projectId/documents/:documentId/revisions
  // Adds the next revision issue to a controlled document and makes it the current row.
  app.post('/api/projects/:projectId/documents/:documentId/revisions', verifyToken, projectAccess, receiveAttachment, async (req, res) => {
    let storedKey = null;
    try {
      const projectId = Number(req.params.projectId);
      const documentId = positiveId(req.params.documentId);
      if (!documentId) {
        await discardStaged(req);
        return badRequest(res, 'That register entry id is not valid.', 'invalid_document_id');
      }

      const existing = await pool.query(
        'SELECT * FROM project_documents WHERE id = $1 AND project_id = $2',
        [documentId, projectId]
      );
      if (existing.rows.length === 0) {
        await discardStaged(req);
        return res.status(404).json({ error: 'Register entry not found.' });
      }
      const doc = existing.rows[0];
      if (doc.kind !== 'document') {
        await discardStaged(req);
        return badRequest(res, 'Revision history applies to controlled documents only.', 'invalid_document_kind');
      }

      const parsed = validateRevisionInput(req.body || {});
      if (parsed.error) {
        await discardStaged(req);
        return badRequest(res, parsed.error, 'invalid_revision', parsed.errors ? { errors: parsed.errors } : undefined);
      }
      const v = parsed.values;

      const duplicate = await pool.query(
        'SELECT id FROM project_document_revisions WHERE project_id = $1 AND document_id = $2 AND lower(revision) = lower($3)',
        [projectId, documentId, v.revision]
      );
      if (duplicate.rows.length > 0) {
        await discardStaged(req);
        return badRequest(res, `Revision ${v.revision} is already in this document history.`, 'duplicate_revision');
      }

      let file = { key: null, name: null, mime: null, size: null };
      if (req.file) {
        const originalName = String(req.file.originalname || 'attachment').slice(0, 255);
        if (!isAllowedAttachment(originalName)) {
          await discardStaged(req);
          return res.status(415).json({
            error: 'Attach a PDF, Office file, drawing (DWG, DXF or IFC), image, archive or text file.',
            code: 'unsupported_attachment'
          });
        }
        const key = storage.objectKey({ projectId, category: 'documents', filename: originalName });
        await storage.putFromTemp(req.file.path, key, { contentType: req.file.mimetype });
        storedKey = key;
        file = {
          key,
          name: originalName,
          mime: req.file.mimetype || 'application/octet-stream',
          size: Number(req.file.size) || null
        };
      }

      const authorCompany = v.author_company || doc.author_company || null;
      const currentDescription = v.description || doc.description || null;
      const client = await pool.connect();
      let updatedRow;
      let revisionRow;
      try {
        await client.query('BEGIN');
        await client.query(
          `UPDATE project_document_revisions
              SET approval_status = 'superseded'
            WHERE project_id = $1 AND document_id = $2 AND lower(revision) <> lower($3) AND approval_status <> 'superseded'`,
          [projectId, documentId, v.revision]
        );
        const revisionResult = await client.query(
          `INSERT INTO project_document_revisions
            (project_id, document_id, revision, issue_date, approval_status, author_company,
             description, external_link, file_key, file_name, file_mime, file_size, recorded_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
           RETURNING *`,
          [
            projectId, documentId, v.revision, v.issue_date, v.approval_status, authorCompany,
            v.description || null, v.external_link, file.key, file.name, file.mime, file.size, req.userId || null
          ]
        );
        revisionRow = revisionResult.rows[0];
        const updateResult = await client.query(
          `UPDATE project_documents
              SET revision = $1, issue_date = $2, approval_status = $3, author_company = $4,
                  description = $5, external_link = $6, file_key = $7, file_name = $8,
                  file_mime = $9, file_size = $10, updated_at = CURRENT_TIMESTAMP
            WHERE id = $11 AND project_id = $12
            RETURNING *`,
          [
            v.revision, v.issue_date, v.approval_status, authorCompany, currentDescription,
            v.external_link, file.key, file.name, file.mime, file.size, documentId, projectId
          ]
        );
        updatedRow = updateResult.rows[0];
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
      storedKey = null;

      const revisionHistory = await loadRevisionHistory(projectId, documentId);
      await auditEvent(req, {
        action: 'upload.document_revision',
        targetType: 'project',
        targetId: projectId,
        summary: `Revision ${v.revision} added to ${updatedRow.doc_code}`,
        detail: {
          documentId,
          revisionId: revisionRow.id,
          revision: v.revision,
          hasAttachment: Boolean(file.key),
          hasExternalLink: Boolean(v.external_link)
        }
      });

      res.status(201).json({ document: { ...shapeRow(updatedRow), revisionHistory } });
    } catch (err) {
      if (storedKey) await storage.remove(storedKey).catch(() => {});
      await discardStaged(req);
      serverError(res, 'POST project document revision', err);
    }
  });

  // GET /api/projects/:projectId/documents/:documentId/revisions/:revisionId/file
  app.get('/api/projects/:projectId/documents/:documentId/revisions/:revisionId/file', verifyToken, projectAccess, async (req, res) => {
    try {
      const projectId = Number(req.params.projectId);
      const documentId = positiveId(req.params.documentId);
      const revisionId = positiveId(req.params.revisionId);
      if (!documentId || !revisionId) return badRequest(res, 'That revision id is not valid.', 'invalid_revision_id');

      const result = await pool.query(
        `SELECT file_key, file_name, file_mime
           FROM project_document_revisions
          WHERE id = $1 AND document_id = $2 AND project_id = $3`,
        [revisionId, documentId, projectId]
      );
      if (result.rows.length === 0) return res.status(404).json({ error: 'Revision not found.' });
      const row = result.rows[0];
      if (!row.file_key) return res.status(404).json({ error: 'This revision has no attachment.' });

      res.setHeader('Cache-Control', 'private, no-store');
      await storage.pipeTo(res, row.file_key, {
        contentType: row.file_mime || 'application/octet-stream',
        filename: row.file_name || 'attachment'
      });
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.name === 'NoSuchKey' || err.notFound)) {
        return res.status(404).json({ error: 'The stored revision attachment is missing.' });
      }
      serverError(res, 'GET project document revision file', err);
    }
  });

  // GET /api/projects/:projectId/documents/:documentId/file
  app.get('/api/projects/:projectId/documents/:documentId/file', verifyToken, projectAccess, async (req, res) => {
    try {
      const projectId = Number(req.params.projectId);
      const documentId = positiveId(req.params.documentId);
      if (!documentId) return badRequest(res, 'That register entry id is not valid.', 'invalid_document_id');

      const result = await pool.query(
        `SELECT file_key, file_name, file_mime
           FROM project_documents
          WHERE id = $1 AND project_id = $2`,
        [documentId, projectId]
      );
      if (result.rows.length === 0) return res.status(404).json({ error: 'Register entry not found.' });
      const row = result.rows[0];
      if (!row.file_key) return res.status(404).json({ error: 'This register entry has no attachment.' });

      res.setHeader('Cache-Control', 'private, no-store');
      await storage.pipeTo(res, row.file_key, {
        contentType: row.file_mime || 'application/octet-stream',
        filename: row.file_name || 'attachment'
      });
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.name === 'NoSuchKey' || err.notFound)) {
        return res.status(404).json({ error: 'The stored attachment is missing.' });
      }
      serverError(res, 'GET project document file', err);
    }
  });

  return {
    validateDocumentInput,
    validateRevisionInput,
    validateStatusUpdate,
    shapeRow,
    shapeRevisionRow,
    DISCIPLINES,
    APPROVAL_STATUSES,
    CORRESPONDENCE_TYPES,
    RESPONSE_STATUSES
  };
}

module.exports = {
  createDocumentRegisterModule,
  validateDocumentInput,
  validateRevisionInput,
  validateStatusUpdate,
  shapeRow,
  shapeRevisionRow,
  isAllowedAttachment,
  DISCIPLINES,
  APPROVAL_STATUSES,
  CORRESPONDENCE_TYPES,
  RESPONSE_STATUSES,
  MAX_ATTACHMENT_BYTES
};
