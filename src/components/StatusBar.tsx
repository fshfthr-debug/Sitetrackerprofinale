import { engine, useEngineVersion } from '../engineInstance';
import { focusCommand } from '../ui/focus';
import { formatNumber, LENGTH_UNITS, type LengthUnit } from '../engine/core/units';
import { crsShortLabel, cursorReadout } from '../engine/core/coords';

interface Props {
  onOpenCrs: () => void;
}

export function StatusBar({ onOpenCrs }: Props) {
  useEngineVersion();
  const has = engine.hasActiveSession;
  const doc = has ? engine.doc : null;
  const s = has ? engine.session : null;
  const cur = engine.previewPoint ?? engine.cursorWorld;
  const crs = doc?.state.crs ?? null;
  const readout = cursorReadout(cur, crs, doc?.state.settings.coordinatePrecision ?? 3, doc?.state.units ?? 'm');
  const st = doc?.state.settings;
  const selCount = s?.selection.size ?? 0;

  const toggle = (
    key: 'gridVisible' | 'snapEnabled' | 'orthoEnabled' | 'polarEnabled' | 'osnapEnabled',
    label: string,
  ) => {
    engine.toggleBooleanSetting(key, label);
    focusCommand();
  };

  return (
    <footer className="statusbar">
      <div className="sb-item sb-coords" title={readout.title}>
        <span className="sb-coord-primary">{readout.primary}</span>
        {readout.secondary && <span className="sb-coord-secondary">{readout.secondary}</span>}
      </div>
      <div className="sb-item" title="Zoom level in pixels per drawing unit">
        {s ? `${formatNumber(s.view.scale, 2)} px/unit` : '—'}
      </div>
      <label className="sb-item sb-units" title="Drawing length unit for measurements. Changing the unit does not rescale existing coordinates. For EPSG:4326 drawings, coordinates are degrees.">
        Units
        <select
          value={doc?.state.units ?? 'm'}
          disabled={!has}
          onChange={(e) => {
            const ok = engine.runAction('Change drawing units', (d) => d.setUnits(e.target.value as LengthUnit));
            if (ok) engine.log('Drawing units changed; existing coordinates were not rescaled.', 'warn');
            focusCommand();
          }}
        >
          {LENGTH_UNITS.map((u) => (
            <option key={u} value={u}>
              {u}
            </option>
          ))}
        </select>
      </label>
      <button
        className={`sb-item sb-crs-btn${crs ? ' assigned' : ''}`}
        title={
          (crs
            ? `Coordinate reference system: ${crs}. Easting/northing or latitude/longitude is shown for the cursor.`
            : 'Coordinate reference system: not set. Drawings start without a CRS; latitude/longitude is not shown and no CRS is guessed.') +
          ' Click to open the CRS dialog.'
        }
        onClick={() => {
          onOpenCrs();
          focusCommand();
        }}
      >
        CRS: {crsShortLabel(crs)}
      </button>
      <div className="sb-spacer" />
      {st && (
        <>
          <button className={`sb-toggle${st.gridVisible ? ' on' : ''}`} title="Grid display (F7)" onClick={() => toggle('gridVisible', 'Grid')}>
            GRID
          </button>
          <button className={`sb-toggle${st.snapEnabled ? ' on' : ''}`} title={`Grid snap every ${st.snapSpacing} units (F9)`} onClick={() => toggle('snapEnabled', 'Grid snap')}>
            SNAP
          </button>
          <button className={`sb-toggle${st.orthoEnabled ? ' on' : ''}`} title="Ortho mode (F8)" onClick={() => toggle('orthoEnabled', 'Ortho')}>
            ORTHO
          </button>
          <button className={`sb-toggle${st.polarEnabled ? ' on' : ''}`} title={`Polar tracking at ${st.polarIncrementDeg}°`} onClick={() => toggle('polarEnabled', 'Polar tracking')}>
            POLAR
          </button>
          <button className={`sb-toggle${st.osnapEnabled ? ' on' : ''}`} title="Object snap: endpoint, midpoint, center, intersection, perpendicular, tangent, nearest, quadrant (F3)" onClick={() => toggle('osnapEnabled', 'Object snap')}>
            OSNAP
          </button>
        </>
      )}
      <div className="sb-item">{selCount ? `${selCount} selected` : 'No selection'}</div>
      <div className="sb-item sb-autosave" title="Open drawings are saved to browser storage every 15 seconds and restored on the next start">
        Autosave on
      </div>
    </footer>
  );
}
