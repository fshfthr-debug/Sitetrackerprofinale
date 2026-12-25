/**
 * 3D geometry foundation: builds a Three.js object from the active drawing.
 * The drawing plane lies on the ground plane (X, Z); +Y is reserved for elevation
 * in later terrain/civil stages. Coordinates are centred to keep float precision.
 */
import * as THREE from 'three';
import type { DrawingDocument } from '../engine/core/document';
import { geometryBBox, sampleGeometry } from '../engine/core/geometry';
import { gisLayerDisplay, type GisGeometry } from '../engine/core/gis';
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
}

function addSegment(arr: number[], x1: number, z1: number, x2: number, z2: number, y: number): void {
  arr.push(x1, y, z1, x2, y, z2);
}

export function buildDrawingGroup(doc: DrawingDocument): BuiltDrawing3D {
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

  return {
    group,
    bounds: {
      minX: bounds.minX - cx,
      minY: bounds.minY - cy,
      maxX: bounds.maxX - cx,
      maxY: bounds.maxY - cy,
    },
    entityCount: doc.state.entities.size,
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
