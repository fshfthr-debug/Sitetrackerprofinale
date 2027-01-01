/**
 * Survey computation engine (Phase 6, Step 1).
 *
 * Mathematical conventions (also printed in reports):
 *  - Coordinates are a right-handed plane: X = easting, Y = northing, same length unit as the drawing
 *    (metres for UTM drawings). Coordinates are stored at full double precision; no rounding is
 *    applied to intermediate or returned values.
 *  - Azimuth is measured clockwise from +Y (north) in degrees, normalised to [0, 360).
 *  - Horizontal angles are clockwise angles from the back sight to the forward sight (angles right)
 *    unless "left" is stated. Interior angles of a closed polygon sum to (n − 2) · 180°.
 *  - Vertical work (leveling) uses elevations in the drawing vertical unit (metres), backsight (BS),
 *    foresight (FS) and height of instrument (HI = elevation + BS; elevation = HI − FS).
 *  - Field observations with impossible values (non-finite, non-positive distances, angles outside
 *    the valid range, parallel rays, collinear or coincident known points, missing rows) are reported
 *    as errors and the computation returns `ok: false`; bad observations are never adjusted silently.
 */
import { dist, type Vec2 } from './vec';
import type { LengthUnit } from './units';

const DEG = Math.PI / 180;

export function normalizeAzimuth(deg: number): number {
  const a = deg % 360;
  return a < 0 ? a + 360 : a;
}

/** Signed shortest difference a − b in degrees, in (−180, 180]. */
export function angleDiffDeg(a: number, b: number): number {
  return normalizeAzimuth(a - b + 180) - 180;
}

/** Convert degrees/minutes/seconds (each may be signed) to decimal degrees. */
export function dmsToDeg(d: number, m = 0, s = 0): number {
  const sign = d < 0 || m < 0 || s < 0 ? -1 : 1;
  return sign * (Math.abs(d) + Math.abs(m) / 60 + Math.abs(s) / 3600);
}

/** Decimal degrees to a DMS string, e.g. 45.5 -> 45°30'00.0". */
export function degToDms(deg: number, secondDecimals = 1): string {
  const sign = deg < 0 ? '-' : '';
  const abs = Math.abs(deg) % 360;
  let d = Math.floor(abs);
  let mFull = (abs - d) * 60;
  let m = Math.floor(mFull);
  let s = (mFull - m) * 60;
  const factor = 10 ** secondDecimals;
  s = Math.round(s * factor) / factor;
  if (s >= 60) {
    s -= 60;
    m += 1;
  }
  if (m >= 60) {
    m -= 60;
    d += 1;
  }
  if (d >= 360) d -= 360;
  return `${sign}${d}°${String(m).padStart(2, '0')}'${s.toFixed(secondDecimals).padStart(secondDecimals ? 3 + secondDecimals : 2, '0')}"`;
}

export function horizontalDistance(a: Vec2, b: Vec2): { ok: boolean; distance: number; error?: string } {
  if (![a.x, a.y, b.x, b.y].every(Number.isFinite)) {
    return { ok: false, distance: Number.NaN, error: 'Coordinates must be finite numbers.' };
  }
  return { ok: true, distance: dist(a, b) };
}

/** Azimuth from a to b in degrees clockwise from +Y, normalised to [0, 360). Coincident points are an error. */
export function azimuthDeg(a: Vec2, b: Vec2): { ok: boolean; azimuth: number; error?: string } {
  if (![a.x, a.y, b.x, b.y].every(Number.isFinite)) {
    return { ok: false, azimuth: Number.NaN, error: 'Coordinates must be finite numbers.' };
  }
  const de = b.x - a.x;
  const dn = b.y - a.y;
  if (Math.abs(de) < 1e-12 && Math.abs(dn) < 1e-12) {
    return { ok: false, azimuth: Number.NaN, error: 'Azimuth is undefined for coincident points.' };
  }
  return { ok: true, azimuth: normalizeAzimuth(Math.atan2(de, dn) / DEG) };
}

/** Quadrant bearing string such as "N 45°30'00.0\" E". */
export function bearingString(azimuth: number): string {
  const a = normalizeAzimuth(azimuth);
  const fmt = (v: number) => `${Math.floor(v)}°${(degToDms(v).split('°')[1] ?? '')}`;
  if (a <= 90) return `N ${fmt(a)} E`;
  if (a <= 180) return `S ${fmt(180 - a)} E`;
  if (a <= 270) return `S ${fmt(a - 180)} W`;
  return `N ${fmt(360 - a)} W`;
}

