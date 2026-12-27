export type RiskInputs = {
  spi: number | null;
  cpi: number | null;
  behindCount: number;
  delayedCriticalCount: number;
  captureTrends?: {
    conflictCount?: number;
    lowProgressCount?: number;
    missingDataCount?: number;
  };
};

export type RiskResult = { score: number; level: 'Low' | 'Medium' | 'High' };

export function computeRiskScore(input: RiskInputs): RiskResult {
  let score = 0;
  if (input.spi !== null && input.spi < 0.95) score += 20;
  if (input.cpi !== null && input.cpi < 0.95) score += 20;
  score += Math.min(30, input.behindCount * 10);
  if (input.delayedCriticalCount > 0) score += 20;
  const trends = input.captureTrends || {};
  score += Math.min(10, (trends.conflictCount || 0) * 5);
  score += Math.min(10, (trends.lowProgressCount || 0) * 5);
  score += Math.min(10, (trends.missingDataCount || 0) * 5);
  score = Math.min(100, score);
  const level = score >= 60 ? 'High' : score >= 30 ? 'Medium' : 'Low';
  return { score, level };
}