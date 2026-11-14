import assert from 'node:assert/strict';
import test from 'node:test';
import { deriveDayDate } from '../dist/modules/itineraries/itinerary-rules.js';

test('ITN-05/08: day dates derive from the start date and the 1-based position', () => {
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