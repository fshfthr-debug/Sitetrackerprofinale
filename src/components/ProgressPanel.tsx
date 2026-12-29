import { useEffect, useState } from 'react';
import { engine, useEngineVersion } from '../engineInstance';
import { fetchConflicts, resolveConflict as resolveConflictApi } from '../api';
import { useUserRole } from '../auth';
import { mergeCapture } from '../engine/core/mergeCapture';
import { computeRiskScore } from '../engine/core/riskScore';
import { SYNC_BASE } from '../syncBase';
import { downloadText, safeFileName } from '../actions';
import { formatCostNumber } from '../engine/core/costing';
import type { ProgressMethod } from '../engine/core/planning';
import { PROGRESS_METHOD_LABELS } from '../engine/core/planning';
import type { ActivityProgressState, ProgressPerformance } from '../engine/core/progressCalc';
import { S_CURVE_PERIODS, type SCurvePeriod, type SCurveResult } from '../engine/core/progressCalc';
import {
  EAC_METHODS,
  EAC_METHOD_LABELS,
  EAC_METHOD_NOTES,
  type EacMethod,
} from '../engine/core/progress';
import {
  buildProgressPrintHtml,
  serializeProgressActivityCsv,
  serializeProgressEvmCsv,
  serializeProgressSCurveCsv,
} from '../engine/core/progressExport';

type RunFn = (action: () => { ok: boolean; error?: string }) => boolean;

