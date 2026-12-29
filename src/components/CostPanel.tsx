import { useEffect, useMemo, useState } from 'react';
import { engine, useEngineVersion } from '../engineInstance';
import { useUserRole } from '../auth';
import { downloadText, safeFileName } from '../actions';
import { BOQ_UNITS, formatBoqQuantity, type BoqItem } from '../engine/core/boq';
import {
  RATE_COMPONENT_KINDS,
  formatCostAmount,
  formatCostNumber,
  rateComponentsTotal,
  type CostRate,
  type CostRow,
  type CostSettings,
  type CostSummary,
  type RateComponent,
  type RateComponentKind,
  type TaxRate,
} from '../engine/core/costing';
import { buildCostPrintHtml, serializeCostCsv, serializeCostJson } from '../engine/core/costExport';
import { newId } from '../engine/core/ids';

interface ComponentDraft {
  id: string;
  kind: RateComponentKind;
  name: string;
  quantity: string;
  unit: string;
  rate: string;
  note: string;
}

function parseNum(text: string): number {
  const t = text.trim();
  return t === '' ? Number.NaN : Number(t);
}

function blankComponentDraft(kind: RateComponentKind = 'material', unit = ''): ComponentDraft {
  return { id: newId('rc'), kind, name: '', quantity: '1', unit, rate: '0', note: '' };
}

function componentToDraft(c: RateComponent): ComponentDraft {
  return {
    id: c.id,
    kind: c.kind,
    name: c.name,
    quantity: String(c.quantity),
    unit: c.unit,
    rate: String(c.rate),
    note: c.note ?? '',
  };
}

function draftToComponent(d: ComponentDraft): RateComponent {
  return {
    id: d.id,
    kind: d.kind,
    name: d.name,
    quantity: parseNum(d.quantity),
    unit: d.unit,
    rate: parseNum(d.rate),
    note: d.note,
  };
}

function previewComponentTotal(components: ComponentDraft[]): number {
  let total = 0;
  for (const c of components) {
    const q = parseNum(c.quantity);
    const r = parseNum(c.rate);
    if (!Number.isFinite(q) || !Number.isFinite(r) || q < 0 || r < 0) return Number.NaN;
    total += q * r;
  }
  return total;
}

function blankRate(): CostRate {
  return {
    id: newId('rate'),
    name: '',
    unit: 'm3',
    source: '',
    referenceDate: new Date().toISOString().slice(0, 10),
    assumptions: '',
    components: [],
  };
}

