// ============================================================================
// Offline field capture queue.
//
// Site records and evidence photos are first saved on this device in IndexedDB,
// then sent to the existing API when a connection is available. Every queued
// item carries a client UUID, so a retry after a lost response cannot create a
// second row on the server.
// ============================================================================

import axios from 'axios';

const API_URL = process.env.REACT_APP_API_URL || '';
const DB_NAME = 'sitetrackerpro-offline-v1';
const STORE = 'outbox';
const CACHE_PREFIX = 'stp.offline.cache.';

export const RECORD_ENDPOINTS = {
  deliveries: 'deliveries',
  workers: 'workers',
  safety: 'safety-incidents'
};

const recordNames = {
  deliveries: 'Delivery',
  workers: 'Worker',
  safety: 'Safety incident'
};

const listeners = new Set();
const memoryQueue = new Map();
let queue = [];
let online = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
let syncing = false;
let syncingId = null;
let lastSyncedAt = null;
let initPromise = null;
let networkHooked = false;

function hasIndexedDb() {
  return typeof indexedDB !== 'undefined';
}

function openDb() {
  return new Promise((resolve, reject) => {
    if (!hasIndexedDb()) {
      reject(new Error('IndexedDB is not available.'));
      return;
    }
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Could not open offline storage.'));
  });
}

async function readAllStored() {
  if (!hasIndexedDb()) return Array.from(memoryQueue.values());
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const request = tx.objectStore(STORE).getAll();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error);
    });
  } catch (err) {
    return Array.from(memoryQueue.values());
  }
}

async function putStored(item) {
  memoryQueue.set(item.id, item);
  if (!hasIndexedDb()) return;
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(item);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } catch (err) {
    // The in-memory copy still serves this session if the browser blocks IndexedDB.
  }
}

async function deleteStored(id) {
  memoryQueue.delete(id);
  if (!hasIndexedDb()) return;
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } catch (err) {
    // Safe to ignore: the row is removed from memory and will be retried later only if still present.
  }
}

export function makeUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, char => {
    const random = (Math.random() * 16) | 0;
    const value = char === 'x' ? random : (random & 0x3) | 0x8;
    return value.toString(16);
  });
}

function snapshot() {
  const items = queue.slice().sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  const failed = items.filter(item => item.status === 'failed').length;
  return {
    online,
    syncing,
    syncingId,
    items,
    total: items.length,
    queued: items.length - failed,
    failed,
    lastSyncedAt
  };
}

function notify() {
  const value = snapshot();
  listeners.forEach(listener => {
    try {
      listener(value);
    } catch (err) {
      // One broken subscriber must not stop the sync runner.
    }
  });
}

export function getOfflineStatus() {
  return snapshot();
}

export function subscribeOfflineStatus(listener) {
  listeners.add(listener);
  ensureOfflineInit();
  listener(snapshot());
  return () => listeners.delete(listener);
}

export function readOfflineCache(key, fallback = null) {
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch (err) {
    return fallback;
  }
}

export function writeOfflineCache(key, value) {
  try {
    localStorage.setItem(CACHE_PREFIX + key, JSON.stringify(value));
  } catch (err) {
    // Storage can be full or disabled; the live copy still works.
  }
}

function recordLabel(recordType, payload, method) {
  const name = recordNames[recordType] || 'Site record';
  if (method === 'DELETE') return `Delete ${name.toLowerCase()}`;
  if (recordType === 'workers') return `Worker: ${payload?.name || 'Untitled'}`;
  if (recordType === 'safety') return `Safety incident: ${String(payload?.description || 'Untitled').slice(0, 60)}`;
  return `Delivery: ${payload?.material || 'Untitled'}`;
}

async function ensureOfflineInit() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    if (typeof window !== 'undefined' && !networkHooked) {
      networkHooked = true;
      window.addEventListener('online', () => {
        online = true;
        notify();
        flushOfflineQueue();
      });
      window.addEventListener('offline', () => {
        online = false;
        notify();
      });
    }
    const stored = await readAllStored();
    queue = stored.filter(Boolean);
    notify();
    if (online) flushOfflineQueue();
  })();
  return initPromise;
}

export function startOfflineSync() {
  ensureOfflineInit();
}

function isNetworkFailure(err) {
  const status = err && err.response && err.response.status;
  return !status || status === 408 || status === 425 || status === 429 || status >= 500;
}

