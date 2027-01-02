/** Command registry with name and alias lookup. */
import { DRAW_COMMANDS } from './draw';
import { ANNOTATION_COMMANDS } from './annotations';
import { MODIFY_COMMANDS } from './modify';
import { QUERY_COMMANDS } from './query';
import { GIS_COMMANDS } from './gis';
import { PHASE5_COMMANDS } from './phase5';
import { GEOREF_COMMANDS } from './georef';
import { TERRAIN_COMMANDS } from './terrain';
import { CIVIL_COMMANDS } from './civil';
import { VIEW_COMMANDS } from './view';
import type { CommandDef } from './types';

export const COMMANDS: CommandDef[] = [
  ...DRAW_COMMANDS,
  ...ANNOTATION_COMMANDS,
  ...MODIFY_COMMANDS,
  ...QUERY_COMMANDS,
  ...GIS_COMMANDS,
  ...PHASE5_COMMANDS,
  ...GEOREF_COMMANDS,
  ...TERRAIN_COMMANDS,
  ...CIVIL_COMMANDS,
  ...VIEW_COMMANDS,
];

const registry = new Map<string, CommandDef>();
for (const c of COMMANDS) {
  registry.set(c.name.toUpperCase(), c);
  for (const a of c.aliases) registry.set(a.toUpperCase(), c);
}

export function findCommand(name: string): CommandDef | undefined {
  return registry.get(name.trim().toUpperCase());
}

export function helpText(): string[] {
  const lines: string[] = [];
  for (const group of ['draw', 'modify', 'query', 'view', 'survey', 'gis', 'terrain', 'civil'] as const) {
    const items = COMMANDS.filter((c) => c.group === group).map((c) => c.name);
    lines.push(`${group.toUpperCase()}: ${items.join(', ')}`);
  }
  lines.push('Input: x,y  @dx,dy  @dist<angle  #x,y. Pick points with the mouse or type them.');
  return lines;
}
