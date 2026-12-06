'use strict';
/**
 * GPS coordinates from a JPEG's EXIF block.
 *
 * A phone photo taken on site carries where it was taken, which is stronger evidence than a
 * coordinate typed into a form afterwards. The browser cannot read EXIF from a file input, so the
 * server does it here — no dependency, because all this needs is the APP1 segment and two IFD
 * entries (0x8825 in IFD0, then tags 1-4 in the GPS IFD).
 *
 * Returns null rather than throwing for every unsupported or malformed input: a JPEG edited by a
 * desktop tool, a PNG, or a PDF simply has no coordinates, and that is not an error.
 */

const TAG_GPS_IFD = 0x8825;

function readAscii(buffer, offset, length) {
  return buffer.toString('latin1', offset, offset + length);
}

/** Finds the TIFF header (Exif payload) inside the JPEG's APP1 segment. */
function findExifTiff(buffer) {
  let offset = 2; // skip SOI
  while (offset + 4 <= buffer.length) {
    if (buffer[offset] !== 0xff) return null;
    const marker = buffer[offset + 1];
    // Standalone markers carry no length.
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    if (marker === 0xda) return null; // start of scan: metadata is behind us
    const length = buffer.readUInt16BE(offset + 2);
    if (length < 2) return null;
    const segmentStart = offset + 4;
    const segmentEnd = segmentStart + length - 2;
    if (segmentEnd > buffer.length) return null;

    if (marker === 0xe1 && readAscii(buffer, segmentStart, 4) === 'Exif') {
      return segmentStart + 6; // "Exif\0\0"
    }
    offset = segmentEnd;
  }
  return null;
}

function readIfd(buffer, tiffStart, ifdOffset, littleEndian) {
  const read16 = o => (littleEndian ? buffer.readUInt16LE(o) : buffer.readUInt16BE(o));
  const read32 = o => (littleEndian ? buffer.readUInt32LE(o) : buffer.readUInt32BE(o));

  const base = tiffStart + ifdOffset;
  if (base + 2 > buffer.length) return [];
  const count = read16(base);
  if (count > 512) return []; // corrupt

  const entries = [];
  for (let i = 0; i < count; i += 1) {
    const entry = base + 2 + i * 12;
    if (entry + 12 > buffer.length) break;
    entries.push({
      tag: read16(entry),
      type: read16(entry + 2),
      count: read32(entry + 4),
      valueOffset: entry + 8
    });
  }
  return entries;
}

const TYPE_SIZES = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };

/** Where an entry's value starts: inline in its 4-byte field, or at an offset from the TIFF header. */
function valueStart(buffer, tiffStart, entry, littleEndian) {
  const read32 = o => (littleEndian ? buffer.readUInt32LE(o) : buffer.readUInt32BE(o));
  const total = (TYPE_SIZES[entry.type] || 1) * entry.count;
  return total <= 4 ? entry.valueOffset : tiffStart + read32(entry.valueOffset);
}

function readRational(buffer, tiffStart, entry, index, littleEndian) {
  const read32 = o => (littleEndian ? buffer.readUInt32LE(o) : buffer.readUInt32BE(o));
  const at = valueStart(buffer, tiffStart, entry, littleEndian) + index * 8;
  if (at + 8 > buffer.length) return null;
  const numerator = read32(at);
  const denominator = read32(at + 4);
  if (!denominator) return null;
  return numerator / denominator;
}

function readCoordinate(buffer, tiffStart, entries, littleEndian, valueTag, refTag) {
  const value = entries.find(entry => entry.tag === valueTag);
  const ref = entries.find(entry => entry.tag === refTag);
  if (!value || value.count < 3) return null;

  const parts = [0, 1, 2].map(index => readRational(buffer, tiffStart, value, index, littleEndian));
  if (parts.some(part => part === null || !Number.isFinite(part))) return null;

  let coordinate = parts[0] + parts[1] / 60 + parts[2] / 3600;
  // The reference is one ASCII character, so it is stored inline in the value field.
  const direction = ref && ref.valueOffset < buffer.length ? String.fromCharCode(buffer[ref.valueOffset]) : '';
  if (direction === 'S' || direction === 'W') coordinate = -coordinate;
  return coordinate;
}

/**
 * @param {Buffer} buffer a JPEG (other formats answer null)
 * @returns {{ lat: number, lng: number } | null}
 */
function readJpegGps(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) return null;
  if (buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;

  const tiffStart = findExifTiff(buffer);
  if (tiffStart === null || tiffStart + 8 > buffer.length) return null;

  const byteOrder = readAscii(buffer, tiffStart, 2);
  const littleEndian = byteOrder === 'II';
  if (!littleEndian && byteOrder !== 'MM') return null;

  const read32 = o => (littleEndian ? buffer.readUInt32LE(o) : buffer.readUInt32BE(o));

  const ifd0 = readIfd(buffer, tiffStart, read32(tiffStart + 4), littleEndian);
  const gpsPointer = ifd0.find(entry => entry.tag === TAG_GPS_IFD);
  if (!gpsPointer) return null;

  // The pointer is a single LONG, so it is inline in the entry's value field.
  if (gpsPointer.valueOffset + 4 > buffer.length) return null;
  const gpsIfdOffset = read32(gpsPointer.valueOffset);
  if (!gpsIfdOffset || gpsIfdOffset <= 0) return null;

  const gps = readIfd(buffer, tiffStart, gpsIfdOffset, littleEndian);
  if (gps.length === 0) return null;

  const lat = readCoordinate(buffer, tiffStart, gps, littleEndian, 0x0002, 0x0001);
  const lng = readCoordinate(buffer, tiffStart, gps, littleEndian, 0x0004, 0x0003);
  if (lat === null || lng === null) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  if (lat === 0 && lng === 0) return null;

  return { lat: Number(lat.toFixed(7)), lng: Number(lng.toFixed(7)) };
}

module.exports = { readJpegGps };
