/**
 * Phase 11 resource, schedule and cash-flow reports (CSV and print-ready HTML/PDF).
 */
import { csvCell, csvText, escapeHtml } from './boqExport';
import { formatCostNumber, type CostSummary } from './costing';
import type {
  PlanningState,
  ResourceCategory,
} from './planning';
import type {
  CashFlowResult,
  ResourceAggregation,
  ScheduleResult,
} from './planningCalc';

export const PLANNING_REPORT_NOTES = [
  'Resource quantities come from BOQ estimate rate-analysis snapshots. No consumption coefficients are invented.',
  'Resource definitions match rate-component names and kinds. Exact unit conversions are limited to kg/t and L/m3; other units must match exactly.',
  'Manual resource adjustments are included in resource totals and must state a reason. They are not included in the activity-based procurement forecast.',
  'Productivity values, sources, assumptions and crew numbers are user-entered. Calculated durations are estimates, not verified actual performance.',
  'Working duration rounds up to whole working days using the project working calendar and holidays.',
  'Planned expenditure, actual expenditure and certified payments are separate values. Planned values are not actual payments.',
  'Activity allocation methods are configurable: direct cost, proportional to the grand total, or equal by working duration.',
  'Resource shortages use user-entered available quantities. A resource without an availability entry is not assessed.',
];

function qtyText(value: number): string {
  return Number.isFinite(value) ? String(Number(value.toPrecision(10))) : '';
}

function costText(value: number, decimals: number): string {
  return Number.isFinite(value) ? formatCostNumber(value, decimals) : '';
}

/** Resource requirement report with a total row, BOQ/component drill-down rows and adjustments. */
export function serializeResourceReportCsv(aggregation: ResourceAggregation, currency = 'ETB', decimals = 2): string {
  const header = [
    'Resource', 'Category', 'Unit', 'Scope', 'BOQ Code', 'BOQ Description', 'Component', 'Component Kind', 'Component ID',
    'Component Qty per BOQ Unit', 'Component Unit', 'BOQ Estimate Qty', 'Contribution Quantity', 'Contribution Cost',
    'Total Resource Quantity', 'Total Resource Cost', 'Adjustment', 'Adjustment Reason', 'Available', 'Shortage',
    'Status', 'Warning', 'Currency',
  ].join(',');
  const rows: string[] = [];
  const row = (values: string[]) => values.join(',');
  for (const res of aggregation.resources) {
    const status = res.source === 'unmapped' ? 'missing-definition' : res.warnings.length ? 'warning' : 'ok';
    rows.push(row([
      csvText(res.name), csvText(res.categoryLabel), csvText(res.unit), csvText('Total'),
      '', '', '', '', '', '', '', '', '', '',
      csvCell(qtyText(res.totalQuantity)), csvCell(costText(res.totalCost, decimals)), '', '', '', '',
      csvText(status), csvText(res.warnings.join(' ')), csvText(currency),
    ]));
    for (const c of res.contributions) {
      rows.push(row([
        csvText(res.name), csvText(res.categoryLabel), csvText(res.unit), csvText('BOQ item'),
        csvText(c.code), csvText(c.description), csvText(c.componentName), csvText(c.componentKind), csvText(c.componentId),
        csvCell(qtyText(c.componentQuantityPerUnit)), csvText(c.componentUnit), csvCell(qtyText(c.rawQuantity / (c.componentQuantityPerUnit || 1))),
        csvCell(c.quantity === null ? '' : qtyText(c.quantity)), csvCell(costText(c.cost, decimals)),
        '', '', '', '', '', '', csvText(c.status), csvText(c.warning ?? ''), csvText(currency),
      ]));
    }
    for (const adj of res.adjustments) {
      rows.push(row([
        csvText(res.name), csvText(res.categoryLabel), csvText(res.unit), csvText('Adjustment'),
        '', '', '', '', '', '', '', '', '', '',
        '', '', csvCell(qtyText(adj.quantity)), csvText(adj.reason), '', '', csvText('manual-adjustment'), '', csvText(currency),
      ]));
    }
  }
  for (const w of aggregation.warnings) {
    const res = w.resourceId ? aggregation.resources.find((r) => r.resourceId === w.resourceId) : undefined;
    rows.push(row([
      csvText(res?.name ?? ''), csvText(res?.categoryLabel ?? ''), csvText(res?.unit ?? ''), csvText('Warning'),
      '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', csvText(w.kind), csvText(w.message), csvText(currency),
    ]));
  }
  return [header, ...rows].join('\n');
}

