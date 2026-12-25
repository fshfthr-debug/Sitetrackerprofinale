import { describe, expect, it } from 'vitest';
import { writeArrayBuffer } from 'geotiff';
import {
  demBounds,
  demHasDataAt,
  demToGridSamples,
  isValidDemValue,
  loadGeoTiff,
  pixelCenterToWorld,
  sampleDem,
  sampleDemBilinear,
  sampleDemNearest,
  worldToPixel,
} from '../src/engine/core/dem';
import { createSurfaceFromDem } from '../src/engine/core/surfaces';
import { indexSurface } from '../src/engine/core/tin';

const W = 4;
const H = 3;
// Row-major elevations: z = 100 * row + col, one NoData pixel at (col 1, row 1).
const VALUES = [0, 1, 2, 3, 100, -9999, 102, 103, 200, 201, 202, 203];

function makeGeoTiff(extra: Record<string, unknown> = {}, values: Float64Array | Float32Array = new Float32Array(VALUES)): ArrayBuffer {
  const metadata: Record<string, unknown> = {
    width: W,
    height: H,
    ModelPixelScale: [10, 10, 0],
    ModelTiepoint: [0, 0, 0, 500000, 4500000, 0],
    ProjectedCSTypeGeoKey: 32633,
    GTModelTypeGeoKey: 1,
    GTRasterTypeGeoKey: 1,
    GDAL_NODATA: '-9999\0',
  };
  // undefined removes a metadata key (the writer treats an undefined own property as a tag with no value).
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) delete metadata[k];
    else metadata[k] = v;
  }
  return writeArrayBuffer(values, metadata) as ArrayBuffer;
}

