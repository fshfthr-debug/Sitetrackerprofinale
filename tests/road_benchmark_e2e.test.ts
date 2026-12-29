import { describe, expect, it } from 'vitest';
import { DrawingDocument } from '../src/engine/core/document';
import { createAlignment, tangentEntity, circularEntity, alignmentLength, pointAtAlignment } from '../src/engine/core/alignment';
import { createVerticalProfile, createGradeSegment, profileElevationAt } from '../src/engine/core/vertical';
import { createSurfaceFromPoints } from '../src/engine/core/surfaces';
import { createRoadAssembly } from '../src/engine/core/assembly';
import { createCorridor, generateCorridor } from '../src/engine/core/corridor';
import { generateBoq } from '../src/engine/core/boq';
import { serializeDocument, parseNativeJson } from '../src/engine/core/native';
import { serializeLandXml, parseLandXml } from '../src/engine/core/landxml';

const L_TANGENT = 100;
const R = 50;
const L_CURVE = (Math.PI * R) / 2; // quarter circle
const L_TOTAL = L_TANGENT + L_CURVE;
const GRADE = 0.02;
const TERRAIN_Z = 21;
const WIDTH = 7;
const THICKNESS = 0.15;

function makeSurface(z: number) {
  const pts: { id: string; x: number; y: number; z: number }[] = [];
  let i = 0;
  for (let y = -10; y <= 60; y += 5) {
    for (let x = 0; x <= 160; x += 5) {
      pts.push({ id: `p${i++}`, x, y, z });
    }
  }
  return createSurfaceFromPoints(pts, { name: 'Terrain', crs: null, units: 'm' });
}

function makeDoc(surfaceZ = TERRAIN_Z) {
  const doc = new DrawingDocument({ name: 'Road benchmark', units: 'm', crs: 'EPSG:32637' });
  const a = createAlignment('a1', 'Mainline', [
    tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 }),
    circularEntity('c1', { x: 100, y: 50 }, R, { x: 100, y: 0 }, { x: 150, y: 50 }),
  ]);
  doc.addAlignment(a);

  const p = createVerticalProfile('p1', 'Longitudinal', a.id, 'm');
  p.points.push({ station: 0, elevation: 10 });
  p.points.push({ station: L_TOTAL, elevation: 10 + GRADE * L_TOTAL });
  p.grades.push(createGradeSegment('g1', 0, 10, L_TOTAL, GRADE * 100));
  doc.addProfile(p);

  const s = makeSurface(surfaceZ);
  doc.addSurface(s);

  const assembly = createRoadAssembly('asm1', 'Standard 7 m', {
    lanes: [
      { id: 'L', side: 'left', width: 3.5, crossfall: null },
      { id: 'R', side: 'right', width: 3.5, crossfall: null },
    ],
    pavementLayers: [{ id: 'base', name: 'Base', thickness: THICKNESS }],
    crownCrossfall: 0,
  });
  doc.addAssembly(assembly);

  const corridor = createCorridor('cor1', 'Mainline corridor', {
    alignmentId: a.id,
    profileId: p.id,
    existingSurfaceId: s.id,
    assemblyId: assembly.id,
    stationInterval: 20,
  });
  doc.addCorridor(corridor);
  const generated = generateCorridor(corridor, a, p, s, assembly);
  doc.updateCorridor(corridor.id, () => generated);
  return { doc, alignment: a, profile: p, surface: s, assembly, corridor: generated };
}

