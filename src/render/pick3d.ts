/**
 * 3D picking for the perspective view: terrain meshes, corridor solids and
 * ground-plane entities. Pure functions over Three.js objects (no DOM).
 */
import * as THREE from 'three';
import type { DrawingDocument } from '../engine/core/document';
import { closestPointOnGeometry } from '../engine/core/geometry';
import { hitTest } from '../engine/core/selection';

export interface PickPoint3D {
  /** World X (drawing coordinates). */
  x: number;
  /** World Y (drawing coordinates, north). */
  y: number;
  /** Elevation in drawing units. */
  z: number;
}

export interface PickResult {
  kind: 'entity' | 'surface' | 'corridor' | 'ground';
  point: PickPoint3D;
  entityId?: string;
  surfaceId?: string;
  corridorId?: string;
  label: string;
}

export interface PickArgs {
  /** Ray in the centred 3D scene coordinates. */
  origin: THREE.Vector3;
  direction: THREE.Vector3;
  model: THREE.Object3D | null;
  doc: DrawingDocument;
  centerX: number;
  centerY: number;
  /** Ground-plane pick tolerance in drawing units. */
  tolerance: number;
}

function isVisibleInTree(obj: THREE.Object3D | null): boolean {
  let cur: THREE.Object3D | null = obj;
  while (cur) {
    if (!cur.visible) return false;
    cur = cur.parent;
  }
  return true;
}

function corridorLabel(obj: THREE.Object3D, layerKey: string): string {
  let cur: THREE.Object3D | null = obj;
  while (cur) {
    const layers = cur.userData?.pavementLayers as { id: string; name: string }[] | undefined;
    if (layers) {
      const found = layers.find((l) => l.id === layerKey);
      if (found) return found.name;
    }
    cur = cur.parent;
  }
  return 'Pavement layer';
}

/**
 * Pick under a ray. Meshes (terrain TIN, corridor solids) win when they are in front
 * of the ground plane. Otherwise the nearest visible drawing entity under the ground
 * point is picked, or the ground point itself.
 */
export function pickIn3D(args: PickArgs): PickResult | null {
  const { origin, direction, model, doc, centerX, centerY, tolerance } = args;
  if (!Number.isFinite(direction.lengthSq()) || direction.lengthSq() < 1e-12) return null;
  const dir = direction.clone().normalize();

  // Ground plane y = 0 in scene coordinates.
  let groundT = Infinity;
  let groundPoint: PickPoint3D | null = null;
  if (Math.abs(dir.y) > 1e-9) {
    const t = -origin.y / dir.y;
    if (t > 0) {
      groundT = t;
      const sx = origin.x + dir.x * t;
      const sz = origin.z + dir.z * t;
      groundPoint = { x: sx + centerX, y: centerY - sz, z: 0 };
    }
  }

  // Nearest visible mesh hit (terrain surfaces, corridor pavement solids).
  let meshHit: { t: number; obj: THREE.Mesh; point: THREE.Vector3 } | null = null;
  if (model) {
    const raycaster = new THREE.Raycaster(origin.clone(), dir.clone());
    const hits = raycaster.intersectObject(model, true);
    for (const hit of hits) {
      const obj = hit.object as THREE.Mesh;
      if (!(obj as unknown as { isMesh?: boolean }).isMesh) continue;
      if (!isVisibleInTree(obj)) continue;
      if (obj.name === 'SelectionHighlight') continue;
      if (
        !obj.userData ||
        (obj.userData.surfaceId === undefined && obj.userData.pavementLayer === undefined && obj.userData.corridorId === undefined)
      ) continue;
      meshHit = { t: hit.distance, obj, point: hit.point };
      break;
    }
  }

  if (meshHit && meshHit.t <= groundT + 1e-6) {
    const p = meshHit.point;
    const point: PickPoint3D = { x: p.x + centerX, y: centerY - p.z, z: p.y };
    const surfaceId = meshHit.obj.userData.surfaceId as string | undefined;
    if (surfaceId) {
      const surface = doc.getSurface(surfaceId);
      return {
        kind: 'surface',
        point,
        surfaceId,
        label: `Surface: ${surface?.name ?? surfaceId}`,
      };
    }
    const layerKey = meshHit.obj.userData.pavementLayer as string | undefined;
    const ownCorridorId = (meshHit.obj.userData.corridorId as string | undefined) ?? layerKey?.split(':')[0] ?? '';
    let cur: THREE.Object3D | null = meshHit.obj;
    let corridorFromParent = '';
    while (cur && !corridorFromParent) {
      if (typeof cur.userData?.corridorId === 'string') corridorFromParent = cur.userData.corridorId;
      cur = cur.parent;
    }
    const corridorId = corridorFromParent || ownCorridorId;
    const corridor = corridorId ? doc.getCorridor(corridorId) : undefined;
    const layerName = layerKey ? corridorLabel(meshHit.obj, layerKey) : '';
    const corridorName = corridor?.name ?? corridorId;
    return {
      kind: 'corridor',
      point,
      corridorId,
      label: layerName ? `${corridorName} — ${layerName}` : `Corridor: ${corridorName}`,
    };
  }

  if (!groundPoint) return null;

  // Entity pick on the ground plane.
  const entities = doc.entityList().filter((e) => doc.isEntityVisible(e) && !doc.isEntityLocked(e));
  const hit = hitTest(entities, { x: groundPoint.x, y: groundPoint.y }, tolerance);
  if (hit) {
    const g = hit.geometry;
    if (g.kind === 'point') {
      return {
        kind: 'entity',
        entityId: hit.id,
        point: { x: g.x, y: g.y, z: g.z ?? 0 },
        label: `Entity: ${hit.type}`,
      };
    }
    if (g.kind !== 'text') {
      const c = closestPointOnGeometry(g, { x: groundPoint.x, y: groundPoint.y });
      if (c) {
        return {
          kind: 'entity',
          entityId: hit.id,
          point: { x: c.x, y: c.y, z: 0 },
          label: `Entity: ${hit.type}`,
        };
      }
    }
    return { kind: 'entity', entityId: hit.id, point: groundPoint, label: `Entity: ${hit.type}` };
  }

  return { kind: 'ground', point: groundPoint, label: 'Ground' };
}
