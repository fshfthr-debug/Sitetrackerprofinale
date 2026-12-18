import React, { useEffect, useState } from 'react';
import Icon from '../ui/Icon';
import {
  flushOfflineQueue,
  getOfflineStatus,
  removeOfflineItem,
  subscribeOfflineStatus
} from '../offline/fieldSync';
import './OfflineQueueDrawer.css';

function when(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit'
  });
}

export default function OfflineQueueDrawer({ open, onClose }) {
  const [status, setStatus] = useState(getOfflineStatus);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => subscribeOfflineStatus(setStatus), []);

  useEffect(() => {
    if (!open) {
      setMessage('');
    }
  }, [open]);

  if (!open) return null;

  const syncNow = async () => {
    if (busy || status.syncing) return;
    setBusy(true);
    setMessage('');
    try {
      const result = await flushOfflineQueue({ manual: true });
      setMessage(result.message || '');
    } catch (err) {
      setMessage(err.message || 'The queue could not be synced.');
    } finally {
      setBusy(false);
    }
  };

  const remove = async id => {
    await removeOfflineItem(id);
  };

  const offline = !status.online;
  const summary = status.syncing
    ? 'Syncing field captures…'
    : offline
      ? `Offline · ${status.total} item${status.total === 1 ? '' : 's'} on this device`
      : status.total === 0
        ? 'Online · everything is synced'
        : `Online · ${status.total} item${status.total === 1 ? '' : 's'} waiting to sync`;

  return (
    <aside className="drawer offline-drawer" role="dialog" aria-label="Offline field queue">
      <header className="drawer-head">
        <div className="drawer-head-copy">
          <h3>Offline field queue</h3>
          <div className="drawer-sub">
            <Icon name={offline ? 'wifi' : 'sync'} size={12} />
            {summary}
          </div>
        </div>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Close offline field queue">
          <Icon name="x" size={16} />
        </button>
      </header>

      <div className="drawer-body offline-body">
        <div className={`offline-status-card${offline ? ' is-offline' : status.total > 0 ? ' is-pending' : ' is-clear'}`}>
          <div className="offline-status-copy">
            <strong>{offline ? 'No connection' : status.total > 0 ? 'Waiting to sync' : 'All field captures are synced'}</strong>
            <span>
              {offline
                ? 'Photos and site records are saved on this device. The app uploads them automatically when the connection returns.'
                : status.total > 0
                  ? 'Connect to the internet and press Sync now, or wait for the automatic sync.'
                  : 'New field captures will appear here first if the connection drops.'}
            </span>
          </div>
          <button
            type="button"
            className="btn btn-primary btn-sm offline-sync-btn"
            onClick={syncNow}
            disabled={offline || busy || status.syncing || status.total === 0}
          >
            <Icon name={busy || status.syncing ? 'refresh' : 'sync'} size={13} />
            {busy || status.syncing ? 'Syncing…' : 'Sync now'}
          </button>
        </div>

        {message && <p className="offline-message" role="status">{message}</p>}
        {status.failed > 0 && (
          <p className="offline-message offline-message-error">
            {status.failed} item{status.failed === 1 ? '' : 's'} need attention. Check the message under the item, then retry or remove it.
          </p>
        )}

        {status.items.length === 0 && (
          <div className="offline-empty">
            <Icon name="checkCircle" size={22} />
            <strong>Nothing waiting</strong>
            <span>Field evidence and site records saved offline will be listed here.</span>
          </div>
        )}

        <div className="offline-list">
          {status.items.map(item => (
            <article key={item.id} className={`offline-row${item.status === 'failed' ? ' is-failed' : ''}`}>
              <div className="offline-row-icon">
                <Icon name={item.kind === 'evidence' ? 'camera' : 'clipboard'} size={16} />
              </div>
              <div className="offline-row-copy">
                <strong>{item.label || (item.kind === 'evidence' ? 'Field evidence' : 'Site record')}</strong>
                <span>{item.projectName || 'Project ' + item.projectId} · {when(item.createdAt)}</span>
                <div className="offline-row-badges">
                  <span className={`offline-pill${item.status === 'failed' ? ' is-failed' : ''}`}>
                    {item.status === 'failed' ? 'Needs attention' : status.syncingId === item.id ? 'Syncing…' : 'Waiting'}
                  </span>
                  {Number(item.attempts) > 0 && (
                    <span className="offline-pill">{item.attempts} attempt{item.attempts === 1 ? '' : 's'}</span>
                  )}
                </div>
                {item.lastError && (
                  <p className="offline-row-error" role="alert">{item.lastError}</p>
                )}
              </div>
              <button
                type="button"
                className="link-btn offline-remove"
                onClick={() => remove(item.id)}
                disabled={status.syncingId === item.id}
                title="Remove this item from the device queue"
              >
                Remove
              </button>
            </article>
          ))}
        </div>
      </div>
    </aside>
  );
}
