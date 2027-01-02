/**
 * Revision compare: compare two versions of a drawing (for example two .stpdraw.json files
 * or the current drawing and an older saved file).
 *
 * Entities are matched by their stable entity ID:
 *  - present only in After → added
 *  - present only in Before → removed
 *  - present in both, geometry equal within tolerance → unchanged
 *  - present in both, geometry moved by a translation → moved (dx, dy, distance)
 *  - present in both, geometry changed in another way → modified
 *
 * Surfaces are matched by ID, then by name (case-insensitive). For each matched surface pair
 * the earthwork between the old surface (existing) and the new surface (proposed) gives the
 * cut/fill volume change from Before to After. Units follow the drawing units.
 *
 * This module is pure and has no DOM dependency.
 */
import type { DrawingDocument } from './document';
import type { Entity, Geometry } from './types';
import { geometryBBox } from './geometry';
import type { TerrainSurface } from './terrain';
import { computeEarthwork, type EarthworkMethod } from './earthwork';
import { AREA_UNIT, VOLUME_UNIT, type LengthUnit } from './units';

export interface RevisionCompareOptions {
  /** Coordinate comparison tolerance in drawing units. Default 1e-6. */
  tolerance?: number;
  /** Earthwork method for the volume change. Default 'both' (primary result is the grid result). */
  earthworkMethod?: EarthworkMethod;
  /** Optional grid cell size for the grid volume method. */
  gridSize?: number;
}

export interface RevisionEntityChange {
  entity: Entity;
  before: Entity;
  kind: 'moved' | 'modified';
  dx: number;
  dy: number;
  distance: number;
}

export type RevisionSurfaceStatus = 'unchanged' | 'changed' | 'added' | 'removed';

export interface RevisionSurfaceChange {
  name: string;
  status: RevisionSurfaceStatus;
  beforeId?: string;
  afterId?: string;
  beforePoints?: number;
  afterPoints?: number;
  area?: number;
  cutVolume?: number;
  fillVolume?: number;
  netVolume?: number;
  error?: string;
  notes: string[];
}

export interface RevisionVolumeTotals {
  area: number;
  cutVolume: number;
  fillVolume: number;
  netVolume: number;
}

export interface RevisionCompareResult {
  ok: boolean;
  error?: string;
  beforeName: string;
  afterName: string;
  /** Drawing units used for the reported distances and volumes (After version when available). */
  units: LengthUnit;
  tolerance: number;
  added: Entity[];
  removed: Entity[];
  moved: RevisionEntityChange[];
  unchanged: number;
  surfaces: RevisionSurfaceChange[];
  totals: RevisionVolumeTotals;
  warnings: string[];
  assumptions: string[];
}

function numbersEqual(a: number, b: number, tol: number): boolean {
  if (a === b) return true;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  return Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b));
}

function pointEqual(a: { x: number; y: number }, b: { x: number; y: number }, tol: number): boolean {
  return numbersEqual(a.x, b.x, tol) && numbersEqual(a.y, b.y, tol);
}

/** Compare two geometries with a numeric tolerance. */
export function geometriesEqual(a: Geometry, b: Geometry, tol = 1e-6): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  switch (a.kind) {
    case 'point':
      return pointEqual(a, b as typeof a, tol) && numbersEqual(a.z ?? 0, (b as typeof a).z ?? 0, tol);
    case 'line': {
      const o = b as typeof a;
      return pointEqual(a.a, o.a, tol) && pointEqual(a.b, o.b, tol);
    }
    case 'polyline': {
      const o = b as typeof a;
      if (a.closed !== o.closed || a.vertices.length !== o.vertices.length) return false;
      return a.vertices.every((p, i) => pointEqual(p, o.vertices[i], tol));
    }
    case 'circle': {
      const o = b as typeof a;
      return pointEqual(a.c, o.c, tol) && numbersEqual(a.r, o.r, tol);
    }
    case 'arc': {
      const o = b as typeof a;
      return (
        pointEqual(a.c, o.c, tol) &&
        numbersEqual(a.r, o.r, tol) &&
        numbersEqual(a.start, o.start, tol) &&
        numbersEqual(a.end, o.end, tol)
      );
    }
    case 'text': {
      const o = b as typeof a;
      return (
        pointEqual(a.at, o.at, tol) &&
        a.text === o.text &&
        numbersEqual(a.height, o.height, tol) &&
        numbersEqual(a.rotation, o.rotation, tol)
      );
    }
    case 'hatch': {
      const o = b as typeof a;
      return (
        a.pattern === o.pattern &&
        numbersEqual(a.angle, o.angle, tol) &&
        numbersEqual(a.spacing, o.spacing, tol) &&
        a.boundary.length === o.boundary.length &&
        a.boundary.every((p, i) => pointEqual(p, o.boundary[i], tol))
      );
    }
    case 'dimension': {
      const o = b as typeof a;
      return (
        a.mode === o.mode &&
        pointEqual(a.a, o.a, tol) &&
        pointEqual(a.b, o.b, tol) &&
        numbersEqual(a.offset, o.offset, tol) &&
        numbersEqual(a.height, o.height, tol)
      );
    }
  }
}

