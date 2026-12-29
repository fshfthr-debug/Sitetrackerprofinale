import { describe, it, expect } from 'vitest';
import { DrawingDocument } from '../src/engine/core/document';
import { DrawingEngine } from '../src/engine/engine';
import type { BoqItem } from '../src/engine/core/boq';
import {
  applyRateFromLibrary,
  calculateCostSummary,
  createEmptyCosting,
  saveLibraryRate,
  setEstimateComponents,
  updateCostSettings,
  type CostRate,
  type CostingState,
  type RateComponent,
} from '../src/engine/core/costing';
import {
  addWorkingDays,
  addCalendarDays,
  clonePlanning,
  convertQuantity,
  createEmptyPlanning,
  isWorkingDay,
  nextWorkingDate,
  normalizeUnit,
  type PlanningState,
  type ProductivityAssumption,
  type ResourceDefinition,
  type WbsActivity,
} from '../src/engine/core/planning';
import {
  deleteResourceAdjustment,
  deleteResourceDefinition,
  duplicateProductivityError,
  duplicateResourceDefinitionError,
  saveActualExpenditure,
  saveActivity,
  saveDependency,
  savePaymentCertificate,
  saveProductivity,
  saveResourceAdjustment,
  saveResourceDefinition,
  setResourceAvailability,
  updateCashFlowSettings,
  updateScheduleSettings,
  validateActivity,
  validateDependency,
  validatePaymentCertificate,
  validateProductivity,
  validateResourceDefinition,
} from '../src/engine/core/planningState';
import { aggregateResources, calculateCashFlow, calculateSchedule } from '../src/engine/core/planningCalc';
import { sanitizePlanning } from '../src/engine/core/planningSanitize';
import {
  buildPlanningPrintHtml,
  PLANNING_REPORT_NOTES,
  serializeBudgetDistributionCsv,
  serializeCashFlowCsv,
  serializeCriticalPathCsv,
  serializeProcurementCsv,
  serializeResourceReportCsv,
  serializeScheduleCsv,
} from '../src/engine/core/planningExport';
import { migrateNative, NATIVE_VERSION, parseNativeJson, serializeDocument } from '../src/engine/core/native';

// Synthetic test rates and productivity values only. They are not market prices or benchmarks.
function rc(id: string, kind: RateComponent['kind'], name: string, quantity: number, unit: string, rate: number): RateComponent {
  return { id, kind, name, quantity, unit, rate };
}

function makeBoqItem(id: string, code: string, description: string, category: string, unit: string, quantity: number, source: string): BoqItem {
  return { id, code, category, description, unit, quantity, source };
}

const baseComponents: RateComponent[] = [
  rc('b-cement', 'material', 'Cement (test)', 0.1, 't', 9000),
  rc('b-sand', 'material', 'Sand (test)', 0.4, 'm3', 800),
  rc('b-agg', 'material', 'Aggregate (test)', 0.5, 'm3', 900),
  rc('b-steel', 'material', 'Steel reinforcement (test)', 15, 'kg', 120),
  rc('b-asphalt', 'material', 'Asphalt (test)', 0.08, 't', 40000),
  rc('b-fuel', 'other', 'Fuel (test)', 2, 'L', 80),
  rc('b-water', 'material', 'Water (test)', 50, 'L', 2),
  rc('b-skilled', 'labor', 'Skilled labor (test)', 0.5, 'day', 800),
  rc('b-unskilled', 'labor', 'Unskilled labor (test)', 1, 'day', 400),
  rc('b-survey', 'labor', 'Survey personnel (test)', 0.1, 'day', 1000),
  rc('b-exc', 'equipment', 'Excavator (test)', 0.2, 'hr', 2500),
  rc('b-truck', 'transport', 'Haul truck (test)', 0.3, 'trip', 1200),
  rc('b-waste', 'waste', 'Waste (test)', 0.05, 'm3', 500),
];

const concComponents: RateComponent[] = [
  rc('c-cement', 'material', 'Cement (test)', 0.3, 't', 9000),
  rc('c-sand', 'material', 'Sand (test)', 0.5, 'm3', 800),
  rc('c-agg', 'material', 'Aggregate (test)', 0.8, 'm3', 900),
  rc('c-steel', 'material', 'Steel reinforcement (test)', 60, 'kg', 120),
  rc('c-water', 'material', 'Water (test)', 100, 'L', 2),
  rc('c-skilled', 'labor', 'Skilled labor (test)', 0.2, 'day', 800),
  rc('c-unskilled', 'labor', 'Unskilled labor (test)', 0.5, 'day', 400),
  rc('c-mixer', 'equipment', 'Concrete mixer (test)', 0.4, 'hr', 3000),
  rc('c-geo', 'other', 'Geotextile (test)', 2, 'm2', 150),
];

const drainComponents: RateComponent[] = [
  rc('d-cement', 'material', 'Cement (test)', 5, 'bags', 700),
  rc('d-unskilled', 'labor', 'Unskilled labor (test)', 2, 'day', 400),
  rc('d-truck', 'transport', 'Haul truck (test)', 1, 'trip', 1200),
];

const definitions: ResourceDefinition[] = [
  { id: 'def-cement', kind: 'material', name: 'Cement (test)', category: 'cement', unit: 't', notes: 'Test definition.' },
  { id: 'def-sand', kind: 'material', name: 'Sand (test)', category: 'sand', unit: 'm3', notes: '' },
  { id: 'def-agg', kind: 'material', name: 'Aggregate (test)', category: 'aggregate', unit: 'm3', notes: '' },
  { id: 'def-steel', kind: 'material', name: 'Steel reinforcement (test)', category: 'steel', unit: 't', notes: '' },
  { id: 'def-asphalt', kind: 'material', name: 'Asphalt (test)', category: 'asphalt', unit: 't', notes: '' },
  { id: 'def-fuel', kind: 'other', name: 'Fuel (test)', category: 'fuel', unit: 'L', notes: '' },
  { id: 'def-water', kind: 'material', name: 'Water (test)', category: 'water', unit: 'm3', notes: '' },
  { id: 'def-skilled', kind: 'labor', name: 'Skilled labor (test)', category: 'skilled-labor', unit: 'day', notes: '' },
  { id: 'def-unskilled', kind: 'labor', name: 'Unskilled labor (test)', category: 'unskilled-labor', unit: 'day', notes: '' },
  { id: 'def-survey', kind: 'labor', name: 'Survey personnel (test)', category: 'survey-personnel', unit: 'day', notes: '' },
  { id: 'def-exc', kind: 'equipment', name: 'Excavator (test)', category: 'equipment', unit: 'hr', notes: '' },
  { id: 'def-mixer', kind: 'equipment', name: 'Concrete mixer (test)', category: 'equipment', unit: 'hr', notes: '' },
  { id: 'def-truck', kind: 'transport', name: 'Haul truck (test)', category: 'truck-hauling', unit: 'trip', notes: '' },
];

const productivity: ProductivityAssumption[] = [
  { id: 'prod-a', name: 'Site clearing (test)', applicableActivity: 'Site preparation', value: 200, unit: 'm2/crew-day', source: 'Test assumption book A, table 1', assumptions: 'Test value; assumes unobstructed light vegetation.' },
  { id: 'prod-b', name: 'Bulk earth excavation (test)', applicableActivity: 'Earthworks', value: 500, unit: 'm3/equipment-day', source: 'Test assumption book A, table 2', assumptions: 'Test value; assumes excavator and two trucks.' },
  { id: 'prod-c', name: 'Pipe drainage laying (test)', applicableActivity: 'Drainage', value: 80, unit: 'm/crew-day', source: 'Test assumption book B, table 4', assumptions: 'Test value; assumes open trench and pipe supply.' },
  { id: 'prod-d', name: 'Mass concrete foundation (test)', applicableActivity: 'Foundations', value: 50, unit: 'm3/crew-day', source: 'Test assumption book C, table 1', assumptions: 'Test value; assumes pump and formwork ready.' },
  { id: 'prod-e', name: 'Structural concrete (test)', applicableActivity: 'Structural works', value: 20, unit: 'm3/crew-day', source: 'Test assumption book C, table 2', assumptions: 'Test value; assumes formwork and reinforcement ready.' },
  { id: 'prod-f', name: 'Road base paving (test)', applicableActivity: 'Pavement layers', value: 600, unit: 'm2/crew-day', source: 'Test assumption book D, table 3', assumptions: 'Test value; assumes paver and roller available.' },
  { id: 'prod-g', name: 'Finishing works (test)', applicableActivity: 'Finishing works', value: 250, unit: 'm2/crew-day', source: 'Test assumption book E, table 1', assumptions: 'Test value; assumes access and materials ready.' },
];

