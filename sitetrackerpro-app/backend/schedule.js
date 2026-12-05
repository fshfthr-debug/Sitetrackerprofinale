'use strict';

/**
 * Programme schedule (WBS) import and read-back.
 *
 * Why it exists: a contractor already plans the job in Microsoft Project or Primavera. What a
 * bank, a consultant or the Ministry of Revenue audits is not the plan but the plan *against*
 * the quantities, progress and payments the site records. This module brings the plan in so the
 * rest of the product can talk about the same tasks, dates and weights.
 *
 * What it reads: Microsoft Project's XML format (File -> Save As -> XML Format). The binary
 * .mpp format is deliberately not accepted: it is a proprietary compound document, and silently
 * failing on one would look like a broken upload instead of an unsupported format.
 *
 * No new dependency: Project XML is a flat list of <Task> elements, so a small reader is enough
 * and it keeps the deployment to the packages it already installs.
 */

const fs = require('fs');

const MAX_TASKS = 2000;
const HOURS_PER_DAY = 8;

// ==================== A SMALL, SAFE XML READER ====================
// Only element text is needed, never attributes or namespaces, so this reads the first
// <name>…</name> inside a block. A tag that is absent returns null instead of throwing, because
// Project omits optional tags freely (a milestone has no Duration, a summary has no Start).
const NAMED_ENTITIES = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&apos;': "'"
};

function decodeXml(text) {
  return String(text)
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&(amp|lt|gt|quot|apos);/g, match => NAMED_ENTITIES[match]);
}

function readTag(block, tag) {
  if (!block) return null;
  const match = new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>').exec(block);
  return match ? decodeXml(match[1]).trim() : null;
}

function readTagBlocks(block, tag) {
  if (!block) return [];
  const pattern = new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>', 'g');
  const found = [];
  let match;
  while ((match = pattern.exec(block)) !== null) found.push(match[1]);
  return found;
}

// ==================== FIELD PARSERS ====================

// Project writes dates as 2026-01-05T08:00:00 (no zone) and sometimes with a Z. A bare
// date-only value is midnight local, which is what a planner means by "starts that day".
function parseProjectDate(value) {
  if (!value) return null;
  const text = String(value).trim();
  if (!text) return null;
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return null;
  return date;
}

// ISO 8601 duration as Project writes it: PT32H0M0S (32 hours), P2D (2 days), PT0H0M0S.
function isoDurationHours(value) {
  if (!value) return null;
  const text = String(value).trim().toUpperCase();
  const match = /^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(text);
  if (!match) return null;
  const days = Number(match[1] || 0);
  const hours = Number(match[2] || 0);
  const minutes = Number(match[3] || 0);
  const seconds = Number(match[4] || 0);
  const total = days * HOURS_PER_DAY + hours + minutes / 60 + seconds / 3600;
  return Number.isFinite(total) ? total : null;
}

const round2 = value => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

function toDateOnly(date) {
  if (!date) return null;
  return date.toISOString().slice(0, 10);
}

const LINK_TYPES = { 0: 'FF', 1: 'FS', 2: 'SS', 3: 'SF' };

// LinkLag is written in tenths of a minute, which is why one working day is 4,800.
function lagDays(linkLag) {
  const raw = Number(linkLag);
  if (!Number.isFinite(raw) || raw === 0) return 0;
  return round2(raw / (HOURS_PER_DAY * 60 * 10));
}

// ==================== THE PARSER ====================

/**
 * Turns Microsoft Project XML into the rows this product stores.
 *
 * Returns { tasks, warnings, projectName }. It never throws on a bad task: the row is skipped
 * with a readable warning so one broken line cannot lose a 400-line programme.
 */
