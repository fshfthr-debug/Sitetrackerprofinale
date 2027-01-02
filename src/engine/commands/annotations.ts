/** Annotation and reusable-content commands: MTEXT, DIMLINEAR, DIMALIGNED, HATCH, BLOCK, INSERT. */
import { dimensionValue, sampleGeometry } from '../core/geometry';
import { instantiateBlock } from '../core/blocks';
import { dist, rad, type Vec2 } from '../core/vec';
import type { HatchPattern } from '../core/types';
import type { CommandApi, CommandDef } from './types';

const HATCH_PATTERN_MAP: Record<string, HatchPattern> = {
  s: 'solid',
  solid: 'solid',
  l: 'line',
  line: 'line',
  a: 'ansi31',
  ansi31: 'ansi31',
  c: 'cross',
  cross: 'cross',
  g: 'grid',
  grid: 'grid',
};

async function runDimension(api: CommandApi, kind: 'linear' | 'aligned') {
  const p1 = await api.promptPoint('Specify first extension line origin:', { allowEnter: true });
  if (p1.kind !== 'point') return;
  const p2 = await api.promptPoint('Specify second extension line origin:', { allowEnter: true });
  if (p2.kind !== 'point') return;
  if (dist(p1.point, p2.point) < 1e-9) {
    api.log('Dimension points coincide.', 'warn');
    return;
  }
  const off = await api.promptNumber('Offset distance from the measured points (negative puts it on the other side):', {
    default: 1,
  });
  if (off.kind !== 'number') return;
  const h = await api.promptNumber('Text height:', { default: 2.5, min: 1e-6 });
  if (h.kind !== 'number') return;
  let mode: 'aligned' | 'horizontal' | 'vertical';
  if (kind === 'aligned') {
    mode = 'aligned';
  } else {
    mode = Math.abs(p2.point.x - p1.point.x) >= Math.abs(p2.point.y - p1.point.y) ? 'horizontal' : 'vertical';
  }
  if (Math.abs(off.value) < 1e-9) {
    api.log('The dimension line would sit on the measured points. Use a non-zero offset.', 'warn');
    return;
  }
  const geom = { kind: 'dimension' as const, a: p1.point, b: p2.point, offset: off.value, mode, height: h.value };
  api.doc.addEntity(geom);
  api.log(
    `Dimension created: ${mode} ${dimensionValue(geom)} ${api.doc.state.units} (offset ${off.value}, text height ${h.value}).`,
  );
}

