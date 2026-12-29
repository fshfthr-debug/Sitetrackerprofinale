/**
 * Resource aggregation, scheduling and cash-flow calculations (Phase 11).
 */
import type { BoqItem } from './boq';
import {
  calculateCostSummary,
  validateRateComponent,
  type CostingState,
  type CostRow,
  type CostSummary,
} from './costing';
import {
  ALLOCATION_METHODS,
  RESOURCE_CATEGORIES,
  RESOURCE_CATEGORY_GROUPS,
  RESOURCE_CATEGORY_LABELS,
  addCalendarDays,
  addWorkingDays,
  convertQuantity,
  fallbackCategory,
  isIsoDate,
  isWorkingDay,
  nextWorkingDate,
  normalizeName,
  normalizeUnit,
  workingDatesBetween,
  type ActivityDependency,
  type AllocationMethod,
  type CashFlowSettings,
  type PlanningState,
  type PlanningWarning,
  type ProductivityAssumption,
  type ResourceAdjustment,
  type ResourceCategory,
  type ResourceGroup,
  type WbsActivity,
  type WorkingCalendar,
} from './planning';

// ---- Resource aggregation ------------------------------------------------

export interface ResourceContribution {
  resourceId: string;
  resourceName: string;
  category: ResourceCategory;
  resourceUnit: string;
  itemId: string;
  code: string;
  description: string;
  itemUnit: string;
  estimateStatus: CostRow['status'];
  componentId: string;
  componentKind: string;
  componentName: string;
  componentQuantityPerUnit: number;
  componentUnit: string;
  componentRate: number;
  /** BOQ estimate snapshot quantity times component quantity per BOQ unit. */
  rawQuantity: number;
  /** Quantity in the resource reporting unit. Null when units are incompatible. */
  quantity: number | null;
  cost: number;
  status: 'ok' | 'incompatible-unit' | 'missing-definition';
  warning?: string;
}

export interface ResourceTotal {
  resourceId: string;
  name: string;
  category: ResourceCategory;
  categoryLabel: string;
  group: ResourceGroup;
  unit: string;
  source: 'defined' | 'unmapped';
  rawQuantity: number;
  adjustmentQuantity: number;
  totalQuantity: number;
  totalCost: number;
  availableQuantity: number | null;
  shortage: number | null;
  adjustments: ResourceAdjustment[];
  contributions: ResourceContribution[];
  itemIds: string[];
  warnings: string[];
}

export interface ResourceCategoryTotal {
  category: ResourceCategory;
  label: string;
  group: ResourceGroup;
  resources: ResourceTotal[];
  totalCost: number;
}

export interface ResourceAggregation {
  resources: ResourceTotal[];
  byCategory: ResourceCategoryTotal[];
  adjustments: ResourceAdjustment[];
  totalCost: number;
  missingDefinitionCount: number;
  incompatibleCount: number;
  warningCount: number;
  warnings: PlanningWarning[];
}

interface ResourceBucket {
  resourceId: string;
  name: string;
  category: ResourceCategory;
  unit: string;
  source: 'defined' | 'unmapped';
  rawQuantity: number;
  totalCost: number;
  contributions: ResourceContribution[];
  itemIds: string[];
  warnings: string[];
}

/**
 * Aggregate resource quantities from BOQ estimate rate snapshots.
 * Each estimate item is processed once. Manual adjustments add a signed quantity with a reason.
 */