function parseProjectXml(xmlText) {
  const text = String(xmlText || '').replace(/^\uFEFF/, '');

  if (!/<Project[\s>]/i.test(text) && !/<Tasks[\s>]/i.test(text)) {
    return {
      tasks: [],
      warnings: [{
        row: 0,
        message: 'This is not Microsoft Project XML. In Project choose File > Save As, then "XML Format (*.xml)".'
      }],
      projectName: null
    };
  }

  const taskBlocks = readTagBlocks(text, 'Task');
  if (taskBlocks.length === 0) {
    return {
      tasks: [],
      warnings: [{ row: 0, message: 'The file has no <Task> entries, so there is nothing to import.' }],
      projectName: null
    };
  }

  const tasks = [];
  const warnings = [];
  const byUid = new Map();

  taskBlocks.forEach((block, index) => {
    const line = index + 1;

    // IsNull=1 is Project's empty row; it is not a task and must not become one.
    if (readTag(block, 'IsNull') === '1') return;

    const name = (readTag(block, 'Name') || '').trim();
    if (!name) {
      warnings.push({ row: line, message: `Task ${line} has no name and was skipped.` });
      return;
    }

    if (tasks.length >= MAX_TASKS) return;

    const uid = Number(readTag(block, 'UID'));
    const taskId = Number(readTag(block, 'ID'));
    const outlineLevelRaw = Number(readTag(block, 'OutlineLevel'));
    const outlineLevel = Number.isFinite(outlineLevelRaw) && outlineLevelRaw >= 1 ? Math.min(outlineLevelRaw, 10) : 1;

    const start = parseProjectDate(readTag(block, 'Start'));
    const finish = parseProjectDate(readTag(block, 'Finish'));

    if (!start && !finish) {
      warnings.push({ row: line, message: `"${name}" has no start or finish date, so it cannot be placed on the timeline.` });
    }

    const isSummary = readTag(block, 'Summary') === '1';
    const isMilestone = readTag(block, 'Milestone') === '1';

    const durationHours = isoDurationHours(readTag(block, 'Duration'));
    const calendarDays = start && finish ? Math.round((finish - start) / 86400000) : null;

    let durationDays;
    if (isMilestone) {
      durationDays = 0;
    } else if (durationHours !== null) {
      durationDays = round2(durationHours / HOURS_PER_DAY);
    } else if (calendarDays !== null) {
      durationDays = calendarDays;
    } else {
      durationDays = null;
    }

    const percentComplete = Number(readTag(block, 'PercentComplete'));

    // Predecessors are stored by UID in the XML but read by a planner as task numbers, so the
    // text keeps both: "3 FS +2d" means task 3, finish-to-start, two days of lag.
    const predecessors = readTagBlocks(block, 'PredecessorLink')
      .map(link => {
        const predecessorUid = Number(readTag(link, 'PredecessorUID'));
        if (!Number.isFinite(predecessorUid)) return null;
        const type = LINK_TYPES[Number(readTag(link, 'Type'))] || 'FS';
        const lag = lagDays(readTag(link, 'LinkLag'));
        return {
          uid: predecessorUid,
          type,
          lagDays: lag
        };
      })
      .filter(Boolean);

    const wbs = readTag(block, 'WBS') || readTag(block, 'OutlineNumber') || null;

    const task = {
      uid: Number.isFinite(uid) ? uid : null,
      taskId: Number.isFinite(taskId) ? taskId : null,
      wbs,
      name: name.slice(0, 500),
      outlineLevel,
      isSummary,
      isMilestone,
      startDate: toDateOnly(start),
      finishDate: toDateOnly(finish),
      durationDays,
      percentComplete: Number.isFinite(percentComplete) ? Math.max(0, Math.min(100, round2(percentComplete))) : 0,
      critical: readTag(block, 'Critical') === '1',
      predecessors,
      resourceNames: (readTag(block, 'ResourceNames') || '').slice(0, 500) || null
    };

    if (task.uid !== null) byUid.set(task.uid, task);
    tasks.push(task);
  });

  // Second pass: turn predecessor UIDs into task numbers once every task is known, and fill in
  // a WBS code for files that do not carry one.
  // The counter advances for every task, including ones that carry their own WBS code, so a
  // derived code stays in step with the outline instead of restarting under a provided one.
  const counter = new Array(11).fill(0);
  tasks.forEach(task => {
    counter[task.outlineLevel - 1] += 1;
    for (let level = task.outlineLevel; level < counter.length; level++) counter[level] = 0;
    if (!task.wbs) task.wbs = counter.slice(0, task.outlineLevel).join('.');

    task.predecessorText = task.predecessors
      .map(predecessor => {
        const target = byUid.get(predecessor.uid);
        const label = target ? (target.taskId !== null ? String(target.taskId) : target.wbs) : '#' + predecessor.uid;
        const lag = predecessor.lagDays > 0 ? ' +' + predecessor.lagDays + 'd'
          : predecessor.lagDays < 0 ? ' ' + predecessor.lagDays + 'd' : '';
        return `${label} ${predecessor.type}${lag}`;
      })
      .join(', ') || null;
  });

  return {
    tasks,
    warnings,
    projectName: (readTag(text, 'Name') || '').trim() || null
  };
}

