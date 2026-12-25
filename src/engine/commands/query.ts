/** Query commands: DISTANCE, AREA, MEASURE, ID. CRS-aware when a CRS is assigned. */
import { geometryArea, geometryLength, polygonArea } from '../core/geometry';
import { geodesicAreaSqMeters, geodesicDistanceMeters, initialBearingDeg, tryDescribeCrs } from '../core/crs';
import { cursorReadout } from '../core/coords';
import { measureDistance, polygonPerimeter } from '../core/measure';
import { formatArea, formatLength, formatNumber } from '../core/units';
import type { DrawingDocument } from '../core/document';
import type { Vec2 } from '../core/vec';
import type { CommandDef } from './types';

/**
 * State clearly which coordinate frame a measurement refers to: local drawing coordinates,
 * projected grid coordinates, or a geodetic/geographic frame. Georeferenced projected values
 * are grid values, not ground values.
 */
function frameNote(doc: DrawingDocument): string {
  const crs = doc.state.crs;
  const georef = doc.state.georef !== null;
  if (!crs) return 'Frame: LOCAL drawing coordinates (no CRS assigned).';
  const info = tryDescribeCrs(crs);
  if (!info) return `Frame: stored coordinates with unsupported CRS label ${crs} (local treatment).`;
  if (info.kind === 'geographic') {
    return `Frame: geographic ${info.code} (degrees${georef ? ', georeferenced' : ', CRS assigned'}).`;
  }
  return `Frame: projected ${info.code} grid values, NOT ground values (${georef ? 'georeferenced' : 'CRS assigned or reprojected'}).`;
}

