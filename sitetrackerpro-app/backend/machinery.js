'use strict';
/**
 * Ethiopian machinery & fleet: the reference catalog and the anti-fraud checks that every
 * machinery log passes through.
 *
 * Two rules shape this module:
 *
 *   1. Rates and fuel burn are reference data, not user data. They live here so a fresh
 *      database gets the same catalog as an existing one, and so a rate correction is a
 *      code change that reconciles cleanly (machine_code is the key, so re-running the
 *      seed updates rows instead of duplicating them).
 *
 *   2. The flags are computed on the server from the numbers that were entered. The browser
 *      shows them, but it never decides them: a fabricated "no flags" in a request cannot
 *      change what is stored, and the same rule applies to an import or a script.
 *
 * The three checks are deliberately physical rather than statistical. A crew can argue about
 * an average; a machine cannot burn 900 litres in an eight-hour shift, and a 16 m³ dump truck
 * cannot complete 26 round trips between Addis Ababa and a site in a working day.
 */

// Diesel in Addis Ababa, 2026. Overridable because the pump price moves more often than this
// code does; it only affects the fuel part of a log's cost, never a fraud decision.
const DIESEL_PRICE_ETB_PER_LITRE = Number(process.env.DIESEL_PRICE_ETB) > 0
  ? Number(process.env.DIESEL_PRICE_ETB)
  : 96;

const THRESHOLDS = {
  // A single shift is 12 hours. More than that is a double shift, which needs a signature.
  maxHoursPerShift: 12,
  // A 16 m³ Sino dump truck on a normal haul cycle cannot exceed 14 trips in a day.
  dumpTruckMaxTripsPerDay: 14,
  // Issued fuel may exceed the burn rate by a quarter before it is treated as siphoning.
  fuelToleranceRatio: 0.25
};

/**
 * The 18 core machines on Ethiopian sites, in four categories.
 *
 * hourlyRateEtb and fuelLitresPerHour are benchmark mid-market rental figures for 2026,
 * dry hire with operator: they are the number a quantity surveyor would check a quote
 * against, not a quote in themselves. Machines that run on mains power carry 0 litres/hour
 * and say so, because a "fuel" line on an electric hoist is itself a fraud signal.
 */
