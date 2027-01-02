import { describe, expect, it } from 'vitest';
import { DrawingEngine } from '../src/engine/engine';
import {
  detectSurveyHeaderUnits,
  parseSurveyCsv,
  unitFromSurveyHeader,
} from '../src/engine/core/survey';
import { importDXF } from '../src/engine/core/dxf';

const FT_CSV = [
  'Point,Easting (ft),Northing (ft),Elevation (ft),Code,Description',
  'P1,1000,2000,10.5,MH,Manhole',
  'P2,1010,2010,11.0,MH,Manhole',
].join('\n');

const MX_CSV = [
  'Point,Easting (m),Northing (m),Elevation (ft),Code,Description',
  'P1,1000,2000,10.5,MH,Manhole',
].join('\n');

const M_CSV = [
  'Point,Easting (m),Northing (m),Elevation (m),Code,Description',
  'P1,1000,2000,10.5,MH,Manhole',
].join('\n');

function dxfWithInsUnits(code: number): string {
  return [
    '0', 'SECTION', '2', 'HEADER',
    '9', '$INSUNITS', '70', String(code),
    '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'LINE', '8', '0',
    '10', '0', '20', '0', '30', '0',
    '11', '10', '21', '0', '31', '0',
    '0', 'ENDSEC', '0', 'EOF',
  ].join('\n');
}

describe('units check on import', () => {
  it('reads units from survey CSV column headers', () => {
    expect(unitFromSurveyHeader('Easting (ft)')).toBe('ft');
    expect(unitFromSurveyHeader('Northing [m]')).toBe('m');
    expect(unitFromSurveyHeader('Elevation_cm')).toBe('cm');
    expect(unitFromSurveyHeader('Easting')).toBeNull();
    expect(unitFromSurveyHeader('Description')).toBeNull();
    const mapping = { pointNo: 0, easting: 1, northing: 2, elevation: 3, code: 4, description: 5 };
    const header = ['Point', 'Easting (ft)', 'Northing (ft)', 'Elevation (ft)', 'Code', 'Description'];
    expect(detectSurveyHeaderUnits(header, mapping)).toEqual({
      units: 'ft',
      mixed: false,
      labels: ['Easting (ft)', 'Northing (ft)', 'Elevation (ft)'],
    });
  });

  it('reports a single unit from the CSV header and warns on mixed units', () => {
    const ft = parseSurveyCsv(FT_CSV);
    expect(ft.errors).toEqual([]);
    expect(ft.units).toBe('ft');
    expect(ft.points).toHaveLength(2);
    expect(ft.warnings.join(' ')).not.toMatch(/mixed units/);

    const mixed = parseSurveyCsv(MX_CSV);
    expect(mixed.errors).toEqual([]);
    expect(mixed.units).toBeNull();
    expect(mixed.warnings.join(' ')).toMatch(/mixed units/);
    expect(mixed.warnings.join(' ')).toMatch(/Easting \(m\)/);

    const plain = parseSurveyCsv('Point,Easting,Northing,Elevation,Code,Description\nP1,1,2,3,C,D');
    expect(plain.units).toBeNull();
  });

  it('warns when a survey CSV with a unit header loads into a drawing with other units', () => {
    const engine = new DrawingEngine();
    engine.newDrawing('Metric drawing');
    engine.doc.setUnits('m');
    const res = engine.importSurveyCsv(FT_CSV, 'survey-feet.csv');
    expect(res.ok).toBe(true);
    expect(res.imported).toBe(2);
    expect(res.warnings.some((w) => /Unit check/i.test(w) && /"ft"/.test(w) && /"m"/.test(w))).toBe(true);
    // Units are labels only: coordinates are not converted.
    const g = engine.doc.entityList()[0].geometry as { x: number; y: number };
    expect(g.x).toBe(1000);
    expect(g.y).toBe(2000);
    expect(engine.doc.state.units).toBe('m');

    // A matching unit header does not add a unit warning.
    const engine2 = new DrawingEngine();
    engine2.newDrawing('Metric drawing');
    const ok = engine2.importSurveyCsv(M_CSV, 'survey-m.csv');
    expect(ok.ok).toBe(true);
    expect(ok.warnings.some((w) => /Unit check/i.test(w))).toBe(false);
  });

  it('warns when a DXF file with $INSUNITS in feet opens while a metric drawing is active', () => {
    const engine = new DrawingEngine();
    engine.newDrawing('Metric drawing');
    engine.doc.setUnits('m');
    const res = engine.importDxfText(dxfWithInsUnits(2), 'feet.dxf');
    expect(res.ok).toBe(true);
    expect(res.warnings.some((w) => /Unit check/i.test(w) && /"ft"/.test(w) && /"m"/.test(w))).toBe(true);
    expect(engine.doc.state.units).toBe('ft');
    // A DXF whose $INSUNITS matches the open drawing gives no unit check warning.
    const engine2 = new DrawingEngine();
    engine2.newDrawing('Metric drawing');
    engine2.doc.setUnits('m');
    const same = engine2.importDxfText(dxfWithInsUnits(6), 'metres.dxf');
    expect(same.ok).toBe(true);
    expect(same.warnings.some((w) => /Unit check/i.test(w))).toBe(false);
  });

  it('keeps the DXF parser unit result unchanged', () => {
    const res = importDXF(dxfWithInsUnits(2));
    expect(res.units).toBe('ft');
  });
});