function fmtQty(value: number): string {
  return Number.isFinite(value) ? String(Number(value.toPrecision(8))) : '—';
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function formatConflictValue(value: unknown): string {
  if (value === undefined) return '—';
  if (value === null) return 'null';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function conflictDiffRows(server: any, client: any): { key: string; server: any; client: any; differ: boolean }[] {
  const s = server && typeof server === 'object' ? server : {};
  const c = client && typeof client === 'object' ? client : {};
  const skip = new Set(['conflict', 'conflictWith', 'id']);
  const rows: { key: string; server: any; client: any; differ: boolean }[] = [];
  const keys = [...new Set([...Object.keys(s), ...Object.keys(c)])];
  for (const key of keys) {
    if (skip.has(key)) continue;
    const sv = s[key];
    const cv = c[key];
    const bothObjects = sv && typeof sv === 'object' && !Array.isArray(sv) && cv && typeof cv === 'object' && !Array.isArray(cv);
    if (bothObjects) {
      const subKeys = [...new Set([...Object.keys(sv), ...Object.keys(cv)])];
      for (const sub of subKeys) {
        rows.push({ key: `${key}.${sub}`, server: sv[sub], client: cv[sub], differ: JSON.stringify(sv[sub]) !== JSON.stringify(cv[sub]) });
      }
    } else {
      rows.push({ key, server: sv, client: cv, differ: JSON.stringify(sv) !== JSON.stringify(cv) });
    }
  }
  return rows;
}

export function ProgressPanel() {
  useEngineVersion();
  const [actionError, setActionError] = useState<string | null>(null);
  const [pdfBlocked, setPdfBlocked] = useState(false);
  const [reportingDate, setReportingDate] = useState(todayIso());
  const [selectedActivityId, setSelectedActivityId] = useState<string | null>(null);
  const [recordForm, setRecordForm] = useState({
    activityId: '',
    reportingDate: todayIso(),
    completedQuantity: '',
    percentComplete: '0',
    actualStartDate: '',
    actualFinishDate: '',
    notes: '',
    evidence: '',
  });
  const [baselineNote, setBaselineNote] = useState('');
  const [baselineReason, setBaselineReason] = useState('');
  const [baselineCapturedBy, setBaselineCapturedBy] = useState('');
  const [scurveStart, setScurveStart] = useState('');
  const [scurveEnd, setScurveEnd] = useState('');
  const [scurvePeriod, setScurvePeriod] = useState<SCurvePeriod>('weekly');
  const [scurveResult, setScurveResult] = useState<SCurveResult | null>(null);
  const [fieldCaptures, setFieldCaptures] = useState<any[]>([]);
  const [auditEntries, setAuditEntries] = useState<any[]>([]);
  const isManager = useUserRole() === 'manager';
  const [conflicts, setConflicts] = useState<any[]>([]);
  const [scurveError, setScurveError] = useState<string | null>(null);

  const planning = engine.hasActiveSession ? engine.doc.state.planning : null;
  const progress = engine.hasActiveSession ? engine.doc.state.progress : null;
  if (!engine.hasActiveSession || !planning || !progress) return <div className="empty-note">No drawing open.</div>;

  const doc = engine.doc;
  const perf = engine.getProgressPerformance(reportingDate);
  if (!perf) return <div className="empty-note">No drawing open.</div>;

  const activities = planning.activities;
  const selectedActivity = perf.activities.find((a) => a.activityId === selectedActivityId) ?? perf.activities[0] ?? null;
  const money = (v: number | null) => (v === null ? '—' : `${formatCostNumber(v, perf.roundingDecimals)} ${perf.currency}`);

  const run: RunFn = (action) => {
    const res = action();
    if (!res.ok) {
      setActionError(res.error ?? 'Action failed.');
      return false;
    }
    setActionError(null);
    return true;
  };

  useEffect(() => {
    const latest = [...progress.records].sort((a, b) => b.reportingDate.localeCompare(a.reportingDate))[0];
    if (latest && !reportingDate) setReportingDate(latest.reportingDate);
  }, [progress.records.length]);

  useEffect(() => {
    if (activities.length && !recordForm.activityId) {
      setRecordForm((f) => ({ ...f, activityId: activities[0].id }));
    }
  }, [activities.length]);

  useEffect(() => {
    const projectId = doc.state.projectId;
    if (!projectId) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`${SYNC_BASE}/sync`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ projectId, captures: [] }),
        });
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled) setFieldCaptures(Array.isArray(data.captures) ? data.captures : []);
        try {
          const ares = await fetch(`${SYNC_BASE}/audit?projectId=${encodeURIComponent(projectId)}`, { method: 'GET', credentials: 'include' });
          if (ares.ok) {
            const adata = await ares.json();
            if (!cancelled) setAuditEntries(Array.isArray(adata.entries) ? adata.entries : []);
          }
        } catch {
          // Ignore.
        }
        try {
          const cres = await fetchConflicts(projectId);
          if (cres.ok) {
            const cdata = await cres.json();
            if (!cancelled) setConflicts(Array.isArray(cdata.conflicts) ? cdata.conflicts : []);
          }
        } catch {
          // Ignore.
        }
      } catch {
        // Ignore network/auth errors; risk score falls back to EVM only.
      }
    })();
    return () => { cancelled = true; };
  }, [doc.state.projectId]);

  useEffect(() => {
    const base = perf.activeBaseline;
    if (!scurveStart) setScurveStart(base.schedule.projectStartDate);
    if (!scurveEnd) setScurveEnd(base.schedule.projectFinishDate ?? perf.reportingDate);
  }, [perf.activeBaseline.id]);

  const exportCsv = (name: string, text: string) => downloadText(`${safeFileName(doc.state.name)}-${name}.csv`, text, 'text/csv');



  const saveRecord = () => {
    const activity = activities.find((a) => a.id === recordForm.activityId);
    if (!activity) return;
    const method = activity.progressMethod ?? 'manual';
    const input: any = {
      activityId: recordForm.activityId,
      reportingDate: recordForm.reportingDate,
      actualStartDate: recordForm.actualStartDate.trim() === '' ? null : recordForm.actualStartDate,
      actualFinishDate: recordForm.actualFinishDate.trim() === '' ? null : recordForm.actualFinishDate,
      notes: recordForm.notes,
      evidence: recordForm.evidence,
    };
    if (method === 'quantity') {
      input.completedQuantity = Number(recordForm.completedQuantity);
    } else if (method === 'milestone') {
      input.percentComplete = recordForm.percentComplete === '100' ? 100 : 0;
    } else {
      input.percentComplete = Number(recordForm.percentComplete);
    }
    const ok = run(() => engine.saveProgressRecord(input));
    if (ok) {
      setRecordForm((f) => ({ ...f, completedQuantity: '', percentComplete: '0', notes: '', evidence: '' }));
    }
  };

  const captureBaseline = (kind: 'original' | 'revised') => {
    if (kind === 'revised' && !baselineReason.trim()) {
      setActionError('A reason is required to create a revised baseline.');
      return;
    }
    const ok = run(() =>
      engine.captureProgressBaseline({
        note: baselineNote,
        reason: baselineReason,
        capturedBy: baselineCapturedBy,
      }),
    );
    if (ok) {
      setBaselineNote('');
      setBaselineReason('');
    }
  };

  const setEacMethod = (method: EacMethod) => {
    run(() => engine.setProgressForecastSettings({ eacMethod: method }));
  };

  const generateScurve = () => {
    setScurveError(null);
    const result = engine.getProgressSCurve({
      startDate: scurveStart,
      endDate: scurveEnd,
      period: scurvePeriod,
    });
    if (!result) {
      setScurveError('Could not build the S-curve.');
      return;
    }
    if (!result.ok) {
      setScurveError(result.error ?? 'Could not build the S-curve.');
      return;
    }
    setScurveResult(result);
  };

  const exportPdf = () => {
    const win = window.open('', '_blank');
    if (!win) {
      setPdfBlocked(true);
      return;
    }
    setPdfBlocked(false);
    win.document.write(buildProgressPrintHtml({
      drawingName: doc.state.name,
      projectId: doc.state.projectId,
      exportedAt: new Date().toISOString(),
      perf,
      scurve: scurveResult,
    }));
    win.document.close();
    win.print();
  };

  const selectedMethod = activities.find((a) => a.id === recordForm.activityId)?.progressMethod ?? 'manual';

  const riskTrends = {
    conflictCount: fieldCaptures.filter((c) => c && c.conflict).length,
    lowProgressCount: fieldCaptures.filter((c) => c && c.type === 'progress' && Number(c.percentComplete) < 50).length,
    missingDataCount: fieldCaptures.filter((c) =>
      c && ((c.type === 'progress' && !c.activityId) || (c.type === 'survey' && (!Number.isFinite(c.x) || !Number.isFinite(c.y)))),
    ).length,
  };
  const riskResult = computeRiskScore({
    spi: perf.metrics.spi.value,
    cpi: perf.metrics.cpi.value,
    behindCount: perf.schedule.behindIds.length,
    delayedCriticalCount: perf.schedule.delayedCriticalIds.length,
    captureTrends: riskTrends,
  });
  const methodLabel = (m: ProgressMethod) => PROGRESS_METHOD_LABELS[m] ?? m;

  return (
    <div className="layers-panel cost-panel planning-panel">
      <div className="layer-actions boq-actions cost-actions">
        <button type="button" className="tb-btn primary" onClick={exportPdf}>Print / PDF report</button>
        <button type="button" className="tb-btn" onClick={() => exportCsv('progress-evm', serializeProgressEvmCsv(perf))}>EVM CSV</button>
        <button type="button" className="tb-btn" onClick={() => exportCsv('progress-activities', serializeProgressActivityCsv(perf))}>Activities CSV</button>
        <button type="button" className="tb-btn" disabled={!scurveResult} onClick={() => scurveResult && exportCsv('progress-scurve', serializeProgressSCurveCsv(scurveResult))}>S-curve CSV</button>
        <button type="button" className="tb-btn" onClick={() => downloadText(`${safeFileName(doc.state.name)}-progress.json`, JSON.stringify({ perf, progress }, null, 2), 'application/json')}>Progress JSON</button>
      </div>
      {pdfBlocked && <div className="cost-warning">PDF preview was blocked. Allow pop-ups for this site, then click Print / PDF report again.</div>}
      {actionError && <div className="cost-warning cost-action-error">{actionError}</div>}

      <details className="cost-section" open>
        <summary>Reporting date and baseline source</summary>
        <div className="cost-grid-2">
          <label className="cost-field">
            Reporting date
            <input type="date" className="cost-input" value={reportingDate} onChange={(e) => setReportingDate(e.target.value)} />
          </label>
          <label className="cost-field">
            Baseline source
            <input className="cost-input" readOnly value={`${perf.baselineSource} (revision ${perf.activeBaseline.revision})`} />
          </label>
        </div>
        <div className="cost-lines">
          <div className="cost-line"><span>Original approved budget</span><span className="val">{money(perf.cost.originalApprovedBudget)}</span></div>
          <div className="cost-line"><span>Active baseline budget (BAC)</span><span className="val">{money(perf.metrics.bac.value)}</span></div>
          <div className="cost-line"><span>Current estimate budget</span><span className="val">{money(perf.cost.currentEstimatedBudget)}</span></div>
          <div className="cost-line"><span>Activities in baseline</span><span className="val">{perf.activeBaseline.activities.length}</span></div>
        </div>
        {perf.warnings.length > 0 && perf.warnings.map((w, i) => <div className="cost-warning" key={i}>{w.message}</div>)}
      </details>

      <details className="cost-section" open>
        <summary>Earned value management</summary>
        <div className="plan-grid">
          <div className="plan-stat"><span className="plan-stat-label">BAC</span><span className="plan-stat-value">{money(perf.metrics.bac.value)}</span></div>
          <div className="plan-stat"><span className="plan-stat-label">PV</span><span className="plan-stat-value">{money(perf.metrics.pv.value)}</span></div>
          <div className="plan-stat"><span className="plan-stat-label">EV</span><span className="plan-stat-value">{money(perf.metrics.ev.value)}</span></div>
          <div className="plan-stat"><span className="plan-stat-label">AC</span><span className="plan-stat-value">{money(perf.metrics.ac.value)}</span></div>
          <div className="plan-stat"><span className="plan-stat-label">SV</span><span className="plan-stat-value">{money(perf.metrics.sv.value)}</span></div>
          <div className="plan-stat"><span className="plan-stat-label">CV</span><span className="plan-stat-value">{money(perf.metrics.cv.value)}</span></div>
          <div className="plan-stat"><span className="plan-stat-label">SPI</span><span className="plan-stat-value">{perf.metrics.spi.value === null ? perf.metrics.spi.status : fmtQty(perf.metrics.spi.value)}</span></div>
          <div className="plan-stat"><span className="plan-stat-label">CPI</span><span className="plan-stat-value">{perf.metrics.cpi.value === null ? perf.metrics.cpi.status : fmtQty(perf.metrics.cpi.value)}</span></div>
          <div className="plan-stat"><span className="plan-stat-label">EAC</span><span className="plan-stat-value">{money(perf.metrics.eac.value)}</span></div>
          <div className="plan-stat"><span className="plan-stat-label">ETC</span><span className="plan-stat-value">{money(perf.metrics.etc.value)}</span></div>
          <div className="plan-stat"><span className="plan-stat-label">VAC</span><span className="plan-stat-value">{money(perf.metrics.vac.value)}</span></div>
        </div>
        <div className="cost-lines">
          <div className="cost-line"><span>Planned physical progress</span><span className="val">{perf.physical.plannedPct.value === null ? perf.physical.plannedPct.status : `${fmtQty(perf.physical.plannedPct.value)}%`}</span></div>
          <div className="cost-line"><span>Actual physical progress</span><span className="val">{perf.physical.actualPct.value === null ? perf.physical.actualPct.status : `${fmtQty(perf.physical.actualPct.value)}%`}</span></div>
          <div className="cost-line"><span>Earned value progress</span><span className="val">{perf.physical.evPct.value === null ? perf.physical.evPct.status : `${fmtQty(perf.physical.evPct.value)}%`}</span></div>
          <div className="cost-line"><span>Actual expenditure</span><span className="val">{money(perf.cost.actualExpenditure)}</span></div>
          <div className="cost-line"><span>Certified payments</span><span className="val">{money(perf.cost.certifiedPayments)}</span></div>
          <div className="cost-line"><span>Remaining budget (current estimate − actual)</span><span className="val">{money(perf.cost.currentEstimatedBudget - perf.cost.actualExpenditure)}</span></div>
        </div>
        <div className="cost-meta">PV, EV and AC are separate values. Planned costs are not actual payments. Certified payments are not actual expenditure.</div>
      </details>

      <details className="cost-section">
        <summary>Forecast settings and completion forecast</summary>
        <label className="cost-field">
          EAC method
          <select className="cost-select" value={perf.cost.eacMethod} onChange={(e) => setEacMethod(e.target.value as EacMethod)}>
            {EAC_METHODS.map((m) => <option key={m} value={m}>{EAC_METHOD_LABELS[m]}</option>)}
          </select>
        </label>
        <div className="cost-meta">{EAC_METHOD_NOTES[perf.cost.eacMethod]}</div>
        <div className="cost-lines">
          <div className="cost-line"><span>Baseline completion date</span><span className="val">{perf.schedule.baselineCompletionDate ?? '—'}</span></div>
          <div className="cost-line"><span>Forecast completion date</span><span className="val">{perf.schedule.forecastCompletionDate ?? '—'}</span></div>
          <div className="cost-line"><span>Forecast delay (days)</span><span className="val">{perf.schedule.forecastDelayDays === null ? '—' : perf.schedule.forecastDelayDays}</span></div>
          <div className="cost-line"><span>Delayed critical activities</span><span className="val">{perf.schedule.delayedCriticalIds.length}</span></div>
          <div className="cost-line"><span>Activities behind plan</span><span className="val">{perf.schedule.behindIds.length}</span></div>
          <div className="cost-line"><span>Activities ahead of plan</span><span className="val">{perf.schedule.aheadIds.length}</span></div>
        </div>
        {perf.schedule.warnings.map((w, i) => <div className="cost-warning" key={i}>{w.message}</div>)}
      </details>

      <details className="cost-section">
        <summary>Progress entry</summary>
        <div className="cost-grid-2">
          <label className="cost-field">
            Activity
            <select className="cost-select" value={recordForm.activityId} onChange={(e) => setRecordForm({ ...recordForm, activityId: e.target.value })}>
              {activities.map((a) => <option key={a.id} value={a.id}>{a.code} — {a.name} ({methodLabel(a.progressMethod ?? 'manual')})</option>)}
            </select>
          </label>
          <label className="cost-field">
            Reporting date
            <input type="date" className="cost-input" value={recordForm.reportingDate} onChange={(e) => setRecordForm({ ...recordForm, reportingDate: e.target.value })} />
          </label>
        </div>
        <div className="cost-meta">Measurement method: {methodLabel(selectedMethod)}. The method is fixed for an activity once progress records exist.</div>
        {selectedMethod === 'quantity' && (
          <label className="cost-field">
            Completed quantity ({activities.find((a) => a.id === recordForm.activityId)?.unit ?? ''})
            <input className="cost-input" inputMode="decimal" value={recordForm.completedQuantity} onChange={(e) => setRecordForm({ ...recordForm, completedQuantity: e.target.value })} />
          </label>
        )}
        {selectedMethod === 'milestone' && (
          <label className="cost-field">
            Milestone achieved
            <select className="cost-select" value={recordForm.percentComplete} onChange={(e) => setRecordForm({ ...recordForm, percentComplete: e.target.value })}>
              <option value="0">No (0%)</option>
              <option value="100">Yes (100%)</option>
            </select>
          </label>
        )}
        {selectedMethod === 'manual' && (
          <label className="cost-field">
            Percent complete
            <input className="cost-input" inputMode="decimal" value={recordForm.percentComplete} onChange={(e) => setRecordForm({ ...recordForm, percentComplete: e.target.value })} />
          </label>
        )}
        <div className="cost-grid-2">
          <label className="cost-field">
            Actual start date
            <input type="date" className="cost-input" value={recordForm.actualStartDate} onChange={(e) => setRecordForm({ ...recordForm, actualStartDate: e.target.value })} />
          </label>
          <label className="cost-field">
            Actual finish date
            <input type="date" className="cost-input" value={recordForm.actualFinishDate} onChange={(e) => setRecordForm({ ...recordForm, actualFinishDate: e.target.value })} />
          </label>
        </div>
        <label className="cost-field">
          Notes
          <input className="cost-input" value={recordForm.notes} onChange={(e) => setRecordForm({ ...recordForm, notes: e.target.value })} />
        </label>
        <label className="cost-field">
          Evidence / source reference
          <input className="cost-input" value={recordForm.evidence} onChange={(e) => setRecordForm({ ...recordForm, evidence: e.target.value })} />
        </label>
        <div className="plan-btn-row">
          <button type="button" className="tb-btn primary" onClick={saveRecord}>Save progress record</button>
        </div>
        <div className="cost-meta">Progress records are appended, not overwritten. Over-completion is rejected. Missing data is never fabricated.</div>
      </details>

      <details className="cost-section">
        <summary>Baseline capture ({progress.baselines.length})</summary>
        <div className="cost-grid-2">
          <label className="cost-field">
            Note
            <input className="cost-input" value={baselineNote} onChange={(e) => setBaselineNote(e.target.value)} />
          </label>
          <label className="cost-field">
            Captured by
            <input className="cost-input" value={baselineCapturedBy} onChange={(e) => setBaselineCapturedBy(e.target.value)} />
          </label>
        </div>
        {progress.baselines.length > 0 && (
          <label className="cost-field">
            Reason for revised baseline (required)
            <input className="cost-input" value={baselineReason} onChange={(e) => setBaselineReason(e.target.value)} />
          </label>
        )}
        <div className="plan-btn-row">
          <button type="button" className="tb-btn primary" onClick={() => captureBaseline(progress.baselines.length === 0 ? 'original' : 'revised')}>
            {progress.baselines.length === 0 ? 'Capture original baseline' : 'Capture revised baseline'}
          </button>
        </div>
        <div className="cost-meta">Capturing a baseline snapshots the current schedule and cost allocation. Existing baselines are preserved; revised baselines require a reason.</div>
        {progress.baselines.map((b) => (
          <div className="cost-card" key={b.id}>
            <div className="cost-card-head">
              <strong>Revision {b.revision}</strong>
              <span className="cost-badge">{b.kind}</span>
              <span className="cost-badge">{b.capturedAt || 'not dated'}</span>
            </div>
            <div className="cost-meta">Activities: {b.activities.length} · Budget: {formatCostNumber(b.cost.grandTotal, b.cost.roundingDecimals)} {b.cost.currency}</div>
            {b.note && <div className="cost-meta">Note: {b.note}</div>}
            {b.reason && <div className="cost-meta">Reason: {b.reason}</div>}
          </div>
        ))}
      </details>

      <details className="cost-section" open>
        <summary>Activity drill-down ({perf.activities.length})</summary>
        <div className="cost-grid-2">
          <label className="cost-field">
            Activity
            <select className="cost-select" value={selectedActivity?.activityId ?? ''} onChange={(e) => setSelectedActivityId(e.target.value)}>
              {perf.activities.map((a) => <option key={a.activityId} value={a.activityId}>{a.code} — {a.name}</option>)}
            </select>
          </label>
        </div>
        {selectedActivity && <ActivityDetail activity={selectedActivity} perf={perf} />}
      </details>

      <details className="cost-section" open>
        <summary>Progress variance to plan</summary>
        <div className="cost-lines">
          {perf.activities
            .map((a) => ({ ...a, variance: (a.percentComplete ?? 0) - (a.plannedPercentAtDate ?? 0) }))
            .sort((a, b) => a.variance - b.variance)
            .map((a) => (
              <div className="cost-line" key={a.activityId}>
                <span>{a.code} — {a.name}</span>
                <span className="val">{fmtQty(a.percentComplete)}% vs {fmtQty(a.plannedPercentAtDate)}% ({a.variance >= 0 ? '+' : ''}{fmtQty(a.variance)}%)</span>
              </div>
            ))}
        </div>
        <div className="cost-meta">Negative variance means behind plan.</div>
      </details>

      <details className="cost-section" open>
        <summary>Risk score from field data</summary>
        <div className="cost-lines">
          <div className="cost-line"><span>Risk score</span><span className="val">{riskResult.score} / 100 ({riskResult.level})</span></div>
          <div className="cost-line"><span>SPI</span><span className="val">{perf.metrics.spi.value === null ? '—' : fmtQty(perf.metrics.spi.value)}</span></div>
          <div className="cost-line"><span>CPI</span><span className="val">{perf.metrics.cpi.value === null ? '—' : fmtQty(perf.metrics.cpi.value)}</span></div>
          <div className="cost-line"><span>Activities behind plan</span><span className="val">{perf.schedule.behindIds.length}</span></div>
          <div className="cost-line"><span>Delayed critical activities</span><span className="val">{perf.schedule.delayedCriticalIds.length}</span></div>
          <div className="cost-line"><span>Field conflicts</span><span className="val">{riskTrends.conflictCount}</span></div>
          <div className="cost-meta">Higher score means higher risk. Score uses SPI, CPI, behind-plan count, delayed critical activities, and field capture trends.</div>
        </div>
      </details>

      {isManager && (
      <details className="cost-section" open>
        <summary>Conflict inbox ({conflicts.length})</summary>
        <div className="cost-lines">
          {conflicts.map((c) => (
            <div className="cost-card" key={c.captureId}>
              <div className="cost-card-head"><strong>{c.captureId}</strong><span className="cost-badge">{c.createdAt}</span></div>
              <div className="conflict-diff">
                <div className="conflict-diff-head"><span>Field</span><span>Server</span><span>Client</span></div>
                {conflictDiffRows(c.server, c.client).length === 0 && <div className="cost-meta">No fields to compare.</div>}
                {conflictDiffRows(c.server, c.client).map((row) => (
                  <div className={`conflict-diff-row${row.differ ? ' differs' : ''}`} key={row.key}>
                    <span className="conflict-diff-key">{row.key}</span>
                    <span className="conflict-diff-val">{formatConflictValue(row.server)}</span>
                    <span className="conflict-diff-val">{formatConflictValue(row.client)}</span>
                  </div>
                ))}
              </div>
              <div className="plan-btn-row">
                <button type="button" className="tb-btn" onClick={async () => { const res = await resolveConflictApi(doc.state.projectId || '', c.captureId, 'keep-server'); if (res.ok) setConflicts((p) => p.filter((x) => x.captureId !== c.captureId)); }}>Keep server</button>
                <button type="button" className="tb-btn" onClick={async () => { const res = await resolveConflictApi(doc.state.projectId || '', c.captureId, 'keep-client'); if (res.ok) setConflicts((p) => p.filter((x) => x.captureId !== c.captureId)); }}>Keep client</button>
                <button type="button" className="tb-btn primary" onClick={async () => { const merged = mergeCapture(c.server, c.client); const res = await resolveConflictApi(doc.state.projectId || '', c.captureId, 'merge', merged); if (res.ok) setConflicts((p) => p.filter((x) => x.captureId !== c.captureId)); }}>Merge</button>
              </div>
            </div>
          ))}
          {conflicts.length === 0 && <div className="cost-meta">No open conflicts.</div>}
        </div>
      </details>
      )}

      {isManager && (
      <details className="cost-section">
        <summary>Audit trail ({auditEntries.length})</summary>
        <div className="cost-lines">
          {auditEntries.slice(0, 20).map((e) => (
            <div className="cost-line" key={e.captureId}>
              <span>{e.type} · {e.captureId}</span>
              <span className="val">{e.ownerId} · {e.createdAt}</span>
            </div>
          ))}
          {auditEntries.length > 20 && <div className="cost-meta">… {auditEntries.length - 20} more entries.</div>}
        </div>
      </details>
      )}

      <details className="cost-section" open>
        <summary>S-curves</summary>
        <div className="cost-grid-2">
          <label className="cost-field">
            Start date
            <input type="date" className="cost-input" value={scurveStart} onChange={(e) => setScurveStart(e.target.value)} />
          </label>
          <label className="cost-field">
            End date
            <input type="date" className="cost-input" value={scurveEnd} onChange={(e) => setScurveEnd(e.target.value)} />
          </label>
        </div>
        <div className="cost-grid-2">
          <label className="cost-field">
            Period
            <select className="cost-select" value={scurvePeriod} onChange={(e) => setScurvePeriod(e.target.value as SCurvePeriod)}>
              {S_CURVE_PERIODS.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </label>
          <div className="plan-btn-row">
            <button type="button" className="tb-btn primary" onClick={generateScurve}>Generate S-curve</button>
          </div>
        </div>
        {scurveError && <div className="cost-warning">{scurveError}</div>}
        {scurveResult && (
          <div>
            <div className="cost-meta">Points: {scurveResult.bucketCount} · Source: {scurveResult.baselineSource} · Currency: {scurveResult.currency}</div>
            <div className="cost-lines">
              {scurveResult.points.slice(0, 8).map((p) => (
                <div className="cost-line" key={p.date}>
                  <span>{p.period}</span>
                  <span className="val">Planned {fmtQty(p.plannedPhysicalPct)}% · Actual {fmtQty(p.actualPhysicalPct)}% · EV {fmtQty(p.evPct)}%</span>
                </div>
              ))}
              {scurveResult.points.length > 8 && <div className="cost-meta">… {scurveResult.points.length - 8} more points in the exported CSV.</div>}
            </div>
            {scurveResult.warnings.map((w, i) => <div className="cost-warning" key={i}>{w.message}</div>)}
          </div>
        )}
      </details>

      <div className="cost-foot">
        <div className="cost-meta">Progress formulas: PV, EV, AC, BAC, SV, CV, SPI, CPI, EAC, ETC, VAC. Zero denominators and missing values are reported, not fabricated. Approved baselines are never overwritten.</div>
      </div>
    </div>
  );
}

