/**
 * DXF import and export (ASCII DXF, R12 / AC1009 compatible subset).
 *
 * Export writes: HEADER, TABLES (LTYPE, LAYER), ENTITIES with LINE, POLYLINE,
 * VERTEX, SEQEND, CIRCLE, ARC, POINT, TEXT. Layer colours are mapped to the
 * nearest AutoCAD colour index (ACI). Line weights and true colours are kept
 * in the native format only.
 *
 * Import reads: HEADER ($INSUNITS, $ACADVER), TABLES (LAYER), ENTITIES with
 * LINE, LWPOLYLINE (with bulge), POLYLINE/VERTEX/SEQEND (with bulge), CIRCLE,
 * ARC, POINT, TEXT, MTEXT. Unsupported entity types are skipped with a warning.
 * DXF has no coordinate reference system: import never assigns a CRS.
 */
import type { DrawingDocument } from './document';
import { CAD_COLORS, type Geometry, type LineType } from './types';
import { deg, rad } from './vec';
import type { Vec2 } from './vec';
import type { LengthUnit } from './units';
import { explodeGeometry, textLineHeight, textLines } from './geometry';

export interface DxfImportEntity {
  geometry: Geometry;
  layerName: string;
  color: string | null;
}

export interface DxfImportResult {
  units: LengthUnit | null;
  acadVersion: string | null;
  layers: { name: string; color: string; visible: boolean; lineType: LineType }[];
  entities: DxfImportEntity[];
  warnings: string[];
  counts: Record<string, number>;
}

const LTYPE_NAME: Record<LineType, string> = {
  continuous: 'CONTINUOUS',
  dashed: 'DASHED',
  dotted: 'DOTTED',
  dashdot: 'DASHDOT',
};

const LTYPE_DEFS: { name: string; desc: string; total: number; pattern: number[] }[] = [
  { name: 'CONTINUOUS', desc: 'Solid line', total: 0, pattern: [] },
  { name: 'DASHED', desc: 'Dashed __ __ __', total: 0.75, pattern: [0.5, -0.25] },
  { name: 'DOTTED', desc: 'Dotted . . .', total: 0.25, pattern: [0, -0.25] },
  { name: 'DASHDOT', desc: 'Dash dot __ . __', total: 1.0, pattern: [0.5, -0.25, 0, -0.25] },
];

const UNIT_TO_INSUNITS: Record<LengthUnit, number> = {
  in: 1,
  ft: 2,
  mm: 4,
  cm: 5,
  m: 6,
  km: 7,
};

const INSUNITS_TO_UNIT: Record<number, LengthUnit> = {
  1: 'in',
  2: 'ft',
  4: 'mm',
  5: 'cm',
  6: 'm',
  7: 'km',
};

const ACI_TO_HEX: Record<number, string> = {
  1: '#ff6b6b',
  2: '#ffd166',
  3: '#5be37d',
  4: '#22d3ee',
  5: '#5b9dff',
  6: '#e879f9',
  7: '#e8f6f5',
  8: '#8aa0a0',
  9: '#b8c8c8',
  30: '#ff9f43',
};

export function aciToHex(aci: number): string {
  return ACI_TO_HEX[Math.abs(Math.round(aci))] ?? '#e8f6f5';
}

export function hexToAci(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return 7;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  let best = 7;
  let bestD = Infinity;
  for (const c of CAD_COLORS) {
    const cn = parseInt(c.hex.slice(1), 16);
    const cr = (cn >> 16) & 255;
    const cg = (cn >> 8) & 255;
    const cb = cn & 255;
    const d = (r - cr) ** 2 + (g - cg) ** 2 + (b - cb) ** 2;
    if (d < bestD) {
      bestD = d;
      best = c.aci;
    }
  }
  return best;
}

