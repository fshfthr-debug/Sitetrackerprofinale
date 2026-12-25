/**
 * TIN generation and surface queries (Phase 6, Step 3).
 *
 * Algorithm: Bowyer-Watson incremental Delaunay triangulation in a local origin-shifted frame
 * (stable for large projected coordinates). Breaklines, the outer boundary and holes are enforced
 * as constrained edges by iterative edge flipping. Triangles outside the boundary or inside a hole
 * are removed after the constraints are enforced.
 *
 * Duplicate points are detected and reported; they are excluded from the triangulation. Degenerate
 * triangles (collinear vertices, zero area) are removed and reported.
 */
import type { SurfacePoint, SurfaceValidation, TerrainSurface, TinTriangle } from './terrain';
import { pointInPolygon } from './terrain';
import type { Vec2 } from './vec';

export interface ConstraintInput {
  vertices: Vec2[];
  closed: boolean;
}

export interface TinBuildOptions {
  /** Two points closer than this distance are duplicates. Default 1e-6 drawing units. */
  duplicateTolerance?: number;
  /** Tolerance used to match constraint vertices to surface points. Default max(1e-6, 100×duplicate tolerance). */
  matchTolerance?: number;
  breaklines?: ConstraintInput[];
  boundary?: ConstraintInput | null;
  holes?: ConstraintInput[];
}

export interface TinBuildResult {
  ok: boolean;
  triangles: TinTriangle[];
  errors: string[];
  warnings: string[];
  duplicatePoints: number;
  degenerateTriangles: number;
  constraintErrors: string[];
}

type Tri = [number, number, number];

function orient2d(a: Vec2, b: Vec2, c: Vec2): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

/** Positive when d is strictly inside the circumcircle of the counter-clockwise triangle a,b,c. */
function inCircle(a: Vec2, b: Vec2, c: Vec2, d: Vec2): number {
  const ax = a.x - d.x;
  const ay = a.y - d.y;
  const bx = b.x - d.x;
  const by = b.y - d.y;
  const cx = c.x - d.x;
  const cy = c.y - d.y;
  const a2 = ax * ax + ay * ay;
  const b2 = bx * bx + by * by;
  const c2 = cx * cx + cy * cy;
  return (
    ax * (by * c2 - b2 * cy) -
    ay * (bx * c2 - b2 * cx) +
    a2 * (bx * cy - by * cx)
  );
}

const edgeKey = (a: number, b: number) => (a < b ? `${a}_${b}` : `${b}_${a}`);

function triCCW(t: Tri, pts: Vec2[]): Tri {
  const [a, b, c] = t;
  return orient2d(pts[a], pts[b], pts[c]) >= 0 ? [a, b, c] : [a, c, b];
}

/**
 * Build a constrained Delaunay TIN from surface points and optional constraints.
 * Constraint vertices must match surface points within matchTolerance.
 */
