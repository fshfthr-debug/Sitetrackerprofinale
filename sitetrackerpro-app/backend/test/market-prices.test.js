'use strict';
// The market price engine: VAT normalization, KoboToolbox intake, the Conmart parser and its
// guardrail, the cash-versus-credit ceiling, and a full sync against a fake database.
const test = require('node:test');
const assert = require('node:assert');

const market = require('../market-prices');
const scraper = require('../scripts/sync-market-prices');

// ---- VAT -------------------------------------------------------------------

test('VAT is normalized at 15% and the raw figure is kept', () => {
  const incl = market.normalizeVat(1150, 'INCL_VAT');
  assert.equal(incl.ok, true);
  assert.equal(incl.normalizedPriceExclVat, 1000);
  assert.equal(incl.rawPriceEtb, 1150);
  assert.equal(incl.vatAmountEtb, 150);

  const excl = market.normalizeVat(1000, 'EXCL_VAT');
  assert.equal(excl.normalizedPriceExclVat, 1000);

  // Labels a Kobo form may actually send.
  assert.equal(market.normalizeVatStatus('Inclusive'), 'INCL_VAT');
  assert.equal(market.normalizeVatStatus('without VAT'), 'EXCL_VAT');
  assert.equal(market.normalizeVatStatus('sometimes'), null);
});

test('an unreadable VAT answer is refused rather than assumed', () => {
  const result = market.normalizeVat(1150, '');
  assert.equal(result.ok, false);
  assert.match(result.error, /vat_status/);
});

test('a zero or negative price is refused', () => {
  assert.equal(market.normalizeVat(0, 'EXCL_VAT').ok, false);
  assert.equal(market.normalizeVat(-5, 'EXCL_VAT').ok, false);
});

// ---- Zones and materials ---------------------------------------------------

test('market zones accept codes, names and email-style spellings', () => {
  assert.equal(market.normalizeRegionZone('AA_AKAKI'), 'AA_AKAKI');
  assert.equal(market.normalizeRegionZone('aa-bole'), 'AA_BOLE');
  assert.equal(market.normalizeRegionZone('Merkato'), 'AA_MERCATO');
  assert.equal(market.normalizeRegionZone('Near Bahir Dar depot'), 'AM_BAHIRDAR');
  assert.equal(market.normalizeRegionZone('Nowhere'), null);
});

test('material codes accept codes and the words used in a form or listing', () => {
  assert.equal(market.normalizeMaterialCode('CEM_OPC_425'), 'CEM_OPC_425');
  assert.equal(market.normalizeMaterialCode('OPC 42.5R'), 'CEM_OPC_425');
  assert.equal(market.normalizeMaterialCode('12mm'), 'REB_12MM_G60');
  assert.equal(market.normalizeMaterialCode('ega 28 gauge'), 'EGA_ROOF_28G');
  assert.equal(market.normalizeMaterialCode('unobtainium'), null);
});

// ---- KoboToolbox intake ----------------------------------------------------

const koboBase = {
  _uuid: 'sub-0001',
  supplier_name: 'Abebe Construction Materials',
  supplier_phone: '+251911223344',
  region_zone: 'AA_AKAKI',
  material_code: 'CEM_OPC_425',
  price_etb: '1150',
  vat_status: 'INCL_VAT'
};

test('a Kobo submission becomes one normalized row', () => {
  const parsed = market.parseKoboSubmission({
    ...koboBase,
    gps_location: '8.9806 38.7578 2315 5',
    stock_status: 'in stock'
  });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.row.koboSubmissionId, 'sub-0001');
  assert.equal(parsed.row.sourceType, 'KOBO');
  assert.equal(parsed.row.regionZone, 'AA_AKAKI');
  assert.equal(parsed.row.latitude, 8.9806);
  assert.equal(parsed.row.longitude, 38.7578);
  assert.equal(parsed.row.vatStatus, 'INCL_VAT');
  assert.equal(parsed.row.normalizedPriceExclVat, 1000);
  assert.equal(parsed.row.stockStatus, 'IN_STOCK');
});

