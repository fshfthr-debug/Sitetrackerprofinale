/**
 * Spatial index over drawing entities for viewport culling and picking.
 *
 * The index is keyed by the immutable entity map (the document replaces the
 * map on every entity change), so it is rebuilt only after geometry changes
 * and reused across render frames and pointer moves.
 */
import { geometryBBox } from './geometry';
import { SpatialGridIndex } from './spatial';
import type { Entity } from './types';
import type { DrawingDocument } from './document';

export class EntitySpatialIndex {
  private cells: SpatialGridIndex;
  private byId = new Map<string, { entity: Entity; order: number }>();

  constructor(entityMap: Map<string, Entity>) {
    const list = Array.from(entityMap.values());
    const boxes = list.map((e) => geometryBBox(e.geometry));
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const b of boxes) {
      if (b.minX < minX) minX = b.minX;
      if (b.minY < minY) minY = b.minY;
      if (b.maxX > maxX) maxX = b.maxX;
      if (b.maxY > maxY) maxY = b.maxY;
    }
    const span = Number.isFinite(minX) ? Math.max(maxX - minX, maxY - minY, 1e-9) : 1;
    const cellsPerAxis = Math.max(1, Math.min(256, Math.ceil(Math.sqrt(Math.max(1, list.length)))));
    this.cells = new SpatialGridIndex(span / cellsPerAxis);
    list.forEach((e, i) => {
      this.byId.set(e.id, { entity: e, order: i });
      const b = boxes[i];
      this.cells.insert({ id: e.id, minX: b.minX, minY: b.minY, maxX: b.maxX, maxY: b.maxY });
    });
  }

  /** Entities whose bounding box overlaps the query box, in document order. */
  query(minX: number, minY: number, maxX: number, maxY: number): Entity[] {
    const hits: { entity: Entity; order: number }[] = [];
    for (const id of this.cells.query(minX, minY, maxX, maxY)) {
      const hit = this.byId.get(id);
      if (hit) hits.push(hit);
    }
    hits.sort((a, b) => a.order - b.order);
    return hits.map((h) => h.entity);
  }
}

const cache = new WeakMap<Map<string, Entity>, EntitySpatialIndex>();

/** Cached spatial index for the document's current entity map. */
export function entityIndexFor(doc: DrawingDocument): EntitySpatialIndex {
  const map = doc.state.entities;
  let index = cache.get(map);
  if (!index) {
    index = new EntitySpatialIndex(map);
    cache.set(map, index);
  }
  return index;
}
