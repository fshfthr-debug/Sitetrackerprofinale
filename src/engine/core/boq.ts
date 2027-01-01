import type { DrawingDocument } from './document';
import { LENGTH_UNITS, TO_METERS, isLengthUnit } from './units';
import { isCorridorStale, type Corridor } from './corridor';
import { crsUnitWarnings, isGeographicCrs } from './crs';

export interface BoqItem {
  id: string;
  code: string;
  category: string;
  description: string;
  unit: string;
  quantity: number;
  source: string;
  /** Calculation method used to derive the quantity, where applicable. */
  method?: string;
  /** Drawing CRS when the BOQ was generated; used to detect a projection change. */
  crs?: string | null;
}

export interface BoqGenerationOptions {
  /** Include quantities from stale corridors. Off by default: stale quantities are not presented as current. */
  allowStaleCorridors?: boolean;
}

export interface BoqGenerationResult {
  items: BoqItem[];
  warnings: string[];
  skippedCorridors: string[];
}

export interface BoqReconciliationCheck {
  itemId: string;
  code: string;
  corridorId: string;
  itemQuantity: number;
  authoritativeQuantity: number;
  difference: number;
  tolerance: number;
  ok: boolean;
}

export interface BoqReconciliation {
  ok: boolean;
  warnings: string[];
  checks: BoqReconciliationCheck[];
}

interface UnitFactors {
  length: number;
  area: number;
  volume: number;
}

/** Factors that convert corridor-unit lengths, areas and volumes to drawing units. */
function corridorUnitFactors(corridorUnits: string, drawingUnits: string): UnitFactors | null {
  if (!isLengthUnit(corridorUnits) || !isLengthUnit(drawingUnits)) return null;
  const length = TO_METERS[corridorUnits] / TO_METERS[drawingUnits];
  if (!Number.isFinite(length) || length <= 0) return null;
  return { length, area: length * length, volume: length * length * length };
}

/** Display precision for a BOQ item, based on its unit and engineering category. */
function boqDecimals(unit: string, category: string): number {
  if (unit === 'count') return 0;
  // Bulk earthwork is approximate; 0.1 m3 is the sensible reporting precision.
  if (category === 'Earthwork') return 1;
  return 2;
}

export const BOQ_UNITS = new Set<string>([
  'count',
  ...LENGTH_UNITS.flatMap((u) => [u, `${u}2`, `${u}3`]),
]);

/** Return a problem with a BOQ item, or null when it is valid. */
export function boqItemError(item: Pick<BoqItem, 'unit' | 'quantity'>): string | null {
  if (typeof item.quantity !== 'number' || !Number.isFinite(item.quantity)) return 'quantity is not a finite number';
  if (typeof item.unit !== 'string' || !BOQ_UNITS.has(item.unit)) return `unsupported unit "${String(item.unit ?? '')}"`;
  return null;
}

/** Format a BOQ quantity for display and export. Stored values are not changed. */
export function formatBoqQuantity(item: Pick<BoqItem, 'unit' | 'category' | 'quantity'>): string {
  if (boqItemError(item)) return 'Invalid';
  const q = item.quantity;
  const rounded = Number(q.toFixed(boqDecimals(item.unit, item.category)));
  if (rounded === 0 && q !== 0) {
    // Keep tiny non-zero values visible instead of showing them as zero.
    return String(Number(q.toPrecision(3)));
  }
  return String(rounded);
}

