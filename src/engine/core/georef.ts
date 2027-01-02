/**
 * Georeferencing core: control-point transformations from drawing coordinates to a target CRS.
 *
 * Methods (all fitted by least squares on the enabled control points):
 *   translation — x' = x + tx, y' = y + ty                                (2 parameters)
 *   similarity  — x' = a x - b y + tx, y' = b x + a y + ty                (4 parameters; uniform
 *                 scale + rotation + translation, no reflection; "Helmert" 2D)
 *   affine      — x' = a x + b y + c, y' = d x + e y + f                 (6 parameters)
 *   projective  — x' = (h0 x + h1 y + h2) / (h6 x + h7 y + 1)             (8 parameters; homography
 *                 for scanned maps; h8 fixed to 1)
 *
 * CRS rules:
 *   - This module never assigns or changes a drawing CRS. Source and target CRSs are supplied
 *     explicitly by the caller. Supported CRSs come from the existing CRS engine.
 *   - Target coordinates are in target-CRS units (metres for UTM, degrees for EPSG:4326).
 *   - No control point is dropped silently. Every point enters the fit; outliers are reported.
 */
import {
  areaOfUseWarnings,
  describeCrs,
  transformPoint,
  type CrsInfo,
} from './crs';
import { arcFrom3Points, arcPoint } from './geometry';
import { newId, nowIso } from './ids';
import { parseCsvRows } from './survey';
import type { Geometry } from './types';
import { isLengthUnit, toMeters, type LengthUnit } from './units';
import { dist, type Vec2 } from './vec';

export type GeorefMethod = 'translation' | 'similarity' | 'affine' | 'projective';

export const GEOREF_METHODS: GeorefMethod[] = ['translation', 'similarity', 'affine', 'projective'];

export const GEOREF_METHOD_LABELS: Record<GeorefMethod, string> = {
  translation: '2D translation',
  similarity: '2D similarity / Helmert (scale + rotation + translation)',
  affine: '2D affine (6 parameters)',
  projective: '2D projective / homography (scanned maps)',
};

export const GEOREF_METHOD_PARAMS: Record<GeorefMethod, number> = {
  translation: 2,
  similarity: 4,
  affine: 6,
  projective: 8,
};

/** Minimum number of control points needed to determine each method. */
export const GEOREF_MIN_POINTS: Record<GeorefMethod, number> = {
  translation: 2,
  similarity: 2,
  affine: 3,
  projective: 4,
};

/** Mean Earth radius × π/180: metres per degree, used only for unit plausibility checks. */
const DEGREE_METERS = 111194.9266;

export type GeorefSourceKind = 'local' | 'crs';

export interface GeorefSource {
  kind: GeorefSourceKind;
  /** Canonical CRS code when kind = 'crs', otherwise null. */
  crs: string | null;
}

export interface GeorefTransform {
  method: GeorefMethod;
  /** translation [tx,ty]; similarity [a,b,tx,ty]; affine [a,b,c,d,e,f]; projective [h0..h7]. */
  params: number[];
}

export interface ControlPoint {
  id: string;
  label: string;
  /** Source coordinates: drawing coordinates (local units, or source-CRS units when source is a CRS). */
  sourceX: number;
  sourceY: number;
  /** Target coordinates in target-CRS units (easting/northing in metres, or lon/lat in degrees). */
  targetX: number;
  targetY: number;
}

export interface GeorefResidual {
  id: string;
  label: string;
  source: Vec2;
  target: Vec2;
  predicted: Vec2;
  dx: number;
  dy: number;
  magnitude: number;
  outlier: boolean;
}

export interface GeorefFitOptions {
  targetCrs: string;
  source?: GeorefSource;
  /** Drawing length unit (used for local-source unit plausibility). Default 'm'. */
  drawingUnits?: LengthUnit;
  /** RMS warning threshold in target units. Default: 0.05 m projected, 1e-6° geographic. */
  rmsTolerance?: number;
}

export interface GeorefFitResult {
  ok: boolean;
  method: GeorefMethod;
  transform: GeorefTransform | null;
  residuals: GeorefResidual[];
  /** Total RMS error in target units (sqrt(Σ(dx²+dy²)/dof)); null when dof ≤ 0. */
  rms: number | null;
  rmsX: number | null;
  rmsY: number | null;
  dof: number;
  pointCount: number;
  errors: string[];
  warnings: string[];
  /** Target units per source unit. */
  scale: number | null;
  rotationDeg: number | null;
  determinant: number | null;
  /** Expected target-per-source unit ratio for a 1:1 ground model. */
  expectedUnitScale: number | null;
  targetInfo: CrsInfo | null;
}

// ---- Linear algebra -------------------------------------------------------

/** Solve A x = b (n×n) with Gaussian elimination and partial pivoting. Returns null if singular. */
export function solveLinearSystem(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  if (A.length !== n || A.some((r) => r.length !== n)) return null;
  const M = A.map((row, i) => [...row, b[i]]);
  let maxAbs = 0;
  for (const row of M) for (const v of row) if (Number.isFinite(v)) maxAbs = Math.max(maxAbs, Math.abs(v));
  if (maxAbs === 0) return null;
  const pivTol = 1e-13 * maxAbs;
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    }
    if (!Number.isFinite(M[pivot][col]) || Math.abs(M[pivot][col]) < pivTol) return null;
    if (pivot !== col) {
      const tmp = M[col];
      M[col] = M[pivot];
      M[pivot] = tmp;
    }
    const pv = M[col][col];
    for (let r = col + 1; r < n; r++) {
      const factor = M[r][col] / pv;
      if (factor === 0) continue;
      for (let c = col; c <= n; c++) M[r][c] -= factor * M[col][c];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let sum = M[r][n];
    for (let c = r + 1; c < n; c++) sum -= M[r][c] * x[c];
    const v = sum / M[r][r];
    if (!Number.isFinite(v)) return null;
    x[r] = v;
  }
  return x;
}

