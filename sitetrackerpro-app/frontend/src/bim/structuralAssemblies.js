import * as THREE from 'three';
import { readBimConcrete, readBimSteel, readThemeToken } from './themeTokens';

// ---------------------------------------------------------------------------
// Parametric structural assemblies for the 3D viewers.
//
// Everything here is built from a handful of real dimensions in metres: a pad
// footing has a pad size and a thickness, a column has a section and a height, a
// steel beam has a profile name and a span. The same numbers give the mesh and
// the quantity, so the m³ of concrete and the kg of steel a screen reports are
// the numbers the geometry was drawn from — not a separate estimate.
//
// A CAD layer (COLS, BEAM, SLAB, WALL, STEEL …) and an IFC class (IfcColumn,
// IfcBeam, IfcMember, IfcSlab, IfcWall, IfcReinforcingBar …) both resolve to one
// of the assembly kinds below, so a drawing and a model of the same building are
// drawn with the same parts.
// ---------------------------------------------------------------------------

/** The four trade stages one storey is built in, in the order they happen. */
export const TRADE_STAGES = [
  { key: 'foundation', name: 'Foundation / steel rebar' },
  { key: 'concrete', name: 'Formwork & concrete' },
  { key: 'steel-masonry', name: 'Structural steel / masonry' },
  { key: 'finishes', name: 'Finishes' }
];

const KIND_STAGE = {
  'pad-footing': 0,
  'rebar-cage': 0,
  'rc-column': 1,
  'rc-beam': 1,
  'ribbed-slab': 1,
  'steel-beam': 2,
  'hcb-wall': 2,
  'curtain-wall': 3,
  'roof-penthouse': 1,
  'arcade-arch': 1,
  'balcony-rail': 3
};

/** The trade stage (0–3) an assembly kind belongs to. */
export const tradeStageIndex = (kind) => (KIND_STAGE[kind] == null ? 3 : KIND_STAGE[kind]);

/** The assembly kind a CAD layer name maps to, or null for a layer that is not structural. */
export function assemblyKindForLayer(layerName) {
  const name = String(layerName || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!name) return null;
  if (/REBAR|REIN|REBAR|BARS/.test(name)) return 'rebar-cage';
  if (/FOOT|FND|FOUND|PAD|PILE|RAFT/.test(name)) return 'pad-footing';
  // Steel is tested before the concrete members: a "STEEL BEAM" layer is a steel beam.
  if (/STEEL|STL|IBEAM|IPE|HEB|IPE|MEMBER|TRUSS|COLUMNSTEEL/.test(name)) return 'steel-beam';
  if (/COLS?|CLM|COLUMN|PILLAR/.test(name)) return 'rc-column';
  if (/BEAM|BM|GIRDER/.test(name)) return 'rc-beam';
  if (/SLAB|FLOOR|SOG|DECK/.test(name)) return 'ribbed-slab';
  if (/WALL|HCB|MASON|BRICK|PARTITION|INFILL/.test(name)) return 'hcb-wall';
  if (/GLAZ|CURTAIN|FACADE|WINDOW|GLASS/.test(name)) return 'curtain-wall';
  return null;
}

/** The assembly kind an IFC class maps to, or null for a class that is detail, not structure. */
export function assemblyKindForIfcType(type) {
  const name = String(type || '').replace(/^Ifc/i, '');
  const table = {
    Column: 'rc-column',
    ColumnStandardCase: 'rc-column',
    Beam: 'rc-beam',
    BeamStandardCase: 'rc-beam',
    Member: 'steel-beam',
    MemberStandardCase: 'steel-beam',
    Plate: 'steel-beam',
    Slab: 'ribbed-slab',
    SlabStandardCase: 'ribbed-slab',
    Wall: 'hcb-wall',
    WallStandardCase: 'hcb-wall',
    ReinforcingBar: 'rebar-cage',
    ReinforcingMesh: 'rebar-cage',
    Tendon: 'rebar-cage',
    Footing: 'pad-footing',
    Pile: 'pad-footing',
    CurtainWall: 'curtain-wall',
    Window: 'curtain-wall'
  };
  return table[name] || table[name.replace(/StandardCase$/, '')] || null;
}

// ---------------------------------------------------------------- materials --

const MATERIAL_SPECS = {
  concrete: { color: 0x94a3b8, roughness: 0.88, metalness: 0.02 },
  rebar: { color: 0x38bdf8, roughness: 0.5, metalness: 0.85 },
  structuralSteel: { color: 0x38bdf8, roughness: 0.36, metalness: 0.92 },
  hcb: { color: 0xd9d2c3, roughness: 0.95, metalness: 0.0 },
  mullion: { color: 0x38bdf8, roughness: 0.34, metalness: 0.9 },
  glass: { color: 0x9fc4d6, roughness: 0.06, metalness: 0.2, transparent: true, opacity: 0.42, depthWrite: false },
  railing: { color: 0x3f4b5a, roughness: 0.4, metalness: 0.8 },
  formwork: { color: 0xc08a4e, roughness: 0.9, metalness: 0.0 }
};

// Which materials follow the semantic engineering tokens.
const TOKEN_MATERIALS = {
  concrete: () => readBimConcrete('#94A3B8'),
  rebar: () => readBimSteel('#38BDF8'),
  structuralSteel: () => readBimSteel('#38BDF8'),
  mullion: () => readBimSteel('#38BDF8'),
  glass: () => readBimSteel('#38BDF8')
};

const materialCache = new Map();

/** One shared PBR material per name. Shared so a toggle costs one flag change, not one clone per mesh. */
export function structuralMaterial(name) {
  if (!materialCache.has(name)) {
    const key = MATERIAL_SPECS[name] ? name : 'concrete';
    const spec = MATERIAL_SPECS[key];
    const tokenColour = TOKEN_MATERIALS[key] ? TOKEN_MATERIALS[key]() : null;
    materialCache.set(name, new THREE.MeshStandardMaterial({ ...spec, ...(tokenColour ? { color: new THREE.Color(tokenColour) } : {}) }));
    if (key !== name) materialCache.set(key, materialCache.get(name));
  }
  return materialCache.get(name);
}

/** Re-read the theme tokens after Dark/Light switches and update cached materials. */
export function refreshStructuralTheme() {
  const steel = new THREE.Color(readBimSteel('#38BDF8'));
  const concrete = new THREE.Color(readBimConcrete('#94A3B8'));
  ['concrete'].forEach((name) => {
    const material = materialCache.get(name);
    if (material && material.color) {
      material.color.copy(concrete);
      material.needsUpdate = true;
    }
  });
  ['rebar', 'structuralSteel', 'mullion', 'glass'].forEach((name) => {
    const material = materialCache.get(name);
    if (material && material.color) {
      material.color.copy(steel);
      material.needsUpdate = true;
    }
  });
  // The rebar highlight reads the active steel token too.
  const rebar = materialCache.get('rebar');
  if (rebar && rebar.emissive && rebar.emissiveIntensity !== undefined) {
    const highlight = new THREE.Color(readThemeToken('--bim-steel', '#38BDF8'));
    if (rebar.userData && rebar.userData.rebarInspect) rebar.emissive.copy(highlight).multiplyScalar(0.22);
    rebar.needsUpdate = true;
  }
}

/** 'solid', 'xray' (see the concrete, see the steel) or 'rebar' (steel only). */
export function applyInspectMode(root, mode = 'solid') {
  const concrete = structuralMaterial('concrete');
  const xray = mode === 'xray';
  const rebarOnly = mode === 'rebar';
  concrete.transparent = xray || rebarOnly;
  concrete.opacity = rebarOnly ? 0 : (xray ? 0.18 : 1);
  concrete.depthWrite = !(xray || rebarOnly);
  concrete.needsUpdate = true;
  const rebar = structuralMaterial('rebar');
  rebar.userData = { ...(rebar.userData || {}), rebarInspect: rebarOnly };
  rebar.emissive = new THREE.Color(rebarOnly ? readBimSteel('#38BDF8') : '#000000');
  rebar.emissiveIntensity = rebarOnly ? 0.22 : 1;
  rebar.needsUpdate = true;
  if (!root) return;
  root.traverse((object) => {
    if (object.userData && object.userData.role === 'concrete') object.visible = !rebarOnly;
  });
}

