/**
 * Object snapping and drawing constraints (ortho, polar, grid snap).
 * The cursor is compared in world units; the caller converts pixel tolerance to world units.
 */
import {
  angleOf,
  bboxContainsPoint,
  bboxExpand,
  bboxIntersects,
  dist,
  dot,
  len,
  mul,
  norm,
  polar,
  sub,
  type Vec2,
} from './vec';
import {
  arcContainsAngle,
  arcEndPoint,
  arcStartPoint,
  closestPointOnGeometry,
  geometryBBox,
  intersectGeometries,
  projectOnLine,
} from './geometry';
import type { DrawingSettings, Entity, ObjectSnapMode } from './types';

export type SnapType = ObjectSnapMode | 'grid';

export interface SnapResult {
  type: SnapType;
  point: Vec2;
  entityId?: string;
  distance: number;
}

export interface SnapOptions {
  entities: Entity[];
  modes: Record<ObjectSnapMode, boolean>;
  osnapEnabled: boolean;
  gridSnapEnabled: boolean;
  gridSpacing: number;
  /** World-space search tolerance. */
  tolerance: number;
  /** Base point used for perpendicular and tangent snaps. */
  reference?: Vec2 | null;
}

const PRIORITY: Record<SnapType, number> = {
  endpoint: 0,
  midpoint: 1,
  center: 2,
  intersection: 3,
  perpendicular: 4,
  tangent: 5,
  quadrant: 6,
  nearest: 7,
  grid: 8,
};