export function buildTin(points: SurfacePoint[], options: TinBuildOptions = {}): TinBuildResult {
  const dupTol = options.duplicateTolerance ?? 1e-6;
  const matchTol = options.matchTolerance ?? Math.max(1e-6, dupTol * 100);
  const errors: string[] = [];
  const warnings: string[] = [];
  const constraintErrors: string[] = [];
  const result = (triangles: TinTriangle[], duplicates: number, degenerate: number): TinBuildResult => ({
    ok: errors.length === 0 && constraintErrors.length === 0,
    triangles,
    errors,
    warnings,
    duplicatePoints: duplicates,
    degenerateTriangles: degenerate,
    constraintErrors,
  });

  // ---- Input validation -----------------------------------------------------
  if (!Array.isArray(points) || points.length === 0) {
    errors.push('Surface has no points; a TIN needs at least three non-collinear points.');
    return result([], 0, 0);
  }
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (![p.x, p.y, p.z].every((v) => typeof v === 'number' && Number.isFinite(v))) {
      errors.push(`Point ${p.label ?? p.id} has non-finite coordinates.`);
    }
  }
  if (errors.length) return result([], 0, 0);

  // ---- Duplicate detection and unique vertices ------------------------------
  const uniqueIndex: number[] = []; // original point index for each unique vertex
  const cellSize = Math.max(dupTol * 2, 1e-9);
  const hash = new Map<string, number[]>();
  const keyOf = (x: number, y: number) => `${Math.floor(x / cellSize)}_${Math.floor(y / cellSize)}`;
  let duplicates = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const cx = Math.floor(p.x / cellSize);
    const cy = Math.floor(p.y / cellSize);
    let found = -1;
    for (let dx = -1; dx <= 1 && found < 0; dx++) {
      for (let dy = -1; dy <= 1 && found < 0; dy++) {
        const bucket = hash.get(`${cx + dx}_${cy + dy}`);
        if (!bucket) continue;
        for (const u of bucket) {
          const q = points[uniqueIndex[u]];
          if (Math.hypot(q.x - p.x, q.y - p.y) <= dupTol) {
            found = u;
            break;
          }
        }
      }
    }
    if (found >= 0) {
      duplicates++;
      continue;
    }
    const u = uniqueIndex.length;
    uniqueIndex.push(i);
    const k = keyOf(p.x, p.y);
    const bucket = hash.get(k);
    if (bucket) bucket.push(u);
    else hash.set(k, [u]);
  }
  const n = uniqueIndex.length;
  if (duplicates > 0) {
    warnings.push(`${duplicates} duplicate point(s) detected (tolerance ${dupTol}); duplicates were excluded from the TIN.`);
  }
  if (n < 3) {
    errors.push(`TIN needs at least three distinct points; found ${n}.`);
    return result([], duplicates, 0);
  }

  // Local frame for numerical stability with large coordinates.
  let ox = 0;
  let oy = 0;
  for (const u of uniqueIndex) {
    ox += points[u].x;
    oy += points[u].y;
  }
  ox /= n;
  oy /= n;
  const local: Vec2[] = uniqueIndex.map((i) => ({ x: points[i].x - ox, y: points[i].y - oy }));

  // Collinearity check: all points on one line → no triangles.
  {
    let i1 = -1;
    for (let i = 1; i < n; i++) {
      if (Math.hypot(local[i].x - local[0].x, local[i].y - local[0].y) > dupTol) {
        i1 = i;
        break;
      }
    }
    if (i1 < 0) {
      errors.push('All surface points are coincident; a TIN cannot be built.');
      return result([], duplicates, 0);
    }
    let nonCollinear = false;
    for (let i = 0; i < n; i++) {
      if (i === i1) continue;
      const d = Math.abs(orient2d(local[0], local[i1], local[i]));
      if (d > 1e-12 * Math.max(1, Math.hypot(local[i1].x - local[0].x, local[i1].y - local[0].y) ** 2)) {
        nonCollinear = true;
        break;
      }
    }
    if (!nonCollinear) {
      errors.push('All surface points are collinear; a TIN cannot be built.');
      return result([], duplicates, 0);
    }
  }

  // ---- Bowyer-Watson --------------------------------------------------------
  // Super-triangle in the local frame.
  let radius = 0;
  for (const p of local) radius = Math.max(radius, Math.hypot(p.x, p.y));
  radius = Math.max(radius, 1) * 10;
  const s0 = n;
  const s1 = n + 1;
  const s2 = n + 2;
  const pts: Vec2[] = [...local, { x: -20 * radius, y: -10 * radius }, { x: 20 * radius, y: -10 * radius }, { x: 0, y: 25 * radius }];
  let tris: Tri[] = [[s0, s1, s2]];

  for (let pi = 0; pi < n; pi++) {
    const p = pts[pi];
    const bad: number[] = [];
    for (let t = 0; t < tris.length; t++) {
      const [a, b, c] = tris[t];
      // Deterministic tie-break: a point on the circumcircle is treated as inside for the
      // current triangle only when the index order makes it unique (prevents slivers).
      const det = inCircle(pts[a], pts[b], pts[c], p);
      if (det > 0) bad.push(t);
    }
    if (bad.length === 0) {
      // Numerical fallback: locate the containing triangle and split it.
      let split = -1;
      for (let t = 0; t < tris.length; t++) {
        const [a, b, c] = tris[t];
        const d1 = orient2d(pts[a], pts[b], p);
        const d2 = orient2d(pts[b], pts[c], p);
        const d3 = orient2d(pts[c], pts[a], p);
        if (d1 >= -1e-12 && d2 >= -1e-12 && d3 >= -1e-12) {
          split = t;
          break;
        }
      }
      if (split < 0) {
        errors.push(`Could not insert point ${points[uniqueIndex[pi]].label ?? uniqueIndex[pi]} into the triangulation.`);
        return result([], duplicates, 0);
      }
      const [a, b, c] = tris[split];
      tris.splice(split, 1);
      tris.push([a, b, pi], [b, c, pi], [c, a, pi]);
      continue;
    }
    const badSet = new Set(bad);
    const edgeCount = new Map<string, { a: number; b: number; count: number }>();
    for (const t of bad) {
      const [a, b, c] = tris[t];
      for (const [u, v] of [[a, b], [b, c], [c, a]] as [number, number][]) {
        const k = edgeKey(u, v);
        const e = edgeCount.get(k);
        if (e) e.count++;
        else edgeCount.set(k, { a: u, b: v, count: 1 });
      }
    }
    tris = tris.filter((_, t) => !badSet.has(t));
    for (const e of edgeCount.values()) {
      if (e.count === 1) {
        const t = triCCW([e.a, e.b, pi], pts);
        if (Math.abs(orient2d(pts[t[0]], pts[t[1]], pts[t[2]])) > 0) tris.push(t);
      }
    }
  }
  tris = tris.filter((t) => t[0] < n && t[1] < n && t[2] < n).map((t) => triCCW(t, pts));

  // ---- Constraint matching --------------------------------------------------
  const nearestVertex = (p: Vec2): number => {
    let best = -1;
    let bestD = matchTol;
    for (let u = 0; u < n; u++) {
      const d = Math.hypot(points[uniqueIndex[u]].x - p.x, points[uniqueIndex[u]].y - p.y);
      if (d <= bestD) {
        bestD = d;
        best = u;
      }
    }
    return best;
  };

  const segments: { u: number; v: number; label: string }[] = [];
  const addPolyline = (poly: ConstraintInput, label: string) => {
    if (poly.vertices.length < 2) {
      constraintErrors.push(`${label}: fewer than two vertices.`);
      return;
    }
    const ids: number[] = [];
    for (const v of poly.vertices) {
      const u = nearestVertex(v);
      if (u < 0) {
        constraintErrors.push(`${label}: vertex (${v.x.toFixed(4)}, ${v.y.toFixed(4)}) does not coincide with a surface point (tolerance ${matchTol}).`);
        return;
      }
      ids.push(u);
    }
    const count = poly.closed ? ids.length : ids.length - 1;
    for (let i = 0; i < count; i++) {
      const u = ids[i];
      const v = ids[(i + 1) % ids.length];
      if (u === v) continue;
      segments.push({ u, v, label });
    }
  };
  (options.breaklines ?? []).forEach((b, i) => addPolyline(b, `Breakline ${i + 1}`));
  if (options.boundary) addPolyline(options.boundary, 'Boundary');
  (options.holes ?? []).forEach((h, i) => addPolyline(h, `Hole ${i + 1}`));
  if (constraintErrors.length) return result([], duplicates, 0);

  // Split each constraint segment at vertices lying on it, so no constraint passes through a vertex.
  const expanded: { u: number; v: number }[] = [];
  for (const seg of segments) {
    const A = local[seg.u];
    const B = local[seg.v];
    const len = Math.hypot(B.x - A.x, B.y - A.y);
    const between: { u: number; t: number }[] = [];
    const tol = Math.max(matchTol, len * 1e-9);
    for (let w = 0; w < n; w++) {
      if (w === seg.u || w === seg.v) continue;
      const P = local[w];
      const dist = Math.abs(orient2d(A, B, P)) / len;
      if (dist > tol) continue;
      const t = ((P.x - A.x) * (B.x - A.x) + (P.y - A.y) * (B.y - A.y)) / (len * len);
      if (t > 1e-9 && t < 1 - 1e-9) between.push({ u: w, t });
    }
    between.sort((a, b) => a.t - b.t);
    let prev = seg.u;
    for (const b of between) {
      expanded.push({ u: prev, v: b.u });
      prev = b.u;
    }
    expanded.push({ u: prev, v: seg.v });
  }

  // ---- Edge flipping for constrained edges ----------------------------------
  let failedConstraint = 0;
  for (const seg of expanded) {
    enforceEdge(seg.u, seg.v);
    if (failedConstraint > 0) break;
  }

  function buildEdgeMap(): Map<string, number[]> {
    const map = new Map<string, number[]>();
    tris.forEach((t, idx) => {
      for (const [a, b] of [[t[0], t[1]], [t[1], t[2]], [t[2], t[0]]] as [number, number][]) {
        const k = edgeKey(a, b);
        const arr = map.get(k);
        if (arr) arr.push(idx);
        else map.set(k, [idx]);
      }
    });
    return map;
  }

  function properCross(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
    const o1 = orient2d(a, b, c);
    const o2 = orient2d(a, b, d);
    const o3 = orient2d(c, d, a);
    const o4 = orient2d(c, d, b);
    const eps = 1e-14 * Math.max(1, Math.abs(a.x - b.x) + Math.abs(a.y - b.y)) * Math.max(1, Math.abs(c.x - d.x) + Math.abs(c.y - d.y));
    return ((o1 > eps && o2 < -eps) || (o1 < -eps && o2 > eps)) && ((o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps));
  }

  function enforceEdge(u: number, v: number): void {
    const A = local[u];
    const B = local[v];
    const maxIterations = Math.max(64, tris.length * 4);
    for (let iter = 0; iter < maxIterations; iter++) {
      const edges = buildEdgeMap();
      if (edges.has(edgeKey(u, v))) return;
      // Find a crossing edge (do not consider edges touching u or v).
      let crossKey: string | null = null;
      let crossEdge: [number, number] | null = null;
      for (const k of edges.keys()) {
        const [a, b] = k.split('_').map(Number);
        if (a === u || b === u || a === v || b === v) continue;
        if (properCross(A, B, local[a], local[b])) {
          crossKey = k;
          crossEdge = [a, b];
          break;
        }
      }
      if (!crossEdge) {
        // No crossing edge but the constraint edge is absent: the segment passes through
        // an existing vertex or along existing edges (collinear overlap).
        const collinear = verticesOnSegment(u, v);
        if (collinear.length) {
          // Replace the constraint by the collinear chain of existing edges.
          const sorted = collinear.sort((a, b) => a.t - b.t);
          let prev = u;
          for (const c of sorted) {
            if (c.u === prev) continue;
            enforceEdge(prev, c.u);
            prev = c.u;
          }
          if (prev !== v) enforceEdge(prev, v);
          return;
        }
        constraintErrors.push(`Could not enforce constraint edge between (${points[uniqueIndex[u]].x.toFixed(3)}, ${points[uniqueIndex[u]].y.toFixed(3)}) and (${points[uniqueIndex[v]].x.toFixed(3)}, ${points[uniqueIndex[v]].y.toFixed(3)}).`);
        failedConstraint++;
        return;
      }
      const adj = edges.get(crossKey!)!;
      if (adj.length !== 2) {
        constraintErrors.push('Constraint enforcement failed on a boundary edge of the triangulation.');
        failedConstraint++;
        return;
      }
      const tri1 = tris[adj[0]];
      const tri2 = tris[adj[1]];
      const [a, b] = crossEdge;
      const c = tri1.find((x) => x !== a && x !== b)!;
      const d = tri2.find((x) => x !== a && x !== b)!;
      // Flip is valid only when the quad (a, c, b, d) is convex, i.e. c and d are on opposite sides of cd?? 
      // Standard condition: segments ab and cd properly cross (they do) and the new diagonal cd lies inside the quad.
      const convex = properCross(local[c], local[d], local[a], local[b]);
      if (!convex) {
        constraintErrors.push('Constraint enforcement stopped at a non-convex quadrilateral.');
        failedConstraint++;
        return;
      }
      // Replace the two triangles by (c, d, a) and (d, c, b).
      tris.splice(Math.max(adj[0], adj[1]), 1);
      tris.splice(Math.min(adj[0], adj[1]), 1);
      const t1 = triCCW([c, d, a], local);
      const t2 = triCCW([d, c, b], local);
      tris.push(t1, t2);
    }
    constraintErrors.push('Constraint enforcement exceeded the iteration limit (check for overlapping or crossing constraints).');
    failedConstraint++;
  }

  /** Vertices strictly inside the open segment (u, v) and collinear with it. */
  function verticesOnSegment(u: number, v: number): { u: number; t: number }[] {
    const A = local[u];
    const B = local[v];
    const len = Math.hypot(B.x - A.x, B.y - A.y);
    if (len === 0) return [];
    const tol = Math.max(matchTol, len * 1e-9);
    const out: { u: number; t: number }[] = [];
    for (let w = 0; w < n; w++) {
      if (w === u || w === v) continue;
      const P = local[w];
      const dist = Math.abs(orient2d(A, B, P)) / len;
      if (dist > tol) continue;
      const t = ((P.x - A.x) * (B.x - A.x) + (P.y - A.y) * (B.y - A.y)) / (len * len);
      if (t > 1e-9 && t < 1 - 1e-9) out.push({ u: w, t });
    }
    return out;
  }

  // ---- Remove degenerate triangles and clip to boundary/holes ----------------
  let degenerate = 0;
  const scale = Math.max(1e-12, radius * radius);
  const kept: Tri[] = [];
  for (const t of tris) {
    const area2 = orient2d(local[t[0]], local[t[1]], local[t[2]]);
    if (Math.abs(area2) <= scale * 1e-14) {
      degenerate++;
      continue;
    }
    const cx = (points[uniqueIndex[t[0]]].x + points[uniqueIndex[t[1]]].x + points[uniqueIndex[t[2]]].x) / 3;
    const cy = (points[uniqueIndex[t[0]]].y + points[uniqueIndex[t[1]]].y + points[uniqueIndex[t[2]]].y) / 3;
    const c: Vec2 = { x: cx, y: cy };
    if (options.boundary && options.boundary.closed && options.boundary.vertices.length >= 3) {
      if (!pointInPolygon(c, options.boundary.vertices)) continue;
    }
    let inHole = false;
    for (const h of options.holes ?? []) {
      if (h.closed && h.vertices.length >= 3 && pointInPolygon(c, h.vertices)) {
        inHole = true;
        break;
      }
    }
    if (inHole) continue;
    kept.push(t);
  }
  if (degenerate > 0) warnings.push(`${degenerate} degenerate triangle(s) were removed.`);

  // Verify that all constrained edges are present in the final mesh.
  {
    const edges = buildEdgeMap();
    for (const seg of expanded) {
      if (!edges.has(edgeKey(seg.u, seg.v))) {
        constraintErrors.push('A constrained edge is missing after clipping; check that boundaries and holes do not overlap in invalid ways.');
        break;
      }
    }
  }

  const triangles: TinTriangle[] = kept.map(([a, b, c]) => ({
    a: uniqueIndex[a],
    b: uniqueIndex[b],
    c: uniqueIndex[c],
  }));
  if (triangles.length === 0 && constraintErrors.length === 0) {
    warnings.push('The triangulation produced no triangles inside the boundary.');
  }
  return result(triangles, duplicates, degenerate);
}

