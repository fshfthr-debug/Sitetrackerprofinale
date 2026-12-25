/**
 * Alignment profiles and cross-sections (Phase 6, Step 7).
 *
 * Stationing: cumulative horizontal distance from the alignment start along its vertices (m or
 * drawing units). Elevations come from TIN barycentric interpolation. Samples outside the
 * surface are reported as null (not extrapolated).
 */
import { TinIndex } from './tin';
import type { TerrainSurface } from './terrain';
import type { Vec2 } from './vec';

export interface ProfileSample {
  station: number;
  x: number;
  y: number;
  z: number | null;
}

export interface ProfileResult {
  ok: boolean;
  error?: string;
  alignment: Vec2[];
  stations: number[];
  samples: ProfileSample[];
  length: number;
  minZ: number | null;
  maxZ: number | null;
  outsideCount: number;
  warnings: string[];
}

export interface CrossSectionSample {
  offset: number;
  x: number;
  y: number;
  z: number | null;
}

export interface CrossSection {
  station: number;
  center: { x: number; y: number };
  /** Unit vector to the left of the alignment direction. */
  left: Vec2;
  samples: CrossSectionSample[];
  minZ: number | null;
  maxZ: number | null;
}

export interface CrossSectionResult {
  ok: boolean;
  error?: string;
  sections: CrossSection[];
  warnings: string[];
}

/** Validate alignment vertices (at least two, finite, non-zero total length). */
export function validateAlignment(alignment: Vec2[]): string | null {
  if (!Array.isArray(alignment) || alignment.length < 2) return 'Alignment needs at least two vertices.';
  for (const p of alignment) {
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return 'Alignment has a non-finite vertex.';
  }
  let len = 0;
  for (let i = 1; i < alignment.length; i++) len += Math.hypot(alignment[i].x - alignment[i - 1].x, alignment[i].y - alignment[i - 1].y);
  if (len < 1e-9) return 'Alignment has zero length.';
  return null;
}

/** Total horizontal length of an alignment. */
export function alignmentLength(alignment: Vec2[]): number {
  let len = 0;
  for (let i = 1; i < alignment.length; i++) len += Math.hypot(alignment[i].x - alignment[i - 1].x, alignment[i].y - alignment[i - 1].y);
  return len;
}

/** Point and tangent direction at a station along the alignment. */
export function pointAtStation(alignment: Vec2[], station: number): { x: number; y: number; direction: Vec2; segment: number } {
  const total = alignmentLength(alignment);
  const s = Math.max(0, Math.min(total, station));
  let acc = 0;
  for (let i = 1; i < alignment.length; i++) {
    const a = alignment[i - 1];
    const b = alignment[i];
    const seg = Math.hypot(b.x - a.x, b.y - a.y);
    if (s <= acc + seg + 1e-12 || i === alignment.length - 1) {
      const t = seg < 1e-12 ? 0 : (s - acc) / seg;
      const dir = seg < 1e-12 ? { x: 1, y: 0 } : { x: (b.x - a.x) / seg, y: (b.y - a.y) / seg };
      return { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y), direction: dir, segment: i - 1 };
    }
    acc += seg;
  }
  const a = alignment[alignment.length - 1];
  return { x: a.x, y: a.y, direction: { x: 1, y: 0 }, segment: alignment.length - 2 };
}

/**
 * Station list for an alignment: all vertices plus optional regular interval stations.
 * Duplicate stations (within 1e-9) are removed.
 */
export function buildStations(alignment: Vec2[], interval?: number): number[] {
  const total = alignmentLength(alignment);
  const set: number[] = [0];
  let acc = 0;
  for (let i = 1; i < alignment.length; i++) {
    acc += Math.hypot(alignment[i].x - alignment[i - 1].x, alignment[i].y - alignment[i - 1].y);
    set.push(acc);
  }
  if (interval && Number.isFinite(interval) && interval > 0) {
    for (let s = interval; s < total - 1e-9; s += interval) set.push(s);
    set.push(total);
  }
  set.sort((a, b) => a - b);
  const out: number[] = [];
  for (const s of set) {
    if (!out.length || Math.abs(s - out[out.length - 1]) > 1e-9) out.push(Number(s.toFixed(9)));
  }
  return out;
}

