/** Modify commands: MOVE, COPY, ROTATE, SCALE, MIRROR, OFFSET, TRIM, EXTEND, FILLET, CHAMFER, ERASE, EXPLODE, JOIN, STRETCH, ARRAY. */
import type { Entity, LineGeometry } from '../core/types';
import {
  arrayGeometry,
  chamferLines,
  explodeGeometry,
  extendGeometry,
  filletLines,
  joinLines,
  offsetToward,
  stretchGeometry,
  trimGeometry,
} from '../core/modify';
import { mirrorGeometry, rotateGeometry, scaleGeometry, translateGeometry } from '../core/transform';
import { angleOf, deg, dist, rad, sub, type Vec2 } from '../core/vec';
import { selectInRect } from '../core/selection';
import type { CommandApi, CommandDef } from './types';

async function getEditableSelection(api: CommandApi, message: string): Promise<Entity[] | null> {
  const sel = await api.promptSelection(message);
  if (!sel.length) {
    api.log('No objects selected.', 'warn');
    return null;
  }
  const editable = sel.filter((e) => !api.doc.isEntityLocked(e));
  if (editable.length < sel.length) {
    api.log(`${sel.length - editable.length} object(s) on locked layers were skipped.`, 'warn');
  }
  if (!editable.length) {
    api.log('All selected objects are on locked layers.', 'warn');
    return null;
  }
  return editable;
}

async function promptBaseAndDestination(api: CommandApi): Promise<{ base: Vec2; delta: Vec2 } | null> {
  const base = await api.promptPoint('Specify base point:', { allowEnter: true });
  if (base.kind !== 'point') return null;
  const dest = await api.promptPoint('Specify second point:', {
    base: base.point,
    rubber: { kind: 'line', from: base.point },
    allowEnter: true,
  });
  if (dest.kind !== 'point') return null;
  return { base: base.point, delta: sub(dest.point, base.point) };
}

