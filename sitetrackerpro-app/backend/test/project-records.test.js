'use strict';
/**
 * Project record edits and deletes.
 *
 * The routes used to filter on user_id (the creator) while reads filter on company_id.
 * A colleague or company admin who opened a project made by someone else got "Project not
 * found" on Edit and Delete, and a project made by an analyst could not be deleted by
 * anyone (DELETE needs admin, and the admin was not the creator).
 *
 * These tests exercise the real route handlers with a stub pool that enforces the same
 * company/creator columns as the database.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createProjectRecordsModule,
  projectProblems,
  projectEditValues,
  PROJECT_CHILD_TABLES,
  DELETE_PROJECT_ACTION
} = require('../project-records');

function buildHarness() {
  const routes = {};
  const app = {
    patch(route, ...handlers) { routes[`PATCH ${route}`] = handlers[handlers.length - 1]; },
    delete(route, ...handlers) { routes[`DELETE ${route}`] = handlers[handlers.length - 1]; }
  };

  const projects = [
    {
      id: 9,
      name: 'Nefas Silk',
      description: 'Head office block',
      location: 'Addis Ababa',
      budget: 1200000,
      timeline: 18,
      user_id: 4, // created by an analyst
      company_id: 2
    }
  ];
  const removedChildren = [];
  const deletedProjectIds = [];
  const audits = [];

  const runQuery = async (sql, params = []) => {
    if (/^SELECT \* FROM projects WHERE id = \$1 AND company_id = \$2$/.test(sql)) {
      const row = projects.find(p => String(p.id) === String(params[0]) && Number(p.company_id) === Number(params[1]));
      return { rows: row ? [{ ...row }] : [] };
    }
    if (/^SELECT id, name FROM projects WHERE id = \$1 AND company_id = \$2$/.test(sql)) {
      const row = projects.find(p => String(p.id) === String(params[0]) && Number(p.company_id) === Number(params[1]));
      return { rows: row ? [{ id: row.id, name: row.name }] : [] };
    }
    if (/^UPDATE projects/.test(sql)) {
      const row = projects.find(p => String(p.id) === String(params[5]) && Number(p.company_id) === Number(params[6]));
      if (!row) return { rows: [] };
      row.name = params[0];
      row.description = params[1];
      row.location = params[2];
      row.budget = params[3];
      row.timeline = params[4];
      return { rows: [{ ...row }] };
    }
    const childDelete = sql.match(/^DELETE FROM (\w+) WHERE project_id = \$1$/);
    if (childDelete) {
      removedChildren.push(childDelete[1]);
      return { rows: [] };
    }
    const projectDelete = sql.match(/^DELETE FROM projects WHERE id = \$1 AND company_id = \$2$/);
    if (projectDelete) {
      const row = projects.find(p => String(p.id) === String(params[0]) && Number(p.company_id) === Number(params[1]));
      if (row) {
        deletedProjectIds.push(row.id);
        projects.splice(projects.indexOf(row), 1);
      }
      return { rows: [] };
    }
    return { rows: [] };
  };

  const pool = {
    query: runQuery,
    async connect() {
      return {
        async query(sql, params = []) { return runQuery(sql, params); },
        release() {}
      };
    }
  };

  const withTransaction = async (work) => {
    const client = await pool.connect();
    await client.query('BEGIN');
    try {
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    }
  };

  createProjectRecordsModule({
    app,
    pool,
    verifyToken: (req, res, next) => next && next(),
    storage: { async removeProject() { return 0; } },
    audit: { async record(_pool, entry) { audits.push(entry); } },
    withTransaction,
    serverError: (res, where, err) => { res.status(500).json({ error: 'server error', where, message: err.message }); }
  });

  async function call(method, req) {
    let status = 200;
    let payload = null;
    const res = {
      headersSent: false,
      status(code) { status = code; return res; },
      json(data) { payload = data; return res; }
    };
    const handler = routes[`${method} /api/projects/:id`];
    assert.ok(handler, `${method} route is registered`);
    await handler({ params: { id: '9' }, method, ...req }, res);
    return { status, payload };
  }

  return { call, projects, removedChildren, deletedProjectIds, audits };
}

test('a colleague in the same company can edit a project made by someone else', async () => {
  const h = buildHarness();
  const result = await h.call('PATCH', {
    userId: 7, // not the creator (4), same company
    companyId: 2,
    body: { name: 'Nefas Silk — Tower A' }
  });

  assert.equal(result.status, 200);
  assert.equal(result.payload.name, 'Nefas Silk — Tower A');
  assert.equal(result.payload.description, 'Head office block');
  assert.equal(h.projects[0].name, 'Nefas Silk — Tower A');
});

test('a partial edit keeps the stored name and other fields', async () => {
  const h = buildHarness();
  const result = await h.call('PATCH', {
    userId: 7,
    companyId: 2,
    body: { budget: 1500000 }
  });

  assert.equal(result.status, 200);
  assert.equal(result.payload.name, 'Nefas Silk');
  assert.equal(result.payload.budget, 1500000);
  assert.equal(result.payload.timeline, 18);
  assert.equal(result.payload.location, 'Addis Ababa');
});

test('a blank name is still refused when the edit sends one', async () => {
  const h = buildHarness();
  const result = await h.call('PATCH', {
    userId: 7,
    companyId: 2,
    body: { name: '   ' }
  });

  assert.equal(result.status, 400);
  assert.match(result.payload.error, /name is required/);
  assert.equal(h.projects[0].name, 'Nefas Silk');
});

test('another company cannot edit the project', async () => {
  const h = buildHarness();
  const result = await h.call('PATCH', {
    userId: 70,
    companyId: 9,
    body: { name: 'Taken over' }
  });

  assert.equal(result.status, 404);
  assert.equal(h.projects[0].name, 'Nefas Silk');
});

test('an admin in the same company can delete a project made by an analyst', async () => {
  const h = buildHarness();
  const result = await h.call('DELETE', {
    userId: 7, // admin, not the creator (4), same company
    companyId: 2
  });

  assert.equal(result.status, 200);
  assert.deepEqual(result.payload.deleted, { id: 9, name: 'Nefas Silk' });
  assert.deepEqual(h.deletedProjectIds, [9]);
  assert.equal(h.projects.length, 0);
  assert.ok(h.removedChildren.includes('bim_models'));
  assert.equal(h.audits.length, 1);
  assert.equal(h.audits[0].action, DELETE_PROJECT_ACTION);
});

test('another company cannot delete the project', async () => {
  const h = buildHarness();
  const result = await h.call('DELETE', {
    userId: 70,
    companyId: 9
  });

  assert.equal(result.status, 404);
  assert.equal(h.projects.length, 1);
  assert.equal(h.audits.length, 0);
});

test('the problem checker still needs a name for a full body', () => {
  assert.match(projectProblems({ budget: 5 })[0] || '', /name is required/);
  assert.deepEqual(projectProblems({ budget: 5 }, { partial: true }), []);
  assert.deepEqual(projectProblems({ name: 'Site', budget: 5 }, { partial: true }), []);
});

test('edit values leave out fields the caller did not send', () => {
  const current = { name: 'A', description: 'D', location: 'L', budget: 10, timeline: 3 };
  const next = projectEditValues(current, { budget: '' });
  assert.equal(next.name, 'A');
  assert.equal(next.description, 'D');
  assert.equal(next.location, 'L');
  assert.equal(next.budget, null);
  assert.equal(next.timeline, 3);
  assert.ok(PROJECT_CHILD_TABLES.includes('activity_logs'));
});
