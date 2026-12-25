import { describe, expect, it } from 'vitest';
import { DrawingEngine } from '../src/engine/engine';
import { DrawingDocument } from '../src/engine/core/document';
import {
  exportGeoJson,
  gisCrsCompatibilityNote,
  gisLayerDisplay,
  parseGeoJson,
  queryGisLayer,
  transformGisFeature,
  type GisLayer,
} from '../src/engine/core/gis';
import { SpatialGridIndex } from '../src/engine/core/spatial';
import { transformPoint } from '../src/engine/core/crs';
import { buildDrawingGroup } from '../src/render/build3d';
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

function lastMessage(engine: DrawingEngine): string {
  return engine.messages[engine.messages.length - 1]?.text ?? '';
}

const FC = JSON.stringify({
  type: 'FeatureCollection',
  name: 'Site features',
  features: [
    {
      type: 'Feature',
      id: 'pt1',
      properties: { kind: 'borehole', depth: 12.5 },
      geometry: { type: 'Point', coordinates: [38.74, 9.03] },
    },
    {
      type: 'Feature',
      id: 'ln1',
      properties: { kind: 'road' },
      geometry: { type: 'LineString', coordinates: [[38.73, 9.02], [38.75, 9.04]] },
    },
    {
      type: 'Feature',
      id: 'pg1',
      properties: { kind: 'site', name: 'Plot A' },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [38.739, 9.029],
            [38.741, 9.029],
            [38.741, 9.031],
            [38.739, 9.031],
            [38.739, 9.029],
          ],
        ],
      },
    },
  ],
});

describe('GeoJSON import and export', () => {
  it('parses a FeatureCollection and records metadata', () => {
    const res = parseGeoJson(FC, 'EPSG:4326', 'fallback');
    expect(res.name).toBe('Site features');
    expect(res.crs).toBe('EPSG:4326');
    expect(res.features).toHaveLength(3);
    expect(res.warnings).toEqual([]);
    expect(res.metadata.featureCount).toBe(3);
    expect(res.metadata.geometryTypes).toEqual(['Point', 'LineString', 'Polygon']);
    expect(res.metadata.propertyFields).toEqual(['kind', 'depth', 'name']);
    expect(res.features[0].properties).toEqual({ kind: 'borehole', depth: 12.5 });
  });

  it('requires an explicit CRS in the core and rejects invalid files', () => {
    expect(() => parseGeoJson(FC, '')).toThrow(/CRS must be stated explicitly/);
    expect(() => parseGeoJson('not json', 'EPSG:4326')).toThrow(/not valid JSON/);
    expect(() => parseGeoJson('{"type":"Nonsense"}', 'EPSG:4326')).toThrow(/no supported features/);
    expect(() => parseGeoJson(FC, 'EPSG:9999')).toThrow(/not supported/i);
  });

  it('skips unsupported geometries with warnings instead of failing', () => {
    const mixed = JSON.stringify({
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [38.74, 9.03] } },
        { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: ['bad', 9] } },
        { type: 'Feature', properties: {}, geometry: null },
        { type: 'Feature', properties: {}, geometry: { type: 'GeometryCollection', geometries: [] } },
      ],
    });
    const res = parseGeoJson(mixed, 'EPSG:4326');
    expect(res.features).toHaveLength(1);
    expect(res.warnings.length).toBe(3);
    expect(res.warnings.some((w) => /null geometry/.test(w))).toBe(true);
    expect(res.warnings.some((w) => /GeometryCollection/.test(w))).toBe(true);
  });

  it('transforms features between CRSs and keeps elevation', () => {
    const feat = {
      id: 'p',
      geometry: { type: 'Point' as const, coordinates: [38.74, 9.03, 2354.5] },
      properties: { name: 'A' },
    };
    const utm = transformGisFeature(feat, 'EPSG:4326', 'EPSG:32637');
    const expected = transformPoint({ x: 38.74, y: 9.03 }, 'EPSG:4326', 'EPSG:32637');
    const coords = utm.geometry.coordinates as number[];
    expect(coords[0]).toBeCloseTo(expected.x, 6);
    expect(coords[1]).toBeCloseTo(expected.y, 6);
    expect(coords[2]).toBe(2354.5);
    // The source feature is not changed.
    expect(feat.geometry.coordinates[0]).toBe(38.74);
    const back = transformGisFeature(utm, 'EPSG:32637', 'EPSG:4326');
    expect(dist({ x: (back.geometry.coordinates as number[])[0], y: (back.geometry.coordinates as number[])[1] }, { x: 38.74, y: 9.03 })).toBeLessThan(1e-8);
  });

  it('exports a projected layer as RFC 7946 WGS 84 and refuses a layer without CRS', () => {
    const doc = new DrawingDocument({ name: 'gis', units: 'm', crs: 'EPSG:32637' });
    const u = transformPoint({ x: 38.74, y: 9.03 }, 'EPSG:4326', 'EPSG:32637');
    const layer = doc.addGisLayer({
      name: 'Well',
      crs: 'EPSG:32637',
      features: [{ id: 'w1', geometry: { type: 'Point', coordinates: [u.x, u.y] }, properties: { id: 'W-1' } }],
    });
    const json = JSON.parse(exportGeoJson(layer));
    expect(json.type).toBe('FeatureCollection');
    expect(json.name).toBe('Well');
    const c = json.features[0].geometry.coordinates as number[];
    expect(c[0]).toBeCloseTo(38.74, 8);
    expect(c[1]).toBeCloseTo(9.03, 8);
    expect(json.features[0].properties.id).toBe('W-1');

    const noCrs: GisLayer = { ...layer, crs: null };
    expect(() => exportGeoJson(noCrs)).toThrow(/no CRS/);
  });
});

