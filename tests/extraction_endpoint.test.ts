import { describe, expect, it } from 'vitest';
import { createAlignment, tangentEntity } from '../src/engine/core/alignment';
import { extractExistingProfile } from '../src/engine/core/vertical';
import { createSurfaceFromPoints } from '../src/engine/core/surfaces';

describe('existing ground extraction endpoint coverage', () => {
  it('includes the final alignment station when interval does not divide the length', () => {
    const alignment = createAlignment('a', 'A', [tangentEntity('t1', { x: 0, y: 0 }, { x: 10, y: 0 })]);
    const surface = createSurfaceFromPoints(
      [
        { id: 'p0', x: 0, y: -1, z: 1, label: 'P0' },
        { id: 'p1', x: 10, y: -1, z: 2, label: 'P1' },
        { id: 'p2', x: 0, y: 1, z: 1, label: 'P2' },
        { id: 'p3', x: 10, y: 1, z: 2, label: 'P3' },
      ],
      { name: 'G', crs: null, units: 'm', source: 'test', autoBoundary: true },
    );
    const profile = extractExistingProfile('vp', 'Existing', alignment, surface, 3);
    const stations = profile.points.map((p) => p.station);
    expect(stations[0]).toBeCloseTo(0, 9);
    expect(stations[stations.length - 1]).toBeCloseTo(10, 9);
    for (let i = 1; i < profile.grades.length; i++) {
      expect(profile.grades[i - 1].endStation).toBeCloseTo(profile.grades[i].startStation, 9);
    }
  });
});