function activity(overrides: Partial<WbsActivity> & { id: string; code: string; name: string; phase: string }): WbsActivity {
  return {
    activityType: 'Construction activity',
    description: 'Test activity',
    boqItemIds: [],
    quantity: 100,
    unit: 'm2',
    productivityId: null,
    crews: 1,
    responsibleTeam: 'Test team',
    progressStatus: 'not-started',
    progressPct: 0,
    notes: '',
    ...overrides,
  };
}

const activities: WbsActivity[] = [
  activity({ id: 'act-a', code: 'SP-01', name: 'Site preparation', phase: 'Site preparation', activityType: 'Site clearing', quantity: 1000, unit: 'm2', productivityId: 'prod-a', crews: 2, responsibleTeam: 'Survey and site team', progressStatus: 'complete', progressPct: 100 }),
  activity({ id: 'act-b', code: 'EW-01', name: 'Earthworks', phase: 'Earthworks', quantity: 3000, unit: 'm3', productivityId: 'prod-b', crews: 2, responsibleTeam: 'Earthworks crew', progressStatus: 'in-progress', progressPct: 35 }),
  activity({ id: 'act-c', code: 'DR-01', name: 'Drainage', phase: 'Drainage', quantity: 400, unit: 'm', productivityId: 'prod-c', crews: 1, boqItemIds: ['boq-drain'], responsibleTeam: 'Drainage crew' }),
  activity({ id: 'act-d', code: 'FN-01', name: 'Foundations', phase: 'Foundations', quantity: 400, unit: 'm3', productivityId: 'prod-d', crews: 2, responsibleTeam: 'Concrete crew' }),
  activity({ id: 'act-e', code: 'ST-01', name: 'Structural works', phase: 'Structural works', quantity: 200, unit: 'm3', productivityId: 'prod-e', crews: 1, boqItemIds: ['boq-conc'], responsibleTeam: 'Structural crew', progressStatus: 'in-progress', progressPct: 20 }),
  activity({ id: 'act-f', code: 'PV-01', name: 'Pavement layers', phase: 'Pavement layers', quantity: 6000, unit: 'm2', productivityId: 'prod-f', crews: 1, boqItemIds: ['boq-base'], responsibleTeam: 'Pavement crew' }),
  activity({ id: 'act-g', code: 'FI-01', name: 'Finishing works', phase: 'Finishing works', quantity: 1000, unit: 'm2', productivityId: 'prod-g', crews: 1, responsibleTeam: 'Finishing crew', progressStatus: 'on-hold', progressPct: 0 }),
];

const dependencyPairs: Array<[string, string]> = [
  ['act-a', 'act-b'],
  ['act-b', 'act-c'],
  ['act-b', 'act-d'],
  ['act-d', 'act-e'],
  ['act-c', 'act-f'],
  ['act-d', 'act-f'],
  ['act-e', 'act-g'],
  ['act-f', 'act-g'],
];

function buildFixture() {
  const baseItem = makeBoqItem('boq-base', 'PV-BASE', 'Pavement base course (test)', 'Pavement', 'm3', 100, 'test:road');
  const concItem = makeBoqItem('boq-conc', 'ST-CONC', 'Structural concrete (test)', 'Structures', 'm3', 50, 'test:building');
  const drainItem = makeBoqItem('boq-drain', 'DR-PIPE', 'Drainage works (test)', 'Drainage', 'm', 10, 'test:drainage');
  const boq = [baseItem, concItem, drainItem];

  let costing: CostingState = createEmptyCosting();
  costing = updateCostSettings(costing, {
    currency: 'ETB',
    overheadPct: 10,
    profitPct: 5,
    contingencyPct: 2,
    taxes: [{ id: 'tax-vat', name: 'VAT', percent: 15 }],
    roundingDecimals: 2,
  });
  for (const [item, comps] of [[baseItem, baseComponents], [concItem, concComponents], [drainItem, drainComponents]] as const) {
    const res = setEstimateComponents(costing, item, comps.map((c) => ({ ...c })), 'Test rate analysis');
    if (!res.ok) throw new Error(res.error);
    costing = res.state;
  }
  const rate: CostRate = { id: 'rate-base', name: 'Base course library rate (test)', unit: 'm3', source: 'Test rate book', referenceDate: '2026-01-15', assumptions: 'Synthetic test only.', components: baseComponents.map((c) => ({ ...c })) };
  const savedRate = saveLibraryRate(costing, rate);
  if (!savedRate.ok) throw new Error(savedRate.error);
  costing = savedRate.state;

  let planning = createEmptyPlanning();
  let res = updateScheduleSettings(planning, { projectStartDate: '2026-01-05', calendar: { workDays: [1, 2, 3, 4, 5], holidays: ['2026-01-12'] } });
  if (!res.ok) throw new Error(res.error);
  planning = res.state;
  res = updateCashFlowSettings(planning, { allocationMethod: 'direct-cost', paymentRetentionPct: 10 });
  if (!res.ok) throw new Error(res.error);
  planning = res.state;
  for (const def of definitions) {
    const r = saveResourceDefinition(planning, { ...def });
    if (!r.ok) throw new Error(r.error);
    planning = r.state;
  }
  for (const p of productivity) {
    const r = saveProductivity(planning, { ...p });
    if (!r.ok) throw new Error(r.error);
    planning = r.state;
  }
  for (const a of activities) {
    const r = saveActivity(planning, { ...a, boqItemIds: [...a.boqItemIds] });
    if (!r.ok) throw new Error(r.error);
    planning = r.state;
  }
  for (const [predecessorId, successorId] of dependencyPairs) {
    const r = saveDependency(planning, { id: `dep-${predecessorId}-${successorId}`, predecessorId, successorId, type: 'FS' });
    if (!r.ok) throw new Error(r.error);
    planning = r.state;
  }
  return { boq, costing, planning, rate, baseItem, concItem, drainItem };
}

describe('Planning — units and resource definitions', () => {
  it('supports exact mass and volume conversions and unit aliases only', () => {
    expect(convertQuantity(1500, 'kg', 't')).toBeCloseTo(1.5, 12);
    expect(convertQuantity(1.5, 't', 'kg')).toBeCloseTo(1500, 12);
    expect(convertQuantity(5000, 'L', 'm3')).toBeCloseTo(5, 12);
    expect(convertQuantity(2, 'm3', 'L')).toBeCloseTo(2000, 12);
    expect(convertQuantity(2, 'cum', 'm3')).toBe(2);
    expect(convertQuantity(3, 'KGS', 'tonnes')).toBeCloseTo(0.003, 12);
    expect(convertQuantity(5, 'bags', 't')).toBeNull();
    expect(convertQuantity(5, 'm3', 'kg')).toBeNull();
    expect(convertQuantity(5, 'm2', 'm3')).toBeNull();
    expect(convertQuantity(5, 'm3', '')).toBeNull();
    expect(convertQuantity(Number.NaN, 'm3', 'm3')).toBeNull();
    expect(normalizeUnit(' Cubic Metres ')).toBe('m3');
    expect(normalizeUnit('Liters')).toBe('L');
  });

  it('validates definitions and prevents duplicate kind/name definitions', () => {
    const base: ResourceDefinition = { id: 'def-1', kind: 'material', name: 'Cement (test)', category: 'cement', unit: 't', notes: '' };
    expect(validateResourceDefinition(base)).toEqual([]);
    expect(validateResourceDefinition({ ...base, name: ' ' }).length).toBeGreaterThan(0);
    expect(validateResourceDefinition({ ...base, unit: '' }).length).toBeGreaterThan(0);
    expect(validateResourceDefinition({ ...base, category: 'unknown' as never }).length).toBeGreaterThan(0);
    expect(validateResourceDefinition({ ...base, kind: 'unknown' as never }).length).toBeGreaterThan(0);
    const state = saveResourceDefinition(createEmptyPlanning(), base).state;
    expect(duplicateResourceDefinitionError(state.resourceDefinitions, { ...base, id: 'def-2', name: ' cement   (test) ' })).toBeTruthy();
    const second = saveResourceDefinition(state, { ...base, id: 'def-2', name: ' cement   (test) ' });
    expect(second.ok).toBe(false);
    expect(second.error).toMatch(/already exists/i);
    const deleted = deleteResourceDefinition(state, 'def-1');
    expect(deleted.resourceDefinitions).toEqual([]);
  });

  it('validates productivity assumptions including source and assumptions', () => {
    const p = productivity[0];
    expect(validateProductivity(p)).toEqual([]);
    expect(validateProductivity({ ...p, value: 0 }).length).toBeGreaterThan(0);
    expect(validateProductivity({ ...p, source: ' ' }).length).toBeGreaterThan(0);
    expect(validateProductivity({ ...p, assumptions: '' }).length).toBeGreaterThan(0);
    expect(validateProductivity({ ...p, applicableActivity: '' }).length).toBeGreaterThan(0);
    const state = saveProductivity(createEmptyPlanning(), p).state;
    expect(duplicateProductivityError(state.productivity, { ...p, id: 'prod-2', name: ' SITE clearing (test) ' })).toBeTruthy();
    expect(saveProductivity(state, { ...p, id: 'prod-2', name: ' SITE clearing (test) ' }).ok).toBe(false);
  });
});

