'use strict';
// ---------------------------------------------------------------------------
// Project record edits and deletes.
//
// A project belongs to the company, not to the person who typed it in. Every
// colleague in the company can open it, so an edit or a delete must use the
// same company scope as the read routes. Before this module the update and the
// final delete filtered on user_id (the creator), which locked colleagues out
// with "Project not found" and left projects made by an analyst undeletable.
//
// The role ladder still decides who may act: PATCH needs analyst or above and
// DELETE needs admin (verifyToken enforces that before these handlers run).
// ---------------------------------------------------------------------------

// Everything that hangs off a project, in the order the foreign keys allow.
// Tables missing from an older database are skipped, so a delete cannot half-fail
// because a feature was added to the schema after the database was created.
const PROJECT_CHILD_TABLES = [
  'earthwork_calculation_links',
  'earthwork_calculations',
  'gis_projects', // cascades to gis_layers and gis_annotations
  'gis_alignment_points',
  'gis_georeferencing',
  'gis_saved_queries',
  'gis_datasets',
  'terrain_surveys',
  'control_point_status_history',
  'surveying_control_points',
  'bim_components',
  'bim_models',
  'model_cache_3d',
  'earthworks_calculations',
  'materials_custom',
  'project_material_rates',
  'bom',
  'budget_forecast',
  'delivery_schedule',
  'project_progress',
  'fraud_detections',
  'deliveries',
  'workers',
  'safety_incidents',
  'activity_logs'
];

const DELETE_PROJECT_ACTION = 'delete.project';

const cleanText = (value, max) => {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const clean = String(value).trim();
  return clean.length === 0 ? null : clean.slice(0, max);
};

/**
 * Problems with the supplied fields. A partial edit only checks the fields it
 * sends, so changing the budget does not need the name sent again. A full body
 * (the edit form) still needs a name.
 */
function projectProblems(body, { partial = false } = {}) {
  const source = body || {};
  const problems = [];
  const nameGiven = source.name !== undefined;
  if (!partial || nameGiven) {
    const name = typeof source.name === 'string' ? source.name.trim() : '';
    if (!name) problems.push('A project name is required.');
    if (name.length > 255) problems.push('Keep the project name under 255 characters.');
  }

  const budget = source.budget === '' || source.budget === null || source.budget === undefined ? null : Number(source.budget);
  if (budget !== null && (!Number.isFinite(budget) || budget < 0)) problems.push('Budget must be a number of 0 or more.');

  const timeline = source.timeline === '' || source.timeline === null || source.timeline === undefined ? null : Number(source.timeline);
  if (timeline !== null && (!Number.isFinite(timeline) || timeline < 0)) problems.push('Timeline must be a number of months, 0 or more.');

  return problems;
}

/** The row values after an edit: fields left out keep their stored value. */
function projectEditValues(current, body) {
  const source = body || {};
  return {
    name: source.name === undefined ? current.name : cleanText(source.name, 255),
    description: source.description === undefined ? current.description : cleanText(source.description, 4000),
    location: source.location === undefined ? current.location : cleanText(source.location, 255),
    budget: source.budget === undefined
      ? current.budget
      : (source.budget === '' || source.budget === null ? null : Number(source.budget)),
    timeline: source.timeline === undefined
      ? current.timeline
      : (source.timeline === '' || source.timeline === null ? null : Number(source.timeline))
  };
}

function createProjectRecordsModule({ app, pool, verifyToken, storage, audit, withTransaction, serverError }) {
  // Edit a project's identity and commercial envelope.
  app.patch('/api/projects/:id', verifyToken, async (req, res) => {
    try {
      const body = req.body || {};
      // Company scope, the same rule as GET /api/projects/:id: a colleague in the
      // owning company can correct the record; another company gets 404.
      const existing = await pool.query(
        'SELECT * FROM projects WHERE id = $1 AND company_id = $2',
        [req.params.id, req.companyId]
      );
      if (existing.rows.length === 0) return res.status(404).json({ error: 'Project not found' });

      const problems = projectProblems(body, { partial: true });
      if (problems.length > 0) return res.status(400).json({ error: problems[0], problems });

      const current = existing.rows[0];
      // Fields the caller leaves out keep their stored value, so a partial edit
      // cannot silently wipe a name, a description or a location.
      const next = projectEditValues(current, body);

      const result = await pool.query(
        `UPDATE projects
            SET name = $1, description = $2, location = $3, budget = $4, timeline = $5, updated_at = CURRENT_TIMESTAMP
          WHERE id = $6 AND company_id = $7
          RETURNING *`,
        [next.name, next.description, next.location, next.budget, next.timeline, current.id, req.companyId]
      );

      res.json(result.rows[0]);
    } catch (err) {
      serverError(res, 'PATCH /api/projects/:id', err);
    }
  });

  // Delete a project and its records. All or nothing: a failure anywhere rolls the
  // whole thing back rather than leaving orphaned rows behind.
  app.delete('/api/projects/:id', verifyToken, async (req, res) => {
    try {
      const existing = await pool.query(
        'SELECT id, name FROM projects WHERE id = $1 AND company_id = $2',
        [req.params.id, req.companyId]
      );
      if (existing.rows.length === 0) return res.status(404).json({ error: 'Project not found' });

      await withTransaction(async (client) => {
        for (const table of PROJECT_CHILD_TABLES) {
          try {
            await client.query(`DELETE FROM ${table} WHERE project_id = $1`, [existing.rows[0].id]);
          } catch (err) {
            if (err.code !== '42P01') throw err; // undefined_table: feature not in this database yet
          }
        }
        await client.query(
          'DELETE FROM projects WHERE id = $1 AND company_id = $2',
          [existing.rows[0].id, req.companyId]
        );
      });

      // The database rows are gone; the uploaded models, DEMs and previews go with them. Failure
      // here is logged rather than failing the request: the project is already deleted, and a
      // retry would only hit 404. Objects can then be swept from the bucket by prefix.
      try {
        const removed = await storage.removeProject(existing.rows[0].id);
        if (removed) console.log(`🧹 Removed ${removed} stored object(s) for project ${existing.rows[0].id}`);
      } catch (err) {
        console.warn(`Storage cleanup for deleted project ${existing.rows[0].id} failed:`, err.message || err);
      }

      await audit.record(pool, {
        action: DELETE_PROJECT_ACTION,
        projectId: existing.rows[0].id,
        targetType: 'project',
        targetId: existing.rows[0].id,
        summary: 'Deleted the project "' + existing.rows[0].name + '" and everything in it',
        detail: { projectName: existing.rows[0].name },
        req
      });

      res.json({ success: true, deleted: { id: existing.rows[0].id, name: existing.rows[0].name } });
    } catch (err) {
      serverError(res, 'DELETE /api/projects/:id', err);
    }
  });

  return { projectProblems, projectEditValues, PROJECT_CHILD_TABLES };
}

module.exports = {
  createProjectRecordsModule,
  projectProblems,
  projectEditValues,
  cleanText,
  PROJECT_CHILD_TABLES,
  DELETE_PROJECT_ACTION
};
