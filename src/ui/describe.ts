/** Human-readable descriptions of geometry for the drawing tree and properties panel. */
import type { Geometry } from '../engine/core/types';
import { dimensionValue, geometryArea, geometryLength, textLines } from '../engine/core/geometry';
import { formatArea, formatLength, formatNumber, type LengthUnit } from '../engine/core/units';
import { deg, dist, normAngle, type Vec2 } from '../engine/core/vec';

export const ENTITY_GLYPH: Record<string, string> = {
  point: '•',
  line: '╱',
  polyline: '⌁',
  circle: '◯',
  arc: '◜',
  text: 'T',
  hatch: '▨',
  dimension: '↔',
};

const pt = (p: Vec2) => `(${formatNumber(p.x, 2)}, ${formatNumber(p.y, 2)})`;

export function describeEntityShort(g: Geometry): string {
  switch (g.kind) {
    case 'point':
      return `Point ${pt({ x: g.x, y: g.y })}`;
    case 'line':
      return `Line ${pt(g.a)} → ${pt(g.b)}`;
    case 'polyline':
      return `${g.closed ? 'Closed' : 'Open'} polyline · ${g.vertices.length} vertices`;
    case 'circle':
      return `Circle r ${formatNumber(g.r, 2)} at ${pt(g.c)}`;
    case 'arc':
      return `Arc r ${formatNumber(g.r, 2)} at ${pt(g.c)}`;
    case 'text': {
      const lines = textLines(g.text);
      const label = lines[0].length > 18 ? `${lines[0].slice(0, 18)}…` : lines[0];
      return lines.length > 1 ? `MText "${label}" · ${lines.length} lines` : `Text "${label}"`;
    }
    case 'hatch':
      return `Hatch ${g.pattern} · ${g.boundary.length} boundary points`;
    case 'dimension':
      return `${g.mode === 'aligned' ? 'Aligned' : g.mode === 'horizontal' ? 'Horizontal' : 'Vertical'} dimension`;
  }
}

export function geometryRows(g: Geometry, unit: LengthUnit): { label: string; value: string }[] {
  const rows: { label: string; value: string }[] = [];
  switch (g.kind) {
    case 'point':
      rows.push({ label: 'X', value: formatLength(g.x, unit) }, { label: 'Y', value: formatLength(g.y, unit) });
      break;
    case 'line':
      rows.push(
        { label: 'Start', value: pt(g.a) },
        { label: 'End', value: pt(g.b) },
        { label: 'Length', value: formatLength(dist(g.a, g.b), unit) },
        {
          label: 'Angle',
          value: `${formatNumber(deg(normAngle(Math.atan2(g.b.y - g.a.y, g.b.x - g.a.x))), 3)}°`,
        },
      );
      break;
    case 'polyline':
      rows.push(
        { label: 'Closed', value: g.closed ? 'Yes' : 'No' },
        { label: 'Vertices', value: String(g.vertices.length) },
        { label: 'Length', value: formatLength(geometryLength(g), unit) },
      );
      if (g.closed) rows.push({ label: 'Area', value: formatArea(geometryArea(g), unit) });
      break;
    case 'circle':
      rows.push(
        { label: 'Center', value: pt(g.c) },
        { label: 'Radius', value: formatLength(g.r, unit) },
        { label: 'Diameter', value: formatLength(g.r * 2, unit) },
        { label: 'Circumference', value: formatLength(geometryLength(g), unit) },
        { label: 'Area', value: formatArea(geometryArea(g), unit) },
      );
      break;
    case 'arc':
      rows.push(
        { label: 'Center', value: pt(g.c) },
        { label: 'Radius', value: formatLength(g.r, unit) },
        { label: 'Start angle', value: `${formatNumber(deg(normAngle(g.start)), 3)}°` },
        { label: 'End angle', value: `${formatNumber(deg(normAngle(g.end)), 3)}°` },
        { label: 'Length', value: formatLength(geometryLength(g), unit) },
      );
      break;
    case 'text': {
      const lines = textLines(g.text);
      rows.push(
        { label: lines.length > 1 ? 'Text (multi-line)' : 'Text', value: g.text },
        { label: 'Position', value: pt(g.at) },
        { label: 'Height', value: formatLength(g.height, unit) },
        { label: 'Rotation', value: `${formatNumber(deg(g.rotation), 2)}°` },
      );
      if (lines.length > 1) rows.push({ label: 'Lines', value: String(lines.length) });
      break;
    }
    case 'hatch':
      rows.push(
        { label: 'Pattern', value: g.pattern },
        { label: 'Spacing', value: formatLength(g.spacing, unit) },
        { label: 'Angle', value: `${formatNumber(deg(normAngle(g.angle)), 2)}°` },
        { label: 'Boundary points', value: String(g.boundary.length) },
        { label: 'Area', value: formatArea(geometryArea(g), unit) },
        { label: 'Perimeter', value: formatLength(geometryLength(g), unit) },
      );
      break;
    case 'dimension':
      rows.push(
        { label: 'Mode', value: g.mode },
        { label: 'Measured length', value: formatLength(dimensionValue(g), unit) },
        { label: 'Point A', value: pt(g.a) },
        { label: 'Point B', value: pt(g.b) },
        { label: 'Offset', value: formatLength(g.offset, unit) },
        { label: 'Text height', value: formatLength(g.height, unit) },
      );
      break;
  }
  return rows;
}
