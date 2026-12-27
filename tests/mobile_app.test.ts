import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Script, createContext } from 'node:vm';
import { describe, it, expect } from 'vitest';

function loadSandbox() {
  const html = readFileSync(join(process.cwd(), 'mobile', 'www', 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const sandbox: any = {
    console,
    window: {},
    document: {
      getElementById: () => ({
        value: '',
        addEventListener: () => {},
        style: {},
        innerHTML: '',
        src: '',
      }),
      createElement: () => ({
        getContext: () => ({}),
        width: 0,
        height: 0,
        toDataURL: () => '',
        drawImage: () => {},
      }),
    },
    localStorage: {
      _data: new Map<string, string>(),
      getItem: (k: string) => sandbox.localStorage._data.get(k) ?? null,
      setItem: (k: string, v: string) => { sandbox.localStorage._data.set(k, String(v)); },
      removeItem: (k: string) => { sandbox.localStorage._data.delete(k); },
    },
    navigator: { geolocation: { getCurrentPosition: () => {} } },
    alert: () => {},
    URL: { createObjectURL: () => '', revokeObjectURL: () => {} },
    Image: function () {},
    Blob: function () {},
    Date,
    Number,
    isNaN,
    JSON,
    Math,
    setTimeout,
    clearTimeout,
    Promise,
  };
  sandbox.window = sandbox;
  for (const code of scripts) {
    new Script(code).runInNewContext(sandbox);
  }
  return sandbox;
}

describe('mobile mergeCapture', () => {
  const sandbox = loadSandbox();
  it('preserves server base and overlays local percentComplete', () => {
    const merged = sandbox.mergeCapture(
      { id: 'cap_1', type: 'progress', activityId: 'A', percentComplete: 50, createdAt: '2026-01-01T00:00:00Z' },
      { id: 'cap_1', type: 'progress', activityId: 'A', percentComplete: 80, createdAt: '2026-01-02T00:00:00Z', conflict: true, conflictWith: 'cap_1' },
    );
    expect(merged.percentComplete).toBe(80);
    expect(merged.createdAt).toBe('2026-01-01T00:00:00Z');
    expect(merged.conflict).toBe(false);
  });

  it('combines notes when both differ', () => {
    const merged = sandbox.mergeCapture(
      { id: 'cap_1', type: 'progress', notes: 'server note' },
      { id: 'cap_1', type: 'progress', notes: 'local note' },
    );
    expect(merged.notes).toBe('server note\n---\nlocal note');
  });
});

describe('mobile validation', () => {
  const sandbox = loadSandbox();
  it('rejects progress with bad percent', () => {
    const err = sandbox.validateProgress({ activityId: 'A', percentComplete: 150, actualStartDate: null, actualFinishDate: null });
    expect(err).not.toBeNull();
  });
  it('accepts valid progress', () => {
    const err = sandbox.validateProgress({ activityId: 'A', percentComplete: 50, actualStartDate: null, actualFinishDate: null });
    expect(err).toBeNull();
  });
  it('rejects survey with missing X', () => {
    const err = sandbox.validateSurvey({ pointId: 'P', x: NaN, y: 1, z: null });
    expect(err).not.toBeNull();
  });
  it('rejects attribute with bad pair', () => {
    const err = sandbox.validateAttribute({ notes: '', x: null, y: null }, ['badline']);
    expect(err).not.toBeNull();
  });
  it('rejects attribute with no data or notes', () => {
    const err = sandbox.validateAttribute({ notes: '', x: null, y: null }, []);
    expect(err).not.toBeNull();
  });
});
