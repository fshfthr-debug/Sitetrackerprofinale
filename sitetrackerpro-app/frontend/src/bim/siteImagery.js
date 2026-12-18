// ============================================================================
// Real ground imagery for the 3D stages
//
// The generated land texture says "outdoors", but it cannot say "here": two sites
// look identical on it, so a building standing on it could be anywhere. This
// fetches the satellite imagery of the site itself and lays it on the ground
// instead — north up, at true scale, centred on the scene's own origin — so the
// model stands on its real roads, its real neighbours and its real compound wall.
//
// The patch is a 5x5 stitched tile grid at zoom 18 (about 750 m across at Addis
// Ababa's latitude), centred on the site. Its edge is dissolved by a wide radial
// fade and the stage's radial FogExp2 horizon, so orbiting never meets a hard
// green border; the procedural land and fog still carry the ground to the horizon.
//
// Nothing is stored: the tiles come from the same Esri service the GIS map uses
// (gis/basemaps.js), which is already allowed by the backend's Content-Security-
// Policy, so there is no new host and no key.
// ============================================================================

import * as THREE from 'three';
import { rasterBasemap } from '../gis/basemaps';

// Ground resolution of the Web Mercator tile pyramid at the equator, zoom 0.
const METRES_PER_PIXEL_ZOOM_0 = 156543.03392;
const TILE_PIXELS = 256;

export const GROUND_IMAGERY_BASEMAP = 'satellite';
export const GROUND_IMAGERY_ATTRIBUTION = rasterBasemap(GROUND_IMAGERY_BASEMAP).attribution;

const toRadians = (degrees) => (degrees * Math.PI) / 180;
const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

/** Ground size of one pixel, in metres, at this latitude and zoom. */
export function metresPerPixel(lat, zoom) {
  return (METRES_PER_PIXEL_ZOOM_0 * Math.cos(toRadians(lat))) / 2 ** zoom;
}

/** Where a lon/lat falls in the whole world's pixels at this zoom. */
function worldPixel(lat, lng, zoom) {
  const size = TILE_PIXELS * 2 ** zoom;
  const latRad = toRadians(clamp(lat, -85.05112878, 85.05112878));
  return {
    x: ((lng + 180) / 360) * size,
    y: ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * size
  };
}

// The catalogue templates are written {z}/{x}/{y} or, for Esri, {z}/{y}/{x}; replacing the
// tokens one at a time keeps both working without a special case.
function tileUrl(template, z, x, y) {
  return template.replace('{z}', z).replace('{x}', x).replace('{y}', y);
}

function loadTile(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('tile could not be loaded'));
    image.src = url;
  });
}

// Fade the outer ring of the mosaic to nothing, so the real ground dissolves into the
// generated land and the horizon fog instead of ending on a straight seam.
function fadeEdges(ctx, size, centreX, centreY) {
  const fade = ctx.createRadialGradient(
    centreX, centreY, size * 0.36,
    centreX, centreY, size * 0.64
  );
  fade.addColorStop(0, 'rgba(255, 255, 255, 1)');
  fade.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.globalCompositeOperation = 'destination-in';
  ctx.fillStyle = fade;
  ctx.fillRect(0, 0, size, size);
  ctx.globalCompositeOperation = 'source-over';
}

/**
 * The site's imagery as one texture, laid out for the stage.
 *
 * `spanM` is how much ground the patch should cover across, in metres — the caller
 * sizes it from the building. Resolves to null when there is no usable basemap, the
 * position is missing, or most tiles fail, so the caller simply keeps the ground it
 * already had.
 *
 * Returns { texture, extentM, offsetM, zoom, metresPerPixel, attribution } where
 * `offsetM` is [east, north] metres from the site to the patch's middle: the tile
 * grid lands on whole tiles, so its centre is rarely exactly the site.
 */
export const GROUND_IMAGERY_ZOOM = 18;
export const GROUND_IMAGERY_TILES = 5;

export async function loadSiteImagery({ lat, lng, spanM, basemapId = GROUND_IMAGERY_BASEMAP, tileCount = GROUND_IMAGERY_TILES, zoom: requestedZoom = GROUND_IMAGERY_ZOOM } = {}) {
  const raster = rasterBasemap(basemapId);
  if (!raster || !Array.isArray(raster.tiles) || raster.tiles.length === 0) return null;

  const latitude = Number(lat);
  const longitude = Number(lng);
  const span = Number(spanM);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 85) return null;
  if (!Number.isFinite(span) || span <= 0) return null;

  const side = clamp(Math.round(tileCount), 3, 6);
  const size = side * TILE_PIXELS;
  // Fixed zoom 18: a 5x5 grid covers about 750 m of ground here, close enough to the
  // 500 m context needed to read roads and neighbours around the plot.
  const maxZoom = Math.min(19, Number(raster.maxZoom) || 19);
  const zoom = clamp(Math.round(Number(requestedZoom) || GROUND_IMAGERY_ZOOM), 12, maxZoom);
  const mpp = metresPerPixel(latitude, zoom);

  const site = worldPixel(latitude, longitude, zoom);
  const firstX = Math.floor(site.x / TILE_PIXELS) - Math.floor((side - 1) / 2);
  const firstY = Math.floor(site.y / TILE_PIXELS) - Math.floor((side - 1) / 2);
  const maxTile = 2 ** zoom - 1;

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  // A mid tone under any tile that arrives with transparency, rather than white.
  ctx.fillStyle = '#d9e0e2';
  ctx.fillRect(0, 0, size, size);

  const jobs = [];
  for (let row = 0; row < side; row += 1) {
    for (let col = 0; col < side; col += 1) {
      const x = ((firstX + col) % (maxTile + 1) + maxTile + 1) % (maxTile + 1);
      const y = clamp(firstY + row, 0, maxTile);
      jobs.push(
        loadTile(tileUrl(raster.tiles[0], zoom, x, y))
          .then((image) => {
            ctx.drawImage(image, col * TILE_PIXELS, row * TILE_PIXELS, TILE_PIXELS, TILE_PIXELS);
            return true;
          })
          .catch(() => false)
      );
    }
  }

  const loaded = (await Promise.all(jobs)).filter(Boolean).length;
  if (loaded < Math.ceil(jobs.length * 0.6)) return null;

  const sitePixelX = site.x - firstX * TILE_PIXELS;
  const sitePixelY = site.y - firstY * TILE_PIXELS;
  fadeEdges(ctx, size, sitePixelX, sitePixelY);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;

  const extentM = size * mpp;
  // Mercator y grows southward; the scene's north is -Z, so the middle of the mosaic
  // sits this far north and east of the site.
  const offsetM = [
    (size / 2 - sitePixelX) * mpp,
    -(size / 2 - sitePixelY) * mpp
  ];

  return {
    texture,
    extentM,
    offsetM,
    zoom,
    metresPerPixel: mpp,
    attribution: raster.attribution
  };
}

export default loadSiteImagery;
