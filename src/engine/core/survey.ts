/**
 * Survey point CSV import/export.
 *
 * Rules:
 *  - No value is invented. A missing elevation gives `null`; an invalid number is reported.
 *  - Duplicate point numbers and duplicate coordinates are detected and reported; the
 *    duplicate row is skipped and listed in `errors`/`duplicates`.
 *  - A CRS is never assigned here. If a CRS is supplied, coordinates are only VALIDATED
 *    against its usual range (warnings). If no CRS is supplied, no range check is done.
 */
import { coordinateWarnings, describeCrs } from './crs';
import { validateGeometry } from './geometry';
import type { LengthUnit } from './units';
import type { Entity } from './types';

export type SurveyField = 'pointNo' | 'easting' | 'northing' | 'elevation' | 'code' | 'description';

export const SURVEY_FIELDS: SurveyField[] = [
  'pointNo',
  'easting',
  'northing',
  'elevation',
  'code',
  'description',
];

export const SURVEY_FIELD_LABELS: Record<SurveyField, string> = {
  pointNo: 'Point number',
  easting: 'Easting',
  northing: 'Northing',
  elevation: 'Elevation',
  code: 'Code',
  description: 'Description',
};

/** Column index (0-based) for each survey field. Missing entries mean "column absent". */
export type SurveyColumnMapping = Partial<Record<SurveyField, number>>;

export interface SurveyPoint {
  pointNo: string;
  easting: number;
  northing: number;
  elevation: number | null;
  code: string;
  description: string;
}

export interface SurveyDuplicate {
  row: number;
  pointNo: string;
  reason: 'point number' | 'coordinates';
  firstRow: number;
}

export interface SurveyParseResult {
  points: SurveyPoint[];
  mapping: SurveyColumnMapping;
  header: string[] | null;
  errors: string[];
  warnings: string[];
  duplicates: SurveyDuplicate[];
  /** Length unit stated in the column headers (for example "Easting (ft)"), or null when none is stated or units are mixed. */
  units: LengthUnit | null;
}

export interface SurveyParseOptions {
  /** Explicit column mapping. When omitted, the header row is detected and mapped by name. */
  mapping?: SurveyColumnMapping;
  /** Force header presence. Default: detected from the first row. */
  hasHeader?: boolean;
  /** Drawing CRS used only to check whether coordinates look plausible. Never assigned. */
  crs?: string | null;
}

const FIELD_ALIASES: Record<SurveyField, string[]> = {
  pointNo: ['pointno', 'point', 'pt', 'pno', 'ptno', 'pointnumber', 'number', 'no', 'id', 'station', 'stn'],
  easting: ['easting', 'east', 'e', 'x', 'utme'],
  northing: ['northing', 'north', 'n', 'y', 'utmn'],
  elevation: ['elevation', 'elev', 'z', 'rl', 'level', 'height', 'altitude', 'h'],
  code: ['code', 'feature', 'feat', 'layer', 'symbol'],
  description: ['description', 'desc', 'remarks', 'remark', 'note', 'comment'],
};

