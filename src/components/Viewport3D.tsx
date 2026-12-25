import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { engine } from '../engineInstance';
import { buildDrawingGroup, disposeObject } from '../render/build3d';

/**
 * 3D viewport foundation: orbit, pan, zoom of the active drawing on the ground plane.
 * Terrain surfaces, alignments, corridors and IFC models plug into this same scene later.
 */
export function Viewport3D() {
  const wrapRef = useRef<HTMLDivElement>(null);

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
      if (!engine.hasActiveSession) return;
      const built = buildDrawingGroup(engine.doc, { selectedSurfaceId: engine.selectedSurfaceId });
      model = built.group;
      scene.add(model);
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
    </div>
  );
}
