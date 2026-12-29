/**
 * Drawing document: entities, layers, settings, undo/redo history and audit trail.
 * State is immutable between commits: maps and records are replaced, never mutated.
 */
import { newId, nowIso } from './ids';
import { CAD_COLORS, DEFAULT_SETTINGS, LINETYPES } from './types';
import type {
  DrawingSettings,
  Entity,
  Geometry,
  Layer,
  LineType,
  Relationship,
  SourceInfo,
} from './types';
import { isLengthUnit, LENGTH_UNITS, TO_METERS, type LengthUnit } from './units';
import { EMPTY_BBOX, geometryBBox, validateGeometry } from './geometry';
import { CrsError, coordinateWarnings, crsUnitWarnings, describeCrs, isGeographicCrs, transformPoint, tryDescribeCrs, type CrsInfo } from './crs';
import { transformGeometryCrs } from './reproject';
import { createGisLayer, type GisLayer, type GisLayerInit } from './gis';
import {
  GEOREF_METHOD_LABELS,
  applyGeorefTransform,
  transformGeometryGeoref,
  type ControlPoint,
  type GeorefRecord,
} from './georef';
import { cloneSurface, type TerrainSurface } from './terrain';
import { cloneAlignment, validateAlignment, pointAtEntity, type Alignment, type AlignmentEntity } from './alignment';
import { cloneVerticalProfile, validateVerticalProfile, type VerticalProfile } from './vertical';
import { cloneRoadAssembly, validateRoadAssembly, type RoadAssembly } from './assembly';
import { reconcileBoq, type BoqItem } from './boq';
import { cloneCosting, createEmptyCosting, type CostingState } from './costing';
import { clonePlanning, createEmptyPlanning, type PlanningState } from './planning';
import { cloneProgress, createEmptyProgress, type ProgressState } from './progress';
import { cloneCorridor, validateCorridor, generateCorridor, refreshCorridorSourceStamps, type Corridor } from './corridor';
import { cloneCivilDesignCriteria, type CivilDesignCriteria } from './criteria';
import type { BBox } from './vec';
import {
  cleanMarkupComment,
  cleanMarkupTitle,
  isMarkupStatus,
  sanitizeMarkupPhoto,
  type MarkupPin,
  type MarkupPinInput,
  type MarkupPinPatch,
} from './markups';

export interface AuditEntry {
  at: string;
  action: string;
  note?: string;
}

export type AttributeRecordKind = 'takeoff' | 'socioeconomic' | 'incident';

export interface AttributeRecord {
  id: string;
  kind: AttributeRecordKind;
  createdAt: string;
  data: Record<string, string>;
  location?: { x: number; y: number } | null;
}

export interface DocState {
  viewState: { hiddenPavementLayers: string[] };
  boq: BoqItem[];
  /** Construction cost estimates, rate library and project cost settings (Phase 10). */
  costing: CostingState;
  /** Resource definitions, productivity, WBS, schedule settings, cash flow and actual records (Phase 11). */
  planning: PlanningState;
  /** Progress records, schedule/cost baselines and forecast settings (Phase 12). */
  progress: ProgressState;
  id: string;
  name: string;
  projectId: string | null;
  units: LengthUnit;
  /** EPSG identifier such as "EPSG:32637", or null when the drawing has no CRS. */
  crs: string | null;
  entities: Map<string, Entity>;
  layers: Map<string, Layer>;
  layerOrder: string[];
  currentLayerId: string;
  settings: DrawingSettings;
  audit: AuditEntry[];
  /** Drawing origin metadata in drawing coordinates (reference point for survey/grid work). */
  origin: { x: number; y: number };
  /** GIS layers. Their coordinates stay in each layer's own CRS; display transforms a copy. */
  gisLayers: Map<string, GisLayer>;
  gisLayerOrder: string[];
  /** True when the document has changes that were not saved to a project or file. */
  dirty: boolean;
  /** Control points entered in the georeferencing workspace (not yet applied or kept for re-fitting). */
  controlPoints: ControlPoint[];
  /** Applied georeferencing record (document-level transform audit + exact inverse). Null when not georeferenced. */
  georef: GeorefRecord | null;
  /** Engineering terrain surfaces (Phase 6). Engineering data objects; they never move drawing entities. */
  surfaces: Map<string, TerrainSurface>;
  surfaceOrder: string[];
  /** Horizontal alignments (Phase 7). */
  alignments: Map<string, Alignment>;
  alignmentOrder: string[];
  /** Vertical profiles (Phase 7). */
  profiles: Map<string, VerticalProfile>;
  profileOrder: string[];
  /** Civil design criteria (Phase 7.2). */
  criteria: Map<string, CivilDesignCriteria>;
  criteriaOrder: string[];
  /** Road assemblies (Phase 8). */
  assemblies: Map<string, RoadAssembly>;
  assemblyOrder: string[];
  /** Road corridors (Phase 8). */
  corridors: Map<string, Corridor>;
  corridorOrder: string[];
  /** Attribute data collection records (takeoff, socio-economic, incidents). */
  attributeRecords: AttributeRecord[];
  /** Numbered review pins with comments, status and optional photo. */
  markups: MarkupPin[];
  createdAt: string;
  modifiedAt: string;
}

export const MAX_HISTORY = 100;
export const LAYER_COLORS = CAD_COLORS.map((c) => c.hex);

export function createDefaultLayer(name = '0', color = '#e8f6f5'): Layer {
  const now = nowIso();
  return {
    id: 'layer-0',
    name,
    color,
    lineType: 'continuous',
    lineWeight: 0.25,
    visible: true,
    locked: false,
    transparency: 0,
    createdAt: now,
    modifiedAt: now,
  };
}

type PointMap = (p: { x: number; y: number }) => { x: number; y: number };

function scaleProfileUnits(p: VerticalProfile, factor: number, targetUnits: LengthUnit): VerticalProfile {
  const next = cloneVerticalProfile(p);
  next.units = targetUnits;
  next.points = next.points.map((pt) => ({ station: pt.station * factor, elevation: pt.elevation * factor }));
  next.grades = next.grades.map((g) => ({ ...g, startStation: g.startStation * factor, endStation: g.endStation * factor, startElevation: g.startElevation * factor }));
  next.curves = next.curves.map((c) => ({
    ...c,
    pvcStation: c.pvcStation * factor,
    pviStation: c.pviStation * factor,
    pvtStation: c.pvtStation * factor,
    pviElevation: c.pviElevation * factor,
    length: c.length * factor,
  }));
  next.validation = validateVerticalProfile(next);
  return next;
}

function scaleAssemblyUnits(a: RoadAssembly, factor: number, targetUnits: LengthUnit): RoadAssembly {
  const next = cloneRoadAssembly(a);
  next.units = targetUnits;
  next.lanes = next.lanes.map((l) => ({ ...l, width: l.width * factor }));
  next.shoulders = next.shoulders.map((s) => ({ ...s, width: s.width * factor }));
  next.pavementLayers = next.pavementLayers.map((l) => ({ ...l, thickness: l.thickness * factor }));
  next.subgrade = next.subgrade ? { ...next.subgrade, depth: next.subgrade.depth * factor } : null;
  next.ditches = next.ditches.map((d) => ({ ...d, width: d.width * factor, depth: d.depth * factor }));
  next.drainage = next.drainage.map((d) => ({ ...d, width: d.width * factor, depth: d.depth * factor }));
  next.median = next.median ? { ...next.median, width: next.median.width * factor } : null;
  next.widthTapers = (next.widthTapers ?? []).map((t) => ({ station: t.station * factor, leftHalfWidth: t.leftHalfWidth * factor, rightHalfWidth: t.rightHalfWidth * factor }));
  next.validation = validateRoadAssembly(next);
  return next;
}

function scaleCriteriaUnits(c: CivilDesignCriteria, factor: number): CivilDesignCriteria {
  const s = (v: number | null) => (v === null ? null : v * factor);
  return {
    ...c,
    minHorizontalRadius: s(c.minHorizontalRadius),
    minHorizontalRadiusWarning: s(c.minHorizontalRadiusWarning),
    minCurveLength: s(c.minCurveLength),
    minSpiralLength: s(c.minSpiralLength),
    minCrestK: s(c.minCrestK),
    minSagK: s(c.minSagK),
  };
}

function transformAlignmentEntitiesForMap(a: Alignment, mapPoint: PointMap, targetCrs: string | null, targetUnits: LengthUnit): { alignment: Alignment; approximated: number } {
  let approximated = 0;
  const entities: AlignmentEntity[] = a.entities.map((e) => {
    if (e.kind === 'tangent') {
      return { ...e, start: mapPoint(e.start), end: mapPoint(e.end) };
    }
    if (e.kind === 'circular') {
      const center = mapPoint(e.center);
      const start = mapPoint(e.start);
      const end = mapPoint(e.end);
      const radius = Math.hypot(center.x - start.x, center.y - start.y);
      if (!Number.isFinite(radius) || radius <= 0) throw new CrsError(`Circular curve "${e.id}" has an invalid radius after transformation.`);
      approximated++;
      return { ...e, center, start, end, radius };
    }
    // Spiral: sample the transformed curve to estimate the new length, heading and curvature.
    const start = mapPoint(pointAtEntity(e, 0));
    const end = mapPoint(pointAtEntity(e, e.length));
    const steps = Math.max(8, Math.min(128, Math.ceil(e.length)));
    let length = 0;
    let prev = start;
    for (let i = 1; i <= steps; i++) {
      const p = mapPoint(pointAtEntity(e, (e.length * i) / steps));
      length += Math.hypot(p.x - prev.x, p.y - prev.y);
      prev = p;
    }
    const eps = Math.min(e.length * 1e-3, 1e-6) || 1e-9;
    const p1 = mapPoint(pointAtEntity(e, eps));
    const startHeading = Math.atan2(p1.y - start.y, p1.x - start.x);
    const scale = e.length > 0 && length > 0 ? length / e.length : 1;
    approximated++;
    return { ...e, start, end, length, startHeading, startCurvature: e.startCurvature / scale, endCurvature: e.endCurvature / scale };
  });
  const alignment: Alignment = {
    ...cloneAlignment(a),
    crs: targetCrs,
    units: targetUnits,
    entities,
    provenance: { ...a.provenance, modifiedAt: nowIso() },
  };
  alignment.validation = validateAlignment(alignment);
  return { alignment, approximated };
}

function transformSurfaceForMap(s: TerrainSurface, mapPoint: PointMap, targetCrs: string | null, targetUnits: LengthUnit): TerrainSurface {
  const next = cloneSurface(s);
  next.crs = targetCrs;
  next.units = targetUnits;
  next.points = next.points.map((p) => {
    const q = mapPoint({ x: p.x, y: p.y });
    return { ...p, x: q.x, y: q.y };
  });
  next.breaklines = next.breaklines.map((b) => ({ ...b, vertices: b.vertices.map((v) => ({ ...v, ...mapPoint(v) })) }));
  if (next.boundary) next.boundary = { ...next.boundary, vertices: next.boundary.vertices.map((v) => ({ ...v, ...mapPoint(v) })) };
  next.holes = next.holes.map((h) => ({ ...h, vertices: h.vertices.map((v) => ({ ...v, ...mapPoint(v) })) }));
  next.provenance = { ...next.provenance, modifiedAt: nowIso() };
  return next;
}

export interface AddEntityOptions {
  id?: string;
  layerId?: string;
  color?: string | null;
  properties?: Record<string, unknown>;
  relationships?: Relationship[];
  source?: SourceInfo | null;
}

export interface EntityPatch {
  geometry?: Geometry;
  layerId?: string;
  color?: string | null;
  properties?: Record<string, unknown>;
}

