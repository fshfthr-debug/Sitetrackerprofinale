import { describe, expect, it } from 'vitest';
import { DrawingEngine } from '../src/engine/engine';
import { DrawingDocument } from '../src/engine/core/document';
import {
  applyGeorefTransform,
  createGeorefRecord,
  describeGeorefTransform,
  fitGeoref,
  formatControlPointsCsv,
  GEOREF_MIN_POINTS,
  invertGeorefTransform,
  newControlPoint,
  parseControlPointsCsv,
  transformGeometryGeoref,
  type ControlPoint,
  type GeorefMethod,
  type GeorefTransform,
} from '../src/engine/core/georef';
import { areaOfUseWarnings, transformPoint } from '../src/engine/core/crs';
import { documentFromNative, migrateNative, NATIVE_VERSION, parseNativeJson, serializeDocument } from '../src/engine/core/native';
import { dist, type Vec2 } from '../src/engine/core/vec';
import type { ArcGeometry, CircleGeometry, LineGeometry, PointGeometry, TextGeometry } from '../src/engine/core/types';

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

async function run(engine: DrawingEngine, inputs: string[], command: string): Promise<void> {
  const done = engine.startCommand(command);
  await tick();
  for (const input of inputs) {
    engine.submitInput(input);
    await tick();
  }
  await done;
}

function lastMessage(engine: DrawingEngine): string {
  return engine.messages[engine.messages.length - 1]?.text ?? '';
}

let seq = 0;
function cp(label: string, sx: number, sy: number, tx: number, ty: number): ControlPoint {
  return { id: `cp-${++seq}`, label, sourceX: sx, sourceY: sy, targetX: tx, targetY: ty };
}

/** Build a control point list where target = known transform(source), optionally with noise. */
function pointsFrom(
  transform: GeorefTransform,
  src: Vec2[],
  noise: Partial<Vec2>[] = [],
  labels?: string[],
): ControlPoint[] {
  return src.map((p, i) => {
    const q = applyGeorefTransform(transform, p);
    const n = noise[i] ?? {};
    return cp(labels?.[i] ?? `P${i + 1}`, p.x, p.y, q.x + (n.x ?? 0), q.y + (n.y ?? 0));
  });
}

const SIM_TRANSFORM: GeorefTransform = { method: 'similarity', params: [1.5, 0.5, 100, -50] };
// a=1.5, b=0.5 -> scale sqrt(2.5), rotation atan2(0.5,1.5)

