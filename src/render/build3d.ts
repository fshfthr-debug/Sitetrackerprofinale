/**
 * 3D geometry foundation: builds a Three.js object from the active drawing.
 * The drawing plane lies on the ground plane (X, Z); +Y is reserved for elevation
 * in later terrain/civil stages. Coordinates are centred to keep float precision.
 */
import * as THREE from 'three';
import type { DrawingDocument } from '../engine/core/document';
import { geometryBBox, sampleGeometry } from '../engine/core/geometry';
import { gisLayerDisplay, type GisGeometry } from '../engine/core/gis';
import type { TerrainSurface } from '../engine/core/terrain';
import { indexSurface } from '../engine/core/tin';
import type { Vec2 } from '../engine/core/vec';

export interface Drawing3DBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface BuiltDrawing3D {
  group: THREE.Group;
  bounds: Drawing3DBounds;
  entityCount: number;
  surfaceCount: number;
  elevationRange: [number, number] | null;
}

/** Elevation colour ramp used for terrain meshes (low → high). */
export function elevationColor(z: number, min: number, max: number): [number, number, number] {
  const t = max > min ? Math.max(0, Math.min(1, (z - min) / (max - min))) : 0.5;
  const stops: [number, number, number][] = [
    [0.17, 0.42, 0.69],
    [0.22, 0.65, 0.42],
    [0.93, 0.79, 0.29],
    [0.9, 0.29, 0.24],
  ];
  const f = t * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(f));
  const k = f - i;
  return [
    stops[i][0] + (stops[i + 1][0] - stops[i][0]) * k,
    stops[i][1] + (stops[i + 1][1] - stops[i][1]) * k,
    stops[i][2] + (stops[i + 1][2] - stops[i][2]) * k,
  ];
}

function addSegment(arr: number[], x1: number, z1: number, x2: number, z2: number, y: number): void {
  arr.push(x1, y, z1, x2, y, z2);
}

