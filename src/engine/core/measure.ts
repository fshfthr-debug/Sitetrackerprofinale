/** Measurement helpers: distance, bearing, polygon area, perimeter. */
import { azimuthDeg, deg, dist, normAngle, type Vec2 } from './vec';

export interface DistanceInfo {
  distance: number;
  dx: number;
  dy: number;
  /** Angle from +X, counter-clockwise, in degrees. */
  angleDeg: number;
  /** Azimuth: clockwise from +Y (north) in degrees. */
  azimuthDeg: number;
  /** Bearing as a survey quadrant string, for example N45°30'00"E. */
  bearing: string;
}

function dms(degValue: number): string {
  const totalSec = Math.round(degValue * 3600);
  const d = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${d}°${String(m).padStart(2, '0')}'${String(s).padStart(2, '0')}"`;
}

export function formatBearing(azimuth: number): string {
  const a = ((azimuth % 360) + 360) % 360;
  if (a <= 90) return `N${dms(a)}E`;
  if (a <= 180) return `S${dms(180 - a)}E`;
  if (a <= 270) return `S${dms(a - 180)}W`;
  return `N${dms(360 - a)}W`;
}

export function measureDistance(a: Vec2, b: Vec2): DistanceInfo {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const az = azimuthDeg(a, b);
  return {
    distance: dist(a, b),
    dx,
    dy,
    angleDeg: deg(normAngle(Math.atan2(dy, dx))),
    azimuthDeg: az,
    bearing: formatBearing(az),
  };
}

export function polygonPerimeter(points: Vec2[]): number {
  let l = 0;
  for (let i = 0; i < points.length; i++) {
    l += dist(points[i], points[(i + 1) % points.length]);
  }
  return l;
}