export function aggregateResources(boq: readonly BoqItem[], costing: CostingState, planning: PlanningState): ResourceAggregation {
  const summary: CostSummary = calculateCostSummary(boq, costing);
  const warnings: PlanningWarning[] = [];
  const buckets = new Map<string, ResourceBucket>();
  const seenItemIds = new Set<string>();
  const defs = planning.resourceDefinitions;

  for (const row of summary.rows) {
    if (seenItemIds.has(row.itemId)) {
      warnings.push({ kind: 'duplicate-boq-item', itemId: row.itemId, message: `BOQ item "${row.code || row.itemId}" appears more than once; only the first entry was aggregated.` });
      continue;
    }
    seenItemIds.add(row.itemId);
    const est = row.estimate;
    if (!est) {
      warnings.push({ kind: row.status === 'invalid' ? 'invalid-boq-item' : 'missing-estimate', itemId: row.itemId, message: `BOQ item "${row.code || row.itemId}" has no valid cost estimate; resource requirements are incomplete.` });
      continue;
    }
    if (row.status === 'invalid' || est.quantity === null || !Number.isFinite(est.quantity)) {
      warnings.push({ kind: 'invalid-estimate', itemId: row.itemId, message: `BOQ item "${row.code}" has an invalid cost estimate; resource requirements were skipped.` });
      continue;
    }
    if (row.status === 'stale') {
      warnings.push({ kind: 'stale-estimate', itemId: row.itemId, message: `BOQ item "${row.code}" has a stale estimate; resource quantities use the saved snapshot.` });
    }
    if (est.quantity < 0) {
      warnings.push({ kind: 'negative-quantity', itemId: row.itemId, message: `BOQ item "${row.code}" has a negative estimated quantity; resource totals include negative values.` });
    }
    if (est.components.length === 0) {
      warnings.push({ kind: 'no-rate-analysis', itemId: row.itemId, message: `BOQ item "${row.code}" has a direct unit rate with no resource components; resources for it are incomplete.` });
      continue;
    }
    for (const c of est.components) {
      const componentErrors = validateRateComponent(c);
      if (componentErrors.length) {
        warnings.push({ kind: 'invalid-component', itemId: row.itemId, message: `BOQ item "${row.code}", component "${c.name || c.id}": ${componentErrors.join(' ')}` });
        continue;
      }
      const componentName = c.name.trim();
      const def = defs.find((d) => d.kind === c.kind && normalizeName(d.name) === normalizeName(componentName));
      const expectedUnit = def ? normalizeUnit(def.unit) || def.unit.trim() : normalizeUnit(c.unit) || c.unit.trim();
      const category = def ? def.category : fallbackCategory(c.kind);
      const resourceId = def ? `defined:${def.id}` : `unmapped:${c.kind}:${normalizeName(componentName)}:${expectedUnit}`;
      const rawQuantity = est.quantity * c.quantity;
      const cost = rawQuantity * c.rate;
      if (!Number.isFinite(rawQuantity) || !Number.isFinite(cost)) {
        warnings.push({ kind: 'invalid-component', itemId: row.itemId, message: `BOQ item "${row.code}", component "${componentName}": computed quantity is not finite.` });
        continue;
      }
      let quantity: number | null;
      let status: ResourceContribution['status'];
      let warning: string | undefined;
      if (def) {
        quantity = convertQuantity(rawQuantity, c.unit, def.unit);
        if (quantity === null) {
          status = 'incompatible-unit';
          warning = `Unit mismatch for "${componentName}" on BOQ item "${row.code}": component uses ${normalizeUnit(c.unit) || c.unit}, definition expects ${expectedUnit}.`;
          warnings.push({ kind: 'incompatible-unit', itemId: row.itemId, resourceId, message: warning });
        } else {
          status = 'ok';
        }
      } else {
        quantity = rawQuantity;
        status = 'missing-definition';
      }
      let bucket = buckets.get(resourceId);
      if (!bucket) {
        bucket = {
          resourceId,
          name: def ? def.name.trim() : componentName,
          category,
          unit: expectedUnit,
          source: def ? 'defined' : 'unmapped',
          rawQuantity: 0,
          totalCost: 0,
          contributions: [],
          itemIds: [],
          warnings: [],
        };
        buckets.set(resourceId, bucket);
      }
      const contribution: ResourceContribution = {
        resourceId,
        resourceName: bucket.name,
        category,
        resourceUnit: expectedUnit,
        itemId: row.itemId,
        code: row.code,
        description: row.description,
        itemUnit: row.unit,
        estimateStatus: row.status,
        componentId: c.id,
        componentKind: c.kind,
        componentName,
        componentQuantityPerUnit: c.quantity,
        componentUnit: c.unit,
        componentRate: c.rate,
        rawQuantity,
        quantity,
        cost,
        status,
        warning,
      };
      bucket.contributions.push(contribution);
      if (!bucket.itemIds.includes(row.itemId)) bucket.itemIds.push(row.itemId);
      if (quantity !== null) {
        bucket.rawQuantity += quantity;
        bucket.totalCost += cost;
      } else if (warning && !bucket.warnings.includes(warning)) {
        bucket.warnings.push(warning);
      }
    }
  }

  for (const w of summary.warnings) {
    if (w.kind === 'orphan-estimate' || w.kind === 'invalid-settings') {
      warnings.push({ kind: w.kind, itemId: w.itemId, message: w.message });
    }
  }

  const validAdjustments: ResourceAdjustment[] = [];
  const adjustmentsByResource = new Map<string, ResourceAdjustment[]>();
  for (const adj of planning.adjustments) {
    if (!adj || typeof adj.resourceId !== 'string' || !Number.isFinite(adj.quantity) || adj.quantity === 0 || !adj.reason?.trim()) {
      warnings.push({ kind: 'invalid-adjustment', message: 'Skipped an invalid manual resource adjustment.' });
      continue;
    }
    if (!buckets.has(adj.resourceId)) {
      warnings.push({ kind: 'orphan-adjustment', resourceId: adj.resourceId, message: `Manual adjustment "${adj.reason}" references a resource that is not present in the current aggregation.` });
      continue;
    }
    validAdjustments.push({ ...adj });
    if (!adjustmentsByResource.has(adj.resourceId)) adjustmentsByResource.set(adj.resourceId, []);
    adjustmentsByResource.get(adj.resourceId)!.push({ ...adj });
  }

  const availabilityByResource = new Map<string, { availableQuantity: number; note: string }>();
  for (const a of planning.resourceAvailability) {
    if (!a || !Number.isFinite(a.availableQuantity) || a.availableQuantity < 0) {
      warnings.push({ kind: 'invalid-availability', message: 'Skipped an invalid resource availability record.' });
      continue;
    }
    availabilityByResource.set(a.resourceId, { availableQuantity: a.availableQuantity, note: a.note ?? '' });
  }

  const resources: ResourceTotal[] = [];
  for (const bucket of buckets.values()) {
    if (bucket.source === 'unmapped') {
      warnings.push({
        kind: 'missing-resource-definition',
        resourceId: bucket.resourceId,
        message: `No resource definition matches ${bucket.contributions[0]?.componentKind ?? 'component'} "${bucket.name}". It is grouped under ${RESOURCE_CATEGORY_LABELS[bucket.category]}. Add a resource definition to classify it.`,
      });
    }
    const adjustments = adjustmentsByResource.get(bucket.resourceId) ?? [];
    const adjustmentQuantity = adjustments.reduce((sum, a) => sum + a.quantity, 0);
    const totalQuantity = bucket.rawQuantity + adjustmentQuantity;
    const avail = availabilityByResource.get(bucket.resourceId);
    const availableQuantity = avail ? avail.availableQuantity : null;
    const shortage = availableQuantity !== null ? Math.max(0, totalQuantity - availableQuantity) : null;
    if (shortage !== null && shortage > 0) {
      warnings.push({
        kind: 'resource-shortage',
        resourceId: bucket.resourceId,
        message: `Resource "${bucket.name}" is short by ${Number(shortage.toPrecision(8))} ${bucket.unit}.`,
      });
    }
    resources.push({
      resourceId: bucket.resourceId,
      name: bucket.name,
      category: bucket.category,
      categoryLabel: RESOURCE_CATEGORY_LABELS[bucket.category],
      group: RESOURCE_CATEGORY_GROUPS[bucket.category],
      unit: bucket.unit,
      source: bucket.source,
      rawQuantity: bucket.rawQuantity,
      adjustmentQuantity,
      totalQuantity,
      totalCost: bucket.totalCost,
      availableQuantity,
      shortage,
      adjustments,
      contributions: bucket.contributions,
      itemIds: bucket.itemIds,
      warnings: bucket.warnings,
    });
  }
  resources.sort((a, b) => RESOURCE_CATEGORIES.indexOf(a.category) - RESOURCE_CATEGORIES.indexOf(b.category) || a.name.localeCompare(b.name) || a.unit.localeCompare(b.unit));

  const byCategory: ResourceCategoryTotal[] = [];
  for (const category of RESOURCE_CATEGORIES) {
    const list = resources.filter((r) => r.category === category);
    if (!list.length) continue;
    byCategory.push({
      category,
      label: RESOURCE_CATEGORY_LABELS[category],
      group: RESOURCE_CATEGORY_GROUPS[category],
      resources: list,
      totalCost: list.reduce((sum, r) => sum + r.totalCost, 0),
    });
  }

  return {
    resources,
    byCategory,
    adjustments: validAdjustments,
    totalCost: resources.reduce((sum, r) => sum + r.totalCost, 0),
    missingDefinitionCount: resources.filter((r) => r.source === 'unmapped').length,
    incompatibleCount: resources.reduce((sum, r) => sum + r.contributions.filter((c) => c.status === 'incompatible-unit').length, 0),
    warningCount: warnings.length,
    warnings,
  };
}