test('Kobo _geolocation is [longitude, latitude], not the other way round', () => {
  const parsed = market.parseKoboSubmission({ ...koboBase, _geolocation: [38.7578, 8.9806] });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.row.latitude, 8.9806);
  assert.equal(parsed.row.longitude, 38.7578);
});

test('a submission with no id gets a stable content-derived id', () => {
  const withoutId = { ...koboBase };
  delete withoutId._uuid;
  const first = market.parseKoboSubmission(withoutId);
  const second = market.parseKoboSubmission(withoutId);
  assert.equal(first.ok, true);
  assert.match(first.row.koboSubmissionId, /^kobo-/);
  assert.equal(first.row.koboSubmissionId, second.row.koboSubmissionId);
});

test('missing or unknown facts are refused with a reason', () => {
  assert.equal(market.parseKoboSubmission({ ...koboBase, supplier_phone: '' }).ok, false);
  assert.equal(market.parseKoboSubmission({ ...koboBase, region_zone: 'Mars' }).ok, false);
  assert.equal(market.parseKoboSubmission({ ...koboBase, material_code: 'gold' }).ok, false);
  assert.equal(market.parseKoboSubmission({ ...koboBase, price_etb: 'free' }).ok, false);
});

test('grouped Kobo answers are read the same as flat ones', () => {
  const grouped = {
    _uuid: 'sub-grouped',
    'meta/instanceID': 'uuid:abc',
    'supplier/supplier_name': 'Abebe Construction Materials',
    'supplier/supplier_phone': '+251911223344',
    'supplier/region_zone': 'AA_BOLE',
    'quote/material_code': 'CEM_PPC_325',
    'quote/raw_price_etb': '1080',
    'quote/vat_status': 'INCL_VAT',
    'quote/stock_status': 'LOW_STOCK'
  };
  const parsed = market.parseKoboSubmission(grouped);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.row.supplierName, 'Abebe Construction Materials');
  assert.equal(parsed.row.supplierPhone, '+251911223344');
  assert.equal(parsed.row.regionZone, 'AA_BOLE');
  assert.equal(parsed.row.materialCode, 'CEM_PPC_325');
  assert.equal(parsed.row.stockStatus, 'LOW_STOCK');
  assert.equal(parsed.row.normalizedPriceExclVat, 939.13);
  // The instance id survives the flattening, so Kobo retries still update one row.
  assert.equal(parsed.row.koboSubmissionId, 'sub-grouped');
});

test('one webhook body can carry one submission, a list, or Kobo results', () => {
  assert.equal(market.koboSubmissionsFromBody(koboBase).length, 1);
  assert.equal(market.koboSubmissionsFromBody([koboBase, koboBase]).length, 2);
  assert.equal(market.koboSubmissionsFromBody({ results: [koboBase, koboBase, koboBase] }).length, 3);
});

test('the webhook secret is compared without leaking its length by timing', () => {
  assert.equal(market.safeEqual('abc123', 'abc123'), true);
  assert.equal(market.safeEqual('abc123', 'abc124'), false);
  assert.equal(market.safeEqual('abc', 'abc123'), false);
  assert.equal(market.safeEqual(undefined, 'abc123'), false);
});

// ---- Conmart parsing -------------------------------------------------------

test('warehouse hubs map to the tracked zones', () => {
  assert.equal(market.mapWarehouseToZone('Kality warehouse'), 'AA_AKAKI');
  assert.equal(market.mapWarehouseToZone('Akaki branch'), 'AA_AKAKI');
  assert.equal(market.mapWarehouseToZone('Bole / Summit'), 'AA_BOLE');
  assert.equal(market.mapWarehouseToZone('Gerji'), 'AA_GERJI');
  assert.equal(market.mapWarehouseToZone('Mercato store'), 'AA_MERCATO');
  assert.equal(market.mapWarehouseToZone('Adama'), 'OR_ADAMA');
  assert.equal(market.mapWarehouseToZone('Jimma'), null);
});

test('a price is read from a currency-marked or a plain listing cell', () => {
  assert.equal(market.extractPriceEtb('OPC 42.5 cement — ETB 1,150 / quintal'), 1150);
  assert.equal(market.extractPriceEtb('12mm rebar 128,500 Br'), 128500);
  assert.equal(market.extractPriceEtb('nothing here'), null);
});

