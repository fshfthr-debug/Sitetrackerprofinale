/**
 * Construction cost report exports (CSV, JSON, print-ready HTML/PDF).
 * Full-precision numbers stay in memory and JSON; rounding is for display and CSV only.
 */
import { formatBoqQuantity } from './boq';
import { csvCell, csvText, escapeHtml } from './boqExport';
import {
  formatCostNumber,
  type CostRow,
  type CostSummary,
} from './costing';

export const COST_REPORT_NOTES = [
  'Rates are user-entered or taken from the project rate library. No live market prices are included.',
  'Missing-rate, invalid and stale items are warnings. The grand total is incomplete when warnings are present.',
  'Percentage order: overhead on direct cost; profit on direct cost plus overhead; contingency on direct cost plus overhead plus profit; each tax on the pre-tax total. Taxes are additive.',
  'Overhead, profit and contingency percentages apply to the whole project. Taxes are listed separately and are added to the pre-tax total.',
  'Rate library changes do not change existing estimates. Each estimate keeps a rate snapshot.',
  'Quantities come from the drawing BOQ when a rate is applied or when estimates are recalculated.',
  'Calculations use full numeric precision. Display and exports round amounts to the configured number of decimals.',
];

function rowBoqQuantityText(row: CostRow): string {
  if (!Number.isFinite(row.quantity)) return 'Invalid';
  return formatBoqQuantity({ quantity: row.quantity, unit: row.unit, category: row.category });
}

function rowEstimatedQuantityText(row: CostRow): string {
  if (row.estimatedQuantity === null || !Number.isFinite(row.estimatedQuantity)) return '';
  return formatBoqQuantity({ quantity: row.estimatedQuantity, unit: row.unit, category: row.category });
}

function statusLabel(status: CostRow['status']): string {
  if (status === 'missing-rate') return 'Missing rate';
  if (status === 'invalid') return 'Invalid';
  if (status === 'stale') return 'Stale';
  return 'OK';
}

function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function amountText(value: number, decimals: number): string {
  return Number.isFinite(value) ? formatCostNumber(value, decimals) : '';
}

/** CSV construction cost report with all 16 columns on every row for simple spreadsheet use. */
export function serializeCostCsv(summary: CostSummary, drawingName = 'Drawing', projectId: string | null = null): string {
  const d = summary.roundingDecimals;
  const header = [
    'Section',
    'Code',
    'Category',
    'Description',
    'Unit',
    'BOQ Quantity',
    'Estimated Quantity',
    'Unit Rate',
    'Total',
    'Status',
    'Currency',
    'Rate Source',
    'Reference Date',
    'Cost Code',
    'Notes',
    'Assumptions',
  ].join(',');
  const rows: string[] = [];
  for (const row of summary.rows) {
    const est = row.estimate;
    rows.push(
      [
        csvText('Item'),
        csvText(row.code),
        csvText(row.category),
        csvText(row.description),
        csvText(row.unit),
        csvCell(rowBoqQuantityText(row)),
        csvCell(rowEstimatedQuantityText(row)),
        csvCell(row.unitRate === null ? '' : amountText(row.unitRate, d)),
        csvCell(row.total === null ? '' : amountText(row.total, d)),
        csvText(statusLabel(row.status)),
        csvText(summary.currency),
        csvText(est?.rateSource ?? ''),
        csvText(est?.referenceDate ?? ''),
        csvText(est?.costCode ?? ''),
        csvText(est?.notes ?? ''),
        csvText(est?.assumptions ?? ''),
      ].join(','),
    );
  }
  const summaryRow = (description: string, total = '', extra: { status?: string; referenceDate?: string; currency?: string } = {}) => {
    const cols = [
      csvText('Summary'),
      '',
      '',
      csvText(description),
      '',
      '',
      '',
      '',
      total === '' ? '' : csvCell(total),
      csvText(extra.status ?? ''),
      csvText(extra.currency ?? ''),
      '',
      csvText(extra.referenceDate ?? ''),
      '',
      '',
      '',
    ];
    return cols.join(',');
  };
  rows.push(summaryRow('Project / drawing', '', { currency: summary.currency }));
  if (projectId) rows.push(summaryRow('Project ID', '', { referenceDate: projectId }));
  rows.push(summaryRow('Drawing name', '', { referenceDate: drawingName }));
  rows.push(summaryRow('Currency', '', { currency: summary.currency }));
  rows.push(summaryRow('Estimate date', '', { referenceDate: summary.estimateDate ?? 'Not recorded' }));
  rows.push(summaryRow('Estimate status', '', { status: summary.complete ? 'Complete' : 'Incomplete' }));
  rows.push(summaryRow('Direct subtotal', amountText(summary.directSubtotal, d)));
  rows.push(summaryRow(`Overhead (${summary.overheadPct}%)`, amountText(summary.overhead, d)));
  rows.push(summaryRow(`Profit (${summary.profitPct}%)`, amountText(summary.profit, d)));
  rows.push(summaryRow(`Contingency (${summary.contingencyPct}%)`, amountText(summary.contingency, d)));
  rows.push(summaryRow('Pre-tax total', amountText(summary.preTaxTotal, d)));
  for (const tax of summary.taxes) {
    rows.push(summaryRow(`Tax: ${tax.name} (${tax.percent}%)`, amountText(tax.amount, d)));
  }
  rows.push(summaryRow('Tax total', amountText(summary.taxTotal, d)));
  rows.push(summaryRow('Grand total', amountText(summary.grandTotal, d)));
  for (const warning of summary.warnings) rows.push(summaryRow(`Warning: ${warning.message}`));
  for (const note of COST_REPORT_NOTES) rows.push(summaryRow(`Note: ${note}`));
  return [header, ...rows].join('\n');
}

