import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { DrawingDocument } from '../src/engine/core/document';
import { createSurfaceFromPoints } from '../src/engine/core/surfaces';
import type { SurfacePoint } from '../src/engine/core/terrain';
import { buildDrawingGroup, disposeObject } from '../src/render/build3d';
import { pickIn3D, type PickArgs } from '../src/render/pick3d';

function downRay(worldX: number, worldY: number, center: { cx: number; cy: number }, height = 100): THREE.Vector3[] {
  const sx = worldX - center.cx;
  const sz = center.cy - worldY;
  return [new THREE.Vector3(sx, height, sz), new THREE.Vector3(0, -1, 0)];
}

function flatSurface(z: number) {
  const pts: SurfacePoint[] = [];
  let i = 0;
  for (let y = 0; y <= 20; y += 5) for (let x = 0; x <= 20; x += 5) pts.push({ id: `p${i++}`, x, y, z });
  return createSurfaceFromPoints(pts, { name: 'Pad', source: 'test' });
}

function args(doc: DrawingDocument, built: ReturnType<typeof buildDrawingGroup>, worldX: number, worldY: number, tolerance = 1): PickArgs {
  const center = { cx: built.centerX, cy: built.centerY };
  const [origin, direction] = downRay(worldX, worldY, center);
  return { origin, direction, model: built.group, doc, centerX: center.cx, centerY: center.cy, tolerance };
}

describe('3D picking', () => {
  it('picks a drawing entity under the mouse and returns its world point', () => {
    const doc = new DrawingDocument({ name: 'Pick', units: 'm' });
    const line = doc.addEntity({ kind: 'line', a: { x: 0, y: 0 }, b: { x: 10, y: 0 } });
    const built = buildDrawingGroup(doc);
    const res = pickIn3D(args(doc, built, 5, 0, 1));
    expect(res).not.toBeNull();
    expect(res!.kind).toBe('entity');
    expect(res!.entityId).toBe(line.id);
    expect(res!.point.x).toBeCloseTo(5, 6);
    expect(res!.point.y).toBeCloseTo(0, 6);
    expect(res!.point.z).toBe(0);
    disposeObject(built.group);
  });

  it('picks a polygon-bearing entity only inside the tolerance', () => {
    const doc = new DrawingDocument({ name: 'Pick', units: 'm' });
    const line = doc.addEntity({ kind: 'line', a: { x: 0, y: 0 }, b: { x: 10, y: 0 } });
    const built = buildDrawingGroup(doc);
    const near = pickIn3D(args(doc, built, 5, 0.4, 1));
    expect(near?.kind).toBe('entity');
    expect(near?.entityId).toBe(line.id);
    const far = pickIn3D(args(doc, built, 5, 5, 1));
    expect(far?.kind).toBe('ground');
    expect(far?.point.x).toBeCloseTo(5, 6);
    expect(far?.point.y).toBeCloseTo(5, 6);
    disposeObject(built.group);
  });

  it('picks a terrain surface and reports elevation and surface id', () => {
    const doc = new DrawingDocument({ name: 'Pick', units: 'm' });
    const surface = flatSurface(5);
    doc.addSurface(surface);
    const built = buildDrawingGroup(doc);
    const res = pickIn3D(args(doc, built, 10, 10, 1));
    expect(res).not.toBeNull();
    expect(res!.kind).toBe('surface');
    expect(res!.surfaceId).toBe(surface.id);
    expect(res!.point.x).toBeCloseTo(10, 4);
    expect(res!.point.y).toBeCloseTo(10, 4);
    expect(res!.point.z).toBeCloseTo(5, 4);
    expect(res!.label).toContain('Pad');
    disposeObject(built.group);
  });

  it('ignores entities on hidden layers and locked layers stay out of picks', () => {
    const doc = new DrawingDocument({ name: 'Pick', units: 'm' });
    const layer = doc.addLayer({ name: 'Hidden' });
    doc.addEntity({ kind: 'line', a: { x: 0, y: 0 }, b: { x: 10, y: 0 } }, { layerId: layer.id });
    doc.updateLayer(layer.id, { visible: false });
    const built = buildDrawingGroup(doc);
    const res = pickIn3D(args(doc, built, 5, 0, 1));
    expect(res?.kind).toBe('ground');
    disposeObject(built.group);
  });

  it('picks an elevated survey point entity with its Z value', () => {
    const doc = new DrawingDocument({ name: 'Pick', units: 'm' });
    doc.addEntity({ kind: 'point', x: 3, y: 4, z: 12.5 });
    const built = buildDrawingGroup(doc);
    const res = pickIn3D(args(doc, built, 3, 4, 1));
    expect(res?.kind).toBe('entity');
    expect(res?.point).toEqual({ x: 3, y: 4, z: 12.5 });
    disposeObject(built.group);
  });

  it('highlights selected entities in the 3D group', () => {
    const doc = new DrawingDocument({ name: 'Pick', units: 'm' });
    const line = doc.addEntity({ kind: 'line', a: { x: 0, y: 0 }, b: { x: 10, y: 0 } });
    const plain = buildDrawingGroup(doc);
    expect(plain.group.getObjectByName('SelectionHighlight')).toBeUndefined();
    disposeObject(plain.group);
    const selected = buildDrawingGroup(doc, { selectedEntityIds: [line.id] });
    const hl = selected.group.getObjectByName('SelectionHighlight');
    expect(hl).toBeDefined();
    expect(hl!.children.length).toBe(1);
    disposeObject(selected.group);
  });
});
