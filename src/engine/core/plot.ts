/**
 * PDF plot: paper sheets, plot scale and title block. Pure functions, no DOM.
 * The PDF writer emits PDF 1.4 with the standard Helvetica font and vector paths.
 */
import type { DrawingDocument } from './document';
import { geometryBBox, sampleGeometry } from './geometry';
import {
  dimensionParts,
  geometrySegments,
  hatchLines,
  textLineHeight,
  textLines,
} from './geometry';
import { formatNumber, TO_METERS, type LengthUnit } from './units';
import { isGeographicCrs, tryDescribeCrs } from './crs';
import type { Entity, Geometry, LineType } from './types';
import type { BBox } from './vec';

const PT_PER_MM = 72 / 25.4;
const MARGIN_MM = 10;
const TITLE_W_MM = 150;
const TITLE_H_MM = 30;
const FIT_PAD_MM = 5;
const MAX_SHEETS = 100;

export type PaperSizeKey = 'A4' | 'A3' | 'A2' | 'A1' | 'A0';
export type PlotOrientation = 'landscape' | 'portrait';
export type PlotStyle = 'monochrome' | 'colour';

/** Paper sizes in millimetres, portrait (width < height). */
export const PAPER_SIZES: Record<PaperSizeKey, { widthMm: number; heightMm: number }> = {
  A4: { widthMm: 210, heightMm: 297 },
  A3: { widthMm: 297, heightMm: 420 },
  A2: { widthMm: 420, heightMm: 594 },
  A1: { widthMm: 594, heightMm: 841 },
  A0: { widthMm: 841, heightMm: 1189 },
};

export const PAPER_ORDER: PaperSizeKey[] = ['A4', 'A3', 'A2', 'A1', 'A0'];

export interface PlotTitleBlock {
  project: string;
  drawingNo: string;
  revision: string;
  drawnBy: string;
  date: string;
}

export interface PlotOptions {
  paper: PaperSizeKey;
  orientation: PlotOrientation;
  /** 'fit' fits the whole drawing on one sheet; 'fixed' uses 1:scaleDenominator and tiles if needed. */
  scaleMode: 'fit' | 'fixed';
  scaleDenominator: number;
  style: PlotStyle;
  titleBlock: PlotTitleBlock;
}

export const DEFAULT_PLOT_OPTIONS: PlotOptions = {
  paper: 'A3',
  orientation: 'landscape',
  scaleMode: 'fixed',
  scaleDenominator: 500,
  style: 'monochrome',
  titleBlock: { project: '', drawingNo: '', revision: '', drawnBy: '', date: '' },
};

export interface PlotSheet {
  index: number;
  total: number;
  /** 0-based column from the left and row from the top. */
  col: number;
  row: number;
  /** World rectangle shown on this sheet. */
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface PlotPlan {
  ok: boolean;
  error?: string;
  warnings: string[];
  paper: PaperSizeKey;
  orientation: PlotOrientation;
  pageWidthMm: number;
  pageHeightMm: number;
  /** Paper millimetres per drawing unit. */
  mmPerUnit: number;
  /** Smallest integer used if scale is shown as 1:N (N may not be an integer for fit). */
  scaleDenominator: number;
  columns: number;
  rows: number;
  sheets: PlotSheet[];
}

export interface PlotResult extends PlotPlan {
  pdf?: string;
}

export function paperDimensions(paper: PaperSizeKey, orientation: PlotOrientation): { widthMm: number; heightMm: number } {
  const size = PAPER_SIZES[paper];
  return orientation === 'landscape'
    ? { widthMm: size.heightMm, heightMm: size.widthMm }
    : { widthMm: size.widthMm, heightMm: size.heightMm };
}

/** Format a scale denominator as "1:500" (or "1:52.63" for fit). */
export function formatPlotScale(denominator: number): string {
  return `1:${formatNumber(denominator, 2)}`;
}

/** Visible entity extent. Hidden layers and hidden entities are excluded. */
function visibleExtent(doc: DrawingDocument): BBox | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const e of doc.state.entities.values()) {
    if (!doc.isEntityVisible(e)) continue;
    const b = geometryBBox(e.geometry);
    if (!Number.isFinite(b.minX) || !Number.isFinite(b.maxX) || !Number.isFinite(b.minY) || !Number.isFinite(b.maxY)) continue;
    minX = Math.min(minX, b.minX);
    minY = Math.min(minY, b.minY);
    maxX = Math.max(maxX, b.maxX);
    maxY = Math.max(maxY, b.maxY);
  }
  if (!Number.isFinite(minX) || !Number.isFinite(maxX)) return null;
  return { minX, minY, maxX, maxY };
}

