import { describe, expect, it } from 'vitest';
import type { LengthUnit } from '../src/engine/core/units';
import { DrawingDocument } from '../src/engine/core/document';
import {
  createAlignment,
  tangentEntity,
  circularEntity,
  spiralEntity,
  alignmentLength,
  pointAtAlignment,
  curvatureAtAlignmentDistance,
  type Alignment,
} from '../src/engine/core/alignment';
import { createVerticalProfile, createGradeSegment, type VerticalProfile } from '../src/engine/core/vertical';
import { createSurfaceFromPoints } from '../src/engine/core/surfaces';
import { createSurface, type TerrainSurface } from '../src/engine/core/terrain';
import { createRoadAssembly, type AssemblyWidthTaper, type RoadAssembly } from '../src/engine/core/assembly';
import { CORRIDOR_CALCULATION_VERSION, createCorridor, generateCorridor, isCorridorStale } from '../src/engine/core/corridor';
import { generateBoq, generateBoqWithReport, reconcileBoq } from '../src/engine/core/boq';
import { serializeBoqCsv, serializeBoqJson, buildBoqPrintHtml } from '../src/engine/core/boqExport';
import { serializeDocument, parseNativeJson } from '../src/engine/core/native';
import {
  transformPoint,
  geographicToUtm,
  utmToGeographic,
  describeCrs,
  engineeringCrsErrors,
  coordinateWarnings,
  areaOfUseWarnings,
} from '../src/engine/core/crs';
import { createCivilDesignCriteria } from '../src/engine/core/criteria';

// ---- Independent reference helpers (no production geometry or quantity helpers) ----

function simpson(f: (x: number) => number, a: number, b: number, n: number): number {
  if (n % 2 !== 0) throw new Error('Simpson integration needs an even number of intervals.');
  const h = (b - a) / n;
  let sum = f(a) + f(b);
  for (let i = 1; i < n; i++) sum += (i % 2 === 0 ? 2 : 4) * f(a + i * h);
  return (h / 3) * sum;
}

function logCheck(label: string, actual: number, expected: number, tolerance: number, unit = ''): void {
  const deviation = actual - expected;
  const relative = expected !== 0 ? Math.abs(deviation / expected) : Math.abs(deviation);
  console.log(
    `PHASE-E ${label}: actual=${actual}${unit} expected=${expected}${unit} deviation=${deviation} relative=${relative} tolerance=${tolerance}${unit}`,
  );
}

/** Independent Snyder (USGS PP 1395) Transverse Mercator on WGS 84. */
function utmSnyderForward(latDeg: number, lonDeg: number, zone: number, hemisphere: 'N' | 'S'): { easting: number; northing: number } {
  const a = 6378137;
  const f = 1 / 298.257223563;
  const e2 = f * (2 - f);
  const ep2 = e2 / (1 - e2);
  const k0 = 0.9996;
  const phi = (latDeg * Math.PI) / 180;
  const lon0 = 6 * zone - 183;
  const lam = ((lonDeg - lon0) * Math.PI) / 180;
  const sinp = Math.sin(phi);
  const cosp = Math.cos(phi);
  const N = a / Math.sqrt(1 - e2 * sinp * sinp);
  const T = Math.tan(phi) ** 2;
  const C = ep2 * cosp * cosp;
  const A = cosp * lam;
  const M =
    a *
    ((1 - e2 / 4 - (3 * e2 * e2) / 64 - (5 * e2 ** 3) / 256) * phi -
      ((3 * e2) / 8 + (3 * e2 * e2) / 32 + (45 * e2 ** 3) / 1024) * Math.sin(2 * phi) +
      ((15 * e2 * e2) / 256 + (45 * e2 ** 3) / 1024) * Math.sin(4 * phi) -
      ((35 * e2 ** 3) / 3072) * Math.sin(6 * phi));
  const x = k0 * N * (A + ((1 - T + C) * A ** 3) / 6 + ((5 - 18 * T + T * T + 72 * C - 58 * ep2) * A ** 5) / 120);
  const y =
    k0 *
    (M +
      N *
        Math.tan(phi) *
        ((A * A) / 2 + ((5 - T + 9 * C + 4 * C * C) * A ** 4) / 24 + ((61 - 58 * T + T * T + 600 * C - 330 * ep2) * A ** 6) / 720));
  return { easting: 500000 + x, northing: (hemisphere === 'S' ? 10000000 : 0) + y };
}

/** Independent clothoid position at arc length s, starting at origin with heading 0. */
function clothoidPointRef(s: number, L: number, k0: number, k1: number): { x: number; y: number } {
  const theta = (u: number): number => k0 * u + ((k1 - k0) * u * u) / (2 * L);
  const x = simpson((u) => Math.cos(theta(u)), 0, s, 20000);
  const y = simpson((u) => Math.sin(theta(u)), 0, s, 20000);
  return { x, y };
}

// ---- Test input builders (constructors build inputs; expected values are independent) ----

function gridSurface(
  zFn: (x: number, y: number) => number,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  xStep: number,
  yStep: number = xStep,
  opts: { name?: string; units?: 'm' | 'ft'; crs?: string | null; autoBoundary?: boolean; holes?: TerrainSurface['holes'] } = {},
): TerrainSurface {
  const pts: { id: string; x: number; y: number; z: number }[] = [];
  let i = 0;
  for (let y = y0; y <= y1 + 1e-9; y += yStep) {
    for (let x = x0; x <= x1 + 1e-9; x += xStep) {
      pts.push({ id: `p${i++}`, x, y, z: zFn(x, y) });
    }
  }
  return createSurfaceFromPoints(pts, {
    name: opts.name ?? 'Terrain',
    units: opts.units ?? 'm',
    crs: opts.crs ?? null,
    ...(opts.autoBoundary ? { autoBoundary: true } : {}),
    ...(opts.holes ? { holes: opts.holes } : {}),
  });
}

function straight(length = 100, opts: { units?: LengthUnit; crs?: string | null; start?: { x: number; y: number } } = {}): Alignment {
  const s = opts.start ?? { x: 0, y: 0 };
  return createAlignment('s', 'Straight', [tangentEntity('t1', s, { x: s.x + length, y: s.y })], {
    units: opts.units ?? 'm',
    crs: opts.crs ?? null,
  });
}

function flatProfile(alignment: Alignment, elevation = 0, endStation?: number): VerticalProfile {
  const p = createVerticalProfile('p', 'Profile', alignment.id, alignment.units);
  const end = endStation ?? alignmentLength(alignment);
  p.grades.push(createGradeSegment('g1', 0, elevation, end, 0));
  p.validation = { ok: true, errors: [], warnings: [] };
  return p;
}

function symmetricAssembly(width = 7, layers = [{ id: 'base', name: 'Base', thickness: 0.15 }], extra: Partial<RoadAssembly> = {}): RoadAssembly {
  return createRoadAssembly('asm', 'Standard', {
    lanes: [
      { id: 'L', side: 'left', width: width / 2, crossfall: null },
      { id: 'R', side: 'right', width: width / 2, crossfall: null },
    ],
    pavementLayers: layers,
    crownCrossfall: 0,
    ...extra,
  });
}

function asymmetricAssembly(left: number, right: number, layers = [{ id: 'base', name: 'Base', thickness: 0.15 }], extra: Partial<RoadAssembly> = {}): RoadAssembly {
  return createRoadAssembly('asm', 'Asymmetric', {
    lanes: [
      { id: 'L', side: 'left', width: left, crossfall: null },
      { id: 'R', side: 'right', width: right, crossfall: null },
    ],
    pavementLayers: layers,
    crownCrossfall: 0,
    ...extra,
  });
}

function quarterAlignment(crs: string | null = null, start = { x: 0, y: 0 }): Alignment {
  const dx = start.x;
  const dy = start.y;
  return createAlignment(
    'q',
    'Quarter curve',
    [
      tangentEntity('t1', { x: dx, y: dy }, { x: dx + 100, y: dy }),
      circularEntity('c1', { x: dx + 100, y: dy + 50 }, 50, { x: dx + 100, y: dy }, { x: dx + 150, y: dy + 50 }),
    ],
    { crs },
  );
}

function makeCorridor(
  alignment: Alignment,
  profile: VerticalProfile,
  surface: TerrainSurface | null,
  assembly: RoadAssembly | null,
  interval: number,
  extra: Partial<Parameters<typeof createCorridor>[2]> = {},
) {
  const corridor = createCorridor('cor1', 'Main corridor', {
    alignmentId: alignment.id,
    profileId: profile.id,
    existingSurfaceId: surface?.id ?? null,
    assemblyId: assembly?.id ?? null,
    stationInterval: interval,
    ...extra,
  });
  return generateCorridor(corridor, alignment, profile, surface, assembly);
}

function makeLifecycleDoc(crs: string | null = null) {
  const alignment = straight(100, { crs });
  const profile = flatProfile(alignment, 0, 100);
  const surface = gridSurface(() => 2, -20, 160, -10, 10, 10, 10, { crs });
  const assembly = symmetricAssembly();
  const doc = new DrawingDocument({ name: 'Phase E road', units: 'm', crs });
  doc.addAlignment(alignment);
  doc.addProfile(profile);
  doc.addSurface(surface);
  doc.addAssembly(assembly);
  const corridor = createCorridor('cor1', 'Main corridor', {
    alignmentId: alignment.id,
    profileId: profile.id,
    existingSurfaceId: surface.id,
    assemblyId: assembly.id,
    stationInterval: 25,
  });
  doc.addCorridor(corridor);
  const generated = generateCorridor(corridor, doc.getAlignment('a') ?? doc.getAlignment(alignment.id)!, profile, surface, assembly);
  doc.updateCorridor('cor1', () => generated);
  doc.setBoq(generateBoq(doc));
  return { doc };
}

function regenerateFromDoc(doc: DrawingDocument, corridorId = 'cor1') {
  const c = doc.getCorridor(corridorId)!;
  const a = c.alignmentId ? doc.getAlignment(c.alignmentId) ?? null : null;
  const p = c.profileId ? doc.getProfile(c.profileId) ?? null : null;
  const s = c.existingSurfaceId ? doc.getSurface(c.existingSurfaceId) ?? null : null;
  const asm = c.assemblyId ? doc.getAssembly(c.assemblyId) ?? null : null;
  return doc.updateCorridor(corridorId, () => generateCorridor(c, a, p, s, asm));
}

