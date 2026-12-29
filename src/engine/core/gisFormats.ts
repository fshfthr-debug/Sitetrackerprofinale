/**
 * GIS import formats: KML, ESRI Shapefile (.shp + .dbf + .prj) and GeoPackage.
 *
 * CRS rules follow the GIS layer model:
 *  - KML coordinates are WGS 84 longitude/latitude by the OGC KML standard (stated explicitly).
 *  - Shapefile CRS is read from the .prj file when it maps to a supported EPSG code, or the
 *    caller states it explicitly. No CRS is guessed.
 *  - GeoPackage CRS comes from the table srs_id when it maps to a supported EPSG code.
 */
import { parseXml, type XmlNode } from './xml';
import { describeCrs } from './crs';
import { newId } from './ids';
import {
  validateGisGeometry,
  type GisFeature,
  type GisGeometry,
} from './gis';

export interface GisFormatParseResult {
  name: string;
  /** CRS code, or null when the source has no supported CRS. Never guessed. */
  crs: string | null;
  features: GisFeature[];
  metadata: Record<string, unknown>;
  warnings: string[];
}

// ---------------------------------------------------------------------------
// KML
// ---------------------------------------------------------------------------

function localName(name: string): string {
  const i = name.indexOf(':');
  return i >= 0 ? name.slice(i + 1) : name;
}

function childElements(node: XmlNode, name?: string): XmlNode[] {
  return node.children.filter(
    (c): c is XmlNode => c.type === 'element' && (name === undefined || localName(c.name) === name),
  );
}

function textOf(node: XmlNode): string {
  return node.children
    .filter((c): c is { type: 'text'; text: string } => c.type === 'text')
    .map((c) => c.text)
    .join('')
    .trim();
}

function firstDescendant(node: XmlNode, name: string): XmlNode | undefined {
  for (const c of childElements(node)) {
    if (localName(c.name) === name) return c;
    const inner = firstDescendant(c, name);
    if (inner) return inner;
  }
  return undefined;
}

function collectDescendants(node: XmlNode, name: string, out: XmlNode[] = []): XmlNode[] {
  for (const c of childElements(node)) {
    if (localName(c.name) === name) out.push(c);
    collectDescendants(c, name, out);
  }
  return out;
}

function parseKmlCoordinates(text: string): number[][] {
  const out: number[][] = [];
  const tuples = text.trim().split(/\s+/);
  for (const t of tuples) {
    if (!t) continue;
    const parts = t.split(',');
    if (parts.length < 2) continue;
    const lon = Number(parts[0]);
    const lat = Number(parts[1]);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    out.push([lon, lat]);
  }
  return out;
}

function closeRing(ring: number[][]): number[][] {
  if (ring.length < 3) return ring;
  const a = ring[0];
  const b = ring[ring.length - 1];
  if (a[0] === b[0] && a[1] === b[1]) return ring;
  return [...ring, [a[0], a[1]]];
}

function parseKmlGeometry(node: XmlNode): GisGeometry[] {
  const kind = localName(node.name);
  if (kind === 'Point') {
    const c = firstDescendant(node, 'coordinates');
    const pts = c ? parseKmlCoordinates(textOf(c)) : [];
    return pts.length ? [{ type: 'Point', coordinates: pts[0] }] : [];
  }
  if (kind === 'LineString') {
    const c = firstDescendant(node, 'coordinates');
    const pts = c ? parseKmlCoordinates(textOf(c)) : [];
    return pts.length >= 2 ? [{ type: 'LineString', coordinates: pts }] : [];
  }
  if (kind === 'LinearRing') {
    const c = firstDescendant(node, 'coordinates');
    const pts = c ? parseKmlCoordinates(textOf(c)) : [];
    const ring = closeRing(pts);
    return ring.length >= 4 ? [{ type: 'Polygon', coordinates: [ring] }] : [];
  }
  if (kind === 'Polygon') {
    const rings: number[][][] = [];
    const outerBoundary = childElements(node, 'outerBoundaryIs')[0] ?? node;
    const outer = firstDescendant(outerBoundary, 'coordinates');
    if (outer) {
      const ring = closeRing(parseKmlCoordinates(textOf(outer)));
      if (ring.length >= 4) rings.push(ring);
    }
    for (const inner of childElements(node, 'innerBoundaryIs')) {
      const c = firstDescendant(inner, 'coordinates');
      if (!c) continue;
      const ring = closeRing(parseKmlCoordinates(textOf(c)));
      if (ring.length >= 4) rings.push(ring);
    }
    return rings.length ? [{ type: 'Polygon', coordinates: rings }] : [];
  }
  if (kind === 'MultiGeometry') {
    const out: GisGeometry[] = [];
    for (const c of childElements(node)) {
      const local = localName(c.name);
      if (['Point', 'LineString', 'Polygon', 'LinearRing', 'MultiGeometry'].includes(local)) {
        out.push(...parseKmlGeometry(c));
      }
    }
    return out;
  }
  return [];
}

