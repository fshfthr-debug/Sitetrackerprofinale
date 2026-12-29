import { useEffect, useState } from 'react';
import { engine } from '../engineInstance';
import { newId } from '../engine/core/ids';
import type { BoqItem } from '../engine/core/boq';
import { RATE_COMPONENT_KINDS, formatCostNumber } from '../engine/core/costing';
import {
  COMMON_WBS_PHASES,
  PROGRESS_METHODS,
  PROGRESS_METHOD_LABELS,
  PROGRESS_STATUSES,
  RESOURCE_CATEGORIES,
  RESOURCE_CATEGORY_LABELS,
  type PlanningState,
  type ResourceCategory,
  type ResourceDefinition,
  type WbsActivity,
} from '../engine/core/planning';

type RunFn = (action: () => { ok: boolean; error?: string }) => boolean;

function parseNum(text: string): number {
  const t = text.trim();
  return t === '' ? Number.NaN : Number(t);
}

function qty(value: number): string {
  return Number.isFinite(value) ? String(Number(value.toPrecision(8))) : '—';
}

// ---- Resource definitions -------------------------------------------------

export function ResourceDefinitionsEditor({ planning, run }: { planning: PlanningState; run: RunFn }) {
  const blank = (): ResourceDefinition => ({ id: '', kind: 'material', name: '', category: 'cement', unit: '', notes: '' });
  const [draft, setDraft] = useState<ResourceDefinition>(blank);
  const [editing, setEditing] = useState(false);

  const save = () => {
    const res = run(() => engine.saveResourceDefinition({ ...draft, id: draft.id || newId('resdef'), notes: draft.notes ?? '' }));
    if (res) {
      setDraft(blank());
      setEditing(false);
    }
  };

  return (
    <div>
      <div className="cost-meta">
        Definitions match rate-analysis components by kind and exact name (case-insensitive). Units use exact conversions only: kg ↔ t and L ↔ m3. Other different units are reported as incompatible and excluded from totals.
      </div>
      {planning.resourceDefinitions.length === 0 && <div className="muted small">No resource definitions yet. Unmatched components are grouped under fallback categories with missing-definition warnings.</div>}
      {planning.resourceDefinitions.map((d) => (
        <div className="cost-card" key={d.id}>
          <div className="cost-card-head">
            <strong>{d.name}</strong>
            <span className="cost-badge">{d.kind}</span>
            <span className="cost-badge ok">{RESOURCE_CATEGORY_LABELS[d.category]}</span>
            <span className="cost-badge">{d.unit}</span>
          </div>
          {d.notes && <div className="cost-meta">{d.notes}</div>}
          <div className="plan-btn-row">
            <button type="button" className="tb-btn" onClick={() => { setDraft({ ...d }); setEditing(true); }}>Edit</button>
            <button type="button" className="tb-btn" onClick={() => run(() => engine.deleteResourceDefinition(d.id))}>Delete</button>
          </div>
        </div>
      ))}
      <div className="cost-subhead">{editing ? 'Edit resource definition' : 'Add resource definition'}</div>
      <div className="cost-grid-2">
        <label className="cost-field">
          Component kind
          <select className="cost-select" value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as ResourceDefinition['kind'] })}>
            {RATE_COMPONENT_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
          </select>
        </label>
        <label className="cost-field">
          Resource category
          <select className="cost-select" value={draft.category} onChange={(e) => setDraft({ ...draft, category: e.target.value as ResourceCategory })}>
            {RESOURCE_CATEGORIES.map((c) => <option key={c} value={c}>{RESOURCE_CATEGORY_LABELS[c]}</option>)}
          </select>
        </label>
      </div>
      <label className="cost-field">
        Component name (matches rate analysis)
        <input className="cost-input" value={draft.name} placeholder="e.g. cement" onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
      </label>
      <div className="cost-grid-2">
        <label className="cost-field">
          Reporting unit
          <input className="cost-input" value={draft.unit} placeholder="e.g. t, m3, day, hr" onChange={(e) => setDraft({ ...draft, unit: e.target.value })} />
        </label>
        <label className="cost-field">
          Notes
          <input className="cost-input" value={draft.notes ?? ''} placeholder="Optional" onChange={(e) => setDraft({ ...draft, notes: e.target.value })} />
        </label>
      </div>
      <div className="plan-btn-row">
        <button type="button" className="tb-btn primary" onClick={save}>{editing ? 'Save changes' : 'Add definition'}</button>
        {editing && <button type="button" className="tb-btn" onClick={() => { setDraft(blank()); setEditing(false); }}>Cancel</button>}
      </div>
    </div>
  );
}

