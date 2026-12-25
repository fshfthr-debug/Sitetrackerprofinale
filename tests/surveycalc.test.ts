import { describe, expect, it } from 'vitest';
import {
  azimuthDeg,
  bearingString,
  computeLeveling,
  computeTraverse,
  degToDms,
  dmsToDeg,
  formatTraverseReport,
  forwardIntersection,
  horizontalDistance,
  normalizeAzimuth,
  pointAtAzimuth,
  resectThreePoint,
  sideIntersection,
} from '../src/engine/core/surveycalc';

const angleAt = (p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) => {
  const u = { x: a.x - p.x, y: a.y - p.y };
  const v = { x: b.x - p.x, y: b.y - p.y };
  return (Math.atan2(Math.abs(u.x * v.y - u.y * v.x), u.x * v.x + u.y * v.y) * 180) / Math.PI;
};

describe('Survey engine — angles, azimuth and distance', () => {
  it('computes horizontal distance and azimuth in the documented convention (clockwise from north)', () => {
    expect(horizontalDistance({ x: 0, y: 0 }, { x: 100, y: 100 }).distance).toBeCloseTo(Math.sqrt(20000), 12);
    expect(azimuthDeg({ x: 0, y: 0 }, { x: 0, y: 10 }).azimuth).toBeCloseTo(0, 12);
    expect(azimuthDeg({ x: 0, y: 0 }, { x: 10, y: 0 }).azimuth).toBeCloseTo(90, 12);
    expect(azimuthDeg({ x: 0, y: 0 }, { x: 0, y: -10 }).azimuth).toBeCloseTo(180, 12);
    expect(azimuthDeg({ x: 0, y: 0 }, { x: -10, y: 0 }).azimuth).toBeCloseTo(270, 12);
    expect(azimuthDeg({ x: 500000, y: 998000 }, { x: 501000, y: 998000 }).azimuth).toBeCloseTo(90, 12);
    expect(azimuthDeg({ x: 1, y: 1 }, { x: 1, y: 1 }).ok).toBe(false);
    expect(azimuthDeg({ x: Number.NaN, y: 1 }, { x: 1, y: 1 }).error).toMatch(/finite/);
    expect(normalizeAzimuth(-10)).toBe(350);
    expect(normalizeAzimuth(730)).toBe(10);
  });

  it('does not lose precision for large coordinates', () => {
    const a = { x: 471424.627812, y: 998179.072401 };
    const b = { x: 471524.627812, y: 998179.072401 };
    expect(horizontalDistance(a, b).distance).toBeCloseTo(100, 9);
    expect(azimuthDeg(a, b).azimuth).toBeCloseTo(90, 10);
    const p = pointAtAzimuth(a, 45, 100);
    expect(p.x - a.x).toBeCloseTo(Math.SQRT1_2 * 100, 10);
    expect(p.y - a.y).toBeCloseTo(Math.SQRT1_2 * 100, 10);
  });

  it('converts DMS and formats bearings', () => {
    expect(dmsToDeg(45, 30, 0)).toBeCloseTo(45.5, 12);
    expect(dmsToDeg(-0, 30, 0)).toBeCloseTo(0.5, 12);
    expect(degToDms(45.5, 1)).toBe(`45°30'00.0"`);
    expect(degToDms(359.9999999, 2)).toBe(`0°00'00.00"`);
    expect(bearingString(45)).toBe(`N 45°00'00.0" E`);
    expect(bearingString(135)).toMatch(/^S 45°/);
    expect(bearingString(225)).toMatch(/^S 45°.*W$/);
    expect(bearingString(315)).toMatch(/^N 45°.*W$/);
  });
});