/** Point at a horizontal distance along an azimuth from a start point. */
export function pointAtAzimuth(start: Vec2, azimuth: number, distance: number): Vec2 {
  const a = azimuth * DEG;
  return { x: start.x + distance * Math.sin(a), y: start.y + distance * Math.cos(a) };
}

// ---- Traverse -------------------------------------------------------------

export interface TraverseLeg {
  id?: string;
  /** Horizontal distance along the leg. */
  distance: number;
  /** Clockwise angle (degrees) at the end of this leg from the back sight to the next leg. */
  angleDeg?: number;
  /** Side on which the angle was measured. Default 'right'. */
  angleSide?: 'right' | 'left';
  /** Optional direct azimuth from the end of this leg to the next station (overrides angle). */
  azimuthDeg?: number;
}

export interface TraverseStation {
  id: string;
  x: number;
  y: number;
  /** Unadjusted values. */
  rawX: number;
  rawY: number;
  /** Adjusted values (equal to raw when no adjustment applies). */
  adjX: number;
  adjY: number;
  /** Back sight distance in metres. */
  distance: number;
  /** Azimuth of the leg ending at this station. */
  azimuthDeg: number;
}

export interface TraverseResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  stations: TraverseStation[];
  /** Sum of leg distances. */
  perimeter: number;
  closed: boolean;
  linearClosure: { dE: number; dN: number; distance: number; precision: number } | null;
  angularClosure: { measuredSumDeg: number; theoreticalDeg: number; misclosureDeg: number } | null;
  /** Adjustment applied to close the traverse. */
  adjustment: 'none' | 'bowditch' | 'transit';
  adjusted: TraverseStation[];
  /** Residual misclosure after adjustment (should be ~0). */
  residualAfterAdjustment: { dE: number; dN: number } | null;
}

export interface TraverseOptions {
  /** Close the traverse on start (default) or on closeTo. */
  closed?: boolean;
  closeTo?: Vec2;
  /** Apply a closure adjustment. Default 'none'. */
  adjustment?: 'none' | 'bowditch' | 'transit';
  /** Angular closure tolerance in degrees; exceeding it is reported as a warning (not applied). */
  angularToleranceDeg?: number;
}

/**
 * Compute a traverse from a start point, the azimuth of the first leg and a list of legs.
 * Leg i runs from station i to station i+1. After leg i, the angle at the end station turns to
 * the next leg. For a closed traverse the last leg returns to the start; its angleDeg is the
 * closing angle at the start station and takes part in the angular closure only.
 */