export function planPlot(doc: DrawingDocument, options: PlotOptions): PlotPlan {
  const warnings: string[] = [];
  const dims = paperDimensions(options.paper, options.orientation);
  const base: PlotPlan = {
    ok: false,
    warnings,
    paper: options.paper,
    orientation: options.orientation,
    pageWidthMm: dims.widthMm,
    pageHeightMm: dims.heightMm,
    mmPerUnit: 0,
    scaleDenominator: options.scaleDenominator,
    columns: 0,
    rows: 0,
    sheets: [],
  };

  if (!PAPER_SIZES[options.paper]) return { ...base, error: 'Unknown paper size.' };
  if (options.scaleMode === 'fixed' && (!Number.isFinite(options.scaleDenominator) || options.scaleDenominator <= 0)) {
    return { ...base, error: 'Enter a scale of 1:N with N greater than 0.' };
  }

  const extent = visibleExtent(doc);
  if (!extent) return { ...base, error: 'Nothing to plot: the drawing has no visible entities.' };

  const units = doc.state.units;
  // One drawing unit in paper millimetres at 1:1.
  const unitMm = TO_METERS[units] * 1000;
  if (!Number.isFinite(unitMm) || unitMm <= 0) return { ...base, error: `Unsupported drawing unit "${units}".` };

  if (doc.state.crs && isGeographicCrs(doc.state.crs)) {
    warnings.push('The drawing CRS is geographic (longitude/latitude in degrees). The plot scale treats drawing units as labelled lengths.');
  }

  const frameW = dims.widthMm - MARGIN_MM * 2;
  const frameH = dims.heightMm - MARGIN_MM * 2;
  if (frameW <= 20 || frameH <= TITLE_H_MM + 20) return { ...base, error: 'The paper size is too small for the plot frame and title block.' };
  const usableW = frameW;
  const usableH = frameH - TITLE_H_MM;
  const extentW = Math.max(extent.maxX - extent.minX, 0);
  const extentH = Math.max(extent.maxY - extent.minY, 0);

  let scaleDenominator: number;
  let columns: number;
  let rows: number;
  let sheets: PlotSheet[] = [];

  if (options.scaleMode === 'fit') {
    const fitW = (extentW * unitMm) / Math.max(usableW - FIT_PAD_MM * 2, 1);
    const fitH = (extentH * unitMm) / Math.max(usableH - FIT_PAD_MM * 2, 1);
    scaleDenominator = Math.max(fitW, fitH);
    if (!Number.isFinite(scaleDenominator) || scaleDenominator <= 0) scaleDenominator = 1;
    columns = 1;
    rows = 1;
    const mmPerUnit = unitMm / scaleDenominator;
    const tileW = usableW / mmPerUnit;
    const tileH = usableH / mmPerUnit;
    const cx = (extent.minX + extent.maxX) / 2;
    const cy = (extent.minY + extent.maxY) / 2;
    sheets = [
      {
        index: 1,
        total: 1,
        col: 0,
        row: 0,
        minX: cx - tileW / 2,
        minY: cy - tileH / 2,
        maxX: cx + tileW / 2,
        maxY: cy + tileH / 2,
      },
    ];
  } else {
    scaleDenominator = options.scaleDenominator;
    const mmPerUnit = unitMm / scaleDenominator;
    const tileW = usableW / mmPerUnit;
    const tileH = usableH / mmPerUnit;
    columns = Math.max(1, Math.ceil(extentW / tileW - 1e-9));
    rows = Math.max(1, Math.ceil(extentH / tileH - 1e-9));
    if (columns * rows > MAX_SHEETS) {
      return {
        ...base,
        error: `This scale needs ${columns * rows} sheets. Choose a smaller scale (larger N) or a larger paper size.`,
      };
    }
    const total = columns * rows;
    let index = 0;
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < columns; col++) {
        index++;
        const minX = extent.minX + col * tileW;
        const yTop = extent.maxY - row * tileH;
        sheets.push({
          index,
          total,
          col,
          row,
          minX,
          minY: yTop - tileH,
          maxX: minX + tileW,
          maxY: yTop,
        });
      }
    }
  }

  return {
    ...base,
    ok: true,
    mmPerUnit: unitMm / scaleDenominator,
    scaleDenominator,
    columns,
    rows,
    sheets,
  };
}

// ---- PDF writer ----------------------------------------------------------

function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [0, 0, 0];
  const v = parseInt(m[1], 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}

