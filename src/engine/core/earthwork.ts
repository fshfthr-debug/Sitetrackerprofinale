/**
 * Earthwork volume comparison (Phase 6, Step 8).
 *
 * Convention: cut = existing ground ABOVE proposed design (positive cut depth);
 * fill = proposed design ABOVE existing ground (positive fill depth).
 * Net volume = cut - fill (positive means net cut / export).
 *
 * Methods (both APPROXIMATE; suitable for comparison and preliminary estimates):
 *  - Grid method: a regular grid over the comparison bounds. Each cell uses the four corner
 *    depths (existing - proposed) with the average-end-area (prism) rule, split into cut and
 *    fill parts. Linear surfaces are integrated exactly by this rule. With a clipping boundary,
 *    a cell is counted when its centre lies inside the boundary (cell-level clipping; cells
 *    crossing the boundary are included or excluded as a whole).
 *  - TIN method: integration over the triangles of the existing surface. Each triangle is
 *    sampled at its 3 vertices, 3 edge midpoints and centroid (7 points). Cut and fill are
 *    integrated separately from the positive and negative parts of the sample depths.
 *    Linear surfaces are integrated exactly by this rule. Triangles are included when their
 *    centroid lies inside the clipping boundary.
 *
 * Neither method replaces a prismoidal volume computed from a design model and checked by a
 * licensed engineer. Units: lengths in drawing units, volumes in cubic drawing units (e.g. m³).
 */
import { pointInPolygon } from './terrain';
import type { TerrainSurface } from './terrain';
import { TinIndex, tinBounds } from './tin';
import type { Vec2 } from './vec';
import { isLengthUnit, AREA_UNIT, VOLUME_UNIT, type LengthUnit } from './units';

export type EarthworkMethod = 'grid' | 'tin' | 'both';

export interface EarthworkOptions {
  method?: EarthworkMethod;
  /** Grid cell size in drawing units. Default: max(width, height) / 100 (about 10,000 cells). */
  gridSize?: number;
  /** Drawing length unit used for the volumes. Default 'm'. Volumes are in cubic drawing units. */
  units?: LengthUnit;
  /** Optional clipping polygon (drawing coordinates). */
  boundary?: Vec2[] | null;
}

export interface VolumeResult {
  method: 'grid' | 'tin';
  area: number;
  cutVolume: number;
  fillVolume: number;
  netVolume: number;
  cells?: number;
  cellsWithData?: number;
  triangles?: number;
  trianglesWithData?: number;
}

export interface EarthworkResult {
  ok: boolean;
  error?: string;
  method: EarthworkMethod;
  /** Drawing length unit the volumes are expressed in. */
  units: LengthUnit;
  /** Primary result (grid when method = 'grid' or 'both'; tin when method = 'tin'). */
  primary?: VolumeResult;
  grid?: VolumeResult;
  tin?: VolumeResult;
  boundaryClipped: boolean;
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  assumptions: string[];
  warnings: string[];
}

const EPS = 1e-12;

function emptyBounds() {
  return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
}

function computeBounds(existing: TerrainSurface, proposed: TerrainSurface, boundary?: Vec2[] | null) {
  if (boundary && boundary.length >= 3) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of boundary) {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
    return { minX, minY, maxX, maxY };
  }
  const a = tinBounds(existing);
  const b = tinBounds(proposed);
  if (!a || !b) return null;
  const minX = Math.max(a.minX, b.minX);
  const minY = Math.max(a.minY, b.minY);
  const maxX = Math.min(a.maxX, b.maxX);
  const maxY = Math.min(a.maxY, b.maxY);
  if (maxX - minX <= EPS || maxY - minY <= EPS) return { minX, minY, maxX, maxY };
  return { minX, minY, maxX, maxY };
}

