/** Configurable civil design criteria (Phase 7.2). */
import type { Alignment } from './alignment';
import { alignmentLength, entityLength } from './alignment';
import type { VerticalProfile } from './vertical';

export interface CivilDesignCriteria {
  id: string;
  name: string;
  designSpeed: number | null;
  minHorizontalRadius: number | null;
  /** Radius below this value but at or above minHorizontalRadius produces a warning. Null disables the warning band. */
  minHorizontalRadiusWarning: number | null;
  minGradePercent: number | null;
  maxGradePercent: number | null;
  minCrestK: number | null;
  minSagK: number | null;
  minCurveLength: number | null;
  minSpiralLength: number | null;
}

export interface CriteriaCheckResult {
  rule: string;
  status: 'pass' | 'warning' | 'fail';
  expected: string;
  actual: string;
  station?: number;
  entityId?: string;
  explanation: string;
}

export function createCivilDesignCriteria(id: string, name: string, partial: Partial<CivilDesignCriteria> = {}): CivilDesignCriteria {
  return {
    id,
    name,
    designSpeed: partial.designSpeed ?? null,
    minHorizontalRadius: partial.minHorizontalRadius ?? null,
    minHorizontalRadiusWarning: normalizeRadiusWarningThreshold(partial.minHorizontalRadius ?? null, partial.minHorizontalRadiusWarning ?? null),
    minGradePercent: partial.minGradePercent ?? null,
    maxGradePercent: partial.maxGradePercent ?? null,
    minCrestK: partial.minCrestK ?? null,
    minSagK: partial.minSagK ?? null,
    minCurveLength: partial.minCurveLength ?? null,
    minSpiralLength: partial.minSpiralLength ?? null,
  };
}

function normalizeRadiusWarningThreshold(minRadius: number | null, warningThreshold: number | null): number | null {
  if (warningThreshold === null || !Number.isFinite(warningThreshold)) return null;
  if (minRadius === null || !Number.isFinite(minRadius)) return null;
  if (warningThreshold <= minRadius) return null;
  return warningThreshold;
}

export function checkAlignmentCriteria(alignment: Alignment, criteria: CivilDesignCriteria): CriteriaCheckResult[] {
  const out: CriteriaCheckResult[] = [];
  // Cumulative station at the start of each entity.
  let station = alignment.startStation ?? 0;
  for (const e of alignment.entities) {
    const startStation = station;
    if (e.kind === 'circular') {
      const L = entityLength(e);
      if (criteria.minHorizontalRadius !== null) {
        let status: 'pass' | 'warning' | 'fail' = e.radius >= criteria.minHorizontalRadius ? 'pass' : 'fail';
        if (
          status === 'pass' &&
          criteria.minHorizontalRadiusWarning !== null &&
          e.radius < criteria.minHorizontalRadiusWarning
        ) {
          status = 'warning';
        }
        out.push({
          rule: 'Minimum horizontal radius',
          status,
          expected: `>= ${criteria.minHorizontalRadius}`,
          actual: e.radius.toFixed(3),
          station: startStation,
          entityId: e.id,
          explanation:
            status === 'warning'
              ? 'Radius meets the required minimum but is below the configured warning threshold.'
              : 'Configured minimum horizontal radius.',
        });
      }
      if (criteria.minCurveLength !== null) {
        const status = L >= criteria.minCurveLength ? 'pass' : 'fail';
        out.push({ rule: 'Minimum curve length', status, expected: `>= ${criteria.minCurveLength}`, actual: L.toFixed(3), station: startStation, entityId: e.id, explanation: 'Configured minimum curve length.' });
      }
    }
    if (e.kind === 'spiral' && criteria.minSpiralLength !== null) {
      const status = e.length >= criteria.minSpiralLength ? 'pass' : 'fail';
      out.push({ rule: 'Minimum spiral length', status, expected: `>= ${criteria.minSpiralLength}`, actual: e.length.toFixed(3), station: startStation, entityId: e.id, explanation: 'Configured minimum spiral length.' });
    }
    station += entityLength(e);
  }
  return out;
}