function plotRgb(hex: string, style: PlotStyle): [number, number, number] {
  if (style === 'monochrome') return [0, 0, 0];
  const rgb = hexToRgb(hex);
  const lum = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  // Light CAD colours (near white) are unreadable on white paper; plot them as black.
  return lum > 0.65 ? [0, 0, 0] : rgb;
}

function n(v: number): string {
  if (!Number.isFinite(v)) return '0';
  const s = v.toFixed(3);
  const trimmed = s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
  return trimmed === '-0' ? '0' : trimmed;
}

/** PDF string literal: ASCII only (WinAnsi), escapes and parentheses escaped. */
function pdfTextString(text: string): string {
  let out = '';
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 63;
    const safe = code >= 32 && code <= 126 ? ch : code >= 160 && code <= 255 ? ch : '?';
    if (safe === '(' || safe === ')' || safe === '\\') out += `\\${safe}`;
    else if (safe.charCodeAt(0) > 126) out += `\\${safe.charCodeAt(0).toString(8).padStart(3, '0')}`;
    else out += safe;
  }
  return out;
}

function rgbOp(rgb: [number, number, number], stroke: boolean): string {
  return `${n(rgb[0])} ${n(rgb[1])} ${n(rgb[2])} ${stroke ? 'RG' : 'rg'}`;
}

const DASH_PATTERNS: Record<LineType, number[]> = {
  continuous: [],
  dashed: [3, 1.5],
  dotted: [0.6, 1.2],
  dashdot: [3, 1, 0.6, 1],
};

function clipText(text: string, maxWidthPt: number, fontSizePt: number): string {
  const maxChars = Math.max(1, Math.floor(maxWidthPt / (fontSizePt * 0.52)));
  return text.length <= maxChars ? text : `${text.slice(0, Math.max(1, maxChars - 3))}...`;
}

interface PageFrame {
  pageWPt: number;
  pageHPt: number;
  frameX0: number;
  frameY0: number;
  frameW: number;
  frameH: number;
  titleX0: number;
  titleY0: number;
  titleW: number;
  titleH: number;
  plotX0: number;
  plotY0: number;
  plotW: number;
  plotH: number;
}

function pageFrame(plan: PlotPlan): PageFrame {
  const pageWPt = plan.pageWidthMm * PT_PER_MM;
  const pageHPt = plan.pageHeightMm * PT_PER_MM;
  const frameX0 = MARGIN_MM * PT_PER_MM;
  const frameY0 = MARGIN_MM * PT_PER_MM;
  const frameW = pageWPt - frameX0 * 2;
  const frameH = pageHPt - frameY0 * 2;
  const titleW = Math.min(TITLE_W_MM, frameW / PT_PER_MM) * PT_PER_MM;
  const titleH = Math.min(TITLE_H_MM, frameH / PT_PER_MM) * PT_PER_MM;
  return {
    pageWPt,
    pageHPt,
    frameX0,
    frameY0,
    frameW,
    frameH,
    titleX0: frameX0 + frameW - titleW,
    titleY0: frameY0,
    titleW,
    titleH,
    plotX0: frameX0,
    plotY0: frameY0 + titleH,
    plotW: frameW,
    plotH: frameH - titleH,
  };
}

