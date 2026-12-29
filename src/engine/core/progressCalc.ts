/**
 * Progress, earned value, schedule forecast and S-curve calculations (Phase 12).
 */
import type { BoqItem } from './boq';
import { calculateCostSummary, type CostingState, type CostSummary } from './costing';
import {
  addCalendarDays,
  addWorkingDays,
  isIsoDate,
  isoWeekday,
  nextWorkingDate,
  workingDatesBetween,
  type PlanningState,
  type PlanningWarning,
  type WbsActivity,
  type WorkingCalendar,
} from './planning';
import {
  calculateCashFlow,
  calculateSchedule,
  type CashFlowResult,
  type ScheduleResult,
  type ScheduledActivity,
} from './planningCalc';
import { buildBaselineSnapshot } from './progressBaseline';
import {
  EAC_METHOD_LABELS,
  EAC_METHOD_NOTES,
  effectiveProgressMethod,
  metric,
  type BaselineActivity,
  type EacMethod,
  type MetricValue,
  type ProgressBaseline,
  type ProgressMethod,
  type ProgressRecord,
  type ProgressState,
} from './progress';

export type SCurvePeriod = 'daily' | 'weekly' | 'monthly';
export const S_CURVE_PERIODS: SCurvePeriod[] = ['daily', 'weekly', 'monthly'];

export interface ActivityProgressState {
  activityId: string;
  code: string;
  name: string;
  phase: string;
  unit: string;
  progressMethod: ProgressMethod;
  inBaseline: boolean;
  inCurrentWbs: boolean;
  plannedQuantity: number;
  completedQuantity: number;
  remainingQuantity: number;
  remainingPercent: number;
  percentComplete: number;
  recordSource: 'record' | 'legacy' | 'none';
  latestRecord: ProgressRecord | null;
  recordsAsOfDate: number;
  actualStartDate: string | null;
  actualFinishDate: string | null;
  notes: string;
  evidence: string;
  responsibleTeam: string;
  boqItemIds: string[];
  baselineBudget: number;
  plannedValue: number;
  earnedValue: number;
  actualCostLinked: number;
  plannedStartDate: string | null;
  plannedFinishDate: string | null;
  baselineWorkingDays: number | null;
  baselineDurationDays: number | null;
  baselineFloat: number | null;
  baselineCritical: boolean;
  plannedPercentAtDate: number;
  scheduleStatus: 'behind' | 'ahead' | 'on-schedule';
  behindSchedule: boolean;
  aheadOfSchedule: boolean;
  scheduleVariancePct: number;
  currentScheduleStart: string | null;
  currentScheduleFinish: string | null;
  currentFloat: number | null;
  currentCritical: boolean;
  remainingDurationDays: number | null;
  remainingWorkingDays: number | null;
  forecastStart: string | null;
  forecastFinish: string | null;
  forecastVarianceDays: number | null;
  floatChange: number | null;
  delayedCritical: boolean;
  warnings: string[];
}

export interface ProgressPerformance {
  reportingDate: string;
  currency: string;
  roundingDecimals: number;
  baselineSource: 'baseline' | 'provisional';
  originalBaseline: ProgressBaseline | null;
  activeBaseline: ProgressBaseline;
  metrics: {
    bac: MetricValue;
    pv: MetricValue;
    ev: MetricValue;
    ac: MetricValue;
    sv: MetricValue;
    cv: MetricValue;
    spi: MetricValue;
    cpi: MetricValue;
    eac: MetricValue;
    etc: MetricValue;
    vac: MetricValue;
  };
  budgets: {
    originalApprovedBudget: number | null;
    activeBaselineBudget: number;
    currentEstimatedBudget: number;
    currentDirectSubtotal: number;
  };
  physical: {
    plannedPct: MetricValue;
    actualPct: MetricValue;
    evPct: MetricValue;
  };
  schedule: {
    baselineCompletionDate: string | null;
    forecastCompletionDate: string | null;
    forecastDelayDays: number | null;
    delayedCriticalIds: string[];
    behindIds: string[];
    aheadIds: string[];
    floatChangedIds: string[];
    warnings: PlanningWarning[];
  };
  cost: {
    eacMethod: EacMethod;
    eacMethodLabel: string;
    eacMethodNote: string;
    actualExpenditure: number;
    certifiedPayments: number;
    originalApprovedBudget: number | null;
    activeBaselineBudget: number;
    currentEstimatedBudget: number;
    forecastFinalCost: number | null;
    forecastVariance: number | null;
    remainingBudget: number;
  };
  activities: ActivityProgressState[];
  warnings: PlanningWarning[];
}

interface ActivitySeed {
  activityId: string;
  activity: WbsActivity | undefined;
  baselineActivity: BaselineActivity | undefined;
  record: ProgressRecord | null;
  recordSource: 'record' | 'legacy' | 'none';
  percentComplete: number;
  recordsAsOf: ProgressRecord[];
  actualStartDate: string | null;
  actualFinishDate: string | null;
  notes: string;
  evidence: string;
}

interface ProgressContext {
  boq: readonly BoqItem[];
  costing: CostingState;
  planning: PlanningState;
  progress: ProgressState;
  currentSchedule: ScheduleResult;
  costSummary: CostSummary;
  activeBaseline: ProgressBaseline;
  originalBaseline: ProgressBaseline | null;
  baselineSource: 'baseline' | 'provisional';
  recordsByActivity: Map<string, Array<{ record: ProgressRecord; index: number }>>;
  baseWarnings: PlanningWarning[];
  currentScheduleById: Map<string, ScheduledActivity>;
  currentCalendar: WorkingCalendar;
  activityById: Map<string, WbsActivity>;
  baselineById: Map<string, BaselineActivity>;
}