// ---- Productivity and scheduling -----------------------------------------

export interface ScheduledActivity {
  activityId: string;
  code: string;
  name: string;
  phase: string;
  activityType: string;
  quantity: number;
  unit: string;
  productivityId: string | null;
  productivityName: string;
  productivityValue: number | null;
  productivityUnit: string;
  crews: number;
  durationDays: number | null;
  workingDays: number | null;
  startDate: string | null;
  finishDate: string | null;
  earlyStart: string | null;
  earlyFinish: string | null;
  lateStart: string | null;
  lateFinish: string | null;
  totalFloat: number | null;
  critical: boolean;
  responsibleTeam: string;
  progressStatus: WbsActivity['progressStatus'];
  progressPct: number;
  boqItemIds: string[];
  warnings: string[];
}

export interface ScheduleResult {
  ok: boolean;
  activities: ScheduledActivity[];
  projectStartDate: string;
  firstWorkingDate: string | null;
  projectFinishDate: string | null;
  projectWorkingDays: number;
  criticalActivityIds: string[];
  warnings: PlanningWarning[];
}

/** Estimated working duration in days before rounding up for the calendar. */
export function activityDurationDays(activity: WbsActivity, productivity: ProductivityAssumption | undefined): number | null {
  if (!productivity) return null;
  if (typeof productivity.value !== 'number' || !Number.isFinite(productivity.value) || productivity.value <= 0) return null;
  if (typeof activity.quantity !== 'number' || !Number.isFinite(activity.quantity) || activity.quantity < 0) return null;
  if (typeof activity.crews !== 'number' || !Number.isFinite(activity.crews) || activity.crews <= 0) return null;
  const duration = activity.quantity / (productivity.value * activity.crews);
  return Number.isFinite(duration) ? duration : null;
}

/**
 * Calculate a finish-to-start schedule with a working calendar and critical path.
 * Working duration = ceil(quantity / (daily production per crew x crews)).
 */