function drawTitleBlock(
  frame: PageFrame,
  doc: DrawingDocument,
  options: PlotOptions,
  plan: PlotPlan,
  sheet: PlotSheet,
): string {
  const out: string[] = [];
  const x0 = frame.titleX0;
  const y0 = frame.titleY0;
  const w = frame.titleW;
  const h = frame.titleH;
  const rowH = h / 5;
  const leftW = w * 0.6;
  const split = x0 + leftW;

  out.push('0 0 0 RG 0.6 w');
  out.push(`${n(x0)} ${n(y0)} ${n(w)} ${n(h)} re S`);
  for (let i = 1; i < 5; i++) {
    const y = y0 + rowH * i;
    out.push(`${n(x0)} ${n(y)} m ${n(x0 + w)} ${n(y)} l S`);
  }
  // Vertical divider on rows 3, 4 and 5 (counted from the bottom: rows 0, 1, 2).
  out.push(`${n(split)} ${n(y0)} m ${n(split)} ${n(y0 + rowH * 3)} l S`);

  const tb = options.titleBlock;
  const crs = doc.state.crs;
  let crsLabel = 'CRS: not set';
  if (crs) {
    const info = tryDescribeCrs(crs);
    crsLabel = `CRS: ${crs}${info ? '' : ' (label only)'}`;
  }
  const scaleLabel = `SCALE: ${formatPlotScale(plan.scaleDenominator)}`;
  const unitsLabel = `UNITS: ${doc.state.units}`;
  const cells: { text: string; x: number; width: number; row: number; size?: number }[] = [
    { text: `PROJECT: ${tb.project}`, x: x0, width: w, row: 4 },
    { text: `DRAWING: ${doc.state.name}`, x: x0, width: w, row: 3, size: 9 },
    { text: `DRAWING NO.: ${tb.drawingNo}`, x: x0, width: leftW, row: 2 },
    { text: `REV: ${tb.revision}`, x: split, width: w - leftW, row: 2 },
    { text: `DRAWN BY: ${tb.drawnBy}`, x: x0, width: leftW, row: 1 },
    { text: `DATE: ${tb.date}  SHEET: ${sheet.index}/${sheet.total}`, x: split, width: w - leftW, row: 1 },
    { text: scaleLabel, x: x0, width: leftW, row: 0 },
    { text: `${unitsLabel}  ${crsLabel}`, x: split, width: w - leftW, row: 0 },
  ];

  for (const cell of cells) {
    const size = cell.size ?? 7;
    const pad = 2 * PT_PER_MM;
    const text = clipText(cell.text, cell.width - pad * 2, size);
    const baseline = y0 + rowH * cell.row + rowH / 2 - size * 0.255;
    out.push(`BT /F1 ${n(size)} Tf ${rgbOp([0, 0, 0], false)} 1 0 0 1 ${n(cell.x + pad)} ${n(baseline)} Tm (${pdfTextString(text)}) Tj ET`);
  }
  return out.join('\n');
}

function pdfTextBlock(
  text: string,
  at: { x: number; y: number },
  height: number,
  rotation: number,
  tx: (x: number) => number,
  ty: (y: number) => number,
  mmPerUnitPt: number,
  centered = false,
): string {
  const fs = height * mmPerUnitPt;
  if (!Number.isFinite(fs) || fs <= 0 || fs > 5000) return '';
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const lh = textLineHeight(height);
  // Local down direction in world coordinates for multi-line text.
  const downX = sin;
  const downY = -cos;
  return textLines(text)
    .map((line, i) => {
      const wx = at.x + downX * lh * i;
      const wy = at.y + downY * lh * i;
      return `BT /F1 ${n(fs)} Tf ${n(cos)} ${n(sin)} ${n(-sin)} ${n(cos)} ${n(tx(wx))} ${n(ty(wy))} Tm (${pdfTextString(line)}) Tj ET`;
    })
    .join('\n');
}

function entityPath(
  g: Geometry,
  tx: (x: number) => number,
  ty: (y: number) => number,
  mmPerUnitPt: number,
  unit: LengthUnit,
): string {
  if (g.kind === 'point') {
    const r = Math.max(0.6 * PT_PER_MM, 0.5);
    return `${n(tx(g.x) - r)} ${n(ty(g.y) - r)} ${n(r * 2)} ${n(r * 2)} re f`;
  }
  if (g.kind === 'text') {
    return pdfTextBlock(g.text, g.at, g.height, g.rotation, tx, ty, mmPerUnitPt);
  }
  if (g.kind === 'hatch') {
    const path = g.boundary
      .map((p, i) => `${i === 0 ? 'm' : 'l'}${n(tx(p.x))} ${n(ty(p.y))}`)
      .join(' ');
    if (g.pattern === 'solid') return `${path} h f`;
    const lines = hatchLines(g)
      .map(([a, b]) => `${n(tx(a.x))} ${n(ty(a.y))} m ${n(tx(b.x))} ${n(ty(b.y))} l`)
      .join(' ');
    return `${path} h S\n${lines ? `${lines} S` : ''}`;
  }
  if (g.kind === 'dimension') {
    const parts = dimensionParts(g, unit);
    const d = parts.lines
      .map(([a, b]) => `${n(tx(a.x))} ${n(ty(a.y))} m ${n(tx(b.x))} ${n(ty(b.y))} l`)
      .join(' ');
    return `${d} S\n${pdfTextBlock(parts.text.text, parts.text.at, parts.text.height, parts.text.rotation, tx, ty, mmPerUnitPt, true)}`;
  }
  const pts = sampleGeometry(g);
  if (pts.length < 2) return '';
  const parts: string[] = [];
  pts.forEach((p, i) => parts.push(`${i === 0 ? n(tx(p.x)) + ' ' + n(ty(p.y)) + ' m' : n(tx(p.x)) + ' ' + n(ty(p.y)) + ' l'}`));
  if (g.kind === 'polyline' && g.closed) return `${parts.join(' ')} h S`;
  return `${parts.join(' ')} S`;
}

