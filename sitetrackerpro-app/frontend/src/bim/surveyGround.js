import * as THREE from 'three';
import { readThemeToken } from './themeTokens';

// ---------------------------------------------------------------------------
// Survey ground for the 4D twin stage.
//
// The building stands in a metric site frame: x = east, z = south (−z = north),
// y = up. This adds the survey furniture an engineer reads a model against:
//
//   grid    10 m minor lines and 50 m major lines on the EPSG:32637 grid,
//   datum   the anchor elevation reference plane (m MSL) and its label,
//   north   an arrow on the ground plus a label for the survey datum.
//
// Everything is drawn on the ground plane a hair above the terrain, so it sits
// under the building without hiding the structure.
// ---------------------------------------------------------------------------

export const SURVEY_CRS = 'EPSG:32637';
const GRID_MINOR_M = 10;
const GRID_MAJOR_M = 50;

function gridColours() {
  const dark = document.documentElement?.dataset?.theme === 'dark';
  const accent = readThemeToken('--copper', '#F97316');
  return {
    minor: new THREE.Color(dark ? '#9CC7E8' : '#FFFFFF'),
    major: new THREE.Color(dark ? '#CFE6F7' : '#FFFFFF'),
    datum: new THREE.Color(accent || '#F97316'),
    north: new THREE.Color(accent || '#F97316'),
    labelBg: dark ? 'rgba(9, 20, 30, 0.86)' : 'rgba(12, 34, 48, 0.82)',
    labelInk: '#F8FAFC',
    minorOpacity: dark ? 0.22 : 0.3,
    majorOpacity: dark ? 0.46 : 0.55
  };
}

function labelSprite(text, { background, ink, fontSize = 56, scale = 1 } = {}) {
  const canvas = document.createElement('canvas');
  const pad = 24;
  const measure = document.createElement('canvas').getContext('2d');
  measure.font = `600 ${fontSize}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  const width = Math.ceil(measure.measureText(text).width) + pad * 2;
  const height = fontSize + pad * 2;
  canvas.width = Math.max(width, 64);
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = background || 'rgba(12, 34, 48, 0.82)';
  const radius = 18;
  ctx.beginPath();
  ctx.moveTo(radius, 0);
  ctx.arcTo(canvas.width, 0, canvas.width, canvas.height, radius);
  ctx.arcTo(canvas.width, canvas.height, 0, canvas.height, radius);
  ctx.arcTo(0, canvas.height, 0, 0, radius);
  ctx.arcTo(0, 0, canvas.width, 0, radius);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = ink || '#F8FAFC';
  ctx.font = `600 ${fontSize}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 2);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false });
  const sprite = new THREE.Sprite(material);
  const worldHeight = 1.35 * scale;
  sprite.scale.set(worldHeight * (canvas.width / canvas.height), worldHeight, 1);
  sprite.userData.isSurveyLabel = true;
  return sprite;
}

export function formatDatum(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '';
  return `${number.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} m MSL`;
}

/**
 * Add the survey grid, north arrow and datum reference plane to a stage scene.
 * Returns handles the stage can theme-refresh and dispose with the scene.
 */
