'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const { createObjectStorage, clampTtl, sha256Hex } = require('../services/objectStorage');
const { createS3Storage } = require('../storage');

/** A remote storage double: records writes, signs with a predictable URL. */
function remoteStorage() {
  const writes = [];
  return {
    writes,
    isRemote: true,
    bucket: 'evidence-bucket',
    async writeBuffer(buffer, key, options) {
      writes.push({ key, bytes: buffer.length, options });
      return key;
    },
    async signedUrl(key, options) {
      return 'https://minio.local/evidence-bucket/' + key + '?X-Amz-Expires=' + options.expiresIn;
    },
    async headBucket({ timeoutMs } = {}) {
      return { latencyMs: 1, timeoutMs };
    }
  };
}

const buffer = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x01]);

test('uploadBuffer returns the SHA-256 of the stored bytes', async () => {
  const storage = remoteStorage();
  const objectStorage = createObjectStorage({ storage });

  const result = await objectStorage.uploadBuffer({
    buffer,
    key: 'evidence/1/2/site_diary/a.jpg',
    contentType: 'image/jpeg',
    metadata: { 'project-id': '2' }
  });

  assert.equal(result.sha256, crypto.createHash('sha256').update(buffer).digest('hex'));
  assert.equal(result.bytes, buffer.length);
  assert.equal(result.provider, 's3');
  assert.equal(storage.writes.length, 1);
  assert.equal(storage.writes[0].options.contentType, 'image/jpeg');
  assert.deepEqual(storage.writes[0].options.metadata, { 'project-id': '2' });
});

test('uploadBuffer refuses an empty buffer or a missing key before writing', async () => {
  const storage = remoteStorage();
  const objectStorage = createObjectStorage({ storage });
  await assert.rejects(() => objectStorage.uploadBuffer({ buffer: Buffer.alloc(0), key: 'a' }), /non-empty/);
  await assert.rejects(() => objectStorage.uploadBuffer({ buffer, key: '' }), /key is required/);
  assert.equal(storage.writes.length, 0);
});

test('a signed URL is short-lived and clamped to the allowed window', async () => {
  const objectStorage = createObjectStorage({ storage: remoteStorage() });

  const normal = await objectStorage.getSignedDownloadUrl('evidence/x.jpg');
  assert.equal(normal.provider, 's3');
  assert.equal(normal.expiresIn, 900, 'default TTL is 15 minutes');
  assert.match(normal.url, /X-Amz-Expires=900/);

  assert.equal((await objectStorage.getSignedDownloadUrl('k', 5)).expiresIn, 60);
  assert.equal((await objectStorage.getSignedDownloadUrl('k', 999999)).expiresIn, 3600);
  assert.equal(clampTtl('abc'), 900);
  assert.equal(clampTtl(-1), 60);
});

test('local storage has no signed URL, so the API streams the file instead', async () => {
  const local = {
    isRemote: false,
    root: require('os').tmpdir(),
    async writeBuffer() {
      return 'key';
    }
  };
  const objectStorage = createObjectStorage({ storage: local });
  const signed = await objectStorage.getSignedDownloadUrl('evidence/x.jpg');
  assert.equal(signed.url, null);
  assert.equal(signed.provider, 'local');

  const health = await objectStorage.healthCheck();
  assert.equal(health.ok, true);
  assert.equal(health.provider, 'local');
});

test('healthCheck reports a failing bucket without throwing', async () => {
  const storage = remoteStorage();
  storage.headBucket = async () => {
    const err = new Error('denied');
    err.code = 'NoSuchBucket';
    throw err;
  };
  const objectStorage = createObjectStorage({ storage, logger: { error() {} } });
  const health = await objectStorage.healthCheck();
  assert.equal(health.ok, false);
  assert.equal(health.provider, 's3');
  assert.equal(health.reason, 'NoSuchBucket');
});

test('the S3 client sends a HeadBucket for the health probe', async () => {
  const sent = [];
  const sdk = {
    HeadBucketCommand: function HeadBucketCommand(input) {
      this.input = input;
      this.name = 'HeadBucketCommand';
    }
  };
  const client = {
    async send(command) {
      sent.push(command);
      return {};
    }
  };

  const storage = createS3Storage({
    config: { bucket: 'evidence-bucket', region: 'us-east-1', endpoint: 'http://minio:9000', forcePathStyle: true },
    sdk,
    client
  });

  const result = await storage.headBucket({ timeoutMs: 1000 });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].name, 'HeadBucketCommand');
  assert.equal(sent[0].input.Bucket, 'evidence-bucket');
  assert.ok(result.latencyMs >= 0);
  assert.equal(sha256Hex(Buffer.from('abc')), crypto.createHash('sha256').update('abc').digest('hex'));
});
