import React, { useEffect, useRef, useState } from 'react';
import { tr } from './i18n/ui';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls';
import { colourForType, geometryFromPlacedGeometry } from './bim/ifcGeometry';
import { GLB_BROWSER_LIMIT_BYTES, isGltfFileName, tooLargeMessage } from './bim/gltfFile';
import { gltfTextureWarning, parseGltfBuffer } from './bim/gltfLoader';
import { addStageEnvironment } from './bim/stageEnvironment';
import {
  applyInspectMode,
  assemblyKindForIfcType,
  assemblyKindForLayer,
  buildAssembly,
  buildCadBuilding,
  disposeAssemblies,
  disposeCadBuilding,
  refreshStructuralTheme
} from './bim/structuralAssemblies';
import { readBimSteel } from './bim/themeTokens';
import { DWG_NOTICE, cadStructureLabel, isDwgFile, readCadStructure } from './bim/cadStructure';
import { twinModelKind, twinModelUrl } from './bim/twinModel';
import { storeyCountFromName } from './bim/twinProgress';
import {
  disposeGroundMarker,
  formatLatLng,
  groundMarker,
  groundPointFromEvent,
  latLngFromStageMetres,
  placeGroundMarker,
  sitePointFromTwin,
  stagePointToMetres
} from './bim/siteCoordinates';

// ---------------------------------------------------------------------------
// BIM viewer built on three.js (MIT) + web-ifc (MPL-2.0).
//
// Every shape drawn here comes from the file the user opens: IFC geometry from
// web-ifc, glTF geometry from three.js' GLTFLoader. Nothing in this component
// invents walls, slabs or rooms from a footprint — if a file has no geometry for
// an element, that element simply has no mesh.
//
// web-ifc is imported dynamically so the library and its WebAssembly module stay
// out of the main bundle for every other screen.
// ---------------------------------------------------------------------------

const API_URL = process.env.REACT_APP_API_URL || '';
const WASM_PATH = `${process.env.PUBLIC_URL || ''}/`;

const round = (value) => Math.round(value * 100) / 100;

// The number of levels the project itself records. A title such as "G+6" counts
// as seven when the record has no count yet, the same way the 4D progress card reads it.
export function projectStoreyCount(twin) {
  const project = twin?.project || {};
  const count = Math.max(
    Number(twin?.totals?.storeys) || 0,
    Array.isArray(twin?.storeys) ? twin.storeys.length : 0,
    Number(project.totalStoreys) || 0,
    storeyCountFromName(project.name),
    1
  );
  return Math.min(Math.round(count), 40);
}

// The structural part kinds a CAD drawing builds, in words a site team uses.
const CAD_KIND_LABEL = {
  'rc-column': 'RC column',
  'rc-beam': 'RC beam',
  'ribbed-slab': 'Ribbed slab',
  'hcb-wall': 'HCB wall',
  'steel-beam': 'Steel beam',
  'pad-footing': 'Pad footing',
  'curtain-wall': 'Curtain wall',
  'rebar-cage': 'Rebar cage'
};

const styles = {
  shell: { background: 'var(--surface-card)', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-subtle)', boxShadow: 'none', overflow: 'hidden', color: 'var(--text-primary)' },
  topBar: { display: 'flex', alignItems: 'center', gap: '10px', padding: '12px 14px', borderBottom: '1px solid var(--border-subtle)', flexWrap: 'wrap' },
  toggle: { display: 'flex', gap: '6px', marginLeft: 'auto' },
  tab: { padding: '7px 12px', borderRadius: '7px', border: '1px solid var(--border-subtle)', background: 'var(--surface-raised)', color: 'var(--text-primary)', fontWeight: 600, fontSize: '11px', cursor: 'pointer' },
  tabOn: { padding: '7px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--copper)', background: 'var(--copper)', color: '#ffffff', fontWeight: 600, fontSize: '11px', cursor: 'pointer' },
  // The model is the work, so it owns the frame: the level and model panels are drawers
  // that slide over the canvas instead of taking two permanent columns beside it.
  body: { position: 'relative', minHeight: '600px' },
  // Both panels follow the active theme tokens, so they stay readable in Dark and Light.
  drawer: { position: 'absolute', top: '58px', bottom: '10px', width: '278px', zIndex: 6, padding: '14px', overflow: 'auto', minWidth: 0, borderRadius: '12px', border: '1px solid var(--border-subtle)', background: 'var(--surface-raised)', color: 'var(--text-primary)', boxShadow: '0 20px 44px rgba(0,0,0,0.35), 0 1px 0 var(--border-subtle) inset', transition: 'transform 220ms cubic-bezier(.2,.7,.3,1), opacity 160ms linear' },
  side: { left: '10px', transform: 'translateX(calc(-100% - 18px))', opacity: 0, pointerEvents: 'none' },
  sideRight: { right: '10px', transform: 'translateX(calc(100% + 18px))', opacity: 0, pointerEvents: 'none' },
  drawerOpen: { transform: 'none', opacity: 1, pointerEvents: 'auto' },
  stage: { position: 'relative', minWidth: 0, height: 'clamp(600px, calc(100vh - 230px), 1400px)', minHeight: '600px', background: 'var(--surface-card)', borderRadius: 'var(--radius-md)', overflow: 'hidden' },
  canvasHost: { position: 'absolute', inset: 0 },
  toolbar: { position: 'absolute', top: '8px', left: '8px', right: '8px', display: 'flex', gap: '5px', flexWrap: 'wrap' },
  tool: { padding: '6px 9px', fontSize: '10px', fontWeight: 600, border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-sm)', background: 'var(--surface-raised)', color: 'var(--text-primary)', cursor: 'pointer' },
  toolOn: { padding: '6px 9px', fontSize: '10px', fontWeight: 600, border: '1px solid var(--copper)', borderRadius: 'var(--radius-sm)', background: 'var(--copper)', color: '#06231a', cursor: 'pointer' },
  h4: { margin: '0 0 8px', paddingBottom: '6px', borderBottom: '1px solid var(--border-subtle)', fontSize: '10px', letterSpacing: '0.12em', textTransform: 'uppercase', color: 'var(--text-primary)', fontWeight: 700 },
  row: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', padding: '4px 0', color: 'var(--text-primary)', borderBottom: '1px solid var(--border-subtle)' },
  name: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  count: { color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)', fontSize: '9px' },
  drop: { border: '1px dashed var(--border-subtle)', borderRadius: '9px', padding: '14px 10px', textAlign: 'center', fontSize: '11px', color: 'var(--text-primary)', background: 'var(--surface-card)', cursor: 'pointer' },
  hint: { fontSize: '10px', color: 'var(--text-secondary)', lineHeight: 1.5, margin: '6px 0 0' },
  chip: { fontSize: '9px', background: 'var(--surface-raised)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)', padding: '5px 9px', borderRadius: 'var(--radius-sm)' },
  chipWarn: { fontSize: '9px', background: 'var(--amber)', color: '#ffffff', padding: '5px 9px', borderRadius: 'var(--radius-sm)' },
  status: { position: 'absolute', left: '8px', bottom: '8px', right: '8px', display: 'flex', gap: '6px', flexWrap: 'wrap', pointerEvents: 'none' },
  coordReadout: { position: 'absolute', right: '8px', bottom: '8px', zIndex: 7, display: 'flex', alignItems: 'center', gap: '7px', padding: '6px 9px', borderRadius: 'var(--radius-sm)', background: 'var(--surface-raised)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)', fontSize: '10px' },
  coordLabel: { letterSpacing: '0.08em', textTransform: 'uppercase', fontSize: '8.5px', color: 'var(--text-secondary)' },
  coordValue: { fontFamily: 'var(--font-mono)', fontSize: '10.5px' },
  coordCopy: { fontFamily: 'inherit', fontSize: '9px', background: 'transparent', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)', borderRadius: '4px', padding: '1px 5px', cursor: 'pointer' },
  table: { width: '100%', borderCollapse: 'collapse', fontSize: '11.5px', tableLayout: 'fixed' },
  th: { textAlign: 'left', color: 'var(--text-secondary)', fontWeight: 600, fontSize: '10.5px', textTransform: 'uppercase', padding: '3px 4px', borderBottom: '1px solid var(--border-subtle)' },
  td: { padding: '3px 4px', borderBottom: '1px solid var(--border-subtle)', overflowWrap: 'break-word', verticalAlign: 'top', color: 'var(--text-primary)' },
  kv: { display: 'grid', gridTemplateColumns: '86px 1fr', gap: '4px 8px', fontSize: '12px', margin: 0, color: 'var(--text-primary)' },
  dt: { color: 'var(--text-secondary)', fontWeight: 500 },
  dd: { margin: 0, overflowWrap: 'break-word' },
  measure: { display: 'flex', justifyContent: 'space-between', fontSize: '12px', padding: '3px 0', borderBottom: '1px solid var(--border-subtle)' },
  error: { margin: '10px 14px', padding: '10px', borderRadius: '8px', background: 'var(--danger-soft)', color: 'var(--danger)', fontSize: '10px', lineHeight: 1.5 },
  warning: { margin: '10px 14px', padding: '10px', borderRadius: '8px', background: 'var(--amber-soft)', color: 'var(--amber)', fontSize: '10px', lineHeight: 1.5 }
};

const refId = (value) => {
  if (value == null) return null;
  if (typeof value === 'number') return value;
  if (typeof value.value === 'number') return value.value;
  if (typeof value.expressID === 'number') return value.expressID;
  return null;
};
const unwrap = (value) => {
  let current = value;
  for (let i = 0; i < 4 && current && typeof current === 'object' && 'value' in current; i++) current = current.value;
  return current;
};
const textOf = (value) => {
  const raw = unwrap(value);
  if (raw == null || typeof raw === 'object') return '';
  return String(raw);
};
const asArray = (value) => {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  if (typeof value.size === 'function') {
    const out = [];
    for (let i = 0; i < value.size(); i++) out.push(value.get(i));
    return out;
  }
  return [value];
};

// Qto_* sets hold the author's own quantities; nothing is computed here. If a file
// has none, the take-off falls back to a geometry measurement that the UI marks.
const quantitiesFromPsets = (psets) => {
  const result = { volume: null, area: null, length: null, weight: null, source: null };
  const qtoSets = psets.filter((set) => /^Qto_/i.test(set.name));
  const pick = (keys) => {
    for (const set of qtoSets) {
      for (const key of keys) {
        const raw = set.properties[key];
        if (raw === undefined || raw === null || raw === '') continue;
        const value = Number(String(raw).replace(/[^0-9.\-eE]/g, ''));
        if (Number.isFinite(value) && value > 0) return value;
      }
    }
    return null;
  };
  result.volume = pick(['NetVolume', 'GrossVolume', 'Volume']);
  result.area = pick(['NetArea', 'GrossArea', 'NetSideArea', 'GrossSideArea', 'NetFloorArea']);
  result.length = pick(['Length', 'NetLength']);
  result.weight = pick(['NetWeight', 'GrossWeight', 'Weight']);
  if (result.volume || result.area || result.length || result.weight) result.source = 'qto';
  return result;
};

// Replacing every imported face with a full assembly would be slow on a large model,
// so the first structural elements get real assemblies and the rest keep their mesh.
const MAX_ASSEMBLY_ELEMENTS = 300;

