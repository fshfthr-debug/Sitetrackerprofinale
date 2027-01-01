/** Road corridor model for Phase 8 (Milestone B). Pure TypeScript, no DOM. */
import type { RoadAssembly } from './assembly';
import type { Alignment } from './alignment';
import { alignmentLength, pointAtAlignment, offsetAtAlignment, distanceToStationValue, projectToAlignment, entityLength, stationToDistance, alignmentIntervalPieces, curvatureAtEntity, alignmentLengthBetweenStations } from './alignment';
import type { VerticalProfile } from './vertical';
import { profileElevationAt } from './vertical';
import type { TerrainSurface } from './terrain';
import { indexSurface } from './tin';
import { isLengthUnit, TO_METERS, type LengthUnit } from './units';
import { engineeringCrsErrors, tryDescribeCrs } from './crs';

/**
 * Version of the corridor geometry and quantity conventions. Version 1 uses positive-left
 * offsets (the corrected Phase E orientation). Corridors saved before this marker existed
 * have no field (treated as version 0) and must be regenerated before quantities are used.
 */
export const CORRIDOR_CALCULATION_VERSION = 1;

export type CorridorStatus = 'valid' | 'warning' | 'error' | 'insufficient-data' | 'stale';

export interface CorridorValidation {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

export interface CorridorSectionValidation {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

export interface CorridorSection {
  id: string;
  station: number;
  centerlineElevation: number | null;
  leftHalfWidth: number;
  rightHalfWidth: number;
  cutArea: number | null;
  fillArea: number | null;
  terrainCoverage: boolean;
  sampleCount: number;
  converged: boolean;
  integrationMethod: string;
  validation: CorridorSectionValidation;
}

export interface CorridorPoint3 {
  x: number;
  y: number;
  z: number;
}

export interface CorridorGeometry {
  centerline: CorridorPoint3[];
  leftEdge: CorridorPoint3[];
  rightEdge: CorridorPoint3[];
}

export interface CorridorEarthworkSegment {
  fromStation: number;
  toStation: number;
  cutVolume: number | null;
  fillVolume: number | null;
  method: 'average-end-area' | 'prismoidal' | 'transition-split';
  transitionStation: number | null;
}

export interface CorridorEarthwork {
  method: 'average-end-area' | 'prismoidal';
  cutVolume: number | null;
  fillVolume: number | null;
  segments: CorridorEarthworkSegment[];
  terrainCoveragePercent: number | null;
  adjustments: {
    swellFactor: number | null;
    shrinkageFactor: number | null;
    looseExcavationVolume: number | null;
    compactedFillVolume: number | null;
    status: string;
  } | null;
  fallbackReason: string | null;
}

export interface CorridorSourceStamps {
  alignment: string | null;
  profile: string | null;
  surface: string | null;
  assembly: string | null;
  settings: string | null;
}

export interface CorridorQuantityLayer {
  layerId: string;
  name: string;
  thickness: number;
  volume: number;
}

/** Derived corridor quantities. One authoritative source for BOQ and reports. */
export interface CorridorQuantities {
  source: 'corridor-generation';
  centerlineLength: number | null;
  centerlineLengthMethod: 'alignment-distance' | 'station-polyline' | 'unavailable';
  centerlineLengthTolerance: number;
  pavementPlanArea: number | null;
  pavementAreaMethod: 'analytic-curvature-integration' | 'station-polyline' | 'unavailable';
  pavementAreaTolerance: number;
  layers: CorridorQuantityLayer[];
  warnings: string[];
}

export interface Corridor {
  id: string;
  name: string;
  units: LengthUnit;
  calculationVersion: number;
  alignmentId: string | null;
  profileId: string | null;
  existingSurfaceId: string | null;
  assemblyId: string | null;
  startStation: number | null;
  endStation: number | null;
  stationInterval: number;
  criticalStations: number[];
  designParams: Record<string, number | string | boolean | null>;
  calcSettings: { method: 'average-end-area' | 'prismoidal'; swellFactor: number | null; shrinkageFactor: number | null; integrationTolerance: number; maxSubdivisions: number };
  sections: CorridorSection[];
  geometry: CorridorGeometry | null;
  earthwork: CorridorEarthwork | null;
  quantities: CorridorQuantities | null;
  validation: CorridorValidation;
  status: CorridorStatus;
  sourceStamps: CorridorSourceStamps;
  provenance: { createdAt: string; modifiedAt: string; source: string };
}

function nowIso(): string { return new Date().toISOString(); }

export function validateCorridor(c: Corridor): CorridorValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!c.name || !c.name.trim()) errors.push('Corridor name cannot be empty.');
  if (!Number.isFinite(c.stationInterval) || c.stationInterval <= 0) errors.push('Station interval must be positive.');
  if (c.startStation !== null && c.endStation !== null) {
    if (!Number.isFinite(c.startStation) || !Number.isFinite(c.endStation)) errors.push('Station range must be finite.');
    else if (c.endStation < c.startStation) errors.push('End station must be >= start station.');
  }
  if (c.criticalStations.some((s) => !Number.isFinite(s))) errors.push('Critical stations must be finite.');
  if (!c.alignmentId) warnings.push('Corridor has no horizontal alignment reference.');
  if (!c.profileId) warnings.push('Corridor has no vertical profile reference.');
  if (!c.existingSurfaceId) warnings.push('Corridor has no existing terrain surface reference.');
  if (!c.assemblyId) warnings.push('Corridor has no road assembly reference.');
  return { ok: errors.length === 0, errors, warnings };
}

export function createCorridor(id: string, name: string, partial: Partial<Corridor> = {}): Corridor {
  const c: Corridor = {
    id,
    name: name.trim(),
    units: partial.units ?? 'm',
    calculationVersion: partial.calculationVersion ?? CORRIDOR_CALCULATION_VERSION,
    alignmentId: partial.alignmentId ?? null,
    profileId: partial.profileId ?? null,
    existingSurfaceId: partial.existingSurfaceId ?? null,
    assemblyId: partial.assemblyId ?? null,
    startStation: partial.startStation ?? null,
    endStation: partial.endStation ?? null,
    stationInterval: partial.stationInterval ?? 20,
    criticalStations: (partial.criticalStations ?? []).slice(),
    designParams: partial.designParams ? { ...partial.designParams } : {},
    calcSettings: partial.calcSettings ? { method: partial.calcSettings.method ?? 'average-end-area', swellFactor: partial.calcSettings.swellFactor ?? null, shrinkageFactor: partial.calcSettings.shrinkageFactor ?? null, integrationTolerance: partial.calcSettings.integrationTolerance ?? 0.001, maxSubdivisions: partial.calcSettings.maxSubdivisions ?? 6 } : { method: 'average-end-area', swellFactor: null, shrinkageFactor: null, integrationTolerance: 0.001, maxSubdivisions: 6 },
    sections: (partial.sections ?? []).map((s) => cloneCorridorSection(s)),
    geometry: partial.geometry ? cloneCorridorGeometry(partial.geometry) : null,
    earthwork: partial.earthwork ? cloneCorridorEarthwork(partial.earthwork) : null,
    quantities: partial.quantities ? cloneCorridorQuantities(partial.quantities) : null,
    validation: { ok: true, errors: [], warnings: [] },
    status: partial.status ?? 'stale',
    sourceStamps: partial.sourceStamps ? { alignment: partial.sourceStamps.alignment ?? null, profile: partial.sourceStamps.profile ?? null, surface: partial.sourceStamps.surface ?? null, assembly: partial.sourceStamps.assembly ?? null, settings: partial.sourceStamps.settings ?? null } : { alignment: null, profile: null, surface: null, assembly: null, settings: null },
    provenance: partial.provenance ? { ...partial.provenance } : { createdAt: nowIso(), modifiedAt: nowIso(), source: 'Manual' },
  };
  c.validation = validateCorridor(c);
  return c;
}

export function cloneCorridorSection(s: CorridorSection): CorridorSection {
  return { ...s, validation: { ok: s.validation.ok, errors: [...s.validation.errors], warnings: [...s.validation.warnings] } };
}

export function cloneCorridorGeometry(g: CorridorGeometry): CorridorGeometry {
  return { centerline: g.centerline.map((p) => ({ ...p })), leftEdge: g.leftEdge.map((p) => ({ ...p })), rightEdge: g.rightEdge.map((p) => ({ ...p })) };
}