function stateSnapshot(doc: DrawingDocument): string {
  return JSON.stringify({
    crs: doc.state.crs,
    units: doc.state.units,
    dirty: doc.state.dirty,
    entities: doc.entityList(),
    alignments: doc.orderedAlignments(),
    profiles: doc.orderedProfiles(),
    surfaces: doc.orderedSurfaces(),
    assemblies: doc.orderedAssemblies(),
    criteria: doc.orderedCriteria(),
    corridors: doc.orderedCorridors(),
    boq: doc.state.boq,
    audit: doc.state.audit,
  });
}

// ---------------------------------------------------------------------------
describe('Phase E independent geometry and curvature verification', () => {
  it('uses positive-left offsets for edges, crossfall and asymmetric cut area', () => {
    // Tangent heading +x; positive offset is +y (left). Left 4 m, right 2 m.
    // Terrain z = 1 m, road centre z = 0 m, crossfall = 0.25 (left side rises).
    const a = straight(100);
    const p = flatProfile(a, 0);
    const surface = gridSurface(() => 1, -20, 120, -20, 20, 10);
    const assembly = asymmetricAssembly(4, 2, [{ id: 'base', name: 'Base', thickness: 0.15 }], { crownCrossfall: 0.25 });
    const out = makeCorridor(a, p, surface, assembly, 50);

    // Independent cut area: integral over offsets [-2, +4] of (1 - 0.25 u) du = 4.5 m2.
    const expectedArea = 6 - (0.25 * (4 * 4 - 2 * 2)) / 2;
    const expectedVolume = expectedArea * 100;
    logCheck('asymmetric crossfall cut area', out.sections[0].cutArea!, expectedArea, 1e-9, ' m2');
    logCheck('asymmetric crossfall cut volume', out.earthwork!.cutVolume!, expectedVolume, 1e-9, ' m3');
    logCheck('asymmetric crossfall plan area', out.quantities!.pavementPlanArea!, 600, 1e-9, ' m2');
    expect(out.sections[0].cutArea).toBeCloseTo(expectedArea, 9);
    expect(out.earthwork!.cutVolume).toBeCloseTo(expectedVolume, 9);
    expect(out.quantities!.pavementPlanArea).toBeCloseTo(600, 9);

    expect(out.geometry!.leftEdge[0].y).toBeCloseTo(4, 9);
    expect(out.geometry!.leftEdge[0].z).toBeCloseTo(1, 9);
    expect(out.geometry!.rightEdge[0].y).toBeCloseTo(-2, 9);
    expect(out.geometry!.rightEdge[0].z).toBeCloseTo(-0.5, 9);
  });

  it('matches independent annular-sector areas for left and right curves with asymmetric widths', () => {
    const left = 4;
    const right = 2;
    const tangentArea = (left + right) * 100;

    const leftCurve = quarterAlignment();
    const leftProfile = flatProfile(leftCurve, 0);
    const leftSurface = gridSurface(() => 1, -20, 180, -20, 80, 10);
    const leftAssembly = asymmetricAssembly(left, right);
    const leftOut = makeCorridor(leftCurve, leftProfile, leftSurface, leftAssembly, 50);
    // Left curve: left is inside (R - left), right is outside (R + right).
    const leftCurveArea = (Math.PI / 4) * ((50 + right) ** 2 - (50 - left) ** 2);
    const leftExpected = tangentArea + leftCurveArea;
    logCheck('left curve asymmetric plan area', leftOut.quantities!.pavementPlanArea!, leftExpected, 1e-9, ' m2');
    expect(leftOut.quantities!.pavementPlanArea).toBeCloseTo(leftExpected, 9);

    const rightCurve = createAlignment('r', 'Right curve', [
      tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 }),
      circularEntity('c1', { x: 100, y: -50 }, 50, { x: 100, y: 0 }, { x: 150, y: -50 }),
    ]);
    const rightProfile = flatProfile(rightCurve, 0);
    const rightSurface = gridSurface(() => 1, -20, 180, -80, 20, 10);
    const rightOut = makeCorridor(rightCurve, rightProfile, rightSurface, leftAssembly, 50);
    // Right curve: left is outside (R + left), right is inside (R - right).
    const rightCurveArea = (Math.PI / 4) * ((50 + left) ** 2 - (50 - right) ** 2);
    const rightExpected = tangentArea + rightCurveArea;
    logCheck('right curve asymmetric plan area', rightOut.quantities!.pavementPlanArea!, rightExpected, 1e-9, ' m2');
    expect(rightOut.quantities!.pavementPlanArea).toBeCloseTo(rightExpected, 9);
  });

  it('handles compound and reverse curves without gaps or double counting', () => {
    const left = 4;
    const right = 2;
    const a = createAlignment('rev', 'Reverse curves', [
      tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 }),
      circularEntity('c1', { x: 100, y: 50 }, 50, { x: 100, y: 0 }, { x: 150, y: 50 }),
      circularEntity('c2', { x: 200, y: 50 }, 50, { x: 150, y: 50 }, { x: 200, y: 100 }),
      tangentEntity('t3', { x: 200, y: 100 }, { x: 260, y: 100 }),
    ]);
    expect(a.validation.ok, a.validation.errors.join(' ')).toBe(true);
    const curveLength = (Math.PI / 2) * 50;
    const boundaryDistances = [0, 100, 100 + curveLength, 100 + 2 * curveLength, 100 + 2 * curveLength + 60];

    // Independent continuity checks at entity boundaries.
    const pLeftEnd = pointAtAlignment(a, 100 + curveLength);
    expect(pLeftEnd.x).toBeCloseTo(150, 9);
    expect(pLeftEnd.y).toBeCloseTo(50, 9);
    const pRightEnd = pointAtAlignment(a, 100 + 2 * curveLength);
    expect(pRightEnd.x).toBeCloseTo(200, 9);
    expect(pRightEnd.y).toBeCloseTo(100, 9);
    const tBefore = pointAtAlignment(a, 100 - 1e-6);
    const tAfter = pointAtAlignment(a, 100 + 1e-6);
    expect(Math.hypot(tAfter.x - tBefore.x, tAfter.y - tBefore.y)).toBeLessThan(1e-5);
    expect(curvatureAtAlignmentDistance(a, 120)).toBeCloseTo(1 / 50, 12);
    expect(curvatureAtAlignmentDistance(a, 220)).toBeCloseTo(-1 / 50, 12);

    const leftCurveArea = (Math.PI / 4) * ((50 + right) ** 2 - (50 - left) ** 2);
    const rightCurveArea = (Math.PI / 4) * ((50 + left) ** 2 - (50 - right) ** 2);
    const expectedArea = (100 + 60) * (left + right) + leftCurveArea + rightCurveArea;

    const p = flatProfile(a, 0);
    const surface = gridSurface(() => 1, -20, 280, -20, 120, 10);
    const assembly = asymmetricAssembly(left, right);
    const out = makeCorridor(a, p, surface, assembly, 500);
    logCheck('reverse curves plan area', out.quantities!.pavementPlanArea!, expectedArea, 1e-9, ' m2');
    expect(out.quantities!.pavementPlanArea).toBeCloseTo(expectedArea, 9);
    expect(out.quantities!.centerlineLength).toBeCloseTo(100 + 2 * curveLength + 60, 9);
    // Critical stations include every entity boundary and both alignment endpoints.
    const stations = out.sections.map((s) => s.station);
    for (const b of boundaryDistances) {
      expect(stations.some((s) => Math.abs(s - b) < 1e-6)).toBe(true);
    }
  });

  it('rejects zero-length invalid entities and does not double count very short entities', () => {
    const bad = createAlignment('bad', 'Zero length', [tangentEntity('t1', { x: 0, y: 0 }, { x: 0, y: 0 })]);
    expect(bad.validation.ok).toBe(false);
    const badProfile = createVerticalProfile('p', 'P', bad.id, 'm');
    badProfile.grades.push(createGradeSegment('g1', 0, 0, 100, 0));
    const surface = gridSurface(() => 1, -20, 120, -20, 20, 10);
    const assembly = symmetricAssembly();
    const badOut = makeCorridor(bad, badProfile, surface, assembly, 50);
    expect(badOut.status).toBe('error');
    expect(badOut.quantities).toBeNull();
    expect(badOut.earthwork).toBeNull();
    expect(badOut.validation.errors.some((e) => /validation errors/i.test(e))).toBe(true);

    // Two 50 m tangents with a 1e-5 m tangent between them: no gap, no double count.
    const tiny = createAlignment('tiny', 'Tiny entity', [
      tangentEntity('t1', { x: 0, y: 0 }, { x: 50, y: 0 }),
      tangentEntity('t2', { x: 50, y: 0 }, { x: 50.00001, y: 0 }),
      tangentEntity('t3', { x: 50.00001, y: 0 }, { x: 100.00001, y: 0 }),
    ]);
    expect(tiny.validation.ok).toBe(true);
    const tinyProfile = flatProfile(tiny, 0);
    const tinyOut = makeCorridor(tiny, tinyProfile, surface, assembly, 1000);
    const expectedLength = 100.00001;
    logCheck('very short entity centerline length', tinyOut.quantities!.centerlineLength!, expectedLength, 1e-9, ' m');
    logCheck('very short entity plan area', tinyOut.quantities!.pavementPlanArea!, 7 * expectedLength, 1e-9, ' m2');
    logCheck('very short entity cut volume', tinyOut.earthwork!.cutVolume!, 7 * expectedLength, 1e-9, ' m3');
    expect(tinyOut.quantities!.centerlineLength).toBeCloseTo(expectedLength, 9);
    expect(tinyOut.quantities!.pavementPlanArea).toBeCloseTo(7 * expectedLength, 9);
    expect(tinyOut.earthwork!.cutVolume).toBeCloseTo(7 * expectedLength, 9);
  });

  it('clamps width tapers outside their end stations and changes width at taper stations', () => {
    const a = straight(100);
    const p = flatProfile(a, 0);
    const surface = gridSurface(() => 1, -20, 120, -20, 20, 10);
    const tapers: AssemblyWidthTaper[] = [
      { station: 20, leftHalfWidth: 3, rightHalfWidth: 4 },
      { station: 80, leftHalfWidth: 5, rightHalfWidth: 6 },
    ];
    const assembly = asymmetricAssembly(3, 4, [{ id: 'base', name: 'Base', thickness: 0.15 }], { widthTapers: tapers });
    const out = makeCorridor(a, p, surface, assembly, 50);
    // Clamped 0-20 (width 7), linear 20-80 (average width 9), clamped 80-100 (width 11).
    const expectedArea = 20 * 7 + 60 * 9 + 20 * 11;
    logCheck('clamped width taper plan area', out.quantities!.pavementPlanArea!, expectedArea, 1e-9, ' m2');
    expect(out.quantities!.pavementPlanArea).toBeCloseTo(expectedArea, 9);
    const at = (station: number) => out.sections.find((s) => Math.abs(s.station - station) < 1e-9)!;
    expect(at(0).leftHalfWidth).toBeCloseTo(3, 9);
    expect(at(0).rightHalfWidth).toBeCloseTo(4, 9);
    expect(at(20).leftHalfWidth).toBeCloseTo(3, 9);
    expect(at(50).leftHalfWidth).toBeCloseTo(4, 9);
    expect(at(50).rightHalfWidth).toBeCloseTo(5, 9);
    expect(at(80).leftHalfWidth).toBeCloseTo(5, 9);
    expect(at(80).rightHalfWidth).toBeCloseTo(6, 9);
    expect(at(100).leftHalfWidth).toBeCloseTo(5, 9);
    expect(at(100).rightHalfWidth).toBeCloseTo(6, 9);
  });

  it('uses vertical thickness (not normal thickness) for pavement layers on sloped crossfall', () => {
    const a = straight(100);
    const p = flatProfile(a, 0);
    const surface = gridSurface(() => 10, -20, 120, -20, 20, 10);
    const assembly = symmetricAssembly(7, [
      { id: 'base', name: 'Base', thickness: 0.15 },
      { id: 'wearing', name: 'Wearing', thickness: 0.05 },
    ], { crownCrossfall: 0.25 });
    const out = makeCorridor(a, p, surface, assembly, 50);
    const planArea = 700;
    const surfaceArea = planArea * Math.sqrt(1 + 0.25 * 0.25);
    const verticalBase = planArea * 0.15;
    const normalBase = surfaceArea * 0.15;
    const base = out.quantities!.layers.find((l) => l.layerId === 'base')!;
    const wearing = out.quantities!.layers.find((l) => l.layerId === 'wearing')!;
    logCheck('vertical thickness base volume (slope 0.25)', base.volume, verticalBase, 1e-9, ' m3');
    logCheck('normal thickness alternative base volume', normalBase, normalBase * (1 + 1e-12), 1e-9, ' m3');
    expect(out.quantities!.pavementPlanArea).toBeCloseTo(planArea, 9);
    expect(base.volume).toBeCloseTo(verticalBase, 9);
    expect(wearing.volume).toBeCloseTo(planArea * 0.05, 9);
    // The two conventions are not interchangeable: normal thickness would differ by sqrt(1 + crossfall^2).
    expect(Math.abs(base.volume - normalBase)).toBeGreaterThan(3);
  });

  it('matches independent clothoid geometry, linear curvature and asymmetric spiral plan area', () => {
    const L = 120;
    const spiral = spiralEntity('sp', { x: 0, y: 0 }, 0, L, 0, 0.01);
    const a = createAlignment('spiral', 'Spiral', [spiral]);
    expect(a.validation.ok, a.validation.errors.join(' ')).toBe(true);
    const end = pointAtAlignment(a, L);
    const refEnd = clothoidPointRef(L, L, 0, 0.01);
    const dev = Math.hypot(end.x - refEnd.x, end.y - refEnd.y);
    console.log(`PHASE-E spiral end point: actual=(${end.x},${end.y}) expected=(${refEnd.x},${refEnd.y}) deviation=${dev} tolerance=0.0001`);
    expect(dev).toBeLessThanOrEqual(1e-4);

    expect(curvatureAtAlignmentDistance(a, 30)).toBeCloseTo(0.0025, 12);
    expect(curvatureAtAlignmentDistance(a, 60)).toBeCloseTo(0.005, 12);
    expect(curvatureAtAlignmentDistance(a, 90)).toBeCloseTo(0.0075, 12);

    const p = flatProfile(a, 0);
    const surface = gridSurface(() => 1, -20, 160, -50, 100, 10);
    const assembly = asymmetricAssembly(3.5, 5.25);
    const out = makeCorridor(a, p, surface, assembly, 30);
    const integralKappa = ((0 + 0.01) / 2) * L; // 0.6
    const expectedArea = (3.5 + 5.25) * L - (integralKappa * (3.5 * 3.5 - 5.25 * 5.25)) / 2;
    logCheck('spiral asymmetric plan area', out.quantities!.pavementPlanArea!, expectedArea, 1e-9, ' m2');
    expect(out.quantities!.pavementPlanArea).toBeCloseTo(expectedArea, 9);
  });

  it('flags folded inside pavement widths and accepts large outside widths', () => {
    const curve = quarterAlignment();
    const p = flatProfile(curve, 0);
    const surface = gridSurface(() => 1, -20, 180, -20, 80, 10);
    const foldedAssembly = asymmetricAssembly(60, 2);
    const folded = makeCorridor(curve, p, surface, foldedAssembly, 50);
    expect(folded.quantities!.pavementPlanArea).toBeNull();
    expect(folded.quantities!.warnings.some((w) => /self-intersects/i.test(w))).toBe(true);

    const wideOutside = asymmetricAssembly(3.5, 60);
    const valid = makeCorridor(curve, p, surface, wideOutside, 50);
    const expected = (3.5 + 60) * 100 + (Math.PI / 4) * ((50 + 60) ** 2 - (50 - 3.5) ** 2);
    logCheck('outside width 60 on R50 plan area', valid.quantities!.pavementPlanArea!, expected, 1e-9, ' m2');
    expect(valid.quantities!.pavementPlanArea).toBeCloseTo(expected, 9);
  });
});