export function buildDrawingGroup(doc: DrawingDocument, options: { selectedSurfaceId?: string | null } = {}): BuiltDrawing3D {
  const bounds = { minX: 0, minY: 0, maxX: 0, maxY: 0, empty: true };
  const linesByColor = new Map<string, number[]>();
  const pointsByColor = new Map<string, number[]>();
  const texts: { at: Vec2; text: string; height: number; color: string }[] = [];

  for (const e of doc.state.entities.values()) {
    if (!doc.isEntityVisible(e)) continue;
    const color = e.color ?? doc.getLayer(e.layerId)?.color ?? '#e8f6f5';
    const g = e.geometry;
    const bb = geometryBBox(g);
    if (!Number.isFinite(bb.minX)) continue;
    if (bounds.empty) {
      bounds.minX = bb.minX;
      bounds.minY = bb.minY;
      bounds.maxX = bb.maxX;
      bounds.maxY = bb.maxY;
      bounds.empty = false;
    } else {
      bounds.minX = Math.min(bounds.minX, bb.minX);
      bounds.minY = Math.min(bounds.minY, bb.minY);
      bounds.maxX = Math.max(bounds.maxX, bb.maxX);
      bounds.maxY = Math.max(bounds.maxY, bb.maxY);
    }
    if (g.kind === 'text') {
      texts.push({ at: g.at, text: g.text, height: g.height, color });
      continue;
    }
    if (g.kind === 'point') {
      const arr = pointsByColor.get(color) ?? [];
      // Elevation is visualised on +Y. The document entity is not changed.
      arr.push(g.x, g.z ?? 0.05, -g.y);
      pointsByColor.set(color, arr);
      continue;
    }
    const pts = sampleGeometry(g, 128);
    if (pts.length < 2) continue;
    const arr = linesByColor.get(color) ?? [];
    for (let i = 0; i < pts.length - 1; i++) {
      addSegment(arr, pts[i].x, -pts[i].y, pts[i + 1].x, -pts[i + 1].y, 0);
    }
    linesByColor.set(color, arr);
  }

  // GIS layers are transformed to the drawing CRS for view only; source features are not changed.
  const extendBounds = (minX: number, minY: number, maxX: number, maxY: number) => {
    if (![minX, minY, maxX, maxY].every(Number.isFinite)) return;
    if (bounds.empty) {
      bounds.minX = minX;
      bounds.minY = minY;
      bounds.maxX = maxX;
      bounds.maxY = maxY;
      bounds.empty = false;
    } else {
      bounds.minX = Math.min(bounds.minX, minX);
      bounds.minY = Math.min(bounds.minY, minY);
      bounds.maxX = Math.max(bounds.maxX, maxX);
      bounds.maxY = Math.max(bounds.maxY, maxY);
    }
  };
  const gisPoints: number[][] = [];
  const gisLines: number[][][] = [];
  const collectGis = (geom: GisGeometry) => {
    switch (geom.type) {
      case 'Point':
        gisPoints.push(geom.coordinates as number[]);
        break;
      case 'MultiPoint':
        gisPoints.push(...(geom.coordinates as number[][]));
        break;
      case 'LineString':
        gisLines.push(geom.coordinates as number[][]);
        break;
      case 'MultiLineString':
        gisLines.push(...(geom.coordinates as number[][][]));
        break;
      case 'Polygon':
        gisLines.push(...(geom.coordinates as number[][][]));
        break;
      case 'MultiPolygon':
        for (const poly of geom.coordinates as number[][][][]) gisLines.push(...poly);
        break;
    }
  };
  for (const layer of doc.orderedGisLayers()) {
    if (!layer.visible) continue;
    const display = gisLayerDisplay(layer, doc.state.crs);
    if (!display.ok) continue;
    gisPoints.length = 0;
    gisLines.length = 0;
    for (const f of display.features) collectGis(f.geometry);
    const ptArr = pointsByColor.get(layer.color) ?? [];
    for (const p of gisPoints) {
      ptArr.push(p[0], p[2] ?? 0.05, -p[1]);
      extendBounds(p[0], p[1], p[0], p[1]);
    }
    if (gisPoints.length) pointsByColor.set(layer.color, ptArr);
    const lineArr = linesByColor.get(layer.color) ?? [];
    for (const line of gisLines) {
      for (let i = 0; i < line.length; i++) {
        extendBounds(line[i][0], line[i][1], line[i][0], line[i][1]);
        if (i < line.length - 1) {
          addSegment(lineArr, line[i][0], -line[i][1], line[i + 1][0], -line[i + 1][1], 0);
        }
      }
    }
    if (gisLines.length) linesByColor.set(layer.color, lineArr);
  }

  // Terrain surfaces extend the scene bounds so the view can fit the terrain extents.
  const surfaces = doc.orderedSurfaces();
  let elevMin = Infinity;
  let elevMax = -Infinity;
  for (const s of surfaces) {
    for (const p of s.points) {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) continue;
      extendBounds(p.x, p.y, p.x, p.y);
      if (p.z < elevMin) elevMin = p.z;
      if (p.z > elevMax) elevMax = p.z;
    }
  }
  const elevationRange: [number, number] | null = Number.isFinite(elevMin) && Number.isFinite(elevMax) ? [elevMin, elevMax] : null;

  const empty = (bounds as { empty?: boolean }).empty !== false;
  const cx = empty ? 0 : (bounds.minX + bounds.maxX) / 2;
  const cy = empty ? 0 : (bounds.minY + bounds.maxY) / 2;

  const group = new THREE.Group();
  group.name = 'SiteTrackerDrawing';

  for (const [color, arr] of linesByColor) {
    const centered = new Float32Array(arr.length);
    for (let i = 0; i < arr.length; i += 3) {
      centered[i] = arr[i] - cx;
      centered[i + 1] = arr[i + 1];
      centered[i + 2] = arr[i + 2] + cy;
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(centered, 3));
    const mat = new THREE.LineBasicMaterial({ color });
    group.add(new THREE.LineSegments(geom, mat));
  }

  for (const [color, arr] of pointsByColor) {
    const centered = new Float32Array(arr.length);
    for (let i = 0; i < arr.length; i += 3) {
      centered[i] = arr[i] - cx;
      centered[i + 1] = arr[i + 1];
      centered[i + 2] = arr[i + 2] + cy;
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(centered, 3));
    const mat = new THREE.PointsMaterial({ color, size: 5, sizeAttenuation: false });
    group.add(new THREE.Points(geom, mat));
  }

  // Text is shown as small vertical markers in the 3D foundation (labels are a later stage).
  if (texts.length) {
    const arr = new Float32Array(texts.length * 6);
    texts.forEach((t, i) => {
      const x = t.at.x - cx;
      const z = -t.at.y + cy;
      const h = Math.max(t.height, 0.5);
      arr[i * 6 + 0] = x;
      arr[i * 6 + 1] = 0;
      arr[i * 6 + 2] = z;
      arr[i * 6 + 3] = x;
      arr[i * 6 + 4] = h;
      arr[i * 6 + 5] = z;
    });
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(arr, 3));
    group.add(new THREE.LineSegments(geom, new THREE.LineBasicMaterial({ color: '#9fd8d4' })));
  }

  // ---- Terrain surfaces ------------------------------------------------------
  // All positions are shifted by (cx, cy) for float stability; document coordinates are not changed.
  const terrain = new THREE.Group();
  terrain.name = 'TerrainSurfaces';
  let surfaceCount = 0;
  const pointZ = (s: TerrainSurface, v: Vec2): number => {
    if (s.triangles.length) {
      const interpolated = indexSurface(s).elevationAt(v.x, v.y);
      if (interpolated !== null) return interpolated;
    }
    let best = 0;
    let bestD = Infinity;
    for (const p of s.points) {
      const d = Math.hypot(p.x - v.x, p.y - v.y);
      if (d < bestD) {
        bestD = d;
        best = p.z;
      }
    }
    return Number.isFinite(best) ? best : 0;
  };
  for (const s of surfaces) {
    if (!s.points.length && !s.triangles.length) continue;
    surfaceCount++;
    const selected = options.selectedSurfaceId === s.id;
    const range = s.metadata.elevationRange;
    const zMin = range ? range[0] : elevMin;
    const zMax = range ? range[1] : elevMax;
    const display = { showTin: true, showPoints: true, showBreaklines: true, showContours: true, showBoundary: true, ...(s.display ?? {}) };
    const sg = new THREE.Group();
    sg.name = `Surface:${s.name}`;
    sg.userData.surfaceId = s.id;

    if (s.triangles.length && display.showTin !== false) {
      const pos = new Float32Array(s.triangles.length * 9);
      const col = new Float32Array(s.triangles.length * 9);
      let k = 0;
      for (const t of s.triangles) {
        for (const idx of [t.a, t.b, t.c]) {
          const p = s.points[idx];
          pos[k] = p.x - cx;
          pos[k + 1] = p.z;
          pos[k + 2] = -(p.y - cy);
          const [r, g, b] = elevationColor(p.z, zMin, zMax);
          col[k] = r;
          col[k + 1] = g;
          col[k + 2] = b;
          k += 3;
        }
      }
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geom.setAttribute('color', new THREE.BufferAttribute(col, 3));
      geom.computeVertexNormals();
      const mat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        flatShading: true,
        side: THREE.DoubleSide,
        roughness: 0.92,
        metalness: 0.02,
        transparent: true,
        opacity: selected ? 0.97 : 0.88,
        emissive: new THREE.Color(selected ? '#1d5e5a' : '#000000'),
        emissiveIntensity: selected ? 0.35 : 0,
      });
      const mesh = new THREE.Mesh(geom, mat);
      mesh.userData.surfaceId = s.id;
      sg.add(mesh);
      // Edge overlay for small TINs (keeps large meshes fast).
      if (s.triangles.length <= 4000) {
        const edgeSet = new Set<string>();
        const edges: number[] = [];
        for (const t of s.triangles) {
          for (const [i, j] of [[t.a, t.b], [t.b, t.c], [t.c, t.a]] as [number, number][]) {
            const key = i < j ? `${i}_${j}` : `${j}_${i}`;
            if (edgeSet.has(key)) continue;
            edgeSet.add(key);
            const a = s.points[i];
            const b = s.points[j];
            edges.push(a.x - cx, a.z + 0.002 * (zMax - zMin + 1), -(a.y - cy), b.x - cx, b.z + 0.002 * (zMax - zMin + 1), -(b.y - cy));
          }
        }
        const eg = new THREE.BufferGeometry();
        eg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(edges), 3));
        sg.add(new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: '#6fd3cb', transparent: true, opacity: 0.35 })));
      }
    }

    const lift = 0.004 * (zMax - zMin + 1);
    const addPolyline = (verts: Vec2[], closed: boolean, color: string, zOverride?: (v: Vec2, i: number) => number) => {
      if (verts.length < 2) return;
      const coords: number[] = [];
      const n = closed ? verts.length : verts.length - 1;
      for (let i = 0; i < n; i++) {
        const a = verts[i];
        const b = verts[(i + 1) % verts.length];
        const za = (zOverride ? zOverride(a, i) : pointZ(s, a)) + lift;
        const zb = (zOverride ? zOverride(b, (i + 1) % verts.length) : pointZ(s, b)) + lift;
        coords.push(a.x - cx, za, -(a.y - cy), b.x - cx, zb, -(b.y - cy));
      }
      const g2 = new THREE.BufferGeometry();
      g2.setAttribute('position', new THREE.BufferAttribute(new Float32Array(coords), 3));
      sg.add(new THREE.LineSegments(g2, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.95 })));
    };
    if (display.showBoundary !== false && s.boundary) addPolyline(s.boundary.vertices, true, '#63e6ff');
    if (display.showBoundary !== false) for (const h of s.holes) addPolyline(h.vertices, true, '#ff7a7a');
    if (display.showBreaklines !== false) for (const b of s.breaklines) addPolyline(b.vertices, b.closed && b.vertices.length >= 3, '#ffb347');

    if (display.showContours !== false && s.contours && s.contours.lines.length) {
      for (const line of s.contours.lines) {
        if (line.points.length < 2) continue;
        const pts = line.points;
        const arr: number[] = [];
        const n = line.closed ? pts.length : pts.length - 1;
        for (let i = 0; i < n; i++) {
          const a = pts[i];
          const b = pts[(i + 1) % pts.length];
          const z = line.level + lift * 1.5 + (s.contours.smoothed ? 0 : lift * 0.001);
          arr.push(a.x - cx, z, -(a.y - cy), b.x - cx, z, -(b.y - cy));
        }
        if (!arr.length) continue;
        const cg = new THREE.BufferGeometry();
        cg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(arr), 3));
        sg.add(new THREE.LineSegments(cg, new THREE.LineBasicMaterial({ color: line.major ? '#ffd166' : '#8fd3c7', transparent: true, opacity: line.major ? 0.98 : 0.75 })));
      }
    }

    if (display.showPoints !== false && s.points.length) {
      const unique = new Set<number>();
      if (s.triangles.length) for (const t of s.triangles) unique.add(t.a), unique.add(t.b), unique.add(t.c);
      const list = unique.size ? [...unique].map((i) => s.points[i]) : s.points;
      const arr = new Float32Array(list.length * 3);
      list.forEach((p, i) => {
        arr[i * 3] = p.x - cx;
        arr[i * 3 + 1] = p.z + lift * 2;
        arr[i * 3 + 2] = -(p.y - cy);
      });
      const pg = new THREE.BufferGeometry();
      pg.setAttribute('position', new THREE.BufferAttribute(arr, 3));
      sg.add(new THREE.Points(pg, new THREE.PointsMaterial({ color: selected ? '#ffffff' : '#ffe08a', size: 4, sizeAttenuation: false })));
    }
    terrain.add(sg);
  }
  if (surfaces.length) group.add(terrain);

  return {
    group,
    bounds: {
      minX: bounds.minX - cx,
      minY: bounds.minY - cy,
      maxX: bounds.maxX - cx,
      maxY: bounds.maxY - cy,
    },
    entityCount: doc.state.entities.size,
    surfaceCount,
    elevationRange,
  };
}

export function disposeObject(obj: THREE.Object3D): void {
  obj.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const mat = (mesh as unknown as { material?: THREE.Material | THREE.Material[] }).material;
    if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
    else if (mat) mat.dispose();
  });
}
