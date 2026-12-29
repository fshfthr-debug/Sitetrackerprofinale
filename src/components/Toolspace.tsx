import { lazy, Suspense, useEffect, useState } from 'react';
import { engine, useEngineVersion } from '../engineInstance';
import { useUserRole } from '../auth';
import { focusCommand } from '../ui/focus';
import { describeEntityShort, ENTITY_GLYPH } from '../ui/describe';
import { LINETYPES, type Entity, type LineType } from '../engine/core/types';
import { CAD_COLORS } from '../engine/core/types';
import { gisCrsCompatibilityNote } from '../engine/core/gis';
import { downloadText, safeFileName } from '../actions';
import { GeorefPanel } from './GeorefPanel';
const SurveyTerrainPanel = lazy(() => import('./SurveyTerrainPanel').then((m) => ({ default: m.SurveyTerrainPanel })));
const CivilPanel = lazy(() => import('./CivilPanel').then((m) => ({ default: m.CivilPanel })));
const BoqPanel = lazy(() => import('./BoqPanel').then((m) => ({ default: m.BoqPanel })));
const CostPanel = lazy(() => import('./CostPanel').then((m) => ({ default: m.CostPanel })));
const PlanningPanel = lazy(() => import('./PlanningPanel').then((m) => ({ default: m.PlanningPanel })));
const ProgressPanel = lazy(() => import('./ProgressPanel').then((m) => ({ default: m.ProgressPanel })));
const AttributesPanel = lazy(() => import('./AttributesPanel').then((m) => ({ default: m.AttributesPanel })));
const MarkupPanel = lazy(() => import('./MarkupPanel').then((m) => ({ default: m.MarkupPanel })));


export type LeftTab = 'layers' | 'drawing' | 'gis' | 'markup' | 'georef' | 'terrain' | 'civil' | 'boq' | 'cost' | 'planning' | 'progress' | 'attributes';

interface Props {
  tab: LeftTab;
  onTab: (t: LeftTab) => void;
}

export function Toolspace({ tab, onTab }: Props) {
  const isManager = useUserRole() === 'manager';
  useEffect(() => {
    const managerTabs = new Set<LeftTab>(['georef', 'civil', 'boq', 'cost', 'planning']);
    if (!isManager && managerTabs.has(tab)) onTab('layers');
  }, [isManager, tab, onTab]);
  return (
    <aside className="left-panel">
      <div className="panel-tab-groups">
        <section className="panel-tab-group">
          <div className="panel-group-title">Workspace</div>
          <div className="panel-tabs panel-tabs-core">
            <button className={tab === 'layers' ? 'active' : ''} onClick={() => onTab('layers')}>
              Layer Manager
            </button>
            <button className={tab === 'drawing' ? 'active' : ''} onClick={() => onTab('drawing')}>
              Drawing Tree
            </button>
            <button className={tab === 'gis' ? 'active' : ''} onClick={() => onTab('gis')}>
              GIS Layers
            </button>
            <button className={tab === 'markup' ? 'active' : ''} onClick={() => onTab('markup')}>
              Markup
            </button>
          </div>
        </section>
        <section className="panel-tab-group">
          <div className="panel-group-title">Modules</div>
          <div className="panel-tabs panel-tabs-modules">
            {isManager && (
            <button className={tab === 'georef' ? 'active' : ''} onClick={() => onTab('georef')}>
              Georeference
            </button>
            )}
            <button className={tab === 'terrain' ? 'active' : ''} onClick={() => onTab('terrain')}>
              Survey &amp; Terrain
            </button>
            {isManager && (
            <button className={tab === 'civil' ? 'active' : ''} onClick={() => onTab('civil')}>
              Civil Design
            </button>
            )}
            {isManager && (
            <button className={tab === 'boq' ? 'active' : ''} onClick={() => onTab('boq')}>
              BOQ
            </button>
            )}
            {isManager && (
            <button className={tab === 'cost' ? 'active' : ''} onClick={() => onTab('cost')}>
              Cost Estimate
            </button>
            )}
            {isManager && (
            <button className={`planning-tab${tab === 'planning' ? ' active' : ''}`} onClick={() => onTab('planning')}>
              Resource Planning
            </button>
            )}
            <button className={`planning-tab${tab === 'progress' ? ' active' : ''}`} onClick={() => onTab('progress')}>
              Progress &amp; EVM
            </button>
            <button className={`planning-tab${tab === 'attributes' ? ' active' : ''}`} onClick={() => onTab('attributes')}>
              Attributes
            </button>
          </div>
        </section>
      </div>
      {tab === 'layers' && <LayersPanel />}
      {tab === 'drawing' && <DrawingTreePanel />}
      {tab === 'gis' && <GisLayersPanel />}
      {tab === 'markup' && <Suspense fallback={null}><MarkupPanel /></Suspense>}
      {/* Kept mounted so the control point draft survives tab switches. */}
      {isManager && (
      <div className="georef-host" hidden={tab !== 'georef'}>
        <GeorefPanel />
      </div>
      )}
      {tab === 'terrain' && <Suspense fallback={null}><SurveyTerrainPanel /></Suspense>}
      {isManager && tab === 'civil' && <Suspense fallback={null}><CivilPanel /></Suspense>}
      {isManager && tab === 'boq' && <Suspense fallback={null}><BoqPanel /></Suspense>}
      {isManager && tab === 'cost' && <Suspense fallback={null}><CostPanel /></Suspense>}
      {isManager && tab === 'planning' && <Suspense fallback={null}><PlanningPanel /></Suspense>}
      {tab === 'progress' && <Suspense fallback={null}><ProgressPanel /></Suspense>}
      {tab === 'attributes' && <Suspense fallback={null}><AttributesPanel /></Suspense>}
    </aside>
  );
}

