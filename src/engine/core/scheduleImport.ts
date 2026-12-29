import { newId } from './ids';
import type { WbsActivity, ActivityDependency } from './planning';
import { parseXml, findChild, findChildren, attr } from './xml';

export interface ScheduleImportResult {
  activities: WbsActivity[];
  dependencies: ActivityDependency[];
  warnings: string[];
}

function textOf(parent: any, tag: string): string {
  const node = findChild(parent, tag);
  if (!node) return '';
  return (node.children || [])
    .map((c: any) => (c.type === 'text' ? c.text : ''))
    .join(' ')
    .trim();
}

function numOr(value: string, fallback = 0): number {
  const n = Number(String(value).trim());
  return Number.isFinite(n) ? n : fallback;
}

function makeActivity(overrides: Partial<WbsActivity> & { code?: string; name?: string }): WbsActivity {
  const code = (overrides.code ?? '').trim();
  const name = (overrides.name ?? '').trim() || code;
  return {
    id: newId('act'),
    code: code || name,
    name,
    phase: overrides.phase || 'General',
    activityType: overrides.activityType || '',
    description: overrides.description || '',
    boqItemIds: overrides.boqItemIds || [],
    quantity: Number.isFinite(overrides.quantity as number) ? (overrides.quantity as number) : 0,
    unit: overrides.unit || '',
    productivityId: overrides.productivityId ?? null,
    crews: Number.isFinite(overrides.crews as number) && (overrides.crews as number) > 0 ? (overrides.crews as number) : 1,
    responsibleTeam: overrides.responsibleTeam || '',
    progressStatus: overrides.progressStatus || 'not-started',
    progressPct: Number.isFinite(overrides.progressPct as number) ? (overrides.progressPct as number) : 0,
    progressMethod: overrides.progressMethod || 'manual',
    notes: overrides.notes || '',
  };
}

function progressStatusFromPct(pct: number): WbsActivity['progressStatus'] {
  if (pct >= 100) return 'complete';
  if (pct > 0) return 'in-progress';
  return 'not-started';
}

export function parseMsProjectXml(text: string): ScheduleImportResult {
  const warnings: string[] = [];
  const parsed = parseXml(text);
  if (parsed.errors.length) warnings.push(...parsed.errors);
  const root = parsed.root;
  if (!root) {
    warnings.push('Microsoft Project XML has no root element.');
    return { activities: [], dependencies: [], warnings };
  }

  const tasksNode = findChild(root, 'Tasks');
  if (!tasksNode) {
    warnings.push('Microsoft Project XML has no Tasks element.');
    return { activities: [], dependencies: [], warnings };
  }

  const taskNodes = findChildren(tasksNode, 'Task');
  if (taskNodes.length === 0) {
    warnings.push('No tasks found in Microsoft Project XML.');
    return { activities: [], dependencies: [], warnings };
  }

  const uidToId = new Map<string, string>();
  const activities: WbsActivity[] = [];

  for (const t of taskNodes) {
    // Skip summary/project-level task with no name.
    const name = textOf(t, 'Name');
    const uid = textOf(t, 'UID');
    if (!name && !textOf(t, 'WBS')) continue;
    // Skip the project summary task (OutlineLevel 0) if it has no WBS.
    const outlineLevel = textOf(t, 'OutlineLevel');
    if (outlineLevel === '0' && !textOf(t, 'WBS')) continue;

    const wbs = textOf(t, 'WBS');
    const code = wbs || textOf(t, 'ID') || name || `T${activities.length + 1}`;
    const pct = numOr(textOf(t, 'PercentComplete'), 0);
    const activity = makeActivity({
      code,
      name: name || code,
      phase: 'General',
      activityType: textOf(t, 'Type'),
      description: textOf(t, 'Notes'),
      quantity: 0,
      unit: '',
      crews: 1,
      responsibleTeam: textOf(t, 'ResourceNames'),
      progressStatus: progressStatusFromPct(pct),
      progressPct: pct,
      notes: textOf(t, 'Notes'),
    });
    activities.push(activity);
    if (uid) uidToId.set(uid, activity.id);
  }

  const dependencies: ActivityDependency[] = [];
  for (const t of taskNodes) {
    const uid = textOf(t, 'UID');
    const successorId = uid ? uidToId.get(uid) : undefined;
    if (!successorId) continue;
    for (const link of findChildren(t, 'PredecessorLink')) {
      const predUid = textOf(link, 'PredecessorUID');
      const predecessorId = uidToId.get(predUid);
      if (!predecessorId) {
        warnings.push(`Skipped a predecessor link with unknown UID ${predUid}.`);
        continue;
      }
      if (predecessorId === successorId) continue;
      dependencies.push({ id: newId('dep'), predecessorId, successorId, type: 'FS' });
    }
  }

  if (activities.length === 0) warnings.push('No importable activities found in Microsoft Project XML.');
  return { activities, dependencies, warnings };
}

