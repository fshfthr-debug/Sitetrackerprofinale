import { describe, expect, it } from 'vitest';
import { DrawingEngine } from '../src/engine/engine';
import { DrawingDocument } from '../src/engine/core/document';
import {
  coordinateWarnings,
  crsForUtmZone,
  crsOptions,
  describeCrs,
  geographicToUtm,
  geodesicAreaSqMeters,
  geodesicDistanceMeters,
  initialBearingDeg,
  normalizeCrsCode,
  transformPoint,
  tryDescribeCrs,
  utmToGeographic,
  utmZoneForLonLat,
} from '../src/engine/core/crs';
import { cursorReadout, formatLatLon, groupedNumber } from '../src/engine/core/coords';
import { serializeDocument, parseNativeJson } from '../src/engine/core/native';
import { createVerticalProfile, createGradeSegment } from '../src/engine/core/vertical';
import { exportSVG } from '../src/engine/core/svg';
import type { CircleGeometry, LineGeometry } from '../src/engine/core/types';

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

async function run(engine: DrawingEngine, inputs: string[], command: string): Promise<void> {
  const done = engine.startCommand(command);
  await tick();
  for (const input of inputs) {
    engine.submitInput(input);
    await tick();
  }
  await done;
}

function lastMessage(engine: DrawingEngine): string {
  return engine.messages[engine.messages.length - 1]?.text ?? '';
}

describe('CRS registry', () => {
  it('describes EPSG:4326 and UTM zones, including EPSG:32637 and EPSG:32638', () => {
    const geo = describeCrs('EPSG:4326');
    expect(geo.kind).toBe('geographic');
    expect(geo.coordinateUnit).toBe('degree');

    const z37 = describeCrs('EPSG:32637');
    expect(z37.kind).toBe('utm');
    expect(z37.zone).toBe(37);
    expect(z37.hemisphere).toBe('N');
    expect(z37.centralMeridian).toBe(39);
    expect(z37.falseEasting).toBe(500000);
    expect(z37.falseNorthing).toBe(0);
    expect(z37.scaleFactor).toBe(0.9996);

    const z38 = describeCrs('EPSG:32638');
    expect(z38.zone).toBe(38);
    expect(z38.centralMeridian).toBe(45);

    const south = describeCrs('EPSG:32737');
    expect(south.zone).toBe(37);
    expect(south.hemisphere).toBe('S');
    expect(south.falseNorthing).toBe(10000000);
  });

  it('accepts shorthand codes and rejects unknown or unsupported codes', () => {
    expect(normalizeCrsCode('32637')).toBe('EPSG:32637');
    expect(normalizeCrsCode('epsg: 32638')).toBe('EPSG:32638');
    expect(describeCrs('32637').code).toBe('EPSG:32637');
    expect(() => describeCrs('EPSG:9999')).toThrow(/not supported/i);
    expect(() => describeCrs('WGS84')).toThrow(/EPSG/);
    expect(() => describeCrs('EPSG:3857')).toThrow(/not supported/i);
    expect(tryDescribeCrs(null)).toBeNull();
    expect(tryDescribeCrs('EPSG:9999')).toBeNull();
  });

  it('lists 121 supported CRSs', () => {
    const opts = crsOptions();
    expect(opts).toHaveLength(121);
    expect(opts.map((o) => o.code)).toContain('EPSG:4326');
    expect(opts.map((o) => o.code)).toContain('EPSG:32637');
    expect(opts.map((o) => o.code)).toContain('EPSG:32638');
    expect(opts.map((o) => o.code)).toContain('EPSG:32760');
  });

  it('derives the UTM zone from longitude and latitude', () => {
    expect(utmZoneForLonLat(38.74, 9.03)).toBe(37);
    expect(utmZoneForLonLat(45.5, 9.03)).toBe(38);
    expect(utmZoneForLonLat(0, 0)).toBe(31);
    expect(crsForUtmZone(37, 'N')).toBe('EPSG:32637');
    expect(crsForUtmZone(38, 'N')).toBe('EPSG:32638');
    expect(crsForUtmZone(37, 'S')).toBe('EPSG:32737');
    expect(() => crsForUtmZone(61, 'N')).toThrow(/not valid/);
  });
});

