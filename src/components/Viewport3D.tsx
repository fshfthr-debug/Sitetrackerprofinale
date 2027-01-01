import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { engine } from '../engineInstance';
import { buildDrawingGroup, disposeObject, type PavementLegendItem } from '../render/build3d';


/**
 * 3D viewport foundation: orbit, pan, zoom of the active drawing on the ground plane.
 * Terrain surfaces, alignments, corridors and IFC models plug into this same scene later.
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
      const built = buildDrawingGroup(engine.doc, { selectedSurfaceId: engine.selectedSurfaceId });
      model = built.group;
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
      // Fit the camera to the real 3D extents of the model (drawing and terrain, including elevation).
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
      const dist = Math.max(size * 1.15, 2);
      camera.near = Math.max(dist / 5000, 0.01);
      camera.far = dist * 200;
      camera.position.set(target.x + dist * 0.55, target.y + dist * 0.8, target.z + dist * 0.95);
      camera.updateProjectionMatrix();
      controls.target.copy(target);
      controls.minDistance = dist / 200;
      controls.maxDistance = dist * 50;
      controls.update();
    };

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
      cancelAnimationFrame(raf);
      if (debounce !== undefined) window.clearTimeout(debounce);
      unsub();
      ro.disconnect();
      controls.dispose();
      if (model) disposeObject(model);
      axes?.dispose();
      grid.geometry.dispose();
      (Array.isArray(grid.material) ? grid.material : [grid.material]).forEach((m) => m.dispose());
      renderer.dispose();
      canvas.remove();
    };
  }, []);

  return (
    <div className="viewport-3d" ref={wrapRef}>
      <div className="vp-3d-help">Left drag: orbit · Right drag: pan · Wheel: zoom</div>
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
      <div className="vp-3d-controls" style={{ position:'absolute', top:8, right:8, display:'flex', gap:6, zIndex:5 }}>
        <button onClick={() => setShowSolid(v=>!v)}>{showSolid?'Solid: On':'Solid: Off'}</button>
        <button onClick={() => setShowWire(v=>!v)}>{showWire?'Wire: On':'Wire: Off'}</button>
        <button onClick={() => setShowTerrain(v=>!v)}>{showTerrain?'Terrain: On':'Terrain: Off'}</button>
      </div>
    </div>
  );
}
