/**
 * Structural reading of a CAD drawing.
 *
 * The DXF reader (backend/dxf.js) turns a drawing into a FeatureCollection: one feature per
 * entity, every feature keeping its CAD layer. That is what the map needs. A 3D model needs
 * something else: which layer is a column, which is a slab, where each member stands, and how
 * big it is in metres.
 *
 * This module does that second reading without touching the geometry: it groups the features by
 * layer, names the structural kind of each layer (the same names the frontend builds from),
 * measures each member's width, depth, length, plan area and rotation, and picks the building
 * footprint out of the closed slab (or the largest closed) outline.
 *
 * It is deliberately plain and read-only: no database, no file, no state.
 */

// Layer name → assembly kind. The same rules run in frontend/src/bim/structuralAssemblies.js;
// the names here are the contract between the two, so they are listed once, in one order.
const KIND_RULES = [
  { test: /REBAR|REIN|BARS?/, kind: 'rebar-cage' },
  { test: /FOOT|FND|FOUND|PAD|PILE|RAFT/, kind: 'pad-footing' },
  { test: /STEEL|STL|IBEAM|IPE|HEB|MEMBER|TRUSS/, kind: 'steel-beam' },
  { test: /COLS?|CLM|COLUMN|PILLAR/, kind: 'rc-column' },
  { test: /BEAM|BM|GIRDER/, kind: 'rc-beam' },
  { test: /SLAB|FLOOR|SOG|DECK/, kind: 'ribbed-slab' },
  { test: /WALL|HCB|MASON|BRICK|PARTITION|INFILL/, kind: 'hcb-wall' },
  { test: /GLAZ|CURTAIN|FACADE|WINDOW|GLASS/, kind: 'curtain-wall' }
];

const KIND_LABEL = {
  'rebar-cage': 'Rebar cage',
  'pad-footing': 'Pad footing',
  'steel-beam': 'Structural steel beam',
  'rc-column': 'RC column',
  'rc-beam': 'RC beam',
  'ribbed-slab': 'Ribbed slab',
  'hcb-wall': 'HCB wall',
  'curtain-wall': 'Curtain wall'
};

// Drawing units, from $INSUNITS. Anything else is assumed to be metres after a size check.
const UNIT_SCALE = { 1: 0.0254, 2: 0.3048, 4: 0.001, 5: 0.01, 6: 1, 7: 1000 };
const UNIT_NAME = { 1: 'inch', 2: 'foot', 4: 'millimetre', 5: 'centimetre', 6: 'metre', 7: 'kilometre' };

const MAX_ENTITIES = 4000;

/** The assembly kind a CAD layer name means, or null for a layer that is not structure. */
function kindForLayer(layerName) {
  const name = String(layerName || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!name) return null;
  const rule = KIND_RULES.find(entry => entry.test.test(name));
  return rule ? rule.kind : null;
}

function geometryPoints(geometry) {
  if (!geometry) return [];
  if (geometry.type === 'Point') return [geometry.coordinates];
  if (geometry.type === 'MultiPoint') return geometry.coordinates || [];
  if (geometry.type === 'LineString') return geometry.coordinates || [];
  if (geometry.type === 'MultiLineString') return (geometry.coordinates || []).flat();
  if (geometry.type === 'Polygon') return (geometry.coordinates || []).flat();
  if (geometry.type === 'MultiPolygon') return (geometry.coordinates || []).flat(2);
  return [];
}

function geometryBbox(geometry) {
  const points = geometryPoints(geometry).filter(point => Array.isArray(point)
    && Number.isFinite(Number(point[0])) && Number.isFinite(Number(point[1])));
  if (!points.length) return null;
  const xs = points.map(point => Number(point[0]));
  const ys = points.map(point => Number(point[1]));
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

function outerRing(geometry) {
  if (!geometry) return [];
  if (geometry.type === 'Polygon') return (geometry.coordinates && geometry.coordinates[0]) || [];
  if (geometry.type === 'MultiPolygon') return (geometry.coordinates && geometry.coordinates[0] && geometry.coordinates[0][0]) || [];
  return [];
}

function ringArea(ring) {
  if (!Array.isArray(ring) || ring.length < 3) return 0;
  let twice = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % ring.length];
    twice += Number(x1) * Number(y2) - Number(x2) * Number(y1);
  }
  return Math.abs(twice) / 2;
}

