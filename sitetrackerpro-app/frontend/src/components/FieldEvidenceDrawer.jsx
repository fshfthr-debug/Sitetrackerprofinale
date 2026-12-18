import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import Icon from '../ui/Icon';
import {
  getOfflineStatus,
  mergeQueuedRecords,
  queueEvidence,
  queueRecord,
  queuedEvidenceForProject,
  readOfflineCache,
  removeOfflineItem,
  subscribeOfflineStatus,
  updateQueuedRecord,
  writeOfflineCache
} from '../offline/fieldSync';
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

const RECORD_TYPES = {
  deliveries: {
    key: 'deliveries',
    label: 'Deliveries',
    singular: 'delivery',
    endpoint: 'deliveries',
    fields: [
      { name: 'material', label: 'Material', type: 'text', placeholder: 'Cement, 40 bags', maxLength: 255, wide: true },
      { name: 'quantity', label: 'Quantity', type: 'number', min: 0, step: '0.01', placeholder: '0.00' },
      { name: 'delivery_date', label: 'Delivery date', type: 'date' },
      { name: 'status', label: 'Status', type: 'select', options: ['Pending', 'In transit', 'Delivered', 'Partially delivered', 'Rejected'], wide: true }
    ]
  },
  workers: {
    key: 'workers',
    label: 'Workers',
    singular: 'worker',
    endpoint: 'workers',
    fields: [
      { name: 'name', label: 'Name', type: 'text', placeholder: 'Full name', maxLength: 255, required: true, wide: true },
      { name: 'role', label: 'Role', type: 'text', placeholder: 'Mason, foreman, surveyor', maxLength: 100 },
      { name: 'hire_date', label: 'Hire date', type: 'date' }
    ]
  },
  safety: {
    key: 'safety',
    label: 'Safety incidents',
    singular: 'incident',
    endpoint: 'safety-incidents',
    fields: [
      { name: 'description', label: 'Description', type: 'textarea', placeholder: 'What happened?', maxLength: 4000, required: true, wide: true },
      { name: 'incident_date', label: 'Incident date', type: 'date' },
      { name: 'severity', label: 'Severity', type: 'select', options: ['Low', 'Medium', 'High', 'Critical'] }
    ]
  }
};

const EMPTY_RECORD_FORM = {
  deliveries: { material: '', quantity: '', delivery_date: '', status: '' },
  workers: { name: '', role: '', hire_date: '' },
  safety: { description: '', incident_date: '', severity: '' }
};

function recordDate(value) {
  if (!value) return '';
  const text = String(value);
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : '';
}