export function calculateSchedule(planning: PlanningState): ScheduleResult {
  const warnings: PlanningWarning[] = [];
  const activityWarnings = new Map<string, string[]>();
  const addWarning = (kind: string, message: string, severity: 'warning' | 'error', activityId?: string) => {
    warnings.push({ kind, message, severity, activityId });
    if (activityId) {
      if (!activityWarnings.has(activityId)) activityWarnings.set(activityId, []);
      activityWarnings.get(activityId)!.push(message);
    }
  };
  const settings = planning.schedule;
  const calendar = settings.calendar;
  const calendarValid =
    isIsoDate(settings.projectStartDate) &&
    Array.isArray(calendar.workDays) &&
    calendar.workDays.length > 0 &&
    calendar.workDays.every((d) => Number.isInteger(d) && d >= 1 && d <= 7) &&
    Array.isArray(calendar.holidays) &&
    calendar.holidays.every((d) => isIsoDate(d));

  const prodById = new Map(planning.productivity.map((p) => [p.id, p]));
  const activities = planning.activities;
  const activityIds = new Set(activities.map((a) => a.id));
  const results = new Map<string, ScheduledActivity>();
  const durationMap = new Map<string, number | null>();

  for (const activity of activities) {
    const productivity = activity.productivityId ? prodById.get(activity.productivityId) : undefined;
    let duration: number | null = null;
    if (!productivity) {
      addWarning('missing-productivity', `Activity "${activity.code}" has no productivity assumption; duration cannot be calculated.`, 'error', activity.id);
    } else if (!Number.isFinite(productivity.value) || productivity.value <= 0) {
      addWarning('invalid-productivity', `Activity "${activity.code}" has an invalid productivity value.`, 'error', activity.id);
    } else if (!Number.isFinite(activity.quantity) || activity.quantity < 0) {
      addWarning('invalid-quantity', `Activity "${activity.code}" has an invalid quantity.`, 'error', activity.id);
    } else if (!Number.isFinite(activity.crews) || activity.crews <= 0) {
      addWarning('invalid-crews', `Activity "${activity.code}" needs a positive number of crews or equipment units.`, 'error', activity.id);
    } else {
      duration = activity.quantity / (productivity.value * activity.crews);
      if (!Number.isFinite(duration)) {
        duration = null;
        addWarning('invalid-duration', `Activity "${activity.code}" duration is not finite.`, 'error', activity.id);
      }
    }
    durationMap.set(activity.id, duration);
    results.set(activity.id, {
      activityId: activity.id,
      code: activity.code,
      name: activity.name,
      phase: activity.phase,
      activityType: activity.activityType,
      quantity: activity.quantity,
      unit: activity.unit,
      productivityId: activity.productivityId,
      productivityName: productivity?.name ?? '',
      productivityValue: productivity && Number.isFinite(productivity.value) ? productivity.value : null,
      productivityUnit: productivity?.unit ?? '',
      crews: activity.crews,
      durationDays: duration,
      workingDays: null,
      startDate: null,
      finishDate: null,
      earlyStart: null,
      earlyFinish: null,
      lateStart: null,
      lateFinish: null,
      totalFloat: null,
      critical: false,
      responsibleTeam: activity.responsibleTeam,
      progressStatus: activity.progressStatus,
      progressPct: activity.progressPct,
      boqItemIds: [...activity.boqItemIds],
      warnings: [],
    });
  }

  if (!calendarValid) {
    addWarning('invalid-calendar', 'Project start date or working calendar is invalid; activities cannot be scheduled.', 'error');
    for (const a of activities) results.get(a.id)!.warnings = activityWarnings.get(a.id) ?? [];
    return {
      ok: false,
      activities: activities.map((a) => results.get(a.id)!),
      projectStartDate: settings.projectStartDate,
      firstWorkingDate: null,
      projectFinishDate: null,
      projectWorkingDays: 0,
      criticalActivityIds: [],
      warnings,
    };
  }

  if (!activities.length) {
    addWarning('no-activities', 'No WBS activities are defined.', 'warning');
    return { ok: false, activities: [], projectStartDate: settings.projectStartDate, firstWorkingDate: nextWorkingDate(settings.projectStartDate, calendar), projectFinishDate: null, projectWorkingDays: 0, criticalActivityIds: [], warnings };
  }

  const adj = new Map<string, string[]>();
  const preds = new Map<string, string[]>();
  const indegree = new Map<string, number>();
  for (const a of activities) {
    adj.set(a.id, []);
    preds.set(a.id, []);
    indegree.set(a.id, 0);
  }
  const seenEdges = new Set<string>();
  for (const dep of planning.dependencies as ActivityDependency[]) {
    const key = `${dep.predecessorId}->${dep.successorId}`;
    if (!activityIds.has(dep.predecessorId) || !activityIds.has(dep.successorId)) {
      addWarning('invalid-dependency', 'A dependency references an activity that does not exist.', 'error');
      continue;
    }
    if (dep.predecessorId === dep.successorId) {
      addWarning('invalid-dependency', 'An activity cannot depend on itself.', 'error');
      continue;
    }
    if (seenEdges.has(key)) {
      addWarning('duplicate-dependency', 'A duplicate finish-to-start dependency was skipped.', 'error');
      continue;
    }
    seenEdges.add(key);
    adj.get(dep.predecessorId)!.push(dep.successorId);
    preds.get(dep.successorId)!.push(dep.predecessorId);
    indegree.set(dep.successorId, (indegree.get(dep.successorId) ?? 0) + 1);
  }

  const order = new Map(activities.map((a, index) => [a.id, index]));
  const queue = activities.filter((a) => (indegree.get(a.id) ?? 0) === 0).map((a) => a.id);
  queue.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
  const topo: string[] = [];
  while (queue.length) {
    const id = queue.shift()!;
    topo.push(id);
    for (const next of adj.get(id) ?? []) {
      const left = (indegree.get(next) ?? 0) - 1;
      indegree.set(next, left);
      if (left === 0) queue.push(next);
    }
    queue.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
  }

  const firstWorking = nextWorkingDate(settings.projectStartDate, calendar);
  for (const id of topo) {
    const activity = activities.find((a) => a.id === id)!;
    const res = results.get(id)!;
    const duration = durationMap.get(id) ?? null;
    if (duration === null) {
      res.warnings = [...(activityWarnings.get(id) ?? [])];
      continue;
    }
    const incoming = preds.get(id) ?? [];
    const unscheduledPred = incoming.find((p) => results.get(p)?.startDate === null || !results.has(p));
    if (unscheduledPred) {
      const code = activities.find((a) => a.id === unscheduledPred)?.code ?? unscheduledPred;
      addWarning('unscheduled-predecessor', `Activity "${activity.code}" cannot start because predecessor "${code}" is unscheduled.`, 'error', id);
      res.warnings = [...(activityWarnings.get(id) ?? [])];
      continue;
    }
    let es: string | null;
    if (incoming.length === 0) {
      es = firstWorking;
    } else {
      const maxFinish = incoming.map((p) => results.get(p)!.finishDate!).sort().slice(-1)[0];
      es = nextWorkingDate(addCalendarDays(maxFinish, 1), calendar);
    }
    if (!es) {
      addWarning('calendar-error', `Activity "${activity.code}" cannot be placed on the working calendar.`, 'error', id);
      res.warnings = [...(activityWarnings.get(id) ?? [])];
      continue;
    }
    const workingDays = duration > 0 ? Math.max(1, Math.ceil(duration)) : 0;
    const finish = workingDays <= 1 ? es : addWorkingDays(es, workingDays - 1, calendar);
    if (!finish) {
      addWarning('calendar-error', `Activity "${activity.code}" finish date cannot be calculated.`, 'error', id);
      res.warnings = [...(activityWarnings.get(id) ?? [])];
      continue;
    }
    res.durationDays = duration;
    res.workingDays = workingDays;
    res.startDate = es;
    res.finishDate = finish;
    res.earlyStart = es;
    res.earlyFinish = finish;
    res.warnings = [...(activityWarnings.get(id) ?? [])];
  }

  const topoSet = new Set(topo);
  for (const activity of activities) {
    if (!topoSet.has(activity.id)) {
      addWarning('dependency-cycle', `Activity "${activity.code}" is in or depends on a dependency cycle; it cannot be scheduled.`, 'error', activity.id);
      const res = results.get(activity.id)!;
      res.warnings = [...(activityWarnings.get(activity.id) ?? [])];
    }
  }

  const scheduled = Array.from(results.values()).filter((r) => r.earlyStart !== null && r.earlyFinish !== null);
  const projectFinishDate = scheduled.length ? scheduled.map((r) => r.earlyFinish!).sort().slice(-1)[0] : null;
  let projectWorkingDays = 0;
  const criticalActivityIds: string[] = [];

  if (projectFinishDate && firstWorking) {
    const workingDates: string[] = [];
    let cur: string | null = firstWorking;
    let guard = 0;
    while (cur && cur <= projectFinishDate && guard++ < 200000) {
      workingDates.push(cur);
      cur = nextWorkingDate(addCalendarDays(cur, 1), calendar);
    }
    projectWorkingDays = workingDates.length;
    const lastIdx = workingDates.length - 1;
    const indexOf = new Map(workingDates.map((d, i) => [d, i]));
    const lateIdx = new Map<string, { LS: number; LF: number }>();

    for (let i = topo.length - 1; i >= 0; i--) {
      const id = topo[i];
      const res = results.get(id);
      if (!res || res.earlyStart === null || res.workingDays === null) continue;
      const successors = (adj.get(id) ?? []).filter((s) => results.get(s)?.earlyStart !== null && results.get(s)?.workingDays !== null);
      let lf = lastIdx;
      if (successors.length) {
        let minLs = Number.POSITIVE_INFINITY;
        for (const s of successors) {
          const late = lateIdx.get(s);
          if (late) minLs = Math.min(minLs, late.LS - 1);
        }
        if (Number.isFinite(minLs)) lf = minLs;
      }
      const safeLf = Math.max(0, Math.min(lastIdx, lf));
      const ls = res.workingDays <= 0 ? safeLf : safeLf - res.workingDays + 1;
      const safeLs = Math.max(0, Math.min(safeLf, ls));
      lateIdx.set(id, { LS: safeLs, LF: safeLf });
      const earlyIdx = indexOf.get(res.earlyStart) ?? 0;
      const totalFloat = safeLs - earlyIdx;
      res.lateStart = workingDates[safeLs];
      res.lateFinish = workingDates[safeLf];
      res.totalFloat = totalFloat;
      res.critical = totalFloat === 0;
      if (res.critical) criticalActivityIds.push(id);
    }
    criticalActivityIds.sort((a, b) => {
      const ra = results.get(a)!;
      const rb = results.get(b)!;
      return (ra.earlyStart ?? '').localeCompare(rb.earlyStart ?? '') || ra.code.localeCompare(rb.code);
    });
  }

  for (const res of results.values()) res.warnings = [...(activityWarnings.get(res.activityId) ?? [])];

  return {
    ok: activities.length > 0 && warnings.every((w) => w.severity !== 'error'),
    activities: activities.map((a) => results.get(a.id)!),
    projectStartDate: settings.projectStartDate,
    firstWorkingDate: firstWorking,
    projectFinishDate,
    projectWorkingDays,
    criticalActivityIds,
    warnings,
  };
}

