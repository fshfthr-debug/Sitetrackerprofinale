/**
 * Native sanitisation for Phase 12 progress records, baselines and forecast settings.
 */
import { isIsoDate, type AllocationMethod } from './planning';
import {
  EAC_METHODS,
  PROGRESS_METHOD_LABELS,
  createEmptyProgress,
  isEacMethod,
  isProgressMethod,
  type BaselineActivity,
  type EacMethod,
  type ProgressBaseline,
  type ProgressRecord,
  type ProgressState,
} from './progress';

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function finiteOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function isoOrNull(v: unknown): string | null {
  return isIsoDate(v) ? v : null;
}

function sanitizeBaselineActivity(entry: unknown, warnings: string[]): BaselineActivity | null {
  if (!entry || typeof entry !== 'object') { warnings.push('Skipped an invalid baseline activity.'); return null; }
  const a = entry as Record<string, unknown>;
  if (typeof a.activityId !== 'string' || !a.activityId || typeof a.plannedQuantity !== 'number' || !Number.isFinite(a.plannedQuantity) || a.plannedQuantity < 0) {
    warnings.push('Skipped an invalid baseline activity.');
    return null;
  }
  const plannedStartDate = a.plannedStartDate === null || a.plannedStartDate === undefined ? null : isoOrNull(a.plannedStartDate);
  const plannedFinishDate = a.plannedFinishDate === null || a.plannedFinishDate === undefined ? null : isoOrNull(a.plannedFinishDate);
  if ((a.plannedStartDate !== null && a.plannedStartDate !== undefined && plannedStartDate === null) || (a.plannedFinishDate !== null && a.plannedFinishDate !== undefined && plannedFinishDate === null)) {
    warnings.push('Skipped an invalid baseline activity date.');
    return null;
  }
  const method = isProgressMethod(a.progressMethod) ? a.progressMethod : 'manual';
  return {
    activityId: a.activityId,
    code: str(a.code) || a.activityId,
    name: str(a.name) || a.activityId,
    phase: str(a.phase),
    unit: str(a.unit),
    plannedQuantity: a.plannedQuantity,
    plannedStartDate,
    plannedFinishDate,
    workingDays: finiteOrNull(a.workingDays),
    durationDays: finiteOrNull(a.durationDays),
    totalFloat: finiteOrNull(a.totalFloat),
    critical: !!a.critical,
    directCost: typeof a.directCost === 'number' && Number.isFinite(a.directCost) ? a.directCost : 0,
    allocatedBudget: typeof a.allocatedBudget === 'number' && Number.isFinite(a.allocatedBudget) ? a.allocatedBudget : 0,
    evBudget: typeof a.evBudget === 'number' && Number.isFinite(a.evBudget) ? a.evBudget : 0,
    responsibleTeam: str(a.responsibleTeam),
    boqItemIds: Array.isArray(a.boqItemIds) ? [...new Set(a.boqItemIds.filter((x): x is string => typeof x === 'string'))] : [],
    progressMethod: method,
  };
}