export function addSurveyGround(scene, { datumElevation = null, extentM = 120, crs = SURVEY_CRS } = {}) {
  const colours = gridColours();
  const group = new THREE.Group();
  group.name = 'survey-ground';
  scene.add(group);

  const extent = Math.max(Number(extentM) || 120, 60);
  const minorPositions = [];
  const majorPositions = [];
  for (let offset = -extent; offset <= extent + 0.001; offset += GRID_MINOR_M) {
    const isMajor = Math.abs(offset) % GRID_MAJOR_M < 0.001;
    const target = isMajor ? majorPositions : minorPositions;
    // Line along x (east) at this northing.
    target.push(-extent, 0, -offset, extent, 0, -offset);
    // Line along z (north) at this easting.
    target.push(offset, 0, -extent, offset, 0, extent);
  }
  const buildLines = (positions, colour, opacity) => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    const material = new THREE.LineBasicMaterial({ color: colour, transparent: true, opacity, depthWrite: false });
    const lines = new THREE.LineSegments(geometry, material);
    lines.renderOrder = 2;
    lines.raycast = () => {};
    group.add(lines);
    return lines;
  };
  const minorLines = buildLines(minorPositions, colours.minor, colours.minorOpacity);
  const majorLines = buildLines(majorPositions, colours.major, colours.majorOpacity);

  // 50 m grid labels along the east and north axes, in metres from the site origin.
  const gridLabels = [];
  for (let offset = -GRID_MAJOR_M * 2; offset <= GRID_MAJOR_M * 2; offset += GRID_MAJOR_M) {
    if (offset === 0) continue;
    const alongEast = labelSprite(`${offset > 0 ? '+' : '−'}${Math.abs(offset)} m E`, {
      background: colours.labelBg, ink: colours.labelInk, fontSize: 44, scale: 0.62
    });
    alongEast.position.set(offset, 0.35, extent * 0.96);
    group.add(alongEast);
    gridLabels.push(alongEast);
    const alongNorth = labelSprite(`${offset > 0 ? '+' : '−'}${Math.abs(offset)} m N`, {
      background: colours.labelBg, ink: colours.labelInk, fontSize: 44, scale: 0.62
    });
    alongNorth.position.set(-extent * 0.96, 0.35, -offset);
    group.add(alongNorth);
    gridLabels.push(alongNorth);
  }

  // Datum reference plane: a subtle plate at ground level (the anchor elevation in MSL)
  // with a border, so the footprint is clearly tied to the survey datum.
  const datumSpan = Math.min(Math.max(extent * 0.5, 60), 160);
  const datumGeometry = new THREE.PlaneGeometry(datumSpan, datumSpan);
  datumGeometry.rotateX(-Math.PI / 2);
  const datumMaterial = new THREE.MeshBasicMaterial({
    color: colours.datum,
    transparent: true,
    opacity: 0.06,
    depthWrite: false,
    side: THREE.DoubleSide
  });
  const datumPlane = new THREE.Mesh(datumGeometry, datumMaterial);
  datumPlane.position.y = 0.012;
  datumPlane.renderOrder = 1;
  datumPlane.raycast = () => {};
  group.add(datumPlane);
  const datumHalf = datumSpan / 2;
  const datumBorderGeometry = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(-datumHalf, 0, -datumHalf),
    new THREE.Vector3(datumHalf, 0, -datumHalf),
    new THREE.Vector3(datumHalf, 0, datumHalf),
    new THREE.Vector3(-datumHalf, 0, datumHalf),
    new THREE.Vector3(-datumHalf, 0, -datumHalf)
  ]);
  const datumBorderMaterial = new THREE.LineBasicMaterial({
    color: colours.datum, transparent: true, opacity: 0.65, depthWrite: false
  });
  const datumBorder = new THREE.Line(datumBorderGeometry, datumBorderMaterial);
  datumBorder.position.y = 0.05;
  datumBorder.renderOrder = 3;
  datumBorder.raycast = () => {};
  group.add(datumBorder);

  const datumText = formatDatum(datumElevation);
  const datumLabel = labelSprite(datumText ? `▽ DATUM ${datumText} · ${crs}` : `▽ SURVEY DATUM · ${crs}`, {
    background: colours.labelBg, ink: colours.labelInk, fontSize: 52, scale: 1.05
  });
  datumLabel.position.set(-datumHalf * 0.55, 1.0, datumHalf + 1.5);
  group.add(datumLabel);

  // North arrow on the ground: a slim shaft and head pointing to −z (grid north).
  const arrowShape = new THREE.Shape();
  arrowShape.moveTo(0, 4.2);
  arrowShape.lineTo(1.25, 0.4);
  arrowShape.lineTo(0.45, 1.35);
  arrowShape.lineTo(0.45, -3.6);
  arrowShape.lineTo(-0.45, -3.6);
  arrowShape.lineTo(-0.45, 1.35);
  arrowShape.lineTo(-1.25, 0.4);
  arrowShape.closePath();
  const arrowGeometry = new THREE.ShapeGeometry(arrowShape);
  arrowGeometry.rotateX(-Math.PI / 2);
  const arrowMaterial = new THREE.MeshBasicMaterial({
    color: colours.north, transparent: true, opacity: 0.92, depthWrite: false, side: THREE.DoubleSide
  });
  const northArrow = new THREE.Mesh(arrowGeometry, arrowMaterial);
  northArrow.position.set(extent * 0.82, 0.35, extent * 0.72);
  northArrow.renderOrder = 4;
  northArrow.raycast = () => {};
  group.add(northArrow);
  const northRing = new THREE.Mesh(
    new THREE.RingGeometry(5.1, 5.45, 48),
    new THREE.MeshBasicMaterial({ color: colours.north, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide })
  );
  northRing.rotation.x = -Math.PI / 2;
  northRing.position.copy(northArrow.position);
  northRing.position.y = 0.3;
  northRing.renderOrder = 3;
  northRing.raycast = () => {};
  group.add(northRing);
  const northLabel = labelSprite('N', {
    background: colours.labelBg, ink: colours.labelInk, fontSize: 64, scale: 1.1
  });
  northLabel.position.set(extent * 0.82, 1.2, extent * 0.72 - 6.4);
  group.add(northLabel);

  return {
    group,
    datumText,
    crs,
    gridMinorM: GRID_MINOR_M,
    gridMajorM: GRID_MAJOR_M,
    refreshTheme() {
      const next = gridColours();
      minorLines.material.color.copy(next.minor);
      minorLines.material.opacity = next.minorOpacity;
      majorLines.material.color.copy(next.major);
      majorLines.material.opacity = next.majorOpacity;
      datumMaterial.color.copy(next.datum);
      datumBorderMaterial.color.copy(next.datum);
      arrowMaterial.color.copy(next.north);
      northRing.material.color.copy(next.north);
    },
    dispose() {
      scene.remove(group);
      const geometries = new Set();
      const materials = new Set();
      group.traverse((child) => {
        if (child.geometry) geometries.add(child.geometry);
        if (child.material) {
          materials.add(child.material);
          if (child.material.map) child.material.map.dispose();
        }
      });
      geometries.forEach((geometry) => geometry.dispose());
      materials.forEach((material) => material.dispose());
    }
  };
}

export default addSurveyGround;
