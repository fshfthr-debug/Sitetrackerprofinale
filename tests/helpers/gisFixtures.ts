/** Shared GeoPackage geometry fixtures for unit and browser tests. */

export function littleWkbPoint(x: number, y: number): Uint8Array {
  const buf = new ArrayBuffer(1 + 4 + 16);
  const view = new DataView(buf);
  view.setUint8(0, 1);
  view.setUint32(1, 1, true);
  view.setFloat64(5, x, true);
  view.setFloat64(13, y, true);
  return new Uint8Array(buf);
}

export function littleWkbLine(pts: [number, number][]): Uint8Array {
  const buf = new ArrayBuffer(1 + 4 + 4 + pts.length * 16);
  const view = new DataView(buf);
  view.setUint8(0, 1);
  view.setUint32(1, 2, true);
  view.setUint32(5, pts.length, true);
  pts.forEach(([x, y], i) => {
    view.setFloat64(9 + i * 16, x, true);
    view.setFloat64(17 + i * 16, y, true);
  });
  return new Uint8Array(buf);
}

/** GeoPackage binary header (GP magic, SRS id, optional envelope) followed by WKB. */
export function gpkgBlob(wkb: Uint8Array, srsId = 4326, envelope = 0): Uint8Array {
  const envBytes = envelope === 0 ? 0 : 32;
  const out = new Uint8Array(8 + envBytes + wkb.length);
  out[0] = 0x47;
  out[1] = 0x50;
  out[3] = 0b00000001 | (envelope << 1); // little-endian header, envelope indicator
  new DataView(out.buffer).setInt32(4, srsId, true);
  out.set(wkb, 8 + envBytes);
  return out;
}
