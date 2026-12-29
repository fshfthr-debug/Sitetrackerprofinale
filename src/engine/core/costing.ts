/**
 * Construction cost estimation and unit-rate analysis (Phase 10).
 * Pure TypeScript, no DOM. All monetary calculations use full numeric precision;
 * rounding is applied only for display and export.
 */
import { newId, nowIso } from './ids';
import { BOQ_UNITS, boqItemError, type BoqItem } from './boq';

export type RateComponentKind = 'material' | 'labor' | 'equipment' | 'transport' | 'other' | 'waste';
export const RATE_COMPONENT_KINDS: RateComponentKind[] = ['material', 'labor', 'equipment', 'transport', 'other', 'waste'];

export interface RateComponent {
  id: string;
  kind: RateComponentKind;
  name: string;
  quantity: number;
  unit: string;
  rate: number;
  note?: string;
}

export interface CostRate {
  id: string;
  name: string;
  /** BOQ unit this rate applies to (per 1 unit). */
  unit: string;
  source: string;
  referenceDate: string;
  assumptions: string;
  components: RateComponent[];
}

export interface TaxRate {
  id: string;
  name: string;
  percent: number;
}

export interface CostSettings {
  currency: string;
  overheadPct: number;
  profitPct: number;
  contingencyPct: number;
  taxes: TaxRate[];
  roundingDecimals: number;
}

export interface CostEstimateItem {
  itemId: string;
  code: string;
  description: string;
  category: string;
  unit: string;
  /** Engineering quantity snapshot when the rate was applied or last recalculated. */
  quantity: number;
  source: string;
  unitRate: number;
  components: RateComponent[];
  rateId?: string;
  rateName?: string;
  rateSource: string;
  referenceDate: string;
  notes: string;
  assumptions: string;
  costCode?: string;
}

export interface CostingState {
  settings: CostSettings;
  estimates: CostEstimateItem[];
  rateLibrary: CostRate[];
  updatedAt: string | null;
}

export function createDefaultCostSettings(): CostSettings {
  return {
    currency: 'ETB',
    overheadPct: 0,
    profitPct: 0,
    contingencyPct: 0,
    taxes: [],
    roundingDecimals: 2,
  };
}

export function createEmptyCosting(): CostingState {
  return { settings: createDefaultCostSettings(), estimates: [], rateLibrary: [], updatedAt: null };
}

function cloneComponent(c: RateComponent): RateComponent {
  return { ...c };
}

function cloneRate(rate: CostRate): CostRate {
  return { ...rate, components: rate.components.map(cloneComponent) };
}

function cloneEstimate(e: CostEstimateItem): CostEstimateItem {
  return { ...e, components: e.components.map(cloneComponent) };
}

export function cloneCosting(s: CostingState): CostingState {
  return {
    settings: { ...s.settings, taxes: s.settings.taxes.map((t) => ({ ...t })) },
    estimates: s.estimates.map(cloneEstimate),
    rateLibrary: s.rateLibrary.map(cloneRate),
    updatedAt: s.updatedAt,
  };
}

// ---- Validation ----------------------------------------------------------

export function validateRateComponent(c: RateComponent): string[] {
  const errors: string[] = [];
  if (!c || typeof c !== 'object') return ['Component is missing.'];
  if (!RATE_COMPONENT_KINDS.includes(c.kind)) errors.push('Unknown component kind.');
  if (typeof c.name !== 'string' || !c.name.trim()) errors.push('Component name is required.');
  if (typeof c.quantity !== 'number' || !Number.isFinite(c.quantity) || c.quantity < 0) errors.push('Component quantity must be a non-negative finite number.');
  if (typeof c.rate !== 'number' || !Number.isFinite(c.rate) || c.rate < 0) errors.push('Component rate must be a non-negative finite number.');
  if (typeof c.unit !== 'string' || !c.unit.trim()) errors.push('Component unit is required.');
  return errors;
}

/** Sum all direct rate components. Returns any component errors. */
export function rateComponentsTotal(components: readonly RateComponent[]): { total: number; errors: string[] } {
  let total = 0;
  const errors: string[] = [];
  components.forEach((c, index) => {
    const issues = validateRateComponent(c);
    if (issues.length) {
      for (const issue of issues) errors.push(`Component ${index + 1}: ${issue}`);
    } else {
      total += c.quantity * c.rate;
    }
  });
  if (!Number.isFinite(total)) {
    errors.push('Component total is not finite.');
    return { total: 0, errors };
  }
  return { total, errors };
}

