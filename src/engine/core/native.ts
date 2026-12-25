/**
 * Native SiteTrackerPro drawing format (.stpdraw.json).
 * Serializes the complete shared entity model with validation on load.
 *
 * Schema history:
 *   v1 — CAD foundation (entities, layers, settings, CRS label, audit).
 *   v2 — Phase 5A document foundation: drawing origin metadata, GIS layers, coordinate
 *        precision and point-label settings. v1 files are migrated on load.
 *   v3 — Georeferencing workspace: control points and the applied georeferencing record
 *        (transform, inverse, residuals, RMS, audit metadata). v1/v2 files are migrated on load.
 *   v4 — Phase 6 Survey & Terrain: engineering surfaces (points, CRS, boundaries, breaklines,
 *        TIN, contours, metadata, provenance, validation). v1–v3 files are migrated on load.
 */
import { DrawingDocument, type AuditEntry } from './document';
import { nowIso } from './ids';
import {
  DEFAULT_SETTINGS,
  LINETYPES,
  OBJECT_SNAP_MODES,
  type DrawingSettings,
  type Entity,
  type Layer,
  type LineType,
  type ObjectSnapMode,
} from './types';
import { isLengthUnit, type LengthUnit } from './units';
import { validateGeometry } from './geometry';
import { normalizeCrsCode, tryDescribeCrs } from './crs';
import { sanitizeGisLayer, type GisLayer } from './gis';
import { sanitizeSurface, type TerrainSurface } from './terrain';
import {
  sanitizeGeorefRecord,
  type ControlPoint,
  type GeorefRecord,
} from './georef';

export const NATIVE_FORMAT = 'SiteTrackerPro.Drawing';
export const NATIVE_VERSION = 4;

export interface NativeDrawing {
  format: typeof NATIVE_FORMAT;
  version: number;
  id: string;
  name: string;
  projectId: string | null;
  units: LengthUnit;
  crs: string | null;
  /** Drawing origin metadata in drawing coordinates. Coordinates are not shifted by it. */
  origin: { x: number; y: number };
  savedAt: string;
  createdAt: string;
  modifiedAt: string;
  layers: Layer[];
  layerOrder: string[];
  currentLayerId: string;
  settings: DrawingSettings;
  entities: Entity[];
  gisLayers: GisLayer[];
  gisLayerOrder: string[];
  controlPoints: ControlPoint[];
  georef: GeorefRecord | null;
  surfaces: TerrainSurface[];
  surfaceOrder: string[];
  audit: AuditEntry[];
}

/** Migration steps: each entry upgrades the raw object from the keyed version to key + 1. */
const MIGRATIONS: Record<number, (raw: Record<string, unknown>) => Record<string, unknown>> = {
  1: (raw) => ({
    ...raw,
    version: 2,
    origin: raw.origin ?? { x: 0, y: 0 },
    gisLayers: raw.gisLayers ?? [],
    gisLayerOrder: raw.gisLayerOrder ?? [],
  }),
  2: (raw) => ({
    ...raw,
    version: 3,
    controlPoints: raw.controlPoints ?? [],
    georef: raw.georef ?? null,
  }),
  3: (raw) => ({
    ...raw,
    version: 4,
    surfaces: raw.surfaces ?? [],
    surfaceOrder: raw.surfaceOrder ?? [],
  }),
};

export function migrateNative(raw: Record<string, unknown>, fromVersion: number): { raw: Record<string, unknown>; migrated: boolean } {
  let cur = { ...raw };
  let v = fromVersion;
  let migrated = false;
  let guard = 0;
  while (v < NATIVE_VERSION && guard++ < 64) {
    const step = MIGRATIONS[v];
    if (!step) break;
    cur = step(cur);
    migrated = true;
    const next = typeof cur.version === 'number' ? cur.version : v + 1;
    if (next <= v) break;
    v = next;
  }
  return { raw: cur, migrated };
}

