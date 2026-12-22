// Client-side preview helpers for earthwork variance forms.
//
// The server is the only place a variance decision is made and stored. These functions exist so
// the link dialog and the measurement form can show the same numbers while the user types and
// require an explanation before submitting. A server refusal (422 explanation_required) always
// wins when the two ever disagree.

export const BASIS_LABELS = {
  cut: 'Cut',
  fill: 'Fill',
  net: 'Net (cut − fill; positive = export)'
};

const columnFor = { cut: 'cutVolumeM3', fill: 'fillVolumeM3', net: 'netVolumeM3' };

const roundTo = (value, digits) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const factor = 10 ** digits;
  return Math.round((n + Number.EPSILON) * factor) / factor;
};

export function round3(value) {
  return roundTo(value, 3);
}

export function round2(value) {
  return roundTo(value, 2);
}

/** Cubic-metre units accepted by the server for a BOQ item link. */
export function isVolumeUnit(unit) {
  const raw = String(unit === undefined || unit === null ? '' : unit).trim().toLowerCase().replace(/\s+/g, '');
  return ['m3', 'm³', 'm^3', 'cu.m', 'cu.m.', 'cum', 'm3.'].includes(raw);
}

export function basisVolumeOf(calculation, basis) {
  const column = columnFor[basis];
  if (!column || !calculation) return null;
  const results = calculation.results || calculation;
  const value = Number(results[column]);
  return Number.isFinite(value) ? value : null;
}

/**
 * Preview of the server variance rule. Returns classification:
 *   insufficient_basis | within_tolerance | over_measurement | under_measurement
 */
export function previewVariance({ calculatedQty, measuredQty, thresholdPct = 5, minVarianceM3 = 0 }) {
  if (calculatedQty === null || calculatedQty === undefined || measuredQty === null || measuredQty === undefined || measuredQty === '') {
    return null;
  }
  const calc = round3(calculatedQty);
  const meas = round3(measuredQty);
  if (!Number.isFinite(calc) || !Number.isFinite(meas)) return null;
  const varianceQty = round3(meas - calc);
  let variancePct;
  if (calc !== 0) variancePct = round2((varianceQty / Math.abs(calc)) * 100);
  else variancePct = meas === 0 ? 0 : null;

  const threshold = Number(thresholdPct);
  const minimum = Number(minVarianceM3);
  const thresholdExceeded = variancePct === null
    ? meas !== 0
    : Math.abs(variancePct) > threshold && Math.abs(varianceQty) > minimum;

  let classification;
  if (variancePct === null) classification = 'insufficient_basis';
  else if (!thresholdExceeded) classification = 'within_tolerance';
  else classification = varianceQty > 0 ? 'over_measurement' : 'under_measurement';

  return {
    calculatedQty: calc,
    measuredQty: meas,
    varianceQty,
    variancePct,
    thresholdPct: threshold,
    minVarianceM3: minimum,
    thresholdExceeded,
    classification
  };
}

/** Null when the explanation is acceptable under the preview rule. */
export function explanationIssue(explanation, minChars = 10) {
  const text = typeof explanation === 'string' ? explanation.trim() : '';
  const minimum = Number.isFinite(Number(minChars)) ? Math.max(0, Number(minChars)) : 10;
  if (!text) return 'The variance exceeds the threshold, so an explanation is required.';
  if (text.length < minimum) return `The explanation must be at least ${minimum} characters.`;
  return null;
}

/** Short label for a link status/classification, used in tables and badges. */
export function classificationLabel(link) {
  if (!link) return '';
  const classification = link.classification || (
    link.status === 'void' ? 'void'
      : link.status === 'pending_measurement' ? 'pending_measurement'
        : link.variancePct === null || link.variancePct === undefined ? 'insufficient_basis'
          : link.thresholdExceeded ? (Number(link.varianceQty) > 0 ? 'over_measurement' : 'under_measurement')
            : 'within_tolerance'
  );
  return {
    over_measurement: 'Over-measurement',
    under_measurement: 'Under-measurement',
    within_tolerance: 'Within tolerance',
    insufficient_basis: 'Insufficient comparison basis',
    pending_measurement: 'Pending measurement',
    void: 'Void'
  }[classification] || classification;
}
