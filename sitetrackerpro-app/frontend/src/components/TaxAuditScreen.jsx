import React, { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import Icon from '../ui/Icon';
import { tr } from '../i18n/ui';
import { downloadCsv, todayStamp } from '../csv';

const API_URL = process.env.REACT_APP_API_URL || '';

const money = value => (
  value === null || value === undefined || Number.isNaN(Number(value))
    ? '—'
    : Number(value).toLocaleString('en-US', { maximumFractionDigits: 2 })
);

const percent = value => (
  value === null || value === undefined || Number.isNaN(Number(value))
    ? '—'
    : `${Number(value) > 0 ? '+' : ''}${Number(value).toFixed(1)}%`
);

const STATUS_TONE = {
  ok: 'var(--signal)',
  review: 'var(--danger)',
  computed: 'var(--copper)'
};

const STATUS_LABEL = {
  ok: 'Met',
  review: 'Needs review',
  computed: 'Computed'
};

export default function TaxAuditScreen({ token, activeProject, setCurrentScreen }) {
  const [pack, setPack] = useState(null);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [journalNote, setJournalNote] = useState('');
  const [error, setError] = useState('');

  const projectId = activeProject?.id || '';

  const load = useCallback(async () => {
    if (!projectId || !token) {
      setPack(null);
      return;
    }
    setLoading(true);
    try {
      const response = await axios.get(`${API_URL}/api/tax-audit/${projectId}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      setPack(response.data);
      setError('');
    } catch (err) {
      setPack(null);
      setError(err.response?.data?.error || tr('The audit pack could not be read. Try again in a moment.'));
    } finally {
      setLoading(false);
    }
  }, [projectId, token]);

  useEffect(() => { load(); }, [load]);

  // The bookkeeper's copy: a balanced general journal in the CSV layout Peachtree (Sage 50)
  // imports. Held invoices stay out, because a disputed cost must not reach the ledger.
  const exportPeachtree = async () => {
    if (!projectId) return;
    setExporting(true);
    setError('');
    setJournalNote('');
    try {
      const response = await axios.get(`${API_URL}/api/tax-audit/${projectId}/peachtree.csv`, {
        headers: { Authorization: `Bearer ${token}` },
        responseType: 'text'
      });
      downloadCsv(`peachtree-${todayStamp()}.csv`, response.data);
      const lines = response.headers && response.headers['x-journal-lines'];
      const balanced = response.headers && response.headers['x-journal-balanced'] === 'true';
      setJournalNote(
        `${tr('General journal downloaded')} · ${lines || '—'} ${tr('lines')} · ` +
        (balanced ? tr('debits equal credits') : tr('the journal does not balance — check the invoice detail'))
      );
    } catch (err) {
      setError(err.response?.data?.error || tr('The journal could not be created. Check your connection and try again.'));
    } finally {
      setExporting(false);
    }
  };

  const summary = pack?.summary || null;
  const findings = pack?.findings || [];

  return (
    <div className="page">
      <div className="page-head">
        <div className="page-head-copy">
          <div className="eyebrow">{tr('Assurance · Ministry of Revenue')}</div>
          <h1 className="page-title">{tr('MoR Tax Audit')}</h1>
          <p className="page-sub">
            {tr('Working papers built from this project’s saved payment checks: invoiced value, overcharge exposure, output VAT and withholding, with every held payment kept out of the declared figures.')}
          </p>
        </div>
        <div className="page-actions">
          <div className="gis-project is-readonly">
            <Icon name="receipt" size={13} />
            <label>{tr('Project')}</label>
            <strong>{activeProject?.name || tr('None — set it in the top bar')}</strong>
          </div>
          <button type="button" className="btn btn-sm" onClick={load} disabled={!projectId || loading}>
            <Icon name="refresh" size={12} /> {loading ? tr('Reading…') : tr('Refresh')}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={exportPeachtree}
            disabled={!projectId || exporting}
            title={tr('A balanced general journal for Peachtree (Sage 50). Held invoices are left out.')}
          >
            <Icon name="download" size={12} /> {exporting ? tr('Preparing…') : tr('Peachtree journal (CSV)')}
          </button>
        </div>
      </div>

      {journalNote && !error && (
        <div className="section-note" role="status">
          <Icon name="checkCircle" size={13} /> {journalNote}
        </div>
      )}

      {!projectId && (
        <div className="section-note">
          <Icon name="alert" size={13} /> {tr('Choose a project in the top bar to see its tax audit pack.')}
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

      {summary && (
        <>
          <div className="kpi-grid">
            <div className="kpi">
              <div className="kpi-label"><Icon name="receipt" size={12} /> {tr('Released invoice value')}</div>
              <div className="kpi-value">{money(summary.releasedValue)} <small>ETB</small></div>
              <div className="kpi-meta">
                {summary.released} {tr('released')} · {summary.held} {tr('held')}
              </div>
            </div>
            <div className="kpi">
              <div className="kpi-label"><Icon name="shield" size={12} /> {tr('Overcharge exposure')}</div>
              <div className="kpi-value" style={{ color: summary.exposure > 0 ? 'var(--danger)' : undefined }}>
                {money(summary.exposure)} <small>ETB</small>
              </div>
              <div className="kpi-meta">{tr('Priced above the market benchmark')}</div>
            </div>
            <div className="kpi">
              <div className="kpi-label"><Icon name="calculator" size={12} /> {tr('Output VAT at 15%')}</div>
              <div className="kpi-value">{money(summary.vatReleased)} <small>ETB</small></div>
              <div className="kpi-meta">
                {summary.vatHeld > 0 ? `${money(summary.vatHeld)} ETB ${tr('on held payments')}` : tr('On released invoices')}
              </div>
            </div>
            <div className="kpi">
              <div className="kpi-label"><Icon name="table" size={12} /> {tr('Withholding at 2%')}</div>
              <div className="kpi-value">{money(summary.whtReleased)} <small>ETB</small></div>
              <div className="kpi-meta">
                {summary.whtHeld > 0 ? `${money(summary.whtHeld)} ETB ${tr('on held payments')}` : tr('On released invoices')}
              </div>
            </div>
          </div>

          <section className="panel">
            <div className="panel-head">
              <div className="panel-head-copy">
                <h3>{tr('Audit findings')}</h3>
                <p>
                  {tr('One row per saved Risk & fraud check. Held payments stay out of the declared totals until the supplier evidences the price.')}
                </p>
              </div>
              <span className="panel-eyebrow">{summary.checks} {tr('checks')}</span>
            </div>
            <div className="panel-body flush">
              {findings.length === 0 ? (
                <div className="empty bg-contour-pattern" style={{ margin: 14, minHeight: 140 }}>
                  <div className="empty-icon"><Icon name="receipt" /></div>
                  <h4>{tr('No payment checks yet')}</h4>
                  <p>{tr('Run a check on Risk & fraud — its invoice detail becomes the first line of this audit pack.')}</p>
                  {setCurrentScreen && (
                    <button className="btn btn-primary btn-sm" onClick={() => setCurrentScreen('fraud')}>
                      <Icon name="shield" size={12} /> {tr('Open Risk & fraud')}
                    </button>
                  )}
                </div>
              ) : (
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>{tr('Reference')}</th>
                        <th>{tr('Supplier / material')}</th>
                        <th className="num">{tr('Invoiced')}</th>
                        <th className="num">{tr('Benchmark')}</th>
                        <th className="num">{tr('Variance')}</th>
                        <th className="num">{tr('VAT 15%')}</th>
                        <th className="num">{tr('WHT 2%')}</th>
                        <th className="num">{tr('Risk')}</th>
                        <th>{tr('Decision')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {findings.map(finding => {
                        const held = finding.decision === 'HELD';
                        return (
                          <tr key={finding.id}>
                            <td>
                              <strong>{finding.reference}</strong>
                              <div className="helper">{new Date(finding.checkedAt).toLocaleDateString()}</div>
                            </td>
                            <td>
                              {finding.supplier || tr('No invoice detail')}
                              {finding.material && (
                                <div className="helper">
                                  {finding.material}
                                  {finding.quantity !== null ? ` · ${finding.quantity.toLocaleString('en-US')} ${finding.unit}` : ''}
                                </div>
                              )}
                            </td>
                            <td className="num">{money(finding.invoicedValue)}</td>
                            <td className="num">{money(finding.benchmarkValue)}</td>
                            <td className="num" style={{ color: finding.variancePct > 0 ? 'var(--danger)' : undefined }}>
                              {percent(finding.variancePct)}
                            </td>
                            <td className="num">{money(finding.vat)}</td>
                            <td className="num">{money(finding.wht)}</td>
                            <td className="num">{Number(finding.riskScore).toFixed(1)}%</td>
                            <td>
                              <span className={`project-status ${held ? 'attention' : ''}`}>
                                {held ? tr('Held') : tr('Released')}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            {findings.length > 0 && (
              <div className="panel-body" style={{ borderTop: '1px solid var(--line)', paddingTop: 10 }}>
                <p className="helper" style={{ margin: 0 }}>
                  {tr('VAT and withholding are computed at 15% and 2% of the released invoice value. This is a working paper, not a filed return: confirm the supplier’s tax category and the applicable rate before remitting.')}
                </p>
              </div>
            )}
          </section>

          <div className="screen-grid">
            <section className="panel">
              <div className="panel-head">
                <div className="panel-head-copy">
                  <h3>{tr('Review checklist')}</h3>
                  <p>{tr('What the auditor can verify from the project’s own records.')}</p>
                </div>
                <Icon name="checkCircle" size={14} style={{ color: 'var(--copper)' }} />
              </div>
              <div className="panel-body">
                {pack.checklist.map(item => (
                  <div key={item.id} style={{ display: 'flex', gap: 10, padding: '9px 0', borderBottom: '1px solid var(--line)' }}>
                    <Icon
                      name={item.status === 'ok' ? 'checkCircle' : item.status === 'review' ? 'alert' : 'calculator'}
                      size={14}
                      style={{ color: STATUS_TONE[item.status] || 'var(--ink-3)', flex: '0 0 auto', marginTop: 2 }}
                    />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <strong style={{ display: 'block', fontSize: 'var(--text-data)' }}>{tr(item.label)}</strong>
                      <span className="helper">{tr(item.note)}</span>
                    </div>
                    <div style={{ textAlign: 'right', flex: '0 0 auto' }}>
                      <strong style={{ display: 'block', fontSize: 'var(--text-data)' }}>{item.value}</strong>
                      <span className="helper" style={{ color: STATUS_TONE[item.status] }}>{tr(STATUS_LABEL[item.status] || item.status)}</span>
                    </div>
                  </div>
                ))}
              </div>
            </section>

            <section className="panel">
              <div className="panel-head">
                <div className="panel-head-copy">
                  <h3>{tr('Basis of the figures')}</h3>
                  <p>{tr('Where each number on this screen comes from.')}</p>
                </div>
                <Icon name="database" size={14} style={{ color: 'var(--ink-3)' }} />
              </div>
              <div className="panel-body">
                <p className="helper" style={{ marginTop: 0 }}>
                  {tr('Prepared {date} for {project} ({location}).').replace('{date}', new Date(pack.generatedAt).toLocaleString()).replace('{project}', pack.project.name).replace('{location}', pack.project.location || tr('location not recorded'))}
                </p>
                <ul className="helper" style={{ margin: 0, paddingLeft: 16, lineHeight: 1.7 }}>
                  <li>{tr('Invoiced values, quantities and benchmarks are read from each saved payment check; nothing is retyped.')}</li>
                  <li>{tr('VAT is shown at {rate}% and withholding at {wht}% of the released invoice value.').replace('{rate}', (pack.rates.vat * 100).toFixed(0)).replace('{wht}', (pack.rates.wht * 100).toFixed(0))}</li>
                  <li>{tr('Held payments are reported separately and excluded from the released totals.')}</li>
                  <li>{tr('Contract budget: {budget} ETB.').replace('{budget}', money(pack.project.budget))}</li>
                  {pack.progress && (
                    <li>{tr('Recorded physical progress {progress}%, {spent} ETB spent.').replace('{progress}', Number(pack.progress.progress_percent).toFixed(1)).replace('{spent}', money(pack.progress.budget_spent))}</li>
                  )}
                </ul>
              </div>
            </section>
          </div>
        </>
      )}
    </div>
  );
}