// ==================== STORAGE ====================

/** Replaces a project's programme in one transaction: an import is the whole plan, not an edit. */
async function replaceProjectSchedule({ pool, projectId, tasks }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM project_schedule_tasks WHERE project_id = $1', [projectId]);

    if (tasks.length > 0) {
      const columns = 13;
      const values = [];
      const placeholders = tasks.map((task, index) => {
        const base = index * columns;
        values.push(
          projectId,
          task.uid,
          task.taskId,
          task.wbs,
          task.name,
          task.outlineLevel,
          task.isSummary,
          task.isMilestone,
          task.startDate,
          task.finishDate,
          task.durationDays,
          task.percentComplete,
          task.predecessorText || task.resourceNames
        );
        return '(' + Array.from({ length: columns }, (_, offset) => '$' + (base + offset + 1)).join(', ') + ')';
      });

      await client.query(
        `INSERT INTO project_schedule_tasks
           (project_id, uid, task_id, wbs, name, outline_level, is_summary, is_milestone,
            start_date, finish_date, duration_days, percent_complete, predecessors)
         VALUES ${placeholders.join(', ')}`,
        values
      );
    }

    await client.query('COMMIT');
    return true;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) { /* the original error wins */ }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Reads a programme back with the four numbers a review meeting actually asks for: how long the
 * plan runs, how much of it is done, what is late, and what is on the critical path.
 */
async function buildSchedule({ db, projectId }) {
  const id = Number(projectId);
  if (!Number.isInteger(id) || id <= 0) return null;

  const projectResult = await db.query('SELECT id, name, budget, location, timeline FROM projects WHERE id = $1', [id]);
  const project = projectResult.rows[0];
  if (!project) return null;

  let rows = [];
  try {
    const result = await db.query(
      `SELECT id, uid, task_id, wbs, name, outline_level, is_summary, is_milestone,
              start_date, finish_date, duration_days, percent_complete, predecessors, imported_at
         FROM project_schedule_tasks
        WHERE project_id = $1
        ORDER BY COALESCE(start_date, DATE '9999-12-31'), COALESCE(task_id, id), id`,
      [id]
    );
    rows = result.rows;
  } catch (err) {
    // 42P01 = the table is not there yet, which only happens on a database that has not run
    // ensureSchema() since this feature shipped. An empty programme is the honest answer.
    if (err.code !== '42P01') throw err;
  }

  const tasks = rows.map(row => ({
    id: row.id,
    uid: row.uid,
    taskId: row.task_id,
    wbs: row.wbs,
    name: row.name,
    outlineLevel: Number(row.outline_level) || 1,
    isSummary: Boolean(row.is_summary),
    isMilestone: Boolean(row.is_milestone),
    startDate: row.start_date ? new Date(row.start_date).toISOString().slice(0, 10) : null,
    finishDate: row.finish_date ? new Date(row.finish_date).toISOString().slice(0, 10) : null,
    durationDays: row.duration_days === null ? null : Number(row.duration_days),
    percentComplete: row.percent_complete === null ? 0 : Number(row.percent_complete),
    predecessors: row.predecessors || null
  }));

  const dated = tasks.filter(task => task.startDate && task.finishDate);
  const leaf = tasks.filter(task => !task.isSummary);
  const today = new Date().toISOString().slice(0, 10);

  const start = dated.reduce((earliest, task) => (!earliest || task.startDate < earliest ? task.startDate : earliest), null);
  const finish = dated.reduce((latest, task) => (!latest || task.finishDate > latest ? task.finishDate : latest), null);
  const spanDays = start && finish
    ? Math.round((new Date(finish) - new Date(start)) / 86400000) + 1
    : 0;

  // Weighted by duration, so a 40-day activity moves the figure far more than a 1-day one.
  const totalWeight = leaf.reduce((sum, task) => sum + Math.max(0, task.durationDays || 0), 0);
  const doneWeight = leaf.reduce((sum, task) => sum + Math.max(0, task.durationDays || 0) * (task.percentComplete / 100), 0);

  const overdue = leaf.filter(task => task.finishDate && task.finishDate < today && task.percentComplete < 100);
  const milestones = leaf.filter(task => task.isMilestone);

  return {
    project: {
      id: project.id,
      name: project.name,
      location: project.location,
      timeline: project.timeline
    },
    generatedAt: new Date().toISOString(),
    summary: {
      tasks: tasks.length,
      activities: leaf.length,
      milestones: milestones.length,
      start,
      finish,
      spanDays,
      percentComplete: totalWeight > 0 ? round2((doneWeight / totalWeight) * 100) : 0,
      overdue: overdue.length,
      milestonesDone: milestones.filter(task => task.percentComplete >= 100).length,
      importedAt: rows.length > 0 ? rows[0].imported_at : null
    },
    tasks
  };
}

