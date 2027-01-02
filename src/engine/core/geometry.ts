/**
 * 2D geometry core: bounding boxes, arcs, closest points, intersections,
 * lengths, areas, sampling and validation. Pure functions, no DOM.
 */
import {
  EPS,
  TAU,
  add,
  angleOf,
  bboxFromPoints,
  cross,
  dist,
  dot,
  len,
  mul,
  norm,
  normAngle,
  sub,
  type BBox,
  type Vec2,
} from './vec';
import type {
  ArcGeometry,
  CircleGeometry,
  DimensionGeometry,
  Geometry,
  HatchGeometry,
  LineGeometry,
  PolylineGeometry,
  TextGeometry,
} from './types';
import { formatLength, type LengthUnit } from './units';

export const EMPTY_BBOX: BBox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };

// ---- Arcs -----------------------------------------------------------------

/** Signed sweep of an arc in radians. Positive = counter-clockwise. */
export function arcSweep(g: ArcGeometry): number {
  if (g.ccw) {
    const s = normAngle(g.end - g.start);
    return s < 1e-12 ? TAU : s;
  }
  const s = normAngle(g.start - g.end);
  return -(s < 1e-12 ? TAU : s);
}

/** Point on an arc at parameter t in [0, 1] (0 = start, 1 = end). */
export function arcPoint(g: ArcGeometry, t: number): Vec2 {
  const a = g.start + arcSweep(g) * t;
  return { x: g.c.x + g.r * Math.cos(a), y: g.c.y + g.r * Math.sin(a) };
}

export function arcStartPoint(g: ArcGeometry): Vec2 {
  return arcPoint(g, 0);
}

export function arcEndPoint(g: ArcGeometry): Vec2 {
  return arcPoint(g, 1);
}

export function arcContainsAngle(g: ArcGeometry, ang: number, tol = 1e-7): boolean {
  const sweep = arcSweep(g);
  const sw = Math.abs(sweep);
  if (sw >= TAU - 1e-9) return true;
  const d = normAngle((ang - g.start) * (sweep >= 0 ? 1 : -1));
  return d <= sw + tol || d >= TAU - tol;
}

/** Arc through three points. Returns null for collinear or coincident points. */
export function arcFrom3Points(p1: Vec2, p2: Vec2, p3: Vec2): ArcGeometry | null {
  const d = 2 * (p1.x * (p2.y - p3.y) + p2.x * (p3.y - p1.y) + p3.x * (p1.y - p2.y));
  if (Math.abs(d) < 1e-12) return null;
  const s1 = p1.x * p1.x + p1.y * p1.y;
  const s2 = p2.x * p2.x + p2.y * p2.y;
  const s3 = p3.x * p3.x + p3.y * p3.y;
  const cx = (s1 * (p2.y - p3.y) + s2 * (p3.y - p1.y) + s3 * (p1.y - p2.y)) / d;
  const cy = (s1 * (p3.x - p2.x) + s2 * (p1.x - p3.x) + s3 * (p2.x - p1.x)) / d;
  const c = { x: cx, y: cy };
  const r = dist(c, p1);
  if (!Number.isFinite(r) || r < EPS || r > 1e12) return null;
  const a1 = angleOf(sub(p1, c));
  const a2 = angleOf(sub(p2, c));
  const a3 = angleOf(sub(p3, c));
  if (Math.abs(normAngle(a3 - a1)) < 1e-12) return null;
  if (normAngle(a2 - a1) <= normAngle(a3 - a1)) {
    return { kind: 'arc', c, r, start: a1, end: a3, ccw: true };
  }
  return { kind: 'arc', c, r, start: a3, end: a1, ccw: true };
}

// ---- Bounding boxes -------------------------------------------------------

