/** Parser for typed coordinate input: x,y  @dx,dy  dist<angle  @dist<angle  #x,y */
import type { Vec2 } from '../core/vec';

const NUM = '[+-]?(?:\\d+\\.?\\d*|\\.\\d+)';
const POLAR_RE = new RegExp(`^(${NUM})\\s*<\\s*(${NUM})$`);
const XY_RE = new RegExp(`^(${NUM})\\s*[,;]\\s*(${NUM})$`);

export function parsePointInput(text: string, base: Vec2 | null): Vec2 | null {
  let s = text.trim();
  if (!s) return null;
  let relative = false;
  if (s.startsWith('@')) {
    relative = true;
    s = s.slice(1).trim();
  } else if (s.startsWith('#')) {
    s = s.slice(1).trim();
  }
  if (relative && !base) return null;
  const origin: Vec2 = relative && base ? base : { x: 0, y: 0 };

  const polarMatch = POLAR_RE.exec(s);
  if (polarMatch) {
    const d = Number.parseFloat(polarMatch[1]);
    const a = (Number.parseFloat(polarMatch[2]) * Math.PI) / 180;
    if (!Number.isFinite(d) || !Number.isFinite(a)) return null;
    return { x: origin.x + d * Math.cos(a), y: origin.y + d * Math.sin(a) };
  }
  const xyMatch = XY_RE.exec(s);
  if (xyMatch) {
    const x = Number.parseFloat(xyMatch[1]);
    const y = Number.parseFloat(xyMatch[2]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return { x: origin.x + x, y: origin.y + y };
  }
  return null;
}

export function isPlainNumber(text: string): boolean {
  return new RegExp(`^${NUM}$`).test(text.trim());
}
