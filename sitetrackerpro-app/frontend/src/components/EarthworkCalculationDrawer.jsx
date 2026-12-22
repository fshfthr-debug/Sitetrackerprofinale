import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import axios from 'axios';
import { tr } from '../i18n/ui';
import {
  BASIS_LABELS,
  basisVolumeOf,
  previewVariance,
  explanationIssue,
  isVolumeUnit,
  classificationLabel
} from '../gis/earthworkPreview';
import './EarthworkCalculationDrawer.css';

const API_URL = process.env.REACT_APP_API_URL || '';

const todayIso = () => new Date().toISOString().slice(0, 10);
const monthStartIso = () => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10);
};

const fmtQty = (value) => {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return n.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 });
};

const fmtPct = (value) => {
  if (value === null || value === undefined || value === '') return tr('no basis');
  const n = Number(value);
  if (!Number.isFinite(n)) return tr('no basis');
  return `${n > 0 ? '+' : ''}${n.toFixed(2)}%`;
};

const shortSha = (sha) => (sha ? `${sha.slice(0, 12)}…` : '—');

/**
 * Detail and workflow drawer for one saved earthwork calculation.
 *
 * The saved record is engineering evidence. Linking to a BOQ item shows the variance and
 * requires an explanation beyond the project threshold. Nothing in this drawer approves a
 * measurement, changes a BOQ quantity or certifies payment.
 */