/**
 * Build a real, parametric assembly for each structural element of an IFC model,
 * using the element's own bounding size. IfcColumn becomes a reinforced column,
 * IfcBeam a concrete beam, IfcMember a steel I/H section, IfcSlab a ribbed slab,
 * IfcWall HCB blockwork, IfcReinforcingBar a bar cage, IfcFooting a pad footing.
 *
 * Returns nothing: the groups are added to the model root and recorded on each
 * element, so visibility, clipping and picking keep working.
 */
function buildElementAssemblies(engine) {
  engine.assemblyGroups = [];
  const candidates = engine.elements.filter((element) => element.bbox && !element.bbox.isEmpty()
    && assemblyKindForIfcType(element.type));
  const used = candidates.slice(0, MAX_ASSEMBLY_ELEMENTS);

  used.forEach((element) => {
    const kind = assemblyKindForIfcType(element.type);
    const size = element.bbox.getSize(new THREE.Vector3());
    const group = buildAssembly(kind, { width: size.x, height: size.y, depth: size.z });
    if (!group) return;
    const centre = element.bbox.getCenter(new THREE.Vector3());
    // Upright parts stand on their own base; beams and slabs sit on their centre.
    const baseAtBottom = ['rc-column', 'hcb-wall', 'curtain-wall', 'pad-footing', 'rebar-cage'].includes(kind);
    group.position.set(centre.x, baseAtBottom ? element.bbox.min.y : centre.y, centre.z);
    // A member that runs across the model is turned with it, not built across the wrong axis.
    if (size.z > size.x) group.rotation.y = Math.PI / 2;
    group.traverse((object) => {
      if (!object.isMesh && !object.isInstancedMesh) return;
      object.userData.expressID = element.expressID;
      object.userData.type = element.type;
    });
    element.assembly = group;
    engine.modelRoot.add(group);
    engine.assemblyGroups.push(group);
  });

  engine.assemblyCount = engine.assemblyGroups.length;
  engine.assemblyLimited = candidates.length > used.length;
}

