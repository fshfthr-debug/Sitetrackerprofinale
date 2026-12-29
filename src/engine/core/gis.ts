/**
 * GIS layer model and GeoJSON import/export.
 *
 * CRS rules:
 *  - A GIS layer stores its own CRS. Import requires the caller to state it explicitly
 *    (GeoJSON RFC 7946 defines WGS 84 longitude/latitude, so the UI offers EPSG:4326 and
 *    logs that choice; the core never defaults).
 *  - Layer coordinates are never rewritten. Display and 3D views transform a copy into the
 *    drawing CRS. Source data stays unchanged.
 *  - GeoJSON export writes WGS 84 longitude/latitude (RFC 7946) by transforming from the
 *    layer CRS.
 */
import { CrsError, describeCrs, transformPoint } from './crs';
import type { Vec2 } from './vec';
import { nowIso, newId } from './ids';
import { SpatialGridIndex } from './spatial';

export type GisGeometryType = 'Point' | 'MultiPoint' | 'LineString' | 'MultiLineString' | 'Polygon' | 'MultiPolygon';

export interface GisGeometry {
  type: GisGeometryType;
  coordinates: unknown;
}

export interface GisFeature {
  id: string;
  geometry: GisGeometry;
  properties: Record<string, unknown>;
}

export interface GisLayer {
  id: string;
  name: string;
  kind: 'geojson';
  /** CRS of the stored coordinates, or null when unknown. Never guessed. */
  crs: string | null;
  features: GisFeature[];
  color: string;
  lineWidth: number;
  pointRadius: number;
  opacity: number;
  visible: boolean;
  metadata: Record<string, unknown>;
  createdAt: string;
  modifiedAt: string;
}

export interface GeoJsonParseResult {
  name: string;
  crs: string;
  features: GisFeature[];
  metadata: Record<string, unknown>;
  warnings: string[];
}

export interface GisDisplayResult {
  ok: boolean;
  reason?: string;
  /** Features transformed into the requested CRS (a new array; source features are not changed). */
  features: GisFeature[];
}

const SUPPORTED_TYPES: GisGeometryType[] = [
  'Point',
  'MultiPoint',
  'LineString',
  'MultiLineString',
  'Polygon',
  'MultiPolygon',
];

function isPosition(p: unknown): p is number[] {
  return (
    Array.isArray(p) &&
    p.length >= 2 &&
    p.every((v) => typeof v === 'number' && Number.isFinite(v))
  );
}

function isPositionList(v: unknown): v is number[][] {
  return Array.isArray(v) && v.every(isPosition);
}

/** Validate the structure of a GeoJSON geometry. Returns an issue message or null when valid. */
export function validateGisGeometry(g: unknown): string | null {
  if (!g || typeof g !== 'object') return 'Geometry is missing.';
  const { type, coordinates } = g as { type?: unknown; coordinates?: unknown };
  if (typeof type !== 'string' || !(SUPPORTED_TYPES as string[]).includes(type)) {
    return `Unsupported GeoJSON geometry type "${String(type)}".`;
  }
  switch (type as GisGeometryType) {
    case 'Point':
      return isPosition(coordinates) ? null : 'Point coordinates are invalid.';
    case 'MultiPoint':
    case 'LineString':
      return isPositionList(coordinates) && coordinates.length >= (type === 'LineString' ? 2 : 0)
        ? null
        : `${type} coordinates are invalid.`;
    case 'MultiLineString':
      return Array.isArray(coordinates) && coordinates.every((l) => isPositionList(l) && l.length >= 2)
        ? null
        : 'MultiLineString coordinates are invalid.';
    case 'Polygon':
      return Array.isArray(coordinates) &&
        coordinates.length > 0 &&
        coordinates.every((r) => isPositionList(r) && r.length >= 3)
        ? null
        : 'Polygon coordinates are invalid.';
    case 'MultiPolygon':
      return Array.isArray(coordinates) &&
        coordinates.every(
          (poly) =>
            Array.isArray(poly) &&
            poly.length > 0 &&
            poly.every((r) => isPositionList(r) && r.length >= 3),
        )
        ? null
        : 'MultiPolygon coordinates are invalid.';
  }
}

/**
 * Parse GeoJSON text into an in-memory layer description.
 * `crsInput` is required: the caller states which CRS the coordinates are in.
 */
