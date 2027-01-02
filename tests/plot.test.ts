import { describe, expect, it } from 'vitest';
import { DrawingDocument } from '../src/engine/core/document';
import {
  DEFAULT_PLOT_OPTIONS,
  PAPER_SIZES,
  formatPlotScale,
  paperDimensions,
  planPlot,
  plotToPdf,
  type PlotOptions,
} from '../src/engine/core/plot';

function opts(patch: Partial<PlotOptions> = {}): PlotOptions {
  return {
    ...DEFAULT_PLOT_OPTIONS,
    paper: 'A4',
    orientation: 'landscape',
    scaleMode: 'fixed',
    scaleDenominator: 100,
    ...patch,
    titleBlock: {
      project: 'Test Project',
      drawingNo: 'DWG-001',
      revision: 'B',
      drawnBy: 'QA',
      date: '2027-01-01',
      ...(patch.titleBlock ?? {}),
    },
  };
}

function docWithLine(length: number, units: 'm' | 'cm' = 'm'): DrawingDocument {
  const doc = new DrawingDocument({ name: 'Plot test', units });
  doc.addEntity({ kind: 'line', a: { x: 0, y: 0 }, b: { x: length, y: 0 } });
  return doc;
}

/** Parse the xref table and check every object offset points at "N 0 obj". */
function checkPdfStructure(pdf: string): { pages: number; size: number } {
  expect(pdf.startsWith('%PDF-1.4\n')).toBe(true);
  expect(pdf.trimEnd().endsWith('%%EOF')).toBe(true);
  const startxref = Number(/startxref\n(\d+)\n%%EOF/.exec(pdf)?.[1]);
  expect(Number.isFinite(startxref)).toBe(true);
  expect(pdf.slice(startxref, startxref + 4)).toBe('xref');
  const header = /^xref\n0 (\d+)\n/.exec(pdf.slice(startxref));
  expect(header).not.toBeNull();
  const count = Number(header![1]);
  const base = startxref + header![0].length;
  const entry = (i: number) => pdf.slice(base + i * 20, base + i * 20 + 18);
  expect(entry(0).startsWith('0000000000 65535 f')).toBe(true);
  for (let i = 1; i < count; i++) {
    const off = Number(entry(i).slice(0, 10));
    expect(pdf.slice(off, off + `${i} 0 obj`.length)).toBe(`${i} 0 obj`);
  }
  for (const m of pdf.matchAll(/<< \/Length (\d+) >>\nstream\n/g)) {
    const len = Number(m[1]);
    const start = m.index! + m[0].length;
    expect(pdf.slice(start + len, start + len + 10)).toBe('\nendstream');
  }
  const pages = Number(/\/Type \/Pages \/Kids \[[^\]]*\] \/Count (\d+)/.exec(pdf)?.[1]);
  return { pages, size: count };
}

