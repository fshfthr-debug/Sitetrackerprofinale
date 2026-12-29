/**
 * Coordinate reference system (CRS) layer — GIS stage 2.
 *
 * Supported CRSs (WGS 84 datum only):
 *   EPSG:4326          WGS 84 geographic, degrees. Drawing x = longitude, y = latitude.
 *   EPSG:32601–32660   WGS 84 / UTM zone 1N–60N (northern hemisphere), metres.
 *   EPSG:32701–32760   WGS 84 / UTM zone 1S–60S (southern hemisphere), metres.
 *   EPSG:32637 = UTM zone 37N (central meridian 39°E), EPSG:32638 = UTM zone 38N (45°E).
 *
 * Transformations use proj4js (a JavaScript port of PROJ) with WGS 84 definitions for each
 * supported CRS. The ellipsoid and Transverse Mercator parameters come from proj4js.
 *
 * No function in this module assigns a CRS to data. CRS values are always supplied explicitly.
 */
import proj4 from 'proj4';
import { deg, rad, type Vec2 } from './vec';

export const WGS84_A = 6378137;
export const WGS84_F = 1 / 298.257223563;
export const WGS84_E2 = WGS84_F * (2 - WGS84_F);
export const MEAN_EARTH_RADIUS_M = 6371008.8;

const UTM_K0 = 0.9996;
const UTM_FALSE_EASTING = 500000;
const UTM_FALSE_NORTHING_SOUTH = 10000000;

export type CrsKind = 'geographic' | 'utm';

export interface CrsInfo {
  /** Canonical code, for example "EPSG:32637". */
  code: string;
  epsg: number;
  kind: CrsKind;
  name: string;
  datum: 'WGS 84';
  /** Unit of the drawing coordinates in this CRS. */
  coordinateUnit: 'degree' | 'metre';
  /** UTM fields (set when kind = 'utm'). */
  zone?: number;
  hemisphere?: 'N' | 'S';
  /** Central meridian in degrees east. */
  centralMeridian?: number;
  falseEasting?: number;
  falseNorthing?: number;
  scaleFactor?: number;
  areaOfUse: string;
}

export class CrsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CrsError';
  }
}

export function normalizeCrsCode(input: string): string {
  const t = String(input ?? '')
    .trim()
    .toUpperCase();
  if (/^\d+$/.test(t)) return `EPSG:${t}`;
  if (/^EPSG\s*:\s*\d+$/.test(t)) return `EPSG:${t.replace(/^EPSG\s*:\s*/, '')}`;
  return t;
}

const cache = new Map<string, CrsInfo>();

/** Describe a supported CRS. Throws CrsError for unknown or unsupported codes. */
export function describeCrs(codeInput: string): CrsInfo {
  const code = normalizeCrsCode(codeInput);
  const hit = cache.get(code);
  if (hit) return hit;
  const m = /^EPSG:(\d+)$/.exec(code);
  if (!m) {
    throw new CrsError(`"${String(codeInput)}" is not an EPSG code. Use the form EPSG:32637.`);
  }
  const epsg = Number(m[1]);
  let info: CrsInfo | null = null;
  if (epsg === 4326) {
    info = {
      code: 'EPSG:4326',
      epsg,
      kind: 'geographic',
      name: 'WGS 84 (latitude/longitude)',
      datum: 'WGS 84',
      coordinateUnit: 'degree',
      areaOfUse: 'World',
    };
  } else if (epsg >= 32601 && epsg <= 32660) {
    info = utmInfo(epsg, epsg - 32600, 'N');
  } else if (epsg >= 32701 && epsg <= 32760) {
    info = utmInfo(epsg, epsg - 32700, 'S');
  }
  if (!info) {
    throw new CrsError(
      `CRS "${code}" is not supported. Supported CRSs: EPSG:4326, and WGS 84 UTM zones EPSG:32601–32660 (north) and EPSG:32701–32760 (south). For example EPSG:32637 (UTM 37N) or EPSG:32638 (UTM 38N).`,
    );
  }
  cache.set(code, info);
  return info;
}