function mid(a: Vec2, b: Vec2): Vec2 {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

export function findSnap(cursor: Vec2, opts: SnapOptions): SnapResult | null {
  const tol = opts.tolerance;
  const cands: SnapResult[] = [];
  const addCand = (type: SnapType, point: Vec2, entityId?: string) => {
    const d = dist(cursor, point);
    if (d <= tol) cands.push({ type, point, entityId, distance: d });
  };

  const nearby: Entity[] = [];
  if (opts.osnapEnabled) {
    for (const e of opts.entities) {
      const bb = bboxExpand(geometryBBox(e.geometry), tol);
      if (!bboxContainsPoint(bb, cursor)) continue;
      nearby.push(e);
      if (nearby.length >= 24) break;
    }
    const modes = opts.modes;
    const ref = opts.reference ?? null;

    for (const e of nearby) {
      const g = e.geometry;
      if (modes.endpoint) {
        if (g.kind === 'line') {
          addCand('endpoint', g.a, e.id);
          addCand('endpoint', g.b, e.id);
        } else if (g.kind === 'polyline') {
          for (const v of g.vertices) addCand('endpoint', v, e.id);
        } else if (g.kind === 'arc') {
          addCand('endpoint', arcStartPoint(g), e.id);
          addCand('endpoint', arcEndPoint(g), e.id);
        } else if (g.kind === 'point') {
          addCand('endpoint', { x: g.x, y: g.y }, e.id);
        }
      }
      if (modes.midpoint) {
        if (g.kind === 'line') {
          addCand('midpoint', mid(g.a, g.b), e.id);
        } else if (g.kind === 'polyline') {
          const n = g.vertices.length;
          const count = g.closed ? n : n - 1;
          for (let i = 0; i < count; i++) {
            addCand('midpoint', mid(g.vertices[i], g.vertices[(i + 1) % n]), e.id);
          }
        }
      }
      if (modes.center && (g.kind === 'circle' || g.kind === 'arc')) {
        addCand('center', g.c, e.id);
      }
      if (modes.quadrant && (g.kind === 'circle' || g.kind === 'arc')) {
        for (const a of [0, Math.PI / 2, Math.PI, (Math.PI * 3) / 2]) {
          if (g.kind === 'arc' && !arcContainsAngle(g, a)) continue;
          addCand('quadrant', { x: g.c.x + g.r * Math.cos(a), y: g.c.y + g.r * Math.sin(a) }, e.id);
        }
      }
      if (modes.perpendicular && ref) {
        if (g.kind === 'line') {
          addCand('perpendicular', projectOnLine(g.a, g.b, ref).point, e.id);
        } else if (g.kind === 'polyline') {
          const n = g.vertices.length;
          const count = g.closed ? n : n - 1;
          for (let i = 0; i < count; i++) {
            addCand('perpendicular', projectOnLine(g.vertices[i], g.vertices[(i + 1) % n], ref).point, e.id);
          }
        } else if (g.kind === 'circle' || g.kind === 'arc') {
          const d = sub(ref, g.c);
          if (len(d) > 1e-9) {
            const u = norm(d);
            for (const s of [1, -1]) {
              const p = { x: g.c.x + u.x * g.r * s, y: g.c.y + u.y * g.r * s };
              if (g.kind === 'circle' || arcContainsAngle(g, angleOf(sub(p, g.c)))) {
                addCand('perpendicular', p, e.id);
              }
            }
          }
        }
      }
      if (modes.tangent && ref && (g.kind === 'circle' || g.kind === 'arc')) {
        const d = dist(ref, g.c);
        if (d > g.r + 1e-9) {
          const base = Math.atan2(ref.y - g.c.y, ref.x - g.c.x);
          const offset = Math.acos(g.r / d);
          for (const s of [1, -1]) {
            const a = base + s * offset;
            if (g.kind === 'circle' || arcContainsAngle(g, a)) {
              addCand('tangent', { x: g.c.x + g.r * Math.cos(a), y: g.c.y + g.r * Math.sin(a) }, e.id);
            }
          }
        }
      }
      if (modes.nearest && (g.kind === 'line' || g.kind === 'polyline' || g.kind === 'circle' || g.kind === 'arc' || g.kind === 'hatch' || g.kind === 'dimension')) {
        const cp = closestPointOnGeometry(g, cursor);
        if (cp) addCand('nearest', cp, e.id);
      }
    }

    if (modes.intersection && nearby.length >= 2) {
      const list = nearby.slice(0, 12);
      for (let i = 0; i < list.length; i++) {
        const bi = bboxExpand(geometryBBox(list[i].geometry), tol);
        for (let j = i + 1; j < list.length; j++) {
          if (!bboxIntersects(bi, geometryBBox(list[j].geometry))) continue;
          for (const p of intersectGeometries(list[i].geometry, list[j].geometry)) {
            addCand('intersection', p);
          }
        }
      }
    }
  }

  if (opts.gridSnapEnabled && opts.gridSpacing > 0) {
    const s = opts.gridSpacing;
    addCand('grid', { x: Math.round(cursor.x / s) * s, y: Math.round(cursor.y / s) * s });
  }

  if (!cands.length) return null;
  cands.sort((a, b) => PRIORITY[a.type] - PRIORITY[b.type] || a.distance - b.distance);
  return cands[0];
}

export interface ConstraintResult {
  point: Vec2;
  snap: SnapResult | null;
}

/** Apply object snap, ortho and polar tracking to a raw cursor point. */
export function constrainPoint(
  raw: Vec2,
  base: Vec2 | null,
  entities: Entity[],
  settings: DrawingSettings,
  tolerance: number,
): ConstraintResult {
  const snap = findSnap(raw, {
    entities,
    modes: settings.snapModes,
    osnapEnabled: settings.osnapEnabled,
    gridSnapEnabled: settings.snapEnabled,
    gridSpacing: settings.snapSpacing,
    tolerance,
    reference: base,
  });
  if (snap) return { point: snap.point, snap };
  if (base) {
    if (settings.orthoEnabled) {
      const dx = raw.x - base.x;
      const dy = raw.y - base.y;
      if (Math.abs(dx) >= Math.abs(dy)) return { point: { x: raw.x, y: base.y }, snap: null };
      return { point: { x: base.x, y: raw.y }, snap: null };
    }
    if (settings.polarEnabled && settings.polarIncrementDeg > 0) {
      const inc = (settings.polarIncrementDeg * Math.PI) / 180;
      const a = Math.round(angleOf(sub(raw, base)) / inc) * inc;
      const d = dist(raw, base);
      return { point: polar(base, a, d), snap: null };
    }
  }
  return { point: raw, snap: null };
}

/** Unused helper exported for snap tests: dot product convenience. */
export const snapMath = { dot, mul };
