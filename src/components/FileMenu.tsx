import { useCallback, useEffect, useRef, useState } from 'react';
import { engine, useEngineVersion } from '../engineInstance';
import { focusCommand } from '../ui/focus';
import { newId, nowIso } from '../engine/core/ids';
import { serializeDocument } from '../engine/core/native';
import type { ProjectAdapter, ProjectInfo, SavedDrawingSummary } from '../engine/projects';
import { downloadText, readFileAsText, safeFileName } from '../actions';

interface Props {
  adapter: ProjectAdapter;
  project: ProjectInfo;
  onOpenCrs: () => void;
  onOpenGeoref: () => void;
}

export function FileMenu({ adapter, project, onOpenCrs, onOpenGeoref }: Props) {
  useEngineVersion();
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState<null | 'open' | 'saveas'>(null);
  const [saved, setSaved] = useState<SavedDrawingSummary[]>([]);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const nativeInput = useRef<HTMLInputElement>(null);
  const dxfInput = useRef<HTMLInputElement>(null);
  const surveyInput = useRef<HTMLInputElement>(null);
  const geoInput = useRef<HTMLInputElement>(null);
  const demInput = useRef<HTMLInputElement>(null);

  const canEdit = engine.hasActiveSession;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open]);

  const doNew = () => {
    setOpen(false);
    engine.newDrawing(undefined, project.id);
    focusCommand();
  };

  const doSave = useCallback(async () => {
    setOpen(false);
    if (!engine.hasActiveSession) return;
    try {
      if (engine.doc.state.projectId !== project.id) {
        engine.runAction('Assign to project', (d) => d.setProjectId(project.id));
      }
      const native = serializeDocument(engine.doc);
      native.projectId = project.id;
      const summary = await adapter.saveDrawing(project.id, native);
      engine.doc.markSaved();
      engine.log(`Saved "${summary.name}" to project "${project.name}" (${adapter.name}).`);
    } catch (err) {
      engine.log(`Save failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  }, [adapter, project.id, project.name]);

  useEffect(() => {
    const onSave = () => {
      void doSave();
    };
    window.addEventListener('stp-save', onSave);
    return () => window.removeEventListener('stp-save', onSave);
  }, [doSave]);

  const openOpenDialog = async () => {
    setOpen(false);
    setDialog('open');
    setDialogError(null);
    setBusy(true);
    try {
      setSaved(await adapter.listDrawings(project.id));
    } catch (err) {
      setDialogError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const doLoad = async (id: string) => {
    setBusy(true);
    setDialogError(null);
    try {
      const raw = await adapter.loadDrawing(project.id, id);
      if (engine.openNativeObject(raw, adapter.name)) {
        setDialog(null);
        focusCommand();
      }
    } catch (err) {
      setDialogError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const openSaveAsDialog = () => {
    setOpen(false);
    if (!engine.hasActiveSession) return;
    setName(engine.doc.state.name);
    setDialogError(null);
    setDialog('saveas');
  };

  const confirmSaveAs = async () => {
    const clean = name.trim();
    if (!clean) {
      setDialogError('Enter a drawing name.');
      return;
    }
    setBusy(true);
    setDialogError(null);
    try {
      const native = serializeDocument(engine.doc);
      native.id = newId('doc');
      native.name = clean;
      native.projectId = project.id;
      native.savedAt = nowIso();
      await adapter.saveDrawing(project.id, native);
      const oldId = engine.activeSessionId;
      if (engine.openNativeObject(native, adapter.name) && oldId) {
        engine.closeSession(oldId);
      }
      engine.log(`Saved copy "${clean}" to project "${project.name}".`);
      setDialog(null);
      focusCommand();
    } catch (err) {
      setDialogError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const onNativeFile = async (file: File | null) => {
    if (!file) return;
    try {
      const text = await readFileAsText(file);
      engine.openNativeText(text, file.name);
    } catch (err) {
      engine.log(err instanceof Error ? err.message : String(err), 'error');
    }
    focusCommand();
  };

  const onDxfFile = async (file: File | null) => {
    if (!file) return;
    try {
      const text = await readFileAsText(file);
      engine.importDxfText(text, file.name);
    } catch (err) {
      engine.log(err instanceof Error ? err.message : String(err), 'error');
    }
    focusCommand();
  };

  const onSurveyFile = async (file: File | null) => {
    if (!file) return;
    try {
      const text = await readFileAsText(file);
      engine.importSurveyCsv(text, file.name);
    } catch (err) {
      engine.log(err instanceof Error ? err.message : String(err), 'error');
    }
    focusCommand();
  };

  const exportSurveyCsv = () => {
    setOpen(false);
    if (!engine.hasActiveSession) return;
    const res = engine.exportSurveyCsv();
    if (!res.ok) {
      engine.log('No survey points to export. Import survey points first.', 'warn');
      focusCommand();
      return;
    }
    downloadText(`${safeFileName(engine.doc.state.name)}-survey.csv`, res.text, 'text/csv');
    engine.log(`Exported ${res.count} survey point(s) to CSV (columns Point,Easting,Northing,Elevation,Code,Description).`);
    focusCommand();
  };

  const onGeoJsonFile = async (file: File | null) => {
    if (!file) return;
    try {
      const text = await readFileAsText(file);
      // RFC 7946 GeoJSON coordinates are WGS 84 longitude/latitude; this CRS is stated explicitly.
      engine.log('GeoJSON import: coordinates are read as EPSG:4326 (WGS 84 longitude/latitude), as stated by the RFC 7946 standard.');
      engine.importGeoJsonText(text, file.name, 'EPSG:4326');
    } catch (err) {
      engine.log(err instanceof Error ? err.message : String(err), 'error');
    }
    focusCommand();
  };

  const onDemFile = async (file: File | null) => {
    if (!file) return;
    try {
      const buffer = await file.arrayBuffer();
      await engine.importDem(buffer, file.name);
    } catch (err) {
      engine.log(`DEM import failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
    focusCommand();
  };

  const exportDxf = () => {
    setOpen(false);
    if (!engine.hasActiveSession) return;
    const crs = engine.doc.state.crs;
    downloadText(`${safeFileName(engine.doc.state.name)}.dxf`, engine.exportDxf(), 'application/dxf');
    engine.log('DXF exported (R12 ASCII).');
    if (crs) {
      engine.log(
        `DXF R12 does not store a CRS. The exported coordinates are in ${crs}; record that CRS in the receiving system.`,
        'warn',
      );
    }
    focusCommand();
  };

  const exportSvg = () => {
    setOpen(false);
    if (!engine.hasActiveSession) return;
    downloadText(`${safeFileName(engine.doc.state.name)}.svg`, engine.exportSvg(), 'image/svg+xml');
    engine.log('SVG exported.');
    focusCommand();
  };

  const saveNativeFile = () => {
    setOpen(false);
    if (!engine.hasActiveSession) return;
    downloadText(`${safeFileName(engine.doc.state.name)}.stpdraw.json`, engine.exportNativeJson(), 'application/json');
    engine.doc.markSaved();
    engine.log('Native drawing file downloaded (.stpdraw.json).');
    focusCommand();
  };

  return (
    <div className="file-menu" ref={menuRef}>
      <button className={`file-tab${open ? ' open' : ''}`} onClick={() => setOpen((v) => !v)}>
        File
      </button>
      {open && (
        <div className="menu-panel">
          <button onClick={doNew}>
            New drawing <span>Ctrl+N</span>
          </button>
          <button onClick={() => void openOpenDialog()}>Open from project…</button>
          <button onClick={() => nativeInput.current?.click()}>Open .stpdraw.json file…</button>
          <div className="menu-sep" />
          <button onClick={() => void doSave()} disabled={!canEdit}>
            Save to project <span>Ctrl+S</span>
          </button>
          <button onClick={openSaveAsDialog} disabled={!canEdit}>
            Save as new drawing…
          </button>
          <button onClick={saveNativeFile} disabled={!canEdit}>
            Download .stpdraw.json
          </button>
          <div className="menu-sep" />
          <button
            onClick={() => {
              setOpen(false);
              onOpenCrs();
              focusCommand();
            }}
            disabled={!canEdit}
          >
            Drawing CRS…
          </button>
          <button
            onClick={() => {
              setOpen(false);
              onOpenGeoref();
              focusCommand();
            }}
            disabled={!canEdit}
          >
            Georeferencing workspace…
          </button>
          <div className="menu-sep" />
          <button onClick={() => dxfInput.current?.click()}>Import DXF…</button>
          <button onClick={() => surveyInput.current?.click()} disabled={!canEdit}>
            Import survey CSV…
          </button>
          <button onClick={() => geoInput.current?.click()} disabled={!canEdit}>
            Import GeoJSON (EPSG:4326)…
          </button>
          <button onClick={() => demInput.current?.click()} disabled={!canEdit}>
            Import GeoTIFF DEM…
          </button>
          <div className="menu-sep" />
          <button onClick={exportDxf} disabled={!canEdit}>
            Export DXF (R12 ASCII)
          </button>
          <button onClick={exportSvg} disabled={!canEdit}>
            Export SVG
          </button>
          <button onClick={exportSurveyCsv} disabled={!canEdit}>
            Export survey CSV
          </button>
        </div>
      )}

      <input
        ref={nativeInput}
        type="file"
        accept=".json,.stpdraw.json,application/json"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0] ?? null;
          e.target.value = '';
          void onNativeFile(f);
        }}
      />
      <input
        ref={dxfInput}
        type="file"
        accept=".dxf,text/plain"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0] ?? null;
          e.target.value = '';
          void onDxfFile(f);
        }}
      />
      <input
        ref={surveyInput}
        type="file"
        accept=".csv,text/csv,text/plain"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0] ?? null;
          e.target.value = '';
          void onSurveyFile(f);
        }}
      />
      <input
        ref={geoInput}
        type="file"
        accept=".geojson,.json,application/geo+json,application/json"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0] ?? null;
          e.target.value = '';
          void onGeoJsonFile(f);
        }}
      />
      <input
        ref={demInput}
        type="file"
        accept=".tif,.tiff,image/tiff"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0] ?? null;
          e.target.value = '';
          void onDemFile(f);
        }}
      />

      {dialog && (
        <div className="modal-backdrop" onMouseDown={() => !busy && setDialog(null)}>
          <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
            {dialog === 'open' ? (
              <>
                <div className="modal-head">
                  <h3>Open drawing from project “{project.name}”</h3>
                  <button className="modal-close" onClick={() => setDialog(null)}>
                    ×
                  </button>
                </div>
                <div className="modal-body">
                  {busy && <div className="muted">Loading…</div>}
                  {dialogError && <div className="form-error">{dialogError}</div>}
                  {!busy && !dialogError && saved.length === 0 && (
                    <div className="muted">No drawings are saved in this project yet.</div>
                  )}
                  {saved.map((d) => (
                    <button key={d.id} className="saved-row" onClick={() => void doLoad(d.id)}>
                      <span className="saved-name">{d.name}</span>
                      <span className="muted">{new Date(d.updatedAt).toLocaleString()}</span>
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <>
                <div className="modal-head">
                  <h3>Save as new drawing</h3>
                  <button className="modal-close" onClick={() => setDialog(null)}>
                    ×
                  </button>
                </div>
                <div className="modal-body">
                  <label className="form-label">
                    Drawing name
                    <input
                      autoFocus
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void confirmSaveAs();
                      }}
                    />
                  </label>
                  <div className="muted">
                    Saves a copy to project “{project.name}” and opens it as a new drawing tab.
                  </div>
                  {dialogError && <div className="form-error">{dialogError}</div>}
                  <div className="modal-actions">
                    <button className="tb-btn" onClick={() => setDialog(null)}>
                      Cancel
                    </button>
                    <button className="tb-btn primary" disabled={busy} onClick={() => void confirmSaveAs()}>
                      {busy ? 'Saving…' : 'Save'}
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
