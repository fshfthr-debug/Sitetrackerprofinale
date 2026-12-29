import { describe, it, expect } from 'vitest';
import type { BoqItem } from '../src/engine/core/boq';
import {
  createEmptyCosting,
  setEstimateComponents,
  updateCostSettings,
  type CostingState,
  type RateComponent,
} from '../src/engine/core/costing';
import { createEmptyPlanning, type PlanningState, type WbsActivity } from '../src/engine/core/planning';
import {
  saveActivity,
  saveProductivity,
  updateScheduleSettings,
} from '../src/engine/core/planningState';
import {
  buildProgressSCurve,
  calculateProgressPerformance,
  type ProgressPerformance,
} from '../src/engine/core/progressCalc';
import {
  appendProgressBaseline,
  prepareProgressRecord,
  saveProgressRecord,
} from '../src/engine/core/progressState';
import { createApprovedBaseline } from '../src/engine/core/progressBaseline';
import { createEmptyProgress, type ProgressState } from '../src/engine/core/progress';
import { newId } from '../src/engine/core/ids';

function makeBoqItem(id: string, code: string, unit: string, quantity: number): BoqItem {
  return { id, code, category: 'Test', description: 'Test item', unit, quantity, source: 'test' };
}

function rc(id: string, kind: RateComponent['kind'], name: string, quantity: number, unit: string, rate: number): RateComponent {
  return { id, kind, name, quantity, unit, rate };
}

function buildFixture() {
  const boqItem = makeBoqItem('boq-1', 'TEST-01', 'm3', 10);
  const boq = [boqItem];

  let costing: CostingState = createEmptyCosting();
  costing = updateCostSettings(costing, { currency: 'ETB', roundingDecimals: 2 });
  const est = setEstimateComponents(costing, boqItem, [rc('c-1', 'material', 'Cement', 1, 't', 100)], 'test');
  if (!est.ok) throw new Error(est.error);
  costing = est.state;

  let planning: PlanningState = createEmptyPlanning();
  const sched = updateScheduleSettings(planning, { projectStartDate: '2026-01-05', calendar: { workDays: [1, 2, 3, 4, 5], holidays: [] } });
  if (!sched.ok) throw new Error(sched.error);
  planning = sched.state;

  const prod = saveProductivity(planning, {
    id: 'prod-1',
    name: 'Test productivity',
    applicableActivity: 'Test activity',
    value: 100,
    unit: 'm2/crew-day',
    source: 'test source',
    assumptions: 'test assumptions',
  });
  if (!prod.ok) throw new Error(prod.error);
  planning = prod.state;

  const activity: WbsActivity = {
    id: 'act-1',
    code: 'A-01',
    name: 'Test activity',
    phase: 'Test',
    activityType: 'Test',
    description: 'Test',
    boqItemIds: ['boq-1'],
    quantity: 100,
    unit: 'm2',
    productivityId: 'prod-1',
    crews: 1,
    responsibleTeam: 'Test team',
    progressStatus: 'not-started',
    progressPct: 0,
    progressMethod: 'manual',
    notes: '',
  };
  const saved = saveActivity(planning, activity);
  if (!saved.ok) throw new Error(saved.error);
  planning = saved.state;

  let progress: ProgressState = createEmptyProgress();
  const baselineMeta = { id: 'base-1', revision: 1, kind: 'original' as const, capturedAt: '2026-01-05T00:00:00.000Z', note: 'test', reason: '' };
  const built = createApprovedBaseline(boq, costing, planning, baselineMeta);
  if (!built.ok) throw new Error(built.error);
  const appended = appendProgressBaseline(progress, built.baseline, '2026-01-05T00:00:00.000Z');
  if (!appended.ok) throw new Error(appended.error);
  progress = appended.state;

  return { boq, costing, planning, progress };
}

