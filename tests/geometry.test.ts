import { describe, expect, it } from 'vitest';
import {
  arcContainsAngle,
  arcFrom3Points,
  arcPoint,
  arcSweep,
  circleCircleIntersection,
  closestPointOnGeometry,
  geometryArea,
  geometryBBox,
  geometryLength,
  intersectGeometries,
  lineCircleIntersection,
  lineLineIntersection,
  polygonArea,
  validateGeometry,
} from '../src/engine/core/geometry';
import { dist, type Vec2 } from '../src/engine/core/vec';
import type { ArcGeometry, CircleGeometry, LineGeometry, PolylineGeometry } from '../src/engine/core/types';

const P = (x: number, y: number): Vec2 => ({ x, y });
const near = (a: Vec2, b: Vec2, tol = 1e-6) => dist(a, b) <= tol;

describe('arcs', () => {
  it('builds an arc through three points on the unit circle', () => {
    const arc = arcFrom3Points(P(1, 0), P(0, 1), P(-1, 0))!;
    expect(arc).not.toBeNull();
    expect(near(arc.c, P(0, 0))).toBe(true);
    expect(arc.r).toBeCloseTo(1, 9);
    expect(arc.ccw).toBe(true);
    expect(arcSweep(arc)).toBeCloseTo(Math.PI, 9);
    expect(near(arcPoint(arc, 0), P(1, 0))).toBe(true);
    expect(near(arcPoint(arc, 0.5), P(0, 1))).toBe(true);
    expect(near(arcPoint(arc, 1), P(-1, 0))).toBe(true);
  });

  it('orders a clockwise input as a counter-clockwise arc', () => {
    const arc = arcFrom3Points(P(1, 0), P(0, -1), P(-1, 0))!;
    expect(near(arcPoint(arc, 0.5), P(0, -1))).toBe(true);
    expect(arcSweep(arc)).toBeCloseTo(Math.PI, 9);
  });

  it('returns null for collinear points', () => {
    expect(arcFrom3Points(P(0, 0), P(1, 1), P(2, 2))).toBeNull();
  });

  it('tests angle containment', () => {
    const arc: ArcGeometry = { kind: 'arc', c: P(0, 0), r: 2, start: 0, end: Math.PI / 2, ccw: true };
    expect(arcContainsAngle(arc, Math.PI / 4)).toBe(true);
    expect(arcContainsAngle(arc, Math.PI)).toBe(false);
    expect(arcContainsAngle(arc, -0.01)).toBe(false);
  });
});

describe('bounding boxes', () => {
  it('computes an arc bounding box from endpoints and cardinal points', () => {
    const arc: ArcGeometry = { kind: 'arc', c: P(0, 0), r: 10, start: Math.PI / 2, end: Math.PI, ccw: true };
    const b = geometryBBox(arc);
    expect(b.minX).toBeCloseTo(-10, 9);
    expect(b.minY).toBeCloseTo(0, 9);
    expect(b.maxX).toBeCloseTo(0, 9);
    expect(b.maxY).toBeCloseTo(10, 9);
  });

  it('computes a circle bounding box', () => {
    const c: CircleGeometry = { kind: 'circle', c: P(3, -2), r: 4 };
    const b = geometryBBox(c);
    expect(b).toEqual({ minX: -1, minY: -6, maxX: 7, maxY: 2 });
  });
});

