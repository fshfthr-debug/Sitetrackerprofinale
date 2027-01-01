/**
 * Surface construction services (Phase 6): build engineering surfaces from survey points or DEM
 * samples, rebuild the TIN and validation after edits.
 */
import type { SurveyPoint } from './survey';
import type { DemData } from './dem';
import { demHasDataAt, demToGridSamples } from './dem';
import { newId } from './ids';
import {
  cloneSurface,
  convexHull,
  createSurface,
  constraintFromIndices,
  surfaceElevationRange,
} from './terrain';
import type { SurfaceConstraint, SurfaceMetadata, SurfacePoint, TerrainSurface } from './terrain';
import { buildTin, validateTin } from './tin';
import type { LengthUnit } from './units';

export interface BuildSurfaceOptions {
  name: string;
  crs?: string | null;
  units?: LengthUnit;
  source?: string;
  description?: string;
  verticalDatum?: string;
  verticalUnit?: string;
  /** Optional auto boundary: convex hull of the points. Default false. */
  autoBoundary?: boolean;
  duplicateTolerance?: number;
}

/** Rebuild the TIN, elevation metadata, provenance timestamp and validation of a surface. */
export function rebuildSurface(input: TerrainSurface, options: { duplicateTolerance?: number } = {}): TerrainSurface {
  const surface = cloneSurface(input);
  const result = buildTin(surface.points, {
    duplicateTolerance: options.duplicateTolerance,
    breaklines: surface.breaklines.map((b) => ({ vertices: b.vertices, closed: b.closed && b.vertices.length >= 3 })),
    boundary: surface.boundary ? { vertices: surface.boundary.vertices, closed: true } : null,
    holes: surface.holes.map((h) => ({ vertices: h.vertices, closed: true })),
  });
  surface.triangles = result.triangles;
  surface.metadata.elevationRange = surfaceElevationRange(surface);
  surface.provenance.modifiedAt = new Date().toISOString();
  surface.contours = null;
  surface.validation = validateTin(surface);
  // Merge build errors into validation (build failures must not be silent).
  if (result.errors.length) {
    surface.validation.errors = [...surface.validation.errors, ...result.errors];
    surface.validation.ok = false;
  }
  if (result.constraintErrors.length) {
    surface.validation.constraintErrors = [...surface.validation.constraintErrors, ...result.constraintErrors];
    surface.validation.ok = false;
  }
  if (result.warnings.length) {
    surface.validation.warnings = [...surface.validation.warnings, ...result.warnings];
  }
  surface.validation.duplicatePoints = Math.max(surface.validation.duplicatePoints, result.duplicatePoints);
  surface.validation.degenerateTriangles = Math.max(surface.validation.degenerateTriangles, result.degenerateTriangles);
  return surface;
}

/** Build a new surface from points, optional constraints and an optional convex-hull boundary. */
export function createSurfaceFromPoints(
  points: SurfacePoint[],
  options: BuildSurfaceOptions & {
    breaklines?: SurfaceConstraint[];
    holes?: SurfaceConstraint[];
    boundary?: SurfaceConstraint | null;
  },
): TerrainSurface {
  let surface = createSurface({
    name: options.name,
    crs: options.crs ?? null,
    units: options.units ?? 'm',
    points,
    breaklines: options.breaklines ?? [],
    holes: options.holes ?? [],
    boundary: options.boundary ?? null,
    metadata: {
      source: options.source ?? 'Survey points',
      description: options.description,
      verticalDatum: options.verticalDatum,
      verticalUnit: options.verticalUnit ?? options.units ?? 'm',
    },
    provenance: { source: options.source ?? 'Survey points', notes: options.description },
  });
  if (options.autoBoundary && !surface.boundary && surface.points.length >= 3) {
    const hull = convexHull(surface.points);
    if (hull.length >= 3) {
      const indices: number[] = [];
      for (const h of hull) {
        let best = -1;
        let bestD = Infinity;
        surface.points.forEach((p, i) => {
          const d = Math.hypot(p.x - h.x, p.y - h.y);
          if (d < bestD) {
            bestD = d;
            best = i;
          }
        });
        if (best >= 0 && !indices.includes(best)) indices.push(best);
      }
      if (indices.length >= 3) {
        surface.boundary = constraintFromIndices({ points: surface.points }, indices, 'boundary', 'Auto boundary (convex hull)', true);
      }
    }
  }
  surface = rebuildSurface(surface, { duplicateTolerance: options.duplicateTolerance });
  return surface;
}

/** Build a surface from imported survey points (pointNo/label/elevation preserved). */
export function createSurfaceFromSurveyPoints(
  surveyPoints: SurveyPoint[],
  options: BuildSurfaceOptions & { autoBoundary?: boolean },
): TerrainSurface {
  const missing = surveyPoints.filter((p) => p.elevation === null || !Number.isFinite(p.elevation));
  if (missing.length) {
    throw new Error(`Survey point(s) without elevation: ${missing.map((p) => p.pointNo).join(', ')}. Enter elevations before creating a surface.`);
  }
  const points: SurfacePoint[] = surveyPoints.map((p) => ({
    id: newId('sp'),
    label: p.code ? `${p.pointNo} (${p.code})` : p.pointNo,
    x: p.easting,
    y: p.northing,
    z: p.elevation as number,
  }));
  return createSurfaceFromPoints(points, { ...options, source: options.source ?? 'Survey points' });
}