describe('UTM projection on WGS 84', () => {
  it('puts the equator on the false easting at the central meridian', () => {
    const origin = geographicToUtm(0, 3, 31, 'N');
    expect(origin.easting).toBeCloseTo(500000, 6);
    expect(origin.northing).toBeCloseTo(0, 6);
    // Zone 31 west edge at the equator: known value ≈ 166021.44 m.
    const west = geographicToUtm(0, 0, 31, 'N');
    expect(west.easting).toBeCloseTo(166021.44, 1);
    expect(west.northing).toBeCloseTo(0, 6);
  });

  it('projects Addis Ababa into UTM zone 37N', () => {
    const u = geographicToUtm(9.03, 38.74, 37, 'N');
    expect(u.easting).toBeGreaterThan(470000);
    expect(u.easting).toBeLessThan(474000);
    expect(u.northing).toBeGreaterThan(996000);
    expect(u.northing).toBeLessThan(1000000);
  });

  it('applies the 10,000,000 m false northing in the southern hemisphere', () => {
    const north = geographicToUtm(-1.5, 36.8, 37, 'N');
    const south = geographicToUtm(-1.5, 36.8, 37, 'S');
    expect(north.easting).toBeCloseTo(south.easting, 6);
    expect(south.northing - north.northing).toBeCloseTo(10000000, 3);
  });

  it('round-trips latitude/longitude to UTM and back', () => {
    const cases: [number, number, number, 'N' | 'S'][] = [
      [9.03, 38.74, 37, 'N'],
      [8.98, 38.79, 37, 'N'],
      [9.6, 45.2, 38, 'N'],
      [-1.29, 36.82, 37, 'S'],
      [51.5, -0.12, 30, 'N'],
    ];
    for (const [lat, lon, zone, hemi] of cases) {
      const u = geographicToUtm(lat, lon, zone, hemi);
      const back = utmToGeographic(u.easting, u.northing, zone, hemi);
      expect(Math.abs(back.lat - lat)).toBeLessThan(1e-7);
      expect(Math.abs(back.lon - lon)).toBeLessThan(1e-7);
    }
  });

  it('rejects out-of-range input', () => {
    expect(() => geographicToUtm(95, 39, 37, 'N')).toThrow(/Latitude/);
    expect(() => geographicToUtm(9, 200, 37, 'N')).toThrow(/Longitude/);
    expect(() => geographicToUtm(9, 39, 0, 'N')).toThrow(/not valid/);
    expect(() => utmToGeographic(NaN, 0, 37, 'N')).toThrow(/finite/);
  });
});

describe('transformPoint between CRSs', () => {
  it('transforms EPSG:4326 to EPSG:32637 and back', () => {
    const p = { x: 38.74, y: 9.03 };
    const utm = transformPoint(p, 'EPSG:4326', 'EPSG:32637');
    const direct = geographicToUtm(9.03, 38.74, 37, 'N');
    expect(utm.x).toBeCloseTo(direct.easting, 6);
    expect(utm.y).toBeCloseTo(direct.northing, 6);
    const back = transformPoint(utm, 'EPSG:32637', 'EPSG:4326');
    expect(back.x).toBeCloseTo(38.74, 7);
    expect(back.y).toBeCloseTo(9.03, 7);
  });

  it('transforms between two UTM zones through latitude/longitude', () => {
    const p = { x: 471000, y: 998000 };
    const viaGeo = transformPoint(transformPoint(p, 'EPSG:32637', 'EPSG:4326'), 'EPSG:4326', 'EPSG:32638');
    const direct = transformPoint(p, 'EPSG:32637', 'EPSG:32638');
    expect(direct.x).toBeCloseTo(viaGeo.x, 6);
    expect(direct.y).toBeCloseTo(viaGeo.y, 6);
    expect(direct.x).not.toBeCloseTo(p.x, 0);
  });

  it('returns the same point for the same CRS and refuses invalid geographic coordinates', () => {
    const p = { x: 12, y: 34 };
    expect(transformPoint(p, 'EPSG:32637', 'EPSG:32637')).toEqual(p);
    expect(() => transformPoint({ x: 200, y: 9 }, 'EPSG:4326', 'EPSG:32637')).toThrow(/Longitude/);
    expect(() => transformPoint(p, 'EPSG:9999', 'EPSG:4326')).toThrow(/not supported/i);
  });

  it('warns about coordinates outside the usual range of the CRS', () => {
    expect(coordinateWarnings({ x: 500000, y: 998000 }, 'EPSG:32637')).toEqual([]);
    expect(coordinateWarnings({ x: 50000, y: 998000 }, 'EPSG:32637').length).toBeGreaterThan(0);
    expect(coordinateWarnings({ x: 500000, y: 12000000 }, 'EPSG:32637').length).toBeGreaterThan(0);
    expect(coordinateWarnings({ x: 38.74, y: 9.03 }, 'EPSG:4326')).toEqual([]);
    expect(coordinateWarnings({ x: 200, y: 9 }, 'EPSG:4326').length).toBeGreaterThan(0);
  });
});