describe('DEM / GeoTIFF loading and sampling', () => {
  it('loads a GeoTIFF: CRS, bounds, resolution, NoData and statistics', async () => {
    const res = await loadGeoTiff(makeGeoTiff(), 'test.tif');
    expect(res.ok, res.error).toBe(true);
    const dem = res.dem!;
    expect(dem.width).toBe(W);
    expect(dem.height).toBe(H);
    expect(dem.crs).toBe('EPSG:32633');
    expect(dem.crsCode).toBe(32633);
    expect(dem.resolutionX).toBe(10);
    expect(dem.resolutionY).toBe(10);
    expect(dem.rasterType).toBe('area');
    expect(dem.bounds).toEqual({ minX: 500000, maxX: 500040, minY: 4499970, maxY: 4500000 });
    expect(demBounds(dem)).toEqual(dem.bounds);
    expect(dem.nodata).toBe(-9999);
    expect(dem.validPixels).toBe(11);
    expect(dem.minZ).toBe(0);
    expect(dem.maxZ).toBe(203);
  });

  it('transforms pixel coordinates to world coordinates and back', () => {
    return (async () => {
      const dem = (await loadGeoTiff(makeGeoTiff())).dem!;
      expect(pixelCenterToWorld(dem, 0, 0)).toEqual({ x: 500005, y: 4499995 });
      expect(pixelCenterToWorld(dem, 3, 2)).toEqual({ x: 500035, y: 4499975 });
      const p = worldToPixel(dem, 500015, 4499985);
      expect(p.col).toBeCloseTo(1, 12);
      expect(p.row).toBeCloseTo(1, 12);
      expect(sampleDemNearest(dem, 500005, 4499995)).toBe(0);
      expect(sampleDemNearest(dem, 500035, 4499975)).toBe(203);
      // Far outside the raster.
      expect(sampleDemNearest(dem, 500001, 4499999)).toBe(0); // inside the first pixel cell
      expect(sampleDemNearest(dem, 499999, 4500000)).toBeNull(); // outside the raster bounds
      expect(sampleDemNearest(dem, 499990, 4500000)).toBeNull();
      expect(sampleDemNearest(dem, 500041, 4499975)).toBeNull();
    })();
  });

  it('samples with bilinear interpolation and handles NoData without extrapolation', async () => {
    const dem = (await loadGeoTiff(makeGeoTiff())).dem!;
    // At a pixel centre the bilinear sample equals the pixel value.
    expect(sampleDemBilinear(dem, 500005, 4499995)).toBeCloseTo(0, 9);
    expect(sampleDemBilinear(dem, 500025, 4499995)).toBeCloseTo(2, 9);
    // Midway between two pixels in a row: average.
    expect(sampleDemBilinear(dem, 500010, 4499995)).toBeCloseTo(0.5, 9);
    // Internal point: col = 0.25, row = 0.25 → weights on (0,0)=0.5625×0, (1,0)=0.1875×1,
    // (0,1)=0.1875×100, (1,1)=0.0625×NoData. The invalid weight is dropped and the remaining
    // weights are renormalised: (0.1875 + 18.75) / 0.9375 = 20.2.
    const v = sampleDemBilinear(dem, 500007.5, 4499992.5)!;
    expect(v).toBeCloseTo((0.1875 * 1 + 0.1875 * 100) / 0.9375, 9);
    expect(v).toBeCloseTo(20.2, 9);
    // On the NoData pixel centre: null.
    expect(sampleDemBilinear(dem, 500015, 4499985)).toBeNull();
    expect(sampleDemBilinear(dem, 500015, 4499995)).toBeCloseTo(1, 9); // nearest neighbours valid on that row
    // Outside the raster: null, never extrapolated.
    expect(sampleDemBilinear(dem, 499995, 4499995)).toBeNull();
    expect(sampleDemBilinear(dem, 500045, 4499995)).toBeNull();
    expect(sampleDem(dem, 500009, 4499995, 'nearest')).toBe(0);
    expect(sampleDem(dem, 500010, 4499995, 'bilinear')).toBeCloseTo(0.5, 9);
    expect(isValidDemValue(dem, -9999)).toBe(false);
    expect(isValidDemValue(dem, 5)).toBe(true);
    expect(isValidDemValue({ nodata: null }, Number.NaN)).toBe(false);
  });

  it('reads the GeoTIFF CRS from GeographicTypeGeoKey and handles PixelIsPoint rasters', async () => {
    const geo = (await loadGeoTiff(makeGeoTiff({ ProjectedCSTypeGeoKey: undefined, GeographicTypeGeoKey: 4326, ModelPixelScale: [0.001, 0.001, 0], ModelTiepoint: [0, 0, 0, 10, 50, 0] }))).dem!;
    expect(geo.crs).toBe('EPSG:4326');
    expect(geo.crsCode).toBe(4326);

    const point = (await loadGeoTiff(makeGeoTiff({ GTRasterTypeGeoKey: 2 }))).dem!;
    expect(point.rasterType).toBe('point');
    expect(point.bounds).toEqual({ minX: 499995, maxX: 500035, minY: 4499975, maxY: 4500005 });
    expect(pixelCenterToWorld(point, 0, 0)).toEqual({ x: 500000, y: 4500000 });
    // Point raster: pixel centre (0,0) is exactly at the tie point.
    expect(sampleDemNearest(point, 500000, 4500000)).toBe(0);
    expect(sampleDemBilinear(point, 500000, 4500000)).toBeCloseTo(0, 9);
    expect(sampleDemBilinear(point, 500010, 4500000)).toBeCloseTo(1, 9);
  });

  it('warns on a raster without a CRS and rejects rotated or multi-band rasters', async () => {
    const noCrs = await loadGeoTiff(makeGeoTiff({ ProjectedCSTypeGeoKey: 32767 }));
    expect(noCrs.ok).toBe(true);
    expect(noCrs.dem!.crs).toBeNull();
    expect(noCrs.warnings.join(' ')).toMatch(/no recognized EPSG/);

    const rotated = await loadGeoTiff(
      makeGeoTiff({
        ModelPixelScale: undefined,
        ModelTiepoint: undefined,
        ModelTransformation: [10, 5, 0, 500000, 0, -10, 0, 4500000, 0, 0, 0, 0, 0, 0, 0, 1],
      }),
    );
    expect(rotated.ok).toBe(false);
    expect(rotated.error).toMatch(/Rotated GeoTIFF/);

    const bad = await loadGeoTiff(new ArrayBuffer(16), 'junk.tif');
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/Could not read the GeoTIFF/);
  });

  it('samples the DEM grid and builds a terrain surface from DEM samples', async () => {
    const dem = (await loadGeoTiff(makeGeoTiff())).dem!;
    const grid2 = demToGridSamples(dem, { maxPoints: 100 });
    expect(grid2.step).toBe(1);
    expect(grid2.totalNodes).toBe(12);
    expect(grid2.points).toHaveLength(11);
    expect(grid2.skippedNodata).toBe(1);
    // Coarse sampling respects the point budget and keeps the last row/column.
    const coarse = demToGridSamples(dem, { maxPoints: 4 });
    expect(coarse.step).toBe(2);
    expect(coarse.points.length).toBeLessThanOrEqual(8);
    expect(coarse.points.some((p) => p.col === W - 1 && p.row === H - 1)).toBe(true);
    expect(demHasDataAt(dem, 500015, 4499985)).toBe(false); // NoData pixel
    expect(demHasDataAt(dem, 500005, 4499995)).toBe(true);

    // DEM → surface: nodes keep exact elevations; TIN interpolates.
    const linearDem = (await loadGeoTiff(makeGeoTiff({ GDAL_NODATA: undefined }))).dem!;
    // Replace values with an exact linear plane z = col + 2 row.
    for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) linearDem.values[r * W + c] = c + 2 * r;
    linearDem.nodata = null;
    const surface = createSurfaceFromDem(linearDem, { name: 'DEM plane' });
    expect(surface.validation.ok, JSON.stringify(surface.validation)).toBe(true);
    expect(surface.points).toHaveLength(12);
    expect(surface.triangles.length).toBe(12); // 2 triangles per grid cell of a 3×2 cell grid
    expect(surface.metadata.source).toBe('GeoTIFF DEM');
    expect(surface.metadata.dem!.width).toBe(W);
    expect(surface.metadata.dem!.resolutionX).toBe(10);
    expect(surface.crs).toBe('EPSG:32633');
    expect(surface.metadata.elevationRange).toEqual([0, 7]);
    const idx = indexSurface(surface);
    // World point: x = 500005 + 10c, y = 4499995 - 10r → z = c + 2r = (x-500005)/10 + 2*(4499995-y)/10.
    const x = 500022.5;
    const y = 4499987.5;
    const expected = (x - 500005) / 10 + (2 * (4499995 - y)) / 10;
    expect(idx.elevationAt(x, y)).toBeCloseTo(expected, 9);
    expect(idx.elevationAt(500005, 4499995)).toBeCloseTo(0, 9);
    expect(idx.elevationAt(500035, 4499975)).toBeCloseTo(3 + 4, 9);

    // With NoData at (1,1): triangles bridging the NoData pixel are removed and the hole is not interpolated.
    const holed = createSurfaceFromDem(dem, { name: 'DEM nodata' });
    expect(holed.validation.ok, JSON.stringify(holed.validation)).toBe(true);
    expect(holed.triangles.length).toBeLessThan(surface.triangles.length);
    expect(holed.validation.warnings.join(' ')).toMatch(/NoData/);
    const hidx = indexSurface(holed);
    // Far from the hole the surface is intact.
    expect(hidx.elevationAt(500005, 4499995)).toBeCloseTo(0, 9);
    expect(hidx.elevationAt(500035, 4499975)).toBeCloseTo(203, 9);
    // The NoData pixel centre is not covered by any triangle.
    expect(hidx.elevationAt(500015, 4499985)).toBeNull();
  });

  it('handles a DEM with no valid samples', async () => {
    const allNoData = new Float32Array([-9999, -9999, -9999, -9999, -9999, -9999, -9999, -9999, -9999, -9999, -9999, -9999]);
    const buf = writeArrayBuffer(allNoData, {
      width: W,
      height: H,
      ModelPixelScale: [10, 10, 0],
      ModelTiepoint: [0, 0, 0, 500000, 4500000, 0],
      ProjectedCSTypeGeoKey: 32633,
      GTModelTypeGeoKey: 1,
      GTRasterTypeGeoKey: 1,
      GDAL_NODATA: '-9999\0',
    }) as ArrayBuffer;
    const res = await loadGeoTiff(buf);
    expect(res.ok).toBe(true);
    expect(res.dem!.validPixels).toBe(0);
    expect(res.dem!.minZ).toBeNull();
    expect(res.warnings.join(' ')).toMatch(/no valid/);
    const surface = createSurfaceFromDem(res.dem!, { name: 'Empty DEM' });
    expect(surface.validation.ok).toBe(false);
    expect(surface.validation.errors.join(' ')).toMatch(/did not provide at least three valid samples/);
    expect(surface.triangles).toHaveLength(0);
  });
});
