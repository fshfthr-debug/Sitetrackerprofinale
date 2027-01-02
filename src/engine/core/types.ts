import type { LengthUnit } from './units';
import type { Vec2 } from './vec';

/** Supported geometry kinds in the v1 CAD foundation. */
export type EntityType = 'point' | 'line' | 'polyline' | 'circle' | 'arc' | 'text' | 'hatch' | 'dimension';

export interface PointGeometry {
  kind: 'point';
  x: number;
  y: number;
  /** Optional elevation. Metres for projected/CRS data; drawing unit for local data. */
  z?: number;
}

export interface LineGeometry {
  kind: 'line';
  a: Vec2;
  b: Vec2;
}

export interface PolylineGeometry {
  kind: 'polyline';
  vertices: Vec2[];
  closed: boolean;
}

export interface CircleGeometry {
  kind: 'circle';
  c: Vec2;
  r: number;
}

/**
 * Circular arc. Angles are radians. With ccw=true the arc runs counter-clockwise
 * from `start` to `end`; with ccw=false it runs clockwise.
 */
export interface ArcGeometry {
  kind: 'arc';
  c: Vec2;
  r: number;
  start: number;
  end: number;
  ccw: boolean;
}

export interface TextGeometry {
  kind: 'text';
  at: Vec2;
  text: string;
  height: number;
  rotation: number;
}

export type HatchPattern = 'solid' | 'line' | 'ansi31' | 'cross' | 'grid';
export const HATCH_PATTERNS: HatchPattern[] = ['solid', 'line', 'ansi31', 'cross', 'grid'];

/** Closed polygon boundary with a fill pattern. Spacing is in drawing units. */
export interface HatchGeometry {
  kind: 'hatch';
  /** Boundary polygon in world coordinates (closing point is implied). */
  boundary: Vec2[];
  pattern: HatchPattern;
  /** Pattern rotation in radians, added to the pattern base angle. */
  angle: number;
  /** Distance between pattern lines in drawing units. */
  spacing: number;
}

export type DimensionMode = 'aligned' | 'horizontal' | 'vertical';
export const DIMENSION_MODES: DimensionMode[] = ['aligned', 'horizontal', 'vertical'];

/** Associative linear dimension stored as two measured points and an offset. */
export interface DimensionGeometry {
  kind: 'dimension';
  a: Vec2;
  b: Vec2;
  /** Offset of the dimension line from the measured points; sign picks the side. */
  offset: number;
  mode: DimensionMode;
  /** Text height in drawing units. */
  height: number;
}

export type Geometry =
  | PointGeometry
  | LineGeometry
  | PolylineGeometry
  | CircleGeometry
  | ArcGeometry
  | TextGeometry
  | HatchGeometry
  | DimensionGeometry;

export type RelationshipKind =
  | 'belongs-to'
  | 'derived-from'
  | 'references'
  | 'survey-point'
  | 'bim-element';

export interface Relationship {
  kind: RelationshipKind;
  targetId: string;
  note?: string;
}

export interface SourceInfo {
  file?: string;
  format?: string;
  importedAt?: string;
}

/**
 * Shared engineering entity record. Every CAD entity, and later every GIS feature,
 * survey point, terrain surface and BIM element, carries these fields.
 */
export interface Entity {
  id: string;
  projectId: string | null;
  type: EntityType;
  geometry: Geometry;
  layerId: string;
  /** Coordinate reference system identifier (EPSG code) or null when not set. Never guessed. */
  crs: string | null;
  units: LengthUnit;
  /** Entity colour override (#rrggbb). null means "ByLayer". */
  color: string | null;
  properties: Record<string, unknown>;
  relationships: Relationship[];
  source: SourceInfo | null;
  createdAt: string;
  modifiedAt: string;
  revision: number;
}

export type LineType = 'continuous' | 'dashed' | 'dotted' | 'dashdot';

export interface Layer {
  id: string;
  name: string;
  color: string;
  lineType: LineType;
  /** Line weight in millimetres. */
  lineWeight: number;
  visible: boolean;
  locked: boolean;
  /** 0 = opaque, 1 = fully transparent. */
  transparency: number;
  createdAt: string;
  modifiedAt: string;
}

export type ObjectSnapMode =
  | 'endpoint'
  | 'midpoint'
  | 'center'
  | 'intersection'
  | 'perpendicular'
  | 'tangent'
  | 'nearest'
  | 'quadrant';

export interface DrawingSettings {
  gridVisible: boolean;
  gridSpacing: number;
  /** Decimal places shown for coordinates in the status bar and queries (0–8). */
  coordinatePrecision: number;
  /** Show point number labels next to survey points. */
  showPointLabels: boolean;
  /** Grid snap on/off (F9). */
  snapEnabled: boolean;
  snapSpacing: number;
  orthoEnabled: boolean;
  polarEnabled: boolean;
  polarIncrementDeg: number;
  /** Object snap master switch (F3). */
  osnapEnabled: boolean;
  snapModes: Record<ObjectSnapMode, boolean>;
}

export const DEFAULT_SETTINGS: DrawingSettings = {
  gridVisible: true,
  gridSpacing: 10,
  coordinatePrecision: 3,
  showPointLabels: true,
  snapEnabled: false,
  snapSpacing: 1,
  orthoEnabled: false,
  polarEnabled: false,
  polarIncrementDeg: 15,
  osnapEnabled: true,
  snapModes: {
    endpoint: true,
    midpoint: true,
    center: true,
    intersection: true,
    perpendicular: true,
    tangent: true,
    nearest: true,
    quadrant: true,
  },
};

export const OBJECT_SNAP_MODES: ObjectSnapMode[] = [
  'endpoint',
  'midpoint',
  'center',
  'intersection',
  'perpendicular',
  'tangent',
  'nearest',
  'quadrant',
];

export const LINETYPES: LineType[] = ['continuous', 'dashed', 'dotted', 'dashdot'];

/** CAD colour palette (used by the UI and DXF colour mapping). */
export const CAD_COLORS: { name: string; hex: string; aci: number }[] = [
  { name: 'White', hex: '#e8f6f5', aci: 7 },
  { name: 'Red', hex: '#ff6b6b', aci: 1 },
  { name: 'Yellow', hex: '#ffd166', aci: 2 },
  { name: 'Green', hex: '#5be37d', aci: 3 },
  { name: 'Cyan', hex: '#22d3ee', aci: 4 },
  { name: 'Blue', hex: '#5b9dff', aci: 5 },
  { name: 'Magenta', hex: '#e879f9', aci: 6 },
  { name: 'Orange', hex: '#ff9f43', aci: 30 },
  { name: 'Grey', hex: '#8aa0a0', aci: 8 },
];