describe('PDF plot', () => {
  it('uses ISO A-series paper sizes and swaps them for landscape', () => {
    expect(PAPER_SIZES.A4).toEqual({ widthMm: 210, heightMm: 297 });
    expect(paperDimensions('A4', 'portrait')).toEqual({ widthMm: 210, heightMm: 297 });
    expect(paperDimensions('A4', 'landscape')).toEqual({ widthMm: 297, heightMm: 210 });
    expect(paperDimensions('A1', 'landscape')).toEqual({ widthMm: 841, heightMm: 594 });
  });

  it('plots a 20 m line at 1:100 on one A4 landscape sheet', () => {
    const plan = planPlot(docWithLine(20), opts());
    expect(plan.ok).toBe(true);
    // 1 m at 1:100 = 10 mm on paper.
    expect(plan.mmPerUnit).toBeCloseTo(10, 9);
    expect(plan.columns).toBe(1);
    expect(plan.rows).toBe(1);
    expect(plan.sheets).toHaveLength(1);
    expect(formatPlotScale(plan.scaleDenominator)).toBe('1:100');
  });

  it('tiles a long drawing into multiple sheets at a fixed scale', () => {
    // 100 m at 1:100 = 1000 mm. Usable A4 landscape width = 297 - 20 = 277 mm -> 4 columns.
    const plan = planPlot(docWithLine(100), opts());
    expect(plan.ok).toBe(true);
    expect(plan.columns).toBe(4);
    expect(plan.rows).toBe(1);
    expect(plan.sheets).toHaveLength(4);
    expect(plan.sheets.map((s) => s.index)).toEqual([1, 2, 3, 4]);
    expect(plan.sheets.every((s) => s.total === 4)).toBe(true);
    // Sheets advance left to right with equal width.
    const width = plan.sheets[1].maxX - plan.sheets[1].minX;
    expect(plan.sheets[1].minX - plan.sheets[0].minX).toBeCloseTo(width, 6);
    const big = planPlot(docWithLine(400), opts());
    expect(big.ok).toBe(true);
    expect(big.columns).toBe(15);
  });

  it('rejects a scale that needs too many sheets', () => {
    const plan = planPlot(docWithLine(50000), opts({ paper: 'A4', scaleDenominator: 100 }));
    expect(plan.ok).toBe(false);
    expect(plan.error).toMatch(/sheets/);
  });

  it('fits the drawing on one sheet with a computed scale', () => {
    const plan = planPlot(docWithLine(100), opts({ scaleMode: 'fit' }));
    expect(plan.ok).toBe(true);
    expect(plan.sheets).toHaveLength(1);
    // Content width must fit inside the A4 landscape frame minus padding (297 - 20 - 10).
    const contentMm = 100 * plan.mmPerUnit;
    expect(contentMm).toBeLessThanOrEqual(297 - 20 - 10 + 1e-6);
    expect(contentMm).toBeGreaterThan(297 - 20 - 10 - 1);
  });

  it('builds a valid PDF with one page per sheet and the title block text', () => {
    const doc = docWithLine(100);
    const result = plotToPdf(doc, opts());
    expect(result.ok).toBe(true);
    expect(result.pdf).toBeTruthy();
    const { pages } = checkPdfStructure(result.pdf!);
    expect(pages).toBe(4);
    expect(result.pdf!.match(/\/Type \/Page \/Parent/g)).toHaveLength(4);
    expect(result.pdf).toContain('PROJECT: Test Project');
    expect(result.pdf).toContain('DRAWING: Plot test');
    expect(result.pdf).toContain('DRAWING NO.: DWG-001');
    expect(result.pdf).toContain('REV: B');
    expect(result.pdf).toContain('SCALE: 1:100');
    expect(result.pdf).toContain('UNITS: m');
    expect(result.pdf).toContain('SHEET: 1/4');
    expect(result.pdf).toContain('SHEET: 4/4');
  });

  it('plots in monochrome or colour and handles text and circles', () => {
    const doc = new DrawingDocument({ name: 'Colours', units: 'm' });
    const layer = doc.addLayer({ name: 'Red', color: '#ff0000' });
    doc.addEntity({ kind: 'circle', c: { x: 5, y: 5 }, r: 2 }, { layerId: layer.id });
    doc.addEntity({ kind: 'text', at: { x: 1, y: 1 }, text: 'Hello (world)', height: 2, rotation: 0 });
    const mono = plotToPdf(doc, opts({ scaleMode: 'fit', style: 'monochrome' }));
    expect(mono.ok).toBe(true);
    checkPdfStructure(mono.pdf!);
    // Only black strokes and white background in monochrome.
    expect(mono.pdf).toContain('0 0 0 RG');
    expect(mono.pdf).not.toContain('1 0 0 RG');
    const colour = plotToPdf(doc, opts({ scaleMode: 'fit', style: 'colour' }));
    expect(colour.ok).toBe(true);
    checkPdfStructure(colour.pdf!);
    expect(colour.pdf).toContain('1 0 0 RG');
    expect(colour.pdf).toContain('Hello \\(world\\)');
  });

  it('skips hidden layers and rejects an empty drawing', () => {
    const empty = new DrawingDocument({ name: 'Empty' });
    const res = plotToPdf(empty, opts());
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/no visible entities/);

    const doc = new DrawingDocument({ name: 'Hidden', units: 'm' });
    const layer = doc.addLayer({ name: 'Hidden' });
    doc.addEntity({ kind: 'line', a: { x: 0, y: 0 }, b: { x: 10, y: 0 } }, { layerId: layer.id });
    doc.updateLayer(layer.id, { visible: false });
    expect(planPlot(doc, opts()).ok).toBe(false);
  });

  it('warns when the drawing CRS is geographic and rejects bad scale input', () => {
    const doc = docWithLine(10);
    doc.setCrs('EPSG:4326');
    const plan = planPlot(doc, opts({ scaleMode: 'fit' }));
    expect(plan.ok).toBe(true);
    expect(plan.warnings.join(' ')).toMatch(/geographic/);
    const bad = planPlot(doc, opts({ scaleDenominator: 0 }));
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/1:N/);
  });

  it('switches units to centimetres without changing coordinates', () => {
    // 1000 cm = 10 m. At 1:100 that is 100 mm on paper.
    const plan = planPlot(docWithLine(1000, 'cm'), opts());
    expect(plan.ok).toBe(true);
    expect(plan.mmPerUnit).toBeCloseTo(0.1, 9);
  });
});