export function validateCostRate(rate: CostRate): string[] {
  const errors: string[] = [];
  if (!rate || typeof rate !== 'object') return ['Rate is missing.'];
  if (typeof rate.name !== 'string' || !rate.name.trim()) errors.push('Rate name is required.');
  if (typeof rate.unit !== 'string' || !BOQ_UNITS.has(rate.unit)) errors.push('Rate unit must be a supported BOQ unit (length, area, volume, or count).');
  if (typeof rate.source !== 'string' || !rate.source.trim()) errors.push('Rate source is required.');
  if (typeof rate.referenceDate !== 'string' || !rate.referenceDate.trim()) errors.push('Rate reference date is required.');
  if (!Array.isArray(rate.components) || rate.components.length === 0) {
    errors.push('Rate needs at least one cost component.');
  } else {
    const { errors: componentErrors } = rateComponentsTotal(rate.components);
    errors.push(...componentErrors);
  }
  return errors;
}

/** Return an error when another rate has the same name and unit (case-insensitive). */
export function duplicateRateError(rates: readonly CostRate[], rate: CostRate): string | null {
  const key = `${rate.name.trim().toLowerCase()}|${rate.unit}`;
  const existing = rates.find((r) => r.id !== rate.id && `${r.name.trim().toLowerCase()}|${r.unit}` === key);
  return existing ? `A rate named "${rate.name.trim()}" for unit "${rate.unit}" already exists.` : null;
}

export function validateCostSettings(settings: CostSettings): string[] {
  const errors: string[] = [];
  if (typeof settings.currency !== 'string' || !settings.currency.trim()) errors.push('Currency is required.');
  const pct = (value: number, label: string) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) errors.push(`${label} percentage must be a number from 0 to 100.`);
  };
  pct(settings.overheadPct, 'Overhead');
  pct(settings.profitPct, 'Profit');
  pct(settings.contingencyPct, 'Contingency');
  if (!Number.isInteger(settings.roundingDecimals) || settings.roundingDecimals < 0 || settings.roundingDecimals > 4) {
    errors.push('Rounding decimals must be an integer from 0 to 4.');
  }
  if (!Array.isArray(settings.taxes)) {
    errors.push('Taxes list is invalid.');
  } else {
    settings.taxes.forEach((tax, index) => {
      if (!tax || typeof tax.name !== 'string' || !tax.name.trim()) errors.push(`Tax ${index + 1} needs a name.`);
      if (!tax || typeof tax.percent !== 'number' || !Number.isFinite(tax.percent) || tax.percent < 0 || tax.percent > 100) {
        errors.push(`Tax ${index + 1} percentage must be a number from 0 to 100.`);
      }
    });
  }
  return errors;
}

// ---- Rate calculations and state operations ------------------------------

export function updateCostSettings(state: CostingState, patch: Partial<CostSettings>, now = nowIso()): CostingState {
  const s = state.settings;
  const settings: CostSettings = {
    currency: patch.currency ?? s.currency,
    overheadPct: patch.overheadPct ?? s.overheadPct,
    profitPct: patch.profitPct ?? s.profitPct,
    contingencyPct: patch.contingencyPct ?? s.contingencyPct,
    taxes: patch.taxes ? patch.taxes.map((t) => ({ ...t })) : s.taxes.map((t) => ({ ...t })),
    roundingDecimals: patch.roundingDecimals ?? s.roundingDecimals,
  };
  return { ...cloneCosting(state), settings, updatedAt: now };
}

export function saveLibraryRate(state: CostingState, rate: CostRate, now = nowIso()): { ok: boolean; error?: string; state: CostingState } {
  const errors = validateCostRate(rate);
  if (errors.length) return { ok: false, error: errors.join(' '), state };
  const duplicate = duplicateRateError(state.rateLibrary, rate);
  if (duplicate) return { ok: false, error: duplicate, state };
  const cloned = cloneRate(rate);
  const exists = state.rateLibrary.some((r) => r.id === rate.id);
  const rateLibrary = exists
    ? state.rateLibrary.map((r) => (r.id === rate.id ? cloned : cloneRate(r)))
    : [...state.rateLibrary.map(cloneRate), cloned];
  return { ok: true, state: { ...cloneCosting(state), rateLibrary, updatedAt: now } };
}

