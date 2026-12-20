import React, { useEffect, useMemo, useState } from 'react';
import proj4 from 'proj4';
import { tr } from '../i18n/ui';
import Icon from '../ui/Icon';
import { getWorkspaceSettings, subscribeWorkspaceSettings } from '../shell/workspaceSettings';

const WGS84 = '+proj=longlat +datum=WGS84 +no_defs';

// UTM zone for a longitude: Ethiopia spans 37N (36°–42°E) and 38N (42°–48°E).
function utmFor(lng) {
  const zone = Math.floor((lng + 180) / 6) + 1;
  return {
    zone,
    code: `EPSG:326${String(zone).padStart(2, '0')}`,
    def: `+proj=utm +zone=${zone} +datum=WGS84 +units=m +no_defs`
  };
}

// Ground resolution in metres per screen pixel at the current zoom and latitude.
function scaleMetresPerPixel(zoom, lat) {
  return (156543.03392 * Math.cos((lat * Math.PI) / 180)) / Math.pow(2, zoom);
}

export default function StatusBar({
  cursor, zoom, elevation, workingCrs, layers = 0, projectName, theme, basemap, basemapNote,
  leftOpen, onToggleLeftDrawer, inspectorOpen, onToggleInspectorDrawer, onOpenEvidence
}) {
  const [coordinateFormat, setCoordinateFormat] = useState(() => getWorkspaceSettings().coordinateFormat);
  useEffect(() => subscribeWorkspaceSettings(next => setCoordinateFormat(next.coordinateFormat)), []);
  const utm = useMemo(() => (cursor ? utmFor(cursor.lng) : null), [cursor]);

  const easting = useMemo(() => {
    if (!cursor || !utm) return null;
    try {
      const [x, y] = proj4(WGS84, utm.def, [cursor.lng, cursor.lat]);
      return { x, y };
    } catch (err) {
      return null;
    }
  }, [cursor, utm]);

  const ratio = cursor ? scaleMetresPerPixel(zoom, cursor.lat) : null;
  const scaleLabel = ratio
    ? ratio >= 1000 ? `1:${Math.round((ratio * 96) / 0.0254).toLocaleString()}` : `${ratio.toFixed(2)} m/px`
    : '—';

  return (
    <footer className="telemetry" aria-label={tr('Map telemetry')}>
      <span className="tel-item tel-brand"><span className="tel-dot" />{projectName || tr('No project')}</span>
      {coordinateFormat === 'latlng' ? (
        <>
          <span className="tel-item tel-coord tel-lat">
            <span className="tel-key">LAT</span>
            {cursor ? cursor.lat.toFixed(6) : '—'}
          </span>
          <span className="tel-item tel-coord tel-lng">
            <span className="tel-key">LNG</span>
            {cursor ? cursor.lng.toFixed(6) : '—'}
          </span>
        </>
      ) : (
        <>
          <span className="tel-item tel-coord tel-utm">
            <span className="tel-key">{utm ? `${utm.zone}N E` : 'E'}</span>
            {easting ? easting.x.toFixed(2) : '—'}
          </span>
          <span className="tel-item tel-coord tel-utm">
            <span className="tel-key">{utm ? `${utm.zone}N N` : 'N'}</span>
            {easting ? easting.y.toFixed(2) : '—'}
          </span>
        </>
      )}
      <span className="tel-item tel-elev">
        <span className="tel-key">{tr("ELEV")}</span>
        {Number.isFinite(elevation) ? `${elevation.toFixed(1)} m` : '—'}
      </span>
      <span className="tel-item tel-zoom">
        <span className="tel-key">{tr('ZOOM')}</span>
        {zoom.toFixed(2)}
      </span>
      <span className="tel-item tel-scale">
        <span className="tel-key">{tr('SCALE')}</span>
        {scaleLabel}
      </span>
      <span className="tel-item tel-layers">
        <span className="tel-key">{tr('LAYERS')}</span>
        {layers}
      </span>
      <span className="tel-item tel-spacer" />
      <span className="tel-tools" role="group" aria-label={tr('Map panels')}>
        {onToggleLeftDrawer && (
          <button
            type="button"
            className={`tel-tool${leftOpen ? ' is-active' : ''}`}
            aria-pressed={Boolean(leftOpen)}
            onClick={onToggleLeftDrawer}
            title={tr('Layers')}
            aria-label={tr('Layers')}
          >
            <Icon name="layers" size={13} /><span>{tr('Layers')}</span>
          </button>
        )}
        {onToggleInspectorDrawer && (
          <button
            type="button"
            className={`tel-tool${inspectorOpen ? ' is-active' : ''}`}
            aria-pressed={Boolean(inspectorOpen)}
            onClick={onToggleInspectorDrawer}
            title={tr('Inspector')}
            aria-label={tr('Inspector')}
          >
            <Icon name="panel" size={13} /><span>{tr('Inspector')}</span>
          </button>
        )}
        {onOpenEvidence && (
          <button
            type="button"
            className="tel-tool"
            onClick={onOpenEvidence}
            title={tr('Field evidence')}
            aria-label={tr('Field evidence')}
          >
            <Icon name="camera" size={13} /><span>{tr('Field evidence')}</span>
          </button>
        )}
      </span>
      <span className="tel-sep" aria-hidden="true" />
      <span
        className={`tel-item tel-basemap${basemapNote ? ' is-fallback' : ''}`}
        title={basemapNote || `Basemap source: ${basemap || tr('Esri raster')}`}
      >
        <span className="tel-key">{tr("BASE")}</span>
        {basemap || tr('Esri raster')}
      </span>
      <span className="tel-item tel-theme">{theme === 'light' ? tr('Light GIS') : tr('Dark GIS')}</span>
      <span className="tel-badge" title={tr("Working coordinate reference system")}>{workingCrs || tr('EPSG:4326')}</span>
    </footer>
  );
}
