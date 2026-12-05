# Edits for `backend/backend-v3-enhanced.js`

Your repository is **ahead of the snapshot this work was built on**: you pushed commit
`36397bf`, which wraps the optional helper modules in a safe `Proxy` so the container boots on
port 10000. That change is not in the copy here, so replacing your file with a complete one
would quietly undo it — and on Render that is the difference between a booting service and a
crash loop.

So this one file is edited by hand. **Three insertions, nothing removed.** Find each anchor with
your editor's search (Ctrl+F / Ctrl+H), paste the block under it, save.

> **This is history, not a checklist.** Payment certificates have shipped since these notes were
> written: `backend/backend-v3-enhanced.js` now also requires `./payment-certificates`,
> `./demo-project`, `./tax-audit` and `./schedule`, the suite is 277 tests, and an existing database
> needs the three files in `database/migrations/` run in filename order. The insertions below are
> already in the file — do not paste them again.

---

## 1. Register the module

**Search for** (it appears once, near the other module registrations, just above
`// ==================== AUTHENTICATION ENDPOINTS ====================`):

```js
const gisAnalysisModule = createGisAnalysisModule({ app, pool, verifyToken, requireProjectAccess, uploadDir: UPLOAD_DIR, storage });
```

**Paste underneath it:**

```js

// Programme schedule (WBS): Microsoft Project XML in, Gantt rows out.
const scheduleModule = require('./schedule');
scheduleModule.createScheduleModule({ app, pool, verifyToken, requireProjectAccess, upload, serverError, audit });
```

> `require('./schedule')` returns the module object, so the call is
> `scheduleModule.createScheduleModule(...)`. Calling `require('./schedule')(...)` throws
> `TypeError: createScheduleModule is not a function` at boot — that was caught by starting the
> server, not by `node --check`, which only checks syntax.

---

## 2. Add the Peachtree CSV route

**Search for** this whole block (the MoR tax audit route — it appears once):

```js
app.get('/api/tax-audit/:projectId', verifyToken, requireProjectAccess(req => req.params.projectId), async (req, res) => {
  try {
    const pack = await taxAuditModule.buildTaxAudit({ db: pool, projectId: req.projectId });
    if (!pack) return res.status(404).json({ error: 'Project not found.' });
    res.json(pack);
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});
```

**Paste underneath it:**

```js

// The same working papers as a balanced general journal, in the CSV layout Peachtree (Sage 50)
// imports. Held invoices are excluded: a disputed cost must not reach the ledger.
app.get('/api/tax-audit/:projectId/peachtree.csv', verifyToken, requireProjectAccess(req => req.params.projectId), async (req, res) => {
  try {
    const pack = await taxAuditModule.buildTaxAudit({ db: pool, projectId: req.projectId });
    if (!pack) return res.status(404).json({ error: 'Project not found.' });

    const journal = taxAuditModule.buildPeachtreeJournal(pack);
    if (journal.invoices === 0) {
      return res.status(409).json({
        error: 'There is no released invoice with invoice detail to post yet. Run a payment check on Risk & fraud first.',
        code: 'nothing_to_post'
      });
    }

    const safeName = String(pack.project.name || 'schedule').replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase();
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="peachtree-${safeName || 'journal'}-${new Date().toISOString().slice(0, 10)}.csv"`);
    // Lets the screen state the size of the journal without parsing the file.
    res.set('X-Journal-Invoices', String(journal.invoices));
    res.set('X-Journal-Lines', String(journal.lines));
    res.set('X-Journal-Balanced', journal.balanced ? 'true' : 'false');
    res.set('X-Journal-Total', journal.totalDebit.toFixed(2));
    res.send(journal.csv);
  } catch (err) {
    serverError(res, req.method + ' ' + req.path, err);
  }
});
```

---

## 3. Create the schedule table

**Search for** (inside `async function ensureSchema()`, it appears once):

```js
  await pool.query('CREATE INDEX IF NOT EXISTS idx_rates_project_id ON project_material_rates(project_id)');
```

**Paste underneath it:**

```js

  // The programme schedule imported from Microsoft Project. One row per task, replaced as a set
  // on every import; the WBS code is kept as text because '1.10.2' is not a number.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS project_schedule_tasks (
      id SERIAL PRIMARY KEY,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      uid INTEGER,
      task_id INTEGER,
      wbs VARCHAR(40),
      name VARCHAR(500) NOT NULL,
      outline_level INTEGER NOT NULL DEFAULT 1,
      is_summary BOOLEAN NOT NULL DEFAULT FALSE,
      is_milestone BOOLEAN NOT NULL DEFAULT FALSE,
      start_date DATE,
      finish_date DATE,
      duration_days NUMERIC(10,2),
      percent_complete NUMERIC(5,2) NOT NULL DEFAULT 0,
      predecessors VARCHAR(500),
      imported_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await pool.query('CREATE INDEX IF NOT EXISTS idx_schedule_project ON project_schedule_tasks(project_id, start_date)');
```

`ensureSchema()` runs on every boot, so the table appears on the next deploy — there is no
separate migration to run and no SQL to paste into Neon.

---

## Check it

```bash
cd backend
node --check backend-v3-enhanced.js      # syntax only
npm test                                  # 257 tests
```

Then deploy, and after the service is live:

```bash
curl -s https://YOUR-SERVICE.onrender.com/health | head -c 200
```

A `{"status":"SiteTrackerPro v3.0 Enhanced - Backend Running"...}` reply means the app booted
with the new module. If the deploy fails with `createScheduleModule is not a function`, insertion
1 was pasted as `require('./schedule')(...)` — re-read the note under it.
