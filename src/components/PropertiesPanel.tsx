import { useEffect, useRef } from 'react';
import { engine, useEngineVersion } from '../engineInstance';
import { focusCommand } from '../ui/focus';
import { geometryRows } from '../ui/describe';
import { CAD_COLORS } from '../engine/core/types';
import { formatNumber } from '../engine/core/units';

interface Props {
  tab: 'properties' | 'output';
  onTab: (t: 'properties' | 'output') => void;
}

export function PropertiesPanel({ tab, onTab }: Props) {
  useEngineVersion();
  return (
    <aside className="right-panel">
      <div className="panel-tabs">
        <button className={tab === 'properties' ? 'active' : ''} onClick={() => onTab('properties')}>
          Properties
        </button>
        <button className={tab === 'output' ? 'active' : ''} onClick={() => onTab('output')}>
          Output{engine.messages.length ? ` (${engine.messages.length})` : ''}
        </button>
      </div>
      {tab === 'properties' ? <PropertiesBody /> : <OutputBody />}
    </aside>
  );
}

function PropertiesBody() {
  if (!engine.hasActiveSession) return <div className="empty-note">No drawing open.</div>;
  const doc = engine.doc;
  const sel = engine.selectedEntities();
  const selSurface = engine.selectedSurfaceId ? doc.getSurface(engine.selectedSurfaceId) : undefined;

  if (sel.length === 0) {
    return (
      <div className="prop-body">
        {selSurface && (
          <>
            <div className="prop-head">Surface · {selSurface.name}</div>
            <div className="prop-row"><span>Id</span><b>{selSurface.id}</b></div>
            <div className="prop-row"><span>Source</span><b>{selSurface.metadata.source}</b></div>
            <div className="prop-row"><span>CRS</span><b>{selSurface.crs ?? 'not set'}</b></div>
            <div className="prop-row"><span>Points</span><b>{selSurface.points.length}</b></div>
            <div className="prop-row"><span>Triangles</span><b>{selSurface.triangles.length}</b></div>
            <div className="prop-row"><span>Breaklines / holes</span><b>{selSurface.breaklines.length} / {selSurface.holes.length}</b></div>
            <div className="prop-row"><span>Boundary</span><b>{selSurface.boundary ? 'yes' : 'no'}</b></div>
            <div className="prop-row"><span>Elevation range</span><b>{selSurface.metadata.elevationRange ? `${selSurface.metadata.elevationRange[0].toFixed(3)} … ${selSurface.metadata.elevationRange[1].toFixed(3)} ${selSurface.metadata.verticalUnit}` : 'n/a'}</b></div>
            <div className="prop-row"><span>Contours</span><b>{selSurface.contours ? `${selSurface.contours.lines.length} lines @ ${selSurface.contours.interval}` : 'none'}</b></div>
            <div className="prop-row"><span>Validation</span><b style={{ color: selSurface.validation.ok ? undefined : '#ff9c9c' }}>{selSurface.validation.ok ? 'passed' : 'has errors'}</b></div>
            <div className="prop-row"><span>Version / modified</span><b>v{selSurface.version} · {new Date(selSurface.provenance.modifiedAt).toLocaleString()}</b></div>
            {selSurface.validation.warnings.slice(0, 3).map((w, i) => (<div key={i} className="hint">Warning: {w}</div>))}
            {[...selSurface.validation.errors, ...selSurface.validation.constraintErrors].slice(0, 3).map((e, i) => (<div key={i} className="hint" style={{ color: '#ff9c9c' }}>Error: {e}</div>))}
          </>
        )}
        <div className="prop-head">Drawing</div>
        <div className="prop-row">
          <span>Name</span>
          <b>{doc.state.name}</b>
        </div>
        <div className="prop-row">
          <span>Units</span>
          <b>{doc.state.units}</b>
        </div>
        <div className="prop-row">
          <span>CRS</span>
          <b>{doc.state.crs ?? 'Not set (local coordinates)'}</b>
        </div>
        <div className="prop-row">
          <span>Objects</span>
          <b>{doc.state.entities.size}</b>
        </div>
        <div className="prop-row">
          <span>Layers</span>
          <b>{doc.state.layers.size}</b>
        </div>
        <div className="prop-row">
          <span>Project</span>
          <b>{doc.state.projectId ?? '—'}</b>
        </div>
        <div className="prop-row">
          <span>Modified</span>
          <b>{new Date(doc.state.modifiedAt).toLocaleString()}</b>
        </div>
        <div className="prop-row">
          <span>Undo steps</span>
          <b>{doc.canUndo ? doc.undoLabel ?? 'available' : 'none'}</b>
        </div>
        <div className="hint">
          Select an object to inspect it. Drag left → right for a window selection (fully inside); drag right → left for a
          crossing selection. Hold Shift to add or remove objects. Right click acts as Enter; Esc cancels.
        </div>
      </div>
    );
  }

  const layers = doc.orderedLayers();
  const editable = sel.filter((e) => !doc.isEntityLocked(e));
  const single = sel.length === 1 ? sel[0] : null;

  const applyLayer = (layerId: string) => {
    if (!layerId) return;
    engine.runAction('Change layer', (d) => {
      for (const e of editable) d.updateEntity(e.id, { layerId });
    });
    focusCommand();
  };

  const applyColor = (value: string) => {
    const color = value === '' ? null : value;
    engine.runAction('Change colour', (d) => {
      for (const e of editable) d.updateEntity(e.id, { color });
    });
    focusCommand();
  };

  const sameLayer = sel.every((e) => e.layerId === sel[0].layerId);
  const sameColor = sel.every((e) => e.color === sel[0].color);

  return (
    <div className="prop-body">
      <div className="prop-head">
        {single ? `${single.type.toUpperCase()} · ${single.id}` : `${sel.length} objects selected`}
      </div>

      <label className="field">
        <span>Layer</span>
        <select
          value={sameLayer && editable.length ? editable[0].layerId : ''}
          disabled={editable.length === 0}
          onChange={(e) => applyLayer(e.target.value)}
        >
          {!sameLayer && <option value="">(mixed)</option>}
          {layers.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
              {l.locked ? ' (locked)' : ''}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>Colour</span>
        <select
          value={sameColor ? (editable[0]?.color ?? '') : '__mixed'}
          disabled={editable.length === 0}
          onChange={(e) => applyColor(e.target.value)}
        >
          {!sameColor && <option value="__mixed">(mixed)</option>}
          <option value="">ByLayer</option>
          {CAD_COLORS.map((c) => (
            <option key={c.hex} value={c.hex}>
              {c.name}
            </option>
          ))}
          {editable[0]?.color && !CAD_COLORS.some((c) => c.hex.toLowerCase() === editable[0].color!.toLowerCase()) && (
            <option value={editable[0].color}>{editable[0].color} (custom)</option>
          )}
        </select>
      </label>

      {single && (
        <>
          <div className="prop-head">Geometry ({doc.state.units})</div>
          {geometryRows(single.geometry, doc.state.units).map((r) => (
            <div className="prop-row" key={r.label}>
              <span>{r.label}</span>
              <b>{r.value}</b>
            </div>
          ))}
          <div className="prop-head">Record</div>
          <div className="prop-row">
            <span>Layer</span>
            <b>{doc.getLayer(single.layerId)?.name ?? '(missing)'}</b>
          </div>
          <div className="prop-row">
            <span>Revision</span>
            <b>{single.revision}</b>
          </div>
          <div className="prop-row">
            <span>CRS</span>
            <b>{single.crs ?? 'Not set'}</b>
          </div>
          <div className="prop-row">
            <span>Source</span>
            <b>{single.source ? `${single.source.format ?? 'file'}: ${single.source.file ?? '—'}` : 'Drawn in engine'}</b>
          </div>
          <div className="prop-row">
            <span>Created</span>
            <b>{new Date(single.createdAt).toLocaleString()}</b>
          </div>
          <div className="prop-row">
            <span>Modified</span>
            <b>{new Date(single.modifiedAt).toLocaleString()}</b>
          </div>
        </>
      )}

      {!single && (
        <>
          <div className="prop-head">Selection summary</div>
          <div className="prop-row">
            <span>Count</span>
            <b>{sel.length}</b>
          </div>
          {editable.length < sel.length && (
            <div className="hint warn">
              {sel.length - editable.length} object(s) are on locked layers and cannot be edited.
            </div>
          )}
          {sameLayer && (
            <div className="prop-row">
              <span>Layer</span>
              <b>{doc.getLayer(sel[0].layerId)?.name ?? '(missing)'}</b>
            </div>
          )}
          {sameColor && (
            <div className="prop-row">
              <span>Colour</span>
              <b>{sel[0].color ?? 'ByLayer'}</b>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function OutputBody() {
  const bottomRef = useRef<HTMLDivElement>(null);
  const messages = engine.messages;
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [messages.length]);
  return (
    <div className="output-panel">
      <div className="output-head">
        <span>Command output</span>
        <button className="mini-btn" onClick={() => engine.clearMessages()}>
          Clear
        </button>
      </div>
      <div className="output-scroll">
        {messages.length === 0 && <div className="empty-note">Messages from commands and measurements appear here.</div>}
        {messages.map((m, i) => (
          <div key={`${m.at}-${i}`} className={`out-line ${m.level}`}>
            <span className="out-time">
              {new Date(m.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
            </span>
            <span>{m.text}</span>
          </div>
        ))}
        <div ref={bottomRef} />
      </div>
      <div className="output-summary">
        {engine.hasActiveSession && (
          <>
            Undo stack: {engine.doc.canUndo ? engine.doc.undoLabel : 'empty'} · Redo stack:{' '}
            {engine.doc.canRedo ? engine.doc.redoLabel : 'empty'} · Zoom {formatNumber(engine.session.view.scale, 2)} px/unit
          </>
        )}
      </div>
    </div>
  );
}
