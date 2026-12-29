/**
 * Validation and immutable state operations for Phase 12 progress records and baselines.
 */
import { newId, nowIso } from './ids';
import { isIsoDate, type PlanningState, type ProgressMethod } from './planning';
import {
  EAC_METHODS,
  cloneProgress,
  effectiveProgressMethod,
  isEacMethod,
  isProgressMethod,
  type EacMethod,
  type ProgressBaseline,
  type ProgressForecastSettings,
  type ProgressRecord,
  type ProgressState,
} from './progress';

export interface ProgressActionResult {
  ok: boolean;
  error?: string;
  state: ProgressState;
}

export interface ProgressRecordInput {
  id?: string;
  activityId: string;
  reportingDate: string;
  method?: ProgressMethod;
  completedQuantity?: number | null;
  percentComplete?: number | null;
  actualStartDate?: string | null;
  actualFinishDate?: string | null;
  notes?: string;
  evidence?: string;
  createdAt?: string;
}

function fail(state: ProgressState, error: string): ProgressActionResult {
  return { ok: false, error, state };
}

function normalizeOptionalDate(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const t = value.trim();
  return t === '' ? null : t;
}

/**
 * Build a progress record from user input. The record method must match the activity measurement method.
 * Quantity-based percent is computed as completed / planned × 100. Over-completion is rejected.
 */
export function prepareProgressRecord(
  planning: PlanningState,
  input: ProgressRecordInput,
  now = nowIso(),
): { ok: true; record: ProgressRecord } | { ok: false; error: string } {
  const activity = planning.activities.find((a) => a.id === input.activityId);
  if (!activity) return { ok: false, error: 'Activity does not exist.' };
  if (!isIsoDate(input.reportingDate)) return { ok: false, error: 'Reporting date must be a valid date (YYYY-MM-DD).' };
  const method = effectiveProgressMethod(activity);
  if (input.method !== undefined) {
    if (!isProgressMethod(input.method)) return { ok: false, error: 'Progress measurement method is invalid.' };
    if (input.method !== method) {
      return { ok: false, error: `Progress method "${input.method}" conflicts with activity method "${method}".` };
    }
  }

  const actualStartDate = normalizeOptionalDate(input.actualStartDate);
  const actualFinishDate = normalizeOptionalDate(input.actualFinishDate);
  if (actualStartDate !== null) {
    if (!isIsoDate(actualStartDate)) return { ok: false, error: 'Actual start date must be a valid date (YYYY-MM-DD).' };
    if (actualStartDate > input.reportingDate) return { ok: false, error: 'Actual start date cannot be after the reporting date.' };
  }
  if (actualFinishDate !== null) {
    if (!isIsoDate(actualFinishDate)) return { ok: false, error: 'Actual finish date must be a valid date (YYYY-MM-DD).' };
    if (actualFinishDate > input.reportingDate) return { ok: false, error: 'Actual finish date cannot be after the reporting date.' };
    if (actualStartDate !== null && actualFinishDate < actualStartDate) return { ok: false, error: 'Actual finish date cannot be before the actual start date.' };
  }

  let completedQuantity: number | null = null;
  let percentComplete: number;
  if (method === 'quantity') {
    if (!Number.isFinite(activity.quantity) || activity.quantity <= 0) {
      return { ok: false, error: 'Planned quantity must be greater than zero for quantity-based progress.' };
    }
    const q = input.completedQuantity;
    if (typeof q !== 'number' || !Number.isFinite(q)) return { ok: false, error: 'Completed quantity must be a finite number.' };
    if (q < 0) return { ok: false, error: 'Completed quantity cannot be negative.' };
    if (q > activity.quantity + 1e-9) {
      return { ok: false, error: `Completed quantity cannot exceed planned quantity (${activity.quantity} ${activity.unit}).` };
    }
    completedQuantity = q;
    percentComplete = (q / activity.quantity) * 100;
  } else if (method === 'milestone') {
    if (input.completedQuantity !== undefined && input.completedQuantity !== null) {
      return { ok: false, error: 'Completed quantity is not used for milestone-based progress.' };
    }
    const p = input.percentComplete;
    if (typeof p !== 'number' || !Number.isFinite(p) || (p !== 0 && p !== 100)) {
      return { ok: false, error: 'Milestone progress must be 0% (not achieved) or 100% (achieved).' };
    }
    percentComplete = p;
  } else {
    if (input.completedQuantity !== undefined && input.completedQuantity !== null) {
      return { ok: false, error: 'Completed quantity applies only to quantity-based progress.' };
    }
    const p = input.percentComplete;
    if (typeof p !== 'number' || !Number.isFinite(p)) return { ok: false, error: 'Percent complete must be a finite number.' };
    if (p < 0 || p > 100) return { ok: false, error: 'Percent complete must be between 0 and 100.' };
    percentComplete = p;
  }

  if (!Number.isFinite(percentComplete)) return { ok: false, error: 'Percent complete is not a finite number.' };
  percentComplete = Math.max(0, Math.min(100, percentComplete));
  if (actualFinishDate !== null && percentComplete < 100 - 1e-9) {
    return { ok: false, error: 'Actual finish date requires 100% complete.' };
  }

  const record: ProgressRecord = {
    id: input.id || newId('prog'),
    activityId: input.activityId,
    reportingDate: input.reportingDate,
    method,
    completedQuantity,
    percentComplete,
    actualStartDate,
    actualFinishDate,
    notes: typeof input.notes === 'string' ? input.notes.trim() : '',
    evidence: typeof input.evidence === 'string' ? input.evidence.trim() : '',
    createdAt: input.createdAt || now,
  };
  return { ok: true, record };
}