describe('Survey engine — traverse, closure and adjustment', () => {
  const SIDE = Math.sqrt(3) / 2;

  it('computes a closed equilateral traverse with zero closure and zero angular misclosure', () => {
    // A(0,0), B(100,0), C(50, 86.6025...); clockwise angles right at B, C and A are 60° each.
    const res = computeTraverse(
      { x: 0, y: 0 },
      90,
      [
        { id: 'B', distance: 100, angleDeg: 60 },
        { id: 'C', distance: 100, angleDeg: 60 },
        { id: 'A', distance: 100, angleDeg: 60 },
      ],
      { closed: true },
    );
    expect(res.ok).toBe(true);
    expect(res.stations).toHaveLength(4);
    expect(res.stations[1].x).toBeCloseTo(100, 10);
    expect(res.stations[1].y).toBeCloseTo(0, 10);
    expect(res.stations[2].x).toBeCloseTo(50, 10);
    expect(res.stations[2].y).toBeCloseTo(100 * SIDE, 10);
    expect(res.stations[3].x).toBeCloseTo(0, 9);
    expect(res.stations[3].y).toBeCloseTo(0, 9);
    expect(res.linearClosure!.distance).toBeCloseTo(0, 9);
    expect(res.angularClosure!.measuredSumDeg).toBe(180);
    expect(res.angularClosure!.theoreticalDeg).toBe(180);
    expect(res.angularClosure!.misclosureDeg).toBeCloseTo(0, 12);
    expect(res.warnings).toEqual([]);
    expect(res.perimeter).toBeCloseTo(300, 10);
  });

  it('applies the Bowditch (compass) rule in proportion to leg length and closes the loop', () => {
    // Square with one long leg: raw closure dE = 0, dN = -2.
    const res = computeTraverse(
      { x: 0, y: 0 },
      90,
      [
        { distance: 100, angleDeg: 90 },
        { distance: 100, angleDeg: 90 },
        { distance: 100, angleDeg: 90 },
        { distance: 102, angleDeg: 90 },
      ],
      { closed: true, adjustment: 'bowditch' },
    );
    expect(res.ok).toBe(true);
    expect(res.linearClosure!.dN).toBeCloseTo(-2, 9);
    expect(res.linearClosure!.dE).toBeCloseTo(0, 9);
    expect(res.linearClosure!.distance).toBeCloseTo(2, 9);
    expect(res.linearClosure!.precision).toBeCloseTo(402 / 2, 6);
    expect(res.adjustment).toBe('bowditch');
    const last = res.stations[res.stations.length - 1];
    expect(last.adjX).toBeCloseTo(0, 9);
    expect(last.adjY).toBeCloseTo(0, 9);
    // Correction is proportional to cumulative distance: station 1 gets 100/402 of the 2 m error.
    expect(res.stations[1].adjY).toBeCloseTo(2 * (100 / 402), 10);
    expect(res.stations[2].adjY).toBeCloseTo(100 + 2 * (200 / 402), 9);
    // Raw coordinates are preserved.
    expect(res.stations[1].rawY).toBeCloseTo(0, 10);
    expect(res.stations[4].rawY).toBeCloseTo(-2, 9);
    expect(res.residualAfterAdjustment!.dE).toBeCloseTo(0, 9);
    expect(res.residualAfterAdjustment!.dN).toBeCloseTo(0, 9);
  });

  it('applies the transit rule proportional to the coordinate change and closes the loop', () => {
    // Rectangle 100 x 80 with a 1 m blunder in easting on the last leg.
    const res = computeTraverse(
      { x: 0, y: 0 },
      90,
      [
        { distance: 100, angleDeg: 90 },
        { distance: 80, angleDeg: 90 },
        { distance: 99, angleDeg: 90 },
        { distance: 80, angleDeg: 90 },
      ],
      { closed: true, adjustment: 'transit' },
    );
    expect(res.ok).toBe(true);
    expect(res.linearClosure!.dE).toBeCloseTo(1, 9);
    const last = res.stations[res.stations.length - 1];
    // Transit correction in easting is proportional to the absolute departures: 100,0,99,0.
    expect(last.adjX).toBeCloseTo(0, 9);
    expect(last.adjY).toBeCloseTo(0, 9);
    expect(res.stations[1].adjX).toBeCloseTo(100 - 1 * (100 / 199), 9);
    expect(res.stations[2].adjX).toBeCloseTo(100 - 1 * (100 / 199), 9);
    expect(res.residualAfterAdjustment!.dE).toBeCloseTo(0, 9);
  });

  it('reports angular misclosure against (n-2)·180 and warns when it exceeds tolerance', () => {
    const res = computeTraverse(
      { x: 0, y: 0 },
      90,
      [
        { distance: 100, angleDeg: 92 },
        { distance: 100, angleDeg: 90 },
        { distance: 100, angleDeg: 90 },
        { distance: 100, angleDeg: 90 },
      ],
      { closed: true, angularToleranceDeg: 0.05 },
    );
    expect(res.angularClosure!.measuredSumDeg).toBe(362);
    expect(res.angularClosure!.theoreticalDeg).toBe(360);
    expect(res.angularClosure!.misclosureDeg).toBeCloseTo(2, 12);
    expect(res.warnings.join(' ')).toMatch(/Angular closure 2\.00000°/);
  });

  it('supports open traverses and direct azimuth legs, and reports invalid observations', () => {
    const open = computeTraverse({ x: 0, y: 0 }, 90, [{ distance: 50 }, { distance: 30, azimuthDeg: 0 }], { closed: false });
    expect(open.ok).toBe(true);
    expect(open.closed).toBe(false);
    expect(open.linearClosure).toBeNull();
    expect(open.stations[2].azimuthDeg).toBe(0);
    expect(open.stations[2].x).toBeCloseTo(50, 12);
    expect(open.stations[2].y).toBeCloseTo(30, 12);

    const bad = computeTraverse({ x: 0, y: 0 }, 90, [{ distance: -5, angleDeg: 400 }], { closed: false });
    expect(bad.ok).toBe(false);
    expect(bad.errors.join(' ')).toMatch(/distance must be a positive/);
    expect(bad.errors.join(' ')).toMatch(/angle must be between 0° and 360°/);
    expect(computeTraverse({ x: 0, y: 0 }, 90, [], {}).ok).toBe(false);
    expect(computeTraverse({ x: 0, y: 0 }, 90, [{ distance: 10 }], { closed: true }).errors.join(' ')).toMatch(/at least two legs/);
  });

  it('formats a traverse report with stations and closure', () => {
    const res = computeTraverse({ x: 0, y: 0 }, 90, [{ distance: 10, angleDeg: 90 }, { distance: 10, angleDeg: 90 }], { closed: false });
    const lines = formatTraverseReport('Test', res);
    expect(lines[0]).toBe('Traverse report: Test');
    expect(lines.join('\n')).toMatch(/P1: X 10\.000000/);
    expect(lines.join('\n')).toMatch(/Perimeter: 20\.0000 m/);
  });
});