/** Bearing of the longest edge, in degrees from +x, so a beam is drawn along its own axis. */
function ringRotation(ring) {
  if (!Array.isArray(ring) || ring.length < 2) return 0;
  let longest = 0;
  let angle = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % ring.length];
    const dx = Number(x2) - Number(x1);
    const dy = Number(y2) - Number(y1);
    const length = Math.hypot(dx, dy);
    if (length > longest) {
      longest = length;
      angle = (Math.atan2(dy, dx) * 180) / Math.PI;
    }
  }
  return Math.round(angle * 100) / 100;
}

/** Storey names written on the drawing, e.g. "LEVEL 2" or "G+1", with any nearby elevation. */
function storeysFromText(features) {
  const storeys = [];
  features.forEach(feature => {
    if (!feature || feature.geometry?.type !== 'Point') return;
    const layer = String(feature.properties?.layer || '').toUpperCase();
    const text = String(feature.properties?.text || '').trim();
    if (!text) return;
    if (!/LEVEL|FLOOR|STOREY|STORY|G\+|L\d|^L\s?\d/i.test(`${layer} ${text}`)) return;
    const number = /(\d+)/.exec(text);
    const index = number ? Number(number[1]) : storeys.length;
    if (storeys.some(item => item.index === index)) return;
    const elevation = /(-?\d+(?:\.\d+)?)\s*(?:m|mm)?\s*$/i.exec(text);
    storeys.push({
      index,
      name: text.slice(0, 40),
      elevationM: elevation ? Number(elevation[1]) : null
    });
  });
  return storeys.sort((a, b) => a.index - b.index).slice(0, 60);
}

/**
 * Read a parsed drawing as structure.
 *
 * `parsed` is what backend/dxf.js returns; `unitCode` is the drawing's $INSUNITS value.
 * Everything reported is in metres, in the drawing's own axis directions.
 */
