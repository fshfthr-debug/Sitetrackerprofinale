/**
 * Horizontal alignment model and engine (Phase 7, Step 1-3).
 *
 * An alignment is an ordered list of geometry entities (tangents, circular curves and
 * clothoid spirals). Each entity is continuous in position and tangent direction at its
 * joints. Stationing is cumulative horizontal distance along the alignment, with optional
 * station equations for displayed chainage.
 */
import type { Vec2 } from './vec';
import { isLengthUnit, type LengthUnit } from './units';
import { dist, normAngle, sub, add, rotate } from './vec';

export type AlignmentEntityKind = 'tangent' | 'circular' | 'spiral';

export interface AlignmentTangent {
  kind: 'tangent';
  id: string;
  start: Vec2;
  end: Vec2;
}

export interface AlignmentCircular {
  kind: 'circular';
  id: string;
  center: Vec2;
  radius: number;
  start: Vec2;
  end: Vec2;
  /** True when the curve turns clockwise (centre is to the right of travel). */
  clockwise: boolean;
}

export interface AlignmentSpiral {
  kind: 'spiral';
  id: string;
  start: Vec2;
  end: Vec2;
  length: number;
  startHeading: number; // radians
  startCurvature: number; // 1/length units
  endCurvature: number;
}

export type AlignmentEntity = AlignmentTangent | AlignmentCircular | AlignmentSpiral;

export interface StationEquation {
  /** Geometric distance along the alignment where the equation applies. */
  atDistance: number;
  /** Station value just before the equation. */
  backStation: number;
  /** Station value just after the equation. */
  aheadStation: number;
}