export interface DocumentInit {
  id?: string;
  name: string;
  projectId?: string | null;
  units?: LengthUnit;
  crs?: string | null;
  layers?: Layer[];
  entities?: Entity[];
  currentLayerId?: string;
  settings?: Partial<DrawingSettings>;
  origin?: { x: number; y: number };
  gisLayers?: GisLayer[];
  gisLayerOrder?: string[];
  controlPoints?: ControlPoint[];
  georef?: GeorefRecord | null;
  surfaces?: TerrainSurface[];
  surfaceOrder?: string[];
  alignments?: Alignment[];
  alignmentOrder?: string[];
  profiles?: VerticalProfile[];
  profileOrder?: string[];
  criteria?: CivilDesignCriteria[];
  criteriaOrder?: string[];
  assemblies?: RoadAssembly[];
  assemblyOrder?: string[];
  corridors?: Corridor[];
  corridorOrder?: string[];
  attributeRecords?: AttributeRecord[];
  markups?: MarkupPin[];
  createdAt?: string;
  modifiedAt?: string;
  audit?: AuditEntry[];
  viewState?: { hiddenPavementLayers?: string[] };
  boq?: BoqItem[];
  costing?: CostingState;
  planning?: PlanningState;
  progress?: ProgressState;
}

interface HistoryEntry {
  snapshot: DocState;
  label: string;
}

export interface ReprojectOutcome {
  ok: boolean;
  error?: string;
  /** True when coordinates were transformed and the drawing CRS changed. */
  changed: boolean;
  transformed: number;
  /** Non-fatal warnings (the first one always states that source and destination CRS differ). */
  warnings: string[];
  notes: string[];
  from?: string;
  to?: string;
}

export class DrawingDocument {
  state: DocState;
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  private tx: { snapshot: DocState; dirty: boolean; label: string; depth: number } | null = null;
  private listeners = new Set<() => void>();

  constructor(init: DocumentInit) {
    const baseLayer = createDefaultLayer('0');
    let layers = init.layers && init.layers.length ? init.layers.slice() : [baseLayer];
    if (!layers.some((l) => l.name === '0')) layers = [baseLayer, ...layers];
    const layerMap = new Map(layers.map((l) => [l.id, l]));
    const currentLayerId =
      init.currentLayerId && layerMap.has(init.currentLayerId) ? init.currentLayerId : layers[0].id;
    const entities = new Map<string, Entity>();
    for (const e of init.entities ?? []) {
      const layerId = layerMap.has(e.layerId) ? e.layerId : layers[0].id;
      entities.set(e.id, layerId === e.layerId ? e : { ...e, layerId });
    }
    const now = nowIso();
    const settings: DrawingSettings = {
      ...DEFAULT_SETTINGS,
      ...(init.settings ?? {}),
      snapModes: { ...DEFAULT_SETTINGS.snapModes, ...(init.settings?.snapModes ?? {}) },
    };
    const gisLayers = new Map<string, GisLayer>();
    for (const l of init.gisLayers ?? []) gisLayers.set(l.id, l);
    const gisLayerOrder = (init.gisLayerOrder ?? Array.from(gisLayers.keys())).filter((id) => gisLayers.has(id));
    for (const id of gisLayers.keys()) if (!gisLayerOrder.includes(id)) gisLayerOrder.push(id);
    const origin = init.origin && Number.isFinite(init.origin.x) && Number.isFinite(init.origin.y)
      ? { x: init.origin.x, y: init.origin.y }
      : { x: 0, y: 0 };
    const surfaces = new Map<string, TerrainSurface>();
    for (const s of init.surfaces ?? []) {
      if (s && s.id && !surfaces.has(s.id)) surfaces.set(s.id, cloneSurface(s));
    }
    const surfaceOrder = (init.surfaceOrder ?? Array.from(surfaces.keys())).filter((id) => surfaces.has(id));
    for (const id of surfaces.keys()) if (!surfaceOrder.includes(id)) surfaceOrder.push(id);
    const alignments = new Map<string, Alignment>();
    for (const a of init.alignments ?? []) {
      if (a && a.id && !alignments.has(a.id)) alignments.set(a.id, cloneAlignment(a));
    }
    const alignmentOrder = (init.alignmentOrder ?? Array.from(alignments.keys())).filter((id) => alignments.has(id));
    for (const id of alignments.keys()) if (!alignmentOrder.includes(id)) alignmentOrder.push(id);
    const profiles = new Map<string, VerticalProfile>();
    for (const p of init.profiles ?? []) {
      if (p && p.id && !profiles.has(p.id)) profiles.set(p.id, cloneVerticalProfile(p));
    }
    const profileOrder = (init.profileOrder ?? Array.from(profiles.keys())).filter((id) => profiles.has(id));
    for (const id of profiles.keys()) if (!profileOrder.includes(id)) profileOrder.push(id);
    const criteria = new Map<string, CivilDesignCriteria>();
    for (const c of init.criteria ?? []) {
      if (c && c.id && !criteria.has(c.id)) criteria.set(c.id, cloneCivilDesignCriteria(c));
    }
    const criteriaOrder = (init.criteriaOrder ?? Array.from(criteria.keys())).filter((id) => criteria.has(id));
    for (const id of criteria.keys()) if (!criteriaOrder.includes(id)) criteriaOrder.push(id);
    const assemblies = new Map<string, RoadAssembly>();
    for (const a of init.assemblies ?? []) {
      if (a && a.id && !assemblies.has(a.id)) assemblies.set(a.id, cloneRoadAssembly(a));
    }
    const assemblyOrder = (init.assemblyOrder ?? Array.from(assemblies.keys())).filter((id) => assemblies.has(id));
    for (const id of assemblies.keys()) if (!assemblyOrder.includes(id)) assemblyOrder.push(id);
    const corridors = new Map<string, Corridor>();
    for (const c of init.corridors ?? []) {
      if (c && c.id && !corridors.has(c.id)) corridors.set(c.id, cloneCorridor(c));
    }
    const corridorOrder = (init.corridorOrder ?? Array.from(corridors.keys())).filter((id) => corridors.has(id));
    for (const id of corridors.keys()) if (!corridorOrder.includes(id)) corridorOrder.push(id);
    this.state = {
      id: init.id ?? newId('doc'),
      name: init.name,
      projectId: init.projectId ?? null,
      units: init.units ?? 'm',
      crs: init.crs ?? null,
      entities,
      layers: layerMap,
      layerOrder: layers.map((l) => l.id),
      currentLayerId,
      settings,
      origin,
      gisLayers,
      gisLayerOrder,
      dirty: false,
      controlPoints: (init.controlPoints ?? []).map((p) => ({ ...p })),
      georef: init.georef ? (JSON.parse(JSON.stringify(init.georef)) as GeorefRecord) : null,
      surfaces,
      surfaceOrder,
      alignments,
      alignmentOrder,
      profiles,
      profileOrder,
      criteria,
      criteriaOrder,
      assemblies,
      assemblyOrder,
      corridors,
      corridorOrder,
      attributeRecords: Array.isArray(init.attributeRecords)
        ? init.attributeRecords.map((r) => ({ ...r, data: { ...r.data } }))
        : [],
      markups: (init.markups ?? []).map(cloneMarkup),
      audit: init.audit ? init.audit.slice(-500) : [],
      viewState: {
        hiddenPavementLayers: Array.isArray(init.viewState?.hiddenPavementLayers)
          ? [...new Set(init.viewState.hiddenPavementLayers.filter((x): x is string => typeof x === 'string'))]
          : [],
      },
      boq: Array.isArray(init.boq) ? init.boq.map((item) => ({ ...item })) : [],
      costing: init.costing ? cloneCosting(init.costing) : createEmptyCosting(),
      planning: init.planning ? clonePlanning(init.planning) : createEmptyPlanning(),
      progress: init.progress ? cloneProgress(init.progress) : createEmptyProgress(),
      createdAt: init.createdAt ?? now,
      modifiedAt: init.modifiedAt ?? now,
    };
  }

  // ---- Change notification ------------------------------------------------

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  private emit(): void {
    for (const fn of Array.from(this.listeners)) fn();
  }

  private cloneState(s: DocState = this.state): DocState {
    return {
      ...s,
      entities: new Map(s.entities),
      layers: new Map(s.layers),
      layerOrder: [...s.layerOrder],
      settings: { ...s.settings, snapModes: { ...s.settings.snapModes } },
      origin: { ...s.origin },
      gisLayers: new Map(s.gisLayers),
      gisLayerOrder: [...s.gisLayerOrder],
      controlPoints: s.controlPoints.map((p) => ({ ...p })),
      georef: s.georef ? (JSON.parse(JSON.stringify(s.georef)) as GeorefRecord) : null,
      surfaces: new Map(Array.from(s.surfaces, ([id, surface]) => [id, cloneSurface(surface)])),
      surfaceOrder: [...s.surfaceOrder],
      assemblies: new Map(Array.from(s.assemblies, ([id, a]) => [id, cloneRoadAssembly(a)])),
      assemblyOrder: [...s.assemblyOrder],
      corridors: new Map(Array.from(s.corridors, ([id, c]) => [id, cloneCorridor(c)])),
      corridorOrder: [...s.corridorOrder],
      alignments: new Map(Array.from(s.alignments, ([id, a]) => [id, cloneAlignment(a)])),
      alignmentOrder: [...s.alignmentOrder],
      profiles: new Map(Array.from(s.profiles, ([id, p]) => [id, cloneVerticalProfile(p)])),
      profileOrder: [...s.profileOrder],
      criteria: new Map(Array.from(s.criteria, ([id, c]) => [id, cloneCivilDesignCriteria(c)])),
      criteriaOrder: [...s.criteriaOrder],
      audit: [...s.audit],
      viewState: { hiddenPavementLayers: [...s.viewState.hiddenPavementLayers] },
      boq: s.boq.map((item) => ({ ...item })),
      costing: cloneCosting(s.costing),
      planning: clonePlanning(s.planning),
      progress: cloneProgress(s.progress),
      attributeRecords: s.attributeRecords.map((r) => ({ ...r, data: { ...r.data } })),
      markups: s.markups.map(cloneMarkup),
    };
  }

  // ---- Transactions and history ------------------------------------------

  get inTransaction(): boolean {
    return this.tx !== null;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  get undoLabel(): string | null {
    return this.undoStack.length ? this.undoStack[this.undoStack.length - 1].label : null;
  }

  get redoLabel(): string | null {
    return this.redoStack.length ? this.redoStack[this.redoStack.length - 1].label : null;
  }

  beginTransaction(label: string): void {
    if (this.tx) {
      this.tx.depth++;
      return;
    }
    this.tx = { snapshot: this.cloneState(), dirty: false, label, depth: 1 };
  }

  /** Returns true when a change was recorded. */
  commitTransaction(): boolean {
    if (!this.tx) return false;
    this.tx.depth--;
    if (this.tx.depth > 0) return false;
    const { snapshot, dirty, label } = this.tx;
    this.tx = null;
    if (!dirty) return false;
    this.undoStack.push({ snapshot, label });
    if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
    this.redoStack = [];
    this.state.modifiedAt = nowIso();
    this.state.dirty = true;
    this.state.audit = [...this.state.audit.slice(-499), { at: nowIso(), action: label }];
    this.emit();
    return true;
  }

  /** Mark the current state as saved (called after a successful project or file save). */
  markSaved(): void {
    if (!this.state.dirty) return;
    this.state = { ...this.state, dirty: false };
    this.emit();
  }

  rollbackTransaction(): void {
    if (!this.tx) return;
    const { snapshot, dirty } = this.tx;
    this.tx = null;
    if (dirty) {
      this.state = this.cloneState(snapshot);
      this.emit();
    }
  }

  private touch(): void {
    if (this.tx) this.tx.dirty = true;
  }

  private run<T>(label: string, fn: () => T): T {
    if (this.tx) return fn();
    this.beginTransaction(label);
    try {
      const r = fn();
      this.commitTransaction();
      return r;
    } catch (err) {
      this.rollbackTransaction();
      throw err;
    }
  }

  undo(): boolean {
    if (this.tx) return false;
    const entry = this.undoStack.pop();
    if (!entry) return false;
    this.redoStack.push({ snapshot: this.cloneState(), label: entry.label });
    this.state = this.cloneState(entry.snapshot);
    this.state.dirty = true;
    this.emit();
    return true;
  }

  redo(): boolean {
    if (this.tx) return false;
    const entry = this.redoStack.pop();
    if (!entry) return false;
    this.undoStack.push({ snapshot: this.cloneState(), label: entry.label });
    this.state = this.cloneState(entry.snapshot);
    this.state.dirty = true;
    this.emit();
    return true;
  }

  // ---- Layers -------------------------------------------------------------

  getLayer(id: string): Layer | undefined {
    return this.state.layers.get(id);
  }

  getLayerByName(name: string): Layer | undefined {
    const lower = name.toLowerCase();
    for (const l of this.state.layers.values()) {
      if (l.name.toLowerCase() === lower) return l;
    }
    return undefined;
  }

  orderedLayers(): Layer[] {
    const out: Layer[] = [];
    for (const id of this.state.layerOrder) {
      const l = this.state.layers.get(id);
      if (l) out.push(l);
    }
    for (const l of this.state.layers.values()) {
      if (!this.state.layerOrder.includes(l.id)) out.push(l);
    }
    return out;
  }

  private nextLayerName(): string {
    let n = 1;
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const name = `Layer ${n}`;
      if (!this.getLayerByName(name)) return name;
      n++;
    }
  }