function sanitizeLayerName(name: string): string {
  const clean = name.replace(/[<>/\\":;?*|=`,]/g, '_').trim();
  return (clean || '0').slice(0, 31);
}

function fmt(v: number): string {
  if (!Number.isFinite(v)) return '0.0';
  return String(Math.round(v * 1e8) / 1e8);
}

// ---- Export ---------------------------------------------------------------

class DxfWriter {
  private lines: string[] = [];
  add(code: number, value: string | number): void {
    this.lines.push(String(code));
    this.lines.push(typeof value === 'number' ? fmt(value) : value);
  }
  toString(): string {
    return `${this.lines.join('\r\n')}\r\n`;
  }
}

export function exportDXF(doc: DrawingDocument): string {
  const s = doc.state;
  const w = new DxfWriter();
  const layers = doc.orderedLayers();

  w.add(0, 'SECTION');
  w.add(2, 'HEADER');
  w.add(9, '$ACADVER');
  w.add(1, 'AC1009');
  w.add(9, '$INSUNITS');
  w.add(70, UNIT_TO_INSUNITS[s.units]);
  w.add(9, '$MEASUREMENT');
  w.add(70, s.units === 'in' || s.units === 'ft' ? 0 : 1);
  w.add(0, 'ENDSEC');

  w.add(0, 'SECTION');
  w.add(2, 'TABLES');

  w.add(0, 'TABLE');
  w.add(2, 'LTYPE');
  w.add(70, LTYPE_DEFS.length);
  for (const def of LTYPE_DEFS) {
    w.add(0, 'LTYPE');
    w.add(2, def.name);
    w.add(70, 0);
    w.add(3, def.desc);
    w.add(72, 65);
    w.add(73, def.pattern.length);
    w.add(40, def.total);
    for (const seg of def.pattern) w.add(49, seg);
  }
  w.add(0, 'ENDTAB');

  w.add(0, 'TABLE');
  w.add(2, 'LAYER');
  w.add(70, layers.length);
  const layerNames = new Map<string, string>();
  const used = new Set<string>();
  for (const l of layers) {
    const base = sanitizeLayerName(l.name);
    let name = base;
    let k = 1;
    while (used.has(name.toLowerCase())) {
      k++;
      name = `${base.slice(0, 27)}_${k}`;
    }
    used.add(name.toLowerCase());
    layerNames.set(l.id, name);
    const aci = hexToAci(l.color);
    w.add(0, 'LAYER');
    w.add(2, name);
    w.add(70, l.locked ? 4 : 0);
    w.add(62, l.visible ? aci : -aci);
    w.add(6, LTYPE_NAME[l.lineType]);
  }
  w.add(0, 'ENDTAB');
  w.add(0, 'ENDSEC');

  w.add(0, 'SECTION');
  w.add(2, 'ENTITIES');
  for (const e of s.entities.values()) {
    const lname = layerNames.get(e.layerId) ?? '0';
    const common = (type: string) => {
      w.add(0, type);
      w.add(8, lname);
      if (e.color) w.add(62, hexToAci(e.color));
    };
    const g = e.geometry;
    switch (g.kind) {
      case 'point':
        common('POINT');
        w.add(10, g.x);
        w.add(20, g.y);
        w.add(30, 0);
        break;
      case 'line':
        common('LINE');
        w.add(10, g.a.x);
        w.add(20, g.a.y);
        w.add(30, 0);
        w.add(11, g.b.x);
        w.add(21, g.b.y);
        w.add(31, 0);
        break;
      case 'polyline':
        common('POLYLINE');
        w.add(66, 1);
        w.add(70, g.closed ? 1 : 0);
        w.add(10, 0);
        w.add(20, 0);
        w.add(30, 0);
        for (const v of g.vertices) {
          w.add(0, 'VERTEX');
          w.add(8, lname);
          w.add(10, v.x);
          w.add(20, v.y);
          w.add(30, 0);
        }
        w.add(0, 'SEQEND');
        w.add(8, lname);
        break;
      case 'circle':
        common('CIRCLE');
        w.add(10, g.c.x);
        w.add(20, g.c.y);
        w.add(30, 0);
        w.add(40, g.r);
        break;
      case 'arc': {
        // DXF arcs run counter-clockwise from group 50 to group 51.
        const start = g.ccw ? g.start : g.end;
        const end = g.ccw ? g.end : g.start;
        common('ARC');
        w.add(10, g.c.x);
        w.add(20, g.c.y);
        w.add(30, 0);
        w.add(40, g.r);
        w.add(50, deg(((start % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)));
        w.add(51, deg(((end % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)));
        break;
      }
      case 'text': {
        const lh = textLineHeight(g.height);
        const downX = Math.sin(g.rotation);
        const downY = -Math.cos(g.rotation);
        textLines(g.text).forEach((line, i) => {
          common('TEXT');
          w.add(10, g.at.x + downX * lh * i);
          w.add(20, g.at.y + downY * lh * i);
          w.add(30, 0);
          w.add(40, g.height);
          w.add(1, line);
          w.add(50, deg(g.rotation));
        });
        break;
      }
      case 'hatch':
      case 'dimension': {
        for (const pg of explodeGeometry(g, e.units)) {
          if (pg.kind === 'line') {
            common('LINE');
            w.add(10, pg.a.x);
            w.add(20, pg.a.y);
            w.add(30, 0);
            w.add(11, pg.b.x);
            w.add(21, pg.b.y);
            w.add(31, 0);
          } else if (pg.kind === 'text') {
            common('TEXT');
            w.add(10, pg.at.x);
            w.add(20, pg.at.y);
            w.add(30, 0);
            w.add(40, pg.height);
            w.add(1, pg.text);
            w.add(50, deg(pg.rotation));
          }
        }
        break;
      }
    }
  }
  w.add(0, 'ENDSEC');
  w.add(0, 'EOF');
  return w.toString();
}

// ---- Import ---------------------------------------------------------------

interface DxfPair {
  code: number;
  value: string;
}

function parsePairs(text: string): DxfPair[] {
  const lines = text.split(/\r\n|\r|\n/);
  const pairs: DxfPair[] = [];
  let i = 0;
  while (i + 1 < lines.length) {
    const codeStr = lines[i].trim();
    if (codeStr === '') {
      i++;
      continue;
    }
    const code = Number.parseInt(codeStr, 10);
    if (Number.isNaN(code)) {
      i++;
      continue;
    }
    pairs.push({ code, value: lines[i + 1].trim() });
    i += 2;
  }
  return pairs;
}

function getNum(item: DxfPair[], code: number, fallback: number): number {
  for (const p of item) {
    if (p.code === code) {
      const v = Number.parseFloat(p.value);
      if (Number.isFinite(v)) return v;
    }
  }
  return fallback;
}

function getStr(item: DxfPair[], code: number, fallback: string): string {
  for (const p of item) {
    if (p.code === code) return p.value;
  }
  return fallback;
}

function mapLinetype(name: string): LineType {
  const n = (name || '').toUpperCase();
  if (n.includes('DASHDOT') || n.includes('CENTER')) return 'dashdot';
  if (n.includes('DASH')) return 'dashed';
  if (n.includes('DOT')) return 'dotted';
  return 'continuous';
}

function cleanMText(raw: string): string {
  return raw
    .replace(/\\P/g, '\n')
    .replace(/\\~/g, ' ')
    .replace(/\\[A-Za-z][^;]*;/g, '')
    .replace(/[{}]/g, '')
    .trim();
}

/** Convert a polyline bulge segment to a line or an arc. */
export function bulgeToGeometry(p1: Vec2, p2: Vec2, bulge: number): Geometry {
  const chord = { x: p2.x - p1.x, y: p2.y - p1.y };
  const c = Math.hypot(chord.x, chord.y);
  if (Math.abs(bulge) < 1e-9 || c < 1e-12) return { kind: 'line', a: p1, b: p2 };
  const theta = 4 * Math.atan(bulge);
  const r = c / (2 * Math.abs(Math.sin(theta / 2)));
  const m = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
  const u = { x: chord.x / c, y: chord.y / c };
  const leftN = { x: -u.y, y: u.x };
  const h = c / 2 / Math.tan(theta / 2);
  const center = { x: m.x + leftN.x * h, y: m.y + leftN.y * h };
  const a1 = Math.atan2(p1.y - center.y, p1.x - center.x);
  const a2 = Math.atan2(p2.y - center.y, p2.x - center.x);
  if (theta > 0) return { kind: 'arc', c: center, r, start: a1, end: a2, ccw: true };
  return { kind: 'arc', c: center, r, start: a2, end: a1, ccw: true };
}

function emitPolyline(
  verts: Vec2[],
  bulges: number[],
  closed: boolean,
  layerName: string,
  color: string | null,
  res: DxfImportResult,
  bulgeWarning: { warned: boolean },
): void {
  if (verts.length < 2) return;
  const hasBulge = bulges.some((b) => Math.abs(b) > 1e-9);
  if (!hasBulge) {
    res.entities.push({ geometry: { kind: 'polyline', vertices: verts, closed }, layerName, color });
    res.counts.POLYLINE = (res.counts.POLYLINE ?? 0) + 1;
    return;
  }
  if (!bulgeWarning.warned) {
    bulgeWarning.warned = true;
    res.warnings.push('Polyline bulges were converted to separate arc and line entities.');
  }
  const segCount = closed ? verts.length : verts.length - 1;
  for (let i = 0; i < segCount; i++) {
    const p1 = verts[i];
    const p2 = verts[(i + 1) % verts.length];
    const b = bulges[i] ?? 0;
    const geometry = bulgeToGeometry(p1, p2, b);
    res.entities.push({ geometry, layerName, color });
    res.counts[geometry.kind === 'arc' ? 'ARC (bulge)' : 'LINE (bulge)'] =
      (res.counts[geometry.kind === 'arc' ? 'ARC (bulge)' : 'LINE (bulge)'] ?? 0) + 1;
  }
}

/** Parse ASCII DXF text. Never throws for unsupported content; reports warnings instead. */
export function importDXF(text: string): DxfImportResult {
  const pairs = parsePairs(text);
  const res: DxfImportResult = {
    units: null,
    acadVersion: null,
    layers: [],
    entities: [],
    warnings: [],
    counts: {},
  };
  let sawSection = false;
  const bulgeWarning = { warned: false };
  let i = 0;

  const headerUnitSeen = () => res.units !== null;

  while (i < pairs.length) {
    const p = pairs[i];
    if (!(p.code === 0 && p.value.toUpperCase() === 'SECTION')) {
      i++;
      continue;
    }
    sawSection = true;
    const name = (pairs[i + 1]?.value ?? '').toUpperCase();
    // Find the end of this section.
    let end = i + 2;
    while (end < pairs.length && !(pairs[end].code === 0 && pairs[end].value.toUpperCase() === 'ENDSEC')) {
      end++;
    }
    if (name === 'HEADER') {
      for (let k = i + 2; k < end; k++) {
        if (pairs[k].code === 9 && pairs[k].value === '$ACADVER') {
          const v = pairs[k + 1];
          if (v) res.acadVersion = v.value;
        }
        if (pairs[k].code === 9 && pairs[k].value === '$INSUNITS') {
          const v = pairs[k + 1];
          if (v && v.code === 70) {
            const u = INSUNITS_TO_UNIT[Number.parseInt(v.value, 10)];
            if (u) res.units = u;
            else if (!headerUnitSeen()) {
              res.warnings.push('DXF $INSUNITS is not a supported unit code; drawing units were not determined.');
            }
          }
        }
      }
    } else if (name === 'TABLES') {
      let k = i + 2;
      while (k < end) {
        if (pairs[k].code === 0 && pairs[k].value.toUpperCase() === 'LAYER') {
          const item: DxfPair[] = [];
          let m = k + 1;
          while (m < end && pairs[m].code !== 0) {
            item.push(pairs[m]);
            m++;
          }
          const layerName = getStr(item, 2, '');
          if (layerName) {
            const aci = getNum(item, 62, 7);
            res.layers.push({
              name: layerName,
              color: aciToHex(aci),
              visible: aci >= 0,
              lineType: mapLinetype(getStr(item, 6, 'CONTINUOUS')),
            });
          }
          k = m;
        } else {
          k++;
        }
      }
    } else if (name === 'ENTITIES') {
      parseEntities(pairs, i + 2, end, res, bulgeWarning);
    }
    i = end + 1;
  }

  if (!sawSection) {
    throw new Error('File does not contain DXF sections. It is not a valid DXF file.');
  }
  if (!res.entities.length && !res.warnings.length) {
    res.warnings.push('No supported entities were found in the DXF file.');
  }
  return res;
}

function parseEntities(
  pairs: DxfPair[],
  start: number,
  end: number,
  res: DxfImportResult,
  bulgeWarning: { warned: boolean },
): void {
  let zIgnored = 0;
  let paperSkipped = 0;
  let i = start;
  while (i < end) {
    const p = pairs[i];
    if (p.code !== 0) {
      i++;
      continue;
    }
    const type = p.value.toUpperCase();
    const item: DxfPair[] = [];
    let j = i + 1;
    while (j < end && pairs[j].code !== 0) {
      item.push(pairs[j]);
      j++;
    }

    if (type === 'POLYLINE') {
      const flags = getNum(item, 70, 0);
      const layerName = getStr(item, 8, '0');
      const colorCode = getNum(item, 62, 0);
      const color = colorCode ? aciToHex(colorCode) : null;
      const verts: Vec2[] = [];
      const bulges: number[] = [];
      let k = j;
      while (k < end) {
        const q = pairs[k];
        if (q.code !== 0) {
          k++;
          continue;
        }
        const t2 = q.value.toUpperCase();
        if (t2 === 'VERTEX') {
          const vp: DxfPair[] = [];
          let m = k + 1;
          while (m < end && pairs[m].code !== 0) {
            vp.push(pairs[m]);
            m++;
          }
          verts.push({ x: getNum(vp, 10, 0), y: getNum(vp, 20, 0) });
          bulges.push(getNum(vp, 42, 0));
          if (Math.abs(getNum(vp, 30, 0)) > 1e-9) zIgnored++;
          k = m;
        } else if (t2 === 'SEQEND') {
          let m = k + 1;
          while (m < end && pairs[m].code !== 0) m++;
          k = m;
          break;
        } else {
          break;
        }
      }
      emitPolyline(verts, bulges, (flags & 1) !== 0, layerName, color, res, bulgeWarning);
      i = k;
      continue;
    }

    const layerName = getStr(item, 8, '0');
    const flags = getNum(item, 70, 0);
    const colorCode = getNum(item, 62, 0);
    const color = colorCode ? aciToHex(colorCode) : null;
    const paper = getNum(item, 67, 0) === 1;
    if (paper) paperSkipped++;

    if (paper) {
      i = j;
      continue;
    }

    switch (type) {
      case 'LINE': {
        if (Math.abs(getNum(item, 30, 0)) > 1e-9 || Math.abs(getNum(item, 31, 0)) > 1e-9) zIgnored++;
        res.entities.push({
          geometry: {
            kind: 'line',
            a: { x: getNum(item, 10, 0), y: getNum(item, 20, 0) },
            b: { x: getNum(item, 11, 0), y: getNum(item, 21, 0) },
          },
          layerName,
          color,
        });
        res.counts.LINE = (res.counts.LINE ?? 0) + 1;
        break;
      }
      case 'LWPOLYLINE': {
        const verts: { x: number; y: number; b: number }[] = [];
        for (const f of item) {
          if (f.code === 10) {
            verts.push({ x: Number.parseFloat(f.value) || 0, y: 0, b: 0 });
          } else if (f.code === 20 && verts.length) {
            verts[verts.length - 1].y = Number.parseFloat(f.value) || 0;
          } else if (f.code === 42 && verts.length) {
            verts[verts.length - 1].b = Number.parseFloat(f.value) || 0;
          }
        }
        emitPolyline(
          verts.map((v) => ({ x: v.x, y: v.y })),
          verts.map((v) => v.b),
          (flags & 1) !== 0,
          layerName,
          color,
          res,
          bulgeWarning,
        );
        break;
      }
      case 'CIRCLE': {
        res.entities.push({
          geometry: {
            kind: 'circle',
            c: { x: getNum(item, 10, 0), y: getNum(item, 20, 0) },
            r: Math.abs(getNum(item, 40, 0)),
          },
          layerName,
          color,
        });
        res.counts.CIRCLE = (res.counts.CIRCLE ?? 0) + 1;
        break;
      }
      case 'ARC': {
        const sweepStart = rad(getNum(item, 50, 0));
        let sweepEnd = rad(getNum(item, 51, 0));
        if (sweepEnd <= sweepStart) sweepEnd += Math.PI * 2;
        res.entities.push({
          geometry: {
            kind: 'arc',
            c: { x: getNum(item, 10, 0), y: getNum(item, 20, 0) },
            r: Math.abs(getNum(item, 40, 0)),
            start: sweepStart,
            end: sweepEnd,
            ccw: true,
          },
          layerName,
          color,
        });
        res.counts.ARC = (res.counts.ARC ?? 0) + 1;
        break;
      }
      case 'POINT': {
        res.entities.push({
          geometry: { kind: 'point', x: getNum(item, 10, 0), y: getNum(item, 20, 0) },
          layerName,
          color,
        });
        res.counts.POINT = (res.counts.POINT ?? 0) + 1;
        break;
      }
      case 'TEXT':
      case 'MTEXT': {
        const text = type === 'TEXT' ? getStr(item, 1, '') : cleanMText(item.filter((f) => f.code === 3 || f.code === 1).map((f) => f.value).join(''));
        if (!text) {
          res.warnings.push(`Skipped an empty ${type} entity.`);
          break;
        }
        const height = Math.abs(getNum(item, 40, 1)) || 1;
        res.entities.push({
          geometry: {
            kind: 'text',
            at: { x: getNum(item, 10, 0), y: getNum(item, 20, 0) },
            text,
            height,
            rotation: rad(getNum(item, 50, 0)),
          },
          layerName,
          color,
        });
        res.counts[type] = (res.counts[type] ?? 0) + 1;
        break;
      }
      case 'INSERT':
        res.warnings.push('Block references (INSERT) are not supported in v1 and were skipped.');
        res.counts['INSERT (skipped)'] = (res.counts['INSERT (skipped)'] ?? 0) + 1;
        break;
      case 'SEQEND':
      case 'VERTEX':
      case 'ENDBLK':
        break;
      default:
        res.warnings.push(`Unsupported DXF entity "${type}" was skipped.`);
        res.counts[`${type} (skipped)`] = (res.counts[`${type} (skipped)`] ?? 0) + 1;
        break;
    }
    i = j;
  }
  if (zIgnored > 0) {
    res.warnings.push(`3D Z coordinates were ignored for ${zIgnored} vertices (v1 is a 2D drafting engine).`);
  }
  if (paperSkipped > 0) {
    res.warnings.push(`${paperSkipped} paper-space entities were skipped.`);
  }
}