function drawSheet(
  doc: DrawingDocument,
  options: PlotOptions,
  plan: PlotPlan,
  sheet: PlotSheet,
  frame: PageFrame,
): string {
  const out: string[] = [];
  // White background.
  out.push(`1 1 1 rg 0 0 ${n(frame.pageWPt)} ${n(frame.pageHPt)} re f`);
  // Outer frame.
  out.push(`0 0 0 RG 0.8 w ${n(frame.frameX0)} ${n(frame.frameY0)} ${n(frame.frameW)} ${n(frame.frameH)} re S`);

  const mmPerUnitPt = plan.mmPerUnit * PT_PER_MM;
  const tx = (x: number) => frame.plotX0 + (x - sheet.minX) * mmPerUnitPt;
  const ty = (y: number) => frame.plotY0 + (y - sheet.minY) * mmPerUnitPt;

  // Clip drawing to the plot area (above the title block).
  out.push('q');
  out.push(`${n(frame.plotX0)} ${n(frame.plotY0)} ${n(frame.plotW)} ${n(frame.plotH)} re W n`);

  const groups = new Map<string, Entity[]>();
  for (const e of doc.state.entities.values()) {
    if (!doc.isEntityVisible(e)) continue;
    const b = geometryBBox(e.geometry);
    if (b.maxX < sheet.minX || b.minX > sheet.maxX || b.maxY < sheet.minY || b.minY > sheet.maxY) continue;
    const arr = groups.get(e.layerId) ?? [];
    arr.push(e);
    groups.set(e.layerId, arr);
  }

  const order = doc.orderedLayers();
  for (const layer of order) {
    const list = groups.get(layer.id);
    if (!list || !list.length) continue;
    const lineWidth = Math.max(layer.lineWeight, 0.13) * PT_PER_MM;
    const dash = DASH_PATTERNS[layer.lineType]
      .map((v) => n(v * PT_PER_MM))
      .join(' ');
    const dashOp = dash ? `[${dash}] 0 d` : '[] 0 d';
    for (const e of list) {
      const rgb = plotRgb(e.color ?? layer.color, options.style);
      const isText = e.geometry.kind === 'text';
      if (isText) {
        out.push('q');
        out.push(rgbOp(rgb, false));
        out.push(entityPath(e.geometry, tx, ty, mmPerUnitPt, doc.state.units));
        out.push('Q');
      } else {
        out.push('q');
        out.push(`${rgbOp(rgb, true)} ${rgbOp(rgb, false)}`);
        out.push(`${n(lineWidth)} w ${dashOp}`);
        if (e.geometry.kind === 'dimension' || e.geometry.kind === 'hatch') out.push('[] 0 d');
        const path = entityPath(e.geometry, tx, ty, mmPerUnitPt, doc.state.units);
        if (path) out.push(path);
        out.push('Q');
      }
    }
  }
  out.push('Q');
  out.push(drawTitleBlock(frame, doc, options, plan, sheet));
  return out.join('\n');
}

/** Assemble PDF objects, xref table and trailer. Page size applies to every sheet. */
function assemblePdf(pages: string[], widthPt: number, heightPt: number): string {
  const objectCount = 3 + pages.length * 2;
  const bodies: string[] = [];
  bodies[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  const kids = pages.map((_p, i) => `${4 + i * 2} 0 R`).join(' ');
  bodies[2] = `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`;
  bodies[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  pages.forEach((content, i) => {
    const pageObj = 4 + i * 2;
    const contentObj = 5 + i * 2;
    bodies[pageObj] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n(widthPt)} ${n(heightPt)}] ` +
      `/Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObj} 0 R >>`;
    bodies[contentObj] = `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  });

  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (let i = 1; i <= objectCount; i++) {
    offsets[i] = out.length;
    out += `${i} 0 obj\n${bodies[i]}\nendobj\n`;
  }
  const xrefOffset = out.length;
  out += `xref\n0 ${objectCount + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objectCount; i++) {
    out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objectCount + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return out;
}

/** Build the plot PDF. Returns ok=false with a reason when the drawing cannot be plotted. */
export function plotToPdf(doc: DrawingDocument, options: PlotOptions): PlotResult {
  const plan = planPlot(doc, options);
  if (!plan.ok) return plan;
  const frame = pageFrame(plan);
  const pages = plan.sheets.map((sheet) => drawSheet(doc, options, plan, sheet, frame));
  return { ...plan, pdf: assemblePdf(pages, frame.pageWPt, frame.pageHPt) };
}
