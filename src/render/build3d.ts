/**
 * 3D geometry foundation: builds a Three.js object from the active drawing.
 * The drawing plane lies on the ground plane (X, Z); +Y is reserved for elevation
 * in later terrain/civil stages. Coordinates are centred to keep float precision.
 */
import * as THREE from 'three';
import type { DrawingDocument } from '../engine/core/document';
import { geometryBBox, geometrySegments, sampleGeometry } from '../engine/core/geometry';
import { gisLayerDisplay, type GisGeometry } from '../engine/core/gis';
import type { TerrainSurface } from '../engine/core/terrain';
import { isCorridorStale } from '../engine/core/corridor';
import { alignmentLength, pointAtAlignment, distanceToStationValue } from '../engine/core/alignment';
import { indexSurface } from '../engine/core/tin';
import type { Vec2 } from '../engine/core/vec';
import type { LengthUnit } from '../engine/core/units';

export interface PavementLegendItem {
  id: string;
  name: string;
  color: string;
  thickness: number;
  unit: LengthUnit;
}

export interface Drawing3DBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface BuiltDrawing3D {
  group: THREE.Group;
  bounds: Drawing3DBounds;
  /** World offset of the centred 3D scene: sceneX = worldX - centerX, sceneZ = centerY - worldY. */
  centerX: number;
  centerY: number;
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

/** Area of the triangle formed by three vertices (by index) in a flat positions array. */
function triArea(p: number[], a: number, b: number, c: number): number {
  const ax = p[a * 3], ay = p[a * 3 + 1], az = p[a * 3 + 2];
  const bx = p[b * 3], by = p[b * 3 + 1], bz = p[b * 3 + 2];
  const cx = p[c * 3], cy = p[c * 3 + 1], cz = p[c * 3 + 2];
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const x = aby * acz - abz * acy;
  const y = abz * acx - abx * acz;
  const z = abx * acy - aby * acx;
  return Math.sqrt(x * x + y * y + z * z) * 0.5;
}

/** Distinct colors for pavement slabs, by layer index. */
const PAVEMENT_COLORS = ['#4fb3a8', '#d4a373', '#a3b18a', '#b08968', '#8d6e63'];
const PAVEMENT_ERROR_COLORS = ['#ff9c9c', '#e57373', '#ef5350', '#d32f2f', '#b71c1c'];

/** Standard material for corridor solids, with Z-fighting offsets applied. */
function corridorSolidMaterial(color: THREE.Color): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color,
    transparent: true,
    opacity: 0.85,
    side: THREE.DoubleSide,
    roughness: 0.8,
    metalness: 0.05,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
}

