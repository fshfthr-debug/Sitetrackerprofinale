import { describe, expect, it } from 'vitest';
import { DrawingEngine } from '../src/engine/engine';
import { DrawingDocument } from '../src/engine/core/document';
import {
  dimensionParts,
  dimensionValue,
  explodeGeometry,
  geometryArea,
  geometryBBox,
  hatchLines,
  pointInPolygon,
  textBlockSize,
  textLines,
} from '../src/engine/core/geometry';
import { mirrorGeometry, rotateGeometry, scaleGeometry, translateGeometry } from '../src/engine/core/transform';
import { exportDXF, importDXF } from '../src/engine/core/dxf';
import { documentFromNative, parseNativeJson, serializeDocument } from '../src/engine/core/native';
import { exportSVG } from '../src/engine/core/svg';
import { DEFAULT_PLOT_OPTIONS, plotToPdf } from '../src/engine/core/plot';
import type { DimensionGeometry, HatchGeometry, LineGeometry, TextGeometry } from '../src/engine/core/types';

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

function squareHatch(patch: Partial<HatchGeometry> = {}): HatchGeometry {
  return {
    kind: 'hatch',
    boundary: [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
    ],
    pattern: 'ansi31',
    angle: 0,
    spacing: 2,
    ...patch,
  };
}

