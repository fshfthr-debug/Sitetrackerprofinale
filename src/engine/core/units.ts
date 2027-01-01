/** Length units and conversions. Drawing coordinates are stored in the drawing unit. */

export type LengthUnit = 'mm' | 'cm' | 'm' | 'km' | 'in' | 'ft';

export const LENGTH_UNITS: LengthUnit[] = ['mm', 'cm', 'm', 'km', 'in', 'ft'];

export const TO_METERS: Record<LengthUnit, number> = {
  mm: 0.001,
  cm: 0.01,
  m: 1,
  km: 1000,
  in: 0.0254,
  ft: 0.3048,
};

export const AREA_UNIT: Record<LengthUnit, string> = {
  mm: 'mm²',
  cm: 'cm²',
  m: 'm²',
  km: 'km²',
  in: 'in²',
  ft: 'ft²',
};

/** Cubic unit label for a length unit (volume = length³). */
export const VOLUME_UNIT: Record<LengthUnit, string> = {
  mm: 'mm³',
  cm: 'cm³',
  m: 'm³',
  km: 'km³',
  in: 'in³',
  ft: 'ft³',
};

export function toMeters(value: number, unit: LengthUnit): number {
  return value * TO_METERS[unit];
}

export function fromMeters(meters: number, unit: LengthUnit): number {
  return meters / TO_METERS[unit];
}

export function convertLength(value: number, from: LengthUnit, to: LengthUnit): number {
  return fromMeters(toMeters(value, from), to);
}

export function convertArea(value: number, from: LengthUnit, to: LengthUnit): number {
  const k = TO_METERS[from] / TO_METERS[to];
  return value * k * k;
}

export function isLengthUnit(v: unknown): v is LengthUnit {
  return typeof v === 'string' && (LENGTH_UNITS as string[]).includes(v);
}

/** Format a number with at most `digits` decimals and no trailing zeros. */
export function formatNumber(v: number, digits = 3): string {
  if (!Number.isFinite(v)) return '—';
  const s = v.toFixed(digits);
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
}

export function formatLength(value: number, unit: LengthUnit, digits = 3): string {
  return `${formatNumber(value, digits)} ${unit}`;
}

export function formatArea(value: number, unit: LengthUnit, digits = 3): string {
  return `${formatNumber(value, digits)} ${AREA_UNIT[unit]}`;
}
