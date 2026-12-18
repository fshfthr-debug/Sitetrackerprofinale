// ---------------------------------------------------------------------------
// Geometry and progress maths for the 4D twin.
//
// The twin draws the real building: the footprint that was drawn on the map, extruded one level
// at a time, or the linked IFC model placed on that same footprint. Everything in this file is
// pure — no three.js import — so the placement and the floor-by-floor state can be tested
// without a WebGL canvas.
//
// Coordinates: the footprint arrives in EPSG:4326 (longitude, latitude), the scene is in metres.
// At the scale of one building an equirectangular projection about the footprint's centroid is
// accurate to millimetres, which is well inside what a progress model needs; it is stated here
// so nobody mistakes the local metres for a survey grid.
// ---------------------------------------------------------------------------

const EARTH_RADIUS_M = 6378137;
const toRadians = (degrees) => (degrees * Math.PI) / 180;

/** 'G', '1F', '2F', … for a level index. */
export function storeyName(index) {
  const level = Number(index);
  if (!Number.isInteger(level) || level < 0) return 'G';
  return level === 0 ? 'G' : `G+${level}`;
}

/**
 * Storeys named in a project title: 'G+6' (ground plus six upper floors) is seven levels.
 * Returns 0 when the title says nothing about the number of floors.
 */
export function storeyCountFromName(name) {
  const text = String(name || '');
  const plus = /\bG\s*\+\s*(\d+)\b/i.exec(text) || /\bground\s*\+\s*(\d+)\b/i.exec(text);
  if (plus) return Math.min(Number(plus[1]) + 1, 40);
  const storeys = /\b(\d+)\s*[- ]?storey\b/i.exec(text);
  if (storeys) return Math.min(Math.max(Number(storeys[1]), 1), 40);
  return 0;
}

/** The outer ring of a GeoJSON footprint, or [] when there is nothing drawable. */
export function footprintRing(geojson) {
  if (!geojson || typeof geojson !== 'object') return [];
  if (geojson.type === 'Feature') return footprintRing(geojson.geometry);
  if (geojson.type === 'FeatureCollection') {
    for (const feature of geojson.features || []) {
      const ring = footprintRing(feature);
      if (ring.length) return ring;
    }
    return [];
  }
  if (geojson.type === 'Polygon' && Array.isArray(geojson.coordinates?.[0])) {
    return geojson.coordinates[0].filter((point) => Array.isArray(point) && point.length >= 2)
      .map((point) => [Number(point[0]), Number(point[1])]);
  }
  if (geojson.type === 'MultiPolygon' && Array.isArray(geojson.coordinates?.[0]?.[0])) {
    // The first part is the building; extra parts are outbuildings an extension can add later.
    return geojson.coordinates[0][0].filter((point) => Array.isArray(point) && point.length >= 2)
      .map((point) => [Number(point[0]), Number(point[1])]);
  }
  return [];
}

/** Drop a repeated closing point and any point that is not a finite pair. */
function cleanRing(ring) {
  const points = (ring || []).filter((point) => Number.isFinite(point[0]) && Number.isFinite(point[1]));
  if (points.length > 3) {
    const first = points[0];
    const last = points[points.length - 1];
    if (first[0] === last[0] && first[1] === last[1]) return points.slice(0, -1);
  }
  return points;
}

/**
 * The survey record only places a building when it can actually place one: an anchor and a
 * rotation. A half-saved record (an anchor but no rotation, say) is reported as unusable by the
 * API and is not used here either.
 */
function surveyOrigin(placement) {
  if (!placement || placement.usable !== true) return null;
  const lat = Number(placement.anchor?.lat);
  const lon = Number(placement.anchor?.lon);
  const rotationDeg = Number(placement.rotationDeg);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(rotationDeg)) return null;
  return { lat, lon, rotationDeg };
}

/**
 * Place a lon/lat footprint in local metres.
 *
 * Returns { points, centre, centreOffsetM, widthM, depthM, areaM2, bearingDeg, origin,
 * anchor, rotationDeg, valid } where `points` are [east, north] metres relative to the origin
 * (north positive).
 *
 * `placement` is the project's saved survey record from GET /api/projects/:id/twin. When it is
 * usable the metres are measured from the survey anchor — the point the survey says the model's
 * own origin sits on — and `rotationDeg` is the surveyed turn from model axes to grid north, so
 * the building is drawn where the survey put it and turned the way the survey turned it. Without
 * it the footprint's centroid is the only reference available: `origin` then reads 'centroid' and
 * `rotationDeg` is null, which is the signal to fall back to the longest-edge bearing.
 */
