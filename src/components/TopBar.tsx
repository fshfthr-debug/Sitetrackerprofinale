import { engine, useEngineVersion } from '../engineInstance';
import { focusCommand } from '../ui/focus';
import type { ProjectInfo } from '../engine/projects';
import { SYNC_BASE } from '../syncBase';

interface Props {
  projects: ProjectInfo[];
  projectId: string;
  onProjectChange: (id: string) => void;
}

export function TopBar({ projects, projectId, onProjectChange }: Props) {
  useEngineVersion();
  const doc = engine.hasActiveSession ? engine.doc : null;
  return (
    <header className="topbar">
      <div className="brand">
        <div className="brand-mark" aria-hidden="true">
          <span />
        </div>
        <div className="brand-text">
          <strong>SiteTrackerPro</strong>
          <span>Engineering Engine</span>
        </div>
      </div>
      <div className="topbar-sep" />
      <label className="project-pick" title="Active project from the project store">
        <span>Project</span>
        <select value={projectId} onChange={(e) => onProjectChange(e.target.value)}>
          {projects.length === 0 && <option value="">(loading)</option>}
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      {doc && (
        <div className="topbar-doc" title="Active drawing">
          <span className="muted">Drawing</span>
          <span>{doc.state.name}</span>
        </div>
      )}
      <div className="topbar-spacer" />
      <button
        className="tb-btn"
        title="Sign out"
        onClick={async () => {
          try {
            await fetch(`${SYNC_BASE}/logout`, { method: 'POST', credentials: 'include' });
          } catch {
            // Ignore network errors and still return to the landing page.
          }
          window.location.href = '/';
        }}
      >
        Logout
      </button>
      <button
        className="tb-btn"
        title="Undo (Ctrl+Z)"
        disabled={!doc || !doc.canUndo}
        onClick={() => {
          engine.undo();
          focusCommand();
        }}
      >
        ↶ Undo
      </button>
      <button
        className="tb-btn"
        title="Redo (Ctrl+Y)"
        disabled={!doc || !doc.canRedo}
        onClick={() => {
          engine.redo();
          focusCommand();
        }}
      >
        ↷ Redo
      </button>
      <div
        className="user-chip"
        title="Local session. Sign-in and user profiles are provided by the host SiteTrackerPro application."
      >
        <span className="avatar">FE</span>
        <span>Local session</span>
      </div>
    </header>
  );
}