export function deleteLibraryRate(state: CostingState, rateId: string, now = nowIso()): CostingState {
  return {
    ...cloneCosting(state),
    rateLibrary: state.rateLibrary.filter((r) => r.id !== rateId).map(cloneRate),
    updatedAt: now,
  };
}

function blankEstimate(item: BoqItem): CostEstimateItem {
  return {
    itemId: item.id,
    code: item.code,
    description: item.description,
    category: item.category,
    unit: item.unit,
    quantity: item.quantity,
    source: item.source,
    unitRate: 0,
    components: [],
    rateSource: '',
    referenceDate: '',
    notes: '',
    assumptions: '',
  };
}

function upsertEstimate(state: CostingState, estimate: CostEstimateItem, now: string): CostingState {
  const exists = state.estimates.some((e) => e.itemId === estimate.itemId);
  const estimates = exists
    ? state.estimates.map((e) => (e.itemId === estimate.itemId ? cloneEstimate(estimate) : cloneEstimate(e)))
    : [...state.estimates.map(cloneEstimate), cloneEstimate(estimate)];
  return { ...cloneCosting(state), estimates, updatedAt: now };
}

/** Apply a rate library entry to a BOQ item as an independent snapshot. */
export function applyRateFromLibrary(
  state: CostingState,
  item: BoqItem,
  rateId: string,
  now = nowIso(),
): { ok: boolean; error?: string; state: CostingState } {
  const itemError = boqItemError(item);
  if (itemError) return { ok: false, error: `BOQ item is invalid: ${itemError}.`, state };
  const rate = state.rateLibrary.find((r) => r.id === rateId);
  if (!rate) return { ok: false, error: 'Rate not found in the rate library.', state };
  const rateErrors = validateCostRate(rate);
  if (rateErrors.length) return { ok: false, error: rateErrors.join(' '), state };
  if (rate.unit !== item.unit) {
    return { ok: false, error: `Unit mismatch: rate "${rate.name}" is per ${rate.unit}, but the BOQ item uses ${item.unit}.`, state };
  }
  const { total, errors } = rateComponentsTotal(rate.components);
  if (errors.length) return { ok: false, error: errors.join(' '), state };
  const existing = state.estimates.find((e) => e.itemId === item.id);
  const base = existing ? cloneEstimate(existing) : blankEstimate(item);
  const estimate: CostEstimateItem = {
    ...base,
    code: item.code,
    description: item.description,
    category: item.category,
    unit: item.unit,
    quantity: item.quantity,
    source: item.source,
    unitRate: total,
    components: rate.components.map(cloneComponent),
    rateId: rate.id,
    rateName: rate.name,
    rateSource: rate.source,
    referenceDate: rate.referenceDate,
    assumptions: rate.assumptions.trim() ? rate.assumptions : base.assumptions,
  };
  return { ok: true, state: upsertEstimate(state, estimate, now) };
}

/** Set a direct unit rate. Clears component analysis because it no longer describes the rate. */
export function setDirectUnitRate(
  state: CostingState,
  item: BoqItem,
  unitRate: number,
  now = nowIso(),
): { ok: boolean; error?: string; state: CostingState } {
  const itemError = boqItemError(item);
  if (itemError) return { ok: false, error: `BOQ item is invalid: ${itemError}.`, state };
  if (typeof unitRate !== 'number' || !Number.isFinite(unitRate) || unitRate < 0) {
    return { ok: false, error: 'Unit rate must be a non-negative finite number.', state };
  }
  const existing = state.estimates.find((e) => e.itemId === item.id);
  const base = existing ? cloneEstimate(existing) : blankEstimate(item);
  const estimate: CostEstimateItem = {
    ...base,
    code: item.code,
    description: item.description,
    category: item.category,
    unit: item.unit,
    quantity: item.quantity,
    source: item.source,
    unitRate,
    components: [],
    rateId: undefined,
    rateName: undefined,
  };
  return { ok: true, state: upsertEstimate(state, estimate, now) };
}

