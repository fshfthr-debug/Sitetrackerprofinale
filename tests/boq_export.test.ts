import { describe, it, expect } from 'vitest';
import type { BoqItem } from '../src/engine/core/boq';
import { formatBoqQuantity, boqItemError } from '../src/engine/core/boq';
import { serializeBoqCsv, serializeBoqJson, buildBoqPrintHtml } from '../src/engine/core/boqExport';

function item(overrides: Partial<BoqItem> = {}): BoqItem {
  return {
    id: 'boq-1',
    code: 'PV-BASE',
    category: 'Pavement',
    description: 'Corridor "C" pavement layer "Base"',
    unit: 'm3',
    quantity: 105.456789012345,
    source: 'corridor:c1:assembly:asm1:layer:base',
    method: 'plan-area x thickness',
    ...overrides,
  };
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  rows.push(row);
  return rows;
}

describe('BOQ JSON export', () => {
  it('keeps full stored precision and adds a separate display quantity', () => {
    const data = item();
    const parsed = JSON.parse(serializeBoqJson([data], 'Test Drawing', '2026-01-01T00:00:00.000Z'));
    expect(parsed.drawingName).toBe('Test Drawing');
    expect(parsed.exportedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(parsed.note).toContain('full stored value');
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0].quantity).toBe(105.456789012345);
    expect(parsed.items[0].displayQuantity).toBe('105.46');
    expect(parsed.items[0].source).toBe(data.source);
    expect(parsed.items[0].method).toBe(data.method);
    expect(parsed.items[0].description).toBe(data.description);
    expect(parsed.items[0].unit).toBe('m3');
    expect(JSON.parse(serializeBoqJson([data], 'Test Drawing', '2026-01-01T00:00:00.000Z'))).toEqual(parsed);
  });

  it('preserves negative, tiny, large, integer and zero quantities', () => {
    const parsed = JSON.parse(
      serializeBoqJson([
        item({ code: 'A', unit: 'm3', category: 'Earthwork', quantity: -700 }),
        item({ code: 'B', unit: 'm3', category: 'Pavement', quantity: 1e-7 }),
        item({ code: 'C', unit: 'm3', category: 'Pavement', quantity: 12345678.904 }),
        item({ code: 'D', unit: 'm', category: 'Corridor', quantity: 100 }),
        item({ code: 'E', unit: 'count', category: 'Survey', quantity: 0 }),
      ]),
    );
    expect(parsed.items.map((row: any) => row.quantity)).toEqual([-700, 1e-7, 12345678.904, 100, 0]);
    expect(parsed.items.map((row: any) => row.displayQuantity)).toEqual(['-700', '1e-7', '12345678.9', '100', '0']);
  });

  it('exports an empty BOQ with empty items and metadata', () => {
    const parsed = JSON.parse(serializeBoqJson([], 'Empty', '2026-01-01T00:00:00.000Z'));
    expect(parsed.drawingName).toBe('Empty');
    expect(parsed.exportedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(parsed.items).toEqual([]);
  });
});

describe('BOQ CSV export', () => {
  it('uses formatted quantities', () => {
    const rows = parseCsv(
      serializeBoqCsv([
        item({ quantity: 105.456789012345 }),
        item({ code: 'X', unit: 'm3', category: 'Earthwork', quantity: -0.04 }),
        item({ code: 'Y', unit: 'm', category: 'Corridor', quantity: 0.001 }),
        item({ code: 'Z', unit: 'count', category: 'Survey', quantity: 7 }),
        item({ code: 'W', unit: 'm3', category: 'Pavement', quantity: 0 }),
      ]),
    );
    expect(rows[0]).toEqual(['Code', 'Category', 'Description', 'Unit', 'Quantity', 'Source', 'Method']);
    expect(rows.slice(1).map((r) => r[4])).toEqual(['105.46', '-0.04', '0.001', '7', '0']);
    expect(rows[1][3]).toBe('m3');
  });

  it('escapes commas, quotes and line breaks in descriptions', () => {
    const desc = 'Layer "A", base\nsecond line';
    const csv = serializeBoqCsv([item({ description: desc })]);
    expect(csv).toContain('"Layer ""A"", base\nsecond line"');
    const rows = parseCsv(csv);
    expect(rows).toHaveLength(2);
    expect(rows[1][2]).toBe(desc);
  });

  it('prefixes text cells that could start a spreadsheet formula', () => {
    const rows = parseCsv(
      serializeBoqCsv([
        item({
          code: '=CMD',
          description: '+SUM(A1:A2)',
          source: '-1+1',
          method: '@import',
          quantity: -12.5,
        }),
      ]),
    );
    expect(rows[1].slice(0, 4)).toEqual(["'=CMD", 'Pavement', "'+SUM(A1:A2)", 'm3']);
    expect(rows[1][4]).toBe('-12.5');
    expect(rows[1][5]).toBe("'-1+1");
    expect(rows[1][6]).toBe("'@import");
  });

  it('escapes formula-like text that also needs CSV quoting', () => {
    const rows = parseCsv(serializeBoqCsv([item({ description: '=HYPERLINK("http://x","y")' })]));
    expect(rows[1][2]).toBe('\'=HYPERLINK("http://x","y")');
  });

  it('exports only the header for an empty BOQ', () => {
    expect(serializeBoqCsv([])).toBe('Code,Category,Description,Unit,Quantity,Source,Method');
  });
});