describe('Planning — resource aggregation', () => {
  const fx = buildFixture();
  const agg = aggregateResources(fx.boq, fx.costing, fx.planning);
  const byName = (name: string) => agg.resources.find((r) => r.name === name)!;

  it('aggregates all resource categories with exact conversions and preserved BOQ links', () => {
    expect(byName('Cement (test)').category).toBe('cement');
    expect(byName('Cement (test)').unit).toBe('t');
    expect(byName('Cement (test)').totalQuantity).toBeCloseTo(25, 9);
    expect(byName('Sand (test)').totalQuantity).toBeCloseTo(65, 9);
    expect(byName('Aggregate (test)').totalQuantity).toBeCloseTo(90, 9);
    // 100 x 15 kg + 50 x 60 kg = 4500 kg = 4.5 t
    expect(byName('Steel reinforcement (test)').totalQuantity).toBeCloseTo(4.5, 9);
    expect(byName('Steel reinforcement (test)').unit).toBe('t');
    expect(byName('Asphalt (test)').totalQuantity).toBeCloseTo(8, 9);
    expect(byName('Fuel (test)').totalQuantity).toBeCloseTo(200, 9);
    // 100 x 50 L + 50 x 100 L = 10000 L = 10 m3
    expect(byName('Water (test)').totalQuantity).toBeCloseTo(10, 9);
    expect(byName('Water (test)').unit).toBe('m3');
    expect(byName('Skilled labor (test)').totalQuantity).toBeCloseTo(60, 9);
    expect(byName('Unskilled labor (test)').totalQuantity).toBeCloseTo(145, 9);
    expect(byName('Survey personnel (test)').totalQuantity).toBeCloseTo(10, 9);
    expect(byName('Excavator (test)').totalQuantity).toBeCloseTo(20, 9);
    expect(byName('Concrete mixer (test)').totalQuantity).toBeCloseTo(20, 9);
    expect(byName('Haul truck (test)').totalQuantity).toBeCloseTo(40, 9);
    expect(byName('Waste (test)').totalQuantity).toBeCloseTo(5, 9);
    expect(byName('Geotextile (test)').totalQuantity).toBeCloseTo(100, 9);

    const cement = byName('Cement (test)');
    expect(cement.itemIds).toEqual(expect.arrayContaining(['boq-base', 'boq-conc', 'boq-drain']));
    expect(cement.contributions).toHaveLength(3);
    expect(cement.contributions.map((c) => c.code).sort()).toEqual(['DR-PIPE', 'PV-BASE', 'ST-CONC']);
    const baseContribution = cement.contributions.find((c) => c.itemId === 'boq-base')!;
    expect(baseContribution.componentId).toBe('b-cement');
    expect(baseContribution.componentQuantityPerUnit).toBe(0.1);
    expect(baseContribution.quantity).toBeCloseTo(10, 9);
    expect(baseContribution.cost).toBeCloseTo(100 * 0.1 * 9000, 9);
    expect(baseContribution).toBeTruthy();
    expect(baseContribution.estimateStatus).toBe('ok');
    // Categories are grouped and totals are sums of resource totals.
    const categories = agg.byCategory.map((c) => c.category);
    expect(categories).toEqual(expect.arrayContaining(['cement', 'sand', 'aggregate', 'steel', 'asphalt', 'fuel', 'water', 'skilled-labor', 'unskilled-labor', 'survey-personnel', 'equipment', 'truck-hauling', 'other-material']));
    expect(agg.byCategory.reduce((s, c) => s + c.totalCost, 0)).toBeCloseTo(agg.resources.reduce((s, r) => s + r.totalCost, 0), 6);
  });

  it('detects incompatible units and missing resource definitions with warnings', () => {
    const cement = byName('Cement (test)');
    const bad = cement.contributions.find((c) => c.itemId === 'boq-drain')!;
    expect(bad.status).toBe('incompatible-unit');
    expect(bad.quantity).toBeNull();
    expect(bad.warning).toMatch(/unit mismatch/i);
    expect(agg.incompatibleCount).toBe(1);
    expect(agg.warnings.some((w) => w.kind === 'incompatible-unit' && w.itemId === 'boq-drain')).toBe(true);
    expect(cement.warnings).toHaveLength(1);
    // Incompatible contribution is excluded from quantity totals and costs.
    expect(cement.totalQuantity).toBeCloseTo(25, 9);

    expect(agg.missingDefinitionCount).toBe(2);
    const waste = byName('Waste (test)');
    expect(waste.source).toBe('unmapped');
    expect(waste.category).toBe('other-material');
    expect(waste.unit).toBe('m3');
    const geo = byName('Geotextile (test)');
    expect(geo.source).toBe('unmapped');
    expect(geo.category).toBe('other-material');
    expect(geo.unit).toBe('m2');
    expect(agg.warnings.filter((w) => w.kind === 'missing-resource-definition')).toHaveLength(2);
  });

  it('prevents duplicate aggregation when a BOQ item appears more than once', () => {
    const duplicated = aggregateResources([...fx.boq, fx.boq[0]], fx.costing, fx.planning);
    expect(duplicated.resources.find((r) => r.name === 'Cement (test)')!.totalQuantity).toBeCloseTo(25, 9);
    expect(duplicated.resources.find((r) => r.name === 'Sand (test)')!.totalQuantity).toBeCloseTo(65, 9);
    expect(duplicated.totalCost).toBeCloseTo(agg.totalCost, 6);
    expect(duplicated.warnings.some((w) => w.kind === 'duplicate-boq-item' && w.itemId === 'boq-base')).toBe(true);
  });

  it('applies manual adjustments with reasons, computes availability shortages and validates inputs', () => {
    const cementId = byName('Cement (test)').resourceId;
    const missingReason = saveResourceAdjustment(fx.planning, { id: 'adj-bad', resourceId: cementId, quantity: 2, reason: ' ', createdAt: '' });
    expect(missingReason.ok).toBe(false);
    expect(missingReason.error).toMatch(/reason/i);
    expect(saveResourceAdjustment(fx.planning, { id: 'adj-bad2', resourceId: cementId, quantity: 0, reason: 'Zero', createdAt: '' }).ok).toBe(false);

    const saved = saveResourceAdjustment(fx.planning, { id: 'adj-1', resourceId: cementId, quantity: 10, reason: 'Site wastage allowance entered manually (test)', createdAt: '' });
    expect(saved.ok).toBe(true);
    const adjusted = aggregateResources(fx.boq, fx.costing, saved.state);
    const cement = adjusted.resources.find((r) => r.name === 'Cement (test)')!;
    expect(cement.rawQuantity).toBeCloseTo(25, 9);
    expect(cement.adjustmentQuantity).toBeCloseTo(10, 9);
    expect(cement.totalQuantity).toBeCloseTo(35, 9);
    expect(cement.adjustments).toHaveLength(1);
    expect(cement.adjustments[0].reason).toMatch(/wastage/i);
    // Adjustment cost total does not include unpriced adjustment; it remains based on the costed snapshot.
    expect(cement.totalCost).toBeCloseTo(byName('Cement (test)').totalCost, 6);
    const removed = aggregateResources(fx.boq, fx.costing, deleteResourceAdjustment(saved.state, 'adj-1'));
    expect(removed.resources.find((r) => r.name === 'Cement (test)')!.totalQuantity).toBeCloseTo(25, 9);

    expect(aggregateResources(fx.boq, fx.costing, fx.planning).resources.find((r) => r.name === 'Cement (test)')!.shortage).toBeNull();
    const avail = setResourceAvailability(saved.state, cementId, 30, 'Test stockyard count');
    expect(avail.ok).toBe(true);
    const short = aggregateResources(fx.boq, fx.costing, avail.state);
    const cementShort = short.resources.find((r) => r.name === 'Cement (test)')!;
    expect(cementShort.availableQuantity).toBe(30);
    expect(cementShort.shortage).toBeCloseTo(5, 9);
    expect(short.warnings.some((w) => w.kind === 'resource-shortage' && w.resourceId === cementId)).toBe(true);
    const enough = aggregateResources(fx.boq, fx.costing, setResourceAvailability(saved.state, cementId, 40).state);
    expect(enough.resources.find((r) => r.name === 'Cement (test)')!.shortage).toBe(0);
    const cleared = aggregateResources(fx.boq, fx.costing, setResourceAvailability(saved.state, cementId, null).state);
    expect(cleared.resources.find((r) => r.name === 'Cement (test)')!.availableQuantity).toBeNull();
    expect(cleared.resources.find((r) => r.name === 'Cement (test)')!.shortage).toBeNull();
    expect(setResourceAvailability(saved.state, cementId, -1).ok).toBe(false);
  });
});

