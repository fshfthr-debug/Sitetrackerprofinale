import { useState } from 'react';
import { engine, useEngineVersion } from '../engineInstance';
import { focusCommand } from '../ui/focus';
import { useIsManager } from '../auth';
import type { ProjectAdapter, ProjectInfo } from '../engine/projects';
import { FileMenu } from './FileMenu';

interface Btn {
  label: string;
  glyph: string;
  hint: string;
  command?: string;
  action?: () => void;
  active?: boolean;
}

interface Props {
  adapter: ProjectAdapter;
  project: ProjectInfo;
  onOpenLayers: () => void;
  onOpenCrs: () => void;
  onOpenGeoref: () => void;
  onOpenTerrain: () => void;
  onOpenCivil: () => void;
  onOpenCompare?: () => void;
  onOpenMarkup?: () => void;
}

function RibbonBtn({ btn, disabled }: { btn: Btn; disabled?: boolean }) {
  return (
    <button
      className={`rb-btn${btn.active ? ' active' : ''}`}
      title={btn.hint}
      disabled={disabled}
      onClick={() => {
        if (btn.command) void engine.startCommand(btn.command);
        else btn.action?.();
        focusCommand();
      }}
    >
      <span className="rb-glyph">{btn.glyph}</span>
      <span className="rb-label">{btn.label}</span>
    </button>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rb-group">
      <div className="rb-group-body">{children}</div>
      <div className="rb-group-title">{title}</div>
    </div>
  );
}

const DRAW_BTNS: Omit<Btn, 'action'>[] = [
  { label: 'Line', glyph: '╱', command: 'LINE', hint: 'LINE (L): draw line segments' },
  { label: 'Polyline', glyph: '⌁', command: 'PLINE', hint: 'PLINE (PL): draw a polyline; type C to close' },
  { label: 'Circle', glyph: '◯', command: 'CIRCLE', hint: 'CIRCLE (C): center and radius' },
  { label: 'Arc', glyph: '◜', command: 'ARC', hint: 'ARC (A): arc through three points' },
  { label: 'Rectangle', glyph: '▭', command: 'RECTANGLE', hint: 'RECTANGLE (REC): two opposite corners' },
  { label: 'Polygon', glyph: '⬡', command: 'POLYGON', hint: 'POLYGON (POL): regular polygon, inscribed' },
  { label: 'Text', glyph: 'T', command: 'TEXT', hint: 'TEXT: place single-line text' },
  { label: 'MText', glyph: '¶', command: 'MTEXT', hint: 'MTEXT (MT): place multiline text; empty line to finish' },
  { label: 'DimLinear', glyph: '↔', command: 'DIMLINEAR', hint: 'DIMLINEAR (DIM): horizontal or vertical dimension' },
  { label: 'DimAligned', glyph: '⤢', command: 'DIMALIGNED', hint: 'DIMALIGNED (DIMALI): aligned dimension' },
  { label: 'Hatch', glyph: '▨', command: 'HATCH', hint: 'HATCH: fill a closed polyline or circle' },
  { label: 'Block', glyph: '❒', command: 'BLOCK', hint: 'BLOCK (B): define a named block from selected objects' },
  { label: 'Insert', glyph: '⊞', command: 'INSERT', hint: 'INSERT (I): insert a named block at a point' },
  { label: 'Point', glyph: '•', command: 'POINT', hint: 'POINT (PO): place a point' },
];

const MODIFY_BTNS: Omit<Btn, 'action'>[] = [
  { label: 'Move', glyph: '↔', command: 'MOVE', hint: 'MOVE (M): move the selection' },
  { label: 'Copy', glyph: '⧉', command: 'COPY', hint: 'COPY (CO): copy the selection' },
  { label: 'Rotate', glyph: '↻', command: 'ROTATE', hint: 'ROTATE (RO): rotate the selection' },
  { label: 'Scale', glyph: '⤢', command: 'SCALE', hint: 'SCALE (SC): scale the selection' },
  { label: 'Mirror', glyph: '⇆', command: 'MIRROR', hint: 'MIRROR (MI): mirrored copies across an axis' },
  { label: 'Offset', glyph: '⇉', command: 'OFFSET', hint: 'OFFSET (O): parallel copy of a line, polyline, circle or arc' },
  { label: 'Trim', glyph: '✂', command: 'TRIM', hint: 'TRIM (TR): trim at cutting edges' },
  { label: 'Extend', glyph: '⇥', command: 'EXTEND', hint: 'EXTEND (EX): extend to boundary edges' },
  { label: 'Fillet', glyph: '◠', command: 'FILLET', hint: 'FILLET (F): round a corner between two lines' },
  { label: 'Chamfer', glyph: '◺', command: 'CHAMFER', hint: 'CHAMFER (CHA): bevel a corner between two lines' },
  { label: 'Erase', glyph: '⌫', command: 'ERASE', hint: 'ERASE (E): erase selected objects (Delete also works)' },
  { label: 'Join', glyph: '⧺', command: 'JOIN', hint: 'JOIN (J): join connected lines into polylines' },
  { label: 'Explode', glyph: '✳', command: 'EXPLODE', hint: 'EXPLODE (X): explode polylines into lines' },
  { label: 'Array', glyph: '▦', command: 'ARRAY', hint: 'ARRAY (AR): rectangular array' },
  { label: 'Stretch', glyph: '↦', command: 'STRETCH', hint: 'STRETCH (S): move vertices inside a crossing window' },
];