export function cloneCorridorEarthwork(e: CorridorEarthwork): CorridorEarthwork {
  return { method: e.method, cutVolume: e.cutVolume, fillVolume: e.fillVolume, segments: e.segments.map((s) => ({ ...s })), terrainCoveragePercent: e.terrainCoveragePercent, adjustments: e.adjustments ? { ...e.adjustments } : null, fallbackReason: e.fallbackReason };
}

export function cloneCorridorQuantities(q: CorridorQuantities): CorridorQuantities {
  return { ...q, layers: q.layers.map((l) => ({ ...l })), warnings: [...q.warnings] };
}

export function cloneCorridor(c: Corridor): Corridor {
  return JSON.parse(JSON.stringify(c)) as Corridor;
}

export function sanitizeCorridor(raw: unknown, warnings: string[]): Corridor | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id) return null;
  if (typeof r.name !== 'string' || !r.name.trim()) return null;
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
  const strArr = (v: unknown): number[] => (Array.isArray(v) ? v.filter((x) => typeof x === 'number' && Number.isFinite(x)) as number[] : []);
  const interval = num(r.stationInterval);
  let sections: CorridorSection[] = [];
  if (Array.isArray(r.sections)) {
    for (const s of r.sections) {
      if (!s || typeof s !== 'object') { warnings.push('Skipped invalid corridor section.'); continue; }
      const ss = s as Record<string, unknown>;
      if (typeof ss.id !== 'string' || !ss.id) { warnings.push('Skipped invalid corridor section.'); continue; }
      const station = num(ss.station);
      if (station === null) { warnings.push(`Skipped invalid corridor section "${ss.id}".`); continue; }
      sections.push({
        id: ss.id,
        station,
        centerlineElevation: num(ss.centerlineElevation),
        leftHalfWidth: num(ss.leftHalfWidth) ?? 0,
        rightHalfWidth: num(ss.rightHalfWidth) ?? 0,
        cutArea: num(ss.cutArea),
        fillArea: num(ss.fillArea),
        terrainCoverage: ss.terrainCoverage === true,
        sampleCount: typeof ss.sampleCount === 'number' && Number.isFinite(ss.sampleCount) ? ss.sampleCount : 0,
        converged: ss.converged !== false,
        integrationMethod: typeof ss.integrationMethod === 'string' ? ss.integrationMethod : 'adaptive-simpson',
        validation: (ss.validation && typeof ss.validation === 'object') ? (ss.validation as CorridorSection['validation']) : { ok: true, errors: [], warnings: [] },
      });
    }
  }
  let geometry: CorridorGeometry | null = null;
  if (r.geometry && typeof r.geometry === 'object') {
    const g = r.geometry as Record<string, unknown>;
    const pt = (v: unknown): CorridorPoint3 | null => {
      if (!v || typeof v !== 'object') return null;
      const p = v as Record<string, unknown>;
      const x = num(p.x); const y = num(p.y); const z = num(p.z);
      if (x === null || y === null || z === null) return null;
      return { x, y, z };
    };
    const arr = (v: unknown): CorridorPoint3[] => (Array.isArray(v) ? v.map(pt).filter((p): p is CorridorPoint3 => p !== null) : []);
    geometry = { centerline: arr(g.centerline), leftEdge: arr(g.leftEdge), rightEdge: arr(g.rightEdge) };
  }
  let earthwork: CorridorEarthwork | null = null;
  if (r.earthwork && typeof r.earthwork === 'object') {
    const e = r.earthwork as Record<string, unknown>;
    const method = e.method === 'prismoidal' ? 'prismoidal' : 'average-end-area';
    const segs: CorridorEarthworkSegment[] = [];
    if (Array.isArray(e.segments)) {
      for (const s of e.segments) {
        if (!s || typeof s !== 'object') continue;
        const ss = s as Record<string, unknown>;
        const from = num(ss.fromStation); const to = num(ss.toStation);
        if (from === null || to === null) continue;
        segs.push({ fromStation: from, toStation: to, cutVolume: num(ss.cutVolume), fillVolume: num(ss.fillVolume), method: (ss.method === 'prismoidal' || ss.method === 'transition-split') ? ss.method : 'average-end-area', transitionStation: num(ss.transitionStation) });
      }
    }
    earthwork = { method, cutVolume: num(e.cutVolume), fillVolume: num(e.fillVolume), segments: segs, terrainCoveragePercent: num(e.terrainCoveragePercent), adjustments: (e.adjustments && typeof e.adjustments === 'object') ? (e.adjustments as CorridorEarthwork['adjustments']) : null, fallbackReason: typeof e.fallbackReason === 'string' ? e.fallbackReason : null };
  }
  let quantities: CorridorQuantities | null = null;
  if (r.quantities && typeof r.quantities === 'object') {
    const q = r.quantities as Record<string, unknown>;
    const layers: CorridorQuantityLayer[] = [];
    if (Array.isArray(q.layers)) {
      for (const l of q.layers) {
        if (!l || typeof l !== 'object') continue;
        const ll = l as Record<string, unknown>;
        if (typeof ll.layerId !== 'string' || !ll.layerId) continue;
        const thickness = num(ll.thickness);
        const volume = num(ll.volume);
        if (thickness === null || volume === null) continue;
        layers.push({ layerId: ll.layerId, name: typeof ll.name === 'string' ? ll.name : ll.layerId, thickness, volume });
      }
    }
    const centerlineMethod = q.centerlineLengthMethod === 'alignment-distance' || q.centerlineLengthMethod === 'station-polyline'
      ? q.centerlineLengthMethod
      : 'unavailable';
    const areaMethod = q.pavementAreaMethod === 'analytic-curvature-integration' || q.pavementAreaMethod === 'station-polyline'
      ? q.pavementAreaMethod
      : 'unavailable';
    quantities = {
      source: 'corridor-generation',
      centerlineLength: num(q.centerlineLength),
      centerlineLengthMethod: centerlineMethod,
      centerlineLengthTolerance: num(q.centerlineLengthTolerance) ?? 0,
      pavementPlanArea: num(q.pavementPlanArea),
      pavementAreaMethod: areaMethod,
      pavementAreaTolerance: num(q.pavementAreaTolerance) ?? 0,
      layers,
      warnings: Array.isArray(q.warnings) ? q.warnings.filter((w): w is string => typeof w === 'string') : [],
    };
  }
  const designParams: Record<string, number | string | boolean | null> = {};
  if (r.designParams && typeof r.designParams === 'object') {
    for (const [k, v] of Object.entries(r.designParams as Record<string, unknown>)) {
      if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean' || v === null) designParams[k] = v as any;
    }
  }
  const cs = (r.calcSettings && typeof r.calcSettings === 'object') ? r.calcSettings as any : {};
  const calcMethod = cs.method === 'prismoidal' ? 'prismoidal' : 'average-end-area';
  const swell = typeof cs.swellFactor === 'number' && Number.isFinite(cs.swellFactor) ? cs.swellFactor : null;
  const shrink = typeof cs.shrinkageFactor === 'number' && Number.isFinite(cs.shrinkageFactor) ? cs.shrinkageFactor : null;
  const tol = typeof cs.integrationTolerance === 'number' && Number.isFinite(cs.integrationTolerance) ? cs.integrationTolerance : 0.001;
  const maxSub = typeof cs.maxSubdivisions === 'number' && Number.isFinite(cs.maxSubdivisions) ? cs.maxSubdivisions : 6;
  const corridor = createCorridor(r.id, (r.name as string).trim(), {
    units: isLengthUnit(r.units) ? r.units : 'm',
    calculationVersion: typeof r.calculationVersion === 'number' && Number.isFinite(r.calculationVersion) ? r.calculationVersion : 0,
    alignmentId: str(r.alignmentId),
    profileId: str(r.profileId),
    existingSurfaceId: str(r.existingSurfaceId),
    assemblyId: str(r.assemblyId),
    startStation: num(r.startStation),
    endStation: num(r.endStation),
    stationInterval: interval && interval > 0 ? interval : 20,
    criticalStations: strArr(r.criticalStations),
    designParams,
    calcSettings: { method: calcMethod, swellFactor: swell, shrinkageFactor: shrink, integrationTolerance: tol, maxSubdivisions: maxSub },
    sections,
    geometry,
    earthwork,
    quantities,
    status: (typeof r.status === 'string' && ['valid','warning','error','insufficient-data','stale'].includes(r.status)) ? r.status as CorridorStatus : 'stale',
    sourceStamps: (r.sourceStamps && typeof r.sourceStamps === 'object') ? (r.sourceStamps as CorridorSourceStamps) : { alignment: null, profile: null, surface: null, assembly: null, settings: null },
    provenance: (r.provenance && typeof r.provenance === 'object') ? r.provenance as Corridor['provenance'] : undefined,
  });
  if (corridor.calculationVersion !== CORRIDOR_CALCULATION_VERSION) {
    corridor.status = 'stale';
    warnings.push(`Corridor "${corridor.name}" was created with an older calculation version (${corridor.calculationVersion}); regenerate the corridor before using its quantities.`);
  }
  return corridor;
}
// ---- Station-based generation (Milestone C) -------------------------------

