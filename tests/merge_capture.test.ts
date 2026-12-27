import { describe, it, expect } from 'vitest';
import { mergeCapture } from '../src/engine/core/mergeCapture';

describe('mergeCapture', () => {
  it('preserves non-empty fields from local', () => {
    const server = { id: 'c1', notes: 'server note', percentComplete: 10, data: { a: 1 } };
    const local = { id: 'c1', notes: 'local note', percentComplete: 20, data: { b: 2 } };
    const merged = mergeCapture(server, local);
    expect(merged.percentComplete).toBe(20);
    expect(merged.data).toEqual({ a: 1, b: 2 });
    expect(merged.conflict).toBe(false);
  });

  it('combines differing notes', () => {
    const server = { notes: 'server note' };
    const local = { notes: 'local note' };
    const merged = mergeCapture(server, local);
    expect(merged.notes).toBe('server note\n---\nlocal note');
  });

  it('keeps server photo when local has none', () => {
    const server = { photo: 'server.jpg' };
    const local = { notes: 'x' };
    const merged = mergeCapture(server, local);
    expect(merged.photo).toBe('server.jpg');
  });

  it('returns server copy when local missing', () => {
    const server = { id: 'c1' };
    expect(mergeCapture(server, null)).toEqual(server);
  });
});