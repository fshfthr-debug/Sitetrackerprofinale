// Regression test for the 4D progress stage: when the linked model arrives after the scene is
// built, the floors must take the current progress colours (solid, amber active, wireframe).
// Without the post-load visual-state call, every loaded floor stays solid concrete.
//
// three.js ships ES modules that Jest in this project cannot load, so a small stand-in is used.
// The test still runs the real TwinProgressStage component and the real progress maths.
jest.mock('three', () => {
  class Vector3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    copy(other) { this.x = other.x; this.y = other.y; this.z = other.z; return this; }
    clone() { return new Vector3(this.x, this.y, this.z); }
    add(other) { this.x += other.x; this.y += other.y; this.z += other.z; return this; }
    sub(other) { this.x -= other.x; this.y -= other.y; this.z -= other.z; return this; }
    multiplyScalar(value) { this.x *= value; this.y *= value; this.z *= value; return this; }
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
      objects.forEach((object) => { object.parent = this; this.children.push(object); });
      return this;
    }
    remove(object) {
      this.children = this.children.filter((child) => child !== object);
      return this;
    }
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
    }
  }

  class Material {
    constructor(options = {}) {
      Object.assign(this, {
        transparent: false,
        opacity: 1,
        depthWrite: true,
        polygonOffset: false,
        wireframe: false
      }, options);
    }
    dispose() {}
  }

  class Color {
    constructor(value) { this.value = value; }
    copy(other) { this.value = other.value; return this; }
  }

  class Box3 {
    constructor() { this.min = new Vector3(); this.max = new Vector3(); this.empty = true; }
    // Meshes in this test stand on their own origin, so min.y is the mesh's height.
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
    isEmpty() { return this.empty; }
    getCenter(target) {
      return target.set((this.min.x + this.max.x) / 2, (this.min.y + this.max.y) / 2, (this.min.z + this.max.z) / 2);
    }
    getSize(target) {
      return target.set(this.max.x - this.min.x, this.max.y - this.min.y, this.max.z - this.min.z);
    }
  }

  return {
    Object3D,
    Scene: class Scene extends Object3D {},
    Group: class Group extends Object3D {},
    Mesh,
    MeshStandardMaterial: Material,
    MeshBasicMaterial: Material,
    LineBasicMaterial: Material,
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
      updateProjectionMatrix() {}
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
    OrbitControls: class OrbitControls {
      constructor() { this.target = new Vector3(); }
      update() {}
      addEventListener() {}
      removeEventListener() {}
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
    PlaneGeometry: class { dispose() {} },
    BoxGeometry: class { dispose() {} },
    SphereGeometry: class { dispose() {} },
    ShapeGeometry: class { rotateX() {} dispose() {} },
    EdgesGeometry: class { dispose() {} },
    Shape: class {},
    MathUtils: { clamp: (value, min, max) => Math.max(min, Math.min(max, value)) },
    SRGBColorSpace: 'SRGBColorSpace',
    PCFSoftShadowMap: 'PCFSoftShadowMap',
    DoubleSide: 'DoubleSide',
    BackSide: 'BackSide',
    RepeatWrapping: 'RepeatWrapping'
  };
});

jest.mock('three/examples/jsm/controls/OrbitControls', () => ({
  OrbitControls: class OrbitControls {
    constructor() { this.target = { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }, copy(other) { this.x = other.x; this.y = other.y; this.z = other.z; return this; } }; }
    update() {}
    addEventListener() {}
    removeEventListener() {}
    dispose() {}
  }
}));
jest.mock('../i18n/ui', () => ({ tr: (value) => value }));
jest.mock('../device', () => ({ useDevice: () => 'desktop', DEVICE_PHONE: 'phone' }));
jest.mock('../shell/syncStatus', () => ({ clearPendingEdit() {}, registerPendingEdit() {} }));
jest.mock('../ui/Icon', () => () => null);
jest.mock('../ui/FullScreenButton', () => () => null);
jest.mock('../lib/coords', () => ({
  UTM37N_LABEL: 'UTM 37N',
  clearLockedCoordinate() {},
  copyCoordinateText: () => Promise.resolve(true),
  formatLatLngPoint: () => '',
  formatUtm37N: () => '',
  setBuildingAnchor: () => Promise.resolve(),
  setHoverCoordinate() {},
  setLockedCoordinate() {},
  showToast() {}
}));
jest.mock('./siteImagery', () => ({ GROUND_IMAGERY_ATTRIBUTION: '' }));
jest.mock('./stageEnvironment', () => ({
  addStageEnvironment: () => ({
    refreshTheme() {},
    setTileSize() {},
    showSiteImagery: () => Promise.resolve(),
    dispose() {}
  })
}));
jest.mock('./surveyGround', () => ({
  SURVEY_CRS: 'EPSG:32637',
  addSurveyGround: () => ({ refreshTheme() {}, dispose() {} }),
  formatDatum: () => ''
}));
jest.mock('./siteCoordinates', () => ({
  disposeGroundMarker() {},
  formatLatLng: () => '',
  groundMarker: () => ({ userData: {}, position: { set() {} } }),
  groundPointFromEvent: () => null,
  latLngFromStageMetres: () => null,
  placeGroundMarker() {},
  sitePointFromTwin: () => ({ lat: 8.98, lon: 38.75 }),
  stagePointToMetres: () => ({ eastM: 0, northM: 0 })
}));
jest.mock('./twinModel', () => ({
  TWIN_MODEL_SPAN: 18,
  twinModelUrl: () => '/model',
  loadTwinModelWithConversion: () => Promise.resolve(globalThis.__twinProgressLoadedModel)
}));
jest.mock('./structuralAssemblies', () => ({
  TRADE_STAGES: [
    { key: 'foundation', name: 'Foundation / steel rebar' },
    { key: 'concrete', name: 'Formwork & concrete' },
    { key: 'steel-masonry', name: 'Structural steel / masonry' },
    { key: 'finishes', name: 'Finishes' }
  ],
  applyInspectMode() {},
  applyTradeStage() {},
  buildCadBuilding: () => ({ storeys: [] }),
  buildFootprintStorey: () => ({ group: null, quantities: {} }),
  disposeCadBuilding() {},
  refreshStructuralTheme() {},
  structuralTakeoffRows: () => [],
  takeoffCsv: () => ''
}));
jest.mock('./themeTokens', () => ({
  readBimConcrete: (fallback) => fallback,
  readBimSteel: (fallback) => fallback,
  readThemeToken: (name, fallback) => fallback
}));
jest.mock('./cadStructure', () => ({
  DWG_NOTICE: '',
  cadStructureLabel: () => '',
  isDwgFile: () => false,
  readCadStructure: () => Promise.resolve({})
}));

