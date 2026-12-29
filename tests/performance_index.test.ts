import { describe, expect, it } from 'vitest';
import { entityIndexFor, EntitySpatialIndex } from '../src/engine/core/entityIndex';
import { engine } from '../src/engineInstance';

describe('entity spatial index', () => {
  it('returns only entities overlapping the query box, in document order', () => {
    engine.sessions = [];
    engine.activeSessionId = null;
    engine.newDrawing('index test');
    const doc = engine.doc;
    const makeLine = (x: number, y: number) => doc.addEntity({ kind: 'line', a: { x, y }, b: { x: x + 1, y: y + 1 } });
    const a = makeLine(0, 0);
    const b = makeLine(500, 500);
    const c = makeLine(1000, 1000);
    makeLine(2000, 2000);

    const before = entityIndexFor(doc);
    const hits = before.query(-10, -10, 600, 600);
    expect(hits.map((e) => e.id)).toEqual([a.id, b.id]);
    expect(before.query(1900, 1900, 2100, 2100)).toHaveLength(1);
    // Same entity map returns the cached index.
    expect(entityIndexFor(doc)).toBe(before);

    // A geometry change replaces the entity map and rebuilds the index.
    doc.updateEntity(a.id, { geometry: { kind: 'line', a: { x: 5000, y: 5000 }, b: { x: 5001, y: 5001 } } });
    const after = entityIndexFor(doc);
    expect(after).not.toBe(before);
    expect(after.query(-10, -10, 600, 600).map((e) => e.id)).toEqual([b.id]);
    expect(after.query(900, 900, 1010, 1010).map((e) => e.id)).toEqual([c.id]);
  });

  it('rebuilds and queries when layers change size', () => {
    engine.sessions = [];
    engine.activeSessionId = null;
    engine.newDrawing('index test 2');
    const doc = engine.doc;
    const a = doc.addEntity({ kind: 'point', x: 0, y: 0, z: 0 });
    const b = doc.addEntity({ kind: 'point', x: 100, y: 100, z: 0 });
    expect(entityIndexFor(doc).query(-1, -1, 1, 1).map((e) => e.id)).toEqual([a.id]);
    doc.removeEntities([a.id]);
    expect(entityIndexFor(doc).query(-1, -1, 1, 1)).toHaveLength(0);
    expect(entityIndexFor(doc).query(99, 99, 101, 101).map((e) => e.id)).toEqual([b.id]);
  });

  it('handles a large drawing and culls far entities quickly', () => {
    engine.sessions = [];
    engine.activeSessionId = null;
    engine.newDrawing('large drawing');
    const doc = engine.doc;
    const n = 5000;
    doc.beginTransaction('large');
    for (let i = 0; i < n; i++) {
      const x = (i % 100) * 10;
      const y = Math.floor(i / 100) * 10;
      doc.addEntity({ kind: 'line', a: { x, y }, b: { x: x + 5, y: y + 5 } });
    }
    doc.commitTransaction();
    const idx = new EntitySpatialIndex(doc.state.entities);
    const visible = idx.query(0, 0, 50, 50);
    // 6 columns (x=0..50) * 6 rows (y=0..50) = 36 lines overlap the box.
    expect(visible.length).toBeGreaterThan(0);
    expect(visible.length).toBeLessThan(100);
  });

  it('uses the spatial index for point picking in the engine', () => {
    engine.sessions = [];
    engine.activeSessionId = null;
    engine.newDrawing('pick test');
    const doc = engine.doc;
    const near = doc.addEntity({ kind: 'line', a: { x: 0, y: 0 }, b: { x: 10, y: 0 } });
    for (let i = 0; i < 500; i++) {
      doc.addEntity({ kind: 'line', a: { x: 1000 + i, y: 1000 }, b: { x: 1005 + i, y: 1000 } });
    }
    engine.zoomExtents();
    const s = engine.session;
    const screen = engine.worldToScreen(s, { x: 5, y: 0.01 });
    engine.pointerDown(screen, false);
    engine.pointerMove({ x: screen.x + 1, y: screen.y + 1 });
    engine.pointerUp({ x: screen.x + 1, y: screen.y + 1 }, false);
    expect(Array.from(s.selection)).toEqual([near.id]);
  });
});

describe('DXF import worker fallback', () => {
  it('imports DXF through the async path when Worker is unavailable', async () => {
    engine.sessions = [];
    engine.activeSessionId = null;
    const dxf = [
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'LINE', '8', '0', '10', '0', '20', '0', '11', '5', '21', '5',
      '0', 'ENDSEC', '0', 'EOF', '',
    ].join('\n');
    const res = await engine.importDxfTextAsync(dxf, 'async.dxf');
    expect(res.ok).toBe(true);
    expect(res.imported).toBe(1);
    expect(engine.doc.state.entities.size).toBe(1);
  });
});
