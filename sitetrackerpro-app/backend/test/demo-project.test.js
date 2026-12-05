'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { KOBO_QUOTES } = require('../demo-project');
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