describe('Planning — working calendar, productivity, WBS and schedule', () => {
  const fx = buildFixture();
  const cal = fx.planning.schedule.calendar;

  it('handles weekends, holidays and working-day arithmetic', () => {
    expect(isWorkingDay('2026-01-05', cal)).toBe(true);
    expect(isWorkingDay('2026-01-10', cal)).toBe(false); // Saturday
    expect(isWorkingDay('2026-01-11', cal)).toBe(false); // Sunday
    expect(isWorkingDay('2026-01-12', cal)).toBe(false); // holiday
    expect(nextWorkingDate('2026-01-10', cal)).toBe('2026-01-13');
    expect(nextWorkingDate('2026-01-12', cal)).toBe('2026-01-13');
    expect(addWorkingDays('2026-01-09', 1, cal)).toBe('2026-01-13');
    expect(addWorkingDays('2026-01-05', -1, cal)).toBe('2026-01-02');
    expect(addCalendarDays('2026-01-31', 1)).toBe('2026-02-01');
    expect(nextWorkingDate('2026-01-05', { workDays: [], holidays: [] })).toBeNull();
    expect(addWorkingDays('2026-01-05', 1, { workDays: [], holidays: [] })).toBeNull();
  });

  it('validates schedule calendar settings and rejects empty working weeks or invalid dates', () => {
    expect(updateScheduleSettings(fx.planning, { projectStartDate: '2026-02-30' }).ok).toBe(false);
    expect(updateScheduleSettings(fx.planning, { calendar: { workDays: [] } }).ok).toBe(false);
    expect(updateScheduleSettings(fx.planning, { calendar: { workDays: [0, 8] } }).ok).toBe(false);
    expect(updateScheduleSettings(fx.planning, { calendar: { holidays: ['not-a-date'] } }).ok).toBe(false);
    const res = updateScheduleSettings(fx.planning, { calendar: { holidays: ['2026-01-12', '2026-01-12', '2026-03-02'] } });
    expect(res.ok).toBe(true);
    expect(res.state.schedule.calendar.workDays).toEqual([1, 2, 3, 4, 5]);
    expect(res.state.schedule.calendar.holidays).toEqual(['2026-01-12', '2026-03-02']);
  });

  it('validates WBS activities, dependencies, cycles and duplicate prevention', () => {
    expect(validateActivity(activities[0], fx.planning)).toEqual([]);
    expect(validateActivity({ ...activities[0], id: 'bad', code: ' ', name: 'No code' }, fx.planning).length).toBeGreaterThan(0);
    expect(validateActivity({ ...activities[0], id: 'bad2', code: 'SP-01', name: 'Duplicate code' }, fx.planning).join(' ')).toMatch(/already exists/i);
    expect(validateActivity({ ...activities[0], id: 'bad3', code: 'NEW-1', crews: 0 }, fx.planning).join(' ')).toMatch(/crews/i);
    expect(validateActivity({ ...activities[0], id: 'bad4', code: 'NEW-2', productivityId: 'missing' }, fx.planning).join(' ')).toMatch(/does not exist/i);
    expect(saveActivity(fx.planning, { ...activities[0], id: 'bad5', code: 'NEW-3', quantity: -5 }).ok).toBe(false);
    expect(saveActivity(fx.planning, { ...activities[0], id: 'new-act', code: 'CUSTOM-01', name: 'Custom activity', phase: 'Custom phase', boqItemIds: ['boq-base', 'boq-base'] }).ok).toBe(false);
    const added = saveActivity(fx.planning, activity({ id: 'new-act', code: 'CUSTOM-01', name: 'Custom activity', phase: 'Custom phase', boqItemIds: ['boq-base'] }));
    expect(added.ok).toBe(true);
    expect(added.state.activities.find((a) => a.id === 'new-act')!.boqItemIds).toEqual(['boq-base']);

    const self = saveDependency(fx.planning, { id: 'dep-self', predecessorId: 'act-a', successorId: 'act-a', type: 'FS' });
    expect(self.ok).toBe(false);
    const duplicate = saveDependency(fx.planning, { id: 'dep-dup', predecessorId: 'act-a', successorId: 'act-b', type: 'FS' });
    expect(duplicate.ok).toBe(false);
    expect(duplicate.error).toMatch(/already exists/i);
    const cycle = saveDependency(fx.planning, { id: 'dep-cycle', predecessorId: 'act-g', successorId: 'act-a', type: 'FS' });
    expect(cycle.ok).toBe(false);
    expect(cycle.error).toMatch(/cycle/i);
    expect(validateDependency(fx.planning, { id: 'dep-bad', predecessorId: 'missing', successorId: 'act-a', type: 'FS' }).length).toBeGreaterThan(0);
    const removed = fx.planning.dependencies.filter((d) => d.id !== 'dep-act-a-act-b');
    expect(removed).toHaveLength(fx.planning.dependencies.length - 1);
  });

  it('calculates durations, early/late dates, total float, critical path and project completion', () => {
    const sched = calculateSchedule(fx.planning);
    expect(sched.ok).toBe(true);
    expect(sched.warnings).toEqual([]);
    const by = (code: string) => sched.activities.find((a) => a.code === code)!;
    expect(by('SP-01').durationDays).toBeCloseTo(2.5, 9);
    expect(by('SP-01').workingDays).toBe(3);
    expect(by('SP-01').earlyStart).toBe('2026-01-05');
    expect(by('SP-01').earlyFinish).toBe('2026-01-07');
    // Earthworks starts after site preparation and skips the 12 January holiday.
    expect(by('EW-01').earlyStart).toBe('2026-01-08');
    expect(by('EW-01').earlyFinish).toBe('2026-01-13');
    expect(by('DR-01').earlyStart).toBe('2026-01-14');
    expect(by('DR-01').earlyFinish).toBe('2026-01-20');
    expect(by('FN-01').durationDays).toBeCloseTo(4, 9);
    expect(by('FN-01').earlyStart).toBe('2026-01-14');
    expect(by('FN-01').earlyFinish).toBe('2026-01-19');
    expect(by('ST-01').earlyStart).toBe('2026-01-20');
    expect(by('ST-01').earlyFinish).toBe('2026-02-02');
    expect(by('PV-01').earlyStart).toBe('2026-01-21');
    expect(by('PV-01').earlyFinish).toBe('2026-02-03');
    expect(by('FI-01').earlyStart).toBe('2026-02-04');
    expect(by('FI-01').earlyFinish).toBe('2026-02-09');
    expect(sched.projectStartDate).toBe('2026-01-05');
    expect(sched.projectFinishDate).toBe('2026-02-09');
    expect(sched.projectWorkingDays).toBe(25);

    expect(by('SP-01').lateStart).toBe('2026-01-05');
    expect(by('SP-01').lateFinish).toBe('2026-01-07');
    expect(by('EW-01').lateFinish).toBe('2026-01-13');
    expect(by('FN-01').lateStart).toBe('2026-01-15');
    expect(by('FN-01').lateFinish).toBe('2026-01-20');
    expect(by('FN-01').totalFloat).toBe(1);
    expect(by('FN-01').critical).toBe(false);
    expect(by('ST-01').lateStart).toBe('2026-01-21');
    expect(by('ST-01').lateFinish).toBe('2026-02-03');
    expect(by('ST-01').totalFloat).toBe(1);
    expect(by('ST-01').critical).toBe(false);
    expect(sched.criticalActivityIds).toEqual(['act-a', 'act-b', 'act-c', 'act-f', 'act-g']);
    for (const code of ['SP-01', 'EW-01', 'DR-01', 'PV-01', 'FI-01']) {
      expect(by(code).totalFloat).toBe(0);
      expect(by(code).critical).toBe(true);
    }
    expect(by('SP-01').responsibleTeam).toBe('Survey and site team');
    expect(by('ST-01').progressPct).toBe(20);
  });

  it('reports missing productivity and unscheduled successors instead of inventing durations', () => {
    const noProd = saveActivity(fx.planning, { ...activities[6], productivityId: null });
    expect(noProd.ok).toBe(true);
    const sched = calculateSchedule(noProd.state);
    expect(sched.ok).toBe(false);
    expect(sched.warnings.some((w) => w.kind === 'missing-productivity' && w.activityId === 'act-g')).toBe(true);
    const g = sched.activities.find((a) => a.code === 'FI-01')!;
    expect(g.durationDays).toBeNull();
    expect(g.earlyStart).toBeNull();
    expect(g.earlyFinish).toBeNull();
    expect(g.critical).toBe(false);
    // The rest of the network still schedules; project finishes at the last schedulable activity.
    expect(sched.projectFinishDate).toBe('2026-02-03');
    expect(sched.activities.find((a) => a.code === 'PV-01')!.critical).toBe(true);
    expect(noProd.state.productivity).toHaveLength(productivity.length);
  });

  it('handles dependency cycles in stored data defensively and returns empty schedule with no activities', () => {
    const cyclic: PlanningState = { ...clonePlanning(fx.planning), dependencies: [...fx.planning.dependencies, { id: 'dep-bad-cycle', predecessorId: 'act-g', successorId: 'act-a', type: 'FS' }] };
    const sched = calculateSchedule(cyclic);
    expect(sched.ok).toBe(false);
    expect(sched.warnings.some((w) => w.kind === 'dependency-cycle')).toBe(true);
    expect(sched.projectFinishDate).toBeNull();
    expect(sched.activities.every((a) => a.earlyStart === null)).toBe(true);

    const empty = calculateSchedule(createEmptyPlanning());
    expect(empty.ok).toBe(false);
    expect(empty.activities).toEqual([]);
    expect(empty.warnings.some((w) => w.kind === 'no-activities')).toBe(true);
  });
});