export const ANNOTATION_COMMANDS: CommandDef[] = [
  {
    name: 'MTEXT',
    title: 'Multiline text',
    aliases: ['MT'],
    group: 'draw',
    description: 'Place multiline text. Enter an empty line to finish.',
    async run(api) {
      const p = await api.promptPoint('Specify insertion point:', { allowEnter: true });
      if (p.kind !== 'point') return;
      const h = await api.promptNumber('Specify text height:', { min: 1e-6, default: 2.5 });
      if (h.kind !== 'number') return;
      const lines: string[] = [];
      while (true) {
        const line = await api.promptString(`Enter text line ${lines.length + 1} (empty line to finish):`);
        if (!line.trim()) break;
        lines.push(line.trim());
        if (lines.length >= 50) break;
      }
      if (!lines.length) {
        api.log('No text entered.', 'warn');
        return;
      }
      api.doc.addEntity({ kind: 'text', at: p.point, text: lines.join('\n'), height: h.value, rotation: 0 });
      api.log(`MText created (${lines.length} line${lines.length === 1 ? '' : 's'}).`);
    },
  },
  {
    name: 'DIMLINEAR',
    title: 'Linear dimension',
    aliases: ['DIM'],
    group: 'draw',
    description: 'Horizontal or vertical dimension between two points (auto direction, offset, text height).',
    async run(api) {
      await runDimension(api, 'linear');
    },
  },
  {
    name: 'DIMALIGNED',
    title: 'Aligned dimension',
    aliases: ['DIMALI'],
    group: 'draw',
    description: 'Aligned dimension parallel to the line between two points.',
    async run(api) {
      await runDimension(api, 'aligned');
    },
  },
  {
    name: 'HATCH',
    title: 'Hatch',
    aliases: ['BHATCH'],
    group: 'draw',
    description: 'Fill a closed polyline or circle with a pattern (solid, line, ANSI31, cross, grid).',
    async run(api) {
      const pick = await api.promptEntity('Select a closed polyline or circle to hatch:', {
        filter: (e) => (e.geometry.kind === 'polyline' && e.geometry.closed && e.geometry.vertices.length >= 3) || e.geometry.kind === 'circle',
      });
      if (pick.kind !== 'entity') return;
      const g = pick.entity.geometry;
      const boundary: Vec2[] =
        g.kind === 'circle'
          ? sampleGeometry(g, 128).slice(0, -1)
          : g.kind === 'polyline'
            ? g.vertices.slice()
            : [];
      if (boundary.length < 3) {
        api.log('The selected boundary cannot be hatched.', 'warn');
        return;
      }
      const patRaw = await api.promptString('Pattern [Solid/Line/ANSI31/Cross/Grid] (default Solid):', {
        default: 'Solid',
      });
      const pattern = HATCH_PATTERN_MAP[patRaw.trim().toLowerCase()] ?? null;
      if (!pattern) {
        api.log(`Unknown hatch pattern "${patRaw}". Use Solid, Line, ANSI31, Cross or Grid.`, 'warn');
        return;
      }
      let spacing = 1;
      let angle = 0;
      if (pattern !== 'solid') {
        const sp = await api.promptNumber('Pattern spacing (drawing units):', { default: 1, min: 1e-9 });
        if (sp.kind !== 'number') return;
        spacing = sp.value;
        const ang = await api.promptNumber('Pattern angle (degrees):', { default: 0 });
        if (ang.kind !== 'number') return;
        angle = rad(ang.value);
      }
      api.doc.addEntity({ kind: 'hatch', boundary, pattern, angle, spacing });
      api.log(`Hatch created (${pattern}, ${boundary.length} boundary points).`);
    },
  },
  {
    name: 'BLOCK',
    title: 'Define block',
    aliases: ['B'],
    group: 'draw',
    description: 'Define a named block from selected objects. The objects become an inserted copy of the block.',
    async run(api) {
      const name = (await api.promptString('Block name:')).trim();
      if (!name) {
        api.log('A block name is required.', 'warn');
        return;
      }
      const base = await api.promptPoint('Specify block base point:', { allowEnter: true });
      if (base.kind !== 'point') return;
      const selected = await api.promptSelection('Select objects for the block:', (e) => !api.doc.isEntityLocked(e));
      if (!selected.length) {
        api.log('No objects selected; block not defined.', 'warn');
        return;
      }
      const def = api.doc.defineBlock(
        name,
        base.point,
        selected.map((e) => ({ geometry: e.geometry, layerId: e.layerId, color: e.color })),
      );
      // Replace the selected objects with a block insert at the same place.
      api.doc.removeEntities(selected.map((e) => e.id));
      const items = instantiateBlock(def, base.point, 0, 1);
      for (const item of items) {
        api.doc.addEntity(item.geometry, {
          layerId: item.layerId && api.doc.state.layers.has(item.layerId) ? item.layerId : undefined,
          color: item.color ?? null,
          properties: { blockName: def.name, blockId: def.id },
        });
      }
      api.log(`Block "${def.name}" defined from ${selected.length} object(s) and inserted (${items.length} object(s)).`);
    },
  },
  {
    name: 'INSERT',
    title: 'Insert block',
    aliases: ['I'],
    group: 'draw',
    description: 'Insert a named block at a point with scale and rotation.',
    async run(api) {
      const blocks = api.doc.orderedBlocks();
      if (!blocks.length) {
        api.log('No blocks are defined. Use BLOCK to define one first.', 'warn');
        return;
      }
      const names = blocks.map((b) => b.name).join(', ');
      const name = await api.promptString(`Block name [${names}]:`, { default: blocks[0].name });
      const def = api.doc.getBlockByName(name);
      if (!def) {
        api.log(`Block "${name}" was not found.`, 'warn');
        return;
      }
      const at = await api.promptPoint('Specify insertion point:', { allowEnter: true });
      if (at.kind !== 'point') return;
      const sc = await api.promptNumber('Scale factor:', { default: 1, min: 1e-9 });
      if (sc.kind !== 'number') return;
      const rot = await api.promptNumber('Rotation angle (degrees):', { default: 0 });
      if (rot.kind !== 'number') return;
      const items = instantiateBlock(def, at.point, rad(rot.value), sc.value);
      for (const item of items) {
        api.doc.addEntity(item.geometry, {
          layerId: item.layerId && api.doc.state.layers.has(item.layerId) ? item.layerId : undefined,
          color: item.color ?? null,
          properties: { blockName: def.name, blockId: def.id },
        });
      }
      api.log(`Block "${def.name}" inserted at (${at.point.x}, ${at.point.y}), scale ${sc.value}, rotation ${rot.value}° (${items.length} object(s)).`);
    },
  },
];
