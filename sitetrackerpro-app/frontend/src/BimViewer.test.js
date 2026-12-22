// Regression test for the lower 3D viewer: an active project with a saved model must load that
// model without the user picking the file again, and the storey field must take the project's
// level count (not stay at the old fixed 3).
//
// three.js ships ES modules that Jest in this project cannot load, so a small stand-in is used.
// The test still runs the real BimViewer component and its real glTF completion path.
jest.mock('three', () => {
  class Vector3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    copy(other) { this.x = other.x; this.y = other.y; this.z = other.z; return this; }
    clone() { return new Vector3(this.x, this.y, this.z); }
    add(other) { this.x += other.x; this.y += other.y; this.z += other.z; return this; }
    sub(other) { this.x -= other.x; this.y -= other.y; this.z -= other.z; return this; }
    multiplyScalar(value) { this.x *= value; this.y *= value; this.z *= value; return this; }
    crossVectors(a, b) {
      this.x = a.y * b.z - a.z * b.y;
      this.y = a.z * b.x - a.x * b.z;
      this.z = a.x * b.y - a.y * b.x;
      return this;
    }
    dot(other) { return this.x * other.x + this.y * other.y + this.z * other.z; }
    normalize() { return this; }
    lengthSq() { return this.x * this.x + this.y * this.y + this.z * this.z; }
    length() { return Math.hypot(this.x, this.y, this.z); }
  }

  class Object3D {
    constructor() {
      this.name = '';
      this.type = 'Object3D';
      this.children = [];
      this.parent = null;
      this.userData = {};
      this.visible = true;
      this.renderOrder = 0;
      this.position = new Vector3();
      this.rotation = new Vector3();
      this.scale = new Vector3(1, 1, 1);
    }
    add(...objects) {
      objects.forEach((object) => { if (object) { object.parent = this; this.children.push(object); } });
      return this;
    }
    remove(object) {
      this.children = this.children.filter((child) => child !== object);
      return this;
    }
    clear() { this.children = []; }
    traverse(callback) {
      callback(this);
      this.children.forEach((child) => child.traverse(callback));
    }
    updateMatrixWorld() {}
    getObjectByName(name) {
      let found = null;
      this.traverse((object) => { if (!found && object.name === name) found = object; });
      return found;
    }
  }

  class Mesh extends Object3D {
    constructor(geometry, material) {
      super();
      this.isMesh = true;
      this.type = 'Mesh';
      this.geometry = geometry;
      this.material = material;
      this.uuid = 'mesh-fixture-uuid';
    }
  }

  class Material {
    constructor(options = {}) {
      Object.assign(this, {
        transparent: false,
        opacity: 1,
        depthWrite: true,
        polygonOffset: false,
        wireframe: false,
        clippingPlanes: null,
        clipShadows: false
      }, options);
      this.emissive = { setHex() {}, set() {} };
    }
    dispose() {}
  }

  class Color {
    constructor(value) { this.value = value; }
    copy(other) { this.value = other.value; return this; }
  }

  class Box3 {
    constructor() { this.min = new Vector3(); this.max = new Vector3(); this.empty = true; }
    set(min, max) { this.min.copy(min); this.max.copy(max); this.empty = false; return this; }
    setFromObject(object) {
      this.empty = true;
      this.min.set(Infinity, Infinity, Infinity);
      this.max.set(-Infinity, -Infinity, -Infinity);
      object.traverse((child) => {
        if (!child.isMesh) return;
        const { x, y, z } = child.position;
        this.min.set(Math.min(this.min.x, x - 9), Math.min(this.min.y, y), Math.min(this.min.z, z - 7.5));
        this.max.set(Math.max(this.max.x, x + 9), Math.max(this.max.y, y + 3), Math.max(this.max.z, z + 7.5));
        this.empty = false;
      });
      return this;
    }
    clone() {
      const copy = new Box3();
      copy.min.copy(this.min); copy.max.copy(this.max); copy.empty = this.empty;
      return copy;
    }
    union(other) {
      if (other.empty) return this;
      if (this.empty) return this.set(other.min, other.max);
      this.min.set(Math.min(this.min.x, other.min.x), Math.min(this.min.y, other.min.y), Math.min(this.min.z, other.min.z));
      this.max.set(Math.max(this.max.x, other.max.x), Math.max(this.max.y, other.max.y), Math.max(this.max.z, other.max.z));
      return this;
    }
    isEmpty() { return this.empty; }
    getCenter(target) {
      return target.set((this.min.x + this.max.x) / 2, (this.min.y + this.max.y) / 2, (this.min.z + this.max.z) / 2);
    }
    getSize(target) {
      return target.set(this.max.x - this.min.x, this.max.y - this.min.y, this.max.z - this.min.z);
    }
  }

  class GridHelper extends Object3D {
    constructor() { super(); this.material = { transparent: false, opacity: 1 }; }
  }

  class Box3Helper extends Object3D {
    constructor(box) { super(); this.box = box || new Box3(); }
  }

  class Plane {
    constructor() { this.normal = new Vector3(); this.constant = 0; }
    setFromNormalAndCoplanarPoint(normal, point) {
      this.normal.copy(normal);
      this.constant = -(normal.x * point.x + normal.y * point.y + normal.z * point.z);
      return this;
    }
  }

  class BufferGeometry {
    setFromPoints() { return this; }
    dispose() {}
  }

  class SpriteMaterial extends Material {}
  class Sprite extends Object3D {}

  return {
    Object3D,
    Scene: class Scene extends Object3D {},
    Group: class Group extends Object3D {},
    Mesh,
    MeshStandardMaterial: Material,
    MeshBasicMaterial: Material,
    LineBasicMaterial: Material,
    Line: class Line extends Object3D {},
    LineSegments: class LineSegments extends Object3D {},
    HemisphereLight: class HemisphereLight extends Object3D {},
    DirectionalLight: class DirectionalLight extends Object3D {
      constructor() {
        super();
        this.castShadow = false;
        this.target = new Object3D();
        this.shadow = {
          mapSize: { set() {} },
          camera: { updateProjectionMatrix() {} },
          bias: 0,
          normalBias: 0
        };
      }
    },
    PerspectiveCamera: class PerspectiveCamera extends Object3D {
      constructor() { super(); this.fov = 50; this.aspect = 1; this.near = 0.05; this.far = 5000; }
      updateProjectionMatrix() {}
      lookAt() {}
    },
    WebGLRenderer: class WebGLRenderer {
      constructor() {
        this.domElement = globalThis.document.createElement('div');
        this.shadowMap = {};
      }
      setPixelRatio() {}
      setSize() {}
      setAnimationLoop() {}
      render() {}
      dispose() {}
    },
    Raycaster: class Raycaster {
      setFromCamera() {}
      intersectObjects() { return []; }
    },
    Vector2: class Vector2 {
      constructor(x = 0, y = 0) { this.x = x; this.y = y; }
    },
    Vector3,
    Box3,
    Color,
    GridHelper,
    Box3Helper,
    Plane,
    BufferGeometry,
    CanvasTexture: class CanvasTexture { constructor() { this.colorSpace = null; } dispose() {} },
    Sprite,
    SpriteMaterial,
    PlaneGeometry: class { dispose() {} },
    BoxGeometry: class { dispose() {} },
    SphereGeometry: class { dispose() {} },
    ShapeGeometry: class { rotateX() {} dispose() {} },
    EdgesGeometry: class { dispose() {} },
    Shape: class {},
    MathUtils: {
      clamp: (value, min, max) => Math.max(min, Math.min(max, value)),
      degToRad: (degrees) => (degrees * Math.PI) / 180
    },
    SRGBColorSpace: 'SRGBColorSpace',
    PCFSoftShadowMap: 'PCFSoftShadowMap',
    DoubleSide: 'DoubleSide',
    BackSide: 'BackSide',
    RepeatWrapping: 'RepeatWrapping'
  };
});