function geometryCenter(g: Geometry): { x: number; y: number } {
  const b = geometryBBox(g);
  return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
}

function surfaceKey(s: TerrainSurface): string {
  const points = s.points.map((p) => `${p.x},${p.y},${p.z}`).join(';');
  const triangles = s.triangles.map((t) => `${t.a},${t.b},${t.c}`).join(';');
  const constraints = [
    ...s.breaklines.map((b) => `B${b.closed ? 1 : 0}:${b.vertices.map((v) => `${v.x},${v.y}`).join('|')}`),
    ...s.holes.map((h) => `H:${h.vertices.map((v) => `${v.x},${v.y}`).join('|')}`),
    s.boundary ? `HULL:${s.boundary.vertices.map((v) => `${v.x},${v.y}`).join('|')}` : '',
  ].join(';');
  return `${points}#${triangles}#${constraints}`;
}

/** Compare two drawings and return added, removed and moved geometry plus earthwork volume change. */
export function compareRevisions(
  before: DrawingDocument,
  after: DrawingDocument,
  options: RevisionCompareOptions = {},
): RevisionCompareResult {
  const tolerance = options.tolerance ?? 1e-6;
  const warnings: string[] = [];
  const assumptions: string[] = [
    'Entities are matched by entity ID. Geometry recreated with a new ID shows as removed and added.',
    `Geometry equality uses a tolerance of ${tolerance} drawing units.`,
    'Moved means a translation only (same shape, shifted centre). Other geometry changes are listed as modified.',
    'Cut volume is material removed from the Before surface to reach the After surface; fill volume is material added; net = cut - fill.',
    'Volume change compares each matched surface (Before as existing, After as proposed) with the approximate earthwork methods. It is not a substitute for an engineering-grade design model and independent checking.',
  ];

  const units: LengthUnit = after?.state.units ?? before?.state.units ?? 'm';
  const base = (error: string): RevisionCompareResult => ({
    ok: false,
    error,
    beforeName: before?.state.name ?? '',
    afterName: after?.state.name ?? '',
    units,
    tolerance,
    added: [],
    removed: [],
    moved: [],
    unchanged: 0,
    surfaces: [],
    totals: { area: 0, cutVolume: 0, fillVolume: 0, netVolume: 0 },
    warnings,
    assumptions,
  });

  if (!before || !after) return base('Both versions are needed for the comparison.');
  if (before === after) warnings.push('Before and After are the same drawing object; no changes are expected.');
  if (before.state.crs !== after.state.crs) {
    warnings.push(
      `CRS differs (Before: ${before.state.crs ?? 'not set'}, After: ${after.state.crs ?? 'not set'}). Coordinates may use different frames; geometry comparison is numerical only.`,
    );
  }
  if (before.state.units !== after.state.units) {
    warnings.push(`Units differ (Before: ${before.state.units}, After: ${after.state.units}). Distances and volumes use each version's drawing units.`);
  }

  // ---- Entities -----------------------------------------------------------
  const added: Entity[] = [];
  const removed: Entity[] = [];
  const moved: RevisionEntityChange[] = [];
  let unchanged = 0;

  const beforeEntities = before.entityList();
  const afterEntities = after.entityList();
  const beforeById = new Map(beforeEntities.map((e) => [e.id, e]));
  const afterById = new Map(afterEntities.map((e) => [e.id, e]));

  for (const a of afterById.values()) {
    const b = beforeById.get(a.id);
    if (!b) {
      added.push(a);
      continue;
    }
    if (geometriesEqual(a.geometry, b.geometry, tolerance)) {
      unchanged++;
      continue;
    }
    const ca = geometryCenter(a.geometry);
    const cb = geometryCenter(b.geometry);
    const dx = ca.x - cb.x;
    const dy = ca.y - cb.y;
    const distance = Math.hypot(dx, dy);
    const kind: 'moved' | 'modified' = distance > tolerance ? 'moved' : 'modified';
    moved.push({ entity: a, before: b, kind, dx, dy, distance });
  }
  for (const b of beforeById.values()) {
    if (!afterById.has(b.id)) removed.push(b);
  }
  added.sort((x, y) => x.id.localeCompare(y.id));
  removed.sort((x, y) => x.id.localeCompare(y.id));
  moved.sort((x, y) => y.distance - x.distance || x.entity.id.localeCompare(y.entity.id));

  // ---- Surfaces -----------------------------------------------------------
  const beforeSurfaces = before.orderedSurfaces();
  const afterSurfaces = after.orderedSurfaces();
  const usedBefore = new Set<string>();
  const surfaces: RevisionSurfaceChange[] = [];

  const keyName = (s: TerrainSurface) => s.name.trim().toLowerCase();

  for (const afterSurface of afterSurfaces) {
    let beforeSurface = beforeSurfaces.find((s) => s.id === afterSurface.id && !usedBefore.has(s.id));
    if (!beforeSurface) {
      beforeSurface = beforeSurfaces.find((s) => !usedBefore.has(s.id) && keyName(s) === keyName(afterSurface));
    }
    if (!beforeSurface) {
      surfaces.push({
        name: afterSurface.name,
        status: 'added',
        afterId: afterSurface.id,
        afterPoints: afterSurface.points.length,
        notes: ['Surface exists only in After.'],
      });
      continue;
    }
    usedBefore.add(beforeSurface.id);
    const notes: string[] = [];
    if (beforeSurface.crs !== afterSurface.crs) {
      notes.push(`CRS differs (Before: ${beforeSurface.crs ?? 'not set'}, After: ${afterSurface.crs ?? 'not set'}).`);
      warnings.push(`Surface "${afterSurface.name}": CRS differs between versions; volumes follow the drawing units.`);
    }
    if (beforeSurface.units !== afterSurface.units || beforeSurface.metadata.verticalUnit !== afterSurface.metadata.verticalUnit) {
      notes.push(
        `Units differ (Before: ${beforeSurface.units}/${beforeSurface.metadata.verticalUnit}, After: ${afterSurface.units}/${afterSurface.metadata.verticalUnit}).`,
      );
      warnings.push(`Surface "${afterSurface.name}": units differ between versions; volumes may not be comparable.`);
    }
    if (surfaceKey(beforeSurface) === surfaceKey(afterSurface)) {
      surfaces.push({
        name: afterSurface.name,
        status: 'unchanged',
        beforeId: beforeSurface.id,
        afterId: afterSurface.id,
        beforePoints: beforeSurface.points.length,
        afterPoints: afterSurface.points.length,
        notes: notes.length ? notes : ['No surface change.'],
      });
      continue;
    }
    const ew = computeEarthwork(beforeSurface, afterSurface, {
      method: options.earthworkMethod ?? 'both',
      gridSize: options.gridSize,
      units: afterSurface.units ?? beforeSurface.units,
    });
    if (!ew.ok || !ew.primary) {
      const error = ew.error ?? 'Earthwork volume could not be computed.';
      surfaces.push({
        name: afterSurface.name,
        status: 'changed',
        beforeId: beforeSurface.id,
        afterId: afterSurface.id,
        beforePoints: beforeSurface.points.length,
        afterPoints: afterSurface.points.length,
        error,
        notes,
      });
      warnings.push(`Surface "${afterSurface.name}": ${error}`);
      continue;
    }
    surfaces.push({
      name: afterSurface.name,
      status: 'changed',
      beforeId: beforeSurface.id,
      afterId: afterSurface.id,
      beforePoints: beforeSurface.points.length,
      afterPoints: afterSurface.points.length,
      area: ew.primary.area,
      cutVolume: ew.primary.cutVolume,
      fillVolume: ew.primary.fillVolume,
      netVolume: ew.primary.netVolume,
      notes,
    });
    for (const w of ew.warnings) warnings.push(`Surface "${afterSurface.name}": ${w}`);
  }
  for (const beforeSurface of beforeSurfaces) {
    if (usedBefore.has(beforeSurface.id)) continue;
    surfaces.push({
      name: beforeSurface.name,
      status: 'removed',
      beforeId: beforeSurface.id,
      beforePoints: beforeSurface.points.length,
      notes: ['Surface exists only in Before.'],
    });
  }

  const totals: RevisionVolumeTotals = { area: 0, cutVolume: 0, fillVolume: 0, netVolume: 0 };
  for (const s of surfaces) {
    if (s.status !== 'changed' || s.cutVolume === undefined) continue;
    totals.area += s.area ?? 0;
    totals.cutVolume += s.cutVolume;
    totals.fillVolume += s.fillVolume ?? 0;
    totals.netVolume += s.netVolume ?? 0;
  }

  return {
    ok: true,
    beforeName: before.state.name,
    afterName: after.state.name,
    units,
    tolerance,
    added,
    removed,
    moved,
    unchanged,
    surfaces,
    totals,
    warnings,
    assumptions,
  };
}

