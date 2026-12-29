import { describe, expect, it } from 'vitest';
import proj4 from 'proj4';
import { DrawingEngine } from '../src/engine/engine';
import { DrawingDocument } from '../src/engine/core/document';
import {
  describeCrs,
  geographicToUtm,
  transformPoint,
  utmToGeographic,
} from '../src/engine/core/crs';
import { convertLength, convertArea, toMeters, fromMeters } from '../src/engine/core/units';
import { documentFromNative, parseNativeJson, serializeDocument, migrateNative, NATIVE_VERSION } from '../src/engine/core/native';
import { LocalProjectAdapter, HttpProjectAdapter } from '../src/engine/projects';
import { dist } from '../src/engine/core/vec';
import type { LineGeometry, PointGeometry } from '../src/engine/core/types';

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

describe('Phase 5B — CRS engine with proj4js', () => {
  it('uses proj4js for UTM conversion and agrees with its direct output', () => {
    // Zone 37N (EPSG:32637): central meridian 39°E.
    const u = transformPoint({ x: 39, y: 9 }, 'EPSG:4326', 'EPSG:32637');
    const direct = proj4(
      '+proj=longlat +datum=WGS84 +no_defs',
      '+proj=utm +zone=37 +datum=WGS84 +units=m +no_defs',
      [39, 9],
    );
    expect(u.x).toBeCloseTo(direct[0], 6);
    expect(u.y).toBeCloseTo(direct[1], 6);
    expect(u.x).toBeCloseTo(500000, 6);

    // Zone 38N (EPSG:32638): central meridian 45°E.
    const u38 = transformPoint({ x: 45, y: 9 }, 'EPSG:4326', 'EPSG:32638');
    expect(u38.x).toBeCloseTo(500000, 6);
    const direct38 = proj4(
      '+proj=longlat +datum=WGS84 +no_defs',
      '+proj=utm +zone=38 +datum=WGS84 +units=m +no_defs',
      [45, 9],
    );
    expect(u38.y).toBeCloseTo(direct38[1], 6);
  });

  it('matches known coordinate control points', () => {
    // Equator / zone 31 west edge (0°E): published value 166,021.44 m.
    const west = geographicToUtm(0, 0, 31, 'N');
    expect(west.easting).toBeCloseTo(166021.44, 1);
    expect(west.northing).toBeCloseTo(0, 6);

    // Addis Ababa (9.03°N, 38.74°E) in UTM 37N. Reference from proj4 control.
    const addis = geographicToUtm(9.03, 38.74, 37, 'N');
    expect(addis.easting).toBeCloseTo(471424.6278, 2);
    expect(addis.northing).toBeCloseTo(998179.0724, 2);

    // 39°E, 9°N on the central meridian: easting is exactly 500,000 m.
    const cm = geographicToUtm(9, 39, 37, 'N');
    expect(cm.easting).toBeCloseTo(500000, 6);
    expect(cm.northing).toBeCloseTo(994852.1773, 2);
  });

  it('round-trips 4326 <-> 32637 <-> 32638 with sub-millimetre error', () => {
    const pts = [
      { x: 38.74, y: 9.03 },
      { x: 38.5, y: 8.75 },
      { x: 39.25, y: 9.5 },
    ];
    for (const p of pts) {
      const u37 = transformPoint(p, 'EPSG:4326', 'EPSG:32637');
      const back = transformPoint(u37, 'EPSG:32637', 'EPSG:4326');
      expect(dist(back, p)).toBeLessThan(1e-9);
      const u38 = transformPoint(p, 'EPSG:4326', 'EPSG:32638');
      const back38 = transformPoint(u38, 'EPSG:32638', 'EPSG:4326');
      expect(dist(back38, p)).toBeLessThan(1e-9);
      // 32637 <-> 32638 directly
      const z = transformPoint(transformPoint(u37, 'EPSG:32637', 'EPSG:32638'), 'EPSG:32638', 'EPSG:32637');
      expect(dist(z, u37)).toBeLessThan(1e-5);
    }
  });

  it('keeps large UTM values precise and handles southern hemisphere', () => {
    const north = transformPoint({ x: 471424.6278, y: 998179.0724 }, 'EPSG:32637', 'EPSG:4326');
    expect(north.x).toBeCloseTo(38.74, 6);
    expect(north.y).toBeCloseTo(9.03, 6);
    const south = utmToGeographic(500000, 10000000, 37, 'S');
    expect(south.lat).toBeCloseTo(0, 8);
    expect(south.lon).toBeCloseTo(39, 8);
    const near = geographicToUtm(-0.001, 39, 37, 'S');
    expect(near.northing).toBeGreaterThan(9999000);
    expect(near.northing).toBeLessThan(10000000);
  });

  it('validates input and reports unsupported CRSs', () => {
    expect(() => geographicToUtm(9, 39, 61, 'N')).toThrow(/not valid/);
    expect(() => geographicToUtm(91, 39, 37, 'N')).toThrow(/Latitude/);
    expect(() => transformPoint({ x: 39, y: 9 }, 'EPSG:3857', 'EPSG:32637')).toThrow(/not supported/i);
    expect(() => transformPoint({ x: 500, y: 9 }, 'EPSG:4326', 'EPSG:32637')).toThrow(/Longitude/);
    expect(describeCrs('EPSG:32638').centralMeridian).toBe(45);
  });

  it('rescales units for a CRS-less drawing and refuses units that conflict with a metre CRS', () => {
    expect(convertLength(1, 'km', 'm')).toBe(1000);
    expect(convertLength(1, 'ft', 'm')).toBeCloseTo(0.3048, 9);
    expect(convertArea(1, 'km', 'm')).toBe(1e6);
    expect(toMeters(2, 'km')).toBe(2000);
    expect(fromMeters(2000, 'km')).toBe(2);

    const engine = new DrawingEngine();
    engine.newDrawing();
    engine.runAction('add', (d) => d.addEntity({ kind: 'line', a: { x: 1000, y: 2000 }, b: { x: 1100, y: 2100 } }));
    const before = engine.doc.entityList()[0].geometry as LineGeometry;
    const x1 = before.a.x;
    const y1 = before.a.y;
    engine.doc.setUnits('km');
    const after = engine.doc.entityList()[0].geometry as LineGeometry;
    // Changing units rescales coordinates from metres to kilometres.
    expect(after.a.x).toBeCloseTo(x1 / 1000, 9);
    expect(after.a.y).toBeCloseTo(y1 / 1000, 9);
    expect(engine.doc.state.units).toBe('km');

    const utm = new DrawingEngine();
    utm.newDrawing();
    utm.assignCrs('EPSG:32637');
    utm.runAction('add', (d) => d.addEntity({ kind: 'line', a: { x: 471000, y: 998000 }, b: { x: 471100, y: 998100 } }));
    expect(() => utm.doc.setUnits('km')).toThrow(/uses metre coordinates/i);
    expect(utm.doc.state.units).toBe('m');
    expect(utm.doc.state.crs).toBe('EPSG:32637');
    expect((utm.doc.entityList()[0].geometry as LineGeometry).a.x).toBe(471000);
  });
});