/** Replace the rate analysis components and derive the unit rate from their sum. */
export function setEstimateComponents(
  state: CostingState,
  item: BoqItem,
  components: readonly RateComponent[],
  now = nowIso(),
): { ok: boolean; error?: string; state: CostingState } {
  const itemError = boqItemError(item);
  if (itemError) return { ok: false, error: `BOQ item is invalid: ${itemError}.`, state };
  if (!Array.isArray(components) || components.length === 0) {
    return { ok: false, error: 'Add at least one rate component, or enter a direct unit rate.', state };
  }
  const { total, errors } = rateComponentsTotal(components);
  if (errors.length) return { ok: false, error: errors.join(' '), state };
  const existing = state.estimates.find((e) => e.itemId === item.id);
  const base = existing ? cloneEstimate(existing) : blankEstimate(item);
  const estimate: CostEstimateItem = {
    ...base,
    code: item.code,
    description: item.description,
    category: item.category,
    unit: item.unit,
    quantity: item.quantity,
    source: item.source,
    unitRate: total,
    components: components.map(cloneComponent),
  };
  return { ok: true, state: upsertEstimate(state, estimate, now) };
}

export function updateEstimateMeta(
  state: CostingState,
  itemId: string,
  patch: Partial<Pick<CostEstimateItem, 'notes' | 'assumptions' | 'costCode' | 'rateSource' | 'referenceDate'>>,
  now = nowIso(),
): CostingState {
  if (!state.estimates.some((e) => e.itemId === itemId)) return state;
  const estimates = state.estimates.map((e) => {
    if (e.itemId !== itemId) return cloneEstimate(e);
    const next = cloneEstimate(e);
    if (patch.notes !== undefined) next.notes = patch.notes;
    if (patch.assumptions !== undefined) next.assumptions = patch.assumptions;
    if (patch.costCode !== undefined) next.costCode = patch.costCode;
    if (patch.rateSource !== undefined) next.rateSource = patch.rateSource;
    if (patch.referenceDate !== undefined) next.referenceDate = patch.referenceDate;
    return next;
  });
  return { ...cloneCosting(state), estimates, updatedAt: now };
}

export function removeEstimate(state: CostingState, itemId: string, now = nowIso()): CostingState {
  if (!state.estimates.some((e) => e.itemId === itemId)) return state;
  return {
    ...cloneCosting(state),
    estimates: state.estimates.filter((e) => e.itemId !== itemId).map(cloneEstimate),
    updatedAt: now,
  };
}

/**
 * Safely refresh estimate quantity snapshots from the current BOQ.
 * Only items with the same id, code, source and unit are updated. Rates and analysis stay unchanged.
 */
export function recalculateEstimates(
  state: CostingState,
  boq: readonly BoqItem[],
  now = nowIso(),
): { state: CostingState; updated: number; skipped: number } {
  const byId = new Map(boq.map((item) => [item.id, item]));
  let updated = 0;
  let skipped = 0;
  const estimates = state.estimates.map((e) => {
    const item = byId.get(e.itemId);
    if (!item || boqItemError(item) || item.code !== e.code || item.source !== e.source || item.unit !== e.unit) {
      skipped++;
      return cloneEstimate(e);
    }
    if (item.quantity !== e.quantity || item.description !== e.description || item.category !== e.category) {
      updated++;
      return { ...cloneEstimate(e), quantity: item.quantity, description: item.description, category: item.category };
    }
    return cloneEstimate(e);
  });
  if (updated === 0) return { state, updated, skipped };
  return { state: { ...cloneCosting(state), estimates, updatedAt: now }, updated, skipped };
}

// ---- Project cost calculation -------------------------------------------

export type CostRowStatus = 'ok' | 'missing-rate' | 'invalid' | 'stale';

export interface CostWarning {
  kind: string;
  itemId?: string;
  code?: string;
  message: string;
}

export interface CostRow {
  itemId: string;
  code: string;
  description: string;
  category: string;
  unit: string;
  /** Current BOQ quantity. */
  quantity: number;
  /** Quantity snapshot used by the estimate. */
  estimatedQuantity: number | null;
  unitRate: number | null;
  total: number | null;
  status: CostRowStatus;
  estimate: CostEstimateItem | null;
  warnings: CostWarning[];
}

