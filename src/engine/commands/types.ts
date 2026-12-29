/** Command framework types. Commands run against a CommandApi and never touch the DOM. */
import type { DrawingDocument } from '../core/document';
import type { Entity } from '../core/types';
import type { Vec2 } from '../core/vec';
import type { ContourOptions } from '../core/contours';
import type { EarthworkOptions, EarthworkResult } from '../core/earthwork';
import type { CrossSectionResult, ProfileResult } from '../core/profile';
import type { TerrainSurface } from '../core/terrain';
import type { Alignment } from '../core/alignment';
import type { VerticalProfile } from '../core/vertical';
import type { CivilDesignCriteria } from '../core/criteria';
import type { RoadAssembly } from '../core/assembly';
import type { Corridor } from '../core/corridor';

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
  openTerrain(): void;
  openCivil(): void;
  openProgress(): void;
  alignments(): Alignment[];
  profiles(): VerticalProfile[];
  surfaces(): TerrainSurface[];
  criteria(): CivilDesignCriteria[];
  assemblies(): RoadAssembly[];
  corridors(): Corridor[];
  createAlignmentFromPoints(name: string, points: Vec2[]): { ok: boolean; alignment?: Alignment; error?: string };
  createVerticalProfileForAlignment(name: string, alignmentId: string): { ok: boolean; profile?: VerticalProfile; error?: string };
  insertCircularCurve(alignmentId: string, junctionIndex: number, radius: number): { ok: boolean; alignment?: Alignment; error?: string };
  insertSpiralAtJunction(alignmentId: string, junctionIndex: number): { ok: boolean; alignment?: Alignment; error?: string };
  addGradeToProfile(profileId: string, startStation: number, startElevation: number, endStation: number, gradePercent: number): { ok: boolean; profile?: VerticalProfile; error?: string };
  addVerticalCurveToProfile(profileId: string, pviStation: number, pviElevation: number, incomingGradePercent: number, outgoingGradePercent: number, length: number): { ok: boolean; profile?: VerticalProfile; error?: string };
  extractExistingProfile(alignmentId: string, surfaceId: string, interval: number, name?: string): { ok: boolean; profile?: VerticalProfile; error?: string };
  createCriteria(name: string, partial?: Partial<CivilDesignCriteria>): { ok: boolean; criteria?: CivilDesignCriteria; error?: string };
  createAssembly(name: string, partial?: Partial<RoadAssembly>): { ok: boolean; assembly?: RoadAssembly; error?: string };
  createCorridor(name: string, partial?: Partial<Corridor>): { ok: boolean; corridor?: Corridor; error?: string };
  deleteAssembly(id: string): boolean;
  generateCorridor(id: string): { ok: boolean; corridor?: Corridor; error?: string };
  deleteCorridor(id: string): boolean;
  checkAlignmentCriteria(alignmentId: string, criteriaId?: string): { ok: boolean; results: any[]; error?: string };
  checkProfileCriteria(profileId: string, criteriaId?: string): { ok: boolean; results: any[]; error?: string };
  deleteAlignment(id: string): boolean;
  deleteProfile(id: string): boolean;
  createSurfaceFromSurveyPoints(name: string, options?: { autoBoundary?: boolean; crs?: string | null }): { ok: boolean; surface?: TerrainSurface; error?: string };
  rebuildSurface(id: string): { ok: boolean; surface?: TerrainSurface; error?: string };
  deleteSurface(id: string): boolean;
  generateSurfaceContours(id: string, options: ContourOptions): { ok: boolean; surface?: TerrainSurface; error?: string; lines?: number; maxElevationError?: number };
  computeEarthworkSurfaces(existingId: string, proposedId: string, options?: EarthworkOptions): { ok: boolean; error?: string; result?: EarthworkResult };
  sampleSurfaceProfile(id: string, alignment: Vec2[], interval?: number): ProfileResult;
  sampleSurfaceSections(id: string, alignment: Vec2[], stations: number[], offsets: number[]): CrossSectionResult;
  querySurfaceElevation(x: number, y: number, surfaceId?: string): { surfaceId: string; name: string; z: number | null }[];
}

export interface CommandDef {
  name: string;
  title: string;
  aliases: string[];
  group: 'draw' | 'modify' | 'query' | 'view' | 'survey' | 'gis' | 'terrain' | 'civil';
  description: string;
  /** UNDO/REDO manage history themselves and must not run inside a transaction. */
  managesHistory?: boolean;
  run(api: CommandApi): Promise<void>;
}