export function geometryBBox(g: Geometry): BBox {
  switch (g.kind) {
    case 'point':
      return { minX: g.x, minY: g.y, maxX: g.x, maxY: g.y };
    case 'line':
      return bboxFromPoints([g.a, g.b]);
    case 'polyline':
      return g.vertices.length ? bboxFromPoints(g.vertices) : { ...EMPTY_BBOX };
    case 'circle':
      return { minX: g.c.x - g.r, minY: g.c.y - g.r, maxX: g.c.x + g.r, maxY: g.c.y + g.r };
    case 'arc': {
      const pts = [arcPoint(g, 0), arcPoint(g, 1)];
      for (const a of [0, Math.PI / 2, Math.PI, (Math.PI * 3) / 2]) {
        if (arcContainsAngle(g, a)) {
          pts.push({ x: g.c.x + g.r * Math.cos(a), y: g.c.y + g.r * Math.sin(a) });
        }
      }
      return bboxFromPoints(pts);
    }
    case 'text': {
      const { width: w, height: totalH } = textBlockSize(g.text, g.height);
      const c = Math.cos(g.rotation);
      const s = Math.sin(g.rotation);
      // Local box: x from 0 to w, y from -totalH+height (top line sits on baseline at y=0) to height.
      const y0 = -(totalH - g.height);
      const corners: Vec2[] = [
        [0, y0],
        [w, y0],
        [w, g.height],
        [0, g.height],
      ].map(([x, y]) => ({ x: g.at.x + x * c - y * s, y: g.at.y + x * s + y * c }));
      return bboxFromPoints(corners);
    }
    case 'hatch':
      return g.boundary.length ? bboxFromPoints(g.boundary) : { ...EMPTY_BBOX };
    case 'dimension': {
      const parts = dimensionParts(g, 'm');
      const pts: Vec2[] = [];
      for (const [p, q] of parts.lines) {
        pts.push(p, q);
      }
      if (parts.text) {
        const t = parts.text;
        const w = Math.max(t.text.length, 1) * t.height * 0.62;
        const c = Math.cos(t.rotation);
        const s = Math.sin(t.rotation);
        const x0 = -w / 2;
        for (const [x, y] of [[x0, -t.height * 0.25], [x0 + w, -t.height * 0.25], [x0 + w, t.height * 0.85], [x0, t.height * 0.85]] as [number, number][]) {
          pts.push({ x: t.at.x + x * c - y * s, y: t.at.y + x * s + y * c });
        }
      }
      if (!pts.length) return { ...EMPTY_BBOX };
      return bboxFromPoints(pts);
    }
  }
}

/** Lines of a (possibly multi-line) text value. */
export function textLines(text: string): string[] {
  return String(text).split(/\r\n|\r|\n/);
}

/** Approximate rendered size of multi-line text: widest line and total block height. */
export function textBlockSize(text: string, height: number): { width: number; height: number } {
  const lines = textLines(text);
  const longest = lines.reduce((m, l) => Math.max(m, l.length), 1);
  const lineHeight = height * 1.35;
  return { width: longest * height * 0.62, height: height + Math.max(0, lines.length - 1) * lineHeight };
}

/** Vertical distance between text lines in drawing units. */
export function textLineHeight(height: number): number {
  return height * 1.35;
}

/** Measured value of a dimension in drawing units. */
export function dimensionValue(g: DimensionGeometry): number {
  if (g.mode === 'horizontal') return Math.abs(g.b.x - g.a.x);
  if (g.mode === 'vertical') return Math.abs(g.b.y - g.a.y);
  return dist(g.a, g.b);
}

export interface DimensionParts {
  /** Extension lines, dimension line and tick marks, in world coordinates. */
  lines: [Vec2, Vec2][];
  text: { text: string; at: Vec2; rotation: number; height: number; value: number };
}

