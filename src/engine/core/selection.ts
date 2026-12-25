/** Selection: point pick, window (fully inside) and crossing (touching or inside). */
import {
  bboxContainsBox,
  bboxContainsPoint,
  bboxIntersects,
  dist,
  type BBox,
  type Vec2,
} from './vec';
import {
  arcContainsAngle,
  closestPointOnGeometry,
  distanceToGeometry,
  geometryBBox,
  geometrySegments,
  lineCircleIntersection,
  lineLineIntersection,
} from './geometry';
import type { Entity } from './types';

export function rectFromPoints(a: Vec2, b: Vec2): BBox {
  return {
    minX: Math.min(a.x, b.x),
    minY: Math.min(a.y, b.y),
    maxX: Math.max(a.x, b.x),
    maxY: Math.max(a.y, b.y),
  };
}

/** Pick the entity nearest to the point within tolerance. Later entities win ties (drawn on top). */
export function hitTest(entities: Entity[], p: Vec2, tolerance: number): Entity | null {
  let best: Entity | null = null;
  let bestD = tolerance;
  for (const e of entities) {
    const g = e.geometry;
    const d = g.kind === 'point' ? dist(p, { x: g.x, y: g.y }) : distanceToGeometry(g, p);
    if (d <= bestD) {
      bestD = d;
      best = e;
    }
  }
  return best;
}

function pointInRect(p: Vec2, rect: BBox): boolean {
  return bboxContainsPoint(rect, p);
}

function segmentTouchesRect(a: Vec2, b: Vec2, rect: BBox): boolean {
  if (pointInRect(a, rect) || pointInRect(b, rect)) return true;
  const corners: Vec2[] = [
    { x: rect.minX, y: rect.minY },
    { x: rect.maxX, y: rect.minY },
    { x: rect.maxX, y: rect.maxY },
    { x: rect.minX, y: rect.maxY },
  ];
  for (let i = 0; i < 4; i++) {
    if (lineLineIntersection(a, b, corners[i], corners[(i + 1) % 4])) return true;
  }
  return false;
}

/** True when the entity is inside the rectangle or crosses its boundary. */
export function entityTouchesRect(e: Entity, rect: BBox): boolean {
  const g = e.geometry;
  const bb = geometryBBox(g);
  if (!bboxIntersects(bb, rect)) return false;
  if (g.kind === 'point') return pointInRect({ x: g.x, y: g.y }, rect);
  if (g.kind === 'text') return true;
  if (bboxContainsBox(rect, bb)) return true;
  if (g.kind === 'line' || g.kind === 'polyline') {
    for (const [a, b] of geometrySegments(g)) {
      if (segmentTouchesRect(a, b, rect)) return true;
    }
    return false;
  }
  if (g.kind === 'circle' || g.kind === 'arc') {
    if (pointInRect(g.c, rect)) return true;
    const corners: Vec2[] = [
      { x: rect.minX, y: rect.minY },
      { x: rect.maxX, y: rect.minY },
      { x: rect.maxX, y: rect.maxY },
      { x: rect.minX, y: rect.maxY },
    ];
    for (let i = 0; i < 4; i++) {
      const a = corners[i];
      const b = corners[(i + 1) % 4];
      for (const hit of lineCircleIntersection(a, b, g.c, g.r, true)) {
        const ang = Math.atan2(hit.point.y - g.c.y, hit.point.x - g.c.x);
        if (g.kind === 'circle' || arcContainsAngle(g, ang)) return true;
      }
    }
    // Arc or circle endpoint that lies inside the rectangle is caught by bboxContainsBox only
    // when the whole bounding box is inside. Check arc endpoints and sampled extremes explicitly.
    if (g.kind === 'arc') {
      const ends: Vec2[] = [
        { x: g.c.x + g.r * Math.cos(g.start), y: g.c.y + g.r * Math.sin(g.start) },
        { x: g.c.x + g.r * Math.cos(g.end), y: g.c.y + g.r * Math.sin(g.end) },
      ];
      if (ends.some((p) => pointInRect(p, rect))) return true;
    }
    return false;
  }
  return false;
}

export function selectInRect(entities: Entity[], a: Vec2, b: Vec2, mode: 'window' | 'crossing'): Entity[] {
  const rect = rectFromPoints(a, b);
  const out: Entity[] = [];
  for (const e of entities) {
    if (mode === 'window') {
      if (bboxContainsBox(rect, geometryBBox(e.geometry))) out.push(e);
    } else if (entityTouchesRect(e, rect)) {
      out.push(e);
    }
  }
  return out;
}

/** Closest point on an entity, exposed for the UI. */
export function closestPointForEntity(e: Entity, p: Vec2): Vec2 | null {
  return closestPointOnGeometry(e.geometry, p);
}