const QUERY_BTNS: Omit<Btn, 'action'>[] = [
  { label: 'Distance', glyph: '↔', command: 'DISTANCE', hint: 'DISTANCE (DI): distance, angle and bearing between two points' },
  { label: 'Area', glyph: '▱', command: 'AREA', hint: 'AREA (AA): area by picked corner points' },
  { label: 'Measure', glyph: '⟐', command: 'MEASURE', hint: 'MEASURE (ME): length and area of an object' },
  { label: 'Coordinates', glyph: '⌖', command: 'ID', hint: 'ID: coordinates of a point' },
];

const TABS = ['Home', 'Draw', 'Modify', 'Layers', 'View', 'Survey', 'Tools'] as const;
type Tab = (typeof TABS)[number];

export function Ribbon({ adapter, project, onOpenLayers, onOpenCrs, onOpenGeoref, onOpenTerrain, onOpenCivil, onOpenCompare, onOpenMarkup }: Props) {
  useEngineVersion();
  const [tab, setTab] = useState<Tab>('Home');
  const hasDoc = engine.hasActiveSession;
  const doc = hasDoc ? engine.doc : null;
  const st = doc?.state.settings;
  const viewMode = engine.toolMode === 'pan';
  const isManager = useIsManager();

  const cmdBtns = (list: Omit<Btn, 'action'>[]): Btn[] => list.map((b) => ({ ...b }));

  const drawGroup = (
    <Group title="Draw">
      {cmdBtns(DRAW_BTNS).map((b) => (
        <RibbonBtn key={b.label} btn={b} disabled={!hasDoc} />
      ))}
    </Group>
  );

  const modifyGroup = (
    <Group title="Modify">
      {cmdBtns(MODIFY_BTNS).map((b) => (
        <RibbonBtn key={b.label} btn={b} disabled={!hasDoc} />
      ))}
    </Group>
  );

  const queryGroup = (
    <Group title="Measure">
      {cmdBtns(QUERY_BTNS).map((b) => (
        <RibbonBtn key={b.label} btn={b} disabled={!hasDoc} />
      ))}
    </Group>
  );

  const gisGroup = (
    <Group title="Coordinate System">
      <RibbonBtn
        btn={{ label: 'CRS', glyph: '◈', hint: 'CRS: show, assign or reproject the drawing coordinate reference system', action: onOpenCrs }}
        disabled={!hasDoc}
      />
      <RibbonBtn
        btn={{ label: 'Lat/Long', glyph: '⌖', command: 'LATLONG', hint: 'LATLONG (LL): latitude/longitude and easting/northing of a picked point (needs a CRS)' }}
        disabled={!hasDoc}
      />
    </Group>
  );

  const georefGroup = (
    <Group title="Georeferencing">
      <RibbonBtn
        btn={{ label: 'Georeference', glyph: '◎', hint: 'GEOREF: open the Control Point Manager to fit control points to a target CRS, check residuals and preview', action: onOpenGeoref }}
        disabled={!hasDoc}
      />
      <RibbonBtn
        btn={{ label: 'Un-georef', glyph: '↺', command: 'UNGEOREF', hint: 'UNGEOREF: revert the applied georeferencing with its exact inverse and restore the previous CRS' }}
        disabled={!hasDoc || !doc?.state.georef}
      />
    </Group>
  );

  const surveyGroup = (
    <Group title="Survey &amp; Terrain">
      <RibbonBtn btn={{ label: 'Workspace', glyph: '⛰', hint: 'TERRAIN: open the Survey and Terrain workspace (surfaces, TIN, DEM, contours, profiles, earthwork)', action: onOpenTerrain }} disabled={!hasDoc} />
      <RibbonBtn btn={{ label: 'Surfaces', glyph: '△', command: 'SURFACE', hint: 'SURFACE: list, create from survey points, rebuild or remove surfaces' }} disabled={!hasDoc} />
      <RibbonBtn btn={{ label: 'Contours', glyph: '≈', command: 'CONTOURS', hint: 'CONTOURS: generate contours for a surface (interval, index, smoothing copy)' }} disabled={!hasDoc || !doc?.state.surfaces.size} />
      <RibbonBtn btn={{ label: 'Profile', glyph: '⌇', command: 'PROFILE', hint: 'PROFILE: sample a longitudinal terrain profile along an alignment' }} disabled={!hasDoc || !doc?.state.surfaces.size} />
      <RibbonBtn btn={{ label: 'Section', glyph: '⊣', command: 'SECTION', hint: 'SECTION: sample cross-sections perpendicular to an alignment' }} disabled={!hasDoc || !doc?.state.surfaces.size} />
      <RibbonBtn btn={{ label: 'Earthwork', glyph: '↕', command: 'EARTHWORK', hint: 'EARTHWORK: cut/fill volumes between existing and proposed surfaces (approximate)' }} disabled={!hasDoc || doc!.state.surfaces.size < 2} />
    </Group>
  );

  const civilGroup = (
    <Group title="Civil Design">
      <RibbonBtn btn={{ label: 'Workspace', glyph: '🛣', hint: 'CIVIL: open the Civil Design workspace (alignments, profiles, criteria)', action: onOpenCivil }} disabled={!hasDoc} />
      <RibbonBtn btn={{ label: 'Alignment', glyph: '—', command: 'ALIGNMENT', hint: 'ALIGNMENT: create, list or remove horizontal alignments' }} disabled={!hasDoc} />
      <RibbonBtn btn={{ label: 'Curve', glyph: '⌒', command: 'ALIGNMENTCURVE', hint: 'ALIGNMENTCURVE: insert a circular curve between tangents' }} disabled={!hasDoc} />
      <RibbonBtn btn={{ label: 'Spiral', glyph: '∿', command: 'ALIGNMENTSPIRAL', hint: 'ALIGNMENTSPIRAL: insert a clothoid spiral transition' }} disabled={!hasDoc} />
      <RibbonBtn btn={{ label: 'VProfile', glyph: '⌇', command: 'VPROFILE', hint: 'VPROFILE: create, edit or check vertical profiles' }} disabled={!hasDoc} />
      <RibbonBtn btn={{ label: 'Criteria', glyph: '✓', command: 'CIVILCRITERIA', hint: 'CIVILCRITERIA: create or check design criteria' }} disabled={!hasDoc} />
    </Group>
  );

  const calcGroup = (
    <Group title="Survey Calculations">
      <RibbonBtn btn={{ label: 'Traverse', glyph: '⌁', command: 'TRAVERSE', hint: 'TRAVERSE: closure, Bowditch or transit adjustment' }} disabled={!hasDoc} />
      <RibbonBtn btn={{ label: 'Leveling', glyph: '⇅', command: 'LEVELING', hint: 'LEVELING: differential leveling reduction and closure' }} disabled={!hasDoc} />
      <RibbonBtn btn={{ label: 'Resection', glyph: '◬', command: 'RESECTION', hint: 'RESECTION: three-point resection (Tienstra)' }} disabled={!hasDoc} />
      <RibbonBtn btn={{ label: 'Intersect', glyph: '✕', command: 'INTERSECT', hint: 'INTERSECT: forward or side intersection' }} disabled={!hasDoc} />
      <RibbonBtn btn={{ label: 'Azimuth', glyph: '∠', command: 'AZIMUTH', hint: 'AZIMUTH: azimuth and horizontal distance between two points' }} disabled={!hasDoc} />
    </Group>
  );

  const historyGroup = (
    <Group title="History">
      <RibbonBtn btn={{ label: 'Undo', glyph: '↶', hint: 'Undo (Ctrl+Z / U)', action: () => engine.undo() }} disabled={!hasDoc || !doc?.canUndo} />
      <RibbonBtn btn={{ label: 'Redo', glyph: '↷', hint: 'Redo (Ctrl+Y)', action: () => engine.redo() }} disabled={!hasDoc || !doc?.canRedo} />
      <RibbonBtn
        btn={{
          label: 'Help',
          glyph: '?',
          hint: 'List all commands in the command output',
          action: () => void engine.startCommand('HELP'),
        }}
      />
    </Group>
  );

  const layerGroup = (
    <Group title="Layers">
      {doc ? (
        <div className="rb-stack">
          <select
            className="rb-select"
            title="Current layer for new objects"
            value={doc.state.currentLayerId}
            onChange={(e) => {
              engine.runAction('Set current layer', (d) => d.setCurrentLayer(e.target.value));
              focusCommand();
            }}
          >
            {doc.orderedLayers().map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
          <div className="rb-row">
            <button
              className="rb-mini"
              title="Add a new layer"
              onClick={() => {
                engine.runAction('Add layer', (d) => d.addLayer());
                onOpenLayers();
                focusCommand();
              }}
            >
              ＋ New layer
            </button>
            <button className="rb-mini" title="Show the layer manager" onClick={onOpenLayers}>
              ☰ Manager
            </button>
          </div>
        </div>
      ) : (
        <span className="muted">No drawing</span>
      )}
    </Group>
  );

  const viewGroup = (
    <Group title="View">
      <RibbonBtn btn={{ label: 'Extents', glyph: '⛶', hint: 'Zoom to drawing extents (ZOOM → E)', action: () => engine.zoomExtents() }} disabled={!hasDoc} />
      <RibbonBtn btn={{ label: 'Zoom +', glyph: '⊕', hint: 'Zoom in', action: () => engine.zoomBy(1.25) }} disabled={!hasDoc} />
      <RibbonBtn btn={{ label: 'Zoom −', glyph: '⊖', hint: 'Zoom out (the mouse wheel zooms at the cursor)', action: () => engine.zoomBy(0.8) }} disabled={!hasDoc} />
      <RibbonBtn btn={{ label: 'Pan', glyph: '✥', command: 'PAN', hint: 'PAN (P): drag to pan; Esc exits. Middle mouse always pans.', active: viewMode }} disabled={!hasDoc} />
    </Group>
  );

  const snapGroup = (
    <Group title="Drafting Settings">
      <RibbonBtn btn={{ label: 'Grid', glyph: '▦', hint: 'Grid display (F7)', action: () => engine.toggleBooleanSetting('gridVisible', 'Grid'), active: st?.gridVisible }} disabled={!hasDoc} />
      <RibbonBtn btn={{ label: 'Snap', glyph: '⊞', hint: 'Grid snap (F9)', action: () => engine.toggleBooleanSetting('snapEnabled', 'Grid snap'), active: st?.snapEnabled }} disabled={!hasDoc} />
      <RibbonBtn btn={{ label: 'Ortho', glyph: '⊥', hint: 'Ortho mode (F8)', action: () => engine.toggleBooleanSetting('orthoEnabled', 'Ortho'), active: st?.orthoEnabled }} disabled={!hasDoc} />
      <RibbonBtn btn={{ label: 'Polar', glyph: '∠', hint: `Polar tracking at ${st?.polarIncrementDeg ?? 15}°`, action: () => engine.toggleBooleanSetting('polarEnabled', 'Polar tracking'), active: st?.polarEnabled }} disabled={!hasDoc} />
      <RibbonBtn btn={{ label: 'Osnap', glyph: '◎', hint: 'Object snap (F3)', action: () => engine.toggleBooleanSetting('osnapEnabled', 'Object snap'), active: st?.osnapEnabled }} disabled={!hasDoc} />
    </Group>
  );

  return (
    <div className="ribbon">
      <div className="ribbon-tabs">
        <FileMenu adapter={adapter} project={project} onOpenCrs={onOpenCrs} onOpenGeoref={onOpenGeoref} onOpenCompare={onOpenCompare} />
        {TABS.map((t) => (
          <button key={t} className={`ribbon-tab${tab === t ? ' active' : ''}`} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
        <div className="ribbon-tab-spacer" />
        <div className="ribbon-hint">
          {hasDoc ? `SNAP: ${doc!.state.settings.osnapEnabled ? 'object snap on' : 'off'} · Wheel zooms · Middle mouse pans` : 'Open a drawing to start'}
        </div>
      </div>
      <div className="ribbon-panel">
        {tab === 'Home' && (
          <>
            {drawGroup}
            {modifyGroup}
            {layerGroup}
            {viewGroup}
          </>
        )}
        {tab === 'Draw' && (
          <>
            {drawGroup}
            {queryGroup}
          </>
        )}
        {tab === 'Modify' && (
          <>
            {modifyGroup}
            {historyGroup}
          </>
        )}
        {tab === 'Layers' && (
          <>
            {layerGroup}
            {drawGroup}
          </>
        )}
        {tab === 'View' && (
          <>
            {viewGroup}
            {snapGroup}
          </>
        )}
        {tab === 'Survey' && (
          <>
            {surveyGroup}
            {isManager && civilGroup}
            {calcGroup}
            {queryGroup}
          </>
        )}
        {tab === 'Tools' && (
          <>
            <Group title="Revisions">
              <RibbonBtn btn={{ label: 'Compare', glyph: '⇄', hint: 'Compare revisions: added, removed and moved geometry plus cut/fill volume change between two versions', action: onOpenCompare }} disabled={!hasDoc} />
            </Group>
            <Group title="Markup">
              <RibbonBtn btn={{ label: 'Pins', glyph: '✎', hint: 'Markup pins: numbered comments on drawing points, with a status and review report', action: onOpenMarkup }} disabled={!hasDoc} />
            </Group>
            {gisGroup}
            {isManager && georefGroup}
            {queryGroup}
            {snapGroup}
            {historyGroup}
          </>
        )}
      </div>
    </div>
  );
}