const CONMART_HTML = `
<html><body>
<table>
  <tr><th>Material</th><th>Warehouse</th><th>Price</th></tr>
  <tr><td>OPC 42.5R cement</td><td>Kality</td><td>ETB 1,150 / quintal</td></tr>
  <tr><td>PPC 32.5N cement</td><td>Akaki</td><td>ETB 1,050 / quintal</td></tr>
  <tr><td>12mm deformed rebar</td><td>Bole Summit</td><td>ETB 128,500 / tonne</td></tr>
  <tr><td>18mm plywood</td><td>Gerji</td><td>ETB 3,200 / sheet</td></tr>
  <tr><td>EGA 28 gauge sheet</td><td>Mercato</td><td>ETB 1,450 / sheet</td></tr>
  <tr><td>Roofing nails</td><td>Bole</td><td>ETB 90 / kg</td></tr>
</table>
</body></html>`;

test('the listing parser keeps only complete material, warehouse and price rows', () => {
  const rows = scraper.parseConmartHtml(CONMART_HTML);
  assert.equal(rows.length, 5, 'roofing nails is not one of the six tracked lines');
  const byKey = Object.fromEntries(rows.map(row => [`${row.materialCode}|${row.regionZone}`, row.priceEtb]));
  assert.equal(byKey['CEM_OPC_425|AA_AKAKI'], 1150);
  assert.equal(byKey['CEM_PPC_325|AA_AKAKI'], 1050);
  assert.equal(byKey['REB_12MM_G60|AA_BOLE'], 128500);
  assert.equal(byKey['PLYWOOD_18MM|AA_GERJI'], 3200);
  assert.equal(byKey['EGA_ROOF_28G|AA_MERCATO'], 1450);
});

test('a page with no recognisable rows yields nothing rather than guessing', () => {
  assert.deepEqual(scraper.parseConmartHtml('<html><body><p>Site under maintenance</p></body></html>'), []);
});

test('the web row id is stable within a day so re-runs update instead of double-counting', () => {
  const day = new Date('2026-11-28T04:00:00Z');
  assert.equal(
    scraper.webRowId('CEM_OPC_425', 'AA_AKAKI', day),
    'conmart-2026-11-28-AA_AKAKI-CEM_OPC_425'
  );
  assert.equal(scraper.webRowId('CEM_OPC_425', 'AA_AKAKI', day), scraper.webRowId('CEM_OPC_425', 'AA_AKAKI', day));
  assert.notEqual(scraper.webRowId('CEM_OPC_425', 'AA_AKAKI', day), scraper.webRowId('CEM_OPC_425', 'AA_AKAKI', new Date('2026-11-29T04:00:00Z')));
});

// ---- Guardrail -------------------------------------------------------------

test('the guardrail allows a normal move and rejects the two outliers', () => {
  assert.equal(market.sanityGuardrail(11000, 10000).ok, true);
  assert.equal(market.sanityGuardrail(18000, 10000).ok, true, '+80% is the edge of allowed');
  assert.equal(market.sanityGuardrail(18100, 10000).ok, false);
  assert.equal(market.sanityGuardrail(5000, 10000).ok, true, '-50% is the edge of allowed');
  assert.equal(market.sanityGuardrail(4900, 10000).ok, false);
  // A first observation has nothing to compare with and is accepted.
  assert.equal(market.sanityGuardrail(9000, null).ok, true);
});

// ---- Cash vs credit --------------------------------------------------------

test('credit widens the ceiling by 10% and cash does not', () => {
  const cash = market.applyPaymentTerms(10000, 'CASH');
  assert.equal(cash.allowedPriceEtb, 10000);
  assert.equal(cash.marketPriceForScoring, 10000);

  const credit = market.applyPaymentTerms(10000, 'CREDIT_30');
  assert.equal(credit.tolerancePct, 10);
  assert.equal(credit.benchmarkPriceEtb, 10000);
  assert.equal(credit.allowedPriceEtb, 11000);
  assert.equal(credit.marketPriceForScoring, 11000);

  // Unknown terms fall back to cash rather than silently granting tolerance.
  assert.equal(market.applyPaymentTerms(10000, 'CREDIT_90').paymentTerms, 'CASH');
  assert.equal(market.applyPaymentTerms(0, 'CASH').ok, false);
});

