/**
 * DrawingEngine: the interactive CAD session controller.
 * It owns drawing tabs (sessions), view state, selection, snapping, pending
 * command prompts and the command lifecycle. It has no DOM dependency, so it
 * can be tested in Node and hosted by any UI (web, Tauri, Electron).
 */
import { DrawingDocument } from './core/document';
import type { AttributeRecord, AttributeRecordKind } from './core/document';
import {
  markupReviewReport,
  type MarkupPin,
  type MarkupPinInput,
  type MarkupPinPatch,
} from './core/markups';
import type { DrawingSettings, Entity, Layer } from './core/types';
import type { BBox, Vec2 } from './core/vec';
import { bboxCenter, dist } from './core/vec';
import { constrainPoint, type SnapResult } from './core/snap';
import { hitTest, selectInRect } from './core/selection';
import { EMPTY_BBOX, geometryBBox } from './core/geometry';
import { newId, nowIso } from './core/ids';
import { documentFromNative, parseNativeJson, serializeDocument } from './core/native';
import { exportDXF, importDXF, type DxfImportResult } from './core/dxf';
import { parseDxfAsync } from './core/dxfParseAsync';
import { entityIndexFor } from './core/entityIndex';
import { parseKml, parseShapefile, type GisFormatParseResult } from './core/gisFormats';
import { exportSVG } from './core/svg';
import { describeCrs, normalizeCrsCode } from './core/crs';
import {
  formatSurveyCsv,
  parseSurveyCsv,
  surveyGroups,
  surveyPointsFromEntities,
  type SurveyColumnMapping,
} from './core/survey';
import { exportGeoJson as serializeGisLayerGeoJson, gisCrsCompatibilityNote, parseGeoJson } from './core/gis';
import {
  createGeorefRecord,
  transformGeometryGeoref,
  type ControlPoint,
  type GeorefFitResult,
  type GeorefSource,
  type GeorefTransform,
} from './core/georef';
import { formatLength, VOLUME_UNIT, type LengthUnit } from './core/units';
import { loadGeoTiff } from './core/dem';
import { contourElevationError, exportContoursDxf, exportContoursGeoJson, generateContours, type ContourOptions } from './core/contours';
import { computeEarthwork, earthworkReport, type EarthworkOptions, type EarthworkResult } from './core/earthwork';
import { generateBoqWithReport, reconcileBoq, type BoqItem, type BoqReconciliation } from './core/boq';
import {
  applyRateFromLibrary,
  calculateCostSummary,
  deleteLibraryRate,
  recalculateEstimates,
  removeEstimate,
  saveLibraryRate,
  setDirectUnitRate,
  setEstimateComponents,
  updateCostSettings,
  updateEstimateMeta,
  validateCostSettings,
  type CostEstimateItem,
  type CostRate,
  type CostSettings,
  type CostSummary,
  type RateComponent,
} from './core/costing';
import {
  crossSectionsToCsv,
  profileToCsv,
  sampleCrossSections,
  sampleProfile,
  type CrossSectionResult,
  type ProfileResult,
} from './core/profile';
import { createSurfaceFromDem, createSurfaceFromSurveyPoints as buildSurfaceFromSurvey, rebuildSurface, surfaceSummary } from './core/surfaces';
import { indexSurface, tinBounds } from './core/tin';
import type { TerrainSurface } from './core/terrain';
import { alignmentLength, type Alignment, type AlignmentEntity, tangentEntity, createAlignment as createAlignmentObj, insertCircularCurve, insertEntrySpiral } from './core/alignment';
import { createVerticalProfile as createVerticalProfileObj, createGradeSegment, createVerticalCurve, extractExistingProfile, profileElevationAt, profileCompare, type VerticalProfile } from './core/vertical';
import { createCivilDesignCriteria, checkAlignmentCriteria, checkProfileCriteria, type CivilDesignCriteria } from './core/criteria';
import { createRoadAssembly, type RoadAssembly } from './core/assembly';
import { createCorridor, generateCorridor, isCorridorStale, type Corridor } from './core/corridor';
import { parseLandXml, serializeLandXml, type LandXmlImportResult } from './core/landxml';
import { aggregateResources, calculateCashFlow, calculateSchedule, type CashFlowResult, type ResourceAggregation, type ScheduleResult } from './core/planningCalc';
import { buildProgressSCurve, calculateProgressPerformance, type ProgressPerformance, type SCurveOptions, type SCurveResult } from './core/progressCalc';
import { createApprovedBaseline } from './core/progressBaseline';
import {
  appendProgressBaseline,
  deleteProgressRecord,
  saveProgressRecord,
  updateProgressForecastSettings,
  type ProgressRecordInput,
} from './core/progressState';
import { effectiveProgressMethod, isEacMethod, type EacMethod, type ProgressState } from './core/progress';
import { isIsoDate } from './core/planning';
import {
  deleteActualExpenditure,
  deleteActivity,
  deleteDependency,
  deletePaymentCertificate,
  deleteProductivity,
  deleteResourceAdjustment,
  deleteResourceDefinition,
  saveActualExpenditure,
  saveActivity,
  saveDependency,
  savePaymentCertificate,
  saveProductivity,
  saveResourceAdjustment,
  saveResourceDefinition,
  setResourceAvailability,
  updateCashFlowSettings,
  updateScheduleSettings,
} from './core/planningState';
import type {
  ActivityDependency,
  ActualExpenseRecord,
  CashFlowSettings,
  PaymentCertificate,
  PlanningActionResult,
  PlanningState,
  ProductivityAssumption,
  ResourceAdjustment,
  ResourceDefinition,
  WbsActivity,
} from './core/planning';
import { COMMANDS, findCommand, helpText } from './commands';
import { CommandCancelled } from './commands/types';
import type {
  CommandApi,
  CommandDef,
  EntityPromptResult,
  EntityPromptOptions,
  NumberPromptOptions,
  NumberPromptResult,
  PointPromptOptions,
  PointPromptResult,
  RubberSpec,
  StringPromptOptions,
} from './commands/types';
import { isPlainNumber, parsePointInput } from './commands/input';

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export interface ViewState {
  /** World point at the centre of the viewport. */
  center: Vec2;
  /** Pixels per drawing unit. */
  scale: number;
}

export interface Session {
  id: string;
  doc: DrawingDocument;
  view: ViewState;
  viewport: { width: number; height: number };
  selection: Set<string>;
  hoverId: string | null;
}

export interface EngineMessage {
  at: number;
  level: 'info' | 'warn' | 'error';
  text: string;
}

type Pending =
  | {
      kind: 'point';
      message: string;
      opts: PointPromptOptions;
      resolve: (r: PointPromptResult) => void;
      reject: (e: unknown) => void;
    }
  | {
      kind: 'number';
      message: string;
      opts: NumberPromptOptions;
      resolve: (r: NumberPromptResult) => void;
      reject: (e: unknown) => void;
    }
  | {
      kind: 'string';
      message: string;
      opts: StringPromptOptions;
      resolve: (s: string) => void;
      reject: (e: unknown) => void;
    }
  | {
      kind: 'entity';
      message: string;
      opts: EntityPromptOptions;
      resolve: (r: EntityPromptResult) => void;
      reject: (e: unknown) => void;
    }
  | {
      kind: 'selection';
      message: string;
      filter?: (e: Entity) => boolean;
      resolve: (list: Entity[]) => void;
      reject: (e: unknown) => void;
    };

interface DragState {
  startScreen: Vec2;
  start: Vec2;
  current: Vec2;
  shift: boolean;
  moved: boolean;
}

export class DrawingEngine {
  sessions: Session[] = [];
  activeSessionId: string | null = null;
  version = 0;
  messages: EngineMessage[] = [];
  inputHistory: string[] = [];
  activeCommandName: string | null = null;
  promptText = 'Command:';
  pending: Pending | null = null;
  cursorWorld: Vec2 | null = null;
  previewPoint: Vec2 | null = null;
  snap: SnapResult | null = null;
  selectionBox: { a: Vec2; b: Vec2; mode: 'window' | 'crossing' } | null = null;
  toolMode: 'pan' | null = null;
  /** True while the user must click a drawing point to place a markup pin. */
  markupPlacement = false;
  /** Drawing point picked for a new markup pin; the host UI opens the editor for it. */
  pendingMarkupPoint: Vec2 | null = null;
  lastFilletRadius = 0;
  lastChamferDist = 1;
  /** Non-destructive georeferencing preview transform for the active drawing (null = no preview). */
  georefPreview: GeorefTransform | null = null;
  /** Hook set by the host UI: opens the Georeferencing workspace. */
  openGeoref: (() => void) | null = null;
  /** Selected terrain surface id (for inspection/highlight in the views). Not a drawing selection. */
  selectedSurfaceId: string | null = null;
  /** Hook set by the host UI: opens the Survey and Terrain workspace. */
  openTerrain: (() => void) | null = null;

  private listeners = new Set<() => void>();
  private drag: DragState | null = null;
  private panning: { lastScreen: Vec2 } | null = null;
  private commandToken = 0;
  /** True when the running command set a selection that must stay after the command ends. */
  private selectionSetByCommand = false;

  // ---- Subscription -------------------------------------------------------

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  private notify(): void {
    this.version++;
    for (const fn of Array.from(this.listeners)) fn();
  }

  // ---- Session and document access ---------------------------------------

  get session(): Session {
    const s = this.sessions.find((x) => x.id === this.activeSessionId);
    if (!s) throw new Error('No active drawing.');
    return s;
  }

  get hasActiveSession(): boolean {
    return this.sessions.some((x) => x.id === this.activeSessionId);
  }

  get doc(): DrawingDocument {
    return this.session.doc;
  }

  /** Create a new empty drawing tab. */
  newDrawing(name?: string, projectId?: string | null): Session {
    const n = this.sessions.length + 1;
    const doc = new DrawingDocument({ name: name ?? `Drawing${n}`, projectId: projectId ?? null });
    const s = this.addSession(doc, true);
    this.log(`New drawing "${doc.state.name}" created.`);
    return s;
  }

  addSession(doc: DrawingDocument, activate = true): Session {
    const id = newId('tab');
    const session: Session = {
      id,
      doc,
      view: { center: { x: 0, y: 0 }, scale: 2 },
      viewport: this.sessions.length && this.activeSessionId ? { ...this.session.viewport } : { width: 1000, height: 700 },
      selection: new Set(),
      hoverId: null,
    };
    doc.subscribe(() => this.onDocChanged(id));
    this.sessions.push(session);
    if (activate) {
      this.activateSession(id);
    } else {
      this.notify();
    }
    return session;
  }

  private onDocChanged(sessionId: string): void {
    const s = this.sessions.find((x) => x.id === sessionId);
    if (!s) return;
    for (const id of Array.from(s.selection)) {
      if (!s.doc.state.entities.has(id)) s.selection.delete(id);
    }
    if (s.id === this.activeSessionId) this.notify();
  }

  /** Stop any running command on the current session and restore its document. */
  private abortRunningCommand(): void {
    if (this.pending) {
      const p = this.pending;
      this.pending = null;
      p.reject(new CommandCancelled());
    }
    const old = this.sessions.find((x) => x.id === this.activeSessionId);
    if (old && old.doc.inTransaction) old.doc.rollbackTransaction();
    this.commandToken++;
    this.activeCommandName = null;
    this.promptText = 'Command:';
    this.previewPoint = null;
    this.snap = null;
    this.cursorWorld = null;
    this.drag = null;
    this.panning = null;
    this.selectionBox = null;
    this.toolMode = null;
    this.markupPlacement = false;
    this.pendingMarkupPoint = null;
    this.georefPreview = null;
  }

  activateSession(id: string, notify = true): void {
    if (id === this.activeSessionId) return;
    if (!this.sessions.some((x) => x.id === id)) return;
    this.abortRunningCommand();
    this.georefPreview = null;
    this.activeSessionId = id;
    this.promptText = 'Command:';
    if (notify) this.notify();
  }

  closeSession(id: string): void {
    const idx = this.sessions.findIndex((x) => x.id === id);
    if (idx < 0) return;
    if (id === this.activeSessionId) this.abortRunningCommand();
    this.sessions.splice(idx, 1);
    if (id === this.activeSessionId) {
      this.activeSessionId = null;
      const next = this.sessions[Math.min(idx, this.sessions.length - 1)];
      if (next) {
        this.activeSessionId = next.id;
        this.promptText = 'Command:';
      }
    }
    this.notify();
  }

  /** On first start: create a drawing if nothing was restored. */
  ensureSession(): void {
    if (!this.sessions.length) this.newDrawing();
    else if (!this.activeSessionId) this.activateSession(this.sessions[0].id);
  }

  setViewport(sessionId: string, width: number, height: number): void {
    const s = this.sessions.find((x) => x.id === sessionId);
    if (!s) return;
    if (width > 0 && height > 0 && (s.viewport.width !== width || s.viewport.height !== height)) {
      s.viewport = { width, height };
    }
  }

  // ---- Messages -----------------------------------------------------------

  log(text: string, level: 'info' | 'warn' | 'error' = 'info'): void {
    this.messages = [...this.messages.slice(-299), { at: Date.now(), level, text }];
    this.notify();
  }

  clearMessages(): void {
    this.messages = [];
    this.notify();
  }

  // ---- View transforms ----------------------------------------------------

  worldToScreen(s: Session, p: Vec2): Vec2 {
    return {
      x: s.viewport.width / 2 + (p.x - s.view.center.x) * s.view.scale,
      y: s.viewport.height / 2 - (p.y - s.view.center.y) * s.view.scale,
    };
  }

  screenToWorld(s: Session, p: Vec2): Vec2 {
    return {
      x: s.view.center.x + (p.x - s.viewport.width / 2) / s.view.scale,
      y: s.view.center.y - (p.y - s.viewport.height / 2) / s.view.scale,
    };
  }

  private zoomAt(s: Session, screen: Vec2, factor: number): void {
    const before = this.screenToWorld(s, screen);
    s.view.scale = clamp(s.view.scale * factor, 1e-7, 1e9);
    const after = this.screenToWorld(s, screen);
    s.view.center = { x: s.view.center.x + (before.x - after.x), y: s.view.center.y + (before.y - after.y) };
  }

  zoomBy(factor: number): void {
    if (!this.hasActiveSession || !(factor > 0)) return;
    const s = this.session;
    this.zoomAt(s, { x: s.viewport.width / 2, y: s.viewport.height / 2 }, factor);
    this.refreshPreview();
    this.notify();
  }

  zoomExtents(): void {
    if (!this.hasActiveSession) return;
    this.fitViewToBBox(this.session, this.session.doc.extent(), true);
    this.refreshPreview();
    this.notify();
  }

  /** Fit the session view to a bounding box (used by zoomExtents and the georeferencing preview). */
  private fitViewToBBox(s: Session, b: BBox, resetWhenEmpty: boolean): void {
    if (!Number.isFinite(b.minX) || !Number.isFinite(b.minY)) {
      if (resetWhenEmpty) {
        s.view.center = { x: 0, y: 0 };
        s.view.scale = 2;
      }
      return;
    }
    const w = Math.max(b.maxX - b.minX, 1e-6);
    const h = Math.max(b.maxY - b.minY, 1e-6);
    const { width, height } = s.viewport;
    const scale = Math.min(width / (w * 1.15), height / (h * 1.15));
    s.view.center = bboxCenter(b);
    s.view.scale = clamp(Number.isFinite(scale) && scale > 0 ? scale : 2, 1e-6, 1e7);
  }

  // ---- Entity filters -----------------------------------------------------

  visibleEntities(s: Session = this.session): Entity[] {
    return s.doc.entityList().filter((e) => s.doc.isEntityVisible(e));
  }

  selectableEntities(s: Session = this.session, box?: BBox): Entity[] {
    const base = box
      ? entityIndexFor(s.doc).query(box.minX, box.minY, box.maxX, box.maxY)
      : s.doc.entityList();
    return base.filter((e) => s.doc.isEntityVisible(e) && !s.doc.isEntityLocked(e));
  }

