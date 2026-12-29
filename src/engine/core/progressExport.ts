/**
 * Phase 12 progress, earned value, forecast and S-curve reports (CSV and print-ready HTML/PDF).
 */
import { csvCell, csvText, escapeHtml } from './boqExport';
import { formatCostNumber } from './costing';
import type { ProgressPerformance, SCurveResult } from './progressCalc';

export const PROGRESS_REPORT_NOTES = [
  'Earned value uses the approved baseline activity budgets. Planned costs, actual expenditure, certified payments and earned value remain separate values.',
  'PV = EV of baseline work planned to the reporting date. EV = sum of activity percent complete x baseline activity budget.',
  'AC = actual expenditure records on or before the reporting date. Certified payments are excluded from AC.',
  'SV = EV - PV; CV = EV - AC; SPI = EV / PV; CPI = EV / AC. Zero denominators are reported as not available, never as infinity.',
  'EAC, ETC and VAC use the selected forecast method and the approved baseline budget. The approved baseline is never overwritten by progress data.',
  'S-curves use working-day-weighted physical progress for planned and actual percentages and EV / BAC for earned value progress.',
  'Progress records, actual dates, notes and evidence are user-entered. Forecasts are estimates, not verified performance.',
];

function qtyText(value: number): string {
  return Number.isFinite(value) ? String(Number(value.toPrecision(10))) : '';
}

function metricText(metric: { value: number | null; status: string; note: string }): string {
  return metric.value === null ? `${metric.status}: ${metric.note}` : qtyText(metric.value);
}

function moneyText(value: number, decimals: number): string {
  return Number.isFinite(value) ? formatCostNumber(value, decimals) : '';
}

export function serializeProgressEvmCsv(perf: ProgressPerformance): string {
  const d = perf.roundingDecimals;
  const currency = perf.currency;
  const header = ['Section', 'Item', 'Value', 'Status', 'Note', 'Currency'].join(',');
  const rows: string[] = [];
  const row = (values: string[]) => values.join(',');
  const metricRow = (section: string, label: string, m: { value: number | null; status: string; note: string }) =>
    rows.push(row([csvText(section), csvText(label), csvCell(metricText(m)), csvText(m.status), csvText(m.note), csvText(currency)]));
  rows.push(row([csvText('Header'), csvText('Reporting date'), csvText(perf.reportingDate), csvText(''), csvText(''), csvText('')]));
  rows.push(row([csvText('Header'), csvText('Baseline source'), csvText(perf.baselineSource), csvText(''), csvText(''), csvText('')]));
  rows.push(row([csvText('Header'), csvText('Active baseline revision'), csvText(String(perf.activeBaseline.revision)), csvText(''), csvText(''), csvText('')]));
  rows.push(row([csvText('Header'), csvText('Currency'), csvText(currency), csvText(''), csvText(''), csvText('')]));
  metricRow('Budget', 'BAC', perf.metrics.bac);
  metricRow('Earned value', 'PV', perf.metrics.pv);
  metricRow('Earned value', 'EV', perf.metrics.ev);
  metricRow('Earned value', 'AC', perf.metrics.ac);
  metricRow('Variance', 'SV', perf.metrics.sv);
  metricRow('Variance', 'CV', perf.metrics.cv);
  metricRow('Index', 'SPI', perf.metrics.spi);
  metricRow('Index', 'CPI', perf.metrics.cpi);
  metricRow('Forecast', 'EAC', perf.metrics.eac);
  metricRow('Forecast', 'ETC', perf.metrics.etc);
  metricRow('Forecast', 'VAC', perf.metrics.vac);
  metricRow('Physical', 'Planned physical %', perf.physical.plannedPct);
  metricRow('Physical', 'Actual physical %', perf.physical.actualPct);
  metricRow('Physical', 'Earned value %', perf.physical.evPct);
  rows.push(row([csvText('Cost'), csvText('Actual expenditure'), csvCell(moneyText(perf.cost.actualExpenditure, d)), csvText('ok'), csvText('Actual expenditure records on or before the reporting date.'), csvText(currency)]));
  rows.push(row([csvText('Cost'), csvText('Certified payments'), csvCell(moneyText(perf.cost.certifiedPayments, d)), csvText('ok'), csvText('Certified payment records on or before the reporting date.'), csvText(currency)]));
  rows.push(row([csvText('Cost'), csvText('Original approved budget'), csvCell(perf.cost.originalApprovedBudget === null ? '' : moneyText(perf.cost.originalApprovedBudget, d)), csvText(perf.cost.originalApprovedBudget === null ? 'not-available' : 'ok'), csvText('Original baseline grand total, if captured.'), csvText(currency)]));
  rows.push(row([csvText('Cost'), csvText('Active baseline budget'), csvCell(moneyText(perf.cost.activeBaselineBudget, d)), csvText('ok'), csvText('Active baseline grand total.'), csvText(currency)]));
  rows.push(row([csvText('Cost'), csvText('Current estimate budget'), csvCell(moneyText(perf.cost.currentEstimatedBudget, d)), csvText('ok'), csvText('Current cost estimate grand total.'), csvText(currency)]));
  rows.push(row([csvText('Schedule'), csvText('Baseline completion date'), csvText(perf.schedule.baselineCompletionDate ?? ''), csvText(perf.schedule.baselineCompletionDate ? 'ok' : 'not-available'), csvText('Approved baseline project finish date.'), csvText('')]));
  rows.push(row([csvText('Schedule'), csvText('Forecast completion date'), csvText(perf.schedule.forecastCompletionDate ?? ''), csvText(perf.schedule.forecastCompletionDate ? 'ok' : 'not-available'), csvText('Forecast from current progress and schedule.'), csvText('')]));
  rows.push(row([csvText('Schedule'), csvText('Forecast delay (days)'), csvCell(perf.schedule.forecastDelayDays === null ? '' : String(perf.schedule.forecastDelayDays)), csvText(perf.schedule.forecastDelayDays === null ? 'not-available' : 'ok'), csvText('Forecast completion minus baseline completion.'), csvText('')]));
  for (const w of perf.warnings) rows.push(row([csvText('Warning'), csvText(w.kind), csvText(''), csvText('warning'), csvText(w.message), csvText('')]));
  return [header, ...rows].join('\n');
}

