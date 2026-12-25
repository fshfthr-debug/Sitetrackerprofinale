/**
 * Contour generation (Phase 6, Step 5).
 *
 * Algorithm: marching triangles over the TIN. Each triangle is intersected with every contour
 * level; segments are merged through shared edges into continuous open or closed lines.
 * A vertex exactly at the contour level is classified as "above", so every contour through a
 * vertex is found once. Smoothing is a display/export-only Chaikin copy; the TIN is never changed.
 */
import type { ContourLine, ContourSet, TerrainSurface } from './terrain';
import { nowIso } from './ids';
import { TinIndex } from './tin';
import type { Vec2 } from './vec';

export interface ContourOptions {
  /** Contour interval in elevation units (must be > 0). */
  interval: number;
  /** Every n-th contour is a major (index) contour. Default 5. */
  indexInterval?: number;
  /** Chaikin smoothing iterations for the exported/displayed lines (0 = off). Default 1. */
  smoothIterations?: number;
  /** Optional explicit level list (overrides interval multiples). */
  levels?: number[];
}

export interface ContourResult {
  ok: boolean;
  error?: string;
  contours?: ContourSet;
  warnings: string[];
}

export function generateContours(surface: Pick<TerrainSurface, 'points' | 'triangles'>, options: ContourOptions): ContourResult {
  const warnings: string[] = [];
  const interval = options.interval;
  if (!Number.isFinite(interval) || interval <= 0) {
    return { ok: false, error: 'Contour interval must be a positive number.', warnings };
  }
  const indexInterval = options.indexInterval ?? 5;
  if (!Number.isFinite(indexInterval) || indexInterval < 1 || !Number.isInteger(indexInterval)) {
    return { ok: false, error: 'Index (major) interval must be a positive integer.', warnings };
  }
  const smoothIterations = Math.max(0, Math.min(5, Math.round(options.smoothIterations ?? 1)));
  const P = surface.points;
  const tris = surface.triangles;
  if (!tris.length) return { ok: false, error: 'The surface has no TIN triangles. Build the TIN first.', warnings };

  // Elevation range over the triangles.
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const t of tris) {
    for (const i of [t.a, t.b, t.c]) {
      const z = P[i].z;
      if (!Number.isFinite(z)) {
        return { ok: false, error: 'A TIN vertex has a non-finite elevation.', warnings };
      }
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
  }

  // Quantization tolerance for merging segment endpoints. 1e-6 drawing units.
  const Q = 1e-6;
  const keyOf = (p: Vec2) => `${Math.round(p.x / Q)}_${Math.round(p.y / Q)}`;

  const levels: { level: number; major: boolean; k: number }[] = [];
  if (options.levels && options.levels.length) {
    for (const lv of options.levels) {
      if (!Number.isFinite(lv)) return { ok: false, error: 'Contour levels must be finite numbers.', warnings };
      levels.push({ level: lv, major: Math.abs(lv / interval - Math.round(lv / interval)) < 1e-9 && Math.round(lv / interval) % indexInterval === 0, k: Math.round(lv / interval) });
    }
  } else {
    const eps = 1e-9 * Math.max(1, Math.abs(maxZ - minZ));
    const kStart = Math.ceil((minZ - eps) / interval);
    const kEnd = Math.floor((maxZ + eps) / interval);
    if (kEnd - kStart > 20000) {
      return { ok: false, error: `Contour interval ${interval} would produce more than 20000 levels; use a larger interval.`, warnings };
    }
    for (let k = kStart; k <= kEnd; k++) {
      // Floating-point-correct level: k * interval, clamped to avoid 3 * 0.1 = 0.30000000000000004 labels.
      const level = Number((k * interval).toPrecision(12));
      levels.push({ level, major: k % indexInterval === 0, k });
    }
  }

  const lines: ContourLine[] = [];
  for (const { level, major } of levels) {
    const segments: { a: Vec2; b: Vec2; ka: string; kb: string }[] = [];
    const seenSeg = new Set<string>();

    for (const t of tris) {
      const v = [P[t.a], P[t.b], P[t.c]];
      const zs = v.map((p) => p.z);
      const above = zs.map((z) => z >= level);
      if (above[0] === above[1] && above[1] === above[2]) continue;
      const crossings: Vec2[] = [];
      for (let e = 0; e < 3; e++) {
        const i = e;
        const j = (e + 1) % 3;
        if (above[i] === above[j]) continue;
        const zi = zs[i];
        const zj = zs[j];
        const dz = zj - zi;
        // Level lies on this edge by classification, but guard against round-off.
        let tt = Math.abs(dz) < 1e-18 ? 0 : (level - zi) / dz;
        tt = Math.max(0, Math.min(1, tt));
        crossings.push({
          x: v[i].x + tt * (v[j].x - v[i].x),
          y: v[i].y + tt * (v[j].y - v[i].y),
        });
      }
      if (crossings.length !== 2) continue;
      const ka = keyOf(crossings[0]);
      const kb = keyOf(crossings[1]);
      if (ka === kb) continue; // zero-length segment at a vertex exactly on the level
      const segKey = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      if (seenSeg.has(segKey)) continue;
      seenSeg.add(segKey);
      segments.push({ a: crossings[0], b: crossings[1], ka, kb });
    }
    if (!segments.length) continue;

    // Stitch segments into chains using node adjacency.
    const adj = new Map<string, number[]>();
    segments.forEach((s, i) => {
      for (const k of [s.ka, s.kb]) {
        const arr = adj.get(k);
        if (arr) arr.push(i);
        else adj.set(k, [i]);
      }
    });
    const used = new Array<boolean>(segments.length).fill(false);
    const pointOf = new Map<string, Vec2>();
    segments.forEach((s) => {
      pointOf.set(s.ka, s.a);
      pointOf.set(s.kb, s.b);
    });

    const walk = (startKey: string, startSeg: number): { pts: Vec2[]; closed: boolean } => {
      const pts: Vec2[] = [pointOf.get(startKey)!];
      let curKey = startKey;
      let segIdx = startSeg;
      let closed = false;
      for (let guard = 0; guard <= segments.length + 1; guard++) {
        const s = segments[segIdx];
        used[segIdx] = true;
        const nextKey = s.ka === curKey ? s.kb : s.ka;
        const nextPoint = pointOf.get(nextKey)!;
        if (nextKey === startKey) {
          closed = true;
          break;
        }
        pts.push(nextPoint);
        curKey = nextKey;
        const candidates = (adj.get(curKey) ?? []).filter((i) => !used[i]);
        if (!candidates.length) break;
        segIdx = candidates[0];
      }
      return { pts, closed };
    };

    // Open chains first (endpoints have degree 1), then closed loops.
    const chains: { pts: Vec2[]; closed: boolean }[] = [];
    for (const [k, list] of adj) {
      if (list.length === 1 && !used[list[0]]) {
        chains.push(walk(k, list[0]));
      }
    }
    for (let i = 0; i < segments.length; i++) {
      if (!used[i]) chains.push(walk(segments[i].ka, i));
    }

    for (const ch of chains) {
      if (ch.pts.length < 2) continue;
      const line = makeLine(level, major, ch.pts, ch.closed, smoothIterations);
      lines.push(line);
    }
  }

  const contourSet: ContourSet = {
    interval,
    indexInterval,
    generatedAt: nowIso(),
    levels: levels.map((l) => l.level),
    lines,
    smoothed: smoothIterations > 0,
    smoothIterations,
    warnings,
  };
  if (!lines.length) warnings.push('No contour lines were produced (check the elevation range and interval).');
  return { ok: true, contours: contourSet, warnings };
}