// ---- Cash flow, budget allocation and procurement forecast ---------------

export interface ActivityCostAllocation {
  activityId: string;
  code: string;
  name: string;
  phase: string;
  directCost: number;
  allocatedCost: number;
  scheduled: boolean;
  startDate: string | null;
  finishDate: string | null;
  workingDays: number | null;
  critical: boolean;
  responsibleTeam: string;
  progressStatus: WbsActivity['progressStatus'];
  progressPct: number;
  monthly: Array<{ month: string; amount: number }>;
}

export interface MonthlyCashFlow {
  month: string;
  plannedExpenditure: number;
  cumulativePlannedExpenditure: number;
  plannedCertificate: number;
  cumulativePlannedCertificates: number;
  retentionHeld: number;
  actualExpenditure: number;
  cumulativeActualExpenditure: number;
  certifiedPayments: number;
  cumulativeCertifiedPayments: number;
}

export interface ResourceProcurementForecast {
  resourceId: string;
  name: string;
  category: ResourceCategory;
  categoryLabel: string;
  unit: string;
  monthly: Array<{ month: string; quantity: number }>;
  totalQuantity: number;
}

export interface CashFlowResult {
  currency: string;
  roundingDecimals: number;
  allocationMethod: AllocationMethod;
  paymentRetentionPct: number;
  projectStartDate: string;
  projectFinishDate: string | null;
  grandTotal: number;
  directCostSubtotal: number;
  totalAllocated: number;
  unallocatedBudget: number;
  unscheduledAllocation: number;
  plannedExpenditureTotal: number;
  plannedCertificatesTotal: number;
  retentionTotal: number;
  actualExpenditureTotal: number;
  certifiedPaymentsTotal: number;
  remainingBudget: number;
  budgetUtilizationPct: number;
  plannedUtilizationPct: number;
  monthly: MonthlyCashFlow[];
  activityAllocations: ActivityCostAllocation[];
  procurementForecast: ResourceProcurementForecast[];
  warnings: PlanningWarning[];
}