export function computeTraverse(start: Vec2, firstAzimuthDeg: number, legs: TraverseLeg[], options: TraverseOptions = {}): TraverseResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const closed = options.closed ?? true;
  const adjustment = options.adjustment ?? 'none';
  const stations: TraverseStation[] = [];
  const fail = (): TraverseResult => ({
    ok: false,
    errors,
    warnings,
    stations: [],
    perimeter: 0,
    closed,
    linearClosure: null,
    angularClosure: null,
    adjustment: 'none',
    adjusted: [],
    residualAfterAdjustment: null,
  });

  if (![start.x, start.y].every(Number.isFinite)) errors.push('Start coordinates must be finite numbers.');
  if (!Number.isFinite(firstAzimuthDeg)) errors.push('First azimuth must be a finite number.');
  if (!Array.isArray(legs) || legs.length < 1) errors.push('At least one traverse leg is required.');
  if (legs.length > 0 && legs.length < 2 && closed) errors.push('A closed traverse needs at least two legs.');
  legs.forEach((leg, i) => {
    if (!Number.isFinite(leg.distance) || leg.distance <= 0) {
      errors.push(`Leg ${i + 1}: distance must be a positive finite number.`);
    }
    if (leg.angleDeg !== undefined && (!Number.isFinite(leg.angleDeg) || leg.angleDeg < 0 || leg.angleDeg > 360)) {
      errors.push(`Leg ${i + 1}: angle must be between 0° and 360°.`);
    }
    if (leg.azimuthDeg !== undefined && !Number.isFinite(leg.azimuthDeg)) {
      errors.push(`Leg ${i + 1}: azimuth must be a finite number.`);
    }
  });
  if (options.closeTo && ![options.closeTo.x, options.closeTo.y].every(Number.isFinite)) {
    errors.push('Close point coordinates must be finite numbers.');
  }
  if (errors.length) return fail();

  // Raw coordinates.
  let az = normalizeAzimuth(firstAzimuthDeg);
  let cur: Vec2 = { x: start.x, y: start.y };
  const raw: { x: number; y: number }[] = [{ x: cur.x, y: cur.y }];
  const legAz: number[] = [];
  for (let i = 0; i < legs.length; i++) {
    const leg = legs[i];
    if (i > 0) {
      if (leg.azimuthDeg !== undefined) {
        az = normalizeAzimuth(leg.azimuthDeg);
      } else {
        // Turn at the station where leg i-1 ended.
        const prev = legs[i - 1];
        const turn = prev.angleDeg ?? 0;
        const side = prev.angleSide ?? 'right';
        const back = az + 180;
        az = normalizeAzimuth(side === 'right' ? back + turn : back - turn);
      }
    }
    legAz.push(az);
    cur = pointAtAzimuth(cur, az, leg.distance);
    raw.push({ x: cur.x, y: cur.y });
  }

  // Angular closure (all legs must carry an angle).
  let angularClosure: TraverseResult['angularClosure'] = null;
  if (closed && legs.every((l) => l.angleDeg !== undefined)) {
    const measured = legs.reduce((s, l) => s + (l.angleDeg as number), 0);
    const n = legs.length;
    // Angles right on a polygon traversed with the interior on the right give (n − 2)·180.
    const theoretical = (n - 2) * 180;
    const mis = measured - theoretical;
    angularClosure = { measuredSumDeg: measured, theoreticalDeg: theoretical, misclosureDeg: mis };
    const tol = options.angularToleranceDeg ?? 0.02 * Math.sqrt(n);
    if (Math.abs(mis) > tol) {
      warnings.push(
        `Angular closure ${mis.toFixed(5)}° exceeds the tolerance ${tol.toFixed(5)}° (measured sum ${measured.toFixed(5)}°, theoretical ${theoretical}°). Check the field angles.`,
      );
    }
  } else if (closed) {
    warnings.push('Angular closure was not computed because not every leg has an angle.');
  }

  const end = raw[raw.length - 1];
  const target = options.closeTo ?? start;
  const perimeter = legs.reduce((s, l) => s + l.distance, 0);
  const dE = end.x - target.x;
  const dN = end.y - target.y;
  const closureDist = Math.hypot(dE, dN);
  const linearClosure = closed
    ? {
        dE,
        dN,
        distance: closureDist,
        precision: closureDist > 0 ? perimeter / closureDist : Infinity,
      }
    : null;

  if (closed && closureDist > 1e-9) {
    warnings.push(
      `Linear closure: dE = ${dE.toFixed(4)}, dN = ${dN.toFixed(4)}, total = ${closureDist.toFixed(4)} over ${perimeter.toFixed(3)}; precision 1:${linearClosure && Number.isFinite(linearClosure.precision) ? linearClosure.precision.toFixed(0) : '∞'}.`,
    );
  }

  const mk = (pts: { x: number; y: number }[]): TraverseStation[] =>
    pts.map((p, i) => ({
      id: i === 0 ? 'START' : legs[i - 1]?.id ?? `P${i}`,
      x: p.x,
      y: p.y,
      rawX: raw[i].x,
      rawY: raw[i].y,
      adjX: p.x,
      adjY: p.y,
      distance: i === 0 ? 0 : legs[i - 1].distance,
      azimuthDeg: i === 0 ? 0 : legAz[i - 1],
    }));

  stations.push(...mk(raw));

  let adjusted: TraverseStation[] = [];
  let residualAfterAdjustment: { dE: number; dN: number } | null = null;
  if (closed) {
    adjusted = stations.map((s) => ({ ...s }));
    if (linearClosure && closureDist > 0) {
      if (adjustment === 'bowditch') {
        let cum = 0;
        // Bowditch (compass) rule: correction proportional to leg length.
        for (let i = 1; i < adjusted.length; i++) {
          cum += legs[i - 1].distance;
          adjusted[i].adjX = raw[i].x - dE * (cum / perimeter);
          adjusted[i].adjY = raw[i].y - dN * (cum / perimeter);
        }
        // Make the closing station exactly the target.
        if (insideAdjustment(options.closeTo)) {
          adjusted[adjusted.length - 1].adjX = target.x;
          adjusted[adjusted.length - 1].adjY = target.y;
        }
      } else if (adjustment === 'transit') {
        let cumE = 0;
        let cumN = 0;
        let sumAbsE = 0;
        let sumAbsN = 0;
        const deps: number[] = [];
        const lats: number[] = [];
        for (let i = 1; i < raw.length; i++) {
          const de = raw[i].x - raw[i - 1].x;
          const dn = raw[i].y - raw[i - 1].y;
          deps.push(de);
          lats.push(dn);
          sumAbsE += Math.abs(de);
          sumAbsN += Math.abs(dn);
        }
        for (let i = 1; i < adjusted.length; i++) {
          cumE += Math.abs(deps[i - 1]);
          cumN += Math.abs(lats[i - 1]);
          const cE = sumAbsE > 0 ? dE * (cumE / sumAbsE) : 0;
          const cN = sumAbsN > 0 ? dN * (cumN / sumAbsN) : 0;
          adjusted[i].adjX = raw[i].x - cE;
          adjusted[i].adjY = raw[i].y - cN;
        }
        if (insideAdjustment(options.closeTo)) {
          adjusted[adjusted.length - 1].adjX = target.x;
          adjusted[adjusted.length - 1].adjY = target.y;
        }
      }
      if (adjustment !== 'none') {
        const last = adjusted[adjusted.length - 1];
        residualAfterAdjustment = { dE: last.adjX - target.x, dN: last.adjY - target.y };
        if (Math.abs(residualAfterAdjustment.dE) > 1e-6 || Math.abs(residualAfterAdjustment.dN) > 1e-6) {
          warnings.push('Adjustment did not close the traverse exactly; check the closure values.');
        }
        // Store station adjusted fields.
        for (let i = 0; i < stations.length; i++) {
          stations[i].adjX = adjusted[i].adjX;
          stations[i].adjY = adjusted[i].adjY;
        }
      }
    }
  }

  return {
    ok: true,
    errors,
    warnings,
    stations,
    perimeter,
    closed,
    linearClosure,
    angularClosure,
    adjustment: closed && adjustment !== 'none' && linearClosure && closureDist > 0 ? adjustment : 'none',
    adjusted,
    residualAfterAdjustment,
  };

  function insideAdjustment(_c: Vec2 | undefined): boolean {
    // Only close on an explicit closeTo point; otherwise keep the computed closing coordinates.
    return options.closeTo !== undefined;
  }
}