function normalizeHeader(cell: string): string {
  return cell.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Map header names to survey fields. Returns only fields that were found. */
export function autoDetectSurveyMapping(header: string[]): SurveyColumnMapping {
  const norm = header.map(normalizeHeader);
  const mapping: SurveyColumnMapping = {};
  const used = new Set<number>();
  for (const field of SURVEY_FIELDS) {
    const aliases = FIELD_ALIASES[field];
    let idx = -1;
    for (const alias of aliases) {
      idx = norm.findIndex((h, i) => !used.has(i) && h === alias);
      if (idx >= 0) break;
    }
    if (idx < 0) {
      for (const alias of aliases) {
        idx = norm.findIndex((h, i) => !used.has(i) && h.length > 0 && (h.startsWith(alias) || h.endsWith(alias)));
        if (idx >= 0) break;
      }
    }
    if (idx >= 0) {
      mapping[field] = idx;
      used.add(idx);
    }
  }
  return mapping;
}

const HEADER_UNIT_WORDS: Record<string, LengthUnit> = {
  mm: 'mm',
  millimetre: 'mm',
  millimeter: 'mm',
  millimetres: 'mm',
  millimeters: 'mm',
  cm: 'cm',
  centimetre: 'cm',
  centimeter: 'cm',
  centimetres: 'cm',
  centimeters: 'cm',
  m: 'm',
  metre: 'm',
  meter: 'm',
  metres: 'm',
  meters: 'm',
  km: 'km',
  kilometre: 'km',
  kilometer: 'km',
  kilometres: 'km',
  kilometers: 'km',
  in: 'in',
  inch: 'in',
  inches: 'in',
  ft: 'ft',
  foot: 'ft',
  feet: 'ft',
};

/** Read a unit token from a column header such as "Easting (ft)", "Easting_m" or "ft". */
export function unitFromSurveyHeader(cell: string): LengthUnit | null {
  const text = cell.trim().toLowerCase();
  if (!text) return null;
  const bracket = /[\(\[]\s*([a-z]+)\s*[\)\]]\s*$/.exec(text);
  const suffix = /(?:^|[\s_-])([a-z]+)\s*$/.exec(text);
  for (const token of [bracket?.[1], suffix?.[1]]) {
    if (token && HEADER_UNIT_WORDS[token]) return HEADER_UNIT_WORDS[token];
  }
  return null;
}

/** Detect length units stated in the coordinate column headers (easting, northing, elevation). */
export function detectSurveyHeaderUnits(
  header: string[],
  mapping: SurveyColumnMapping,
): { units: LengthUnit | null; mixed: boolean; labels: string[] } {
  const found = new Set<LengthUnit>();
  const labels: string[] = [];
  for (const field of ['easting', 'northing', 'elevation'] as SurveyField[]) {
    const idx = mapping[field];
    if (idx === undefined) continue;
    const cell = (header[idx] ?? '').trim();
    if (!cell) continue;
    const unit = unitFromSurveyHeader(cell);
    if (unit) {
      found.add(unit);
      labels.push(cell);
    }
  }
  if (found.size === 0) return { units: null, mixed: false, labels };
  if (found.size === 1) return { units: Array.from(found)[0], mixed: false, labels };
  return { units: null, mixed: true, labels };
}

function detectDelimiter(line: string): string {
  const candidates = [',', ';', '\t'];
  let best = ',';
  let bestCount = -1;
  for (const c of candidates) {
    let count = 0;
    let inQuotes = false;
    for (const ch of line) {
      if (ch === '"') inQuotes = !inQuotes;
      else if (!inQuotes && ch === c) count++;
    }
    if (count > bestCount) {
      bestCount = count;
      best = c;
    }
  }
  return best;
}

/** Split CSV text into rows of cells. Handles quoted cells, escaped quotes and CRLF. */
export function parseCsvRows(text: string, delimiter?: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const firstLine = clean.split(/\r?\n/).find((l) => l.trim().length > 0) ?? '';
  const delim = delimiter ?? detectDelimiter(firstLine);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"' && cell.length === 0) {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.some((c) => c.trim().length > 0)) rows.push(row);
      row = [];
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    if (row.some((c) => c.trim().length > 0)) rows.push(row);
  }
  return rows;
}

const DEFAULT_MAPPING: SurveyColumnMapping = {
  pointNo: 0,
  easting: 1,
  northing: 2,
  elevation: 3,
  code: 4,
  description: 5,
};

function cellAt(row: string[], idx: number | undefined): string {
  if (idx === undefined || idx < 0 || idx >= row.length) return '';
  return row[idx].trim();
}

function isNumericCell(cell: string): boolean {
  if (cell.trim() === '') return false;
  const n = Number(cell);
  return Number.isFinite(n);
}

/**
 * Parse survey point CSV text. Column order can be configured with `mapping`; otherwise the
 * header row is detected and mapped by common names, with fallback to Point,Easting,Northing,
 * Elevation,Code,Description.
 */
