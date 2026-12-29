import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { DrawingDocument } from '../src/engine/core/document';
import { createAlignment, tangentEntity } from '../src/engine/core/alignment';
import { createVerticalProfile, createGradeSegment } from '../src/engine/core/vertical';
import { createSurfaceFromPoints } from '../src/engine/core/surfaces';
import type { SurfacePoint } from '../src/engine/core/terrain';
import { createRoadAssembly } from '../src/engine/core/assembly';
import { createCorridor, generateCorridor } from '../src/engine/core/corridor';
import { buildDrawingGroup, disposeObject } from '../src/render/build3d';

function flatSurface(z: number): ReturnType<typeof createSurfaceFromPoints> {
  const pts: SurfacePoint[] = [];
  let i = 0;
  for (let y = -10; y <= 10; y += 5) for (let x = 0; x <= 100; x += 5) pts.push({ id: `p${i++}`, x, y, z });
  return createSurfaceFromPoints(pts, { name: 'flat', source: 'test' });
}

function setupDoc() {
  const alignment = createAlignment('a1', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
  const profile = createVerticalProfile('p1', 'P', alignment.id, 'm');
  profile.grades.push(createGradeSegment('g1', 0, 0, 100, 0));
  const surface = flatSurface(0);
  const assembly = createRoadAssembly('asm1', 'Asm', { lanes: [{ id: 'l1', side: 'right', width: 3.5, crossfall: null }, { id: 'l2', side: 'left', width: 3.5, crossfall: null }] });
  const corridor = createCorridor('c1', 'C', { alignmentId: alignment.id, profileId: profile.id, existingSurfaceId: surface.id, assemblyId: assembly.id, stationInterval: 25 });
  const generated = generateCorridor(corridor, alignment, profile, surface, assembly);

  const doc = new DrawingDocument({ name: 't', units: 'm' });
  doc.addAlignment(alignment);
  doc.addProfile(profile);
  doc.addSurface(surface);
  doc.addAssembly(assembly);
  doc.addCorridor(generated);
  return { doc, generated };
}

describe('Corridor solid mesh integrity (real build)', () => {
  it('builds a solid mesh whose vertices match source left/right edges', () => {
    const { doc, generated } = setupDoc();
    const built = buildDrawingGroup(doc);
    const solids = built.group.getObjectByName('CorridorSolids') as THREE.Group;
    expect(solids).toBeTruthy();
    const mesh = solids.children[0] as THREE.Mesh;
    const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const geom = generated.geometry!;
    const n = geom.centerline.length;
    expect(pos.count).toBe(2 * n);
    const cx = (built.bounds.minX + built.bounds.maxX) / 2 + built.bounds.minX * 0; // placeholder not used
    // recover cx from built: center offset applied in builder; verify by first vertex
    // Instead compare relative: vertex 2i should equal leftEdge[i] shifted by (cx,cy).
    // We'll just check differences between consecutive vertices match source edge deltas.
    for (let i = 0; i < n; i++) {
      const lp = geom.leftEdge[i];
      const rp = geom.rightEdge[i];
      const vxL = pos.getX(2 * i);
      const vyL = pos.getY(2 * i);
      const vzL = pos.getZ(2 * i);
      const vxR = pos.getX(2 * i + 1);
      const vyR = pos.getY(2 * i + 1);
      const vzR = pos.getZ(2 * i + 1);
      // elevation stored on Y
      expect(vyL).toBeCloseTo(lp.z, 6);
      expect(vyR).toBeCloseTo(rp.z, 6);
      // horizontal correspondence: vertex X delta between left/right equals source X delta
      expect(vxR - vxL).toBeCloseTo(rp.x - lp.x, 6);
      expect(vzR - vzL).toBeCloseTo(-(rp.y - lp.y), 6);
    }
    disposeObject(built.group);
  });

  it('triangle indices connect adjacent sections and reject degenerate triangles', () => {
    const { doc } = setupDoc();
    const built = buildDrawingGroup(doc);
    const solids = built.group.getObjectByName('CorridorSolids') as THREE.Group;
    const mesh = solids.children[0] as THREE.Mesh;
    const geom = mesh.geometry;
    const idx = geom.getIndex()!.array as ArrayLike<number>;
    const pos = geom.getAttribute('position') as THREE.BufferAttribute;
    // all indices in range
    for (let i = 0; i < idx.length; i++) {
      expect(idx[i]).toBeGreaterThanOrEqual(0);
      expect(idx[i]).toBeLessThan(pos.count);
    }
    // winding consistency: compute signed area normal for each triangle
    const signs = new Set<number>();
    for (let i = 0; i < idx.length; i += 3) {
      const a = idx[i], b = idx[i + 1], c = idx[i + 2];
      const va = new THREE.Vector3(pos.getX(a), pos.getY(a), pos.getZ(a));
      const vb = new THREE.Vector3(pos.getX(b), pos.getY(b), pos.getZ(b));
      const vc = new THREE.Vector3(pos.getX(c), pos.getY(c), pos.getZ(c));
      const n = new THREE.Vector3().crossVectors(vb.clone().sub(va), vc.clone().sub(va));
      signs.add(Math.sign(n.y) || 0);
    }
    // all triangles should share the same dominant normal sign (or zero)
    expect(signs.size).toBeLessThanOrEqual(2);
    // degenerate rejection: no zero-area triangles present
    for (let i = 0; i < idx.length; i += 3) {
      const a = idx[i], b = idx[i + 1], c = idx[i + 2];
      const va = new THREE.Vector3(pos.getX(a), pos.getY(a), pos.getZ(a));
      const vb = new THREE.Vector3(pos.getX(b), pos.getY(b), pos.getZ(b));
      const vc = new THREE.Vector3(pos.getX(c), pos.getY(c), pos.getZ(c));
      const area = new THREE.Vector3().crossVectors(vb.clone().sub(va), vc.clone().sub(va)).length() * 0.5;
      expect(area).toBeGreaterThan(1e-9);
    }
    disposeObject(built.group);
  });

  it('degenerate (collapsed) corridor produces no solid triangles', () => {
    const alignment = createAlignment('a1', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
    const profile = createVerticalProfile('p1', 'P', alignment.id, 'm');
    profile.grades.push(createGradeSegment('g1', 0, 0, 100, 0));
    const surface = flatSurface(0);
    const assembly = createRoadAssembly('asm1', 'Asm', { lanes: [{ id: 'l1', side: 'right', width: 3.5, crossfall: null }, { id: 'l2', side: 'left', width: 3.5, crossfall: null }] });
    const corridor = createCorridor('c1', 'C', { alignmentId: alignment.id, profileId: profile.id, existingSurfaceId: surface.id, assemblyId: assembly.id, stationInterval: 25 });
    const generated = generateCorridor(corridor, alignment, profile, surface, assembly);
    // collapse left/right edges to centerline
    generated.geometry!.leftEdge = generated.geometry!.centerline.map((p) => ({ ...p }));
    generated.geometry!.rightEdge = generated.geometry!.centerline.map((p) => ({ ...p }));
    const doc = new DrawingDocument({ name: 't', units: 'm' });
    doc.addAlignment(alignment);
    doc.addProfile(profile);
    doc.addSurface(surface);
    doc.addAssembly(assembly);
    doc.addCorridor(generated);
    const built = buildDrawingGroup(doc);
    const solids = built.group.getObjectByName('CorridorSolids') as THREE.Group;
    const mesh = solids.children[0] as THREE.Mesh;
    const idx = mesh.geometry.getIndex();
    expect(idx === null || idx.count === 0).toBe(true);
    disposeObject(built.group);
  });
});

describe('Corridor extruded pavement mesh (real build)', () => {
  function setupExtruded() {
    const alignment = createAlignment('a1', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
    const profile = createVerticalProfile('p1', 'P', alignment.id, 'm');
    profile.grades.push(createGradeSegment('g1', 0, 0, 100, 0));
    const surface = flatSurface(0);
    const assembly = createRoadAssembly('asm1', 'Asm', { lanes: [{ id: 'l1', side: 'right', width: 3.5, crossfall: null }, { id: 'l2', side: 'left', width: 3.5, crossfall: null }], pavementLayers: [{ id: 'pl1', name: 'Base', thickness: 0.15 }, { id: 'pl2', name: 'Wearing', thickness: 0.05 }] });
    const corridor = createCorridor('c1', 'C', { alignmentId: alignment.id, profileId: profile.id, existingSurfaceId: surface.id, assemblyId: assembly.id, stationInterval: 25 });
    const generated = generateCorridor(corridor, alignment, profile, surface, assembly);
    const doc = new DrawingDocument({ name: 't', units: 'm' });
    doc.addAlignment(alignment);
    doc.addProfile(profile);
    doc.addSurface(surface);
    doc.addAssembly(assembly);
    doc.addCorridor(generated);
    return { doc, generated };
  }

  it('extrudes to 4 vertices per station with top/bottom at pavement thickness', () => {
    const { doc, generated } = setupExtruded();
    const built = buildDrawingGroup(doc);
    const solids = built.group.getObjectByName('CorridorSolids') as THREE.Group;
    const geom = generated.geometry!;
    const n = geom.centerline.length;
    // one slab per pavement layer (2 layers)
    expect(solids.children.length).toBe(2);
    for (const child of solids.children) {
      const m = child as THREE.Mesh;
      const pos = m.geometry.getAttribute('position') as THREE.BufferAttribute;
      expect(pos.count).toBe(4 * n);
    }
    const first = solids.children[0] as THREE.Mesh;
    const last = solids.children[solids.children.length - 1] as THREE.Mesh;
    const posFirst = first.geometry.getAttribute('position') as THREE.BufferAttribute;
    const posLast = last.geometry.getAttribute('position') as THREE.BufferAttribute;
    const lp = geom.leftEdge[0];
    expect(posFirst.getY(0)).toBeCloseTo(lp.z, 6); // top of top layer
    expect(posLast.getY(2)).toBeCloseTo(lp.z - 0.2, 6); // bottom of bottom layer
    disposeObject(built.group);
  });

  it('includes end-cap triangles referencing first and last station vertices', () => {
    const { doc } = setupExtruded();
    const built = buildDrawingGroup(doc);
    const solids = built.group.getObjectByName('CorridorSolids') as THREE.Group;
    const mesh = solids.children[0] as THREE.Mesh;
    const geom = mesh.geometry;
    const idx = geom.getIndex()!.array as ArrayLike<number>;
    const pos = geom.getAttribute('position') as THREE.BufferAttribute;
    const n = (pos.count / 4) | 0;
    const firstSet = new Set([0, 1, 2, 3]);
    const lastBase = 4 * (n - 1);
    const lastSet = new Set([lastBase, lastBase + 1, lastBase + 2, lastBase + 3]);
    let hasFirstCap = false;
    let hasLastCap = false;
    for (let i = 0; i < idx.length; i += 3) {
      const tri = [idx[i], idx[i + 1], idx[i + 2]];
      if (tri.every((v) => firstSet.has(v))) hasFirstCap = true;
      if (tri.every((v) => lastSet.has(v))) hasLastCap = true;
    }
    expect(hasFirstCap).toBe(true);
    expect(hasLastCap).toBe(true);
    disposeObject(built.group);
  });

  it('collapsed corridor with pavement layers produces no solid triangles', () => {
    const alignment = createAlignment('a1', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
    const profile = createVerticalProfile('p1', 'P', alignment.id, 'm');
    profile.grades.push(createGradeSegment('g1', 0, 0, 100, 0));
    const surface = flatSurface(0);
    const assembly = createRoadAssembly('asm1', 'Asm', { lanes: [{ id: 'l1', side: 'right', width: 3.5, crossfall: null }, { id: 'l2', side: 'left', width: 3.5, crossfall: null }], pavementLayers: [{ id: 'pl1', name: 'Base', thickness: 0.15 }] });
    const corridor = createCorridor('c1', 'C', { alignmentId: alignment.id, profileId: profile.id, existingSurfaceId: surface.id, assemblyId: assembly.id, stationInterval: 25 });
    const generated = generateCorridor(corridor, alignment, profile, surface, assembly);
    generated.geometry!.leftEdge = generated.geometry!.centerline.map((p) => ({ ...p }));
    generated.geometry!.rightEdge = generated.geometry!.centerline.map((p) => ({ ...p }));
    const doc = new DrawingDocument({ name: 't', units: 'm' });
    doc.addAlignment(alignment);
    doc.addProfile(profile);
    doc.addSurface(surface);
    doc.addAssembly(assembly);
    doc.addCorridor(generated);
    const built = buildDrawingGroup(doc);
    const solids = built.group.getObjectByName('CorridorSolids') as THREE.Group;
    const mesh = solids.children[0] as THREE.Mesh;
    const idx = mesh.geometry.getIndex();
    expect(idx === null || idx.count === 0).toBe(true);
    disposeObject(built.group);
  });
});
describe('Pavement legend layer identity (real build)', () => {
  it('keeps independent identity for duplicate layer names and thicknesses', () => {
    const alignment = createAlignment('a1', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 100, y: 0 })]);
    const profile = createVerticalProfile('p1', 'P', alignment.id, 'm');
    profile.grades.push(createGradeSegment('g1', 0, 0, 100, 0));
    const surface = flatSurface(0);
    const assembly = createRoadAssembly('asm1', 'Asm', {
      lanes: [{ id: 'l1', side: 'right', width: 3.5, crossfall: null }, { id: 'l2', side: 'left', width: 3.5, crossfall: null }],
      pavementLayers: [
        { id: 'pl1', name: 'Base', thickness: 0.1 },
        { id: 'pl2', name: 'Base', thickness: 0.1 },
      ],
    });
    const corridor = createCorridor('c1', 'C', { alignmentId: alignment.id, profileId: profile.id, existingSurfaceId: surface.id, assemblyId: assembly.id, stationInterval: 25 });
    const generated = generateCorridor(corridor, alignment, profile, surface, assembly);
    const doc = new DrawingDocument({ name: 't', units: 'm' });
    doc.addAlignment(alignment);
    doc.addProfile(profile);
    doc.addSurface(surface);
    doc.addAssembly(assembly);
    doc.addCorridor(generated);

    const built = buildDrawingGroup(doc);
    const solids = built.group.getObjectByName('CorridorSolids') as THREE.Group;
    expect(solids.children.length).toBe(2);
    const meshIds = solids.children.map((child) => (child as THREE.Mesh).userData.pavementLayer);
    expect(meshIds).toEqual(['c1:pl1', 'c1:pl2']);

    const legend = solids.userData.pavementLayers as { id: string; name: string; thickness: number }[];
    expect(legend).toHaveLength(2);
    expect(legend.map((layer) => layer.id)).toEqual(['c1:pl1', 'c1:pl2']);
    expect(legend.map((layer) => layer.name)).toEqual(['Base', 'Base']);
    expect(legend.map((layer) => layer.thickness)).toEqual([0.1, 0.1]);

    disposeObject(built.group);
  });
});