function round3(n: number): number { return Math.round(n * 1000) / 1000; }

function assemblyBaseHalfWidths(assembly: RoadAssembly | null): { left: number; right: number } {
  if (!assembly) return { left: 3.5, right: 3.5 };
  let left = 0;
  let right = 0;
  for (const l of assembly.lanes) {
    if (l.side === 'left') left += l.width;
    else if (l.side === 'right') right += l.width;
    else { left += l.width / 2; right += l.width / 2; }
  }
  for (const s of assembly.shoulders) {
    if (s.side === 'left') left += s.width;
    else right += s.width;
  }
  if (assembly.median) { left += assembly.median.width / 2; right += assembly.median.width / 2; }
  if (left <= 0) left = 3.5;
  if (right <= 0) right = 3.5;
  return { left, right };
}

/** Half-widths at a displayed station. Width tapers interpolate linearly and clamp outside their end stations. */
function assemblyHalfWidthsAt(assembly: RoadAssembly | null, station: number): { left: number; right: number } {
  const base = assemblyBaseHalfWidths(assembly);
  const tapers = assembly?.widthTapers;
  if (!tapers || tapers.length === 0) return base;
  const sorted = [...tapers].sort((a, b) => a.station - b.station);
  if (station <= sorted[0].station) return { left: sorted[0].leftHalfWidth, right: sorted[0].rightHalfWidth };
  const last = sorted[sorted.length - 1];
  if (station >= last.station) return { left: last.leftHalfWidth, right: last.rightHalfWidth };
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1];
    const b = sorted[i];
    if (station <= b.station) {
      const span = b.station - a.station;
      const t = span > 1e-12 ? (station - a.station) / span : 0;
      return {
        left: a.leftHalfWidth + (b.leftHalfWidth - a.leftHalfWidth) * t,
        right: a.rightHalfWidth + (b.rightHalfWidth - a.rightHalfWidth) * t,
      };
    }
  }
  return { left: last.leftHalfWidth, right: last.rightHalfWidth };
}

/**
 * Check the TIN boundary edges (outer boundary, declared holes and holes left by removed
 * triangles) against the strict interior of the corridor footprint. This finds a hole or
 * boundary gap that lies completely between station, midpoint and transition samples.
 * Returns the station near the first gap, or null when none is found.
 */
function findTerrainGapBetweenSamples(
  surface: TerrainSurface,
  alignment: Alignment,
  assembly: RoadAssembly | null,
  startStation: number,
  endStation: number,
  stations: number[],
): number | null {
  if (surface.triangles.length === 0 || !(endStation > startStation)) return null;
  const pCount = surface.points.length;
  const edgeCounts = new Map<string, { a: number; b: number; count: number }>();
  for (const t of surface.triangles) {
    for (const [a, b] of [[t.a, t.b], [t.b, t.c], [t.c, t.a]] as [number, number][]) {
      if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0 || a >= pCount || b >= pCount || a === b) continue;
      const key = a < b ? `${a}_${b}` : `${b}_${a}`;
      const edge = edgeCounts.get(key);
      if (edge) edge.count++;
      else edgeCounts.set(key, { a, b, count: 1 });
    }
  }
  const boundaryEdges: { a: { x: number; y: number }; b: { x: number; y: number } }[] = [];
  for (const e of edgeCounts.values()) {
    if (e.count === 1) boundaryEdges.push({ a: surface.points[e.a], b: surface.points[e.b] });
  }
  if (boundaryEdges.length === 0) return null;

  const dStart = stationToDistance(alignment, startStation);
  const dEnd = stationToDistance(alignment, endStation);
  if (!(dEnd > dStart)) return null;
  const span = dEnd - dStart;
  const epsStation = Math.max(1e-9, span * 1e-8);

  // Dense station distances for the footprint outline. Boundary vertices are then tested with
  // the exact alignment projection; the outline is used only to find edge crossings.
  const breakDistances = new Set<number>([dStart, dEnd]);
  for (const s of stations) {
    if (s > startStation + epsStation && s < endStation - epsStation) {
      const d = stationToDistance(alignment, s);
      if (d > dStart && d < dEnd) breakDistances.add(d);
    }
  }
  const step = Math.max(2, span / 2000);
  for (let d = dStart + step; d < dEnd - 1e-12; d += step) breakDistances.add(d);
  const sortedDistances = Array.from(breakDistances).filter((d) => d >= dStart - 1e-9 && d <= dEnd + 1e-9).sort((a, b) => a - b);
  const distances: number[] = [];
  for (const d of sortedDistances) {
    if (distances.length === 0 || d - distances[distances.length - 1] > 1e-9) distances.push(Math.max(dStart, Math.min(dEnd, d)));
  }
  if (distances.length < 2) return null;

  const leftPts: { x: number; y: number }[] = [];
  const rightPts: { x: number; y: number }[] = [];
  let maxWidth = 0;
  for (const d of distances) {
    const station = distanceToStationValue(alignment, d);
    const hw = assemblyHalfWidthsAt(assembly, station);
    maxWidth = Math.max(maxWidth, hw.left, hw.right);
    const ap = pointAtAlignment(alignment, station);
    leftPts.push({ x: ap.x + ap.normal.x * hw.left, y: ap.y + ap.normal.y * hw.left });
    rightPts.push({ x: ap.x - ap.normal.x * hw.right, y: ap.y - ap.normal.y * hw.right });
  }
  const polygon: { x: number; y: number }[] = [...leftPts];
  for (let i = rightPts.length - 1; i >= 0; i--) polygon.push(rightPts[i]);
  if (polygon.length < 4) return null;
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (const p of polygon) {
    if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
  }

  const startAp = pointAtAlignment(alignment, startStation);
  const endAp = pointAtAlignment(alignment, endStation);
  const capEps = Math.max(1e-12, span * 1e-8);
  const insideStrict = (p: { x: number; y: number }): { inside: boolean; station: number } => {
    const proj = projectToAlignment(alignment, p);
    const st = proj.station;
    // Explicit start/end cap checks avoid projection noise on boundary edges that coincide
    // with the first or last cross-section (for example the surface outer boundary).
    const alongStart = (p.x - startAp.x) * startAp.tangent.x + (p.y - startAp.y) * startAp.tangent.y;
    const alongEnd = (p.x - endAp.x) * endAp.tangent.x + (p.y - endAp.y) * endAp.tangent.y;
    if (alongStart <= capEps || alongEnd >= -capEps) return { inside: false, station: st };
    if (!(st > startStation + epsStation && st < endStation - epsStation)) return { inside: false, station: st };
    const normal = { x: -proj.tangent.y, y: proj.tangent.x };
    const offset = (p.x - proj.point.x) * normal.x + (p.y - proj.point.y) * normal.y;
    const hw = assemblyHalfWidthsAt(assembly, st);
    const epsWidth = Math.max(1e-9, (hw.left + hw.right) * 1e-8);
    return { inside: offset > -hw.right + epsWidth && offset < hw.left - epsWidth, station: st };
  };

  const pad = Math.max(1e-6, maxWidth * 1e-6);
  const polySegments: { a: { x: number; y: number }; b: { x: number; y: number } }[] = [];
  for (let i = 0; i < polygon.length; i++) {
    polySegments.push({ a: polygon[i], b: polygon[(i + 1) % polygon.length] });
  }

  for (const edge of boundaryEdges) {
    const p = edge.a;
    const q = edge.b;
    const exMin = Math.min(p.x, q.x); const exMax = Math.max(p.x, q.x);
    const eyMin = Math.min(p.y, q.y); const eyMax = Math.max(p.y, q.y);
    if (exMax < minX - pad || exMin > maxX + pad || eyMax < minY - pad || eyMin > maxY + pad) continue;
    const pIn = insideStrict(p);
    if (pIn.inside) return pIn.station;
    const qIn = insideStrict(q);
    if (qIn.inside) return qIn.station;

    // Neither endpoint is inside. Find where the mesh boundary edge intersects the footprint
    // outline and test the middle of each resulting interval against the exact footprint.
    const rx = q.x - p.x; const ry = q.y - p.y;
    const ts = [0, 1];
    for (const seg of polySegments) {
      const sx = seg.b.x - seg.a.x; const sy = seg.b.y - seg.a.y;
      const denom = rx * sy - ry * sx;
      const scale = Math.hypot(rx, ry) * Math.hypot(sx, sy);
      if (Math.abs(denom) <= Math.max(1e-15, scale * 1e-12)) continue;
      const apx = seg.a.x - p.x; const apy = seg.a.y - p.y;
      const t = (apx * sy - apy * sx) / denom;
      const u = (apx * ry - apy * rx) / denom;
      if (t >= -1e-9 && t <= 1 + 1e-9 && u >= -1e-9 && u <= 1 + 1e-9) {
        const tc = Math.max(0, Math.min(1, t));
        if (tc > 1e-9 && tc < 1 - 1e-9) ts.push(tc);
      }
    }
    ts.sort((a, b) => a - b);
    for (let i = 0; i < ts.length - 1; i++) {
      if (ts[i + 1] - ts[i] <= 1e-9) continue;
      const tm = (ts[i] + ts[i + 1]) / 2;
      const m = { x: p.x + rx * tm, y: p.y + ry * tm };
      const mIn = insideStrict(m);
      if (mIn.inside) return mIn.station;
    }
  }
  return null;
}