  /** Selectable entities near a point (spatial index query with a tolerance box). */
  private entitiesNear(s: Session, p: Vec2, tol: number): Entity[] {
    return this.selectableEntities(s, {
      minX: p.x - tol,
      minY: p.y - tol,
      maxX: p.x + tol,
      maxY: p.y + tol,
    });
  }

  selectedEntities(): Entity[] {
    if (!this.hasActiveSession) return [];
    const s = this.session;
    const out: Entity[] = [];
    for (const id of s.selection) {
      const e = s.doc.getEntity(id);
      if (e) out.push(e);
    }
    return out;
  }

  // ---- Selection ----------------------------------------------------------

  setSelection(ids: string[]): void {
    if (!this.hasActiveSession) return;
    const s = this.session;
    s.selection.clear();
    for (const id of ids) if (s.doc.state.entities.has(id)) s.selection.add(id);
    this.notify();
  }

  clearSelection(): void {
    if (!this.hasActiveSession) return;
    if (this.session.selection.size) {
      this.session.selection.clear();
      this.notify();
    }
  }

  private toggleSelectionInternal(s: Session, id: string): void {
    if (s.selection.has(id)) s.selection.delete(id);
    else s.selection.add(id);
  }

  // ---- Pointer interaction ------------------------------------------------

  private computeConstrained(raw: Vec2, base: Vec2 | null): { point: Vec2; snap: SnapResult | null } {
    const s = this.session;
    const tol = 10 / s.view.scale;
    return constrainPoint(raw, base, this.visibleEntities(s), s.doc.state.settings, tol);
  }

  private refreshPreview(): void {
    if (!this.hasActiveSession || !this.cursorWorld) return;
    const p = this.pending;
    if (p?.kind === 'point') {
      const c = this.computeConstrained(this.cursorWorld, p.opts.base ?? null);
      this.previewPoint = c.point;
      this.snap = c.snap;
    } else {
      this.previewPoint = null;
      this.snap = null;
    }
  }

  pointerDown(screen: Vec2, shift: boolean): void {
    if (!this.hasActiveSession) return;
    const s = this.session;
    const world = this.screenToWorld(s, screen);
    this.cursorWorld = world;
    if (!this.pending && this.markupPlacement) {
      this.markupPlacement = false;
      this.pendingMarkupPoint = { x: world.x, y: world.y };
      this.notify();
      return;
    }
    if (!this.pending && this.toolMode === 'pan') {
      this.panning = { lastScreen: screen };
      return;
    }
    const p = this.pending;
    if (p?.kind === 'point') {
      const c = this.computeConstrained(world, p.opts.base ?? null);
      this.cursorWorld = world;
      this.resolvePending({ kind: 'point', point: c.point });
      return;
    }
    if (p?.kind === 'entity') {
      const tol = 8 / s.view.scale;
      const list = this.entitiesNear(s, world, tol).filter((e) => !p.opts.filter || p.opts.filter(e));
      const hit = hitTest(list, world, tol);
      if (hit) {
        this.resolvePending({ kind: 'entity', entity: hit, point: world });
        return;
      }
      this.log('No valid object found at that point. Try again.', 'warn');
      return;
    }
    this.drag = { startScreen: screen, start: world, current: world, shift, moved: false };
    this.selectionBox = null;
  }

  pointerMove(screen: Vec2): void {
    if (!this.hasActiveSession) return;
    const s = this.session;
    const world = this.screenToWorld(s, screen);
    this.cursorWorld = world;
    if (this.panning) {
      const dx = screen.x - this.panning.lastScreen.x;
      const dy = screen.y - this.panning.lastScreen.y;
      s.view.center = {
        x: s.view.center.x - dx / s.view.scale,
        y: s.view.center.y + dy / s.view.scale,
      };
      this.panning.lastScreen = screen;
      this.notify();
      return;
    }
    if (this.drag) {
      this.drag.current = world;
      if (dist(screen, this.drag.startScreen) > 4) this.drag.moved = true;
      if (this.drag.moved) {
        this.selectionBox = {
          a: this.drag.start,
          b: world,
          mode: world.x >= this.drag.start.x ? 'window' : 'crossing',
        };
      }
    }
    const p = this.pending;
    if (p?.kind === 'point') {
      const c = this.computeConstrained(world, p.opts.base ?? null);
      this.previewPoint = c.point;
      this.snap = c.snap;
      s.hoverId = null;
    } else if (p?.kind === 'entity' || p?.kind === 'selection') {
      const tol = 8 / s.view.scale;
      const list = this.selectableEntities(s).filter(
        (e) => p.kind !== 'entity' || !p.opts.filter || p.opts.filter(e),
      );
      const hit = hitTest(list, world, tol);
      s.hoverId = hit ? hit.id : null;
      this.previewPoint = null;
      this.snap = null;
    } else {
      this.snap = null;
      this.previewPoint = null;
      s.hoverId = null;
    }
    this.notify();
  }

  pointerUp(screen: Vec2, shift: boolean): void {
    if (!this.hasActiveSession) return;
    const s = this.session;
    if (this.panning) {
      this.panning = null;
      return;
    }
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    this.selectionBox = null;
    const p = this.pending;
    const world = this.screenToWorld(s, screen);
    const tol = 8 / s.view.scale;
    const queryBox: BBox = d.moved
      ? {
          minX: Math.min(d.start.x, world.x),
          minY: Math.min(d.start.y, world.y),
          maxX: Math.max(d.start.x, world.x),
          maxY: Math.max(d.start.y, world.y),
        }
      : { minX: world.x - tol, minY: world.y - tol, maxX: world.x + tol, maxY: world.y + tol };
    const baseList = this.selectableEntities(s, queryBox);
    const filter = p?.kind === 'selection' ? p.filter : undefined;
    const list = filter ? baseList.filter(filter) : baseList;

    if (!d.moved) {
      const hit = hitTest(list, world, tol);
      if (p?.kind === 'selection') {
        if (hit) this.toggleSelectionInternal(s, hit.id);
        this.notify();
        return;
      }
      if (shift) {
        if (hit) this.toggleSelectionInternal(s, hit.id);
      } else if (hit) {
        s.selection.clear();
        s.selection.add(hit.id);
      } else {
        s.selection.clear();
      }
      this.notify();
      return;
    }

    const mode: 'window' | 'crossing' = world.x >= d.start.x ? 'window' : 'crossing';
    const found = selectInRect(list, d.start, world, mode);
    if (p?.kind === 'selection') {
      for (const e of found) s.selection.add(e.id);
      this.log(`${found.length} object(s) selected. Press Enter to confirm.`);
    } else if (shift) {
      for (const e of found) s.selection.add(e.id);
      this.log(`${found.length} object(s) selected (${mode}).`);
    } else {
      s.selection.clear();
      for (const e of found) s.selection.add(e.id);
      this.log(`${found.length} object(s) selected (${mode}).`);
    }
    this.notify();
    if (!p) this.refreshHover(world);
  }

  /** Start a pan drag (middle mouse button or pan tool). */
  beginPan(screen: Vec2): void {
    if (!this.hasActiveSession) return;
    this.panning = { lastScreen: screen };
  }

  pointerLeave(): void {
    if (!this.hasActiveSession) return;
    this.cursorWorld = null;
    this.previewPoint = null;
    this.snap = null;
    this.session.hoverId = null;
    if (!this.drag && !this.panning) this.notify();
  }

  private refreshHover(world: Vec2): void {
    const s = this.session;
    const hit = hitTest(this.entitiesNear(s, world, 8 / s.view.scale), world, 8 / s.view.scale);
    s.hoverId = hit ? hit.id : null;
  }

  wheel(screen: Vec2, deltaY: number): void {
    if (!this.hasActiveSession) return;
    const s = this.session;
    const factor = Math.exp(-deltaY * 0.0015);
    const beforeWorld = this.cursorWorld;
    this.zoomAt(s, screen, factor);
    this.cursorWorld = beforeWorld;
    if (this.cursorWorld) this.refreshPreview();
    this.notify();
  }

  handleEscape(): void {
    if (!this.hasActiveSession) return;
    if (this.pending) {
      const p = this.pending;
      this.pending = null;
      this.previewPoint = null;
      this.snap = null;
      this.drag = null;
      this.selectionBox = null;
      this.promptText = this.activeCommandName ? this.promptText : 'Command:';
      p.reject(new CommandCancelled());
      return;
    }
    if (this.markupPlacement || this.pendingMarkupPoint) {
      this.markupPlacement = false;
      this.pendingMarkupPoint = null;
      this.log('Markup placement canceled.');
      this.notify();
      return;
    }
    if (this.toolMode) {
      this.toolMode = null;
      this.log('Pan mode off.');
      this.notify();
      return;
    }
    if (this.activeCommandName) {
      // Command is running but not waiting for input: cancel it.
      this.commandToken++;
      const s = this.session;
      if (s.doc.inTransaction) s.doc.rollbackTransaction();
      this.activeCommandName = null;
      this.promptText = 'Command:';
      this.notify();
      return;
    }
    if (this.session.selection.size) {
      this.session.selection.clear();
      this.notify();
    }
    this.drag = null;
    this.selectionBox = null;
  }

  handleEnter(): void {
    if (!this.hasActiveSession) return;
    if (this.pending) {
      this.submitInput('');
      return;
    }
    if (this.toolMode) {
      this.toolMode = null;
      this.notify();
      return;
    }
    if (this.session.selection.size) this.clearSelection();
  }

  eraseSelection(): void {
    if (!this.hasActiveSession || this.activeCommandName) return;
    const s = this.session;
    const ids = Array.from(s.selection);
    if (!ids.length) return;
    const removed = s.doc.removeEntities(ids);
    s.selection.clear();
    this.log(`Erased ${removed} object(s).`);
    this.notify();
  }

  // ---- Prompt plumbing ----------------------------------------------------

  private resolvePending(value: unknown): void {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    this.previewPoint = null;
    this.snap = null;
    if (this.hasActiveSession) this.session.hoverId = null;
    this.promptText = this.activeCommandName ? '' : 'Command:';
    (p.resolve as (v: unknown) => void)(value);
    this.notify();
  }

  private requestPoint(message: string, opts: PointPromptOptions): Promise<PointPromptResult> {
    return new Promise<PointPromptResult>((resolve, reject) => {
      if (!this.hasActiveSession) {
        reject(new CommandCancelled());
        return;
      }
      this.pending = { kind: 'point', message, opts, resolve, reject };
      this.promptText = message;
      this.refreshPreview();
      this.notify();
    });
  }

  private requestNumber(message: string, opts: NumberPromptOptions): Promise<NumberPromptResult> {
    return new Promise<NumberPromptResult>((resolve, reject) => {
      if (!this.hasActiveSession) {
        reject(new CommandCancelled());
        return;
      }
      this.pending = { kind: 'number', message, opts, resolve, reject };
      this.promptText = message;
      this.previewPoint = null;
      this.snap = null;
      this.notify();
    });
  }