describe('Phase C end-to-end road benchmark', () => {
  it('alignment geometry and chainage', () => {
    const { alignment } = makeDoc();
    expect(alignmentLength(alignment)).toBeCloseTo(L_TOTAL, 6);
    const p0 = pointAtAlignment(alignment, 0);
    const p100 = pointAtAlignment(alignment, 100);
    const pEnd = pointAtAlignment(alignment, L_TOTAL);
    expect(p0.x).toBeCloseTo(0, 6);
    expect(p0.y).toBeCloseTo(0, 6);
    expect(p100.x).toBeCloseTo(100, 6);
    expect(p100.y).toBeCloseTo(0, 6);
    expect(pEnd.x).toBeCloseTo(150, 6);
    expect(pEnd.y).toBeCloseTo(50, 6);
    const c = alignment.entities[1] as any;
    expect(c.kind).toBe('circular');
    expect(c.radius).toBeCloseTo(R, 6);
    expect(c.center.x).toBeCloseTo(100, 6);
    expect(c.center.y).toBeCloseTo(50, 6);
  });

  it('vertical profile elevations and grades', () => {
    const { profile } = makeDoc();
    expect(profile.grades[0].grade).toBeCloseTo(GRADE, 6);
    for (const s of [0, 50, 100, L_TOTAL]) {
      expect(profileElevationAt(profile, s)).toBeCloseTo(10 + GRADE * s, 6);
    }
  });

  it('corridor cross-sections and earthwork', () => {
    const { corridor } = makeDoc();
    const first = corridor.sections[0];
    const last = corridor.sections[corridor.sections.length - 1];
    expect(first.station).toBeCloseTo(0, 6);
    expect(first.cutArea).toBeCloseTo(WIDTH * (TERRAIN_Z - 10), 6);
    expect(last.cutArea).toBeCloseTo(WIDTH * (TERRAIN_Z - (10 + GRADE * L_TOTAL)), 6);
    const expected = WIDTH * (11 * L_TOTAL - 0.01 * L_TOTAL * L_TOTAL);
    expect(corridor.earthwork?.cutVolume).toBeCloseTo(expected, 1);
    expect(corridor.earthwork?.fillVolume).toBeCloseTo(0, 6);
  });

  it('pavement and BOQ reconciliation', () => {
    const { doc, alignment, corridor } = makeDoc();
    const items = generateBoq(doc);
    const cut = items.find((i) => i.code === 'EW-CUT')!;
    const cl = items.find((i) => i.code === 'CL-LENGTH')!;
    const pv = items.find((i) => i.code === 'PV-BASE')!;
    expect(cut.quantity).toBeCloseTo(corridor.earthwork!.cutVolume!, 6);
    // Centreline length is the exact alignment distance, not the station chord polyline.
    expect(cl.quantity).toBeCloseTo(L_TOTAL, 6);
    const chordLength = corridor.geometry!.centerline.reduce((a, p, i, arr) => i ? a + Math.hypot(p.x - arr[i-1].x, p.y - arr[i-1].y) : a, 0);
    expect(L_TOTAL - chordLength).toBeGreaterThan(0.5);
    // Pavement plan area is exact: width times alignment length = 7 * 178.539816...
    expect(pv.quantity).toBeCloseTo(WIDTH * L_TOTAL * THICKNESS, 6);
    expect(corridor.quantities!.pavementAreaMethod).toBe('analytic-curvature-integration');
    expect(alignmentLength(alignment)).toBeCloseTo(L_TOTAL, 6);
  });

  it('persistence and recalculation', () => {
    const { doc } = makeDoc();
    const raw = serializeDocument(doc);
    const text = JSON.stringify(raw);
    const parsed = parseNativeJson(text);
    expect(parsed.warnings).toEqual([]);
    expect(parsed.doc.state.corridors.size).toBe(1);
    const c = parsed.doc.state.corridors.get('cor1')!;
    expect(c.earthwork?.cutVolume).toBeCloseTo(doc.state.corridors.get('cor1')!.earthwork!.cutVolume!, 6);
    expect(c.geometry?.centerline.length).toBe(doc.state.corridors.get('cor1')!.geometry!.centerline.length);

    // Edit terrain elevation and regenerate.
    const d2 = parsed.doc;
    const a = d2.state.alignments.get('a1')!;
    const p = d2.state.profiles.get('p1')!;
    const oldSurface = Array.from(d2.state.surfaces.values()).find((s) => s.name === 'Terrain')!;
    const newSurface = makeSurface(20);
    newSurface.id = oldSurface.id;
    newSurface.name = oldSurface.name;
    d2.removeSurface(oldSurface.id);
    d2.addSurface(newSurface);
    const assembly = d2.state.assemblies.get('asm1')!;
    const corridor = d2.state.corridors.get('cor1')!;
    const regenerated = generateCorridor(corridor, a, p, newSurface, assembly);
    const oldCorr = doc.state.corridors.get('cor1')!;
    const oldCut = oldCorr.earthwork!.cutVolume!;
    expect(regenerated.earthwork!.cutVolume).toBeCloseTo(oldCut - WIDTH * L_TOTAL, 1);
  });

  it('LandXML round-trip', () => {
    const { doc } = makeDoc();
    const xml = serializeLandXml(doc);
    const parsed = parseLandXml(xml);
    expect(parsed.alignments.length).toBe(1);
    const a = parsed.alignments[0];
    expect(a.entities.length).toBe(2);
    const c = a.entities[1] as any;
    expect(c.kind).toBe('circular');
    expect(c.center.x).toBeCloseTo(100, 6);
    expect(c.center.y).toBeCloseTo(50, 6);
    expect(c.radius).toBeCloseTo(R, 6);
    expect(parsed.profiles.length).toBe(1);
    expect(parsed.profiles[0].points.length).toBe(2);
    expect(parsed.surfaces.length).toBe(1);
    expect(parsed.surfaces[0].points.length).toBeGreaterThan(0);
  });
});