describe('Georeferencing — transformation methods (least squares)', () => {
  it('2D translation: exact with 2 points and LSQ mean with redundant points', () => {
    const pts = [cp('A', 0, 0, 10, 20), cp('B', 100, 50, 110, 70)];
    const r = fitGeoref(pts, 'translation', { targetCrs: 'EPSG:32637' });
    expect(r.ok).toBe(true);
    expect(r.transform?.params).toEqual([10, 20]);
    expect(r.dof).toBe(2);
    expect(r.rms).toBeCloseTo(0, 12);
    expect(r.rotationDeg).toBe(0);
    expect(r.scale).toBe(1);

    // Redundant: one point off by +4 in x, another by -4 in x -> mean tx unchanged, RMS computable.
    const pts2 = [
      cp('A', 0, 0, 14, 20),
      cp('B', 100, 0, 110, 20),
      cp('C', 50, 100, 66, 120),
      cp('D', 0, 100, 10, 120),
    ];
    const r2 = fitGeoref(pts2, 'translation', { targetCrs: 'EPSG:32637' });
    expect(r2.ok).toBe(true);
    // mean dx: (14 + 10 + 16 + 10)/4 = 12.5 ; mean dy: 20
    expect(r2.transform?.params[0]).toBeCloseTo(12.5, 12);
    expect(r2.transform?.params[1]).toBeCloseTo(20, 12);
    const expectedRms = Math.sqrt((1.5 ** 2 + 2.5 ** 2 + 3.5 ** 2 + 2.5 ** 2) / (8 - 2));
    expect(r2.rms).toBeCloseTo(expectedRms, 12);
    expect(r2.dof).toBe(6);
  });

  it('2D similarity / Helmert: recovers scale and rotation exactly', () => {
    const src = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 50 },
      { x: 0, y: 50 },
    ];
    const pts = pointsFrom(SIM_TRANSFORM, src);
    const r = fitGeoref(pts, 'similarity', { targetCrs: 'EPSG:32637' });
    expect(r.ok).toBe(true);
    expect(r.transform?.params[0]).toBeCloseTo(1.5, 10);
    expect(r.transform?.params[1]).toBeCloseTo(0.5, 10);
    expect(r.transform?.params[2]).toBeCloseTo(100, 8);
    expect(r.transform?.params[3]).toBeCloseTo(-50, 8);
    expect(r.scale).toBeCloseTo(Math.sqrt(2.5), 10);
    expect(r.rotationDeg).toBeCloseTo((Math.atan2(0.5, 1.5) * 180) / Math.PI, 8);
    expect(r.rms).toBeCloseTo(0, 7);
    expect(r.dof).toBe(4);
    expect(r.warnings.filter((w) => /outlier|Large residual/i.test(w))).toEqual([]);
    for (const res of r.residuals) expect(res.magnitude).toBeLessThan(1e-7);
  });

  it('2D similarity LSQ: manual residual and RMS check with redundant noisy points', () => {
    const src = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      { x: 0, y: 100 },
      { x: 50, y: 50 },
    ];
    const noise = [{ x: 0.2, y: -0.1 }, { x: -0.1, y: 0.2 }, { x: 0, y: 0 }, { x: 0.1, y: 0.1 }, { x: -0.2, y: -0.2 }];
    const pts = pointsFrom(SIM_TRANSFORM, src, noise);
    const r = fitGeoref(pts, 'similarity', { targetCrs: 'EPSG:32637' });
    expect(r.ok).toBe(true);
    // Closed-form Procrustes reference.
    const n = src.length;
    let mpx = 0, mpy = 0, mqx = 0, mqy = 0;
    for (let i = 0; i < n; i++) {
      mpx += src[i].x; mpy += src[i].y; mqx += pts[i].targetX; mqy += pts[i].targetY;
    }
    mpx /= n; mpy /= n; mqx /= n; mqy /= n;
    let numA = 0, numB = 0, den = 0;
    for (let i = 0; i < n; i++) {
      const px = src[i].x - mpx, py = src[i].y - mpy;
      const qx = pts[i].targetX - mqx, qy = pts[i].targetY - mqy;
      numA += px * qx + py * qy; numB += px * qy - py * qx; den += px * px + py * py;
    }
    const a = numA / den, b = numB / den;
    expect(r.transform?.params[0]).toBeCloseTo(a, 10);
    expect(r.transform?.params[1]).toBeCloseTo(b, 10);
    const t = r.transform!;
    let sum = 0;
    const manual = pts.map((p, i) => {
      const q = applyGeorefTransform(t, src[i]);
      const dx = p.targetX - q.x, dy = p.targetY - q.y;
      sum += dx * dx + dy * dy;
      return Math.hypot(dx, dy);
    });
    const dof = 2 * n - 4;
    expect(r.dof).toBe(dof);
    expect(r.rms).toBeCloseTo(Math.sqrt(sum / dof), 10);
    expect(r.rmsX).toBeCloseTo(Math.sqrt(manual.reduce((s, _, i) => s + (pts[i].targetX - applyGeorefTransform(t, src[i]).x) ** 2, 0) / (dof / 2)), 10);
    expect(r.residuals.map((x) => x.magnitude)).toHaveLength(n);
    // Residuals are reported in target coordinates (predicted -> target = target - predicted).
    for (let i = 0; i < n; i++) expect(r.residuals[i].dx).toBeCloseTo(pts[i].targetX - applyGeorefTransform(t, src[i]).x, 12);
    // Not an outlier by construction (spread of noise is small relative to 3*RMS).
    expect(r.residuals.some((x) => x.outlier)).toBe(false);
  });

  it('2D affine: recovers a sheared, non-uniform, rotated mapping exactly', () => {
    const truth: GeorefTransform = { method: 'affine', params: [1.2, 0.3, 500, -0.2, 0.9, 1000] };
    const src = [
      { x: 0, y: 0 },
      { x: 200, y: 10 },
      { x: 50, y: 150 },
      { x: 180, y: 140 },
      { x: -20, y: 60 },
    ];
    const r = fitGeoref(pointsFrom(truth, src), 'affine', { targetCrs: 'EPSG:32637' });
    expect(r.ok).toBe(true);
    const m = r.transform!.params;
    for (let i = 0; i < 6; i++) expect(m[i]).toBeCloseTo(truth.params[i], 8);
    expect(r.dof).toBe(2 * 5 - 6);
    expect(r.rms).toBeCloseTo(0, 6);
    expect(r.determinant).toBeCloseTo(1.2 * 0.9 - 0.3 * -0.2, 9);
    expect(r.scale).toBeCloseTo(Math.sqrt(Math.abs(1.08 + 0.06)), 9);
    // Redundant LSQ: zero residual with exact data for every point.
    for (const res of r.residuals) expect(res.magnitude).toBeLessThan(1e-7);
  });

  it('2D affine LSQ: normal equations match an independent solution and detect a reflected mapping', () => {
    const truth: GeorefTransform = { method: 'affine', params: [2, 0.1, 10, 0.2, -1.5, 20] };
    const src = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 0, y: 80 },
      { x: 100, y: 80 },
      { x: 40, y: 30 },
    ];
    const noise = [{ x: 0.05, y: 0 }, { x: -0.05, y: 0.04 }, { x: 0, y: -0.03 }, { x: 0.02, y: 0.01 }, { x: -0.02, y: -0.02 }];
    const r = fitGeoref(pointsFrom(truth, src, noise), 'affine', { targetCrs: 'EPSG:32637' });
    expect(r.ok).toBe(true);
    // Negative determinant (y is mirrored) must produce a warning, not a failure.
    expect(r.determinant).toBeLessThan(0);
    expect(r.warnings.some((w) => /reflection/i.test(w))).toBe(true);
    // Residual check: orthogonal to the design matrix at the LSQ solution (normal equations).
    const t = r.transform!;
    const rows = src.map((p) => [p.x, p.y, 1]);
    const tgtX = src.map((p, i) => applyGeorefTransform(truth, p).x + noise[i].x);
    for (let j = 0; j < 3; j++) {
      let s = 0;
      for (let i = 0; i < src.length; i++) s += rows[i][j] * (tgtX[i] - applyGeorefTransform(t, src[i]).x);
      expect(Math.abs(s)).toBeLessThan(1e-8);
    }
    expect(r.rms).not.toBeNull();
    expect(r.rms!).toBeLessThan(0.1);
  });

  it('2D projective: recovers a homography for a scanned map with 4 points and with redundancy', () => {
    // Homography with h6, h7 non-zero (perspective tilt) chosen so denominators stay positive nearby.
    const truth: GeorefTransform = { method: 'projective', params: [1.1, 0.05, 10, -0.04, 1.05, 20, 1e-4, 2e-5] };
    const src = [
      { x: 0, y: 0 },
      { x: 300, y: 0 },
      { x: 300, y: 200 },
      { x: 0, y: 200 },
      { x: 170, y: 80 },
    ];
    const r = fitGeoref(pointsFrom(truth, src), 'projective', { targetCrs: 'EPSG:32637' });
    expect(r.ok, r.errors.join(' | ')).toBe(true);
    const m = r.transform!.params;
    for (let i = 0; i < 8; i++) expect(m[i]).toBeCloseTo(truth.params[i], 8);
    expect(r.dof).toBe(2 * 5 - 8);
    expect(r.rms).toBeCloseTo(0, 6);
    for (const res of r.residuals) expect(res.magnitude).toBeLessThan(1e-6);
    // Applying at a new interior point matches the truth.
    const p = { x: 220, y: 160 };
    expect(dist(applyGeorefTransform(r.transform!, p), applyGeorefTransform(truth, p))).toBeLessThan(1e-6);
  });

  it('every method round-trips through its exact inverse', () => {
    const src = [
      { x: 0, y: 0 },
      { x: 120, y: 0 },
      { x: 120, y: 80 },
      { x: 0, y: 80 },
      { x: 40, y: 30 },
      { x: 90, y: 55 },
    ];
    const cases: [GeorefMethod, GeorefTransform][] = [
      ['translation', { method: 'translation', params: [471400, 998000] }],
      ['similarity', { method: 'similarity', params: [1, 0, 471400, 998000] }],
      ['affine', { method: 'affine', params: [1.001, 0.0002, 471400, -0.0001, 0.999, 998000] }],
      ['projective', { method: 'projective', params: [1.1, 0.05, 10, -0.04, 1.05, 20, 1e-4, 2e-5] }],
    ];
    for (const [method, truth] of cases) {
      // Use a large-offset similarity for the similarity case via local coordinates so scale stays plausible.
      const pts = pointsFrom(truth, src);
      const r = fitGeoref(pts, method, { targetCrs: 'EPSG:32637' });
      expect(r.ok, `${method}: ${r.errors.join(' ')}`).toBe(true);
      const inv = invertGeorefTransform(r.transform!);
      expect(inv, method).not.toBeNull();
      for (const p of [...src, { x: 12.5, y: 66.25 }]) {
        const q = applyGeorefTransform(r.transform!, p);
        const back = applyGeorefTransform(inv!, q);
        expect(dist(back, p), method).toBeLessThan(1e-6);
      }
    }
  });

  it('handles large UTM coordinates without loss of precision', () => {
    // Typical Addis Ababa site: local drawing 0..100 m mapped to UTM 37N around E 471424, N 998179.
    const truth: GeorefTransform = { method: 'similarity', params: [1, 0, 471400, 998100] };
    const src = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 80 },
      { x: 0, y: 80 },
    ];
    const pts = pointsFrom(truth, src);
    const r = fitGeoref(pts, 'similarity', { targetCrs: 'EPSG:32637' });
    expect(r.ok).toBe(true);
    expect(r.transform!.params[2]).toBeCloseTo(471400, 6);
    expect(r.transform!.params[3]).toBeCloseTo(998100, 6);
    expect(r.warnings.filter((w) => /Large residual|Implausible/i.test(w))).toEqual([]);
    const inv = invertGeorefTransform(r.transform!)!;
    const back = applyGeorefTransform(inv, { x: 471424.6278, y: 998179.0724 });
    expect(back.x).toBeCloseTo(24.6278, 6);
    expect(back.y).toBeCloseTo(79.0724, 6);
    // And from the CRS engine: lon/lat 9.03, 38.74 -> same UTM control point.
    const utm = transformPoint({ x: 38.74, y: 9.03 }, 'EPSG:4326', 'EPSG:32637');
    expect(utm.x).toBeCloseTo(471424.6278, 2);
    expect(utm.y).toBeCloseTo(998179.0724, 2);
  });
});

