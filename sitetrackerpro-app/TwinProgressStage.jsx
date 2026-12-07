import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls';
import { tr } from '../i18n/ui';
import { addStageEnvironment } from './stageEnvironment';
import { GROUND_IMAGERY_ATTRIBUTION } from './siteImagery';
import { loadTwinModelWithConversion, twinModelUrl } from './twinModel';
import {
  assignMeshesToStoreys,
  cumulativeEtb,
  fallbackFootprint,
  footprintFrame,
  formatEtb,
  latestProgressIndex,
  modelTurnRadians,
  scrubLabel,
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

const COLOURS = {
  complete: 0xc7bfae,
  completeEdge: 0x8d8474,
  active: 0xe39b2f,
  future: 0x93a3b1,
  ground: 0xb4b0a4
};

const styles = {
  panel: { marginTop: 14, background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 'var(--radius-md)', overflow: 'hidden' },
  head: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '12px 16px', borderBottom: '1px solid var(--line)' },
  title: { margin: 0, fontFamily: 'var(--font-display)', fontSize: 14, fontWeight: 600, letterSpacing: '-0.02em' },
  badge: (tone) => ({
    fontSize: 9.5,
    fontWeight: 600,
    letterSpacing: '0.06em',
    textTransform: 'uppercase',
    padding: '4px 8px',
    borderRadius: 999,
    background: tone === 'model' ? 'rgba(20,90,140,0.12)' : 'rgba(180,120,20,0.14)',
    color: tone === 'model' ? '#145a8c' : '#8a5a08'
  }),
  body: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 320px', gap: 0, minHeight: 520 },
  stageWrap: { position: 'relative', minHeight: 520, background: 'var(--surface-2)' },
  canvasHost: { position: 'absolute', inset: 0 },
  overlay: { position: 'absolute', left: 10, top: 10, display: 'flex', gap: 6, flexWrap: 'wrap' },
  chip: { fontSize: 9.5, background: 'rgba(10,42,64,0.86)', color: '#fff', padding: '5px 9px', borderRadius: 6 },
  inspector: { borderLeft: '1px solid var(--line)', padding: 14, overflow: 'auto', maxHeight: 620 },
  card: { border: '1px solid var(--line)', borderRadius: 10, padding: 12, marginBottom: 10, background: 'var(--surface)' },
  label: { fontSize: 9, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--ink-3)', margin: '0 0 6px' },
  big: { margin: 0, fontFamily: 'var(--font-display)', fontSize: 20, fontWeight: 600, letterSpacing: '-0.02em' },
  meta: { margin: '2px 0 0', fontSize: 10.5, color: 'var(--ink-3)' },
  table: { width: '100%', borderCollapse: 'collapse', fontSize: 11 },
  th: { textAlign: 'left', color: 'var(--ink-3)', fontSize: 9.5, textTransform: 'uppercase', padding: '4px 3px', borderBottom: '1px solid var(--line)' },
  td: { padding: '4px 3px', borderBottom: '1px solid var(--line)', verticalAlign: 'top', overflowWrap: 'break-word' },
  hint: { margin: '6px 0 0', fontSize: 10, color: 'var(--ink-3)', lineHeight: 1.5 },
  timeline: { borderTop: '1px solid var(--line)', padding: '12px 16px 14px' },
  rail: { width: '100%', accentColor: 'var(--copper)', marginTop: 6 },
  levelChips: { display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 8 },
  levelChip: (on, kind) => ({
    fontSize: 9.5,
    fontWeight: 600,
    padding: '3px 7px',
    borderRadius: 999,
    border: `1px solid ${on ? 'var(--copper)' : 'var(--line)'}`,
    background: kind === 'complete' ? 'rgba(199,191,174,0.5)' : kind === 'active' ? 'rgba(227,155,47,0.28)' : 'transparent',
    color: on ? 'var(--ink)' : 'var(--ink-3)',
    cursor: 'default'
  }),
  error: { margin: 12, padding: 10, borderRadius: 8, background: 'var(--danger-soft)', color: 'var(--danger)', fontSize: 11 }
};