// ---- Productivity assumptions --------------------------------------------

export function ProductivityEditor({ planning, run }: { planning: PlanningState; run: RunFn }) {
  const blank = () => ({ id: '', name: '', applicableActivity: '', value: '', unit: '', source: '', assumptions: '' });
  const [draft, setDraft] = useState(blank);
  const [editing, setEditing] = useState(false);

  const save = () => {
    const res = run(() => engine.saveProductivity({
      id: draft.id || newId('prod'),
      name: draft.name,
      applicableActivity: draft.applicableActivity,
      value: parseNum(draft.value),
      unit: draft.unit,
      source: draft.source,
      assumptions: draft.assumptions,
    }));
    if (res) {
      setDraft(blank());
      setEditing(false);
    }
  };

  return (
    <div>
      <div className="cost-warning">Productivity values are user-entered assumptions with a stated source and assumptions. They are never verified actual performance. Duration = Quantity ÷ (Daily production per crew × Crews).</div>
      {planning.productivity.length === 0 && <div className="muted small">No productivity assumptions yet. Activities without one cannot be scheduled.</div>}
      {planning.productivity.map((p) => (
        <div className="cost-card" key={p.id}>
          <div className="cost-card-head">
            <strong>{p.name}</strong>
            <span className="cost-badge">{p.applicableActivity}</span>
          </div>
          <div className="cost-meta">{qty(p.value)} {p.unit}</div>
          <div className="cost-meta">Source: {p.source}</div>
          <div className="cost-meta">Assumptions: {p.assumptions}</div>
          <div className="plan-btn-row">
            <button type="button" className="tb-btn" onClick={() => { setDraft({ id: p.id, name: p.name, applicableActivity: p.applicableActivity, value: String(p.value), unit: p.unit, source: p.source, assumptions: p.assumptions }); setEditing(true); }}>Edit</button>
            <button type="button" className="tb-btn" onClick={() => run(() => engine.deleteProductivity(p.id))}>Delete</button>
          </div>
        </div>
      ))}
      <div className="cost-subhead">{editing ? 'Edit productivity assumption' : 'Add productivity assumption'}</div>
      <div className="cost-grid-2">
        <label className="cost-field">
          Assumption name
          <input className="cost-input" value={draft.name} placeholder="e.g. Excavation per excavator-day" onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
        </label>
        <label className="cost-field">
          Applicable activity
          <input className="cost-input" list="plan-activity-types" value={draft.applicableActivity} placeholder="e.g. Earthworks" onChange={(e) => setDraft({ ...draft, applicableActivity: e.target.value })} />
        </label>
      </div>
      <div className="cost-grid-2">
        <label className="cost-field">
          Daily production per crew / unit
          <input className="cost-input" inputMode="decimal" value={draft.value} placeholder="e.g. 500" onChange={(e) => setDraft({ ...draft, value: e.target.value })} />
        </label>
        <label className="cost-field">
          Production unit
          <input className="cost-input" value={draft.unit} placeholder="e.g. m3/equipment-day" onChange={(e) => setDraft({ ...draft, unit: e.target.value })} />
        </label>
      </div>
      <label className="cost-field">
        Source or reference (required)
        <input className="cost-input" value={draft.source} placeholder="e.g. company historical record, reference manual" onChange={(e) => setDraft({ ...draft, source: e.target.value })} />
      </label>
      <label className="cost-field">
        Assumptions (required)
        <textarea className="cost-input plan-textarea" rows={2} value={draft.assumptions} placeholder="State the conditions behind this value." onChange={(e) => setDraft({ ...draft, assumptions: e.target.value })} />
      </label>
      <div className="plan-btn-row">
        <button type="button" className="tb-btn primary" onClick={save}>{editing ? 'Save changes' : 'Add assumption'}</button>
        {editing && <button type="button" className="tb-btn" onClick={() => { setDraft(blank()); setEditing(false); }}>Cancel</button>}
      </div>
    </div>
  );
}

// ---- WBS activities ------------------------------------------------------

