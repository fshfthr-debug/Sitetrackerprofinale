-- ==================== MIGRATION: DOCUMENT REVISION HISTORY ====================
-- Every issue of a controlled document gets its own row (Rev 0, Rev 1, IFC...), with the
-- issue date, approval status, author, notes, link and attachment at the time it was issued.
-- Existing documents are backfilled from their current row so the register is never empty.
--
-- Safe to re-run: every statement is IF NOT EXISTS, so a second run changes nothing.
--
--   psql "$DATABASE_URL" -1 -f database/migrations/2026-12-20-document-revisions.sql

CREATE TABLE IF NOT EXISTS project_document_revisions (
  id                 SERIAL PRIMARY KEY,
  project_id         INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  document_id        INTEGER NOT NULL REFERENCES project_documents(id) ON DELETE CASCADE,
  revision           VARCHAR(40) NOT NULL,
  issue_date         DATE,
  approval_status    VARCHAR(30) NOT NULL DEFAULT 'draft',
  author_company     VARCHAR(200),
  description        TEXT,
  external_link      TEXT,
  file_key           TEXT,
  file_name          VARCHAR(255),
  file_mime          VARCHAR(150),
  file_size          BIGINT,
  recorded_by        INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at         TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS project_document_revisions_doc_idx
  ON project_document_revisions (document_id, issue_date ASC NULLS LAST, id ASC);
CREATE INDEX IF NOT EXISTS project_document_revisions_project_idx
  ON project_document_revisions (project_id);

INSERT INTO project_document_revisions
  (project_id, document_id, revision, issue_date, approval_status, author_company,
   description, external_link, file_key, file_name, file_mime, file_size, recorded_by)
SELECT d.project_id, d.id, COALESCE(NULLIF(d.revision, ''), 'Rev 0'), d.issue_date,
       COALESCE(NULLIF(d.approval_status, ''), 'draft'), d.author_company, d.description,
       d.external_link, d.file_key, d.file_name, d.file_mime, d.file_size, d.uploaded_by
  FROM project_documents d
 WHERE d.kind = 'document'
   AND NOT EXISTS (SELECT 1 FROM project_document_revisions r WHERE r.document_id = d.id);