export function serializeDocument(doc: DrawingDocument): NativeDrawing {
  const s = doc.state;
  const layers = doc.orderedLayers().map((l) => ({ ...l }));
  return {
    format: NATIVE_FORMAT,
    version: NATIVE_VERSION,
    id: s.id,
    name: s.name,
    projectId: s.projectId,
    units: s.units,
    crs: s.crs,
    origin: { ...s.origin },
    savedAt: nowIso(),
    createdAt: s.createdAt,
    modifiedAt: s.modifiedAt,
    layers,
    layerOrder: s.layerOrder.filter((id) => s.layers.has(id)),
    currentLayerId: s.currentLayerId,
    settings: { ...s.settings, snapModes: { ...s.settings.snapModes } },
    entities: Array.from(s.entities.values()).map((e) => ({
      ...e,
      geometry: JSON.parse(JSON.stringify(e.geometry)),
      properties: { ...e.properties },
      relationships: e.relationships.map((r) => ({ ...r })),
      source: e.source ? { ...e.source } : null,
    })),
    gisLayers: doc.orderedGisLayers().map((l) => JSON.parse(JSON.stringify(l)) as GisLayer),
    gisLayerOrder: [...s.gisLayerOrder],
    controlPoints: s.controlPoints.map((p) => ({ ...p })),
    georef: s.georef ? (JSON.parse(JSON.stringify(s.georef)) as GeorefRecord) : null,
    surfaces: doc.orderedSurfaces().map((surface) => JSON.parse(JSON.stringify(surface)) as TerrainSurface),
    surfaceOrder: [...s.surfaceOrder],
    audit: s.audit.slice(-200).map((a) => ({ ...a })),
  };
}

function sanitizeSettings(raw: unknown, warnings: string[]): Partial<DrawingSettings> {
  if (!raw || typeof raw !== 'object') return {};
  const r = raw as Record<string, unknown>;
  const out: Partial<DrawingSettings> = {};
  const num = (key: string, min: number, max: number) => {
    const v = r[key];
    if (typeof v === 'number' && Number.isFinite(v)) out[key as keyof DrawingSettings] = Math.max(min, Math.min(max, v)) as never;
  };
  num('gridSpacing', 1e-6, 1e9);
  num('snapSpacing', 1e-6, 1e9);
  num('polarIncrementDeg', 1, 180);
  num('coordinatePrecision', 0, 8);
  for (const key of [
    'gridVisible',
    'snapEnabled',
    'orthoEnabled',
    'polarEnabled',
    'osnapEnabled',
    'showPointLabels',
  ] as const) {
    if (typeof r[key] === 'boolean') (out as Record<string, unknown>)[key] = r[key];
  }
  if (r.snapModes && typeof r.snapModes === 'object') {
    const modes = { ...DEFAULT_SETTINGS.snapModes };
    for (const m of OBJECT_SNAP_MODES) {
      const v = (r.snapModes as Record<string, unknown>)[m];
      if (typeof v === 'boolean') modes[m as ObjectSnapMode] = v;
    }
    out.snapModes = modes;
  } else {
    warnings.push('Snap settings were missing; defaults were used.');
  }
  return out;
}

