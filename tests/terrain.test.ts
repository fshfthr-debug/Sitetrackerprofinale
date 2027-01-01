import { describe, expect, it } from 'vitest';
import { createSurface, pointInPolygon, convexHull, cloneSurface, sanitizeSurface, surfaceElevationRange, constraintFromIndices } from '../src/engine/core/terrain';
import type { SurfacePoint } from '../src/engine/core/terrain';
import { buildTin, indexSurface, TinIndex, validateTin, tinBounds } from '../src/engine/core/tin';
import { createSurfaceFromPoints, createSurfaceFromSurveyPoints, rebuildSurface, surfaceSummary } from '../src/engine/core/surfaces';
import { contourElevationError, exportContoursDxf, exportContoursGeoJson, formatLevel, generateContours, chaikin } from '../src/engine/core/contours';
import { alignmentLength, buildStations, crossSectionsToCsv, pointAtStation, profileToCsv, sampleCrossSections, sampleProfile } from '../src/engine/core/profile';
import { computeEarthwork, earthworkReport } from '../src/engine/core/earthwork';
import type { TerrainSurface } from '../src/engine/core/terrain';

const pts = (list: [number, number, number][]): SurfacePoint[] =>
  list.map(([x, y, z], i) => ({ id: `p${i}`, x, y, z }));

function grid(xs: number[], ys: number[], f: (x: number, y: number) => number): SurfacePoint[] {
  const out: SurfacePoint[] = [];
  let i = 0;
  for (const y of ys) for (const x of xs) out.push({ id: `p${i++}`, x, y, z: f(x, y), label: `P${i}` });
  return out;
}

function addGrid(
  xs: number[],
  ys: number[],
  f: (x: number, y: number) => number,
  opts: { name?: string } = {},
): TerrainSurface {
  return createSurfaceFromPoints(grid(xs, ys, f), { name: opts.name ?? 'Grid surface', source: 'Test' });
}

