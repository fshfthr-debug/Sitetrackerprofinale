'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const {
  detectFileType,
  validateEvidenceFile,
  MAX_EVIDENCE_BYTES
} = require('../lib/file-signatures');

const jpeg = () => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);
const png = () => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const webp = () => Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x24, 0, 0, 0]), Buffer.from('WEBPVP8 ')]);
const pdf = () => Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from('1 0 obj\n<<>>\nendobj\n')]);
const zip = () => Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);

test('detectFileType reads the bytes, not the name', () => {
  assert.equal(detectFileType(jpeg()).mime, 'image/jpeg');
  assert.equal(detectFileType(png()).mime, 'image/png');
  assert.equal(detectFileType(webp()).mime, 'image/webp');
  assert.equal(detectFileType(pdf()).mime, 'application/pdf');
  assert.equal(detectFileType(Buffer.from('material,quantity\nCement,40\n')).mime, 'text/plain');
  assert.equal(detectFileType(Buffer.alloc(0)), null);
});

test('a JPEG with a .jpg name and image/jpeg type is accepted', () => {
  const result = validateEvidenceFile({ buffer: jpeg(), filename: 'meter.jpg', declaredMime: 'image/jpeg' });
  assert.equal(result.ok, true);
  assert.equal(result.mime, 'image/jpeg');
});

test('a PDF waybill is accepted, including when the browser sends image/jpg', () => {
  assert.equal(validateEvidenceFile({ buffer: pdf(), filename: 'waybill.pdf', declaredMime: 'application/pdf' }).ok, true);
  assert.equal(validateEvidenceFile({ buffer: pdf(), filename: 'waybill.pdf', declaredMime: 'application/octet-stream' }).ok, true);
});

test('a ZIP payload announced as a PNG is refused', () => {
  const result = validateEvidenceFile({ buffer: zip(), filename: 'photo.png', declaredMime: 'image/png' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'unsupported_file_type');
});

test('a PDF renamed to .jpg is refused before it is stored', () => {
  const result = validateEvidenceFile({ buffer: pdf(), filename: 'site.jpg', declaredMime: 'image/jpeg' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'mime_mismatch');
});

test('an allowed type with the wrong extension is refused', () => {
  const result = validateEvidenceFile({ buffer: png(), filename: 'photo.pdf', declaredMime: 'application/png' });
  assert.equal(result.ok, false);
  assert.ok(['extension_mismatch', 'mime_mismatch'].includes(result.code));
});

test('an empty file and a file over the 15 MB limit are refused', () => {
  assert.equal(validateEvidenceFile({ buffer: Buffer.alloc(0), filename: 'x.jpg', declaredMime: 'image/jpeg' }).code, 'empty_file');

  const big = Buffer.alloc(MAX_EVIDENCE_BYTES + 1);
  big[0] = 0xff; big[1] = 0xd8; big[2] = 0xff;
  const result = validateEvidenceFile({ buffer: big, filename: 'huge.jpg', declaredMime: 'image/jpeg' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'file_too_large');
});

test('a text file cannot be posted as evidence', () => {
  const result = validateEvidenceFile({ buffer: Buffer.from('hello\nworld\n'), filename: 'notes.txt', declaredMime: 'text/plain' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'unsupported_file_type');
});
