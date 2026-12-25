import { describe, expect, it } from 'vitest';
import {
  arrayGeometry,
  chamferLines,
  explodeGeometry,
  extendGeometry,
  filletLines,
  joinLines,
  offsetGeometry,
  offsetToward,
  stretchGeometry,
  trimGeometry,
} from '../src/engine/core/modify';
import { mirrorGeometry, rotateGeometry, scaleGeometry, translateGeometry } from '../src/engine/core/transform';
import { arcEndPoint, arcPoint, arcStartPoint, arcSweep } from '../src/engine/core/geometry';
import { dist, type Vec2 } from '../src/engine/core/vec';
import type {
  ArcGeometry,
  CircleGeometry,
  Geometry,
  LineGeometry,
  PolylineGeometry,
} from '../src/engine/core/types';

const P = (x: number, y: number): Vec2 => ({ x, y });
const near = (a: Vec2, b: Vec2, tol = 1e-6) => dist(a, b) <= tol;

describe('transforms', () => {
  it('translates, rotates, scales and mirrors geometry', () => {
    const line: LineGeometry = { kind: 'line', a: P(1, 0), b: P(3, 0) };
    const moved = translateGeometry(line, P(2, 5)) as LineGeometry;
    expect(near(moved.a, P(3, 5))).toBe(true);
    expect(near(moved.b, P(5, 5))).toBe(true);

    const rotated = rotateGeometry(line, P(0, 0), Math.PI / 2) as LineGeometry;
    expect(near(rotated.a, P(0, 1))).toBe(true);
    expect(near(rotated.b, P(0, 3))).toBe(true);

    const scaled = scaleGeometry(line, P(0, 0), 2) as LineGeometry;
    expect(near(scaled.a, P(2, 0))).toBe(true);
    expect(near(scaled.b, P(6, 0))).toBe(true);

    const circle: CircleGeometry = { kind: 'circle', c: P(5, 0), r: 2 };
    const mirrored = mirrorGeometry(circle, P(0, 0), P(0, 1)) as CircleGeometry;
    expect(near(mirrored.c, P(-5, 0))).toBe(true);
    expect(mirrored.r).toBe(2);
  });

  it('mirrors an arc and keeps it counter-clockwise', () => {
    const arc: ArcGeometry = { kind: 'arc', c: P(5, 0), r: 2, start: 0, end: Math.PI / 2, ccw: true };
    const m = mirrorGeometry(arc, P(0, 0), P(0, 1)) as ArcGeometry;
    expect(near(m.c, P(-5, 0))).toBe(true);
    expect(m.ccw).toBe(true);
    expect(arcSweep(m)).toBeCloseTo(Math.PI / 2, 9);
    expect(near(arcPoint(m, 0), P(-5, 2))).toBe(true);
    expect(near(arcPoint(m, 1), P(-7, 0))).toBe(true);
    expect(near(arcPoint(m, 0.5), P(-5 - Math.SQRT2, Math.SQRT2))).toBe(true);
  });
});

describe('offset', () => {
  it('offsets a line to the left for positive distance', () => {
    const line: LineGeometry = { kind: 'line', a: P(0, 0), b: P(10, 0) };
    const off = offsetGeometry(line, 2) as LineGeometry;
    expect(near(off.a, P(0, 2))).toBe(true);
    expect(near(off.b, P(10, 2))).toBe(true);
  });

  it('offsets toward the picked side', () => {
    const line: LineGeometry = { kind: 'line', a: P(0, 0), b: P(10, 0) };
    const off = offsetToward(line, 2, P(5, -10)) as LineGeometry;
    expect(near(off.a, P(0, -2))).toBe(true);
    expect(near(off.b, P(10, -2))).toBe(true);
  });

  it('offsets closed polylines with mitered corners', () => {
    const rect: PolylineGeometry = {
      kind: 'polyline',
      vertices: [P(0, 0), P(10, 0), P(10, 10), P(0, 10)],
      closed: true,
    };
    // CCW polygon: positive offset moves inward.
    const inner = offsetGeometry(rect, 1) as PolylineGeometry;
    expect(inner.closed).toBe(true);
    expect(near(inner.vertices[0], P(1, 1))).toBe(true);
    expect(near(inner.vertices[1], P(9, 1))).toBe(true);
    expect(near(inner.vertices[2], P(9, 9))).toBe(true);
    expect(near(inner.vertices[3], P(1, 9))).toBe(true);
  });

  it('offsets circles and rejects offsets that collapse the radius', () => {
    const circle: CircleGeometry = { kind: 'circle', c: P(0, 0), r: 5 };
    expect((offsetGeometry(circle, 2) as CircleGeometry).r).toBeCloseTo(7, 9);
    expect((offsetToward(circle, 2, P(0.5, 0)) as CircleGeometry).r).toBeCloseTo(3, 9);
    expect(offsetGeometry(circle, -5)).toBeNull();
  });
});