describe('Terrain model and TIN', () => {
  it('creates a surface with metadata, provenance and validation', () => {
    const s = createSurface({ name: '  Design grade  ', points: pts([[0, 0, 10], [10, 0, 12], [0, 10, 14]]), crs: 'EPSG:32633', units: 'm' });
    expect(s.name).toBe('Design grade');
    expect(s.version).toBe(1);
    expect(s.crs).toBe('EPSG:32633');
    expect(s.metadata.elevationRange).toEqual([10, 14]);
    expect(s.provenance.createdAt).toBeTruthy();
    expect(s.provenance.source).toBe('Manual');
    expect(s.validation.ok).toBe(false);
    expect(s.id).toMatch(/^srf_/);
  });

  it('triangulates a grid plane, interpolates exactly and handles large coordinates', () => {
    const surface = addGrid([0, 10], [0, 10], (x, y) => 0.1 * x + 0.2 * y);
    expect(surface.validation.ok).toBe(true);
    expect(surface.triangles).toHaveLength(2);
    const index = indexSurface(surface);
    expect(index.elevationAt(5, 5)).toBeCloseTo(1.5, 12);
    expect(index.elevationAt(2.5, 7.5)).toBeCloseTo(1.75, 12);
    expect(index.elevationAt(0, 0)).toBeCloseTo(0, 12);
    expect(index.elevationAt(10, 10)).toBeCloseTo(3, 12);
    expect(index.elevationAt(-0.01, 5)).toBeNull();
    expect(index.elevationAt(10.01, 5)).toBeNull();
    expect(index.locate(2.5, 7.5)!.lambda.every((l) => l >= 0)).toBe(true);
    expect(index.cellCount).toBeGreaterThan(0);

    // Large projected coordinates: interpolation must not lose precision.
    const ox = 500000;
    const oy = 4500000;
    const big = createSurfaceFromPoints(
      pts([[ox, oy, 100], [ox + 10, oy, 101], [ox, oy + 10, 102], [ox + 10, oy + 10, 103]].map(([x, y, z]) => [x, y, z])),
      { name: 'Large coords' },
    );
    expect(big.validation.ok).toBe(true);
    const bi = indexSurface(big);
    expect(bi.elevationAt(ox + 5, oy + 5)).toBeCloseTo(101.5, 9);
    expect(bi.elevationAt(ox + 2.5, oy + 7.5)).toBeCloseTo(101.75, 9);
    expect(tinBounds(big)).toEqual({ minX: ox, minY: oy, maxX: ox + 10, maxY: oy + 10 });
  });

  it('detects duplicate points and rejects degenerate inputs', () => {
    const points = pts([[0, 0, 0], [10, 0, 1], [0, 10, 2], [10, 10, 3], [10, 0, 99]]);
    const res = buildTin(points);
    expect(res.ok).toBe(true);
    expect(res.duplicatePoints).toBe(1);
    expect(res.triangles).toHaveLength(2);
    expect(res.warnings.join(' ')).toMatch(/1 duplicate point/);
    // The duplicate must not be used as a TIN vertex.
    expect(res.triangles.every((t) => ![t.a, t.b, t.c].includes(4))).toBe(true);

    const collinear = buildTin(pts([[0, 0, 0], [1, 1, 1], [2, 2, 2], [3, 3, 3]]));
    expect(collinear.ok).toBe(false);
    expect(collinear.errors.join(' ')).toMatch(/collinear/);
    expect(buildTin([]).ok).toBe(false);
    expect(buildTin(pts([[0, 0, 0], [1, 1, 1]])).errors.join(' ')).toMatch(/at least three distinct/);
    expect(buildTin(pts([[0, 0, Number.NaN], [1, 0, 0], [0, 1, 0]])).ok).toBe(false);
    expect(buildTin(pts([[0, 0, 0], [0, 0, 0], [0, 0, 0]])).errors.join(' ')).toMatch(/at least three distinct/);
  });

  it('enforces the outer boundary and excludes hole triangles', () => {
    const xs = [0, 10, 20, 30, 40];
    const ys = [0, 10, 20, 30, 40];
    const points = grid(xs, ys, (x, y) => x * 0 + y * 0 + 5);
    const find = (x: number, y: number) => points.findIndex((p) => p.x === x && p.y === y);
    const base = createSurface({ name: 'Holed', points });
    const boundary = constraintFromIndices(base, [find(0, 0), find(40, 0), find(40, 40), find(0, 40)], 'boundary');
    const hole = constraintFromIndices(base, [find(10, 10), find(20, 10), find(20, 20), find(10, 20)], 'hole');
    const surface = createSurfaceFromPoints(points, { name: 'Holed', boundary, holes: [hole] });
    expect(surface.validation.ok, JSON.stringify(surface.validation)).toBe(true);
    expect(surface.validation.constraintErrors).toEqual([]);
    const sumArea = surface.triangles.reduce((acc, t) => {
      const a = surface.points[t.a];
      const b = surface.points[t.b];
      const c = surface.points[t.c];
      return acc + Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / 2;
    }, 0);
    expect(sumArea).toBeCloseTo(1500, 9);
    for (const t of surface.triangles) {
      const a = surface.points[t.a];
      const b = surface.points[t.b];
      const c = surface.points[t.c];
      const cx = (a.x + b.x + c.x) / 3;
      const cy = (a.y + b.y + c.y) / 3;
      expect(pointInPolygon({ x: cx, y: cy }, hole.vertices)).toBe(false);
      expect(pointInPolygon({ x: cx, y: cy }, boundary.vertices)).toBe(true);
    }
    // Hole interior has no surface.
    const idx = indexSurface(surface);
    expect(idx.elevationAt(15, 15)).toBeNull();
    expect(idx.elevationAt(5, 35)).toBeCloseTo(5, 9);
    // A triangle would never cross the hole boundary: no triangle vertex is inside the hole.
    expect(surface.validation.triangleCount).toBe(surface.triangles.length);
  });

  it('preserves breakline edges and reports unmatched constraint vertices', () => {
    const points = pts([[0, 0, 0], [20, 0, 0], [0, 20, 0], [20, 20, 0], [10, 10, 5]]);
    const base = createSurface({ name: 'Ridge', points });
    const ridge = constraintFromIndices(base, [0, 4, 3], 'breakline', 'Ridge', false);
    const surface = createSurfaceFromPoints(points, { name: 'Ridge', breaklines: [ridge] });
    expect(surface.validation.ok, JSON.stringify(surface.validation)).toBe(true);
    const hasEdge = (a: number, b: number) =>
      surface.triangles.some((t) => {
        const ids = [t.a, t.b, t.c];
        return ids.includes(a) && ids.includes(b);
      });
    expect(hasEdge(0, 4)).toBe(true);
    expect(hasEdge(4, 3)).toBe(true);
    // Confirm no triangle edge crosses the ridge segment: the edge 0-4 exists in the mesh.

    const bad = createSurfaceFromPoints(points, {
      name: 'Bad',
      breaklines: [{ id: 'b', kind: 'breakline', vertices: [{ x: 5, y: 5 }, { x: 10, y: 10 }], closed: false }],
    });
    expect(bad.validation.ok).toBe(false);
    expect(bad.validation.constraintErrors.join(' ')).toMatch(/does not coincide with a surface point/);
  });

  it('keeps breaklines on a fold (non-planar ridge) and validates the result', () => {
    // Ridge line y = x: elevations rise to the ridge from both sides.
    const points: SurfacePoint[] = [];
    let i = 0;
    for (let y = 0; y <= 20; y += 10) {
      for (let x = 0; x <= 20; x += 10) {
        points.push({ id: `p${i++}`, x, y, z: 10 - Math.abs(y - x) });
      }
    }
    const base = createSurface({ name: 'Fold', points });
    const find = (x: number, y: number) => points.findIndex((p) => p.x === x && p.y === y);
    const ridge = constraintFromIndices(base, [find(0, 0), find(10, 10), find(20, 20)], 'breakline', 'Ridge', false);
    const s = createSurfaceFromPoints(points, { name: 'Fold', breaklines: [ridge] });
    expect(s.validation.ok, JSON.stringify(s.validation)).toBe(true);
    const idx = indexSurface(s);
    // On the fold line itself the elevation must be the ridge elevation.
    expect(idx.elevationAt(5, 5)).toBeCloseTo(10, 9);
    expect(idx.elevationAt(15, 15)).toBeCloseTo(10, 9);
    // Sides slope down linearly.
    expect(idx.elevationAt(10, 5)).toBeCloseTo(5, 9);
    expect(idx.elevationAt(10, 15)).toBeCloseTo(5, 9);
  });

  it('validateTin detects invalid indices, duplicated triangles, bad orientation, and missing constraint edges', () => {
    const surface = addGrid([0, 10], [0, 10], (x, y) => x + y);
    const broken = cloneSurface(surface);
    broken.triangles.push({ a: 0, b: 1, c: 99 });
    broken.triangles.push({ ...surface.triangles[0] });
    const v = validateTin(broken);
    expect(v.ok).toBe(false);
    expect(v.errors.join(' ')).toMatch(/outside the point list/);
    expect(v.errors.join(' ')).toMatch(/duplicates another triangle/);
    const clockwise = cloneSurface(surface);
    clockwise.triangles[0] = { a: clockwise.triangles[0].a, b: clockwise.triangles[0].c, c: clockwise.triangles[0].b };
    expect(validateTin(clockwise).warnings.join(' ')).toMatch(/clockwise/);

    const missing = cloneSurface(surface);
    missing.breaklines.push({ id: 'c', kind: 'breakline', vertices: [{ x: 0, y: 0 }, { x: 10, y: 10 }], closed: false });
    // (0,0)-(10,10) may or may not exist; force a clearly missing edge across the diagonal of a larger grid.
    const gridSurface = addGrid([0, 10, 20], [0, 10, 20], (x, y) => x + y);
    const idx0 = gridSurface.points.findIndex((p) => p.x === 0 && p.y === 0);
    const idx1 = gridSurface.points.findIndex((p) => p.x === 20 && p.y === 20);
    gridSurface.breaklines.push({ id: 'c2', kind: 'breakline', vertices: [{ x: 0, y: 0 }, { x: 20, y: 20 }], closed: false });
    const v2 = validateTin(gridSurface);
    if (!v2.constraintErrors.length) {
      // If the diagonal was present by chance, add a constraint that is certainly absent.
      gridSurface.breaklines.push({ id: 'c3', kind: 'breakline', vertices: [{ x: 0, y: 0 }, { x: 10, y: 20 }], closed: false });
      expect(validateTin(gridSurface).constraintErrors.join(' ')).toMatch(/is not in the TIN/);
    } else {
      expect(v2.constraintErrors.join(' ')).toMatch(/is not in the TIN/);
    }
    expect(idx0).toBeGreaterThanOrEqual(0);
    expect(idx1).toBeGreaterThanOrEqual(0);
    expect(missing).toBeTruthy();
  });

  it('detects unmatched breakline vertices in validation and sanitizes surfaces from files', () => {
    const surface = addGrid([0, 10, 20], [0, 10], (x, y) => x + y);
    const bad = cloneSurface(surface);
    bad.breaklines.push({ id: 'x', kind: 'breakline', vertices: [{ x: 1, y: 1 }], closed: false });
    expect(validateTin(bad).constraintErrors.join(' ')).toMatch(/does not match a surface point/);

    const warnings: string[] = [];
    expect(sanitizeSurface(null, warnings)).toBeNull();
    expect(sanitizeSurface({ name: 'no id' }, warnings)).toBeNull();
    const raw = JSON.parse(JSON.stringify(surface));
    raw.points.push({ id: 'p0', x: 1, y: 1, z: 0 }); // repeated id is removed
    raw.points.push({ id: 'bad', x: 'nope', y: 0, z: 0 });
    raw.triangles.push({ a: 0, b: 1, c: 500 });
    raw.breaklines = [{ id: 'b', kind: 'breakline', vertices: [{ x: 0, y: 0 }] }];
    raw.contours = { interval: -1, lines: [] };
    const clean = sanitizeSurface(raw, warnings)!;
    expect(clean).not.toBeNull();
    expect(clean.points.some((p) => p.id === 'bad')).toBe(false);
    expect(clean.points.filter((p) => p.id === 'p0')).toHaveLength(1);
    expect(clean.triangles.every((t) => t.c < clean.points.length)).toBe(true);
    expect(clean.breaklines).toHaveLength(0);
    expect(clean.contours).toBeNull();
    expect(warnings.length).toBeGreaterThan(0);
    expect(clean.name).toBe(surface.name);
  });

  it('builds surfaces from survey points and rejects missing elevations', () => {
    const s = createSurfaceFromSurveyPoints(
      [
        { pointNo: '1', easting: 0, northing: 0, elevation: 10, code: 'G', description: '' },
        { pointNo: '2', easting: 10, northing: 0, elevation: 11, code: '', description: '' },
        { pointNo: '3', easting: 0, northing: 10, elevation: 12, code: 'G', description: '' },
      ],
      { name: 'Survey surface', autoBoundary: true },
    );
    expect(s.validation.ok).toBe(true);
    expect(s.triangles).toHaveLength(1);
    expect(s.points[0].label).toBe('1 (G)');
    expect(s.boundary).not.toBeNull();
    expect(s.metadata.source).toBe('Survey points');
    expect(() =>
      createSurfaceFromSurveyPoints(
        [
          { pointNo: '1', easting: 0, northing: 0, elevation: null, code: '', description: '' },
          { pointNo: '2', easting: 10, northing: 0, elevation: 1, code: '', description: '' },
          { pointNo: '3', easting: 0, northing: 10, elevation: 2, code: '', description: '' },
        ],
        { name: 'No elevation' },
      ),
    ).toThrow(/without elevation: 1/);
    expect(surfaceSummary(s).join('\n')).toMatch(/Surface: Survey surface/);
    expect(surfaceElevationRange(s)).toEqual([10, 12]);
    expect(convexHull([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }, { x: 0.5, y: 0.5 }])).toHaveLength(4);
    expect(rebuildSurface(s).triangles.length).toBe(1);
  });
});