function structureFromParsed(parsed, { unitCode = 0, file = '', format = 'dxf' } = {}) {
  const features = (parsed && parsed.featureCollection && parsed.featureCollection.features) || [];
  const bbox = (() => {
    let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
    features.forEach(feature => {
      const box = geometryBbox(feature.geometry);
      if (!box) return;
      west = Math.min(west, box[0]); south = Math.min(south, box[1]);
      east = Math.max(east, box[2]); north = Math.max(north, box[3]);
    });
    return Number.isFinite(west) ? [west, south, east, north] : null;
  })();

  const span = bbox ? Math.max(bbox[2] - bbox[0], bbox[3] - bbox[1]) : 0;
  let scale = UNIT_SCALE[unitCode] || 0;
  let detected = UNIT_NAME[unitCode] || '';
  if (!scale) {
    // No declared unit. A drawing that spans thousands of units is millimetres; one that spans
    // hundreds is millimetres too on a site plan. Anything smaller is read as metres and said so.
    scale = span > 400 ? 0.001 : 1;
    detected = span > 400 ? 'millimetre' : 'metre';
  }

  const byLayer = new Map();
  const entities = [];
  const warnings = [];
  let truncated = 0;

  features.forEach(feature => {
    if (!feature || !feature.geometry) return;
    const layer = String(feature.properties?.layer || '0');
    const kind = kindForLayer(layer);
    if (!kind) return;
    if (entities.length >= MAX_ENTITIES) { truncated += 1; return; }

    const box = geometryBbox(feature.geometry);
    if (!box) return;
    const ring = outerRing(feature.geometry);
    const isPlan = ring.length >= 3;
    const widthM = round((box[2] - box[0]) * scale);
    const depthM = round((box[3] - box[1]) * scale);
    const areaM2 = isPlan ? round(ringArea(ring) * scale * scale) : null;

    entities.push({
      id: entities.length + 1,
      layer,
      kind,
      entity: feature.properties?.entity || '',
      geometry: feature.geometry,
      bbox: box,
      centre: [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2],
      widthM,
      depthM,
      lengthM: round(Math.max(widthM, depthM)),
      areaM2,
      rotationDeg: isPlan ? ringRotation(ring) : 0,
      closed: isPlan
    });

    if (!byLayer.has(layer)) byLayer.set(layer, { name: layer, kind, count: 0, entities: [] });
    const group = byLayer.get(layer);
    group.count += 1;
    group.entities.push(entities.length);
  });

  if (truncated) {
    warnings.push(`Only the first ${MAX_ENTITIES} structural entities are returned; ${truncated} more were left out.`);
  }

  // The building outline: the largest closed slab outline, else the largest closed outline.
  const closed = entities.filter(entity => entity.closed && entity.areaM2 > 0);
  const slabs = closed.filter(entity => entity.kind === 'ribbed-slab');
  const footprintEntity = slabs.sort((a, b) => b.areaM2 - a.areaM2)[0]
    || closed.sort((a, b) => b.areaM2 - a.areaM2)[0]
    || null;

  const counts = {
    columns: entities.filter(entity => entity.kind === 'rc-column').length,
    beams: entities.filter(entity => entity.kind === 'rc-beam').length,
    slabs: entities.filter(entity => entity.kind === 'ribbed-slab').length,
    walls: entities.filter(entity => entity.kind === 'hcb-wall').length,
    steel: entities.filter(entity => entity.kind === 'steel-beam').length,
    footings: entities.filter(entity => entity.kind === 'pad-footing').length,
    glazing: entities.filter(entity => entity.kind === 'curtain-wall').length,
    rebar: entities.filter(entity => entity.kind === 'rebar-cage').length
  };

  if (!entities.length) {
    warnings.push('No structural layers were found. Name the layers COLS, BEAM, SLAB, WALL, STEEL, FOOTING or GLAZ so the drawing can be built in 3D.');
  }
  if (!counts.columns) warnings.push('No column layer: columns are placed on the outline instead.');
  if (!counts.slabs) warnings.push('No slab outline found: the largest closed outline is used as the floor.');
  if (counts.footings && counts.columns && counts.footings !== counts.columns) {
    warnings.push(`${counts.footings} footings and ${counts.columns} columns: footings are placed from the footing layer, not under every column.`);
  }

  return {
    file: String(file || ''),
    format,
    unitScale: scale,
    detectedUnit: detected,
    unitsNote: UNIT_NAME[unitCode]
      ? `Read from the drawing's own header ($INSUNITS ${unitCode} = ${detected}).`
      : `The drawing states no unit; ${detected} is assumed from its size. Check one known dimension.`,
    bboxDrawn: bbox,
    bbox,
    footprint: footprintEntity ? {
      geometry: footprintEntity.geometry,
      areaM2: footprintEntity.areaM2,
      centre: footprintEntity.centre,
      rotationDeg: footprintEntity.rotationDeg,
      layer: footprintEntity.layer
    } : null,
    layers: [...byLayer.values()].map(group => ({
      name: group.name,
      kind: group.kind,
      label: KIND_LABEL[group.kind] || group.kind,
      count: group.count,
      entityIds: group.entities
    })).sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name)),
    entities,
    counts,
    storeys: storeysFromText(features),
    entityCount: parsed ? parsed.entityCount : features.length,
    layerCount: parsed ? (parsed.layers || []).length : byLayer.size,
    warnings,
    readAt: new Date().toISOString()
  };
}

function round(value) {
  return Math.round((Number(value) || 0) * 1000) / 1000;
}

module.exports = { structureFromParsed, kindForLayer, KIND_LABEL, UNIT_SCALE };
