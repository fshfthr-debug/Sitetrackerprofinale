'use strict';
// ===================== ETHIOPIAN MATERIAL PRICE ENGINE =====================
// Two streams of price evidence feed one regional benchmark:
//
//   KOBO        a supplier's own quote, captured in the field with KoboToolbox (name, phone,
//               GPS, VAT status). Trusted more because a person and a place are attached.
//   WEB_SCRAPE  the daily Conmart listing, used as a baseline index for the city. Cheaper to
//               collect but it is a listing, not a supplier's commitment.
//
// Both are stored in supplier_daily_prices exactly as submitted (raw_price_etb) plus a
// VAT-normalized figure, so a VAT-inclusive quote and a VAT-exclusive one are comparable. The
// view v_regional_price_stats then turns the last 14 days into a median benchmark and a
// median absolute deviation, doubling every KOBO observation so a verified quote counts twice
// against a scraped listing. safe_mad never drops below 2% of the median, so a market with very
// consistent prices still has a usable tolerance instead of a zero-width band.
//
// Cash versus credit: "ዱቤ" (dubie) credit is normal practice in Ethiopia and a 30-day supplier
// credit legitimately costs more than cash. Payment terms therefore widen the market ceiling by
// a documented tolerance rather than being scored as an overcharge.

const crypto = require('crypto');

const VAT_RATE = 0.15;
const ROLLING_WINDOW_DAYS = 14;
const KOBO_WEIGHT = 2;
const MAD_FLOOR_RATIO = 0.02;

// The eight zones the field teams quote against. The codes are what the view groups by; the
// labels are what a buyer reads, and the keywords are how a scraped listing or a free-text Kobo
// answer is mapped back to a code.
const REGION_ZONES = {
  AA_AKAKI: { label: 'Addis Ababa — Akaki / Kality', city: 'Addis Ababa', keywords: ['akaki', 'kality', 'kaliti'] },
  AA_BOLE: { label: 'Addis Ababa — Bole / Summit', city: 'Addis Ababa', keywords: ['bole', 'summit', 'bolle'] },
  AA_MERCATO: { label: 'Addis Ababa — Merkato', city: 'Addis Ababa', keywords: ['mercato', 'merkato', 'mercatto'] },
  AA_GERJI: { label: 'Addis Ababa — Gerji', city: 'Addis Ababa', keywords: ['gerji'] },
  OR_ADAMA: { label: 'Oromia — Adama', city: 'Adama', keywords: ['adama', 'nazret'] },
  AM_BAHIRDAR: { label: 'Amhara — Bahir Dar', city: 'Bahir Dar', keywords: ['bahir dar', 'bahirdar', 'bahr dar'] },
  SI_HAWASSA: { label: 'Sidama — Hawassa', city: 'Hawassa', keywords: ['hawassa', 'awassa'] },
  DD_DIREDAWA: { label: 'Dire Dawa', city: 'Dire Dawa', keywords: ['dire dawa', 'diredawa'] }
};

