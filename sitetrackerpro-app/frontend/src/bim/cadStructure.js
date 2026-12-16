// ---------------------------------------------------------------------------
// Reading a CAD floor plan as structure, in the browser.
//
// The drawing is parsed on the server (POST /api/cad/structure): the DXF is read
// by backend/dxf.js and grouped by backend/cad-structure.js, so the browser never
// re-implements DXF. This file only puts that answer into metres and into the
// local scene frame, where east is +x, north is −z and the drawing's middle is the
// origin — the same frame the twin's footprint and the BIM viewer use.
// ---------------------------------------------------------------------------

const API_URL = process.env.REACT_APP_API_URL || '';

/** The endpoint that reads a drawing as structure without storing it. */
export const CAD_STRUCTURE_PATH = '/api/cad/structure';

/**
 * Shown as soon as a .dwg is picked, before anything is sent.
 * The browser cannot read DWG. Only the server's converter can, and not every
 * server has it, so DXF is always the safe choice.
 */
export const DWG_NOTICE = 'DWG needs the converter on the server. Save the drawing as DXF if this file does not open.';

/** True when the chosen file is a DWG, in any letter case. */
export const isDwgFile = (file) => /\.dwg$/i.test(String((file && file.name) || ''));

const ringOf = (geometry) => {
  if (!geometry) return [];
  if (geometry.type === 'Polygon') return (geometry.coordinates && geometry.coordinates[0]) || [];
  if (geometry.type === 'MultiPolygon') return (geometry.coordinates && geometry.coordinates[0] && geometry.coordinates[0][0]) || [];
  if (geometry.type === 'LineString') return geometry.coordinates || [];
  return [];
};

/**
 * Upload a DXF or DWG and get the structural reading back.
 *
 * Resolves a normalised drawing: members by kind, each with its position in
 * metres and its own size, plus the floor outline and the warnings the server
 * raised. Rejects with a message a site user can act on.
 */
export async function readCadStructure(file, { token, apiUrl = API_URL } = {}) {
  if (!file) throw new Error('Choose a DXF or DWG drawing.');
  const name = String(file.name || '').toLowerCase();
  if (!/\.(dxf|dwg)$/.test(name)) {
    throw new Error('Choose a .dxf or .dwg drawing. A PDF or an image cannot be read as CAD.');
  }

  const form = new FormData();
  form.append('file', file, file.name);
  const response = await fetch(`${apiUrl}${CAD_STRUCTURE_PATH}`, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || `The drawing could not be read (HTTP ${response.status}).`);
  }
  return normaliseCadStructure(payload);
}

const emptyList = () => ({
  columns: [], beams: [], slabs: [], walls: [], steel: [], footings: [], glazing: [], rebar: []
});

// Assembly kind → the member list it belongs in. The server names the kind; the
// viewer works in lists, so this is the one place the two names meet.
const LIST_FOR_KIND = {
  'rc-column': 'columns',
  'rc-beam': 'beams',
  'ribbed-slab': 'slabs',
  'hcb-wall': 'walls',
  'steel-beam': 'steel',
  'pad-footing': 'footings',
  'curtain-wall': 'glazing',
  'rebar-cage': 'rebar'
};

/**
 * Put the server's answer into metres with the drawing's middle at the origin.
 * Every member keeps its layer, kind, size and rotation, so the 3D builder and
 * the take-off use one set of numbers.
 */
export function normaliseCadStructure(payload = {}) {
  const scale = Number(payload.unitScale) || 1;
  const bbox = Array.isArray(payload.bbox) && payload.bbox.length === 4 ? payload.bbox : [0, 0, 0, 0];
  const originX = (Number(bbox[0]) + Number(bbox[2])) / 2;
  const originY = (Number(bbox[1]) + Number(bbox[3])) / 2;
  const east = (x) => Math.round(((Number(x) - originX) * scale) * 1000) / 1000;
  const north = (y) => Math.round(((Number(y) - originY) * scale) * 1000) / 1000;

  const members = emptyList();
  (payload.entities || []).forEach((entity) => {
    const kind = entity.kind;
    const list = LIST_FOR_KIND[kind];
    if (!list || !members[list]) return;
    const ring = ringOf(entity.geometry).map(([x, y]) => [east(x), north(y)]);
    const centre = Array.isArray(entity.centre) ? entity.centre : [0, 0];
    members[list].push({
      id: entity.id,
      layer: entity.layer,
      kind,
      entity: entity.entity,
      x: east(centre[0]),
      y: north(centre[1]),
      widthM: Number(entity.widthM) || 0,
      depthM: Number(entity.depthM) || 0,
      lengthM: Number(entity.lengthM) || 0,
      areaM2: entity.areaM2 === null || entity.areaM2 === undefined ? null : Number(entity.areaM2),
      rotationDeg: Number(entity.rotationDeg) || 0,
      ring
    });
  });

  const footprintRing = payload.footprint && payload.footprint.geometry
    ? ringOf(payload.footprint.geometry).map(([x, y]) => [east(x), north(y)])
    : [];

  const counts = payload.counts || {};
  return {
    ok: true,
    file: payload.file || '',
    format: payload.format || 'dxf',
    unitScale: scale,
    detectedUnit: payload.detectedUnit || '',
    unitsNote: payload.unitsNote || '',
    layers: payload.layers || [],
    storeysFromDrawing: payload.storeys || [],
    widths: {
      xM: Math.round((Number(bbox[2]) - Number(bbox[0])) * scale * 1000) / 1000,
      yM: Math.round((Number(bbox[3]) - Number(bbox[1])) * scale * 1000) / 1000
    },
    footprint: footprintRing.length >= 3
      ? {
        ring: footprintRing,
        areaM2: payload.footprint.areaM2,
        rotationDeg: payload.footprint.rotationDeg || 0,
        layer: payload.footprint.layer || ''
      }
      : null,
    ...members,
    counts: {
      columns: members.columns.length,
      beams: members.beams.length,
      slabs: members.slabs.length,
      walls: members.walls.length,
      steel: members.steel.length,
      footings: members.footings.length,
      glazing: members.glazing.length,
      rebar: members.rebar.length,
      total: (payload.entities || []).length
    },
    warnings: payload.warnings || [],
    entityCounts: payload.entityCounts || {},
    serverCounts: counts,
    readAt: payload.readAt || new Date().toISOString()
  };
}

/** A one-line description of what the drawing gave, for a status chip. */
export function cadStructureLabel(cad) {
  if (!cad) return '';
  const parts = [];
  if (cad.counts.columns) parts.push(`${cad.counts.columns} columns`);
  if (cad.counts.beams) parts.push(`${cad.counts.beams} beams`);
  if (cad.counts.slabs) parts.push(`${cad.counts.slabs} slabs`);
  if (cad.counts.walls) parts.push(`${cad.counts.walls} walls`);
  if (cad.counts.steel) parts.push(`${cad.counts.steel} steel`);
  if (cad.counts.glazing) parts.push(`${cad.counts.glazing} glazing`);
  if (cad.counts.footings) parts.push(`${cad.counts.footings} footings`);
  return parts.length ? parts.join(' · ') : 'no structural layers';
}