export interface CostCategoryTotal {
  category: string;
  amount: number;
}

export interface CostTaxLine {
  name: string;
  percent: number;
  amount: number;
}

export interface CostDriver {
  itemId: string;
  code: string;
  description: string;
  total: number;
  sharePct: number;
}

export interface CostSummary {
  settings: CostSettings;
  currency: string;
  roundingDecimals: number;
  estimateDate: string | null;
  rows: CostRow[];
  byCategory: CostCategoryTotal[];
  costDrivers: CostDriver[];
  directSubtotal: number;
  overheadPct: number;
  overhead: number;
  profitPct: number;
  profit: number;
  contingencyPct: number;
  contingency: number;
  preTaxTotal: number;
  taxes: CostTaxLine[];
  taxTotal: number;
  grandTotal: number;
  missingRateCount: number;
  invalidCount: number;
  staleCount: number;
  orphanCount: number;
  complete: boolean;
  warnings: CostWarning[];
}

function safePct(value: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 ? value : 0;
}

function safeDecimals(value: number): number {
  return Number.isInteger(value) && value >= 0 && value <= 4 ? value : 2;
}

/**
 * Calculate BOQ item totals and the project cost summary.
 *
 * Percentage order:
 * 1. Direct cost = sum of (BOQ quantity x unit rate).
 * 2. Overhead = direct cost x overhead%.
 * 3. Profit = (direct cost + overhead) x profit%.
 * 4. Contingency = (direct cost + overhead + profit) x contingency%.
 * 5. Each tax = (direct cost + overhead + profit + contingency) x tax%. Taxes are additive.
 * 6. Grand total = pre-tax total + all taxes.
 */