function responseMessage(err) {
  const data = err && err.response && err.response.data;
  if (data && typeof data === 'object' && data.error) return String(data.error);
  return 'Waiting for a connection. This item stays on the device.';
}

async function sendEvidence(item, token) {
  const form = new FormData();
  form.append('file', item.file, item.fileName || 'evidence');
  form.append('entityType', item.entityType || 'site_diary');
  if (item.entityId) form.append('entityId', String(item.entityId));
  if (item.caption) form.append('caption', item.caption);
  form.append('capturedAt', item.capturedAt || item.createdAt);
  form.append('clientUuid', item.id);
  if (item.gps) {
    form.append('gpsLat', String(item.gps.lat));
    form.append('gpsLng', String(item.gps.lng));
    if (item.gps.accuracy !== null && item.gps.accuracy !== undefined) {
      form.append('gpsAccuracy', String(item.gps.accuracy));
    }
  }

  const response = await axios.post(`${API_URL}/api/projects/${item.projectId}/evidence`, form, {
    headers: { Authorization: `Bearer ${token}` },
    timeout: 120000
  });
  const created = response.data && response.data.evidence;
  if (item.entityType === 'machinery_log' && created && created.entityId) {
    await axios.patch(
      `${API_URL}/api/projects/${item.projectId}/machinery-logs/${created.entityId}/evidence`,
      { evidenceId: created.id },
      { headers: { Authorization: `Bearer ${token}` } }
    ).catch(() => null);
  }
  return {
    evidence: created ? {
      ...created,
      url: response.data.previewUrl || '/api/evidence/' + created.id + '/file',
      verified: true
    } : null
  };
}

async function sendRecord(item, token) {
  const endpoint = RECORD_ENDPOINTS[item.recordType];
  if (!endpoint) throw new Error('Unknown site record type.');
  const headers = { Authorization: `Bearer ${token}` };
  const base = `${API_URL}/api/projects/${item.projectId}/${endpoint}`;

  if (item.method === 'PATCH') {
    const response = await axios.patch(`${base}/${item.recordId}`, item.payload || {}, { headers });
    return { item: response.data && response.data.item };
  }
  if (item.method === 'DELETE') {
    try {
      await axios.delete(`${base}/${item.recordId}`, { headers });
    } catch (err) {
      if (!err.response || err.response.status !== 404) throw err;
    }
    return { deleted: item.recordId };
  }
  const response = await axios.post(base, { ...(item.payload || {}), clientUuid: item.id }, { headers });
  return { item: response.data && response.data.item };
}

export async function flushOfflineQueue({ manual = false } = {}) {
  await ensureOfflineInit();
  if (syncing) return { ok: false, busy: true, message: 'A sync is already running.' };
  if (!online) return { ok: false, offline: true, message: 'You are offline. Items stay on this device.' };

  const token = typeof localStorage !== 'undefined' ? localStorage.getItem('token') : null;
  if (!token) return { ok: false, error: 'Sign in to sync field captures.' };
  if (queue.length === 0) return { ok: true, synced: 0, failed: 0 };

  syncing = true;
  notify();
  let synced = 0;
  let failed = 0;
  let authBlocked = false;
  const pendingIds = new Set(queue.map(item => item.id));

  for (const original of queue.slice().sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))) {
    if (!pendingIds.has(original.id)) continue;
    const item = queue.find(entry => entry.id === original.id);
    if (!item) continue;
    if (item.status === 'failed' && !manual) continue;

    syncingId = item.id;
    notify();
    try {
      const result = item.kind === 'evidence'
        ? await sendEvidence(item, token)
        : await sendRecord(item, token);
      await deleteStored(item.id);
      queue = queue.filter(entry => entry.id !== item.id);
      pendingIds.delete(item.id);
      synced += 1;
      lastSyncedAt = new Date().toISOString();
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('stp:field-synced', {
          detail: {
            item: { ...item, file: undefined },
            result
          }
        }));
      }
    } catch (err) {
      const status = err && err.response && err.response.status;
      const next = {
        ...item,
        attempts: (Number(item.attempts) || 0) + 1,
        lastError: responseMessage(err)
      };
      if (status === 401) {
        next.status = 'queued';
        next.lastError = 'Your session expired. Sign in again to sync.';
        authBlocked = true;
        await putStored(next);
        queue = queue.map(entry => (entry.id === next.id ? next : entry));
        break;
      }
      if (isNetworkFailure(err) && !manual) {
        next.status = 'queued';
        next.lastError = 'Waiting for a connection. This item stays on the device.';
      } else if (isNetworkFailure(err) && manual && original.status !== 'failed') {
        next.status = 'queued';
        next.lastError = 'Waiting for a connection. This item stays on the device.';
      } else {
        next.status = 'failed';
        failed += 1;
      }
      await putStored(next);
      queue = queue.map(entry => (entry.id === next.id ? next : entry));
      if (authBlocked) break;
    }
  }

  syncing = false;
  syncingId = null;
  notify();
  return {
    ok: failed === 0 && !authBlocked,
    synced,
    failed,
    offline: false,
    message: authBlocked
      ? 'Your session expired. Sign in again to sync.'
      : failed > 0
        ? `${failed} item${failed === 1 ? '' : 's'} could not sync. Open the queue to review.`
        : synced > 0 ? `${synced} item${synced === 1 ? '' : 's'} synced.` : 'Everything is already in sync.'
  };
}

