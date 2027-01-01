/**
 * Vertical profile model and computation engine (Phase 7, Steps 4-5).
 */
import type { Alignment } from './alignment';
import { pointAtAlignment, alignmentLength, distanceToStationValue } from './alignment';
import type { TerrainSurface } from './terrain';
import { indexSurface } from './tin';
import { isLengthUnit, type LengthUnit } from './units';

export interface VerticalPoint {
  station: number;
  elevation: number;
}

export interface GradeSegment {
  id: string;
  startStation: number;
  endStation: number;
  startElevation: number;
  grade: number; // decimal, e.g. 0.05
}

export interface VerticalCurve {
  id: string;
  pvcStation: number;
  pviStation: number;
  pvtStation: number;
  pviElevation: number;
  incomingGrade: number; // decimal
  outgoingGrade: number; // decimal
  length: number;
}

export interface VerticalValidation {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

export interface VerticalProfile {
  id: string;
  name: string;
  alignmentId: string | null;
  units: LengthUnit;
  points: VerticalPoint[];
  grades: GradeSegment[];
  curves: VerticalCurve[];
  validation: VerticalValidation;
}

function nowIso(): string { return new Date().toISOString(); }

export function gradeSegmentEndElevation(g: GradeSegment): number {
  return g.startElevation + g.grade * (g.endStation - g.startStation);
}

export function createGradeSegment(
  id: string,
  startStation: number,
  startElevation: number,
  endStation: number,
  gradePercent: number,
): GradeSegment {
  return {
    id,
    startStation,
    endStation,
    startElevation,
    grade: gradePercent / 100,
  };
}

export function createVerticalCurve(
  id: string,
  pviStation: number,
  pviElevation: number,
  incomingGradePercent: number,
  outgoingGradePercent: number,
  length: number,
): VerticalCurve {
  const g1 = incomingGradePercent / 100;
  const g2 = outgoingGradePercent / 100;
  return {
    id,
    pvcStation: pviStation - length / 2,
    pviStation,
    pvtStation: pviStation + length / 2,
    pviElevation,
    incomingGrade: g1,
    outgoingGrade: g2,
    length,
  };
}

export function curveElevationAt(curve: VerticalCurve, station: number): number {
  const x = station - curve.pvcStation;
  const L = curve.length;
  if (L <= 0) return curve.pviElevation;
  const yPvc = curve.pviElevation - curve.incomingGrade * (L / 2);
  return yPvc + curve.incomingGrade * x + ((curve.outgoingGrade - curve.incomingGrade) * x * x) / (2 * L);
}

export function profileElevationAt(profile: VerticalProfile, station: number): number | null {
  // Curves take precedence where they overlap.
  for (const c of profile.curves) {
    if (station >= c.pvcStation - 1e-9 && station <= c.pvtStation + 1e-9) {
      return curveElevationAt(c, station);
    }
  }
  // Grade segments.
  for (const g of profile.grades) {
    if (station >= g.startStation - 1e-9 && station <= g.endStation + 1e-9) {
      return g.startElevation + g.grade * (station - g.startStation);
    }
  }
  // Points fallback.
  if (profile.points.length) {
    // linear interpolation
    const pts = [...profile.points].sort((a, b) => a.station - b.station);
    if (station <= pts[0].station) return pts[0].elevation;
    if (station >= pts[pts.length - 1].station) return pts[pts.length - 1].elevation;
    for (let i = 0; i < pts.length - 1; i++) {
      if (station >= pts[i].station && station <= pts[i + 1].station) {
        const t = (station - pts[i].station) / (pts[i + 1].station - pts[i].station);
        return pts[i].elevation + t * (pts[i + 1].elevation - pts[i].elevation);
      }
    }
  }
  return null;
}

export function profileGradeAt(profile: VerticalProfile, station: number): number | null {
  for (const c of profile.curves) {
    if (station >= c.pvcStation - 1e-9 && station <= c.pvtStation + 1e-9) {
      const x = station - c.pvcStation;
      const L = c.length;
      if (L <= 0) return null;
      return c.incomingGrade + ((c.outgoingGrade - c.incomingGrade) * x) / L;
    }
  }
  for (const g of profile.grades) {
    if (station >= g.startStation - 1e-9 && station <= g.endStation + 1e-9) {
      return g.grade;
    }
  }
  return null;
}

export function validateVerticalProfile(profile: VerticalProfile): VerticalValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  // Grade segments
  for (const g of profile.grades) {
    if (g.endStation <= g.startStation) errors.push(`Grade segment "${g.id}" has non-positive length.`);
    const end = gradeSegmentEndElevation(g);
    if (!Number.isFinite(end)) errors.push(`Grade segment "${g.id}" has invalid elevation.`);
  }
  // Continuity between consecutive grades
  const sorted = [...profile.grades].sort((a, b) => a.startStation - b.startStation);
  for (let i = 1; i < sorted.length; i++) {
    const prevEnd = gradeSegmentEndElevation(sorted[i - 1]);
    if (Math.abs(prevEnd - sorted[i].startElevation) > 1e-6) {
      warnings.push(`Grade segments "${sorted[i - 1].id}" and "${sorted[i].id}" are not elevation-continuous.`);
    }
    if (Math.abs(sorted[i - 1].endStation - sorted[i].startStation) > 1e-6) {
      warnings.push(`Grade segments "${sorted[i - 1].id}" and "${sorted[i].id}" are not station-continuous.`);
    }
  }
  // Curves
  for (const c of profile.curves) {
    if (c.length <= 0) errors.push(`Vertical curve "${c.id}" has invalid length.`);
    if (c.pvcStation >= c.pvtStation) errors.push(`Vertical curve "${c.id}" has invalid station range.`);
  }
  // Curve overlap
  for (let i = 0; i < profile.curves.length; i++) {
    for (let j = i + 1; j < profile.curves.length; j++) {
      const a = profile.curves[i];
      const b = profile.curves[j];
      if (!(a.pvtStation <= b.pvcStation + 1e-9 || b.pvtStation <= a.pvcStation + 1e-9)) {
        errors.push(`Vertical curves "${a.id}" and "${b.id}" overlap.`);
      }
    }
  }
  return { ok: errors.length === 0, errors, warnings };
}