export function buildDrawingGroup(
  doc: DrawingDocument,
  options: { selectedSurfaceId?: string | null; selectedEntityIds?: string[] } = {},
): BuiltDrawing3D {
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
    if (g.kind === 'hatch' || g.kind === 'dimension') {
      const arr = linesByColor.get(color) ?? [];
      for (const [a, b] of geometrySegments(g)) addSegment(arr, a.x, -a.y, b.x, -b.y, 0);
      linesByColor.set(color, arr);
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

  // Civil alignments are rendered from the engineering model (sampled for display only).
  for (const a of doc.orderedAlignments()) {
    const L = alignmentLength(a);
    const steps = Math.max(2, Math.ceil(L));
    const pts: Vec2[] = [];
    for (let i = 0; i <= steps; i++) {
      const d = (i / steps) * L;
      const p = pointAtAlignment(a, distanceToStationValue(a, d));
      pts.push({ x: p.x, y: p.y });
    }
    const color = '#a3e635';
    const arr = linesByColor.get(color) ?? [];
    for (let i = 0; i < pts.length - 1; i++) {
      addSegment(arr, pts[i].x, -pts[i].y, pts[i + 1].x, -pts[i + 1].y, 0);
      extendBounds(pts[i].x, pts[i].y, pts[i].x, pts[i].y);
      extendBounds(pts[i + 1].x, pts[i + 1].y, pts[i + 1].x, pts[i + 1].y);
    }
    linesByColor.set(color, arr);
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

  // ---- Corridors -----------------------------------------------------------
  const corridors = doc.orderedCorridors();
  let corridorCount = 0;
  if (corridors.length) {
    const corridorGroup = new THREE.Group();
    corridorGroup.name = 'Corridors';
    for (const c of corridors) {
      corridorCount++;
      const stale = isCorridorStale(c, c.alignmentId ? doc.getAlignment(c.alignmentId) ?? null : null, c.profileId ? doc.getProfile(c.profileId) ?? null : null, c.existingSurfaceId ? doc.getSurface(c.existingSurfaceId) ?? null : null, c.assemblyId ? doc.getAssembly(c.assemblyId) ?? null : null);
      const color = stale ? '#ff6b6b' : (c.status === 'error' ? '#ff9c9c' : '#5be0d0');
      // centerline
      if (c.geometry) {
        const cl = c.geometry.centerline;
        if (cl.length >= 2) {
          const arr = new Float32Array(cl.length * 3);
          cl.forEach((p, i) => {
            arr[i * 3] = p.x - cx;
            arr[i * 3 + 1] = p.z;
            arr[i * 3 + 2] = -(p.y - cy);
          });
          const g = new THREE.BufferGeometry();
          g.setAttribute('position', new THREE.BufferAttribute(arr, 3));
          corridorGroup.add(new THREE.Line(g, new THREE.LineBasicMaterial({ color, linewidth: 2 })));
        }
        for (const edge of [c.geometry.leftEdge, c.geometry.rightEdge]) {
          if (edge.length < 2) continue;
          const arr = new Float32Array(edge.length * 3);
          edge.forEach((p, i) => {
            arr[i * 3] = p.x - cx;
            arr[i * 3 + 1] = p.z;
            arr[i * 3 + 2] = -(p.y - cy);
          });
          const g = new THREE.BufferGeometry();
          g.setAttribute('position', new THREE.BufferAttribute(arr, 3));
          corridorGroup.add(new THREE.Line(g, new THREE.LineBasicMaterial({ color: '#9fd8d4', transparent: true, opacity: 0.7 })));
        }
      }
      // cross-sections at stations
      for (const sec of c.sections) {
        if (sec.centerlineElevation === null) continue;
        // find centerline point by station: use alignment? geometry has centerline indexed by sections order
      }
      // station markers along centerline
      if (c.geometry) {
        const cl = c.geometry.centerline;
        const pts = new Float32Array(cl.length * 3);
        cl.forEach((p, i) => {
          pts[i * 3] = p.x - cx;
          pts[i * 3 + 1] = p.z;
          pts[i * 3 + 2] = -(p.y - cy);
        });
        const pg = new THREE.BufferGeometry();
        pg.setAttribute('position', new THREE.BufferAttribute(pts, 3));
        corridorGroup.add(new THREE.Points(pg, new THREE.PointsMaterial({ color: '#ffe08a', size: 5, sizeAttenuation: false })));
      }
      // cross-section lines across width at each section station using geometry? approximate from centerline index
      if (c.geometry && c.sections.length > 0 && c.geometry.centerline.length === c.sections.length) {
        for (let i = 0; i < c.sections.length; i++) {
          const sec = c.sections[i];
          const cp = c.geometry.centerline[i];
          const lp = c.geometry.leftEdge[i];
          const rp = c.geometry.rightEdge[i];
          const arr = new Float32Array(6);
          arr[0] = lp.x - cx; arr[1] = lp.z; arr[2] = -(lp.y - cy);
          arr[3] = rp.x - cx; arr[4] = rp.z; arr[5] = -(rp.y - cy);
          const g = new THREE.BufferGeometry();
          g.setAttribute('position', new THREE.BufferAttribute(arr, 3));
          const col = sec.terrainCoverage ? (sec.cutArea && sec.cutArea > sec.fillArea! ? '#ff9c6b' : '#6bc5ff') : '#888888';
          corridorGroup.add(new THREE.Line(g, new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: 0.8 })));
        }
      }
    }
    group.add(corridorGroup);
  }

  // ---- Corridor solid pavement meshes -------------------------------------
  if (corridors.length) {
    const solidGroup = new THREE.Group();
    solidGroup.name = 'CorridorSolids';
    const legendLayers = new Map<string, PavementLegendItem>();
    for (const c of corridors) {
      if (!c.geometry) continue;
      const cl = c.geometry.centerline;
      const le = c.geometry.leftEdge;
      const re = c.geometry.rightEdge;
      if (cl.length < 2 || le.length !== cl.length || re.length !== cl.length) continue;
      const asm = c.assemblyId ? doc.getAssembly(c.assemblyId) : null;
      const layers = asm
        ? asm.pavementLayers
            .map((l) => ({ id: l.id, name: l.name || l.id, thickness: Number.isFinite(l.thickness) && l.thickness > 0 ? l.thickness : 0 }))
            .filter((l) => l.thickness > 0)
        : [];
      const layerThicknesses = layers.map((l) => l.thickness);
      if (layerThicknesses.length === 0) {
        // Flat ribbon (no pavement layers).
        const positions: number[] = [];
        const indices: number[] = [];
        for (let i = 0; i < cl.length; i++) {
          positions.push(le[i].x - cx, le[i].z, -(le[i].y - cy));
          positions.push(re[i].x - cx, re[i].z, -(re[i].y - cy));
        }
        for (let i = 0; i < cl.length - 1; i++) {
          const a = 2 * i, b = 2 * i + 1, c1 = 2 * (i + 1), d = 2 * (i + 1) + 1;
          if (triArea(positions, a, b, c1) > 1e-9) indices.push(a, b, c1);
          if (triArea(positions, b, d, c1) > 1e-9) indices.push(b, d, c1);
        }
        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
        geom.setIndex(indices);
        geom.computeVertexNormals();
        const mat = corridorSolidMaterial(new THREE.Color(c.status === 'error' ? '#ff9c9c' : '#4fb3a8'));
        const mesh = new THREE.Mesh(geom, mat);
        mesh.userData.corridorId = c.id;
        mesh.renderOrder = 2;
        solidGroup.add(mesh);
      } else {
        // One slab per pavement layer, stacked from the surface down.
        let topDepth = 0;
        for (let li = 0; li < layerThicknesses.length; li++) {
          const thick = layerThicknesses[li];
          const bottomDepth = topDepth + thick;
          const positions: number[] = [];
          const indices: number[] = [];
          for (let i = 0; i < cl.length; i++) {
            positions.push(le[i].x - cx, le[i].z - topDepth, -(le[i].y - cy));          // 0 top-left
            positions.push(re[i].x - cx, re[i].z - topDepth, -(re[i].y - cy));          // 1 top-right
            positions.push(le[i].x - cx, le[i].z - bottomDepth, -(le[i].y - cy));        // 2 bottom-left
            positions.push(re[i].x - cx, re[i].z - bottomDepth, -(re[i].y - cy));        // 3 bottom-right
          }
          for (let i = 0; i < cl.length - 1; i++) {
            const t0 = 4 * i, t1 = 4 * i + 1, b0 = 4 * i + 2, b1 = 4 * i + 3;
            const t0n = 4 * (i + 1), t1n = 4 * (i + 1) + 1, b0n = 4 * (i + 1) + 2, b1n = 4 * (i + 1) + 3;
            const area1 = triArea(positions, t0, t1, t0n);
            const area2 = triArea(positions, t1, t1n, t0n);
            if (area1 <= 1e-9 && area2 <= 1e-9) continue;
            if (area1 > 1e-9) indices.push(t0, t1, t0n);
            if (area2 > 1e-9) indices.push(t1, t1n, t0n);
            if (triArea(positions, b0, b0n, b1) > 1e-9) indices.push(b0, b0n, b1);
            if (triArea(positions, b1, b0n, b1n) > 1e-9) indices.push(b1, b0n, b1n);
            if (triArea(positions, t0, b0, t0n) > 1e-9) indices.push(t0, b0, t0n);
            if (triArea(positions, b0, b0n, t0n) > 1e-9) indices.push(b0, b0n, t0n);
            if (triArea(positions, t1, t1n, b1) > 1e-9) indices.push(t1, t1n, b1);
            if (triArea(positions, b1, t1n, b1n) > 1e-9) indices.push(b1, t1n, b1n);
          }
          // end caps
          if (triArea(positions, 0, 1, 2) > 1e-9) indices.push(0, 1, 2);
          if (triArea(positions, 1, 3, 2) > 1e-9) indices.push(1, 3, 2);
          const last = 4 * (cl.length - 1);
          if (triArea(positions, last, last + 2, last + 1) > 1e-9) indices.push(last, last + 2, last + 1);
          if (triArea(positions, last + 1, last + 2, last + 3) > 1e-9) indices.push(last + 1, last + 2, last + 3);
          const geom = new THREE.BufferGeometry();
          geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
          geom.setIndex(indices);
          geom.computeVertexNormals();
          // distinct color per pavement layer so the stack is readable
          const palette = c.status === 'error' ? PAVEMENT_ERROR_COLORS : PAVEMENT_COLORS;
          const color = palette[li % palette.length];
          const mat = corridorSolidMaterial(new THREE.Color(color));
          const mesh = new THREE.Mesh(geom, mat);
          const layerKey = `${c.id}:${layers[li].id}`;
          mesh.userData.pavementLayer = layerKey;
          mesh.userData.corridorId = c.id;
          if (!legendLayers.has(layerKey)) legendLayers.set(layerKey, { id: layerKey, name: layers[li].name, color, thickness: layers[li].thickness, unit: asm?.units ?? c.units });
          mesh.renderOrder = 2;
          solidGroup.add(mesh);
          topDepth = bottomDepth;
        }
      }
    }
    solidGroup.userData.pavementLayers = [...legendLayers.values()];
    group.add(solidGroup);
  }

  // ---- Selected entity highlight -------------------------------------------
  const selectedIds = new Set(options.selectedEntityIds ?? []);
  if (selectedIds.size) {
    const highlight = new THREE.Group();
    highlight.name = 'SelectionHighlight';
    const hlLines: number[] = [];
    const hlPoints: number[] = [];
    for (const e of doc.state.entities.values()) {
      if (!selectedIds.has(e.id) || !doc.isEntityVisible(e)) continue;
      const g = e.geometry;
      if (g.kind === 'point') {
        hlPoints.push(g.x - cx, g.z ?? 0.05, -(g.y - cy));
        continue;
      }
      if (g.kind === 'text') continue;
      const pts = sampleGeometry(g, 128);
      for (let i = 0; i < pts.length - 1; i++) {
        addSegment(hlLines, pts[i].x, -pts[i].y, pts[i + 1].x, -pts[i + 1].y, 0);
      }
    }
    if (hlLines.length) {
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(hlLines), 3));
      highlight.add(new THREE.LineSegments(geom, new THREE.LineBasicMaterial({ color: '#ffd84d' })));
    }
    if (hlPoints.length) {
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(hlPoints), 3));
      highlight.add(new THREE.Points(geom, new THREE.PointsMaterial({ color: '#ffd84d', size: 9, sizeAttenuation: false })));
    }
    if (highlight.children.length) group.add(highlight);
  }

  return {
    group,
    bounds: {
      minX: bounds.minX - cx,
      minY: bounds.minY - cy,
      maxX: bounds.maxX - cx,
      maxY: bounds.maxY - cy,
    },
    centerX: cx,
    centerY: cy,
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