function ActivityDetail({ activity, perf }: { activity: ActivityProgressState; perf: ProgressPerformance }) {
  return (
    <div className="plan-detail">
      <div className="cost-subhead">Drill-down: {activity.code} — {activity.name}</div>
      <div className="cost-lines">
        <div className="cost-line"><span>Phase</span><span className="val">{activity.phase || '—'}</span></div>
        <div className="cost-line"><span>Progress method</span><span className="val">{activity.progressMethod}</span></div>
        <div className="cost-line"><span>Percent complete</span><span className="val">{fmtQty(activity.percentComplete)}%</span></div>
        <div className="cost-line"><span>Planned % at reporting date</span><span className="val">{fmtQty(activity.plannedPercentAtDate)}%</span></div>
        <div className="cost-line"><span>Completed quantity</span><span className="val">{fmtQty(activity.completedQuantity)} {activity.unit}</span></div>
        <div className="cost-line"><span>Remaining quantity</span><span className="val">{fmtQty(activity.remainingQuantity)} {activity.unit}</span></div>
        <div className="cost-line"><span>Baseline budget</span><span className="val">{formatCostNumber(activity.baselineBudget, perf.roundingDecimals)} {perf.currency}</span></div>
        <div className="cost-line"><span>Planned value (PV)</span><span className="val">{formatCostNumber(activity.plannedValue, perf.roundingDecimals)} {perf.currency}</span></div>
        <div className="cost-line"><span>Earned value (EV)</span><span className="val">{formatCostNumber(activity.earnedValue, perf.roundingDecimals)} {perf.currency}</span></div>
        <div className="cost-line"><span>Actual cost linked</span><span className="val">{formatCostNumber(activity.actualCostLinked, perf.roundingDecimals)} {perf.currency}</span></div>
        <div className="cost-line"><span>Baseline dates</span><span className="val">{activity.plannedStartDate ?? '—'} → {activity.plannedFinishDate ?? '—'}</span></div>
        <div className="cost-line"><span>Forecast dates</span><span className="val">{activity.forecastStart ?? '—'} → {activity.forecastFinish ?? '—'}</span></div>
        <div className="cost-line"><span>Forecast variance (days)</span><span className="val">{activity.forecastVarianceDays === null ? '—' : activity.forecastVarianceDays}</span></div>
        <div className="cost-line"><span>Schedule status</span><span className="val">{activity.scheduleStatus}</span></div>
        <div className="cost-line"><span>Remaining duration</span><span className="val">{activity.remainingDurationDays === null ? '—' : `${fmtQty(activity.remainingDurationDays)} days`}</span></div>
        <div className="cost-line"><span>Record source</span><span className="val">{activity.recordSource}</span></div>
        <div className="cost-line"><span>Progress records as of date</span><span className="val">{activity.recordsAsOfDate}</span></div>
      </div>
      {activity.latestRecord && (
        <div className="cost-card">
          <div className="cost-card-head"><strong>Latest progress record</strong><span className="cost-badge">{activity.latestRecord.reportingDate}</span></div>
          <div className="cost-meta">Actual start: {activity.latestRecord.actualStartDate ?? '—'} · Actual finish: {activity.latestRecord.actualFinishDate ?? '—'}</div>
          {activity.latestRecord.notes && <div className="cost-meta">Notes: {activity.latestRecord.notes}</div>}
          {activity.latestRecord.evidence && <div className="cost-meta">Evidence: {activity.latestRecord.evidence}</div>}
        </div>
      )}
      {activity.warnings.map((w, i) => <div className="cost-warning" key={i}>{w}</div>)}
      {activity.delayedCritical && <div className="cost-warning">Delayed critical activity.</div>}
    </div>
  );
}
