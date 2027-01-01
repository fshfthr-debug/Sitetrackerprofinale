import { describe, it, expect } from 'vitest';
import { DrawingDocument } from '../src/engine/core/document';
import { createRoadAssembly, validateRoadAssembly } from '../src/engine/core/assembly';
import { createCorridor, validateCorridor } from '../src/engine/core/corridor';
import { migrateNative, parseNativeJson, serializeDocument, NATIVE_VERSION } from '../src/engine/core/native';

describe('Road assembly model (Phase 8)', () => {
  it('creates a valid default assembly', () => {
    const a = createRoadAssembly('asm1', 'A1', { lanes: [{ id: 'l1', side: 'right', width: 3.5, crossfall: 0.02 }] });
    expect(a.validation.ok).toBe(true);
    expect(a.lanes).toHaveLength(1);
  });

  it('rejects invalid dimensions', () => {
    const a = createRoadAssembly('asm2', 'A2', { lanes: [{ id: 'l1', side: 'right', width: 0, crossfall: null }] });
    expect(a.validation.ok).toBe(false);
    expect(a.validation.errors.some((e) => /width/i.test(e))).toBe(true);
  });

  it('validates side slopes and ditches', () => {
    const a = createRoadAssembly('asm3', 'A3', {
      sideSlopes: [{ id: 's1', side: 'left', condition: 'cut', ratio: 0 }],
      ditches: [{ id: 'd1', side: 'right', width: 1, depth: 0.5, foreslope: 3, backslope: 2 }],
    });
    expect(a.validation.ok).toBe(false);
  });

  it('clone and sanitize round-trip', () => {
    const a = createRoadAssembly('asm4', 'A4', { crownCrossfall: 0.025 });
    const doc = new DrawingDocument({ name: 't', units: 'm' });
    doc.addAssembly(a);
    expect(doc.orderedAssemblies().map((x) => x.id)).toEqual([a.id]);
    expect(doc.removeAssembly(a.id)).toBe(true);
    expect(doc.state.assemblies.size).toBe(0);
  });
});

describe('Corridor model (Phase 8)', () => {
  it('creates a corridor with warnings for missing references', () => {
    const c = createCorridor('cor1', 'C1', { stationInterval: 10 });
    expect(c.validation.ok).toBe(true);
    expect(c.validation.warnings.length).toBeGreaterThan(0);
    expect(c.status).toBe('stale');
  });

  it('rejects invalid station range', () => {
    const c = createCorridor('cor2', 'C2', { startStation: 100, endStation: 50, stationInterval: 10 });
    expect(c.validation.ok).toBe(false);
    expect(c.validation.errors.some((e) => /end station/i.test(e))).toBe(true);
  });

  it('rejects non-positive interval', () => {
    const c = createCorridor('cor3', 'C3', { stationInterval: 0 });
    expect(c.validation.ok).toBe(false);
  });

  it('document add/update/remove', () => {
    const c = createCorridor('cor4', 'C4', { stationInterval: 5 });
    const doc = new DrawingDocument({ name: 't', units: 'm' });
    const added = doc.addCorridor(c);
    expect(doc.orderedCorridors().map((x) => x.id)).toEqual([added.id]);
    const updated = doc.updateCorridor(added.id, (x) => ({ ...x, name: 'Renamed' }));
    expect(updated.name).toBe('Renamed');
    expect(doc.removeCorridor(added.id)).toBe(true);
    expect(doc.state.corridors.size).toBe(0);
  });
});

describe('Native v8 persistence (Phase 8)', () => {
  it('reports NATIVE_VERSION 11', () => {
    expect(NATIVE_VERSION).toBe(13);
  });

  it('round-trips assemblies and corridors through native v7', () => {
    const doc = new DrawingDocument({ name: 'persist', units: 'm' });
    const a = createRoadAssembly('asm1', 'A1', { lanes: [{ id: 'l1', side: 'right', width: 3.5, crossfall: null }] });
    const c = createCorridor('cor1', 'C1', { assemblyId: a.id, stationInterval: 10 });
    doc.addAssembly(a);
    doc.addCorridor(c);
    const raw = serializeDocument(doc);
    expect(raw.version).toBe(13);
    expect(raw.assemblies).toHaveLength(1);
    expect(raw.corridors).toHaveLength(1);
    const { doc: loaded, warnings } = parseNativeJson(JSON.stringify(raw));
    expect(warnings).toEqual([]);
    expect(loaded.orderedAssemblies().map((x) => x.id)).toEqual([a.id]);
    expect(loaded.orderedCorridors().map((x) => x.id)).toEqual([c.id]);
    expect(loaded.getCorridor(c.id)!.assemblyId).toBe(a.id);
  });

  it('migrates a v6 drawing to v13 with empty assemblies/corridors', () => {
    const v6 = {
      format: 'SiteTrackerPro.Drawing',
      version: 6,
      name: 'v6 drawing',
      units: 'm',
      crs: null,
      layers: [{ id: 'layer-0', name: '0' }],
      entities: [],
      origin: { x: 0, y: 0 },
      gisLayers: [],
      gisLayerOrder: [],
      controlPoints: [],
      georef: null,
      surfaces: [],
      surfaceOrder: [],
      alignments: [],
      alignmentOrder: [],
      profiles: [],
      profileOrder: [],
      criteria: [],
      criteriaOrder: [],
    };
    const mig = migrateNative(v6 as any, 6);
    expect(mig.migrated).toBe(true);
    expect(mig.raw.version).toBe(13);
    expect(mig.raw.assemblies).toEqual([]);
    expect(mig.raw.corridors).toEqual([]);
    const { doc, warnings } = parseNativeJson(JSON.stringify(v6));
    expect(warnings.some((w) => /migrated from v6 to v13/i.test(w))).toBe(true);
    expect(doc.state.assemblies.size).toBe(0);
    expect(doc.state.corridors.size).toBe(0);
  });

  it('migrates a v5 drawing to v13 with empty criteria/assemblies/corridors', () => {
    const v5 = {
      format: 'SiteTrackerPro.Drawing',
      version: 5,
      name: 'v5 drawing',
      units: 'm',
      crs: null,
      layers: [{ id: 'layer-0', name: '0' }],
      entities: [],
      origin: { x: 0, y: 0 },
      gisLayers: [],
      gisLayerOrder: [],
      controlPoints: [],
      georef: null,
      surfaces: [],
      surfaceOrder: [],
      alignments: [],
      alignmentOrder: [],
      profiles: [],
      profileOrder: [],
    };
    const { doc, warnings } = parseNativeJson(JSON.stringify(v5));
    expect(warnings.some((w) => /migrated from v5 to v13/i.test(w))).toBe(true);
    expect(doc.state.criteria.size).toBe(0);
    expect(doc.state.assemblies.size).toBe(0);
    expect(doc.state.corridors.size).toBe(0);
  });
});