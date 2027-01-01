/** Road assembly model for Phase 8 (Milestone B). Pure TypeScript, no DOM. */
import { isLengthUnit, type LengthUnit } from './units';
export interface RoadAssemblyValidation {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

export interface AssemblyLane {
  id: string;
  side: 'left' | 'right' | 'center';
  width: number;
  crossfall: number | null;
}

export interface AssemblyShoulder {
  id: string;
  side: 'left' | 'right';
  width: number;
  slope: number;
}

export interface AssemblyPavementLayer {
  id: string;
  name: string;
  thickness: number;
}

export interface AssemblySideSlope {
  id: string;
  side: 'left' | 'right';
  condition: 'cut' | 'fill';
  ratio: number;
}

export interface AssemblyDitch {
  id: string;
  side: 'left' | 'right';
  width: number;
  depth: number;
  foreslope: number;
  backslope: number;
}

export interface AssemblyDrainage {
  id: string;
  side: 'left' | 'right';
  kind: string;
  width: number;
  depth: number;
}

export interface AssemblyMedian {
  width: number;
}

export interface AssemblySubgrade {
  depth: number;
}

export interface AssemblyWidthTaper {
  /** Displayed alignment station where this width applies. */
  station: number;
  /** Left half-width at this station, in assembly units. */
  leftHalfWidth: number;
  /** Right half-width at this station, in assembly units. */
  rightHalfWidth: number;
}

export interface RoadAssembly {
  id: string;
  name: string;
  units: LengthUnit;
  crownCrossfall: number;
  lanes: AssemblyLane[];
  shoulders: AssemblyShoulder[];
  pavementLayers: AssemblyPavementLayer[];
  subgrade: AssemblySubgrade | null;
  sideSlopes: AssemblySideSlope[];
  ditches: AssemblyDitch[];
  drainage: AssemblyDrainage[];
  median: AssemblyMedian | null;
  /** Optional linear width tapers by station. When present, they replace the width from lanes/shoulders/median. */
  widthTapers: AssemblyWidthTaper[];
  extraComponents: { id: string; kind: string; params: Record<string, number | string | boolean | null> }[];
  validation: RoadAssemblyValidation;
}

function nowIso(): string { return new Date().toISOString(); }

export function validateRoadAssembly(a: RoadAssembly): RoadAssemblyValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!a.name || !a.name.trim()) errors.push('Assembly name cannot be empty.');
  if (!Number.isFinite(a.crownCrossfall)) errors.push('Crown crossfall must be a finite number.');
  if (Math.abs(a.crownCrossfall) > 0.25) warnings.push('Crown crossfall is unusually large.');
  const laneIds = new Set<string>();
  for (const l of a.lanes) {
    if (laneIds.has(l.id)) errors.push(`Duplicate lane id "${l.id}".`);
    laneIds.add(l.id);
    if (!Number.isFinite(l.width) || l.width <= 0) errors.push(`Lane "${l.id}" has invalid width.`);
    if (l.crossfall !== null && !Number.isFinite(l.crossfall)) errors.push(`Lane "${l.id}" has invalid crossfall.`);
  }
  const shoulderIds = new Set<string>();
  for (const s of a.shoulders) {
    if (shoulderIds.has(s.id)) errors.push(`Duplicate shoulder id "${s.id}".`);
    shoulderIds.add(s.id);
    if (!Number.isFinite(s.width) || s.width <= 0) errors.push(`Shoulder "${s.id}" has invalid width.`);
    if (!Number.isFinite(s.slope) || s.slope <= 0) errors.push(`Shoulder "${s.id}" has invalid slope.`);
  }
  const layerIds = new Set<string>();
  for (const l of a.pavementLayers) {
    if (layerIds.has(l.id)) errors.push(`Duplicate pavement layer id "${l.id}".`);
    layerIds.add(l.id);
    if (!l.name || !l.name.trim()) errors.push(`Pavement layer "${l.id}" has no name.`);
    if (!Number.isFinite(l.thickness) || l.thickness <= 0) errors.push(`Pavement layer "${l.id}" has invalid thickness.`);
  }
  const slopeIds = new Set<string>();
  for (const s of a.sideSlopes) {
    if (slopeIds.has(s.id)) errors.push(`Duplicate side-slope id "${s.id}".`);
    slopeIds.add(s.id);
    if (!Number.isFinite(s.ratio) || s.ratio <= 0) errors.push(`Side slope "${s.id}" has invalid ratio.`);
  }
  const ditchIds = new Set<string>();
  for (const d of a.ditches) {
    if (ditchIds.has(d.id)) errors.push(`Duplicate ditch id "${d.id}".`);
    ditchIds.add(d.id);
    if (!Number.isFinite(d.width) || d.width <= 0) errors.push(`Ditch "${d.id}" has invalid width.`);
    if (!Number.isFinite(d.depth) || d.depth <= 0) errors.push(`Ditch "${d.id}" has invalid depth.`);
    if (!Number.isFinite(d.foreslope) || d.foreslope <= 0) errors.push(`Ditch "${d.id}" has invalid foreslope.`);
    if (!Number.isFinite(d.backslope) || d.backslope <= 0) errors.push(`Ditch "${d.id}" has invalid backslope.`);
  }
  const drainIds = new Set<string>();
  for (const d of a.drainage) {
    if (drainIds.has(d.id)) errors.push(`Duplicate drainage id "${d.id}".`);
    drainIds.add(d.id);
    if (!Number.isFinite(d.width) || d.width <= 0) errors.push(`Drainage "${d.id}" has invalid width.`);
    if (!Number.isFinite(d.depth) || d.depth <= 0) errors.push(`Drainage "${d.id}" has invalid depth.`);
  }
  if (a.median && (!Number.isFinite(a.median.width) || a.median.width < 0)) errors.push('Median width is invalid.');
  if (a.subgrade && (!Number.isFinite(a.subgrade.depth) || a.subgrade.depth < 0)) errors.push('Subgrade depth is invalid.');
  const taperStations = new Set<number>();
  for (const wt of a.widthTapers ?? []) {
    if (!Number.isFinite(wt.station)) {
      errors.push('Width taper station must be finite.');
    } else if (taperStations.has(wt.station)) {
      errors.push(`Duplicate width taper station ${wt.station}.`);
    } else {
      taperStations.add(wt.station);
    }
    if (!Number.isFinite(wt.leftHalfWidth) || wt.leftHalfWidth <= 0) {
      errors.push(`Width taper at station ${wt.station} has invalid left half-width.`);
    }
    if (!Number.isFinite(wt.rightHalfWidth) || wt.rightHalfWidth <= 0) {
      errors.push(`Width taper at station ${wt.station} has invalid right half-width.`);
    }
  }
  const extraIds = new Set<string>();
  for (const c of a.extraComponents) {
    if (extraIds.has(c.id)) errors.push(`Duplicate extra component id "${c.id}".`);
    extraIds.add(c.id);
    if (!c.kind || !c.kind.trim()) errors.push(`Extra component "${c.id}" has no kind.`);
  }
  return { ok: errors.length === 0, errors, warnings };
}

