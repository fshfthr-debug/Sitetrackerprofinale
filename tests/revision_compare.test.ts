import { describe, expect, it } from 'vitest';
import { DrawingDocument } from '../src/engine/core/document';
import { parseNativeJson, serializeDocument } from '../src/engine/core/native';
import { createSurfaceFromPoints } from '../src/engine/core/surfaces';
import type { SurfacePoint, TerrainSurface } from '../src/engine/core/terrain';
import {
  compareRevisions,
  geometriesEqual,
  revisionCompareReport,
} from '../src/engine/core/revisionCompare';

function cloneDoc(doc: DrawingDocument): DrawingDocument {
  return parseNativeJson(JSON.stringify(serializeDocument(doc))).doc;
}

function planePoints(dz: number): SurfacePoint[] {
  const pts: SurfacePoint[] = [];
  let i = 0;
  for (let y = 0; y <= 20; y += 10) {
    for (let x = 0; x <= 20; x += 10) {
      pts.push({ id: `p${i}`, x, y, z: 10 + 0.1 * x + 0.2 * y + dz, label: `P${i++}` });
    }
  }
  return pts;
}

function makeSurface(name: string, dz: number): TerrainSurface {
  return createSurfaceFromPoints(planePoints(dz), {
    name,
    crs: 'EPSG:32637',
    units: 'm',
    source: 'Test survey',
    autoBoundary: true,
  });
}

