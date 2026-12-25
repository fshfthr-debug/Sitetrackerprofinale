/** Georeferencing commands: GEOREF opens the Control Point Manager; UNGEOREF reverts an applied fit. */
import { GEOREF_METHOD_LABELS } from '../core/georef';
import type { CommandDef } from './types';

export const GEOREF_COMMANDS: CommandDef[] = [
  {
    name: 'GEOREF',
    title: 'Georeference drawing',
    aliases: ['GEOREFERENCE', 'GEOREFERENCING'],
    group: 'gis',
    description:
      'Open the Georeferencing workspace: control points, least-squares fit to a target CRS, residual check, preview, apply.',
    async run(api) {
      const doc = api.doc;
      const crs = doc.state.crs;
      api.log(
        crs
          ? `Georeferencing workspace: drawing "${doc.state.name}" currently has CRS ${crs}${doc.state.georef ? ' (georeferenced)' : ' (CRS label only)'}, units "${doc.state.units}".`
          : `Georeferencing workspace: drawing "${doc.state.name}" has local coordinates (no CRS assigned), units "${doc.state.units}".`,
      );
      api.log(
        'Georeferencing fits control points and sets the drawing CRS to the target CRS. It is not the same as CRS assignment (label only) or reprojection (CRS to CRS). No CRS is chosen for you.',
      );
      if (doc.state.georef) {
        api.log(
          `This drawing is already georeferenced with ${GEOREF_METHOD_LABELS[doc.state.georef.method]} to ${doc.state.georef.targetCrs}. Use UNGEOREF (or the Revert button) before applying a new fit.`,
          'warn',
        );
      }
      api.openGeoref();
    },
  },
  {
    name: 'UNGEOREF',
    title: 'Revert georeferencing',
    aliases: ['REVERTGEOREF'],
    group: 'gis',
    description: 'Un-apply the applied georeferencing with its exact inverse and restore the previous drawing CRS.',
    async run(api) {
      const rec = api.doc.state.georef;
      if (!rec) {
        api.log('This drawing is not georeferenced. Nothing to revert.', 'warn');
        return;
      }
      const outcome = api.doc.revertGeoref();
      if (!outcome.ok) {
        api.log(outcome.error ?? 'Revert failed.', 'error');
        return;
      }
      for (const w of outcome.warnings) api.log(w, 'warn');
      for (const n of outcome.notes) api.log(n);
      api.log(
        `Reverted georeferencing (${GEOREF_METHOD_LABELS[rec.method]}): ${outcome.transformed} object(s) transformed with the inverse; previous CRS ${outcome.to ?? 'none (local)'}.`,
      );
      api.zoomExtents();
    },
  },
];