function corridorStampAlignment(a: Alignment): string {
  return JSON.stringify({ id: a.id, name: a.name, startStation: a.startStation, entities: a.entities, stationEquations: a.stationEquations, provenance: a.provenance });
}
function corridorStampProfile(p: VerticalProfile | null): string | null {
  if (!p) return null;
  return JSON.stringify({ id: p.id, name: p.name, alignmentId: p.alignmentId, units: p.units, points: p.points, grades: p.grades, curves: p.curves });
}
function corridorStampSurface(s: TerrainSurface | null): string | null {
  if (!s) return null;
  return JSON.stringify({ id: s.id, name: s.name, crs: s.crs, units: s.units, points: s.points, triangles: s.triangles, breaklines: s.breaklines, metadata: s.metadata, provenance: s.provenance });
}
function corridorStampSettings(c: Corridor): string {
  return JSON.stringify({ stationInterval: c.stationInterval, criticalStations: c.criticalStations, startStation: c.startStation, endStation: c.endStation, calcSettings: c.calcSettings, designParams: c.designParams });
}
function corridorStampAssembly(a: RoadAssembly | null): string | null {
  if (!a) return null;
  return JSON.stringify({ id: a.id, name: a.name, units: a.units, crownCrossfall: a.crownCrossfall, lanes: a.lanes, shoulders: a.shoulders, pavementLayers: a.pavementLayers, subgrade: a.subgrade, sideSlopes: a.sideSlopes, ditches: a.ditches, drainage: a.drainage, median: a.median, widthTapers: a.widthTapers ?? [], extraComponents: a.extraComponents });
}

export function refreshCorridorSourceStamps(
  corridor: Corridor,
  alignment: Alignment | null,
  profile: VerticalProfile | null,
  surface: TerrainSurface | null,
  assembly: RoadAssembly | null,
): CorridorSourceStamps {
  return {
    alignment: alignment ? corridorStampAlignment(alignment) : null,
    profile: corridorStampProfile(profile),
    surface: corridorStampSurface(surface),
    assembly: corridorStampAssembly(assembly),
    settings: corridorStampSettings(corridor),
  };
}

export function isCorridorStale(
  corridor: Corridor,
  alignment: Alignment | null,
  profile: VerticalProfile | null,
  surface: TerrainSurface | null,
  assembly: RoadAssembly | null,
): boolean {
  if (!alignment) return true;
  if (corridor.calculationVersion !== CORRIDOR_CALCULATION_VERSION) return true;
  if (corridor.alignmentId !== alignment.id) return true;
  if (corridor.profileId !== (profile ? profile.id : null)) return true;
  if (corridor.existingSurfaceId !== (surface ? surface.id : null)) return true;
  if (corridor.assemblyId !== (assembly ? assembly.id : null)) return true;
  const stamps = corridor.sourceStamps;
  if (stamps.alignment !== corridorStampAlignment(alignment)) return true;
  if (stamps.profile !== corridorStampProfile(profile)) return true;
  if (stamps.surface !== corridorStampSurface(surface)) return true;
  if (stamps.assembly !== corridorStampAssembly(assembly)) return true;
  if (stamps.settings !== corridorStampSettings(corridor)) return true;
  return false;
}

function collectCriticalStations(
  alignment: Alignment,
  profile: VerticalProfile | null,
  surface: TerrainSurface | null,
  assembly: RoadAssembly | null,
  userStations: number[],
  startStation: number,
  endStation: number,
): number[] {
  const out: number[] = [];
  const push = (s: number) => { if (Number.isFinite(s)) out.push(s); };
  // entity endpoints
  let d = 0;
  const total = alignmentLength(alignment);
  push(alignment.startStation);
  for (const e of alignment.entities) {
    const L = entityLength(e);
    push(distanceToStationValue(alignment, d));
    d += L;
  }
  push(distanceToStationValue(alignment, total));
  // vertical curve stations
  if (profile) {
    for (const c of profile.curves) {
      push(c.pvcStation); push(c.pviStation); push(c.pvtStation);
    }
  }
  // terrain breaklines projected
  if (surface) {
    for (const bl of surface.breaklines ?? []) {
      for (const p of bl.vertices ?? []) {
        const proj = projectToAlignment(alignment, { x: p.x, y: p.y });
        push(proj.station);
      }
    }
  }
  if (assembly) {
    for (const wt of assembly.widthTapers ?? []) push(wt.station);
  }
  for (const s of userStations) push(s);
  // filter to range
  return out.filter((s) => s >= startStation - 1e-9 && s <= endStation + 1e-9);
}

function signedOffset(alignment: Alignment, station: number, point: { x: number; y: number }): number {
  const ap = pointAtAlignment(alignment, station);
  return (point.x - ap.x) * ap.normal.x + (point.y - ap.y) * ap.normal.y;
}

function assemblyBreakOffsets(assembly: RoadAssembly | null, hw: { left: number; right: number }): number[] {
  const offs = [-hw.right, 0, hw.left];
  if (!assembly) return offs;
  if (assembly.median) offs.push(-assembly.median.width / 2, assembly.median.width / 2);
  return offs;
}

interface SectionResult {
  centerZ: number | null;
  cutArea: number;
  fillArea: number;
  terrainCoverage: boolean;
  sampleCount: number;
  converged: boolean;
  integrationMethod: string;
  pt: { x: number; y: number };
  secErrors: string[];
  secWarnings: string[];
}