describe('Revision compare', () => {
  it('detects added, removed, moved and modified geometry by entity ID', () => {
    const before = new DrawingDocument({ name: 'v1', units: 'm' });
    const keep = before.addEntity({ kind: 'line', a: { x: 0, y: 0 }, b: { x: 10, y: 0 } }, { id: 'keep' });
    before.addEntity({ kind: 'line', a: { x: 0, y: 10 }, b: { x: 10, y: 10 } }, { id: 'move' });
    before.addEntity({ kind: 'circle', c: { x: 5, y: 5 }, r: 2 }, { id: 'resize' });
    before.addEntity({ kind: 'point', x: 3, y: 3 }, { id: 'gone' });
    before.addEntity({ kind: 'polyline', vertices: [{ x: 1, y: 1 }, { x: 2, y: 2 }, { x: 3, y: 1 }], closed: false }, { id: 'same' });

    const after = cloneDoc(before);
    after.updateEntity('move', { geometry: { kind: 'line', a: { x: 3, y: 15 }, b: { x: 13, y: 15 } } });
    after.updateEntity('resize', { geometry: { kind: 'circle', c: { x: 5, y: 5 }, r: 4 } });
    after.removeEntities(['gone']);
    after.addEntity({ kind: 'line', a: { x: 0, y: 0 }, b: { x: 0, y: 20 } }, { id: 'new' });

    const res = compareRevisions(before, after);
    expect(res.ok).toBe(true);
    expect(res.added.map((e) => e.id)).toEqual(['new']);
    expect(res.removed.map((e) => e.id)).toEqual(['gone']);
    expect(res.unchanged).toBe(2);
    const moved = res.moved.find((m) => m.entity.id === 'move')!;
    expect(moved.kind).toBe('moved');
    expect(moved.dx).toBeCloseTo(3, 9);
    expect(moved.dy).toBeCloseTo(5, 9);
    expect(moved.distance).toBeCloseTo(Math.hypot(3, 5), 9);
    const modified = res.moved.find((m) => m.entity.id === 'resize')!;
    expect(modified.kind).toBe('modified');
    expect(res.moved).toHaveLength(2);
    expect(keep.id).toBe('keep');

    const lines = revisionCompareReport(res).join('\n');
    expect(lines).toContain('1 added, 1 removed, 2 moved/modified, 2 unchanged');
    expect(lines).toContain('move [line] moved');
    expect(lines).toContain('resize [circle] modified');
  });

  it('uses a tolerance so tiny numeric noise is not a move', () => {
    const a = { kind: 'line', a: { x: 0, y: 0 }, b: { x: 10, y: 0 } } as const;
    expect(geometriesEqual(a, { kind: 'line', a: { x: 0, y: 0 }, b: { x: 10 + 1e-9, y: 0 } })).toBe(true);
    expect(geometriesEqual(a, { kind: 'line', a: { x: 0, y: 0 }, b: { x: 10.01, y: 0 } })).toBe(false);
    const before = new DrawingDocument({ name: 'v1' });
    before.addEntity(a, { id: 'e1' });
    const after = cloneDoc(before);
    after.updateEntity('e1', { geometry: { kind: 'line', a: { x: 0, y: 0 }, b: { x: 10 + 1e-9, y: 0 } } });
    const res = compareRevisions(before, after);
    expect(res.moved).toHaveLength(0);
    expect(res.unchanged).toBe(1);
  });

  it('computes cut/fill volume change between surface versions matched by name', () => {
    const before = new DrawingDocument({ name: 'v1', units: 'm' });
    before.addSurface(makeSurface('Ground', 0));
    before.addSurface(makeSurface('Existing', 0));
    before.addSurface(makeSurface('Old pad', 0));

    const after = new DrawingDocument({ name: 'v2', units: 'm' });
    after.addSurface(makeSurface('ground', -2)); // lower the surface by 2 m → cut
    after.addSurface(makeSurface('Existing', 0)); // unchanged
    after.addSurface(makeSurface('New pad', 0)); // added

    const res = compareRevisions(before, after);
    expect(res.ok).toBe(true);
    const ground = res.surfaces.find((s) => s.name.toLowerCase() === 'ground')!;
    expect(ground.status).toBe('changed');
    expect(ground.area).toBeCloseTo(400, 6);
    expect(ground.cutVolume).toBeCloseTo(800, 6);
    expect(ground.fillVolume).toBeCloseTo(0, 6);
    expect(ground.netVolume).toBeCloseTo(800, 6);
    expect(res.surfaces.find((s) => s.name === 'Existing')!.status).toBe('unchanged');
    expect(res.surfaces.find((s) => s.name === 'Old pad')!.status).toBe('removed');
    expect(res.surfaces.find((s) => s.name === 'New pad')!.status).toBe('added');
    expect(res.totals.cutVolume).toBeCloseTo(800, 6);
    expect(res.totals.fillVolume).toBeCloseTo(0, 6);
    expect(res.totals.area).toBeCloseTo(400, 6);

    // Raise the surface → fill instead of cut.
    const raised = new DrawingDocument({ name: 'v2', units: 'm' });
    raised.addSurface(makeSurface('Ground', 2));
    const fillRes = compareRevisions(before, raised);
    const g2 = fillRes.surfaces.find((s) => s.name === 'Ground')!;
    expect(g2.cutVolume).toBeCloseTo(0, 6);
    expect(g2.fillVolume).toBeCloseTo(800, 6);
    expect(g2.netVolume).toBeCloseTo(-800, 6);

    const report = revisionCompareReport(res).join('\n');
    expect(report).toContain('Surface volume change');
    expect(report).toContain('Old pad: removed');
    expect(report).toContain('New pad: added');
    expect(report).toContain('Totals:');
  });

  it('reports a surface volume error instead of numbers when the surface has no triangles', () => {
    const before = new DrawingDocument({ name: 'v1', units: 'm' });
    before.addSurface(makeSurface('Ground', 0));
    const bad = makeSurface('Ground', 1);
    bad.triangles = [];
    const after = new DrawingDocument({ name: 'v2', units: 'm' });
    after.addSurface(bad);
    const res = compareRevisions(before, after);
    const s = res.surfaces[0];
    expect(s.status).toBe('changed');
    expect(s.cutVolume).toBeUndefined();
    expect(s.error).toMatch(/no TIN triangles/i);
    expect(res.warnings.some((w) => /Ground/.test(w))).toBe(true);
    expect(res.totals.cutVolume).toBe(0);
  });
});