function recordSummary(type, row) {
  if (type === 'deliveries') {
    const quantity = row.quantity === null || row.quantity === undefined || row.quantity === '' ? '' : Number(row.quantity).toLocaleString();
    return {
      title: row.material || 'Delivery #' + row.id,
      meta: [recordDate(row.delivery_date), row.status].filter(Boolean).join(' · ') || 'No date or status',
      badges: [quantity ? quantity : '', row.evidence_count > 0 ? row.evidence_count + ' evidence' : ''].filter(Boolean)
    };
  }
  if (type === 'workers') {
    return {
      title: row.name || 'Worker #' + row.id,
      meta: [row.role, recordDate(row.hire_date) ? 'Hired ' + recordDate(row.hire_date) : ''].filter(Boolean).join(' · ') || 'No role or hire date',
      badges: []
    };
  }
  return {
    title: row.description || 'Safety incident #' + row.id,
    meta: [recordDate(row.incident_date), row.severity].filter(Boolean).join(' · ') || 'No date or severity',
    badges: [row.evidence_count > 0 ? row.evidence_count + ' evidence' : ''].filter(Boolean)
  };
}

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
    if (item.localBlob) {
      const objectUrl = URL.createObjectURL(item.localBlob);
      setSrc(objectUrl);
      setFailed(false);
      return () => URL.revokeObjectURL(objectUrl);
    }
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
  }, [item.id, item.url, item.mimeType, item.localBlob, token]);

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
  const [entitiesVersion, setEntitiesVersion] = useState(0);
  const [caption, setCaption] = useState('');
  const [recordType, setRecordType] = useState('deliveries');
  const [records, setRecords] = useState({ deliveries: [], workers: [], safety: [] });
  const [recordsState, setRecordsState] = useState({ deliveries: 'idle', workers: 'idle', safety: 'idle' });
  const [recordForm, setRecordForm] = useState(null);
  const [recordBusy, setRecordBusy] = useState(false);
  const [deletingId, setDeletingId] = useState(null);
  const [recordError, setRecordError] = useState(null);
  const [recordNotice, setRecordNotice] = useState(null);
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [gps, setGps] = useState(null);
  const [gpsState, setGpsState] = useState('idle');
  const [items, setItems] = useState([]);
  const [listState, setListState] = useState('idle');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [offline, setOffline] = useState(getOfflineStatus);
  const fileRef = useRef(null);

  useEffect(() => subscribeOfflineStatus(setOffline), []);

  const selectedEntity = useMemo(() => ENTITY_OPTIONS.find(option => option.value === entityType), [entityType]);
  const needsEntity = entityType !== 'site_diary';

  const auth = useMemo(() => ({ headers: { Authorization: `Bearer ${token}` } }), [token]);

  const pendingEvidence = useMemo(() => (
    queuedEvidenceForProject(offline.items, projectId).map(item => ({
      id: 'offline-' + item.id,
      offline: true,
      queueId: item.id,
      entityType: item.entityType,
      entityId: item.entityId,
      caption: item.caption,
      originalFilename: item.fileName,
      mimeType: item.mimeType,
      fileSizeBytes: item.fileSizeBytes,
      capturedAt: item.capturedAt,
      gps: item.gps ? { lat: item.gps.lat, lng: item.gps.lng, accuracyM: item.gps.accuracy } : null,
      url: null,
      localBlob: item.file,
      status: item.status,
      syncError: item.lastError
    }))
  ), [offline.items, projectId]);

  const displayedEvidence = useMemo(() => pendingEvidence.concat(items), [pendingEvidence, items]);
  const displayedRecords = useMemo(() => (
    mergeQueuedRecords(records[recordType] || [], offline.items, projectId, recordType)
  ), [records, recordType, offline.items, projectId]);
  const recordCounts = useMemo(() => ({
    deliveries: mergeQueuedRecords(records.deliveries, offline.items, projectId, 'deliveries').length,
    workers: mergeQueuedRecords(records.workers, offline.items, projectId, 'workers').length,
    safety: mergeQueuedRecords(records.safety, offline.items, projectId, 'safety').length
  }), [records, offline.items, projectId]);

  const loadEvidence = useCallback(async () => {
    if (!projectId) return;
    setListState('loading');
    try {
      const response = await axios.get(`${API_URL}/api/projects/${projectId}/evidence`, auth);
      const list = response.data.evidence || [];
      setItems(list);
      writeOfflineCache(`evidence:${projectId}`, list);
      setListState('ready');
      setError(null);
    } catch (err) {
      const cached = readOfflineCache(`evidence:${projectId}`);
      if (Array.isArray(cached)) {
        setItems(cached);
        setListState('ready');
        setError(null);
        return;
      }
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
  }, [open, selectedEntity, projectId, auth, entitiesVersion]);

  const loadRecords = useCallback(async typeKey => {
    if (!projectId) return;
    const config = RECORD_TYPES[typeKey];
    if (!config) return;
    setRecordsState(current => ({ ...current, [typeKey]: 'loading' }));
    try {
      const response = await axios.get(`${API_URL}/api/projects/${projectId}/${config.endpoint}`, auth);
      const list = response.data.items || [];
      setRecords(current => ({ ...current, [typeKey]: list }));
      writeOfflineCache(`records:${projectId}:${typeKey}`, list);
      setRecordsState(current => ({ ...current, [typeKey]: 'ready' }));
      setRecordError(null);
    } catch (err) {
      const cached = readOfflineCache(`records:${projectId}:${typeKey}`);
      if (Array.isArray(cached)) {
        setRecords(current => ({ ...current, [typeKey]: cached }));
        setRecordsState(current => ({ ...current, [typeKey]: 'ready' }));
        setRecordError(null);
        return;
      }
      setRecordsState(current => ({ ...current, [typeKey]: 'error' }));
      const data = (err.response && err.response.data) || {};
      setRecordError(data.error || 'The ' + config.label.toLowerCase() + ' list could not be loaded.');
    }
  }, [projectId, auth]);

  useEffect(() => {
    if (open) loadRecords(recordType);
  }, [open, recordType, loadRecords]);

  useEffect(() => {
    setRecords({ deliveries: [], workers: [], safety: [] });
    setRecordsState({ deliveries: 'idle', workers: 'idle', safety: 'idle' });
    setRecordForm(null);
    setRecordError(null);
    setRecordNotice(null);
  }, [projectId]);

  // When the background queue finishes an item for this project, refresh the lists so the
  // waiting card turns into the stored record without the operator reopening the drawer.
  useEffect(() => {
    const onSynced = event => {
      const item = event.detail && event.detail.item;
      if (!open || !item || Number(item.projectId) !== Number(projectId)) return;
      if (item.kind === 'evidence') {
        loadEvidence();
        setNotice('Offline evidence synced to the server.');
      } else if (item.recordType) {
        loadRecords(item.recordType);
        setNotice('Offline site record synced to the server.');
      }
    };
    window.addEventListener('stp:field-synced', onSynced);
    return () => window.removeEventListener('stp:field-synced', onSynced);
  }, [open, projectId, loadEvidence, loadRecords]);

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

  function switchRecordType(nextType) {
    setRecordType(nextType);
    setRecordForm(null);
    setRecordError(null);
    setRecordNotice(null);
  }

  function openCreateRecord() {
    setRecordError(null);
    setRecordNotice(null);
    setRecordForm({ mode: 'create', id: null, values: { ...EMPTY_RECORD_FORM[recordType] } });
  }

  function openEditRecord(row) {
    const config = RECORD_TYPES[recordType];
    const values = {};
    config.fields.forEach(field => {
      const raw = row[field.name];
      if (raw === null || raw === undefined) values[field.name] = '';
      else if (field.type === 'date') values[field.name] = recordDate(raw);
      else values[field.name] = String(raw);
    });
    setRecordError(null);
    setRecordNotice(null);
    setRecordForm({ mode: 'edit', id: row.id, queueId: row.queueId || null, values });
  }

  function setRecordField(name, value) {
    setRecordForm(current => (current ? { ...current, values: { ...current.values, [name]: value } } : current));
  }

  async function saveRecord(event) {
    if (event && event.preventDefault) event.preventDefault();
    if (!recordForm || recordBusy) return;
    const config = RECORD_TYPES[recordType];
    const values = recordForm.values;
    if (recordType === 'workers' && !String(values.name || '').trim()) {
      setRecordError('A worker needs a name.');
      return;
    }
    if (recordType === 'safety' && !String(values.description || '').trim()) {
      setRecordError('Describe what happened.');
      return;
    }
    const payload = { ...values };
    if (recordType === 'deliveries') {
      payload.quantity = values.quantity === '' || values.quantity === null || values.quantity === undefined ? null : Number(values.quantity);
      if (payload.quantity !== null && (!Number.isFinite(payload.quantity) || payload.quantity < 0)) {
        setRecordError('Quantity must be a number.');
        return;
      }
    }
    config.fields.filter(field => field.type === 'date').forEach(field => {
      payload[field.name] = values[field.name] || null;
    });

    setRecordBusy(true);
    setRecordError(null);
    setRecordNotice(null);

    const saveOffline = async () => {
      if (recordForm.mode === 'edit' && recordForm.id !== null && recordForm.id !== undefined) {
        await queueRecord({
          projectId,
          projectName,
          recordType,
          method: 'PATCH',
          recordId: recordForm.id,
          payload
        });
      } else {
        await queueRecord({ projectId, projectName, recordType, method: 'POST', payload });
      }
      setRecordNotice('Saved on this device. It will sync when you reconnect.');
      setRecordForm(null);
      setEntitiesVersion(value => value + 1);
    };

    if (recordForm.mode === 'edit' && recordForm.queueId) {
      await updateQueuedRecord(recordForm.queueId, payload);
      setRecordNotice('Saved on this device. It will sync when you reconnect.');
      setRecordForm(null);
      setRecordBusy(false);
      return;
    }

    const offlineNow = !offline.online || (typeof navigator !== 'undefined' && navigator.onLine === false);
    if (offlineNow) {
      try {
        await saveOffline();
      } catch (err) {
        setRecordError(err.message || 'The ' + config.singular + ' could not be saved on this device.');
      } finally {
        setRecordBusy(false);
      }
      return;
    }

    try {
      const response = recordForm.mode === 'edit'
        ? await axios.patch(`${API_URL}/api/projects/${projectId}/${config.endpoint}/${recordForm.id}`, payload, auth)
        : await axios.post(`${API_URL}/api/projects/${projectId}/${config.endpoint}`, payload, auth);
      const saved = response.data.item;
      setRecords(current => {
        const list = current[recordType] || [];
        const exists = list.some(row => row.id === saved.id);
        const nextList = exists
          ? list.map(row => (row.id === saved.id ? { ...row, ...saved, evidence_count: row.evidence_count || 0 } : row))
          : [{ ...saved, evidence_count: 0 }, ...list];
        writeOfflineCache(`records:${projectId}:${recordType}`, nextList);
        return { ...current, [recordType]: nextList };
      });
      setRecordNotice(config.singular.charAt(0).toUpperCase() + config.singular.slice(1) + ' saved.');
      setRecordForm(null);
      setEntitiesVersion(value => value + 1);
    } catch (err) {
      const status = err.response && err.response.status;
      if (!status || status === 408 || status === 429 || status >= 500) {
        try {
          await saveOffline();
          return;
        } catch (queueErr) {
          setRecordError(queueErr.message || 'The ' + config.singular + ' could not be saved on this device.');
          return;
        }
      }
      const data = (err.response && err.response.data) || {};
      setRecordError(data.error || 'The ' + config.singular + ' could not be saved.');
    } finally {
      setRecordBusy(false);
    }
  }

  async function deleteRecord(row) {
    const config = RECORD_TYPES[recordType];
    if (!window.confirm('Delete this ' + config.singular + '?')) return;
    setDeletingId(row.id);
    setRecordError(null);
    setRecordNotice(null);

    if (row.offline && row.queueId && String(row.id).startsWith('offline-')) {
      await removeOfflineItem(row.queueId);
      if (recordForm && recordForm.id === row.id) setRecordForm(null);
      setRecordNotice('Removed from this device.');
      setDeletingId(null);
      return;
    }

    const removeLocal = () => {
      setRecords(current => {
        const nextList = (current[recordType] || []).filter(item => item.id !== row.id);
        writeOfflineCache(`records:${projectId}:${recordType}`, nextList);
        return { ...current, [recordType]: nextList };
      });
      if (recordForm && recordForm.id === row.id) setRecordForm(null);
      setEntitiesVersion(value => value + 1);
    };

    const deleteOffline = async () => {
      await queueRecord({
        projectId,
        projectName,
        recordType,
        method: 'DELETE',
        recordId: row.id
      });
      if (recordForm && recordForm.id === row.id) setRecordForm(null);
      setRecordNotice('Delete saved on this device. It will sync when you reconnect.');
      setEntitiesVersion(value => value + 1);
    };

    const offlineNow = !offline.online || (typeof navigator !== 'undefined' && navigator.onLine === false);
    if (offlineNow) {
      try {
        await deleteOffline();
      } catch (err) {
        setRecordError(err.message || 'The ' + config.singular + ' could not be deleted on this device.');
      } finally {
        setDeletingId(null);
      }
      return;
    }

    try {
      await axios.delete(`${API_URL}/api/projects/${projectId}/${config.endpoint}/${row.id}`, auth);
      removeLocal();
      setRecordNotice(config.singular.charAt(0).toUpperCase() + config.singular.slice(1) + ' deleted.');
    } catch (err) {
      const status = err.response && err.response.status;
      if (!status || status === 408 || status === 429 || status >= 500) {
        try {
          await deleteOffline();
          return;
        } catch (queueErr) {
          setRecordError(queueErr.message || 'The ' + config.singular + ' could not be deleted on this device.');
          return;
        }
      }
      const data = (err.response && err.response.data) || {};
      setRecordError(data.error || 'The ' + config.singular + ' could not be deleted.');
    } finally {
      setDeletingId(null);
    }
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

    const queueCurrent = async () => {
      await queueEvidence({
        projectId,
        projectName,
        file,
        entityType,
        entityId: needsEntity ? entityId : null,
        caption: caption.trim(),
        gps
      });
      setNotice('Saved on this device. It will sync when you reconnect.');
      reset();
    };

    const offlineNow = !offline.online || (typeof navigator !== 'undefined' && navigator.onLine === false);
    if (offlineNow) {
      try {
        await queueCurrent();
      } catch (err) {
        setError(err.message || 'The evidence could not be saved on this device.');
      } finally {
        setBusy(false);
      }
      return;
    }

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
      setItems(current => {
        const nextList = [{ ...created, url: response.data.previewUrl || '/api/evidence/' + created.id + '/file', verified: true }, ...current];
        writeOfflineCache(`evidence:${projectId}`, nextList);
        return nextList;
      });
      setNotice('Stored. SHA-256 ' + String(response.data.sha256).slice(0, 12) + '…');
      reset();
      // A machinery photo should land on the log it belongs to, not just in the gallery.
      if (entityType === 'machinery_log' && created.entityId) {
        axios
          .patch(`${API_URL}/api/projects/${projectId}/machinery-logs/${created.entityId}/evidence`, { evidenceId: created.id }, auth)
          .catch(() => setNotice('Stored, but the hour-meter photo could not be linked to the machine log.'));
      }
    } catch (err) {
      const status = err.response && err.response.status;
      if (!status || status === 408 || status === 429 || status >= 500) {
        try {
          await queueCurrent();
          return;
        } catch (queueErr) {
          setError(queueErr.message || 'The evidence could not be saved on this device.');
          return;
        }
      }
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
            {projectName || 'Project ' + projectId} · {displayedEvidence.length} item{displayedEvidence.length === 1 ? '' : 's'}
          </div>
        </div>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Close field evidence">
          <Icon name="x" size={16} />
        </button>
      </header>

      <div className="drawer-body evidence-body">
        {!offline.online && (
          <p className="evidence-offline-banner" role="status">
            <Icon name="wifi" size={13} />
            Offline — new evidence and site records are saved on this device and sync when you reconnect.
          </p>
        )}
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
            <Icon name={offline.online ? 'upload' : 'save'} size={14} />
            {busy ? (offline.online ? 'Uploading…' : 'Saving…') : offline.online ? 'Store evidence' : 'Save offline'}
          </button>
        </section>

        <section className="evidence-records" aria-label="Site records">
          <div className="evidence-gallery-head">
            <h4>Site records</h4>
            <button type="button" className="link-btn" onClick={openCreateRecord} disabled={recordBusy}>
              + New {RECORD_TYPES[recordType].singular}
            </button>
          </div>

          <div className="evidence-record-tabs" role="tablist" aria-label="Record type">
            {Object.values(RECORD_TYPES).map(config => (
              <button
                key={config.key}
                type="button"
                role="tab"
                aria-selected={recordType === config.key}
                className={'evidence-record-tab' + (recordType === config.key ? ' is-active' : '')}
                onClick={() => switchRecordType(config.key)}
              >
                {config.label}
                <span>{recordCounts[config.key]}</span>
              </button>
            ))}
          </div>

          {recordError && <p className="evidence-error" role="alert">{recordError}</p>}
          {recordNotice && <p className="evidence-notice">{recordNotice}</p>}

          {recordForm && (
            <form className="evidence-record-form" onSubmit={saveRecord}>
              <div className="evidence-record-form-head">
                <strong>
                  {recordForm.mode === 'edit' ? 'Edit' : 'New'} {RECORD_TYPES[recordType].singular}
                </strong>
                <button type="button" className="link-btn" onClick={() => { setRecordForm(null); setRecordError(null); }}>
                  Cancel
                </button>
              </div>
              <div className="evidence-record-fields">
                {RECORD_TYPES[recordType].fields.map(field => {
                  const value = recordForm.values[field.name] ?? '';
                  return (
                    <label key={field.name} className={'evidence-field' + (field.wide ? ' is-wide' : '')}>
                      <span className="evidence-label">{field.label}{field.required ? ' *' : ''}</span>
                      {field.type === 'textarea' ? (
                        <textarea
                          rows={3}
                          maxLength={field.maxLength}
                          placeholder={field.placeholder}
                          value={value}
                          onChange={event => setRecordField(field.name, event.target.value)}
                          required={field.required}
                        />
                      ) : field.type === 'select' ? (
                        <select
                          value={value}
                          onChange={event => setRecordField(field.name, event.target.value)}
                        >
                          <option value="">Choose…</option>
                          {field.options.map(option => <option key={option} value={option}>{option}</option>)}
                          {value && !field.options.includes(value) && <option value={value}>{value}</option>}
                        </select>
                      ) : (
                        <input
                          type={field.type}
                          min={field.min}
                          step={field.step}
                          maxLength={field.maxLength}
                          placeholder={field.placeholder}
                          value={value}
                          onChange={event => setRecordField(field.name, event.target.value)}
                          required={field.required}
                        />
                      )}
                    </label>
                  );
                })}
              </div>
              <button type="submit" className="btn btn-primary evidence-record-submit" disabled={recordBusy}>
                <Icon name={recordBusy ? 'clock' : 'check'} size={13} />
                {recordBusy ? 'Saving…' : 'Save ' + RECORD_TYPES[recordType].singular}
              </button>
            </form>
          )}

          {recordsState[recordType] === 'loading' && (
            <p className="evidence-empty">Loading {RECORD_TYPES[recordType].label.toLowerCase()}…</p>
          )}
          {recordsState[recordType] === 'ready' && displayedRecords.length === 0 && (
            <p className="evidence-empty">
              No {RECORD_TYPES[recordType].label.toLowerCase()} yet. Use “+ New {RECORD_TYPES[recordType].singular}” to add one.
            </p>
          )}
          {recordsState[recordType] === 'error' && !recordError && (
            <p className="evidence-empty">The {RECORD_TYPES[recordType].label.toLowerCase()} list could not be loaded.</p>
          )}

          <div className="evidence-record-list">
            {displayedRecords.map(row => {
              const summary = recordSummary(recordType, row);
              return (
                <article key={row.id} className="evidence-record-row">
                  <div className="evidence-record-copy">
                    <strong>{summary.title}</strong>
                    <span>{summary.meta}</span>
                    {(summary.badges.length > 0 || row.offline) && (
                      <div className="evidence-badges">
                        {summary.badges.map(badge => <span key={badge} className="evidence-badge">{badge}</span>)}
                        {row.offline && (
                          <span className="evidence-badge evidence-badge-offline">
                            <Icon name="clock" size={10} /> Waiting to sync
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="evidence-record-actions">
                    <button type="button" className="link-btn" onClick={() => openEditRecord(row)} disabled={deletingId === row.id}>
                      Edit
                    </button>
                    <button
                      type="button"
                      className="link-btn evidence-record-delete"
                      onClick={() => deleteRecord(row)}
                      disabled={deletingId === row.id}
                    >
                      {deletingId === row.id ? 'Deleting…' : 'Delete'}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </section>

        <section className="evidence-gallery-wrap">
          <div className="evidence-gallery-head">
            <h4>Site log</h4>
            <button type="button" className="link-btn" onClick={loadEvidence} disabled={listState === 'loading'}>
              {listState === 'loading' ? 'Refreshing…' : 'Refresh'}
            </button>
          </div>

          {listState === 'ready' && displayedEvidence.length === 0 && (
            <p className="evidence-empty">No evidence yet. The first photo you store appears here with its GPS and hash.</p>
          )}

          <div className="evidence-gallery">
            {displayedEvidence.map(item => (
              <article key={item.id} className={`evidence-card${item.offline ? ' is-offline' : ''}`}>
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
                    {item.offline && (
                      <span
                        className={`evidence-badge ${item.status === 'failed' ? 'evidence-badge-failed' : 'evidence-badge-offline'}`}
                        title={item.syncError || 'Saved on this device and waiting to sync'}
                      >
                        <Icon name={item.status === 'failed' ? 'alert' : 'clock'} size={11} />
                        {item.status === 'failed' ? 'Needs attention' : 'Waiting to sync'}
                      </span>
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
                    {item.offline ? (
                      <span>{item.status === 'failed' ? 'Sync failed' : 'On this device'}</span>
                    ) : (
                      <a href={item.url} target="_blank" rel="noreferrer" className="link-btn">
                        Open
                      </a>
                    )}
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