export function serializeProgressActivityCsv(perf: ProgressPerformance): string {
  const d = perf.roundingDecimals;
  const currency = perf.currency;
  const header = [
    'Activity ID', 'Code', 'Name', 'Phase', 'Progress method', 'In baseline', 'In current WBS',
    'Planned quantity', 'Completed quantity', 'Remaining quantity', 'Percent complete', 'Planned % at date',
    'Baseline budget', 'Planned value', 'Earned value', 'Actual cost linked', 'Baseline start', 'Baseline finish',
    'Forecast start', 'Forecast finish', 'Forecast variance (days)', 'Schedule status', 'Behind', 'Ahead',
    'Remaining duration (days)', 'Remaining working days', 'Critical (baseline)', 'Delayed critical',
    'Record source', 'Records as of date', 'Warnings', 'Currency',
  ].join(',');
  const rows = perf.activities.map((a) =>
    [
      csvText(a.activityId), csvText(a.code), csvText(a.name), csvText(a.phase), csvText(a.progressMethod),
      csvText(a.inBaseline ? 'Yes' : 'No'), csvText(a.inCurrentWbs ? 'Yes' : 'No'),
      csvCell(qtyText(a.plannedQuantity)), csvCell(qtyText(a.completedQuantity)), csvCell(qtyText(a.remainingQuantity)),
      csvCell(qtyText(a.percentComplete)), csvCell(qtyText(a.plannedPercentAtDate)),
      csvCell(moneyText(a.baselineBudget, d)), csvCell(moneyText(a.plannedValue, d)), csvCell(moneyText(a.earnedValue, d)),
      csvCell(moneyText(a.actualCostLinked, d)), csvText(a.plannedStartDate ?? ''), csvText(a.plannedFinishDate ?? ''),
      csvText(a.forecastStart ?? ''), csvText(a.forecastFinish ?? ''), csvCell(a.forecastVarianceDays === null ? '' : String(a.forecastVarianceDays)),
      csvText(a.scheduleStatus), csvText(a.behindSchedule ? 'Yes' : 'No'), csvText(a.aheadOfSchedule ? 'Yes' : 'No'),
      csvCell(a.remainingDurationDays === null ? '' : qtyText(a.remainingDurationDays)),
      csvCell(a.remainingWorkingDays === null ? '' : String(a.remainingWorkingDays)),
      csvText(a.baselineCritical ? 'Yes' : 'No'), csvText(a.delayedCritical ? 'Yes' : 'No'),
      csvText(a.recordSource), csvCell(String(a.recordsAsOfDate)), csvText(a.warnings.join(' ')), csvText(currency),
    ].join(','),
  );
  return [header, ...rows].join('\n');
}