// ---- Apply and inspect a transform ---------------------------------------

/** Apply a fitted transformation to one point. Returns NaN coordinates for a zero denominator. */
export function applyGeorefTransform(t: GeorefTransform, p: Vec2): Vec2 {
  const m = t.params;
  switch (t.method) {
    case 'translation':
      return { x: p.x + m[0], y: p.y + m[1] };
    case 'similarity':
      return { x: m[0] * p.x - m[1] * p.y + m[2], y: m[1] * p.x + m[0] * p.y + m[3] };
    case 'affine':
      return { x: m[0] * p.x + m[1] * p.y + m[2], y: m[3] * p.x + m[4] * p.y + m[5] };
    case 'projective': {
      const w = m[6] * p.x + m[7] * p.y + 1;
      if (!Number.isFinite(w) || Math.abs(w) < 1e-14) return { x: Number.NaN, y: Number.NaN };
      return {
        x: (m[0] * p.x + m[1] * p.y + m[2]) / w,
        y: (m[3] * p.x + m[4] * p.y + m[5]) / w,
      };
    }
  }
}

/** Local Jacobian of the transformation at a point: u = a x + b y + c, v = d x + e y + f (locally). */
export function georefJacobian(t: GeorefTransform, p: Vec2): { a: number; b: number; d: number; e: number } {
  const m = t.params;
  switch (t.method) {
    case 'translation':
      return { a: 1, b: 0, d: 0, e: 1 };
    case 'similarity':
      return { a: m[0], b: -m[1], d: m[1], e: m[0] };
    case 'affine':
      return { a: m[0], b: m[1], d: m[3], e: m[4] };
    case 'projective': {
      const w = m[6] * p.x + m[7] * p.y + 1;
      if (!Number.isFinite(w) || Math.abs(w) < 1e-14) {
        return { a: Number.NaN, b: Number.NaN, d: Number.NaN, e: Number.NaN };
      }
      const u = m[0] * p.x + m[1] * p.y + m[2];
      const v = m[3] * p.x + m[4] * p.y + m[5];
      const w2 = w * w;
      return {
        a: (m[0] * w - m[6] * u) / w2,
        b: (m[1] * w - m[7] * u) / w2,
        d: (m[3] * w - m[6] * v) / w2,
        e: (m[4] * w - m[7] * v) / w2,
      };
    }
  }
}

export function georefLocalScale(t: GeorefTransform, p: Vec2): number {
  const j = georefJacobian(t, p);
  const det = j.a * j.e - j.b * j.d;
  return Number.isFinite(det) ? Math.sqrt(Math.abs(det)) : Number.NaN;
}

export function georefLocalRotationRad(t: GeorefTransform, p: Vec2): number {
  const j = georefJacobian(t, p);
  return Math.atan2(j.d - j.b, j.a + j.e);
}

export function georefRotationDeg(t: GeorefTransform): number | null {
  const p = transformCentroid(t);
  return p ? (georefLocalRotationRad(t, p) * 180) / Math.PI : null;
}

function transformCentroid(t: GeorefTransform): Vec2 | null {
  if (t.method === 'similarity' || t.method === 'affine' || t.method === 'translation') {
    return { x: 0, y: 0 };
  }
  return null;
}

/** Invert a fitted transformation exactly (returns null when it is singular or invalid). */
export function invertGeorefTransform(t: GeorefTransform): GeorefTransform | null {
  const m = t.params;
  switch (t.method) {
    case 'translation':
      return { method: 'translation', params: [-m[0], -m[1]] };
    case 'similarity': {
      const [a, b, tx, ty] = m;
      const s2 = a * a + b * b;
      if (!(s2 > 1e-24) || !Number.isFinite(s2)) return null;
      // Inverse of q = (a+ib) z + t: z = (conj(a+ib)/s2)(q - t)
      const ia = a / s2;
      const ib = -b / s2;
      return { method: 'similarity', params: [ia, ib, -(ia * tx - ib * ty), -(ib * tx + ia * ty)] };
    }
    case 'affine': {
      const [a, b, c, d, e, f] = m;
      const det = a * e - b * d;
      if (!Number.isFinite(det) || Math.abs(det) < 1e-24) return null;
      const ia = e / det;
      const ib = -b / det;
      const id = -d / det;
      const ie = a / det;
      return {
        method: 'affine',
        params: [ia, ib, -(ia * c + ib * f), id, ie, -(id * c + ie * f)],
      };
    }
    case 'projective': {
      const H = [
        [m[0], m[1], m[2]],
        [m[3], m[4], m[5]],
        [m[6], m[7], 1],
      ];
      const inv = invert3x3(H);
      if (!inv) return null;
      if (!Number.isFinite(inv[2][2]) || Math.abs(inv[2][2]) < 1e-15) return null;
      const k = inv[2][2];
      return {
        method: 'projective',
        params: [
          inv[0][0] / k,
          inv[0][1] / k,
          inv[0][2] / k,
          inv[1][0] / k,
          inv[1][1] / k,
          inv[1][2] / k,
          inv[2][0] / k,
          inv[2][1] / k,
        ],
      };
    }
  }
}

function invert3x3(H: number[][]): number[][] | null {
  const [a, b, c] = H[0];
  const [d, e, f] = H[1];
  const [g, h, i] = H[2];
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-24) return null;
  return [
    [A / det, -(b * i - c * h) / det, (b * f - c * e) / det],
    [B / det, (a * i - c * g) / det, -(a * f - c * d) / det],
    [C / det, -(a * h - b * g) / det, (a * e - b * d) / det],
  ];
}

