import { useEffect, useRef, useState } from 'react';
import { engine, useEngineVersion } from '../engineInstance';
import { useUserRole } from '../auth';
import { newId } from '../engine/core/ids';
import { parseMsProjectXml, parsePrimaveraXer } from '../engine/core/scheduleImport';
import { downloadText, safeFileName } from '../actions';
import { formatCostNumber } from '../engine/core/costing';
import {
  ALLOCATION_METHODS,
  COMMON_WBS_PHASES,
  type AllocationMethod,
  type PlanningState,
} from '../engine/core/planning';
import type { ResourceTotal } from '../engine/core/planningCalc';
import {
  buildPlanningPrintHtml,
  serializeBudgetDistributionCsv,
  serializeCashFlowCsv,
  serializeCriticalPathCsv,
  serializeProcurementCsv,
  serializeResourceReportCsv,
  serializeScheduleCsv,
} from '../engine/core/planningExport';
import {
  ActivitiesEditor,
  ActualRecordsEditor,
  DependenciesCalendarEditor,
  ProductivityEditor,
  ResourceDefinitionsEditor,
} from './PlanningEditors';

type RunFn = (action: () => { ok: boolean; error?: string }) => boolean;

function fmtQty(value: number): string {
  return Number.isFinite(value) ? String(Number(value.toPrecision(8))) : '—';
}

const METHOD_LABELS: Record<AllocationMethod, string> = {
  'direct-cost': 'Direct cost of linked BOQ items',
  'grand-total-proportional': 'Proportional to grand total budget',
  'duration-equal': 'Equal per working day',
};