describe('Survey engine — intersections and resection', () => {
  it('forward intersection solves two rays and rejects parallel or inconsistent sights', () => {
    // A(0,0), B(100,0), P(50,50): azimuth A->P = 45°, B->P = 315°.
    const res = forwardIntersection({ x: 0, y: 0 }, 45, { x: 100, y: 0 }, 315);
    expect(res.ok).toBe(true);
    expect(res.point!.x).toBeCloseTo(50, 10);
    expect(res.point!.y).toBeCloseTo(50, 10);
    expect(res.warnings).toEqual([]);

    // Intersection behind the first ray is flagged when mustBeAhead is set.
    const behind = forwardIntersection({ x: 0, y: 0 }, 45, { x: 100, y: 100 }, 135, { mustBeAhead: true });
    expect(behind.ok).toBe(true);
    expect(behind.warnings.join(' ')).toMatch(/behind the ray/);

    const parallel = forwardIntersection({ x: 0, y: 0 }, 45, { x: 100, y: 0 }, 45);
    expect(parallel.ok).toBe(false);
    expect(parallel.error).toMatch(/parallel/);
    expect(forwardIntersection({ x: 0, y: 0 }, Number.NaN, { x: 1, y: 2 }, 10).ok).toBe(false);
  });

  it('side intersection solves two angles on the same side of the baseline', () => {
    // A(0,0), B(100,0); P(50,-40). Angle at A from AB (az 90°) clockwise to AP = 38.6598°.
    const P = { x: 50, y: -40 };
    const azAB = azimuthDeg({ x: 0, y: 0 }, { x: 100, y: 0 }).azimuth;
    const azAP = azimuthDeg({ x: 0, y: 0 }, P).azimuth;
    const angA = ((azAP - azAB + 360) % 360);
    const azBA = azimuthDeg({ x: 100, y: 0 }, { x: 0, y: 0 }).azimuth;
    const azBP = azimuthDeg({ x: 100, y: 0 }, P).azimuth;
    const angB = ((azBA - azBP + 360) % 360);
    const res = sideIntersection({ x: 0, y: 0 }, { x: 100, y: 0 }, angA, angB);
    expect(res.ok, res.error).toBe(true);
    expect(res.point!.x).toBeCloseTo(50, 10);
    expect(res.point!.y).toBeCloseTo(-40, 10);
    expect(sideIntersection({ x: 0, y: 0 }, { x: 100, y: 0 }, 0, 45).ok).toBe(false);
    expect(sideIntersection({ x: 0, y: 0 }, { x: 0, y: 0 }, 45, 45).ok).toBe(false);
  });

  it('three-point resection recovers a known point and validates angles', () => {
    const A = { x: 0, y: 0 };
    const B = { x: 100, y: 0 };
    const C = { x: 0, y: 100 };
    const P = { x: 50, y: 40 };
    const alpha = angleAt(P, A, B);
    const beta = angleAt(P, B, C);
    const res = resectThreePoint(A, B, C, alpha, beta);
    expect(res.ok, res.error).toBe(true);
    expect(res.point!.x).toBeCloseTo(50, 8);
    expect(res.point!.y).toBeCloseTo(40, 8);
    expect(res.check!.maxErrorDeg).toBeLessThan(1e-6);
    expect(res.check!.alphaDeg).toBeCloseTo(alpha, 6);
    expect(res.check!.betaDeg).toBeCloseTo(beta, 6);

    // Another position inside the triangle (Tienstra requires the three angles at P to sum to 360°).
    const P2 = { x: 20, y: 30 };
    const a2 = angleAt(P2, A, B);
    const b2 = angleAt(P2, B, C);
    const r2 = resectThreePoint(A, B, C, a2, b2);
    expect(r2.ok, r2.error).toBe(true);
    expect(r2.point!.x).toBeCloseTo(20, 8);
    expect(r2.point!.y).toBeCloseTo(30, 8);

    // A point outside the known triangle gives angles that do not sum to 360°: rejected.
    const P3 = { x: 120, y: 30 };
    expect(resectThreePoint(A, B, C, angleAt(P3, A, B), angleAt(P3, B, C)).ok).toBe(false);

    // Angles that cannot form three rays around P are rejected.
    const badAngles = resectThreePoint(A, B, C, 90, 90);
    expect(badAngles.ok).toBe(false);
    expect(badAngles.error).toMatch(/third angle must be positive|inconsistent/i);

    expect(resectThreePoint({ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 20 }, 30, 40).ok).toBe(false);
    expect(resectThreePoint(A, B, C, 200, 30).ok).toBe(false);
    expect(resectThreePoint(A, B, C, Number.NaN, 30).ok).toBe(false);
  });
});