export const QUERY_COMMANDS: CommandDef[] = [
  {
    name: 'DISTANCE',
    title: 'Distance',
    aliases: ['DI', 'DIST'],
    group: 'query',
    description: 'Measure the distance and angle between two points.',
    async run(api) {
      const units = api.doc.state.units;
      const p1 = await api.promptPoint('Specify first point:', { allowEnter: true });
      if (p1.kind !== 'point') return;
      const p2 = await api.promptPoint('Specify second point:', {
        base: p1.point,
        rubber: { kind: 'line', from: p1.point },
        allowEnter: true,
      });
      if (p2.kind !== 'point') return;
      const info = tryDescribeCrs(api.doc.state.crs);
      if (info?.kind === 'geographic') {
        const d = geodesicDistanceMeters(p1.point, p2.point);
        const bearing = initialBearingDeg(p1.point, p2.point);
        api.log(
          `Geodesic distance = ${formatNumber(d, 2)} m (haversine, WGS 84 mean radius), initial bearing = ${formatNumber(bearing, 4)}°, ΔLon = ${formatNumber(p2.point.x - p1.point.x, 8)}°, ΔLat = ${formatNumber(p2.point.y - p1.point.y, 8)}°. Method: geodesic on a sphere; CRS ${info.code}, coordinates treated as longitude/latitude in degrees. ${frameNote(api.doc)}`,
        );
        return;
      }
      const measure = measureDistance(p1.point, p2.point);
      api.log(
        `Distance = ${formatLength(measure.distance, units)}, ΔX = ${formatLength(measure.dx, units)}, ΔY = ${formatLength(measure.dy, units)}, angle = ${formatNumber(measure.angleDeg, 4)}°, azimuth = ${formatNumber(measure.azimuthDeg, 4)}°, bearing = ${measure.bearing}.${info ? ` Method: planar on ${info.code} coordinates (easting/northing, metres).` : ' Method: planar on local drawing coordinates.'} ${frameNote(api.doc)}`,
      );
    },
  },
  {
    name: 'AREA',
    title: 'Area',
    aliases: ['AA'],
    group: 'query',
    description: 'Measure the area and perimeter of a polygon picked by points.',
    async run(api) {
      const units = api.doc.state.units;
      const pts: Vec2[] = [];
      while (true) {
        const p = await api.promptPoint(
          pts.length === 0
            ? 'Specify first corner point:'
            : 'Specify next corner point (Enter to finish):',
          {
            base: pts.length ? pts[pts.length - 1] : null,
            rubber: pts.length === 0 ? null : { kind: 'polyline', points: pts.slice() },
            allowEnter: true,
          },
        );
        if (p.kind !== 'point') break;
        pts.push(p.point);
      }
      if (pts.length < 3) {
        api.log('AREA needs at least three points.', 'warn');
        return;
      }
      const info = tryDescribeCrs(api.doc.state.crs);
      if (info?.kind === 'geographic') {
        const area = geodesicAreaSqMeters(pts);
        api.log(
          `Geodesic area = ${formatNumber(area, 1)} m² (${formatNumber(area / 10000, 3)} ha) on a sphere of mean radius 6,371,008.8 m; CRS ${info.code}. Method: spherical excess; coordinates treated as longitude/latitude in degrees. ${frameNote(api.doc)}`,
        );
        return;
      }
      const area = polygonArea(pts);
      const perimeter = polygonPerimeter(pts);
      api.log(
        `Area = ${formatArea(area, units)}, perimeter = ${formatLength(perimeter, units)} (shoelace method on ${pts.length} points).${info ? ` Method: planar on ${info.code} coordinates (easting/northing, metres).` : ' Method: planar on local drawing coordinates.'} ${frameNote(api.doc)}`,
      );
    },
  },
  {
    name: 'MEASURE',
    title: 'Measure object',
    aliases: ['ME', 'MEASUREGEOM'],
    group: 'query',
    description: 'Report the length and area of a selected object.',
    async run(api) {
      const units = api.doc.state.units;
      const pick = await api.promptEntity('Select object to measure:');
      if (pick.kind !== 'entity') return;
      const g = pick.entity.geometry;
      const layer = api.doc.getLayer(pick.entity.layerId);
      const length = geometryLength(g);
      const area = geometryArea(g);
      const info = tryDescribeCrs(api.doc.state.crs);
      const parts = [`Type = ${g.kind}`];
      if (info?.kind === 'geographic') {
        if (length > 0) parts.push(`length = ${formatNumber(length, 6)}°`);
        if (area > 0) parts.push(`area = ${formatNumber(area, 10)} deg²`);
        if (g.kind === 'circle' || g.kind === 'arc') parts.push(`radius = ${formatNumber(g.r, 6)}°`);
        if (g.kind === 'text') parts.push(`text = "${g.text}", height = ${formatNumber(g.height, 6)}°`);
        if (g.kind === 'polyline') parts.push(`${g.vertices.length} vertices, ${g.closed ? 'closed' : 'open'}`);
        if (length === 0 && area === 0) parts.push('no measurable length or area');
        parts.push(`layer = ${layer?.name ?? '(missing)'}`);
        api.log(`MEASURE (geographic CRS ${info.code}): ${parts.join(', ')}.`, 'warn');
        api.log(
          'Lengths are angular values in degrees, not metres. Reproject the drawing to a UTM zone for metric lengths and areas.',
          'warn',
        );
        return;
      }
      if (length > 0) parts.push(`length = ${formatLength(length, units)}`);
      if (area > 0) parts.push(`area = ${formatArea(area, units)}`);
      if (g.kind === 'circle' || g.kind === 'arc') parts.push(`radius = ${formatLength(g.r, units)}`);
      if (g.kind === 'text') parts.push(`text = "${g.text}", height = ${formatLength(g.height, units)}`);
      if (g.kind === 'polyline') parts.push(`${g.vertices.length} vertices, ${g.closed ? 'closed' : 'open'}`);
      if (length === 0 && area === 0) parts.push('no measurable length or area');
      parts.push(`layer = ${layer?.name ?? '(missing)'}`);
      api.log(`MEASURE: ${parts.join(', ')}. ${frameNote(api.doc)}`);
    },
  },
  {
    name: 'ID',
    title: 'Point coordinates',
    aliases: ['IDPOINT'],
    group: 'query',
    description: 'Report the coordinates of a picked point (easting/northing or latitude/longitude when a CRS is assigned).',
    async run(api) {
      const units = api.doc.state.units;
      const p = await api.promptPoint('Specify point:', { allowEnter: true });
      if (p.kind !== 'point') return;
      const crs = api.doc.state.crs;
      const info = tryDescribeCrs(crs);
      if (info) {
        const readout = cursorReadout(p.point, crs);
        api.log(`ID: ${readout.primary}${readout.secondary ? ` — ${readout.secondary}` : ''} (${info.code}). ${frameNote(api.doc)}`);
        return;
      }
      api.log(
        `X = ${formatNumber(p.point.x, 4)} ${units}, Y = ${formatNumber(p.point.y, 4)} ${units}.${crs ? ` CRS ${crs} is not supported by the CRS engine; coordinates are shown as stored.` : ' No CRS is assigned.'} ${frameNote(api.doc)}`,
      );
    },
  },
];