export function checkProfileCriteria(profile: VerticalProfile, criteria: CivilDesignCriteria): CriteriaCheckResult[] {
  const out: CriteriaCheckResult[] = [];
  // grades
  for (const g of profile.grades) {
    const gp = g.grade * 100;
    if (criteria.minGradePercent !== null && gp < criteria.minGradePercent) {
      out.push({ rule: 'Minimum grade', status: 'fail', expected: `>= ${criteria.minGradePercent}%`, actual: `${gp.toFixed(3)}%`, station: g.startStation, explanation: 'Configured minimum grade.' });
    }
    if (criteria.maxGradePercent !== null && gp > criteria.maxGradePercent) {
      out.push({ rule: 'Maximum grade', status: 'fail', expected: `<= ${criteria.maxGradePercent}%`, actual: `${gp.toFixed(3)}%`, station: g.startStation, explanation: 'Configured maximum grade.' });
    }
  }
  // curve endpoint grades and K values
  for (const c of profile.curves) {
    for (const [label, grade] of [['incoming', c.incomingGrade], ['outgoing', c.outgoingGrade]] as const) {
      const gp = grade * 100;
      if (criteria.minGradePercent !== null && gp < criteria.minGradePercent) {
        out.push({ rule: 'Minimum grade', status: 'fail', expected: `>= ${criteria.minGradePercent}%`, actual: `${gp.toFixed(3)}%`, station: label === 'incoming' ? c.pvcStation : c.pvtStation, entityId: c.id, explanation: `Configured minimum grade (${label} end of vertical curve).` });
      }
      if (criteria.maxGradePercent !== null && gp > criteria.maxGradePercent) {
        out.push({ rule: 'Maximum grade', status: 'fail', expected: `<= ${criteria.maxGradePercent}%`, actual: `${gp.toFixed(3)}%`, station: label === 'incoming' ? c.pvcStation : c.pvtStation, entityId: c.id, explanation: `Configured maximum grade (${label} end of vertical curve).` });
      }
    }
    const gradeDiffPercent = Math.abs(c.outgoingGrade - c.incomingGrade) * 100;
    const k = gradeDiffPercent > 0 ? c.length / gradeDiffPercent : Infinity;
    if (c.outgoingGrade > c.incomingGrade && criteria.minSagK !== null) {
      const status = k >= criteria.minSagK ? 'pass' : 'fail';
      out.push({ rule: 'Minimum sag K', status, expected: `>= ${criteria.minSagK}`, actual: Number.isFinite(k) ? k.toFixed(3) : 'infinite', station: c.pviStation, entityId: c.id, explanation: 'Configured minimum sag K.' });
    }
    if (c.outgoingGrade < c.incomingGrade && criteria.minCrestK !== null) {
      const status = k >= criteria.minCrestK ? 'pass' : 'fail';
      out.push({ rule: 'Minimum crest K', status, expected: `>= ${criteria.minCrestK}`, actual: Number.isFinite(k) ? k.toFixed(3) : 'infinite', station: c.pviStation, entityId: c.id, explanation: 'Configured minimum crest K.' });
    }
  }
  return out;
}

export function sanitizeCivilDesignCriteria(raw: unknown, warnings: string[]): CivilDesignCriteria | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id) return null;
  if (typeof r.name !== 'string' || !r.name.trim()) return null;
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return createCivilDesignCriteria(r.id, (r.name as string).trim(), {
    designSpeed: num(r.designSpeed),
    minHorizontalRadius: num(r.minHorizontalRadius),
    minHorizontalRadiusWarning: num(r.minHorizontalRadiusWarning),
    minGradePercent: num(r.minGradePercent),
    maxGradePercent: num(r.maxGradePercent),
    minCrestK: num(r.minCrestK),
    minSagK: num(r.minSagK),
    minCurveLength: num(r.minCurveLength),
    minSpiralLength: num(r.minSpiralLength),
  });
}

export function cloneCivilDesignCriteria(c: CivilDesignCriteria): CivilDesignCriteria {
  return { ...c };
}