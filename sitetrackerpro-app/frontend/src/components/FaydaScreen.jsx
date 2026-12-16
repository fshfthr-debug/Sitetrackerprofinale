import React, { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import Icon from '../ui/Icon';
import { tr } from '../i18n/ui';

const API_URL = process.env.REACT_APP_API_URL || '';

const ROLE_LABEL = {
  owner: 'Owner',
  supervisor: 'Supervisor',
  worker: 'Worker',
  supplier: 'Supplier',
  consultant: 'Consultant'
};

// Ethiopia issues two Fayda numbers for a person. FIN is 12 digits and comes by SMS after
// registration; FAN is the 16-digit alias number banks ask for when linking an account.
const ID_TYPES = {
  FIN: { label: 'FIN (12 digits)', digits: 12, example: '123456789012' },
  FAN: { label: 'FAN (16 digits)', digits: 16, example: '1234567890123456' }
};

// The badge word comes from a translation, not from the raw value. Separate keys from the
// table heading "Recorded", which is a date column and reads differently in the other languages.
const STATUS_KEY = {
  recorded: 'Status recorded',
  verified: 'Status verified',
  failed: 'Status failed'
};

const TONE = {
  verified: { background: 'var(--signal-soft)', color: 'var(--signal-strong)' },
  recorded: { background: 'var(--copper-soft)', color: 'var(--copper-strong)' },
  failed: { background: 'var(--danger-soft)', color: 'var(--danger)' }
};

/**
 * Fayda sign-off — the screen behind the enterprise `fayda_signoff` feature word.
 *
 * It records that a person or firm on this project was checked against Fayda, with the reference
 * the check returned. The ID number itself is sent once and hashed; only the last two digits stay
 * readable. When no provider is connected the row says "recorded", never "verified", so the screen
 * cannot claim a check that did not happen.
 */
export default function FaydaScreen({ token, activeProject, setCurrentScreen }) {
  const [signoffs, setSignoffs] = useState([]);
  const [providerConnected, setProviderConnected] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const [subjectName, setSubjectName] = useState('');
  const [subjectRole, setSubjectRole] = useState('worker');
  const [reference, setReference] = useState('');
  const [idType, setIdType] = useState('FIN');
  const [idNumber, setIdNumber] = useState('');
  const [note, setNote] = useState('');

  const projectId = activeProject?.id || '';
  const auth = { headers: { Authorization: `Bearer ${token}` } };

  const load = useCallback(async () => {
    if (!token || !projectId) { setSignoffs([]); return; }
    setLoading(true);
    try {
      const response = await axios.get(`${API_URL}/api/fayda/${projectId}`, { headers: { Authorization: `Bearer ${token}` } });
      setSignoffs(response.data.signoffs || []);
      setProviderConnected(Boolean(response.data.providerConnected));
      setError('');
    } catch (err) {
      setError(err.response?.data?.error || tr('The sign-off list could not be read.'));
    } finally {
      setLoading(false);
    }
  }, [token, projectId]);

  useEffect(() => { load(); }, [load]);

  const record = async (event) => {
    event.preventDefault();
    if (!projectId) { setError(tr('Choose a project in the top bar first.')); return; }
    const cleanId = String(idNumber || '').replace(/[\s-]/g, '');
    const shape = ID_TYPES[idType] || ID_TYPES.FIN;
    if (cleanId && !/^\d+$/.test(cleanId)) {
      setError(tr('The Fayda number must be digits only.'));
      return;
    }
    if (cleanId && cleanId.length !== shape.digits) {
      setError(idType === 'FAN'
        ? tr('A FAN number has 16 digits, example 1234567890123456.')
        : tr('A FIN number has 12 digits, example 123456789012.'));
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const response = await axios.post(`${API_URL}/api/fayda/${projectId}`, {
        subjectName,
        subjectRole,
        reference,
        idType,
        idNumber: cleanId,
        note
      }, auth);
      const status = response.data.signoff?.status;
      setNotice(status === 'verified'
        ? tr('Verified with the Fayda provider.')
        : status === 'failed'
          ? tr('The provider did not confirm this reference. The row is kept as failed.')
          : tr('Recorded. No provider is connected, so this is a record, not a machine check.'));
      setSubjectName('');
      setReference('');
      setIdNumber('');
      setNote('');
      setIdType('FIN');
      await load();
    } catch (err) {
      setError(err.response?.data?.error || tr('The sign-off could not be saved.'));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (row) => {
    if (!window.confirm(tr('Remove this sign-off record?'))) return;
    try {
      await axios.delete(`${API_URL}/api/fayda/signoff/${row.id}`, auth);
      await load();
    } catch (err) {
      setError(err.response?.data?.error || tr('The record could not be removed.'));
    }
  };

  if (!projectId) {
    return (
      <div className="page fayda-screen">
        <div className="page-head">
          <div className="page-head-copy">
            <div className="eyebrow">{tr('Assurance')}</div>
            <h1 className="page-title">{tr('Fayda Sign-Off')}</h1>
          </div>
        </div>
        <div className="section-note">
          <Icon name="alert" size={13} /> {tr('Choose a project in the top bar first.')}
          {setCurrentScreen && (
            <button className="btn btn-sm" style={{ marginLeft: 10 }} onClick={() => setCurrentScreen('projects')}>
              {tr('Open projects')}
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="page">
      <div className="page-head">
        <div className="page-head-copy">
          <div className="eyebrow">{tr('Assurance')}</div>
          <h1 className="page-title">{tr('Fayda Sign-Off')}</h1>
          <p className="page-sub">{tr('Keep a signed-off list of the people and firms whose identity was checked against Fayda.')}</p>
        </div>
        <div className="page-actions">
          <div className="gis-project is-readonly">
            <Icon name="shield" size={13} />
            <label>{tr('Project')}</label>
            <strong>{activeProject?.name || tr('No project')}</strong>
          </div>
        </div>
      </div>

      {!providerConnected && (
        <div className="section-note">
          <Icon name="alert" size={13} /> {tr('No Fayda provider is connected. A row is stored as recorded, not machine-checked. Ask your administrator to set FAYDA_VERIFY_URL and FAYDA_API_KEY.')}
        </div>
      )}
      {error && <div className="section-note" style={{ color: 'var(--danger)', background: 'var(--danger-soft)', borderColor: '#ecc9c4' }}><Icon name="alert" size={13} /> {error}</div>}
      {notice && <div className="section-note"><Icon name="shield" size={13} /> {notice}</div>}

      <div className="screen-grid">
        <form onSubmit={record} className="panel">
          <div className="panel-head">
            <div className="panel-head-copy">
              <h3>{tr('Record a sign-off')}</h3>
              <p>{tr('The ID number is hashed on arrival. Only its last two digits stay readable.')}</p>
            </div>
            <span className="panel-eyebrow">{tr('Check')}</span>
          </div>
          <div className="panel-body">
            <div className="field">
              <label htmlFor="fayda-name">{tr('Full name')}</label>
              <input id="fayda-name" className="input" type="text" value={subjectName} onChange={e => setSubjectName(e.target.value)} />
            </div>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="fayda-role">{tr('Role on site')}</label>
                <select id="fayda-role" className="input" value={subjectRole} onChange={e => setSubjectRole(e.target.value)}>
                  {Object.keys(ROLE_LABEL).map(role => <option key={role} value={role}>{tr(ROLE_LABEL[role])}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="fayda-reference">{tr('Fayda reference')}</label>
                <input id="fayda-reference" className="input" type="text" value={reference} onChange={e => setReference(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="fayda-idtype">{tr('Number type')}</label>
                <select id="fayda-idtype" className="input" value={idType} onChange={e => setIdType(e.target.value)}>
                  {Object.keys(ID_TYPES).map(key => <option key={key} value={key}>{tr(ID_TYPES[key].label)}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="fayda-id">{tr('ID number (only hashed)')}</label>
                <input
                  id="fayda-id"
                  className="input"
                  type="text"
                  inputMode="numeric"
                  value={idNumber}
                  placeholder={(ID_TYPES[idType] || ID_TYPES.FIN).example}
                  onChange={e => setIdNumber(e.target.value)}
                  autoComplete="off"
                />
                <p className="helper" style={{ margin: '4px 0 10px', fontSize: 12 }}>
                  {tr(ID_TYPES[idType] && ID_TYPES[idType].digits === 16
                    ? 'FAN example: 1234567890123456'
                    : 'FIN example: 123456789012')}
                </p>
              </div>
            </div>
            <div className="field">
              <label htmlFor="fayda-note">{tr('Note (optional)')}</label>
              <input id="fayda-note" className="input" type="text" value={note} onChange={e => setNote(e.target.value)} />
            </div>
            <div className="form-actions">
              <button type="submit" className="btn btn-primary" disabled={busy}>
                <Icon name="shield" size={13} /> {busy ? tr('Saving…') : tr('Record sign-off')}
              </button>
            </div>
          </div>
        </form>

        <section className="panel">
          <div className="panel-head">
            <div className="panel-head-copy">
              <h3>{tr('Signed off')}</h3>
              <p>{signoffs.length} {tr('record(s) on this project')}</p>
            </div>
            <Icon name="team" size={14} style={{ color: 'var(--copper)' }} />
          </div>
          <div className="panel-body flush">
            {loading && <p className="helper" style={{ padding: 14 }}>{tr('Reading…')}</p>}
            {!loading && signoffs.length === 0 && <p className="helper" style={{ padding: 14 }}>{tr('No sign-off yet.')}</p>}
            {signoffs.length > 0 && (
              <div className="table-wrap">
                <table className="data-table">
                  <thead><tr><th>{tr('Person')}</th><th>{tr('Reference')}</th><th>{tr('Status')}</th><th>{tr('Recorded')}</th><th /></tr></thead>
                  <tbody>
                    {signoffs.map(row => (
                      <tr key={row.id}>
                        <td>
                          <div className="strong">{row.subjectName}</div>
                          <div className="muted">{tr(ROLE_LABEL[row.subjectRole] || row.subjectRole)}{row.idEnding ? ' · ' + (row.idType || 'FIN') + ' …' + row.idEnding : ''}</div>
                        </td>
                        <td style={{ wordBreak: 'break-all' }}>{row.reference}</td>
                        <td>
                          <span className="fraud-banner" style={{ ...TONE[row.status], padding: '2px 9px', borderRadius: 999, fontSize: 10, fontWeight: 700, letterSpacing: '0.06em' }}>
                            {tr(STATUS_KEY[row.status] || row.status).toUpperCase()}
                          </span>
                        </td>
                        <td>{new Date(row.createdAt).toLocaleDateString()}<div className="muted">{row.recordedByName || '—'}</div></td>
                        <td><button type="button" className="btn btn-sm" onClick={() => remove(row)}>{tr('Remove')}</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
