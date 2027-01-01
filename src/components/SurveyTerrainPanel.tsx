import { useRef, useState } from 'react';
import { engine, useEngineVersion } from '../engineInstance';
import { useIsManager } from '../auth';
import { focusCommand } from '../ui/focus';
import { downloadText, safeFileName } from '../actions';
import type { EarthworkResult } from '../engine/core/earthwork';
import { earthworkReport } from '../engine/core/earthwork';
import type { ProfileResult, CrossSectionResult } from '../engine/core/profile';
import type { Vec2 } from '../engine/core/vec';

function parsePoints(text: string): Vec2[] | null {
  const parts = text.split(/[;\n]+/).map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return null;
  const out: Vec2[] = [];
  for (const p of parts) {
    const n = p.split(/[\s,]+/).map(Number);
    if (n.length < 2 || !Number.isFinite(n[0]) || !Number.isFinite(n[1])) return null;
    out.push({ x: n[0], y: n[1] });
  }
  return out;
}

function parseNums(text: string): number[] | null {
  const parts = text.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return null;
  const n = parts.map(Number);
  return n.every(Number.isFinite) ? n : null;
}

export function SurveyTerrainPanel() {
  useEngineVersion();
  const isManager = useIsManager();
  const demInput = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [interval, setInterval] = useState('1');
  const [indexInterval, setIndexInterval] = useState('5');
  const [smooth, setSmooth] = useState('1');
  const [maxPoints, setMaxPoints] = useState('10000');
  const [alignText, setAlignText] = useState('0,0; 100,0');
  const [profileInterval, setProfileInterval] = useState('10');
  const [stationText, setStationText] = useState('50');
  const [offsetText, setOffsetText] = useState('-20,-10,0,10,20');
  const [profile, setProfile] = useState<ProfileResult | null>(null);
  const [sections, setSections] = useState<CrossSectionResult | null>(null);
  const [exId, setExId] = useState('');
  const [prId, setPrId] = useState('');
  const [method, setMethod] = useState<'both' | 'grid' | 'tin'>('both');
  const [gridSize, setGridSize] = useState('');
  const [boundaryText, setBoundaryText] = useState('');
  const [ew, setEw] = useState<EarthworkResult | null>(null);
  const [queryX, setQueryX] = useState('');
  const [queryY, setQueryY] = useState('');
  const [queryResult, setQueryResult] = useState('');

  if (!engine.hasActiveSession) return <div className="empty-note">No drawing open.</div>;
  const doc = engine.doc;
  const surfaces = doc.orderedSurfaces();
  const selectedId = engine.selectedSurfaceId && doc.state.surfaces.has(engine.selectedSurfaceId) ? engine.selectedSurfaceId : surfaces[0]?.id ?? null;
  const selected = selectedId ? doc.getSurface(selectedId) ?? null : null;
  const surfaceUnits = selected?.units ?? doc.state.units;
  const verticalUnit = selected?.metadata.verticalUnit ?? doc.state.units;
  const surveyCount = engine.surveyPointCount();
  const existingId = exId && doc.state.surfaces.has(exId) ? exId : surfaces[0]?.id ?? '';
  const proposedId = prId && doc.state.surfaces.has(prId) ? prId : surfaces[1]?.id ?? surfaces[0]?.id ?? '';

  const createSurface = () => {
    const res = engine.createSurfaceFromSurveyPoints(name, { autoBoundary: true });
    if (res.ok) setName('');
    focusCommand();
  };

  const onDemFile = async (file: File | null) => {
    if (!file) return;
    setBusy(true);
    try {
      const buffer = await file.arrayBuffer();
      const max = Number(maxPoints);
      await engine.importDem(buffer, file.name, { name: name.trim() || file.name.replace(/\.[^.]+$/, ''), maxPoints: Number.isFinite(max) && max >= 100 ? Math.floor(max) : 10000 });
    } catch (err) {
      engine.log(`DEM import failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setBusy(false);
      focusCommand();
    }
  };

  const toggleDisplay = (key: 'showTin' | 'showPoints' | 'showBreaklines' | 'showContours' | 'showBoundary') => {
    if (!selected) return;
    const current = selected.display?.[key] !== false;
    engine.runAction('Change surface display', (d) => {
      d.setSurfaceDisplay(selected.id, { [key]: !current });
    });
    focusCommand();
  };

  const doContours = () => {
    if (!selected) return;
    engine.generateSurfaceContours(selected.id, { interval: Number(interval), indexInterval: Number(indexInterval), smoothIterations: Number(smooth) });
    focusCommand();
  };

  const doRebuild = () => {
    if (!selected) return;
    engine.rebuildSurfaceById(selected.id);
    focusCommand();
  };

  const doFit = () => {
    if (!selected) return;
    engine.fitSurfaceExtents(selected.id);
    focusCommand();
  };

  const doProfile = () => {
    if (!selected) return;
    const align = parsePoints(alignText);
    if (!align) {
      engine.log('Profile: invalid alignment. Use "x,y; x,y; ...".', 'error');
      return;
    }
    const iv = profileInterval.trim() ? Number(profileInterval) : undefined;
    const res = engine.sampleSurfaceProfile(selected.id, align, iv);
    setProfile(res.ok ? res : null);
    focusCommand();
  };

  const doSections = () => {
    if (!selected) return;
    const align = parsePoints(alignText);
    const stations = parseNums(stationText);
    const offsets = parseNums(offsetText);
    if (!align || !stations || !offsets) {
      engine.log('Cross-sections: invalid alignment, stations or offsets.', 'error');
      return;
    }
    const res = engine.sampleSurfaceSections(selected.id, align, stations, offsets);
    setSections(res.ok ? res : null);
    focusCommand();
  };

  const doEarthwork = () => {
    const boundary = boundaryText.trim() ? parsePoints(boundaryText) : null;
    if (boundaryText.trim() && (!boundary || boundary.length < 3)) {
      engine.log('Earthwork: invalid clipping boundary. Use at least three "x,y" pairs separated by ";".', 'error');
      return;
    }
    const gs = gridSize.trim() ? Number(gridSize) : undefined;
    const res = engine.computeEarthworkSurfaces(existingId, proposedId, { method, gridSize: gs, boundary });
    setEw(res.result ?? null);
    focusCommand();
  };

  const doQuery = () => {
    const x = Number(queryX);
    const y = Number(queryY);
    const rows = engine.querySurfaceElevation(x, y, selected?.id);
    setQueryResult(rows.map((r) => `${r.name}: ${r.z === null ? 'outside surface' : `${r.z.toFixed(4)} ${doc.getSurface(r.surfaceId)?.metadata.verticalUnit ?? ''}`}`).join(' | '));
    focusCommand();
  };

  const exportContours = (format: 'geojson' | 'dxf') => {
    if (!selected) return;
    const res = engine.exportSurfaceContours(selected.id, format);
    if (res.ok && res.text && res.fileName) downloadText(safeFileName(res.fileName), res.text, format === 'dxf' ? 'application/dxf' : 'application/geo+json');
    else engine.log(res.error ?? 'Contour export failed.', 'error');
    focusCommand();
  };

  const exportProfile = () => {
    if (!selected || !profile) return;
    downloadText(`${safeFileName(selected.name)}-profile.csv`, engine.profileCsv(selected.id, profile), 'text/csv');
    focusCommand();
  };

  const exportSections = () => {
    if (!selected || !sections) return;
    downloadText(`${safeFileName(selected.name)}-sections.csv`, engine.sectionsCsv(selected.id, sections), 'text/csv');
    focusCommand();
  };

  return (
    <div className="terrain-panel" style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '8px 10px', overflowY: 'auto', height: '100%', fontSize: 12 }}>
      {/* Survey points */}
      <section className="tp-section">
        <div className="prop-head">Survey points</div>
        <div className="muted small">{surveyCount} survey point(s) in this drawing. CRS: {doc.state.crs ?? 'not set'} · units: {doc.state.units}.</div>
        <div style={{ display: 'flex', gap: 4, marginTop: 4 }}>
          <input placeholder="New surface name" value={name} onChange={(e) => setName(e.target.value)} style={{ flex: 1, minWidth: 0 }} />
          <button className="tb-btn primary" onClick={createSurface} disabled={surveyCount < 3} title="Build a TIN surface from survey point entities (convex-hull boundary)">Create TIN surface</button>
        </div>
        <div className="muted small">Survey points with elevations are needed. Import points with File &gt; Import survey CSV; coordinates/codes are editable in the drawing.</div>
      </section>

      {/* Calculation tools (command line) */}
      <section className="tp-section">
        <div className="prop-head">Calculation tools</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {['TRAVERSE', 'LEVELING', 'RESECTION', 'INTERSECT', 'AZIMUTH'].map((c) => (
            <button key={c} className="rb-mini" title={`Run ${c} in the command line`} onClick={() => { focusCommand(c); void engine.startCommand(c); }}>
              {c}
            </button>
          ))}
        </div>
        <div className="muted small">Calculations run in the command line and report closures, residuals and checks in the Output panel.</div>
      </section>

      {/* Surface manager */}
      <section className="tp-section">
        <div className="prop-head">Surfaces ({surfaces.length})</div>
        <div style={{ display: 'flex', gap: 4 }}>
          <button className="tb-btn" onClick={() => demInput.current?.click()} disabled={busy}>{busy ? 'Reading DEM…' : 'Import GeoTIFF DEM…'}</button>
          <input ref={demInput} type="file" accept=".tif,.tiff,image/tiff" style={{ display: 'none' }} onChange={(e) => { const f = e.target.files?.[0] ?? null; e.target.value = ''; void onDemFile(f); }} />
          <label className="muted small" style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
            max
            <input value={maxPoints} onChange={(e) => setMaxPoints(e.target.value)} style={{ width: 54 }} title="Maximum DEM samples for the TIN" />
          </label>
        </div>
        {surfaces.length === 0 && <div className="empty-note">No surfaces yet.</div>}
        {surfaces.map((s) => {
          const active = s.id === selectedId;
          const d = s.display ?? {};
          return (
            <div key={s.id} style={{ border: active ? '1px solid #2d8f8a' : '1px solid transparent', borderRadius: 4, padding: '3px 4px', marginTop: 4 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <button className="icon-btn" title={active ? 'Selected surface' : 'Select surface for inspection'} onClick={() => { engine.selectSurface(active ? null : s.id); focusCommand(); }}>{active ? '◉' : '○'}</button>
                <b style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={s.name}>{s.name}</b>
                <span className="count" title="Points / triangles">{s.points.length}/{s.triangles.length}</span>
                <button className="icon-btn" title="Fit 2D view to this surface" onClick={() => { engine.selectSurface(s.id); engine.fitSurfaceExtents(s.id); focusCommand(); }}>⛶</button>
                {isManager && <button className="icon-btn" title="Delete surface (undoable)" onClick={() => { engine.deleteSurface(s.id); focusCommand(); }}>×</button>}
              </div>
              <div className="muted small">
                {s.metadata.source} · CRS {s.crs ?? 'not set'} · {s.validation.ok ? 'valid' : 'errors'} · elev {s.metadata.elevationRange ? `${s.metadata.elevationRange[0].toFixed(2)}…${s.metadata.elevationRange[1].toFixed(2)}` : 'n/a'} {s.metadata.verticalUnit}
              </div>
              {active && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 3 }}>
                  <label className="muted small"><input type="checkbox" checked={d.showTin !== false} onChange={() => toggleDisplay('showTin')} /> TIN</label>
                  <label className="muted small"><input type="checkbox" checked={d.showPoints !== false} onChange={() => toggleDisplay('showPoints')} /> Points</label>
                  <label className="muted small"><input type="checkbox" checked={d.showBoundary !== false} onChange={() => toggleDisplay('showBoundary')} /> Boundary</label>
                  <label className="muted small"><input type="checkbox" checked={d.showBreaklines !== false} onChange={() => toggleDisplay('showBreaklines')} /> Breaklines</label>
                  <label className="muted small"><input type="checkbox" checked={d.showContours !== false} onChange={() => toggleDisplay('showContours')} /> Contours</label>
                </div>
              )}
            </div>
          );
        })}
        {selected && (
          <div style={{ marginTop: 6 }}>
            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
              <button className="rb-mini" title="Rebuild TIN and validation from the surface data" onClick={doRebuild}>Rebuild TIN</button>
              <button className="rb-mini" title="Fit the 2D view to the surface" onClick={doFit}>Fit 2D</button>
              <button className="rb-mini" title="Show surface report in Output" onClick={() => { for (const l of engine.surfaceReport(selected.id)) engine.log(l); focusCommand(); }}>Report</button>
            </div>
            {(selected.validation.errors.length > 0 || selected.validation.constraintErrors.length > 0) && (
              <div style={{ color: '#ff9c9c', marginTop: 3 }}>{[...selected.validation.errors, ...selected.validation.constraintErrors].slice(0, 4).map((e, i) => <div key={i}>Error: {e}</div>)}</div>
            )}
            {selected.validation.warnings.length > 0 && (
              <div className="muted small" style={{ marginTop: 3 }}>{selected.validation.warnings.slice(0, 3).map((w, i) => <div key={i}>Warning: {w}</div>)}</div>
            )}
          </div>
        )}
      </section>

      {/* Contours */}
      <section className="tp-section">
        <div className="prop-head">Contours {selected ? `· ${selected.name}` : ''}</div>
        <div style={{ display: 'flex', gap: 4, alignItems: 'center', flexWrap: 'wrap' }}>
          <label className="muted small">Interval <input value={interval} onChange={(e) => setInterval(e.target.value)} style={{ width: 44 }} /></label>
          <label className="muted small">Index <input value={indexInterval} onChange={(e) => setIndexInterval(e.target.value)} style={{ width: 36 }} /></label>
          <label className="muted small" title="Chaikin smoothing iterations for the display/export copy; the TIN is not changed">Smooth <input value={smooth} onChange={(e) => setSmooth(e.target.value)} style={{ width: 28 }} /></label>
          <button className="tb-btn primary" onClick={doContours} disabled={!selected}>Generate</button>
        </div>
        {selected?.contours && (
          <>
            <div className="muted small" style={{ marginTop: 3 }}>
              {selected.contours.lines.length} line(s), interval {selected.contours.interval} {verticalUnit}, index {selected.contours.indexInterval}{selected.contours.smoothed ? `, smoothed copy (${selected.contours.smoothIterations})` : ''}.
            </div>
            <div style={{ display: 'flex', gap: 4, marginTop: 3 }}>
              <button className="rb-mini" onClick={() => exportContours('geojson')}>Export GeoJSON</button>
              <button className="rb-mini" onClick={() => exportContours('dxf')}>Export DXF</button>
            </div>
          </>
        )}
      </section>

      {/* Inspection query */}
      <section className="tp-section">
        <div className="prop-head">Inspect elevation</div>
        <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
          <input placeholder="X" value={queryX} onChange={(e) => setQueryX(e.target.value)} style={{ width: 70 }} />
          <input placeholder="Y" value={queryY} onChange={(e) => setQueryY(e.target.value)} style={{ width: 70 }} />
          <button className="rb-mini" onClick={doQuery} disabled={!selected || queryX === '' || queryY === ''}>Query</button>
        </div>
        {queryResult && <div className="muted small" style={{ marginTop: 2 }}>{queryResult}</div>}
      </section>

      {/* Profiles and sections */}
      <section className="tp-section">
        <div className="prop-head">Profiles and sections</div>
        <label className="muted small">Alignment (x,y; x,y; ...)</label>
        <textarea rows={2} value={alignText} onChange={(e) => setAlignText(e.target.value)} style={{ width: '100%', fontFamily: 'monospace', fontSize: 11 }} />
        <div style={{ display: 'flex', gap: 4, alignItems: 'center', flexWrap: 'wrap', marginTop: 3 }}>
          <label className="muted small">Interval <input value={profileInterval} onChange={(e) => setProfileInterval(e.target.value)} style={{ width: 44 }} title="Profile sampling interval (empty = vertices only)" /></label>
          <button className="tb-btn primary" onClick={doProfile} disabled={!selected}>Sample profile</button>
        </div>
        {profile?.ok && (
          <div style={{ marginTop: 3 }}>
            <div className="muted small">Length {profile.length.toFixed(3)} {surfaceUnits} · stations {profile.samples.length} · elev {profile.minZ === null ? 'n/a' : `${profile.minZ.toFixed(2)}…${profile.maxZ!.toFixed(2)} ${verticalUnit}`}{profile.outsideCount ? ` · ${profile.outsideCount} outside` : ''}</div>
            {/* Basic profile plot */}
            <ProfileChart profile={profile} />
            <div className="muted small" style={{ maxHeight: 90, overflowY: 'auto', fontFamily: 'monospace' }}>
              {profile.samples.slice(0, 20).map((p) => (
                <div key={p.station}>S {p.station.toFixed(2)} {surfaceUnits} → {p.z === null ? 'outside' : `${p.z.toFixed(3)} ${verticalUnit}`}</div>
              ))}
              {profile.samples.length > 20 && <div>… {profile.samples.length - 20} more</div>}
            </div>
            <button className="rb-mini" style={{ marginTop: 3 }} onClick={exportProfile}>Export profile CSV</button>
          </div>
        )}
        <div style={{ display: 'flex', gap: 4, alignItems: 'center', flexWrap: 'wrap', marginTop: 5 }}>
          <label className="muted small">Stations <input value={stationText} onChange={(e) => setStationText(e.target.value)} style={{ width: 60 }} /></label>
          <label className="muted small">Offsets <input value={offsetText} onChange={(e) => setOffsetText(e.target.value)} style={{ width: 110 }} /></label>
          <button className="tb-btn" onClick={doSections} disabled={!selected}>Cross-sections</button>
        </div>
        {sections?.ok && (
          <div style={{ marginTop: 3 }}>
            <div className="muted small">{sections.sections.length} section(s).</div>
            <div className="muted small" style={{ maxHeight: 90, overflowY: 'auto', fontFamily: 'monospace' }}>
              {sections.sections.slice(0, 6).map((cs) => (
                <div key={cs.station}>S {cs.station.toFixed(2)} {surfaceUnits}: {cs.samples.map((p) => `${p.offset} ${surfaceUnits}:${p.z === null ? '—' : `${p.z.toFixed(2)} ${verticalUnit}`}`).join(' ')}</div>
              ))}
            </div>
            <button className="rb-mini" style={{ marginTop: 3 }} onClick={exportSections}>Export sections CSV</button>
          </div>
        )}
      </section>

      {/* Earthwork */}
      <section className="tp-section">
        <div className="prop-head">Earthwork (approximate)</div>
        {surfaces.length < 2 ? (
          <div className="muted small">Create two surfaces (existing and proposed) to compare cut and fill.</div>
        ) : (
          <>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <label className="muted small">Existing <select value={existingId} onChange={(e) => setExId(e.target.value)}>{surfaces.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
              <label className="muted small">Proposed <select value={proposedId} onChange={(e) => setPrId(e.target.value)}>{surfaces.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
              <div style={{ display: 'flex', gap: 4, alignItems: 'center', flexWrap: 'wrap' }}>
                <label className="muted small">Method <select value={method} onChange={(e) => setMethod(e.target.value as 'both' | 'grid' | 'tin')}><option value="both">Both (cross-check)</option><option value="grid">Grid</option><option value="tin">TIN</option></select></label>
                <label className="muted small">Grid <input value={gridSize} placeholder="auto" onChange={(e) => setGridSize(e.target.value)} style={{ width: 44 }} /></label>
              </div>
              <textarea rows={2} placeholder="Optional clipping polygon: x,y; x,y; x,y; x,y" value={boundaryText} onChange={(e) => setBoundaryText(e.target.value)} style={{ width: '100%', fontFamily: 'monospace', fontSize: 11 }} />
              <button className="tb-btn primary" onClick={doEarthwork} disabled={!existingId || !proposedId || existingId === proposedId}>Compute cut/fill</button>
            </div>
            {ew && (
              <div className="muted small" style={{ marginTop: 4, fontFamily: 'monospace', whiteSpace: 'pre-wrap' }}>
                {earthworkReport(ew, doc.getSurface(existingId)?.name ?? '', doc.getSurface(proposedId)?.name ?? '').slice(2, 5).join('\n')}
                {'\n'}Volumes are approximate; see the Output panel for assumptions.
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}

function ProfileChart({ profile }: { profile: ProfileResult }) {
  const pts = profile.samples.filter((p): p is { station: number; x: number; y: number; z: number } => p.z !== null);
  if (pts.length < 2) return null;
  const w = 232;
  const h = 72;
  const sMin = 0;
  const sMax = Math.max(profile.length, 1e-9);
  const zs = pts.map((p) => p.z);
  const zMin = Math.min(...zs);
  const zMax = Math.max(...zs);
  const dz = Math.max(zMax - zMin, 1e-9);
  const X = (s: number) => 4 + ((s - sMin) / (sMax - sMin)) * (w - 8);
  const Y = (z: number) => h - 6 - ((z - zMin) / dz) * (h - 14);
  const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${X(p.station).toFixed(1)} ${Y(p.z).toFixed(1)}`).join(' ');
  return (
    <svg width={w} height={h} style={{ background: '#06292e', borderRadius: 4, marginTop: 3 }} aria-label="Longitudinal profile chart">
      <line x1={4} y1={h - 6} x2={w - 4} y2={h - 6} stroke="#2a6f6a" strokeWidth={1} />
      <path d={d} fill="none" stroke="#ffd166" strokeWidth={1.5} />
      <text x={6} y={11} fill="#8fd3c7" fontSize={9}>{`${zMax.toFixed(2)}`}</text>
      <text x={6} y={h - 8} fill="#8fd3c7" fontSize={9}>{`${zMin.toFixed(2)}`}</text>
      <text x={w - 6} y={h - 8} fill="#8fd3c7" fontSize={9} textAnchor="end">{`${sMax.toFixed(1)}`}</text>
    </svg>
  );
}
