import { describe, expect, it } from 'vitest';
import { DrawingDocument } from '../src/engine/core/document';
import { generateBoq } from '../src/engine/core/boq';
import { createAlignment, tangentEntity } from '../src/engine/core/alignment';
import { createVerticalProfile, createGradeSegment } from '../src/engine/core/vertical';
import { createSurfaceFromPoints } from '../src/engine/core/surfaces';
import { createRoadAssembly } from '../src/engine/core/assembly';
import { createCorridor, generateCorridor } from '../src/engine/core/corridor';
import { crsUnitWarnings, isGeographicCrs } from '../src/engine/core/crs';

describe('unit and CRS consistency fixes', () => {
  it('setUnits relabels units without rescaling coordinates', () => {
    const doc = new DrawingDocument({ name: 't', units: 'm' });
    doc.addEntity({ kind: 'point', x: 1000, y: 2000 });
    doc.setUnits('km');
    const g = doc.entityList()[0].geometry as { kind: string; x: number; y: number };
    expect(g.x).toBeCloseTo(1000, 9);
    expect(g.y).toBeCloseTo(2000, 9);
    expect(doc.state.units).toBe('km');
  });

  it('crsUnitWarnings flags a metre CRS with non-metre units', () => {
    const w = crsUnitWarnings('EPSG:32637', 'ft');
    expect(w.length).toBeGreaterThan(0);
    expect(w[0]).toMatch(/metres/);
    expect(crsUnitWarnings('EPSG:32637', 'm')).toEqual([]);
  });

  it('isGeographicCrs identifies EPSG:4326', () => {
    expect(isGeographicCrs('EPSG:4326')).toBe(true);
    expect(isGeographicCrs('EPSG:32637')).toBe(false);
  });

  it('BOQ labels follow the drawing units', () => {
    const alignment = createAlignment('a1', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
    const profile = createVerticalProfile('p1', 'P', alignment.id, 'ft');
    // Profile in feet must cover the 100 m alignment: 100 / 0.3048 = 328.0839895 ft.
    profile.grades.push(createGradeSegment('g1', 0, 0, 100 / 0.3048, 0));
    const pts: { id: string; x: number; y: number; z: number }[] = [];
    let i = 0;
    for (let y = -10; y <= 10; y += 10) for (let x = 0; x <= 100; x += 10) pts.push({ id: `p${i++}`, x, y, z: 0 });
    const surface = createSurfaceFromPoints(pts, { name: 'flat' });
    const assembly = createRoadAssembly('asm1', 'Asm', {
      lanes: [{ id: 'l1', side: 'right', width: 3.5, crossfall: null }],
      pavementLayers: [{ id: 'base', name: 'Base', thickness: 0.15 }],
    });
    assembly.lanes.push({ id: 'l2', side: 'left', width: 3.5, crossfall: null });
    const corridor = createCorridor('c1', 'C', { alignmentId: alignment.id, profileId: profile.id, existingSurfaceId: surface.id, assemblyId: assembly.id, stationInterval: 25 });
    const generated = generateCorridor(corridor, alignment, profile, surface, assembly);
    const doc = new DrawingDocument({ name: 't', units: 'ft' });
    doc.addAlignment(alignment);
    doc.addProfile(profile);
    doc.addSurface(surface);
    doc.addAssembly(assembly);
    doc.addCorridor(generated);
    const items = generateBoq(doc);
    const cl = items.find((i) => i.code === 'CL-LENGTH')!;
    expect(cl.unit).toBe('ft');
    const pv = items.find((i) => i.code === 'PV-BASE')!;
    expect(pv.unit).toBe('ft3');
  });

  it('document crsUnitWarnings exposes mismatches', () => {
    const doc = new DrawingDocument({ name: 't', units: 'ft', crs: 'EPSG:32637' });
    expect(doc.crsUnitWarnings().length).toBeGreaterThan(0);
  });
});