export function ActivitiesEditor({ planning, boq, run }: { planning: PlanningState; boq: readonly BoqItem[]; run: RunFn }) {
  const blank = () => ({
    id: '',
    code: '',
    name: '',
    phase: '',
    activityType: '',
    description: '',
    boqItemIds: [] as string[],
    quantity: '',
    unit: '',
    productivityId: '',
    crews: '1',
    responsibleTeam: '',
    progressStatus: 'not-started',
    progressPct: '0',
    progressMethod: 'manual',
    notes: '',
  });
  const [draft, setDraft] = useState(blank);
  const [editing, setEditing] = useState(false);

  const toggleItem = (itemId: string) => {
    setDraft((d) => ({ ...d, boqItemIds: d.boqItemIds.includes(itemId) ? d.boqItemIds.filter((x) => x !== itemId) : [...d.boqItemIds, itemId] }));
  };

  const save = () => {
    const activity: WbsActivity = {
      id: draft.id || newId('act'),
      code: draft.code,
      name: draft.name,
      phase: draft.phase,
      activityType: draft.activityType,
      description: draft.description,
      boqItemIds: draft.boqItemIds,
      quantity: parseNum(draft.quantity),
      unit: draft.unit,
      productivityId: draft.productivityId || null,
      crews: parseNum(draft.crews),
      responsibleTeam: draft.responsibleTeam,
      progressStatus: draft.progressStatus as WbsActivity['progressStatus'],
      progressPct: parseNum(draft.progressPct),
      progressMethod: draft.progressMethod as WbsActivity['progressMethod'],
      notes: draft.notes,
    };
    const res = run(() => engine.saveActivity(activity));
    if (res) {
      setDraft(blank());
      setEditing(false);
    }
  };

  const edit = (a: WbsActivity) => {
    setDraft({
      id: a.id,
      code: a.code,
      name: a.name,
      phase: a.phase,
      activityType: a.activityType,
      description: a.description,
      boqItemIds: [...a.boqItemIds],
      quantity: String(a.quantity),
      unit: a.unit,
      productivityId: a.productivityId ?? '',
      crews: String(a.crews),
      responsibleTeam: a.responsibleTeam,
      progressStatus: a.progressStatus,
      progressPct: String(a.progressPct),
      progressMethod: a.progressMethod ?? 'manual',
      notes: a.notes,
    });
    setEditing(true);
  };

  return (
    <div>
      <div className="cost-meta">Use standard workflows or custom phases. A BOQ item counts toward only the first activity that links it. Progress status and percent are stored separately from planned schedule dates.</div>
      {planning.activities.length === 0 && <div className="muted small">No WBS activities yet.</div>}
      {planning.activities.map((a) => {
        const prod = planning.productivity.find((p) => p.id === a.productivityId);
        return (
          <div className="cost-card" key={a.id}>
            <div className="cost-card-head">
              <span className="cost-code">{a.code}</span>
              <strong>{a.name}</strong>
              <span className="cost-badge">{a.phase}</span>
              <span className="cost-badge">{a.progressStatus} {qty(a.progressPct)}%</span>
            </div>
            <div className="cost-meta">Quantity: {qty(a.quantity)} {a.unit} · Crews/units: {qty(a.crews)} · Team: {a.responsibleTeam || '—'}</div>
            <div className="cost-meta">Productivity: {prod ? `${prod.name} (${qty(prod.value)} ${prod.unit})` : 'None selected — duration cannot be calculated'}</div>
            {a.boqItemIds.length > 0 && <div className="cost-meta">BOQ links: {a.boqItemIds.map((id) => boq.find((b) => b.id === id)?.code ?? id).join(', ')}</div>}
            <div className="plan-btn-row">
              <button type="button" className="tb-btn" onClick={() => edit(a)}>Edit</button>
              <button type="button" className="tb-btn" onClick={() => run(() => engine.deleteActivity(a.id))}>Delete</button>
            </div>
          </div>
        );
      })}
      <div className="cost-subhead">{editing ? 'Edit WBS activity' : 'Add WBS activity'}</div>
      <div className="cost-grid-2">
        <label className="cost-field">
          Code
          <input className="cost-input" value={draft.code} placeholder="e.g. EW-01" onChange={(e) => setDraft({ ...draft, code: e.target.value })} />
        </label>
        <label className="cost-field">
          Name
          <input className="cost-input" value={draft.name} placeholder="e.g. Bulk excavation" onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
        </label>
      </div>
      <div className="cost-grid-2">
        <label className="cost-field">
          Phase
          <input className="cost-input" list="plan-phases" value={draft.phase} placeholder="e.g. Earthworks" onChange={(e) => setDraft({ ...draft, phase: e.target.value })} />
        </label>
        <label className="cost-field">
          Activity type
          <input className="cost-input" value={draft.activityType} placeholder="e.g. Excavation" onChange={(e) => setDraft({ ...draft, activityType: e.target.value })} />
        </label>
      </div>
      <div className="cost-grid-2">
        <label className="cost-field">
          Quantity
          <input className="cost-input" inputMode="decimal" value={draft.quantity} onChange={(e) => setDraft({ ...draft, quantity: e.target.value })} />
        </label>
        <label className="cost-field">
          Unit
          <input className="cost-input" value={draft.unit} placeholder="e.g. m3" onChange={(e) => setDraft({ ...draft, unit: e.target.value })} />
        </label>
      </div>
      <div className="cost-grid-2">
        <label className="cost-field">
          Productivity assumption
          <select className="cost-select" value={draft.productivityId} onChange={(e) => setDraft({ ...draft, productivityId: e.target.value })}>
            <option value="">— None —</option>
            {planning.productivity.map((p) => <option key={p.id} value={p.id}>{p.name} ({qty(p.value)} {p.unit})</option>)}
          </select>
        </label>
        <label className="cost-field">
          Crews / equipment units
          <input className="cost-input" inputMode="decimal" value={draft.crews} onChange={(e) => setDraft({ ...draft, crews: e.target.value })} />
        </label>
      </div>
      <div className="cost-grid-2">
        <label className="cost-field">
          Responsible team
          <input className="cost-input" value={draft.responsibleTeam} onChange={(e) => setDraft({ ...draft, responsibleTeam: e.target.value })} />
        </label>
        <label className="cost-field">
          Progress status
          <select className="cost-select" value={draft.progressStatus} onChange={(e) => setDraft({ ...draft, progressStatus: e.target.value })}>
            {PROGRESS_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
      </div>
      <div className="cost-grid-2">
        <label className="cost-field">
          Progress measurement method
          <select className="cost-select" value={draft.progressMethod} onChange={(e) => setDraft({ ...draft, progressMethod: e.target.value })}>
            {PROGRESS_METHODS.map((m) => <option key={m} value={m}>{PROGRESS_METHOD_LABELS[m]}</option>)}
          </select>
        </label>
        <label className="cost-field">
          Progress (%)
          <input className="cost-input" inputMode="decimal" value={draft.progressPct} onChange={(e) => setDraft({ ...draft, progressPct: e.target.value })} />
        </label>
      </div>
      <label className="cost-field">
        Description
        <input className="cost-input" value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
      </label>
      <label className="cost-field">
        Notes
        <input className="cost-input" value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} />
      </label>
      <div className="cost-subhead">Linked BOQ items (optional)</div>
      {boq.length === 0 && <div className="muted small">No BOQ items in this drawing.</div>}
      <div className="plan-checklist">
        {boq.map((item) => (
          <label key={item.id} className="plan-check">
            <input type="checkbox" checked={draft.boqItemIds.includes(item.id)} onChange={() => toggleItem(item.id)} />
            <span><span className="cost-code">{item.code}</span> {item.description} ({qty(item.quantity)} {item.unit})</span>
          </label>
        ))}
      </div>
      <div className="plan-btn-row">
        <button type="button" className="tb-btn primary" onClick={save}>{editing ? 'Save changes' : 'Add activity'}</button>
        {editing && <button type="button" className="tb-btn" onClick={() => { setDraft(blank()); setEditing(false); }}>Cancel</button>}
      </div>
      <datalist id="plan-phases">{COMMON_WBS_PHASES.map((p) => <option key={p} value={p} />)}</datalist>
      <datalist id="plan-activity-types">{planning.activities.map((a) => <option key={a.id} value={a.activityType} />)}</datalist>
    </div>
  );
}