// ---- A full sync against a fake database -----------------------------------

function fakeDb({ priorMedian = 10000 } = {}) {
  const db = {
    inserted: [],
    finished: null,
    async query(sql, params = []) {
      if (/INSERT INTO market_sync_runs/.test(sql)) return { rows: [{ id: 7 }] };
      if (/UPDATE market_sync_runs/.test(sql)) {
        db.finished = params;
        return { rows: [] };
      }
      if (/FROM v_regional_price_stats/.test(sql)) {
        return { rows: [{ median_price: String(priorMedian) }] };
      }
      if (/INSERT INTO supplier_daily_prices/.test(sql)) {
        db.inserted.push(params);
        return { rows: [{ id: db.inserted.length }] };
      }
      return { rows: [] };
    }
  };
  return db;
}

test('a sync stores normal rows, rejects outliers, and records the run', async () => {
  const db = fakeDb({ priorMedian: 10000 });
  const html = `
    <table>
      <tr><td>OPC 42.5R cement</td><td>Kality</td><td>ETB 11,000 / quintal</td></tr>
      <tr><td>PPC 32.5N cement</td><td>Akaki</td><td>ETB 26,000 / quintal</td></tr>
      <tr><td>12mm deformed rebar</td><td>Bole</td><td>ETB 4,000 / tonne</td></tr>
    </table>`;

  const summary = await scraper.syncMarketPrices(db, { html, trigger: 'MANUAL' });
  assert.equal(summary.status, 'SUCCEEDED');
  assert.equal(summary.fetched, 3);
  assert.equal(summary.inserted, 1, 'only the plausible row is stored');
  assert.equal(db.inserted.length, 1);
  assert.equal(summary.rejected.length, 2);
  assert.deepEqual(summary.rejected.map(row => row.reason).sort(), ['drop_too_low', 'jump_too_high']);

  const stored = db.inserted[0];
  // kobo id, source, supplier, phone, zone, lat, lon, material, raw, vat, normalized
  assert.equal(stored[1], 'WEB_SCRAPE');
  assert.equal(stored[4], 'AA_AKAKI');
  assert.equal(stored[7], 'CEM_OPC_425');
  assert.equal(stored[9], 'INCL_VAT');
  assert.equal(stored[10], 9565.22, 'ETB 11,000 incl VAT is stored net of 15%');

  assert.ok(db.finished, 'the run is closed with its outcome');
  assert.equal(db.finished[1], 'SUCCEEDED');
  assert.equal(db.finished[3], 1);
  assert.equal(db.finished[4], 2);
});

test('a fetch failure is recorded, not thrown away', async () => {
  const db = fakeDb();
  const summary = await scraper.syncMarketPrices(db, {
    fetchImpl: async () => { throw new Error('connect ECONNREFUSED'); }
  });
  assert.equal(summary.status, 'FAILED');
  assert.match(summary.error, /ECONNREFUSED/);
  assert.equal(db.finished[1], 'FAILED');
});

test('an empty listing is reported as such rather than as success', async () => {
  const db = fakeDb();
  const summary = await scraper.syncMarketPrices(db, { html: '<html><body>maintenance</body></html>' });
  assert.equal(summary.status, 'NO_ROWS');
  assert.equal(summary.inserted, 0);
});

test('the engine constants match the documented rules', () => {
  assert.equal(market.VAT_RATE, 0.15);
  assert.equal(market.ROLLING_WINDOW_DAYS, 14);
  assert.equal(market.KOBO_WEIGHT, 2);
  assert.equal(market.MAD_FLOOR_RATIO, 0.02);
  assert.equal(Object.keys(market.REGION_ZONES).length, 8);
  assert.equal(Object.keys(market.MATERIAL_CODES).length, 6);
  assert.deepEqual(Object.keys(market.PAYMENT_TERMS).sort(), ['CASH', 'CREDIT_30']);
});
