/** Phase 5 commands: survey point groups, GIS coordinate queries, drawing origin. */
import { describeCrs, tryDescribeCrs } from '../core/crs';
import { queryGisLayer } from '../core/gis';
import { surveyGroups } from '../core/survey';
import { parsePointInput } from './input';
import type { CommandDef } from './types';

export const PHASE5_COMMANDS: CommandDef[] = [
  {
    name: 'POINTS',
    title: 'Survey point groups',
    aliases: ['PTS', 'PTGROUP'],
    group: 'survey',
    description: 'List survey point groups (by code) and select the points of one group.',
    async run(api) {
      if (!api.doc.state.crs) {
        api.log('Note: the drawing has no CRS. Survey points are shown in their stored coordinates.', 'warn');
      }
      const groups = surveyGroups(api.doc.entityList());
      if (!groups.length) {
        api.log('No survey points in this drawing. Use File > Import survey CSV to add points.');
        return;
      }
      api.log(`Survey point groups (${groups.length}): ${groups.map((g) => `${g.group} (${g.count})`).join(', ')}.`);
      const answer = await api.promptString('Enter a group code to select its points, or press Enter to finish:');
      const want = answer.trim().toLowerCase();
      if (!want) return;
      const g = groups.find((x) => x.group.toLowerCase() === want);
      if (!g) {
        api.log(`Group "${answer.trim()}" not found. Available: ${groups.map((x) => x.group).join(', ')}.`, 'error');
        return;
      }
      api.setSelection(g.ids);
      api.zoomExtents();
      api.log(`Selected ${g.ids.length} point(s) in group "${g.group}".`);
    },
  },
  {
    name: 'GISQUERY',
    title: 'Query GIS layers at a point',
    aliases: ['GISINFO', 'GI'],
    group: 'gis',
    description: 'Report GIS features at or near a picked point. Works only when both CRSs are supported.',
    async run(api) {
      const doc = api.doc;
      const layers = doc.orderedGisLayers().filter((l) => l.visible);
      if (!layers.length) {
        api.log('No visible GIS layers. Use File > Import GeoJSON to add one.');
        return;
      }
      const crs = doc.state.crs;
      const info = tryDescribeCrs(crs);
      const p = await api.promptPoint(
        `Specify query point${info ? ` (coordinates in ${info.code}, ${info.kind === 'utm' ? 'easting northing' : 'longitude latitude'})` : ' (local drawing coordinates)'}:`,
        { allowEnter: true },
      );
      if (p.kind !== 'point') return;
      let total = 0;
      for (const layer of layers) {
        const res = queryGisLayer(layer, crs, p.point);
        if (!res.ok) {
          api.log(`GIS layer "${layer.name}": query not possible — ${res.reason}. Assign compatible CRSs explicitly.`, 'warn');
          continue;
        }
        if (!res.hits.length) continue;
        total += res.hits.length;
        for (const hit of res.hits.slice(0, 20)) {
          const props = Object.entries(hit.feature.properties)
            .map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
            .join(', ');
          api.log(
            `GIS layer "${layer.name}" (${layer.crs}): feature ${hit.feature.id} [${hit.feature.geometry.type}${hit.inside ? ', inside polygon' : ''}]${props ? ` — ${props}` : ''}`,
          );
        }
        if (res.hits.length > 20) api.log(`... ${res.hits.length - 20} more feature(s) in "${layer.name}" not shown.`);
      }
      if (total === 0) {
        api.log(
          crs
            ? `No GIS features found at that point. Query CRS: ${describeCrs(crs).code}; tolerance = 1e-6° (geographic) or 0.05 m (projected).`
            : 'No GIS features found. The drawing has no CRS; no CRS was guessed for the query.',
        );
      }
    },
  },
  {
    name: 'ORIGIN',
    title: 'Drawing origin',
    aliases: ['DRAWINGORIGIN'],
    group: 'query',
    description: 'Show or set the drawing origin metadata. Coordinates are not shifted.',
    async run(api) {
      const o = api.doc.state.origin;
      api.log(`Drawing origin metadata: X = ${o.x}, Y = ${o.y}. Coordinates are in the drawing CRS; the origin does not shift them.`);
      const answer = await api.promptString('Enter new origin x,y (in drawing coordinates), or press Enter to keep:');
      const raw = answer.trim();
      if (!raw) return;
      const pt = parsePointInput(raw, null);
      if (!pt) {
        api.log('Invalid origin. Use x,y.', 'error');
        return;
      }
      api.doc.setOrigin(pt);
      api.log(`Drawing origin metadata set to (${pt.x}, ${pt.y}). Coordinates were not changed; the action is in the undo history.`);
    },
  },
];