export interface AlignmentValidation {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

export interface AlignmentMetadata {
  description?: string;
  crs?: string | null;
  designSpeed?: number | null;
}

export interface AlignmentProvenance {
  createdAt: string;
  modifiedAt: string;
  source: string;
}

export interface Alignment {
  id: string;
  name: string;
  startStation: number;
  crs: string | null;
  units: LengthUnit;
  entities: AlignmentEntity[];
  stationEquations: StationEquation[];
  metadata: AlignmentMetadata;
  provenance: AlignmentProvenance;
  validation: AlignmentValidation;
}

export interface AlignmentPoint {
  x: number;
  y: number;
  station: number;
  distance: number;
  tangent: Vec2;
  normal: Vec2;
}

function nowIso(): string {
  return new Date().toISOString();
}

export function entityLength(e: AlignmentEntity): number {
  switch (e.kind) {
    case 'tangent':
      return dist(e.start, e.end);
    case 'circular': {
      const a = Math.atan2(e.start.y - e.center.y, e.start.x - e.center.x);
      const b = Math.atan2(e.end.y - e.center.y, e.end.x - e.center.x);
      let delta = b - a;
      if (e.clockwise) {
        if (delta > 0) delta -= 2 * Math.PI;
      } else if (delta < 0) {
        delta += 2 * Math.PI;
      }
      return Math.abs(delta) * e.radius;
    }
    case 'spiral':
      return e.length;
  }
}

/** Signed curvature (1/length) at local distance s along an entity. Positive is a left turn. */
export function curvatureAtEntity(e: AlignmentEntity, s: number): number {
  switch (e.kind) {
    case 'tangent':
      return 0;
    case 'circular':
      return (e.clockwise ? -1 : 1) / e.radius;
    case 'spiral': {
      const L = e.length;
      const t = L > 0 ? Math.max(0, Math.min(L, s)) / L : 0;
      return e.startCurvature + (e.endCurvature - e.startCurvature) * t;
    }
  }
}

export function tangentAtEntity(e: AlignmentEntity, s: number): Vec2 {
  const L = entityLength(e);
  const t = L > 0 ? Math.max(0, Math.min(1, s / L)) : 0;
  switch (e.kind) {
    case 'tangent': {
      const d = sub(e.end, e.start);
      const len = Math.hypot(d.x, d.y);
      return len > 0 ? { x: d.x / len, y: d.y / len } : { x: 1, y: 0 };
    }
    case 'circular': {
      const a0 = Math.atan2(e.start.y - e.center.y, e.start.x - e.center.x);
      const theta = a0 + (e.clockwise ? -1 : 1) * (L * t / e.radius);
      // tangent is perpendicular to radius
      return e.clockwise ? { x: Math.sin(theta), y: -Math.cos(theta) } : { x: -Math.sin(theta), y: Math.cos(theta) };
    }
    case 'spiral': {
      const theta = e.startHeading + e.startCurvature * s + ((e.endCurvature - e.startCurvature) * s * s) / (2 * e.length);
      return { x: Math.cos(theta), y: Math.sin(theta) };
    }
  }
}

export function pointAtEntity(e: AlignmentEntity, s: number): Vec2 {
  const L = entityLength(e);
  const ss = Math.max(0, Math.min(L, s));
  switch (e.kind) {
    case 'tangent': {
      const t = L > 0 ? ss / L : 0;
      return { x: e.start.x + (e.end.x - e.start.x) * t, y: e.start.y + (e.end.y - e.start.y) * t };
    }
    case 'circular': {
      const a0 = Math.atan2(e.start.y - e.center.y, e.start.x - e.center.x);
      const theta = a0 + (e.clockwise ? -1 : 1) * (ss / e.radius);
      return { x: e.center.x + e.radius * Math.cos(theta), y: e.center.y + e.radius * Math.sin(theta) };
    }
    case 'spiral': {
      // Integrate the clothoid numerically (continuous model, not a polyline entity).
      const steps = 64;
      const h = ss / steps;
      let x = 0;
      let y = 0;
      // Simpson
      const f = (u: number) => {
        const th = e.startCurvature * u + ((e.endCurvature - e.startCurvature) * u * u) / (2 * e.length);
        return { cx: Math.cos(th), cy: Math.sin(th) };
      };
      let cxSum = 0;
      let cySum = 0;
      // trapezoidal with small step is simple and stable enough
      for (let i = 0; i < steps; i++) {
        const u0 = i * h;
        const u1 = (i + 1) * h;
        const m = (u0 + u1) / 2;
        const a = f(u0);
        const b = f(m);
        const c = f(u1);
        x += (h / 6) * (a.cx + 4 * b.cx + c.cx);
        y += (h / 6) * (a.cy + 4 * b.cy + c.cy);
      }
      const cos = Math.cos(e.startHeading);
      const sin = Math.sin(e.startHeading);
      return { x: e.start.x + x * cos - y * sin, y: e.start.y + x * sin + y * cos };
    }
  }
}

export function alignmentLength(alignment: Alignment): number {
  return alignment.entities.reduce((acc, e) => acc + entityLength(e), 0);
}

/** Signed curvature (1/length) at a distance along the alignment. */
export function curvatureAtAlignmentDistance(alignment: Alignment, distance: number): number {
  const located = locateEntity(alignment, distance);
  if (!located) return 0;
  return curvatureAtEntity(located.entity, located.local);
}

/** Exact distance along an alignment between two displayed station values. */
export function alignmentLengthBetweenStations(alignment: Alignment, startStation: number, endStation: number): number {
  const total = alignmentLength(alignment);
  const d0 = Math.max(0, Math.min(total, stationToDistance(alignment, startStation)));
  const d1 = Math.max(0, Math.min(total, stationToDistance(alignment, endStation)));
  return Math.abs(d1 - d0);
}

export interface AlignmentIntervalPiece {
  entity: AlignmentEntity;
  entityStartDistance: number;
  fromDistance: number;
  toDistance: number;
  fromLocal: number;
  toLocal: number;
}

/** Split a distance interval into pieces that each lie inside one alignment entity. */
export function alignmentIntervalPieces(alignment: Alignment, fromDistance: number, toDistance: number): AlignmentIntervalPiece[] {
  const total = alignmentLength(alignment);
  const d0 = Math.max(0, Math.min(total, Math.min(fromDistance, toDistance)));
  const d1 = Math.max(0, Math.min(total, Math.max(fromDistance, toDistance)));
  if (d1 <= d0) return [];
  const out: AlignmentIntervalPiece[] = [];
  let acc = 0;
  for (const entity of alignment.entities) {
    const L = entityLength(entity);
    const eStart = acc;
    const eEnd = acc + L;
    const lo = Math.max(d0, eStart);
    const hi = Math.min(d1, eEnd);
    if (hi > lo + 1e-12) {
      out.push({
        entity,
        entityStartDistance: eStart,
        fromDistance: lo,
        toDistance: hi,
        fromLocal: lo - eStart,
        toLocal: hi - eStart,
      });
    }
    acc = eEnd;
    if (acc >= d1 - 1e-12) break;
  }
  return out;
}

export function validateAlignment(alignment: Alignment): AlignmentValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!alignment.entities.length) errors.push('Alignment has no geometry entities.');
  const ids = new Set<string>();
  for (const e of alignment.entities) {
    if (ids.has(e.id)) errors.push(`Duplicate entity id "${e.id}".`);
    ids.add(e.id);
    const L = entityLength(e);
    if (!Number.isFinite(L) || L <= 1e-12) errors.push(`Entity "${e.id}" has zero or invalid length.`);
    if (e.kind === 'circular') {
      if (!Number.isFinite(e.radius) || e.radius <= 0) errors.push(`Circular curve "${e.id}" has invalid radius.`);
    }
    if (e.kind === 'spiral') {
      if (!Number.isFinite(e.length) || e.length <= 0) errors.push(`Spiral "${e.id}" has invalid length.`);
    }
  }
  for (let i = 1; i < alignment.entities.length; i++) {
    const prev = alignment.entities[i - 1];
    const cur = alignment.entities[i];
    if (dist(prev.end, cur.start) > 1e-6) errors.push(`Entities "${prev.id}" and "${cur.id}" are not connected.`);
    const tPrev = tangentAtEntity(prev, entityLength(prev));
    const tCur = tangentAtEntity(cur, 0);
    const ang = Math.abs(Math.atan2(tPrev.x * tCur.y - tPrev.y * tCur.x, tPrev.x * tCur.x + tPrev.y * tCur.y));
    if (ang > 1e-6) errors.push(`Entities "${prev.id}" and "${cur.id}" are not tangent-continuous.`);
  }
  // Self-intersection check for tangents (simple).
  const tangents = alignment.entities.filter((e) => e.kind === 'tangent') as AlignmentTangent[];
  for (let i = 0; i < tangents.length; i++) {
    for (let j = i + 1; j < tangents.length; j++) {
      if (segmentsIntersect(tangents[i].start, tangents[i].end, tangents[j].start, tangents[j].end)) {
        warnings.push(`Tangents "${tangents[i].id}" and "${tangents[j].id}" intersect.`);
      }
    }
  }
  return { ok: errors.length === 0, errors, warnings };
}