export function parseSurveyCsv(text: string, options: SurveyParseOptions = {}): SurveyParseResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const duplicates: SurveyDuplicate[] = [];
  const points: SurveyPoint[] = [];

  const crsInfo = options.crs ? describeCrs(options.crs) : null;
  if (options.crs && !crsInfo) {
    warnings.push(`Drawing CRS ${options.crs} is not supported by the CRS engine; coordinates were not range-checked.`);
  }

  const rows = parseCsvRows(text);
  if (rows.length === 0) {
    return { points, mapping: options.mapping ?? {}, header: null, errors: ['The CSV file is empty.'], warnings, duplicates, units: null };
  }

  let header: string[] | null = null;
  let dataRows: { cells: string[]; line: number }[] = [];
  let mapping: SurveyColumnMapping;

  if (options.mapping) {
    mapping = { ...options.mapping };
    const hasHeader =
      options.hasHeader ??
      (() => {
        const e = mapping.easting;
        const n = mapping.northing;
        return !(isNumericCell(cellAt(rows[0], e)) && isNumericCell(cellAt(rows[0], n)));
      })();
    if (hasHeader) header = rows[0].map((c) => c.trim());
    dataRows = rows.slice(hasHeader ? 1 : 0).map((cells, i) => ({ cells, line: i + (hasHeader ? 2 : 1) }));
  } else {
    const first = rows[0];
    const looksLikeHeader = first.some((c) => c.trim() !== '' && !isNumericCell(c));
    if (options.hasHeader === true || (options.hasHeader !== false && looksLikeHeader)) {
      header = first.map((c) => c.trim());
      mapping = autoDetectSurveyMapping(header);
      if (mapping.easting === undefined || mapping.northing === undefined) {
        warnings.push(
          'The CSV header did not contain recognised Easting/Northing column names; the default order (Point, Easting, Northing, Elevation, Code, Description) is used. Map columns explicitly in the import dialog if this is wrong.',
        );
        mapping = { ...DEFAULT_MAPPING };
      } else {
        for (const f of SURVEY_FIELDS) {
          if (mapping[f] === undefined) {
            warnings.push(`No column found for ${SURVEY_FIELD_LABELS[f]}; it is left empty.`);
          }
        }
      }
      dataRows = rows.slice(1).map((cells, i) => ({ cells, line: i + 2 }));
    } else {
      mapping = { ...DEFAULT_MAPPING };
      dataRows = rows.map((cells, i) => ({ cells, line: i + 1 }));
    }
  }

  const missingRequired = (['easting', 'northing'] as SurveyField[]).filter((f) => mapping[f] === undefined);
  if (missingRequired.length) {
    errors.push(
      `The column mapping is missing required field(s): ${missingRequired.map((f) => SURVEY_FIELD_LABELS[f]).join(', ')}. No points were imported.`,
    );
    return { points, mapping, header, errors, warnings, duplicates, units: null };
  }

  // Units are labels only. Report what the headers state; the caller compares it with the drawing units.
  let headerUnits: LengthUnit | null = null;
  if (header) {
    const detected = detectSurveyHeaderUnits(header, mapping);
    if (detected.mixed) {
      warnings.push(
        `The CSV header states mixed units in its coordinate columns (${detected.labels.join(', ')}). Coordinates were not converted; check the column units before using areas and volumes.`,
      );
    } else {
      headerUnits = detected.units;
    }
  }

  const byNo = new Map<string, number>();
  const byCoord = new Map<string, number>();
  const coordTol = crsInfo?.kind === 'geographic' ? 1e-9 : 1e-6;

  for (const { cells, line } of dataRows) {
    const rawE = cellAt(cells, mapping.easting);
    const rawN = cellAt(cells, mapping.northing);
    if (rawE === '' && rawN === '') continue;
    const easting = Number(rawE);
    const northing = Number(rawN);
    if (rawE === '' || !Number.isFinite(easting)) {
      errors.push(`Row ${line}: Easting "${rawE}" is not a number. Row skipped.`);
      continue;
    }
    if (rawN === '' || !Number.isFinite(northing)) {
      errors.push(`Row ${line}: Northing "${rawN}" is not a number. Row skipped.`);
      continue;
    }

    const pointNo = cellAt(cells, mapping.pointNo);
    if (!pointNo) {
      warnings.push(`Row ${line}: point number is empty.`);
    } else {
      const key = pointNo.toUpperCase();
      const firstLine = byNo.get(key);
      if (firstLine !== undefined) {
        duplicates.push({ row: line, pointNo, reason: 'point number', firstRow: firstLine });
        errors.push(`Row ${line}: duplicate point number "${pointNo}" (first on row ${firstLine}). Row skipped.`);
        continue;
      }
    }

    const coordKey = `${Math.round(easting / coordTol)}:${Math.round(northing / coordTol)}`;
    const firstCoordLine = byCoord.get(coordKey);
    if (firstCoordLine !== undefined) {
      duplicates.push({ row: line, pointNo, reason: 'coordinates', firstRow: firstCoordLine });
      errors.push(
        `Row ${line}: coordinates (${easting}, ${northing}) duplicate row ${firstCoordLine}${pointNo ? ` (point "${pointNo}")` : ''}. Row skipped.`,
      );
      continue;
    }

    let elevation: number | null = null;
    const rawZ = cellAt(cells, mapping.elevation);
    if (rawZ !== '') {
      const z = Number(rawZ);
      if (Number.isFinite(z)) {
        elevation = z;
      } else {
        warnings.push(`Row ${line}: elevation "${rawZ}" is not a number; elevation left empty.`);
      }
    }

    const point: SurveyPoint = {
      pointNo,
      easting,
      northing,
      elevation,
      code: cellAt(cells, mapping.code),
      description: cellAt(cells, mapping.description),
    };

    const geom = { kind: 'point' as const, x: easting, y: northing, ...(elevation !== null ? { z: elevation } : {}) };
    const issues = validateGeometry(geom);
    if (issues.length) {
      errors.push(`Row ${line}: ${issues.join(' ')} Row skipped.`);
      continue;
    }

    if (crsInfo) {
      const w = coordinateWarnings({ x: easting, y: northing }, crsInfo.code);
      for (const msg of w) warnings.push(`Row ${line}${pointNo ? ` (point "${pointNo}")` : ''}: ${msg}`);
    }

    points.push(point);
    if (pointNo) byNo.set(pointNo.toUpperCase(), line);
    byCoord.set(coordKey, line);
  }

  if (points.length === 0 && errors.length === 0) {
    warnings.push('The CSV file has no data rows.');
  }

  return { points, mapping, header, errors, warnings, duplicates, units: headerUnits };
}