// ==================== ROUTES ====================
function createScheduleModule({ app, pool, verifyToken, requireProjectAccess, upload, serverError, audit }) {
  // POST /api/projects/:projectId/schedule/import
  // The plan replaces the previous one: re-importing after a re-baseline must not leave two
  // programmes on the screen and a doubled Gantt.
  app.post('/api/projects/:projectId/schedule/import', verifyToken, requireProjectAccess(req => req.params.projectId), upload.single('file'), async (req, res) => {
    const discardStaged = () => (req.file ? fs.promises.unlink(req.file.path).catch(() => {}) : Promise.resolve());

    try {
      if (!req.file) {
        return res.status(400).json({ error: 'No file was received. Choose the .xml file exported from Microsoft Project.' });
      }

      const originalName = String(req.file.originalname || 'schedule.xml').slice(0, 255);
      if (!/\.xml$/i.test(originalName)) {
        await discardStaged();
        return res.status(400).json({
          error: 'Only Microsoft Project XML is accepted (.xml). In Project choose File > Save As, then "XML Format (*.xml)".',
          code: 'unsupported_schedule_format'
        });
      }

      const text = await fs.promises.readFile(req.file.path, 'utf8');
      await discardStaged();

      const { tasks, warnings } = parseProjectXml(text);

      if (tasks.length === 0) {
        return res.status(400).json({
          error: warnings[0]?.message || 'No tasks could be read from that file.',
          warnings
        });
      }

      const projectId = Number(req.params.projectId);
      await replaceProjectSchedule({ pool, projectId, tasks });

      const pack = await buildSchedule({ db: pool, projectId });

      if (audit && audit.record) {
        await audit.record(pool, {
          action: 'upload.schedule',
          targetType: 'project',
          targetId: projectId,
          summary: 'Imported a programme of ' + tasks.length + ' tasks from ' + originalName,
          detail: { file: originalName, tasks: tasks.length, warnings: warnings.length },
          req
        });
      }

      res.json({
        success: true,
        imported: tasks.length,
        warnings,
        schedule: pack
      });
    } catch (err) {
      serverError(res, 'POST schedule import', err);
    }
  });

  // GET /api/projects/:projectId/schedule
  app.get('/api/projects/:projectId/schedule', verifyToken, requireProjectAccess(req => req.params.projectId), async (req, res) => {
    try {
      const pack = await buildSchedule({ db: pool, projectId: req.params.projectId });
      if (!pack) return res.status(404).json({ error: 'Project not found' });
      res.json(pack);
    } catch (err) {
      serverError(res, 'GET schedule', err);
    }
  });

  return { parseProjectXml, buildSchedule };
}

module.exports = {
  createScheduleModule,
  parseProjectXml,
  buildSchedule,
  replaceProjectSchedule,
  HOURS_PER_DAY,
  MAX_TASKS
};