describe('Georeferencing — validation and diagnostics', () => {
  it('reports insufficient control points for each method', () => {
    const pts = [cp('A', 0, 0, 0, 0), cp('B', 10, 0, 10, 0), cp('C', 0, 10, 0, 10)];
    expect(GEOREF_MIN_POINTS).toEqual({ translation: 2, similarity: 2, affine: 3, projective: 4 });
    expect(fitGeoref([], 'translation', { targetCrs: 'EPSG:32637' }).errors.join(' ')).toMatch(/Insufficient control points/);
    expect(fitGeoref(pts.slice(0, 1), 'similarity', { targetCrs: 'EPSG:32637' }).errors.join(' ')).toMatch(/at least 2/);
    expect(fitGeoref(pts.slice(0, 2), 'affine', { targetCrs: 'EPSG:32637' }).errors.join(' ')).toMatch(/at least 3/);
    expect(fitGeoref(pts, 'projective', { targetCrs: 'EPSG:32637' }).errors.join(' ')).toMatch(/at least 4/);
  });

  it('detects collinear and coincident control points', () => {
    const line = [
      cp('A', 0, 0, 0, 0),
      cp('B', 10, 10, 10, 10),
      cp('C', 20, 20, 20, 20),
      cp('D', 30, 30, 30, 30),
    ];
    const aff = fitGeoref(line, 'affine', { targetCrs: 'EPSG:32637' });
    expect(aff.ok).toBe(false);
    expect(aff.errors.join(' ')).toMatch(/Collinear|collinear/);
    const proj = fitGeoref(line, 'projective', { targetCrs: 'EPSG:32637' });
    expect(proj.ok).toBe(false);
    const sim = fitGeoref(line, 'similarity', { targetCrs: 'EPSG:32637' });
    // Similarity is still determined along the line (2 DOF per point) but the collinearity is reported.
    expect(sim.warnings.join(' ')).toMatch(/Collinear/);
    expect(sim.ok).toBe(true);

    // Two collinear points plus a third off the line: affine is fine; adding a collinear pair check.
    const near = [
      cp('A', 0, 0, 0, 0),
      cp('B', 10, 0, 10, 0),
      cp('C', 20, 0.0000001, 20, 0),
      cp('D', 5, 10, 5, 10),
    ];
    const r = fitGeoref(near, 'affine', { targetCrs: 'EPSG:32637' });
    expect(r.errors.join(' ')).toMatch(/collinear or coincident/);

    const coincident = [cp('A', 5, 5, 1, 1), cp('B', 5, 5, 2, 2)];
    const c = fitGeoref(coincident, 'similarity', { targetCrs: 'EPSG:32637' });
    expect(c.ok).toBe(false);
    expect(c.errors.join(' ')).toMatch(/coincide|Degenerate/i);
  });

  it('detects outliers and large residuals without discarding any point', () => {
    const truth: GeorefTransform = { method: 'translation', params: [10, 20] };
    const src = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      { x: 0, y: 100 },
      { x: 50, y: 50 },
      { x: 30, y: 70 },
    ];
    const noise = [{}, {}, {}, {}, { x: 10, y: 0 }, {}];
    const pts = pointsFrom(truth, src, noise, ['A', 'B', 'C', 'D', 'E', 'F']);
    const r = fitGeoref(pts, 'translation', { targetCrs: 'EPSG:32637' });
    expect(r.ok).toBe(true);
    expect(r.pointCount).toBe(6);
    expect(r.residuals).toHaveLength(6);
    const flagged = r.residuals.filter((x) => x.outlier).map((x) => x.label);
    expect(flagged).toEqual(['E']);
    expect(r.warnings.join(' ')).toMatch(/outlier/i);
    // RMS is large relative to the 0.05 m projected tolerance.
    expect(r.rms!).toBeGreaterThan(0.05);
    expect(r.warnings.join(' ')).toMatch(/Large residual error/);
    // No point was dropped: residuals contain all ids.
    expect(r.residuals.map((x) => x.id)).toEqual(pts.map((p) => p.id));

    // A well-conditioned fit has no large-residual warning.
    const good = fitGeoref(pointsFrom(truth, src), 'translation', { targetCrs: 'EPSG:32637' });
    expect(good.warnings.filter((w) => /Large residual|outlier/i.test(w))).toEqual([]);
  });

  it('rejects invalid and unsupported CRS codes and missing selections', () => {
    const pts = [cp('A', 0, 0, 0, 0), cp('B', 10, 0, 10, 0), cp('C', 0, 10, 0, 10)];
    expect(fitGeoref(pts, 'affine', { targetCrs: '' }).errors.join(' ')).toMatch(/Target CRS is not set/);
    expect(fitGeoref(pts, 'affine', { targetCrs: 'EPSG:3857' }).errors.join(' ')).toMatch(/not supported/i);
    expect(fitGeoref(pts, 'affine', { targetCrs: 'EPSG:999999' }).ok).toBe(false);
    expect(
      fitGeoref(pts, 'affine', { targetCrs: 'EPSG:32637', source: { kind: 'crs', crs: 'EPSG:3857' } }).errors.join(' '),
    ).toMatch(/not supported/i);
    expect(
      fitGeoref(pts, 'affine', { targetCrs: 'EPSG:32637', source: { kind: 'crs', crs: null } }).errors.join(' '),
    ).toMatch(/Source CRS is not set/);
  });

  it('flags implausible and non-unity scale factors using drawing units and CRS units', () => {
    // Local drawing in metres -> projected metres: unity scale is expected.
    const mPts = (scale: number) => [
      cp('A', 0, 0, 0, 0),
      cp('B', 100, 0, 100 * scale, 0),
      cp('C', 100, 100, 100 * scale, 100 * scale),
      cp('D', 0, 100, 0, 100 * scale),
    ];
    const bad = fitGeoref(mPts(1000), 'similarity', { targetCrs: 'EPSG:32637' });
    expect(bad.ok).toBe(false);
    expect(bad.errors.join(' ')).toMatch(/Implausible scale factor/);

    const odd = fitGeoref(mPts(2.5), 'similarity', { targetCrs: 'EPSG:32637' });
    expect(odd.ok).toBe(true);
    expect(odd.warnings.join(' ')).toMatch(/Scale differs from unity/);
    expect(odd.expectedUnitScale).toBe(1);

    // Local drawing in feet -> projected metres: a scale of 0.3048 is the expected unit ratio.
    const ftPts = mPts(0.3048);
    const ft = fitGeoref(ftPts, 'similarity', { targetCrs: 'EPSG:32637', drawingUnits: 'ft' });
    expect(ft.ok).toBe(true);
    expect(ft.expectedUnitScale).toBeCloseTo(0.3048, 9);
    expect(ft.warnings.filter((w) => /Scale differs|Implausible/i.test(w))).toEqual([]);
    // The same data labelled as metres gives a ×0.305 scale ratio: flagged as a warning (not silent).
    const wrongUnit = fitGeoref(ftPts, 'similarity', { targetCrs: 'EPSG:32637', drawingUnits: 'm' });
    expect(wrongUnit.ok).toBe(true);
    expect(wrongUnit.warnings.join(' ')).toMatch(/Scale differs from unity/);

    // Local metres -> geographic degrees: scale is degrees per metre; expected ≈ 1 / 111194.9266.
    const geoTruth: GeorefTransform = { method: 'similarity', params: [8.9932e-6, 0, 38.74, 9.03] };
    const geoSrc = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
    const geo = fitGeoref(pointsFrom(geoTruth, geoSrc), 'similarity', { targetCrs: 'EPSG:4326' });
    expect(geo.ok).toBe(true);
    expect(geo.expectedUnitScale).toBeCloseTo(1 / 111194.9266, 12);
    expect(geo.warnings.join(' ')).toMatch(/geographic \(degrees\)/);
    expect(geo.warnings.filter((w) => /Scale differs|Implausible/i.test(w))).toEqual([]);
  });

  it('warns for coordinates outside the CRS area of use', () => {
    expect(areaOfUseWarnings({ x: 471424.6278, y: 998179.0724 }, 'EPSG:32637')).toEqual([]);
    // 39°E is in zone 37 (36°E–42°E), not in zone 38 (42°E–48°E).
    const outside = transformPoint({ x: 39, y: 9 }, 'EPSG:4326', 'EPSG:32638');
    expect(areaOfUseWarnings(outside, 'EPSG:32638').join(' ')).toMatch(/outside the area of use of EPSG:32638/);
    expect(areaOfUseWarnings({ x: 200, y: 9 }, 'EPSG:4326').join(' ')).toMatch(/outside the area of use/);
    expect(areaOfUseWarnings({ x: 38.74, y: 9.03 }, 'EPSG:4326')).toEqual([]);

    // End-to-end: target 32638 with target coordinates from zone-37 longitudes triggers the warning.
    const src = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 0, y: 100 }];
    const pts = src.map((p, i) => {
      const ll = transformPoint({ x: 39 + p.x * 1e-4, y: 9 + p.y * 1e-4 }, 'EPSG:4326', 'EPSG:32638');
      return cp(`P${i + 1}`, p.x, p.y, ll.x, ll.y);
    });
    const r = fitGeoref(pts, 'affine', { targetCrs: 'EPSG:32638', source: { kind: 'local', crs: null }, drawingUnits: 'km' });
    expect(r.warnings.join(' ')).toMatch(/outside the area of use of EPSG:32638/);
  });

  it('rejects non-finite control point values instead of dropping them', () => {
    const pts = [cp('A', 0, 0, 0, 0), cp('B', 10, 0, 10, 0), cp('C', 0, Number.NaN, 0, 10)];
    const r = fitGeoref(pts, 'affine', { targetCrs: 'EPSG:32637' });
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/"C" has non-numeric coordinates/);
    expect(r.pointCount).toBe(3);
  });

  it('describes parameters in human-readable form', () => {
    expect(describeGeorefTransform({ method: 'translation', params: [1, 2] })).toEqual(['tx = 1', 'ty = 2']);
    expect(describeGeorefTransform(SIM_TRANSFORM).join(' ')).toMatch(/scale = 1\.5811/);
    expect(describeGeorefTransform({ method: 'affine', params: [1, 0, 0, 0, 1, 0] }).join(' ')).toMatch(/x' = 1·x/);
    expect(
      describeGeorefTransform({ method: 'projective', params: [1, 0, 0, 0, 1, 0, 0, 0] }).join(' '),
    ).toMatch(/\/ \(0·x \+ 0·y \+ 1\)/);
  });
});