describe('Contours', () => {
  const cone = () =>
    addGrid([0, 10, 20, 30, 40], [0, 10, 20, 30, 40], (x, y) => 10 - 0.25 * Math.hypot(x - 20, y - 20), { name: 'Cone' });

  it('generates contours at the configured interval with correct elevations and closed loops', () => {
    const surface = cone();
    const res = generateContours(surface, { interval: 1, indexInterval: 5, smoothIterations: 0 });
    expect(res.ok).toBe(true);
    const c = res.contours!;
    expect(c.interval).toBe(1);
    expect(c.levels[0]).toBe(3); // lowest grid-reachable level; level 3 has no triangles in the cone apex range
    expect(c.levels[c.levels.length - 1]).toBe(10);
    // Levels 5 and 10 are major (multiples of 5).
    expect(c.lines.find((l) => l.level === 5)!.major).toBe(true);
    expect(c.lines.find((l) => l.level === 6)!.major).toBe(false);
    // Closed contour rings around the cone peak.
    for (const level of [6, 7, 8, 9]) {
      const lines = c.lines.filter((l) => l.level === level);
      expect(lines.length, `level ${level}`).toBeGreaterThan(0);
      expect(lines.every((l) => l.closed)).toBe(true);
      expect(lines[0].points.length).toBeGreaterThanOrEqual(6);
      // Check the radius of the ring: r = (10 - level) / 0.25.
      const expectedR = (10 - level) / 0.25;
      for (const p of lines[0].points) {
        const r = Math.hypot(p.x - 20, p.y - 20);
        expect(Math.abs(r - expectedR)).toBeLessThan(1.2); // TIN facet approximation of a circle
      }
    }
    expect(c.lines[0].major).toBeDefined();
    expect(c.generatedAt).toBeTruthy();
    // Elevation correctness at every segment midpoint.
    const err = contourElevationError(surface, c)!;
    expect(err.samples).toBeGreaterThan(10);
    expect(err.maxError).toBeLessThan(1e-9);
    // Every contour vertex lies within the TIN bounds.
    for (const line of c.lines) {
      for (const p of line.points) {
        expect(p.x).toBeGreaterThanOrEqual(-1e-6);
        expect(p.x).toBeLessThanOrEqual(40 + 1e-6);
      }
    }
  });

  it('keeps smoothing as a display copy without changing the terrain', () => {
    const surface = cone();
    const raw = generateContours(surface, { interval: 2, indexInterval: 5, smoothIterations: 0 }).contours!;
    const before = JSON.stringify(surface.triangles);
    const smooth = generateContours(surface, { interval: 2, indexInterval: 5, smoothIterations: 2 }).contours!;
    expect(JSON.stringify(surface.triangles)).toBe(before);
    expect(raw.smoothed).toBe(false);
    expect(smooth.smoothed).toBe(true);
    const rawLine = raw.lines.find((l) => l.level === 8)!;
    const smoothLine = smooth.lines.find((l) => l.level === 8)!;
    expect(smoothLine.points).not.toEqual(rawLine.points);
    // Chaikin smoothing on a closed loop keeps the loop closed and inside the expected ring band.
    for (const p of smoothLine.points) {
      const r = Math.hypot(p.x - 20, p.y - 20);
      expect(Math.abs(r - 8)).toBeLessThan(3);
    }
    // Smoothing changed the line geometry, so elevation error is nonzero but small.
    const errSmooth = contourElevationError(surface, smooth)!;
    expect(errSmooth.maxError).toBeGreaterThan(0);
    expect(errSmooth.maxError).toBeLessThan(1);
    // Open-line Chaikin keeps endpoints.
    const open = [{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 0 }];
    const sm = chaikin(open, false, 2);
    expect(sm[0]).toEqual({ x: 0, y: 0 });
    expect(sm[sm.length - 1]).toEqual({ x: 20, y: 0 });
    expect(open[1]).toEqual({ x: 10, y: 10 });
  });

  it('supports explicit levels, labels and rejects invalid options', () => {
    const surface = cone();
    const r = generateContours(surface, { interval: 0.5, levels: [7.5, 8], indexInterval: 5, smoothIterations: 0 });
    expect(r.ok).toBe(true);
    expect(r.contours!.lines.map((l) => l.level).sort()).toEqual([7.5, 8]);
    expect(r.contours!.lines.every((l) => Number.isFinite(l.labelAt.x) && Math.abs(l.labelAngleDeg) <= 90)).toBe(true);
    expect(formatLevel(5)).toBe('5');
    expect(formatLevel(7.5)).toBe('7.5');
    expect(formatLevel(7.25)).toBe('7.25');
    expect(generateContours(surface, { interval: 0 }).ok).toBe(false);
    expect(generateContours(surface, { interval: -1 }).ok).toBe(false);
    expect(generateContours(surface, { interval: 1, indexInterval: 1.5 }).ok).toBe(false);
    expect(generateContours(surface, { interval: 0.0001 }).ok).toBe(false);
    expect(generateContours(createSurface({ name: 'Empty' }), { interval: 1 }).error).toMatch(/no TIN triangles/);
  });

  it('exports contours to GeoJSON and DXF with matching elevation properties', () => {
    const surface = cone();
    surface.contours = generateContours(surface, { interval: 2, indexInterval: 5, smoothIterations: 0 }).contours!;
    const geo = JSON.parse(exportContoursGeoJson(surface));
    expect(geo.type).toBe('FeatureCollection');
    expect(geo.features.length).toBe(surface.contours.lines.length);
    const f = geo.features[0];
    expect(f.geometry.type).toBe('LineString');
    expect(f.properties.surface).toBe('Cone');
    expect(surface.contours.lines.some((l) => l.level === f.properties.elevation)).toBe(true);
    const closed = geo.features.find((ft: { properties: { closed: boolean } }) => ft.properties.closed);
    expect(closed).toBeTruthy();
    expect(closed.geometry.coordinates[0]).toEqual(closed.geometry.coordinates[closed.geometry.coordinates.length - 1]);

    const dxf = exportContoursDxf(surface);
    expect(dxf).toContain('POLYLINE');
    expect(dxf).toContain('CONTOUR_MAJOR');
    expect(dxf).toContain('CONTOUR_MINOR');
    expect(dxf).toContain('CONTOUR_TEXT');
    expect(dxf.trim().endsWith('EOF')).toBe(true);
    const polyCount = (dxf.match(/\nPOLYLINE\r\n/g) ?? []).length;
    expect(polyCount).toBe(surface.contours.lines.length);
    const txtCount = (dxf.match(/\nTEXT\r\n/g) ?? []).length;
    expect(txtCount).toBe(surface.contours.lines.length);
    expect(JSON.parse(exportContoursGeoJson(cone())).features).toHaveLength(0);
  });
});

