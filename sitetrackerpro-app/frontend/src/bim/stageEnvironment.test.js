// A small stand-in for three.js. The real package ships ES modules that Jest in this project
// cannot load, and this test only needs the mesh properties that decide draw order.
jest.mock('three', () => {
  class Object3D {
    constructor() {
      this.name = '';
      this.children = [];
      this.parent = null;
      this.renderOrder = 0;
      this.position = {
        x: 0, y: 0, z: 0,
        set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; },
        copy(other) { this.x = other.x; this.y = other.y; this.z = other.z; return this; }
      };
      this.rotation = {
        x: 0, y: 0, z: 0,
        set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
      };
      this.scale = {
        x: 1, y: 1, z: 1,
        set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
      };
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
    getObjectByName(name) {
      let found = null;
      this.traverse((object) => { if (!found && object.name === name) found = object; });
      return found;
    }
  }

  class Mesh extends Object3D {
    constructor(geometry, material) {
      super();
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
        polygonOffsetFactor: 0,
        polygonOffsetUnits: 0,
        wireframe: false
      }, options);
    }
    dispose() {}
  }

  class Texture {
    constructor() {
      this.anisotropy = 1;
      this.needsUpdate = false;
      this.repeat = { x: 1, y: 1, set(x, y) { this.x = x; this.y = y; } };
    }
    dispose() {}
  }

  class Color {
    constructor(value) { this.value = value; }
    copy() { return this; }
    lerp() { return this; }
  }

  class FogExp2 {
    constructor(color, density) {
      this.isFogExp2 = true;
      this.color = new Color(color);
      this.density = density;
    }
  }

  return {
    Object3D,
    Scene: Object3D,
    Group: Object3D,
    Mesh,
    MeshStandardMaterial: Material,
    MeshBasicMaterial: Material,
    ShaderMaterial: Material,
    LineBasicMaterial: Material,
    PlaneGeometry: class { dispose() {} },
    BoxGeometry: class { dispose() {} },
    SphereGeometry: class { dispose() {} },
    CanvasTexture: class extends Texture { constructor(canvas) { super(); this.canvas = canvas; } },
    Color,
    FogExp2,
    Vector3: class {},
    MathUtils: { clamp: (value, min, max) => Math.max(min, Math.min(max, value)) },
    RepeatWrapping: 'RepeatWrapping',
    SRGBColorSpace: 'SRGBColorSpace',
    BackSide: 'BackSide',
    DoubleSide: 'DoubleSide'
  };
});

import * as THREE from 'three';
import { addStageEnvironment } from './stageEnvironment';

// The satellite tiles are fetched over the network. Return a ready-made patch so the test
// checks how the ground is drawn next to the building, not tile loading.
jest.mock('./siteImagery', () => ({
  GROUND_IMAGERY_TILES: 5,
  GROUND_IMAGERY_ZOOM: 18,
  loadSiteImagery: () => Promise.resolve({
    texture: { anisotropy: 1, needsUpdate: false, dispose: () => {} },
    offsetM: [0, 0],
    extentM: 140
  })
}));

// jsdom has no 2D canvas. The land texture generator only needs a context that accepts
// drawing calls, so a silent stand-in is enough.
const fakeContext = new Proxy({}, {
  get: (target, key) => {
    if (key in target) return target[key];
    return () => {};
  },
  set: (target, key, value) => {
    target[key] = value;
    return true;
  }
});

let realCreateElement;
// react-scripts resets mocks before each test, so this stand-in is set up each time.
beforeEach(() => {
  realCreateElement = document.createElement.bind(document);
  jest.spyOn(document, 'createElement').mockImplementation((tag) => (
    tag === 'canvas'
      ? { width: 0, height: 0, getContext: () => fakeContext }
      : realCreateElement(tag)
  ));
});

afterEach(() => {
  if (realCreateElement) document.createElement = realCreateElement;
});

test('satellite ground is drawn before the building active and wireframe levels', async () => {
  const scene = new THREE.Scene();
  const stage = addStageEnvironment(scene);

  // The building levels TwinProgressStage makes: translucent amber active level and
  // wireframe future levels. Both are transparent and do not write depth, so they are drawn
  // in the transparent pass.
  const activeLevel = new THREE.Mesh(
    new THREE.BoxGeometry(10, 3, 10),
    new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.55, depthWrite: false })
  );
  activeLevel.position.y = 1.5;
  const futureLevel = new THREE.Mesh(
    new THREE.BoxGeometry(10, 3, 10),
    new THREE.MeshStandardMaterial({ wireframe: true, transparent: true, opacity: 0.34, depthWrite: false })
  );
  futureLevel.position.y = 4.5;
  scene.add(activeLevel, futureLevel);

  await stage.showSiteImagery({ lat: 8.98, lng: 38.75, spanM: 140 });

  const imagery = scene.getObjectByName('stage-ground-imagery');
  expect(imagery).toBeTruthy();
  expect(imagery.material.transparent).toBe(true);

  // Three.js draws transparent objects by renderOrder, lowest first. If the ground is not
  // drawn before the levels, it paints over them and hides the building.
  expect(imagery.renderOrder).toBeLessThan(activeLevel.renderOrder);
  expect(imagery.renderOrder).toBeLessThan(futureLevel.renderOrder);
  expect(imagery.renderOrder).toBeLessThanOrEqual(0);

  // The ground must also sit behind the building in depth and never z-fight with the land.
  expect(imagery.material.depthWrite).toBe(false);
  expect(imagery.material.polygonOffset).toBe(true);
  expect(imagery.material.polygonOffsetFactor).toBeLessThan(0);
  expect(imagery.material.polygonOffsetUnits).toBeLessThan(0);
  expect(imagery.position.y).toBeLessThan(0);
  expect(stage.land.position.y).toBeLessThan(imagery.position.y);

  stage.dispose();
});
