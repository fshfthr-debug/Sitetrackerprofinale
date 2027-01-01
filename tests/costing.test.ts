import { describe, it, expect } from 'vitest';
import { DrawingDocument } from '../src/engine/core/document';
import { DrawingEngine } from '../src/engine/engine';
import { generateBoq, type BoqItem } from '../src/engine/core/boq';
import {
  applyRateFromLibrary,
  calculateCostSummary,
  cloneCosting,
  createEmptyCosting,
  deleteLibraryRate,
  duplicateRateError,
  formatCostAmount,
  formatCostNumber,
  rateComponentsTotal,
  recalculateEstimates,
  removeEstimate,
  roundCostAmount,
  sanitizeCosting,
  saveLibraryRate,
  setDirectUnitRate,
  setEstimateComponents,
  updateCostSettings,
  updateEstimateMeta,
  validateCostRate,
  validateCostSettings,
  validateRateComponent,
  RATE_COMPONENT_KINDS,
  type CostingState,
  type CostRate,
  type RateComponent,
} from '../src/engine/core/costing';
import {
  buildCostPrintHtml,
  COST_REPORT_NOTES,
  serializeCostCsv,
  serializeCostJson,
} from '../src/engine/core/costExport';
import { migrateNative, NATIVE_VERSION, parseNativeJson, serializeDocument } from '../src/engine/core/native';
import { createAlignment, tangentEntity } from '../src/engine/core/alignment';
import { createVerticalProfile, createGradeSegment } from '../src/engine/core/vertical';
import { createSurfaceFromPoints } from '../src/engine/core/surfaces';
import type { SurfacePoint } from '../src/engine/core/terrain';
import { createRoadAssembly } from '../src/engine/core/assembly';
import { createCorridor, generateCorridor } from '../src/engine/core/corridor';

// All rates in this file are test-only synthetic values. They are not market prices.
function makeItem(overrides: Partial<BoqItem> = {}): BoqItem {
  return {
    id: 'boq-1',
    code: 'PV-BASE',
    category: 'Pavement',
    description: 'Road base course',
    unit: 'm3',
    quantity: 100,
    source: 'corridor:c1:layer:base',
    method: 'corridor:pavement-volume',
    ...overrides,
  };
}

function makeComponent(overrides: Partial<RateComponent> = {}): RateComponent {
  return {
    id: 'rc-1',
    kind: 'material',
    name: 'Crushed stone (test data)',
    quantity: 1,
    unit: 'm3',
    rate: 600,
    ...overrides,
  };
}

function makeRate(overrides: Partial<CostRate> = {}): CostRate {
  return {
    id: 'rate-1',
    name: 'Base course (test rate)',
    unit: 'm3',
    source: 'Test rate book',
    referenceDate: '2026-01-15',
    assumptions: 'Test assumptions only.',
    components: [makeComponent()],
    ...overrides,
  };
}

function stateWithRate(): { state: CostingState; rate: CostRate; item: BoqItem } {
  const rate = makeRate();
  const item = makeItem();
  let state = createEmptyCosting();
  const saved = saveLibraryRate(state, rate);
  expect(saved.ok).toBe(true);
  state = saved.state;
  const applied = applyRateFromLibrary(state, item, rate.id);
  expect(applied.ok).toBe(true);
  state = applied.state;
  return { state, rate, item };
}

describe('Cost estimation — unit rate analysis', () => {
  it('calculates all component kinds and sums the direct unit cost', () => {
    const components: RateComponent[] = [
      makeComponent({ id: 'c1', kind: 'material', name: 'Material', quantity: 2, unit: 'm3', rate: 100 }),
      makeComponent({ id: 'c2', kind: 'labor', name: 'Labor', quantity: 4, unit: 'hr', rate: 50 }),
      makeComponent({ id: 'c3', kind: 'equipment', name: 'Equipment', quantity: 1, unit: 'hr', rate: 300 }),
      makeComponent({ id: 'c4', kind: 'transport', name: 'Transport', quantity: 5, unit: 'trip', rate: 20 }),
      makeComponent({ id: 'c5', kind: 'other', name: 'Other direct', quantity: 1, unit: 'item', rate: 50 }),
      makeComponent({ id: 'c6', kind: 'waste', name: 'Waste allowance', quantity: 0.05, unit: 'm3', rate: 2000 }),
    ];
    expect(RATE_COMPONENT_KINDS).toEqual(['material', 'labor', 'equipment', 'transport', 'other', 'waste']);
    const result = rateComponentsTotal(components);
    expect(result.errors).toEqual([]);
    // 200 + 200 + 300 + 100 + 50 + 100
    expect(result.total).toBeCloseTo(950, 9);
  });

  it('BOQ item total = BOQ quantity x direct unit rate', () => {
    const item = makeItem({ quantity: 105 });
    let state = createEmptyCosting();
    const res = setEstimateComponents(state, item, [makeComponent({ quantity: 2, rate: 300 }), makeComponent({ id: 'rc-2', kind: 'labor', quantity: 4, rate: 50 })]);
    expect(res.ok).toBe(true);
    state = res.state;
    const summary = calculateCostSummary([item], state);
    expect(summary.rows[0].unitRate).toBeCloseTo(800, 9);
    expect(summary.rows[0].total).toBeCloseTo(84000, 9);
    expect(summary.directSubtotal).toBeCloseTo(84000, 9);
    expect(summary.rows[0].status).toBe('ok');
    expect(summary.complete).toBe(true);
  });

  it('direct unit rate clears component analysis and keeps full precision', () => {
    const item = makeItem({ quantity: 10 });
    let state = setEstimateComponents(createEmptyCosting(), item, [makeComponent({ quantity: 1, rate: 5 })]).state;
    const res = setDirectUnitRate(state, item, 1 / 3);
    expect(res.ok).toBe(true);
    state = res.state;
    expect(state.estimates[0].components).toEqual([]);
    expect(state.estimates[0].unitRate).toBe(1 / 3);
    const summary = calculateCostSummary([item], state);
    expect(summary.rows[0].total).toBeCloseTo(10 / 3, 12);
    expect(summary.directSubtotal).toBeCloseTo(10 / 3, 12);
    expect(formatCostNumber(summary.directSubtotal, 2)).toBe('3.33');
    expect(formatCostNumber(summary.directSubtotal, 4)).toBe('3.3333');
    expect(formatCostAmount(summary.directSubtotal, 'ETB', 2)).toBe('ETB 3.33');
  });

  it('rejects invalid and non-finite component values', () => {
    expect(validateRateComponent(makeComponent({ quantity: -1 })).join(' ')).toMatch(/quantity/i);
    expect(validateRateComponent(makeComponent({ rate: Number.NaN })).join(' ')).toMatch(/rate/i);
    expect(validateRateComponent(makeComponent({ rate: Number.POSITIVE_INFINITY })).join(' ')).toMatch(/rate/i);
    expect(validateRateComponent(makeComponent({ name: '   ' })).join(' ')).toMatch(/name/i);
    expect(validateRateComponent(makeComponent({ unit: '' })).join(' ')).toMatch(/unit/i);
    expect(validateRateComponent(makeComponent({ kind: 'unknown' as never })).join(' ')).toMatch(/kind/i);
    const issues = rateComponentsTotal([makeComponent({ rate: -2 }), makeComponent({ id: 'c2', quantity: Number.NaN })]);
    expect(issues.errors).toHaveLength(2);
    expect(Number.isFinite(issues.total)).toBe(true);
  });

  it('rejects invalid direct rates and unit mismatches', () => {
    const item = makeItem({ unit: 'm3' });
    const state = createEmptyCosting();
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -1]) {
      expect(setDirectUnitRate(state, item, bad).ok).toBe(false);
    }
    const rate = makeRate({ unit: 'm2' });
    const withRate = saveLibraryRate(state, rate).state;
    const applied = applyRateFromLibrary(withRate, item, rate.id);
    expect(applied.ok).toBe(false);
    expect(applied.error).toMatch(/Unit mismatch/i);
    expect(applied.state).toBe(withRate);
    expect(setEstimateComponents(state, item, [makeComponent({ rate: Number.NaN })]).ok).toBe(false);
  });
});

