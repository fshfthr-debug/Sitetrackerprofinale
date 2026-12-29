/** Markup pins: numbered review comments and photos placed on drawing points. */
import { newId, nowIso } from './ids';

export const MARKUP_STATUSES = ['open', 'in-progress', 'resolved'] as const;
export type MarkupStatus = (typeof MARKUP_STATUSES)[number];

export const MARKUP_STATUS_LABELS: Record<MarkupStatus, string> = {
  open: 'Open',
  'in-progress': 'In progress',
  resolved: 'Resolved',
};

export const MAX_MARKUP_PHOTO_BYTES = 3 * 1024 * 1024;
const MAX_TITLE_LENGTH = 120;
const MAX_COMMENT_LENGTH = 4000;

export interface MarkupPhoto {
  /** Original file name. */
  name: string;
  /** Image data URL (data:image/...;base64,...). Kept inside the drawing file. */
  dataUrl: string;
}

export interface MarkupPin {
  id: string;
  /** Stable pin number shown on the drawing. */
  number: number;
  x: number;
  y: number;
  title: string;
  comment: string;
  status: MarkupStatus;
  photo: MarkupPhoto | null;
  createdAt: string;
  updatedAt: string;
}

export interface MarkupPinInput {
  x: number;
  y: number;
  title?: string;
  comment?: string;
  status?: MarkupStatus;
  photo?: MarkupPhoto | null;
}

export type MarkupPinPatch = Partial<Pick<MarkupPin, 'title' | 'comment' | 'status' | 'photo'>>;

export function isMarkupStatus(value: unknown): value is MarkupStatus {
  return typeof value === 'string' && (MARKUP_STATUSES as readonly string[]).includes(value);
}

export function cleanMarkupTitle(title: string | undefined, number: number): string {
  return (title ?? '').trim().slice(0, MAX_TITLE_LENGTH) || `Pin ${number}`;
}

export function cleanMarkupComment(comment: string | undefined): string {
  return (comment ?? '').slice(0, MAX_COMMENT_LENGTH);
}

export function sanitizeMarkupPhoto(raw: unknown): MarkupPhoto | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<MarkupPhoto>;
  if (typeof r.dataUrl !== 'string' || !/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(r.dataUrl)) return null;
  if (r.dataUrl.length > MAX_MARKUP_PHOTO_BYTES) return null;
  if (typeof r.name !== 'string' || !r.name.trim()) return null;
  return { name: r.name.trim().slice(0, 255), dataUrl: r.dataUrl };
}

/** Validate raw pins from a drawing file. Invalid entries are skipped and numbers are kept unique. */
export function sanitizeMarkups(raw: unknown): MarkupPin[] {
  if (!Array.isArray(raw)) return [];
  const out: MarkupPin[] = [];
  const ids = new Set<string>();
  const numbers = new Set<number>();
  let nextNumber = 1;
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Partial<MarkupPin>;
    if (typeof r.x !== 'number' || !Number.isFinite(r.x) || typeof r.y !== 'number' || !Number.isFinite(r.y)) continue;
    const id = typeof r.id === 'string' && r.id && !ids.has(r.id) ? r.id : newId('markup');
    ids.add(id);
    let number = typeof r.number === 'number' && Number.isInteger(r.number) && r.number > 0 && !numbers.has(r.number)
      ? r.number
      : nextNumber;
    while (numbers.has(number)) number++;
    numbers.add(number);
    nextNumber = Math.max(nextNumber, number + 1);
    const createdAt = typeof r.createdAt === 'string' ? r.createdAt : nowIso();
    out.push({
      id,
      number,
      x: r.x,
      y: r.y,
      title: cleanMarkupTitle(typeof r.title === 'string' ? r.title : undefined, number),
      comment: cleanMarkupComment(typeof r.comment === 'string' ? r.comment : undefined),
      status: isMarkupStatus(r.status) ? r.status : 'open',
      photo: sanitizeMarkupPhoto(r.photo),
      createdAt,
      updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : createdAt,
    });
  }
  return out;
}

export function markupStatusCounts(pins: MarkupPin[]): Record<MarkupStatus, number> {
  const counts: Record<MarkupStatus, number> = { open: 0, 'in-progress': 0, resolved: 0 };
  for (const p of pins) counts[p.status]++;
  return counts;
}

export function formatMarkupCoord(value: number): string {
  return String(Number(value.toPrecision(10)));
}

/** Plain-text markup review report, ordered by pin number. */
export function markupReviewReport(pins: MarkupPin[], drawingName: string): string[] {
  const sorted = [...pins].sort((a, b) => a.number - b.number);
  const counts = markupStatusCounts(sorted);
  const lines = [
    'SiteTrackerPro markup review report',
    `Drawing: ${drawingName || 'Untitled drawing'}`,
    `Generated: ${nowIso()}`,
    `Pins: ${sorted.length} (open: ${counts.open}, in progress: ${counts['in-progress']}, resolved: ${counts.resolved})`,
    '',
  ];
  if (!sorted.length) {
    lines.push('No markup pins in this drawing.');
    return lines;
  }
  for (const pin of sorted) {
    lines.push(
      `[${pin.number}] ${MARKUP_STATUS_LABELS[pin.status]} - ${pin.title}`,
      `  Position: ${formatMarkupCoord(pin.x)}, ${formatMarkupCoord(pin.y)}`,
      `  Comment: ${pin.comment ? pin.comment.replace(/\r?\n/g, ' / ') : '(none)'}`,
      `  Photo: ${pin.photo ? pin.photo.name : '(none)'}`,
      `  Updated: ${pin.updatedAt}`,
      '',
    );
  }
  return lines;
}