describe('Planning — cash flow, budget allocation and procurement forecast', () => {
  const fx = buildFixture();
  const summary = calculateCostSummary(fx.boq, fx.costing);
  const flow = calculateCashFlow(fx.boq, fx.costing, fx.planning, aggregateResources(fx.boq, fx.costing, fx.planning), calculateSchedule(fx.planning));

  it('allocates direct cost to linked activities and keeps planned values separate from actuals', () => {
    expect(summary.complete).toBe(true);
    expect(flow.allocationMethod).toBe('direct-cost');
    expect(flow.grandTotal).toBeCloseTo(summary.grandTotal, 6);
    expect(flow.directCostSubtotal).toBeCloseTo(summary.directSubtotal, 6);
    // Direct-cost allocation assigns rated direct costs to linked activities; overhead, profit, contingency and tax stay unallocated.
    expect(flow.totalAllocated).toBeCloseTo(summary.directSubtotal, 6);
    expect(flow.unallocatedBudget).toBeCloseTo(summary.grandTotal - summary.directSubtotal, 6);
    expect(flow.unscheduledAllocation).toBe(0);
    expect(flow.plannedExpenditureTotal).toBeCloseTo(summary.directSubtotal, 6);
    expect(flow.plannedCertificatesTotal).toBeCloseTo(summary.directSubtotal * 0.9, 6);
    expect(flow.retentionTotal).toBeCloseTo(summary.directSubtotal * 0.1, 6);
    expect(flow.paymentRetentionPct).toBe(10);
    expect(flow.actualExpenditureTotal).toBe(0);
    expect(flow.certifiedPaymentsTotal).toBe(0);
    expect(flow.remainingBudget).toBeCloseTo(summary.grandTotal, 6);
    expect(flow.budgetUtilizationPct).toBe(0);
    expect(flow.plannedUtilizationPct).toBeCloseTo((summary.directSubtotal / summary.grandTotal) * 100, 6);
    expect(flow.monthly.map((m) => m.month)).toEqual(['2026-01', '2026-02']);
    expect(flow.monthly.reduce((s, m) => s + m.plannedExpenditure, 0)).toBeCloseTo(summary.directSubtotal, 6);
    expect(flow.monthly[flow.monthly.length - 1].cumulativePlannedExpenditure).toBeCloseTo(summary.directSubtotal, 6);
    expect(flow.monthly[flow.monthly.length - 1].cumulativePlannedCertificates).toBeCloseTo(flow.plannedCertificatesTotal, 6);
    expect(flow.monthly.reduce((s, m) => s + m.actualExpenditure, 0)).toBe(0);
    expect(flow.monthly.reduce((s, m) => s + m.certifiedPayments, 0)).toBe(0);
    expect(flow.warnings).toEqual([]);

    const alloc = (code: string) => flow.activityAllocations.find((a) => a.code === code)!;
    const rowTotal = (id: string) => summary.rows.find((r) => r.itemId === id)!.total!;
    expect(alloc('DR-01').allocatedCost).toBeCloseTo(rowTotal('boq-drain'), 6);
    expect(alloc('ST-01').allocatedCost).toBeCloseTo(rowTotal('boq-conc'), 6);
    expect(alloc('PV-01').allocatedCost).toBeCloseTo(rowTotal('boq-base'), 6);
    expect(alloc('EW-01').allocatedCost).toBe(0);
    expect(alloc('PV-01').directCost).toBeCloseTo(rowTotal('boq-base'), 6);
    expect(alloc('PV-01').critical).toBe(true);
    expect(alloc('FN-01').critical).toBe(false);
    expect(alloc('EW-01').progressStatus).toBe('in-progress');
    expect(alloc('PV-01').monthly.reduce((s, m) => s + m.amount, 0)).toBeCloseTo(rowTotal('boq-base'), 6);
  });

  it('spreads resource procurement forecasts across linked activity working dates', () => {
    const cement = flow.procurementForecast.find((f) => f.name === 'Cement (test)')!;
    expect(cement.unit).toBe('t');
    expect(cement.totalQuantity).toBeCloseTo(25, 9);
    const jan = cement.monthly.find((m) => m.month === '2026-01')!.quantity;
    const feb = cement.monthly.find((m) => m.month === '2026-02')!.quantity;
    // Conc (15 t) over ST-01 (9 Jan working days, 1 Feb) + base (10 t) over PV-01 (8 Jan, 2 Feb).
    expect(jan).toBeCloseTo(13.5 + 8, 9);
    expect(feb).toBeCloseTo(1.5 + 2, 9);
    const truck = flow.procurementForecast.find((f) => f.name === 'Haul truck (test)')!;
    expect(truck.totalQuantity).toBeCloseTo(40, 9);
    expect(truck.monthly.reduce((s, m) => s + m.quantity, 0)).toBeCloseTo(40, 6);
    expect(cement.monthly.reduce((s, m) => s + m.quantity, 0)).toBeCloseTo(25, 6);
  });

  it('records actual expenditure and certified payments separately and reconciles remaining budget', () => {
    let p = fx.planning;
    let r = saveActualExpenditure(p, { id: 'actual-1', date: '2026-01-20', activityId: 'act-b', amount: 100000, description: 'Test equipment invoice' });
    expect(r.ok).toBe(true);
    r = saveActualExpenditure(r.state, { id: 'actual-2', date: '2026-02-05', activityId: 'act-e', amount: 50000, description: 'Test concrete supplier invoice' });
    expect(r.ok).toBe(true);
    r = savePaymentCertificate(r.state, { id: 'cert-1', date: '2026-01-31', certificateNo: 'IPC-01', certifiedAmount: 80000, notes: 'Test certificate one' });
    expect(r.ok).toBe(true);
    r = savePaymentCertificate(r.state, { id: 'cert-2', date: '2026-02-10', certificateNo: 'IPC-02', certifiedAmount: 30000, notes: 'Test certificate two' });
    expect(r.ok).toBe(true);
    p = r.state;
    expect(saveActualExpenditure(p, { id: 'bad-actual', date: 'bad', activityId: null, amount: 10, description: 'Bad date' }).ok).toBe(false);
    expect(saveActualExpenditure(p, { id: 'bad-actual2', date: '2026-01-20', activityId: 'missing', amount: 10, description: 'Unknown activity' }).ok).toBe(false);
    expect(savePaymentCertificate(p, { id: 'bad-cert', date: '2026-01-31', certificateNo: 'ipc-01', certifiedAmount: 10, notes: 'Duplicate number' }).ok).toBe(false);
    expect(validatePaymentCertificate(p, { id: 'bad-cert2', date: '2026-01-31', certificateNo: 'IPC-03', certifiedAmount: -1, notes: '' }).length).toBeGreaterThan(0);

    const f = calculateCashFlow(fx.boq, fx.costing, p);
    expect(f.actualExpenditureTotal).toBe(150000);
    expect(f.certifiedPaymentsTotal).toBe(110000);
    expect(f.plannedExpenditureTotal).toBeCloseTo(summary.directSubtotal, 6);
    expect(f.plannedCertificatesTotal).toBeCloseTo(summary.directSubtotal * 0.9, 6);
    expect(f.remainingBudget).toBeCloseTo(summary.grandTotal - 150000, 6);
    expect(f.budgetUtilizationPct).toBeCloseTo((150000 / summary.grandTotal) * 100, 6);
    const jan = f.monthly.find((m) => m.month === '2026-01')!;
    const feb = f.monthly.find((m) => m.month === '2026-02')!;
    expect(jan.actualExpenditure).toBe(100000);
    expect(jan.certifiedPayments).toBe(80000);
    expect(jan.cumulativeActualExpenditure).toBe(100000);
    expect(jan.cumulativeCertifiedPayments).toBe(80000);
    expect(feb.actualExpenditure).toBe(50000);
    expect(feb.certifiedPayments).toBe(30000);
    expect(feb.cumulativeActualExpenditure).toBe(150000);
    expect(feb.cumulativeCertifiedPayments).toBe(110000);
    expect(feb.cumulativePlannedExpenditure).toBeCloseTo(summary.directSubtotal, 6);
    expect(feb.retentionHeld).toBeCloseTo(summary.directSubtotal * 0.1, 6);
  });

  it('supports configurable allocation methods and retention', () => {
    const directRow = (id: string) => summary.rows.find((r) => r.itemId === id)!.total!;
    const proportional = updateCashFlowSettings(fx.planning, { allocationMethod: 'grand-total-proportional' });
    expect(proportional.ok).toBe(true);
    const fp = calculateCashFlow(fx.boq, fx.costing, proportional.state);
    expect(fp.allocationMethod).toBe('grand-total-proportional');
    expect(fp.totalAllocated).toBeCloseTo(summary.grandTotal, 6);
    expect(fp.unallocatedBudget).toBeCloseTo(0, 6);
    expect(fp.activityAllocations.find((a) => a.code === 'PV-01')!.allocatedCost).toBeCloseTo((summary.grandTotal * directRow('boq-base')) / summary.directSubtotal, 6);
    expect(fp.activityAllocations.find((a) => a.code === 'DR-01')!.allocatedCost).toBeCloseTo((summary.grandTotal * directRow('boq-drain')) / summary.directSubtotal, 6);
    expect(fp.plannedExpenditureTotal).toBeCloseTo(summary.grandTotal, 6);

    const duration = updateCashFlowSettings(fx.planning, { allocationMethod: 'duration-equal', paymentRetentionPct: 0 });
    expect(duration.ok).toBe(true);
    const fd = calculateCashFlow(fx.boq, fx.costing, duration.state);
    expect(fd.allocationMethod).toBe('duration-equal');
    expect(fd.paymentRetentionPct).toBe(0);
    expect(fd.totalAllocated).toBeCloseTo(summary.grandTotal, 6);
    expect(fd.plannedCertificatesTotal).toBeCloseTo(fd.plannedExpenditureTotal, 6);
    expect(fd.retentionTotal).toBeCloseTo(0, 6);
    expect(fd.activityAllocations.find((a) => a.code === 'FN-01')!.allocatedCost).toBeCloseTo((summary.grandTotal * 4) / 39, 6);
    expect(fd.activityAllocations.find((a) => a.code === 'EW-01')!.allocatedCost).toBeCloseTo((summary.grandTotal * 3) / 39, 6);
    expect(fd.activityAllocations.reduce((s, a) => s + a.allocatedCost, 0)).toBeCloseTo(summary.grandTotal, 6);

    expect(updateCashFlowSettings(fx.planning, { paymentRetentionPct: 101 }).ok).toBe(false);
    expect(updateCashFlowSettings(fx.planning, { allocationMethod: 'bad' as never }).ok).toBe(false);
  });

  it('reports unscheduled allocations when the calendar is invalid instead of forecasting them', () => {
    const broken = clonePlanning(fx.planning);
    broken.schedule.calendar.workDays = [];
    const f = calculateCashFlow(fx.boq, fx.costing, broken);
    expect(f.unscheduledAllocation).toBeCloseTo(summary.directSubtotal, 6);
    expect(f.plannedExpenditureTotal).toBe(0);
    expect(f.monthly).toEqual([]);
    expect(f.procurementForecast).toEqual([]);
    expect(f.warnings.some((w) => w.kind === 'unscheduled-allocation')).toBe(true);
    expect(f.warnings.some((w) => w.kind === 'invalid-calendar')).toBe(false); // schedule warning stays in schedule result
  });
});

