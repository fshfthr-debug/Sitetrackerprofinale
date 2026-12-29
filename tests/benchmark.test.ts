import { describe, expect, it } from 'vitest';
import fixture from './fixtures/benchmark.json';
import { createAlignment, tangentEntity, circularEntity, alignmentLength, pointAtAlignment } from '../src/engine/core/alignment';
import { createVerticalProfile, createGradeSegment, profileElevationAt, profileGradeAt, curveElevationAt, createVerticalCurve } from '../src/engine/core/vertical';
import { createSurfaceFromPoints } from '../src/engine/core/surfaces';
import { DrawingDocument } from '../src/engine/core/document';
import { generateBoq } from '../src/engine/core/boq';
import { computeEarthwork } from '../src/engine/core/earthwork';
import { createRoadAssembly } from '../src/engine/core/assembly';
import { createCorridor, generateCorridor } from '../src/engine/core/corridor';

describe('independent engineering benchmark', () => {
  it('horizontal alignment', () => {
    const a = createAlignment('a', 'A', [
      tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 }),
      circularEntity('c1', { x: 100, y: 50 }, 50, { x: 100, y: 0 }, { x: 150, y: 50 }),
    ]);
    const actual = alignmentLength(a);
    const p = pointAtAlignment(a, 50);
    expect(Math.abs(actual - fixture.horizontalAlignment.expectedLength)).toBeLessThanOrEqual(fixture.horizontalAlignment.tolerance);
    expect(Math.abs(p.x - fixture.horizontalAlignment.expectedPointAtStation50.x)).toBeLessThanOrEqual(fixture.horizontalAlignment.tolerance);
    expect(Math.abs(p.y - fixture.horizontalAlignment.expectedPointAtStation50.y)).toBeLessThanOrEqual(fixture.horizontalAlignment.tolerance);
    console.log('BENCHMARK horizontalAlignment actual=', actual, 'expected=', fixture.horizontalAlignment.expectedLength);
  });

  it('vertical profile', () => {
    const p = createVerticalProfile('p', 'P');
    p.points.push({ station: 0, elevation: 10 });
    p.points.push({ station: 100, elevation: 12 });
    p.grades.push(createGradeSegment('g', 0, 10, 100, 2));
    const elev = profileElevationAt(p, 50)!;
    const grade = profileGradeAt(p, 50)!;
    expect(Math.abs(elev - fixture.verticalProfile.expectedElevationAtStation50)).toBeLessThanOrEqual(fixture.verticalProfile.tolerance);
    expect(Math.abs(grade - fixture.verticalProfile.expectedGrade)).toBeLessThanOrEqual(fixture.verticalProfile.tolerance);
    console.log('BENCHMARK verticalProfile actual=', elev, grade, 'expected=', fixture.verticalProfile.expectedElevationAtStation50, fixture.verticalProfile.expectedGrade);
  });

  it('terrain area', () => {
    const s = createSurfaceFromPoints([
      { id: '1', x: 0, y: 0, z: 0 },
      { id: '2', x: 10, y: 0, z: 0 },
      { id: '3', x: 0, y: 10, z: 0 },
    ], { name: 'flat' });
    let area = 0;
    for (const t of s.triangles) {
      const A = s.points[t.a], B = s.points[t.b], C = s.points[t.c];
      area += 0.5 * Math.abs((B.x - A.x) * (C.y - A.y) - (C.x - A.x) * (B.y - A.y));
    }
    expect(Math.abs(area - fixture.terrain.expectedArea)).toBeLessThanOrEqual(fixture.terrain.tolerance);
    console.log('BENCHMARK terrain actual=', area, 'expected=', fixture.terrain.expectedArea);
  });

  it('earthwork', () => {
    const existing = createSurfaceFromPoints([
      { id: '1', x: 0, y: 0, z: 0 },
      { id: '2', x: 10, y: 0, z: 0 },
      { id: '3', x: 0, y: 10, z: 0 },
    ], { name: 'existing' });
    const proposed = createSurfaceFromPoints([
      { id: '1', x: 0, y: 0, z: 1 },
      { id: '2', x: 10, y: 0, z: 1 },
      { id: '3', x: 0, y: 10, z: 1 },
    ], { name: 'proposed' });
    const ew = computeEarthwork(existing, proposed, { gridSize: 1, method: 'both' });
    const tinFill = ew.tin!.fillVolume;
    const gridFill = ew.grid!.fillVolume;
    expect(Math.abs(tinFill - fixture.earthwork.expectedTinFillVolume)).toBeLessThanOrEqual(fixture.earthwork.tolerance);
    console.log('BENCHMARK earthwork tin actual=', tinFill, 'expected=', fixture.earthwork.expectedTinFillVolume);
    console.log('BENCHMARK earthwork grid actual=', gridFill, 'expected approx=', fixture.earthwork.expectedGridFillVolumeApprox);
  });

  it('corridor', () => {
    const a = createAlignment('a', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
    const p = createVerticalProfile('p', 'P');
    p.points.push({ station: 0, elevation: 10 });
    p.points.push({ station: 100, elevation: 12 });
    p.grades.push(createGradeSegment('g', 0, 10, 100, 2));
    const s = createSurfaceFromPoints([
      { id: '1', x: 0, y: 0, z: 0 },
      { id: '2', x: 10, y: 0, z: 0 },
      { id: '3', x: 0, y: 10, z: 0 },
    ], { name: 'flat' });
    const assembly = createRoadAssembly('asm', 'Asm', { lanes: [{ id: 'L1', side: 'right', width: 3.5, crossfall: null }, { id: 'L2', side: 'left', width: 3.5, crossfall: null }], crownCrossfall: 0.02 });
    const corridor = createCorridor('c', 'C', { alignmentId: 'a', profileId: 'p', existingSurfaceId: 'flat', assemblyId: 'asm', stationInterval: 20, startStation: 0, endStation: 40 });
    const gen = generateCorridor(corridor, a, p, s, assembly);
    expect(gen.sections.length).toBe(fixture.corridor.expectedSectionCount);
    expect(gen.sections.map((x) => x.station)).toEqual(fixture.corridor.expectedStations);
    console.log('BENCHMARK corridor sections=', gen.sections.map((x) => x.station), 'count=', gen.sections.length);
  });

  it('vertical curve', () => {
    const p = createVerticalProfile('p', 'P');
    p.curves.push(createVerticalCurve('c', fixture.verticalCurve.pviStation, fixture.verticalCurve.pviElevation, fixture.verticalCurve.incomingGradePercent, fixture.verticalCurve.outgoingGradePercent, fixture.verticalCurve.length));
    const c = p.curves[0];
    const elevPvc = curveElevationAt(c, c.pvcStation);
    const elevPviStation = profileElevationAt(p, fixture.verticalCurve.pviStation)!;
    const elevPvt = curveElevationAt(c, c.pvtStation);
    const gradeMid = profileGradeAt(p, fixture.verticalCurve.pviStation)!;
    expect(Math.abs(elevPvc - fixture.verticalCurve.expectedElevationAtPvc)).toBeLessThanOrEqual(fixture.verticalCurve.tolerance);
    expect(Math.abs(elevPviStation - fixture.verticalCurve.expectedElevationAtPviStation)).toBeLessThanOrEqual(fixture.verticalCurve.tolerance);
    expect(Math.abs(elevPvt - fixture.verticalCurve.expectedElevationAtPvt)).toBeLessThanOrEqual(fixture.verticalCurve.tolerance);
    expect(Math.abs(gradeMid - fixture.verticalCurve.expectedGradeAtMidpoint)).toBeLessThanOrEqual(fixture.verticalCurve.tolerance);
    console.log('BENCHMARK verticalCurve actual=', elevPvc, elevPviStation, elevPvt, gradeMid);
  });

  it('cross-section cut area', () => {
    const a = createAlignment('a', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
    const p = createVerticalProfile('p', 'P');
    p.grades.push(createGradeSegment('g', 0, fixture.crossSection.roadCenterElevation, 100, 0));
    const pts: { id: string; x: number; y: number; z: number }[] = [];
    let i = 0;
    for (let y = -10; y <= 10; y += 5) for (let x = 0; x <= 100; x += 5) pts.push({ id: `p${i++}`, x, y, z: fixture.crossSection.terrainElevation });
    const s = createSurfaceFromPoints(pts, { name: 'flat' });
    const assembly = createRoadAssembly('asm', 'Asm', { lanes: [{ id: 'L1', side: 'right', width: fixture.crossSection.rightWidth, crossfall: null }, { id: 'L2', side: 'left', width: fixture.crossSection.leftWidth, crossfall: null }], crownCrossfall: fixture.crossSection.crownCrossfall });
    const corridor = createCorridor('c', 'C', { alignmentId: 'a', profileId: 'p', existingSurfaceId: 'flat', assemblyId: 'asm', stationInterval: 100, startStation: 0, endStation: 0 });
    const gen = generateCorridor(corridor, a, p, s, assembly);
    const area = gen.sections[0].cutArea!;
    expect(Math.abs(area - fixture.crossSection.expectedCutArea)).toBeLessThanOrEqual(fixture.crossSection.tolerance);
    console.log('BENCHMARK crossSection actual=', area, 'expected=', fixture.crossSection.expectedCutArea);
  });

  it('corridor transition', () => {
    const a = createAlignment('a', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
    const p = createVerticalProfile('p', 'P');
    p.grades.push(createGradeSegment('g', 0, fixture.corridorTransition.roadCenterElevation, 100, 0));
    const pts: { id: string; x: number; y: number; z: number }[] = [];
    let i = 0;
    for (let y = -10; y <= 10; y += 5) for (let x = 0; x <= 100; x += 5) pts.push({ id: `p${i++}`, x, y, z: fixture.corridorTransition.terrainIntercept + fixture.corridorTransition.terrainSlope * x });
    const s = createSurfaceFromPoints(pts, { name: 'slope' });
    const assembly = createRoadAssembly('asm', 'Asm', { lanes: [{ id: 'L1', side: 'right', width: fixture.corridorTransition.width / 2, crossfall: null }, { id: 'L2', side: 'left', width: fixture.corridorTransition.width / 2, crossfall: null }], crownCrossfall: 0 });
    const corridor = createCorridor('c', 'C', { alignmentId: 'a', profileId: 'p', existingSurfaceId: 'slope', assemblyId: 'asm', stationInterval: 100, startStation: 0, endStation: 100 });
    const gen = generateCorridor(corridor, a, p, s, assembly);
    expect(Math.abs(gen.earthwork!.cutVolume! - fixture.corridorTransition.expectedCutVolume)).toBeLessThanOrEqual(fixture.corridorTransition.tolerance);
    expect(Math.abs(gen.earthwork!.fillVolume! - fixture.corridorTransition.expectedFillVolume)).toBeLessThanOrEqual(fixture.corridorTransition.tolerance);
    expect(Math.abs(gen.earthwork!.segments[0].transitionStation! - fixture.corridorTransition.expectedTransitionStation)).toBeLessThanOrEqual(fixture.corridorTransition.tolerance);
    console.log('BENCHMARK corridorTransition actual=', gen.earthwork!.cutVolume, gen.earthwork!.fillVolume, gen.earthwork!.segments[0].transitionStation);
  });

  it('pavement and boq totals', () => {
    const a = createAlignment('a', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
    const p = createVerticalProfile('p', 'P');
    p.grades.push(createGradeSegment('g', 0, 0, 100, 0));
    const pts: { id: string; x: number; y: number; z: number }[] = [];
    let i = 0;
    for (let y = -10; y <= 10; y += 5) for (let x = 0; x <= 100; x += 5) pts.push({ id: `p${i++}`, x, y, z: 1 });
    const s = createSurfaceFromPoints(pts, { name: 'flat' });
    const assembly = createRoadAssembly('asm', 'Asm', { lanes: [{ id: 'L1', side: 'right', width: 3.5, crossfall: null }, { id: 'L2', side: 'left', width: 3.5, crossfall: null }], pavementLayers: [{ id: 'base', name: 'Base', thickness: 0.15 }] });
    const corridor = createCorridor('c', 'C', { alignmentId: 'a', profileId: 'p', existingSurfaceId: s.id, assemblyId: 'asm', stationInterval: 25 });
    const generated = generateCorridor(corridor, a, p, s, assembly);
    const doc = new DrawingDocument({ name: 't', units: 'm' });
    doc.addAlignment(a);
    doc.addProfile(p);
    doc.addSurface(s);
    doc.addAssembly(assembly);
    doc.addCorridor(generated);
    doc.addEntity({ kind: 'point', x: 1, y: 2 } as any);
    doc.addEntity({ kind: 'point', x: 3, y: 4 } as any);
    const items = generateBoq(doc);
    const cut = items.find((x) => x.code === 'EW-CUT')!.quantity;
    const fill = items.find((x) => x.code === 'EW-FILL')!.quantity;
    const net = items.find((x) => x.code === 'EW-NET')!.quantity;
    const pv = items.find((x) => x.code === 'PV-BASE')!.quantity;
    const cl = items.find((x) => x.code === 'CL-LENGTH')!.quantity;
    const sv = items.find((x) => x.code === 'SV-POINTS')!.quantity;
    expect(Math.abs(cut - fixture.boq.expectedCutVolume)).toBeLessThanOrEqual(fixture.boq.tolerance);
    expect(Math.abs(fill - fixture.boq.expectedFillVolume)).toBeLessThanOrEqual(fixture.boq.tolerance);
    expect(Math.abs(net - fixture.boq.expectedNetVolume)).toBeLessThanOrEqual(fixture.boq.tolerance);
    expect(Math.abs(pv - fixture.boq.expectedPavementVolume)).toBeLessThanOrEqual(fixture.boq.tolerance);
    expect(Math.abs(cl - fixture.boq.expectedCenterlineLength)).toBeLessThanOrEqual(fixture.boq.tolerance);
    expect(sv).toBe(fixture.boq.expectedSurveyPointCount);
    // Independent pavement plan area check.
    expect(Math.abs(pv / 0.15 - fixture.pavement.expectedPlanArea)).toBeLessThanOrEqual(fixture.pavement.tolerance);
    console.log('BENCHMARK boq actual=', cut, fill, net, pv, cl, sv);
  });
});