export function calculateCostSummary(boq: readonly BoqItem[], costing: CostingState): CostSummary {
  const settings = costing.settings;
  const warnings: CostWarning[] = validateCostSettings(settings).map((message) => ({ kind: 'invalid-settings', message }));
  const currency = typeof settings.currency === 'string' && settings.currency.trim() ? settings.currency.trim() : 'ETB';
  const roundingDecimals = safeDecimals(settings.roundingDecimals);
  const estimatesByItem = new Map<string, CostEstimateItem>();
  for (const estimate of costing.estimates) {
    if (!estimatesByItem.has(estimate.itemId)) estimatesByItem.set(estimate.itemId, estimate);
  }
  const rows: CostRow[] = [];

  for (const item of boq) {
    const rowWarnings: CostWarning[] = [];
    const estimate = item && typeof item === 'object' ? estimatesByItem.get(item.id) ?? null : null;
    let status: CostRowStatus = 'ok';
    let total: number | null = null;
    let estimatedQuantity: number | null = null;
    let unitRate: number | null = null;
    const addWarning = (kind: string, message: string) => {
      rowWarnings.push({ kind, itemId: item?.id, code: item?.code, message });
    };
    const itemError = item ? boqItemError(item) : 'BOQ item is missing';
    if (itemError) {
      status = 'invalid';
      addWarning('invalid-quantity', `Invalid BOQ quantity or unit: ${itemError}.`);
    } else if (!estimate) {
      status = 'missing-rate';
      addWarning('missing-rate', 'Missing unit rate.');
    } else {
      estimatedQuantity = estimate.quantity;
      unitRate = estimate.unitRate;
      const estimateErrors: string[] = [];
      if (typeof estimate.quantity !== 'number' || !Number.isFinite(estimate.quantity)) estimateErrors.push('Stored estimated quantity is not finite.');
      if (typeof estimate.unitRate !== 'number' || !Number.isFinite(estimate.unitRate) || estimate.unitRate < 0) estimateErrors.push('Unit rate must be a non-negative finite number.');
      if (Array.isArray(estimate.components) && estimate.components.length > 0) {
        const { total: componentTotal, errors } = rateComponentsTotal(estimate.components);
        if (errors.length) estimateErrors.push(...errors.map((e) => `Rate analysis: ${e}`));
        else if (Number.isFinite(estimate.unitRate) && Math.abs(componentTotal - estimate.unitRate) > 1e-9 * Math.max(1, Math.abs(estimate.unitRate))) {
          estimateErrors.push('Rate analysis total does not match the unit rate.');
        }
      }
      if (estimateErrors.length) {
        status = 'invalid';
        for (const message of estimateErrors) addWarning('invalid-estimate', message);
      } else {
        const sameIdentity = estimate.code === item.code && estimate.source === item.source && estimate.unit === item.unit;
        if (!sameIdentity) {
          status = 'stale';
          addWarning('stale-item', 'Estimate belongs to a different BOQ item. Reapply the rate.');
        } else {
          if (estimate.quantity !== item.quantity) {
            status = 'stale';
            addWarning('stale-quantity', `BOQ quantity changed from ${estimate.quantity} to ${item.quantity} since the rate was applied. Recalculate estimates.`);
          }
          if (estimate.description !== item.description) {
            status = 'stale';
            addWarning('stale-item', 'BOQ description changed since the rate was applied. Recalculate estimates.');
          }
          if (estimate.category !== item.category) {
            status = 'stale';
            addWarning('stale-item', 'BOQ category changed since the rate was applied. Recalculate estimates.');
          }
          const amount = estimate.quantity * estimate.unitRate;
          if (!Number.isFinite(amount)) {
            status = 'invalid';
            addWarning('invalid-estimate', 'Item total is not finite.');
          } else {
            total = amount;
          }
        }
      }
    }
    warnings.push(...rowWarnings);
    rows.push({
      itemId: item?.id ?? '',
      code: item?.code ?? '',
      description: item?.description ?? '',
      category: item?.category ?? '',
      unit: item?.unit ?? '',
      quantity: item && typeof item.quantity === 'number' ? item.quantity : NaN,
      estimatedQuantity,
      unitRate,
      total,
      status,
      estimate,
      warnings: rowWarnings,
    });
  }

  const boqIds = new Set(boq.filter((i) => i && typeof i === 'object').map((i) => i.id));
  let orphanCount = 0;
  for (const estimate of costing.estimates) {
    if (!boqIds.has(estimate.itemId)) {
      orphanCount++;
      warnings.push({ kind: 'orphan-estimate', itemId: estimate.itemId, code: estimate.code, message: `Estimate for BOQ item "${estimate.code || estimate.itemId}" is no longer in the BOQ.` });
    }
  }

  const directSubtotal = rows.reduce((sum, row) => sum + (row.total ?? 0), 0);
  const overheadPct = safePct(settings.overheadPct);
  const profitPct = safePct(settings.profitPct);
  const contingencyPct = safePct(settings.contingencyPct);
  const overhead = directSubtotal * (overheadPct / 100);
  const profit = (directSubtotal + overhead) * (profitPct / 100);
  const contingency = (directSubtotal + overhead + profit) * (contingencyPct / 100);
  const preTaxTotal = directSubtotal + overhead + profit + contingency;
  const taxList = Array.isArray(settings.taxes) ? settings.taxes : [];
  const taxes: CostTaxLine[] = taxList.map((tax, index) => {
    const percent = safePct(tax?.percent);
    return {
      name: typeof tax?.name === 'string' && tax.name.trim() ? tax.name.trim() : `Tax ${index + 1}`,
      percent,
      amount: preTaxTotal * (percent / 100),
    };
  });
  const taxTotal = taxes.reduce((sum, tax) => sum + tax.amount, 0);
  const grandTotal = preTaxTotal + taxTotal;

  const categoryMap = new Map<string, number>();
  for (const row of rows) {
    if (row.total === null) continue;
    const key = row.category || 'Uncategorised';
    categoryMap.set(key, (categoryMap.get(key) ?? 0) + row.total);
  }
  const byCategory = Array.from(categoryMap, ([category, amount]) => ({ category, amount }))
    .sort((a, b) => b.amount - a.amount || a.category.localeCompare(b.category));

  const costDrivers = rows
    .filter((row) => row.total !== null)
    .map((row) => ({
      itemId: row.itemId,
      code: row.code,
      description: row.description,
      total: row.total as number,
      sharePct: directSubtotal !== 0 ? ((row.total as number) / directSubtotal) * 100 : 0,
    }))
    .sort((a, b) => b.total - a.total)
    .slice(0, 5);

  const missingRateCount = rows.filter((r) => r.status === 'missing-rate').length;
  const invalidCount = rows.filter((r) => r.status === 'invalid').length;
  const staleCount = rows.filter((r) => r.status === 'stale').length;
  const complete = rows.length > 0 && rows.every((r) => r.status === 'ok') && warnings.length === 0 && orphanCount === 0;

  return {
    settings: { ...settings, taxes: settings.taxes ? settings.taxes.map((t) => ({ ...t })) : [] },
    currency,
    roundingDecimals,
    estimateDate: costing.updatedAt,
    rows,
    byCategory,
    costDrivers,
    directSubtotal,
    overheadPct,
    overhead,
    profitPct,
    profit,
    contingencyPct,
    contingency,
    preTaxTotal,
    taxes,
    taxTotal,
    grandTotal,
    missingRateCount,
    invalidCount,
    staleCount,
    orphanCount,
    complete,
    warnings,
  };
}