/** Derive the drawn lines and text placement of a dimension. */
export function dimensionParts(g: DimensionGeometry, unit: LengthUnit): DimensionParts {
  const lines: [Vec2, Vec2][] = [];
  const h = Math.max(g.height, 1e-9);
  const overshoot = h * 0.6;
  const gap = h * 0.25;
  let start: Vec2;
  let end: Vec2;
  let extA: Vec2;
  let extB: Vec2;
  let angle = 0;

  if (g.mode === 'aligned') {
    const dx = g.b.x - g.a.x;
    const dy = g.b.y - g.a.y;
    const L = Math.hypot(dx, dy);
    const ux = L > EPS ? dx / L : 1;
    const uy = L > EPS ? dy / L : 0;
    const nx = -uy;
    const ny = ux;
    const off = g.offset;
    start = { x: g.a.x + nx * off, y: g.a.y + ny * off };
    end = { x: g.b.x + nx * off, y: g.b.y + ny * off };
    extA = { x: g.a.x + nx * (off + Math.sign(off || 0) * overshoot), y: g.a.y + ny * (off + Math.sign(off || 0) * overshoot) };
    extB = { x: g.b.x + nx * (off + Math.sign(off || 0) * overshoot), y: g.b.y + ny * (off + Math.sign(off || 0) * overshoot) };
    angle = Math.atan2(uy, ux);
  } else if (g.mode === 'horizontal') {
    const y = g.offset >= 0 ? Math.max(g.a.y, g.b.y) + g.offset : Math.min(g.a.y, g.b.y) + g.offset;
    const dir = Math.sign(g.offset || 0) || 1;
    start = { x: g.a.x, y };
    end = { x: g.b.x, y };
    extA = { x: g.a.x, y: y + dir * overshoot };
    extB = { x: g.b.x, y: y + dir * overshoot };
    angle = 0;
  } else {
    const x = g.offset >= 0 ? Math.max(g.a.x, g.b.x) + g.offset : Math.min(g.a.x, g.b.x) + g.offset;
    const dir = Math.sign(g.offset || 0) || 1;
    start = { x, y: g.a.y };
    end = { x, y: g.b.y };
    extA = { x: x + dir * overshoot, y: g.a.y };
    extB = { x: x + dir * overshoot, y: g.b.y };
    angle = Math.PI / 2;
  }

  // Extension lines start at a small gap from the measured points.
  const extLine = (from: Vec2, dimPt: Vec2, over: Vec2) => {
    const d = dist(from, dimPt);
    const ux = d > EPS ? (dimPt.x - from.x) / d : 0;
    const uy = d > EPS ? (dimPt.y - from.y) / d : 0;
    const a = { x: from.x + ux * Math.min(gap, d), y: from.y + uy * Math.min(gap, d) };
    lines.push([a, over]);
  };
  extLine(g.a, start, extA);
  extLine(g.b, end, extB);
  lines.push([start, end]);

  // Architectural ticks at both ends of the dimension line.
  const tickLen = h * 0.6;
  const ta = angle + Math.PI / 4;
  const tb = angle - Math.PI / 4;
  for (const p of [start, end]) {
    lines.push([
      { x: p.x - Math.cos(ta) * tickLen, y: p.y - Math.sin(ta) * tickLen },
      { x: p.x + Math.cos(ta) * tickLen, y: p.y + Math.sin(ta) * tickLen },
    ]);
    lines.push([
      { x: p.x - Math.cos(tb) * tickLen, y: p.y - Math.sin(tb) * tickLen },
      { x: p.x + Math.cos(tb) * tickLen, y: p.y + Math.sin(tb) * tickLen },
    ]);
  }

  const value = dimensionValue(g);
  const text = formatLength(value, unit, 3);
  // Keep the text readable (never upside down).
  let rot = angle;
  if (rot > Math.PI / 2 + 1e-9) rot -= Math.PI;
  else if (rot < -Math.PI / 2 - 1e-9) rot += Math.PI;
  const mid = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
  // Offset text slightly above the dimension line in its reading direction.
  const nx = -Math.sin(rot);
  const ny = Math.cos(rot);
  const textAt = { x: mid.x + nx * (h * 0.4), y: mid.y + ny * (h * 0.4) };
  return { lines, text: { text, at: textAt, rotation: rot, height: h, value } };
}

/** Point-in-polygon test (even-odd rule). */
export function pointInPolygon(p: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    const intersects = a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x;
    if (intersects) inside = !inside;
  }
  return inside;
}