export function footprintFrame(geojson, placement = null) {
  const ring = cleanRing(footprintRing(geojson));
  if (ring.length < 3) {
    return {
      points: [],
      centre: null,
      centreOffsetM: [0, 0],
      widthM: 0,
      depthM: 0,
      areaM2: 0,
      bearingDeg: 0,
      origin: 'centroid',
      anchor: null,
      rotationDeg: null,
      valid: false
    };
  }

  const lngs = ring.map((point) => point[0]);
  const lats = ring.map((point) => point[1]);
  const centre = [
    lngs.reduce((total, value) => total + value, 0) / lngs.length,
    lats.reduce((total, value) => total + value, 0) / lats.length
  ];

  const survey = surveyOrigin(placement);
  const origin = survey ? [survey.lon, survey.lat] : centre;

  const metresPerDegreeLat = toRadians(1) * EARTH_RADIUS_M;
  const metresPerDegreeLng = metresPerDegreeLat * Math.cos(toRadians(centre[1]));

  const points = ring.map(([lng, lat]) => [
    (lng - origin[0]) * metresPerDegreeLng,
    (lat - origin[1]) * metresPerDegreeLat
  ]);
  // Where the footprint's middle sits relative to the anchor: the model is centred on its own
  // footprint, so this is how far the model has to move to stand on the surveyed site.
  const centreOffsetM = [
    (centre[0] - origin[0]) * metresPerDegreeLng,
    (centre[1] - origin[1]) * metresPerDegreeLat
  ];

  const eastings = points.map((point) => point[0]);
  const northings = points.map((point) => point[1]);
  const widthM = Math.max(...eastings) - Math.min(...eastings);
  const depthM = Math.max(...northings) - Math.min(...northings);

  // Shoelace, on the local metres, so the area is a real m².
  let twiceArea = 0;
  for (let i = 0; i < points.length; i += 1) {
    const [x1, y1] = points[i];
    const [x2, y2] = points[(i + 1) % points.length];
    twiceArea += x1 * y2 - x2 * y1;
  }
  const areaM2 = Math.abs(twiceArea) / 2;

  // Bearing of the longest edge: a short edge on a chamfer is no guide to the building's axis.
  let bearingDeg = 0;
  let longest = 0;
  for (let i = 0; i < points.length; i += 1) {
    const [x1, y1] = points[i];
    const [x2, y2] = points[(i + 1) % points.length];
    const length = Math.hypot(x2 - x1, y2 - y1);
    if (length > longest) {
      longest = length;
      bearingDeg = (Math.atan2(x2 - x1, y2 - y1) * 180) / Math.PI;
    }
  }

  return {
    points,
    centre,
    centreOffsetM: [
      Math.round(centreOffsetM[0] * 100) / 100,
      Math.round(centreOffsetM[1] * 100) / 100
    ],
    widthM: Math.round(widthM * 100) / 100,
    depthM: Math.round(depthM * 100) / 100,
    areaM2: Math.round(areaM2 * 100) / 100,
    bearingDeg: Math.round(bearingDeg * 100) / 100,
    origin: survey ? 'anchor' : 'centroid',
    anchor: survey ? { lat: survey.lat, lon: survey.lon } : null,
    rotationDeg: survey ? survey.rotationDeg : null,
    valid: true
  };
}

/**
 * The turn to apply to a model that is loaded in its own coordinates, in radians, for the
 * scene's Y rotation.
 *
 * The survey rotation is the angle that takes model eastings/northings onto the grid
 * (gis-placement.js: modelToSurvey), and with the scene laid out as x = east, z = −north that is
 * a positive Y rotation. The longest-edge bearing is the opposite-signed guess the stage used
 * before any survey record existed; it is kept only as the fallback.
 */
export function modelTurnRadians(frame) {
  if (!frame) return 0;
  const rotation = Number(frame.rotationDeg);
  if (frame.rotationDeg !== null && Number.isFinite(rotation)) return toRadians(rotation);
  return -toRadians(Number(frame.bearingDeg) || 0);
}

/** A rectangle footprint for a project that has not drawn one yet: say so, do not pretend. */
export function fallbackFootprint({ lat = 8.9806, lng = 38.7578, widthM = 24, depthM = 16 } = {}) {
  const metresPerDegreeLat = toRadians(1) * EARTH_RADIUS_M;
  const metresPerDegreeLng = metresPerDegreeLat * Math.cos(toRadians(lat));
  const halfW = widthM / 2 / metresPerDegreeLng;
  const halfD = depthM / 2 / metresPerDegreeLat;
  return {
    type: 'Polygon',
    coordinates: [[
      [lng - halfW, lat - halfD],
      [lng + halfW, lat - halfD],
      [lng + halfW, lat + halfD],
      [lng - halfW, lat + halfD],
      [lng - halfW, lat - halfD]
    ]]
  };
}