describe('CAD completion: blocks, dimensions, hatch and multiline text', () => {
  it('creates multiline text with the MTEXT command', async () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    await run(engine, ['0,0', '2.5', 'Line one', 'Line two', ''], 'MTEXT');
    const list = engine.doc.entityList();
    expect(list).toHaveLength(1);
    const g = list[0].geometry as TextGeometry;
    expect(g.kind).toBe('text');
    expect(g.text).toBe('Line one\nLine two');
    expect(g.height).toBe(2.5);
    expect(textLines(g.text)).toEqual(['Line one', 'Line two']);
    const size = textBlockSize(g.text, g.height);
    expect(size.height).toBeCloseTo(g.height * (1 + 1.35), 9);
    // Bounding box includes the second line (below the insertion point).
    const b = geometryBBox(g);
    expect(b.minY).toBeLessThan(0);
    expect(b.maxY).toBeGreaterThanOrEqual(g.height * 0.99);
  });

  it('creates horizontal and aligned dimensions with the commands', async () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    await run(engine, ['0,0', '10,5', '2', '2.5'], 'DIMLINEAR');
    const dim = engine.doc.entityList()[0].geometry as DimensionGeometry;
    expect(dim.kind).toBe('dimension');
    expect(dim.mode).toBe('horizontal');
    expect(dim.offset).toBe(2);
    expect(dim.height).toBe(2.5);
    expect(dimensionValue(dim)).toBe(10);
    const parts = dimensionParts(dim, 'm');
    expect(parts.text.text).toBe('10 m');
    expect(parts.lines.length).toBeGreaterThanOrEqual(3);

    await run(engine, ['0,0', '3,4', '1', '2.5'], 'DIMALIGNED');
    const aligned = engine.doc.entityList()[1].geometry as DimensionGeometry;
    expect(aligned.mode).toBe('aligned');
    expect(dimensionValue(aligned)).toBeCloseTo(5, 9);
    expect(dimensionParts(aligned, 'm').text.text).toBe('5 m');
  });

  it('derives vertical dimensions and keeps text readable on flipped directions', () => {
    const g: DimensionGeometry = { kind: 'dimension', a: { x: 0, y: 0 }, b: { x: 2, y: 8 }, offset: 1, mode: 'vertical', height: 2 };
    expect(dimensionValue(g)).toBe(8);
    const parts = dimensionParts(g, 'cm');
    expect(parts.text.text).toBe('8 cm');
    expect(Math.abs(parts.text.rotation)).toBeLessThanOrEqual(Math.PI / 2 + 1e-9);
  });

  it('clips hatch pattern lines to the boundary and computes area', () => {
    const h = squareHatch();
    expect(geometryArea(h)).toBeCloseTo(100, 9);
    const lines = hatchLines(h);
    expect(lines.length).toBeGreaterThan(2);
    for (const [a, b] of lines) {
      expect(pointInPolygon(a, h.boundary) || a.x >= -1e-6).toBe(true);
      expect(pointInPolygon(b, h.boundary) || b.x >= -1e-6).toBe(true);
      // Every endpoint lies on or inside the 0..10 square.
      expect(a.x).toBeGreaterThanOrEqual(-1e-6);
      expect(a.y).toBeGreaterThanOrEqual(-1e-6);
      expect(b.x).toBeLessThanOrEqual(10 + 1e-6);
      expect(b.y).toBeLessThanOrEqual(10 + 1e-6);
    }
    // Solid hatch has no pattern lines.
    expect(hatchLines(squareHatch({ pattern: 'solid' }))).toEqual([]);
    const exploded = explodeGeometry(h, 'm');
    expect(exploded.every((e) => e.kind === 'line')).toBe(true);
    expect(exploded.length).toBe(4 + lines.length);
  });

  it('transforms dimensions and hatches', () => {
    const dim: DimensionGeometry = { kind: 'dimension', a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, offset: 1, mode: 'horizontal', height: 2 };
    const moved = translateGeometry(dim, { x: 5, y: 5 }) as DimensionGeometry;
    expect(moved.a).toEqual({ x: 5, y: 5 });
    expect(dimensionValue(moved)).toBe(10);
    const scaled = scaleGeometry(dim, { x: 0, y: 0 }, 2) as DimensionGeometry;
    expect(dimensionValue(scaled)).toBe(20);
    expect(scaled.height).toBe(4);
    expect(scaled.offset).toBe(2);
    const rotated = rotateGeometry(dim, { x: 0, y: 0 }, Math.PI / 2) as DimensionGeometry;
    expect(rotated.b.x).toBeCloseTo(0, 9);
    expect(rotated.b.y).toBeCloseTo(10, 9);
    expect(mirrorGeometry(dim, { x: 0, y: 0 }, { x: 0, y: 1 }) as DimensionGeometry).toMatchObject({ kind: 'dimension' });
    const h = squareHatch();
    const movedHatch = translateGeometry(h, { x: 1, y: 2 }) as HatchGeometry;
    expect(movedHatch.boundary[0]).toEqual({ x: 1, y: 2 });
    expect((scaleGeometry(h, { x: 0, y: 0 }, 2) as HatchGeometry).spacing).toBe(4);
  });

  it('defines a block and inserts transformed copies', async () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    const line = engine.doc.addEntity({ kind: 'line', a: { x: 0, y: 0 }, b: { x: 10, y: 0 } });
    engine.setSelection([line.id]);
    await run(engine, ['Door', '0,0'], 'BLOCK');
    const blocks = engine.doc.orderedBlocks();
    expect(blocks).toHaveLength(1);
    expect(blocks[0].name).toBe('Door');
    expect(blocks[0].entities).toHaveLength(1);
    // Original object replaced by a block copy with the same geometry.
    const afterBlock = engine.doc.entityList();
    expect(afterBlock).toHaveLength(1);
    expect(afterBlock[0].properties.blockName).toBe('Door');
    expect((afterBlock[0].geometry as LineGeometry).b.x).toBeCloseTo(10, 9);

    await run(engine, ['Door', '20,0', '2', '90'], 'INSERT');
    const all = engine.doc.entityList();
    expect(all).toHaveLength(2);
    const inserted = all.find((e) => (e.geometry as LineGeometry).a.x === 20)!.geometry as LineGeometry;
    expect(inserted.a.x).toBeCloseTo(20, 9);
    expect(inserted.a.y).toBeCloseTo(0, 9);
    expect(inserted.b.x).toBeCloseTo(20, 9);
    expect(inserted.b.y).toBeCloseTo(20, 9);
  });

  it('persists blocks, hatch, dimension and multiline text in native files', () => {
    const doc = new DrawingDocument({ name: 'CAD completion', units: 'm' });
    doc.addEntity({ kind: 'text', at: { x: 0, y: 0 }, text: 'A\nB', height: 2, rotation: 0 });
    doc.addEntity(squareHatch());
    doc.addEntity({ kind: 'dimension', a: { x: 0, y: 0 }, b: { x: 20, y: 0 }, offset: 3, mode: 'horizontal', height: 2.5 });
    doc.defineBlock('Symbol', { x: 0, y: 0 }, [{ geometry: { kind: 'line', a: { x: 0, y: 0 }, b: { x: 1, y: 1 } } }]);
    const native = serializeDocument(doc);
    expect(native.version).toBe(13);
    expect(native.blocks).toHaveLength(1);
    const parsed = parseNativeJson(JSON.stringify(native));
    expect(parsed.warnings).toEqual([]);
    expect(parsed.doc.entityList()).toHaveLength(3);
    expect(parsed.doc.orderedBlocks()[0].name).toBe('Symbol');
    const hatch = parsed.doc.entityList().find((e) => e.geometry.kind === 'hatch')!.geometry as HatchGeometry;
    expect(hatch.pattern).toBe('ansi31');
    expect(hatch.boundary).toHaveLength(4);
    // Old v13 files without a blocks field load with an empty block library.
    const raw = JSON.parse(JSON.stringify(native));
    delete raw.blocks;
    const old = documentFromNative(raw);
    expect(old.warnings).toEqual([]);
    expect(old.doc.orderedBlocks()).toHaveLength(0);
  });

  it('exports hatch and dimensions to DXF and SVG, and plots to PDF', () => {
    const doc = new DrawingDocument({ name: 'Export test', units: 'm' });
    doc.addEntity(squareHatch());
    doc.addEntity({ kind: 'dimension', a: { x: 0, y: 0 }, b: { x: 20, y: 0 }, offset: 3, mode: 'horizontal', height: 2.5 });
    doc.addEntity({ kind: 'text', at: { x: 0, y: 15 }, text: 'Line 1\nLine 2', height: 2, rotation: 0 });
    const dxf = exportDXF(doc);
    expect(dxf).toContain('LINE');
    expect(dxf).toContain('TEXT');
    expect(dxf).toContain('20 m');
    expect(dxf).toContain('Line 1');
    expect(dxf).toContain('Line 2');
    const svg = exportSVG(doc);
    expect(svg).toContain('Line 1');
    expect(svg).toContain('Line 2');
    expect(svg).toContain('20 m');
    const plot = plotToPdf(doc, { ...DEFAULT_PLOT_OPTIONS, paper: 'A4', orientation: 'landscape', scaleMode: 'fit' });
    expect(plot.ok).toBe(true);
    expect(plot.pdf).toContain('20 m');
    expect(plot.pdf).toContain('Line 1');
    expect(plot.pdf).toContain('Line 2');
  });

  it('imports DXF MTEXT line breaks as multiline text', () => {
    const dxf = ['0', 'SECTION', '2', 'ENTITIES', '0', 'MTEXT', '8', '0', '10', '1', '20', '2', '40', '2.5', '1', 'Hello\\PWorld', '0', 'ENDSEC', '0', 'EOF'].join('\n');
    const res = importDXF(dxf);
    expect(res.entities).toHaveLength(1);
    expect(res.entities[0].geometry.kind).toBe('text');
    expect((res.entities[0].geometry as TextGeometry).text).toBe('Hello\nWorld');
  });
});
