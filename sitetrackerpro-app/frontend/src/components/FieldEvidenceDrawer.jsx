import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import Icon from '../ui/Icon';
import './FieldEvidenceDrawer.css';

/**
 * Field Evidence & Site Log.
 *
 * The on-site half of the evidence module: a camera-first drawer that works one-handed at 390px,
 * geotags from the browser (or from the photo's EXIF, which the server reads when the phone has no
 * location permission), and shows every item back with its GPS, capture time and SHA-256.
 *
 * Two things it deliberately does not do: it never builds a public URL, and it never trusts the
 * file name. Uploads go to the authenticated API, which checks the bytes before storing them.
 */

const API_URL = process.env.REACT_APP_API_URL || '';

const ENTITY_OPTIONS = [
  { value: 'delivery', label: 'Delivery note', list: 'deliveries', hint: 'Waybill or material arrival photo' },
  { value: 'certificate', label: 'Payment certificate proof', list: null, hint: 'Site photo backing the claim' },
  { value: 'machinery_log', label: 'Machine hour meter', list: 'machinery', hint: 'The meter reading, not the machine' },
  { value: 'safety_incident', label: 'Safety incident', list: 'safety-incidents', hint: 'The hazard as found' },
  { value: 'site_diary', label: 'Site diary', list: null, hint: 'Progress, weather, visitors' }
];

const EAT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Addis_Ababa',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit'
});

function eat(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : EAT.format(date) + ' EAT';
}

function sizeLabel(bytes) {
  if (!bytes && bytes !== 0) return '';
  if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

/**
 * Thumbnails for local storage come from an authenticated endpoint, so an <img src> would be a
 * 401. They are fetched once with the token and turned into an object URL, then released.
 */
function EvidenceThumb({ item, token }) {
  const [src, setSrc] = useState(item.url && !item.url.startsWith('/api/') ? item.url : null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let revoke = null;
    let cancelled = false;
    if (item.url && !item.url.startsWith('/api/')) {
      setSrc(item.url);
      return undefined;
    }
    if (!item.mimeType || !item.mimeType.startsWith('image/')) return undefined;

    axios
      .get(`${API_URL}${item.url}`, { headers: { Authorization: `Bearer ${token}` }, responseType: 'blob' })
      .then(response => {
        if (cancelled) return;
        const objectUrl = URL.createObjectURL(response.data);
        revoke = objectUrl;
        setSrc(objectUrl);
      })
      .catch(() => !cancelled && setFailed(true));

    return () => {
      cancelled = true;
      if (revoke) URL.revokeObjectURL(revoke);
    };
  }, [item.id, item.url, item.mimeType, token]);

  if (src) return <img className="evidence-thumb-img" src={src} alt={item.caption || item.originalFilename || 'Evidence'} loading="lazy" />;

  return (
    <div className="evidence-thumb-fallback" aria-hidden="true">
      <Icon name={item.mimeType === 'application/pdf' ? 'file' : failed ? 'x' : 'camera'} size={20} />
    </div>
  );
}

