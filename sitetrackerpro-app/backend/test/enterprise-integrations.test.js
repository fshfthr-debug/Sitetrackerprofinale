'use strict';

// The parts of the enterprise integrations that can be tested without a server: URL validation,
// the event subscription rules, the signature a receiver checks, and the Fayda hash. These are
// the places where a quiet mistake would either send a secret to the wrong place or let a payload
// be replayed, so they are pinned here.

const test = require('node:test');
const assert = require('node:assert');

const {
  isHttpUrl,
  normaliseEvents,
  signatureFor,
  hashFaydaId,
  maskSecret,
  publicEndpoint,
  WEBHOOK_EVENTS
} = require('../enterprise-integrations');

test('only a real http(s) endpoint is accepted', () => {
  assert.equal(isHttpUrl('https://example.com/hooks'), true);
  assert.equal(isHttpUrl('http://localhost:4000/hook'), true);
  assert.equal(isHttpUrl('http://127.0.0.1/hook'), true);
  // A plain-http public address would carry the signed payload in clear text.
  assert.equal(isHttpUrl('http://example.com/hooks'), false);
  assert.equal(isHttpUrl('javascript:alert(1)'), false);
  assert.equal(isHttpUrl('file:///etc/passwd'), false);
  assert.equal(isHttpUrl(''), false);
  assert.equal(isHttpUrl('not a url'), false);
});

test('an empty list means all events, and an unknown name is refused', () => {
  assert.deepEqual(normaliseEvents([]), []);
  assert.deepEqual(normaliseEvents(''), []);
  assert.deepEqual(normaliseEvents(['takeoff.imported']), ['takeoff.imported']);
  assert.deepEqual(normaliseEvents('takeoff.imported,webhook.test'), ['takeoff.imported', 'webhook.test']);
  // A duplicate is stored once.
  assert.deepEqual(normaliseEvents(['webhook.test', 'webhook.test']), ['webhook.test']);
  assert.throws(() => normaliseEvents(['takeoff.removed']), /Unknown event/);
});

test('the signature covers the timestamp and the exact body', () => {
  const secret = 'whsec_test';
  const body = '{"event":"takeoff.imported"}';
  const one = signatureFor(secret, 1700000000, body);
  assert.match(one, /^[0-9a-f]{64}$/);
  assert.equal(one, signatureFor(secret, 1700000000, body));
  // A replay with a new timestamp, a changed byte, or another secret does not match.
  assert.notEqual(one, signatureFor(secret, 1700000001, body));
  assert.notEqual(one, signatureFor(secret, 1700000000, body + ' '));
  assert.notEqual(one, signatureFor('whsec_other', 1700000000, body));
});

test('a Fayda ID is stored as a salted hash, never as the number', () => {
  const id = '1234567890123';
  const one = hashFaydaId(id, 'salt-one');
  assert.match(one, /^[0-9a-f]{64}$/);
  assert.equal(one, hashFaydaId(id, 'salt-one'));
  // Another salt means another hash, so two projects cannot be joined on the ID alone.
  assert.notEqual(one, hashFaydaId(id, 'salt-two'));
  assert.equal(one.includes(id), false);
});

test('the endpoint a screen sees hides the signing secret', () => {
  const row = {
    id: 4,
    url: 'https://example.com/hook',
    description: 'Finance',
    events: ['takeoff.imported'],
    active: true,
    secret: 'whsec_abcdefghijklmnopqrstuvwxyz',
    created_at: '2026-12-12T00:00:00.000Z',
    last_delivery_at: null,
    last_status: 200
  };
  const seen = publicEndpoint(row);
  assert.equal(seen.secretHint, 'whsec_ab••••wxyz');
  assert.equal(JSON.stringify(seen).includes('abcdefghijklmnop'), false);
  assert.equal(seen.lastStatus, 200);
  assert.equal(maskSecret('short'), '••••');
});

test('the event list is the documented one', () => {
  assert.deepEqual([...WEBHOOK_EVENTS].sort(), [
    'certificate.created',
    'evidence.stored',
    'payment_risk.created',
    'takeoff.imported',
    'webhook.test'
  ]);
});