/** Legacy chord-based plan area from station edge polylines. Used only for files created before corridor quantities existed. */
function legacyPavementPlanArea(c: Corridor): number | null {
  if (!c.geometry) return null;
  const cl = c.geometry.centerline;
  const le = c.geometry.leftEdge;
  const re = c.geometry.rightEdge;
  if (cl.length < 2 || le.length !== cl.length || re.length !== cl.length) return null;
  let area = 0;
  for (let i = 0; i < cl.length - 1; i++) {
    const a = { x: le[i].x, y: le[i].y };
    const b = { x: re[i].x, y: re[i].y };
    const c1 = { x: le[i + 1].x, y: le[i + 1].y };
    const d = { x: re[i + 1].x, y: re[i + 1].y };
    const cross = (p: { x: number; y: number }, q: { x: number; y: number }) => p.x * q.y - p.y * q.x;
    area += Math.abs(cross({ x: b.x - a.x, y: b.y - a.y }, { x: c1.x - a.x, y: c1.y - a.y })) / 2;
    area += Math.abs(cross({ x: d.x - b.x, y: d.y - b.y }, { x: c1.x - b.x, y: c1.y - b.y })) / 2;
  }
  return Number.isFinite(area) && area > 0 ? area : null;
}

function legacyCenterlineLength(c: Corridor): number | null {
  if (!c.geometry || c.geometry.centerline.length < 2) return null;
  let length = 0;
  for (let i = 1; i < c.geometry.centerline.length; i++) {
    const a = c.geometry.centerline[i - 1];
    const b = c.geometry.centerline[i];
    length += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return Number.isFinite(length) && length > 0 ? length : null;
}

/**
 * Generate the bill of quantities from one authoritative source: each corridor's
 * generated earthwork and derived quantities. Stale corridor quantities are skipped.
 */
export function generateBoqWithReport(doc: DrawingDocument, options: BoqGenerationOptions = {}): BoqGenerationResult {
  const items: BoqItem[] = [];
  const warnings: string[] = [];
  const skippedCorridors: string[] = [];
  const u = doc.state.units;
  let n = 1;
  const nextId = () => `boq-${n++}`;

  for (const w of doc.crsUnitWarnings()) warnings.push(`CRS/unit mismatch: ${w}`);
  const geographic = isGeographicCrs(doc.state.crs);
  if (geographic) {
    warnings.push(`Drawing CRS ${doc.state.crs} is geographic (degrees); corridor quantities were not generated because planar lengths, areas and volumes are not valid in degrees.`);
  }

  for (const corridor of doc.orderedCorridors()) {
    const c = corridor;
    const alignment = c.alignmentId ? doc.getAlignment(c.alignmentId) ?? null : null;
    const profile = c.profileId ? doc.getProfile(c.profileId) ?? null : null;
    const surface = c.existingSurfaceId ? doc.getSurface(c.existingSurfaceId) ?? null : null;
    const assembly = c.assemblyId ? doc.getAssembly(c.assemblyId) ?? null : null;

    const stale = isCorridorStale(c, alignment, profile, surface, assembly);
    if (stale) {
      skippedCorridors.push(c.id);
      warnings.push(`Corridor "${c.name}" is stale: source objects, settings or calculation version changed after generation. Regenerate the corridor before generating quantities.`);
      if (!options.allowStaleCorridors) continue;
    }
    if (c.status === 'error' || (c.validation && !c.validation.ok)) {
      warnings.push(`Corridor "${c.name}" has validation errors or status "error"; its quantities were not generated.`);
      continue;
    }
    if (geographic) continue;
    const factors = corridorUnitFactors(c.units, u);
    if (!factors) {
      warnings.push(`Corridor "${c.name}" uses units "${c.units}" which cannot be converted to drawing units "${u}"; quantities were not generated.`);
      continue;
    }
    if (Math.abs(factors.length - 1) > 1e-12) {
      warnings.push(`Corridor "${c.name}" quantities use units "${c.units}" and were converted to drawing units "${u}" (length factor ${factors.length}).`);
    }
    for (const w of c.validation?.warnings ?? []) if (w) warnings.push(`Corridor "${c.name}": ${w}`);

    const ew = c.earthwork;
    const cut = ew?.cutVolume;
    const fill = ew?.fillVolume;
    const hasCut = typeof cut === 'number' && Number.isFinite(cut);
    const hasFill = typeof fill === 'number' && Number.isFinite(fill);

    if (hasCut) {
      items.push({
        id: nextId(),
        code: 'EW-CUT',
        category: 'Earthwork',
        description: `Corridor "${c.name}" cut volume`,
        unit: `${u}3`,
        quantity: (cut as number) * factors.volume,
        source: `corridor:${c.id}`,
        method: `corridor:earthwork:${ew?.method ?? 'average-end-area'}`,
      });
    }
    if (hasFill) {
      items.push({
        id: nextId(),
        code: 'EW-FILL',
        category: 'Earthwork',
        description: `Corridor "${c.name}" fill volume`,
        unit: `${u}3`,
        quantity: (fill as number) * factors.volume,
        source: `corridor:${c.id}`,
        method: `corridor:earthwork:${ew?.method ?? 'average-end-area'}`,
      });
    }
    // Net earthwork only when both cut and fill are known (avoid fabricating zero from missing terrain).
    if (hasCut && hasFill) {
      items.push({
        id: nextId(),
        code: 'EW-NET',
        category: 'Earthwork',
        description: `Corridor "${c.name}" net earthwork (cut - fill)`,
        unit: `${u}3`,
        quantity: ((cut as number) - (fill as number)) * factors.volume,
        source: `corridor:${c.id}`,
        method: `corridor:earthwork:${ew?.method ?? 'average-end-area'}`,
      });
    }

    // Pavement quantities come from the corridor's authoritative derived quantities.
    if (c.quantities && c.quantities.pavementPlanArea !== null) {
      for (const layer of c.quantities.layers) {
        items.push({
          id: nextId(),
          code: `PV-${layer.layerId.toUpperCase()}`,
          category: 'Pavement',
          description: `Corridor "${c.name}" pavement layer "${layer.name || layer.layerId}"`,
          unit: `${u}3`,
          quantity: layer.volume * factors.volume,
          source: `corridor:${c.id}:assembly:${c.assemblyId ?? 'none'}:layer:${layer.layerId}`,
          method: `corridor:${c.quantities.pavementAreaMethod} x thickness`,
        });
      }
    } else if (c.quantities && c.quantities.pavementPlanArea === null) {
      warnings.push(`Corridor "${c.name}" has no valid pavement plan area${c.quantities.warnings.length ? `: ${c.quantities.warnings.join(' ')}` : '.'}`);
    } else if (assembly && c.geometry) {
      const area = legacyPavementPlanArea(c);
      if (area !== null) {
        warnings.push(`Corridor "${c.name}" has no stored derived quantities; pavement plan area uses the legacy station-polyline (chord) approximation. Regenerate the corridor for exact curved-area quantities.`);
        for (const layer of assembly.pavementLayers) {
          if (!(layer.thickness > 0)) continue;
          items.push({
            id: nextId(),
            code: `PV-${layer.id.toUpperCase()}`,
            category: 'Pavement',
            description: `Corridor "${c.name}" pavement layer "${layer.name || layer.id}"`,
            unit: `${u}3`,
            quantity: area * layer.thickness * factors.volume,
            source: `corridor:${c.id}:assembly:${assembly.id}:layer:${layer.id}`,
            method: 'legacy plan-area from station polyline (chord approximation) x thickness',
          });
        }
      }
    }

    // Corridor centreline length from the alignment station distance, with legacy fallback.
    if (c.quantities && c.quantities.centerlineLength !== null) {
      items.push({
        id: nextId(),
        code: 'CL-LENGTH',
        category: 'Corridor',
        description: `Corridor "${c.name}" centreline length`,
        unit: u,
        quantity: c.quantities.centerlineLength * factors.length,
        source: `corridor:${c.id}`,
        method: `corridor:${c.quantities.centerlineLengthMethod}`,
      });
    } else if (!c.quantities) {
      const length = legacyCenterlineLength(c);
      if (length !== null) {
        warnings.push(`Corridor "${c.name}" has no stored derived quantities; centreline length uses the station-polyline (chord) approximation. Regenerate the corridor for the alignment distance.`);
        items.push({
          id: nextId(),
          code: 'CL-LENGTH',
          category: 'Corridor',
          description: `Corridor "${c.name}" centreline length`,
          unit: u,
          quantity: length * factors.length,
          source: `corridor:${c.id}`,
          method: 'legacy centerline polyline length',
        });
      }
    }
  }

  // Survey point count.
  const pointCount = Array.from(doc.entityList()).filter((e) => e.type === 'point').length;
  if (pointCount > 0) {
    items.push({
      id: nextId(),
      code: 'SV-POINTS',
      category: 'Survey',
      description: 'Survey point count',
      unit: 'count',
      quantity: pointCount,
      source: 'entities',
      method: 'entity count (type=point)',
    });
  }

  const crs = doc.state.crs ?? null;
  return { items: items.map((item) => ({ ...item, crs })), warnings, skippedCorridors };
}

export function generateBoq(doc: DrawingDocument, options: BoqGenerationOptions = {}): BoqItem[] {
  return generateBoqWithReport(doc, options).items;
}

function corridorIdFromSource(source: string): string | null {
  const m = /^corridor:([^:]+)/.exec(source);
  return m ? m[1] : null;
}

/** Authoritative value for a corridor-derived BOQ item, converted to drawing units. */
function authoritativeQuantity(c: Corridor, item: BoqItem, factors: UnitFactors): { value: number; tolerance: number } | null {
  const tol = (value: number) => 1e-9 * Math.max(1, Math.abs(value));
  if (item.code === 'EW-CUT') {
    const v = c.earthwork?.cutVolume;
    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    const value = v * factors.volume;
    return { value, tolerance: tol(value) };
  }
  if (item.code === 'EW-FILL') {
    const v = c.earthwork?.fillVolume;
    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    const value = v * factors.volume;
    return { value, tolerance: tol(value) };
  }
  if (item.code === 'EW-NET') {
    const cut = c.earthwork?.cutVolume;
    const fill = c.earthwork?.fillVolume;
    if (typeof cut !== 'number' || typeof fill !== 'number' || !Number.isFinite(cut) || !Number.isFinite(fill)) return null;
    const value = (cut - fill) * factors.volume;
    return { value, tolerance: tol(value) };
  }
  if (item.code === 'CL-LENGTH') {
    const v = c.quantities?.centerlineLength;
    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    const value = v * factors.length;
    return { value, tolerance: tol(value) };
  }
  if (item.code.startsWith('PV-')) {
    if (!c.quantities) return null;
    const m = /layer:([^:]+)$/.exec(item.source);
    const codeLayer = item.code.slice(3).toLowerCase();
    const layer = m
      ? c.quantities.layers.find((l) => l.layerId === m[1])
      : c.quantities.layers.find((l) => l.layerId.toLowerCase() === codeLayer);
    if (!layer) return null;
    const value = layer.volume * factors.volume;
    return { value, tolerance: tol(value) };
  }
  return null;
}

/**
 * Compare a saved BOQ with the current authoritative corridor quantities and source state.
 * Reports stale corridors, stale snapshot values, missing items and CRS/unit mismatches.
 */
export function reconcileBoq(doc: DrawingDocument, items: readonly BoqItem[] = doc.state.boq): BoqReconciliation {
  const warnings: string[] = [];
  const checks: BoqReconciliationCheck[] = [];
  let ok = true;
  if (items.length === 0) return { ok: true, warnings, checks };

  if (isGeographicCrs(doc.state.crs)) {
    ok = false;
    warnings.push(`Drawing CRS ${doc.state.crs} is geographic (degrees); BOQ corridor quantities are not valid in degrees. Reproject to a UTM CRS and regenerate.`);
  }
  for (const w of crsUnitWarnings(doc.state.crs ?? '', doc.state.units)) {
    ok = false;
    warnings.push(`CRS/unit mismatch: ${w}`);
  }
  for (const item of items) {
    if (item.crs !== undefined && (item.crs ?? null) !== (doc.state.crs ?? null)) {
      ok = false;
      warnings.push(`BOQ item "${item.code}" (${item.id}) was generated for CRS ${item.crs ?? 'none'} but the drawing CRS is ${doc.state.crs ?? 'none'}. Regenerate the BOQ.`);
    }
  }

  // BOQ item units must match the drawing units; a stale unit label makes the BOQ stale.
  for (const item of items) {
    const base = item.unit.replace(/\d+$/, '');
    if (isLengthUnit(base) && base !== doc.state.units) {
      ok = false;
      warnings.push(`BOQ item "${item.code}" (${item.id}) uses unit "${item.unit}" but drawing units are "${doc.state.units}". Regenerate the BOQ.`);
    }
  }
  const corridors = doc.orderedCorridors();
  const corridorIds = new Set(corridors.map((c) => c.id));
  for (const item of items) {
    const cid = corridorIdFromSource(item.source);
    if (cid && !corridorIds.has(cid)) {
      ok = false;
      warnings.push(`BOQ item "${item.code}" (${item.id}) references corridor "${cid}" which no longer exists. Regenerate the BOQ.`);
    }
  }

  for (const c of corridors) {
    const alignment = c.alignmentId ? doc.getAlignment(c.alignmentId) ?? null : null;
    const profile = c.profileId ? doc.getProfile(c.profileId) ?? null : null;
    const surface = c.existingSurfaceId ? doc.getSurface(c.existingSurfaceId) ?? null : null;
    const assembly = c.assemblyId ? doc.getAssembly(c.assemblyId) ?? null : null;
    if (isCorridorStale(c, alignment, profile, surface, assembly)) {
      ok = false;
      warnings.push(`Corridor "${c.name}" is stale: source objects, settings or calculation version changed after generation. Its BOQ quantities are not current.`);
    }
    const invalidCorridor = c.status === 'error' || (c.validation && !c.validation.ok);
    if (invalidCorridor) {
      ok = false;
      warnings.push(`Corridor "${c.name}" has validation errors or status "error"; its quantities are not valid.`);
    }
    const factors = corridorUnitFactors(c.units, doc.state.units);
    if (!factors) {
      ok = false;
      warnings.push(`Corridor "${c.name}" uses units "${c.units}" which cannot be converted to drawing units "${doc.state.units}".`);
    }
    const related = items.filter((item) => corridorIdFromSource(item.source) === c.id);
    if (invalidCorridor || !factors) {
      for (const item of related) {
        ok = false;
        warnings.push(`BOQ item "${item.code}" (${item.id}) comes from corridor "${c.name}" which has no valid current quantities. Regenerate the corridor and BOQ.`);
      }
      continue;
    }
    for (const item of related) {
      const auth = authoritativeQuantity(c, item, factors);
      if (!auth) {
        ok = false;
        warnings.push(`BOQ item "${item.code}" (${item.id}) has no current authoritative quantity from corridor "${c.name}". Regenerate the corridor and BOQ.`);
        continue;
      }
      const difference = item.quantity - auth.value;
      const pass = Math.abs(difference) <= auth.tolerance;
      if (!pass) {
        ok = false;
        warnings.push(`BOQ item "${item.code}" (${item.id}) quantity ${item.quantity} differs from corridor "${c.name}" authoritative value ${auth.value} by ${difference}. Regenerate the BOQ.`);
      }
      checks.push({
        itemId: item.id,
        code: item.code,
        corridorId: c.id,
        itemQuantity: item.quantity,
        authoritativeQuantity: auth.value,
        difference,
        tolerance: auth.tolerance,
        ok: pass,
      });
    }
    // Check that expected derived items are present when the corridor has current quantities.
    if (related.length > 0 && c.quantities && c.quantities.pavementPlanArea !== null) {
      for (const layer of c.quantities.layers) {
        const expectedCode = `PV-${layer.layerId.toUpperCase()}`;
        if (!related.some((item) => item.code === expectedCode)) {
          ok = false;
          warnings.push(`BOQ is missing item "${expectedCode}" for corridor "${c.name}". Regenerate the BOQ.`);
        }
      }
    }
  }

  return { ok, warnings, checks };
}
