// CSV helpers for the export buttons (quantity survey and bill of materials).
// Kept separate from the screens so the escaping can be tested on its own.

// A cell needs quoting when it contains a delimiter, a quote, or a line break.
export const escapeCsvCell = (value) => {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

// Builds a CRLF-delimited CSV (CRLF is what Excel expects).
export const buildCsv = (headers, rows) =>
  [headers, ...rows].map(row => row.map(escapeCsvCell).join(',')).join('\r\n');

// Filename-safe fragment: "Bole Tower Phase 1" -> "bole-tower-phase-1".
export const safeFilePart = (value) =>
  String(value || 'project')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'project';

// YYYY-MM-DD, so exported files sort chronologically.
export const todayStamp = () => new Date().toISOString().slice(0, 10);

// Triggers a browser download. The leading BOM makes Excel read the file as
// UTF-8, which matters for values like "m³".
export const downloadCsv = (filename, csv) => {
  const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');

  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
};

// ==================== READING A PRICED BOQ BACK IN ====================
// A quantity surveyor's bill arrives as a spreadsheet exported to CSV, and its columns are named
// however that office names them. These helpers turn the file into the same objects the BOQ form
// posts, so the server validates one shape only and the browser can show a preview before
// anything is written.

// Splits a CSV document into rows of cells. Handles quoted fields (a quoted cell may contain
// commas, quotes and line breaks), CRLF or LF endings, and a leading byte-order mark.
export const parseCsvRows = (text) => {
  const source = String(text === null || text === undefined ? '' : text).replace(/^\ufeff/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') { cell += '"'; index += 1; } else { quoted = false; }
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"') { quoted = true; continue; }
    if (char === ',') { row.push(cell); cell = ''; continue; }
    if (char === '\r') continue;
    if (char === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; continue; }
    cell += char;
  }
  row.push(cell);
  rows.push(row);
  return rows;
};

const normaliseHeader = value => String(value || '').trim().toLowerCase().replace(/\s+/g, ' ').replace(/:$/, '');

const BOQ_HEADER_ALIASES = {
  itemNo: ['item no', 'item_no', 'itemno', 'item number', 'item', 'no', 'no.'],
  section: ['section', 'trade', 'element', 'group'],
  description: ['description', 'item description', 'desc', 'work item'],
  unit: ['unit', 'uom', 'units', 'measure'],
  contractQty: ['qty', 'quantity', 'contract qty', 'contract_qty', 'contract quantity'],
  rate: ['rate', 'unit rate', 'unit_rate', 'unit price', 'price']
};

export const BOQ_CSV_HEADERS = ['item_no', 'section', 'description', 'unit', 'qty', 'rate'];

// "1,240.00", "ETB 1 850" and "(5)" all appear in real bills. Everything that is not a digit, a
// decimal point or a sign is dropped; a value that still will not parse returns NaN and the row
// is reported rather than guessed at.
const numberFromCell = (value) => {
  const text = String(value === null || value === undefined ? '' : value).trim();
  if (text === '') return NaN;
  const negative = /^\(.*\)$/.test(text);
  const cleaned = text.replace(/[^0-9.-]/g, '');
  // "lots", "tbc" and "-" leave nothing (or a bare sign) behind; they are not zero.
  if (!/[0-9]/.test(cleaned)) return NaN;
  const number = Number(cleaned);
  if (!Number.isFinite(number)) return NaN;
  return negative ? -Math.abs(number) : number;
};

/**
 * Parses a priced BOQ CSV into rows ready for `POST /boq/import`.
 *
 * Returns `{ items, errors, missing, headers }`:
 *   missing  the required columns the file does not have (the header is not recognised);
 *   errors   one entry per data row that cannot be imported, with its line number;
 *   items    the rows that are ready, which is what the preview shows.
 */
export const parseBoqCsv = (text) => {
  const table = parseCsvRows(text).filter(cells => cells.some(cell => String(cell).trim() !== ''));
  if (table.length === 0) {
    return { items: [], errors: [], missing: ['any content'], headers: [] };
  }

  const headers = table[0];
  const columns = headers.map(normaliseHeader);
  const at = {};
  Object.entries(BOQ_HEADER_ALIASES).forEach(([key, aliases]) => {
    const found = columns.findIndex(cell => aliases.includes(cell));
    if (found >= 0) at[key] = found;
  });

  const required = ['itemNo', 'description', 'unit', 'contractQty', 'rate'];
  const missing = required.filter(key => at[key] === undefined);
  if (missing.length > 0) {
    return { items: [], errors: [], missing, headers };
  }

  const items = [];
  const errors = [];

  table.slice(1).forEach((cells, offset) => {
    const cell = key => (at[key] === undefined ? '' : String(cells[at[key]] === undefined ? '' : cells[at[key]]).trim());
    const itemNo = cell('itemNo');
    const description = cell('description');
    const unit = cell('unit');
    const contractQty = numberFromCell(cells[at.contractQty]);
    const rate = numberFromCell(cells[at.rate]);

    const problems = [];
    if (!itemNo) problems.push('item number');
    if (!description) problems.push('description');
    if (!unit) problems.push('unit');
    if (!Number.isFinite(contractQty) || contractQty < 0) problems.push('quantity');
    if (!Number.isFinite(rate) || rate < 0) problems.push('rate');

    if (problems.length > 0) {
      errors.push({ row: offset + 2, message: 'Missing or unreadable: ' + problems.join(', ') + '.' });
      return;
    }

    items.push({
      itemNo,
      section: cell('section') || null,
      description,
      unit,
      contractQty,
      rate
    });
  });

  return { items, errors, missing: [], headers };
};