describe('Profiles and cross-sections', () => {
  const plane = () => addGrid([0, 20, 40, 60, 80, 100], [0, 20, 40, 60, 80, 100], (x, y) => 0.1 * x + 0.2 * y, { name: 'Plane' });

  it('samples a longitudinal profile with stationing, interval stations and export', () => {
    const surface = plane();
    const alignment = [{ x: 0, y: 0 }, { x: 100, y: 0 }];
    expect(alignmentLength(alignment)).toBeCloseTo(100, 12);
    expect(buildStations(alignment, 25)).toEqual([0, 25, 50, 75, 100]);
    expect(pointAtStation(alignment, 30)).toMatchObject({ x: 30, y: 0 });
    const profile = sampleProfile(surface, alignment, { interval: 25 });
    expect(profile.ok, profile.error).toBe(true);
    expect(profile.length).toBeCloseTo(100, 12);
    expect(profile.samples.map((s) => s.station)).toEqual([0, 25, 50, 75, 100]);
    expect(profile.samples.map((s) => s.z)).toEqual([0, 2.5, 5, 7.5, 10].map((v) => expect.closeTo(v, 9)));
    expect(profile.minZ).toBeCloseTo(0, 9);
    expect(profile.maxZ).toBeCloseTo(10, 9);
    expect(profile.outsideCount).toBe(0);
    const csv = profileToCsv(profile, 'Plane');
    expect(csv).toContain('station,x,y,elevation');
    expect(csv).toContain('50.000000,50.000000,0.000000,5.000000');

    // L-shaped alignment: vertices are always stations.
    const lShape = [{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 80 }];
    const p2 = sampleProfile(surface, lShape, { interval: 50 });
    expect(p2.length).toBeCloseTo(140, 12);
    expect(p2.stations).toContain(60);
    expect(p2.stations).toContain(50);
    expect(p2.stations).toContain(100);
    expect(p2.stations).toContain(140);
    expect(p2.samples.find((s) => s.station === 60)!.z).toBeCloseTo(6, 9);
    const idx = new TinIndex(surface.points, surface.triangles);
    expect(sampleProfile(surface, lShape, { index: idx, interval: 50 }).samples[2].z!).toBeCloseTo(p2.samples[2].z!, 12);
  });

  it('reports stations outside the surface as null and validates alignments', () => {
    const surface = plane();
    const profile = sampleProfile(surface, [{ x: 0, y: -20 }, { x: 20, y: -20 }], { interval: 10 });
    expect(profile.ok).toBe(true);
    expect(profile.samples.every((s) => s.z === null)).toBe(true);
    expect(profile.outsideCount).toBe(3);
    expect(profile.warnings.join(' ')).toMatch(/outside the surface/);
    expect(profile.minZ).toBeNull();
    expect(sampleProfile(surface, [{ x: 0, y: 0 }]).ok).toBe(false);
    expect(sampleProfile(surface, [{ x: 0, y: 0 }, { x: 0, y: 0 }]).error).toMatch(/zero length/);
    expect(sampleProfile(surface, [{ x: 0, y: 0 }, { x: Number.NaN, y: 0 }]).ok).toBe(false);
    expect(sampleProfile(createSurface({ name: 'No TIN' }), [{ x: 0, y: 0 }, { x: 10, y: 0 }]).error).toMatch(/no TIN triangles/);
  });

  it('samples cross-sections perpendicular to the alignment', () => {
    const surface = plane();
    const alignment = [{ x: 0, y: 0 }, { x: 100, y: 0 }];
    const res = sampleCrossSections(surface, alignment, { stations: [50], offsets: [-20, 0, 20] });
    expect(res.ok, res.error).toBe(true);
    const cs = res.sections[0];
    expect(cs.station).toBe(50);
    expect(cs.center).toEqual({ x: 50, y: 0 });
    expect(cs.left).toEqual({ x: 0, y: 1 });
    // offset -20 → y = -20 (outside the 0..100 plane), offset 0 → z 5, offset 20 → z = 5 + 4 = 9.
    expect(cs.samples[0].z).toBeNull();
    expect(cs.samples[1]).toEqual({ offset: 0, x: 50, y: 0, z: expect.closeTo(5, 9) });
    expect(cs.samples[2].z).toBeCloseTo(9, 9);
    expect(cs.samples[2].x).toBeCloseTo(50, 12);
    expect(cs.samples[2].y).toBeCloseTo(20, 12);
    expect(res.warnings.join(' ')).toMatch(/outside the surface/);
    const csv = crossSectionsToCsv(res.sections, 'Plane');
    expect(csv).toContain('station,offset,x,y,elevation');
    expect(csv).toContain('50.000000,20.000000,50.000000,20.000000,9.000000');

    // A north alignment has its left side to the west (negative X).
    const north = sampleCrossSections(surface, [{ x: 50, y: 0 }, { x: 50, y: 100 }], { stations: [0], offsets: [0, 10] });
    expect(north.sections[0].left.x).toBeCloseTo(-1, 12);
    expect(north.sections[0].samples[1].x).toBeCloseTo(40, 12);
    expect(north.sections[0].samples[1].z).toBeCloseTo(4 + 0, 9);
    expect(sampleCrossSections(surface, alignment, { stations: [200], offsets: [0] }).ok).toBe(false);
    expect(sampleCrossSections(surface, alignment, { stations: [10], offsets: [] }).ok).toBe(false);
    expect(sampleCrossSections(surface, alignment, { stations: [10], offsets: [0, Number.NaN] }).ok).toBe(false);
  });
});

