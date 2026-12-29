import { describe, expect, it } from 'vitest';
import fixture from './fixtures/benchmark.json';
import { DrawingDocument } from '../src/engine/core/document';
import {
  createAlignment,
  tangentEntity,
  circularEntity,
  spiralEntity,
  alignmentLength,
  pointAtAlignment,
  type Alignment,
} from '../src/engine/core/alignment';
import { createVerticalProfile, createGradeSegment } from '../src/engine/core/vertical';
import { createSurfaceFromPoints } from '../src/engine/core/surfaces';
import type { TerrainSurface } from '../src/engine/core/terrain';
import { createRoadAssembly, type AssemblyWidthTaper, type RoadAssembly } from '../src/engine/core/assembly';
import { createCorridor, generateCorridor, isCorridorStale, type Corridor } from '../src/engine/core/corridor';
import { generateBoq, generateBoqWithReport, reconcileBoq } from '../src/engine/core/boq';
import { serializeBoqCsv, serializeBoqJson, buildBoqPrintHtml } from '../src/engine/core/boqExport';
import { parseNativeJson, serializeDocument } from '../src/engine/core/native';
import { transformPoint } from '../src/engine/core/crs';

const P = fixture.phaseD;

function logValue(label: string, actual: number, expected: number, tolerance: number): void {
  const deviation = actual - expected;
  console.log(`PHASE-D ${label}: actual=${actual} expected=${expected} deviation=${deviation} tolerance=${tolerance}`);
}

/** Composite Simpson integration with an even number of subintervals. */
function simpson(f: (x: number) => number, a: number, b: number, n: number): number {
  if (n % 2 !== 0) throw new Error('Simpson integration needs an even number of intervals.');
  const h = (b - a) / n;
  let sum = f(a) + f(b);
  for (let i = 1; i < n; i++) sum += (i % 2 === 0 ? 2 : 4) * f(a + i * h);
  return (h / 3) * sum;
}

function gridSurface(
  zFn: (x: number, y: number) => number,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  step: number,
  opts: { name?: string; units?: 'm' | 'ft'; crs?: string | null; autoBoundary?: boolean } = {},
): TerrainSurface {
  const pts: { id: string; x: number; y: number; z: number }[] = [];
  let i = 0;
  for (let y = y0; y <= y1 + 1e-9; y += step) {
    for (let x = x0; x <= x1 + 1e-9; x += step) {
      pts.push({ id: `p${i++}`, x, y, z: zFn(x, y) });
    }
  }
  return createSurfaceFromPoints(pts, {
    name: opts.name ?? 'Terrain',
    units: opts.units ?? 'm',
    crs: opts.crs ?? null,
    ...(opts.autoBoundary ? { autoBoundary: true } : {}),
  });
}

function multiCurveAlignment(): Alignment {
  return createAlignment('mc', 'Multiple curves', [
    tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 }),
    circularEntity('c1', { x: 100, y: 50 }, 50, { x: 100, y: 0 }, { x: 150, y: 50 }),
    tangentEntity('t2', { x: 150, y: 50 }, { x: 150, y: 100 }),
    circularEntity('c2', { x: 200, y: 100 }, 50, { x: 150, y: 100 }, { x: 200, y: 150 }),
    tangentEntity('t3', { x: 200, y: 150 }, { x: 260, y: 150 }),
  ]);
}

function quarterAlignment(): Alignment {
  return createAlignment('q', 'Quarter curve', [
    tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 }),
    circularEntity('c1', { x: 100, y: 50 }, 50, { x: 100, y: 0 }, { x: 150, y: 50 }),
  ]);
}

function straightAlignment(length = 100): Alignment {
  return createAlignment('s', 'Straight', [tangentEntity('t1', { x: 0, y: 0 }, { x: length, y: 0 })]);
}

function flatProfile(alignment: Alignment, elevation = 0, endStation?: number): ReturnType<typeof createVerticalProfile> {
  const p = createVerticalProfile('p', 'Profile', alignment.id, alignment.units);
  p.grades.push(createGradeSegment('g1', 0, elevation, endStation ?? alignmentLength(alignment), 0));
  return p;
}

function symmetricAssembly(width = 7, layers = [{ id: 'base', name: 'Base', thickness: 0.15 }]): RoadAssembly {
  return createRoadAssembly('asm', 'Standard', {
    lanes: [
      { id: 'L', side: 'left', width: width / 2, crossfall: null },
      { id: 'R', side: 'right', width: width / 2, crossfall: null },
    ],
    pavementLayers: layers,
    crownCrossfall: 0,
  });
}

function buildRoadDoc(options: {
  alignment?: Alignment;
  profile?: ReturnType<typeof createVerticalProfile>;
  surface?: TerrainSurface;
  assembly?: RoadAssembly;
  interval?: number;
  crs?: string | null;
  units?: 'm' | 'ft';
} = {}) {
  const alignment = options.alignment ?? straightAlignment();
  const profile = options.profile ?? flatProfile(alignment);
  const surface = options.surface ?? gridSurface(() => 1, 0, 100, -10, 10, 5);
  const assembly = options.assembly ?? symmetricAssembly();
  const doc = new DrawingDocument({ name: 'Phase D road', units: options.units ?? 'm', crs: options.crs === undefined ? 'EPSG:32637' : options.crs });
  doc.addAlignment(alignment);
  doc.addProfile(profile);
  doc.addSurface(surface);
  doc.addAssembly(assembly);
  const corridor = createCorridor('cor1', 'Main corridor', {
    alignmentId: alignment.id,
    profileId: profile.id,
    existingSurfaceId: surface.id,
    assemblyId: assembly.id,
    stationInterval: options.interval ?? 20,
  });
  doc.addCorridor(corridor);
  const generated = generateCorridor(corridor, doc.getAlignment(alignment.id)!, doc.getProfile(profile.id)!, doc.getSurface(surface.id)!, doc.getAssembly(assembly.id)!);
  doc.updateCorridor(corridor.id, () => generated);
  return { doc, alignment, profile, surface, assembly, corridor: generated };
}