/** Append or replace one progress record. Existing historical records are preserved. */
export function saveProgressRecord(
  state: ProgressState,
  planning: PlanningState,
  input: ProgressRecordInput,
  now = nowIso(),
): ProgressActionResult {
  const prepared = prepareProgressRecord(planning, input, now);
  if (!prepared.ok) return fail(state, prepared.error);
  if (state.records.some((r) => r.id === prepared.record.id)) {
    return fail(state, 'A progress record with this id already exists. Use a new record for a progress update.');
  }
  return {
    ok: true,
    state: {
      ...cloneProgress(state),
      records: [...state.records.map((r) => ({ ...r })), prepared.record],
      updatedAt: now,
    },
  };
}

export function deleteProgressRecord(state: ProgressState, id: string, now = nowIso()): ProgressState {
  const next = cloneProgress(state);
  next.records = state.records.filter((r) => r.id !== id).map((r) => ({ ...r }));
  next.updatedAt = now;
  return next;
}

export function updateProgressForecastSettings(
  state: ProgressState,
  patch: Partial<ProgressForecastSettings>,
  now = nowIso(),
): ProgressActionResult {
  const eacMethod = patch.eacMethod ?? state.forecastSettings.eacMethod;
  if (!isEacMethod(eacMethod) || !EAC_METHODS.includes(eacMethod)) return fail(state, 'EAC forecast method is invalid.');
  return { ok: true, state: { ...cloneProgress(state), forecastSettings: { eacMethod }, updatedAt: now } };
}

/** Append a new baseline revision. Existing baselines are never replaced or changed. */
export function appendProgressBaseline(state: ProgressState, baseline: ProgressBaseline, now = nowIso()): ProgressActionResult {
  const revision = state.baselines.length + 1;
  if (baseline.revision !== revision) return fail(state, `Baseline revision must be ${revision}. Existing baselines are never overwritten.`);
  if (state.baselines.some((b) => b.id === baseline.id)) return fail(state, 'A baseline with this id already exists.');
  if (baseline.kind === 'revised' && !baseline.reason.trim()) return fail(state, 'A reason is required to create a revised baseline.');
  const next = cloneProgress(state);
  next.baselines = [...state.baselines.map((b) => ({ ...b })), baseline];
  next.updatedAt = now;
  return { ok: true, state: next };
}

export type EacMethodSetting = EacMethod;
