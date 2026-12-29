/**
 * Immutable baseline schedule and cost snapshot creation (Phase 12).
 */
import type { BoqItem } from './boq';
import { calculateCostSummary, type CostingState } from './costing';
import { calculateCashFlow, calculateSchedule } from './planningCalc';
import { effectiveProgressMethod, type BaselineActivity, type ProgressBaseline } from './progress';
import type { PlanningState } from './planning';

export interface BaselineMeta {
  id: string;
  revision: number;
  kind: 'original' | 'revised';
  capturedAt: string;
  capturedBy?: string;
  note?: string;
  reason?: string;
}

/**
 * Build a baseline from the current schedule and cost allocation.
 * The baseline stores both the cash-flow allocated budget and an earned-value budget normalised to the grand total.
 */
export function buildBaselineSnapshot(
  boq: readonly BoqItem[],
  costing: CostingState,
  planning: PlanningState,
  meta: BaselineMeta,
): ProgressBaseline {
  const schedule = calculateSchedule(planning);
  const costSummary = calculateCostSummary(boq, costing);
  const cashFlow = calculateCashFlow(boq, costing, planning, undefined, schedule);
  const scheduleById = new Map(schedule.activities.map((a) => [a.activityId, a]));
  const allocationById = new Map(cashFlow.activityAllocations.map((a) => [a.activityId, a]));
  const warnings: string[] = [];
  for (const w of schedule.warnings) warnings.push(`Schedule: ${w.message}`);
  for (const w of cashFlow.warnings) warnings.push(`Cash flow: ${w.message}`);
  if (!costSummary.complete) warnings.push('Cost estimate was incomplete at baseline capture.');

  const totalAllocated = cashFlow.totalAllocated;
  const grandTotal = cashFlow.grandTotal;
  const activities: BaselineActivity[] = planning.activities.map((activity) => {
    const sched = scheduleById.get(activity.id);
    const alloc = allocationById.get(activity.id);
    const allocatedBudget = alloc && Number.isFinite(alloc.allocatedCost) ? alloc.allocatedCost : 0;
    const evBudget = Math.abs(totalAllocated) > 1e-12 && Number.isFinite(grandTotal)
      ? (grandTotal * allocatedBudget) / totalAllocated
      : 0;
    return {
      activityId: activity.id,
      code: activity.code,
      name: activity.name,
      phase: activity.phase,
      unit: activity.unit,
      plannedQuantity: activity.quantity,
      plannedStartDate: sched?.earlyStart ?? null,
      plannedFinishDate: sched?.earlyFinish ?? null,
      workingDays: sched?.workingDays ?? null,
      durationDays: sched?.durationDays ?? null,
      totalFloat: sched?.totalFloat ?? null,
      critical: !!sched?.critical,
      directCost: alloc && Number.isFinite(alloc.directCost) ? alloc.directCost : 0,
      allocatedBudget,
      evBudget,
      responsibleTeam: activity.responsibleTeam,
      boqItemIds: [...activity.boqItemIds],
      progressMethod: effectiveProgressMethod(activity),
    };
  });

  // Put floating residual on the last funded activity so EV budget sums exactly to the grand total.
  if (Math.abs(totalAllocated) > 1e-12 && activities.some((a) => Math.abs(a.allocatedBudget) > 1e-12)) {
    const sum = activities.reduce((s, a) => s + a.evBudget, 0);
    const residual = grandTotal - sum;
    if (Math.abs(residual) > 0) {
      for (let i = activities.length - 1; i >= 0; i--) {
        if (Math.abs(activities[i].allocatedBudget) > 1e-12) {
          activities[i] = { ...activities[i], evBudget: activities[i].evBudget + residual };
          break;
        }
      }
    }
  } else if (grandTotal !== 0) {
    warnings.push('No budget is allocated to baseline activities; earned value cannot be measured from activity budgets.');
  }

  return {
    id: meta.id,
    revision: meta.revision,
    kind: meta.kind,
    capturedAt: meta.capturedAt,
    capturedBy: meta.capturedBy ?? '',
    note: meta.note ?? '',
    reason: meta.reason ?? '',
    schedule: {
      projectStartDate: planning.schedule.projectStartDate,
      projectFinishDate: schedule.projectFinishDate,
      projectWorkingDays: schedule.projectWorkingDays,
      calendar: {
        workDays: [...planning.schedule.calendar.workDays],
        holidays: [...planning.schedule.calendar.holidays],
      },
    },
    cost: {
      currency: cashFlow.currency,
      roundingDecimals: cashFlow.roundingDecimals,
      directSubtotal: costSummary.directSubtotal,
      grandTotal,
      allocationMethod: cashFlow.allocationMethod,
      paymentRetentionPct: cashFlow.paymentRetentionPct,
      totalAllocated,
      unallocatedBudget: cashFlow.unallocatedBudget,
    },
    activities,
    warnings,
  };
}

/** Create an approved baseline. A valid schedule with at least one activity is required. */
export function createApprovedBaseline(
  boq: readonly BoqItem[],
  costing: CostingState,
  planning: PlanningState,
  meta: BaselineMeta,
): { ok: true; baseline: ProgressBaseline } | { ok: false; error: string } {
  if (planning.activities.length === 0) return { ok: false, error: 'Cannot capture a baseline without WBS activities.' };
  const schedule = calculateSchedule(planning);
  if (!schedule.ok) {
    const first = schedule.warnings[0]?.message ?? 'the schedule is incomplete.';
    return { ok: false, error: `Cannot capture a baseline: ${first}` };
  }
  if (meta.kind === 'revised' && !(meta.reason ?? '').trim()) return { ok: false, error: 'A reason is required to create a revised baseline.' };
  return { ok: true, baseline: buildBaselineSnapshot(boq, costing, planning, meta) };
}