function regenerateFromDoc(doc: DrawingDocument, corridorId = 'cor1'): Corridor {
  const c = doc.getCorridor(corridorId)!;
  const a = c.alignmentId ? doc.getAlignment(c.alignmentId) ?? null : null;
  const p = c.profileId ? doc.getProfile(c.profileId) ?? null : null;
  const s = c.existingSurfaceId ? doc.getSurface(c.existingSurfaceId) ?? null : null;
  const asm = c.assemblyId ? doc.getAssembly(c.assemblyId) ?? null : null;
  const regenerated = generateCorridor(c, a, p, s, asm);
  return doc.updateCorridor(corridorId, () => regenerated);
}

describe('Phase D benchmark — curved geometry, widths and layers', () => {
  it('multiple circular curves with different lengths and radii match independent references', () => {
    const a = multiCurveAlignment();
    expect(a.validation.ok, a.validation.errors.join(' ')).toBe(true);
    const actualLength = alignmentLength(a);
    logValue('multipleCurves length', actualLength, P.multipleCurves.expectedLength, P.multipleCurves.tolerance);
    expect(Math.abs(actualLength - P.multipleCurves.expectedLength)).toBeLessThanOrEqual(P.multipleCurves.tolerance);
    // Connectivity checks at both curve ends.
    const pLeftEnd = pointAtAlignment(a, 100 + (Math.PI * 50) / 2);
    expect(pLeftEnd.x).toBeCloseTo(150, 6);
    expect(pLeftEnd.y).toBeCloseTo(50, 6);

    const assembly = symmetricAssembly(7, [
      { id: 'base', name: 'Base', thickness: P.multipleLayers.baseThickness },
      { id: 'wearing', name: 'Wearing', thickness: P.multipleLayers.wearingThickness },
    ]);
    const profile = flatProfile(a, 0);
    const surface = gridSurface(() => 0, -20, 280, -40, 200, 10, { name: 'flat' });
    const corridor = createCorridor('mc-cor', 'Multiple curves corridor', {
      alignmentId: a.id,
      profileId: profile.id,
      existingSurfaceId: surface.id,
      assemblyId: assembly.id,
      stationInterval: 25,
    });
    const generated = generateCorridor(corridor, a, profile, surface, assembly);
    expect(generated.status).not.toBe('error');
    const q = generated.quantities!;
    expect(q).not.toBeNull();
    expect(q.pavementAreaMethod).toBe('analytic-curvature-integration');
    logValue('multipleCurves plan area', q.pavementPlanArea!, P.multipleCurves.expectedPavementPlanArea, P.multipleCurves.tolerance);
    expect(Math.abs(q.pavementPlanArea! - P.multipleCurves.expectedPavementPlanArea)).toBeLessThanOrEqual(P.multipleCurves.tolerance);
    logValue('multipleCurves centerline', q.centerlineLength!, P.multipleCurves.expectedLength, P.multipleCurves.tolerance);
    expect(Math.abs(q.centerlineLength! - P.multipleCurves.expectedLength)).toBeLessThanOrEqual(P.multipleCurves.tolerance);

    const base = q.layers.find((l) => l.layerId === 'base')!;
    const wearing = q.layers.find((l) => l.layerId === 'wearing')!;
    logValue('multipleLayers base volume', base.volume, P.multipleLayers.expectedBaseVolume, P.multipleLayers.tolerance);
    logValue('multipleLayers wearing volume', wearing.volume, P.multipleLayers.expectedWearingVolume, P.multipleLayers.tolerance);
    expect(Math.abs(base.volume - P.multipleLayers.expectedBaseVolume)).toBeLessThanOrEqual(P.multipleLayers.tolerance);
    expect(Math.abs(wearing.volume - P.multipleLayers.expectedWearingVolume)).toBeLessThanOrEqual(P.multipleLayers.tolerance);
  });

  it('variable asymmetric widths use the exact annular-sector curved area', () => {
    const a = quarterAlignment();
    const profile = flatProfile(a, 0);
    const surface = gridSurface(() => 0, -20, 180, -20, 80, 10);
    const assembly = createRoadAssembly('asm-vw', 'Variable width', {
      lanes: [
        { id: 'L', side: 'left', width: P.variableWidths.leftWidth, crossfall: null },
        { id: 'R', side: 'right', width: P.variableWidths.rightWidth, crossfall: null },
      ],
      pavementLayers: [{ id: 'base', name: 'Base', thickness: 0.15 }],
      crownCrossfall: 0,
    });
    const corridor = createCorridor('vw', 'Variable width corridor', {
      alignmentId: a.id,
      profileId: profile.id,
      existingSurfaceId: surface.id,
      assemblyId: assembly.id,
      stationInterval: 20,
    });
    const generated = generateCorridor(corridor, a, profile, surface, assembly);
    const q = generated.quantities!;
    logValue('variableWidths plan area', q.pavementPlanArea!, P.variableWidths.expectedPavementPlanArea, P.variableWidths.tolerance);
    expect(Math.abs(q.pavementPlanArea! - P.variableWidths.expectedPavementPlanArea)).toBeLessThanOrEqual(P.variableWidths.tolerance);
    logValue('variableWidths length', q.centerlineLength!, P.variableWidths.expectedLength, P.variableWidths.tolerance);
    expect(Math.abs(q.centerlineLength! - P.variableWidths.expectedLength)).toBeLessThanOrEqual(P.variableWidths.tolerance);

    // Station interval must not change exact quantities.
    for (const interval of [5, 20, 50]) {
      const c2 = createCorridor('vw2', 'Variable width corridor 2', {
        alignmentId: a.id,
        profileId: profile.id,
        existingSurfaceId: surface.id,
        assemblyId: assembly.id,
        stationInterval: interval,
      });
      const g2 = generateCorridor(c2, a, profile, surface, assembly);
      expect(Math.abs(g2.quantities!.pavementPlanArea! - P.variableWidths.expectedPavementPlanArea)).toBeLessThanOrEqual(P.variableWidths.tolerance);
      expect(Math.abs(g2.quantities!.centerlineLength! - P.variableWidths.expectedLength)).toBeLessThanOrEqual(P.variableWidths.tolerance);
    }
  });
});