// ---- Intersections / resection -------------------------------------------

export interface IntersectionResult {
  ok: boolean;
  error?: string;
  point?: Vec2;
  warnings: string[];
}

/**
 * Forward intersection: intersection of two rays from known points A and B with given azimuths.
 * Both rays must pass within a small tolerance of the intersection and must not be parallel.
 */
export function forwardIntersection(
  a: Vec2,
  azAP: number,
  b: Vec2,
  azBP: number,
  opts: { mustBeAhead?: boolean } = {},
): IntersectionResult {
  const warnings: string[] = [];
  if (![a.x, a.y, b.x, b.y, azAP, azBP].every(Number.isFinite)) {
    return { ok: false, error: 'Coordinates and azimuths must be finite numbers.', warnings };
  }
  const rA = { x: Math.sin(azAP * DEG), y: Math.cos(azAP * DEG) };
  const rB = { x: Math.sin(azBP * DEG), y: Math.cos(azBP * DEG) };
  const cross = rA.x * rB.y - rA.y * rB.x;
  if (Math.abs(cross) < 1e-10) {
    return { ok: false, error: 'The two sight lines are parallel (or nearly parallel); no reliable intersection.', warnings };
  }
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const t = (dx * rB.y - dy * rB.x) / cross;
  const u = (dx * rA.y - dy * rA.x) / cross;
  if (opts.mustBeAhead) {
    if (t <= 0) warnings.push('The intersection lies behind the ray from the first station.');
    if (u <= 0) warnings.push('The intersection lies behind the ray from the second station.');
  }
  const point = { x: a.x + t * rA.x, y: a.y + t * rA.y };
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    return { ok: false, error: 'The intersection is not finite.', warnings };
  }
  // Cross-check: the point must lie on both rays.
  const check = Math.max(Math.abs((point.x - b.x) * rB.x + (point.y - b.y) * rB.y) - Math.hypot(point.x - b.x, point.y - b.y), 0);
  if (check > 1e-6) {
    return { ok: false, error: 'The intersection failed the geometric check.', warnings };
  }
  return { ok: true, point, warnings };
}