/** Clip a segment to the inside of a polygon (even-odd rule). */
export function clipSegmentToPolygon(a: Vec2, b: Vec2, poly: Vec2[]): [Vec2, Vec2][] {
  const d = sub(b, a);
  const ts: number[] = [0, 1];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    const e = sub(q, p);
    const den = cross(d, e);
    if (Math.abs(den) < 1e-12) continue;
    const t = cross(sub(p, a), e) / den;
    const u = cross(sub(p, a), d) / den;
    if (t > 1e-9 && t < 1 - 1e-9 && u >= -1e-9 && u <= 1 + 1e-9) ts.push(t);
  }
  ts.sort((x, y) => x - y);
  const out: [Vec2, Vec2][] = [];
  for (let i = 0; i < ts.length - 1; i++) {
    const t0 = ts[i];
    const t1 = ts[i + 1];
    if (t1 - t0 < 1e-9) continue;
    const m = { x: a.x + d.x * ((t0 + t1) / 2), y: a.y + d.y * ((t0 + t1) / 2) };
    if (!pointInPolygon(m, poly)) continue;
    out.push([
      { x: a.x + d.x * t0, y: a.y + d.y * t0 },
      { x: a.x + d.x * t1, y: a.y + d.y * t1 },
    ]);
  }
  return out;
}

/** Pattern lines of a hatch, already clipped to its boundary. */
export function hatchLines(g: HatchGeometry): [Vec2, Vec2][] {
  if (g.pattern === 'solid' || g.boundary.length < 3) return [];
  const spacing = Math.max(g.spacing, 1e-9);
  const bbox = bboxFromPoints(g.boundary);
  const cx = (bbox.minX + bbox.maxX) / 2;
  const cy = (bbox.minY + bbox.maxY) / 2;
  const radius = Math.hypot(bbox.maxX - bbox.minX, bbox.maxY - bbox.minY) / 2;
  if (!Number.isFinite(radius) || radius <= 0) return [];
  const angles: number[] = [];
  if (g.pattern === 'line') angles.push(g.angle);
  else if (g.pattern === 'ansi31') angles.push(Math.PI / 4 + g.angle);
  else if (g.pattern === 'cross') angles.push(g.angle, g.angle + Math.PI / 2);
  else if (g.pattern === 'grid') angles.push(0, Math.PI / 2);
  const out: [Vec2, Vec2][] = [];
  for (const angle of angles) {
    const ux = Math.cos(angle);
    const uy = Math.sin(angle);
    const nx = -uy;
    const ny = ux;
    const count = Math.ceil(radius / spacing) + 1;
    for (let k = -count; k <= count; k++) {
      const ox = cx + nx * k * spacing;
      const oy = cy + ny * k * spacing;
      const a = { x: ox - ux * radius, y: oy - uy * radius };
      const b = { x: ox + ux * radius, y: oy + uy * radius };
      out.push(...clipSegmentToPolygon(a, b, g.boundary));
    }
  }
  return out;
}

/** Additive exploded primitives of a hatch or dimension (used by export and 3D). */
export function explodeGeometry(g: Geometry, unit: LengthUnit = 'm'): Geometry[] {
  if (g.kind === 'hatch') {
    const out: Geometry[] = [];
    for (let i = 0; i < g.boundary.length; i++) {
      out.push({ kind: 'line', a: g.boundary[i], b: g.boundary[(i + 1) % g.boundary.length] });
    }
    for (const [a, b] of hatchLines(g)) out.push({ kind: 'line', a, b });
    return out;
  }
  if (g.kind === 'dimension') {
    const parts = dimensionParts(g, unit);
    const out: Geometry[] = parts.lines.map(([a, b]) => ({ kind: 'line', a, b }) as Geometry);
    out.push({ kind: 'text', at: parts.text.at, text: parts.text.text, height: parts.text.height, rotation: parts.text.rotation });
    return out;
  }
  return [g];
}

// ---- Closest points -------------------------------------------------------

export function closestPointOnSegment(
  a: Vec2,
  b: Vec2,
  p: Vec2,
): { point: Vec2; t: number; distance: number } {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  if (l2 < EPS) return { point: a, t: 0, distance: dist(p, a) };
  let t = dot(sub(p, a), ab) / l2;
  t = Math.max(0, Math.min(1, t));
  const point = add(a, mul(ab, t));
  return { point, t, distance: dist(p, point) };
}