export function parseGeoJson(text: string, crsInput: string, fallbackName = 'GeoJSON layer'): GeoJsonParseResult {
  if (!crsInput || !crsInput.trim()) {
    throw new Error('A CRS must be stated explicitly to import GeoJSON. No CRS is assumed by the core. Assign EPSG:4326 for RFC 7946 data.');
  }
  const crs = describeCrs(crsInput).code;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('The file is not valid JSON.');
  }
  if (!raw || typeof raw !== 'object') throw new Error('The file is not a GeoJSON object.');

  const warnings: string[] = [];
  const features: GisFeature[] = [];
  const fields = new Set<string>();
  const types = new Set<string>();
  let name = fallbackName;

  const pushGeometry = (geom: unknown, props: unknown, rawId: unknown) => {
    const issue = validateGisGeometry(geom);
    if (issue) {
      warnings.push(`Skipped a feature: ${issue}`);
      return;
    }
    const geometry = geom as GisGeometry;
    const properties =
      props && typeof props === 'object' && !Array.isArray(props) ? { ...(props as Record<string, unknown>) } : {};
    for (const k of Object.keys(properties)) fields.add(k);
    types.add(geometry.type);
    features.push({
      id: typeof rawId === 'string' || typeof rawId === 'number' ? String(rawId) : newId('feat'),
      geometry,
      properties,
    });
  };

  const obj = raw as Record<string, unknown>;
  if (obj.type === 'FeatureCollection') {
    if (typeof obj.name === 'string' && obj.name.trim()) name = obj.name.trim();
    if (!Array.isArray(obj.features)) throw new Error('GeoJSON FeatureCollection has no features array.');
    for (const f of obj.features) {
      if (!f || typeof f !== 'object') {
        warnings.push('Skipped an invalid feature entry.');
        continue;
      }
      const feat = f as Record<string, unknown>;
      if (!feat.geometry) {
        warnings.push('Skipped a feature with null geometry.');
        continue;
      }
      if ((feat.geometry as Record<string, unknown>).type === 'GeometryCollection') {
        warnings.push('Skipped a GeometryCollection feature (not supported).');
        continue;
      }
      pushGeometry(feat.geometry, feat.properties, feat.id);
    }
  } else if (obj.type === 'Feature') {
    if (!obj.geometry) throw new Error('GeoJSON Feature has null geometry.');
    pushGeometry(obj.geometry, obj.properties, obj.id);
  } else if (typeof obj.type === 'string') {
    pushGeometry(obj, {}, null);
  } else {
    throw new Error('The file is not GeoJSON (missing type).');
  }

  if (features.length === 0) throw new Error('The GeoJSON file has no supported features.');

  return {
    name,
    crs,
    features,
    metadata: { featureCount: features.length, geometryTypes: Array.from(types), propertyFields: Array.from(fields) },
    warnings,
  };
}

// ---- Coordinate access and transformation --------------------------------

function transformPosition(p: number[], from: string, to: string): number[] {
  const t = transformPoint({ x: p[0], y: p[1] }, from, to);
  return p.length > 2 ? [t.x, t.y, ...p.slice(2)] : [t.x, t.y];
}

/** Transform a GeoJSON geometry between two CRSs. Elevation values are preserved unchanged. */
export function transformGisGeometry(geom: GisGeometry, fromCode: string, toCode: string): GisGeometry {
  const from = describeCrs(fromCode);
  const to = describeCrs(toCode);
  if (from.code === to.code) return geom;
  const T = (p: number[]) => transformPosition(p, from.code, to.code);
  switch (geom.type) {
    case 'Point':
      return { type: 'Point', coordinates: T(geom.coordinates as number[]) };
    case 'MultiPoint':
    case 'LineString':
      return { type: geom.type, coordinates: (geom.coordinates as number[][]).map(T) };
    case 'MultiLineString':
    case 'Polygon':
      return { type: geom.type, coordinates: (geom.coordinates as number[][][]).map((part) => part.map(T)) };
    case 'MultiPolygon':
      return {
        type: 'MultiPolygon',
        coordinates: (geom.coordinates as number[][][][]).map((poly) => poly.map((ring) => ring.map(T))),
      };
  }
}

