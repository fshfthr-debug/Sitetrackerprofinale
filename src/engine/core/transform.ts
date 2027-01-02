/** Affine 2D transforms on geometry: translate, rotate, scale, mirror. */
import { add, angleOf, normAngle, rotateAround, sub, type Vec2 } from './vec';
import type { Geometry } from './types';

export function translateGeometry(g: Geometry, delta: Vec2): Geometry {
  switch (g.kind) {
    case 'point':
      return { kind: 'point', x: g.x + delta.x, y: g.y + delta.y };
    case 'line':
      return { kind: 'line', a: add(g.a, delta), b: add(g.b, delta) };
    case 'polyline':
      return { kind: 'polyline', vertices: g.vertices.map((p) => add(p, delta)), closed: g.closed };
    case 'circle':
      return { kind: 'circle', c: add(g.c, delta), r: g.r };
    case 'arc':
      return { ...g, c: add(g.c, delta) };
    case 'text':
      return { ...g, at: add(g.at, delta) };
    case 'hatch':
      return { ...g, boundary: g.boundary.map((p) => add(p, delta)) };
    case 'dimension':
      return { ...g, a: add(g.a, delta), b: add(g.b, delta) };
  }
}

export function rotateGeometry(g: Geometry, center: Vec2, angle: number): Geometry {
  switch (g.kind) {
    case 'point': {
      const p = rotateAround({ x: g.x, y: g.y }, center, angle);
      return { kind: 'point', x: p.x, y: p.y };
    }
    case 'line':
      return {
        kind: 'line',
        a: rotateAround(g.a, center, angle),
        b: rotateAround(g.b, center, angle),
      };
    case 'polyline':
      return {
        kind: 'polyline',
        vertices: g.vertices.map((p) => rotateAround(p, center, angle)),
        closed: g.closed,
      };
    case 'circle':
      return { kind: 'circle', c: rotateAround(g.c, center, angle), r: g.r };
    case 'arc':
      return {
        ...g,
        c: rotateAround(g.c, center, angle),
        start: g.start + angle,
        end: g.end + angle,
      };
    case 'text':
      return {
        ...g,
        at: rotateAround(g.at, center, angle),
        rotation: g.rotation + angle,
      };
    case 'hatch':
      return {
        ...g,
        boundary: g.boundary.map((p) => rotateAround(p, center, angle)),
        angle: g.angle + angle,
      };
    case 'dimension':
      return {
        ...g,
        a: rotateAround(g.a, center, angle),
        b: rotateAround(g.b, center, angle),
      };
  }
}

export function scaleGeometry(g: Geometry, center: Vec2, factor: number): Geometry {
  const s = (p: Vec2): Vec2 => ({
    x: center.x + (p.x - center.x) * factor,
    y: center.y + (p.y - center.y) * factor,
  });
  switch (g.kind) {
    case 'point': {
      const p = s({ x: g.x, y: g.y });
      return { kind: 'point', x: p.x, y: p.y };
    }
    case 'line':
      return { kind: 'line', a: s(g.a), b: s(g.b) };
    case 'polyline':
      return { kind: 'polyline', vertices: g.vertices.map(s), closed: g.closed };
    case 'circle':
      return { kind: 'circle', c: s(g.c), r: g.r * factor };
    case 'arc':
      return { ...g, c: s(g.c), r: g.r * factor };
    case 'text': {
      const p = s(g.at);
      return { ...g, at: p, height: g.height * factor };
    }
    case 'hatch':
      return {
        ...g,
        boundary: g.boundary.map(s),
        spacing: g.spacing * Math.abs(factor),
      };
    case 'dimension':
      return { ...g, a: s(g.a), b: s(g.b), offset: g.offset * factor, height: g.height * Math.abs(factor) };
  }
}

/** Reflect a point across the infinite line through p1 and p2. */
export function mirrorPoint(p: Vec2, p1: Vec2, p2: Vec2): Vec2 {
  const d = sub(p2, p1);
  const l2 = d.x * d.x + d.y * d.y;
  if (l2 < 1e-18) return p;
  const t = ((p.x - p1.x) * d.x + (p.y - p1.y) * d.y) / l2;
  const foot = { x: p1.x + d.x * t, y: p1.y + d.y * t };
  return { x: 2 * foot.x - p.x, y: 2 * foot.y - p.y };
}

export function mirrorGeometry(g: Geometry, p1: Vec2, p2: Vec2): Geometry {
  const axisAngle = angleOf(sub(p2, p1));
  switch (g.kind) {
    case 'point': {
      const p = mirrorPoint({ x: g.x, y: g.y }, p1, p2);
      return { kind: 'point', x: p.x, y: p.y };
    }
    case 'line':
      return { kind: 'line', a: mirrorPoint(g.a, p1, p2), b: mirrorPoint(g.b, p1, p2) };
    case 'polyline':
      return {
        kind: 'polyline',
        vertices: g.vertices.map((p) => mirrorPoint(p, p1, p2)),
        closed: g.closed,
      };
    case 'circle':
      return { kind: 'circle', c: mirrorPoint(g.c, p1, p2), r: g.r };
    case 'arc': {
      const c = mirrorPoint(g.c, p1, p2);
      const s = mirrorPoint({ x: g.c.x + g.r * Math.cos(g.start), y: g.c.y + g.r * Math.sin(g.start) }, p1, p2);
      const e = mirrorPoint({ x: g.c.x + g.r * Math.cos(g.end), y: g.c.y + g.r * Math.sin(g.end) }, p1, p2);
      const a1 = angleOf(sub(s, c));
      const a2 = angleOf(sub(e, c));
      // Reflection reverses the arc direction, so swap start and end.
      if (g.ccw) return { kind: 'arc', c, r: g.r, start: normAngle(a2), end: normAngle(a1), ccw: true };
      return { kind: 'arc', c, r: g.r, start: normAngle(a1), end: normAngle(a2), ccw: false };
    }
    case 'text': {
      const at = mirrorPoint(g.at, p1, p2);
      // Keep text readable (MIRRTEXT=0 behaviour).
      return { ...g, at, rotation: normAngle(2 * axisAngle - g.rotation) };
    }
    case 'hatch':
      return {
        ...g,
        boundary: g.boundary.map((p) => mirrorPoint(p, p1, p2)),
        angle: 2 * axisAngle - g.angle,
      };
    case 'dimension':
      return {
        ...g,
        a: mirrorPoint(g.a, p1, p2),
        b: mirrorPoint(g.b, p1, p2),
      };
  }
}

