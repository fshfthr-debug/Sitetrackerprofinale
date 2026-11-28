'use strict';
// The machinery catalog and the three anti-fraud checks. These are pure functions, so the rules
// that decide whether a claim is paid can be tested without a database or a browser.
const test = require('node:test');
const assert = require('node:assert');

const {
  MACHINERY_CATALOG,
  CATEGORY_ORDER,
  THRESHOLDS,
  findMachine,
  evaluateMachineryLog,
  publicCatalog,
  summariseLogs
} = require('../machinery');

const excavator = findMachine('excavator-crawler-20t');
const dumpTruck = findMachine('sinotruk-dump-16m3');
const towerCrane = findMachine('tower-crane-40m');

test('the catalog holds the 18 core machines in four categories', () => {
  assert.equal(MACHINERY_CATALOG.length, 18);
  const categories = [...new Set(MACHINERY_CATALOG.map(machine => machine.category))];
  assert.deepEqual(categories.sort(), [...CATEGORY_ORDER].sort());
  for (const machine of MACHINERY_CATALOG) {
    assert.match(machine.code, /^[a-z0-9-]+$/);
    assert.ok(machine.name.en, machine.code + ' needs an English name');
    assert.ok(machine.name.am, machine.code + ' needs an Amharic name');
    assert.ok(machine.name.om, machine.code + ' needs an Afaan Oromo name');
    assert.ok(machine.hourlyRateEtb > 0, machine.code + ' needs an hourly rate');
    assert.ok(machine.dailyRateEtb > 0, machine.code + ' needs a daily rate');
    assert.ok(machine.fuelLitresPerHour >= 0, machine.code + ' needs a fuel burn figure');
  }
});

test('the catalog keeps its category order in the public shape', () => {
  const catalog = publicCatalog();
  assert.equal(catalog.length, 18);
  const order = catalog.map(machine => machine.category);
  const sorted = [...order].sort((a, b) => order.indexOf(a) - order.indexOf(b));
  assert.deepEqual(order, sorted);
  assert.equal(catalog[0].name.am.length > 0, true);
});

test('a normal day raises no flags and costs rental plus fuel', () => {
  const result = evaluateMachineryLog(
    { hoursWorked: 8, tripsCompleted: 0, fuelLitresIssued: 140, rentalRateEtb: 4800 },
    excavator,
    { dieselPriceEtbPerLitre: 100 }
  );
  assert.deepEqual(result.flags, []);
  assert.equal(result.rentalCostEtb, 38400);
  assert.equal(result.fuelCostEtb, 14000);
  assert.equal(result.totalCostEtb, 52400);
  // 8 h x 18 L/h = 144 L expected; 140 L issued is under it.
  assert.equal(result.expectedFuelLitres, 144);
});

test('engine hour inflation is flagged above one shift without sign-off', () => {
  const plain = evaluateMachineryLog({ hoursWorked: 16, fuelLitresIssued: 0, rentalRateEtb: 4800 }, excavator);
  assert.ok(plain.flags.some(flag => flag.code === 'engine_hour_inflation'));

  const signed = evaluateMachineryLog(
    { hoursWorked: 16, fuelLitresIssued: 0, rentalRateEtb: 4800, doubleShiftSignedOff: true },
    excavator
  );
  assert.ok(!signed.flags.some(flag => flag.code === 'engine_hour_inflation'));
});

test('hours exactly at the shift limit are allowed', () => {
  const result = evaluateMachineryLog({ hoursWorked: THRESHOLDS.maxHoursPerShift, fuelLitresIssued: 0 }, excavator);
  assert.deepEqual(result.flags, []);
});

test('impossible dump-truck trips are flagged, and only for haulage', () => {
  const truck = evaluateMachineryLog({ hoursWorked: 10, tripsCompleted: 26, fuelLitresIssued: 200 }, dumpTruck);
  const flag = truck.flags.find(item => item.code === 'impossible_trips');
  assert.ok(flag, 'a 26-trip day must be flagged');
  assert.equal(flag.detail.maxTripsPerDay, 14);

  const allowed = evaluateMachineryLog({ hoursWorked: 10, tripsCompleted: 14, fuelLitresIssued: 200 }, dumpTruck);
  assert.ok(!allowed.flags.some(item => item.code === 'impossible_trips'));

  // The same trip count on a machine that does not haul is not a haulage finding.
  const loader = findMachine('wheel-loader-3m3');
  const notHaulage = evaluateMachineryLog({ hoursWorked: 8, tripsCompleted: 26, fuelLitresIssued: 100 }, loader);
  assert.ok(!notHaulage.flags.some(item => item.code === 'impossible_trips'));
});

test('diesel siphoning is flagged only beyond the 25% tolerance', () => {
  // 8 h x 18 L/h = 144 L expected; 25% tolerance allows 180 L.
  const withinTolerance = evaluateMachineryLog({ hoursWorked: 8, fuelLitresIssued: 180, rentalRateEtb: 4800 }, excavator);
  assert.ok(!withinTolerance.flags.some(flag => flag.code === 'diesel_siphoning'), '25% over is tolerated');

  const over = evaluateMachineryLog({ hoursWorked: 8, fuelLitresIssued: 210, rentalRateEtb: 4800 }, excavator);
  const flag = over.flags.find(item => item.code === 'diesel_siphoning');
  assert.ok(flag, '210 L against 144 L expected must be flagged');
  assert.equal(flag.detail.expectedLitres, 144);
  assert.equal(flag.detail.excessLitres, 66);
});

test('fuel on a mains-powered machine is always a finding', () => {
  assert.equal(towerCrane.fuelLitresPerHour, 0);
  const result = evaluateMachineryLog({ hoursWorked: 6, fuelLitresIssued: 20, rentalRateEtb: 4200 }, towerCrane);
  const flag = result.flags.find(item => item.code === 'diesel_siphoning');
  assert.ok(flag);
  assert.equal(flag.severity, 'high');
  assert.match(flag.message, /mains power/);
});

test('a rate left blank falls back to the catalog benchmark', () => {
  const result = evaluateMachineryLog({ hoursWorked: 4, fuelLitresIssued: 0 }, excavator);
  assert.equal(result.rentalRateEtb, 4800);
  assert.equal(result.rentalCostEtb, 19200);
});

test('the project summary keeps verified and unverified money apart', () => {
  const summary = summariseLogs([
    { hours_worked: '8', fuel_litres_issued: '140', total_cost_etb: '52400', fuel_cost_etb: '14000', verified: true, fraud_flags: [] },
    { hours_worked: '10', fuel_litres_issued: '300', total_cost_etb: '48000', fuel_cost_etb: '30000', verified: false, fraud_flags: [{ code: 'diesel_siphoning' }] },
    { hours_worked: '6', fuel_litres_issued: '60', total_cost_etb: '20000', fuel_cost_etb: '6000', verified: true, fraud_flags: [{ code: 'engine_hour_inflation' }] }
  ]);
  assert.equal(summary.logs, 3);
  assert.equal(summary.verifiedLogs, 2);
  assert.equal(summary.flaggedLogs, 2);
  assert.equal(summary.verifiedCostEtb, 72400);
  assert.equal(summary.unverifiedCostEtb, 48000);
  assert.equal(summary.committedCostEtb, 120400);
  assert.equal(summary.fuelLitres, 500);
  assert.deepEqual(summary.flagCodes, { diesel_siphoning: 1, engine_hour_inflation: 1 });
});

test('an unknown machine code is not invented', () => {
  assert.equal(findMachine('space-shuttle'), null);
  assert.equal(findMachine(undefined), null);
});
