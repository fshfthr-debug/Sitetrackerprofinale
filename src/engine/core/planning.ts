/**
 * Construction resource planning model (Phase 11).
 * Types, constants, date/unit helpers, defaults and deep cloning.
 * All calculation functions are pure and live in planningCalc.ts.
 */
import { nowIso } from './ids';
import type { RateComponentKind } from './costing';

export type ResourceCategory =
  | 'cement'
  | 'sand'
  | 'aggregate'
  | 'steel'
  | 'asphalt'
  | 'fuel'
  | 'water'
  | 'other-material'
  | 'skilled-labor'
  | 'unskilled-labor'
  | 'survey-personnel'
  | 'unclassified-labor'
  | 'equipment'
  | 'truck-hauling';

export const RESOURCE_CATEGORIES: ResourceCategory[] = [
  'cement',
  'sand',
  'aggregate',
  'steel',
  'asphalt',
  'fuel',
  'water',
  'other-material',
  'skilled-labor',
  'unskilled-labor',
  'survey-personnel',
  'unclassified-labor',
  'equipment',
  'truck-hauling',
];

export const RESOURCE_CATEGORY_LABELS: Record<ResourceCategory, string> = {
  cement: 'Cement',
  sand: 'Sand',
  aggregate: 'Aggregate',
  steel: 'Steel reinforcement',
  asphalt: 'Asphalt',
  fuel: 'Fuel',
  water: 'Water',
  'other-material': 'Other construction materials',
  'skilled-labor': 'Skilled labor',
  'unskilled-labor': 'Unskilled labor',
  'survey-personnel': 'Survey personnel',
  'unclassified-labor': 'Labor (unclassified, define resource)',
  equipment: 'Equipment and machinery',
  'truck-hauling': 'Trucks and hauling resources',
};

export type ResourceGroup = 'materials' | 'labor' | 'equipment' | 'transport';

export const RESOURCE_CATEGORY_GROUPS: Record<ResourceCategory, ResourceGroup> = {
  cement: 'materials',
  sand: 'materials',
  aggregate: 'materials',
  steel: 'materials',
  asphalt: 'materials',
  fuel: 'materials',
  water: 'materials',
  'other-material': 'materials',
  'skilled-labor': 'labor',
  'unskilled-labor': 'labor',
  'survey-personnel': 'labor',
  'unclassified-labor': 'labor',
  equipment: 'equipment',
  'truck-hauling': 'transport',
};

export const COMMON_WBS_PHASES = [
  'Site preparation',
  'Earthworks',
  'Drainage',
  'Foundations',
  'Structural works',
  'Pavement layers',
  'Finishing works',
];

export type ProgressStatus = 'not-started' | 'in-progress' | 'complete' | 'on-hold';
export const PROGRESS_STATUSES: ProgressStatus[] = ['not-started', 'in-progress', 'complete', 'on-hold'];

export type ProgressMethod = 'quantity' | 'milestone' | 'manual';
export const PROGRESS_METHODS: ProgressMethod[] = ['quantity', 'milestone', 'manual'];
export const PROGRESS_METHOD_LABELS: Record<ProgressMethod, string> = {
  quantity: 'Quantity-based progress',
  milestone: 'Milestone-based progress',
  manual: 'Manual percentage progress',
};

export type AllocationMethod = 'direct-cost' | 'grand-total-proportional' | 'duration-equal';
export const ALLOCATION_METHODS: AllocationMethod[] = ['direct-cost', 'grand-total-proportional', 'duration-equal'];

export interface ResourceDefinition {
  id: string;
  /** Rate component kind this definition matches. */
  kind: RateComponentKind;
  /** Component name to match (case-insensitive, trimmed). */
  name: string;
  category: ResourceCategory;
  /** Reporting/aggregation unit. Exact mass and volume conversions are applied. */
  unit: string;
  notes: string;
}

export interface ResourceAdjustment {
  id: string;
  resourceId: string;
  /** Signed quantity delta applied to the aggregated quantity. */
  quantity: number;
  reason: string;
  createdAt: string;
}

export interface ResourceAvailability {
  resourceId: string;
  availableQuantity: number;
  note: string;
  updatedAt: string;
}

export interface ProductivityAssumption {
  id: string;
  name: string;
  /** Construction activity this assumption applies to. */
  applicableActivity: string;
  /** Daily production capacity per crew or equipment unit (user-entered). */
  value: number;
  /** Unit of the production value, for example m3/crew-day. */
  unit: string;
  source: string;
  assumptions: string;
}