describe('geodesic helpers', () => {
  it('computes haversine distance close to the ellipsoidal value', () => {
    const d = geodesicDistanceMeters({ x: 39, y: 9 }, { x: 39.01, y: 9 });
    expect(d).toBeGreaterThan(1090);
    expect(d).toBeLessThan(1105);
    const oneDeg = geodesicDistanceMeters({ x: 39, y: 9 }, { x: 39, y: 10 });
    expect(oneDeg).toBeGreaterThan(111190);
    expect(oneDeg).toBeLessThan(111200);
  });

  it('computes an initial bearing close to 90° for a short eastward line', () => {
    const b = initialBearingDeg({ x: 39, y: 9 }, { x: 39.01, y: 9 });
    expect(Math.abs(b - 90)).toBeLessThan(0.5);
    const north = initialBearingDeg({ x: 39, y: 9 }, { x: 39, y: 10 });
    expect(Math.abs(north)).toBeLessThan(1e-6);
  });

  it('computes the spherical area of a one-degree cell at the equator', () => {
    const cell = [
      { x: 39, y: 0 },
      { x: 40, y: 0 },
      { x: 40, y: 1 },
      { x: 39, y: 1 },
    ];
    const area = geodesicAreaSqMeters(cell);
    // About 111.2 km × 111.3 km ≈ 1.237e10 m².
    expect(area).toBeGreaterThan(1.2e10);
    expect(area).toBeLessThan(1.27e10);
    expect(geodesicAreaSqMeters(cell.slice(0, 2))).toBe(0);
  });
});

describe('coordinate read-out', () => {
  it('shows only local X/Y when no CRS is set', () => {
    const r = cursorReadout({ x: 10, y: 20 }, null);
    expect(r.crsKind).toBe('none');
    expect(r.secondary).toBeNull();
    expect(r.primary).toMatch(/X 10/);
  });

  it('shows easting/northing with latitude/longitude for UTM', () => {
    const r = cursorReadout({ x: 471000, y: 998000 }, 'EPSG:32637');
    expect(r.crsKind).toBe('utm');
    expect(r.primary).toMatch(/^E 471,000\.000\s+N 998,000\.000 m$/);
    expect(r.secondary).toMatch(/Lat 9\.0\d+° N\s+Lon 38\.7\d+° E/);
  });

  it('shows latitude/longitude with UTM zone coordinates for EPSG:4326', () => {
    const r = cursorReadout({ x: 38.74, y: 9.03 }, 'EPSG:4326');
    expect(r.crsKind).toBe('geographic');
    expect(r.primary).toBe(formatLatLon(38.74, 9.03));
    expect(r.secondary).toMatch(/UTM 37N \(EPSG:32637\)/);
    expect(r.secondary).toMatch(/E 471,\d{3}\.\d{3}/);
  });

  it('formats numbers with separators', () => {
    expect(groupedNumber(1234567.891)).toBe('1,234,567.891');
    expect(groupedNumber(-500, 1)).toBe('-500.0');
  });
});