export function sanitizeProgress(raw: unknown, warnings: string[]): ProgressState {
  const defaults = createEmptyProgress();
  if (raw === undefined || raw === null) return defaults;
  if (typeof raw !== 'object') {
    warnings.push('Progress data was invalid and was ignored.');
    return defaults;
  }
  const r = raw as Record<string, unknown>;

  const records: ProgressRecord[] = [];
  const recordIds = new Set<string>();
  if (Array.isArray(r.records)) {
    for (const entry of r.records) {
      if (!entry || typeof entry !== 'object') { warnings.push('Skipped an invalid progress record.'); continue; }
      const p = entry as Record<string, unknown>;
      if (
        typeof p.id !== 'string' || !p.id ||
        typeof p.activityId !== 'string' || !p.activityId ||
        !isIsoDate(p.reportingDate) ||
        !isProgressMethod(p.method) ||
        typeof p.percentComplete !== 'number' || !Number.isFinite(p.percentComplete) || p.percentComplete < 0 || p.percentComplete > 100
      ) {
        warnings.push('Skipped an invalid progress record.');
        continue;
      }
      const completedQuantity = p.completedQuantity === null || p.completedQuantity === undefined ? null : p.completedQuantity;
      if (completedQuantity !== null && (typeof completedQuantity !== 'number' || !Number.isFinite(completedQuantity) || completedQuantity < 0)) {
        warnings.push('Skipped a progress record with an invalid completed quantity.');
        continue;
      }
      if (p.method === 'quantity' && completedQuantity === null) {
        warnings.push('Skipped a quantity-based progress record without a completed quantity.');
        continue;
      }
      if (p.method === 'milestone' && p.percentComplete !== 0 && p.percentComplete !== 100) {
        warnings.push('Skipped a milestone progress record that is not 0% or 100%.');
        continue;
      }
      const actualStartDate = p.actualStartDate === null || p.actualStartDate === undefined || p.actualStartDate === '' ? null : isoOrNull(p.actualStartDate);
      const actualFinishDate = p.actualFinishDate === null || p.actualFinishDate === undefined || p.actualFinishDate === '' ? null : isoOrNull(p.actualFinishDate);
      if ((p.actualStartDate && actualStartDate === null) || (p.actualFinishDate && actualFinishDate === null)) {
        warnings.push('Skipped a progress record with an invalid actual date.');
        continue;
      }
      if (actualStartDate && actualStartDate > p.reportingDate) { warnings.push('Skipped a progress record with an actual start after its reporting date.'); continue; }
      if (actualFinishDate && actualFinishDate > p.reportingDate) { warnings.push('Skipped a progress record with an actual finish after its reporting date.'); continue; }
      if (recordIds.has(p.id)) { warnings.push('Skipped duplicate progress record id.'); continue; }
      recordIds.add(p.id);
      records.push({
        id: p.id,
        activityId: p.activityId,
        reportingDate: p.reportingDate,
        method: p.method,
        completedQuantity: completedQuantity as number | null,
        percentComplete: p.percentComplete,
        actualStartDate,
        actualFinishDate,
        notes: str(p.notes),
        evidence: str(p.evidence),
        createdAt: str(p.createdAt),
      });
    }
  } else if (r.records !== undefined) warnings.push('Progress records were invalid and were ignored.');

  const baselines: ProgressBaseline[] = [];
  const baselineIds = new Set<string>();
  if (Array.isArray(r.baselines)) {
    for (const entry of r.baselines) {
      if (!entry || typeof entry !== 'object') { warnings.push('Skipped an invalid baseline.'); continue; }
      const b = entry as Record<string, unknown>;
      if (typeof b.id !== 'string' || !b.id || typeof b.revision !== 'number' || !Number.isInteger(b.revision) || b.revision < 1 || typeof b.capturedAt !== 'string') {
        warnings.push('Skipped an invalid baseline.');
        continue;
      }
      if (baselineIds.has(b.id)) { warnings.push('Skipped duplicate baseline id.'); continue; }
      const sched = b.schedule && typeof b.schedule === 'object' ? (b.schedule as Record<string, unknown>) : {};
      const cal = sched.calendar && typeof sched.calendar === 'object' ? (sched.calendar as Record<string, unknown>) : {};
      if (!isIsoDate(sched.projectStartDate)) { warnings.push('Skipped a baseline with an invalid project start date.'); continue; }
      const workDays = Array.isArray(cal.workDays) ? [...new Set(cal.workDays.filter((d): d is number => typeof d === 'number' && Number.isInteger(d) && d >= 1 && d <= 7))].sort((x, y) => x - y) : [];
      const holidays = Array.isArray(cal.holidays) ? [...new Set(cal.holidays.filter(isIsoDate))].sort() : [];
      if (!workDays.length) { warnings.push('Skipped a baseline with an invalid working calendar.'); continue; }
      const cost = b.cost && typeof b.cost === 'object' ? (b.cost as Record<string, unknown>) : {};
      const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
      const directSubtotal = num(cost.directSubtotal);
      const grandTotal = num(cost.grandTotal);
      const totalAllocated = num(cost.totalAllocated);
      const unallocatedBudget = num(cost.unallocatedBudget);
      if (directSubtotal === null || grandTotal === null || totalAllocated === null || unallocatedBudget === null || typeof cost.currency !== 'string' || !cost.currency) {
        warnings.push('Skipped a baseline with invalid cost totals.');
        continue;
      }
      const allocationMethod = ['direct-cost', 'grand-total-proportional', 'duration-equal'].includes(cost.allocationMethod as string)
        ? (cost.allocationMethod as AllocationMethod)
        : 'direct-cost';
      if (!Array.isArray(b.activities)) { warnings.push('Skipped a baseline without activities.'); continue; }
      const activities: BaselineActivity[] = [];
      const seenActivities = new Set<string>();
      for (const a of b.activities) {
        const clean = sanitizeBaselineActivity(a, warnings);
        if (!clean) continue;
        if (seenActivities.has(clean.activityId)) { warnings.push('Skipped duplicate baseline activity.'); continue; }
        seenActivities.add(clean.activityId);
        activities.push(clean);
      }
      baselineIds.add(b.id);
      baselines.push({
        id: b.id,
        revision: b.revision,
        kind: b.kind === 'revised' ? 'revised' : 'original',
        capturedAt: b.capturedAt,
        capturedBy: str(b.capturedBy),
        note: str(b.note),
        reason: str(b.reason),
        schedule: {
          projectStartDate: sched.projectStartDate,
          projectFinishDate: isoOrNull(sched.projectFinishDate),
          projectWorkingDays: typeof sched.projectWorkingDays === 'number' && Number.isFinite(sched.projectWorkingDays) ? sched.projectWorkingDays : 0,
          calendar: { workDays, holidays },
        },
        cost: {
          currency: cost.currency,
          roundingDecimals: typeof cost.roundingDecimals === 'number' && Number.isInteger(cost.roundingDecimals) && cost.roundingDecimals >= 0 && cost.roundingDecimals <= 6 ? cost.roundingDecimals : 2,
          directSubtotal,
          grandTotal,
          allocationMethod,
          paymentRetentionPct: typeof cost.paymentRetentionPct === 'number' && Number.isFinite(cost.paymentRetentionPct) ? cost.paymentRetentionPct : 0,
          totalAllocated,
          unallocatedBudget,
        },
        activities,
        warnings: Array.isArray(b.warnings) ? b.warnings.filter((w): w is string => typeof w === 'string') : [],
      });
    }
    // Re-number revisions in stored order if needed, while keeping the original order.
    baselines.sort((a, b) => a.revision - b.revision);
    baselines.forEach((b, index) => {
      if (b.revision !== index + 1) b.revision = index + 1;
    });
  } else if (r.baselines !== undefined) warnings.push('Baselines were invalid and were ignored.');

  const fs = r.forecastSettings && typeof r.forecastSettings === 'object' ? (r.forecastSettings as Record<string, unknown>) : {};
  let eacMethod: EacMethod = 'cpi';
  if (isEacMethod(fs.eacMethod) && EAC_METHODS.includes(fs.eacMethod)) eacMethod = fs.eacMethod;
  else if (fs.eacMethod !== undefined) warnings.push('EAC forecast method was invalid; CPI method was used.');

  return {
    baselines,
    records,
    forecastSettings: { eacMethod },
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : null,
  };
}

export { PROGRESS_METHOD_LABELS };