// -------------------------------------------------------------------- maths --

const BAR_UNIT_MASS = { 12: 0.888, 16: 1.578, 20: 2.466, 25: 3.854 };
const barMassPerMetre = (diameter) => BAR_UNIT_MASS[diameter] || (Math.PI * (diameter / 2000) ** 2) * 7850;

/** Steel profiles: depth, flange width, web thickness, flange thickness, mass per metre. */
export const STEEL_PROFILES = {
  IPE200: { h: 0.2, b: 0.1, tw: 0.0056, tf: 0.0085, kgPerM: 22.4 },
  IPE240: { h: 0.24, b: 0.12, tw: 0.0062, tf: 0.0098, kgPerM: 30.7 },
  IPE300: { h: 0.3, b: 0.15, tw: 0.0071, tf: 0.0107, kgPerM: 42.2 },
  IPE400: { h: 0.4, b: 0.18, tw: 0.0086, tf: 0.0135, kgPerM: 66.3 },
  HEB200: { h: 0.2, b: 0.2, tw: 0.009, tf: 0.015, kgPerM: 61.3 },
  HEB240: { h: 0.24, b: 0.24, tw: 0.01, tf: 0.017, kgPerM: 83.2 },
  HEB300: { h: 0.3, b: 0.3, tw: 0.011, tf: 0.019, kgPerM: 117 }
};

export function profileMassPerMetre(profile = 'IPE300') {
  return (STEEL_PROFILES[String(profile).toUpperCase()] || STEEL_PROFILES.IPE300).kgPerM;
}

const round = (value, places = 3) => {
  const factor = 10 ** places;
  return Math.round((Number(value) || 0) * factor) / factor;
};

const clamp = (value, low, high) => Math.min(Math.max(value, low), high);

// --------------------------------------------------------------- the pieces --

function assemblyGroup(kind) {
  const group = new THREE.Group();
  group.name = kind;
  group.userData = {
    assemblyKind: kind,
    tradeStage: tradeStageIndex(kind),
    concreteM3: 0,
    steelKg: 0,
    glassM2: 0
  };
  return group;
}

function mark(mesh, role) {
  mesh.userData.role = role;
  return mesh;
}

/** Copy the kind and stage onto every drawable part, so a click or a toggle finds them. */
function seal(group) {
  group.traverse((object) => {
    if (!object.isMesh && !object.isInstancedMesh) return;
    object.userData.assemblyKind = group.userData.assemblyKind;
    if (object.userData.tradeStage === undefined) object.userData.tradeStage = group.userData.tradeStage;
    object.userData.assemblyRoot = group;
    if (object.userData.role === undefined) object.userData.role = 'concrete';
  });
  return group;
}

function extrudeShape(shape, depth, material, bevel) {
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth,
    steps: 1,
    curveSegments: 6,
    bevelEnabled: Boolean(bevel),
    bevelThickness: bevel ? (bevel.thickness ?? 0.02) : 0,
    bevelSize: bevel ? (bevel.size ?? 0.03) : 0,
    bevelSegments: 2
  });
  geometry.computeVertexNormals();
  return new THREE.Mesh(geometry, material);
}

function rectangleShape(width, depth, chamfer = 0) {
  const w = width / 2;
  const d = depth / 2;
  const shape = new THREE.Shape();
  if (chamfer <= 0) {
    shape.moveTo(-w, -d);
    shape.lineTo(w, -d);
    shape.lineTo(w, d);
    shape.lineTo(-w, d);
    shape.closePath();
    return shape;
  }
  const c = Math.min(chamfer, w * 0.4, d * 0.4);
  shape.moveTo(-w + c, -d);
  shape.lineTo(w - c, -d);
  shape.lineTo(w, -d + c);
  shape.lineTo(w, d - c);
  shape.lineTo(w - c, d);
  shape.lineTo(-w + c, d);
  shape.lineTo(-w, d - c);
  shape.lineTo(-w, -d + c);
  shape.closePath();
  return shape;
}

/** A reinforced concrete pad footing, splayed at the base, with its starter bars. */
export function padFooting({ width = 1.8, depth = 1.8, thickness = 0.45, pedestal = 0.4, stage } = {}) {
  const group = assemblyGroup('pad-footing');
  if (stage !== undefined) group.userData.tradeStage = stage;

  const pad = extrudeShape(rectangleShape(width, depth, 0.05), thickness, structuralMaterial('concrete'), { thickness: 0.03, size: 0.05 });
  // The plan shape is drawn in x/z; the extrusion runs up the y axis.
  pad.rotation.x = -Math.PI / 2;
  pad.name = 'pad';
  group.add(mark(pad, 'concrete'));

  if (pedestal > 0) {
    const stub = new THREE.Mesh(new THREE.BoxGeometry(pedestal, pedestal, pedestal), structuralMaterial('concrete'));
    stub.position.y = thickness + pedestal / 2;
    group.add(mark(stub, 'concrete'));
  }

  // Bottom mat: bars both ways, on the pad's underside.
  const mat = rebarCage({
    width: width - 0.14,
    depth: depth - 0.14,
    height: 0.16,
    barDia: 16,
    spacing: 0.16,
    stage: group.userData.tradeStage
  });
  mat.position.y = 0.06;
  group.add(mat);
  group.userData.steelKg += mat.userData.steelKg;
  group.userData.concreteM3 = width * depth * thickness + pedestal ** 3;
  group.userData.meshCount = 3;
  return seal(group);
}

/** A cage of vertical bars and horizontal ties. Ø16 or Ø20 by default. */
export function rebarCage({ width = 0.4, depth = 0.4, height = 3.2, barDia = 16, spacing = 0.15, stage } = {}) {
  const group = assemblyGroup('rebar-cage');
  if (stage !== undefined) group.userData.tradeStage = stage;

  const material = structuralMaterial('rebar');
  const diameter = [12, 16, 20, 25].includes(Number(barDia)) ? Number(barDia) : 16;
  const radius = diameter / 2000;
  const cover = 0.04;
  const outerW = Math.max(width - cover * 2, 0.12);
  const outerD = Math.max(depth - cover * 2, 0.12);
  const barHeight = Math.max(height - cover, 0.1);

  // Vertical bars, spaced evenly around the four faces.
  const positions = [];
  const across = Math.max(2, Math.round(outerW / spacing) + 1);
  const along = Math.max(2, Math.round(outerD / spacing) + 1);
  for (let i = 0; i < across; i += 1) {
    const x = -outerW / 2 + (outerW * i) / (across - 1);
    positions.push([x, -outerD / 2], [x, outerD / 2]);
  }
  for (let j = 1; j < along - 1; j += 1) {
    const z = -outerD / 2 + (outerD * j) / (along - 1);
    positions.push([-outerW / 2, z], [outerW / 2, z]);
  }

  const barGeometry = new THREE.CylinderGeometry(radius, radius, 1, 6);
  const vertical = new THREE.InstancedMesh(barGeometry, material, positions.length);
  const dummy = new THREE.Object3D();
  positions.forEach(([x, z], index) => {
    dummy.position.set(x, barHeight / 2, z);
    dummy.scale.set(1, barHeight, 1);
    dummy.rotation.set(0, 0, 0);
    dummy.updateMatrix();
    vertical.setMatrixAt(index, dummy.matrix);
  });
  vertical.instanceMatrix.needsUpdate = true;
  vertical.name = `bars-${diameter}`;
  group.add(mark(vertical, 'rebar'));

  // Horizontal ties: a rectangle of four straight runs at each spacing up the bar.
  const tieCount = Math.max(1, Math.floor(barHeight / Math.max(spacing * 1.6, 0.12)));
  const tiesAlongX = new THREE.InstancedMesh(new THREE.CylinderGeometry(radius * 0.75, radius * 0.75, 1, 5), material, tieCount * 2);
  const tiesAlongZ = new THREE.InstancedMesh(new THREE.CylinderGeometry(radius * 0.75, radius * 0.75, 1, 5), material, tieCount * 2);
  let indexX = 0;
  let indexZ = 0;
  for (let t = 0; t < tieCount; t += 1) {
    const y = 0.06 + (barHeight - 0.12) * ((t + 1) / (tieCount + 1));
    for (const z of [-outerD / 2, outerD / 2]) {
      dummy.position.set(0, y, z);
      dummy.rotation.set(0, 0, Math.PI / 2);
      dummy.scale.set(1, outerW, 1);
      dummy.updateMatrix();
      tiesAlongX.setMatrixAt(indexX, dummy.matrix);
      indexX += 1;
    }
    for (const x of [-outerW / 2, outerW / 2]) {
      dummy.position.set(x, y, 0);
      dummy.rotation.set(Math.PI / 2, 0, 0);
      dummy.scale.set(1, outerD, 1);
      dummy.updateMatrix();
      tiesAlongZ.setMatrixAt(indexZ, dummy.matrix);
      indexZ += 1;
    }
  }
  tiesAlongX.instanceMatrix.needsUpdate = true;
  tiesAlongZ.instanceMatrix.needsUpdate = true;
  group.add(mark(tiesAlongX, 'rebar'));
  group.add(mark(tiesAlongZ, 'rebar'));

  const verticalLength = positions.length * barHeight;
  const tieLength = tieCount * (outerW + outerD) * 2;
  group.userData.steelKg = (verticalLength + tieLength) * barMassPerMetre(diameter);
  group.userData.barCount = positions.length;
  group.userData.barDia = diameter;
  group.userData.barSpacing = spacing;
  group.userData.concreteM3 = 0;
  return seal(group);
}