/** Closest point on the infinite line through a and b. */
export function projectOnLine(a: Vec2, b: Vec2, p: Vec2): { point: Vec2; t: number } {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  if (l2 < EPS) return { point: a, t: 0 };
  const t = dot(sub(p, a), ab) / l2;
  return { point: add(a, mul(ab, t)), t };
}

export function closestPointOnArc(g: ArcGeometry, p: Vec2, clampToArc = true): Vec2 {
  const ang = angleOf(sub(p, g.c));
  if (!clampToArc || arcContainsAngle(g, ang)) {
    return { x: g.c.x + g.r * Math.cos(ang), y: g.c.y + g.r * Math.sin(ang) };
  }
  const s = arcPoint(g, 0);
  const e = arcPoint(g, 1);
  return dist(p, s) <= dist(p, e) ? s : e;
}

export function closestPointOnGeometry(g: Geometry, p: Vec2): Vec2 | null {
  switch (g.kind) {
    case 'point':
      return { x: g.x, y: g.y };
    case 'line':
      return closestPointOnSegment(g.a, g.b, p).point;
    case 'polyline': {
      let best: Vec2 | null = null;
      let bestD = Infinity;
      const n = g.vertices.length;
      const segCount = g.closed ? n : n - 1;
      for (let i = 0; i < segCount; i++) {
        const c = closestPointOnSegment(g.vertices[i], g.vertices[(i + 1) % n], p);
        if (c.distance < bestD) {
          bestD = c.distance;
          best = c.point;
        }
      }
      return best ?? (n ? g.vertices[0] : null);
    }
    case 'circle': {
      const d = sub(p, g.c);
      if (len(d) < EPS) return { x: g.c.x + g.r, y: g.c.y };
      return add(g.c, mul(norm(d), g.r));
    }
    case 'arc':
      return closestPointOnArc(g, p, true);
    case 'text':
      return g.at;
    case 'hatch': {
      let best: Vec2 | null = null;
      let bestD = Infinity;
      const n = g.boundary.length;
      for (let i = 0; i < n; i++) {
        const c = closestPointOnSegment(g.boundary[i], g.boundary[(i + 1) % n], p);
        if (c.distance < bestD) {
          bestD = c.distance;
          best = c.point;
        }
      }
      return best ?? (n ? g.boundary[0] : null);
    }
    case 'dimension': {
      let best: Vec2 | null = null;
      let bestD = Infinity;
      for (const [a, b] of dimensionParts(g, 'm').lines) {
        const c = closestPointOnSegment(a, b, p);
        if (c.distance < bestD) {
          bestD = c.distance;
          best = c.point;
        }
      }
      return best;
    }
  }
}

export function distanceToGeometry(g: Geometry, p: Vec2): number {
  if (g.kind === 'circle') return Math.abs(dist(p, g.c) - g.r);
  if (g.kind === 'hatch') {
    if (g.boundary.length >= 3 && pointInPolygon(p, g.boundary)) return 0;
    const c = closestPointOnGeometry(g, p);
    return c ? dist(p, c) : Infinity;
  }
  const c = closestPointOnGeometry(g, p);
  return c ? dist(p, c) : Infinity;
}

// ---- Segments, intersections ---------------------------------------------

export function geometrySegments(g: Geometry): [Vec2, Vec2][] {
  if (g.kind === 'line') return [[g.a, g.b]];
  if (g.kind === 'polyline') {
    const out: [Vec2, Vec2][] = [];
    const n = g.vertices.length;
    const count = g.closed ? n : n - 1;
    for (let i = 0; i < count; i++) out.push([g.vertices[i], g.vertices[(i + 1) % n]]);
    return out;
  }
  if (g.kind === 'hatch') {
    const out: [Vec2, Vec2][] = [];
    const n = g.boundary.length;
    for (let i = 0; i < n; i++) out.push([g.boundary[i], g.boundary[(i + 1) % n]]);
    return out;
  }
  if (g.kind === 'dimension') return dimensionParts(g, 'm').lines;
  return [];
}

