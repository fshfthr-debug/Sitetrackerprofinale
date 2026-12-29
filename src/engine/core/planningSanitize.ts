/**
 * Native sanitisation for Phase 11 planning data.
 */
import { newId } from './ids';
import { RATE_COMPONENT_KINDS } from './costing';
import {
  ALLOCATION_METHODS,
  PROGRESS_METHODS,
  PROGRESS_STATUSES,
  RESOURCE_CATEGORIES,
  createDefaultScheduleSettings,
  createEmptyPlanning,
  isIsoDate,
  normalizeName,
  normalizeUnit,
  type ActivityDependency,
  type ActualExpenseRecord,
  type AllocationMethod,
  type PaymentCertificate,
  type PlanningState,
  type ProductivityAssumption,
  type ProgressStatus,
  type ResourceAdjustment,
  type ResourceAvailability,
  type ResourceCategory,
  type ResourceDefinition,
  type WbsActivity,
} from './planning';

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

export function sanitizePlanning(raw: unknown, warnings: string[]): PlanningState {
  const defaults = createEmptyPlanning();
  if (raw === undefined || raw === null) return defaults;
  if (typeof raw !== 'object') {
    warnings.push('Planning data was invalid and was ignored.');
    return defaults;
  }
  const r = raw as Record<string, unknown>;

  const resourceDefinitions: ResourceDefinition[] = [];
  const defIds = new Set<string>();
  const defKeys = new Set<string>();
  if (Array.isArray(r.resourceDefinitions)) {
    for (const entry of r.resourceDefinitions) {
      if (!entry || typeof entry !== 'object') { warnings.push('Skipped an invalid resource definition.'); continue; }
      const d = entry as Record<string, unknown>;
      if (typeof d.id !== 'string' || !d.id || typeof d.name !== 'string' || !d.name.trim() || !RATE_COMPONENT_KINDS.includes(d.kind as never) || !RESOURCE_CATEGORIES.includes(d.category as ResourceCategory) || typeof d.unit !== 'string' || !d.unit.trim()) {
        warnings.push('Skipped an invalid resource definition.');
        continue;
      }
      const key = `${String(d.kind)}|${normalizeName(d.name)}`;
      if (defIds.has(d.id)) { warnings.push('Skipped duplicate resource definition id.'); continue; }
      if (defKeys.has(key)) { warnings.push(`Skipped duplicate resource definition for "${d.name}".`); continue; }
      defIds.add(d.id);
      defKeys.add(key);
      resourceDefinitions.push({ id: d.id, kind: d.kind as ResourceDefinition['kind'], name: d.name.trim(), category: d.category as ResourceCategory, unit: normalizeUnit(d.unit), notes: str(d.notes) });
    }
  } else if (r.resourceDefinitions !== undefined) warnings.push('Resource definitions were invalid and were ignored.');

  const adjustments: ResourceAdjustment[] = [];
  const adjIds = new Set<string>();
  if (Array.isArray(r.adjustments)) {
    for (const entry of r.adjustments) {
      if (!entry || typeof entry !== 'object') { warnings.push('Skipped an invalid resource adjustment.'); continue; }
      const a = entry as Record<string, unknown>;
      if (typeof a.resourceId !== 'string' || !a.resourceId || typeof a.quantity !== 'number' || !Number.isFinite(a.quantity) || a.quantity === 0 || typeof a.reason !== 'string' || !a.reason.trim()) {
        warnings.push('Skipped an invalid resource adjustment.'); continue;
      }
      const id = typeof a.id === 'string' && a.id ? a.id : newId('adj');
      if (adjIds.has(id)) { warnings.push('Skipped duplicate resource adjustment id.'); continue; }
      adjIds.add(id);
      adjustments.push({ id, resourceId: a.resourceId, quantity: a.quantity, reason: a.reason.trim(), createdAt: str(a.createdAt) });
    }
  } else if (r.adjustments !== undefined) warnings.push('Resource adjustments were invalid and were ignored.');

  const resourceAvailability: ResourceAvailability[] = [];
  const availIds = new Set<string>();
  if (Array.isArray(r.resourceAvailability)) {
    for (const entry of r.resourceAvailability) {
      if (!entry || typeof entry !== 'object') { warnings.push('Skipped an invalid resource availability record.'); continue; }
      const a = entry as Record<string, unknown>;
      if (typeof a.resourceId !== 'string' || !a.resourceId || typeof a.availableQuantity !== 'number' || !Number.isFinite(a.availableQuantity) || a.availableQuantity < 0) {
        warnings.push('Skipped an invalid resource availability record.'); continue;
      }
      if (availIds.has(a.resourceId)) { warnings.push('Skipped duplicate resource availability record.'); continue; }
      availIds.add(a.resourceId);
      resourceAvailability.push({ resourceId: a.resourceId, availableQuantity: a.availableQuantity, note: str(a.note), updatedAt: str(a.updatedAt) });
    }
  } else if (r.resourceAvailability !== undefined) warnings.push('Resource availability records were invalid and were ignored.');

  const productivity: ProductivityAssumption[] = [];
  const prodIds = new Set<string>();
  if (Array.isArray(r.productivity)) {
    for (const entry of r.productivity) {
      if (!entry || typeof entry !== 'object') { warnings.push('Skipped an invalid productivity assumption.'); continue; }
      const p = entry as Record<string, unknown>;
      if (typeof p.id !== 'string' || !p.id || typeof p.name !== 'string' || !p.name.trim() || typeof p.applicableActivity !== 'string' || !p.applicableActivity.trim() || typeof p.value !== 'number' || !Number.isFinite(p.value) || p.value <= 0 || typeof p.unit !== 'string' || !p.unit.trim() || typeof p.source !== 'string' || !p.source.trim() || typeof p.assumptions !== 'string' || !p.assumptions.trim()) {
        warnings.push('Skipped an invalid productivity assumption.');
        continue;
      }
      if (prodIds.has(p.id)) { warnings.push('Skipped duplicate productivity assumption id.'); continue; }
      prodIds.add(p.id);
      productivity.push({ id: p.id, name: p.name.trim(), applicableActivity: p.applicableActivity.trim(), value: p.value, unit: p.unit.trim(), source: p.source.trim(), assumptions: p.assumptions.trim() });
    }
  } else if (r.productivity !== undefined) warnings.push('Productivity assumptions were invalid and were ignored.');

  const activities: WbsActivity[] = [];
  const activityIds = new Set<string>();
  if (Array.isArray(r.activities)) {
    for (const entry of r.activities) {
      if (!entry || typeof entry !== 'object') { warnings.push('Skipped an invalid WBS activity.'); continue; }
      const a = entry as Record<string, unknown>;
      if (typeof a.id !== 'string' || !a.id || typeof a.name !== 'string' || !a.name.trim() || typeof a.quantity !== 'number' || !Number.isFinite(a.quantity) || a.quantity < 0) {
        warnings.push('Skipped an invalid WBS activity.'); continue;
      }
      if (activityIds.has(a.id)) { warnings.push('Skipped duplicate WBS activity id.'); continue; }
      let crews = a.crews;
      if (typeof crews !== 'number' || !Number.isFinite(crews) || crews <= 0) { crews = 1; warnings.push(`Activity "${a.name}" had invalid crews; used 1.`); }
      const progressStatus = PROGRESS_STATUSES.includes(a.progressStatus as ProgressStatus) ? (a.progressStatus as ProgressStatus) : 'not-started';
      if (progressStatus !== a.progressStatus) warnings.push(`Activity "${a.name}" had invalid progress status; used not-started.`);
      let progressPct = a.progressPct;
      if (typeof progressPct !== 'number' || !Number.isFinite(progressPct) || progressPct < 0 || progressPct > 100) { progressPct = 0; warnings.push(`Activity "${a.name}" had invalid progress; used 0.`); }
      const boqItemIds = Array.isArray(a.boqItemIds) ? [...new Set(a.boqItemIds.filter((x): x is string => typeof x === 'string'))] : [];
      activityIds.add(a.id);
      activities.push({
        id: a.id,
        code: typeof a.code === 'string' && a.code.trim() ? a.code.trim() : a.id,
        name: a.name.trim(),
        phase: str(a.phase).trim() || 'Unassigned',
        activityType: str(a.activityType).trim(),
        description: str(a.description),
        boqItemIds,
        quantity: a.quantity,
        unit: str(a.unit).trim(),
        productivityId: typeof a.productivityId === 'string' && a.productivityId ? a.productivityId : null,
        crews: crews as number,
        responsibleTeam: str(a.responsibleTeam),
        progressStatus,
        progressPct: progressPct as number,
        ...(PROGRESS_METHODS.includes(a.progressMethod as never) ? { progressMethod: a.progressMethod as WbsActivity['progressMethod'] } : {}),
        notes: str(a.notes),
      });
      if (a.progressMethod !== undefined && !PROGRESS_METHODS.includes(a.progressMethod as never)) warnings.push(`Activity "${a.name}" had an invalid progress method; manual progress was used.`);
    }
  } else if (r.activities !== undefined) warnings.push('WBS activities were invalid and were ignored.');

  const dependencies: ActivityDependency[] = [];
  const depIds = new Set<string>();
  const depEdges = new Set<string>();
  if (Array.isArray(r.dependencies)) {
    for (const entry of r.dependencies) {
      if (!entry || typeof entry !== 'object') { warnings.push('Skipped an invalid activity dependency.'); continue; }
      const d = entry as Record<string, unknown>;
      if (typeof d.id !== 'string' || !d.id || typeof d.predecessorId !== 'string' || !d.predecessorId || typeof d.successorId !== 'string' || !d.successorId || d.predecessorId === d.successorId) {
        warnings.push('Skipped an invalid activity dependency.'); continue;
      }
      if (depIds.has(d.id)) { warnings.push('Skipped duplicate dependency id.'); continue; }
      const edge = `${d.predecessorId}->${d.successorId}`;
      if (depEdges.has(edge)) { warnings.push('Skipped duplicate dependency.'); continue; }
      depIds.add(d.id);
      depEdges.add(edge);
      dependencies.push({ id: d.id, predecessorId: d.predecessorId, successorId: d.successorId, type: 'FS' });
    }
  } else if (r.dependencies !== undefined) warnings.push('Activity dependencies were invalid and were ignored.');

  const scheduleDefaults = createDefaultScheduleSettings();
  const rs = r.schedule && typeof r.schedule === 'object' ? (r.schedule as Record<string, unknown>) : {};
  let projectStartDate = scheduleDefaults.projectStartDate;
  if (isIsoDate(rs.projectStartDate)) projectStartDate = rs.projectStartDate;
  else if (r.schedule !== undefined) warnings.push('Project start date was invalid; used today.');
  const rawCal = rs.calendar && typeof rs.calendar === 'object' ? (rs.calendar as Record<string, unknown>) : {};
  let workDays = [1, 2, 3, 4, 5];
  if (Array.isArray(rawCal.workDays)) {
    const valid = [...new Set(rawCal.workDays.filter((d): d is number => typeof d === 'number' && Number.isInteger(d) && d >= 1 && d <= 7))].sort((a, b) => a - b);
    if (valid.length) workDays = valid;
    else if (r.schedule !== undefined) warnings.push('Working days were invalid; used Monday to Friday.');
  } else if (r.schedule !== undefined) warnings.push('Working days were missing; used Monday to Friday.');
  let holidays: string[] = [];
  if (Array.isArray(rawCal.holidays)) {
    const valid = rawCal.holidays.filter(isIsoDate);
    if (valid.length !== rawCal.holidays.length) warnings.push('Skipped invalid holiday dates.');
    holidays = [...new Set(valid)].sort();
  } else if (r.schedule !== undefined) warnings.push('Holidays were invalid and were ignored.');

  const rc = r.cashFlow && typeof r.cashFlow === 'object' ? (r.cashFlow as Record<string, unknown>) : {};
  let allocationMethod: AllocationMethod = 'direct-cost';
  if (ALLOCATION_METHODS.includes(rc.allocationMethod as AllocationMethod)) allocationMethod = rc.allocationMethod as AllocationMethod;
  else if (rc.allocationMethod !== undefined) warnings.push('Allocation method was invalid; used direct cost.');
  let paymentRetentionPct = 0;
  if (typeof rc.paymentRetentionPct === 'number' && Number.isFinite(rc.paymentRetentionPct) && rc.paymentRetentionPct >= 0 && rc.paymentRetentionPct <= 100) paymentRetentionPct = rc.paymentRetentionPct;
  else if (rc.paymentRetentionPct !== undefined) warnings.push('Payment retention was invalid; used 0%.');

  const actualExpenditures: ActualExpenseRecord[] = [];
  const actualIds = new Set<string>();
  if (Array.isArray(r.actualExpenditures)) {
    for (const entry of r.actualExpenditures) {
      if (!entry || typeof entry !== 'object') { warnings.push('Skipped an invalid actual expenditure record.'); continue; }
      const e = entry as Record<string, unknown>;
      if (typeof e.id !== 'string' || !e.id || !isIsoDate(e.date) || typeof e.amount !== 'number' || !Number.isFinite(e.amount) || e.amount < 0 || typeof e.description !== 'string' || !e.description.trim()) {
        warnings.push('Skipped an invalid actual expenditure record.'); continue;
      }
      if (actualIds.has(e.id)) { warnings.push('Skipped duplicate actual expenditure id.'); continue; }
      actualIds.add(e.id);
      actualExpenditures.push({ id: e.id, date: e.date, activityId: typeof e.activityId === 'string' && e.activityId ? e.activityId : null, amount: e.amount, description: e.description.trim() });
    }
  } else if (r.actualExpenditures !== undefined) warnings.push('Actual expenditure records were invalid and were ignored.');

  const paymentCertificates: PaymentCertificate[] = [];
  const certIds = new Set<string>();
  if (Array.isArray(r.paymentCertificates)) {
    for (const entry of r.paymentCertificates) {
      if (!entry || typeof entry !== 'object') { warnings.push('Skipped an invalid payment certificate.'); continue; }
      const c = entry as Record<string, unknown>;
      if (typeof c.id !== 'string' || !c.id || !isIsoDate(c.date) || typeof c.certificateNo !== 'string' || !c.certificateNo.trim() || typeof c.certifiedAmount !== 'number' || !Number.isFinite(c.certifiedAmount) || c.certifiedAmount < 0) {
        warnings.push('Skipped an invalid payment certificate.'); continue;
      }
      if (certIds.has(c.id)) { warnings.push('Skipped duplicate payment certificate id.'); continue; }
      certIds.add(c.id);
      paymentCertificates.push({ id: c.id, date: c.date, certificateNo: c.certificateNo.trim(), certifiedAmount: c.certifiedAmount, notes: str(c.notes) });
    }
  } else if (r.paymentCertificates !== undefined) warnings.push('Payment certificates were invalid and were ignored.');

  return {
    resourceDefinitions,
    adjustments,
    resourceAvailability,
    productivity,
    activities,
    dependencies,
    schedule: { projectStartDate, calendar: { workDays, holidays } },
    cashFlow: { allocationMethod, paymentRetentionPct },
    actualExpenditures,
    paymentCertificates,
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : null,
  };
}