/** Every level the twin can draw, from the storeys the API returned. */
export function storeyLevels(storeys = [], { totalStoreys, typicalStoreyHeightM = 3.2 } = {}) {
  const total = Math.max(Number(totalStoreys) || 0, 0);
  const height = Number(typicalStoreyHeightM) || 3.2;
  const blankLevel = (index) => ({
    index,
    name: storeyName(index),
    elevationM: Math.round(index * height * 1000) / 1000,
    completionPct: 0,
    status: 'not_started',
    id: null
  });
  if (Array.isArray(storeys) && storeys.length > 0) {
    const mapped = storeys
      .map((storey) => ({
        index: Number(storey.storeyIndex),
        name: storey.name || storeyName(storey.storeyIndex),
        elevationM: Number(storey.elevationM) || 0,
        completionPct: Number(storey.completionPct) || 0,
        status: storey.status || 'not_started',
        id: storey.id
      }))
      .sort((a, b) => a.index - b.index);
    // A project that records seven storeys but has only a few rows still draws seven levels.
    for (let index = mapped.length; index < total; index += 1) mapped.push(blankLevel(index));
    return mapped;
  }

  return Array.from({ length: total }, (_, index) => blankLevel(index));
}

/**
 * How a level should be drawn at the scrubbed point in time.
 *
 * 'complete'  — built: solid material
 * 'active'    — the level being worked on: translucent amber
 * 'future'    — above the scrubbed level: architectural wireframe
 * A level that is logged complete but sits above the scrubber is drawn complete: the slider
 * moves through recorded progress, it does not invent a different history.
 */
export function storeyVisualState(storey, scrubIndex = Infinity) {
  const index = Number(storey?.index);
  const isComplete = storey?.status === 'completed' || storey?.status === 'verified';
  const isActive = storey?.status === 'in_progress' || (Number(storey?.completionPct) || 0) > 0;

  if (Number.isFinite(scrubIndex) && index > scrubIndex) return 'future';
  if (isComplete) return 'complete';
  if (isActive) return 'active';
  return 'future';
}

/** The storey index the slider should open on: the highest level with something logged. */
export function latestProgressIndex(levels = []) {
  let latest = 0;
  levels.forEach((level, position) => {
    if (level.status !== 'not_started' || (Number(level.completionPct) || 0) > 0) latest = position;
  });
  return latest;
}

/** Cumulative measured value up to and including a level, from the API's timeline. */
export function cumulativeEtb(timeline = [], scrubIndex = Infinity) {
  if (!Array.isArray(timeline) || timeline.length === 0) return 0;
  const limit = Number.isFinite(scrubIndex) ? scrubIndex : timeline.length - 1;
  const entry = timeline.filter((row) => Number(row.storeyIndex) <= limit).pop()
    || timeline.find((row) => Number(row.storeyIndex) === limit);
  return entry ? Number(entry.cumulativeEtb) || 0 : 0;
}

/** A short, honest label for the scrubber's current position. */
export function scrubLabel(levels = [], scrubIndex = 0) {
  const level = levels[Math.min(Math.max(scrubIndex, 0), Math.max(levels.length - 1, 0))];
  if (!level) return 'No levels';
  return `${level.name} · ${level.elevationM.toFixed(1)} m · ${level.completionPct}%`;
}

/**
 * Group IFC meshes onto the project's levels.
 *
 * A mesh belongs to the highest level whose elevation is at or below the mesh's lowest point
 * (with a small tolerance for slab thickness), which is how a storey is contained in IFC too.
 * Returns a Map of storeyIndex -> meshes; anything below the ground level goes to level 0, and
 * anything unmeasured is left to the caller rather than guessed.
 */
export function assignMeshesToStoreys(meshes = [], levels = [], { toleranceM = 0.05 } = {}) {
  const assigned = new Map();
  if (!meshes.length || !levels.length) return assigned;

  meshes.forEach((entry) => {
    const bottom = Number(entry.minUpM);
    if (!Number.isFinite(bottom)) return;
    let match = levels[0].index;
    levels.forEach((level) => {
      if (bottom + toleranceM >= level.elevationM) match = level.index;
    });
    if (!assigned.has(match)) assigned.set(match, []);
    assigned.get(match).push(entry.mesh);
  });

  return assigned;
}

/** ETB formatting for the inspector and the slider, in the country's own currency. */
export function formatEtb(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return 'ETB 0';
  return `ETB ${amount.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
}