export function transformGisFeature(feature: GisFeature, fromCode: string, toCode: string): GisFeature {
  return {
    id: feature.id,
    geometry: transformGisGeometry(feature.geometry, fromCode, toCode),
    properties: { ...feature.properties },
  };
}

/**
 * Transform a layer's features into a target CRS for display.
 * Returns ok=false with a reason when either CRS is missing or unsupported, so the caller can
 * show a warning instead of guessing.
 */
export function gisLayerDisplay(layer: GisLayer, targetCrs: string | null): GisDisplayResult {
  if (!layer.crs) {
    return { ok: false, reason: 'the layer has no CRS', features: [] };
  }
  if (!targetCrs) {
    return { ok: false, reason: 'the drawing has no CRS', features: [] };
  }
  let from: string;
  let to: string;
  try {
    from = describeCrs(layer.crs).code;
    to = describeCrs(targetCrs).code;
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err), features: [] };
  }
  if (from === to) return { ok: true, features: layer.features };
  try {
    return {
      ok: true,
      features: layer.features.map((f) => transformGisFeature(f, from, to)),
    };
  } catch (err) {
    return {
      ok: false,
      reason: `transformation failed (${err instanceof Error ? err.message : String(err)})`,
      features: [],
    };
  }
}

/** Short CRS-compatibility message for an imported GIS layer. Null when compatible. */
export function gisCrsCompatibilityNote(layerCrs: string | null, docCrs: string | null): string | null {
  if (!docCrs) {
    return `Drawing has no CRS, so the layer (${layerCrs ?? 'CRS not set'}) cannot be overlaid yet. Assign a drawing CRS (File > Drawing CRS) to display it. The layer coordinates are kept as imported; no CRS was assigned to the drawing.`;
  }
  if (!layerCrs) {
    return 'Layer has no CRS, so it cannot be overlaid. Source coordinates are kept unchanged.';
  }
  try {
    const a = describeCrs(layerCrs);
    const b = describeCrs(docCrs);
    if (a.code !== b.code) {
      return `Layer CRS ${a.code} differs from drawing CRS ${b.code}. Features are transformed for display and 3D only; the stored layer coordinates are not changed.`;
    }
  } catch (err) {
    return `CRS compatibility check failed: ${err instanceof Error ? err.message : String(err)}`;
  }
  return null;
}

// ---- Export (RFC 7946 WGS 84 longitude/latitude) -------------------------

/** Export a layer as GeoJSON in EPSG:4326 (RFC 7946). Throws when the layer CRS is missing or unsupported. */
export function exportGeoJson(layer: GisLayer): string {
  if (!layer.crs) {
    throw new Error('The GIS layer has no CRS, so it cannot be written as GeoJSON (WGS 84). Source coordinates are not changed.');
  }
  const layerCrs = layer.crs;
  describeCrs(layerCrs);
  const out = {
    type: 'FeatureCollection',
    name: layer.name,
    features: layer.features.map((f) => ({
      type: 'Feature',
      id: f.id,
      properties: { ...f.properties },
      geometry:
        layerCrs === 'EPSG:4326' ? f.geometry : transformGisGeometry(f.geometry, layerCrs, 'EPSG:4326'),
    })),
  };
  return JSON.stringify(out, null, 2);
}

// ---- Bounding boxes, queries and spatial index ---------------------------

export interface GeoBBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function collectPositions(geom: GisGeometry, out: number[][]): void {
  const walk = (v: unknown) => {
    if (isPosition(v)) {
      out.push(v);
    } else if (Array.isArray(v)) {
      for (const item of v) walk(item);
    }
  };
  walk(geom.coordinates);
}

export function gisGeometryBBox(geom: GisGeometry): GeoBBox | null {
  const pts: number[][] = [];
  collectPositions(geom, pts);
  if (!pts.length) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p[0] < minX) minX = p[0];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[1] > maxY) maxY = p[1];
  }
  return { minX, minY, maxX, maxY };
}

export function gisLayerBBox(features: GisFeature[]): GeoBBox | null {
  let box: GeoBBox | null = null;
  for (const f of features) {
    const b = gisGeometryBBox(f.geometry);
    if (!b) continue;
    if (!box) box = { ...b };
    else {
      box.minX = Math.min(box.minX, b.minX);
      box.minY = Math.min(box.minY, b.minY);
      box.maxX = Math.max(box.maxX, b.maxX);
      box.maxY = Math.max(box.maxY, b.maxY);
    }
  }
  return box;
}

