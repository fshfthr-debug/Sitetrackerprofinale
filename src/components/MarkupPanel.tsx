import { useEffect, useState } from 'react';
import { engine, useEngineVersion } from '../engineInstance';
import { downloadText, safeFileName } from '../actions';
import {
  MARKUP_STATUSES,
  MARKUP_STATUS_LABELS,
  formatMarkupCoord,
  markupStatusCounts,
  type MarkupStatus,
} from '../engine/core/markups';

interface EditorState {
  id: string | null;
  number: number | null;
  x: number;
  y: number;
  title: string;
  comment: string;
  status: MarkupStatus;
}

export function MarkupPanel() {
  useEngineVersion();
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const hasDoc = engine.hasActiveSession;
  const pins = engine.markups();
  const pending = engine.pendingMarkupPoint;

  useEffect(() => {
    if (!pending) return;
    setError(null);
    setEditor({
      id: null,
      number: null,
      x: pending.x,
      y: pending.y,
      title: '',
      comment: '',
      status: 'open',
    });
  }, [pending]);

  if (!hasDoc) return <div className="empty-note">No drawing open.</div>;

  const counts = markupStatusCounts(pins);
  const exportReport = () => {
    const res = engine.exportMarkupReport();
    if (!res.ok) {
      engine.log('No markup pins to export.', 'warn');
      return;
    }
    downloadText(`${safeFileName(engine.doc.state.name)}-markup-report.txt`, res.text, 'text/plain');
    engine.log(`Markup review report exported (${res.count} pin(s)).`);
  };

  const openEdit = (id: string) => {
    const pin = pins.find((p) => p.id === id);
    if (!pin) return;
    setError(null);
    setEditor({
      id: pin.id,
      number: pin.number,
      x: pin.x,
      y: pin.y,
      title: pin.title,
      comment: pin.comment,
      status: pin.status,
    });
  };

  const closeEditor = () => {
    engine.clearPendingMarkup();
    setEditor(null);
    setError(null);
  };

  const saveEditor = () => {
    if (!editor) return;
    if (editor.id) {
      const res = engine.updateMarkup(editor.id, {
        title: editor.title,
        comment: editor.comment,
        status: editor.status,
      });
      if (!res) {
        setError('Could not save the pin.');
        return;
      }
    } else {
      const res = engine.addMarkup({
        x: editor.x,
        y: editor.y,
        title: editor.title,
        comment: editor.comment,
        status: editor.status,
      });
      if (!res) {
        setError('Could not add the pin.');
        return;
      }
      engine.clearPendingMarkup();
    }
    setEditor(null);
    setError(null);
  };

  return (
    <div className="markup-panel">
      <div className="markup-toolbar">
        <button
          type="button"
          className={`tb-btn${engine.markupPlacement ? ' active' : ''}`}
          disabled={!!editor}
          title="Place a numbered markup pin at a drawing point"
          onClick={() => engine.beginMarkupPlacement()}
        >
          {engine.markupPlacement ? 'Click a drawing point…' : 'Place pin'}
        </button>
        <button type="button" className="tb-btn" disabled={!pins.length} title="Download the markup review report" onClick={exportReport}>
          Export report
        </button>
      </div>
      {engine.markupPlacement && (
        <div className="muted small">Click a point on the drawing. Press Esc to cancel.</div>
      )}
      <div className="markup-summary muted small">
        {pins.length} pin(s): {counts.open} open, {counts['in-progress']} in progress, {counts.resolved} resolved
      </div>
      <div className="markup-list">
        {pins.map((pin) => (
          <div key={pin.id} className="markup-row">
            <span className={`markup-num ${pin.status}`}>{pin.number}</span>
            <div className="markup-body">
              <div className="markup-title">{pin.title}</div>
              {pin.comment && <div className="markup-comment">{pin.comment}</div>}
              <div className="muted small">
                {formatMarkupCoord(pin.x)}, {formatMarkupCoord(pin.y)}
              </div>
              <select
                className="markup-status"
                aria-label={`Status for pin ${pin.number}`}
                value={pin.status}
                onChange={(e) => engine.updateMarkup(pin.id, { status: e.target.value as MarkupStatus })}
              >
                {MARKUP_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {MARKUP_STATUS_LABELS[s]}
                  </option>
                ))}
              </select>
            </div>
            <div className="markup-row-actions">
              <button type="button" className="icon-btn" title="Edit pin" onClick={() => openEdit(pin.id)}>
                ✎
              </button>
              <button
                type="button"
                className="icon-btn"
                title="Delete pin (undoable)"
                onClick={() => engine.removeMarkup(pin.id)}
              >
                ×
              </button>
            </div>
          </div>
        ))}
        {pins.length === 0 && <div className="empty-note">No markup pins yet. Use Place pin, then click the drawing.</div>}
      </div>

      {editor && (
        <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) closeEditor(); }}>
          <div className="modal markup-modal" role="dialog" aria-label="Markup pin editor">
            <div className="modal-head">
              <h3>{editor.id ? `Edit pin #${editor.number}` : 'Place markup pin'}</h3>
              <button type="button" className="modal-close" onClick={closeEditor} aria-label="Close">
                ×
              </button>
            </div>
            <div className="modal-body">
              <div className="muted small">
                Drawing point: {formatMarkupCoord(editor.x)}, {formatMarkupCoord(editor.y)}
              </div>
              <label className="form-label">
                Title
                <input
                  value={editor.title}
                  placeholder={editor.number ? `Pin ${editor.number}` : 'Pin title'}
                  onChange={(e) => setEditor({ ...editor, title: e.target.value })}
                />
              </label>
              <label className="form-label">
                Comment
                <textarea
                  rows={4}
                  value={editor.comment}
                  placeholder="Describe the issue or mark"
                  onChange={(e) => setEditor({ ...editor, comment: e.target.value })}
                />
              </label>
              <label className="form-label">
                Status
                <select value={editor.status} onChange={(e) => setEditor({ ...editor, status: e.target.value as MarkupStatus })}>
                  {MARKUP_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {MARKUP_STATUS_LABELS[s]}
                    </option>
                  ))}
                </select>
              </label>
              {error && <div className="form-error">{error}</div>}
              <div className="modal-actions">
                <button type="button" className="tb-btn" onClick={closeEditor}>
                  Cancel
                </button>
                <button type="button" className="tb-btn primary" onClick={saveEditor}>
                  {editor.id ? 'Save pin' : 'Add pin'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
