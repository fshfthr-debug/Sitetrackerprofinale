import { describe, expect, it } from 'vitest';
import { DrawingDocument } from '../src/engine/core/document';
import { constrainPoint, findSnap } from '../src/engine/core/snap';
import { hitTest, selectInRect } from '../src/engine/core/selection';
import { DEFAULT_SETTINGS } from '../src/engine/core/types';
import type { DrawingSettings, ObjectSnapMode } from '../src/engine/core/types';
import { dist, type Vec2 } from '../src/engine/core/vec';

const P = (x: number, y: number): Vec2 => ({ x, y });
const near = (a: Vec2, b: Vec2, tol = 1e-6) => dist(a, b) <= tol;

function allModes(off: ObjectSnapMode[] = []): Record<ObjectSnapMode, boolean> {
  const modes: Record<ObjectSnapMode, boolean> = {
    endpoint: true,
    midpoint: true,
    center: true,
    intersection: true,
    perpendicular: true,
    tangent: true,
    nearest: true,
    quadrant: true,
  };
  for (const m of off) modes[m] = false;
  return modes;
}

function makeDoc() {
  const doc = new DrawingDocument({ name: 'snap test', units: 'm' });
  doc.addEntity({ kind: 'line', a: P(0, 0), b: P(10, 0) });
  doc.addEntity({ kind: 'line', a: P(3, -5), b: P(3, 5) });
  doc.addEntity({ kind: 'circle', c: P(20, 0), r: 5 });
  return doc;
}

describe('object snap', () => {
  const doc = makeDoc();
  const entities = doc.entityList();
  const base = {
    entities,
    modes: allModes(),
    osnapEnabled: true,
    gridSnapEnabled: false,
    gridSpacing: 1,
    tolerance: 1,
  };

  it('snaps to endpoints', () => {
    const s = findSnap(P(0.2, 0.2), base);
    expect(s?.type).toBe('endpoint');
    expect(near(s!.point, P(0, 0))).toBe(true);
  });

  it('prefers midpoint over intersection at the same point', () => {
    // Midpoint of line (0,0)-(10,0) is (5,0). Add a crossing line at x=5.
    const doc2 = new DrawingDocument({ name: 'prio' });
    doc2.addEntity({ kind: 'line', a: P(0, 0), b: P(10, 0) });
    doc2.addEntity({ kind: 'line', a: P(5, -5), b: P(5, 5) });
    const s = findSnap(P(5.1, 0.1), { ...base, entities: doc2.entityList(), tolerance: 0.5 });
    expect(s?.type).toBe('midpoint');
  });

  it('snaps to intersections', () => {
    const s = findSnap(P(3.1, 0.1), { ...base, modes: allModes(['midpoint']) });
    expect(s?.type).toBe('intersection');
    expect(near(s!.point, P(3, 0))).toBe(true);
  });

  it('snaps to circle centers and quadrants', () => {
    const center = findSnap(P(20.1, 0.1), { ...base, tolerance: 0.3 });
    expect(center?.type).toBe('center');
    expect(near(center!.point, P(20, 0))).toBe(true);
    const quad = findSnap(P(25.1, 0.05), { ...base, tolerance: 0.3 });
    expect(quad?.type).toBe('quadrant');
    expect(near(quad!.point, P(25, 0))).toBe(true);
  });

  it('snaps to nearest points', () => {
    const s = findSnap(P(7, 0.3), { ...base, modes: allModes(['endpoint', 'midpoint', 'center', 'intersection', 'perpendicular', 'tangent', 'quadrant']) });
    expect(s?.type).toBe('nearest');
    expect(near(s!.point, P(7, 0))).toBe(true);
  });

  it('snaps to perpendicular feet from a reference point', () => {
    const s = findSnap(P(7.1, 0.1), {
      ...base,
      modes: allModes(['nearest', 'endpoint', 'midpoint', 'center', 'intersection', 'tangent', 'quadrant']),
      reference: P(7, 6),
    });
    expect(s?.type).toBe('perpendicular');
    expect(near(s!.point, P(7, 0))).toBe(true);
  });

  it('snaps to tangent points from a reference point', () => {
    const ref = P(0, 0);
    const s = findSnap(P(20, 4.9), {
      ...base,
      tolerance: 2,
      modes: allModes(['nearest', 'endpoint', 'midpoint', 'center', 'intersection', 'perpendicular', 'quadrant']),
      reference: ref,
    });
    expect(s?.type).toBe('tangent');
    // Tangent condition: radius is perpendicular to the line from the reference to the point.
    const T = s!.point;
    const toRef = { x: ref.x - T.x, y: ref.y - T.y };
    const radius = { x: T.x - 20, y: T.y - 0 };
    expect(Math.abs(toRef.x * radius.x + toRef.y * radius.y)).toBeLessThan(1e-6);
    expect(dist(T, P(20, 0))).toBeCloseTo(5, 9);
  });

  it('snaps to the grid when grid snap is enabled', () => {
    const s = findSnap(P(1.9, 2.1), { ...base, osnapEnabled: false, gridSnapEnabled: true, tolerance: 0.4 });
    expect(s?.type).toBe('grid');
    expect(near(s!.point, P(2, 2))).toBe(true);
  });

  it('returns null when nothing is in range', () => {
    expect(findSnap(P(100, 100), base)).toBeNull();
  });

  it('respects disabled modes', () => {
    const s = findSnap(P(0.1, 0.1), { ...base, modes: allModes(['endpoint', 'midpoint', 'intersection', 'nearest']) });
    expect(s).toBeNull();
  });
});

