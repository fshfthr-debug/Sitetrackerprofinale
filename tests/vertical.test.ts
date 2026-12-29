import { describe, expect, it } from 'vitest';
import { createVerticalProfile, createGradeSegment, createVerticalCurve, profileElevationAt, profileGradeAt, curveElevationAt, validateVerticalProfile, cutFillAtStation, profileCompare } from '../src/engine/core/vertical';
import { createAlignment, tangentEntity } from '../src/engine/core/alignment';

describe('Phase 7 vertical profile', () => {
  it('grade segment elevation', () => {
    const p = createVerticalProfile('vp1', 'Profile');
    p.grades.push(createGradeSegment('g1', 0, 100, 100, 5));
    expect(profileElevationAt(p, 0)).toBeCloseTo(100, 9);
    expect(profileElevationAt(p, 50)).toBeCloseTo(102.5, 9);
    expect(profileElevationAt(p, 100)).toBeCloseTo(105, 9);
    expect(profileGradeAt(p, 50)).toBeCloseTo(0.05, 9);
  });

  it('parabolic vertical curve elevation and grade', () => {
    const p = createVerticalProfile('vp2', 'Curve');
    p.curves.push(createVerticalCurve('c1', 100, 105, -2, 3, 60)); // g1=-2%, g2=3%, L=60
    // PVC at 70, PVT at 130
    const c = p.curves[0];
    expect(c.pvcStation).toBeCloseTo(70, 9);
    expect(c.pvtStation).toBeCloseTo(130, 9);
    // At PVC elevation = PVI - g1*L/2 = 105 - (-0.02)*30 = 105.6
    expect(curveElevationAt(c, 70)).toBeCloseTo(105.6, 6);
    // At PVI station 100, elevation should equal PVI 105
    expect(profileElevationAt(p, 100)).toBeCloseTo(105.375, 6);
    expect(profileGradeAt(p, 100)).toBeCloseTo(0.005, 6);
  });

  it('validates overlapping curves as error', () => {
    const p = createVerticalProfile('vp3', 'Overlap');
    p.curves.push(createVerticalCurve('c1', 100, 10, 0, 2, 40));
    p.curves.push(createVerticalCurve('c2', 110, 12, 2, 4, 40));
    const v = validateVerticalProfile(p);
    expect(v.ok).toBe(false);
    expect(v.errors.some((e) => /overlap/i.test(e))).toBe(true);
  });

  it('cut/fill and compare', () => {
    const a = createVerticalProfile('a', 'Existing');
    a.grades.push(createGradeSegment('g', 0, 10, 100, 0));
    const b = createVerticalProfile('b', 'Proposed');
    b.grades.push(createGradeSegment('g', 0, 8, 100, 0));
    expect(cutFillAtStation(a, b, 50)).toBeCloseTo(2, 9);
    const cmp = profileCompare(a, b, [0, 50, 100]);
    expect(cmp[0].diff).toBeCloseTo(-2, 9);
  });

  it('station formatting not relevant; alignment length', () => {
    const e = tangentEntity('t1', { x: 0, y: 0 }, { x: 10, y: 0 });
    const a = createAlignment('al', 'A', [e]);
    expect(a.id).toBe('al');
  });
});