function computeSection(
  st: number,
  alignment: Alignment | null,
  profile: VerticalProfile | null,
  surface: TerrainSurface | null,
  assembly: RoadAssembly | null,
  hw: { left: number; right: number },
  crossfall: number,
  idx: ReturnType<typeof indexSurface> | null,
  tol: number,
  maxSub: number,
): SectionResult {
  const secErrors: string[] = [];
  const secWarnings: string[] = [];
  let centerZ: number | null = null;
  let terrainCoverage = true;
  let pt: { x: number; y: number } = { x: 0, y: 0 };
  let cutArea = 0;
  let fillArea = 0;
  let sampleCount = 0;
  let converged = true;
  const integrationMethod = 'adaptive-simpson';

  if (!alignment) {
    secErrors.push('Horizontal alignment reference is missing.');
    return { centerZ, cutArea: 0, fillArea: 0, terrainCoverage: false, sampleCount: 0, converged: false, integrationMethod, pt, secErrors, secWarnings };
  }
  try {
    const ap = pointAtAlignment(alignment!, st);
    pt = { x: ap.x, y: ap.y };
    if (profile) {
      centerZ = profileElevationAt(profile, st);
      if (centerZ === null) secErrors.push('Proposed elevation unavailable at station.');
    } else {
      secErrors.push('Vertical profile reference is missing.');
    }
    if (centerZ === null || !Number.isFinite(centerZ)) {
      return { centerZ, cutArea: 0, fillArea: 0, terrainCoverage: false, sampleCount: 0, converged: false, integrationMethod, pt, secErrors, secWarnings };
    }
    const centerElevation = centerZ;
    const proposedAt = (off: number): number => centerElevation + crossfall * off;

    // Breakpoints. Offsets are positive to the left of the travel direction.
    const bps = new Set<number>();
    bps.add(-hw.right);
    bps.add(hw.left);
    for (const o of assemblyBreakOffsets(assembly, hw)) {
      if (o >= -hw.right - 1e-9 && o <= hw.left + 1e-9) bps.add(Math.max(-hw.right, Math.min(hw.left, o)));
    }
    if (surface) {
      for (const bl of surface.breaklines ?? []) {
        for (const v of bl.vertices ?? []) {
          const projStation = projectToAlignment(alignment!, { x: v.x, y: v.y }).station;
          if (Math.abs(projStation - st) <= 1) {
            const off = signedOffset(alignment, st, { x: v.x, y: v.y });
            if (off >= -hw.right - 1e-9 && off <= hw.left + 1e-9) bps.add(Math.max(-hw.right, Math.min(hw.left, off)));
          }
        }
      }
    }
    const bpArr = Array.from(bps).sort((a, b) => a - b);

    // adaptive integration over each subinterval
    const minInterval = (hw.left + hw.right) / Math.pow(2, maxSub);
    function terrainAt(off: number): number | null {
      const pp = offsetAtAlignment(alignment!, st, off);
      return idx ? idx.elevationAt(pp.x, pp.y) : null;
    }
    function simpson(lo: number, mid: number, hi: number, d0: number, d1: number, d2: number): { cut: number; fill: number } {
      const w = hi - lo;
      return {
        cut: (w / 6) * (Math.max(d0, 0) + 4 * Math.max(d1, 0) + Math.max(d2, 0)),
        fill: (w / 6) * (Math.max(-d0, 0) + 4 * Math.max(-d1, 0) + Math.max(-d2, 0)),
      };
    }
    function integrate(lo: number, hi: number, depth: number): { cut: number; fill: number; cov: boolean; samples: number; converged: boolean } {
      const mid = (lo + hi) / 2;
      const e0 = terrainAt(lo); const e1 = terrainAt(mid); const e2 = terrainAt(hi);
      const p0 = proposedAt(lo); const p1 = proposedAt(mid); const p2 = proposedAt(hi);
      const d0 = e0 === null ? null : (e0 - p0);
      const d1 = e1 === null ? null : (e1 - p1);
      const d2 = e2 === null ? null : (e2 - p2);
      let cov = true;
      if (d0 === null || d1 === null || d2 === null) cov = false;
      if (!cov) return { cut: 0, fill: 0, cov: false, samples: 3, converged: false };
      const dd0 = d0 as number; const dd1 = d1 as number; const dd2 = d2 as number;
      const whole = simpson(lo, mid, hi, dd0, dd1, dd2);
      if (depth >= maxSub) {
        converged = false;
        return { cut: whole.cut, fill: whole.fill, cov: true, samples: 3, converged: false };
      }
      // subdivide and compare
      const m1 = (lo + mid) / 2; const m2 = (mid + hi) / 2;
      const e0l = terrainAt(lo); const e1l = terrainAt(m1); const e2l = terrainAt(mid);
      const e0r = terrainAt(mid); const e1r = terrainAt(m2); const e2r = terrainAt(hi);
      // reuse d values if available
      const dl0 = e0l === null ? null : (e0l - proposedAt(lo));
      const dl1 = e1l === null ? null : (e1l - proposedAt(m1));
      const dl2 = e2l === null ? null : (e2l - proposedAt(mid));
      const dr0 = e0r === null ? null : (e0r - proposedAt(mid));
      const dr1 = e1r === null ? null : (e1r - proposedAt(m2));
      const dr2 = e2r === null ? null : (e2r - proposedAt(hi));
      if (dl0 === null || dl1 === null || dl2 === null || dr0 === null || dr1 === null || dr2 === null) {
        return { cut: whole.cut, fill: whole.fill, cov: true, samples: 6, converged: false };
      }
      const left = simpson(lo, m1, mid, dl0 as number, dl1 as number, dl2 as number);
      const right = simpson(mid, m2, hi, dr0 as number, dr1 as number, dr2 as number);
      const diff = Math.abs((left.cut + right.cut) - whole.cut) + Math.abs((left.fill + right.fill) - whole.fill);
      if (diff <= tol * (Math.abs(whole.cut) + Math.abs(whole.fill) + 1)) {
        return { cut: left.cut + right.cut, fill: left.fill + right.fill, cov: true, samples: 9, converged: true };
      }
      const L = integrate(lo, mid, depth + 1);
      const R = integrate(mid, hi, depth + 1);
      return { cut: L.cut + R.cut, fill: L.fill + R.fill, cov: L.cov && R.cov, samples: L.samples + R.samples, converged: L.converged && R.converged };
    }

    for (let i = 0; i < bpArr.length - 1; i++) {
      const lo = bpArr[i];
      const hi = bpArr[i + 1];
      if (hi - lo < 1e-12) continue;
      const r = integrate(lo, hi, 0);
      cutArea += r.cut;
      fillArea += r.fill;
      if (!r.cov) terrainCoverage = false;
      if (!r.converged) converged = false;
      sampleCount += r.samples;
    }
    if (!terrainCoverage) secWarnings.push('Terrain coverage missing at one or more sample points.');
    if (!converged) secWarnings.push('Integration did not converge within subdivision limit.');
  } catch (err) {
    secErrors.push(err instanceof Error ? err.message : String(err));
  }
  return { centerZ, cutArea: Number.isFinite(cutArea) ? cutArea : 0, fillArea: Number.isFinite(fillArea) ? fillArea : 0, terrainCoverage, sampleCount, converged, integrationMethod, pt, secErrors, secWarnings };
}

function convertProfileUnits(p: VerticalProfile, factor: number, targetUnits: LengthUnit): VerticalProfile {
  return {
    ...p,
    units: targetUnits,
    points: p.points.map((pt) => ({ station: pt.station * factor, elevation: pt.elevation * factor })),
    grades: p.grades.map((g) => ({ ...g, startStation: g.startStation * factor, endStation: g.endStation * factor, startElevation: g.startElevation * factor })),
    curves: p.curves.map((c) => ({
      ...c,
      pvcStation: c.pvcStation * factor,
      pviStation: c.pviStation * factor,
      pvtStation: c.pvtStation * factor,
      pviElevation: c.pviElevation * factor,
      length: c.length * factor,
    })),
  };
}

function convertSurfaceUnits(s: TerrainSurface, factor: number, targetUnits: LengthUnit): TerrainSurface {
  const scale = (p: { x: number; y: number }) => ({ ...p, x: p.x * factor, y: p.y * factor });
  return {
    ...s,
    units: targetUnits,
    points: s.points.map((p) => ({ ...p, x: p.x * factor, y: p.y * factor, z: p.z * factor })),
    breaklines: s.breaklines.map((b) => ({ ...b, vertices: b.vertices.map(scale) })),
    boundary: s.boundary ? { ...s.boundary, vertices: s.boundary.vertices.map(scale) } : null,
    holes: s.holes.map((h) => ({ ...h, vertices: h.vertices.map(scale) })),
    metadata: { ...s.metadata, verticalUnit: targetUnits } as TerrainSurface['metadata'],
  };
}

function convertAssemblyUnits(a: RoadAssembly, factor: number, targetUnits: LengthUnit): RoadAssembly {
  return {
    ...a,
    units: targetUnits,
    lanes: a.lanes.map((l) => ({ ...l, width: l.width * factor })),
    shoulders: a.shoulders.map((s) => ({ ...s, width: s.width * factor })),
    pavementLayers: a.pavementLayers.map((l) => ({ ...l, thickness: l.thickness * factor })),
    subgrade: a.subgrade ? { ...a.subgrade, depth: a.subgrade.depth * factor } : null,
    ditches: a.ditches.map((d) => ({ ...d, width: d.width * factor, depth: d.depth * factor })),
    drainage: a.drainage.map((d) => ({ ...d, width: d.width * factor, depth: d.depth * factor })),
    median: a.median ? { ...a.median, width: a.median.width * factor } : null,
    widthTapers: (a.widthTapers ?? []).map((t) => ({ station: t.station, leftHalfWidth: t.leftHalfWidth * factor, rightHalfWidth: t.rightHalfWidth * factor })),
  };
}

