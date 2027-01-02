import { useCallback, useEffect, useRef, useState } from 'react';
import { engine, useEngineVersion } from '../engineInstance';
import { focusCommand } from '../ui/focus';
import { newId, nowIso } from '../engine/core/ids';
import { serializeDocument } from '../engine/core/native';
import type { ProjectAdapter, ProjectInfo, SavedDrawingSummary } from '../engine/projects';
import { downloadText, readFileAsText, safeFileName } from '../actions';
import { useIsManager } from '../auth';
import { PlotDialog } from './PlotDialog';
import { crsOptions } from '../engine/core/crs';
import { shapefileCrsFromPrj } from '../engine/core/gisFormats';

interface Props {
  adapter: ProjectAdapter;
  project: ProjectInfo;
  onOpenCrs: () => void;
  onOpenGeoref: () => void;
  onOpenCompare?: () => void;
}

export function FileMenu({ adapter, project, onOpenCrs, onOpenGeoref, onOpenCompare }: Props) {
  useEngineVersion();
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState<null | 'open' | 'saveas'>(null);
  const [saved, setSaved] = useState<SavedDrawingSummary[]>([]);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [fieldReview, setFieldReview] = useState<{ captures: any[]; selected: Set<number> } | null>(null);
  const [overwriteConflicts, setOverwriteConflicts] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [plotOpen, setPlotOpen] = useState(false);
  const [pendingShp, setPendingShp] = useState<{
    shp: ArrayBuffer;
    name: string;
    dbf: ArrayBuffer | null;
    prj: string | null;
  } | null>(null);
  const [pendingShpCrs, setPendingShpCrs] = useState('EPSG:4326');
  const [shapefileCrsError, setShapefileCrsError] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const nativeInput = useRef<HTMLInputElement>(null);
  const dxfInput = useRef<HTMLInputElement>(null);
  const surveyInput = useRef<HTMLInputElement>(null);
  const fieldInput = useRef<HTMLInputElement>(null);
  const geoInput = useRef<HTMLInputElement>(null);
  const demInput = useRef<HTMLInputElement>(null);
  const landxmlInput = useRef<HTMLInputElement>(null);
  const kmlInput = useRef<HTMLInputElement>(null);
  const shpInput = useRef<HTMLInputElement>(null);
  const gpkgInput = useRef<HTMLInputElement>(null);

  const canEdit = engine.hasActiveSession;
  const isManager = useIsManager();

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
      // Large DXF files are parsed in a Web Worker; Node falls back to the main thread.
      await engine.importDxfTextAsync(text, file.name);
    } catch (err) {
      engine.log(err instanceof Error ? err.message : String(err), 'error');
    }
    focusCommand();
  };

  const onKmlFile = async (file: File | null) => {
    if (!file) return;
    try {
      const text = await readFileAsText(file);
      engine.log('KML import: coordinates are read as EPSG:4326 (WGS 84 longitude/latitude), as stated by the KML standard.');
      engine.importKmlText(text, file.name);
    } catch (err) {
      engine.log(err instanceof Error ? err.message : String(err), 'error');
    }
    focusCommand();
  };

  const onShapefileFiles = async (files: FileList | null) => {
    if (!files || !files.length) return;
    const list = Array.from(files);
    const shp = list.find((f) => f.name.toLowerCase().endsWith('.shp'));
    if (!shp) {
      engine.log('Shapefile import: select the .shp file together with its .dbf and .prj files.', 'error');
      focusCommand();
      return;
    }
    try {
      const dbf = list.find((f) => f.name.toLowerCase().endsWith('.dbf')) ?? null;
      const prj = list.find((f) => f.name.toLowerCase().endsWith('.prj')) ?? null;
      const shpBuffer = await shp.arrayBuffer();
      const dbfBuffer = dbf ? await dbf.arrayBuffer() : null;
      const prjText = prj ? await readFileAsText(prj) : null;
      const prjMaps = prjText ? shapefileCrsFromPrj(prjText) : null;
      if (!prjMaps) {
        // No usable .prj: ask for an explicit CRS. No CRS is guessed.
        const current = engine.hasActiveSession ? engine.doc.state.crs : null;
        const known = crsOptions().some((o) => o.code === current);
        setPendingShpCrs(known && current ? current : 'EPSG:4326');
        setShapefileCrsError(null);
        setPendingShp({ shp: shpBuffer, name: shp.name, dbf: dbfBuffer, prj: prjText });
        return;
      }
      engine.importShapefile(shpBuffer, shp.name, { dbf: dbfBuffer, prj: prjText });
    } catch (err) {
      engine.log(err instanceof Error ? err.message : String(err), 'error');
    }
    focusCommand();
  };

  const confirmShapefileCrs = () => {
    if (!pendingShp) return;
    if (!pendingShpCrs) {
      setShapefileCrsError('Choose a CRS.');
      return;
    }
    engine.importShapefile(pendingShp.shp, pendingShp.name, {
      dbf: pendingShp.dbf,
      prj: pendingShp.prj,
      crsInput: pendingShpCrs,
    });
    setPendingShp(null);
    setShapefileCrsError(null);
    focusCommand();
  };

  const onGeoPackageFile = async (file: File | null) => {
    if (!file) return;
    try {
      engine.log(`GeoPackage import: reading "${file.name}"…`);
      const buffer = await file.arrayBuffer();
      await engine.importGeoPackage(buffer, file.name);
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

  const onFieldFile = async (file: File | null) => {
    if (!file) return;
    try {
      const text = await readFileAsText(file);
      const parsed = JSON.parse(text);
      const captures = Array.isArray(parsed?.captures) ? parsed.captures : [];
      if (!captures.length) {
        engine.log('Field capture import: no captures found.', 'error');
        return;
      }
      setFieldReview({ captures, selected: new Set(captures.map((_c: any, i: number) => i)) });
    } catch (err) {
      engine.log(err instanceof Error ? err.message : String(err), 'error');
    }
    focusCommand();
  };

  const applyFieldCaptures = () => {
    if (!fieldReview) return;
    const selectedCaptures = fieldReview.captures.filter((_: any, i: number) => fieldReview.selected.has(i));
    if (!selectedCaptures.length) {
      engine.log('Field capture import: no captures selected.', 'warn');
      setFieldReview(null);
      setOverwriteConflicts(false);
      return;
    }
    const payload = JSON.stringify({ captures: selectedCaptures });
    const res = engine.importFieldCaptures(payload, 'field-captures.json', { overwrite: overwriteConflicts });
    if (!res.ok) {
      engine.log(`Field capture import failed: ${res.errors.join('; ')}`, 'error');
    } else {
              engine.log(
          `Field capture import: ${res.progressImported} progress record(s), ${res.surveyImported} survey point(s), ${res.attributeImported} attribute record(s), ${res.conflicts} conflict(s).`,
        );
    }
    setFieldReview(null);
    setOverwriteConflicts(false);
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

  const syncFieldCaptures = async () => {
    setOpen(false);
    if (!engine.hasActiveSession) return;
    let projectId = engine.doc.state.projectId;
    if (!projectId) {
      projectId = window.prompt('Project ID') || '';
      if (!projectId) return;
    }
    const ping = await fetch('https://sitetrackerpro-sync-lyfqfv-preview.freebuff.site/sync', {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId, captures: [] }),
    });
    if (!ping.ok) {
      const username = window.prompt('Username') || '';
      if (!username) return;
      const password = window.prompt('Password') || '';
      if (!password) return;
      let res = await fetch('https://sitetrackerpro-sync-lyfqfv-preview.freebuff.site/login', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      if (res.status === 401 || res.status === 409) {
        res = await fetch('https://sitetrackerpro-sync-lyfqfv-preview.freebuff.site/register', {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ username, password }),
        });
      }
      if (!res.ok) throw new Error('Auth failed');
    }
    try {
      const progressCaptures = engine.doc.state.progress.records.map((r: any) => ({
        type: 'progress',
        id: r.id,
        activityId: r.activityId,
        reportingDate: r.reportingDate,
        percentComplete: r.percentComplete,
        actualStartDate: r.actualStartDate,
        actualFinishDate: r.actualFinishDate,
        notes: r.notes,
        createdAt: r.createdAt,
      }));
      const attrCaptures = engine.attributeRecords().map((r: any) => ({
        type: 'attribute',
        id: r.id,
        kind: r.kind,
        data: r.data,
        x: r.location?.x,
        y: r.location?.y,
        createdAt: r.createdAt,
      }));
      const captures = [...progressCaptures, ...attrCaptures];
      const res = await fetch('https://sitetrackerpro-sync-lyfqfv-preview.freebuff.site/sync', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ projectId, captures }),
      });
      if (res.status === 401) {
        throw new Error('Session expired. Sync again to sign in.');
      }
      if (!res.ok) throw new Error(`Sync failed: HTTP ${res.status}`);
      const data = await res.json();
      const payload = JSON.stringify({ captures: data.captures || [] });
      const r = engine.importFieldCaptures(payload, 'field-captures.json');
      engine.log(
        `Synced ${r.progressImported + r.surveyImported + r.attributeImported} capture(s). Conflicts: ${r.conflicts}.`,
      );
    } catch (err) {
      engine.log(err instanceof Error ? err.message : String(err), 'error');
    }
    focusCommand();
  };

  const exportAttributeCsv = () => {
    setOpen(false);
    if (!engine.hasActiveSession) return;
    const res = engine.exportAttributeCsv();
    if (!res.ok) {
      engine.log('No attribute records to export.', 'warn');
      focusCommand();
      return;
    }
    downloadText(`${safeFileName(engine.doc.state.name)}-attributes.csv`, res.text, 'text/csv');
    engine.log(`Exported ${res.count} attribute record(s) to CSV.`);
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

  const onLandXmlFile = async (file: File | null) => {
    if (!file) return;
    try {
      const text = await readFileAsText(file);
      engine.importLandXmlText(text, file.name);
    } catch (err) {
      engine.log(err instanceof Error ? err.message : String(err), 'error');
    }
    focusCommand();
  };

  const exportLandXml = () => {
    setOpen(false);
    if (!engine.hasActiveSession) return;
    downloadText(`${safeFileName(engine.doc.state.name)}.xml`, engine.exportLandXml(), 'application/xml');
    engine.log('LandXML exported (alignment, profile, and surface subset).');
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
    <>
      <style>{`
        .modal-backdrop{position:fixed;inset:0;background:rgba(0,0,0,.4);display:flex;align-items:center;justify-content:center;z-index:1000}
        .modal-card{background:#fff;border-radius:12px;padding:16px;max-width:420px;width:90%;max-height:70vh;overflow:auto}
        .modal-list{margin:12px 0}
        .modal-row{display:flex;gap:8px;align-items:center;padding:6px 0;font-size:14px}
        .modal-actions{display:flex;gap:8px;justify-content:flex-end;margin-top:12px}
        .modal-actions button{padding:8px 12px;border-radius:8px;border:1px solid #ccc;background:#fff}
        .modal-actions button.primary{background:#1f3b73;color:#fff;border:none}
      `}</style>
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
          {isManager && (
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
          )}
          <button
            onClick={() => {
              setOpen(false);
              onOpenCompare?.();
              focusCommand();
            }}
            disabled={!canEdit}
          >
            Compare revisions…
          </button>
          <div className="menu-sep" />
          {isManager && <button onClick={() => dxfInput.current?.click()} disabled={!canEdit}>Import DXF…</button>}
          <button onClick={() => surveyInput.current?.click()} disabled={!canEdit}>
            Import survey CSV…
          </button>
          <button onClick={() => fieldInput.current?.click()} disabled={!canEdit}>
            Import field captures…
          </button>
          {isManager && (
            <button onClick={() => geoInput.current?.click()} disabled={!canEdit}>
              Import GeoJSON (EPSG:4326)…
            </button>
          )}
          {isManager && (
            <button onClick={() => demInput.current?.click()} disabled={!canEdit}>
              Import GeoTIFF DEM…
            </button>
          )}
          {isManager && (
            <button onClick={() => landxmlInput.current?.click()} disabled={!canEdit}>
              Import LandXML…
            </button>
          )}
          {isManager && (
            <button onClick={() => { setOpen(false); kmlInput.current?.click(); }} disabled={!canEdit}>
              Import KML (EPSG:4326)…
            </button>
          )}
          {isManager && (
            <button onClick={() => { setOpen(false); shpInput.current?.click(); }} disabled={!canEdit}>
              Import Shapefile (.shp/.dbf/.prj)…
            </button>
          )}
          {isManager && (
            <button onClick={() => { setOpen(false); gpkgInput.current?.click(); }} disabled={!canEdit}>
              Import GeoPackage (.gpkg)…
            </button>
          )}
          <div className="menu-sep" />
          {isManager && (
            <button onClick={exportDxf} disabled={!canEdit}>
              Export DXF (R12 ASCII)
            </button>
          )}
          {isManager && (
            <button onClick={exportSvg} disabled={!canEdit}>
              Export SVG
            </button>
          )}
          <button
            onClick={() => {
              setOpen(false);
              setPlotOpen(true);
            }}
            disabled={!canEdit}
          >
            Plot to PDF…
          </button>
          {isManager && (
            <button onClick={exportLandXml} disabled={!canEdit}>
              Export LandXML
            </button>
          )}
          <button onClick={exportSurveyCsv} disabled={!canEdit}>
            Export survey CSV
          </button>
          <button onClick={exportAttributeCsv} disabled={!canEdit}>
            Export attributes CSV
          </button>
          <button onClick={() => void syncFieldCaptures()} disabled={!canEdit}>
            Sync field captures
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
      {fieldReview && (
        <div className="modal-backdrop" onClick={() => { setFieldReview(null); setOverwriteConflicts(false); }}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <h3>Review field captures</h3>
            <div className="modal-list">
              {fieldReview.captures.map((c, i) => (
                <label key={i} className="modal-row">
                  <input
                    type="checkbox"
                    checked={fieldReview.selected.has(i)}
                    onChange={(e) => {
                      const next = new Set(fieldReview.selected);
                      if (e.target.checked) next.add(i);
                      else next.delete(i);
                      setFieldReview({ ...fieldReview, selected: next });
                    }}
                  />
                  <span>
                    {c.type === 'progress'
                      ? `Progress: ${c.activityId} @ ${c.reportingDate} = ${c.percentComplete}%`
                      : c.type === 'attribute'
                        ? `Attribute (${c.kind}): ${Object.entries(c.data || {}).map(([k, v]) => `${k}=${v}`).join(', ')}`
                        : `Survey: ${c.pointId} (${c.x}, ${c.y}, ${c.z})`}
                  </span>
                </label>
              ))}
            </div>
            <label className="modal-row">
              <input
                type="checkbox"
                checked={overwriteConflicts}
                onChange={(e) => setOverwriteConflicts(e.target.checked)}
              />
              <span>Overwrite existing progress records</span>
            </label>
            <div className="modal-actions">
              <button onClick={() => { setFieldReview(null); setOverwriteConflicts(false); }}>Cancel</button>
              <button className="primary" onClick={applyFieldCaptures}>Apply selected</button>
            </div>
          </div>
        </div>
      )}

      <input
        ref={fieldInput}
        type="file"
        accept=".json,application/json"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0] ?? null;
          e.target.value = '';
          void onFieldFile(f);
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
        ref={landxmlInput}
        type="file"
        accept=".xml,.landxml,application/xml,text/xml"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0] ?? null;
          e.target.value = '';
          void onLandXmlFile(f);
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
      <input
        ref={kmlInput}
        type="file"
        accept=".kml,application/vnd.google-earth.kml+xml,application/xml,text/xml"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0] ?? null;
          e.target.value = '';
          void onKmlFile(f);
        }}
      />
      <input
        ref={shpInput}
        type="file"
        accept=".shp,.dbf,.prj"
        multiple
        style={{ display: 'none' }}
        onChange={(e) => {
          const files = e.target.files;
          if (files) void onShapefileFiles(files);
          e.target.value = '';
        }}
      />
      <input
        ref={gpkgInput}
        type="file"
        accept=".gpkg,application/geopackage+sqlite3"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0] ?? null;
          e.target.value = '';
          void onGeoPackageFile(f);
        }}
      />

      {pendingShp && (
        <div className="modal-backdrop" onMouseDown={() => setPendingShp(null)}>
          <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>Choose the shapefile CRS</h3>
              <button className="modal-close" onClick={() => setPendingShp(null)}>
                ×
              </button>
            </div>
            <div className="modal-body">
              <div className="muted small">
                {pendingShp.prj
                  ? `The .prj file for "${pendingShp.name}" does not map to a supported CRS (WGS 84 or a WGS 84 UTM zone). Choose the CRS of the coordinates. No CRS is guessed.`
                  : `No .prj file was selected for "${pendingShp.name}". Choose the CRS of the coordinates. No CRS is guessed.`}
              </div>
              <label className="form-label">
                Shapefile CRS
                <select value={pendingShpCrs} onChange={(e) => setPendingShpCrs(e.target.value)}>
                  {['Geographic', 'UTM northern hemisphere', 'UTM southern hemisphere'].map((group) => (
                    <optgroup key={group} label={group}>
                      {crsOptions()
                        .filter((o) => o.group === group)
                        .map((o) => (
                          <option key={o.code} value={o.code}>
                            {o.label}
                          </option>
                        ))}
                    </optgroup>
                  ))}
                </select>
              </label>
              {shapefileCrsError && <div className="form-error">{shapefileCrsError}</div>}
              <div className="modal-actions">
                <button className="tb-btn" onClick={() => setPendingShp(null)}>
                  Cancel
                </button>
                <button className="tb-btn primary" onClick={confirmShapefileCrs}>
                  Import
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <PlotDialog
        open={plotOpen}
        onClose={() => {
          setPlotOpen(false);
          focusCommand();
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
    </>
  );
}