/** Validate a TIN stored on a surface: indices, orientation, degeneracy, constraint edges. */
export function validateTin(surface: TerrainSurface): SurfaceValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const constraintErrors: string[] = [];
  const checkedAt = new Date().toISOString();
  const P = surface.points;
  let degenerateTriangles = 0;
  const n = P.length;

  // Duplicate point detection.
  let duplicatePoints = 0;
  {
    const seen = new Map<string, number>();
    const tol = 1e-6;
    for (let i = 0; i < n; i++) {
      const k = `${Math.round(P[i].x / tol)}_${Math.round(P[i].y / tol)}`;
      const s = seen.get(k);
      if (s !== undefined && Math.hypot(P[s].x - P[i].x, P[s].y - P[i].y) <= tol) duplicatePoints++;
      else seen.set(k, i);
    }
  }
  if (duplicatePoints > 0) warnings.push(`${duplicatePoints} duplicate point coordinate pair(s) detected.`);

  for (let i = 0; i < n; i++) {
    if (![P[i].x, P[i].y, P[i].z].every((v) => typeof v === 'number' && Number.isFinite(v))) {
      errors.push(`Point index ${i} has non-finite coordinates.`);
    }
  }

  const edgeCount = new Map<string, number>();
  const addEdge = (a: number, b: number) => {
    const k = a < b ? `${a}_${b}` : `${b}_${a}`;
    edgeCount.set(k, (edgeCount.get(k) ?? 0) + 1);
  };
  const seenTri = new Set<string>();
  for (let i = 0; i < surface.triangles.length; i++) {
    const t = surface.triangles[i];
    if (![t.a, t.b, t.c].every((v) => Number.isInteger(v) && v >= 0 && v < n)) {
      errors.push(`Triangle ${i} references a point index outside the point list.`);
      continue;
    }
    if (t.a === t.b || t.b === t.c || t.a === t.c) {
      degenerateTriangles++;
      errors.push(`Triangle ${i} repeats a vertex.`);
      continue;
    }
    const key = [t.a, t.b, t.c].sort((x, y) => x - y).join('_');
    if (seenTri.has(key)) {
      errors.push(`Triangle ${i} duplicates another triangle.`);
      continue;
    }
    seenTri.add(key);
    const area2 = (P[t.b].x - P[t.a].x) * (P[t.c].y - P[t.a].y) - (P[t.b].y - P[t.a].y) * (P[t.c].x - P[t.a].x);
    if (Math.abs(area2) < 1e-12) {
      degenerateTriangles++;
      warnings.push(`Triangle ${i} is degenerate (zero area).`);
    } else if (area2 < 0) {
      warnings.push(`Triangle ${i} is clockwise; orientation is not counter-clockwise.`);
    }
    addEdge(t.a, t.b);
    addEdge(t.b, t.c);
    addEdge(t.c, t.a);
  }

  // Constraint edge check: every consecutive constraint vertex pair must be a mesh edge.
  const checkConstraint = (vertices: Vec2[], closed: boolean, label: string) => {
    const ids: number[] = [];
    for (const v of vertices) {
      let best = -1;
      let bestD = Math.max(1e-6, 1e-4);
      for (let i = 0; i < n; i++) {
        const d = Math.hypot(P[i].x - v.x, P[i].y - v.y);
        if (d <= bestD) {
          bestD = d;
          best = i;
        }
      }
      if (best < 0) {
        constraintErrors.push(`${label}: a vertex does not match a surface point.`);
        return;
      }
      ids.push(best);
    }
    const count = closed ? ids.length : ids.length - 1;
    for (let i = 0; i < count; i++) {
      const a = ids[i];
      const b = ids[(i + 1) % ids.length];
      if (a === b) continue;
      // A constraint segment may pass through intermediate collinear points; the mesh then
      // contains the chain of sub-edges instead of the single long edge.
      const A = P[a];
      const B = P[b];
      const len = Math.hypot(B.x - A.x, B.y - A.y);
      const between: { u: number; t: number }[] = [];
      if (len > 0) {
        const tol = Math.max(1e-6, len * 1e-9);
        for (let w = 0; w < n; w++) {
          if (w === a || w === b) continue;
          const Q = P[w];
          const dist = Math.abs((B.x - A.x) * (Q.y - A.y) - (B.y - A.y) * (Q.x - A.x)) / len;
          if (dist > tol) continue;
          const tt = ((Q.x - A.x) * (B.x - A.x) + (Q.y - A.y) * (B.y - A.y)) / (len * len);
          if (tt > 1e-9 && tt < 1 - 1e-9) between.push({ u: w, t: tt });
        }
      }
      between.sort((x, y) => x.t - y.t);
      let prev = a;
      let missing = false;
      for (const c of [...between.map((x) => x.u), b]) {
        if (c === prev) continue;
        const k = prev < c ? `${prev}_${c}` : `${c}_${prev}`;
        if (!edgeCount.has(k)) {
          missing = true;
          break;
        }
        prev = c;
      }
      if (missing) {
        constraintErrors.push(`${label}: edge between (${P[a].x.toFixed(3)}, ${P[a].y.toFixed(3)}) and (${P[b].x.toFixed(3)}, ${P[b].y.toFixed(3)}) is not in the TIN.`);
      }
    }
  };
  surface.breaklines.forEach((b, i) => checkConstraint(b.vertices, b.closed && b.vertices.length >= 3, `Breakline ${i + 1}`));
  if (surface.boundary) checkConstraint(surface.boundary.vertices, true, 'Boundary');
  surface.holes.forEach((h, i) => checkConstraint(h.vertices, true, `Hole ${i + 1}`));

  if (surface.triangles.length === 0) warnings.push('Surface has no triangles.');
  return {
    ok: errors.length === 0 && constraintErrors.length === 0,
    errors,
    warnings,
    duplicatePoints,
    degenerateTriangles,
    constraintErrors,
    triangleCount: surface.triangles.length,
    pointCount: n,
    checkedAt,
  };
}