describe('BOQ PDF print HTML', () => {
  it('escapes text, shows heading, units and formatted quantities', () => {
    const html = buildBoqPrintHtml(
      [item({ description: 'Layer <A> & "B"', quantity: -12.345, unit: 'm3' })],
      'Test <Drawing>',
    );
    expect(html).toContain('<h1>Bill of Quantities</h1>');
    expect(html).toContain('Test &lt;Drawing&gt;');
    expect(html).toContain('Layer &lt;A&gt; &amp; &quot;B&quot;');
    expect(html).toContain('<th>Unit</th>');
    expect(html).toContain('<td class="num">-12.35</td>');
    expect(html).toContain('@page{size:landscape');
  });
});

describe('panel and export display agreement', () => {
  it('uses the same formatted value in panel, CSV, JSON and PDF', () => {
    const entries = [
      item({ code: 'A', quantity: 105.456789012345 }),
      item({ code: 'B', unit: 'm3', category: 'Earthwork', quantity: 700.46 }),
      item({ code: 'C', unit: 'm', category: 'Corridor', quantity: 100 }),
      item({ code: 'D', unit: 'count', category: 'Survey', quantity: 12 }),
    ];
    const csvRows = parseCsv(serializeBoqCsv(entries));
    const json = JSON.parse(serializeBoqJson(entries));
    const html = buildBoqPrintHtml(entries);
    entries.forEach((entry, index) => {
      const shown = formatBoqQuantity(entry);
      expect(csvRows[index + 1][4]).toBe(shown);
      expect(json.items[index].displayQuantity).toBe(shown);
      expect(html).toContain(`<td class="num">${shown}</td>`);
    });
  });
});

describe('invalid BOQ quantities', () => {
  const invalidCases: { name: string; bad: Partial<BoqItem> }[] = [
    { name: 'NaN', bad: { quantity: NaN } },
    { name: 'Infinity', bad: { quantity: Infinity } },
    { name: '-Infinity', bad: { quantity: -Infinity } },
    { name: 'missing quantity', bad: { quantity: undefined as any } },
    { name: 'non-numeric quantity', bad: { quantity: '12' as any } },
    { name: 'unsupported unit', bad: { unit: 'xyz' } },
    { name: 'missing unit', bad: { unit: undefined as any } },
  ];

  for (const { name, bad } of invalidCases) {
    it(`flags ${name} in the panel and rejects all exports`, () => {
      const badItem = item(bad);
      expect(boqItemError(badItem)).not.toBeNull();
      expect(formatBoqQuantity(badItem)).toBe('Invalid');
      expect(() => serializeBoqCsv([badItem])).toThrow(/Invalid BOQ item/);
      expect(() => serializeBoqJson([badItem])).toThrow(/Invalid BOQ item/);
      expect(() => buildBoqPrintHtml([badItem])).toThrow(/Invalid BOQ item/);
    });
  }

  it('treats zero as valid and distinct from invalid', () => {
    const zero = item({ quantity: 0 });
    expect(boqItemError(zero)).toBeNull();
    expect(formatBoqQuantity(zero)).toBe('0');
    expect(() => serializeBoqJson([zero])).not.toThrow();
    expect(JSON.parse(serializeBoqJson([zero])).items[0].quantity).toBe(0);
  });

  it('rejects a BOQ with any invalid item', () => {
    expect(() => serializeBoqCsv([item(), item({ quantity: NaN })])).toThrow(/Invalid BOQ item/);
  });
});