/** Construction schedule report with early/late dates, float and critical flags. */
export function serializeScheduleCsv(schedule: ScheduleResult): string {
  const header = [
    'Code', 'Name', 'Phase', 'Activity Type', 'Quantity', 'Unit', 'Productivity', 'Productivity Unit',
    'Productivity Value', 'Crews', 'Duration (days)', 'Working Days', 'Early Start', 'Early Finish',
    'Late Start', 'Late Finish', 'Total Float', 'Critical', 'Responsible Team', 'Progress Status', 'Progress %', 'Warnings',
  ].join(',');
  const rows: string[] = [];
  const row = (values: string[]) => values.join(',');
  for (const a of schedule.activities) {
    rows.push(row([
      csvText(a.code), csvText(a.name), csvText(a.phase), csvText(a.activityType), csvCell(qtyText(a.quantity)), csvText(a.unit),
      csvText(a.productivityName), csvText(a.productivityUnit), csvCell(a.productivityValue === null ? '' : qtyText(a.productivityValue)),
      csvCell(qtyText(a.crews)), csvCell(a.durationDays === null ? '' : qtyText(a.durationDays)), csvCell(a.workingDays === null ? '' : String(a.workingDays)),
      csvText(a.earlyStart ?? ''), csvText(a.earlyFinish ?? ''), csvText(a.lateStart ?? ''), csvText(a.lateFinish ?? ''),
      csvCell(a.totalFloat === null ? '' : String(a.totalFloat)), csvText(a.critical ? 'Yes' : 'No'), csvText(a.responsibleTeam),
      csvText(a.progressStatus), csvCell(qtyText(a.progressPct)), csvText(a.warnings.join(' ')),
    ]));
  }
  for (const w of schedule.warnings) {
    rows.push(row(['WARNING', csvText(w.message), '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', csvText(w.kind)]));
  }
  return [header, ...rows].join('\n');
}

/** Critical path report: only critical activities, in early-start order. */
export function serializeCriticalPathCsv(schedule: ScheduleResult): string {
  const header = ['Order', 'Code', 'Name', 'Phase', 'Start Date', 'Finish Date', 'Working Days', 'Duration (days)', 'Total Float', 'Responsible Team', 'Progress Status', 'Progress %'].join(',');
  const critical = schedule.activities.filter((a) => a.critical).sort((a, b) => (a.earlyStart ?? '').localeCompare(b.earlyStart ?? '') || a.code.localeCompare(b.code));
  const rows = critical.map((a, index) =>
    [
      csvCell(String(index + 1)), csvText(a.code), csvText(a.name), csvText(a.phase), csvCell(a.earlyStart ?? ''), csvCell(a.earlyFinish ?? ''),
      csvCell(a.workingDays === null ? '' : String(a.workingDays)), csvCell(a.durationDays === null ? '' : qtyText(a.durationDays)),
      csvCell(a.totalFloat === null ? '' : String(a.totalFloat)), csvText(a.responsibleTeam), csvText(a.progressStatus), csvCell(qtyText(a.progressPct)),
    ].join(','),
  );
  return [header, ...rows].join('\n');
}