/** JSON cost report. Stored numbers stay at full precision; display fields are strings for reading. */
export function serializeCostJson(
  summary: CostSummary,
  drawingName = 'Drawing',
  exportedAt = new Date().toISOString(),
  projectId: string | null = null,
): string {
  const d = summary.roundingDecimals;
  const data = {
    format: 'SiteTrackerPro.CostReport',
    version: 1,
    drawingName,
    projectId: projectId ?? null,
    exportedAt,
    currency: summary.currency,
    estimateDate: summary.estimateDate,
    roundingDecimals: d,
    complete: summary.complete,
    settings: {
      currency: summary.settings.currency,
      overheadPct: summary.settings.overheadPct,
      profitPct: summary.settings.profitPct,
      contingencyPct: summary.settings.contingencyPct,
      taxes: summary.settings.taxes.map((t) => ({ id: t.id, name: t.name, percent: t.percent })),
      roundingDecimals: summary.settings.roundingDecimals,
    },
    percentageOrder: [
      'directSubtotal = sum(boqQuantity x unitRate)',
      'overhead = directSubtotal x overheadPct',
      'profit = (directSubtotal + overhead) x profitPct',
      'contingency = (directSubtotal + overhead + profit) x contingencyPct',
      'preTaxTotal = directSubtotal + overhead + profit + contingency',
      'eachTax = preTaxTotal x taxPercent; taxes are additive',
      'grandTotal = preTaxTotal + taxTotal',
    ],
    items: summary.rows.map((row) => ({
      itemId: row.itemId,
      code: row.code,
      category: row.category,
      description: row.description,
      unit: row.unit,
      quantity: finiteOrNull(row.quantity),
      estimatedQuantity: finiteOrNull(row.estimatedQuantity),
      unitRate: finiteOrNull(row.unitRate),
      total: finiteOrNull(row.total),
      status: row.status,
      displayQuantity: rowBoqQuantityText(row),
      displayEstimatedQuantity: rowEstimatedQuantityText(row),
      displayUnitRate: row.unitRate === null ? '' : amountText(row.unitRate, d),
      displayTotal: row.total === null ? '' : amountText(row.total, d),
      rateId: row.estimate?.rateId ?? null,
      rateName: row.estimate?.rateName ?? '',
      rateSource: row.estimate?.rateSource ?? '',
      referenceDate: row.estimate?.referenceDate ?? '',
      costCode: row.estimate?.costCode ?? '',
      notes: row.estimate?.notes ?? '',
      assumptions: row.estimate?.assumptions ?? '',
      components: (row.estimate?.components ?? []).map((c) => ({
        id: c.id,
        kind: c.kind,
        name: c.name,
        quantity: finiteOrNull(c.quantity),
        unit: c.unit,
        rate: finiteOrNull(c.rate),
        note: c.note ?? '',
      })),
      warnings: row.warnings.map((w) => ({ kind: w.kind, message: w.message })),
    })),
    totals: {
      directSubtotal: finiteOrNull(summary.directSubtotal),
      overheadPct: summary.overheadPct,
      overhead: finiteOrNull(summary.overhead),
      profitPct: summary.profitPct,
      profit: finiteOrNull(summary.profit),
      contingencyPct: summary.contingencyPct,
      contingency: finiteOrNull(summary.contingency),
      preTaxTotal: finiteOrNull(summary.preTaxTotal),
      taxes: summary.taxes.map((t) => ({ name: t.name, percent: t.percent, amount: finiteOrNull(t.amount) })),
      taxTotal: finiteOrNull(summary.taxTotal),
      grandTotal: finiteOrNull(summary.grandTotal),
    },
    byCategory: summary.byCategory.map((c) => ({ category: c.category, amount: finiteOrNull(c.amount) })),
    costDrivers: summary.costDrivers.map((c) => ({
      itemId: c.itemId,
      code: c.code,
      description: c.description,
      total: finiteOrNull(c.total),
      sharePct: finiteOrNull(c.sharePct),
    })),
    counts: {
      items: summary.rows.length,
      missingRate: summary.missingRateCount,
      invalid: summary.invalidCount,
      stale: summary.staleCount,
      orphans: summary.orphanCount,
    },
    warnings: summary.warnings.map((w) => ({ kind: w.kind, itemId: w.itemId ?? null, code: w.code ?? null, message: w.message })),
    assumptionsAndLimitations: COST_REPORT_NOTES,
  };
  return JSON.stringify(data, null, 2);
}

