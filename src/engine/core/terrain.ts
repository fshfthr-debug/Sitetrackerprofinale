/**
 * Terrain data model (Phase 6, Step 2): engineering surface with source points, CRS, boundaries,
 * breaklines, TIN, elevation metadata, version, provenance and validation results.
 *
 * A surface is an engineering object of the drawing document. It never changes the drawing
 * coordinates or entities. Surfaces are stored in the native file (v4) and in the undo history.
 */
import { newId, nowIso } from './ids';
import type { LengthUnit } from './units';
import type { Vec2 } from './vec';

export interface SurfacePoint {
  id: string;
  /** Optional source entity id (survey point entity or other source object). */
  sourceId?: string;
  label?: string;
  x: number;
  y: number;
  z: number;
}

export type ConstraintKind = 'breakline' | 'boundary' | 'hole';

/** A constraint polyline. Vertices must coincide with surface points (matched within tolerance). */
export interface SurfaceConstraint {
  id: string;
  kind: ConstraintKind;
  name?: string;
  vertices: Vec2[];
  /** True for closed polygons (boundary / hole). Breaklines may be open or closed. */
  closed: boolean;
}

export interface TinTriangle {
  /** Indices into TerrainSurface.points. Counter-clockwise order. */
  a: number;
  b: number;
  c: number;
}

export interface ContourLine {
  level: number;
  major: boolean;
  /** Open or closed polyline. Closed lines repeat no vertex; `closed` is set. */
  points: Vec2[];
  closed: boolean;
  /** Suggested label anchor (midpoint of the longest segment). */
  labelAt: Vec2;
  labelAngleDeg: number;
}

export interface ContourSet {
  interval: number;
  indexInterval: number;
  generatedAt: string;
  /** Levels in the set. */
  levels: number[];
  lines: ContourLine[];
  smoothed: boolean;
  smoothIterations: number;
  warnings: string[];
}

export interface SurfaceValidation {
  ok: boolean;
  errors: string[];
  warnings: string[];
  duplicatePoints: number;
  degenerateTriangles: number;
  constraintErrors: string[];
  triangleCount: number;
  pointCount: number;
  checkedAt: string;
}

export interface SurfaceMetadata {
  /** Vertical unit for elevations. Default same as drawing units (usually "m"). */
  verticalUnit: string;
  /** Optional vertical datum name, for example "MSL". */
  verticalDatum?: string;
  /** Minimum and maximum sampled elevation (null when no points). */
  elevationRange: [number, number] | null;
  /** Where the surface comes from, for example "Survey points", "GeoTIFF DEM". */
  source: string;
  description?: string;
  /** Set when the surface was built from a DEM raster. */
  dem?: {
    width: number;
    height: number;
    nodata: number | null;
    resolutionX: number;
    resolutionY: number;
    crs: string | null;
    sourceName: string;
  };
}

export interface SurfaceProvenance {
  createdAt: string;
  modifiedAt: string;
  createdBy?: string;
  source: string;
  notes?: string;
}

export interface TerrainSurface {
  id: string;
  name: string;
  /** Schema version of the surface record. */
  version: number;
  /** CRS of the surface coordinates, or null when the drawing has no CRS. */
  crs: string | null;
  /** Drawing length unit at creation. */
  units: LengthUnit;
  points: SurfacePoint[];
  breaklines: SurfaceConstraint[];
  boundary: SurfaceConstraint | null;
  holes: SurfaceConstraint[];
  triangles: TinTriangle[];
  contours: ContourSet | null;
  metadata: SurfaceMetadata;
  provenance: SurfaceProvenance;
  validation: SurfaceValidation;
  /** Visibility in the 2D/3D views (view only; does not change the surface data). */
  display?: {
    showTin?: boolean;
    showPoints?: boolean;
    showBreaklines?: boolean;
    showContours?: boolean;
    showBoundary?: boolean;
  };
}

export interface SurfaceInit {
  id?: string;
  name: string;
  crs?: string | null;
  units?: LengthUnit;
  points?: SurfacePoint[];
  breaklines?: SurfaceConstraint[];
  boundary?: SurfaceConstraint | null;
  holes?: SurfaceConstraint[];
  triangles?: TinTriangle[];
  contours?: ContourSet | null;
  metadata?: Partial<SurfaceMetadata>;
  provenance?: Partial<SurfaceProvenance>;
  validation?: SurfaceValidation;
  display?: TerrainSurface['display'];
}

