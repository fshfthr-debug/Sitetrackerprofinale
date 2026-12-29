import { describe, expect, it } from 'vitest';
import { DrawingEngine } from '../src/engine/engine';
import { DrawingDocument } from '../src/engine/core/document';
import { parseNativeJson, serializeDocument } from '../src/engine/core/native';

describe('Attribute records', () => {
  it('stores and lists attribute records', () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    const rec = engine.addAttributeRecord('takeoff', { Item: 'Guardrail', Quantity: '10' });
    expect(rec).not.toBeNull();
    expect(engine.attributeRecords()).toHaveLength(1);
    expect(engine.attributeRecords('takeoff')).toHaveLength(1);
    expect(engine.attributeRecords('incident')).toHaveLength(0);
  });

  it('removes attribute records by id', () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    const rec = engine.addAttributeRecord('incident', { Type: 'Collision' });
    expect(rec).not.toBeNull();
    engine.removeAttributeRecord(rec!.id);
    expect(engine.attributeRecords()).toHaveLength(0);
  });

  it('round-trips attribute records through native serialization', () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    engine.addAttributeRecord('socioeconomic', { 'Household ID': 'H-1', Income: '1000' });
    const raw = serializeDocument(engine.doc);
    const { doc: loaded, warnings } = parseNativeJson(JSON.stringify(raw));
    expect(warnings).toEqual([]);
    expect(loaded.state.attributeRecords).toHaveLength(1);
    expect(loaded.state.attributeRecords[0].kind).toBe('socioeconomic');
    expect(loaded.state.attributeRecords[0].data['Household ID']).toBe('H-1');
  });

  it('exports attribute records as CSV', () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    engine.addAttributeRecord('takeoff', { Item: 'Curb', Quantity: '5' });
    const res = engine.exportAttributeCsv();
    expect(res.ok).toBe(true);
    expect(res.count).toBe(1);
    expect(res.text).toContain('Kind');
    expect(res.text).toContain('takeoff');
    expect(res.text).toContain('Curb');
  });

  it('imports attribute captures via field capture import', () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    const json = JSON.stringify({
      captures: [{ type: 'attribute', kind: 'takeoff', data: { Item: 'Curb', Quantity: '5' }, x: 1, y: 2 }],
    });
    const res = engine.importFieldCaptures(json, 'field-captures.json');
    expect(res.ok).toBe(true);
    expect(res.attributeImported).toBe(1);
    expect(engine.attributeRecords('takeoff')).toHaveLength(1);
  });
});