function analysisRowsHtml(summary: CostSummary): string {
  const d = summary.roundingDecimals;
  const rows: string[] = [];
  for (const row of summary.rows) {
    const est = row.estimate;
    if (!est) continue;
    const sourceBits = [
      est.rateName ? `Rate: ${escapeHtml(est.rateName)}` : '',
      est.rateSource ? `Source: ${escapeHtml(est.rateSource)}` : '',
      est.referenceDate ? `Reference date: ${escapeHtml(est.referenceDate)}` : '',
      est.costCode ? `Cost code: ${escapeHtml(est.costCode)}` : '',
    ].filter(Boolean);
    if (est.components.length) {
      rows.push(
        `<tr class="item-head"><td colspan="7">${escapeHtml(row.code)} — ${escapeHtml(row.description)}</td></tr>`,
      );
      for (const c of est.components) {
        const amount = Number.isFinite(c.quantity) && Number.isFinite(c.rate) ? c.quantity * c.rate : NaN;
        rows.push(
          `<tr><td>${escapeHtml(c.kind)}</td><td>${escapeHtml(c.name)}</td><td class="num">${escapeHtml(Number.isFinite(c.quantity) ? String(Number(c.quantity.toPrecision(8))) : 'Invalid')}</td><td>${escapeHtml(c.unit)}</td><td class="num">${escapeHtml(amountText(c.rate, d))}</td><td class="num">${escapeHtml(amountText(amount, d))}</td><td>${escapeHtml(c.note ?? '')}</td></tr>`,
        );
      }
      if (sourceBits.length) rows.push(`<tr class="meta"><td colspan="7">${sourceBits.join(' · ')}</td></tr>`);
    } else if (sourceBits.length) {
      rows.push(
        `<tr class="item-head"><td colspan="7">${escapeHtml(row.code)} — ${escapeHtml(row.description)}</td></tr><tr class="meta"><td colspan="7">${sourceBits.join(' · ')} · Direct unit rate ${escapeHtml(amountText(est.unitRate, d))} ${escapeHtml(summary.currency)}</td></tr>`,
      );
    }
    if (est.notes || est.assumptions) {
      rows.push(
        `<tr class="meta"><td colspan="7">${est.notes ? `Notes: ${escapeHtml(est.notes)}` : ''}${est.notes && est.assumptions ? ' · ' : ''}${est.assumptions ? `Assumptions: ${escapeHtml(est.assumptions)}` : ''}</td></tr>`,
      );
    }
  }
  return rows.join('');
}