const MACHINERY_CATALOG = [
  // ---------------------------------------------------------------- Earthmoving
  {
    code: 'excavator-crawler-20t',
    category: 'Earthmoving',
    name: { en: 'Crawler Excavator (20 t)', am: 'አቅራቢ ኤክስካቫተር (20 ቶን)', om: 'Ekskaveetara harkisaa (toonii 20)' },
    spec: '20 t class, 0.9 m³ bucket',
    hourlyRateEtb: 4800,
    dailyRateEtb: 38400,
    fuelLitresPerHour: 18,
    notes: 'Backhoe or breaker attachment changes the rate; see the rock breaker line.'
  },
  {
    code: 'rock-breaker-hydraulic',
    category: 'Earthmoving',
    name: { en: 'Hydraulic Rock Breaker', am: 'ሃይድሮሊክ የድንጋይ መሰባበሪያ', om: 'Dhagaa cabseessaa haayidiroolikii' },
    spec: '1,400 kg class, carrier-mounted',
    hourlyRateEtb: 3200,
    dailyRateEtb: 25600,
    fuelLitresPerHour: 14,
    notes: 'Chisel wear is charged separately by most Ethiopian hire firms.'
  },
  {
    code: 'wheel-loader-3m3',
    category: 'Earthmoving',
    name: { en: 'Wheel Loader (3 m³)', am: 'ዊል ሎደር (3 ሜ³)', om: 'Fe\'aa qilleensa (m³ 3)' },
    spec: '3 m³ bucket, 18 t class',
    hourlyRateEtb: 3600,
    dailyRateEtb: 28800,
    fuelLitresPerHour: 16
  },
  {
    code: 'bulldozer-d6-d8',
    category: 'Earthmoving',
    name: { en: 'Bulldozer (D6 / D8)', am: 'ቡልዶዘር (D6 / D8)', om: 'Buldoozerii (D6 / D8)' },
    spec: 'D6 130 hp or D8 260 hp',
    hourlyRateEtb: 5200,
    dailyRateEtb: 41600,
    fuelLitresPerHour: 22,
    notes: 'Rate is for the D6. A D8 is about 7,500 ETB/hour and burns 32 litres/hour.'
  },
  {
    code: 'backhoe-loader',
    category: 'Earthmoving',
    name: { en: 'Backhoe Loader', am: 'ባክሆ ሎደር', om: 'Baakhoo loodarii' },
    spec: 'JCB 3CX class, 1 m³ bucket',
    hourlyRateEtb: 2600,
    dailyRateEtb: 20800,
    fuelLitresPerHour: 10
  },
  {
    code: 'motor-grader-140',
    category: 'Earthmoving',
    name: { en: 'Motor Grader (140 class)', am: 'ሞተር ግሬደር (140)', om: 'Mootorii gireedarii (140)' },
    spec: '12 ft blade, 140 hp class',
    hourlyRateEtb: 5800,
    dailyRateEtb: 46400,
    fuelLitresPerHour: 20
  },
  {
    code: 'soil-roller-12t',
    category: 'Earthmoving',
    name: { en: 'Vibratory Soil Roller (12 t)', am: 'የአፈር መጭመቂያ ሮለር (12 ቶን)', om: 'Roolarii lafa jajjabeessu (toonii 12)' },
    spec: '12 t single drum, vibratory',
    hourlyRateEtb: 3000,
    dailyRateEtb: 24000,
    fuelLitresPerHour: 12
  },
  {
    code: 'dewatering-pump-4in',
    category: 'Earthmoving',
    name: { en: 'Dewatering Pump (4")', am: 'የውሃ ማጠራቀሚያ ፓምፕ (4 ኢንች)', om: 'Paampii bishaan baasu (inchii 4)' },
    spec: '4 inch diesel trash pump',
    hourlyRateEtb: 600,
    dailyRateEtb: 4800,
    fuelLitresPerHour: 3,
    notes: 'Foundations below the water table; run continuously for the shift, not per call-out.'
  },

  // ------------------------------------------------------------------- Hauling
  {
    code: 'sinotruk-dump-16m3',
    category: 'Hauling',
    name: { en: 'Sino Dump Truck (16 m³)', am: 'ሲኖ ዳምፕ ትራክ (16 ሜ³)', om: 'Konkolaataa Siinoo (m³ 16)' },
    spec: 'HOWO 16 m³, 10-wheel',
    hourlyRateEtb: 3400,
    dailyRateEtb: 27200,
    fuelLitresPerHour: 20,
    maxTripsPerDay: THRESHOLDS.dumpTruckMaxTripsPerDay,
    notes: 'Trip tickets are the unit of payment on most sites; the trip count is what is audited.'
  },
  {
    code: 'flatbed-crane-truck-8t',
    category: 'Hauling',
    name: { en: 'Flatbed Crane Truck (8 t)', am: 'ፍላትቤድ ክሬን ትራክ (8 ቶን)', om: 'Konkolaataa kireenii (toonii 8)' },
    spec: '8 t boom, flatbed body',
    hourlyRateEtb: 3800,
    dailyRateEtb: 30400,
    fuelLitresPerHour: 14,
    notes: 'Lifting plan and rigger certificate required above 5 t.'
  },
  {
    code: 'water-bowser-10k',
    category: 'Hauling',
    name: { en: 'Water Bowser (10,000 L)', am: 'የውሃ ቦውሰር (10,000 ሊትር)', om: 'Konkolaataa bishaanii (liitira 10,000)' },
    spec: '10,000 L tank, spray bar',
    hourlyRateEtb: 2200,
    dailyRateEtb: 17600,
    fuelLitresPerHour: 10,
    notes: 'Dust suppression and compaction water. Delivery volume is checked against the tank size.'
  },
  {
    code: 'service-pickup-4x4',
    category: 'Hauling',
    name: { en: 'Service Pickup (4×4)', am: 'የአገልግሎት ፒካፕ (4×4)', om: 'Piikaapii tajaajilaa (4×4)' },
    spec: 'Double cab, 1 t payload',
    hourlyRateEtb: 1200,
    dailyRateEtb: 9600,
    fuelLitresPerHour: 6
  },

  // ---------------------------------------------------------------- Concreting
  {
    code: 'transit-mixer-6m3',
    category: 'Concreting',
    name: { en: 'Concrete Transit Mixer (6 m³)', am: 'ኮንክሪት ሚክሰር (6 ሜ³)', om: 'Miksarii konkiriitii (m³ 6)' },
    spec: '6 m³ drum, 8-wheel',
    hourlyRateEtb: 3200,
    dailyRateEtb: 25600,
    fuelLitresPerHour: 18,
    notes: 'Batching plant to pour; discharge must finish within 90 minutes of batching.'
  },
  {
    code: 'boom-pump-36m',
    category: 'Concreting',
    name: { en: 'Concrete Boom Pump (36 m)', am: 'ኮንክሪት ቡም ፓምፕ (36 ሜ)', om: 'Paampii konkiriitii (m 36)' },
    spec: '36 m placing boom',
    hourlyRateEtb: 6500,
    dailyRateEtb: 52000,
    fuelLitresPerHour: 22
  },
  {
    code: 'site-mixer-350l',
    category: 'Concreting',
    name: { en: 'Site Mixer (350 L)', am: 'የጣቢያ ሚክሰር (350 ሊትር)', om: 'Miksarii (liitira 350)' },
    spec: '350 L diesel drum mixer',
    hourlyRateEtb: 350,
    dailyRateEtb: 2800,
    fuelLitresPerHour: 2.5
  },

  // ------------------------------------------------------------ Lifting & Power
  {
    code: 'tower-crane-40m',
    category: 'Lifting & Power',
    name: { en: 'Tower Crane (40 m jib)', am: 'ታወር ክሬን (40 ሜ ጂብ)', om: 'Kireenii holqaa (jib m 40)' },
    spec: '40 m jib, 8 t max load',
    hourlyRateEtb: 4200,
    dailyRateEtb: 33600,
    fuelLitresPerHour: 0,
    notes: 'Mains electric. Fuel issued against a tower crane is not a fuel cost, it is a finding.'
  },
  {
    code: 'material-hoist-2t',
    category: 'Lifting & Power',
    name: { en: 'Material Hoist (2 t)', am: 'የቁሳቁስ ማንሻ (2 ቶን)', om: 'Olkaasaa meeshaa (toonii 2)' },
    spec: '2 t rack-and-pinion hoist',
    hourlyRateEtb: 900,
    dailyRateEtb: 7200,
    fuelLitresPerHour: 0,
    notes: 'Mains electric; monthly inspection certificate required.'
  },
  {
    code: 'generator-50-250kva',
    category: 'Lifting & Power',
    name: { en: 'Diesel Generator (50–250 kVA)', am: 'ዲዝል ጄኔሬተር (50–250 kVA)', om: 'Jeneereetara diizelii (kVA 50–250)' },
    spec: '50–250 kVA standby set',
    hourlyRateEtb: 1600,
    dailyRateEtb: 12800,
    fuelLitresPerHour: 12,
    notes: 'Rate is for a 100 kVA set; a 250 kVA set is about 2,800 ETB/hour and 26 litres/hour.'
  }
];

