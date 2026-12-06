'use strict';
/**
 * File type checking from the bytes, not from the name.
 *
 * A browser sends whatever Content-Type the page chose, and an upload's filename is only a label
 * the visitor controls; neither is evidence of what the file is. Every rejection in the Field
 * Evidence module therefore happens on the first bytes of the file, before it reaches storage:
 * a PDF renamed to .jpg, or a ZIP payload announced as image/png, is refused here.
 *
 * The module is deliberately tiny and dependency-free: a handful of fixed signatures is all a
 * site-photo, waybill and hour-meter workflow needs, and a magic-byte library would be a new
 * dependency for about eighty lines of table.
 */

const EVIDENCE_MIME_TYPES = Object.freeze([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf'
]);

const EVIDENCE_EXTENSIONS = Object.freeze({
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/png': ['.png'],
  'image/webp': ['.webp'],
  'application/pdf': ['.pdf']
});

const MAX_EVIDENCE_BYTES = 15 * 1024 * 1024;

const startsWith = (buffer, bytes, offset = 0) => {
  if (buffer.length < offset + bytes.length) return false;
  for (let i = 0; i < bytes.length; i += 1) {
    if (buffer[offset + i] !== bytes[i]) return false;
  }
  return true;
};

const ascii = text => Buffer.from(text, 'latin1');

/**
 * The signatures are ordered: the first match wins, and formats that are text under the hood
 * (IFC, CSV, DXF) are matched last because they have the weakest signature.
 */
const SIGNATURES = [
  {
    mime: 'image/jpeg',
    label: 'JPEG image',
    test: buffer => startsWith(buffer, [0xff, 0xd8, 0xff])
  },
  {
    mime: 'image/png',
    label: 'PNG image',
    test: buffer => startsWith(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  },
  {
    mime: 'image/webp',
    label: 'WebP image',
    test: buffer => startsWith(buffer, ascii('RIFF')) && startsWith(buffer, ascii('WEBP'), 8)
  },
  {
    mime: 'application/pdf',
    label: 'PDF document',
    // The header may be preceded by up to 1024 bytes of junk in the wild, but %PDF- must occur
    // near the start for any reader to open the file.
    test: buffer => buffer.slice(0, 1024).includes(ascii('%PDF-'))
  },
  {
    mime: 'model/gltf-binary',
    label: 'glTF binary model',
    test: buffer => startsWith(buffer, ascii('glTF'))
  },
  {
    mime: 'application/x-step',
    label: 'IFC model',
    test: buffer => startsWith(buffer, ascii('ISO-10303-21'))
  },
  {
    mime: 'text/plain',
    label: 'text file',
    test: buffer => isMostlyText(buffer)
  }
];

const ZIP_SIGNATURE = [0x50, 0x4b, 0x03, 0x04];

function isMostlyText(buffer) {
  if (buffer.length === 0) return false;
  if (startsWith(buffer, ZIP_SIGNATURE)) return false;
  const sample = buffer.slice(0, 512);
  let control = 0;
  for (const byte of sample) {
    // Tab, newline and carriage return are text; NUL and the rest of C0 are not.
    if (byte === 0x09 || byte === 0x0a || byte === 0x0d) continue;
    if (byte < 0x20 || byte === 0x7f) control += 1;
  }
  return control / sample.length < 0.02;
}

/** The MIME type the bytes really are, or null when nothing matches. */
function detectFileType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return null;
  const match = SIGNATURES.find(signature => signature.test(buffer));
  return match ? { mime: match.mime, label: match.label } : null;
}

function extensionOf(filename) {
  const name = String(filename || '');
  const dot = name.lastIndexOf('.');
  return dot === -1 ? '' : name.slice(dot).toLowerCase();
}

/**
 * The one check upload routes should call.
 *
 * Returns { ok: true, mime } or { ok: false, reason, code } with a sentence that can go straight
 * into an API error. `declared` is the browser's Content-Type: it is allowed to differ in case
 * and it is allowed to be generic (application/octet-stream), but it may not claim a different
 * concrete type than the bytes are.
 */
function validateEvidenceFile({ buffer, filename, declaredMime, maxBytes = MAX_EVIDENCE_BYTES } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { ok: false, code: 'empty_file', reason: 'The file is empty.' };
  }
  if (buffer.length > maxBytes) {
    return {
      ok: false,
      code: 'file_too_large',
      reason: 'Files are limited to ' + Math.round(maxBytes / (1024 * 1024)) + ' MB.'
    };
  }

  const detected = detectFileType(buffer);
  if (!detected) {
    return { ok: false, code: 'unsupported_file_type', reason: 'This file type is not supported.' };
  }
  if (!EVIDENCE_MIME_TYPES.includes(detected.mime)) {
    return {
      ok: false,
      code: 'unsupported_file_type',
      reason: 'Evidence can be a JPEG, PNG, WebP photo or a PDF; this looks like ' + detected.label + '.'
    };
  }

  const declared = String(declaredMime || '').toLowerCase().split(';')[0].trim();
  const generic = !declared || declared === 'application/octet-stream';
  const aliases = declared === 'image/jpg' ? 'image/jpeg' : declared;
  if (!generic && aliases !== detected.mime) {
    return {
      ok: false,
      code: 'mime_mismatch',
      reason: 'The file says it is ' + declared + ' but its contents are ' + detected.label + '.'
    };
  }

  const ext = extensionOf(filename);
  if (ext && !EVIDENCE_EXTENSIONS[detected.mime].includes(ext)) {
    return {
      ok: false,
      code: 'extension_mismatch',
      reason: 'A ' + detected.label + ' cannot have the extension ' + ext + '.'
    };
  }

  return { ok: true, mime: detected.mime, label: detected.label };
}

module.exports = {
  EVIDENCE_MIME_TYPES,
  EVIDENCE_EXTENSIONS,
  MAX_EVIDENCE_BYTES,
  detectFileType,
  extensionOf,
  isMostlyText,
  validateEvidenceFile
};
