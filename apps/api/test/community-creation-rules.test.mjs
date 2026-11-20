import assert from 'node:assert/strict';
import test from 'node:test';
import { creationRecordExpiry, creationRecordRetentionDays, decidePostCreation, postCreationFingerprint } from '../dist/modules/community/post-creation-rules.js';

const input = { title: 'Rome in winter', body: 'Colosseum at dawn.', tags: ['rome', 'winter'], publicationStatus: 'Draft' };
const now = new Date('2026-11-18T10:00:00Z');
const record = (overrides) => ({ fingerprint: postCreationFingerprint(input), expiresAt: new Date('2026-12-01T00:00:00Z'), postId: 'a'.repeat(24), ...overrides });

test('BLG-01: the creation fingerprint ignores tag order but not real changes', () => {
  const fingerprint = postCreationFingerprint(input);
  assert.match(fingerprint, /^[0-9a-f]{64}$/);
  assert.equal(postCreationFingerprint({ ...input, tags: ['winter', 'rome'] }), fingerprint);
  assert.notEqual(postCreationFingerprint({ ...input, title: 'Rome in summer' }), fingerprint);
  assert.notEqual(postCreationFingerprint({ ...input, body: 'Different body.' }), fingerprint);
  assert.notEqual(postCreationFingerprint({ ...input, tags: ['rome'] }), fingerprint);
  assert.notEqual(postCreationFingerprint({ ...input, publicationStatus: 'Published' }), fingerprint);
});

test('BLG-01: creation records are kept for exactly thirty days of server time', () => {
  assert.equal(creationRecordRetentionDays, 30);
  const expiry = creationRecordExpiry(now);
  assert.equal(expiry.getTime() - now.getTime(), 30 * 24 * 60 * 60 * 1000);
});

test('BLG-01: a creation retry follows the approved idempotency outcomes', () => {
  const same = postCreationFingerprint(input);
  assert.deepEqual(decidePostCreation(null, same, false, now), { kind: 'Create' });
  assert.deepEqual(decidePostCreation(record({}), same, true, now), { kind: 'ReturnExisting', postId: 'a'.repeat(24) });
  assert.deepEqual(decidePostCreation(record({}), same, false, now), { kind: 'Gone' });
  const changed = postCreationFingerprint({ ...input, title: 'Another title' });
  assert.deepEqual(decidePostCreation(record({}), changed, true, now), { kind: 'Conflict' });
  assert.deepEqual(decidePostCreation(record({}), changed, false, now), { kind: 'Conflict' });
});

test('BLG-01: an expired record no longer guarantees deduplication', () => {
  const same = postCreationFingerprint(input);
  assert.deepEqual(decidePostCreation(record({ expiresAt: new Date('2026-11-18T09:59:59Z') }), same, true, now), { kind: 'Create' });
  assert.deepEqual(decidePostCreation(record({ expiresAt: now }), same, false, now), { kind: 'Create' });
});