import { useEffect, useMemo, useRef, useState } from 'react';
import { engine, useEngineVersion } from '../engineInstance';
import { focusCommand } from '../ui/focus';
import { crsOptions, tryDescribeCrs } from '../engine/core/crs';
import {
  GEOREF_METHODS,
  GEOREF_METHOD_LABELS,
  GEOREF_MIN_POINTS,
  describeGeorefTransform,
  fitGeoref,
  formatControlPointsCsv,
  newControlPoint,
  parseControlPointsCsv,
  type ControlPoint,
  type GeorefMethod,
  type GeorefSource,
  type GeorefSourceKind,
} from '../engine/core/georef';
import { downloadText, readFileAsText, safeFileName } from '../actions';

const OPTIONS = crsOptions();
const GROUPS = ['Geographic', 'UTM northern hemisphere', 'UTM southern hemisphere'].map((group) => ({
  group,
  options: OPTIONS.filter((o) => o.group === group),
}));

function CrsSelect(props: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
}) {
  return (
    <label className="field georef-field" htmlFor={props.id}>
      <span>{props.label}</span>
      <select
        id={props.id}
        value={props.value}
        disabled={props.disabled}
        onChange={(e) => props.onChange(e.target.value)}
      >
        {GROUPS.map((g) => (
          <optgroup key={g.group} label={g.group}>
            {g.options.map((o) => (
              <option key={o.code} value={o.code}>
                {o.label}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </label>
  );
}

/**
 * Control Point Manager (Georeferencing workspace).
 * Draft state lives here; the fit is recomputed on every edit. Apply is the only action that
 * changes the drawing. The preview is a non-destructive ghost overlay drawn by the viewport.
 */
export function GeorefPanel() {
  useEngineVersion();
  const hasDoc = engine.hasActiveSession;
  const doc = hasDoc ? engine.doc : null;

  const [points, setPoints] = useState<ControlPoint[]>([]);
  const [sourceKind, setSourceKind] = useState<GeorefSourceKind>('local');
  const [sourceCrs, setSourceCrs] = useState('EPSG:32637');
  const [targetCrs, setTargetCrs] = useState('EPSG:32637');
  const [method, setMethod] = useState<GeorefMethod>('similarity');
  const [preview, setPreview] = useState(false);
  const [picking, setPicking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const csvInput = useRef<HTMLInputElement>(null);

  const drawingId = doc?.state.id ?? null;
  const appliedAt = doc?.state.georef?.appliedAt ?? null;

  // Reset the draft when the active drawing or its applied georeferencing changes.
  useEffect(() => {
    if (!doc) return;
    const g = doc.state.georef;
    const docCrs = tryDescribeCrs(doc.state.crs)?.code ?? null;
    setPoints(doc.state.controlPoints.map((p) => ({ ...p })));
    setSourceKind(g?.source.kind ?? 'local');
    setSourceCrs(g?.source.crs ?? docCrs ?? 'EPSG:32637');
    setTargetCrs(g?.targetCrs ?? 'EPSG:32637');
    setMethod(g?.method ?? 'similarity');
    setPreview(false);
    setNotice(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawingId, appliedAt]);

  // Remove the preview ghost when the panel unmounts.
  useEffect(
    () => () => {
      if (engine.georefPreview) engine.setGeorefPreview(null);
    },
    [],
  );

  const source: GeorefSource = useMemo(
    () => (sourceKind === 'crs' ? { kind: 'crs', crs: sourceCrs } : { kind: 'local', crs: null }),
    [sourceKind, sourceCrs],
  );

  const fit = useMemo(() => {
    if (!doc) return null;
    return fitGeoref(points, method, {
      targetCrs,
      source,
      drawingUnits: doc.state.units,
    });
  }, [doc, points, method, targetCrs, source]);

  // Preview ghost: set when requested and the fit is valid; always cleared otherwise.
  useEffect(() => {
    if (!hasDoc) return;
    if (preview && fit && fit.ok && fit.transform) {
      engine.setGeorefPreview(fit.transform);
    } else if (engine.georefPreview) {
      engine.setGeorefPreview(null);
    }
  }, [hasDoc, preview, fit]);

  if (!doc || !fit) {
    return <div className="empty-note">No drawing open. Use File &gt; New drawing or open a drawing first.</div>;
  }

  const state = doc.state;
  const georef = state.georef;
  const currentInfo = tryDescribeCrs(state.crs);
  const targetInfo = tryDescribeCrs(targetCrs);
  const unitLabel = targetInfo?.kind === 'geographic' ? '°' : 'm';
  const residualById = new Map(fit.residuals.map((r) => [r.id, r]));

  const commitPoints = (next: ControlPoint[]) => {
    setPoints(next);
    engine.doc.setControlPoints(next);
  };

  const updateCell = (id: string, field: keyof ControlPoint, raw: string) => {
    setPoints((prev) =>
      prev.map((p) => {
        if (p.id !== id) return p;
        if (field === 'label') return { ...p, label: raw };
        const v = raw.trim() === '' ? Number.NaN : Number(raw);
        return { ...p, [field]: Number.isFinite(v) ? v : Number.NaN };
      }),
    );
  };

  const commitCurrent = () => commitPoints(points.map((p) => ({ ...p })));

  const addPoint = () => {
    setNotice(null);
    commitPoints([...points, newControlPoint({ label: `CP${points.length + 1}` })]);
  };

  const deletePoint = (id: string) => {
    setNotice(null);
    commitPoints(points.filter((p) => p.id !== id));
  };

  const pickFor = async (rowId?: string) => {
    if (picking) return;
    setPicking(true);
    setNotice(null);
    try {
      const p = await engine.pickPoint(
        'GEOREF: pick a source control point in the drawing (or type x,y; Esc cancels):',
      );
      if (!p) {
        engine.log('Control point pick cancelled. The control point list was not changed.', 'warn');
        return;
      }
      if (rowId) {
        commitPoints(points.map((x) => (x.id === rowId ? { ...x, sourceX: p.x, sourceY: p.y } : x)));
      } else {
        commitPoints([
          ...points,
          newControlPoint({ label: `CP${points.length + 1}`, sourceX: p.x, sourceY: p.y }),
        ]);
      }
      engine.log(`Source control point picked at (${p.x}, ${p.y}) in drawing coordinates. Enter its target coordinates.`);
    } finally {
      setPicking(false);
      focusCommand();
    }
  };

  const onCsvFile = async (file: File | null) => {
    if (!file) return;
    setNotice(null);
    try {
      const text = await readFileAsText(file);
      const res = parseControlPointsCsv(text);
      for (const e of res.errors) engine.log(`Control point CSV: ${e}`, 'error');
      for (const w of res.warnings) engine.log(`Control point CSV: ${w}`, 'warn');
      if (res.errors.length) setNotice(`CSV import had ${res.errors.length} error(s). See the command output.`);
      if (res.points.length) {
        commitPoints([...points, ...res.points]);
        engine.log(`Imported ${res.points.length} control point(s) from "${file.name}". No point was dropped.`);
      } else if (!res.errors.length) {
        engine.log('Control point CSV: no control point rows were found.', 'warn');
      }
    } catch (err) {
      engine.log(err instanceof Error ? err.message : String(err), 'error');
    }
    focusCommand();
  };

  const exportCsv = () => {
    downloadText(
      `${safeFileName(state.name)}-control-points.csv`,
      formatControlPointsCsv(points),
      'text/csv',
    );
    engine.log(`Exported ${points.length} control point(s) to CSV (Label,SourceX,SourceY,TargetX,TargetY).`);
    focusCommand();
  };

  const onApply = () => {
    if (!fit.ok || !fit.transform) {
      setNotice('Georeferencing was not applied because the fit is not valid. Fix the reported errors first.');
      return;
    }
    const res = engine.applyGeoreferencing(fit, points, source);
    if (res.ok) {
      setPreview(false);
      setNotice(null);
    } else {
      setNotice('Georeferencing was not applied. See the command output for the reason.');
    }
    focusCommand();
  };

  const onCancel = () => {
    setPreview(false);
    engine.setGeorefPreview(null);
    setNotice('Georeferencing preview cancelled. The drawing was not changed.');
    engine.log('Georeferencing cancelled. No coordinate, entity or CRS was changed.');
    focusCommand();
  };

  const onRevert = () => {
    const res = engine.revertGeoreferencing();
    if (res.ok) {
      setPreview(false);
      setNotice(null);
    } else {
      setNotice('Revert failed. See the command output for the reason.');
    }
    focusCommand();
  };

  const togglePreview = (on: boolean) => {
    setNotice(null);
    if (on && !(fit.ok && fit.transform)) {
      setNotice('Preview needs a valid fit. Fix the reported errors first.');
      return;
    }
    setPreview(on);
  };

  return (
    <div className="georef-panel">
      {/* ---- Drawing status ---- */}
      <div className="georef-section">
        <div className="prop-head">Drawing</div>
        <div className="muted small">
          <b>{state.name}</b> · {state.entities.size} object(s) · units “{state.units}”
        </div>
        <div className="muted small">
          Drawing CRS:{' '}
          {state.crs
            ? `${state.crs}${currentInfo ? ` — ${currentInfo.name}` : ' (unsupported label)'}`
            : 'none (local coordinates)'}
        </div>
        <div className="muted small" role="status">
          Status:{' '}
          {georef
            ? `georeferenced to ${georef.targetCrs} with ${GEOREF_METHOD_LABELS[georef.method]}`
            : state.crs
              ? 'CRS label only; coordinates are not proven to be georeferenced'
              : 'local drawing coordinates'}
        </div>
      </div>

      {georef && (
        <div className="georef-section georef-applied">
          <div className="prop-head">Applied georeferencing</div>
          <div className="small">
            <div>Method: {GEOREF_METHOD_LABELS[georef.method]}</div>
            <div>
              Target CRS: {georef.targetCrs} · previous CRS: {georef.previousCrs ?? 'none (local)'}
            </div>
            <div>
              RMS: {georef.rms === null ? 'not defined (no redundancy)' : `${Number(georef.rms.toPrecision(5))} ${unitLabel} (dof ${georef.dof})`}
            </div>
            <div>
              Control points: {georef.controlPoints.length}
              {georef.approximatedCurves > 0 ? ` · approximated curves: ${georef.approximatedCurves}` : ''}
            </div>
            <div className="muted">Applied at {georef.appliedAt}</div>
          </div>
          <div className="georef-actions">
            <button
              type="button"
              className="tb-btn primary"
              onClick={onRevert}
              title="Un-apply the georeferencing with its exact inverse and restore the previous CRS (also in undo history)"
            >
              Revert georeferencing
            </button>
          </div>
          <div className="muted small">
            Revert uses the recorded inverse transform. Undo (Ctrl+Z) restores the exact previous
            state in one step. A new fit can be applied after reverting.
          </div>
        </div>
      )}

      {/* ---- CRS and method ---- */}
      <div className="georef-section">
        <div className="prop-head">Coordinate systems</div>
        <div className="georef-kind" role="radiogroup" aria-label="Source coordinate type">
          <label className="check">
            <input
              type="radio"
              name="georef-source-kind"
              checked={sourceKind === 'local'}
              onChange={() => setSourceKind('local')}
            />{' '}
            Local CAD coordinates
          </label>
          <label className="check">
            <input
              type="radio"
              name="georef-source-kind"
              checked={sourceKind === 'crs'}
              onChange={() => setSourceKind('crs')}
            />{' '}
            Source CRS
          </label>
        </div>
        {sourceKind === 'crs' && (
          <CrsSelect id="georef-source-crs" label="Source CRS" value={sourceCrs} onChange={setSourceCrs} />
        )}
        <CrsSelect id="georef-target-crs" label="Target CRS" value={targetCrs} onChange={setTargetCrs} />
        <div className="muted small">
          Source: {sourceKind === 'local' ? `local drawing coordinates in “${state.units}” (no CRS)` : `${sourceCrs} (${tryDescribeCrs(sourceCrs)?.name ?? 'unsupported'})`}
          <br />
          Target: {targetInfo ? `${targetInfo.code} — ${targetInfo.name}; coordinates in ${targetInfo.kind === 'geographic' ? 'degrees (longitude X, latitude Y)' : 'metres (easting X, northing Y)'}` : `${targetCrs} (unsupported)`}
        </div>
        {state.crs && sourceKind === 'local' && !georef && (
          <div className="crs-note small">
            The drawing has CRS label {state.crs}. With “Local CAD coordinates”, the fit treats the stored
            values as local coordinates and Apply replaces the CRS label with the target CRS. If the
            stored coordinates already are {state.crs}, choose “Source CRS” instead. CRS assignment,
            georeferencing and reprojection are different operations.
          </div>
        )}
        <label className="field georef-field" htmlFor="georef-method">
          <span>Transformation method</span>
          <select
            id="georef-method"
            value={method}
            onChange={(e) => setMethod(e.target.value as GeorefMethod)}
          >
            {GEOREF_METHODS.map((m) => (
              <option key={m} value={m}>
                {GEOREF_METHOD_LABELS[m]}
              </option>
            ))}
          </select>
        </label>
        <div className="muted small">
          Minimum {GEOREF_MIN_POINTS[method]} control point(s). All points in the list take part in the
          least-squares fit; none is dropped automatically. Outliers are flagged, not removed.
        </div>
      </div>

      {/* ---- Control points ---- */}
      <div className="georef-section">
        <div className="prop-head">Control points ({points.length})</div>
        <div className="georef-actions">
          <button type="button" className="tb-btn" onClick={addPoint} title="Add an empty control point row">
            ＋ Add point
          </button>
          <button
            type="button"
            className="tb-btn primary"
            disabled={picking}
            onClick={() => void pickFor()}
            title="Pick a source control point in the drawing with the mouse or type x,y"
          >
            {picking ? 'Picking…' : '⌖ Pick in drawing'}
          </button>
          <button
            type="button"
            className="tb-btn"
            onClick={() => csvInput.current?.click()}
            title="Import control points from CSV (Label,SourceX,SourceY,TargetX,TargetY)"
          >
            Import CSV
          </button>
          <button
            type="button"
            className="tb-btn"
            disabled={!points.length}
            onClick={exportCsv}
            title="Export the control point list as CSV"
          >
            Export CSV
          </button>
          <input
            ref={csvInput}
            type="file"
            accept=".csv,text/csv,text/plain"
            aria-label="Control point CSV file"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0] ?? null;
              e.target.value = '';
              void onCsvFile(f);
            }}
          />
        </div>
        <div className="muted small">
          CSV columns: Label, SourceX, SourceY, TargetX, TargetY (target = Easting/Northing, or
          longitude/latitude for EPSG:4326).
        </div>

        {points.length === 0 && (
          <div className="empty-note">
            No control points. Pick points in the drawing and enter their target Easting/Northing, or
            import a CSV file.
          </div>
        )}

        <div className="georef-cp-list">
          {points.map((p) => {
            const r = residualById.get(p.id);
            const incomplete = ![p.sourceX, p.sourceY, p.targetX, p.targetY].every(Number.isFinite);
            return (
              <div key={p.id} className={`georef-cp${r?.outlier ? ' outlier' : ''}`}>
                <div className="georef-cp-head">
                  <input
                    className="cp-input cp-label"
                    aria-label="Control point label"
                    defaultValue={p.label}
                    placeholder="Label"
                    onChange={(e) => updateCell(p.id, 'label', e.target.value)}
                    onBlur={commitCurrent}
                  />
                  <button
                    type="button"
                    className="icon-btn"
                    disabled={picking}
                    title="Pick the source location of this control point in the drawing"
                    aria-label={`Pick source location for ${p.label || p.id}`}
                    onClick={() => void pickFor(p.id)}
                  >
                    ⌖
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    title="Delete this control point"
                    aria-label={`Delete control point ${p.label || p.id}`}
                    onClick={() => deletePoint(p.id)}
                  >
                    ×
                  </button>
                </div>
                <div className="georef-cp-grid">
                  <label className="cp-field">
                    <span>Source X</span>
                    <input
                      className="cp-input"
                      type="number"
                      step="any"
                      defaultValue={Number.isFinite(p.sourceX) ? String(p.sourceX) : ''}
                      aria-label={`${p.label || p.id} source X`}
                      onChange={(e) => updateCell(p.id, 'sourceX', e.target.value)}
                      onBlur={commitCurrent}
                    />
                  </label>
                  <label className="cp-field">
                    <span>Source Y</span>
                    <input
                      className="cp-input"
                      type="number"
                      step="any"
                      defaultValue={Number.isFinite(p.sourceY) ? String(p.sourceY) : ''}
                      aria-label={`${p.label || p.id} source Y`}
                      onChange={(e) => updateCell(p.id, 'sourceY', e.target.value)}
                      onBlur={commitCurrent}
                    />
                  </label>
                  <label className="cp-field">
                    <span>Target Easting / X</span>
                    <input
                      className="cp-input"
                      type="number"
                      step="any"
                      defaultValue={Number.isFinite(p.targetX) ? String(p.targetX) : ''}
                      aria-label={`${p.label || p.id} target easting or X`}
                      onChange={(e) => updateCell(p.id, 'targetX', e.target.value)}
                      onBlur={commitCurrent}
                    />
                  </label>
                  <label className="cp-field">
                    <span>Target Northing / Y</span>
                    <input
                      className="cp-input"
                      type="number"
                      step="any"
                      defaultValue={Number.isFinite(p.targetY) ? String(p.targetY) : ''}
                      aria-label={`${p.label || p.id} target northing or Y`}
                      onChange={(e) => updateCell(p.id, 'targetY', e.target.value)}
                      onBlur={commitCurrent}
                    />
                  </label>
                </div>
                <div className={`georef-res${r?.outlier ? ' outlier' : ''}`}>
                  {incomplete ? (
                    <span className="muted">Incomplete: source and target coordinates are required.</span>
                  ) : r ? (
                    <>
                      <span>
                        Residual dX {Number(r.dx.toPrecision(4))}, dY {Number(r.dy.toPrecision(4))}, |r|{' '}
                        <b>
                          {Number(r.magnitude.toPrecision(4))} {unitLabel}
                        </b>
                      </span>
                      {r.outlier && <span className="georef-flag"> OUTLIER · kept in fit</span>}
                    </>
                  ) : (
                    <span className="muted">Residual: not available (fit not computed).</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* ---- Fit results ---- */}
      <div className="georef-section" aria-live="polite">
        <div className="prop-head">Transformation parameters and accuracy</div>
        {fit.errors.length > 0 && (
          <div className="georef-err" role="alert">
            <b>Cannot compute a valid transformation:</b>
            <ul>
              {fit.errors.map((e, i) => (
                <li key={i}>{e}</li>
              ))}
            </ul>
          </div>
        )}
        {fit.warnings.length > 0 && (
          <div className="georef-warn">
            <b>Warnings:</b>
            <ul>
              {fit.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          </div>
        )}
        {fit.ok && fit.transform && (
          <div className="georef-summary">
            <div className="small">
              <b>Parameters</b>
              {describeGeorefTransform(fit.transform).map((line, i) => (
                <div key={i} className="georef-param">
                  {line}
                </div>
              ))}
            </div>
            <div className="georef-stats">
              <span>
                RMS <b>{fit.rms === null ? 'n/a' : `${Number(fit.rms.toPrecision(5))} ${unitLabel}`}</b>
              </span>
              <span>
                RMS X {fit.rmsX === null ? 'n/a' : `${Number(fit.rmsX.toPrecision(5))} ${unitLabel}`}
              </span>
              <span>
                RMS Y {fit.rmsY === null ? 'n/a' : `${Number(fit.rmsY.toPrecision(5))} ${unitLabel}`}
              </span>
              <span>
                dof <b>{fit.dof}</b>
              </span>
              <span>
                points <b>{fit.pointCount}</b>
              </span>
              <span>scale {fit.scale === null ? 'n/a' : Number(fit.scale.toPrecision(8))}</span>
              <span>rotation {fit.rotationDeg === null ? 'n/a' : `${Number(fit.rotationDeg.toPrecision(6))}°`}</span>
              <span>det {fit.determinant === null ? 'n/a' : Number(fit.determinant.toPrecision(8))}</span>
              {fit.expectedUnitScale !== null && (
                <span>expected unit scale {Number(fit.expectedUnitScale.toPrecision(8))}</span>
              )}
            </div>
            {fit.rms === null && (
              <div className="muted small">
                No redundancy (dof 0): residuals are zero by construction and RMS is not defined. Add
                more control points to measure the fit error.
              </div>
            )}
            <div className="muted small">
              RMS is reported in target CRS units ({targetInfo?.kind === 'geographic' ? 'degrees' : 'metres'}),
              as √(Σ(dX²+dY²)/dof). Projected target values are grid values, not ground values.
            </div>
          </div>
        )}
      </div>

      {notice && (
        <div className="crs-note small" role="status">
          {notice}
        </div>
      )}

      {/* ---- Actions ---- */}
      <div className="georef-section georef-footer">
        <label className="check" title="Show the transformed drawing as a dashed ghost overlay (nothing is changed)">
          <input
            type="checkbox"
            checked={preview}
            disabled={georef !== null}
            onChange={(e) => togglePreview(e.target.checked)}
          />{' '}
          Preview transformation (dashed ghost)
        </label>
        <div className="georef-actions">
          <button
            type="button"
            className="tb-btn primary"
            disabled={!fit.ok || georef !== null}
            onClick={onApply}
            title={
              georef
                ? 'Revert the applied georeferencing before applying a new fit'
                : 'Transform the drawing, set the target CRS and record the transformation in the audit trail (one undo step)'
            }
          >
            Apply georeferencing
          </button>
          <button
            type="button"
            className="tb-btn"
            onClick={onCancel}
            title="Cancel the preview; the drawing is not changed"
          >
            Cancel
          </button>
        </div>
        <div className="muted small">
          Apply transforms every object once, keeps entity IDs, layers, properties and z values, sets
          the drawing CRS to {targetCrs} and stores the transformation record. Use Undo (Ctrl+Z) for
          exact restore or Revert for the inverse transform.
        </div>
      </div>
    </div>
  );
}
