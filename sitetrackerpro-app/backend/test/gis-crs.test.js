'use strict';
// Choosing the CRS for a CAD drawing. A DWG/DXF carries no CRS, and the import form used to hand
// every drawing to WGS 84, which refused metres with a "longitude out of range" error.
const test = require('node:test');
const assert = require('node:assert');

const { resolveCadCrs, utmCodeFor } = require('../gis-crs');

test('utmCodeFor names the zone a survey point sits in', () => {
  assert.equal(utmCodeFor(38.75, 9.02), 'EPSG:32637');
  assert.equal(utmCodeFor(33.5, 9.0), 'EPSG:32636');
  assert.equal(utmCodeFor(38.75, -1.3), 'EPSG:32737');
  assert.equal(utmCodeFor(null, 9), null);
  assert.equal(utmCodeFor(200, 9), null);
});

test('resolveCadCrs reads a drawing inside degree ranges as longitude/latitude', () => {
  const resolved = resolveCadCrs([38.7, 8.9, 38.8, 9.1], 'EPSG:32637');
  assert.equal(resolved.code, 'EPSG:4326');
  assert.match(resolved.note, /longitude and latitude/);
});

test('resolveCadCrs places UTM metres in the project working zone', () => {
  const resolved = resolveCadCrs([470000, 990000, 471500, 991200], 'EPSG:32637');
  assert.equal(resolved.code, 'EPSG:32637');
  assert.match(resolved.note, /UTM zone 37N/);
});

test('resolveCadCrs asks for a working CRS when metres have nowhere to go', () => {
  const resolved = resolveCadCrs([470000, 990000, 471500, 991200], 'EPSG:4326');
  assert.match(resolved.error, /Working CRS/);
  assert.match(resolved.error, /32637/);
});

test('resolveCadCrs refuses a local grid instead of placing it wrongly', () => {
  const resolved = resolveCadCrs([0, 0, 500, 300], 'EPSG:32637');
  assert.match(resolved.error, /local coordinates/);
  assert.match(resolved.error, /Georeferencing/);
});

test('resolveCadCrs refuses a drawing with no coordinates', () => {
  assert.match(resolveCadCrs(null, 'EPSG:32637').error, /no coordinates/);
});