function utmInfo(epsg: number, zone: number, hemisphere: 'N' | 'S'): CrsInfo {
  const west = 6 * zone - 186;
  const east = 6 * zone - 180;
  return {
    code: `EPSG:${epsg}`,
    epsg,
    kind: 'utm',
    name: `WGS 84 / UTM zone ${zone}${hemisphere}`,
    datum: 'WGS 84',
    coordinateUnit: 'metre',
    zone,
    hemisphere,
    centralMeridian: -183 + 6 * zone,
    falseEasting: UTM_FALSE_EASTING,
    falseNorthing: hemisphere === 'S' ? UTM_FALSE_NORTHING_SOUTH : 0,
    scaleFactor: UTM_K0,
    areaOfUse: `Between ${west}°E and ${east}°E, ${hemisphere === 'N' ? 'north of the equator' : 'south of the equator'}`,
  };
}

export function isGeographicCrs(code: string | null | undefined): boolean {
  const info = tryDescribeCrs(code);
  return info?.kind === 'geographic';
}

/** Errors that block planar engineering calculations (lengths, areas, volumes) for a CRS. */
export function engineeringCrsErrors(code: string | null | undefined, label: string): string[] {
  if (!code) return [];
  const info = tryDescribeCrs(code);
  if (!info) return [`${label} CRS "${code}" is not supported by the CRS engine, so planar engineering quantities cannot be checked.`];
  if (info.kind === 'geographic') {
    return [`${label} CRS ${info.code} is geographic (degrees). Planar lengths, areas and volumes need projected metre coordinates; reproject to a UTM CRS first.`];
  }
  return [];
}

export function tryDescribeCrs(code: string | null | undefined): CrsInfo | null {
  if (!code) return null;
  try {
    return describeCrs(code);
  } catch {
    return null;
  }
}

export interface CrsOption {
  code: string;
  label: string;
  group: string;
}

/** All supported CRSs, grouped for selection lists. */
export function crsOptions(): CrsOption[] {
  const out: CrsOption[] = [
    { code: 'EPSG:4326', label: 'EPSG:4326 — WGS 84 latitude/longitude (degrees)', group: 'Geographic' },
  ];
  for (let z = 1; z <= 60; z++) {
    out.push({
      code: `EPSG:${32600 + z}`,
      label: `EPSG:${32600 + z} — WGS 84 / UTM zone ${z}N`,
      group: 'UTM northern hemisphere',
    });
  }
  for (let z = 1; z <= 60; z++) {
    out.push({
      code: `EPSG:${32700 + z}`,
      label: `EPSG:${32700 + z} — WGS 84 / UTM zone ${z}S`,
      group: 'UTM southern hemisphere',
    });
  }
  return out;
}

/** UTM zone (1–60) for a longitude/latitude in degrees. */
export function utmZoneForLonLat(lonDeg: number, latDeg: number): number {
  if (!Number.isFinite(lonDeg)) throw new CrsError('Longitude must be a finite number.');
  if (!Number.isFinite(latDeg) || latDeg < -90 || latDeg > 90) {
    throw new CrsError(`Latitude ${latDeg} is outside [-90, 90].`);
  }
  const lon = ((((lonDeg + 180) % 360) + 360) % 360) - 180;
  if (lon === 180) return 60;
  return Math.min(60, Math.max(1, Math.floor((lon + 180) / 6) + 1));
}

export function crsForUtmZone(zone: number, hemisphere: 'N' | 'S'): string {
  if (!Number.isInteger(zone) || zone < 1 || zone > 60) {
    throw new CrsError(`UTM zone ${zone} is not valid (1–60).`);
  }
  return `EPSG:${(hemisphere === 'S' ? 32700 : 32600) + zone}`;
}

// ---- Transverse Mercator on WGS 84 (proj4js / PROJ definitions) ---------

const GEO_DEF = '+proj=longlat +datum=WGS84 +no_defs';

function utmDef(zone: number, hemisphere: 'N' | 'S'): string {
  return `+proj=utm +zone=${zone}${hemisphere === 'S' ? ' +south' : ''} +datum=WGS84 +units=m +no_defs`;
}