function materialFor(kind) {
  if (kind === 'complete') {
    return new THREE.MeshStandardMaterial({ color: COLOURS.complete, roughness: 0.72, metalness: 0.03 });
  }
  if (kind === 'active') {
    return new THREE.MeshStandardMaterial({
      color: COLOURS.active,
      roughness: 0.45,
      metalness: 0.06,
      transparent: true,
      opacity: 0.55,
      depthWrite: false
    });
  }
  return new THREE.MeshStandardMaterial({
    color: COLOURS.future,
    wireframe: true,
    transparent: true,
    opacity: 0.5,
    roughness: 0.9
  });
}

function shapeFromRing(points) {
  const shape = new THREE.Shape();
  points.forEach(([east, north], index) => {
    if (index === 0) shape.moveTo(east, north);
    else shape.lineTo(east, north);
  });
  shape.closePath();
  return shape;
}

/** A slab + columns for one level, laid on the footprint in metres. */
function buildParametricLevel(points, { elevationM, heightM, kind }) {
  const group = new THREE.Group();
  const material = materialFor(kind);
  const thickness = Math.min(Math.max(heightM * 0.08, 0.16), 0.35);

  const slab = new THREE.Mesh(new THREE.ExtrudeGeometry(shapeFromRing(points), { depth: thickness, bevelEnabled: false }), material);
  // The shape is drawn in plan (east × north); lay it flat with its thickness going up.
  slab.rotation.x = -Math.PI / 2;
  slab.position.y = elevationM - thickness;
  group.add(slab);

  const columnSize = Math.min(Math.max(Math.min(...footprintSpan(points)) * 0.035, 0.22), 0.6);
  points.forEach(([east, north]) => {
    const column = new THREE.Mesh(new THREE.BoxGeometry(columnSize, heightM, columnSize), material);
    column.position.set(east, elevationM + heightM / 2, -north);
    group.add(column);
  });

  return group;
}