/** Sample terrain elevations along an alignment at vertices and optional interval stations. */
export function sampleProfile(
  surface: Pick<TerrainSurface, 'points' | 'triangles'>,
  alignment: Vec2[],
  options: { interval?: number; stations?: number[]; index?: TinIndex } = {},
): ProfileResult {
  const warnings: string[] = [];
  const err = validateAlignment(alignment);
  if (err) return { ok: false, error: err, alignment: alignment ?? [], stations: [], samples: [], length: 0, minZ: null, maxZ: null, outsideCount: 0, warnings };
  if (!surface.triangles.length) {
    return { ok: false, error: 'The surface has no TIN triangles. Build the TIN first.', alignment, stations: [], samples: [], length: alignmentLength(alignment), minZ: null, maxZ: null, outsideCount: 0, warnings };
  }
  const index = options.index ?? new TinIndex(surface.points, surface.triangles);
  const stations = options.stations ? [...options.stations].sort((a, b) => a - b) : buildStations(alignment, options.interval);
  const samples: ProfileSample[] = [];
  let minZ = Infinity;
  let maxZ = -Infinity;
  let outside = 0;
  for (const s of stations) {
    const p = pointAtStation(alignment, s);
    const z = index.elevationAt(p.x, p.y);
    if (z === null) outside++;
    else {
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    samples.push({ station: s, x: p.x, y: p.y, z });
  }
  if (outside > 0) warnings.push(`${outside} of ${samples.length} profile station(s) lie outside the surface; their elevations are null.`);
  return {
    ok: true,
    alignment,
    stations,
    samples,
    length: alignmentLength(alignment),
    minZ: Number.isFinite(minZ) ? minZ : null,
    maxZ: Number.isFinite(maxZ) ? maxZ : null,
    outsideCount: outside,
    warnings,
  };
}

/**
 * Sample cross-sections at the given stations along the alignment.
 * Left offset is positive; offsets are signed distances perpendicular to the alignment tangent.
 */
export function sampleCrossSections(
  surface: Pick<TerrainSurface, 'points' | 'triangles'>,
  alignment: Vec2[],
  options: { stations: number[]; offsets: number[]; index?: TinIndex },
): CrossSectionResult {
  const warnings: string[] = [];
  const err = validateAlignment(alignment);
  if (err) return { ok: false, error: err, sections: [], warnings };
  if (!options.stations?.length) return { ok: false, error: 'No cross-section stations were given.', sections: [], warnings };
  if (!options.offsets?.length) return { ok: false, error: 'No cross-section offsets were given.', sections: [], warnings };
  if (options.offsets.some((o) => !Number.isFinite(o))) return { ok: false, error: 'Cross-section offsets must be finite numbers.', sections: [], warnings };
  if (!surface.triangles.length) return { ok: false, error: 'The surface has no TIN triangles. Build the TIN first.', sections: [], warnings };
  const total = alignmentLength(alignment);
  const index = options.index ?? new TinIndex(surface.points, surface.triangles);
  const offsets = [...options.offsets].sort((a, b) => a - b);
  const sections: CrossSection[] = [];
  for (const s of options.stations) {
    if (!Number.isFinite(s) || s < -1e-9 || s > total + 1e-9) {
      return { ok: false, error: `Station ${s} is outside the alignment (0..${total.toFixed(4)}).`, sections: [], warnings };
    }
    const p = pointAtStation(alignment, s);
    // Left normal of the travel direction (north-up plane): rotate direction +90° counter-clockwise.
    const left = { x: 0 - p.direction.y, y: p.direction.x };
    const samples: CrossSectionSample[] = [];
    let minZ = Infinity;
    let maxZ = -Infinity;
    let outside = 0;
    for (const off of offsets) {
      const x = p.x + left.x * off;
      const y = p.y + left.y * off;
      const z = index.elevationAt(x, y);
      if (z === null) outside++;
      else {
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
      samples.push({ offset: off, x, y, z });
    }
    if (outside > 0) warnings.push(`Cross-section at station ${s.toFixed(3)}: ${outside} sample(s) lie outside the surface.`);
    sections.push({
      station: s,
      center: { x: p.x, y: p.y },
      left,
      samples,
      minZ: Number.isFinite(minZ) ? minZ : null,
      maxZ: Number.isFinite(maxZ) ? maxZ : null,
    });
  }
  return { ok: true, sections, warnings };
}

/** CSV export of a longitudinal profile. */
export function profileToCsv(profile: ProfileResult, surfaceName = ''): string {
  const lines = [`# Profile${surfaceName ? ' — ' + surfaceName : ''}`, 'station,x,y,elevation'];
  for (const s of profile.samples) {
    lines.push(`${s.station.toFixed(6)},${s.x.toFixed(6)},${s.y.toFixed(6)},${s.z === null ? '' : s.z.toFixed(6)}`);
  }
  return lines.join('\r\n') + '\r\n';
}

/** CSV export of cross-sections. One row per sample. */
export function crossSectionsToCsv(sections: CrossSection[], surfaceName = ''): string {
  const lines = [`# Cross-sections${surfaceName ? ' — ' + surfaceName : ''}`, 'station,offset,x,y,elevation'];
  for (const cs of sections) {
    for (const s of cs.samples) {
      lines.push(`${cs.station.toFixed(6)},${s.offset.toFixed(6)},${s.x.toFixed(6)},${s.y.toFixed(6)},${s.z === null ? '' : s.z.toFixed(6)}`);
    }
  }
  return lines.join('\r\n') + '\r\n';
}