  addLayer(input: { name?: string; color?: string; lineType?: LineType; lineWeight?: number } = {}): Layer {
    return this.run('Add layer', () => {
      let name = (input.name ?? '').trim() || this.nextLayerName();
      if (name.length > 255) name = name.slice(0, 255);
      if (this.getLayerByName(name)) {
        let k = 2;
        const base = name;
        while (this.getLayerByName(`${base} (${k})`)) k++;
        name = `${base} (${k})`;
      }
      const now = nowIso();
      const color = input.color ?? LAYER_COLORS[(this.state.layers.size) % LAYER_COLORS.length];
      const layer: Layer = {
        id: newId('layer'),
        name,
        color,
        lineType: input.lineType && LINETYPES.includes(input.lineType) ? input.lineType : 'continuous',
        lineWeight: Number.isFinite(input.lineWeight) ? Math.max(0, Math.min(10, input.lineWeight!)) : 0.25,
        visible: true,
        locked: false,
        transparency: 0,
        createdAt: now,
        modifiedAt: now,
      };
      this.touch();
      this.state.layers = new Map(this.state.layers).set(layer.id, layer);
      this.state.layerOrder = [...this.state.layerOrder, layer.id];
      return layer;
    });
  }

  updateLayer(
    id: string,
    patch: Partial<Pick<Layer, 'name' | 'color' | 'lineType' | 'lineWeight' | 'visible' | 'locked' | 'transparency'>>,
  ): Layer {
    const prev = this.state.layers.get(id);
    if (!prev) throw new Error('Layer not found.');
    return this.run('Modify layer', () => {
      const next: Layer = { ...prev, modifiedAt: nowIso() };
      if (patch.name !== undefined) {
        const name = patch.name.trim();
        if (!name) throw new Error('Layer name cannot be empty.');
        const clash = this.getLayerByName(name);
        if (clash && clash.id !== id) throw new Error(`Layer "${name}" already exists.`);
        next.name = name.slice(0, 255);
      }
      if (patch.color !== undefined) next.color = patch.color;
      if (patch.lineType !== undefined && LINETYPES.includes(patch.lineType)) next.lineType = patch.lineType;
      if (patch.lineWeight !== undefined && Number.isFinite(patch.lineWeight)) {
        next.lineWeight = Math.max(0, Math.min(10, patch.lineWeight));
      }
      if (patch.visible !== undefined) next.visible = !!patch.visible;
      if (patch.locked !== undefined) next.locked = !!patch.locked;
      if (patch.transparency !== undefined && Number.isFinite(patch.transparency)) {
        next.transparency = Math.max(0, Math.min(1, patch.transparency));
      }
      this.touch();
      this.state.layers = new Map(this.state.layers).set(id, next);
      return next;
    });
  }

  removeLayer(id: string): { ok: boolean; reason?: string } {
    const layer = this.state.layers.get(id);
    if (!layer) return { ok: false, reason: 'Layer not found.' };
    if (this.state.layers.size <= 1) return { ok: false, reason: 'A drawing needs at least one layer.' };
    if (id === this.state.currentLayerId) return { ok: false, reason: 'Cannot remove the current layer.' };
    if (layer.name === '0') return { ok: false, reason: 'Layer "0" cannot be removed.' };
    const used = Array.from(this.state.entities.values()).some((e) => e.layerId === id);
    if (used) return { ok: false, reason: 'Layer contains entities. Move or erase them first.' };
    return this.run('Remove layer', () => {
      this.touch();
      const layers = new Map(this.state.layers);
      layers.delete(id);
      this.state.layers = layers;
      this.state.layerOrder = this.state.layerOrder.filter((x) => x !== id);
      return { ok: true };
    });
  }

  setCurrentLayer(id: string): void {
    if (!this.state.layers.has(id)) throw new Error('Layer not found.');
    if (this.state.currentLayerId === id) return;
    this.run('Set current layer', () => {
      this.touch();
      this.state.currentLayerId = id;
    });
  }

  // ---- Entities -----------------------------------------------------------

  addEntity(geometry: Geometry, opts: AddEntityOptions = {}): Entity {
    const issues = validateGeometry(geometry);
    if (issues.length) throw new Error(`Invalid geometry: ${issues.join(' ')}`);
    let layerId = opts.layerId && this.state.layers.has(opts.layerId) ? opts.layerId : this.state.currentLayerId;
    const layer = this.state.layers.get(layerId);
    if (!layer) throw new Error('Layer not found.');
    if (layer.locked) throw new Error(`Layer "${layer.name}" is locked.`);
    const now = nowIso();
    const entity: Entity = {
      id: opts.id ?? newId('ent'),
      projectId: this.state.projectId,
      type: geometry.kind,
      geometry,
      layerId,
      crs: this.state.crs,
      units: this.state.units,
      color: opts.color ?? null,
      properties: opts.properties ? { ...opts.properties } : {},
      relationships: opts.relationships ? [...opts.relationships] : [],
      source: opts.source ?? null,
      createdAt: now,
      modifiedAt: now,
      revision: 1,
    };
    return this.run('Add entity', () => {
      this.touch();
      const m = new Map(this.state.entities);
      m.set(entity.id, entity);
      this.state.entities = m;
      return entity;
    });
  }

  updateEntity(id: string, patch: EntityPatch): Entity {
    const prev = this.state.entities.get(id);
    if (!prev) throw new Error('Entity not found.');
    if (patch.geometry) {
      const issues = validateGeometry(patch.geometry);
      if (issues.length) throw new Error(`Invalid geometry: ${issues.join(' ')}`);
    }
    if (patch.layerId !== undefined) {
      const layer = this.state.layers.get(patch.layerId);
      if (!layer) throw new Error('Layer not found.');
      if (layer.locked) throw new Error(`Layer "${layer.name}" is locked.`);
    }
    const updated: Entity = {
      ...prev,
      geometry: patch.geometry ?? prev.geometry,
      type: patch.geometry ? patch.geometry.kind : prev.type,
      layerId: patch.layerId ?? prev.layerId,
      color: patch.color !== undefined ? patch.color : prev.color,
      properties: patch.properties ? { ...prev.properties, ...patch.properties } : prev.properties,
      modifiedAt: nowIso(),
      revision: prev.revision + 1,
    };
    return this.run('Modify entity', () => {
      this.touch();
      const m = new Map(this.state.entities);
      m.set(id, updated);
      this.state.entities = m;
      return updated;
    });
  }

  /** Remove entities. Entities on locked layers are kept. Returns the number removed. */
  removeEntities(ids: string[]): number {
    return this.run('Erase entities', () => {
      const m = new Map(this.state.entities);
      let n = 0;
      for (const id of ids) {
        const e = m.get(id);
        if (!e) continue;
        if (this.state.layers.get(e.layerId)?.locked) continue;
        m.delete(id);
        n++;
      }
      if (n > 0) {
        this.touch();
        this.state.entities = m;
      }
      return n;
    });
  }

  getEntity(id: string): Entity | undefined {
    return this.state.entities.get(id);
  }

  // ---- Document properties ------------------------------------------------

  rename(name: string): void {
    const clean = name.trim();
    if (!clean) throw new Error('Drawing name cannot be empty.');
    this.run('Rename drawing', () => {
      this.touch();
      this.state.name = clean.slice(0, 200);
    });
  }

  setProjectId(projectId: string | null): void {
    this.run('Change project', () => {
      this.touch();
      this.state.projectId = projectId;
      const m = new Map<string, Entity>();
      for (const [id, e] of this.state.entities) m.set(id, { ...e, projectId });
      this.state.entities = m;
    });
  }

