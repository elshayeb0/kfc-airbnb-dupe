import assert from 'node:assert/strict';
import test from 'node:test';
import { countriesRemovedWhileInUse, creationRecordExpiry, decideItineraryCreation, deriveDayDate, isExactDayPermutation, itineraryCreationFingerprint } from '../dist/modules/itineraries/itinerary-rules.js';test('ITN-05/08: day dates derive from the start date and the 1-based position', () => {
  assert.equal(deriveDayDate('2026-12-01', 1), '2026-12-01');
  assert.equal(deriveDayDate('2026-12-01', 2), '2026-12-02');
  assert.equal(deriveDayDate('2026-12-01', 10), '2026-12-10');
});

test('ITN-05: dates cross month, year, leap-day and daylight-saving boundaries correctly', () => {
  assert.equal(deriveDayDate('2026-01-31', 2), '2026-02-01');
  assert.equal(deriveDayDate('2026-12-31', 2), '2027-01-01');
  assert.equal(deriveDayDate('2026-02-28', 2), '2026-03-01');
  assert.equal(deriveDayDate('2028-02-28', 2), '2028-02-29');
  assert.equal(deriveDayDate('2028-02-28', 3), '2028-03-01');
  assert.equal(deriveDayDate('2026-03-28', 3), '2026-03-30');
});

test('ITN-05: the sixtieth day is the last one allowed', () => {
  assert.equal(deriveDayDate('2026-01-01', 60), '2026-03-01');
  assert.throws(() => deriveDayDate('2026-01-01', 61), RangeError);
});

test('ITN-05: invalid positions are rejected', () => {
  for (const position of [0, -1, 1.5, Number.NaN, 61]) {
    assert.throws(() => deriveDayDate('2026-01-01', position), RangeError);
  }
});

test('ITN-01: invalid start dates are rejected', () => {
  for (const startDate of ['', 'tomorrow', '2026-1-1', '2026-13-01', '2026-02-30', '2026-02-29', '2026-12-01T00:00:00Z']) {
    assert.throws(() => deriveDayDate(startDate, 1), RangeError);
  }
});


test('ITN-08: a reorder must list every current day ID exactly once', () => {
  const current = ['a1', 'b2', 'c3'];
  assert.equal(isExactDayPermutation(current, ['a1', 'b2', 'c3']), true);
  assert.equal(isExactDayPermutation(current, ['c3', 'a1', 'b2']), true);
  assert.equal(isExactDayPermutation(current, ['a1', 'b2']), false);
  assert.equal(isExactDayPermutation(current, ['a1', 'b2', 'c3', 'd4']), false);
  assert.equal(isExactDayPermutation(current, ['a1', 'a1', 'b2']), false);
  assert.equal(isExactDayPermutation(current, ['a1', 'b2', 'z9']), false);
  assert.equal(isExactDayPermutation([], []), true);
});

test('ITN-05: removing a country that a day still uses is detected', () => {
  assert.deepEqual(countriesRemovedWhileInUse(['EG', 'FR'], ['EG', 'EG', 'FR']), []);
  assert.deepEqual(countriesRemovedWhileInUse(['EG'], ['EG', 'FR', 'FR']), ['FR']);
  assert.deepEqual(countriesRemovedWhileInUse(['JP'], []), []);
  assert.deepEqual(countriesRemovedWhileInUse(['EG'], ['FR', 'DE', 'FR']), ['DE', 'FR']);
});


test('ITN-01: the creation fingerprint ignores country order and title padding but not real changes', () => {
  const base = { title: 'Cairo trip', countryCodes: ['EG', 'FR'], startDate: '2026-12-01' };
  const fingerprint = itineraryCreationFingerprint(base);
  assert.match(fingerprint, /^[0-9a-f]{64}$/);
  assert.equal(itineraryCreationFingerprint({ ...base, countryCodes: ['FR', 'EG'] }), fingerprint);
  assert.equal(itineraryCreationFingerprint({ ...base, title: '  Cairo trip ' }), fingerprint);
  assert.notEqual(itineraryCreationFingerprint({ ...base, title: 'Cairo trips' }), fingerprint);
  assert.notEqual(itineraryCreationFingerprint({ ...base, countryCodes: ['EG'] }), fingerprint);
  assert.notEqual(itineraryCreationFingerprint({ ...base, startDate: '2026-12-02' }), fingerprint);
});

test('ITN-01: creation records are kept for exactly thirty days of server time', () => {
  assert.equal(creationRecordExpiry(new Date('2026-11-15T10:00:00Z')).toISOString(), '2026-12-15T10:00:00.000Z');
  assert.equal(creationRecordExpiry(new Date('2026-02-01T00:00:00Z')).toISOString(), '2026-03-03T00:00:00.000Z');
});

test('ITN-01: a creation retry follows the approved idempotency outcomes', () => {
  const now = new Date('2026-11-15T10:00:00Z');
  const record = { fingerprint: 'same', expiresAt: new Date('2026-12-15T10:00:00Z'), itineraryId: 'a1' };
  assert.deepEqual(decideItineraryCreation(null, 'same', false, now), { kind: 'Create' });
  assert.deepEqual(decideItineraryCreation(record, 'same', true, now), { kind: 'ReturnExisting', itineraryId: 'a1' });
  assert.deepEqual(decideItineraryCreation(record, 'changed', true, now), { kind: 'Conflict' });
  assert.deepEqual(decideItineraryCreation(record, 'changed', false, now), { kind: 'Conflict' });
  assert.deepEqual(decideItineraryCreation(record, 'same', false, now), { kind: 'Gone' });
});

test('ITN-01: an expired record no longer guarantees deduplication', () => {
  const record = { fingerprint: 'same', expiresAt: new Date('2026-12-15T10:00:00Z'), itineraryId: 'a1' };
  assert.deepEqual(decideItineraryCreation(record, 'same', true, new Date('2026-12-15T09:59:59.999Z')), { kind: 'ReturnExisting', itineraryId: 'a1' });
  assert.deepEqual(decideItineraryCreation(record, 'same', true, new Date('2026-12-15T10:00:00Z')), { kind: 'Create' });
  assert.deepEqual(decideItineraryCreation(record, 'changed', false, new Date('2027-01-01T00:00:00Z')), { kind: 'Create' });
});