describe('Georeferencing — geometry, document, persistence and undo', () => {
  it('transforms geometry kinds correctly (points, lines, polylines, text, circles, arcs)', () => {
    const t: GeorefTransform = { method: 'similarity', params: [2, 0, 100, 200] }; // scale 2, translate
    const pt = transformGeometryGeoref({ kind: 'point', x: 3, y: 4, z: 12 }, t);
    expect(pt.geometry).toEqual({ kind: 'point', x: 106, y: 208, z: 12 });
    expect(pt.approximated).toBe(false);
    const line = transformGeometryGeoref({ kind: 'line', a: { x: 0, y: 0 }, b: { x: 10, y: 0 } }, t);
    expect(line.geometry).toEqual({ kind: 'line', a: { x: 100, y: 200 }, b: { x: 120, y: 200 } });
    const poly = transformGeometryGeoref({ kind: 'polyline', vertices: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], closed: true }, t);
    expect((poly.geometry as { vertices: Vec2[] }).vertices[2]).toEqual({ x: 120, y: 220 });
    const text = transformGeometryGeoref({ kind: 'text', at: { x: 1, y: 2 }, text: 'A', height: 2.5, rotation: 0.1 }, t);
    expect(text.geometry).toMatchObject({ kind: 'text', at: { x: 102, y: 204 }, height: 5, rotation: 0.1 });
    const circle = transformGeometryGeoref({ kind: 'circle', c: { x: 0, y: 0 }, r: 5 }, t);
    expect(circle.approximated).toBe(true);
    expect(dist((circle.geometry as CircleGeometry).c, { x: 100, y: 200 })).toBeLessThan(1e-9);
    expect((circle.geometry as CircleGeometry).r).toBeCloseTo(10, 9);
    const arc = transformGeometryGeoref(
      { kind: 'arc', c: { x: 0, y: 0 }, r: 5, start: 0, end: Math.PI / 2, ccw: true },
      t,
    );
    expect(arc.approximated).toBe(true);
    const ag = arc.geometry as ArcGeometry;
    expect(dist(ag.c, { x: 100, y: 200 })).toBeLessThan(1e-6);
    expect(ag.r).toBeCloseTo(10, 6);
  });

  it('applies a fit to the document, preserves IDs/layers/properties/z, records audit and reverts exactly', () => {
    const doc = new DrawingDocument({ name: 'site', units: 'm', crs: null });
    const layer = doc.addLayer({ name: 'Design', color: '#ffd166' });
    const p = doc.addEntity({ kind: 'point', x: 10, y: 20, z: 2354.5 }, { layerId: layer.id, properties: { tag: 'BM1' }, color: '#ff0000' });
    const l = doc.addEntity({ kind: 'line', a: { x: 0, y: 0 }, b: { x: 100, y: 0 } }, { layerId: layer.id, properties: { role: 'wall' } });
    const c = doc.addEntity({ kind: 'circle', c: { x: 50, y: 50 }, r: 10 }, { layerId: layer.id });
    const a = doc.addEntity({ kind: 'arc', c: { x: 50, y: 50 }, r: 10, start: 0, end: Math.PI / 2, ccw: true }, { layerId: layer.id });
    const t = doc.addEntity({ kind: 'text', at: { x: 5, y: 5 }, text: 'Gate', height: 2, rotation: 0 }, { layerId: layer.id });
    const idsBefore = doc.entityList().map((e) => e.id).sort();
    const revBefore = new Map(doc.entityList().map((e) => [e.id, e.revision]));

    const truth: GeorefTransform = { method: 'similarity', params: [1, 0, 471400, 998100] };
    const src = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 80 }, { x: 0, y: 80 }, { x: 50, y: 40 }];
    const pts = pointsFrom(truth, src);
    const fit = fitGeoref(pts, 'similarity', { targetCrs: 'EPSG:32637' });
    expect(fit.ok).toBe(true);
    const rec = createGeorefRecord(fit, pts, 'EPSG:32637', { kind: 'local', crs: null }, doc.state.crs, 0);
    const outcome = doc.applyGeoref(rec);
    expect(outcome.ok).toBe(true);
    expect(outcome.transformed).toBe(5);
    expect(doc.state.crs).toBe('EPSG:32637');
    expect(doc.state.georef?.targetCrs).toBe('EPSG:32637');
    expect(doc.state.georef?.approximatedCurves).toBe(2);
    expect(outcome.warnings.join(' ')).toMatch(/circle\(s\) or arc\(s\)/);
    expect(doc.state.audit.some((e) => /Georeferenced drawing/.test(e.action))).toBe(true);
    expect(doc.state.controlPoints).toHaveLength(5);

    // Entity integrity
    expect(doc.entityList().map((e) => e.id).sort()).toEqual(idsBefore);
    for (const e of doc.entityList()) {
      expect(e.layerId).toBe(layer.id);
      expect(e.crs).toBe('EPSG:32637');
      expect(e.revision).toBe((revBefore.get(e.id) ?? 0) + 1);
    }
    const p2 = doc.getEntity(p.id)!;
    expect(p2.properties.tag).toBe('BM1');
    expect(p2.color).toBe('#ff0000');
    const pg = p2.geometry as PointGeometry;
    expect(pg.x).toBeCloseTo(471410, 9);
    expect(pg.y).toBeCloseTo(998120, 9);
    expect(pg.z).toBe(2354.5);
    const lg = doc.getEntity(l.id)!.geometry as LineGeometry;
    expect(lg.a.x).toBeCloseTo(471400, 9);
    expect(lg.b.x).toBeCloseTo(471500, 9);
    const cg = doc.getEntity(c.id)!.geometry as CircleGeometry;
    expect(cg.r).toBeCloseTo(10, 9);
    expect(cg.c.x).toBeCloseTo(471450, 9);
    const tg = doc.getEntity(t.id)!.geometry as TextGeometry;
    expect(tg.height).toBeCloseTo(2, 9);
    expect(tg.at.x).toBeCloseTo(471405, 9);

    // Applying a second georeference is refused until revert.
    const second = doc.applyGeoref(rec);
    expect(second.ok).toBe(false);
    expect(second.error).toMatch(/already georeferenced/i);

    // Exact undo restores geometry, CRS, georef record and audit.
    expect(doc.undo()).toBe(true);
    expect(doc.state.crs).toBeNull();
    expect(doc.state.georef).toBeNull();
    expect((doc.getEntity(p.id)!.geometry as PointGeometry).x).toBe(10);
    expect((doc.getEntity(l.id)!.geometry as LineGeometry).b.x).toBe(100);
    expect((doc.getEntity(t.id)!.geometry as TextGeometry).height).toBe(2);
    // Redo re-applies the same record.
    expect(doc.redo()).toBe(true);
    expect(doc.state.crs).toBe('EPSG:32637');
    expect((doc.getEntity(p.id)!.geometry as PointGeometry).x).toBeCloseTo(471410, 9);

    // Revert with the exact inverse restores coordinates, CRS and removes the applied record.
    const rev = doc.revertGeoref();
    expect(rev.ok).toBe(true);
    expect(doc.state.crs).toBeNull();
    expect(doc.state.georef).toBeNull();
    expect((doc.getEntity(p.id)!.geometry as PointGeometry).x).toBeCloseTo(10, 8);
    expect((doc.getEntity(p.id)!.geometry as PointGeometry).z).toBe(2354.5);
    expect((doc.getEntity(l.id)!.geometry as LineGeometry).b.x).toBeCloseTo(100, 8);
    expect((doc.getEntity(t.id)!.geometry as TextGeometry).height).toBeCloseTo(2, 8);
    // Circles and arcs were approximated; the inverse restores them from control points (close, not bit-exact).
    expect(dist((doc.getEntity(c.id)!.geometry as CircleGeometry).c, { x: 50, y: 50 })).toBeLessThan(1e-6);
    expect(doc.state.audit.some((e) => /Georeferencing reverted/.test(e.action))).toBe(true);
    expect(doc.revertGeoref().ok).toBe(false);
    // Undo of revert re-applies the record.
    doc.undo();
    expect(doc.state.crs).toBe('EPSG:32637');
    expect(doc.state.georef?.targetCrs).toBe('EPSG:32637');
  });

  it('keeps a previous CRS in the record and restores it on revert (georeferencing is not reprojection)', () => {
    const doc = new DrawingDocument({ name: 'local-with-label', units: 'm', crs: 'EPSG:32638' });
    const e = doc.addEntity({ kind: 'point', x: 0, y: 0 });
    const truth: GeorefTransform = { method: 'translation', params: [471400, 998100] };
    const pts = pointsFrom(truth, [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 80 }]);
    const fit = fitGeoref(pts, 'translation', { targetCrs: 'EPSG:32637' });
    const rec = createGeorefRecord(fit, pts, 'EPSG:32637', { kind: 'local', crs: null }, doc.state.crs, 0);
    expect(doc.applyGeoref(rec).ok).toBe(true);
    expect(doc.state.crs).toBe('EPSG:32637');
    expect(doc.state.georef?.previousCrs).toBe('EPSG:32638');
    expect((doc.getEntity(e.id)!.geometry as PointGeometry).x).toBe(471400);
    expect(doc.revertGeoref().ok).toBe(true);
    expect(doc.state.crs).toBe('EPSG:32638');
    expect((doc.getEntity(e.id)!.geometry as PointGeometry).x).toBe(0);
  });

  it('persists control points, georeference record and audit in native v3 and migrates v1/v2', () => {
    expect(NATIVE_VERSION).toBe(12);
    const doc = new DrawingDocument({ name: 'persist', units: 'm', crs: null });
    doc.addEntity({ kind: 'point', x: 10, y: 20, z: 3 }, { properties: { id: 'BM1' } });
    const truth: GeorefTransform = { method: 'similarity', params: [1, 0, 471400, 998100] };
    const src = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 80 }, { x: 0, y: 80 }];
    const pts = pointsFrom(truth, src);
    const fit = fitGeoref(pts, 'similarity', { targetCrs: 'EPSG:32637' });
    const rec = createGeorefRecord(fit, pts, 'EPSG:32637', { kind: 'local', crs: null }, null, 0);
    doc.applyGeoref(rec);
    const raw = serializeDocument(doc);
    expect(raw.version).toBe(12);
    expect(raw.controlPoints).toHaveLength(4);
    expect(raw.georef?.method).toBe('similarity');
    const json = JSON.stringify(raw);
    const loaded = parseNativeJson(json);
    expect(loaded.warnings).toEqual([]);
    const ldoc = loaded.doc;
    expect(ldoc.state.crs).toBe('EPSG:32637');
    expect(ldoc.state.controlPoints).toHaveLength(4);
    expect(ldoc.state.georef?.targetCrs).toBe('EPSG:32637');
    expect(ldoc.state.georef?.rms).toBeCloseTo(0, 9);
    expect(ldoc.state.georef?.inverse).not.toBeNull();
    const ent = ldoc.entityList()[0];
    expect(ent.properties.id).toBe('BM1');
    expect((ent.geometry as PointGeometry).x).toBeCloseTo(471410, 9);
    expect((ent.geometry as PointGeometry).z).toBe(3);
    // The persisted inverse is usable: reverting the loaded drawing restores the original coordinates.
    expect(ldoc.revertGeoref().ok).toBe(true);
    expect((ldoc.entityList()[0].geometry as PointGeometry).x).toBeCloseTo(10, 8);
    expect(ldoc.state.crs).toBeNull();

    // v2 -> v3 migration adds empty control points and null georef.
    const v2 = {
      format: 'SiteTrackerPro.Drawing',
      version: 2,
      name: 'v2 drawing',
      units: 'm',
      crs: 'EPSG:32637',
      layers: [{ id: 'layer-0', name: '0' }],
      entities: [{ id: 'e1', geometry: { kind: 'point', x: 1, y: 2 }, layerId: 'layer-0' }],
      origin: { x: 0, y: 0 },
      gisLayers: [],
      gisLayerOrder: [],
    };
    const mig = migrateNative(v2, 2);
    expect(mig.migrated).toBe(true);
    expect(mig.raw.version).toBe(12);
    const fromV2 = parseNativeJson(JSON.stringify(v2));
    expect(fromV2.warnings.some((w) => /migrated from v2 to v12/i.test(w))).toBe(true);
    expect(fromV2.doc.state.controlPoints).toEqual([]);
    expect(fromV2.doc.state.georef).toBeNull();

    const v1 = { ...v2, version: 1 };
    const fromV1 = parseNativeJson(JSON.stringify(v1));
    expect(fromV1.warnings.some((w) => /migrated from v1 to v12/i.test(w))).toBe(true);
    expect(fromV1.doc.state.georef).toBeNull();

    // Invalid georeference records are reported, not silently accepted.
    const bad = documentFromNative({ ...raw, georef: { method: 'affine', transform: { method: 'affine', params: [1] }, targetCrs: 'EPSG:32637' } });
    expect(bad.doc.state.georef).toBeNull();
    expect(bad.warnings.join(' ')).toMatch(/invalid transformation parameters/i);
    const badCrs = documentFromNative({ ...raw, georef: { ...raw.georef, targetCrs: 'EPSG:3857' } });
    expect(badCrs.doc.state.georef).toBeNull();
    expect(badCrs.warnings.join(' ')).toMatch(/unsupported or missing target CRS/i);
    // Mismatched record CRS is kept for audit but cannot be reverted with the inverse.
    const mismatch = documentFromNative({ ...raw, crs: 'EPSG:32638' });
    expect(mismatch.doc.state.georef?.targetCrs).toBe('EPSG:32637');
    expect(mismatch.doc.state.georef?.inverse).toBeNull();
    expect(mismatch.warnings.join(' ')).toMatch(/does not match the drawing CRS/);
    // Invalid control points in a file are reported and skipped.
    const badPts = documentFromNative({
      ...raw,
      controlPoints: [{ id: 'c1', label: 'A', sourceX: 0, sourceY: 0, targetX: 1, targetY: 1 }, { id: 'c2', label: 'B', sourceX: 'x' }],
    });
    expect(badPts.doc.state.controlPoints).toHaveLength(1);
    expect(badPts.warnings.join(' ')).toMatch(/Skipped control point "c2"/);
  });
});