describe('document CRS rules', () => {
  it('never transforms without an existing CRS', () => {
    const doc = new DrawingDocument({ name: 'no-crs', units: 'm' });
    doc.addEntity({ kind: 'line', a: { x: 0, y: 0 }, b: { x: 10, y: 0 } });
    const res = doc.reproject('EPSG:32637');
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/no CRS/i);
    expect(doc.state.crs).toBeNull();
    expect(doc.state.entities.size).toBe(1);
  });

  it('reprojects a line from EPSG:4326 to EPSG:32637 with a warning and one undo step', () => {
    const doc = new DrawingDocument({ name: 'geo', units: 'm', crs: 'EPSG:4326' });
    const e = doc.addEntity({ kind: 'line', a: { x: 39, y: 9 }, b: { x: 39.01, y: 9 } });
    const res = doc.reproject('EPSG:32637');
    expect(res.ok).toBe(true);
    expect(res.changed).toBe(true);
    expect(res.transformed).toBe(1);
    expect(res.from).toBe('EPSG:4326');
    expect(res.to).toBe('EPSG:32637');
    expect(res.warnings[0]).toMatch(/source CRS EPSG:4326 differs from destination CRS EPSG:32637/);
    expect(doc.state.crs).toBe('EPSG:32637');
    const g = doc.getEntity(e.id)!.geometry as LineGeometry;
    const expected = geographicToUtm(9, 39, 37, 'N');
    expect(g.a.x).toBeCloseTo(expected.easting, 6);
    expect(g.a.y).toBeCloseTo(expected.northing, 6);
    expect(doc.getEntity(e.id)!.crs).toBe('EPSG:32637');
    expect(doc.state.audit.some((a) => /CRS changed explicitly/.test(a.action))).toBe(true);

    expect(doc.undo()).toBe(true);
    expect(doc.state.crs).toBe('EPSG:4326');
    const back = doc.getEntity(e.id)!.geometry as LineGeometry;
    expect(back.a.x).toBeCloseTo(39, 9);
    expect(back.a.y).toBeCloseTo(9, 9);
  });

  it('does not transform when source and destination CRS are the same', () => {
    const doc = new DrawingDocument({ name: 'same', units: 'm', crs: 'EPSG:32637' });
    doc.addEntity({ kind: 'point', x: 471000, y: 998000 });
    const res = doc.reproject('EPSG:32637');
    expect(res.ok).toBe(true);
    expect(res.changed).toBe(false);
    expect(res.transformed).toBe(0);
    expect(res.notes[0]).toMatch(/same/i);
  });

  it('rejects unsupported target CRSs and keeps the drawing unchanged', () => {
    const doc = new DrawingDocument({ name: 'bad', units: 'm', crs: 'EPSG:32637' });
    doc.addEntity({ kind: 'point', x: 471000, y: 998000 });
    const res = doc.reproject('EPSG:9999');
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/not supported/i);
    expect(doc.state.crs).toBe('EPSG:32637');
  });

  it('aborts atomically when one entity cannot be transformed', () => {
    const doc = new DrawingDocument({ name: 'atomic', units: 'm', crs: 'EPSG:4326' });
    doc.addEntity({ kind: 'point', x: 39, y: 9 });
    doc.addEntity({ kind: 'point', x: 500, y: 9 });
    const res = doc.reproject('EPSG:32637');
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/aborted/i);
    expect(doc.state.crs).toBe('EPSG:4326');
    expect(doc.state.audit.some((a) => /reprojection/i.test(a.action))).toBe(false);
  });

  it('warns that circles and arcs are approximated from control points', () => {
    const doc = new DrawingDocument({ name: 'curves', units: 'm', crs: 'EPSG:32637' });
    const c = doc.addEntity({ kind: 'circle', c: { x: 471000, y: 998000 }, r: 50 });
    const res = doc.reproject('EPSG:32638');
    expect(res.ok).toBe(true);
    expect(res.warnings.some((w) => /circle\(s\) or arc\(s\)/.test(w))).toBe(true);
    const g = doc.getEntity(c.id)!.geometry as CircleGeometry;
    expect(g.kind).toBe('circle');
    expect(g.r).toBeGreaterThan(0);
  });

  it('refuses to reproject metre CRS coordinates when drawing units are not metres', () => {
    const doc = new DrawingDocument({ name: 'units', units: 'ft', crs: 'EPSG:32637' });
    const e = doc.addEntity({ kind: 'point', x: 471000, y: 998000 });
    const res = doc.reproject('EPSG:32638');
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/do not match CRS EPSG:32637/i);
    expect(doc.state.units).toBe('ft');
    expect(doc.state.crs).toBe('EPSG:32637');
    expect((doc.getEntity(e.id)!.geometry as { x: number; y: number }).x).toBe(471000);
  });

  it('converts design lengths explicitly when a geographic drawing with feet is reprojected to UTM', () => {
    const doc = new DrawingDocument({ name: 'geo-ft', units: 'ft', crs: 'EPSG:4326' });
    doc.addEntity({ kind: 'point', x: 39, y: 9 });
    const p = createVerticalProfile('p', 'VP', null, 'ft');
    p.grades.push(createGradeSegment('g', 0, 100, 100, 0));
    doc.addProfile(p);
    const res = doc.reproject('EPSG:32637');
    expect(res.ok).toBe(true);
    expect(doc.state.units).toBe('m');
    expect(doc.getProfile('p')!.units).toBe('m');
    // 100 ft = 30.48 m
    expect(doc.getProfile('p')!.grades[0].startElevation).toBeCloseTo(30.48, 9);
    expect(doc.getProfile('p')!.grades[0].endStation).toBeCloseTo(30.48, 9);
    expect(res.notes.some((n) => /Design lengths were converted from "ft" to "m"/.test(n))).toBe(true);
  });

  it('keeps an unsupported CRS label from a native file and warns on load', () => {
    const doc = new DrawingDocument({ name: 'legacy', units: 'm', crs: 'EPSG:32637' });
    doc.addEntity({ kind: 'point', x: 471000, y: 998000 });
    const raw = serializeDocument(doc) as unknown as { crs: string | null };
    raw.crs = 'EPSG:9999';
    const parsed = parseNativeJson(JSON.stringify(raw));
    expect(parsed.doc.state.crs).toBe('EPSG:9999');
    expect(parsed.warnings.some((w) => /not supported by the CRS engine/i.test(w))).toBe(true);
    const res = parsed.doc.reproject('EPSG:4326');
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/not supported/i);
  });

  it('writes the CRS into SVG export only when one is set', () => {
    const doc = new DrawingDocument({ name: 'svg', units: 'm', crs: 'EPSG:32637' });
    doc.addEntity({ kind: 'line', a: { x: 471000, y: 998000 }, b: { x: 471100, y: 998000 } });
    expect(exportSVG(doc)).toMatch(/<svg[^>]*data-crs="EPSG:32637"/);
    const noCrs = new DrawingDocument({ name: 'svg2', units: 'm' });
    noCrs.addEntity({ kind: 'line', a: { x: 0, y: 0 }, b: { x: 10, y: 0 } });
    expect(exportSVG(noCrs)).not.toMatch(/data-crs/);
  });
});

