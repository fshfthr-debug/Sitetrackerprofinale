import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useAutoAnimate } from '@formkit/auto-animate/react';
import { tr } from '../i18n/ui';
import axios from 'axios';
import proj4 from 'proj4';
import { getWorkspaceSettings } from '../shell/workspaceSettings';
import { clearPendingEdit, registerPendingEdit } from '../shell/syncStatus';
import AlignmentPreviewMap from './AlignmentPreviewMap';

const API_URL = process.env.REACT_APP_API_URL || '';
const WGS84_DEF = '+proj=longlat +datum=WGS84 +no_defs';
const UTM37N_DEF = '+proj=utm +zone=37 +datum=WGS84 +units=m +no_defs';

// Pair rows show the survey point in lon/lat and in projected EPSG:32637 metres.
function utm37Point(longitude, latitude) {
  if (longitude === null || longitude === undefined || latitude === null || latitude === undefined) return null;
  const lon = Number(longitude);
  const lat = Number(latitude);
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
  try {
    const [easting, northing] = proj4(WGS84_DEF, UTM37N_DEF, [lon, lat]);
    return Number.isFinite(easting) && Number.isFinite(northing) ? { easting, northing } : null;
  } catch (err) {
    return null;
  }
}

const styles = {
  card: { background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: '8px', padding: '14px', marginTop: '12px' },
  input: {
    padding: '6px 8px', border: '1px solid var(--line-strong)', borderRadius: '5px',
    fontSize: '13px', background: 'var(--surface)', color: 'var(--ink)', minWidth: 0
  },
  button: {
    background: '#d9480f', color: '#fff', border: 'none', borderRadius: '5px',
    padding: '7px 12px', cursor: 'pointer', fontSize: '13px'
  },
  buttonSmall: {
    background: 'var(--surface-2)', color: 'var(--ink)', border: '1px solid var(--line)',
    borderRadius: '4px', padding: '4px 7px', cursor: 'pointer', fontSize: '12px'
  },
  helper: { margin: '4px 0', color: 'var(--ink-3)', fontSize: '12px', lineHeight: 1.45 },
  label: { display: 'block', color: 'var(--ink-3)', fontSize: '11px', margin: '6px 0 2px' },
  summary: { display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '6px', margin: '8px 0' },
  metric: { background: 'var(--surface-2)', border: '1px solid var(--line)', borderRadius: '6px', padding: '7px 8px' },
  metricValue: { fontSize: '16px', fontWeight: 700, color: 'var(--ink)' },
  metricLabel: { fontSize: '10px', color: 'var(--ink-3)', textTransform: 'uppercase', letterSpacing: '0.03em' },
  table: { width: '100%', borderCollapse: 'collapse', fontSize: '11px' },
  th: { textAlign: 'left', padding: '4px 3px', borderBottom: '1px solid var(--line)', color: 'var(--ink-3)', fontWeight: 600 },
  td: { padding: '4px 3px', borderBottom: '1px solid var(--line)', verticalAlign: 'top' },
  warning: { background: 'var(--surface-2)', border: '1px solid var(--line-strong)', color: 'var(--ink-2)', padding: '7px 9px', borderRadius: '5px', fontSize: '12px', margin: '5px 0' },
  success: { background: '#eef7ee', border: '1px solid #b7d9b7', color: '#235b2c', padding: '7px 9px', borderRadius: '5px', fontSize: '12px', margin: '5px 0' },
  error: { background: 'var(--danger-soft)', border: '1px solid var(--danger-soft)', color: 'var(--danger)', padding: '7px 9px', borderRadius: '5px', fontSize: '12px', margin: '5px 0' },
  row: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '5px' },
  fitRow: { display: 'flex', justifyContent: 'space-between', gap: '6px', fontSize: '12px', padding: '3px 0', borderBottom: '1px solid var(--line)' },
  fitRowWarning: { color: 'var(--amber)', background: 'var(--amber-soft)', fontWeight: 600, paddingLeft: '6px', paddingRight: '6px', borderRadius: '4px' }
};

const valueOrNull = value => (value === '' || value === null || value === undefined ? null : Number(value));
const show = (value, digits = 4) => (value === null || value === undefined ? '—' : Number(value).toFixed(digits));

const EMPTY_GEOREF_FORM = {
  crs: '', verticalDatum: '',
  anchorLat: '', anchorLon: '', anchorElevation: '',
  originEast: '', originNorth: '', originUp: '',
  rotationDeg: '', scale: '', zOffset: '', northReference: 'grid',
  notes: '', verifiedBy: ''
};

