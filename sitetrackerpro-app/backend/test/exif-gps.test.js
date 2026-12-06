'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const { readJpegGps } = require('../lib/exif-gps');

/**
 * Builds a JPEG that carries one GPS IFD. Layout is fixed rather than computed incrementally so
 * the offsets below are readable: TIFF header at 0, IFD0 at 8, GPS IFD at 26, rationals at 80.
 */
function jpegWithGps({ lat = [9, 1, 30], lng = [38, 44, 24], latRef = 'N', lngRef = 'E', littleEndian = true } = {}) {
  const tiff = Buffer.alloc(128);

  const write16 = (value, offset) => (littleEndian ? tiff.writeUInt16LE(value, offset) : tiff.writeUInt16BE(value, offset));
  const write32 = (value, offset) => (littleEndian ? tiff.writeUInt32LE(value, offset) : tiff.writeUInt32BE(value, offset));

  tiff.write(littleEndian ? 'II' : 'MM', 0, 'latin1');
  write16(0x2a, 2);
  write32(8, 4);

  // IFD0: one entry pointing at the GPS IFD.
  write16(1, 8);
  write16(0x8825, 10);
  write16(4, 12);      // LONG
  write32(1, 14);
  write32(26, 18);     // inline pointer
  write32(0, 22);      // no next IFD

  // GPS IFD: latitude ref/value, longitude ref/value.
  write16(4, 26);
  const entry = (index, tag, type, count, valueAt) => {
    const at = 28 + index * 12;
    write16(tag, at);
    write16(type, at + 2);
    write32(count, at + 4);
    if (typeof valueAt === 'number') write32(valueAt, at + 8);
    else tiff.write(valueAt, at + 8, 'latin1');
  };
  entry(0, 1, 2, 2, latRef + '\0');     // ASCII inline
  entry(1, 2, 5, 3, 80);                // RATIONAL, at 80
  entry(2, 3, 2, 2, lngRef + '\0');
  entry(3, 4, 5, 3, 104);               // RATIONAL, at 104
  write32(0, 76);                       // no next IFD (entries end at 76)

  const writeRationals = (values, at) => {
    values.forEach((part, index) => {
      write32(part, at + index * 8);
      write32(1, at + index * 8 + 4);
    });
  };
  writeRationals(lat, 80);
  writeRationals(lng, 104);

  const app1Payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const app1 = Buffer.alloc(4);
  app1[0] = 0xff;
  app1[1] = 0xe1;
  app1.writeUInt16BE(app1Payload.length + 2, 2);

  return Buffer.concat([Buffer.from([0xff, 0xd8]), app1, app1Payload, Buffer.from([0xff, 0xd9])]);
}

test('reads the GPS position out of a geotagged phone photo', () => {
  const gps = readJpegGps(jpegWithGps());
  assert.ok(gps, 'expected coordinates');
  // 9 + 1/60 + 30/3600
  assert.ok(Math.abs(gps.lat - 9.025) < 1e-6, 'lat was ' + gps.lat);
  // 38 + 44/60 + 24/3600
  assert.ok(Math.abs(gps.lng - 38.74) < 1e-6, 'lng was ' + gps.lng);
});

test('honours south and west references', () => {
  const gps = readJpegGps(jpegWithGps({ latRef: 'S', lngRef: 'W' }));
  assert.ok(gps.lat < 0);
  assert.ok(gps.lng < 0);
});

test('reads big-endian EXIF too', () => {
  const gps = readJpegGps(jpegWithGps({ littleEndian: false }));
  assert.ok(Math.abs(gps.lat - 9.025) < 1e-6);
});

test('a JPEG without EXIF, a PNG and junk answer null instead of throwing', () => {
  assert.equal(readJpegGps(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xd9])), null);
  assert.equal(readJpegGps(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])), null);
  assert.equal(readJpegGps(Buffer.from('not a jpeg at all')), null);
  assert.equal(readJpegGps(null), null);
});