function RateComponentsEditor(props: {
  components: ComponentDraft[];
  onChange: (next: ComponentDraft[]) => void;
  currency: string;
  decimals: number;
  defaultUnit?: string;
}) {
  const { components, onChange, currency, decimals, defaultUnit = '' } = props;
  const preview = previewComponentTotal(components);
  const update = (id: string, patch: Partial<ComponentDraft>) => {
    onChange(components.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  };
  return (
    <div className="cost-components">
      {components.length === 0 && <div className="muted small">No rate components yet. Add at least one.</div>}
      {components.map((c, index) => (
        <div className="cost-comp" key={c.id}>
          <div className="cost-comp-head">
            <span className="muted small">Component {index + 1}</span>
            <button
              type="button"
              className="icon-btn"
              title="Remove component"
              onClick={() => onChange(components.filter((x) => x.id !== c.id))}
            >
              ×
            </button>
          </div>
          <div className="cost-grid-2">
            <label className="cost-field">
              Kind
              <select className="cost-select" value={c.kind} onChange={(e) => update(c.id, { kind: e.target.value as RateComponentKind })}>
                {RATE_COMPONENT_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
              </select>
            </label>
            <label className="cost-field">
              Name
              <input className="cost-input" value={c.name} placeholder="e.g. cement" onChange={(e) => update(c.id, { name: e.target.value })} />
            </label>
          </div>
          <div className="cost-grid-2">
            <label className="cost-field">
              Quantity
              <input className="cost-input" inputMode="decimal" value={c.quantity} onChange={(e) => update(c.id, { quantity: e.target.value })} />
            </label>
            <label className="cost-field">
              Unit
              <input className="cost-input" value={c.unit} placeholder="e.g. m3, hr" onChange={(e) => update(c.id, { unit: e.target.value })} />
            </label>
          </div>
          <label className="cost-field">
            Rate ({currency} per component unit)
            <input className="cost-input" inputMode="decimal" value={c.rate} onChange={(e) => update(c.id, { rate: e.target.value })} />
          </label>
          <label className="cost-field">
            Component note (optional)
            <input className="cost-input" value={c.note} onChange={(e) => update(c.id, { note: e.target.value })} />
          </label>
        </div>
      ))}
      <div className="cost-actions">
        <button type="button" className="tb-btn" onClick={() => onChange([...components, blankComponentDraft('material', defaultUnit)])}>
          ＋ Add component
        </button>
      </div>
      <div className="cost-line">
        <span>Component sum (direct unit rate)</span>
        <span className="val">{Number.isFinite(preview) ? formatCostAmount(preview, currency, decimals) : 'Check values'}</span>
      </div>
    </div>
  );
}

function RateLibraryEditor(props: { seed: CostRate; currency: string; decimals: number; onClose: () => void }) {
  const { seed, currency, decimals, onClose } = props;
  const [name, setName] = useState(seed.name);
  const [unit, setUnit] = useState(seed.unit || 'm3');
  const [source, setSource] = useState(seed.source);
  const [referenceDate, setReferenceDate] = useState(seed.referenceDate);
  const [assumptions, setAssumptions] = useState(seed.assumptions);
  const [components, setComponents] = useState<ComponentDraft[]>(() => seed.components.map(componentToDraft));
  const [error, setError] = useState<string | null>(null);

  const save = () => {
    const rate: CostRate = {
      id: seed.id,
      name,
      unit,
      source,
      referenceDate,
      assumptions,
      components: components.map(draftToComponent),
    };
    const res = engine.saveCostRate(rate);
    if (!res.ok) {
      setError(res.error ?? 'Could not save the rate.');
      return;
    }
    setError(null);
    onClose();
  };

  return (
    <div className="cost-card">
      <div className="cost-card-head">
        <strong>{seed.name ? 'Edit library rate' : 'New library rate'}</strong>
      </div>
      <div className="muted small">Rates are user-entered. No market price data is supplied.</div>
      <label className="cost-field">
        Rate name
        <input className="cost-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Concrete supply and place" />
      </label>
      <div className="cost-grid-2">
        <label className="cost-field">
          Unit (per 1)
          <select className="cost-select" value={unit} onChange={(e) => setUnit(e.target.value)}>
            {Array.from(BOQ_UNITS).map((u) => (
              <option key={u} value={u}>
                {u}
              </option>
            ))}
          </select>
        </label>
        <label className="cost-field">
          Reference date
          <input className="cost-input" type="date" value={referenceDate} onChange={(e) => setReferenceDate(e.target.value)} />
        </label>
      </div>
      <label className="cost-field">
        Rate source
        <input className="cost-input" value={source} onChange={(e) => setSource(e.target.value)} placeholder="e.g. Supplier quote, company rate book" />
      </label>
      <label className="cost-field">
        Assumptions
        <textarea className="cost-input" rows={2} value={assumptions} onChange={(e) => setAssumptions(e.target.value)} placeholder="Scope, conditions and exclusions" />
      </label>
      <RateComponentsEditor components={components} onChange={setComponents} currency={currency} decimals={decimals} defaultUnit={unit} />
      {error && <div className="cost-error">{error}</div>}
      <div className="cost-actions">
        <button type="button" className="tb-btn primary" onClick={save}>
          Save rate
        </button>
        <button type="button" className="tb-btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function SettingsEditor(props: { settings: CostSettings }) {
  const { settings } = props;
  const [currency, setCurrency] = useState(settings.currency);
  const [overhead, setOverhead] = useState(String(settings.overheadPct));
  const [profit, setProfit] = useState(String(settings.profitPct));
  const [contingency, setContingency] = useState(String(settings.contingencyPct));
  const [rounding, setRounding] = useState(String(settings.roundingDecimals));
  const [taxes, setTaxes] = useState<Array<{ id: string; name: string; percent: string }>>(() =>
    settings.taxes.map((t) => ({ id: t.id, name: t.name, percent: String(t.percent) })),
  );
  const [error, setError] = useState<string | null>(null);

  const apply = () => {
    const nextTaxes: TaxRate[] = taxes.map((t) => ({ id: t.id, name: t.name, percent: parseNum(t.percent) }));
    const res = engine.setCostSettings({
      currency,
      overheadPct: parseNum(overhead),
      profitPct: parseNum(profit),
      contingencyPct: parseNum(contingency),
      roundingDecimals: parseNum(rounding),
      taxes: nextTaxes,
    });
    if (!res.ok) {
      setError(res.error ?? 'Could not update settings.');
      return;
    }
    setError(null);
  };

  return (
    <div>
      <div className="cost-grid-2">
        <label className="cost-field">
          Currency
          <input className="cost-input" value={currency} onChange={(e) => setCurrency(e.target.value)} />
        </label>
        <label className="cost-field">
          Rounding decimals (0–4)
          <input className="cost-input" inputMode="numeric" value={rounding} onChange={(e) => setRounding(e.target.value)} />
        </label>
      </div>
      <div className="cost-grid-2">
        <label className="cost-field">
          Overhead %
          <input className="cost-input" inputMode="decimal" value={overhead} onChange={(e) => setOverhead(e.target.value)} />
        </label>
        <label className="cost-field">
          Profit %
          <input className="cost-input" inputMode="decimal" value={profit} onChange={(e) => setProfit(e.target.value)} />
        </label>
      </div>
      <label className="cost-field">
        Contingency %
        <input className="cost-input" inputMode="decimal" value={contingency} onChange={(e) => setContingency(e.target.value)} />
      </label>
      <div className="cost-subhead">Taxes (added on the pre-tax total)</div>
      {taxes.length === 0 && <div className="muted small">No taxes configured.</div>}
      {taxes.map((tax, index) => (
        <div className="cost-tax-row" key={tax.id}>
          <div className="cost-grid-2">
            <label className="cost-field">
              Tax name
              <input
                className="cost-input"
                value={tax.name}
                placeholder="e.g. VAT"
                onChange={(e) => setTaxes(taxes.map((t) => (t.id === tax.id ? { ...t, name: e.target.value } : t)))}
              />
            </label>
            <label className="cost-field">
              Percent
              <input
                className="cost-input"
                inputMode="decimal"
                value={tax.percent}
                onChange={(e) => setTaxes(taxes.map((t) => (t.id === tax.id ? { ...t, percent: e.target.value } : t)))}
              />
            </label>
          </div>
          <button type="button" className="icon-btn" title={`Remove tax ${index + 1}`} onClick={() => setTaxes(taxes.filter((t) => t.id !== tax.id))}>
            ×
          </button>
        </div>
      ))}
      <div className="cost-actions">
        <button type="button" className="tb-btn" onClick={() => setTaxes([...taxes, { id: newId('tax'), name: '', percent: '0' }])}>
          ＋ Add tax
        </button>
        <button type="button" className="tb-btn primary" onClick={apply}>
          Apply settings
        </button>
      </div>
      {error && <div className="cost-error">{error}</div>}
      <div className="muted small cost-note">
        Order: direct subtotal → overhead → profit → contingency → taxes. Each percentage applies to the running total before it.
      </div>
    </div>
  );
}

function ItemRateInput(props: { row: CostRow; currency: string; decimals: number }) {
  const { row, currency, decimals } = props;
  const current = row.unitRate === null ? '' : String(row.unitRate);
  const [value, setValue] = useState(current);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setValue(row.unitRate === null ? '' : String(row.unitRate));
  }, [row.unitRate, row.itemId]);

  const commit = () => {
    const text = value.trim();
    if (text === '') {
      setError('Enter a unit rate, or use the rate library.');
      return;
    }
    const n = Number(text);
    if (!Number.isFinite(n)) {
      setError('Unit rate must be a finite number.');
      return;
    }
    if (n < 0) {
      setError('Unit rate must be non-negative.');
      return;
    }
    if (row.unitRate === n && row.estimate && row.estimate.components.length === 0 && row.status === 'ok') {
      setError(null);
      return;
    }
    const res = engine.setBoqItemUnitRate(row.itemId, n);
    if (!res.ok) {
      setError(res.error ?? 'Could not set the unit rate.');
      return;
    }
    setError(null);
  };

  return (
    <div className="cost-rate-row">
      <label className="cost-field">
        Unit rate ({currency} per {row.unit || 'unit'})
        <input
          className="cost-input"
          inputMode="decimal"
          value={value}
          placeholder="Enter rate"
          onChange={(e) => setValue(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
        />
      </label>
      <div className="cost-total">
        <span className="muted small">Total</span>
        <span className="val">{row.total === null ? '—' : formatCostAmount(row.total, currency, decimals)}</span>
      </div>
      {error && <div className="cost-error">{error}</div>}
    </div>
  );
}

function RateAnalysisEditor(props: {
  row: CostRow;
  summary: CostSummary;
  onClose: () => void;
}) {
  const { row, summary, onClose } = props;
  const est = row.estimate;
  const [components, setComponents] = useState<ComponentDraft[]>(() =>
    est && est.components.length > 0 ? est.components.map(componentToDraft) : [blankComponentDraft('material', row.unit)],
  );
  const [costCode, setCostCode] = useState(est?.costCode ?? '');
  const [rateSource, setRateSource] = useState(est?.rateSource ?? '');
  const [referenceDate, setReferenceDate] = useState(est?.referenceDate ?? '');
  const [notes, setNotes] = useState(est?.notes ?? '');
  const [assumptions, setAssumptions] = useState(est?.assumptions ?? '');
  const [error, setError] = useState<string | null>(null);
  const [metaMessage, setMetaMessage] = useState<string | null>(null);

  const applyAnalysis = () => {
    const res = engine.setBoqItemComponents(row.itemId, components.map(draftToComponent));
    if (!res.ok) {
      setError(res.error ?? 'Could not save the rate analysis.');
      return;
    }
    setError(null);
    setMetaMessage('Rate analysis applied. Unit rate now equals the component sum.');
  };

  const saveMeta = () => {
    if (!row.estimate) {
      setError('Set a unit rate or apply rate analysis first.');
      return;
    }
    const res = engine.updateCostEstimateMeta(row.itemId, {
      costCode,
      rateSource,
      referenceDate,
      notes,
      assumptions,
    });
    if (!res.ok) {
      setError(res.error ?? 'Could not save estimate details.');
      return;
    }
    setError(null);
    setMetaMessage('Estimate details saved.');
  };

  return (
    <div className="cost-card cost-analysis">
      <div className="cost-card-head">
        <strong>Rate analysis — {row.code}</strong>
        <button type="button" className="icon-btn" style={{ marginLeft: 'auto' }} title="Close rate analysis" onClick={onClose}>
          ×
        </button>
      </div>
      <div className="muted small cost-note">
        Direct unit cost = sum of component quantity × rate. Applying analysis sets unit rate from the component sum. Item total = BOQ quantity × unit rate.
      </div>
      <RateComponentsEditor components={components} onChange={setComponents} currency={summary.currency} decimals={summary.roundingDecimals} defaultUnit={row.unit} />
      <div className="cost-actions">
        <button type="button" className="tb-btn primary" onClick={applyAnalysis}>
          Apply rate analysis
        </button>
      </div>
      <div className="cost-subhead">Estimate details</div>
      <div className="cost-grid-2">
        <label className="cost-field">
          Cost code (optional)
          <input className="cost-input" value={costCode} onChange={(e) => setCostCode(e.target.value)} placeholder="e.g. 03-30" />
        </label>
        <label className="cost-field">
          Reference date
          <input className="cost-input" type="date" value={referenceDate} onChange={(e) => setReferenceDate(e.target.value)} />
        </label>
      </div>
      <label className="cost-field">
        Rate source
        <input className="cost-input" value={rateSource} onChange={(e) => setRateSource(e.target.value)} placeholder="e.g. Supplier quote, company rate book" />
      </label>
      <label className="cost-field">
        Notes
        <textarea className="cost-input" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </label>
      <label className="cost-field">
        Assumptions
        <textarea className="cost-input" rows={2} value={assumptions} onChange={(e) => setAssumptions(e.target.value)} />
      </label>
      <div className="cost-actions">
        <button type="button" className="tb-btn" onClick={saveMeta}>
          Save details
        </button>
      </div>
      {metaMessage && <div className="muted small cost-note">{metaMessage}</div>}
      {error && <div className="cost-error">{error}</div>}
    </div>
  );
}

function CostItemCard(props: {
  row: CostRow;
  item: BoqItem | null;
  summary: CostSummary;
  selected: boolean;
  analysisOpen: boolean;
  onSelect: () => void;
  onToggleAnalysis: () => void;
}) {
  const { row, item, summary, selected, analysisOpen, onSelect, onToggleAnalysis } = props;
  const d = summary.roundingDecimals;
  const est = row.estimate;
  const canRate = !!item;
  return (
    <div className={`cost-card${selected ? ' selected' : ''}`}>
      <div className="cost-card-head">
        <span className="cost-code">{row.code}</span>
        <span className={`cost-badge ${row.status}`}>
          {row.status === 'missing-rate' ? 'Missing rate' : row.status === 'stale' ? 'Stale' : row.status === 'invalid' ? 'Invalid' : 'OK'}
        </span>
        <button
          type="button"
          className="tb-btn cost-select-btn"
          title="Select this item as the target for a library rate"
          onClick={onSelect}
        >
          {selected ? 'Selected' : 'Select'}
        </button>
      </div>
      <div className="cost-desc">{row.description}</div>
      <div className="cost-meta">
        {row.category || 'Uncategorised'} · BOQ qty {Number.isFinite(row.quantity) ? formatBoqQuantity({ quantity: row.quantity, unit: row.unit, category: row.category }) : 'Invalid'} {row.unit}
        {est && row.status === 'stale' && row.estimatedQuantity !== null && (
          <> · estimated from {formatBoqQuantity({ quantity: row.estimatedQuantity, unit: row.unit, category: row.category })} {row.unit}</>
        )}
      </div>
      {row.warnings.map((w, index) => (
        <div className="cost-row-warning" key={`${w.kind}-${index}`}>
          {w.message}
        </div>
      ))}
      {canRate ? (
        <>
          <ItemRateInput row={row} currency={summary.currency} decimals={d} />
          {est && (
            <div className="cost-meta">
              Source: {est.rateSource || 'Not recorded'} · Date: {est.referenceDate || 'Not recorded'}
              {est.rateName ? ` · Library: ${est.rateName}` : ''}
              {est.costCode ? ` · Code: ${est.costCode}` : ''}
            </div>
          )}
          <div className="cost-actions">
            <button type="button" className="tb-btn" onClick={onToggleAnalysis}>
              {analysisOpen ? 'Hide rate analysis' : 'Rate analysis'}
            </button>
            {row.estimate && (
              <button
                type="button"
                className="tb-btn danger"
                onClick={() => {
                  engine.removeCostEstimate(row.itemId);
                }}
              >
                Remove rate
              </button>
            )}
          </div>
          {analysisOpen && <RateAnalysisEditor key={row.itemId} row={row} summary={summary} onClose={onToggleAnalysis} />}
        </>
      ) : (
        <div className="cost-error">BOQ item is missing from the current BOQ. No rate can be set.</div>
      )}
    </div>
  );
}

export function CostPanel() {
  useEngineVersion();
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [analysisItemId, setAnalysisItemId] = useState<string | null>(null);
  const [librarySearch, setLibrarySearch] = useState('');
  const [libraryUnit, setLibraryUnit] = useState('');
  const [rateEditorSeed, setRateEditorSeed] = useState<CostRate | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const isManager = useUserRole() === 'manager';
  const [pdfBlocked, setPdfBlocked] = useState(false);
  const rateLibrary = engine.hasActiveSession ? engine.doc.state.costing.rateLibrary : [];
  const filteredRates = useMemo(() => {
    const q = librarySearch.trim().toLowerCase();
    return rateLibrary.filter((rate) => {
      if (libraryUnit && rate.unit !== libraryUnit) return false;
      if (!q) return true;
      return (
        rate.name.toLowerCase().includes(q) ||
        rate.source.toLowerCase().includes(q) ||
        rate.assumptions.toLowerCase().includes(q) ||
        `${rate.name} ${rate.unit} ${rate.source} ${rate.assumptions}`.toLowerCase().includes(q)
      );
    });
  }, [rateLibrary, librarySearch, libraryUnit]);

  if (!engine.hasActiveSession) return <div className="empty-note">No drawing open.</div>;
  const doc = engine.doc;
  const items = doc.state.boq;
  const costing = doc.state.costing;
  const summary = engine.getCostSummary();
  if (!summary) return <div className="empty-note">No drawing open.</div>;
  const d = summary.roundingDecimals;
  const boqStale = items.length > 0 && doc.isBoqStale();
  const selectedItem = items.find((i) => i.id === selectedItemId) ?? null;
  const staleCount = summary.staleCount;
  const itemById = new Map(items.map((i) => [i.id, i]));
  const exportDisabled = items.length === 0;

  const exportCsv = () => {
    downloadText(
      `${safeFileName(doc.state.name)}-cost-estimate.csv`,
      serializeCostCsv(summary, doc.state.name, doc.state.projectId),
      'text/csv',
    );
  };
  const exportJson = () => {
    downloadText(
      `${safeFileName(doc.state.name)}-cost-estimate.json`,
      serializeCostJson(summary, doc.state.name, new Date().toISOString(), doc.state.projectId),
      'application/json',
    );
  };
  const exportPdf = () => {
    const win = window.open('', '_blank');
    if (!win) {
      setPdfBlocked(true);
      return;
    }
    setPdfBlocked(false);
    win.document.write(buildCostPrintHtml(summary, doc.state.name, new Date().toISOString(), doc.state.projectId));
    win.document.close();
    win.print();
  };

  const applyLibraryRate = (rate: CostRate) => {
    if (!selectedItem) return;
    const res = engine.applyCostRate(selectedItem.id, rate.id);
    if (!res.ok) {
      setActionError(res.error ?? 'Could not apply the rate.');
      return;
    }
    setActionError(null);
    setAnalysisItemId(null);
  };

  return (
    <div className="layers-panel cost-panel">
      <div className="layer-actions boq-actions cost-actions">
        {isManager && (
        <button className="tb-btn primary" onClick={() => engine.generateBoq()}>
          Generate BOQ
        </button>
        )}
        <button className="tb-btn" disabled={exportDisabled} onClick={exportCsv}>
          Export CSV
        </button>
        <button className="tb-btn" disabled={exportDisabled} onClick={exportJson}>
          Export JSON
        </button>
        <button className="tb-btn" disabled={exportDisabled} onClick={exportPdf}>
          Export PDF
        </button>
        {isManager && (
        <button
          className="tb-btn"
          disabled={staleCount === 0 || boqStale}
          title={boqStale ? 'Regenerate the BOQ first.' : staleCount === 0 ? 'No stale estimates.' : 'Refresh estimate quantities from the current BOQ.'}
          onClick={() => {
            const res = engine.recalculateCostEstimates();
            if (!res.ok) setActionError(res.error ?? 'Could not recalculate estimates.');
            else {
              setActionError(null);
              if (res.skipped && res.skipped > 0) {
                setActionError(`${res.updated ?? 0} estimate(s) updated; ${res.skipped} skipped because the BOQ item identity changed.`);
              }
            }
          }}
        >
          Recalculate
        </button>
        )}
      </div>

      {boqStale && (
        <div className="cost-warning">
          BOQ may be out of date because design geometry changed. Regenerate the BOQ first, then recalculate estimates. Existing estimates are kept.
          {isManager && (
          <div>
            <button type="button" className="tb-btn" onClick={() => engine.generateBoq()}>
              Regenerate BOQ
            </button>
          </div>
          )}
        </div>
      )}
      {pdfBlocked && (
        <div className="cost-warning">PDF preview was blocked. Allow pop-ups for this site, then click Export PDF again.</div>
      )}
      {actionError && <div className="cost-warning cost-action-error">{actionError}</div>}
      {summary.warnings.length > 0 && (
        <div className="cost-warning">
          <strong>Estimate warnings ({summary.warnings.length})</strong>
          <ul className="cost-warning-list">
            {summary.warnings.map((w, index) => (
              <li key={`${w.kind}-${w.itemId ?? index}-${index}`}>{w.message}</li>
            ))}
          </ul>
        </div>
      )}
      {summary.complete && items.length > 0 && <div className="cost-ok">Estimate is complete: all BOQ items have current rates.</div>}

      <details className="cost-section" open>
        <summary>Project cost summary</summary>
        <div className="cost-meta">
          {doc.state.name} · {summary.currency} · Estimate date: {summary.estimateDate ? new Date(summary.estimateDate).toLocaleString() : 'Not recorded'}
        </div>
        <div className="cost-lines">
          <div className="cost-line">
            <span>Direct cost subtotal</span>
            <span className="val">{formatCostAmount(summary.directSubtotal, summary.currency, d)}</span>
          </div>
          <div className="cost-line">
            <span>Overhead ({summary.overheadPct}%)</span>
            <span className="val">{formatCostAmount(summary.overhead, summary.currency, d)}</span>
          </div>
          <div className="cost-line">
            <span>Contractor profit ({summary.profitPct}%)</span>
            <span className="val">{formatCostAmount(summary.profit, summary.currency, d)}</span>
          </div>
          <div className="cost-line">
            <span>Contingency ({summary.contingencyPct}%)</span>
            <span className="val">{formatCostAmount(summary.contingency, summary.currency, d)}</span>
          </div>
          <div className="cost-line">
            <span>Pre-tax total</span>
            <span className="val">{formatCostAmount(summary.preTaxTotal, summary.currency, d)}</span>
          </div>
          {summary.taxes.map((tax, index) => (
            <div className="cost-line" key={`${tax.name}-${index}`}>
              <span>
                {tax.name} ({tax.percent}%)
              </span>
              <span className="val">{formatCostAmount(tax.amount, summary.currency, d)}</span>
            </div>
          ))}
          <div className="cost-line">
            <span>Tax total</span>
            <span className="val">{formatCostAmount(summary.taxTotal, summary.currency, d)}</span>
          </div>
          <div className="cost-line grand">
            <span>Grand total</span>
            <span className="val">{formatCostAmount(summary.grandTotal, summary.currency, d)}</span>
          </div>
        </div>
        {!summary.complete && items.length > 0 && (
          <div className="cost-row-warning">Incomplete: missing rates, stale quantities or invalid values reduce or omit totals.</div>
        )}
      </details>

      <details className="cost-section">
        <summary>Cost breakdown</summary>
        <div className="cost-subhead">By category</div>
        {summary.byCategory.length === 0 ? (
          <div className="muted small">No rated items yet.</div>
        ) : (
          summary.byCategory.map((c) => (
            <div className="cost-line" key={c.category}>
              <span>{c.category}</span>
              <span className="val">{formatCostAmount(c.amount, summary.currency, d)}</span>
            </div>
          ))
        )}
        <div className="cost-subhead">Cost drivers</div>
        {summary.costDrivers.length === 0 ? (
          <div className="muted small">No rated items yet.</div>
        ) : (
          summary.costDrivers.map((c) => (
            <div className="cost-line" key={c.itemId}>
              <span>
                {c.code}: {c.description} ({c.sharePct.toFixed(1)}%)
              </span>
              <span className="val">{formatCostAmount(c.total, summary.currency, d)}</span>
            </div>
          ))
        )}
      </details>

      {isManager && (
      <details className="cost-section">
        <summary>Project cost settings</summary>
        <SettingsEditor key={JSON.stringify(costing.settings)} settings={costing.settings} />
      </details>
      )}

      {isManager && (
      <details className="cost-section">
        <summary>Rate library ({costing.rateLibrary.length})</summary>
        <div className="muted small cost-note">
          Reusable project rates. Saving or editing a library rate does not change existing estimates; estimates keep their applied snapshots.
        </div>
        {selectedItem ? (
          <div className="cost-meta">
            Target item: <strong>{selectedItem.code}</strong> ({selectedItem.unit})
          </div>
        ) : (
          <div className="cost-meta">Select a BOQ item below to apply a library rate.</div>
        )}
        <div className="cost-actions">
          <button type="button" className="tb-btn" onClick={() => setRateEditorSeed(blankRate())}>
            ＋ New rate
          </button>
        </div>
        {rateEditorSeed && (
          <RateLibraryEditor
            key={rateEditorSeed.id}
            seed={rateEditorSeed}
            currency={summary.currency}
            decimals={d}
            onClose={() => setRateEditorSeed(null)}
          />
        )}
        <div className="cost-grid-2">
          <label className="cost-field">
            Search rates
            <input className="cost-input" value={librarySearch} onChange={(e) => setLibrarySearch(e.target.value)} placeholder="Name, source, assumptions" />
          </label>
          <label className="cost-field">
            Unit filter
            <select className="cost-select" value={libraryUnit} onChange={(e) => setLibraryUnit(e.target.value)}>
              <option value="">All units</option>
              {Array.from(BOQ_UNITS).map((u) => (
                <option key={u} value={u}>
                  {u}
                </option>
              ))}
            </select>
          </label>
        </div>
        {filteredRates.length === 0 ? (
          <div className="muted small">{costing.rateLibrary.length === 0 ? 'No rates in the library yet.' : 'No rates match the search.'}</div>
        ) : (
          filteredRates.map((rate) => {
            const total = rateComponentsTotal(rate.components);
            return (
              <div className="cost-card" key={rate.id}>
                <div className="cost-card-head">
                  <strong>{rate.name}</strong>
                  <span className="cost-badge">per {rate.unit}</span>
                </div>
                <div className="cost-meta">
                  {rate.source || 'No source'} · {rate.referenceDate || 'No date'}
                </div>
                <div className="cost-line">
                  <span>Direct unit rate</span>
                  <span className="val">{total.errors.length ? 'Invalid' : formatCostAmount(total.total, summary.currency, d)}</span>
                </div>
                <div className="cost-meta">
                  {rate.components
                    .map((c) => `${c.kind}: ${c.name || 'unnamed'} ${c.quantity} ${c.unit} × ${c.rate}`)
                    .join(' · ')}
                </div>
                {rate.assumptions && <div className="cost-meta">Assumptions: {rate.assumptions}</div>}
                {selectedItem && selectedItem.unit !== rate.unit && (
                  <div className="cost-row-warning">Unit mismatch: rate is per {rate.unit}, selected item uses {selectedItem.unit}.</div>
                )}
                <div className="cost-actions">
                  <button type="button" className="tb-btn primary" disabled={!selectedItem} onClick={() => applyLibraryRate(rate)}>
                    Apply to selected
                  </button>
                  <button type="button" className="tb-btn" onClick={() => setRateEditorSeed({ ...rate, components: rate.components.map((c) => ({ ...c })) })}>
                    Edit
                  </button>
                  <button
                    type="button"
                    className="tb-btn danger"
                    title="Existing estimates keep their snapshots."
                    onClick={() => {
                      const res = engine.deleteCostRate(rate.id);
                      if (!res.ok) setActionError(res.error ?? 'Could not delete the rate.');
                      else setActionError(null);
                    }}
                  >
                    Delete
                  </button>
                </div>
              </div>
            );
          })
        )}
      </details>
      )}

      {isManager && (
      <details className="cost-section" open>
        <summary>BOQ cost items ({summary.rows.length})</summary>
        {items.length === 0 ? (
          <div className="empty-note">No BOQ items. Generate the BOQ from the current drawing first.</div>
        ) : (
          <>
            {summary.missingRateCount > 0 && (
              <div className="muted small cost-note">{summary.missingRateCount} item(s) have no unit rate. Enter a rate or apply a library rate.</div>
            )}
            {summary.rows.map((row) => (
              <CostItemCard
                key={row.itemId}
                row={row}
                item={itemById.get(row.itemId) ?? null}
                summary={summary}
                selected={selectedItemId === row.itemId}
                analysisOpen={analysisItemId === row.itemId}
                onSelect={() => setSelectedItemId(row.itemId)}
                onToggleAnalysis={() => setAnalysisItemId(analysisItemId === row.itemId ? null : row.itemId)}
              />
            ))}
          </>
        )}
      </details>
      )}
      <div className="muted small cost-foot">{summary.rows.length} BOQ item(s) · {costing.estimates.length} estimate snapshot(s)</div>
    </div>
  );
}