function parseXerTables(text: string): Map<string, { fields: string[]; rows: Record<string, string>[] }> {
  const tables = new Map<string, { fields: string[]; rows: Record<string, string>[] }>();
  let current: string | null = null;
  let fields: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\r$/, '');
    if (line === '') continue;
    const parts = line.split('\t');
    const marker = parts[0];
    if (marker === '%T') {
      current = parts[1] || null;
      if (current && !tables.has(current)) tables.set(current, { fields: [], rows: [] });
      fields = [];
    } else if (marker === '%F' && current) {
      fields = parts.slice(1);
      const t = tables.get(current);
      if (t) t.fields = fields;
    } else if (marker === '%R' && current) {
      const t = tables.get(current);
      if (!t) continue;
      const vals = parts.slice(1);
      const row: Record<string, string> = {};
      (t.fields.length ? t.fields : fields).forEach((f, i) => {
        row[f] = vals[i] ?? '';
      });
      t.rows.push(row);
    } else if (marker === '%E') {
      current = null;
      fields = [];
    }
  }
  return tables;
}

export function parsePrimaveraXer(text: string): ScheduleImportResult {
  const warnings: string[] = [];
  const tables = parseXerTables(text);
  const taskTable = tables.get('TASK');
  if (!taskTable || taskTable.rows.length === 0) {
    warnings.push('Primavera XER has no TASK rows.');
    return { activities: [], dependencies: [], warnings };
  }

  const wbsTable = tables.get('PROJWBS');
  const wbsNameById = new Map<string, string>();
  if (wbsTable) {
    for (const row of wbsTable.rows) {
      const id = row.wbs_id || row.wbs_code;
      const name = row.wbs_name || row.wbs_short_name || '';
      if (id) wbsNameById.set(id, name);
    }
  }

  const uidToId = new Map<string, string>();
  const activities: WbsActivity[] = [];

  for (const row of taskTable.rows) {
    const taskId = row.task_id || row.task_code;
    const code = (row.task_code || row.task_id || '').trim();
    const name = (row.task_name || row.task_code || '').trim();
    if (!code && !name) continue;
    const pct = numOr(row.percent_complete || row.phys_percent_complete, 0);
    const wbsName = row.wbs_id ? (wbsNameById.get(row.wbs_id) || 'General') : 'General';
    const activity = makeActivity({
      code: code || name,
      name: name || code,
      phase: wbsName || 'General',
      activityType: row.task_type || row.taskType || '',
      description: row.task_name || '',
      quantity: numOr(row.target_qty || row.target_work_qty, 0),
      unit: '',
      crews: 1,
      responsibleTeam: '',
      progressStatus: progressStatusFromPct(pct),
      progressPct: pct,
      notes: '',
    });
    activities.push(activity);
    if (taskId) uidToId.set(taskId, activity.id);
  }

  const dependencies: ActivityDependency[] = [];
  const predTable = tables.get('TASKPRED');
  if (predTable) {
    for (const row of predTable.rows) {
      const successorId = uidToId.get(row.task_id);
      const predecessorId = uidToId.get(row.pred_task_id);
      if (!successorId || !predecessorId) continue;
      if (successorId === predecessorId) continue;
      const typeRaw = (row.pred_type || '').toUpperCase();
      if (typeRaw && !typeRaw.includes('FS')) continue;
      dependencies.push({ id: newId('dep'), predecessorId, successorId, type: 'FS' });
    }
  }

  if (activities.length === 0) warnings.push('No importable activities found in Primavera XER.');
  return { activities, dependencies, warnings };
}

// Aliases for compatibility.
export const parseMicrosoftProjectXml = parseMsProjectXml;
export const parseMsProject = parseMsProjectXml;
export const parsePrimavera = parsePrimaveraXer;
export const parseXer = parsePrimaveraXer;
export const parseScheduleXml = parseMsProjectXml;
export const parseScheduleXer = parsePrimaveraXer;
