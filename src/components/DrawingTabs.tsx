import { engine, useEngineVersion } from '../engineInstance';
import { focusCommand } from '../ui/focus';

interface Props {
  viewMode: '2d' | '3d';
  onViewMode: (m: '2d' | '3d') => void;
}

export function DrawingTabs({ viewMode, onViewMode }: Props) {
  useEngineVersion();
  return (
    <div className="tabbar">
      <div className="tab-list">
        {engine.sessions.map((s) => (
          <div
            key={s.id}
            className={`dt${s.id === engine.activeSessionId ? ' active' : ''}`}
            title={`${s.doc.state.name}${s.doc.state.dirty ? ' (unsaved changes)' : ''} · ${s.doc.state.entities.size} objects · units ${s.doc.state.units}`}
            onClick={() => {
              if (s.id !== engine.activeSessionId) engine.activateSession(s.id);
              focusCommand();
            }}
          >
            <span className="dt-name">{s.doc.state.name}</span>
            {s.doc.state.dirty && (
              <span className="dt-dirty" title="Unsaved changes" style={{ color: '#ffd166' }}>
                •
              </span>
            )}
            <span className="dt-count">{s.doc.state.entities.size}</span>
            <button
              className="dt-close"
              title="Close drawing tab"
              onClick={(e) => {
                e.stopPropagation();
                engine.closeSession(s.id);
                focusCommand();
              }}
            >
              ×
            </button>
          </div>
        ))}
        <button
          className="dt-add"
          title="New drawing (Ctrl+N via File menu)"
          onClick={() => {
            engine.newDrawing();
            focusCommand();
          }}
        >
          ＋
        </button>
      </div>
      <div className="tab-right">
        <button className="mini-btn" title="Zoom to drawing extents" onClick={() => { engine.zoomExtents(); focusCommand(); }}>
          ⛶ Extents
        </button>
        <div className="seg" role="group" aria-label="View mode">
          <button className={viewMode === '2d' ? 'active' : ''} onClick={() => onViewMode('2d')}>
            2D Drafting
          </button>
          <button className={viewMode === '3d' ? 'active' : ''} onClick={() => onViewMode('3d')}>
            3D View
          </button>
        </div>
      </div>
    </div>
  );
}
