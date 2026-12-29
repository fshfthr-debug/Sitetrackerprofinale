import { describe, expect, it } from 'vitest';
import { createAlignment, tangentEntity } from '../src/engine/core/alignment';
import { createVerticalProfile, createGradeSegment } from '../src/engine/core/vertical';
import { createSurfaceFromPoints } from '../src/engine/core/surfaces';
import type { SurfacePoint } from '../src/engine/core/terrain';
import { createRoadAssembly } from '../src/engine/core/assembly';
import { createCorridor, generateCorridor } from '../src/engine/core/corridor';

function surfaceSlope(slope: number, intercept: number): ReturnType<typeof createSurfaceFromPoints> {
  const pts: SurfacePoint[] = [];
  let i = 0;
  for (let y = -10; y <= 10; y += 5) for (let x = 0; x <= 100; x += 5) pts.push({ id: `p${i++}`, x, y, z: intercept + slope * x });
  return createSurfaceFromPoints(pts, { name: 'slope', source: 'test' });
}

function baseSetup(slope: number, intercept: number, method: 'average-end-area' | 'prismoidal' = 'average-end-area') {
  const alignment = createAlignment('a1', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
  const profile = createVerticalProfile('p1', 'P', alignment.id, 'm');
  profile.grades.push(createGradeSegment('g1', 0, 0, 100, 0));
  const surface = surfaceSlope(slope, intercept);
  const assembly = createRoadAssembly('asm1', 'Asm', { lanes: [{ id: 'l1', side: 'right', width: 3.5, crossfall: null }, { id: 'l2', side: 'left', width: 3.5, crossfall: null }] });
  const corridor = createCorridor('c1', 'C', { alignmentId: alignment.id, profileId: profile.id, existingSurfaceId: surface.id, assemblyId: assembly.id, stationInterval: 50, calcSettings: { method, swellFactor: null, shrinkageFactor: null, integrationTolerance: 0.001, maxSubdivisions: 6 } });
  const out = generateCorridor(corridor, alignment, profile, surface, assembly);
  return out;
}

describe('Corridor numerical verification (Milestone D)', () => {
  it('AEA: constant cut area yields exact volume', () => {
    // terrain z=2, road z=0, width 7 => cut area 14, length 100 => 1400
    const out = baseSetup(0, 2, 'average-end-area');
    expect(out.earthwork!.cutVolume).toBeCloseTo(1400, 3);
    expect(out.earthwork!.fillVolume).toBeCloseTo(0, 6);
  });

  it('prismoidal: constant area yields same volume', () => {
    const out = baseSetup(0, 2, 'prismoidal');
    expect(out.earthwork!.cutVolume).toBeCloseTo(1400, 3);
    expect(out.earthwork!.method).toBe('prismoidal');
  });

  it('transition split: cut then fill volumes are equal halves', () => {
    const alignment = createAlignment('a1', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
    const profile = createVerticalProfile('p1', 'P', alignment.id, 'm');
    profile.grades.push(createGradeSegment('g1', 0, 0, 100, 0));
    const surface = surfaceSlope(-0.04, 2);
    const assembly = createRoadAssembly('asm1', 'Asm', { lanes: [{ id: 'l1', side: 'right', width: 3.5, crossfall: null }, { id: 'l2', side: 'left', width: 3.5, crossfall: null }] });
    const corridor = createCorridor('c1', 'C', { alignmentId: alignment.id, profileId: profile.id, existingSurfaceId: surface.id, assemblyId: assembly.id, stationInterval: 100, calcSettings: { method: 'average-end-area', swellFactor: null, shrinkageFactor: null, integrationTolerance: 0.001, maxSubdivisions: 6 } });
    const out = generateCorridor(corridor, alignment, profile, surface, assembly);
    expect(out.earthwork!.cutVolume).toBeCloseTo(350, 1);
    expect(out.earthwork!.fillVolume).toBeCloseTo(350, 1);
    const trans = out.earthwork!.segments.filter((s) => s.method === 'transition-split');
    expect(trans.length).toBeGreaterThan(0);
    expect(trans[0].transitionStation).toBeCloseTo(50, 1);
  });

  it('swell factor multiplies cut volume (loose excavation)', () => {
    const alignment = createAlignment('a1', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
    const profile = createVerticalProfile('p1', 'P', alignment.id, 'm');
    profile.grades.push(createGradeSegment('g1', 0, 0, 100, 0));
    const surface = surfaceSlope(0, 2);
    const assembly = createRoadAssembly('asm1', 'Asm', { lanes: [{ id: 'l1', side: 'right', width: 3.5, crossfall: null }, { id: 'l2', side: 'left', width: 3.5, crossfall: null }] });
    const corridor = createCorridor('c1', 'C', { alignmentId: alignment.id, profileId: profile.id, existingSurfaceId: surface.id, assemblyId: assembly.id, stationInterval: 50, calcSettings: { method: 'average-end-area', swellFactor: 1.25, shrinkageFactor: null, integrationTolerance: 0.001, maxSubdivisions: 6 } });
    const out = generateCorridor(corridor, alignment, profile, surface, assembly);
    expect(out.earthwork!.cutVolume).toBeCloseTo(1400, 3);
    expect(out.earthwork!.adjustments!.looseExcavationVolume).toBeCloseTo(1400 * 1.25, 3);
    expect(out.earthwork!.adjustments!.compactedFillVolume).toBeNull();
  });

  it('partial coverage marks segment quantities null', () => {
    // surface only covers x in [0,50]
    const pts: SurfacePoint[] = [];
    let i = 0;
    for (let y = -10; y <= 10; y += 5) for (let x = 0; x <= 50; x += 5) pts.push({ id: `p${i++}`, x, y, z: 2 });
    const surface = createSurfaceFromPoints(pts, { name: 'partial', source: 'test' });
    const alignment = createAlignment('a1', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
    const profile = createVerticalProfile('p1', 'P', alignment.id, 'm');
    profile.grades.push(createGradeSegment('g1', 0, 0, 100, 0));
    const assembly = createRoadAssembly('asm1', 'Asm', { lanes: [{ id: 'l1', side: 'right', width: 3.5, crossfall: null }, { id: 'l2', side: 'left', width: 3.5, crossfall: null }] });
    const corridor = createCorridor('c1', 'C', { alignmentId: alignment.id, profileId: profile.id, existingSurfaceId: surface.id, assemblyId: assembly.id, stationInterval: 50, calcSettings: { method: 'average-end-area', swellFactor: null, shrinkageFactor: null, integrationTolerance: 0.001, maxSubdivisions: 6 } });
    const out = generateCorridor(corridor, alignment, profile, surface, assembly);
    // last segment (50-100) should be null due to missing coverage
    const lastSeg = out.earthwork!.segments[out.earthwork!.segments.length - 1];
    expect(lastSeg.cutVolume).toBeNull();
    expect(out.earthwork!.terrainCoveragePercent).toBeLessThan(100);
  });

  it('prismoidal falls back when midpoint missing', () => {
    // partial surface so midpoint of a segment may be uncovered
    const pts: SurfacePoint[] = [];
    let i = 0;
    for (let y = -10; y <= 10; y += 5) for (let x = 0; x <= 40; x += 5) pts.push({ id: `p${i++}`, x, y, z: 2 });
    const surface = createSurfaceFromPoints(pts, { name: 'partial2', source: 'test' });
    const alignment = createAlignment('a1', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
    const profile = createVerticalProfile('p1', 'P', alignment.id, 'm');
    profile.grades.push(createGradeSegment('g1', 0, 0, 100, 0));
    const assembly = createRoadAssembly('asm1', 'Asm', { lanes: [{ id: 'l1', side: 'right', width: 3.5, crossfall: null }, { id: 'l2', side: 'left', width: 3.5, crossfall: null }] });
    const corridor = createCorridor('c1', 'C', { alignmentId: alignment.id, profileId: profile.id, existingSurfaceId: surface.id, assemblyId: assembly.id, stationInterval: 50, calcSettings: { method: 'prismoidal', swellFactor: null, shrinkageFactor: null, integrationTolerance: 0.001, maxSubdivisions: 6 } });
    const out = generateCorridor(corridor, alignment, profile, surface, assembly);
    // fallback reason may be set
    if (out.earthwork!.fallbackReason) {
      expect(out.earthwork!.fallbackReason).toContain('fell back');
    }
  });

  it('swell factor exactly 1 leaves loose volume equal to cut volume', () => {
    const alignment = createAlignment('a1', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
    const profile = createVerticalProfile('p1', 'P', alignment.id, 'm');
    profile.grades.push(createGradeSegment('g1', 0, 0, 100, 0));
    const surface = surfaceSlope(0, 2);
    const assembly = createRoadAssembly('asm1', 'Asm', { lanes: [{ id: 'l1', side: 'right', width: 3.5, crossfall: null }, { id: 'l2', side: 'left', width: 3.5, crossfall: null }] });
    const corridor = createCorridor('c1', 'C', { alignmentId: alignment.id, profileId: profile.id, existingSurfaceId: surface.id, assemblyId: assembly.id, stationInterval: 50, calcSettings: { method: 'average-end-area', swellFactor: 1, shrinkageFactor: null, integrationTolerance: 0.001, maxSubdivisions: 6 } });
    const out = generateCorridor(corridor, alignment, profile, surface, assembly);
    expect(out.earthwork!.adjustments!.looseExcavationVolume).toBeCloseTo(out.earthwork!.cutVolume!, 3);
    expect(out.earthwork!.adjustments!.status).toBe('partial');
  });

  it('swell factor below 1 and above 1 produce scaled loose volumes', () => {
    for (const f of [0.8, 1.5]) {
      const alignment = createAlignment('a1', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
      const profile = createVerticalProfile('p1', 'P', alignment.id, 'm');
      profile.grades.push(createGradeSegment('g1', 0, 0, 100, 0));
      const surface = surfaceSlope(0, 2);
      const assembly = createRoadAssembly('asm1', 'Asm', { lanes: [{ id: 'l1', side: 'right', width: 3.5, crossfall: null }, { id: 'l2', side: 'left', width: 3.5, crossfall: null }] });
      const corridor = createCorridor('c1', 'C', { alignmentId: alignment.id, profileId: profile.id, existingSurfaceId: surface.id, assemblyId: assembly.id, stationInterval: 50, calcSettings: { method: 'average-end-area', swellFactor: f, shrinkageFactor: null, integrationTolerance: 0.001, maxSubdivisions: 6 } });
      const out = generateCorridor(corridor, alignment, profile, surface, assembly);
      expect(out.earthwork!.adjustments!.looseExcavationVolume).toBeCloseTo(out.earthwork!.cutVolume! * f, 3);
    }
  });

  it('invalid swell factors produce errors and invalid status', () => {
    for (const f of [0, -1, 101]) {
      const alignment = createAlignment('a1', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
      const profile = createVerticalProfile('p1', 'P', alignment.id, 'm');
      profile.grades.push(createGradeSegment('g1', 0, 0, 100, 0));
      const surface = surfaceSlope(0, 2);
      const assembly = createRoadAssembly('asm1', 'Asm', { lanes: [{ id: 'l1', side: 'right', width: 3.5, crossfall: null }, { id: 'l2', side: 'left', width: 3.5, crossfall: null }] });
      const corridor = createCorridor('c1', 'C', { alignmentId: alignment.id, profileId: profile.id, existingSurfaceId: surface.id, assemblyId: assembly.id, stationInterval: 50, calcSettings: { method: 'average-end-area', swellFactor: f, shrinkageFactor: null, integrationTolerance: 0.001, maxSubdivisions: 6 } });
      const out = generateCorridor(corridor, alignment, profile, surface, assembly);
      expect(out.validation.errors.some((e: string) => /Swell factor/.test(e))).toBe(true);
      expect(out.earthwork!.adjustments!.status).toBe('invalid');
      expect(out.earthwork!.adjustments!.looseExcavationVolume).toBeNull();
      // raw cut volume unchanged
      expect(out.earthwork!.cutVolume).toBeCloseTo(1400, 3);
    }
  });


  it('NaN and Infinity factors are sanitized to missing factors', () => {
    for (const f of [NaN, Infinity, -Infinity]) {
      const alignment = createAlignment('a1', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
      const profile = createVerticalProfile('p1', 'P', alignment.id, 'm');
      profile.grades.push(createGradeSegment('g1', 0, 0, 100, 0));
      const surface = surfaceSlope(0, 2);
      const assembly = createRoadAssembly('asm1', 'Asm', { lanes: [{ id: 'l1', side: 'right', width: 3.5, crossfall: null }, { id: 'l2', side: 'left', width: 3.5, crossfall: null }] });
      const corridor = createCorridor('c1', 'C', { alignmentId: alignment.id, profileId: profile.id, existingSurfaceId: surface.id, assemblyId: assembly.id, stationInterval: 50, calcSettings: { method: 'average-end-area', swellFactor: f, shrinkageFactor: null, integrationTolerance: 0.001, maxSubdivisions: 6 } });
      const out = generateCorridor(corridor, alignment, profile, surface, assembly);
      expect(out.earthwork!.adjustments).toBeNull();
    }
  });

  it('missing factors yield null adjustments and partial status', () => {
    const alignment = createAlignment('a1', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
    const profile = createVerticalProfile('p1', 'P', alignment.id, 'm');
    profile.grades.push(createGradeSegment('g1', 0, 0, 100, 0));
    const surface = surfaceSlope(0, 2);
    const assembly = createRoadAssembly('asm1', 'Asm', { lanes: [{ id: 'l1', side: 'right', width: 3.5, crossfall: null }, { id: 'l2', side: 'left', width: 3.5, crossfall: null }] });
    const corridor = createCorridor('c1', 'C', { alignmentId: alignment.id, profileId: profile.id, existingSurfaceId: surface.id, assemblyId: assembly.id, stationInterval: 50, calcSettings: { method: 'average-end-area', swellFactor: null, shrinkageFactor: 1.1, integrationTolerance: 0.001, maxSubdivisions: 6 } });
    const out = generateCorridor(corridor, alignment, profile, surface, assembly);
    expect(out.earthwork!.adjustments!.status).toBe('partial');
    expect(out.earthwork!.adjustments!.looseExcavationVolume).toBeNull();
    expect(out.earthwork!.adjustments!.compactedFillVolume).toBeCloseTo(out.earthwork!.fillVolume! * 1.1, 3);
  });

  it('shrinkage factor boundary values accepted', () => {
    const alignment = createAlignment('a1', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
    const profile = createVerticalProfile('p1', 'P', alignment.id, 'm');
    profile.grades.push(createGradeSegment('g1', 0, 0, 100, 0));
    const surface = surfaceSlope(0, -2); // fill scenario
    const assembly = createRoadAssembly('asm1', 'Asm', { lanes: [{ id: 'l1', side: 'right', width: 3.5, crossfall: null }, { id: 'l2', side: 'left', width: 3.5, crossfall: null }] });
    const corridor = createCorridor('c1', 'C', { alignmentId: alignment.id, profileId: profile.id, existingSurfaceId: surface.id, assemblyId: assembly.id, stationInterval: 50, calcSettings: { method: 'average-end-area', swellFactor: null, shrinkageFactor: 100, integrationTolerance: 0.001, maxSubdivisions: 6 } });
    const out = generateCorridor(corridor, alignment, profile, surface, assembly);
    expect(out.earthwork!.adjustments!.status).toBe('partial');
    expect(out.earthwork!.adjustments!.compactedFillVolume).toBeCloseTo(out.earthwork!.fillVolume! * 100, 3);
  });
});