function segmentsIntersect(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const o1 = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const o2 = (b.x - a.x) * (d.y - a.y) - (b.y - a.y) * (d.x - a.x);
  const o3 = (d.x - c.x) * (a.y - c.y) - (d.y - c.y) * (a.x - c.x);
  const o4 = (d.x - c.x) * (b.y - c.y) - (d.y - c.y) * (b.x - c.x);
  if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) return true;
  return false;
}

export function createAlignment(
  id: string,
  name: string,
  entities: AlignmentEntity[],
  options: { startStation?: number; crs?: string | null; units?: LengthUnit; description?: string } = {},
): Alignment {
  const alignment: Alignment = {
    id,
    name,
    startStation: options.startStation ?? 0,
    crs: options.crs ?? null,
    units: options.units ?? 'm',
    entities: entities.map((e) => ({ ...e })),
    stationEquations: [],
    metadata: { description: options.description, crs: options.crs ?? null },
    provenance: { createdAt: nowIso(), modifiedAt: nowIso(), source: 'Manual' },
    validation: { ok: true, errors: [], warnings: [] },
  };
  alignment.validation = validateAlignment(alignment);
  return alignment;
}

/** Distance along the alignment to a displayed station value, accounting for station equations. */
export function distanceToStationValue(alignment: Alignment, distance: number): number {
  const base = alignment.startStation + distance;
  let shift = 0;
  const sorted = [...alignment.stationEquations].sort((a, b) => a.atDistance - b.atDistance);
  for (const eq of sorted) {
    if (distance >= eq.atDistance - 1e-9) shift += eq.aheadStation - eq.backStation;
    else break;
  }
  return base + shift;
}