const SURFACE_SCHEMA_VERSION = 1;

export function emptyValidation(): SurfaceValidation {
  return {
    ok: false,
    errors: [],
    warnings: [],
    duplicatePoints: 0,
    degenerateTriangles: 0,
    constraintErrors: [],
    triangleCount: 0,
    pointCount: 0,
    checkedAt: nowIso(),
  };
}

export function createSurface(init: SurfaceInit): TerrainSurface {
  const now = nowIso();
  const points = (init.points ?? []).map((p) => ({ ...p }));
  const zs = points.map((p) => p.z).filter(Number.isFinite);
  const surface: TerrainSurface = {
    id: init.id ?? newId('srf'),
    name: init.name.trim() || 'Surface',
    version: SURFACE_SCHEMA_VERSION,
    crs: init.crs ?? null,
    units: init.units ?? 'm',
    points,
    breaklines: (init.breaklines ?? []).map((b) => ({ ...b, vertices: b.vertices.map((v) => ({ ...v })) })),
    boundary: init.boundary ? { ...init.boundary, vertices: init.boundary.vertices.map((v) => ({ ...v })) } : null,
    holes: (init.holes ?? []).map((b) => ({ ...b, vertices: b.vertices.map((v) => ({ ...v })) })),
    triangles: (init.triangles ?? []).map((t) => ({ ...t })),
    contours: init.contours ?? null,
    metadata: {
      verticalUnit: init.metadata?.verticalUnit ?? init.units ?? 'm',
      verticalDatum: init.metadata?.verticalDatum,
      elevationRange: init.metadata?.elevationRange ?? (zs.length ? [Math.min(...zs), Math.max(...zs)] : null),
      source: init.metadata?.source ?? 'Manual',
      description: init.metadata?.description,
      dem: init.metadata?.dem,
    },
    provenance: {
      createdAt: init.provenance?.createdAt ?? now,
      modifiedAt: init.provenance?.modifiedAt ?? now,
      createdBy: init.provenance?.createdBy,
      source: init.provenance?.source ?? init.metadata?.source ?? 'Manual',
      notes: init.provenance?.notes,
    },
    validation: init.validation ?? emptyValidation(),
    display: { showTin: true, showPoints: true, showBreaklines: true, showContours: true, showBoundary: true, ...(init.display ?? {}) },
  };
  return surface;
}

/** Deep copy of a surface (used for undo-safe updates). */
export function cloneSurface(s: TerrainSurface): TerrainSurface {
  return JSON.parse(JSON.stringify(s)) as TerrainSurface;
}

/** Recompute the elevation range metadata from points. */
export function surfaceElevationRange(s: TerrainSurface): [number, number] | null {
  let min = Infinity;
  let max = -Infinity;
  for (const p of s.points) {
    if (!Number.isFinite(p.z)) continue;
    if (p.z < min) min = p.z;
    if (p.z > max) max = p.z;
  }
  return Number.isFinite(min) && Number.isFinite(max) ? [min, max] : null;
}

/** Plain polygon helpers used by boundaries, holes and clipping. */
export function pointInPolygon(p: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  const n = poly.length;
  if (n < 3) return false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const a = poly[i];
    const b = poly[j];
    const intersects = a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x;
    if (intersects) inside = !inside;
  }
  return inside;
}