/** Rebuild a document from a parsed native drawing object. Throws on fatal format errors. */
export function documentFromNative(raw: unknown): { doc: DrawingDocument; warnings: string[] } {
  const warnings: string[] = [];
  if (!raw || typeof raw !== 'object') {
    throw new Error('File is not a SiteTrackerPro drawing (invalid JSON structure).');
  }
  const incoming = raw as Partial<NativeDrawing>;
  if (incoming.format !== NATIVE_FORMAT) {
    throw new Error('File is not a SiteTrackerPro drawing (unknown format identifier).');
  }
  if (typeof incoming.version !== 'number' || incoming.version < 1) {
    throw new Error('Drawing version is missing or invalid.');
  }
  if (incoming.version > NATIVE_VERSION) {
    throw new Error(
      `Drawing version ${incoming.version} is newer than this engine supports (v${NATIVE_VERSION}).`,
    );
  }
  let data: Partial<NativeDrawing> = incoming;
  if (incoming.version < NATIVE_VERSION) {
    const mig = migrateNative(incoming as unknown as Record<string, unknown>, incoming.version);
    data = mig.raw as Partial<NativeDrawing>;
    if (mig.migrated) {
      warnings.push(`Drawing schema migrated from v${incoming.version} to v${NATIVE_VERSION}.`);
    } else {
      throw new Error(`No migration path from drawing version ${incoming.version}.`);
    }
  }
  if (!Array.isArray(data.entities) || !Array.isArray(data.layers)) {
    throw new Error('Drawing file is missing its layers or entities.');
  }

  const layers: Layer[] = [];
  const layerIds = new Set<string>();
  for (const l of data.layers) {
    if (!l || typeof l !== 'object' || typeof (l as Layer).name !== 'string' || typeof (l as Layer).id !== 'string') {
      warnings.push('Skipped an invalid layer entry.');
      continue;
    }
    if (layerIds.has(l.id)) {
      warnings.push(`Skipped duplicate layer id "${l.id}".`);
      continue;
    }
    const lt: LineType = LINETYPES.includes(l.lineType) ? l.lineType : 'continuous';
    layers.push({
      id: l.id,
      name: l.name,
      color: typeof l.color === 'string' ? l.color : '#e8f6f5',
      lineType: lt,
      lineWeight: Number.isFinite(l.lineWeight) ? Math.max(0, Math.min(10, l.lineWeight)) : 0.25,
      visible: l.visible !== false,
      locked: l.locked === true,
      transparency: Number.isFinite(l.transparency) ? Math.max(0, Math.min(1, l.transparency)) : 0,
      createdAt: typeof l.createdAt === 'string' ? l.createdAt : nowIso(),
      modifiedAt: typeof l.modifiedAt === 'string' ? l.modifiedAt : nowIso(),
    });
    layerIds.add(l.id);
  }

  const docUnits: LengthUnit = isLengthUnit(data.units) ? data.units : 'm';
  if (!isLengthUnit(data.units)) warnings.push('Drawing units were missing; used "m".');

  const entities: Entity[] = [];
  const seenIds = new Set<string>();
  for (const rawE of data.entities) {
    if (!rawE || typeof rawE !== 'object') {
      warnings.push('Skipped an invalid entity entry.');
      continue;
    }
    const e = rawE as Partial<Entity>;
    if (typeof e.id !== 'string' || !e.id) {
      warnings.push('Skipped an entity without an id.');
      continue;
    }
    if (seenIds.has(e.id)) {
      warnings.push(`Skipped duplicate entity id "${e.id}".`);
      continue;
    }
    const issues = validateGeometry(e.geometry as never);
    if (issues.length) {
      warnings.push(`Skipped entity "${e.id}": ${issues.join(' ')}`);
      continue;
    }
    const geom = e.geometry!;
    let layerId = typeof e.layerId === 'string' && layerIds.has(e.layerId) ? e.layerId : '';
    if (!layerId) {
      warnings.push(`Entity "${e.id}" referenced a missing layer; moved to layer "0".`);
      layerId = layers.find((l) => l.name === '0')?.id ?? layers[0]?.id ?? '';
    }
    seenIds.add(e.id);
    entities.push({
      id: e.id,
      projectId: typeof e.projectId === 'string' ? e.projectId : (data.projectId ?? null),
      type: geom.kind,
      geometry: geom,
      layerId,
      crs: typeof e.crs === 'string' ? e.crs : (typeof data.crs === 'string' ? data.crs : null),
      units: isLengthUnit(e.units) ? e.units : docUnits,
      color: typeof e.color === 'string' ? e.color : null,
      properties: e.properties && typeof e.properties === 'object' ? { ...e.properties } : {},
      relationships: Array.isArray(e.relationships) ? e.relationships : [],
      source: e.source && typeof e.source === 'object' ? { ...e.source } : null,
      createdAt: typeof e.createdAt === 'string' ? e.createdAt : nowIso(),
      modifiedAt: typeof e.modifiedAt === 'string' ? e.modifiedAt : nowIso(),
      revision: typeof e.revision === 'number' && Number.isFinite(e.revision) ? e.revision : 1,
    });
  }

  const audit: AuditEntry[] = Array.isArray(data.audit)
    ? data.audit
        .filter((a) => a && typeof a === 'object' && typeof (a as AuditEntry).action === 'string')
        .map((a) => ({ at: String(a.at ?? ''), action: String(a.action), note: a.note ? String(a.note) : undefined }))
        .slice(-500)
    : [];

  let docCrs: string | null = null;
  if (typeof data.crs === 'string' && /^EPSG:\d+$/.test(data.crs)) {
    const canonical = normalizeCrsCode(data.crs);
    if (tryDescribeCrs(canonical)) {
      docCrs = canonical;
    } else {
      docCrs = canonical;
      warnings.push(
        `Drawing CRS ${canonical} is not supported by the CRS engine. It is kept as a label only; reprojection is not available for it.`,
      );
    }
  }

  const originRaw = data.origin as { x?: unknown; y?: unknown } | undefined;
  const origin =
    originRaw && typeof originRaw === 'object' && typeof originRaw.x === 'number' && Number.isFinite(originRaw.x) && typeof originRaw.y === 'number' && Number.isFinite(originRaw.y)
      ? { x: originRaw.x, y: originRaw.y }
      : { x: 0, y: 0 };

  const gisLayers: GisLayer[] = [];
  const gisIds = new Set<string>();
  if (Array.isArray(data.gisLayers)) {
    for (const rawL of data.gisLayers) {
      const l = sanitizeGisLayer(rawL, warnings);
      if (!l) continue;
      if (gisIds.has(l.id)) {
        warnings.push(`Skipped duplicate GIS layer id "${l.id}".`);
        continue;
      }
      gisIds.add(l.id);
      gisLayers.push(l);
    }
  } else if (data.gisLayers !== undefined) {
    warnings.push('GIS layers field was invalid and was ignored.');
  }
  const gisLayerOrder = Array.isArray(data.gisLayerOrder)
    ? data.gisLayerOrder.filter((id): id is string => typeof id === 'string' && gisIds.has(id))
    : gisLayers.map((l) => l.id);

  const controlPoints: ControlPoint[] = [];
  const cpIds = new Set<string>();
  if (Array.isArray(data.controlPoints)) {
    for (const rawP of data.controlPoints) {
      if (!rawP || typeof rawP !== 'object') {
        warnings.push('Skipped an invalid control point entry.');
        continue;
      }
      const p = rawP as Partial<ControlPoint>;
      if (typeof p.id !== 'string' || !p.id || cpIds.has(p.id)) {
        warnings.push('Skipped a control point with a missing or duplicate id.');
        continue;
      }
      if (![p.sourceX, p.sourceY, p.targetX, p.targetY].every((v) => typeof v === 'number' && Number.isFinite(v))) {
        warnings.push(`Skipped control point "${p.id}": coordinates must be finite numbers.`);
        continue;
      }
      cpIds.add(p.id);
      controlPoints.push({
        id: p.id,
        label: typeof p.label === 'string' ? p.label : '',
        sourceX: p.sourceX as number,
        sourceY: p.sourceY as number,
        targetX: p.targetX as number,
        targetY: p.targetY as number,
      });
    }
  } else if (data.controlPoints !== undefined) {
    warnings.push('Control point field was invalid and was ignored.');
  }
  const georef = data.georef === null || data.georef === undefined ? null : sanitizeGeorefRecord(data.georef, warnings);
  if (georef) {
    // Keep the record consistent with the drawing CRS: a georeferenced drawing must carry its target CRS.
    if (docCrs !== georef.targetCrs) {
      warnings.push(
        `Georeferencing record target CRS ${georef.targetCrs} does not match the drawing CRS ${docCrs ?? 'none'}; the record was kept for audit only and cannot be reverted with the inverse.`,
      );
      georef.inverse = null;
    }
  }

  const surfaces: TerrainSurface[] = [];
  const surfaceIds = new Set<string>();
  if (Array.isArray(data.surfaces)) {
    for (const rawS of data.surfaces) {
      const s = sanitizeSurface(rawS, warnings);
      if (!s) continue;
      if (surfaceIds.has(s.id)) {
        warnings.push(`Skipped duplicate surface id "${s.id}".`);
        continue;
      }
      surfaceIds.add(s.id);
      surfaces.push(s);
    }
  } else if (data.surfaces !== undefined) {
    warnings.push('Surfaces field was invalid and was ignored.');
  }
  const surfaceOrder = Array.isArray(data.surfaceOrder)
    ? data.surfaceOrder.filter((id): id is string => typeof id === 'string' && surfaceIds.has(id))
    : surfaces.map((s) => s.id);
  for (const s of surfaces) if (!surfaceOrder.includes(s.id)) surfaceOrder.push(s.id);

  const doc = new DrawingDocument({
    id: typeof data.id === 'string' ? data.id : undefined,
    name: typeof data.name === 'string' && data.name.trim() ? data.name.trim() : 'Untitled drawing',
    projectId: typeof data.projectId === 'string' ? data.projectId : null,
    units: docUnits,
    crs: docCrs,
    layers,
    entities,
    currentLayerId: typeof data.currentLayerId === 'string' ? data.currentLayerId : undefined,
    origin,
    gisLayers,
    gisLayerOrder,
    controlPoints,
    georef,
    surfaces,
    surfaceOrder,
    createdAt: typeof data.createdAt === 'string' ? data.createdAt : undefined,
    modifiedAt: typeof data.modifiedAt === 'string' ? data.modifiedAt : undefined,
    settings: sanitizeSettings(data.settings, warnings),
    audit,
  });

  return { doc, warnings };
}

export function parseNativeJson(text: string): { doc: DrawingDocument; warnings: string[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('File is not valid JSON. It may be corrupted.');
  }
  return documentFromNative(raw);
}