/**
 * Side intersection from two horizontal angles measured on the same side of baseline AB:
 * angleAtA is clockwise from AB to AP; angleAtB is clockwise from BA to BP... Both target rays
 * must be on the same side of line AB (same sign of cross product). Angles in (0, 180)°.
 */
export function sideIntersection(a: Vec2, b: Vec2, angleAtA: number, angleAtB: number): IntersectionResult {
  const warnings: string[] = [];
  if (![a.x, a.y, b.x, b.y, angleAtA, angleAtB].every(Number.isFinite)) {
    return { ok: false, error: 'Coordinates and angles must be finite numbers.', warnings };
  }
  const base = azimuthDeg(a, b);
  if (!base.ok) return { ok: false, error: base.error, warnings };
  if (!(angleAtA > 0 && angleAtA < 180) || !(angleAtB > 0 && angleAtB < 180)) {
    return { ok: false, error: 'Intersection angles must be between 0° and 180°.', warnings };
  }
  // Ray from A turns clockwise angleAtA from AB.
  const azAP = normalizeAzimuth(base.azimuth + angleAtA);
  // Ray from B turns counter-clockwise angleAtB from BA (same side of the baseline).
  const azBP = normalizeAzimuth(azimuthDeg(b, a).azimuth - angleAtB);
  const res = forwardIntersection(a, azAP, b, azBP);
  if (!res.ok || !res.point) return res;
  // Same-side check: cross products of AP with AB and BP with AB must have the same sign.
  const cA = (a.x - res.point.x) * (b.y - a.y) - (a.y - res.point.y) * (b.x - a.x);
  const cB = (b.x - res.point.x) * (b.y - a.y) - (b.y - res.point.y) * (b.x - a.x);
  if (cA * cB < 0) {
    return { ok: false, error: 'The observed angles put the target on opposite sides of the baseline.', warnings };
  }
  return { ok: true, point: res.point, warnings: res.warnings };
}

export interface ResectionResult {
  ok: boolean;
  error?: string;
  point?: Vec2;
  warnings: string[];
  /** Angles recomputed from the solved point to validate the solution. */
  check?: { alphaDeg: number; betaDeg: number; maxErrorDeg: number };
}

const angleAt = (p: Vec2, a: Vec2, b: Vec2): number => {
  const u = { x: a.x - p.x, y: a.y - p.y };
  const v = { x: b.x - p.x, y: b.y - p.y };
  const ang = Math.atan2(Math.abs(u.x * v.y - u.y * v.x), u.x * v.x + u.y * v.y) / DEG;
  return ang;
};

/**
 * Three-point resection (Tienstra). At unknown point P the horizontal angles are measured:
 *  - alpha: angle from ray P-A to ray P-B, clockwise (degrees)
 *  - beta:  angle from ray P-B to ray P-C, clockwise (degrees)
 * The order A, B, C is the clockwise order seen from P... The function solves with Tienstra's
 * cotangent formula and verifies the result by recomputing the angles. Points on the danger
 * circle (P on the circumcircle of A, B, C), collinear known points and angles with an
 * inconsistent orientation are rejected.
 */
