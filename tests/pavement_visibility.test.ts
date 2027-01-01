import { describe, it, expect } from 'vitest';
import { DrawingDocument } from '../src/engine/core/document';
import { migrateNative, parseNativeJson, serializeDocument, NATIVE_VERSION } from '../src/engine/core/native';
import { createAlignment, tangentEntity } from '../src/engine/core/alignment';
import { createVerticalProfile, createGradeSegment } from '../src/engine/core/vertical';
import { createSurfaceFromPoints } from '../src/engine/core/surfaces';
import type { SurfacePoint } from '../src/engine/core/terrain';
import { createRoadAssembly } from '../src/engine/core/assembly';
import { createCorridor, generateCorridor } from '../src/engine/core/corridor';
import { buildDrawingGroup, disposeObject } from '../src/render/build3d';

function flatSurface(z: number) {
  const pts: SurfacePoint[] = [];
  let i = 0;
  for (let y = -10; y <= 10; y += 5) for (let x = 0; x <= 100; x += 5) pts.push({ id: `p${i++}`, x, y, z });
  return createSurfaceFromPoints(pts, { name: 'flat', source: 'test' });
}

function layeredDoc() {
  const alignment = createAlignment('a1', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
  const profile = createVerticalProfile('p1', 'P', alignment.id, 'm');
  profile.grades.push(createGradeSegment('g1', 0, 0, 100, 0));
  const surface = flatSurface(0);
  const assembly = createRoadAssembly('asm1', 'Asm', {
    lanes: [{ id: 'l1', side: 'right', width: 3.5, crossfall: null }, { id: 'l2', side: 'left', width: 3.5, crossfall: null }],
    pavementLayers: [{ id: 'base', name: 'Base', thickness: 0.15 }, { id: 'wearing', name: 'Wearing', thickness: 0.05 }],
  });
  const corridor = createCorridor('c1', 'C', { alignmentId: alignment.id, profileId: profile.id, existingSurfaceId: surface.id, assemblyId: assembly.id, stationInterval: 25 });
  const generated = generateCorridor(corridor, alignment, profile, surface, assembly);
  const doc = new DrawingDocument({ name: 't', units: 'm' });
  doc.addAlignment(alignment);
  doc.addProfile(profile);
  doc.addSurface(surface);
  doc.addAssembly(assembly);
  doc.addCorridor(generated);
  return doc;
}

describe('Pavement visibility persistence (schema v8)', () => {
  it('serializes and restores hidden pavement layer IDs', () => {
    const doc = new DrawingDocument({ name: 'pavement visibility', units: 'm' });
    doc.setPavementHiddenLayers(['corridor-1:base', 'corridor-1:wearing']);

    const raw = serializeDocument(doc);
    expect(raw.version).toBe(NATIVE_VERSION);
    expect(raw.viewState?.hiddenPavementLayers).toEqual(['corridor-1:base', 'corridor-1:wearing']);

    const { doc: loaded, warnings } = parseNativeJson(JSON.stringify(raw));
    expect(warnings).toHaveLength(0);
    expect(loaded.state.viewState.hiddenPavementLayers).toEqual(['corridor-1:base', 'corridor-1:wearing']);
  });

  it('migrates a v7 drawing with empty hidden layers', () => {
    const v7 = {
      format: 'SiteTrackerPro.Drawing',
      version: 7,
      id: 'v7-doc',
      name: 'v7 drawing',
      projectId: null,
      units: 'm',
      crs: null,
      origin: { x: 0, y: 0 },
      savedAt: '2026-01-01T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z',
      modifiedAt: '2026-01-01T00:00:00.000Z',
      layers: [{ id: 'layer-0', name: '0', color: '#e8f6f5', lineType: 'continuous', lineWeight: 0.25, visible: true, locked: false, transparency: 0, createdAt: '2026-01-01T00:00:00.000Z', modifiedAt: '2026-01-01T00:00:00.000Z' }],
      layerOrder: ['layer-0'],
      currentLayerId: 'layer-0',
      settings: {},
      entities: [],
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
      assemblies: [],
      assemblyOrder: [],
      corridors: [],
      corridorOrder: [],
      audit: [],
    };

    const mig = migrateNative(v7 as any, 7);
    expect(mig.migrated).toBe(true);
    expect(mig.raw.version).toBe(NATIVE_VERSION);
    expect((mig.raw as any).viewState).toEqual({ hiddenPavementLayers: [] });

    const { doc, warnings } = parseNativeJson(JSON.stringify(v7));
    expect(warnings.some((w) => /migrated from v7 to v13/i.test(w))).toBe(true);
    expect(doc.state.viewState.hiddenPavementLayers).toEqual([]);
  });
});

describe('Pavement visibility mutation and migration', () => {
  it('does not dirty the document for unchanged or reordered hidden IDs', () => {
    const doc = new DrawingDocument({ name: 't', units: 'm' });
    doc.setPavementHiddenLayers(['c1:base', 'c1:wearing']);
    doc.markSaved();
    expect(doc.state.dirty).toBe(false);

    doc.setPavementHiddenLayers(['c1:wearing', 'c1:base']);
    expect(doc.state.dirty).toBe(false);

    doc.setPavementHiddenLayers(['c1:base', 'c1:wearing']);
    expect(doc.state.dirty).toBe(false);
  });

  it('dirties the document only when hidden IDs change', () => {
    const doc = new DrawingDocument({ name: 't', units: 'm' });
    doc.markSaved();
    doc.setPavementHiddenLayers(['c1:base']);
    expect(doc.state.dirty).toBe(true);
    expect(doc.state.viewState.hiddenPavementLayers).toEqual(['c1:base']);
  });

  it('preserves engineering data during v7 migration', () => {
    const v7 = {
      format: 'SiteTrackerPro.Drawing',
      version: 7,
      id: 'v7-data',
      name: 'v7 data',
      projectId: null,
      units: 'm',
      crs: 'EPSG:32633',
      origin: { x: 1, y: 2 },
      savedAt: '2026-01-01T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z',
      modifiedAt: '2026-01-01T00:00:00.000Z',
      layers: [{ id: 'layer-0', name: '0', color: '#e8f6f5', lineType: 'continuous', lineWeight: 0.25, visible: true, locked: false, transparency: 0, createdAt: '2026-01-01T00:00:00.000Z', modifiedAt: '2026-01-01T00:00:00.000Z' }],
      layerOrder: ['layer-0'],
      currentLayerId: 'layer-0',
      settings: {},
      entities: [{ id: 'e1', projectId: null, type: 'point', geometry: { kind: 'point', x: 1, y: 2, z: 3 }, layerId: 'layer-0', crs: 'EPSG:32633', units: 'm', color: null, properties: {}, relationships: [], source: null, createdAt: '2026-01-01T00:00:00.000Z', modifiedAt: '2026-01-01T00:00:00.000Z', revision: 1 }],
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
      assemblies: [],
      assemblyOrder: [],
      corridors: [],
      corridorOrder: [],
      audit: [],
    };

    const mig = migrateNative(v7 as any, 7);
    expect(mig.raw.version).toBe(NATIVE_VERSION);
    expect((mig.raw as any).entities).toHaveLength(1);
    expect((mig.raw as any).crs).toBe('EPSG:32633');
    expect((mig.raw as any).origin).toEqual({ x: 1, y: 2 });
    expect((mig.raw as any).viewState).toEqual({ hiddenPavementLayers: [] });
  });
});

describe('Pavement mesh visibility (real build)', () => {
  it('exposes composite layer IDs in meshes and legend', () => {
    const doc = layeredDoc();
    const built = buildDrawingGroup(doc);
    const solids = built.group.getObjectByName('CorridorSolids') as any;
    expect(solids).toBeTruthy();
    const meshIds = solids.children.map((child: any) => child.userData?.pavementLayer).filter(Boolean);
    expect(meshIds).toContain('c1:base');
    expect(meshIds).toContain('c1:wearing');
    const legendIds = (solids.userData?.pavementLayers ?? []).map((item: any) => item.id);
    expect(legendIds).toContain('c1:base');
    expect(legendIds).toContain('c1:wearing');
    disposeObject(built.group);
  });

  it('restores independently toggleable IDs after save and reload', () => {
    const doc = layeredDoc();
    doc.setPavementHiddenLayers(['c1:base']);
    const raw = serializeDocument(doc);
    const { doc: loaded } = parseNativeJson(JSON.stringify(raw));
    expect(loaded.state.viewState.hiddenPavementLayers).toEqual(['c1:base']);
    const hidden = new Set(loaded.state.viewState.hiddenPavementLayers);
    expect(hidden.has('c1:base')).toBe(true);
    expect(hidden.has('c1:wearing')).toBe(false);
  });
});