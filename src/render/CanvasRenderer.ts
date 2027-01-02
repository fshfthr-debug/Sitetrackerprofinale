/**
 * Canvas 2D renderer for the drawing viewport.
 * Renders directly from engine/doc state and redraws at most once per animation frame.
 */
import type { DrawingEngine, Session } from '../engine/engine';
import type { DrawingDocument } from '../engine/core/document';
import type { TerrainSurface } from '../engine/core/terrain';
import type { Entity, Geometry, Layer } from '../engine/core/types';
import { gisLayerDisplay, type GisFeature, type GisGeometry, type GisLayer } from '../engine/core/gis';
import {
  arcFrom3Points,
  dimensionParts,
  geometryGripPoints,
  geometrySegments,
  hatchLines,
  sampleGeometry,
  textBlockSize,
  textLineHeight,
  textLines,
} from '../engine/core/geometry';
import { transformGeometryGeoref } from '../engine/core/georef';
import { dist, type Vec2 } from '../engine/core/vec';
import { formatLevel } from '../engine/core/contours';
import { alignmentLength, pointAtAlignment, distanceToStationValue, pointAtEntity, type Alignment } from '../engine/core/alignment';
import { entityIndexFor } from '../engine/core/entityIndex';

const DASH_PX: Record<string, number[]> = {
  continuous: [],
  dashed: [10, 6],
  dotted: [2, 4],
  dashdot: [10, 4, 2, 4],
};

const SNAP_LABEL: Record<string, string> = {
  endpoint: 'END',
  midpoint: 'MID',
  center: 'CEN',
  intersection: 'INT',
  perpendicular: 'PER',
  tangent: 'TAN',
  nearest: 'NEA',
  quadrant: 'QUA',
  grid: 'GRID',
};

const BG = '#052024';
const ACCENT = '#48f2e2';
const SNAP_COLOR = '#ffd166';

function gisGeometryBounds(g: GisGeometry): Bounds | null {
  const state = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  const walk = (v: unknown) => {
    if (Array.isArray(v)) {
      if (v.length >= 2 && typeof v[0] === 'number' && typeof v[1] === 'number') {
        const x = v[0] as number;
        const y = v[1] as number;
        if (x < state.minX) state.minX = x;
        if (y < state.minY) state.minY = y;
        if (x > state.maxX) state.maxX = x;
        if (y > state.maxY) state.maxY = y;
      } else {
        for (const item of v) walk(item);
      }
    }
  };
  walk(g.coordinates);
  if (!isFinite(state.minX)) return null;
  return { minX: state.minX, minY: state.minY, maxX: state.maxX, maxY: state.maxY };
}

function entityWorldBounds(g: Geometry): Bounds | null {
  if (g.kind === 'line') {
    return {
      minX: Math.min(g.a.x, g.b.x),
      minY: Math.min(g.a.y, g.b.y),
      maxX: Math.max(g.a.x, g.b.x),
      maxY: Math.max(g.a.y, g.b.y),
    };
  }
  if (g.kind === 'polyline') {
    if (!g.vertices.length) return null;
    let minX = g.vertices[0].x, minY = g.vertices[0].y, maxX = g.vertices[0].x, maxY = g.vertices[0].y;
    for (let i = 1; i < g.vertices.length; i++) {
      const v = g.vertices[i];
      if (v.x < minX) minX = v.x;
      if (v.y < minY) minY = v.y;
      if (v.x > maxX) maxX = v.x;
      if (v.y > maxY) maxY = v.y;
    }
    return { minX, minY, maxX, maxY };
  }
  if (g.kind === 'circle' || g.kind === 'arc') {
    return { minX: g.c.x - g.r, minY: g.c.y - g.r, maxX: g.c.x + g.r, maxY: g.c.y + g.r };
  }
  if (g.kind === 'point') return { minX: g.x, minY: g.y, maxX: g.x, maxY: g.y };
  if (g.kind === 'text') return { minX: g.at.x, minY: g.at.y, maxX: g.at.x, maxY: g.at.y };
  return null;
}

type Bounds = { minX: number; minY: number; maxX: number; maxY: number };

export class CanvasRenderer {
  private ctx: CanvasRenderingContext2D;
  private dpr = 1;
  private width = 0;
  private height = 0;
  private raf = 0;
  private ro: ResizeObserver | null = null;
  private unsub: () => void;
  private disposed = false;
  /** Transformed GIS display features, cached per layer until the layer or drawing CRS changes. */
  private gisCache = new Map<string, { key: string; features: GisFeature[] }>();

