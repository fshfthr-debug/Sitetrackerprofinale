/**
 * DEM / GeoTIFF support (Phase 6, Step 4).
 *
 * Uses the established `geotiff` library (MIT) for parsing and writing GeoTIFF files in the
 * browser and in Node tests. Supported rasters: single band elevation, north-up orientation
 * (ModelPixelScale + ModelTiepoint, or an unrotated ModelTransformation). Rotated rasters are
 * rejected with a clear error rather than silently mis-sampled.
 *
 * Pixel coordinates: column 0..width-1 left→right, row 0..height-1 top→bottom.
 * RasterType area (GTRasterTypeGeoKey = 1, default): the tie point is the outer corner of
 * pixel (0,0), so the pixel centre is at origin + (col + 0.5, row + 0.5) × resolution.
 * RasterType point (GTRasterTypeGeoKey = 2): the tie point is the centre of pixel (0,0).
 * Resolution Y is positive and increases downward in world coordinates (north-up raster).
 * NoData pixels are excluded from samples; sampling never extrapolates outside the raster.
 */
import { fromArrayBuffer } from 'geotiff';

export interface DemBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface DemData {
  name: string;
  width: number;
  height: number;
  /** Elevation values, row-major (index = row * width + col). */
  values: Float64Array;
  nodata: number | null;
  /** CRS as "EPSG:xxxx" when identified, else null. */
  crs: string | null;
  crsCode: number | null;
  crsName: string | null;
  /** World coordinates of the outer raster corner (minX, maxY). */
  originX: number;
  originY: number;
  /** Positive pixel size in world units (X to the east, Y downward/south). */
  resolutionX: number;
  resolutionY: number;
  rasterType: 'area' | 'point';
  bounds: DemBounds;
  validPixels: number;
  minZ: number | null;
  maxZ: number | null;
  warnings: string[];
}

export interface DemLoadResult {
  ok: boolean;
  error?: string;
  dem?: DemData;
  warnings: string[];
}