// The six lines the Conmart index publishes, with the spellings a listing may use. `aliases`
// are matched case-insensitively and in this order, so "PC 32.5" is not read as OPC 42.5.
const MATERIAL_CODES = {
  CEM_OPC_425: {
    label: 'OPC 42.5R cement',
    labelAm: 'OPC 42.5R ሲሚንቶ',
    labelOm: 'Simintoo OPC 42.5R',
    unit: 'quintal',
    aliases: ['cem_opc_425', 'opc 42.5', 'opc42.5', 'opc-42.5', '42.5r', 'opc 425', 'ordinary portland']
  },
  CEM_PPC_325: {
    label: 'PPC 32.5N cement',
    labelAm: 'PPC 32.5N ሲሚንቶ',
    labelOm: 'Simintoo PPC 32.5N',
    unit: 'quintal',
    aliases: ['cem_ppc_325', 'ppc 32.5', 'ppc32.5', 'ppc-32.5', '32.5n', 'ppc 325', 'pozzolana']
  },
  REB_12MM_G60: {
    label: '12 mm deformed rebar, G60',
    labelAm: '12 ሚሜ የተበረታ ብረት, G60',
    labelOm: 'Sibiila jajjabeessaa 12 mm, G60',
    unit: 'tonne',
    aliases: ['reb_12mm_g60', '12mm', '12 mm', 'ø12', '12mm g60']
  },
  REB_16MM_G60: {
    label: '16 mm deformed rebar, G60',
    labelAm: '16 ሚሜ የተበረታ ብረት, G60',
    labelOm: 'Sibiila jajjabeessaa 16 mm, G60',
    unit: 'tonne',
    aliases: ['reb_16mm_g60', '16mm', '16 mm', 'ø16', '16mm g60']
  },
  PLYWOOD_18MM: {
    label: 'Plywood sheet 18 mm',
    labelAm: '18 ሚሜ ፕላይውድ ሰሌዳ',
    labelOm: 'Sallaa plywood 18 mm',
    unit: 'sheet',
    aliases: ['plywood_18mm', 'plywood', '18mm ply', '18 mm ply']
  },
  EGA_ROOF_28G: {
    label: 'EGA corrugated roofing sheet 28 gauge',
    labelAm: 'EGA የቆርቆሮ ጣሪያ ሰሌዳ 28 ጌጅ',
    labelOm: 'Sallaa qorqorroo EGA 28 gauge',
    unit: 'sheet',
    aliases: ['ega_roof_28g', 'ega', '28g', '28 gauge', 'corrugated']
  }
};

const PAYMENT_TERMS = {
  CASH: { id: 'CASH', label: 'Cash / Bank Transfer (0%)', tolerancePct: 0 },
  CREDIT_30: { id: 'CREDIT_30', label: '30-Day Supplier Credit (+10% tolerance)', tolerancePct: 10 }
};

function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function toNum(value, fallback) {
  const parsed = typeof value === 'number' ? value : parseFloat(String(value == null ? '' : value).replace(/,/g, ''));
  return Number.isFinite(parsed) ? parsed : fallback;
}

// ---- VAT -------------------------------------------------------------------

// KoboToolbox answers arrive as labels ("Inclusive"), as codes ("INCL_VAT") or as a boolean-like
// 1/0. Anything else is refused rather than assumed: guessing here would silently shift every
// benchmark by 15%.
function normalizeVatStatus(value) {
  const text = String(value == null ? '' : value).trim().toLowerCase();
  if (!text) return null;
  if (['incl_vat', 'incl', 'inclusive', 'vat inclusive', 'included', 'with vat', '1', 'true', 'yes', 'y'].includes(text)) return 'INCL_VAT';
  if (['excl_vat', 'excl', 'exclusive', 'excluding vat', 'without vat', 'no vat', '0', 'false', 'no', 'n'].includes(text)) return 'EXCL_VAT';
  return null;
}

// One function for the whole app: a price is stored with the VAT it was quoted with, and the
// only figure ever compared or scored is the one excluding VAT.
function normalizeVat(rawPrice, vatStatus) {
  const price = toNum(rawPrice, NaN);
  const status = normalizeVatStatus(vatStatus);
  if (!Number.isFinite(price) || price <= 0) return { ok: false, error: 'price must be a positive number' };
  if (!status) return { ok: false, error: 'vat_status must say whether the price includes VAT' };
  const normalized = status === 'INCL_VAT' ? price / (1 + VAT_RATE) : price;
  return {
    ok: true,
    vatStatus: status,
    rawPriceEtb: round2(price),
    normalizedPriceExclVat: round2(normalized),
    vatAmountEtb: round2(price - normalized)
  };
}

// ---- Zones and materials ---------------------------------------------------