  private requestString(message: string, opts: StringPromptOptions): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      if (!this.hasActiveSession) {
        reject(new CommandCancelled());
        return;
      }
      this.pending = { kind: 'string', message, opts, resolve, reject };
      this.promptText = message;
      this.notify();
    });
  }

  private requestEntity(message: string, opts: EntityPromptOptions): Promise<EntityPromptResult> {
    return new Promise<EntityPromptResult>((resolve, reject) => {
      if (!this.hasActiveSession) {
        reject(new CommandCancelled());
        return;
      }
      this.pending = { kind: 'entity', message, opts, resolve, reject };
      this.promptText = message;
      this.previewPoint = null;
      this.snap = null;
      this.notify();
    });
  }

  private requestSelection(message: string, filter?: (e: Entity) => boolean): Promise<Entity[]> {
    if (!this.hasActiveSession) return Promise.reject(new CommandCancelled());
    const existing = this.selectedEntities().filter((e) => !filter || filter(e));
    if (existing.length > 0) {
      this.log(`${existing.length} object(s) found in the current selection.`);
      return Promise.resolve(existing);
    }
    return new Promise<Entity[]>((resolve, reject) => {
      this.pending = { kind: 'selection', message, filter, resolve, reject };
      this.promptText = message;
      this.previewPoint = null;
      this.snap = null;
      this.notify();
    });
  }

  // ---- Command line input -------------------------------------------------

  submitInput(raw: string): void {
    const text = raw.trim();
    if (text) {
      this.inputHistory = [...this.inputHistory.filter((t, i, arr) => !(i === arr.length - 1 && t === text)), text].slice(-100);
    }
    if (!this.hasActiveSession) return;
    const p = this.pending;
    if (p) {
      const keywords = p.kind === 'point' || p.kind === 'number' ? (p.opts.keywords ?? []) : [];
      if (text) {
        const lower = text.toLowerCase();
        const kw = keywords.find(
          (k) => k.toLowerCase() === lower || (/^[a-z]+$/.test(lower) && k.toLowerCase().startsWith(lower)),
        );
        if (kw) {
          this.resolvePending({ kind: 'keyword', keyword: kw.toLowerCase() });
          return;
        }
      }
      switch (p.kind) {
        case 'point': {
          if (!text) {
            if (p.opts.allowEnter === false) {
              this.log('A point is required. Type coordinates or pick a point.', 'warn');
              return;
            }
            this.resolvePending({ kind: 'enter' });
            return;
          }
          if (p.opts.acceptNumber && isPlainNumber(text)) {
            this.resolvePending({ kind: 'number', value: Number.parseFloat(text) });
            return;
          }
          const pt = parsePointInput(text, p.opts.base ?? null);
          if (!pt) {
            this.log('Invalid point. Use x,y  @dx,dy  @dist<angle  #x,y', 'error');
            return;
          }
          this.resolvePending({ kind: 'point', point: pt });
          return;
        }
        case 'number': {
          if (!text) {
            if (p.opts.default !== undefined) {
              this.resolvePending({ kind: 'number', value: p.opts.default });
              return;
            }
            this.resolvePending({ kind: 'enter' });
            return;
          }
          const v = Number.parseFloat(text);
          if (!Number.isFinite(v)) {
            this.log('Invalid number.', 'error');
            return;
          }
          if (p.opts.min !== undefined && v < p.opts.min) {
            this.log(`Value must be at least ${p.opts.min}.`, 'error');
            return;
          }
          if (p.opts.max !== undefined && v > p.opts.max) {
            this.log(`Value must be at most ${p.opts.max}.`, 'error');
            return;
          }
          this.resolvePending({ kind: 'number', value: v });
          return;
        }
        case 'string': {
          if (!text && p.opts.default !== undefined) {
            this.resolvePending(p.opts.default);
            return;
          }
          this.resolvePending(text);
          return;
        }
        case 'entity': {
          if (!text) {
            this.resolvePending({ kind: 'enter' });
            return;
          }
          this.log('Pick an object in the drawing, or press Enter to finish.', 'warn');
          return;
        }
        case 'selection': {
          const list = this.selectedEntities().filter((e) => !p.filter || p.filter(e));
          this.resolvePending(list);
          return;
        }
      }
    }
    if (!text) {
      if (this.toolMode) {
        this.toolMode = null;
        this.notify();
      }
      return;
    }
    void this.startCommand(text);
  }

  // ---- Command lifecycle --------------------------------------------------

  get commandActive(): boolean {
    return this.activeCommandName !== null;
  }

  private makeApi(token: number): CommandApi {
    const guard = () => {
      if (token !== this.commandToken) throw new CommandCancelled();
    };
    return {
      doc: this.doc,
      log: (message, level) => this.log(message, level ?? 'info'),
      promptPoint: (message, opts = {}) => {
        guard();
        return this.requestPoint(message, opts);
      },
      promptNumber: (message, opts = {}) => {
        guard();
        return this.requestNumber(message, opts);
      },
      promptString: (message, opts = {}) => {
        guard();
        return this.requestString(message, opts);
      },
      promptEntity: (message, opts = {}) => {
        guard();
        return this.requestEntity(message, opts);
      },
      promptSelection: (message, filter) => {
        guard();
        return this.requestSelection(message, filter);
      },
      zoomExtents: () => {
        guard();
        this.zoomExtents();
      },
      zoomBy: (factor) => {
        guard();
        this.zoomBy(factor);
      },
      setSelection: (ids) => {
        guard();
        this.setSelection(ids);
        this.selectionSetByCommand = true;
      },
      enablePanMode: () => {
        guard();
        this.toolMode = 'pan';
        this.notify();
      },
      getLastFilletRadius: () => this.lastFilletRadius,
      setLastFilletRadius: (v) => {
        this.lastFilletRadius = v;
      },
      getLastChamfer: () => this.lastChamferDist,
      setLastChamfer: (v) => {
        this.lastChamferDist = v;
      },
      openGeoref: () => {
        guard();
        if (this.openGeoref) this.openGeoref();
        else this.log('The Georeferencing workspace is not available in this host.', 'warn');
      },
      openTerrain: () => {
        guard();
        if (this.openTerrain) this.openTerrain();
        else this.log('The Survey and Terrain workspace is not available in this host.', 'warn');
      },
      openCivil: () => {
        guard();
        if (this.openCivil) this.openCivil();
        else this.log('The Civil design workspace is not available in this host.', 'warn');
      },
      openProgress: () => {
        guard();
        if (this.openProgress) this.openProgress();
        else this.log('The Progress and EVM workspace is not available in this host.', 'warn');
      },
      alignments: () => this.alignments(),
      profiles: () => this.profiles(),
      surfaces: () => this.surfaces(),
      criteria: () => this.criteria(),
      assemblies: () => this.assemblies(),
      corridors: () => this.corridors(),
      createAssembly: (name, partial) => { guard(); return this.createAssembly(name, partial ?? {}); },
      createCorridor: (name, partial) => { guard(); return this.createCorridor(name, partial ?? {}); },
      deleteAssembly: (id) => { guard(); return this.deleteAssembly(id); },
      deleteCorridor: (id) => { guard(); return this.deleteCorridor(id); },
      generateCorridor: (id) => { guard(); return this.generateCorridor(id); },
      insertCircularCurve: (alignmentId, junctionIndex, radius) => { guard(); return this.insertCircularCurve(alignmentId, junctionIndex, radius); },
      insertSpiralAtJunction: (alignmentId, junctionIndex) => { guard(); return this.insertSpiralAtJunction(alignmentId, junctionIndex); },
      addGradeToProfile: (profileId, startStation, startElevation, endStation, gradePercent) => { guard(); return this.addGradeToProfile(profileId, startStation, startElevation, endStation, gradePercent); },
      addVerticalCurveToProfile: (profileId, pviStation, pviElevation, incomingGradePercent, outgoingGradePercent, length) => { guard(); return this.addVerticalCurveToProfile(profileId, pviStation, pviElevation, incomingGradePercent, outgoingGradePercent, length); },
      extractExistingProfile: (alignmentId, surfaceId, interval, name) => { guard(); return this.extractExistingProfile(alignmentId, surfaceId, interval, name); },
      createCriteria: (name, partial) => { guard(); return this.createCriteria(name, partial ?? {}); },
      checkAlignmentCriteria: (alignmentId, criteriaId) => { guard(); return this.checkAlignmentCriteria(alignmentId, criteriaId); },
      checkProfileCriteria: (profileId, criteriaId) => { guard(); return this.checkProfileCriteria(profileId, criteriaId); },
      createAlignmentFromPoints: (name, points) => {
        guard();
        return this.createAlignmentFromPoints(name, points);
      },
      createVerticalProfileForAlignment: (name, alignmentId) => {
        guard();
        return this.createVerticalProfileForAlignment(name, alignmentId);
      },
      deleteAlignment: (id) => {
        guard();
        return this.deleteAlignment(id);
      },
      deleteProfile: (id) => {
        guard();
        return this.deleteProfile(id);
      },
      createSurfaceFromSurveyPoints: (name, options) => {
        guard();
        return this.createSurfaceFromSurveyPoints(name, options);
      },
      rebuildSurface: (id) => {
        guard();
        return this.rebuildSurfaceById(id);
      },
      deleteSurface: (id) => {
        guard();
        return this.deleteSurface(id);
      },
      generateSurfaceContours: (id, options) => {
        guard();
        return this.generateSurfaceContours(id, options);
      },
      computeEarthworkSurfaces: (existingId, proposedId, options) => {
        guard();
        return this.computeEarthworkSurfaces(existingId, proposedId, options);
      },
      sampleSurfaceProfile: (id, alignment, interval) => {
        guard();
        return this.sampleSurfaceProfile(id, alignment, interval);
      },
      sampleSurfaceSections: (id, alignment, stations, offsets) => {
        guard();
        return this.sampleSurfaceSections(id, alignment, stations, offsets);
      },
      querySurfaceElevation: (x, y, surfaceId) => {
        guard();
        return this.querySurfaceElevation(x, y, surfaceId);
      },
    };
  }

  async startCommand(input: string): Promise<void> {
    const name = input.trim().split(/\s+/)[0] ?? '';
    if (!name) return;
    if (!this.hasActiveSession) return;
    if (this.activeCommandName || this.pending) {
      this.log('Finish or cancel the active command first (Esc).', 'warn');
      return;
    }
    if (name.toUpperCase() === 'HELP') {
      for (const line of helpText()) this.log(line);
      return;
    }
    const def: CommandDef | undefined = findCommand(name);
    if (!def) {
      this.log(`Unknown command "${name}". Type HELP for the command list.`, 'error');
      return;
    }
    if (this.toolMode) this.toolMode = null;
    const s = this.session;
    const doc = s.doc;
    const token = ++this.commandToken;
    this.activeCommandName = def.name;
    this.selectionSetByCommand = false;
    this.promptText = `${def.name}:`;
    const useTx = !def.managesHistory;
    if (useTx) doc.beginTransaction(def.name);
    const api = this.makeApi(token);
    this.notify();
    try {
      await def.run(api);
      if (token !== this.commandToken) return;
      if (useTx) doc.commitTransaction();
    } catch (err) {
      if (token !== this.commandToken) return;
      if (useTx) doc.rollbackTransaction();
      if (err instanceof CommandCancelled) this.log(`${def.name} cancelled.`, 'warn');
      else this.log(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      if (token === this.commandToken) {
        this.pending = null;
        this.activeCommandName = null;
        this.promptText = 'Command:';
        this.previewPoint = null;
        this.snap = null;
        if (this.hasActiveSession && !this.selectionSetByCommand) this.session.selection.clear();
        this.notify();
      }
    }
  }

  // ---- Direct document actions (layers, units, properties) ----------------

  runAction(label: string, fn: (doc: DrawingDocument) => void): boolean {
    if (!this.hasActiveSession) return false;
    if (this.activeCommandName) {
      this.log('Finish or cancel the active command first (Esc).', 'warn');
      return false;
    }
    const doc = this.doc;
    doc.beginTransaction(label);
    try {
      fn(doc);
      doc.commitTransaction();
      this.notify();
      return true;
    } catch (err) {
      doc.rollbackTransaction();
      this.log(err instanceof Error ? err.message : String(err), 'error');
      return false;
    }
  }

  undo(): void {
    if (!this.hasActiveSession || this.activeCommandName) return;
    const label = this.doc.undoLabel;
    if (this.doc.undo()) this.log(`Undo${label ? `: ${label}` : ''}.`);
    else this.log('Nothing to undo.', 'warn');
  }

  redo(): void {
    if (!this.hasActiveSession || this.activeCommandName) return;
    const label = this.doc.redoLabel;
    if (this.doc.redo()) this.log(`Redo${label ? `: ${label}` : ''}.`);
    else this.log('Nothing to redo.', 'warn');
  }

  // ---- Coordinate reference system ----------------------------------------

  /**
   * Explicitly assign a CRS to a drawing that has none. Coordinates are not changed.
   * A CRS is never assigned automatically, and an existing CRS is never replaced silently.
   */
  assignCrs(codeInput: string): boolean {
    if (!this.hasActiveSession) return false;
    if (this.activeCommandName) {
      this.log('Finish or cancel the active command first (Esc).', 'warn');
      return false;
    }
    const current = this.doc.state.crs;
    if (current !== null) {
      this.log(
        `Drawing already has CRS ${current}. A CRS is never replaced silently: use the CRS dialog or the CRS command to reproject explicitly.`,
        'error',
      );
      return false;
    }
    let info;
    try {
      info = describeCrs(normalizeCrsCode(codeInput));
    } catch (err) {
      this.log(err instanceof Error ? err.message : String(err), 'error');
      return false;
    }
    const ok = this.runAction('Assign CRS', (d) => d.setCrs(info.code));
    if (!ok) return false;
    this.log(
      `CRS ${info.code} (${info.name}) assigned explicitly to "${this.doc.state.name}". Coordinates were not changed; no transformation was applied.`,
    );
    return true;
  }

  /**
   * Explicitly reproject the active drawing to another CRS.
   * Requires an existing CRS; warns when source and destination CRS differ.
   */
  reprojectTo(codeInput: string): { ok: boolean; changed: boolean } {
    if (!this.hasActiveSession) return { ok: false, changed: false };
    if (this.activeCommandName) {
      this.log('Finish or cancel the active command first (Esc).', 'warn');
      return { ok: false, changed: false };
    }
    const current = this.doc.state.crs;
    if (!current) {
      this.log(
        'Drawing has no CRS. Assign a CRS explicitly first (File > Drawing CRS). No CRS was assumed.',
        'error',
      );
      return { ok: false, changed: false };
    }
    let info;
    try {
      info = describeCrs(normalizeCrsCode(codeInput));
    } catch (err) {
      this.log(err instanceof Error ? err.message : String(err), 'error');
      return { ok: false, changed: false };
    }
    if (info.code === current) {
      this.log(`Drawing already uses ${current}. Nothing to transform.`, 'warn');
      return { ok: true, changed: false };
    }
    const outcome = this.doc.reproject(info.code);
    if (!outcome.ok) {
      this.log(outcome.error ?? 'Reprojection failed.', 'error');
      return { ok: false, changed: false };
    }
    for (const w of outcome.warnings) this.log(w, 'warn');
    for (const n of outcome.notes) this.log(n);
    this.log(
      `Reprojected ${outcome.transformed} object(s) from ${current} to ${info.code}. The action is in the undo history (Ctrl+Z).`,
    );
    this.zoomExtents();
    return { ok: true, changed: outcome.changed };
  }

  // ---- Georeferencing workspace (control points -> target CRS) --------------

  /**
   * Interactive point pick for the Georeferencing workspace. No command runs; the next click or
   * typed coordinate resolves the promise. Returns null when cancelled (Esc / Enter) or refused.
   */
  pickPoint(message: string): Promise<Vec2 | null> {
    if (!this.hasActiveSession) return Promise.resolve(null);
    if (this.activeCommandName || this.pending) {
      this.log('Finish or cancel the active command first (Esc) before picking a control point.', 'warn');
      return Promise.resolve(null);
    }
    this.toolMode = null;
    return this.requestPoint(message, { allowEnter: true }).then(
      (r) => (r.kind === 'point' ? r.point : null),
      () => null,
    );
  }

  /**
   * Apply a fitted georef result to the active drawing. The drawing CRS is changed explicitly to the
   * target CRS, the transformation is recorded in the audit trail and the action is one undo step.
   */
  applyGeoreferencing(fit: GeorefFitResult, points: ControlPoint[], source: GeorefSource): { ok: boolean; transformed: number } {
    if (!this.hasActiveSession) return { ok: false, transformed: 0 };
    if (this.activeCommandName) {
      this.log('Finish or cancel the active command first (Esc).', 'warn');
      return { ok: false, transformed: 0 };
    }
    if (!fit.ok || !fit.transform) {
      this.log('Georeferencing was not applied because the fit is not valid.', 'error');
      return { ok: false, transformed: 0 };
    }
    const doc = this.doc;
    const target = fit.targetInfo?.code ?? '';
    const record = createGeorefRecord(fit, points, target, source, doc.state.crs, 0);
    const outcome = doc.applyGeoref(record);
    if (!outcome.ok) {
      this.log(outcome.error ?? 'Georeferencing failed.', 'error');
      return { ok: false, transformed: 0 };
    }
    for (const w of outcome.warnings) this.log(w, 'warn');
    for (const n of outcome.notes) this.log(n);
    this.log(
      `Georeferenced ${outcome.transformed} object(s) with ${fit.method} (${points.length} control point(s)); target CRS ${target}; RMS ${fit.rms === null ? 'not defined (no redundancy)' : `${fit.rms.toPrecision(6)} ${fit.targetInfo?.kind === 'geographic' ? '°' : 'm'} (dof ${fit.dof})`}. The action is in the undo history (Ctrl+Z).`,
    );
    this.georefPreview = null;
    this.zoomExtents();
    return { ok: true, transformed: outcome.transformed };
  }

  /** Un-apply the applied georeferencing with its exact inverse and restore the previous CRS. */
  revertGeoreferencing(): { ok: boolean; transformed: number } {
    if (!this.hasActiveSession) return { ok: false, transformed: 0 };
    if (this.activeCommandName) {
      this.log('Finish or cancel the active command first (Esc).', 'warn');
      return { ok: false, transformed: 0 };
    }
    const outcome = this.doc.revertGeoref();
    if (!outcome.ok) {
      this.log(outcome.error ?? 'Revert failed.', 'error');
      return { ok: false, transformed: 0 };
    }
    for (const w of outcome.warnings) this.log(w, 'warn');
    for (const n of outcome.notes) this.log(n);
    this.log(`Georeferencing reverted: ${outcome.transformed} object(s) transformed with the inverse; previous CRS restored. Undo (Ctrl+Z) is also available.`);
    this.georefPreview = null;
    this.zoomExtents();
    return { ok: true, transformed: outcome.transformed };
  }

  /**
   * Set or clear the non-destructive georeferencing preview (ghost drawn by the renderer).
   * When a transform is set, the view is fitted to the drawing extent and the preview extent.
   */
  setGeorefPreview(transform: GeorefTransform | null): void {
    if (!this.hasActiveSession) return;
    this.georefPreview = transform;
    if (transform) {
      const s = this.session;
      const doc = s.doc;
      let box: BBox = { ...EMPTY_BBOX };
      let has = false;
      const add = (b: BBox) => {
        if (!Number.isFinite(b.minX) || !Number.isFinite(b.minY)) return;
        box = has
          ? { minX: Math.min(box.minX, b.minX), minY: Math.min(box.minY, b.minY), maxX: Math.max(box.maxX, b.maxX), maxY: Math.max(box.maxY, b.maxY) }
          : { ...b };
        has = true;
      };
      // Fit the view to the transformed ghost so the preview is visible where it lands.
      for (const e of doc.entityList()) {
        if (!doc.isEntityVisible(e)) continue;
        try {
          add(geometryBBox(transformGeometryGeoref(e.geometry, transform).geometry));
        } catch {
          // Objects that cannot be previewed are skipped in the preview only; Apply reports them.
        }
      }
      if (!has) add(doc.extent());
      if (has) this.fitViewToBBox(s, box, false);
    }
    this.refreshPreview();
    this.notify();
  }

  // ---- Survey data (Phase 5C) --------------------------------------------

  /** Survey point groups in the active drawing (grouped by code). */
  surveyGroups(): { group: string; count: number; ids: string[] }[] {
    if (!this.hasActiveSession) return [];
    return surveyGroups(this.doc.entityList());
  }

  /** Number of survey point entities in the active drawing. */
  surveyPointCount(): number {
    if (!this.hasActiveSession) return 0;
    return surveyPointsFromEntities(this.doc.entityList()).length;
  }

  /**
   * Import survey points from CSV into the active drawing as point entities.
   * No CRS is assigned here. If the drawing has a CRS, coordinates are range-checked.
   */
  importSurveyCsv(
    text: string,
    fileName: string,
    mapping?: SurveyColumnMapping,
  ): { ok: boolean; imported: number; errors: string[]; warnings: string[] } {
    if (!this.hasActiveSession) {
      return { ok: false, imported: 0, errors: ['No drawing is open.'], warnings: [] };
    }
    const doc = this.doc;
    let res;
    try {
      res = parseSurveyCsv(text, { mapping, crs: doc.state.crs });
    } catch (err) {
      const msg = `Survey import failed: ${err instanceof Error ? err.message : String(err)}`;
      this.log(msg, 'error');
      return { ok: false, imported: 0, errors: [msg], warnings: [] };
    }
    const errors = [...res.errors];
    const warnings = [...res.warnings];
    if (!doc.state.crs) {
      warnings.push(
        'Drawing has no CRS. Survey coordinates were imported as local coordinates; no CRS was assigned. Assign a CRS explicitly if the data is georeferenced.',
      );
    }
    if (res.units && res.units !== doc.state.units) {
      warnings.push(
        `Unit check: the survey CSV header states units "${res.units}" but the drawing uses "${doc.state.units}". Coordinates were imported as-is and were not converted (units are labels only). Change the drawing units or check areas and volumes.`,
      );
    }
    for (const w of warnings.slice(0, 25)) this.log(w, 'warn');
    if (warnings.length > 25) this.log(`${warnings.length - 25} more warning(s) were not shown.`, 'warn');
    for (const e of errors.slice(0, 25)) this.log(e, 'error');
    if (errors.length > 25) this.log(`${errors.length - 25} more error(s) were not shown.`, 'error');

    if (!res.points.length) {
      this.log('Survey import: no points were imported.', 'error');
      return { ok: false, imported: 0, errors, warnings };
    }

    const baseName = fileName.replace(/\.[^.]+$/, '') || 'Survey points';
    let imported = 0;
    doc.beginTransaction('Import survey CSV');
    try {
      let layer = doc.getLayerByName('Survey points');
      if (!layer) {
        layer = doc.addLayer({ name: 'Survey points', color: '#ffd166' });
      }
      const now = nowIso();
      for (const pt of res.points) {
        doc.addEntity(
          {
            kind: 'point',
            x: pt.easting,
            y: pt.northing,
            ...(pt.elevation !== null ? { z: pt.elevation } : {}),
          },
          {
            layerId: layer.id,
            properties: {
              survey: true,
              pointNo: pt.pointNo,
              code: pt.code,
              description: pt.description,
              elevation: pt.elevation,
              group: pt.code || 'Unassigned',
              sourceFile: baseName,
            },
            source: { file: fileName, format: 'CSV survey', importedAt: now },
          },
        );
        imported++;
      }
      doc.commitTransaction();
    } catch (err) {
      doc.rollbackTransaction();
      const msg = `Survey import failed: ${err instanceof Error ? err.message : String(err)}`;
      this.log(msg, 'error');
      return { ok: false, imported: 0, errors: [...errors, msg], warnings };
    }
    this.zoomExtents();
    this.log(
      `Survey import "${fileName}": ${imported} point(s) added on layer "Survey points"${res.duplicates.length ? `, ${res.duplicates.length} duplicate row(s) skipped` : ''}. CRS ${doc.state.crs ?? 'not set'}.`,
    );
    return { ok: true, imported, errors, warnings };
  }

  /** Import captures exported by the field capture app. */
  importFieldCaptures(
    text: string,
    fileName: string,
    options?: { overwrite?: boolean },
  ): { ok: boolean; progressImported: number; surveyImported: number; attributeImported: number; conflicts: number; errors: string[]; warnings: string[] } {
    if (!this.hasActiveSession) {
      return { ok: false, progressImported: 0, surveyImported: 0, attributeImported: 0, conflicts: 0, errors: ['No drawing is open.'], warnings: [] };
    }
    const doc = this.doc;
    let parsed: any;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      const msg = `Field capture import failed: ${err instanceof Error ? err.message : String(err)}`;
      this.log(msg, 'error');
      return { ok: false, progressImported: 0, surveyImported: 0, attributeImported: 0, conflicts: 0, errors: [msg], warnings: [] };
    }
    const captures = Array.isArray(parsed?.captures) ? parsed.captures : [];
    if (!captures.length) {
      const msg = 'Field capture import: no captures found.';
      this.log(msg, 'error');
      return { ok: false, progressImported: 0, surveyImported: 0, attributeImported: 0, conflicts: 0, errors: [msg], warnings: [] };
    }
    const errors: string[] = [];
    const warnings: string[] = [];
    let progressImported = 0;
    let surveyImported = 0;
    let attributeImported = 0;
    let conflicts = 0;
    doc.beginTransaction('Import field captures');
    try {
      let layer: any = null;
      const now = nowIso();
      for (const c of captures) {
        if (c?.type === 'progress') {
          const activityId = String(c.activityId ?? '');
          const reportingDate = String(c.reportingDate ?? '');
          const captureId = typeof c.id === 'string' ? c.id : null;
          const byId = captureId ? this.doc.state.progress.records.find((r) => r.id === captureId) : null;
          if (byId) {
            this.deleteProgressRecord(byId.id);
            const res = this.saveProgressRecord({
              id: captureId!,
              activityId,
              reportingDate,
              percentComplete: Number(c.percentComplete ?? 0),
              actualStartDate: c.actualStartDate ?? null,
              actualFinishDate: c.actualFinishDate ?? null,
              notes: String(c.notes ?? ''),
            });
            if (res.ok) progressImported++;
            else errors.push(res.error ?? 'Progress record failed');
            continue;
          }
          const byKey = this.doc.state.progress.records.find(
            (r) => r.activityId === activityId && r.reportingDate === reportingDate,
          );
          if (byKey && !options?.overwrite) {
            conflicts++;
            warnings.push(`Progress record for ${activityId} on ${reportingDate} already exists; skipped.`);
            continue;
          }
          if (byKey && options?.overwrite) {
            this.deleteProgressRecord(byKey.id);
            conflicts++;
          }
          const res = this.saveProgressRecord({
            ...(captureId ? { id: captureId } : {}),
            activityId,
            reportingDate,
            percentComplete: Number(c.percentComplete ?? 0),
            actualStartDate: c.actualStartDate ?? null,
            actualFinishDate: c.actualFinishDate ?? null,
            notes: String(c.notes ?? ''),
          });
          if (res.ok) progressImported++;
          else errors.push(res.error ?? 'Progress record failed');
        } else if (c?.type === 'attribute') {
          const kind = (['takeoff', 'socioeconomic', 'incident'].includes(c.kind) ? c.kind : 'takeoff') as AttributeRecordKind;
          const data = typeof c.data === 'object' && c.data ? c.data : {};
          const captureId = typeof c.id === 'string' ? c.id : null;
          const byId = captureId ? doc.state.attributeRecords.find((r) => r.id === captureId) : null;
          if (byId) {
            // Update existing record in place.
            doc.state.attributeRecords = doc.state.attributeRecords.map((r) =>
              r.id === byId.id
                ? { ...r, kind, data: { ...data }, location: Number.isFinite(c.x) && Number.isFinite(c.y) ? { x: Number(c.x), y: Number(c.y) } : r.location }
                : r,
            );
            attributeImported++;
            continue;
          }
          const byKey = doc.state.attributeRecords.find(
            (r) => r.kind === kind && JSON.stringify(r.data) === JSON.stringify(data),
          );
          if (byKey && !options?.overwrite) {
            conflicts++;
            warnings.push(`Attribute record (${kind}) already exists; skipped.`);
            continue;
          }
          if (byKey && options?.overwrite) {
            doc.state.attributeRecords = doc.state.attributeRecords.filter((r) => r.id !== byKey.id);
            conflicts++;
          }
          const rec = this.addAttributeRecord(
            kind,
            data,
            Number.isFinite(c.x) && Number.isFinite(c.y) ? { x: Number(c.x), y: Number(c.y) } : null,
          );
          if (captureId && rec) {
            doc.state.attributeRecords = doc.state.attributeRecords.map((r) =>
              r.id === rec.id ? { ...r, id: captureId } : r,
            );
            rec.id = captureId;
          }
          if (rec) attributeImported++;
          else errors.push(`Attribute capture ${c.id ?? ''}: failed.`);
        } else if (c?.type === 'survey') {
          if (!layer) {
            layer = doc.getLayerByName('Survey points');
            if (!layer) layer = doc.addLayer({ name: 'Survey points', color: '#ffd166' });
          }
          if (!Number.isFinite(c.x) || !Number.isFinite(c.y)) {
            errors.push(`Survey capture ${c.id ?? ''}: missing coordinates.`);
            continue;
          }
          const captureId = typeof c.id === 'string' ? c.id : null;
          const existingSurvey = captureId
            ? Array.from(doc.state.entities.values()).find(
                (e) => e.layerId === layer.id && e.type === 'point' && e.properties?.captureId === captureId,
              )
            : null;
          if (existingSurvey) {
            // Update existing point in place.
            const updated = {
              ...existingSurvey,
              geometry: { kind: 'point', x: Number(c.x), y: Number(c.y), ...(Number.isFinite(c.z) ? { z: Number(c.z) } : {}) },
              properties: {
                ...existingSurvey.properties,
                pointNo: String(c.pointId ?? ''),
                description: String(c.notes ?? ''),
                elevation: Number.isFinite(c.z) ? Number(c.z) : null,
              },
              modifiedAt: now,
            };
            const m = new Map(doc.state.entities);
            m.set(existingSurvey.id, updated as any);
            doc.state.entities = m;
            surveyImported++;
            continue;
          }
          doc.addEntity(
            {
              kind: 'point',
              x: Number(c.x),
              y: Number(c.y),
              ...(Number.isFinite(c.z) ? { z: Number(c.z) } : {}),
            },
            {
              layerId: layer.id,
              properties: {
                survey: true,
                pointNo: String(c.pointId ?? ''),
                captureId: captureId,
                code: '',
                description: String(c.notes ?? ''),
                elevation: Number.isFinite(c.z) ? Number(c.z) : null,
                group: 'Field capture',
                sourceFile: fileName,
              },
              source: { file: fileName, format: 'Field capture', importedAt: now },
            },
          );
          surveyImported++;
        } else {
          warnings.push(`Unknown capture type: ${String(c?.type)}`);
        }
      }
      doc.commitTransaction();
    } catch (err) {
      doc.rollbackTransaction();
      const msg = err instanceof Error ? err.message : String(err);
      this.log(msg, 'error');
      return { ok: false, progressImported, surveyImported, attributeImported, conflicts, errors: [...errors, msg], warnings };
    }
    this.zoomExtents();
    this.log(
      `Field capture import "${fileName}": ${progressImported} progress record(s), ${surveyImported} survey point(s), ${attributeImported} attribute record(s).`,
    );
    return { ok: true, progressImported, surveyImported, attributeImported, conflicts, errors, warnings };
  }

  /** Add an attribute data collection record to the active drawing. */
  addAttributeRecord(kind: AttributeRecordKind, data: Record<string, string>, location?: { x: number; y: number } | null): AttributeRecord | null {
    if (!this.hasActiveSession) return null;
    const record: AttributeRecord = {
      id: newId('attr'),
      kind,
      createdAt: nowIso(),
      data: { ...data },
      location: location ?? null,
    };
    this.runAction(`Add ${kind} record`, (d) => {
      d.state.attributeRecords = [...d.state.attributeRecords, record];
    });
    return record;
  }

  /** Remove an attribute data collection record by id. */
  removeAttributeRecord(id: string): void {
    if (!this.hasActiveSession) return;
    this.runAction('Remove attribute record', (d) => {
      d.state.attributeRecords = d.state.attributeRecords.filter((r) => r.id !== id);
    });
  }

  /** Export attribute records as CSV. */
  exportAttributeCsv(kind?: AttributeRecordKind): { ok: boolean; text: string; count: number } {
    if (!this.hasActiveSession) return { ok: false, text: '', count: 0 };
    const records = kind ? this.doc.state.attributeRecords.filter((r) => r.kind === kind) : this.doc.state.attributeRecords;
    if (!records.length) return { ok: false, text: '', count: 0 };
    const keys = Array.from(new Set(records.flatMap((r) => Object.keys(r.data))));
    const header = ['Kind', 'CreatedAt', ...keys];
    const rows = records.map((r) => [
      r.kind,
      r.createdAt,
      ...keys.map((k) => r.data[k] ?? ''),
    ]);
    const escape = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const text = [header, ...rows].map((row) => row.map((v) => escape(String(v))).join(',')).join('\n');
    return { ok: true, text, count: records.length };
  }

  /** List attribute data collection records, optionally filtered by kind. */
  attributeRecords(kind?: AttributeRecordKind): AttributeRecord[] {
    if (!this.hasActiveSession) return [];
    return kind ? this.doc.state.attributeRecords.filter((r) => r.kind === kind) : [...this.doc.state.attributeRecords];
  }

  // ---- Markup pins --------------------------------------------------------

  /** Enter markup placement mode. The next click on the drawing sets pendingMarkupPoint. */
  beginMarkupPlacement(): void {
    if (!this.hasActiveSession) return;
    if (this.activeCommandName) {
      this.log('Finish or cancel the active command first (Esc).', 'warn');
      return;
    }
    this.toolMode = null;
    this.markupPlacement = true;
    this.pendingMarkupPoint = null;
    this.log('Markup pin: click a drawing point to place the pin. Esc cancels.');
    this.notify();
  }

  clearPendingMarkup(): void {
    if (!this.pendingMarkupPoint) return;
    this.pendingMarkupPoint = null;
    this.notify();
  }

  /** List markup pins of the active drawing, ordered by number. */
  markups(): MarkupPin[] {
    if (!this.hasActiveSession) return [];
    return [...this.doc.state.markups].sort((a, b) => a.number - b.number);
  }

  addMarkup(input: MarkupPinInput): MarkupPin | null {
    if (!this.hasActiveSession) return null;
    let pin: MarkupPin | null = null;
    const ok = this.runAction('Add markup pin', (d) => {
      pin = d.addMarkup(input);
    });
    const added = pin as MarkupPin | null;
    if (!ok || !added) return null;
    this.log(`Markup pin #${added.number} added.`);
    return added;
  }

  updateMarkup(id: string, patch: MarkupPinPatch): MarkupPin | null {
    if (!this.hasActiveSession) return null;
    let pin: MarkupPin | null = null;
    const ok = this.runAction('Update markup pin', (d) => {
      pin = d.updateMarkup(id, patch);
    });
    const updated = pin as MarkupPin | null;
    if (!ok || !updated) return null;
    this.log(`Markup pin #${updated.number} updated.`);
    return updated;
  }

  removeMarkup(id: string): boolean {
    if (!this.hasActiveSession) return false;
    const pin = this.doc.state.markups.find((m) => m.id === id);
    if (!pin) return false;
    const ok = this.runAction('Remove markup pin', (d) => {
      d.removeMarkup(id);
    });
    if (ok) this.log(`Markup pin #${pin.number} removed.`);
    return ok;
  }

  /** Export the markup review report for the active drawing as plain text. */
  exportMarkupReport(): { ok: boolean; text: string; count: number } {
    if (!this.hasActiveSession) return { ok: false, text: '', count: 0 };
    const pins = this.doc.state.markups;
    if (!pins.length) return { ok: false, text: '', count: 0 };
    const text = markupReviewReport(pins, this.doc.state.name).join('\n');
    return { ok: true, text, count: pins.length };
  }

  /** Export survey point entities of the active drawing as CSV. */
  exportSurveyCsv(): { ok: boolean; text: string; count: number } {
    if (!this.hasActiveSession) return { ok: false, text: '', count: 0 };
    const points = surveyPointsFromEntities(this.doc.entityList());
    return { ok: points.length > 0, text: formatSurveyCsv(points), count: points.length };
  }

  // ---- Survey and Terrain (Phase 6) ---------------------------------------

  /** Select a surface for inspection and highlight in the 2D and 3D views. */
  selectSurface(id: string | null): void {
    if (!this.hasActiveSession) return;
    this.selectedSurfaceId = id && this.doc.state.surfaces.has(id) ? id : null;
    this.notify();
  }

  /** Ordered list of surfaces in the active drawing. */
  surfaces(): TerrainSurface[] {
    return this.hasActiveSession ? this.doc.orderedSurfaces() : [];
  }

  /** Create a TIN surface from the survey point entities of the active drawing. */
  createSurfaceFromSurveyPoints(
    name: string,
    options: { autoBoundary?: boolean; crs?: string | null } = {},
  ): { ok: boolean; surface?: TerrainSurface; error?: string } {
    if (!this.hasActiveSession) return { ok: false, error: 'No drawing is open.' };
    const doc = this.doc;
    const survey = surveyPointsFromEntities(doc.entityList());
    if (survey.length < 3) {
      const msg = `A surface needs at least three survey points with elevations; found ${survey.length}. Import survey points (File > Import survey CSV) or enter points with elevations first.`;
      this.log(msg, 'error');
      return { ok: false, error: msg };
    }
    let surface: TerrainSurface;
    try {
      surface = buildSurfaceFromSurvey(survey, {
        name: name.trim() || `Surface ${doc.state.surfaces.size + 1}`,
        crs: options.crs ?? doc.state.crs,
        units: doc.state.units,
        autoBoundary: options.autoBoundary ?? true,
        source: `Survey points (${survey.length})`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(msg, 'error');
      return { ok: false, error: msg };
    }
    try {
      const added = doc.addSurface(surface, 'Create surface from survey points');
      this.selectedSurfaceId = added.id;
      this.notify();
      for (const w of added.validation.warnings) this.log(`Surface "${added.name}": ${w}`, 'warn');
      for (const e of added.validation.errors) this.log(`Surface "${added.name}": ${e}`, 'error');
      for (const e of added.validation.constraintErrors) this.log(`Surface "${added.name}": ${e}`, 'error');
      this.log(
        `Surface "${added.name}" created: ${added.points.length} points, ${added.triangles.length} triangles, CRS ${added.crs ?? 'not set'}, validation ${added.validation.ok ? 'passed' : 'has errors'}.`,
      );
      return { ok: true, surface: added };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(msg, 'error');
      return { ok: false, error: msg };
    }
  }

  /** Import a GeoTIFF DEM and convert its valid samples into a terrain surface. */
  async importDem(
    buffer: ArrayBuffer,
    fileName: string,
    options: { name?: string; maxPoints?: number } = {},
  ): Promise<{ ok: boolean; surface?: TerrainSurface; error?: string; warnings: string[] }> {
    if (!this.hasActiveSession) return { ok: false, error: 'No drawing is open.', warnings: [] };
    if (this.activeCommandName) {
      const error = 'Finish or cancel the active command first (Esc).';
      this.log(error, 'warn');
      return { ok: false, error, warnings: [] };
    }
    const doc = this.doc;
    const loaded = await loadGeoTiff(buffer, fileName);
    for (const w of loaded.warnings) this.log(w, 'warn');
    if (!loaded.ok || !loaded.dem) {
      const msg = loaded.error ?? 'DEM import failed.';
      this.log(`DEM import "${fileName}": ${msg}`, 'error');
      return { ok: false, error: msg, warnings: loaded.warnings };
    }
    const dem = loaded.dem;
    const surface = createSurfaceFromDem(dem, {
      name: options.name?.trim() || fileName.replace(/\.[^.]+$/, '') || 'DEM surface',
      crs: doc.state.crs ?? dem.crs,
      units: doc.state.units,
      maxPoints: options.maxPoints ?? 10000,
    });
    if (dem.crs && doc.state.crs && dem.crs !== doc.state.crs) {
      const w = `DEM CRS ${dem.crs} differs from the drawing CRS ${doc.state.crs}. Samples were placed with the DEM coordinates; set matching CRS or reproject the raster before comparing the DEM with drawing data.`;
      surface.validation.warnings.push(w);
      this.log(w, 'warn');
    } else if (dem.crs && !doc.state.crs) {
      const w = `Drawing has no CRS. DEM CRS ${dem.crs} was recorded on the surface; no CRS was assigned to the drawing.`;
      this.log(w, 'warn');
    }
    try {
      const added = doc.addSurface(surface, 'Import GeoTIFF DEM');
      this.selectedSurfaceId = added.id;
      this.notify();
      for (const w of added.validation.warnings) this.log(`Surface "${added.name}": ${w}`, 'warn');
      for (const e of added.validation.errors) this.log(`Surface "${added.name}": ${e}`, 'error');
      this.log(
        `DEM "${fileName}" imported: ${dem.width}×${dem.height} pixels, resolution ${dem.resolutionX}×${dem.resolutionY}, CRS ${dem.crs ?? 'not set'}, NoData ${dem.nodata ?? 'none'}, valid pixels ${dem.validPixels}. Surface "${added.name}": ${added.points.length} samples, ${added.triangles.length} triangles.`,
      );
      return { ok: true, surface: added, warnings: loaded.warnings };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(msg, 'error');
      return { ok: false, error: msg, warnings: loaded.warnings };
    }
  }

  /** Remove a surface (undoable). */
  deleteSurface(id: string): boolean {
    if (!this.hasActiveSession || this.activeCommandName) return false;
    const name = this.doc.state.surfaces.get(id)?.name;
    const ok = this.doc.removeSurface(id);
    if (ok) {
      if (this.selectedSurfaceId === id) this.selectedSurfaceId = null;
      this.log(`Surface removed${name ? `: "${name}"` : ''}. Undo (Ctrl+Z) restores it.`);
      this.notify();
    }
    return ok;
  }

  // ---- Civil design (Phase 7) --------------------------------------------

  selectedAlignmentId: string | null = null;
  openCivil: (() => void) | null = null;
  openProgress: (() => void) | null = null;

  alignments(): Alignment[] {
    return this.hasActiveSession ? this.doc.orderedAlignments() : [];
  }

    profiles(): VerticalProfile[] {
    return this.hasActiveSession ? this.doc.orderedProfiles() : [];
  }


  insertCircularCurve(alignmentId: string, junctionIndex: number, radius: number): { ok: boolean; alignment?: Alignment; error?: string } {
    if (!this.hasActiveSession) return { ok: false, error: 'No drawing is open.' };
    const alignment = this.doc.getAlignment(alignmentId);
    if (!alignment) return { ok: false, error: 'Alignment not found.' };
    const res = insertCircularCurve(alignment, junctionIndex, radius);
    if (!res.ok || !res.alignment) return { ok: false, error: res.error ?? 'Circular curve insertion failed.' };
    try {
      const updated = this.doc.updateAlignment(alignmentId, () => res.alignment!, 'Insert circular curve');
      this.selectedAlignmentId = updated.id;
      this.notify();
      for (const e of updated.validation.errors) this.log(`Alignment "${updated.name}": ${e}`, 'error');
      for (const w of updated.validation.warnings) this.log(`Alignment "${updated.name}": ${w}`, 'warn');
      this.log(`Circular curve inserted in "${updated.name}".`);
      return { ok: true, alignment: updated };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(msg, 'error');
      return { ok: false, error: msg };
    }
  }

  insertSpiralAtJunction(alignmentId: string, junctionIndex: number): { ok: boolean; alignment?: Alignment; error?: string } {
    if (!this.hasActiveSession) return { ok: false, error: 'No drawing is open.' };
    const alignment = this.doc.getAlignment(alignmentId);
    if (!alignment) return { ok: false, error: 'Alignment not found.' };
    const res = insertEntrySpiral(alignment, junctionIndex);
    if (!res.ok || !res.alignment) return { ok: false, error: res.error ?? 'Spiral insertion failed.' };
    try {
      const updated = this.doc.updateAlignment(alignmentId, () => res.alignment!, 'Insert spiral');
      this.selectedAlignmentId = updated.id;
      this.notify();
      for (const e of updated.validation.errors) this.log(`Alignment "${updated.name}": ${e}`, 'error');
      for (const w of updated.validation.warnings) this.log(`Alignment "${updated.name}": ${w}`, 'warn');
      this.log(`Spiral inserted in "${updated.name}".`);
      return { ok: true, alignment: updated };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(msg, 'error');
      return { ok: false, error: msg };
    }
  }

  createAlignmentFromPoints(name: string, points: Vec2[]): { ok: boolean; alignment?: Alignment; error?: string } {
    if (!this.hasActiveSession) return { ok: false, error: 'No drawing is open.' };

    if (!points || points.length < 2) return { ok: false, error: 'An alignment needs at least two points.' };
    const entities: AlignmentEntity[] = [];
    let i = 0;
    for (let k = 0; k < points.length - 1; k++) {
      entities.push(tangentEntity(`t${++i}`, points[k], points[k + 1]));
    }
    const alignment = createAlignmentObj(newId('aln'), name.trim() || `Alignment ${this.doc.state.alignments.size + 1}`, entities, {
      crs: this.doc.state.crs,
      units: this.doc.state.units,
    });
    try {
      const added = this.doc.addAlignment(alignment, 'Create alignment');
      this.selectedAlignmentId = added.id;
      this.notify();
      for (const e of added.validation.errors) this.log(`Alignment "${added.name}": ${e}`, 'error');
      for (const w of added.validation.warnings) this.log(`Alignment "${added.name}": ${w}`, 'warn');
      this.log(`Alignment "${added.name}" created: ${added.entities.length} entity(s), length ${formatLength(alignmentLength(added), added.units)}, validation ${added.validation.ok ? 'passed' : 'has errors'}.`);
      return { ok: true, alignment: added };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(msg, 'error');
      return { ok: false, error: msg };
    }
  }

  createVerticalProfileForAlignment(name: string, alignmentId: string): { ok: boolean; profile?: VerticalProfile; error?: string } {
    if (!this.hasActiveSession) return { ok: false, error: 'No drawing is open.' };
    const alignment = this.doc.getAlignment(alignmentId);
    if (!alignment) return { ok: false, error: 'Alignment not found.' };
    const profile = createVerticalProfileObj(newId('vp'), name.trim() || `Profile ${this.doc.state.profiles.size + 1}`, alignment.id, alignment.units ?? this.doc.state.units);
    try {
      const added = this.doc.addProfile(profile, 'Create vertical profile');
      this.notify();
      this.log(`Vertical profile "${added.name}" created for alignment "${alignment.name}".`);
      return { ok: true, profile: added };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(msg, 'error');
      return { ok: false, error: msg };
    }
  }

  addGradeToProfile(profileId: string, startStation: number, startElevation: number, endStation: number, gradePercent: number): { ok: boolean; profile?: VerticalProfile; error?: string } {
    if (!this.hasActiveSession) return { ok: false, error: 'No drawing is open.' };
    const profile = this.doc.getProfile(profileId);
    if (!profile) return { ok: false, error: 'Profile not found.' };
    const grade = createGradeSegment(`g${profile.grades.length + 1}`, startStation, startElevation, endStation, gradePercent);
    try {
      const updated = this.doc.updateProfile(profileId, (p) => { p.grades = [...p.grades, grade]; return p; }, 'Add grade segment');
      this.notify();
      return { ok: true, profile: updated };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(msg, 'error');
      return { ok: false, error: msg };
    }
  }

  addVerticalCurveToProfile(profileId: string, pviStation: number, pviElevation: number, incomingGradePercent: number, outgoingGradePercent: number, length: number): { ok: boolean; profile?: VerticalProfile; error?: string } {
    if (!this.hasActiveSession) return { ok: false, error: 'No drawing is open.' };
    const profile = this.doc.getProfile(profileId);
    if (!profile) return { ok: false, error: 'Profile not found.' };
    const curve = createVerticalCurve(`v${profile.curves.length + 1}`, pviStation, pviElevation, incomingGradePercent, outgoingGradePercent, length);
    try {
      const updated = this.doc.updateProfile(profileId, (p) => { p.curves = [...p.curves, curve]; return p; }, 'Add vertical curve');
      this.notify();
      return { ok: true, profile: updated };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(msg, 'error');
      return { ok: false, error: msg };
    }
  }

  extractExistingProfile(alignmentId: string, surfaceId: string, interval: number, name?: string): { ok: boolean; profile?: VerticalProfile; error?: string } {
    if (!this.hasActiveSession) return { ok: false, error: 'No drawing is open.' };
    const alignment = this.doc.getAlignment(alignmentId);
    if (!alignment) return { ok: false, error: 'Alignment not found.' };
    const surface = this.doc.getSurface(surfaceId);
    if (!surface) return { ok: false, error: 'Surface not found.' };
    if (!(Number.isFinite(interval) && interval >= 1e-6)) return { ok: false, error: 'Sampling interval must be at least 0.000001.' };
    try {
      const profile = extractExistingProfile(newId('vp'), name?.trim() || `Existing ground ${this.doc.state.profiles.size + 1}`, alignment, surface, interval);
      const added = this.doc.addProfile(profile, 'Extract existing ground profile');
      this.notify();
      this.log(`Existing ground profile "${added.name}" extracted from "${surface.name}".`);
      return { ok: true, profile: added };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(msg, 'error');
      return { ok: false, error: msg };
    }
  }

  criteria(): CivilDesignCriteria[] {
    return this.hasActiveSession ? this.doc.orderedCriteria() : [];
  }

  assemblies(): RoadAssembly[] {
    return this.hasActiveSession ? this.doc.orderedAssemblies() : [];
  }

  corridors(): Corridor[] {
    return this.hasActiveSession ? this.doc.orderedCorridors() : [];
  }

  createAssembly(name: string, partial?: Partial<RoadAssembly>): { ok: boolean; assembly?: RoadAssembly; error?: string } {
    if (!this.hasActiveSession) return { ok: false, error: 'No drawing is open.' };
    const a = createRoadAssembly(newId('asm'), name.trim() || `Assembly ${this.doc.state.assemblies.size + 1}`, partial ?? {});
    try {
      const added = this.doc.addAssembly(a, 'Create road assembly');
      this.notify();
      for (const e of added.validation.errors) this.log(`Assembly "${added.name}": ${e}`, 'error');
      for (const w of added.validation.warnings) this.log(`Assembly "${added.name}": ${w}`, 'warn');
      return { ok: true, assembly: added };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(msg, 'error');
      return { ok: false, error: msg };
    }
  }

  createCorridor(name: string, partial?: Partial<Corridor>): { ok: boolean; corridor?: Corridor; error?: string } {
    if (!this.hasActiveSession) return { ok: false, error: 'No drawing is open.' };
    const c = createCorridor(newId('cor'), name.trim() || `Corridor ${this.doc.state.corridors.size + 1}`, partial ?? {});
    try {
      const added = this.doc.addCorridor(c, 'Create road corridor');
      this.notify();
      for (const e of added.validation.errors) this.log(`Corridor "${added.name}": ${e}`, 'error');
      for (const w of added.validation.warnings) this.log(`Corridor "${added.name}": ${w}`, 'warn');
      return { ok: true, corridor: added };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(msg, 'error');
      return { ok: false, error: msg };
    }
  }

  deleteAssembly(id: string): boolean {
    if (!this.hasActiveSession) return false;
    const ok = this.doc.removeAssembly(id);
    if (ok) this.notify();
    return ok;
  }

  deleteCorridor(id: string): boolean {
    if (!this.hasActiveSession) return false;
    const ok = this.doc.removeCorridor(id);
    if (ok) this.notify();
    return ok;
  }

  generateCorridor(corridorId: string): { ok: boolean; corridor?: Corridor; error?: string } {
    if (!this.hasActiveSession) return { ok: false, error: 'No drawing is open.' };
    const corridor = this.doc.getCorridor(corridorId);
    if (!corridor) return { ok: false, error: 'Corridor not found.' };
    const alignment = corridor.alignmentId ? this.doc.getAlignment(corridor.alignmentId) ?? null : null;
    const profile = corridor.profileId ? this.doc.getProfile(corridor.profileId) ?? null : null;
    const surface = corridor.existingSurfaceId ? this.doc.getSurface(corridor.existingSurfaceId) ?? null : null;
    const assembly = corridor.assemblyId ? this.doc.getAssembly(corridor.assemblyId) ?? null : null;
    try {
      const updated = generateCorridor(corridor, alignment, profile, surface, assembly);
      const saved = this.doc.updateCorridor(corridorId, () => updated, 'Generate corridor');
      this.notify();
      for (const e of saved.validation.errors) this.log(`Corridor "${saved.name}": ${e}`, 'error');
      for (const w of saved.validation.warnings) this.log(`Corridor "${saved.name}": ${w}`, 'warn');
      const volUnit = VOLUME_UNIT[saved.units];
      this.log(`Corridor "${saved.name}": ${saved.sections.length} section(s), status ${saved.status}${saved.earthwork ? `, cut ${saved.earthwork.cutVolume?.toFixed(3) ?? 'n/a'} ${volUnit}, fill ${saved.earthwork.fillVolume?.toFixed(3) ?? 'n/a'} ${volUnit}` : ''}.`);
      return { ok: true, corridor: saved };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(msg, 'error');
      return { ok: false, error: msg };
    }
  }

  createCriteria(name: string, partial: Partial<CivilDesignCriteria> = {}): { ok: boolean; criteria?: CivilDesignCriteria; error?: string } {
    if (!this.hasActiveSession) return { ok: false, error: 'No drawing is open.' };
    const c = createCivilDesignCriteria(newId('crit'), name.trim() || `Criteria ${this.doc.state.criteria.size + 1}`, partial);
    try {
      const added = this.doc.addCriteria(c, 'Create design criteria');
      this.notify();
      return { ok: true, criteria: added };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(msg, 'error');
      return { ok: false, error: msg };
    }
  }

  checkAlignmentCriteria(alignmentId: string, criteriaId?: string): { ok: boolean; results: ReturnType<typeof checkAlignmentCriteria>; error?: string } {
    if (!this.hasActiveSession) return { ok: false, results: [], error: 'No drawing is open.' };
    const alignment = this.doc.getAlignment(alignmentId);
    if (!alignment) return { ok: false, results: [], error: 'Alignment not found.' };
    const criteria = criteriaId ? this.doc.getCriteria(criteriaId) : this.doc.orderedCriteria()[0];
    if (!criteria) return { ok: false, results: [], error: 'No design criteria available.' };
    const results = checkAlignmentCriteria(alignment, criteria);
    for (const r of results) this.log(`${alignment.name}: ${r.rule} ${r.status} (expected ${r.expected}, actual ${r.actual})${r.entityId ? ` [${r.entityId}]` : ''}.`, r.status === 'fail' ? 'error' : r.status === 'warning' ? 'warn' : 'info');
    return { ok: true, results };
  }

  checkProfileCriteria(profileId: string, criteriaId?: string): { ok: boolean; results: ReturnType<typeof checkProfileCriteria>; error?: string } {
    if (!this.hasActiveSession) return { ok: false, results: [], error: 'No drawing is open.' };
    const profile = this.doc.getProfile(profileId);
    if (!profile) return { ok: false, results: [], error: 'Profile not found.' };
    const criteria = criteriaId ? this.doc.getCriteria(criteriaId) : this.doc.orderedCriteria()[0];
    if (!criteria) return { ok: false, results: [], error: 'No design criteria available.' };
    const results = checkProfileCriteria(profile, criteria);
    for (const r of results) this.log(`${profile.name}: ${r.rule} ${r.status} (expected ${r.expected}, actual ${r.actual}).`, r.status === 'fail' ? 'error' : r.status === 'warning' ? 'warn' : 'info');
    return { ok: true, results };
  }

  deleteAlignment(id: string): boolean {
    if (!this.hasActiveSession) return false;
    const name = this.doc.state.alignments.get(id)?.name;
    const ok = this.doc.removeAlignment(id);
    if (ok) {
      if (this.selectedAlignmentId === id) this.selectedAlignmentId = null;
      this.log(`Alignment removed${name ? `: "${name}"` : ''}. Undo (Ctrl+Z) restores it.`);
      this.notify();
    }
    return ok;
  }

  deleteProfile(id: string): boolean {
    if (!this.hasActiveSession) return false;
    const name = this.doc.state.profiles.get(id)?.name;
    const ok = this.doc.removeProfile(id);
    if (ok) {
      this.log(`Vertical profile removed${name ? `: "${name}"` : ''}. Undo (Ctrl+Z) restores it.`);
      this.notify();
    }
    return ok;
  }

  /** Rebuild the TIN and validation of a surface. */
  rebuildSurfaceById(id: string): { ok: boolean; surface?: TerrainSurface; error?: string } {
    if (!this.hasActiveSession) return { ok: false, error: 'No drawing is open.' };
    if (!this.doc.state.surfaces.has(id)) return { ok: false, error: 'Surface not found.' };
    try {
      const updated = this.runActionCapture('Rebuild surface TIN', () => this.doc.updateSurface(id, (s) => rebuildSurface(s), 'Rebuild surface TIN'));
      if (!updated) return { ok: false, error: 'Rebuild failed.' };
      for (const e of updated.validation.errors) this.log(`Surface "${updated.name}": ${e}`, 'error');
      for (const e of updated.validation.constraintErrors) this.log(`Surface "${updated.name}": ${e}`, 'error');
      this.log(`Surface "${updated.name}" rebuilt: ${updated.triangles.length} triangles; validation ${updated.validation.ok ? 'passed' : 'has errors'}.`);
      return { ok: true, surface: updated };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(msg, 'error');
      return { ok: false, error: msg };
    }
  }

  /** Run a document update and return its result (or null when rejected/rolled back). */
  private runActionCapture<T>(_label: string, fn: () => T): T | null {
    if (!this.hasActiveSession || this.activeCommandName) return null;
    try {
      const r = fn();
      this.notify();
      return r;
    } catch (err) {
      this.log(err instanceof Error ? err.message : String(err), 'error');
      return null;
    }
  }

  /** Generate contours for a surface and store them on the surface (undoable). */
  generateSurfaceContours(
    id: string,
    options: ContourOptions,
  ): { ok: boolean; surface?: TerrainSurface; error?: string; lines?: number; maxElevationError?: number } {
    if (!this.hasActiveSession) return { ok: false, error: 'No drawing is open.' };
    const surface = this.doc.getSurface(id);
    if (!surface) return { ok: false, error: 'Surface not found.' };
    const res = generateContours(surface, options);
    if (!res.ok || !res.contours) {
      this.log(res.error ?? 'Contour generation failed.', 'error');
      return { ok: false, error: res.error };
    }
    for (const w of res.warnings) this.log(w, 'warn');
    try {
      const updated = this.runActionCapture('Generate contours', () =>
        this.doc.updateSurface(id, (s) => ({ ...s, contours: res.contours! }), 'Generate contours'),
      );
      if (!updated || !updated.contours) return { ok: false, error: 'Contour update failed.' };
      const lines = updated.contours.lines.length;
      const err = contourElevationError(updated, updated.contours);
      this.log(
        `Contours for "${updated.name}": interval ${updated.contours.interval}, index ${updated.contours.indexInterval}, ${lines} line(s)${updated.contours.smoothed ? `, smoothed copy (${updated.contours.smoothIterations} iteration(s); TIN unchanged)` : ''}${err ? `; max elevation error on the TIN ${err.maxError.toExponential(2)}` : ''}.`,
      );
      return { ok: true, surface: updated, lines, maxElevationError: err?.maxError };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(msg, 'error');
      return { ok: false, error: msg };
    }
  }

  /** Query surface elevation(s) at a coordinate. */
  querySurfaceElevation(x: number, y: number, surfaceId?: string): { surfaceId: string; name: string; z: number | null }[] {
    if (!this.hasActiveSession) return [];
    const list = surfaceId ? this.doc.orderedSurfaces().filter((s) => s.id === surfaceId) : this.doc.orderedSurfaces();
    const out: { surfaceId: string; name: string; z: number | null }[] = [];
    for (const s of list) {
      if (!s.triangles.length) {
        out.push({ surfaceId: s.id, name: s.name, z: null });
        continue;
      }
      const z = indexSurface(s).elevationAt(x, y);
      out.push({ surfaceId: s.id, name: s.name, z });
    }
    if (!Number.isFinite(x) || !Number.isFinite(y)) this.log('Surface query: coordinates must be finite numbers.', 'error');
    else if (!out.length) this.log('Surface query: no surfaces in this drawing.');
    else {
      for (const r of out) {
        this.log(r.z === null ? `Surface "${r.name}" at (${x}, ${y}): outside the surface (no elevation).` : `Surface "${r.name}" at (${x}, ${y}): elevation ${r.z.toFixed(4)} ${this.doc.getSurface(r.surfaceId)?.metadata.verticalUnit ?? ''}.`);
      }
    }
    return out;
  }

  /** Compare two surfaces and log the earthwork report. */
  computeEarthworkSurfaces(existingId: string, proposedId: string, options: EarthworkOptions = {}): { ok: boolean; error?: string; result?: EarthworkResult } {
    if (!this.hasActiveSession) return { ok: false, error: 'No drawing is open.' };
    const existing = this.doc.getSurface(existingId);
    const proposed = this.doc.getSurface(proposedId);
    if (!existing || !proposed) {
      const msg = 'Earthwork needs two existing surfaces: select an existing and a proposed surface.';
      this.log(msg, 'error');
      return { ok: false, error: msg };
    }
    const result = computeEarthwork(existing, proposed, { units: existing.units ?? this.doc.state.units, ...options });
    const lines = earthworkReport(result, existing.name, proposed.name);
    for (const line of lines) this.log(line, result.ok ? 'info' : 'error');
    return result.ok ? { ok: true, result } : { ok: false, error: result.error, result };
  }

  /** Generate the bill of quantities / quantity takeoff for the current drawing. */
  generateBoq(): { ok: boolean; error?: string; items?: BoqItem[]; warnings?: string[] } {
    if (!this.hasActiveSession) return { ok: false, error: 'No drawing is open.' };
    const generated = generateBoqWithReport(this.doc);
    const items = generated.items;
    const hadEstimates = this.doc.state.costing.estimates.length > 0;
    // BOQ regeneration replaces BOQ rows only. Cost estimates are kept separately,
    // so user-entered cost data survives regeneration and stale quantities can be detected.
    this.doc.setBoq(items);
    for (const w of generated.warnings) this.log(`BOQ: ${w}`, 'warn');
    this.log(`BOQ generated: ${items.length} item(s).${generated.skippedCorridors.length ? ` ${generated.skippedCorridors.length} stale corridor(s) skipped.` : ''}`);
    if (hadEstimates) this.log('Existing cost estimates were preserved. Recalculate estimate quantities if BOQ values changed.', 'warn');
    return { ok: true, items, warnings: generated.warnings };
  }

  /** Check the saved BOQ against the current corridor quantities and report discrepancies. */
  reconcileBoq(): BoqReconciliation {
    if (!this.hasActiveSession) return { ok: false, warnings: ['No drawing is open.'], checks: [] };
    const result = reconcileBoq(this.doc, this.doc.state.boq);
    for (const w of result.warnings) this.log(`BOQ check: ${w}`, result.ok ? 'info' : 'warn');
    return result;
  }

  // ---- Construction cost estimation (Phase 10) ----------------------------

  private costGuard(): string | null {
    if (!this.hasActiveSession) return 'No drawing is open.';
    if (this.activeCommandName) return 'Finish or cancel the active command first (Esc).';
    return null;
  }

  /** Current project cost summary, or null when no drawing is open. */
  getCostSummary(): CostSummary | null {
    if (!this.hasActiveSession) return null;
    return calculateCostSummary(this.doc.state.boq, this.doc.state.costing);
  }

  setCostSettings(patch: Partial<CostSettings>): { ok: boolean; error?: string } {
    const guard = this.costGuard();
    if (guard) return { ok: false, error: guard };
    const next = updateCostSettings(this.doc.state.costing, patch, nowIso());
    const errors = validateCostSettings(next.settings);
    if (errors.length) {
      const error = errors.join(' ');
      this.log(`Cost settings: ${error}`, 'error');
      return { ok: false, error };
    }
    if (!this.runAction('Update cost settings', (d) => d.setCosting(next))) {
      return { ok: false, error: 'Could not update cost settings.' };
    }
    this.log('Project cost settings updated.');
    return { ok: true };
  }

  saveCostRate(rate: CostRate): { ok: boolean; error?: string } {
    const guard = this.costGuard();
    if (guard) return { ok: false, error: guard };
    const res = saveLibraryRate(this.doc.state.costing, rate, nowIso());
    if (!res.ok) {
      const error = res.error ?? 'Invalid rate.';
      this.log(`Rate library: ${error}`, 'error');
      return { ok: false, error };
    }
    if (!this.runAction('Save rate library entry', (d) => d.setCosting(res.state))) {
      return { ok: false, error: 'Could not save the rate.' };
    }
    this.log(`Rate "${rate.name.trim()}" saved to the library. Existing estimates were not changed.`);
    return { ok: true };
  }

  deleteCostRate(rateId: string): { ok: boolean; error?: string } {
    const guard = this.costGuard();
    if (guard) return { ok: false, error: guard };
    const rate = this.doc.state.costing.rateLibrary.find((r) => r.id === rateId);
    if (!rate) return { ok: false, error: 'Rate not found in the rate library.' };
    const next = deleteLibraryRate(this.doc.state.costing, rateId, nowIso());
    if (!this.runAction('Delete rate library entry', (d) => d.setCosting(next))) {
      return { ok: false, error: 'Could not delete the rate.' };
    }
    this.log(`Rate "${rate.name}" removed from the library. Existing estimates keep their rate snapshots.`);
    return { ok: true };
  }

  /** Apply a library rate to a BOQ item as an independent snapshot. */
  applyCostRate(itemId: string, rateId: string): { ok: boolean; error?: string } {
    const guard = this.costGuard();
    if (guard) return { ok: false, error: guard };
    const item = this.doc.state.boq.find((i) => i.id === itemId);
    if (!item) return { ok: false, error: 'BOQ item not found.' };
    const res = applyRateFromLibrary(this.doc.state.costing, item, rateId, nowIso());
    if (!res.ok) {
      const error = res.error ?? 'Could not apply the rate.';
      this.log(`Cost estimate: ${error}`, 'error');
      return { ok: false, error };
    }
    if (!this.runAction('Apply cost rate', (d) => d.setCosting(res.state))) {
      return { ok: false, error: 'Could not apply the rate.' };
    }
    this.log(`Rate applied to BOQ item ${item.code}. The estimate keeps a snapshot of the rate.`);
    return { ok: true };
  }

  setBoqItemUnitRate(itemId: string, unitRate: number): { ok: boolean; error?: string } {
    const guard = this.costGuard();
    if (guard) return { ok: false, error: guard };
    const item = this.doc.state.boq.find((i) => i.id === itemId);
    if (!item) return { ok: false, error: 'BOQ item not found.' };
    const res = setDirectUnitRate(this.doc.state.costing, item, unitRate, nowIso());
    if (!res.ok) {
      const error = res.error ?? 'Invalid unit rate.';
      this.log(`Cost estimate: ${error}`, 'error');
      return { ok: false, error };
    }
    if (!this.runAction('Set unit rate', (d) => d.setCosting(res.state))) {
      return { ok: false, error: 'Could not set the unit rate.' };
    }
    this.log(`Unit rate set for ${item.code}.`);
    return { ok: true };
  }

  setBoqItemComponents(itemId: string, components: RateComponent[]): { ok: boolean; error?: string } {
    const guard = this.costGuard();
    if (guard) return { ok: false, error: guard };
    const item = this.doc.state.boq.find((i) => i.id === itemId);
    if (!item) return { ok: false, error: 'BOQ item not found.' };
    const res = setEstimateComponents(this.doc.state.costing, item, components, nowIso());
    if (!res.ok) {
      const error = res.error ?? 'Invalid rate analysis.';
      this.log(`Rate analysis: ${error}`, 'error');
      return { ok: false, error };
    }
    if (!this.runAction('Set rate analysis', (d) => d.setCosting(res.state))) {
      return { ok: false, error: 'Could not save the rate analysis.' };
    }
    this.log(`Rate analysis saved for ${item.code}; unit rate ${res.state.estimates.find((e) => e.itemId === itemId)?.unitRate ?? 0}.`);
    return { ok: true };
  }

  updateCostEstimateMeta(
    itemId: string,
    patch: Partial<Pick<CostEstimateItem, 'notes' | 'assumptions' | 'costCode' | 'rateSource' | 'referenceDate'>>,
  ): { ok: boolean; error?: string } {
    const guard = this.costGuard();
    if (guard) return { ok: false, error: guard };
    if (!this.doc.state.costing.estimates.some((e) => e.itemId === itemId)) {
      return { ok: false, error: 'Set a unit rate before saving estimate details.' };
    }
    const next = updateEstimateMeta(this.doc.state.costing, itemId, patch, nowIso());
    if (!this.runAction('Update cost estimate details', (d) => d.setCosting(next))) {
      return { ok: false, error: 'Could not update estimate details.' };
    }
    return { ok: true };
  }

  removeCostEstimate(itemId: string): { ok: boolean; error?: string } {
    const guard = this.costGuard();
    if (guard) return { ok: false, error: guard };
    if (!this.doc.state.costing.estimates.some((e) => e.itemId === itemId)) return { ok: false, error: 'BOQ item has no cost estimate.' };
    const next = removeEstimate(this.doc.state.costing, itemId, nowIso());
    if (!this.runAction('Remove cost estimate', (d) => d.setCosting(next))) {
      return { ok: false, error: 'Could not remove the cost estimate.' };
    }
    this.log('Cost estimate removed from the BOQ item; the BOQ quantity is unchanged.');
    return { ok: true };
  }

  /** Safely refresh stale estimate quantities from the current BOQ. Rates and analysis stay unchanged. */
  recalculateCostEstimates(): { ok: boolean; error?: string; updated?: number; skipped?: number } {
    const guard = this.costGuard();
    if (guard) return { ok: false, error: guard };
    if (this.doc.isBoqStale()) {
      const error = 'BOQ is out of date. Regenerate the BOQ before recalculating cost estimates.';
      this.log(error, 'warn');
      return { ok: false, error };
    }
    const res = recalculateEstimates(this.doc.state.costing, this.doc.state.boq, nowIso());
    if (res.updated > 0) {
      if (!this.runAction('Recalculate cost estimates', (d) => d.setCosting(res.state))) {
        return { ok: false, error: 'Could not recalculate cost estimates.' };
      }
    }
    this.log(
      `Cost estimates recalculated: ${res.updated} updated, ${res.skipped} skipped.`,
      res.skipped > 0 ? 'warn' : 'info',
    );
    return { ok: true, updated: res.updated, skipped: res.skipped };
  }

  // ---- Resource planning, scheduling and cash flow (Phase 11) --------------

  private withPlanning(
    label: string,
    updater: (state: PlanningState) => PlanningActionResult,
    okMessage: string,
  ): { ok: boolean; error?: string } {
    const guard = this.costGuard();
    if (guard) return { ok: false, error: guard };
    const res = updater(this.doc.state.planning);
    if (!res.ok) {
      const error = res.error ?? 'Invalid planning data.';
      this.log(`Planning: ${error}`, 'error');
      return { ok: false, error };
    }
    if (!this.runAction(label, (d) => d.setPlanning(res.state))) {
      return { ok: false, error: `Could not update planning data (${label}).` };
    }
    this.log(okMessage);
    return { ok: true };
  }

  getResourceSummary(): ResourceAggregation | null {
    if (!this.hasActiveSession) return null;
    return aggregateResources(this.doc.state.boq, this.doc.state.costing, this.doc.state.planning);
  }

  getScheduleResult(): ScheduleResult | null {
    if (!this.hasActiveSession) return null;
    return calculateSchedule(this.doc.state.planning);
  }

  getCashFlowResult(): CashFlowResult | null {
    if (!this.hasActiveSession) return null;
    const resources = aggregateResources(this.doc.state.boq, this.doc.state.costing, this.doc.state.planning);
    const schedule = calculateSchedule(this.doc.state.planning);
    return calculateCashFlow(this.doc.state.boq, this.doc.state.costing, this.doc.state.planning, resources, schedule);
  }

  saveResourceDefinition(def: ResourceDefinition): { ok: boolean; error?: string } {
    return this.withPlanning('Save resource definition', (s) => saveResourceDefinition(s, def, nowIso()), `Resource definition "${def.name.trim()}" saved.`);
  }

  deleteResourceDefinition(id: string): { ok: boolean; error?: string } {
    return this.withPlanning('Delete resource definition', (s) => ({ ok: true, state: deleteResourceDefinition(s, id, nowIso()) }), 'Resource definition removed. Existing planning data is kept.');
  }

  saveResourceAdjustment(adj: ResourceAdjustment): { ok: boolean; error?: string } {
    return this.withPlanning('Save resource adjustment', (s) => saveResourceAdjustment(s, adj, nowIso()), 'Manual resource adjustment saved with its reason.');
  }

  deleteResourceAdjustment(id: string): { ok: boolean; error?: string } {
    return this.withPlanning('Delete resource adjustment', (s) => ({ ok: true, state: deleteResourceAdjustment(s, id, nowIso()) }), 'Manual resource adjustment removed.');
  }

  setResourceAvailability(resourceId: string, availableQuantity: number | null, note = ''): { ok: boolean; error?: string } {
    return this.withPlanning('Set resource availability', (s) => setResourceAvailability(s, resourceId, availableQuantity, note, nowIso()), `Availability updated for resource ${resourceId}.`);
  }

  saveProductivity(p: ProductivityAssumption): { ok: boolean; error?: string } {
    return this.withPlanning('Save productivity assumption', (s) => saveProductivity(s, p, nowIso()), `Productivity assumption "${p.name.trim()}" saved.`);
  }

  deleteProductivity(id: string): { ok: boolean; error?: string } {
    return this.withPlanning('Delete productivity assumption', (s) => ({ ok: true, state: deleteProductivity(s, id, nowIso()) }), 'Productivity assumption removed. Activities that used it need review.');
  }

  saveActivity(activity: WbsActivity): { ok: boolean; error?: string } {
    if (!this.hasActiveSession) return { ok: false, error: 'No active drawing.' };
    if (activity.id) {
      const prev = this.doc.state.planning.activities.find((a) => a.id === activity.id);
      if (prev && effectiveProgressMethod(prev) !== effectiveProgressMethod(activity) && this.doc.state.progress.records.some((r) => r.activityId === activity.id)) {
        return { ok: false, error: 'Cannot change the progress measurement method while progress records exist for this activity.' };
      }
    }
    return this.withPlanning('Save WBS activity', (s) => saveActivity(s, activity, nowIso()), `WBS activity "${activity.code.trim()}" saved.`);
  }

  deleteActivity(id: string): { ok: boolean; error?: string } {
    if (!this.hasActiveSession) return { ok: false, error: 'No active drawing.' };
    if (this.doc.state.progress.records.some((r) => r.activityId === id)) {
      return { ok: false, error: 'Cannot delete an activity while progress records exist for it. Progress history must be preserved.' };
    }
    return this.withPlanning('Delete WBS activity', (s) => ({ ok: true, state: deleteActivity(s, id, nowIso()) }), 'WBS activity and its dependencies removed.');
  }

  saveDependency(dep: ActivityDependency): { ok: boolean; error?: string } {
    return this.withPlanning('Save activity dependency', (s) => saveDependency(s, dep, nowIso()), 'Finish-to-start dependency saved.');
  }

  deleteDependency(id: string): { ok: boolean; error?: string } {
    return this.withPlanning('Delete activity dependency', (s) => ({ ok: true, state: deleteDependency(s, id, nowIso()) }), 'Activity dependency removed.');
  }

  setScheduleSettings(patch: { projectStartDate?: string; calendar?: { workDays?: number[]; holidays?: string[] } }): { ok: boolean; error?: string } {
    return this.withPlanning('Update working calendar', (s) => updateScheduleSettings(s, patch, nowIso()), 'Schedule calendar settings updated.');
  }

  setCashFlowSettings(patch: Partial<CashFlowSettings>): { ok: boolean; error?: string } {
    return this.withPlanning('Update cash-flow settings', (s) => updateCashFlowSettings(s, patch, nowIso()), 'Cash-flow settings updated.');
  }

  saveActualExpenditure(rec: ActualExpenseRecord): { ok: boolean; error?: string } {
    return this.withPlanning('Save actual expenditure', (s) => saveActualExpenditure(s, rec, nowIso()), 'Actual expenditure record saved.');
  }

  deleteActualExpenditure(id: string): { ok: boolean; error?: string } {
    return this.withPlanning('Delete actual expenditure', (s) => ({ ok: true, state: deleteActualExpenditure(s, id, nowIso()) }), 'Actual expenditure record removed.');
  }

  savePaymentCertificate(cert: PaymentCertificate): { ok: boolean; error?: string } {
    return this.withPlanning('Save payment certificate', (s) => savePaymentCertificate(s, cert, nowIso()), 'Certified payment record saved.');
  }

  deletePaymentCertificate(id: string): { ok: boolean; error?: string } {
    return this.withPlanning('Delete payment certificate', (s) => ({ ok: true, state: deletePaymentCertificate(s, id, nowIso()) }), 'Certified payment record removed.');
  }

  // ---- Progress, earned value and S-curves (Phase 12) ---------------------

  private withProgress(
    label: string,
    updater: (state: ProgressState) => { ok: boolean; error?: string; state: ProgressState },
    okMessage: string,
  ): { ok: boolean; error?: string } {
    const guard = this.costGuard();
    if (guard) return { ok: false, error: guard };
    const res = updater(this.doc.state.progress);
    if (!res.ok) {
      const error = res.error ?? 'Invalid progress data.';
      this.log(`Progress: ${error}`, 'error');
      return { ok: false, error };
    }
    if (!this.runAction(label, (d) => d.setProgress(res.state))) {
      return { ok: false, error: `Could not update progress data (${label}).` };
    }
    this.log(okMessage);
    return { ok: true };
  }

  getProgressPerformance(reportingDate?: string): ProgressPerformance | null {
    if (!this.hasActiveSession) return null;
    if (reportingDate !== undefined && !isIsoDate(reportingDate)) return null;
    const state = this.doc.state;
    let date = reportingDate;
    if (!date) {
      const latest = [...state.progress.records].sort((a, b) => b.reportingDate.localeCompare(a.reportingDate))[0];
      date = latest?.reportingDate ?? new Date().toISOString().slice(0, 10);
    }
    return calculateProgressPerformance(state.boq, state.costing, state.planning, state.progress, date);
  }

  getProgressSCurve(options: SCurveOptions): SCurveResult | null {
    if (!this.hasActiveSession) return null;
    const state = this.doc.state;
    return buildProgressSCurve(state.boq, state.costing, state.planning, state.progress, options);
  }

  saveProgressRecord(input: ProgressRecordInput): { ok: boolean; error?: string } {
    return this.withProgress(
      'Save progress record',
      (s) => saveProgressRecord(s, this.doc.state.planning, input, nowIso()),
      'Progress record saved. Previous progress records are kept.',
    );
  }

  deleteProgressRecord(id: string): { ok: boolean; error?: string } {
    return this.withProgress('Delete progress record', (s) => ({ ok: true, state: deleteProgressRecord(s, id, nowIso()) }), 'Progress record removed.');
  }

  captureProgressBaseline(input: { note?: string; reason?: string; capturedBy?: string } = {}): { ok: boolean; error?: string } {
    const guard = this.costGuard();
    if (guard) return { ok: false, error: guard };
    const state = this.doc.state;
    const existing = state.progress.baselines;
    const kind = existing.length === 0 ? 'original' : 'revised';
    const revision = existing.length + 1;
    if (kind === 'revised' && !(input.reason ?? '').trim()) {
      return { ok: false, error: 'A reason is required to create a revised baseline.' };
    }
    const now = nowIso();
    const built = createApprovedBaseline(state.boq, state.costing, state.planning, {
      id: newId('baseline'),
      revision,
      kind,
      capturedAt: now,
      capturedBy: input.capturedBy ?? '',
      note: input.note ?? '',
      reason: input.reason ?? '',
    });
    if (!built.ok) {
      this.log(`Progress: ${built.error}`, 'error');
      return { ok: false, error: built.error };
    }
    const next = appendProgressBaseline(state.progress, built.baseline, now);
    if (!next.ok) {
      this.log(`Progress: ${next.error ?? 'Could not append baseline.'}`, 'error');
      return { ok: false, error: next.error };
    }
    const label = kind === 'original' ? 'Capture original baseline' : 'Capture revised baseline';
    if (!this.runAction(label, (d) => d.setProgress(next.state))) {
      return { ok: false, error: 'Could not capture baseline.' };
    }
    this.log(kind === 'original' ? 'Original approved schedule and cost baseline captured.' : `Revised baseline revision ${revision} captured. Original baseline is preserved.`);
    return { ok: true };
  }

  setProgressForecastSettings(patch: { eacMethod: EacMethod }): { ok: boolean; error?: string } {
    if (!isEacMethod(patch.eacMethod)) return { ok: false, error: 'EAC forecast method is invalid.' };
    return this.withProgress(
      'Update forecast settings',
      (s) => updateProgressForecastSettings(s, patch, nowIso()),
      'EAC forecast method updated.',
    );
  }

  /** Sample a longitudinal profile on a surface. */
  sampleSurfaceProfile(id: string, alignment: Vec2[], interval?: number): ProfileResult {
    const empty: ProfileResult = { ok: false, error: 'Surface not found.', alignment: alignment ?? [], stations: [], samples: [], length: 0, minZ: null, maxZ: null, outsideCount: 0, warnings: [] };
    if (!this.hasActiveSession) return { ...empty, error: 'No drawing is open.' };
    const s = this.doc.getSurface(id);
    if (!s) return empty;
    const res = sampleProfile(s, alignment, { interval });
    if (!res.ok) this.log(`Profile: ${res.error}`, 'error');
    else {
      for (const w of res.warnings) this.log(w, 'warn');
      this.log(`Profile on "${s.name}": length ${res.length.toFixed(3)}, ${res.samples.length} station(s), elevations ${res.minZ === null ? 'n/a' : `${res.minZ.toFixed(3)} to ${res.maxZ!.toFixed(3)}`}${res.warnings.length ? `; ${res.outsideCount} station(s) outside the surface` : ''}.`);
    }
    return res;
  }

  /** Sample cross-sections on a surface. */
  sampleSurfaceSections(id: string, alignment: Vec2[], stations: number[], offsets: number[]): CrossSectionResult {
    const empty: CrossSectionResult = { ok: false, error: 'Surface not found.', sections: [], warnings: [] };
    if (!this.hasActiveSession) return { ...empty, error: 'No drawing is open.' };
    const s = this.doc.getSurface(id);
    if (!s) return empty;
    const res = sampleCrossSections(s, alignment, { stations, offsets });
    if (!res.ok) this.log(`Cross-sections: ${res.error}`, 'error');
    else {
      for (const w of res.warnings.slice(0, 12)) this.log(w, 'warn');
      this.log(`Cross-sections on "${s.name}": ${res.sections.length} section(s), ${offsets.length} offsets each.`);
    }
    return res;
  }

  /** Export contour data of a surface as GeoJSON or DXF text. */
  exportSurfaceContours(id: string, format: 'geojson' | 'dxf'): { ok: boolean; text?: string; error?: string; fileName?: string } {
    if (!this.hasActiveSession) return { ok: false, error: 'No drawing is open.' };
    const s = this.doc.getSurface(id);
    if (!s) return { ok: false, error: 'Surface not found.' };
    if (!s.contours || !s.contours.lines.length) return { ok: false, error: 'This surface has no contours. Generate contours first.' };
    const text = format === 'dxf' ? exportContoursDxf(s) : exportContoursGeoJson(s);
    const base = `${s.name.replace(/[<>:"/\\|?*]/g, '_')}-contours.${format === 'dxf' ? 'dxf' : 'geojson'}`;
    this.log(`Contours of "${s.name}" exported as ${format.toUpperCase()} (${s.contours.lines.length} line(s))${format === 'dxf' ? '; DXF R12 does not store a CRS, coordinates are in ' + (s.crs ?? 'the surface coordinates (no CRS)') : s.crs ? '; coordinates are in ' + s.crs : '; the surface has no CRS'}.`);
    return { ok: true, text, fileName: base };
  }

  /** Fit the 2D view to the extents of a surface. */
  fitSurfaceExtents(id: string): boolean {
    if (!this.hasActiveSession) return false;
    const s = this.doc.getSurface(id);
    if (!s) return false;
    const b = tinBounds(s);
    if (!b) return false;
    this.fitViewToBBox(this.session, b, false);
    this.refreshPreview();
    this.notify();
    this.log(`View fitted to the extents of surface "${s.name}".`);
    return true;
  }

  /** Surface summary lines for reports. */
  surfaceReport(id: string): string[] {
    if (!this.hasActiveSession) return [];
    const s = this.doc.getSurface(id);
    if (!s) return [];
    const lines = surfaceSummary(s);
    for (const e of s.validation.errors) lines.push(`Error: ${e}`);
    for (const e of s.validation.constraintErrors) lines.push(`Constraint error: ${e}`);
    for (const w of s.validation.warnings) lines.push(`Warning: ${w}`);
    return lines;
  }

  /** Export profile CSV text for a sampled profile. */
  profileCsv(surfaceId: string, profile: ProfileResult): string {
    return profileToCsv(profile, this.doc.getSurface(surfaceId)?.name ?? '');
  }

  /** Export cross-section CSV text. */
  sectionsCsv(surfaceId: string, sections: CrossSectionResult): string {
    return crossSectionsToCsv(sections.sections, this.doc.getSurface(surfaceId)?.name ?? '');
  }

  // ---- GIS layers (Phase 5D) ----------------------------------------------

  /**
   * Import GeoJSON text as a GIS layer in the active drawing.
   * `crsInput` states the CRS of the coordinates explicitly; the core has no default.
   * The drawing CRS is never assigned or changed here.
   */
  importGeoJsonText(
    text: string,
    fileName: string,
    crsInput: string,
  ): { ok: boolean; layerId: string | null; features: number; warnings: string[] } {
    if (!this.hasActiveSession) {
      this.log('No drawing is open.', 'error');
      return { ok: false, layerId: null, features: 0, warnings: [] };
    }
    const baseName = fileName.replace(/\.[^.]+$/, '') || 'GeoJSON layer';
    let res;
    try {
      res = parseGeoJson(text, crsInput, baseName);
    } catch (err) {
      const msg = `GeoJSON import failed: ${err instanceof Error ? err.message : String(err)}`;
      this.log(msg, 'error');
      return { ok: false, layerId: null, features: 0, warnings: [msg] };
    }
    let layerId: string | null = null;
    const doc = this.doc;
    const ok = this.runAction('Import GeoJSON', (d) => {
      const layer = d.addGisLayer({
        name: res.name,
        crs: res.crs,
        features: res.features,
        metadata: { ...res.metadata, sourceFile: fileName, importedAt: nowIso() },
      });
      layerId = layer.id;
    });
    if (!ok || !layerId) {
      return { ok: false, layerId: null, features: 0, warnings: res.warnings };
    }
    for (const w of res.warnings) this.log(w, 'warn');
    const note = gisCrsCompatibilityNote(res.crs, doc.state.crs);
    if (note) this.log(note, 'warn');
    this.log(
      `GeoJSON import "${fileName}": ${res.features.length} feature(s) stored in GIS layer "${res.name}". CRS stated at import: ${res.crs}. Layer coordinates are stored as imported.`,
    );
    return { ok: true, layerId, features: res.features.length, warnings: res.warnings };
  }

  /** Export one GIS layer as GeoJSON in EPSG:4326 (RFC 7946). */
  exportGeoJson(layerIdOrName: string): { ok: boolean; text?: string; error?: string; layerName?: string } {
    if (!this.hasActiveSession) return { ok: false, error: 'No drawing is open.' };
    const doc = this.doc;
    const key = layerIdOrName.trim().toLowerCase();
    const layers = doc.orderedGisLayers();
    const layer = layers.find((l) => l.id === layerIdOrName) ?? layers.find((l) => l.name.toLowerCase() === key);
    if (!layer) {
      const names = layers.map((l) => `"${l.name}"`).join(', ') || 'none';
      return { ok: false, error: `GIS layer "${layerIdOrName}" not found. Layers: ${names}.` };
    }
    try {
      const text = serializeGisLayerGeoJson(layer);
      return { ok: true, text, layerName: layer.name };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  toggleBooleanSetting(
    key: 'gridVisible' | 'snapEnabled' | 'orthoEnabled' | 'polarEnabled' | 'osnapEnabled',
    label: string,
  ): void {
    if (!this.hasActiveSession) return;
    const st = this.doc.state.settings;
    const next = !st[key];
    this.doc.setSettings({ [key]: next } as Partial<DrawingSettings>);
    this.log(`${label} ${next ? 'on' : 'off'}.`);
    this.refreshPreview();
    this.notify();
  }

  setObjectSnapMode(mode: keyof DrawingSettings['snapModes'], enabled: boolean): void {
    if (!this.hasActiveSession) return;
    this.doc.setSettings({ snapModes: { ...this.doc.state.settings.snapModes, [mode]: enabled } });
    this.refreshPreview();
    this.notify();
  }

  // ---- File exchange ------------------------------------------------------

  exportNativeJson(): string {
    return JSON.stringify(serializeDocument(this.doc), null, 2);
  }

  exportDxf(): string {
    return exportDXF(this.doc);
  }

  exportSvg(): string {
    return exportSVG(this.doc);
  }

  exportLandXml(): string {
    return serializeLandXml(this.doc);
  }

  /** Open a native drawing object (already parsed JSON). */
  openNativeObject(raw: unknown, sourceLabel?: string): boolean {
    try {
      const { doc, warnings } = documentFromNative(raw);
      this.addSession(doc, true);
      this.zoomExtents();
      for (const w of warnings) this.log(w, 'warn');
      this.log(`Opened "${doc.state.name}"${sourceLabel ? ` from ${sourceLabel}` : ''}: ${doc.state.entities.size} object(s), ${doc.state.layers.size} layer(s).`);
      return true;
    } catch (err) {
      this.log(err instanceof Error ? err.message : String(err), 'error');
      return false;
    }
  }

  openNativeText(text: string, sourceLabel?: string): boolean {
    try {
      const { doc, warnings } = parseNativeJson(text);
      this.addSession(doc, true);
      this.zoomExtents();
      for (const w of warnings) this.log(w, 'warn');
      this.log(`Opened "${doc.state.name}"${sourceLabel ? ` from ${sourceLabel}` : ''}: ${doc.state.entities.size} object(s), ${doc.state.layers.size} layer(s).`);
      return true;
    } catch (err) {
      this.log(err instanceof Error ? err.message : String(err), 'error');
      return false;
    }
  }

  importDxfText(text: string, fileName: string): { ok: boolean; imported: number; warnings: string[] } {
    let res: DxfImportResult;
    try {
      res = importDXF(text);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(`DXF import failed: ${msg}`, 'error');
      return { ok: false, imported: 0, warnings: [msg] };
    }
    return this.applyDxfResult(res, fileName);
  }

  /** Parse DXF in a Web Worker, then import the result. Falls back to the main thread. */
  async importDxfTextAsync(text: string, fileName: string): Promise<{ ok: boolean; imported: number; warnings: string[] }> {
    let res: DxfImportResult;
    try {
      res = await parseDxfAsync(text);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(`DXF import failed: ${msg}`, 'error');
      return { ok: false, imported: 0, warnings: [msg] };
    }
    return this.applyDxfResult(res, fileName);
  }

  private applyDxfResult(res: DxfImportResult, fileName: string): { ok: boolean; imported: number; warnings: string[] } {
    const warnings: string[] = [];
    const activeUnits: LengthUnit | null = this.hasActiveSession ? this.doc.state.units : null;
    const fallbackUnits: LengthUnit = activeUnits ?? 'm';
    const units: LengthUnit = res.units ?? fallbackUnits;
    if (!res.units) {
      warnings.push(`DXF has no unit information; the current drawing unit "${units}" was used. Check the drawing units.`);
    } else if (activeUnits && res.units !== activeUnits) {
      warnings.push(
        `Unit check: the DXF file states units "${res.units}" ($INSUNITS) but the open drawing uses "${activeUnits}". The imported drawing keeps "${res.units}" and coordinates were not converted (units are labels only). Check areas and volumes.`,
      );
    }
    warnings.push(...res.warnings);
    const baseName = fileName.replace(/\.[^.]+$/, '') || 'Imported DXF';
    const now = nowIso();
    const layers: Layer[] = res.layers
      .filter((l) => l.name.toLowerCase() !== '0')
      .map((l) => ({
        id: newId('layer'),
        name: l.name,
        color: l.color,
        lineType: l.lineType,
        lineWeight: 0.25,
        visible: l.visible,
        locked: false,
        transparency: 0,
        createdAt: now,
        modifiedAt: now,
      }));
    const doc = new DrawingDocument({ name: baseName, units, crs: null, layers });
    let imported = 0;
    let skipped = 0;
    doc.beginTransaction('Import DXF');
    for (const item of res.entities) {
      let layer = doc.getLayerByName(item.layerName);
      if (!layer) {
        const zero = doc.getLayerByName('0');
        try {
          layer = doc.addLayer({ name: item.layerName });
        } catch {
          layer = zero ?? undefined;
        }
      }
      if (!layer) {
        skipped++;
        continue;
      }
      if (layer.locked) layer = doc.getLayerByName('0') ?? layer;
      try {
        doc.addEntity(item.geometry, {
          layerId: layer.id,
          color: item.color,
          source: { file: fileName, format: 'DXF', importedAt: nowIso() },
        });
        imported++;
      } catch (err) {
        skipped++;
        if (warnings.length < 25) {
          warnings.push(`Skipped an invalid entity: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
    doc.commitTransaction();
    if (skipped > 0) warnings.push(`${skipped} invalid or unsupported entity(ies) were skipped.`);
    warnings.push(
      'CRS not set: DXF files do not carry a coordinate reference system. Coordinates were kept exactly as stored in the file. Assign a CRS explicitly if required.',
    );

    this.addSession(doc, true);
    this.zoomExtents();
    for (const w of warnings) this.log(w, 'warn');
    const counts = Object.entries(res.counts)
      .map(([k, v]) => `${k}: ${v}`)
      .join(', ');
    this.log(
      `DXF import "${fileName}": ${imported} object(s) in ${doc.state.layers.size} layer(s), units "${units}"${res.acadVersion ? `, source version ${res.acadVersion}` : ''}.${counts ? ` (${counts})` : ''}`,
    );
    return { ok: true, imported, warnings };
  }

  /** Add parsed GIS format results as GIS layers in one undoable action. */
  private addParsedGisLayers(
    parsed: GisFormatParseResult[],
    formatLabel: string,
    fileName: string,
  ): { ok: boolean; layerIds: string[]; features: number; warnings: string[] } {
    if (!this.hasActiveSession) {
      this.log('No drawing is open.', 'error');
      return { ok: false, layerIds: [], features: 0, warnings: ['No drawing is open.'] };
    }
    if (!parsed.length) return { ok: false, layerIds: [], features: 0, warnings: ['No supported features.'] };
    const warnings: string[] = [];
    for (const p of parsed) warnings.push(...p.warnings);
    const doc = this.doc;
    const layerIds: string[] = [];
    let total = 0;
    const ok = this.runAction(`Import ${formatLabel}`, (d) => {
      for (const p of parsed) {
        const layer = d.addGisLayer({
          name: p.name,
          crs: p.crs,
          features: p.features,
          metadata: { ...p.metadata, sourceFile: fileName, importedAt: nowIso() },
        });
        layerIds.push(layer.id);
        total += p.features.length;
      }
    });
    if (!ok) return { ok: false, layerIds: [], features: 0, warnings };
    for (const p of parsed) {
      const note = gisCrsCompatibilityNote(p.crs, doc.state.crs);
      if (note) this.log(note, 'warn');
    }
    for (const w of warnings) this.log(w, 'warn');
    this.log(
      `${formatLabel} import "${fileName}": ${total} feature(s) stored in ${parsed.length} GIS layer(s) (${parsed.map((p) => `"${p.name}" CRS ${p.crs ?? 'not set'}`).join(', ')}). Layer coordinates are stored as imported.`,
    );
    return { ok: true, layerIds, features: total, warnings };
  }

  /** Import KML text as a GIS layer in EPSG:4326 (KML coordinates are WGS 84 lon/lat). */
  importKmlText(text: string, fileName: string): { ok: boolean; layerIds: string[]; features: number; warnings: string[] } {
    let parsed: GisFormatParseResult;
    try {
      parsed = parseKml(text, fileName.replace(/\.[^.]+$/, '') || 'KML layer');
    } catch (err) {
      const msg = `KML import failed: ${err instanceof Error ? err.message : String(err)}`;
      this.log(msg, 'error');
      return { ok: false, layerIds: [], features: 0, warnings: [msg] };
    }
    return this.addParsedGisLayers([parsed], 'KML', fileName);
  }

  /** Import an ESRI Shapefile set (.shp, optional .dbf and .prj). */
  importShapefile(
    shp: ArrayBuffer | Uint8Array,
    fileName: string,
    opts: { dbf?: ArrayBuffer | Uint8Array | null; prj?: string | null; crsInput?: string | null } = {},
  ): { ok: boolean; layerIds: string[]; features: number; warnings: string[] } {
    let parsed: GisFormatParseResult;
    try {
      parsed = parseShapefile(shp, {
        dbf: opts.dbf,
        prj: opts.prj,
        crsInput: opts.crsInput,
        name: fileName.replace(/\.[^.]+$/, '') || 'Shapefile',
      });
    } catch (err) {
      const msg = `Shapefile import failed: ${err instanceof Error ? err.message : String(err)}`;
      this.log(msg, 'error');
      return { ok: false, layerIds: [], features: 0, warnings: [msg] };
    }
    return this.addParsedGisLayers([parsed], 'Shapefile', fileName);
  }

  /** Import a GeoPackage file (SQLite) using sql.js. */
  async importGeoPackage(
    buffer: ArrayBuffer | Uint8Array,
    fileName: string,
  ): Promise<{ ok: boolean; layerIds: string[]; features: number; warnings: string[] }> {
    try {
      const { parseGeoPackageBytes } = await import('./core/geoPackage');
      const res = await parseGeoPackageBytes(buffer, fileName.replace(/\.[^.]+$/, '') || 'GeoPackage');
      const parsed: GisFormatParseResult[] = res.tables.map((t) => ({
        name: t.name,
        crs: t.crs,
        features: t.features,
        metadata: { format: 'GeoPackage', featureCount: t.features.length },
        warnings: [],
      }));
      const result = this.addParsedGisLayers(parsed, 'GeoPackage', fileName);
      return { ...result, warnings: [...res.warnings, ...result.warnings] };
    } catch (err) {
      const msg = `GeoPackage import failed: ${err instanceof Error ? err.message : String(err)}`;
      this.log(msg, 'error');
      return { ok: false, layerIds: [], features: 0, warnings: [msg] };
    }
  }

  importLandXmlText(text: string, fileName: string): { ok: boolean; imported: { alignments: number; profiles: number; surfaces: number }; warnings: string[] } {
    let res: LandXmlImportResult;
    try {
      res = parseLandXml(text);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(`LandXML import failed: ${msg}`, 'error');
      return { ok: false, imported: { alignments: 0, profiles: 0, surfaces: 0 }, warnings: [msg] };
    }
    const warnings = [...res.warnings];
    if (!this.hasActiveSession) this.newDrawing(fileName.replace(/\.[^.]+$/, '') || 'LandXML import', null);
    const doc = this.doc;
    let aCount = 0;
    let pCount = 0;
    let sCount = 0;
    for (const a of res.alignments) {
      try {
        doc.addAlignment(a);
        aCount++;
      } catch (err) {
        warnings.push(`Alignment "${a.name}" was not added: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    for (const p of res.profiles) {
      try {
        doc.addProfile(p);
        pCount++;
      } catch (err) {
        warnings.push(`Profile "${p.name}" was not added: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    for (const s of res.surfaces) {
      try {
        doc.addSurface(s);
        sCount++;
      } catch (err) {
        warnings.push(`Surface "${s.name}" was not added: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    for (const w of warnings) this.log(w, 'warn');
    this.log(`LandXML import "${fileName}": ${aCount} alignment(s), ${pCount} profile(s), ${sCount} surface(s).`);
    this.version++;
    this.notify();
    return { ok: true, imported: { alignments: aCount, profiles: pCount, surfaces: sCount }, warnings };
  }
}

export const ENGINE_COMMANDS = COMMANDS;

export type { RubberSpec, BBox };
