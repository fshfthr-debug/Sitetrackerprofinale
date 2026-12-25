import { describe, expect, it } from 'vitest';
import { DrawingDocument } from '../src/engine/core/document';
import { exportDXF, importDXF } from '../src/engine/core/dxf';
import { documentFromNative, parseNativeJson, serializeDocument } from '../src/engine/core/native';
import { validateGeometry } from '../src/engine/core/geometry';
import type { ArcGeometry, LineGeometry, PolylineGeometry } from '../src/engine/core/types';
import { dist, type Vec2 } from '../src/engine/core/vec';

const P = (x: number, y: number): Vec2 => ({ x, y });
const near = (a: Vec2, b: Vec2, tol = 1e-5) => dist(a, b) <= tol;

describe('document model', () => {
  it('adds entities, layers and supports undo/redo', () => {
    const doc = new DrawingDocument({ name: 'test', units: 'm' });
    const walls = doc.addLayer({ name: 'Walls', color: '#ff6b6b' });
    doc.setCurrentLayer(walls.id);
    const line = doc.addEntity({ kind: 'line', a: P(0, 0), b: P(10, 0) });
    expect(doc.state.entities.size).toBe(1);
    expect(line.layerId).toBe(walls.id);
    expect(line.crs).toBeNull();
    expect(line.revision).toBe(1);

    expect(doc.undo()).toBe(true);
    expect(doc.state.entities.size).toBe(0);
    expect(doc.redo()).toBe(true);
    expect(doc.state.entities.size).toBe(1);
    expect(doc.canUndo).toBe(true);
  });

  it('rolls back a cancelled transaction completely', () => {
    const doc = new DrawingDocument({ name: 'tx' });
    doc.beginTransaction('Test command');
    doc.addEntity({ kind: 'line', a: P(0, 0), b: P(1, 0) });
    doc.addEntity({ kind: 'circle', c: P(0, 0), r: 5 });
    expect(doc.state.entities.size).toBe(2);
    doc.rollbackTransaction();
    expect(doc.state.entities.size).toBe(0);
    expect(doc.canUndo).toBe(false);
  });

  it('does not record empty transactions', () => {
    const doc = new DrawingDocument({ name: 'empty tx' });
    doc.beginTransaction('Nothing happens');
    doc.commitTransaction();
    expect(doc.canUndo).toBe(false);
  });

  it('updates entities with revision history and timestamps', () => {
    const doc = new DrawingDocument({ name: 'updates' });
    const e = doc.addEntity({ kind: 'line', a: P(0, 0), b: P(2, 0) });
    const u = doc.updateEntity(e.id, { geometry: { kind: 'line', a: P(0, 0), b: P(5, 0) } });
    expect(u.revision).toBe(2);
    expect(u.modifiedAt >= e.modifiedAt).toBe(true);
    expect((u.geometry as LineGeometry).b.x).toBe(5);
    expect(doc.state.audit.length).toBeGreaterThan(0);
  });

  it('blocks edits on locked layers and protects layer "0"', () => {
    const doc = new DrawingDocument({ name: 'layers' });
    const l = doc.addLayer({ name: 'Locked' });
    doc.updateLayer(l.id, { locked: true });
    expect(() => doc.addEntity({ kind: 'point', x: 0, y: 0 }, { layerId: l.id })).toThrow(/locked/i);
    const e = doc.addEntity({ kind: 'point', x: 0, y: 0 });
    expect(doc.removeEntities([e.id])).toBe(1);
    const zero = doc.getLayerByName('0')!;
    expect(doc.removeLayer(zero.id).ok).toBe(false);
    expect(doc.removeLayer(doc.state.currentLayerId).ok).toBe(false);
    const empty = doc.addLayer({ name: 'Empty' });
    expect(doc.removeLayer(empty.id).ok).toBe(true);
  });

  it('refuses to remove a layer that has entities', () => {
    const doc = new DrawingDocument({ name: 'layers2' });
    const l = doc.addLayer({ name: 'Used' });
    const cur = doc.state.currentLayerId;
    doc.addEntity({ kind: 'point', x: 0, y: 0 }, { layerId: cur });
    // Put an entity on the layer by temporarily making it current.
    doc.updateLayer(l.id, { locked: false });
    doc.setCurrentLayer(l.id);
    doc.addEntity({ kind: 'point', x: 1, y: 1 });
    doc.setCurrentLayer(cur);
    const res = doc.removeLayer(l.id);
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/entities/i);
  });

  it('never assigns a CRS implicitly and validates explicit assignment', () => {
    const doc = new DrawingDocument({ name: 'crs' });
    const e = doc.addEntity({ kind: 'point', x: 500000, y: 900000 });
    expect(doc.state.crs).toBeNull();
    expect(e.crs).toBeNull();
    expect(() => doc.setCrs('EPSG:9999')).toThrow(/not supported/i);
    expect(() => doc.setCrs('WGS84')).toThrow(/EPSG/);
    doc.setCrs('EPSG:32637');
    expect(doc.state.crs).toBe('EPSG:32637');
    expect(doc.getEntity(e.id)?.crs).toBe('EPSG:32637');
    doc.setCrs(null);
    expect(doc.state.crs).toBeNull();
  });

  it('rejects invalid geometry before it enters the document', () => {
    const doc = new DrawingDocument({ name: 'invalid' });
    expect(() => doc.addEntity({ kind: 'circle', c: P(0, 0), r: -1 })).toThrow(/Invalid geometry/);
    expect(doc.state.entities.size).toBe(0);
  });
});