/** Plain-text report of a revision comparison. */
export function revisionCompareReport(result: RevisionCompareResult): string[] {
  const lines: string[] = [];
  lines.push('Revision comparison report');
  lines.push(`Before (old): ${result.beforeName}`);
  lines.push(`After (new): ${result.afterName}`);
  if (!result.ok) {
    lines.push(`Error: ${result.error ?? 'unknown'}`);
    return lines;
  }
  lines.push(`Geometry: ${result.added.length} added, ${result.removed.length} removed, ${result.moved.length} moved/modified, ${result.unchanged} unchanged.`);
  lines.push('');
  lines.push(`Added (${result.added.length}):`);
  for (const e of result.added) lines.push(`- ${e.id} [${e.type}]`);
  lines.push(`Removed (${result.removed.length}):`);
  for (const e of result.removed) lines.push(`- ${e.id} [${e.type}]`);
  lines.push(`Moved / modified (${result.moved.length}):`);
  for (const m of result.moved) {
    lines.push(
      `- ${m.entity.id} [${m.entity.type}] ${m.kind}, dx ${m.dx.toFixed(3)}, dy ${m.dy.toFixed(3)}, distance ${m.distance.toFixed(3)}`,
    );
  }
  lines.push('');
  lines.push('Surface volume change (Before → After, approximate):');
  for (const s of result.surfaces) {
    if (s.status === 'unchanged') lines.push(`- ${s.name}: unchanged`);
    else if (s.status === 'added') lines.push(`- ${s.name}: added in After (${s.afterPoints ?? 0} points)`);
    else if (s.status === 'removed') lines.push(`- ${s.name}: removed (${s.beforePoints ?? 0} points in Before)`);
    else if (s.error) lines.push(`- ${s.name}: changed, volume not computed (${s.error})`);
    else {
      lines.push(
        `- ${s.name}: changed, area ${(s.area ?? 0).toFixed(3)} ${AREA_UNIT[result.units]}, cut ${(s.cutVolume ?? 0).toFixed(3)}, fill ${(s.fillVolume ?? 0).toFixed(3)}, net ${(s.netVolume ?? 0).toFixed(3)} ${VOLUME_UNIT[result.units]}`,
      );
    }
    for (const n of s.notes) lines.push(`  note: ${n}`);
  }
  lines.push(
    `Totals: area ${result.totals.area.toFixed(3)} ${AREA_UNIT[result.units]}, cut ${result.totals.cutVolume.toFixed(3)}, fill ${result.totals.fillVolume.toFixed(3)}, net (cut - fill) ${result.totals.netVolume.toFixed(3)} ${VOLUME_UNIT[result.units]}`,
  );
  if (result.warnings.length) {
    lines.push('');
    lines.push('Warnings:');
    for (const w of result.warnings) lines.push(`- ${w}`);
  }
  lines.push('');
  lines.push('Assumptions:');
  for (const a of result.assumptions) lines.push(`- ${a}`);
  return lines;
}