describe('intersections', () => {
  it('intersects crossing line segments', () => {
    const r = lineLineIntersection(P(0, 0), P(10, 0), P(5, -5), P(5, 5));
    expect(r).not.toBeNull();
    expect(near(r!.point, P(5, 0))).toBe(true);
    expect(r!.t).toBeCloseTo(0.5, 9);
  });

  it('rejects parallel and non-overlapping segments', () => {
    expect(lineLineIntersection(P(0, 0), P(10, 0), P(0, 1), P(10, 1))).toBeNull();
    expect(lineLineIntersection(P(0, 0), P(4, 0), P(5, -5), P(5, 5))).toBeNull();
  });

  it('intersects an extended line', () => {
    const r = lineLineIntersection(P(0, 0), P(4, 0), P(5, -5), P(5, 5), true, false);
    expect(r).not.toBeNull();
    expect(near(r!.point, P(5, 0))).toBe(true);
    expect(r!.t).toBeCloseTo(1.25, 9);
  });

  it('intersects a line and a circle', () => {
    const hits = lineCircleIntersection(P(-5, 0), P(5, 0), P(0, 0), 3).map((h) => h.point);
    expect(hits).toHaveLength(2);
    expect(hits.some((p) => near(p, P(-3, 0)))).toBe(true);
    expect(hits.some((p) => near(p, P(3, 0)))).toBe(true);
  });

  it('finds no intersection when the line misses the circle', () => {
    expect(lineCircleIntersection(P(-5, 10), P(5, 10), P(0, 0), 3)).toHaveLength(0);
  });

  it('intersects two circles', () => {
    const pts = circleCircleIntersection(P(0, 0), 5, P(8, 0), 5);
    expect(pts).toHaveLength(2);
    expect(pts.some((p) => near(p, P(4, 3)))).toBe(true);
    expect(pts.some((p) => near(p, P(4, -3)))).toBe(true);
  });

  it('respects arc ranges in geometry intersections', () => {
    const arc: ArcGeometry = { kind: 'arc', c: P(0, 0), r: 5, start: 0, end: Math.PI, ccw: true };
    const line: LineGeometry = { kind: 'line', a: P(0, -10), b: P(0, 10) };
    const hits = intersectGeometries(arc, line);
    expect(hits).toHaveLength(1);
    expect(near(hits[0], P(0, 5))).toBe(true);
  });

  it('intersects polyline segments with a circle', () => {
    const pl: PolylineGeometry = { kind: 'polyline', vertices: [P(-10, 0), P(0, 0), P(0, 10)], closed: false };
    const circle: CircleGeometry = { kind: 'circle', c: P(0, 0), r: 4 };
    const hits = intersectGeometries(pl, circle);
    expect(hits).toHaveLength(2);
    expect(hits.some((p) => near(p, P(-4, 0)))).toBe(true);
    expect(hits.some((p) => near(p, P(0, 4)))).toBe(true);
  });
});

describe('closest points, lengths, areas', () => {
  it('finds the closest point on a segment', () => {
    const line: LineGeometry = { kind: 'line', a: P(0, 0), b: P(10, 0) };
    expect(near(closestPointOnGeometry(line, P(3, 5))!, P(3, 0))).toBe(true);
    expect(near(closestPointOnGeometry(line, P(-4, 3))!, P(0, 0))).toBe(true);
  });

  it('finds the closest point on a circle circumference', () => {
    const circle: CircleGeometry = { kind: 'circle', c: P(0, 0), r: 5 };
    expect(near(closestPointOnGeometry(circle, P(10, 0))!, P(5, 0))).toBe(true);
  });

  it('computes lengths and areas', () => {
    const circle: CircleGeometry = { kind: 'circle', c: P(0, 0), r: 2 };
    expect(geometryLength(circle)).toBeCloseTo(4 * Math.PI, 9);
    expect(geometryArea(circle)).toBeCloseTo(4 * Math.PI, 9);
    const sq: PolylineGeometry = { kind: 'polyline', vertices: [P(0, 0), P(4, 0), P(4, 3), P(0, 3)], closed: true };
    expect(polygonArea(sq.vertices)).toBeCloseTo(12, 9);
    expect(geometryLength(sq)).toBeCloseTo(14, 9);
    expect(geometryArea(sq)).toBeCloseTo(12, 9);
    const open: PolylineGeometry = { ...sq, closed: false };
    expect(geometryLength(open)).toBeCloseTo(11, 9);
    expect(geometryArea(open)).toBe(0);
  });
});

describe('validation', () => {
  it('accepts valid geometries and rejects invalid ones', () => {
    expect(validateGeometry({ kind: 'line', a: P(0, 0), b: P(1, 1) })).toEqual([]);
    expect(validateGeometry({ kind: 'line', a: P(1, 1), b: P(1, 1) }).length).toBeGreaterThan(0);
    expect(validateGeometry({ kind: 'circle', c: P(0, 0), r: 0 }).length).toBeGreaterThan(0);
    expect(validateGeometry({ kind: 'circle', c: P(0, 0), r: -3 }).length).toBeGreaterThan(0);
    expect(validateGeometry({ kind: 'circle', c: P(NaN, 0), r: 3 }).length).toBeGreaterThan(0);
    expect(validateGeometry({ kind: 'polyline', vertices: [P(0, 0)], closed: false }).length).toBeGreaterThan(0);
    expect(validateGeometry({ kind: 'text', at: P(0, 0), text: '', height: 1, rotation: 0 }).length).toBeGreaterThan(0);
    expect(validateGeometry({ kind: 'arc', c: P(0, 0), r: 2, start: 0, end: 0, ccw: true }).length).toBeGreaterThan(0);
  });
});
