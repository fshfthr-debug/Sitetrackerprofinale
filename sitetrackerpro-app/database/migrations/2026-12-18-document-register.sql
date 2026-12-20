-- ==================== MIGRATION: DOCUMENT & CORRESPONDENCE REGISTER ====================
-- Controlled drawings, contract documents and formal site correspondence (RFIs, site
-- instructions, variation notices, transmittals) for each project. Revisions, approval status,
-- sender/recipient, due dates and response status live on one table so a project manager can
-- trace a document from issue through approval and every linked reply.
--
-- Safe to re-run: every statement is IF NOT EXISTS, so a second run changes nothing.
--
--   psql "$DATABASE_URL" -1 -f database/migrations/2026-12-18-document-register.sql

CREATE TABLE IF NOT EXISTS project_documents (
  id                   SERIAL PRIMARY KEY,
  project_id           INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind                 VARCHAR(20) NOT NULL DEFAULT 'document', -- document | correspondence
  discipline           VARCHAR(40) NOT NULL,
  doc_code             VARCHAR(60) NOT NULL,
  title                VARCHAR(300) NOT NULL,
  revision             VARCHAR(40),
  issue_date           DATE,
  author_company       VARCHAR(200),
  approval_status      VARCHAR(30) NOT NULL DEFAULT 'draft',     -- draft | under_review | approved_ifc | superseded
  description          TEXT,
  correspondence_type  VARCHAR(30),                              -- rfi | site_instruction | variation_notice | transmittal
  sender               VARCHAR(200),
  recipient            VARCHAR(200),
  due_date             DATE,
  response_status      VARCHAR(30),                              -- awaiting | responded | closed
  linked_reference     VARCHAR(120),
  external_link        TEXT,                                    -- optional http(s) link to a document stored elsewhere
  file_key             TEXT,
  file_name            VARCHAR(255),
  file_mime            VARCHAR(150),
  file_size            BIGINT,
  uploaded_by          INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at           TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at           TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CHECK (kind IN ('document', 'correspondence'))
);

ALTER TABLE project_documents ADD COLUMN IF NOT EXISTS external_link TEXT;

CREATE INDEX IF NOT EXISTS project_documents_project_idx
  ON project_documents (project_id, issue_date DESC, id DESC);

CREATE INDEX IF NOT EXISTS project_documents_kind_idx
  ON project_documents (project_id, kind, issue_date DESC);

CREATE INDEX IF NOT EXISTS project_documents_due_idx
  ON project_documents (project_id, kind, due_date)
  WHERE kind = 'correspondence';
