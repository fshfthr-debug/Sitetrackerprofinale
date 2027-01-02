/**
 * Reprojection of drawing geometry between two CRSs.
 *
 * Lines, polylines, points and text anchors are transformed point by point. Circles and arcs are
 * transformed from control points: a circle keeps its centre and a locally scaled radius; an arc
 * is rebuilt from three transformed points on the curve (start, middle, end). The projection
 * distortion between those control points is not warped, which is negligible inside one UTM zone
 * and is reported as a warning by the document.
 */
import { CrsError, transformPoint } from './crs';
import { arcFrom3Points, arcPoint } from './geometry';
import type { Geometry } from './types';
import { dist, type Vec2 } from './vec';

export interface GeometryCrsResult {
  geometry: Geometry;
  /** True for circles and arcs, whose curvature is approximated locally. */
  approximated: boolean;
}

export function transformGeometryCrs(g: Geometry, fromCode: string, toCode: string): GeometryCrsResult {
  const T = (p: Vec2): Vec2 => transformPoint(p, fromCode, toCode);
  switch (g.kind) {
    case 'point': {
      const p = T({ x: g.x, y: g.y });
      return {
        geometry: { kind: 'point', x: p.x, y: p.y, ...(g.z !== undefined ? { z: g.z } : {}) },
        approximated: false,
      };
    }
    case 'line':
      return { geometry: { kind: 'line', a: T(g.a), b: T(g.b) }, approximated: false };
    case 'polyline':
      return {
        geometry: { kind: 'polyline', vertices: g.vertices.map((v) => T(v)), closed: g.closed },
        approximated: false,
      };
    case 'text':
      return { geometry: { ...g, at: T(g.at) }, approximated: false };
    case 'circle': {
      const c = T(g.c);
      const east = T({ x: g.c.x + g.r, y: g.c.y });
      const r = dist(c, east);
      if (!(r > 1e-12)) throw new CrsError('A circle collapsed to zero radius during transformation.');
      return { geometry: { kind: 'circle', c, r }, approximated: true };
    }
    case 'arc': {
      const s = T(arcPoint(g, 0));
      const m = T(arcPoint(g, 0.5));
      const e = T(arcPoint(g, 1));
      const arc = arcFrom3Points(s, m, e);
      if (!arc) throw new CrsError('An arc became degenerate during transformation.');
      return { geometry: arc, approximated: true };
    }
    case 'hatch': {
      const boundary = g.boundary.map((v) => T(v));
      const p0 = g.boundary[0] ?? { x: 0, y: 0 };
      const scale = dist(T(p0), T({ x: p0.x + 1, y: p0.y }));
      return {
        geometry: { ...g, boundary, spacing: g.spacing * (Number.isFinite(scale) && scale > 0 ? scale : 1) },
        approximated: true,
      };
    }
    case 'dimension': {
      const a = T(g.a);
      const b = T(g.b);
      const oldLen = dist(g.a, g.b);
      const newLen = dist(a, b);
      const scale = oldLen > 1e-12 && Number.isFinite(newLen) ? newLen / oldLen : 1;
      return {
        geometry: { ...g, a, b, offset: g.offset * scale, height: g.height * scale },
        approximated: true,
      };
    }
  }
}