describe('Georeferencing — CSV control points', () => {
  it('round-trips formatted control points at full precision', () => {
    const pts = [
      cp('BM 1, "A"', 12.345678901234, -98.765432109876, 471424.62781234, 998179.07240001),
      cp('BM2', 0, 0, 500000, 994852.1773),
    ];
    const csv = formatControlPointsCsv(pts);
    expect(csv.split(/\r?\n/)[0]).toBe('Label,SourceX,SourceY,TargetX,TargetY');
    const res = parseControlPointsCsv(csv);
    expect(res.errors).toEqual([]);
    expect(res.points).toHaveLength(2);
    expect(res.points[0].label).toBe('BM 1, "A"');
    expect(res.points[0].sourceX).toBe(12.345678901234);
    expect(res.points[0].targetX).toBe(471424.62781234);
    expect(res.points[1].targetY).toBe(994852.1773);
  });

  it('accepts column aliases, headerless rows and reports bad rows without dropping valid ones', () => {
    const alias = 'Name,Easting,Northing,LocalX,LocalY\nA,471400,998100,0,0\nB,471500,998100,100,0\n';
    const a = parseControlPointsCsv(alias);
    expect(a.errors).toEqual([]);
    expect(a.points).toHaveLength(2);
    expect(a.points[0]).toMatchObject({ label: 'A', sourceX: 0, sourceY: 0, targetX: 471400, targetY: 998100 });

    const noHeader = 'P1,0,0,471400,998100\nP2,100,0,471500,998100\n';
    const n = parseControlPointsCsv(noHeader);
    expect(n.errors).toEqual([]);
    expect(n.points).toHaveLength(2);

    const bad = 'Label,SourceX,SourceY,TargetX,TargetY\nA,0,0,10,10\nB,1,oops,10,10\nC,5,5,15,15\n';
    const b = parseControlPointsCsv(bad);
    expect(b.points).toHaveLength(2);
    expect(b.errors.join(' ')).toMatch(/Row 3/);

    const missing = 'Label,SourceX,SourceY\nA,0,0\n';
    expect(parseControlPointsCsv(missing).errors.join(' ')).toMatch(/missing required column/i);
    expect(parseControlPointsCsv('').errors.join(' ')).toMatch(/empty/i);
  });
});

