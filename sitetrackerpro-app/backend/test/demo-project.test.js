'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { KOBO_QUOTES, BUILDING, CONTROL_POINTS, surveyedFootprint, demoBuildingGltf } = require('../demo-project');
const market = require('../market-prices');

const parseAll = () => KOBO_QUOTES.map(quote => {
  const parsed = market.parseKoboSubmission({
    ...quote.submission,
    _submission_time: new Date(Date.now() - quote.minutesAgo * 60000).toISOString()
  });
  assert.equal(parsed.ok, true, `${quote.submission._id}: ${parsed.error}`);
  return parsed.row;
});

test('every seeded quote is one the webhook would accept', () => {
  const rows = parseAll();
  assert.equal(rows.length, KOBO_QUOTES.length);
  for (const row of rows) {
    assert.equal(row.sourceType, 'KOBO');
    assert.match(row.koboSubmissionId, /^demo-nefas-\d{3}$/);
    assert.ok(row.supplierName);
    assert.ok(row.supplierPhone);
    assert.ok(row.normalizedPriceExclVat > 0);
  }
});

test('the seeded quotes use only the zone and material codes the engine knows', () => {
  for (const row of parseAll()) {
    assert.ok(market.REGION_ZONES[row.regionZone], `unknown zone ${row.regionZone}`);
    assert.ok(market.MATERIAL_CODES[row.materialCode], `unknown material ${row.materialCode}`);
  }
});

test('a VAT-inclusive quote is stored net of VAT', () => {
  const bole = parseAll().find(row => row.koboSubmissionId === 'demo-nefas-004');
  assert.equal(bole.vatStatus, 'INCL_VAT');
  assert.equal(bole.rawPriceEtb, 2020);
  assert.equal(bole.normalizedPriceExclVat, 1756.52);
});

test('the Akaki OPC quotes give the 1,750 benchmark the demo check is judged against', () => {
  const prices = parseAll()
    .filter(row => row.regionZone === 'AA_AKAKI' && row.materialCode === 'CEM_OPC_425')
    .map(row => row.normalizedPriceExclVat)
    .sort((a, b) => a - b);

  assert.deepEqual(prices, [1720, 1750, 1780]);
  const middle = prices[Math.floor(prices.length / 2)];
  assert.equal(middle, 1750);
});

test('at least one quote is low stock and none is out of stock by accident', () => {
  const rows = parseAll();
  assert.ok(rows.some(row => row.stockStatus === 'LOW_STOCK'));
  assert.ok(rows.every(row => row.stockStatus === 'IN_STOCK' || row.stockStatus === 'LOW_STOCK'));
});

test('the fixture covers the markets a presentation shows', () => {
  const rows = parseAll();
  const zones = new Set(rows.map(row => row.regionZone));
  assert.deepEqual([...zones].sort(), ['AA_AKAKI', 'AA_BOLE', 'AA_MERCATO']);
  const materials = new Set(rows.map(row => row.materialCode));
  assert.equal(materials.size, 6);
});

test('the demo footprint is the pad the verified control network fixes', () => {
  const ring = surveyedFootprint().coordinates[0];
  const point = name => CONTROL_POINTS.find(entry => entry.name === name);

  assert.equal(ring.length, 5, 'a closed ring of four corners');
  assert.deepEqual(ring[0], [point('NSL-BM-01').longitude, point('NSL-BM-01').latitude]);
  assert.deepEqual(ring[1], [point('NSL-BM-02').longitude, point('NSL-BM-02').latitude]);
  assert.deepEqual(ring[3], [point('NSL-BM-03').longitude, point('NSL-BM-03').latitude]);
  assert.deepEqual(ring[4], ring[0], 'the ring closes on its first point');
});

test('the demo footprint measures the building it is drawn for', () => {
  const ring = surveyedFootprint().coordinates[0];
  const metresPerDegreeLat = (Math.PI / 180) * 6378137;
  const metresPerDegreeLng = metresPerDegreeLat * Math.cos((ring[0][1] * Math.PI) / 180);

  const width = Math.abs((ring[1][0] - ring[0][0]) * metresPerDegreeLng);
  const depth = Math.abs((ring[3][1] - ring[0][1]) * metresPerDegreeLat);

  assert.ok(Math.abs(width - BUILDING.widthM) < 0.5, `width was ${width} m`);
  assert.ok(Math.abs(depth - BUILDING.depthM) < 0.5, `depth was ${depth} m`);
});

test('the demo model is a glTF the twin can draw, one mesh per storey', () => {
  const gltf = JSON.parse(demoBuildingGltf().toString('utf8'));

  assert.equal(gltf.asset.version, '2.0');
  assert.equal(gltf.meshes.length, BUILDING.totalStoreys);
  assert.deepEqual(
    gltf.meshes.map(mesh => mesh.name),
    ['G', 'G+1', 'G+2', 'G+3', 'G+4', 'G+5', 'G+6'],
    'each level is its own mesh, so the twin can colour it'
  );

  // The building node is last and owns every level, which is what a viewer expects.
  const building = gltf.nodes[gltf.scenes[0].nodes[0]];
  assert.equal(building.name, 'NEFAS SILK MIXED-USE G+6');
  assert.deepEqual(building.children, [0, 1, 2, 3, 4, 5, 6]);
});

test('the demo model measures the building the levels describe', () => {
  const gltf = JSON.parse(demoBuildingGltf().toString('utf8'));
  const positionAccessors = gltf.accessors.filter(accessor => accessor.min && accessor.max);

  const size = {
    width: Math.max(...positionAccessors.map(a => a.max[0])) - Math.min(...positionAccessors.map(a => a.min[0])),
    height: Math.max(...positionAccessors.map(a => a.max[1])) - Math.min(...positionAccessors.map(a => a.min[1])),
    depth: Math.max(...positionAccessors.map(a => a.max[2])) - Math.min(...positionAccessors.map(a => a.min[2]))
  };

  assert.equal(size.width, BUILDING.widthM);
  assert.equal(size.depth, BUILDING.depthM); // z runs -north, so the span is the depth
  // Heights are stored as 32-bit floats, so compare to a millimetre rather than bit-for-bit.
  assert.ok(
    Math.abs(size.height - BUILDING.totalStoreys * BUILDING.typicalStoreyHeightM) < 0.001,
    `height was ${size.height} m`
  );

  const binary = Buffer.from(gltf.buffers[0].uri.split(',')[1], 'base64');
  assert.equal(binary.length, gltf.buffers[0].byteLength, 'the embedded buffer is the declared length');
  const declared = gltf.bufferViews.reduce((total, view) => Math.max(total, view.byteOffset + view.byteLength), 0);
  assert.equal(declared, binary.length, 'every bufferView lies inside the buffer');

  for (const mesh of gltf.meshes) {
    const { POSITION: position, NORMAL: normal } = mesh.primitives[0].attributes;
    assert.equal(gltf.accessors[position].count, gltf.accessors[normal].count, 'a normal per vertex');
  }
});