export default function FieldEvidenceDrawer({ token, projectId, projectName, open, onClose }) {
  const [entityType, setEntityType] = useState('site_diary');
  const [entityId, setEntityId] = useState('');
  const [entities, setEntities] = useState([]);
  const [caption, setCaption] = useState('');
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [gps, setGps] = useState(null);
  const [gpsState, setGpsState] = useState('idle');
  const [items, setItems] = useState([]);
  const [listState, setListState] = useState('idle');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const fileRef = useRef(null);

  const selectedEntity = useMemo(() => ENTITY_OPTIONS.find(option => option.value === entityType), [entityType]);
  const needsEntity = entityType !== 'site_diary';

  const auth = useMemo(() => ({ headers: { Authorization: `Bearer ${token}` } }), [token]);

  const loadEvidence = useCallback(async () => {
    if (!projectId) return;
    setListState('loading');
    try {
      const response = await axios.get(`${API_URL}/api/projects/${projectId}/evidence`, auth);
      setItems(response.data.evidence || []);
      setListState('ready');
    } catch (err) {
      const status = err.response && err.response.status;
      setListState('error');
      setError(
        status === 403 && err.response.data && err.response.data.code === 'tier_feature_locked'
          ? 'Field evidence is part of the ' + (err.response.data.requiredTier || 'premium') + ' plan.'
          : 'The site log could not be loaded.'
      );
    }
  }, [projectId, auth]);

  useEffect(() => {
    if (open) loadEvidence();
  }, [open, loadEvidence]);

  // Ask for the position as soon as the drawer opens: on site the fix takes a few seconds and the
  // photo is taken before it lands, so the badge fills in behind the picker.
  useEffect(() => {
    if (!open || !navigator.geolocation) return undefined;
    let cancelled = false;
    setGpsState('locating');
    navigator.geolocation.getCurrentPosition(
      position => {
        if (cancelled) return;
        setGps({
          lat: Number(position.coords.latitude.toFixed(7)),
          lng: Number(position.coords.longitude.toFixed(7)),
          accuracy: position.coords.accuracy ? Number(position.coords.accuracy.toFixed(2)) : null
        });
        setGpsState('ready');
      },
      () => !cancelled && setGpsState('denied'),
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 }
    );
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Which rows this evidence can attach to, loaded only for the type that has a table.
  useEffect(() => {
    let cancelled = false;
    setEntityId('');
    setEntities([]);
    if (!open || !selectedEntity || !selectedEntity.list) return undefined;

    const path = selectedEntity.list === 'machinery'
      ? `/api/machinery/logs/${projectId}`
      : `/api/projects/${projectId}/${selectedEntity.list}`;

    axios
      .get(`${API_URL}${path}`, auth)
      .then(response => {
        if (cancelled) return;
        const rows = response.data.logs || response.data.items || [];
        setEntities(rows.slice(0, 50));
      })
      .catch(() => !cancelled && setEntities([]));

    return () => {
      cancelled = true;
    };
  }, [open, selectedEntity, projectId, auth]);

  useEffect(() => {
    if (!file) return undefined;
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  function pickFile(event) {
    const chosen = event.target.files && event.target.files[0];
    setError(null);
    setNotice(null);
    if (!chosen) return;
    if (chosen.size > 15 * 1024 * 1024) {
      setError('Files are limited to 15 MB.');
      return;
    }
    setFile(chosen);
  }

  function reset() {
    setFile(null);
    setCaption('');
    setEntityId('');
    if (fileRef.current) fileRef.current.value = '';
  }

  async function upload() {
    if (!file || busy) return;
    if (needsEntity && !entityId) {
      setError('Choose the ' + selectedEntity.label.toLowerCase() + ' this belongs to.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);

    const form = new FormData();
    form.append('file', file);
    form.append('entityType', entityType);
    if (needsEntity) form.append('entityId', String(entityId));
    if (caption.trim()) form.append('caption', caption.trim());
    form.append('capturedAt', new Date().toISOString());
    if (gps) {
      form.append('gpsLat', String(gps.lat));
      form.append('gpsLng', String(gps.lng));
      if (gps.accuracy !== null) form.append('gpsAccuracy', String(gps.accuracy));
    }

    try {
      const response = await axios.post(`${API_URL}/api/projects/${projectId}/evidence`, form, {
        headers: { Authorization: `Bearer ${token}` },
        timeout: 120000
      });
      const created = response.data.evidence;
      setItems(current => [{ ...created, url: response.data.previewUrl || '/api/evidence/' + created.id + '/file', verified: true }, ...current]);
      setNotice('Stored. SHA-256 ' + String(response.data.sha256).slice(0, 12) + '…');
      reset();
      // A machinery photo should land on the log it belongs to, not just in the gallery.
      if (entityType === 'machinery_log' && created.entityId) {
        axios
          .patch(`${API_URL}/api/projects/${projectId}/machinery-logs/${created.entityId}/evidence`, { evidenceId: created.id }, auth)
          .catch(() => setNotice('Stored, but the hour-meter photo could not be linked to the machine log.'));
      }
    } catch (err) {
      const data = (err.response && err.response.data) || {};
      setError(data.error || 'The upload failed. Check the connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  if (!open) return null;

  return (
    <aside className="drawer evidence-drawer" role="dialog" aria-label="Field evidence">
      <header className="drawer-head">
        <div className="drawer-head-copy">
          <h3>Field evidence</h3>
          <div className="drawer-sub">
            <Icon name="mapPin" size={12} />
            {projectName || 'Project ' + projectId} · {items.length} item{items.length === 1 ? '' : 's'}
          </div>
        </div>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Close field evidence">
          <Icon name="x" size={16} />
        </button>
      </header>

      <div className="drawer-body evidence-body">
        <section className="evidence-capture">
          <label className="evidence-picker">
            <input
              ref={fileRef}
              type="file"
              accept="image/*,application/pdf"
              capture="environment"
              onChange={pickFile}
              aria-label="Take or choose a photo"
            />
            {preview && file && file.type.startsWith('image/') ? (
              <img src={preview} alt="Selected evidence" className="evidence-preview" />
            ) : (
              <span className="evidence-picker-empty">
                <Icon name={file ? 'file' : 'camera'} size={22} />
                {file ? file.name : 'Take photo or choose a file'}
              </span>
            )}
          </label>
          {file && (
            <div className="evidence-file-meta">
              <span>{sizeLabel(file.size)}</span>
              <button type="button" className="link-btn" onClick={reset}>
                Remove
              </button>
            </div>
          )}

          <div className="evidence-field">
            <span className="evidence-label">Attach to</span>
            <div className="evidence-entity-grid">
              {ENTITY_OPTIONS.map(option => (
                <button
                  key={option.value}
                  type="button"
                  className={'evidence-chip' + (entityType === option.value ? ' is-active' : '')}
                  onClick={() => setEntityType(option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <p className="evidence-hint">{selectedEntity && selectedEntity.hint}</p>
          </div>

          {needsEntity && (
            <div className="evidence-field">
              <label className="evidence-label" htmlFor="evidence-entity">
                Which {selectedEntity.label.toLowerCase()}
              </label>
              {entities.length > 0 ? (
                <select id="evidence-entity" value={entityId} onChange={event => setEntityId(event.target.value)}>
                  <option value="">Choose one…</option>
                  {entities.map(row => (
                    <option key={row.id} value={row.id}>
                      #{row.id} {row.material || row.description || row.work_date || row.name || row.role || ''}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id="evidence-entity"
                  type="number"
                  min="1"
                  inputMode="numeric"
                  placeholder="Record number, e.g. 12"
                  value={entityId}
                  onChange={event => setEntityId(event.target.value)}
                />
              )}
              <p className="evidence-hint">The record must already be on this project.</p>
            </div>
          )}

          <div className="evidence-field">
            <label className="evidence-label" htmlFor="evidence-caption">
              Caption
            </label>
            <input
              id="evidence-caption"
              type="text"
              maxLength={280}
              placeholder="Cement delivery, 40 bags"
              value={caption}
              onChange={event => setCaption(event.target.value)}
            />
          </div>

          <div className="evidence-geo" aria-live="polite">
            <Icon name="mapPin" size={13} />
            {gpsState === 'locating' && 'Getting your position…'}
            {gpsState === 'ready' && gps && (
              <span>
                {gps.lat.toFixed(5)}, {gps.lng.toFixed(5)}
                {gps.accuracy !== null ? ' · ±' + Math.round(gps.accuracy) + ' m' : ''}
              </span>
            )}
            {gpsState === 'denied' && 'No location permission — a geotagged photo still carries its position.'}
            {gpsState === 'idle' && 'Location not requested'}
          </div>

          {error && <p className="evidence-error" role="alert">{error}</p>}
          {notice && <p className="evidence-notice">{notice}</p>}

          <button type="button" className="btn btn-primary evidence-submit" onClick={upload} disabled={!file || busy}>
            <Icon name="upload" size={14} />
            {busy ? 'Uploading…' : 'Store evidence'}
          </button>
        </section>

        <section className="evidence-gallery-wrap">
          <div className="evidence-gallery-head">
            <h4>Site log</h4>
            <button type="button" className="link-btn" onClick={loadEvidence} disabled={listState === 'loading'}>
              {listState === 'loading' ? 'Refreshing…' : 'Refresh'}
            </button>
          </div>

          {listState === 'ready' && items.length === 0 && (
            <p className="evidence-empty">No evidence yet. The first photo you store appears here with its GPS and hash.</p>
          )}

          <div className="evidence-gallery">
            {items.map(item => (
              <article key={item.id} className="evidence-card">
                <EvidenceThumb item={item} token={token} />
                <div className="evidence-card-body">
                  <div className="evidence-card-title">{item.caption || item.originalFilename || 'Evidence #' + item.id}</div>
                  <div className="evidence-badges">
                    {item.gps ? (
                      <span className="evidence-badge evidence-badge-gps" title={item.gps.accuracyM ? '±' + Math.round(item.gps.accuracyM) + ' m' : 'GPS'}>
                        <Icon name="mapPin" size={11} />
                        {item.gps.lat.toFixed(4)}, {item.gps.lng.toFixed(4)}
                      </span>
                    ) : (
                      <span className="evidence-badge">No GPS</span>
                    )}
                    {item.verified && (
                      <span className="evidence-badge evidence-badge-ok" title={'SHA-256 ' + item.sha256}>
                        <Icon name="shield" size={11} />
                        {String(item.sha256).slice(0, 8)}
                      </span>
                    )}
                  </div>
                  <div className="evidence-card-time">{eat(item.capturedAt || item.createdAt)}</div>
                  <div className="evidence-card-actions">
                    <a href={item.url} target="_blank" rel="noreferrer" className="link-btn">
                      Open
                    </a>
                    <span>{sizeLabel(item.fileSizeBytes)}</span>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </section>
      </div>
    </aside>
  );
}