describe('Survey engine — differential leveling', () => {
  it('reduces a closed loop with zero misclosure and adjusts a loop with a blunder', () => {
    const rows = [
      { bs: 1.5, point: 'BM' },
      { fs: 1.0, point: 'P1', distance: 100 },
      { bs: 1.5, point: 'P1' },
      { fs: 1.25, point: 'P2', distance: 100 },
      { bs: 1.0, point: 'P2' },
      { fs: 1.75, point: 'BM', distance: 100 },
    ];
    const res = computeLeveling(rows, { startElevation: 100, closed: true });
    expect(res.ok).toBe(true);
    expect(res.endElevation).toBeCloseTo(100, 12);
    expect(res.misclosure).toBeCloseTo(0, 12);
    expect(res.closureOk).toBe(true);
    expect(res.loopDistance).toBe(300);
    expect(res.adjustment).toBe('distance-weighted');
    expect(res.adjustedEndElevation).toBeCloseTo(100, 12);
    const elevations = res.rows.filter((r) => r.fs !== null).map((r) => r.elevation);
    expect(elevations[0]).toBeCloseTo(100.5, 12);
    expect(elevations[1]).toBeCloseTo(100.75, 12);
    expect(elevations[2]).toBeCloseTo(100, 12);

    // Bind the loop to a second benchmark 10 mm away: the tolerance is exceeded and reported.
    const res2 = computeLeveling(rows, { startElevation: 100, endElevation: 99.99 });
    expect(res2.ok).toBe(true);
    expect(res2.misclosure).toBeCloseTo(0.01, 12);
    expect(res2.allowable).toBeCloseTo(0.012 * Math.sqrt(0.3), 12);
    expect(res2.closureOk).toBe(false);
    expect(res2.warnings.join(' ')).toMatch(/misclosure 0\.01000 m exceeds the allowable/);
    expect(res2.adjustment).toBe('distance-weighted');
    // Corrections are proportional to cumulative distance: P1 loses 1/3 of the 10 mm.
    const fsRows = res2.rows.filter((r) => r.fs !== null);
    expect(fsRows[0].elevation!).toBeCloseTo(100.5 - 0.01 * (100 / 300), 10);
    expect(fsRows[1].elevation!).toBeCloseTo(100.75 - 0.01 * (200 / 300), 10);
    expect(fsRows[2].elevation!).toBeCloseTo(100.0 - 0.01, 10);
    expect(res2.report.join('\n')).toMatch(/misclosure: 0\.010000 m/);
  });

  it('handles intermediate sights, open lines and invalid field book rows', () => {
    const open = computeLeveling(
      [
        { bs: 2.0, point: 'BM1' },
        { is: 1.2, point: 'X' },
        { fs: 0.8, point: 'TBM' },
      ],
      { startElevation: 50, adjust: false },
    );
    expect(open.ok).toBe(true);
    expect(open.endElevation).toBeCloseTo(51.2, 12);
    expect(open.rows.find((r) => r.point === 'X')!.elevation).toBeCloseTo(50.8, 12);
    expect(open.misclosure).toBeNull();
    expect(open.closureOk).toBeNull();

    expect(computeLeveling([{ fs: 1.0, point: 'X' }], { startElevation: 10 }).ok).toBe(false);
    expect(computeLeveling([{ fs: 1.0, point: 'X' }], { startElevation: 10 }).errors.join(' ')).toMatch(/without a preceding BS/);
    expect(computeLeveling([{ bs: -1 }], { startElevation: 10 }).ok).toBe(false);
    expect(computeLeveling([{ bs: 1, fs: 2 }], { startElevation: 10 }).errors.join(' ')).toMatch(/cannot carry both BS and FS/);
    expect(computeLeveling([{}], { startElevation: 10 }).errors.join(' ')).toMatch(/no BS, FS or IS/);
    expect(computeLeveling([], { startElevation: 10 }).ok).toBe(false);
    expect(computeLeveling([{ bs: 1 }], { startElevation: Number.NaN }).ok).toBe(false);
  });
});