describe('Phase D measured residual-error benchmarks', () => {
  it('curved alignment over non-flat terrain has measured residual error at several station intervals', () => {
    const a = quarterAlignment();
    const length = alignmentLength(a);
    const profile = flatProfile(a, 0);
    const surface = gridSurface((x, y) => 6 + 0.02 * x + 0.03 * y, -20, 180, -60, 110, 5);
    const assembly = symmetricAssembly();

    const tangentRef = 7 * (6 * 100 + (0.02 * 100 * 100) / 2);
    const curveRef = 7 * 50 * (9.5 * (Math.PI / 2) - 0.5);
    expect(Math.abs(tangentRef + curveRef - P.curvedTerrainResidual.referenceCutVolume)).toBeLessThanOrEqual(1e-9);
    const reference = P.curvedTerrainResidual.referenceCutVolume;

    for (let i = 0; i < P.curvedTerrainResidual.intervals.length; i++) {
      const interval = P.curvedTerrainResidual.intervals[i];
      const tolerance = P.curvedTerrainResidual.tolerances[i];
      const corridor = createCorridor('ct', 'Curved terrain corridor', {
        alignmentId: a.id,
        profileId: profile.id,
        existingSurfaceId: surface.id,
        assemblyId: assembly.id,
        stationInterval: interval,
        startStation: 0,
        endStation: length,
      });
      const generated = generateCorridor(corridor, a, profile, surface, assembly);
      expect(generated.status).not.toBe('error');
      const cut = generated.earthwork!.cutVolume!;
      logValue(`curvedTerrainResidual interval ${interval} cut`, cut, reference, tolerance);
      expect(generated.earthwork!.fillVolume!).toBeCloseTo(P.curvedTerrainResidual.referenceFillVolume, 9);
      expect(Math.abs(cut - reference)).toBeLessThanOrEqual(tolerance);
    }
  });

  it('varying cross-section area has measured residual error at several station intervals', () => {
    const a = straightAlignment(100);
    const profile = flatProfile(a, 0);
    const surface = gridSurface((x, y) => 1 - 0.02 * x + 0.1 * y, 0, 100, -10, 10, 5);
    const assembly = symmetricAssembly();

    const slope = 0.1;
    const hw = 3.5;
    const cutAreaAt = (d: number): number => {
      if (d >= slope * hw) return 2 * hw * d;
      if (d <= -slope * hw) return 0;
      return (d + slope * hw) ** 2 / (2 * slope);
    };
    const fillAreaAt = (d: number): number => cutAreaAt(-d);
    const refCut = simpson((x) => cutAreaAt(1 - 0.02 * x), 0, 100, 20000);
    const refFill = simpson((x) => fillAreaAt(1 - 0.02 * x), 0, 100, 20000);
    expect(Math.abs(refCut - P.varyingSectionArea.referenceCutVolume)).toBeLessThanOrEqual(1e-6);
    expect(Math.abs(refFill - P.varyingSectionArea.referenceFillVolume)).toBeLessThanOrEqual(1e-6);

    for (let i = 0; i < P.varyingSectionArea.intervals.length; i++) {
      const interval = P.varyingSectionArea.intervals[i];
      const tolerance = P.varyingSectionArea.tolerances[i];
      const corridor = createCorridor('vsa', 'Varying section corridor', {
        alignmentId: a.id,
        profileId: profile.id,
        existingSurfaceId: surface.id,
        assemblyId: assembly.id,
        stationInterval: interval,
        startStation: 0,
        endStation: 100,
      });
      const generated = generateCorridor(corridor, a, profile, surface, assembly);
      expect(generated.status).not.toBe('error');
      const cut = generated.earthwork!.cutVolume!;
      const fill = generated.earthwork!.fillVolume!;
      logValue(`varyingSectionArea interval ${interval} cut`, cut, refCut, tolerance);
      logValue(`varyingSectionArea interval ${interval} fill`, fill, refFill, tolerance);
      expect(Math.abs(cut - refCut)).toBeLessThanOrEqual(tolerance);
      expect(Math.abs(fill - refFill)).toBeLessThanOrEqual(tolerance);
    }
  });

  it('spiral alignment over non-flat terrain has measured residual error at several station intervals', () => {
    const spiral = spiralEntity('sp', { x: 0, y: 0 }, 0, 120, 0, 0.01);
    const a = createAlignment('spiral', 'Spiral', [spiral]);
    expect(a.validation.ok, a.validation.errors.join(' ')).toBe(true);
    const length = alignmentLength(a);
    expect(length).toBeCloseTo(120, 9);
    const profile = flatProfile(a, 0);
    const surface = gridSurface((x, y) => 5 + 0.01 * x + 0.015 * y, -20, 160, -50, 100, 5);
    const assembly = symmetricAssembly();

    // Independent clothoid geometry. Heading theta(u) = k0*u + (k1-k0)*u^2/(2*L).
    // Swap the order of integration: integral_0^L x(s) ds = integral_0^L (L-u) cos(theta(u)) du.
    const Lspiral = 120;
    const theta = (u: number): number => (0.01 * u * u) / (2 * Lspiral);
    const reference = 7 * (
      5 * Lspiral +
      0.01 * simpson((u) => (Lspiral - u) * Math.cos(theta(u)), 0, Lspiral, 4800) +
      0.015 * simpson((u) => (Lspiral - u) * Math.sin(theta(u)), 0, Lspiral, 4800)
    );
    expect(Math.abs(reference - P.spiralResidual.referenceCutVolume)).toBeLessThanOrEqual(1e-6);

    for (let i = 0; i < P.spiralResidual.intervals.length; i++) {
      const interval = P.spiralResidual.intervals[i];
      const tolerance = P.spiralResidual.tolerances[i];
      const corridor = createCorridor('sp-res', 'Spiral terrain corridor', {
        alignmentId: a.id,
        profileId: profile.id,
        existingSurfaceId: surface.id,
        assemblyId: assembly.id,
        stationInterval: interval,
        startStation: 0,
        endStation: length,
      });
      const generated = generateCorridor(corridor, a, profile, surface, assembly);
      expect(generated.status).not.toBe('error');
      const cut = generated.earthwork!.cutVolume!;
      logValue(`spiralResidual interval ${interval} cut`, cut, reference, tolerance);
      expect(Math.abs(cut - reference)).toBeLessThanOrEqual(tolerance);
    }

    const asym = createRoadAssembly('asm-spa', 'Spiral asymmetric', {
      lanes: [
        { id: 'L', side: 'left', width: 3.5, crossfall: null },
        { id: 'R', side: 'right', width: 5.25, crossfall: null },
      ],
      pavementLayers: [{ id: 'base', name: 'Base', thickness: 0.15 }],
      crownCrossfall: 0,
    });
    const areaCorridor = createCorridor('sp-area', 'Spiral area corridor', {
      alignmentId: a.id,
      profileId: profile.id,
      existingSurfaceId: surface.id,
      assemblyId: asym.id,
      stationInterval: 30,
      startStation: 0,
      endStation: length,
    });
    const areaGenerated = generateCorridor(areaCorridor, a, profile, surface, asym);
    expect(areaGenerated.status).not.toBe('error');
    const actualArea = areaGenerated.quantities!.pavementPlanArea!;
    logValue('spiral plan area', actualArea, P.spiralPlanArea.expectedPlanArea, P.spiralPlanArea.tolerance);
    expect(Math.abs(actualArea - P.spiralPlanArea.expectedPlanArea)).toBeLessThanOrEqual(P.spiralPlanArea.tolerance);
  });

  it('nonlinear width tapers run through corridor generation and approach the plan-area reference', () => {
    const a = quarterAlignment();
    const length = 100 + (Math.PI * 50) / 2;
    const leftAt = (s: number): number => 3.5 + 0.4 * Math.sin((Math.PI * s) / length);
    const rightAt = (s: number): number => 5.25 + 0.75 * Math.cos((Math.PI * s) / length);
    const reference = simpson((s) => {
      const left = leftAt(s);
      const right = rightAt(s);
      const kappa = s < 100 ? 0 : 1 / 50;
      const aOff = -right;
      const bOff = left;
      return (bOff - aOff) - (kappa * (bOff * bOff - aOff * aOff)) / 2;
    }, 0, length, 200000);
    expect(Math.abs(reference - P.nonlinearWidth.referencePlanArea)).toBeLessThanOrEqual(1e-6);

    const profile = flatProfile(a, 0);
    const surface = gridSurface(() => 1, -20, 180, -20, 80, 10);
    for (let i = 0; i < P.nonlinearWidth.taperSpacings.length; i++) {
      const spacing = P.nonlinearWidth.taperSpacings[i];
      const tolerance = P.nonlinearWidth.tolerances[i];
      const tapers: AssemblyWidthTaper[] = [];
      for (let s = 0; s < length - 1e-9; s += spacing) {
        tapers.push({ station: s, leftHalfWidth: leftAt(s), rightHalfWidth: rightAt(s) });
      }
      tapers.push({ station: length, leftHalfWidth: leftAt(length), rightHalfWidth: rightAt(length) });

      const assembly = createRoadAssembly(`asm-nlw-${spacing}`, 'Nonlinear taper', {
        lanes: [
          { id: 'L', side: 'left', width: 3.5, crossfall: null },
          { id: 'R', side: 'right', width: 5.25, crossfall: null },
        ],
        pavementLayers: [{ id: 'base', name: 'Base', thickness: 0.15 }],
        widthTapers: tapers,
        crownCrossfall: 0,
      });
      expect(assembly.validation.ok, assembly.validation.errors.join(' ')).toBe(true);
      const corridor = createCorridor(`nlw-${spacing}`, 'Nonlinear taper corridor', {
        alignmentId: a.id,
        profileId: profile.id,
        existingSurfaceId: surface.id,
        assemblyId: assembly.id,
        stationInterval: 20,
        startStation: 0,
        endStation: length,
      });
      const generated = generateCorridor(corridor, a, profile, surface, assembly);
      expect(generated.status).not.toBe('error');
      expect(generated.quantities!.pavementAreaMethod).toBe('analytic-curvature-integration');

      // Taper stations are critical stations, so sections and edge geometry use the taper width.
      const taperPoint = tapers[Math.min(1, tapers.length - 2)];
      const taperStation = taperPoint.station;
      const secIndex = generated.sections.findIndex((sec) => Math.abs(sec.station - taperStation) < 1e-9);
      expect(secIndex).toBeGreaterThanOrEqual(0);
      expect(generated.sections[secIndex].leftHalfWidth).toBeCloseTo(taperPoint.leftHalfWidth, 9);
      expect(generated.sections[secIndex].rightHalfWidth).toBeCloseTo(taperPoint.rightHalfWidth, 9);
      // The first taper after station 0 lies on the straight tangent heading +x from (0, 0).
      // Positive offset is to the left (+y); right is -y.
      expect(generated.geometry!.leftEdge[secIndex].x).toBeCloseTo(taperStation, 9);
      expect(generated.geometry!.leftEdge[secIndex].y).toBeCloseTo(taperPoint.leftHalfWidth, 9);
      expect(generated.geometry!.rightEdge[secIndex].x).toBeCloseTo(taperStation, 9);
      expect(generated.geometry!.rightEdge[secIndex].y).toBeCloseTo(-taperPoint.rightHalfWidth, 9);

      const area = generated.quantities!.pavementPlanArea!;
      logValue(`nonlinearWidth taper spacing ${spacing} plan area`, area, reference, tolerance);
      expect(Math.abs(area - reference)).toBeLessThanOrEqual(tolerance);
    }

    const bad = createRoadAssembly('asm-bad-taper', 'Bad taper', {
      widthTapers: [{ station: 0, leftHalfWidth: 0, rightHalfWidth: 3 }],
    });
    expect(bad.validation.ok).toBe(false);
  });
});