/** A cast-in-place RC column: chamfered concrete, its hoop cage inside. */
export function rcColumn({ width = 0.4, depth = 0.4, height = 3.2, rebar = true, barDia = 20, stage } = {}) {
  const group = assemblyGroup('rc-column');
  if (stage !== undefined) group.userData.tradeStage = stage;

  const shaft = extrudeShape(rectangleShape(width, depth, 0.02), height, structuralMaterial('concrete'));
  shaft.rotation.x = -Math.PI / 2;
  shaft.name = 'shaft';
  group.add(mark(shaft, 'concrete'));

  // A 300 mm kicker at the base is what a formwork crew actually sets first.
  const kicker = new THREE.Mesh(
    new THREE.BoxGeometry(width + 0.04, 0.3, depth + 0.04),
    structuralMaterial('formwork')
  );
  kicker.position.y = 0.15;
  kicker.visible = false;
  group.add(kicker);

  if (rebar) {
    const cage = rebarCage({ width, depth, height, barDia, spacing: 0.18, stage: group.userData.tradeStage });
    group.add(cage);
    group.userData.steelKg += cage.userData.steelKg;
    group.userData.barDia = cage.userData.barDia;
  }
  group.userData.concreteM3 = width * depth * height;
  return seal(group);
}

/** A cast-in-place RC beam. Its length runs along local x, its section is width × depth. */
export function rcBeam({ length = 4, width = 0.3, depth = 0.5, rebar = true, barDia = 16, stage } = {}) {
  const group = assemblyGroup('rc-beam');
  if (stage !== undefined) group.userData.tradeStage = stage;

  const shape = new THREE.Shape();
  shape.moveTo(-depth / 2, -width / 2);
  shape.lineTo(depth / 2, -width / 2);
  shape.lineTo(depth / 2, width / 2);
  shape.lineTo(-depth / 2, width / 2);
  shape.closePath();
  // Extrude along +z, then turn the extrusion onto the x axis.
  const body = extrudeShape(shape, length, structuralMaterial('concrete'));
  body.rotation.y = Math.PI / 2;
  body.position.set(-length / 2, 0, 0);
  body.name = 'beam';
  group.add(mark(body, 'concrete'));

  if (rebar) {
    // Two top bars and two bottom bars: the main steel of a beam, run along x.
    const barLength = Math.max(length - 0.1, 0.2);
    const material = structuralMaterial('rebar');
    const radius = barDia / 2000;
    const cover = 0.05;
    const bars = new THREE.InstancedMesh(new THREE.CylinderGeometry(radius, radius, 1, 6), material, 4);
    const dummy = new THREE.Object3D();
    const positions = [
      [width / 2 - cover, depth / 2 - cover],
      [width / 2 - cover, -depth / 2 + cover],
      [-width / 2 + cover, depth / 2 - cover],
      [-width / 2 + cover, -depth / 2 + cover]
    ];
    positions.forEach(([y, z], index) => {
      dummy.position.set(0, y, z);
      dummy.rotation.set(0, 0, Math.PI / 2);
      dummy.scale.set(1, barLength, 1);
      dummy.updateMatrix();
      bars.setMatrixAt(index, dummy.matrix);
    });
    bars.instanceMatrix.needsUpdate = true;
    group.add(mark(bars, 'rebar'));
    group.userData.steelKg += 4 * barLength * barMassPerMetre(barDia);
    group.userData.barDia = barDia;
  }

  group.userData.concreteM3 = length * width * depth;
  return seal(group);
}

/** A structural steel I/H section (IPE or HEB) with baseplates and bolts. Length along x. */
export function steelBeam({ profile = 'IPE300', length = 6, baseplates = true, stage } = {}) {
  const group = assemblyGroup('steel-beam');
  if (stage !== undefined) group.userData.tradeStage = stage;

  const spec = STEEL_PROFILES[String(profile).toUpperCase()] || STEEL_PROFILES.IPE300;
  const { h, b, tw, tf } = spec;

  // The I profile is one closed shape: a single ExtrudeGeometry, not three boxes.
  const shape = new THREE.Shape();
  const halfB = b / 2;
  const halfH = h / 2;
  const halfTw = tw / 2;
  shape.moveTo(-halfTw, -halfH + tf);
  shape.lineTo(halfTw, -halfH + tf);
  shape.lineTo(halfTw, halfH - tf);
  shape.lineTo(halfB, halfH - tf);
  shape.lineTo(halfB, halfH);
  shape.lineTo(-halfB, halfH);
  shape.lineTo(-halfB, halfH - tf);
  shape.lineTo(-halfTw, halfH - tf);
  shape.lineTo(-halfTw, -halfH + tf);
  shape.closePath();

  const web = extrudeShape(shape, length, structuralMaterial('structuralSteel'));
  // Section in x/y, length along z: turn z onto x, leaving the web upright.
  web.rotation.y = Math.PI / 2;
  web.position.set(-length / 2, 0, 0);
  web.name = `profile-${profile}`;
  group.add(mark(web, 'steel'));

  if (baseplates) {
    const plateMaterial = structuralMaterial('structuralSteel');
    [-length / 2 + 0.15, length / 2 - 0.15].forEach((x) => {
      const plate = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.02, b + 0.16), plateMaterial);
      plate.position.set(x, -halfH - 0.01, 0);
      group.add(mark(plate, 'steel'));
    });
    const boltGeometry = new THREE.CylinderGeometry(0.012, 0.012, 0.09, 8);
    const bolts = new THREE.InstancedMesh(boltGeometry, plateMaterial, 8);
    const dummy = new THREE.Object3D();
    let index = 0;
    [-length / 2 + 0.15, length / 2 - 0.15].forEach((x) => {
      [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([sx, sz]) => {
        dummy.position.set(x + sx * 0.1, -halfH - 0.03, sz * (b / 4));
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        bolts.setMatrixAt(index += 1, dummy.matrix);
      });
    });
    bolts.instanceMatrix.needsUpdate = true;
    group.add(mark(bolts, 'steel'));
  }

  group.userData.steelKg = spec.kgPerM * length + (baseplates ? 2 * 0.3 * 0.2 * 0.02 * 7850 : 0);
  group.userData.profile = String(profile).toUpperCase();
  group.userData.concreteM3 = 0;
  return seal(group);
}