// ---- Geometry transformation ---------------------------------------------

export interface GeorefGeometryResult {
  geometry: Geometry;
  /** True for circles and arcs, whose curvature is approximated locally. */
  approximated: boolean;
}

/**
 * Transform one drawing geometry with a fitted georeferencing transform.
 * Points, lines, polylines and text anchors are transformed exactly (point by point).
 * Circles keep a locally scaled radius; arcs are rebuilt from three transformed points.
 * Elevation (z) is not changed by the 2D transformation.
 */
export function transformGeometryGeoref(g: Geometry, t: GeorefTransform): GeorefGeometryResult {
  const P = (p: Vec2): Vec2 => {
    const q = applyGeorefTransform(t, p);
    if (!Number.isFinite(q.x) || !Number.isFinite(q.y)) {
      throw new Error('A geometry point fell on the singularity of the transformation.');
    }
    return q;
  };
  switch (g.kind) {
    case 'point': {
      const q = P({ x: g.x, y: g.y });
      return {
        geometry: { kind: 'point', x: q.x, y: q.y, ...(g.z !== undefined ? { z: g.z } : {}) },
        approximated: false,
      };
    }
    case 'line':
      return { geometry: { kind: 'line', a: P(g.a), b: P(g.b) }, approximated: false };
    case 'polyline':
      return {
        geometry: { kind: 'polyline', vertices: g.vertices.map(P), closed: g.closed },
        approximated: false,
      };
    case 'text': {
      const at = P(g.at);
      const s = georefLocalScale(t, g.at);
      const rot = georefLocalRotationRad(t, g.at);
      if (!Number.isFinite(s) || s <= 0) throw new Error('Text scale is not finite.');
      return {
        geometry: { kind: 'text', at, text: g.text, height: g.height * s, rotation: g.rotation + rot },
        approximated: false,
      };
    }
    case 'circle': {
      const c = P(g.c);
      const east = P({ x: g.c.x + g.r, y: g.c.y });
      const r = dist(c, east);
      if (!(r > 1e-12)) throw new Error('A circle collapsed to zero radius during the transformation.');
      return { geometry: { kind: 'circle', c, r }, approximated: true };
    }
    case 'arc': {
      const s = P(arcPoint(g, 0));
      const m = P(arcPoint(g, 0.5));
      const e = P(arcPoint(g, 1));
      const arc = arcFrom3Points(s, m, e);
      if (!arc) throw new Error('An arc became degenerate during the transformation.');
      return { geometry: arc, approximated: true };
    }
    case 'hatch': {
      const boundary = g.boundary.map(P);
      const p0 = g.boundary[0] ?? { x: 0, y: 0 };
      const scale = georefLocalScale(t, p0);
      return {
        geometry: { ...g, boundary, spacing: g.spacing * (Number.isFinite(scale) && scale > 0 ? scale : 1) },
        approximated: true,
      };
    }
    case 'dimension': {
      const a = P(g.a);
      const b = P(g.b);
      const scale = georefLocalScale(t, g.a);
      if (!Number.isFinite(scale) || scale <= 0) throw new Error('Dimension scale is not finite.');
      return {
        geometry: { ...g, a, b, offset: g.offset * scale, height: g.height * scale },
        approximated: true,
      };
    }
  }
}

// ---- Fitting --------------------------------------------------------------

interface FitInternal {
  params: number[] | null;
  reason?: string;
}

function fitTranslation(src: Vec2[], tgt: Vec2[]): FitInternal {
  const n = src.length;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i++) {
    sx += tgt[i].x - src[i].x;
    sy += tgt[i].y - src[i].y;
  }
  return { params: [sx / n, sy / n] };
}

function fitSimilarity(src: Vec2[], tgt: Vec2[]): FitInternal {
  const n = src.length;
  let mpx = 0;
  let mpy = 0;
  let mqx = 0;
  let mqy = 0;
  for (let i = 0; i < n; i++) {
    mpx += src[i].x;
    mpy += src[i].y;
    mqx += tgt[i].x;
    mqy += tgt[i].y;
  }
  mpx /= n;
  mpy /= n;
  mqx /= n;
  mqy /= n;
  let numA = 0;
  let numB = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    const px = src[i].x - mpx;
    const py = src[i].y - mpy;
    const qx = tgt[i].x - mqx;
    const qy = tgt[i].y - mqy;
    numA += px * qx + py * qy;
    numB += px * qy - py * qx;
    den += px * px + py * py;
  }
  if (!(den > 1e-18) || !Number.isFinite(den)) {
    return { params: null, reason: 'the source control points coincide (zero spread).' };
  }
  const a = numA / den;
  const b = numB / den;
  if (!Number.isFinite(a) || !Number.isFinite(b) || Math.hypot(a, b) < 1e-15) {
    return { params: null, reason: 'the fitted scale is zero (degenerate similarity).' };
  }
  const tx = mqx - (a * mpx - b * mpy);
  const ty = mqy - (b * mpx + a * mpy);
  return { params: [a, b, tx, ty] };
}

function fitAffine(src: Vec2[], tgt: Vec2[]): FitInternal {
  const S = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const bx = [0, 0, 0];
  const by = [0, 0, 0];
  for (let i = 0; i < src.length; i++) {
    const v = [src[i].x, src[i].y, 1];
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) S[r][c] += v[r] * v[c];
      bx[r] += v[r] * tgt[i].x;
      by[r] += v[r] * tgt[i].y;
    }
  }
  const sx = solveLinearSystem(S, bx);
  const sy = solveLinearSystem(S, by);
  if (!sx || !sy) return { params: null, reason: 'the source control points are collinear or coincident (singular normal equations).' };
  return { params: [sx[0], sx[1], sx[2], sy[0], sy[1], sy[2]] };
}