describe('native drawing format', () => {
  it('round-trips a drawing through serialize and parse', () => {
    const doc = new DrawingDocument({ name: 'Site A', units: 'm', crs: 'EPSG:32638', projectId: 'p1' });
    const roads = doc.addLayer({ name: 'Roads', color: '#22d3ee', lineType: 'dashed' });
    doc.setCurrentLayer(roads.id);
    doc.addEntity({ kind: 'line', a: P(0, 0), b: P(100, 0) });
    doc.addEntity({ kind: 'circle', c: P(50, 50), r: 10 });
    doc.addEntity({ kind: 'text', at: P(1, 1), text: 'STATION 0+000', height: 2.5, rotation: 0 });

    const json = JSON.stringify(serializeDocument(doc), null, 2);
    const { doc: loaded, warnings } = parseNativeJson(json);
    expect(warnings).toEqual([]);
    expect(loaded.state.name).toBe('Site A');
    expect(loaded.state.units).toBe('m');
    expect(loaded.state.crs).toBe('EPSG:32638');
    expect(loaded.state.projectId).toBe('p1');
    expect(loaded.state.entities.size).toBe(3);
    expect(loaded.state.layers.get(roads.id)?.lineType).toBe('dashed');
    expect(loaded.state.layers.get(roads.id)?.color).toBe('#22d3ee');
    expect(loaded.state.currentLayerId).toBe(roads.id);
    expect(loaded.state.audit.length).toBeGreaterThan(0);
  });

  it('rejects foreign or corrupted files', () => {
    expect(() => parseNativeJson('not json')).toThrow(/JSON/);
    expect(() => documentFromNative({ format: 'Other', version: 1, layers: [], entities: [] })).toThrow(/not a SiteTrackerPro drawing/i);
    expect(() =>
      documentFromNative({ format: 'SiteTrackerPro.Drawing', version: 99, layers: [], entities: [] }),
    ).toThrow(/newer/);
  });

  it('recovers usable data and reports warnings for damaged entries', () => {
    const raw = {
      format: 'SiteTrackerPro.Drawing',
      version: 1,
      name: 'Damaged',
      units: 'm',
      layers: [{ id: 'l1', name: '0', color: '#ffffff' }],
      entities: [
        { id: 'good', geometry: { kind: 'line', a: P(0, 0), b: P(1, 0) }, layerId: 'missing-layer' },
        { id: 'bad', geometry: { kind: 'circle', c: P(0, 0), r: -2 }, layerId: 'l1' },
      ],
    };
    const { doc, warnings } = documentFromNative(raw);
    expect(doc.state.entities.size).toBe(1);
    expect(warnings.some((w) => /missing layer/i.test(w))).toBe(true);
    expect(warnings.some((w) => /bad/.test(w))).toBe(true);
    const e = doc.state.entities.get('good')!;
    expect(e.layerId).toBe('l1');
    expect(validateGeometry(e.geometry)).toEqual([]);
  });
});

