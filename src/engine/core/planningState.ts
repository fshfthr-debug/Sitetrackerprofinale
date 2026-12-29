/**
 * Validation and immutable state operations for Phase 11 planning data.
 */
import { newId, nowIso } from './ids';
import { RATE_COMPONENT_KINDS } from './costing';
import {
  ALLOCATION_METHODS,
  PROGRESS_METHODS,
  PROGRESS_STATUSES,
  RESOURCE_CATEGORIES,
  isIsoDate,
  normalizeName,
  normalizeUnit,
  type ActivityDependency,
  type ActualExpenseRecord,
  type AllocationMethod,
  type CashFlowSettings,
  type PaymentCertificate,
  type PlanningActionResult,
  type PlanningState,
  type ProductivityAssumption,
  type ResourceAdjustment,
  type ResourceCategory,
  type ResourceDefinition,
  type ScheduleSettings,
  type WbsActivity,
  type WorkingCalendar,
} from './planning';

function fail(state: PlanningState, error: string): PlanningActionResult {
  return { ok: false, error, state };
}

export function validateResourceDefinition(def: ResourceDefinition): string[] {
  const errors: string[] = [];
  if (!def || typeof def !== 'object') return ['Resource definition is missing.'];
  if (!RATE_COMPONENT_KINDS.includes(def.kind)) errors.push('Component kind is invalid.');
  if (typeof def.name !== 'string' || !def.name.trim()) errors.push('Resource name is required.');
  if (!RESOURCE_CATEGORIES.includes(def.category)) errors.push('Resource category is invalid.');
  if (typeof def.unit !== 'string' || !def.unit.trim()) errors.push('Resource unit is required.');
  return errors;
}

export function duplicateResourceDefinitionError(defs: readonly ResourceDefinition[], def: ResourceDefinition): string | null {
  const key = `${def.kind}|${normalizeName(def.name)}`;
  const dup = defs.find((d) => d.id !== def.id && `${d.kind}|${normalizeName(d.name)}` === key);
  return dup ? `A resource definition for ${def.kind} "${def.name.trim()}" already exists.` : null;
}

export function saveResourceDefinition(state: PlanningState, def: ResourceDefinition, now = nowIso()): PlanningActionResult {
  const errors = validateResourceDefinition(def);
  if (errors.length) return fail(state, errors.join(' '));
  const dup = duplicateResourceDefinitionError(state.resourceDefinitions, def);
  if (dup) return fail(state, dup);
  const clean: ResourceDefinition = {
    id: def.id || newId('resdef'),
    kind: def.kind,
    name: def.name.trim(),
    category: def.category,
    unit: normalizeUnit(def.unit),
    notes: typeof def.notes === 'string' ? def.notes.trim() : '',
  };
  const exists = state.resourceDefinitions.some((d) => d.id === clean.id);
  const resourceDefinitions = exists
    ? state.resourceDefinitions.map((d) => (d.id === clean.id ? clean : { ...d }))
    : [...state.resourceDefinitions.map((d) => ({ ...d })), clean];
  return { ok: true, state: { ...state, resourceDefinitions, updatedAt: now } };
}

export function deleteResourceDefinition(state: PlanningState, id: string, now = nowIso()): PlanningState {
  return { ...state, resourceDefinitions: state.resourceDefinitions.filter((d) => d.id !== id).map((d) => ({ ...d })), updatedAt: now };
}

export function validateResourceAdjustment(adj: ResourceAdjustment): string[] {
  const errors: string[] = [];
  if (!adj || typeof adj !== 'object') return ['Adjustment is missing.'];
  if (typeof adj.resourceId !== 'string' || !adj.resourceId.trim()) errors.push('Resource is required.');
  if (typeof adj.quantity !== 'number' || !Number.isFinite(adj.quantity) || adj.quantity === 0) errors.push('Adjustment quantity must be a non-zero finite number.');
  if (typeof adj.reason !== 'string' || !adj.reason.trim()) errors.push('Adjustment reason is required.');
  return errors;
}