export default function EarthworkCalculationDrawer({
  token,
  projectId,
  calculationId,
  canAdmin = false,
  initialLinkOpen = false,
  onClose,
  onChanged
}) {
  const [activeId, setActiveId] = useState(calculationId);
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [settings, setSettings] = useState({ varianceThresholdPct: 5, minVarianceM3: 0, explanationMinChars: 10 });
  const [boqItems, setBoqItems] = useState([]);
  const [measurements, setMeasurements] = useState([]);
  const [admin, setAdmin] = useState(Boolean(canAdmin));
  const [linkOpen, setLinkOpen] = useState(Boolean(initialLinkOpen));
  const [versionOpen, setVersionOpen] = useState(false);
  const [explainDrafts, setExplainDrafts] = useState({});
  const [evidenceFile, setEvidenceFile] = useState(null);
  const [evidenceCaption, setEvidenceCaption] = useState('');
  const [linkForm, setLinkForm] = useState({
    boqItemId: '',
    basis: 'cut',
    mode: 'new',
    measurementId: '',
    periodStart: monthStartIso(),
    periodEnd: todayIso(),
    qty: '',
    note: '',
    explanation: ''
  });
  const [versionForm, setVersionForm] = useState({ reason: '', targetElevation: '' });

  const headers = useMemo(() => ({ Authorization: `Bearer ${token}` }), [token]);
  const calcBase = `${API_URL}/api/projects/${projectId}/earthwork-calculations`;

  useEffect(() => {
    setActiveId(calculationId);
  }, [calculationId]);

  const loadDetail = useCallback(async (id) => {
    if (!id) return null;
    setLoading(true);
    setError('');
    try {
      const response = await axios.get(`${calcBase}/${id}`, { headers });
      const data = response.data;
      setDetail(data);
      setExplainDrafts(Object.fromEntries((data.links || []).map(link => [link.id, link.explanation || ''])));
      setVersionForm({
        reason: '',
        targetElevation: data.designMode === 'elevation' && data.targetElevation !== null ? String(data.targetElevation) : ''
      });
      return data;
    } catch (err) {
      setDetail(null);
      setError(err.response?.data?.error || tr('The calculation record could not be read.'));
      return null;
    } finally {
      setLoading(false);
    }
  }, [calcBase, headers]);

  useEffect(() => {
    loadDetail(activeId);
  }, [activeId, loadDetail]);

  useEffect(() => {
    if (!projectId || !token) return;
    let cancelled = false;
    const optional = url => axios.get(url, { headers }).catch(() => null);
    Promise.all([
      optional(`${API_URL}/api/projects/${projectId}/earthwork-settings`),
      optional(`${API_URL}/api/projects/${projectId}/boq`),
      canAdmin ? Promise.resolve(null) : optional(`${API_URL}/auth/me`)
    ]).then(([settingsResponse, boqResponse, meResponse]) => {
      if (cancelled) return;
      if (settingsResponse?.data) {
        setSettings({
          varianceThresholdPct: Number(settingsResponse.data.varianceThresholdPct ?? 5),
          minVarianceM3: Number(settingsResponse.data.minVarianceM3 ?? 0),
          explanationMinChars: Number(settingsResponse.data.explanationMinChars ?? 10)
        });
      }
      setBoqItems(boqResponse?.data?.items || []);
      if (!canAdmin && meResponse?.data) {
        const role = meResponse.data.user?.role || meResponse.data.role || meResponse.data.account?.role;
        if (role) setAdmin(role === 'admin');
      }
    });
    return () => { cancelled = true; };
  }, [projectId, token, headers, canAdmin]);

  useEffect(() => {
    if (!linkForm.boqItemId || !projectId || !token) { setMeasurements([]); return; }
    let cancelled = false;
    axios.get(`${API_URL}/api/projects/${projectId}/measurements?boqItemId=${linkForm.boqItemId}`, { headers })
      .then(response => { if (!cancelled) setMeasurements(response.data?.items || []); })
      .catch(() => { if (!cancelled) setMeasurements([]); });
    return () => { cancelled = true; };
  }, [linkForm.boqItemId, projectId, token, headers]);

  const linkableItems = useMemo(
    () => boqItems.filter(item => item.status === 'active' && isVolumeUnit(item.unit)),
    [boqItems]
  );

  const calculated = detail ? basisVolumeOf(detail, linkForm.basis) : null;
  const selectedLinkItem = linkableItems.find(item => String(item.id) === String(linkForm.boqItemId)) || null;
  const selectedExisting = measurements.find(item => String(item.id) === String(linkForm.measurementId)) || null;
  const measuredQty = linkForm.mode === 'existing'
    ? (selectedExisting ? Number(selectedExisting.qty) : null)
    : (linkForm.qty === '' ? null : Number(linkForm.qty));
  const variancePreview = detail && measuredQty !== null
    ? previewVariance({
        calculatedQty: calculated,
        measuredQty,
        thresholdPct: settings.varianceThresholdPct,
        minVarianceM3: settings.minVarianceM3
      })
    : null;
  const explanationError = variancePreview?.thresholdExceeded
    ? explanationIssue(linkForm.explanation, settings.explanationMinChars)
    : null;

  const refreshAll = async (id) => {
    const data = await loadDetail(id || activeId);
    if (onChanged) onChanged(data);
    return data;
  };

  const recalculate = async () => {
    if (!detail) return;
    setBusy('recalculate');
    setError('');
    setNotice('');
    try {
      const response = await axios.post(`${calcBase}/${detail.id}/recalculate`, {}, { headers });
      if (response.data?.unchanged) {
        setNotice(tr('No change: the current engine gives the same result for these inputs.'));
      } else {
        setActiveId(response.data.id);
        setNotice(tr('A new version was created from the recalculation.'));
      }
      if (onChanged) onChanged(response.data);
    } catch (err) {
      setError(err.response?.data?.error || tr('The calculation could not be recalculated.'));
    } finally {
      setBusy('');
    }
  };

  const createVersion = async (event) => {
    event.preventDefault();
    if (!detail) return;
    setBusy('version');
    setError('');
    setNotice('');
    try {
      const body = {
        surveyId: detail.surveyId,
        polygon: detail.polygon,
        crs: detail.crs,
        reason: versionForm.reason
      };
      if (detail.designMode === 'dem') body.baselineSurveyId = detail.baselineSurveyId;
      else body.targetElevation = Number(versionForm.targetElevation);
      const response = await axios.post(`${calcBase}/${detail.id}/versions`, body, { headers });
      if (response.data?.unchanged) {
        setNotice(tr('These inputs already match the current version, so nothing was added.'));
      } else {
        setVersionOpen(false);
        setActiveId(response.data.id);
        setNotice(tr('New version saved. Earlier versions stay unchanged.'));
        if (onChanged) onChanged(response.data);
      }
    } catch (err) {
      setError(err.response?.data?.error || tr('The new version could not be saved.'));
    } finally {
      setBusy('');
    }
  };

  const voidCalculation = async () => {
    if (!detail) return;
    const reason = window.prompt(tr('Why is this calculation being voided? The record is kept, never deleted.'));
    if (!reason) return;
    setBusy('void');
    setError('');
    setNotice('');
    try {
      const response = await axios.post(`${calcBase}/${detail.id}/void`, { reason }, { headers });
      setDetail(response.data);
      setNotice(tr('Calculation voided. The record is kept for history.'));
      if (onChanged) onChanged(response.data);
    } catch (err) {
      setError(err.response?.data?.error || tr('The calculation could not be voided.'));
    } finally {
      setBusy('');
    }
  };

  const submitLink = async (event) => {
    event.preventDefault();
    if (!detail) return;
    setBusy('link');
    setError('');
    setNotice('');
    try {
      const body = {
        boqItemId: Number(linkForm.boqItemId),
        quantityBasis: linkForm.basis,
        explanation: linkForm.explanation || undefined
      };
      if (linkForm.mode === 'new') {
        body.measure = {
          periodStart: linkForm.periodStart,
          periodEnd: linkForm.periodEnd,
          qty: Number(linkForm.qty),
          note: linkForm.note || null
        };
      } else {
        body.measurementId = Number(linkForm.measurementId);
      }
      await axios.post(`${calcBase}/${detail.id}/links`, body, { headers });
      setNotice(tr('Calculation linked. The measurement remains its own record; it is not certified by this link.'));
      setLinkForm(current => ({ ...current, qty: '', note: '', explanation: '', measurementId: '' }));
      setLinkOpen(false);
      await refreshAll(detail.id);
    } catch (err) {
      setError(err.response?.data?.error || tr('The calculation could not be linked.'));
    } finally {
      setBusy('');
    }
  };

  const saveExplanation = async (linkId) => {
    setBusy(`explain-${linkId}`);
    setError('');
    setNotice('');
    try {
      await axios.patch(`${calcBase}/${detail.id}/links/${linkId}`, { explanation: explainDrafts[linkId] || '' }, { headers });
      setNotice(tr('Explanation saved.'));
      await refreshAll(detail.id);
    } catch (err) {
      setError(err.response?.data?.error || tr('The explanation could not be saved.'));
    } finally {
      setBusy('');
    }
  };

  const reviewLink = async (linkId) => {
    setBusy(`review-${linkId}`);
    setError('');
    setNotice('');
    try {
      await axios.patch(`${calcBase}/${detail.id}/links/${linkId}`, {
        status: 'reviewed',
        reviewNote: explainDrafts[linkId] || undefined
      }, { headers });
      setNotice(tr('Link marked as reviewed. This is a recorded review, not a payment certificate approval.'));
      await refreshAll(detail.id);
    } catch (err) {
      setError(err.response?.data?.error || tr('The link could not be reviewed.'));
    } finally {
      setBusy('');
    }
  };

  const voidLink = async (linkId) => {
    const reason = window.prompt(tr('Why is this link being voided? The measurement stays as it is.'));
    if (!reason) return;
    setBusy(`voidlink-${linkId}`);
    setError('');
    setNotice('');
    try {
      await axios.post(`${calcBase}/${detail.id}/links/${linkId}/void`, { reason }, { headers });
      setNotice(tr('Link voided. The measurement is unchanged.'));
      await refreshAll(detail.id);
    } catch (err) {
      setError(err.response?.data?.error || tr('The link could not be voided.'));
    } finally {
      setBusy('');
    }
  };

  const uploadEvidence = async (event) => {
    event.preventDefault();
    if (!detail || !evidenceFile) return;
    setBusy('evidence');
    setError('');
    setNotice('');
    try {
      const data = new FormData();
      data.append('file', evidenceFile);
      data.append('entityType', 'earthwork_calculation');
      data.append('entityId', String(detail.id));
      if (evidenceCaption) data.append('caption', evidenceCaption);
      await axios.post(`${API_URL}/api/projects/${projectId}/evidence`, data, { headers });
      setEvidenceFile(null);
      setEvidenceCaption('');
      setNotice(tr('Evidence attached to the saved calculation.'));
      await refreshAll(detail.id);
    } catch (err) {
      setError(err.response?.data?.error || tr('The evidence could not be attached.'));
    } finally {
      setBusy('');
    }
  };

  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previous; };
  }, []);

  const drawer = (
    <div className="eq-drawer-backdrop" role="dialog" aria-modal="true" aria-label={tr('Earthwork calculation record')}>
      <section className="eq-drawer">
        <header className="eq-drawer-head">
          <div>
            <strong>{tr('Earthwork calculation')}{detail ? ` #${detail.id}` : ''}</strong>
            <div className="helper">{tr('Saved calculation record and BOQ variance evidence')}</div>
          </div>
          <button type="button" className="btn btn-sm" onClick={onClose}>{tr('Close')}</button>
        </header>

        <p className="eq-evidence-note">{tr('This calculation is engineering evidence. It never approves a measurement, changes a BOQ quantity or certifies payment.')}</p>

        {error && <div className="float-error" role="alert">{error}</div>}
        {notice && <div className="eq-notice" role="status">{notice}</div>}

        {loading && !detail && <p className="helper">{tr('Loading…')}</p>}

        {detail && (
          <>
            {detail.isCurrent === false && (
              <div className="eq-notice" role="status">
                {(() => {
                  const current = (detail.versions || []).find(version => version.isCurrent);
                  return current
                    ? `${tr('You are viewing an earlier version. The current version is')} v${current.versionNo} (#${current.id}). ${tr('Earlier versions and their BOQ links stay unchanged.')}`
                    : tr('You are viewing an earlier or voided version. Earlier versions and their BOQ links stay unchanged.');
                })()}
              </div>
            )}
            <div className="eq-actions">
              {detail.versions?.length > 0 && (
                <label className="eq-inline-field">
                  <span>{tr('Version')}</span>
                  <select value={detail.id} onChange={event => setActiveId(Number(event.target.value))}>
                    {detail.versions.map(version => (
                      <option key={version.id} value={version.id}>
                        v{version.versionNo}{version.cutVolumeM3 !== null && version.cutVolumeM3 !== undefined ? ` · ${tr('Cut')} ${fmtQty(version.cutVolumeM3)} m³ · ${tr('Fill')} ${fmtQty(version.fillVolumeM3)} m³` : ''}{version.voidedAt ? ` (${tr('voided')})` : ''}{version.isCurrent ? ` · ${tr('current')}` : ''}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <button type="button" className="btn btn-sm" disabled={Boolean(busy) || detail.status === 'voided'} onClick={recalculate}>
                {tr('Recalculate')}
              </button>
              <button type="button" className="btn btn-sm" disabled={detail.status === 'voided' || !detail.surveyId} onClick={() => setVersionOpen(value => !value)}>
                {tr('New version')}
              </button>
              <button type="button" className="btn btn-sm btn-primary" disabled={detail.status === 'voided'} onClick={() => setLinkOpen(value => !value)}>
                {tr('Link to BOQ…')}
              </button>
              {admin && detail.status !== 'voided' && detail.activeLinkCount === 0 && (
                <button type="button" className="btn btn-sm" disabled={Boolean(busy)} onClick={voidCalculation}>
                  {tr('Void calculation')}
                </button>
              )}
            </div>

            {detail.reason && <p className="helper"><strong>{tr('Reason for this version:')}</strong> {detail.reason}</p>}

            {versionOpen && (
              <form className="eq-form" onSubmit={createVersion}>
                <strong>{tr('New version from this record')}</strong>
                <label className="eq-field">
                  <span>{tr('Reason (at least 3 characters)')}</span>
                  <input value={versionForm.reason} onChange={event => setVersionForm(current => ({ ...current, reason: event.target.value }))} required />
                </label>
                {detail.designMode === 'elevation' ? (
                  <label className="eq-field">
                    <span>{tr('Design elevation (m)')}</span>
                    <input type="number" step="0.01" value={versionForm.targetElevation} onChange={event => setVersionForm(current => ({ ...current, targetElevation: event.target.value }))} required />
                  </label>
                ) : (
                  <p className="helper">{tr('This version compares against the same baseline DEM. Save a new calculation to change the comparison surface.')}</p>
                )}
                <div className="eq-actions">
                  <button type="submit" className="btn btn-sm btn-primary" disabled={Boolean(busy)}>{tr('Save version')}</button>
                  <button type="button" className="btn btn-sm" onClick={() => setVersionOpen(false)}>{tr('Cancel')}</button>
                </div>
              </form>
            )}

            {linkOpen && (
              <form className="eq-form" onSubmit={submitLink}>
                <strong>{tr('Link to BOQ item and measurement')}</strong>
                <p className="helper">{tr('The calculation is verification evidence. It does not approve or certify payment.')}</p>
                <label className="eq-field">
                  <span>{tr('BOQ item (active, measured in m³)')}</span>
                  <select
                    value={linkForm.boqItemId}
                    onChange={event => setLinkForm(current => ({ ...current, boqItemId: event.target.value, measurementId: '' }))}
                    required
                  >
                    <option value="">{tr('Choose a BOQ item')}</option>
                    {linkableItems.map(item => (
                      <option key={item.id} value={item.id}>
                        {item.itemNo} · {item.description} ({item.unit}) · {tr('contract')} {fmtQty(item.contractQty)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="eq-field">
                  <span>{tr('Quantity basis')}</span>
                  <select value={linkForm.basis} onChange={event => setLinkForm(current => ({ ...current, basis: event.target.value }))}>
                    {Object.entries(BASIS_LABELS).map(([value, label]) => (
                      <option key={value} value={value}>{tr(label)}</option>
                    ))}
                  </select>
                </label>
                <div className="helper">
                  {tr('Calculated volume')}: <strong>{fmtQty(calculated)} m³</strong>
                  {selectedLinkItem ? ` · ${selectedLinkItem.itemNo}` : ''}
                </div>
                <div className="eq-seg" role="group" aria-label={tr('Measurement')}>
                  <button type="button" className={linkForm.mode === 'new' ? 'active' : ''} onClick={() => setLinkForm(current => ({ ...current, mode: 'new' }))}>
                    {tr('Create new measurement')}
                  </button>
                  <button type="button" className={linkForm.mode === 'existing' ? 'active' : ''} onClick={() => setLinkForm(current => ({ ...current, mode: 'existing' }))}>
                    {tr('Link existing measurement')}
                  </button>
                </div>

                {linkForm.mode === 'new' ? (
                  <>
                    <div className="eq-row">
                      <label className="eq-field">
                        <span>{tr('Period start')}</span>
                        <input type="date" value={linkForm.periodStart} onChange={event => setLinkForm(current => ({ ...current, periodStart: event.target.value }))} required />
                      </label>
                      <label className="eq-field">
                        <span>{tr('Period end')}</span>
                        <input type="date" value={linkForm.periodEnd} onChange={event => setLinkForm(current => ({ ...current, periodEnd: event.target.value }))} required />
                      </label>
                    </div>
                    <label className="eq-field">
                      <span>{tr('Measured quantity (m³)')}</span>
                      <input
                        type="number"
                        step="0.001"
                        value={linkForm.qty}
                        onChange={event => setLinkForm(current => ({ ...current, qty: event.target.value }))}
                        placeholder={calculated === null ? '' : String(calculated)}
                        required
                      />
                    </label>
                    <label className="eq-field">
                      <span>{tr('Note')}</span>
                      <input value={linkForm.note} onChange={event => setLinkForm(current => ({ ...current, note: event.target.value }))} />
                    </label>
                  </>
                ) : (
                  <label className="eq-field">
                    <span>{tr('Existing measurement for this BOQ item')}</span>
                    <select value={linkForm.measurementId} onChange={event => setLinkForm(current => ({ ...current, measurementId: event.target.value }))} required>
                      <option value="">{tr('Choose a measurement')}</option>
                      {measurements.map(item => (
                        <option key={item.id} value={item.id}>
                          #{item.id} · {item.periodStart} → {item.periodEnd} · {fmtQty(item.qty)} {item.unit}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                {variancePreview && (
                  <div className={`eq-variance ${variancePreview.thresholdExceeded ? 'is-exceeded' : ''}`}>
                    <div>
                      {tr('Variance')}: <strong>{fmtQty(variancePreview.varianceQty)} m³</strong> ({fmtPct(variancePreview.variancePct)})
                    </div>
                    <div>{tr(classificationLabel(variancePreview))} · {tr('threshold')} {settings.varianceThresholdPct}%</div>
                  </div>
                )}

                <label className="eq-field">
                  <span>
                    {tr('Explanation')}{variancePreview?.thresholdExceeded ? ` * (${tr('at least')} ${settings.explanationMinChars} ${tr('characters')})` : ''}
                  </span>
                  <textarea
                    rows={3}
                    value={linkForm.explanation}
                    onChange={event => setLinkForm(current => ({ ...current, explanation: event.target.value }))}
                  />
                </label>
                {explanationError && <div className="float-error">{explanationError}</div>}

                <div className="eq-actions">
                  <button
                    type="submit"
                    className="btn btn-sm btn-primary"
                    disabled={Boolean(busy) || !linkForm.boqItemId || Boolean(explanationError)}
                  >
                    {tr('Save link')}
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => setLinkOpen(false)}>{tr('Cancel')}</button>
                </div>
              </form>
            )}

            <section className="eq-section">
              <h4>{tr('Results (engineering evidence)')}</h4>
              <div className="eq-grid">
                <div><span>{tr('Cut')}</span><strong>{fmtQty(detail.results?.cutVolumeM3)} m³</strong></div>
                <div><span>{tr('Fill')}</span><strong>{fmtQty(detail.results?.fillVolumeM3)} m³</strong></div>
                <div><span>{tr('Net (positive = export)')}</span><strong>{fmtQty(detail.results?.netVolumeM3)} m³</strong></div>
                <div><span>{tr('Surface area')}</span><strong>{fmtQty(detail.results?.surfaceAreaM2)} m²</strong></div>
                <div><span>{tr('Cells')}</span><strong>{detail.results?.cellCount ?? '—'}</strong></div>
                <div><span>{tr('Min / mean / max elevation')}</span><strong>{fmtQty(detail.results?.minElevation)} / {fmtQty(detail.results?.meanElevation)} / {fmtQty(detail.results?.maxElevation)} m</strong></div>
              </div>
            </section>

            <section className="eq-section">
              <h4>{tr('Inputs and provenance')}</h4>
              <dl className="eq-dl">
                <dt>{tr('Survey')}</dt>
                <dd>
                  {detail.survey?.name || '—'}{detail.survey?.deleted ? ` (${tr('survey deleted; snapshot kept')})` : ''}
                  <div className="helper">SHA-256 {shortSha(detail.survey?.sha256)} · {detail.survey?.crs || detail.crs} · {tr('vertical datum')}: {detail.survey?.verticalDatum || tr('not recorded')}</div>
                </dd>
                <dt>{tr('Design surface')}</dt>
                <dd>
                  {detail.designMode === 'elevation'
                    ? `${tr('Fixed elevation')} ${fmtQty(detail.targetElevation)} m`
                    : `${tr('Comparison DEM')}: ${detail.baseline?.name || `#${detail.baselineSurveyId}`}${detail.baseline?.deleted ? ` (${tr('deleted; snapshot kept')})` : ''}`}
                </dd>
                <dt>{tr('Polygon')}</dt>
                <dd>{detail.polygonAreaM2 !== null ? `${fmtQty(detail.polygonAreaM2)} m²` : '—'} · {detail.crs} ({detail.crsName || detail.crs}) · {tr('units')} {detail.units}</dd>
                <dt>{tr('Method and engine')}</dt>
                <dd>{detail.method} · {tr('calculator')} {detail.calculatorVersion}</dd>
                <dt>{tr('Resolution')}</dt>
                <dd>{detail.params?.resolution || '—'}{detail.params?.sampled ? ` · ${tr('downsampled')}` : ''} · {tr('cell')} {fmtQty(detail.params?.cellSizeMetres?.x)} × {fmtQty(detail.params?.cellSizeMetres?.y)} m</dd>
                <dt>{tr('Saved')}</dt>
                <dd>{detail.createdAt ? new Date(detail.createdAt).toLocaleString() : '—'}{detail.createdByName ? ` · ${detail.createdByName}` : ''} · v{detail.versionNo}</dd>
                {detail.voidedAt && (
                  <>
                    <dt>{tr('Voided')}</dt>
                    <dd>{new Date(detail.voidedAt).toLocaleString()} · {detail.voidReason}</dd>
                  </>
                )}
              </dl>
              {detail.assumptions && <p className="helper">{detail.assumptions}</p>}
            </section>

            <section className="eq-section">
              <h4>{tr('BOQ links and variance')}</h4>
              {(detail.links || []).length === 0 ? (
                <p className="helper">{tr('No BOQ link yet. Link this calculation to compare its volume with a measured quantity.')}</p>
              ) : (
                <div className="eq-links">
                  {detail.links.map(link => (
                    <div key={link.id} className={`eq-link ${link.status === 'void' ? 'is-void' : ''}`}>
                      <div className="eq-link-head">
                        <strong>{link.boqItem?.itemNo} · {link.quantityBasis}</strong>
                        <span className={`eq-badge eq-badge-${link.classification || link.status}`}>{tr(classificationLabel(link))}</span>
                      </div>
                      <div className="helper">
                        {tr('Calculated')} {fmtQty(link.calculatedQty)} m³ · {tr('Measured')} {link.measuredQty === null ? '—' : `${fmtQty(link.measuredQty)} ${link.unit}`} · {tr('Variance')} {fmtQty(link.varianceQty)} m³ ({fmtPct(link.variancePct)}) · {tr('threshold')} {fmtQty(link.thresholdPct)}%
                      </div>
                      {link.measurement && (
                        <div className="helper">
                          {tr('Measurement')} #{link.measurement.id} · {link.measurement.periodStart} → {link.measurement.periodEnd} · {tr('source')} {link.measurement.source}
                        </div>
                      )}
                      {link.status !== 'void' && (
                        <>
                          <textarea
                            rows={2}
                            aria-label={tr('Explanation')}
                            value={explainDrafts[link.id] ?? (link.explanation || '')}
                            onChange={event => setExplainDrafts(current => ({ ...current, [link.id]: event.target.value }))}
                            placeholder={tr('Explain why the measured quantity differs from the calculated volume')}
                          />
                          <div className="eq-actions">
                            {link.status !== 'pending_measurement' && (
                              <button type="button" className="btn btn-sm" disabled={Boolean(busy)} onClick={() => saveExplanation(link.id)}>
                                {tr('Save explanation')}
                              </button>
                            )}
                            {link.status !== 'pending_measurement' && link.status !== 'reviewed' && (
                              <button type="button" className="btn btn-sm" disabled={Boolean(busy)} onClick={() => reviewLink(link.id)}>
                                {tr('Mark reviewed')}
                              </button>
                            )}
                            {admin && (
                              <button type="button" className="btn btn-sm" disabled={Boolean(busy)} onClick={() => voidLink(link.id)}>
                                {tr('Void link')}
                              </button>
                            )}
                          </div>
                          {link.reviewedAt && (
                            <div className="helper">{tr('Reviewed')} {new Date(link.reviewedAt).toLocaleString()}{link.reviewedByName ? ` · ${link.reviewedByName}` : ''}{link.reviewNote ? ` · ${link.reviewNote}` : ''}</div>
                          )}
                        </>
                      )}
                      {link.status === 'void' && (
                        <div className="helper">{tr('Voided')}: {link.voidReason || '—'}</div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="eq-section">
              <h4>{tr('Attached evidence')}</h4>
              <p className="helper">{detail.evidenceCount || 0} {tr(detail.evidenceCount === 1 ? 'file attached' : 'files attached')}. {tr('Photos, PDFs and measurement sheets uploaded here stay with this calculation.')}</p>
              <form className="eq-form" onSubmit={uploadEvidence}>
                <input type="file" onChange={event => setEvidenceFile(event.target.files?.[0] || null)} />
                <input value={evidenceCaption} onChange={event => setEvidenceCaption(event.target.value)} placeholder={tr('Caption (optional)')} />
                <button type="submit" className="btn btn-sm" disabled={!evidenceFile || Boolean(busy)}>{tr('Attach evidence')}</button>
              </form>
            </section>
          </>
        )}
      </section>
    </div>
  );
  // Rendered into document.body so the map HUD, fixed panels and toasts never sit above it
  // or steal clicks from it on narrow screens.
  if (typeof document === 'undefined') return null;
  return createPortal(drawer, document.body);
}
