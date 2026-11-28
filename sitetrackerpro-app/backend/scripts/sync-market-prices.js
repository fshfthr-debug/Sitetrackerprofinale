'use strict';
// Daily market index sync.
//
// Conmart publishes warehouse prices for the six lines SiteTrackerPro prices first. This job reads
// that listing once a day and files each row as a WEB_SCRAPE observation, so buyers see a daily
// baseline next to the supplier quotes captured in the field.
//
// Two rules keep it honest:
//   * only rows where the material, the warehouse hub and a price are all recognised are stored;
//   * a price that jumps more than +80% or -50% against the prior 14-day median is rejected and
//     reported instead of being written. That guardrail catches typos, unit changes and grade
//     mix-ups before they drag a fortnight of benchmarks with them.
//
// Run once:            node scripts/sync-market-prices.js
// Keep it scheduled:   node scripts/sync-market-prices.js --schedule
// The production server also schedules it in-process when CONMART_SCRAPE_ENABLED=true.

const cheerio = require('cheerio');
const market = require('../market-prices');

const DEFAULT_URL = 'https://conmaret.com';
const FETCH_TIMEOUT_MS = 25000;
const USER_AGENT = 'SiteTrackerPro/3.0 (+market price index; contact: ops@sitetrackerpro.et)';

// The listing is a table of material rows per warehouse. Every cell and every table row is
// examined rather than a fixed selector, because the page markup changes far more often than the
// words in it; a row only becomes a price when all three facts are present in the same row.
function parseConmartHtml(html, { baseUrl = DEFAULT_URL } = {}) {
  const $ = cheerio.load(html || '');
  const rows = [];

  const consider = (text, selectorHint) => {
    const cleaned = String(text || '').replace(/\s+/g, ' ').trim();
    if (!cleaned || cleaned.length > 400) return;
    const materialCode = market.detectMaterial(cleaned);
    const regionZone = market.mapWarehouseToZone(cleaned);
    if (!materialCode || !regionZone) return;
    const priceEtb = market.extractPriceEtb(cleaned);
    if (!priceEtb) return;
    rows.push({ materialCode, regionZone, priceEtb, rawText: cleaned, selectorHint });
  };

  $('table tr').each((_, element) => consider($(element).text(), 'table-row'));
  if (rows.length === 0) {
    // Fallback for a card/grid layout: one block of text per price.
    $('li, .card, .product, .price-row, article').each((_, element) => consider($(element).text(), 'block'));
  }
  if (rows.length === 0) {
    // Last resort: the plain text of the page, one line at a time.
    const lines = $.root().text().split('\n');
    for (const line of lines) consider(line, 'text-line');
  }

  // One row per (material, zone) per run — a listing repeated in a header and a body is one price.
  const unique = new Map();
  for (const row of rows) {
    unique.set(`${row.materialCode}|${row.regionZone}`, row);
  }
  return [...unique.values()].map(row => ({ ...row, sourceUrl: baseUrl }));
}

async function fetchConmart({ url = process.env.CONMART_URL || DEFAULT_URL, fetchImpl = global.fetch } = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('no fetch implementation available');
  const response = await fetchImpl(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    redirect: 'follow'
  });
  if (!response.ok) throw new Error(`Conmart responded ${response.status}`);
  return response.text();
}

// A scraped listing is filed under a deterministic id per day, material and zone. Two runs on the
// same day therefore update the same row rather than double-counting a single observation.
function webRowId(materialCode, regionZone, when = new Date()) {
  const day = when.toISOString().slice(0, 10);
  return `conmart-${day}-${regionZone}-${materialCode}`;
}