export function saveResourceAdjustment(state: PlanningState, adj: ResourceAdjustment, now = nowIso()): PlanningActionResult {
  const errors = validateResourceAdjustment(adj);
  if (errors.length) return fail(state, errors.join(' '));
  const clean: ResourceAdjustment = {
    id: adj.id || newId('adj'),
    resourceId: adj.resourceId,
    quantity: adj.quantity,
    reason: adj.reason.trim(),
    createdAt: adj.createdAt || now,
  };
  const exists = state.adjustments.some((a) => a.id === clean.id);
  const adjustments = exists
    ? state.adjustments.map((a) => (a.id === clean.id ? clean : { ...a }))
    : [...state.adjustments.map((a) => ({ ...a })), clean];
  return { ok: true, state: { ...state, adjustments, updatedAt: now } };
}

export function deleteResourceAdjustment(state: PlanningState, id: string, now = nowIso()): PlanningState {
  return { ...state, adjustments: state.adjustments.filter((a) => a.id !== id).map((a) => ({ ...a })), updatedAt: now };
}

/** Set or clear the user-entered available quantity for one resource. */
export function setResourceAvailability(
  state: PlanningState,
  resourceId: string,
  availableQuantity: number | null,
  note = '',
  now = nowIso(),
): PlanningActionResult {
  if (!resourceId.trim()) return fail(state, 'Resource is required.');
  const rest = state.resourceAvailability.filter((a) => a.resourceId !== resourceId).map((a) => ({ ...a }));
  if (availableQuantity === null) {
    return { ok: true, state: { ...state, resourceAvailability: rest, updatedAt: now } };
  }
  if (typeof availableQuantity !== 'number' || !Number.isFinite(availableQuantity) || availableQuantity < 0) {
    return fail(state, 'Available quantity must be a non-negative finite number.');
  }
  const record = { resourceId, availableQuantity, note: note.trim(), updatedAt: now };
  return { ok: true, state: { ...state, resourceAvailability: [...rest, record], updatedAt: now } };
}

export function validateProductivity(p: ProductivityAssumption): string[] {
  const errors: string[] = [];
  if (!p || typeof p !== 'object') return ['Productivity assumption is missing.'];
  if (typeof p.name !== 'string' || !p.name.trim()) errors.push('Productivity name is required.');
  if (typeof p.applicableActivity !== 'string' || !p.applicableActivity.trim()) errors.push('Applicable construction activity is required.');
  if (typeof p.value !== 'number' || !Number.isFinite(p.value) || p.value <= 0) errors.push('Daily production value must be a positive finite number.');
  if (typeof p.unit !== 'string' || !p.unit.trim()) errors.push('Production unit is required.');
  if (typeof p.source !== 'string' || !p.source.trim()) errors.push('Productivity source or reference is required.');
  if (typeof p.assumptions !== 'string' || !p.assumptions.trim()) errors.push('Productivity assumptions are required.');
  return errors;
}

export function duplicateProductivityError(items: readonly ProductivityAssumption[], p: ProductivityAssumption): string | null {
  const key = `${normalizeName(p.name)}|${normalizeName(p.applicableActivity)}`;
  const dup = items.find((x) => x.id !== p.id && `${normalizeName(x.name)}|${normalizeName(x.applicableActivity)}` === key);
  return dup ? `A productivity assumption "${p.name.trim()}" already exists for ${p.applicableActivity.trim()}.` : null;
}

export function saveProductivity(state: PlanningState, p: ProductivityAssumption, now = nowIso()): PlanningActionResult {
  const errors = validateProductivity(p);
  if (errors.length) return fail(state, errors.join(' '));
  const dup = duplicateProductivityError(state.productivity, p);
  if (dup) return fail(state, dup);
  const clean: ProductivityAssumption = {
    id: p.id || newId('prod'),
    name: p.name.trim(),
    applicableActivity: p.applicableActivity.trim(),
    value: p.value,
    unit: p.unit.trim(),
    source: p.source.trim(),
    assumptions: p.assumptions.trim(),
  };
  const exists = state.productivity.some((x) => x.id === clean.id);
  const productivity = exists
    ? state.productivity.map((x) => (x.id === clean.id ? clean : { ...x }))
    : [...state.productivity.map((x) => ({ ...x })), clean];
  return { ok: true, state: { ...state, productivity, updatedAt: now } };
}

export function deleteProductivity(state: PlanningState, id: string, now = nowIso()): PlanningState {
  return { ...state, productivity: state.productivity.filter((p) => p.id !== id).map((p) => ({ ...p })), updatedAt: now };
}

