import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAutoAnimate } from '@formkit/auto-animate/react';
import axios from 'axios';
import Icon from '../ui/Icon';
import { tr } from '../i18n/ui';
import { BOQ_CSV_HEADERS, buildCsv, downloadCsv, parseBoqCsv } from '../csv';
import BillPrintView from './BillPrintView';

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

  const load = useCallback(async () => {
    if (!projectId || !token) {
      setBoq(null);
      setRegister(null);
      return;
    }
    setLoading(true);
    try {
      const headers = { Authorization: `Bearer ${token}` };
      const [boqResponse, registerResponse] = await Promise.all([
        axios.get(`${API_URL}/api/projects/${projectId}/boq`, { headers }),
        axios.get(`${API_URL}/api/projects/${projectId}/measurements`, { headers })
      ]);
      setBoq(boqResponse.data);
      setRegister(registerResponse.data);
      setError('');
    } catch (err) {
      setBoq(null);
      setRegister(null);
      setError(err.response?.data?.error || tr('The measurement register could not be read. Try again in a moment.'));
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
      const response = await axios.post(`${API_URL}/api/projects/${projectId}/measurements`, {
        boqItemId: Number(form.boqItemId),
        periodStart: form.periodStart,
        periodEnd: form.periodEnd,
        qty: Number(form.qty),
        note: form.note ? form.note : null,
        source: form.source
      }, { headers: { Authorization: `Bearer ${token}` } });

      const saved = response.data;
      setNotice(
        `${tr('Measured')} ${quantity(saved.qty)} ${saved.unit} ${tr('against item')} ${saved.itemNo} · ` +
        `${shortDate(saved.periodStart)} → ${shortDate(saved.periodEnd)}`
      );
      setForm(current => ({ ...current, qty: '', note: '' }));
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
                <button className="btn btn-primary" type="submit" disabled={saving || !form.boqItemId || !form.qty}>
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
                  </tr>
                </thead>
                <tbody ref={boqRowsRef}>
                  {items.map(item => {
                    const measured = unclaimedByItem.get(String(item.id)) || 0;
                    const left = Number(item.contractQty) - Number(item.certifiedQty) - measured;
                    return (
                      <tr key={item.id}>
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
                      </tr>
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
                      <td className="muted">{tr(SOURCE_LABEL[row.source] || row.source)}</td>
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