/** Round a monetary value for display/export only. */
export function roundCostAmount(value: number, decimals = 2): number {
  if (!Number.isFinite(value)) return 0;
  const d = Number.isInteger(decimals) && decimals >= 0 && decimals <= 4 ? decimals : 2;
  const rounded = Number(value.toFixed(d));
  return rounded === 0 ? 0 : rounded;
}

/** Format a monetary value with fixed configured decimals (no grouping, locale-independent). */
export function formatCostNumber(value: number, decimals = 2): string {
  if (!Number.isFinite(value)) return 'Invalid';
  const d = Number.isInteger(decimals) && decimals >= 0 && decimals <= 4 ? decimals : 2;
  const rounded = roundCostAmount(value, d);
  return rounded.toFixed(d);
}

export function formatCostAmount(value: number, currency: string, decimals = 2): string {
  return `${currency} ${formatCostNumber(value, decimals)}`;
}

// ---- Native sanitisation -------------------------------------------------

function sanitizeComponents(raw: unknown, warnings: string[], label: string): RateComponent[] {
  if (!Array.isArray(raw)) return [];
  const out: RateComponent[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') {
      warnings.push(`Skipped an invalid component in ${label}.`);
      continue;
    }
    const r = entry as Record<string, unknown>;
    const kind = RATE_COMPONENT_KINDS.includes(r.kind as RateComponentKind) ? (r.kind as RateComponentKind) : null;
    const quantity = typeof r.quantity === 'number' && Number.isFinite(r.quantity) ? r.quantity : null;
    const rate = typeof r.rate === 'number' && Number.isFinite(r.rate) ? r.rate : null;
    if (!kind || quantity === null || rate === null) {
      warnings.push(`Skipped an invalid component in ${label}.`);
      continue;
    }
    out.push({
      id: typeof r.id === 'string' && r.id ? r.id : newId('rc'),
      kind,
      name: typeof r.name === 'string' ? r.name : '',
      quantity,
      unit: typeof r.unit === 'string' ? r.unit : '',
      rate,
      note: typeof r.note === 'string' ? r.note : undefined,
    });
  }
  return out;
}

