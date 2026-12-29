import { describe, expect, it } from 'vitest';
import { createAlignment, tangentEntity } from '../src/engine/core/alignment';
import { createVerticalProfile, createGradeSegment } from '../src/engine/core/vertical';
import { createSurfaceFromPoints } from '../src/engine/core/surfaces';
import type { SurfacePoint } from '../src/engine/core/terrain';
import { createRoadAssembly } from '../src/engine/core/assembly';
import { createCorridor, generateCorridor, isCorridorStale } from '../src/engine/core/corridor';
import { DrawingDocument } from '../src/engine/core/document';

const pts = (list: [number, number, number][]): SurfacePoint[] =>
  list.map(([x, y, z], i) => ({ id: `p${i}`, x, y, z }));

function flatSurface(z: number, size = 200): ReturnType<typeof createSurfaceFromPoints> {
  const grid: [number, number, number][] = [];
  for (let y = -size; y <= size; y += 10) for (let x = -size; x <= size; x += 10) grid.push([x, y, z]);
  return createSurfaceFromPoints(grid.map(([x, y, z], i) => ({ id: `p${i}`, x, y, z })), { name: `flat ${z}`, source: 'test' });
}

describe('Corridor generation (Milestone C)', () => {
  it('straight corridor on flat terrain with matching elevation yields zero cut/fill', () => {
    const alignment = createAlignment('a1', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
    const profile = createVerticalProfile('p1', 'P', alignment.id, 'm');
    profile.grades.push(createGradeSegment('g1', 0, 0, 100, 0));
    const surface = flatSurface(0);
    const assembly = createRoadAssembly('asm1', 'Asm', { lanes: [{ id: 'l1', side: 'right', width: 3.5, crossfall: null }, { id: 'l2', side: 'left', width: 3.5, crossfall: null }] });
    const corridor = createCorridor('c1', 'C', { alignmentId: alignment.id, profileId: profile.id, existingSurfaceId: surface.id, assemblyId: assembly.id, stationInterval: 25 });
    const out = generateCorridor(corridor, alignment, profile, surface, assembly);
    expect(out.status).toBe('valid');
    expect(out.sections.length).toBe(5); // 0,25,50,75,100
    for (const s of out.sections) {
      expect(s.cutArea).toBeCloseTo(0, 6);
      expect(s.fillArea).toBeCloseTo(0, 6);
      expect(s.terrainCoverage).toBe(true);
    }
    expect(out.earthwork!.cutVolume).toBeCloseTo(0, 6);
    expect(out.earthwork!.fillVolume).toBeCloseTo(0, 6);
  });

  it('cut-only section when terrain is above the road', () => {
    const alignment = createAlignment('a1', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
    const profile = createVerticalProfile('p1', 'P', alignment.id, 'm');
    profile.grades.push(createGradeSegment('g1', 0, 0, 100, 0));
    const surface = flatSurface(2);
    const assembly = createRoadAssembly('asm1', 'Asm', { lanes: [{ id: 'l1', side: 'right', width: 3.5, crossfall: null }, { id: 'l2', side: 'left', width: 3.5, crossfall: null }] });
    const corridor = createCorridor('c1', 'C', { alignmentId: alignment.id, profileId: profile.id, existingSurfaceId: surface.id, assemblyId: assembly.id, stationInterval: 50 });
    const out = generateCorridor(corridor, alignment, profile, surface, assembly);
    expect(out.status).toBe('valid');
    // cut area per section ~ 2 * 7 = 14
    for (const s of out.sections) {
      expect(s.cutArea).toBeGreaterThan(10);
      expect(s.fillArea).toBeCloseTo(0, 6);
    }
    expect(out.earthwork!.cutVolume).toBeGreaterThan(0);
    expect(out.earthwork!.fillVolume).toBeCloseTo(0, 6);
  });

  it('fill-only section when terrain is below the road', () => {
    const alignment = createAlignment('a1', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
    const profile = createVerticalProfile('p1', 'P', alignment.id, 'm');
    profile.grades.push(createGradeSegment('g1', 0, 5, 100, 5)); // road at 5m
    const surface = flatSurface(0);
    const assembly = createRoadAssembly('asm1', 'Asm', { lanes: [{ id: 'l1', side: 'right', width: 3.5, crossfall: null }, { id: 'l2', side: 'left', width: 3.5, crossfall: null }] });
    const corridor = createCorridor('c1', 'C', { alignmentId: alignment.id, profileId: profile.id, existingSurfaceId: surface.id, assemblyId: assembly.id, stationInterval: 50 });
    const out = generateCorridor(corridor, alignment, profile, surface, assembly);
    expect(out.status).toBe('valid');
    for (const s of out.sections) {
      expect(s.fillArea).toBeGreaterThan(0);
      expect(s.cutArea).toBeCloseTo(0, 6);
    }
  });

  it('missing terrain surface yields insufficient-data status', () => {
    const alignment = createAlignment('a1', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
    const profile = createVerticalProfile('p1', 'P', alignment.id, 'm');
    profile.grades.push(createGradeSegment('g1', 0, 0, 100, 0));
    const assembly = createRoadAssembly('asm1', 'Asm', {});
    const corridor = createCorridor('c1', 'C', { alignmentId: alignment.id, profileId: profile.id, existingSurfaceId: null, assemblyId: assembly.id, stationInterval: 50 });
    const out = generateCorridor(corridor, alignment, profile, null, assembly);
    expect(out.status).toBe('insufficient-data');
    expect(out.sections.every((s) => !s.terrainCoverage)).toBe(true);
  });

  it('missing alignment reference yields error status', () => {
    const corridor = createCorridor('c1', 'C', { stationInterval: 20 });
    const out = generateCorridor(corridor, null, null, null, null);
    expect(out.status).toBe('error');
    expect(out.validation.errors.length).toBeGreaterThan(0);
  });

  it('critical stations include curve endpoints and user stations', () => {
    const alignment = createAlignment('a1', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
    const profile = createVerticalProfile('p1', 'P', alignment.id, 'm');
    profile.grades.push(createGradeSegment('g1', 0, 0, 100, 0));
    const surface = flatSurface(0);
    const assembly = createRoadAssembly('asm1', 'Asm', {});
    const corridor = createCorridor('c1', 'C', { alignmentId: alignment.id, profileId: profile.id, existingSurfaceId: surface.id, assemblyId: assembly.id, stationInterval: 30, criticalStations: [17] });
    const out = generateCorridor(corridor, alignment, profile, surface, assembly);
    const sts = out.sections.map((s) => s.station);
    expect(sts).toContain(0);
    expect(sts).toContain(100);
    expect(sts).toContain(17);
  });

  it('isCorridorStale detects reference and stamp changes', () => {
    const alignment = createAlignment('a1', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
    const profile = createVerticalProfile('p1', 'P', alignment.id, 'm');
    profile.grades.push(createGradeSegment('g1', 0, 0, 100, 0));
    const surface = flatSurface(0);
    const assembly = createRoadAssembly('asm1', 'Asm', {});
    const corridor = createCorridor('c1', 'C', { alignmentId: alignment.id, profileId: profile.id, existingSurfaceId: surface.id, assemblyId: assembly.id, stationInterval: 25 });
    const out = generateCorridor(corridor, alignment, profile, surface, assembly);
    expect(isCorridorStale(out, alignment, profile, surface, assembly)).toBe(false);
    // change alignment name (stamp changes via modifiedAt? provenance not changed by name; stamp uses modifiedAt+length, unchanged) -> use a different alignment
    const alignment2 = createAlignment('a2', 'B', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
    expect(isCorridorStale(out, alignment2, profile, surface, assembly)).toBe(true);
  });

  it('deterministic: same inputs produce identical section cut/fill', () => {
    const alignment = createAlignment('a1', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
    const profile = createVerticalProfile('p1', 'P', alignment.id, 'm');
    profile.grades.push(createGradeSegment('g1', 0, 0, 100, 0));
    const surface = flatSurface(1.234);
    const assembly = createRoadAssembly('asm1', 'Asm', { lanes: [{ id: 'l1', side: 'right', width: 3.5, crossfall: null }] });
    const c1 = createCorridor('c1', 'C', { alignmentId: alignment.id, profileId: profile.id, existingSurfaceId: surface.id, assemblyId: assembly.id, stationInterval: 10 });
    const c2 = createCorridor('c2', 'C', { alignmentId: alignment.id, profileId: profile.id, existingSurfaceId: surface.id, assemblyId: assembly.id, stationInterval: 10 });
    const o1 = generateCorridor(c1, alignment, profile, surface, assembly);
    const o2 = generateCorridor(c2, alignment, profile, surface, assembly);
    expect(o1.sections.map((s) => s.cutArea)).toEqual(o2.sections.map((s) => s.cutArea));
    expect(o1.earthwork!.cutVolume).toBe(o2.earthwork!.cutVolume);
  });
  it('geometry arrays align with sections', () => {
    const alignment = createAlignment('a1', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
    const profile = createVerticalProfile('p1', 'P', alignment.id, 'm');
    profile.grades.push(createGradeSegment('g1', 0, 0, 100, 0));
    const surface = flatSurface(1);
    const assembly = createRoadAssembly('asm1', 'Asm', {});
    const corridor = createCorridor('c1', 'C', { alignmentId: alignment.id, profileId: profile.id, existingSurfaceId: surface.id, assemblyId: assembly.id, stationInterval: 25 });
    const out = generateCorridor(corridor, alignment, profile, surface, assembly);
    expect(out.geometry!.centerline.length).toBe(out.sections.length);
    expect(out.geometry!.leftEdge.length).toBe(out.sections.length);
    expect(out.geometry!.rightEdge.length).toBe(out.sections.length);
    // station order
    for (let i = 1; i < out.sections.length; i++) expect(out.sections[i].station).toBeGreaterThan(out.sections[i-1].station);
  });
});
