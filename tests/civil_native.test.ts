import { describe, expect, it } from 'vitest';
import { DrawingDocument } from '../src/engine/core/document';
import { documentFromNative, migrateNative, NATIVE_VERSION, parseNativeJson, serializeDocument } from '../src/engine/core/native';
import { createAlignment, tangentEntity } from '../src/engine/core/alignment';
import { createVerticalProfile, createGradeSegment } from '../src/engine/core/vertical';

describe('Civil document model and native v5 persistence', () => {
  it('adds, updates, removes alignments and profiles through undoable document operations', () => {
    const doc = new DrawingDocument({ name: 'civil doc', units: 'm', crs: 'EPSG:32633' });
    const a = createAlignment('a1', 'Main', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
    doc.addAlignment(a);
    expect(doc.orderedAlignments()).toHaveLength(1);
    expect(doc.getAlignmentByName('main')?.id).toBe(a.id);
    const p = createVerticalProfile('p1', 'VP', a.id, 'm');
    doc.addProfile(p);
    expect(doc.orderedProfiles()).toHaveLength(1);
    expect(doc.getProfileByName('vp')?.id).toBe(p.id);
    // duplicate rejected
    expect(() => doc.addAlignment(a)).toThrow(/already exists/);
    // update
    doc.updateAlignment(a.id, (x) => ({ ...x, name: 'Renamed' }));
    expect(doc.getAlignment(a.id)!.name).toBe('Renamed');
    // undo
    expect(doc.undo()).toBe(true);
    expect(doc.getAlignment(a.id)!.name).toBe('Main');
    // remove
    expect(doc.removeAlignment(a.id)).toBe(true);
    expect(doc.state.alignments.size).toBe(0);
    expect(doc.removeAlignment(a.id)).toBe(false);
    expect(doc.removeProfile(p.id)).toBe(true);
    expect(doc.state.profiles.size).toBe(0);
  });

  it('round-trips alignments and profiles through native v5', () => {
    expect(NATIVE_VERSION).toBe(13);
    const doc = new DrawingDocument({ name: 'persist civil', units: 'm', crs: 'EPSG:32633' });
    const a = createAlignment('a1', 'Main', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
    doc.addAlignment(a);
    const p = createVerticalProfile('p1', 'VP', a.id, 'm');
    doc.addProfile(p);
    const raw = serializeDocument(doc);
    expect(raw.version).toBe(13);
    expect(raw.alignments).toHaveLength(1);
    expect(raw.profiles).toHaveLength(1);
    const { doc: loaded, warnings } = parseNativeJson(JSON.stringify(raw));
    expect(warnings).toEqual([]);
    expect(loaded.orderedAlignments().map((x) => x.id)).toEqual([a.id]);
    expect(loaded.orderedProfiles().map((x) => x.id)).toEqual([p.id]);
    expect(loaded.getProfile(p.id)!.alignmentId).toBe(a.id);
  });

  it('migrates v4 files to v12 with empty alignments/profiles', () => {
    const v4 = {
      format: 'SiteTrackerPro.Drawing',
      version: 4,
      name: 'v4 drawing',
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
    };
    const mig = migrateNative(v4 as any, 4);
    expect(mig.migrated).toBe(true);
    expect(mig.raw.version).toBe(13);
    expect(mig.raw.alignments).toEqual([]);
    expect(mig.raw.profiles).toEqual([]);
    const { doc, warnings } = parseNativeJson(JSON.stringify(v4));
    expect(warnings.some((w) => /migrated from v4 to v12/i.test(w))).toBe(true);
    expect(doc.state.alignments.size).toBe(0);
    expect(doc.state.profiles.size).toBe(0);
  });

  it('recomputes validation after document updates', () => {
    const doc = new DrawingDocument({ name: 'update validation', units: 'm' });
    const a = createAlignment('a1', 'Main', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
    doc.addAlignment(a);
    const updated = doc.updateAlignment(a.id, (x) => ({
      ...x,
      entities: [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 }), tangentEntity('t2', { x: 100, y: 0 }, { x: 90, y: 0 })],
    }));
    expect(updated.validation.ok).toBe(false);
    expect(updated.validation.errors.some((e) => /tangent-continuous/i.test(e))).toBe(true);

    const p = createVerticalProfile('p1', 'VP', a.id, 'm');
    p.grades.push(createGradeSegment('g1', 0, 10, 10, 5));
    doc.addProfile(p);
    const badGrade = doc.updateProfile(p.id, (x) => ({
      ...x,
      grades: [createGradeSegment('g1', 0, 10, 0, 5)],
    }));
    expect(badGrade.validation.ok).toBe(false);
    expect(badGrade.validation.errors.some((e) => /non-positive length/i.test(e))).toBe(true);
  });
});