function makeLine(level: number, major: boolean, pts: Vec2[], closed: boolean, smoothIterations: number): ContourLine {
  const raw = pts;
  let labelAt: Vec2 = raw[0];
  let labelAngleDeg = 0;
  let bestLen = -1;
  for (let i = 0; i < raw.length; i++) {
    const a = raw[i];
    const b = raw[(i + 1) % raw.length];
    if (i === raw.length - 1 && !closed) break;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len > bestLen) {
      bestLen = len;
      labelAt = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      let ang = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
      if (ang > 90) ang -= 180;
      if (ang <= -90) ang += 180;
      labelAngleDeg = ang;
    }
  }
  const smoothed = smoothIterations > 0 ? chaikin(raw, closed, smoothIterations) : raw.map((p) => ({ x: p.x, y: p.y }));
  return { level, major, points: smoothed, closed, labelAt, labelAngleDeg };
}

/** Chaikin corner cutting. Open lines keep their end points. Never modifies the source array. */
export function chaikin(pts: Vec2[], closed: boolean, iterations = 1): Vec2[] {
  let cur = pts.map((p) => ({ x: p.x, y: p.y }));
  for (let it = 0; it < iterations; it++) {
    const n = cur.length;
    if (n < 3) break;
    const out: Vec2[] = [];
    if (closed) {
      for (let i = 0; i < n; i++) {
        const a = cur[i];
        const b = cur[(i + 1) % n];
        out.push({ x: 0.75 * a.x + 0.25 * b.x, y: 0.75 * a.y + 0.25 * b.y });
        out.push({ x: 0.25 * a.x + 0.75 * b.x, y: 0.25 * a.y + 0.75 * b.y });
      }
    } else {
      out.push({ ...cur[0] });
      for (let i = 0; i < n - 1; i++) {
        const a = cur[i];
        const b = cur[i + 1];
        out.push({ x: 0.75 * a.x + 0.25 * b.x, y: 0.75 * a.y + 0.25 * b.y });
        out.push({ x: 0.25 * a.x + 0.75 * b.x, y: 0.25 * a.y + 0.75 * b.y });
      }
      out.push({ ...cur[n - 1] });
    }
    cur = out;
  }
  return cur;
}

/**
 * Check contour correctness against the TIN: every contour vertex must lie where the TIN
 * elevation equals the contour level. Returns the maximum absolute elevation error (or null
 * when the TIN cannot be sampled).
 */