function GisLayersPanel() {
  useEngineVersion();
  if (!engine.hasActiveSession) return <div className="empty-note">No drawing open.</div>;
  const doc = engine.doc;
  const layers = doc.orderedGisLayers();
  const crs = doc.state.crs;

  return (
    <div className="layers-panel">
      <div className="layer-actions">
        <span className="muted small">File &gt; Import GeoJSON adds a GIS layer. Layers keep their own CRS; display transforms a copy.</span>
      </div>
      <div className="layer-list">
        {layers.map((l) => (
          <div key={l.id} className="layer-row" title={`${l.name} · CRS ${l.crs ?? 'not set'} · ${l.features.length} feature(s)`}>
            <button
              className={`icon-btn${l.visible ? ' on' : ''}`}
              title={l.visible ? 'GIS layer is visible. Click to hide.' : 'GIS layer is hidden. Click to show.'}
              onClick={(e) => {
                e.stopPropagation();
                engine.runAction('Toggle GIS layer visibility', (d) => d.updateGisLayer(l.id, { visible: !l.visible }));
                focusCommand();
              }}
            >
              ◉
            </button>
            <input
              type="color"
              className="swatch-input"
              value={l.color}
              title="GIS layer colour"
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => {
                engine.runAction('Change GIS layer colour', (d) => d.updateGisLayer(l.id, { color: e.target.value }));
              }}
            />
            <span className="layer-name">{l.name}</span>
            <span className="tree-group-head" style={{ marginLeft: 'auto' }}>
              <span className="count">{l.features.length}</span>
            </span>
            <button
              className="icon-btn"
              title="Export this layer as GeoJSON (WGS 84, EPSG:4326)"
              onClick={(e) => {
                e.stopPropagation();
                const res = engine.exportGeoJson(l.id);
                if (res.ok && res.text) {
                  downloadText(`${safeFileName(l.name)}.geojson`, res.text, 'application/geo+json');
                  engine.log(`GIS layer "${l.name}" exported as GeoJSON (EPSG:4326).`);
                } else {
                  engine.log(res.error ?? 'GeoJSON export failed.', 'error');
                }
                focusCommand();
              }}
            >
              ⇩
            </button>
            <button
              className="icon-btn"
              title="Remove GIS layer (undoable)"
              onClick={(e) => {
                e.stopPropagation();
                engine.runAction('Remove GIS layer', (d) => d.removeGisLayer(l.id));
                focusCommand();
              }}
            >
              ×
            </button>
          </div>
        ))}
        {layers.length === 0 && <div className="empty-note">No GIS layers in this drawing.</div>}
      </div>
      {layers.map((l) => {
        const note = gisCrsCompatibilityNote(l.crs, crs);
        return note ? (
          <div key={`note-${l.id}`} className="muted small">
            <b>{l.name}:</b> {note}
          </div>
        ) : null;
      })}
    </div>
  );
}