export function serializeProgressSCurveCsv(scurve: SCurveResult): string {
  const d = scurve.roundingDecimals;
  const currency = scurve.currency;
  const header = ['Date', 'Period', 'Planned physical %', 'Actual physical %', 'Earned value %', 'PV', 'EV', 'AC', 'Currency'].join(',');
  const rows = scurve.points.map((p) =>
    [
      csvText(p.date), csvText(p.period),
      csvCell(qtyText(p.plannedPhysicalPct)), csvCell(qtyText(p.actualPhysicalPct)), csvCell(qtyText(p.evPct)),
      csvCell(moneyText(p.pv, d)), csvCell(moneyText(p.ev, d)), csvCell(moneyText(p.ac, d)), csvText(currency),
    ].join(','),
  );
  for (const w of scurve.warnings) rows.push([csvText('Warning'), csvText(w.message), '', '', '', '', '', '', ''].join(','));
  return [header, ...rows].join('\n');
}

export function buildProgressPrintHtml(data: {
  drawingName: string;
  projectId?: string | null;
  exportedAt?: string;
  perf: ProgressPerformance;
  scurve?: SCurveResult | null;
}): string {
  const { perf } = data;
  const d = perf.roundingDecimals;
  const currency = escapeHtml(perf.currency);
  const exportedAt = data.exportedAt ?? new Date().toISOString();
  const money = (value: number | null) => (value === null ? '' : escapeHtml(formatCostNumber(value, d)));
  const qty = (value: number | null) => (value === null ? '' : escapeHtml(qtyText(value)));
  const mrow = (label: string, m: { value: number | null; status: string; note: string }) =>
    `<tr><td>${escapeHtml(label)}</td><td>${qty(m.value)}</td><td>${escapeHtml(m.status)}</td><td>${escapeHtml(m.note)}</td></tr>`;
  const activityRows = perf.activities.map((a) =>
    `<tr><td>${escapeHtml(a.code)}</td><td>${escapeHtml(a.name)}</td><td>${escapeHtml(a.phase)}</td><td>${escapeHtml(a.progressMethod)}</td><td>${qty(a.percentComplete)}</td><td>${qty(a.plannedPercentAtDate)}</td><td>${money(a.baselineBudget)}</td><td>${money(a.plannedValue)}</td><td>${money(a.earnedValue)}</td><td>${escapeHtml(a.scheduleStatus)}</td><td>${escapeHtml(a.forecastFinish ?? '')}</td></tr>`,
  );
  const scurveRows = data.scurve?.points.map((p) =>
    `<tr><td>${escapeHtml(p.date)}</td><td>${escapeHtml(p.period)}</td><td>${qty(p.plannedPhysicalPct)}</td><td>${qty(p.actualPhysicalPct)}</td><td>${qty(p.evPct)}</td><td>${money(p.pv)}</td><td>${money(p.ev)}</td><td>${money(p.ac)}</td></tr>`,
  ) ?? [];
  const meta = [
    `Drawing: ${escapeHtml(data.drawingName)}`,
    data.projectId ? `Project ID: ${escapeHtml(data.projectId)}` : '',
    `Report generated: ${escapeHtml(exportedAt)}`,
    `Reporting date: ${escapeHtml(perf.reportingDate)}`,
    `Currency: ${currency}`,
    `Baseline: ${escapeHtml(perf.baselineSource)} revision ${perf.activeBaseline.revision}`,
    `EAC method: ${escapeHtml(perf.cost.eacMethodLabel)}`,
  ].filter(Boolean);
  const warnings = perf.warnings.map((w) => `<li>${escapeHtml(w.message)}</li>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>Construction Progress and Earned Value Report</title><style>
@page{size:landscape;margin:12mm}
body{font-family:Arial,sans-serif;color:#111;font-size:12px}
h1{font-size:19px;margin:0 0 4px}
h2{font-size:14px;margin:18px 0 6px;border-bottom:1px solid #999;padding-bottom:3px}
.meta{color:#333;line-height:1.55;margin-bottom:8px}
table{border-collapse:collapse;width:100%;table-layout:fixed;margin-bottom:8px}
thead{display:table-header-group}
tr{page-break-inside:avoid}
th,td{border:1px solid #999;padding:4px 6px;font-size:10.5px;text-align:left;vertical-align:top;word-wrap:break-word}
th{background:#eee}
.warnings{border:1px solid #b45309;background:#fff7e6;color:#7a3600;padding:8px 10px;margin:8px 0}
ul.notes{padding-left:18px;line-height:1.5}
</style></head><body>
<h1>Construction Progress and Earned Value Report</h1>
<div class="meta">${meta.join(' · ')}</div>
${warnings ? `<div class="warnings"><h3>Progress warnings (${perf.warnings.length})</h3><ul>${warnings}</ul></div>` : ''}
<h2>EVM and performance metrics</h2>
<table><thead><tr><th>Metric</th><th>Value</th><th>Status</th><th>Note</th></tr></thead><tbody>
${mrow('BAC', perf.metrics.bac)}
${mrow('PV', perf.metrics.pv)}
${mrow('EV', perf.metrics.ev)}
${mrow('AC', perf.metrics.ac)}
${mrow('SV', perf.metrics.sv)}
${mrow('CV', perf.metrics.cv)}
${mrow('SPI', perf.metrics.spi)}
${mrow('CPI', perf.metrics.cpi)}
${mrow('EAC', perf.metrics.eac)}
${mrow('ETC', perf.metrics.etc)}
${mrow('VAC', perf.metrics.vac)}
${mrow('Planned physical %', perf.physical.plannedPct)}
${mrow('Actual physical %', perf.physical.actualPct)}
${mrow('Earned value %', perf.physical.evPct)}
</tbody></table>
<h2>Cost and payment separation</h2>
<table><thead><tr><th>Item</th><th>Amount (${currency})</th></tr></thead><tbody>
<tr><td>Actual expenditure</td><td>${money(perf.cost.actualExpenditure)}</td></tr>
<tr><td>Certified payments</td><td>${money(perf.cost.certifiedPayments)}</td></tr>
<tr><td>Original approved budget</td><td>${money(perf.cost.originalApprovedBudget)}</td></tr>
<tr><td>Active baseline budget</td><td>${money(perf.cost.activeBaselineBudget)}</td></tr>
<tr><td>Current estimate budget</td><td>${money(perf.cost.currentEstimatedBudget)}</td></tr>
<tr><td>Forecast final cost (EAC)</td><td>${money(perf.cost.forecastFinalCost)}</td></tr>
<tr><td>Forecast variance (VAC)</td><td>${money(perf.cost.forecastVariance)}</td></tr>
</tbody></table>
<h2>Schedule forecast</h2>
<table><thead><tr><th>Item</th><th>Value</th></tr></thead><tbody>
<tr><td>Baseline completion date</td><td>${escapeHtml(perf.schedule.baselineCompletionDate ?? '')}</td></tr>
<tr><td>Forecast completion date</td><td>${escapeHtml(perf.schedule.forecastCompletionDate ?? '')}</td></tr>
<tr><td>Forecast delay (days)</td><td>${perf.schedule.forecastDelayDays === null ? '' : perf.schedule.forecastDelayDays}</td></tr>
<tr><td>Delayed critical activities</td><td>${perf.schedule.delayedCriticalIds.length}</td></tr>
<tr><td>Activities behind plan</td><td>${perf.schedule.behindIds.length}</td></tr>
<tr><td>Activities ahead of plan</td><td>${perf.schedule.aheadIds.length}</td></tr>
</tbody></table>
<h2>Activity progress drill-down</h2>
<table><thead><tr><th>Code</th><th>Activity</th><th>Phase</th><th>Method</th><th>Actual %</th><th>Planned %</th><th>Baseline budget</th><th>PV</th><th>EV</th><th>Schedule status</th><th>Forecast finish</th></tr></thead><tbody>
${activityRows.join('')}
</tbody></table>
${data.scurve ? `<h2>S-curve (${escapeHtml(data.scurve.period)})</h2>
<table><thead><tr><th>Date</th><th>Period</th><th>Planned physical %</th><th>Actual physical %</th><th>Earned value %</th><th>PV</th><th>EV</th><th>AC</th></tr></thead><tbody>
${scurveRows.join('')}
</tbody></table>` : ''}
<h2>Assumptions and limitations</h2>
<ul class="notes">${PROGRESS_REPORT_NOTES.map((n) => `<li>${escapeHtml(n)}</li>`).join('')}</ul>
</body></html>`;
}