describe('Phase 5A — document foundation', () => {
  it('tracks dirty state through edits, save and undo', () => {
    const doc = new DrawingDocument({ name: 'dirty', units: 'm' });
    expect(doc.state.dirty).toBe(false);
    doc.addEntity({ kind: 'point', x: 1, y: 2 });
    expect(doc.state.dirty).toBe(true);
    doc.markSaved();
    expect(doc.state.dirty).toBe(false);
    doc.undo();
    expect(doc.state.dirty).toBe(true);
    doc.markSaved();
    doc.redo();
    expect(doc.state.dirty).toBe(true);
  });

  it('persists drawing origin metadata and never shifts coordinates', () => {
    const doc = new DrawingDocument({ name: 'origin', units: 'm', crs: 'EPSG:32637' });
    const e = doc.addEntity({ kind: 'point', x: 471000, y: 998000 });
    doc.setOrigin({ x: 500000, y: 1000000 });
    expect(doc.state.origin).toEqual({ x: 500000, y: 1000000 });
    const g = doc.getEntity(e.id)!.geometry as PointGeometry;
    expect(g.x).toBe(471000);
    expect(g.y).toBe(998000);
    const raw = serializeDocument(doc);
    const loaded = documentFromNative(raw);
    expect(loaded.doc.state.origin).toEqual({ x: 500000, y: 1000000 });
    expect(loaded.warnings).toEqual([]);
    doc.setOrigin(null);
    expect(doc.state.origin).toEqual({ x: 0, y: 0 });
  });

  it('writes schema v3 and migrates v1 drawings with a warning', () => {
    expect(NATIVE_VERSION).toBe(12);
    const v1 = {
      format: 'SiteTrackerPro.Drawing',
      version: 1,
      name: 'Old drawing',
      units: 'm',
      crs: 'EPSG:32637',
      layers: [{ id: 'layer-0', name: '0', color: '#e8f6f5' }],
      entities: [{ id: 'e1', geometry: { kind: 'point', x: 471000, y: 998000 }, layerId: 'layer-0' }],
    };
    const mig = migrateNative(v1, 1);
    expect(mig.migrated).toBe(true);
    expect(mig.raw.version).toBe(12);
    const { doc, warnings } = parseNativeJson(JSON.stringify(v1));
    expect(warnings.some((w) => /migrated from v1 to v12/i.test(w))).toBe(true);
    expect(doc.state.crs).toBe('EPSG:32637');
    expect(doc.state.origin).toEqual({ x: 0, y: 0 });
    expect(doc.state.entities.size).toBe(1);
    expect(doc.state.gisLayers.size).toBe(0);
    expect(doc.state.dirty).toBe(false);
    expect(() => documentFromNative({ ...v1, version: 99, layers: [], entities: [] })).toThrow(/newer/);
  });

  it('round-trips settings, elevation, IDs, source info and GIS layers', () => {
    const doc = new DrawingDocument({ name: 'full', units: 'm', crs: 'EPSG:32637', projectId: 'p1' });
    doc.setSettings({ coordinatePrecision: 4, showPointLabels: false });
    const layer = doc.addLayer({ name: 'Survey', color: '#ffd166' });
    doc.setCurrentLayer(layer.id);
    const pt = doc.addEntity(
      { kind: 'point', x: 471000, y: 998000, z: 2354.5 },
      { properties: { pointNo: 'P1', survey: true }, source: { file: 'points.csv', format: 'CSV survey' } },
    );
    doc.addGisLayer({
      name: 'Boundary',
      crs: 'EPSG:4326',
      features: [
        { id: 'f1', geometry: { type: 'Point', coordinates: [38.74, 9.03] }, properties: { name: 'A' } },
      ],
      metadata: { featureCount: 1 },
    });
    const json = JSON.stringify(serializeDocument(doc));
    const { doc: loaded, warnings } = parseNativeJson(json);
    expect(warnings).toEqual([]);
    expect(loaded.state.settings.coordinatePrecision).toBe(4);
    expect(loaded.state.settings.showPointLabels).toBe(false);
    expect(loaded.state.projectId).toBe('p1');
    const p = loaded.getEntity(pt.id)!;
    expect(p.id).toBe(pt.id);
    expect(p.layerId).toBe(layer.id);
    expect(p.source?.file).toBe('points.csv');
    expect((p.geometry as PointGeometry).z).toBe(2354.5);
    expect(loaded.state.gisLayers.size).toBe(1);
    const gl = loaded.orderedGisLayers()[0];
    expect(gl.crs).toBe('EPSG:4326');
    expect(gl.features[0].properties.name).toBe('A');
    // Save status is not part of the persisted dirty flag.
    expect(loaded.state.dirty).toBe(false);
  });

  it('reprojects survey points while keeping elevation, and rejects invalid elevation', () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    engine.assignCrs('EPSG:4326');
    engine.runAction('add', (d) => d.addEntity({ kind: 'point', x: 38.74, y: 9.03, z: 2354.5 }));
    const res = engine.reprojectTo('EPSG:32637');
    expect(res.ok).toBe(true);
    const g = engine.doc.entityList()[0].geometry as PointGeometry;
    expect(g.x).toBeCloseTo(471424.6278, 2);
    expect(g.y).toBeCloseTo(998179.0724, 2);
    expect(g.z).toBe(2354.5);
    expect(() => engine.doc.addEntity({ kind: 'point', x: 1, y: 2, z: Number.NaN })).toThrow(/Invalid geometry/);
  });

  it('runs ORIGIN command to show and set origin metadata', async () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    await run(engine, [''], 'ORIGIN');
    expect(lastMessage(engine)).toMatch(/origin metadata: X = 0, Y = 0/);
    await run(engine, ['471000,998000'], 'ORIGIN');
    expect(engine.doc.state.origin).toEqual({ x: 471000, y: 998000 });
    engine.undo();
    expect(engine.doc.state.origin).toEqual({ x: 0, y: 0 });
  });
});

