import { describe, expect, it } from 'vitest';
import { createAlignment, tangentEntity, insertCircularCurve, insertEntrySpiral, alignmentLength } from '../src/engine/core/alignment';
import { createVerticalProfile, createGradeSegment, createVerticalCurve, extractExistingProfile } from '../src/engine/core/vertical';
import { createSurfaceFromPoints } from '../src/engine/core/surfaces';
import { createCivilDesignCriteria, checkAlignmentCriteria, checkProfileCriteria } from '../src/engine/core/criteria';
import { DrawingDocument } from '../src/engine/core/document';
import { migrateNative, parseNativeJson, serializeDocument, NATIVE_VERSION } from '../src/engine/core/native';

function makeSurface() {
  return createSurfaceFromPoints(
    [
      { id: 'p0', x: 0, y: -1, z: 1, label: 'P0' },
      { id: 'p1', x: 10, y: -1, z: 2, label: 'P1' },
      { id: 'p2', x: 0, y: 1, z: 1, label: 'P2' },
      { id: 'p3', x: 10, y: 1, z: 2, label: 'P3' },
    ],
    { name: 'G', crs: null, units: 'm', source: 'test', autoBoundary: true },
  );
}

describe('Phase 7 focused civil tests', () => {
  it('inserts a circular curve between connected tangents and keeps validation valid', () => {
    const alignment = createAlignment('a', 'A', [
      tangentEntity('t0', { x: 0, y: 0 }, { x: 200, y: 0 }),
      tangentEntity('t1', { x: 200, y: 0 }, { x: 400, y: 100 }),
    ]);
    const result = insertCircularCurve(alignment, 0, 100);
    expect(result.ok).toBe(true);
    expect(result.alignment!.validation.ok).toBe(true);
    expect(result.alignment!.entities.map((e) => e.kind)).toEqual(['tangent', 'circular', 'tangent']);
    expect((result.alignment!.entities[1] as { radius: number }).radius).toBe(100);
    expect(alignmentLength(result.alignment!)).toBeGreaterThan(0);
  });

  it('rejects a non-positive circular curve radius', () => {
    const alignment = createAlignment('a', 'A', [
      tangentEntity('t0', { x: 0, y: 0 }, { x: 200, y: 0 }),
      tangentEntity('t1', { x: 200, y: 0 }, { x: 400, y: 100 }),
    ]);
    expect(insertCircularCurve(alignment, 0, 0).ok).toBe(false);
    expect(insertCircularCurve(alignment, 0, -10).ok).toBe(false);
  });

  it('inserts an entry spiral before a circular curve and keeps validation valid', () => {
    const alignment = createAlignment('a', 'A', [
      tangentEntity('t0', { x: 0, y: 0 }, { x: 200, y: 0 }),
      tangentEntity('t1', { x: 200, y: 0 }, { x: 400, y: 100 }),
    ]);
    const curved = insertCircularCurve(alignment, 0, 100);
    expect(curved.ok).toBe(true);
    const spiraled = insertEntrySpiral(curved.alignment!, 0);
    expect(spiraled.ok).toBe(true);
    expect(spiraled.alignment!.validation.ok).toBe(true);
    expect(spiraled.alignment!.entities.slice(0, 3).map((e) => e.kind)).toEqual(['tangent', 'spiral', 'circular']);
    expect((spiraled.alignment!.entities[1] as { length: number }).length).toBeGreaterThan(0);
  });

  it('extracts an existing-ground profile with stations, grades, and valid validation', () => {
    const alignment = createAlignment('a', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 10, y: 0 })]);
    const profile = extractExistingProfile('vp', 'Existing', alignment, makeSurface(), 3);
    expect(profile.alignmentId).toBe(alignment.id);
    expect(profile.points.length).toBeGreaterThan(1);
    expect(profile.points[0].station).toBeCloseTo(0, 9);
    expect(profile.points[profile.points.length - 1].station).toBeCloseTo(10, 9);
    expect(profile.grades).toHaveLength(profile.points.length - 1);
    expect(profile.validation.ok).toBe(true);
  });

  it('rejects a non-positive extraction interval', () => {
    const alignment = createAlignment('a', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 10, y: 0 })]);
    expect(() => extractExistingProfile('vp', 'Existing', alignment, makeSurface(), 0)).toThrow(/interval/i);
  });

  it('reports pass, warning, and fail for a radius warning band', () => {
    const base = [
      tangentEntity('t0', { x: 0, y: 0 }, { x: 200, y: 0 }),
      tangentEntity('t1', { x: 200, y: 0 }, { x: 400, y: 100 }),
    ];
    const criteria = createCivilDesignCriteria('c', 'C', { minHorizontalRadius: 50, minHorizontalRadiusWarning: 75 });
    const passResult = checkAlignmentCriteria(insertCircularCurve(createAlignment('a', 'A', base), 0, 100).alignment!, criteria);
    const warningResult = checkAlignmentCriteria(insertCircularCurve(createAlignment('b', 'B', base), 0, 60).alignment!, criteria);
    const failResult = checkAlignmentCriteria(insertCircularCurve(createAlignment('d', 'D', base), 0, 40).alignment!, criteria);
    expect(passResult).toHaveLength(1);
    expect(passResult[0]).toMatchObject({ rule: 'Minimum horizontal radius', status: 'pass', actual: '100.000' });
    expect(warningResult).toHaveLength(1);
    expect(warningResult[0]).toMatchObject({ rule: 'Minimum horizontal radius', status: 'warning', actual: '60.000' });
    expect(failResult).toHaveLength(1);
    expect(failResult[0]).toMatchObject({ rule: 'Minimum horizontal radius', status: 'fail', actual: '40.000' });
  });

  it('handles an invalid radius warning threshold safely', () => {
    expect(createCivilDesignCriteria('c1', 'C1', { minHorizontalRadius: 50, minHorizontalRadiusWarning: 40 }).minHorizontalRadiusWarning).toBeNull();
    expect(createCivilDesignCriteria('c2', 'C2', { minHorizontalRadius: 50, minHorizontalRadiusWarning: 50 }).minHorizontalRadiusWarning).toBeNull();
    expect(createCivilDesignCriteria('c3', 'C3', { minHorizontalRadiusWarning: 75 }).minHorizontalRadiusWarning).toBeNull();
  });

  it('keeps radius warning status correct after geometry changes', () => {
    const alignment = createAlignment('a', 'A', [
      tangentEntity('t0', { x: 0, y: 0 }, { x: 200, y: 0 }),
      tangentEntity('t1', { x: 200, y: 0 }, { x: 400, y: 100 }),
    ]);
    const criteria = createCivilDesignCriteria('c', 'C', { minHorizontalRadius: 50, minHorizontalRadiusWarning: 75 });
    const warningAlignment = insertCircularCurve(alignment, 0, 60).alignment!;
    const passAlignment = insertCircularCurve(alignment, 0, 100).alignment!;
    expect(checkAlignmentCriteria(warningAlignment, criteria)[0].status).toBe('warning');
    expect(checkAlignmentCriteria(passAlignment, criteria)[0].status).toBe('pass');
  });

  it('reports criteria pass and fail for an alignment', () => {
    const alignment = createAlignment('a', 'A', [
      tangentEntity('t0', { x: 0, y: 0 }, { x: 200, y: 0 }),
      tangentEntity('t1', { x: 200, y: 0 }, { x: 400, y: 100 }),
    ]);
    const curved = insertCircularCurve(alignment, 0, 100);
    expect(curved.ok).toBe(true);
    const criteria = createCivilDesignCriteria('c', 'C', { minHorizontalRadius: 50, minCurveLength: 1000 });
    const results = checkAlignmentCriteria(curved.alignment!, criteria);
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({ rule: 'Minimum horizontal radius', status: 'pass' });
    expect(results[1]).toMatchObject({ rule: 'Minimum curve length', status: 'fail' });
  });

  it('reports criteria pass and fail for profile grades and K values', () => {
    const profile = createVerticalProfile('vp', 'VP');
    profile.grades.push(createGradeSegment('g1', 0, 100, 100, 6));
    profile.curves.push(createVerticalCurve('c1', 100, 105, 2, -3, 60));
    const strict = createCivilDesignCriteria('c', 'C', {
      minGradePercent: -5,
      maxGradePercent: 5,
      minCrestK: 1000,
    });
    const strictResults = checkProfileCriteria(profile, strict);
    expect(strictResults).toHaveLength(2);
    expect(strictResults[0]).toMatchObject({ rule: 'Maximum grade', status: 'fail' });
    expect(strictResults[1]).toMatchObject({ rule: 'Minimum crest K', status: 'fail' });

    const loose = createCivilDesignCriteria('c2', 'C2', { minGradePercent: -10, maxGradePercent: 10, minCrestK: 1 });
    const looseResults = checkProfileCriteria(profile, loose);
    expect(looseResults).toHaveLength(1);
    expect(looseResults[0]).toMatchObject({ rule: 'Minimum crest K', status: 'pass' });
  });

  it('migrates a v5 drawing to v12 with empty criteria', () => {
    const v5 = {
      format: 'SiteTrackerPro.Drawing',
      version: 5,
      name: 'v5 drawing',
      units: 'm',
      crs: null,
      layers: [{ id: 'layer-0', name: '0' }],
      entities: [],
      origin: { x: 0, y: 0 },
      gisLayers: [],
      gisLayerOrder: [],
      controlPoints: [],
      georef: null,
      surfaces: [],
      surfaceOrder: [],
      alignments: [],
      alignmentOrder: [],
      profiles: [],
      profileOrder: [],
    };
    const mig = migrateNative(v5 as any, 5);
    expect(mig.migrated).toBe(true);
    expect(mig.raw.version).toBe(NATIVE_VERSION);
    expect(mig.raw.criteria).toEqual([]);
    expect(mig.raw.criteriaOrder).toEqual([]);
    const { doc, warnings } = parseNativeJson(JSON.stringify(v5));
    expect(warnings.some((w) => /migrated from v5 to v12/i.test(w))).toBe(true);
    expect(doc.orderedCriteria()).toHaveLength(0);
  });

  it('round-trips criteria through native v6', () => {
    const doc = new DrawingDocument({ name: 'criteria', units: 'm' });
    const criteria = createCivilDesignCriteria('crit-1', 'C1', { minHorizontalRadius: 50, minGradePercent: -5, maxGradePercent: 5 });
    doc.addCriteria(criteria);
    const raw = serializeDocument(doc);
    expect(raw.version).toBe(12);
    expect(raw.criteria).toHaveLength(1);
    const { doc: loaded, warnings } = parseNativeJson(JSON.stringify(raw));
    expect(warnings).toEqual([]);
    expect(loaded.getCriteria(criteria.id)?.minHorizontalRadius).toBe(50);
    expect(loaded.orderedCriteria().map((c) => c.id)).toEqual([criteria.id]);
  });
});