function ResourceDetail({ resource, planning, run, currency, decimals }: { resource: ResourceTotal; planning: PlanningState; run: RunFn; currency: string; decimals: number }) {
  const availability = planning.resourceAvailability.find((a) => a.resourceId === resource.resourceId);
  const [available, setAvailable] = useState(availability ? String(availability.availableQuantity) : '');
  const [availNote, setAvailNote] = useState(availability?.note ?? '');
  const [adjQty, setAdjQty] = useState('');
  const [adjReason, setAdjReason] = useState('');
  const money = (v: number) => `${formatCostNumber(v, decimals)} ${currency}`;

  const saveAvailability = () => {
    const value = available.trim() === '' ? null : Number(available);
    if (value !== null && !Number.isFinite(value)) return;
    run(() => engine.setResourceAvailability(resource.resourceId, value, availNote));
  };
  const addAdjustment = () => {
    const ok = run(() => engine.saveResourceAdjustment({ id: '', resourceId: resource.resourceId, quantity: Number(adjQty), reason: adjReason, createdAt: '' }));
    if (ok) {
      setAdjQty('');
      setAdjReason('');
    }
  };

  return (
    <div className="plan-detail">
      <div className="cost-subhead">Drill-down: {resource.name}</div>
      <div className="cost-lines">
        <div className="cost-line"><span>Aggregated quantity from BOQ estimates</span><span className="val">{fmtQty(resource.rawQuantity)} {resource.unit}</span></div>
        <div className="cost-line"><span>Manual adjustments</span><span className="val">{resource.adjustmentQuantity >= 0 ? '+' : ''}{fmtQty(resource.adjustmentQuantity)} {resource.unit}</span></div>
        <div className="cost-line"><span>Total quantity</span><span className="val">{fmtQty(resource.totalQuantity)} {resource.unit}</span></div>
        <div className="cost-line"><span>Costed contribution total</span><span className="val">{money(resource.totalCost)}</span></div>
        <div className="cost-line"><span>Available (user-entered)</span><span className="val">{resource.availableQuantity === null ? 'Not assessed' : `${fmtQty(resource.availableQuantity)} ${resource.unit}`}</span></div>
        <div className="cost-line"><span>Shortage</span><span className="val">{resource.shortage === null ? 'Not assessed' : `${fmtQty(resource.shortage)} ${resource.unit}`}</span></div>
      </div>
      {resource.source === 'unmapped' && <div className="cost-warning">Missing resource definition. Add a definition above to classify this component and set its reporting unit.</div>}
      {resource.warnings.map((w, i) => <div className="cost-warning" key={i}>{w}</div>)}

      <div className="cost-subhead">Originating BOQ items and rate components ({resource.contributions.length})</div>
      {resource.contributions.map((c) => (
        <div className="cost-card" key={`${c.itemId}-${c.componentId}`}>
          <div className="cost-card-head">
            <span className="cost-code">{c.code}</span>
            <strong>{c.componentName}</strong>
            <span className="cost-badge">{c.componentKind}</span>
            {c.status !== 'ok' && <span className={`cost-badge ${c.status === 'incompatible-unit' ? 'invalid' : 'stale'}`}>{c.status}</span>}
          </div>
          <div className="cost-meta">{c.description}</div>
          <div className="cost-meta">Component ID: {c.componentId} · {fmtQty(c.componentQuantityPerUnit)} {c.componentUnit} per BOQ {c.itemUnit} · component rate {money(c.componentRate)}</div>
          <div className="cost-meta">
            Contribution: {c.quantity === null ? 'Excluded — incompatible unit' : `${fmtQty(c.quantity)} ${resource.unit}`} · Cost {money(c.cost)}
            {c.estimateStatus !== 'ok' ? ` · Estimate status: ${c.estimateStatus}` : ''}
          </div>
          {c.warning && <div className="cost-warning">{c.warning}</div>}
        </div>
      ))}

      <div className="cost-subhead">Manual adjustments with documented reasons</div>
      {resource.adjustments.length === 0 && <div className="muted small">No manual adjustments for this resource.</div>}
      {resource.adjustments.map((adj) => (
        <div className="cost-card" key={adj.id}>
          <div className="cost-card-head">
            <strong>{adj.quantity >= 0 ? '+' : ''}{fmtQty(adj.quantity)} {resource.unit}</strong>
            <button type="button" className="tb-btn" onClick={() => run(() => engine.deleteResourceAdjustment(adj.id))}>Delete</button>
          </div>
          <div className="cost-meta">Reason: {adj.reason}</div>
        </div>
      ))}
      <div className="cost-grid-2">
        <label className="cost-field">
          Adjustment quantity (± reporting unit)
          <input className="cost-input" inputMode="decimal" value={adjQty} onChange={(e) => setAdjQty(e.target.value)} />
        </label>
        <label className="cost-field">
          Reason (required)
          <input className="cost-input" value={adjReason} onChange={(e) => setAdjReason(e.target.value)} />
        </label>
      </div>
      <div className="plan-btn-row">
        <button type="button" className="tb-btn" disabled={!adjQty.trim() || !adjReason.trim()} onClick={addAdjustment}>Add adjustment</button>
      </div>

      <div className="cost-subhead">Availability and shortage check</div>
      <div className="cost-grid-2">
        <label className="cost-field">
          Available quantity
          <input className="cost-input" inputMode="decimal" value={available} placeholder="Not assessed" onChange={(e) => setAvailable(e.target.value)} />
        </label>
        <label className="cost-field">
          Note
          <input className="cost-input" value={availNote} onChange={(e) => setAvailNote(e.target.value)} />
        </label>
      </div>
      <div className="plan-btn-row">
        <button type="button" className="tb-btn primary" onClick={saveAvailability}>Save availability</button>
        <button type="button" className="tb-btn" onClick={() => { setAvailable(''); setAvailNote(''); run(() => engine.setResourceAvailability(resource.resourceId, null, '')); }}>Clear (not assessed)</button>
      </div>
      <div className="cost-meta">Shortage = max(0, total quantity − available quantity). Resources without an availability entry are shown as not assessed.</div>
    </div>
  );
}

