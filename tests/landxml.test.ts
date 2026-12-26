import { describe, expect, it } from 'vitest';
import { DrawingDocument } from '../src/engine/core/document';
import { createAlignment, tangentEntity, circularEntity, spiralEntity } from '../src/engine/core/alignment';
import { createVerticalProfile, createGradeSegment } from '../src/engine/core/vertical';
import { createSurfaceFromPoints } from '../src/engine/core/surfaces';
import { serializeLandXml, parseLandXml } from '../src/engine/core/landxml';

describe('LandXML subset', () => {
  it('round-trips an alignment', () => {
    const doc = new DrawingDocument({ name: 't', units: 'm' });
    const e1 = tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 });
    const e2 = circularEntity('c1', { x: 100, y: 50 }, 50, { x: 100, y: 0 }, { x: 150, y: 50 });
    const alignment = createAlignment('a1', 'Main', [e1, e2]);
    doc.addAlignment(alignment);

    const xml = serializeLandXml(doc);
    const parsed = parseLandXml(xml);
    expect(parsed.alignments.length).toBe(1);
    const a = parsed.alignments[0];
    expect(a.name).toBe('Main');
    expect(a.entities.length).toBe(2);
    expect(a.entities[0].kind).toBe('tangent');
    const t = a.entities[0] as any;
    expect(t.start.x).toBeCloseTo(0, 6);
    expect(t.end.x).toBeCloseTo(100, 6);
  });

  it('round-trips a profile', () => {
    const doc = new DrawingDocument({ name: 't', units: 'm' });
    const profile = createVerticalProfile('p1', 'Longitudinal');
    profile.points.push({ station: 0, elevation: 10 });
    profile.points.push({ station: 100, elevation: 12 });
    profile.grades.push(createGradeSegment('g1', 0, 10, 100, 2));
    doc.addProfile(profile);

    const xml = serializeLandXml(doc);
    const parsed = parseLandXml(xml);
    expect(parsed.profiles.length).toBe(1);
    const p = parsed.profiles[0];
    expect(p.points.length).toBe(2);
    expect(p.points[0].elevation).toBeCloseTo(10, 6);
    expect(p.points[1].station).toBeCloseTo(100, 6);
  });

  it('round-trips a surface', () => {
    const doc = new DrawingDocument({ name: 't', units: 'm' });
    const pts = [
      { id: 'p1', x: 0, y: 0, z: 1 },
      { id: 'p2', x: 10, y: 0, z: 2 },
      { id: 'p3', x: 0, y: 10, z: 3 },
    ];
    const surface = createSurfaceFromPoints(pts, { name: 'Terrain' });
    doc.addSurface(surface);

    const xml = serializeLandXml(doc);
    const parsed = parseLandXml(xml);
    expect(parsed.surfaces.length).toBe(1);
    expect(parsed.surfaces[0].points.length).toBe(3);
  });

  it('imports a circular curve using its Center element', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<LandXML version="1.2">
  <Alignments>
    <Alignment name="C" staStart="0">
      <CoordGeom>
        <Line>
          <Start>0 0</Start>
          <End>10 0</End>
        </Line>
        <Curve radius="5">
          <Start>10 0</Start>
          <Center>10 5</Center>
          <End>15 5</End>
        </Curve>
      </CoordGeom>
    </Alignment>
  </Alignments>
</LandXML>`;
    const parsed = parseLandXml(xml);
    expect(parsed.alignments.length).toBe(1);
    const a = parsed.alignments[0];
    expect(a.validation.ok).toBe(true);
    const c = a.entities[1] as any;
    expect(c.kind).toBe('circular');
    expect(c.center.x).toBeCloseTo(10, 6);
    expect(c.center.y).toBeCloseTo(5, 6);
    expect(c.clockwise).toBe(false);
  });

  it('round-trips a spiral', () => {
    const doc = new DrawingDocument({ name: 't', units: 'm' });
    const spiral = spiralEntity('sp1', { x: 0, y: 0 }, 0, 10, 0, 0.1);
    const alignment = createAlignment('a1', 'Spiral', [spiral]);
    doc.addAlignment(alignment);

    const xml = serializeLandXml(doc);
    const parsed = parseLandXml(xml);
    expect(parsed.alignments.length).toBe(1);
    const a = parsed.alignments[0];
    expect(a.entities.length).toBe(1);
    expect(a.entities[0].kind).toBe('spiral');
    const s = a.entities[0] as any;
    expect(s.length).toBeCloseTo(10, 6);
    expect(s.startCurvature).toBeCloseTo(0, 6);
    expect(s.endCurvature).toBeCloseTo(0.1, 6);
    expect(s.start.x).toBeCloseTo(0, 6);
    expect(s.end.x).toBeCloseTo(spiral.end.x, 5);
    expect(s.end.y).toBeCloseTo(spiral.end.y, 5);
  });
});