export function createVerticalProfile(
  id: string,
  name: string,
  alignmentId: string | null = null,
  units: LengthUnit = 'm',
): VerticalProfile {
  const profile: VerticalProfile = {
    id,
    name,
    alignmentId,
    units,
    points: [],
    grades: [],
    curves: [],
    validation: { ok: true, errors: [], warnings: [] },
  };
  profile.validation = validateVerticalProfile(profile);
  return profile;
}

/** Extract an existing-ground profile by sampling a terrain surface along an alignment. */
export function extractExistingProfile(
  id: string,
  name: string,
  alignment: Alignment,
  surface: TerrainSurface,
  interval = 5,
): VerticalProfile {
  if (!(Number.isFinite(interval) && interval >= 1e-6)) throw new Error('Profile sampling interval must be at least 0.000001.');
  const L = alignmentLength(alignment);
  const idx = indexSurface(surface);
  const pts: VerticalPoint[] = [];
  const distances: number[] = [];
  for (let d = 0; d <= L + 1e-9; d += interval) distances.push(Math.min(L, d));
  if (distances.length === 0 || distances[distances.length - 1] < L - 1e-9) distances.push(L);
  for (const d of distances) {
    const st = distanceToStationValue(alignment, d);
    const p = pointAtAlignment(alignment, st);
    const z = idx.elevationAt(p.x, p.y);
    if (z !== null) pts.push({ station: st, elevation: z });
  }
  const profile = createVerticalProfile(id, name, alignment.id ?? null, alignment.units ?? 'm');
  profile.points = pts;
  // Build grade segments between consecutive points.
  const grades: GradeSegment[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const stationDiff = pts[i + 1].station - pts[i].station;
    if (Math.abs(stationDiff) <= 1e-9) continue;
    const g = (pts[i + 1].elevation - pts[i].elevation) / stationDiff;
    grades.push({
      id: `g${i}`,
      startStation: pts[i].station,
      endStation: pts[i + 1].station,
      startElevation: pts[i].elevation,
      grade: Number.isFinite(g) ? g : 0,
    });
  }
  profile.grades = grades;
  profile.validation = validateVerticalProfile(profile);
  return profile;
}

export function profileCompare(profileA: VerticalProfile, profileB: VerticalProfile, stations: number[]): { station: number; a: number | null; b: number | null; diff: number | null }[] {
  return stations.map((s) => {
    const a = profileElevationAt(profileA, s);
    const b = profileElevationAt(profileB, s);
    return { station: s, a, b, diff: a !== null && b !== null ? b - a : null };
  });
}

export function cloneVerticalProfile(p: VerticalProfile): VerticalProfile {
  return JSON.parse(JSON.stringify(p)) as VerticalProfile;
}

export function sanitizeVerticalProfile(raw: unknown, warnings: string[]): VerticalProfile | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id) return null;
  if (typeof r.name !== 'string' || !r.name.trim()) return null;
  const profile = createVerticalProfile(r.id, (r.name as string).trim(), typeof r.alignmentId === 'string' ? r.alignmentId : (r.alignmentId === null ? null : null), isLengthUnit(r.units) ? r.units : 'm');
  if (Array.isArray(r.points)) {
    profile.points = r.points.filter((p): p is VerticalPoint => !!p && typeof p === 'object' && typeof (p as VerticalPoint).station === 'number' && typeof (p as VerticalPoint).elevation === 'number');
  }
  if (Array.isArray(r.grades)) {
    profile.grades = r.grades.filter((g): g is GradeSegment => !!g && typeof g === 'object' && typeof (g as GradeSegment).id === 'string' && typeof (g as GradeSegment).startStation === 'number' && typeof (g as GradeSegment).endStation === 'number' && typeof (g as GradeSegment).startElevation === 'number' && typeof (g as GradeSegment).grade === 'number');
  }
  if (Array.isArray(r.curves)) {
    profile.curves = r.curves.filter((c): c is VerticalCurve => !!c && typeof c === 'object' && typeof (c as VerticalCurve).id === 'string' && typeof (c as VerticalCurve).length === 'number');
  }
  profile.validation = validateVerticalProfile(profile);
  return profile;
}

export function cutFillAtStation(existing: VerticalProfile, proposed: VerticalProfile, station: number): number | null {
  const e = profileElevationAt(existing, station);
  const p = profileElevationAt(proposed, station);
  if (e === null || p === null) return null;
  return e - p; // positive cut
}
