import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import Icon from '../ui/Icon';
import { tr } from '../i18n/ui';
import { clearPendingEdit, registerPendingEdit } from '../shell/syncStatus';

const API_URL = process.env.REACT_APP_API_URL || '';

const money = value => Number(value || 0).toLocaleString('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
});

const percentText = value => `${Number(value || 0).toLocaleString('en-US', { maximumFractionDigits: 3 })}%`;

const when = value => {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' });
};

// A null cap means "no cap", which an input shows as an empty field rather than a zero.
const asField = value => (value === null || value === undefined ? '' : String(value));

const EMPTY_FORM = {
  retentionPercent: '',
  retentionCapAmount: '',
  advanceAmount: '',
  advanceRecoveryPercent: '',
  vatPercent: '',
  vatOnGross: true,
  withholdingPercent: ''
};

const formFromTerms = terms => (terms ? {
  retentionPercent: asField(terms.retentionPercent),
  retentionCapAmount: asField(terms.retentionCapAmount),
  advanceAmount: asField(terms.advanceAmount),
  advanceRecoveryPercent: asField(terms.advanceRecoveryPercent),
  vatPercent: asField(terms.vatPercent),
  vatOnGross: Boolean(terms.vatOnGross),
  withholdingPercent: asField(terms.withholdingPercent)
} : EMPTY_FORM);

/**
 * Contract terms.
 *
 * Every certificate is valued from these seven numbers, so they are set here rather than through
 * the API. The server owns the arithmetic and the validation; this screen sends the values and
 * shows what was stored. A certificate freezes the percentages onto its own header when it is
 * drafted, so editing here changes certificates drafted from now on, never one already issued.
 */