export function lineLineIntersection(
  a1: Vec2,
  a2: Vec2,
  b1: Vec2,
  b2: Vec2,
  extendA = false,
  extendB = false,
): { point: Vec2; t: number; u: number } | null {
  const r = sub(a2, a1);
  const s = sub(b2, b1);
  const den = cross(r, s);
  if (Math.abs(den) < 1e-12) return null;
  const qp = sub(b1, a1);
  const t = cross(qp, s) / den;
  const u = cross(qp, r) / den;
  if (!extendA && (t < -1e-9 || t > 1 + 1e-9)) return null;
  if (!extendB && (u < -1e-9 || u > 1 + 1e-9)) return null;
  return { point: add(a1, mul(r, t)), t, u };
}

export function lineCircleIntersection(
  a1: Vec2,
  a2: Vec2,
  c: Vec2,
  r: number,
  segment = true,
): { point: Vec2; t: number }[] {
  const d = sub(a2, a1);
  const f = sub(a1, c);
  const A = dot(d, d);
  if (A < EPS) return [];
  const B = 2 * dot(f, d);
  const C = dot(f, f) - r * r;
  let disc = B * B - 4 * A * C;
  if (disc < -1e-9) return [];
  if (disc < 0) disc = 0;
  const sq = Math.sqrt(disc);
  const ts = [(-B - sq) / (2 * A), (-B + sq) / (2 * A)];
  const out: { point: Vec2; t: number }[] = [];
  for (const t of ts) {
    if (segment && (t < -1e-9 || t > 1 + 1e-9)) continue;
    const point = add(a1, mul(d, t));
    if (out.some((o) => dist(o.point, point) < 1e-7)) continue;
    out.push({ point, t });
  }
  return out;
}

export function circleCircleIntersection(
  c1: Vec2,
  r1: number,
  c2: Vec2,
  r2: number,
): Vec2[] {
  const d = dist(c1, c2);
  if (d < EPS) return [];
  if (d > r1 + r2 + 1e-9) return [];
  if (d < Math.abs(r1 - r2) - 1e-9) return [];
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
  const h2 = r1 * r1 - a * a;
  const h = h2 <= 0 ? 0 : Math.sqrt(h2);
  const u = mul(sub(c2, c1), 1 / d);
  const p = add(c1, mul(u, a));
  if (h < 1e-9) return [p];
  const n = { x: -u.y, y: u.x };
  return [add(p, mul(n, h)), sub(p, mul(n, h))];
}

function isCurve(g: Geometry): g is CircleGeometry | ArcGeometry {
  return g.kind === 'circle' || g.kind === 'arc';
}

function onCurve(g: CircleGeometry | ArcGeometry, p: Vec2): boolean {
  if (g.kind === 'circle') return true;
  return arcContainsAngle(g, angleOf(sub(p, g.c)));
}

/** All intersection points between two geometries. */
export function intersectGeometries(g1: Geometry, g2: Geometry): Vec2[] {
  const out: Vec2[] = [];
  const push = (p: Vec2) => {
    if (out.some((o) => dist(o, p) < 1e-6)) return;
    out.push(p);
  };
  const s1 = geometrySegments(g1);
  const s2 = geometrySegments(g2);

  for (const [a1, a2] of s1) {
    for (const [b1, b2] of s2) {
      const r = lineLineIntersection(a1, a2, b1, b2);
      if (r) push(r.point);
    }
  }
  if (isCurve(g2)) {
    for (const [a1, a2] of s1) {
      for (const r of lineCircleIntersection(a1, a2, g2.c, g2.r, true)) {
        if (onCurve(g2, r.point)) push(r.point);
      }
    }
  }
  if (isCurve(g1)) {
    for (const [b1, b2] of s2) {
      for (const r of lineCircleIntersection(b1, b2, g1.c, g1.r, true)) {
        if (onCurve(g1, r.point)) push(r.point);
      }
    }
  }
  if (isCurve(g1) && isCurve(g2)) {
    for (const p of circleCircleIntersection(g1.c, g1.r, g2.c, g2.r)) {
      if (onCurve(g1, p) && onCurve(g2, p)) push(p);
    }
  }
  return out;
}

// ---- Length, area, sampling ----------------------------------------------

