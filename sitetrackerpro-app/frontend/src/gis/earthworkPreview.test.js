import {
  previewVariance,
  explanationIssue,
  basisVolumeOf,
  isVolumeUnit,
  classificationLabel
} from './earthworkPreview';

describe('earthwork variance preview', () => {
  test('classifies over, under, within tolerance and insufficient basis', () => {
    const over = previewVariance({ calculatedQty: 1000, measuredQty: 1200, thresholdPct: 2 });
    expect(over.varianceQty).toBe(200);
    expect(over.variancePct).toBe(20);
    expect(over.thresholdExceeded).toBe(true);
    expect(over.classification).toBe('over_measurement');

    const under = previewVariance({ calculatedQty: 1000, measuredQty: 900, thresholdPct: 2 });
    expect(under.variancePct).toBe(-10);
    expect(under.classification).toBe('under_measurement');

    const within = previewVariance({ calculatedQty: 1000, measuredQty: 1010, thresholdPct: 2 });
    expect(within.thresholdExceeded).toBe(false);
    expect(within.classification).toBe('within_tolerance');

    const noBasis = previewVariance({ calculatedQty: 0, measuredQty: 5, thresholdPct: 2 });
    expect(noBasis.variancePct).toBeNull();
    expect(noBasis.thresholdExceeded).toBe(true);
    expect(noBasis.classification).toBe('insufficient_basis');

    expect(previewVariance({ calculatedQty: 100, measuredQty: '' })).toBeNull();
  });

  test('explanation rule matches the server rule', () => {
    expect(explanationIssue('', 12)).toMatch(/required/);
    expect(explanationIssue('short', 12)).toMatch(/at least 12/);
    expect(explanationIssue('twelve chars', 12)).toBeNull();
  });

  test('basis volume and volume unit helpers', () => {
    const calc = { results: { cutVolumeM3: 1000, fillVolumeM3: 250, netVolumeM3: 750 } };
    expect(basisVolumeOf(calc, 'cut')).toBe(1000);
    expect(basisVolumeOf(calc, 'fill')).toBe(250);
    expect(basisVolumeOf(calc, 'net')).toBe(750);
    expect(basisVolumeOf(calc, 'area')).toBeNull();
    expect(isVolumeUnit('m³')).toBe(true);
    expect(isVolumeUnit('cu.m')).toBe(true);
    expect(isVolumeUnit('m2')).toBe(false);
    expect(classificationLabel({ classification: 'over_measurement' })).toBe('Over-measurement');
  });
});