/** A ribbed (waffle) floor slab over a plan shape. */
export function ribbedSlab({ shape, areaM2 = 0, thickness = 0.22, ribDepth = 0.25, ribSpacing = 0.6, stage } = {}) {
  const group = assemblyGroup('ribbed-slab');
  if (stage !== undefined) group.userData.tradeStage = stage;
  if (!shape) return seal(group);

  const plate = extrudeShape(shape, thickness, structuralMaterial('concrete'));
  plate.rotation.x = -Math.PI / 2;
  plate.name = 'slab';
  group.add(mark(plate, 'concrete'));

  // Ribs below the plate, running one way, at a real spacing.
  const points = shape.getPoints(4);
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const spanX = Math.max(...xs) - Math.min(...xs);
  const spanY = Math.max(...ys) - Math.min(...ys);
  const ribCount = Math.max(2, Math.floor(spanX / Math.max(ribSpacing, 0.3)));
  const ribs = new THREE.InstancedMesh(
    new THREE.BoxGeometry(spanX * 0.96, ribDepth, 0.12),
    structuralMaterial('concrete'),
    ribCount
  );
  const dummy = new THREE.Object3D();
  for (let i = 0; i < ribCount; i += 1) {
    dummy.position.set(
      (Math.min(...xs) + Math.max(...xs)) / 2,
      -ribDepth / 2,
      -((Math.min(...ys) + Math.max(...ys)) / 2) + ((i + 0.5) / ribCount - 0.5) * spanY
    );
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    ribs.setMatrixAt(i, dummy.matrix);
  }
  ribs.instanceMatrix.needsUpdate = true;
  ribs.name = 'ribs';
  group.add(mark(ribs, 'concrete'));

  const ribVolume = ribCount * spanX * 0.96 * ribDepth * 0.12;
  group.userData.concreteM3 = areaM2 * thickness + ribVolume;
  group.userData.ribSpacing = ribSpacing;
  group.userData.thickness = thickness;
  return seal(group);
}

/** An HCB (hollow concrete block) infill wall, built course by course. Length along x. */
export function hcbWall({ length = 4, height = 3.2, thickness = 0.2, block = [0.4, 0.2], stage } = {}) {
  const group = assemblyGroup('hcb-wall');
  if (stage !== undefined) group.userData.tradeStage = stage;

  const [blockLength, blockHeight] = block;
  const courses = Math.max(1, Math.round(height / blockHeight));
  const perCourse = Math.max(1, Math.ceil(length / blockLength));
  const count = courses * perCourse;
  const blocks = new THREE.InstancedMesh(
    new THREE.BoxGeometry(blockLength - 0.01, blockHeight - 0.01, thickness),
    structuralMaterial('hcb'),
    count
  );
  const dummy = new THREE.Object3D();
  let index = 0;
  for (let course = 0; course < courses; course += 1) {
    const offset = course % 2 === 0 ? 0 : blockLength / 2;
    for (let col = 0; col < perCourse; col += 1) {
      const x = -length / 2 + offset + col * blockLength + blockLength / 2;
      if (x > length / 2) continue;
      dummy.position.set(x, course * blockHeight + blockHeight / 2, 0);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      blocks.setMatrixAt(index += 1, dummy.matrix);
    }
  }
  blocks.count = index;
  blocks.instanceMatrix.needsUpdate = true;
  blocks.name = 'hcb-blocks';
  group.add(mark(blocks, 'masonry'));

  group.userData.concreteM3 = 0;
  group.userData.masonryM2 = length * height;
  group.userData.wallThickness = thickness;
  group.userData.blockCount = index;
  return seal(group);
}

/** A glazed curtain wall: mullions, transoms and panes. Length along x. */
export function curtainWall({ width = 6, height = 3.2, bays = 4, floors = 1, stage } = {}) {
  const group = assemblyGroup('curtain-wall');
  if (stage !== undefined) group.userData.tradeStage = stage;

  const bayWidth = width / Math.max(bays, 1);
  const floorHeight = height / Math.max(floors, 1);
  const mullionMaterial = structuralMaterial('mullion');

  const mullions = new THREE.InstancedMesh(new THREE.BoxGeometry(0.06, height, 0.14), mullionMaterial, bays + 1);
  const dummy = new THREE.Object3D();
  for (let i = 0; i <= bays; i += 1) {
    dummy.position.set(-width / 2 + i * bayWidth, height / 2, 0);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    mullions.setMatrixAt(i, dummy.matrix);
  }
  mullions.instanceMatrix.needsUpdate = true;
  group.add(mark(mullions, 'steel'));

  const transoms = new THREE.InstancedMesh(new THREE.BoxGeometry(width, 0.06, 0.1), mullionMaterial, floors + 1);
  for (let f = 0; f <= floors; f += 1) {
    dummy.position.set(0, f * floorHeight, 0);
    dummy.updateMatrix();
    transoms.setMatrixAt(f, dummy.matrix);
  }
  transoms.instanceMatrix.needsUpdate = true;
  group.add(mark(transoms, 'steel'));

  const panes = new THREE.InstancedMesh(
    new THREE.BoxGeometry(bayWidth - 0.07, floorHeight - 0.07, 0.02),
    structuralMaterial('glass'),
    bays * floors
  );
  let index = 0;
  for (let f = 0; f < floors; f += 1) {
    for (let b = 0; b < bays; b += 1) {
      dummy.position.set(-width / 2 + (b + 0.5) * bayWidth, (f + 0.5) * floorHeight, 0);
      dummy.updateMatrix();
      panes.setMatrixAt(index += 1, dummy.matrix);
    }
  }
  panes.instanceMatrix.needsUpdate = true;
  group.add(mark(panes, 'glass'));

  group.userData.glassM2 = width * height;
  group.userData.steelKg = (bays + 1) * height * 4.2 + (floors + 1) * width * 3.1;
  group.userData.concreteM3 = 0;
  return seal(group);
}

/** Build one assembly from a kind and a bounding size in metres. */
export function buildAssembly(kind, size = {}, options = {}) {
  const width = Number(size.width) || 0.4;
  const depth = Number(size.depth) || width;
  const height = Number(size.height) || 0.4;
  switch (kind) {
    case 'pad-footing':
      return padFooting({ width: Math.max(width, 0.6), depth: Math.max(depth, 0.6), thickness: clamp(height * 0.5, 0.25, 0.6), ...options });
    case 'rebar-cage':
      return rebarCage({ width: Math.max(width, 0.2), depth: Math.max(depth, 0.2), height: Math.max(height, 0.3), ...options });
    case 'rc-column':
      return rcColumn({ width: clamp(width, 0.2, 1.4), depth: clamp(depth, 0.2, 1.4), height: Math.max(height, 0.4), ...options });
    case 'rc-beam':
      return rcBeam({
        length: Math.max(Math.max(width, depth), 0.4),
        width: clamp(Math.min(width, depth), 0.18, 0.9),
        depth: clamp(height, 0.2, 1.2),
        ...options
      });
    case 'steel-beam':
      return steelBeam({ length: Math.max(Math.max(width, depth), 0.5), ...options });
    case 'ribbed-slab': {
      const shape = rectangleShape(Math.max(width, 0.4), Math.max(depth, 0.4));
      return ribbedSlab({ shape, areaM2: Math.max(width, 0.4) * Math.max(depth, 0.4), thickness: clamp(height, 0.12, 0.4), ...options });
    }
    case 'hcb-wall':
      return hcbWall({ length: Math.max(width, 0.4), height: Math.max(height, 0.4), thickness: clamp(depth, 0.1, 0.35), ...options });
    case 'curtain-wall':
      return curtainWall({ width: Math.max(width, 1), height: Math.max(height, 0.6), ...options });
    default:
      return null;
  }
}

// ------------------------------------------------------- a whole storey ------

function ringShape(points) {
  const shape = new THREE.Shape();
  points.forEach(([east, north], index) => {
    if (index === 0) shape.moveTo(east, north);
    else shape.lineTo(east, north);
  });
  shape.closePath();
  return shape;
}

function polygonArea(points) {
  let twice = 0;
  for (let i = 0; i < points.length; i += 1) {
    const [x1, y1] = points[i];
    const [x2, y2] = points[(i + 1) % points.length];
    twice += x1 * y2 - x2 * y1;
  }
  return Math.abs(twice) / 2;
}