/** Latitude/longitude (degrees) to UTM easting/northing (metres). */
export function geographicToUtm(
  latDeg: number,
  lonDeg: number,
  zone: number,
  hemisphere?: 'N' | 'S',
): { easting: number; northing: number } {
  if (!Number.isFinite(latDeg) || !Number.isFinite(lonDeg)) {
    throw new CrsError('Latitude and longitude must be finite numbers.');
  }
  if (latDeg < -90 || latDeg > 90) {
    throw new CrsError(`Latitude ${latDeg} is outside the valid range [-90, 90].`);
  }
  if (lonDeg < -180 || lonDeg > 180) {
    throw new CrsError(`Longitude ${lonDeg} is outside the valid range [-180, 180].`);
  }
  if (!Number.isInteger(zone) || zone < 1 || zone > 60) {
    throw new CrsError(`UTM zone ${zone} is not valid (1–60).`);
  }
  const hemi: 'N' | 'S' = hemisphere ?? (latDeg >= 0 ? 'N' : 'S');
  let out: number[];
  try {
    out = proj4(GEO_DEF, utmDef(zone, hemi), [lonDeg, latDeg]);
  } catch {
    throw new CrsError('The projection library could not convert this point.');
  }
  const [easting, northing] = out;
  if (!Number.isFinite(easting) || !Number.isFinite(northing)) {
    throw new CrsError('The projection library returned non-finite coordinates.');
  }
  return { easting, northing };
}

/** UTM easting/northing (metres) to latitude/longitude (degrees). */
export function utmToGeographic(
  easting: number,
  northing: number,
  zone: number,
  hemisphere: 'N' | 'S',
): { lat: number; lon: number } {
  if (!Number.isFinite(easting) || !Number.isFinite(northing)) {
    throw new CrsError('Easting and northing must be finite numbers.');
  }
  if (!Number.isInteger(zone) || zone < 1 || zone > 60) {
    throw new CrsError(`UTM zone ${zone} is not valid (1–60).`);
  }
  let out: number[];
  try {
    out = proj4(utmDef(zone, hemisphere), GEO_DEF, [easting, northing]);
  } catch {
    throw new CrsError('The projection library could not convert these UTM coordinates.');
  }
  const [lon, lat] = out;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    throw new CrsError('The projection library returned non-finite latitude/longitude.');
  }
  return { lat, lon };
}

// ---- CRS to CRS transformation ------------------------------------------

function toGeographic(p: Vec2, info: CrsInfo): { lon: number; lat: number } {
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) {
    throw new CrsError('Coordinates are not finite numbers.');
  }
  if (info.kind === 'geographic') {
    if (p.x < -180 || p.x > 180) {
      throw new CrsError(`Longitude ${p.x} is outside the valid range [-180, 180] of ${info.code}.`);
    }
    if (p.y < -90 || p.y > 90) {
      throw new CrsError(`Latitude ${p.y} is outside the valid range [-90, 90] of ${info.code}.`);
    }
    return { lon: p.x, lat: p.y };
  }
  return utmToGeographic(p.x, p.y, info.zone!, info.hemisphere!);
}

/**
 * Transform one point between two supported CRSs.
 * Throws CrsError for unsupported CRSs or coordinates outside the valid range of a geographic CRS.
 */
export function transformPoint(p: Vec2, fromCode: string, toCode: string): Vec2 {
  const from = describeCrs(fromCode);
  const to = describeCrs(toCode);
  if (from.code === to.code) return { x: p.x, y: p.y };
  const geo = toGeographic(p, from);
  if (to.kind === 'geographic') return { x: geo.lon, y: geo.lat };
  const u = geographicToUtm(geo.lat, geo.lon, to.zone!, to.hemisphere!);
  return { x: u.easting, y: u.northing };
}

/** Check whether drawing units are consistent with a CRS's coordinate unit. */
export function crsUnitWarnings(crsCode: string, units: string): string[] {
  const info = tryDescribeCrs(crsCode);
  if (!info) return [];
  const out: string[] = [];
  if (info.coordinateUnit === 'metre' && units !== 'm') {
    out.push(`CRS ${info.code} coordinates are metres but drawing units are "${units}".`);
  }
  if (info.coordinateUnit === 'degree') {
    out.push(`CRS ${info.code} coordinates are degrees; drawing length unit "${units}" is not a coordinate unit.`);
  }
  return out;
}

