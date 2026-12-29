import { describe, expect, it } from 'vitest';
import { DrawingEngine } from '../src/engine/engine';

describe('Field capture import conflicts', () => {
  it('skips duplicate progress records unless overwrite is set', () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    const activity = {
      id: 'act-1', code: 'A-01', name: 'Test activity', phase: 'Test', activityType: 'Test',
      description: 'Test', boqItemIds: [], quantity: 100, unit: 'm2', productivityId: null,
      crews: 1, responsibleTeam: 'Test', progressStatus: 'not-started', progressPct: 0,
      progressMethod: 'manual', notes: '',
    } as any;
    engine.saveActivity(activity);

    const json = JSON.stringify({ captures: [{ type: 'progress', activityId: 'act-1', reportingDate: '2026-01-06', percentComplete: 50 }] });
    const first = engine.importFieldCaptures(json, 'field-captures.json');
    expect(first.progressImported).toBe(1);
    expect(first.conflicts).toBe(0);

    const second = engine.importFieldCaptures(json, 'field-captures.json');
    expect(second.progressImported).toBe(0);
    expect(second.conflicts).toBe(1);

    const third = engine.importFieldCaptures(json, 'field-captures.json', { overwrite: true });
    expect(third.progressImported).toBe(1);
    expect(third.conflicts).toBe(1);
  });

  it('updates survey points with an existing id', () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    const json = JSON.stringify({ captures: [{ type: 'survey', id: 'cap-s1', pointId: 'P-1', x: 10, y: 20, z: 5 }] });
    const first = engine.importFieldCaptures(json, 'field-captures.json');
    expect(first.surveyImported).toBe(1);

    const moved = JSON.stringify({ captures: [{ type: 'survey', id: 'cap-s1', pointId: 'P-1', x: 15, y: 25, z: 6 }] });
    const second = engine.importFieldCaptures(moved, 'field-captures.json');
    expect(second.surveyImported).toBe(1);
    expect(second.conflicts).toBe(0);
  });

  it('skips duplicate attribute records unless overwrite is set', () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    const json = JSON.stringify({ captures: [{ type: 'attribute', kind: 'takeoff', data: { Item: 'Curb' } }] });
    const first = engine.importFieldCaptures(json, 'field-captures.json');
    expect(first.attributeImported).toBe(1);

    const second = engine.importFieldCaptures(json, 'field-captures.json');
    expect(second.attributeImported).toBe(0);
    expect(second.conflicts).toBe(1);

    const third = engine.importFieldCaptures(json, 'field-captures.json', { overwrite: true });
    expect(third.attributeImported).toBe(1);
    expect(third.conflicts).toBe(1);
  });
});
