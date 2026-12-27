import { describe, it, expect } from 'vitest';
import { computeRiskScore } from '../src/engine/core/riskScore';

describe('computeRiskScore', () => {
  it('returns low score when everything is healthy', () => {
    const r = computeRiskScore({ spi: 1.0, cpi: 1.0, behindCount: 0, delayedCriticalCount: 0 });
    expect(r.score).toBe(0);
    expect(r.level).toBe('Low');
  });
  it('adds risk for low SPI and CPI', () => {
    const r = computeRiskScore({ spi: 0.8, cpi: 0.8, behindCount: 0, delayedCriticalCount: 0 });
    expect(r.score).toBe(40);
    expect(r.level).toBe('Medium');
  });
  it('caps score at 100', () => {
    const r = computeRiskScore({ spi: 0.5, cpi: 0.5, behindCount: 10, delayedCriticalCount: 5, captureTrends: { conflictCount: 10, lowProgressCount: 10, missingDataCount: 10 } });
    expect(r.score).toBe(100);
    expect(r.level).toBe('High');
  });
  it('includes capture trend penalties', () => {
    const r = computeRiskScore({ spi: 1.0, cpi: 1.0, behindCount: 0, delayedCriticalCount: 0, captureTrends: { conflictCount: 2 } });
    expect(r.score).toBe(10);
  });
});