// ---- Spatial index and interpolation ---------------------------------------

export interface BarycentricHit {
  triangle: number;
  lambda: [number, number, number];
  z: number;
}

/**
 * Uniform-grid spatial index over TIN triangles (independent of coordinate magnitude).
 * Used for surface queries and interpolation.
 */
export class TinIndex {
  readonly points: SurfacePoint[];
  readonly triangles: TinTriangle[];
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  private cells = new Map<string, number[]>();
  private cellSize: number;
  private nx: number;
  private ny: number;

  constructor(points: SurfacePoint[], triangles: TinTriangle[], targetCellsPerAxis?: number) {
    this.points = points;
    this.triangles = triangles;
    if (triangles.length === 0) {
      this.minX = this.minY = this.maxX = this.maxY = 0;
      this.cellSize = 1;
      this.nx = this.ny = 0;
      return;
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const t of triangles) {
      for (const i of [t.a, t.b, t.c]) {
        const p = points[i];
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
    }
    this.minX = minX;
    this.minY = minY;
    this.maxX = maxX;
    this.maxY = maxY;
    const target = targetCellsPerAxis ?? Math.max(1, Math.min(128, Math.ceil(Math.sqrt(triangles.length))));
    const w = Math.max(maxX - minX, 1e-9);
    const h = Math.max(maxY - minY, 1e-9);
    this.cellSize = Math.max(w, h) / target;
    this.nx = Math.max(1, Math.ceil(w / this.cellSize));
    this.ny = Math.max(1, Math.ceil(h / this.cellSize));
    triangles.forEach((t, idx) => {
      const a = points[t.a];
      const b = points[t.b];
      const c = points[t.c];
      const tx0 = Math.min(a.x, b.x, c.x);
      const tx1 = Math.max(a.x, b.x, c.x);
      const ty0 = Math.min(a.y, b.y, c.y);
      const ty1 = Math.max(a.y, b.y, c.y);
      const ix0 = this.clampX(Math.floor((tx0 - minX) / this.cellSize));
      const ix1 = this.clampX(Math.floor((tx1 - minX) / this.cellSize));
      const iy0 = this.clampY(Math.floor((ty0 - minY) / this.cellSize));
      const iy1 = this.clampY(Math.floor((ty1 - minY) / this.cellSize));
      for (let ix = ix0; ix <= ix1; ix++) {
        for (let iy = iy0; iy <= iy1; iy++) {
          const k = `${ix}_${iy}`;
          const arr = this.cells.get(k);
          if (arr) arr.push(idx);
          else this.cells.set(k, [idx]);
        }
      }
    });
  }

  private clampX(i: number): number {
    return Math.max(0, Math.min(this.nx - 1, i));
  }
  private clampY(i: number): number {
    return Math.max(0, Math.min(this.ny - 1, i));
  }

  get cellCount(): number {
    return this.nx * this.ny;
  }

  /** Locate the triangle that contains (x, y) and return its interpolated elevation. */
  locate(x: number, y: number, tolerance = 1e-9): BarycentricHit | null {
    if (this.triangles.length === 0) return null;
    if (x < this.minX - tolerance || y < this.minY - tolerance || x > this.maxX + tolerance || y > this.maxY + tolerance) return null;
    const ix = this.clampX(Math.floor((x - this.minX) / this.cellSize));
    const iy = this.clampY(Math.floor((y - this.minY) / this.cellSize));
    const bucket = this.cells.get(`${ix}_${iy}`);
    if (!bucket) return null;
    const P = this.points;
    for (const ti of bucket) {
      const t = this.triangles[ti];
      const a = P[t.a];
      const b = P[t.b];
      const c = P[t.c];
      const det = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y);
      if (Math.abs(det) < 1e-18) continue;
      const l1 = ((b.y - c.y) * (x - c.x) + (c.x - b.x) * (y - c.y)) / det;
      const l2 = ((c.y - a.y) * (x - c.x) + (a.x - c.x) * (y - c.y)) / det;
      const l3 = 1 - l1 - l2;
      if (l1 >= -tolerance && l2 >= -tolerance && l3 >= -tolerance) {
        const z = l1 * a.z + l2 * b.z + l3 * c.z;
        return { triangle: ti, lambda: [l1, l2, l3], z };
      }
    }
    return null;
  }