// ---- Dependencies and calendar -------------------------------------------

const WEEKDAY_LABELS: Array<[number, string]> = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [7, 'Sun']];

export function DependenciesCalendarEditor({ planning, run }: { planning: PlanningState; run: RunFn }) {
  const [startDate, setStartDate] = useState(planning.schedule.projectStartDate);
  const [workDays, setWorkDays] = useState<number[]>(planning.schedule.calendar.workDays);
  const [holidaysText, setHolidaysText] = useState(planning.schedule.calendar.holidays.join('\n'));
  const [pred, setPred] = useState('');
  const [succ, setSucc] = useState('');

  useEffect(() => {
    setStartDate(planning.schedule.projectStartDate);
    setWorkDays(planning.schedule.calendar.workDays);
    setHolidaysText(planning.schedule.calendar.holidays.join('\n'));
  }, [planning.schedule.projectStartDate, planning.schedule.calendar.workDays.join(','), planning.schedule.calendar.holidays.join(',')]);

  const toggleDay = (day: number) => setWorkDays((days) => (days.includes(day) ? days.filter((d) => d !== day) : [...days, day].sort((a, b) => a - b)));
  const saveCalendar = () => {
    const holidays = holidaysText.split(/[\s,;]+/).map((h) => h.trim()).filter(Boolean);
    run(() => engine.setScheduleSettings({ projectStartDate: startDate, calendar: { workDays, holidays } }));
  };
  const codeOf = (id: string) => planning.activities.find((a) => a.id === id)?.code ?? id;
  const addDependency = () => {
    if (!pred || !succ) return;
    const ok = run(() => engine.saveDependency({ id: newId('dep'), predecessorId: pred, successorId: succ, type: 'FS' }));
    if (ok) {
      setPred('');
      setSucc('');
    }
  };

  return (
    <div>
      <div className="cost-subhead">Working calendar</div>
      <label className="cost-field">
        Project start date
        <input type="date" className="cost-input" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
      </label>
      <div className="cost-subhead">Working days</div>
      <div className="plan-weekdays">
        {WEEKDAY_LABELS.map(([day, label]) => (
          <label key={day} className="plan-check">
            <input type="checkbox" checked={workDays.includes(day)} onChange={() => toggleDay(day)} />
            {label}
          </label>
        ))}
      </div>
      <label className="cost-field">
        Holidays (one YYYY-MM-DD per line or comma-separated)
        <textarea className="cost-input plan-textarea" rows={2} value={holidaysText} placeholder="2026-01-12" onChange={(e) => setHolidaysText(e.target.value)} />
      </label>
      <div className="plan-btn-row">
        <button type="button" className="tb-btn primary" onClick={saveCalendar}>Save calendar</button>
      </div>

      <div className="cost-subhead">Finish-to-start dependencies</div>
      {planning.dependencies.length === 0 && <div className="muted small">No dependencies yet. Without dependencies all activities start on the first working day.</div>}
      {planning.dependencies.map((d) => (
        <div className="cost-card" key={d.id}>
          <div className="cost-card-head">
            <span className="cost-code">{codeOf(d.predecessorId)}</span>
            <span>→</span>
            <span className="cost-code">{codeOf(d.successorId)}</span>
            <span className="cost-badge">FS</span>
          </div>
          <div className="plan-btn-row">
            <button type="button" className="tb-btn" onClick={() => run(() => engine.deleteDependency(d.id))}>Delete</button>
          </div>
        </div>
      ))}
      <div className="cost-grid-2">
        <label className="cost-field">
          Predecessor
          <select className="cost-select" value={pred} onChange={(e) => setPred(e.target.value)}>
            <option value="">— Select —</option>
            {planning.activities.map((a) => <option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}
          </select>
        </label>
        <label className="cost-field">
          Successor
          <select className="cost-select" value={succ} onChange={(e) => setSucc(e.target.value)}>
            <option value="">— Select —</option>
            {planning.activities.map((a) => <option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}
          </select>
        </label>
      </div>
      <div className="plan-btn-row">
        <button type="button" className="tb-btn" disabled={!pred || !succ} onClick={addDependency}>Add finish-to-start dependency</button>
      </div>
      {planning.activities.length > 0 && (
        <div className="cost-meta">Standard workflow phases: {COMMON_WBS_PHASES.join(' · ')}. Custom phases are allowed.</div>
      )}
    </div>
  );
}

// ---- Actual expenditure and payment certificates -------------------------

export function ActualRecordsEditor({ planning, run, decimals }: { planning: PlanningState; run: RunFn; decimals: number }) {
  const [expDate, setExpDate] = useState('');
  const [expActivity, setExpActivity] = useState('');
  const [expAmount, setExpAmount] = useState('');
  const [expDesc, setExpDesc] = useState('');
  const [certDate, setCertDate] = useState('');
  const [certNo, setCertNo] = useState('');
  const [certAmount, setCertAmount] = useState('');
  const [certNotes, setCertNotes] = useState('');

  const saveExpense = () => {
    const ok = run(() => engine.saveActualExpenditure({ id: newId('actual'), date: expDate, activityId: expActivity || null, amount: parseNum(expAmount), description: expDesc }));
    if (ok) {
      setExpDate('');
      setExpActivity('');
      setExpAmount('');
      setExpDesc('');
    }
  };
  const saveCert = () => {
    const ok = run(() => engine.savePaymentCertificate({ id: newId('cert'), date: certDate, certificateNo: certNo, certifiedAmount: parseNum(certAmount), notes: certNotes }));
    if (ok) {
      setCertDate('');
      setCertNo('');
      setCertAmount('');
      setCertNotes('');
    }
  };

  return (
    <div>
      <div className="cost-meta">Actual expenditure records are payments or costs recorded as incurred. Certified payment records are amounts certified on payment certificates. Neither is generated from planned values.</div>
      <div className="cost-subhead">Actual expenditure</div>
      {planning.actualExpenditures.length === 0 && <div className="muted small">No actual expenditure recorded.</div>}
      {planning.actualExpenditures.map((r) => (
        <div className="cost-card" key={r.id}>
          <div className="cost-card-head">
            <strong>{r.date}</strong>
            <span className="cost-badge">{formatCostNumber(r.amount, decimals)}</span>
            <span className="cost-badge">{planning.activities.find((a) => a.id === r.activityId)?.code ?? 'General'}</span>
          </div>
          <div className="cost-meta">{r.description}</div>
          <div className="plan-btn-row">
            <button type="button" className="tb-btn" onClick={() => run(() => engine.deleteActualExpenditure(r.id))}>Delete</button>
          </div>
        </div>
      ))}
      <div className="cost-grid-2">
        <label className="cost-field">
          Date
          <input type="date" className="cost-input" value={expDate} onChange={(e) => setExpDate(e.target.value)} />
        </label>
        <label className="cost-field">
          Amount
          <input className="cost-input" inputMode="decimal" value={expAmount} onChange={(e) => setExpAmount(e.target.value)} />
        </label>
      </div>
      <label className="cost-field">
        Activity (optional)
        <select className="cost-select" value={expActivity} onChange={(e) => setExpActivity(e.target.value)}>
          <option value="">— General / not linked —</option>
          {planning.activities.map((a) => <option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}
        </select>
      </label>
      <label className="cost-field">
        Description (required)
        <input className="cost-input" value={expDesc} placeholder="e.g. Supplier invoice 1042" onChange={(e) => setExpDesc(e.target.value)} />
      </label>
      <div className="plan-btn-row">
        <button type="button" className="tb-btn" onClick={saveExpense}>Add actual expenditure</button>
      </div>

      <div className="cost-subhead">Certified payments</div>
      {planning.paymentCertificates.length === 0 && <div className="muted small">No certified payments recorded.</div>}
      {planning.paymentCertificates.map((c) => (
        <div className="cost-card" key={c.id}>
          <div className="cost-card-head">
            <span className="cost-code">{c.certificateNo}</span>
            <strong>{c.date}</strong>
            <span className="cost-badge">{formatCostNumber(c.certifiedAmount, decimals)}</span>
          </div>
          {c.notes && <div className="cost-meta">{c.notes}</div>}
          <div className="plan-btn-row">
            <button type="button" className="tb-btn" onClick={() => run(() => engine.deletePaymentCertificate(c.id))}>Delete</button>
          </div>
        </div>
      ))}
      <div className="cost-grid-2">
        <label className="cost-field">
          Certificate date
          <input type="date" className="cost-input" value={certDate} onChange={(e) => setCertDate(e.target.value)} />
        </label>
        <label className="cost-field">
          Certificate number
          <input className="cost-input" value={certNo} placeholder="e.g. IPC-01" onChange={(e) => setCertNo(e.target.value)} />
        </label>
      </div>
      <div className="cost-grid-2">
        <label className="cost-field">
          Certified amount
          <input className="cost-input" inputMode="decimal" value={certAmount} onChange={(e) => setCertAmount(e.target.value)} />
        </label>
        <label className="cost-field">
          Notes
          <input className="cost-input" value={certNotes} onChange={(e) => setCertNotes(e.target.value)} />
        </label>
      </div>
      <div className="plan-btn-row">
        <button type="button" className="tb-btn" onClick={saveCert}>Add certified payment</button>
      </div>
    </div>
  );
}