describe('Cost estimation — project budget calculation', () => {
  it('applies overhead, profit, contingency and additive taxes in the documented order', () => {
    const a = makeItem({ id: 'boq-1', code: 'A', quantity: 100, unit: 'm3' });
    const b = makeItem({ id: 'boq-2', code: 'B', quantity: 50, unit: 'm3' });
    let state = setDirectUnitRate(createEmptyCosting(), a, 10).state;
    state = setDirectUnitRate(state, b, 20).state;
    state = updateCostSettings(state, {
      currency: 'ETB',
      overheadPct: 10,
      profitPct: 5,
      contingencyPct: 2,
      taxes: [
        { id: 'tax-1', name: 'VAT', percent: 15 },
        { id: 'tax-2', name: 'Cess', percent: 2 },
      ],
      roundingDecimals: 2,
    });
    const s = calculateCostSummary([a, b], state);
    expect(s.directSubtotal).toBeCloseTo(2000, 9);
    expect(s.overhead).toBeCloseTo(200, 9);
    expect(s.profit).toBeCloseTo(110, 9);
    expect(s.contingency).toBeCloseTo(46.2, 9);
    expect(s.preTaxTotal).toBeCloseTo(2356.2, 9);
    // Both taxes use the same pre-tax total. They are additive, not compounded.
    expect(s.taxes).toHaveLength(2);
    expect(s.taxes[0].amount).toBeCloseTo(353.43, 9);
    expect(s.taxes[1].amount).toBeCloseTo(47.124, 9);
    expect(s.taxTotal).toBeCloseTo(400.554, 9);
    expect(s.grandTotal).toBeCloseTo(2756.754, 9);
    expect(s.complete).toBe(true);
    expect(s.byCategory).toEqual([{ category: 'Pavement', amount: 2000 }]);
    expect(s.costDrivers.map((c) => c.code).sort()).toEqual(['A', 'B']);
    expect(s.costDrivers[0].sharePct).toBeCloseTo(50, 9);
    expect(s.costDrivers[1].sharePct).toBeCloseTo(50, 9);
    expect(validateCostSettings(s.settings)).toEqual([]);
  });

  it('uses a different base for each percentage (no double counting)', () => {
    const item = makeItem({ quantity: 1 });
    let state = setDirectUnitRate(createEmptyCosting(), item, 1000).state;
    state = updateCostSettings(state, { overheadPct: 20, profitPct: 10, contingencyPct: 5, taxes: [{ id: 't', name: 'Tax', percent: 10 }] });
    const s = calculateCostSummary([item], state);
    // direct 1000; overhead 200; profit 120 (not 100); contingency 66 (not 50); pre-tax 1386; tax 138.60
    expect(s.overhead).toBeCloseTo(200, 9);
    expect(s.profit).toBeCloseTo(120, 9);
    expect(s.contingency).toBeCloseTo(66, 9);
    expect(s.preTaxTotal).toBeCloseTo(1386, 9);
    expect(s.taxTotal).toBeCloseTo(138.6, 9);
    expect(s.grandTotal).toBeCloseTo(1524.6, 9);
  });

  it('rounds only for presentation and export; stores full precision internally', () => {
    const item = makeItem({ quantity: 3 });
    let state = setDirectUnitRate(createEmptyCosting(), item, 0.1 + 0.2).state; // 0.30000000000000004
    state = updateCostSettings(state, { roundingDecimals: 2, profitPct: 12.5 });
    const s = calculateCostSummary([item], state);
    expect(s.rows[0].unitRate).toBe(0.1 + 0.2);
    expect(s.rows[0].total).toBeCloseTo(0.9000000000000001, 15);
    expect(s.profit).toBeCloseTo(0.9000000000000001 * 0.125, 15);
    expect(formatCostNumber(s.rows[0].total!, 2)).toBe('0.90');
    expect(formatCostNumber(s.rows[0].unitRate!, 2)).toBe('0.30');
    expect(roundCostAmount(12.3456, 2)).toBe(12.35);
    expect(roundCostAmount(12.3456, 0)).toBe(12);
    expect(formatCostNumber(-0.0001, 2)).toBe('0.00');
    expect(formatCostNumber(Number.NaN, 2)).toBe('Invalid');
  });

  it('detects missing rates, invalid quantities, stale snapshots, orphans and invalid settings', () => {
    const okItem = makeItem({ id: 'boq-ok', code: 'OK', quantity: 10 });
    const missing = makeItem({ id: 'boq-missing', code: 'MISS', quantity: 20 });
    const invalidItem = makeItem({ id: 'boq-invalid', code: 'BAD', quantity: Number.NaN });
    const staleItem = makeItem({ id: 'boq-stale', code: 'STALE', quantity: 99 });
    const changedItem = makeItem({ id: 'boq-changed', code: 'NEW-CODE', quantity: 5 });
    let state = setDirectUnitRate(createEmptyCosting(), okItem, 2).state;
    state = setDirectUnitRate(state, { ...staleItem, quantity: 100 }, 5).state;
    state = setDirectUnitRate(state, { ...changedItem, code: 'OLD-CODE' }, 5).state;
    state = setDirectUnitRate(state, makeItem({ id: 'boq-orphan', code: 'ORPH' }), 5).state;
    state = updateCostSettings(state, { overheadPct: -5, currency: '  ', roundingDecimals: 2.5 });

    const s = calculateCostSummary([okItem, missing, invalidItem, staleItem, changedItem], state);
    expect(s.rows.find((r) => r.itemId === 'boq-missing')?.status).toBe('missing-rate');
    expect(s.rows.find((r) => r.itemId === 'boq-invalid')?.status).toBe('invalid');
    const staleRow = s.rows.find((r) => r.itemId === 'boq-stale')!;
    expect(staleRow.status).toBe('stale');
    expect(staleRow.estimatedQuantity).toBe(100);
    expect(staleRow.total).toBe(500); // snapshot quantity x rate
    expect(staleRow.warnings.some((w) => w.kind === 'stale-quantity')).toBe(true);
    const changedRow = s.rows.find((r) => r.itemId === 'boq-changed')!;
    expect(changedRow.status).toBe('stale');
    expect(changedRow.total).toBeNull();
    expect(changedRow.warnings.some((w) => w.kind === 'stale-item')).toBe(true);
    expect(s.missingRateCount).toBe(1);
    expect(s.invalidCount).toBe(1);
    expect(s.staleCount).toBe(2);
    expect(s.orphanCount).toBe(1);
    expect(s.warnings.some((w) => w.kind === 'orphan-estimate')).toBe(true);
    expect(s.warnings.some((w) => w.kind === 'missing-rate')).toBe(true);
    expect(s.warnings.some((w) => w.kind === 'invalid-settings')).toBe(true);
    // Invalid percentages are treated as 0 in the calculation, but the estimate is incomplete.
    expect(s.overhead).toBe(0);
    expect(s.profit).toBe(0);
    expect(s.grandTotal).toBeCloseTo(10 * 2 + 500, 9);
    expect(s.complete).toBe(false);
    expect(s.currency).toBe('ETB');
    expect(s.roundingDecimals).toBe(2);
  });

  it('flags stale descriptions and invalid rate analyses', () => {
    const item = makeItem({ id: 'boq-1', quantity: 10 });
    let state = setEstimateComponents(createEmptyCosting(), item, [makeComponent({ quantity: 1, rate: 5 })]).state;
    expect(calculateCostSummary([item], state).complete).toBe(true);
    const renamed = calculateCostSummary([{ ...item, description: 'Changed description' }], state);
    expect(renamed.rows[0].status).toBe('stale');
    expect(renamed.rows[0].warnings.some((w) => w.kind === 'stale-item')).toBe(true);

    // Tampered snapshot: analysis no longer matches the stored unit rate.
    const tampered = cloneCosting(state);
    tampered.estimates[0].unitRate = 50;
    const mismatch = calculateCostSummary([item], tampered);
    expect(mismatch.rows[0].status).toBe('invalid');
    expect(mismatch.rows[0].warnings.some((w) => /does not match/i.test(w.message))).toBe(true);

    const negative = cloneCosting(state);
    negative.estimates[0].unitRate = -1;
    expect(calculateCostSummary([item], negative).rows[0].status).toBe('invalid');
  });

  it('rejects invalid project settings', () => {
    const s = createEmptyCosting().settings;
    expect(validateCostSettings(s)).toEqual([]);
    expect(validateCostSettings({ ...s, currency: '' }).join(' ')).toMatch(/Currency/);
    expect(validateCostSettings({ ...s, overheadPct: -1 }).join(' ')).toMatch(/Overhead/);
    expect(validateCostSettings({ ...s, profitPct: 101 }).join(' ')).toMatch(/Profit/);
    expect(validateCostSettings({ ...s, contingencyPct: Number.NaN }).join(' ')).toMatch(/Contingency/);
    expect(validateCostSettings({ ...s, roundingDecimals: 1.5 }).join(' ')).toMatch(/Rounding/);
    expect(validateCostSettings({ ...s, roundingDecimals: 5 }).join(' ')).toMatch(/Rounding/);
    expect(validateCostSettings({ ...s, taxes: [{ id: 't', name: '', percent: 150 }] }).length).toBe(2);
  });
});

