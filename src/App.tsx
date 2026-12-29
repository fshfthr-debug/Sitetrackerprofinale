import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { engine, useEngineVersion } from './engineInstance';
import { restoreAutosave, saveAutosave } from './engine/autosave';
import { createProjectAdapter, type ProjectAdapter, type ProjectInfo } from './engine/projects';
import { focusCommand } from './ui/focus';
import { TopBar } from './components/TopBar';
import { Ribbon } from './components/Ribbon';
import { Toolspace, type LeftTab } from './components/Toolspace';
import { DrawingTabs } from './components/DrawingTabs';
import { Viewport2D } from './components/Viewport2D';
import { PropertiesPanel } from './components/PropertiesPanel';
import { CommandLine } from './components/CommandLine';
import { StatusBar } from './components/StatusBar';
import { CrsDialog } from './components/CrsDialog';
import { CompareDialog } from './components/CompareDialog';
const Viewport3D = lazy(() => import('./components/Viewport3D').then((m) => ({ default: m.Viewport3D })));


export default function App() {
  useEngineVersion();
  const [adapter] = useState<ProjectAdapter>(() => createProjectAdapter());
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [projectId, setProjectId] = useState('');
  const [leftTab, setLeftTab] = useState<LeftTab>('layers');
  const [rightTab, setRightTab] = useState<'properties' | 'output'>('properties');
  const [leftWidth, setLeftWidth] = useState(264);
  const [rightWidth, setRightWidth] = useState(320);
  const [viewMode, setViewMode] = useState<'2d' | '3d'>('2d');
  const [crsOpen, setCrsOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const bootstrapped = useRef(false);

  // Boot: restore autosave or create the first drawing.
  useEffect(() => {
    if (bootstrapped.current) return;
    bootstrapped.current = true;
    const { warnings } = restoreAutosave(engine);
    for (const w of warnings) engine.log(w, 'warn');
    if (!engine.sessions.length) engine.newDrawing();
    engine.ensureSession();
    requestAnimationFrame(() => {
      if (engine.hasActiveSession) engine.zoomExtents();
    });
  }, []);

  // GEOREF / TERRAIN commands open their workspace tabs.
  useEffect(() => {
    engine.openGeoref = () => setLeftTab('georef');
    engine.openTerrain = () => setLeftTab('terrain');
    engine.openCivil = () => setLeftTab('civil');
    engine.openProgress = () => setLeftTab('progress');
    return () => {
      if (engine.openGeoref) engine.openGeoref = null;
      if (engine.openTerrain) engine.openTerrain = null;
    };
  }, []);

  // Load projects from the active project adapter.
  useEffect(() => {
    let cancelled = false;
    adapter
      .listProjects()
      .then((list) => {
        if (cancelled) return;
        const safe = list.length ? list : [{ id: 'local', name: 'Local workspace' }];
        setProjects(safe);
        setProjectId(safe[0].id);
      })
      .catch((err) => {
        if (cancelled) return;
        setProjects([{ id: 'local', name: 'Local workspace' }]);
        setProjectId('local');
        engine.log(
          `Project list unavailable (${err instanceof Error ? err.message : String(err)}). Using the local workspace.`,
          'warn',
        );
      });
    return () => {
      cancelled = true;
    };
  }, [adapter]);

  // Autosave every 15 seconds and on close.
  useEffect(() => {
    const timer = window.setInterval(() => saveAutosave(engine), 15000);
    const onUnload = () => saveAutosave(engine);
    window.addEventListener('beforeunload', onUnload);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('beforeunload', onUnload);
    };
  }, []);

  // Global keyboard shortcuts.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const inField =
        !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      if (e.key === 'Escape') {
        engine.handleEscape();
        focusCommand();
        return;
      }
      if (e.ctrlKey || e.metaKey) {
        const k = e.key.toLowerCase();
        if (k === 'z') {
          e.preventDefault();
          engine.undo();
        } else if (k === 'y') {
          e.preventDefault();
          engine.redo();
        } else if (k === 's') {
          e.preventDefault();
          window.dispatchEvent(new Event('stp-save'));
        }
        return;
      }
      if (inField) return;
      if (e.key === 'F7') {
        e.preventDefault();
        engine.toggleBooleanSetting('gridVisible', 'Grid');
      } else if (e.key === 'F8') {
        e.preventDefault();
        engine.toggleBooleanSetting('orthoEnabled', 'Ortho');
      } else if (e.key === 'F9') {
        e.preventDefault();
        engine.toggleBooleanSetting('snapEnabled', 'Grid snap');
      } else if (e.key === 'F3') {
        e.preventDefault();
        engine.toggleBooleanSetting('osnapEnabled', 'Object snap');
      } else if (e.key === 'Delete') {
        e.preventDefault();
        engine.eraseSelection();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        engine.handleEnter();
      } else if (e.key.length === 1 && !e.altKey) {
        e.preventDefault();
        focusCommand(e.key);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const startResize = (side: 'left' | 'right') => (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = side === 'left' ? leftWidth : rightWidth;
    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      if (side === 'left') setLeftWidth(Math.max(190, Math.min(480, startW + dx)));
      else setRightWidth(Math.max(230, Math.min(560, startW - dx)));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const activeId = engine.activeSessionId;
  const project = projects.find((p) => p.id === projectId) ?? { id: projectId || 'local', name: 'Local workspace' };

  return (
    <div className="app">
      <TopBar projects={projects} projectId={projectId} onProjectChange={setProjectId} />
      <Ribbon
        adapter={adapter}
        project={project}
        onOpenLayers={() => setLeftTab('layers')}
        onOpenCrs={() => setCrsOpen(true)}
        onOpenGeoref={() => setLeftTab('georef')}
        onOpenTerrain={() => setLeftTab('terrain')}
        onOpenCivil={() => setLeftTab('civil')}
        onOpenCompare={() => setCompareOpen(true)}
        onOpenMarkup={() => setLeftTab('markup')}
      />
      <div
        className="workspace"
        style={{ gridTemplateColumns: `${leftWidth}px 4px minmax(0, 1fr) 4px ${rightWidth}px` }}
      >
        <Toolspace tab={leftTab} onTab={setLeftTab} />
        <div className="divider" onPointerDown={startResize('left')} title="Drag to resize the toolspace" />
        <main className="center">
          <DrawingTabs viewMode={viewMode} onViewMode={setViewMode} />
          <div className="viewport-wrap">
            {engine.hasActiveSession ? (
              viewMode === '2d' ? (
                <Viewport2D key={activeId} />
              ) : (
                <Suspense fallback={null}>
                  <Viewport3D key={`3d-${activeId}`} />
                </Suspense>
              )
            ) : (
              <div className="empty-viewport">
                <p>No drawing open.</p>
                <button
                  className="tb-btn primary"
                  onClick={() => {
                    engine.newDrawing();
                    focusCommand();
                  }}
                >
                  New drawing
                </button>
              </div>
            )}
            <div className="vp-badge">
              {viewMode === '2d' ? '2D Drafting' : '3D View (foundation)'}
              {engine.toolMode === 'pan' ? ' · Pan mode (Esc exits)' : ''}
              {engine.markupPlacement ? ' · Markup: click a point (Esc exits)' : ''}
              {engine.hasActiveSession ? ` · ${engine.doc.state.entities.size} objects` : ''}
            </div>
          </div>
        </main>
        <div className="divider" onPointerDown={startResize('right')} title="Drag to resize the properties panel" />
        <PropertiesPanel tab={rightTab} onTab={setRightTab} />
      </div>
      <CommandLine />
      <StatusBar onOpenCrs={() => setCrsOpen(true)} />
      <CrsDialog open={crsOpen} onClose={() => setCrsOpen(false)} />
      <CompareDialog open={compareOpen} onClose={() => setCompareOpen(false)} />
    </div>
  );
}