export function sanitizeCosting(raw: unknown, warnings: string[]): CostingState {
  const defaults = createEmptyCosting();
  if (!raw || typeof raw !== 'object') return defaults;
  const r = raw as Record<string, unknown>;
  const rs = r.settings && typeof r.settings === 'object' ? (r.settings as Record<string, unknown>) : {};
  const finiteOr = (value: unknown, fallback: number, label: string): number => {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (value !== undefined) warnings.push(`${label} was invalid; used ${fallback}.`);
    return fallback;
  };
  const taxes: TaxRate[] = [];
  if (Array.isArray(rs.taxes)) {
    for (const entry of rs.taxes) {
      if (!entry || typeof entry !== 'object') {
        warnings.push('Skipped an invalid tax entry.');
        continue;
      }
      const t = entry as Record<string, unknown>;
      const percent = typeof t.percent === 'number' && Number.isFinite(t.percent) ? t.percent : 0;
      if (percent !== t.percent) warnings.push('Skipped a tax entry with an invalid percentage.');
      taxes.push({
        id: typeof t.id === 'string' && t.id ? t.id : newId('tax'),
        name: typeof t.name === 'string' ? t.name : '',
        percent,
      });
    }
  } else if (rs.taxes !== undefined) {
    warnings.push('Tax settings were invalid and were ignored.');
  }
  const settings: CostSettings = {
    currency: typeof rs.currency === 'string' ? rs.currency : defaults.settings.currency,
    overheadPct: finiteOr(rs.overheadPct, 0, 'Overhead percentage'),
    profitPct: finiteOr(rs.profitPct, 0, 'Profit percentage'),
    contingencyPct: finiteOr(rs.contingencyPct, 0, 'Contingency percentage'),
    taxes,
    roundingDecimals: finiteOr(rs.roundingDecimals, 2, 'Rounding decimals'),
  };

  const estimates: CostEstimateItem[] = [];
  const seenItems = new Set<string>();
  if (Array.isArray(r.estimates)) {
    for (const entry of r.estimates) {
      if (!entry || typeof entry !== 'object') {
        warnings.push('Skipped an invalid cost estimate entry.');
        continue;
      }
      const e = entry as Record<string, unknown>;
      if (typeof e.itemId !== 'string' || !e.itemId || seenItems.has(e.itemId)) {
        warnings.push('Skipped a cost estimate without a unique BOQ item id.');
        continue;
      }
      if (typeof e.quantity !== 'number' || !Number.isFinite(e.quantity) || typeof e.unitRate !== 'number' || !Number.isFinite(e.unitRate)) {
        warnings.push(`Skipped cost estimate "${String(e.code ?? e.itemId)}" with invalid quantity or rate.`);
        continue;
      }
      seenItems.add(e.itemId);
      const str = (v: unknown) => (typeof v === 'string' ? v : '');
      const components = sanitizeComponents(e.components, warnings, `cost estimate "${str(e.code) || e.itemId}"`);
      estimates.push({
        itemId: e.itemId,
        code: str(e.code),
        description: str(e.description),
        category: str(e.category),
        unit: str(e.unit),
        quantity: e.quantity,
        source: str(e.source),
        unitRate: e.unitRate,
        components,
        rateId: typeof e.rateId === 'string' ? e.rateId : undefined,
        rateName: typeof e.rateName === 'string' ? e.rateName : undefined,
        rateSource: str(e.rateSource),
        referenceDate: str(e.referenceDate),
        notes: str(e.notes),
        assumptions: str(e.assumptions),
        costCode: typeof e.costCode === 'string' ? e.costCode : undefined,
      });
    }
  }

  const rateLibrary: CostRate[] = [];
  const seenRateIds = new Set<string>();
  const seenRateKeys = new Set<string>();
  if (Array.isArray(r.rateLibrary)) {
    for (const entry of r.rateLibrary) {
      if (!entry || typeof entry !== 'object') {
        warnings.push('Skipped an invalid rate library entry.');
        continue;
      }
      const rate = entry as Record<string, unknown>;
      if (typeof rate.id !== 'string' || !rate.id || typeof rate.name !== 'string' || !rate.name.trim()) {
        warnings.push('Skipped a rate without an id or name.');
        continue;
      }
      if (seenRateIds.has(rate.id)) {
        warnings.push(`Skipped duplicate rate id "${rate.id}".`);
        continue;
      }
      const key = `${rate.name.trim().toLowerCase()}|${typeof rate.unit === 'string' ? rate.unit : ''}`;
      if (seenRateKeys.has(key)) {
        warnings.push(`Skipped duplicate rate "${rate.name}".`);
        continue;
      }
      seenRateIds.add(rate.id);
      seenRateKeys.add(key);
      rateLibrary.push({
        id: rate.id,
        name: rate.name,
        unit: typeof rate.unit === 'string' ? rate.unit : '',
        source: typeof rate.source === 'string' ? rate.source : '',
        referenceDate: typeof rate.referenceDate === 'string' ? rate.referenceDate : '',
        assumptions: typeof rate.assumptions === 'string' ? rate.assumptions : '',
        components: sanitizeComponents(rate.components, warnings, `rate "${rate.name}"`),
      });
    }
  }

  return {
    settings,
    estimates,
    rateLibrary,
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : null,
  };
}