describe('engine CRS actions and commands', () => {
  it('assigns a CRS explicitly and refuses to replace an existing one silently', () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    engine.runAction('add', (d) => d.addEntity({ kind: 'point', x: 471000, y: 998000 }));
    expect(engine.doc.state.crs).toBeNull();
    expect(engine.assignCrs('9999')).toBe(false);
    expect(engine.doc.state.crs).toBeNull();
    expect(engine.assignCrs('32637')).toBe(true);
    expect(engine.doc.state.crs).toBe('EPSG:32637');
    expect(engine.assignCrs('32638')).toBe(false);
    expect(engine.doc.state.crs).toBe('EPSG:32637');
    expect(lastMessage(engine)).toMatch(/never replaced silently/i);
  });

  it('reprojects with reprojectTo, logs a warning and keeps one undo step', () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    engine.runAction('add', (d) => d.addEntity({ kind: 'line', a: { x: 39, y: 9 }, b: { x: 39.01, y: 9 } }));
    expect(engine.reprojectTo('EPSG:32637').ok).toBe(false);
    engine.assignCrs('EPSG:4326');
    const res = engine.reprojectTo('EPSG:32638');
    expect(res.ok).toBe(true);
    expect(res.changed).toBe(true);
    expect(engine.doc.state.crs).toBe('EPSG:32638');
    expect(engine.messages.some((m) => m.level === 'warn' && /differs/.test(m.text))).toBe(true);
    engine.undo();
    expect(engine.doc.state.crs).toBe('EPSG:4326');
  });

  it('assigns a CRS through the CRS command when the drawing has none', async () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    await run(engine, ['32637'], 'CRS');
    expect(engine.doc.state.crs).toBe('EPSG:32637');
    expect(engine.messages.some((m) => /assigned explicitly/.test(m.text))).toBe(true);
  });

  it('reprojects through the CRS command and requires typed confirmation', async () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    engine.assignCrs('EPSG:4326');
    engine.runAction('add', (d) => d.addEntity({ kind: 'point', x: 39, y: 9 }));

    await run(engine, ['32638', 'no'], 'CRS');
    expect(engine.doc.state.crs).toBe('EPSG:4326');
    expect(engine.messages.some((m) => /cancelled/i.test(m.text))).toBe(true);

    await run(engine, ['32638', 'REPROJECT'], 'CRS');
    expect(engine.doc.state.crs).toBe('EPSG:32638');
    expect(engine.messages.some((m) => m.level === 'warn' && /source CRS EPSG:4326 differs/.test(m.text))).toBe(true);
  });

  it('refuses LATLONG without a CRS and reports lat/long with one', async () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    await run(engine, [], 'LATLONG');
    expect(engine.messages.some((m) => m.level === 'error' && /no CRS/i.test(m.text) && /guessed/i.test(m.text))).toBe(true);

    engine.assignCrs('EPSG:32637');
    await run(engine, ['471000,998000'], 'LATLONG');
    expect(lastMessage(engine)).toMatch(/^LATLONG \(EPSG:32637\): E 471,000\.000/);
    expect(lastMessage(engine)).toMatch(/Lat 9\.0\d+° N/);
  });

  it('reports geodesic distance and area for a geographic CRS and planar values for UTM', async () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    engine.assignCrs('EPSG:4326');
    await run(engine, ['39,9', '39.01,9'], 'DISTANCE');
    expect(lastMessage(engine)).toMatch(/Geodesic distance = 1,?09\d\.\d+ m/);
    expect(lastMessage(engine)).toMatch(/haversine/);

    await run(engine, ['39,0', '40,0', '40,1', '39,1', ''], 'AREA');
    expect(lastMessage(engine)).toMatch(/Geodesic area = 12,?\d{3}/);
    expect(lastMessage(engine)).toMatch(/spherical excess/);

    engine.assignCrs('EPSG:32637');
  });

  it('reports planar distance on UTM coordinates with the method stated', async () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    engine.assignCrs('EPSG:32637');
    await run(engine, ['471000,998000', '471100,998000'], 'DISTANCE');
    expect(lastMessage(engine)).toMatch(/Distance = 100/);
    expect(lastMessage(engine)).toMatch(/EPSG:32637/);
  });

  it('shows CRS-aware coordinates in the ID command when a CRS is set', async () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    engine.assignCrs('EPSG:4326');
    await run(engine, ['38.74,9.03'], 'ID');
    expect(lastMessage(engine)).toMatch(/Lat 9\.03/);
    expect(lastMessage(engine)).toMatch(/EPSG:4326/);
    expect(lastMessage(engine)).toMatch(/UTM 37N/);
  });
});