export function stationToDistance(alignment: Alignment, station: number): number {
  // Invert the piecewise shift by scanning.
  const total = alignmentLength(alignment);
  let lo = 0;
  let hi = total;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (distanceToStationValue(alignment, mid) < station) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

function locateEntity(alignment: Alignment, distance: number): { entity: AlignmentEntity; local: number } | null {
  if (!alignment.entities.length) return null;
  const total = alignmentLength(alignment);
  const d = Math.max(0, Math.min(total, distance));
  let acc = 0;
  for (const e of alignment.entities) {
    const L = entityLength(e);
    if (d <= acc + L + 1e-12 || e === alignment.entities[alignment.entities.length - 1]) {
      return { entity: e, local: d - acc };
    }
    acc += L;
  }
  const last = alignment.entities[alignment.entities.length - 1];
  return { entity: last, local: entityLength(last) };
}

export function pointAtAlignment(alignment: Alignment, station: number): AlignmentPoint {
  const total = alignmentLength(alignment);
  const distance = Math.max(0, Math.min(total, stationToDistance(alignment, station)));
  const located = locateEntity(alignment, distance);
  if (!located) {
    return { x: 0, y: 0, station, distance: 0, tangent: { x: 1, y: 0 }, normal: { x: 0, y: 1 } };
  }
  const p = pointAtEntity(located.entity, located.local);
  const t = tangentAtEntity(located.entity, located.local);
  const normal = { x: -t.y, y: t.x };
  return { x: p.x, y: p.y, station: distanceToStationValue(alignment, distance), distance, tangent: t, normal };
}

export function offsetAtAlignment(alignment: Alignment, station: number, offset: number): Vec2 {
  const pt = pointAtAlignment(alignment, station);
  return { x: pt.x + pt.normal.x * offset, y: pt.y + pt.normal.y * offset };
}

export function projectToAlignment(alignment: Alignment, point: Vec2): { station: number; distance: number; point: Vec2; tangent: Vec2 } {
  const total = alignmentLength(alignment);
  let bestD = Infinity;
  let bestS = 0;
  let bestPt: Vec2 = { x: 0, y: 0 };
  let bestT: Vec2 = { x: 1, y: 0 };
  const distanceAt = (d: number): number => {
    const located = locateEntity(alignment, d);
    return located ? dist(pointAtEntity(located.entity, located.local), point) : Infinity;
  };
  const evalAt = (d: number) => {
    const located = locateEntity(alignment, d);
    if (!located) return;
    const p = pointAtEntity(located.entity, located.local);
    const t = tangentAtEntity(located.entity, located.local);
    const dd = dist(p, point);
    if (dd < bestD) {
      bestD = dd;
      bestS = d;
      bestPt = p;
      bestT = t;
    }
  };
  const samples = Math.max(200, Math.ceil(total));
  for (let i = 0; i <= samples; i++) evalAt((i / samples) * total);
  let lo = Math.max(0, bestS - total / samples);
  let hi = Math.min(total, bestS + total / samples);
  for (let i = 0; i < 40; i++) {
    const m1 = lo + (hi - lo) / 3;
    const m2 = hi - (hi - lo) / 3;
    if (distanceAt(m1) < distanceAt(m2)) hi = m2;
    else lo = m1;
  }
  const refined = (lo + hi) / 2;
  const located = locateEntity(alignment, refined);
  if (located) {
    bestPt = pointAtEntity(located.entity, located.local);
    bestT = tangentAtEntity(located.entity, located.local);
    bestD = dist(bestPt, point);
    bestS = refined;
  }
  return { station: distanceToStationValue(alignment, bestS), distance: bestD, point: bestPt, tangent: bestT };
}

function normalizeVec(v: Vec2): Vec2 | null {
  const l = Math.hypot(v.x, v.y);
  if (l <= 1e-12) return null;
  return { x: v.x / l, y: v.y / l };
}

export function insertCircularCurve(
  alignment: Alignment,
  junctionIndex: number,
  radius: number,
): { ok: boolean; alignment?: Alignment; error?: string } {
  if (!Number.isFinite(radius) || radius <= 0) return { ok: false, error: 'Radius must be positive.' };
  const entities = alignment.entities;
  if (junctionIndex < 0 || junctionIndex >= entities.length - 1) return { ok: false, error: 'Junction index out of range.' };
  const prev = entities[junctionIndex];
  const next = entities[junctionIndex + 1];
  if (prev.kind !== 'tangent' || next.kind !== 'tangent') return { ok: false, error: 'A circular curve can only be inserted between two tangent segments.' };
  const lenPrev = dist(prev.start, prev.end);
  const lenNext = dist(next.start, next.end);
  if (lenPrev <= 1e-12 || lenNext <= 1e-12) return { ok: false, error: 'Tangent segment has zero length.' };
  if (dist(prev.end, next.start) > 1e-6) return { ok: false, error: 'Tangent segments are not connected.' };
  const v1 = normalizeVec(sub(prev.end, prev.start));
  const v2 = normalizeVec(sub(next.end, next.start));
  if (!v1 || !v2) return { ok: false, error: 'Tangent segment has zero length.' };
  const cross = v1.x * v2.y - v1.y * v2.x;
  const dotp = v1.x * v2.x + v1.y * v2.y;
  const delta = Math.atan2(cross, dotp);
  const absDelta = Math.abs(delta);
  if (absDelta < 1e-9 || absDelta >= Math.PI - 1e-9) return { ok: false, error: 'Deflection angle is too small or too large for a simple circular curve.' };
  const turn = delta > 0 ? 1 : -1;
  const tangentLength = radius * Math.tan(absDelta / 2);
  if (tangentLength > lenPrev + 1e-9 || tangentLength > lenNext + 1e-9) return { ok: false, error: 'Tangent segments are too short for the requested radius.' };
  const pi = prev.end;
  const pc = { x: pi.x - tangentLength * v1.x, y: pi.y - tangentLength * v1.y };
  const pt = { x: pi.x + tangentLength * v2.x, y: pi.y + tangentLength * v2.y };
  const leftNormal = { x: -v1.y, y: v1.x };
  const center = turn > 0
    ? { x: pc.x + radius * leftNormal.x, y: pc.y + radius * leftNormal.y }
    : { x: pc.x - radius * leftNormal.x, y: pc.y - radius * leftNormal.y };
  const circ = circularEntity(`circ-${Date.now()}`, center, radius, pc, pt);
  const newPrev = tangentEntity(prev.id, prev.start, pc);
  const newNext = tangentEntity(next.id, pt, next.end);
  const newEntities = [...entities.slice(0, junctionIndex), newPrev, circ, newNext, ...entities.slice(junctionIndex + 2)];
  const nextAlignment = cloneAlignment(alignment);
  nextAlignment.entities = newEntities;
  nextAlignment.validation = validateAlignment(nextAlignment);
  if (!nextAlignment.validation.ok) return { ok: false, error: nextAlignment.validation.errors.join(' ') };
  return { ok: true, alignment: nextAlignment };
}

function spiralOffsets(L: number, R: number, sign: number): { x: number; y: number } {
  const steps = 128;
  const h = L / steps;
  let x = 0;
  let y = 0;
  for (let i = 0; i < steps; i++) {
    const t0 = i * h;
    const t1 = (i + 1) * h;
    const m = (t0 + t1) / 2;
    const h0 = (sign * t0 * t0) / (2 * R * L);
    const hm = (sign * m * m) / (2 * R * L);
    const h1 = (sign * t1 * t1) / (2 * R * L);
    x += (h / 6) * (Math.cos(h0) + 4 * Math.cos(hm) + Math.cos(h1));
    y += (h / 6) * (Math.sin(h0) + 4 * Math.sin(hm) + Math.sin(h1));
  }
  return { x, y };
}

export function insertEntrySpiral(
  alignment: Alignment,
  junctionIndex: number,
): { ok: boolean; alignment?: Alignment; error?: string } {
  const entities = alignment.entities;
  if (junctionIndex < 0 || junctionIndex >= entities.length - 1) return { ok: false, error: 'Junction index out of range.' };
  const prev = entities[junctionIndex];
  const next = entities[junctionIndex + 1];
  if (prev.kind !== 'tangent' || next.kind !== 'circular') return { ok: false, error: 'Entry spiral requires a tangent followed by a circular curve.' };
  const lenPrev = dist(prev.start, prev.end);
  if (lenPrev <= 1e-12) return { ok: false, error: 'Tangent segment has zero length.' };
  const t = normalizeVec(sub(prev.end, prev.start));
  if (!t) return { ok: false, error: 'Tangent segment has zero length.' };
  const outDir = tangentAtEntity(next, entityLength(next));
  const cross = t.x * outDir.y - t.y * outDir.x;
  const dotp = t.x * outDir.x + t.y * outDir.y;
  const delta = Math.atan2(cross, dotp);
  const absDelta = Math.abs(delta);
  if (absDelta < 1e-9) return { ok: false, error: 'Deflection angle is too small for a spiral transition.' };
  const R = next.radius;
  if (!Number.isFinite(R) || R <= 0) return { ok: false, error: 'Circular curve has invalid radius.' };
  const sign = delta > 0 ? 1 : -1;
  const pc = next.start;
  const n = { x: -t.y, y: t.x };
  const Lmax = 0.98 * 2 * R * absDelta;
  if (Lmax <= 1e-9) return { ok: false, error: 'Spiral length would be zero.' };
  const vtAt = (L: number) => R * Math.sin(sign * L / (2 * R));
  const tangentComponent = (L: number) => {
    const off = spiralOffsets(L, R, sign);
    return off.x - vtAt(L);
  };
  const minResidual = 1e-6;
  let L = Lmax;
  if (tangentComponent(Lmax) > lenPrev - minResidual) {
    let lo = 1e-9;
    let hi = Lmax;
    for (let i = 0; i < 80; i++) {
      const mid = (lo + hi) / 2;
      if (tangentComponent(mid) <= lenPrev - minResidual) lo = mid;
      else hi = mid;
    }
    L = (lo + hi) / 2;
  }
  const off = spiralOffsets(L, R, sign);
  const vt = vtAt(L);
  const u = off.x - vt;
  if (u < -1e-6 || u > lenPrev - 1e-9) return { ok: false, error: 'Spiral does not fit between the tangent and curve.' };
  const ts = { x: pc.x - u * t.x, y: pc.y - u * t.y };
  const SC = { x: pc.x + vt * t.x + off.y * n.x, y: pc.y + vt * t.y + off.y * n.y };
  const vn = sign * R * (1 - Math.cos(L / (2 * R)));
  const S = off.y - vn;
  const sh = { x: S * n.x, y: S * n.y };
  const newPrev = tangentEntity(prev.id, prev.start, ts);
  const newCirc = cloneCircular(next);
  newCirc.center = add(next.center, sh);
  newCirc.start = { ...SC };
  newCirc.end = add(next.end, sh);
  const spiral = spiralEntity("spiral-" + Date.now(), ts, Math.atan2(t.y, t.x), L, 0, sign / R);
  const shiftEntity = (e: AlignmentEntity): AlignmentEntity => {
    if (e.kind === 'tangent') return tangentEntity(e.id, add(e.start, sh), add(e.end, sh));
    if (e.kind === 'circular') {
      const c = cloneCircular(e);
      c.center = add(c.center, sh);
      c.start = add(c.start, sh);
      c.end = add(c.end, sh);
      return c;
    }
    const sp = { ...e, start: add(e.start, sh), end: add(e.end, sh) };
    return sp as AlignmentEntity;
  };
  const shiftedFollowing = entities.slice(junctionIndex + 2).map(shiftEntity);
  const newEntities = [...entities.slice(0, junctionIndex), newPrev, spiral, newCirc, ...shiftedFollowing];
  const nextAlignment = cloneAlignment(alignment);
  nextAlignment.entities = newEntities;
  nextAlignment.validation = validateAlignment(nextAlignment);
  if (!nextAlignment.validation.ok) return { ok: false, error: nextAlignment.validation.errors.join(' ') };
  return { ok: true, alignment: nextAlignment };
}
function cloneCircular(c: AlignmentCircular): AlignmentCircular {
  return { ...c, center: { ...c.center }, start: { ...c.start }, end: { ...c.end } };
}

export function cloneAlignment(a: Alignment): Alignment {
  return JSON.parse(JSON.stringify(a)) as Alignment;
}

export function sanitizeAlignment(raw: unknown, warnings: string[]): Alignment | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id) return null;
  if (typeof r.name !== 'string' || !r.name.trim()) return null;
  const entities = Array.isArray(r.entities) ? r.entities : [];
  const sanitizedEntities: Alignment['entities'] = [];
  for (const e of entities) {
    if (!e || typeof e !== 'object') { warnings.push('Skipped invalid alignment entity.'); continue; }
    const en = e as Record<string, unknown>;
    if (en.kind === 'tangent' && typeof en.id === 'string' && isVec2(en.start) && isVec2(en.end)) {
      sanitizedEntities.push({ kind: 'tangent', id: en.id, start: en.start as Vec2, end: en.end as Vec2 });
    } else if (en.kind === 'circular' && typeof en.id === 'string' && isVec2(en.center) && isVec2(en.start) && isVec2(en.end) && typeof en.radius === 'number') {
      sanitizedEntities.push({ kind: 'circular', id: en.id, center: en.center as Vec2, radius: en.radius, start: en.start as Vec2, end: en.end as Vec2, clockwise: !!en.clockwise });
    } else if (en.kind === 'spiral' && typeof en.id === 'string' && isVec2(en.start) && isVec2(en.end) && typeof en.length === 'number') {
      sanitizedEntities.push({ kind: 'spiral', id: en.id, start: en.start as Vec2, end: en.end as Vec2, length: en.length, startHeading: Number(en.startHeading) || 0, startCurvature: Number(en.startCurvature) || 0, endCurvature: Number(en.endCurvature) || 0 });
    } else {
      warnings.push('Skipped invalid alignment entity.');
    }
  }
  const alignment = createAlignment(r.id as string, (r.name as string).trim(), sanitizedEntities, {
    startStation: typeof r.startStation === 'number' ? r.startStation : 0,
    crs: typeof r.crs === 'string' ? r.crs : (r.crs === null ? null : undefined),
    units: isLengthUnit(r.units) ? r.units : 'm',
    description: typeof (r.metadata as any)?.description === 'string' ? (r.metadata as any).description : undefined,
  });
  alignment.stationEquations = Array.isArray(r.stationEquations) ? r.stationEquations.filter(isStationEquation) : [];
  alignment.metadata = (r.metadata && typeof r.metadata === 'object') ? r.metadata as Alignment['metadata'] : alignment.metadata;
  alignment.provenance = (r.provenance && typeof r.provenance === 'object') ? r.provenance as Alignment['provenance'] : alignment.provenance;
  alignment.validation = validateAlignment(alignment);
  return alignment;
}

