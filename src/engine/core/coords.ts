/**
 * Coordinate read-outs for the status bar and the ID / LATLONG commands.
 * Latitude/longitude is shown only when the drawing has an explicit CRS.
 */
import {
  crsForUtmZone,
  geographicToUtm,
  transformPoint,
  tryDescribeCrs,
  utmZoneForLonLat,
} from './crs';
import { formatNumber, type LengthUnit } from './units';
import type { Vec2 } from './vec';

export interface CoordinateReadout {
  primary: string;
  secondary: string | null;
  title: string;
  crsKind: 'none' | 'geographic' | 'utm';
}

/** Format a number with thousands separators and a fixed number of decimals (locale independent). */
export function groupedNumber(v: number, digits = 3): string {
  if (!Number.isFinite(v)) return '—';
  const neg = v < 0;
  const s = Math.abs(v).toFixed(digits);
  const [intPart, frac] = s.split('.');
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}${grouped}${frac !== undefined ? `.${frac}` : ''}`;
}

export function formatLatLon(lon: number, lat: number): string {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lon >= 0 ? 'E' : 'W';
  return `Lat ${Math.abs(lat).toFixed(6)}° ${ns}  Lon ${Math.abs(lon).toFixed(6)}° ${ew}`;
}

export function formatEastingNorthing(easting: number, northing: number, digits = 3): string {
  return `E ${groupedNumber(easting, digits)}  N ${groupedNumber(northing, digits)} m`;
}

/** Short CRS label for the status bar. Never guesses: null means "not set". */
export function crsShortLabel(code: string | null | undefined): string {
  if (!code) return 'not set (local coordinates)';
  const info = tryDescribeCrs(code);
  if (!info) return `${code} (unsupported)`;
  return info.kind === 'utm' ? `${info.code} · UTM ${info.zone}${info.hemisphere}` : `${info.code} · WGS 84 lat/long`;
}

export function cursorReadout(p: Vec2 | null, crs: string | null, precision = 3, units: LengthUnit = 'm'): CoordinateReadout {
  const digits = Math.max(0, Math.min(8, Math.round(precision)));
  const info = tryDescribeCrs(crs);
  if (!info) {
    return {
      primary: p ? `X ${formatNumber(p.x, digits)} ${units}  Y ${formatNumber(p.y, digits)} ${units}` : 'X —  Y —',
      secondary: null,
      title: `Local drawing coordinates in ${units}. No CRS is assigned, so latitude/longitude is not shown.`,
      crsKind: 'none',
    };
  }
  if (!p) {
    return {
      primary: info.kind === 'geographic' ? 'Lon —  Lat —' : 'E —  N —',
      secondary: null,
      title: `${info.code} — ${info.name}`,
      crsKind: info.kind,
    };
  }
  if (info.kind === 'utm') {
    let secondary: string | null = null;
    try {
      const geo = transformPoint(p, info.code, 'EPSG:4326');
      secondary = formatLatLon(geo.x, geo.y);
    } catch {
      secondary = 'Latitude/longitude is unavailable for this point.';
    }
    return {
      primary: formatEastingNorthing(p.x, p.y, digits),
      secondary,
      title: `${info.code} — ${info.name}. Easting/northing in metres and WGS 84 latitude/longitude.`,
      crsKind: 'utm',
    };
  }
  // Geographic CRS: x = longitude, y = latitude (degrees).
  const inRange = p.x >= -180 && p.x <= 180 && p.y >= -90 && p.y <= 90;
  if (!inRange) {
    return {
      primary: formatLatLon(p.x, p.y),
      secondary: 'Point is outside the valid longitude/latitude range',
      title: `${info.code} — ${info.name}`,
      crsKind: 'geographic',
    };
  }
  const zone = utmZoneForLonLat(p.x, p.y);
  const hemisphere: 'N' | 'S' = p.y >= 0 ? 'N' : 'S';
  const code = crsForUtmZone(zone, hemisphere);
  const u = geographicToUtm(p.y, p.x, zone, hemisphere);
  return {
    primary: formatLatLon(p.x, p.y),
    secondary: `UTM ${zone}${hemisphere} (${code})  E ${groupedNumber(u.easting, digits)}  N ${groupedNumber(u.northing, digits)} m`,
    title: `${info.code} — ${info.name}. Longitude/latitude in degrees and UTM easting/northing in metres.`,
    crsKind: 'geographic',
  };
}