jest.mock('three/examples/jsm/controls/OrbitControls', () => ({
  OrbitControls: class OrbitControls {
    constructor() {
      this.target = {
        x: 0,
        y: 0,
        z: 0,
        set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; },
        copy(other) { this.x = other.x; this.y = other.y; this.z = other.z; return this; }
      };
    }
    update() {}
    addEventListener() {}
    removeEventListener() {}
    dispose() {}
  }
}));
jest.mock('./i18n/ui', () => ({ tr: (value) => value }));
jest.mock('./bim/stageEnvironment', () => ({
  addStageEnvironment: () => ({
    refreshTheme() {},
    setTileSize() {},
    showSiteImagery: () => Promise.resolve(),
    dispose() {}
  })
}));
jest.mock('./bim/siteCoordinates', () => ({
  disposeGroundMarker() {},
  formatLatLng: () => '',
  groundMarker: () => ({ userData: {}, position: { set() {} }, visible: true, scale: { set() {} } }),
  groundPointFromEvent: () => null,
  placeGroundMarker() {},
  sitePointFromTwin: () => ({ lat: 8.98, lon: 38.75 }),
  stagePointToMetres: () => ({ eastM: 0, northM: 0 }),
  latLngFromStageMetres: () => null
}));
jest.mock('./bim/structuralAssemblies', () => ({
  applyInspectMode() {},
  assemblyKindForIfcType: () => null,
  assemblyKindForLayer: () => null,
  buildAssembly: () => null,
  buildCadBuilding: () => ({ storeys: [], totals: {}, rows: [], notes: [] }),
  disposeAssemblies() {},
  disposeCadBuilding() {},
  refreshStructuralTheme() {}
}));
jest.mock('./bim/themeTokens', () => ({
  readBimSteel: (fallback) => fallback
}));
jest.mock('./bim/cadStructure', () => ({
  DWG_NOTICE: '',
  cadStructureLabel: () => '',
  isDwgFile: () => false,
  readCadStructure: () => Promise.resolve({})
}));
jest.mock('./bim/twinModel', () => ({
  twinModelKind: (fileName) => {
    const name = String(fileName || '');
    if (/\.ifc$/i.test(name)) return 'ifc';
    if (/\.(glb|gltf)$/i.test(name)) return 'gltf';
    return null;
  },
  twinModelUrl: (projectId, modelId) => `/api/gis/georeferencing/${projectId}/model/${modelId}/file`
}));
jest.mock('./bim/gltfFile', () => ({
  GLB_BROWSER_LIMIT_BYTES: 1000000,
  isGltfFileName: (name) => /\.(glb|gltf)$/i.test(String(name || '')),
  tooLargeMessage: () => ''
}));
jest.mock('./bim/gltfLoader', () => ({
  gltfTextureWarning: () => Promise.resolve(''),
  parseGltfBuffer: () => Promise.resolve({ scene: globalThis.__bimViewerSavedScene })
}));
jest.mock('./bim/ifcGeometry', () => ({
  colourForType: () => ({ color: '#94A3B8' }),
  geometryFromPlacedGeometry: () => null
}));

