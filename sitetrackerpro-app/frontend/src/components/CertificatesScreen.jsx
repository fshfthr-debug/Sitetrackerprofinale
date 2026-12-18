import React, { useCallback, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import Icon from '../ui/Icon';
import FullScreenButton from '../ui/FullScreenButton';
import { tr } from '../i18n/ui';
import IpcPrintView from './IpcPrintView';
import './CertificatesScreen.css';

const API_URL = process.env.REACT_APP_API_URL || '';

const pad = value => String(value).padStart(2, '0');
const isoDate = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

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

const KIND_LABEL = { interim: 'Interim', final: 'Final', retention_release: 'Retention release' };
const STATUS_LABEL = {
  draft: 'Draft',
  submitted: 'Submitted',
  approved: 'Approved',
  rejected: 'Rejected',
  paid: 'Paid'
};
const MOVE_NOTICE = {
  submit: 'submitted for approval',
  approve: 'approved',
  reject: 'rejected',
  pay: 'marked as paid'
};
const STATUS_COLOR = {
  draft: 'var(--ink-3)',
  submitted: 'var(--copper)',
  approved: 'var(--signal)',
  rejected: 'var(--danger)',
  paid: 'var(--signal)'
};

/**
 * Payment certificates.
 *
 * A certificate is not a calculation the screen performs: the server values the measurements that
 * no certificate has claimed yet inside the period, freezes the terms onto the header and stores
 * the totals. This screen drafts one, shows what the contract did to the measured value, and lets
 * a draft be recalculated after more is measured. Once a certificate leaves draft it is history,
 * so the button that would change it is disabled rather than hidden.
 */
export default function CertificatesScreen({ token, activeProject, setCurrentScreen }) {
  const projectId = activeProject?.id || '';

  const [certificates, setCertificates] = useState([]);
  const [register, setRegister] = useState(null);
  const [contractTerms, setContractTerms] = useState(null);
  const [faydaSignoffs, setFaydaSignoffs] = useState([]);
  const [detail, setDetail] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [printOpen, setPrintOpen] = useState(false);
  const [printData, setPrintData] = useState(null);
  const [printingId, setPrintingId] = useState(null);
  const [form, setForm] = useState(() => ({ kind: 'interim', ...monthBounds() }));
  const [loading, setLoading] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [recalculating, setRecalculating] = useState(false);
  // The step in flight ('submit', 'approve', 'reject', 'pay'), so one button acts at a time.
  const [moving, setMoving] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    if (!projectId || !token) {
      setCertificates([]);
      setRegister(null);
      setContractTerms(null);
      setFaydaSignoffs([]);
      setDetail(null);
      return;
    }
    setLoading(true);
    try {
      const headers = { Authorization: `Bearer ${token}` };
      const [listResponse, registerResponse, termsResponse, faydaResponse] = await Promise.all([
        axios.get(`${API_URL}/api/projects/${projectId}/certificates`, { headers }),
        // Only used for the "what will this period pick up" hint; the screen still works without it.
        axios.get(`${API_URL}/api/projects/${projectId}/measurements`, { headers }).catch(() => null),
        // Contract sum and advance for the payment tracker; optional, so a missing terms row
        // never blocks the certificate list.
        axios.get(`${API_URL}/api/projects/${projectId}/contract-terms`, { headers }).catch(() => null),
        // Fayda sign-offs fill the signature blocks on the official packet; optional too.
        axios.get(`${API_URL}/api/fayda/${projectId}`, { headers }).catch(() => null)
      ]);
      setCertificates(Array.isArray(listResponse.data) ? listResponse.data : []);
      setRegister(registerResponse ? registerResponse.data : null);
      setContractTerms(termsResponse ? termsResponse.data : null);
      setFaydaSignoffs(faydaResponse?.data?.signoffs || []);
      setError('');
    } catch (err) {
      setCertificates([]);
      setRegister(null);
      setError(err.response?.data?.error || tr('The certificates could not be read. Try again in a moment.'));
    } finally {
      setLoading(false);
    }
  }, [projectId, token]);

  useEffect(() => { load(); }, [load]);

  // The newest certificate is the one an operator usually wants to see.
  useEffect(() => {
    if (certificates.length === 0) {
      setSelectedId(null);
      return;
    }
    setSelectedId(current => (current && certificates.some(cert => cert.id === current)
      ? current
      : certificates[0].id));
  }, [certificates]);

  const loadDetail = useCallback(async (certificateId) => {
    if (!projectId || !certificateId) {
      setDetail(null);
      return;
    }
    setLoadingDetail(true);
    try {
      const response = await axios.get(
        `${API_URL}/api/projects/${projectId}/certificates/${certificateId}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      setDetail(response.data);
      setError('');
    } catch (err) {
      setDetail(null);
      setError(err.response?.data?.error || tr('That certificate could not be read.'));
    } finally {
      setLoadingDetail(false);
    }
  }, [projectId, token]);

  useEffect(() => { loadDetail(selectedId); }, [loadDetail, selectedId]);

  const pending = useMemo(() => {
    const rows = register?.items || [];
    if (!form.periodStart || !form.periodEnd) return [];
    return rows.filter(row => row.certificateId === null &&
      row.periodEnd >= form.periodStart &&
      row.periodEnd <= form.periodEnd);
  }, [register, form.periodStart, form.periodEnd]);

  const draft = async (event) => {
    event.preventDefault();
    if (!projectId || drafting) return;
    setDrafting(true);
    setError('');
    setNotice('');
    try {
      const response = await axios.post(`${API_URL}/api/projects/${projectId}/certificates`, {
        periodStart: form.periodStart,
        periodEnd: form.periodEnd,
        kind: form.kind
      }, { headers: { Authorization: `Bearer ${token}` } });

      const created = response.data.certificate;
      setDetail({ ...response.data, reconciliation: response.data.reconciliation || null });
      setSelectedId(created.id);
      setNotice(
        `${tr('Certificate')} ${created.certificateNo} ${tr('drafted for')} ` +
        `${shortDate(created.periodStart)} → ${shortDate(created.periodEnd)} · ` +
        `${tr('net payable')} ${amount(created.netPayable)} ETB`
      );
      await load();
    } catch (err) {
      setError(err.response?.data?.error || tr('The certificate could not be drafted.'));
    } finally {
      setDrafting(false);
    }
  };

  const recalculate = async () => {
    if (!projectId || !selectedId || recalculating) return;
    setRecalculating(true);
    setError('');
    setNotice('');
    try {
      const response = await axios.post(
        `${API_URL}/api/projects/${projectId}/certificates/${selectedId}/recalculate`,
        {}, { headers: { Authorization: `Bearer ${token}` } }
      );
      setDetail(response.data);
      setNotice(
        `${tr('Certificate')} ${response.data.certificate.certificateNo} ${tr('recalculated')} · ` +
        `${tr('net payable')} ${amount(response.data.certificate.netPayable)} ETB`
      );
      await load();
    } catch (err) {
      setError(err.response?.data?.error || tr('The draft could not be recalculated.'));
    } finally {
      setRecalculating(false);
    }
  };

  // One handler for the four status steps: the server decides whether the certificate is in a
  // state to take the step, and its message is shown as-is when it is not.
  const move = async (step, reason) => {
    if (!projectId || !selectedId || moving) return;
    setMoving(step);
    setError('');
    setNotice('');
    try {
      const response = await axios.post(
        `${API_URL}/api/projects/${projectId}/certificates/${selectedId}/${step}`,
        { reason },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      setDetail(response.data);
      setNotice(
        `${tr('Certificate')} ${response.data.certificate.certificateNo} ${tr(MOVE_NOTICE[step])} · ` +
        `${tr('net payable')} ${amount(response.data.certificate.netPayable)} ETB`
      );
      setRejecting(false);
      setRejectReason('');
      await load();
    } catch (err) {
      setError(err.response?.data?.error || tr('That step could not be completed.'));
    } finally {
      setMoving('');
    }
  };

  const certificate = detail?.certificate || null;
  const lines = detail?.lines || [];
  const warnings = detail?.warnings || [];
  const reconciliation = detail?.reconciliation || null;
  const draftSelected = certificate && certificate.status === 'draft';

  // The cumulative payment tracker. Only approved or paid certificates are certified;
  // approved-but-unpaid certificates make up the unpaid balance.
  const tracker = useMemo(() => {
    const sum = (list, field) => Math.round(list.reduce((total, cert) =>
      total + (Number(cert[field]) || 0), 0) * 100) / 100;
    const certified = certificates.filter(cert => cert.status === 'approved' || cert.status === 'paid');
    const paid = certificates.filter(cert => cert.status === 'paid');
    const unpaid = certificates.filter(cert => cert.status === 'approved');
    const selected = certificates.find(cert => cert.id === selectedId) || certificates[0] || null;
    const cumulativeCertified = sum(certified, 'grossAmount');
    const previousCertified = certified.some(cert => cert.id === selected?.id)
      ? Math.round((cumulativeCertified - (Number(selected.grossAmount) || 0)) * 100) / 100
      : cumulativeCertified;
    const advanceAmount = Number(contractTerms?.advanceAmount) || 0;
    const advanceRecovered = sum(certified, 'advanceRecovered');
    return {
      contractSum: Number(contractTerms?.contractSum) || 0,
      previousCertified,
      currentNet: selected ? Number(selected.netPayable) || 0 : 0,
      currentNo: selected ? selected.certificateNo : null,
      cumulativeCertified,
      retentionHeld: sum(certified, 'retentionAmount'),
      advanceRemaining: Math.max(0, Math.round((advanceAmount - advanceRecovered) * 100) / 100),
      totalPaid: sum(paid, 'netPayable'),
      unpaidBalance: sum(unpaid, 'netPayable'),
      paidCount: paid.length,
      unpaidCount: unpaid.length,
      hasTerms: Boolean(contractTerms)
    };
  }, [certificates, selectedId, contractTerms]);

  const openPrint = async (certificateId) => {
    if (!projectId || !certificateId || printingId) return;
    setError('');
    // The selected certificate is already loaded, so it prints without another request.
    if (detail?.certificate?.id === certificateId) {
      setPrintData(detail);
      setPrintOpen(true);
      return;
    }
    setPrintingId(certificateId);
    try {
      const response = await axios.get(
        `${API_URL}/api/projects/${projectId}/certificates/${certificateId}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      setPrintData(response.data);
      setPrintOpen(true);
    } catch (err) {
      setError(err.response?.data?.error || tr('That certificate could not be prepared for printing.'));
    } finally {
      setPrintingId(null);
    }
  };

  const moneyRows = certificate ? [
    { key: 'gross', label: tr('Gross value of work'), value: certificate.grossAmount, strong: true },
    {
      key: 'retention',
      label: `${tr('Less retention')} ${Number(certificate.retentionPercent)}%` +
        (certificate.retentionCapAmount !== null ? ` (${tr('capped at')} ${amount(certificate.retentionCapAmount)})` : ''),
      value: -certificate.retentionAmount
    },
    ...(certificate.advanceRecovered > 0 || certificate.advanceRecoveryPercent > 0 ? [{
      key: 'advance',
      label: `${tr('Less advance recovery')} ${Number(certificate.advanceRecoveryPercent)}%`,
      value: -certificate.advanceRecovered
    }] : []),
    { key: 'vat', label: `${tr('Add VAT')} ${Number(certificate.vatPercent)}%`, value: certificate.vatAmount },
    {
      key: 'withholding',
      label: `${tr('Less withholding')} ${Number(certificate.withholdingPercent)}%`,
      value: -certificate.withholdingAmount
    },
    ...(certificate.otherDeductions > 0 ? [{
      key: 'other',
      label: tr('Less other deductions'),
      value: -certificate.otherDeductions
    }] : [])
  ] : [];

  return (
    <div className="page">
      <div className="page-head">
        <div className="page-head-copy">
          <div className="eyebrow">{tr('Commercial · payment')}</div>
          <h1 className="page-title">{tr('Payment Certificates')}</h1>
          <p className="page-sub">
            {tr('A certificate values the quantities measured in a period at their contract rates, then applies retention, advance recovery, VAT and withholding to reach the amount payable.')}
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
          <FullScreenButton className="btn btn-sm" />
        </div>
      </div>

      {!projectId && (
        <div className="section-note">
          <Icon name="alert" size={13} /> {tr('No project is active. Choose one from the project list in the top bar — certificates are valued from that project’s measurements.')}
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

      <section className="panel">
        <div className="panel-head">
          <div className="panel-head-copy">
            <h3>{tr('Draft a certificate')}</h3>
            <p>
              {tr('Every measurement recorded in the period that is not yet on a certificate is valued at its line’s rate. A draft can be recalculated; once submitted it is fixed.')}
            </p>
          </div>
        </div>
        <div className="panel-body">
          <form className="form-grid three" onSubmit={draft}>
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
              <label>{tr('Kind')}</label>
              <select
                className="input"
                value={form.kind}
                onChange={event => setForm(current => ({ ...current, kind: event.target.value }))}
              >
                <option value="interim">{tr('Interim')}</option>
                <option value="final">{tr('Final')}</option>
                <option value="retention_release">{tr('Retention release')}</option>
              </select>
            </div>
            <div className="full toolbar-row">
              <span className="toolbar-note">
                {pending.length === 0
                  ? tr('Nothing measured in this period is waiting to be certified — a draft now would value 0.00.')
                  : `${pending.length} ${tr(pending.length === 1 ? 'measurement is' : 'measurements are')} waiting in this period`}
              </span>
              <button
                type="submit"
                className="btn btn-primary"
                style={{ marginLeft: 'auto' }}
                disabled={!projectId || drafting}
              >
                <Icon name="receipt" size={12} /> {drafting ? tr('Drafting…') : tr('Draft certificate')}
              </button>
            </div>
          </form>
        </div>
      </section>

      {projectId && (
        <section className="panel ipc-summary" aria-label={tr('Cumulative IPC payment tracker')}>
          <div className="panel-head">
            <div className="panel-head-copy">
              <h3>{tr('Cumulative IPC Payment Tracker')}</h3>
              <p>
                {tr('Project-level position in ETB. Only approved or paid certificates count as certified.')}
              </p>
            </div>
            <span className="panel-eyebrow">{certificates.length} {tr('certificates')}</span>
          </div>
          <div className="panel-body">
            <div className="kpi-grid">
              <div className="kpi">
                <div className="kpi-label">{tr('Original Contract Sum')}</div>
                <div className="kpi-value">{amount(tracker.contractSum)} <small>ETB</small></div>
                <div className="kpi-meta">
                  {tracker.hasTerms
                    ? tr('From the priced BOQ and contract terms')
                    : tr('Set contract terms to show the contract sum')}
                </div>
              </div>
              <div className="kpi">
                <div className="kpi-label">{tr('Previous Certified Total')}</div>
                <div className="kpi-value">{amount(tracker.previousCertified)} <small>ETB</small></div>
                <div className="kpi-meta">{tr('Gross certified before the current IPC')}</div>
              </div>
              <div className="kpi">
                <div className="kpi-label">{tr('Current IPC Net Payable')}</div>
                <div className="kpi-value">{amount(tracker.currentNet)} <small>ETB</small></div>
                <div className="kpi-meta">
                  {tracker.currentNo
                    ? `${tr('Certificate')} ${tracker.currentNo}`
                    : tr('No certificate selected')}
                </div>
              </div>
              <div className="kpi">
                <div className="kpi-label">{tr('Cumulative Certified Total')}</div>
                <div className="kpi-value">{amount(tracker.cumulativeCertified)} <small>ETB</small></div>
                <div className="kpi-meta">{tr('Gross value of approved and paid certificates')}</div>
              </div>
              <div className="kpi">
                <div className="kpi-label">{tr('Retention Held to Date')}</div>
                <div className="kpi-value">{amount(tracker.retentionHeld)} <small>ETB</small></div>
                <div className="kpi-meta">{tr('Held back across certified certificates')}</div>
              </div>
              <div className="kpi">
                <div className="kpi-label">{tr('Advance Balance Remaining')}</div>
                <div className="kpi-value">{amount(tracker.advanceRemaining)} <small>ETB</small></div>
                <div className="kpi-meta">
                  {tracker.hasTerms
                    ? `${tr('Recovered so far')} ${amount((Number(contractTerms?.advanceAmount) || 0) - tracker.advanceRemaining)} ETB`
                    : tr('No advance on the contract terms')}
                </div>
              </div>
              <div className="kpi">
                <div className="kpi-label">{tr('Total Paid')}</div>
                <div className="kpi-value">{amount(tracker.totalPaid)} <small>ETB</small></div>
                <div className="kpi-meta">{tracker.paidCount} {tr(tracker.paidCount === 1 ? 'paid certificate' : 'paid certificates')}</div>
              </div>
              <div className="kpi">
                <div className="kpi-label">{tr('Unpaid Balance')}</div>
                <div className="kpi-value">{amount(tracker.unpaidBalance)} <small>ETB</small></div>
                <div className="kpi-meta">{tracker.unpaidCount} {tr(tracker.unpaidCount === 1 ? 'approved, unpaid certificate' : 'approved, unpaid certificates')}</div>
              </div>
            </div>
          </div>
        </section>
      )}

      <section className="panel">
        <div className="panel-head">
          <div className="panel-head-copy">
            <h3>{tr('Certificates')}</h3>
            <p>{tr('Newest first. Select one to read its valuation, or recalculate it while it is still a draft.')}</p>
          </div>
          <span className="panel-eyebrow">{certificates.length} {tr('certificates')}</span>
        </div>
        <div className="panel-body flush">
          {certificates.length === 0 ? (
            <div className="empty bg-contour-pattern" style={{ margin: 14, minHeight: 140 }}>
              <div className="empty-icon"><Icon name="receipt" /></div>
              <h4>{tr('No certificates yet')}</h4>
              <p>{tr('Record measurements on the Measurement register, then draft a certificate for that period above.')}</p>
              {setCurrentScreen && (
                <button className="btn btn-sm" onClick={() => setCurrentScreen('measurements')}>
                  <Icon name="ruler" size={12} /> {tr('Open the measurement register')}
                </button>
              )}
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>{tr('No.')}</th>
                    <th>{tr('Period')}</th>
                    <th>{tr('Kind')}</th>
                    <th>{tr('Status')}</th>
                    <th className="num">{tr('Gross')}</th>
                    <th className="num">{tr('Net payable')}</th>
                    <th className="num">{tr('Cumulative gross')}</th>
                    <th>{tr('Packet')}</th>
                  </tr>
                </thead>
                <tbody>
                  {certificates.map(cert => (
                    <tr
                      key={cert.id}
                      onClick={() => setSelectedId(cert.id)}
                      style={{
                        cursor: 'pointer',
                        background: cert.id === selectedId ? 'var(--surface-2)' : undefined
                      }}
                    >
                      <td className="strong">{cert.certificateNo}</td>
                      <td>
                        {shortDate(cert.periodEnd)}
                        <div className="helper">
                          {shortDate(cert.periodStart)} → {shortDate(cert.periodEnd)}
                        </div>
                      </td>
                      <td className="muted">{tr(KIND_LABEL[cert.kind] || cert.kind)}</td>
                      <td>
                        <span style={{ color: STATUS_COLOR[cert.status] || undefined, fontWeight: 600 }}>
                          {tr(STATUS_LABEL[cert.status] || cert.status)}
                        </span>
                      </td>
                      <td className="num">{amount(cert.grossAmount)}</td>
                      <td className="num strong">{amount(cert.netPayable)}</td>
                      <td className="num muted">{amount(cert.cumulativeGross)}</td>
                      <td className="ipc-row-print" onClick={event => event.stopPropagation()}>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => openPrint(cert.id)}
                          disabled={printingId === cert.id}
                          title={tr('Open the official printable IPC certificate packet')}
                        >
                          <Icon name="print" size={12} />{' '}
                          {printingId === cert.id ? tr('Preparing…') : tr('Print Official IPC')}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {certificate && (
        <section className="panel">
          <div className="panel-head">
            <div className="panel-head-copy">
              <h3>
                {tr('Certificate')} {certificate.certificateNo} · {shortDate(certificate.periodStart)} → {shortDate(certificate.periodEnd)}
              </h3>
              <p>
                {tr(KIND_LABEL[certificate.kind] || certificate.kind)} ·{' '}
                <span style={{ color: STATUS_COLOR[certificate.status] || undefined, fontWeight: 600 }}>
                  {tr(STATUS_LABEL[certificate.status] || certificate.status)}
                </span>
                {certificate.rejectedReason && (
                  <span className="muted"> · {tr('Rejected')}: {certificate.rejectedReason}</span>
                )}
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => openPrint(certificate.id)}
                disabled={printingId === certificate.id}
                title={tr('Open the official printable IPC certificate packet')}
              >
                <Icon name="print" size={12} />{' '}
                {printingId === certificate.id ? tr('Preparing…') : tr('Print Official IPC')}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={recalculate}
                disabled={!draftSelected || recalculating || Boolean(moving)}
                title={draftSelected
                  ? tr('Rebuild the lines from the unclaimed measurements in this period')
                  : tr('Only a draft can be recalculated.')}
              >
                <Icon name="sync" size={12} /> {recalculating ? tr('Recalculating…') : tr('Recalculate draft')}
              </button>

              {certificate.status === 'draft' && (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => move('submit')}
                  disabled={Boolean(moving)}
                  title={tr('Locks the draft and hands it to an approver. It cannot be recalculated after this.')}
                >
                  <Icon name="check" size={12} /> {moving === 'submit' ? tr('Submitting…') : tr('Submit for approval')}
                </button>
              )}

              {certificate.status === 'submitted' && (
                <>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => move('approve')}
                    disabled={Boolean(moving)}
                    title={tr('Approves it as certified work: from here it counts towards retention and the advance balance.')}
                  >
                    <Icon name="checkCircle" size={12} /> {moving === 'approve' ? tr('Approving…') : tr('Approve')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => { setRejecting(current => !current); setRejectReason(''); setError(''); }}
                    disabled={Boolean(moving)}
                    title={tr('Send it back with a reason. Its measurements return to the register.')}
                  >
                    <Icon name="x" size={12} /> {tr('Reject')}
                  </button>
                </>
              )}

              {certificate.status === 'approved' && (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => move('pay')}
                  disabled={Boolean(moving)}
                  title={tr('Records the net payable as received today.')}
                >
                  <Icon name="receipt" size={12} /> {moving === 'pay' ? tr('Recording…') : tr('Mark as paid')}
                </button>
              )}
            </div>
          </div>

          <div className="panel-body">
            {loadingDetail && <div className="helper">{tr('Reading the certificate…')}</div>}

            {rejecting && certificate.status === 'submitted' && (
              <div className="toolbar-row" style={{ marginBottom: 14 }}>
                <input
                  className="input"
                  style={{ maxWidth: 420 }}
                  placeholder={tr('Why is this certificate being rejected?')}
                  value={rejectReason}
                  onChange={event => setRejectReason(event.target.value)}
                  autoFocus
                />
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => move('reject', rejectReason)}
                  disabled={!rejectReason.trim() || Boolean(moving)}
                >
                  {moving === 'reject' ? tr('Rejecting…') : tr('Reject certificate')}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => { setRejecting(false); setRejectReason(''); }}
                  disabled={Boolean(moving)}
                >
                  {tr('Cancel')}
                </button>
              </div>
            )}

            <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'flex-start' }}>
              <div style={{ flex: '1 1 340px', minWidth: 300, maxWidth: 520 }}>
                <div className="table-wrap">
                  <table className="data-table">
                    <tbody>
                      {moneyRows.map(row => (
                        <tr key={row.key}>
                          <td className={row.strong ? 'strong' : undefined}>{row.label}</td>
                          <td className="num" style={{ color: row.value < 0 ? 'var(--danger)' : undefined }}>
                            {amount(row.value)}
                          </td>
                        </tr>
                      ))}
                      <tr>
                        <td className="strong" style={{ fontSize: 'var(--text-data)' }}>{tr('Net payable')}</td>
                        <td className="num strong" style={{ fontSize: 'var(--text-data)' }}>
                          {amount(certificate.netPayable)} <span className="muted">ETB</span>
                        </td>
                      </tr>
                      <tr>
                        <td className="muted">{tr('Cumulative gross to date')}</td>
                        <td className="num muted">{amount(certificate.cumulativeGross)}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

              <div style={{ flex: '1 1 280px', minWidth: 260 }}>
                {warnings.length > 0 && (
                  <div className="section-note" style={{ background: 'var(--surface-2)', display: 'block' }}>
                    <strong><Icon name="alert" size={13} /> {tr('Check before submitting')}</strong>
                    <ul style={{ margin: '6px 0 0 18px' }}>
                      {warnings.map((warning, index) => (
                        <li key={`${warning.code}-${index}`}>{warning.message}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {reconciliation && (
                  <div
                    className="section-note"
                    style={reconciliation.ok ? undefined : { color: 'var(--danger)', background: 'var(--danger-soft)' }}
                  >
                    <Icon name={reconciliation.ok ? 'checkCircle' : 'alert'} size={13} />{' '}
                    {reconciliation.ok
                      ? tr('The lines add up to the cumulative value certified so far.')
                      : `${tr('Reconciliation does not balance')}: ${amount(reconciliation.linesSum)} ${tr('against')} ${amount(reconciliation.cumulativeSum)}.`}
                  </div>
                )}

                {lines.length === 0 && (
                  <div className="empty bg-contour-pattern" style={{ minHeight: 120 }}>
                    <div className="empty-icon"><Icon name="ruler" /></div>
                    <h4>{tr('No measured work in this period')}</h4>
                    <p>{tr('This draft values nothing. Record measurements for the period, then recalculate it.')}</p>
                  </div>
                )}
              </div>
            </div>

            {lines.length > 0 && (
              <div className="table-wrap" style={{ marginTop: 14 }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>{tr('Item')}</th>
                      <th>{tr('Description')}</th>
                      <th className="num">{tr('Rate')}</th>
                      <th className="num">{tr('Previous qty')}</th>
                      <th className="num">{tr('This period')}</th>
                      <th className="num">{tr('Cumulative qty')}</th>
                      <th className="num">{tr('This period (ETB)')}</th>
                      <th className="num">{tr('Cumulative (ETB)')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map(line => (
                      <tr key={line.id || line.boqItemId}>
                        <td className="strong">{line.itemNo}</td>
                        <td>{line.description}</td>
                        <td className="num">{amount(line.rate)}</td>
                        <td className="num">{quantity(line.previousQty)}</td>
                        <td className="num">{quantity(line.periodQty)} {line.unit}</td>
                        <td className="num">{quantity(line.cumulativeQty)}</td>
                        <td className="num strong">{amount(line.amountThisPeriod)}</td>
                        <td className="num muted">{amount(line.cumulativeAmount)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td colSpan={6}>{tr('Gross value of this certificate')}</td>
                      <td className="num">{amount(certificate.grossAmount)}</td>
                      <td className="num">{amount(certificate.cumulativeGross)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>
        </section>
      )}

      <IpcPrintView
        open={printOpen}
        onClose={() => setPrintOpen(false)}
        project={activeProject}
        terms={contractTerms}
        certificate={printData?.certificate || null}
        lines={printData?.lines || []}
        faydaSignoffs={faydaSignoffs}
      />
    </div>
  );
}