const CATEGORY_ORDER = ['Earthmoving', 'Hauling', 'Concreting', 'Lifting & Power'];

const round2 = value => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const toNumber = (value, fallback = 0) => {
  const parsed = typeof value === 'number' ? value : parseFloat(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

function findMachine(code) {
  const wanted = String(code || '').trim().toLowerCase();
  return MACHINERY_CATALOG.find(machine => machine.code === wanted) || null;
}

/**
 * The three anti-fraud checks, plus the day's cost.
 *
 * Every flag carries the numbers that produced it, so a supervisor can see why a log was
 * stopped rather than being told "suspicious". Flags are stored with the log, which means the
 * finding at the time of entry is preserved even if the threshold is later changed.
 */
function evaluateMachineryLog(input, machine, options = {}) {
  const dieselPrice = toNumber(options.dieselPriceEtbPerLitre, DIESEL_PRICE_ETB_PER_LITRE);
  const hours = Math.max(0, toNumber(input.hoursWorked));
  const trips = Math.max(0, Math.round(toNumber(input.tripsCompleted)));
  const fuel = Math.max(0, toNumber(input.fuelLitresIssued));
  const rate = input.rentalRateEtb == null || input.rentalRateEtb === ''
    ? toNumber(machine && machine.hourlyRateEtb)
    : Math.max(0, toNumber(input.rentalRateEtb));

  const fuelPerHour = machine ? toNumber(machine.fuelLitresPerHour) : 0;
  const maxTrips = machine && machine.maxTripsPerDay ? toNumber(machine.maxTripsPerDay) : null;

  const flags = [];

  // (a) Engine hour inflation. A machine cannot work 17 hours in a 12-hour shift unless a
  // second crew was signed for; unaccounted hours are the most common machinery overclaim.
  const signedOff = Boolean(input.doubleShiftSignedOff);
  if (hours > THRESHOLDS.maxHoursPerShift && !signedOff) {
    flags.push({
      code: 'engine_hour_inflation',
      severity: 'high',
      title: 'Hours exceed one shift',
      message: `${hours} hours logged against a ${THRESHOLDS.maxHoursPerShift}-hour shift, with no double-shift sign-off.`,
      detail: { hoursWorked: hours, maxHoursPerShift: THRESHOLDS.maxHoursPerShift, doubleShiftSignedOff: signedOff }
    });
  }

  // (b) Impossible dump-truck trips. Trip tickets are paid per trip, so a fabricated cycle
  // count is the direct route to money on a haulage contract.
  if (maxTrips != null && trips > maxTrips) {
    flags.push({
      code: 'impossible_trips',
      severity: 'high',
      title: 'Trip count beyond a working day',
      message: `${trips} trips logged; a cycle this long cannot be completed more than ${maxTrips} times in a day.`,
      detail: { tripsCompleted: trips, maxTripsPerDay: maxTrips }
    });
  }

  // (c) Diesel siphoning. Compare what was issued with what the machine could physically burn
  // in the hours it claims to have run. Machines with no fuel burn (mains electric) are
  // flagged for any fuel at all, which is the same finding in its clearest form.
  const expectedFuel = round2(hours * fuelPerHour);
  const allowedFuel = round2(expectedFuel * (1 + THRESHOLDS.fuelToleranceRatio));
  if (fuel > allowedFuel && hours >= 0) {
    const excess = round2(fuel - expectedFuel);
    flags.push({
      code: 'diesel_siphoning',
      severity: fuelPerHour === 0 ? 'high' : 'medium',
      title: fuelPerHour === 0 ? 'Fuel issued to a mains-powered machine' : 'Fuel exceeds the burn rate',
      message: fuelPerHour === 0
        ? `${fuel} litres issued to a machine that runs on mains power.`
        : `${fuel} litres issued against an expected ${expectedFuel} litres for ${hours} hours at ${fuelPerHour} L/h (${Math.round((fuel / Math.max(expectedFuel, 0.01) - 1) * 100)}% over, tolerance ${Math.round(THRESHOLDS.fuelToleranceRatio * 100)}%).`,
      detail: {
        fuelLitresIssued: fuel,
        expectedLitres: expectedFuel,
        allowedLitres: allowedFuel,
        excessLitres: excess,
        fuelLitresPerHour: fuelPerHour,
        toleranceRatio: THRESHOLDS.fuelToleranceRatio
      }
    });
  }

  const rentalCost = round2(rate * hours);
  const fuelCost = round2(fuel * dieselPrice);

  return {
    flags,
    hoursWorked: round2(hours),
    tripsCompleted: trips,
    fuelLitresIssued: round2(fuel),
    rentalRateEtb: round2(rate),
    rentalCostEtb: rentalCost,
    fuelCostEtb: fuelCost,
    expectedFuelLitres: expectedFuel,
    totalCostEtb: round2(rentalCost + fuelCost),
    dieselPriceEtbPerLitre: dieselPrice
  };
}

/** The catalog as the API returns it: bilingual names, stable order, rates as numbers. */
function publicCatalog() {
  return MACHINERY_CATALOG.map(machine => ({
    code: machine.code,
    category: machine.category,
    name: { en: machine.name.en, am: machine.name.am || null, om: machine.name.om || null },
    spec: machine.spec || '',
    unit: 'hour',
    hourlyRateEtb: machine.hourlyRateEtb,
    dailyRateEtb: machine.dailyRateEtb,
    fuelLitresPerHour: machine.fuelLitresPerHour,
    maxTripsPerDay: machine.maxTripsPerDay || null,
    notes: machine.notes || ''
  })).sort((a, b) => CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category));
}

/**
 * Create the machinery tables and reconcile the catalog. Called from ensureSchema() at boot,
 * so an existing database gains the feature without a migration runner, and re-running it
 * updates a changed rate rather than inserting a second copy of the machine.
 */
async function ensureMachinerySchema(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS machinery_catalog (
      id SERIAL PRIMARY KEY,
      machine_code VARCHAR(60) UNIQUE NOT NULL,
      category VARCHAR(60) NOT NULL,
      name_en VARCHAR(160) NOT NULL,
      name_am VARCHAR(160),
      name_om VARCHAR(160),
      spec VARCHAR(200),
      unit VARCHAR(20) NOT NULL DEFAULT 'hour',
      hourly_rate_etb DECIMAL(12,2),
      daily_rate_etb DECIMAL(12,2),
      fuel_litres_per_hour DECIMAL(8,2) NOT NULL DEFAULT 0,
      max_trips_per_day INTEGER,
      notes TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS project_machinery_logs (
      id SERIAL PRIMARY KEY,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      machine_code VARCHAR(60) NOT NULL,
      plate_or_serial VARCHAR(80),
      operator_name VARCHAR(160),
      work_date DATE NOT NULL,
      hours_worked DECIMAL(6,2) NOT NULL DEFAULT 0,
      trips_completed INTEGER NOT NULL DEFAULT 0,
      fuel_litres_issued DECIMAL(10,2) NOT NULL DEFAULT 0,
      rental_rate_etb DECIMAL(12,2) NOT NULL DEFAULT 0,
      total_cost_etb DECIMAL(14,2) NOT NULL DEFAULT 0,
      fuel_cost_etb DECIMAL(14,2) NOT NULL DEFAULT 0,
      double_shift_signed_off BOOLEAN NOT NULL DEFAULT FALSE,
      meter_photo_url TEXT,
      gps_lat DECIMAL(10,7),
      gps_lon DECIMAL(10,7),
      fraud_flags JSONB NOT NULL DEFAULT '[]'::jsonb,
      verified BOOLEAN NOT NULL DEFAULT FALSE,
      verified_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      verified_at TIMESTAMP,
      logged_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await pool.query('CREATE INDEX IF NOT EXISTS idx_machinery_logs_project_date ON project_machinery_logs(project_id, work_date DESC)');
  await pool.query('CREATE INDEX IF NOT EXISTS idx_machinery_logs_flagged ON project_machinery_logs(project_id) WHERE jsonb_array_length(fraud_flags) > 0');

  // Older deployments of this feature predate the verified/sign-off columns.
  await pool.query('ALTER TABLE IF EXISTS project_machinery_logs ADD COLUMN IF NOT EXISTS double_shift_signed_off BOOLEAN NOT NULL DEFAULT FALSE');
  await pool.query('ALTER TABLE IF EXISTS project_machinery_logs ADD COLUMN IF NOT EXISTS fuel_cost_etb DECIMAL(14,2) DEFAULT 0');
  await pool.query('ALTER TABLE IF EXISTS project_machinery_logs ADD COLUMN IF NOT EXISTS verified BOOLEAN NOT NULL DEFAULT FALSE');
  await pool.query('ALTER TABLE IF EXISTS project_machinery_logs ADD COLUMN IF NOT EXISTS verified_by INTEGER REFERENCES users(id) ON DELETE SET NULL');
  await pool.query('ALTER TABLE IF EXISTS project_machinery_logs ADD COLUMN IF NOT EXISTS verified_at TIMESTAMP');

  for (const machine of MACHINERY_CATALOG) {
    await pool.query(
      `INSERT INTO machinery_catalog
         (machine_code, category, name_en, name_am, name_om, spec, unit, hourly_rate_etb,
          daily_rate_etb, fuel_litres_per_hour, max_trips_per_day, notes)
       VALUES ($1,$2,$3,$4,$5,$6,'hour',$7,$8,$9,$10,$11)
       ON CONFLICT (machine_code) DO UPDATE SET
         category = EXCLUDED.category,
         name_en = EXCLUDED.name_en,
         name_am = EXCLUDED.name_am,
         name_om = EXCLUDED.name_om,
         spec = EXCLUDED.spec,
         hourly_rate_etb = EXCLUDED.hourly_rate_etb,
         daily_rate_etb = EXCLUDED.daily_rate_etb,
         fuel_litres_per_hour = EXCLUDED.fuel_litres_per_hour,
         max_trips_per_day = EXCLUDED.max_trips_per_day,
         notes = EXCLUDED.notes`,
      [
        machine.code,
        machine.category,
        machine.name.en,
        machine.name.am,
        machine.name.om,
        machine.spec || '',
        machine.hourlyRateEtb,
        machine.dailyRateEtb,
        machine.fuelLitresPerHour,
        machine.maxTripsPerDay || null,
        machine.notes || null
      ]
    );
  }
}

/** Totals a project's machinery logs, split by what has been verified and what has not. */
function summariseLogs(rows) {
  const summary = {
    logs: rows.length,
    verifiedLogs: 0,
    flaggedLogs: 0,
    hoursWorked: 0,
    fuelLitres: 0,
    verifiedCostEtb: 0,
    unverifiedCostEtb: 0,
    verifiedFuelCostEtb: 0,
    flagCodes: {}
  };

  for (const row of rows) {
    const cost = toNumber(row.total_cost_etb);
    const fuel = toNumber(row.fuel_litres_issued);
    const flags = Array.isArray(row.fraud_flags) ? row.fraud_flags : [];
    summary.hoursWorked += toNumber(row.hours_worked);
    summary.fuelLitres += fuel;
    if (row.verified) {
      summary.verifiedLogs += 1;
      summary.verifiedCostEtb += cost;
      summary.verifiedFuelCostEtb += toNumber(row.fuel_cost_etb);
    } else {
      summary.unverifiedCostEtb += cost;
    }
    if (flags.length) {
      summary.flaggedLogs += 1;
      for (const flag of flags) {
        const code = flag && flag.code ? flag.code : 'unknown';
        summary.flagCodes[code] = (summary.flagCodes[code] || 0) + 1;
      }
    }
  }

  summary.hoursWorked = round2(summary.hoursWorked);
  summary.fuelLitres = round2(summary.fuelLitres);
  summary.verifiedCostEtb = round2(summary.verifiedCostEtb);
  summary.unverifiedCostEtb = round2(summary.unverifiedCostEtb);
  summary.verifiedFuelCostEtb = round2(summary.verifiedFuelCostEtb);
  summary.committedCostEtb = round2(summary.verifiedCostEtb + summary.unverifiedCostEtb);
  return summary;
}

module.exports = {
  MACHINERY_CATALOG,
  CATEGORY_ORDER,
  THRESHOLDS,
  DIESEL_PRICE_ETB_PER_LITRE,
  findMachine,
  evaluateMachineryLog,
  publicCatalog,
  ensureMachinerySchema,
  summariseLogs,
  round2
};
