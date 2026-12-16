import React, { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import Icon from '../ui/Icon';
import { tr } from '../i18n/ui';

const API_URL = process.env.REACT_APP_API_URL || '';

/**
 * API webhooks — the screen behind the enterprise `api_webhooks` feature word.
 *
 * Two rules the screen keeps visible:
 *  - the signing secret is shown once, when it is made, and never again;
 *  - every attempt is listed with its answer, so a receiver that refuses is not a mystery.
 */
export default function WebhooksScreen({ token }) {
  const [endpoints, setEndpoints] = useState([]);
  const [events, setEvents] = useState([]);
  const [maxEndpoints, setMaxEndpoints] = useState(10);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const [url, setUrl] = useState('');
  const [description, setDescription] = useState('');
  const [chosenEvents, setChosenEvents] = useState([]);
  const [newSecret, setNewSecret] = useState('');
  const [openId, setOpenId] = useState(null);
  const [deliveries, setDeliveries] = useState([]);
  const [testResult, setTestResult] = useState('');

  // The role comes from the account, not from a prop, because this screen is opened from the
  // sidebar and no other screen passes it down.
  const [role, setRole] = useState('');
  const isAdmin = role === 'admin';
  const auth = { headers: { Authorization: `Bearer ${token}` } };

  useEffect(() => {
    let cancelled = false;
    if (!token) return () => { cancelled = true; };
    axios.get(`${API_URL}/auth/me`, { headers: { Authorization: `Bearer ${token}` } })
      .then(response => { if (!cancelled) setRole(response.data?.role || ''); })
      .catch(() => { if (!cancelled) setRole(''); });
    return () => { cancelled = true; };
  }, [token]);

  const load = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    try {
      const response = await axios.get(`${API_URL}/api/webhooks`, { headers: { Authorization: `Bearer ${token}` } });
      setEndpoints(response.data.endpoints || []);
      setEvents(response.data.events || []);
      setMaxEndpoints(response.data.maxEndpoints || 10);
      setError('');
    } catch (err) {
      setError(err.response?.data?.error || tr('The webhook list could not be read.'));
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => { load(); }, [load]);

  const toggleEvent = (name) => {
    setChosenEvents(current => current.includes(name) ? current.filter(item => item !== name) : [...current, name]);
  };

  const create = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    setNewSecret('');
    try {
      const response = await axios.post(`${API_URL}/api/webhooks`, {
        url,
        description,
        events: chosenEvents
      }, auth);
      setNewSecret(response.data.secret || '');
      setUrl('');
      setDescription('');
      setChosenEvents([]);
      setNotice(tr('Endpoint added. Copy the signing secret now: it will not be shown again.'));
      await load();
    } catch (err) {
      setError(err.response?.data?.error || tr('The endpoint could not be added.'));
    } finally {
      setBusy(false);
    }
  };

  const toggleActive = async (endpoint) => {
    setError('');
    try {
      await axios.patch(`${API_URL}/api/webhooks/${endpoint.id}`, { active: !endpoint.active }, auth);
      await load();
    } catch (err) {
      setError(err.response?.data?.error || tr('The endpoint could not be changed.'));
    }
  };

  const rotate = async (endpoint) => {
    setError('');
    setNotice('');
    setNewSecret('');
    try {
      const response = await axios.post(`${API_URL}/api/webhooks/${endpoint.id}/rotate`, {}, auth);
      setNewSecret(response.data.secret || '');
      setNotice(tr('A new secret was made. The old one stops working immediately.'));
      await load();
    } catch (err) {
      setError(err.response?.data?.error || tr('The secret could not be changed.'));
    }
  };

  const remove = async (endpoint) => {
    if (!window.confirm(tr('Remove this endpoint? Its delivery history is removed with it.'))) return;
    setError('');
    try {
      await axios.delete(`${API_URL}/api/webhooks/${endpoint.id}`, auth);
      await load();
    } catch (err) {
      setError(err.response?.data?.error || tr('The endpoint could not be removed.'));
    }
  };

  const sendTest = async (endpoint) => {
    setError('');
    setTestResult(tr('Sending…'));
    try {
      const response = await axios.post(`${API_URL}/api/webhooks/${endpoint.id}/test`, {}, auth);
      setTestResult(response.data.status === 'delivered'
        ? tr('Delivered') + ' (HTTP ' + response.data.responseCode + ').'
        : tr('Failed') + ': ' + (response.data.error || ('HTTP ' + response.data.responseCode)) + '.');
      await load();
      if (openId === endpoint.id) await openDeliveries(endpoint);
    } catch (err) {
      setTestResult(err.response?.data?.error || tr('The test could not be sent.'));
    }
  };

  const openDeliveries = async (endpoint) => {
    if (openId === endpoint.id) { setOpenId(null); return; }
    setOpenId(endpoint.id);
    setDeliveries([]);
    try {
      const response = await axios.get(`${API_URL}/api/webhooks/${endpoint.id}/deliveries`, auth);
      setDeliveries(response.data.deliveries || []);
    } catch (err) {
      setError(err.response?.data?.error || tr('The delivery history could not be read.'));
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div className="page-head-copy">
          <div className="eyebrow">{tr('Assurance')}</div>
          <h1 className="page-title">{tr('API Webhooks')}</h1>
          <p className="page-sub">{tr('Send a signed message to your own system when a take-off is imported or a payment risk is saved.')}</p>
        </div>
      </div>

      {error && <div className="section-note" style={{ color: 'var(--danger)', background: 'var(--danger-soft)', borderColor: '#ecc9c4' }}><Icon name="alert" size={13} /> {error}</div>}
      {notice && <div className="section-note"><Icon name="shield" size={13} /> {notice}</div>}
      {newSecret && (
        <div className="section-note" style={{ alignItems: 'flex-start' }}>
          <Icon name="key" size={13} />
          <div>
            <div className="strong">{tr('Signing secret')}</div>
            <code style={{ display: 'block', marginTop: 4, wordBreak: 'break-all', fontSize: 12 }}>{newSecret}</code>
            <div className="muted" style={{ marginTop: 4 }}>
              {tr('Put this in your receiver. Each request carries X-SiteTracker-Signature: t=<time>,v1=<hmac sha256 of time.body>.')}
            </div>
          </div>
        </div>
      )}

      <div className="screen-grid">
        <form onSubmit={create} className="panel">
          <div className="panel-head">
            <div className="panel-head-copy">
              <h3>{tr('Add an endpoint')}</h3>
              <p>{tr('A full https:// address. Plain http:// is accepted only for localhost.')}</p>
            </div>
            <span className="panel-eyebrow">{tr('Admin')}</span>
          </div>
          <div className="panel-body">
            <div className="field">
              <label htmlFor="webhook-url">{tr('Endpoint URL')}</label>
              <input id="webhook-url" className="input" type="url" placeholder="https://example.com/hooks/sitetracker" value={url} onChange={e => setUrl(e.target.value)} disabled={!isAdmin} />
            </div>
            <div className="field">
              <label htmlFor="webhook-description">{tr('Label (optional)')}</label>
              <input id="webhook-description" className="input" type="text" placeholder={tr('Finance system')} value={description} onChange={e => setDescription(e.target.value)} disabled={!isAdmin} />
            </div>
            <div className="field">
              <span className="label">{tr('Events')}</span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {events.map(item => (
                  <label key={item.name} className="checkline" style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12 }}>
                    <input type="checkbox" checked={chosenEvents.includes(item.name)} onChange={() => toggleEvent(item.name)} disabled={!isAdmin} />
                    {tr(item.label)}
                  </label>
                ))}
              </div>
              <p className="helper">{tr('Leave every box clear to receive all events.')}</p>
            </div>
            <div className="form-actions">
              <button type="submit" className="btn btn-primary" disabled={busy || !isAdmin}>
                <Icon name="plus" size={13} /> {busy ? tr('Saving…') : tr('Add endpoint')}
              </button>
              {!isAdmin && <span className="toolbar-note">{tr('Only an administrator can change webhooks.')}</span>}
            </div>
          </div>
        </form>

        <section className="panel">
          <div className="panel-head">
            <div className="panel-head-copy">
              <h3>{tr('Registered endpoints')}</h3>
              <p>{endpoints.length} {tr('of')} {maxEndpoints} {tr('used')}</p>
            </div>
            <Icon name="route" size={14} style={{ color: 'var(--copper)' }} />
          </div>
          <div className="panel-body flush">
            {loading && <p className="helper" style={{ padding: 14 }}>{tr('Reading…')}</p>}
            {!loading && endpoints.length === 0 && <p className="helper" style={{ padding: 14 }}>{tr('No endpoint yet. Add one on the left.')}</p>}
            {endpoints.length > 0 && (
              <div className="table-wrap">
                <table className="data-table">
                  <thead><tr><th>{tr('Address')}</th><th>{tr('Events')}</th><th>{tr('Last answer')}</th><th /></tr></thead>
                  <tbody>
                    {endpoints.map(endpoint => (
                      <tr key={endpoint.id}>
                        <td>
                          <div className="strong" style={{ wordBreak: 'break-all' }}>{endpoint.url}</div>
                          <div className="muted">{endpoint.description || '—'} · {endpoint.secretHint}</div>
                        </td>
                        <td>{endpoint.events.length === 0 ? tr('All') : endpoint.events.join(', ')}</td>
                        <td>{endpoint.lastStatus === null ? tr('Never sent') : 'HTTP ' + endpoint.lastStatus}</td>
                        <td>
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            <button type="button" className="btn btn-sm" onClick={() => sendTest(endpoint)} disabled={!isAdmin}>{tr('Send test')}</button>
                            <button type="button" className="btn btn-sm" onClick={() => openDeliveries(endpoint)}>{tr('History')}</button>
                            <button type="button" className="btn btn-sm" onClick={() => toggleActive(endpoint)} disabled={!isAdmin}>{endpoint.active ? tr('Pause') : tr('Resume')}</button>
                            <button type="button" className="btn btn-sm" onClick={() => rotate(endpoint)} disabled={!isAdmin}>{tr('New secret')}</button>
                            <button type="button" className="btn btn-sm" onClick={() => remove(endpoint)} disabled={!isAdmin}>{tr('Remove')}</button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {testResult && <p className="helper" style={{ padding: '0 14px 12px' }}>{testResult}</p>}
          </div>
        </section>
      </div>

      {openId && (
        <section className="panel">
          <div className="panel-head">
            <div className="panel-head-copy"><h3>{tr('Delivery history')}</h3><p>{tr('The last 20 attempts for this endpoint.')}</p></div>
            <button type="button" className="btn btn-sm" onClick={() => setOpenId(null)}>{tr('Close')}</button>
          </div>
          <div className="panel-body flush">
            {deliveries.length === 0 && <p className="helper" style={{ padding: 14 }}>{tr('Nothing sent yet.')}</p>}
            {deliveries.length > 0 && (
              <div className="table-wrap">
                <table className="data-table">
                  <thead><tr><th>{tr('Time')}</th><th>{tr('Event')}</th><th>{tr('Result')}</th><th>{tr('Tries')}</th><th>{tr('Detail')}</th></tr></thead>
                  <tbody>
                    {deliveries.map(row => (
                      <tr key={row.id}>
                        <td>{new Date(row.createdAt).toLocaleString()}</td>
                        <td>{row.event}</td>
                        <td style={{ color: row.status === 'delivered' ? 'var(--signal-strong)' : 'var(--danger)' }}>
                          {tr(row.status === 'delivered' ? 'Status delivered' : row.status === 'failed' ? 'Status failed' : row.status)}
                        </td>
                        <td>{row.attempts}</td>
                        <td className="muted" style={{ maxWidth: 360, wordBreak: 'break-word' }}>{row.error || row.responseBody || (row.responseCode ? 'HTTP ' + row.responseCode : '—')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
