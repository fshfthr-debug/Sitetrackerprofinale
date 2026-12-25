import { describe, expect, it } from 'vitest';
import type { SurfacePoint } from '../src/engine/core/terrain';
import { buildTin, indexSurface } from '../src/engine/core/tin';
import type { ConstraintInput } from '../src/engine/core/tin';

const P = (list: [number, number, number][]): SurfacePoint[] =>
  list.map(([x, y, z], i) => ({ id: `p${i}`, x, y, z }));

function grid(xs: number[], ys: number[], f: (x: number, y: number) => number): SurfacePoint[] {
  const out: SurfacePoint[] = [];
  let i = 0;
  for (const y of ys) for (const x of xs) out.push({ id: `p${i++}`, x, y, z: f(x, y) });
  return out;
}

function find(points: SurfacePoint[], x: number, y: number): number {
  return points.findIndex((p) => p.x === x && p.y === y);
}

function edgePresent(tris: { a: number; b: number; c: number }[], a: number, b: number): boolean {
  return tris.some((t) => {
    const ids = [t.a, t.b, t.c];
    return ids.includes(a) && ids.includes(b);
  });
}

describe('TIN focused behaviour', () => {
  it('rejects empty, too-small, non-finite, coincident, and collinear inputs', () => {
    expect(buildTin([]).ok).toBe(false);
    expect(buildTin(P([[0, 0, 0]])).ok).toBe(false);
    expect(buildTin(P([[0, 0, 0], [1, 0, 0]])).ok).toBe(false);
    expect(buildTin(P([[0, 0, Number.NaN], [1, 0, 0], [0, 1, 0]])).ok).toBe(false);
    expect(buildTin(P([[0, 0, 0], [0, 0, 0], [0, 0, 0]])).ok).toBe(false);
    expect(buildTin(P([[0, 0, 0], [1, 1, 1], [2, 2, 2], [3, 3, 3]])).ok).toBe(false);
    expect(buildTin(P([[0, 0, 0], [1, 1, 1], [2, 2, 2], [3, 3, 3]])).errors.join(' ')).toMatch(/collinear/);
  });

  it('removes every triangle whose centroid lies in a hole', () => {
    const xs = [0, 10, 20, 30, 40];
    const ys = [0, 10, 20, 30, 40];
    const points = grid(xs, ys, () => 5);
    const boundary: ConstraintInput = {
      vertices: [points[find(points, 0, 0)], points[find(points, 40, 0)], points[find(points, 40, 40)], points[find(points, 0, 40)]].map((p) => ({ x: p.x, y: p.y })),
      closed: true,
    };
    const hole: ConstraintInput = {
      vertices: [points[find(points, 10, 10)], points[find(points, 20, 10)], points[find(points, 20, 20)], points[find(points, 10, 20)]].map((p) => ({ x: p.x, y: p.y })),
      closed: true,
    };
    const result = buildTin(points, { boundary, holes: [hole] });
    expect(result.ok).toBe(true);
    expect(result.constraintErrors).toEqual([]);
    for (const t of result.triangles) {
      const a = points[t.a];
      const b = points[t.b];
      const c = points[t.c];
      const cx = (a.x + b.x + c.x) / 3;
      const cy = (a.y + b.y + c.y) / 3;
      const inHole = cx > 10 && cx < 20 && cy > 10 && cy < 20;
      expect(inHole).toBe(false);
    }
    const index = indexSurface({ points, triangles: result.triangles });
    expect(index.elevationAt(15, 15)).toBeNull();
    expect(index.elevationAt(5, 5)).not.toBeNull();
  });

  it('preserves a breakline as mesh edges', () => {
    const points = P([[0, 0, 0], [20, 0, 0], [0, 20, 0], [20, 20, 0], [10, 10, 5]]);
    const breakline: ConstraintInput = {
      vertices: [points[0], points[4], points[3]].map((p) => ({ x: p.x, y: p.y })),
      closed: false,
    };
    const result = buildTin(points, { breaklines: [breakline] });
    expect(result.ok).toBe(true);
    expect(result.constraintErrors).toEqual([]);
    expect(edgePresent(result.triangles, 0, 4)).toBe(true);
    expect(edgePresent(result.triangles, 4, 3)).toBe(true);
  });

  it('reports unmatched constraint vertices', () => {
    const points = P([[0, 0, 0], [20, 0, 0], [0, 20, 0], [20, 20, 0]]);
    const breakline: ConstraintInput = {
      vertices: [{ x: 5, y: 5 }, { x: 10, y: 10 }],
      closed: false,
    };
    const result = buildTin(points, { breaklines: [breakline] });
    expect(result.ok).toBe(false);
    expect(result.constraintErrors.join(' ')).toMatch(/does not coincide with a surface point/);
  });

  it('reports a constraint that cannot be enforced', () => {
    const points = grid([0, 10, 20], [0, 10, 20], (x, y) => x + y);
    // A diagonal that is not present in the mesh cannot be enforced.
    const a: ConstraintInput = {
      vertices: [points[find(points, 0, 0)], points[find(points, 10, 20)]].map((p) => ({ x: p.x, y: p.y })),
      closed: false,
    };
    const result = buildTin(points, { breaklines: [a] });
    expect(result.ok).toBe(false);
    expect(result.constraintErrors.length).toBeGreaterThan(0);
  });

  it('removes degenerate triangles from the output', () => {
    // A point set where one triangle has (near) zero area must not appear as a valid triangle.
    const points = P([[0, 0, 0], [10, 0, 0], [5, 0, 0], [0, 10, 0], [10, 10, 0]]);
    const result = buildTin(points);
    expect(result.degenerateTriangles).toBeGreaterThanOrEqual(0);
    for (const t of result.triangles) {
      const a = points[t.a];
      const b = points[t.b];
      const c = points[t.c];
      const area2 = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
      expect(area2).toBeGreaterThan(0);
    }
  });
});