export interface WbsActivity {
  id: string;
  code: string;
  name: string;
  phase: string;
  activityType: string;
  description: string;
  boqItemIds: string[];
  quantity: number;
  unit: string;
  productivityId: string | null;
  /** Number of crews or equipment units working in parallel. */
  crews: number;
  responsibleTeam: string;
  progressStatus: ProgressStatus;
  progressPct: number;
  /** Measurement method for dated progress records. Missing in v11 data means manual. */
  progressMethod?: ProgressMethod;
  notes: string;
}

export interface ActivityDependency {
  id: string;
  predecessorId: string;
  successorId: string;
  type: 'FS';
}

export interface WorkingCalendar {
  /** ISO weekday numbers: 1 = Monday ... 7 = Sunday. */
  workDays: number[];
  /** ISO dates (YYYY-MM-DD) that are non-working holidays. */
  holidays: string[];
}

export interface ScheduleSettings {
  projectStartDate: string;
  calendar: WorkingCalendar;
}

export interface CashFlowSettings {
  allocationMethod: AllocationMethod;
  /** Percentage of planned work value held as retention until later. 0-100. */
  paymentRetentionPct: number;
}

export interface ActualExpenseRecord {
  id: string;
  date: string;
  activityId: string | null;
  amount: number;
  description: string;
}

export interface PaymentCertificate {
  id: string;
  date: string;
  certificateNo: string;
  certifiedAmount: number;
  notes: string;
}

export interface PlanningState {
  resourceDefinitions: ResourceDefinition[];
  adjustments: ResourceAdjustment[];
  resourceAvailability: ResourceAvailability[];
  productivity: ProductivityAssumption[];
  activities: WbsActivity[];
  dependencies: ActivityDependency[];
  schedule: ScheduleSettings;
  cashFlow: CashFlowSettings;
  actualExpenditures: ActualExpenseRecord[];
  paymentCertificates: PaymentCertificate[];
  updatedAt: string | null;
}

export interface PlanningWarning {
  kind: string;
  message: string;
  severity?: 'warning' | 'error';
  resourceId?: string;
  itemId?: string;
  activityId?: string;
}

export interface PlanningActionResult {
  ok: boolean;
  error?: string;
  state: PlanningState;
}

export function createDefaultScheduleSettings(): ScheduleSettings {
  return {
    projectStartDate: nowIso().slice(0, 10),
    calendar: { workDays: [1, 2, 3, 4, 5], holidays: [] },
  };
}

export function createEmptyPlanning(): PlanningState {
  return {
    resourceDefinitions: [],
    adjustments: [],
    resourceAvailability: [],
    productivity: [],
    activities: [],
    dependencies: [],
    schedule: createDefaultScheduleSettings(),
    cashFlow: { allocationMethod: 'direct-cost', paymentRetentionPct: 0 },
    actualExpenditures: [],
    paymentCertificates: [],
    updatedAt: null,
  };
}

export function clonePlanning(s: PlanningState): PlanningState {
  return {
    resourceDefinitions: s.resourceDefinitions.map((d) => ({ ...d })),
    adjustments: s.adjustments.map((a) => ({ ...a })),
    resourceAvailability: s.resourceAvailability.map((a) => ({ ...a })),
    productivity: s.productivity.map((p) => ({ ...p })),
    activities: s.activities.map((a) => ({ ...a, boqItemIds: [...a.boqItemIds] })),
    dependencies: s.dependencies.map((d) => ({ ...d })),
    schedule: { projectStartDate: s.schedule.projectStartDate, calendar: { workDays: [...s.schedule.calendar.workDays], holidays: [...s.schedule.calendar.holidays] } },
    cashFlow: { ...s.cashFlow },
    actualExpenditures: s.actualExpenditures.map((r) => ({ ...r })),
    paymentCertificates: s.paymentCertificates.map((c) => ({ ...c })),
    updatedAt: s.updatedAt,
  };
}

// ---- Strings, units and dates -------------------------------------------