function LayersPanel() {
  useEngineVersion();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const hasDoc = engine.hasActiveSession;
  const doc = hasDoc ? engine.doc : null;
  const layers = doc ? doc.orderedLayers() : [];

  useEffect(() => {
    if (selectedId && doc && !doc.getLayer(selectedId)) setSelectedId(null);
  }, [selectedId, doc]);

  if (!doc) return <div className="empty-note">No drawing open.</div>;

  const currentId = doc.state.currentLayerId;

  const addLayer = () => {
    engine.runAction('Add layer', (d) => {
      d.addLayer();
    });
    // Select the newest layer in the editor.
    const list = doc.orderedLayers();
    setSelectedId(list[list.length - 1]?.id ?? null);
    focusCommand();
  };

  return (
    <div className="layers-panel">
      <div className="layer-actions">
        <button className="tb-btn primary" onClick={addLayer} title="Add a new layer">
          ＋ New layer
        </button>
        <button
          className="tb-btn"
          title="Change the current layer (hidden works below)"
          onClick={() => {
            const next = layers.find((l) => l.id !== currentId);
            if (next) engine.runAction('Set current layer', (d) => d.setCurrentLayer(next.id));
            focusCommand();
          }}
        >
          Next current
        </button>
      </div>
      <div className="layer-list">
        {layers.map((l) => (
          <div
            key={l.id}
            className={`layer-row${l.id === currentId ? ' current' : ''}${l.id === selectedId ? ' selected' : ''}`}
            onClick={() => setSelectedId(l.id)}
            title={`${l.name}${l.id === currentId ? ' (current layer)' : ''}`}
          >
            <button
              className={`icon-btn${l.visible ? ' on' : ''}`}
              title={l.visible ? 'Layer is visible. Click to hide.' : 'Layer is hidden. Click to show.'}
              onClick={(e) => {
                e.stopPropagation();
                engine.runAction('Toggle layer visibility', (d) => d.updateLayer(l.id, { visible: !l.visible }));
                focusCommand();
              }}
            >
              ◉
            </button>
            <button
              className={`icon-btn${l.locked ? ' locked' : ''}`}
              title={l.locked ? 'Layer is locked. Click to unlock.' : 'Layer is unlocked. Click to lock.'}
              onClick={(e) => {
                e.stopPropagation();
                engine.runAction('Toggle layer lock', (d) => d.updateLayer(l.id, { locked: !l.locked }));
                focusCommand();
              }}
            >
              L
            </button>
            <input
              type="color"
              className="swatch-input"
              value={l.color}
              title="Layer colour"
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => {
                engine.runAction('Change layer colour', (d) => d.updateLayer(l.id, { color: e.target.value }));
              }}
            />
            <span className="layer-name">{l.name}</span>
            {l.id === currentId && <span className="layer-current">current</span>}
          </div>
        ))}
      </div>
      {selectedId && doc.getLayer(selectedId) && <LayerEditor key={selectedId} layerId={selectedId} />}
    </div>
  );
}

