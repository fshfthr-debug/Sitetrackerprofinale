import { useEffect, useState } from 'react';
import { engine, useEngineVersion } from '../engineInstance';
import { crsOptions, tryDescribeCrs } from '../engine/core/crs';
import { focusCommand } from '../ui/focus';

interface Props {
  open: boolean;
  onClose: () => void;
}

const OPTIONS = crsOptions();
const QUICK_PICKS = ['EPSG:4326', 'EPSG:32637', 'EPSG:32638'];
const GROUPED = ['Geographic', 'UTM northern hemisphere', 'UTM southern hemisphere'].map((group) => ({
  group,
  options: OPTIONS.filter((o) => o.group === group),
}));
const DEFAULT_TARGET = 'EPSG:32637';

export function CrsDialog({ open, onClose }: Props) {
  useEngineVersion();
  const hasDoc = engine.hasActiveSession;
  const current = hasDoc ? engine.doc.state.crs : null;
  const [target, setTarget] = useState<string>(DEFAULT_TARGET);

  useEffect(() => {
    if (!open) return;
    setTarget(current && tryDescribeCrs(current) ? current : DEFAULT_TARGET);
  }, [open, current]);

  if (!open) return null;

  const currentInfo = tryDescribeCrs(current);
  const targetInfo = tryDescribeCrs(target);
  const same = current !== null && targetInfo !== null && targetInfo.code === current;
  const differs = current !== null && targetInfo !== null && targetInfo.code !== current;
  const unsupportedCurrent = current !== null && currentInfo === null;

  const done = (ok: boolean) => {
    if (!ok) return; // The engine logged the reason to the Output panel.
    focusCommand();
    onClose();
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal crs-modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>Drawing coordinate reference system (CRS)</h3>
          <button className="modal-close" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="modal-body">
          {!hasDoc ? (
            <div className="muted">No drawing is open.</div>
          ) : (
            <>
              <div className="crs-current">
                <span className="muted">Current CRS</span>
                <b>
                  {current
                    ? currentInfo
                      ? `${currentInfo.code} — ${currentInfo.name}`
                      : `${current} (unsupported by the CRS engine)`
                    : 'Not set (local coordinates)'}
                </b>
              </div>

              {unsupportedCurrent ? (
                <>
                  <div className="crs-note">
                    This CRS is kept as a label only. The engine cannot transform it. The label is
                    never replaced silently.
                  </div>
                  <div className="modal-actions">
                    <button className="tb-btn primary" onClick={onClose}>
                      Close
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="crs-quick">
                    <span className="muted">Quick pick</span>
                    <div className="crs-quick-row">
                      {QUICK_PICKS.map((c) => (
                        <button key={c} className={`tb-btn${target === c ? ' primary' : ''}`} onClick={() => setTarget(c)}>
                          {c}
                        </button>
                      ))}
                    </div>
                    <div className="muted small">
                      Ethiopia: UTM zone 36N (EPSG:32636), 37N (EPSG:32637, central meridian 39°E) and 38N (EPSG:32638, 45°E).
                    </div>
                  </div>

                  <label className="form-label">
                    Target CRS
                    <select value={target} onChange={(e) => setTarget(e.target.value)}>
                      {GROUPED.map((g) => (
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

                  {targetInfo && (
                    <div className="crs-detail">
                      <div>
                        <span className="muted">Datum</span> {targetInfo.datum}
                      </div>
                      <div>
                        <span className="muted">Coordinate unit</span>{' '}
                        {targetInfo.coordinateUnit === 'degree'
                          ? 'degree (x = longitude, y = latitude)'
                          : 'metre (easting, northing)'}
                      </div>
                      {targetInfo.kind === 'utm' && (
                        <div>
                          <span className="muted">Zone</span> {targetInfo.zone}
                          {targetInfo.hemisphere} · central meridian {targetInfo.centralMeridian}°E
                        </div>
                      )}
                      <div>
                        <span className="muted">Area of use</span> {targetInfo.areaOfUse}
                      </div>
                    </div>
                  )}

                  {current === null && targetInfo && (
                    <>
                      <div className="crs-note">
                        This drawing has no CRS. Assigning one only records the reference system and
                        enables coordinate read-outs. Coordinates are <b>not</b> changed. Choose the
                        CRS that matches the data; the engine does not guess it.
                      </div>
                      <div className="modal-actions">
                        <button className="tb-btn" onClick={onClose}>
                          Cancel
                        </button>
                        <button className="tb-btn primary" onClick={() => done(engine.assignCrs(targetInfo.code))}>
                          Assign {targetInfo.code} (coordinates unchanged)
                        </button>
                      </div>
                    </>
                  )}

                  {same && (
                    <>
                      <div className="crs-note">This CRS is already assigned. Nothing to do.</div>
                      <div className="modal-actions">
                        <button className="tb-btn" onClick={onClose}>
                          Close
                        </button>
                      </div>
                    </>
                  )}

                  {differs && targetInfo && (
                    <>
                      <div className="crs-warning">
                        <b>Warning: the source CRS and the destination CRS differ.</b>
                        <div>
                          Source: {current} ({currentInfo?.name})
                        </div>
                        <div>
                          Destination: {targetInfo.code} ({targetInfo.name})
                        </div>
                        <div>
                          Every object coordinate will be transformed. The action is recorded in the
                          audit trail and can be undone with Ctrl+Z.
                        </div>
                      </div>
                      <div className="crs-note">
                        {targetInfo.kind === 'geographic'
                          ? 'After reprojection, coordinates are longitude (X) and latitude (Y) in degrees. DISTANCE and AREA use geodesic metres.'
                          : 'After reprojection, coordinates are easting and northing in metres; drawing units are set to "m".'}
                        {' '}Circles and arcs are transformed from control points.
                      </div>
                      <div className="modal-actions">
                        <button className="tb-btn" onClick={onClose}>
                          Cancel
                        </button>
                        <button
                          className="tb-btn primary"
                          onClick={() => done(engine.reprojectTo(targetInfo.code).ok)}
                        >
                          Reproject {current} → {targetInfo.code}
                        </button>
                      </div>
                    </>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