/** Read a GeoTIFF from an ArrayBuffer. */
export async function loadGeoTiff(buffer: ArrayBuffer, name = 'DEM'): Promise<DemLoadResult> {
  const warnings: string[] = [];
  let tiff;
  try {
    tiff = await fromArrayBuffer(buffer);
  } catch (e) {
    return { ok: false, error: `Could not read the GeoTIFF file: ${e instanceof Error ? e.message : String(e)}`, warnings };
  }
  let image;
  try {
    image = await tiff.getImage(0);
  } catch (e) {
    return { ok: false, error: `The file contains no readable GeoTIFF image: ${e instanceof Error ? e.message : String(e)}`, warnings };
  }
  let width: number;
  let height: number;
  try {
    width = image.getWidth();
    height = image.getHeight();
  } catch (e) {
    return { ok: false, error: `Could not read the raster dimensions: ${e instanceof Error ? e.message : String(e)}`, warnings };
  }
  if (!(width > 0 && height > 0)) return { ok: false, error: 'The raster has invalid dimensions.', warnings };
  if (image.getSamplesPerPixel() !== 1) {
    return { ok: false, error: `The GeoTIFF has ${image.getSamplesPerPixel()} samples per pixel. Only single-band elevation rasters are supported.`, warnings };
  }

  // ---- Georeferencing tags --------------------------------------------------
  const fd = image.getFileDirectory();
  const getTag = (tag: string): unknown => {
    try {
      return (fd as unknown as { getValue?: (t: string) => unknown }).getValue?.(tag);
    } catch {
      return undefined;
    }
  };
  const pixelScale = getTag('ModelPixelScale') as number[] | undefined;
  const tiepoint = getTag('ModelTiepoint') as number[] | undefined;
  const transformation = getTag('ModelTransformation') as number[] | undefined;
  const geoKeys = image.getGeoKeys() as Record<string, unknown>;
  const rasterType: 'area' | 'point' = Number(geoKeys?.GTRasterTypeGeoKey) === 2 ? 'point' : 'area';

  let originX: number;
  let originY: number;
  let resolutionX: number;
  let resolutionY: number;
  const allowedTransformIndices = new Set([0, 3, 5, 7, 10, 15]);
  if (transformation && transformation.length >= 16 && transformation.some((v, i) => v !== 0 && !allowedTransformIndices.has(i))) {
    return { ok: false, error: 'Rotated GeoTIFF transformations are not supported. Reproject or rotate the raster to north-up first.', warnings };
  }
  if (transformation && transformation.length >= 16) {
    const mx = transformation[0];
    const my = transformation[5];
    if (mx <= 0 || my >= 0) {
      return { ok: false, error: 'Unsupported raster orientation (expected north-up: positive X scale, negative Y scale).', warnings };
    }
    resolutionX = mx;
    resolutionY = -my;
    originX = transformation[3];
    originY = transformation[7];
  } else if (pixelScale && pixelScale.length >= 2 && tiepoint && tiepoint.length >= 6) {
    if (!(pixelScale[0] > 0 && pixelScale[1] > 0)) {
      return { ok: false, error: 'Invalid ModelPixelScale: pixel sizes must be positive.', warnings };
    }
    if (tiepoint[0] !== 0 || tiepoint[1] !== 0) {
      return { ok: false, error: 'Only GeoTIFFs whose tie point refers to pixel (0, 0) are supported.', warnings };
    }
    resolutionX = pixelScale[0];
    resolutionY = pixelScale[1];
    originX = tiepoint[3];
    originY = tiepoint[4];
  } else {
    return { ok: false, error: 'The GeoTIFF has no georeferencing (ModelPixelScale/ModelTiepoint or ModelTransformation).', warnings };
  }

  // CRS from GeoKeys.
  let crsCode: number | null = null;
  if (Number(geoKeys?.ProjectedCSTypeGeoKey) > 0 && Number(geoKeys.ProjectedCSTypeGeoKey) !== 32767) {
    crsCode = Number(geoKeys.ProjectedCSTypeGeoKey);
  } else if (Number(geoKeys?.GeographicTypeGeoKey) > 0 && Number(geoKeys.GeographicTypeGeoKey) !== 32767) {
    crsCode = Number(geoKeys.GeographicTypeGeoKey);
  }
  const crsName = typeof geoKeys?.GTCitationGeoKey === 'string' ? geoKeys.GTCitationGeoKey : typeof geoKeys?.GeogCitationGeoKey === 'string' ? geoKeys.GeogCitationGeoKey : null;
  const crs = crsCode !== null ? `EPSG:${crsCode}` : null;
  if (crs === null) warnings.push('The GeoTIFF has no recognized EPSG code in its GeoKeys. Assign the CRS before comparing the DEM with drawing data.');

  // ---- Pixels ---------------------------------------------------------------
  let rasters: unknown;
  try {
    rasters = await image.readRasters({ interleave: false });
  } catch (e) {
    return { ok: false, error: `Could not decode the raster pixels: ${e instanceof Error ? e.message : String(e)}`, warnings };
  }
  const band = Array.isArray(rasters) ? (rasters[0] as ArrayLike<number>) : (rasters as ArrayLike<number>);
  if (!band || band.length !== width * height) {
    return { ok: false, error: 'The decoded raster size does not match its dimensions.', warnings };
  }
  let nodata: number | null = null;
  try {
    nodata = image.getGDALNoData();
  } catch {
    nodata = null;
  }
  if (nodata !== null && !Number.isFinite(nodata)) nodata = null;

  const values = new Float64Array(width * height);
  let validPixels = 0;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < values.length; i++) {
    const v = Number(band[i]);
    values[i] = v;
    const invalid = !Number.isFinite(v) || (nodata !== null && Math.abs(v - nodata) <= Math.abs(nodata) * 1e-12 + 1e-9);
    if (invalid) continue;
    validPixels++;
    if (v < minZ) minZ = v;
    if (v > maxZ) maxZ = v;
  }
  if (validPixels === 0) warnings.push('The raster has no valid (non-NoData) elevation pixels.');

  const padX = rasterType === 'area' ? 0 : 0.5 * resolutionX;
  const padY = rasterType === 'area' ? 0 : 0.5 * resolutionY;
  const minX = originX - padX;
  const maxY = originY + padY;
  const bounds: DemBounds = {
    minX,
    maxX: minX + width * resolutionX,
    minY: maxY - height * resolutionY,
    maxY,
  };

  const dem: DemData = {
    name,
    width,
    height,
    values,
    nodata,
    crs,
    crsCode,
    crsName,
    originX,
    originY,
    resolutionX,
    resolutionY,
    rasterType,
    bounds,
    validPixels,
    minZ: validPixels ? minZ : null,
    maxZ: validPixels ? maxZ : null,
    warnings,
  };
  return { ok: true, dem, warnings };
}

/** True when the pixel value is a valid elevation (not NoData, not NaN). */
export function isValidDemValue(dem: Pick<DemData, 'nodata'>, v: number): boolean {
  if (!Number.isFinite(v)) return false;
  if (dem.nodata !== null && Math.abs(v - dem.nodata) <= Math.abs(dem.nodata) * 1e-12 + 1e-9) return false;
  return true;
}

/** World coordinate of the centre of pixel (col, row). */
export function pixelCenterToWorld(dem: DemData, col: number, row: number): { x: number; y: number } {
  const off = dem.rasterType === 'area' ? 0.5 : 0;
  return {
    x: dem.originX + (col + off) * dem.resolutionX,
    y: dem.originY - (row + off) * dem.resolutionY,
  };
}