function fitProjective(src: Vec2[], tgt: Vec2[]): FitInternal {
  const N = 8;
  const A: number[][] = Array.from({ length: N }, () => new Array<number>(N).fill(0));
  const b = new Array<number>(N).fill(0);
  for (let i = 0; i < src.length; i++) {
    const x = src[i].x;
    const y = src[i].y;
    const qx = tgt[i].x;
    const qy = tgt[i].y;
    const rows: [number[], number][] = [
      [[x, y, 1, 0, 0, 0, -qx * x, -qx * y], qx],
      [[0, 0, 0, x, y, 1, -qy * x, -qy * y], qy],
    ];
    for (const [row, rhs] of rows) {
      for (let r = 0; r < N; r++) {
        if (row[r] === 0) continue;
        b[r] += row[r] * rhs;
        for (let c = 0; c < N; c++) A[r][c] += row[r] * row[c];
      }
    }
  }
  const h = solveLinearSystem(A, b);
  if (!h) {
    return { params: null, reason: 'the control points do not determine a projective transformation (singular or collinear configuration).' };
  }
  if (h.some((v) => !Number.isFinite(v))) return { params: null, reason: 'the projective solution is not finite.' };
  // Denominator must not vanish or change sign at the control points.
  let sign = 0;
  for (const p of src) {
    const w = h[6] * p.x + h[7] * p.y + 1;
    if (Math.abs(w) < 1e-12) {
      return { params: null, reason: 'a control point lies on the singularity line of the projective transformation.' };
    }
    const s = Math.sign(w);
    if (sign === 0) sign = s;
    else if (s !== sign) {
      return { params: null, reason: 'the projective transformation folds over the control points (denominator changes sign).' };
    }
  }
  return { params: h };
}

function covarianceMinEigenRatio(points: Vec2[]): { ratio: number; spread: number } {
  const n = points.length;
  let mx = 0;
  let my = 0;
  for (const p of points) {
    mx += p.x;
    my += p.y;
  }
  mx /= n;
  my /= n;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (const p of points) {
    const dx = p.x - mx;
    const dy = p.y - my;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }
  sxx /= n;
  sxy /= n;
  syy /= n;
  const tr = sxx + syy;
  const det = sxx * syy - sxy * sxy;
  const disc = Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
  const l1 = tr / 2 + disc;
  const l2 = Math.max(0, tr / 2 - disc);
  return { ratio: l1 > 0 ? l2 / l1 : 0, spread: Math.sqrt(Math.max(l1, 0)) };
}

/** Minimum normalized triangle area over all triples (detects any three collinear points). */
function minTriangleAreaRatio(points: Vec2[]): number {
  const n = points.length;
  if (n < 3) return Infinity;
  if (n > 40) return 1; // skip the O(n^3) check for large sets; PCA and the solver checks still apply
  const { spread } = covarianceMinEigenRatio(points);
  if (!(spread > 0)) return 0;
  let minArea = Infinity;
  for (let i = 0; i < n - 2; i++) {
    for (let j = i + 1; j < n - 1; j++) {
      for (let k = j + 1; k < n; k++) {
        const ax = points[j].x - points[i].x;
        const ay = points[j].y - points[i].y;
        const bx = points[k].x - points[i].x;
        const by = points[k].y - points[i].y;
        const area = Math.abs(ax * by - ay * bx) / 2;
        if (area < minArea) minArea = area;
      }
    }
  }
  return minArea / (spread * spread);
}

function sourceUnitMeters(kind: GeorefSourceKind, crsCode: string | null, drawingUnits: LengthUnit): number | null {
  if (kind === 'local') return toMeters(1, drawingUnits);
  if (!crsCode) return null;
  try {
    const info = describeCrs(crsCode);
    return info.kind === 'geographic' ? DEGREE_METERS : 1;
  } catch {
    return null;
  }
}

function numberText(v: number, digits = 4): string {
  return Number.isFinite(v) ? v.toFixed(digits) : String(v);
}

/**
 * Fit a georeferencing transformation to control points and evaluate residuals.
 * All supplied points take part in the fit. Invalid input is reported, never dropped silently.
 */
