import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls';
import { tr } from '../i18n/ui';
import { useDevice, DEVICE_PHONE } from '../device';
import { clearPendingEdit, registerPendingEdit } from '../shell/syncStatus';
import { addStageEnvironment } from './stageEnvironment';
import { addSurveyGround, formatDatum, SURVEY_CRS } from './surveyGround';
import Icon from '../ui/Icon';
import FullScreenButton from '../ui/FullScreenButton';
import {
  clearLockedCoordinate,
  copyCoordinateText,
  formatLatLngPoint,
  formatUtm37N,
  setBuildingAnchor,
  setHoverCoordinate,
  setLockedCoordinate,
  showToast,
  UTM37N_LABEL
} from '../lib/coords';
import { GROUND_IMAGERY_ATTRIBUTION } from './siteImagery';
import {
  disposeGroundMarker,
  formatLatLng,
  groundMarker,
  groundPointFromEvent,
  latLngFromStageMetres,
  placeGroundMarker,
  sitePointFromTwin,
  stagePointToMetres
} from './siteCoordinates';
import { loadTwinModelWithConversion, TWIN_MODEL_SPAN, twinModelUrl } from './twinModel';
import {
  applyInspectMode,
  applyTradeStage,
  buildCadBuilding,
  buildFootprintStorey,
  disposeCadBuilding,
  refreshStructuralTheme,
  structuralTakeoffRows,
  takeoffCsv,
  TRADE_STAGES
} from './structuralAssemblies';
import { readBimConcrete, readBimSteel, readThemeToken } from './themeTokens';
import { DWG_NOTICE, cadStructureLabel, isDwgFile, readCadStructure } from './cadStructure';
import {
  assignMeshesToStoreys,
  cumulativeEtb,
  fallbackFootprint,
  footprintFrame,
  formatEtb,
  latestProgressIndex,
  modelTurnRadians,
  scrubLabel,
  storeyCountFromName,
  storeyLevels,
  storeyVisualState
} from './twinProgress';

// ---------------------------------------------------------------------------
// The 4D stage: the building as it stands, floor by floor.
//
// Mode A — the project has a linked IFC / GLB / glTF. The model is loaded once, its meshes are
//          grouped onto the project's levels by elevation, and each group is coloured by what
//          has been logged against that level.
// Mode B — no model yet. The footprint drawn on the map is extruded into a slab and columns per
//          level, so a project still shows a building taking shape instead of an empty stage.
//
// Both modes share the same visual language: solid for complete, translucent amber for the level
// in progress, architectural wireframe above it. The scrubber moves the level boundary without
// changing any recorded data.
// ---------------------------------------------------------------------------

const API_URL = process.env.REACT_APP_API_URL || '';
const WASM_PATH = `${process.env.PUBLIC_URL || ''}/`;

const styles = {
  panel: { marginTop: 14, background: 'var(--surface-raised)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-md)', overflow: 'hidden', color: 'var(--text-primary)' },
  head: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '12px 16px', borderBottom: '1px solid var(--border-subtle)' },
  title: { margin: 0, fontFamily: 'var(--font-display)', fontSize: 14, fontWeight: 600, letterSpacing: '-0.02em', color: 'var(--text-primary)' },
  badge: (tone) => ({
    fontSize: 9.5,
    fontWeight: 600,
    letterSpacing: '0.06em',
    textTransform: 'uppercase',
    padding: '4px 8px',
    borderRadius: 999,
    background: tone === 'model' ? 'var(--signal-soft)' : 'var(--amber-soft)',
    color: tone === 'model' ? 'var(--signal-strong)' : 'var(--amber)'
  }),
  body: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 320px', gap: 0, minHeight: 0 },
  // A phone has no room for the model and the inspector side by side: the model takes the
  // full width and the inspector follows underneath it.
  bodyStacked: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 0 },
  stageWrap: { position: 'relative', minHeight: 0, background: 'var(--surface-card)' },
  canvasHost: { position: 'absolute', inset: 0 },
  overlay: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', padding: '8px 12px', borderBottom: '1px solid var(--border-subtle)', background: 'var(--surface-raised)' },
  chip: { fontSize: 9.5, background: 'var(--surface-raised)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)', padding: '5px 9px', borderRadius: 6, maxWidth: '100%' },
  chipButton: { fontSize: 9, fontFamily: 'inherit', background: 'transparent', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)', borderRadius: 4, padding: '1px 5px', marginLeft: 6, cursor: 'pointer' },
  inspector: { borderLeft: '1px solid var(--border-subtle)', padding: 14, overflow: 'auto', maxHeight: 620, color: 'var(--text-primary)' },
  inspectorStacked: { borderLeft: 0, borderTop: '1px solid var(--border-subtle)', padding: 14, overflow: 'visible', maxHeight: 'none', color: 'var(--text-primary)' },
  card: { border: '1px solid var(--border-subtle)', borderRadius: 10, padding: 12, marginBottom: 10, background: 'var(--surface-card)', color: 'var(--text-primary)' },
  label: { fontSize: 9, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--text-secondary)', margin: '0 0 6px' },
  big: { margin: 0, fontFamily: 'var(--font-display)', fontSize: 20, fontWeight: 600, letterSpacing: '-0.02em', color: 'var(--text-primary)' },
  meta: { margin: '2px 0 0', fontSize: 10.5, color: 'var(--text-secondary)' },
  table: { width: '100%', borderCollapse: 'collapse', fontSize: 11 },
  th: { textAlign: 'left', color: 'var(--text-secondary)', fontSize: 9.5, textTransform: 'uppercase', padding: '4px 3px', borderBottom: '1px solid var(--border-subtle)' },
  td: { padding: '4px 3px', borderBottom: '1px solid var(--border-subtle)', verticalAlign: 'top', overflowWrap: 'break-word', color: 'var(--text-primary)' },
  hint: { margin: '6px 0 0', fontSize: 10, color: 'var(--text-secondary)', lineHeight: 1.5 },
  timeline: { borderTop: '1px solid var(--border-subtle)', padding: '12px 16px 14px', background: 'var(--surface-raised)', color: 'var(--text-primary)' },
  rail: { width: '100%', maxWidth: '100%', boxSizing: 'border-box', accentColor: 'var(--copper)', marginTop: 6 },
  levelChips: { display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 8 },
  levelChip: (on, kind) => ({
    fontSize: 9.5,
    fontWeight: 600,
    padding: '3px 7px',
    borderRadius: 999,
    border: `1px solid ${on ? 'var(--copper)' : 'var(--border-subtle)'}`,
    background: kind === 'complete' ? 'var(--surface-card)' : kind === 'active' ? 'var(--amber-soft)' : 'transparent',
    color: on ? 'var(--text-primary)' : 'var(--text-secondary)',
    cursor: 'pointer'
  }),
  error: { margin: 12, padding: 10, borderRadius: 8, background: 'var(--danger-soft)', color: 'var(--danger)', fontSize: 11 },
  input: { width: '100%', boxSizing: 'border-box', padding: '5px 6px', fontSize: 11, color: 'var(--text-primary)', background: 'var(--surface-card)', border: '1px solid var(--border-subtle)', borderRadius: 6 },
  editorRow: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 74px auto', gap: 6, alignItems: 'center', marginBottom: 6 },
  editorField: { display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 8, fontSize: 10, color: 'var(--text-secondary)' },
  textarea: { width: '100%', boxSizing: 'border-box', minHeight: 92, resize: 'vertical', padding: '6px 7px', fontSize: 10.5, fontFamily: 'var(--font-mono)', lineHeight: 1.5, color: 'var(--text-primary)', background: 'var(--surface-card)', border: '1px solid var(--border-subtle)', borderRadius: 6 },
  notice: { margin: '0 0 8px', fontSize: 10.5, color: 'var(--signal-strong, var(--copper-strong))', lineHeight: 1.5 },
  unsaved: { margin: '0 0 8px', fontSize: 10, fontWeight: 600, color: 'var(--amber)' }
};

function materialFor(kind) {
  if (kind === 'complete') {
    return new THREE.MeshStandardMaterial({ color: new THREE.Color(readBimConcrete('#94A3B8')), roughness: 0.72, metalness: 0.03 });
  }
  if (kind === 'active') {
    return new THREE.MeshStandardMaterial({
      color: new THREE.Color(readThemeToken('--gis-cut', '#D97706')),
      roughness: 0.45,
      metalness: 0.06,
      transparent: true,
      opacity: 0.55,
      depthWrite: false
    });
  }
  return new THREE.MeshStandardMaterial({
    color: new THREE.Color(readBimSteel('#38BDF8')),
    wireframe: true,
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
    roughness: 0.9
  });
}

function storeyRowDiffers(storey, base) {
  if (!base) return true;
  const nameChanged = String(storey.name || '').trim() !== String(base.name || '').trim();
  const elevation = Number(storey.elevationM);
  const baseElevation = Number(base.elevationM);
  const elevationChanged = storey.elevationM === ''
    || !Number.isFinite(elevation)
    || Math.abs(elevation - baseElevation) > 0.0005;
  return nameChanged || elevationChanged;
}

function footprintSpan(points) {
  const easts = points.map((point) => point[0]);
  const norths = points.map((point) => point[1]);
  return [Math.max(...easts) - Math.min(...easts), Math.max(...norths) - Math.min(...norths)];
}

// The floor card for a built level, from the quantities its own parts were measured from.
function floorDetailFromQuantities(level, quantities = {}, { fromDrawing = false } = {}) {
  const materials = [];
  const add = (name, unit, value, digits) => {
    if (!(Number(value) > 0)) return;
    materials.push({
      name,
      unit,
      hasPlan: true,
      plannedQty: Number(value).toFixed(digits),
      hasMeasurement: false,
      measuredQty: null,
      amountEtb: null,
      nameAm: '',
      nameOm: ''
    });
  };
  add('Concrete C25/30', 'm³', quantities.concreteM3, 2);
  add('Steel B500B', 'kg', quantities.steelKg, 1);
  add('HCB 200 mm', 'm²', quantities.masonryM2, 2);
  add('Glazing', 'm²', quantities.glassM2, 2);
  return {
    name: level.name,
    elevationM: level.elevationM,
    completionPct: fromDrawing ? 0 : (level.completionPct || 0),
    status: fromDrawing ? 'from_drawing' : (level.status || 'not_started'),
    materials,
    certificateCount: 0,
    certificates: [],
    evidencePhotos: 0
  };
}

