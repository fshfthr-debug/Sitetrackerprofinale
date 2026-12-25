/** Command framework types. Commands run against a CommandApi and never touch the DOM. */
import type { DrawingDocument } from '../core/document';
import type { Entity } from '../core/types';
import type { Vec2 } from '../core/vec';

export interface RubberSpec {
  kind: 'line' | 'polyline' | 'circle' | 'rect' | 'arc3';
  from?: Vec2;
  points?: Vec2[];
  center?: Vec2;
  p1?: Vec2;
  p2?: Vec2;
}

export interface PointPromptOptions {
  /** Base point for rubber band, relative input and ortho/polar tracking. */
  base?: Vec2 | null;
  rubber?: RubberSpec | null;
  keywords?: string[];
  allowEnter?: boolean;
  /** When true, a plain number typed at a point prompt returns { kind: 'number' }. */
  acceptNumber?: boolean;
}

export type PointPromptResult =
  | { kind: 'point'; point: Vec2 }
  | { kind: 'keyword'; keyword: string }
  | { kind: 'number'; value: number }
  | { kind: 'enter' };

export interface NumberPromptOptions {
  default?: number;
  keywords?: string[];
  min?: number;
  max?: number;
}

export type NumberPromptResult =
  | { kind: 'number'; value: number }
  | { kind: 'keyword'; keyword: string }
  | { kind: 'enter' };

export interface StringPromptOptions {
  default?: string;
}

export interface EntityPromptOptions {
  filter?: (e: Entity) => boolean;
}

export type EntityPromptResult =
  | { kind: 'entity'; entity: Entity; point: Vec2 }
  | { kind: 'enter' };

export type LogLevel = 'info' | 'warn' | 'error';

export class CommandCancelled extends Error {
  constructor() {
    super('Command cancelled');
    this.name = 'CommandCancelled';
  }
}

export interface CommandApi {
  readonly doc: DrawingDocument;
  log(message: string, level?: LogLevel): void;
  promptPoint(message: string, opts?: PointPromptOptions): Promise<PointPromptResult>;
  promptNumber(message: string, opts?: NumberPromptOptions): Promise<NumberPromptResult>;
  promptString(message: string, opts?: StringPromptOptions): Promise<string>;
  promptEntity(message: string, opts?: EntityPromptOptions): Promise<EntityPromptResult>;
  promptSelection(message: string, filter?: (e: Entity) => boolean): Promise<Entity[]>;
  zoomExtents(): void;
  zoomBy(factor: number): void;
  setSelection(ids: string[]): void;
  enablePanMode(): void;
  getLastFilletRadius(): number;
  setLastFilletRadius(v: number): void;
  getLastChamfer(): number;
  setLastChamfer(v: number): void;
  openGeoref(): void;
}

export interface CommandDef {
  name: string;
  title: string;
  aliases: string[];
  group: 'draw' | 'modify' | 'query' | 'view' | 'survey' | 'gis';
  description: string;
  /** UNDO/REDO manage history themselves and must not run inside a transaction. */
  managesHistory?: boolean;
  run(api: CommandApi): Promise<void>;
}
