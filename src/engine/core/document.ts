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
import { isLengthUnit, LENGTH_UNITS, type LengthUnit } from './units';
import { EMPTY_BBOX, geometryBBox, validateGeometry } from './geometry';
import { CrsError, coordinateWarnings, describeCrs, type CrsInfo } from './crs';
import { transformGeometryCrs } from './reproject';
import { createGisLayer, type GisLayer, type GisLayerInit } from './gis';
import {
  GEOREF_METHOD_LABELS,
  transformGeometryGeoref,
  type ControlPoint,
  type GeorefRecord,
} from './georef';
import { cloneSurface, type TerrainSurface } from './terrain';
import type { BBox } from './vec';

export interface AuditEntry {
  at: string;
  action: string;
  note?: string;
}

export interface DocState {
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
  createdAt?: string;
  modifiedAt?: string;
  audit?: AuditEntry[];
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
      audit: init.audit ? init.audit.slice(-500) : [],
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
      audit: [...s.audit],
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

  /** Change the drawing unit label. Coordinates are not rescaled. */
  setUnits(units: LengthUnit): void {
    if (!isLengthUnit(units)) throw new Error('Unknown unit.');
    if (units === this.state.units) return;
    this.run('Change drawing units', () => {
      this.touch();
      this.state.units = units;
      const m = new Map<string, Entity>();
      for (const [id, e] of this.state.entities) m.set(id, { ...e, units });
      this.state.entities = m;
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
    let newUnits: LengthUnit = this.state.units;
    if (target.kind === 'utm' && this.state.units !== 'm') {
      newUnits = 'm';
      notes.push(`Drawing units were set to "m" because ${target.code} coordinates are metres.`);
    }
    if (target.kind === 'geographic') {
      notes.push(
        `Coordinates are now longitude (X) and latitude (Y) in degrees (${target.code}). DISTANCE and AREA report geodesic metres; the drawing length unit "${newUnits}" is not used for coordinates.`,
      );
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
      this.state.crs = target.code;
      this.state.units = newUnits;
      this.state.audit = [
        ...this.state.audit.slice(-499),
        { at: nowIso(), action: 'CRS changed explicitly (reprojection)', note: `${source} -> ${target.code}; ${converted.length} object(s) transformed` },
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
    if (target.kind === 'utm' && this.state.units !== 'm') {
      newUnits = 'm';
      notes.push(`Drawing units were set to "m" because ${target.code} coordinates are metres.`);
    }
    if (target.kind === 'geographic') {
      notes.push(
        `Target CRS ${target.code} is geographic (degrees). DISTANCE and AREA now report geodesic metres; the drawing length unit "${newUnits}" is not used for coordinates.`,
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