const FOOTPRINT_BAY_M = 4.5;

/** Split a facade edge into regular structural bays. */
function footprintBays(edge) {
  const count = Math.max(1, Math.round(edge.length / FOOTPRINT_BAY_M));
  return Array.from({ length: count }, (_, index) => {
    const pointAt = (t) => [
      edge.from[0] + (edge.to[0] - edge.from[0]) * t,
      edge.from[1] + (edge.to[1] - edge.from[1]) * t
    ];
    const from = pointAt(index / count);
    const to = pointAt((index + 1) / count);
    return {
      index,
      from,
      to,
      mid: [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2],
      length: edge.length / count
    };
  });
}

/** A rooftop stair / lift overrun: concrete walls, a cap slab and a glazed stair window. */
function roofPenthouse({ width = 4, depth = 3.2, height = 2.8 } = {}) {
  const group = assemblyGroup('roof-penthouse');
  const w = Math.max(width, 1.6);
  const d = Math.max(depth, 1.6);
  const h = Math.max(height, 1.8);
  const concrete = structuralMaterial('concrete');
  const walls = [
    [w, h, 0.2, 0, h / 2, -d / 2 + 0.1],
    [w, h, 0.2, 0, h / 2, d / 2 - 0.1],
    [0.2, h, d - 0.4, -w / 2 + 0.1, h / 2, 0],
    [0.2, h, d - 0.4, w / 2 - 0.1, h / 2, 0]
  ];
  walls.forEach(([sx, sy, sz, x, y, z]) => {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), concrete);
    wall.position.set(x, y, z);
    group.add(mark(wall, 'concrete'));
  });
  const cap = new THREE.Mesh(new THREE.BoxGeometry(w + 0.24, 0.2, d + 0.24), concrete);
  cap.position.set(0, h + 0.1, 0);
  group.add(mark(cap, 'concrete'));

  // A glazed stair window in the front wall, so the overrun reads as a stair/lift core.
  const paneWidth = Math.min(w * 0.46, 2.0);
  const paneHeight = Math.min(h * 0.48, 1.35);
  const pane = new THREE.Mesh(new THREE.BoxGeometry(paneWidth, paneHeight, 0.05), structuralMaterial('glass'));
  pane.position.set(0, h * 0.6, d / 2 + 0.02);
  group.add(mark(pane, 'glass'));
  const frameMaterial = structuralMaterial('mullion');
  const top = new THREE.Mesh(new THREE.BoxGeometry(paneWidth + 0.12, 0.06, 0.09), frameMaterial);
  top.position.set(0, h * 0.6 + paneHeight / 2 + 0.03, d / 2 + 0.03);
  group.add(mark(top, 'steel'));
  const bottom = top.clone();
  bottom.position.y = h * 0.6 - paneHeight / 2 - 0.03;
  group.add(mark(bottom, 'steel'));
  const middle = new THREE.Mesh(new THREE.BoxGeometry(0.06, paneHeight, 0.09), frameMaterial);
  middle.position.set(0, h * 0.6, d / 2 + 0.03);
  group.add(mark(middle, 'steel'));

  const wallVolume = 2 * (w * h * 0.2) + 2 * ((d - 0.4) * h * 0.2) + (w + 0.24) * (d + 0.24) * 0.2;
  group.userData.concreteM3 = wallVolume;
  group.userData.steelKg = (paneWidth * 2 + paneHeight * 3) * 2.1;
  group.userData.glassM2 = paneWidth * paneHeight;
  return seal(group);
}

/** A concrete arcade arch panel spanning one bay: solid above a segmental arch curve. */
function arcadeArch({ span = 3.6, height = 0.65, rise = 0.4, thickness = 0.24 } = {}) {
  const group = assemblyGroup('arcade-arch');
  const w = Math.max(span, 0.6);
  const r = clamp(rise, 0.12, Math.max(height - 0.08, 0.2));
  const h = Math.max(height, r + 0.1, 0.3);
  const shape = new THREE.Shape();
  shape.moveTo(-w / 2, h);
  shape.lineTo(w / 2, h);
  shape.lineTo(w / 2, 0);
  shape.quadraticCurveTo(0, r * 2, -w / 2, 0);
  shape.closePath();
  const panel = extrudeShape(shape, thickness, structuralMaterial('concrete'));
  panel.geometry.translate(0, 0, -thickness / 2);
  panel.name = 'arch-panel';
  group.add(mark(panel, 'concrete'));
  // The solid panel is the rectangle above the arch curve; the curve encloses (2/3)·span·rise.
  group.userData.concreteM3 = Math.max(w * h - (2 / 3) * w * r, 0.05) * thickness;
  group.userData.steelKg = w * 0.9;
  return seal(group);
}

/** A balcony front: a low concrete kerb with a steel handrail and vertical bars. */
function balconyRail({ length = 3.6, height = 1.05 } = {}) {
  const group = assemblyGroup('balcony-rail');
  const w = Math.max(length, 0.8);
  const h = Math.max(height, 0.8);
  const kerbH = 0.24;
  const kerb = new THREE.Mesh(new THREE.BoxGeometry(w, kerbH, 0.14), structuralMaterial('concrete'));
  kerb.position.set(0, kerbH / 2, 0);
  group.add(mark(kerb, 'concrete'));
  const railMaterial = structuralMaterial('railing');
  const handrail = new THREE.Mesh(new THREE.BoxGeometry(w, 0.06, 0.07), railMaterial);
  handrail.position.set(0, h, 0);
  group.add(mark(handrail, 'steel'));
  const barCount = Math.max(2, Math.round(w / 0.16));
  const barHeight = Math.max(h - kerbH - 0.03, 0.3);
  const bars = new THREE.InstancedMesh(new THREE.BoxGeometry(0.025, barHeight, 0.025), railMaterial, barCount + 1);
  const dummy = new THREE.Object3D();
  for (let i = 0; i <= barCount; i += 1) {
    dummy.position.set(-w / 2 + (i / barCount) * w, kerbH + barHeight / 2, 0);
    dummy.updateMatrix();
    bars.setMatrixAt(i, dummy.matrix);
  }
  bars.instanceMatrix.needsUpdate = true;
  group.add(mark(bars, 'steel'));
  group.userData.concreteM3 = w * kerbH * 0.14;
  group.userData.steelKg = w * 4.2 + (barCount + 1) * barHeight * 0.8;
  return seal(group);
}

/**
 * One storey of the drawn footprint as real structure: pad footings and starter
 * bars on the ground floor, perimeter RC columns and beams, a ribbed slab, a
 * recessed glazed facade behind the columns, an arcaded shopfront on the ground
 * floor, recessed balconies on the upper floors, and a rooftop parapet plus a
 * stair/lift penthouse on the top storey.
 *
 * Returns { group, assemblies, quantities } where quantities carries the exact
 * m³ of concrete, kg of steel and m² of glazing, overall and per trade stage.
 */
