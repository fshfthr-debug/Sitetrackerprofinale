/** GIS commands: CRS (show / assign / reproject) and LATLONG (latitude/longitude read-out). */
import { describeCrs, normalizeCrsCode } from '../core/crs';
import { cursorReadout } from '../core/coords';
import type { CommandApi, CommandDef } from './types';

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function listSupported(api: CommandApi): void {
  api.log('Supported CRSs: EPSG:4326 (WGS 84 latitude/longitude, degrees); WGS 84 UTM zones EPSG:32601–32660 (north, metres) and EPSG:32701–32760 (south, metres).');
  api.log('Ethiopia: EPSG:32636 (UTM 36N, central meridian 33°E), EPSG:32637 (UTM 37N, central meridian 39°E), EPSG:32638 (UTM 38N, central meridian 45°E). Use CRS or File > Drawing CRS to assign or reproject.');
}

export const GIS_COMMANDS: CommandDef[] = [
  {
    name: 'CRS',
    title: 'Coordinate reference system',
    aliases: ['SETCRS', 'REPROJECT'],
    group: 'query',
    description: 'Show the drawing CRS, assign a CRS to a drawing without one, or reproject coordinates to another CRS.',
    async run(api) {
      const current = api.doc.state.crs;
      if (!current) {
        api.log('This drawing has no CRS. No CRS is assigned automatically.');
        const answer = await api.promptString(
          'Enter an EPSG code to assign (for example EPSG:32637), or press Enter to list supported CRSs:',
        );
        const raw = answer.trim();
        if (!raw) {
          listSupported(api);
          return;
        }
        try {
          const info = describeCrs(normalizeCrsCode(raw));
          api.doc.setCrs(info.code);
          api.log(`CRS ${info.code} (${info.name}) assigned explicitly. Coordinates were not changed; no transformation was applied.`);
        } catch (err) {
          api.log(errorText(err), 'error');
        }
        return;
      }

      const currentInfo = describeCrs(current);
      api.log(
        `Current CRS: ${currentInfo.code} — ${currentInfo.name}${currentInfo.kind === 'utm' ? ` (zone ${currentInfo.zone}${currentInfo.hemisphere}, central meridian ${currentInfo.centralMeridian}°E)` : ' (x = longitude, y = latitude in degrees)'}.`,
      );
      const answer = await api.promptString(
        'Enter the target EPSG code to reproject (coordinates will change), or press Enter to cancel:',
      );
      const raw = answer.trim();
      if (!raw) {
        api.log('CRS unchanged.');
        return;
      }
      let target;
      try {
        target = describeCrs(normalizeCrsCode(raw));
      } catch (err) {
        api.log(errorText(err), 'error');
        return;
      }
      if (target.code === current) {
        api.log(`Source and destination CRS are the same (${current}). Nothing to transform.`);
        return;
      }
      const confirm = await api.promptString(
        `Warning: source CRS ${current} differs from destination CRS ${target.code}. Every coordinate will be transformed (${currentInfo.name} -> ${target.name}). Type REPROJECT to continue, or press Enter to cancel:`,
      );
      if (confirm.trim().toUpperCase() !== 'REPROJECT') {
        api.log('Reprojection cancelled. Nothing was changed.', 'warn');
        return;
      }
      const outcome = api.doc.reproject(target.code);
      if (!outcome.ok) {
        api.log(outcome.error ?? 'Reprojection failed.', 'error');
        return;
      }
      for (const w of outcome.warnings) api.log(w, 'warn');
      for (const n of outcome.notes) api.log(n);
      if (outcome.changed) {
        api.log(`Reprojected ${outcome.transformed} object(s) from ${current} to ${target.code}.`);
        api.zoomExtents();
      }
    },
  },
  {
    name: 'LATLONG',
    title: 'Latitude / longitude of a point',
    aliases: ['LL', 'GEO'],
    group: 'query',
    description: 'Report latitude/longitude and easting/northing of a picked point. Needs an explicit drawing CRS.',
    async run(api) {
      const crs = api.doc.state.crs;
      if (!crs) {
        api.log(
          'Drawing has no CRS, so latitude/longitude cannot be reported. Assign a CRS first (CRS command or File > Drawing CRS). No CRS is guessed.',
          'error',
        );
        return;
      }
      let info;
      try {
        info = describeCrs(crs);
      } catch (err) {
        api.log(errorText(err), 'error');
        return;
      }
      const p = await api.promptPoint(
        `Specify point (coordinates in ${info.code}, ${info.kind === 'utm' ? 'easting northing' : 'longitude latitude'}):`,
        { allowEnter: true },
      );
      if (p.kind !== 'point') return;
      const readout = cursorReadout(p.point, crs);
      api.log(`LATLONG (${info.code}): ${readout.primary}${readout.secondary ? ` — ${readout.secondary}` : ''}`);
    },
  },
];
