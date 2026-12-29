/**
 * Construction progress tracking, earned value and S-curve model (Phase 12).
 */
import type { AllocationMethod, ProgressMethod, WbsActivity } from './planning';
import { PROGRESS_METHOD_LABELS } from './planning';

export type { ProgressMethod } from './planning';
export { PROGRESS_METHOD_LABELS } from './planning';

export type EacMethod = 'cpi' | 'remaining-at-budget' | 'cpi-spi' | 'current-estimate';
export const EAC_METHODS: EacMethod[] = ['cpi', 'remaining-at-budget', 'cpi-spi', 'current-estimate'];
export const EAC_METHOD_LABELS: Record<EacMethod, string> = {
  cpi: 'CPI method: EAC = BAC ÷ CPI',
  'remaining-at-budget': 'Remaining work at budget rate: EAC = AC + (BAC − EV)',
  'cpi-spi': 'Combined cost and schedule performance: EAC = AC + (BAC − EV) ÷ (CPI × SPI)',
  'current-estimate': 'Current cost estimate grand total',
};
export const EAC_METHOD_NOTES: Record<EacMethod, string> = {
  cpi: 'Assumes cost performance to date continues at the same rate for all remaining work. Valid only when CPI is positive.',
  'remaining-at-budget': 'Assumes all remaining work will be completed at the approved budget rate. Actual cost to date is kept.',
  'cpi-spi': 'Assumes remaining work is affected by both cost performance and schedule performance. Valid only when CPI and SPI are positive.',
  'current-estimate': 'Uses the current cost estimate grand total as the forecast final cost. It does not use earned value performance.',
};

export type MetricStatus = 'ok' | 'zero' | 'not-available' | 'invalid' | 'not-measurable';
export const METRIC_STATUS_LABELS: Record<MetricStatus, string> = {
  ok: 'Calculated',
  zero: 'Zero',
  'not-available': 'Not available',
  invalid: 'Invalid',
  'not-measurable': 'Not yet measurable',
};

export interface MetricValue {
  value: number | null;
  status: MetricStatus;
  note: string;
}

export interface ProgressRecord {
  id: string;
  activityId: string;
  reportingDate: string;
  method: ProgressMethod;
  /** Cumulative completed quantity for quantity-based progress. Null for other methods. */
  completedQuantity: number | null;
  /** Percent complete at the reporting date: actual/planned for quantity method; 0 or 100 for milestone; entered for manual. */
  percentComplete: number;
  actualStartDate: string | null;
  actualFinishDate: string | null;
  notes: string;
  evidence: string;
  createdAt: string;
}

export interface BaselineActivity {
  activityId: string;
  code: string;
  name: string;
  phase: string;
  unit: string;
  plannedQuantity: number;
  plannedStartDate: string | null;
  plannedFinishDate: string | null;
  workingDays: number | null;
  durationDays: number | null;
  totalFloat: number | null;
  critical: boolean;
  directCost: number;
  /** Budget allocated by the cash-flow allocation method at baseline capture. */
  allocatedBudget: number;
  /** Activity budget used for PV and EV, normalised so the baseline activities sum to the approved grand total. */
  evBudget: number;
  responsibleTeam: string;
  boqItemIds: string[];
  progressMethod: ProgressMethod;
}

export interface ProgressBaseline {
  id: string;
  revision: number;
  kind: 'original' | 'revised';
  capturedAt: string;
  capturedBy: string;
  note: string;
  reason: string;
  schedule: {
    projectStartDate: string;
    projectFinishDate: string | null;
    projectWorkingDays: number;
    calendar: { workDays: number[]; holidays: string[] };
  };
  cost: {
    currency: string;
    roundingDecimals: number;
    directSubtotal: number;
    grandTotal: number;
    allocationMethod: AllocationMethod;
    paymentRetentionPct: number;
    totalAllocated: number;
    unallocatedBudget: number;
  };
  activities: BaselineActivity[];
  warnings: string[];
}

export interface ProgressForecastSettings {
  eacMethod: EacMethod;
}

export interface ProgressState {
  baselines: ProgressBaseline[];
  records: ProgressRecord[];
  forecastSettings: ProgressForecastSettings;
  updatedAt: string | null;
}

export function createEmptyProgress(): ProgressState {
  return {
    baselines: [],
    records: [],
    forecastSettings: { eacMethod: 'cpi' },
    updatedAt: null,
  };
}

export function cloneProgress(s: ProgressState): ProgressState {
  return {
    baselines: s.baselines.map((b) => ({
      ...b,
      schedule: { ...b.schedule, calendar: { workDays: [...b.schedule.calendar.workDays], holidays: [...b.schedule.calendar.holidays] } },
      cost: { ...b.cost },
      activities: b.activities.map((a) => ({ ...a, boqItemIds: [...a.boqItemIds] })),
      warnings: [...b.warnings],
    })),
    records: s.records.map((r) => ({ ...r })),
    forecastSettings: { ...s.forecastSettings },
    updatedAt: s.updatedAt,
  };
}

export function effectiveProgressMethod(activity: Pick<WbsActivity, 'progressMethod'>): ProgressMethod {
  return activity.progressMethod ?? 'manual';
}

export function isProgressMethod(value: unknown): value is ProgressMethod {
  return value === 'quantity' || value === 'milestone' || value === 'manual';
}

export function isEacMethod(value: unknown): value is EacMethod {
  return value === 'cpi' || value === 'remaining-at-budget' || value === 'cpi-spi' || value === 'current-estimate';
}

export function metric(value: number | null, status?: MetricStatus, note = ''): MetricValue {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return { value: null, status: status ?? 'invalid', note: note || 'Result is not a finite number.' };
  }
  const zero = Math.abs(value) < 1e-9;
  return { value: zero ? 0 : value, status: status ?? (zero ? 'zero' : 'ok'), note };
}

export function stringifyProgressMethod(method: ProgressMethod): string {
  return PROGRESS_METHOD_LABELS[method] ?? method;
}
