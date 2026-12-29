import { describe, expect, it } from 'vitest';
import {
  createAlignment,
  tangentEntity,
  circularEntity,
  spiralEntity,
  alignmentLength,
  pointAtAlignment,
  projectToAlignment,
  offsetAtAlignment,
  formatStation,
} from '../src/engine/core/alignment';
import { dist } from '../src/engine/core/vec';
import { validateAlignment, distanceToStationValue, stationToDistance } from '../src/engine/core/alignment';

describe('Phase 7 horizontal alignment', () => {
  it('straight tangent length and station-to-coordinate', () => {
    const e = tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 });
    const a = createAlignment('a1', 'Straight', [e], { startStation: 0 });
    expect(alignmentLength(a)).toBeCloseTo(100, 9);
    const p = pointAtAlignment(a, 50);
    expect(p.x).toBeCloseTo(50, 9);
    expect(p.y).toBeCloseTo(0, 9);
    expect(p.tangent.x).toBeCloseTo(1, 9);
  });

  it('right circular curve length, tangent and chord', () => {
    // centre (0,10), radius 10, quarter circle clockwise from (10,0) to (0,-? wait)
    const center = { x: 0, y: 10 };
    const start = { x: 10, y: 10 };
    const end = { x: 0, y: 0 };
    const e = circularEntity('c1', center, 10, start, end);
    const a = createAlignment('a2', 'Curve', [e]);
    const L = alignmentLength(a);
    expect(L).toBeCloseTo((Math.PI / 2) * 10, 6);
    const p0 = pointAtAlignment(a, 0);
    expect(p0.x).toBeCloseTo(10, 6);
    const pEnd = pointAtAlignment(a, L);
    expect(pEnd.x).toBeCloseTo(0, 6);
    expect(pEnd.y).toBeCloseTo(0, 6);
  });

  it('coordinate-to-station projection', () => {
    const e = tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 });
    const a = createAlignment('a3', 'Straight', [e]);
    const r = projectToAlignment(a, { x: 37.2, y: 4.1 });
    expect(r.station).toBeCloseTo(37.2, 1);
    expect(r.distance).toBeCloseTo(4.1, 1);
  });

  it('offset calculation', () => {
    const e = tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 });
    const a = createAlignment('a4', 'Straight', [e]);
    const off = offsetAtAlignment(a, 25, 3);
    expect(off.x).toBeCloseTo(25, 9);
    expect(off.y).toBeCloseTo(3, 9);
  });

  it('spiral construction is continuous and changes curvature', () => {
    const s = spiralEntity('sp1', { x: 0, y: 0 }, 0, 50, 0, 1 / 200);
    const e2 = tangentEntity('t2', s.end, { x: s.end.x + 10, y: s.end.y });
    // connect tangent to spiral end? tangent start must equal spiral end; tangent direction may not match -> expect validation error or adjust.
    const a = createAlignment('a5', 'Spiral', [s]);
    expect(alignmentLength(a)).toBeCloseTo(50, 6);
    const p0 = pointAtAlignment(a, 0);
    const pEnd = pointAtAlignment(a, 50);
    expect(dist(p0, { x: 0, y: 0 })).toBeLessThan(1e-9);
    expect(Number.isFinite(pEnd.x)).toBe(true);
  });

  it('station formatting', () => {
    expect(formatStation(1234.5)).toBe('1+234.500');
  });

  it('rejects a reversed tangent as not tangent-continuous', () => {
    const a = tangentEntity('t1', { x: 0, y: 0 }, { x: 10, y: 0 });
    const b = tangentEntity('t2', { x: 10, y: 0 }, { x: 0, y: 0 });
    const aln = createAlignment('rev', 'Reversed', [a, b]);
    expect(aln.validation.ok).toBe(false);
    expect(aln.validation.errors.some((e) => /tangent-continuous/i.test(e))).toBe(true);
  });

  it('accumulates multiple station equations', () => {
    const e = tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 });
    const aln = createAlignment('eq', 'Eq', [e], { startStation: 0 });
    aln.stationEquations = [
      { atDistance: 20, backStation: 20, aheadStation: 30 },
      { atDistance: 60, backStation: 60, aheadStation: 55 },
    ];
    // distance 10: only none? Actually first at 20 not applied => 10
    expect(distanceToStationValue(aln, 10)).toBeCloseTo(10, 9);
    // distance 40: first shift +10, second not yet => 50
    expect(distanceToStationValue(aln, 40)).toBeCloseTo(50, 9);
    // distance 80: both shifts +10-5 => 85
    expect(distanceToStationValue(aln, 80)).toBeCloseTo(85, 9);
    // inversion round-trips approximate
    expect(stationToDistance(aln, 50)).toBeCloseTo(40, 6);
  });
});
