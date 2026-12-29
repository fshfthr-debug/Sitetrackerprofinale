import { describe, expect, it } from 'vitest';
import { createAlignment, tangentEntity, insertCircularCurve, insertEntrySpiral } from '../src/engine/core/alignment';

describe('entry spiral insertion', () => {
  it('inserts a tangent-to-circular entry spiral and keeps the alignment valid', () => {
    const a = createAlignment('a', 'A', [
      tangentEntity('t0', { x: 0, y: 0 }, { x: 200, y: 0 }),
      tangentEntity('t1', { x: 200, y: 0 }, { x: 400, y: 100 }),
    ]);
    const curved = insertCircularCurve(a, 0, 100);
    expect(curved.ok).toBe(true);
    const spiraled = insertEntrySpiral(curved.alignment!, 0);
    expect(spiraled.ok).toBe(true);
    expect(spiraled.alignment!.validation.ok).toBe(true);
    expect(spiraled.alignment!.entities.slice(0, 3).map((e) => e.kind)).toEqual(['tangent', 'spiral', 'circular']);
    // tangent continuity at spiral/circular junction is checked by validation above.
  });

  it('rejects a non tangent-to-circular junction', () => {
    const a = createAlignment('a', 'A', [
      tangentEntity('t0', { x: 0, y: 0 }, { x: 100, y: 0 }),
      tangentEntity('t1', { x: 100, y: 0 }, { x: 200, y: 0 }),
    ]);
    const res = insertEntrySpiral(a, 0);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/tangent followed by a circular curve/i);
  });
});