export function geometryLength(g: Geometry): number {
  switch (g.kind) {
    case 'line':
      return dist(g.a, g.b);
    case 'polyline': {
      let l = 0;
      const n = g.vertices.length;
      const count = g.closed ? n : n - 1;
      for (let i = 0; i < count; i++) l += dist(g.vertices[i], g.vertices[(i + 1) % n]);
      return l;
    }
    case 'circle':
      return TAU * g.r;
    case 'arc':
      return Math.abs(arcSweep(g)) * g.r;
    case 'hatch': {
      let l = 0;
      for (const [a, b] of geometrySegments(g)) l += dist(a, b);
      return l;
    }
    default:
      return 0;
  }
}

/** Shoelace area of a simple polygon. Absolute value; independent of orientation. */
export function polygonArea(points: Vec2[]): number {
  if (points.length < 3) return 0;
  let s = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const q = points[(i + 1) % points.length];
    s += p.x * q.y - q.x * p.y;
  }
  return Math.abs(s) / 2;
}

/** Signed polygon area: positive when counter-clockwise. */
export function signedPolygonArea(points: Vec2[]): number {
  if (points.length < 3) return 0;
  let s = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const q = points[(i + 1) % points.length];
    s += p.x * q.y - q.x * p.y;
  }
  return s / 2;
}

export function isClosedGeometry(g: Geometry): boolean {
  return g.kind === 'circle' || (g.kind === 'polyline' && g.closed);
}

export function geometryArea(g: Geometry): number {
  if (g.kind === 'circle') return Math.PI * g.r * g.r;
  if (g.kind === 'polyline' && g.closed) return polygonArea(g.vertices);
  if (g.kind === 'hatch') return polygonArea(g.boundary);
  return 0;
}

export function isCurveGeometry(g: Geometry): g is CircleGeometry | ArcGeometry {
  return g.kind === 'circle' || g.kind === 'arc';
}

/** Sample a geometry into a polyline point list (for rendering and 3D). */
export function sampleGeometry(g: Geometry, maxSegments = 96): Vec2[] {
  switch (g.kind) {
    case 'point':
      return [{ x: g.x, y: g.y }];
    case 'line':
      return [g.a, g.b];
    case 'polyline': {
      const pts = g.vertices.slice();
      if (g.closed && pts.length > 1) pts.push(pts[0]);
      return pts;
    }
    case 'circle': {
      const n = Math.max(24, Math.min(maxSegments, 128));
      const pts: Vec2[] = [];
      for (let i = 0; i <= n; i++) {
        const a = (i / n) * TAU;
        pts.push({ x: g.c.x + g.r * Math.cos(a), y: g.c.y + g.r * Math.sin(a) });
      }
      return pts;
    }
    case 'arc': {
      const sweep = arcSweep(g);
      const n = Math.max(8, Math.min(maxSegments, Math.ceil((Math.abs(sweep) / TAU) * 128)));
      const pts: Vec2[] = [];
      for (let i = 0; i <= n; i++) pts.push(arcPoint(g, i / n));
      return pts;
    }
    case 'text':
      return [g.at];
    case 'hatch':
      return g.boundary.length ? [...g.boundary, g.boundary[0]] : [];
    case 'dimension': {
      const pts: Vec2[] = [g.a, g.b];
      for (const [p, q] of dimensionParts(g, 'm').lines) pts.push(p, q);
      return pts;
    }
  }
}

export function isFiniteGeometry(g: Geometry): boolean {
  const ok = (p: Vec2) => Number.isFinite(p.x) && Number.isFinite(p.y);
  switch (g.kind) {
    case 'point':
      return Number.isFinite(g.x) && Number.isFinite(g.y);
    case 'line':
      return ok(g.a) && ok(g.b);
    case 'polyline':
      return g.vertices.every(ok);
    case 'circle':
      return ok(g.c) && Number.isFinite(g.r);
    case 'arc':
      return ok(g.c) && Number.isFinite(g.r) && Number.isFinite(g.start) && Number.isFinite(g.end);
    case 'text':
      return ok(g.at) && Number.isFinite(g.height) && Number.isFinite(g.rotation);
    case 'hatch':
      return Array.isArray(g.boundary) && g.boundary.every(ok) && Number.isFinite(g.spacing) && Number.isFinite(g.angle);
    case 'dimension':
      return ok(g.a) && ok(g.b) && Number.isFinite(g.offset) && Number.isFinite(g.height);
  }
}