describe('trim and extend', () => {
  const cut4: LineGeometry = { kind: 'line', a: P(4, -5), b: P(4, 5) };
  const cut7: LineGeometry = { kind: 'line', a: P(7, -5), b: P(7, 5) };

  it('trims the middle of a line between two cutting edges', () => {
    const target: LineGeometry = { kind: 'line', a: P(0, 0), b: P(10, 0) };
    const pieces = trimGeometry(target, [cut4, cut7], P(5.5, 0)) as LineGeometry[];
    expect(pieces).toHaveLength(2);
    const sorted = pieces.slice().sort((a, b) => a.a.x - b.a.x);
    expect(near(sorted[0].a, P(0, 0))).toBe(true);
    expect(near(sorted[0].b, P(4, 0))).toBe(true);
    expect(near(sorted[1].a, P(7, 0))).toBe(true);
    expect(near(sorted[1].b, P(10, 0))).toBe(true);
  });

  it('trims the end of a line', () => {
    const target: LineGeometry = { kind: 'line', a: P(0, 0), b: P(10, 0) };
    const pieces = trimGeometry(target, [cut7], P(9, 0)) as LineGeometry[];
    expect(pieces).toHaveLength(1);
    expect(near(pieces[0].a, P(0, 0))).toBe(true);
    expect(near(pieces[0].b, P(7, 0))).toBe(true);
  });

  it('trims a circle into an arc', () => {
    const circle: CircleGeometry = { kind: 'circle', c: P(0, 0), r: 10 };
    const cutter: LineGeometry = { kind: 'line', a: P(0, -20), b: P(0, 20) };
    const pieces = trimGeometry(circle, [cutter], P(5, 0)) as ArcGeometry[];
    expect(pieces).toHaveLength(1);
    expect(pieces[0].kind).toBe('arc');
    expect(near(arcStartPoint(pieces[0]), P(0, 10))).toBe(true);
    expect(near(arcEndPoint(pieces[0]), P(0, -10))).toBe(true);
    expect(pieces[0].r).toBeCloseTo(10, 9);
  });

  it('trims an arc', () => {
    const arc: ArcGeometry = { kind: 'arc', c: P(0, 0), r: 10, start: 0, end: Math.PI, ccw: true };
    const cutter: LineGeometry = { kind: 'line', a: P(0, 0), b: P(0, 10) };
    // Remove the right part of the arc near angle 0.
    const pieces = trimGeometry(arc, [cutter], P(9.5, 1)) as ArcGeometry[];
    expect(pieces).toHaveLength(1);
    expect(pieces[0].start).toBeCloseTo(Math.PI / 2, 6);
    expect(pieces[0].end).toBeCloseTo(Math.PI, 6);
  });

  it('trims an open polyline', () => {
    const pl: PolylineGeometry = { kind: 'polyline', vertices: [P(0, 0), P(10, 0), P(10, 10)], closed: false };
    const cutter: LineGeometry = { kind: 'line', a: P(5, -5), b: P(5, 5) };
    const pieces = trimGeometry(pl, [cutter], P(2, 0)) as PolylineGeometry[];
    expect(pieces).toHaveLength(1);
    expect(pieces[0].vertices).toHaveLength(3);
    expect(near(pieces[0].vertices[0], P(5, 0))).toBe(true);
    expect(near(pieces[0].vertices[1], P(10, 0))).toBe(true);
    expect(near(pieces[0].vertices[2], P(10, 10))).toBe(true);
  });

  it('returns no pieces when there is nothing to trim against', () => {
    const target: LineGeometry = { kind: 'line', a: P(0, 0), b: P(10, 0) };
    expect(trimGeometry(target, [{ kind: 'line', a: P(20, -5), b: P(20, 5) }], P(5, 0))).toEqual([]);
  });

  it('extends a line to a boundary', () => {
    const target: LineGeometry = { kind: 'line', a: P(0, 0), b: P(5, 0) };
    const boundary: LineGeometry = { kind: 'line', a: P(10, -5), b: P(10, 5) };
    const ext = extendGeometry(target, [boundary], P(4, 0)) as LineGeometry;
    expect(near(ext.a, P(0, 0))).toBe(true);
    expect(near(ext.b, P(10, 0))).toBe(true);
    // Extending toward the start side.
    const boundary2: LineGeometry = { kind: 'line', a: P(-3, -5), b: P(-3, 5) };
    const ext2 = extendGeometry(target, [boundary2], P(1, 0)) as LineGeometry;
    expect(near(ext2.a, P(-3, 0))).toBe(true);
    expect(near(ext2.b, P(5, 0))).toBe(true);
  });

  it('extends an arc to a boundary', () => {
    const arc: ArcGeometry = { kind: 'arc', c: P(0, 0), r: 5, start: 0, end: Math.PI / 2, ccw: true };
    const boundary: LineGeometry = { kind: 'line', a: P(-4, 3), b: P(4, 3) };
    const ext = extendGeometry(arc, [boundary], P(5 * Math.cos(1.4), 5 * Math.sin(1.4))) as ArcGeometry;
    expect(ext).not.toBeNull();
    const end = arcEndPoint(ext);
    expect(end.x).toBeCloseTo(-4, 6);
    expect(end.y).toBeCloseTo(3, 6);
  });

  it('returns null when no boundary exists', () => {
    const target: LineGeometry = { kind: 'line', a: P(0, 0), b: P(5, 0) };
    expect(extendGeometry(target, [], P(4, 0))).toBeNull();
  });
});