describe('drawing constraints', () => {
  const doc = makeDoc();
  const entities = doc.entityList();

  it('applies ortho mode relative to the base point', () => {
    const settings: DrawingSettings = { ...DEFAULT_SETTINGS, osnapEnabled: false, orthoEnabled: true };
    const c = constrainPoint(P(10, 2), P(0, 0), entities, settings, 1);
    expect(near(c.point, P(10, 0))).toBe(true);
    const c2 = constrainPoint(P(2, 10), P(0, 0), entities, settings, 1);
    expect(near(c2.point, P(0, 10))).toBe(true);
  });

  it('applies polar tracking in fixed increments', () => {
    const settings: DrawingSettings = { ...DEFAULT_SETTINGS, osnapEnabled: false, polarEnabled: true, polarIncrementDeg: 45 };
    const c = constrainPoint(P(10, 1), P(0, 0), entities, settings, 1);
    const angle = (Math.atan2(c.point.y, c.point.x) * 180) / Math.PI;
    expect(angle).toBeCloseTo(0, 6);
    expect(dist(c.point, P(0, 0))).toBeCloseTo(Math.hypot(10, 1), 6);
  });

  it('lets object snap win over ortho', () => {
    const settings: DrawingSettings = { ...DEFAULT_SETTINGS, orthoEnabled: true, osnapEnabled: true };
    const c = constrainPoint(P(3.1, 0.1), P(0, 0), entities, settings, 1);
    expect(c.snap?.type).not.toBeNull();
    expect(near(c.point, P(3, 0))).toBe(true);
  });
});

describe('selection', () => {
  const doc = new DrawingDocument({ name: 'selection' });
  const inside = doc.addEntity({ kind: 'line', a: P(1, 1), b: P(3, 3) });
  const crossing = doc.addEntity({ kind: 'line', a: P(5, 0), b: P(20, 0) });
  const circle = doc.addEntity({ kind: 'circle', c: P(30, 30), r: 2 });
  doc.addEntity({ kind: 'circle', c: P(7, 7), r: 1 });
  const entities = doc.entityList();

  it('window selection takes only fully enclosed entities', () => {
    const found = selectInRect(entities, P(0, 0), P(4, 4), 'window');
    expect(found.map((e) => e.id)).toEqual([inside.id]);
  });

  it('crossing selection also takes entities that cross the boundary', () => {
    const found = selectInRect(entities, P(4, -1), P(6, 1), 'crossing');
    expect(found.map((e) => e.id)).toContain(crossing.id);
    const found2 = selectInRect(entities, P(7, 7), P(9, 9), 'crossing');
    const smallCircle = entities.find((e) => e.geometry.kind === 'circle' && e.id !== circle.id)!;
    expect(found2.map((e) => e.id)).toContain(smallCircle.id);
  });

  it('hit tests within tolerance', () => {
    expect(hitTest(entities, P(2, 2), 0.5)?.id).toBe(inside.id);
    expect(hitTest(entities, P(100, 100), 0.5)).toBeNull();
    expect(hitTest(entities, P(30, 32.3), 0.5)?.id).toBe(circle.id);
  });
});