describe('Georeferencing — engine integration (commands, picking, undo, measurement frames)', () => {
  const truth: GeorefTransform = { method: 'similarity', params: [1, 0, 471400, 998100] };
  const srcPts = [
    cp('A', 0, 0, 471400, 998100),
    cp('B', 100, 0, 471500, 998100),
    cp('C', 100, 80, 471500, 998180),
    cp('D', 0, 80, 471400, 998180),
  ];

  it('GEOREF opens the workspace through the host hook and UNGEOREF reverts the applied fit', async () => {
    const engine = new DrawingEngine();
    engine.newDrawing('geo');
    let opened = 0;
    engine.openGeoref = () => {
      opened++;
    };
    await run(engine, [], 'GEOREF');
    expect(opened).toBe(1);
    expect(engine.messages.some((m) => /local coordinates \(no CRS assigned\)/.test(m.text))).toBe(true);

    // Not georeferenced yet: UNGEOREF reports that there is nothing to revert.
    await run(engine, [], 'UNGEOREF');
    expect(lastMessage(engine)).toMatch(/not georeferenced/i);

    // Draw a line and georeference it through the engine.
    engine.runAction('add', (d) => d.addEntity({ kind: 'line', a: { x: 0, y: 0 }, b: { x: 100, y: 0 } }));
    const fit = fitGeoref(srcPts, 'similarity', { targetCrs: 'EPSG:32637' });
    expect(fit.ok).toBe(true);
    engine.doc.setControlPoints(srcPts);
    const res = engine.applyGeoreferencing(fit, srcPts, { kind: 'local', crs: null });
    expect(res.ok).toBe(true);
    expect(res.transformed).toBe(1);
    expect(engine.doc.state.crs).toBe('EPSG:32637');
    expect(engine.doc.state.controlPoints).toHaveLength(4);
    const line = engine.doc.entityList()[0].geometry as LineGeometry;
    expect(line.a.x).toBeCloseTo(471400, 8);
    expect(line.b.x).toBeCloseTo(471500, 8);

    await run(engine, [], 'GEOREF');
    expect(opened).toBe(2);
    expect(engine.messages.some((m) => /already georeferenced/i.test(m.text))).toBe(true);

    await run(engine, [], 'UNGEOREF');
    expect(engine.doc.state.crs).toBeNull();
    expect(engine.doc.state.georef).toBeNull();
    const back = engine.doc.entityList()[0].geometry as LineGeometry;
    expect(back.a.x).toBeCloseTo(0, 8);
    expect(back.b.x).toBeCloseTo(100, 8);

    // Undo restores the georeferenced state; redo restores the reverted state.
    engine.undo();
    expect(engine.doc.state.georef?.targetCrs).toBe('EPSG:32637');
    expect((engine.doc.entityList()[0].geometry as LineGeometry).a.x).toBeCloseTo(471400, 8);
    engine.redo();
    expect(engine.doc.state.georef).toBeNull();
    expect(engine.doc.state.crs).toBeNull();

    // Invalid fit is refused.
    const bad = fitGeoref([], 'similarity', { targetCrs: 'EPSG:32637' });
    expect(engine.applyGeoreferencing(bad, [], { kind: 'local', crs: null }).ok).toBe(false);
  });

  it('pickPoint resolves with a typed coordinate and null on Enter, and refuses during an active command', async () => {
    const engine = new DrawingEngine();
    engine.newDrawing('pick');
    const p = engine.pickPoint('pick source');
    expect(engine.promptText).toBe('pick source');
    engine.submitInput('12.5, 34.5');
    const got = await p;
    expect(got).toEqual({ x: 12.5, y: 34.5 });
    expect(engine.promptText).toBe('Command:');

    const cancelled = engine.pickPoint('pick again');
    engine.submitInput('');
    expect(await cancelled).toBeNull();

    // During an active command, pickPoint is refused with a warning.
    const cmd = engine.startCommand('LINE');
    await tick();
    const refused = await engine.pickPoint('blocked');
    expect(refused).toBeNull();
    expect(lastMessage(engine)).toMatch(/Finish or cancel the active command/);
    engine.handleEscape();
    await cmd;
  });

  it('preview is non-destructive and the query commands report the coordinate frame', async () => {
    const engine = new DrawingEngine();
    engine.newDrawing('frame');
    engine.runAction('add', (d) => d.addEntity({ kind: 'point', x: 50, y: 40 }));

    // Local frame wording before any CRS.
    await run(engine, ['0,0', '30,40'], 'DISTANCE');
    expect(lastMessage(engine)).toMatch(/Distance = 50/);
    expect(lastMessage(engine)).toMatch(/Frame: LOCAL drawing coordinates \(no CRS assigned\)/);

    // Preview: engine stores the transform; the document is unchanged.
    const fit = fitGeoref(srcPts, 'similarity', { targetCrs: 'EPSG:32637' });
    engine.setGeorefPreview(fit.transform!);
    expect(engine.georefPreview?.method).toBe('similarity');
    expect(engine.doc.state.crs).toBeNull();
    expect(engine.doc.state.georef).toBeNull();
    expect((engine.doc.entityList()[0].geometry as PointGeometry).x).toBe(50);
    // Preview view covers both the original drawing and the ghost location.
    expect(engine.session.view.center.x).toBeGreaterThan(200000);
    engine.setGeorefPreview(null);
    expect(engine.georefPreview).toBeNull();

    // Apply, then DISTANCE/AREA/MEASURE/ID state the projected grid frame and "not ground".
    expect(engine.applyGeoreferencing(fit, srcPts, { kind: 'local', crs: null }).ok).toBe(true);
    await run(engine, ['471400,998100', '471430,998140'], 'DISTANCE');
    expect(lastMessage(engine)).toMatch(/Distance = 50/);
    expect(lastMessage(engine)).toMatch(/Frame: projected EPSG:32637 grid values, NOT ground values \(georeferenced\)/);
    await run(engine, ['471400,998100', '471430,998100', '471430,998140', ''], 'AREA');
    expect(lastMessage(engine)).toMatch(/Frame: projected EPSG:32637 grid values, NOT ground values \(georeferenced\)/);
    const measureDone = engine.startCommand('MEASURE');
    await tick();
    const pickScreen = engine.worldToScreen(engine.session, { x: 471450, y: 998140 });
    engine.pointerDown(pickScreen, false);
    await measureDone;
    expect(lastMessage(engine)).toMatch(/Frame: projected EPSG:32637 grid values, NOT ground values \(georeferenced\)/);
    await run(engine, ['471424.6278,998179.0724'], 'ID');
    expect(lastMessage(engine)).toMatch(/EPSG:32637/);
    expect(lastMessage(engine)).toMatch(/NOT ground values/);

    // Undo restores local frame wording.
    engine.doc.undo();
    expect(engine.doc.state.georef).toBeNull();
    await run(engine, ['0,0', '3,4'], 'DISTANCE');
    expect(lastMessage(engine)).toMatch(/Frame: LOCAL drawing coordinates/);
  });

  it('refuses georeferencing while a command is active and when target CRS is unsupported at apply', () => {
    const engine = new DrawingEngine();
    engine.newDrawing('guard');
    engine.runAction('add', (d) => d.addEntity({ kind: 'point', x: 1, y: 1 }));
    const fit = fitGeoref(srcPts, 'similarity', { targetCrs: 'EPSG:32637' });
    // Forge a record with an unsupported target CRS: document refuses it atomically.
    const rec = { ...createGeorefRecord(fit, srcPts, 'EPSG:32637', { kind: 'local', crs: null }, null, 0), targetCrs: 'EPSG:3857' };
    const out = engine.doc.applyGeoref(rec);
    expect(out.ok).toBe(false);
    expect(engine.doc.state.crs).toBeNull();
    expect((engine.doc.entityList()[0].geometry as PointGeometry).x).toBe(1);
  });
});