describe('fillet and chamfer', () => {
  const a: LineGeometry = { kind: 'line', a: P(0, 0), b: P(10, 0) };
  const b: LineGeometry = { kind: 'line', a: P(10, 0), b: P(10, 10) };

  it('fillets two perpendicular lines with an arc', () => {
    const res = filletLines(a, P(8, 0), b, P(10, 2), 2);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(near(res.a.b, P(0, 0))).toBe(true);
    expect(near(res.a.a, P(8, 0))).toBe(true);
    expect(near(res.b.b, P(10, 10))).toBe(true);
    expect(near(res.b.a, P(10, 2))).toBe(true);
    const arc = res.arc!;
    expect(near(arc.c, P(8, 2))).toBe(true);
    expect(arc.r).toBeCloseTo(2, 9);
    expect(dist(arc.c, arcStartPoint(arc))).toBeCloseTo(2, 9);
    expect(dist(arc.c, arcEndPoint(arc))).toBeCloseTo(2, 9);
    // Tangent points touch the lines.
    const ends = [arcStartPoint(arc), arcEndPoint(arc)];
    expect(ends.some((p) => near(p, P(8, 0)))).toBe(true);
    expect(ends.some((p) => near(p, P(10, 2)))).toBe(true);
  });

  it('reports parallel lines as an error', () => {
    const res = filletLines(a, P(8, 0), { kind: 'line', a: P(0, 5), b: P(10, 5) }, P(8, 5), 2);
    expect(res.ok).toBe(false);
  });

  it('chamfers two perpendicular lines', () => {
    const res = chamferLines(a, P(8, 0), b, P(10, 2), 2, 2);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(near(res.a.b, P(0, 0))).toBe(true);
    expect(near(res.a.a, P(8, 0))).toBe(true);
    expect(near(res.b.b, P(10, 10))).toBe(true);
    expect(near(res.b.a, P(10, 2))).toBe(true);
    expect(near(res.connector!.a, P(8, 0))).toBe(true);
    expect(near(res.connector!.b, P(10, 2))).toBe(true);
  });
});

describe('explode, join, array, stretch', () => {
  it('explodes a closed polyline into segments', () => {
    const rect: PolylineGeometry = {
      kind: 'polyline',
      vertices: [P(0, 0), P(4, 0), P(4, 3), P(0, 3)],
      closed: true,
    };
    const parts = explodeGeometry(rect) as LineGeometry[];
    expect(parts).toHaveLength(4);
    expect(explodeGeometry({ kind: 'circle', c: P(0, 0), r: 1 })).toBeNull();
  });

  it('joins connected lines into a polyline', () => {
    const lines: LineGeometry[] = [
      { kind: 'line', a: P(0, 0), b: P(4, 0) },
      { kind: 'line', a: P(4, 0), b: P(4, 3) },
      { kind: 'line', a: P(8, 8), b: P(9, 8) },
    ];
    const res = joinLines(lines);
    expect(res.joined).toBe(true);
    expect(res.geometries).toHaveLength(2);
    const poly = res.geometries.find((g) => g.kind === 'polyline') as PolylineGeometry;
    expect(poly.vertices).toHaveLength(3);
    expect(poly.closed).toBe(false);
  });

  it('creates rectangular array copies', () => {
    const g: Geometry = { kind: 'circle', c: P(0, 0), r: 1 };
    const res = arrayGeometry(g, 2, 3, P(0, 10), P(5, 0));
    expect('geometries' in res).toBe(true);
    if (!('geometries' in res)) return;
    expect(res.geometries).toHaveLength(5);
    const centers = res.geometries.map((x) => (x as CircleGeometry).c);
    expect(centers.some((c) => near(c, P(10, 10)))).toBe(true);
    expect('error' in arrayGeometry(g, 0, 3, P(0, 1), P(1, 0))).toBe(true);
  });

  it('stretches vertices inside the crossing rectangle', () => {
    const pl: PolylineGeometry = { kind: 'polyline', vertices: [P(0, 0), P(10, 0), P(10, 10)], closed: false };
    const rect = { minX: 8, minY: -1, maxX: 12, maxY: 5 };
    const g = stretchGeometry(pl, rect, P(0, 4)) as PolylineGeometry;
    expect(near(g.vertices[0], P(0, 0))).toBe(true);
    expect(near(g.vertices[1], P(10, 4))).toBe(true);
    expect(near(g.vertices[2], P(10, 10))).toBe(true);
    expect(stretchGeometry(pl, { minX: 50, minY: 50, maxX: 60, maxY: 60 }, P(1, 1))).toBeNull();
  });
});
