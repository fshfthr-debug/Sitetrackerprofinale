import { describe, expect, it } from 'vitest';
import { DrawingEngine } from '../src/engine/engine';
import type { CircleGeometry, LineGeometry, PolylineGeometry } from '../src/engine/core/types';
import { exportDXF } from '../src/engine/core/dxf';
import { dist } from '../src/engine/core/vec';

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

async function run(engine: DrawingEngine, inputs: string[], command: string): Promise<void> {
  const done = engine.startCommand(command);
  await tick();
  for (const input of inputs) {
    engine.submitInput(input);
    await tick();
  }
  await done;
}

describe('command engine', () => {
  it('draws a line through typed coordinates', async () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    await run(engine, ['0,0', '10,5', ''], 'L');
    const list = engine.doc.entityList();
    expect(list).toHaveLength(1);
    const g = list[0].geometry as LineGeometry;
    expect(g.a).toEqual({ x: 0, y: 0 });
    expect(g.b).toEqual({ x: 10, y: 5 });
    expect(engine.doc.state.units).toBe('m');
    expect(engine.doc.state.crs).toBeNull();
  });

  it('supports relative and polar coordinate input', async () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    await run(engine, ['100,100', '@10,0', '@10<90', ''], 'LINE');
    const list = engine.doc.entityList();
    expect(list).toHaveLength(2);
    const second = list[1].geometry as LineGeometry;
    expect(second.a.x).toBeCloseTo(110, 9);
    expect(second.b.x).toBeCloseTo(110, 9);
    expect(second.b.y).toBeCloseTo(110, 9);
  });

  it('creates a circle from a typed radius', async () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    await run(engine, ['5,5', '25'], 'CIRCLE');
    const g = engine.doc.entityList()[0].geometry as CircleGeometry;
    expect(g.c).toEqual({ x: 5, y: 5 });
    expect(g.r).toBe(25);
  });

  it('creates a closed rectangle polyline', async () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    await run(engine, ['0,0', '10,5'], 'RECTANGLE');
    const g = engine.doc.entityList()[0].geometry as PolylineGeometry;
    expect(g.kind).toBe('polyline');
    expect(g.closed).toBe(true);
    expect(g.vertices).toHaveLength(4);
  });

  it('closes a polyline with the Close keyword', async () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    await run(engine, ['0,0', '10,0', '10,10', 'c'], 'PLINE');
    const g = engine.doc.entityList()[0].geometry as PolylineGeometry;
    expect(g.closed).toBe(true);
    expect(g.vertices).toHaveLength(3);
  });

  it('moves preselected objects', async () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    await run(engine, ['0,0', '10,0', ''], 'LINE');
    const id = engine.doc.entityList()[0].id;
    engine.setSelection([id]);
    await run(engine, ['0,0', '5,7'], 'MOVE');
    const g = engine.doc.getEntity(id)!.geometry as LineGeometry;
    expect(g.a).toEqual({ x: 5, y: 7 });
    expect(g.b).toEqual({ x: 15, y: 7 });
  });

  it('copies objects to several destinations', async () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    await run(engine, ['0,0', '10,0', ''], 'LINE');
    engine.setSelection([engine.doc.entityList()[0].id]);
    await run(engine, ['0,0', '0,10', '0,20', ''], 'COPY');
    expect(engine.doc.state.entities.size).toBe(3);
  });

  it('rotates and scales with typed values', async () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    await run(engine, ['0,0', '10,0', ''], 'LINE');
    const id = engine.doc.entityList()[0].id;
    engine.setSelection([id]);
    await run(engine, ['0,0', '90'], 'ROTATE');
    let g = engine.doc.getEntity(id)!.geometry as LineGeometry;
    expect(g.b.x).toBeCloseTo(0, 9);
    expect(g.b.y).toBeCloseTo(10, 9);
    engine.setSelection([id]);
    await run(engine, ['0,0', '2'], 'SCALE');
    g = engine.doc.getEntity(id)!.geometry as LineGeometry;
    expect(g.b.y).toBeCloseTo(20, 9);
  });

  it('erases the selection with the Delete action', async () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    await run(engine, ['0,0', '10,0', ''], 'LINE');
    engine.setSelection([engine.doc.entityList()[0].id]);
    engine.eraseSelection();
    expect(engine.doc.state.entities.size).toBe(0);
            // Undo restores the erased entity with its own history step.
    engine.undo();
    expect(engine.doc.state.entities.size).toBe(1);
  });

  it('undoes and redoes whole commands', async () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    await run(engine, ['0,0', '10,0', '10,10', ''], 'LINE');
    expect(engine.doc.state.entities.size).toBe(2);
    engine.undo();
    expect(engine.doc.state.entities.size).toBe(0);
    engine.redo();
    expect(engine.doc.state.entities.size).toBe(2);
  });

  it('rolls back an entity created by a cancelled command', async () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    const done = engine.startCommand('LINE');
    await tick();
    engine.submitInput('0,0');
    await tick();
    engine.submitInput('10,0');
    await tick();
    expect(engine.doc.state.entities.size).toBe(1);
    engine.handleEscape();
    await done;
    expect(engine.doc.state.entities.size).toBe(0);
    expect(engine.activeCommandName).toBeNull();
    expect(engine.doc.canUndo).toBe(false);
  });

  it('keeps waiting after invalid input and reports an error', async () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    const done = engine.startCommand('LINE');
    await tick();
    const before = engine.messages.length;
    engine.submitInput('not-a-point');
    await tick();
    expect(engine.pending?.kind).toBe('point');
    expect(engine.messages.slice(before).some((m) => m.level === 'error')).toBe(true);
    engine.submitInput('0,0');
    await tick();
    engine.submitInput('');
    await tick();
    await done;
  });

  it('reports unknown commands without changing the drawing', async () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    await engine.startCommand('FROBNICATE');
    expect(engine.messages[engine.messages.length - 1].level).toBe('error');
    expect(engine.doc.state.entities.size).toBe(0);
  });

  it('imports DXF text into a new drawing tab with correct units and entities', () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    const src = new DrawingEngine();
    src.newDrawing();
    src.runAction('add', (d) => {
      d.addEntity({ kind: 'line', a: { x: 0, y: 0 }, b: { x: 10, y: 0 } });
      d.addEntity({ kind: 'circle', c: { x: 5, y: 5 }, r: 2 });
    });
    const dxf = exportDXF(src.doc);
    const res = engine.importDxfText(dxf, 'test.dxf');
    expect(res.ok).toBe(true);
    expect(res.imported).toBe(2);
    expect(engine.sessions).toHaveLength(2);
    expect(engine.doc.state.name).toBe('test');
    expect(engine.doc.state.units).toBe('m');
    expect(engine.doc.state.crs).toBeNull();
    expect(engine.doc.state.entities.size).toBe(2);
    // Warnings must state that the CRS is not set.
    expect(res.warnings.some((w) => /CRS not set/i.test(w))).toBe(true);
    const imported = engine.doc.entityList().find((e) => e.geometry.kind === 'line')!;
    expect(imported.source?.format).toBe('DXF');
    expect(dist({ x: 0, y: 0 }, (imported.geometry as LineGeometry).b)).toBe(10);
  });

  it('zooms to extents and keeps the view finite', async () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    engine.setViewport(engine.session.id, 1000, 700);
    await run(engine, ['0,0', '100,50', ''], 'LINE');
    engine.zoomExtents();
    expect(Number.isFinite(engine.session.view.scale)).toBe(true);
    expect(engine.session.view.scale).toBeGreaterThan(0);
    expect(engine.session.view.center.x).toBeCloseTo(50, 6);
    expect(engine.session.view.center.y).toBeCloseTo(25, 6);
    const before = engine.session.view.scale;
    engine.zoomBy(2);
    expect(engine.session.view.scale).toBeCloseTo(before * 2, 9);
  });
});