function csvCell(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

export const SURVEY_CSV_HEADER = ['Point', 'Easting', 'Northing', 'Elevation', 'Code', 'Description'];

/** Format survey points as CSV. Numbers are written at full precision (no rounding). */
export function formatSurveyCsv(points: SurveyPoint[]): string {
  const lines: string[] = [SURVEY_CSV_HEADER.join(',')];
  for (const p of points) {
    lines.push(
      [
        csvCell(p.pointNo),
        String(p.easting),
        String(p.northing),
        p.elevation === null ? '' : String(p.elevation),
        csvCell(p.code),
        csvCell(p.description),
      ].join(','),
    );
  }
  return lines.join('\r\n') + '\r\n';
}

/** Collect survey points from drawing entities (points that carry survey properties). */
export function surveyPointsFromEntities(entities: Iterable<Entity>): SurveyPoint[] {
  const out: SurveyPoint[] = [];
  for (const e of entities) {
    if (e.geometry.kind !== 'point') continue;
    const props = e.properties ?? {};
    const isSurvey = props.survey === true || typeof props.pointNo === 'string';
    if (!isSurvey) continue;
    const g = e.geometry;
    const elevRaw = props.elevation;
    const elevation = typeof elevRaw === 'number' && Number.isFinite(elevRaw) ? elevRaw : g.z ?? null;
    out.push({
      pointNo: typeof props.pointNo === 'string' ? props.pointNo : '',
      easting: g.x,
      northing: g.y,
      elevation,
      code: typeof props.code === 'string' ? props.code : '',
      description: typeof props.description === 'string' ? props.description : '',
    });
  }
  return out;
}

/** Group survey entities by their `group` property (code), in insertion order. */
export function surveyGroups(entities: Iterable<Entity>): { group: string; count: number; ids: string[] }[] {
  const map = new Map<string, string[]>();
  for (const e of entities) {
    if (e.geometry.kind !== 'point') continue;
    const props = e.properties ?? {};
    if (!(props.survey === true || typeof props.pointNo === 'string')) continue;
    const group = typeof props.group === 'string' && props.group ? props.group : 'Unassigned';
    const arr = map.get(group) ?? [];
    arr.push(e.id);
    map.set(group, arr);
  }
  return Array.from(map.entries()).map(([group, ids]) => ({ group, count: ids.length, ids }));
}
