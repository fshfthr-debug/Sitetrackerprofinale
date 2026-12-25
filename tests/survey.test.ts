import { describe, expect, it } from 'vitest';
import { DrawingEngine } from '../src/engine/engine';
import {
  autoDetectSurveyMapping,
  formatSurveyCsv,
  parseSurveyCsv,
  surveyGroups,
  surveyPointsFromEntities,
} from '../src/engine/core/survey';
import type { PointGeometry } from '../src/engine/core/types';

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

const SAMPLE = [
  'ID,North,East,RL,Code,Desc',
  'BM1,998179.072,471424.628,2354.5,BM,Primary bench mark',
  'BM2,998200.000,471500.000,,BM,Secondary',
  'MH1,998210.500,471510.250,2356.125,MH,Manhole near road',
].join('\r\n');

describe('survey CSV parsing', () => {
  it('auto-detects a non-standard header column order', () => {
    const mapping = autoDetectSurveyMapping(['ID', 'North', 'East', 'RL', 'Code', 'Desc']);
    expect(mapping).toEqual({ pointNo: 0, northing: 1, easting: 2, elevation: 3, code: 4, description: 5 });
    const res = parseSurveyCsv(SAMPLE);
    expect(res.errors).toEqual([]);
    expect(res.points).toHaveLength(3);
    expect(res.points[0]).toEqual({
      pointNo: 'BM1',
      easting: 471424.628,
      northing: 998179.072,
      elevation: 2354.5,
      code: 'BM',
      description: 'Primary bench mark',
    });
    // Missing elevation stays null; nothing is invented.
    expect(res.points[1].elevation).toBeNull();
    expect(res.points[2].code).toBe('MH');
  });

  it('accepts an explicit column mapping for headerless files', () => {
    const text = 'P1,998000,471000,10.5,BM,mark\nP2,998100,471100,11.0,MH,cover';
    const res = parseSurveyCsv(text, {
      mapping: { pointNo: 0, northing: 1, easting: 2, elevation: 3, code: 4, description: 5 },
    });
    expect(res.header).toBeNull();
    expect(res.points).toHaveLength(2);
    expect(res.points[0]).toMatchObject({ pointNo: 'P1', easting: 471000, northing: 998000, elevation: 10.5 });
  });

  it('uses the default order with a warning when headers are not recognised', () => {
    const text = 'A,B,C,D,E,F\n1,471000,998000,12,BM,note';
    const res = parseSurveyCsv(text);
    expect(res.points).toHaveLength(1);
    expect(res.points[0]).toMatchObject({ pointNo: '1', easting: 471000, northing: 998000, elevation: 12 });
    expect(res.warnings.some((w) => /default order/i.test(w))).toBe(true);
  });

  it('handles quoted cells and semicolon delimiters', () => {
    const text = 'Point;Easting;Northing;Elevation;Code;Description\r\nP1;471000;998000;10;BM;"monument, brass cap"\r\n';
    const res = parseSurveyCsv(text);
    expect(res.errors).toEqual([]);
    expect(res.points[0].description).toBe('monument, brass cap');
  });

  it('reports duplicate point numbers and duplicate coordinates and skips them', () => {
    const text = [
      'Point,Easting,Northing,Elevation,Code,Description',
      'P1,471000,998000,10,BM,first',
      'P1,471001,998001,10,BM,duplicate number',
      'P2,471000,998000,12,BM,duplicate coordinates',
      'P3,471005,998005,13,BM,ok',
    ].join('\n');
    const res = parseSurveyCsv(text);
    expect(res.points.map((p) => p.pointNo)).toEqual(['P1', 'P3']);
    expect(res.duplicates).toHaveLength(2);
    expect(res.duplicates[0]).toMatchObject({ row: 3, pointNo: 'P1', reason: 'point number', firstRow: 2 });
    expect(res.duplicates[1]).toMatchObject({ row: 4, pointNo: 'P2', reason: 'coordinates', firstRow: 2 });
    expect(res.errors.some((e) => /duplicate point number "P1"/.test(e))).toBe(true);
    expect(res.errors.some((e) => /duplicate row 2/.test(e))).toBe(true);
  });

  it('validates numbers, empty rows and missing mapping fields', () => {
    const text = [
      'Point,Easting,Northing,Elevation,Code,Description',
      'P1,abc,998000,10,BM,bad easting',
      'P2,471000,,10,BM,missing northing',
      ',,,10,BM,empty coordinates are skipped quietly',
      'P3,471000,998000,not-a-number,BM,valid with bad elevation',
    ].join('\n');
    const res = parseSurveyCsv(text);
    expect(res.points.map((p) => p.pointNo)).toEqual(['P3']);
    expect(res.points[0].elevation).toBeNull();
    expect(res.errors.some((e) => /Row 2: Easting "abc"/.test(e))).toBe(true);
    expect(res.errors.some((e) => /Row 3: Northing/.test(e))).toBe(true);
    expect(res.warnings.some((w) => /elevation "not-a-number" is not a number/.test(w))).toBe(true);

    const missing = parseSurveyCsv('Point,Easting\nP1,471000', { mapping: { pointNo: 0, easting: 1 } });
    expect(missing.points).toHaveLength(0);
    expect(missing.errors.some((e) => /missing required field\(s\): Northing/.test(e))).toBe(true);
  });

  it('checks coordinates against a CRS only when one is supplied', () => {
    const text = 'Point,Easting,Northing,Elevation,Code,Description\nP1,10,20,1,BM,far outside UTM';
    const withCrs = parseSurveyCsv(text, { crs: 'EPSG:32637' });
    expect(withCrs.points).toHaveLength(1);
    expect(withCrs.warnings.some((w) => /outside the usual range/i.test(w))).toBe(true);
    const withoutCrs = parseSurveyCsv(text);
    expect(withoutCrs.warnings.some((w) => /outside the usual range/i.test(w))).toBe(false);
  });

  it('formats CSV at full precision and round-trips', () => {
    const points = [
      { pointNo: 'P1', easting: 471424.627812345, northing: 998179.072446381, elevation: 2354.123456789, code: 'BM', description: 'with, comma and "quote"' },
      { pointNo: 'P2', easting: 471500, northing: 998200, elevation: null, code: 'MH', description: '' },
    ];
    const csv = formatSurveyCsv(points);
    expect(csv.split('\r\n')[0]).toBe('Point,Easting,Northing,Elevation,Code,Description');
    expect(csv).toContain('471424.627812345');
    const back = parseSurveyCsv(csv);
    expect(back.errors).toEqual([]);
    expect(back.points).toEqual(points);
  });
});