export function fitGeoref(pointsInput: ControlPoint[], method: GeorefMethod, opts: GeorefFitOptions): GeorefFitResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const emptyResult = (targetInfo: CrsInfo | null): GeorefFitResult => ({
    ok: false,
    method,
    transform: null,
    residuals: [],
    rms: null,
    rmsX: null,
    rmsY: null,
    dof: 0,
    pointCount: pointsInput.length,
    errors,
    warnings,
    scale: null,
    rotationDeg: null,
    determinant: null,
    expectedUnitScale: null,
    targetInfo,
  });

  // Target CRS validation (explicit; no default CRS).
  let targetInfo: CrsInfo | null = null;
  if (!opts.targetCrs || !opts.targetCrs.trim()) {
    errors.push('Target CRS is not set. Select the target CRS explicitly.');
  } else {
    try {
      targetInfo = describeCrs(opts.targetCrs);
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  // Source CRS validation when the source is a CRS (not local coordinates).
  const source: GeorefSource = opts.source ?? { kind: 'local', crs: null };
  let sourceInfo: CrsInfo | null = null;
  if (source.kind === 'crs') {
    if (!source.crs) {
      errors.push('Source CRS is not set. Select a source CRS or choose local coordinates explicitly.');
    } else {
      try {
        sourceInfo = describeCrs(source.crs);
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
      }
    }
  }

  if (pointsInput.length < GEOREF_MIN_POINTS[method]) {
    errors.push(
      `Insufficient control points: ${GEOREF_METHOD_LABELS[method]} needs at least ${GEOREF_MIN_POINTS[method]} points; ${pointsInput.length} given (parameter count ${GEOREF_METHOD_PARAMS[method]}).`,
    );
  }

  const bad = pointsInput.find(
    (p) =>
      ![p.sourceX, p.sourceY, p.targetX, p.targetY].every((v) => typeof v === 'number' && Number.isFinite(v)),
  );
  if (bad) {
    errors.push(`Control point "${bad.label || bad.id}" has non-numeric coordinates. Fix or delete it before fitting.`);
  }

  if (errors.length || !targetInfo) return emptyResult(targetInfo);

  const n = pointsInput.length;
  const src: Vec2[] = pointsInput.map((p) => ({ x: p.sourceX, y: p.sourceY }));
  const tgt: Vec2[] = pointsInput.map((p) => ({ x: p.targetX, y: p.targetY }));
  const paramsCount = GEOREF_METHOD_PARAMS[method];
  const dof = 2 * n - paramsCount;

  // Control point configuration checks.
  const { ratio: eigenRatio, spread } = covarianceMinEigenRatio(src);
  if (!(spread > 0)) {
    errors.push('Degenerate control point configuration: all source control points coincide (zero spread).');
  } else if (eigenRatio < 1e-10) {
    const msg = `Collinear control points: all ${n} source control points lie on one line, so the configuration in the perpendicular direction is unconstrained.`;
    if (method === 'affine' || method === 'projective') errors.push(msg);
    else warnings.push(msg);
  }
  if ((method === 'affine' || method === 'projective') && spread > 0) {
    const tri = minTriangleAreaRatio(src);
    if (tri < 1e-6) {
      errors.push(
        `Degenerate control point configuration: at least three source control points are collinear or coincident (normalized triangle area ${tri.toExponential(2)}). Add points spread in both directions.`,
      );
    }
  }
  if (dof < 0 && pointsInput.length >= GEOREF_MIN_POINTS[method]) {
    errors.push(`Insufficient control points: this configuration leaves ${-dof} degrees of freedom unconstrained.`);
  }
  if (errors.length) return emptyResult(targetInfo);

  let fitted: FitInternal;
  switch (method) {
    case 'translation':
      fitted = fitTranslation(src, tgt);
      break;
    case 'similarity':
      fitted = fitSimilarity(src, tgt);
      break;
    case 'affine':
      fitted = fitAffine(src, tgt);
      break;
    case 'projective':
      fitted = fitProjective(src, tgt);
      break;
  }
  if (!fitted.params || fitted.params.some((v) => !Number.isFinite(v))) {
    errors.push(`Degenerate transformation: ${fitted.reason ?? 'the solution is not finite.'}`);
    return emptyResult(targetInfo);
  }
  const transform: GeorefTransform = { method, params: fitted.params };

  // Scale, rotation, determinant.
  const centroid = src.reduce((acc, p) => ({ x: acc.x + p.x / n, y: acc.y + p.y / n }), { x: 0, y: 0 });
  let scale: number;
  let rotationRad: number;
  let determinant: number;
  if (method === 'translation') {
    scale = 1;
    rotationRad = 0;
    determinant = 1;
  } else if (method === 'similarity') {
    const [a, b] = fitted.params;
    scale = Math.hypot(a, b);
    rotationRad = Math.atan2(b, a);
    determinant = a * a + b * b;
  } else if (method === 'affine') {
    const [a, b, , d, e] = fitted.params;
    determinant = a * e - b * d;
    scale = Math.sqrt(Math.abs(determinant));
    rotationRad = Math.atan2(d - b, a + e);
    if (Math.abs(determinant) < 1e-18) {
      errors.push('Degenerate transformation: the affine matrix is singular (zero area scale).');
      return emptyResult(targetInfo);
    }
    if (determinant < 0) warnings.push('The affine transformation includes a reflection (negative determinant). Check the point order.');
  } else {
    const j = georefJacobian(transform, centroid);
    determinant = j.a * j.e - j.b * j.d;
    if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-18) {
      errors.push('Degenerate transformation: the projective transformation is singular at the control point centroid.');
      return emptyResult(targetInfo);
    }
    scale = Math.sqrt(Math.abs(determinant));
    rotationRad = Math.atan2(j.d - j.b, j.a + j.e);
  }
  if (!Number.isFinite(scale) || scale <= 0) {
    errors.push('Degenerate transformation: the scale factor is not a positive finite number.');
    return emptyResult(targetInfo);
  }

  const scaleCrsUnits = scale;
  const srcUnit = sourceUnitMeters(source.kind, sourceInfo?.code ?? null, opts.drawingUnits ?? 'm');
  const tgtUnit = targetInfo.kind === 'geographic' ? DEGREE_METERS : 1;
  let expected: number | null = null;
  if (srcUnit && srcUnit > 0) {
    // Scale is (target units per source unit). 1 source unit = srcUnit metres = srcUnit / tgtUnit target units.
    expected = srcUnit / tgtUnit;
    const ratio = scaleCrsUnits / expected;
    if (!Number.isFinite(ratio) || ratio < 0.01 || ratio > 100) {
      errors.push(
        `Implausible scale factor: the fitted transformation scales coordinates by ×${numberText(ratio, 6)} (scale ${numberText(scaleCrsUnits, 6)} target units per source unit; expected about ${numberText(expected, 6)} for a 1:1 ground model from ${source.kind === 'local' ? `drawing unit "${opts.drawingUnits ?? 'm'}"` : `source ${sourceInfo?.code}`} to ${targetInfo.code}). Check the source and target units and CRS.`,
      );
    } else if (ratio < 0.5 || ratio > 2) {
      warnings.push(
        `Scale differs from unity: ×${numberText(ratio, 4)} relative to the expected unit ratio. Confirm that the source and target coordinates use the stated units and CRS.`,
      );
    }
  }

  if (sourceInfo && targetInfo && sourceInfo.code === targetInfo.code) {
    warnings.push(
      `Source and target CRS are the same (${targetInfo.code}). Georeferencing will refit the drawing inside that CRS; it is not a CRS conversion.`,
    );
  }
  if (sourceInfo && targetInfo && sourceInfo.code !== targetInfo.code) {
    warnings.push(
      `Source CRS ${sourceInfo.code} differs from target CRS ${targetInfo.code}. The fit maps source-CRS coordinates to target-CRS coordinates from the control points; it is not the same as the CRS reprojection command.`,
    );
  }
  if (targetInfo.kind === 'geographic') {
    warnings.push(
      `Target CRS ${targetInfo.code} is geographic (degrees). The fit is computed in degrees; scale is in degrees per source unit. For metric engineering measurements, use a projected target CRS (for example EPSG:32637 or EPSG:32638).`,
    );
  }
  if (dof === 0) {
    warnings.push('No redundancy: the number of control points equals the number of parameters, so residuals are zero by construction and RMS is not meaningful.');
  }

  // Residuals (all points, never dropped).
  const residuals: GeorefResidual[] = pointsInput.map((p, i) => {
    const predicted = applyGeorefTransform(transform, src[i]);
    const dx = tgt[i].x - predicted.x;
    const dy = tgt[i].y - predicted.y;
    return {
      id: p.id,
      label: p.label,
      source: src[i],
      target: tgt[i],
      predicted,
      dx,
      dy,
      magnitude: Math.hypot(dx, dy),
      outlier: false,
    };
  });

  let rms: number | null = null;
  let rmsX: number | null = null;
  let rmsY: number | null = null;
  if (dof > 0) {
    let sum = 0;
    let sumX = 0;
    let sumY = 0;
    for (const r of residuals) {
      sum += r.dx * r.dx + r.dy * r.dy;
      sumX += r.dx * r.dx;
      sumY += r.dy * r.dy;
    }
    rms = Math.sqrt(sum / dof);
    rmsX = Math.sqrt(sumX / (dof / 2));
    rmsY = Math.sqrt(sumY / (dof / 2));
    if (rms > 0 && Number.isFinite(rms)) {
      const threshold = 2.5 * rms;
      for (const r of residuals) r.outlier = r.magnitude > threshold;
    }
  }

  const tolerance = opts.rmsTolerance ?? (targetInfo.kind === 'geographic' ? 1e-6 : 0.05);
  const unitLabel = targetInfo.kind === 'geographic' ? '°' : 'm';
  if (rms !== null && rms > tolerance) {
    warnings.push(
      `Large residual error: RMS = ${numberText(rms, 6)} ${unitLabel}, above the warning tolerance ${numberText(tolerance, 6)} ${unitLabel}. Check the control points and the selected method.`,
    );
  }
  const outlierList = residuals.filter((r) => r.outlier);
  if (outlierList.length) {
    warnings.push(
      `Possible outlier(s): ${outlierList.map((r) => `"${r.label || r.id}" (residual ${numberText(r.magnitude, 4)} ${unitLabel})`).join(', ')} exceed 2.5 × RMS. They were kept in the fit; inspect or correct them.`,
    );
  }

  // Area-of-use and plausible-range checks.
  for (const p of pointsInput) {
    const name = p.label || p.id;
    for (const w of areaOfUseWarnings({ x: p.targetX, y: p.targetY }, targetInfo.code)) {
      warnings.push(`Control point "${name}" (target): ${w}`);
    }
    if (sourceInfo) {
      for (const w of areaOfUseWarnings({ x: p.sourceX, y: p.sourceY }, sourceInfo.code)) {
        warnings.push(`Control point "${name}" (source): ${w}`);
      }
    }
  }

  return {
    ok: errors.length === 0,
    method,
    transform: errors.length === 0 ? transform : null,
    residuals,
    rms,
    rmsX,
    rmsY,
    dof,
    pointCount: n,
    errors,
    warnings: dedupe(warnings),
    scale: scaleCrsUnits,
    rotationDeg: (rotationRad * 180) / Math.PI,
    determinant,
    expectedUnitScale: expected,
    targetInfo,
  };
}