function pointInRing(pt: Vec2, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect = yi > pt.y !== yj > pt.y && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInPolygon(pt: Vec2, rings: number[][][]): boolean {
  if (!rings.length || !pointInRing(pt, rings[0])) return false;
  // Rings after the first are holes.
  for (let i = 1; i < rings.length; i++) {
    if (pointInRing(pt, rings[i])) return false;
  }
  return true;
}

function distToSegment(p: Vec2, a: number[], b: number[]): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p.x - a[0], p.y - a[1]);
  let t = ((p.x - a[0]) * dx + (p.y - a[1]) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a[0] + t * dx), p.y - (a[1] + t * dy));
}

function distToLine(p: Vec2, line: number[][]): number {
  let best = Infinity;
  for (let i = 0; i < line.length - 1; i++) {
    best = Math.min(best, distToSegment(p, line[i], line[i + 1]));
  }
  return best;
}

/** True when the point lies on or near the geometry (tolerance is in the geometry CRS units). */
export function gisGeometryContainsPoint(geom: GisGeometry, pt: Vec2, tolerance: number): boolean {
  switch (geom.type) {
    case 'Point': {
      const p = geom.coordinates as number[];
      return Math.hypot(pt.x - p[0], pt.y - p[1]) <= tolerance;
    }
    case 'MultiPoint':
      return (geom.coordinates as number[][]).some((p) => Math.hypot(pt.x - p[0], pt.y - p[1]) <= tolerance);
    case 'LineString':
      return distToLine(pt, geom.coordinates as number[][]) <= tolerance;
    case 'MultiLineString':
      return (geom.coordinates as number[][][]).some((line) => distToLine(pt, line) <= tolerance);
    case 'Polygon':
      return pointInPolygon(pt, geom.coordinates as number[][][]);
    case 'MultiPolygon':
      return (geom.coordinates as number[][][][]).some((poly) => pointInPolygon(pt, poly));
  }
}

export interface GisQueryHit {
  feature: GisFeature;
  /** True when the point is strictly inside a polygon; false when it is within the tolerance of a point/line/edge. */
  inside: boolean;
}

/**
 * Find features in a layer near a point given in the drawing CRS.
 * Uses a spatial grid index over feature bounding boxes to skip distant features.
 */
export function queryGisLayer(
  layer: GisLayer,
  docCrs: string | null,
  docPoint: Vec2,
  toleranceDocUnits?: number,
): { ok: boolean; reason?: string; hits: GisQueryHit[]; indexed: number } {
  const display = gisLayerDisplay(layer, docCrs);
  if (!display.ok) return { ok: false, reason: display.reason, hits: [], indexed: 0 };
  const targetCrs = describeCrs(docCrs!).code;
  const layerCrs = describeCrs(layer.crs!).code;
  const tol =
    toleranceDocUnits ?? (describeCrs(targetCrs).kind === 'geographic' ? 1e-6 : 0.05);

  // Spatial index in layer CRS units over the original features (no display copy needed).
  const boxAll = gisLayerBBox(layer.features);
  const span = boxAll
    ? Math.max(boxAll.maxX - boxAll.minX, boxAll.maxY - boxAll.minY, 1e-9)
    : 1;
  const index = new SpatialGridIndex(span / 16);
  for (const f of layer.features) {
    const b = gisGeometryBBox(f.geometry);
    if (b) index.insert({ id: f.id, ...b });
  }

  // Convert the query point and tolerance into layer CRS units.
  let ptLayer: Vec2;
  let tolLayer: number;
  try {
    if (targetCrs === layerCrs) {
      ptLayer = { x: docPoint.x, y: docPoint.y };
      tolLayer = tol;
    } else {
      ptLayer = transformPoint(docPoint, targetCrs, layerCrs);
      const a = transformPoint({ x: docPoint.x + tol, y: docPoint.y }, targetCrs, layerCrs);
      const b = transformPoint({ x: docPoint.x, y: docPoint.y + tol }, targetCrs, layerCrs);
      tolLayer = Math.max(Math.hypot(a.x - ptLayer.x, a.y - ptLayer.y), Math.hypot(b.x - ptLayer.x, b.y - ptLayer.y));
    }
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err), hits: [], indexed: index.size };
  }

  const candidateIds = new Set(
    index.query(ptLayer.x - tolLayer, ptLayer.y - tolLayer, ptLayer.x + tolLayer, ptLayer.y + tolLayer),
  );
  const hits: GisQueryHit[] = [];
  for (const f of layer.features) {
    if (!candidateIds.has(f.id)) continue;
    if (gisGeometryContainsPoint(f.geometry, ptLayer, tolLayer)) {
      const inside =
        f.geometry.type === 'Polygon' || f.geometry.type === 'MultiPolygon' ? true : false;
      hits.push({ feature: f, inside });
    }
  }
  return { ok: true, hits, indexed: index.size };
}

