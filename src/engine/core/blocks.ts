/** Block library: named geometry definitions that can be inserted repeatedly. */
import { newId } from './ids';
import { validateGeometry } from './geometry';
import { rotateGeometry, scaleGeometry, translateGeometry } from './transform';
import type { Geometry } from './types';
import type { Vec2 } from './vec';

export interface BlockEntityDef {
  geometry: Geometry;
  layerId?: string;
  color?: string | null;
}

export interface BlockDef {
  id: string;
  name: string;
  /** Base point in drawing coordinates; geometry is stored in drawing coordinates too. */
  base: Vec2;
  entities: BlockEntityDef[];
}

function cloneGeometry(g: Geometry): Geometry {
  return JSON.parse(JSON.stringify(g)) as Geometry;
}

export function cloneBlock(b: BlockDef): BlockDef {
  return {
    id: b.id,
    name: b.name,
    base: { x: b.base.x, y: b.base.y },
    entities: b.entities.map((e) => ({
      geometry: cloneGeometry(e.geometry),
      ...(e.layerId !== undefined ? { layerId: e.layerId } : {}),
      ...(e.color !== undefined ? { color: e.color } : {}),
    })),
  };
}

export function createBlock(name: string, base: Vec2, entities: BlockEntityDef[]): BlockDef {
  return {
    id: newId('block'),
    name: name.trim(),
    base: { x: base.x, y: base.y },
    entities: entities.map((e) => ({ ...e, geometry: cloneGeometry(e.geometry) })),
  };
}

/** Insert a block: move base to the insertion point, apply scale, then rotation. */
export function instantiateBlock(def: BlockDef, at: Vec2, rotation: number, scale: number): BlockEntityDef[] {
  const back: Vec2 = { x: -def.base.x, y: -def.base.y };
  return def.entities.map((e) => {
    let g = translateGeometry(e.geometry, back);
    if (scale !== 1) g = scaleGeometry(g, { x: 0, y: 0 }, scale);
    if (rotation) g = rotateGeometry(g, { x: 0, y: 0 }, rotation);
    g = translateGeometry(g, at);
    return { ...e, geometry: g };
  });
}

/** Sanitize block definitions loaded from a native file. Bad entries are skipped with a warning. */
export function sanitizeBlocks(raw: unknown, warnings: string[]): BlockDef[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    warnings.push('Blocks field was invalid and was ignored.');
    return [];
  }
  const out: BlockDef[] = [];
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') {
      warnings.push('Skipped an invalid block entry.');
      continue;
    }
    const b = item as Partial<BlockDef>;
    const name = typeof b.name === 'string' ? b.name.trim() : '';
    if (!name) {
      warnings.push('Skipped a block without a name.');
      continue;
    }
    if (typeof b.id !== 'string' || !b.id) {
      warnings.push(`Skipped block "${name}" without an id.`);
      continue;
    }
    if (ids.has(b.id) || names.has(name.toLowerCase())) {
      warnings.push(`Skipped duplicate block "${name}".`);
      continue;
    }
    const base = b.base && Number.isFinite(b.base.x) && Number.isFinite(b.base.y) ? { x: b.base.x, y: b.base.y } : null;
    if (!base) {
      warnings.push(`Skipped block "${name}" with an invalid base point.`);
      continue;
    }
    if (!Array.isArray(b.entities)) {
      warnings.push(`Skipped block "${name}" with no entity list.`);
      continue;
    }
    const entities: BlockEntityDef[] = [];
    let bad = 0;
    for (const rawE of b.entities) {
      const e = rawE as Partial<BlockEntityDef> | null;
      if (!e || !e.geometry) {
        bad++;
        continue;
      }
      const issues = validateGeometry(e.geometry as never);
      if (issues.length) {
        bad++;
        continue;
      }
      entities.push({
        geometry: e.geometry,
        ...(typeof e.layerId === 'string' ? { layerId: e.layerId } : {}),
        ...(e.color === null || typeof e.color === 'string' ? { color: e.color } : {}),
      });
    }
    if (bad) warnings.push(`Block "${name}": skipped ${bad} invalid entr${bad === 1 ? 'y' : 'ies'}.`);
    ids.add(b.id);
    names.add(name.toLowerCase());
    out.push({ id: b.id, name, base, entities });
  }
  return out;
}
