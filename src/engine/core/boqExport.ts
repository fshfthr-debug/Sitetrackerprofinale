import type { BoqItem } from './boq';
import { boqItemError, formatBoqQuantity } from './boq';

function assertValidBoq(items: readonly BoqItem[]): void {
  items.forEach((item, index) => {
    if (!item || typeof item !== 'object') {
      throw new Error(`Invalid BOQ item at row ${index + 1}: item is missing.`);
    }
    const error = boqItemError(item);
    if (error) {
      throw new Error(`Invalid BOQ item "${item.code ?? `row ${index + 1}`}": ${error}.`);
    }
  });
}

export function csvCell(value: unknown): string {
  const text = String(value ?? '');
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Escape text cells and block spreadsheet formulas. Numeric cells are left unchanged. */
export function csvText(value: unknown): string {
  const text = String(value ?? '');
  return csvCell(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text);
}

/** Serialize BOQ items to CSV with formatted quantities. Rejects invalid items. */
export function serializeBoqCsv(items: readonly BoqItem[], warnings: readonly string[] = []): string {
  assertValidBoq(items);
  const header = ['Code', 'Category', 'Description', 'Unit', 'Quantity', 'Source', 'Method'].join(',');
  const rows = items.map((item) =>
    [
      csvText(item.code),
      csvText(item.category),
      csvText(item.description),
      csvText(item.unit),
      csvCell(formatBoqQuantity(item)),
      csvText(item.source),
      csvText(item.method ?? ''),
    ].join(','),
  );
  const body = [header, ...rows].join('\n');
  if (warnings.length === 0) return body;
  return `${body}\n${warnings.map((w) => `# WARNING: ${String(w).replace(/[\r\n]+/g, ' ')}`).join('\n')}`;
}

/** Serialize BOQ items to JSON. Raw quantity keeps full precision; displayQuantity is for reading. */
export function serializeBoqJson(
  items: readonly BoqItem[],
  drawingName = 'Drawing',
  exportedAt = new Date().toISOString(),
  warnings: readonly string[] = [],
): string {
  assertValidBoq(items);
  const data = {
    drawingName,
    exportedAt,
    note: 'quantity is the full stored value. displayQuantity is rounded for reading.',
    warnings: warnings.map((w) => String(w)),
    items: items.map((item) => ({
      ...item,
      displayQuantity: formatBoqQuantity(item),
    })),
  };
  return JSON.stringify(data, null, 2);
}

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Build a print-ready HTML document for the PDF export. Rejects invalid items. */
export function buildBoqPrintHtml(items: readonly BoqItem[], drawingName = 'Drawing', warnings: readonly string[] = []): string {
  assertValidBoq(items);
  const rows = items
    .map(
      (item) =>
        `<tr><td>${escapeHtml(item.code)}</td><td>${escapeHtml(item.category)}</td><td>${escapeHtml(item.description)}</td><td>${escapeHtml(item.unit)}</td><td class="num">${escapeHtml(formatBoqQuantity(item))}</td><td>${escapeHtml(item.source)}</td><td>${escapeHtml(item.method ?? '')}</td></tr>`,
    )
    .join('');
  const warningBlock = warnings.length
    ? `<div class="warnings"><h3>Discrepancies and warnings</h3><ul>${warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join('')}</ul></div>`
    : '';
  return `<!doctype html><html><head><meta charset="utf-8"><title>Bill of Quantities</title><style>@page{size:landscape;margin:12mm}body{font-family:Arial,sans-serif;color:#111}h1{font-size:18px;margin:0 0 4px}h2{font-size:12px;font-weight:normal;margin:0 0 12px;color:#444}table{border-collapse:collapse;width:100%;table-layout:fixed}thead{display:table-header-group}tr{page-break-inside:avoid}th,td{border:1px solid #999;padding:4px 6px;font-size:12px;text-align:left;vertical-align:top;word-wrap:break-word}th{background:#eee}th:nth-child(1),td:nth-child(1){width:9%}th:nth-child(2),td:nth-child(2){width:10%}th:nth-child(3),td:nth-child(3){width:24%}th:nth-child(4),td:nth-child(4){width:7%}th:nth-child(5),td:nth-child(5){width:10%}th:nth-child(6),td:nth-child(6){width:22%}th:nth-child(7),td:nth-child(7){width:18%}th.num,td.num{text-align:right;white-space:nowrap}.warnings{margin-top:12px;font-size:11px;color:#7a2e00}.warnings h3{font-size:12px;margin:0 0 4px}</style></head><body><h1>Bill of Quantities</h1><h2>${escapeHtml(drawingName)}</h2><table><thead><tr><th>Code</th><th>Category</th><th>Description</th><th>Unit</th><th class="num">Quantity</th><th>Source</th><th>Method</th></tr></thead><tbody>${rows}</tbody></table>${warningBlock}</body></html>`;
}
