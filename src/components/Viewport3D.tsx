import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { engine } from '../engineInstance';
import { buildDrawingGroup, disposeObject, type PavementLegendItem } from '../render/build3d';
import { pickIn3D } from '../render/pick3d';
import { formatLength, formatNumber } from '../engine/core/units';

interface MeasurePoint3D {
  x: number;
  y: number;
  z: number;
  label: string;
}

interface MeasureApi {
  clear: () => void;
}

/**
 * 3D viewport: orbit, pan, zoom of the active drawing on the ground plane.
 * Click picks entities and surfaces; Measure mode places two points and shows the distance.
 */
export function Viewport3D() {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [showSolid, setShowSolid] = useState(true);
  const [showWire, setShowWire] = useState(true);
  const [showTerrain, setShowTerrain] = useState(true);
  const [pavementLegend, setPavementLegend] = useState<PavementLegendItem[]>([]);
  const [hiddenLayers, setHiddenLayers] = useState<Set<string>>(new Set());
  const hiddenLayersRef = useRef(hiddenLayers);
  const applyHidden = (next: Set<string>) => {
    hiddenLayersRef.current = next;
    setHiddenLayers(next);
  };

  const toggleLayer = (key: string) => {
    const next = new Set(hiddenLayersRef.current);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    applyHidden(next);
    engine.doc?.setPavementHiddenLayers(Array.from(next));
  };
  const showSolidRef = useRef(showSolid);
  const showWireRef = useRef(showWire);
  const showTerrainRef = useRef(showTerrain);
  useEffect(() => { showSolidRef.current = showSolid; }, [showSolid]);
  useEffect(() => { showWireRef.current = showWire; }, [showWire]);
  useEffect(() => { showTerrainRef.current = showTerrain; }, [showTerrain]);

  const [measureOn, setMeasureOn] = useState(false);
  const measureOnRef = useRef(false);
  useEffect(() => { measureOnRef.current = measureOn; }, [measureOn]);
  const [measurePoints, setMeasurePoints] = useState<MeasurePoint3D[]>([]);
  const measureApiRef = useRef<MeasureApi | null>(null);

  const clearMeasure = () => {
    measureApiRef.current?.clear();
  };

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const canvas = document.createElement('canvas');
    canvas.className = 'viewport-canvas';
    wrap.appendChild(canvas);

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    } catch (err) {
      wrap.textContent = 'WebGL is not available on this device, so the 3D view cannot start.';
      return () => {
        wrap.textContent = '';
      };
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#04191b');

    const camera = new THREE.PerspectiveCamera(50, 1, 0.05, 1e7);
    camera.position.set(30, 40, 50);

    const controls = new OrbitControls(camera, canvas);
    controls.enableDamping = true;
    controls.dampingFactor = 0.12;
    controls.screenSpacePanning = true;

    scene.add(new THREE.AmbientLight('#ffffff', 0.9));
    const dir = new THREE.DirectionalLight('#ffffff', 1.1);
    dir.position.set(30, 60, 20);
    scene.add(dir);
    void dir;

    const grid = new THREE.GridHelper(100, 20, '#1c6b72', '#114348');
    scene.add(grid);
    let axes: THREE.AxesHelper | null = null;
    let model: THREE.Group | null = null;
    let needsRebuild = true;
    let raf = 0;
    let disposed = false;
    let debounce: number | undefined;
    let lastFitKey = '';
    const center = { cx: 0, cy: 0 };

    // Measure markers live outside the model so they stay while the model rebuilds.
    const measureGroup = new THREE.Group();
    measureGroup.name = 'Measure3D';
    scene.add(measureGroup);
    let measurePts: MeasurePoint3D[] = [];
    let measureScene: { x: number; y: number; z: number }[] = [];

    const clearMeasureGroup = () => {
      for (const child of [...measureGroup.children]) {
        measureGroup.remove(child);
        disposeObject(child);
      }
    };
    const redrawMeasure = () => {
      clearMeasureGroup();
      if (!measureScene.length) return;
      const arr = new Float32Array(measureScene.length * 3);
      measureScene.forEach((p, i) => {
        arr[i * 3] = p.x;
        arr[i * 3 + 1] = p.y;
        arr[i * 3 + 2] = p.z;
      });
      const pg = new THREE.BufferGeometry();
      pg.setAttribute('position', new THREE.BufferAttribute(arr, 3));
      measureGroup.add(new THREE.Points(pg, new THREE.PointsMaterial({ color: '#ffd84d', size: 9, sizeAttenuation: false })));
      if (measureScene.length >= 2) {
        const seg = new Float32Array(measureScene.slice(0, 2).flatMap((p) => [p.x, p.y, p.z]));
        const lg = new THREE.BufferGeometry();
        lg.setAttribute('position', new THREE.BufferAttribute(seg, 3));
        measureGroup.add(new THREE.Line(lg, new THREE.LineBasicMaterial({ color: '#ffd84d' })));
      }
    };
    measureApiRef.current = {
      clear: () => {
        measurePts = [];
        measureScene = [];
        redrawMeasure();
        setMeasurePoints([]);
      },
    };

    const addMeasurePoint = (p: MeasurePoint3D, scenePoint: { x: number; y: number; z: number }) => {
      if (measurePts.length >= 2) {
        measurePts = [];
        measureScene = [];
      }
      measurePts.push(p);
      measureScene.push(scenePoint);
      redrawMeasure();
      setMeasurePoints(measurePts.map((q) => ({ ...q })));
      const units = engine.doc.state.units;
      if (measurePts.length === 2) {
        const a = measurePts[0];
        const b = measurePts[1];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dz = b.z - a.z;
        const planar = Math.hypot(dx, dy);
        const slope = Math.hypot(planar, dz);
        engine.log(
          `3D measure: horizontal ${formatLength(planar, units)}, vertical ${formatLength(dz, units)}, slope ${formatLength(slope, units)} (dX ${formatNumber(dx, 3)} ${units}, dY ${formatNumber(dy, 3)} ${units}).`,
        );
      } else {
        engine.log(
          `3D measure point 1: X ${formatNumber(p.x, 3)} ${units}, Y ${formatNumber(p.y, 3)} ${units}, Z ${formatNumber(p.z, 3)} ${units} (${p.label}).`,
        );
      }
    };

    const applyVisibility = (target: THREE.Group | null) => {
      target?.traverse((o) => {
        if (o.name === 'TerrainSurfaces') o.visible = showTerrainRef.current;
        if (o.name === 'CorridorSolids') o.visible = showSolidRef.current;
        if (o.name === 'Corridors') o.visible = showWireRef.current;
        const layerName = o.userData?.pavementLayer;
        if (typeof layerName === 'string') o.visible = showSolidRef.current && !hiddenLayersRef.current.has(layerName);
      });
    };

    const rebuild = () => {
      needsRebuild = false;
      if (model) {
        scene.remove(model);
        disposeObject(model);
        model = null;
      }
      if (axes) {
        scene.remove(axes);
        axes.dispose();
        axes = null;
      }
      if (!engine.hasActiveSession) {
        setPavementLegend([]);
        if (hiddenLayersRef.current.size > 0) applyHidden(new Set());
        return;
      }
      const built = buildDrawingGroup(engine.doc, {
        selectedSurfaceId: engine.selectedSurfaceId,
        selectedEntityIds: engine.selectedEntities().map((e) => e.id),
      });
      model = built.group;
      center.cx = built.centerX;
      center.cy = built.centerY;
      scene.add(model);
      const solids = model.getObjectByName('CorridorSolids') as THREE.Group | undefined;
      const legend = (solids?.userData?.pavementLayers as PavementLegendItem[] | undefined) ?? [];
      setPavementLegend(legend);
      const validIds = new Set(legend.map((layer) => layer.id));
      const loadedHidden = new Set(engine.doc.state.viewState.hiddenPavementLayers);
      const filteredHidden = new Set(Array.from(loadedHidden).filter((id) => validIds.has(id)));
      const currentHidden = hiddenLayersRef.current;
      const sameHidden = currentHidden.size === filteredHidden.size && Array.from(filteredHidden).every((id) => currentHidden.has(id));
      if (!sameHidden) applyHidden(filteredHidden);
      engine.doc?.setPavementHiddenLayers(Array.from(filteredHidden));
      applyVisibility(model);
      // Fit the camera once per model extent; selection changes keep the current view.
      const box = new THREE.Box3().setFromObject(model);
      const hasBox = Number.isFinite(box.min.x) && Number.isFinite(box.max.x);
      const b = built.bounds;
      let size = Math.max(b.maxX - b.minX, b.maxY - b.minY, 1);
      let target = new THREE.Vector3(0, 0, 0);
      if (hasBox) {
        const sz = new THREE.Vector3();
        box.getSize(sz);
        size = Math.max(sz.x, sz.y, sz.z, 1);
        box.getCenter(target);
      }
      const gridScale = Math.max(size * 1.6, 10) / 100;
      grid.scale.setScalar(gridScale);
      grid.position.y = hasBox ? Math.min(0, box.min.y) : 0;
      axes = new THREE.AxesHelper(size * 0.12);
      axes.position.set(target.x, hasBox ? Math.min(0, box.min.y) + 0.01 : 0.01, target.z);
      scene.add(axes);
      const fitKey = [engine.doc.state.id, b.minX, b.minY, b.maxX, b.maxY, size, target.x, target.y, target.z].join('|');
      if (fitKey !== lastFitKey) {
        lastFitKey = fitKey;
        const dist = Math.max(size * 1.15, 2);
        camera.near = Math.max(dist / 5000, 0.01);
        camera.far = dist * 200;
        camera.position.set(target.x + dist * 0.55, target.y + dist * 0.8, target.z + dist * 0.95);
        camera.updateProjectionMatrix();
        controls.target.copy(target);
        controls.minDistance = dist / 200;
        controls.maxDistance = dist * 50;
      }
      controls.update();
    };

    const handlePick = (e: PointerEvent, shift: boolean) => {
      if (!model || !engine.hasActiveSession) return;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const ndc = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1,
      );
      const raycaster = new THREE.Raycaster();
      raycaster.setFromCamera(ndc, camera);
      const dist = camera.position.distanceTo(controls.target);
      const tolerance = (dist * 2 * Math.tan(((camera.fov * Math.PI) / 180) / 2) / Math.max(rect.height, 1)) * 10;
      model.updateMatrixWorld(true);
      const pick = pickIn3D({
        origin: raycaster.ray.origin,
        direction: raycaster.ray.direction,
        model,
        doc: engine.doc,
        centerX: center.cx,
        centerY: center.cy,
        tolerance,
      });
      if (!pick) return;
      if (measureOnRef.current) {
        addMeasurePoint(
          { x: pick.point.x, y: pick.point.y, z: pick.point.z, label: pick.label },
          { x: pick.point.x - center.cx, y: pick.point.z, z: center.cy - pick.point.y },
        );
        return;
      }
      if (pick.kind === 'surface' && pick.surfaceId) {
        const surface = engine.doc.getSurface(pick.surfaceId);
        engine.selectSurface(pick.surfaceId);
        engine.log(`3D pick: selected surface "${surface?.name ?? pick.surfaceId}".`);
      } else if (pick.kind === 'entity' && pick.entityId) {
        const ids = new Set(engine.selectedEntities().map((x) => x.id));
        if (shift) {
          if (ids.has(pick.entityId)) ids.delete(pick.entityId);
          else ids.add(pick.entityId);
        } else {
          ids.clear();
          ids.add(pick.entityId);
        }
        engine.setSelection(Array.from(ids));
        if (!shift) engine.selectSurface(null);
        const entity = engine.doc.getEntity(pick.entityId);
        if (entity) engine.log(`3D pick: selected ${entity.type} ${entity.id} (${pick.label.replace(/^Entity: /, '')}).`);
      } else if (pick.kind === 'corridor') {
        const units = engine.doc.state.units;
        engine.log(`3D pick: ${pick.label} at Z ${formatNumber(pick.point.z, 3)} ${units}.`);
      } else if (pick.kind === 'ground' && !shift) {
        engine.clearSelection();
        engine.selectSurface(null);
      }
    };

    let downPos: { x: number; y: number; button: number } | null = null;
    const onPointerDown = (e: PointerEvent) => {
      downPos = { x: e.clientX, y: e.clientY, button: e.button };
    };
    const onPointerUp = (e: PointerEvent) => {
      const d = downPos;
      downPos = null;
      if (!d || d.button !== 0 || e.button !== 0) return;
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) return;
      handlePick(e, e.shiftKey);
    };
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointerup', onPointerUp);

    const onEngineEvent = () => {
      if (disposed) return;
      if (debounce !== undefined) window.clearTimeout(debounce);
      debounce = window.setTimeout(() => {
        needsRebuild = true;
      }, 220);
    };
    const unsub = engine.subscribe(onEngineEvent);

    const resize = () => {
      const r = wrap.getBoundingClientRect();
      const w = Math.max(1, Math.floor(r.width));
      const h = Math.max(1, Math.floor(r.height));
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(wrap);
    resize();

    const loop = () => {
      if (disposed) return;
      raf = requestAnimationFrame(loop);
      if (needsRebuild) rebuild();
      applyVisibility(model);
      controls.update();
      renderer.render(scene, camera);
    };
    loop();

    return () => {
      disposed = true;
      measureApiRef.current = null;
      cancelAnimationFrame(raf);
      if (debounce !== undefined) window.clearTimeout(debounce);
      unsub();
      ro.disconnect();
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointerup', onPointerUp);
      controls.dispose();
      if (model) disposeObject(model);
      clearMeasureGroup();
      axes?.dispose();
      grid.geometry.dispose();
      (Array.isArray(grid.material) ? grid.material : [grid.material]).forEach((m) => m.dispose());
      renderer.dispose();
      canvas.remove();
    };
  }, []);

  const units = engine.hasActiveSession ? engine.doc.state.units : 'm';
  const [p0, p1] = measurePoints;
  const dx = p0 && p1 ? p1.x - p0.x : 0;
  const dy = p0 && p1 ? p1.y - p0.y : 0;
  const dz = p0 && p1 ? p1.z - p0.z : 0;
  const planar = p0 && p1 ? Math.hypot(dx, dy) : 0;
  const slope = p0 && p1 ? Math.hypot(planar, dz) : 0;

  return (
    <div className="viewport-3d" ref={wrapRef}>
      <div className="vp-3d-help">
        {measureOn
          ? 'Measure: click two points on terrain, road or ground · Left drag: orbit · Right drag: pan'
          : 'Left click: pick · Shift+click: add to selection · Left drag: orbit · Right drag: pan · Wheel: zoom'}
      </div>
      {measureOn && (
        <div className="vp-3d-measure" style={{ position:'absolute', bottom: p0 ? 120 : 76, left:8, zIndex:6, background:'rgba(4,25,27,0.86)', color:'#e8f4f3', padding:'8px 10px', borderRadius:6, fontSize:12, lineHeight:1.55, pointerEvents:'none' }}>
          {!p0 && <div>Click the first point.</div>}
          {p0 && (
            <div>
              <div>P1: X {formatNumber(p0.x, 3)} · Y {formatNumber(p0.y, 3)} · Z {formatNumber(p0.z, 3)} {units} ({p0.label})</div>
              {!p1 && <div>Click the second point.</div>}
              {p1 && (
                <>
                  <div>P2: X {formatNumber(p1.x, 3)} · Y {formatNumber(p1.y, 3)} · Z {formatNumber(p1.z, 3)} {units} ({p1.label})</div>
                  <div><b>Horizontal:</b> {formatLength(planar, units)}</div>
                  <div><b>Vertical:</b> {formatLength(dz, units)}</div>
                  <div><b>Slope:</b> {formatLength(slope, units)}</div>
                  <div>dX {formatNumber(dx, 3)} {units} · dY {formatNumber(dy, 3)} {units} · dZ {formatNumber(dz, 3)} {units}</div>
                </>
              )}
            </div>
          )}
        </div>
      )}
      {showSolid && pavementLegend.length > 0 && (
        <div className="vp-3d-legend" style={{ position:'absolute', bottom:8, left:8, zIndex:5, background:'rgba(4,25,27,0.78)', color:'#e8f4f3', padding:'6px 8px', borderRadius:6, fontSize:12, lineHeight:1.5 }}>
          {pavementLegend.map((layer) => (
            <div key={layer.id} style={{ display:'flex', alignItems:'center', gap:6 }}>
              <input type="checkbox" checked={!hiddenLayers.has(layer.id)} onChange={() => toggleLayer(layer.id)} />
              <span style={{ width:12, height:12, background: layer.color, border:'1px solid rgba(255,255,255,0.35)', borderRadius:2 }} />
              <span>{layer.name} ({layer.thickness} {layer.unit})</span>
            </div>
          ))}
        </div>
      )}
      <div className="vp-3d-controls" style={{ position:'absolute', top:64, right:8, display:'flex', flexWrap:'wrap', justifyContent:'flex-end', gap:6, maxWidth:'calc(100% - 16px)', zIndex:5 }}>
        <button onClick={() => setMeasureOn(v => !v)}>{measureOn ? 'Measure: On' : 'Measure: Off'}</button>
        {measurePoints.length > 0 && <button onClick={clearMeasure}>Clear measure</button>}
        <button onClick={() => setShowSolid(v=>!v)}>{showSolid?'Solid: On':'Solid: Off'}</button>
        <button onClick={() => setShowWire(v=>!v)}>{showWire?'Wire: On':'Wire: Off'}</button>
        <button onClick={() => setShowTerrain(v=>!v)}>{showTerrain?'Terrain: On':'Terrain: Off'}</button>
      </div>
    </div>
  );
}