function isVec2(v: unknown): v is Vec2 {
  return !!v && typeof v === 'object' && typeof (v as Vec2).x === 'number' && typeof (v as Vec2).y === 'number' && Number.isFinite((v as Vec2).x) && Number.isFinite((v as Vec2).y);
}

function isStationEquation(v: unknown): v is StationEquation {
  return !!v && typeof v === 'object' && typeof (v as StationEquation).atDistance === 'number' && typeof (v as StationEquation).backStation === 'number' && typeof (v as StationEquation).aheadStation === 'number';
}

export function formatStation(station: number, precision = 3): string {
  const scaled = Math.pow(10, precision);
  const total = Math.round(station * scaled) / scaled;
  const km = Math.floor(Math.abs(total) / 1000);
  const m = Math.abs(total) - km * 1000;
  const sign = total < 0 ? '-' : '';
  return `${sign}${km}+${m.toFixed(precision).padStart(precision + 4, '0')}`;
}

// ---- Constructors ---------------------------------------------------------

export function tangentEntity(id: string, start: Vec2, end: Vec2): AlignmentTangent {
  return { kind: 'tangent', id, start: { ...start }, end: { ...end } };
}

export function circularEntity(id: string, center: Vec2, radius: number, start: Vec2, end: Vec2): AlignmentCircular {
  const cross = (start.x - center.x) * (end.y - center.y) - (start.y - center.y) * (end.x - center.x);
  return { kind: 'circular', id, center: { ...center }, radius: dist(center, start), start: { ...start }, end: { ...end }, clockwise: cross < 0 };
}

export function spiralEntity(
  id: string,
  start: Vec2,
  startHeading: number,
  length: number,
  startCurvature: number,
  endCurvature: number,
): AlignmentSpiral {
  const e: AlignmentSpiral = {
    kind: 'spiral',
    id,
    start: { ...start },
    end: { ...start },
    length,
    startHeading,
    startCurvature,
    endCurvature,
  };
  e.end = pointAtEntity(e, length);
  return e;
}