function gridVolume(
  existingIdx: TinIndex,
  proposedIdx: TinIndex,
  bounds: { minX: number; minY: number; maxX: number; maxY: number },
  gridSize: number,
  boundary?: Vec2[] | null,
): VolumeResult {
  const width = bounds.maxX - bounds.minX;
  const height = bounds.maxY - bounds.minY;
  if (width <= EPS || height <= EPS) return { method: 'grid', area: 0, cutVolume: 0, fillVolume: 0, netVolume: 0, cells: 0, cellsWithData: 0 };
  const nx = Math.max(1, Math.round(width / gridSize));
  const ny = Math.max(1, Math.round(height / gridSize));
  const cellW = width / nx;
  const cellH = height / ny;
  const cellArea = cellW * cellH;
  let cut = 0;
  let fill = 0;
  let area = 0;
  let cellsWithData = 0;
  const depthAt = (x: number, y: number): number | null => {
    const ze = existingIdx.elevationAt(x, y);
    if (ze === null) return null;
    const zp = proposedIdx.elevationAt(x, y);
    if (zp === null) return null;
    return ze - zp;
  };
  for (let ix = 0; ix < nx; ix++) {
    const x0 = bounds.minX + ix * cellW;
    const x1 = x0 + cellW;
    for (let iy = 0; iy < ny; iy++) {
      const y0 = bounds.minY + iy * cellH;
      const y1 = y0 + cellH;
      if (boundary && boundary.length >= 3) {
        const inside = pointInPolygon({ x: (x0 + x1) / 2, y: (y0 + y1) / 2 }, boundary);
        if (!inside) continue;
      }
      const d00 = depthAt(x0, y0);
      const d10 = depthAt(x1, y0);
      const d11 = depthAt(x1, y1);
      const d01 = depthAt(x0, y1);
      if (d00 === null || d10 === null || d11 === null || d01 === null) continue;
      cellsWithData++;
      area += cellArea;
      const ds = [d00, d10, d11, d01];
      let c = 0;
      let f = 0;
      for (const d of ds) {
        if (d > 0) c += d;
        else f += -d;
      }
      cut += (cellArea * c) / 4;
      fill += (cellArea * f) / 4;
    }
  }
  return { method: 'grid', area, cutVolume: cut, fillVolume: fill, netVolume: cut - fill, cells: nx * ny, cellsWithData };
}

function tinVolume(
  existing: TerrainSurface,
  proposedIdx: TinIndex,
  boundary?: Vec2[] | null,
): VolumeResult {
  const P = existing.points;
  let cut = 0;
  let fill = 0;
  let area = 0;
  let withData = 0;
  const depthAt = (x: number, y: number, ze: number): number | null => {
    const zp = proposedIdx.elevationAt(x, y);
    if (zp === null) return null;
    return ze - zp;
  };
  for (const t of existing.triangles) {
    const a = P[t.a];
    const b = P[t.b];
    const c = P[t.c];
    const cx = (a.x + b.x + c.x) / 3;
    const cy = (a.y + b.y + c.y) / 3;
    if (boundary && boundary.length >= 3 && !pointInPolygon({ x: cx, y: cy }, boundary)) continue;
    const triArea = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / 2;
    if (triArea <= EPS) continue;
    const samples: (number | null)[] = [];
    samples.push(depthAt(a.x, a.y, a.z));
    samples.push(depthAt(b.x, b.y, b.z));
    samples.push(depthAt(c.x, c.y, c.z));
    samples.push(depthAt((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2));
    samples.push(depthAt((b.x + c.x) / 2, (b.y + c.y) / 2, (b.z + c.z) / 2));
    samples.push(depthAt((c.x + a.x) / 2, (c.y + a.y) / 2, (c.z + a.z) / 2));
    samples.push(depthAt(cx, cy, (a.z + b.z + c.z) / 3));
    if (samples.some((d) => d === null)) continue;
    withData++;
    area += triArea;
    let cSum = 0;
    let fSum = 0;
    for (const d of samples as number[]) {
      if (d > 0) cSum += d;
      else fSum += -d;
    }
    cut += (triArea * cSum) / samples.length;
    fill += (triArea * fSum) / samples.length;
  }
  return { method: 'tin', area, cutVolume: cut, fillVolume: fill, netVolume: cut - fill, triangles: existing.triangles.length, trianglesWithData: withData };
}

/** Compare an existing surface with a proposed surface and compute cut/fill volumes. */
export function computeEarthwork(existing: TerrainSurface, proposed: TerrainSurface, options: EarthworkOptions = {}): EarthworkResult {
  const method: EarthworkMethod = options.method ?? 'both';
  const units: LengthUnit = options.units ?? 'm';
  const warnings: string[] = [];
  const assumptions: string[] = [
    'Cut is existing ground above proposed design; fill is proposed design above existing ground; net volume = cut - fill.',
    'Grid method uses the average-end-area (four-corner prism) rule per cell; cells crossing a clipping boundary are included/excluded by cell centre (approximate clipping).',
    'TIN method integrates over the existing surface triangles using 7 sample points per triangle (3 vertices, 3 edge midpoints, centroid); triangles are included by centroid when a boundary is used.',
    'Volumes are in cubic drawing units; elevations use the drawing vertical unit. Check horizontal and vertical units before use.',
    'Both methods are approximate volume estimations. They are not a substitute for an engineering-grade design model and independent checking.',
  ];
  const base = (error: string): EarthworkResult => ({ ok: false, error, method, units, boundaryClipped: !!(options.boundary && options.boundary.length >= 3), bounds: emptyBounds(), assumptions, warnings });
  if (!existing || !existing.triangles.length) return base('The existing surface has no TIN triangles.');
  if (!proposed || !proposed.triangles.length) return base('The proposed surface has no TIN triangles.');
  if (existing.points.some((p) => !Number.isFinite(p.z)) || proposed.points.some((p) => !Number.isFinite(p.z))) {
    return base('A surface has non-finite elevations.');
  }
  if (options.boundary && options.boundary.length > 0 && options.boundary.length < 3) {
    return base('A clipping boundary needs at least three vertices.');
  }
  if (!isLengthUnit(units)) return base('Unknown drawing unit.');
  if (method === 'grid' || method === 'both') {
    if (options.gridSize !== undefined && (!Number.isFinite(options.gridSize) || options.gridSize <= 0)) {
      return base('Grid size must be a positive number.');
    }
  }
  const boundary = options.boundary && options.boundary.length >= 3 ? options.boundary : null;
  const bounds = computeBounds(existing, proposed, boundary);
  if (!bounds) return base('Could not compute comparison bounds.');

  const existingIdx = new TinIndex(existing.points, existing.triangles);
  const proposedIdx = new TinIndex(proposed.points, proposed.triangles);
  const span = Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY);
  const gridSize = options.gridSize ?? Math.max(span / 100, 1e-6);
  if (options.gridSize !== undefined && span / gridSize > 5000) {
    warnings.push('Grid size is very small relative to the bounds; the grid method may be slow.');
  }

  const res: EarthworkResult = {
    ok: true,
    method,
    units,
    boundaryClipped: !!boundary,
    bounds,
    assumptions,
    warnings,
  };
  if (method === 'grid' || method === 'both') {
    res.grid = gridVolume(existingIdx, proposedIdx, bounds, gridSize, boundary);
  }
  if (method === 'tin' || method === 'both') {
    res.tin = tinVolume(existing, proposedIdx, boundary);
  }
  res.primary = method === 'tin' ? res.tin : res.grid;
  if (res.tin && res.primary && res.primary.area <= 0) warnings.push('The comparison area is zero: the surfaces do not overlap inside the bounds/boundary.');
  return res;
}