/** Activity-based budget distribution report. Planned allocations are not actual payments. */
export function serializeBudgetDistributionCsv(cashFlow: CashFlowResult): string {
  const d = cashFlow.roundingDecimals;
  const header = ['Section', 'Code', 'Name', 'Phase', 'Direct Cost', 'Allocated Cost', 'Currency', 'Working Days', 'Start Date', 'Finish Date', 'Critical', 'Progress Status', 'Progress %'].join(',');
  const rows: string[] = [];
  const row = (values: string[]) => values.join(',');
  for (const a of cashFlow.activityAllocations) {
    rows.push(row([
      csvText('Activity'), csvText(a.code), csvText(a.name), csvText(a.phase), csvCell(costText(a.directCost, d)), csvCell(costText(a.allocatedCost, d)),
      csvText(cashFlow.currency), csvCell(a.workingDays === null ? '' : String(a.workingDays)), csvText(a.startDate ?? ''), csvText(a.finishDate ?? ''),
      csvText(a.critical ? 'Yes' : 'No'), csvText(a.progressStatus), csvCell(qtyText(a.progressPct)),
    ]));
  }
  const summary = (label: string, value: number) => rows.push(row([
    csvText('Summary'), '', csvText(label), '', '', csvCell(costText(value, d)), csvText(cashFlow.currency), '', '', '', '', '', '',
  ]));
  summary('Direct cost subtotal', cashFlow.directCostSubtotal);
  summary('Grand total budget', cashFlow.grandTotal);
  summary('Allocated budget', cashFlow.totalAllocated);
  summary('Unallocated budget', cashFlow.unallocatedBudget);
  summary('Unscheduled allocation', cashFlow.unscheduledAllocation);
  rows.push(row([csvText('Summary'), '', csvText(`Allocation method: ${cashFlow.allocationMethod}`), '', '', '', '', '', '', '', '', '', '']));
  return [header, ...rows].join('\n');
}

/** Monthly planned expenditure, planned payment certificates, actual expenditure and certified payments. */
export function serializeCashFlowCsv(cashFlow: CashFlowResult): string {
  const d = cashFlow.roundingDecimals;
  const header = [
    'Section', 'Month', 'Planned Expenditure', 'Cumulative Planned', 'Planned Payment Certificate', 'Cumulative Certificates',
    'Retention Held', 'Actual Expenditure', 'Cumulative Actual', 'Certified Payments', 'Cumulative Certified', 'Currency',
  ].join(',');
  const rows: string[] = [];
  const row = (values: string[]) => values.join(',');
  for (const m of cashFlow.monthly) {
    rows.push(row([
      csvText('Month'), csvText(m.month), csvCell(costText(m.plannedExpenditure, d)), csvCell(costText(m.cumulativePlannedExpenditure, d)),
      csvCell(costText(m.plannedCertificate, d)), csvCell(costText(m.cumulativePlannedCertificates, d)), csvCell(costText(m.retentionHeld, d)),
      csvCell(costText(m.actualExpenditure, d)), csvCell(costText(m.cumulativeActualExpenditure, d)), csvCell(costText(m.certifiedPayments, d)),
      csvCell(costText(m.cumulativeCertifiedPayments, d)), csvText(cashFlow.currency),
    ]));
  }
  const summary = (label: string, value: number, column: number) => {
    const cols = Array.from({ length: 12 }, () => '');
    cols[0] = csvText('Summary');
    cols[1] = csvText(label);
    cols[column] = csvCell(costText(value, d));
    cols[11] = csvText(cashFlow.currency);
    rows.push(row(cols));
  };
  summary('Planned expenditure total', cashFlow.plannedExpenditureTotal, 2);
  summary('Planned payment certificates total', cashFlow.plannedCertificatesTotal, 4);
  summary('Retention total', cashFlow.retentionTotal, 6);
  summary('Actual expenditure total', cashFlow.actualExpenditureTotal, 7);
  summary('Certified payments total', cashFlow.certifiedPaymentsTotal, 9);
  summary('Remaining budget', cashFlow.remainingBudget, 8);
  summary('Grand total budget', cashFlow.grandTotal, 2);
  return [header, ...rows].join('\n');
}