export interface GisLayerInit {
  name: string;
  /** CRS code, or null when the source format has no supported CRS (never guessed). */
  crs: string | null;
  features: GisFeature[];
  metadata?: Record<string, unknown>;
  color?: string;
}

export function createGisLayer(init: GisLayerInit): GisLayer {
  const now = nowIso();
  return {
    id: newId('gis'),
    name: init.name,
    kind: 'geojson',
    crs: init.crs ? describeCrs(init.crs).code : null,
    features: init.features,
    color: init.color ?? '#ffd166',
    lineWidth: 1.5,
    pointRadius: 4,
    opacity: 0.85,
    visible: true,
    metadata: init.metadata ? { ...init.metadata } : {},
    createdAt: now,
    modifiedAt: now,
  };
}

/** Validate and sanitize a GIS layer loaded from a file. Returns null when unusable. */
export function sanitizeGisLayer(raw: unknown, warnings: string[]): GisLayer | null {
  if (!raw || typeof raw !== 'object') {
    warnings.push('Skipped an invalid GIS layer entry.');
    return null;
  }
  const r = raw as Partial<GisLayer>;
  if (typeof r.id !== 'string' || typeof r.name !== 'string') {
    warnings.push('Skipped a GIS layer without id or name.');
    return null;
  }
  const feats: GisFeature[] = [];
  let dropped = 0;
  if (Array.isArray(r.features)) {
    for (const f of r.features) {
      if (!f || typeof f !== 'object') {
        dropped++;
        continue;
      }
      const feat = f as Partial<GisFeature>;
      if (validateGisGeometry(feat.geometry)) {
        dropped++;
        continue;
      }
      feats.push({
        id: typeof feat.id === 'string' && feat.id ? feat.id : newId('feat'),
        geometry: feat.geometry as GisGeometry,
        properties: feat.properties && typeof feat.properties === 'object' ? { ...feat.properties } : {},
      });
    }
  }
  if (dropped > 0) warnings.push(`GIS layer "${r.name}": skipped ${dropped} invalid feature(s).`);
  let crs: string | null = null;
  if (typeof r.crs === 'string' && r.crs) {
    try {
      crs = describeCrs(r.crs).code;
    } catch (err) {
      crs = r.crs;
      warnings.push(
        `GIS layer "${r.name}" CRS ${r.crs} is not supported by the CRS engine (${err instanceof CrsError ? err.message : String(err)}). The layer is kept but not displayed.`,
      );
    }
  }
  const now = nowIso();
  return {
    id: r.id,
    name: r.name,
    kind: 'geojson',
    crs,
    features: feats,
    color: typeof r.color === 'string' ? r.color : '#ffd166',
    lineWidth: typeof r.lineWidth === 'number' && r.lineWidth > 0 ? r.lineWidth : 1.5,
    pointRadius: typeof r.pointRadius === 'number' && r.pointRadius > 0 ? r.pointRadius : 4,
    opacity: typeof r.opacity === 'number' && r.opacity >= 0 && r.opacity <= 1 ? r.opacity : 0.85,
    visible: r.visible !== false,
    metadata: r.metadata && typeof r.metadata === 'object' ? { ...r.metadata } : {},
    createdAt: typeof r.createdAt === 'string' ? r.createdAt : now,
    modifiedAt: typeof r.modifiedAt === 'string' ? r.modifiedAt : now,
  };
}
