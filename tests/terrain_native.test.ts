import { describe, expect, it } from 'vitest';
import { DrawingDocument } from '../src/engine/core/document';
import { documentFromNative, migrateNative, NATIVE_VERSION, parseNativeJson, serializeDocument } from '../src/engine/core/native';
import { createSurfaceFromPoints } from '../src/engine/core/surfaces';
import { generateContours } from '../src/engine/core/contours';
import { indexSurface } from '../src/engine/core/tin';
import type { SurfacePoint } from '../src/engine/core/terrain';

function planePoints(): SurfacePoint[] {
  const pts: SurfacePoint[] = [];
  let i = 0;
  for (let y = 0; y <= 20; y += 10) for (let x = 0; x <= 20; x += 10) pts.push({ id: `p${i}`, x, y, z: 10 + 0.1 * x + 0.2 * y, label: `P${i++}` });
  return pts;
}

function makeSurface(name = 'Existing ground') {
  const s = createSurfaceFromPoints(planePoints(), { name, crs: 'EPSG:32633', units: 'm', source: 'Test survey', autoBoundary: true });
  s.contours = generateContours(s, { interval: 1, indexInterval: 5, smoothIterations: 0 }).contours!;
  return s;
}

describe('Surface document model and native v4 persistence', () => {
  it('adds, updates, selects, removes surfaces through undoable document operations', () => {
    const doc = new DrawingDocument({ name: 'terrain doc', units: 'm', crs: 'EPSG:32633' });
    const s = makeSurface();
    doc.addSurface(s);
    expect(doc.orderedSurfaces()).toHaveLength(1);
    expect(doc.getSurfaceByName('existing ground')?.id).toBe(s.id);
    const e = doc.addEntity({ kind: 'point', x: 5, y: 5, z: 12 }, { properties: { survey: true } });
    expect(e.id).toBeTruthy();
    expect(doc.state.entities.size).toBe(1);
    // Adding the same surface id twice is rejected.
    expect(() => doc.addSurface(s)).toThrow(/already exists/);
    // Surface display toggle does not change the terrain data and is undoable.
    const before = JSON.stringify(doc.getSurface(s.id)!.triangles);
    doc.setSurfaceDisplay(s.id, { showTin: false, showContours: false });
    expect(doc.getSurface(s.id)!.display?.showTin).toBe(false);
    expect(JSON.stringify(doc.getSurface(s.id)!.triangles)).toBe(before);
    expect(doc.getSurface(s.id)!.contours!.lines.length).toBeGreaterThan(0);
    expect(doc.undo()).toBe(true);
    expect(doc.getSurface(s.id)!.display?.showTin).toBe(true);
    // Undo the entity add, then the surface add → surface is gone; redo restores it.
    expect(doc.undo()).toBe(true);
    expect(doc.state.entities.size).toBe(0);
    expect(doc.state.surfaces.size).toBe(1);
    expect(doc.undo()).toBe(true);
    expect(doc.state.surfaces.size).toBe(0);
    expect(doc.redo()).toBe(true);
    expect(doc.state.surfaces.size).toBe(1);
    // Update and remove.
    doc.updateSurface(s.id, (x) => ({ ...x, name: 'Renamed' }), 'Rename surface');
    expect(doc.getSurface(s.id)!.name).toBe('Renamed');
    expect(doc.removeSurface(s.id)).toBe(true);
    expect(doc.state.surfaces.size).toBe(0);
    expect(doc.state.surfaceOrder).toEqual([]);
    expect(doc.removeSurface(s.id)).toBe(false);
  });

  it('round-trips surfaces (points, CRS, TIN, contours, validation, provenance) through native v4', () => {
    expect(NATIVE_VERSION).toBe(13);
    const doc = new DrawingDocument({ name: 'persist terrain', units: 'm', crs: 'EPSG:32633' });
    const a = makeSurface('Existing');
    const b = makeSurface('Proposed');
    doc.addSurface(a);
    doc.addSurface(b);
    doc.addEntity({ kind: 'point', x: 10, y: 10, z: 13 }, { properties: { survey: true, pointNo: 'P1' } });
    const raw = serializeDocument(doc);
    expect(raw.version).toBe(13);
    expect(raw.surfaces).toHaveLength(2);
    expect(raw.surfaceOrder).toEqual([a.id, b.id]);
    const json = JSON.stringify(raw);
    const { doc: loaded, warnings } = parseNativeJson(json);
    expect(warnings).toEqual([]);
    const surfaces = loaded.orderedSurfaces();
    expect(surfaces.map((s) => s.id)).toEqual([a.id, b.id]);
    const la = surfaces[0];
    expect(la.name).toBe('Existing');
    expect(la.crs).toBe('EPSG:32633');
    expect(la.points).toHaveLength(a.points.length);
    expect(la.points[3]).toEqual(a.points[3]);
    expect(la.triangles).toEqual(a.triangles);
    expect(la.boundary?.vertices).toEqual(a.boundary?.vertices);
    expect(la.contours?.interval).toBe(1);
    expect(la.contours?.lines.length).toBe(a.contours!.lines.length);
    expect(la.contours?.lines[0].points).toEqual(a.contours!.lines[0].points);
    expect(la.validation.ok).toBe(true);
    expect(la.metadata.source).toBe('Test survey');
    expect(la.metadata.elevationRange).toEqual(a.metadata.elevationRange);
    expect(la.provenance.createdAt).toBe(a.provenance.createdAt);
    // The reloaded TIN still interpolates the same elevations.
    expect(indexSurface(la).elevationAt(5, 5)).toBeCloseTo(a.points[0].z + 0.5 + 1.0, 6);
    expect(indexSurface(la).elevationAt(15, 15)).not.toBeNull();
    // Entities are preserved next to the surfaces.
    expect(loaded.entityList()).toHaveLength(1);
    expect(loaded.entityList()[0].properties.survey).toBe(true);
  });

  it('migrates v3 files to v4 with empty surfaces and reports the migration', () => {
    const v3 = {
      format: 'SiteTrackerPro.Drawing',
      version: 3,
      name: 'v3 drawing',
      units: 'm',
      crs: null,
      layers: [{ id: 'layer-0', name: '0' }],
      entities: [{ id: 'e1', geometry: { kind: 'point', x: 1, y: 2 }, layerId: 'layer-0' }],
      origin: { x: 0, y: 0 },
      gisLayers: [],
      gisLayerOrder: [],
      controlPoints: [],
      georef: null,
    };
    const mig = migrateNative(v3, 3);
    expect(mig.migrated).toBe(true);
    expect(mig.raw.version).toBe(13);
    expect(mig.raw.surfaces).toEqual([]);
    expect(mig.raw.alignments).toEqual([]);
    expect(mig.raw.profiles).toEqual([]);
    expect(mig.raw.surfaceOrder).toEqual([]);
    const { doc, warnings } = parseNativeJson(JSON.stringify(v3));
    expect(warnings.some((w) => /migrated from v3 to v12/i.test(w))).toBe(true);
    expect(doc.state.surfaces.size).toBe(0);
    expect(doc.state.entities.size).toBe(1);
    // Version newer than supported is rejected.
    expect(() => documentFromNative({ ...v3, version: 99, surfaces: [] })).toThrow(/newer/);
  });

  it('sanitizes invalid surface data on load instead of silently accepting it', () => {
    const doc = new DrawingDocument({ name: 'bad surfaces', units: 'm' });
    doc.addSurface(makeSurface('Good'));
    const raw = serializeDocument(doc) as unknown as Record<string, unknown>;
    const rawSurfaces = JSON.parse(JSON.stringify(raw.surfaces)) as Record<string, unknown>[];
    rawSurfaces.push(null as unknown as Record<string, unknown>);
    rawSurfaces.push({ name: 'no id' });
    rawSurfaces.push({ ...rawSurfaces[0], id: rawSurfaces[0].id, name: 'duplicate id' });
    const damaged = JSON.parse(JSON.stringify(rawSurfaces[0])) as Record<string, unknown>;
    damaged.id = 'damaged-surface';
    damaged.name = 'Damaged';
    (damaged.points as Record<string, unknown>[]).push({ id: 'badpt', x: 'oops', y: 0, z: 1 });
    (damaged.triangles as unknown[]).push({ a: 0, b: 1, c: 9999 });
    const loaded = documentFromNative({ ...raw, surfaces: [...rawSurfaces, damaged] });
    const names = loaded.doc.orderedSurfaces().map((s) => s.name);
    expect(names).toEqual(['Good', 'Damaged']);
    expect(loaded.warnings.join(' ')).toMatch(/invalid surface entry/);
    expect(loaded.warnings.join(' ')).toMatch(/without an id or name/);
    expect(loaded.warnings.join(' ')).toMatch(/duplicate surface id/);
    expect(loaded.warnings.join(' ')).toMatch(/non-finite coordinates/);
    expect(loaded.warnings.join(' ')).toMatch(/invalid point indices/);
    const damagedLoaded = loaded.doc.getSurface('damaged-surface')!;
    expect(damagedLoaded.points.some((p) => p.id === 'badpt')).toBe(false);
    expect(damagedLoaded.triangles.every((t) => t.c < damagedLoaded.points.length)).toBe(true);
    // A non-array surfaces field is ignored with a warning.
    const ignored = documentFromNative({ ...raw, surfaces: 'broken' as unknown as unknown[], surfaceOrder: [] });
    expect(ignored.doc.state.surfaces.size).toBe(0);
    expect(ignored.warnings.join(' ')).toMatch(/Surfaces field was invalid/);
  });
});