/** Material and resource procurement forecast by month. */
export function serializeProcurementCsv(cashFlow: CashFlowResult): string {
  const header = ['Section', 'Resource', 'Category', 'Unit', 'Month', 'Quantity'].join(',');
  const rows: string[] = [];
  const row = (values: string[]) => values.join(',');
  for (const f of cashFlow.procurementForecast) {
    for (const m of f.monthly) {
      rows.push(row([csvText('Month'), csvText(f.name), csvText(f.categoryLabel), csvText(f.unit), csvText(m.month), csvCell(qtyText(m.quantity))]));
    }
    rows.push(row([csvText('Total'), csvText(f.name), csvText(f.categoryLabel), csvText(f.unit), '', csvCell(qtyText(f.totalQuantity))]));
  }
  for (const w of cashFlow.warnings) {
    rows.push(row([csvText('Warning'), '', '', '', '', csvText(w.message)]));
  }
  return [header, ...rows].join('\n');
}

export interface PlanningReportData {
  drawingName: string;
  projectId?: string | null;
  exportedAt?: string;
  resources: ResourceAggregation;
  schedule: ScheduleResult;
  cashFlow: CashFlowResult;
  costSummary: CostSummary;
  planning: PlanningState;
}

function tableHtml(headers: string[], rows: string[][], className = ''): string {
  const head = headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('');
  const body = rows.length
    ? rows.map((cells) => `<tr>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')
    : `<tr><td colspan="${headers.length}">No data.</td></tr>`;
  return `<table class="${className}"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

/** One print-ready combined resource, schedule and cash-flow report for PDF export. */
export function buildPlanningPrintHtml(data: PlanningReportData): string {
  const { resources, schedule, cashFlow, costSummary, planning } = data;
  const d = cashFlow.roundingDecimals;
  const currency = escapeHtml(cashFlow.currency);
  const exportedAt = data.exportedAt ?? new Date().toISOString();
  const money = (value: number) => escapeHtml(formatCostNumber(value, d));
  const qty = (value: number) => escapeHtml(qtyText(value));
  const allWarnings: string[] = [];
  for (const w of resources.warnings) allWarnings.push(`Resource: ${w.message}`);
  for (const w of schedule.warnings) allWarnings.push(`Schedule: ${w.message}`);
  for (const w of cashFlow.warnings) allWarnings.push(`Cash flow: ${w.message}`);

  const resourceRows = resources.resources.map((r) => [
    escapeHtml(r.categoryLabel), escapeHtml(r.name), escapeHtml(r.unit), qty(r.rawQuantity), qty(r.adjustmentQuantity), qty(r.totalQuantity),
    r.availableQuantity === null ? 'Not assessed' : qty(r.availableQuantity), r.shortage === null ? 'Not assessed' : qty(r.shortage),
    money(r.totalCost), escapeHtml(r.source === 'unmapped' ? 'Missing definition' : r.warnings.length ? 'Warning' : 'OK'),
  ]);
  const contributionRows: string[][] = [];
  for (const r of resources.resources) {
    for (const c of r.contributions) {
      contributionRows.push([
        escapeHtml(r.name), escapeHtml(r.unit), `${escapeHtml(c.code)} — ${escapeHtml(c.description)}`, escapeHtml(c.componentName), escapeHtml(c.componentKind), escapeHtml(c.componentId),
        qty(c.componentQuantityPerUnit), escapeHtml(c.componentUnit), c.quantity === null ? '' : qty(c.quantity), money(c.cost), escapeHtml(c.status),
      ]);
    }
  }
  const scheduleRows = schedule.activities.map((a) => [
    escapeHtml(a.code), escapeHtml(a.name), escapeHtml(a.phase), qty(a.quantity), escapeHtml(a.unit), qty(a.crews),
    a.durationDays === null ? '' : qty(a.durationDays), a.workingDays === null ? '' : String(a.workingDays),
    escapeHtml(a.earlyStart ?? ''), escapeHtml(a.earlyFinish ?? ''), escapeHtml(a.lateStart ?? ''), escapeHtml(a.lateFinish ?? ''),
    a.totalFloat === null ? '' : String(a.totalFloat), a.critical ? 'Yes' : 'No', escapeHtml(a.responsibleTeam), escapeHtml(a.progressStatus), qty(a.progressPct),
  ]);
  const criticalRows = schedule.activities
    .filter((a) => a.critical)
    .sort((a, b) => (a.earlyStart ?? '').localeCompare(b.earlyStart ?? '') || a.code.localeCompare(b.code))
    .map((a, index) => [
      String(index + 1), escapeHtml(a.code), escapeHtml(a.name), escapeHtml(a.phase), escapeHtml(a.earlyStart ?? ''), escapeHtml(a.earlyFinish ?? ''),
      a.workingDays === null ? '' : String(a.workingDays), a.totalFloat === null ? '' : String(a.totalFloat), escapeHtml(a.responsibleTeam), escapeHtml(a.progressStatus),
    ]);
  const productivityRows = planning.productivity.map((p) => [
    escapeHtml(p.applicableActivity), escapeHtml(p.name), qty(p.value), escapeHtml(p.unit), escapeHtml(p.source), escapeHtml(p.assumptions),
  ]);
  const cashRows = cashFlow.monthly.map((m) => [
    escapeHtml(m.month), money(m.plannedExpenditure), money(m.cumulativePlannedExpenditure), money(m.plannedCertificate), money(m.cumulativePlannedCertificates),
    money(m.retentionHeld), money(m.actualExpenditure), money(m.cumulativeActualExpenditure), money(m.certifiedPayments), money(m.cumulativeCertifiedPayments),
  ]);
  const allocationRows = cashFlow.activityAllocations.map((a) => [
    escapeHtml(a.code), escapeHtml(a.name), escapeHtml(a.phase), money(a.directCost), money(a.allocatedCost), a.workingDays === null ? '' : String(a.workingDays),
    escapeHtml(a.startDate ?? ''), escapeHtml(a.finishDate ?? ''), a.critical ? 'Yes' : 'No', escapeHtml(a.progressStatus), qty(a.progressPct),
  ]);
  const forecastRows: string[][] = [];
  for (const f of cashFlow.procurementForecast) {
    for (const m of f.monthly) forecastRows.push([escapeHtml(f.name), escapeHtml(f.categoryLabel), escapeHtml(f.unit), escapeHtml(m.month), qty(m.quantity)]);
    forecastRows.push([escapeHtml(f.name), escapeHtml(f.categoryLabel), escapeHtml(f.unit), 'Total', qty(f.totalQuantity)]);
  }
  const meta = [
    `Drawing: ${escapeHtml(data.drawingName)}`,
    data.projectId ? `Project ID: ${escapeHtml(data.projectId)}` : '',
    `Report generated: ${escapeHtml(exportedAt)}`,
    `Currency: ${currency}`,
    `Project start: ${escapeHtml(cashFlow.projectStartDate)}`,
    `Project finish: ${escapeHtml(cashFlow.projectFinishDate ?? 'Not scheduled')}`,
    `Calendar working days: ${schedule.projectWorkingDays}`,
    `Allocation method: ${escapeHtml(cashFlow.allocationMethod)}`,
  ].filter(Boolean);
  const warningsHtml = allWarnings.length
    ? `<div class="warnings"><h3>Planning warnings (${allWarnings.length})</h3><ul>${allWarnings.map((w) => `<li>${escapeHtml(w)}</li>`).join('')}</ul></div>`
    : '';
  const summaryRows = [
    ['Direct cost subtotal', costSummary.directSubtotal],
    ['Overhead, profit, contingency and taxes', costSummary.grandTotal - costSummary.directSubtotal],
    ['Grand total budget', cashFlow.grandTotal],
    ['Allocated activity budget', cashFlow.totalAllocated],
    ['Unallocated budget', cashFlow.unallocatedBudget],
    ['Unscheduled allocation', cashFlow.unscheduledAllocation],
    ['Planned expenditure total', cashFlow.plannedExpenditureTotal],
    ['Planned payment certificates (net of retention)', cashFlow.plannedCertificatesTotal],
    ['Retention held from planned certificates', cashFlow.retentionTotal],
    ['Actual expenditure recorded', cashFlow.actualExpenditureTotal],
    ['Certified payments recorded', cashFlow.certifiedPaymentsTotal],
    ['Remaining budget (grand total less actual expenditure)', cashFlow.remainingBudget],
  ].map(([label, amount]) => [escapeHtml(label), money(amount as number)]);

  return `<!doctype html><html><head><meta charset="utf-8"><title>Construction Resource and Schedule Report</title><style>
@page{size:landscape;margin:12mm}
body{font-family:Arial,sans-serif;color:#111;font-size:12px}
h1{font-size:19px;margin:0 0 4px}
h2{font-size:14px;margin:18px 0 6px;border-bottom:1px solid #999;padding-bottom:3px}
h3{font-size:12.5px;margin:10px 0 4px}
.meta{color:#333;line-height:1.55;margin-bottom:8px}
table{border-collapse:collapse;width:100%;table-layout:fixed;margin-bottom:8px}
thead{display:table-header-group}
tr{page-break-inside:avoid}
th,td{border:1px solid #999;padding:4px 6px;font-size:10.5px;text-align:left;vertical-align:top;word-wrap:break-word}
th{background:#eee}
.warnings{border:1px solid #b45309;background:#fff7e6;color:#7a3600;padding:8px 10px;margin:8px 0}
.warnings h3{margin:0 0 4px}
.warnings ul{margin:0;padding-left:18px}
ul.notes{padding-left:18px;line-height:1.5}
</style></head><body>
<h1>Construction Resource and Schedule Report</h1>
<div class="meta">${meta.join(' · ')}</div>
${warningsHtml}
<h2>Resource Requirement Report</h2>
${tableHtml(['Category', 'Resource', 'Unit', 'Raw Qty', 'Adjustment', 'Total Qty', 'Available', 'Shortage', `Total Cost (${currency})`, 'Status'], resourceRows)}
<h3>Resource Drill-Down</h3>
${tableHtml(['Resource', 'Unit', 'BOQ Item', 'Component', 'Kind', 'Component ID', 'Qty per BOQ Unit', 'Component Unit', 'Contribution Qty', `Contribution Cost (${currency})`, 'Status'], contributionRows)}
<h2>Construction Schedule Report</h2>
${tableHtml(['Code', 'Activity', 'Phase', 'Quantity', 'Unit', 'Crews', 'Duration (days)', 'Working Days', 'Early Start', 'Early Finish', 'Late Start', 'Late Finish', 'Float', 'Critical', 'Responsible', 'Progress', '%'], scheduleRows)}
<h2>Critical Path Report</h2>
${tableHtml(['Order', 'Code', 'Activity', 'Phase', 'Early Start', 'Early Finish', 'Working Days', 'Float', 'Responsible', 'Progress'], criticalRows)}
<h2>Productivity Assumptions</h2>
${tableHtml(['Applicable Activity', 'Assumption', 'Value', 'Unit', 'Source / Reference', 'Assumptions'], productivityRows)}
<h2>Monthly Cash-Flow Report</h2>
${tableHtml(['Month', 'Planned Expenditure', 'Cumulative Planned', 'Planned Certificate', 'Cumulative Certificates', 'Retention Held', 'Actual Expenditure', 'Cumulative Actual', 'Certified Payments', 'Cumulative Certified'], cashRows)}
<h3>Cash-Flow and Budget Summary (${currency})</h3>
${tableHtml(['Budget item', `Amount (${currency})`], summaryRows)}
<h2>Project Budget Distribution</h2>
${tableHtml(['Code', 'Activity', 'Phase', 'Direct Cost', 'Allocated Budget', 'Working Days', 'Start', 'Finish', 'Critical', 'Progress', '%'], allocationRows)}
<h2>Material and Resource Procurement Forecast</h2>
${tableHtml(['Resource', 'Category', 'Unit', 'Month', 'Quantity'], forecastRows)}
<h2>Assumptions and Limitations</h2>
<ul class="notes">${PLANNING_REPORT_NOTES.map((n) => `<li>${escapeHtml(n)}</li>`).join('')}</ul>
</body></html>`;
}