export function createRoadAssembly(id: string, name: string, partial: Partial<RoadAssembly> = {}): RoadAssembly {
  const a: RoadAssembly = {
    id,
    name: name.trim(),
    units: partial.units ?? 'm',
    crownCrossfall: partial.crownCrossfall ?? 0,
    lanes: (partial.lanes ?? []).map((l) => ({ ...l })),
    shoulders: (partial.shoulders ?? []).map((s) => ({ ...s })),
    pavementLayers: (partial.pavementLayers ?? []).map((l) => ({ ...l })),
    subgrade: partial.subgrade ? { ...partial.subgrade } : null,
    sideSlopes: (partial.sideSlopes ?? []).map((s) => ({ ...s })),
    ditches: (partial.ditches ?? []).map((d) => ({ ...d })),
    drainage: (partial.drainage ?? []).map((d) => ({ ...d })),
    median: partial.median ? { ...partial.median } : null,
    widthTapers: (partial.widthTapers ?? []).map((t) => ({ station: t.station, leftHalfWidth: t.leftHalfWidth, rightHalfWidth: t.rightHalfWidth })),
    extraComponents: (partial.extraComponents ?? []).map((c) => ({ ...c, params: { ...c.params } })),
    validation: { ok: true, errors: [], warnings: [] },
  };
  a.validation = validateRoadAssembly(a);
  return a;
}

