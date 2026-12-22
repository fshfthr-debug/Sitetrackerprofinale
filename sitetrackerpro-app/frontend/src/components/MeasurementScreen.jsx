import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAutoAnimate } from '@formkit/auto-animate/react';
import axios from 'axios';
import Icon from '../ui/Icon';
import { tr } from '../i18n/ui';
import { BOQ_CSV_HEADERS, buildCsv, downloadCsv, parseBoqCsv } from '../csv';
import { clearPendingEdit, registerPendingEdit } from '../shell/syncStatus';
import BillPrintView from './BillPrintView';
import { basisVolumeOf, previewVariance, explanationIssue } from '../gis/earthworkPreview';

const API_URL = process.env.REACT_APP_API_URL || '';

const pad = value => String(value).padStart(2, '0');

const isoDate = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

// The period a quantity surveyor is most likely recording: the month that is ending now.
const monthBounds = () => {
  const now = new Date();
  return {
    periodStart: isoDate(new Date(now.getFullYear(), now.getMonth(), 1)),
    periodEnd: isoDate(new Date(now.getFullYear(), now.getMonth() + 1, 0))
  };
};

const amount = value => Number(value || 0).toLocaleString('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
});

const quantity = value => Number(value || 0).toLocaleString('en-US', { maximumFractionDigits: 3 });

const shortDate = value => {
  if (!value) return '—';
  const date = new Date(value + 'T00:00:00Z');
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
};

const SOURCES = ['manual', 'bim', 'cut_fill', 'import'];
const SOURCE_LABEL = {
  manual: 'Manual',
  bim: 'From BIM',
  cut_fill: 'Cut & fill',
  import: 'Imported'
};

const EMPTY_LINE = { itemNo: '', section: '', description: '', unit: 'm2', contractQty: '', rate: '' };

/**
 * Measurement register — the quantities behind a payment certificate.
 *
 * The contract BOQ is the rated side of the screen and the register is the evidence side: a
 * quantity is recorded against one line for one period, and a draft certificate claims it. Nothing
 * here computes money, because the rate, retention, VAT and withholding belong to the certificate;
 * this screen only makes sure the quantity being certified exists, is attributed to the right line,
 * and cannot quietly be recorded twice.
 */
