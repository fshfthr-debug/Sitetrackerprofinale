import { describe, it, expect } from 'vitest';
import { mergeCapture, validateProgress, validateSurvey, validateAttribute } from '../mobile/www/logic.js';

describe('mobile mergeCapture', () => {
  it('preserves server base and overlays local percentComplete', () => {
    const merged = mergeCapture(
      { id: 'cap_1', type: 'progress', activityId: 'A', percentComplete: 50, createdAt: '2026-01-01T00:00:00Z' },
      { id: 'cap_1', type: 'progress', activityId: 'A', percentComplete: 80, createdAt: '2026-01-02T00:00:00Z', conflict: true, conflictWith: 'cap_1' },
    );
    expect(merged.percentComplete).toBe(80);
    expect(merged.createdAt).toBe('2026-01-01T00:00:00Z');
    expect(merged.conflict).toBe(false);
  });
});

describe('mobile validation', () => {
  it('rejects progress with bad percent', () => {
    const err = validateProgress({ activityId: 'A', percentComplete: 150, actualStartDate: null, actualFinishDate: null });
    expect(err).not.toBeNull();
  });
  it('accepts valid progress', () => {
    const err = validateProgress({ activityId: 'A', percentComplete: 50, actualStartDate: null, actualFinishDate: null });
    expect(err).toBeNull();
  });
  it('rejects survey with missing X', () => {
    const err = validateSurvey({ pointId: 'P', x: NaN, y: 1, z: null });
    expect(err).not.toBeNull();
  });
  it('rejects attribute with bad pair', () => {
    const err = validateAttribute({ notes: '', x: null, y: null }, ['badline']);
    expect(err).not.toBeNull();
  });
  it('rejects attribute with no data or notes', () => {
    const err = validateAttribute({ notes: '', x: null, y: null }, []);
    expect(err).not.toBeNull();
  });
});