export function validateActivity(activity: WbsActivity, state?: PlanningState): string[] {
  const errors: string[] = [];
  if (!activity || typeof activity !== 'object') return ['Activity is missing.'];
  if (typeof activity.code !== 'string' || !activity.code.trim()) errors.push('Activity code is required.');
  if (typeof activity.name !== 'string' || !activity.name.trim()) errors.push('Activity name is required.');
  if (typeof activity.phase !== 'string' || !activity.phase.trim()) errors.push('Project phase is required.');
  if (typeof activity.activityType !== 'string' || !activity.activityType.trim()) errors.push('Activity type is required.');
  if (typeof activity.quantity !== 'number' || !Number.isFinite(activity.quantity) || activity.quantity < 0) errors.push('Activity quantity must be a non-negative finite number.');
  if (typeof activity.unit !== 'string' || !activity.unit.trim()) errors.push('Activity unit is required.');
  if (typeof activity.crews !== 'number' || !Number.isFinite(activity.crews) || activity.crews <= 0) errors.push('Crews or equipment units must be a positive finite number.');
  if (!PROGRESS_STATUSES.includes(activity.progressStatus)) errors.push('Progress status is invalid.');
  if (typeof activity.progressPct !== 'number' || !Number.isFinite(activity.progressPct) || activity.progressPct < 0 || activity.progressPct > 100) errors.push('Progress must be a number from 0 to 100.');
  if (!Array.isArray(activity.boqItemIds)) errors.push('BOQ item links are invalid.');
  else if (new Set(activity.boqItemIds).size !== activity.boqItemIds.length) errors.push('Duplicate BOQ item links are not allowed.');
  if (activity.productivityId !== null && (typeof activity.productivityId !== 'string' || !activity.productivityId)) errors.push('Productivity selection is invalid.');
  if (activity.progressMethod !== undefined && !PROGRESS_METHODS.includes(activity.progressMethod)) errors.push('Progress measurement method is invalid.');
  if (state) {
    if (activity.productivityId && !state.productivity.some((p) => p.id === activity.productivityId)) errors.push('Selected productivity assumption does not exist.');
    const dupCode = state.activities.find((a) => a.id !== activity.id && normalizeName(a.code) === normalizeName(activity.code));
    if (dupCode) errors.push(`Activity code "${activity.code.trim()}" already exists.`);
  }
  return errors;
}

export function saveActivity(state: PlanningState, activity: WbsActivity, now = nowIso()): PlanningActionResult {
  const errors = validateActivity(activity, state);
  if (errors.length) return fail(state, errors.join(' '));
  const clean: WbsActivity = {
    id: activity.id || newId('act'),
    code: activity.code.trim(),
    name: activity.name.trim(),
    phase: activity.phase.trim(),
    activityType: activity.activityType.trim(),
    description: typeof activity.description === 'string' ? activity.description.trim() : '',
    boqItemIds: [...new Set(activity.boqItemIds)],
    quantity: activity.quantity,
    unit: activity.unit.trim(),
    productivityId: activity.productivityId ?? null,
    crews: activity.crews,
    responsibleTeam: typeof activity.responsibleTeam === 'string' ? activity.responsibleTeam.trim() : '',
    progressStatus: activity.progressStatus,
    progressPct: activity.progressPct,
    ...(activity.progressMethod ? { progressMethod: activity.progressMethod } : {}),
    notes: typeof activity.notes === 'string' ? activity.notes.trim() : '',
  };
  const exists = state.activities.some((a) => a.id === clean.id);
  const activities = exists
    ? state.activities.map((a) => (a.id === clean.id ? clean : { ...a, boqItemIds: [...a.boqItemIds] }))
    : [...state.activities.map((a) => ({ ...a, boqItemIds: [...a.boqItemIds] })), clean];
  return { ok: true, state: { ...state, activities, updatedAt: now } };
}

export function deleteActivity(state: PlanningState, id: string, now = nowIso()): PlanningState {
  return {
    ...state,
    activities: state.activities.filter((a) => a.id !== id).map((a) => ({ ...a, boqItemIds: [...a.boqItemIds] })),
    dependencies: state.dependencies.filter((d) => d.predecessorId !== id && d.successorId !== id).map((d) => ({ ...d })),
    updatedAt: now,
  };
}

