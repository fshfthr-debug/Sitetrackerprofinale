import {
  assignMeshesToStoreys,
  cumulativeEtb,
  fallbackFootprint,
  footprintFrame,
  formatEtb,
  latestProgressIndex,
  scrubLabel,
  storeyLevels,
  storeyName,
  storeyVisualState
} from './twinProgress';

// A 10 m × 10 m square at Addis Ababa's latitude, written as lon/lat.
const M_PER_DEG_LAT = 111319.49;
const M_PER_DEG_LNG = M_PER_DEG_LAT * Math.cos((8.98 * Math.PI) / 180);
const square = {
  type: 'Polygon',
  coordinates: [[
    [38.75, 8.98],
    [38.75 + 10 / M_PER_DEG_LNG, 8.98],
    [38.75 + 10 / M_PER_DEG_LNG, 8.98 + 10 / M_PER_DEG_LAT],
    [38.75, 8.98 + 10 / M_PER_DEG_LAT],
    [38.75, 8.98]
  ]]
};

test('level names count Ground as a level', () => {
  expect(storeyName(0)).toBe('G');
  expect(storeyName(4)).toBe('G+4');
});

test('a drawn footprint becomes local metres with a real area', () => {
  const frame = footprintFrame(square);
  expect(frame.valid).toBe(true);
  expect(frame.widthM).toBeCloseTo(10, 1);
  expect(frame.depthM).toBeCloseTo(10, 1);
  expect(frame.areaM2).toBeCloseTo(100, 0);
  expect(frame.points).toHaveLength(4);
});

test('a Feature wrapping the polygon is read the same way', () => {
  const frame = footprintFrame({ type: 'Feature', geometry: square });
  expect(frame.areaM2).toBeCloseTo(100, 0);
});

test('no footprint is reported as invalid rather than as a zero-size building', () => {
  expect(footprintFrame(null).valid).toBe(false);
  expect(footprintFrame({ type: 'Point', coordinates: [38, 9] }).valid).toBe(false);
});

test('the stand-in rectangle is a closed polygon with a usable shape', () => {
  const frame = footprintFrame(fallbackFootprint({ widthM: 30, depthM: 12 }));
  expect(frame.valid).toBe(true);
  expect(frame.widthM).toBeCloseTo(30, 0);
  expect(frame.depthM).toBeCloseTo(12, 0);
});

test('levels come from the API rows and fill in when it has none', () => {
  const fromApi = storeyLevels([
    { storeyIndex: 1, name: 'First', elevationM: 3.2, completionPct: 50, status: 'in_progress' },
    { storeyIndex: 0, name: 'G', elevationM: 0, completionPct: 100, status: 'verified' }
  ]);
  expect(fromApi.map((level) => level.name)).toEqual(['G', 'First']);

  const planned = storeyLevels([], { totalStoreys: 3, typicalStoreyHeightM: 3 });
  expect(planned.map((level) => level.name)).toEqual(['G', 'G+1', 'G+2']);
  expect(planned[2].elevationM).toBe(6);
});

test('the scrubber decides solid, amber and wireframe', () => {
  const complete = { index: 0, status: 'verified', completionPct: 100 };
  const active = { index: 1, status: 'in_progress', completionPct: 40 };
  const future = { index: 2, status: 'not_started', completionPct: 0 };

  expect(storeyVisualState(complete, 2)).toBe('complete');
  expect(storeyVisualState(active, 2)).toBe('active');
  expect(storeyVisualState(future, 2)).toBe('future');
  // Scrubbing back to Ground hides the floors above it as wireframe, not as finished work.
  expect(storeyVisualState(active, 0)).toBe('future');
  expect(storeyVisualState(future, 0)).toBe('future');
});

test('the slider opens on the highest level with anything logged', () => {
  const levels = [
    { index: 0, status: 'verified', completionPct: 100 },
    { index: 1, status: 'in_progress', completionPct: 10 },
    { index: 2, status: 'not_started', completionPct: 0 }
  ];
  expect(latestProgressIndex(levels)).toBe(1);
  expect(latestProgressIndex([])).toBe(0);
});

test('cumulative spend follows the scrub position', () => {
  const timeline = [
    { storeyIndex: 0, cumulativeEtb: 1000 },
    { storeyIndex: 1, cumulativeEtb: 1600 },
    { storeyIndex: 2, cumulativeEtb: 1600 }
  ];
  expect(cumulativeEtb(timeline, 0)).toBe(1000);
  expect(cumulativeEtb(timeline, 1)).toBe(1600);
  expect(cumulativeEtb(timeline, 9)).toBe(1600);
  expect(cumulativeEtb([], 0)).toBe(0);
});

test('IFC meshes are grouped by the level they stand on', () => {
  const meshes = [
    { mesh: 'a', minUpM: 0.2 },
    { mesh: 'b', minUpM: 3.4 },
    { mesh: 'c', minUpM: 6.5 }
  ];
  const levels = [
    { index: 0, elevationM: 0 },
    { index: 1, elevationM: 3.2 },
    { index: 2, elevationM: 6.4 }
  ];
  const grouped = assignMeshesToStoreys(meshes, levels);
  expect(grouped.get(0)).toEqual(['a']);
  expect(grouped.get(1)).toEqual(['b']);
  expect(grouped.get(2)).toEqual(['c']);
});

test('the scrub label names the level, its height and its percentage', () => {
  const levels = [{ index: 0, name: 'G', elevationM: 0, completionPct: 100, status: 'verified' }];
  expect(scrubLabel(levels, 0)).toBe('G · 0.0 m · 100%');
});

test('ETB is written with thousands separators and no decimals', () => {
  expect(formatEtb(504680)).toBe('ETB 504,680');
  expect(formatEtb(null)).toBe('ETB 0');
});