describe('CRS compatibility and spatial queries', () => {
  it('reports CRS compatibility notes instead of guessing', () => {
    expect(gisCrsCompatibilityNote('EPSG:32637', 'EPSG:32637')).toBeNull();
    expect(gisCrsCompatibilityNote('EPSG:4326', 'EPSG:32637')).toMatch(/differs from drawing CRS EPSG:32637/);
    expect(gisCrsCompatibilityNote('EPSG:4326', null)).toMatch(/Drawing has no CRS/);
    expect(gisCrsCompatibilityNote(null, 'EPSG:32637')).toMatch(/Layer has no CRS/);
    expect(gisCrsCompatibilityNote('EPSG:9999', 'EPSG:32637')).toMatch(/compatibility check failed/i);
  });

  it('returns display features unchanged for the same CRS and transformed for another', () => {
    const doc = new DrawingDocument({ name: 'disp', units: 'm', crs: 'EPSG:32637' });
    const layer = doc.addGisLayer({ name: 'L', crs: 'EPSG:4326', features: parseGeoJson(FC, 'EPSG:4326').features });
    const res = gisLayerDisplay(layer, 'EPSG:32637');
    expect(res.ok).toBe(true);
    const c = res.features[0].geometry.coordinates as number[];
    const expected = transformPoint({ x: 38.74, y: 9.03 }, 'EPSG:4326', 'EPSG:32637');
    expect(c[0]).toBeCloseTo(expected.x, 6);
    expect(c[1]).toBeCloseTo(expected.y, 6);
    // Source layer still holds EPSG:4326 coordinates.
    expect((layer.features[0].geometry.coordinates as number[])[0]).toBe(38.74);
    expect(gisLayerDisplay(layer, 'EPSG:4326').ok).toBe(true);
    expect(gisLayerDisplay(layer, null).ok).toBe(false);
    const same = gisLayerDisplay({ ...layer, crs: 'EPSG:32637' }, 'EPSG:32637');
    expect(same.ok).toBe(true);
    expect(same.features).toBe(({ ...layer, crs: 'EPSG:32637' }).features as never);
  });

  it('finds features inside polygons and near points/lines using the spatial index', () => {
    const doc = new DrawingDocument({ name: 'q', units: 'm', crs: 'EPSG:4326' });
    const layer = doc.addGisLayer({ name: 'L', crs: 'EPSG:4326', features: parseGeoJson(FC, 'EPSG:4326').features });
    const inside = queryGisLayer(layer, 'EPSG:4326', { x: 38.74, y: 9.03 });
    expect(inside.ok).toBe(true);
    expect(inside.indexed).toBe(3);
    const ids = inside.hits.map((h) => h.feature.id).sort();
    expect(ids).toContain('pg1');
    const polyHit = inside.hits.find((h) => h.feature.id === 'pg1')!;
    expect(polyHit.inside).toBe(true);
    const far = queryGisLayer(layer, 'EPSG:4326', { x: 39.5, y: 10.5 });
    expect(far.ok).toBe(true);
    expect(far.hits).toHaveLength(0);
    // Near the point feature within tolerance.
    const near = queryGisLayer(layer, 'EPSG:4326', { x: 38.7400005, y: 9.03 });
    expect(near.hits.some((h) => h.feature.id === 'pt1')).toBe(true);
  });

  it('queries a 4326 layer with a point given in drawing CRS EPSG:32637', () => {
    const doc = new DrawingDocument({ name: 'q2', units: 'm', crs: 'EPSG:32637' });
    const layer = doc.addGisLayer({ name: 'L', crs: 'EPSG:4326', features: parseGeoJson(FC, 'EPSG:4326').features });
    const u = transformPoint({ x: 38.74, y: 9.03 }, 'EPSG:4326', 'EPSG:32637');
    const res = queryGisLayer(layer, 'EPSG:32637', u);
    expect(res.ok).toBe(true);
    expect(res.hits.map((h) => h.feature.id).sort()).toContain('pg1');
    const noDocCrs = queryGisLayer(layer, null, u);
    expect(noDocCrs.ok).toBe(false);
    expect(noDocCrs.reason).toMatch(/drawing has no CRS/);
  });

  it('aligns GIS features with CAD entities in the same projected coordinates', () => {
    const doc = new DrawingDocument({ name: 'align', units: 'm', crs: 'EPSG:32637' });
    const u = transformPoint({ x: 38.74, y: 9.03 }, 'EPSG:4326', 'EPSG:32637');
    // CAD point placed by explicit reprojection from the same longitude/latitude.
    const cad = doc.addEntity({ kind: 'point', x: u.x, y: u.y, z: 2354.5 });
    const layer = doc.addGisLayer({
      name: 'Wells',
      crs: 'EPSG:4326',
      features: [{ id: 'w1', geometry: { type: 'Point', coordinates: [38.74, 9.03] }, properties: {} }],
    });
    const shown = gisLayerDisplay(layer, doc.state.crs!).features[0].geometry.coordinates as number[];
    const g = doc.getEntity(cad.id)!.geometry as { x: number; y: number };
    expect(dist({ x: shown[0], y: shown[1] }, { x: g.x, y: g.y })).toBeLessThan(1e-6);
  });

  it('spatial grid index supports insert, query, remove and large-box overflow', () => {
    const idx = new SpatialGridIndex(10);
    idx.insert({ id: 'a', minX: 0, minY: 0, maxX: 5, maxY: 5 });
    idx.insert({ id: 'b', minX: 100, minY: 100, maxX: 110, maxY: 110 });
    idx.insert({ id: 'big', minX: -100000, minY: -100000, maxX: 100000, maxY: 100000 });
    expect(idx.query(-1, -1, 1, 1).sort()).toEqual(['a', 'big']);
    expect(idx.query(105, 105, 106, 106).sort()).toEqual(['b', 'big']);
    expect(idx.query(50, 50, 60, 60)).toEqual(['big']);
    idx.remove('big');
    expect(idx.query(-1, -1, 1, 1)).toEqual(['a']);
    expect(idx.size).toBe(2);
    expect(() => new SpatialGridIndex(0)).toThrow(/positive/);
  });
});