import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import * as THREE from 'three';
import BimViewer, { projectStoreyCount } from './BimViewer';

const TWIN_PAYLOAD = {
  mode: 'ifc',
  project: { id: 1, name: 'NEFAS SILK MIXED-USE G+6', totalStoreys: 7, typicalStoreyHeightM: 3.2 },
  model: { id: 9, fileName: 'nefas-silk-building.gltf' },
  totals: { storeys: 7 },
  storeys: [0, 1, 2, 3, 4, 5, 6].map((index) => ({ storeyIndex: index, name: index === 0 ? 'G' : `G+${index}` }))
};

let container;
let root;
let realFetch;
let modelFetchCalls;

function makeSavedScene() {
  const scene = new THREE.Group();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(10, 20, 10), new THREE.MeshStandardMaterial());
  mesh.name = 'tower';
  scene.add(mesh);
  return scene;
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.__bimViewerSavedScene = makeSavedScene();
  modelFetchCalls = [];

  realFetch = global.fetch;
  global.fetch = (url, options) => {
    const href = String(url);
    if (href.includes('/api/projects/1/twin')) {
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(TWIN_PAYLOAD) });
    }
    if (href.includes('/model/9/file')) {
      modelFetchCalls.push({ url: href, options });
      return Promise.resolve({
        ok: true,
        status: 200,
        arrayBuffer: () => Promise.resolve(new ArrayBuffer(32)),
        json: () => Promise.resolve({})
      });
    }
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) });
  };

  // jsdom has no ResizeObserver, and the viewer watches its host size.
  global.ResizeObserver = class ResizeObserver {
    observe() {}
    disconnect() {}
  };

  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  global.fetch = realFetch;
  delete globalThis.__bimViewerSavedScene;
});

test('project levels set the storey count, with the title as fallback', () => {
  expect(projectStoreyCount(TWIN_PAYLOAD)).toBe(7);
  expect(projectStoreyCount({ project: { name: 'Depot G+3' } })).toBe(4);
  expect(projectStoreyCount({ project: { totalStoreys: 5 }, storeys: [1, 2, 3, 4, 5] })).toBe(5);
  expect(projectStoreyCount({})).toBe(1);
});

test('the active project model loads by itself and fills the storey count', async () => {
  await act(async () => {
    root.render(<BimViewer token="test-token" projectId={1} activeProject={{ id: 1, name: 'NEFAS SILK MIXED-USE G+6' }} />);
  });

  // Let the twin fetch, the model fetch and the glTF state updates settle.
  for (let i = 0; i < 6; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }

  // The saved model is requested with the user's token, without a file picker.
  expect(modelFetchCalls).toHaveLength(1);
  expect(modelFetchCalls[0].url).toContain('/api/gis/georeferencing/1/model/9/file');
  expect(modelFetchCalls[0].options.headers.Authorization).toBe('Bearer test-token');

  // The viewer now reports the saved model instead of "nothing loaded".
  const text = container.textContent;
  expect(text).toContain('nefas-silk-building.gltf');
  expect(text).toContain('imported from glTF');
  expect(text).not.toContain('geometry: nothing loaded');

  // The storey field follows the project's 7 levels, not the old fixed 3.
  const storeyInput = container.querySelector('input[type="number"]');
  expect(storeyInput.value).toBe('7');
});