describe('Planning — native persistence, cloning and migration to schema v12', () => {
  const fx = buildFixture();

  it('round-trips planning, cost estimates and rate snapshots through schema v12', () => {
    expect(NATIVE_VERSION).toBe(13);
    const doc = new DrawingDocument({ name: 'Planning round-trip', units: 'm', boq: fx.boq, costing: fx.costing, planning: fx.planning });
    const raw = serializeDocument(doc);
    expect(raw.version).toBe(13);
    expect(raw.planning?.activities).toHaveLength(7);
    expect(raw.planning?.dependencies).toHaveLength(8);
    expect(raw.planning?.productivity).toHaveLength(7);
    expect(raw.planning?.resourceDefinitions).toHaveLength(13);
    expect(raw.costing?.rateLibrary).toHaveLength(1);
    expect(raw.costing?.estimates).toHaveLength(3);
    const { doc: loaded, warnings } = parseNativeJson(JSON.stringify(raw));
    expect(warnings).toEqual([]);
    expect(loaded.state.planning).toEqual(doc.state.planning);
    expect(loaded.state.costing).toEqual(doc.state.costing);
    expect(loaded.state.boq).toEqual(doc.state.boq);
    expect(loaded.state.costing.estimates[0].components).toHaveLength(baseComponents.length);
    const agg = aggregateResources(loaded.state.boq, loaded.state.costing, loaded.state.planning);
    expect(agg.resources.find((r) => r.name === 'Cement (test)')!.totalQuantity).toBeCloseTo(25, 9);
    expect(calculateSchedule(loaded.state.planning).projectFinishDate).toBe('2026-02-09');
    const flow = calculateCashFlow(loaded.state.boq, loaded.state.costing, loaded.state.planning);
    expect(flow.grandTotal).toBeCloseTo(calculateCostSummary(loaded.state.boq, loaded.state.costing).grandTotal, 6);
  });

  it('clones planning deeply so callers cannot mutate document state', () => {
    const doc = new DrawingDocument({ name: 'Clone test', units: 'm', boq: fx.boq, costing: fx.costing, planning: fx.planning });
    const copy = clonePlanning(doc.state.planning);
    copy.activities[0].boqItemIds.push('injected');
    copy.activities[0].name = 'Changed';
    copy.dependencies[0].predecessorId = 'changed';
    copy.schedule.calendar.workDays.push(6);
    copy.schedule.calendar.holidays.push('2026-12-25');
    copy.cashFlow.paymentRetentionPct = 99;
    copy.resourceDefinitions[0].unit = 'kg';
    copy.productivity[0].value = 999999;
    copy.actualExpenditures.push({ id: 'x', date: '2026-01-01', activityId: null, amount: 1, description: 'x' });
    copy.paymentCertificates.push({ id: 'x', date: '2026-01-01', certificateNo: 'X', certifiedAmount: 1, notes: '' });
    expect(doc.state.planning.activities[0].name).toBe('Site preparation');
    expect(doc.state.planning.activities[0].boqItemIds).toEqual([]);
    expect(doc.state.planning.dependencies[0].predecessorId).toBe('act-a');
    expect(doc.state.planning.schedule.calendar.workDays).toEqual([1, 2, 3, 4, 5]);
    expect(doc.state.planning.schedule.calendar.holidays).toEqual(['2026-01-12']);
    expect(doc.state.planning.cashFlow.paymentRetentionPct).toBe(10);
    expect(doc.state.planning.resourceDefinitions[0].unit).toBe('t');
    expect(doc.state.planning.productivity[0].value).toBe(200);
    expect(doc.state.planning.actualExpenditures).toEqual([]);
    expect(doc.state.planning.paymentCertificates).toEqual([]);
  });

  it('migrates a v10 drawing to v12 with default planning and preserved estimates, BOQ and rate snapshots', () => {
    const doc = new DrawingDocument({ name: 'v10 source', units: 'm', boq: fx.boq, costing: fx.costing, planning: fx.planning });
    const raw = serializeDocument(doc);
    const v10 = { ...raw, version: 10, planning: undefined };
    const mig = migrateNative(v10 as any, 10);
    expect(mig.migrated).toBe(true);
    expect(mig.raw.version).toBe(13);
    const parsed = parseNativeJson(JSON.stringify(v10));
    expect(parsed.warnings.some((w) => /migrated from v10 to v12/i.test(w))).toBe(true);
    const planning = parsed.doc.state.planning;
    expect(planning.activities).toEqual([]);
    expect(planning.dependencies).toEqual([]);
    expect(planning.productivity).toEqual([]);
    expect(planning.resourceDefinitions).toEqual([]);
    expect(planning.adjustments).toEqual([]);
    expect(planning.resourceAvailability).toEqual([]);
    expect(planning.actualExpenditures).toEqual([]);
    expect(planning.paymentCertificates).toEqual([]);
    expect(planning.schedule.calendar.workDays).toEqual([1, 2, 3, 4, 5]);
    expect(planning.schedule.calendar.holidays).toEqual([]);
    expect(planning.cashFlow).toEqual({ allocationMethod: 'direct-cost', paymentRetentionPct: 0 });
    expect(parsed.doc.state.boq).toEqual(doc.state.boq);
    expect(parsed.doc.state.costing).toEqual(doc.state.costing);
    expect(parsed.doc.state.costing.estimates[1].components).toEqual(doc.state.costing.estimates[1].components);
    expect(parsed.doc.state.costing.rateLibrary).toHaveLength(1);
  });

  it('sanitizes invalid planning data with warnings and preserves valid entries', () => {
    const warnings: string[] = [];
    const raw = {
      resourceDefinitions: [definitions[0], { ...definitions[0], id: 'def-dup' }, { id: 'bad' }],
      adjustments: [
        { id: 'adj-valid', resourceId: 'defined:def-cement', quantity: 5, reason: 'Valid reason', createdAt: '' },
        { id: 'adj-bad', resourceId: 'x', quantity: 0, reason: '' },
      ],
      resourceAvailability: [
        { resourceId: 'defined:def-cement', availableQuantity: 5, note: 'Valid', updatedAt: '' },
        { resourceId: 'defined:def-sand', availableQuantity: -1, note: 'Bad', updatedAt: '' },
      ],
      productivity: [productivity[0], { ...productivity[0], id: 'p-bad', value: -2 }],
      activities: [activities[0], { ...activities[0], id: 'act-bad', quantity: -1 }],
      dependencies: [
        { id: 'dep-valid', predecessorId: 'act-a', successorId: 'act-b', type: 'FS' },
        { id: 'dep-self', predecessorId: 'x', successorId: 'x', type: 'FS' },
      ],
      schedule: { projectStartDate: '2026-01-05', calendar: { workDays: [1, 2, 3, 4, 5, 5], holidays: ['2026-01-12', 'bad-date'] } },
      cashFlow: { allocationMethod: 'duration-equal', paymentRetentionPct: 5 },
      actualExpenditures: [
        { id: 'a-valid', date: '2026-01-20', activityId: 'act-b', amount: 10, description: 'Valid actual' },
        { id: 'a-bad', date: 'bad', amount: 10, description: 'Bad actual' },
      ],
      paymentCertificates: [
        { id: 'c-valid', date: '2026-01-31', certificateNo: 'IPC-1', certifiedAmount: 50, notes: '' },
        { id: 'c-bad', date: '2026-01-31', certificateNo: 'IPC-2', certifiedAmount: -5, notes: '' },
      ],
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const s = sanitizePlanning(raw, warnings);
    expect(s.resourceDefinitions).toHaveLength(1);
    expect(s.resourceDefinitions[0].id).toBe('def-cement');
    expect(s.adjustments).toHaveLength(1);
    expect(s.resourceAvailability).toHaveLength(1);
    expect(s.productivity).toHaveLength(1);
    expect(s.activities).toHaveLength(1);
    expect(s.dependencies).toHaveLength(1);
    expect(s.schedule.projectStartDate).toBe('2026-01-05');
    expect(s.schedule.calendar.workDays).toEqual([1, 2, 3, 4, 5]);
    expect(s.schedule.calendar.holidays).toEqual(['2026-01-12']);
    expect(s.cashFlow).toEqual({ allocationMethod: 'duration-equal', paymentRetentionPct: 5 });
    expect(s.actualExpenditures).toHaveLength(1);
    expect(s.paymentCertificates).toHaveLength(1);
    expect(s.updatedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(warnings.length).toBeGreaterThanOrEqual(9);

    const extra: string[] = [];
    const empty = sanitizePlanning(undefined, extra);
    expect(extra).toEqual([]);
    expect(empty.activities).toEqual([]);
    expect(empty.schedule.calendar.workDays).toEqual([1, 2, 3, 4, 5]);
    expect(empty.cashFlow).toEqual({ allocationMethod: 'direct-cost', paymentRetentionPct: 0 });
    const badWarnings: string[] = [];
    expect(sanitizePlanning('not-an-object', badWarnings).activities).toEqual([]);
    expect(badWarnings).toHaveLength(1);
    const invalidFields: string[] = [];
    const fallback = sanitizePlanning({ activities: [{ id: 'x', name: 'Bad crews', quantity: 10, crews: 0, progressStatus: 'bad', progressPct: 500 }], schedule: { projectStartDate: 'bad', calendar: { workDays: [], holidays: 'bad' } }, cashFlow: { allocationMethod: 'bad', paymentRetentionPct: 150 } }, invalidFields);
    expect(fallback.activities).toHaveLength(1);
    expect(fallback.activities[0].crews).toBe(1);
    expect(fallback.activities[0].progressStatus).toBe('not-started');
    expect(fallback.activities[0].progressPct).toBe(0);
    expect(fallback.schedule.calendar.workDays).toEqual([1, 2, 3, 4, 5]);
    expect(fallback.schedule.calendar.holidays).toEqual([]);
    expect(fallback.cashFlow).toEqual({ allocationMethod: 'direct-cost', paymentRetentionPct: 0 });
    expect(invalidFields.length).toBeGreaterThan(0);
  });
});

describe('Planning — engine integration and undo/redo', () => {
  it('exposes planning calculations, mutations, validation and undo/redo through the engine', () => {
    const fx = buildFixture();
    const summary = calculateCostSummary(fx.boq, fx.costing);
    const engine = new DrawingEngine();
    engine.newDrawing();
    engine.doc.setBoq(fx.boq);
    engine.doc.setCosting(fx.costing);
    engine.doc.setPlanning(fx.planning);

    expect(engine.getResourceSummary()!.resources.find((r) => r.name === 'Cement (test)')!.totalQuantity).toBeCloseTo(25, 9);
    expect(engine.getScheduleResult()!.projectFinishDate).toBe('2026-02-09');
    expect(engine.getCashFlowResult()!.grandTotal).toBeCloseTo(summary.grandTotal, 6);

    const before = engine.doc.state.planning;
    expect(engine.setCashFlowSettings({ allocationMethod: 'duration-equal' }).ok).toBe(true);
    expect(engine.getCashFlowResult()!.allocationMethod).toBe('duration-equal');
    engine.undo();
    expect(engine.getCashFlowResult()!.allocationMethod).toBe('direct-cost');
    expect(engine.doc.state.planning.cashFlow).toEqual(before.cashFlow);
    engine.redo();
    expect(engine.getCashFlowResult()!.allocationMethod).toBe('duration-equal');

    const customProductivity = { id: 'prod-custom', name: 'Custom activity (test)', applicableActivity: 'Custom phase', value: 10, unit: 'm2/crew-day', source: 'Test source', assumptions: 'Test assumption only.' };
    expect(engine.saveProductivity(customProductivity).ok).toBe(true);
    expect(engine.doc.state.planning.productivity.some((p) => p.id === 'prod-custom')).toBe(true);
    engine.undo();
    expect(engine.doc.state.planning.productivity.some((p) => p.id === 'prod-custom')).toBe(false);
    engine.redo();
    expect(engine.doc.state.planning.productivity.some((p) => p.id === 'prod-custom')).toBe(true);

    const custom = activity({ id: 'act-custom', code: 'CU-01', name: 'Custom finish', phase: 'Custom phase', quantity: 50, unit: 'm2', productivityId: 'prod-custom', crews: 1 });
    expect(engine.saveActivity(custom).ok).toBe(true);
    expect(engine.getScheduleResult()!.activities.some((a) => a.code === 'CU-01')).toBe(true);
    engine.undo();
    expect(engine.getScheduleResult()!.activities.some((a) => a.code === 'CU-01')).toBe(false);
    engine.redo();
    expect(engine.getScheduleResult()!.activities.some((a) => a.code === 'CU-01')).toBe(true);

    const cementId = engine.getResourceSummary()!.resources.find((r) => r.name === 'Cement (test)')!.resourceId;
    expect(engine.setResourceAvailability(cementId, 20, 'Test stockyard count').ok).toBe(true);
    expect(engine.getResourceSummary()!.resources.find((r) => r.name === 'Cement (test)')!.shortage).toBeCloseTo(5, 9);
    engine.undo();
    expect(engine.getResourceSummary()!.resources.find((r) => r.name === 'Cement (test)')!.shortage).toBeNull();
    engine.redo();
    expect(engine.getResourceSummary()!.resources.find((r) => r.name === 'Cement (test)')!.shortage).toBeCloseTo(5, 9);

    expect(engine.saveResourceDefinition({ ...definitions[0], id: 'def-copy' }).ok).toBe(false);
    expect(engine.setScheduleSettings({ calendar: { workDays: [] } }).ok).toBe(false);
    expect(engine.saveDependency({ id: '', predecessorId: 'act-g', successorId: 'act-a', type: 'FS' }).ok).toBe(false);
    expect(engine.saveProductivity({ ...customProductivity, id: 'prod-invalid', value: 0 }).ok).toBe(false);
    expect(engine.doc.state.planning.dependencies.some((d) => d.successorId === 'act-a')).toBe(false);
  });
});

describe('Planning — CSV and PDF export integrity', () => {
  function exportFixture() {
    const fx = buildFixture();
    let p = fx.planning;
    const cementId = aggregateResources(fx.boq, fx.costing, p).resources.find((r) => r.name === 'Cement (test)')!.resourceId;
    p = saveResourceAdjustment(p, { id: 'adj-export', resourceId: cementId, quantity: 2, reason: '=SUM(1,1) manual allowance', createdAt: '' }).state;
    p = saveActualExpenditure(p, { id: 'actual-export', date: '2026-01-20', activityId: 'act-b', amount: 100000, description: 'Test invoice' }).state;
    p = savePaymentCertificate(p, { id: 'cert-export', date: '2026-01-31', certificateNo: 'IPC-01', certifiedAmount: 80000, notes: '' }).state;
    p = saveActivity(p, { ...activities[4], name: '=SUM(1,1) <script>alert(1)</script>' }).state;
    const resources = aggregateResources(fx.boq, fx.costing, p);
    const schedule = calculateSchedule(p);
    const cashFlow = calculateCashFlow(fx.boq, fx.costing, p, resources, schedule);
    const costSummary = calculateCostSummary(fx.boq, fx.costing);
    return { fx, planning: p, resources, schedule, cashFlow, costSummary };
  }

  it('resource requirement CSV has totals, BOQ/component drill-down, adjustments, warnings and safe text', () => {
    const { resources } = exportFixture();
    const csv = serializeResourceReportCsv(resources, 'ETB', 2);
    const lines = csv.split('\n');
    expect(lines[0]).toContain('Resource,Category,Unit,Scope,BOQ Code,BOQ Description,Component');
    expect(lines.length).toBeGreaterThan(25);
    expect(csv).toContain('Cement (test),Cement,t,Total');
    expect(csv).toContain('BOQ item,PV-BASE');
    expect(csv).toContain('ST-CONC');
    expect(csv).toContain('b-cement');
    expect(csv).toContain('Component ID');
    expect(csv).toContain('incompatible-unit');
    expect(csv).toContain('missing-definition');
    expect(csv).toContain('manual-adjustment');
    expect(csv).toContain("'=SUM(1,1) manual allowance");
    expect(csv).not.toContain('\n=SUM(1,1)');
    expect(csv).toContain('Warning');
  });

  it('schedule, critical path and budget distribution CSV reports are consistent', () => {
    const { schedule, cashFlow } = exportFixture();
    const scheduleCsv = serializeScheduleCsv(schedule);
    const sLines = scheduleCsv.split('\n');
    expect(sLines[0]).toContain('Early Start,Early Finish,Late Start,Late Finish,Total Float,Critical');
    expect(sLines).toHaveLength(1 + schedule.activities.length);
    expect(scheduleCsv).toContain("'=SUM(1,1) <script>alert(1)</script>");
    expect(scheduleCsv).not.toContain('\n=SUM');
    expect(scheduleCsv).toContain('SP-01,Site preparation');
    expect(scheduleCsv).toContain('2026-02-09');
    expect(scheduleCsv).toContain('Yes');

    const criticalCsv = serializeCriticalPathCsv(schedule);
    const cLines = criticalCsv.split('\n');
    expect(cLines[0]).toBe('Order,Code,Name,Phase,Start Date,Finish Date,Working Days,Duration (days),Total Float,Responsible Team,Progress Status,Progress %');
    expect(cLines).toHaveLength(1 + schedule.criticalActivityIds.length);
    expect(criticalCsv).toContain('SP-01');
    expect(criticalCsv).toContain('PV-01');
    expect(criticalCsv).not.toContain('FN-01');
    expect(criticalCsv).not.toContain('ST-01');

    const budgetCsv = serializeBudgetDistributionCsv(cashFlow);
    expect(budgetCsv).toContain('Section,Code,Name,Phase,Direct Cost,Allocated Cost,Currency');
    expect(budgetCsv).toContain('Activity,PV-01');
    expect(budgetCsv).toContain('Summary,,Grand total budget');
    expect(budgetCsv).toContain('Allocation method: direct-cost');
    expect(budgetCsv).toContain("'=SUM(1,1) <script>alert(1)</script>");
    expect(budgetCsv.split('\n').length).toBe(1 + cashFlow.activityAllocations.length + 6);
  });

  it('monthly cash-flow and procurement CSV reports separate planned, actual and certified values', () => {
    const { cashFlow } = exportFixture();
    const cashCsv = serializeCashFlowCsv(cashFlow);
    const cLines = cashCsv.split('\n');
    expect(cLines[0]).toBe('Section,Month,Planned Expenditure,Cumulative Planned,Planned Payment Certificate,Cumulative Certificates,Retention Held,Actual Expenditure,Cumulative Actual,Certified Payments,Cumulative Certified,Currency');
    expect(cashCsv).toContain('Month,2026-01,');
    expect(cashCsv).toContain('Month,2026-02,');
    expect(cashCsv).toContain('Summary,Planned expenditure total,');
    expect(cashCsv).toContain('Summary,Actual expenditure total,');
    expect(cashCsv).toContain('Summary,Certified payments total,');
    expect(cashCsv).toContain('Summary,Remaining budget,');
    expect(cashCsv).toContain('100000.00');
    expect(cashCsv).toContain('80000.00');
    expect(cashCsv.split('\n')).toHaveLength(1 + cashFlow.monthly.length + 7);

    const procCsv = serializeProcurementCsv(cashFlow);
    expect(procCsv).toContain('Section,Resource,Category,Unit,Month,Quantity');
    expect(procCsv).toContain('Month,Cement (test),Cement,t,2026-01,21.5');
    expect(procCsv).toContain('Month,Cement (test),Cement,t,2026-02,3.5');
    expect(procCsv).toContain('Total,Cement (test),Cement,t,,25');
    expect(procCsv).toContain('Month,Haul truck (test),Trucks and hauling resources,trip,2026-01,');
  });

  it('combined print-ready HTML escapes user text and includes all report sections and notes', () => {
    const { fx, planning, resources, schedule, cashFlow, costSummary } = exportFixture();
    const html = buildPlanningPrintHtml({
      drawingName: 'Road <b>and</b> building (test)',
      projectId: 'proj-1',
      exportedAt: '2026-03-01T00:00:00.000Z',
      resources,
      schedule,
      cashFlow,
      costSummary,
      planning,
    });
    expect(html).toContain('<!doctype html>');
    expect(html).toContain('Resource Requirement Report');
    expect(html).toContain('Resource Drill-Down');
    expect(html).toContain('Construction Schedule Report');
    expect(html).toContain('Critical Path Report');
    expect(html).toContain('Productivity Assumptions');
    expect(html).toContain('Monthly Cash-Flow Report');
    expect(html).toContain('Project Budget Distribution');
    expect(html).toContain('Material and Resource Procurement Forecast');
    expect(html).toContain('Assumptions and Limitations');
    expect(html).toContain(PLANNING_REPORT_NOTES[0]);
    expect(html).toContain('2026-02-09');
    expect(html).toContain('ETB');
    expect(html).toContain('Road &lt;b&gt;and&lt;/b&gt; building (test)');
    expect(html).toContain('=SUM(1,1) &lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toContain('Road <b>and</b>');
    expect(html).toContain('Cement (test)');
    expect(html).toContain('Haul truck (test)');
    expect(html).toContain('Test assumption book A, table 1');
    expect(html).toContain('Actual expenditure recorded');
    expect(html).toContain('Planned payment certificates (net of retention)');
    expect(fx.planning.activities[4].name).toBe('Structural works');
  });
});