describe('DXF import and export', () => {
  function sampleDoc() {
    const doc = new DrawingDocument({ name: 'DXF sample', units: 'm' });
    const walls = doc.addLayer({ name: 'Walls', color: '#ff6b6b', lineType: 'continuous' });
    const roads = doc.addLayer({ name: 'Roads', color: '#22d3ee', lineType: 'dashed' });
    doc.setCurrentLayer(walls.id);
    doc.addEntity({ kind: 'line', a: P(0, 0), b: P(10, 5) });
    doc.addEntity({ kind: 'circle', c: P(20, 20), r: 7 });
    doc.addEntity({ kind: 'arc', c: P(0, 0), r: 5, start: 0, end: Math.PI / 2, ccw: true });
    doc.addEntity({ kind: 'text', at: P(2, 3), text: 'BM 1', height: 1.5, rotation: 0 });
    doc.setCurrentLayer(roads.id);
    doc.addEntity({ kind: 'polyline', vertices: [P(0, 0), P(10, 0), P(10, 10)], closed: true });
    doc.addEntity({ kind: 'point', x: 4, y: 4 });
    return { doc, walls, roads };
  }

  it('exports an R12 ASCII DXF with layers and entities', () => {
    const { doc } = sampleDoc();
    const dxf = exportDXF(doc);
    expect(dxf).toContain('AC1009');
    expect(dxf).toContain('ENTITIES');
    expect(dxf).toContain('Walls');
    expect(dxf).toContain('Roads');
    expect(dxf).toContain('DASHED');
    expect(dxf).toContain('EOF');
    // INSUNITS for metres is 6.
    const lines = dxf.split(/\r\n/);
    const idx = lines.indexOf('$INSUNITS');
    expect(idx).toBeGreaterThan(-1);
    expect(lines.slice(idx, idx + 5).join(' ')).toContain('70');
    expect(lines.slice(idx, idx + 5).join(' ')).toContain('6');
  });

  it('round-trips exported entities through the importer', () => {
    const { doc } = sampleDoc();
    const dxf = exportDXF(doc);
    const res = importDXF(dxf);
    expect(res.units).toBe('m');
    expect(res.entities).toHaveLength(6);
    expect(res.counts.LINE).toBe(1);
    expect(res.counts.CIRCLE).toBe(1);
    expect(res.counts.ARC).toBe(1);
    expect(res.counts.TEXT).toBe(1);
    expect(res.counts.POLYLINE).toBe(1);
    expect(res.counts.POINT).toBe(1);

    const line = res.entities.find((e) => e.geometry.kind === 'line')!;
    expect(near((line.geometry as LineGeometry).a, P(0, 0))).toBe(true);
    expect(near((line.geometry as LineGeometry).b, P(10, 5))).toBe(true);
    expect(line.layerName).toBe('Walls');

    const pl = res.entities.find((e) => e.geometry.kind === 'polyline')!;
    expect(pl.layerName).toBe('Roads');
    expect((pl.geometry as PolylineGeometry).closed).toBe(true);
    expect((pl.geometry as PolylineGeometry).vertices).toHaveLength(3);

    const arc = res.entities.find((e) => e.geometry.kind === 'arc')!.geometry as ArcGeometry;
    expect(arc.r).toBeCloseTo(5, 6);
    expect(arc.start).toBeCloseTo(0, 6);
    expect(arc.end).toBeCloseTo(Math.PI / 2, 6);

    const layer = res.layers.find((l) => l.name === 'Roads')!;
    expect(layer.color.toLowerCase()).toBe('#22d3ee');
    expect(layer.lineType).toBe('dashed');

    // Every imported geometry must be valid for the document model.
    for (const e of res.entities) expect(validateGeometry(e.geometry)).toEqual([]);
  });

  it('imports a hand-written DXF with LWPOLYLINE bulges and missing units', () => {
    const dxf = [
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'LWPOLYLINE', '8', '0', '70', '0',
      '10', '0', '20', '0', '42', '1',
      '10', '2', '20', '0',
      '0', 'LINE', '8', '0', '10', '0', '20', '5', '11', '3', '21', '5',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\r\n');
    const res = importDXF(dxf);
    expect(res.units).toBeNull();
    expect(res.entities).toHaveLength(2);
    const arc = res.entities.find((e) => e.geometry.kind === 'arc')!.geometry as ArcGeometry;
    // Semicircle bulge=1 from (0,0) to (2,0): center (1,0), radius 1.
    expect(near(arc.c, P(1, 0))).toBe(true);
    expect(arc.r).toBeCloseTo(1, 6);
    expect(near({ x: arc.c.x + arc.r * Math.cos(arc.start), y: arc.c.y + arc.r * Math.sin(arc.start) }, P(0, 0))).toBe(true);
    expect(res.warnings.some((w) => /bulge/i.test(w))).toBe(true);
  });

  it('warns about unsupported INSERT entities instead of failing', () => {
    const dxf = [
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'INSERT', '8', '0', '2', 'BLOCK1', '10', '0', '20', '0',
      '0', 'CIRCLE', '8', '0', '10', '0', '20', '0', '40', '3',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\r\n');
    const res = importDXF(dxf);
    expect(res.entities).toHaveLength(1);
    expect(res.warnings.some((w) => /INSERT/.test(w))).toBe(true);
  });

  it('rejects files that are not DXF', () => {
    expect(() => importDXF('hello world')).toThrow(/DXF/);
  });
});