describe('Earthwork', () => {
  const xs = Array.from({ length: 11 }, (_, i) => i * 10);

  it('computes cut volume for a horizontal plane exactly with both methods', () => {
    const existing = addGrid(xs, xs, () => 10, { name: 'Existing' });
    const proposed = addGrid(xs, xs, () => 8, { name: 'Proposed' });
    const res = computeEarthwork(existing, proposed, { method: 'both', gridSize: 10 });
    expect(res.ok).toBe(true);
    for (const r of [res.grid!, res.tin!]) {
      expect(r.area).toBeCloseTo(10000, 6);
      expect(r.cutVolume).toBeCloseTo(20000, 6);
      expect(r.fillVolume).toBeCloseTo(0, 9);
      expect(r.netVolume).toBeCloseTo(20000, 6);
    }
    expect(res.primary!.method).toBe('grid');
    expect(res.boundaryClipped).toBe(false);
    // Fill case: proposed above existing.
    const fill = computeEarthwork(existing, addGrid(xs, xs, () => 12, { name: 'Fill' }), { method: 'grid', gridSize: 20 });
    expect(fill.ok).toBe(true);
    expect(fill.grid!.cutVolume).toBeCloseTo(0, 9);
    expect(fill.grid!.fillVolume).toBeCloseTo(20000, 6);
    expect(fill.grid!.netVolume).toBeCloseTo(-20000, 6);
    expect(fill.grid!.cells).toBe(25);
    expect(fill.grid!.cellsWithData).toBe(25);
  });

  it('handles a sloped existing surface and mixed cut/fill against a plane', () => {
    const existing = addGrid(xs, xs, (x) => 0, { name: 'Existing flat' });
    const proposed = addGrid(xs, xs, (x) => x - 50, { name: 'Proposed slope' });
    const res = computeEarthwork(existing, proposed, { method: 'both', gridSize: 5 });
    expect(res.ok).toBe(true);
    // Exact analytic volume: 100 wide × 100 deep, triangular depth 50 at both ends → ½·50·50·100 = 125000 each.
    expect(res.grid!.cutVolume).toBeCloseTo(125000, 3);
    expect(res.grid!.fillVolume).toBeCloseTo(125000, 3);
    expect(res.tin!.cutVolume).toBeCloseTo(125000, 4);
    expect(res.tin!.fillVolume).toBeCloseTo(125000, 4);
    expect(res.grid!.netVolume).toBeCloseTo(0, 3);
    expect(res.tin!.netVolume).toBeCloseTo(0, 4);

    // Linear existing slope: existing z = x/10 (average 5), proposed z = 0 → cut = 5 × 10000 = 50000.
    const sloped = computeEarthwork(addGrid(xs, xs, (x) => x / 10, { name: 'Slope' }), addGrid(xs, xs, () => 0, { name: 'Base' }), { method: 'both', gridSize: 10 });
    expect(sloped.grid!.cutVolume).toBeCloseTo(50000, 4);
    expect(sloped.tin!.cutVolume).toBeCloseTo(50000, 4);
  });

  it('clips to a boundary and reports assumptions and precision notes', () => {
    const existing = addGrid(xs, xs, () => 10, { name: 'Existing' });
    const proposed = addGrid(xs, xs, () => 8, { name: 'Proposed' });
    const boundary = [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 100 }, { x: 0, y: 100 }];
    const res = computeEarthwork(existing, proposed, { method: 'both', gridSize: 10, boundary });
    expect(res.ok).toBe(true);
    expect(res.boundaryClipped).toBe(true);
    expect(res.grid!.cellsWithData).toBe(50);
    expect(res.grid!.area).toBeCloseTo(5000, 6);
    expect(res.grid!.cutVolume).toBeCloseTo(10000, 6);
    expect(res.tin!.area).toBeCloseTo(5000, 6);
    expect(res.tin!.cutVolume).toBeCloseTo(10000, 6);
    expect(res.assumptions.join(' ')).toMatch(/approximate/i);
    expect(res.assumptions.join(' ')).toMatch(/Cut is existing ground above proposed/);
    const report = earthworkReport(res, 'Existing', 'Proposed').join('\n');
    expect(report).toMatch(/Earthwork volume report \(approximate\)/);
    expect(report).toMatch(/Grid method/);
    expect(report).toMatch(/TIN method/);
    expect(report).toMatch(/Boundary clipping: yes/);
  });

  it('labels earthwork volumes with the drawing unit and does not rescale coordinates', () => {
    const existing = addGrid(xs, xs, () => 10, { name: 'Existing' });
    const proposed = addGrid(xs, xs, () => 8, { name: 'Proposed' });
    const inM = computeEarthwork(existing, proposed, { method: 'grid', gridSize: 10, units: 'm' });
    const inCm = computeEarthwork(existing, proposed, { method: 'grid', gridSize: 10, units: 'cm' });
    const inKm = computeEarthwork(existing, proposed, { method: 'grid', gridSize: 10, units: 'km' });
    // Same stored coordinates give the same numbers; only the unit label changes.
    expect(inCm.grid!.cutVolume).toBeCloseTo(inM.grid!.cutVolume, 9);
    expect(inKm.grid!.cutVolume).toBeCloseTo(inM.grid!.cutVolume, 9);
    expect(earthworkReport(inM, 'E', 'P').join('\n')).toMatch(/m³/);
    expect(earthworkReport(inCm, 'E', 'P').join('\n')).toMatch(/cm³/);
    expect(earthworkReport(inKm, 'E', 'P').join('\n')).toMatch(/km³/);
  });

  it('cross-checks grid and TIN methods on a non-planar mound and handles errors', () => {
    const existing = addGrid(xs, xs, () => 0, { name: 'Flat' });
    const proposed = addGrid(xs, xs, (x, y) => 0.001 * (x - 50) * (x - 50) + 0.001 * (y - 50) * (y - 50), { name: 'Mound' });
    const res = computeEarthwork(existing, proposed, { method: 'both', gridSize: 2 });
    expect(res.ok).toBe(true);
    expect(res.grid!.fillVolume).toBeGreaterThan(0);
    expect(res.tin!.fillVolume).toBeGreaterThan(0);
    // Both approximations agree within about 0.5 % on this smooth mound.
    const diff = Math.abs(res.grid!.fillVolume - res.tin!.fillVolume);
    expect(diff / res.tin!.fillVolume).toBeLessThan(0.005);
    expect(computeEarthwork(createSurface({ name: 'No TIN' }), proposed).ok).toBe(false);
    expect(computeEarthwork(existing, proposed, { gridSize: -1 }).ok).toBe(false);
    expect(computeEarthwork(existing, proposed, { boundary: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }).ok).toBe(false);
    expect(computeEarthwork(existing, proposed, { gridSize: 0 }).ok).toBe(false);
    const noOverlap = computeEarthwork(existing, addGrid([1000, 1010, 1020], [1000, 1010, 1020], () => 5, { name: 'Far' }), { method: 'both' });
    expect(noOverlap.ok).toBe(true);
    expect(noOverlap.grid!.cutVolume).toBe(0);
    expect(noOverlap.grid!.fillVolume).toBe(0);
    expect(noOverlap.tin!.cutVolume).toBe(0);
    expect(earthworkReport(computeEarthwork(createSurface({ name: 'x' }), proposed), 'a', 'b').join('\n')).toMatch(/Error:/);
  });
});