export function cloneRoadAssembly(a: RoadAssembly): RoadAssembly {
  return JSON.parse(JSON.stringify(a)) as RoadAssembly;
}

export function sanitizeRoadAssembly(raw: unknown, warnings: string[]): RoadAssembly | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id) return null;
  if (typeof r.name !== 'string' || !r.name.trim()) return null;
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);
  const lanes: AssemblyLane[] = [];
  if (Array.isArray(r.lanes)) {
    for (const l of r.lanes) {
      if (!l || typeof l !== 'object') { warnings.push('Skipped invalid assembly lane.'); continue; }
      const ll = l as Record<string, unknown>;
      if (typeof ll.id !== 'string' || !ll.id) { warnings.push('Skipped invalid assembly lane.'); continue; }
      const w = num(ll.width);
      if (w === null || w <= 0) { warnings.push(`Skipped invalid assembly lane "${ll.id}".`); continue; }
      lanes.push({ id: ll.id, side: (ll.side === 'left' || ll.side === 'right' || ll.side === 'center') ? ll.side : 'right', width: w, crossfall: num(ll.crossfall) });
    }
  }
  const shoulders: AssemblyShoulder[] = [];
  if (Array.isArray(r.shoulders)) {
    for (const s of r.shoulders) {
      if (!s || typeof s !== 'object') { warnings.push('Skipped invalid assembly shoulder.'); continue; }
      const ss = s as Record<string, unknown>;
      if (typeof ss.id !== 'string' || !ss.id) { warnings.push('Skipped invalid assembly shoulder.'); continue; }
      const w = num(ss.width); const sl = num(ss.slope);
      if (w === null || w <= 0 || sl === null || sl <= 0) { warnings.push(`Skipped invalid assembly shoulder "${ss.id}".`); continue; }
      shoulders.push({ id: ss.id, side: ss.side === 'left' ? 'left' : 'right', width: w, slope: sl });
    }
  }
  const pavementLayers: AssemblyPavementLayer[] = [];
  if (Array.isArray(r.pavementLayers)) {
    for (const l of r.pavementLayers) {
      if (!l || typeof l !== 'object') { warnings.push('Skipped invalid pavement layer.'); continue; }
      const ll = l as Record<string, unknown>;
      if (typeof ll.id !== 'string' || !ll.id) { warnings.push('Skipped invalid pavement layer.'); continue; }
      const t = num(ll.thickness);
      if (t === null || t <= 0) { warnings.push(`Skipped invalid pavement layer "${ll.id}".`); continue; }
      pavementLayers.push({ id: ll.id, name: str(ll.name, ll.id), thickness: t });
    }
  }
  const sideSlopes: AssemblySideSlope[] = [];
  if (Array.isArray(r.sideSlopes)) {
    for (const s of r.sideSlopes) {
      if (!s || typeof s !== 'object') { warnings.push('Skipped invalid side slope.'); continue; }
      const ss = s as Record<string, unknown>;
      if (typeof ss.id !== 'string' || !ss.id) { warnings.push('Skipped invalid side slope.'); continue; }
      const ratio = num(ss.ratio);
      if (ratio === null || ratio <= 0) { warnings.push(`Skipped invalid side slope "${ss.id}".`); continue; }
      sideSlopes.push({ id: ss.id, side: ss.side === 'left' ? 'left' : 'right', condition: ss.condition === 'cut' ? 'cut' : 'fill', ratio });
    }
  }
  const ditches: AssemblyDitch[] = [];
  if (Array.isArray(r.ditches)) {
    for (const d of r.ditches) {
      if (!d || typeof d !== 'object') { warnings.push('Skipped invalid ditch.'); continue; }
      const dd = d as Record<string, unknown>;
      if (typeof dd.id !== 'string' || !dd.id) { warnings.push('Skipped invalid ditch.'); continue; }
      const w = num(dd.width); const dep = num(dd.depth); const f = num(dd.foreslope); const b = num(dd.backslope);
      if (w === null || w <= 0 || dep === null || dep <= 0 || f === null || f <= 0 || b === null || b <= 0) { warnings.push(`Skipped invalid ditch "${dd.id}".`); continue; }
      ditches.push({ id: dd.id, side: dd.side === 'left' ? 'left' : 'right', width: w, depth: dep, foreslope: f, backslope: b });
    }
  }
  const drainage: AssemblyDrainage[] = [];
  if (Array.isArray(r.drainage)) {
    for (const d of r.drainage) {
      if (!d || typeof d !== 'object') { warnings.push('Skipped invalid drainage.'); continue; }
      const dd = d as Record<string, unknown>;
      if (typeof dd.id !== 'string' || !dd.id) { warnings.push('Skipped invalid drainage.'); continue; }
      const w = num(dd.width); const dep = num(dd.depth);
      if (w === null || w <= 0 || dep === null || dep <= 0) { warnings.push(`Skipped invalid drainage "${dd.id}".`); continue; }
      drainage.push({ id: dd.id, side: dd.side === 'left' ? 'left' : 'right', kind: str(dd.kind, 'drain'), width: w, depth: dep });
    }
  }
  let median: AssemblyMedian | null = null;
  if (r.median && typeof r.median === 'object') {
    const m = r.median as Record<string, unknown>;
    const w = num(m.width);
    if (w !== null && w >= 0) median = { width: w };
    else warnings.push('Skipped invalid median.');
  }
  let subgrade: AssemblySubgrade | null = null;
  if (r.subgrade && typeof r.subgrade === 'object') {
    const s = r.subgrade as Record<string, unknown>;
    const d = num(s.depth);
    if (d !== null && d >= 0) subgrade = { depth: d };
    else warnings.push('Skipped invalid subgrade.');
  }
  const widthTapers: AssemblyWidthTaper[] = [];
  if (Array.isArray(r.widthTapers)) {
    for (const t of r.widthTapers) {
      if (!t || typeof t !== 'object') { warnings.push('Skipped invalid width taper.'); continue; }
      const tt = t as Record<string, unknown>;
      const station = num(tt.station);
      const left = num(tt.leftHalfWidth);
      const right = num(tt.rightHalfWidth);
      if (station === null || left === null || left <= 0 || right === null || right <= 0) {
        warnings.push(`Skipped invalid width taper at station ${String(tt.station)}.`);
        continue;
      }
      widthTapers.push({ station, leftHalfWidth: left, rightHalfWidth: right });
    }
  }
  const extraComponents: RoadAssembly['extraComponents'] = [];
  if (Array.isArray(r.extraComponents)) {
    for (const c of r.extraComponents) {
      if (!c || typeof c !== 'object') { warnings.push('Skipped invalid extra component.'); continue; }
      const cc = c as Record<string, unknown>;
      if (typeof cc.id !== 'string' || !cc.id) { warnings.push('Skipped invalid extra component.'); continue; }
      if (typeof cc.kind !== 'string' || !cc.kind.trim()) { warnings.push('Skipped invalid extra component.'); continue; }
      const params: Record<string, number | string | boolean | null> = {};
      if (cc.params && typeof cc.params === 'object') {
        for (const [k, v] of Object.entries(cc.params as Record<string, unknown>)) {
          if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean' || v === null) params[k] = v as any;
        }
      }
      extraComponents.push({ id: cc.id, kind: cc.kind, params });
    }
  }
  const assembly = createRoadAssembly(r.id, (r.name as string).trim(), {
    units: isLengthUnit(r.units) ? r.units : 'm',
    crownCrossfall: num(r.crownCrossfall) ?? 0,
    lanes, shoulders, pavementLayers, subgrade, sideSlopes, ditches, drainage, median, widthTapers, extraComponents,
  });
  return assembly;
}