export function buildFootprintStorey({
  points = [],
  elevationM = 0,
  heightM = 3.2,
  index = 0,
  columnSize = 0.4,
  storeyCount = 1
} = {}) {
  const group = new THREE.Group();
  group.name = `storey-${index}`;
  const assemblies = [];

  if (!Array.isArray(points) || points.length < 3) {
    return { group, assemblies, quantities: emptyQuantities() };
  }

  const shape = ringShape(points);
  const areaM2 = polygonArea(points);
  const easts = points.map((point) => point[0]);
  const norths = points.map((point) => point[1]);
  const minEast = Math.min(...easts);
  const maxEast = Math.max(...easts);
  const minNorth = Math.min(...norths);
  const maxNorth = Math.max(...norths);
  const widthM = maxEast - minEast;
  const depthM = maxNorth - minNorth;
  const column = clamp(columnSize, 0.25, 0.7);
  const beamDepth = clamp(heightM * 0.16, 0.35, 0.75);
  const beamWidth = clamp(column * 0.8, 0.2, 0.6);
  const totalStoreys = Math.max(Number(storeyCount) || 1, 1);
  const isTop = index >= totalStoreys - 1;

  const add = (assembly) => {
    if (assembly) {
      group.add(assembly);
      assemblies.push(assembly);
    }
  };

  const edges = points.map((from, i) => {
    const to = points[(i + 1) % points.length];
    const dEast = to[0] - from[0];
    const dNorth = to[1] - from[1];
    return {
      from,
      to,
      dEast,
      dNorth,
      length: Math.hypot(dEast, dNorth),
      mid: [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2],
      angle: Math.atan2(dNorth, dEast)
    };
  });
  const frontEdge = edges.reduce((best, edge) => (edge.length > best.length ? edge : best), edges[0]);

  // Which way is inside the footprint? The glazing sits behind the outer column line.
  let twiceArea = 0;
  for (let i = 0; i < points.length; i += 1) {
    const [x1, y1] = points[i];
    const [x2, y2] = points[(i + 1) % points.length];
    twiceArea += x1 * y2 - x2 * y1;
  }
  const counterClockwise = twiceArea >= 0;
  const inwardFor = (edge) => {
    const length = Math.max(edge.length, 1e-6);
    return counterClockwise
      ? [-edge.dNorth / length, edge.dEast / length]
      : [edge.dNorth / length, -edge.dEast / length];
  };

  // Perimeter columns at the corners and on the regular bay grid along every facade.
  const columnPoints = edges.flatMap((edge) => (
    footprintBays(edge).map((bay) => ({ east: bay.from[0], north: bay.from[1] }))
  ));

  // Footings and their starter cages sit under the ground-floor columns.
  if (index === 0) {
    columnPoints.forEach(({ east, north }) => {
      const footing = padFooting({
        width: column + 1.1,
        depth: column + 1.1,
        thickness: 0.45,
        pedestal: column + 0.1
      });
      footing.position.set(east, elevationM - 0.45 - 0.08, -north);
      add(footing);
    });
  }

  // Vertical structural columns with their cages, on the ground and every floor above.
  columnPoints.forEach(({ east, north }) => {
    const shaft = rcColumn({ width: column, depth: column, height: heightM, barDia: 20 });
    shaft.position.set(east, elevationM, -north);
    add(shaft);
  });

  // Downstand beams on every edge, at the head of the storey.
  edges.forEach((edge) => {
    const beam = rcBeam({
      length: Math.max(edge.length - column * 0.6, 0.6),
      width: beamWidth,
      depth: beamDepth,
      barDia: 16
    });
    beam.position.set(edge.mid[0], elevationM + heightM - beamDepth / 2, -edge.mid[1]);
    beam.rotation.y = edge.angle;
    add(beam);
  });

  // The distinct floor slab of this storey, ribbed and in the concrete token.
  const slab = ribbedSlab({
    shape,
    areaM2,
    thickness: clamp(heightM * 0.07, 0.16, 0.3),
    ribDepth: clamp(heightM * 0.08, 0.18, 0.3)
  });
  slab.position.y = elevationM;
  add(slab);

  // Recessed tinted glazing on every facade. The ground-floor front is an arcaded
  // shopfront with arches between the columns and the shops set back behind a covered
  // walkway. Upper floors on that front get alternating recessed balconies; the other
  // facades get a spandrel upstand and ribbon glazing.
  const isGround = index === 0;
  const recess = Math.min(0.5, Math.max(0.28, column * 0.85));
  const sill = isGround ? 0.16 : clamp(heightM * 0.26, 0.72, 0.95);
  const glazingH = Math.max(heightM - beamDepth - sill - 0.04, 0.7);
  const arcadeTop = Math.max(heightM - beamDepth, 1.8);
  const balconyDepth = clamp(heightM * 0.36, 1.0, 1.35);
  const addSpandrel = (edge, mid, length) => {
    const spandrel = rcBeam({
      length: Math.max(length - column * 0.9, 0.6),
      width: sill,
      depth: 0.22,
      barDia: 12
    });
    spandrel.position.set(mid[0], elevationM + sill / 2, -mid[1]);
    spandrel.rotation.y = edge.angle;
    add(spandrel);
  };
  const addGlazing = (edge, inward, mid, width, height, inset, y, { name, bayWidth = 1.8 } = {}) => {
    const glazed = curtainWall({
      width,
      height,
      bays: Math.max(2, Math.round(width / bayWidth)),
      floors: 1
    });
    if (name) glazed.name = name;
    glazed.position.set(
      mid[0] + inward[0] * inset,
      y,
      -(mid[1] + inward[1] * inset)
    );
    glazed.rotation.y = edge.angle;
    add(glazed);
  };

  edges.forEach((edge) => {
    if (edge.length < 1.4) return;
    const inward = inwardFor(edge);
    const isFront = edge === frontEdge;

    if (isGround && isFront) {
      // Arcaded shopfront: concrete arches on the column line and glazed shops set back.
      const arcadeDepth = clamp(Math.min(edge.length * 0.1, 2.4), 1.2, 2.4);
      footprintBays(edge).forEach((bay) => {
        const span = Math.max(bay.length - column * 1.08, 0.8);
        const panelHeight = clamp(span * 0.28, 0.75, 1.05);
        const rise = Math.min(clamp(span * 0.22, 0.55, 0.85), panelHeight - 0.12);
        const springY = Math.max(arcadeTop - panelHeight, 1.2);
        const arch = arcadeArch({ span, height: panelHeight, rise, thickness: 0.24 });
        arch.name = 'arcade-arch';
        arch.position.set(bay.mid[0], elevationM + springY, -bay.mid[1]);
        arch.rotation.y = edge.angle;
        add(arch);

        const shopWidth = Math.max(bay.length - column * 1.16, 0.8);
        addGlazing(edge, inward, bay.mid, shopWidth, Math.max(arcadeTop - 0.12, 1.2), arcadeDepth, elevationM + 0.1, {
          name: 'shopfront',
          bayWidth: 1.6
        });
      });
      return;
    }

    if (!isGround && isFront) {
      // Upper front floors: every other bay is a recessed balcony with a steel-railed
      // front, privacy walls at the columns and glazed doors set back behind the balcony.
      const bays = footprintBays(edge);
      bays.forEach((bay) => {
        const bayWidth = Math.max(bay.length - column * 1.3, 1);
        const isBalcony = bays.length >= 2 && bay.index % 2 === 1;
        if (!isBalcony) {
          addSpandrel(edge, bay.mid, bay.length);
          addGlazing(edge, inward, bay.mid, bayWidth, glazingH, recess, elevationM + sill);
          return;
        }

        const balustrade = balconyRail({
          length: Math.max(bay.length - column * 1.04, 0.8),
          height: 1.05
        });
        balustrade.name = 'balcony-rail';
        balustrade.position.set(
          bay.mid[0] + inward[0] * 0.06,
          elevationM,
          -(bay.mid[1] + inward[1] * 0.06)
        );
        balustrade.rotation.y = edge.angle;
        add(balustrade);

        const dividerLength = Math.max(balconyDepth - column * 0.4, 0.5);
        const dividerHeight = Math.max(heightM - beamDepth, 1.2);
        const dividerRotation = Math.atan2(inward[1], inward[0]);
        const dividerOffset = column * 0.5 + dividerLength / 2;
        [bay.from, bay.to].forEach((corner) => {
          const divider = rcBeam({
            length: dividerLength,
            width: dividerHeight,
            depth: 0.15,
            barDia: 10
          });
          divider.name = 'balcony-divider';
          divider.position.set(
            corner[0] + inward[0] * dividerOffset,
            elevationM + dividerHeight / 2,
            -(corner[1] + inward[1] * dividerOffset)
          );
          divider.rotation.y = dividerRotation;
          add(divider);
        });

        addGlazing(edge, inward, bay.mid, bayWidth, Math.max(heightM - beamDepth - 0.08, 0.9), recess + balconyDepth, elevationM + 0.06, {
          name: 'balcony-glazing',
          bayWidth: 1.5
        });
      });
      return;
    }

    if (!isGround) addSpandrel(edge, edge.mid, edge.length);
    addGlazing(edge, inward, edge.mid, Math.max(edge.length - column * 1.3, 1), glazingH, recess, elevationM + sill);
  });

  // Two steel beams across the floor, between the columns.
  if (widthM > 2.4 && depthM > 2.4) {
    // A rolled section is not made longer than 12 m; a wider floor gets more beams,
    // not an impossibly long one.
    const profile = widthM > 12 ? 'IPE400' : 'IPE300';
    [1 / 3, 2 / 3].forEach((fraction) => {
      const north = minNorth + depthM * fraction;
      const girder = steelBeam({ profile, length: Math.max(Math.min(widthM - column, 12), 1), baseplates: true });
      girder.position.set((minEast + maxEast) / 2, elevationM + heightM * 0.55, -north);
      add(girder);
    });
  }

  // Roof: a concrete parapet around every edge, and a stair/lift penthouse on top.
  if (isTop) {
    const roofY = elevationM + heightM;
    const parapetH = 1.05;
    edges.forEach((edge) => {
      const parapet = rcBeam({
        length: Math.max(edge.length - 0.04, 0.6),
        width: parapetH,
        depth: 0.2,
        barDia: 10
      });
      parapet.name = 'parapet';
      parapet.position.set(edge.mid[0], roofY + parapetH / 2, -edge.mid[1]);
      parapet.rotation.y = edge.angle;
      add(parapet);
    });
    const penthouseW = clamp(widthM * 0.24, 2.4, 5.6);
    const penthouseD = clamp(depthM * 0.28, 2.0, 4.2);
    if (widthM > penthouseW * 1.5 && depthM > penthouseD * 1.5) {
      const margin = Math.max(0.9, Math.min(widthM, depthM) * 0.12);
      const penthouse = roofPenthouse({
        width: penthouseW,
        depth: penthouseD,
        height: clamp(heightM * 0.86, 2.5, 3.0)
      });
      penthouse.position.set(minEast + margin + penthouseW / 2, roofY, -(minNorth + margin + penthouseD / 2));
      add(penthouse);
    }
  }

  return { group, assemblies, quantities: quantitiesOf(assemblies, { heightM, widthM, depthM, areaM2 }) };
}