/** Compute the closed convex hull (counter-clockwise) with Andrew's monotone chain. */
export function convexHull(points: Vec2[]): Vec2[] {
  const pts = points
    .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
    .map((p) => ({ x: p.x, y: p.y }))
    .sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
  if (pts.length < 3) return pts;
  const cross = (o: Vec2, a: Vec2, b: Vec2) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Vec2[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Vec2[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

/** Build a constraint polyline from a list of point indices (geometry from the surface points). */
export function constraintFromIndices(
  surface: Pick<TerrainSurface, 'points'>,
  indices: number[],
  kind: ConstraintKind,
  name?: string,
  closed = kind !== 'breakline',
): SurfaceConstraint {
  return {
    id: newId('con'),
    kind,
    name,
    closed,
    vertices: indices.map((i) => ({ x: surface.points[i].x, y: surface.points[i].y })),
  };
}

// ---- Persistence sanitizing -------------------------------------------------

/** Validate a surface object loaded from a file. Invalid parts are reported in `warnings`. */
export function sanitizeSurface(raw: unknown, warnings: string[]): TerrainSurface | null {
  if (!raw || typeof raw !== 'object') {
    warnings.push('Skipped an invalid surface entry.');
    return null;
  }
  const r = raw as Partial<TerrainSurface>;
  if (typeof r.id !== 'string' || !r.id || typeof r.name !== 'string') {
    warnings.push('Skipped a surface without an id or name.');
    return null;
  }
  const points: SurfacePoint[] = [];
  if (Array.isArray(r.points)) {
    const ids = new Set<string>();
    for (const rp of r.points) {
      if (!rp || typeof rp !== 'object') continue;
      const p = rp as Partial<SurfacePoint>;
      if (typeof p.id !== 'string' || !p.id || ids.has(p.id)) {
        warnings.push(`Surface "${r.name}": skipped a point with a missing or duplicate id.`);
        continue;
      }
      if (![p.x, p.y, p.z].every((v) => typeof v === 'number' && Number.isFinite(v))) {
        warnings.push(`Surface "${r.name}": skipped point "${p.id}" with non-finite coordinates.`);
        continue;
      }
      ids.add(p.id);
      points.push({ id: p.id, x: p.x as number, y: p.y as number, z: p.z as number, label: typeof p.label === 'string' ? p.label : undefined, sourceId: typeof p.sourceId === 'string' ? p.sourceId : undefined });
    }
  }
  const readConstraint = (rawC: unknown, kind: ConstraintKind): SurfaceConstraint | null => {
    if (!rawC || typeof rawC !== 'object') return null;
    const c = rawC as Partial<SurfaceConstraint>;
    const vertices: Vec2[] = Array.isArray(c.vertices)
      ? c.vertices
          .filter((v): v is Vec2 => !!v && typeof v === 'object' && Number.isFinite((v as Vec2).x) && Number.isFinite((v as Vec2).y))
          .map((v) => ({ x: v.x, y: v.y }))
      : [];
    if (vertices.length < 2) {
      warnings.push(`Surface "${r.name}": skipped a ${kind} with fewer than two valid vertices.`);
      return null;
    }
    return {
      id: typeof c.id === 'string' && c.id ? c.id : newId('con'),
      kind,
      name: typeof c.name === 'string' ? c.name : undefined,
      vertices,
      closed: c.closed !== undefined ? c.closed === true : kind !== 'breakline',
    };
  };
  const breaklines: SurfaceConstraint[] = [];
  if (Array.isArray(r.breaklines)) {
    for (const b of r.breaklines) {
      const c = readConstraint(b, 'breakline');
      if (c) breaklines.push(c);
    }
  }
  const boundary = r.boundary ? readConstraint(r.boundary, 'boundary') : null;
  const holes: SurfaceConstraint[] = [];
  if (Array.isArray(r.holes)) {
    for (const h of r.holes) {
      const c = readConstraint(h, 'hole');
      if (c) holes.push(c);
    }
  }
  const triangles: TinTriangle[] = [];
  if (Array.isArray(r.triangles)) {
    for (const rt of r.triangles) {
      if (!rt || typeof rt !== 'object') continue;
      const t = rt as Partial<TinTriangle>;
      if (
        Number.isInteger(t.a) && Number.isInteger(t.b) && Number.isInteger(t.c) &&
        t.a! >= 0 && t.b! >= 0 && t.c! >= 0 &&
        t.a! < points.length && t.b! < points.length && t.c! < points.length &&
        t.a !== t.b && t.b !== t.c && t.a !== t.c
      ) {
        triangles.push({ a: t.a as number, b: t.b as number, c: t.c as number });
      } else {
        warnings.push(`Surface "${r.name}": skipped a triangle with invalid point indices.`);
      }
    }
  }

  let contours: ContourSet | null = null;
  if (r.contours && typeof r.contours === 'object') {
    const c = r.contours as Partial<ContourSet>;
    if (typeof c.interval === 'number' && c.interval > 0 && Array.isArray(c.lines)) {
      const lines: ContourLine[] = [];
      for (const rl of c.lines) {
        const l = rl as Partial<ContourLine>;
        if (!l || typeof l.level !== 'number' || !Number.isFinite(l.level) || !Array.isArray(l.points)) continue;
        const pts = l.points
          .filter((p): p is Vec2 => !!p && typeof p === 'object' && Number.isFinite(p.x) && Number.isFinite(p.y))
          .map((p) => ({ x: p.x, y: p.y }));
        if (pts.length < 2) continue;
        lines.push({
          level: l.level,
          major: l.major === true,
          points: pts,
          closed: l.closed === true,
          labelAt: l.labelAt && Number.isFinite(l.labelAt.x) ? { x: l.labelAt.x, y: l.labelAt.y } : pts[Math.floor(pts.length / 2)],
          labelAngleDeg: Number.isFinite(l.labelAngleDeg) ? (l.labelAngleDeg as number) : 0,
        });
      }
      contours = {
        interval: c.interval,
        indexInterval: typeof c.indexInterval === 'number' && c.indexInterval >= 1 ? Math.round(c.indexInterval) : 5,
        generatedAt: typeof c.generatedAt === 'string' ? c.generatedAt : nowIso(),
        levels: Array.isArray(c.levels) ? c.levels.filter((v): v is number => typeof v === 'number' && Number.isFinite(v)) : [],
        lines,
        smoothed: c.smoothed === true,
        smoothIterations: typeof c.smoothIterations === 'number' && c.smoothIterations >= 0 ? Math.round(c.smoothIterations) : 0,
        warnings: Array.isArray(c.warnings) ? c.warnings.filter((w): w is string => typeof w === 'string') : [],
      };
    } else if (r.contours !== null) {
      warnings.push(`Surface "${r.name}": contours were invalid and were ignored.`);
    }
  }

  const meta = (r.metadata ?? {}) as Partial<SurfaceMetadata>;
  const surface = createSurface({
    id: r.id,
    name: r.name,
    crs: typeof r.crs === 'string' ? r.crs : null,
    units: r.units === 'mm' || r.units === 'cm' || r.units === 'km' || r.units === 'in' || r.units === 'ft' || r.units === 'm' ? r.units : 'm',
    points,
    breaklines,
    boundary,
    holes,
    triangles,
    contours,
    metadata: {
      verticalUnit: typeof meta.verticalUnit === 'string' ? meta.verticalUnit : (r.units ?? 'm') as string,
      verticalDatum: typeof meta.verticalDatum === 'string' ? meta.verticalDatum : undefined,
      elevationRange: Array.isArray(meta.elevationRange) && meta.elevationRange.length === 2 && meta.elevationRange.every((v) => typeof v === 'number' && Number.isFinite(v)) ? [meta.elevationRange[0], meta.elevationRange[1]] : surfaceElevationRange({ points } as TerrainSurface),
      source: typeof meta.source === 'string' ? meta.source : 'Loaded',
      description: typeof meta.description === 'string' ? meta.description : undefined,
      dem: meta.dem && typeof meta.dem === 'object' ? { ...meta.dem } as SurfaceMetadata['dem'] : undefined,
    },
    provenance: {
      createdAt: r.provenance && typeof r.provenance.createdAt === 'string' ? r.provenance.createdAt : undefined,
      modifiedAt: r.provenance && typeof r.provenance.modifiedAt === 'string' ? r.provenance.modifiedAt : undefined,
      createdBy: r.provenance && typeof r.provenance.createdBy === 'string' ? r.provenance.createdBy : undefined,
      source: r.provenance && typeof r.provenance.source === 'string' ? r.provenance.source : undefined,
      notes: r.provenance && typeof r.provenance.notes === 'string' ? r.provenance.notes : undefined,
    },
    validation: r.validation && typeof r.validation === 'object' ? { ...emptyValidation(), ...r.validation } : emptyValidation(),
    display: r.display && typeof r.display === 'object' ? { ...r.display } : undefined,
  });
  if (surface.validation.checkedAt === '' || !r.validation) surface.validation = emptyValidation();
  return surface;
}