function reaches(deps: readonly ActivityDependency[], from: string, target: string): boolean {
  const adj = new Map<string, string[]>();
  for (const d of deps) {
    if (!adj.has(d.predecessorId)) adj.set(d.predecessorId, []);
    adj.get(d.predecessorId)!.push(d.successorId);
  }
  const stack = [from];
  const seen = new Set<string>();
  while (stack.length) {
    const cur = stack.pop()!;
    if (cur === target) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const next of adj.get(cur) ?? []) stack.push(next);
  }
  return false;
}

export function validateDependency(state: PlanningState, dep: ActivityDependency): string[] {
  const errors: string[] = [];
  if (!dep || typeof dep !== 'object') return ['Dependency is missing.'];
  if (dep.type !== 'FS') errors.push('Only finish-to-start dependencies are supported.');
  if (!state.activities.some((a) => a.id === dep.predecessorId)) errors.push('Predecessor activity does not exist.');
  if (!state.activities.some((a) => a.id === dep.successorId)) errors.push('Successor activity does not exist.');
  if (dep.predecessorId === dep.successorId) errors.push('An activity cannot depend on itself.');
  if (errors.length) return errors;
  const duplicate = state.dependencies.some((d) => d.id !== dep.id && d.predecessorId === dep.predecessorId && d.successorId === dep.successorId);
  if (duplicate) errors.push('This finish-to-start dependency already exists.');
  const others = state.dependencies.filter((d) => d.id !== dep.id);
  if (!duplicate && reaches(others, dep.successorId, dep.predecessorId)) errors.push('Dependency would create a cycle.');
  return errors;
}

export function saveDependency(state: PlanningState, dep: ActivityDependency, now = nowIso()): PlanningActionResult {
  const normalized: ActivityDependency = { id: dep.id || newId('dep'), predecessorId: dep.predecessorId, successorId: dep.successorId, type: 'FS' };
  const errors = validateDependency(state, normalized);
  if (errors.length) return fail(state, errors.join(' '));
  const exists = state.dependencies.some((d) => d.id === normalized.id);
  const dependencies = exists
    ? state.dependencies.map((d) => (d.id === normalized.id ? normalized : { ...d }))
    : [...state.dependencies.map((d) => ({ ...d })), normalized];
  return { ok: true, state: { ...state, dependencies, updatedAt: now } };
}

export function deleteDependency(state: PlanningState, id: string, now = nowIso()): PlanningState {
  return { ...state, dependencies: state.dependencies.filter((d) => d.id !== id).map((d) => ({ ...d })), updatedAt: now };
}

export function updateScheduleSettings(
  state: PlanningState,
  patch: { projectStartDate?: string; calendar?: Partial<WorkingCalendar> },
  now = nowIso(),
): PlanningActionResult {
  const projectStartDate = patch.projectStartDate ?? state.schedule.projectStartDate;
  if (!isIsoDate(projectStartDate)) return fail(state, 'Project start date must be a valid date (YYYY-MM-DD).');
  const workDaysRaw = patch.calendar?.workDays ?? state.schedule.calendar.workDays;
  const workDays = [...new Set(workDaysRaw)].sort((a, b) => a - b);
  if (!Array.isArray(workDaysRaw) || workDays.length === 0 || workDays.some((d) => !Number.isInteger(d) || d < 1 || d > 7)) {
    return fail(state, 'Working week must contain at least one valid day (1-7).');
  }
  const holidaysRaw = patch.calendar?.holidays ?? state.schedule.calendar.holidays;
  if (!Array.isArray(holidaysRaw) || holidaysRaw.some((d) => !isIsoDate(d))) return fail(state, 'Holidays must be valid dates (YYYY-MM-DD).');
  const holidays = [...new Set(holidaysRaw)].sort();
  const schedule: ScheduleSettings = { projectStartDate, calendar: { workDays, holidays } };
  return { ok: true, state: { ...state, schedule, updatedAt: now } };
}

export function updateCashFlowSettings(state: PlanningState, patch: Partial<CashFlowSettings>, now = nowIso()): PlanningActionResult {
  const allocationMethod = (patch.allocationMethod ?? state.cashFlow.allocationMethod) as AllocationMethod;
  if (!ALLOCATION_METHODS.includes(allocationMethod)) return fail(state, 'Allocation method is invalid.');
  const pct = patch.paymentRetentionPct ?? state.cashFlow.paymentRetentionPct;
  if (typeof pct !== 'number' || !Number.isFinite(pct) || pct < 0 || pct > 100) return fail(state, 'Payment retention must be a number from 0 to 100.');
  return { ok: true, state: { ...state, cashFlow: { allocationMethod, paymentRetentionPct: pct }, updatedAt: now } };
}