function footprintSpan(points) {
  const easts = points.map((point) => point[0]);
  const norths = points.map((point) => point[1]);
  return [Math.max(...easts) - Math.min(...easts), Math.max(...norths) - Math.min(...norths)];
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

  const authHeaders = useMemo(() => (token ? { Authorization: `Bearer ${token}` } : {}), [token]);

  const levels = useMemo(() => storeyLevels(summary?.storeys || [], {
    totalStoreys: summary?.project?.totalStoreys,
    typicalStoreyHeightM: summary?.project?.typicalStoreyHeightM
  }), [summary]);

  const buildingName = summary?.project?.name || projectName || 'This project';
  const detail = selectedIndex === null ? null : (summary?.storeys || [])[selectedIndex] || null;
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
  const sitePoint = useMemo(() => {
    if (frame.anchor) return frame.anchor;
    if (summary?.placement?.usable && summary.placement.anchor) {
      const lat = Number(summary.placement.anchor.lat);
      const lon = Number(summary.placement.anchor.lon);
      if (Number.isFinite(lat) && Number.isFinite(lon)) return { lat, lon };
    }
    if (frame.valid && frame.centre) return { lat: frame.centre[1], lon: frame.centre[0] };
    return null;
  }, [frame, summary]);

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
  }, [projectId, token, authHeaders]);

  // --------------------------------------------------------------- scene -----
  useEffect(() => {
    const host = hostRef.current;
    if (!host || !summary) return undefined;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(48, 1, 0.05, 5000);
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    host.appendChild(renderer.domElement);

    const stage = addStageEnvironment(scene, { renderer });
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.maxPolarAngle = Math.PI / 2.02;

    scene.add(new THREE.HemisphereLight(0xffffff, 0x8fa3b8, 1.5));
    const sun = new THREE.DirectionalLight(0xffffff, 1.5);
    sun.position.set(32, 58, 24);
    scene.add(sun);
    const fill = new THREE.DirectionalLight(0xffffff, 0.45);
    fill.position.set(-28, 22, -26);
    scene.add(fill);

    const root = new THREE.Group();
    scene.add(root);

    const levelsForScene = storeyLevels(summary.storeys || [], {
      totalStoreys: summary.project?.totalStoreys,
      typicalStoreyHeightM: summary.project?.typicalStoreyHeightM
    });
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

    const storeyGroups = new Map(); // storeyIndex -> [mesh]
    const register = (index, mesh) => {
      mesh.userData.storeyIndex = index;
      if (!storeyGroups.has(index)) storeyGroups.set(index, []);
      storeyGroups.get(index).push(mesh);
    };

    let modelHandle = null;
    let disposed = false;

    const frameScene = () => {
      const box = new THREE.Box3().setFromObject(root);
      if (box.isEmpty()) box.setFromCenterAndSize(new THREE.Vector3(0, totalHeight / 2, 0), new THREE.Vector3(24, totalHeight, 18));
      const centre = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      const distance = Math.max(size.length() * 1.5, 18);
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
      camera.far = Math.max(distance * 8, 2200);
      camera.position.set(centre.x + distance * 0.62, centre.y + distance * 0.5, centre.z + distance * 0.78);
      camera.updateProjectionMatrix();
      controls.target.copy(centre);
      controls.update();
    };

    if (summary.mode === 'ifc' && summary.model?.id) {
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

        // The loader frames the model at TWIN_MODEL_SPAN; scale back to the real footprint so a
        // 40 m building looks 40 m wide next to the drawn shape.
        const realWidth = Number(loaded.sizeMetres?.width) || 0;
        const widthTarget = footprint.valid ? Math.max(footprint.widthM, 4) : 24;
        const extra = realWidth > 0.5 ? widthTarget / realWidth : 1;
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
        const withElevations = levelsForScene.length
          ? levelsForScene.map((level) => ({ index: level.index, elevationM: level.elevationM }))
          : [{ index: 0, elevationM: 0 }];
        const grouped = assignMeshesToStoreys(meshes, withElevations.map((level) => ({
          index: level.index,
          elevationM: level.elevationM
        })), { toleranceM: heightM * 0.25 });

        grouped.forEach((list, index) => list.forEach((mesh) => register(index, mesh)));
        meshes.forEach(({ mesh, original }) => { mesh.userData.originalMaterial = original; });

        frameScene();
        setModelStatus(`Model: ${summary.model.fileName}`);
      }).catch((err) => {
        if (!disposed) setError(`The model could not be drawn; the footprint view is shown instead. ${err.message}`);
      });
    } else {
      // Mode B — extrude the drawn footprint, one slab and column set per level.
      levelsForScene.forEach((level) => {
        const kindGuess = storeyVisualState(level, levelsForScene.length - 1);
        const group = buildParametricLevel(points, {
          elevationM: level.elevationM,
          heightM,
          kind: kindGuess
        });
        group.userData.storeyIndex = level.index;
        group.children.forEach((mesh) => register(level.index, mesh));
        root.add(group);
      });
      frameScene();
    }

    // ------------------------------------------------------ visual state -----
    const applyVisualState = (scrub) => {
      storeyGroups.forEach((meshes, index) => {
        const level = levelsForScene[index] || { status: 'not_started', completionPct: 0, index };
        const state = storeyVisualState(level, scrub);
        meshes.forEach((mesh) => {
          const base = mesh.userData.originalMaterial || mesh.userData.baseMaterial || mesh.material;
          if (!mesh.userData.baseMaterial && !mesh.userData.originalMaterial) mesh.userData.baseMaterial = mesh.material;
          if (mesh.userData.stateMaterial) {
            mesh.userData.stateMaterial.dispose();
            mesh.userData.stateMaterial = null;
          }
          if (state === 'complete' && base) {
            mesh.material = base;
          } else {
            const stateMaterial = materialFor(state);
            mesh.userData.stateMaterial = stateMaterial;
            mesh.material = stateMaterial;
          }
          mesh.visible = true;
        });
      });
    };

    sceneRef.current = { applyVisualState, frameScene, dispose: () => {
      disposed = true;
      controls.dispose();
      stage.dispose();
      renderer.dispose();
      if (modelHandle) modelHandle.dispose();
      if (renderer.domElement.parentNode === host) host.removeChild(renderer.domElement);
    } };

    applyVisualState(latestProgressIndex(levelsForScene));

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
    const onClick = (event) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hit = raycaster.intersectObjects(root.children, true).find((entry) => entry.object.visible);
      if (!hit) { setSelectedIndex(null); return; }
      let node = hit.object;
      while (node && node.userData.storeyIndex === undefined && node !== root) node = node.parent;
      if (node && node.userData.storeyIndex !== undefined) setSelectedIndex(Number(node.userData.storeyIndex));
    };
    renderer.domElement.addEventListener('click', onClick);

    renderer.setAnimationLoop(() => {
      controls.update();
      renderer.render(scene, camera);
    });

    const cleanup = sceneRef.current.dispose;
    return () => {
      renderer.domElement.removeEventListener('click', onClick);
      observer.disconnect();
      renderer.setAnimationLoop(null);
      cleanup();
      sceneRef.current = null;
    };
  }, [summary, projectId, projectName, authHeaders, sitePoint]);

  // Scrubbing recolours what is already built; it never reloads or re-reads the data.
  useEffect(() => {
    if (sceneRef.current && sceneRef.current.applyVisualState) sceneRef.current.applyVisualState(scrubIndex);
  }, [scrubIndex]);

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
    <div style={styles.panel}>
      <div style={styles.head}>
        <h3 style={styles.title}>{tr('4D progress — the building as it stands')}</h3>
        <span style={styles.badge(summary?.mode === 'ifc' ? 'model' : 'footprint')}>
          {summary?.mode === 'ifc' ? tr('IFC model') : tr('Footprint extrusion')}
        </span>
        {frame.valid && (
          <span style={{ fontSize: 10, color: 'var(--ink-3)' }}>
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
        <button type="button" className="btn-small" style={{ marginLeft: 'auto' }} onClick={() => sceneRef.current?.frameScene()}>
          {tr('Fit')}
        </button>
      </div>

      {error && <div style={styles.error}>{error}</div>}
      {loading && <p style={{ ...styles.hint, padding: '0 16px' }}>{tr('Reading the levels and quantities…')}</p>}

      <div style={styles.body}>
        <div style={styles.stageWrap}>
          <div ref={hostRef} style={styles.canvasHost} />
          <div style={styles.overlay}>
            <span style={styles.chip}>
              {scrubLabel(levels, scrubIndex)}
            </span>
            <span style={styles.chip}>
              {formatEtb(cumulativeEtb(summary?.timeline || [], scrubIndex))} {tr('measured to this level')}
            </span>
            {usedFallbackFootprint && (
              <span style={styles.chip}>{tr('No footprint drawn yet — a stand-in rectangle is shown')}</span>
            )}
            {sitePoint && (
              <span style={styles.chip}>{tr('Satellite ground')} · {GROUND_IMAGERY_ATTRIBUTION}</span>
            )}
            {modelStatus && summary?.mode === 'ifc' && <span style={styles.chip}>{modelStatus}</span>}
          </div>
        </div>

        <aside style={styles.inspector}>
          {!detail && (
            <div style={styles.card}>
              <p style={styles.label}>{tr('Inspect')}</p>
              <p style={{ margin: 0, fontSize: 12 }}>
                {tr('Click a slab, a column or part of the model to see that floor’s materials, money and evidence.')}
              </p>
              <p style={styles.hint}>
                {tr('Solid = complete · amber = level in progress · wireframe = not started yet.')}
              </p>
            </div>
          )}

          {detail && (
            <>
              <div style={styles.card}>
                <p style={styles.label}>{tr('Location and level')}</p>
                <p style={styles.big}>{detail.name}</p>
                <p style={styles.meta}>
                  {tr('Elevation')} {Number(detail.elevationM).toFixed(2)} m · {detail.completionPct}% · {detail.status.replace('_', ' ')}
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
                              <div style={{ color: 'var(--ink-3)', fontSize: 9.5 }}>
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

      <div style={styles.timeline}>
        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12 }}>
          <p style={styles.label}>{tr('Timeline')}</p>
          <span style={{ fontSize: 10.5, color: 'var(--ink-3)' }}>
            {formatEtb(cumulativeEtb(summary?.timeline || [], scrubIndex))} {tr('cumulative')}
          </span>
        </div>
        <input
          type="range"
          style={styles.rail}
          min={0}
          max={Math.max(levels.length - 1, 0)}
          step={1}
          value={Math.min(scrubIndex, Math.max(levels.length - 1, 0))}
          disabled={levels.length <= 1}
          onChange={(event) => setScrubIndex(Number(event.target.value))}
          aria-label={tr('Scrub the build level by level')}
        />
        <div style={styles.levelChips}>
          {levels.map((level, index) => (
            <span key={level.index} style={styles.levelChip(index === scrubIndex, storeyVisualState(level, levels.length - 1))}>
              {level.name}
            </span>
          ))}
        </div>
        <p style={styles.hint}>
          {tr('The slider only moves through what has been logged — it never adds progress. Days with no measurement show the level as it was last recorded.')}
        </p>
      </div>
    </div>
  );
}