describe('Cost estimation — rate library and snapshot integrity', () => {
  it('validates, duplicates and manages rate library entries', () => {
    const rate = makeRate();
    expect(validateCostRate(rate)).toEqual([]);
    expect(validateCostRate({ ...rate, name: '' }).join(' ')).toMatch(/name/i);
    expect(validateCostRate({ ...rate, unit: 'kg' }).join(' ')).toMatch(/unit/i);
    expect(validateCostRate({ ...rate, source: '' }).join(' ')).toMatch(/source/i);
    expect(validateCostRate({ ...rate, referenceDate: '' }).join(' ')).toMatch(/date/i);
    expect(validateCostRate({ ...rate, components: [] }).join(' ')).toMatch(/component/i);
    let state = createEmptyCosting();
    expect(saveLibraryRate(state, rate).ok).toBe(true);
    state = saveLibraryRate(state, rate).state;
    expect(state.rateLibrary).toHaveLength(1);
    const duplicate = saveLibraryRate(state, { ...rate, id: 'rate-2', name: ' base course (TEST RATE) ' });
    expect(duplicate.ok).toBe(false);
    expect(duplicate.error).toMatch(/already exists/i);
    expect(duplicateRateError(state.rateLibrary, { ...rate, id: 'rate-2' })).toMatch(/already exists/i);
    // Same name with another unit is a different rate.
    expect(saveLibraryRate(state, { ...rate, id: 'rate-m2', unit: 'm2' }).ok).toBe(true);
    // Updating the existing rate replaces it in place.
    const updated = saveLibraryRate(state, { ...rate, assumptions: 'Updated assumptions' });
    expect(updated.ok).toBe(true);
    expect(updated.state.rateLibrary.find((r) => r.id === rate.id)?.assumptions).toBe('Updated assumptions');
    expect(updated.state.rateLibrary).toHaveLength(1);
    const removed = deleteLibraryRate(state, rate.id);
    expect(removed.rateLibrary).toHaveLength(0);
    state = removed;
  });

  it('library updates do not silently change applied estimate snapshots', () => {
    const { state, rate, item } = stateWithRate();
    const original = calculateCostSummary([item], state);
    expect(original.rows[0].unitRate).toBeCloseTo(600, 9);
    expect(original.rows[0].total).toBeCloseTo(60000, 9);

    // Change the library rate: unit cost becomes 2 x 1000 = 2000.
    const revised = saveLibraryRate(state, {
      ...rate,
      components: [makeComponent({ quantity: 2, rate: 1000 })],
      assumptions: 'Revised library assumptions',
    });
    expect(revised.ok).toBe(true);
    const after = calculateCostSummary([item], revised.state);
    expect(after.rows[0].unitRate).toBeCloseTo(600, 9);
    expect(after.rows[0].total).toBeCloseTo(60000, 9);
    expect(after.rows[0].estimate?.components[0].rate).toBe(600);
    expect(after.rows[0].estimate?.assumptions).toBe('Test assumptions only.');

    // Explicitly applying the revised rate takes a new snapshot.
    const reapplied = applyRateFromLibrary(revised.state, item, rate.id);
    expect(reapplied.ok).toBe(true);
    const refreshed = calculateCostSummary([item], reapplied.state);
    expect(refreshed.rows[0].unitRate).toBeCloseTo(2000, 9);
    expect(refreshed.rows[0].estimate?.assumptions).toBe('Revised library assumptions');

    // Deleting the library rate leaves the applied estimate intact.
    const deleted = deleteLibraryRate(reapplied.state, rate.id);
    const afterDelete = calculateCostSummary([item], deleted);
    expect(afterDelete.rows[0].unitRate).toBeCloseTo(2000, 9);
    expect(afterDelete.rows[0].status).toBe('ok');
  });

  it('applying a library rate copies source, date, assumptions and components but keeps notes and cost code', () => {
    const { state, rate, item } = stateWithRate();
    expect(state.estimates[0].rateId).toBe(rate.id);
    expect(state.estimates[0].rateName).toBe(rate.name);
    expect(state.estimates[0].rateSource).toBe(rate.source);
    expect(state.estimates[0].referenceDate).toBe(rate.referenceDate);
    expect(state.estimates[0].assumptions).toBe(rate.assumptions);
    expect(state.estimates[0].components).toEqual(rate.components);
    const withMeta = updateEstimateMeta(state, item.id, { notes: 'Item note', costCode: '03-30', rateSource: 'Custom source' });
    expect(withMeta.estimates[0].notes).toBe('Item note');
    expect(withMeta.estimates[0].costCode).toBe('03-30');
    expect(withMeta.estimates[0].rateSource).toBe('Custom source');
    const reapplied = applyRateFromLibrary(withMeta, item, rate.id);
    expect(reapplied.state.estimates[0].notes).toBe('Item note');
    expect(reapplied.state.estimates[0].costCode).toBe('03-30');
    // Rate source/date are refreshed from the library on explicit apply.
    expect(reapplied.state.estimates[0].rateSource).toBe(rate.source);
    expect(removeEstimate(reapplied.state, item.id).estimates).toHaveLength(0);
  });
});