function emptyQuantities() {
  return {
    concreteM3: 0,
    steelKg: 0,
    glassM2: 0,
    masonryM2: 0,
    stages: TRADE_STAGES.map((stage, index) => ({ ...stage, index, concreteM3: 0, steelKg: 0, glassM2: 0, masonryM2: 0 }))
  };
}

/**
 * Sum the exact quantities carried by the assemblies themselves. Nothing is
 * re-measured from triangles: the m³ came from the pad's plan size and thickness,
 * the kg from the bar lengths and the profile's own mass per metre.
 */
export function quantitiesOf(assemblies = [], extra = {}) {
  const totals = emptyQuantities();
  Object.assign(totals, {
    heightM: round(extra.heightM || 0, 2),
    widthM: round(extra.widthM || 0, 2),
    depthM: round(extra.depthM || 0, 2),
    floorAreaM2: round(extra.areaM2 || 0, 2)
  });
  assemblies.forEach((assembly) => {
    const data = assembly.userData || {};
    const stage = totals.stages[tradeStageIndex(data.assemblyKind)] || totals.stages[0];
    const concreteM3 = Number(data.concreteM3) || 0;
    const steelKg = Number(data.steelKg) || 0;
    const glassM2 = Number(data.glassM2) || 0;
    const masonryM2 = Number(data.masonryM2) || 0;
    totals.concreteM3 += concreteM3;
    totals.steelKg += steelKg;
    totals.glassM2 += glassM2;
    totals.masonryM2 += masonryM2;
    stage.concreteM3 += concreteM3;
    stage.steelKg += steelKg;
    stage.glassM2 += glassM2;
    stage.masonryM2 += masonryM2;
  });
  ['concreteM3', 'steelKg', 'glassM2', 'masonryM2'].forEach((key) => {
    totals[key] = round(totals[key], 3);
  });
  totals.stages = totals.stages.map((stage) => ({
    ...stage,
    concreteM3: round(stage.concreteM3, 3),
    steelKg: round(stage.steelKg, 3),
    glassM2: round(stage.glassM2, 3),
    masonryM2: round(stage.masonryM2, 3)
  }));
  return totals;
}

/** Show only the trades up to `stageIndex` for one storey group. */
export function applyTradeStage(root, stageIndex = TRADE_STAGES.length - 1) {
  const limit = Math.max(0, Math.min(Number(stageIndex) || 0, TRADE_STAGES.length - 1));
  root.traverse((object) => {
    if (!object.isMesh && !object.isInstancedMesh) return;
    const stage = object.userData.tradeStage;
    if (stage === undefined) return;
    object.visible = stage <= limit;
  });
}

/** Release the geometry and instances of assembly groups. */
export function disposeAssemblies(root) {
  if (!root) return;
  root.traverse((object) => {
    if (object.isInstancedMesh) object.dispose();
    if (object.geometry) object.geometry.dispose();
  });
}

// ------------------------------------------------------ a CAD floor plan -----

const levelName = (index) => (index === 0 ? 'G' : `${index}F`);
const radiansFrom = (degrees) => (Number(degrees) || 0) * (Math.PI / 180);

/**
 * Build a whole building from a drawing read by /api/cad/structure.
 *
 * The columns, beams, walls, steel, footings, glazing and slab outlines come from
 * the CAD layers; the storeys come from the project. Footings are placed on the
 * ground floor only, and every other member repeats on each storey, which is what a
 * typical-floor drawing means. If a layer is missing, the outline stands in for it
 * and `notes` says so — no part is invented silently.
 *
 * Returns { group, storeys: [{ index, name, elevationM, group, quantities }], totals,
 * rows, levels, notes }.
 */
