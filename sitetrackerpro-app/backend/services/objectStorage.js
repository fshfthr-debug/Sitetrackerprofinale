'use strict';
/**
 * The storage API the Field Evidence module talks to.
 *
 * The S3 client itself lives in storage.js, which already decides between an S3-compatible
 * bucket and the local uploads volume, signs URLs, streams objects back and explains failures.
 * Duplicating that wiring here would mean two clients, two sets of rules and two places to fix a
 * MinIO quirk, so this module is a thin, documented facade with the three calls the evidence
 * feature needs:
 *
 *   uploadBuffer({ buffer, key, contentType, metadata })  -> { key, sha256, bytes, provider }
 *   getSignedDownloadUrl(key, expiresInSeconds = 900)     -> { url, provider, expiresIn }
 *   healthCheck()                                         -> { ok, provider, bucket, checkedAt }
 *
 * MinIO and every other S3-compatible service is reached with path-style addressing
 * (S3_FORCE_PATH_STYLE / the always-true forcePathStyle in storage.js), which is what
 * https://telecloud.example:9000/bucket/key needs; virtual-host style would ask DNS for
 * bucket.telecloud.example, which does not exist on a single VPS.
 */

const crypto = require('crypto');
const fs = require('fs');

const DEFAULT_DOWNLOAD_TTL_SECONDS = 900;
const MIN_DOWNLOAD_TTL_SECONDS = 60;
const MAX_DOWNLOAD_TTL_SECONDS = 3600;

/** SHA-256 of the bytes actually stored. CRIS packs and the audit trail key off this. */
function sha256Hex(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function clampTtl(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value)) return DEFAULT_DOWNLOAD_TTL_SECONDS;
  return Math.round(Math.min(MAX_DOWNLOAD_TTL_SECONDS, Math.max(MIN_DOWNLOAD_TTL_SECONDS, value)));
}

function describeError(err) {
  if (!err) return 'unknown error';
  return String(err.code || err.Code || err.name || 'error');
}

function createObjectStorage({ storage, env = process.env, logger = console } = {}) {
  if (!storage) throw new Error('objectStorage: a storage instance is required');

  const provider = storage.isRemote ? 's3' : 'local';
  const bucket = storage.isRemote ? storage.bucket : null;

  /**
   * Stores one buffer and returns its identity. The hash is computed before the write so a failed
   * upload never produces a row: the caller writes the database record only after this resolves.
   */
  async function uploadBuffer({ buffer, key, contentType, metadata } = {}) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw new TypeError('objectStorage.uploadBuffer: a non-empty Buffer is required');
    }
    if (!key || typeof key !== 'string') {
      throw new TypeError('objectStorage.uploadBuffer: a key is required');
    }

    const sha256 = sha256Hex(buffer);
    await storage.writeBuffer(buffer, key, {
      contentType: contentType || 'application/octet-stream',
      metadata: metadata && typeof metadata === 'object' ? metadata : undefined
    });

    return { key, sha256, bytes: buffer.length, provider, contentType: contentType || null };
  }

  /**
   * A short-lived direct URL. The bucket is never public: an expired URL, or one for another
   * company's key, is the only thing a third party can obtain.
   *
   * Local storage cannot sign anything, so it returns url:null and the route streams the file
   * through the authenticated API instead (see the /file route in routes/fieldEvidence.js).
   */
  async function getSignedDownloadUrl(key, expiresInSeconds = DEFAULT_DOWNLOAD_TTL_SECONDS) {
    if (!key || typeof key !== 'string') {
      throw new TypeError('objectStorage.getSignedDownloadUrl: a key is required');
    }
    const expiresIn = clampTtl(expiresInSeconds);

    if (!storage.isRemote) {
      return { url: null, provider: 'local', expiresIn: 0, note: 'local storage streams through the API' };
    }

    const url = await storage.signedUrl(key, { expiresIn });
    return { url, provider: 's3', expiresIn };
  }

  /**
   * The probe behind GET /health's `storage` block.
   *
   * S3/MinIO: a HeadBucket, as the ops runbook asks for — it needs no listing permission, costs
   * nothing and answers "does this bucket exist and do these keys reach it". The older
   * checkAccess() (a one-key list) stays as the fallback for an injected client that has no
   * headBucket.
   *
   * Local: the uploads directory must exist and be writable, because that is the failure that
   * actually bites on a VPS with a full or read-only disk.
   */
  async function healthCheck({ timeoutMs = 5000 } = {}) {
    const checkedAt = new Date().toISOString();

    if (!storage.isRemote) {
      try {
        await fs.promises.access(storage.root, fs.constants.W_OK);
        return { ok: true, provider: 'local', bucket: null, checkedAt, note: 'writable uploads volume' };
      } catch (err) {
        return {
          ok: false,
          provider: 'local',
          bucket: null,
          checkedAt,
          reason: 'the uploads folder ' + (storage.root || '(unset)') + ' is not writable'
        };
      }
    }

    const startedAt = Date.now();
    try {
      if (typeof storage.headBucket === 'function') {
        await storage.headBucket({ timeoutMs });
      } else {
        await storage.checkAccess({ timeoutMs });
      }
      return {
        ok: true,
        provider: 's3',
        bucket,
        endpoint: env.S3_ENDPOINT || null,
        latencyMs: Date.now() - startedAt,
        checkedAt
      };
    } catch (err) {
      if (logger && typeof logger.error === 'function') {
        logger.error('storage health check failed:', describeError(err));
      }
      return {
        ok: false,
        provider: 's3',
        bucket,
        endpoint: env.S3_ENDPOINT || null,
        latencyMs: Date.now() - startedAt,
        checkedAt,
        reason: describeError(err)
      };
    }
  }

  return {
    provider,
    bucket,
    uploadBuffer,
    getSignedDownloadUrl,
    healthCheck,
    sha256Hex
  };
}

module.exports = {
  DEFAULT_DOWNLOAD_TTL_SECONDS,
  MIN_DOWNLOAD_TTL_SECONDS,
  MAX_DOWNLOAD_TTL_SECONDS,
  clampTtl,
  sha256Hex,
  createObjectStorage
};