describe('Cost estimation — recalculation and stale quantities', () => {
  it('preserves estimate snapshot when BOQ quantity changes and recalculates only on request', () => {
    const { state, item } = stateWithRate();
    const changedItem = { ...item, quantity: 150 };
    const stale = calculateCostSummary([changedItem], state);
    expect(stale.rows[0].status).toBe('stale');
    expect(stale.rows[0].estimatedQuantity).toBe(100);
    expect(stale.rows[0].total).toBeCloseTo(60000, 9);
    expect(stale.warnings.some((w) => /changed from 100 to 150/i.test(w.message))).toBe(true);

    const recalculated = recalculateEstimates(state, [changedItem]);
    expect(recalculated.updated).toBe(1);
    expect(recalculated.skipped).toBe(0);
    expect(recalculated.state.estimates[0].quantity).toBe(150);
    expect(recalculated.state.estimates[0].unitRate).toBeCloseTo(600, 9);
    expect(recalculated.state.estimates[0].components).toEqual(state.estimates[0].components);
    const refreshed = calculateCostSummary([changedItem], recalculated.state);
    expect(refreshed.rows[0].status).toBe('ok');
    expect(refreshed.rows[0].total).toBeCloseTo(90000, 9);
    expect(refreshed.complete).toBe(true);
  });

  it('skips estimates whose BOQ identity (code, source or unit) changed', () => {
    const { state, item } = stateWithRate();
    for (const changed of [
      { ...item, code: 'OTHER' },
      { ...item, source: 'corridor:c2' },
      { ...item, unit: 'm2' },
    ]) {
      const res = recalculateEstimates(state, [changed]);
      expect(res.updated).toBe(0);
      expect(res.skipped).toBe(1);
      expect(res.state.estimates[0].quantity).toBe(100);
      expect(calculateCostSummary([changed], res.state).rows[0].status).toBe('stale');
    }
  });

  it('shows orphan estimates and skips them during recalculation', () => {
    const { state } = stateWithRate();
    const res = recalculateEstimates(state, []);
    expect(res.updated).toBe(0);
    expect(res.skipped).toBe(1);
    const summary = calculateCostSummary([], state);
    expect(summary.orphanCount).toBe(1);
    expect(summary.warnings.some((w) => w.kind === 'orphan-estimate')).toBe(true);
  });

  it('keeps estimates when BOQ is regenerated and detects changed quantities', () => {
    // Build a populated drawing fixture with a corridor.
    const pts: SurfacePoint[] = [];
    let i = 0;
    for (let y = -10; y <= 10; y += 5) for (let x = 0; x <= 100; x += 5) pts.push({ id: `p${i++}`, x, y, z: 0 });
    const alignment = createAlignment('a1', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
    const profile = createVerticalProfile('p1', 'P', alignment.id, 'm');
    profile.grades.push(createGradeSegment('g1', 0, 0, 100, 0));
    const surface = createSurfaceFromPoints(pts, { name: 'flat', source: 'test' });
    const assembly = createRoadAssembly('asm1', 'Asm', {
      lanes: [
        { id: 'l1', side: 'right', width: 3.5, crossfall: null },
        { id: 'l2', side: 'left', width: 3.5, crossfall: null },
      ],
      pavementLayers: [{ id: 'base', name: 'Base', thickness: 0.15 }],
    });
    const corridor = createCorridor('c1', 'C', { alignmentId: alignment.id, profileId: profile.id, existingSurfaceId: surface.id, assemblyId: assembly.id, stationInterval: 25 });
    const generated = generateCorridor(corridor, alignment, profile, surface, assembly);
    const doc = new DrawingDocument({ name: 'corridor cost', units: 'm' });
    doc.addAlignment(alignment);
    doc.addProfile(profile);
    doc.addSurface(surface);
    doc.addAssembly(assembly);
    doc.addCorridor(generated);
    const firstItems = generateBoq(doc);
    doc.setBoq(firstItems);
    const baseItem = doc.state.boq.find((b) => b.code === 'PV-BASE')!;
    expect(baseItem.quantity).toBeCloseTo(105, 6);

    let costing = saveLibraryRate(createEmptyCosting(), makeRate()).state;
    const applied = applyRateFromLibrary(costing, baseItem, 'rate-1');
    expect(applied.ok).toBe(true);
    costing = applied.state;
    doc.setCosting(costing);
    const snapshot = JSON.stringify(doc.state.costing);

    // Regenerate the BOQ from the same design: estimates must survive.
    const secondItems = generateBoq(doc);
    doc.setBoq(secondItems);
    expect(JSON.stringify(doc.state.costing)).toBe(snapshot);
    const unchanged = calculateCostSummary(doc.state.boq, doc.state.costing);
    const row = unchanged.rows.find((r) => r.itemId === baseItem.id)!;
    expect(row.status).toBe('ok');
    expect(row.total).toBeCloseTo(105 * 600, 6);

    // Simulate a BOQ generated after a quantity change: estimate becomes stale, not silently updated.
    const changedItems = doc.state.boq.map((it) => (it.id === baseItem.id ? { ...it, quantity: 120 } : it));
    doc.setBoq(changedItems);
    expect(doc.state.costing.estimates[0].quantity).toBeCloseTo(105, 6);
    const stale = calculateCostSummary(doc.state.boq, doc.state.costing);
    const staleRow = stale.rows.find((r) => r.itemId === baseItem.id)!;
    expect(staleRow.status).toBe('stale');
    expect(staleRow.total).toBeCloseTo(105 * 600, 6);
    // Recalculate explicitly: the estimate quantity updates and total uses the new quantity.
    const recalculated = recalculateEstimates(doc.state.costing, doc.state.boq);
    expect(recalculated.updated).toBe(1);
    doc.setCosting(recalculated.state);
    const fresh = calculateCostSummary(doc.state.boq, doc.state.costing);
    expect(fresh.rows.find((r) => r.itemId === baseItem.id)!.status).toBe('ok');
    expect(fresh.rows.find((r) => r.itemId === baseItem.id)!.total).toBeCloseTo(120 * 600, 6);
  });
});

describe('Cost estimation — engine integration', () => {
  it('supports settings, rates, analysis, metadata, recalculation and undo', () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    const item = makeItem({ source: 'manual:test' });
    engine.doc.setBoq([item]);
    expect(engine.getCostSummary()?.missingRateCount).toBe(1);

    // Settings update through the engine and validation feedback.
    expect(engine.setCostSettings({ currency: '' }).ok).toBe(false);
    expect(engine.setCostSettings({ overheadPct: 10, profitPct: 5, contingencyPct: 2, taxes: [{ id: 'tax-1', name: 'VAT', percent: 15 }] }).ok).toBe(true);

    // Rate library + apply.
    const rate = makeRate();
    expect(engine.saveCostRate(rate).ok).toBe(true);
    expect(engine.applyCostRate(item.id, rate.id).ok).toBe(true);
    let summary = engine.getCostSummary()!;
    expect(summary.rows[0].status).toBe('ok');
    expect(summary.rows[0].unitRate).toBeCloseTo(600, 9);
    expect(summary.complete).toBe(true);

    // Direct unit rate edit, then undo restores the earlier library snapshot.
    expect(engine.setBoqItemUnitRate(item.id, 750).ok).toBe(true);
    expect(engine.getCostSummary()!.rows[0].unitRate).toBe(750);
    engine.undo();
    expect(engine.getCostSummary()!.rows[0].unitRate).toBeCloseTo(600, 9);
    expect(engine.getCostSummary()!.rows[0].estimate?.components).toHaveLength(1);

    // Component analysis and metadata.
    const comps = [makeComponent({ quantity: 2, rate: 100 }), makeComponent({ id: 'rc-2', kind: 'labor', name: 'Labour (test)', quantity: 4, unit: 'hr', rate: 50 })];
    expect(engine.setBoqItemComponents(item.id, comps).ok).toBe(true);
    expect(engine.getCostSummary()!.rows[0].unitRate).toBeCloseTo(400, 9);
    expect(engine.updateCostEstimateMeta(item.id, { notes: 'Priced item', costCode: '02-10' }).ok).toBe(true);
    expect(engine.getCostSummary()!.rows[0].estimate?.costCode).toBe('02-10');

    // Stale BOQ quantity and explicit recalculation.
    engine.doc.setBoq([{ ...item, quantity: 200 }]);
    expect(engine.getCostSummary()!.rows[0].status).toBe('stale');
    const recalculated = engine.recalculateCostEstimates();
    expect(recalculated.ok).toBe(true);
    expect(recalculated.updated).toBe(1);
    summary = engine.getCostSummary()!;
    expect(summary.rows[0].status).toBe('ok');
    expect(summary.rows[0].total).toBeCloseTo(200 * 400, 9);

    // Identity change is skipped and reported.
    engine.doc.setBoq([{ ...item, quantity: 200, code: 'NEW' }]);
    const skipped = engine.recalculateCostEstimates();
    expect(skipped.ok).toBe(true);
    expect(skipped.updated).toBe(0);
    expect(skipped.skipped).toBe(1);
    expect(engine.getCostSummary()!.rows[0].status).toBe('stale');

    // Removing the estimate keeps BOQ and returns item to missing rate.
    expect(engine.removeCostEstimate(item.id).ok).toBe(true);
    expect(engine.getCostSummary()!.rows[0].status).toBe('missing-rate');
  });
});