export function normalizeName(value: string): string {
  return String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

const UNIT_ALIASES: Record<string, string> = {
  kg: 'kg',
  kgs: 'kg',
  kilogram: 'kg',
  kilograms: 'kg',
  t: 't',
  ton: 't',
  tons: 't',
  tonne: 't',
  tonnes: 't',
  mt: 't',
  m3: 'm3',
  'm³': 'm3',
  cum: 'm3',
  'cubic meter': 'm3',
  'cubic metre': 'm3',
  'cubic meters': 'm3',
  'cubic metres': 'm3',
  l: 'L',
  lt: 'L',
  litre: 'L',
  liter: 'L',
  litres: 'L',
  liters: 'L',
  hr: 'hr',
  hrs: 'hr',
  hour: 'hr',
  hours: 'hr',
  day: 'day',
  days: 'day',
  m2: 'm2',
  'm²': 'm2',
  sqm: 'm2',
  m: 'm',
  meter: 'm',
  metre: 'm',
  meters: 'm',
  metres: 'm',
  lm: 'm',
  count: 'count',
  no: 'count',
  nos: 'count',
  ea: 'count',
  each: 'count',
  pcs: 'count',
  pc: 'count',
  trip: 'trip',
  trips: 'trip',
  load: 'trip',
  loads: 'trip',
};

export function normalizeUnit(unit: string): string {
  const key = String(unit ?? '').trim().toLowerCase();
  if (!key) return '';
  return UNIT_ALIASES[key] ?? key;
}

/**
 * Convert a quantity between compatible units.
 * Exact conversions only: kg <-> t and L <-> m3. Other units must match exactly.
 * Returns null when the units are incompatible or the quantity is not finite.
 */
export function convertQuantity(quantity: number, fromUnit: string, toUnit: string): number | null {
  if (typeof quantity !== 'number' || !Number.isFinite(quantity)) return null;
  const from = normalizeUnit(fromUnit);
  const to = normalizeUnit(toUnit);
  if (!from || !to) return null;
  if (from === to) return quantity;
  const mass: Record<string, number> = { kg: 1, t: 1000 };
  if (from in mass && to in mass) return (quantity * mass[from]) / mass[to];
  const volume: Record<string, number> = { L: 1, m3: 1000 };
  if (from in volume && to in volume) return (quantity * volume[from]) / volume[to];
  return null;
}

/** Fallback category for a component with no resource definition. */
export function fallbackCategory(kind: RateComponentKind): ResourceCategory {
  if (kind === 'labor') return 'unclassified-labor';
  if (kind === 'equipment') return 'equipment';
  if (kind === 'transport') return 'truck-hauling';
  return 'other-material';
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_DATE_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function parseDate(date: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function formatDate(dt: Date): string {
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

export function addCalendarDays(date: string, days: number): string {
  const dt = parseDate(date);
  dt.setUTCDate(dt.getUTCDate() + days);
  return formatDate(dt);
}

/** ISO weekday: 1 = Monday ... 7 = Sunday. */
export function isoWeekday(date: string): number {
  const day = parseDate(date).getUTCDay();
  return day === 0 ? 7 : day;
}

export function isWorkingDay(date: string, calendar: WorkingCalendar): boolean {
  if (!isIsoDate(date)) return false;
  const days = new Set(calendar.workDays);
  if (!days.size) return false;
  if (!days.has(isoWeekday(date))) return false;
  return !calendar.holidays.includes(date);
}

/** First working day on or after the given date. Null when the calendar has no work days. */
export function nextWorkingDate(date: string, calendar: WorkingCalendar): string | null {
  if (!isIsoDate(date)) return null;
  if (!calendar.workDays.length) return null;
  let cur = date;
  for (let i = 0; i < 100000; i++) {
    if (isWorkingDay(cur, calendar)) return cur;
    cur = addCalendarDays(cur, 1);
  }
  return null;
}

/** Move forward (or backward) by a number of working days. Start date must be a working day. */
export function addWorkingDays(date: string, offset: number, calendar: WorkingCalendar): string | null {
  if (!isIsoDate(date) || !Number.isInteger(offset) || !calendar.workDays.length) return null;
  const start = nextWorkingDate(date, calendar);
  if (!start) return null;
  let cur = start;
  const step = offset >= 0 ? 1 : -1;
  let remaining = Math.abs(offset);
  let guard = 0;
  while (remaining > 0 && guard++ < 1000000) {
    cur = addCalendarDays(cur, step);
    if (isWorkingDay(cur, calendar)) remaining--;
  }
  return remaining === 0 ? cur : null;
}

/** All working dates from start to finish inclusive. Returns [] for invalid ranges. */
export function workingDatesBetween(start: string, finish: string, calendar: WorkingCalendar): string[] {
  if (!isIsoDate(start) || !isIsoDate(finish) || start > finish) return [];
  const out: string[] = [];
  let cur = start;
  let guard = 0;
  while (cur <= finish && guard++ < 200000) {
    if (isWorkingDay(cur, calendar)) out.push(cur);
    cur = addCalendarDays(cur, 1);
  }
  return out;
}