export function PlanningPanel() {
  useEngineVersion();
  const [actionError, setActionError] = useState<string | null>(null);
  const isManager = useUserRole() === 'manager';
  const [pdfBlocked, setPdfBlocked] = useState(false);
  const [selectedResourceId, setSelectedResourceId] = useState<string | null>(null);
  const [methodDraft, setMethodDraft] = useState<AllocationMethod>('direct-cost');
  const [retentionDraft, setRetentionDraft] = useState('0');
  const planning = engine.hasActiveSession ? engine.doc.state.planning : null;

  useEffect(() => {
    if (!planning) return;
    setMethodDraft(planning.cashFlow.allocationMethod);
    setRetentionDraft(String(planning.cashFlow.paymentRetentionPct));
  }, [planning?.cashFlow.allocationMethod, planning?.cashFlow.paymentRetentionPct]);

  if (!engine.hasActiveSession || !planning) return <div className="empty-note">No drawing open.</div>;
  const doc = engine.doc;
  const boq = doc.state.boq;
  const resources = engine.getResourceSummary();
  const schedule = engine.getScheduleResult();
  const cashFlow = engine.getCashFlowResult();
  const costSummary = engine.getCostSummary();
  if (!resources || !schedule || !cashFlow || !costSummary) return <div className="empty-note">No drawing open.</div>;

  const currency = cashFlow.currency;
  const d = cashFlow.roundingDecimals;
  const money = (v: number) => `${formatCostNumber(v, d)} ${currency}`;
  const run: RunFn = (action) => {
    const res = action();
    if (!res.ok) {
      setActionError(res.error ?? 'Action failed.');
      return false;
    }
    setActionError(null);
    return true;
  };

  const exportCsv = (name: string, text: string) => downloadText(`${safeFileName(doc.state.name)}-${name}.csv`, text, 'text/csv');
  const exportPdf = () => {
    const win = window.open('', '_blank');
    if (!win) {
      setPdfBlocked(true);
      return;
    }
    setPdfBlocked(false);
    win.document.write(buildPlanningPrintHtml({
      drawingName: doc.state.name,
      projectId: doc.state.projectId,
      exportedAt: new Date().toISOString(),
      resources,
      schedule,
      cashFlow,
      costSummary,
      planning,
    }));
    win.document.close();
    win.print();
  };
  const saveCashSettings = () => {
    run(() => engine.setCashFlowSettings({ allocationMethod: methodDraft, paymentRetentionPct: Number(retentionDraft) }));
  };

  const allWarnings = [
    ...resources.warnings.map((w) => `Resource: ${w.message}`),
    ...schedule.warnings.map((w) => `Schedule: ${w.message}`),
    ...cashFlow.warnings.map((w) => `Cash flow: ${w.message}`),
  ];
  const selectedResource = resources.resources.find((r) => r.resourceId === selectedResourceId) ?? resources.resources[0] ?? null;
  const criticalActivities = schedule.activities
    .filter((a) => a.critical)
    .sort((a, b) => (a.earlyStart ?? '').localeCompare(b.earlyStart ?? '') || a.code.localeCompare(b.code));
  const codeOf = (id: string) => schedule.activities.find((a) => a.activityId === id)?.code ?? id;
  const hasData = boq.length > 0 || planning.activities.length > 0;

  return (
    <div className="layers-panel cost-panel planning-panel">
      <div className="layer-actions boq-actions cost-actions">
        <button type="button" className="tb-btn primary" disabled={!hasData} onClick={exportPdf}>Print / PDF report</button>
        <button type="button" className="tb-btn" disabled={!hasData} onClick={() => exportCsv('resource-requirement', serializeResourceReportCsv(resources, currency, d))}>Resource CSV</button>
        <button type="button" className="tb-btn" disabled={!hasData} onClick={() => exportCsv('construction-schedule', serializeScheduleCsv(schedule))}>Schedule CSV</button>
        <button type="button" className="tb-btn" disabled={!hasData} onClick={() => exportCsv('critical-path', serializeCriticalPathCsv(schedule))}>Critical Path CSV</button>
        <button type="button" className="tb-btn" disabled={!hasData} onClick={() => exportCsv('monthly-cash-flow', serializeCashFlowCsv(cashFlow))}>Cash Flow CSV</button>
        <button type="button" className="tb-btn" disabled={!hasData} onClick={() => exportCsv('budget-distribution', serializeBudgetDistributionCsv(cashFlow))}>Budget CSV</button>
        <button type="button" className="tb-btn" disabled={!hasData} onClick={() => exportCsv('procurement-forecast', serializeProcurementCsv(cashFlow))}>Procurement CSV</button>
        {isManager && (
        <label className="tb-btn" style={{ cursor: 'pointer' }}>
          Import schedule
          <input type="file" accept=".csv,.xml,.xer,text/csv,application/xml,text/xml,text/plain" style={{ display: 'none' }} onChange={(e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = () => {
              const text = String(reader.result ?? '');
              const lower = file.name.toLowerCase();
              let imported = 0;
              let warnings: string[] = [];
              if (lower.endsWith('.xml')) {
                const res = parseMsProjectXml(text);
                warnings = res.warnings;
                for (const a of res.activities) { engine.saveActivity(a); imported++; }
                for (const d of res.dependencies) engine.saveDependency(d);
              } else if (lower.endsWith('.xer')) {
                const res = parsePrimaveraXer(text);
                warnings = res.warnings;
                for (const a of res.activities) { engine.saveActivity(a); imported++; }
                for (const d of res.dependencies) engine.saveDependency(d);
              } else {
                const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
                if (lines.length < 2) { setActionError('Schedule CSV has no data rows.'); e.target.value = ''; return; }
                const header = lines[0].split(',').map((h) => h.trim().toLowerCase());
                const idx = (name: string) => header.indexOf(name);
                const get = (cols: string[], name: string) => (idx(name) >= 0 ? (cols[idx(name)] ?? '').trim() : '');
                for (let i = 1; i < lines.length; i++) {
                  const cols = lines[i].split(',').map((c) => c.trim());
                  const activity: any = {
                    id: newId('act'),
                    code: get(cols, 'code'),
                    name: get(cols, 'name'),
                    phase: get(cols, 'phase') || 'General',
                    activityType: get(cols, 'activitytype') || get(cols, 'type'),
                    description: get(cols, 'description'),
                    boqItemIds: [],
                    quantity: Number(get(cols, 'quantity')) || 0,
                    unit: get(cols, 'unit'),
                    productivityId: null,
                    crews: Number(get(cols, 'crews')) || 1,
                    responsibleTeam: get(cols, 'team') || get(cols, 'responsibleteam'),
                    progressStatus: 'not-started',
                    progressPct: 0,
                    progressMethod: 'manual',
                    notes: get(cols, 'notes'),
                  };
                  if (!activity.code && !activity.name) continue;
                  engine.saveActivity(activity);
                  imported++;
                }
              }
              if (warnings.length) setActionError(warnings.slice(0, 5).join(' '));
              else if (imported === 0) setActionError('No activities were imported.');
              else setActionError(null);
            };
            reader.readAsText(file);
            e.target.value = '';
          }} />
        </label>
        )}
      </div>
      {pdfBlocked && <div className="cost-warning">PDF preview was blocked. Allow pop-ups for this site, then click Print / PDF report again.</div>}
      {actionError && <div className="cost-warning cost-action-error">{actionError}</div>}

      <details className="cost-section" open>
        <summary>Resource planning dashboard</summary>
        <div className="plan-grid">
          <div className="plan-stat"><span className="plan-stat-label">Resources</span><span className="plan-stat-value">{resources.resources.length}</span></div>
          <div className="plan-stat"><span className="plan-stat-label">Costed resources</span><span className="plan-stat-value">{money(resources.totalCost)}</span></div>
          <div className="plan-stat"><span className="plan-stat-label">Grand total budget</span><span className="plan-stat-value">{money(cashFlow.grandTotal)}</span></div>
          <div className="plan-stat"><span className="plan-stat-label">Project finish</span><span className="plan-stat-value">{schedule.projectFinishDate ?? 'Not scheduled'}</span></div>
          <div className="plan-stat"><span className="plan-stat-label">Critical activities</span><span className="plan-stat-value">{criticalActivities.length}</span></div>
          <div className="plan-stat"><span className="plan-stat-label">Warnings</span><span className="plan-stat-value">{allWarnings.length}</span></div>
        </div>
        <div className="cost-lines">
          <div className="cost-line"><span>Missing resource definitions</span><span className="val">{resources.missingDefinitionCount}</span></div>
          <div className="cost-line"><span>Incompatible unit contributions</span><span className="val">{resources.incompatibleCount}</span></div>
          <div className="cost-line"><span>Working days to completion</span><span className="val">{schedule.projectWorkingDays}</span></div>
          <div className="cost-line"><span>Planned expenditure (activity allocation)</span><span className="val">{money(cashFlow.plannedExpenditureTotal)}</span></div>
          <div className="cost-line"><span>Actual expenditure (recorded)</span><span className="val">{money(cashFlow.actualExpenditureTotal)}</span></div>
          <div className="cost-line"><span>Certified payments (recorded)</span><span className="val">{money(cashFlow.certifiedPaymentsTotal)}</span></div>
          <div className="cost-line"><span>Remaining budget (grand total − actual)</span><span className="val">{money(cashFlow.remainingBudget)}</span></div>
        </div>
        <div className="cost-meta">Planned expenditure comes from the estimate and schedule. Actual expenditure and certified payments come only from records you enter. Planned costs are never shown as paid.</div>
        {allWarnings.length > 0 && (
          <div className="plan-warning-list">
            {allWarnings.map((w, i) => <div className="cost-warning" key={i}>{w}</div>)}
          </div>
        )}
        {!hasData && <div className="cost-meta">No drawing data yet. Generate the BOQ, add cost estimates, then define resources, productivity, activities and dependencies.</div>}
      </details>

      <details className="cost-section" open>
        <summary>Resource totals and BOQ drill-down ({resources.resources.length})</summary>
        {resources.resources.length === 0 && <div className="muted small">No resources yet. Resource quantities come from BOQ rate-analysis components. Define resources below or recalculate estimates if components changed.</div>}
        {resources.byCategory.map((cat) => (
          <div key={cat.category}>
            <div className="cost-subhead">{cat.label} — {money(cat.totalCost)}</div>
            {cat.resources.map((r) => (
              <button
                type="button"
                key={r.resourceId}
                className={`plan-resource-btn${selectedResource?.resourceId === r.resourceId ? ' selected' : ''}`}
                onClick={() => setSelectedResourceId(r.resourceId)}
              >
                <span className="plan-resource-top">
                  <strong>{r.name}</strong>
                  <span className="val">{fmtQty(r.totalQuantity)} {r.unit}</span>
                </span>
                <span className="plan-resource-meta">
                  <span className={`cost-badge ${r.source === 'unmapped' ? 'stale' : r.warnings.length ? 'stale' : 'ok'}`}>{r.source === 'unmapped' ? 'missing definition' : r.warnings.length ? 'warning' : 'defined'}</span>
                  <span>{money(r.totalCost)}</span>
                  {r.shortage !== null && r.shortage > 0 && <span className="cost-badge invalid">short {fmtQty(r.shortage)} {r.unit}</span>}
                  {r.availableQuantity === null && <span className="cost-badge">availability not assessed</span>}
                </span>
              </button>
            ))}
          </div>
        ))}
        {isManager && selectedResource && (
          <ResourceDetail key={selectedResource.resourceId} resource={selectedResource} planning={planning} run={run} currency={currency} decimals={d} />
        )}
      </details>

      {isManager && (
      <details className="cost-section">
        <summary>Resource definitions ({planning.resourceDefinitions.length})</summary>
        <ResourceDefinitionsEditor planning={planning} run={run} />
      </details>
      )}

      {isManager && (
      <details className="cost-section">
        <summary>Productivity assumptions ({planning.productivity.length})</summary>
        <ProductivityEditor planning={planning} run={run} />
      </details>
      )}

      {isManager && (
      <details className="cost-section">
        <summary>WBS activities ({planning.activities.length})</summary>
        <ActivitiesEditor planning={planning} boq={boq} run={run} />
      </details>
      )}

      {isManager && (
      <details className="cost-section">
        <summary>Dependencies and working calendar ({planning.dependencies.length})</summary>
        <DependenciesCalendarEditor planning={planning} run={run} />
      </details>
      )}

      <details className="cost-section" open>
        <summary>Construction schedule and critical path</summary>
        <div className="cost-lines">
          <div className="cost-line"><span>Project start</span><span className="val">{schedule.projectStartDate}</span></div>
          <div className="cost-line"><span>First working day</span><span className="val">{schedule.firstWorkingDate ?? '—'}</span></div>
          <div className="cost-line"><span>Project completion</span><span className="val">{schedule.projectFinishDate ?? 'Not scheduled'}</span></div>
          <div className="cost-line"><span>Working days (calendar span)</span><span className="val">{schedule.projectWorkingDays}</span></div>
        </div>
        {schedule.warnings.length > 0 && schedule.warnings.map((w, i) => <div className="cost-warning" key={i}>{w.message}</div>)}
        {!schedule.ok && schedule.warnings.length === 0 && <div className="cost-warning">Schedule is incomplete.</div>}
        <div className="cost-subhead">Critical activities ({criticalActivities.length})</div>
        {criticalActivities.length === 0 ? (
          <div className="muted small">No critical path yet. Add activities with productivity assumptions and dependencies.</div>
        ) : (
          <div className="cost-meta">{criticalActivities.map((a) => a.code).join(' → ')}</div>
        )}
        <div className="cost-subhead">Activities ({schedule.activities.length})</div>
        {schedule.activities.length === 0 && <div className="muted small">No WBS activities yet.</div>}
        {schedule.activities.map((a) => (
          <div className="cost-card" key={a.activityId}>
            <div className="cost-card-head">
              <span className="cost-code">{a.code}</span>
              <strong>{a.name}</strong>
              {a.critical && <span className="cost-badge plan-critical">CRITICAL</span>}
              <span className="cost-badge">{a.phase}</span>
            </div>
            <div className="cost-meta">
              Duration: {a.durationDays === null ? 'not calculated' : `${fmtQty(a.durationDays)} days`} → {a.workingDays === null ? '—' : `${a.workingDays} working day(s)`} · Crews: {fmtQty(a.crews)}
            </div>
            <div className="cost-meta">Early: {a.earlyStart ?? '—'} → {a.earlyFinish ?? '—'} · Late: {a.lateStart ?? '—'} → {a.lateFinish ?? '—'}</div>
            <div className="cost-meta">Total float: {a.totalFloat === null ? '—' : `${a.totalFloat} working day(s)`} · Team: {a.responsibleTeam || '—'} · Progress: {a.progressStatus} {fmtQty(a.progressPct)}%</div>
            {a.productivityName && <div className="cost-meta">Assumption: {a.productivityName} — {fmtQty(a.productivityValue ?? 0)} {a.productivityUnit} (user-entered, not verified performance)</div>}
            {a.warnings.map((w, i) => <div className="cost-warning" key={i}>{w}</div>)}
          </div>
        ))}
      </details>

      <details className="cost-section" open>
        <summary>Monthly cash flow and budget distribution</summary>
        {isManager && (
        <>
        <div className="cost-grid-2">
          <label className="cost-field">
            Allocation method
            <select className="cost-select" value={methodDraft} onChange={(e) => setMethodDraft(e.target.value as AllocationMethod)}>
              {ALLOCATION_METHODS.map((m) => <option key={m} value={m}>{METHOD_LABELS[m]}</option>)}
            </select>
          </label>
          <label className="cost-field">
            Retention on planned certificates (%)
            <input className="cost-input" inputMode="decimal" value={retentionDraft} onChange={(e) => setRetentionDraft(e.target.value)} />
          </label>
        </div>
        <div className="plan-btn-row">
          <button type="button" className="tb-btn primary" onClick={saveCashSettings}>Save cash-flow settings</button>
        </div>
        </>
        )}
        <div className="cost-lines">
          <div className="cost-line"><span>Grand total budget</span><span className="val">{money(cashFlow.grandTotal)}</span></div>
          <div className="cost-line"><span>Allocated activity budget</span><span className="val">{money(cashFlow.totalAllocated)}</span></div>
          <div className="cost-line"><span>Unallocated budget (e.g. markups under direct cost)</span><span className="val">{money(cashFlow.unallocatedBudget)}</span></div>
          <div className="cost-line"><span>Unscheduled allocation</span><span className="val">{money(cashFlow.unscheduledAllocation)}</span></div>
          <div className="cost-line grand"><span>Planned expenditure total</span><span className="val">{money(cashFlow.plannedExpenditureTotal)}</span></div>
          <div className="cost-line"><span>Planned payment certificates (net of retention)</span><span className="val">{money(cashFlow.plannedCertificatesTotal)}</span></div>
          <div className="cost-line"><span>Retention held from planned certificates</span><span className="val">{money(cashFlow.retentionTotal)}</span></div>
          <div className="cost-line"><span>Actual expenditure (recorded)</span><span className="val">{money(cashFlow.actualExpenditureTotal)}</span></div>
          <div className="cost-line"><span>Certified payments (recorded)</span><span className="val">{money(cashFlow.certifiedPaymentsTotal)}</span></div>
          <div className="cost-line"><span>Remaining budget (grand total − actual)</span><span className="val">{money(cashFlow.remainingBudget)}</span></div>
          <div className="cost-line"><span>Budget utilization (actual / grand total)</span><span className="val">{fmtQty(cashFlow.budgetUtilizationPct)}%</span></div>
          <div className="cost-line"><span>Planned utilization (planned / grand total)</span><span className="val">{fmtQty(cashFlow.plannedUtilizationPct)}%</span></div>
        </div>
        {cashFlow.warnings.map((w, i) => <div className="cost-warning" key={i}>{w.message}</div>)}
        <div className="cost-subhead">Monthly forecast</div>
        {cashFlow.monthly.length === 0 && <div className="muted small">No monthly forecast yet. Schedule activities linked to BOQ items to generate it.</div>}
        {cashFlow.monthly.map((m) => (
          <div className="plan-month" key={m.month}>
            <div className="plan-month-head"><strong>{m.month}</strong><span>Planned {money(m.plannedExpenditure)}</span></div>
            <div className="plan-month-grid">
              <span>Planned cumulative</span><span>{money(m.cumulativePlannedExpenditure)}</span>
              <span>Planned certificate</span><span>{money(m.plannedCertificate)}</span>
              <span>Certificate cumulative</span><span>{money(m.cumulativePlannedCertificates)}</span>
              <span>Retention held</span><span>{money(m.retentionHeld)}</span>
              <span>Actual expenditure</span><span>{money(m.actualExpenditure)}</span>
              <span>Actual cumulative</span><span>{money(m.cumulativeActualExpenditure)}</span>
              <span>Certified payments</span><span>{money(m.certifiedPayments)}</span>
              <span>Certified cumulative</span><span>{money(m.cumulativeCertifiedPayments)}</span>
            </div>
          </div>
        ))}
        <div className="cost-subhead">Activity budget distribution</div>
        {cashFlow.activityAllocations.length === 0 && <div className="muted small">No activities to allocate budget to.</div>}
        {cashFlow.activityAllocations.map((a) => (
          <div className="cost-card" key={a.activityId}>
            <div className="cost-card-head">
              <span className="cost-code">{a.code}</span>
              <strong>{a.name}</strong>
              {a.critical && <span className="cost-badge plan-critical">CRITICAL</span>}
              <span className="cost-badge">{a.scheduled ? `${a.workingDays ?? 0} day(s)` : 'unscheduled'}</span>
            </div>
            <div className="cost-meta">Direct cost: {money(a.directCost)} · Allocated budget: {money(a.allocatedCost)}</div>
            <div className="cost-meta">Dates: {a.startDate ?? '—'} → {a.finishDate ?? '—'} · Progress: {a.progressStatus} {fmtQty(a.progressPct)}%</div>
            {a.monthly.length > 0 && <div className="cost-meta">Monthly: {a.monthly.map((m) => `${m.month}: ${money(m.amount)}`).join(' · ')}</div>}
          </div>
        ))}
      </details>

      <details className="cost-section" open>
        <summary>Material and resource procurement forecast</summary>
        {cashFlow.procurementForecast.length === 0 && <div className="muted small">No procurement forecast yet. Link BOQ items to scheduled activities.</div>}
        {cashFlow.procurementForecast.map((f) => (
          <div className="cost-card" key={f.resourceId}>
            <div className="cost-card-head">
              <strong>{f.name}</strong>
              <span className="cost-badge">{f.categoryLabel}</span>
              <span className="cost-badge">{fmtQty(f.totalQuantity)} {f.unit}</span>
            </div>
            <div className="cost-meta">{f.monthly.map((m) => `${m.month}: ${fmtQty(m.quantity)} ${f.unit}`).join(' · ')}</div>
          </div>
        ))}
        <div className="cost-meta">Forecast spreads each resource contribution over the working dates of the activity that owns its BOQ item. Manual adjustments are excluded from this forecast.</div>
      </details>

      {isManager && (
      <details className="cost-section">
        <summary>Actual expenditure and certified payments ({planning.actualExpenditures.length + planning.paymentCertificates.length})</summary>
        <ActualRecordsEditor planning={planning} run={run} decimals={d} />
      </details>
      )}

      <div className="cost-foot">
        <div className="cost-meta">Standard construction phases supported: {COMMON_WBS_PHASES.join(' · ')}. Custom phases are allowed. Reports include resource requirements, schedule, critical path, monthly cash flow, budget distribution and procurement forecast.</div>
      </div>
    </div>
  );
}