export function validateActualExpenditure(state: PlanningState, rec: ActualExpenseRecord): string[] {
  const errors: string[] = [];
  if (!rec || typeof rec !== 'object') return ['Actual expenditure record is missing.'];
  if (!isIsoDate(rec.date)) errors.push('Expenditure date must be a valid date (YYYY-MM-DD).');
  if (typeof rec.amount !== 'number' || !Number.isFinite(rec.amount) || rec.amount < 0) errors.push('Actual expenditure must be a non-negative finite number.');
  if (typeof rec.description !== 'string' || !rec.description.trim()) errors.push('Expenditure description is required.');
  if (rec.activityId && !state.activities.some((a) => a.id === rec.activityId)) errors.push('Selected activity does not exist.');
  return errors;
}

export function saveActualExpenditure(state: PlanningState, rec: ActualExpenseRecord, now = nowIso()): PlanningActionResult {
  const errors = validateActualExpenditure(state, rec);
  if (errors.length) return fail(state, errors.join(' '));
  const clean: ActualExpenseRecord = {
    id: rec.id || newId('actual'),
    date: rec.date,
    activityId: rec.activityId ?? null,
    amount: rec.amount,
    description: rec.description.trim(),
  };
  const exists = state.actualExpenditures.some((r) => r.id === clean.id);
  const actualExpenditures = exists
    ? state.actualExpenditures.map((r) => (r.id === clean.id ? clean : { ...r }))
    : [...state.actualExpenditures.map((r) => ({ ...r })), clean];
  return { ok: true, state: { ...state, actualExpenditures, updatedAt: now } };
}

export function deleteActualExpenditure(state: PlanningState, id: string, now = nowIso()): PlanningState {
  return { ...state, actualExpenditures: state.actualExpenditures.filter((r) => r.id !== id).map((r) => ({ ...r })), updatedAt: now };
}

export function validatePaymentCertificate(state: PlanningState, cert: PaymentCertificate): string[] {
  const errors: string[] = [];
  if (!cert || typeof cert !== 'object') return ['Payment certificate is missing.'];
  if (!isIsoDate(cert.date)) errors.push('Certificate date must be a valid date (YYYY-MM-DD).');
  if (typeof cert.certificateNo !== 'string' || !cert.certificateNo.trim()) errors.push('Certificate number is required.');
  if (typeof cert.certifiedAmount !== 'number' || !Number.isFinite(cert.certifiedAmount) || cert.certifiedAmount < 0) errors.push('Certified amount must be a non-negative finite number.');
  if (typeof cert.certificateNo === 'string' && cert.certificateNo.trim()) {
    const key = normalizeName(cert.certificateNo);
    if (state.paymentCertificates.some((c) => c.id !== cert.id && normalizeName(c.certificateNo) === key)) errors.push('Certificate number already exists.');
  }
  return errors;
}

export function savePaymentCertificate(state: PlanningState, cert: PaymentCertificate, now = nowIso()): PlanningActionResult {
  const errors = validatePaymentCertificate(state, cert);
  if (errors.length) return fail(state, errors.join(' '));
  const clean: PaymentCertificate = {
    id: cert.id || newId('cert'),
    date: cert.date,
    certificateNo: cert.certificateNo.trim(),
    certifiedAmount: cert.certifiedAmount,
    notes: typeof cert.notes === 'string' ? cert.notes.trim() : '',
  };
  const exists = state.paymentCertificates.some((c) => c.id === clean.id);
  const paymentCertificates = exists
    ? state.paymentCertificates.map((c) => (c.id === clean.id ? clean : { ...c }))
    : [...state.paymentCertificates.map((c) => ({ ...c })), clean];
  return { ok: true, state: { ...state, paymentCertificates, updatedAt: now } };
}

export function deletePaymentCertificate(state: PlanningState, id: string, now = nowIso()): PlanningState {
  return { ...state, paymentCertificates: state.paymentCertificates.filter((c) => c.id !== id).map((c) => ({ ...c })), updatedAt: now };
}