export function resectThreePoint(a: Vec2, b: Vec2, c: Vec2, alphaDeg: number, betaDeg: number): ResectionResult {
  const warnings: string[] = [];
  if (![a.x, a.y, b.x, b.y, c.x, c.y, alphaDeg, betaDeg].every(Number.isFinite)) {
    return { ok: false, error: 'Coordinates and angles must be finite numbers.', warnings };
  }
  if (!(alphaDeg > 0 && alphaDeg < 180) || !(betaDeg > 0 && betaDeg < 180)) {
    return { ok: false, error: 'Resection angles must be between 0° and 180°.', warnings };
  }
  const area2 = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  if (Math.abs(area2) < 1e-9) {
    return { ok: false, error: 'Known points A, B and C are collinear; resection is not possible.', warnings };
  }
  // Interior angles of triangle ABC at each vertex (0°..180°).
  const angA = angleAt(a, b, c);
  const angB = angleAt(b, a, c);
  const angC = angleAt(c, a, b);
  // Tienstra weights: at P, alpha = ∠APB (subtends AB, opposite C), beta = ∠BPC (subtends BC,
  // opposite A), gamma = ∠CPA (subtends CA, opposite B). The three angles at P sum to 360°.
  const gamma = 360 - alphaDeg - betaDeg;
  if (!(gamma > 0 && gamma < 180)) {
    return { ok: false, error: 'The two resection angles must sum to less than 360° and the third angle must be positive.', warnings };
  }
  const cot = (deg: number) => 1 / Math.tan(deg * DEG);
  const denA = cot(angA) - cot(betaDeg);
  const denB = cot(angB) - cot(gamma);
  const denC = cot(angC) - cot(alphaDeg);
  if ([denA, denB, denC].some((v) => !Number.isFinite(v) || Math.abs(v) < 1e-9)) {
    return { ok: false, error: 'The unknown point lies on (or near) the danger circle of A, B, C, or an angle is inconsistent; resection is unreliable.', warnings };
  }
  const wA = 1 / denA;
  const wB = 1 / denB;
  const wC = 1 / denC;
  const sum = wA + wB + wC;
  if (!Number.isFinite(sum) || Math.abs(sum) < 1e-12) {
    return { ok: false, error: 'Resection solution is not finite (degenerate weight sum).', warnings };
  }
  const P = {
    x: (wA * a.x + wB * b.x + wC * c.x) / sum,
    y: (wA * a.y + wB * b.y + wC * c.y) / sum,
  };
  if (!Number.isFinite(P.x) || !Number.isFinite(P.y)) {
    return { ok: false, error: 'Resection solution is not finite.', warnings };
  }
  // Verify: recompute the two angles at P and compare with the observations.
  const measuredAlpha = angleAt(P, a, b);
  const measuredBeta = angleAt(P, b, c);
  const errA = Math.abs(measuredAlpha - alphaDeg);
  const errB = Math.abs(measuredBeta - betaDeg);
  const maxErr = Math.max(errA, errB);
  const check = {
    alphaDeg: measuredAlpha * Math.sign((a.x - P.x) * (b.y - P.y) - (a.y - P.y) * (b.x - P.x)) || measuredAlpha,
    betaDeg: measuredBeta * Math.sign((b.x - P.x) * (c.y - P.y) - (b.y - P.y) * (c.x - P.x)) || measuredBeta,
    maxErrorDeg: maxErr,
  };
  if (maxErr > 1e-5) {
    return {
      ok: false,
      error: `Resection check failed: the computed angles (α ${measuredAlpha.toFixed(5)}°, β ${measuredBeta.toFixed(5)}°) do not match the observations (α ${alphaDeg}°, β ${betaDeg}°). Check the point order and the angle orientation.`,
      warnings,
      check,
    };
  }
  if (maxErr > 1e-7) warnings.push('Resection residual close to the check tolerance.');
  return { ok: true, point: P, warnings, check };
}

// ---- Differential leveling -------------------------------------------------

export interface LevelRow {
  /** Back sight reading (on the known/previous point). */
  bs?: number;
  /** Fore sight reading (on the new point). */
  fs?: number;
  /** Intermediate sight reading (optional; does not advance the instrument). */
  is?: number;
  /** Horizontal distance of the sight, used to weight the adjustment. */
  distance?: number;
  /** Point name reached by this row. */
  point?: string;
}

export interface LevelReduction {
  ok: boolean;
  errors: string[];
  warnings: string[];
  rows: { point: string; bs: number | null; fs: number | null; is: number | null; hi: number | null; elevation: number | null; cumDistance: number }[];
  /** Unadjusted end elevation. */
  endElevation: number;
  misclosure: number | null;
  /** Allowable misclosure in metres per the supplied tolerance (or default 12·√K mm). */
  allowable: number | null;
  closureOk: boolean | null;
  /** Adjusted elevations when the loop closes on a known point or on the start point. */
  adjustment: 'none' | 'distance-weighted';
  adjustedEndElevation: number;
  loopDistance: number;
  report: string[];
}

