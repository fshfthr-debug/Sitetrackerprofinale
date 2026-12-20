'use strict';
/**
 * Minimal single-band float32 GeoTIFF writer.
 *
 * geotiff.js can read float rasters but its writeArrayBuffer only emits 8-bit samples, which
 * silently clamps elevations above 255. Terrain clips need their metre values unchanged, so
 * this writes one uncompressed strip of IEEE float32 cells with WGS 84 georeferencing.
 */

const SHORT = 3;
const LONG = 4;
const DOUBLE = 12;
const ASCII = 2;

function writeEntryValue(data, offset, type, values) {
  let cursor = offset;
  if (type === ASCII) {
    data.write(String(values), cursor, 'ascii');
    return;
  }
  for (const value of values) {
    if (type === SHORT) { data.writeUInt16LE(value, cursor); cursor += 2; }
    else if (type === LONG) { data.writeUInt32LE(value, cursor); cursor += 4; }
    else if (type === DOUBLE) { data.writeDoubleLE(value, cursor); cursor += 8; }
    else throw new Error(`Unsupported TIFF field type ${type}`);
  }
}

function encodeFloat32GeoTIFF(values, { width, height, west, north, pixelX, pixelY }) {
  if (!(width > 0) || !(height > 0) || !Number.isInteger(width) || !Number.isInteger(height)) {
    throw new Error('GeoTIFF width and height must be positive integers.');
  }
  if (!values || values.length !== width * height) {
    throw new Error('GeoTIFF values must match width × height.');
  }
  if (![west, north, pixelX, pixelY].every(Number.isFinite) || !(pixelX > 0) || !(pixelY > 0)) {
    throw new Error('GeoTIFF needs a finite origin and positive pixel scale.');
  }

  const geoKeys = [
    1, 1, 0, 3,
    1024, 0, 1, 2, // GTModelTypeGeoKey = geographic
    1025, 0, 1, 1, // GTRasterTypeGeoKey = RasterPixelIsArea
    2048, 0, 1, 4326 // GeographicTypeGeoKey = WGS 84
  ];
  const sampleBytes = width * height * 4;

  const fields = [
    { tag: 256, type: LONG, values: [width] },
    { tag: 257, type: LONG, values: [height] },
    { tag: 258, type: SHORT, values: [32] },
    { tag: 259, type: SHORT, values: [1] },
    { tag: 262, type: SHORT, values: [1] },
    { tag: 273, type: LONG, values: [0], stripOffset: true },
    { tag: 277, type: SHORT, values: [1] },
    { tag: 278, type: LONG, values: [height] },
    { tag: 279, type: LONG, values: [sampleBytes] },
    { tag: 284, type: SHORT, values: [1] },
    { tag: 305, type: ASCII, values: 'SiteTrackerPro\u0000' },
    { tag: 339, type: SHORT, values: [3] }, // SampleFormat = IEEE floating point
    { tag: 33550, type: DOUBLE, values: [pixelX, pixelY, 0] },
    { tag: 33922, type: DOUBLE, values: [0, 0, 0, west, north, 0] },
    { tag: 34735, type: SHORT, values: geoKeys }
  ].sort((a, b) => a.tag - b.tag);

  const typeSize = { [ASCII]: 1, [SHORT]: 2, [LONG]: 4, [DOUBLE]: 8 };
  for (const field of fields) {
    const count = field.values.length;
    const bytes = count * typeSize[field.type];
    const inline = bytes <= 4;
    if (!inline) {
      if (field.type === ASCII) {
        field.payload = Buffer.from(String(field.values), 'ascii');
      } else {
        field.payload = Buffer.alloc(bytes);
        writeEntryValue(field.payload, 0, field.type, field.values);
      }
    } else {
      field.inline = Buffer.alloc(4);
      if (field.type === ASCII) field.inline.write(String(field.values), 0, 'ascii');
      else writeEntryValue(field.inline, 0, field.type, field.values);
    }
  }

  const ifdOffset = 8;
  const ifdSize = 2 + fields.length * 12 + 4;
  let cursor = ifdOffset + ifdSize;
  for (const field of fields) {
    if (field.payload) {
      if (cursor % 2 !== 0) cursor += 1;
      field.offset = cursor;
      cursor += field.payload.length;
    }
  }
  if (cursor % 4 !== 0) cursor += 4 - (cursor % 4);
  const stripOffset = cursor;
  for (const field of fields) {
    if (field.stripOffset) {
      field.inline = Buffer.alloc(4);
      field.inline.writeUInt32LE(stripOffset, 0);
    }
  }

  const output = Buffer.alloc(stripOffset + sampleBytes);
  output.write('II', 0, 'ascii');
  output.writeUInt16LE(42, 2);
  output.writeUInt32LE(ifdOffset, 4);
  output.writeUInt16LE(fields.length, ifdOffset);
  let entryOffset = ifdOffset + 2;
  for (const field of fields) {
    output.writeUInt16LE(field.tag, entryOffset);
    output.writeUInt16LE(field.type, entryOffset + 2);
    const count = field.type === ASCII ? field.values.length : field.values.length;
    output.writeUInt32LE(count, entryOffset + 4);
    if (field.payload) {
      output.writeUInt32LE(field.offset, entryOffset + 8);
      field.payload.copy(output, field.offset);
    } else {
      field.inline.copy(output, entryOffset + 8);
    }
    entryOffset += 12;
  }
  output.writeUInt32LE(0, entryOffset);

  for (let i = 0; i < values.length; i += 1) {
    output.writeFloatLE(Number(values[i]), stripOffset + i * 4);
  }
  return output;
}

module.exports = { encodeFloat32GeoTIFF };