// One shape for the saved record and the editable form, so a diff means a real edit.
function formFromGeoref(data) {
  const preferred = getWorkspaceSettings().defaultCrs || '';
  if (!data || !data.configured) return { ...EMPTY_GEOREF_FORM, crs: preferred };
  return {
    crs: data.crs || '',
    verticalDatum: data.verticalDatum || '',
    anchorLat: data.anchor?.lat ?? '',
    anchorLon: data.anchor?.lon ?? '',
    anchorElevation: data.anchor?.elevation ?? '',
    originEast: data.modelOrigin?.east ?? '',
    originNorth: data.modelOrigin?.north ?? '',
    originUp: data.modelOrigin?.up ?? '',
    rotationDeg: data.rotationDeg ?? '',
    scale: data.scale ?? '',
    zOffset: data.zOffset ?? '',
    northReference: data.northReference === 'true' ? 'true' : 'grid',
    notes: data.notes || '',
    verifiedBy: data.verifiedBy || ''
  };
}

function Field({ id, label, value, onChange, placeholder, type = 'number', step = 'any' }) {
  return (
    <label style={{ minWidth: 0 }}>
      <span style={styles.label}>{label}</span>
      <input
        id={id}
        type={type}
        step={type === 'number' ? step : undefined}
        value={value}
        placeholder={placeholder}
        onChange={event => onChange(event.target.value)}
        style={{ ...styles.input, width: '100%', boxSizing: 'border-box' }}
      />
    </label>
  );
}

