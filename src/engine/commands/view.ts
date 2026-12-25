/** View and history commands: ZOOM, PAN, UNDO, REDO. */
import type { CommandDef } from './types';

export const VIEW_COMMANDS: CommandDef[] = [
  {
    name: 'ZOOM',
    title: 'Zoom',
    aliases: ['Z'],
    group: 'view',
    description: 'Zoom by a scale factor or to the drawing extents (E).',
    async run(api) {
      const answer = await api.promptString('Specify scale factor or [Extents]:', { default: '' });
      const t = answer.trim().toLowerCase();
      if (t === '' || t === 'e' || t === 'extents') {
        api.zoomExtents();
        api.log('Zoomed to extents.');
        return;
      }
      const f = Number.parseFloat(t);
      if (Number.isFinite(f) && f > 0) {
        api.zoomBy(f);
        api.log(`Zoomed by factor ${f}.`);
      } else {
        api.log('Invalid zoom option. Use a positive number or E for extents.', 'warn');
      }
    },
  },
  {
    name: 'PAN',
    title: 'Pan',
    aliases: ['P'],
    group: 'view',
    description: 'Pan the view by dragging (Esc to exit). The middle mouse button always pans.',
    async run(api) {
      api.enablePanMode();
      api.log('PAN: drag with the left mouse button. Press Esc to exit.');
    },
  },
  {
    name: 'UNDO',
    title: 'Undo',
    aliases: ['U'],
    group: 'view',
    description: 'Undo the last change.',
    managesHistory: true,
    async run(api) {
      const label = api.doc.undoLabel;
      if (api.doc.undo()) api.log(`Undo${label ? `: ${label}` : ''}.`);
      else api.log('Nothing to undo.', 'warn');
    },
  },
  {
    name: 'REDO',
    title: 'Redo',
    aliases: ['RE'],
    group: 'view',
    description: 'Redo the last undone change.',
    managesHistory: true,
    async run(api) {
      const label = api.doc.redoLabel;
      if (api.doc.redo()) api.log(`Redo${label ? `: ${label}` : ''}.`);
      else api.log('Nothing to redo.', 'warn');
    },
  },
];