describe('Phase D benchmark — non-flat terrain, intervals, cut-to-fill and unit mismatches', () => {
  it('non-flat terrain and varying station intervals agree with independent integration', () => {
    const a = straightAlignment(100);
    const profile = flatProfile(a, 9);
    const surface = gridSurface((x) => 12 - 0.06 * x, 0, 100, -10, 10, 5);
    for (const interval of P.crossSectionIntervals.intervals) {
      const assembly = symmetricAssembly();
      const corridor = createCorridor('nf', 'Non-flat terrain corridor', {
        alignmentId: a.id,
        profileId: profile.id,
        existingSurfaceId: surface.id,
        assemblyId: assembly.id,
        stationInterval: interval,
        startStation: 0,
        endStation: 100,
      });
      const generated = generateCorridor(corridor, a, profile, surface, assembly);
      expect(generated.status).not.toBe('error');
      const cut = generated.earthwork!.cutVolume!;
      const fill = generated.earthwork!.fillVolume!;
      logValue(`nonFlatTerrain interval ${interval} cut`, cut, P.nonFlatTerrain.expectedCutVolume, P.crossSectionIntervals.tolerance);
      logValue(`nonFlatTerrain interval ${interval} fill`, fill, P.nonFlatTerrain.expectedFillVolume, P.crossSectionIntervals.tolerance);
      expect(Math.abs(cut - P.nonFlatTerrain.expectedCutVolume)).toBeLessThanOrEqual(P.crossSectionIntervals.tolerance);
      expect(Math.abs(fill - P.nonFlatTerrain.expectedFillVolume)).toBeLessThanOrEqual(P.crossSectionIntervals.tolerance);
      logValue(`nonFlatTerrain interval ${interval} plan area`, generated.quantities!.pavementPlanArea!, P.crossSectionIntervals.expectedPavementPlanArea, P.crossSectionIntervals.tolerance);
      expect(Math.abs(generated.quantities!.pavementPlanArea! - P.crossSectionIntervals.expectedPavementPlanArea)).toBeLessThanOrEqual(P.crossSectionIntervals.tolerance);
    }
  });

  it('cut-to-fill transition is exact for different station intervals', () => {
    const a = straightAlignment(100);
    const profile = flatProfile(a, 0);
    const surface = gridSurface((x) => 2 - 0.04 * x, 0, 100, -10, 10, 5);
    for (const interval of P.cutFillTransition.intervals) {
      const assembly = symmetricAssembly();
      const corridor = createCorridor('cf', 'Transition corridor', {
        alignmentId: a.id,
        profileId: profile.id,
        existingSurfaceId: surface.id,
        assemblyId: assembly.id,
        stationInterval: interval,
        startStation: 0,
        endStation: 100,
      });
      const generated = generateCorridor(corridor, a, profile, surface, assembly);
      logValue(`cutFillTransition interval ${interval} cut`, generated.earthwork!.cutVolume!, P.cutFillTransition.expectedCutVolume, P.cutFillTransition.tolerance);
      logValue(`cutFillTransition interval ${interval} fill`, generated.earthwork!.fillVolume!, P.cutFillTransition.expectedFillVolume, P.cutFillTransition.tolerance);
      expect(Math.abs(generated.earthwork!.cutVolume! - P.cutFillTransition.expectedCutVolume)).toBeLessThanOrEqual(P.cutFillTransition.tolerance);
      expect(Math.abs(generated.earthwork!.fillVolume! - P.cutFillTransition.expectedFillVolume)).toBeLessThanOrEqual(P.cutFillTransition.tolerance);
    }
  });

  it('converts a profile in feet to alignment metres explicitly and records the conversion', () => {
    const a = straightAlignment(100);
    const profile = createVerticalProfile('p-ft', 'Profile in feet', a.id, 'ft');
    // 100 m = 328.0839895 ft; road elevation 20 ft = 6.096 m.
    profile.grades.push(createGradeSegment('g1', 0, 20, 100 / 0.3048, 0));
    const surface = gridSurface(() => 5, 0, 100, -10, 10, 5);
    const assembly = symmetricAssembly();
    const corridor = createCorridor('u1', 'Foot profile corridor', {
      alignmentId: a.id,
      profileId: profile.id,
      existingSurfaceId: surface.id,
      assemblyId: assembly.id,
      stationInterval: 25,
    });
    const generated = generateCorridor(corridor, a, profile, surface, assembly);
    expect(generated.status).not.toBe('error');
    expect(generated.validation.warnings.some((w) => /Profile units "ft" were converted/.test(w))).toBe(true);
    expect(generated.sections[0].centerlineElevation).toBeCloseTo(P.unitMismatchProfileFt.expectedRoadElevationM, 9);
    logValue('unitMismatchProfileFt fill', generated.earthwork!.fillVolume!, P.unitMismatchProfileFt.expectedFillVolume, P.unitMismatchProfileFt.tolerance);
    expect(Math.abs(generated.earthwork!.fillVolume! - P.unitMismatchProfileFt.expectedFillVolume)).toBeLessThanOrEqual(P.unitMismatchProfileFt.tolerance);
  });

  it('converts a surface in feet to alignment metres explicitly and records the conversion', () => {
    const a = straightAlignment(100);
    const profile = flatProfile(a, 0);
    // Terrain flat at 20 ft = 6.096 m; grid coordinates in feet covering 0..100 m.
    const surface = gridSurface(() => 20, 0, 350, -50, 50, 25, { name: 'Terrain ft', units: 'ft' });
    const assembly = symmetricAssembly();
    const corridor = createCorridor('u2', 'Foot surface corridor', {
      alignmentId: a.id,
      profileId: profile.id,
      existingSurfaceId: surface.id,
      assemblyId: assembly.id,
      stationInterval: 25,
    });
    const generated = generateCorridor(corridor, a, profile, surface, assembly);
    expect(generated.status).not.toBe('error');
    expect(generated.validation.warnings.some((w) => /Surface units "ft" were converted/.test(w))).toBe(true);
    logValue('unitMismatchSurfaceFt cut', generated.earthwork!.cutVolume!, P.unitMismatchSurfaceFt.expectedCutVolume, P.unitMismatchSurfaceFt.tolerance);
    expect(Math.abs(generated.earthwork!.cutVolume! - P.unitMismatchSurfaceFt.expectedCutVolume)).toBeLessThanOrEqual(P.unitMismatchSurfaceFt.tolerance);
  });

  it('blocks corridor calculations for geographic CRS and mismatched projected CRS', () => {
    const a = straightAlignment(100);
    const profile = flatProfile(a, 0);
    const surface = gridSurface(() => 1, 0, 100, -10, 10, 5);
    const assembly = symmetricAssembly();

    const geoAlignment = { ...a, crs: 'EPSG:4326' };
    const cGeo = createCorridor('geo', 'Geographic corridor', {
      alignmentId: a.id,
      profileId: profile.id,
      existingSurfaceId: surface.id,
      assemblyId: assembly.id,
      stationInterval: 25,
    });
    const gGeo = generateCorridor(cGeo, geoAlignment, profile, surface, assembly);
    expect(gGeo.status).toBe(P.crsMismatch.expectedStatus);
    expect(gGeo.validation.errors.some((e) => /geographic \(degrees\)/i.test(e))).toBe(true);
    expect(gGeo.earthwork).toBeNull();
    expect(gGeo.quantities).toBeNull();

    const crsSurface = surface;
    const cMismatch = createCorridor('mm', 'CRS mismatch corridor', {
      alignmentId: a.id,
      profileId: profile.id,
      existingSurfaceId: surface.id,
      assemblyId: assembly.id,
      stationInterval: 25,
    });
    const gMismatch = generateCorridor(cMismatch, { ...a, crs: 'EPSG:32637' }, profile, { ...crsSurface, crs: 'EPSG:32638' }, assembly);
    expect(gMismatch.status).toBe(P.crsMismatch.expectedStatus);
    expect(gMismatch.validation.errors.some((e) => /Alignment CRS EPSG:32637 differs from surface CRS EPSG:32638/.test(e))).toBe(true);
  });
});