describe('Cost estimation — native persistence and migration (schema v12)', () => {
  it('reports schema version 11 and round-trips cost settings, estimates and rate library', () => {
    expect(NATIVE_VERSION).toBe(13);
    const { state, item } = stateWithRate();
    let costing = updateCostSettings(state, {
      currency: 'ETB',
      overheadPct: 10,
      profitPct: 5,
      contingencyPct: 2,
      taxes: [{ id: 'tax-1', name: 'VAT', percent: 15 }],
      roundingDecimals: 2,
    });
    costing = updateEstimateMeta(costing, item.id, {
      notes: 'Round-trip note',
      assumptions: 'Round-trip assumption',
      costCode: '03-30',
    });
    const doc = new DrawingDocument({ name: 'Cost round-trip', units: 'm', boq: [item], costing });
    const raw = serializeDocument(doc);
    expect(raw.version).toBe(13);
    expect(raw.costing?.estimates).toHaveLength(1);
    expect(raw.costing?.rateLibrary).toHaveLength(1);
    const { doc: loaded, warnings } = parseNativeJson(JSON.stringify(raw));
    expect(warnings).toEqual([]);
    expect(loaded.state.costing).toEqual(doc.state.costing);
    expect(loaded.state.boq).toEqual(doc.state.boq);
    const s = calculateCostSummary(loaded.state.boq, loaded.state.costing);
    expect(s.complete).toBe(true);
    expect(s.rows[0].unitRate).toBeCloseTo(600, 9);
    expect(s.grandTotal).toBeCloseTo(60000 * 1.1 * 1.05 * 1.02 * 1.15, 6);
  });

  it('migrates a v9 drawing to v13 with default cost settings and preserved BOQ', () => {
    const boq = [makeItem()];
    const v9 = {
      format: 'SiteTrackerPro.Drawing',
      version: 9,
      id: 'v9-doc',
      name: 'v9 drawing',
      projectId: null,
      units: 'm',
      crs: null,
      origin: { x: 0, y: 0 },
      createdAt: '2026-01-01T00:00:00.000Z',
      modifiedAt: '2026-01-01T00:00:00.000Z',
      layers: [{ id: 'layer-0', name: '0', color: '#e8f6f5', lineType: 'continuous', lineWeight: 0.25, visible: true, locked: false, transparency: 0, createdAt: '2026-01-01T00:00:00.000Z', modifiedAt: '2026-01-01T00:00:00.000Z' }],
      entities: [],
      boq,
      viewState: { hiddenPavementLayers: [] },
    };
    const mig = migrateNative(v9 as any, 9);
    expect(mig.migrated).toBe(true);
    expect(mig.raw.version).toBe(13);
    expect((mig.raw as any).costing).toBeUndefined();
    const { doc, warnings } = parseNativeJson(JSON.stringify(v9));
    expect(warnings.some((w) => /migrated from v9 to v13/i.test(w))).toBe(true);
    expect(doc.state.boq).toEqual(boq);
    expect(doc.state.costing.settings.currency).toBe('ETB');
    expect(doc.state.costing.settings.overheadPct).toBe(0);
    expect(doc.state.costing.settings.profitPct).toBe(0);
    expect(doc.state.costing.settings.contingencyPct).toBe(0);
    expect(doc.state.costing.settings.taxes).toEqual([]);
    expect(doc.state.costing.settings.roundingDecimals).toBe(2);
    expect(doc.state.costing.estimates).toEqual([]);
    expect(doc.state.costing.rateLibrary).toEqual([]);
    expect(validateCostSettings(doc.state.costing.settings)).toEqual([]);
  });

  it('sanitizes invalid native costing data with warnings and keeps valid data', () => {
    const warnings: string[] = [];
    const raw = {
      settings: {
        currency: 'ETB',
        overheadPct: 'bad',
        profitPct: Number.NaN,
        contingencyPct: Number.POSITIVE_INFINITY,
        roundingDecimals: 9,
        taxes: [{ id: 't1', name: 'VAT', percent: 15 }, { id: 't2', name: 'Bad', percent: 'x' }],
      },
      estimates: [
        {
          itemId: 'boq-1',
          code: 'PV-BASE',
          description: 'Base',
          category: 'Pavement',
          unit: 'm3',
          quantity: 10,
          source: 'corridor:c1',
          unitRate: 300,
          components: [
            { id: 'c1', kind: 'material', name: 'Bad component', quantity: Number.POSITIVE_INFINITY, unit: 'm3', rate: 2 },
            { id: 'c2', kind: 'labor', name: 'Good component', quantity: 2, unit: 'hr', rate: 150 },
          ],
          rateSource: 'Test',
          referenceDate: '2026-01-15',
          notes: 'n',
          assumptions: 'a',
        },
        { itemId: 'boq-2', quantity: null, unitRate: 5 },
        { itemId: 'boq-3', quantity: Number.NaN, unitRate: 5 },
        { quantity: 1, unitRate: 5 },
      ],
      rateLibrary: [
        { id: 'r1', name: 'Rate A', unit: 'm3', source: 's', referenceDate: '2026-01-15', assumptions: '', components: [{ id: 'c', kind: 'material', name: 'mat', quantity: 1, unit: 'm3', rate: 100 }] },
        { id: 'r2', name: 'Rate A', unit: 'm3', source: 's', referenceDate: '2026-01-15', assumptions: '', components: [] },
        { id: 'r1', name: 'Rate B', unit: 'm3', source: 's', referenceDate: '2026-01-15', assumptions: '', components: [] },
        { id: 'r3', name: 'Rate C', unit: 'bogus', source: '', referenceDate: '', assumptions: '', components: [] },
      ],
      updatedAt: '2026-01-16T00:00:00.000Z',
    };
    const costing = sanitizeCosting(raw, warnings);
    expect(costing.settings.currency).toBe('ETB');
    expect(costing.settings.overheadPct).toBe(0);
    expect(costing.settings.profitPct).toBe(0);
    expect(costing.settings.contingencyPct).toBe(0);
    expect(costing.settings.roundingDecimals).toBe(9);
    expect(validateCostSettings(costing.settings).join(' ')).toMatch(/Rounding/);
    expect(costing.settings.taxes).toHaveLength(2);
    expect(costing.settings.taxes[1].percent).toBe(0);
    expect(costing.estimates).toHaveLength(1);
    expect(costing.estimates[0].itemId).toBe('boq-1');
    expect(costing.estimates[0].components).toHaveLength(1);
    expect(costing.estimates[0].components[0].id).toBe('c2');
    expect(costing.rateLibrary.map((r) => r.id)).toEqual(['r1', 'r3']);
    expect(costing.updatedAt).toBe('2026-01-16T00:00:00.000Z');
    expect(warnings.length).toBeGreaterThan(3);

    const defaults = sanitizeCosting(undefined, warnings);
    expect(defaults).toEqual(createEmptyCosting());
  });

  it('clones costing state deeply for document init, undo and redo', () => {
    const { state } = stateWithRate();
    const doc = new DrawingDocument({ name: 'clone', units: 'm', costing: state });
    state.estimates[0].notes = 'mutated outside';
    state.rateLibrary[0].components[0].rate = 9999;
    state.settings.overheadPct = 50;
    expect(doc.state.costing.estimates[0].notes).toBe('');
    expect(doc.state.costing.rateLibrary[0].components[0].rate).toBe(600);
    expect(doc.state.costing.settings.overheadPct).toBe(0);

    const engine = new DrawingEngine();
    engine.newDrawing();
    engine.doc.setBoq([makeItem({ source: 'manual:test' })]);
    engine.doc.setCosting({
      ...state,
      estimates: state.estimates.map((e) => ({ ...e })),
      rateLibrary: state.rateLibrary.map((r) => ({ ...r })),
    });
    expect(engine.setCostSettings({ overheadPct: 12 }).ok).toBe(true);
    expect(engine.doc.state.costing.settings.overheadPct).toBe(12);
    engine.undo();
    expect(engine.doc.state.costing.settings.overheadPct).toBe(50);
    engine.redo();
    expect(engine.doc.state.costing.settings.overheadPct).toBe(12);
  });
});