/** Print-ready HTML report for PDF export. Incomplete items are clearly listed, not hidden. */
export function buildCostPrintHtml(
  summary: CostSummary,
  drawingName = 'Drawing',
  exportedAt = new Date().toISOString(),
  projectId: string | null = null,
): string {
  const d = summary.roundingDecimals;
  const currency = escapeHtml(summary.currency);
  const itemRows = summary.rows
    .map(
      (row) =>
        `<tr><td>${escapeHtml(row.code)}</td><td>${escapeHtml(row.category)}</td><td>${escapeHtml(row.description)}</td><td>${escapeHtml(row.unit)}</td><td class="num">${escapeHtml(rowBoqQuantityText(row))}</td><td class="num">${escapeHtml(row.estimatedQuantity === null ? '' : rowEstimatedQuantityText(row))}</td><td class="num">${escapeHtml(row.unitRate === null ? '' : amountText(row.unitRate, d))}</td><td class="num">${escapeHtml(row.total === null ? '' : amountText(row.total, d))}</td><td>${escapeHtml(statusLabel(row.status))}</td></tr>`,
    )
    .join('');
  const warningsHtml = summary.warnings.length
    ? `<div class="warnings"><h3>Warnings — estimate is incomplete</h3><ul>${summary.warnings.map((w) => `<li>${escapeHtml(w.message)}</li>`).join('')}</ul></div>`
    : '';
  const taxRows = summary.taxes
    .map((t) => `<tr><td>${escapeHtml(t.name)} (${escapeHtml(t.percent)}%)</td><td class="num">${escapeHtml(amountText(t.amount, d))}</td></tr>`)
    .join('');
  const summaryRows = [
    ['Direct cost subtotal', summary.directSubtotal],
    [`Overhead (${summary.overheadPct}%)`, summary.overhead],
    [`Contractor profit (${summary.profitPct}%)`, summary.profit],
    [`Contingency (${summary.contingencyPct}%)`, summary.contingency],
    ['Pre-tax total', summary.preTaxTotal],
  ]
    .map(([label, amount]) => `<tr><td>${escapeHtml(label)}</td><td class="num">${escapeHtml(amountText(amount as number, d))}</td></tr>`)
    .join('');
  const categoryRows = summary.byCategory
    .map((c) => `<tr><td>${escapeHtml(c.category)}</td><td class="num">${escapeHtml(amountText(c.amount, d))}</td></tr>`)
    .join('');
  const driverRows = summary.costDrivers
    .map((c) => `<tr><td>${escapeHtml(c.code)}</td><td>${escapeHtml(c.description)}</td><td class="num">${escapeHtml(amountText(c.total, d))}</td><td class="num">${escapeHtml(Number.isFinite(c.sharePct) ? c.sharePct.toFixed(1) : '')}%</td></tr>`)
    .join('');
  const analysis = analysisRowsHtml(summary);
  const metaBits = [
    `Drawing: ${escapeHtml(drawingName)}`,
    projectId ? `Project ID: ${escapeHtml(projectId)}` : '',
    `Estimate date: ${escapeHtml(summary.estimateDate ?? 'Not recorded')}`,
    `Report generated: ${escapeHtml(exportedAt)}`,
    `Currency: ${currency}`,
    `Rounding: ${d} decimal place(s)`,
    summary.complete ? 'Status: Complete' : 'Status: Incomplete',
  ].filter(Boolean);
  return `<!doctype html><html><head><meta charset="utf-8"><title>Construction Cost Report</title><style>
@page{size:landscape;margin:12mm}
body{font-family:Arial,sans-serif;color:#111;font-size:12px}
h1{font-size:19px;margin:0 0 4px}
h2{font-size:14px;margin:18px 0 6px;border-bottom:1px solid #999;padding-bottom:3px}
h3{font-size:12.5px;margin:10px 0 4px}
.meta{color:#333;line-height:1.55;margin-bottom:8px}
table{border-collapse:collapse;width:100%;table-layout:fixed;margin-bottom:8px}
thead{display:table-header-group}
tr{page-break-inside:avoid}
th,td{border:1px solid #999;padding:4px 6px;font-size:11px;text-align:left;vertical-align:top;word-wrap:break-word}
th{background:#eee}
th.num,td.num{text-align:right;white-space:nowrap}
.warnings{border:1px solid #b45309;background:#fff7e6;color:#7a3600;padding:8px 10px;margin:8px 0}
.warnings h3{margin:0 0 4px}
.warnings ul{margin:0;padding-left:18px}
ul.notes{padding-left:18px;line-height:1.5}
.totals td:first-child{width:70%}
.totals tr.grand td{font-weight:bold;font-size:13px;background:#f2f2f2}
table.items th:nth-child(1),table.items td:nth-child(1){width:8%}
table.items th:nth-child(2),table.items td:nth-child(2){width:10%}
table.items th:nth-child(3),table.items td:nth-child(3){width:27%}
table.items th:nth-child(4),table.items td:nth-child(4){width:6%}
table.items th:nth-child(5),table.items td:nth-child(5){width:10%}
table.items th:nth-child(6),table.items td:nth-child(6){width:10%}
table.items th:nth-child(7),table.items td:nth-child(7){width:10%}
table.items th:nth-child(8),table.items td:nth-child(8){width:11%}
table.items th:nth-child(9),table.items td:nth-child(9){width:8%}
tr.item-head td{background:#f4f4f4;font-weight:bold}
tr.meta td{color:#444;font-style:italic}
</style></head><body>
<h1>Construction Cost Report</h1>
<div class="meta">${metaBits.join(' · ')}</div>
${warningsHtml}
<h2>Bill of Quantities and Cost</h2>
<table class="items"><thead><tr><th>Code</th><th>Category</th><th>Description</th><th>Unit</th><th class="num">BOQ Qty</th><th class="num">Est. Qty</th><th class="num">Unit Rate</th><th class="num">Total (${currency})</th><th>Status</th></tr></thead><tbody>${itemRows || '<tr><td colspan="9">No BOQ items.</td></tr>'}</tbody></table>
<h2>Cost Summary</h2>
<table class="totals"><tbody>${summaryRows}${taxRows}${summaryRows ? '' : ''}<tr><td>Tax total</td><td class="num">${escapeHtml(amountText(summary.taxTotal, d))}</td></tr><tr class="grand"><td>Grand total (${currency})</td><td class="num">${escapeHtml(amountText(summary.grandTotal, d))}</td></tr></tbody></table>
${analysis ? `<h2>Unit Rate Analysis</h2><table><thead><tr><th>Kind</th><th>Component</th><th class="num">Quantity</th><th>Unit</th><th class="num">Rate (${currency})</th><th class="num">Amount (${currency})</th><th>Note</th></tr></thead><tbody>${analysis}</tbody></table>` : ''}
${categoryRows ? `<h2>Cost Breakdown by Category</h2><table><thead><tr><th>Category</th><th class="num">Amount (${currency})</th></tr></thead><tbody>${categoryRows}</tbody></table>` : ''}
${driverRows ? `<h2>Cost Drivers</h2><table><thead><tr><th>Code</th><th>Description</th><th class="num">Amount (${currency})</th><th class="num">Share</th></tr></thead><tbody>${driverRows}</tbody></table>` : ''}
<h2>Assumptions and Limitations</h2>
<ul class="notes">${COST_REPORT_NOTES.map((note) => `<li>${escapeHtml(note)}</li>`).join('')}</ul>
</body></html>`;
}