// ---------------------------------------------------------------------------
describe('Phase E independent earthwork verification', () => {
  it('splits a cut-to-fill transition between calculated stations exactly', () => {
    const a = straight(100);
    const p = flatProfile(a, 0);
    const surface = gridSurface((x) => 2 - 0.05 * x, 0, 100, -10, 10, 5);
    const assembly = symmetricAssembly();
    const out = makeCorridor(a, p, surface, assembly, 30);
    // Terrain crosses road elevation at x = 40 between stations 30 and 60.
    const expectedCut = 7 * (2 * 40) / 2;
    const expectedFill = 7 * (3 * 60) / 2;
    logCheck('cut-fill transition cut volume (interval 30)', out.earthwork!.cutVolume!, expectedCut, 1e-6, ' m3');
    logCheck('cut-fill transition fill volume (interval 30)', out.earthwork!.fillVolume!, expectedFill, 1e-6, ' m3');
    expect(out.earthwork!.cutVolume).toBeCloseTo(expectedCut, 6);
    expect(out.earthwork!.fillVolume).toBeCloseTo(expectedFill, 6);
    expect(out.earthwork!.segments.some((s) => s.method === 'transition-split' && Math.abs((s.transitionStation ?? -1) - 40) < 1e-6)).toBe(true);
  });

  it('is exact for linear section area with unequal station intervals', () => {
    const a = straight(100);
    const p = flatProfile(a, 0);
    const surface = gridSurface((x) => 2 - 0.04 * x, 0, 100, -10, 10, 5);
    const assembly = symmetricAssembly();
    const out = makeCorridor(a, p, surface, assembly, 30, { criticalStations: [7, 13, 61.5] });
    const diffs: number[] = [];
    for (let i = 1; i < out.sections.length; i++) diffs.push(out.sections[i].station - out.sections[i - 1].station);
    expect(new Set(diffs.map((d) => d.toFixed(6))).size).toBeGreaterThan(3);
    logCheck('unequal intervals cut volume', out.earthwork!.cutVolume!, 350, 1e-6, ' m3');
    logCheck('unequal intervals fill volume', out.earthwork!.fillVolume!, 350, 1e-6, ' m3');
    expect(out.earthwork!.cutVolume).toBeCloseTo(350, 6);
    expect(out.earthwork!.fillVolume).toBeCloseTo(350, 6);
  });

  it('records measured average-end-area residual for nonlinear terrain along the alignment', () => {
    const a = straight(100);
    const p = flatProfile(a, 0);
    // TIN grid step 5 m; z(x) is piecewise linear in the TIN, area A(x) = 7*z(x).
    const surface = gridSurface((x) => 2 + 0.0004 * x * x, 0, 100, -10, 10, 5);
    const assembly = symmetricAssembly();
    // Exact integral of the piecewise-linear TIN (nodes every 5 m), not of the smooth parabola.
    let tinExact = 0;
    for (let x = 0; x < 100; x += 5) {
      const A0 = 7 * (2 + 0.0004 * x * x);
      const A1 = 7 * (2 + 0.0004 * (x + 5) * (x + 5));
      tinExact += (5 / 2) * (A0 + A1);
    }
    expect(tinExact).toBeCloseTo(2334.5, 9);
    for (const interval of [5, 25, 50]) {
      const out = makeCorridor(a, p, surface, assembly, interval);
      // Independent average-end-area applied to the analytic station areas.
      let aea = 0;
      for (let x = 0; x < 100; x += interval) {
        const A0 = 7 * (2 + 0.0004 * x * x);
        const A1 = 7 * (2 + 0.0004 * (x + interval) * (x + interval));
        aea += (interval / 2) * (A0 + A1);
      }
      const actual = out.earthwork!.cutVolume!;
      expect(Math.abs(actual - aea)).toBeLessThanOrEqual(1e-6);
      // Method residual of average-end-area against the TIN integral; tolerance is residual + 0.1 m3.
      const tolerance = interval === 5 ? 1e-6 : interval === 25 ? 28.1 : 115.6;
      logCheck(`nonlinear along-x terrain cut (interval ${interval})`, actual, tinExact, tolerance, ' m3');
      expect(Math.abs(actual - tinExact)).toBeLessThanOrEqual(tolerance);
      if (interval === 5) expect(actual).toBeCloseTo(tinExact, 6);
    }
  });

  it('integrates a nonlinear ridge cross-section (piecewise linear in y) accurately', () => {
    const a = straight(100);
    const p = flatProfile(a, 0);
    // Grid y = -10,-5,0,5,10; z = 2 - 0.04 y^2; within |y|<=3.5 the TIN is z = 2 - 0.2|y|.
    const surface = gridSurface((_x, y) => 2 - 0.04 * y * y, 0, 100, -10, 10, 10, 5);
    const assembly = symmetricAssembly();
    const out = makeCorridor(a, p, surface, assembly, 20);
    const cutArea = 2 * (2 * 3.5 - (0.2 * 3.5 * 3.5) / 2);
    const expected = cutArea * 100;
    logCheck('nonlinear ridge cross-section cut area', out.sections[0].cutArea!, cutArea, 1e-6, ' m2');
    logCheck('nonlinear ridge cross-section cut volume', out.earthwork!.cutVolume!, expected, 1e-5, ' m3');
    expect(out.sections[0].cutArea).toBeCloseTo(cutArea, 6);
    expect(out.earthwork!.cutVolume).toBeCloseTo(expected, 5);
  });

  it('handles large elevation differences, very short sections and zero-area sections', () => {
    const a = straight(100);
    const p = flatProfile(a, 0);
    const assembly = symmetricAssembly();
    const high = makeCorridor(a, p, gridSurface(() => 1000, 0, 100, -10, 10, 5), assembly, 50);
    const low = makeCorridor(a, p, gridSurface(() => -1000, 0, 100, -10, 10, 5), assembly, 50);
    logCheck('large elevation cut volume', high.earthwork!.cutVolume!, 700000, 1e-6, ' m3');
    logCheck('large elevation fill volume', low.earthwork!.fillVolume!, 700000, 1e-6, ' m3');
    expect(high.earthwork!.cutVolume).toBeCloseTo(700000, 6);
    expect(low.earthwork!.fillVolume).toBeCloseTo(700000, 6);

    const shortA = straight(0.001);
    const shortP = flatProfile(shortA, 0, 0.001);
    const shortOut = makeCorridor(shortA, shortP, gridSurface(() => 2, 0, 100, -10, 10, 5), assembly, 20);
    logCheck('very short corridor cut volume', shortOut.earthwork!.cutVolume!, 0.014, 1e-9, ' m3');
    expect(shortOut.earthwork!.cutVolume).toBeCloseTo(0.014, 9);
    expect(shortOut.quantities!.centerlineLength).toBeCloseTo(0.001, 12);

    const zero = makeCorridor(a, p, gridSurface(() => 0, 0, 100, -10, 10, 5), assembly, 50);
    expect(zero.earthwork!.cutVolume).toBe(0);
    expect(zero.earthwork!.fillVolume).toBe(0);
  });

  it('withholds totals and BOQ earthwork when terrain coverage is incomplete or a hole lies between stations', () => {
    const a = straight(100);
    const p = flatProfile(a, 0);
    const assembly = symmetricAssembly();

    // Boundary coverage: surface exists only for x in [0, 50].
    const partialSurface = gridSurface(() => 2, 0, 50, -10, 10, 5);
    const partial = makeCorridor(a, p, partialSurface, assembly, 50);
    expect(partial.earthwork!.cutVolume).toBeNull();
    expect(partial.earthwork!.fillVolume).toBeNull();
    expect(partial.status).toBe('warning');
    expect(partial.validation.warnings.some((w) => /insufficient terrain coverage/i.test(w))).toBe(true);
    expect(partial.earthwork!.segments.some((s) => s.cutVolume === null)).toBe(true);

    // Full-width hole x in [20, 30] between stations 0, 50 and 100.
    const noHolePoints: { id: string; x: number; y: number; z: number }[] = [];
    let i = 0;
    for (let y = -10; y <= 10; y += 5) for (let x = 0; x <= 100; x += 5) noHolePoints.push({ id: `p${i++}`, x, y, z: 2 });
    const holePts = noHolePoints.filter((pt) => pt.x === 20 || pt.x === 30);
    const ordered = [
      ...holePts.filter((pt) => pt.y === -10).sort((u, v) => u.x - v.x),
      ...holePts.filter((pt) => pt.y === 10).sort((u, v) => v.x - u.x),
    ];
    const hole = {
      id: 'hole1',
      kind: 'hole' as const,
      closed: true,
      vertices: ordered.map((pt) => ({ x: pt.x, y: pt.y })),
    };
    const holed = createSurfaceFromPoints(noHolePoints, { name: 'Holed terrain', units: 'm', crs: null, holes: [hole] });
    const intact = createSurfaceFromPoints(noHolePoints, { name: 'Intact terrain', units: 'm', crs: null });
    expect(holed.triangles.length).toBeLessThan(intact.triangles.length);
    const holedOut = makeCorridor(a, p, holed, assembly, 50);
    expect(holedOut.earthwork!.cutVolume).toBeNull();
    expect(holedOut.earthwork!.fillVolume).toBeNull();
    expect(holedOut.validation.warnings.some((w) => /insufficient terrain coverage/i.test(w))).toBe(true);

    const doc = new DrawingDocument({ name: 'coverage', units: 'm', crs: null });
    doc.addAlignment(a);
    doc.addProfile(p);
    doc.addSurface(partialSurface);
    doc.addAssembly(assembly);
    const corridor = createCorridor('cor1', 'Partial corridor', {
      alignmentId: 's',
      profileId: 'p',
      existingSurfaceId: partialSurface.id,
      assemblyId: 'asm',
      stationInterval: 50,
    });
    doc.addCorridor(corridor);
    doc.updateCorridor('cor1', () => generateCorridor(doc.getCorridor('cor1')!, a, p, partialSurface, assembly));
    const report = generateBoqWithReport(doc);
    expect(report.items.some((item) => item.code.startsWith('EW-'))).toBe(false);
    expect(report.warnings.some((w) => /insufficient terrain coverage/i.test(w))).toBe(true);
  });

  it('flags a small surface hole that lies entirely between station and midpoint samples', () => {
    const a = straight(100);
    const p = flatProfile(a, 0);
    const assembly = symmetricAssembly();
    const baseSurface = gridSurface(() => 2, 0, 100, -10, 10, 5, 1);
    const intact = makeCorridor(a, p, baseSurface, assembly, 50);
    expect(intact.earthwork!.cutVolume).toBeCloseTo(1400, 6);

    // Small interior hole x in [10, 15], y in [-1, 1]. Stations are 0/50/100 and midpoints 25/75.
    const hole = {
      id: 'small-hole',
      kind: 'hole' as const,
      closed: true,
      vertices: [{ x: 10, y: -1 }, { x: 15, y: -1 }, { x: 15, y: 1 }, { x: 10, y: 1 }],
    };
    const holedSurface = gridSurface(() => 2, 0, 100, -10, 10, 5, 1, { holes: [hole] });
    expect(holedSurface.triangles.length).toBeLessThan(baseSurface.triangles.length);
    const holed = makeCorridor(a, p, holedSurface, assembly, 50);

    // The section and midpoint samples still report full coverage; the mesh boundary check catches the hole.
    expect(holed.sections.every((s) => s.terrainCoverage)).toBe(true);
    expect(holed.earthwork!.cutVolume).toBeNull();
    expect(holed.earthwork!.fillVolume).toBeNull();
    expect(holed.earthwork!.segments.some((s) => s.cutVolume === null && s.fillVolume === null)).toBe(true);
    expect(holed.validation.warnings.some((w) => /terrain hole or boundary gap/i.test(w))).toBe(true);
    expect(holed.status).toBe('warning');
  });

  it('flags a surface boundary gap crossing the corridor between samples with both edge ends outside', () => {
    const a = straight(100);
    const p = flatProfile(a, 0);
    const assembly = symmetricAssembly();
    // Only two TIN rows at y = -10 and 10, so the gap boundary edges cross the 7 m footprint
    // with both end points outside the corridor width. Gap x in [10, 15] avoids stations 0/50/100
    // and midpoint 25.
    const gap = {
      id: 'boundary-gap',
      kind: 'hole' as const,
      closed: true,
      vertices: [{ x: 10, y: -10 }, { x: 15, y: -10 }, { x: 15, y: 10 }, { x: 10, y: 10 }],
    };
    const intactSurface = gridSurface(() => 2, 0, 100, -10, 10, 5, 20);
    const gapSurface = gridSurface(() => 2, 0, 100, -10, 10, 5, 20, { holes: [gap] });
    expect(gapSurface.triangles.length).toBeLessThan(intactSurface.triangles.length);

    const intact = makeCorridor(a, p, intactSurface, assembly, 50);
    expect(intact.earthwork!.cutVolume).toBeCloseTo(1400, 6);

    const gapOut = makeCorridor(a, p, gapSurface, assembly, 50);
    expect(gapOut.sections.every((s) => s.terrainCoverage)).toBe(true);
    expect(gapOut.earthwork!.cutVolume).toBeNull();
    expect(gapOut.earthwork!.fillVolume).toBeNull();
    expect(gapOut.validation.warnings.some((w) => /terrain hole or boundary gap/i.test(w))).toBe(true);
    expect(gapOut.status).toBe('warning');
  });

  it('prismoidal method agrees with independent volumes for linear section area', () => {
    const a = straight(100);
    const p = flatProfile(a, 0);
    const surface = gridSurface((x) => 2 - 0.04 * x, 0, 100, -10, 10, 5);
    const assembly = symmetricAssembly();
    const out = makeCorridor(a, p, surface, assembly, 50, {
      calcSettings: { method: 'prismoidal', swellFactor: null, shrinkageFactor: null, integrationTolerance: 0.001, maxSubdivisions: 6 },
    });
    logCheck('prismoidal linear terrain cut volume', out.earthwork!.cutVolume!, 350, 1e-6, ' m3');
    logCheck('prismoidal linear terrain fill volume', out.earthwork!.fillVolume!, 350, 1e-6, ' m3');
    expect(out.earthwork!.cutVolume).toBeCloseTo(350, 6);
    expect(out.earthwork!.fillVolume).toBeCloseTo(350, 6);
  });
});