export default function BimViewer({ token, projects = [], projectId, activeProject }) {
  const hostRef = useRef(null);
  const engineRef = useRef(null);
  const [status, setStatus] = useState(tr('Open an IFC, GLB or glTF file to view the model'));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [warning, setWarning] = useState('');
  const [summary, setSummary] = useState(null);
  const [storeys, setStoreys] = useState([]);
  const [types, setTypes] = useState([]);
  const [selected, setSelected] = useState(null);
  // The CAD part under the last click: a column, a beam, a slab or a wall.
  const [cadPart, setCadPart] = useState(null);
  const [cadRemoved, setCadRemoved] = useState(0);
  // Parts that Undo put back, so Redo can take them out again.
  const [cadRedo, setCadRedo] = useState(0);
  const [takeoff, setTakeoff] = useState([]);
  const [measures, setMeasures] = useState([]);
  const [mode, setMode] = useState('select');
  const [section, setSection] = useState({ on: false, axis: 'x', value: 50 });
  const [wireframe, setWireframe] = useState(false);
  // Real structure instead of flat imported faces, and the two ways a site engineer
  // checks it: through the concrete (X-Ray) and the bars on their own (Rebar).
  const [assembliesOn, setAssembliesOn] = useState(true);
  const [inspect, setInspect] = useState('solid');
  // A 2D structural floor plan read by the server, and the storeys it repeats on.
  const [cad, setCad] = useState(null);
  const [cadFile, setCadFile] = useState(null);
  const [storeyCount, setStoreyCount] = useState(3);
  const [ghost, setGhost] = useState(false);
  // Every load (project model or a file picked by hand) gets the next number. A load
  // only changes the stage and the status while its number is still the latest.
  const loadTokenRef = useRef(0);
  // The download of the active project's model, so a project switch or a manual file
  // open can stop it at once instead of leaving it running in the background.
  const autoLoadAbortRef = useRef(null);
  // The project whose saved model is on the stage, or null when the user opened a
  // local file. A model left over from another project is cleared on a switch.
  const autoLoadedProjectRef = useRef(null);
  const [edges, setEdges] = useState(false);
  const [leftOpen, setLeftOpen] = useState(false);
  const [rightOpen, setRightOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [maximized, setMaximized] = useState(false);
  // One project for the whole app: the one selected in the command bar. The take-off follows it
  // instead of asking again here.
  const activeId = activeProject?.id ?? projectId;
  const [projectIdInput, setProjectIdInput] = useState(activeId ? String(activeId) : '');
  const [sendResult, setSendResult] = useState('');
  // The place a click on the stage touched. The readout is only offered once the project has a
  // survey anchor or a drawn footprint — the origin the stage's metres are measured from.
  const [sitePoint, setSitePoint] = useState(null);
  const sitePointRef = useRef(null);
  const [groundPick, setGroundPick] = useState(null);
  const [copiedGround, setCopiedGround] = useState(false);

  useEffect(() => {
    setProjectIdInput(activeId ? String(activeId) : '');
  }, [activeId]);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (projectId) setProjectIdInput(String(projectId));
  }, [projectId]);

  // Ctrl+Z undoes, Ctrl+Shift+Z or Ctrl+Y redoes, as in every editor. Typing in a field
  // keeps the browser's own undo.
  useEffect(() => {
    const onKey = (event) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      const tag = (event.target && event.target.tagName) || '';
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag)) return;
      const engine = engineRef.current;
      if (!engine) return;
      const key = String(event.key || '').toLowerCase();
      if (key === 'z' && event.shiftKey) {
        event.preventDefault();
        if (engine.redoCadDelete) engine.redoCadDelete();
        return;
      }
      if (key === 'z') {
        event.preventDefault();
        if (engine.undoCadDelete) engine.undoCadDelete();
        return;
      }
      if (key === 'y') {
        event.preventDefault();
        if (engine.redoCadDelete) engine.redoCadDelete();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => { sitePointRef.current = sitePoint; }, [sitePoint]);

  // Leave viewer full screen with Esc, the same way the workspace full screen works.
  useEffect(() => {
    if (!maximized) return undefined;
    const onKey = (event) => { if (event.key === 'Escape') setMaximized(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [maximized]);

  // Lay real satellite tiles under the model whenever the project's site is known.
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || !sitePoint) return;
    const span = engine.lastBox ? engine.lastBox.getSize(new THREE.Vector3()).length() : 20;
    engine.stage.showSiteImagery({
      lat: sitePoint.lat,
      lng: sitePoint.lon,
      spanM: Math.max(span * 2.4, 140)
    });
  }, [sitePoint]);

  const copyGroundPick = () => {
    const text = formatLatLng(groundPick);
    if (!text || !navigator.clipboard || !navigator.clipboard.writeText) return;
    navigator.clipboard.writeText(text).then(() => setCopiedGround(true)).catch(() => setCopiedGround(false));
  };

  // ---------------------------------------------------------------- scene ----
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;

    const scene = new THREE.Scene();

    const camera = new THREE.PerspectiveCamera(50, 1, 0.05, 5000);
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.localClippingEnabled = true;
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    host.appendChild(renderer.domElement);

    // The model stands on real ground under a daylight dome rather than on a
    // flat pale fill that reads like an empty CAD viewport.
    const stage = addStageEnvironment(scene, { renderer });

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.maxPolarAngle = Math.PI / 2.02;

    scene.add(new THREE.HemisphereLight(0xffffff, 0x8fa3b8, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(30, 60, 25);
    scene.add(sun);
    const fill = new THREE.DirectionalLight(0xffffff, 0.5);
    fill.position.set(-25, 20, -30);
    scene.add(fill);

    const grid = new THREE.GridHelper(100, 40, 0xf2f4e6, 0xf7f8ee);
    grid.material.transparent = true;
    grid.material.opacity = 0.24;
    grid.position.y = 0.01;
    scene.add(grid);

    const modelRoot = new THREE.Group();
    scene.add(modelRoot);
    // A ring on the ground at the last click, so the reported coordinate has a place on the stage.
    const pickMarker = groundMarker();
    scene.add(pickMarker);
    const measureRoot = new THREE.Group();
    scene.add(measureRoot);
    const measureGroup = new THREE.Group();
    measureRoot.add(measureGroup);

    const engine = {
      scene, camera, renderer, controls, modelRoot, measureRoot, measureGroup, stage,
      elements: [], elementById: new Map(), meshes: [], bbox: null,
      storeys: [], unitScale: 1, api: null, modelID: null,
      visibleStoreys: new Set(), visibleTypes: new Set(),
      selected: null, mode: 'select', wireframe: false, ghost: false, edges: false,
      assembliesOn: true, inspectMode: 'solid', assemblyGroups: [], assemblyCount: 0, cadBuilding: null,
      sectionOn: false, sectionAxis: 'x', sectionValue: 50,
      measurePoints: [], measureCount: 0,
      raycaster: new THREE.Raycaster(), pointer: new THREE.Vector2(),
      clipPlane: new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0)
    };
    engine.pickMarker = pickMarker;
    // A box round the picked CAD part, so the click shows exactly what it caught.
    const cadBox = new THREE.Box3Helper(new THREE.Box3(), 0xf59e0b);
    cadBox.visible = false;
    scene.add(cadBox);
    engine.cadBox = cadBox;
    engine.cadSelected = null;
    engine.cadUndo = [];
    engineRef.current = engine;

    // Follow the active Dark/Light theme so material highlights keep the semantic tokens.
    const syncTheme = () => {
      refreshStructuralTheme();
      if (engine.selected && engine.selected.material && engine.selected.material.emissive) {
        engine.selected.material.emissive.setHex(0x000000);
        engine.selected.material.emissive.set(readBimSteel('#38BDF8'));
        engine.selected.material.emissiveIntensity = 0.45;
      }
    };
    const themeObserver = new MutationObserver(syncTheme);
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-gis-theme'] });
    engine.themeObserver = themeObserver;

    const resize = () => {
      const { clientWidth, clientHeight } = host;
      if (!clientWidth || !clientHeight) return;
      renderer.setSize(clientWidth, clientHeight, false);
      camera.aspect = clientWidth / clientHeight;
      camera.updateProjectionMatrix();
      // Keep the model framed when the panel or window changes size, unless the user
      // has already moved the camera.
      if (engine.frameBox && engine.lastBox && !engine.userMoved) {
        engine.frameBox(engine.lastBox, engine.lastDir);
      }
    };
    controls.addEventListener('start', () => { engine.userMoved = true; });
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();

    const viewDirections = {
      // Low enough that the horizon and sky show above the model on load.
      iso: new THREE.Vector3(1, 0.45, 1),
      front: new THREE.Vector3(0, 0.18, 1),
      side: new THREE.Vector3(1, 0.18, 0),
      top: new THREE.Vector3(0, 1, 0.001)
    };

    // Fits the model's eight corners to the canvas in both directions, so wide and
    // narrow models both fill the frame at any aspect ratio.
    const frameBox = (box, direction = viewDirections.iso) => {
      if (!box || box.isEmpty()) return;
      engine.lastBox = box.clone();
      engine.lastDir = direction.clone();
      engine.userMoved = false;
      const { clientWidth, clientHeight } = host;
      const aspect = clientWidth && clientHeight ? clientWidth / clientHeight : 1;
      const centre = box.getCenter(new THREE.Vector3());
      const dir = direction.clone().normalize();
      const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), dir);
      if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
      right.normalize();
      const up = new THREE.Vector3().crossVectors(dir, right).normalize();
      const tanV = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
      const tanH = tanV * aspect;
      let depth = 0;
      [box.min.x, box.max.x].forEach((x) => [box.min.y, box.max.y].forEach((y) => [box.min.z, box.max.z].forEach((z) => {
        const offset = new THREE.Vector3(x, y, z).sub(centre);
        const along = offset.dot(dir);
        const across = Math.abs(offset.dot(right));
        const vertical = Math.abs(offset.dot(up));
        depth = Math.max(depth, along + across / tanH, along + vertical / tanV);
      })));
      const distance = Math.max(depth * 1.08, 0.5);
      const modelSpan = box.getSize(new THREE.Vector3()).length();
      stage.setTileSize(Math.max(0.25, modelSpan / 3));
      // Real satellite ground under the model, sized past its corners and fading into the
      // generated land that carries the horizon.
      const origin = sitePointRef.current;
      if (origin) {
        stage.showSiteImagery({
          lat: origin.lat,
          lng: origin.lon,
          spanM: Math.max(modelSpan * 2.4, 140)
        });
      }
      camera.aspect = aspect;
      camera.near = Math.max(distance / 500, 0.01);
      // Keep the sky dome and the ground in view: framing a small fixture must not
      // clip the horizon away and leave the model floating in flat green.
      camera.far = Math.max(distance + modelSpan * 6, 5200);
      camera.position.copy(centre).add(dir.multiplyScalar(distance));
      camera.updateProjectionMatrix();
      controls.target.copy(centre);
      controls.update();
    };
    engine.frameBox = frameBox;
    engine.viewDirections = viewDirections;
    engine.views = viewDirections;

    const applyVisibility = () => {
      engine.elements.forEach((element) => {
        const visible = engine.visibleTypes.has(element.type)
          && (engine.visibleStoreys.size === 0 || element.storeyId == null || engine.visibleStoreys.has(element.storeyId));
        // An element drawn as a real assembly hides its imported face, so the two
        // never sit on top of each other and z-fight.
        const replaced = engine.assembliesOn && element.assembly;
        element.meshes.forEach((mesh) => { mesh.visible = visible && !replaced; });
        if (element.assembly) element.assembly.visible = visible && engine.assembliesOn;
      });
    };
    engine.applyVisibility = applyVisibility;

    const applyGhost = () => {
      engine.elements.forEach((element) => {
        const material = element.material;
        if (!material) return;
        const isSelected = engine.selected && element.expressID === engine.selected.expressID;
        material.transparent = engine.ghost && !isSelected;
        material.opacity = engine.ghost && !isSelected ? 0.16 : 1;
        material.depthWrite = !(engine.ghost && !isSelected);
        material.needsUpdate = true;
      });
    };
    engine.applyGhost = applyGhost;

    const applyClipping = () => {
      const planes = engine.sectionOn ? [engine.clipPlane] : [];
      engine.elements.forEach((element) => {
        if (!element.material) return;
        element.material.clippingPlanes = planes;
        element.material.clipShadows = true;
        element.material.needsUpdate = true;
      });
      engine.assemblyGroups.forEach((group) => group.traverse((object) => {
        if (!object.material) return;
        object.material.clippingPlanes = planes;
        object.material.needsUpdate = true;
      }));
    };
    engine.applyClipping = applyClipping;

    const selectElement = (element) => {
      if (engine.selected && engine.selected.material && engine.selected.material.emissive) {
        engine.selected.material.emissive.setHex(0x000000);
        engine.selected.material.emissiveIntensity = 1;
      }
      engine.selected = element || null;
      if (element && element.material && element.material.emissive) {
        element.material.emissive.set(readBimSteel('#38BDF8'));
        element.material.emissiveIntensity = 0.45;
      }
      setSelected(element ? {
        name: element.name,
        type: element.type,
        globalId: element.globalId,
        storey: (engine.storeys.find((storey) => storey.id === element.storeyId) || {}).name || 'not in a storey',
        material: element.materialName,
        meshes: element.meshes.length,
        geometry: element.geometrySource,
        qty: element.qty,
        psets: element.psets
      } : null);
      if (engine.ghost) applyGhost();
    };
    engine.selectElement = selectElement;

    // A part built from a CAD drawing carries its kind, its level and its own quantities.
    const cadPartAt = (object) => {
      let node = object;
      while (node && node.userData.assemblyKind === undefined) node = node.parent;
      if (!node || node.userData.assemblyKind === undefined) return null;
      let storeyNode = node;
      while (storeyNode && storeyNode.userData.storeyIndex === undefined) storeyNode = storeyNode.parent;
      const box = new THREE.Box3().setFromObject(node);
      const size = box.getSize(new THREE.Vector3());
      const data = node.userData;
      return {
        object: node,
        kind: data.assemblyKind,
        name: CAD_KIND_LABEL[data.assemblyKind] || data.assemblyKind,
        storeyIndex: storeyNode ? Number(storeyNode.userData.storeyIndex) : null,
        concreteM3: data.concreteM3 || 0,
        steelKg: data.steelKg || 0,
        glassM2: data.glassM2 || 0,
        widthM: size.x,
        heightM: size.y,
        depthM: size.z
      };
    };

    const showCadPart = (part) => {
      engine.cadSelected = part ? part.object : null;
      if (engine.cadBox) {
        engine.cadBox.visible = Boolean(part);
        if (part) {
          engine.cadBox.box.setFromObject(part.object);
          engine.cadBox.updateMatrixWorld(true);
        }
      }
      setCadPart(part ? {
        name: part.name,
        kind: part.kind,
        storeyIndex: part.storeyIndex,
        concreteM3: part.concreteM3,
        steelKg: part.steelKg,
        glassM2: part.glassM2,
        widthM: part.widthM,
        heightM: part.heightM,
        depthM: part.depthM
      } : null);
    };
    engine.showCadPart = showCadPart;

    // One edit history for the drawing: every removed part is a step Undo takes back,
    // and Redo takes it out again. A new delete starts a fresh branch, as in any editor.
    if (!engine.cadRedo) engine.cadRedo = [];

    const putBack = (action) => {
      action.parent.add(action.object);
      const list = action.parent.children;
      const at = list.indexOf(action.object);
      if (at >= 0) list.splice(at, 1);
      list.splice(Math.max(0, Math.min(action.index, list.length)), 0, action.object);
      action.object.visible = true;
    };

    const takeOut = (action) => {
      const parent = action.object.parent;
      if (!parent) return false;
      action.parent = parent;
      action.index = parent.children.indexOf(action.object);
      parent.remove(action.object);
      return true;
    };

    // Deleting a part takes it out of this view only: the drawing file is untouched, so
    // the next Rebuild from drawing brings every member back.
    engine.deleteCadPart = () => {
      const object = engine.cadSelected;
      if (!object || !object.parent) return;
      const action = { object, parent: object.parent, index: object.parent.children.indexOf(object) };
      if (!takeOut(action)) return;
      engine.cadUndo.push(action);
      engine.cadRedo = [];
      engine.cadSelected = null;
      if (engine.cadBox) engine.cadBox.visible = false;
      setCadPart(null);
      setCadRemoved(engine.cadUndo.length);
      setCadRedo(0);
      const label = (CAD_KIND_LABEL[object.userData.assemblyKind] || 'part').toLowerCase();
      setStatus(`Removed 1 ${label} from the view. Undo brings it back. The drawing file is unchanged.`);
    };

    engine.undoCadDelete = () => {
      const last = engine.cadUndo.pop();
      if (!last) return;
      putBack(last);
      engine.cadRedo.push(last);
      setCadRemoved(engine.cadUndo.length);
      setCadRedo(engine.cadRedo.length);
      setStatus(`Undo: 1 part is back in the view. ${engine.cadUndo.length} still removed.`);
    };

    engine.redoCadDelete = () => {
      const last = engine.cadRedo.pop();
      if (!last) return;
      if (!takeOut(last)) {
        engine.cadRedo.push(last);
        return;
      }
      engine.cadUndo.push(last);
      if (engine.cadSelected === last.object) {
        engine.cadSelected = null;
        if (engine.cadBox) engine.cadBox.visible = false;
        setCadPart(null);
      }
      setCadRemoved(engine.cadUndo.length);
      setCadRedo(engine.cadRedo.length);
      setStatus(`Redo: 1 part removed again. ${engine.cadUndo.length} removed in all.`);
    };

    const pick = (event) => {
      const rect = renderer.domElement.getBoundingClientRect();
      engine.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      engine.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
      engine.raycaster.setFromCamera(engine.pointer, camera);
      return engine.raycaster.intersectObjects(modelRoot.children, true).find((hit) => hit.object.visible);
    };

    const labelSprite = (label) => {
      const canvas = document.createElement('canvas');
      canvas.width = 256;
      canvas.height = 64;
      const context = canvas.getContext('2d');
      context.fillStyle = 'rgba(0,78,137,.94)';
      context.beginPath();
      context.roundRect(0, 0, 256, 64, 12);
      context.fill();
      context.fillStyle = '#fff';
      context.font = 'bold 30px system-ui, sans-serif';
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      context.fillText(label, 128, 34);
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthTest: false, sizeAttenuation: false }));
      sprite.scale.set(0.16, 0.04, 1);
      return sprite;
    };

    const addMeasurePoint = (hit) => {
      if (!hit) return;
      const point = hit.point.clone();
      engine.measurePoints.push(point);
      const size = Math.max(0.025 * (engine.bbox ? engine.bbox.getSize(new THREE.Vector3()).length() / 10 : 1), 0.02);
      const dot = new THREE.Mesh(
        new THREE.SphereGeometry(size, 12, 12),
        new THREE.MeshBasicMaterial({ color: 0x0063a3, depthTest: false })
      );
      dot.renderOrder = 10;
      dot.position.copy(point);
      measureGroup.add(dot);

      if (engine.measurePoints.length === 2) {
        const [a, b] = engine.measurePoints;
        const distance = a.distanceTo(b) * engine.unitScale;
        const line = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints([a, b]),
          new THREE.LineBasicMaterial({ color: 0x0063a3, depthTest: false })
        );
        line.renderOrder = 10;
        measureGroup.add(line);
        const sprite = labelSprite(`${distance.toFixed(3)} m`);
        sprite.position.copy(a.clone().lerp(b, 0.5));
        measureGroup.add(sprite);
        engine.measureCount += 1;
        setMeasures((list) => [...list, { id: engine.measureCount, text: `${distance.toFixed(3)} m` }]);
        engine.measurePoints.length = 0;
      }
      setStatus(engine.measurePoints.length === 0 ? 'Measure: pick the first point' : 'Measure: pick the second point');
    };
    engine.addMeasurePoint = addMeasurePoint;

    renderer.domElement.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      const hit = pick(event);

      // Report the place the pointer touched: the element's own face when the click landed on the
      // model, the ground plane otherwise. Without a survey anchor or a footprint there is no real
      // place behind the metres, so only the offset is shown rather than an invented coordinate.
      const point = groundPointFromEvent(event, { camera, renderer, raycaster: engine.raycaster, hit });
      if (point) {
        const { eastM, northM } = stagePointToMetres(point);
        const origin = sitePointRef.current;
        const latLng = origin ? latLngFromStageMetres(origin, eastM, northM) : null;
        const span = engine.lastBox ? engine.lastBox.getSize(new THREE.Vector3()).length() : 20;
        placeGroundMarker(engine.pickMarker, point, Math.max(span / 40, 0.12));
        setGroundPick({ ...(latLng || {}), eastM, northM });
        setCopiedGround(false);
      }

      if (engine.mode === 'measure') { addMeasurePoint(hit); return; }
      if (!hit) { selectElement(null); showCadPart(null); return; }
      const element = engine.elementById.get(hit.object.userData.expressID) || null;
      if (element) { showCadPart(null); selectElement(element); return; }
      // A part built from the drawing has no IFC identity: it is picked as a structural member.
      selectElement(null);
      showCadPart(cadPartAt(hit.object));
    });

    const animate = () => {
      controls.update();
      renderer.render(scene, camera);
    };
    renderer.setAnimationLoop(animate);

    engine.dispose = () => {
      if (engine.themeObserver) engine.themeObserver.disconnect();
      renderer.setAnimationLoop(null);
      disposeGroundMarker(pickMarker);
      observer.disconnect();
      controls.dispose();
      stage.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === host) host.removeChild(renderer.domElement);
      if (engine.api && engine.modelID != null) {
        try { engine.api.CloseModel(engine.modelID); } catch (e) { /* already closed */ }
      }
    };

    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  // --------------------------------------------------------------- loading ---
  // Stop a pending project-model download. The load number below also makes the
  // loaders ignore anything that was already being read.
  const stopProjectDownload = () => {
    const controller = autoLoadAbortRef.current;
    if (!controller) return;
    autoLoadAbortRef.current = null;
    controller.abort();
  };

  const startLoad = () => {
    stopProjectDownload();
    loadTokenRef.current += 1;
    return loadTokenRef.current;
  };

  const resetEngine = () => {
    const engine = engineRef.current;
    if (!engine) return null;
    if (engine.api && engine.modelID != null) {
      try { engine.api.CloseModel(engine.modelID); } catch (e) { /* already closed */ }
      engine.modelID = null;
      engine.api = null;
    }
    engine.elements = [];
    engine.elementById.clear();
    engine.storeys = [];
    engine.visibleStoreys.clear();
    engine.visibleTypes.clear();
    engine.selected = null;
    engine.bbox = null;
    engine.meshes = [];
    engine.assemblyGroups.forEach((group) => disposeAssemblies(group));
    engine.assemblyGroups = [];
    if (engine.cadBuilding) { disposeCadBuilding(engine.cadBuilding); engine.cadBuilding = null; }
    setCad(null);
    engine.assemblyCount = 0;
    engine.assembliesOn = true;
    setAssembliesOn(true);
    engine.inspectMode = 'solid';
    setInspect('solid');
    engine.modelRoot.clear();
    engine.measureGroup.clear();
    engine.measurePoints = [];
    engine.measureCount = 0;
    setSelected(null);
    setCadPart(null);
    setCadRemoved(0);
    engine.cadSelected = null;
    engine.cadUndo = [];
    engine.cadRedo = [];
    setCadRedo(0);
    if (engine.cadBox) engine.cadBox.visible = false;
    setMeasures([]);
    setStoreys([]);
    setTypes([]);
    setTakeoff([]);
    setSendResult('');
    return engine;
  };

  const finishModel = (engine, info) => {
    setSummary(info);
    setStoreys(engine.storeys.map((storey) => ({
      id: storey.id,
      name: storey.name,
      visible: engine.visibleStoreys.has(storey.id),
      count: engine.elements.filter((element) => element.storeyId === storey.id).length
    })));
    const typeCounts = new Map();
    engine.elements.forEach((element) => typeCounts.set(element.type, (typeCounts.get(element.type) || 0) + 1));
    setTypes([...typeCounts.entries()].map(([type, count]) => ({ type, count, visible: true })).sort((a, b) => b.count - a.count));
    setTakeoff(buildTakeoff(engine));
  };

  const buildTakeoff = (engine) => {
    const byKey = new Map();
    engine.elements.forEach((element) => {
      if (!element.hasGeometry) return;
      // An element drawn as an assembly is counted there, not twice.
      if (element.assembly) return;
      const storey = engine.storeys.find((item) => item.id === element.storeyId);
      const material = element.materialName || element.type;
      let unit = 'no.';
      let quantity = 1;
      let source = 'count';
      if (element.qty.volume) { unit = 'm3'; quantity = element.qty.volume; source = 'qto'; }
      else if (element.qty.area) { unit = 'm2'; quantity = element.qty.area; source = 'qto'; }
      else if (element.qty.length) { unit = 'm'; quantity = element.qty.length; source = 'qto'; }
      else if (element.qty.weight) { unit = 'kg'; quantity = element.qty.weight; source = 'qto'; }
      else if (element.qty.estimatedVolume) { unit = 'm3'; quantity = element.qty.estimatedVolume; source = 'estimate'; }
      const phase = storey ? storey.name : 'Unassigned';
      const key = `${element.type}|${material}|${unit}|${phase}`;
      if (!byKey.has(key)) {
        const shortType = element.type.replace(/^Ifc/, '');
        byKey.set(key, {
          component: material && material !== element.type ? `${shortType} — ${element.type && element.materialName ? element.materialName : material}` : shortType,
          material,
          unit,
          phase,
          quantity: 0,
          count: 0,
          source
        });
      }
      const row = byKey.get(key);
      row.quantity += quantity;
      row.count += 1;
      if (source === 'estimate' || source === 'count') row.source = source;
    });
    // What the real assemblies were drawn from: the concrete of each pad, column, beam
    // and slab, and the bars and profiles inside them. These are the numbers a
    // quantity surveyor prices, so they go into the register instead of a count.
    const addAssemblyRow = (component, material, unit, quantity, phase) => {
      if (!(quantity > 0.0001)) return;
      const key = `${component}|${material}|${unit}|${phase}`;
      if (!byKey.has(key)) {
        byKey.set(key, { component, material, unit, phase, quantity: 0, count: 0, source: 'assembly' });
      }
      const row = byKey.get(key);
      row.quantity += quantity;
      row.count += 1;
    };
    engine.elements.forEach((element) => {
      if (!element.assembly) return;
      const storey = engine.storeys.find((item) => item.id === element.storeyId);
      const phase = storey ? storey.name : 'Unassigned';
      const shortType = element.type.replace(/^Ifc/, '');
      const data = element.assembly.userData;
      addAssemblyRow(`${shortType} — concrete`, 'Concrete C25/30', 'm3', data.concreteM3 || 0, phase);
      addAssemblyRow(`${shortType} — reinforcement`, 'Steel B500B', 'kg', data.steelKg || 0, phase);
      addAssemblyRow(`${shortType} — glazing`, 'Double glazed unit', 'm2', data.glassM2 || 0, phase);
    });

    return [...byKey.values()]
      .map((row) => ({ ...row, quantity: round(row.quantity) }))
      .sort((a, b) => a.phase.localeCompare(b.phase) || a.component.localeCompare(b.component));
  };

  const loadIfc = async (arrayBuffer, fileName) => {
    const engine = engineRef.current;
    if (!engine) return;
    const loadId = loadTokenRef.current;
    const stale = () => loadTokenRef.current !== loadId;
    setBusy(true);
    setError('');
    setWarning('');
    setStatus('Reading IFC…');
    try {
      const { IfcAPI } = await import('web-ifc');
      // The user switched project or picked another file while the module loaded.
      if (stale()) return;
      const api = new IfcAPI();
      // Absolute: the wasm lives in public/ at the site root, and web-ifc otherwise
      // resolves it relative to this JS chunk (/static/js/…).
      api.SetWasmPath(WASM_PATH, true);
      await api.Init();
      if (stale()) return;
      engine.api = api;
      engine.unitScale = 1;

      const modelID = api.OpenModel(new Uint8Array(arrayBuffer), { COORDINATE_TO_ORIGIN: true });
      engine.modelID = modelID;

      const header = new TextDecoder('utf-8').decode(new Uint8Array(arrayBuffer).slice(0, 8192));
      const schema = (header.match(/FILE_SCHEMA\s*\(\s*\(\s*'([^']+)'/) || [])[1] || 'IFC';

      // IFC classes are identified by their numeric type code, never by the JS class
      // name. A production build minifies class names (IfcWall became "F7"), which
      // silently emptied this whole index when it relied on constructor.name — the
      // storeys, property sets and materials all disappeared with it.
      const code = (schemaName) => api.GetTypeCodeFromName(schemaName);
      const CODES = {
        storey: code('IFCBUILDINGSTOREY'),
        containment: code('IFCRELCONTAINEDINSPATIALSTRUCTURE'),
        defines: code('IFCRELDEFINESBYPROPERTIES'),
        associatesMaterial: code('IFCRELASSOCIATESMATERIAL'),
        material: code('IFCMATERIAL'),
        siUnit: code('IFCSIUNIT'),
        opening: code('IFCOPENINGELEMENT'),
        space: code('IFCSPACE')
      };

      const allIds = api.GetAllLines(modelID);
      const lines = new Map();
      const typeById = new Map();
      const byCode = new Map();
      for (let i = 0; i < allIds.size(); i++) {
        const id = allIds.get(i);
        const line = api.GetLine(modelID, id);
        if (!line) continue;
        const typeCode = api.GetLineType(modelID, id);
        lines.set(id, line);
        typeById.set(id, typeCode);
        if (!byCode.has(typeCode)) byCode.set(typeCode, []);
        byCode.get(typeCode).push(id);
      }
      const typeName = (id) => {
        const typeCode = typeById.get(id);
        if (typeCode === undefined) return 'Unknown';
        return api.GetNameFromTypeCode(typeCode) || 'Unknown';
      };

      (byCode.get(CODES.siUnit) || []).forEach((id) => {
        const unit = lines.get(id);
        if (textOf(unit.UnitType).toUpperCase() !== 'LENGTHUNIT') return;
        const prefix = textOf(unit.Prefix).toUpperCase();
        engine.unitScale = prefix === 'MILLI' ? 0.001 : prefix === 'CENTI' ? 0.01 : 1;
      });

      engine.storeys = (byCode.get(CODES.storey) || []).map((id) => {
        const line = lines.get(id);
        return { id, name: textOf(line.Name) || `Storey #${id}`, elevation: Number(unwrap(line.Elevation)) || 0 };
      }).sort((a, b) => a.elevation - b.elevation);

      const storeyOf = new Map();
      (byCode.get(CODES.containment) || []).forEach((id) => {
        const rel = lines.get(id);
        const parent = refId(rel.RelatingStructure);
        asArray(rel.RelatedElements).forEach((ref) => {
          const child = refId(ref);
          if (child) storeyOf.set(child, parent);
        });
      });

      const psetsByElement = new Map();
      (byCode.get(CODES.defines) || []).forEach((id) => {
        const rel = lines.get(id);
        const defId = refId(rel.RelatingPropertyDefinition);
        const pset = defId ? lines.get(defId) : null;
        if (!pset) return;
        const psetName = textOf(pset.Name) || 'Property set';
        const properties = {};
        asArray(pset.HasProperties).forEach((propRef) => {
          const prop = lines.get(refId(propRef));
          if (!prop) return;
          const key = textOf(prop.Name);
          if (key) properties[key] = textOf(prop.NominalValue) || textOf(prop.Description);
        });
        asArray(rel.RelatedObjects).forEach((objRef) => {
          const elementId = refId(objRef);
          if (!elementId) return;
          if (!psetsByElement.has(elementId)) psetsByElement.set(elementId, []);
          psetsByElement.get(elementId).push({ name: psetName, properties });
        });
      });

      const materialByElement = new Map();
      (byCode.get(CODES.associatesMaterial) || []).forEach((id) => {
        const rel = lines.get(id);
        const materialId = refId(rel.RelatingMaterial);
        const material = materialId ? lines.get(materialId) : null;
        let name = '';
        if (material) {
          if (typeById.get(materialId) === CODES.material) name = textOf(material.Name);
          else if (material.ForLayerSet) {
            const layerSet = lines.get(refId(material.ForLayerSet));
            const firstLayer = layerSet ? asArray(layerSet.MaterialLayers)[0] : null;
            const layer = firstLayer ? lines.get(refId(firstLayer)) : null;
            const base = layer ? lines.get(refId(layer.Material)) : null;
            name = base ? textOf(base.Name) : '';
          } else if (material.Materials) {
            const first = lines.get(refId(asArray(material.Materials)[0]));
            name = first ? textOf(first.Name) : '';
          }
        }
        if (!name) return;
        asArray(rel.RelatedObjects).forEach((objRef) => {
          const elementId = refId(objRef);
          if (elementId) materialByElement.set(elementId, name);
        });
      });

      const elementMeshes = new Map();
      api.StreamAllMeshes(modelID, (flatMesh) => {
        const expressID = flatMesh.expressID;
        const line = lines.get(expressID);
        if (!line) return;
        const typeCode = typeById.get(expressID);
        if (typeCode === CODES.opening || typeCode === CODES.space) return;
        const type = typeName(expressID);

        let material = elementMeshes.has(expressID) ? elementMeshes.get(expressID).material : null;
        if (!material) {
          material = new THREE.MeshStandardMaterial({ color: colourForType(type), roughness: 0.62, metalness: 0.04 });
          elementMeshes.set(expressID, { material, meshes: [] });
        }
        const record = elementMeshes.get(expressID);

        for (let i = 0; i < flatMesh.geometries.size(); i++) {
          const placed = flatMesh.geometries.get(i);
          // Shared with the map layer (src/bim/ifcGeometry.js): same triangles, either screen.
          const mesh = new THREE.Mesh(geometryFromPlacedGeometry(api, modelID, placed), material);
          mesh.userData.expressID = expressID;
          mesh.userData.type = type;
          engine.modelRoot.add(mesh);
          engine.meshes.push(mesh);
          record.meshes.push(mesh);
        }
      });

      engine.elements = [...elementMeshes.entries()].map(([expressID, record]) => {
        const line = lines.get(expressID);
        const type = typeName(expressID);
        const psets = psetsByElement.get(expressID) || [];
        return {
          expressID,
          type,
          name: textOf(line.Name) || textOf(line.ObjectType) || `${type} #${expressID}`,
          globalId: textOf(line.GlobalId),
          hasGeometry: record.meshes.length > 0,
          storeyId: storeyOf.get(expressID) || null,
          meshes: record.meshes,
          material: record.material,
          psets,
          qty: quantitiesFromPsets(psets),
          materialName: materialByElement.get(expressID) || '',
          geometrySource: 'ifc'
        };
      });
      engine.elements.forEach((element) => engine.elementById.set(element.expressID, element));

      engine.modelRoot.updateMatrixWorld(true);
      const bounds = new THREE.Box3();
      engine.elements.forEach((element) => {
        const box = new THREE.Box3();
        element.meshes.forEach((mesh) => box.expandByObject(mesh));
        element.bbox = box;
        if (!element.qty.volume && !element.qty.area) {
          const size = box.getSize(new THREE.Vector3());
          element.qty.estimatedVolume = size.x * size.y * size.z;
        }
        bounds.union(box);
      });

      // Real structure in place of plain imported faces, before the model is centred
      // so the assemblies move with it and keep the file's own coordinates.
      buildElementAssemblies(engine);

      // Centre on the origin and rest on the ground plane.
      const centre = bounds.getCenter(new THREE.Vector3());
      engine.modelRoot.position.set(-centre.x, -bounds.min.y, -centre.z);
      engine.modelRoot.updateMatrixWorld(true);
      const centred = new THREE.Box3().setFromObject(engine.modelRoot);
      engine.bbox = centred;

      engine.storeys.forEach((storey) => {
        const box = new THREE.Box3();
        engine.elements.filter((element) => element.storeyId === storey.id).forEach((element) => { if (element.bbox) box.union(element.bbox); });
        storey.bbox = box;
      });

      engine.visibleStoreys = new Set(engine.storeys.map((storey) => storey.id));
      engine.visibleTypes = new Set(engine.elements.map((element) => element.type));
      engine.applyVisibility();
      engine.applyClipping();

      // Frame only what is actually rendered. IFC files often carry reference
      // geometry (site extents, geo-reference markers, gross-volume zones) that is
      // hidden by the storey filter; including it in the framing box made a small
      // building appear as a speck in a very large empty scene.
      const visibleBounds = new THREE.Box3();
      engine.meshes.forEach((mesh) => { if (mesh.visible) visibleBounds.expandByObject(mesh); });
      engine.bbox = visibleBounds.isEmpty() ? centred : visibleBounds;
      engine.frameBox(engine.bbox);

      const size = centred.getSize(new THREE.Vector3());
      finishModel(engine, {
        fileName,
        schema,
        kilobytes: Math.round(arrayBuffer.byteLength / 1024),
        elements: engine.elements.length,
        meshes: engine.meshes.length,
        storeys: engine.storeys.length,
        unit: engine.unitScale === 1 ? 'metre' : engine.unitScale === 0.001 ? 'millimetre' : 'centimetre',
        size: `${(size.x * engine.unitScale).toFixed(1)} × ${(size.y * engine.unitScale).toFixed(1)} × ${(size.z * engine.unitScale).toFixed(1)} m`,
        source: 'ifc',
        assemblies: engine.assemblyCount,
        assembliesLimited: engine.assemblyLimited,
        nonStructural: engine.elements.length - engine.assemblyCount
      });
      engine.applyVisibility();
      setStatus(`${engine.meshes.length} meshes · ${engine.elements.length} elements · ${engine.storeys.length} storeys`);
    } catch (loadError) {
      if (stale()) return;
      setError(`Could not read ${fileName}: ${loadError.message}`);
      setStatus('Load failed');
    } finally {
      if (!stale()) setBusy(false);
    }
  };

  const loadGltf = async (arrayBuffer, fileName) => {
    const engine = engineRef.current;
    if (!engine) return;
    const loadId = loadTokenRef.current;
    const stale = () => loadTokenRef.current !== loadId;
    setBusy(true);
    setError('');
    setWarning('');
    setStatus('Reading glTF…');
    try {
      // Draco and Meshopt decompression are attached by the shared loader, so a
      // compressed GLB from Blender, Sketchfab or 3D Warehouse opens here too.
      const gltf = await parseGltfBuffer(arrayBuffer, fileName);
      if (stale()) return;
      const root = gltf.scene;
      engine.modelRoot.add(root);
      engine.modelRoot.position.set(0, 0, 0);
      engine.modelRoot.updateMatrixWorld(true);

      const meshes = [];
      root.traverse((child) => {
        if (!child.isMesh) return;
        child.userData.type = child.name || 'Mesh';
        // A glTF exported from CAD keeps its layer names on the meshes, so the same
        // COLS / BEAM / SLAB / WALL / STEEL mapping still says what each part is.
        child.userData.assemblyKind = assemblyKindForLayer(child.name);
        meshes.push(child);
      });
      engine.meshes = meshes;

      const box = new THREE.Box3().setFromObject(root);
      const centre = box.getCenter(new THREE.Vector3());
      root.position.set(-centre.x, -box.min.y, -centre.z);
      root.updateMatrixWorld(true);
      const centred = new THREE.Box3().setFromObject(root);

      engine.elements = meshes.map((mesh, index) => ({
        expressID: index,
        type: mesh.name || 'glTF mesh',
        name: mesh.name || `Mesh ${index + 1}`,
        globalId: mesh.uuid.slice(0, 8),
        hasGeometry: true,
        storeyId: null,
        meshes: [mesh],
        material: mesh.material,
        psets: [],
        qty: { volume: null, area: null, length: null, weight: null, source: null },
        materialName: '',
        bbox: new THREE.Box3().setFromObject(mesh),
        geometrySource: 'gltf'
      }));
      engine.bbox = centred;
      engine.frameBox(centred);

      const size = centred.getSize(new THREE.Vector3());
      finishModel(engine, {
        fileName,
        schema: /\.gltf$/i.test(fileName) ? 'glTF' : 'GLB',
        kilobytes: Math.round(arrayBuffer.byteLength / 1024),
        elements: meshes.length,
        meshes: meshes.length,
        storeys: 0,
        unit: 'metre',
        size: `${size.x.toFixed(1)} × ${size.y.toFixed(1)} × ${size.z.toFixed(1)} m`,
        source: 'gltf'
      });
      setTakeoff([]);
      // A model whose textures failed is not a failed model: it opens, grey. Say why.
      setWarning((await gltfTextureWarning(gltf, fileName)) || '');
      if (stale()) return;
      setStatus(`${meshes.length} meshes · glTF (no BIM metadata)`);
    } catch (loadError) {
      if (stale()) return;
      setError(`Could not read ${fileName}: ${loadError.message}`);
      setStatus('Load failed');
    } finally {
      if (!stale()) setBusy(false);
    }
  };

  /**
   * Read a DXF or DWG floor plan as structure and build it in 3D.
   *
   * The drawing is parsed on the server; the columns, beams, slabs, walls, steel,
   * footings and glazing come back grouped by CAD layer with sizes in metres, and
   * the same layers become pad footings, bar cages, RC members, steel sections,
   * ribbed slabs and block or glass walls, repeated on every storey.
   */
  const openCadFile = async (file, levels = storeyCount) => {
    if (!file) return;
    const loadId = startLoad();
    autoLoadedProjectRef.current = null;
    const engine = engineRef.current;
    if (!engine) return;
    const stale = () => loadTokenRef.current !== loadId;
    setBusy(true);
    setError('');
    // Say it the moment a DWG is picked, not after a failed upload.
    setWarning(isDwgFile(file) ? DWG_NOTICE : '');
    setStatus('Reading the drawing…');
    try {
      const read = await readCadStructure(file, { token });
      if (stale()) return;
      const storeys = Math.max(1, Math.min(Number(levels) || 1, 40));
      if (!resetEngine()) return;
      const built = buildCadBuilding(read, { storeyCount: storeys, heightM: 3.2 });
      if (built.storeys.length === 0) {
        throw new Error('The drawing gave no structural members to build.');
      }
      engine.cadBuilding = built;
      engine.modelRoot.add(built.group);
      engine.modelRoot.updateMatrixWorld(true);
      engine.assemblyGroups = built.storeys.map((storey) => storey.group);
      const box = new THREE.Box3().setFromObject(built.group);
      engine.bbox = box;
      engine.frameBox(box);

      setCad(read);
      setCadFile(file);
      setSummary({
        fileName: file.name,
        schema: read.format === 'dwg' ? 'DWG → DXF' : 'DXF',
        kilobytes: Math.round(file.size / 1024),
        elements: read.counts.total,
        meshes: built.storeys.reduce((total, storey) => total + storey.assemblies.length, 0),
        storeys,
        unit: read.detectedUnit,
        size: `${read.widths.xM} × ${read.widths.yM} m plan`,
        source: 'cad',
        assemblies: built.storeys.reduce((total, storey) => total + storey.assemblies.length, 0),
        assembliesLimited: false,
        cadLayers: read.layers.length
      });
      setTakeoff(built.rows.map((row) => ({ ...row, source: 'cad' })));
      setStoreys([]);
      setTypes([]);
      setWarning([...(read.warnings || []), ...(built.notes || [])].filter(Boolean).join(' '));
      setStatus(`Drawing: ${cadStructureLabel(read)} · ${storeys} ${storeys === 1 ? 'storey' : 'storeys'} · ${built.totals.concreteM3.toFixed(1)} m³ concrete · ${built.totals.steelKg.toFixed(0)} kg steel`);
    } catch (loadError) {
      if (stale()) return;
      setError(loadError.message);
      setStatus('The drawing could not be built');
    } finally {
      if (!stale()) setBusy(false);
    }
  };

  const openFile = (file) => {
    if (!file) return;
    // The extension decides, in any letter case. The browser's MIME type is not
    // used: a .glb often arrives as application/octet-stream or an empty "".
    const lower = String(file.name || '').toLowerCase();
    const isIfc = lower.endsWith('.ifc');
    const isGltf = isGltfFileName(lower);
    // A drawing picked through the IFC button is not a mistake worth an error: read it
    // as the floor plan it is, so the wrong button still opens the right reader.
    if (lower.endsWith('.dxf') || lower.endsWith('.dwg')) {
      openCadFile(file, storeyCount);
      return;
    }
    if (!isIfc && !isGltf) {
      setError('Unsupported file type. Open an IFC (.ifc), a binary glTF (.glb) or a glTF JSON (.gltf) file, or a DXF/DWG floor plan with Open DXF / DWG floor plan.');
      return;
    }
    // Refuse an oversized model before reading it, not after the tab has spent
    // a minute loading it into memory.
    if (isGltf && file.size > GLB_BROWSER_LIMIT_BYTES) {
      setError(tooLargeMessage(file.name, file.size));
      return;
    }
    const loadId = startLoad();
    autoLoadedProjectRef.current = null;
    setError('');
    setWarning('');
    if (!resetEngine()) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (loadTokenRef.current !== loadId) return;
      if (isIfc) loadIfc(reader.result, file.name);
      else loadGltf(reader.result, file.name);
    };
    reader.readAsArrayBuffer(file);
  };

  // Load the model already linked to the active project, copy the project's level count
  // into the storey field, and place the satellite ground. One twin request does all three.
  // Switching project or opening a file by hand stops a download that is still running.
  useEffect(() => {
    if (!activeId || !token) {
      stopProjectDownload();
      loadTokenRef.current += 1;
      setSitePoint(null);
      setBusy(false);
      return undefined;
    }

    // A model that came from the previous project is not this project's model.
    if (autoLoadedProjectRef.current != null && autoLoadedProjectRef.current !== activeId) {
      autoLoadedProjectRef.current = null;
      resetEngine();
      setSummary(null);
      setStatus('Open an IFC, GLB or glTF file to view the model');
    }

    const controller = new AbortController();
    autoLoadAbortRef.current = controller;
    const loadId = ++loadTokenRef.current;
    const authHeaders = { Authorization: `Bearer ${token}` };
    const current = () => loadTokenRef.current === loadId && !controller.signal.aborted;
    setSitePoint(null);
    setBusy(false);

    const loadProjectModel = async () => {
      try {
        const twinResponse = await fetch(`${API_URL}/api/projects/${activeId}/twin`, {
          headers: authHeaders,
          signal: controller.signal
        });
        if (!twinResponse.ok) {
          if (current()) setSitePoint(null);
          return;
        }
        const twin = await twinResponse.json();
        if (!current()) return;

        setSitePoint(sitePointFromTwin(twin));
        setStoreyCount(projectStoreyCount(twin));

        const model = twin.model;
        const kind = twinModelKind(model?.fileName);
        if (!model?.id || !kind) return;

        setBusy(true);
        setError('');
        setWarning('');
        setStatus(`Loading the project model ${model.fileName}…`);
        const response = await fetch(twinModelUrl(activeId, model.id), {
          headers: authHeaders,
          signal: controller.signal
        });
        if (!response.ok) {
          const detail = await response.json().catch(() => null);
          throw new Error((detail && detail.error) || `The project model could not be downloaded (HTTP ${response.status}).`);
        }
        // Refuse an oversized file before the body is read when the size is declared.
        const declaredSize = Number(response.headers?.get?.('content-length')) || 0;
        if (declaredSize > GLB_BROWSER_LIMIT_BYTES) {
          // Stop the body download too, not only the read into memory.
          if (response.body && typeof response.body.cancel === 'function') response.body.cancel().catch(() => {});
          throw new Error(tooLargeMessage(model.fileName, declaredSize));
        }
        const buffer = await response.arrayBuffer();
        if (!current()) return;
        if (buffer.byteLength === 0) throw new Error('The stored model file is empty.');
        if (buffer.byteLength > GLB_BROWSER_LIMIT_BYTES) {
          throw new Error(tooLargeMessage(model.fileName, buffer.byteLength));
        }
        if (!resetEngine()) { setBusy(false); return; }
        autoLoadedProjectRef.current = activeId;
        if (kind === 'ifc') await loadIfc(buffer, model.fileName);
        else await loadGltf(buffer, model.fileName);
      } catch (loadError) {
        if (!current() || (loadError && loadError.name === 'AbortError')) return;
        setBusy(false);
        setError(`Could not load the project model: ${loadError.message}`);
        setStatus('The project model could not be loaded');
      } finally {
        if (autoLoadAbortRef.current === controller) autoLoadAbortRef.current = null;
      }
    };

    loadProjectModel();
    return () => {
      controller.abort();
      if (autoLoadAbortRef.current === controller) autoLoadAbortRef.current = null;
      if (loadTokenRef.current === loadId) loadTokenRef.current += 1;
    };
    // The model is fixed for one project and token; functions below change on each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, token]);

  // ------------------------------------------------------------- actions -----
  const toggleStorey = (id) => {
    const engine = engineRef.current;
    if (!engine) return;
    if (engine.visibleStoreys.has(id)) engine.visibleStoreys.delete(id);
    else engine.visibleStoreys.add(id);
    engine.applyVisibility();
    setStoreys((list) => list.map((storey) => (storey.id === id ? { ...storey, visible: !storey.visible } : storey)));
  };

  const toggleType = (type) => {
    const engine = engineRef.current;
    if (!engine) return;
    if (engine.visibleTypes.has(type)) engine.visibleTypes.delete(type);
    else engine.visibleTypes.add(type);
    engine.applyVisibility();
    setTypes((list) => list.map((item) => (item.type === type ? { ...item, visible: !item.visible } : item)));
  };

  const isolateGround = () => {
    const engine = engineRef.current;
    if (!engine || engine.storeys.length === 0) return;
    const ground = engine.storeys[0];
    engine.visibleStoreys = new Set([ground.id]);
    engine.applyVisibility();
    setStoreys((list) => list.map((storey) => ({ ...storey, visible: storey.id === ground.id })));
    engine.frameBox(ground.bbox && !ground.bbox.isEmpty() ? ground.bbox : engine.bbox);
  };

  const showAll = () => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.visibleStoreys = new Set(engine.storeys.map((storey) => storey.id));
    engine.applyVisibility();
    setStoreys((list) => list.map((storey) => ({ ...storey, visible: true })));
    engine.frameBox(engine.bbox);
  };

  const setViewerMode = (next) => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.mode = next;
    setMode(next);
    engine.measurePoints = [];
    setStatus(next === 'measure' ? 'Measure: pick the first point' : 'Ready');
  };

  const setView = (direction) => {
    const engine = engineRef.current;
    if (!engine || !engine.bbox) return;
    engine.frameBox(engine.bbox, engine.viewDirections[direction]);
  };

  const applySection = (next) => {
    const engine = engineRef.current;
    setSection(next);
    if (!engine) return;
    engine.sectionOn = next.on;
    engine.sectionAxis = next.axis;
    if (engine.bbox) {
      const axis = next.axis;
      const low = engine.bbox.min[axis];
      const high = engine.bbox.max[axis];
      const position = low + (high - low) * (next.value / 100);
      engine.clipPlane.normal.set(axis === 'x' ? -1 : 0, axis === 'y' ? -1 : 0, axis === 'z' ? -1 : 0);
      engine.clipPlane.constant = position;
    }
    engine.applyClipping();
  };

  const toggleWireframe = () => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.wireframe = !engine.wireframe;
    setWireframe(engine.wireframe);
    engine.elements.forEach((element) => {
      if (element.material) { element.material.wireframe = engine.wireframe; element.material.needsUpdate = true; }
    });
  };

  const toggleGhost = () => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.ghost = !engine.ghost;
    setGhost(engine.ghost);
    engine.applyGhost();
  };

  const toggleAssemblies = () => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.assembliesOn = !engine.assembliesOn;
    setAssembliesOn(engine.assembliesOn);
    engine.applyVisibility();
  };

  // 'solid' → concrete and steel as built; 'xray' → see the bars through the
  // concrete; 'rebar' → the reinforcement alone.
  const setInspectMode = (mode) => {
    const engine = engineRef.current;
    setInspect(mode);
    if (!engine) return;
    engine.inspectMode = mode;
    applyInspectMode(engine.modelRoot, mode);
  };

  const toggleEdges = () => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.edges = !engine.edges;
    setEdges(engine.edges);
    if (engine.edges) {
      if (engine.meshes.length > 4000) { setError('Too many meshes for the edge overlay.'); setEdges(false); engine.edges = false; return; }
      engine.meshes.forEach((mesh) => {
        if (mesh.userData.edges) return;
        const lines = new THREE.LineSegments(
          new THREE.EdgesGeometry(mesh.geometry, 32),
          new THREE.LineBasicMaterial({ color: 0x1c2b3a, transparent: true, opacity: 0.35 })
        );
        mesh.add(lines);
        mesh.userData.edges = lines;
      });
    } else {
      engine.meshes.forEach((mesh) => {
        if (mesh.userData.edges) {
          mesh.remove(mesh.userData.edges);
          mesh.userData.edges.geometry.dispose();
          mesh.userData.edges = null;
        }
      });
    }
  };

  const clearMeasures = () => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.measureGroup.clear();
    engine.measurePoints = [];
    engine.measureCount = 0;
    setMeasures([]);
    if (engine.mode === 'measure') setStatus('Measure: pick the first point');
  };

  const toCsv = () => {
    const header = 'Component,Material Type,Quantity,Unit,Phase';
    const lines = takeoff.map((row) => [row.component, row.material, row.quantity, row.unit, row.phase]
      .map((cell) => {
        const value = String(cell);
        return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
      })
      .join(','));
    return [header, ...lines].join('\r\n');
  };

  const downloadCsv = () => {
    if (takeoff.length === 0) { setError('Open a model with quantities first.'); return; }
    const blob = new Blob([toCsv()], { type: 'text/csv' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `${(summary && summary.fileName ? summary.fileName : 'model').replace(/\.[^.]+$/, '')}-takeoff.csv`;
    link.click();
  };

  const takeoffProjectName = activeProject?.name
    || (projects.find(project => String(project.id) === String(projectIdInput)) || {}).name
    || '';

  const sendToApp = async () => {
    if (!projectIdInput) { setSendResult('Choose the active project in the top bar first.'); return; }
    if (!token) { setSendResult('You need to be signed in.'); return; }
    if (takeoff.length === 0) { setSendResult('Nothing to send.'); return; }
    setSending(true);
    setSendResult('');
    try {
      const form = new FormData();
      form.append('projectId', projectIdInput);
      form.append('file', new Blob([toCsv()], { type: 'text/csv' }), 'bim-takeoff.csv');
      const response = await fetch(`${API_URL}/api/bim/import`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form
      });
      const data = await response.json();
      const saved = data.parsed ? data.parsed.rowsFound : null;
      setSendResult(response.ok ? `Saved${saved != null ? ` ${saved}` : ''} take-off rows to ${takeoffProjectName || `project ${projectIdInput}`}.` : `Failed: ${data.error || response.status}`);
    } catch (sendError) {
      setSendResult(`Failed: ${sendError.message}`);
    } finally {
      setSending(false);
    }
  };

  // ------------------------------------------------------------------ UI -----
  return (
    <div className={`bim-viewer${maximized ? ' is-maximized' : ''}`} style={styles.shell}>
      <div className="bim-topbar" style={styles.topBar}>
        <label className="bim-open" style={{ ...styles.tab, display: 'inline-block' }}>
          Open IFC / GLB / glTF
          <input
            id="bim-file"
            type="file"
            accept=".ifc,.glb,.gltf"
            style={{ display: 'none' }}
            onChange={(event) => { openFile(event.target.files && event.target.files[0]); event.target.value = ''; }}
          />
        </label>
        <label className="bim-open-cad" style={{ ...styles.tab, display: 'inline-block' }}>
          {tr('Open DXF / DWG floor plan')}
          <input
            id="bim-cad-file"
            type="file"
            accept=".dxf,.dwg"
            style={{ display: 'none' }}
            onChange={(event) => {
              const file = event.target.files && event.target.files[0];
              event.target.value = '';
              openCadFile(file);
            }}
          />
        </label>
        <label style={{ fontSize: '11px', color: 'var(--text-secondary)', display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
          {tr('Storeys')}
          <input
            type="number"
            min="1"
            max="40"
            value={storeyCount}
            onChange={(event) => setStoreyCount(Math.max(1, Math.min(Number(event.target.value) || 1, 40)))}
            style={{ width: '52px', padding: '3px 5px', border: '1px solid var(--border-subtle)', borderRadius: '5px', fontFamily: 'inherit', fontSize: '11px', background: 'var(--surface-raised)', color: 'var(--text-primary)' }}
          />
        </label>
        {cad && (
          <button type="button" className="bim-tool" onClick={() => openCadFile(cadFile, storeyCount)}>
            {tr('Rebuild from drawing')}
          </button>
        )}
        {summary && (
          <span style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>
            {summary.fileName} · {summary.schema} · {summary.elements} elements
          </span>
        )}
        {cad && (
          <span style={{ fontSize: '11px', color: 'var(--text-secondary)' }} title={cad.unitsNote}>
            {cadStructureLabel(cad)} · {cad.detectedUnit}
          </span>
        )}
        <span style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>
          geometry: {summary
            ? (summary.source === 'ifc' ? 'imported from IFC' : summary.source === 'cad' ? 'built from the CAD layers' : 'imported from glTF')
            : 'nothing loaded'}
        </span>
        <div style={{ display: 'flex', gap: '6px', marginLeft: 'auto', alignItems: 'center', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="bim-tool"
            onClick={() => { if (!collapsed) setMaximized(false); setCollapsed(open => !open); }}
            title={tr(collapsed ? 'Expand the model view' : 'Minimize the model view')}
            aria-expanded={!collapsed}
          >
            {collapsed ? tr('Expand') : tr('Minimize')}
          </button>
          <button
            type="button"
            className={maximized ? 'bim-tool is-on' : 'bim-tool'}
            onClick={() => { setCollapsed(false); setMaximized(open => !open); }}
            title={tr(maximized ? 'Exit Full Screen' : 'Full Screen')}
            aria-pressed={maximized}
          >
            {maximized ? tr('Exit Full Screen') : tr('Full Screen')}
          </button>
        </div>
      </div>

      {error && <div style={styles.error}>{error}</div>}
      {warning && <div style={styles.warning}>{warning}</div>}

      <div className="bim-body" style={{ ...styles.body, ...(collapsed ? { display: 'none' } : {}) }}>
        <div className="bim-side" style={{ ...styles.drawer, ...styles.side, ...(leftOpen ? styles.drawerOpen : {}) }} aria-hidden={!leftOpen}>
          <button type="button" className="bim-sheet-close" onClick={() => setLeftOpen(false)} aria-label={tr('Close the levels and element filters')}>{tr('Close')}</button>
          <h4 style={styles.h4}>{tr("Levels")}</h4>
          {storeys.length === 0 ? (
            <p style={styles.hint}>{tr('Load an IFC model to see its storeys.')}</p>
          ) : (
            <>
              <div id="bim-levels">
                {storeys.map((storey) => (
                  <label key={storey.id} style={styles.row}>
                    <input type="checkbox" checked={storey.visible} onChange={() => toggleStorey(storey.id)} />
                    <span style={styles.name} title={storey.name}>{storey.name}</span>
                    <span style={styles.count}>{storey.count}</span>
                  </label>
                ))}
              </div>
              <div style={{ display: 'flex', gap: '6px', marginTop: '8px' }}>
                <button type="button" className="btn-small" style={styles.tool} onClick={showAll}>{tr('Show all')}</button>
                <button type="button" style={styles.tool} onClick={isolateGround}>{tr('Ground only')}</button>
              </div>
            </>
          )}

          <h4 style={{ ...styles.h4, marginTop: '16px' }}>{tr("Element types")}</h4>
          {types.length === 0 ? (
            <p style={styles.hint}>—</p>
          ) : (
            <div id="bim-types">
              {types.slice(0, 24).map((item) => (
                <label key={item.type} style={styles.row}>
                  <input type="checkbox" checked={item.visible} onChange={() => toggleType(item.type)} />
                  <span style={styles.name} title={item.type}>{item.type.replace(/^Ifc/, '')}</span>
                  <span style={styles.count}>{item.count}</span>
                </label>
              ))}
            </div>
          )}

          <h4 style={{ ...styles.h4, marginTop: '16px' }}>{tr("Section")}</h4>
          <div style={{ display: 'flex', gap: '5px', flexWrap: 'wrap' }}>
            {['x', 'y', 'z'].map((axis) => (
              <button
                key={axis}
                type="button"
                style={section.axis === axis ? styles.toolOn : styles.tool}
                onClick={() => applySection({ ...section, axis })}
              >
                {axis.toUpperCase()}
              </button>
            ))}
            <button
              type="button"
              id="bim-section-toggle"
              style={section.on ? styles.toolOn : styles.tool}
              onClick={() => applySection({ ...section, on: !section.on })}
            >
              {section.on ? 'On' : 'Off'}
            </button>
          </div>
          <input
            type="range"
            min="0"
            max="100"
            value={section.value}
            onChange={(event) => applySection({ ...section, value: Number(event.target.value) })}
            style={{ width: '100%', marginTop: '8px', accentColor: 'var(--copper)' }}
          />
          <p style={styles.hint}>{tr('A real clipping plane on every material — only geometry in front of it is drawn.')}</p>
        </div>

        <div className="bim-stage" style={styles.stage}>
          <div ref={hostRef} id="bim-canvas" style={styles.canvasHost} />
          <div className="bim-toolbar">
            <button type="button" className="bim-tool" onClick={() => setView('iso')}>{tr('Fit')}</button>
            <button type="button" className="bim-tool" onClick={() => setView('front')}>{tr('Front')}</button>
            <button type="button" className="bim-tool" onClick={() => setView('side')}>{tr('Side')}</button>
            <button type="button" className="bim-tool" onClick={() => setView('top')}>{tr('Top')}</button>
            <button type="button" className={mode === 'select' ? 'bim-tool is-on' : 'bim-tool'} onClick={() => setViewerMode('select')}>{tr('Select')}</button>
            <button type="button" className={mode === 'measure' ? 'bim-tool is-on' : 'bim-tool'} onClick={() => setViewerMode('measure')}>{tr('Measure')}</button>
            <button type="button" className="bim-tool" onClick={clearMeasures}>{tr('Clear')}</button>
            <button type="button" className={wireframe ? 'bim-tool is-on' : 'bim-tool'} onClick={toggleWireframe}>{tr('Wireframe')}</button>
            <button type="button" className={edges ? 'bim-tool is-on' : 'bim-tool'} onClick={toggleEdges}>{tr('Edges')}</button>
            <button type="button" className={ghost ? 'bim-tool is-on' : 'bim-tool'} onClick={toggleGhost}>{tr('Ghost')}</button>
            <button
              type="button"
              className={assembliesOn ? 'bim-tool is-on' : 'bim-tool'}
              onClick={toggleAssemblies}
              disabled={!summary || !summary.assemblies}
              title={summary && summary.assemblies ? tr('Real structural parts instead of imported faces.') : tr('Open an IFC with columns, beams, slabs or walls.')}
            >
              {tr('Assemblies')}
            </button>
            <button
              type="button"
              className={inspect === 'xray' ? 'bim-tool is-on' : 'bim-tool'}
              onClick={() => setInspectMode(inspect === 'xray' ? 'solid' : 'xray')}
              disabled={!summary || !summary.assemblies}
            >
              {tr('X-Ray concrete')}
            </button>
            <button
              type="button"
              className={inspect === 'rebar' ? 'bim-tool is-on' : 'bim-tool'}
              onClick={() => setInspectMode(inspect === 'rebar' ? 'solid' : 'rebar')}
              disabled={!summary || !summary.assemblies}
            >
              {tr('Inspect rebar')}
            </button>
          </div>
          <button
            type="button"
            className="bim-drawer-tab left"
            onClick={() => setLeftOpen(open => !open)}
            aria-pressed={leftOpen}
            aria-label={leftOpen ? 'Close the levels and element filters' : 'Open the levels and element filters'}
            title={tr("Levels, element types and section")}
          >
            Levels
          </button>
          <button
            type="button"
            className="bim-drawer-tab right"
            onClick={() => setRightOpen(open => !open)}
            aria-pressed={rightOpen}
            aria-label={rightOpen ? 'Close the model and properties panel' : 'Open the model and properties panel'}
            title={tr("Model, properties and take-off")}
          >
            Model
          </button>
          {groundPick && (
            <div style={styles.coordReadout} role="status">
              <span style={styles.coordLabel}>{tr('Touched point')}</span>
              <span style={styles.coordValue}>
                {formatLatLng(groundPick)
                  || `${round(groundPick.eastM)} m E · ${round(groundPick.northM)} m N`}
              </span>
              {formatLatLng(groundPick) && (
                <button type="button" style={styles.coordCopy} onClick={copyGroundPick}>
                  {copiedGround ? tr('Copied') : tr('Copy')}
                </button>
              )}
            </div>
          )}
          <div style={styles.status}>
            <span id="bim-status" style={busy ? styles.chipWarn : styles.chip}>{busy ? 'Working…' : status}</span>
            {selected && (
              <span style={styles.chip}>{selected.type.replace(/^Ifc/, '')}: {selected.name}</span>
            )}
            {cadPart && <span style={styles.chip}>{cadPart.name}</span>}
          </div>
        </div>

        <div className="bim-side-right" style={{ ...styles.drawer, ...styles.sideRight, ...(rightOpen ? styles.drawerOpen : {}) }} aria-hidden={!rightOpen}>
          <button type="button" className="bim-sheet-close" onClick={() => setRightOpen(false)} aria-label={tr('Close the model and properties panel')}>{tr('Close')}</button>
          <h4 style={styles.h4}>{tr("Model")}</h4>
          {!summary ? (
            <p style={styles.hint}>{tr('No model loaded.')}</p>
          ) : (
            <dl style={styles.kv}>
              <dt style={styles.dt}>{tr("File")}</dt><dd style={styles.dd}>{summary.fileName}</dd>
              <dt style={styles.dt}>{tr('Schema')}</dt><dd style={styles.dd}>{summary.schema}</dd>
              <dt style={styles.dt}>{tr('Size')}</dt><dd style={styles.dd}>{summary.kilobytes} KB</dd>
              <dt style={styles.dt}>{tr('Elements')}</dt><dd style={styles.dd}>{summary.elements}</dd>
              <dt style={styles.dt}>{tr('Meshes')}</dt><dd style={styles.dd}>{summary.meshes}</dd>
              <dt style={styles.dt}>{tr('Storeys')}</dt><dd style={styles.dd}>{summary.storeys}</dd>
              <dt style={styles.dt}>{tr('Unit')}</dt><dd style={styles.dd}>{summary.unit}</dd>
              <dt style={styles.dt}>{tr('Extent')}</dt><dd style={styles.dd}>{summary.size}</dd>
              {summary.assemblies > 0 && (
                <>
                  <dt style={styles.dt}>{tr('Assemblies')}</dt>
                  <dd style={styles.dd}>
                    {summary.assemblies} {tr('real structural parts')}
                  </dd>
                </>
              )}
            </dl>
          )}
          {summary && summary.assembliesLimited && (
            <p style={styles.hint}>
              {tr('The first 300 structural elements are drawn as real assemblies; the rest keep their imported shape.')}
            </p>
          )}

          {(cad || cadRemoved > 0 || cadRedo > 0) && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '14px', flexWrap: 'wrap' }}>
              <button
                type="button"
                style={{ ...styles.tool, opacity: cadRemoved === 0 ? 0.45 : 1 }}
                disabled={cadRemoved === 0}
                onClick={() => engineRef.current && engineRef.current.undoCadDelete()}
                title={tr('Ctrl+Z')}
              >
                {cadRemoved > 0 ? `${tr('Undo')} (${cadRemoved})` : tr('Undo')}
              </button>
              <button
                type="button"
                style={{ ...styles.tool, opacity: cadRedo === 0 ? 0.45 : 1 }}
                disabled={cadRedo === 0}
                onClick={() => engineRef.current && engineRef.current.redoCadDelete()}
                title={tr('Ctrl+Y')}
              >
                {cadRedo > 0 ? `${tr('Redo')} (${cadRedo})` : tr('Redo')}
              </button>
              <span style={styles.count}>
                {cadRemoved > 0 ? `${cadRemoved} ${tr('removed from the view')}` : tr('no part removed')}
              </span>
            </div>
          )}

          <h4 style={{ ...styles.h4, marginTop: '16px' }}>{tr("Properties")}</h4>
          <div id="bim-props">
            {cadPart && (
              <>
                <dl style={styles.kv}>
                  <dt style={styles.dt}>{tr('Part')}</dt><dd style={styles.dd}>{cadPart.name}</dd>
                  <dt style={styles.dt}>{tr('Level')}</dt><dd style={styles.dd}>{cadPart.storeyIndex == null ? '—' : cadPart.storeyIndex + 1}</dd>
                  <dt style={styles.dt}>{tr('Size')}</dt>
                  <dd style={styles.dd}>{cadPart.widthM.toFixed(2)} × {cadPart.depthM.toFixed(2)} × {cadPart.heightM.toFixed(2)} m</dd>
                  <dt style={styles.dt}>{tr('Concrete')}</dt><dd style={styles.dd}>{cadPart.concreteM3.toFixed(2)} m³</dd>
                  <dt style={styles.dt}>{tr('Steel')}</dt><dd style={styles.dd}>{cadPart.steelKg.toFixed(1)} kg</dd>
                  {cadPart.glassM2 > 0 && (
                    <><dt style={styles.dt}>{tr('Glazing')}</dt><dd style={styles.dd}>{cadPart.glassM2.toFixed(1)} m²</dd></>
                  )}
                </dl>
                <div style={{ display: 'flex', gap: '6px', marginTop: '8px', flexWrap: 'wrap' }}>
                  <button type="button" style={styles.tool} onClick={() => engineRef.current && engineRef.current.deleteCadPart()}>
                    {tr('Delete this part')}
                  </button>
                  <button type="button" style={styles.tool} disabled={cadRemoved === 0} onClick={() => engineRef.current && engineRef.current.undoCadDelete()}>
                    {tr('Undo delete')}
                  </button>
                </div>
                <p style={styles.hint}>
                  {tr('Delete removes this part from the view only. The drawing file and the take-off do not change. Rebuild from drawing brings every part back.')}
                </p>
              </>
            )}
            {!selected ? (
              cadPart ? null : <p style={styles.hint}>{tr('Click an element in the 3D view.')}</p>
            ) : (
              <>
                <dl style={styles.kv}>
                  <dt style={styles.dt}>{tr('Name')}</dt><dd style={styles.dd}>{selected.name}</dd>
                  <dt style={styles.dt}>{tr('IFC type')}</dt><dd style={styles.dd}>{selected.type}</dd>
                  <dt style={styles.dt}>GlobalId</dt><dd style={styles.dd}>{selected.globalId || '—'}</dd>
                  <dt style={styles.dt}>{tr('Storey')}</dt><dd style={styles.dd}>{selected.storey}</dd>
                  <dt style={styles.dt}>{tr('Material')}</dt><dd style={styles.dd}>{selected.material || '—'}</dd>
                  <dt style={styles.dt}>{tr('Meshes')}</dt><dd style={styles.dd}>{selected.meshes}</dd>
                  <dt style={styles.dt}>{tr('Geometry')}</dt><dd style={styles.dd}>{selected.geometry === 'ifc' ? tr('imported from IFC') : tr('imported from glTF')}</dd>
                </dl>
                {(selected.qty.volume || selected.qty.area || selected.qty.length || selected.qty.weight) && (
                  <table style={{ ...styles.table, marginTop: '8px' }}>
                    <tbody>
                      <tr><td style={styles.th} colSpan={2}>Quantities {selected.qty.source === 'qto' ? '(from Qto)' : ''}</td></tr>
                      {selected.qty.volume ? <tr><td style={styles.td}>{tr('Volume')}</td><td style={styles.td}>{selected.qty.volume.toFixed(2)} m³</td></tr> : null}
                      {selected.qty.area ? <tr><td style={styles.td}>{tr("Area")}</td><td style={styles.td}>{selected.qty.area.toFixed(2)} m²</td></tr> : null}
                      {selected.qty.length ? <tr><td style={styles.td}>{tr('Length')}</td><td style={styles.td}>{selected.qty.length.toFixed(2)} m</td></tr> : null}
                      {selected.qty.weight ? <tr><td style={styles.td}>{tr('Weight')}</td><td style={styles.td}>{selected.qty.weight.toFixed(1)} kg</td></tr> : null}
                    </tbody>
                  </table>
                )}
                {selected.psets.length === 0 ? (
                  <p style={styles.hint}>{tr('No property sets on this element.')}</p>
                ) : selected.psets.map((set) => (
                  <table key={set.name} style={{ ...styles.table, marginTop: '8px' }}>
                    <tbody>
                      <tr><td style={styles.th} colSpan={2}>{set.name}</td></tr>
                      {Object.entries(set.properties).slice(0, 12).map(([key, value]) => (
                        <tr key={key}><td style={styles.td}>{key}</td><td style={styles.td}>{value}</td></tr>
                      ))}
                    </tbody>
                  </table>
                ))}
              </>
            )}
          </div>

          <h4 style={{ ...styles.h4, marginTop: '16px' }}>{tr("Quantities → Quantity Survey")}</h4>
          <p style={styles.hint}>
            Read from the model's own <code>Qto_*</code> sets; anything measured from geometry is marked ≈.
            Nothing is invented.
          </p>
          {!projectIdInput && (
            <p style={{ ...styles.hint, margin: '6px 0 0', padding: '7px 9px', border: '1px solid var(--border-subtle)', borderRadius: '5px', background: 'var(--surface-card)', color: 'var(--text-secondary)' }}>
              No project is active, so this take-off cannot be sent anywhere yet. The chart and the
              CSV download still work — choose a project in the top bar to send quantities to it.
            </p>
          )}
          <div id="bim-qty">
            {takeoff.length === 0 ? (
              <p style={styles.hint}>{tr('Load an IFC model to build a take-off.')}</p>
            ) : (
              <table style={styles.table}>
                <colgroup><col style={{ width: '45%' }} /><col style={{ width: '23%' }} /><col style={{ width: '18%' }} /><col style={{ width: '14%' }} /></colgroup>
                <thead>
                  <tr><th style={styles.th}>{tr('Item')}</th><th style={styles.th}>{tr('Phase')}</th><th style={styles.th}>{tr('Qty')}</th><th style={styles.th}>{tr('Unit')}</th></tr>
                </thead>
                <tbody>
                  {takeoff.slice(0, 10).map((row) => (
                    <tr key={`${row.component}|${row.phase}|${row.unit}`}>
                      <td style={styles.td}>{row.component}</td>
                      <td style={styles.td}>{row.phase}</td>
                      <td style={styles.td}>{row.quantity.toFixed(2)}</td>
                      <td style={styles.td}>{row.unit}{row.source === 'estimate' ? ' ≈' : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {takeoff.length > 10 && <p style={styles.hint}>+ {takeoff.length - 10} more lines in the CSV.</p>}
          </div>
          <div style={{ display: 'flex', gap: '6px', marginTop: '8px', flexWrap: 'wrap' }}>
            <button type="button" style={styles.tool} onClick={downloadCsv}>{tr('Download take-off CSV')}</button>
            <button
              type="button"
              style={styles.tool}
              onClick={sendToApp}
              disabled={sending || !projectIdInput}
              title={projectIdInput ? 'Send these quantities to the active project' : 'Choose a project in the top bar first'}
            >
              {sending ? 'Sending…' : tr('Send to app')}
            </button>
          </div>
          <p style={{ ...styles.hint, marginTop: '6px' }}>
            {projectIdInput
              ? <>{tr('Quantities go to {name}, the active project in the top bar.').split('{name}').join(takeoffProjectName || `project ${projectIdInput}`)}</>
              : 'Choose the active project in the top bar to send quantities to it.'}
          </p>
          {sendResult && <p style={styles.hint}>{sendResult}</p>}

          <h4 style={{ ...styles.h4, marginTop: '16px' }}>{tr("Measurements")}</h4>
          {measures.length === 0 ? (
            <p style={styles.hint}>{tr('None yet. Use Measure, then click two points.')}</p>
          ) : (
            measures.map((measure) => (
              <div key={measure.id} style={styles.measure}><span>{measure.id}. {measure.text}</span><span style={styles.hint}>{tr('point to point')}</span></div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