/**
 * Convert DEM raster samples into a TIN surface. Nodes are sampled from the raster grid
 * (stride limited by maxPoints); NoData pixels are skipped. Triangles whose centroid falls on
 * NoData are removed, so holes in the DEM stay holes in the TIN (no bridging interpolation).
 */
export function createSurfaceFromDem(dem: DemData, options: BuildSurfaceOptions & { maxPoints?: number } = { name: dem.name || 'DEM surface' }): TerrainSurface {
  const grid = demToGridSamples(dem, { maxPoints: options.maxPoints ?? 10000 });
  const points: SurfacePoint[] = grid.points.map((p) => ({
    id: newId('dp'),
    x: p.x,
    y: p.y,
    z: p.z,
    label: `R${p.row}C${p.col}`,
  }));
  const metadata: Partial<SurfaceMetadata> = {
    source: 'GeoTIFF DEM',
    description: options.description ?? `Generated from DEM "${dem.name}" (stride ${grid.step}, ${grid.points.length} valid samples).`,
    verticalDatum: options.verticalDatum,
    verticalUnit: options.verticalUnit ?? options.units ?? 'm',
    dem: {
      width: dem.width,
      height: dem.height,
      nodata: dem.nodata,
      resolutionX: dem.resolutionX,
      resolutionY: dem.resolutionY,
      crs: dem.crs,
      sourceName: dem.name,
    },
  };
  let surface = createSurface({
    name: options.name,
    crs: options.crs ?? dem.crs ?? null,
    units: options.units ?? 'm',
    points,
    metadata,
    provenance: { source: 'GeoTIFF DEM', notes: metadata.description },
  });
  if (points.length < 3) {
    if (grid.skippedNodata > 0) surface.validation.warnings.push(`${grid.skippedNodata} grid node(s) fell on NoData pixels and were skipped.`);
    surface.validation.errors.push('The DEM did not provide at least three valid samples.');
    surface.validation.ok = false;
    surface.validation.pointCount = points.length;
    surface.validation.checkedAt = new Date().toISOString();
    return surface;
  }
  // Outer boundary: convex hull of the valid samples (grid rectangle with corners included).
  const hull = convexHull(points);
  if (hull.length >= 3) {
    const indices: number[] = [];
    for (const h of hull) {
      let best = -1;
      let bestD = Infinity;
      points.forEach((p, i) => {
        const d = Math.hypot(p.x - h.x, p.y - h.y);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      });
      if (best >= 0 && !indices.includes(best)) indices.push(best);
    }
    if (indices.length >= 3) {
      surface.boundary = constraintFromIndices({ points }, indices, 'boundary', 'DEM extent', true);
    }
  }
  surface = rebuildSurface(surface);
  // Remove triangles that bridge NoData holes (centroid on a NoData pixel or outside the raster).
  const before = surface.triangles.length;
  surface.triangles = surface.triangles.filter((t) => {
    const a = surface.points[t.a];
    const b = surface.points[t.b];
    const c = surface.points[t.c];
    const cx = (a.x + b.x + c.x) / 3;
    const cy = (a.y + b.y + c.y) / 3;
    return demHasDataAt(dem, cx, cy);
  });
  const removed = before - surface.triangles.length;
  surface.validation = validateTin(surface);
  if (grid.skippedNodata > 0) {
    surface.validation.warnings.push(`${grid.skippedNodata} grid node(s) fell on NoData pixels and were skipped.`);
  }
  if (removed > 0) {
    surface.validation.warnings.push(`${removed} triangle(s) over NoData areas were removed; NoData stays as holes in the surface.`);
  }
  surface.metadata.elevationRange = surfaceElevationRange(surface);
  return surface;
}

/** Short text summary of a surface for reports and the properties panel. */
export function surfaceSummary(s: TerrainSurface): string[] {
  const lines: string[] = [];
  lines.push(`Surface: ${s.name} (${s.id}), schema v${s.version}`);
  lines.push(`CRS: ${s.crs ?? 'not set'}, units: ${s.units}, vertical unit: ${s.metadata.verticalUnit}`);
  const range = s.metadata.elevationRange;
  lines.push(`Points: ${s.points.length}, triangles: ${s.triangles.length}, breaklines: ${s.breaklines.length}, holes: ${s.holes.length}, boundary: ${s.boundary ? 'yes' : 'no'}`);
  lines.push(`Elevation range: ${range ? `${range[0].toFixed(3)} to ${range[1].toFixed(3)} ${s.metadata.verticalUnit}` : 'n/a'}`);
  lines.push(`Source: ${s.metadata.source}; provenance: ${s.provenance.source}; modified: ${s.provenance.modifiedAt}`);
  lines.push(`Validation: ${s.validation.ok ? 'passed' : 'has errors'} (errors ${s.validation.errors.length}, warnings ${s.validation.warnings.length + s.validation.constraintErrors.length}, duplicate points ${s.validation.duplicatePoints}, degenerate triangles ${s.validation.degenerateTriangles})`);
  if (s.contours) lines.push(`Contours: interval ${s.contours.interval} ${s.metadata.verticalUnit}, index ${s.contours.indexInterval}, lines ${s.contours.lines.length}${s.contours.smoothed ? `, smoothed (${s.contours.smoothIterations})` : ''}`);
  return lines;
}