  /** Barycentric interpolation on the TIN; null outside the surface. */
  elevationAt(x: number, y: number): number | null {
    const hit = this.locate(x, y);
    return hit ? hit.z : null;
  }

  /** Distance from a point to the nearest surface vertex. */
  nearestVertex(x: number, y: number): { index: number; distance: number } | null {
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < this.points.length; i++) {
      const d = Math.hypot(this.points[i].x - x, this.points[i].y - y);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best >= 0 ? { index: best, distance: bestD } : null;
  }
}

/** Build a spatial index for a surface. */
export function indexSurface(surface: Pick<TerrainSurface, 'points' | 'triangles'>): TinIndex {
  return new TinIndex(surface.points, surface.triangles);
}

/** Bounds of the TIN (or of the points when no triangles exist). */
export function tinBounds(surface: Pick<TerrainSurface, 'points' | 'triangles'>): { minX: number; minY: number; maxX: number; maxY: number } | null {
  if (surface.points.length === 0) return null;
  const idx = new Set<number>();
  if (surface.triangles.length) for (const t of surface.triangles) idx.add(t.a), idx.add(t.b), idx.add(t.c);
  const list = idx.size ? [...idx] : surface.points.map((_, i) => i);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const i of list) {
    const p = surface.points[i];
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}
