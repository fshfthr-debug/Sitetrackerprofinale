import { describe, expect, it } from 'vitest';
import path from 'node:path';
import initSqlJs from 'sql.js';
import {
  parseKml,
  parseShapefile,
  parseDbf,
  shapefileCrsFromPrj,
  parseGeoPackageGeometry,
  parseGeoPackageDatabase,
  readWkb,
} from '../src/engine/core/gisFormats';
import { engine } from '../src/engineInstance';
import { gpkgBlob, littleWkbLine, littleWkbPoint } from './helpers/gisFixtures';

// ---- KML ------------------------------------------------------------------

const KML = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>Site KML</name>
    <Placemark>
      <name>Point A</name>
      <ExtendedData><Data name="code"><value>P1</value></Data></ExtendedData>
      <Point><coordinates>38.75,9.02,0</coordinates></Point>
    </Placemark>
    <Placemark>
      <name>Line B</name>
      <LineString><coordinates>38.75,9.02 38.76,9.03</coordinates></LineString>
    </Placemark>
    <Placemark>
      <name>Area C</name>
      <Polygon>
        <outerBoundaryIs><LinearRing><coordinates>
          38.75,9.02 38.76,9.02 38.76,9.03 38.75,9.03
        </coordinates></LinearRing></outerBoundaryIs>
      </Polygon>
    </Placemark>
    <Placemark><name>Empty</name></Placemark>
  </Document>