export function contourElevationError(surface: Pick<TerrainSurface, 'points' | 'triangles'>, contours: ContourSet): { maxError: number; samples: number } | null {
  if (!surface.triangles.length || !contours.lines.length) return null;
  const index = new TinIndex(surface.points, surface.triangles);
  let maxError = 0;
  let samples = 0;
  for (const line of contours.lines) {
    for (let i = 0; i < line.points.length; i++) {
      const a = line.points[i];
      const b = line.points[(i + 1) % line.points.length];
      if (i === line.points.length - 1 && !line.closed) break;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const z = index.elevationAt(mid.x, mid.y);
      if (z === null) continue;
      samples++;
      const err = Math.abs(z - line.level);
      if (err > maxError) maxError = err;
    }
  }
  return { maxError, samples };
}

/** Export contours as GeoJSON (WGS84-independent: keeps the surface CRS coordinates). */
export function exportContoursGeoJson(surface: TerrainSurface): string {
  if (!surface.contours) return JSON.stringify({ type: 'FeatureCollection', features: [] });
  const features = surface.contours.lines.map((line) => {
    const coords: [number, number][] = line.points.map((p) => [p.x, p.y]);
    if (line.closed && line.points.length) coords.push([line.points[0].x, line.points[0].y]);
    return {
      type: 'Feature' as const,
      properties: {
        surface: surface.name,
        elevation: line.level,
        major: line.major,
        closed: line.closed,
        interval: surface.contours!.interval,
        crs: surface.crs ?? undefined,
      },
      geometry: { type: 'LineString' as const, coordinates: coords },
    };
  });
  return JSON.stringify(
    {
      type: 'FeatureCollection',
      name: `${surface.name} contours`,
      crs: surface.crs ? { type: 'name', properties: { name: surface.crs } } : undefined,
      features,
    },
    null,
    2,
  );
}

/** Format a DXF number. */
function dxfNum(n: number): string {
  return Number.isFinite(n) ? n.toFixed(6) : '0.000000';
}

/**
 * Export contours as DXF R12 entities (POLYLINE/VERTEX/SEQEND and TEXT labels) on layers
 * CONTOUR_MAJOR, CONTOUR_MINOR and CONTOUR_TEXT. Coordinates are unchanged surface coordinates.
 */
export function exportContoursDxf(surface: TerrainSurface, options: { labels?: boolean } = {}): string {
  const out: string[] = [];
  const g = (code: number, value: string | number) => {
    out.push(String(code));
    out.push(typeof value === 'number' ? dxfNum(value) : value);
  };
  const layers = ['CONTOUR_MAJOR', 'CONTOUR_MINOR', 'CONTOUR_TEXT'];
  g(0, 'SECTION');
  g(2, 'HEADER');
  g(9, '$ACADVER');
  g(1, 'AC1009');
  g(0, 'ENDSEC');
  g(0, 'SECTION');
  g(2, 'TABLES');
  g(0, 'TABLE');
  g(2, 'LAYER');
  g(70, layers.length);
  for (const name of layers) {
    g(0, 'LAYER');
    g(2, name);
    g(70, 0);
    g(62, name === 'CONTOUR_MAJOR' ? 5 : name === 'CONTOUR_MINOR' ? 8 : 7);
    g(6, 'CONTINUOUS');
  }
  g(0, 'ENDTAB');
  g(0, 'ENDSEC');
  g(0, 'SECTION');
  g(2, 'ENTITIES');
  if (surface.contours) {
    for (const line of surface.contours.lines) {
      if (line.points.length < 2) continue;
      g(0, 'POLYLINE');
      g(8, line.major ? 'CONTOUR_MAJOR' : 'CONTOUR_MINOR');
      g(66, 1);
      g(70, line.closed ? 1 : 0);
      g(38, line.level);
      for (const p of line.points) {
        g(0, 'VERTEX');
        g(8, line.major ? 'CONTOUR_MAJOR' : 'CONTOUR_MINOR');
        g(10, p.x);
        g(20, p.y);
        g(30, line.level);
      }
      g(0, 'SEQEND');
      if (options.labels !== false) {
        g(0, 'TEXT');
        g(8, 'CONTOUR_TEXT');
        g(10, line.labelAt.x);
        g(20, line.labelAt.y);
        g(30, line.level);
        g(40, line.major ? 2.5 : 1.8);
        g(1, formatLevel(line.level));
        g(50, line.labelAngleDeg);
      }
    }
  }
  g(0, 'ENDSEC');
  g(0, 'EOF');
  return out.join('\r\n') + '\r\n';
}

/** Format an elevation label with enough decimals for the contour precision. */
export function formatLevel(level: number): string {
  const abs = Math.abs(level);
  if (Math.abs(level - Math.round(level)) < 1e-9) return level.toFixed(0);
  if (abs >= 10) return level.toFixed(2).replace(/\.?0+$/, '');
  return level.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
}