export function buildCadBuilding(cad, { storeyCount = 3, heightM = 3.2, maxMembersPerKind = 160 } = {}) {
  const group = new THREE.Group();
  group.name = 'cad-building';
  const levels = Math.max(1, Math.min(Number(storeyCount) || 1, 40));
  const height = clamp(Number(heightM) || 3.2, 2.2, 6);
  const notes = [];

  const footprintRing = (cad?.footprint?.ring || []).filter((point) => Array.isArray(point) && point.length >= 2);
  const outline = footprintRing.length >= 3 ? footprintRing : [];
  const slabOutlines = (cad?.slabs || [])
    .filter((slab) => Array.isArray(slab.ring) && slab.ring.length >= 3)
    .sort((a, b) => (Number(b.areaM2) || 0) - (Number(a.areaM2) || 0));
  const planRing = slabOutlines[0]?.ring || outline;
  const planAreaM2 = slabOutlines[0]?.areaM2 || (planRing.length >= 3 ? polygonArea(planRing) : 0);

  const columns = (cad?.columns || []).slice(0, maxMembersPerKind);
  const beams = (cad?.beams || []).slice(0, maxMembersPerKind);
  const walls = (cad?.walls || []).slice(0, maxMembersPerKind);
  const steel = (cad?.steel || []).slice(0, maxMembersPerKind);
  const rebar = (cad?.rebar || []).slice(0, maxMembersPerKind);
  const glazing = (cad?.glazing || []).slice(0, maxMembersPerKind);
  const footings = (cad?.footings || []).slice(0, maxMembersPerKind);

  if (!columns.length && outline.length >= 3) {
    notes.push('The drawing has no column layer: columns stand on the floor outline.');
  }
  if (!beams.length) notes.push('No beam layer: no beams are drawn.');
  if (!planRing.length) notes.push('The drawing has no closed outline, so no floor slab is drawn.');
  if (!walls.length && !glazing.length && outline.length >= 3) notes.push('No wall or glazing layer: the floor has no envelope.');

  const columnSize = columns.length
    ? clamp(Math.min(...columns.map((column) => Number(column.lengthM) || 0.4)), 0.25, 1.2)
    : clamp(Math.min(...(outline.map((point) => Math.abs(point[0])).filter((value) => value > 0).concat([12]))) * 0.02, 0.25, 0.55);

  const storeys = [];

  for (let index = 0; index < levels; index += 1) {
    const elevationM = Math.round(index * height * 1000) / 1000;
    const storeyGroup = new THREE.Group();
    storeyGroup.name = `cad-storey-${index}`;
    const assemblies = [];
    const add = (assembly) => { if (assembly) { storeyGroup.add(assembly); assemblies.push(assembly); } };

    // Footings: ground floor only, under the footing layer as drawn.
    if (index === 0) {
      footings.forEach((footing) => {
        const size = Math.max(Number(footing.lengthM) || 0, columnSize + 0.7);
        const depth = Math.max(Number(footing.depthM) || 0, columnSize + 0.7);
        const pad = padFooting({ width: size, depth, thickness: 0.45, pedestal: columnSize + 0.1 });
        pad.position.set(Number(footing.x) || 0, -0.53, -(Number(footing.y) || 0));
        add(pad);
      });
    }

    // Columns: from their own layer, or on the outline when the layer is empty.
    if (columns.length) {
      columns.forEach((column) => {
        const shaft = rcColumn({
          width: clamp(Number(column.lengthM) || Number(column.widthM) || columnSize, 0.2, 1.4),
          depth: clamp(Number(column.depthM) || columnSize, 0.2, 1.4),
          height,
          barDia: 20
        });
        shaft.position.set(Number(column.x) || 0, elevationM, -(Number(column.y) || 0));
        add(shaft);
      });
    } else if (outline.length >= 3) {
      outline.forEach(([east, north]) => {
        const shaft = rcColumn({ width: columnSize, depth: columnSize, height, barDia: 20 });
        shaft.position.set(east, elevationM, -north);
        add(shaft);
      });
    }

    // Bar cages from their own layer: a vertical cage at each place drawn, inside the column
    // it belongs to. A drawing with bars therefore shows its reinforcement, not just concrete.
    rebar.forEach((run) => {
      const width = clamp(Number(run.widthM) || Number(run.lengthM) || columnSize, 0.2, 1.4);
      const depth = clamp(Number(run.depthM) || columnSize, 0.2, 1.4);
      const cage = rebarCage({ width, depth, height, barDia: 20, spacing: 0.15, stage: 0 });
      cage.position.set(Number(run.x) || 0, elevationM, -(Number(run.y) || 0));
      add(cage);
    });

    // Beams, along their own drawn direction.
    beams.forEach((beam) => {
      const length = Math.max(Number(beam.lengthM) || 1, 0.5);
      const depth = clamp(height * 0.16, 0.35, 0.7);
      const member = rcBeam({
        length,
        width: clamp(Number(beam.depthM) || 0.3, 0.2, 0.6),
        depth,
        barDia: 16
      });
      member.position.set(Number(beam.x) || 0, elevationM + height - depth / 2, -(Number(beam.y) || 0));
      member.rotation.y = -radiansFrom(beam.rotationDeg);
      add(member);
    });

    // The floor slab of this storey.
    if (planRing.length >= 3) {
      const slab = ribbedSlab({
        shape: ringShape(planRing),
        areaM2: planAreaM2,
        thickness: clamp(height * 0.07, 0.16, 0.3),
        ribDepth: clamp(height * 0.08, 0.18, 0.3)
      });
      slab.position.y = elevationM;
      add(slab);
    }

    // Walls and glazing, as drawn.
    walls.forEach((wall) => {
      const member = hcbWall({
        length: Math.max(Number(wall.lengthM) || 1, 0.5),
        height: Math.max(height - 0.5, 0.8),
        thickness: clamp(Number(wall.depthM) || 0.2, 0.1, 0.35)
      });
      member.position.set(Number(wall.x) || 0, elevationM, -(Number(wall.y) || 0));
      member.rotation.y = -radiansFrom(wall.rotationDeg);
      add(member);
    });
    glazing.forEach((panel) => {
      const width = Math.max(Number(panel.lengthM) || 1, 1);
      const member = curtainWall({ width, height: Math.max(height - 0.6, 1), bays: Math.max(1, Math.round(width / 2.2)), floors: 1 });
      member.position.set(Number(panel.x) || 0, elevationM, -(Number(panel.y) || 0));
      member.rotation.y = -radiansFrom(panel.rotationDeg);
      add(member);
    });

    // Rolled steel from its own layer, with a section that suits the span.
    steel.forEach((member) => {
      const length = Math.max(Math.min(Number(member.lengthM) || 1, 12), 0.5);
      const profile = length > 10 ? 'IPE400' : length > 7 ? 'IPE300' : 'IPE240';
      const girder = steelBeam({ profile, length, baseplates: true });
      girder.position.set(Number(member.x) || 0, elevationM + height * 0.55, -(Number(member.y) || 0));
      girder.rotation.y = -radiansFrom(member.rotationDeg);
      add(girder);
    });

    const quantities = quantitiesOf(assemblies, {
      heightM: height,
      widthM: Number(cad?.widths?.xM) || 0,
      depthM: Number(cad?.widths?.yM) || 0,
      areaM2: planAreaM2
    });

    storeys.push({ index, name: levelName(index), elevationM, group: storeyGroup, quantities, assemblies });
    group.add(storeyGroup);
  }

  const totals = storeys.reduce((sum, storey) => ({
    concreteM3: round(sum.concreteM3 + storey.quantities.concreteM3, 3),
    steelKg: round(sum.steelKg + storey.quantities.steelKg, 3),
    glassM2: round(sum.glassM2 + storey.quantities.glassM2, 3),
    masonryM2: round(sum.masonryM2 + storey.quantities.masonryM2, 3)
  }), { concreteM3: 0, steelKg: 0, glassM2: 0, masonryM2: 0 });

  const rows = structuralTakeoffRows(storeys.map((storey) => ({
    index: storey.index,
    phase: storey.name,
    quantities: storey.quantities
  })));

  return { group, storeys, totals, rows, levels, notes, planAreaM2: round(planAreaM2, 2), columnSize };
}

/** Release a built CAD building. */
export function disposeCadBuilding(building) {
  if (!building) return;
  building.storeys.forEach((storey) => disposeAssemblies(storey.group));
  building.group.clear();
}

// ------------------------------------------------------------- take-off ------

/**
 * Rows in the shape the existing BIM import reads: Component, Material Type,
 * Quantity, Unit, Phase. One row per trade per level, so the Quantity Survey
 * register receives the same concrete and steel that the screen reports.
 */
export function structuralTakeoffRows(storeys = []) {
  const rows = [];
  storeys.forEach((storey) => {
    const phase = storey.phase || (storey.index === 0 ? 'G' : `${storey.index}F`);
    (storey.quantities?.stages || []).forEach((stage) => {
      if (stage.concreteM3 > 0.001) {
        rows.push({ component: `Concrete — ${stage.name} (${phase})`, material: 'Concrete C25/30', quantity: stage.concreteM3, unit: 'm3', phase });
      }
      if (stage.steelKg > 0.001) {
        rows.push({ component: `Reinforcement Ø16/Ø20 — ${stage.name} (${phase})`, material: 'Steel B500B', quantity: stage.steelKg, unit: 'kg', phase });
      }
      if (stage.masonryM2 > 0.001) {
        rows.push({ component: `HCB masonry — ${stage.name} (${phase})`, material: 'HCB 200 mm', quantity: stage.masonryM2, unit: 'm2', phase });
      }
      if (stage.glassM2 > 0.001) {
        rows.push({ component: `Curtain wall glazing — ${stage.name} (${phase})`, material: 'Double glazed unit', quantity: stage.glassM2, unit: 'm2', phase });
      }
    });
  });
  return rows;
}

const csvCell = (value) => {
  const text = String(value == null ? '' : value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** The same CSV header the BIM viewer's take-off has, so the import is unchanged. */
export function takeoffCsv(rows = []) {
  const header = 'Component,Material Type,Quantity,Unit,Phase';
  return [header, ...rows.map((row) => [row.component, row.material, round(row.quantity, 3), row.unit, row.phase].map(csvCell).join(','))].join('\r\n');
}