</kml>`;

describe('KML import', () => {
  it('parses points, lines and polygons in EPSG:4326 with names and extended data', () => {
    const res = parseKml(KML, 'fallback');
    expect(res.name).toBe('Site KML');
    expect(res.crs).toBe('EPSG:4326');
    expect(res.features).toHaveLength(3);
    const types = res.features.map((f) => f.geometry.type).sort();
    expect(types).toEqual(['LineString', 'Point', 'Polygon']);
    const point = res.features.find((f) => f.geometry.type === 'Point')!;
    expect(point.geometry.coordinates).toEqual([38.75, 9.02]);
    expect(point.properties.name).toBe('Point A');
    expect(point.properties.code).toBe('P1');
    const poly = res.features.find((f) => f.geometry.type === 'Polygon')!;
    const ring = (poly.geometry.coordinates as number[][][])[0];
    expect(ring).toHaveLength(5);
    expect(ring[0]).toEqual(ring[ring.length - 1]);
    expect(res.warnings.some((w) => w.includes('Empty'))).toBe(true);
  });

  it('rejects non-KML XML and KML without features', () => {
    expect(() => parseKml('<root/>')).toThrow(/not KML/);
    expect(() => parseKml('<kml><Document/></kml>')).toThrow(/no supported features/);
  });

  it('imports KML text into the active drawing as a GIS layer', () => {
    engine.sessions = [];
    engine.activeSessionId = null;
    engine.newDrawing('KML test');
    const res = engine.importKmlText(KML, 'site.kml');
    expect(res.ok).toBe(true);
    expect(res.features).toBe(3);
    expect(res.layerIds).toHaveLength(1);
    const layers = engine.doc.orderedGisLayers();
    expect(layers).toHaveLength(1);
    expect(layers[0].crs).toBe('EPSG:4326');
    expect(layers[0].name).toBe('Site KML');
    expect(layers[0].features).toHaveLength(3);
  });
});

// ---- Shapefile builders ---------------------------------------------------

function buildPointShp(points: [number, number][]): ArrayBuffer {
  const recordBytes = 8 + 20;
  const total = 100 + points.length * recordBytes;
  const buf = new ArrayBuffer(total);
  const view = new DataView(buf);
  view.setInt32(0, 9994, false);
  view.setInt32(24, total / 2, false);
  view.setInt32(28, 1000, true);
  view.setInt32(32, 1, true); // Point
  let offset = 100;
  points.forEach(([x, y], i) => {
    view.setInt32(offset, i + 1, false);
    view.setInt32(offset + 4, 10, false); // 20 bytes = 10 words
    view.setInt32(offset + 8, 1, true);
    view.setFloat64(offset + 12, x, true);
    view.setFloat64(offset + 20, y, true);
    offset += recordBytes;
  });
  return buf;
}

function buildPolygonShp(rings: [number, number][][]): ArrayBuffer {
  const numParts = rings.length;
  const numPoints = rings.reduce((n, r) => n + r.length, 0);
  const contentLen = 4 + 32 + 8 + 4 * numParts + 16 * numPoints;
  const total = 100 + 8 + contentLen;
  const buf = new ArrayBuffer(total);
  const view = new DataView(buf);
  view.setInt32(0, 9994, false);
  view.setInt32(24, total / 2, false);
  view.setInt32(28, 1000, true);
  view.setInt32(32, 5, true); // Polygon
  const cs = 108;
  view.setInt32(100, 1, false);
  view.setInt32(104, contentLen / 2, false);
  view.setInt32(cs, 5, true);
  view.setInt32(cs + 36, numParts, true);
  view.setInt32(cs + 40, numPoints, true);
  let startPoint = 0;
  let pointOffset = cs + 44 + 4 * numParts;
  rings.forEach((ring, i) => {
    view.setInt32(cs + 44 + 4 * i, startPoint, true);
    startPoint += ring.length;
    for (const [x, y] of ring) {
      view.setFloat64(pointOffset, x, true);
      view.setFloat64(pointOffset + 8, y, true);
      pointOffset += 16;
    }
  });
  return buf;
}

function buildDbf(rows: { name: string; value: number }[]): ArrayBuffer {
  const nameLen = 10;
  const valueLen = 8;
  const headerLen = 32 + 32 * 2 + 1;
  const recordLen = 1 + nameLen + valueLen;
  const total = headerLen + rows.length * recordLen + 1;
  const bytes = new Uint8Array(total);
  const view = new DataView(bytes.buffer);
  bytes[0] = 0x03;
  view.setUint32(4, rows.length, true);
  view.setUint16(8, headerLen, true);
  view.setUint16(10, recordLen, true);
  const writeField = (off: number, name: string, type: string, len: number, decimals: number) => {
    for (let i = 0; i < name.length; i++) bytes[off + i] = name.charCodeAt(i);
    bytes[off + 11] = type.charCodeAt(0);
    bytes[off + 16] = len;
    bytes[off + 17] = decimals;
  };
  writeField(32, 'NAME', 'C', nameLen, 0);
  writeField(64, 'VALUE', 'N', valueLen, 2);
  bytes[96] = 0x0d;
  rows.forEach((row, i) => {
    const off = headerLen + i * recordLen;
    bytes[off] = 0x20;
    for (let k = 0; k < nameLen; k++) bytes[off + 1 + k] = 0x20;
    for (let k = 0; k < row.name.length && k < nameLen; k++) bytes[off + 1 + k] = row.name.charCodeAt(k);
    const num = row.value.toFixed(2).padStart(valueLen, ' ');
    for (let k = 0; k < valueLen; k++) bytes[off + 1 + nameLen + k] = num.charCodeAt(k);
  });
  bytes[total - 1] = 0x1a;
  return bytes.buffer;
}

const UTM37_PRJ =
  'PROJCS["WGS_1984_UTM_Zone_37N",GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],UNIT["Meter",1.0]]';
const WGS84_PRJ = 'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';

describe('Shapefile import', () => {
  it('maps .prj WKT to supported EPSG codes and rejects others', () => {
    expect(shapefileCrsFromPrj(UTM37_PRJ)).toBe('EPSG:32637');
    expect(shapefileCrsFromPrj(WGS84_PRJ)).toBe('EPSG:4326');
    expect(shapefileCrsFromPrj('PROJCS["NAD83 / UTM zone 10N",AUTHORITY["EPSG","26910"]]')).toBeNull();
    expect(shapefileCrsFromPrj('')).toBeNull();
  });

  it('parses a point shapefile with DBF attributes and CRS from .prj', () => {
    const shp = buildPointShp([
      [500000, 997000],
      [500010, 997010],
    ]);
    const dbf = buildDbf([
      { name: 'P1', value: 12.5 },
      { name: 'P2', value: 7 },
    ]);
    const res = parseShapefile(shp, { dbf, prj: UTM37_PRJ, name: 'points.shp' });
    expect(res.name).toBe('points');
    expect(res.crs).toBe('EPSG:32637');
    expect(res.features).toHaveLength(2);
    expect(res.features[0].geometry).toEqual({ type: 'Point', coordinates: [500000, 997000] });
    expect(res.features[0].properties.NAME).toBe('P1');
    expect(res.features[0].properties.VALUE).toBe(12.5);
    expect(res.features[1].properties.NAME).toBe('P2');
    expect(res.features[1].properties.VALUE).toBe(7);
    expect(res.metadata.propertyFields).toEqual(['NAME', 'VALUE']);
  });

  it('needs a .prj or an explicit CRS and never guesses', () => {
    const shp = buildPointShp([[0, 0]]);
    expect(() => parseShapefile(shp)).toThrow(/no \.prj/);
    expect(() => parseShapefile(shp, { prj: 'LOCAL_CS["Local grid"]' })).toThrow(/does not map/);
    const res = parseShapefile(shp, { crsInput: 'EPSG:4326' });
    expect(res.crs).toBe('EPSG:4326');
    expect(res.features[0].properties).toEqual({});
  });

  it('parses polygon rings into a polygon with a hole', () => {
    const outer: [number, number][] = [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ];
    const hole: [number, number][] = [
      [2, 2],
      [4, 2],
      [4, 4],
      [2, 4],
      [2, 2],
    ];
    const shp = buildPolygonShp([outer, hole]);
    const res = parseShapefile(shp, { prj: WGS84_PRJ });
    expect(res.features).toHaveLength(1);
    const geom = res.features[0].geometry;
    expect(geom.type).toBe('Polygon');
    expect((geom.coordinates as number[][][]).length).toBe(2);
  });

  it('parses DBF records with numeric and character fields', () => {
    const dbf = parseDbf(buildDbf([{ name: 'Road', value: 3.25 }]));
    expect(dbf.fields.map((f) => f.name)).toEqual(['NAME', 'VALUE']);
    expect(dbf.records[0]).toEqual({ NAME: 'Road', VALUE: 3.25 });
  });

  it('imports a shapefile into the active drawing as a GIS layer', () => {
    engine.sessions = [];
    engine.activeSessionId = null;
    engine.newDrawing('Shapefile test');
    const shp = buildPointShp([[500000, 997000]]);
    const res = engine.importShapefile(shp, 'wells.shp', { prj: UTM37_PRJ });
    expect(res.ok).toBe(true);
    expect(res.features).toBe(1);
    const layers = engine.doc.orderedGisLayers();
    expect(layers).toHaveLength(1);
    expect(layers[0].crs).toBe('EPSG:32637');
    expect(layers[0].name).toBe('wells');
    // Removing the layer is one undo step.
    engine.undo();
    expect(engine.doc.orderedGisLayers()).toHaveLength(0);
  });

  it('accepts an explicit CRS through the engine when the .prj is missing or unsupported', () => {
    engine.sessions = [];
    engine.activeSessionId = null;
    engine.newDrawing('Shapefile CRS test');
    const shp = buildPointShp([[500000, 997000]]);
    // No .prj and no CRS: fails with a clear warning and adds no layer.
    const missing = engine.importShapefile(shp, 'noprj.shp');
    expect(missing.ok).toBe(false);
    expect(missing.warnings.join(' ')).toMatch(/no \.prj/);
    expect(engine.doc.orderedGisLayers()).toHaveLength(0);
    // Explicit CRS: succeeds and stores the layer with that CRS.
    const explicit = engine.importShapefile(shp, 'explicit.shp', { crsInput: 'EPSG:4326' });
    expect(explicit.ok).toBe(true);
    expect(explicit.features).toBe(1);
    expect(engine.doc.orderedGisLayers()[0].crs).toBe('EPSG:4326');
    // Unsupported .prj overridden by the explicit CRS chosen in the dialog.
    const overridden = engine.importShapefile(shp, 'local.shp', {
      prj: 'PROJCS["NAD83 / UTM zone 10N",AUTHORITY["EPSG","26910"]]',
      crsInput: 'EPSG:32637',
    });
    expect(overridden.ok).toBe(true);
    expect(engine.doc.orderedGisLayers()[1].crs).toBe('EPSG:32637');
  });
});

// ---- GeoPackage -----------------------------------------------------------

describe('GeoPackage read (WKB + SQLite)', () => {
  it('parses a GeoPackage geometry header followed by WKB', () => {
    const point = parseGeoPackageGeometry(gpkgBlob(littleWkbPoint(38.75, 9.02)));
    expect(point).toEqual({ type: 'Point', coordinates: [38.75, 9.02] });
    const withEnv = parseGeoPackageGeometry(gpkgBlob(littleWkbPoint(1, 2), 4326, 1));
    expect(withEnv).toEqual({ type: 'Point', coordinates: [1, 2] });
    const empty = gpkgBlob(littleWkbPoint(0, 0));
    empty[3] |= 0x10;
    expect(parseGeoPackageGeometry(empty)).toBeNull();
    expect(() => parseGeoPackageGeometry(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).toThrow(/GP magic/);
  });

  it('reads WKB line strings and big-endian points', () => {
    const line = readWkb({ view: new DataView(littleWkbLine([[0, 0], [1, 1]]).buffer), offset: 0 });
    expect(line).toEqual({ type: 'LineString', coordinates: [[0, 0], [1, 1]] });
    const be = new ArrayBuffer(21);
    const view = new DataView(be);
    view.setUint8(0, 0);
    view.setUint32(1, 1, false);
    view.setFloat64(5, 4, false);
    view.setFloat64(13, 5, false);
    expect(readWkb({ view, offset: 0 })).toEqual({ type: 'Point', coordinates: [4, 5] });
  });

  it('reads feature tables from a GeoPackage database and maps the CRS', async () => {
    const SQL = await initSqlJs({
      locateFile: (file: string) => path.join(process.cwd(), 'node_modules', 'sql.js', 'dist', file),
    });
    const db = new SQL.Database();
    db.run('CREATE TABLE gpkg_contents (table_name TEXT, data_type TEXT, srs_id INTEGER)');
    db.run('CREATE TABLE gpkg_geometry_columns (table_name TEXT, column_name TEXT, srs_id INTEGER)');
    db.run('CREATE TABLE wells (fid INTEGER PRIMARY KEY, name TEXT, depth REAL, geom BLOB)');
    db.run('CREATE TABLE pipes (fid INTEGER PRIMARY KEY, geom BLOB)');
    db.run("INSERT INTO gpkg_contents VALUES ('wells', 'features', 4326)");
    db.run("INSERT INTO gpkg_contents VALUES ('pipes', 'features', 99999)");
    db.run("INSERT INTO gpkg_geometry_columns VALUES ('wells', 'geom', 4326)");
    db.run("INSERT INTO gpkg_geometry_columns VALUES ('pipes', 'geom', 99999)");
    db.run('INSERT INTO wells VALUES (1, ?, ?, ?)', ['W1', 12.5, gpkgBlob(littleWkbPoint(38.75, 9.02))]);
    db.run('INSERT INTO wells VALUES (2, ?, ?, ?)', ['W2', 8, gpkgBlob(littleWkbPoint(38.76, 9.03))]);
    db.run('INSERT INTO pipes VALUES (1, ?)', [gpkgBlob(littleWkbLine([[0, 0], [1, 1]]), 99999)]);

    const adapter = {
      exec: (sql: string) => db.exec(sql).map((r) => ({ columns: r.columns, values: r.values as unknown[][] })),
    };
    const res = parseGeoPackageDatabase(adapter);
    expect(res.tables).toHaveLength(2);
    const wells = res.tables.find((t) => t.name === 'wells')!;
    expect(wells.crs).toBe('EPSG:4326');
    expect(wells.features).toHaveLength(2);
    expect(wells.features[0].properties).toEqual({ fid: 1, name: 'W1', depth: 12.5 });
    expect(wells.features[0].geometry).toEqual({ type: 'Point', coordinates: [38.75, 9.02] });
    const pipes = res.tables.find((t) => t.name === 'pipes')!;
    expect(pipes.crs).toBeNull();
    expect(pipes.features).toHaveLength(1);
    expect(res.warnings.some((w) => w.includes('99999'))).toBe(true);
    db.close();
  });
});