/** Non-fatal checks: does a coordinate look plausible for the given CRS? */
export function coordinateWarnings(p: Vec2, crsCode: string): string[] {
  const info = describeCrs(crsCode);
  const out: string[] = [];
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) {
    out.push('Coordinates are not finite numbers.');
    return out;
  }
  if (info.kind === 'utm') {
    if (p.x < 100000 || p.x > 900000) {
      out.push(`Easting ${p.x.toFixed(1)} lies outside the usual range 100000–900000 of UTM zone ${info.zone}.`);
    }
    if (p.y < -1000 || p.y > 10100000) {
      out.push(`Northing ${p.y.toFixed(1)} lies outside the usual range 0–10000000 of UTM zone ${info.zone}${info.hemisphere}.`);
    } else if (p.x < 160000 || p.x > 840000) {
      out.push(`Point is far from the central meridian (${info.centralMeridian}°E) of UTM zone ${info.zone}; check the UTM zone.`);
    }
  } else if (p.x < -180 || p.x > 180 || p.y < -90 || p.y > 90) {
    out.push('Coordinates lie outside longitude ±180° / latitude ±90°, so they are not valid for EPSG:4326.');
  }
  return out;
}

/** Area-of-use check: does the coordinate fall inside the CRS's stated area of use? */
export function areaOfUseWarnings(p: Vec2, crsCode: string): string[] {
  const info = describeCrs(crsCode);
  const out: string[] = [];
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return ['Coordinates are not finite numbers.'];
  if (info.kind === 'utm') {
    let lon: number;
    let lat: number;
    try {
      const g = utmToGeographic(p.x, p.y, info.zone!, info.hemisphere!);
      lon = g.lon;
      lat = g.lat;
    } catch {
      return [`Coordinates could not be converted for the area-of-use check of ${info.code}.`];
    }
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) {
      return [`Coordinates lie outside the area of use of ${info.code}.`];
    }
    const west = 6 * info.zone! - 186;
    const east = 6 * info.zone! - 180;
    if (lon < west - 1e-9 || lon > east + 1e-9) {
      out.push(
        `Point lies outside the area of use of ${info.code} (${west}°E to ${east}°E): longitude ${lon.toFixed(4)}°.`,
      );
    }
    if (lat > 84 || lat < -80) {
      out.push(`Point lies outside the usual UTM latitude range (80°S to 84°N): latitude ${lat.toFixed(4)}°.`);
    }
  } else if (p.x < -180 || p.x > 180 || p.y < -90 || p.y > 90) {
    out.push(`Point lies outside the area of use of ${info.code} (longitude ±180°, latitude ±90°).`);
  }
  return out;
}

// ---- Geodesic helpers (for drawings whose CRS is EPSG:4326) --------------

/** Great-circle distance on a sphere of mean Earth radius. Inputs are (lon, lat) in degrees (x, y). */
export function geodesicDistanceMeters(a: Vec2, b: Vec2): number {
  const dLat = rad(b.y - a.y);
  const dLon = rad(b.x - a.x);
  const s =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(rad(a.y)) * Math.cos(rad(b.y)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 2 * MEAN_EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Initial bearing from a to b in degrees clockwise from north. Inputs are (lon, lat). */
export function initialBearingDeg(a: Vec2, b: Vec2): number {
  const phi1 = rad(a.y);
  const phi2 = rad(b.y);
  const dLam = rad(b.x - a.x);
  const y = Math.sin(dLam) * Math.cos(phi2);
  const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLam);
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

/** Spherical polygon area (square metres) on a sphere of mean Earth radius. Inputs are (lon, lat). */
export function geodesicAreaSqMeters(ring: Vec2[]): number {
  if (ring.length < 3) return 0;
  let total = 0;
  for (let i = 0; i < ring.length; i++) {
    const p1 = ring[i];
    const p2 = ring[(i + 1) % ring.length];
    total += rad(p2.x - p1.x) * (2 + Math.sin(rad(p1.y)) + Math.sin(rad(p2.y)));
  }
  return Math.abs((total * MEAN_EARTH_RADIUS_M * MEAN_EARTH_RADIUS_M) / 2);
}
