'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { buildFindings, VAT_RATE, WHT_RATE } = require('../tax-audit');

const row = (overrides = {}) => ({
  id: 1,
  fraud_score: 82,
  recommendation: 'BLOCK_PAYMENT',
  created_at: new Date('2026-11-17T09:00:00Z'),
  details: JSON.stringify({
    priceVariance: 0.417142857,
    excessClaimed: 365000,
    invoice: {
      supplier: 'Selam Building Materials Supply',
      material: 'Dangote OPC 42.5R Cement',
      quantity: 500,
      unit: 'Quintal',
      unitPrice: 2480,
      benchmarkPrice: 1750
    }
  }),
  ...overrides
});

test('a held invoice keeps its VAT and withholding out of the released figure', () => {
  const [finding] = buildFindings([row()]);

  assert.equal(finding.decision, 'HELD');
  assert.equal(finding.invoicedValue, 1240000);
  assert.equal(finding.benchmarkValue, 875000);
  assert.equal(finding.variancePct, 41.71);
  assert.equal(finding.exposure, 365000);
  assert.equal(finding.vat, 186000);
  assert.equal(finding.wht, 24800);
  assert.equal(finding.hasInvoice, true);
});

test('a released invoice at the benchmark carries no exposure', () => {
  const [finding] = buildFindings([
    row({
      id: 2,
      fraud_score: 8.5,
      recommendation: 'APPROVE',
      details: JSON.stringify({
        priceVariance: -0.034,
        excessClaimed: 0,
        invoice: {
          supplier: 'Kality Steel & Cement Trading PLC',
          material: 'Dangote OPC 42.5R Cement',
          quantity: 600,
          unit: 'Quintal',
          unitPrice: 1760,
          benchmarkPrice: 1750
        }
      })
    })
  ]);

  assert.equal(finding.decision, 'RELEASED');
  assert.equal(finding.invoicedValue, 1056000);
  assert.equal(finding.exposure, 0);
  assert.equal(finding.vat, 158400);
  assert.equal(finding.wht, 21120);
});

test('a check without invoice detail derives no tax line', () => {
  const [finding] = buildFindings([
    row({ id: 3, recommendation: 'APPROVE', details: JSON.stringify({ priceVariance: 0.1 }) })
  ]);

  assert.equal(finding.hasInvoice, false);
  assert.equal(finding.vat, null);
  assert.equal(finding.wht, null);
  assert.equal(finding.invoicedValue, null);
  assert.match(finding.note, /no invoice detail/i);
});

test('unreadable detail does not throw and is reported as missing', () => {
  const [finding] = buildFindings([row({ details: 'not json' })]);
  assert.equal(finding.hasInvoice, false);
  assert.equal(finding.exposure, 0);
});

test('the published rates are the ones the screen states', () => {
  assert.equal(VAT_RATE, 0.15);
  assert.equal(WHT_RATE, 0.02);
});