export async function queueEvidence({
  projectId,
  projectName,
  file,
  entityType,
  entityId,
  caption,
  gps
}) {
  await ensureOfflineInit();
  const createdAt = new Date().toISOString();
  const item = {
    id: makeUuid(),
    kind: 'evidence',
    projectId,
    projectName: projectName || '',
    entityType: entityType || 'site_diary',
    entityId: entityId || null,
    caption: caption || '',
    capturedAt: createdAt,
    gps: gps || null,
    fileName: file && file.name ? file.name : 'evidence',
    mimeType: file && file.type ? file.type : 'application/octet-stream',
    fileSizeBytes: file && typeof file.size === 'number' ? file.size : null,
    file,
    createdAt,
    attempts: 0,
    lastError: '',
    status: 'queued',
    label: 'Field evidence: ' + (caption || (file && file.name) || 'Untitled')
  };
  await putStored(item);
  queue = [...queue, item];
  notify();
  if (online) flushOfflineQueue();
  return item;
}

export async function queueRecord({
  projectId,
  projectName,
  recordType,
  method = 'POST',
  recordId = null,
  payload,
  label
}) {
  await ensureOfflineInit();
  const createdAt = new Date().toISOString();
  const item = {
    id: makeUuid(),
    kind: 'record',
    projectId,
    projectName: projectName || '',
    recordType,
    method,
    recordId: recordId === null || recordId === undefined ? null : recordId,
    payload: payload || {},
    createdAt,
    attempts: 0,
    lastError: '',
    status: 'queued',
    label: label || recordLabel(recordType, payload, method)
  };
  await putStored(item);
  queue = [...queue, item];
  notify();
  if (online) flushOfflineQueue();
  return item;
}

export async function updateQueuedRecord(id, payload, label) {
  await ensureOfflineInit();
  const current = queue.find(item => item.id === id);
  if (!current) return null;
  const next = {
    ...current,
    payload: payload || current.payload,
    label: label || recordLabel(current.recordType, payload || current.payload, current.method)
  };
  await putStored(next);
  queue = queue.map(item => (item.id === id ? next : item));
  notify();
  return next;
}

export async function removeOfflineItem(id) {
  await ensureOfflineInit();
  await deleteStored(id);
  queue = queue.filter(item => item.id !== id);
  notify();
}

export function mergeQueuedRecords(serverRows, items, projectId, recordType) {
  let rows = (serverRows || []).slice();
  const relevant = (items || []).filter(item => (
    item.kind === 'record' && Number(item.projectId) === Number(projectId) && item.recordType === recordType
  ));
  relevant.forEach(item => {
    if (item.method === 'PATCH') {
      rows = rows.map(row => (
        Number(row.id) === Number(item.recordId)
          ? { ...row, ...(item.payload || {}), offline: true, queueId: item.id }
          : row
      ));
    } else if (item.method === 'DELETE') {
      rows = rows.filter(row => Number(row.id) !== Number(item.recordId));
    } else {
      rows = [
        {
          ...(item.payload || {}),
          id: 'offline-' + item.id,
          offline: true,
          queueId: item.id,
          evidence_count: 0
        },
        ...rows
      ];
    }
  });
  return rows;
}

export function queuedEvidenceForProject(items, projectId) {
  return (items || []).filter(item => (
    item.kind === 'evidence' && Number(item.projectId) === Number(projectId)
  ));
}