  /** Change the drawing unit, rescaling all stored coordinates and quantities. */
  setUnits(units: LengthUnit): void {
    if (!isLengthUnit(units)) throw new Error('Unknown unit.');
    if (units === this.state.units) return;
    if (isGeographicCrs(this.state.crs)) {
      throw new Error('The drawing CRS is geographic (degrees). Drawing units label design lengths, not coordinates. Reproject to a projected CRS before changing units.');
    }
    const crsInfo = tryDescribeCrs(this.state.crs ?? undefined);
    if (crsInfo?.coordinateUnit === 'metre' && units !== 'm') {
      throw new Error(`The drawing CRS ${crsInfo.code} uses metre coordinates. Changing drawing units to "${units}" would rescale the coordinates so they no longer match the CRS. Keep metres, or clear the CRS before changing units.`);
    }
    const factor = TO_METERS[this.state.units] / TO_METERS[units];
    const scalePt = (p: { x: number; y: number }) => ({ x: p.x * factor, y: p.y * factor });
    const scaleGeom = (g: Geometry): Geometry => {
      switch (g.kind) {
        case 'point': return { ...g, x: g.x * factor, y: g.y * factor, ...(g.z !== undefined ? { z: g.z * factor } : {}) };
        case 'line': return { kind: 'line', a: scalePt(g.a), b: scalePt(g.b) };
        case 'polyline': return { kind: 'polyline', vertices: g.vertices.map(scalePt), closed: g.closed };
        case 'circle': return { kind: 'circle', c: scalePt(g.c), r: g.r * factor };
        case 'arc': return { kind: 'arc', c: scalePt(g.c), r: g.r * factor, start: g.start, end: g.end, ccw: g.ccw };
        case 'text': return { kind: 'text', at: scalePt(g.at), text: g.text, height: g.height * factor, rotation: g.rotation };
      }
    };
    this.run('Change drawing units', () => {
      this.touch();
      // Entities.
      const em = new Map<string, Entity>();
      for (const [id, e] of this.state.entities) em.set(id, { ...e, geometry: scaleGeom(e.geometry), units, modifiedAt: nowIso(), revision: e.revision + 1 });
      this.state.entities = em;
      // Alignments.
      const am = new Map(this.state.alignments);
      for (const [id, a] of this.state.alignments) {
        const ents = a.entities.map((e) => {
          if (e.kind === 'tangent') return { ...e, start: scalePt(e.start), end: scalePt(e.end) };
          if (e.kind === 'circular') return { ...e, center: scalePt(e.center), radius: e.radius * factor, start: scalePt(e.start), end: scalePt(e.end) };
          return { ...e, start: scalePt(e.start), end: scalePt(e.end), length: e.length * factor, startCurvature: e.startCurvature / factor, endCurvature: e.endCurvature / factor };
        });
        am.set(id, { ...a, units, startStation: a.startStation * factor, entities: ents, stationEquations: a.stationEquations.map((q) => ({ atDistance: q.atDistance * factor, backStation: q.backStation * factor, aheadStation: q.aheadStation * factor })) });
      }
      this.state.alignments = am;
      // Profiles.
      const pm = new Map(this.state.profiles);
      for (const [id, p] of this.state.profiles) {
        pm.set(id, {
          ...p,
          units,
          points: p.points.map((pt) => ({ station: pt.station * factor, elevation: pt.elevation * factor })),
          grades: p.grades.map((g) => ({ ...g, startStation: g.startStation * factor, endStation: g.endStation * factor, startElevation: g.startElevation * factor })),
          curves: p.curves.map((c) => ({ ...c, pvcStation: c.pvcStation * factor, pviStation: c.pviStation * factor, pvtStation: c.pvtStation * factor, pviElevation: c.pviElevation * factor, length: c.length * factor })),
        });
      }
      this.state.profiles = pm;
      // Surfaces.
      const sm = new Map(this.state.surfaces);
      for (const [id, s] of this.state.surfaces) {
        sm.set(id, {
          ...s,
          units,
          points: s.points.map((pt) => ({ ...pt, x: pt.x * factor, y: pt.y * factor, z: pt.z * factor })),
          breaklines: s.breaklines.map((b) => ({ ...b, vertices: b.vertices.map(scalePt) })),
          boundary: s.boundary ? { ...s.boundary, vertices: s.boundary.vertices.map(scalePt) } : null,
          holes: s.holes.map((h) => ({ ...h, vertices: h.vertices.map(scalePt) })),
          metadata: {
            ...s.metadata,
            verticalUnit: units,
            elevationRange: s.metadata.elevationRange ? [s.metadata.elevationRange[0] * factor, s.metadata.elevationRange[1] * factor] : null,
            dem: s.metadata.dem ? { ...s.metadata.dem, resolutionX: s.metadata.dem.resolutionX * factor, resolutionY: s.metadata.dem.resolutionY * factor } : undefined,
          },
        });
      }
      this.state.surfaces = sm;
      // Assemblies.
      const asm = new Map(this.state.assemblies);
      for (const [id, a] of this.state.assemblies) {
        asm.set(id, {
          ...a,
          units,
          lanes: a.lanes.map((l) => ({ ...l, width: l.width * factor })),
          shoulders: a.shoulders.map((s) => ({ ...s, width: s.width * factor })),
          pavementLayers: a.pavementLayers.map((l) => ({ ...l, thickness: l.thickness * factor })),
          subgrade: a.subgrade ? { depth: a.subgrade.depth * factor } : null,
          ditches: a.ditches.map((d) => ({ ...d, width: d.width * factor, depth: d.depth * factor })),
          drainage: a.drainage.map((d) => ({ ...d, width: d.width * factor, depth: d.depth * factor })),
          median: a.median ? { width: a.median.width * factor } : null,
          widthTapers: (a.widthTapers ?? []).map((t) => ({ station: t.station * factor, leftHalfWidth: t.leftHalfWidth * factor, rightHalfWidth: t.rightHalfWidth * factor })),
        });
      }
      this.state.assemblies = asm;
      // Corridors.
      const f2 = factor * factor;
      const f3 = f2 * factor;
      const cm = new Map(this.state.corridors);
      for (const [id, c] of this.state.corridors) {
        cm.set(id, {
          ...c,
          units,
          startStation: c.startStation === null ? null : c.startStation * factor,
          endStation: c.endStation === null ? null : c.endStation * factor,
          stationInterval: c.stationInterval * factor,
          criticalStations: c.criticalStations.map((v) => v * factor),
          sections: c.sections.map((s) => ({
            ...s,
            station: s.station * factor,
            centerlineElevation: s.centerlineElevation === null ? null : s.centerlineElevation * factor,
            leftHalfWidth: s.leftHalfWidth * factor,
            rightHalfWidth: s.rightHalfWidth * factor,
            cutArea: s.cutArea === null ? null : s.cutArea * f2,
            fillArea: s.fillArea === null ? null : s.fillArea * f2,
          })),
          geometry: c.geometry ? {
            centerline: c.geometry.centerline.map((p) => ({ x: p.x * factor, y: p.y * factor, z: p.z * factor })),
            leftEdge: c.geometry.leftEdge.map((p) => ({ x: p.x * factor, y: p.y * factor, z: p.z * factor })),
            rightEdge: c.geometry.rightEdge.map((p) => ({ x: p.x * factor, y: p.y * factor, z: p.z * factor })),
          } : null,
          earthwork: c.earthwork ? {
            ...c.earthwork,
            cutVolume: c.earthwork.cutVolume === null ? null : c.earthwork.cutVolume * f3,
            fillVolume: c.earthwork.fillVolume === null ? null : c.earthwork.fillVolume * f3,
            segments: c.earthwork.segments.map((s) => ({
              ...s,
              fromStation: s.fromStation * factor,
              toStation: s.toStation * factor,
              cutVolume: s.cutVolume === null ? null : s.cutVolume * f3,
              fillVolume: s.fillVolume === null ? null : s.fillVolume * f3,
              transitionStation: s.transitionStation === null ? null : s.transitionStation * factor,
            })),
            adjustments: c.earthwork.adjustments ? {
              ...c.earthwork.adjustments,
              looseExcavationVolume: c.earthwork.adjustments.looseExcavationVolume === null ? null : c.earthwork.adjustments.looseExcavationVolume * f3,
              compactedFillVolume: c.earthwork.adjustments.compactedFillVolume === null ? null : c.earthwork.adjustments.compactedFillVolume * f3,
            } : null,
          } : null,
          quantities: c.quantities ? {
            ...c.quantities,
            centerlineLength: c.quantities.centerlineLength === null ? null : c.quantities.centerlineLength * factor,
            centerlineLengthTolerance: c.quantities.centerlineLengthTolerance * factor,
            pavementPlanArea: c.quantities.pavementPlanArea === null ? null : c.quantities.pavementPlanArea * f2,
            pavementAreaTolerance: c.quantities.pavementAreaTolerance * f2,
            layers: c.quantities.layers.map((l) => ({ ...l, thickness: l.thickness * factor, volume: l.volume * f3 })),
          } : null,
        });
      }
      const cmFinal = new Map<string, Corridor>();
      for (const [id, c] of cm) {
        const ca = c.alignmentId ? am.get(c.alignmentId) ?? null : null;
        const cp = c.profileId ? pm.get(c.profileId) ?? null : null;
        const cs = c.existingSurfaceId ? sm.get(c.existingSurfaceId) ?? null : null;
        const casm = c.assemblyId ? asm.get(c.assemblyId) ?? null : null;
        cmFinal.set(id, { ...c, sourceStamps: refreshCorridorSourceStamps(c, ca, cp, cs, casm) });
      }
      this.state.corridors = cmFinal;
      // Design criteria.
      const crm = new Map<string, CivilDesignCriteria>();
      for (const [id, c] of this.state.criteria) crm.set(id, scaleCriteriaUnits(c, factor));
      this.state.criteria = crm;
      // Attribute locations, markup pins and origin metadata.
      this.state.attributeRecords = this.state.attributeRecords.map((r) =>
        r.location ? { ...r, location: { x: r.location.x * factor, y: r.location.y * factor } } : r,
      );
      this.state.markups = this.state.markups.map((m) => ({ ...m, x: m.x * factor, y: m.y * factor }));
      this.state.origin = { x: this.state.origin.x * factor, y: this.state.origin.y * factor };
      this.state.units = units;
    });
  }

  /**
   * Explicitly assign a CRS label to a drawing. This is never called by importers or heuristics:
   * data without a CRS keeps crs = null until the user assigns one.
   * Only supported CRSs (EPSG:4326 and WGS 84 UTM zones) are accepted. Coordinates are not changed.
   */
  setCrs(crs: string | null): void {
    let canonical: string | null = null;
    if (crs !== null) canonical = describeCrs(crs).code;
    if (canonical === this.state.crs) return;
    this.run('Assign CRS', () => {
      this.touch();
      this.state.crs = canonical;
      const m = new Map<string, Entity>();
      for (const [id, e] of this.state.entities) m.set(id, { ...e, crs: canonical });
      this.state.entities = m;
      this.state.audit = [
        ...this.state.audit.slice(-499),
        {
          at: nowIso(),
          action: 'CRS assigned explicitly',
          note: canonical ? `${canonical} (${describeCrs(canonical).name}); coordinates not changed` : 'CRS cleared (local coordinates)',
        },
      ];
    });
  }

  /** Return warnings when the drawing units do not match the CRS coordinate unit. */
  crsUnitWarnings(): string[] {
    if (!this.state.crs) return [];
    return crsUnitWarnings(this.state.crs, this.state.units);
  }

