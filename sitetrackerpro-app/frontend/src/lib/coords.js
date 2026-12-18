import axios from 'axios';
import proj4 from 'proj4';

// Shared coordinate helpers for the Map & GIS canvas and the 3D ground plane: formatting,
// UTM 37N conversion, the hovered/locked point used by Ctrl+C, the confirmation toast, and
// saving the pinned point as the project's building anchor.

const API_URL = process.env.REACT_APP_API_URL || '';
const WGS84_DEF = '+proj=longlat +datum=WGS84 +no_defs';
const UTM37N_DEF = '+proj=utm +zone=37 +datum=WGS84 +units=m +no_defs';
export const UTM37N_LABEL = 'UTM 37N';

function normalisePoint(point) {
  if (!point) return null;
  const lat = Number(point.lat);
  const lng = Number(point.lng !== undefined ? point.lng : point.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng };
}

export function toUtm37N(point) {
  const p = normalisePoint(point);
  if (!p) return null;
  try {
    const [easting, northing] = proj4(WGS84_DEF, UTM37N_DEF, [p.lng, p.lat]);
    if (!Number.isFinite(easting) || !Number.isFinite(northing)) return null;
    return { easting, northing, zone: 37, hemisphere: 'N' };
  } catch (err) {
    return null;
  }
}

export function formatLatLngPoint(point) {
  const p = normalisePoint(point);
  if (!p) return '';
  const ns = p.lat >= 0 ? 'N' : 'S';
  const ew = p.lng >= 0 ? 'E' : 'W';
  return `${Math.abs(p.lat).toFixed(6)}° ${ns}, ${Math.abs(p.lng).toFixed(6)}° ${ew}`;
}

export function formatUtm37N(point) {
  const utm = toUtm37N(point);
  if (!utm) return '';
  return `${utm.easting.toFixed(2)} E, ${utm.northing.toFixed(2)} N · ${UTM37N_LABEL}`;
}

// ------------------------------------------------------------------ clipboard

export async function copyTextToClipboard(text) {
  const value = String(text || '');
  if (!value) return false;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch (err) {
      // Fall through to the legacy path (for example a non-secure preview origin).
    }
  }
  try {
    const area = document.createElement('textarea');
    area.value = value;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.left = '-9999px';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch (err) {
    return false;
  }
}

export async function copyCoordinateText(text, label = 'Coordinate') {
  // Confirm at once so the toast does not wait on a clipboard permission prompt; if the copy is
  // refused, replace it with the error message.
  showToast(`${label} copied`);
  const ok = await copyTextToClipboard(text);
  if (!ok) showToast('Could not copy coordinate', 'error');
  return ok;
}

// ------------------------------------------------------------- coordinate store

let hover = null;
let locked = null;
const coordinateSubscribers = new Set();

function emitCoordinates() {
  const state = getCoordinateState();
  coordinateSubscribers.forEach(callback => {
    try { callback(state); } catch (err) { /* keep notifying the rest */ }
  });
}

export function getCoordinateState() {
  return { hover, locked, active: locked || hover };
}

export function subscribeCoordinates(callback) {
  coordinateSubscribers.add(callback);
  return () => coordinateSubscribers.delete(callback);
}

export function setHoverCoordinate(point) {
  const next = normalisePoint(point);
  const same = (!next && !hover)
    || (next && hover && Math.abs(next.lat - hover.lat) < 1e-7 && Math.abs(next.lng - hover.lng) < 1e-7);
  if (same) return;
  hover = next;
  emitCoordinates();
}

export function setLockedCoordinate(point) {
  locked = normalisePoint(point);
  emitCoordinates();
}

export function clearLockedCoordinate() {
  if (!locked) return;
  locked = null;
  emitCoordinates();
}

export function copyActiveCoordinate() {
  const { active } = getCoordinateState();
  if (!active) return false;
  copyCoordinateText(formatLatLngPoint(active), 'Coordinate');
  return true;
}

// ------------------------------------------------------------------- toast store

let toast = null;
let toastTimer = null;
const toastSubscribers = new Set();

function emitToast() {
  toastSubscribers.forEach(callback => {
    try { callback(toast); } catch (err) { /* keep notifying the rest */ }
  });
}

export function showToast(message, tone = 'ok') {
  toast = { message: String(message || ''), tone, id: Date.now() };
  emitToast();
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toast = null;
    toastTimer = null;
    emitToast();
  }, 2600);
}

export function subscribeToast(callback) {
  toastSubscribers.add(callback);
  return () => toastSubscribers.delete(callback);
}

// ------------------------------------------------------- building anchor save

/**
 * Move the project's building anchor to the pinned point. The georeferencing PUT replaces the
 * whole record, so read the current record first and keep its CRS, rotation, scale, datum and
 * notes; only the anchor changes and the model origin is re-derived by the server.
 */
export async function setBuildingAnchor({ projectId, token, point, elevation }) {
  if (!projectId) throw new Error('Open a project first.');
  if (!token) throw new Error('Sign in again to change the building anchor.');
  const p = normalisePoint(point);
  if (!p) throw new Error('Pinned coordinate is not valid.');
  const headers = { Authorization: `Bearer ${token}` };

  let current = {};
  try {
    const response = await axios.get(`${API_URL}/api/gis/georeferencing/${projectId}`, { headers });
    current = response.data || {};
  } catch (err) {
    // A project with no georeferencing answers configured: false rather than an error; a real
    // network error still deserves to be shown.
    if (!err?.response || err.response.status >= 500) {
      throw new Error(err?.response?.data?.error || err.message || 'Could not read the current georeferencing.');
    }
  }

  const hasElevation = elevation !== undefined && elevation !== null && Number.isFinite(Number(elevation));
  const keepElevation = hasElevation ? Number(elevation) : (current.anchor && current.anchor.elevation !== undefined ? current.anchor.elevation : null);
  const payload = {
    crs: current.crs || 'EPSG:32637',
    verticalDatum: current.verticalDatum ?? null,
    anchor: { lat: p.lat, lon: p.lng, elevation: keepElevation },
    modelOrigin: { east: null, north: null, up: current.modelOrigin ? current.modelOrigin.up ?? null : null },
    rotationDeg: current.rotationDeg ?? 0,
    scale: current.scale ?? 1,
    zOffset: current.zOffset ?? 0,
    northReference: current.northReference || 'grid',
    notes: current.notes || '',
    verifiedBy: current.verifiedBy || ''
  };

  const response = await axios.put(`${API_URL}/api/gis/georeferencing/${projectId}`, payload, { headers });
  const result = response.data || {};
  window.dispatchEvent(new CustomEvent('stp:georef-updated', { detail: { projectId, anchor: payload.anchor } }));
  return result;
}