/** Format a short text report for an earthwork result. */
export function earthworkReport(result: EarthworkResult, existingName: string, proposedName: string): string[] {
  const lines: string[] = [];
  lines.push('Earthwork volume report (approximate)');
  lines.push(`Existing surface: ${existingName}`);
  lines.push(`Proposed surface: ${proposedName}`);
  if (!result.ok) {
    lines.push(`Error: ${result.error ?? 'unknown'}`);
    return lines;
  }
  const volUnit = VOLUME_UNIT[result.units] ?? 'm³';
  const areaUnit = AREA_UNIT[result.units] ?? 'm²';
  const fmt = (r: VolumeResult, label: string) => {
    lines.push(`${label}: area ${r.area.toFixed(3)} ${areaUnit}, cut ${r.cutVolume.toFixed(3)}, fill ${r.fillVolume.toFixed(3)}, net (cut - fill) ${r.netVolume.toFixed(3)} ${volUnit}`);
  };
  if (result.grid) fmt(result.grid, `Grid method (${result.grid.cellsWithData ?? 0} cells with data of ${result.grid.cells ?? 0})`);
  if (result.tin) fmt(result.tin, `TIN method (${result.tin.trianglesWithData ?? 0} triangles with data of ${result.tin.triangles ?? 0})`);
  lines.push(`Bounds: (${result.bounds.minX.toFixed(3)}, ${result.bounds.minY.toFixed(3)}) to (${result.bounds.maxX.toFixed(3)}, ${result.bounds.maxY.toFixed(3)})`);
  lines.push(`Boundary clipping: ${result.boundaryClipped ? 'yes (cell/triangle centroid rule)' : 'no'}`);
  lines.push('Assumptions:');
  for (const a of result.assumptions) lines.push(`- ${a}`);
  for (const w of result.warnings) lines.push(`Warning: ${w}`);
  return lines;
}