export default function MeasurementScreen({ token, activeProject, setCurrentScreen }) {
  const projectId = activeProject?.id || '';

  const [boq, setBoq] = useState(null);
  const [boqRowsRef] = useAutoAnimate({ duration: 200, easing: 'ease-out' });
  const [register, setRegister] = useState(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [savedCalcs, setSavedCalcs] = useState([]);
  const [earthworkSettings, setEarthworkSettings] = useState({ varianceThresholdPct: 5, minVarianceM3: 0, explanationMinChars: 10 });
  const [selectedCalcId, setSelectedCalcId] = useState('');
  const [basis, setBasis] = useState('cut');
  const [varianceExplanation, setVarianceExplanation] = useState('');

  const [form, setForm] = useState(() => ({
    boqItemId: '', qty: '', note: '', source: 'manual', ...monthBounds()
  }));

  const [filterItem, setFilterItem] = useState('');
  const [unclaimedOnly, setUnclaimedOnly] = useState(false);

  // A project with no contract BOQ cannot be measured, so the first line can be entered here
  // rather than by calling the API. It is the smallest thing that makes this screen usable.
  const [addingLine, setAddingLine] = useState(false);
  const [line, setLine] = useState(EMPTY_LINE);
  const [savingLine, setSavingLine] = useState(false);

  // Importing a priced bill: the file is read here, previewed, and only then posted as rows the
  // server validates. A file with one bad line is refused whole rather than half imported.
  const [importOpen, setImportOpen] = useState(false);
  const [importFileName, setImportFileName] = useState('');
  const [importPreview, setImportPreview] = useState(null);
  const [importProblems, setImportProblems] = useState([]);
  const [importing, setImporting] = useState(false);
  const csvInput = useRef(null);

  // The office bill, printed from the lines already in the project. It reads the BOQ, never
  // changes it, so it is safe to open at any time.
  const [printOpen, setPrintOpen] = useState(false);

  // Inline edit and delete of the contract BOQ lines. The server refuses both once a line is
  // on a payment certificate, and delete also refuses a line with measurements, so its message
  // is shown as-is instead of being guessed at.
  const [editingId, setEditingId] = useState(null);
  const [editLine, setEditLine] = useState(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [deletingId, setDeletingId] = useState(null);

  const load = useCallback(async () => {
    if (!projectId || !token) {
      setBoq(null);
      setRegister(null);
      return;
    }
    setLoading(true);
    try {
      const headers = { Authorization: `Bearer ${token}` };
      const optional = url => axios.get(url, { headers }).catch(() => null);
      const [boqResponse, registerResponse, calcsResponse, settingsResponse] = await Promise.all([
        axios.get(`${API_URL}/api/projects/${projectId}/boq`, { headers }),
        axios.get(`${API_URL}/api/projects/${projectId}/measurements`, { headers }),
        optional(`${API_URL}/api/projects/${projectId}/earthwork-calculations?currentOnly=true&limit=100`),
        optional(`${API_URL}/api/projects/${projectId}/earthwork-settings`)
      ]);
      setBoq(boqResponse.data);
      setRegister(registerResponse.data);
      setSavedCalcs(calcsResponse?.data?.items || []);
      if (settingsResponse?.data) {
        setEarthworkSettings({
          varianceThresholdPct: Number(settingsResponse.data.varianceThresholdPct ?? 5),
          minVarianceM3: Number(settingsResponse.data.minVarianceM3 ?? 0),
          explanationMinChars: Number(settingsResponse.data.explanationMinChars ?? 10)
        });
      }
      setError('');
      return boqResponse.data;
    } catch (err) {
      setBoq(null);
      setRegister(null);
      setError(err.response?.data?.error || tr('The measurement register could not be read. Try again in a moment.'));
      return null;
    } finally {
      setLoading(false);
    }
  }, [projectId, token]);

  useEffect(() => { load(); }, [load]);

  const items = useMemo(() => boq?.items || [], [boq]);

  const unclaimedByItem = useMemo(() => {
    const map = new Map();
    (register?.unclaimed || []).forEach(entry => map.set(String(entry.boqItemId), Number(entry.qty) || 0));
    return map;
  }, [register]);

  // First line is selected so the form is usable the moment the screen opens; the operator can
  // still choose another line.
  useEffect(() => {
    if (items.length === 0) return;
    setForm(current => (current.boqItemId ? current : { ...current, boqItemId: String(items[0].id) }));
  }, [items]);

  const selected = items.find(item => String(item.id) === String(form.boqItemId)) || null;
  const selectedUnclaimed = selected ? unclaimedByItem.get(String(selected.id)) || 0 : 0;
  const selectedLeft = selected
    ? Number(selected.contractQty) - Number(selected.certifiedQty) - selectedUnclaimed
    : 0;

  const measurements = useMemo(() => register?.items || [], [register]);

  const selectedCalc = savedCalcs.find(calc => String(calc.id) === String(selectedCalcId)) || null;
  const calcVolume = selectedCalc ? basisVolumeOf(selectedCalc, basis) : null;
  const variancePreview = selectedCalc && form.qty !== ''
    ? previewVariance({
        calculatedQty: calcVolume,
        measuredQty: Number(form.qty),
        thresholdPct: earthworkSettings.varianceThresholdPct,
        minVarianceM3: earthworkSettings.minVarianceM3
      })
    : null;
  const explanationProblemText = variancePreview?.thresholdExceeded
    ? explanationIssue(varianceExplanation, earthworkSettings.explanationMinChars)
    : null;

  const chooseCalculation = (value) => {
    setSelectedCalcId(value);
    setVarianceExplanation('');
    const calc = savedCalcs.find(item => String(item.id) === String(value));
    if (calc) {
      const volume = basisVolumeOf(calc, basis);
      setForm(current => ({
        ...current,
        source: 'cut_fill',
        qty: volume === null ? current.qty : String(volume)
      }));
    }
  };

  const chooseBasis = (value) => {
    setBasis(value);
    if (selectedCalc) {
      const volume = basisVolumeOf(selectedCalc, value);
      if (volume !== null) setForm(current => ({ ...current, qty: String(volume) }));
    }
  };

  const rows = useMemo(() => measurements.filter(row => (
    (!filterItem || String(row.boqItemId) === String(filterItem)) &&
    (!unclaimedOnly || row.certificateId === null)
  )), [measurements, filterItem, unclaimedOnly]);

  const uncertifiedCount = measurements.filter(row => row.certificateId === null).length;

  const record = async (event) => {
    event.preventDefault();
    if (!projectId || saving) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const payload = {
        boqItemId: Number(form.boqItemId),
        periodStart: form.periodStart,
        periodEnd: form.periodEnd,
        qty: Number(form.qty),
        note: form.note ? form.note : null,
        source: selectedCalc ? 'cut_fill' : form.source,
        ...(selectedCalc ? {
          earthworkCalculationId: selectedCalc.id,
          quantityBasis: basis,
          varianceExplanation: varianceExplanation || undefined
        } : {})
      };
      const response = await axios.post(`${API_URL}/api/projects/${projectId}/measurements`, payload, { headers: { Authorization: `Bearer ${token}` } });

      const saved = response.data;
      setNotice(
        `${tr('Measured')} ${quantity(saved.qty)} ${saved.unit} ${tr('against item')} ${saved.itemNo} · ` +
        `${shortDate(saved.periodStart)} → ${shortDate(saved.periodEnd)}`
      );
      setForm(current => ({ ...current, qty: '', note: '' }));
      setSelectedCalcId('');
      setVarianceExplanation('');
      await load();
    } catch (err) {
      setError(err.response?.data?.error || tr('The measurement could not be saved. Check the line, period and quantity and try again.'));
    } finally {
      setSaving(false);
    }
  };

  const addLine = async (event) => {
    event.preventDefault();
    if (!projectId || savingLine) return;
    setSavingLine(true);
    setError('');
    setNotice('');
    try {
      const response = await axios.post(`${API_URL}/api/projects/${projectId}/boq/items`, {
        itemNo: line.itemNo,
        section: line.section || null,
        description: line.description,
        unit: line.unit,
        contractQty: Number(line.contractQty),
        rate: Number(line.rate)
      }, { headers: { Authorization: `Bearer ${token}` } });

      setNotice(`${tr('Contract line')} ${response.data.itemNo} ${tr('added to the BOQ')}`);
      setLine(EMPTY_LINE);
      setAddingLine(false);
      setForm(current => ({ ...current, boqItemId: String(response.data.id) }));
      await load();
    } catch (err) {
      setError(err.response?.data?.error || tr('The contract line could not be saved.'));
    } finally {
      setSavingLine(false);
    }
  };

  const readCsvFile = async (event) => {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    setError('');
    setNotice('');
    setImportProblems([]);
    try {
      const text = await file.text();
      setImportFileName(file.name);
      setImportPreview(parseBoqCsv(text));
    } catch (err) {
      setImportPreview(null);
      setError(tr('That file could not be read. Save the bill as CSV (comma separated) and try again.'));
    } finally {
      if (csvInput.current) csvInput.current.value = '';
    }
  };

  const downloadTemplate = () => {
    downloadCsv('contract-boq-template.csv', buildCsv(BOQ_CSV_HEADERS, [
      ['1.1', 'Substructure', 'Excavate to reduce level', 'm3', '120', '450'],
      ['1.2', 'Substructure', 'Hardcore filling, compacted in layers', 'm3', '45', '610']
    ]));
  };

  const confirmImport = async () => {
    if (!projectId || !importPreview || importPreview.items.length === 0 || importing) return;
    setImporting(true);
    setError('');
    setNotice('');
    setImportProblems([]);
    try {
      const response = await axios.post(
        `${API_URL}/api/projects/${projectId}/boq/import`,
        { items: importPreview.items },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      setNotice(
        `${response.data.imported} ${tr('contract lines imported')} · ` +
        `${tr('contract sum')} ${amount(response.data.contractSum)} ETB`
      );
      setImportPreview(null);
      setImportFileName('');
      setImportOpen(false);
      await load();
    } catch (err) {
      const details = err.response?.data?.details || {};
      setImportProblems([
        ...(details.rows || []).map(row => `${tr('Line')} ${row.row}: ${row.error}`),
        ...(details.duplicates || []).map(itemNo => `${tr('Already in the BOQ')}: ${itemNo}`)
      ]);
      setError(err.response?.data?.error || tr('The file could not be imported.'));
    } finally {
      setImporting(false);
    }
  };

  const startEdit = (item) => {
    setConfirmDeleteId(null);
    setEditingId(String(item.id));
    setEditLine({
      itemNo: item.itemNo || '',
      section: item.section || '',
      description: item.description || '',
      unit: item.unit || '',
      contractQty: item.contractQty === null || item.contractQty === undefined ? '' : String(item.contractQty),
      rate: item.rate === null || item.rate === undefined ? '' : String(item.rate)
    });
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditLine(null);
  };

  useEffect(() => {
    setEditingId(null);
    setEditLine(null);
    setConfirmDeleteId(null);
  }, [projectId]);

  const editingItem = editingId
    ? items.find(item => String(item.id) === String(editingId)) || null
    : null;

  const editDirty = useMemo(() => {
    if (!editingItem || !editLine) return false;
    const text = value => (value === null || value === undefined ? '' : String(value));
    return text(editLine.itemNo) !== text(editingItem.itemNo)
      || text(editLine.section) !== text(editingItem.section || '')
      || text(editLine.description) !== text(editingItem.description)
      || text(editLine.unit) !== text(editingItem.unit)
      || Number(editLine.contractQty) !== Number(editingItem.contractQty)
      || Number(editLine.rate) !== Number(editingItem.rate);
  }, [editLine, editingItem]);

  const saveEditRef = useRef(null);

  const handleSaveEdit = async (event) => {
    if (event && event.preventDefault) event.preventDefault();
    if (!projectId || !editingItem || savingEdit) return false;
    if (!editLine
      || !String(editLine.itemNo).trim()
      || !String(editLine.description).trim()
      || !String(editLine.unit).trim()) {
      setError(tr('Enter the item number, description and unit before saving the line.'));
      return false;
    }
    if (!Number.isFinite(Number(editLine.contractQty)) || Number(editLine.contractQty) < 0
      || !Number.isFinite(Number(editLine.rate)) || Number(editLine.rate) < 0) {
      setError(tr('Contract quantity and rate must be numbers of zero or more.'));
      return false;
    }
    setSavingEdit(true);
    setError('');
    setNotice('');
    try {
      const response = await axios.patch(
        `${API_URL}/api/projects/${projectId}/boq/items/${editingItem.id}`,
        {
          itemNo: editLine.itemNo,
          section: editLine.section ? editLine.section : null,
          description: editLine.description,
          unit: editLine.unit,
          contractQty: Number(editLine.contractQty),
          rate: Number(editLine.rate)
        },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      setEditingId(null);
      setEditLine(null);
      const fresh = await load();
      setNotice(
        `${tr('Contract line')} ${response.data.itemNo} ${tr('updated')} · ` +
        `${tr('contract sum')} ${amount(fresh?.contractSum ?? 0)} ETB`
      );
      return true;
    } catch (err) {
      setError(err.response?.data?.error || tr('The contract line could not be saved.'));
      return false;
    } finally {
      setSavingEdit(false);
    }
  };

  // An unsaved inline edit shows the global Save button and Ctrl+S / Cmd+S saves it.
  saveEditRef.current = handleSaveEdit;
  useEffect(() => {
    if (!editingId || !projectId) return undefined;
    const key = `boq-line:${projectId}:${editingId}`;
    if (!editDirty) {
      clearPendingEdit(key);
      return undefined;
    }
    registerPendingEdit(key, {
      label: 'BOQ line',
      save: async () => {
        const ok = await saveEditRef.current();
        if (!ok) throw new Error('Could not save BOQ line.');
      }
    });
    return () => clearPendingEdit(key);
  }, [editingId, projectId, editDirty]);

  const handleDeleteLine = async (item) => {
    if (!projectId || deletingId) return;
    setDeletingId(String(item.id));
    setError('');
    setNotice('');
    try {
      await axios.delete(
        `${API_URL}/api/projects/${projectId}/boq/items/${item.id}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      setConfirmDeleteId(null);
      if (String(editingId) === String(item.id)) {
        setEditingId(null);
        setEditLine(null);
      }
      if (String(form.boqItemId) === String(item.id)) {
        setForm(current => ({ ...current, boqItemId: '' }));
      }
      const fresh = await load();
      setNotice(
        `${tr('Contract line')} ${item.itemNo} ${tr('deleted')} · ` +
        `${tr('contract sum')} ${amount(fresh?.contractSum ?? 0)} ETB`
      );
    } catch (err) {
      setError(err.response?.data?.error || tr('The contract line could not be deleted.'));
      setConfirmDeleteId(null);
    } finally {
      setDeletingId(null);
    }
  };

  const lineForm = (
    <form className="form-grid three" onSubmit={addLine} style={{ marginBottom: 16 }}>
      <div className="field">
        <label>{tr('Item number')}</label>
        <input
          className="input"
          value={line.itemNo}
          onChange={event => setLine(current => ({ ...current, itemNo: event.target.value }))}
          placeholder="1.3"
          required
        />
      </div>
      <div className="field">
        <label>{tr('Section')}</label>
        <input
          className="input"
          value={line.section}
          onChange={event => setLine(current => ({ ...current, section: event.target.value }))}
          placeholder={tr('Blockwork')}
        />
      </div>
      <div className="field">
        <label>{tr('Unit')}</label>
        <input
          className="input"
          value={line.unit}
          onChange={event => setLine(current => ({ ...current, unit: event.target.value }))}
          placeholder="m2"
          required
        />
      </div>
      <div className="field full">
        <label>{tr('Description')}</label>
        <input
          className="input"
          value={line.description}
          onChange={event => setLine(current => ({ ...current, description: event.target.value }))}
          placeholder={tr('Blockwork 200mm hollow blocks in cement mortar')}
          required
        />
      </div>
      <div className="field">
        <label>{tr('Contract quantity')}</label>
        <input
          className="input"
          type="number"
          min="0"
          step="0.001"
          value={line.contractQty}
          onChange={event => setLine(current => ({ ...current, contractQty: event.target.value }))}
          required
        />
      </div>
      <div className="field">
        <label>{tr('Rate (ETB per unit)')}</label>
        <input
          className="input"
          type="number"
          min="0"
          step="0.01"
          value={line.rate}
          onChange={event => setLine(current => ({ ...current, rate: event.target.value }))}
          required
        />
      </div>
      <div className="field" style={{ justifyContent: 'flex-end' }}>
        <button className="btn btn-primary" type="submit" disabled={savingLine}>
          <Icon name="plus" size={12} /> {savingLine ? tr('Saving…') : tr('Add line')}
        </button>
      </div>
    </form>
  );

  return (
    <div className="page">
      <div className="page-head">
        <div className="page-head-copy">
          <div className="eyebrow">{tr('Delivery · measurement')}</div>
          <h1 className="page-title">{tr('Measurement Register')}</h1>
          <p className="page-sub">
            {tr('Record what was built against each contract line, period by period. A payment certificate values these quantities at the contract rate, so what is recorded here is the work that gets paid.')}
          </p>
        </div>
        <div className="page-actions">
          <div className="gis-project is-readonly">
            <Icon name="projects" size={13} />
            <label>{tr('Project')}</label>
            <strong>{activeProject?.name || tr('None — set it in the top bar')}</strong>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setPrintOpen(true)}
            disabled={!projectId || items.length === 0}
            title={items.length === 0
              ? tr('Add or import the priced BOQ first, then print it.')
              : tr('Print the bill in the office layout, or save it as a PDF.')}
          >
            <Icon name="print" size={12} /> {tr('Print bill')}
          </button>
          <button type="button" className="btn btn-sm" onClick={load} disabled={!projectId || loading}>
            <Icon name="refresh" size={12} /> {loading ? tr('Reading…') : tr('Refresh')}
          </button>
        </div>
      </div>

      {!projectId && (
        <div className="section-note">
          <Icon name="alert" size={13} /> {tr('No project is active. Choose one from the project list in the top bar — the BOQ and the register both follow it.')}
          {setCurrentScreen && (
            <button className="btn btn-sm" style={{ marginLeft: 10 }} onClick={() => setCurrentScreen('new-project')}>
              <Icon name="plus" size={12} /> {tr('Create a project')}
            </button>
          )}
        </div>
      )}

      {error && (
        <div className="section-note" style={{ color: 'var(--danger)', background: 'var(--danger-soft)' }}>
          <Icon name="alert" size={13} /> {error}
        </div>
      )}

      {notice && !error && (
        <div className="section-note" role="status">
          <Icon name="checkCircle" size={13} /> {notice}
        </div>
      )}

      {boq && items.length > 0 && (
        <div className="kpi-grid">
          <div className="kpi">
            <div className="kpi-label"><Icon name="table" size={12} /> {tr('Contract lines')}</div>
            <div className="kpi-value">{items.length}</div>
            <div className="kpi-meta">{tr('Rated lines in the BOQ')}</div>
          </div>
          <div className="kpi">
            <div className="kpi-label"><Icon name="calculator" size={12} /> {tr('Contract sum')}</div>
            <div className="kpi-value">{amount(boq.contractSum)} <small>ETB</small></div>
            <div className="kpi-meta">{tr('Sum of the active lines')}</div>
          </div>
          <div className="kpi">
            <div className="kpi-label"><Icon name="checkCircle" size={12} /> {tr('Certified to date')}</div>
            <div className="kpi-value">{amount(boq.certifiedToDate)} <small>ETB</small></div>
            <div className="kpi-meta">
              {Number(boq.percentCertified || 0).toFixed(1)}% {tr('of the contract sum')}
            </div>
          </div>
          <div className="kpi">
            <div className="kpi-label"><Icon name="ruler" size={12} /> {tr('Measurements on file')}</div>
            <div className="kpi-value">{measurements.length}</div>
            <div className="kpi-meta">
              {uncertifiedCount} {tr('not yet on a certificate')}
            </div>
          </div>
        </div>
      )}

      <section className="panel">
        <div className="panel-head">
          <div className="panel-head-copy">
            <h3>{tr('Record a measurement')}</h3>
            <p>
              {tr('One period quantity against one line. A negative quantity is a correction and must explain itself in the note — the register keeps both rows.')}
            </p>
          </div>
          <div className="toolbar-row">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => { setImportOpen(false); setAddingLine(value => !value); }}
            >
              <Icon name={addingLine ? 'x' : 'plus'} size={12} />
              {addingLine ? tr('Close') : tr('Add a contract line')}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => { setAddingLine(false); setImportOpen(value => !value); }}
            >
              <Icon name={importOpen ? 'x' : 'upload'} size={12} />
              {importOpen ? tr('Close') : tr('Import CSV')}
            </button>
          </div>
        </div>

        <div className="panel-body">
          {addingLine && lineForm}

          {importOpen && (
            <div style={{ marginBottom: 16 }}>
              <div className="toolbar-row" style={{ marginBottom: 8 }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => csvInput.current && csvInput.current.click()}
                >
                  <Icon name="upload" size={12} /> {tr('Choose a CSV file')}
                </button>
                <button type="button" className="btn btn-sm" onClick={downloadTemplate}>
                  <Icon name="download" size={12} /> {tr('Download the template')}
                </button>
                <span className="toolbar-note">
                  {importFileName || tr('Columns: item no, section, description, unit, quantity, rate.')}
                </span>
              </div>
              <input
                ref={csvInput}
                type="file"
                accept=".csv,text/csv"
                style={{ display: 'none' }}
                onChange={readCsvFile}
              />

              {importPreview && importPreview.missing.length > 0 && (
                <div className="section-note" style={{ color: 'var(--danger)', background: 'var(--danger-soft)' }}>
                  <Icon name="alert" size={13} />
                  {tr('The header row is missing')}: {importPreview.missing.join(', ')}.
                  {importPreview.headers.length > 0 && ` ${tr('Found')}: ${importPreview.headers.join(', ')}.`}
                </div>
              )}

              {importProblems.length > 0 && (
                <div className="section-note" style={{ color: 'var(--danger)', background: 'var(--danger-soft)' }}>
                  <Icon name="alert" size={13} /> {tr('Nothing was imported.')}
                  <ul style={{ margin: '6px 0 0 18px' }}>
                    {importProblems.slice(0, 12).map(problem => <li key={problem}>{problem}</li>)}
                  </ul>
                </div>
              )}

              {importPreview && importPreview.errors.length > 0 && (
                <div className="section-note" style={{ color: 'var(--danger)', background: 'var(--danger-soft)' }}>
                  <Icon name="alert" size={13} />
                  {importPreview.errors.length}{' '}
                  {tr('lines cannot be read, so the file cannot be imported yet.')}
                  <ul style={{ margin: '6px 0 0 18px' }}>
                    {importPreview.errors.slice(0, 12).map(problem => (
                      <li key={problem.row}>{tr('Line')} {problem.row}: {problem.message}</li>
                    ))}
                  </ul>
                </div>
              )}

              {importPreview && importPreview.items.length > 0 && (
                <>
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>{tr('Item')}</th>
                          <th>{tr('Description')}</th>
                          <th>{tr('Unit')}</th>
                          <th className="num">{tr('Quantity')}</th>
                          <th className="num">{tr('Rate')}</th>
                          <th className="num">{tr('Amount')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {importPreview.items.slice(0, 8).map((item, index) => (
                          <tr key={`${item.itemNo}-${index}`}>
                            <td className="strong">{item.itemNo}</td>
                            <td>
                              {item.description}
                              {item.section && <div className="helper">{item.section}</div>}
                            </td>
                            <td>{item.unit}</td>
                            <td className="num">{quantity(item.contractQty)}</td>
                            <td className="num">{amount(item.rate)}</td>
                            <td className="num">{amount(item.contractQty * item.rate)}</td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr>
                          <td colSpan={5}>
                            {importPreview.items.length} {tr('lines ready')}
                            {importPreview.items.length > 8 ? ` · ${tr('showing the first 8')}` : ''}
                          </td>
                          <td className="num">
                            {amount(importPreview.items.reduce(
                              (sum, item) => sum + item.contractQty * item.rate, 0
                            ))}
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>

                  <div className="toolbar-row" style={{ marginTop: 10, justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => { setImportPreview(null); setImportFileName(''); setImportProblems([]); }}
                    >
                      {tr('Clear')}
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={confirmImport}
                      disabled={importing || importPreview.errors.length > 0}
                    >
                      <Icon name="upload" size={12} />{' '}
                      {importing
                        ? tr('Importing…')
                        : `${tr('Import')} ${importPreview.items.length} ${tr('lines')}`}
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          {items.length === 0 ? (
            <div className="empty bg-contour-pattern" style={{ minHeight: 150 }}>
              <div className="empty-icon"><Icon name="table" /></div>
              <h4>{tr('No contract BOQ yet')}</h4>
              <p>{tr('A measurement is recorded against a rated line, so the contract BOQ comes first. Add the first line, then record its quantities month by month.')}</p>
              {!addingLine && !importOpen && (
                <div style={{ display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => setAddingLine(true)}>
                    <Icon name="plus" size={12} /> {tr('Add the first line')}
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => setImportOpen(true)}>
                    <Icon name="upload" size={12} /> {tr('Import a priced BOQ (CSV)')}
                  </button>
                </div>
              )}
            </div>
          ) : (
            <form className="form-grid three" onSubmit={record}>
              <div className="field full">
                <label>{tr('BOQ line')}</label>
                <select
                  className="input"
                  value={form.boqItemId}
                  onChange={event => setForm(current => ({ ...current, boqItemId: event.target.value }))}
                  required
                >
                  {items.map(item => (
                    <option key={item.id} value={item.id}>
                      {item.itemNo} · {item.description} ({item.unit})
                    </option>
                  ))}
                </select>
              </div>

              {savedCalcs.length > 0 && (
                <div className="field">
                  <label>{tr('Earthwork calculation')} ({tr('optional')})</label>
                  <select className="input" value={selectedCalcId} onChange={event => chooseCalculation(event.target.value)}>
                    <option value="">{tr('None')}</option>
                    {savedCalcs.map(calc => (
                      <option key={calc.id} value={calc.id}>
                        #{calc.id} · v{calc.versionNo} · {calc.surveyName || '—'} · {quantity(calc.cutVolumeM3)} / {quantity(calc.fillVolumeM3)} m³
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {selectedCalc && (
                <div className="field">
                  <label>{tr('Quantity basis')}</label>
                  <select className="input" value={basis} onChange={event => chooseBasis(event.target.value)}>
                    <option value="cut">{tr('Cut')}</option>
                    <option value="fill">{tr('Fill')}</option>
                    <option value="net">{tr('Net (cut − fill; positive = export)')}</option>
                  </select>
                </div>
              )}

              <div className="field">
                <label>{tr('Period start')}</label>
                <input
                  className="input"
                  type="date"
                  value={form.periodStart}
                  onChange={event => setForm(current => ({ ...current, periodStart: event.target.value }))}
                  required
                />
              </div>
              <div className="field">
                <label>{tr('Period end')}</label>
                <input
                  className="input"
                  type="date"
                  value={form.periodEnd}
                  onChange={event => setForm(current => ({ ...current, periodEnd: event.target.value }))}
                  required
                />
              </div>
              <div className="field">
                <label>{tr('Quantity')}{selected ? ` (${selected.unit})` : ''}</label>
                <input
                  className="input"
                  type="number"
                  step="0.001"
                  value={form.qty}
                  onChange={event => setForm(current => ({ ...current, qty: event.target.value }))}
                  placeholder="310"
                  required
                />
              </div>

              {selectedCalc && (
                <div className="field full">
                  <div className="helper">
                    {tr('Calculated volume')}: <strong>{calcVolume === null ? '—' : `${quantity(calcVolume)} m³`}</strong>
                    {variancePreview && (
                      <>
                        {' '}· {tr('Variance')}: <strong>{quantity(variancePreview.varianceQty)} m³ ({variancePreview.variancePct === null ? tr('no basis') : `${variancePreview.variancePct.toFixed(2)}%`})</strong>
                        {' '}· {tr(variancePreview.classification === 'over_measurement' ? 'Over-measurement' : variancePreview.classification === 'under_measurement' ? 'Under-measurement' : variancePreview.classification === 'insufficient_basis' ? 'Insufficient comparison basis' : 'Within tolerance')}
                      </>
                    )}
                    {' '}· {tr('The calculation is verification evidence. It does not approve or certify payment.')}
                  </div>
                  {variancePreview?.thresholdExceeded && (
                    <>
                      <label style={{ marginTop: 6 }}>{tr('Explanation')} ({tr('at least')} {earthworkSettings.explanationMinChars} {tr('characters')})</label>
                      <textarea
                        className="input"
                        rows={2}
                        value={varianceExplanation}
                        onChange={event => setVarianceExplanation(event.target.value)}
                        placeholder={tr('Explain why the measured quantity differs from the calculated volume')}
                      />
                      {explanationProblemText && <div className="float-error">{explanationProblemText}</div>}
                    </>
                  )}
                </div>
              )}
              <div className="field">
                <label>{tr('Source')}</label>
                <select
                  className="input"
                  value={form.source}
                  onChange={event => setForm(current => ({ ...current, source: event.target.value }))}
                >
                  {SOURCES.map(source => (
                    <option key={source} value={source}>{tr(SOURCE_LABEL[source])}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>{tr('Note')}</label>
                <input
                  className="input"
                  value={form.note}
                  onChange={event => setForm(current => ({ ...current, note: event.target.value }))}
                  placeholder={tr('Level 2 north wall, measured on site')}
                />
              </div>
              <div className="field" style={{ justifyContent: 'flex-end' }}>
                <button className="btn btn-primary" type="submit" disabled={saving || !form.boqItemId || !form.qty || Boolean(explanationProblemText)}>
                  <Icon name="check" size={12} /> {saving ? tr('Saving…') : tr('Record measurement')}
                </button>
              </div>

              {selected && (
                <div className="full toolbar-row">
                  <span className="toolbar-note">
                    {tr('Contract')} {quantity(selected.contractQty)} {selected.unit} ·{' '}
                    {tr('certified')} {quantity(selected.certifiedQty)} ·{' '}
                    {tr('measured, not certified')} {quantity(selectedUnclaimed)} ·{' '}
                    {tr('left')}{' '}
                    <strong style={{ color: selectedLeft < 0 ? 'var(--danger)' : undefined }}>
                      {quantity(selectedLeft)} {selected.unit}
                    </strong>
                  </span>
                </div>
              )}
            </form>
          )}
        </div>
      </section>

      {items.length > 0 && (
        <section className="panel">
          <div className="panel-head">
            <div className="panel-head-copy">
              <h3>{tr('Where each line stands')}</h3>
              <p>{tr('Certified means it is on an approved or paid certificate. Measured means it is recorded but not yet certified.')}</p>
            </div>
          </div>
          <div className="panel-body flush">
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>{tr('Item')}</th>
                    <th>{tr('Description')}</th>
                    <th className="num">{tr('Contract')}</th>
                    <th className="num">{tr('Certified')}</th>
                    <th className="num">{tr('Measured, not certified')}</th>
                    <th className="num">{tr('Left')}</th>
                    <th className="num">{tr('Actions')}</th>
                  </tr>
                </thead>
                <tbody ref={boqRowsRef}>
                  {items.map(item => {
                    const measured = unclaimedByItem.get(String(item.id)) || 0;
                    const left = Number(item.contractQty) - Number(item.certifiedQty) - measured;
                    const certified = Number(item.certifiedQty || 0) > 0;
                    const isEditing = String(editingId) === String(item.id);
                    const isDeleting = String(confirmDeleteId) === String(item.id);
                    const busyDelete = String(deletingId) === String(item.id);
                    return (
                      <React.Fragment key={item.id}>
                        <tr>
                          <td className="strong">{item.itemNo}</td>
                          <td>
                            {item.description}
                            {item.section && <div className="helper">{item.section}</div>}
                          </td>
                          <td className="num">{quantity(item.contractQty)} {item.unit}</td>
                          <td className="num">{quantity(item.certifiedQty)}</td>
                          <td className="num">{quantity(measured)}</td>
                          <td className="num" style={{ color: left < 0 ? 'var(--danger)' : undefined }}>
                            {quantity(left)}
                          </td>
                          <td className="num">
                            {certified ? (
                              <span
                                className="muted"
                                title={tr('This line is on a payment certificate, so it can no longer be changed.')}
                              >
                                {tr('On a certificate')}
                              </span>
                            ) : isDeleting ? (
                              <span className="boq-row-actions">
                                <span className="boq-confirm-note">{tr('Delete line')} {item.itemNo}?</span>
                                <button
                                  type="button"
                                  className="btn btn-sm boq-delete-confirm"
                                  onClick={() => handleDeleteLine(item)}
                                  disabled={busyDelete}
                                >
                                  {busyDelete ? tr('Deleting…') : tr('Delete')}
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  onClick={() => setConfirmDeleteId(null)}
                                  disabled={busyDelete}
                                >
                                  {tr('Cancel')}
                                </button>
                              </span>
                            ) : (
                              <span className="boq-row-actions">
                                <button
                                  type="button"
                                  className="icon-btn boq-icon-btn"
                                  onClick={() => startEdit(item)}
                                  title={tr('Edit line')}
                                  aria-label={`${tr('Edit line')} ${item.itemNo}`}
                                  disabled={isEditing}
                                >
                                  <Icon name="pencil" size={13} />
                                </button>
                                <button
                                  type="button"
                                  className="icon-btn boq-icon-btn boq-icon-danger"
                                  onClick={() => {
                                    setEditingId(null);
                                    setEditLine(null);
                                    setConfirmDeleteId(String(item.id));
                                  }}
                                  title={tr('Delete line')}
                                  aria-label={`${tr('Delete line')} ${item.itemNo}`}
                                >
                                  <Icon name="trash" size={13} />
                                </button>
                              </span>
                            )}
                          </td>
                        </tr>
                        {isEditing && editLine && (
                          <tr className="boq-edit-row">
                            <td colSpan={7}>
                              <form className="form-grid three boq-edit-form" onSubmit={handleSaveEdit}>
                                <div className="field">
                                  <label>{tr('Item number')}</label>
                                  <input
                                    className="input"
                                    value={editLine.itemNo}
                                    onChange={event => setEditLine(current => ({ ...current, itemNo: event.target.value }))}
                                    required
                                  />
                                </div>
                                <div className="field">
                                  <label>{tr('Section')}</label>
                                  <input
                                    className="input"
                                    value={editLine.section}
                                    onChange={event => setEditLine(current => ({ ...current, section: event.target.value }))}
                                  />
                                </div>
                                <div className="field">
                                  <label>{tr('Unit')}</label>
                                  <input
                                    className="input"
                                    value={editLine.unit}
                                    onChange={event => setEditLine(current => ({ ...current, unit: event.target.value }))}
                                    required
                                  />
                                </div>
                                <div className="field full">
                                  <label>{tr('Description')}</label>
                                  <input
                                    className="input"
                                    value={editLine.description}
                                    onChange={event => setEditLine(current => ({ ...current, description: event.target.value }))}
                                    required
                                  />
                                </div>
                                <div className="field">
                                  <label>{tr('Contract quantity')}</label>
                                  <input
                                    className="input"
                                    type="number"
                                    min="0"
                                    step="0.001"
                                    value={editLine.contractQty}
                                    onChange={event => setEditLine(current => ({ ...current, contractQty: event.target.value }))}
                                    required
                                  />
                                </div>
                                <div className="field">
                                  <label>{tr('Rate (ETB per unit)')}</label>
                                  <input
                                    className="input"
                                    type="number"
                                    min="0"
                                    step="0.01"
                                    value={editLine.rate}
                                    onChange={event => setEditLine(current => ({ ...current, rate: event.target.value }))}
                                    required
                                  />
                                </div>
                                <div className="field full toolbar-row" style={{ justifyContent: 'flex-end' }}>
                                  <button type="button" className="btn btn-sm" onClick={cancelEdit} disabled={savingEdit}>
                                    {tr('Cancel')}
                                  </button>
                                  <button type="submit" className="btn btn-primary btn-sm" disabled={savingEdit || !editDirty}>
                                    <Icon name="save" size={12} /> {savingEdit ? tr('Saving…') : tr('Save line')}
                                  </button>
                                </div>
                              </form>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      <section className="panel">
        <div className="panel-head">
          <div className="panel-head-copy">
            <h3>{tr('Measurement Register')}</h3>
            <p>{tr('Every quantity recorded on this project, newest period first, with the certificate that claimed it.')}</p>
          </div>
          <span className="panel-eyebrow">{rows.length} {tr('rows')}</span>
        </div>

        <div className="panel-body">
          <div className="toolbar-row" style={{ marginBottom: 10 }}>
            <select
              className="input"
              style={{ maxWidth: 320 }}
              value={filterItem}
              onChange={event => setFilterItem(event.target.value)}
              aria-label={tr('Filter by BOQ line')}
            >
              <option value="">{tr('All BOQ lines')}</option>
              {items.map(item => (
                <option key={item.id} value={item.id}>{item.itemNo} · {item.description}</option>
              ))}
            </select>
            <label className="helper" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <input
                type="checkbox"
                checked={unclaimedOnly}
                onChange={event => setUnclaimedOnly(event.target.checked)}
              />
              {tr('Only what is not yet certified')}
            </label>
          </div>

          {rows.length === 0 ? (
            <div className="empty bg-contour-pattern" style={{ minHeight: 140 }}>
              <div className="empty-icon"><Icon name="ruler" /></div>
              <h4>{measurements.length === 0 ? tr('No measurements yet') : tr('Nothing matches that filter')}</h4>
              <p>
                {measurements.length === 0
                  ? tr('Record the first quantity above — it becomes the evidence behind the next payment certificate.')
                  : tr('Clear the line or the “only uncertified” filter to see the rest of the register.')}
              </p>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>{tr('Period')}</th>
                    <th>{tr('Item')}</th>
                    <th>{tr('Description')}</th>
                    <th className="num">{tr('Quantity')}</th>
                    <th>{tr('Source')}</th>
                    <th>{tr('Note')}</th>
                    <th>{tr('Certificate')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(row => (
                    <tr key={row.id}>
                      <td>
                        {shortDate(row.periodEnd)}
                        <div className="helper">
                          {shortDate(row.periodStart)} → {shortDate(row.periodEnd)}
                        </div>
                      </td>
                      <td className="strong">{row.itemNo}</td>
                      <td>{row.description}</td>
                      <td className="num" style={{ color: Number(row.qty) < 0 ? 'var(--danger)' : undefined }}>
                        {quantity(row.qty)} {row.unit}
                      </td>
                      <td className="muted">
                        {tr(SOURCE_LABEL[row.source] || row.source)}
                        {row.earthworkCalculationId && (
                          <div className="helper">
                            Calc #{row.earthworkCalculationId}{row.earthworkCalculationVersion ? ` (v${row.earthworkCalculationVersion})` : ''}
                            {row.earthworkVariancePct !== null && row.earthworkVariancePct !== undefined ? ` · ${Number(row.earthworkVariancePct).toFixed(2)}%` : ''}
                          </div>
                        )}
                      </td>
                      <td className="muted">{row.note || '—'}</td>
                      <td>
                        {row.certificateId
                          ? `${tr('Certificate')} ${row.certificateNo}`
                          : <span className="muted">{tr('Not certified yet')}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      <BillPrintView
        open={printOpen}
        onClose={() => setPrintOpen(false)}
        project={activeProject}
        boq={boq}
        items={items}
      />
    </div>
  );
}