/** Continuous pixel index (col, row; pixel centres at integers) for a world coordinate. */
export function worldToPixel(dem: DemData, x: number, y: number): { col: number; row: number } {
  const off = dem.rasterType === 'area' ? 0.5 : 0;
  return {
    col: (x - dem.originX) / dem.resolutionX - off,
    row: (dem.originY - y) / dem.resolutionY - off,
  };
}

function pixelValue(dem: DemData, col: number, row: number): number | null {
  if (col < 0 || row < 0 || col >= dem.width || row >= dem.height) return null;
  const v = dem.values[row * dem.width + col];
  return isValidDemValue(dem, v) ? v : null;
}

/** Nearest-neighbour DEM sample. Returns null outside the raster or on NoData. */
export function sampleDemNearest(dem: DemData, x: number, y: number): number | null {
  const { col, row } = worldToPixel(dem, x, y);
  const c = Math.round(col);
  const r = Math.round(row);
  return pixelValue(dem, c, r);
}

/**
 * Bilinear DEM sample at a world coordinate. Returns null outside the raster or when all four
 * neighbouring pixels are NoData. When some neighbours are NoData, the weights of the valid
 * neighbours are renormalised (documented local interpolation, no extrapolation).
 */
export function sampleDemBilinear(dem: DemData, x: number, y: number): number | null {
  const { col, row } = worldToPixel(dem, x, y);
  const c0 = Math.floor(col);
  const r0 = Math.floor(row);
  const fc = col - c0;
  const fr = row - r0;
  // Reject points outside the raster cells (pixel centres at integers; support the 0.5 margin).
  if (c0 < -1 || r0 < -1 || c0 > dem.width || r0 > dem.height) return null;
  if (col < -0.5 || row < -0.5 || col > dem.width - 0.5 || row > dem.height - 0.5) return null;
  const corners: [number, number, number][] = [
    [c0, r0, (1 - fc) * (1 - fr)],
    [c0 + 1, r0, fc * (1 - fr)],
    [c0, r0 + 1, (1 - fc) * fr],
    [c0 + 1, r0 + 1, fc * fr],
  ];
  let sumW = 0;
  let sum = 0;
  for (const [c, r, w] of corners) {
    if (w <= 0) continue;
    const v = pixelValue(dem, c, r);
    if (v === null) continue;
    sumW += w;
    sum += w * v;
  }
  if (sumW <= 1e-12) return null;
  return sum / sumW;
}

/** Sample the DEM with the selected interpolation method. */
export function sampleDem(dem: DemData, x: number, y: number, method: 'bilinear' | 'nearest' = 'bilinear'): number | null {
  return method === 'nearest' ? sampleDemNearest(dem, x, y) : sampleDemBilinear(dem, x, y);
}

/** Sample the DEM on a regular world grid (for terrain geometry or tests). */
export function demToGridSamples(
  dem: DemData,
  options: { maxPoints?: number } = {},
): {
  points: { x: number; y: number; z: number; col: number; row: number }[];
  step: number;
  skippedNodata: number;
  totalNodes: number;
} {
  const maxPoints = Math.max(4, Math.floor(options.maxPoints ?? 10000));
  const totalPixels = dem.width * dem.height;
  const step = Math.max(1, Math.ceil(Math.sqrt(totalPixels / maxPoints)));
  const cols: number[] = [];
  for (let c = 0; c < dem.width; c += step) cols.push(c);
  if (cols[cols.length - 1] !== dem.width - 1) cols.push(dem.width - 1);
  const rows: number[] = [];
  for (let r = 0; r < dem.height; r += step) rows.push(r);
  if (rows[rows.length - 1] !== dem.height - 1) rows.push(dem.height - 1);
  const points: { x: number; y: number; z: number; col: number; row: number }[] = [];
  let skipped = 0;
  for (const row of rows) {
    for (const col of cols) {
      const v = pixelValue(dem, col, row);
      if (v === null) {
        skipped++;
        continue;
      }
      const w = pixelCenterToWorld(dem, col, row);
      points.push({ x: w.x, y: w.y, z: v, col, row });
    }
  }
  return { points, step, skippedNodata: skipped, totalNodes: cols.length * rows.length };
}

/** Check whether a world point maps to a valid (non-NoData) DEM pixel cell. */
export function demHasDataAt(dem: DemData, x: number, y: number): boolean {
  const { col, row } = worldToPixel(dem, x, y);
  return pixelValue(dem, Math.round(col), Math.round(row)) !== null;
}

/** Bounding box of the DEM. */
export function demBounds(dem: DemData): DemBounds {
  return { ...dem.bounds };
}