// ---------------------------------------------------------------------------
describe('Phase E CRS, units and reprojection integrity', () => {
  it('matches independent Transverse Mercator calculations and round-trips geographic coordinates', () => {
    const cases: [number, number, number, 'N' | 'S'][] = [
      [10, 39, 37, 'N'],
      [9.03, 38.74, 37, 'N'],
      [10, 41.5, 38, 'N'],
      [-10, 39, 37, 'S'],
      [52.5, 13.4, 33, 'N'],
      [60, 39, 37, 'N'],
    ];
    let maxDev = 0;
    for (const [lat, lon, zone, hemi] of cases) {
      const ref = utmSnyderForward(lat, lon, zone, hemi);
      const crs = `EPSG:${(hemi === 'S' ? 32700 : 32600) + zone}`;
      const geo = geographicToUtm(lat, lon, zone, hemi);
      const devE = Math.abs(geo.easting - ref.easting);
      const devN = Math.abs(geo.northing - ref.northing);
      maxDev = Math.max(maxDev, devE, devN);
      console.log(`PHASE-E UTM ${crs} lat=${lat} lon=${lon}: actual=(${geo.easting},${geo.northing}) expected=(${ref.easting},${ref.northing}) deviation=(${devE},${devN}) tolerance=0.002`);
      expect(devE).toBeLessThanOrEqual(0.002);
      expect(devN).toBeLessThanOrEqual(0.002);
      const back = utmToGeographic(ref.easting, ref.northing, zone, hemi);
      expect(Math.abs(back.lat - lat)).toBeLessThanOrEqual(1e-7);
      expect(Math.abs(back.lon - lon)).toBeLessThanOrEqual(1e-7);
    }
    console.log(`PHASE-E UTM max deviation across ${cases.length} points: ${maxDev} tolerance=0.002`);

    // Cross-zone transform compared with two independent forward calculations.
    const lat = 10;
    const lon = 41.5;
    const utm37 = utmSnyderForward(lat, lon, 37, 'N');
    const utm38 = utmSnyderForward(lat, lon, 38, 'N');
    const transformed = transformPoint({ x: utm37.easting, y: utm37.northing }, 'EPSG:32637', 'EPSG:32638');
    const dE = Math.abs(transformed.x - utm38.easting);
    const dN = Math.abs(transformed.y - utm38.northing);
    console.log(`PHASE-E UTM37->UTM38 cross-zone: actual=(${transformed.x},${transformed.y}) expected=(${utm38.easting},${utm38.northing}) deviation=(${dE},${dN}) tolerance=0.01`);
    expect(dE).toBeLessThanOrEqual(0.01);
    expect(dN).toBeLessThanOrEqual(0.01);
  });

  it('rejects unsupported CRS definitions and blocks corridors with unsupported CRS', () => {
    expect(() => describeCrs('EPSG:9999')).toThrow(/not supported/i);
    expect(engineeringCrsErrors('EPSG:9999', 'Alignment').some((e) => /not supported/i.test(e))).toBe(true);
    expect(() => transformPoint({ x: 0, y: 0 }, 'EPSG:9999', 'EPSG:32637')).toThrow(/not supported/i);

    const a = { ...straight(100), crs: 'EPSG:9999' };
    const p = flatProfile(a, 0);
    const surface = gridSurface(() => 1, 0, 100, -10, 10, 10);
    const assembly = symmetricAssembly();
    const out = makeCorridor(a, p, surface, assembly, 50);
    expect(out.status).toBe('error');
    expect(out.quantities).toBeNull();
    expect(out.earthwork).toBeNull();
    expect(out.validation.errors.some((e) => /not supported/i.test(e))).toBe(true);
  });

  it('converts mixed-unit assembly explicitly and records the factor', () => {
    const a = straight(100);
    const p = flatProfile(a, 0);
    const surface = gridSurface(() => 2, 0, 100, -10, 10, 10);
    // Left 10 ft = 3.048 m, right 15 ft = 4.572 m, thickness 0.5 ft = 0.1524 m.
    const assembly = createRoadAssembly('asm-ft', 'Imperial assembly', {
      units: 'ft',
      lanes: [
        { id: 'L', side: 'left', width: 10, crossfall: null },
        { id: 'R', side: 'right', width: 15, crossfall: null },
      ],
      pavementLayers: [{ id: 'base', name: 'Base', thickness: 0.5 }],
    });
    const out = makeCorridor(a, p, surface, assembly, 50);
    expect(out.status).not.toBe('error');
    expect(out.validation.warnings.some((w) => /Road assembly units "ft" were converted/.test(w))).toBe(true);
    const expectedWidth = (10 + 15) * 0.3048;
    const expectedArea = expectedWidth * 100;
    const expectedVolume = expectedArea * 0.5 * 0.3048;
    logCheck('mixed-unit assembly plan area', out.quantities!.pavementPlanArea!, expectedArea, 1e-9, ' m2');
    logCheck('mixed-unit assembly base volume', out.quantities!.layers[0].volume, expectedVolume, 1e-9, ' m3');
    expect(out.quantities!.pavementPlanArea).toBeCloseTo(expectedArea, 9);
    expect(out.quantities!.layers[0].volume).toBeCloseTo(expectedVolume, 9);
  });

  it('flags UTM coordinates near or outside zone limits', () => {
    expect(coordinateWarnings({ x: 500000, y: 1105412 }, 'EPSG:32637')).toEqual([]);
    expect(coordinateWarnings({ x: 950000, y: 1105412 }, 'EPSG:32637').some((w) => /outside the usual range/i.test(w))).toBe(true);
    expect(coordinateWarnings({ x: 500000, y: 12000000 }, 'EPSG:32637').some((w) => /outside the usual range/i.test(w))).toBe(true);
    const outside = utmSnyderForward(50, 20, 37, 'N');
    const areaWarnings = areaOfUseWarnings({ x: outside.easting, y: outside.northing }, 'EPSG:32637');
    expect(areaWarnings.some((w) => /outside the area of use of EPSG:32637/i.test(w))).toBe(true);
  });

  it('reprojects every dependent object, flags the old BOQ, and restores by undo/redo', () => {
    const doc = new DrawingDocument({ name: 'UTM road', units: 'm', crs: 'EPSG:32637' });
    doc.addEntity({ kind: 'point', x: 830000, y: 994852 });
    doc.addEntity({ kind: 'line', a: { x: 830000, y: 994852 }, b: { x: 830100, y: 994852 } });
    doc.addEntity({ kind: 'circle', c: { x: 830100, y: 994902 }, r: 20 });

    const alignment = createAlignment(
      'a',
      'UTM road alignment',
      [
        tangentEntity('t1', { x: 830000, y: 994852 }, { x: 830100, y: 994852 }),
        circularEntity('c1', { x: 830100, y: 994902 }, 50, { x: 830100, y: 994852 }, { x: 830150, y: 994902 }),
      ],
      { crs: 'EPSG:32637', units: 'm' },
    );
    const length = alignmentLength(alignment);
    const profile = flatProfile(alignment, 5, length);
    const surface = gridSurface(() => 10, 829950, 830250, 994802, 994952, 50, 50, {
      name: 'UTM terrain',
      crs: 'EPSG:32637',
      autoBoundary: true,
    });
    const assembly = asymmetricAssembly(3.5, 4, [{ id: 'base', name: 'Base', thickness: 0.15 }], {
      units: 'm',
      widthTapers: [
        { station: 0, leftHalfWidth: 3.5, rightHalfWidth: 4 },
        { station: length, leftHalfWidth: 4, rightHalfWidth: 4.5 },
      ],
    });
    const criteria = createCivilDesignCriteria('crit', 'Criteria', {
      minHorizontalRadius: 50,
      minCurveLength: 50,
      minSpiralLength: 25,
      minCrestK: 10,
      minSagK: 15,
    });
    doc.addAlignment(alignment);
    doc.addProfile(profile);
    doc.addSurface(surface);
    doc.addAssembly(assembly);
    doc.addCriteria(criteria);
    const corridor = createCorridor('cor1', 'UTM corridor', {
      alignmentId: 'a',
      profileId: 'p',
      existingSurfaceId: surface.id,
      assemblyId: 'asm',
      stationInterval: 40,
    });
    doc.addCorridor(corridor);
    doc.updateCorridor('cor1', () => generateCorridor(doc.getCorridor('cor1')!, doc.getAlignment('a')!, doc.getProfile('p')!, doc.getSurface(surface.id)!, doc.getAssembly('asm')!));
    doc.setBoq(generateBoq(doc));

    const oldPoint = doc.entityList().find((e) => e.geometry.kind === 'point')!.geometry as { x: number; y: number };
    const oldLine = doc.entityList().find((e) => e.geometry.kind === 'line')!.geometry as { a: { x: number; y: number } };
    const oldCircle = doc.entityList().find((e) => e.geometry.kind === 'circle')!.geometry as { c: { x: number; y: number }; r: number };
    const oldSurfacePoint = doc.getSurface(surface.id)!.points[0];
    const oldBoundary = doc.getSurface(surface.id)!.boundary!.vertices[0];
    const oldCut = doc.getCorridor('cor1')!.earthwork!.cutVolume!;
    const oldArea = doc.getCorridor('cor1')!.quantities!.pavementPlanArea!;

    const res = doc.reproject('EPSG:32638');
    expect(res.ok, res.error).toBe(true);
    expect(res.warnings.some((w) => /approximated locally/.test(w))).toBe(true);
    expect(doc.state.crs).toBe('EPSG:32638');
    expect(doc.state.units).toBe('m');

    const expectedPoint = transformPoint(oldPoint, 'EPSG:32637', 'EPSG:32638');
    const newPoint = doc.entityList().find((e) => e.geometry.kind === 'point')!.geometry as { x: number; y: number };
    expect(newPoint.x).toBeCloseTo(expectedPoint.x, 6);
    expect(newPoint.y).toBeCloseTo(expectedPoint.y, 6);
    const expectedLineA = transformPoint(oldLine.a, 'EPSG:32637', 'EPSG:32638');
    const newLine = doc.entityList().find((e) => e.geometry.kind === 'line')!.geometry as { a: { x: number; y: number } };
    expect(newLine.a.x).toBeCloseTo(expectedLineA.x, 6);
    expect(newLine.a.y).toBeCloseTo(expectedLineA.y, 6);
    const expectedCircleCenter = transformPoint(oldCircle.c, 'EPSG:32637', 'EPSG:32638');
    const newCircle = doc.entityList().find((e) => e.geometry.kind === 'circle')!.geometry as { c: { x: number; y: number }; r: number };
    expect(newCircle.c.x).toBeCloseTo(expectedCircleCenter.x, 6);
    expect(newCircle.c.y).toBeCloseTo(expectedCircleCenter.y, 6);
    expect(newCircle.r).toBeGreaterThan(0);

    const a2 = doc.getAlignment('a')!;
    expect(a2.crs).toBe('EPSG:32638');
    expect(a2.units).toBe('m');
    const t1 = a2.entities[0] as { start: { x: number; y: number } };
    const expStart = transformPoint({ x: 830000, y: 994852 }, 'EPSG:32637', 'EPSG:32638');
    expect(t1.start.x).toBeCloseTo(expStart.x, 6);
    expect(t1.start.y).toBeCloseTo(expStart.y, 6);
    const c1 = a2.entities[1] as { center: { x: number; y: number }; radius: number; start: { x: number; y: number } };
    const expCenter = transformPoint({ x: 830100, y: 994902 }, 'EPSG:32637', 'EPSG:32638');
    expect(c1.center.x).toBeCloseTo(expCenter.x, 6);
    expect(c1.center.y).toBeCloseTo(expCenter.y, 6);
    expect(c1.radius).toBeGreaterThan(0);
    expect(c1.radius).toBeCloseTo(Math.hypot(c1.center.x - c1.start.x, c1.center.y - c1.start.y), 6);

    const p2 = doc.getProfile('p')!;
    expect(p2.units).toBe('m');
    expect(p2.grades[0].startElevation).toBeCloseTo(5, 12);
    const s2 = doc.getSurface(surface.id)!;
    expect(s2.crs).toBe('EPSG:32638');
    const expSurfPoint = transformPoint({ x: oldSurfacePoint.x, y: oldSurfacePoint.y }, 'EPSG:32637', 'EPSG:32638');
    expect(s2.points[0].x).toBeCloseTo(expSurfPoint.x, 6);
    expect(s2.points[0].y).toBeCloseTo(expSurfPoint.y, 6);
    expect(s2.points[0].z).toBeCloseTo(oldSurfacePoint.z, 12);
    const expBoundary = transformPoint(oldBoundary, 'EPSG:32637', 'EPSG:32638');
    expect(s2.boundary!.vertices[0].x).toBeCloseTo(expBoundary.x, 6);
    expect(s2.boundary!.vertices[0].y).toBeCloseTo(expBoundary.y, 6);

    const asm2 = doc.getAssembly('asm')!;
    expect(asm2.units).toBe('m');
    expect(asm2.widthTapers[0].leftHalfWidth).toBeCloseTo(3.5, 12);
    const crit2 = doc.getCriteria('crit')!;
    expect(crit2.minHorizontalRadius).toBeCloseTo(50, 12);
    expect(crit2.minCurveLength).toBeCloseTo(50, 12);
    const crit = doc.orderedCriteria()[0];
    expect(crit.id).toBe('crit');

    const c2 = doc.getCorridor('cor1')!;
    expect(c2.status).not.toBe('error');
    expect(c2.quantities).not.toBeNull();
    expect(c2.quantities!.pavementPlanArea).toBeGreaterThan(0);
    expect(Math.abs(c2.quantities!.pavementPlanArea! - oldArea) / oldArea).toBeLessThan(1e-3);
    expect(Math.abs(c2.earthwork!.cutVolume! - oldCut) / oldCut).toBeLessThan(1e-3);
    expect(isCorridorStale(c2, a2, p2, s2, asm2)).toBe(false);

    expect(doc.isBoqStale()).toBe(true);
    const rec = reconcileBoq(doc, doc.state.boq);
    expect(rec.ok).toBe(false);
    expect(rec.warnings.some((w) => /generated for CRS EPSG:32637/i.test(w))).toBe(true);

    // Undo restores the complete pre-reprojection state; redo re-applies it and keeps the old BOQ stale.
    expect(doc.undo()).toBe(true);
    expect(doc.state.crs).toBe('EPSG:32637');
    const restoredPoint = doc.entityList().find((e) => e.geometry.kind === 'point')!.geometry as { x: number; y: number };
    expect(restoredPoint.x).toBeCloseTo(oldPoint.x, 9);
    expect(restoredPoint.y).toBeCloseTo(oldPoint.y, 9);
    expect(doc.getCorridor('cor1')!.earthwork!.cutVolume).toBeCloseTo(oldCut, 9);
    expect(doc.isBoqStale()).toBe(false);
    expect(doc.redo()).toBe(true);
    expect(doc.state.crs).toBe('EPSG:32638');
    expect(doc.isBoqStale()).toBe(true);

    doc.setBoq(generateBoq(doc));
    expect(doc.isBoqStale()).toBe(false);
    expect(reconcileBoq(doc, doc.state.boq).ok).toBe(true);
  });

  it('is atomic when entities, alignments or surfaces fail during reprojection', () => {
    // Stage 1: entity transformation fails.
    const d1 = new DrawingDocument({ name: 'entity fail', units: 'm', crs: 'EPSG:4326' });
    d1.addEntity({ kind: 'point', x: 200, y: 9 });
    const s1 = stateSnapshot(d1);
    const r1 = d1.reproject('EPSG:32637');
    expect(r1.ok).toBe(false);
    expect(r1.changed).toBe(false);
    expect(r1.transformed).toBe(0);
    expect(r1.error).toMatch(/could not be transformed/i);
    expect(stateSnapshot(d1)).toBe(s1);

    // Stage 2: entity transforms locally, alignment transformation fails.
    const d2 = new DrawingDocument({ name: 'alignment fail', units: 'm', crs: 'EPSG:4326' });
    d2.addEntity({ kind: 'point', x: 38.74, y: 9.03 });
    const badAlignment = createAlignment('a', 'Bad lon', [tangentEntity('t1', { x: 200, y: 9 }, { x: 201, y: 9 })], {
      crs: 'EPSG:4326',
      units: 'm',
    });
    d2.addAlignment(badAlignment);
    const s2 = stateSnapshot(d2);
    const r2 = d2.reproject('EPSG:32637');
    expect(r2.ok).toBe(false);
    expect(r2.changed).toBe(false);
    expect(r2.error).toMatch(/dependent engineering objects/i);
    expect(stateSnapshot(d2)).toBe(s2);

    // Stage 3: entity and alignment transform locally, surface transformation fails.
    const d3 = new DrawingDocument({ name: 'surface fail', units: 'm', crs: 'EPSG:32637' });
    d3.addEntity({ kind: 'point', x: 500000, y: 994852 });
    const okAlignment = createAlignment('a', 'Good', [tangentEntity('t1', { x: 500000, y: 994852 }, { x: 500100, y: 994852 })], {
      crs: 'EPSG:32637',
      units: 'm',
    });
    const okProfile = flatProfile(okAlignment, 0, 100);
    const okSurface = gridSurface(() => 1, 499950, 500150, 994802, 994902, 50, 50, { crs: 'EPSG:32637' });
    const okAssembly = symmetricAssembly();
    const badSurface = createSurface({
      id: 'bad-surface',
      name: 'Bad surface',
      crs: 'EPSG:32637',
      units: 'm',
      points: [
        { id: 'p1', x: NaN, y: 994852, z: 0 },
        { id: 'p2', x: 500000, y: 994852, z: 0 },
        { id: 'p3', x: 500100, y: 994852, z: 0 },
      ],
    });
    d3.addAlignment(okAlignment);
    d3.addProfile(okProfile);
    d3.addSurface(okSurface);
    d3.addAssembly(okAssembly);
    d3.addSurface(badSurface);
    const corridor = createCorridor('cor1', 'Good corridor', {
      alignmentId: 'a',
      profileId: 'p',
      existingSurfaceId: okSurface.id,
      assemblyId: 'asm',
      stationInterval: 50,
    });
    d3.addCorridor(corridor);
    d3.updateCorridor('cor1', () => generateCorridor(d3.getCorridor('cor1')!, okAlignment, okProfile, okSurface, okAssembly));
    d3.setBoq(generateBoq(d3));
    const s3 = stateSnapshot(d3);
    const r3 = d3.reproject('EPSG:32638');
    expect(r3.ok).toBe(false);
    expect(r3.changed).toBe(false);
    expect(r3.error).toMatch(/dependent engineering objects/i);
    expect(stateSnapshot(d3)).toBe(s3);
    expect((d3.entityList()[0].geometry as { x: number }).x).toBe(500000);
    expect(d3.getAlignment('a')!.entities[0]).toMatchObject({ start: { x: 500000, y: 994852 } });
    expect(d3.getCorridor('cor1')!.status).not.toBe('error');
    expect(d3.getCorridor('cor1')!.earthwork!.cutVolume).not.toBeNull();
  });

  it('blocks corridor quantities in a geographic CRS and recovers after reprojecting back', () => {
    const doc = new DrawingDocument({ name: 'roundtrip', units: 'm', crs: 'EPSG:32637' });
    const alignment = createAlignment(
      'a',
      'UTM road',
      [tangentEntity('t1', { x: 500000, y: 1000000 }, { x: 500100, y: 1000000 })],
      { crs: 'EPSG:32637', units: 'm' },
    );
    const profile = flatProfile(alignment, 0, 100);
    const surface = gridSurface(() => 2, 499950, 500150, 999950, 1000050, 50, 50, {
      crs: 'EPSG:32637',
      autoBoundary: true,
    });
    const assembly = symmetricAssembly();
    doc.addAlignment(alignment);
    doc.addProfile(profile);
    doc.addSurface(surface);
    doc.addAssembly(assembly);
    const corridor = createCorridor('cor1', 'Corridor', {
      alignmentId: 'a',
      profileId: 'p',
      existingSurfaceId: surface.id,
      assemblyId: 'asm',
      stationInterval: 50,
    });
    doc.addCorridor(corridor);
    doc.updateCorridor('cor1', () => generateCorridor(doc.getCorridor('cor1')!, alignment, profile, surface, assembly));
    doc.setBoq(generateBoq(doc));

    const toGeo = doc.reproject('EPSG:4326');
    expect(toGeo.ok, toGeo.error).toBe(true);
    expect(doc.state.crs).toBe('EPSG:4326');
    const geoCorridor = doc.getCorridor('cor1')!;
    expect(geoCorridor.status).toBe('error');
    expect(geoCorridor.earthwork).toBeNull();
    expect(geoCorridor.quantities).toBeNull();
    expect(geoCorridor.validation.errors.some((e) => /geographic/i.test(e))).toBe(true);
    expect(doc.isBoqStale()).toBe(true);
    const recGeo = reconcileBoq(doc, doc.state.boq);
    expect(recGeo.ok).toBe(false);
    expect(recGeo.warnings.some((w) => /geographic/i.test(w))).toBe(true);
    const geoBoq = generateBoqWithReport(doc);
    expect(geoBoq.items.some((i) => i.source.startsWith('corridor:'))).toBe(false);
    expect(geoBoq.warnings.some((w) => /geographic/i.test(w))).toBe(true);

    const back = doc.reproject('EPSG:32637');
    expect(back.ok, back.error).toBe(true);
    expect(doc.state.crs).toBe('EPSG:32637');
    const restored = doc.getCorridor('cor1')!;
    expect(restored.status).not.toBe('error');
    expect(restored.earthwork?.cutVolume).not.toBeNull();
    doc.setBoq(generateBoq(doc));
    expect(doc.isBoqStale()).toBe(false);
    expect(reconcileBoq(doc, doc.state.boq).ok).toBe(true);
  });

  it('refuses unsafe unit changes on geographic and metre-CRS drawings and scales metadata on CRS-less drawings', () => {
    const geo = new DrawingDocument({ name: 'geo', units: 'm', crs: 'EPSG:4326' });
    geo.addEntity({ kind: 'point', x: 38.74, y: 9.03 });
    expect(() => geo.setUnits('ft')).toThrow(/geographic/i);
    expect(geo.state.units).toBe('m');

    const utm = new DrawingDocument({ name: 'utm', units: 'm', crs: 'EPSG:32637' });
    utm.addEntity({ kind: 'point', x: 500000, y: 994852 });
    expect(() => utm.setUnits('km')).toThrow(/metre coordinates/i);
    expect(utm.state.units).toBe('m');

    const { doc } = makeLifecycleDoc(null);
    const cutBefore = doc.getCorridor('cor1')!.earthwork!.cutVolume!;
    // Find the actual surface id (grid builder generates an id).
    const surfaceId = doc.orderedSurfaces()[0].id;
    const beforeRange = doc.getSurface(surfaceId)!.metadata.elevationRange;
    expect(Array.isArray(beforeRange)).toBe(true);
    expect(beforeRange).toEqual([2, 2]);
    doc.setUnits('km');
    const scaledSurface = doc.getSurface(surfaceId)!;
    expect(scaledSurface.units).toBe('km');
    expect(scaledSurface.metadata.verticalUnit).toBe('km');
    expect(scaledSurface.metadata.elevationRange![0]).toBeCloseTo(2, 12);
    expect(scaledSurface.metadata.elevationRange![1]).toBeCloseTo(2, 12);
    expect(doc.getCorridor('cor1')!.earthwork!.cutVolume!).toBeCloseTo(cutBefore, 12);
    expect(doc.isBoqStale()).toBe(true);
    expect(doc.undo()).toBe(true);
    expect(doc.state.units).toBe('m');
    expect(doc.getSurface(surfaceId)!.metadata.verticalUnit).toBe('m');
    expect(doc.getSurface(surfaceId)!.metadata.elevationRange![0]).toBeCloseTo(2, 12);
    expect(doc.getCorridor('cor1')!.earthwork!.cutVolume!).toBeCloseTo(cutBefore, 9);
    expect(doc.isBoqStale()).toBe(false);
    expect(doc.redo()).toBe(true);
    expect(doc.state.units).toBe('km');
    expect(doc.isBoqStale()).toBe(true);
  });

  it('converts corridor quantities to drawing units when the alignment uses different units', () => {
    // Alignment/profile/surface/assembly in feet, drawing units in metres.
    const a = straight(100, { units: 'ft' });
    const p = flatProfile(a, 0, 100);
    const surface = gridSurface(() => 2, 0, 100, -20, 20, 10, 10, { units: 'ft' });
    const assembly = symmetricAssembly(7, [{ id: 'base', name: 'Base', thickness: 0.5 }], { units: 'ft' });
    const corridor = makeCorridor(a, p, surface, assembly, 50);
    expect(corridor.units).toBe('ft');
    const cutFt3 = corridor.earthwork!.cutVolume!;
    const layerFt3 = corridor.quantities!.layers[0].volume;
    const lengthFt = corridor.quantities!.centerlineLength!;
    const doc = new DrawingDocument({ name: 'mixed drawing', units: 'm', crs: null });
    doc.addAlignment(a);
    doc.addProfile(p);
    doc.addSurface(surface);
    doc.addAssembly(assembly);
    doc.addCorridor(corridor);
    const report = generateBoqWithReport(doc);
    expect(report.warnings.some((w) => /converted to drawing units "m"/.test(w))).toBe(true);
    const ftToM = 0.3048;
    const cut = report.items.find((i) => i.code === 'EW-CUT')!;
    const pv = report.items.find((i) => i.code === 'PV-BASE')!;
    const cl = report.items.find((i) => i.code === 'CL-LENGTH')!;
    logCheck('mixed drawing unit cut volume', cut.quantity, cutFt3 * ftToM ** 3, 1e-9, ' m3');
    expect(cut.unit).toBe('m3');
    expect(cut.quantity).toBeCloseTo(cutFt3 * ftToM ** 3, 9);
    expect(pv.quantity).toBeCloseTo(layerFt3 * ftToM ** 3, 9);
    expect(cl.quantity).toBeCloseTo(lengthFt * ftToM, 9);
    doc.setBoq(report.items);
    expect(doc.isBoqStale()).toBe(false);
    expect(reconcileBoq(doc, doc.state.boq).ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
describe('Phase E data integrity and stale quantity lifecycle', () => {
  it('marks corridor and BOQ stale for every upstream edit and recovers only after both regenerations', () => {
    const cases: {
      name: string;
      mutate: (doc: DrawingDocument) => void;
      check: (regen: ReturnType<typeof regenerateFromDoc>) => void;
    }[] = [
      {
        name: 'alignment',
        mutate: (doc) => {
          doc.updateAlignment('s', (a) => ({ ...a, entities: [tangentEntity('t1', { x: 0, y: 0 }, { x: 80, y: 0 })] }));
        },
        check: (regen) => {
          expect(regen.earthwork!.cutVolume).toBeCloseTo(7 * 2 * 80, 6);
          expect(regen.quantities!.centerlineLength).toBeCloseTo(80, 9);
          expect(regen.quantities!.layers[0].volume).toBeCloseTo(7 * 80 * 0.15, 6);
        },
      },
      {
        name: 'profile',
        mutate: (doc) => {
          doc.updateProfile('p', (p) => ({ ...p, grades: [createGradeSegment('g1', 0, 1, 100, 0)] }));
        },
        check: (regen) => {
          expect(regen.earthwork!.cutVolume).toBeCloseTo(7 * 1 * 100, 6);
          expect(regen.quantities!.layers[0].volume).toBeCloseTo(700 * 0.15, 6);
        },
      },
      {
        name: 'assembly',
        mutate: (doc) => {
          doc.updateAssembly('asm', (asm) => ({
            ...asm,
            pavementLayers: [{ id: 'base', name: 'Base', thickness: 0.3 }],
          }));
        },
        check: (regen) => {
          expect(regen.earthwork!.cutVolume).toBeCloseTo(7 * 2 * 100, 6);
          expect(regen.quantities!.layers[0].volume).toBeCloseTo(700 * 0.3, 6);
        },
      },
      {
        name: 'terrain',
        mutate: (doc) => {
          const old = doc.getSurface(doc.getCorridor('cor1')!.existingSurfaceId!)!;
          const next = gridSurface(() => 3, -20, 160, -10, 10, 10, 10);
          next.id = old.id;
          next.name = old.name;
          doc.removeSurface(old.id);
          doc.addSurface(next);
        },
        check: (regen) => {
          expect(regen.earthwork!.cutVolume).toBeCloseTo(7 * 3 * 100, 6);
          expect(regen.quantities!.layers[0].volume).toBeCloseTo(700 * 0.15, 6);
        },
      },
    ];

    for (const c of cases) {
      const { doc } = makeLifecycleDoc(null);
      c.mutate(doc);
      const corridor = doc.getCorridor('cor1')!;
      const a = corridor.alignmentId ? doc.getAlignment(corridor.alignmentId) ?? null : null;
      const p = corridor.profileId ? doc.getProfile(corridor.profileId) ?? null : null;
      const s = corridor.existingSurfaceId ? doc.getSurface(corridor.existingSurfaceId) ?? null : null;
      const asm = corridor.assemblyId ? doc.getAssembly(corridor.assemblyId) ?? null : null;
      expect(isCorridorStale(corridor, a, p, s, asm), `${c.name} corridor stale`).toBe(true);
      expect(doc.isBoqStale(), `${c.name} BOQ stale`).toBe(true);

      const pre = generateBoqWithReport(doc);
      expect(pre.items.some((i) => i.source.startsWith('corridor:')), `${c.name} skipped corridor`).toBe(false);
      expect(pre.skippedCorridors).toContain('cor1');
      expect(pre.warnings.some((w) => /is stale/.test(w))).toBe(true);
      const rec = reconcileBoq(doc, doc.state.boq);
      expect(rec.ok).toBe(false);
      const csv = serializeBoqCsv(doc.state.boq, rec.warnings);
      expect(csv).toContain('# WARNING:');
      const json = JSON.parse(serializeBoqJson(doc.state.boq, doc.state.name, undefined, rec.warnings));
      expect(json.warnings.length).toBeGreaterThan(0);
      expect(buildBoqPrintHtml(doc.state.boq, doc.state.name, rec.warnings)).toContain('Discrepancies and warnings');

      const regen = regenerateFromDoc(doc);
      expect(regen.status, `${c.name} regenerated status`).not.toBe('error');
      c.check(regen);
      expect(doc.isBoqStale(), `${c.name} old BOQ still stale after corridor regen`).toBe(true);
      const staleRec = reconcileBoq(doc, doc.state.boq);
      expect(staleRec.ok).toBe(false);
      expect(staleRec.warnings.some((w) => /differs from corridor|stale|no current authoritative quantity/.test(w))).toBe(true);

      const fresh = generateBoqWithReport(doc);
      doc.setBoq(fresh.items);
      expect(doc.isBoqStale(), `${c.name} fresh BOQ current`).toBe(false);
      expect(reconcileBoq(doc, doc.state.boq).ok, `${c.name} fresh BOQ reconciles`).toBe(true);
      console.log(`PHASE-E lifecycle ${c.name}: stale -> skipped -> corridor regen -> BOQ regen -> reconciled=true; cut=${regen.earthwork!.cutVolume}`);
    }
  });

  it('flags deleted source objects and blocks quantities until sources exist again', () => {
    const removers: { name: string; remove: (doc: DrawingDocument) => void; expectedError: boolean }[] = [
      { name: 'alignment', remove: (doc) => doc.removeAlignment('s'), expectedError: true },
      { name: 'profile', remove: (doc) => doc.removeProfile('p'), expectedError: true },
      { name: 'assembly', remove: (doc) => doc.removeAssembly('asm'), expectedError: false },
      { name: 'surface', remove: (doc) => doc.removeSurface(doc.getCorridor('cor1')!.existingSurfaceId!), expectedError: false },
    ];
    for (const r of removers) {
      const { doc } = makeLifecycleDoc(null);
      r.remove(doc);
      const corridor = doc.getCorridor('cor1')!;
      expect(isCorridorStale(corridor, doc.getAlignment('s') ?? null, doc.getProfile('p') ?? null, doc.getCorridor('cor1')?.existingSurfaceId ? doc.getSurface(doc.getCorridor('cor1')!.existingSurfaceId!) ?? null : null, doc.getAssembly('asm') ?? null), `${r.name} stale`).toBe(true);
      const report = generateBoqWithReport(doc);
      expect(report.items.some((i) => i.source.startsWith('corridor:')), `${r.name} skipped`).toBe(false);
      expect(report.warnings.some((w) => /stale/.test(w))).toBe(true);
      expect(reconcileBoq(doc, doc.state.boq).ok, `${r.name} old BOQ not current`).toBe(false);
      const regen = regenerateFromDoc(doc);
      if (r.expectedError) expect(regen.status, `${r.name} regen error`).toBe('error');
      const after = generateBoqWithReport(doc);
      expect(after.items.some((i) => i.source.startsWith('corridor:')), `${r.name} still skipped after regen`).toBe(false);
      console.log(`PHASE-E deleted ${r.name}: stale/skipped=true; regen status=${regen.status}`);
    }
  });

  it('handles missing pavement layers without emitting stale or zero-value pavement items', () => {
    const { doc } = makeLifecycleDoc(null);
    doc.updateAssembly('asm', (asm) => ({ ...asm, pavementLayers: [] }));
    expect(doc.isBoqStale()).toBe(true);
    const regen = regenerateFromDoc(doc);
    expect(regen.status).not.toBe('error');
    expect(regen.quantities!.pavementPlanArea).toBeCloseTo(700, 9);
    expect(regen.quantities!.layers).toEqual([]);
    const rec = reconcileBoq(doc, doc.state.boq);
    expect(rec.ok).toBe(false);
    expect(rec.warnings.some((w) => /no current authoritative quantity|differs from corridor|missing/.test(w))).toBe(true);
    const fresh = generateBoqWithReport(doc);
    expect(fresh.items.some((i) => i.code.startsWith('PV-'))).toBe(false);
    doc.setBoq(fresh.items);
    expect(doc.isBoqStale()).toBe(false);
    expect(reconcileBoq(doc, doc.state.boq).ok).toBe(true);
  });

  it('handles failed regeneration, keeps old BOQ invalid, and recovers after the error is fixed', () => {
    const { doc } = makeLifecycleDoc(null);
    // Shorten the profile so stations after 40 m have no proposed elevation.
    doc.updateProfile('p', (p) => ({ ...p, grades: [createGradeSegment('g1', 0, 0, 40, 0)] }));
    expect(doc.isBoqStale()).toBe(true);
    const failed = regenerateFromDoc(doc);
    expect(failed.status).toBe('error');
    expect(failed.earthwork?.cutVolume ?? null).toBeNull();
    expect(failed.earthwork?.fillVolume ?? null).toBeNull();
    expect(failed.validation.errors.some((e) => /Proposed elevation unavailable/i.test(e))).toBe(true);
    expect(doc.isBoqStale()).toBe(true);
    const rec = reconcileBoq(doc, doc.state.boq);
    expect(rec.ok).toBe(false);
    expect(rec.warnings.some((w) => /validation errors/i.test(w))).toBe(true);
    const blocked = generateBoqWithReport(doc);
    expect(blocked.items.some((i) => i.source.startsWith('corridor:'))).toBe(false);
    expect(blocked.warnings.some((w) => /validation errors/i.test(w))).toBe(true);

    doc.updateProfile('p', (p) => ({ ...p, grades: [createGradeSegment('g1', 0, 0, 100, 0)] }));
    const recovered = regenerateFromDoc(doc);
    expect(recovered.status).not.toBe('error');
    expect(recovered.earthwork!.cutVolume).toBeCloseTo(1400, 6);
    const fresh = generateBoqWithReport(doc);
    doc.setBoq(fresh.items);
    expect(doc.isBoqStale()).toBe(false);
    expect(reconcileBoq(doc, doc.state.boq).ok).toBe(true);
  });

  it('restores consistent stale/current state through undo and redo', () => {
    const { doc } = makeLifecycleDoc(null);
    doc.updateAlignment('s', (a) => ({ ...a, entities: [tangentEntity('t1', { x: 0, y: 0 }, { x: 80, y: 0 })] }));
    expect(doc.isBoqStale()).toBe(true);
    expect(doc.undo()).toBe(true);
    expect(doc.getAlignment('s')!.entities[0]).toMatchObject({ end: { x: 100, y: 0 } });
    const corridor = doc.getCorridor('cor1')!;
    expect(isCorridorStale(corridor, doc.getAlignment('s')!, doc.getProfile('p')!, doc.getSurface(corridor.existingSurfaceId!)!, doc.getAssembly('asm')!)).toBe(false);
    expect(doc.isBoqStale()).toBe(false);
    expect(reconcileBoq(doc, doc.state.boq).ok).toBe(true);
    expect(doc.redo()).toBe(true);
    expect(doc.getAlignment('s')!.entities[0]).toMatchObject({ end: { x: 80, y: 0 } });
    expect(doc.isBoqStale()).toBe(true);
  });

  it('preserves stale and current states through native save and reopen', () => {
    const { doc } = makeLifecycleDoc(null);
    doc.updateAlignment('s', (a) => ({ ...a, entities: [tangentEntity('t1', { x: 0, y: 0 }, { x: 80, y: 0 })] }));
    const loaded = parseNativeJson(JSON.stringify(serializeDocument(doc))).doc;
    expect(loaded.isBoqStale()).toBe(true);
    expect(generateBoqWithReport(loaded).items.some((i) => i.source.startsWith('corridor:'))).toBe(false);
    const regen = regenerateFromDoc(loaded);
    expect(regen.status).not.toBe('error');
    expect(regen.earthwork!.cutVolume).toBeCloseTo(1120, 6);
    loaded.setBoq(generateBoq(loaded));
    expect(loaded.isBoqStale()).toBe(false);
    expect(reconcileBoq(loaded, loaded.state.boq).ok).toBe(true);

    const reopened = parseNativeJson(JSON.stringify(serializeDocument(loaded))).doc;
    expect(reopened.isBoqStale()).toBe(false);
    expect(reconcileBoq(reopened, reopened.state.boq).ok).toBe(true);
    expect(reopened.getCorridor('cor1')!.earthwork!.cutVolume).toBeCloseTo(1120, 6);
    const cut = reopened.state.boq.find((i) => i.code === 'EW-CUT')!;
    expect(cut.quantity).toBeCloseTo(1120, 6);
  });

  it('marks pre-version corridors as stale on load and blocks their old quantities until regeneration', () => {
    const { doc } = makeLifecycleDoc(null);
    expect(doc.getCorridor('cor1')!.calculationVersion).toBe(CORRIDOR_CALCULATION_VERSION);
    expect(isCorridorStale(doc.getCorridor('cor1')!, doc.getAlignment('s')!, doc.getProfile('p')!, doc.getSurface(doc.getCorridor('cor1')!.existingSurfaceId!)!, doc.getAssembly('asm')!)).toBe(false);

    // Simulate a file written before the left/right orientation fix: remove the marker.
    const raw = JSON.parse(JSON.stringify(serializeDocument(doc)));
    delete raw.corridors[0].calculationVersion;
    const loaded = parseNativeJson(JSON.stringify(raw));
    expect(loaded.warnings.some((w) => /older calculation version/i.test(w))).toBe(true);
    const corridor = loaded.doc.getCorridor('cor1')!;
    expect(corridor.calculationVersion).toBe(0);
    expect(corridor.status).toBe('stale');
    expect(isCorridorStale(corridor, loaded.doc.getAlignment('s')!, loaded.doc.getProfile('p')!, loaded.doc.getSurface(corridor.existingSurfaceId!)!, loaded.doc.getAssembly('asm')!)).toBe(true);
    expect(loaded.doc.isBoqStale()).toBe(true);

    const blocked = generateBoqWithReport(loaded.doc);
    expect(blocked.items.some((i) => i.source.startsWith('corridor:'))).toBe(false);
    expect(blocked.warnings.some((w) => /stale/.test(w))).toBe(true);
    expect(reconcileBoq(loaded.doc, loaded.doc.state.boq).ok).toBe(false);

    const regen = regenerateFromDoc(loaded.doc);
    expect(regen.calculationVersion).toBe(CORRIDOR_CALCULATION_VERSION);
    expect(regen.status).not.toBe('error');
    expect(regen.earthwork!.cutVolume).toBeCloseTo(1400, 6);
    const fresh = generateBoqWithReport(loaded.doc);
    loaded.doc.setBoq(fresh.items);
    expect(loaded.doc.isBoqStale()).toBe(false);
    expect(reconcileBoq(loaded.doc, loaded.doc.state.boq).ok).toBe(true);
  });

  it('flags BOQ as stale after an explicit CRS label change until the BOQ is regenerated', () => {
    const { doc } = makeLifecycleDoc(null);
    expect(doc.state.boq.every((i) => (i.crs ?? null) === null)).toBe(true);
    doc.setCrs('EPSG:32637');
    expect(doc.isBoqStale()).toBe(true);
    const rec = reconcileBoq(doc, doc.state.boq);
    expect(rec.ok).toBe(false);
    expect(rec.warnings.some((w) => /generated for CRS none/i.test(w))).toBe(true);
    const fresh = generateBoq(doc);
    doc.setBoq(fresh);
    expect(doc.isBoqStale()).toBe(false);
    expect(reconcileBoq(doc, doc.state.boq).ok).toBe(true);
  });
});
