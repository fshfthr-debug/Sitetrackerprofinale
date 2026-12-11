import * as THREE from 'three';
import { footprintFrame } from './twinProgress';

// ---------------------------------------------------------------------------
// Ground coordinates from the 3D stages.
//
// Every stage is laid out in metres on the same grid: x = east, z = south (so z = −north), y =
// up, with the scene origin standing on one place on the earth. A click ray that meets the
// ground plane (y = 0) is therefore an offset in metres from that origin, and the offset turns
// back into a latitude and longitude by the size of a degree at that latitude. That is what the
// operator needs to line a design up with the ground it was drawn on.
// ---------------------------------------------------------------------------

const DEG = Math.PI / 180;
const EARTH_RADIUS_M = 6378137;

/** How many metres one degree of latitude and of longitude cover at `latDeg`. */
export function metresPerDegree(latDeg) {
  const north = EARTH_RADIUS_M * DEG;
  const lat = Number(latDeg);
  return {
    north,
    east: north * Math.max(Math.cos(Number.isFinite(lat) ? lat * DEG : 0), 1e-6)
  };
}

/** The offset in metres from `origin` ({lat, lon}) as a latitude and longitude. */
export function latLngFromStageMetres(origin, eastM, northM) {
  const lat = Number(origin && origin.lat);
  const lon = Number(origin && (origin.lon !== undefined ? origin.lon : origin.lng));
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const scale = metresPerDegree(lat);
  return {
    lat: lat + Number(northM || 0) / scale.north,
    lon: lon + Number(eastM || 0) / scale.east
  };
}

/** A three.js point on the stage as metres east and north of the scene origin. */
export function stagePointToMetres(point) {
  return { eastM: Number(point.x) || 0, northM: -(Number(point.z) || 0) };
}

/** 9.020123° N, 38.780456° E — the notation a surveyor reads without converting anything. */
export function formatLatLng(value) {
  if (!value) return '';
  const lat = Number(value.lat);
  const lon = Number(value.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return '';
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(6)}° ${ns}, ${Math.abs(lon).toFixed(6)}° ${ew}`;
}

/** The ray through a pointer event, in normalised device coordinates. */
function rayFromEvent(event, camera, renderer, raycaster) {
  const rect = renderer.domElement.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const shooter = raycaster || new THREE.Raycaster();
  shooter.setFromCamera(new THREE.Vector2(
    ((event.clientX - rect.left) / rect.width) * 2 - 1,
    -((event.clientY - rect.top) / rect.height) * 2 + 1
  ), camera);
  return shooter.ray;
}

/**
 * Where a pointer event meets the stage's ground plane, whether or not it also hit the building.
 * `hit` is an optional raycast result against the model: its own surface is more honest than the
 * plane behind it, so the touched face wins when there is one.
 */
export function groundPointFromEvent(event, { camera, renderer, raycaster, hit } = {}) {
  if (!camera || !renderer) return null;
  if (hit && hit.point) return hit.point.clone();
  const ray = rayFromEvent(event, camera, renderer, raycaster);
  if (!ray) return null;
  const target = new THREE.Vector3();
  const met = ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), target);
  return met ? target : null;
}

/**
 * The place a twin stage was built on: the survey anchor when the project has one, otherwise the
 * middle of its drawn footprint. Null when the project has no location at all, in which case a
 * coordinate would be invented and is therefore not offered.
 */
export function sitePointFromTwin(twin) {
  if (!twin) return null;
  const frame = footprintFrame(twin.project && twin.project.footprintGeojson, twin.placement);
  if (frame.anchor) return { lat: Number(frame.anchor.lat), lon: Number(frame.anchor.lon) };
  const anchor = twin.placement && twin.placement.usable ? twin.placement.anchor : null;
  if (anchor) {
    const lat = Number(anchor.lat);
    const lon = Number(anchor.lon);
    if (Number.isFinite(lat) && Number.isFinite(lon)) return { lat, lon };
  }
  if (frame.valid && frame.centre) return { lat: frame.centre[1], lon: frame.centre[0] };
  return null;
}

const MARKER_COLOUR = 0x1f6fb2;

/**
 * A ring and a dot laid flat on the ground, drawn on top of everything so a picked point stays
 * visible against the satellite imagery. Scale it with the marker's own `scale`.
 */
export function groundMarker() {
  const group = new THREE.Group();
  group.name = 'ground-pick';

  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.72, 1, 48),
    new THREE.MeshBasicMaterial({ color: MARKER_COLOUR, side: THREE.DoubleSide, transparent: true, opacity: 0.95, depthTest: false })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.renderOrder = 30;
  group.add(ring);

  const dot = new THREE.Mesh(
    new THREE.CircleGeometry(0.16, 24),
    new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, depthTest: false })
  );
  dot.rotation.x = -Math.PI / 2;
  dot.renderOrder = 31;
  group.add(dot);

  for (let arm = 0; arm < 4; arm += 1) {
    const bar = new THREE.Mesh(
      new THREE.PlaneGeometry(0.52, 0.06),
      new THREE.MeshBasicMaterial({ color: MARKER_COLOUR, side: THREE.DoubleSide, depthTest: false })
    );
    bar.rotation.x = -Math.PI / 2;
    bar.rotation.z = (Math.PI / 2) * arm;
    bar.position.set(Math.cos((Math.PI / 2) * arm) * 1.18, 0, -Math.sin((Math.PI / 2) * arm) * 1.18);
    bar.renderOrder = 30;
    group.add(bar);
  }

  group.visible = false;
  return group;
}

/** Put an existing marker on a stage point, lifted a hair above the ground to avoid z-fighting. */
export function placeGroundMarker(marker, point, sizeM = 1) {
  if (!marker || !point) return;
  marker.position.set(point.x, 0.03, point.z);
  marker.scale.setScalar(Math.max(Number(sizeM) || 1, 0.05));
  marker.visible = true;
}

/** Free the geometry and materials of a marker built by `groundMarker`. */
export function disposeGroundMarker(marker) {
  if (!marker) return;
  marker.traverse((child) => {
    if (child.geometry) child.geometry.dispose();
    if (child.material) child.material.dispose();
  });
  if (marker.parent) marker.parent.remove(marker);
}
