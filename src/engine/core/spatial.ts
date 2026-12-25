/**
 * Uniform-grid spatial index for bounding-box queries.
 * Pure data structure (no DOM). Used by GIS feature queries so that
 * lookups do not scan every feature.
 */

export interface IndexItem {
  id: string;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

const MAX_CELLS_PER_ITEM = 4096;

export class SpatialGridIndex {
  private cells = new Map<string, string[]>();
  private items = new Map<string, IndexItem>();
  private overflow: string[] = [];

  constructor(private cellSize: number) {
    if (!(cellSize > 0) || !Number.isFinite(cellSize)) {
      throw new Error('Spatial index cell size must be a positive finite number.');
    }
  }

  get size(): number {
    return this.items.size;
  }

  private key(cx: number, cy: number): string {
    return `${cx}:${cy}`;
  }

  insert(item: IndexItem): void {
    if (![item.minX, item.minY, item.maxX, item.maxY].every(Number.isFinite)) return;
    const minX = Math.min(item.minX, item.maxX);
    const maxX = Math.max(item.minX, item.maxX);
    const minY = Math.min(item.minY, item.maxY);
    const maxY = Math.max(item.minY, item.maxY);
    const norm: IndexItem = { id: item.id, minX, minY, maxX, maxY };
    if (this.items.has(item.id)) this.remove(item.id);
    this.items.set(item.id, norm);

    const cs = this.cellSize;
    const cx0 = Math.floor(minX / cs);
    const cx1 = Math.floor(maxX / cs);
    const cy0 = Math.floor(minY / cs);
    const cy1 = Math.floor(maxY / cs);
    if ((cx1 - cx0 + 1) * (cy1 - cy0 + 1) > MAX_CELLS_PER_ITEM) {
      this.overflow.push(item.id);
      return;
    }
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cy = cy0; cy <= cy1; cy++) {
        const k = this.key(cx, cy);
        const bucket = this.cells.get(k);
        if (bucket) bucket.push(item.id);
        else this.cells.set(k, [item.id]);
      }
    }
  }

  remove(id: string): void {
    const item = this.items.get(id);
    if (!item) return;
    this.items.delete(id);
    this.overflow = this.overflow.filter((x) => x !== id);
    const cs = this.cellSize;
    const cx0 = Math.floor(item.minX / cs);
    const cx1 = Math.floor(item.maxX / cs);
    const cy0 = Math.floor(item.minY / cs);
    const cy1 = Math.floor(item.maxY / cs);
    if ((cx1 - cx0 + 1) * (cy1 - cy0 + 1) > MAX_CELLS_PER_ITEM) return;
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cy = cy0; cy <= cy1; cy++) {
        const k = this.key(cx, cy);
        const bucket = this.cells.get(k);
        if (!bucket) continue;
        const next = bucket.filter((x) => x !== id);
        if (next.length) this.cells.set(k, next);
        else this.cells.delete(k);
      }
    }
  }

  /** Ids of indexed items whose bounding box overlaps the query box (insertion order not guaranteed). */
  query(minX: number, minY: number, maxX: number, maxY: number): string[] {
    const qMinX = Math.min(minX, maxX);
    const qMaxX = Math.max(minX, maxX);
    const qMinY = Math.min(minY, maxY);
    const qMaxY = Math.max(minY, maxY);
    if (![qMinX, qMinY, qMaxX, qMaxY].every(Number.isFinite)) return [];
    const seen = new Set<string>(this.overflow);
    const cs = this.cellSize;
    const cx0 = Math.floor(qMinX / cs);
    const cx1 = Math.floor(qMaxX / cs);
    const cy0 = Math.floor(qMinY / cs);
    const cy1 = Math.floor(qMaxY / cs);
    if ((cx1 - cx0 + 1) * (cy1 - cy0 + 1) > 100000) {
      // Query covers a very large area: fall back to a full scan.
      for (const item of this.items.values()) {
        if (item.maxX >= qMinX && item.minX <= qMaxX && item.maxY >= qMinY && item.minY <= qMaxY) {
          seen.add(item.id);
        }
      }
      return Array.from(seen);
    }
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cy = cy0; cy <= cy1; cy++) {
        const bucket = this.cells.get(this.key(cx, cy));
        if (!bucket) continue;
        for (const id of bucket) {
          if (seen.has(id)) continue;
          const item = this.items.get(id);
          if (!item) continue;
          if (item.maxX >= qMinX && item.minX <= qMaxX && item.maxY >= qMinY && item.minY <= qMaxY) {
            seen.add(id);
          }
        }
      }
    }
    return Array.from(seen);
  }

  clear(): void {
    this.cells.clear();
    this.items.clear();
    this.overflow = [];
  }
}