describe('GIS layers in engine, commands and 3D view', () => {
  it('imports GeoJSON into a layer, warns on CRS mismatch, and exports back', () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    engine.assignCrs('EPSG:32637');
    const res = engine.importGeoJsonText(FC, 'site.geojson', 'EPSG:4326');
    expect(res.ok).toBe(true);
    expect(res.features).toBe(3);
    const layer = engine.doc.orderedGisLayers()[0];
    expect(layer.name).toBe('Site features');
    expect(layer.crs).toBe('EPSG:4326');
    expect(layer.features).toHaveLength(3);
    expect(layer.metadata.sourceFile).toBe('site.geojson');
    expect(engine.messages.some((m) => m.level === 'warn' && /differs from drawing CRS EPSG:32637/.test(m.text))).toBe(true);
    // The drawing CRS was not changed by the import.
    expect(engine.doc.state.crs).toBe('EPSG:32637');
    // Layer coordinates remain in EPSG:4326.
    expect((layer.features[0].geometry.coordinates as number[])[0]).toBe(38.74);

    const exp = engine.exportGeoJson('Site features');
    expect(exp.ok).toBe(true);
    const parsed = parseGeoJson(exp.text!, 'EPSG:4326');
    expect(parsed.features).toHaveLength(3);
    expect((parsed.features[0].geometry.coordinates as number[])[0]).toBeCloseTo(38.74, 8);
    expect(engine.exportGeoJson('missing').ok).toBe(false);
  });

  it('keeps a GeoJSON layer but warns when the drawing has no CRS', () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    const res = engine.importGeoJsonText(FC, 'site.geojson', 'EPSG:4326');
    expect(res.ok).toBe(true);
    expect(engine.doc.state.crs).toBeNull();
    expect(engine.messages.some((m) => /Drawing has no CRS/.test(m.text))).toBe(true);
    expect(engine.doc.orderedGisLayers()).toHaveLength(1);
  });

  it('supports layer visibility, style and removal through the document', () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    engine.assignCrs('EPSG:4326');
    engine.importGeoJsonText(FC, 'site.geojson', 'EPSG:4326');
    const layer = engine.doc.orderedGisLayers()[0];
    engine.runAction('style', (d) => d.updateGisLayer(layer.id, { visible: false, color: '#ff0000' }));
    expect(engine.doc.getGisLayer(layer.id)?.visible).toBe(false);
    expect(engine.doc.getGisLayer(layer.id)?.color).toBe('#ff0000');
    engine.undo();
    expect(engine.doc.getGisLayer(layer.id)?.visible).toBe(true);
    engine.runAction('rm', (d) => d.removeGisLayer(layer.id));
    expect(engine.doc.orderedGisLayers()).toHaveLength(0);
    engine.undo();
    expect(engine.doc.orderedGisLayers()).toHaveLength(1);
  });

  it('answers GISQUERY for a point inside a polygon and reports CRS problems', async () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    engine.assignCrs('EPSG:32637');
    engine.importGeoJsonText(FC, 'site.geojson', 'EPSG:4326');
    const u = transformPoint({ x: 38.74, y: 9.03 }, 'EPSG:4326', 'EPSG:32637');
    await run(engine, [`${u.x},${u.y}`], 'GISQUERY');
    expect(engine.messages.some((m) => /GIS layer "Site features" \(EPSG:4326\): feature pg1 \[Polygon, inside polygon\]/.test(m.text))).toBe(true);
    expect(engine.messages.some((m) => /kind=site/.test(m.text))).toBe(true);
    await run(engine, ['10,10'], 'GISQUERY');
    expect(lastMessage(engine)).toMatch(/No GIS features found/);

    // Without a drawing CRS the query refuses and states why.
    const e2 = new DrawingEngine();
    e2.newDrawing();
    e2.importGeoJsonText(FC, 'site.geojson', 'EPSG:4326');
    await run(e2, ['38.74,9.03'], 'GISQUERY');
    expect(e2.messages.some((m) => /query not possible — the drawing has no CRS/.test(m.text))).toBe(true);
  });

  it('3D view includes elevation and GIS features without changing the document', () => {
    const doc = new DrawingDocument({ name: '3d', units: 'm', crs: 'EPSG:32637' });
    const u = transformPoint({ x: 38.74, y: 9.03 }, 'EPSG:4326', 'EPSG:32637');
    doc.addEntity({ kind: 'point', x: u.x, y: u.y, z: 2354.5 });
    doc.addGisLayer({
      name: 'Boundary',
      crs: 'EPSG:4326',
      features: parseGeoJson(FC, 'EPSG:4326').features,
    });
    const before = JSON.stringify({ entities: Array.from(doc.state.entities.values()), layers: doc.orderedGisLayers() });
    const built = buildDrawingGroup(doc);
    const after = JSON.stringify({ entities: Array.from(doc.state.entities.values()), layers: doc.orderedGisLayers() });
    expect(after).toBe(before);
    expect(built.entityCount).toBe(1);
    expect(built.group.children.length).toBeGreaterThan(0);
    // Bounds include the GIS features transformed into drawing CRS (not raw lon/lat values).
    expect(built.bounds.minX).toBeLessThan(1000);
    // The point layer position keeps the elevation on the Y axis.
    let foundElevation = false;
    built.group.traverse((child) => {
      const pos = (child as unknown as { geometry?: { getAttribute?: (n: string) => { array: Float32Array } } }).geometry?.getAttribute?.('position');
      if (!pos) return;
      for (let i = 1; i < pos.array.length; i += 3) {
        if (Math.abs(pos.array[i] - 2354.5) < 1e-3) foundElevation = true;
      }
    });
    expect(foundElevation).toBe(true);
    built.group.traverse((c) => {
      const g = (c as unknown as { geometry?: { dispose: () => void } }).geometry;
      g?.dispose();
    });
  });
});