const GAUSS_NODES = [-Math.sqrt(3 / 5), 0, Math.sqrt(3 / 5)];
const GAUSS_WEIGHTS = [5 / 9, 8 / 9, 5 / 9];

/** Integrate pavement plan area from alignment curvature and a width profile.
 * Uses three-point Gauss-Legendre per entity/section segment. Exact for linear width
 * and linear curvature; taper width changes must be passed as break stations. */
function computePavementPlanArea(
  alignment: Alignment,
  startStation: number,
  endStation: number,
  widthAt: (station: number) => { left: number; right: number },
  breakStations: number[] = [],
): { area: number | null; folded: boolean } {
  const total = alignmentLength(alignment);
  const dStart = Math.max(0, Math.min(total, stationToDistance(alignment, startStation)));
  const dEnd = Math.max(0, Math.min(total, stationToDistance(alignment, endStation)));
  const pieces = alignmentIntervalPieces(alignment, dStart, dEnd);
  let area = 0;
  let folded = false;
  for (const piece of pieces) {
    const entityStart = piece.fromDistance - piece.fromLocal;
    const bps = new Set<number>([piece.fromDistance, piece.toDistance]);
    for (const s of breakStations) {
      const sd = stationToDistance(alignment, s);
      if (sd > piece.fromDistance + 1e-12 && sd < piece.toDistance - 1e-12) bps.add(sd);
    }
    const sorted = Array.from(bps).sort((a, b) => a - b);
    for (let i = 0; i < sorted.length - 1; i++) {
      const lo = sorted[i];
      const hi = sorted[i + 1];
      if (hi - lo <= 1e-12) continue;
      const mid = (lo + hi) / 2;
      const half = (hi - lo) / 2;
      for (let k = 0; k < 3; k++) {
        const d = mid + half * GAUSS_NODES[k];
        const kappa = curvatureAtEntity(piece.entity, d - entityStart);
        const station = distanceToStationValue(alignment, d);
        const w = widthAt(station);
        // Positive offset is to the left: right edge is -right, left edge is +left.
        const a = -w.right;
        const b = w.left;
        const jacA = 1 - kappa * a;
        const jacB = 1 - kappa * b;
        if (jacA <= 1e-12 || jacB <= 1e-12) folded = true;
        const integrand = (b - a) - (kappa * (b * b - a * a)) / 2;
        area += half * GAUSS_WEIGHTS[k] * integrand;
      }
    }
  }
  if (folded) return { area: null, folded: true };
  if (Number.isFinite(area) && area >= 0) return { area, folded: false };
  return { area: null, folded: false };
}

function computeCorridorQuantities(
  corridor: Corridor,
  alignment: Alignment,
  assembly: RoadAssembly | null,
  start: number,
  end: number,
): CorridorQuantities {
  const warnings: string[] = [];
  const centerlineLength = alignmentLengthBetweenStations(alignment, start, end);
  const centerlineLengthMethod: CorridorQuantities['centerlineLengthMethod'] = 'alignment-distance';
  const centerlineLengthTolerance = 1e-9 * Math.max(1, centerlineLength);

  let pavementPlanArea: number | null = null;
  let pavementAreaMethod: CorridorQuantities['pavementAreaMethod'] = 'unavailable';
  let pavementAreaTolerance = 0;
  const layers: CorridorQuantityLayer[] = [];

  if (corridor.sections.length > 0) {
    const sections = corridor.sections;
    const widthAt = (station: number): { left: number; right: number } => {
      if (station <= sections[0].station) return { left: sections[0].leftHalfWidth, right: sections[0].rightHalfWidth };
      const last = sections[sections.length - 1];
      if (station >= last.station) return { left: last.leftHalfWidth, right: last.rightHalfWidth };
      for (let i = 1; i < sections.length; i++) {
        const a = sections[i - 1];
        const b = sections[i];
        if (station <= b.station) {
          const span = b.station - a.station;
          const t = span > 1e-12 ? (station - a.station) / span : 0;
          return {
            left: a.leftHalfWidth + (b.leftHalfWidth - a.leftHalfWidth) * t,
            right: a.rightHalfWidth + (b.rightHalfWidth - a.rightHalfWidth) * t,
          };
        }
      }
      return { left: last.leftHalfWidth, right: last.rightHalfWidth };
    };
    const integrated = computePavementPlanArea(
      alignment,
      start,
      end,
      widthAt,
      sections.map((s) => s.station),
    );
    if (integrated.folded) {
      warnings.push('Pavement width exceeds the inside curve radius; offset geometry self-intersects and the plan area is undefined.');
      pavementPlanArea = null;
      pavementAreaMethod = 'unavailable';
    } else if (integrated.area !== null) {
      const area = integrated.area;
      pavementPlanArea = area;
      pavementAreaMethod = 'analytic-curvature-integration';
      pavementAreaTolerance = 1e-9 * Math.max(1, area);
      if (assembly) {
        for (const layer of assembly.pavementLayers) {
          if (!(layer.thickness > 0)) continue;
          layers.push({ layerId: layer.id, name: layer.name || layer.id, thickness: layer.thickness, volume: area * layer.thickness });
        }
      }
    }
  }

  return {
    source: 'corridor-generation',
    centerlineLength,
    centerlineLengthMethod,
    centerlineLengthTolerance,
    pavementPlanArea,
    pavementAreaMethod,
    pavementAreaTolerance,
    layers,
    warnings,
  };
}