describe('Progress — deterministic EVM and forecasts', () => {
  it('computes PV, EV, AC, SV, CV, SPI, CPI, EAC, ETC and VAC with known values', () => {
    const fx = buildFixture();
    const reportingDate = '2026-01-05';

    const prepared = prepareProgressRecord(fx.planning, {
      activityId: 'act-1',
      reportingDate,
      percentComplete: 50,
      notes: 'Half complete',
    });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    const saved = saveProgressRecord(fx.progress, fx.planning, {
      activityId: 'act-1',
      reportingDate,
      percentComplete: 50,
      notes: 'Half complete',
    });
    expect(saved.ok).toBe(true);
    const progress = saved.state;

    // Add actual expenditure of 400 on the reporting date.
    fx.planning.actualExpenditures = [
      { id: 'actual-1', date: reportingDate, activityId: 'act-1', amount: 400, description: 'Test invoice' },
    ];

    const perf: ProgressPerformance = calculateProgressPerformance(fx.boq, fx.costing, fx.planning, progress, reportingDate);

    expect(perf.metrics.bac.value).toBeCloseTo(1000, 6);
    expect(perf.metrics.pv.value).toBeCloseTo(1000, 6);
    expect(perf.metrics.ev.value).toBeCloseTo(500, 6);
    expect(perf.metrics.ac.value).toBeCloseTo(400, 6);
    expect(perf.metrics.sv.value).toBeCloseTo(-500, 6);
    expect(perf.metrics.cv.value).toBeCloseTo(100, 6);
    expect(perf.metrics.spi.value).toBeCloseTo(0.5, 6);
    expect(perf.metrics.cpi.value).toBeCloseTo(1.25, 6);
    expect(perf.metrics.eac.value).toBeCloseTo(800, 6);
    expect(perf.metrics.etc.value).toBeCloseTo(400, 6);
    expect(perf.metrics.vac.value).toBeCloseTo(200, 6);
  });

  it('reports not-measurable before the baseline start without fabricating PV or EV', () => {
    const fx = buildFixture();
    const perf = calculateProgressPerformance(fx.boq, fx.costing, fx.planning, fx.progress, '2026-01-01');
    expect(perf.metrics.pv.value).toBeNull();
    expect(perf.metrics.ev.value).toBeNull();
    expect(perf.metrics.sv.value).toBeNull();
    expect(perf.metrics.spi.value).toBeNull();
    expect(perf.metrics.cpi.value).toBeNull();
    expect(perf.metrics.eac.value).toBeNull();
  });

  it('handles zero denominators explicitly', () => {
    const fx = buildFixture();
    // Reporting date on finish with no progress: PV = BAC, EV = 0, AC = 0.
    const perf = calculateProgressPerformance(fx.boq, fx.costing, fx.planning, fx.progress, '2026-01-05');
    expect(perf.metrics.pv.value).toBeCloseTo(1000, 6);
    expect(perf.metrics.ev.value).toBeCloseTo(0, 6);
    expect(perf.metrics.spi.value).toBeCloseTo(0, 6);
    expect(perf.metrics.cpi.status).toBe('not-available');
  });

  it('generates an S-curve with cumulative PV, EV and AC columns', () => {
    const fx = buildFixture();
    const reportingDate = '2026-01-05';
    const saved = saveProgressRecord(fx.progress, fx.planning, {
      activityId: 'act-1',
      reportingDate,
      percentComplete: 50,
    });
    expect(saved.ok).toBe(true);
    fx.planning.actualExpenditures = [
      { id: 'actual-1', date: reportingDate, activityId: 'act-1', amount: 400, description: 'Test invoice' },
    ];
    const curve = buildProgressSCurve(fx.boq, fx.costing, fx.planning, saved.state, {
      startDate: '2026-01-05',
      endDate: '2026-01-05',
      period: 'daily',
    });
    expect(curve.ok).toBe(true);
    expect(curve.points).toHaveLength(1);
    expect(curve.points[0].pv).toBeCloseTo(1000, 6);
    expect(curve.points[0].ev).toBeCloseTo(500, 6);
    expect(curve.points[0].ac).toBeCloseTo(400, 6);
  });
});