function normalizeRegionZone(value) {
  if (value == null) return null;
  const text = String(value).trim();
  if (!text) return null;
  const code = text.toUpperCase().replace(/[\s-]+/g, '_');
  if (REGION_ZONES[code]) return code;
  const lower = text.toLowerCase();
  for (const [zone, meta] of Object.entries(REGION_ZONES)) {
    if (meta.keywords.some(keyword => lower.includes(keyword))) return zone;
  }
  return null;
}

function normalizeMaterialCode(value) {
  if (value == null) return null;
  const text = String(value).trim();
  if (!text) return null;
  const code = text.toUpperCase().replace(/[\s-]+/g, '_');
  if (MATERIAL_CODES[code]) return code;
  const lower = text.toLowerCase();
  for (const [material, meta] of Object.entries(MATERIAL_CODES)) {
    if (meta.aliases.some(alias => lower === alias || lower.includes(alias))) return material;
  }
  return null;
}

function regionLabel(code) {
  return REGION_ZONES[code] ? REGION_ZONES[code].label : code;
}

function materialLabel(code) {
  return MATERIAL_CODES[code] ? MATERIAL_CODES[code].label : code;
}

// ---- KoboToolbox submission parsing ---------------------------------------

// KoboToolbox sends `gps_location` as "lat lon altitude accuracy" and `_geolocation` as
// [longitude, latitude] — easy to transpose, so both are read explicitly and range-checked.
function parseGps(submission) {
  const geolocation = submission._geolocation || submission.geolocation;
  if (Array.isArray(geolocation) && geolocation.length >= 2) {
    const lon = toNum(geolocation[0], NaN);
    const lat = toNum(geolocation[1], NaN);
    if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      return { latitude: lat, longitude: lon };
    }
  }
  const raw = submission.gps_location || submission.gps || submission.location;
  if (typeof raw === 'string') {
    const parts = raw.trim().split(/[\s,]+/).map(part => toNum(part, NaN));
    if (parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
      const lat = parts[0];
      const lon = parts[1];
      if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return { latitude: lat, longitude: lon };
    }
  }
  return { latitude: null, longitude: null };
}

// KoboToolbox keeps the group in the JSON path: an answer inside a group arrives as
// "supplier/supplier_name", not "supplier_name". Flattening on the last path segment means a
// grouped form and a flat form are read the same way, without asking field teams to avoid groups.
function flattenSubmission(submission) {
  const flat = {};
  for (const [key, value] of Object.entries(submission || {})) {
    const name = key.includes('/') ? key.slice(key.lastIndexOf('/') + 1) : key;
    if (!(name in flat) || flat[name] == null || flat[name] === '') flat[name] = value;
  }
  return flat;
}

function pick(submission, keys) {
  for (const key of keys) {
    const value = submission[key];
    if (value !== undefined && value !== null && String(value).trim() !== '') return value;
  }
  return null;
}

function submissionKey(submission) {
  const explicit = pick(submission, ['_uuid', 'kobo_submission_id', '_id', 'id', 'meta/instanceID', 'instanceID']);
  if (explicit) return String(explicit).slice(0, 100);
  // No identifier in the payload: derive one from the content so a retried webhook updates the
  // same row instead of inflating the sample with duplicates.
  const digest = crypto
    .createHash('sha1')
    .update(JSON.stringify(submission))
    .digest('hex')
    .slice(0, 24);
  return `kobo-${digest}`;
}