/** Parse KML text into GIS features in EPSG:4326 (KML coordinates are lon/lat). */
export function parseKml(text: string, fallbackName = 'KML layer'): GisFormatParseResult {
  const { root, errors } = parseXml(text);
  if (!root) throw new Error(`The file is not valid KML: ${errors[0] ?? 'no XML root found'}`);
  if (localName(root.name) !== 'kml') {
    throw new Error(`The file is not KML (root element is <${root.name}>).`);
  }
  const warnings: string[] = [];
  let name = fallbackName;
  const docNode = firstDescendant(root, 'Document') ?? root;
  const nameNode = childElements(docNode, 'name')[0];
  if (nameNode && textOf(nameNode)) name = textOf(nameNode);

  const features: GisFeature[] = [];
  const placemarks = collectDescendants(root, 'Placemark');
  for (const pm of placemarks) {
    const props: Record<string, unknown> = {};
    const pmName = childElements(pm, 'name')[0];
    if (pmName && textOf(pmName)) props.name = textOf(pmName);
    const pmDesc = childElements(pm, 'description')[0];
    if (pmDesc && textOf(pmDesc)) props.description = textOf(pmDesc);
    for (const data of collectDescendants(pm, 'Data')) {
      const key = data.attributes.name;
      const valueNode = childElements(data, 'value')[0];
      if (key) props[key] = valueNode ? textOf(valueNode) : '';
    }
    for (const sd of collectDescendants(pm, 'SimpleData')) {
      const key = sd.attributes.name;
      if (key) props[key] = textOf(sd);
    }
    const geometries: GisGeometry[] = [];
    for (const c of childElements(pm)) {
      const local = localName(c.name);
      if (['Point', 'LineString', 'Polygon', 'LinearRing', 'MultiGeometry'].includes(local)) {
        geometries.push(...parseKmlGeometry(c));
      }
    }
    if (!geometries.length) {
      warnings.push(`Skipped placemark "${props.name ?? '(no name)'}": no supported geometry.`);
      continue;
    }
    for (const geometry of geometries) {
      const issue = validateGisGeometry(geometry);
      if (issue) {
        warnings.push(`Skipped a geometry: ${issue}`);
        continue;
      }
      features.push({ id: newId('feat'), geometry, properties: { ...props } });
    }
  }
  if (!features.length) throw new Error('The KML file has no supported features.');

  const types = Array.from(new Set(features.map((f) => f.geometry.type)));
  const fields = new Set<string>();
  for (const f of features) for (const k of Object.keys(f.properties)) fields.add(k);
  return {
    name,
    crs: 'EPSG:4326',
    features,
    metadata: { format: 'KML', featureCount: features.length, geometryTypes: types, propertyFields: Array.from(fields) },
    warnings,
  };
}

// ---------------------------------------------------------------------------
// ESRI Shapefile
// ---------------------------------------------------------------------------