async function syncMarketPrices(db, options = {}) {
  const trigger = options.trigger === 'MANUAL' ? 'MANUAL' : 'SCHEDULE';
  const runId = await market.recordSyncStart(db, trigger);
  const summary = {
    runId,
    status: 'SUCCEEDED',
    fetched: 0,
    inserted: 0,
    rejected: [],
    accepted: [],
    error: null,
    url: options.url || process.env.CONMART_URL || DEFAULT_URL
  };

  try {
    const html = await (options.html != null
      ? Promise.resolve(options.html)
      : fetchConmart({ url: summary.url, fetchImpl: options.fetchImpl }));
    const parsed = parseConmartHtml(html, { baseUrl: summary.url });
    summary.fetched = parsed.length;

    for (const row of parsed) {
      const prior = await market.priorMedian(db, row.materialCode, row.regionZone);
      const check = market.sanityGuardrail(row.priceEtb, prior);
      if (!check.ok) {
        summary.rejected.push({
          materialCode: row.materialCode,
          regionZone: row.regionZone,
          priceEtb: row.priceEtb,
          reason: check.reason,
          changePct: check.changePct == null ? null : check.changePct
        });
        continue;
      }

      const vat = market.normalizeVat(row.priceEtb, 'INCL_VAT');
      if (!vat.ok) {
        summary.rejected.push({ materialCode: row.materialCode, regionZone: row.regionZone, priceEtb: row.priceEtb, reason: vat.error });
        continue;
      }

      await market.upsertSupplierPrices(db, [{
        koboSubmissionId: webRowId(row.materialCode, row.regionZone),
        sourceType: 'WEB_SCRAPE',
        supplierName: 'Conmart (warehouse index)',
        supplierPhone: 'N/A',
        regionZone: row.regionZone,
        latitude: null,
        longitude: null,
        materialCode: row.materialCode,
        rawPriceEtb: vat.rawPriceEtb,
        vatStatus: vat.vatStatus,
        normalizedPriceExclVat: vat.normalizedPriceExclVat,
        stockStatus: 'IN_STOCK',
        submittedAt: null
      }]);
      summary.inserted += 1;
      summary.accepted.push({ materialCode: row.materialCode, regionZone: row.regionZone, priceEtb: row.priceEtb, changePct: check.changePct });
    }

    if (summary.fetched === 0) summary.status = 'NO_ROWS';
  } catch (err) {
    summary.status = 'FAILED';
    summary.error = err && err.message ? err.message : String(err);
  }

  await market.recordSyncFinish(db, runId, {
    status: summary.status,
    rowsFetched: summary.fetched,
    rowsInserted: summary.inserted,
    rowsRejected: summary.rejected.length,
    error: summary.error,
    detail: { url: summary.url, accepted: summary.accepted, rejected: summary.rejected }
  });

  return summary;
}

function startSchedule(db) {
  const cron = require('node-cron');
  // 03:00 UTC is 06:00 in Addis Ababa (EAT, UTC+3) — the hour warehouses publish the day's list.
  const task = cron.schedule('0 3 * * *', async () => {
    try {
      const summary = await syncMarketPrices(db, { trigger: 'SCHEDULE' });
      console.log('[market] scheduled sync', summary.status, summary.inserted, 'rows');
    } catch (err) {
      console.error('[market] scheduled sync failed', err.message);
    }
  }, { timezone: 'UTC' });
  return task;
}

module.exports = { parseConmartHtml, fetchConmart, webRowId, syncMarketPrices, startSchedule, DEFAULT_URL };

if (require.main === module) {
  require('dotenv').config();
  const { pool } = require('../db');
  const schedule = process.argv.includes('--schedule');
  market.ensureMarketSchema(pool)
    .then(() => syncMarketPrices(pool, { trigger: 'MANUAL' }))
    .then(summary => {
      console.log(JSON.stringify(summary, null, 2));
      if (schedule) {
        startSchedule(pool);
        console.log('[market] schedule active (03:00 UTC / 06:00 EAT)');
      } else {
        process.exit(summary.status === 'FAILED' ? 1 : 0);
      }
    })
    .catch(err => {
      console.error('[market] sync error', err);
      process.exit(1);
    });
}