export function generateCorridor(
  corridor: Corridor,
  alignment: Alignment | null,
  profile: VerticalProfile | null,
  surface: TerrainSurface | null,
  assembly: RoadAssembly | null,
): Corridor {
  const result = cloneCorridor(corridor);
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!alignment) errors.push('Horizontal alignment reference is missing or invalid.');
  if (alignment && alignment.stationEquations.length > 0) {
    errors.push('Station equations are not supported by corridor generation: displayed stations are not one-to-one with distance along the alignment, so sections and volumes would be ambiguous. Remove the station equations or use an alignment without equations for this corridor.');
  }
  if (alignment && !alignment.validation.ok) {
    errors.push(`Alignment has validation errors: ${alignment.validation.errors.join(' ')}`);
  }
  if (profile && !profile.validation.ok) {
    errors.push(`Vertical profile has validation errors: ${profile.validation.errors.join(' ')}`);
  }
  if (assembly && !assembly.validation.ok) {
    errors.push(`Road assembly has validation errors: ${assembly.validation.errors.join(' ')}`);
  }
  if (!profile) errors.push('Vertical profile reference is missing or invalid.');
  if (!surface) warnings.push('Existing terrain surface reference is missing; terrain coverage unavailable.');
  if (!assembly) warnings.push('Road assembly reference is missing; default widths used.');

  // Validate engineering units and CRS before any planar calculation.
  let workProfile = profile;
  let workSurface = surface;
  let workAssembly = assembly;
  let alignmentUnits: LengthUnit = 'm';
  if (alignment) {
    if (!isLengthUnit(alignment.units)) {
      errors.push(`Alignment units "${alignment.units}" are not supported.`);
    } else {
      alignmentUnits = alignment.units;
    }
  }
  if (alignment && isLengthUnit(alignment.units)) {
    const target = alignmentUnits;
    if (profile) {
      if (!isLengthUnit(profile.units)) {
        errors.push(`Profile units "${profile.units}" are not supported.`);
      } else {
        const factor = TO_METERS[profile.units] / TO_METERS[target as keyof typeof TO_METERS];
        if (Math.abs(factor - 1) > 1e-12) {
          workProfile = convertProfileUnits(profile, factor, target);
          warnings.push(`Profile units "${profile.units}" were converted to alignment units "${target}" (factor ${factor}) for calculation.`);
        }
      }
    }
    if (surface) {
      if (!isLengthUnit(surface.units)) {
        errors.push(`Surface units "${surface.units}" are not supported.`);
      } else {
        const factor = TO_METERS[surface.units] / TO_METERS[target as keyof typeof TO_METERS];
        if (Math.abs(factor - 1) > 1e-12) {
          workSurface = convertSurfaceUnits(surface, factor, target);
          warnings.push(`Surface units "${surface.units}" were converted to alignment units "${target}" (factor ${factor}) for calculation.`);
        }
      }
    }
    if (assembly) {
      if (!isLengthUnit(assembly.units)) {
        errors.push(`Road assembly units "${assembly.units}" are not supported.`);
      } else {
        const factor = TO_METERS[assembly.units] / TO_METERS[target as keyof typeof TO_METERS];
        if (Math.abs(factor - 1) > 1e-12) {
          workAssembly = convertAssemblyUnits(assembly, factor, target);
          warnings.push(`Road assembly units "${assembly.units}" were converted to alignment units "${target}" (factor ${factor}) for calculation.`);
        }
      }
    }
    for (const e of engineeringCrsErrors(alignment.crs, 'Alignment')) errors.push(e);
    if (surface) {
      for (const e of engineeringCrsErrors(surface.crs, 'Surface')) errors.push(e);
      if (alignment.crs && surface.crs) {
        const aInfo = tryDescribeCrs(alignment.crs);
        const sInfo = tryDescribeCrs(surface.crs);
        if (aInfo && sInfo && aInfo.code !== sInfo.code) {
          errors.push(`Alignment CRS ${aInfo.code} differs from surface CRS ${sInfo.code}. Reproject one object so both use the same CRS.`);
        }
      } else if (!surface.crs && alignment.crs) {
        warnings.push(`Surface CRS is not set; it was assumed to match alignment CRS ${alignment.crs}.`);
      }
    }
    if (result.units !== target) {
      if (isLengthUnit(result.units)) {
        warnings.push(`Corridor units "${result.units}" were recorded as alignment units "${target}".`);
      }
      result.units = target;
    }
  }

  if (errors.length > 0) {
    result.sections = [];
    result.geometry = null;
    result.earthwork = null;
    result.quantities = null;
    result.status = 'error';
    result.validation = { ok: false, errors, warnings };
    result.sourceStamps = { alignment: null, profile: null, surface: null, assembly: null, settings: null };
    result.provenance = { ...result.provenance, modifiedAt: new Date().toISOString() };
    return result;
  }

  const totalLen = alignment ? alignmentLength(alignment) : 0;
  const defaultStart = alignment ? alignment.startStation : 0;
  const defaultEnd = alignment ? distanceToStationValue(alignment, totalLen) : 0;
  // Keep explicit station limits; null means the range follows the alignment endpoints.
  const startStation = (result.startStation !== null && Number.isFinite(result.startStation)) ? result.startStation : defaultStart;
  const endStation = (result.endStation !== null && Number.isFinite(result.endStation)) ? result.endStation : defaultEnd;
  if (alignment && endStation < startStation) errors.push('End station must be >= start station.');

  const crossfall = workAssembly ? workAssembly.crownCrossfall : 0;

  const stations: number[] = [];
  if (alignment && errors.length === 0) {
    const crits = collectCriticalStations(alignment, workProfile, workSurface, workAssembly, result.criticalStations, startStation, endStation);
    const interval = result.stationInterval > 0 ? result.stationInterval : 20;
    for (let s = startStation; s <= endStation + 1e-9; s += interval) {
      stations.push(Math.min(endStation, s));
    }
    if (stations.length === 0 || stations[stations.length - 1] < endStation - 1e-9) stations.push(endStation);
    for (const c of crits) {
      if (!stations.some((x) => Math.abs(x - c) < 1e-9)) stations.push(c);
    }
    stations.sort((a, b) => a - b);
    const uniq: number[] = [];
    for (const s of stations) if (uniq.length === 0 || Math.abs(uniq[uniq.length - 1] - s) > 1e-9) uniq.push(s);
    stations.length = 0;
    stations.push(...uniq);
  }

  for (let i = 1; i < stations.length; i++) {
    if (stations[i] <= stations[i - 1]) { errors.push(`Duplicate or discontinuous station at ${stations[i]}.`); }
  }

  const idx = workSurface ? indexSurface(workSurface) : null;
  const maxSub = result.calcSettings.maxSubdivisions;

  const sections: CorridorSection[] = [];
  const centerline: CorridorPoint3[] = [];
  const leftEdge: CorridorPoint3[] = [];
  const rightEdge: CorridorPoint3[] = [];

  for (const st of stations) {
    const hw = assemblyHalfWidthsAt(workAssembly, st);
    const sr = computeSection(st, alignment, workProfile, workSurface, workAssembly, hw, crossfall, idx, result.calcSettings.integrationTolerance, maxSub);
    for (const e of sr.secErrors) if (!errors.includes(e)) errors.push(e);
    for (const w of sr.secWarnings) if (!warnings.includes(w)) warnings.push(w);
    const secValidation: CorridorSection['validation'] = { ok: sr.secErrors.length === 0, errors: sr.secErrors, warnings: sr.secWarnings };
    const section: CorridorSection = {
      id: `${result.id}-sec-${round3(st)}`,
      station: st,
      centerlineElevation: sr.centerZ,
      leftHalfWidth: hw.left,
      rightHalfWidth: hw.right,
      cutArea: Number.isFinite(sr.cutArea) ? sr.cutArea : null,
      fillArea: Number.isFinite(sr.fillArea) ? sr.fillArea : null,
      terrainCoverage: sr.terrainCoverage,
      sampleCount: sr.sampleCount,
      converged: sr.converged,
      integrationMethod: sr.integrationMethod,
      validation: secValidation,
    };
    sections.push(section);

    const z = (sr.centerZ !== null && Number.isFinite(sr.centerZ)) ? sr.centerZ : 0;
    centerline.push({ x: sr.pt.x, y: sr.pt.y, z });
    const leftPt = alignment ? offsetAtAlignment(alignment, st, hw.left) : sr.pt;
    const rightPt = alignment ? offsetAtAlignment(alignment, st, -hw.right) : sr.pt;
    leftEdge.push({ x: leftPt.x, y: leftPt.y, z: z + crossfall * hw.left });
    rightEdge.push({ x: rightPt.x, y: rightPt.y, z: z - crossfall * hw.right });
  }

  for (const s of sections) {
    if (!s.validation.ok) { for (const e of s.validation.errors) if (!errors.includes(e)) errors.push(e); }
    for (const w of s.validation.warnings) if (!warnings.includes(w)) warnings.push(w);
  }

  const terrainGap = workSurface && alignment && errors.length === 0 && sections.length >= 2
    ? findTerrainGapBetweenSamples(workSurface, alignment, workAssembly, startStation, endStation, stations)
    : null;

  let status: CorridorStatus = 'valid';

  const segments: CorridorEarthworkSegment[] = [];
  let cutVol = 0;
  let fillVol = 0;
  let hasVol = false;
  let incompleteCoverage = terrainGap !== null;
  let fallbackReason: string | null = null;
  const method = result.calcSettings.method;
  let terrainCoveredCount = 0;
  for (const s of sections) if (s.terrainCoverage) terrainCoveredCount++;
  const terrainCoveragePercent = sections.length > 0 ? (terrainCoveredCount / sections.length) * 100 : null;

  function sectionAreasAt(station: number): { cut: number | null; fill: number | null; coverage: boolean } {
    if (!alignment) return { cut: null, fill: null, coverage: false };
    const hw = assemblyHalfWidthsAt(workAssembly, station);
    const sr = computeSection(station, alignment, workProfile, workSurface, workAssembly, hw, crossfall, idx, result.calcSettings.integrationTolerance, maxSub);
    return { cut: Number.isFinite(sr.cutArea) ? sr.cutArea : null, fill: Number.isFinite(sr.fillArea) ? sr.fillArea : null, coverage: sr.terrainCoverage };
  }

  for (let i = 0; i < sections.length - 1; i++) {
    const a = sections[i];
    const b = sections[i + 1];
    const ds = b.station - a.station;
    if (!Number.isFinite(ds) || ds <= 0) {
      errors.push(`Invalid station interval between ${a.station} and ${b.station}.`);
      continue;
    }
    const aCut = a.cutArea; const aFill = a.fillArea;
    const bCut = b.cutArea; const bFill = b.fillArea;
    const aCov = a.terrainCoverage; const bCov = b.terrainCoverage;

    const aNet = (aCut ?? 0) - (aFill ?? 0);
    const bNet = (bCut ?? 0) - (bFill ?? 0);
    const transition = (aNet > 0 && bNet < 0) || (aNet < 0 && bNet > 0);
    let transitionStation: number | null = null;
    if (transition) {
      const u = Math.abs(aNet) / (Math.abs(aNet) + Math.abs(bNet));
      transitionStation = a.station + u * ds;
    }

    const segmentMethod: CorridorEarthworkSegment['method'] = transition ? 'transition-split' : method;

    if (!aCov || !bCov) {
      incompleteCoverage = true;
      segments.push({ fromStation: a.station, toStation: b.station, cutVolume: null, fillVolume: null, method: segmentMethod, transitionStation });
      warnings.push(`Segment ${a.station}-${b.station} has insufficient terrain coverage; quantity not calculated.`);
      continue;
    }

    if (terrainGap !== null && terrainGap >= a.station - 1e-9 && terrainGap <= b.station + 1e-9) {
      incompleteCoverage = true;
      segments.push({ fromStation: a.station, toStation: b.station, cutVolume: null, fillVolume: null, method: segmentMethod, transitionStation });
      warnings.push(`Segment ${a.station}-${b.station} has a terrain hole or boundary gap between coverage samples; quantity not calculated.`);
      continue;
    }

    if (transition && transitionStation !== null) {
      const ts = transitionStation;
      const ds1 = ts - a.station;
      const ds2 = b.station - ts;
      const midSec = sectionAreasAt(ts);
      if (!midSec.coverage) {
        incompleteCoverage = true;
        segments.push({ fromStation: a.station, toStation: b.station, cutVolume: null, fillVolume: null, method: 'transition-split', transitionStation });
        warnings.push(`Segment ${a.station}-${b.station} has insufficient terrain coverage at the transition station; quantity not calculated.`);
        continue;
      }
      const tCut = midSec.cut ?? 0;
      const tFill = midSec.fill ?? 0;
      let segCut = 0; let segFill = 0; let has = false;
      if (ds1 > 0) {
        const c1 = (ds1 / 2) * ((aCut ?? 0) + Math.max(tCut, 0));
        const f1 = (ds1 / 2) * ((aFill ?? 0) + Math.max(tFill, 0));
        segCut += c1; segFill += f1; has = true;
      }
      if (ds2 > 0) {
        const c2 = (ds2 / 2) * (Math.max(tCut, 0) + (bCut ?? 0));
        const f2 = (ds2 / 2) * (Math.max(tFill, 0) + (bFill ?? 0));
        segCut += c2; segFill += f2; has = true;
      }
      if (has) { cutVol += segCut; fillVol += segFill; hasVol = true; }
      segments.push({ fromStation: a.station, toStation: b.station, cutVolume: has ? segCut : null, fillVolume: has ? segFill : null, method: 'transition-split', transitionStation });
      continue;
    }

    if (method === 'prismoidal') {
      const midStation = (a.station + b.station) / 2;
      const midSec = sectionAreasAt(midStation);
      if (!midSec.coverage) {
        incompleteCoverage = true;
        segments.push({ fromStation: a.station, toStation: b.station, cutVolume: null, fillVolume: null, method: 'prismoidal', transitionStation: null });
        warnings.push(`Segment ${a.station}-${b.station} has insufficient terrain coverage at the midpoint; quantity not calculated.`);
        continue;
      }
      if (midSec.cut !== null && midSec.fill !== null) {
        const cutV = (ds / 6) * ((aCut ?? 0) + 4 * (midSec.cut) + (bCut ?? 0));
        const fillV = (ds / 6) * ((aFill ?? 0) + 4 * (midSec.fill) + (bFill ?? 0));
        cutVol += cutV; fillVol += fillV; hasVol = true;
        segments.push({ fromStation: a.station, toStation: b.station, cutVolume: cutV, fillVolume: fillV, method: 'prismoidal', transitionStation: null });
      } else {
        const cutV = (ds / 2) * ((aCut ?? 0) + (bCut ?? 0));
        const fillV = (ds / 2) * ((aFill ?? 0) + (bFill ?? 0));
        cutVol += cutV; fillVol += fillV; hasVol = true;
        fallbackReason = fallbackReason ?? 'Prismoidal midpoint section unavailable; fell back to average end area.';
        segments.push({ fromStation: a.station, toStation: b.station, cutVolume: cutV, fillVolume: fillV, method: 'average-end-area', transitionStation: null });
      }
    } else {
      const midStation = (a.station + b.station) / 2;
      const midSec = sectionAreasAt(midStation);
      if (!midSec.coverage) {
        incompleteCoverage = true;
        segments.push({ fromStation: a.station, toStation: b.station, cutVolume: null, fillVolume: null, method: 'average-end-area', transitionStation: null });
        warnings.push(`Segment ${a.station}-${b.station} has insufficient terrain coverage at the midpoint; quantity not calculated.`);
        continue;
      }
      const cutV = (ds / 2) * ((aCut ?? 0) + (bCut ?? 0));
      const fillV = (ds / 2) * ((aFill ?? 0) + (bFill ?? 0));
      cutVol += cutV; fillVol += fillV; hasVol = true;
      segments.push({ fromStation: a.station, toStation: b.station, cutVolume: cutV, fillVolume: fillV, method: 'average-end-area', transitionStation: null });
    }
  }

  const totalsValid = hasVol && !incompleteCoverage;
  if (incompleteCoverage) warnings.push('One or more corridor segments have insufficient terrain coverage; total cut and fill volumes are not reported.');

  let adjustments: CorridorEarthwork['adjustments'] = null;
  const swell = result.calcSettings.swellFactor;
  const shrink = result.calcSettings.shrinkageFactor;
  // validate factors
  const factorErrors: string[] = [];
  if (swell !== null && (!Number.isFinite(swell) || swell <= 0 || swell > 100)) factorErrors.push('Swell factor must be a finite number in (0, 100].');
  if (shrink !== null && (!Number.isFinite(shrink) || shrink <= 0 || shrink > 100)) factorErrors.push('Shrinkage factor must be a finite number in (0, 100].');
  for (const e of factorErrors) if (!errors.includes(e)) errors.push(e);
  if (swell !== null || shrink !== null) {
    if (factorErrors.length > 0) {
      adjustments = { swellFactor: swell, shrinkageFactor: shrink, looseExcavationVolume: null, compactedFillVolume: null, status: 'invalid' };
    } else {
      const loose = (swell !== null && totalsValid) ? cutVol * swell : null;
      const compacted = (shrink !== null && totalsValid) ? fillVol * shrink : null;
      adjustments = {
        swellFactor: swell,
        shrinkageFactor: shrink,
        looseExcavationVolume: loose,
        compactedFillVolume: compacted,
        status: !totalsValid ? 'incomplete' : ((swell === null || shrink === null) ? 'partial' : 'applied'),
      };
    }
  }

  const earthwork: CorridorEarthwork | null = sections.length >= 2 ? {
    method,
    cutVolume: totalsValid ? cutVol : null,
    fillVolume: totalsValid ? fillVol : null,
    segments,
    terrainCoveragePercent,
    adjustments,
    fallbackReason,
  } : null;

  result.sections = sections;
  result.geometry = sections.length > 0 ? { centerline, leftEdge, rightEdge } : null;
  result.earthwork = earthwork;
  const quantities = computeCorridorQuantities(result, alignment!, workAssembly, startStation, endStation);
  for (const w of quantities.warnings) if (!warnings.includes(w)) warnings.push(w);
  result.quantities = quantities;
  if (errors.length > 0) status = 'error';
  else if (sections.length === 0) status = 'error';
  else if (sections.every((s) => !s.terrainCoverage)) status = 'insufficient-data';
  else if (warnings.length > 0) status = 'warning';
  else status = 'valid';
  result.validation = { ok: errors.length === 0, errors, warnings };
  result.status = status;
  result.calculationVersion = CORRIDOR_CALCULATION_VERSION;
  result.sourceStamps = {
    alignment: alignment ? corridorStampAlignment(alignment) : null,
    profile: corridorStampProfile(profile),
    surface: corridorStampSurface(surface),
    assembly: corridorStampAssembly(assembly),
    settings: corridorStampSettings(result),
  };
  result.provenance = { ...result.provenance, modifiedAt: new Date().toISOString() };
  return result;
}