function parseKoboSubmission(submission) {
  if (!submission || typeof submission !== 'object' || Array.isArray(submission)) {
    return { ok: false, error: 'submission must be an object' };
  }

  const answers = flattenSubmission(submission);

  const supplierName = pick(answers, ['supplier_name', 'supplier', 'supplierName', 'company']);
  const supplierPhone = pick(answers, ['supplier_phone', 'phone', 'phone_number', 'contact_phone', 'supplierContact']);
  const regionRaw = pick(answers, ['region_zone', 'regionZone', 'zone', 'market_zone', 'region', 'location_name']);
  const materialRaw = pick(answers, ['material_code', 'materialCode', 'material', 'item']);
  const priceRaw = pick(answers, ['raw_price_etb', 'price_etb', 'price', 'unit_price', 'raw_price']);
  const vatRaw = pick(answers, ['vat_status', 'vatStatus', 'vat', 'price_includes_vat']);
  const stockRaw = pick(answers, ['stock_status', 'stockStatus', 'stock']);

  if (!supplierName) return { ok: false, error: 'supplier_name is required' };
  if (!supplierPhone) return { ok: false, error: 'supplier_phone is required' };

  const regionZone = normalizeRegionZone(regionRaw);
  if (!regionZone) return { ok: false, error: 'region_zone is missing or not a known Ethiopian market zone' };

  const materialCode = normalizeMaterialCode(materialRaw);
  if (!materialCode) return { ok: false, error: 'material_code is missing or not a known material' };

  const vat = normalizeVat(priceRaw, vatRaw);
  if (!vat.ok) return { ok: false, error: vat.error };

  const gps = parseGps({ ...answers, _geolocation: submission._geolocation });
  const submittedAt = pick(answers, ['_submission_time', 'submitted_at', 'submission_time']);

  return {
    ok: true,
    row: {
      koboSubmissionId: submissionKey(answers),
      sourceType: 'KOBO',
      supplierName: String(supplierName).trim().slice(0, 255),
      supplierPhone: String(supplierPhone).trim().slice(0, 50),
      regionZone,
      latitude: gps.latitude,
      longitude: gps.longitude,
      materialCode,
      rawPriceEtb: vat.rawPriceEtb,
      vatStatus: vat.vatStatus,
      normalizedPriceExclVat: vat.normalizedPriceExclVat,
      stockStatus: normalizeStockStatus(stockRaw),
      submittedAt: submittedAt && !Number.isNaN(new Date(submittedAt).getTime()) ? new Date(submittedAt) : null
    }
  };
}

function normalizeStockStatus(value) {
  const text = String(value == null ? '' : value).trim().toLowerCase();
  if (!text) return 'IN_STOCK';
  if (['out_of_stock', 'out of stock', 'outofstock', 'none', '0', 'no'].includes(text)) return 'OUT_OF_STOCK';
  if (['low_stock', 'low stock', 'limited', 'low'].includes(text)) return 'LOW_STOCK';
  return 'IN_STOCK';
}