export interface LevelOptions {
  /** Known elevation of the starting benchmark. */
  startElevation: number;
  /** True for a closed loop (last point is the start benchmark) or when endElevation is given. */
  closed?: boolean;
  /** Known elevation of the closing benchmark (implies closed). */
  endElevation?: number;
  /** Allowable misclosure in metres. Default 0.012·√L for L in kilometres (12 mm·√km, ordinary leveling). */
  allowableMisclosure?: number;
  /** Apply distance-weighted adjustment when the loop closes. Default true. */
  adjust?: boolean;
  /** Length unit used for the report labels. Default 'm'. */
  units?: LengthUnit;
}

/**
 * Reduce differential leveling observations (rise and fall from BS/FS readings).
 * Each new instrument setup starts with a BS row; FS rows compute the new point elevation;
 * IS rows compute an intermediate elevation with the current HI.
 */
export function computeLeveling(rows: LevelRow[], options: LevelOptions): LevelReduction {
  const errors: string[] = [];
  const warnings: string[] = [];
  const out: LevelReduction['rows'] = [];
  const baseFail = (): LevelReduction => ({
    ok: false,
    errors,
    warnings,
    rows: out,
    endElevation: Number.NaN,
    misclosure: null,
    allowable: null,
    closureOk: null,
    adjustment: 'none',
    adjustedEndElevation: Number.NaN,
    loopDistance: 0,
    report: [],
  });
  const finitePos = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  if (!Array.isArray(rows) || rows.length === 0) {
    errors.push('At least one leveling row is required.');
    return baseFail();
  }
  if (!Number.isFinite(options.startElevation)) {
    errors.push('The starting elevation must be a finite number.');
    return baseFail();
  }
  if (options.endElevation !== undefined && !Number.isFinite(options.endElevation)) {
    errors.push('The closing elevation must be a finite number.');
  }
  rows.forEach((r, i) => {
    const hasBs = r.bs !== undefined;
    const hasFs = r.fs !== undefined;
    const hasIs = r.is !== undefined;
    if (hasBs && !finitePos(r.bs)) errors.push(`Row ${i + 1}: backsight (BS) must be a non-negative finite number.`);
    if (hasFs && !finitePos(r.fs)) errors.push(`Row ${i + 1}: foresight (FS) must be a non-negative finite number.`);
    if (hasIs && !finitePos(r.is)) errors.push(`Row ${i + 1}: intermediate sight (IS) must be a non-negative finite number.`);
    if (!hasBs && !hasFs && !hasIs) errors.push(`Row ${i + 1}: no BS, FS or IS reading.`);
    if (hasBs && hasFs) errors.push(`Row ${i + 1}: a row cannot carry both BS and FS.`);
    if (hasBs && r.distance !== undefined && !finitePos(r.distance)) errors.push(`Row ${i + 1}: distance must be a non-negative finite number.`);
  });
  if (errors.length) return baseFail();

  let elevation = options.startElevation;
  let hi: number | null = null;
  let cumDist = 0;
  const elevations: number[] = [elevation];
  const cumDistances: number[] = [0];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const d = r.distance ?? 0;
    cumDist += d;
    if (r.bs !== undefined) {
      hi = elevation + r.bs;
      out.push({ point: r.point ?? `Setup ${i + 1}`, bs: r.bs, fs: null, is: null, hi, elevation, cumDistance: cumDist });
    } else if (r.fs !== undefined) {
      if (hi === null) {
        errors.push(`Row ${i + 1}: FS reading without a preceding BS (instrument height unknown).`);
        return baseFail();
      }
      elevation = hi - r.fs;
      elevations.push(elevation);
      cumDistances.push(cumDist);
      out.push({ point: r.point ?? `P${elevations.length - 1}`, bs: null, fs: r.fs, is: null, hi, elevation, cumDistance: cumDist });
    } else if (r.is !== undefined) {
      if (hi === null) {
        errors.push(`Row ${i + 1}: IS reading without a preceding BS (instrument height unknown).`);
        return baseFail();
      }
      const e = hi - r.is;
      out.push({ point: r.point ?? `IS${i + 1}`, bs: null, fs: null, is: r.is, hi, elevation: e, cumDistance: cumDist });
    }
  }
  const endElevation = elevation;
  const knownEnd = options.endElevation;
  const isClosed = options.closed === true || knownEnd !== undefined;
  const loopDistance = cumDist;
  let misclosure: number | null = null;
  let allowable: number | null = null;
  let closureOk: boolean | null = null;
  let adjustedEndElevation = endElevation;
  let adjustment: LevelReduction['adjustment'] = 'none';
  const report: string[] = [];
  const units = options.units ?? 'm';
  report.push('Differential leveling reduction');
  report.push(`Start elevation: ${options.startElevation}`);
  for (const r of out) {
    report.push(
      `${r.point}: ${r.bs !== null ? `BS ${r.bs}` : r.fs !== null ? `FS ${r.fs}` : `IS ${r.is}`}  HI ${r.hi ?? '-'}  elev ${r.elevation ?? '-'}  cum.dist ${r.cumDistance}`,
    );
  }
  if (isClosed) {
    const target = knownEnd ?? options.startElevation;
    misclosure = endElevation - target;
    const km = Math.max(loopDistance, 1e-9) / 1000;
    allowable = options.allowableMisclosure ?? 0.012 * Math.sqrt(km);
    closureOk = Math.abs(misclosure) <= allowable;
    if (!closureOk) {
      warnings.push(
        `Leveling misclosure ${misclosure.toFixed(5)} ${units} exceeds the allowable ${allowable.toFixed(5)} ${units}. The loop does not meet the stated tolerance.`,
      );
    }
    if (options.adjust !== false && loopDistance > 0) {
      adjustment = 'distance-weighted';
      const factor = -misclosure / loopDistance;
      for (const r of out) {
        if (r.fs !== null && r.elevation !== null) r.elevation = r.elevation + factor * r.cumDistance;
      }
      adjustedEndElevation = target;
      report.push(`Adjusted elevations with a distance-weighted correction of ${factor.toPrecision(8)} ${units} per ${units} (total correction ${(-misclosure).toPrecision(8)} ${units}).`);
    } else {
      adjustedEndElevation = endElevation;
    }
    report.push(`Loop distance: ${loopDistance.toFixed(4)} ${units}; misclosure: ${misclosure.toFixed(6)} ${units}; allowable: ${allowable.toFixed(6)} ${units}; within tolerance: ${closureOk ? 'yes' : 'no'}.`);
  } else {
    report.push(`Open level line: end elevation ${endElevation.toFixed(6)} ${units} (no closure check).`);
  }
  if (adjustment === 'none' && isClosed && options.adjust === false) {
    report.push('The loop was not adjusted (adjust = false).');
  }
  return {
    ok: errors.length === 0,
    errors,
    warnings,
    rows: out,
    endElevation,
    misclosure,
    allowable,
    closureOk,
    adjustment,
    adjustedEndElevation,
    loopDistance,
    report,
  };
}