interface ForecastInfo {
  remainingDurationDays: number | null;
  remainingWorkingDays: number | null;
  forecastStart: string | null;
  forecastFinish: string | null;
  warnings: PlanningWarning[];
}

function calendarDayDiff(from: string, to: string): number | null {
  if (!isIsoDate(from) || !isIsoDate(to)) return null;
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  const diff = (Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86400000;
  return Number.isFinite(diff) ? Math.round(diff) : null;
}

function clampPct(value: number): number {
  return Math.max(0, Math.min(100, value));
}

/** Planned percent complete of a baseline activity on a date, spread over its working dates. */
function plannedPercentAtDate(start: string | null, finish: string | null, date: string, calendar: WorkingCalendar): number {
  if (!start || !finish || !isIsoDate(start) || !isIsoDate(finish) || start > finish) return 0;
  if (date < start) return 0;
  const dates = workingDatesBetween(start, finish, calendar);
  if (!dates.length) return date >= start ? 100 : 0;
  if (date >= finish) return 100;
  const done = dates.filter((d) => d <= date).length;
  return clampPct((done / dates.length) * 100);
}

function createProgressContext(
  boq: readonly BoqItem[],
  costing: CostingState,
  planning: PlanningState,
  progress: ProgressState,
): ProgressContext {
  const currentSchedule = calculateSchedule(planning);
  const costSummary = calculateCostSummary(boq, costing);
  const recordsByActivity = new Map<string, Array<{ record: ProgressRecord; index: number }>>();
  progress.records.forEach((record, index) => {
    if (!recordsByActivity.has(record.activityId)) recordsByActivity.set(record.activityId, []);
    recordsByActivity.get(record.activityId)!.push({ record, index });
  });
  for (const list of recordsByActivity.values()) {
    list.sort((a, b) => a.record.reportingDate.localeCompare(b.record.reportingDate) || a.index - b.index);
  }

  const hasBaseline = progress.baselines.length > 0;
  const activeBaseline: ProgressBaseline = hasBaseline
    ? progress.baselines[progress.baselines.length - 1]
    : buildBaselineSnapshot(boq, costing, planning, {
        id: 'provisional-baseline',
        revision: 0,
        kind: 'original',
        capturedAt: '',
        note: 'Provisional baseline from the current schedule and cost estimate.',
        reason: '',
      });
  const originalBaseline = hasBaseline ? progress.baselines[0] : null;
  const baseWarnings: PlanningWarning[] = [];
  if (!hasBaseline) {
    baseWarnings.push({
      kind: 'no-baseline',
      message: 'No approved baseline is captured. The current schedule and cost estimate are used as a provisional baseline.',
    });
  }
  for (const message of activeBaseline.warnings) {
    baseWarnings.push({ kind: 'baseline-warning', message });
  }
  if (activeBaseline.cost.currency !== costSummary.currency) {
    baseWarnings.push({
      kind: 'currency-mismatch',
      message: `Active baseline currency (${activeBaseline.cost.currency}) differs from the current cost estimate currency (${costSummary.currency}).`,
    });
  }
  const currentScheduleById = new Map(currentSchedule.activities.map((a) => [a.activityId, a]));
  const activityById = new Map(planning.activities.map((a) => [a.id, a]));
  const baselineById = new Map(activeBaseline.activities.map((a) => [a.activityId, a]));
  const currentIds = new Set(planning.activities.map((a) => a.id));
  const baselineIds = new Set(activeBaseline.activities.map((a) => a.activityId));
  for (const [activityId, list] of recordsByActivity) {
    if (!currentIds.has(activityId) && !baselineIds.has(activityId) && list.length > 0) {
      baseWarnings.push({
        kind: 'orphan-progress-record',
        activityId,
        message: `Progress records exist for activity "${activityId}" which is not in the current WBS or baseline.`,
      });
    }
  }
  for (const w of currentSchedule.warnings) {
    if (w.kind === 'missing-productivity') continue;
    baseWarnings.push({ kind: 'schedule-warning', message: w.message, activityId: w.activityId });
  }
  for (const a of planning.activities) {
    if (!baselineIds.has(a.id)) {
      baseWarnings.push({
        kind: 'activity-not-in-baseline',
        activityId: a.id,
        message: `Activity "${a.code}" is not in the active baseline; it is excluded from PV, EV and physical progress.`,
      });
    }
  }
  for (const b of activeBaseline.activities) {
    if (!currentIds.has(b.activityId)) {
      baseWarnings.push({
        kind: 'baseline-activity-missing',
        activityId: b.activityId,
        message: `Baseline activity "${b.code}" no longer exists in the current WBS.`,
      });
    }
  }

  return {
    boq,
    costing,
    planning,
    progress,
    currentSchedule,
    costSummary,
    activeBaseline,
    originalBaseline,
    baselineSource: hasBaseline ? 'baseline' : 'provisional',
    recordsByActivity,
    baseWarnings,
    currentScheduleById,
    currentCalendar: planning.schedule.calendar,
    activityById,
    baselineById,
  };
}

function resolveProgress(ctx: ProgressContext, activityId: string, reportingDate: string): ActivitySeed {
  const activity = ctx.activityById.get(activityId);
  const baselineActivity = ctx.baselineById.get(activityId);
  const all = (ctx.recordsByActivity.get(activityId) ?? []).map((x) => x.record);
  const asOf = all.filter((r) => r.reportingDate <= reportingDate);
  const latest = asOf.length ? asOf[asOf.length - 1] : null;
  let actualStartDate: string | null = null;
  let actualFinishDate: string | null = null;
  for (const r of asOf) {
    if (r.actualStartDate && (actualStartDate === null || r.actualStartDate < actualStartDate)) actualStartDate = r.actualStartDate;
    if (r.actualFinishDate) actualFinishDate = r.actualFinishDate;
  }
  if (latest) {
    return {
      activityId,
      activity,
      baselineActivity,
      record: latest,
      recordSource: 'record',
      percentComplete: clampPct(latest.percentComplete),
      recordsAsOf: asOf,
      actualStartDate,
      actualFinishDate,
      notes: latest.notes,
      evidence: latest.evidence,
    };
  }
  let percentComplete = 0;
  let recordSource: ActivitySeed['recordSource'] = 'none';
  if (all.length === 0 && activity && Number.isFinite(activity.progressPct) && activity.progressPct > 0) {
    percentComplete = clampPct(activity.progressPct);
    recordSource = 'legacy';
  }
  return {
    activityId,
    activity,
    baselineActivity,
    record: null,
    recordSource,
    percentComplete,
    recordsAsOf: asOf,
    actualStartDate: null,
    actualFinishDate: null,
    notes: '',
    evidence: '',
  };
}

function computeForecasts(ctx: ProgressContext, reportingDate: string): {
  forecasts: Map<string, ForecastInfo>;
  globalWarnings: PlanningWarning[];
  forecastCompletionDate: string | null;
  baselineCompletionDate: string | null;
  forecastDelayDays: number | null;
} {
  const forecasts = new Map<string, ForecastInfo>();
  const globalWarnings: PlanningWarning[] = [];
  const calendar = ctx.currentCalendar;
  const currentIds = new Set(ctx.planning.activities.map((a) => a.id));
  const preds = new Map<string, string[]>();
  for (const d of ctx.planning.dependencies) {
    if (!currentIds.has(d.predecessorId) || !currentIds.has(d.successorId)) continue;
    if (!preds.has(d.successorId)) preds.set(d.successorId, []);
    if (!preds.get(d.successorId)!.includes(d.predecessorId)) preds.get(d.successorId)!.push(d.predecessorId);
  }
  const ordered = [...ctx.planning.activities].sort((a, b) => {
    const sa = ctx.currentScheduleById.get(a.id);
    const sb = ctx.currentScheduleById.get(b.id);
    const aStart = sa?.earlyStart ?? '9999-12-31';
    const bStart = sb?.earlyStart ?? '9999-12-31';
    if (aStart !== bStart) return aStart.localeCompare(bStart);
    const aFinish = sa?.earlyFinish ?? '9999-12-31';
    const bFinish = sb?.earlyFinish ?? '9999-12-31';
    if (aFinish !== bFinish) return aFinish.localeCompare(bFinish);
    return a.code.localeCompare(b.code);
  });

  for (const activity of ordered) {
    const seed = resolveProgress(ctx, activity.id, reportingDate);
    const schedRow = ctx.currentScheduleById.get(activity.id);
    const base = seed.baselineActivity;
    const pct = seed.percentComplete;
    const warnings: PlanningWarning[] = [];
    const addWarn = (kind: string, message: string) => warnings.push({ kind, activityId: activity.id, message: `Activity "${activity.code}": ${message}` });

    if (pct >= 100 - 1e-9) {
      let forecastFinish = seed.actualFinishDate;
      if (!forecastFinish) {
        forecastFinish = reportingDate;
        addWarn('missing-actual-finish', 'actual finish date is not recorded; the reporting date is used for forecast completion.');
      }
      forecasts.set(activity.id, {
        remainingDurationDays: 0,
        remainingWorkingDays: 0,
        forecastStart: seed.actualStartDate ?? schedRow?.earlyStart ?? base?.plannedStartDate ?? null,
        forecastFinish,
        warnings,
      });
      continue;
    }

    const prod = activity.productivityId ? ctx.planning.productivity.find((p) => p.id === activity.productivityId) : undefined;
    const prodValid = !!prod && Number.isFinite(prod.value) && prod.value > 0 && Number.isFinite(activity.crews) && activity.crews > 0;
    if (!prodValid) {
      addWarn('missing-productivity', 'no valid productivity assumption is available; remaining duration and forecast finish cannot be calculated.');
      forecasts.set(activity.id, { remainingDurationDays: null, remainingWorkingDays: null, forecastStart: null, forecastFinish: null, warnings });
      continue;
    }
    const method = effectiveProgressMethod(activity);
    let remainingDurationDays: number;
    if (method === 'quantity' && seed.record && seed.record.completedQuantity !== null) {
      const remainingQty = Math.max(0, activity.quantity - seed.record.completedQuantity);
      remainingDurationDays = remainingQty / (prod!.value * activity.crews);
    } else {
      if (!schedRow || schedRow.durationDays === null || !Number.isFinite(schedRow.durationDays)) {
        addWarn('forecast-warning', 'the current estimated duration is not available; remaining duration cannot be calculated.');
        forecasts.set(activity.id, { remainingDurationDays: null, remainingWorkingDays: null, forecastStart: null, forecastFinish: null, warnings });
        continue;
      }
      remainingDurationDays = Math.max(0, schedRow.durationDays * (1 - pct / 100));
    }
    if (!Number.isFinite(remainingDurationDays)) {
      addWarn('forecast-warning', 'remaining duration is not a finite number.');
      forecasts.set(activity.id, { remainingDurationDays: null, remainingWorkingDays: null, forecastStart: null, forecastFinish: null, warnings });
      continue;
    }
    const remainingWorkingDays = remainingDurationDays > 0 ? Math.max(1, Math.ceil(remainingDurationDays)) : 0;

    if (pct > 0) {
      if (!seed.actualStartDate) {
        addWarn('missing-actual-start', 'progress is recorded but no actual start date is stored.');
      }
      const baseStart = nextWorkingDate(addCalendarDays(reportingDate, 1), calendar);
      if (!baseStart) {
        addWarn('forecast-warning', 'remaining work cannot be placed on the working calendar.');
        forecasts.set(activity.id, { remainingDurationDays, remainingWorkingDays, forecastStart: null, forecastFinish: null, warnings });
        continue;
      }
      const forecastFinish = remainingWorkingDays > 0 ? addWorkingDays(baseStart, remainingWorkingDays - 1, calendar) : reportingDate;
      if (!forecastFinish) {
        addWarn('forecast-warning', 'forecast finish cannot be calculated with the current working calendar.');
        forecasts.set(activity.id, { remainingDurationDays, remainingWorkingDays, forecastStart: null, forecastFinish: null, warnings });
        continue;
      }
      forecasts.set(activity.id, {
        remainingDurationDays,
        remainingWorkingDays,
        forecastStart: seed.actualStartDate ?? schedRow?.earlyStart ?? base?.plannedStartDate ?? reportingDate,
        forecastFinish,
        warnings,
      });
      continue;
    }

    // Not started at the reporting date: respect forecast predecessor finishes and the current start.
    let candidate: string | null = schedRow?.earlyStart ?? base?.plannedStartDate ?? null;
    let blocked = false;
    for (const predId of preds.get(activity.id) ?? []) {
      const predForecast = forecasts.get(predId);
      if (!predForecast) {
        // Predecessor is not in the current activity list; schedule handles this. Do not invent a date.
        continue;
      }
      if (!predForecast.forecastFinish) {
        blocked = true;
        addWarn('forecast-predecessor-missing', `predecessor "${ctx.planning.activities.find((a) => a.id === predId)?.code ?? predId}" has no forecast finish date.`);
        break;
      }
      const nextAllowed = nextWorkingDate(addCalendarDays(predForecast.forecastFinish, 1), calendar);
      if (!nextAllowed) {
        blocked = true;
        addWarn('forecast-warning', 'predecessor finish cannot be placed on the working calendar.');
        break;
      }
      if (!candidate || nextAllowed > candidate) candidate = nextAllowed;
    }
    if (blocked) {
      forecasts.set(activity.id, { remainingDurationDays, remainingWorkingDays, forecastStart: null, forecastFinish: null, warnings });
      continue;
    }
    if (!candidate) candidate = nextWorkingDate(reportingDate, calendar);
    if (!candidate) {
      addWarn('forecast-warning', 'forecast start cannot be placed on the working calendar.');
      forecasts.set(activity.id, { remainingDurationDays, remainingWorkingDays, forecastStart: null, forecastFinish: null, warnings });
      continue;
    }
    if (candidate <= reportingDate) {
      const next = nextWorkingDate(reportingDate, calendar);
      if (!next) {
        addWarn('forecast-warning', 'forecast start cannot be placed on the working calendar.');
        forecasts.set(activity.id, { remainingDurationDays, remainingWorkingDays, forecastStart: null, forecastFinish: null, warnings });
        continue;
      }
      candidate = next;
    }
    const forecastFinish = remainingWorkingDays > 0 ? addWorkingDays(candidate, remainingWorkingDays - 1, calendar) : candidate;
    if (!forecastFinish) {
      addWarn('forecast-warning', 'forecast finish cannot be calculated with the current working calendar.');
      forecasts.set(activity.id, { remainingDurationDays, remainingWorkingDays, forecastStart: null, forecastFinish: null, warnings });
      continue;
    }
    forecasts.set(activity.id, { remainingDurationDays, remainingWorkingDays, forecastStart: candidate, forecastFinish, warnings });
  }

  let incomplete = false;
  const finishes: string[] = [];
  for (const activity of ctx.planning.activities) {
    const f = forecasts.get(activity.id);
    if (!f || !f.forecastFinish) {
      incomplete = true;
    } else {
      finishes.push(f.forecastFinish);
    }
    for (const w of f?.warnings ?? []) globalWarnings.push(w);
  }
  if (incomplete && ctx.planning.activities.length > 0) {
    globalWarnings.push({
      kind: 'forecast-incomplete',
      message: 'Forecast completion date is not available because one or more activities cannot be forecast.',
    });
  }
  const forecastCompletionDate = ctx.planning.activities.length > 0 && !incomplete && finishes.length
    ? finishes.slice().sort().slice(-1)[0]
    : null;
  const baselineCompletionDate = ctx.activeBaseline.schedule.projectFinishDate;
  const forecastDelayDays = forecastCompletionDate && baselineCompletionDate
    ? calendarDayDiff(baselineCompletionDate, forecastCompletionDate)
    : null;
  return { forecasts, globalWarnings, forecastCompletionDate, baselineCompletionDate, forecastDelayDays };
}

function evaluatePerformance(ctx: ProgressContext, reportingDate: string, includeForecasts = true, baselineOnly = false): ProgressPerformance {
  const forecastResult = includeForecasts ? computeForecasts(ctx, reportingDate) : { forecasts: new Map(), globalWarnings: [], forecastCompletionDate: null, baselineCompletionDate: null, forecastDelayDays: null };
  const globalWarnings: PlanningWarning[] = [...ctx.baseWarnings, ...forecastResult.globalWarnings];
  const currentById = ctx.activityById;
  const baselineById = ctx.baselineById;
  const statesById = new Map<string, ActivityProgressState>();

  const buildState = (activityId: string): ActivityProgressState => {
    const existing = statesById.get(activityId);
    if (existing) return existing;
    const activity = currentById.get(activityId);
    const baseline = baselineById.get(activityId);
    const inBaseline = !!baseline;
    const inCurrentWbs = !!activity;
    const seed = resolveProgress(ctx, activityId, reportingDate);
    const schedRow = ctx.currentScheduleById.get(activityId);
    const forecast = forecastResult.forecasts.get(activityId);
    const method = activity ? effectiveProgressMethod(activity) : (baseline?.progressMethod ?? 'manual');
    const plannedQuantity = activity ? activity.quantity : (baseline?.plannedQuantity ?? 0);
    const pct = seed.percentComplete;
    const completedQuantity = seed.record && seed.record.completedQuantity !== null
      ? seed.record.completedQuantity
      : (plannedQuantity * pct) / 100;
    const remainingQuantity = Math.max(0, plannedQuantity - completedQuantity);
    const remainingPercent = clampPct(100 - pct);

    const baselineStart = baseline?.plannedStartDate ?? null;
    const baselineFinish = baseline?.plannedFinishDate ?? null;
    let plannedPct = 0;
    if (inBaseline && baselineStart && baselineFinish) {
      plannedPct = plannedPercentAtDate(baselineStart, baselineFinish, reportingDate, ctx.activeBaseline.schedule.calendar);
    } else if (schedRow?.earlyStart && schedRow.earlyFinish) {
      plannedPct = plannedPercentAtDate(schedRow.earlyStart, schedRow.earlyFinish, reportingDate, ctx.currentCalendar);
    }
    const scheduleVariancePct = pct - plannedPct;
    const scheduleStatus: ActivityProgressState['scheduleStatus'] = scheduleVariancePct > 1e-4 ? 'ahead' : scheduleVariancePct < -1e-4 ? 'behind' : 'on-schedule';
    const behindSchedule = scheduleStatus === 'behind';
    const aheadOfSchedule = scheduleStatus === 'ahead';
    const baselineBudget = baseline?.evBudget ?? 0;
    const plannedValue = inBaseline ? (baselineBudget * plannedPct) / 100 : 0;
    const earnedValue = inBaseline ? (baselineBudget * pct) / 100 : 0;
    let actualCostLinked = 0;
    for (const rec of ctx.planning.actualExpenditures) {
      if (rec.activityId === activityId && isIsoDate(rec.date) && rec.date <= reportingDate && typeof rec.amount === 'number' && Number.isFinite(rec.amount)) {
        actualCostLinked += rec.amount;
      }
    }
    const forecastFinish = forecast?.forecastFinish ?? null;
    const forecastVarianceDays = forecastFinish && baselineFinish ? calendarDayDiff(baselineFinish, forecastFinish) : null;
    const baselineFloat = baseline?.totalFloat ?? null;
    const currentFloat = schedRow?.totalFloat ?? null;
    const floatChange = baselineFloat !== null && currentFloat !== null ? currentFloat - baselineFloat : null;
    const critical = !!baseline?.critical || !!schedRow?.critical;
    const delayedCritical = critical && (behindSchedule || (forecastVarianceDays !== null && forecastVarianceDays > 0));
    const warnings: string[] = [];
    for (const w of forecast?.warnings ?? []) warnings.push(w.message);
    if (!inBaseline) warnings.push('Activity is not in the active baseline; PV, EV and physical progress exclude it.');
    if (inBaseline && !inCurrentWbs) warnings.push('Activity is in the baseline but no longer exists in the current WBS; forecast dates are not available.');
    if (seed.recordSource === 'legacy' && pct > 0) warnings.push('Legacy progress percent is used because no dated progress record exists.');
    const boqItemIds = activity ? [...activity.boqItemIds] : [...(baseline?.boqItemIds ?? [])];
    const state: ActivityProgressState = {
      activityId,
      code: activity?.code ?? baseline?.code ?? activityId,
      name: activity?.name ?? baseline?.name ?? activityId,
      phase: activity?.phase ?? baseline?.phase ?? '',
      unit: activity?.unit ?? baseline?.unit ?? '',
      progressMethod: method,
      inBaseline,
      inCurrentWbs,
      plannedQuantity,
      completedQuantity,
      remainingQuantity,
      remainingPercent,
      percentComplete: pct,
      recordSource: seed.recordSource,
      latestRecord: seed.record,
      recordsAsOfDate: seed.recordsAsOf.length,
      actualStartDate: seed.actualStartDate,
      actualFinishDate: seed.actualFinishDate,
      notes: seed.notes,
      evidence: seed.evidence,
      responsibleTeam: activity?.responsibleTeam ?? baseline?.responsibleTeam ?? '',
      boqItemIds,
      baselineBudget,
      plannedValue,
      earnedValue,
      actualCostLinked,
      plannedStartDate: baselineStart,
      plannedFinishDate: baselineFinish,
      baselineWorkingDays: baseline?.workingDays ?? null,
      baselineDurationDays: baseline?.durationDays ?? null,
      baselineFloat,
      baselineCritical: !!baseline?.critical,
      plannedPercentAtDate: plannedPct,
      scheduleStatus,
      behindSchedule,
      aheadOfSchedule,
      scheduleVariancePct,
      currentScheduleStart: schedRow?.earlyStart ?? null,
      currentScheduleFinish: schedRow?.earlyFinish ?? null,
      currentFloat,
      currentCritical: !!schedRow?.critical,
      remainingDurationDays: forecast?.remainingDurationDays ?? null,
      remainingWorkingDays: forecast?.remainingWorkingDays ?? null,
      forecastStart: forecast?.forecastStart ?? null,
      forecastFinish,
      forecastVarianceDays,
      floatChange,
      delayedCritical,
      warnings,
    };
    statesById.set(activityId, state);
    if (seed.recordSource === 'legacy' && pct > 0) {
      globalWarnings.push({
        kind: 'legacy-progress',
        activityId,
        message: `Activity "${state.code}" uses the legacy progress percent because no dated progress record exists.`,
      });
    }
    return state;
  };

  const orderedIds: string[] = baselineOnly
    ? [...new Set(ctx.activeBaseline.activities.map((b) => b.activityId))]
    : (() => {
        const ids: string[] = [];
        for (const a of ctx.planning.activities) ids.push(a.id);
        for (const b of ctx.activeBaseline.activities) {
          if (!currentById.has(b.activityId)) ids.push(b.activityId);
        }
        return ids;
      })();
  for (const id of orderedIds) buildState(id);
  const activities = orderedIds.map((id) => statesById.get(id)!);
  const baselineActivities = ctx.activeBaseline.activities.map((b) => statesById.get(b.activityId)!);

  const evValue = baselineActivities.reduce((s, a) => s + a.earnedValue, 0);
  const pvValue = baselineActivities.reduce((s, a) => s + a.plannedValue, 0);
  let acValue = 0;
  for (const rec of ctx.planning.actualExpenditures) {
    if (isIsoDate(rec.date) && rec.date <= reportingDate && typeof rec.amount === 'number' && Number.isFinite(rec.amount)) acValue += rec.amount;
  }
  let certifiedPayments = 0;
  for (const cert of ctx.planning.paymentCertificates) {
    if (isIsoDate(cert.date) && cert.date <= reportingDate && typeof cert.certifiedAmount === 'number' && Number.isFinite(cert.certifiedAmount)) certifiedPayments += cert.certifiedAmount;
  }

  let weights = ctx.activeBaseline.activities.map((b) => (b.workingDays && b.workingDays > 0 ? b.workingDays : 0));
  let totalWeight = weights.reduce((s, w) => s + w, 0);
  if (totalWeight <= 0 && baselineActivities.length > 0) {
    weights = baselineActivities.map(() => 1);
    totalWeight = baselineActivities.length;
  }
  const plannedPhysicalRaw = totalWeight > 0 ? baselineActivities.reduce((s, a, i) => s + a.plannedPercentAtDate * weights[i], 0) / totalWeight : null;
  const actualPhysicalRaw = totalWeight > 0 ? baselineActivities.reduce((s, a, i) => s + a.percentComplete * weights[i], 0) / totalWeight : null;

  const bacValue = ctx.activeBaseline.cost.grandTotal;
  const currentEstimatedBudget = ctx.costSummary.grandTotal;
  const originalApprovedBudget = ctx.originalBaseline ? ctx.originalBaseline.cost.grandTotal : null;
  const activeBaselineBudget = ctx.activeBaseline.cost.grandTotal;
  const eacMethod = ctx.progress.forecastSettings.eacMethod;
  const beforeStart = reportingDate < ctx.activeBaseline.schedule.projectStartDate;
  const noBaselineActivities = ctx.activeBaseline.activities.length === 0;
  const notMeasurable = beforeStart || noBaselineActivities;
  const notMeasurableReason = beforeStart
    ? `Reporting date ${reportingDate} is before the baseline start date ${ctx.activeBaseline.schedule.projectStartDate}.`
    : 'The active baseline has no activities.';

  const bac = metric(bacValue, bacValue === 0 ? 'zero' : 'ok', `Budget at completion from ${ctx.baselineSource} baseline${ctx.baselineSource === 'baseline' ? ` revision ${ctx.activeBaseline.revision}` : ''}.`);
  const ac = metric(acValue, acValue === 0 ? 'zero' : 'ok', 'Actual expenditure records on or before the reporting date. Certified payments are excluded.');

  let metrics: ProgressPerformance['metrics'];
  let physical: ProgressPerformance['physical'];
  if (notMeasurable) {
    const na = (note: string) => metric(null, 'not-measurable', `${note} ${notMeasurableReason}`);
    metrics = {
      bac,
      pv: na('Planned value is not measurable.'),
      ev: na('Earned value is not measurable.'),
      ac,
      sv: na('Schedule variance is not measurable.'),
      cv: na('Cost variance is not measurable.'),
      spi: na('SPI is not measurable.'),
      cpi: na('CPI is not measurable.'),
      eac: na('EAC is not measurable.'),
      etc: na('ETC is not measurable.'),
      vac: na('VAC is not measurable.'),
    };
    physical = {
      plannedPct: metric(null, 'not-measurable', `Planned physical progress is not measurable. ${notMeasurableReason}`),
      actualPct: metric(null, 'not-measurable', `Actual physical progress is not measurable. ${notMeasurableReason}`),
      evPct: metric(null, 'not-measurable', `Earned value progress is not measurable. ${notMeasurableReason}`),
    };
  } else {
    const pv = metric(pvValue, pvValue === 0 ? 'zero' : 'ok', `Planned value from the ${ctx.baselineSource} baseline schedule and budget.`);
    const ev = metric(evValue, evValue === 0 ? 'zero' : 'ok', evValue === 0 ? 'Earned value is zero: no progress is recorded on or before the reporting date.' : 'Earned value is the sum of activity percent complete × baseline activity budget.');
    const svDiff = evValue - pvValue;
    const sv = metric(svDiff, Math.abs(svDiff) < 1e-9 ? 'zero' : 'ok', 'SV = EV − PV. Negative means behind the planned value.');
    const cvDiff = evValue - acValue;
    const cv = metric(cvDiff, Math.abs(cvDiff) < 1e-9 ? 'zero' : 'ok', 'CV = EV − AC. Negative means cost overrun against earned value.');
    let spi: MetricValue;
    if (pvValue === 0) spi = metric(null, 'not-available', 'Planned value is zero; SPI cannot be calculated.');
    else spi = metric(evValue / pvValue, evValue === 0 ? 'zero' : undefined, 'SPI = EV ÷ PV. Below 1 means behind schedule.');
    let cpi: MetricValue;
    if (acValue === 0) cpi = metric(null, 'not-available', 'Actual cost is zero; CPI cannot be calculated.');
    else cpi = metric(evValue / acValue, evValue === 0 ? 'zero' : undefined, 'CPI = EV ÷ AC. Below 1 means cost overrun against earned value.');
    let eac: MetricValue;
    if (eacMethod === 'cpi') {
      if (cpi.value === null) eac = metric(null, cpi.status === 'not-measurable' ? 'not-measurable' : 'not-available', `EAC requires a valid CPI. ${cpi.note}`);
      else if (cpi.value === 0) eac = metric(null, 'invalid', 'CPI is zero; EAC by CPI cannot be calculated.');
      else {
        const v = bacValue / cpi.value;
        eac = Number.isFinite(v) ? metric(v, undefined, 'EAC = BAC ÷ CPI. Assumes current cost performance continues.') : metric(null, 'invalid', 'EAC is not a finite number.');
      }
    } else if (eacMethod === 'remaining-at-budget') {
      eac = metric(acValue + (bacValue - evValue), undefined, 'EAC = AC + (BAC − EV). Remaining work is forecast at the approved budget rate.');
    } else if (eacMethod === 'cpi-spi') {
      if (cpi.value === null || spi.value === null) eac = metric(null, cpi.status === 'not-measurable' || spi.status === 'not-measurable' ? 'not-measurable' : 'not-available', 'Combined EAC requires valid CPI and SPI values.');
      else if (cpi.value === 0 || spi.value === 0) eac = metric(null, 'invalid', 'CPI or SPI is zero; combined EAC cannot be calculated.');
      else {
        const denom = cpi.value * spi.value;
        const v = acValue + (bacValue - evValue) / denom;
        eac = Number.isFinite(v) ? metric(v, undefined, 'EAC = AC + (BAC − EV) ÷ (CPI × SPI).') : metric(null, 'invalid', 'EAC is not a finite number.');
      }
    } else {
      eac = metric(currentEstimatedBudget, undefined, 'EAC uses the current cost estimate grand total.');
    }
    const etc = eac.value === null
      ? metric(null, eac.status, `ETC requires a valid EAC. ${eac.note}`)
      : metric(eac.value - acValue, undefined, 'ETC = EAC − AC.');
    const vac = eac.value === null
      ? metric(null, eac.status, `VAC requires a valid EAC. ${eac.note}`)
      : metric(bacValue - eac.value, undefined, 'VAC = BAC − EAC. Negative means forecast over budget.');
    metrics = { bac, pv, ev, ac, sv, cv, spi, cpi, eac, etc, vac };
    if (plannedPhysicalRaw !== null && actualPhysicalRaw !== null) {
      physical = {
        plannedPct: metric(plannedPhysicalRaw, plannedPhysicalRaw === 0 ? 'zero' : undefined, 'Planned physical progress: working-day-weighted average of baseline activity planned percent at the reporting date.'),
        actualPct: metric(actualPhysicalRaw, actualPhysicalRaw === 0 ? 'zero' : undefined, 'Actual physical progress: working-day-weighted average of activity percent complete from the latest record on or before the reporting date.'),
        evPct: bacValue > 0
          ? metric((evValue / bacValue) * 100, evValue === 0 ? 'zero' : undefined, 'Earned value progress = EV ÷ BAC × 100. This is a financial progress measure.')
          : metric(null, 'not-available', 'BAC is zero; earned value progress cannot be calculated.'),
      };
    } else {
      physical = {
        plannedPct: metric(null, 'not-available', 'No weighted baseline activities are available for physical progress.'),
        actualPct: metric(null, 'not-available', 'No weighted baseline activities are available for physical progress.'),
        evPct: bacValue > 0 ? metric((evValue / bacValue) * 100, evValue === 0 ? 'zero' : undefined, 'Earned value progress = EV ÷ BAC × 100.') : metric(null, 'not-available', 'BAC is zero; earned value progress cannot be calculated.'),
      };
    }
  }

  return {
    reportingDate,
    currency: ctx.activeBaseline.cost.currency,
    roundingDecimals: ctx.activeBaseline.cost.roundingDecimals,
    baselineSource: ctx.baselineSource,
    originalBaseline: ctx.originalBaseline,
    activeBaseline: ctx.activeBaseline,
    metrics,
    budgets: { originalApprovedBudget, activeBaselineBudget, currentEstimatedBudget, currentDirectSubtotal: ctx.costSummary.directSubtotal },
    physical,
    schedule: {
      baselineCompletionDate: forecastResult.baselineCompletionDate,
      forecastCompletionDate: forecastResult.forecastCompletionDate,
      forecastDelayDays: forecastResult.forecastDelayDays,
      delayedCriticalIds: activities.filter((a) => a.delayedCritical).map((a) => a.activityId),
      behindIds: activities.filter((a) => a.behindSchedule).map((a) => a.activityId),
      aheadIds: activities.filter((a) => a.aheadOfSchedule).map((a) => a.activityId),
      floatChangedIds: activities.filter((a) => a.floatChange !== null && Math.abs(a.floatChange) > 1e-9).map((a) => a.activityId),
      warnings: forecastResult.globalWarnings,
    },
    cost: {
      eacMethod,
      eacMethodLabel: EAC_METHOD_LABELS[eacMethod] ?? eacMethod,
      eacMethodNote: EAC_METHOD_NOTES[eacMethod] ?? '',
      actualExpenditure: acValue,
      certifiedPayments,
      originalApprovedBudget,
      activeBaselineBudget,
      currentEstimatedBudget,
      forecastFinalCost: metrics.eac.value,
      forecastVariance: metrics.vac.value,
      remainingBudget: currentEstimatedBudget - acValue,
    },
    activities,
    warnings: globalWarnings,
  };
}

/** Calculate progress, earned value and forecast performance at one reporting date. */
export function calculateProgressPerformance(
  boq: readonly BoqItem[],
  costing: CostingState,
  planning: PlanningState,
  progress: ProgressState,
  reportingDate: string,
): ProgressPerformance {
  if (!isIsoDate(reportingDate)) throw new Error('Reporting date must be a valid date (YYYY-MM-DD).');
  const ctx = createProgressContext(boq, costing, planning, progress);
  return evaluatePerformance(ctx, reportingDate);
}

export interface SCurveOptions {
  startDate: string;
  endDate: string;
  period: SCurvePeriod;
}

export interface SCurvePoint {
  date: string;
  period: string;
  plannedPhysicalPct: number;
  actualPhysicalPct: number;
  evPct: number;
  pv: number;
  ev: number;
  ac: number;
}

export interface SCurveResult {
  ok: boolean;
  error?: string;
  startDate: string;
  endDate: string;
  period: SCurvePeriod;
  bucketCount: number;
  points: SCurvePoint[];
  warnings: PlanningWarning[];
  baselineSource: 'baseline' | 'provisional';
  currency: string;
  roundingDecimals: number;
}

function formatUtcDate(dt: Date): string {
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

function isoWeekLabel(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const day = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((dt.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${dt.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

function buildSamples(startDate: string, endDate: string, period: SCurvePeriod): { ok: true; samples: Array<{ date: string; period: string }> } | { ok: false; error: string } {
  const samples: Array<{ date: string; period: string }> = [];
  const push = (date: string, label: string): string | null => {
    if (samples.length >= 1000) return 'Selected range creates more than 1000 points. Choose a shorter range or a larger period.';
    samples.push({ date, period: label });
    return null;
  };
  if (period === 'daily') {
    let cur = startDate;
    let guard = 0;
    while (cur <= endDate && guard++ < 10000) {
      const err = push(cur, cur);
      if (err) return { ok: false, error: err };
      cur = addCalendarDays(cur, 1);
    }
  } else if (period === 'weekly') {
    let cur = startDate;
    let guard = 0;
    while (cur <= endDate && guard++ < 10000) {
      const dow = isoWeekday(cur);
      let sample = addCalendarDays(cur, 7 - dow);
      if (sample > endDate) sample = endDate;
      const err = push(sample, isoWeekLabel(cur));
      if (err) return { ok: false, error: err };
      cur = addCalendarDays(sample, 1);
    }
  } else {
    let cur = startDate;
    let guard = 0;
    while (cur <= endDate && guard++ < 10000) {
      const [y, m] = cur.split('-').map(Number);
      const lastDay = formatUtcDate(new Date(Date.UTC(y, m, 0)));
      const sample = lastDay > endDate ? endDate : lastDay;
      const err = push(sample, sample.slice(0, 7));
      if (err) return { ok: false, error: err };
      cur = addCalendarDays(sample, 1);
    }
  }
  return { ok: true, samples };
}

/**
 * Build daily, weekly or monthly cumulative S-curve points.
 * Physical progress percentages are working-day-weighted; earned value progress is EV ÷ BAC.
 */
export function buildProgressSCurve(
  boq: readonly BoqItem[],
  costing: CostingState,
  planning: PlanningState,
  progress: ProgressState,
  options: SCurveOptions,
): SCurveResult {
  const empty = (error: string): SCurveResult => ({
    ok: false,
    error,
    startDate: options.startDate,
    endDate: options.endDate,
    period: options.period,
    bucketCount: 0,
    points: [],
    warnings: [],
    baselineSource: 'provisional',
    currency: 'ETB',
    roundingDecimals: 2,
  });
  if (!S_CURVE_PERIODS.includes(options.period)) return empty('Reporting period must be daily, weekly or monthly.');
  if (!isIsoDate(options.startDate) || !isIsoDate(options.endDate)) return empty('S-curve start and end dates must be valid dates (YYYY-MM-DD).');
  if (options.startDate > options.endDate) return empty('S-curve start date cannot be after the end date.');
  const samplesResult = buildSamples(options.startDate, options.endDate, options.period);
  if (!samplesResult.ok) return empty(samplesResult.error);

  const ctx = createProgressContext(boq, costing, planning, progress);
  const points: SCurvePoint[] = [];
  let lastPerf: ProgressPerformance | null = null;
  for (const sample of samplesResult.samples) {
    const perf = evaluatePerformance(ctx, sample.date, false, true);
    lastPerf = perf;
    points.push({
      date: sample.date,
      period: sample.period,
      plannedPhysicalPct: perf.physical.plannedPct.value ?? 0,
      actualPhysicalPct: perf.physical.actualPct.value ?? 0,
      evPct: perf.physical.evPct.value ?? 0,
      pv: perf.metrics.pv.value ?? 0,
      ev: perf.metrics.ev.value ?? 0,
      ac: perf.metrics.ac.value ?? 0,
    });
  }
  return {
    ok: true,
    startDate: options.startDate,
    endDate: options.endDate,
    period: options.period,
    bucketCount: points.length,
    points,
    warnings: lastPerf?.warnings ?? ctx.baseWarnings,
    baselineSource: ctx.baselineSource,
    currency: ctx.activeBaseline.cost.currency,
    roundingDecimals: ctx.activeBaseline.cost.roundingDecimals,
  };
}