describe('Phase 5F — persistence and authorization', () => {
  it('saves to and loads from the local project adapter without loss', async () => {
    const store = new Map<string, string>();
    const original = (globalThis as { localStorage?: unknown }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
    try {
      const adapter = new LocalProjectAdapter();
      const engine = new DrawingEngine();
      engine.newDrawing('Saved site');
      engine.assignCrs('EPSG:32637');
      engine.runAction('add', (d) => d.addEntity({ kind: 'point', x: 471000, y: 998000, z: 12 }));
      const native = serializeDocument(engine.doc);
      native.projectId = 'local';
      await adapter.saveDrawing('local', native);
      const list = await adapter.listDrawings('local');
      expect(list.some((x) => x.name === 'Saved site')).toBe(true);
      const raw = await adapter.loadDrawing('local', native.id);
      const loaded = documentFromNative(raw);
      expect(loaded.doc.state.crs).toBe('EPSG:32637');
      expect((loaded.doc.entityList()[0].geometry as PointGeometry).z).toBe(12);
    } finally {
      if (original === undefined) delete (globalThis as { localStorage?: unknown }).localStorage;
      else (globalThis as { localStorage?: unknown }).localStorage = original;
    }
  });

  it('HTTP adapter sends credentials so the existing cookie auth applies', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      const body = url.endsWith('/drawings')
        ? { drawings: [] }
        : init?.method === 'PUT'
          ? { id: 'd1', name: 'x', updatedAt: 'now' }
          : { projects: [] };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as unknown as typeof fetch;
    const adapter = new HttpProjectAdapter('http://api.test', fakeFetch);
    await adapter.listProjects();
    await adapter.listDrawings('p1');
    await adapter.saveDrawing('p1', serializeDocument(new DrawingDocument({ name: 'x' })));
    expect(calls.length).toBe(3);
    for (const c of calls) expect(c.init?.credentials).toBe('include');
    expect(calls[2].init?.method).toBe('PUT');
  });
});