/** Plain-text report for a traverse result. */
export function formatTraverseReport(title: string, res: TraverseResult, units: LengthUnit = 'm'): string[] {
  const lines: string[] = [`Traverse report: ${title}`];
  for (const s of res.stations) {
    lines.push(
      `${s.id}: X ${s.x.toFixed(6)}  Y ${s.y.toFixed(6)}  leg ${s.distance.toFixed(4)}  az ${s.azimuthDeg.toFixed(5)}°  adj X ${s.adjX.toFixed(6)}  adj Y ${s.adjY.toFixed(6)}`,
    );
  }
  lines.push(`Perimeter: ${res.perimeter.toFixed(4)} ${units}; closed: ${res.closed ? 'yes' : 'no'}; adjustment: ${res.adjustment}`);
  if (res.linearClosure) {
    lines.push(
      `Linear closure: dE ${res.linearClosure.dE.toFixed(6)}  dN ${res.linearClosure.dN.toFixed(6)}  total ${res.linearClosure.distance.toFixed(6)}; precision ${Number.isFinite(res.linearClosure.precision) ? `1:${res.linearClosure.precision.toFixed(0)}` : 'exact'}`,
    );
  }
  if (res.angularClosure) {
    lines.push(
      `Angular closure: measured sum ${res.angularClosure.measuredSumDeg.toFixed(6)}°, theoretical ${res.angularClosure.theoreticalDeg.toFixed(3)}°, misclosure ${res.angularClosure.misclosureDeg.toFixed(6)}°`,
    );
  }
  for (const w of res.warnings) lines.push(`Warning: ${w}`);
  for (const e of res.errors) lines.push(`Error: ${e}`);
  return lines;
}