/** Map a .prj WKT string to a supported EPSG code, or null when it cannot be mapped. */
export function shapefileCrsFromPrj(prj: string): string | null {
  const text = prj.trim();
  if (!text) return null;
  // Only WGS 84 datums map to the supported WGS 84 CRSs; other datums (for example NAD83) are not guessed.
  if (!/WGS[ _]?(?:19)?84/i.test(text)) return null;
  const utm = /UTM[_ ]?(?:Zone[_ ]?)?(\d{1,2})([NS])\b/i.exec(text);
  if (utm) {
    const zone = Number(utm[1]);
    if (zone >= 1 && zone <= 60) {
      const base = utm[2].toUpperCase() === 'N' ? 32600 : 32700;
      return `EPSG:${base + zone}`;
    }
  }
  if (/^(GEOGCS|GEOGCRS)\[/i.test(text)) return 'EPSG:4326';
  return null;
}

interface DbfTable {
  fields: { name: string; type: string }[];
  records: Record<string, unknown>[];
}

function decodeAscii(bytes: Uint8Array, start: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) {
    const b = bytes[start + i];
    if (b === 0) break;
    out += String.fromCharCode(b);
  }
  return out;
}

/** Parse a dBASE (.dbf) attribute table that belongs to a shapefile. */
export function parseDbf(buffer: ArrayBuffer | Uint8Array): DbfTable {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 32) throw new Error('The DBF attribute file is too short.');
  const numRecords = view.getUint32(4, true);
  const headerLength = view.getUint16(8, true);
  const recordLength = view.getUint16(10, true);
  const fields: { name: string; type: string; length: number; decimals: number }[] = [];
  for (let off = 32; off + 32 <= headerLength && off + 32 <= bytes.byteLength; off += 32) {
    if (bytes[off] === 0x0d) break;
    const name = decodeAscii(bytes, off, 11).trim();
    if (!name) break;
    const type = String.fromCharCode(bytes[off + 11]);
    const length = bytes[off + 16];
    const decimals = bytes[off + 17];
    fields.push({ name, type, length, decimals });
  }
  const records: Record<string, unknown>[] = [];
  let offset = headerLength;
  for (let i = 0; i < numRecords && offset + recordLength <= bytes.byteLength; i++, offset += recordLength) {
    if (bytes[offset] === 0x2a) continue; // deleted record
    const rec: Record<string, unknown> = {};
    let fieldOffset = offset + 1;
    for (const f of fields) {
      const raw = decodeAscii(bytes, fieldOffset, f.length).trim();
      fieldOffset += f.length;
      if (raw === '') {
        rec[f.name] = null;
      } else if (f.type === 'N' || f.type === 'F') {
        const n = Number(raw);
        rec[f.name] = Number.isFinite(n) ? n : raw;
      } else if (f.type === 'L') {
        rec[f.name] = raw === 'T' || raw === 't' || raw === 'Y' || raw === 'y';
      } else {
        rec[f.name] = raw;
      }
    }
    records.push(rec);
  }
  return { fields: fields.map((f) => ({ name: f.name, type: f.type })), records };
}

function ringSignedArea(ring: number[][]): number {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    a += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  }
  return a / 2;
}

