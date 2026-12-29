import { describe, expect, it } from 'vitest';
import { DrawingEngine } from '../src/engine/engine';
import { NATIVE_VERSION, migrateNative, parseNativeJson, serializeDocument } from '../src/engine/core/native';
import { markupReviewReport, sanitizeMarkups } from '../src/engine/core/markups';

const PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

describe('Markup pins', () => {
  it('adds numbered pins with comments, status and photo', () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    const first = engine.addMarkup({ x: 10, y: 20, title: 'Crack', comment: 'Check slab', photo: { name: 'crack.png', dataUrl: PNG_DATA_URL } });
    const second = engine.addMarkup({ x: 30, y: 40, status: 'in-progress' });
    expect(first?.number).toBe(1);
    expect(first?.status).toBe('open');
    expect(first?.photo?.name).toBe('crack.png');
    expect(second?.number).toBe(2);
    expect(second?.title).toBe('Pin 2');
    expect(engine.markups()).toHaveLength(2);
  });

  it('updates status and comment, removes a pin and supports undo', () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    const pin = engine.addMarkup({ x: 1, y: 2, title: 'Line', comment: 'Move edge' })!;
    const updated = engine.updateMarkup(pin.id, { status: 'resolved', comment: 'Done' });
    expect(updated?.status).toBe('resolved');
    expect(updated?.number).toBe(1);
    expect(updated?.comment).toBe('Done');
    expect(engine.removeMarkup(pin.id)).toBe(true);
    expect(engine.markups()).toHaveLength(0);
    engine.undo();
    expect(engine.markups()).toHaveLength(1);
    expect(engine.markups()[0].status).toBe('resolved');
  });

  it('places a pin from a viewport click and cancels with Esc', () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    engine.setViewport(engine.activeSessionId!, 400, 300);
    engine.beginMarkupPlacement();
    expect(engine.markupPlacement).toBe(true);
    engine.pointerDown({ x: 200, y: 150 }, false);
    expect(engine.markupPlacement).toBe(false);
    expect(engine.pendingMarkupPoint).not.toBeNull();
    engine.handleEscape();
    expect(engine.pendingMarkupPoint).toBeNull();
  });

  it('round-trips markup pins and photos through the native drawing file', () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    engine.addMarkup({
      x: 12.5,
      y: -3.25,
      title: 'Guardrail',
      comment: 'Missing post',
      status: 'in-progress',
      photo: { name: 'post.png', dataUrl: PNG_DATA_URL },
    });
    const raw = serializeDocument(engine.doc);
    expect(raw.version).toBe(NATIVE_VERSION);
    const { doc: loaded, warnings } = parseNativeJson(JSON.stringify(raw));
    expect(warnings).toEqual([]);
    expect(loaded.state.markups).toHaveLength(1);
    expect(loaded.state.markups[0].title).toBe('Guardrail');
    expect(loaded.state.markups[0].status).toBe('in-progress');
    expect(loaded.state.markups[0].photo?.dataUrl).toBe(PNG_DATA_URL);
  });

  it('migrates a version 12 drawing to markups', () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    const raw = serializeDocument(engine.doc) as unknown as Record<string, unknown>;
    raw.version = 12;
    delete raw.markups;
    const mig = migrateNative(raw, 12);
    expect(mig.migrated).toBe(true);
    expect(mig.raw.version).toBe(NATIVE_VERSION);
    expect(mig.raw.markups).toEqual([]);
  });

  it('skips invalid pins and photos when loading', () => {
    expect(sanitizeMarkups([
      { id: 'a', number: 3, x: 1, y: 2, status: 'bad', photo: { name: 'x.txt', dataUrl: 'data:text/plain;base64,AAAA' } },
      { id: 'b', number: 3, x: Number.NaN, y: 0 },
      { id: 'c', number: 3, x: 4, y: 5, status: 'resolved' },
    ])).toEqual([
      expect.objectContaining({ id: 'a', number: 3, status: 'open', photo: null }),
      expect.objectContaining({ id: 'c', number: 4, status: 'resolved' }),
    ]);
  });

  it('exports a review report with pins, statuses, photos and counts', () => {
    const engine = new DrawingEngine();
    engine.newDrawing();
    engine.addMarkup({ x: 1, y: 2, title: 'Crack', comment: 'Line 1\nLine 2', photo: { name: 'crack.png', dataUrl: PNG_DATA_URL } });
    engine.addMarkup({ x: 3, y: 4, title: 'Fix', status: 'resolved' });
    const res = engine.exportMarkupReport();
    expect(res.ok).toBe(true);
    expect(res.count).toBe(2);
    expect(res.text).toContain('Pins: 2 (open: 1, in progress: 0, resolved: 1)');
    expect(res.text).toContain('[1] Open - Crack');
    expect(res.text).toContain('Comment: Line 1 / Line 2');
    expect(res.text).toContain('Photo: crack.png');
    expect(res.text).toContain('[2] Resolved - Fix');
    expect(res.text).toContain('Photo: (none)');
  });

  it('reports an empty pin list', () => {
    const lines = markupReviewReport([], 'Site A');
    expect(lines.join('\n')).toContain('No markup pins in this drawing.');
  });
});