// One webhook body can be a single submission, a list, or Kobo's `{ results: [...] }` envelope.
function koboSubmissionsFromBody(body) {
  if (Array.isArray(body)) return body;
  if (!body || typeof body !== 'object') return [];
  if (Array.isArray(body.results)) return body.results;
  if (body.submission && typeof body.submission === 'object') return [body.submission];
  return [body];
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

// ---- Scraper helpers -------------------------------------------------------

// Conmart lists stock by warehouse. Only the hubs that map to a zone we track are accepted;
// a listing for an unlisted branch is skipped rather than filed under the wrong city.
function mapWarehouseToZone(text) {
  const lower = String(text || '').toLowerCase();
  if (!lower) return null;
  const ordered = [
    ['AA_AKAKI', ['kality', 'akaki', 'kaliti']],
    ['AA_BOLE', ['bole', 'summit']],
    ['AA_GERJI', ['gerji']],
    ['AA_MERCATO', ['mercato', 'merkato']],
    ['OR_ADAMA', ['adama', 'nazret']],
    ['AM_BAHIRDAR', ['bahir dar', 'bahirdar']],
    ['SI_HAWASSA', ['hawassa', 'awassa']],
    ['DD_DIREDAWA', ['dire dawa', 'diredawa']]
  ];
  for (const [zone, keywords] of ordered) {
    if (keywords.some(keyword => lower.includes(keyword))) return zone;
  }
  return null;
}

function detectMaterial(text) {
  const lower = String(text || '').toLowerCase();
  if (!lower) return null;
  // Longest alias first so "18mm ply" wins over a bare "18mm" reading elsewhere.
  const candidates = [];
  for (const [code, meta] of Object.entries(MATERIAL_CODES)) {
    for (const alias of meta.aliases) candidates.push({ code, alias });
  }
  candidates.sort((a, b) => b.alias.length - a.alias.length);
  const hit = candidates.find(candidate => lower.includes(candidate.alias));
  return hit ? hit.code : null;
}

const PRICE_PATTERN = /(?:ETB|Br\.?|Birr)?\s*([0-9][0-9,]*(?:\.[0-9]+)?)\s*(?:ETB|Br\.?|Birr)?/i;

// Pull the money figure out of a listing row. The first number of at least three digits is used,
// because a row may also carry a grade ("42.5") or a gauge ("28"). Currency-marked numbers win.
function extractPriceEtb(text) {
  const value = String(text || '');
  const marked = value.match(/(?:ETB|Br\.?|Birr)\s*([0-9][0-9,]*(?:\.[0-9]+)?)/i) || value.match(/([0-9][0-9,]*(?:\.[0-9]+)?)\s*(?:ETB|Br\.?|Birr)/i);
  if (marked) {
    const price = toNum(marked[1], NaN);
    if (Number.isFinite(price) && price > 0) return round2(price);
  }
  const numbers = [...value.matchAll(/[0-9][0-9,]*(?:\.[0-9]+)?/g)].map(match => toNum(match[0], NaN)).filter(n => Number.isFinite(n));
  const plain = numbers.filter(n => n >= 100);
  if (plain.length === 0) return null;
  return round2(Math.max(...plain));
}

// A listing that jumps more than +80% or falls more than -50% against the recent median is not a
// market move; it is a typo, a unit change (quintal vs tonne) or a different grade. It is
// rejected and reported rather than allowed to drag the next fourteen days of benchmarks.
const SANITY_UP_PCT = 80;
const SANITY_DOWN_PCT = -50;

function sanityGuardrail(price, priorMedian) {
  const value = toNum(price, NaN);
  const prior = toNum(priorMedian, NaN);
  if (!Number.isFinite(value) || value <= 0) return { ok: false, reason: 'price_missing' };
  if (!Number.isFinite(prior) || prior <= 0) return { ok: true, changePct: null, reason: 'no_prior' };
  const changePct = round2(((value - prior) / prior) * 100);
  if (changePct > SANITY_UP_PCT) return { ok: false, reason: 'jump_too_high', changePct, priorMedian: prior };
  if (changePct < SANITY_DOWN_PCT) return { ok: false, reason: 'drop_too_low', changePct, priorMedian: prior };
  return { ok: true, changePct, priorMedian: prior };
}

// ---- Schema ---------------------------------------------------------------

async function ensureMarketSchema(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS supplier_daily_prices (
      id SERIAL PRIMARY KEY,
      kobo_submission_id VARCHAR(100) UNIQUE,
      source_type VARCHAR(20) NOT NULL DEFAULT 'KOBO',
      supplier_name VARCHAR(255) NOT NULL,
      supplier_phone VARCHAR(50) NOT NULL,
      region_zone VARCHAR(50) NOT NULL,
      latitude DECIMAL(10,7),
      longitude DECIMAL(10,7),
      material_code VARCHAR(50) NOT NULL,
      raw_price_etb DECIMAL(12,2) NOT NULL,
      vat_status VARCHAR(20) NOT NULL,
      normalized_price_excl_vat DECIMAL(12,2) NOT NULL,
      stock_status VARCHAR(30) DEFAULT 'IN_STOCK',
      submitted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT supplier_daily_prices_source_type_check CHECK (source_type IN ('KOBO', 'WEB_SCRAPE'))
    )
  `);
  await db.query('CREATE INDEX IF NOT EXISTS idx_supplier_prices_zone_material ON supplier_daily_prices(region_zone, material_code, submitted_at DESC)');
  await db.query('CREATE INDEX IF NOT EXISTS idx_supplier_prices_submitted ON supplier_daily_prices(submitted_at DESC)');

  // The weighted benchmark. KOBO quotes are duplicated through generate_series so that
  // percentile_cont sees each verified quote twice — the weighting PostgreSQL cannot take as an
  // argument — while scraped listings appear once. MAD is measured around the weighted median on
  // the same doubled sample, and floored at 2% of the median so a quiet market still has a band.
  await db.query(`
    CREATE OR REPLACE VIEW v_regional_price_stats AS
    WITH recent AS (
      SELECT id, region_zone, material_code, source_type, normalized_price_excl_vat AS price, submitted_at
        FROM supplier_daily_prices
       WHERE stock_status IN ('IN_STOCK', 'LOW_STOCK')
         AND normalized_price_excl_vat > 0
         AND submitted_at >= now() - interval '${ROLLING_WINDOW_DAYS} days'
    ),
    weighted AS (
      SELECT r.region_zone, r.material_code, r.price, r.source_type
        FROM recent r
        CROSS JOIN LATERAL generate_series(
          1,
          CASE WHEN r.source_type = 'KOBO' THEN ${KOBO_WEIGHT} ELSE 1 END
        ) AS w
    ),
    medians AS (
      SELECT region_zone, material_code,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY price) AS median_price,
             min(price) AS min_price,
             max(price) AS max_price,
             count(*) FILTER (WHERE source_type = 'KOBO') AS kobo_weighted_samples,
             count(*) FILTER (WHERE source_type = 'WEB_SCRAPE') AS web_samples,
             count(*) AS weighted_sample_size
        FROM weighted
       GROUP BY region_zone, material_code
    ),
    deviations AS (
      SELECT w.region_zone, w.material_code,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY abs(w.price - m.median_price)) AS mad_price
        FROM weighted w
        JOIN medians m ON m.region_zone = w.region_zone AND m.material_code = w.material_code
       GROUP BY w.region_zone, w.material_code
    )
    SELECT m.region_zone,
           m.material_code,
           round(m.median_price::numeric, 2) AS median_price,
           round(d.mad_price::numeric, 2) AS mad_price,
           round(GREATEST(d.mad_price, m.median_price * ${MAD_FLOOR_RATIO})::numeric, 2) AS safe_mad,
           m.min_price,
           m.max_price,
           -- KOBO is doubled, so halve its weighted count back to real observations.
           (m.kobo_weighted_samples / ${KOBO_WEIGHT})::int AS kobo_samples,
           m.web_samples,
           m.weighted_sample_size,
           (SELECT max(submitted_at) FROM recent r
             WHERE r.region_zone = m.region_zone AND r.material_code = m.material_code) AS last_submitted_at
      FROM medians m
      JOIN deviations d ON d.region_zone = m.region_zone AND d.material_code = m.material_code
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS market_sync_runs (
      id SERIAL PRIMARY KEY,
      source VARCHAR(40) NOT NULL DEFAULT 'CONMART',
      started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      finished_at TIMESTAMP,
      status VARCHAR(20) NOT NULL DEFAULT 'RUNNING',
      -- 'trigger' is a reserved word in PostgreSQL, hence the suffix.
      trigger_source VARCHAR(20) NOT NULL DEFAULT 'SCHEDULE',
      rows_fetched INTEGER NOT NULL DEFAULT 0,
      rows_inserted INTEGER NOT NULL DEFAULT 0,
      rows_rejected INTEGER NOT NULL DEFAULT 0,
      error TEXT,
      detail JSONB NOT NULL DEFAULT '{}'::jsonb
    )
  `);
  await db.query('CREATE INDEX IF NOT EXISTS idx_market_sync_runs_started ON market_sync_runs(started_at DESC)');
}

// ---- Writes ---------------------------------------------------------------

async function upsertSupplierPrices(db, rows) {
  let inserted = 0;
  const ids = [];
  for (const row of rows) {
    const result = await db.query(
      `INSERT INTO supplier_daily_prices
         (kobo_submission_id, source_type, supplier_name, supplier_phone, region_zone,
          latitude, longitude, material_code, raw_price_etb, vat_status,
          normalized_price_excl_vat, stock_status, submitted_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12, COALESCE($13, now()))
       ON CONFLICT (kobo_submission_id) DO UPDATE SET
         supplier_name = EXCLUDED.supplier_name,
         supplier_phone = EXCLUDED.supplier_phone,
         region_zone = EXCLUDED.region_zone,
         latitude = EXCLUDED.latitude,
         longitude = EXCLUDED.longitude,
         material_code = EXCLUDED.material_code,
         raw_price_etb = EXCLUDED.raw_price_etb,
         vat_status = EXCLUDED.vat_status,
         normalized_price_excl_vat = EXCLUDED.normalized_price_excl_vat,
         stock_status = EXCLUDED.stock_status,
         submitted_at = EXCLUDED.submitted_at
       RETURNING id`,
      [
        row.koboSubmissionId,
        row.sourceType,
        row.supplierName,
        row.supplierPhone,
        row.regionZone,
        row.latitude,
        row.longitude,
        row.materialCode,
        row.rawPriceEtb,
        row.vatStatus,
        row.normalizedPriceExclVat,
        row.stockStatus,
        row.submittedAt
      ]
    );
    inserted += 1;
    ids.push(result.rows[0].id);
  }
  return { inserted, ids };
}

// ---- Reads ----------------------------------------------------------------

async function priorMedian(db, materialCode, regionZone) {
  const result = await db.query(
    'SELECT median_price FROM v_regional_price_stats WHERE material_code = $1 AND region_zone = $2',
    [materialCode, regionZone]
  );
  return result.rows.length ? toNum(result.rows[0].median_price, null) : null;
}

async function listRegionalStats(db, { materialCode, regionZone, limit = 200 } = {}) {
  const params = [];
  const where = [];
  if (materialCode) {
    params.push(materialCode);
    where.push(`material_code = $${params.length}`);
  }
  if (regionZone) {
    params.push(regionZone);
    where.push(`region_zone = $${params.length}`);
  }
  params.push(Math.min(Math.max(toNum(limit, 200), 1), 1000));
  const result = await db.query(
    `SELECT * FROM v_regional_price_stats
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY material_code, region_zone
     LIMIT $${params.length}`,
    params
  );
  return result.rows.map(row => ({
    ...row,
    materialLabel: materialLabel(row.material_code),
    regionLabel: regionLabel(row.region_zone)
  }));
}

async function listRecentPrices(db, { materialCode, regionZone, limit = 60 } = {}) {
  const params = [];
  const where = [];
  if (materialCode) {
    params.push(materialCode);
    where.push(`material_code = $${params.length}`);
  }
  if (regionZone) {
    params.push(regionZone);
    where.push(`region_zone = $${params.length}`);
  }
  params.push(Math.min(Math.max(toNum(limit, 60), 1), 500));
  const result = await db.query(
    `SELECT id, source_type, supplier_name, supplier_phone, region_zone, material_code,
            raw_price_etb, vat_status, normalized_price_excl_vat, stock_status, submitted_at
       FROM supplier_daily_prices
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY submitted_at DESC, id DESC
     LIMIT $${params.length}`,
    params
  );
  return result.rows.map(row => ({
    ...row,
    materialLabel: materialLabel(row.material_code),
    regionLabel: regionLabel(row.region_zone),
    sourceBadge: row.source_type === 'KOBO' ? 'Verified Supplier' : 'Conmart Index'
  }));
}

// Cash versus credit. The benchmark itself stays the cash median; the ceiling a credit purchase is
// judged against is that median plus the documented tolerance.
function applyPaymentTerms(medianPrice, paymentTerms) {
  const median = toNum(medianPrice, NaN);
  const term = PAYMENT_TERMS[String(paymentTerms || 'CASH').toUpperCase()] || PAYMENT_TERMS.CASH;
  if (!Number.isFinite(median) || median <= 0) {
    return { ok: false, error: 'no market benchmark available for this material and zone', paymentTerms: term.id };
  }
  const factor = 1 + term.tolerancePct / 100;
  return {
    ok: true,
    paymentTerms: term.id,
    paymentTermsLabel: term.label,
    tolerancePct: term.tolerancePct,
    benchmarkPriceEtb: round2(median),
    allowedPriceEtb: round2(median * factor),
    marketPriceForScoring: round2(median * factor)
  };
}

async function benchmarkFor(db, { materialCode, regionZone, paymentTerms }) {
  const code = normalizeMaterialCode(materialCode);
  if (!code) return { ok: false, error: 'material_code is not a known material' };
  const zone = normalizeRegionZone(regionZone);
  if (!zone) return { ok: false, error: 'region_zone is not a known market zone' };

  const result = await db.query(
    'SELECT * FROM v_regional_price_stats WHERE material_code = $1 AND region_zone = $2',
    [code, zone]
  );
  if (result.rows.length === 0) {
    return { ok: false, error: 'no recent quotes for this material in this zone', materialCode: code, regionZone: zone };
  }
  const stats = result.rows[0];
  const terms = applyPaymentTerms(stats.median_price, paymentTerms);
  return {
    ...terms,
    materialCode: code,
    materialLabel: materialLabel(code),
    regionZone: zone,
    regionLabel: regionLabel(zone),
    medianPriceEtb: toNum(stats.median_price, null),
    safeMadEtb: toNum(stats.safe_mad, null),
    koboSamples: toNum(stats.kobo_samples, 0),
    webSamples: toNum(stats.web_samples, 0),
    lastSubmittedAt: stats.last_submitted_at
  };
}

async function lastSync(db) {
  const result = await db.query(
    'SELECT * FROM market_sync_runs ORDER BY started_at DESC, id DESC LIMIT 1'
  );
  return result.rows[0] || null;
}

async function recordSyncStart(db, trigger) {
  const result = await db.query(
    'INSERT INTO market_sync_runs (source, trigger_source, status) VALUES ($1, $2, $3) RETURNING id',
    ['CONMART', trigger === 'MANUAL' ? 'MANUAL' : 'SCHEDULE', 'RUNNING']
  );
  return result.rows[0].id;
}

async function recordSyncFinish(db, runId, { status, rowsFetched, rowsInserted, rowsRejected, error, detail }) {
  await db.query(
    `UPDATE market_sync_runs
        SET finished_at = now(), status = $2, rows_fetched = $3, rows_inserted = $4,
            rows_rejected = $5, error = $6, detail = $7
      WHERE id = $1`,
    [runId, status, rowsFetched || 0, rowsInserted || 0, rowsRejected || 0, error || null, JSON.stringify(detail || {})]
  );
}

module.exports = {
  VAT_RATE,
  ROLLING_WINDOW_DAYS,
  KOBO_WEIGHT,
  MAD_FLOOR_RATIO,
  REGION_ZONES,
  MATERIAL_CODES,
  PAYMENT_TERMS,
  SANITY_UP_PCT,
  SANITY_DOWN_PCT,
  round2,
  normalizeVatStatus,
  normalizeVat,
  normalizeRegionZone,
  normalizeMaterialCode,
  normalizeStockStatus,
  regionLabel,
  materialLabel,
  parseGps,
  flattenSubmission,
  parseKoboSubmission,
  koboSubmissionsFromBody,
  safeEqual,
  mapWarehouseToZone,
  detectMaterial,
  extractPriceEtb,
  sanityGuardrail,
  ensureMarketSchema,
  upsertSupplierPrices,
  priorMedian,
  listRegionalStats,
  listRecentPrices,
  applyPaymentTerms,
  benchmarkFor,
  lastSync,
  recordSyncStart,
  recordSyncFinish,
  PRICE_PATTERN
};