  /**
   * Explicitly reproject every entity from the drawing CRS to another supported CRS.
   * Rules:
   *  - The drawing must already have a CRS. A CRS is never assumed or guessed.
   *  - Source and destination must differ; otherwise nothing is transformed.
   *  - The transformation is atomic: if one entity fails, nothing is changed.
   *  - The operation is one undo step and is recorded in the audit trail.
   */
  reproject(targetInput: string): ReprojectOutcome {
    const source = this.state.crs;
    if (!source) {
      return {
        ok: false,
        changed: false,
        transformed: 0,
        warnings: [],
        notes: [],
        error: 'Drawing has no CRS. Assign a CRS explicitly before any transformation. No CRS was assumed.',
      };
    }
    let target: CrsInfo;
    try {
      target = describeCrs(targetInput);
    } catch (err) {
      return {
        ok: false,
        changed: false,
        transformed: 0,
        warnings: [],
        notes: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
    if (target.code === source) {
      return {
        ok: true,
        changed: false,
        transformed: 0,
        warnings: [],
        notes: [`Source and destination CRS are the same (${source}). No transformation was done.`],
        from: source,
        to: target.code,
      };
    }
    let sourceInfo: CrsInfo | null = null;
    try {
      sourceInfo = describeCrs(source);
    } catch {
      return {
        ok: false,
        changed: false,
        transformed: 0,
        warnings: [],
        notes: [],
        error: `Drawing CRS ${source} is not supported by the CRS engine, so it cannot be transformed. Assign a supported CRS or keep the coordinates as they are.`,
      };
    }
    let newUnits: LengthUnit = this.state.units;
    let designFactor = 1;
    let unitNote: string | null = null;
    if (sourceInfo.kind === 'utm' && this.state.units !== 'm') {
      return {
        ok: false,
        changed: false,
        transformed: 0,
        warnings: [],
        notes: [],
        error: `Drawing units "${this.state.units}" do not match CRS ${sourceInfo.code}, whose coordinates are metres. The coordinate unit is ambiguous. Set the drawing units to metres explicitly or fix the drawing units before reprojection.`,
      };
    }
    if (target.kind === 'utm' && this.state.units !== 'm') {
      if (sourceInfo.kind === 'geographic') {
        // The source coordinates are degrees (not drawing length units), so design lengths can be converted explicitly.
        designFactor = TO_METERS[this.state.units] / TO_METERS.m;
        newUnits = 'm';
        unitNote = `Design lengths were converted from "${this.state.units}" to "m" (factor ${designFactor}) because ${target.code} coordinates are metres.`;
      } else {
        return {
          ok: false,
          changed: false,
          transformed: 0,
          warnings: [],
          notes: [],
          error: `Drawing units "${this.state.units}" do not match target CRS ${target.code}, whose coordinates are metres. Set the drawing units to metres explicitly before reprojection.`,
        };
      }
    }

    const converted: { id: string; geometry: Geometry; approximated: boolean }[] = [];
    const failures: string[] = [];
    for (const e of this.state.entities.values()) {
      try {
        const res = transformGeometryCrs(e.geometry, source, target.code);
        const issues = validateGeometry(res.geometry);
        if (issues.length) throw new CrsError(`Result is invalid: ${issues.join(' ')}`);
        converted.push({ id: e.id, geometry: res.geometry, approximated: res.approximated });
      } catch (err) {
        failures.push(`"${e.id}": ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (failures.length) {
      return {
        ok: false,
        changed: false,
        transformed: 0,
        warnings: [],
        notes: [],
        error: `Reprojection aborted. Nothing was changed because ${failures.length} object(s) could not be transformed: ${failures.slice(0, 3).join('; ')}${failures.length > 3 ? '; ...' : ''}`,
      };
    }

    const warnings: string[] = [];
    const notes: string[] = [];
    warnings.push(
      `Warning: source CRS ${source} differs from destination CRS ${target.code}. Coordinates of ${converted.length} object(s) were transformed from ${sourceInfo.name} to ${target.name}.`,
    );
    const approximated = converted.filter((c) => c.approximated).length;
    if (approximated > 0) {
      warnings.push(
        `${approximated} circle(s) or arc(s) were transformed from control points; the curve between those points is approximated locally.`,
      );
    }
    let outOfRange = 0;
    for (const c of converted) {
      const bb = geometryBBox(c.geometry);
      if (!Number.isFinite(bb.minX) || !Number.isFinite(bb.minY)) continue;
      const w = coordinateWarnings({ x: (bb.minX + bb.maxX) / 2, y: (bb.minY + bb.maxY) / 2 }, target.code);
      if (w.length) outOfRange++;
    }
    if (outOfRange > 0) {
      warnings.push(
        `${outOfRange} object(s) lie outside the usual coordinate range of ${target.code}. Check the CRS, the UTM zone, or the source data.`,
      );
    }
    if (unitNote) notes.push(unitNote);
    if (target.kind === 'geographic') {
      notes.push(
        `Coordinates are now longitude (X) and latitude (Y) in degrees (${target.code}). DISTANCE and AREA report geodesic metres; the drawing length unit "${newUnits}" is not used for coordinates. Planar corridor quantities are blocked in a geographic CRS; corridors were marked with errors and derived quantities cleared.`,
      );
    }

    // Transform all dependent engineering objects, then regenerate corridors from them.
    const mapPoint: PointMap = (p) => transformPoint(p, source, target.code);
    const transformedAlignments = new Map<string, Alignment>();
    const transformedSurfaces = new Map<string, TerrainSurface>();
    const transformedProfiles = new Map<string, VerticalProfile>();
    const transformedAssemblies = new Map<string, RoadAssembly>();
    const transformedCriteria = new Map<string, CivilDesignCriteria>();
    const transformedCorridors = new Map<string, Corridor>();
    let approximatedAlignments = 0;
    try {
      for (const a of this.state.alignments.values()) {
        const res = transformAlignmentEntitiesForMap(a, mapPoint, target.code, newUnits);
        transformedAlignments.set(a.id, res.alignment);
        approximatedAlignments += res.approximated;
      }
      for (const s of this.state.surfaces.values()) {
        transformedSurfaces.set(s.id, transformSurfaceForMap(s, mapPoint, target.code, newUnits));
      }
      for (const p of this.state.profiles.values()) {
        transformedProfiles.set(p.id, Math.abs(designFactor - 1) > 1e-12 ? scaleProfileUnits(p, designFactor, newUnits) : { ...p, units: newUnits });
      }
      for (const a of this.state.assemblies.values()) {
        transformedAssemblies.set(a.id, Math.abs(designFactor - 1) > 1e-12 ? scaleAssemblyUnits(a, designFactor, newUnits) : { ...a, units: newUnits });
      }
      for (const c of this.state.criteria.values()) {
        transformedCriteria.set(c.id, Math.abs(designFactor - 1) > 1e-12 ? scaleCriteriaUnits(c, designFactor) : c);
      }
      for (const c of this.state.corridors.values()) {
        const a = c.alignmentId ? transformedAlignments.get(c.alignmentId) ?? null : null;
        const p = c.profileId ? transformedProfiles.get(c.profileId) ?? null : null;
        const s = c.existingSurfaceId ? transformedSurfaces.get(c.existingSurfaceId) ?? null : null;
        const asm = c.assemblyId ? transformedAssemblies.get(c.assemblyId) ?? null : null;
        transformedCorridors.set(c.id, generateCorridor(c, a, p, s, asm));
      }
    } catch (err) {
      return {
        ok: false,
        changed: false,
        transformed: 0,
        warnings: [],
        notes: [],
        error: `Reprojection aborted. Nothing was changed because dependent engineering objects could not be transformed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    if (approximatedAlignments > 0) {
      warnings.push(`${approximatedAlignments} curved alignment entity(ies) were transformed from control points; curvature between those points is approximated locally.`);
    }
    if (this.state.corridors.size > 0) {
      notes.push(`${this.state.corridors.size} corridor(s) were regenerated from the transformed alignment, profile, surface and assembly. Existing BOQ quantities are stale until the BOQ is regenerated.`);
    }

    this.run('Reproject drawing', () => {
      this.touch();
      const geomById = new Map(converted.map((c) => [c.id, c.geometry]));
      const m = new Map<string, Entity>();
      for (const [id, e] of this.state.entities) {
        const g = geomById.get(id);
        if (g) {
          m.set(id, {
            ...e,
            geometry: g,
            type: g.kind,
            crs: target.code,
            units: newUnits,
            modifiedAt: nowIso(),
            revision: e.revision + 1,
          });
        } else {
          m.set(id, e);
        }
      }
      this.state.entities = m;
      this.state.alignments = transformedAlignments;
      this.state.surfaces = transformedSurfaces;
      this.state.profiles = transformedProfiles;
      this.state.assemblies = transformedAssemblies;
      this.state.criteria = transformedCriteria;
      this.state.corridors = transformedCorridors;
      this.state.crs = target.code;
      this.state.units = newUnits;
      this.state.audit = [
        ...this.state.audit.slice(-499),
        { at: nowIso(), action: 'CRS changed explicitly (reprojection)', note: `${source} -> ${target.code}; ${converted.length} entity(ies), ${transformedAlignments.size} alignment(s), ${transformedSurfaces.size} surface(s), ${transformedCorridors.size} corridor(s) transformed/regenerated` },
      ];
    });

    return {
      ok: true,
      changed: true,
      transformed: converted.length,
      warnings,
      notes,
      from: source,
      to: target.code,
    };
  }

  /** Set the drawing origin metadata (reference point). Coordinates are not shifted. */
  setOrigin(origin: { x: number; y: number } | null): void {
    const next = origin && Number.isFinite(origin.x) && Number.isFinite(origin.y) ? { x: origin.x, y: origin.y } : { x: 0, y: 0 };
    if (next.x === this.state.origin.x && next.y === this.state.origin.y) return;
    this.run('Set drawing origin', () => {
      this.touch();
      this.state.origin = next;
      this.state.audit = [
        ...this.state.audit.slice(-499),
        { at: nowIso(), action: 'Drawing origin changed', note: `origin = (${next.x}, ${next.y}); coordinates not moved` },
      ];
    });
  }

  // ---- Georeferencing -----------------------------------------------------

  /** Replace the control point list (undoable edit, not applied to geometry). */
  setControlPoints(points: ControlPoint[]): void {
    this.run('Edit control points', () => {
      this.touch();
      this.state.controlPoints = points.map((p) => ({ ...p }));
    });
  }

  /**
   * Apply a georeferencing record to the drawing.
   *  - All entity geometries are transformed in one atomic, undoable step.
   *  - Entity ids, layers, properties, colours, relationships and source info are preserved.
   *  - The drawing CRS is set to the target CRS explicitly and recorded in the audit trail;
   *    the previous CRS is kept in the record so Revert restores it.
   *  - When the drawing is already georeferenced, the apply is refused (revert first).
   */
  applyGeoref(record: GeorefRecord): ReprojectOutcome {
    const fail = (error: string): ReprojectOutcome => ({
      ok: false,
      changed: false,
      transformed: 0,
      warnings: [],
      notes: [],
      error,
    });
    if (this.state.georef) {
      return fail('Drawing is already georeferenced. Revert the applied georeferencing before applying a new one.');
    }
    let target: CrsInfo;
    try {
      target = describeCrs(record.targetCrs);
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    }
    const converted: { id: string; geometry: Geometry }[] = [];
    const failures: string[] = [];
    let approximated = 0;
    for (const e of this.state.entities.values()) {
      try {
        const res = transformGeometryGeoref(e.geometry, record.transform);
        const issues = validateGeometry(res.geometry);
        if (issues.length) throw new Error(`Result is invalid: ${issues.join(' ')}`);
        if (res.approximated) approximated++;
        converted.push({ id: e.id, geometry: res.geometry });
      } catch (err) {
        failures.push(`"${e.id}": ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (failures.length) {
      return fail(
        `Georeferencing aborted. Nothing was changed because ${failures.length} object(s) could not be transformed: ${failures.slice(0, 3).join('; ')}${failures.length > 3 ? '; ...' : ''}`,
      );
    }
    const previousCrs = this.state.crs;
    const previousUnits = this.state.units;
    const warnings: string[] = [];
    const notes: string[] = [];
    if (approximated > 0) {
      warnings.push(
        `${approximated} circle(s) or arc(s) were transformed from three points; the curve between those points is approximated locally.`,
      );
    }
    let newUnits: LengthUnit = this.state.units;
    let designFactor = 1;
    if (target.kind === 'utm' && this.state.units !== 'm') {
      designFactor = TO_METERS[this.state.units] / TO_METERS.m;
      newUnits = 'm';
      notes.push(`Design lengths were converted from "${this.state.units}" to "m" (factor ${designFactor}) because ${target.code} coordinates are metres.`);
    }
    if (target.kind === 'geographic') {
      notes.push(
        `Target CRS ${target.code} is geographic (degrees). DISTANCE and AREA now report geodesic metres; the drawing length unit "${newUnits}" is not used for coordinates. Planar corridor quantities are blocked in a geographic CRS.`,
      );
    }
    notes.push(
      `Drawing CRS ${previousCrs ? `changed from ${previousCrs} to ${target.code}` : `set to ${target.code}`} by georeferencing (${GEOREF_METHOD_LABELS[record.method]}).`,
    );
    const applied: GeorefRecord = {
      ...record,
      targetCrs: target.code,
      previousCrs,
      previousUnits,
      approximatedCurves: approximated,
      controlPoints: record.controlPoints.map((p) => ({ ...p })),
    };
    const transform = record.transform;
    const mapPoint: PointMap = (p) => applyGeorefTransform(transform, p);
    const transformedAlignments = new Map<string, Alignment>();
    const transformedSurfaces = new Map<string, TerrainSurface>();
    const transformedProfiles = new Map<string, VerticalProfile>();
    const transformedAssemblies = new Map<string, RoadAssembly>();
    const transformedCriteria = new Map<string, CivilDesignCriteria>();
    const transformedCorridors = new Map<string, Corridor>();
    let approximatedAlignments = 0;
    try {
      for (const a of this.state.alignments.values()) {
        const res = transformAlignmentEntitiesForMap(a, mapPoint, target.code, newUnits);
        transformedAlignments.set(a.id, res.alignment);
        approximatedAlignments += res.approximated;
      }
      for (const s of this.state.surfaces.values()) {
        transformedSurfaces.set(s.id, transformSurfaceForMap(s, mapPoint, target.code, newUnits));
      }
      for (const p of this.state.profiles.values()) {
        transformedProfiles.set(p.id, Math.abs(designFactor - 1) > 1e-12 ? scaleProfileUnits(p, designFactor, newUnits) : { ...p, units: newUnits });
      }
      for (const a of this.state.assemblies.values()) {
        transformedAssemblies.set(a.id, Math.abs(designFactor - 1) > 1e-12 ? scaleAssemblyUnits(a, designFactor, newUnits) : { ...a, units: newUnits });
      }
      for (const c of this.state.criteria.values()) {
        transformedCriteria.set(c.id, Math.abs(designFactor - 1) > 1e-12 ? scaleCriteriaUnits(c, designFactor) : c);
      }
      for (const c of this.state.corridors.values()) {
        const a = c.alignmentId ? transformedAlignments.get(c.alignmentId) ?? null : null;
        const p = c.profileId ? transformedProfiles.get(c.profileId) ?? null : null;
        const s = c.existingSurfaceId ? transformedSurfaces.get(c.existingSurfaceId) ?? null : null;
        const asm = c.assemblyId ? transformedAssemblies.get(c.assemblyId) ?? null : null;
        transformedCorridors.set(c.id, generateCorridor(c, a, p, s, asm));
      }
    } catch (err) {
      return fail(`Georeferencing aborted. Nothing was changed because dependent engineering objects could not be transformed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (approximatedAlignments > 0) {
      warnings.push(`${approximatedAlignments} curved alignment entity(ies) were transformed from control points; curvature between those points is approximated locally.`);
    }
    if (this.state.corridors.size > 0) {
      notes.push(`${this.state.corridors.size} corridor(s) were regenerated from the transformed design. Existing BOQ quantities are stale until the BOQ is regenerated.`);
    }

    this.run('Georeference drawing', () => {
      this.touch();
      const geomById = new Map(converted.map((c) => [c.id, c.geometry]));
      const m = new Map<string, Entity>();
      for (const [id, e] of this.state.entities) {
        const g = geomById.get(id);
        if (!g) {
          m.set(id, e);
          continue;
        }
        m.set(id, {
          ...e,
          geometry: g,
          type: g.kind,
          crs: target.code,
          units: newUnits,
          modifiedAt: nowIso(),
          revision: e.revision + 1,
        });
      }
      this.state.entities = m;
      this.state.alignments = transformedAlignments;
      this.state.surfaces = transformedSurfaces;
      this.state.profiles = transformedProfiles;
      this.state.assemblies = transformedAssemblies;
      this.state.criteria = transformedCriteria;
      this.state.corridors = transformedCorridors;
      this.state.crs = target.code;
      this.state.units = newUnits;
      this.state.georef = applied;
      this.state.controlPoints = applied.controlPoints.map((p) => ({ ...p }));
      this.state.audit = [
        ...this.state.audit.slice(-499),
        {
          at: nowIso(),
          action: 'Georeferenced drawing',
          note: `${GEOREF_METHOD_LABELS[applied.method]}; ${applied.controlPoints.length} control point(s); target ${target.code}; previous CRS ${previousCrs ?? 'none (local)'}; ${converted.length} object(s) transformed; RMS ${applied.rms === null ? 'n/a' : applied.rms.toPrecision(6)}; approximated curves ${approximated}`,
        },
      ];
    });
    return {
      ok: true,
      changed: converted.length > 0,
      transformed: converted.length,
      warnings,
      notes,
      from: previousCrs ?? undefined,
      to: target.code,
    };
  }

  /**
   * Un-apply the applied georeferencing with its exact inverse (one undo step).
   * Transform parameters and the audit record stay out of the geometry after revert; the record is cleared.
   */
  revertGeoref(): ReprojectOutcome {
    const fail = (error: string): ReprojectOutcome => ({
      ok: false,
      changed: false,
      transformed: 0,
      warnings: [],
      notes: [],
      error,
    });
    const rec = this.state.georef;
    if (!rec) return fail('Drawing is not georeferenced. Nothing to revert.');
    if (!rec.inverse) return fail('The applied transformation is not invertible, so it cannot be reverted mathematically. Use Undo instead.');
    const converted: { id: string; geometry: Geometry }[] = [];
    const failures: string[] = [];
    let approximated = 0;
    for (const e of this.state.entities.values()) {
      try {
        const res = transformGeometryGeoref(e.geometry, rec.inverse);
        const issues = validateGeometry(res.geometry);
        if (issues.length) throw new Error(`Result is invalid: ${issues.join(' ')}`);
        if (res.approximated) approximated++;
        converted.push({ id: e.id, geometry: res.geometry });
      } catch (err) {
        failures.push(`"${e.id}": ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (failures.length) {
      return fail(
        `Revert aborted. Nothing was changed because ${failures.length} object(s) could not be transformed: ${failures.slice(0, 3).join('; ')}`,
      );
    }
    const warnings: string[] = [];
    if (approximated > 0 || rec.approximatedCurves > 0) {
      warnings.push(
        'Curves (circles/arcs) were rebuilt from control points during georeferencing; revert restores them from transformed control points, so their curvature may differ slightly from the original. Undo restores the exact original geometry.',
      );
    }
    const restoreCrs = rec.previousCrs;
    const restoreUnits: LengthUnit = isLengthUnit(rec.previousUnits) ? rec.previousUnits : this.state.units;
    const inv = rec.inverse!;
    const designFactor = isLengthUnit(this.state.units) && isLengthUnit(restoreUnits)
      ? TO_METERS[this.state.units] / TO_METERS[restoreUnits]
      : 1;
    const mapPoint: PointMap = (p) => applyGeorefTransform(inv, p);
    const transformedAlignments = new Map<string, Alignment>();
    const transformedSurfaces = new Map<string, TerrainSurface>();
    const transformedProfiles = new Map<string, VerticalProfile>();
    const transformedAssemblies = new Map<string, RoadAssembly>();
    const transformedCriteria = new Map<string, CivilDesignCriteria>();
    const transformedCorridors = new Map<string, Corridor>();
    let approximatedAlignments = 0;
    try {
      for (const a of this.state.alignments.values()) {
        const res = transformAlignmentEntitiesForMap(a, mapPoint, restoreCrs, restoreUnits);
        transformedAlignments.set(a.id, res.alignment);
        approximatedAlignments += res.approximated;
      }
      for (const s of this.state.surfaces.values()) {
        transformedSurfaces.set(s.id, transformSurfaceForMap(s, mapPoint, restoreCrs, restoreUnits));
      }
      for (const p of this.state.profiles.values()) {
        transformedProfiles.set(p.id, Math.abs(designFactor - 1) > 1e-12 ? scaleProfileUnits(p, designFactor, restoreUnits) : { ...p, units: restoreUnits });
      }
      for (const a of this.state.assemblies.values()) {
        transformedAssemblies.set(a.id, Math.abs(designFactor - 1) > 1e-12 ? scaleAssemblyUnits(a, designFactor, restoreUnits) : { ...a, units: restoreUnits });
      }
      for (const c of this.state.criteria.values()) {
        transformedCriteria.set(c.id, Math.abs(designFactor - 1) > 1e-12 ? scaleCriteriaUnits(c, designFactor) : c);
      }
      for (const c of this.state.corridors.values()) {
        const a = c.alignmentId ? transformedAlignments.get(c.alignmentId) ?? null : null;
        const p = c.profileId ? transformedProfiles.get(c.profileId) ?? null : null;
        const s = c.existingSurfaceId ? transformedSurfaces.get(c.existingSurfaceId) ?? null : null;
        const asm = c.assemblyId ? transformedAssemblies.get(c.assemblyId) ?? null : null;
        transformedCorridors.set(c.id, generateCorridor(c, a, p, s, asm));
      }
    } catch (err) {
      return fail(`Revert aborted. Nothing was changed because dependent engineering objects could not be transformed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (approximatedAlignments > 0) {
      warnings.push(`${approximatedAlignments} curved alignment entity(ies) were rebuilt from control points during revert; their curvature is approximated locally.`);
    }
    if (this.state.corridors.size > 0) {
      warnings.push(`${this.state.corridors.size} corridor(s) were regenerated after revert. Existing BOQ quantities are stale until the BOQ is regenerated.`);
    }

    this.run('Revert georeferencing', () => {
      this.touch();
      const geomById = new Map(converted.map((c) => [c.id, c.geometry]));
      const m = new Map<string, Entity>();
      for (const [id, e] of this.state.entities) {
        const g = geomById.get(id);
        if (!g) {
          m.set(id, e);
          continue;
        }
        m.set(id, {
          ...e,
          geometry: g,
          type: g.kind,
          crs: restoreCrs,
          units: restoreUnits,
          modifiedAt: nowIso(),
          revision: e.revision + 1,
        });
      }
      this.state.entities = m;
      this.state.alignments = transformedAlignments;
      this.state.surfaces = transformedSurfaces;
      this.state.profiles = transformedProfiles;
      this.state.assemblies = transformedAssemblies;
      this.state.criteria = transformedCriteria;
      this.state.corridors = transformedCorridors;
      this.state.crs = restoreCrs;
      this.state.units = restoreUnits;
      this.state.georef = null;
      this.state.audit = [
        ...this.state.audit.slice(-499),
        {
          at: nowIso(),
          action: 'Georeferencing reverted',
          note: `inverse transformation applied; CRS restored to ${restoreCrs ?? 'none (local)'}; ${converted.length} object(s) transformed`,
        },
      ];
    });
    return {
      ok: true,
      changed: converted.length > 0,
      transformed: converted.length,
      warnings,
      notes: [`Georeferencing reverted with the exact inverse; CRS restored to ${restoreCrs ?? 'none (local)'}.`],
      from: rec.targetCrs,
      to: restoreCrs ?? undefined,
    };
  }

  // ---- Terrain surfaces ---------------------------------------------------

  getSurface(id: string): TerrainSurface | undefined {
    return this.state.surfaces.get(id);
  }

  getSurfaceByName(name: string): TerrainSurface | undefined {
    const lower = name.trim().toLowerCase();
    for (const s of this.state.surfaces.values()) if (s.name.toLowerCase() === lower) return s;
    return undefined;
  }

  orderedSurfaces(): TerrainSurface[] {
    const out: TerrainSurface[] = [];
    for (const id of this.state.surfaceOrder) {
      const s = this.state.surfaces.get(id);
      if (s) out.push(s);
    }
    for (const s of this.state.surfaces.values()) {
      if (!this.state.surfaceOrder.includes(s.id)) out.push(s);
    }
    return out;
  }

  /** Add a surface (one undo step). Surface ids must be unique. */
  addSurface(surface: TerrainSurface, label = 'Add surface'): TerrainSurface {
    if (!surface || typeof surface.id !== 'string' || !surface.id) throw new Error('Surface needs an id.');
    if (typeof surface.name !== 'string' || !surface.name.trim()) throw new Error('Surface name cannot be empty.');
    if (this.state.surfaces.has(surface.id)) throw new Error(`Surface id "${surface.id}" already exists.`);
    const copy = cloneSurface(surface);
    this.run(label, () => {
      this.touch();
      const m = new Map(this.state.surfaces);
      m.set(copy.id, copy);
      this.state.surfaces = m;
      this.state.surfaceOrder = [...this.state.surfaceOrder, copy.id];
      this.state.audit = [
        ...this.state.audit.slice(-499),
        {
          at: nowIso(),
          action: 'Surface added',
          note: `${copy.name}; ${copy.points.length} points; ${copy.triangles.length} triangles; CRS ${copy.crs ?? 'none'}; source ${copy.metadata.source}`,
        },
      ];
    });
    return copy;
  }

  /** Update a surface through a clone (undoable). The updater must return a full TerrainSurface. */
  updateSurface(id: string, updater: (surface: TerrainSurface) => TerrainSurface, label = 'Modify surface'): TerrainSurface {
    const prev = this.state.surfaces.get(id);
    if (!prev) throw new Error('Surface not found.');
    const candidate = updater(cloneSurface(prev));
    if (!candidate || candidate.id !== id) throw new Error('A surface update must keep the surface id.');
    if (!candidate.name || !candidate.name.trim()) throw new Error('Surface name cannot be empty.');
    const next = cloneSurface(candidate);
    next.provenance = { ...next.provenance, modifiedAt: nowIso() };
    this.run(label, () => {
      this.touch();
      const m = new Map(this.state.surfaces);
      m.set(id, next);
      this.state.surfaces = m;
    });
    return next;
  }

  removeSurface(id: string): boolean {
    if (!this.state.surfaces.has(id)) return false;
    const name = this.state.surfaces.get(id)!.name;
    this.run('Remove surface', () => {
      this.touch();
      const m = new Map(this.state.surfaces);
      m.delete(id);
      this.state.surfaces = m;
      this.state.surfaceOrder = this.state.surfaceOrder.filter((x) => x !== id);
      this.state.audit = [...this.state.audit.slice(-499), { at: nowIso(), action: 'Surface removed', note: name }];
    });
    return true;
  }

  // ---- Horizontal alignments (Phase 7) ------------------------------------

  getAlignment(id: string): Alignment | undefined {
    return this.state.alignments.get(id);
  }

  getAlignmentByName(name: string): Alignment | undefined {
    const lower = name.trim().toLowerCase();
    for (const a of this.state.alignments.values()) if (a.name.toLowerCase() === lower) return a;
    return undefined;
  }

  orderedAlignments(): Alignment[] {
    const out: Alignment[] = [];
    for (const id of this.state.alignmentOrder) {
      const a = this.state.alignments.get(id);
      if (a) out.push(a);
    }
    for (const a of this.state.alignments.values()) {
      if (!this.state.alignmentOrder.includes(a.id)) out.push(a);
    }
    return out;
  }

  addAlignment(alignment: Alignment, label = 'Add alignment'): Alignment {
    if (!alignment || typeof alignment.id !== 'string' || !alignment.id) throw new Error('Alignment needs an id.');
    if (typeof alignment.name !== 'string' || !alignment.name.trim()) throw new Error('Alignment name cannot be empty.');
    if (this.state.alignments.has(alignment.id)) throw new Error(`Alignment id "${alignment.id}" already exists.`);
    const copy = cloneAlignment(alignment);
    this.run(label, () => {
      this.touch();
      const m = new Map(this.state.alignments);
      m.set(copy.id, copy);
      this.state.alignments = m;
      this.state.alignmentOrder = [...this.state.alignmentOrder, copy.id];
      this.state.audit = [...this.state.audit.slice(-499), { at: nowIso(), action: 'Alignment added', note: copy.name }];
    });
    return copy;
  }

  updateAlignment(id: string, updater: (alignment: Alignment) => Alignment, label = 'Modify alignment'): Alignment {
    const prev = this.state.alignments.get(id);
    if (!prev) throw new Error('Alignment not found.');
    const candidate = updater(cloneAlignment(prev));
    if (!candidate || candidate.id !== id) throw new Error('An alignment update must keep the alignment id.');
    if (!candidate.name || !candidate.name.trim()) throw new Error('Alignment name cannot be empty.');
    const next = cloneAlignment(candidate);
    next.validation = validateAlignment(next);
    next.provenance = { ...next.provenance, modifiedAt: nowIso() };
    this.run(label, () => {
      this.touch();
      const m = new Map(this.state.alignments);
      m.set(id, next);
      this.state.alignments = m;
    });
    return next;
  }

  removeAlignment(id: string): boolean {
    if (!this.state.alignments.has(id)) return false;
    const name = this.state.alignments.get(id)!.name;
    this.run('Remove alignment', () => {
      this.touch();
      const m = new Map(this.state.alignments);
      m.delete(id);
      this.state.alignments = m;
      this.state.alignmentOrder = this.state.alignmentOrder.filter((x) => x !== id);
      this.state.audit = [...this.state.audit.slice(-499), { at: nowIso(), action: 'Alignment removed', note: name }];
    });
    return true;
  }

  // ---- Vertical profiles (Phase 7) ---------------------------------------

  getProfile(id: string): VerticalProfile | undefined {
    return this.state.profiles.get(id);
  }

  getProfileByName(name: string): VerticalProfile | undefined {
    const lower = name.trim().toLowerCase();
    for (const p of this.state.profiles.values()) if (p.name.toLowerCase() === lower) return p;
    return undefined;
  }

  orderedProfiles(): VerticalProfile[] {
    const out: VerticalProfile[] = [];
    for (const id of this.state.profileOrder) {
      const p = this.state.profiles.get(id);
      if (p) out.push(p);
    }
    for (const p of this.state.profiles.values()) {
      if (!this.state.profileOrder.includes(p.id)) out.push(p);
    }
    return out;
  }

  addProfile(profile: VerticalProfile, label = 'Add profile'): VerticalProfile {
    if (!profile || typeof profile.id !== 'string' || !profile.id) throw new Error('Profile needs an id.');
    if (typeof profile.name !== 'string' || !profile.name.trim()) throw new Error('Profile name cannot be empty.');
    if (this.state.profiles.has(profile.id)) throw new Error(`Profile id "${profile.id}" already exists.`);
    const copy = cloneVerticalProfile(profile);
    this.run(label, () => {
      this.touch();
      const m = new Map(this.state.profiles);
      m.set(copy.id, copy);
      this.state.profiles = m;
      this.state.profileOrder = [...this.state.profileOrder, copy.id];
      this.state.audit = [...this.state.audit.slice(-499), { at: nowIso(), action: 'Profile added', note: copy.name }];
    });
    return copy;
  }

  updateProfile(id: string, updater: (profile: VerticalProfile) => VerticalProfile, label = 'Modify profile'): VerticalProfile {
    const prev = this.state.profiles.get(id);
    if (!prev) throw new Error('Profile not found.');
    const candidate = updater(cloneVerticalProfile(prev));
    if (!candidate || candidate.id !== id) throw new Error('A profile update must keep the profile id.');
    if (!candidate.name || !candidate.name.trim()) throw new Error('Profile name cannot be empty.');
    const next = cloneVerticalProfile(candidate);
    next.validation = validateVerticalProfile(next);
    this.run(label, () => {
      this.touch();
      const m = new Map(this.state.profiles);
      m.set(id, next);
      this.state.profiles = m;
    });
    return next;
  }

  removeProfile(id: string): boolean {
    if (!this.state.profiles.has(id)) return false;
    const name = this.state.profiles.get(id)!.name;
    this.run('Remove profile', () => {
      this.touch();
      const m = new Map(this.state.profiles);
      m.delete(id);
      this.state.profiles = m;
      this.state.profileOrder = this.state.profileOrder.filter((x) => x !== id);
      this.state.audit = [...this.state.audit.slice(-499), { at: nowIso(), action: 'Profile removed', note: name }];
    });
    return true;
  }

  // ---- Civil design criteria (Phase 7.2) ----------------------------------

  getCriteria(id: string): CivilDesignCriteria | undefined {
    return this.state.criteria.get(id);
  }

  orderedCriteria(): CivilDesignCriteria[] {
    const out: CivilDesignCriteria[] = [];
    for (const id of this.state.criteriaOrder) {
      const c = this.state.criteria.get(id);
      if (c) out.push(c);
    }
    for (const c of this.state.criteria.values()) {
      if (!this.state.criteriaOrder.includes(c.id)) out.push(c);
    }
    return out;
  }

  addCriteria(criteria: CivilDesignCriteria, label = 'Add design criteria'): CivilDesignCriteria {
    if (!criteria || typeof criteria.id !== 'string' || !criteria.id) throw new Error('Criteria needs an id.');
    if (typeof criteria.name !== 'string' || !criteria.name.trim()) throw new Error('Criteria name cannot be empty.');
    if (this.state.criteria.has(criteria.id)) throw new Error(`Criteria id "${criteria.id}" already exists.`);
    const copy = cloneCivilDesignCriteria(criteria);
    this.run(label, () => {
      this.touch();
      const m = new Map(this.state.criteria);
      m.set(copy.id, copy);
      this.state.criteria = m;
      this.state.criteriaOrder = [...this.state.criteriaOrder, copy.id];
    });
    return copy;
  }

  updateCriteria(id: string, updater: (criteria: CivilDesignCriteria) => CivilDesignCriteria, label = 'Modify design criteria'): CivilDesignCriteria {
    const prev = this.state.criteria.get(id);
    if (!prev) throw new Error('Design criteria not found.');
    const candidate = updater(cloneCivilDesignCriteria(prev));
    if (!candidate || candidate.id !== id) throw new Error('A criteria update must keep the id.');
    const next = cloneCivilDesignCriteria(candidate);
    this.run(label, () => {
      this.touch();
      const m = new Map(this.state.criteria);
      m.set(id, next);
      this.state.criteria = m;
    });
    return next;
  }

  removeCriteria(id: string): boolean {
    if (!this.state.criteria.has(id)) return false;
    this.run('Remove design criteria', () => {
      this.touch();
      const m = new Map(this.state.criteria);
      m.delete(id);
      this.state.criteria = m;
      this.state.criteriaOrder = this.state.criteriaOrder.filter((x) => x !== id);
    });
    return true;
  }

  // ---- Road assemblies (Phase 8) -----------------------------------------

  getAssembly(id: string): RoadAssembly | undefined {
    return this.state.assemblies.get(id);
  }

  getAssemblyByName(name: string): RoadAssembly | undefined {
    const lower = name.trim().toLowerCase();
    for (const a of this.state.assemblies.values()) if (a.name.toLowerCase() === lower) return a;
  }

  orderedAssemblies(): RoadAssembly[] {
    const out: RoadAssembly[] = [];
    for (const id of this.state.assemblyOrder) {
      const a = this.state.assemblies.get(id);
      if (a) out.push(a);
    }
    for (const a of this.state.assemblies.values()) {
      if (!this.state.assemblyOrder.includes(a.id)) out.push(a);
    }
    return out;
  }

  addAssembly(assembly: RoadAssembly, label = 'Add road assembly'): RoadAssembly {
    if (!assembly || typeof assembly.id !== 'string' || !assembly.id) throw new Error('Assembly needs an id.');
    if (typeof assembly.name !== 'string' || !assembly.name.trim()) throw new Error('Assembly name cannot be empty.');
    if (this.state.assemblies.has(assembly.id)) throw new Error(`Assembly id "${assembly.id}" already exists.`);
    const copy = cloneRoadAssembly(assembly);
    this.run(label, () => {
      this.touch();
      const m = new Map(this.state.assemblies);
      m.set(copy.id, copy);
      this.state.assemblies = m;
      this.state.assemblyOrder = [...this.state.assemblyOrder, copy.id];
      this.state.audit = [...this.state.audit.slice(-499), { at: nowIso(), action: 'Road assembly added', note: copy.name }];
    });
    return copy;
  }

  updateAssembly(id: string, updater: (assembly: RoadAssembly) => RoadAssembly, label = 'Modify road assembly'): RoadAssembly {
    const prev = this.state.assemblies.get(id);
    if (!prev) throw new Error('Road assembly not found.');
    const candidate = updater(cloneRoadAssembly(prev));
    if (!candidate || candidate.id !== id) throw new Error('An assembly update must keep the id.');
    if (!candidate.name || !candidate.name.trim()) throw new Error('Assembly name cannot be empty.');
    const next = cloneRoadAssembly(candidate);
    next.validation = validateRoadAssembly(next);
    this.run(label, () => {
      this.touch();
      const m = new Map(this.state.assemblies);
      m.set(id, next);
      this.state.assemblies = m;
    });
    return next;
  }

  removeAssembly(id: string): boolean {
    if (!this.state.assemblies.has(id)) return false;
    const name = this.state.assemblies.get(id)!.name;
    this.run('Remove road assembly', () => {
      this.touch();
      const m = new Map(this.state.assemblies);
      m.delete(id);
      this.state.assemblies = m;
      this.state.assemblyOrder = this.state.assemblyOrder.filter((x) => x !== id);
      this.state.audit = [...this.state.audit.slice(-499), { at: nowIso(), action: 'Road assembly removed', note: name }];
    });
    return true;
  }

  // ---- Road corridors (Phase 8) ------------------------------------------

  getCorridor(id: string): Corridor | undefined {
    return this.state.corridors.get(id);
  }

  getCorridorByName(name: string): Corridor | undefined {
    const lower = name.trim().toLowerCase();
    for (const c of this.state.corridors.values()) if (c.name.toLowerCase() === lower) return c;
  }

  orderedCorridors(): Corridor[] {
    const out: Corridor[] = [];
    for (const id of this.state.corridorOrder) {
      const c = this.state.corridors.get(id);
      if (c) out.push(c);
    }
    for (const c of this.state.corridors.values()) {
      if (!this.state.corridorOrder.includes(c.id)) out.push(c);
    }
    return out;
  }

  addCorridor(corridor: Corridor, label = 'Add road corridor'): Corridor {
    if (!corridor || typeof corridor.id !== 'string' || !corridor.id) throw new Error('Corridor needs an id.');
    if (typeof corridor.name !== 'string' || !corridor.name.trim()) throw new Error('Corridor name cannot be empty.');
    if (this.state.corridors.has(corridor.id)) throw new Error(`Corridor id "${corridor.id}" already exists.`);
    const copy = cloneCorridor(corridor);
    this.run(label, () => {
      this.touch();
      const m = new Map(this.state.corridors);
      m.set(copy.id, copy);
      this.state.corridors = m;
      this.state.corridorOrder = [...this.state.corridorOrder, copy.id];
      this.state.audit = [...this.state.audit.slice(-499), { at: nowIso(), action: 'Road corridor added', note: copy.name }];
    });
    return copy;
  }

  updateCorridor(id: string, updater: (corridor: Corridor) => Corridor, label = 'Modify road corridor'): Corridor {
    const prev = this.state.corridors.get(id);
    if (!prev) throw new Error('Road corridor not found.');
    const candidate = updater(cloneCorridor(prev));
    if (!candidate || candidate.id !== id) throw new Error('A corridor update must keep the id.');
    if (!candidate.name || !candidate.name.trim()) throw new Error('Corridor name cannot be empty.');
    const next = cloneCorridor(candidate);
    // Preserve generated validation (section-level errors/warnings). Do not recompute here.
    this.run(label, () => {
      this.touch();
      const m = new Map(this.state.corridors);
      m.set(id, next);
      this.state.corridors = m;
    });
    return next;
  }

  removeCorridor(id: string): boolean {
    if (!this.state.corridors.has(id)) return false;
    const name = this.state.corridors.get(id)!.name;
    this.run('Remove road corridor', () => {
      this.touch();
      const m = new Map(this.state.corridors);
      m.delete(id);
      this.state.corridors = m;
      this.state.corridorOrder = this.state.corridorOrder.filter((x) => x !== id);
      this.state.audit = [...this.state.audit.slice(-499), { at: nowIso(), action: 'Road corridor removed', note: name }];
    });
    return true;
  }

  /** Change surface view options (visibility of points, TIN, contours, ...). Does not change terrain data. */
  setSurfaceDisplay(
    id: string,
    patch: Partial<NonNullable<TerrainSurface['display']>>,
  ): TerrainSurface {
    return this.updateSurface(
      id,
      (s) => ({ ...s, display: { ...(s.display ?? {}), ...patch } }),
      'Change surface display',
    );
  }

  // ---- GIS layers ---------------------------------------------------------

  getGisLayer(id: string): GisLayer | undefined {
    return this.state.gisLayers.get(id);
  }

  getGisLayerByName(name: string): GisLayer | undefined {
    const lower = name.toLowerCase();
    for (const l of this.state.gisLayers.values()) {
      if (l.name.toLowerCase() === lower) return l;
    }
    return undefined;
  }

  orderedGisLayers(): GisLayer[] {
    const out: GisLayer[] = [];
    for (const id of this.state.gisLayerOrder) {
      const l = this.state.gisLayers.get(id);
      if (l) out.push(l);
    }
    for (const l of this.state.gisLayers.values()) {
      if (!this.state.gisLayerOrder.includes(l.id)) out.push(l);
    }
    return out;
  }

  /** Add a GIS layer. Coordinates are kept in the layer's own CRS and are not rescaled. */
  addGisLayer(init: GisLayerInit): GisLayer {
    const layer = createGisLayer(init);
    this.run('Add GIS layer', () => {
      this.touch();
      const m = new Map(this.state.gisLayers);
      m.set(layer.id, layer);
      this.state.gisLayers = m;
      this.state.gisLayerOrder = [...this.state.gisLayerOrder, layer.id];
      this.state.audit = [
        ...this.state.audit.slice(-499),
        {
          at: nowIso(),
          action: 'GIS layer added',
          note: `${layer.name}; CRS ${layer.crs ?? 'not set'}; ${layer.features.length} feature(s); coordinates not transformed`,
        },
      ];
    });
    return layer;
  }

  updateGisLayer(
    id: string,
    patch: Partial<Pick<GisLayer, 'name' | 'color' | 'lineWidth' | 'pointRadius' | 'opacity' | 'visible'>>,
  ): boolean {
    const layer = this.state.gisLayers.get(id);
    if (!layer) return false;
    this.run('Modify GIS layer', () => {
      this.touch();
      const next: GisLayer = {
        ...layer,
        ...patch,
        name: typeof patch.name === 'string' && patch.name.trim() ? patch.name.trim() : layer.name,
        opacity: patch.opacity !== undefined ? Math.max(0, Math.min(1, patch.opacity)) : layer.opacity,
        lineWidth: patch.lineWidth !== undefined ? Math.max(0.1, Math.min(20, patch.lineWidth)) : layer.lineWidth,
        pointRadius: patch.pointRadius !== undefined ? Math.max(0.5, Math.min(50, patch.pointRadius)) : layer.pointRadius,
        modifiedAt: nowIso(),
      };
      const m = new Map(this.state.gisLayers);
      m.set(id, next);
      this.state.gisLayers = m;
    });
    return true;
  }

  removeGisLayer(id: string): boolean {
    if (!this.state.gisLayers.has(id)) return false;
    this.run('Remove GIS layer', () => {
      this.touch();
      const m = new Map(this.state.gisLayers);
      m.delete(id);
      this.state.gisLayers = m;
      this.state.gisLayerOrder = this.state.gisLayerOrder.filter((x) => x !== id);
    });
    return true;
  }

  setSettings(patch: Partial<DrawingSettings>): void {
    this.state = {
      ...this.state,
      settings: {
        ...this.state.settings,
        ...patch,
        snapModes: { ...this.state.settings.snapModes, ...(patch.snapModes ?? {}) },
      },
    };
    this.emit();
  }

  setPavementHiddenLayers(ids: string[]): void {
    const next = [...new Set(ids.filter((x) => typeof x === 'string'))];
    const current = this.state.viewState.hiddenPavementLayers;
    const currentSet = new Set(current);
    if (next.length === currentSet.size && next.every((id) => currentSet.has(id))) return;
    this.state = {
      ...this.state,
      viewState: { hiddenPavementLayers: next },
      modifiedAt: nowIso(),
      dirty: true,
    };
    this.emit();
  }

  setBoq(items: BoqItem[]): void {
    const next = Array.isArray(items) ? items.map((item) => ({ ...item })) : [];
    const current = this.state.boq;
    const same =
      next.length === current.length &&
      next.every((item, index) => {
        const c = current[index];
        return (
          !!c &&
          c.id === item.id &&
          c.code === item.code &&
          c.category === item.category &&
          c.description === item.description &&
          c.unit === item.unit &&
          c.quantity === item.quantity &&
          c.source === item.source &&
          c.method === item.method &&
          (c.crs ?? null) === (item.crs ?? null)
        );
      });
    if (same) return;
    this.state = {
      ...this.state,
      boq: next,
      modifiedAt: nowIso(),
      dirty: true,
    };
    this.emit();
  }

  setCosting(costing: CostingState): void {
    const next = cloneCosting(costing);
    if (JSON.stringify(next) === JSON.stringify(this.state.costing)) return;
    this.touch();
    this.state = {
      ...this.state,
      costing: next,
      modifiedAt: nowIso(),
      dirty: true,
    };
    this.emit();
  }

  setPlanning(planning: PlanningState): void {
    const next = clonePlanning(planning);
    if (JSON.stringify(next) === JSON.stringify(this.state.planning)) return;
    this.touch();
    this.state = {
      ...this.state,
      planning: next,
      modifiedAt: nowIso(),
      dirty: true,
    };
    this.emit();
  }

  setProgress(progress: ProgressState): void {
    const next = cloneProgress(progress);
    if (JSON.stringify(next) === JSON.stringify(this.state.progress)) return;
    this.touch();
    this.state = {
      ...this.state,
      progress: next,
      modifiedAt: nowIso(),
      dirty: true,
    };
    this.emit();
  }

  // ---- Markup pins --------------------------------------------------------

  /** Add a numbered markup pin at a drawing point. */
  addMarkup(input: MarkupPinInput): MarkupPin {
    return this.run('Add markup pin', () => {
      if (!Number.isFinite(input.x) || !Number.isFinite(input.y)) throw new Error('Markup position is invalid.');
      const now = nowIso();
      const number = Math.max(0, ...this.state.markups.map((m) => m.number)) + 1;
      const pin: MarkupPin = {
        id: newId('markup'),
        number,
        x: input.x,
        y: input.y,
        title: cleanMarkupTitle(input.title, number),
        comment: cleanMarkupComment(input.comment),
        status: isMarkupStatus(input.status) ? input.status : 'open',
        photo: sanitizeMarkupPhoto(input.photo),
        createdAt: now,
        updatedAt: now,
      };
      this.touch();
      this.state.markups = [...this.state.markups, pin];
      return pin;
    });
  }

  /** Change a markup pin. The pin number never changes. */
  updateMarkup(id: string, patch: MarkupPinPatch): MarkupPin {
    const prev = this.state.markups.find((m) => m.id === id);
    if (!prev) throw new Error('Markup pin not found.');
    return this.run('Update markup pin', () => {
      const next: MarkupPin = { ...prev, updatedAt: nowIso() };
      if (patch.title !== undefined) next.title = cleanMarkupTitle(patch.title, prev.number);
      if (patch.comment !== undefined) next.comment = cleanMarkupComment(patch.comment);
      if (patch.status !== undefined && isMarkupStatus(patch.status)) next.status = patch.status;
      if (patch.photo !== undefined) next.photo = sanitizeMarkupPhoto(patch.photo);
      this.touch();
      this.state.markups = this.state.markups.map((m) => (m.id === id ? next : m));
      return next;
    });
  }

  removeMarkup(id: string): boolean {
    if (!this.state.markups.some((m) => m.id === id)) return false;
    this.run('Remove markup pin', () => {
      this.touch();
      this.state.markups = this.state.markups.filter((m) => m.id !== id);
    });
    return true;
  }

  /** True when a previously generated BOQ no longer matches the current design data. */
  isBoqStale(): boolean {
    const items = this.state.boq;
    if (items.length === 0) return false;
    const referenced = new Set<string>();
    for (const item of items) {
      const m = item.source.match(/^corridor:([^:]+)/);
      if (m) referenced.add(m[1]);
    }
    const currentIds = new Set(this.orderedCorridors().map((c) => c.id));
    if (referenced.size !== currentIds.size) return true;
    for (const id of referenced) if (!currentIds.has(id)) return true;
    return !reconcileBoq(this, items).ok;
  }

  // ---- Queries ------------------------------------------------------------

  entityList(): Entity[] {
    return Array.from(this.state.entities.values());
  }

  extent(): BBox {
    let b = { ...EMPTY_BBOX };
    for (const e of this.state.entities.values()) {
      const eb = geometryBBox(e.geometry);
      if (!Number.isFinite(eb.minX)) continue;
      b = {
        minX: Math.min(b.minX, eb.minX),
        minY: Math.min(b.minY, eb.minY),
        maxX: Math.max(b.maxX, eb.maxX),
        maxY: Math.max(b.maxY, eb.maxY),
      };
    }
    return b;
  }

  layerOf(e: Entity): Layer | undefined {
    return this.state.layers.get(e.layerId);
  }

  isEntityLocked(e: Entity): boolean {
    return !!this.state.layers.get(e.layerId)?.locked;
  }

  isEntityVisible(e: Entity): boolean {
    return this.state.layers.get(e.layerId)?.visible !== false;
  }

  unitsList(): LengthUnit[] {
    return LENGTH_UNITS;
  }
}

function cloneMarkup(m: MarkupPin): MarkupPin {
  return { ...m, photo: m.photo ? { ...m.photo } : null };
}
