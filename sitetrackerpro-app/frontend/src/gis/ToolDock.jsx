import React from 'react';
import { tr } from '../i18n/ui';
import Icon from '../ui/Icon';

// Primary map tools. Shortcuts are single keys, advertised in the tooltip and the sub-toolbar.
// `group` splits the rail into the four logical blocks an engineer expects: navigate, measure,
// earthworks, georeference. A hairline divider renders wherever the group changes.
// Labels and hints are kept as English keys and translated while rendering: calling tr() here
// would freeze them in whatever language was active when this module was first imported.
export const MAP_TOOLS = [
  { id: 'select', group: 'navigate', label: 'Select / Inspect', icon: 'cursor', key: 'V', hint: 'Click a feature to inspect it' },
  { id: 'pan', group: 'navigate', label: 'Pan', icon: 'pan', key: 'H', hint: 'Drag to pan the map' },
  { id: 'measure', group: 'measure', label: 'Measure Distance / Area', icon: 'ruler', key: 'M', hint: 'Click to add points, double-click to finish' },
  { id: 'draw', group: 'measure', label: 'Draw Polygon / Point', icon: 'pen', key: 'D', hint: 'Click vertices, double-click to close the polygon' },
  { id: 'cut-fill', group: 'earthworks', label: 'Cut / Fill Volume', icon: 'cutfill', key: 'C', hint: 'Draw a polygon and compute volumes against a DEM' },
  { id: 'clash', group: 'earthworks', label: 'Clash Check', icon: 'clash', key: 'K', hint: 'Check clearance between layers or slope hazards' },
  { id: 'georef', group: 'georeference', label: 'Georeference', icon: 'georef', key: 'G', hint: 'Fit a raster or drawing to survey control' }
];

export function ToolDock({ activeTool, onTool, collapsed = false }) {
  return (
    <div className={`tool-dock${collapsed ? ' collapsed' : ''}`} role="toolbar" aria-label={tr('Map tools')} aria-orientation="vertical">
      {MAP_TOOLS.map((tool, index) => {
        const label = tr(tool.label);
        return (
          <React.Fragment key={tool.id}>
            {index > 0 && MAP_TOOLS[index - 1].group !== tool.group && (
              <span className="tool-dock-divider" role="presentation" />
            )}
            <button
              type="button"
              className={`tool-btn${activeTool === tool.id ? ' active' : ''}`}
              aria-pressed={activeTool === tool.id}
              onClick={() => onTool(tool.id)}
              title={`${label} (${tool.key})`}
            >
              <Icon name={tool.icon} size={16} />
              <span className="tool-tip">
                <strong>{label}</strong>
                <small>{tr(tool.hint)}</small>
                <kbd>{tool.key}</kbd>
              </span>
            </button>
          </React.Fragment>
        );
      })}
    </div>
  );
}

const MEASURE_MODES = [
  { id: 'distance', label: 'Distance' },
  { id: 'area', label: 'Area' }
];

const DRAW_MODES = [
  { id: 'polygon', label: 'Polygon' },
  { id: 'point', label: 'Point' }
];

const UNITS = [
  { id: 'metric', label: 'm / m² / ha' },
  { id: 'imperial', label: 'ft / acre' }
];

/**
 * Contextual sub-toolbar pill. It shows only what the active tool needs: sub-modes, snapping,
 * units and the live measurement or the drawing state.
 */
export function ContextToolbar({
  activeTool,
  options,
  onChange,
  readout,
  onClear,
  onUndo,
  onFinish,
  canFinish = false,
  canUndo = false
}) {
  const tool = MAP_TOOLS.find(item => item.id === activeTool);
  if (!tool) return null;

  const isSimple = activeTool === 'select' || activeTool === 'pan' || activeTool === 'georef';
  if (isSimple) return null;

  const toolLabel = tr(tool.label);
  const toolHint = tr(tool.hint);

  return (
    <div className="map-subbar" role="toolbar" aria-label={`${toolLabel} options`}>
      <span className="subbar-tool"><Icon name={tool.icon} size={13} /> {toolLabel}</span>
      <span className="subbar-sep" />

      {activeTool === 'measure' && (
        <div className="subbar-seg" role="group" aria-label={tr('Measurement type')}>
          {MEASURE_MODES.map(mode => (
            <button
              key={mode.id}
              type="button"
              className={options.measureMode === mode.id ? 'active' : ''}
              onClick={() => onChange({ measureMode: mode.id })}
            >
              {tr(mode.label)}
            </button>
          ))}
        </div>
      )}

      {activeTool === 'draw' && (
        <div className="subbar-seg" role="group" aria-label={tr('Draw type')}>
          {DRAW_MODES.map(mode => (
            <button
              key={mode.id}
              type="button"
              className={options.drawMode === mode.id ? 'active' : ''}
              onClick={() => onChange({ drawMode: mode.id })}
            >
              {tr(mode.label)}
            </button>
          ))}
        </div>
      )}

      {(activeTool === 'measure' || activeTool === 'draw' || activeTool === 'cut-fill') && (
        <>
          <label className="subbar-check">
            <input
              type="checkbox"
              checked={options.snap}
              onChange={event => onChange({ snap: event.target.checked })}
            />
            {tr('Snap')}
          </label>
          <label className="subbar-field">
            {tr('Unit')}
            <select value={options.units} onChange={event => onChange({ units: event.target.value })}>
              {UNITS.map(unit => <option key={unit.id} value={unit.id}>{unit.label}</option>)}
            </select>
          </label>
          <span className="subbar-sep" />
        </>
      )}

      {readout && <span className="subbar-readout">{readout}</span>}

      <span className="subbar-spacer" />

      {onUndo && activeTool !== 'clash' && (
        <button
          type="button"
          className="subbar-action"
          onClick={onUndo}
          disabled={!canUndo}
          title={`${tr('Undo')} (Ctrl+Z)`}
        >
          {tr('Undo')}
        </button>
      )}
      {activeTool !== 'clash' && onClear && (
        <button type="button" className="subbar-action" onClick={onClear} disabled={!canUndo && !readout}>{tr('Clear')}</button>
      )}
      {canFinish && onFinish && (
        <button type="button" className="subbar-action primary" onClick={onFinish}>{tr("Finish")}</button>
      )}
      <span className="subbar-hint">{toolHint}</span>
    </div>
  );
}