function LayerEditor({ layerId }: { layerId: string }) {
  useEngineVersion();
  const doc = engine.hasActiveSession ? engine.doc : null;
  const layer = doc?.getLayer(layerId);
  const [nameDraft, setNameDraft] = useState(layer?.name ?? '');
  useEffect(() => {
    setNameDraft(layer?.name ?? '');
  }, [layer?.id, layer?.name]);
  if (!doc || !layer) return null;

  const apply = (patch: Parameters<typeof doc.updateLayer>[1]) => {
    engine.runAction('Modify layer', (d) => d.updateLayer(layerId, patch));
  };
  const commitName = () => {
    const clean = nameDraft.trim();
    if (!clean || clean === layer.name) {
      setNameDraft(layer.name);
      return;
    }
    const ok = engine.runAction('Rename layer', (d) => d.updateLayer(layerId, { name: clean }));
    if (!ok) setNameDraft(layer.name);
    focusCommand();
  };

  return (
    <div className="layer-editor">
      <div className="prop-head">Layer properties</div>
      <label className="field">
        <span>Name</span>
        <input
          value={nameDraft}
          onChange={(e) => setNameDraft(e.target.value)}
          onBlur={commitName}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.currentTarget.blur();
            } else if (e.key === 'Escape') {
              setNameDraft(layer.name);
            }
          }}
        />
      </label>
      <label className="field">
        <span>Colour</span>
        <select value={CAD_COLORS.some((c) => c.hex.toLowerCase() === layer.color.toLowerCase()) ? layer.color.toLowerCase() : layer.color} onChange={(e) => apply({ color: e.target.value })}>
          {!CAD_COLORS.some((c) => c.hex.toLowerCase() === layer.color.toLowerCase()) && (
            <option value={layer.color}>{layer.color} (custom)</option>
          )}
          {CAD_COLORS.map((c) => (
            <option key={c.hex} value={c.hex}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>Line type</span>
        <select value={layer.lineType} onChange={(e) => apply({ lineType: e.target.value as LineType })}>
          {LINETYPES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>Line weight (mm)</span>
        <select value={String(layer.lineWeight)} onChange={(e) => apply({ lineWeight: Number(e.target.value) })}>
          {[0.13, 0.25, 0.35, 0.5, 0.7, 1, 1.4, 2].map((w) => (
            <option key={w} value={String(w)}>
              {w.toFixed(2)}
            </option>
          ))}
          {![0.13, 0.25, 0.35, 0.5, 0.7, 1, 1.4, 2].includes(layer.lineWeight) && (
            <option value={String(layer.lineWeight)}>{layer.lineWeight}</option>
          )}
        </select>
      </label>
      <label className="field">
        <span>Transparency</span>
        <input
          type="range"
          min={0}
          max={90}
          step={5}
          value={Math.round(layer.transparency * 100)}
          onChange={(e) => apply({ transparency: Number(e.target.value) / 100 })}
        />
        <span className="field-value">{Math.round(layer.transparency * 100)}%</span>
      </label>
      <div className="field-row">
        <label className="check">
          <input type="checkbox" checked={layer.visible} onChange={(e) => apply({ visible: e.target.checked })} /> Visible
        </label>
        <label className="check">
          <input type="checkbox" checked={layer.locked} onChange={(e) => apply({ locked: e.target.checked })} /> Locked
        </label>
      </div>
      <div className="field-row">
        <button
          className="tb-btn"
          disabled={layerId === doc.state.currentLayerId}
          onClick={() => {
            engine.runAction('Set current layer', (d) => d.setCurrentLayer(layerId));
            focusCommand();
          }}
        >
          Make current
        </button>
        <button
          className="tb-btn danger"
          title="Remove this layer (it must be empty, not current and not layer 0)"
          onClick={() => {
            const res = engine.doc.removeLayer(layerId);
            if (res.ok) engine.log(`Layer "${layer.name}" removed.`);
            else engine.log(`Layer not removed: ${res.reason ?? 'not possible'}`, 'warn');
            focusCommand();
          }}
        >
          Delete
        </button>
      </div>
      <div className="muted small">
        {layer.id === 'layer-0' ? 'Layer "0" is the base layer and cannot be removed.' : 'Layer edits are recorded in undo history.'}
      </div>
    </div>
  );
}

function DrawingTreePanel() {
  useEngineVersion();
  if (!engine.hasActiveSession) return <div className="empty-note">No drawing open.</div>;
  const doc = engine.doc;
  const layers = doc.orderedLayers();
  const byLayer = new Map<string, Entity[]>();
  for (const e of doc.entityList()) {
    const arr = byLayer.get(e.layerId) ?? [];
    arr.push(e);
    byLayer.set(e.layerId, arr);
  }
  const selection = engine.session.selection;

  return (
    <div className="tree">
      <div className="tree-summary">
        {doc.state.entities.size} object(s) · {layers.length} layer(s) · units {doc.state.units}
      </div>
      <div className="tree-scroll">
        {layers.map((l) => {
          const list = byLayer.get(l.id) ?? [];
          return (
            <div key={l.id} className="tree-group">
              <div className="tree-group-head">
                <span className="swatch" style={{ background: l.color }} />
                <span className="tree-layer-name">{l.name}</span>
                <span className="count">{list.length}</span>
              </div>
              {list.map((e) => (
                <button
                  key={e.id}
                  className={`tree-item${selection.has(e.id) ? ' selected' : ''}`}
                  title={`${e.type} · id ${e.id} · revision ${e.revision}`}
                  onClick={(ev) => {
                    const ids = new Set(selection);
                    if (ev.shiftKey) {
                      if (ids.has(e.id)) ids.delete(e.id);
                      else ids.add(e.id);
                    } else {
                      ids.clear();
                      ids.add(e.id);
                    }
                    engine.setSelection(Array.from(ids));
                    focusCommand();
                  }}
                >
                  <span className="glyph">{ENTITY_GLYPH[e.type] ?? '?'}</span>
                  <span className="tree-item-text">{describeEntityShort(e.geometry)}</span>
                </button>
              ))}
              {list.length === 0 && <div className="tree-empty">empty</div>}
            </div>
          );
        })}
        {doc.state.entities.size === 0 && (
          <div className="empty-note">
            The drawing is empty. Pick a tool (for example LINE) and click two points, or type <code>0,0</code> then{' '}
            <code>10,10</code>.
          </div>
        )}
      </div>
    </div>
  );
}