/**
 * Connect the schedule to cost estimates.
 * planned expenditure is never treated as actual expenditure or a certified payment.
 */
export function calculateCashFlow(
  boq: readonly BoqItem[],
  costing: CostingState,
  planning: PlanningState,
  resources?: ResourceAggregation,
  schedule?: ScheduleResult,
): CashFlowResult {
  const warnings: PlanningWarning[] = [];
  const costSummary = calculateCostSummary(boq, costing);
  const aggregation = resources ?? aggregateResources(boq, costing, planning);
  const sched = schedule ?? calculateSchedule(planning);
  const settings: CashFlowSettings = planning.cashFlow;
  let allocationMethod: AllocationMethod = settings.allocationMethod;
  if (!ALLOCATION_METHODS.includes(allocationMethod)) {
    warnings.push({ kind: 'invalid-allocation-method', message: 'Allocation method was invalid; direct cost allocation was used.' });
    allocationMethod = 'direct-cost';
  }
  let retentionPct = settings.paymentRetentionPct;
  if (typeof retentionPct !== 'number' || !Number.isFinite(retentionPct) || retentionPct < 0 || retentionPct > 100) {
    warnings.push({ kind: 'invalid-retention', message: 'Payment retention was invalid; 0% was used.' });
    retentionPct = 0;
  }
  if (!costSummary.complete) {
    warnings.push({ kind: 'incomplete-cost-estimate', message: 'The cost estimate is incomplete: missing, invalid or stale items reduce or qualify the planned budget.' });
  }

  const boqIds = new Set(boq.map((i) => i.id));
  const owner = new Map<string, string>();
  const activityItems = new Map<string, string[]>();
  for (const activity of planning.activities) {
    const list: string[] = [];
    for (const itemId of activity.boqItemIds) {
      if (!boqIds.has(itemId)) {
        warnings.push({ kind: 'unknown-boq-item', activityId: activity.id, itemId, message: `Activity "${activity.code}" links to BOQ item "${itemId}" which is not in the current BOQ.` });
        continue;
      }
      if (owner.has(itemId)) {
        const firstCode = planning.activities.find((a) => a.id === owner.get(itemId))?.code ?? owner.get(itemId);
        warnings.push({ kind: 'duplicate-boq-link', activityId: activity.id, itemId, message: `BOQ item "${itemId}" is linked to more than one activity; only activity "${firstCode}" counts it.` });
        continue;
      }
      owner.set(itemId, activity.id);
      list.push(itemId);
    }
    activityItems.set(activity.id, list);
  }

  const rowsById = new Map<string, CostRow>();
  for (const row of costSummary.rows) if (!rowsById.has(row.itemId)) rowsById.set(row.itemId, row);
  const directCostByActivity = new Map<string, number>();
  for (const activity of planning.activities) {
    let sum = 0;
    for (const itemId of activityItems.get(activity.id) ?? []) {
      const row = rowsById.get(itemId);
      if (row && row.total !== null && Number.isFinite(row.total)) sum += row.total;
    }
    directCostByActivity.set(activity.id, sum);
  }

  const schedById = new Map(sched.activities.map((a) => [a.activityId, a]));
  const totalWorkingDays = planning.activities.reduce((sum, a) => {
    const s = schedById.get(a.id);
    return sum + (s && s.startDate !== null && s.workingDays && s.workingDays > 0 ? s.workingDays : 0);
  }, 0);

  const activityAllocations: ActivityCostAllocation[] = [];
  const monthlyPlanned = new Map<string, number>();
  const activityMonthly = new Map<string, Map<string, number>>();
  let totalAllocated = 0;
  let unscheduledAllocation = 0;
  const calendar = planning.schedule.calendar;

  for (const activity of planning.activities) {
    const s = schedById.get(activity.id);
    const directCost = directCostByActivity.get(activity.id) ?? 0;
    let allocatedCost = 0;
    if (allocationMethod === 'direct-cost') {
      allocatedCost = directCost;
    } else if (allocationMethod === 'grand-total-proportional') {
      if (costSummary.directSubtotal !== 0) allocatedCost = (costSummary.grandTotal * directCost) / costSummary.directSubtotal;
    } else {
      if (totalWorkingDays > 0 && s?.startDate !== null && s?.workingDays && s.workingDays > 0) {
        allocatedCost = (costSummary.grandTotal * s.workingDays) / totalWorkingDays;
      }
    }
    if (!Number.isFinite(allocatedCost)) allocatedCost = 0;
    totalAllocated += allocatedCost;
    const monthlyMap = new Map<string, number>();
    const scheduled = !!(s && s.startDate && s.finishDate);
    if (scheduled && allocatedCost !== 0) {
      let dates = workingDatesBetween(s!.startDate!, s!.finishDate!, calendar);
      if (!dates.length && isWorkingDay(s!.startDate!, calendar)) dates = [s!.startDate!];
      if (dates.length) {
        const perDate = allocatedCost / dates.length;
        for (const date of dates) {
          const month = date.slice(0, 7);
          monthlyPlanned.set(month, (monthlyPlanned.get(month) ?? 0) + perDate);
          monthlyMap.set(month, (monthlyMap.get(month) ?? 0) + perDate);
        }
      } else {
        unscheduledAllocation += allocatedCost;
        warnings.push({ kind: 'unscheduled-allocation', activityId: activity.id, message: `Activity "${activity.code}" has an allocated cost but no working dates; its allocation is not in the monthly forecast.` });
      }
    } else if (!scheduled && allocatedCost !== 0) {
      unscheduledAllocation += allocatedCost;
      warnings.push({ kind: 'unscheduled-allocation', activityId: activity.id, message: `Activity "${activity.code}" has an allocated cost but no schedule dates; its allocation is not in the monthly forecast.` });
    }
    activityMonthly.set(activity.id, monthlyMap);
    activityAllocations.push({
      activityId: activity.id,
      code: activity.code,
      name: activity.name,
      phase: activity.phase,
      directCost,
      allocatedCost,
      scheduled,
      startDate: scheduled ? s!.startDate : null,
      finishDate: scheduled ? s!.finishDate : null,
      workingDays: scheduled ? s!.workingDays : null,
      critical: !!s?.critical,
      responsibleTeam: activity.responsibleTeam,
      progressStatus: activity.progressStatus,
      progressPct: activity.progressPct,
      monthly: Array.from(monthlyMap, ([month, amount]) => ({ month, amount })).sort((a, b) => a.month.localeCompare(b.month)),
    });
  }

  if (allocationMethod === 'duration-equal' && totalWorkingDays === 0) {
    warnings.push({ kind: 'no-scheduled-duration', message: 'Duration-equal allocation needs at least one scheduled activity with working days.' });
  }
  if (allocationMethod === 'grand-total-proportional' && costSummary.directSubtotal === 0) {
    warnings.push({ kind: 'no-direct-cost', message: 'Grand-total proportional allocation needs rated BOQ items linked to activities.' });
  }
  const unallocatedBudget = costSummary.grandTotal - totalAllocated;
  if (unallocatedBudget < -1e-9) {
    warnings.push({ kind: 'over-allocated-budget', message: 'Allocated activity budget exceeds the project grand total.' });
  }

  const actualByMonth = new Map<string, number>();
  let actualExpenditureTotal = 0;
  for (const rec of planning.actualExpenditures) {
    if (!isIsoDate(rec.date) || typeof rec.amount !== 'number' || !Number.isFinite(rec.amount)) {
      warnings.push({ kind: 'invalid-actual-expenditure', message: 'Skipped an invalid actual expenditure record.' });
      continue;
    }
    const month = rec.date.slice(0, 7);
    actualByMonth.set(month, (actualByMonth.get(month) ?? 0) + rec.amount);
    actualExpenditureTotal += rec.amount;
  }
  const certifiedByMonth = new Map<string, number>();
  let certifiedPaymentsTotal = 0;
  for (const cert of planning.paymentCertificates) {
    if (!isIsoDate(cert.date) || typeof cert.certifiedAmount !== 'number' || !Number.isFinite(cert.certifiedAmount)) {
      warnings.push({ kind: 'invalid-payment-certificate', message: 'Skipped an invalid payment certificate record.' });
      continue;
    }
    const month = cert.date.slice(0, 7);
    certifiedByMonth.set(month, (certifiedByMonth.get(month) ?? 0) + cert.certifiedAmount);
    certifiedPaymentsTotal += cert.certifiedAmount;
  }

  const months = new Set<string>();
  for (const month of monthlyPlanned.keys()) months.add(month);
  for (const month of actualByMonth.keys()) months.add(month);
  for (const month of certifiedByMonth.keys()) months.add(month);
  const monthly: MonthlyCashFlow[] = [];
  let cumulativePlanned = 0;
  let cumulativeCertificates = 0;
  let cumulativeActual = 0;
  let cumulativeCertified = 0;
  let plannedExpenditureTotal = 0;
  let plannedCertificatesTotal = 0;
  for (const month of Array.from(months).sort()) {
    const planned = monthlyPlanned.get(month) ?? 0;
    const certificate = planned * (1 - retentionPct / 100);
    const actual = actualByMonth.get(month) ?? 0;
    const certified = certifiedByMonth.get(month) ?? 0;
    plannedExpenditureTotal += planned;
    plannedCertificatesTotal += certificate;
    cumulativePlanned += planned;
    cumulativeCertificates += certificate;
    cumulativeActual += actual;
    cumulativeCertified += certified;
    monthly.push({
      month,
      plannedExpenditure: planned,
      cumulativePlannedExpenditure: cumulativePlanned,
      plannedCertificate: certificate,
      cumulativePlannedCertificates: cumulativeCertificates,
      retentionHeld: cumulativePlanned - cumulativeCertificates,
      actualExpenditure: actual,
      cumulativeActualExpenditure: cumulativeActual,
      certifiedPayments: certified,
      cumulativeCertifiedPayments: cumulativeCertified,
    });
  }
  const remainingBudget = costSummary.grandTotal - actualExpenditureTotal;
  if (remainingBudget < -1e-9) warnings.push({ kind: 'over-budget', message: 'Actual expenditure exceeds the project grand total.' });

  // Resource procurement forecast: spread resource contributions over linked activity working dates.
  const forecastMap = new Map<string, { resourceId: string; name: string; category: ResourceCategory; unit: string; monthly: Map<string, number> }>();
  const unlinkedItems = new Set<string>();
  const unscheduledForecastItems = new Set<string>();
  for (const res of aggregation.resources) {
    for (const c of res.contributions) {
      if (c.quantity === null || !Number.isFinite(c.quantity)) continue;
      const activityId = owner.get(c.itemId);
      if (!activityId) {
        unlinkedItems.add(c.itemId);
        continue;
      }
      const s = schedById.get(activityId);
      if (!s || !s.startDate || !s.finishDate) {
        unscheduledForecastItems.add(c.itemId);
        continue;
      }
      let dates = workingDatesBetween(s.startDate, s.finishDate, calendar);
      if (!dates.length && isWorkingDay(s.startDate, calendar)) dates = [s.startDate];
      if (!dates.length) {
        unscheduledForecastItems.add(c.itemId);
        continue;
      }
      let bucket = forecastMap.get(c.resourceId);
      if (!bucket) {
        bucket = { resourceId: c.resourceId, name: res.name, category: res.category, unit: res.unit, monthly: new Map() };
        forecastMap.set(c.resourceId, bucket);
      }
      const perDate = c.quantity / dates.length;
      for (const date of dates) {
        const month = date.slice(0, 7);
        bucket.monthly.set(month, (bucket.monthly.get(month) ?? 0) + perDate);
      }
    }
  }
  if (unlinkedItems.size > 0) {
    warnings.push({ kind: 'unlinked-procurement-items', message: `Resource procurement forecast excludes ${unlinkedItems.size} BOQ item(s) that are not linked to an activity.` });
  }
  if (unscheduledForecastItems.size > 0) {
    warnings.push({ kind: 'unscheduled-procurement-items', message: `Resource procurement forecast excludes ${unscheduledForecastItems.size} BOQ item(s) linked to unscheduled activities.` });
  }
  if (planning.adjustments.length > 0) {
    warnings.push({ kind: 'adjustments-not-forecast', message: 'Manual resource adjustments are included in resource totals but not in the activity-based procurement forecast.' });
  }
  const procurementForecast: ResourceProcurementForecast[] = Array.from(forecastMap.values())
    .map((b) => {
      const monthlyRows = Array.from(b.monthly, ([month, quantity]) => ({ month, quantity })).sort((x, y) => x.month.localeCompare(y.month));
      return {
        resourceId: b.resourceId,
        name: b.name,
        category: b.category,
        categoryLabel: RESOURCE_CATEGORY_LABELS[b.category],
        unit: b.unit,
        monthly: monthlyRows,
        totalQuantity: monthlyRows.reduce((sum, r) => sum + r.quantity, 0),
      };
    })
    .sort((a, b) => RESOURCE_CATEGORIES.indexOf(a.category) - RESOURCE_CATEGORIES.indexOf(b.category) || a.name.localeCompare(b.name));

  return {
    currency: costSummary.currency,
    roundingDecimals: costSummary.roundingDecimals,
    allocationMethod,
    paymentRetentionPct: retentionPct,
    projectStartDate: planning.schedule.projectStartDate,
    projectFinishDate: sched.projectFinishDate,
    grandTotal: costSummary.grandTotal,
    directCostSubtotal: costSummary.directSubtotal,
    totalAllocated,
    unallocatedBudget,
    unscheduledAllocation,
    plannedExpenditureTotal,
    plannedCertificatesTotal,
    retentionTotal: plannedExpenditureTotal - plannedCertificatesTotal,
    actualExpenditureTotal,
    certifiedPaymentsTotal,
    remainingBudget,
    budgetUtilizationPct: costSummary.grandTotal > 0 ? (actualExpenditureTotal / costSummary.grandTotal) * 100 : 0,
    plannedUtilizationPct: costSummary.grandTotal > 0 ? (plannedExpenditureTotal / costSummary.grandTotal) * 100 : 0,
    monthly,
    activityAllocations,
    procurementForecast,
    warnings,
  };
}
