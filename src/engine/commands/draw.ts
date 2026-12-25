/** Drawing commands: POINT, LINE, PLINE, CIRCLE, ARC, RECTANGLE, POLYGON, TEXT. */
import { arcFrom3Points, polylineGeometry, textGeometry } from '../core/geometry';
import { TAU, dist, type Vec2 } from '../core/vec';
import type { CommandDef } from './types';

export const DRAW_COMMANDS: CommandDef[] = [
  {
    name: 'POINT',
    title: 'Point',
    aliases: ['PO'],
    group: 'draw',
    description: 'Place a single point.',
    async run(api) {
      const p = await api.promptPoint('Specify point:', { allowEnter: true });
      if (p.kind !== 'point') return;
      api.doc.addEntity({ kind: 'point', x: p.point.x, y: p.point.y });
      api.log('Point created.');
    },
  },
  {
    name: 'LINE',
    title: 'Line',
    aliases: ['L'],
    group: 'draw',
    description: 'Draw connected line segments.',
    async run(api) {
      const first = await api.promptPoint('Specify first point:', { allowEnter: true });
      if (first.kind !== 'point') return;
      let prev = first.point;
      let count = 0;
      while (true) {
        const next = await api.promptPoint('Specify next point or press Enter to finish:', {
          base: prev,
          rubber: { kind: 'line', from: prev },
          allowEnter: true,
        });
        if (next.kind === 'keyword' || next.kind === 'enter' || next.kind === 'number') break;
        if (dist(prev, next.point) < 1e-9) {
          api.log('Zero-length segment ignored.', 'warn');
          continue;
        }
        api.doc.addEntity({ kind: 'line', a: prev, b: next.point });
        prev = next.point;
        count++;
      }
      if (count === 0) api.log('No line segments created.', 'warn');
      else api.log(`Created ${count} line segment(s).`);
    },
  },
  {
    name: 'PLINE',
    title: 'Polyline',
    aliases: ['PL', 'POLYLINE'],
    group: 'draw',
    description: 'Draw a connected polyline. Type C to close it.',
    async run(api) {
      const first = await api.promptPoint('Specify start point:', { allowEnter: true });
      if (first.kind !== 'point') return;
      const pts: Vec2[] = [first.point];
      let closed = false;
      while (true) {
        const next = await api.promptPoint('Specify next point or [Close] (Enter to finish):', {
          base: pts[pts.length - 1],
          rubber: { kind: 'polyline', points: pts.slice() },
          keywords: ['Close'],
          allowEnter: true,
        });
        if (next.kind === 'keyword') {
          closed = true;
          break;
        }
        if (next.kind !== 'point') break;
        if (dist(pts[pts.length - 1], next.point) < 1e-9) continue;
        pts.push(next.point);
      }
      if (pts.length < 2) {
        api.log('PLINE needs at least two points.', 'warn');
        return;
      }
      if (closed && pts.length < 3) {
        api.log('A closed polyline needs at least three points; drawn open.', 'warn');
        closed = false;
      }
      api.doc.addEntity(polylineGeometry(pts, closed));
      api.log(`Created ${closed ? 'closed ' : ''}polyline with ${pts.length} vertices.`);
    },
  },
  {
    name: 'CIRCLE',
    title: 'Circle',
    aliases: ['C'],
    group: 'draw',
    description: 'Draw a circle from center and radius.',
    async run(api) {
      const c = await api.promptPoint('Specify center point:', { allowEnter: true });
      if (c.kind !== 'point') return;
      const r = await api.promptPoint('Specify radius (type a value or pick a point):', {
        base: c.point,
        rubber: { kind: 'circle', center: c.point },
        acceptNumber: true,
        allowEnter: true,
      });
      let radius = 0;
      if (r.kind === 'number') radius = r.value;
      else if (r.kind === 'point') radius = dist(c.point, r.point);
      else return;
      if (!(radius > 1e-9)) {
        api.log('Radius must be positive.', 'warn');
        return;
      }
      api.doc.addEntity({ kind: 'circle', c: c.point, r: radius });
      api.log('Circle created.');
    },
  },
  {
    name: 'ARC',
    title: 'Arc',
    aliases: ['A'],
    group: 'draw',
    description: 'Draw an arc through three points (start, point on arc, end).',
    async run(api) {
      const p1 = await api.promptPoint('Specify start point of arc:', { allowEnter: true });
      if (p1.kind !== 'point') return;
      const p2 = await api.promptPoint('Specify second point on arc:', {
        base: p1.point,
        rubber: { kind: 'line', from: p1.point },
        allowEnter: true,
      });
      if (p2.kind !== 'point') return;
      const p3 = await api.promptPoint('Specify end point of arc:', {
        base: p2.point,
        rubber: { kind: 'arc3', p1: p1.point, p2: p2.point },
        allowEnter: true,
      });
      if (p3.kind !== 'point') return;
      const arc = arcFrom3Points(p1.point, p2.point, p3.point);
      if (!arc) {
        api.log('The three points are collinear or too close. Arc not created.', 'warn');
        return;
      }
      api.doc.addEntity(arc);
      api.log('Arc created.');
    },
  },
  {
    name: 'RECTANGLE',
    title: 'Rectangle',
    aliases: ['REC', 'RECTANG'],
    group: 'draw',
    description: 'Draw a rectangle from two opposite corners (stored as a closed polyline).',
    async run(api) {
      const c1 = await api.promptPoint('Specify first corner:', { allowEnter: true });
      if (c1.kind !== 'point') return;
      const c2 = await api.promptPoint('Specify opposite corner:', {
        base: c1.point,
        rubber: { kind: 'rect', from: c1.point },
        allowEnter: true,
      });
      if (c2.kind !== 'point') return;
      const a = c1.point;
      const b = c2.point;
      if (Math.abs(b.x - a.x) < 1e-9 || Math.abs(b.y - a.y) < 1e-9) {
        api.log('Rectangle has zero width or height. Not created.', 'warn');
        return;
      }
      api.doc.addEntity(
        polylineGeometry(
          [
            { x: a.x, y: a.y },
            { x: b.x, y: a.y },
            { x: b.x, y: b.y },
            { x: a.x, y: b.y },
          ],
          true,
        ),
        { properties: { shape: 'rectangle' } },
      );
      api.log('Rectangle created (closed polyline).');
    },
  },
  {
    name: 'POLYGON',
    title: 'Polygon',
    aliases: ['POL'],
    group: 'draw',
    description: 'Draw a regular polygon inscribed in a circle.',
    async run(api) {
      const n = await api.promptNumber('Enter number of sides (3-1024):', { min: 3, max: 1024, default: 6 });
      if (n.kind !== 'number') return;
      const sides = Math.floor(n.value);
      if (sides < 3 || sides > 1024) {
        api.log('Number of sides must be between 3 and 1024.', 'warn');
        return;
      }
      const c = await api.promptPoint('Specify center of polygon:', { allowEnter: true });
      if (c.kind !== 'point') return;
      const r = await api.promptPoint('Specify radius (type a value or pick a vertex):', {
        base: c.point,
        rubber: { kind: 'circle', center: c.point },
        acceptNumber: true,
        allowEnter: true,
      });
      let radius = 0;
      let ang = 0;
      if (r.kind === 'number') radius = r.value;
      else if (r.kind === 'point') {
        radius = dist(c.point, r.point);
        ang = Math.atan2(r.point.y - c.point.y, r.point.x - c.point.x);
      } else return;
      if (!(radius > 1e-9)) {
        api.log('Radius must be positive.', 'warn');
        return;
      }
      const verts: Vec2[] = [];
      for (let i = 0; i < sides; i++) {
        const a = ang + (i * TAU) / sides;
        verts.push({ x: c.point.x + radius * Math.cos(a), y: c.point.y + radius * Math.sin(a) });
      }
      api.doc.addEntity(polylineGeometry(verts, true), { properties: { shape: 'polygon', sides } });
      api.log(`Regular ${sides}-sided polygon created (inscribed, radius ${radius}).`);
    },
  },
  {
    name: 'TEXT',
    title: 'Text',
    aliases: ['DT', 'DTEXT'],
    group: 'draw',
    description: 'Place single-line text.',
    async run(api) {
      const p = await api.promptPoint('Specify insertion point:', { allowEnter: true });
      if (p.kind !== 'point') return;
      const h = await api.promptNumber('Specify text height:', { min: 1e-6, default: 2.5 });
      if (h.kind !== 'number') return;
      const text = await api.promptString('Enter text:');
      if (!text.trim()) {
        api.log('No text entered.', 'warn');
        return;
      }
      api.doc.addEntity(textGeometry(p.point, text.trim(), h.value, 0));
      api.log('Text created.');
    },
  },
];
