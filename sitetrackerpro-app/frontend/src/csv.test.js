import { escapeCsvCell, buildCsv, safeFilePart, parseCsvRows, parseBoqCsv } from './csv';

describe('CSV export helpers', () => {
  test('leaves ordinary values untouched', () => {
    expect(escapeCsvCell('Concrete')).toBe('Concrete');
    expect(escapeCsvCell(42)).toBe('42');
    expect(escapeCsvCell(null)).toBe('');
  });

  test('quotes commas, quotes and line breaks', () => {
    expect(escapeCsvCell('Wall, external')).toBe('"Wall, external"');
    expect(escapeCsvCell('12" pipe')).toBe('"12"" pipe"');
    expect(escapeCsvCell('line one\nline two')).toBe('"line one\nline two"');
  });

  test('builds Excel-friendly CRLF rows', () => {
    expect(buildCsv(['Material', 'Amount'], [
      ['Concrete', 1610100],
      ['Wall, external', '12" pipe']
    ])).toBe('Material,Amount\r\nConcrete,1610100\r\n"Wall, external","12"" pipe"');
  });

  test('creates a stable filename fragment', () => {
    expect(safeFilePart('Bole Tower Phase 1')).toBe('bole-tower-phase-1');
    expect(safeFilePart('  ***  ')).toBe('project');
    expect(safeFilePart(null)).toBe('project');
  });
});

describe('reading a priced BOQ from CSV', () => {
  test('splits quoted cells, CRLF endings and a byte-order mark', () => {
    expect(parseCsvRows('\ufeffa,b\r\n"c, d","e ""quoted"""\r\n')).toEqual([
      ['a', 'b'],
      ['c, d', 'e "quoted"'],
      ['']
    ]);
  });

  test('maps the columns a bill actually uses', () => {
    const result = parseBoqCsv([
      'Item No,Section,Description,Unit,Quantity,Rate',
      '1.3,Blockwork,"Blockwork 200mm hollow blocks, in cement mortar",m2,1240,1850.00'
    ].join('\r\n'));

    expect(result.missing).toEqual([]);
    expect(result.errors).toEqual([]);
    expect(result.items).toEqual([{
      itemNo: '1.3',
      section: 'Blockwork',
      description: 'Blockwork 200mm hollow blocks, in cement mortar',
      unit: 'm2',
      contractQty: 1240,
      rate: 1850
    }]);
  });

  test('reads thousands separators and a currency prefix, and reports a bad number', () => {
    const result = parseBoqCsv([
      'item_no,description,unit,qty,rate',
      '1.1,Excavate to reduce level,m3,"1,240.500","ETB 1,850.00"',
      '1.2,Hardcore filling,m3,lots,300'
    ].join('\n'));

    expect(result.items).toHaveLength(1);
    expect(result.items[0].contractQty).toBe(1240.5);
    expect(result.items[0].rate).toBe(1850);
    expect(result.errors).toEqual([{ row: 3, message: 'Missing or unreadable: quantity.' }]);
  });

  test('names the columns it needs when the header is not recognised', () => {
    const result = parseBoqCsv('code,what,how much\n1.1,Do the thing,10');
    expect(result.items).toEqual([]);
    expect(result.missing).toEqual(['itemNo', 'description', 'unit', 'contractQty', 'rate']);
  });

  test('says so when there is nothing in the file', () => {
    expect(parseBoqCsv('').missing).toEqual(['any content']);
    expect(parseBoqCsv('\r\n \r\n').items).toEqual([]);
  });
});