describe('survey points in the drawing and engine', () => {
  it('imports CSV into the drawing as point entities with survey properties', async () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    engine.assignCrs('EPSG:32637');
    const res = engine.importSurveyCsv(SAMPLE, 'control.csv');
    expect(res.ok).toBe(true);
    expect(res.imported).toBe(3);
    const list = engine.doc.entityList();
    expect(list).toHaveLength(3);
    const layer = engine.doc.getLayerByName('Survey points');
    expect(layer).toBeTruthy();
    const p = list[0];
    expect(p.geometry).toEqual({ kind: 'point', x: 471424.628, y: 998179.072, z: 2354.5 });
    expect(p.layerId).toBe(layer!.id);
    expect(p.properties).toMatchObject({ survey: true, pointNo: 'BM1', code: 'BM', group: 'BM', elevation: 2354.5 });
    expect(p.source).toMatchObject({ file: 'control.csv', format: 'CSV survey' });
    expect(p.crs).toBe('EPSG:32637');
    const second = list[1].geometry as PointGeometry;
    expect(second.z).toBeUndefined();
    expect(engine.doc.state.crs).toBe('EPSG:32637');
  });

  it('never assigns a CRS on survey import into a drawing without one', () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    const res = engine.importSurveyCsv(SAMPLE, 'control.csv');
    expect(res.ok).toBe(true);
    expect(engine.doc.state.crs).toBeNull();
    expect(res.warnings.some((w) => /no CRS/i.test(w))).toBe(true);
    expect(engine.doc.entityList()[0].crs).toBeNull();
  });

  it('exports survey entities to CSV and round-trips the values', () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    engine.assignCrs('EPSG:32637');
    engine.importSurveyCsv(SAMPLE, 'control.csv');
    const out = engine.exportSurveyCsv();
    expect(out.ok).toBe(true);
    expect(out.count).toBe(3);
    const parsed = parseSurveyCsv(out.text);
    expect(parsed.errors).toEqual([]);
    expect(parsed.points.map((p) => p.pointNo)).toEqual(['BM1', 'BM2', 'MH1']);
    expect(parsed.points[0].elevation).toBe(2354.5);
    expect(parsed.points[1].elevation).toBeNull();
    expect(parsed.points[2].description).toBe('Manhole near road');
  });

  it('keeps survey importer from modifying non-survey points on export', () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    engine.runAction('add', (d) => d.addEntity({ kind: 'point', x: 1, y: 2 }));
    expect(engine.exportSurveyCsv().ok).toBe(false);
    expect(surveyPointsFromEntities(engine.doc.entityList())).toHaveLength(0);
  });

  it('lists groups and selects the points of a group with the POINTS command', async () => {
    const csv = [
      'Point,Easting,Northing,Elevation,Code,Description',
      'BM1,471424.628,998179.072,2354.5,BM,mark',
      'BM2,471500,998200,2354.8,BM,mark',
      'MH1,471510,998210,2356.1,MH,manhole',
    ].join('\n');
    const engine = new DrawingEngine();
    engine.newDrawing();
    engine.assignCrs('EPSG:32637');
    engine.importSurveyCsv(csv, 'pts.csv');
    expect(engine.surveyGroups().map((g) => `${g.group}:${g.count}`)).toEqual(['BM:2', 'MH:1']);

    await run(engine, ['bm'], 'POINTS');
    expect(engine.messages.some((m) => /BM \(2\), MH \(1\)/.test(m.text))).toBe(true);
    expect(selectorIds(engine)).toHaveLength(2);
    expect(lastMessage(engine)).toMatch(/Selected 2 point\(s\) in group "BM"/);

    await run(engine, ['unknown'], 'POINTS');
    expect(lastMessage(engine)).toMatch(/not found/i);
    await run(engine, [''], 'POINTS');
    expect(lastMessage(engine)).toMatch(/Survey point groups/);
  });
});

import type { DrawingEngine as EngineType } from '../src/engine/engine';
function selectorIds(engine: EngineType): string[] {
  return engine.selectedEntities().map((e) => e.id);
}

describe('survey group helper', () => {
  it('groups by code and puts points without a code in Unassigned', () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    engine.runAction('add', (d) => {
      d.addEntity({ kind: 'point', x: 1, y: 1 }, { properties: { survey: true, pointNo: 'A', group: 'BM' } });
      d.addEntity({ kind: 'point', x: 2, y: 2 }, { properties: { survey: true, pointNo: 'B', group: '' } });
    });
    const groups = surveyGroups(engine.doc.entityList());
    expect(groups.map((g) => [g.group, g.count])).toEqual([
      ['BM', 1],
      ['Unassigned', 1],
    ]);
  });
});