/** Validate a geometry. Returns a list of problems; empty means valid. */
export function validateGeometry(g: Geometry): string[] {
  const issues: string[] = [];
  if (!g || typeof g !== 'object') return ['Geometry is missing.'];
  if (!isFiniteGeometry(g)) issues.push('Geometry has non-finite coordinates.');
  if (g.kind === 'point' && g.z !== undefined && !Number.isFinite(g.z)) {
    issues.push('Point elevation is not a finite number.');
  }
  switch (g.kind) {
    case 'line':
      if (dist(g.a, g.b) < EPS) issues.push('Line has zero length.');
      break;
    case 'polyline':
      if (!Array.isArray(g.vertices) || g.vertices.length < 2) {
        issues.push('Polyline needs at least two vertices.');
      } else if (geometryLength(g) < EPS) {
        issues.push('Polyline has zero length.');
      }
      break;
    case 'circle':
      if (!(g.r > EPS)) issues.push('Circle radius must be positive.');
      break;
    case 'arc':
      if (!(g.r > EPS)) issues.push('Arc radius must be positive.');
      if (issues.length === 0 && Math.abs(normAngle(g.end - g.start)) < 1e-9) issues.push('Arc has zero sweep.');
      break;
    case 'text':
      if (!g.text || typeof g.text !== 'string') issues.push('Text is empty.');
      if (!(g.height > 0)) issues.push('Text height must be positive.');
      break;
    case 'hatch':
      if (!Array.isArray(g.boundary) || g.boundary.length < 3) issues.push('Hatch needs a boundary with at least three points.');
      else if (polygonArea(g.boundary) < EPS) issues.push('Hatch boundary has zero area.');
      if (!(g.spacing > 0)) issues.push('Hatch spacing must be positive.');
      if (!(g.pattern === 'solid' || g.pattern === 'line' || g.pattern === 'ansi31' || g.pattern === 'cross' || g.pattern === 'grid')) issues.push('Unknown hatch pattern.');
      break;
    case 'dimension':
      if (dist(g.a, g.b) < EPS) issues.push('Dimension points coincide.');
      if (dimensionValue(g) < EPS) issues.push('Dimension has zero measured length.');
      if (!(g.height > 0)) issues.push('Dimension text height must be positive.');
      if (!(g.mode === 'aligned' || g.mode === 'horizontal' || g.mode === 'vertical')) issues.push('Unknown dimension mode.');
      break;
    case 'point':
      break;
    default:
      issues.push('Unknown geometry kind.');
  }
  return issues;
}

/** Key points used for grips and endpoints (selection display). */
export function geometryGripPoints(g: Geometry): Vec2[] {
  switch (g.kind) {
    case 'point':
      return [{ x: g.x, y: g.y }];
    case 'line':
      return [g.a, g.b];
    case 'polyline':
      return g.vertices.slice();
    case 'circle':
      return [
        { x: g.c.x + g.r, y: g.c.y },
        { x: g.c.x - g.r, y: g.c.y },
        { x: g.c.x, y: g.c.y + g.r },
        { x: g.c.x, y: g.c.y - g.r },
      ];
    case 'arc':
      return [g.c, arcStartPoint(g), arcEndPoint(g)];
    case 'text':
      return [g.at];
    case 'hatch':
      return g.boundary.slice();
    case 'dimension':
      return [g.a, g.b];
  }
}

export function lineGeometry(a: Vec2, b: Vec2): LineGeometry {
  return { kind: 'line', a, b };
}

export function polylineGeometry(vertices: Vec2[], closed = false): PolylineGeometry {
  return { kind: 'polyline', vertices, closed };
}

export function textGeometry(at: Vec2, text: string, height: number, rotation = 0): TextGeometry {
  return { kind: 'text', at, text, height, rotation };
}