describe('Phase D data integrity — authoritative corridor quantities and BOQ reconciliation', () => {
  it('BOQ values equal the corridor authoritative quantities and disclose staleness', () => {
    const a0 = straightAlignment();
    const profile0 = flatProfile(a0, 0, 200);
    const { doc, corridor } = buildRoadDoc({ alignment: a0, profile: profile0, surface: gridSurface((_x, y) => 2 + 0.05 * y, 0, 140, -10, 10, 5) });
    const generated = generateBoqWithReport(doc);
    expect(generated.warnings).toEqual([]);
    const items = generated.items;
    doc.setBoq(items);
    const cut = items.find((i) => i.code === 'EW-CUT')!;
    const pv = items.find((i) => i.code === 'PV-BASE')!;
    const cl = items.find((i) => i.code === 'CL-LENGTH')!;
    expect(cut.quantity).toBeCloseTo(corridor.earthwork!.cutVolume!, 9);
    expect(pv.quantity).toBeCloseTo(corridor.quantities!.layers[0].volume, 9);
    expect(cl.quantity).toBeCloseTo(corridor.quantities!.centerlineLength!, 9);
    expect(reconcileBoq(doc, items).ok).toBe(true);
    expect(doc.isBoqStale()).toBe(false);

    // Edit alignment: corridor becomes stale and its quantities are not presented as current.
    doc.updateAlignment('s', (a) => ({
      ...a,
      entities: [tangentEntity('t1', { x: 0, y: 5 }, { x: 120, y: 5 })],
    }));
    expect(isCorridorStale(doc.getCorridor('cor1')!, doc.getAlignment('s')!, doc.getProfile('p')!, doc.getSurface(doc.getCorridor('cor1')!.existingSurfaceId!)!, doc.getAssembly('asm')!)).toBe(true);
    expect(doc.isBoqStale()).toBe(true);
    const stale = generateBoqWithReport(doc);
    expect(stale.items.some((i) => i.source.startsWith('corridor:'))).toBe(false);
    expect(stale.skippedCorridors).toEqual(['cor1']);
    expect(stale.warnings.some((w) => /is stale/.test(w))).toBe(true);
    expect(reconcileBoq(doc, items).ok).toBe(false);

    // Regenerate the corridor only: the old BOQ must still be flagged stale (was a defect).
    regenerateFromDoc(doc);
    expect(doc.isBoqStale()).toBe(true);
    const rec = reconcileBoq(doc, items);
    expect(rec.ok).toBe(false);
    expect(rec.warnings.some((w) => /differs from corridor/.test(w))).toBe(true);

    // Reports disclose the discrepancy instead of presenting inconsistent values silently.
    const json = JSON.parse(serializeBoqJson(items, doc.state.name, undefined, rec.warnings));
    expect(json.warnings.some((w: string) => /differs from corridor/.test(w))).toBe(true);
    expect(serializeBoqCsv(items, rec.warnings)).toContain('# WARNING:');
    expect(buildBoqPrintHtml(items, doc.state.name, rec.warnings)).toContain('Discrepancies and warnings');

    // Regenerate BOQ: current and reconciled.
    const fresh = generateBoqWithReport(doc);
    doc.setBoq(fresh.items);
    expect(fresh.warnings).toEqual([]);
    expect(doc.isBoqStale()).toBe(false);
    expect(reconcileBoq(doc, doc.state.boq).ok).toBe(true);
    expect(doc.state.boq.find((i) => i.code === 'EW-CUT')!.quantity).toBeCloseTo(doc.getCorridor('cor1')!.earthwork!.cutVolume!, 9);
  });

  it('profile, assembly and terrain edits invalidate stale quantities until corridor and BOQ are regenerated', () => {
    const { doc } = buildRoadDoc({ surface: gridSurface(() => 2, 0, 100, -10, 10, 5) });
    doc.setBoq(generateBoq(doc));
    const initialCut = doc.getCorridor('cor1')!.earthwork!.cutVolume!;
    const initialPv = doc.getCorridor('cor1')!.quantities!.layers[0].volume;

    // Profile edit.
    doc.updateProfile('p', (p) => ({
      ...p,
      grades: [createGradeSegment('g1', 0, 1, 100, 0)],
    }));
    expect(doc.isBoqStale()).toBe(true);
    expect(generateBoqWithReport(doc).items.some((i) => i.source.startsWith('corridor:'))).toBe(false);
    let c = regenerateFromDoc(doc);
    expect(c.earthwork!.cutVolume!).toBeCloseTo(initialCut / 2, 6);
    expect(doc.isBoqStale()).toBe(true);
    doc.setBoq(generateBoq(doc));
    expect(doc.isBoqStale()).toBe(false);

    // Assembly layer edit.
    doc.updateAssembly('asm', (a) => ({
      ...a,
      pavementLayers: [{ id: 'base', name: 'Base', thickness: 0.30 }],
    }));
    expect(doc.isBoqStale()).toBe(true);
    c = regenerateFromDoc(doc);
    expect(c.quantities!.layers[0].volume).toBeCloseTo(initialPv * 2, 6);
    expect(doc.isBoqStale()).toBe(true);
    doc.setBoq(generateBoq(doc));
    expect(doc.state.boq.find((i) => i.code === 'PV-BASE')!.quantity).toBeCloseTo(initialPv * 2, 6);

    // Terrain edit.
    const oldSurface = doc.getSurface(doc.getCorridor('cor1')!.existingSurfaceId!)!;
    const newSurface = gridSurface(() => 3, 0, 100, -10, 10, 5);
    newSurface.id = oldSurface.id;
    newSurface.name = oldSurface.name;
    doc.removeSurface(oldSurface.id);
    doc.addSurface(newSurface);
    expect(doc.isBoqStale()).toBe(true);
    c = regenerateFromDoc(doc);
    expect(c.earthwork!.cutVolume!).toBeCloseTo(700 * 2, 6);
    expect(doc.isBoqStale()).toBe(true);
    doc.setBoq(generateBoq(doc));
    expect(doc.isBoqStale()).toBe(false);
  });

  it('quantities survive native save/reopen and BOQ export remains consistent', () => {
    const { doc } = buildRoadDoc({ alignment: quarterAlignment(), surface: gridSurface(() => 1, -20, 180, -20, 80, 10) });
    doc.setBoq(generateBoq(doc));
    const raw = serializeDocument(doc);
    const parsed = parseNativeJson(JSON.stringify(raw));
    expect(parsed.warnings).toEqual([]);
    const loaded = parsed.doc;
    const c = loaded.getCorridor('cor1')!;
    expect(c.quantities).not.toBeNull();
    expect(c.quantities!.pavementAreaMethod).toBe('analytic-curvature-integration');
    expect(c.quantities!.pavementPlanArea).toBeCloseTo(doc.getCorridor('cor1')!.quantities!.pavementPlanArea!, 9);
    expect(c.quantities!.centerlineLength).toBeCloseTo(doc.getCorridor('cor1')!.quantities!.centerlineLength!, 9);
    expect(loaded.state.boq).toHaveLength(doc.state.boq.length);
    expect(loaded.isBoqStale()).toBe(false);
    const csv = serializeBoqCsv(loaded.state.boq);
    const json = JSON.parse(serializeBoqJson(loaded.state.boq, loaded.state.name));
    expect(json.items.find((i: any) => i.code === 'PV-BASE').quantity).toBeCloseTo(c.quantities!.layers[0].volume, 9);
    expect(csv).toContain('PV-BASE');
  });

  it('width tapers survive native save/reopen, unit changes and trigger staleness on edit', () => {
    const a = quarterAlignment();
    const length = alignmentLength(a);
    const tapered = createRoadAssembly('asm', 'Tapered', {
      lanes: [
        { id: 'L', side: 'left', width: 3.5, crossfall: null },
        { id: 'R', side: 'right', width: 5.25, crossfall: null },
      ],
      pavementLayers: [{ id: 'base', name: 'Base', thickness: 0.15 }],
      widthTapers: [
        { station: 0, leftHalfWidth: 3.5, rightHalfWidth: 5.25 },
        { station: length, leftHalfWidth: 4, rightHalfWidth: 6 },
      ],
      crownCrossfall: 0,
    });
    const { doc } = buildRoadDoc({ alignment: a, surface: gridSurface(() => 1, -20, 180, -20, 80, 10), assembly: tapered, crs: null });
    doc.setBoq(generateBoq(doc));
    const before = doc.getCorridor('cor1')!;
    expect(before.sections[0].leftHalfWidth).toBeCloseTo(3.5, 9);
    expect(before.sections[before.sections.length - 1].leftHalfWidth).toBeCloseTo(4, 9);

    const loaded = parseNativeJson(JSON.stringify(serializeDocument(doc))).doc;
    expect(loaded.getAssembly('asm')!.widthTapers).toHaveLength(2);
    expect(loaded.getCorridor('cor1')!.quantities!.pavementPlanArea!).toBeCloseTo(before.quantities!.pavementPlanArea!, 9);
    expect(loaded.isBoqStale()).toBe(false);

    doc.updateAssembly('asm', (asm) => ({
      ...asm,
      widthTapers: [
        { station: 0, leftHalfWidth: 3.5, rightHalfWidth: 5.25 },
        { station: length, leftHalfWidth: 5, rightHalfWidth: 7 },
      ],
    }));
    expect(doc.isBoqStale()).toBe(true);
    const regenerated = regenerateFromDoc(doc);
    expect(regenerated.status).not.toBe('error');
    expect(regenerated.quantities!.pavementPlanArea!).toBeGreaterThan(before.quantities!.pavementPlanArea!);
    doc.setBoq(generateBoq(doc));
    expect(doc.isBoqStale()).toBe(false);

    doc.setUnits('km');
    const scaled = doc.getAssembly('asm')!;
    expect(scaled.widthTapers[0].leftHalfWidth).toBeCloseTo(0.0035, 12);
    expect(scaled.widthTapers[1].leftHalfWidth).toBeCloseTo(0.005, 12);
    expect(scaled.widthTapers[1].station).toBeCloseTo(length / 1000, 12);
  });

  it('setUnits rescales corridor quantities and makes the saved BOQ stale until regenerated', () => {
    const { doc } = buildRoadDoc({ alignment: quarterAlignment(), surface: gridSurface(() => 1, -20, 180, -20, 80, 10), crs: null });
    doc.setBoq(generateBoq(doc));
    const before = doc.getCorridor('cor1')!;
    const cut = before.earthwork!.cutVolume!;
    const area = before.quantities!.pavementPlanArea!;
    const layerVol = before.quantities!.layers[0].volume;
    doc.setUnits('km');
    const after = doc.getCorridor('cor1')!;
    expect(after.earthwork!.cutVolume!).toBeCloseTo(cut * 1e-9, 12);
    expect(after.quantities!.pavementPlanArea!).toBeCloseTo(area * 1e-6, 12);
    expect(after.quantities!.layers[0].volume).toBeCloseTo(layerVol * 1e-9, 12);
    expect(doc.isBoqStale()).toBe(true);
    doc.setBoq(generateBoq(doc));
    expect(doc.isBoqStale()).toBe(false);
    const pv = doc.state.boq.find((i) => i.code === 'PV-BASE')!;
    expect(pv.unit).toBe('km3');
    expect(pv.quantity).toBeCloseTo(layerVol * 1e-9, 12);
  });
});