  constructor(
    private canvas: HTMLCanvasElement,
    private engine: DrawingEngine,
    private sessionId: string,
    private cullMarginPx: number = 64,
  ) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable.');
    this.ctx = ctx;
    this.unsub = engine.subscribe(() => this.requestDraw());
  }

  attach(): void {
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(this.canvas);
    this.resize();
    this.requestDraw();
  }

  detach(): void {
    this.disposed = true;
    this.unsub();
    this.ro?.disconnect();
    if (this.raf) cancelAnimationFrame(this.raf);
  }

  private resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.floor(rect.width));
    const h = Math.max(1, Math.floor(rect.height));
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = w;
    this.height = h;
    this.canvas.width = Math.floor(w * this.dpr);
    this.canvas.height = Math.floor(h * this.dpr);
    this.engine.setViewport(this.sessionId, w, h);
    this.requestDraw();
  }

  private requestDraw(): void {
    if (this.disposed || this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.draw();
    });
  }

  private session(): Session | null {
    const s = this.engine.sessions.find((x) => x.id === this.sessionId);
    if (!s || s.id !== this.engine.activeSessionId) return null;
    return s;
  }

  private draw(): void {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    ctx.fillStyle = BG;
    ctx.fillRect(0, 0, this.width, this.height);
    const s = this.session();
    if (!s) return;
    const W = (p: Vec2) => this.engine.worldToScreen(s, p);
    const doc = s.doc;

    if (doc.state.settings.gridVisible) this.drawGrid(s, W);
    this.drawAxes(s, W);
    this.drawGisLayers(doc, W);
    this.drawSurfaces(doc, W, s.view.scale);
    this.drawAlignments(doc, W);

    const ordered = doc.orderedLayers();
    const rank = new Map<string, number>();
    ordered.forEach((l, i) => rank.set(l.id, i));
    const vb = this.viewportWorldBounds(s.view.scale);
    // Spatial index: only entities whose bounding box overlaps the viewport are drawn.
    const candidates = vb
      ? entityIndexFor(doc).query(vb.minX, vb.minY, vb.maxX, vb.maxY)
      : doc.entityList();
    const entities = candidates.filter((e) => doc.isEntityVisible(e));
    entities.sort((a, b) => (rank.get(a.layerId) ?? 0) - (rank.get(b.layerId) ?? 0));
    const selected = s.selection;

    for (const e of entities) {
      const layer = doc.getLayer(e.layerId);
      if (!layer) continue;
      this.drawEntity(e, layer, W, s.view.scale, selected.has(e.id), s.hoverId === e.id, doc.state.settings.showPointLabels);
    }

    this.drawGeorefPreview(entities, W, s.view.scale);

    // Grips for selected entities
    ctx.save();
    for (const e of entities) {
      if (!selected.has(e.id)) continue;
      for (const p of geometryGripPoints(e.geometry)) {
        const q = W(p);
        ctx.fillStyle = BG;
        ctx.strokeStyle = ACCENT;
        ctx.lineWidth = 1.5;
        ctx.fillRect(q.x - 3.5, q.y - 3.5, 7, 7);
        ctx.strokeRect(q.x - 3.5, q.y - 3.5, 7, 7);
      }
    }
    ctx.restore();

    this.drawPreview(s, W);
    this.drawMarkups(doc, W);
    if (this.engine.selectionBox) this.drawSelectionBox(s, W, this.engine.selectionBox);
    if (this.engine.snap && this.engine.previewPoint) {
      this.drawSnapMarker(s, W, this.engine.snap.type, this.engine.previewPoint);
    }
    if (this.engine.cursorWorld && !this.engine.selectionBox) {
      const c = W(this.engine.cursorWorld);
      if (c.x >= 0 && c.y >= 0 && c.x <= this.width && c.y <= this.height) {
        ctx.save();
        ctx.strokeStyle = 'rgba(160, 230, 226, 0.35)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(c.x, 0);
        ctx.lineTo(c.x, this.height);
        ctx.moveTo(0, c.y);
        ctx.lineTo(this.width, c.y);
        ctx.stroke();
        ctx.restore();
      }
    }
    this.drawUcs();
  }

  private drawGrid(s: Session, W: (p: Vec2) => Vec2): void {
    const ctx = this.ctx;
    const gs = s.doc.state.settings.gridSpacing > 0 ? s.doc.state.settings.gridSpacing : 10;
    let step = gs;
    let guard = 0;
    while (step * s.view.scale < 14 && guard++ < 12) step *= 10;
    guard = 0;
    while (step * s.view.scale > 1400 && guard++ < 12) step /= 10;
    const pxStep = step * s.view.scale;
    const tl = this.engine.screenToWorld(s, { x: 0, y: 0 });
    const br = this.engine.screenToWorld(s, { x: this.width, y: this.height });
    const minX = Math.min(tl.x, br.x);
    const maxX = Math.max(tl.x, br.x);
    const minY = Math.min(tl.y, br.y);
    const maxY = Math.max(tl.y, br.y);
    const startX = Math.floor(minX / step) * step;
    const startY = Math.floor(minY / step) * step;
    const cols = Math.floor((maxX - startX) / step) + 1;
    const rows = Math.floor((maxY - startY) / step) + 1;
    if (cols > 2000 || rows > 2000) return;

    ctx.save();
    ctx.lineWidth = 1;
    if (pxStep >= 12) {
      ctx.strokeStyle = '#0c3136';
      ctx.beginPath();
      for (let i = 0; i < cols; i++) {
        const x = Math.round(W({ x: startX + i * step, y: 0 }).x) + 0.5;
        ctx.moveTo(x, 0);
        ctx.lineTo(x, this.height);
      }
      for (let j = 0; j < rows; j++) {
        const y = Math.round(W({ x: 0, y: startY + j * step }).y) + 0.5;
        ctx.moveTo(0, y);
        ctx.lineTo(this.width, y);
      }
      ctx.stroke();
    }
    ctx.strokeStyle = '#12474d';
    ctx.beginPath();
    const major = 5;
    for (let i = 0; i < cols; i++) {
      const k = Math.round((startX + i * step) / step);
      if (k % major !== 0) continue;
      const x = Math.round(W({ x: startX + i * step, y: 0 }).x) + 0.5;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, this.height);
    }
    for (let j = 0; j < rows; j++) {
      const k = Math.round((startY + j * step) / step);
      if (k % major !== 0) continue;
      const y = Math.round(W({ x: 0, y: startY + j * step }).y) + 0.5;
      ctx.moveTo(0, y);
      ctx.lineTo(this.width, y);
    }
    ctx.stroke();
    ctx.restore();
  }

  private drawAxes(s: Session, W: (p: Vec2) => Vec2): void {
    const ctx = this.ctx;
    const o = W({ x: 0, y: 0 });
    ctx.save();
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = 'rgba(255, 120, 120, 0.45)';
    ctx.beginPath();
    ctx.moveTo(0, o.y + 0.5);
    ctx.lineTo(this.width, o.y + 0.5);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(120, 255, 170, 0.45)';
    ctx.beginPath();
    ctx.moveTo(o.x + 0.5, 0);
    ctx.lineTo(o.x + 0.5, this.height);
    ctx.stroke();
    ctx.restore();
    void s;
  }

  private color(e: Entity, layer: Layer): string {
    return e.color ?? layer.color;
  }

  private gisDisplayFeatures(doc: DrawingDocument, layer: GisLayer): GisFeature[] {
    const key = `${layer.modifiedAt}|${doc.state.crs ?? 'none'}|${layer.crs ?? 'none'}`;
    const hit = this.gisCache.get(layer.id);
    if (hit && hit.key === key) return hit.features;
    const res = gisLayerDisplay(layer, doc.state.crs);
    const features = res.ok ? res.features : [];
    this.gisCache.set(layer.id, { key, features });
    return features;
  }

  private traceGisGeometry(g: GisGeometry, W: (p: Vec2) => Vec2, pr: number): void {
    const ctx = this.ctx;
    const P = (p: number[]) => W({ x: p[0], y: p[1] });
    const ring = (pts: number[][]) => {
      pts.forEach((p, i) => {
        const q = P(p);
        if (i === 0) ctx.moveTo(q.x, q.y);
        else ctx.lineTo(q.x, q.y);
      });
      ctx.closePath();
    };
    ctx.beginPath();
    switch (g.type) {
      case 'Point': {
        const q = P(g.coordinates as number[]);
        ctx.arc(q.x, q.y, pr, 0, Math.PI * 2);
        ctx.fill();
        break;
      }
      case 'MultiPoint': {
        for (const p of g.coordinates as number[][]) {
          const q = P(p);
          ctx.moveTo(q.x + pr, q.y);
          ctx.arc(q.x, q.y, pr, 0, Math.PI * 2);
        }
        ctx.fill();
        break;
      }
      case 'LineString': {
        (g.coordinates as number[][]).forEach((p, i) => {
          const q = P(p);
          if (i === 0) ctx.moveTo(q.x, q.y);
          else ctx.lineTo(q.x, q.y);
        });
        ctx.stroke();
        break;
      }
      case 'MultiLineString': {
        for (const line of g.coordinates as number[][][]) {
          line.forEach((p, i) => {
            const q = P(p);
            if (i === 0) ctx.moveTo(q.x, q.y);
            else ctx.lineTo(q.x, q.y);
          });
        }
        ctx.stroke();
        break;
      }
      case 'Polygon': {
        for (const r of g.coordinates as number[][][]) ring(r);
        ctx.fill('evenodd');
        ctx.stroke();
        break;
      }
      case 'MultiPolygon': {
        for (const poly of g.coordinates as number[][][][]) {
          for (const r of poly) ring(r);
        }
        ctx.fill('evenodd');
        ctx.stroke();
        break;
      }
    }
  }

  /** Non-destructive georeferencing preview: dashed ghost of the transformed drawing. */
  private drawGeorefPreview(entities: Entity[], W: (p: Vec2) => Vec2, scale: number): void {
    const t = this.engine.georefPreview;
    if (!t) return;
    const ctx = this.ctx;
    ctx.save();
    ctx.strokeStyle = '#ff9f1c';
    ctx.lineWidth = 1.4;
    ctx.lineJoin = 'round';
    ctx.setLineDash([7, 5]);
    ctx.globalAlpha = 0.95;
    for (const e of entities) {
      let g: Geometry;
      try {
        g = transformGeometryGeoref(e.geometry, t).geometry;
      } catch {
        continue;
      }
      if (g.kind === 'text') {
        const q = W(g.at);
        ctx.beginPath();
        ctx.moveTo(q.x - 4, q.y);
        ctx.lineTo(q.x + 4, q.y);
        ctx.moveTo(q.x, q.y - 4);
        ctx.lineTo(q.x, q.y + 4);
        ctx.stroke();
        continue;
      }
      this.tracePath(g, W, scale);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawGisLayers(doc: DrawingDocument, W: (p: Vec2) => Vec2): void {
    const layers = doc.orderedGisLayers();
    if (!layers.length) return;
    const session = this.session();
    const vb = session ? this.viewportWorldBounds(session.view.scale) : null;
    const ctx = this.ctx;
    for (const layer of layers) {
      if (!layer.visible) continue;
      const features = this.gisDisplayFeatures(doc, layer);
      if (!features.length) continue;
      const visible = vb ? features.filter((f) => this.intersectsBounds(gisGeometryBounds(f.geometry), vb)) : features;
      if (!visible.length) continue;
      ctx.save();
      ctx.globalAlpha = layer.opacity;
      ctx.strokeStyle = layer.color;
      ctx.fillStyle = layer.color;
      ctx.lineWidth = Math.max(1, layer.lineWidth);
      ctx.lineJoin = 'round';
      for (const f of visible) this.traceGisGeometry(f.geometry, W, layer.pointRadius);
      ctx.restore();
    }
  }

  /** 2D terrain overlay: TIN edges, contours, boundary, breaklines and survey points. Read-only view. */
  private drawSurfaces(doc: DrawingDocument, W: (p: Vec2) => Vec2, scale: number): void {
    const surfaces = doc.orderedSurfaces();
    if (!surfaces.length) return;
    const session = this.session();
    const vb = session ? this.viewportWorldBounds(session.view.scale) : null;
    const ctx = this.ctx;
    const strokePolyline = (pts: Vec2[], closed: boolean, close: boolean) => {
      if (pts.length < 2) return;
      ctx.beginPath();
      pts.forEach((p, i) => {
        const q = W(p);
        if (i === 0) ctx.moveTo(q.x, q.y);
        else ctx.lineTo(q.x, q.y);
      });
      if (closed && close) ctx.closePath();
      ctx.stroke();
    };
    for (const s of surfaces) {
      if (!s.points.length && !s.triangles.length) continue;
      if (vb && !this.intersectsBounds(this.surfaceWorldBounds(s), vb)) continue;
      const selected = this.engine.selectedSurfaceId === s.id;
      const display = { showTin: true, showPoints: true, showBreaklines: true, showContours: true, showBoundary: true, ...(s.display ?? {}) };
      ctx.save();
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';

      if (display.showTin !== false && s.triangles.length && s.triangles.length <= 8000) {
        ctx.strokeStyle = selected ? 'rgba(160, 230, 226, 0.35)' : 'rgba(110, 211, 203, 0.2)';
        ctx.lineWidth = 0.6;
        ctx.beginPath();
        for (const t of s.triangles) {
          const a = W(s.points[t.a]);
          const b = W(s.points[t.b]);
          const c = W(s.points[t.c]);
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.lineTo(c.x, c.y);
          ctx.closePath();
        }
        ctx.stroke();
      }

      if (display.showBoundary !== false && s.boundary) {
        ctx.strokeStyle = selected ? '#ffffff' : '#63e6ff';
        ctx.lineWidth = selected ? 2.2 : 1.5;
        ctx.setLineDash([8, 5]);
        strokePolyline(s.boundary.vertices, true, true);
        ctx.setLineDash([]);
      }
      if (display.showBoundary !== false) {
        ctx.strokeStyle = '#ff7a7a';
        ctx.lineWidth = 1.4;
        ctx.setLineDash([5, 4]);
        for (const h of s.holes) strokePolyline(h.vertices, true, true);
        ctx.setLineDash([]);
      }
      if (display.showBreaklines !== false) {
        ctx.strokeStyle = '#ffb347';
        ctx.lineWidth = 1.8;
        for (const b of s.breaklines) strokePolyline(b.vertices, b.closed && b.vertices.length >= 3, true);
      }

      if (display.showContours !== false && s.contours) {
        for (const line of s.contours.lines) {
          if (line.points.length < 2) continue;
          ctx.strokeStyle = line.major ? (selected ? '#ffe08a' : '#ffd166') : 'rgba(143, 211, 199, 0.78)';
          ctx.lineWidth = (line.major ? 1.7 : 0.9) + (selected ? 0.4 : 0);
          strokePolyline(line.points, line.closed, true);
        }
        if (scale > 0) {
          ctx.fillStyle = '#ffe6a3';
          ctx.font = '10px ui-monospace, Menlo, Consolas, monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          for (const line of s.contours.lines) {
            if (!line.major) continue;
            const q = W(line.labelAt);
            if (q.x < -30 || q.y < -15 || q.x > this.width + 30 || q.y > this.height + 15) continue;
            ctx.fillStyle = BG;
            const text = formatLevel(line.level);
            const w = ctx.measureText(text).width + 4;
            ctx.fillRect(q.x - w / 2, q.y - 7, w, 13);
            ctx.fillStyle = '#ffe6a3';
            ctx.fillText(text, q.x, q.y);
          }
        }
      }

      if (display.showPoints !== false) {
        ctx.fillStyle = selected ? '#ffffff' : '#ffe08a';
        for (const p of s.points) {
          const q = W(p);
          if (q.x < -4 || q.y < -4 || q.x > this.width + 4 || q.y > this.height + 4) continue;
          ctx.beginPath();
          ctx.arc(q.x, q.y, selected ? 2.4 : 2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
    }
  }

  private drawAlignments(doc: DrawingDocument, W: (p: Vec2) => Vec2): void {
    const alignments = doc.orderedAlignments();
    if (!alignments.length) return;
    const session = this.session();
    const vb = session ? this.viewportWorldBounds(session.view.scale) : null;
    const ctx = this.ctx;
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (const a of alignments) {
      if (vb && !this.intersectsBounds(this.alignmentWorldBounds(a), vb)) continue;
      const L = alignmentLength(a);
      const steps = Math.max(2, Math.ceil(L));
      const pts: Vec2[] = [];
      for (let i = 0; i <= steps; i++) {
        const d = (i / steps) * L;
        const p = pointAtAlignment(a, distanceToStationValue(a, d));
        pts.push({ x: p.x, y: p.y });
      }
      if (pts.length < 2) continue;
      ctx.strokeStyle = this.engine.selectedAlignmentId === a.id ? '#48f2e2' : '#a3e635';
      ctx.lineWidth = this.engine.selectedAlignmentId === a.id ? 2.2 : 1.6;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      pts.forEach((p, i) => {
        const q = W(p);
        if (i === 0) ctx.moveTo(q.x, q.y);
        else ctx.lineTo(q.x, q.y);
      });
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  private tracePath(g: Geometry, W: (p: Vec2) => Vec2, scale: number): void {
    const ctx = this.ctx;
    ctx.beginPath();
    if (g.kind === 'line') {
      const a = W(g.a);
      const b = W(g.b);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    } else if (g.kind === 'polyline') {
      g.vertices.forEach((v, i) => {
        const q = W(v);
        if (i === 0) ctx.moveTo(q.x, q.y);
        else ctx.lineTo(q.x, q.y);
      });
      if (g.closed && g.vertices.length > 1) ctx.closePath();
    } else if (g.kind === 'circle') {
      const c = W(g.c);
      ctx.arc(c.x, c.y, Math.max(g.r * scale, 0.5), 0, Math.PI * 2);
    } else if (g.kind === 'arc') {
      const c = W(g.c);
      ctx.arc(c.x, c.y, Math.max(g.r * scale, 0.5), -g.start, -g.end, g.ccw);
    } else if (g.kind === 'point') {
      const c = W({ x: g.x, y: g.y });
      ctx.moveTo(c.x - 3.5, c.y);
      ctx.lineTo(c.x + 3.5, c.y);
      ctx.moveTo(c.x, c.y - 3.5);
      ctx.lineTo(c.x, c.y + 3.5);
    } else if (g.kind === 'hatch' || g.kind === 'dimension') {
      for (const [a, b] of geometrySegments(g)) {
        const qa = W(a);
        const qb = W(b);
        ctx.moveTo(qa.x, qa.y);
        ctx.lineTo(qb.x, qb.y);
      }
    }
  }

  private intersectsBounds(b: Bounds | null, vb: Bounds | null): boolean {
    if (!b || !vb) return true;
    return b.maxX >= vb.minX && b.minX <= vb.maxX && b.maxY >= vb.minY && b.minY <= vb.maxY;
  }

  private viewportWorldBounds(scale: number): Bounds | null {
    const s = this.session();
    if (!s) return null;
    const tl = this.engine.screenToWorld(s, { x: 0, y: 0 });
    const br = this.engine.screenToWorld(s, { x: this.width, y: this.height });
    const margin = this.cullMarginPx / Math.max(scale || s.view.scale, 1e-6);
    return {
      minX: Math.min(tl.x, br.x) - margin,
      minY: Math.min(tl.y, br.y) - margin,
      maxX: Math.max(tl.x, br.x) + margin,
      maxY: Math.max(tl.y, br.y) + margin,
    };
  }

  private surfaceWorldBounds(surf: TerrainSurface): Bounds | null {
    const upd = (p: { x: number; y: number }, state: { minX: number; minY: number; maxX: number; maxY: number }) => {
      if (p.x < state.minX) state.minX = p.x;
      if (p.y < state.minY) state.minY = p.y;
      if (p.x > state.maxX) state.maxX = p.x;
      if (p.y > state.maxY) state.maxY = p.y;
    };
    const state = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const p of surf.points ?? []) upd(p, state);
    if (surf.boundary) for (const v of surf.boundary.vertices) upd(v, state);
    for (const h of surf.holes ?? []) for (const v of h.vertices) upd(v, state);
    for (const b of surf.breaklines ?? []) for (const v of b.vertices) upd(v, state);
    if (!isFinite(state.minX)) return null;
    return { minX: state.minX, minY: state.minY, maxX: state.maxX, maxY: state.maxY };
  }

  private alignmentWorldBounds(a: Alignment): Bounds | null {
    const state = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    const upd = (p: { x: number; y: number }) => {
      if (p.x < state.minX) state.minX = p.x;
      if (p.y < state.minY) state.minY = p.y;
      if (p.x > state.maxX) state.maxX = p.x;
      if (p.y > state.maxY) state.maxY = p.y;
    };
    for (const e of a.entities ?? []) {
      if (e.kind === 'tangent') { upd(e.start); upd(e.end); }
      else if (e.kind === 'circular') {
        upd({ x: e.center.x - e.radius, y: e.center.y - e.radius });
        upd({ x: e.center.x + e.radius, y: e.center.y + e.radius });
        upd(e.start); upd(e.end);
      }       else if (e.kind === 'spiral') {
        const L = e.length > 0 ? e.length : 0;
        const steps = 16;
        for (let i = 0; i <= steps; i++) upd(pointAtEntity(e, (i / steps) * L));
      }
    }
    if (!isFinite(state.minX)) return null;
    return { minX: state.minX, minY: state.minY, maxX: state.maxX, maxY: state.maxY };
  }

  private drawEntity(
    e: Entity,
    layer: Layer,
    W: (p: Vec2) => Vec2,
    scale: number,
    selected: boolean,
    hover: boolean,
    showPointLabels: boolean,
  ): void {
    const ctx = this.ctx;
    const g = e.geometry;
    const baseColor = this.color(e, layer);
    const alpha = Math.max(0.05, 1 - layer.transparency);
    const weight = Math.max(1, Math.min(7, layer.lineWeight * 2.6));

    if (g.kind === 'text') {
      const fontPx = g.height * scale;
      const s = W(g.at);
      ctx.save();
      ctx.globalAlpha = alpha;
      if (fontPx >= 2 && fontPx < 4000) {
        ctx.translate(s.x, s.y);
        if (g.rotation) ctx.rotate(-g.rotation);
        ctx.font = `${fontPx}px "Segoe UI", Arial, sans-serif`;
        ctx.textBaseline = 'alphabetic';
        ctx.textAlign = 'left';
        if (selected) {
          ctx.fillStyle = ACCENT;
          ctx.shadowColor = ACCENT;
          ctx.shadowBlur = 8;
        } else {
          ctx.fillStyle = baseColor;
        }
        const lines = textLines(g.text);
        const lh = textLineHeight(g.height) * scale;
        lines.forEach((line, i) => ctx.fillText(line, 0, i * lh));
      } else {
        // Too small to read: draw a marker so the text is still visible.
        ctx.fillStyle = baseColor;
        ctx.fillRect(s.x, s.y - 2, 2, 2);
      }
      ctx.restore();
      if (hover) {
        ctx.save();
        ctx.strokeStyle = 'rgba(255,255,255,0.5)';
        ctx.lineWidth = 1;
        const size = textBlockSize(g.text, g.height);
        ctx.strokeRect(s.x, s.y, size.width * scale, size.height * scale);
        ctx.restore();
      }
      return;
    }

    if (g.kind === 'hatch') {
      const color = selected ? ACCENT : baseColor;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      g.boundary.forEach((p, i) => {
        const q = W(p);
        if (i === 0) ctx.moveTo(q.x, q.y);
        else ctx.lineTo(q.x, q.y);
      });
      ctx.closePath();
      if (g.pattern === 'solid') {
        ctx.globalAlpha = alpha * 0.4;
        ctx.fillStyle = color;
        ctx.fill();
      }
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = color;
      ctx.lineWidth = selected ? weight + 1.5 : weight;
      ctx.setLineDash([]);
      if (selected) {
        ctx.shadowColor = ACCENT;
        ctx.shadowBlur = 8;
      }
      ctx.stroke();
      if (g.pattern !== 'solid') {
        const lw = Math.max(1, (selected ? weight + 1.5 : weight) * 0.6);
        ctx.lineWidth = lw;
        ctx.beginPath();
        for (const [a, b] of hatchLines(g)) {
          const qa = W(a);
          const qb = W(b);
          ctx.moveTo(qa.x, qa.y);
          ctx.lineTo(qb.x, qb.y);
        }
        ctx.stroke();
      }
      ctx.restore();
      if (hover && !selected) {
        ctx.save();
        ctx.strokeStyle = 'rgba(255,255,255,0.55)';
        ctx.lineWidth = weight + 1.5;
        ctx.beginPath();
        g.boundary.forEach((p, i) => {
          const q = W(p);
          if (i === 0) ctx.moveTo(q.x, q.y);
          else ctx.lineTo(q.x, q.y);
        });
        ctx.closePath();
        ctx.stroke();
        ctx.restore();
      }
      return;
    }

    if (g.kind === 'dimension') {
      const parts = dimensionParts(g, e.units);
      const color = selected ? ACCENT : baseColor;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = selected ? weight + 1.5 : weight;
      if (selected) {
        ctx.shadowColor = ACCENT;
        ctx.shadowBlur = 8;
      }
      ctx.beginPath();
      for (const [a, b] of parts.lines) {
        const qa = W(a);
        const qb = W(b);
        ctx.moveTo(qa.x, qa.y);
        ctx.lineTo(qb.x, qb.y);
      }
      ctx.stroke();
      const tp = parts.text;
      const fontPx = tp.height * scale;
      if (fontPx >= 2 && fontPx < 4000) {
        const q = W(tp.at);
        ctx.translate(q.x, q.y);
        if (tp.rotation) ctx.rotate(-tp.rotation);
        ctx.font = `${fontPx}px "Segoe UI", Arial, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'alphabetic';
        ctx.fillText(tp.text, 0, 0);
      }
      ctx.restore();
      if (hover && !selected) {
        ctx.save();
        ctx.strokeStyle = 'rgba(255,255,255,0.55)';
        ctx.lineWidth = weight + 1.5;
        ctx.beginPath();
        for (const [a, b] of parts.lines) {
          const qa = W(a);
          const qb = W(b);
          ctx.moveTo(qa.x, qa.y);
          ctx.lineTo(qb.x, qb.y);
        }
        ctx.stroke();
        ctx.restore();
      }
      return;
    }

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.setLineDash(selected ? [] : DASH_PX[layer.lineType] ?? []);
    const color = selected ? ACCENT : baseColor;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = selected ? weight + 1.5 : weight;
    if (selected) {
      ctx.shadowColor = ACCENT;
      ctx.shadowBlur = 8;
    }
    this.tracePath(g, W, scale);
    ctx.stroke();
    if (g.kind === 'point') {
      const p = W({ x: g.x, y: g.y });
      ctx.fillRect(p.x - 1.5, p.y - 1.5, 3, 3);
    }
    ctx.restore();

    if (g.kind === 'point' && showPointLabels && typeof e.properties?.pointNo === 'string' && e.properties.pointNo) {
      const p = W({ x: g.x, y: g.y });
      ctx.save();
      ctx.globalAlpha = Math.min(1, alpha);
      ctx.fillStyle = selected ? ACCENT : baseColor;
      ctx.font = '11px "Segoe UI", Arial, sans-serif';
      ctx.textBaseline = 'bottom';
      ctx.fillText(String(e.properties.pointNo), p.x + 6, p.y - 5);
      ctx.restore();
    }

    if (hover && !selected) {
      ctx.save();
      ctx.globalAlpha = Math.min(1, alpha + 0.2);
      ctx.strokeStyle = 'rgba(255,255,255,0.55)';
      ctx.lineWidth = weight + 1.5;
      ctx.setLineDash([]);
      this.tracePath(g, W, scale);
      ctx.stroke();
      ctx.restore();
    }
  }

  private previewPath(points: Vec2[], W: (p: Vec2) => Vec2): void {
    const ctx = this.ctx;
    ctx.beginPath();
    points.forEach((p, i) => {
      const q = W(p);
      if (i === 0) ctx.moveTo(q.x, q.y);
      else ctx.lineTo(q.x, q.y);
    });
    ctx.stroke();
  }

  private drawPreview(s: Session, W: (p: Vec2) => Vec2): void {
    const p = this.engine.pending;
    if (!p || p.kind !== 'point') return;
    const rubber = p.opts.rubber;
    const cursor = this.engine.previewPoint ?? this.engine.cursorWorld;
    if (!rubber || !cursor) return;
    const ctx = this.ctx;
    ctx.save();
    ctx.strokeStyle = '#7ff5ea';
    ctx.lineWidth = 1.2;
    ctx.setLineDash([6, 4]);
    switch (rubber.kind) {
      case 'line':
        if (rubber.from) this.previewPath([rubber.from, cursor], W);
        break;
      case 'polyline':
        this.previewPath([...(rubber.points ?? []), cursor], W);
        break;
      case 'circle': {
        const center = rubber.center ?? cursor;
        const c = W(center);
        const r = Math.max(dist(center, cursor) * s.view.scale, 0.5);
        ctx.beginPath();
        ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
        ctx.stroke();
        break;
      }
      case 'rect': {
        if (!rubber.from) break;
        const a = rubber.from;
        const corners: Vec2[] = [
          { x: a.x, y: a.y },
          { x: cursor.x, y: a.y },
          { x: cursor.x, y: cursor.y },
          { x: a.x, y: cursor.y },
          { x: a.x, y: a.y },
        ];
        this.previewPath(corners, W);
        break;
      }
      case 'arc3': {
        if (!rubber.p1 || !rubber.p2) break;
        const arc = arcFrom3Points(rubber.p1, rubber.p2, cursor);
        if (!arc) break;
        const c = W(arc.c);
        ctx.beginPath();
        ctx.arc(c.x, c.y, Math.max(arc.r * s.view.scale, 0.5), -arc.start, -arc.end, arc.ccw);
        ctx.stroke();
        break;
      }
    }
    ctx.restore();
  }

  private drawMarkups(doc: DrawingDocument, W: (p: Vec2) => Vec2): void {
    const pins = doc.state.markups;
    if (!pins.length) return;
    const ctx = this.ctx;
    const colors = {
      open: '#ff5c5c',
      'in-progress': '#ffb454',
      resolved: '#35d07f',
    } as const;
    ctx.save();
    ctx.font = 'bold 11px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const pin of pins) {
      const p = W({ x: pin.x, y: pin.y });
      if (p.x < -40 || p.y < -40 || p.x > this.width + 40 || p.y > this.height + 40) continue;
      const color = colors[pin.status];
      const cy = p.y - 28;
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x, cy + 12);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(p.x, p.y, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(p.x, cy, 13, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = BG;
      ctx.stroke();
      ctx.fillStyle = '#04201f';
      ctx.fillText(String(pin.number), p.x, cy + 0.5);
    }
    ctx.restore();
  }

  private drawSelectionBox(
    s: Session,
    W: (p: Vec2) => Vec2,
    box: { a: Vec2; b: Vec2; mode: 'window' | 'crossing' },
  ): void {
    const ctx = this.ctx;
    const a = W(box.a);
    const b = W(box.b);
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    const w = Math.abs(b.x - a.x);
    const h = Math.abs(b.y - a.y);
    ctx.save();
    if (box.mode === 'window') {
      ctx.fillStyle = 'rgba(72, 242, 226, 0.10)';
      ctx.strokeStyle = ACCENT;
      ctx.setLineDash([]);
    } else {
      ctx.fillStyle = 'rgba(91, 227, 125, 0.10)';
      ctx.strokeStyle = '#5be37d';
      ctx.setLineDash([6, 4]);
    }
    ctx.fillRect(x, y, w, h);
    ctx.lineWidth = 1.2;
    ctx.strokeRect(x, y, w, h);
    ctx.restore();
    void s;
  }

  private drawSnapMarker(s: Session, W: (p: Vec2) => Vec2, type: string, point: Vec2): void {
    const ctx = this.ctx;
    const q = W(point);
    const r = 6;
    ctx.save();
    ctx.strokeStyle = SNAP_COLOR;
    ctx.lineWidth = 2;
    ctx.beginPath();
    if (type === 'center') {
      ctx.arc(q.x, q.y, r, 0, Math.PI * 2);
    } else if (type === 'midpoint') {
      ctx.moveTo(q.x, q.y - r);
      ctx.lineTo(q.x + r, q.y + r);
      ctx.lineTo(q.x - r, q.y + r);
      ctx.closePath();
    } else if (type === 'intersection') {
      ctx.moveTo(q.x - r, q.y - r);
      ctx.lineTo(q.x + r, q.y + r);
      ctx.moveTo(q.x + r, q.y - r);
      ctx.lineTo(q.x - r, q.y + r);
    } else if (type === 'quadrant') {
      ctx.moveTo(q.x, q.y - r);
      ctx.lineTo(q.x + r, q.y);
      ctx.lineTo(q.x, q.y + r);
      ctx.lineTo(q.x - r, q.y);
      ctx.closePath();
    } else if (type === 'perpendicular') {
      ctx.moveTo(q.x - r, q.y - r);
      ctx.lineTo(q.x - r, q.y + r);
      ctx.lineTo(q.x + r, q.y + r);
      ctx.moveTo(q.x - r, q.y);
      ctx.lineTo(q.x - 2, q.y);
      ctx.lineTo(q.x - 2, q.y + r - 2);
    } else if (type === 'tangent') {
      ctx.arc(q.x, q.y, r, 0, Math.PI * 2);
      ctx.moveTo(q.x - r - 3, q.y + r);
      ctx.lineTo(q.x + r + 3, q.y + r);
    } else if (type === 'nearest') {
      ctx.moveTo(q.x - r, q.y - r);
      ctx.lineTo(q.x + r, q.y - r);
      ctx.lineTo(q.x - r, q.y + r);
      ctx.lineTo(q.x + r, q.y + r);
      ctx.closePath();
    } else if (type === 'grid') {
      ctx.moveTo(q.x - 3, q.y);
      ctx.lineTo(q.x + 3, q.y);
      ctx.moveTo(q.x, q.y - 3);
      ctx.lineTo(q.x, q.y + 3);
    } else {
      ctx.rect(q.x - r, q.y - r, r * 2, r * 2);
    }
    ctx.stroke();
    const label = SNAP_LABEL[type] ?? type.toUpperCase();
    ctx.font = '10px "Segoe UI", Arial, sans-serif';
    ctx.fillStyle = SNAP_COLOR;
    ctx.fillText(label, q.x + r + 4, q.y - r - 3);
    ctx.restore();
    void s;
  }

  private drawUcs(): void {
    const ctx = this.ctx;
    const x0 = 34;
    const y0 = this.height - 30;
    ctx.save();
    ctx.lineWidth = 1.5;
    ctx.font = '10px "Segoe UI", Arial, sans-serif';
    ctx.strokeStyle = '#ff8a8a';
    ctx.fillStyle = '#ff8a8a';
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x0 + 24, y0);
    ctx.stroke();
    ctx.fillText('X', x0 + 28, y0 + 4);
    ctx.strokeStyle = '#7df2a6';
    ctx.fillStyle = '#7df2a6';
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x0, y0 - 24);
    ctx.stroke();
    ctx.fillText('Y', x0 - 4, y0 - 28);
    ctx.restore();
  }
}

export { sampleGeometry };