export default function ContractTermsScreen({ token, activeProject, setCurrentScreen }) {
  const projectId = activeProject?.id || '';

  const [terms, setTerms] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    if (!projectId || !token) {
      setTerms(null);
      setForm(EMPTY_FORM);
      return;
    }
    setLoading(true);
    try {
      const response = await axios.get(`${API_URL}/api/projects/${projectId}/contract-terms`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      setTerms(response.data);
      setForm(formFromTerms(response.data));
      setError('');
    } catch (err) {
      setTerms(null);
      setForm(EMPTY_FORM);
      setError(err.response?.data?.error || tr('The contract terms could not be read. Try again in a moment.'));
    } finally {
      setLoading(false);
    }
  }, [projectId, token]);

  useEffect(() => { load(); }, [load]);

  const dirty = useMemo(
    () => terms !== null && JSON.stringify(formFromTerms(terms)) !== JSON.stringify(form),
    [form, terms]
  );

  const update = (key, value) => setForm(current => ({ ...current, [key]: value }));

  const save = async (event) => {
    if (event && event.preventDefault) event.preventDefault();
    if (!projectId || saving) return false;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      await axios.put(`${API_URL}/api/projects/${projectId}/contract-terms`, {
        currency: terms?.currency || 'ETB',
        retentionPercent: form.retentionPercent,
        // Blank means no cap; everything else the server validates and rounds.
        retentionCapAmount: form.retentionCapAmount === '' ? null : form.retentionCapAmount,
        advanceAmount: form.advanceAmount,
        advanceRecoveryPercent: form.advanceRecoveryPercent,
        vatPercent: form.vatPercent,
        vatOnGross: form.vatOnGross,
        withholdingPercent: form.withholdingPercent
      }, { headers: { Authorization: `Bearer ${token}` } });

      // Read back so the screen shows the stored values, not the ones that were typed.
      await load();
      setNotice(tr('Contract terms saved. Certificates drafted from now on will use them.'));
      return true;
    } catch (err) {
      setError(err.response?.data?.error || tr('The contract terms could not be saved.'));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const saveRef = useRef(null);
  saveRef.current = save;
  useEffect(() => {
    const key = `contract-terms:${projectId}`;
    if (!dirty || !projectId) {
      clearPendingEdit(key);
      return undefined;
    }
    registerPendingEdit(key, {
      label: 'Contract terms',
      save: async () => {
        const ok = await saveRef.current();
        if (!ok) throw new Error('Could not save contract terms.');
      }
    });
    return () => clearPendingEdit(key);
  }, [dirty, projectId]);

  const main = activeProject && terms;

  return (
    <div className="page">
      <div className="page-head">
        <div className="page-head-copy">
          <div className="eyebrow">{tr('Commercial · payment')}</div>
          <h1 className="page-title">{tr('Contract Terms')}</h1>
          <p className="page-sub">
            {tr('Retention, the advance and its recovery, VAT and withholding are what turn measured work into an amount payable. Set them once per contract here; every certificate is valued from them.')}
          </p>
        </div>
        <div className="page-actions">
          <div className="gis-project is-readonly">
            <Icon name="projects" size={13} />
            <label>{tr('Project')}</label>
            <strong>{activeProject?.name || tr('None — set it in the top bar')}</strong>
          </div>
          <button type="button" className="btn btn-sm" onClick={load} disabled={!projectId || loading}>
            <Icon name="refresh" size={12} /> {loading ? tr('Reading…') : tr('Refresh')}
          </button>
        </div>
      </div>

      {!projectId && (
        <div className="section-note">
          <Icon name="alert" size={13} /> {tr('No project is active. Choose one from the project list in the top bar — terms belong to a contract, so they are set per project.')}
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

      {projectId && (
        <section className="panel">
          <div className="panel-head">
            <div className="panel-head-copy">
              <h3>{tr('How each certificate is worked out')}</h3>
              <p>
                {tr('Gross value of the work, less retention, less advance recovery, plus VAT, less withholding — that is the amount payable.')}
              </p>
            </div>
            <span className="panel-eyebrow">
              {terms ? `${tr('Contract sum')} ${money(terms.contractSum)} ${terms.currency || 'ETB'}` : tr('Reading…')}
            </span>
          </div>

          <div className="panel-body">
            <form className="form-grid three" onSubmit={save}>
              <div className="field">
                <label htmlFor="terms-retention">{tr('Retention %')}</label>
                <input
                  id="terms-retention"
                  className="input"
                  type="number"
                  min="0"
                  max="100"
                  step="0.001"
                  value={form.retentionPercent}
                  onChange={event => update('retentionPercent', event.target.value)}
                  disabled={!main || saving}
                  required
                />
                <p className="helper">{tr('Held back from each certificate as security for defects.')}</p>
              </div>

              <div className="field">
                <label htmlFor="terms-retention-cap">{tr('Retention cap')} ({terms?.currency || 'ETB'})</label>
                <input
                  id="terms-retention-cap"
                  className="input"
                  type="number"
                  min="0"
                  step="0.01"
                  placeholder={tr('No cap')}
                  value={form.retentionCapAmount}
                  onChange={event => update('retentionCapAmount', event.target.value)}
                  disabled={!main || saving}
                />
                <p className="helper">
                  {form.retentionCapAmount === ''
                    ? tr('Blank means retention keeps accruing for the life of the contract.')
                    : `${tr('Retention stops once')} ${money(form.retentionCapAmount)} ${tr('has been held across the project.')}`}
                </p>
              </div>

              <div className="field">
                <label htmlFor="terms-advance">{tr('Advance paid')} ({terms?.currency || 'ETB'})</label>
                <input
                  id="terms-advance"
                  className="input"
                  type="number"
                  min="0"
                  step="0.01"
                  value={form.advanceAmount}
                  onChange={event => update('advanceAmount', event.target.value)}
                  disabled={!main || saving}
                  required
                />
                <p className="helper">{tr('Money paid to the contractor before the work was measured.')}</p>
              </div>

              <div className="field">
                <label htmlFor="terms-advance-recovery">{tr('Advance recovery %')}</label>
                <input
                  id="terms-advance-recovery"
                  className="input"
                  type="number"
                  min="0"
                  max="100"
                  step="0.001"
                  value={form.advanceRecoveryPercent}
                  onChange={event => update('advanceRecoveryPercent', event.target.value)}
                  disabled={!main || saving}
                  required
                />
                <p className="helper">{tr('Share of each certificate’s gross value recovered, until the advance is repaid.')}</p>
              </div>

              <div className="field">
                <label htmlFor="terms-vat">{tr('VAT %')}</label>
                <input
                  id="terms-vat"
                  className="input"
                  type="number"
                  min="0"
                  max="100"
                  step="0.001"
                  value={form.vatPercent}
                  onChange={event => update('vatPercent', event.target.value)}
                  disabled={!main || saving}
                  required
                />
                <p className="helper">{tr('Charged on the value of the supply, not on the cash movement.')}</p>
              </div>

              <div className="field">
                <label htmlFor="terms-vat-basis">{tr('VAT is charged on')}</label>
                <select
                  id="terms-vat-basis"
                  className="input"
                  value={form.vatOnGross ? 'gross' : 'net'}
                  onChange={event => update('vatOnGross', event.target.value === 'gross')}
                  disabled={!main || saving}
                >
                  <option value="gross">{tr('Gross value of work')}</option>
                  <option value="net">{tr('Gross value less retention')}</option>
                </select>
                <p className="helper">{tr('Most contracts charge VAT on the gross value; pick the other option only if the contract says so.')}</p>
              </div>

              <div className="field">
                <label htmlFor="terms-withholding">{tr('Withholding %')}</label>
                <input
                  id="terms-withholding"
                  className="input"
                  type="number"
                  min="0"
                  max="100"
                  step="0.001"
                  value={form.withholdingPercent}
                  onChange={event => update('withholdingPercent', event.target.value)}
                  disabled={!main || saving}
                  required
                />
                <p className="helper">{tr('Tax withheld from each certificate and paid over on the contractor’s behalf.')}</p>
              </div>

              <div className="full toolbar-row">
                <span className="toolbar-note">
                  {dirty
                    ? tr('Unsaved changes.')
                    : terms?.updatedAt
                      ? `${tr('Last changed')} ${when(terms.updatedAt) || ''}`
                      : tr('These are the values every certificate is currently valued from.')}
                </span>
                {dirty && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setForm(formFromTerms(terms))}
                    disabled={saving}
                  >
                    {tr('Discard changes')}
                  </button>
                )}
                <button
                  type="submit"
                  className="btn btn-primary"
                  style={{ marginLeft: 'auto' }}
                  disabled={!main || saving || !dirty}
                >
                  <Icon name="save" size={12} /> {saving ? tr('Saving…') : tr('Save terms')}
                </button>
              </div>
            </form>
          </div>
        </section>
      )}

      {main && (
        <section className="panel">
          <div className="panel-head">
            <div className="panel-head-copy">
              <h3>{tr('As it stands')}</h3>
              <p>
                {tr('A certificate freezes these percentages onto its own header when it is drafted, so editing them here cannot change one already issued.')}
              </p>
            </div>
          </div>
          <div className="panel-body flush">
            <div className="table-wrap">
              <table className="data-table">
                <tbody>
                  <tr>
                    <td>{tr('Retention')}</td>
                    <td className="num strong">
                      {percentText(terms.retentionPercent)}
                      {terms.retentionCapAmount !== null && (
                        <span className="muted"> {tr('capped at')} {money(terms.retentionCapAmount)}</span>
                      )}
                    </td>
                  </tr>
                  <tr>
                    <td>{tr('Advance')}</td>
                    <td className="num">
                      {money(terms.advanceAmount)} {terms.currency}
                      <span className="muted"> · {tr('recovered at')} {percentText(terms.advanceRecoveryPercent)} {tr('per certificate')}</span>
                    </td>
                  </tr>
                  <tr>
                    <td>{tr('VAT')}</td>
                    <td className="num">
                      {percentText(terms.vatPercent)}
                      <span className="muted">
                        {' '}· {terms.vatOnGross ? tr('on the gross value') : tr('on the gross value less retention')}
                      </span>
                    </td>
                  </tr>
                  <tr>
                    <td>{tr('Withholding')}</td>
                    <td className="num">{percentText(terms.withholdingPercent)}</td>
                  </tr>
                  <tr>
                    <td className="muted">{tr('Contract sum (from the BOQ)')}</td>
                    <td className="num muted">{money(terms.contractSum)} {terms.currency}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