describe('Phase D CRS integrity — dependent engineering objects and reprojection', () => {
  it('reprojects entities, alignments, surfaces and regenerates corridors consistently', () => {
    const alignment = createAlignment(
      'a',
      'UTM road',
      [tangentEntity('t1', { x: 830000, y: 994852 }, { x: 830100, y: 994852 })],
      { crs: 'EPSG:32637', units: 'm' },
    );
    const profile = flatProfile(alignment, 5);
    const surface = gridSurface(() => 0, 829950, 830150, 994802, 994902, 50, { name: 'UTM terrain', crs: 'EPSG:32637', autoBoundary: true });
    const assembly = symmetricAssembly();
    const doc = new DrawingDocument({ name: 'UTM road', units: 'm', crs: 'EPSG:32637' });
    doc.addAlignment(alignment);
    doc.addProfile(profile);
    doc.addSurface(surface);
    doc.addAssembly(assembly);
    const corridor = createCorridor('cor1', 'Main corridor', {
      alignmentId: 'a',
      profileId: 'p',
      existingSurfaceId: surface.id,
      assemblyId: 'asm',
      stationInterval: 25,
    });
    doc.addCorridor(corridor);
    doc.updateCorridor('cor1', () => generateCorridor(doc.getCorridor('cor1')!, doc.getAlignment('a')!, doc.getProfile('p')!, doc.getSurface(surface.id)!, doc.getAssembly('asm')!));
    doc.setBoq(generateBoq(doc));

    const oldBoundary = doc.getSurface(surface.id)!.boundary!.vertices[0];
    const res = doc.reproject('EPSG:32638');
    expect(res.ok, res.error).toBe(true);
    expect(doc.state.crs).toBe('EPSG:32638');
    expect(doc.state.units).toBe('m');

    // Entity and alignment coordinates were transformed.
    const a2 = doc.getAlignment('a')!;
    expect(a2.crs).toBe('EPSG:32638');
    const t1 = a2.entities[0] as { start: { x: number; y: number } };
    const expectedStart = transformPoint({ x: 830000, y: 994852 }, 'EPSG:32637', 'EPSG:32638');
    expect(t1.start.x).toBeCloseTo(expectedStart.x, 6);
    expect(t1.start.y).toBeCloseTo(expectedStart.y, 6);

    // Surface points and boundary were transformed.
    const s2 = doc.getSurface(surface.id)!;
    expect(s2.crs).toBe('EPSG:32638');
    const expectedBoundary = transformPoint(oldBoundary, 'EPSG:32637', 'EPSG:32638');
    expect(s2.boundary!.vertices[0].x).toBeCloseTo(expectedBoundary.x, 6);
    expect(s2.boundary!.vertices[0].y).toBeCloseTo(expectedBoundary.y, 6);

    // Corridor was regenerated from the transformed design and is not stale.
    const c2 = doc.getCorridor('cor1')!;
    expect(c2.status).not.toBe('error');
    expect(c2.quantities).not.toBeNull();
    expect(c2.quantities!.pavementPlanArea).toBeGreaterThan(0);
    expect(isCorridorStale(c2, a2, doc.getProfile('p')!, s2, doc.getAssembly('asm')!)).toBe(false);
    // Saved BOQ came from the old projection: it is stale and disclosed.
    expect(doc.isBoqStale()).toBe(true);
    const rec = reconcileBoq(doc, doc.state.boq);
    expect(rec.ok).toBe(false);
    // Regenerated BOQ reconciles.
    doc.setBoq(generateBoq(doc));
    expect(doc.isBoqStale()).toBe(false);
    expect(reconcileBoq(doc, doc.state.boq).ok).toBe(true);
  });

  it('blocks setUnits when the CRS is geographic and keeps degree coordinates unchanged', () => {
    const doc = new DrawingDocument({ name: 'geo', units: 'm', crs: 'EPSG:4326' });
    doc.addEntity({ kind: 'point', x: 38.74, y: 9.03 });
    expect(() => doc.setUnits('ft')).toThrow(/geographic \(degrees\)/i);
    expect(doc.state.units).toBe('m');
    const g = doc.entityList()[0].geometry as { x: number; y: number };
    expect(g.x).toBe(38.74);
    expect(g.y).toBe(9.03);
  });

  it('blocks setUnits that would make coordinates incompatible with a metre CRS', () => {
    const doc = new DrawingDocument({ name: 'utm', units: 'm', crs: 'EPSG:32637' });
    doc.addEntity({ kind: 'point', x: 500000, y: 994852 });
    expect(() => doc.setUnits('km')).toThrow(/uses metre coordinates/i);
    expect(doc.state.units).toBe('m');
    const g = doc.entityList()[0].geometry as { x: number; y: number };
    expect(g.x).toBe(500000);
    expect(g.y).toBe(994852);
  });
});