function dedupe(list: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of list) {
    if (seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

/** Human-readable transformation parameters for the UI and audit trail. */
export function describeGeorefTransform(t: GeorefTransform): string[] {
  const m = t.params;
  const f = (v: number) => (Number.isFinite(v) ? Number(v.toPrecision(12)).toString() : String(v));
  switch (t.method) {
    case 'translation':
      return [`tx = ${f(m[0])}`, `ty = ${f(m[1])}`];
    case 'similarity': {
      const s = Math.hypot(m[0], m[1]);
      const deg = (Math.atan2(m[1], m[0]) * 180) / Math.PI;
      return [
        `a = ${f(m[0])}, b = ${f(m[1])}   (x' = a·x − b·y + tx,  y' = b·x + a·y + ty)`,
        `scale = ${f(s)}, rotation = ${f(deg)}°, tx = ${f(m[2])}, ty = ${f(m[3])}`,
      ];
    }
    case 'affine':
      return [
        `x' = ${f(m[0])}·x + ${f(m[1])}·y + ${f(m[2])}`,
        `y' = ${f(m[3])}·x + ${f(m[4])}·y + ${f(m[5])}`,
      ];
    case 'projective':
      return [
        `x' = (${f(m[0])}·x + ${f(m[1])}·y + ${f(m[2])}) / (${f(m[6])}·x + ${f(m[7])}·y + 1)`,
        `y' = (${f(m[3])}·x + ${f(m[4])}·y + ${f(m[5])}) / (${f(m[6])}·x + ${f(m[7])}·y + 1)`,
      ];
  }
}

// ---- Applied georeferencing record ---------------------------------------

export interface GeorefRecord {
  method: GeorefMethod;
  source: GeorefSource;
  targetCrs: string;
  /** CRS of the drawing before georeferencing (null when local / not set). */
  previousCrs: string | null;
  /** Drawing length unit before georeferencing (restored by Revert). */
  previousUnits: LengthUnit;
  transform: GeorefTransform;
  /** Exact inverse used to un-apply the transformation; null when not invertible. */
  inverse: GeorefTransform | null;
  controlPoints: ControlPoint[];
  residuals: GeorefResidual[];
  rms: number | null;
  dof: number;
  scale: number | null;
  rotationDeg: number | null;
  appliedAt: string;
  /** Number of circles/arcs whose curvature was approximated locally. */
  approximatedCurves: number;
}

/** Build an applied record from a successful fit result. */
export function createGeorefRecord(
  result: GeorefFitResult,
  controlPoints: ControlPoint[],
  targetCrs: string,
  source: GeorefSource,
  previousCrs: string | null,
  approximatedCurves = 0,
  previousUnits: LengthUnit = 'm',
): GeorefRecord {
  if (!result.ok || !result.transform) {
    throw new Error('Cannot create a georeferencing record from an unsuccessful fit.');
  }
  const target = describeCrs(targetCrs).code;
  return {
    method: result.method,
    source: source.kind === 'crs' && source.crs ? { kind: 'crs', crs: describeCrs(source.crs).code } : { kind: 'local', crs: null },
    targetCrs: target,
    previousCrs,
    previousUnits,
    transform: { method: result.transform.method, params: [...result.transform.params] },
    inverse: invertGeorefTransform(result.transform),
    controlPoints: controlPoints.map((p) => ({ ...p })),
    residuals: result.residuals.map((r) => ({ ...r, source: { ...r.source }, target: { ...r.target }, predicted: { ...r.predicted } })),
    rms: result.rms,
    dof: result.dof,
    scale: result.scale,
    rotationDeg: result.rotationDeg,
    appliedAt: nowIso(),
    approximatedCurves,
  };
}

/** Validate a georeferencing record loaded from a file. Returns null when unusable. */
export function sanitizeGeorefRecord(raw: unknown, warnings: string[]): GeorefRecord | null {
  if (!raw || typeof raw !== 'object') {
    warnings.push('Georeferencing record was invalid and was ignored.');
    return null;
  }
  const r = raw as Partial<GeorefRecord>;
  if (!r.method || !GEOREF_METHODS.includes(r.method)) {
    warnings.push('Georeferencing record has an unknown method and was ignored.');
    return null;
  }
  if (!r.transform || r.transform.method !== r.method || !Array.isArray(r.transform.params) || r.transform.params.length !== GEOREF_METHOD_PARAMS[r.method] || !r.transform.params.every((v) => typeof v === 'number' && Number.isFinite(v))) {
    warnings.push('Georeferencing record has invalid transformation parameters and was ignored.');
    return null;
  }
  let targetCrs: string;
  try {
    targetCrs = typeof r.targetCrs === 'string' ? describeCrs(r.targetCrs).code : '';
  } catch {
    targetCrs = '';
  }
  if (!targetCrs) {
    warnings.push('Georeferencing record has an unsupported or missing target CRS and was ignored.');
    return null;
  }
  const points = Array.isArray(r.controlPoints)
    ? r.controlPoints.filter(
        (p): p is ControlPoint =>
          !!p && typeof p === 'object' && typeof p.id === 'string' && [p.sourceX, p.sourceY, p.targetX, p.targetY].every((v) => typeof v === 'number' && Number.isFinite(v)),
      )
    : [];
  const residuals: GeorefResidual[] = Array.isArray(r.residuals)
    ? r.residuals
        .filter((x) => x && typeof x === 'object' && typeof x.id === 'string' && Number.isFinite(x.dx) && Number.isFinite(x.dy))
        .map((x) => ({
          id: x.id,
          label: typeof x.label === 'string' ? x.label : '',
          source: x.source ?? { x: 0, y: 0 },
          target: x.target ?? { x: 0, y: 0 },
          predicted: x.predicted ?? { x: 0, y: 0 },
          dx: x.dx,
          dy: x.dy,
          magnitude: Number.isFinite(x.magnitude) ? x.magnitude : Math.hypot(x.dx, x.dy),
          outlier: x.outlier === true,
        }))
    : [];
  const invRaw = r.inverse;
  let inverse: GeorefTransform | null = null;
  if (invRaw && gIsTransform(invRaw)) inverse = { method: invRaw.method, params: [...invRaw.params] };
  return {
    method: r.method,
    source: r.source && r.source.kind === 'crs' && typeof r.source.crs === 'string' ? { kind: 'crs', crs: r.source.crs } : { kind: 'local', crs: null },
    targetCrs,
    previousCrs: typeof r.previousCrs === 'string' ? r.previousCrs : null,
    previousUnits: isLengthUnit(r.previousUnits) ? r.previousUnits : 'm',
    transform: { method: r.transform.method, params: [...r.transform.params] },
    inverse,
    controlPoints: points.map((p) => ({ ...p })),
    residuals,
    rms: typeof r.rms === 'number' && Number.isFinite(r.rms) ? r.rms : null,
    dof: typeof r.dof === 'number' && Number.isFinite(r.dof) ? r.dof : 0,
    scale: typeof r.scale === 'number' && Number.isFinite(r.scale) ? r.scale : null,
    rotationDeg: typeof r.rotationDeg === 'number' && Number.isFinite(r.rotationDeg) ? r.rotationDeg : null,
    appliedAt: typeof r.appliedAt === 'string' ? r.appliedAt : nowIso(),
    approximatedCurves: typeof r.approximatedCurves === 'number' && Number.isFinite(r.approximatedCurves) ? r.approximatedCurves : 0,
  };
}

function gIsTransform(v: unknown): v is GeorefTransform {
  if (!v || typeof v !== 'object') return false;
  const t = v as Partial<GeorefTransform>;
  return (
    !!t.method &&
    GEOREF_METHODS.includes(t.method) &&
    Array.isArray(t.params) &&
    t.params.length === GEOREF_METHOD_PARAMS[t.method] &&
    t.params.every((x) => typeof x === 'number' && Number.isFinite(x))
  );
}

// ---- Control point CSV ----------------------------------------------------

export const CONTROL_POINT_CSV_HEADER = ['Label', 'SourceX', 'SourceY', 'TargetX', 'TargetY'];

function cpCsvCell(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** Format control points as CSV at full precision. */
export function formatControlPointsCsv(points: ControlPoint[]): string {
  const lines = [CONTROL_POINT_CSV_HEADER.join(',')];
  for (const p of points) {
    lines.push([cpCsvCell(p.label), String(p.sourceX), String(p.sourceY), String(p.targetX), String(p.targetY)].join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

const CP_ALIASES: Record<'label' | 'sourceX' | 'sourceY' | 'targetX' | 'targetY', string[]> = {
  label: ['label', 'name', 'point', 'id', 'pointid', 'pt', 'pointno'],
  sourceX: ['sourcex', 'srcx', 'sx', 'localx', 'drawingx', 'x'],
  sourceY: ['sourcey', 'srcy', 'sy', 'localy', 'drawingy', 'y'],
  targetX: ['targetx', 'tx', 'easting', 'east', 'targete', 'e'],
  targetY: ['targety', 'ty', 'northing', 'north', 'targetn', 'n'],
};

/**
 * Parse control points from CSV. Expected columns (with common aliases):
 * Label, SourceX, SourceY, TargetX, TargetY. A header row is detected automatically.
 */
export function parseControlPointsCsv(text: string): { points: ControlPoint[]; errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const rows = parseCsvRows(text);
  if (!rows.length) return { points: [], errors: ['The CSV file is empty.'], warnings };
  const first = rows[0];
  const norm = first.map((c) => c.trim().toLowerCase().replace(/[^a-z0-9]/g, ''));
  const isNum = (s: string) => s.trim() !== '' && Number.isFinite(Number(s));
  // A first row with numeric coordinates in the four coordinate columns is data (headerless file).
  const numericTail = first.length >= 5 && first.slice(1, 5).every(isNum);
  const hasHeader = !numericTail && first.some((c) => c.trim() !== '' && !isNum(c));
  let col: Record<'label' | 'sourceX' | 'sourceY' | 'targetX' | 'targetY', number>;
  let dataRows: { cells: string[]; line: number }[];
  if (hasHeader) {
    col = { label: -1, sourceX: -1, sourceY: -1, targetX: -1, targetY: -1 };
    const used = new Set<number>();
    (Object.keys(CP_ALIASES) as (keyof typeof CP_ALIASES)[]).forEach((field) => {
      for (const alias of CP_ALIASES[field]) {
        const idx = norm.findIndex((h, i) => !used.has(i) && h === alias);
        if (idx >= 0) {
          col[field] = idx;
          used.add(idx);
          break;
        }
      }
    });
    dataRows = rows.slice(1).map((cells, i) => ({ cells, line: i + 2 }));
  } else {
    col = { label: 0, sourceX: 1, sourceY: 2, targetX: 3, targetY: 4 };
    dataRows = rows.map((cells, i) => ({ cells, line: i + 1 }));
  }
  if (col.sourceX < 0 || col.sourceY < 0 || col.targetX < 0 || col.targetY < 0) {
    const missing = (['sourceX', 'sourceY', 'targetX', 'targetY'] as const).filter((f) => col[f] < 0);
    errors.push(
      `Control point CSV is missing required column(s): ${missing.map((f) => (f === 'sourceX' ? 'SourceX' : f === 'sourceY' ? 'SourceY' : f === 'targetX' ? 'TargetX' : 'TargetY')).join(', ')}. Expected header: Label,SourceX,SourceY,TargetX,TargetY.`,
    );
    return { points: [], errors, warnings };
  }
  const cell = (cells: string[], idx: number) => (idx >= 0 && idx < cells.length ? cells[idx].trim() : '');
  const points: ControlPoint[] = [];
  for (const { cells, line } of dataRows) {
    if (!cells.some((c) => c.trim() !== '')) continue;
    const rawX = cell(cells, col.sourceX);
    const rawY = cell(cells, col.sourceY);
    const rawTx = cell(cells, col.targetX);
    const rawTy = cell(cells, col.targetY);
    const nums = [rawX, rawY, rawTx, rawTy].map((s) => (s === '' ? Number.NaN : Number(s)));
    if (!nums.every(Number.isFinite)) {
      errors.push(`Row ${line}: source/target coordinates must all be numbers. Row skipped.`);
      continue;
    }
    points.push({
      id: newId('cp'),
      label: cell(cells, col.label) || `CP${line}`,
      sourceX: nums[0],
      sourceY: nums[1],
      targetX: nums[2],
      targetY: nums[3],
    });
  }
  if (!points.length && !errors.length) warnings.push('The CSV file has no control point rows.');
  return { points, errors, warnings };
}

/** Create an empty control point with a generated id. */
export function newControlPoint(partial: Partial<Omit<ControlPoint, 'id'>> = {}): ControlPoint {
  return {
    id: newId('cp'),
    label: partial.label ?? '',
    sourceX: partial.sourceX ?? Number.NaN,
    sourceY: partial.sourceY ?? Number.NaN,
    targetX: partial.targetX ?? Number.NaN,
    targetY: partial.targetY ?? Number.NaN,
  };
}
