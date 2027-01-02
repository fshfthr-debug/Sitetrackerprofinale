/**
 * Geometry editing operations: offset, trim, extend, fillet, chamfer,
 * explode, join, array, stretch. Pure functions, no DOM.
 */
import {
  EPS,
  TAU,
  add,
  angleOf,
  bboxContainsPoint,
  cross,
  dist,
  dot,
  lerp,
  mul,
  norm,
  normAngle,
  perp,
  sub,
  type BBox,
  type Vec2,
} from './vec';
import {
  arcContainsAngle,
  arcEndPoint,
  arcStartPoint,
  arcSweep,
  circleCircleIntersection,
  closestPointOnSegment,
  geometryLength,
  geometrySegments,
  intersectGeometries,
  lineCircleIntersection,
  lineLineIntersection,
  projectOnLine,
} from './geometry';
import type { ArcGeometry, Geometry, LineGeometry } from './types';
import { translateGeometry } from './transform';

function uniqueSorted(values: number[], tol = 1e-9): number[] {
  const s = values.slice().sort((a, b) => a - b);
  const out: number[] = [];
  for (const v of s) {
    if (!out.length || v - out[out.length - 1] > tol) out.push(v);
  }
  return out;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

// ---- Offset ---------------------------------------------------------------

function offsetPolylinePoints(pts: Vec2[], closed: boolean, d: number): Vec2[] | null {
  const n = pts.length;
  if (n < 2) return null;
  const segs: { a: Vec2; b: Vec2 }[] = [];
  const count = closed ? n : n - 1;
  for (let i = 0; i < count; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const dir = sub(b, a);
    const l = Math.hypot(dir.x, dir.y);
    if (l < EPS) continue;
    const nrm = mul(perp(dir), 1 / l);
    segs.push({ a: add(a, mul(nrm, d)), b: add(b, mul(nrm, d)) });
  }
  if (!segs.length) return null;
  const joinAt = (s1: { a: Vec2; b: Vec2 }, s2: { a: Vec2; b: Vec2 }): Vec2 => {
    const r = sub(s2.b, s2.a);
    const s = sub(s1.b, s1.a);
    const den = cross(r, s);
    if (Math.abs(den) < 1e-9) return s2.a;
    const t = cross(sub(s1.a, s2.a), s) / den;
    return add(s2.a, mul(r, t));
  };
  const res: Vec2[] = [];
  if (closed) {
    for (let i = 0; i < segs.length; i++) {
      res.push(joinAt(segs[(i + segs.length - 1) % segs.length], segs[i]));
    }
  } else {
    res.push(segs[0].a);
    for (let i = 1; i < segs.length; i++) res.push(joinAt(segs[i - 1], segs[i]));
    res.push(segs[segs.length - 1].b);
  }
  return res;
}

/** Offset a geometry by a signed distance. Positive offsets to the left of the direction of travel. */
export function offsetGeometry(g: Geometry, signedDistance: number): Geometry | null {
  switch (g.kind) {
    case 'line': {
      const u = norm(sub(g.b, g.a));
      if (Math.hypot(u.x, u.y) < EPS) return null;
      const n = mul(perp(u), signedDistance);
      return { kind: 'line', a: add(g.a, n), b: add(g.b, n) };
    }
    case 'polyline': {
      const pts = offsetPolylinePoints(g.vertices, g.closed, signedDistance);
      return pts ? { kind: 'polyline', vertices: pts, closed: g.closed } : null;
    }
    case 'circle': {
      const r = g.r + signedDistance;
      if (r <= EPS) return null;
      return { kind: 'circle', c: g.c, r };
    }
    case 'arc': {
      const r = g.r + signedDistance;
      if (r <= EPS) return null;
      return { ...g, r };
    }
    default:
      return null;
  }
}

/** Offset toward a side point: selects the offset direction nearest to that point. */
export function offsetToward(g: Geometry, distance: number, side: Vec2): Geometry | null {
  if (Math.abs(distance) < EPS) return null;
  let sign = 1;
  switch (g.kind) {
    case 'line': {
      const u = norm(sub(g.b, g.a));
      sign = cross(u, sub(side, g.a)) >= 0 ? 1 : -1;
      break;
    }
    case 'circle':
    case 'arc':
      sign = dist(side, g.c) >= g.r ? 1 : -1;
      break;
    case 'polyline': {
      const n = g.vertices.length;
      if (n < 2) return null;
      const count = g.closed ? n : n - 1;
      let bestI = 0;
      let bestD = Infinity;
      for (let i = 0; i < count; i++) {
        const c = closestPointOnSegment(g.vertices[i], g.vertices[(i + 1) % n], side);
        if (c.distance < bestD) {
          bestD = c.distance;
          bestI = i;
        }
      }
      const a = g.vertices[bestI];
      const b = g.vertices[(bestI + 1) % n];
      const u = norm(sub(b, a));
      sign = cross(u, sub(side, a)) >= 0 ? 1 : -1;
      break;
    }
    default:
      return null;
  }
  return offsetGeometry(g, distance * sign);
}

// ---- Trim -----------------------------------------------------------------

/** Trim the part of `target` that contains `pick`. Returns the remaining pieces. */
export function trimGeometry(target: Geometry, cutters: Geometry[], pick: Vec2): Geometry[] {
  switch (target.kind) {
    case 'line': {
      const ts: number[] = [];
      for (const c of cutters) {
        for (const p of intersectGeometries(target, c)) {
          const t = projectOnLine(target.a, target.b, p).t;
          if (t > 1e-9 && t < 1 - 1e-9) ts.push(t);
        }
      }
      const sorted = uniqueSorted(ts);
      if (!sorted.length) return [];
      const tPick = clamp(projectOnLine(target.a, target.b, pick).t, 0, 1);
      const cuts = [0, ...sorted, 1];
      let removeIdx = cuts.length - 2;
      for (let i = 0; i < cuts.length - 1; i++) {
        if (tPick >= cuts[i] - 1e-12 && tPick <= cuts[i + 1] + 1e-12) {
          removeIdx = i;
          break;
        }
      }
      const pieces: Geometry[] = [];
      for (let i = 0; i < cuts.length - 1; i++) {
        if (i === removeIdx) continue;
        if (cuts[i + 1] - cuts[i] < 1e-9) continue;
        pieces.push({ kind: 'line', a: lerp(target.a, target.b, cuts[i]), b: lerp(target.a, target.b, cuts[i + 1]) });
      }
      return pieces;
    }
    case 'circle': {
      const angles = uniqueSorted(
        cutters
          .flatMap((c) => intersectGeometries(target, c))
          .map((p) => normAngle(angleOf(sub(p, target.c)))),
        1e-7,
      );
      if (angles.length < 2) return [];
      const pickA = normAngle(angleOf(sub(pick, target.c)));
      let removeIdx = -1;
      for (let i = 0; i < angles.length; i++) {
        const a0 = angles[i];
        const a1 = angles[(i + 1) % angles.length];
        const span = normAngle(a1 - a0);
        const d = normAngle(pickA - a0);
        if (d <= span + 1e-9 && span > 1e-9) {
          removeIdx = i;
          break;
        }
      }
      if (removeIdx < 0) return [];
      const start = angles[(removeIdx + 1) % angles.length];
      const end = angles[removeIdx];
      if (normAngle(end - start) < 1e-9) return [];
      return [{ kind: 'arc', c: target.c, r: target.r, start, end, ccw: true }];
    }
    case 'arc': {
      const sweep = arcSweep(target);
      const sign = sweep >= 0 ? 1 : -1;
      const absSweep = Math.abs(sweep);
      const ts: number[] = [];
      for (const c of cutters) {
        for (const p of intersectGeometries(target, c)) {
          const rel = normAngle((angleOf(sub(p, target.c)) - target.start) * sign);
          if (rel > 1e-9 && rel < absSweep - 1e-9) ts.push(rel / absSweep);
        }
      }
      const sorted = uniqueSorted(ts);
      if (!sorted.length) return [];
      const relPick = normAngle((angleOf(sub(pick, target.c)) - target.start) * sign);
      const tPick = clamp(relPick / absSweep, 0, 1);
      const cuts = [0, ...sorted, 1];
      let removeIdx = cuts.length - 2;
      for (let i = 0; i < cuts.length - 1; i++) {
        if (tPick >= cuts[i] - 1e-12 && tPick <= cuts[i + 1] + 1e-12) {
          removeIdx = i;
          break;
        }
      }
      const pieces: Geometry[] = [];
      for (let i = 0; i < cuts.length - 1; i++) {
        if (i === removeIdx) continue;
        const t0 = cuts[i];
        const t1 = cuts[i + 1];
        if (t1 - t0 < 1e-9) continue;
        pieces.push({
          kind: 'arc',
          c: target.c,
          r: target.r,
          start: target.start + sweep * t0,
          end: target.start + sweep * t1,
          ccw: target.ccw,
        });
      }
      return pieces;
    }
    case 'polyline': {
      // v1: open polylines are trimmed along their full length; closed polylines are not supported.
      if (target.closed) return [];
      const pts = target.vertices;
      const n = pts.length;
      if (n < 2) return [];
      const cum: number[] = [0];
      for (let i = 1; i < n; i++) cum.push(cum[i - 1] + dist(pts[i - 1], pts[i]));
      const total = cum[n - 1];
      if (total < EPS) return [];
      const paramOf = (p: Vec2): number => {
        let best = 0;
        let bestD = Infinity;
        for (let i = 0; i < n - 1; i++) {
          const c = closestPointOnSegment(pts[i], pts[i + 1], p);
          if (c.distance < bestD) {
            bestD = c.distance;
            best = cum[i] + c.t * (cum[i + 1] - cum[i]);
          }
        }
        return best;
      };
      const pointAt = (s: number): Vec2 => {
        if (s <= 0) return pts[0];
        if (s >= total) return pts[n - 1];
        for (let i = 0; i < n - 1; i++) {
          if (s <= cum[i + 1] || i === n - 2) {
            const seg = cum[i + 1] - cum[i];
            const t = seg < EPS ? 0 : (s - cum[i]) / seg;
            return lerp(pts[i], pts[i + 1], clamp(t, 0, 1));
          }
        }
        return pts[n - 1];
      };
      const ss: number[] = [];
      for (const c of cutters) {
        for (const p of intersectGeometries(target, c)) {
          const s = paramOf(p);
          if (s > 1e-9 && s < total - 1e-9) ss.push(s);
        }
      }
      const sorted = uniqueSorted(ss, 1e-7);
      if (!sorted.length) return [];
      const sPick = paramOf(pick);
      const cuts = [0, ...sorted, total];
      let removeIdx = cuts.length - 2;
      for (let i = 0; i < cuts.length - 1; i++) {
        if (sPick >= cuts[i] - 1e-12 && sPick <= cuts[i + 1] + 1e-12) {
          removeIdx = i;
          break;
        }
      }
      const pieces: Geometry[] = [];
      for (let i = 0; i < cuts.length - 1; i++) {
        if (i === removeIdx) continue;
        const s0 = cuts[i];
        const s1 = cuts[i + 1];
        if (s1 - s0 < 1e-9) continue;
        const verts: Vec2[] = [pointAt(s0)];
        for (let j = 1; j < n - 1; j++) {
          if (cum[j] > s0 + 1e-9 && cum[j] < s1 - 1e-9) verts.push(pts[j]);
        }
        verts.push(pointAt(s1));
        if (verts.length >= 2) pieces.push({ kind: 'polyline', vertices: verts, closed: false });
      }
      return pieces;
    }
    default:
      return [];
  }
}

// ---- Extend ---------------------------------------------------------------

function intersectionsWithInfiniteLine(a: Vec2, b: Vec2, cutters: Geometry[]): { point: Vec2; t: number }[] {
  const out: { point: Vec2; t: number }[] = [];
  for (const g of cutters) {
    for (const [p1, p2] of geometrySegments(g)) {
      const r = lineLineIntersection(a, b, p1, p2, true, false);
      if (r) out.push({ point: r.point, t: r.t });
    }
    if (g.kind === 'circle' || g.kind === 'arc') {
      for (const r of lineCircleIntersection(a, b, g.c, g.r, false)) {
        if (g.kind === 'circle' || arcContainsAngle(g, angleOf(sub(r.point, g.c)))) out.push(r);
      }
    }
  }
  return out;
}

function intersectionsWithCircle(c: Vec2, r: number, cutters: Geometry[]): Vec2[] {
  const out: Vec2[] = [];
  for (const g of cutters) {
    for (const [a, b] of geometrySegments(g)) {
      for (const hit of lineCircleIntersection(a, b, c, r, true)) out.push(hit.point);
    }
    if (g.kind === 'circle' || g.kind === 'arc') {
      for (const p of circleCircleIntersection(c, r, g.c, g.r)) out.push(p);
    }
  }
  return out;
}

function extendLineAtEnd(a: Vec2, b: Vec2, cutters: Geometry[]): Vec2 | null {
  const hits = intersectionsWithInfiniteLine(a, b, cutters)
    .filter((h) => h.t > 1 + 1e-9)
    .sort((x, y) => x.t - y.t);
  return hits.length ? hits[0].point : null;
}

/** Extend the end of `target` nearest to `pick` until it meets a cutter. */
export function extendGeometry(target: Geometry, cutters: Geometry[], pick: Vec2): Geometry | null {
  switch (target.kind) {
    case 'line': {
      const tPick = projectOnLine(target.a, target.b, pick).t;
      if (tPick >= 0.5) {
        const p = extendLineAtEnd(target.a, target.b, cutters);
        return p ? { kind: 'line', a: target.a, b: p } : null;
      }
      const p = extendLineAtEnd(target.b, target.a, cutters);
      return p ? { kind: 'line', a: p, b: target.b } : null;
    }
    case 'polyline': {
      if (target.closed) return null;
      const pts = target.vertices;
      const n = pts.length;
      if (n < 2) return null;
      const total = geometryLength(target);
      // Parameter of pick along the polyline.
      const cum: number[] = [0];
      for (let i = 1; i < n; i++) cum.push(cum[i - 1] + dist(pts[i - 1], pts[i]));
      let sPick = 0;
      let bestD = Infinity;
      for (let i = 0; i < n - 1; i++) {
        const c = closestPointOnSegment(pts[i], pts[i + 1], pick);
        if (c.distance < bestD) {
          bestD = c.distance;
          sPick = cum[i] + c.t * (cum[i + 1] - cum[i]);
        }
      }
      if (sPick < total / 2) {
        const p = extendLineAtEnd(pts[1], pts[0], cutters);
        return p ? { kind: 'polyline', vertices: [p, ...pts], closed: false } : null;
      }
      const p = extendLineAtEnd(pts[n - 2], pts[n - 1], cutters);
      return p ? { kind: 'polyline', vertices: [...pts, p], closed: false } : null;
    }
    case 'arc': {
      const sweep = arcSweep(target);
      const sign = target.ccw ? 1 : -1;
      const absSweep = Math.abs(sweep);
      const hits = intersectionsWithCircle(target.c, target.r, cutters).map((p) =>
        normAngle((angleOf(sub(p, target.c)) - target.start) * sign),
      );
      if (!hits.length) return null;
      const relPick = normAngle((angleOf(sub(pick, target.c)) - target.start) * sign);
      const tPick = Math.min(relPick, absSweep) / absSweep;
      const extendEnd = tPick >= 0.5;
      const outside = hits.filter((rel) => rel > absSweep + 1e-9 && rel < TAU - 1e-9);
      if (!outside.length) return null;
      if (extendEnd) {
        outside.sort((a, b) => a - b);
        const rel = outside[0];
        return { ...target, end: target.start + sign * rel };
      }
      outside.sort((a, b) => b - a);
      const rel = outside[0];
      return { ...target, start: target.start + sign * rel };
    }
    default:
      return null;
  }
}

// ---- Fillet and chamfer ---------------------------------------------------

export type CornerResult =
  | { ok: true; a: LineGeometry; b: LineGeometry; arc?: ArcGeometry; connector?: LineGeometry }
  | { ok: false; error: string };

function sideDirection(g: LineGeometry, pick: Vec2, I: Vec2): Vec2 {
  const u = norm(sub(g.b, g.a));
  const side = dot(sub(pick, I), u);
  if (Math.abs(side) < 1e-9) {
    const da = dot(sub(g.a, I), u);
    const db = dot(sub(g.b, I), u);
    return da > db ? mul(u, -1) : u;
  }
  return side > 0 ? u : mul(u, -1);
}

function keptEndpoint(g: LineGeometry, dir: Vec2, I: Vec2): Vec2 {
  const da = dot(sub(g.a, I), dir);
  const db = dot(sub(g.b, I), dir);
  return da >= db ? g.a : g.b;
}

/** Fillet two lines with a circular arc of the given radius. The pick points select the kept sides. */
export function filletLines(a: LineGeometry, pickA: Vec2, b: LineGeometry, pickB: Vec2, radius: number): CornerResult {
  if (!(radius > 0)) return { ok: false, error: 'Fillet radius must be positive.' };
  const ip = lineLineIntersection(a.a, a.b, b.a, b.b, true, true);
  if (!ip) return { ok: false, error: 'Lines are parallel. Fillet is not possible.' };
  const I = ip.point;
  const dirA = sideDirection(a, pickA, I);
  const dirB = sideDirection(b, pickB, I);
  if (Math.hypot(dirA.x, dirA.y) < EPS || Math.hypot(dirB.x, dirB.y) < EPS) {
    return { ok: false, error: 'Line has zero length.' };
  }
  const theta = Math.acos(clamp(dot(dirA, dirB), -1, 1));
  if (theta < 1e-6 || Math.abs(theta - Math.PI) < 1e-6) {
    return { ok: false, error: 'Lines are collinear. Fillet is not possible.' };
  }
  const t = radius / Math.tan(theta / 2);
  const TA = add(I, mul(dirA, t));
  const TB = add(I, mul(dirB, t));
  const bis = norm(add(dirA, dirB));
  const center = add(I, mul(bis, radius / Math.sin(theta / 2)));
  const aA = angleOf(sub(TA, center));
  const aB = angleOf(sub(TB, center));
  const arc: ArcGeometry =
    normAngle(aB - aA) <= Math.PI
      ? { kind: 'arc', c: center, r: radius, start: aA, end: aB, ccw: true }
      : { kind: 'arc', c: center, r: radius, start: aB, end: aA, ccw: true };
  return {
    ok: true,
    a: { kind: 'line', a: TA, b: keptEndpoint(a, dirA, I) },
    b: { kind: 'line', a: TB, b: keptEndpoint(b, dirB, I) },
    arc,
  };
}

/** Chamfer two lines: cut distA and distB from the corner and connect the cut points. */
export function chamferLines(
  a: LineGeometry,
  pickA: Vec2,
  b: LineGeometry,
  pickB: Vec2,
  distA: number,
  distB: number,
): CornerResult {
  if (distA < 0 || distB < 0) return { ok: false, error: 'Chamfer distances must be zero or more.' };
  if (distA < EPS && distB < EPS) return { ok: false, error: 'Both chamfer distances are zero.' };
  const ip = lineLineIntersection(a.a, a.b, b.a, b.b, true, true);
  if (!ip) return { ok: false, error: 'Lines are parallel. Chamfer is not possible.' };
  const I = ip.point;
  const dirA = sideDirection(a, pickA, I);
  const dirB = sideDirection(b, pickB, I);
  if (Math.hypot(dirA.x, dirA.y) < EPS || Math.hypot(dirB.x, dirB.y) < EPS) {
    return { ok: false, error: 'Line has zero length.' };
  }
  const TA = add(I, mul(dirA, distA));
  const TB = add(I, mul(dirB, distB));
  const connector: LineGeometry = { kind: 'line', a: TA, b: TB };
  if (dist(TA, TB) < EPS) return { ok: false, error: 'Chamfer points coincide.' };
  return {
    ok: true,
    a: { kind: 'line', a: TA, b: keptEndpoint(a, dirA, I) },
    b: { kind: 'line', a: TB, b: keptEndpoint(b, dirB, I) },
    connector,
  };
}

// ---- Explode, join, array, stretch ---------------------------------------

/** Explode a polyline into line segments. Other entity types cannot be exploded in v1. */
export function explodeGeometry(g: Geometry): Geometry[] | null {
  if (g.kind !== 'polyline') return null;
  const out: Geometry[] = [];
  const n = g.vertices.length;
  const count = g.closed ? n : n - 1;
  for (let i = 0; i < count; i++) {
    const a = g.vertices[i];
    const b = g.vertices[(i + 1) % n];
    if (dist(a, b) < EPS) continue;
    out.push({ kind: 'line', a, b });
  }
  return out;
}

/** Join connected lines into polylines. Lines that do not connect stay as lines. */
export function joinLines(lines: LineGeometry[], tol = 1e-6): { geometries: Geometry[]; joined: boolean } {
  const remaining = lines.slice();
  const result: Geometry[] = [];
  let joined = false;
  const near = (a: Vec2, b: Vec2) => dist(a, b) <= tol;
  while (remaining.length) {
    const first = remaining.shift()!;
    const pts: Vec2[] = [first.a, first.b];
    let changed = true;
    while (changed) {
      changed = false;
      for (let i = 0; i < remaining.length; i++) {
        const l = remaining[i];
        const head = pts[0];
        const tail = pts[pts.length - 1];
        if (near(l.a, tail)) {
          pts.push(l.b);
          remaining.splice(i, 1);
          changed = true;
          break;
        }
        if (near(l.b, tail)) {
          pts.push(l.a);
          remaining.splice(i, 1);
          changed = true;
          break;
        }
        if (near(l.a, head)) {
          pts.unshift(l.b);
          remaining.splice(i, 1);
          changed = true;
          break;
        }
        if (near(l.b, head)) {
          pts.unshift(l.a);
          remaining.splice(i, 1);
          changed = true;
          break;
        }
      }
    }
    if (pts.length >= 3) {
      const closed = pts.length >= 4 && near(pts[0], pts[pts.length - 1]);
      if (closed) pts.pop();
      result.push({ kind: 'polyline', vertices: pts, closed });
      joined = true;
    } else {
      result.push({ kind: 'line', a: pts[0], b: pts[pts.length - 1] });
    }
  }
  return { geometries: result, joined };
}

/** Rectangular array. Returns the new copies (the original is not included). */
export function arrayGeometry(
  g: Geometry,
  rows: number,
  cols: number,
  rowOffset: Vec2,
  colOffset: Vec2,
): { geometries: Geometry[] } | { error: string } {
  const r = Math.floor(rows);
  const c = Math.floor(cols);
  if (!Number.isFinite(r) || !Number.isFinite(c) || r < 1 || c < 1) {
    return { error: 'Rows and columns must be positive whole numbers.' };
  }
  if (r * c > 10000) return { error: 'Array is too large (maximum 10000 copies).' };
  const out: Geometry[] = [];
  for (let i = 0; i < r; i++) {
    for (let j = 0; j < c; j++) {
      if (i === 0 && j === 0) continue;
      out.push(translateGeometry(g, add(mul(rowOffset, i), mul(colOffset, j))));
    }
  }
  return { geometries: out };
}

/** Stretch: move vertices inside the crossing rectangle by delta. Returns null when nothing changed. */
export function stretchGeometry(g: Geometry, rect: BBox, delta: Vec2): Geometry | null {
  const inside = (p: Vec2) => bboxContainsPoint(rect, p);
  switch (g.kind) {
    case 'point': {
      const p = { x: g.x, y: g.y };
      if (!inside(p)) return null;
      const q = add(p, delta);
      return { kind: 'point', x: q.x, y: q.y };
    }
    case 'line': {
      const aMoved = inside(g.a);
      const bMoved = inside(g.b);
      if (!aMoved && !bMoved) return null;
      return { kind: 'line', a: aMoved ? add(g.a, delta) : g.a, b: bMoved ? add(g.b, delta) : g.b };
    }
    case 'polyline': {
      let any = false;
      const vertices = g.vertices.map((p) => {
        if (inside(p)) {
          any = true;
          return add(p, delta);
        }
        return p;
      });
      return any ? { kind: 'polyline', vertices, closed: g.closed } : null;
    }
    case 'circle':
    case 'arc':
      return inside(g.c) ? { ...g, c: add(g.c, delta) } : null;
    case 'text':
      return inside(g.at) ? { ...g, at: add(g.at, delta) } : null;
    case 'hatch': {
      let any = false;
      const boundary = g.boundary.map((p) => {
        if (inside(p)) {
          any = true;
          return add(p, delta);
        }
        return p;
      });
      return any ? { ...g, boundary } : null;
    }
    case 'dimension': {
      const aMoved = inside(g.a);
      const bMoved = inside(g.b);
      if (!aMoved && !bMoved) return null;
      return { ...g, a: aMoved ? add(g.a, delta) : g.a, b: bMoved ? add(g.b, delta) : g.b };
    }
  }
}

/** Helper for tests and tools: compute a corner point between two lines (infinite extension). */
export function lineCorner(a: LineGeometry, b: LineGeometry): Vec2 | null {
  const r = lineLineIntersection(a.a, a.b, b.a, b.b, true, true);
  return r ? r.point : null;
}

/** Exported for the arc helpers used by the UI preview. */
export const arcEndpoints = { arcStartPoint, arcEndPoint };
