import { describe, it, expect } from 'vitest';
import { DrawingDocument } from '../src/engine/core/document';
import { generateBoq, formatBoqQuantity } from '../src/engine/core/boq';
import { migrateNative, parseNativeJson, serializeDocument } from '../src/engine/core/native';
import { createAlignment, tangentEntity } from '../src/engine/core/alignment';
import { createVerticalProfile, createGradeSegment } from '../src/engine/core/vertical';
import { createSurfaceFromPoints } from '../src/engine/core/surfaces';
import type { SurfacePoint } from '../src/engine/core/terrain';
import { createRoadAssembly } from '../src/engine/core/assembly';
import { createCorridor, generateCorridor } from '../src/engine/core/corridor';

function flatSurface(z: number) {
  const pts: SurfacePoint[] = [];
  let i = 0;
  for (let y = -10; y <= 10; y += 5) for (let x = 0; x <= 100; x += 5) pts.push({ id: `p${i++}`, x, y, z });
  return createSurfaceFromPoints(pts, { name: 'flat', source: 'test' });
}

function makeCorridor(opts: { surfaceZ?: number; layers?: { id: string; thickness: number }[]; width?: number } = {}) {
  const surfaceZ = opts.surfaceZ ?? 0;
  const alignment = createAlignment('a1', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
  const profile = createVerticalProfile('p1', 'P', alignment.id, 'm');
  profile.grades.push(createGradeSegment('g1', 0, 0, 100, 0));
  const surface = flatSurface(surfaceZ);
  const assembly = createRoadAssembly('asm1', 'Asm', {
    lanes: [{ id: 'l1', side: 'right', width: opts.width ?? 3.5, crossfall: null }],
    pavementLayers: (opts.layers ?? [{ id: 'base', thickness: 0.15 }]).map((l) => ({ id: l.id, name: l.id, thickness: l.thickness })),
  });
  // make left side symmetric by adding a left lane of same width
  assembly.lanes.push({ id: 'l2', side: 'left', width: opts.width ?? 3.5, crossfall: null });
  const corridor = createCorridor('c1', 'C', { alignmentId: alignment.id, profileId: profile.id, existingSurfaceId: surface.id, assemblyId: assembly.id, stationInterval: 25 });
  const generated = generateCorridor(corridor, alignment, profile, surface, assembly);
  const doc = new DrawingDocument({ name: 't', units: 'm' });
  doc.addAlignment(alignment);
  doc.addProfile(profile);
  doc.addSurface(surface);
  doc.addAssembly(assembly);
  doc.addCorridor(generated);
  return { doc, alignment, profile, surface, assembly, corridor: generated };
}

describe('BOQ generation', () => {
  it('generates earthwork, pavement, length, and survey items', () => {
    const alignment = createAlignment('a1', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
    const profile = createVerticalProfile('p1', 'P', alignment.id, 'm');
    profile.grades.push(createGradeSegment('g1', 0, 0, 100, 0));
    const surface = flatSurface(0);
    const assembly = createRoadAssembly('asm1', 'Asm', {
      lanes: [{ id: 'l1', side: 'right', width: 3.5, crossfall: null }],
      pavementLayers: [{ id: 'base', name: 'Base', thickness: 0.15 }],
    });
    const corridor = createCorridor('c1', 'C', { alignmentId: alignment.id, profileId: profile.id, existingSurfaceId: surface.id, assemblyId: assembly.id, stationInterval: 25 });
    const generated = generateCorridor(corridor, alignment, profile, surface, assembly);
    const doc = new DrawingDocument({ name: 't', units: 'm' });
    doc.addAlignment(alignment);
    doc.addProfile(profile);
    doc.addSurface(surface);
    doc.addAssembly(assembly);
    doc.addCorridor(generated);

    const items = generateBoq(doc);
    expect(items.some((i) => i.code === 'EW-CUT' || i.code === 'EW-FILL')).toBe(true);
    expect(items.some((i) => i.code === 'PV-BASE')).toBe(true);
    expect(items.some((i) => i.code === 'CL-LENGTH')).toBe(true);
  });

  it('computes deterministic pavement volume and corridor length', () => {
    const { doc } = makeCorridor({ layers: [{ id: 'base', thickness: 0.15 }] });
    const items = generateBoq(doc);
    const pv = items.find((i) => i.code === 'PV-BASE');
    const cl = items.find((i) => i.code === 'CL-LENGTH');
    // plan area = 100 m * 7 m width = 700 m2; volume = 700 * 0.15 = 105 m3
    expect(pv).toBeDefined();
    expect(pv!.quantity).toBeCloseTo(105, 6);
    expect(pv!.unit).toBe('m3');
    expect(cl).toBeDefined();
    expect(cl!.quantity).toBeCloseTo(100, 6);
    expect(cl!.unit).toBe('m');
  });

  it('emits per-layer pavement volumes traceable to source', () => {
    const { doc } = makeCorridor({ layers: [{ id: 'base', thickness: 0.15 }, { id: 'wearing', thickness: 0.05 }] });
    const items = generateBoq(doc);
    const base = items.find((i) => i.code === 'PV-BASE');
    const wearing = items.find((i) => i.code === 'PV-WEARING');
    expect(base!.quantity).toBeCloseTo(105, 6);
    expect(wearing!.quantity).toBeCloseTo(35, 6);
    expect(base!.source).toContain('layer:base');
    expect(wearing!.source).toContain('layer:wearing');
  });

  it('counts survey points', () => {
    const { doc } = makeCorridor();
    doc.addEntity({ kind: 'point', x: 1, y: 2 } as any);
    doc.addEntity({ kind: 'point', x: 3, y: 4 } as any);
    const items = generateBoq(doc);
    const sv = items.find((i) => i.code === 'SV-POINTS');
    expect(sv).toBeDefined();
    expect(sv!.quantity).toBe(2);
    expect(sv!.unit).toBe('count');
  });

  it('computes fill-only earthwork for terrain below the road', () => {
    const { doc } = makeCorridor({ surfaceZ: -1 });
    const items = generateBoq(doc);
    const cut = items.find((i) => i.code === 'EW-CUT');
    const fill = items.find((i) => i.code === 'EW-FILL');
    const net = items.find((i) => i.code === 'EW-NET');
    // width 7 m, depth 1 m, length 100 m => fill volume 700 m3
    expect(cut).toBeDefined();
    expect(cut!.quantity).toBeCloseTo(0, 6);
    expect(fill).toBeDefined();
    expect(fill!.quantity).toBeCloseTo(700, 6);
    expect(net).toBeDefined();
    expect(net!.quantity).toBeCloseTo(-700, 6);
  });

  it('computes cut-only earthwork for terrain above the road', () => {
    const { doc } = makeCorridor({ surfaceZ: 1 });
    const items = generateBoq(doc);
    const cut = items.find((i) => i.code === 'EW-CUT');
    const fill = items.find((i) => i.code === 'EW-FILL');
    const net = items.find((i) => i.code === 'EW-NET');
    // width 7 m, height 1 m, length 100 m => cut volume 700 m3
    expect(cut).toBeDefined();
    expect(cut!.quantity).toBeCloseTo(700, 6);
    expect(fill).toBeDefined();
    expect(fill!.quantity).toBeCloseTo(0, 6);
    expect(net).toBeDefined();
    expect(net!.quantity).toBeCloseTo(700, 6);
  });

  it('skips non-finite (invalid) earthwork volumes', () => {
    const { doc, corridor } = makeCorridor();
    // inject invalid NaN volumes into corridor earthwork
    const c = doc.getCorridor(corridor.id)!;
    const ew = c.earthwork!;
    ew.cutVolume = NaN;
    ew.fillVolume = Infinity;
    doc.updateCorridor(c.id, () => ({ ...c, earthwork: ew }));
    const items = generateBoq(doc);
    expect(items.some((i) => i.code.startsWith('EW-'))).toBe(false);
  });

  it('emits no items for empty drawing', () => {
    const doc = new DrawingDocument({ name: 'empty', units: 'm' });
    expect(generateBoq(doc)).toEqual([]);
  });

  it('skips pavement and length when corridor geometry missing', () => {
    const doc = new DrawingDocument({ name: 't', units: 'm' });
    const c = createCorridor('c1', 'C', { stationInterval: 25 });
    doc.addCorridor(c);
    const items = generateBoq(doc);
    expect(items.some((i) => i.code.startsWith('PV-'))).toBe(false);
    expect(items.some((i) => i.code === 'CL-LENGTH')).toBe(false);
  });

  it('does not emit earthwork items when terrain missing (null volumes)', () => {
    const alignment = createAlignment('a1', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
    const profile = createVerticalProfile('p1', 'P', alignment.id, 'm');
    profile.grades.push(createGradeSegment('g1', 0, 0, 100, 0));
    const assembly = createRoadAssembly('asm1', 'Asm', {
      lanes: [{ id: 'l1', side: 'right', width: 3.5, crossfall: null }],
      pavementLayers: [{ id: 'base', name: 'Base', thickness: 0.15 }],
    });
    const corridor = createCorridor('c1', 'C', { alignmentId: alignment.id, profileId: profile.id, existingSurfaceId: null, assemblyId: assembly.id, stationInterval: 25 });
    // no surface -> earthwork null
    const generated = generateCorridor(corridor, alignment, profile, null, assembly);
    const doc = new DrawingDocument({ name: 't', units: 'm' });
    doc.addAlignment(alignment);
    doc.addProfile(profile);
    doc.addAssembly(assembly);
    doc.addCorridor(generated);
    const items = generateBoq(doc);
    expect(items.some((i) => i.code.startsWith('EW-'))).toBe(false);
  });

  it('handles multiple corridors without double counting', () => {
    const { doc: d1 } = makeCorridor();
    // build second corridor doc separately and merge not possible; instead generate two in one doc manually
    const doc = new DrawingDocument({ name: 'multi', units: 'm' });
    // reuse makeCorridor pattern twice with different ids
    for (const cid of ['c1', 'c2']) {
      const alignment = createAlignment(cid + 'a', 'A', [tangentEntity(cid + 't', { x: 0, y: 0 }, { x: 50, y: 0 })]);
      const profile = createVerticalProfile(cid + 'p', 'P', alignment.id, 'm');
      profile.grades.push(createGradeSegment(cid + 'g', 0, 0, 50, 0));
      const surface = flatSurface(0);
      const assembly = createRoadAssembly(cid + 'asm', 'Asm', {
        lanes: [{ id: 'l1', side: 'right', width: 2, crossfall: null }, { id: 'l2', side: 'left', width: 2, crossfall: null }],
        pavementLayers: [{ id: 'base', name: 'Base', thickness: 0.1 }],
      });
      const corridor = createCorridor(cid, 'C' + cid, { alignmentId: alignment.id, profileId: profile.id, existingSurfaceId: surface.id, assemblyId: assembly.id, stationInterval: 25 });
      const generated = generateCorridor(corridor, alignment, profile, surface, assembly);
      doc.addAlignment(alignment);
      doc.addProfile(profile);
      doc.addSurface(surface);
      doc.addAssembly(assembly);
      doc.addCorridor(generated);
    }
    const items = generateBoq(doc);
    const lengths = items.filter((i) => i.code === 'CL-LENGTH');
    expect(lengths).toHaveLength(2);
    const pavements = items.filter((i) => i.code === 'PV-BASE');
    expect(pavements).toHaveLength(2);
  });

  it('persists BOQ through native serialize/parse', () => {
    const { doc } = makeCorridor();
    const items = generateBoq(doc);
    doc.setBoq(items);
    const raw = serializeDocument(doc);
    expect(raw.version).toBe(12);
    expect(raw.boq).toHaveLength(items.length);
    const { doc: loaded } = parseNativeJson(JSON.stringify(raw));
    expect(loaded.state.boq).toHaveLength(items.length);
    expect(loaded.state.boq[0].quantity).toBeCloseTo(items[0].quantity, 6);
  });

  it('migrates v8 file with empty boq', () => {
    const v8 = {
      format: 'SiteTrackerPro.Drawing',
      version: 8,
      id: 'v8-doc',
      name: 'v8',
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
      viewState: { hiddenPavementLayers: [] },
    };
    const mig = migrateNative(v8 as any, 8);
    expect(mig.migrated).toBe(true);
    expect(mig.raw.version).toBe(12);
    expect((mig.raw as any).boq).toEqual([]);
    const { doc } = parseNativeJson(JSON.stringify(v8));
    expect(doc.state.boq).toEqual([]);
  });

  it('setBoq is no-op for identical items', () => {
    const { doc } = makeCorridor();
    const items = generateBoq(doc);
    doc.setBoq(items);
    doc.markSaved();
    expect(doc.state.dirty).toBe(false);
    doc.setBoq(items.map((i) => ({ ...i })));
    expect(doc.state.dirty).toBe(false);
  });

  it('isBoqStale true after corridor modification', () => {
    const { doc, corridor } = makeCorridor();
    const items = generateBoq(doc);
    doc.setBoq(items);
    expect(doc.isBoqStale()).toBe(false);
    doc.updateCorridor(corridor.id, (c) => ({ ...c, stationInterval: c.stationInterval + 1 }));
    expect(doc.isBoqStale()).toBe(true);
  });
});

describe('BOQ quantity formatting', () => {
  const item = (unit: string, category: string, quantity: number) => ({ unit, category, quantity });

  it('uses unit and category precision', () => {
    expect(formatBoqQuantity(item('count', 'Survey', 12))).toBe('12');
    expect(formatBoqQuantity(item('m', 'Corridor', 100.456))).toBe('100.46');
    expect(formatBoqQuantity(item('m2', 'Pavement', 12.345))).toBe('12.35');
    expect(formatBoqQuantity(item('m3', 'Pavement', 105.456))).toBe('105.46');
    expect(formatBoqQuantity(item('m3', 'Earthwork', 700.46))).toBe('700.5');
  });

  it('trims trailing zeros and formats integers without decimals', () => {
    expect(formatBoqQuantity(item('m', 'Corridor', 100))).toBe('100');
    expect(formatBoqQuantity(item('m3', 'Pavement', 105.5))).toBe('105.5');
    expect(formatBoqQuantity(item('m3', 'Earthwork', 700))).toBe('700');
    expect(formatBoqQuantity(item('count', 'Survey', 0))).toBe('0');
  });

  it('handles rounding boundaries and negative values', () => {
    expect(formatBoqQuantity(item('m', 'Corridor', 0.125))).toBe('0.13');
    expect(formatBoqQuantity(item('m', 'Corridor', -0.125))).toBe('-0.13');
    expect(formatBoqQuantity(item('m3', 'Earthwork', -700))).toBe('-700');
    expect(formatBoqQuantity(item('m3', 'Earthwork', -0.04))).toBe('-0.04');
  });

  it('keeps tiny non-zero values visible and does not round large values to exponent form', () => {
    expect(formatBoqQuantity(item('m3', 'Pavement', 0.001))).toBe('0.001');
    expect(formatBoqQuantity(item('m3', 'Pavement', 1e-7))).toBe('1e-7');
    expect(formatBoqQuantity(item('m3', 'Pavement', 12345678.904))).toBe('12345678.9');
    expect(formatBoqQuantity(item('m3', 'Pavement', NaN))).toBe('Invalid');
  });

  it('does not change the stored quantity', () => {
    const { doc } = makeCorridor();
    const items = generateBoq(doc);
    doc.setBoq(items);
    formatBoqQuantity(items[0]);
    expect(doc.state.boq[0].quantity).toBe(items[0].quantity);
  });
});