function ringContains(ring: number[][], pt: number[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    const intersect = yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function closeRingCoords(ring: number[][]): number[][] {
  if (ring.length < 3) return ring;
  const a = ring[0];
  const b = ring[ring.length - 1];
  if (a[0] === b[0] && a[1] === b[1]) return ring;
  return [...ring, [a[0], a[1]]];
}

/** Group polygon rings into polygons with holes using containment. */
function ringsToPolygons(rings: number[][][]): GisGeometry | null {
  const closed = rings.map(closeRingCoords).filter((r) => r.length >= 4);
  if (!closed.length) return null;
  closed.sort((a, b) => Math.abs(ringSignedArea(b)) - Math.abs(ringSignedArea(a)));
  const polys: { outer: number[][]; holes: number[][][] }[] = [];
  for (const ring of closed) {
    let parent: { outer: number[][]; holes: number[][][] } | null = null;
    for (const p of polys) {
      if (ringContains(p.outer, ring[0])) {
        if (!parent || Math.abs(ringSignedArea(p.outer)) < Math.abs(ringSignedArea(parent.outer))) parent = p;
      }
    }
    if (parent) parent.holes.push(ring);
    else polys.push({ outer: ring, holes: [] });
  }
  if (polys.length === 1) {
    return { type: 'Polygon', coordinates: [polys[0].outer, ...polys[0].holes] };
  }
  return { type: 'MultiPolygon', coordinates: polys.map((p) => [p.outer, ...p.holes]) };
}

/** Parse a .shp geometry file into GeoJSON-style geometries. */
export function parseShp(buffer: ArrayBuffer | Uint8Array): { geometries: (GisGeometry | null)[]; warnings: string[]; shapeType: number } {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 100) throw new Error('The shapefile is too short.');
  const fileCode = view.getInt32(0, false);
  if (fileCode !== 9994) throw new Error('The file is not an ESRI Shapefile (bad file code).');
  const shapeType = view.getInt32(32, true);
  const warnings: string[] = [];
  const geometries: (GisGeometry | null)[] = [];
  let offset = 100;
  let skipped = 0;
  while (offset + 8 <= bytes.byteLength) {
    const contentLength = view.getInt32(offset + 4, false) * 2;
    const cs = offset + 8;
    if (contentLength <= 0 || cs + contentLength > bytes.byteLength) break;
    const type = view.getInt32(cs, true);
    try {
      if (type === 0) {
        geometries.push(null);
      } else if (type === 1 || type === 11 || type === 21) {
        geometries.push({ type: 'Point', coordinates: [view.getFloat64(cs + 4, true), view.getFloat64(cs + 12, true)] });
      } else if (type === 8 || type === 18 || type === 28) {
        const numPoints = view.getInt32(cs + 36, true);
        if (numPoints < 0 || cs + 40 + numPoints * 16 > cs + contentLength) {
          skipped++;
          geometries.push(null);
        } else {
          const pts: number[][] = [];
          for (let i = 0; i < numPoints; i++) {
            const p = cs + 40 + i * 16;
            pts.push([view.getFloat64(p, true), view.getFloat64(p + 8, true)]);
          }
          geometries.push({ type: 'MultiPoint', coordinates: pts });
        }
      } else if (type === 3 || type === 13 || type === 23 || type === 5 || type === 15 || type === 25) {
        const numParts = view.getInt32(cs + 36, true);
        const numPoints = view.getInt32(cs + 40, true);
        const partsOffset = cs + 44;
        const pointsOffset = partsOffset + numParts * 4;
        if (numParts < 0 || numPoints < 0 || pointsOffset + numPoints * 16 > cs + contentLength) {
          skipped++;
          geometries.push(null);
        } else {
          const parts: number[] = [];
          for (let i = 0; i < numParts; i++) parts.push(view.getInt32(partsOffset + i * 4, true));
          parts.push(numPoints);
          const rings: number[][][] = [];
          for (let i = 0; i < numParts; i++) {
            const from = parts[i];
            const to = parts[i + 1];
            if (!(to > from) || from < 0 || to > numPoints) continue;
            const ring: number[][] = [];
            for (let k = from; k < to; k++) {
              const p = pointsOffset + k * 16;
              ring.push([view.getFloat64(p, true), view.getFloat64(p + 8, true)]);
            }
            if (ring.length >= 2) rings.push(ring);
          }
          if (type === 5 || type === 15 || type === 25) {
            const poly = ringsToPolygons(rings);
            if (poly) geometries.push(poly);
            else {
              skipped++;
              geometries.push(null);
            }
          } else if (rings.length === 1) {
            geometries.push({ type: 'LineString', coordinates: rings[0] });
          } else if (rings.length > 1) {
            geometries.push({ type: 'MultiLineString', coordinates: rings });
          } else {
            skipped++;
            geometries.push(null);
          }
        }
      } else {
        skipped++;
        geometries.push(null);
        if (warnings.length < 5) warnings.push(`Skipped a record with unsupported shape type ${type}.`);
      }
    } catch {
      skipped++;
      geometries.push(null);
    }
    offset = cs + contentLength;
  }
  if (skipped > 0) warnings.push(`${skipped} shapefile record(s) were skipped (null, empty or unsupported geometry).`);
  return { geometries, warnings, shapeType };
}

export interface ShapefileParseOptions {
  dbf?: ArrayBuffer | Uint8Array | null;
  prj?: string | null;
  /** Explicit CRS. Used when the .prj is missing or cannot be mapped to a supported EPSG code. */
  crsInput?: string | null;
  name?: string;
}

/** Parse a shapefile set (.shp, optional .dbf and .prj) into GIS features. */
export function parseShapefile(shp: ArrayBuffer | Uint8Array, opts: ShapefileParseOptions = {}): GisFormatParseResult {
  const warnings: string[] = [];
  const shpResult = parseShp(shp);
  warnings.push(...shpResult.warnings);

  let crsCode: string;
  if (opts.crsInput && opts.crsInput.trim()) {
    crsCode = describeCrs(opts.crsInput).code;
  } else if (opts.prj && opts.prj.trim()) {
    const mapped = shapefileCrsFromPrj(opts.prj);
    if (!mapped) {
      throw new Error(
        'The .prj file does not map to a supported EPSG code (WGS 84 or a WGS 84 UTM zone). State the CRS explicitly to import this shapefile.',
      );
    }
    crsCode = describeCrs(mapped).code;
    warnings.push(`Shapefile CRS read from the .prj file: ${crsCode}.`);
  } else {
    throw new Error(
      'The shapefile has no .prj file. State the CRS explicitly to import it. No CRS is guessed.',
    );
  }

  const attributes = opts.dbf ? parseDbf(opts.dbf) : null;
  const features: GisFeature[] = [];
  for (let i = 0; i < shpResult.geometries.length; i++) {
    const geometry = shpResult.geometries[i];
    if (!geometry) continue;
    const issue = validateGisGeometry(geometry);
    if (issue) {
      warnings.push(`Skipped a feature: ${issue}`);
      continue;
    }
    const props: Record<string, unknown> = attributes?.records[i] ? { ...attributes.records[i] } : {};
    features.push({
      id: typeof props.fid === 'number' || typeof props.fid === 'string' ? String(props.fid) : newId('feat'),
      geometry,
      properties: props,
    });
  }
  if (!features.length) throw new Error('The shapefile has no supported features.');
  const types = Array.from(new Set(features.map((f) => f.geometry.type)));
  const fields = attributes ? attributes.fields.map((f) => f.name) : [];
  return {
    name: opts.name?.replace(/\.[^.]+$/, '') || 'Shapefile layer',
    crs: crsCode,
    features,
    metadata: {
      format: 'Shapefile',
      shapeType: shpResult.shapeType,
      featureCount: features.length,
      geometryTypes: types,
      propertyFields: fields,
      hasDbf: Boolean(attributes),
    },
    warnings,
  };
}

// ---------------------------------------------------------------------------
// GeoPackage (SQLite) — WKB geometry parsing
// ---------------------------------------------------------------------------

interface WkbCursor {
  view: DataView;
  offset: number;
}

function readU8(c: WkbCursor): number {
  return c.view.getUint8(c.offset++);
}

function readU32(c: WkbCursor, little: boolean): number {
  const v = c.view.getUint32(c.offset, little);
  c.offset += 4;
  return v;
}

function readPoint(c: WkbCursor, little: boolean): number[] {
  const x = c.view.getFloat64(c.offset, little);
  const y = c.view.getFloat64(c.offset + 8, little);
  c.offset += 16;
  return [x, y];
}

function readCoord(c: WkbCursor, little: boolean, hasZ: boolean, hasM: boolean): number[] {
  const p = readPoint(c, little);
  if (hasZ) c.offset += 8;
  if (hasM) c.offset += 8;
  return p;
}

/** Read one WKB geometry starting at the cursor. Returns null for unsupported types. */
export function readWkb(c: WkbCursor): GisGeometry | null {
  const little = readU8(c) === 1;
  const rawType = readU32(c, little);
  const hasZ = (rawType & 0x80000000) !== 0 || (rawType >= 1000 && rawType < 4000);
  const hasM = (rawType & 0x40000000) !== 0 || (rawType >= 2000 && rawType < 4000);
  const hasSrid = (rawType & 0x20000000) !== 0;
  const baseType = rawType & 0x0fffffff;
  const type = rawType >= 1000 && rawType < 4000 ? baseType % 1000 : baseType;
  if (hasSrid) readU32(c, little);

  switch (type) {
    case 1:
      return { type: 'Point', coordinates: readCoord(c, little, hasZ, hasM) };
    case 2: {
      const n = readU32(c, little);
      const pts: number[][] = [];
      for (let i = 0; i < n; i++) pts.push(readCoord(c, little, hasZ, hasM));
      return { type: 'LineString', coordinates: pts };
    }
    case 3: {
      const rings = readU32(c, little);
      const coords: number[][][] = [];
      for (let r = 0; r < rings; r++) {
        const n = readU32(c, little);
        const ring: number[][] = [];
        for (let i = 0; i < n; i++) ring.push(readCoord(c, little, hasZ, hasM));
        coords.push(ring);
      }
      return { type: 'Polygon', coordinates: coords };
    }
    case 4: {
      const n = readU32(c, little);
      const pts: number[][] = [];
      for (let i = 0; i < n; i++) {
        const g = readWkb(c);
        if (g && g.type === 'Point') pts.push(g.coordinates as number[]);
      }
      return { type: 'MultiPoint', coordinates: pts };
    }
    case 5: {
      const n = readU32(c, little);
      const lines: number[][][] = [];
      for (let i = 0; i < n; i++) {
        const g = readWkb(c);
        if (g && g.type === 'LineString') lines.push(g.coordinates as number[][]);
      }
      return { type: 'MultiLineString', coordinates: lines };
    }
    case 6: {
      const n = readU32(c, little);
      const polys: number[][][][] = [];
      for (let i = 0; i < n; i++) {
        const g = readWkb(c);
        if (g && g.type === 'Polygon') polys.push(g.coordinates as number[][][]);
      }
      return { type: 'MultiPolygon', coordinates: polys };
    }
    default:
      return null;
  }
}

/** Parse a GeoPackage binary geometry blob (GP header + WKB). */
export function parseGeoPackageGeometry(blob: Uint8Array): GisGeometry | null {
  if (blob.byteLength < 8) return null;
  if (blob[0] !== 0x47 || blob[1] !== 0x50) throw new Error('Invalid GeoPackage geometry blob (missing GP magic).');
  const flags = blob[3];
  const empty = (flags & 0x10) !== 0;
  const envelopeIndicator = (flags >> 1) & 0x07;
  const envelopeBytes = envelopeIndicator === 0 ? 0 : envelopeIndicator === 1 ? 32 : envelopeIndicator === 2 || envelopeIndicator === 3 ? 48 : 64;
  if (empty) return null;
  const wkbOffset = 8 + envelopeBytes;
  if (wkbOffset >= blob.byteLength) return null;
  const view = new DataView(blob.buffer, blob.byteOffset + wkbOffset, blob.byteLength - wkbOffset);
  const cursor: WkbCursor = { view, offset: 0 };
  return readWkb(cursor);
}

export interface SqlDatabaseLike {
  exec(sql: string): { columns: string[]; values: unknown[][] }[];
}

export interface GeoPackageTable {
  name: string;
  crs: string | null;
  features: GisFeature[];
  warnings: string[];
}

export interface GeoPackageParseResult {
  tables: GeoPackageTable[];
  warnings: string[];
}

function srsToCrs(srsId: number, warnings: string[], tableName: string): string | null {
  if (srsId === 4326) return 'EPSG:4326';
  if (srsId >= 32601 && srsId <= 32660) return `EPSG:${srsId}`;
  if (srsId >= 32701 && srsId <= 32760) return `EPSG:${srsId}`;
  warnings.push(
    `GeoPackage table "${tableName}" uses SRS ${srsId}, which is not a supported CRS (WGS 84 or UTM). The layer is kept without a CRS and is not displayed.`,
  );
  return null;
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function sqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/** Read feature tables from an opened GeoPackage (SQLite) database. */
export function parseGeoPackageDatabase(db: SqlDatabaseLike, fallbackName = 'GeoPackage'): GeoPackageParseResult {
  const warnings: string[] = [];
  let tables: { table_name: string; srs_id: number | null }[] = [];
  try {
    const res = db.exec("SELECT table_name, srs_id FROM gpkg_contents WHERE data_type = 'features'");
    tables = (res[0]?.values ?? []).map((row) => ({
      table_name: String(row[0]),
      srs_id: typeof row[1] === 'number' ? row[1] : null,
    }));
  } catch {
    throw new Error('The file is not a GeoPackage (no gpkg_contents table).');
  }
  if (!tables.length) throw new Error('The GeoPackage has no feature tables.');

  const out: GeoPackageTable[] = [];
  for (const t of tables) {
    const tableWarnings: string[] = [];
    let geomColumn: string | null = null;
    let srsId = t.srs_id ?? 0;
    try {
      const g = db.exec(
        `SELECT column_name, srs_id FROM gpkg_geometry_columns WHERE table_name = ${sqlString(t.table_name)}`,
      );
      const row = g[0]?.values?.[0];
      if (row) {
        geomColumn = String(row[0]);
        if (typeof row[1] === 'number') srsId = row[1];
      }
    } catch {
      // gpkg_geometry_columns is optional for very old GeoPackages; fall back to geometry column detection below.
    }
    const crs = srsToCrs(srsId, tableWarnings, t.table_name);
    let result;
    try {
      result = db.exec(`SELECT * FROM ${quoteIdent(t.table_name)}`);
    } catch (err) {
      warnings.push(`GeoPackage table "${t.table_name}" could not be read: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    const columns = result[0]?.columns ?? [];
    const rows = result[0]?.values ?? [];
    let geomIndex = geomColumn ? columns.indexOf(geomColumn) : -1;
    if (geomIndex < 0) geomIndex = columns.findIndex((c) => c.toLowerCase() === 'geom' || c.toLowerCase() === 'geometry');
    else geomColumn = columns[geomIndex];
    if (geomIndex < 0) {
      warnings.push(`GeoPackage table "${t.table_name}" has no geometry column and was skipped.`);
      continue;
    }
    const features: GisFeature[] = [];
    for (const row of rows) {
      const raw = row[geomIndex];
      let geometry: GisGeometry | null = null;
      try {
        if (raw instanceof Uint8Array) geometry = parseGeoPackageGeometry(raw);
        else if (raw && typeof raw === 'object' && 'length' in raw) geometry = parseGeoPackageGeometry(Uint8Array.from(raw as ArrayLike<number>));
      } catch (err) {
        if (tableWarnings.length < 10) tableWarnings.push(`Skipped a geometry: ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }
      if (!geometry) continue;
      const issue = validateGisGeometry(geometry);
      if (issue) {
        if (tableWarnings.length < 10) tableWarnings.push(`Skipped a feature: ${issue}`);
        continue;
      }
      const properties: Record<string, unknown> = {};
      for (let i = 0; i < columns.length; i++) {
        if (i === geomIndex) continue;
        const v = row[i];
        if (v !== null && v !== undefined) properties[columns[i]] = v instanceof Uint8Array ? `[blob ${v.byteLength} bytes]` : v;
      }
      features.push({ id: newId('feat'), geometry, properties });
    }
    for (const w of tableWarnings) warnings.push(`GeoPackage table "${t.table_name}": ${w}`);
    if (!features.length) {
      warnings.push(`GeoPackage table "${t.table_name}" has no supported features.`);
      continue;
    }
    out.push({
      name: t.table_name || fallbackName,
      crs,
      features,
      warnings: tableWarnings,
    });
  }
  if (!out.length) throw new Error('The GeoPackage has no supported features.');
  return { tables: out, warnings };
}