import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import * as THREE from 'three';
import TwinProgressStage from './TwinProgressStage';

// 18 m x 15 m footprint around Addis Ababa.
const LAT = 8.98;
const LNG = 38.75;
const D_LAT = 7.5 / 111319.49;
const D_LNG = 9 / (111319.49 * Math.cos((LAT * Math.PI) / 180));

const TWIN_PAYLOAD = {
  mode: 'ifc',
  project: {
    id: 1,
    name: 'Test building',
    totalStoreys: 3,
    typicalStoreyHeightM: 3,
    footprintGeojson: {
      type: 'Polygon',
      coordinates: [[
        [LNG - D_LNG, LAT - D_LAT],
        [LNG + D_LNG, LAT - D_LAT],
        [LNG + D_LNG, LAT + D_LAT],
        [LNG - D_LNG, LAT + D_LAT],
        [LNG - D_LNG, LAT - D_LAT]
      ]]
    }
  },
  model: { id: 7, fileName: 'building.ifc' },
  placement: null,
  timeline: [],
  storeys: [
    { id: 1, storeyIndex: 0, name: 'G', elevationM: 0, completionPct: 100, status: 'completed' },
    { id: 2, storeyIndex: 1, name: 'G+1', elevationM: 3, completionPct: 40, status: 'in_progress' },
    { id: 3, storeyIndex: 2, name: 'G+2', elevationM: 6, completionPct: 0, status: 'not_started' }
  ]
};

function makeLoadedModel() {
  const group = new THREE.Group();
  const floors = [0, 3, 6].map((height, index) => {
    const base = new THREE.MeshStandardMaterial({ color: '#94A3B8' });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(10, 3, 10), base);
    mesh.name = `floor-${index}`;
    mesh.position.y = height;
    group.add(mesh);
    return { mesh, base };
  });
  return { group, floors, sizeMetres: { width: 18, depth: 15, height: 9 }, dispose() {} };
}

let container;
let root;
let loaded;
let realFetch;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  loaded = makeLoadedModel();
  globalThis.__twinProgressLoadedModel = loaded;

  realFetch = global.fetch;
  global.fetch = (url) => {
    const href = String(url);
    if (href.includes('/twin')) {
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(TWIN_PAYLOAD) });
    }
    if (href.includes('/auth/me')) {
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ role: 'admin' }) });
    }
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) });
  };

  // jsdom has no ResizeObserver, and the stage watches its host size.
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
  delete globalThis.__twinProgressLoadedModel;
});

test('loaded model floors take the amber active and wireframe future states', async () => {
  await act(async () => {
    root.render(<TwinProgressStage token="test-token" projectId={1} projectName="Test building" />);
  });

  // Let the twin fetch, the model load promise and the resulting state updates settle.
  for (let i = 0; i < 5; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }

  const [ground, active, future] = loaded.floors;
  expect(loaded.group.children).toHaveLength(3);

  // Ground is complete: it keeps its solid concrete material.
  expect(ground.mesh.material).toBe(ground.base);

  // G+1 is in progress: it must be the translucent amber material, not the solid base.
  expect(active.mesh.material).not.toBe(active.base);
  expect(active.mesh.material.transparent).toBe(true);
  expect(active.mesh.material.opacity).toBeCloseTo(0.55, 5);
  expect(active.mesh.material.depthWrite).toBe(false);
  expect(active.mesh.material.wireframe).toBe(false);

  // G+2 has not started: it must be the wireframe future material.
  expect(future.mesh.material).not.toBe(future.base);
  expect(future.mesh.material.wireframe).toBe(true);
});