export default function Georeferencing({
  projectId, authHeaders, crsList, survey, onNotice, onError,
  model3d, model3dStatus, onShowModel, onHideModel
}) {
  const [georef, setGeoref] = useState(null);
  const [points, setPoints] = useState([]);
  const [pairsListRef] = useAutoAnimate({ duration: 200, easing: 'ease-out' });
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [fitting, setFitting] = useState(false);
  const [applying, setApplying] = useState(false);
  const [fit, setFit] = useState(null);
  const [message, setMessage] = useState('');
  const [localError, setLocalError] = useState('');
  const [preview, setPreview] = useState(null);
  const [previewError, setPreviewError] = useState('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewNonce, setPreviewNonce] = useState(0);
  const [placement, setPlacement] = useState(null);
  const [placementLoading, setPlacementLoading] = useState(false);
  const [placementError, setPlacementError] = useState('');
  const [report, setReport] = useState(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [reportError, setReportError] = useState('');
  const [pair, setPair] = useState({ controlPointId: '', modelEast: '', modelNorth: '', modelUp: '' });
  const [form, setForm] = useState(() => ({ ...EMPTY_GEOREF_FORM }));

  const controls = useMemo(() => (survey?.features || []).map(feature => ({
    id: Number(String(feature.properties.id || feature.properties.pointId || '').replace(/^CP-/, '')),
    name: feature.properties.name,
    latitude: feature.properties.latitude,
    longitude: feature.properties.longitude,
    elevation: feature.properties.benchmarkElevation,
    verticalDatum: feature.properties.verticalDatum
  })), [survey]);

  const availableControls = controls.filter(control => !points.some(item => item.controlPointId === control.id));
  const projectedCrs = (crsList || []).filter(item => item.units === 'metres');
  const pairRows = useMemo(() => points.map(item => ({
    ...item,
    utm37: utm37Point(item.longitude, item.latitude)
  })), [points]);

  const applyGeoref = data => {
    setGeoref(data);
    setForm(formFromGeoref(data));
  };

  const savedForm = useMemo(() => formFromGeoref(georef), [georef]);
  const dirty = useMemo(() => Boolean(georef) && JSON.stringify(form) !== JSON.stringify(savedForm), [form, savedForm, georef]);

  const load = async () => {
    if (!projectId) return;
    setLoading(true);
    setLocalError('');
    try {
      const [georefResponse, pointResponse] = await Promise.all([
        axios.get(`${API_URL}/api/gis/georeferencing/${projectId}`, { headers: authHeaders }),
        axios.get(`${API_URL}/api/gis/alignment/${projectId}/points`, { headers: authHeaders })
      ]);
      applyGeoref(georefResponse.data);
      setPoints(pointResponse.data.points || []);
    } catch (err) {
      setLocalError(err.response?.data?.error || err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setFit(null);
    setMessage('');
    setPreview(null);
    setPlacement(null);
    setPlacementError('');
    setReport(null);
    setReportError('');
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, authHeaders]);

  const pointsKey = points.map(item => item.id).join(',');

  useEffect(() => {
    if (!projectId || !georef?.configured || points.length === 0) {
      setPreview(null);
      setPreviewError('');
      return undefined;
    }
    let cancelled = false;
    setPreviewLoading(true);
    setPreviewError('');
    axios.get(`${API_URL}/api/gis/alignment/${projectId}/preview`, { headers: authHeaders })
      .then(response => { if (!cancelled) setPreview(response.data); })
      .catch(err => {
        if (!cancelled) {
          setPreview(null);
          setPreviewError(err.response?.data?.error || err.message);
        }
      })
      .finally(() => { if (!cancelled) setPreviewLoading(false); });
    return () => { cancelled = true; };
  }, [projectId, authHeaders, georef?.configured, georef?.updatedAt, pointsKey, points.length, previewNonce]);

  const update = (key, value) => setForm(current => ({ ...current, [key]: value }));

  const save = async () => {
    if (!form.crs) {
      setLocalError(tr('Choose a model CRS first.'));
      return false;
    }
    setSaving(true);
    setLocalError('');
    setMessage('');
    onError?.('');
    try {
      await axios.put(`${API_URL}/api/gis/georeferencing/${projectId}`, {
        crs: form.crs || null,
        verticalDatum: form.verticalDatum || null,
        anchor: {
          lat: valueOrNull(form.anchorLat),
          lon: valueOrNull(form.anchorLon),
          elevation: valueOrNull(form.anchorElevation)
        },
        modelOrigin: {
          east: valueOrNull(form.originEast),
          north: valueOrNull(form.originNorth),
          up: valueOrNull(form.originUp)
        },
        rotationDeg: valueOrNull(form.rotationDeg),
        scale: valueOrNull(form.scale),
        zOffset: valueOrNull(form.zOffset),
        northReference: form.northReference || 'grid',
        notes: form.notes || null,
        verifiedBy: form.verifiedBy || null
      }, { headers: authHeaders });
      await load();
      setFit(null);
      setPlacement(null);
      setPlacementError('');
      setMessage('Georeferencing saved. No geometry was moved or re-projected.');
      onNotice?.('Georeferencing parameters saved. No geometry shifted.');
      return true;
    } catch (err) {
      setLocalError(err.response?.data?.error || err.message);
      return false;
    } finally {
      setSaving(false);
    }
  };

  // The top bar Save button and Ctrl+S / Cmd+S save these parameters through the same path.
  const saveRef = useRef(null);
  saveRef.current = save;
  useEffect(() => {
    const key = `georef:${projectId}`;
    if (!dirty || !projectId) {
      clearPendingEdit(key);
      return undefined;
    }
    registerPendingEdit(key, {
      label: 'Georeferencing',
      save: async () => {
        const ok = await saveRef.current();
        if (!ok) throw new Error('Could not save georeferencing.');
      }
    });
    return () => clearPendingEdit(key);
  }, [dirty, projectId]);

  const addPair = async () => {
    setLocalError('');
    setMessage('');
    if (!pair.controlPointId) { setLocalError('Choose a survey control point.'); return; }
    try {
      await axios.post(`${API_URL}/api/gis/alignment/${projectId}/points`, {
        controlPointId: Number(pair.controlPointId),
        modelEast: valueOrNull(pair.modelEast),
        modelNorth: valueOrNull(pair.modelNorth),
        modelUp: valueOrNull(pair.modelUp)
      }, { headers: authHeaders });
      setPair({ controlPointId: '', modelEast: '', modelNorth: '', modelUp: '' });
      setFit(null);
      await load();
      setMessage('Alignment pair added. Fit again to see its residuals.');
    } catch (err) {
      setLocalError(err.response?.data?.error || err.message);
    }
  };

  const removePair = async id => {
    setLocalError('');
    try {
      await axios.delete(`${API_URL}/api/gis/alignment/${projectId}/points/${id}`, { headers: authHeaders });
      setFit(null);
      await load();
      setMessage('Alignment pair removed.');
    } catch (err) {
      setLocalError(err.response?.data?.error || err.message);
    }
  };

  const runFit = async () => {
    setFitting(true);
    setLocalError('');
    setMessage('');
    try {
      const response = await axios.post(`${API_URL}/api/gis/alignment/${projectId}/fit`, {}, { headers: authHeaders });
      setFit(response.data);
      setMessage('Fit calculated. Review the residuals, then apply it explicitly.');
    } catch (err) {
      setFit(null);
      setLocalError(err.response?.data?.error || err.message);
    } finally {
      setFitting(false);
    }
  };

  const applyFit = async () => {
    if (!fit) return;
    if (!window.confirm('Apply the fitted anchor, rotation, scale and height offset to the saved georeferencing? No geometry will be moved.')) return;
    setApplying(true);
    setLocalError('');
    setMessage('');
    try {
      const response = await axios.post(`${API_URL}/api/gis/georeferencing/${projectId}/apply-fit`, {
        verticalDatum: form.verticalDatum || null,
        notes: form.notes || null,
        verifiedBy: form.verifiedBy || null
      }, { headers: authHeaders });
      setFit(response.data.fit);
      await load();
      setMessage('Fit applied and saved. Geometry remains unchanged.');
      onNotice?.('Survey alignment fit applied. No geometry shifted.');
    } catch (err) {
      setLocalError(err.response?.data?.error || err.message);
    } finally {
      setApplying(false);
    }
  };

  // One line for the card: which renderer draws this file, and how big it is.
  const describeModelSupport = (model) => {
    const support = model.mapSupport;
    const sizeBytes = support && Number.isFinite(Number(support.sizeBytes)) ? Number(support.sizeBytes) : null;
    const size = sizeBytes === null
      ? null
      : `${(sizeBytes / (1024 * 1024)).toFixed(sizeBytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
    if (!support) return 'unknown';
    if (!support.drawable) return `${String(support.format).toUpperCase()} — too large to draw on the map`;
    const how = support.renderer === 'ifc' ? 'IFC read in the browser' : 'glTF';
    return `${how}${size ? ` · ${size}` : ''}`;
  };

  const checkPlacement = async () => {
    setPlacementLoading(true);
    setPlacementError('');
    setPlacement(null);
    try {
      const response = await axios.get(`${API_URL}/api/gis/georeferencing/${projectId}/placement`, { headers: authHeaders });
      setPlacement(response.data);
      if (!response.data.configured) {
        setPlacementError((response.data.warnings && response.data.warnings[0]) || 'No placement is saved for this project.');
      }
    } catch (err) {
      const data = err.response?.data;
      if (data) setPlacement(data);
      setPlacementError((data && data.error) || err.message);
    } finally {
      setPlacementLoading(false);
    }
  };

  const loadReport = async () => {
    if (!projectId) return;
    setReportLoading(true);
    setReportError('');
    try {
      const response = await axios.get(`${API_URL}/api/gis/alignment/${projectId}`, { headers: authHeaders });
      setReport(response.data);
    } catch (err) {
      setReportError(err.response?.data?.error || err.message);
      setReport(null);
    } finally {
      setReportLoading(false);
    }
  };

  if (!projectId) {
    return <p style={styles.helper}>{tr('Select a project to manage survey georeferencing.')}</p>;
  }

  return (
    <div>
      <div style={styles.card}>
        <h3 style={{ marginTop: 0 }}>{tr("Survey georeferencing")}</h3>
        <p style={{ ...styles.helper, marginTop: 0 }}>
          {tr('Relates model coordinates to survey control points. A fit is only a proposal until you apply it; neither the survey points nor any GIS layer is moved.')}
        </p>
        {loading && <p style={styles.helper}>{tr('Loading georeferencing…')}</p>}
        {localError && <div style={styles.error} id="georef-error">{localError}</div>}
        {message && <div style={styles.success} id="georef-message">{message}</div>}
        {!georef?.configured && !loading && (
          <p style={styles.helper}>
            {tr('No georeferencing is saved yet. Choose the model CRS, save it, then add alignment pairs.')}
          </p>
        )}

        <label style={styles.label}>{tr('Model CRS (projected, metres)')}</label>
        <select
          id="georef-crs"
          value={form.crs}
          onChange={event => update('crs', event.target.value)}
          style={{ ...styles.input, width: '100%' }}
        >
          <option value="">{tr('-- choose CRS --')}</option>
          {projectedCrs.map(item => (
            <option key={item.code} value={item.code}>{item.code} — {item.name}</option>
          ))}
        </select>
        <p style={{ ...styles.helper, fontSize: '11px' }}>
          {tr('Fit requires a projected CRS. A geographic CRS would mix degrees with model units.')}
        </p>

        <Field id="georef-vertical-datum" label={tr('Vertical datum (as recorded)')} value={form.verticalDatum} onChange={value => update('verticalDatum', value)} placeholder={tr('e.g. local site datum')} type="text" />

        <label style={styles.label}>{tr('North reference of the saved rotation')}</label>
        <select
          id="georef-north-reference"
          value={form.northReference}
          onChange={event => update('northReference', event.target.value)}
          style={{ ...styles.input, width: '100%' }}
        >
          <option value="grid">{tr('Grid north — the rotation is measured from the CRS grid (normal for CAD)')}</option>
          <option value="true">{tr('True north — the meridian convergence is removed before drawing')}</option>
        </select>
        <p style={{ ...styles.helper, fontSize: '11px' }}>
          {tr('A UTM grid north differs from true north by the meridian convergence (about 1–2° in Ethiopia). “Check placement” shows the convergence for this site.')}
        </p>

        <div style={styles.row}>
          <Field id="georef-anchor-lat" label={tr('Anchor latitude')} value={form.anchorLat} onChange={value => update('anchorLat', value)} />
          <Field id="georef-anchor-lon" label={tr('Anchor longitude')} value={form.anchorLon} onChange={value => update('anchorLon', value)} />
        </div>
        <Field id="georef-anchor-elevation" label={tr('Anchor elevation (m)')} value={form.anchorElevation} onChange={value => update('anchorElevation', value)} />

        <div style={styles.row}>
          <Field id="georef-origin-east" label={tr('Model origin easting')} value={form.originEast} onChange={value => update('originEast', value)} />
          <Field id="georef-origin-north" label={tr('Model origin northing')} value={form.originNorth} onChange={value => update('originNorth', value)} />
        </div>
        <div style={styles.row}>
          <Field id="georef-origin-up" label={tr('Model origin height')} value={form.originUp} onChange={value => update('originUp', value)} />
          <Field id="georef-rotation" label={tr('Rotation (degrees)')} value={form.rotationDeg} onChange={value => update('rotationDeg', value)} />
        </div>
        <div style={styles.row}>
          <Field id="georef-scale" label={tr('Scale')} value={form.scale} onChange={value => update('scale', value)} />
          <Field id="georef-z-offset" label={tr('Height offset (m)')} value={form.zOffset} onChange={value => update('zOffset', value)} />
        </div>
        <Field id="georef-verified-by" label={tr('Verified by')} value={form.verifiedBy} onChange={value => update('verifiedBy', value)} placeholder={tr('Person or reference')} type="text" />
        <label style={styles.label}>{tr('Notes')}</label>
        <textarea
          id="georef-notes"
          value={form.notes}
          onChange={event => update('notes', event.target.value)}
          rows={2}
          style={{ ...styles.input, width: '100%', boxSizing: 'border-box' }}
        />
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '8px' }}>
          <button id="georef-save" onClick={save} disabled={saving || !form.crs} style={styles.button}>
            {saving ? tr('Saving…') : tr('Save georeferencing')}
          </button>
          <button onClick={load} disabled={loading} style={styles.buttonSmall}>{tr('Reload')}</button>
        </div>
      </div>

      <div style={styles.card} id="alignment-report">
        <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' }}>
          <h3 style={{ margin: 0, flex: 1 }}>{tr('Alignment summary report')}</h3>
          <button
            id="alignment-report-run"
            type="button"
            onClick={loadReport}
            disabled={reportLoading}
            style={styles.buttonSmall}
          >
            {reportLoading ? tr('Checking…') : report ? tr('Refresh report') : tr('Run report')}
          </button>
        </div>
        <p style={{ ...styles.helper, marginTop: 4 }}>
          {tr('Checks saved georeferencing, survey control points and imported datasets, then lists every gap. It does not change any data.')}
        </p>
        {reportError && <div role="alert" style={styles.error}>{reportError}</div>}
        {report && (
          <div id="alignment-report-result">
            {report.findings && report.findings.length > 0 ? (
              <ul style={{ listStyle: 'none', padding: 0, margin: '8px 0 0', display: 'flex', flexDirection: 'column', gap: '5px' }}>
                {report.findings.map((finding, index) => {
                  const tone = finding.severity === 'error' ? styles.error
                    : finding.severity === 'ok' ? styles.success
                      : styles.warning;
                  return (
                    <li key={index} style={{ ...tone, margin: 0 }}>
                      <strong style={{ textTransform: 'uppercase', fontSize: '10px', letterSpacing: '.04em', marginRight: '6px' }}>
                        {finding.severity}
                      </strong>
                      {finding.message}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p style={styles.helper}>{tr('No gaps were found in the alignment record.')}</p>
            )}
            {report.georeferencing && (
              <div style={{ marginTop: '10px' }}>
                <div style={styles.fitRow}><span>{tr('Model CRS')}</span><strong>{report.georeferencing.crs || '—'}</strong></div>
                <div style={styles.fitRow}>
                  <span>{tr('Anchor')}</span>
                  <strong>
                    {report.georeferencing.anchor
                      ? `${show(report.georeferencing.anchor.lat, 8)}, ${show(report.georeferencing.anchor.lon, 8)}`
                      : tr('Not set')}
                  </strong>
                </div>
                <div style={styles.fitRow}><span>{tr('Vertical datum')}</span><strong>{report.georeferencing.verticalDatum || tr('Not recorded')}</strong></div>
                <div style={styles.fitRow}>
                  <span>{tr('Rotation / scale')}</span>
                  <strong>{show(report.georeferencing.rotationDeg, 6)}° · {show(report.georeferencing.scale, 9)}</strong>
                </div>
                <div style={styles.fitRow}>
                  <span>{tr('Height offset')}</span>
                  <strong>{report.georeferencing.zOffset === null ? tr('Not set') : `${show(report.georeferencing.zOffset, 4)} m`}</strong>
                </div>
                <div style={styles.fitRow}><span>{tr('Verified by')}</span><strong>{report.georeferencing.verifiedBy || tr('Not recorded')}</strong></div>
              </div>
            )}
            {report.note && <p style={{ ...styles.helper, fontSize: '11px', marginBottom: 0 }}>{report.note}</p>}
          </div>
        )}
      </div>

      <div style={styles.card} id="alignment-preview">
        <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' }}>
          <h3 style={{ margin: 0, flex: 1 }}>{tr("Map preview")}</h3>
          <button
            id="preview-refresh"
            onClick={() => setPreviewNonce(value => value + 1)}
            disabled={previewLoading}
            style={styles.buttonSmall}
          >
            {previewLoading ? tr('Refreshing…') : tr('Refresh')}
          </button>
        </div>
        <p style={{ ...styles.helper, marginTop: 4 }}>
          Uses the <strong>{tr('saved')}</strong> georeferencing fit to place a generated sample footprint over the
          survey points. The footprint and its building are illustrative only; no BIM model or dataset is moved.
        </p>
        {!georef?.configured && (
          <p style={styles.helper}>{tr('Save the CRS, anchor, model origin, rotation and scale to see the preview.')}</p>
        )}
        {georef?.configured && points.length === 0 && (
          <p style={styles.helper}>{tr('Add at least one alignment pair to give the sample footprint an extent.')}</p>
        )}
        {previewError && <div style={styles.warning}>{previewError}</div>}
        {previewLoading && !preview && <p style={styles.helper}>{tr('Placing the sample model…')}</p>}
        {preview && (
          <>
            <div style={styles.fitRow}><span>{tr('Saved fit')}</span><strong>{show(preview.rotationDeg, 6)}° · scale {show(preview.scale, 9)}</strong></div>
            <div style={styles.fitRow}><span>{tr('Footprint on the ground')}</span><strong>{show(preview.sample.groundWidthMetres, 1)} × {show(preview.sample.groundDepthMetres, 1)} m</strong></div>
            <div style={{ ...styles.fitRow, ...(Number(preview.maxResidual) > 0.05 ? styles.fitRowWarning : null) }}>
              <span>{tr('Pair check')}</span>
              <strong>{preview.pairCount} pairs · max {show(preview.maxResidual, 4)} m</strong>
            </div>

            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', margin: '8px 0' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '11px', color: 'var(--ink-3)' }}>
                <span style={{ width: 18, borderTop: '2px dashed #b54708' }} /> model boundary
              </span>
              <span style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '11px', color: 'var(--ink-3)' }}>
                <span style={{ width: 12, height: 9, background: 'rgba(240,140,0,0.36)', border: '1px solid #b54708' }} /> sample building
              </span>
              <span style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '11px', color: 'var(--ink-3)' }}>
                <span style={{ width: 10, height: 10, borderRadius: '50%', background: '#0b7285' }} /> survey point
              </span>
              <span style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '11px', color: 'var(--ink-3)' }}>
                <span style={{ width: 10, height: 10, borderRadius: '50%', background: 'var(--surface)', border: '2px solid #d9480f', boxSizing: 'border-box' }} /> model point after fit
              </span>
              <span style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '11px', color: 'var(--ink-3)' }}>
                <span style={{ width: 18, borderTop: '2px solid #2b8a3e' }} /> residual ≤ 5 cm
              </span>
            </div>

            <AlignmentPreviewMap preview={preview} />
            <p style={{ ...styles.helper, fontSize: '11px', marginBottom: 0 }}>
              A model ring sitting inside a survey dot means that pair matches closely; an amber connector
              line shows the remaining horizontal offset. {preview.sample.note}
            </p>
          </>
        )}
      </div>

      <div style={styles.card} id="model-placement">
        <h3 style={{ marginTop: 0 }}>{tr("3D model on the map")}</h3>
        <p style={{ ...styles.helper, marginTop: 0 }}>
          Places the project's IFC (up to 25 MB, read in the browser) or GLB (up to 100 MB, including
          Draco- and Meshopt-compressed exports) at its anchor on the main map, sharing pan, zoom and pitch with the
          basemap and the DEM. The placement is resolved by the server from the <strong>{tr('saved')}</strong> values.
          The model's own origin is the point drawn at the anchor, and it sits on the map surface plus
          the height offset — the anchor's absolute elevation is not applied until the terrain stage.
        </p>
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
          <button id="placement-check" onClick={checkPlacement} disabled={placementLoading} style={styles.buttonSmall}>
            {placementLoading ? tr('Checking…') : tr('Check placement')}
          </button>
          {placement && placement.configured && placement.model && placement.model.mapSupport && placement.model.mapSupport.drawable && (
            model3d
              ? <button id="placement-hide" onClick={onHideModel} style={styles.buttonSmall}>{tr('Hide model')}</button>
              : <button id="placement-show" onClick={() => onShowModel(placement)} style={styles.button}>{tr('Show on map')}</button>
          )}
        </div>

        {placementError && <div style={styles.warning}>{placementError}</div>}

        {placement && placement.configured && !placementError && (
          <>
            <div style={styles.fitRow}><span>{tr('Anchor')}</span><strong>{show(placement.anchor.lat, 8)}, {show(placement.anchor.lon, 8)}</strong></div>
            <div style={styles.fitRow}><span>{tr('Anchor height')}</span><strong>{show(placement.anchor.height, 3)} m {placement.anchor.elevationRecorded ? '' : '(not recorded)'}</strong></div>
            <div style={styles.fitRow}><span>{tr('Saved rotation')}</span><strong>{show(placement.rotationDeg, 4)}° {placement.northReference === 'true' ? 'from true north' : 'from grid north'}</strong></div>
            <div style={styles.fitRow}><span>{tr('Meridian convergence')}</span><strong>{show(placement.convergenceDeg, 4)}°</strong></div>
            <div style={styles.fitRow}><span>{tr('Rotation used for drawing')}</span><strong>{show(placement.renderRotationDeg, 4)}°</strong></div>
            <div style={styles.fitRow}><span>{tr('Scale / height offset')}</span><strong>{show(placement.scale, 6)} · {show(placement.zOffset, 2)} m</strong></div>
            <div style={styles.fitRow}>
              <span>{tr('Control-point check')}</span>
              <strong>
                {placement.checks.residualMaxMm === null
                  ? 'no pairs'
                  : `${show(placement.checks.residualMaxMm, 0)} mm max (${placement.checks.pairCount} pairs)`}
              </strong>
            </div>
            <div style={styles.fitRow}>
              <span>{tr('Model file')}</span>
              <strong>{placement.model ? placement.model.fileName : 'no model imported'}</strong>
            </div>
            {placement.model && (
              <div style={styles.fitRow}>
                <span>{tr('How it is drawn')}</span>
                <strong>{describeModelSupport(placement.model)}</strong>
              </div>
            )}
            {!placement.model && (
              <p style={styles.helper}>
                {tr('Import an IFC or a GLB in BIM first. An IFC of up to 25 MB is read in the browser; larger IFCs need the server-side conversion stage.')}
              </p>
            )}
            {placement.model && placement.model.mapSupport && !placement.model.mapSupport.drawable && (
              <div style={styles.warning}>{placement.model.mapSupport.reason}</div>
            )}
            {model3d && model3dStatus.message && (
              <div style={model3dStatus.state === 'error' ? styles.error
                : model3dStatus.state === 'warning' ? styles.warning
                  : model3dStatus.state === 'ready' ? styles.success : styles.helper}>
                {model3dStatus.message}
              </div>
            )}
            {(placement.checks.warnings || []).map(warning => <div key={warning} style={styles.warning}>{warning}</div>)}
          </>
        )}
        {!placement && !placementLoading && !placementError && (
          <p style={{ ...styles.helper, fontSize: '11px' }}>
            {tr('Check the placement to see the anchor, the convergence and how far the model misses a survey control point.')}
          </p>
        )}
      </div>

      <div style={styles.card}>
        <h3 style={{ marginTop: 0 }}>{tr("Alignment pairs")}</h3>
        <p style={{ ...styles.helper, marginTop: 0 }}>
          {tr('Each pair gives the same point in model easting/northing and as a survey control point. At least three pairs are needed; more pairs make the residuals meaningful.')}
        </p>
        {availableControls.length === 0 ? (
          <p style={styles.helper}>
            {controls.length === 0
              ? tr('No survey control points yet. Import them in the Survey GIS tab.')
              : tr('Every survey control point already has an alignment pair.')}
          </p>
        ) : (
          <>
            <label style={styles.label}>{tr('Survey control point')}</label>
            <select
              id="alignment-point"
              value={pair.controlPointId}
              onChange={event => setPair(current => ({ ...current, controlPointId: event.target.value }))}
              style={{ ...styles.input, width: '100%' }}
            >
              <option value="">{tr('-- choose point --')}</option>
              {availableControls.map(control => (
                <option key={control.id} value={control.id}>{control.name}</option>
              ))}
            </select>
            <div style={styles.row}>
              <Field id="alignment-model-east" label={tr('Model easting')} value={pair.modelEast} onChange={value => setPair(current => ({ ...current, modelEast: value }))} />
              <Field id="alignment-model-north" label={tr('Model northing')} value={pair.modelNorth} onChange={value => setPair(current => ({ ...current, modelNorth: value }))} />
            </div>
            <Field id="alignment-model-up" label={tr('Model height (optional)')} value={pair.modelUp} onChange={value => setPair(current => ({ ...current, modelUp: value }))} />
            <button id="alignment-add" onClick={addPair} style={{ ...styles.button, marginTop: '8px' }}>{tr('Add pair')}</button>
          </>
        )}

        {points.length > 0 && (
          <div style={{ overflowX: 'auto', marginTop: '10px' }}>
            <table style={styles.table}>
              <thead>
                <tr>
                  <th style={styles.th}>{tr('Point')}</th>
                  <th style={styles.th}>{tr('Model E / N / H')}</th>
                  <th style={styles.th}>{tr('Survey lon / lat')}</th>
                  <th style={styles.th}>{tr('Projected EPSG:32637 E / N (m)')}</th>
                  <th style={styles.th} />
                </tr>
              </thead>
              <tbody ref={pairsListRef}>
                {pairRows.map(pair => (
                  <tr key={pair.id}>
                    <td style={styles.td}>{pair.pointName}</td>
                    <td style={styles.td}>
                      {show(pair.modelEast, 3)} / {show(pair.modelNorth, 3)} / {show(pair.modelUp, 3)}
                    </td>
                    <td style={styles.td}>{show(pair.longitude, 6)} / {show(pair.latitude, 6)}</td>
                    <td style={styles.td}>
                      {pair.utm37 ? `${show(pair.utm37.easting, 3)} / ${show(pair.utm37.northing, 3)}` : '—'}
                    </td>
                    <td style={styles.td}>
                      <button
                        id={`alignment-delete-${pair.id}`}
                        onClick={() => removePair(pair.id)}
                        style={{ ...styles.buttonSmall, color: 'var(--danger)' }}
                        aria-label={`Remove alignment pair for ${pair.pointName}`}
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div style={{ marginTop: '10px', borderTop: '1px solid var(--line)', paddingTop: '9px' }}>
          <button
            id="alignment-fit"
            onClick={runFit}
            disabled={fitting || points.length < 3 || !georef?.configured}
            style={styles.button}
          >
            {fitting ? tr('Calculating…') : tr('Analyse fit')}
          </button>
          <p style={{ ...styles.helper, fontSize: '11px' }}>
            Uses the saved CRS and saved pairs. {points.length < 3 ? `Add ${3 - points.length} more pair(s).` : tr('Save any CRS change before fitting.')}
          </p>
        </div>
      </div>

      {fit && (
        <div style={styles.card} id="alignment-result">
          <h3 style={{ marginTop: 0 }}>{tr("Fit result")}</h3>
          <div style={styles.summary}>
            <div style={styles.metric}>
              <div style={styles.metricValue}>{fit.pairCount}</div>
              <div style={styles.metricLabel}>{tr('Pairs')}</div>
            </div>
            <div style={styles.metric}>
              <div style={styles.metricValue}>{show(fit.rms, 4)} m</div>
              <div style={styles.metricLabel}>RMS</div>
            </div>
            <div style={styles.metric}>
              <div style={styles.metricValue}>{show(fit.maxResidual, 4)} m</div>
              <div style={styles.metricLabel}>{tr('Max residual')}</div>
            </div>
          </div>
          <div style={styles.fitRow}><span>{tr('Rotation')}</span><strong>{show(fit.rotationDeg, 6)}°</strong></div>
          <div style={styles.fitRow}><span>{tr('Scale')}</span><strong>{show(fit.scale, 9)}</strong></div>
          <div style={styles.fitRow}><span>{tr('Anchor')}</span><strong>{show(fit.anchor.lat, 8)}, {show(fit.anchor.lon, 8)}</strong></div>
          <div style={styles.fitRow}><span>{tr('Model origin')}</span><strong>{show(fit.modelOrigin.east, 3)}, {show(fit.modelOrigin.north, 3)}</strong></div>
          <div style={styles.fitRow}><span>{tr('Height offset')}</span><strong>{fit.zOffset === null ? 'not fitted' : `${show(fit.zOffset, 4)} m`}</strong></div>
          {fit.vertical && (
            <p style={styles.helper}>
              Vertical: {fit.vertical.pairCount} pair(s), RMS {show(fit.vertical.rms, 4)} m.
            </p>
          )}
          {(fit.warnings || []).map(warning => <div key={warning} style={styles.warning}>{warning}</div>)}

          <div style={{ overflowX: 'auto', marginTop: '8px' }}>
            <table style={styles.table}>
              <thead>
                <tr>
                  <th style={styles.th}>{tr('Point')}</th>
                  <th style={styles.th}>ΔE</th>
                  <th style={styles.th}>ΔN</th>
                  <th style={styles.th}>{tr('Residual')}</th>
                </tr>
              </thead>
              <tbody>
                {fit.residuals.map(item => (
                  <tr key={item.id}>
                    <td style={styles.td}>{item.pointName}</td>
                    <td style={styles.td}>{show(item.dx, 4)}</td>
                    <td style={styles.td}>{show(item.dy, 4)}</td>
                    <td style={styles.td}>{show(item.distance, 4)} m</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '10px' }}>
            <button id="alignment-apply" onClick={applyFit} disabled={applying} style={styles.button}>
              {applying ? tr('Applying…') : tr('Apply fit')}
            </button>
            <button onClick={() => setFit(null)} style={styles.buttonSmall}>{tr('Discard preview')}</button>
          </div>
          <p style={{ ...styles.helper, fontSize: '11px' }}>
            {tr('Apply saves the fitted anchor, rotation, scale and height offset only. It does not move, rotate or re-project any dataset.')}
          </p>
        </div>
      )}
    </div>
  );
}