export default function TwinProgressStage({ token, projectId, projectName }) {
  const hostRef = useRef(null);
  const sceneRef = useRef(null);
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [modelStatus, setModelStatus] = useState('');
  const [scrubIndex, setScrubIndex] = useState(0);
  const [selectedIndex, setSelectedIndex] = useState(null);
  // The coordinate of the last point clicked on the ground or on the building: what an operator
  // needs to line a design up with the site rather than with a guessed place.
  const [picked, setPicked] = useState(null);
  const [copied, setCopied] = useState(false);
  const [anchorSaving, setAnchorSaving] = useState(false);
  // See the concrete and the steel together, see the steel alone, or just the trade
  // the site is working on: a real stage of the build, not a whole floor at once.
  const [xray, setXray] = useState(false);
  const [rebarOnly, setRebarOnly] = useState(false);
  const [tradeStage, setTradeStage] = useState(TRADE_STAGES.length - 1);
  const [storeyQuantities, setStoreyQuantities] = useState([]);
  const [sendState, setSendState] = useState('');
  const [sending, setSending] = useState(false);
  // A 2D structural floor plan read by the server, used instead of the drawn footprint.
  const [cadPlan, setCadPlan] = useState(null);
  // How many storeys the drawing is repeated on. The drawing defines the levels, so this is
  // set from the project's level count when a plan is opened and can be changed here.
  const [cadStoreys, setCadStoreys] = useState(3);
  const [cadBusy, setCadBusy] = useState(false);
  const [cadError, setCadError] = useState('');
  const [cadNotice, setCadNotice] = useState('');
  // Admin-only storey and footprint editor for the twin drawer.
  const [role, setRole] = useState('');
  const [editorOpen, setEditorOpen] = useState(false);
  const [editStoreys, setEditStoreys] = useState([]);
  const [savingStoreyIndex, setSavingStoreyIndex] = useState(null);
  const [footprintText, setFootprintText] = useState('');
  const [footprintStoreys, setFootprintStoreys] = useState('');
  const [footprintHeight, setFootprintHeight] = useState('');
  const [savingFootprint, setSavingFootprint] = useState(false);
  const [editNotice, setEditNotice] = useState('');
  const [editError, setEditError] = useState('');
  const [reloadTick, setReloadTick] = useState(0);
  // Local-only sample levels for the stand-in twin, until the footprint is drawn and saved.
  const [sampleStoreys, setSampleStoreys] = useState(null);
  // Play state for the docked 4D timeline.
  const [playing, setPlaying] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const compassRef = useRef(null);
  const quantitiesRef = useRef([]);
  // A phone stacks the 4D stage and its inspector; every wider screen keeps them side by side.
  const device = useDevice();
  const stacked = device === DEVICE_PHONE;
  const bodyStyle = stacked ? styles.bodyStacked : styles.body;
  const stageStyle = stacked ? { ...styles.stageWrap, minHeight: 300 } : styles.stageWrap;
  const inspectorStyle = stacked ? styles.inspectorStacked : styles.inspector;

  const authHeaders = useMemo(() => (token ? { Authorization: `Bearer ${token}` } : {}), [token]);
  const isAdmin = role === 'admin';

  useEffect(() => {
    if (!token) { setRole(''); return undefined; }
    let cancelled = false;
    fetch(`${API_URL}/auth/me`, { headers: authHeaders })
      .then((response) => (response.ok ? response.json() : {}))
      .then((payload) => { if (!cancelled) setRole(payload && payload.role ? String(payload.role) : ''); })
      .catch(() => { if (!cancelled) setRole(''); });
    return () => { cancelled = true; };
  }, [token, authHeaders]);

  // The stored storeys fill any gap left by the project's own storey count, and a title such
  // as "G+6" names seven levels when the record itself has no count yet.
  const summaryLevels = useMemo(() => storeyLevels(summary?.storeys || [], {
    totalStoreys: Math.max(
      Number(summary?.project?.totalStoreys) || 0,
      storeyCountFromName(summary?.project?.name || projectName || '')
    ),
    typicalStoreyHeightM: summary?.project?.typicalStoreyHeightM
  }), [summary, projectName]);

  // A CAD drawing brings its own storeys. When a drawing is open, the stage, the level list,
  // the level card and the trade table all follow the drawing, not the project's recorded
  // levels, so nothing here is left empty just because no progress has been logged.
  const levels = useMemo(() => {
    if (cadPlan) {
      const count = Math.max(1, Math.min(Math.round(Number(cadStoreys)) || 1, 40));
      const built = storeyLevels([], {
        totalStoreys: count,
        typicalStoreyHeightM: summary?.project?.typicalStoreyHeightM
      });
      const named = cadPlan.storeysFromDrawing || [];
      return built.map((level) => {
        const fromDrawing = named.find((item) => Number(item.index) === level.index);
        return fromDrawing && fromDrawing.name ? { ...level, name: String(fromDrawing.name) } : level;
      });
    }
    if (sampleStoreys != null) {
      return storeyLevels([], {
        totalStoreys: sampleStoreys,
        typicalStoreyHeightM: summary?.project?.typicalStoreyHeightM
      });
    }
    return summaryLevels;
  }, [cadPlan, cadStoreys, summary, summaryLevels, sampleStoreys]);

  const buildingName = summary?.project?.name || projectName || 'This project';
  const summaryDetail = selectedIndex === null ? null : (summary?.storeys || [])[selectedIndex] || null;
  const inspectedLevel = selectedIndex === null
    ? null
    : levels.find((level) => level.index === selectedIndex)
      || levels[Math.min(Math.max(selectedIndex, 0), Math.max(levels.length - 1, 0))]
      || null;
  // The floor card for a built level: the floor the click landed on, with the concrete,
  // steel, masonry and glazing its own parts were measured from. An IFC model keeps its own
  // recorded material rows, and a drawing reads its floor as read from the drawing.
  const builtDetail = useMemo(() => {
    if (!inspectedLevel || (!cadPlan && summary?.mode === 'ifc')) return null;
    const storey = storeyQuantities.find((item) => item.index === inspectedLevel.index);
    if (!storey) return null;
    return floorDetailFromQuantities(inspectedLevel, storey.quantities, { fromDrawing: Boolean(cadPlan) });
  }, [cadPlan, summary, inspectedLevel, storeyQuantities]);
  const detail = cadPlan ? (builtDetail || summaryDetail) : (summaryDetail || builtDetail);
  const activeLevel = levels[Math.min(Math.max(scrubIndex, 0), Math.max(levels.length - 1, 0))] || null;
  // The trade table follows the level in the floor card when one is open, otherwise the level
  // the timeline is on.
  const tradeLevel = inspectedLevel || activeLevel;
  const activeQuantities = storeyQuantities.find((storey) => storey.index === tradeLevel?.index) || null;
  const buildingTotals = storeyQuantities.reduce((sum, storey) => ({
    concreteM3: sum.concreteM3 + (storey.quantities.concreteM3 || 0),
    steelKg: sum.steelKg + (storey.quantities.steelKg || 0)
  }), { concreteM3: 0, steelKg: 0 });
  // The survey anchor and rotation place the building when the project has a survey record;
  // the footprint's own centroid is the fallback.
  const frame = useMemo(
    () => footprintFrame(summary?.project?.footprintGeojson, summary?.placement),
    [summary]
  );
  const usedFallbackFootprint = Boolean(summary) && !frame.valid;
  // Where the scene's origin sits on the earth: the survey anchor when the project has one,
  // otherwise its drawn footprint's middle. That is what the ground imagery is centred on, so
  // the satellite tiles line up with the building rather than with an invented place.
  const sitePoint = useMemo(() => sitePointFromTwin(summary), [summary]);

  // A saved footprint replaces the stand-in, and a new project starts without sample levels.
  useEffect(() => { setSampleStoreys(null); }, [projectId]);
  useEffect(() => { if (frame.valid) setSampleStoreys(null); }, [frame.valid]);

  const allRows = useMemo(() => structuralTakeoffRows(
    storeyQuantities.map((storey) => ({ index: storey.index, phase: storey.name, quantities: storey.quantities }))
  ), [storeyQuantities]);

  // The trade table is the same whether a floor is open or the timeline is being scrubbed,
  // so it is written once and used in both places.
  const tradeBlock = activeQuantities ? (
    <>
      <p style={{ ...styles.label, marginTop: 12 }}>
        {tr('Trades on')} {tradeLevel ? tradeLevel.name : '—'}
      </p>
      <table style={styles.table}>
        <thead>
          <tr>
            <th style={styles.th}>{tr('Trade')}</th>
            <th style={styles.th}>{tr('Concrete m³')}</th>
            <th style={styles.th}>{tr('Steel kg')}</th>
            <th style={styles.th}>{tr('Show')}</th>
          </tr>
        </thead>
        <tbody>
          {TRADE_STAGES.map((stage, index) => {
            const row = activeQuantities.quantities.stages[index] || {};
            return (
              <tr key={stage.key}>
                <td style={styles.td}>{tr(stage.name)}</td>
                <td style={styles.td}>{(row.concreteM3 || 0).toFixed(2)}</td>
                <td style={styles.td}>{(row.steelKg || 0).toFixed(1)}</td>
                <td style={styles.td}>
                  <button
                    type="button"
                    className="twin-chip-toggle"
                    style={{ ...styles.chipButton, color: 'var(--text-primary)', borderColor: 'var(--border-subtle)' }}
                    onClick={() => setTradeStage(index)}
                  >
                    {index === tradeStage ? tr('Shown') : tr('Up to here')}
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p style={styles.meta}>
        {tr('This floor')}: {activeQuantities.quantities.concreteM3.toFixed(2)} m³ · {activeQuantities.quantities.steelKg.toFixed(1)} kg
        {activeQuantities.quantities.glassM2 > 0 ? ` · ${activeQuantities.quantities.glassM2.toFixed(1)} m² ${tr('glazing')}` : ''}
      </p>
      <p style={styles.meta}>
        {tr('Whole building')}: {buildingTotals.concreteM3.toFixed(2)} m³ · {buildingTotals.steelKg.toFixed(1)} kg
      </p>
      <button type="button" className="twin-boq-cta" onClick={sendToBoq} disabled={sending}>
        {sending ? tr('Sending…') : tr('Send concrete and steel to the take-off register')}
      </button>
      {sendState && <p style={styles.hint}>{sendState}</p>}
    </>
  ) : null;

  // The concrete and steel the geometry was drawn from go into the same register the
  // IFC take-off uses, through the same import. Nothing is typed by hand.
  // Written as a declaration so the trade table below can point at it without an order rule.
  function sendToBoq() {
    if (!projectId || !token) { setSendState('Choose the active project and sign in first.'); return; }
    if (allRows.length === 0) { setSendState('This building has no calculated quantities yet.'); return; }
    setSending(true);
    setSendState('');
    const form = new FormData();
    form.append('projectId', String(projectId));
    form.append('file', new Blob([takeoffCsv(allRows)], { type: 'text/csv' }), 'structural-takeoff.csv');
    fetch(`${API_URL}/api/bim/import`, {
      method: 'POST',
      headers: authHeaders,
      body: form
    })
      .then(async (response) => {
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
        const saved = payload.parsed ? payload.parsed.rowsFound : null;
        setSendState(`Saved${saved != null ? ` ${saved}` : ''} rows to the take-off register.`);
      })
      .catch((err) => setSendState(`Failed: ${err.message}`))
      .finally(() => setSending(false));
  }

  // Reads a CAD floor plan as structure and rebuilds the stage from its layers.
  const openCadPlan = (file) => {
    if (!file) return;
    // Say it the moment a DWG is picked, not after a failed upload. It sits on its own
    // line so a data error elsewhere on the screen cannot hide it.
    setCadNotice(isDwgFile(file) ? DWG_NOTICE : '');
    setCadBusy(true);
    setCadError('');
    readCadStructure(file, { token })
      .then((read) => { setCadPlan(read); setCadNotice(''); })
      .catch((err) => setCadError(err.message))
      .finally(() => setCadBusy(false));
  };

  // Opening a drawing replaces the empty levels with the drawing's own storeys, and starts the
  // timeline on the top one so the whole building is shown.
  useEffect(() => {
    if (!cadPlan) return;
    const count = Math.max(summaryLevels.length, 3);
    setCadStoreys(count);
    setScrubIndex(count - 1);
    setSelectedIndex(null);
  }, [cadPlan, summaryLevels.length]);

  // Generates a local sample building for the stand-in footprint without changing stored data.
  const showSampleTwin = (count) => {
    setCadPlan(null);
    setSelectedIndex(null);
    setSampleStoreys(count);
    setScrubIndex(count - 1);
    setPlaying(false);
  };

  // The docked 4D timeline works in percent: 0% is foundation/ground, 100% is the roof level.
  const lastLevelIndex = Math.max(levels.length - 1, 0);
  const progressPercent = lastLevelIndex > 0
    ? Math.round((Math.min(Math.max(scrubIndex, 0), lastLevelIndex) / lastLevelIndex) * 100)
    : 0;
  const setProgressPercent = (percent) => {
    const next = Math.max(0, Math.min(100, Number(percent) || 0));
    setPlaying(false);
    setScrubIndex(lastLevelIndex > 0 ? Math.round((next / 100) * lastLevelIndex) : 0);
  };
  const togglePlay = () => {
    setPlaying((current) => {
      if (!current && scrubIndex >= lastLevelIndex) setScrubIndex(0);
      return !current;
    });
  };
  useEffect(() => {
    if (!playing) return undefined;
    if (lastLevelIndex <= 0) { setPlaying(false); return undefined; }
    const timer = window.setInterval(() => {
      setScrubIndex((current) => {
        if (current >= lastLevelIndex) {
          setPlaying(false);
          return current;
        }
        return current + 1;
      });
    }, 700);
    return () => window.clearInterval(timer);
  }, [playing, lastLevelIndex]);
  useEffect(() => { setPlaying(false); }, [projectId, cadPlan, summaryLevels.length]);

  // A title that names the floors ("G+6") also names the sample twin the banner offers.
  const namedStoreyCount = storeyCountFromName(buildingName);
  const sampleTwinStoreys = namedStoreyCount >= 2 ? namedStoreyCount : 7;
  const sampleTwinTop = `G+${Math.max(sampleTwinStoreys - 1, 0)}`;
  const topLevelName = levels.length > 0 ? levels[levels.length - 1].name : sampleTwinTop;
  const datumElevation = Number(summary?.placement?.anchor?.elevation);
  const datumText = Number.isFinite(datumElevation) ? formatDatum(datumElevation) : '';
  const surveyCrs = summary?.placement?.crs || SURVEY_CRS;

  // Copies the coordinate as text, so it can be pasted into a design file or a survey record.
  const copyPicked = () => {
    const text = formatLatLngPoint(picked);
    if (!text) return;
    copyCoordinateText(text, 'Lat/Lng').then((ok) => setCopied(Boolean(ok)));
  };

  const copyPickedUtm = () => {
    const text = formatUtm37N(picked);
    if (text) copyCoordinateText(text, UTM37N_LABEL);
  };

  const setAnchorFromPicked = async () => {
    if (!picked || anchorSaving) return;
    if (!projectId) { showToast('Open a project first', 'error'); return; }
    setAnchorSaving(true);
    try {
      await setBuildingAnchor({
        projectId,
        token,
        point: { lat: picked.lat, lng: picked.lon },
        elevation: summary ? summary.placement?.anchor?.elevation : undefined
      });
      showToast(`Building anchor set to ${formatLatLngPoint(picked)}`);
      clearLockedCoordinate();
      setPicked(null);
    } catch (err) {
      showToast(err?.response?.data?.error || err?.message || 'Could not set building anchor', 'error');
    } finally {
      setAnchorSaving(false);
    }
  };

  // ------------------------------------------------------- storey editor -----
  // Admin-only: storey names and elevations go through PATCH /storeys/:index and the building
  // outline, storey count and storey height through PUT /footprint. Each save refreshes the
  // twin summary so the stage is rebuilt from what the server stored.
  const footprintTextFrom = (geojson) => {
    const geometry = geojson && geojson.type === 'Feature' ? geojson.geometry : geojson;
    const ring = geometry && geometry.type === 'Polygon' ? geometry.coordinates && geometry.coordinates[0] : null;
    if (!Array.isArray(ring)) return '';
    const closed = ring.length > 1
      && ring[0][0] === ring[ring.length - 1][0]
      && ring[0][1] === ring[ring.length - 1][1];
    return (closed ? ring.slice(0, -1) : ring)
      .filter((point) => Array.isArray(point) && point.length >= 2)
      .map(([lon, lat]) => `${Number(lon)}, ${Number(lat)}`)
      .join('\n');
  };

  const parseFootprintText = (text) => {
    const lines = String(text || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const ring = [];
    lines.forEach((line, index) => {
      const parts = line.split(/[\s,;]+/).filter(Boolean);
      const lon = Number(parts[0]);
      const lat = Number(parts[1]);
      if (parts.length < 2 || !Number.isFinite(lon) || !Number.isFinite(lat)
        || lon < -180 || lon > 180 || lat < -90 || lat > 90) {
        throw new Error(`${tr('Line')} ${index + 1}: ${tr('enter longitude and latitude in EPSG:4326.')}`);
      }
      ring.push([lon, lat]);
    });
    if (ring.length < 3) throw new Error(tr('Enter at least three corner points.'));
    const first = ring[0];
    const last = ring[ring.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) ring.push([first[0], first[1]]);
    return { type: 'Polygon', coordinates: [ring] };
  };

  const summaryFootprintText = useMemo(
    () => footprintTextFrom(summary?.project?.footprintGeojson),
    [summary]
  );
  const summaryFootprintStoreys = String(summary?.project?.totalStoreys ?? summaryLevels.length ?? 1);
  const summaryFootprintHeight = String(summary?.project?.typicalStoreyHeightM ?? 3.2);

  const dirtyStoreyRows = useMemo(() => {
    if (!editorOpen || !isAdmin) return [];
    return editStoreys.filter((storey) => storeyRowDiffers(storey, summaryLevels.find((level) => level.index === storey.index)));
  }, [editorOpen, isAdmin, editStoreys, summaryLevels]);

  const footprintDirty = useMemo(() => {
    if (!editorOpen || !isAdmin) return false;
    const heightNow = Number(footprintHeight);
    const heightBase = Number(summaryFootprintHeight);
    return footprintText.trim() !== summaryFootprintText.trim()
      || String(footprintStoreys).trim() !== summaryFootprintStoreys
      || footprintHeight === ''
      || !Number.isFinite(heightNow)
      || Math.abs(heightNow - heightBase) > 0.0005;
  }, [editorOpen, isAdmin, footprintText, footprintStoreys, footprintHeight, summaryFootprintText, summaryFootprintStoreys, summaryFootprintHeight]);

  const editorDirty = dirtyStoreyRows.length > 0 || footprintDirty;

  const toggleStoreyEditor = () => {
    if (editorOpen) { setEditorOpen(false); return; }
    if (!isAdmin) {
      setEditError(tr('Only an admin can change storeys or the footprint.'));
      return;
    }
    setEditStoreys(summaryLevels.map((level) => ({
      index: level.index,
      name: level.name || '',
      elevationM: String(level.elevationM ?? '')
    })));
    setFootprintText(summaryFootprintText);
    setFootprintStoreys(summaryFootprintStoreys);
    setFootprintHeight(summaryFootprintHeight);
    setEditNotice('');
    setEditError('');
    setEditorOpen(true);
  };

  // Keep unsaved edits in the rows while adding any new level the server stored.
  useEffect(() => {
    if (!editorOpen) return;
    setEditStoreys((current) => summaryLevels.map((level) => {
      const existing = current.find((row) => row.index === level.index);
      return existing || {
        index: level.index,
        name: level.name || '',
        elevationM: String(level.elevationM ?? '')
      };
    }));
  }, [editorOpen, summaryLevels]);

  const updateEditStorey = (index, field, value) => {
    setEditStoreys((list) => list.map((storey) => (storey.index === index ? { ...storey, [field]: value } : storey)));
  };

  const validateStoreyRow = (storey) => {
    const name = String(storey.name || '').trim();
    const elevationM = Number(storey.elevationM);
    if (!name) throw new Error(tr('Enter a name for each storey.'));
    if (storey.elevationM === '' || !Number.isFinite(elevationM)) {
      throw new Error(tr('Enter a height in metres for each storey.'));
    }
    return { name, elevationM };
  };

  const validateFootprintFields = () => {
    const geojson = parseFootprintText(footprintText);
    const total = Number(footprintStoreys);
    const height = Number(footprintHeight);
    if (!Number.isInteger(total) || total < 1 || total > 40) {
      throw new Error(tr('Storeys must be a whole number from 1 to 40.'));
    }
    if (footprintHeight === '' || !Number.isFinite(height) || height <= 0 || height > 10) {
      throw new Error(tr('Storey height must be above 0 and at most 10 metres.'));
    }
    return { geojson, total, height };
  };

  const patchStorey = async (storey) => {
    const { name, elevationM } = validateStoreyRow(storey);
    const response = await fetch(`${API_URL}/api/projects/${projectId}/storeys/${storey.index}`, {
      method: 'PATCH',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, elevationM })
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || `${tr('The storey could not be saved')} (HTTP ${response.status}).`);
    const saved = {
      index: storey.index,
      name: payload.name ?? name,
      elevationM: String(Number(payload.elevationM ?? elevationM))
    };
    setEditStoreys((list) => list.map((item) => (item.index === storey.index ? saved : item)));
    return saved;
  };

  const putFootprint = async ({ geojson, total, height }) => {
    const response = await fetch(`${API_URL}/api/projects/${projectId}/footprint`, {
      method: 'PUT',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ footprintGeojson: geojson, totalStoreys: total, typicalStoreyHeightM: height })
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || `${tr('The footprint could not be saved')} (HTTP ${response.status}).`);
    const saved = payload.project || {};
    const savedGeojson = saved.footprintGeojson || geojson;
    setFootprintText(footprintTextFrom(savedGeojson));
    setFootprintStoreys(String(saved.totalStoreys ?? total));
    setFootprintHeight(String(saved.typicalStoreyHeightM ?? height));
    return saved;
  };

  const saveStorey = async (storey) => {
    if (!projectId || !isAdmin || savingStoreyIndex !== null) return;
    setEditError('');
    setEditNotice('');
    setSavingStoreyIndex(storey.index);
    try {
      const saved = await patchStorey(storey);
      setEditNotice(`${tr('Storey')} ${saved.name} ${tr('saved at')} ${Number(saved.elevationM).toFixed(2)} m.`);
      setReloadTick((value) => value + 1);
    } catch (err) {
      setEditError(err.message);
    } finally {
      setSavingStoreyIndex(null);
    }
  };

  const saveBuildingFootprint = async () => {
    if (!projectId || !isAdmin || savingFootprint) return;
    setEditError('');
    setEditNotice('');
    setSavingFootprint(true);
    try {
      await putFootprint(validateFootprintFields());
      setEditNotice(tr('Footprint and storeys saved. The twin now uses the new outline.'));
      setReloadTick((value) => value + 1);
    } catch (err) {
      setEditError(err.message);
    } finally {
      setSavingFootprint(false);
    }
  };

  // Global Save / Ctrl+S / ⌘S saves every edited storey and the footprint in one pass.
  const saveEditorAll = async () => {
    if (!projectId || !isAdmin) throw new Error(tr('Only an admin can change storeys or the footprint.'));
    setEditError('');
    setEditNotice('');
    try {
      const rows = dirtyStoreyRows.slice();
      rows.forEach((storey) => validateStoreyRow(storey));
      const footprintPayload = footprintDirty ? validateFootprintFields() : null;
      for (const storey of rows) {
        setSavingStoreyIndex(storey.index);
        try {
          await patchStorey(storey);
        } finally {
          setSavingStoreyIndex(null);
        }
      }
      if (footprintPayload) {
        setSavingFootprint(true);
        try {
          await putFootprint(footprintPayload);
        } finally {
          setSavingFootprint(false);
        }
      }
      setEditNotice(tr('Storeys and footprint saved.'));
      // Read the saved twin back before the global Save badge reports success, so the
      // unsaved note clears at the same time as the badge.
      const refreshed = await fetch(`${API_URL}/api/projects/${projectId}/twin`, { headers: authHeaders })
        .then((response) => (response.ok ? response.json() : null))
        .catch(() => null);
      if (refreshed) setSummary(refreshed);
      else setReloadTick((value) => value + 1);
    } catch (err) {
      setEditError(err.message);
      throw err;
    }
  };

  const saveEditorRef = useRef(null);
  saveEditorRef.current = saveEditorAll;

  useEffect(() => {
    const key = `twin-editor:${projectId || 'none'}`;
    if (!editorOpen || !isAdmin || !projectId || !editorDirty) {
      clearPendingEdit(key);
      return undefined;
    }
    registerPendingEdit(key, {
      label: 'Digital Twin storeys & footprint',
      save: () => saveEditorRef.current()
    });
    return () => clearPendingEdit(key);
  }, [editorOpen, isAdmin, projectId, editorDirty]);

  // A new building anchor saved from the map or this stage reloads the twin summary.
  useEffect(() => {
    const onGeoref = () => setReloadTick((value) => value + 1);
    window.addEventListener('stp:georef-updated', onGeoref);
    return () => window.removeEventListener('stp:georef-updated', onGeoref);
  }, []);

  // ---------------------------------------------------------------- data -----
  useEffect(() => {
    if (!projectId || !token) return undefined;
    let cancelled = false;
    setLoading(true);
    setError('');
    fetch(`${API_URL}/api/projects/${projectId}/twin`, { headers: authHeaders })
      .then(async (response) => {
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || `The twin data could not be read (HTTP ${response.status}).`);
        return payload;
      })
      .then((payload) => {
        if (cancelled) return;
        setSummary(payload);
        const nextLevels = storeyLevels(payload.storeys || [], {
          totalStoreys: payload.project?.totalStoreys,
          typicalStoreyHeightM: payload.project?.typicalStoreyHeightM
        });
        setScrubIndex(latestProgressIndex(nextLevels));
      })
      .catch((err) => { if (!cancelled) setError(err.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [projectId, token, authHeaders, reloadTick]);

  // --------------------------------------------------------------- scene -----
  useEffect(() => {
    const host = hostRef.current;
    if (!host || !summary) return undefined;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(48, 1, 0.05, 5000);
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    host.appendChild(renderer.domElement);

    const stage = addStageEnvironment(scene, { renderer });
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.maxPolarAngle = Math.PI / 2.02;

    // Keep the north compass turning with the camera, so grid north always reads the same.
    const updateCompass = () => {
      const needle = compassRef.current;
      if (!needle) return;
      const fx = controls.target.x - camera.position.x;
      const fz = controls.target.z - camera.position.z;
      const length = Math.hypot(fx, fz) || 1;
      const theta = Math.atan2(-fx / length, -fz / length);
      needle.style.transform = `rotate(${theta}rad)`;
    };
    controls.addEventListener('change', updateCompass);

    scene.add(new THREE.HemisphereLight(0xffffff, 0x8fa3b8, 1.5));
    const sun = new THREE.DirectionalLight(0xffffff, 1.5);
    sun.position.set(32, 58, 24);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.4;
    scene.add(sun);
    scene.add(sun.target);
    const fill = new THREE.DirectionalLight(0xffffff, 0.45);
    fill.position.set(-28, 22, -26);
    scene.add(fill);

    const root = new THREE.Group();
    scene.add(root);
    // Where the last click landed, drawn on the ground so the picked point stays visible.
    const pickMarker = groundMarker();
    scene.add(pickMarker);

    const levelsForScene = levels;
    const heightM = Number(summary.project?.typicalStoreyHeightM) || 3.2;
    const footprint = footprintFrame(summary.project?.footprintGeojson, summary.placement);
    // The stand-in rectangle goes on the surveyed anchor when there is one, so a project with
    // no drawn footprint is still not shown at an invented site.
    const anchorPoint = summary.placement?.usable && summary.placement.anchor
      ? { lat: Number(summary.placement.anchor.lat), lng: Number(summary.placement.anchor.lon) }
      : {};
    const points = footprint.valid
      ? footprint.points
      : footprintFrame(fallbackFootprint(anchorPoint), summary.placement).points;
    const totalHeight = Math.max(levelsForScene.length * heightM, heightM);

    // Survey ground: 10 m / 50 m EPSG:32637 grid, north arrow and the anchor datum plane.
    const anchorElevation = Number(summary.placement?.anchor?.elevation);
    const footprintSize = footprint.valid ? Math.max(footprint.widthM, footprint.depthM) : 24;
    const surveyGround = addSurveyGround(scene, {
      datumElevation: Number.isFinite(anchorElevation) ? anchorElevation : null,
      extentM: Math.max(70, Math.min(240, Math.round(footprintSize * 4))),
      crs: summary.placement?.crs || SURVEY_CRS
    });

    const storeyGroups = new Map(); // storeyIndex -> [mesh]
    const register = (index, object) => {
      if (!object) return;
      // A built storey is a tree of assembly groups, so collect the leaf meshes that
      // actually carry the materials the visual state swaps.
      object.traverse((child) => {
        if (!child.isMesh && !child.isInstancedMesh) return;
        child.userData.storeyIndex = index;
        if (!storeyGroups.has(index)) storeyGroups.set(index, []);
        storeyGroups.get(index).push(child);
      });
    };
    let modelHandle = null;
    let disposed = false;
    let disposeHighlight = null;

    const frameScene = () => {
      const box = new THREE.Box3().setFromObject(root);
      if (box.isEmpty()) box.setFromCenterAndSize(new THREE.Vector3(0, totalHeight / 2, 0), new THREE.Vector3(24, totalHeight, 18));
      const centre = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      const baseDistance = Math.max(size.length() * 1.5, 18);
      const distance = baseDistance;
      // Lower camera angle so the horizon and sky show above the building, as they do on site.
      const camOffset = new THREE.Vector3(distance * 0.62, distance * 0.32, distance * 0.78);
      const verticalShift = 0;
      // A soft sun shadow grounds the building on the ground plane instead of letting it look
      // pasted on. The shadow camera covers the whole model plus some ground around it.
      root.traverse((child) => {
        if (!child.isMesh) return;
        const transparent = child.material && child.material.transparent && Number(child.material.opacity) < 0.6;
        child.castShadow = !transparent && !child.userData.isHighlight;
        child.receiveShadow = true;
      });
      const shadowRadius = Math.max(size.x, size.z, totalHeight) * 1.2 + 12;
      sun.position.set(centre.x + shadowRadius * 0.9, centre.y + shadowRadius * 1.5, centre.z + shadowRadius * 0.7);
      sun.target.position.copy(centre);
      sun.target.updateMatrixWorld();
      sun.shadow.camera.left = -shadowRadius;
      sun.shadow.camera.right = shadowRadius;
      sun.shadow.camera.top = shadowRadius;
      sun.shadow.camera.bottom = -shadowRadius;
      sun.shadow.camera.near = Math.max(distance * 0.05, 0.5);
      sun.shadow.camera.far = Math.max(distance * 4, shadowRadius * 4, 200);
      sun.shadow.camera.updateProjectionMatrix();
      stage.setTileSize(Math.max(0.4, size.length() / 3));
      // Real satellite ground under the model, sized to the building so the patch reaches well
      // past its corners. It fades into the generated land, which still carries the horizon.
      if (sitePoint) {
        stage.showSiteImagery({
          lat: sitePoint.lat,
          lng: sitePoint.lon,
          spanM: Math.max(size.length() * 2.4, 140)
        });
      }
      camera.near = Math.max(distance / 500, 0.01);
      // Far enough to contain the stage's sky dome (radius 4200 m) and the ground haze, or the
      // sky is clipped away and the stage is left on the renderer's black clear colour.
      camera.far = Math.max(distance * 8, 5200);
      const target = centre.clone();
      target.y -= verticalShift;
      camera.position.copy(target).add(camOffset);
      camera.updateProjectionMatrix();
      controls.target.copy(target);
      controls.update();
    };

    let cadBuilt = null;

    if (cadPlan) {
      // Mode C — the drawing: every structural layer becomes real parts, repeated on
      // each storey, with the quantities the parts were built from.
      cadBuilt = buildCadBuilding(cadPlan, {
        storeyCount: Math.max(levelsForScene.length, 1),
        heightM
      });
      const builtStoreys = cadBuilt.storeys.map((storey) => {
        storey.group.userData.storeyIndex = storey.index;
        storey.group.children.forEach((mesh) => register(storey.index, mesh));
        root.add(storey.group);
        return {
          index: storey.index,
          name: storey.name,
          elevationM: storey.elevationM,
          group: storey.group,
          quantities: storey.quantities
        };
      });
      quantitiesRef.current = builtStoreys;
      setStoreyQuantities(builtStoreys.map(({ group, ...rest }) => rest));
      frameScene();
    } else if (summary.mode === 'ifc' && summary.model?.id) {
      // Mode A — the linked model, grouped onto the levels by elevation.
      loadTwinModelWithConversion(
        twinModelUrl(summary.project.id || projectId, summary.model.id),
        {
          projectId: summary.project.id || projectId,
          modelId: summary.model.id,
          fileName: summary.model.fileName,
          sizeBytes: 0,
          authHeaders,
          wasmPath: WASM_PATH,
          onStatus: (next) => { if (!disposed) setModelStatus(next.message || ''); }
        }
      ).then((loaded) => {
        if (disposed) { loaded.dispose(); return; }
        modelHandle = loaded;

        // The loader scales the model's longer side to TWIN_MODEL_SPAN. Undo that display
        // scaling and set the model's width to the drawn footprint, so the building covers its
        // real pad instead of a smaller box at the middle of it.
        const realWidth = Number(loaded.sizeMetres?.width) || 0;
        const realDepth = Number(loaded.sizeMetres?.depth) || 0;
        const realSpan = Math.max(realWidth, realDepth);
        const widthTarget = footprint.valid ? Math.max(footprint.widthM, 4) : 24;
        const extra = realWidth > 0.5 && realSpan > 0.5
          ? (widthTarget * realSpan) / (realWidth * TWIN_MODEL_SPAN)
          : 1;
        const holder = loaded.group;
        holder.scale.multiplyScalar(extra);
        // Turned by the saved survey rotation when there is one; the longest-edge bearing is
        // only the guess used when no survey record places the model.
        holder.rotation.y = footprint.valid ? modelTurnRadians(footprint) : 0;
        // Measured from the anchor, the model's middle sits away from the scene origin; move
        // the model onto its own footprint so the two never drift apart.
        if (footprint.valid && footprint.origin === 'anchor') {
          holder.position.set(footprint.centreOffsetM[0], 0, -footprint.centreOffsetM[1]);
        }
        root.add(holder);
        holder.updateMatrixWorld(true);

        const totalScale = (holder.scale.x || 1) * (holder.scale.y || 1) > 0 ? holder.scale.y : 1;
        const meshes = [];
        holder.traverse((child) => {
          if (!child.isMesh) return;
          const box = new THREE.Box3().setFromObject(child);
          meshes.push({ mesh: child, minUpM: box.min.y / totalScale, original: child.material });
        });

        // Storey elevations come from the project's own levels; an IFC's storey names are kept
        // for display, but the height a mesh sits at is what decides its floor.
        const elevations = levelsForScene.length
          ? levelsForScene.map(({ index, elevationM }) => ({ index, elevationM }))
          : [{ index: 0, elevationM: 0 }];
        const grouped = assignMeshesToStoreys(meshes, elevations, { toleranceM: heightM * 0.25 });

        grouped.forEach((list, index) => list.forEach((mesh) => register(index, mesh)));
        meshes.forEach(({ mesh, original }) => { mesh.userData.originalMaterial = original; });

        // The model arrives after the scene was first built, so apply the current progress
        // state now; otherwise every floor stays solid concrete until the scrubber moves.
        applyVisualState(lastScrub, lastStage);
        frameScene();
        setModelStatus(`Model: ${summary.model.fileName}`);
      }).catch((err) => {
        if (!disposed) setError(`The model could not be drawn; the footprint view is shown instead. ${err.message}`);
      });
    } else {
      // Mode B — the drawn footprint built as real structure, one level at a time:
      // pad footings and bar cages, RC columns and beams, a ribbed slab, arcaded shops,
      // recessed balconies and a glazed facade. Each part carries the trade it belongs to.
      const highlightMaterial = new THREE.MeshBasicMaterial({
        color: new THREE.Color('#F97316'),
        transparent: true,
        opacity: 0.34,
        depthWrite: false,
        side: THREE.DoubleSide
      });
      const highlightLineMaterial = new THREE.LineBasicMaterial({ color: new THREE.Color('#F97316') });
      const plateShape = new THREE.Shape();
      points.forEach(([east, north], position) => {
        if (position === 0) plateShape.moveTo(east, north);
        else plateShape.lineTo(east, north);
      });
      plateShape.closePath();
      const plateGeometry = new THREE.ShapeGeometry(plateShape);
      plateGeometry.rotateX(-Math.PI / 2);
      const plateEdges = new THREE.EdgesGeometry(plateGeometry);
      disposeHighlight = () => {
        plateGeometry.dispose();
        plateEdges.dispose();
        highlightMaterial.dispose();
        highlightLineMaterial.dispose();
      };
      // A click on a level lights its floor plate in brand orange without changing the
      // recorded progress colours underneath.
      const addHighlightPlate = (storeyGroup, level) => {
        const highlight = new THREE.Group();
        highlight.userData.isHighlight = true;
        highlight.position.y = level.elevationM + 0.32;
        const plate = new THREE.Mesh(plateGeometry, highlightMaterial);
        plate.userData.isHighlight = true;
        plate.renderOrder = 5;
        plate.raycast = () => {};
        highlight.add(plate);
        const outline = new THREE.LineSegments(plateEdges, highlightLineMaterial);
        outline.userData.isHighlight = true;
        outline.position.y = 0.01;
        outline.raycast = () => {};
        highlight.add(outline);
        highlight.visible = false;
        storeyGroup.add(highlight);
        return highlight;
      };

      const spans = footprintSpan(points);
      const columnSize = Math.min(Math.max(Math.min(spans[0], spans[1]) * 0.018, 0.25), 0.55);
      const built = [];
      levelsForScene.forEach((level) => {
        const storey = buildFootprintStorey({
          points,
          elevationM: level.elevationM,
          heightM,
          index: level.index,
          columnSize,
          storeyCount: levelsForScene.length
        });
        storey.group.userData.storeyIndex = level.index;
        addHighlightPlate(storey.group, level);
        storey.group.children.forEach((mesh) => register(level.index, mesh));
        root.add(storey.group);
        built.push({
          index: level.index,
          name: level.name,
          elevationM: level.elevationM,
          group: storey.group,
          quantities: storey.quantities
        });
      });
      quantitiesRef.current = built;
      setStoreyQuantities(built.map(({ group, ...rest }) => rest));
      frameScene();
    }

    // ------------------------------------------------------ visual state -----
    // Kept here so a scrub or a trade change never undoes the inspection mode.
    let inspectMode = 'solid';
    let lastScrub = latestProgressIndex(levelsForScene);
    let lastStage = TRADE_STAGES.length - 1;
    let sharedStateMaterials = null;
    const applyVisualState = (scrub, stage = TRADE_STAGES.length - 1) => {
      lastScrub = scrub;
      lastStage = stage;
      // One translucent material per state for the whole building, not one per mesh.
      if (sharedStateMaterials) {
        sharedStateMaterials.active.dispose();
        sharedStateMaterials.future.dispose();
      }
      sharedStateMaterials = {
        active: materialFor('active'),
        future: materialFor('future')
      };
      storeyGroups.forEach((meshes, index) => {
        const level = levelsForScene[index]
          || (levelsForScene.length === 0
            ? { status: 'completed', completionPct: 100, index }
            : { status: 'not_started', completionPct: 0, index });
        // A sample twin has no logged progress, so the slider itself is the build state:
        // levels at or below the scrubber are built, upper levels stay ghost wireframes.
        const state = sampleStoreys != null
          ? (index <= scrub ? 'complete' : 'future')
          : storeyVisualState(level, scrub);
        meshes.forEach((mesh) => {
          if (mesh.userData && mesh.userData.isHighlight) return;
          const base = mesh.userData.originalMaterial || mesh.userData.baseMaterial || mesh.material;
          if (!mesh.userData.baseMaterial && !mesh.userData.originalMaterial) mesh.userData.baseMaterial = mesh.material;
          if (state === 'complete' && base) {
            mesh.material = base;
          } else {
            mesh.material = sharedStateMaterials[state] || sharedStateMaterials.future;
          }
          // On the level being worked on, only the trades already reached are standing.
          // A finished level shows every trade; a future one stays a wireframe outline.
          const trade = mesh.userData.tradeStage;
          mesh.visible = state === 'active' && trade !== undefined ? trade <= stage : true;
        });
      });
      // Footings and slabs live under and over a level, so trim the whole set once more.
      if (quantitiesRef.current.length > 0) {
        const activeLevel = levelsForScene[Math.min(scrub, Math.max(levelsForScene.length - 1, 0))];
        quantitiesRef.current.forEach((storey) => {
          const isActive = activeLevel && storey.index === activeLevel.index;
          const state = storeyVisualState(activeLevel || {}, scrub);
          if (isActive && (state === 'active' || state === 'complete')) {
            applyTradeStage(storey.group, state === 'active' ? stage : TRADE_STAGES.length - 1);
          } else {
            applyTradeStage(storey.group, TRADE_STAGES.length - 1);
          }
        });
      }
      if (inspectMode !== 'solid') applyInspectMode(root, inspectMode);
    };

    sceneRef.current = {
      applyVisualState,
      frameScene,
      setSelected: (index) => {
        storeyGroups.forEach((meshes, storeyIdx) => {
          meshes.forEach((mesh) => {
            if (mesh.userData && mesh.userData.isHighlight) mesh.visible = storeyIdx === index;
          });
        });
      },
      setInspect: (mode) => { inspectMode = mode; applyInspectMode(root, mode); },
      syncTheme: () => {
        refreshStructuralTheme();
        surveyGround.refreshTheme();
        stage.refreshTheme?.();
        updateCompass();
        applyVisualState(lastScrub, lastStage);
      },
      dispose: () => {
        disposed = true;
        if (sharedStateMaterials) {
          sharedStateMaterials.active.dispose();
          sharedStateMaterials.future.dispose();
          sharedStateMaterials = null;
        }
        controls.removeEventListener('change', updateCompass);
        controls.dispose();
        surveyGround.dispose();
        stage.dispose();
        disposeGroundMarker(pickMarker);
        if (disposeHighlight) disposeHighlight();
        renderer.dispose();
        if (modelHandle) modelHandle.dispose();
        if (cadBuilt) disposeCadBuilding(cadBuilt);
        if (renderer.domElement.parentNode === host) host.removeChild(renderer.domElement);
      }
    };

    applyVisualState(lastScrub, lastStage);

    const themeObserver = new MutationObserver(() => {
      if (!disposed && sceneRef.current && sceneRef.current.syncTheme) sceneRef.current.syncTheme();
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-gis-theme'] });

    const resize = () => {
      const { clientWidth, clientHeight } = host;
      if (!clientWidth || !clientHeight) return;
      renderer.setSize(clientWidth, clientHeight, false);
      camera.aspect = clientWidth / clientHeight;
      camera.updateProjectionMatrix();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const rayAt = (event) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hit = raycaster.intersectObjects(root.children, true).find((entry) => entry.object.visible);
      return { rect, hit };
    };

    // Locks the clicked point on the ground (or building face) and puts it in the shared store so
    // Ctrl+C copies it. A right-click locks the same point without changing the selected level.
    const lockPointAt = (event, hit) => {
      const point = groundPointFromEvent(event, { camera, renderer, raycaster, hit });
      if (!point || !sitePoint) return;
      const { eastM, northM } = stagePointToMetres(point);
      const latLng = latLngFromStageMetres(sitePoint, eastM, northM);
      if (!latLng) return;
      const span = new THREE.Box3().setFromObject(root).getSize(new THREE.Vector3()).length();
      placeGroundMarker(pickMarker, point, Math.max(span / 40, 0.35));
      const stageEl = host.parentElement;
      const stageRect = stageEl ? stageEl.getBoundingClientRect() : renderer.domElement.getBoundingClientRect();
      const screenX = event.clientX - stageRect.left;
      const screenY = event.clientY - stageRect.top;
      setPicked({
        ...latLng,
        eastM,
        northM,
        screen: {
          x: Math.max(8, Math.min(screenX + 12, Math.max(stageRect.width - 236, 8))),
          y: Math.max(8, Math.min(screenY - 12, Math.max(stageRect.height - 190, 8)))
        }
      });
      setCopied(false);
      setLockedCoordinate({ lat: latLng.lat, lng: latLng.lon });
    };

    const onClick = (event) => {
      const { hit } = rayAt(event);
      lockPointAt(event, hit);
      if (!hit) { setSelectedIndex(null); return; }
      let node = hit.object;
      while (node && node.userData.storeyIndex === undefined && node !== root) node = node.parent;
      if (node && node.userData.storeyIndex !== undefined) setSelectedIndex(Number(node.userData.storeyIndex));
    };
    const onContextMenu = (event) => {
      event.preventDefault();
      const { hit } = rayAt(event);
      lockPointAt(event, hit);
    };
    const onMouseMove = (event) => {
      if (!sitePoint) return;
      const point = groundPointFromEvent(event, { camera, renderer });
      if (!point) return;
      const { eastM, northM } = stagePointToMetres(point);
      const latLng = latLngFromStageMetres(sitePoint, eastM, northM);
      if (latLng) setHoverCoordinate({ lat: latLng.lat, lng: latLng.lon });
    };
    const onMouseLeave = () => setHoverCoordinate(null);
    renderer.domElement.addEventListener('click', onClick);
    renderer.domElement.addEventListener('contextmenu', onContextMenu);
    renderer.domElement.addEventListener('mousemove', onMouseMove);
    renderer.domElement.addEventListener('mouseleave', onMouseLeave);

    renderer.setAnimationLoop(() => {
      controls.update();
      renderer.render(scene, camera);
    });

    const cleanup = sceneRef.current.dispose;
    return () => {
      renderer.domElement.removeEventListener('click', onClick);
      renderer.domElement.removeEventListener('contextmenu', onContextMenu);
      renderer.domElement.removeEventListener('mousemove', onMouseMove);
      renderer.domElement.removeEventListener('mouseleave', onMouseLeave);
      setHoverCoordinate(null);
      observer.disconnect();
      themeObserver.disconnect();
      renderer.setAnimationLoop(null);
      cleanup();
      sceneRef.current = null;
    };
  }, [summary, projectId, projectName, authHeaders, sitePoint, cadPlan, cadStoreys, sampleStoreys, levels]);

  // Scrubbing recolours what is already built; it never reloads or re-reads the data.
  useEffect(() => {
    if (sceneRef.current && sceneRef.current.applyVisualState) sceneRef.current.applyVisualState(scrubIndex, tradeStage);
  }, [scrubIndex, tradeStage]);

  // Keep the selected level's floor plate lit after a click in the scene or on a level chip.
  useEffect(() => {
    if (sceneRef.current && sceneRef.current.setSelected) sceneRef.current.setSelected(selectedIndex);
  }, [selectedIndex, summary, cadPlan, sampleStoreys, levels]);

  // Seeing the concrete and the bars at the same time is a real inspection need, so
  // the mode is on the stage itself rather than buried in a settings screen.
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene || !scene.setInspect) return;
    scene.setInspect(rebarOnly ? 'rebar' : xray ? 'xray' : 'solid');
  }, [xray, rebarOnly]);

  if (!projectId) {
    return (
      <div style={styles.panel}>
        <div style={styles.head}><h3 style={styles.title}>{tr('4D progress')}</h3></div>
        <p style={{ ...styles.hint, padding: '0 16px 16px' }}>
          {tr('Choose an active project in the top bar to see its building take shape.')}
        </p>
      </div>
    );
  }

  return (
    <div className={`twin-progress-panel${collapsed ? ' is-collapsed' : ''}`} style={styles.panel}>
      <div style={styles.head}>
        <h3 style={styles.title}>{tr('4D progress — the building as it stands')}</h3>
        <span style={styles.badge(summary?.mode === 'ifc' || cadPlan ? 'model' : 'footprint')}>
          {summary?.mode === 'ifc' ? tr('IFC model') : cadPlan ? tr('CAD floor plan') : tr('Footprint extrusion')}
        </span>
        {frame.valid && (
          <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
            {frame.widthM} × {frame.depthM} m · {frame.areaM2.toLocaleString()} m² · {levels.length} {levels.length === 1 ? 'level' : 'levels'}
          </span>
        )}
        {summary?.placement?.usable && (
          <span style={styles.badge('model')} title={tr('Placed from the project’s survey anchor and rotation, not from the footprint’s centre.')}>
            {tr('Survey anchor')} · {Number(summary.placement.rotationDeg).toFixed(1)}°
          </span>
        )}
        {summary?.placement?.configured && !summary.placement.usable && (
          <span style={styles.badge('footprint')} title={summary.placement.reason || ''}>
            {tr('Survey record incomplete')}
          </span>
        )}
        <div className="twin-head-actions">
        <label className="btn-small" style={{ cursor: cadBusy ? 'wait' : 'pointer', background: 'var(--surface-card)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }} title={tr('Build the stage from a DXF or DWG floor plan')}>
          {cadBusy ? tr('Reading the drawing…') : tr('Open CAD floor plan')}
          <input
            type="file"
            accept=".dxf,.dwg"
            style={{ display: 'none' }}
            disabled={cadBusy}
            onChange={(event) => {
              const file = event.target.files && event.target.files[0];
              event.target.value = '';
              openCadPlan(file);
            }}
          />
        </label>
        {cadPlan && (
          <>
            <label
              style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 10, color: 'var(--text-secondary)' }}
              title={tr('How many storeys the drawing is repeated on')}
            >
              {tr('Storeys')}
              <input
                type="number"
                min={1}
                max={40}
                value={cadStoreys}
                onChange={(event) => setCadStoreys(Math.max(1, Math.min(Math.round(Number(event.target.value)) || 1, 40)))}
                style={{ width: 54, background: 'var(--surface-card)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)', borderRadius: 5 }}
              />
            </label>
            <button type="button" className="btn-small" onClick={() => setCadPlan(null)} style={{ background: 'var(--surface-card)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}>
              {tr('Use footprint')}
            </button>
          </>
        )}
        <button
          type="button"
          className="btn-small twin-edit-toggle twin-head-action"
          onClick={toggleStoreyEditor}
          aria-pressed={editorOpen}
          disabled={!isAdmin}
          title={isAdmin ? tr('Edit storey names, heights and the building footprint') : tr('Only an admin can edit storeys and the footprint.')}
          style={{ background: editorOpen ? 'var(--copper)' : 'var(--surface-card)', color: editorOpen ? '#06231a' : 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
        >
          {isAdmin && editorOpen ? tr('Close editor') : tr('Edit Storeys & Footprint')}
        </button>
        <button type="button" className="btn-small twin-head-action" onClick={() => sceneRef.current?.frameScene()} style={{ background: 'var(--surface-card)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}>
          {tr('Fit')}
        </button>
        <button type="button" className="btn-small twin-head-action" onClick={() => setCollapsed(open => !open)} title={tr(collapsed ? 'Expand the 4D view' : 'Minimize the 4D view')} aria-expanded={!collapsed} style={{ background: 'var(--surface-card)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}>
          {collapsed ? tr('Expand') : tr('Minimize')}
        </button>
        <FullScreenButton className="btn-small twin-head-action twin-head-action--fullscreen" />
        </div>
      </div>

      {usedFallbackFootprint && (
        <div className="twin-fallback-notice" role="status">
          <Icon name="alert" size={13} />
          <span>{tr('No footprint drawn yet — a stand-in rectangle is shown')}</span>
          <button type="button" className="btn-small" onClick={() => showSampleTwin(sampleTwinStoreys)}>
            {sampleTwinTop === 'G+6' ? tr('Generate G+6 Sample Twin') : `${tr('Generate')} ${sampleTwinTop} ${tr('Sample Twin')}`}
          </button>
          <button type="button" className="btn-small" onClick={() => showSampleTwin(Math.min(Math.max(levels.length + 1, 1), 40))}>
            {tr('Add Storey')}
          </button>
        </div>
      )}

      {cadNotice && (
        <div
          role="status"
          style={{ margin: '0 16px 10px', padding: '8px 10px', borderRadius: 6, fontSize: 12, color: 'var(--amber)', background: 'var(--amber-soft)', border: '1px solid var(--border-subtle)' }}
        >
          {tr(cadNotice)}
        </div>
      )}
      {(error || cadError) && <div style={styles.error}>{error || cadError}</div>}
      {loading && <p style={{ ...styles.hint, padding: '0 16px' }}>{tr('Reading the levels and quantities…')}</p>}

      <div className={`twin-progress-body${stacked ? ' is-stacked' : ''}`} style={bodyStyle}>
        <div className="twin-stage-column">
          <div className="twin-overlay" style={styles.overlay}>
            <span className="twin-chip" style={styles.chip}>
              {scrubLabel(levels, scrubIndex)}
            </span>
            <span className="twin-chip" style={styles.chip}>
              {formatEtb(cumulativeEtb(summary?.timeline || [], scrubIndex))} {tr('measured to this level')}
            </span>
            {sitePoint && (
              <span className="twin-chip" style={styles.chip}>{tr('Satellite ground')} · {GROUND_IMAGERY_ATTRIBUTION}</span>
            )}
            <span className="twin-chip twin-chip--survey" style={styles.chip}>
              {tr('Survey grid')} 10 m / 50 m · {surveyCrs}
            </span>
            <span className="twin-chip twin-chip--datum" style={styles.chip}>
              ▽ {tr('Datum')} {datumText || tr('not set')}
            </span>
            {cadPlan && (
              <span className="twin-chip" style={styles.chip} title={cadPlan.unitsNote}>
                {cadPlan.file} · {cadStructureLabel(cadPlan)} · {cadPlan.detectedUnit}
              </span>
            )}
            {picked && (
              <span className="twin-chip" style={styles.chip}>
                {formatLatLng(picked)}
                <button type="button" className="twin-chip-toggle" style={styles.chipButton} onClick={copyPicked}>
                  {copied ? tr('Copied') : tr('Copy')}
                </button>
              </span>
            )}
            {summary?.mode !== 'ifc' && storeyQuantities.length > 0 && (
              <>
                <span className="twin-chip twin-chip--xray" style={styles.chip}>
                  {tr('X-Ray concrete')}
                  <button
                    type="button"
                    className="twin-chip-toggle twin-chip-toggle--xray"
                    style={styles.chipButton}
                    aria-pressed={xray}
                    onClick={() => { setXray((on) => !on); setRebarOnly(false); }}
                  >
                    {xray ? tr('On') : tr('Off')}
                  </button>
                </span>
                <span className="twin-chip twin-chip--rebar" style={styles.chip}>
                  {tr('Inspect rebar')}
                  <button
                    type="button"
                    className="twin-chip-toggle twin-chip-toggle--rebar"
                    style={styles.chipButton}
                    aria-pressed={rebarOnly}
                    onClick={() => { setRebarOnly((on) => !on); setXray(false); }}
                  >
                    {rebarOnly ? tr('On') : tr('Off')}
                  </button>
                </span>
              </>
            )}
            {modelStatus && summary?.mode === 'ifc' && <span className="twin-chip" style={styles.chip}>{modelStatus}</span>}
          </div>
          <div className="twin-progress-stage" style={stageStyle}>
            <div ref={hostRef} style={styles.canvasHost} />
            <div className="twin-compass" title={tr('North')} aria-label={tr('North compass')}>
            <span className="twin-compass-needle" ref={compassRef}>
              <span className="twin-compass-n">N</span>
            </span>
          </div>
          {picked && (
            <div
              className="coord-pin-popover twin-coord-popover"
              style={picked.screen ? { left: picked.screen.x, top: picked.screen.y } : { left: 10, top: 46 }}
              role="dialog"
              aria-label={tr('Pinned coordinate')}
            >
              <div className="coord-pin-head">
                <Icon name="mapPin" size={13} />
                <strong>{tr('Pinned point')}</strong>
                <button type="button" className="coord-pin-close" onClick={() => { setPicked(null); clearLockedCoordinate(); }} aria-label={tr('Close pinned point')}>
                  <Icon name="x" size={12} />
                </button>
              </div>
              <div className="coord-pin-value">{formatLatLngPoint(picked)}</div>
              <div className="coord-pin-value">{formatUtm37N(picked)}</div>
              <div className="coord-pin-actions">
                <button type="button" onClick={copyPicked}>
                  <Icon name="clipboard" size={11} /> {copied ? tr('Copied') : tr('Copy Lat/Lng')}
                </button>
                <button type="button" onClick={copyPickedUtm}>
                  <Icon name="clipboard" size={11} /> {tr('Copy UTM 37N')}
                </button>
                <button type="button" className="primary" onClick={setAnchorFromPicked} disabled={anchorSaving || !projectId}>
                  <Icon name="mapPin" size={11} /> {anchorSaving ? tr('Saving…') : tr('Set as Project Building Anchor')}
                </button>
              </div>
            </div>
          )}
        </div>
        </div>

        <aside className="twin-progress-inspector" style={inspectorStyle}>
          {editorOpen && (
            <div className="twin-editor-card" style={styles.card}>
              <p style={styles.label}>{tr('Edit Storeys & Footprint')}</p>
              {editorDirty && isAdmin && (
                <div style={{ ...styles.unsaved, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }} className="twin-unsaved" role="status">
                  <span>{tr('Unsaved changes — use Save or Ctrl+S / ⌘S')}</span>
                  <button
                    type="button"
                    className="btn-small twin-save-inline"
                    onClick={() => { saveEditorAll().catch(() => {}); }}
                    disabled={savingFootprint || savingStoreyIndex !== null}
                  >
                    {savingFootprint || savingStoreyIndex !== null ? tr('Saving…') : tr('Save Changes')}
                  </button>
                </div>
              )}
              {!isAdmin ? (
                <p style={styles.hint}>
                  {tr('Only an admin can change storeys or the footprint. Your role is')} {role || tr('member')}.
                </p>
              ) : (
                <>
                  {editError && (
                    <div style={{ ...styles.error, margin: '0 0 8px' }} role="alert">{editError}</div>
                  )}
                  {editNotice && (
                    <p style={styles.notice} role="status">{editNotice}</p>
                  )}

                  <p style={{ ...styles.label, marginTop: 0 }}>{tr('Storeys')}</p>
                  {editStoreys.length === 0 && (
                    <p style={styles.hint}>{tr('No storeys are stored for this project yet.')}</p>
                  )}
                  {editStoreys.map((storey) => (
                    <div key={storey.index} style={styles.editorRow}>
                      <input
                        type="text"
                        className="twin-storey-name"
                        style={styles.input}
                        value={storey.name}
                        onChange={(event) => updateEditStorey(storey.index, 'name', event.target.value)}
                        aria-label={`${tr('Storey name')} ${storey.index + 1}`}
                        placeholder={tr('Storey name')}
                      />
                      <input
                        type="number"
                        step="0.01"
                        className="twin-storey-height"
                        style={styles.input}
                        value={storey.elevationM}
                        onChange={(event) => updateEditStorey(storey.index, 'elevationM', event.target.value)}
                        aria-label={`${tr('Storey height (m)')} ${storey.index + 1}`}
                        title={tr('Storey height above the project datum in metres')}
                      />
                      <button
                        type="button"
                        className="btn-small"
                        onClick={() => saveStorey(storey)}
                        disabled={savingStoreyIndex !== null}
                      >
                        {savingStoreyIndex === storey.index ? tr('Saving…') : tr('Save')}
                      </button>
                    </div>
                  ))}
                  <p style={styles.hint}>{tr('Name and height above the project datum in metres for each storey.')}</p>

                  <p style={{ ...styles.label, marginTop: 10 }}>{tr('Building footprint')}</p>
                  <label style={styles.editorField}>
                    <span>{tr('Corner points — longitude, latitude (EPSG:4326), one per line')}</span>
                    <textarea
                      className="twin-footprint-text"
                      style={styles.textarea}
                      value={footprintText}
                      onChange={(event) => setFootprintText(event.target.value)}
                      spellCheck={false}
                      aria-label={tr('Building footprint coordinates')}
                      placeholder={'38.7500, 8.9800\n38.7502, 8.9800\n38.7502, 8.9802\n38.7500, 8.9802'}
                    />
                  </label>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    <label style={styles.editorField}>
                      <span>{tr('Storeys')}</span>
                      <input
                        type="number"
                        min="1"
                        max="40"
                        step="1"
                        style={styles.input}
                        value={footprintStoreys}
                        onChange={(event) => setFootprintStoreys(event.target.value)}
                      />
                    </label>
                    <label style={styles.editorField}>
                      <span>{tr('Storey height (m)')}</span>
                      <input
                        type="number"
                        min="0.1"
                        max="10"
                        step="0.01"
                        style={styles.input}
                        value={footprintHeight}
                        onChange={(event) => setFootprintHeight(event.target.value)}
                      />
                    </label>
                  </div>
                  <button
                    type="button"
                    className="btn-small"
                    onClick={saveBuildingFootprint}
                    disabled={savingFootprint}
                  >
                    {savingFootprint ? tr('Saving…') : tr('Save footprint and storeys')}
                  </button>
                  <p style={styles.hint}>
                    {tr('Admin only. Each change is written to the project audit trail. Saving uses the Save button or Ctrl+S / ⌘S.')}
                  </p>
                </>
              )}
            </div>
          )}

          {!detail && (
            <div style={styles.card}>
              <p style={styles.label}>{tr('Inspect')}</p>
              <p style={{ margin: 0, fontSize: 12 }}>
                {tr('Click a slab, a column or part of the model to see that floor’s materials, money and evidence.')}
              </p>
              <p style={styles.hint}>
                {tr('Solid = complete · amber = level in progress · wireframe = not started yet.')}
              </p>
              <p style={styles.hint}>
                {tr('Clicking the ground or the building also reports the latitude and longitude of the point you touched, so a design can be lined up with the site.')}
              </p>
              {tradeBlock}
              {picked && (
                <>
                  <p style={styles.label}>{tr('Point you touched')}</p>
                  <p style={{ margin: 0, fontSize: 12, fontFamily: 'var(--font-mono)' }}>{formatLatLng(picked)}</p>
                  <p style={styles.meta}>
                    {tr('Offset from the project origin')}: {picked.eastM.toFixed(2)} m E · {picked.northM.toFixed(2)} m N
                  </p>
                </>
              )}
            </div>
          )}

          {detail && (
            <>
              <div style={styles.card}>
                <p style={styles.label}>{tr('Location and level')}</p>
                <p style={styles.big}>{detail.name}</p>
                <p style={styles.meta}>
                  {tr('Elevation')} {Number(detail.elevationM).toFixed(2)} m
                  {detail.status === 'from_drawing'
                    ? ` · ${tr('read from the drawing')}`
                    : ` · ${detail.completionPct}% · ${String(detail.status || '').replace('_', ' ')}`}
                </p>
                <p style={styles.meta}>{buildingName}</p>
              </div>

              <div style={styles.card}>
                <p style={styles.label}>{tr('Materials and quantities')}</p>
                {detail.materials.length === 0 ? (
                  <p style={styles.hint}>{tr('Nothing measured or imported against this level yet.')}</p>
                ) : (
                  <table style={styles.table}>
                    <thead>
                      <tr>
                        <th style={styles.th}>{tr('Material')}</th>
                        <th style={styles.th}>{tr('Plan')}</th>
                        <th style={styles.th}>{tr('Measured')}</th>
                        <th style={styles.th}>{tr('ETB')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.materials.slice(0, 40).map((material) => (
                        <tr key={`${material.name}|${material.unit}`}>
                          <td style={styles.td}>
                            <div>{material.name}</div>
                            {(material.nameAm || material.nameOm) && (
                              <div style={{ color: 'var(--text-secondary)', fontSize: 9.5 }}>
                                {material.nameAm || ''}{material.nameAm && material.nameOm ? ' · ' : ''}{material.nameOm || ''}
                              </div>
                            )}
                          </td>
                          <td style={styles.td}>{material.hasPlan ? `${material.plannedQty} ${material.unit}` : '—'}</td>
                          <td style={styles.td}>{material.hasMeasurement ? `${material.measuredQty} ${material.unit}` : '—'}</td>
                          <td style={styles.td}>{material.amountEtb ? formatEtb(material.amountEtb) : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>

              <div style={styles.card}>
                {tradeBlock}
                {!tradeBlock && <p style={styles.hint}>{tr('No calculated quantities for this floor yet.')}</p>}
              </div>

              <div style={styles.card}>
                <p style={styles.label}>{tr('Audit and evidence')}</p>
                <p style={{ margin: 0, fontSize: 11.5 }}>
                  {tr('Interim payment certificates')}: {detail.certificateCount === 0
                    ? tr('none claimed')
                    : detail.certificates.map((certificate) => `#${certificate.certificateNo} (${certificate.status})`).join(', ')}
                </p>
                <p style={{ ...styles.meta, marginTop: 4 }}>
                  {detail.evidencePhotos} {tr(detail.evidencePhotos === 1 ? 'geotagged photo attached to this floor’s measurements' : 'geotagged photos attached to this floor’s measurements')}
                </p>
              </div>
            </>
          )}
        </aside>
      </div>

      <div className="twin-timeline-dock" role="group" aria-label={tr('4D timeline scrubber')}>
        <div className="twin-timeline-head">
          <span className="twin-timeline-title">{tr('4D Timeline')}</span>
          <button
            type="button"
            className="twin-play-btn"
            onClick={togglePlay}
            disabled={levels.length <= 1}
            aria-label={tr(playing ? 'Pause 4D timeline' : 'Play 4D timeline')}
          >
            {playing ? tr('Pause') : tr('Play')}
          </button>
          <span className="twin-timeline-pct">{progressPercent}%</span>
          <span className="twin-timeline-current">{scrubLabel(levels, scrubIndex)}</span>
          <span className="twin-timeline-etb">
            {formatEtb(cumulativeEtb(summary?.timeline || [], scrubIndex))} {tr('cumulative')}
          </span>
        </div>
        <div className="twin-timeline-slider">
          <span className="twin-timeline-end">0% · {tr('Foundation / ground')}</span>
          <input
            type="range"
            className="twin-scrubber"
            min={0}
            max={100}
            step={1}
            value={progressPercent}
            disabled={levels.length <= 1}
            onChange={(event) => setProgressPercent(event.target.value)}
            aria-label={tr('Scrub construction progress from 0 to 100 percent')}
          />
          <span className="twin-timeline-end">100% · {topLevelName} {tr('Roof')}</span>
        </div>
        <div className="twin-pills-row">
          <div className="twin-level-pills">
            {levels.map((level, index) => (
              <button
                key={level.index}
                type="button"
                className={`twin-level-pill${index === scrubIndex ? ' is-current' : ''}${level.index === selectedIndex ? ' is-selected' : ''}`}
                data-state={sampleStoreys != null ? (index <= scrubIndex ? 'complete' : 'future') : storeyVisualState(level, scrubIndex)}
                onClick={() => { setPlaying(false); setSelectedIndex(level.index); setScrubIndex(index); }}
                title={tr('Show this level')}
              >
                {level.name}
              </button>
            ))}
          </div>
          {summary?.mode !== 'ifc' && storeyQuantities.length > 0 && (
            <div className="twin-level-pills twin-trade-pills">
              {TRADE_STAGES.map((stage, index) => (
                <button
                  key={stage.key}
                  type="button"
                  className={`twin-level-pill${index === tradeStage ? ' is-current' : ''}`}
                  onClick={() => setTradeStage(index)}
                  title={tr('Show the trades up to this stage on the level being worked on.')}
                >
                  {tr(stage.name)}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

    </div>
  );
}