export const MODIFY_COMMANDS: CommandDef[] = [
  {
    name: 'MOVE',
    title: 'Move',
    aliases: ['M'],
    group: 'modify',
    description: 'Move selected objects.',
    async run(api) {
      const sel = await getEditableSelection(api, 'Select objects to move:');
      if (!sel) return;
      const v = await promptBaseAndDestination(api);
      if (!v) return;
      for (const e of sel) {
        api.doc.updateEntity(e.id, { geometry: translateGeometry(e.geometry, v.delta) });
      }
      api.log(`Moved ${sel.length} object(s).`);
    },
  },
  {
    name: 'COPY',
    title: 'Copy',
    aliases: ['CO', 'CP'],
    group: 'modify',
    description: 'Copy selected objects to one or more positions.',
    async run(api) {
      const sel = await getEditableSelection(api, 'Select objects to copy:');
      if (!sel) return;
      const base = await api.promptPoint('Specify base point:', { allowEnter: true });
      if (base.kind !== 'point') return;
      let count = 0;
      while (true) {
        const dest = await api.promptPoint('Specify destination point (Enter to finish):', {
          base: base.point,
          rubber: { kind: 'line', from: base.point },
          allowEnter: true,
        });
        if (dest.kind !== 'point') break;
        const delta = sub(dest.point, base.point);
        for (const e of sel) {
          api.doc.addEntity(translateGeometry(e.geometry, delta), {
            layerId: e.layerId,
            color: e.color,
            properties: { ...e.properties },
          });
        }
        count++;
      }
      api.log(count ? `Created ${count * sel.length} copy/copies.` : 'No copies created.', count ? 'info' : 'warn');
    },
  },
  {
    name: 'ROTATE',
    title: 'Rotate',
    aliases: ['RO'],
    group: 'modify',
    description: 'Rotate selected objects around a base point.',
    async run(api) {
      const sel = await getEditableSelection(api, 'Select objects to rotate:');
      if (!sel) return;
      const base = await api.promptPoint('Specify base point:', { allowEnter: true });
      if (base.kind !== 'point') return;
      const r = await api.promptPoint('Specify rotation angle in degrees (or pick a point):', {
        base: base.point,
        rubber: { kind: 'line', from: base.point },
        acceptNumber: true,
        allowEnter: true,
      });
      let angle = 0;
      if (r.kind === 'number') angle = rad(r.value);
      else if (r.kind === 'point') angle = angleOf(sub(r.point, base.point));
      else return;
      for (const e of sel) {
        api.doc.updateEntity(e.id, { geometry: rotateGeometry(e.geometry, base.point, angle) });
      }
      api.log(`Rotated ${sel.length} object(s) by ${deg(angle).toFixed(3)} degrees.`);
    },
  },
  {
    name: 'SCALE',
    title: 'Scale',
    aliases: ['SC'],
    group: 'modify',
    description: 'Scale selected objects around a base point.',
    async run(api) {
      const sel = await getEditableSelection(api, 'Select objects to scale:');
      if (!sel) return;
      const base = await api.promptPoint('Specify base point:', { allowEnter: true });
      if (base.kind !== 'point') return;
      const r = await api.promptPoint('Specify scale factor (> 0) or pick a reference point:', {
        base: base.point,
        rubber: { kind: 'line', from: base.point },
        acceptNumber: true,
        allowEnter: true,
      });
      let factor = 0;
      if (r.kind === 'number') factor = r.value;
      else if (r.kind === 'point') factor = dist(base.point, r.point);
      else return;
      if (!(factor > 1e-9)) {
        api.log('Scale factor must be positive.', 'warn');
        return;
      }
      for (const e of sel) {
        api.doc.updateEntity(e.id, { geometry: scaleGeometry(e.geometry, base.point, factor) });
      }
      api.log(`Scaled ${sel.length} object(s) by factor ${factor}.`);
    },
  },
  {
    name: 'MIRROR',
    title: 'Mirror',
    aliases: ['MI'],
    group: 'modify',
    description: 'Create mirrored copies of selected objects across an axis.',
    async run(api) {
      const sel = await getEditableSelection(api, 'Select objects to mirror:');
      if (!sel) return;
      const p1 = await api.promptPoint('Specify first point of mirror line:', { allowEnter: true });
      if (p1.kind !== 'point') return;
      const p2 = await api.promptPoint('Specify second point of mirror line:', {
        base: p1.point,
        rubber: { kind: 'line', from: p1.point },
        allowEnter: true,
      });
      if (p2.kind !== 'point') return;
      if (dist(p1.point, p2.point) < 1e-9) {
        api.log('Mirror line has zero length.', 'warn');
        return;
      }
      for (const e of sel) {
        api.doc.addEntity(mirrorGeometry(e.geometry, p1.point, p2.point), {
          layerId: e.layerId,
          color: e.color,
          properties: { ...e.properties },
        });
      }
      api.log(`Created ${sel.length} mirrored copy/copies (source objects kept).`);
    },
  },
  {
    name: 'OFFSET',
    title: 'Offset',
    aliases: ['O'],
    group: 'modify',
    description: 'Create a parallel copy of a line, polyline, circle or arc.',
    async run(api) {
      const dRes = await api.promptNumber('Specify offset distance:', { min: 1e-9, default: 1 });
      if (dRes.kind !== 'number') return;
      const distance = dRes.value;
      let created = 0;
      while (true) {
        const pick = await api.promptEntity('Select object to offset (Enter to finish):');
        if (pick.kind === 'enter') break;
        const target = pick.entity;
        if (api.doc.isEntityLocked(target)) {
          api.log('Object is on a locked layer.', 'warn');
          continue;
        }
        const side = await api.promptPoint('Specify point on the side to offset:', { allowEnter: true });
        if (side.kind !== 'point') break;
        const geom = offsetToward(target.geometry, distance, side.point);
        if (!geom) {
          api.log('Offset not possible for this object (radius too small or unsupported type).', 'warn');
          continue;
        }
        api.doc.addEntity(geom, { layerId: target.layerId, color: target.color });
        created++;
        api.log(`Offset created at distance ${distance}.`);
      }
      api.log(`OFFSET finished: ${created} object(s) created.`);
    },
  },
  {
    name: 'TRIM',
    title: 'Trim',
    aliases: ['TR'],
    group: 'modify',
    description: 'Trim objects at cutting edges. Pick the part to remove.',
    async run(api) {
      const edges = await api.promptSelection('Select cutting edges (Enter for all objects):');
      let count = 0;
      while (true) {
        const pick = await api.promptEntity('Select object to trim at the part to remove (Enter to finish):');
        if (pick.kind === 'enter') break;
        const target = pick.entity;
        if (api.doc.isEntityLocked(target)) {
          api.log('Object is on a locked layer.', 'warn');
          continue;
        }
        const cutters = (edges.length ? edges : api.doc.entityList().filter((e) => api.doc.isEntityVisible(e)))
          .filter((e) => e.id !== target.id && e.geometry.kind !== 'point' && e.geometry.kind !== 'text')
          .map((e) => e.geometry);
        const pieces = trimGeometry(target.geometry, cutters, pick.point);
        if (!pieces.length) {
          api.log('No trim intersection found for that object. Nothing trimmed.', 'warn');
          continue;
        }
        api.doc.removeEntities([target.id]);
        for (const g of pieces) {
          api.doc.addEntity(g, { layerId: target.layerId, color: target.color });
        }
        count++;
        api.log(`Trimmed: ${pieces.length} piece(s) remain.`);
      }
      api.log(`TRIM finished: ${count} object(s) trimmed.`);
    },
  },
  {
    name: 'EXTEND',
    title: 'Extend',
    aliases: ['EX'],
    group: 'modify',
    description: 'Extend objects to the nearest boundary edge.',
    async run(api) {
      const edges = await api.promptSelection('Select boundary edges (Enter for all objects):');
      let count = 0;
      while (true) {
        const pick = await api.promptEntity('Select object to extend near the end to extend (Enter to finish):');
        if (pick.kind === 'enter') break;
        const target = pick.entity;
        if (api.doc.isEntityLocked(target)) {
          api.log('Object is on a locked layer.', 'warn');
          continue;
        }
        const cutters = (edges.length ? edges : api.doc.entityList().filter((e) => api.doc.isEntityVisible(e)))
          .filter((e) => e.id !== target.id && e.geometry.kind !== 'point' && e.geometry.kind !== 'text')
          .map((e) => e.geometry);
        const extended = extendGeometry(target.geometry, cutters, pick.point);
        if (!extended) {
          api.log('No boundary found to extend to (or the object cannot be extended).', 'warn');
          continue;
        }
        api.doc.updateEntity(target.id, { geometry: extended });
        count++;
        api.log('Object extended.');
      }
      api.log(`EXTEND finished: ${count} object(s) extended.`);
    },
  },
  {
    name: 'FILLET',
    title: 'Fillet',
    aliases: ['F'],
    group: 'modify',
    description: 'Round the corner between two lines with an arc.',
    async run(api) {
      const rRes = await api.promptNumber('Specify fillet radius:', { min: 1e-9, default: api.getLastFilletRadius() || undefined });
      if (rRes.kind !== 'number' || !(rRes.value > 0)) {
        api.log('Fillet radius must be positive.', 'warn');
        return;
      }
      api.setLastFilletRadius(rRes.value);
      const pick1 = await api.promptEntity('Select first line:', {
        filter: (e) => e.geometry.kind === 'line' && !api.doc.isEntityLocked(e),
      });
      if (pick1.kind !== 'entity') return;
      const pick2 = await api.promptEntity('Select second line:', {
        filter: (e) => e.geometry.kind === 'line' && e.id !== pick1.entity.id && !api.doc.isEntityLocked(e),
      });
      if (pick2.kind !== 'entity') return;
      const res = filletLines(
        pick1.entity.geometry as LineGeometry,
        pick1.point,
        pick2.entity.geometry as LineGeometry,
        pick2.point,
        rRes.value,
      );
      if (!res.ok) {
        api.log(res.error, 'error');
        return;
      }
      api.doc.updateEntity(pick1.entity.id, { geometry: res.a });
      api.doc.updateEntity(pick2.entity.id, { geometry: res.b });
      if (res.arc) api.doc.addEntity(res.arc, { layerId: pick1.entity.layerId, color: pick1.entity.color });
      api.log(`Fillet applied with radius ${rRes.value}.`);
    },
  },
  {
    name: 'CHAMFER',
    title: 'Chamfer',
    aliases: ['CHA'],
    group: 'modify',
    description: 'Bevel the corner between two lines.',
    async run(api) {
      const d1 = await api.promptNumber('Specify first chamfer distance:', { min: 0, default: api.getLastChamfer() || 1 });
      if (d1.kind !== 'number') return;
      const d2 = await api.promptNumber('Specify second chamfer distance:', { min: 0, default: d1.value });
      if (d2.kind !== 'number') return;
      api.setLastChamfer(d1.value);
      const pick1 = await api.promptEntity('Select first line:', {
        filter: (e) => e.geometry.kind === 'line' && !api.doc.isEntityLocked(e),
      });
      if (pick1.kind !== 'entity') return;
      const pick2 = await api.promptEntity('Select second line:', {
        filter: (e) => e.geometry.kind === 'line' && e.id !== pick1.entity.id && !api.doc.isEntityLocked(e),
      });
      if (pick2.kind !== 'entity') return;
      const res = chamferLines(
        pick1.entity.geometry as LineGeometry,
        pick1.point,
        pick2.entity.geometry as LineGeometry,
        pick2.point,
        d1.value,
        d2.value,
      );
      if (!res.ok) {
        api.log(res.error, 'error');
        return;
      }
      api.doc.updateEntity(pick1.entity.id, { geometry: res.a });
      api.doc.updateEntity(pick2.entity.id, { geometry: res.b });
      if (res.connector) api.doc.addEntity(res.connector, { layerId: pick1.entity.layerId, color: pick1.entity.color });
      api.log(`Chamfer applied with distances ${d1.value} and ${d2.value}.`);
    },
  },
  {
    name: 'ERASE',
    title: 'Erase',
    aliases: ['E', 'DELETE'],
    group: 'modify',
    description: 'Erase selected objects.',
    async run(api) {
      const sel = await getEditableSelection(api, 'Select objects to erase:');
      if (!sel) return;
      const removed = api.doc.removeEntities(sel.map((e) => e.id));
      api.log(`Erased ${removed} object(s).`);
    },
  },
  {
    name: 'EXPLODE',
    title: 'Explode',
    aliases: ['X'],
    group: 'modify',
    description: 'Explode polylines into line segments.',
    async run(api) {
      const sel = await getEditableSelection(api, 'Select objects to explode:');
      if (!sel) return;
      let exploded = 0;
      let skipped = 0;
      for (const e of sel) {
        const parts = explodeGeometry(e.geometry);
        if (!parts || !parts.length) {
          skipped++;
          continue;
        }
        api.doc.removeEntities([e.id]);
        for (const g of parts) api.doc.addEntity(g, { layerId: e.layerId, color: e.color });
        exploded++;
      }
      api.log(`Exploded ${exploded} object(s)${skipped ? `; ${skipped} object(s) cannot be exploded` : ''}.`, exploded ? 'info' : 'warn');
    },
  },
  {
    name: 'JOIN',
    title: 'Join',
    aliases: ['J'],
    group: 'modify',
    description: 'Join connected lines into polylines.',
    async run(api) {
      const sel = await getEditableSelection(api, 'Select lines to join:');
      if (!sel) return;
      const lines = sel.filter((e) => e.geometry.kind === 'line');
      if (lines.length < 2) {
        api.log('Select at least two lines to join.', 'warn');
        return;
      }
      const res = joinLines(lines.map((e) => e.geometry as LineGeometry));
      if (!res.joined) {
        api.log('No connected lines were found. Nothing joined.', 'warn');
        return;
      }
      const layerId = lines[0].layerId;
      const color = lines[0].color;
      api.doc.removeEntities(lines.map((e) => e.id));
      for (const g of res.geometries) api.doc.addEntity(g, { layerId, color });
      api.log(`JOIN finished: ${res.geometries.length} object(s) created from ${lines.length} line(s).`);
    },
  },
  {
    name: 'STRETCH',
    title: 'Stretch',
    aliases: ['S'],
    group: 'modify',
    description: 'Move vertices inside a crossing window.',
    async run(api) {
      const c1 = await api.promptPoint('Specify first corner of crossing window:', { allowEnter: true });
      if (c1.kind !== 'point') return;
      const c2 = await api.promptPoint('Specify opposite corner:', {
        base: c1.point,
        rubber: { kind: 'rect', from: c1.point },
        allowEnter: true,
      });
      if (c2.kind !== 'point') return;
      const s = api.doc;
      const list = s.entityList().filter((e) => s.isEntityVisible(e) && !s.isEntityLocked(e));
      const inside = selectInRect(list, c1.point, c2.point, 'crossing');
      if (!inside.length) {
        api.log('Nothing found in the crossing window.', 'warn');
        return;
      }
      const v = await promptBaseAndDestination(api);
      if (!v) return;
      const rect = {
        minX: Math.min(c1.point.x, c2.point.x),
        minY: Math.min(c1.point.y, c2.point.y),
        maxX: Math.max(c1.point.x, c2.point.x),
        maxY: Math.max(c1.point.y, c2.point.y),
      };
      let changed = 0;
      for (const e of inside) {
        const g = stretchGeometry(e.geometry, rect, v.delta);
        if (g) {
          api.doc.updateEntity(e.id, { geometry: g });
          changed++;
        }
      }
      api.log(`Stretched ${changed} object(s).`);
    },
  },
  {
    name: 'ARRAY',
    title: 'Rectangular Array',
    aliases: ['AR', 'ARRAYRECT'],
    group: 'modify',
    description: 'Create a rectangular array of copies.',
    async run(api) {
      const sel = await getEditableSelection(api, 'Select objects to array:');
      if (!sel) return;
      const rows = await api.promptNumber('Number of rows:', { min: 1, max: 500, default: 2 });
      if (rows.kind !== 'number') return;
      const cols = await api.promptNumber('Number of columns:', { min: 1, max: 500, default: 3 });
      if (cols.kind !== 'number') return;
      const rowSpacing = await api.promptNumber('Row spacing (Y offset per row):', { default: 10 });
      if (rowSpacing.kind !== 'number') return;
      const colSpacing = await api.promptNumber('Column spacing (X offset per column):', { default: 10 });
      if (colSpacing.kind !== 'number') return;
      if (rows.value * cols.value > 5000) {
        api.log('Array is too large (maximum 5000 objects).', 'error');
        return;
      }
      let created = 0;
      for (const e of sel) {
        const res = arrayGeometry(
          e.geometry,
          rows.value,
          cols.value,
          { x: 0, y: rowSpacing.value },
          { x: colSpacing.value, y: 0 },
        );
        if ('error' in res) {
          api.log(res.error, 'error');
          return;
        }
        for (const g of res.geometries) {
          api.doc.addEntity(g, { layerId: e.layerId, color: e.color });
          created++;
        }
      }
      api.log(`Array created: ${created} new object(s).`);
    },
  },
];
