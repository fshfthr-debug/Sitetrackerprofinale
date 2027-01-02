/** SVG export of a drawing (curves are sampled; arcs remain visually exact within sampling). */
import type { DrawingDocument } from './document';
import {
  EMPTY_BBOX,
  dimensionParts,
  hatchLines,
  sampleGeometry,
  textLineHeight,
  textLines,
} from './geometry';
import { formatNumber, type LengthUnit } from './units';
import type { Entity, Geometry, Layer, LineType } from './types';

const DASH: Record<LineType, string> = {
  continuous: '',
  dashed: '8 4',
  dotted: '1.5 3',
  dashdot: '8 3 1.5 3',
};

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function exportSVG(doc: DrawingDocument): string {
  let b = doc.extent();
  if (!Number.isFinite(b.minX)) b = { ...EMPTY_BBOX, minX: -100, minY: -60, maxX: 100, maxY: 60 };
  const w = Math.max(b.maxX - b.minX, 1e-6);
  const h = Math.max(b.maxY - b.minY, 1e-6);
  const pad = Math.max(w, h) * 0.05;
  const vw = w + pad * 2;
  const vh = h + pad * 2;
  const sx = (x: number) => x - b.minX + pad;
  const sy = (y: number) => b.maxY - y + pad;

  const parts: string[] = [];
  parts.push(`<?xml version="1.0" encoding="UTF-8"?>`);
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${formatNumber(vw, 4)} ${formatNumber(vh, 4)}" width="${formatNumber(vw, 2)}" height="${formatNumber(vh, 2)}"${doc.state.crs ? ` data-crs="${escapeXml(doc.state.crs)}"` : ''}>`,
  );
  parts.push(`<title>${escapeXml(doc.state.name)}</title>`);
  parts.push(
    `<rect x="0" y="0" width="${formatNumber(vw, 4)}" height="${formatNumber(vh, 4)}" fill="#06262a"/>`,
  );

  const groups = new Map<string, Entity[]>();
  for (const e of doc.state.entities.values()) {
    if (!doc.isEntityVisible(e)) continue;
    const arr = groups.get(e.layerId) ?? [];
    arr.push(e);
    groups.set(e.layerId, arr);
  }

  const unitScale = Math.max(w, h) / 1000;

  for (const layer of doc.orderedLayers()) {
    const list = groups.get(layer.id);
    if (!list || !list.length) continue;
    const strokeW = Math.max(layer.lineWeight * 2.2, 0.6) * unitScale;
    parts.push(
      `<g id="layer-${escapeXml(layer.id)}" data-layer="${escapeXml(layer.name)}" fill="none" stroke-linecap="round" stroke-linejoin="round" opacity="${formatNumber(1 - layer.transparency, 3)}">`,
    );
    for (const e of list) {
      const color = e.color ?? layer.color;
      const dash = DASH[layer.lineType];
      const dashAttr = dash ? ` stroke-dasharray="${dash}"` : '';
      parts.push(renderEntity(e.geometry, color, strokeW, dashAttr, sx, sy, unitScale, doc.state.units));
    }
    parts.push('</g>');
  }
  parts.push('</svg>');
  return parts.join('\n');
}

function renderEntity(
  g: Geometry,
  color: string,
  strokeW: number,
  dashAttr: string,
  sx: (x: number) => number,
  sy: (y: number) => number,
  unitScale: number,
  unit: LengthUnit,
): string {
  if (g.kind === 'circle') {
    return `<circle cx="${formatNumber(sx(g.c.x), 4)}" cy="${formatNumber(sy(g.c.y), 4)}" r="${formatNumber(g.r, 4)}" stroke="${color}" stroke-width="${formatNumber(strokeW, 4)}"${dashAttr}/>`;
  }
  if (g.kind === 'text') {
    const fs = Math.max(g.height, 1e-9);
    const rot = (-g.rotation * 180) / Math.PI;
    const x = sx(g.at.x);
    const y = sy(g.at.y);
    const lh = textLineHeight(g.height);
    const lines = textLines(g.text);
    const body = lines
      .map((line, i) => `<tspan x="0" dy="${formatNumber(i === 0 ? 0 : lh, 4)}">${escapeXml(line)}</tspan>`)
      .join('');
    return `<text x="0" y="0" font-family="Arial, sans-serif" font-size="${formatNumber(fs, 4)}" fill="${color}" stroke="none" transform="translate(${formatNumber(x, 4)} ${formatNumber(y, 4)}) rotate(${formatNumber(rot, 3)})">${body}</text>`;
  }
  if (g.kind === 'point') {
    const r = Math.max(strokeW * 1.5, unitScale * 0.6);
    return `<circle cx="${formatNumber(sx(g.x), 4)}" cy="${formatNumber(sy(g.y), 4)}" r="${formatNumber(r, 4)}" fill="${color}" stroke="none"/>`;
  }
  if (g.kind === 'hatch') {
    const path = g.boundary
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${formatNumber(sx(p.x), 4)} ${formatNumber(sy(p.y), 4)}`)
      .join(' ');
    const parts = [`<path d="${path} Z" fill="${g.pattern === 'solid' ? color : 'none'}" fill-opacity="0.4" stroke="${color}" stroke-width="${formatNumber(strokeW, 4)}"/>`];
    if (g.pattern !== 'solid') {
      const d = hatchLines(g)
        .map(([a, b]) => `M${formatNumber(sx(a.x), 4)} ${formatNumber(sy(a.y), 4)} L${formatNumber(sx(b.x), 4)} ${formatNumber(sy(b.y), 4)}`)
        .join(' ');
      if (d) parts.push(`<path d="${d}" fill="none" stroke="${color}" stroke-width="${formatNumber(Math.max(strokeW * 0.6, 0.4), 4)}"/>`);
    }
    return parts.join('');
  }
  if (g.kind === 'dimension') {
    const dp = dimensionParts(g, unit);
    const d = dp.lines
      .map(([a, b]) => `M${formatNumber(sx(a.x), 4)} ${formatNumber(sy(a.y), 4)} L${formatNumber(sx(b.x), 4)} ${formatNumber(sy(b.y), 4)}`)
      .join(' ');
    const fs = Math.max(dp.text.height, 1e-9);
    const rot = (-dp.text.rotation * 180) / Math.PI;
    return (
      `<path d="${d}" fill="none" stroke="${color}" stroke-width="${formatNumber(strokeW, 4)}"/>` +
      `<text x="0" y="0" font-family="Arial, sans-serif" font-size="${formatNumber(fs, 4)}" fill="${color}" stroke="none" text-anchor="middle" transform="translate(${formatNumber(sx(dp.text.at.x), 4)} ${formatNumber(sy(dp.text.at.y), 4)}) rotate(${formatNumber(rot, 3)})">${escapeXml(dp.text.text)}</text>`
    );
  }
  const pts = sampleGeometry(g);
  if (pts.length < 2) return '';
  const d = pts
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${formatNumber(sx(p.x), 4)} ${formatNumber(sy(p.y), 4)}`)
    .join(' ');
  return `<path d="${d}" stroke="${color}" stroke-width="${formatNumber(strokeW, 4)}"${dashAttr}/>`;
}