describe('Cost estimation — CSV, JSON and PDF export integrity', () => {
  function exportSummary(overrides: Partial<CostingState> = {}) {
    const formulaRate = makeRate({
      name: '=HYPERLINK("http://example.invalid","rate")',
      source: '+SUM(A1:A2)',
      assumptions: '@SUM(1,1)',
      components: [
        makeComponent({ name: '-cmd|test', note: '\t=note' }),
        makeComponent({ id: 'rc-2', kind: 'labor', name: 'Labour, skilled', quantity: 2, unit: 'hr', rate: 50 }),
      ],
    });
    const itemA = makeItem({ id: 'boq-1', code: '=CMD|calc', description: '=SUM(A1:A2)', unit: 'm3', quantity: 100.123456, category: 'Pavement' });
    const itemB = makeItem({ id: 'boq-2', code: 'EW-NET', description: 'Net earthwork + haul', category: 'Earthwork', unit: 'm3', quantity: -700, source: 'corridor:c1' });
    let state = createEmptyCosting();
    state = saveLibraryRate(state, formulaRate).state;
    state = applyRateFromLibrary(state, itemA, formulaRate.id).state;
    state = setDirectUnitRate(state, itemB, 12.5).state;
    state = updateCostSettings(state, {
      currency: 'ETB',
      overheadPct: 10,
      profitPct: 5,
      contingencyPct: 2,
      taxes: [{ id: 'tax-1', name: 'VAT', percent: 15 }],
      roundingDecimals: 2,
    });
    state = updateEstimateMeta(state, itemA.id, { notes: '=note', costCode: '@code', assumptions: '=assumption' });
    state = { ...state, ...overrides };
    return calculateCostSummary([itemA, itemB], state);
  }

  it('CSV escapes formulas in text cells and leaves numeric cells unprefixed', () => {
    const summary = exportSummary();
    const csv = serializeCostCsv(summary, 'Road "A"', 'proj-1');
    const lines = csv.split('\n');
    expect(lines[0]).toBe('Section,Code,Category,Description,Unit,BOQ Quantity,Estimated Quantity,Unit Rate,Total,Status,Currency,Rate Source,Reference Date,Cost Code,Notes,Assumptions');
    const itemA = lines.find((l) => l.includes("'=CMD|calc"))!;
    expect(itemA).toBeDefined();
    expect(itemA).toContain("Pavement,'=SUM(A1:A2),m3");
    expect(itemA).not.toContain(',=CMD');
    expect(itemA).not.toContain(',=SUM');
    expect(itemA).toContain(',ETB,');
    // BOQ quantity is formatted for reading; numeric rate/total cells are not escaped text.
    expect(itemA).toContain(',100.12,100.12,700.00,70086.42,OK,ETB,');
    expect(itemA).toContain("'+SUM(A1:A2)");
    expect(itemA).toContain("'@code");
    expect(itemA).toContain("'=note");
    expect(itemA).toContain("'=assumption");
    const itemB = lines.find((l) => l.startsWith('Item,EW-NET,'))!;
    expect(itemB).toContain(',-700,-700,12.50,-8750.00,OK,ETB,');
    const summaryLine = (label: string) => lines.find((l) => l.startsWith(`Summary,,,${label},`)) ?? '';
    expect(summaryLine('Currency')).toContain('ETB');
    expect(summaryLine('Direct subtotal')).toContain(`,${formatCostNumber(summary.directSubtotal, 2)},`);
    expect(summaryLine('Grand total')).toContain(`,${formatCostNumber(summary.grandTotal, 2)},`);
    expect(summaryLine('Tax: VAT (15%)')).toContain(`,${formatCostNumber(summary.taxes[0].amount, 2)},`);
    expect(summaryLine('Estimate status')).toContain('Complete');
    expect(lines.some((l) => l.includes('Project ID') && l.includes('proj-1'))).toBe(true);
    for (const note of COST_REPORT_NOTES) expect(csv).toContain(note);
  });

  it('CSV includes missing-rate warnings and blank rate cells for incomplete estimates', () => {
    const item = makeItem({ id: 'boq-miss', code: 'MISS', description: 'Unpriced item', quantity: 10 });
    const summary = calculateCostSummary([item], createEmptyCosting());
    const csv = serializeCostCsv(summary, 'Incomplete drawing');
    const lines = csv.split('\n');
    expect(lines.find((l) => l.startsWith('Item,MISS,'))).toContain('Unpriced item,m3,10,,,,Missing rate,ETB,');
    expect(lines.some((l) => l.startsWith('Summary,,,Warning: Missing unit rate.'))).toBe(true);
    expect(lines.find((l) => l.startsWith('Summary,,,Estimate status,'))).toContain('Incomplete');
  });

  it('JSON keeps raw numeric precision, includes display values, currency and warnings', () => {
    const summary = exportSummary();
    const exportedAt = '2026-02-01T10:00:00.000Z';
    const rawText = serializeCostJson(summary, 'Road "A"', exportedAt, 'proj-1');
    expect(rawText).not.toMatch(/\bNaN\b/);
    const data = JSON.parse(rawText);
    expect(data.format).toBe('SiteTrackerPro.CostReport');
    expect(data.drawingName).toBe('Road "A"');
    expect(data.projectId).toBe('proj-1');
    expect(data.currency).toBe('ETB');
    expect(data.exportedAt).toBe(exportedAt);
    expect(data.estimateDate).toBe(summary.estimateDate);
    expect(data.complete).toBe(true);
    const a = data.items.find((x: any) => x.itemId === 'boq-1');
    expect(a.quantity).toBe(100.123456);
    expect(a.estimatedQuantity).toBe(100.123456);
    expect(a.unitRate).toBe(700);
    expect(a.total).toBeCloseTo(100.123456 * 700, 10);
    expect(a.displayQuantity).toBe('100.12');
    expect(a.displayEstimatedQuantity).toBe('100.12');
    expect(a.displayUnitRate).toBe('700.00');
    expect(a.displayTotal).toBe('70086.42');
    expect(a.notes).toBe('=note');
    expect(a.components).toHaveLength(2);
    expect(a.components[0].quantity).toBe(1);
    expect(a.components[1].rate).toBe(50);
    expect(a.total).not.toBe(Number(a.displayTotal));
    expect(data.totals.grandTotal).toBeCloseTo(summary.grandTotal, 10);
    expect(data.totals.preTaxTotal).toBeCloseTo(summary.preTaxTotal, 10);
    expect(data.totals.taxes[0]).toEqual({ name: 'VAT', percent: 15, amount: summary.taxes[0].amount });
    expect(data.settings.taxes[0]).toEqual({ id: 'tax-1', name: 'VAT', percent: 15 });
    expect(data.percentageOrder.join(' ')).toMatch(/contingency/i);
    expect(data.assumptionsAndLimitations).toEqual(COST_REPORT_NOTES);
    expect(data.items[1].quantity).toBe(-700);
    expect(data.items[1].total).toBe(-8750);
    expect(data.warnings).toEqual([]);
    expect(data.counts).toEqual({ items: 2, missingRate: 0, invalid: 0, stale: 0, orphans: 0 });

    // Non-finite invalid quantities cannot become non-standard JSON numbers.
    const invalidSummary = calculateCostSummary([makeItem({ quantity: Number.NaN })], createEmptyCosting());
    const invalidText = serializeCostJson(invalidSummary, 'Bad');
    expect(invalidText).not.toMatch(/\bNaN\b/);
    const invalidData = JSON.parse(invalidText);
    expect(invalidData.items[0].quantity).toBeNull();
    expect(invalidData.items[0].displayQuantity).toBe('Invalid');
    expect(invalidData.items[0].status).toBe('invalid');
    expect(invalidData.warnings.some((w: any) => w.kind === 'invalid-quantity')).toBe(true);
  });

  it('PDF/HTML report contains project info, item table, rate analysis, summary, warnings and limitations', () => {
    const summary = exportSummary();
    const html = buildCostPrintHtml(summary, 'Road "A" <test>', '2026-02-01T10:00:00.000Z', 'proj-1');
    expect(html).toContain('<title>Construction Cost Report</title>');
    expect(html).toContain('@page{size:landscape;margin:12mm}');
    expect(html).toContain('Road &quot;A&quot; &lt;test&gt;');
    expect(html).toContain('proj-1');
    expect(html).toContain('Currency: ETB');
    expect(html).toContain('2026-02-01T10:00:00.000Z');
    expect(html).toContain('=CMD|calc'); // escaped text keeps readable content
    expect(html).toContain('Cost Summary');
    expect(html).toContain('Direct cost subtotal');
    expect(html).toContain('Overhead (10%)');
    expect(html).toContain('Contractor profit (5%)');
    expect(html).toContain('Contingency (2%)');
    expect(html).toContain('VAT (15%)');
    expect(html).toContain('Grand total (ETB)');
    expect(html).toContain('Unit Rate Analysis');
    expect(html).toContain('-cmd|test');
    expect(html).toContain('Labour, skilled');
    expect(html).toContain('Rate: =HYPERLINK');
    expect(html).toContain('Source: +SUM(A1:A2)');
    expect(html).toContain('Cost Drivers');
    expect(html).toContain('Assumptions and Limitations');
    for (const note of COST_REPORT_NOTES) expect(html).toContain(note);
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<test>');
    // Missing-rate report remains readable and clearly incomplete.
    const missingSummary = calculateCostSummary([makeItem({ id: 'boq-miss', description: '<img src=x onerror=alert(1)>', quantity: 10 })], createEmptyCosting());
    const missingHtml = buildCostPrintHtml(missingSummary, 'Incomplete');
    expect(missingHtml).toContain('Warnings — estimate is incomplete');
    expect(missingHtml).toContain('Missing unit rate.');
    expect(missingHtml).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(missingHtml).not.toContain('<img');
    expect(missingHtml).toContain('Status: Incomplete');
  });
});
