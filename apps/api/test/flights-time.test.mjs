import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveLocalFlightTime, utcToLocalFlightTime } from '../dist/modules/flights/flights.time.js';

const rejects = (action, status, code) => assert.throws(action, error => error.getStatus?.() === status && error.getResponse().code === code);

test('FLT-03 converts an ordinary airport-local time to UTC', () => {
  const cairo = resolveLocalFlightTime({ date: '2026-01-15', time: '10:00', utcOffset: null }, 'Africa/Cairo');
  assert.equal(cairo.instant.toISOString(), '2026-01-15T08:00:00.000Z');
  assert.equal(cairo.offsetMinutes, 120);
  const dubai = resolveLocalFlightTime({ date: '2026-07-01', time: '23:30', utcOffset: '+04:00' }, 'Asia/Dubai');
  assert.equal(dubai.instant.toISOString(), '2026-07-01T19:30:00.000Z');
});

test('FLT-03 rejects times inside a daylight-saving gap', () => {
  rejects(() => resolveLocalFlightTime({ date: '2026-03-08', time: '02:30', utcOffset: null }, 'America/New_York'), 400, 'NONEXISTENT_LOCAL_TIME');
  rejects(() => resolveLocalFlightTime({ date: '2026-03-29', time: '01:30', utcOffset: null }, 'Europe/London'), 400, 'NONEXISTENT_LOCAL_TIME');
});

test('FLT-03 requires an explicit matching offset for a repeated local time', () => {
  rejects(() => resolveLocalFlightTime({ date: '2026-11-01', time: '01:30', utcOffset: null }, 'America/New_York'), 400, 'AMBIGUOUS_LOCAL_TIME');
  assert.equal(resolveLocalFlightTime({ date: '2026-11-01', time: '01:30', utcOffset: '-04:00' }, 'America/New_York').instant.toISOString(), '2026-11-01T05:30:00.000Z');
  assert.equal(resolveLocalFlightTime({ date: '2026-11-01', time: '01:30', utcOffset: '-05:00' }, 'America/New_York').instant.toISOString(), '2026-11-01T06:30:00.000Z');
  rejects(() => resolveLocalFlightTime({ date: '2026-11-01', time: '01:30', utcOffset: '+01:00' }, 'America/New_York'), 400, 'UTC_OFFSET_MISMATCH');
  rejects(() => resolveLocalFlightTime({ date: '2026-01-15', time: '10:00', utcOffset: '+05:00' }, 'Africa/Cairo'), 400, 'UTC_OFFSET_MISMATCH');
});

test('FLT-03 rejects impossible dates, times, offsets and time zones', () => {
  rejects(() => resolveLocalFlightTime({ date: '2026-02-30', time: '10:00', utcOffset: null }, 'Africa/Cairo'), 400, 'INVALID_LOCAL_TIME');
  rejects(() => resolveLocalFlightTime({ date: '2026-02-10', time: '24:00', utcOffset: null }, 'Africa/Cairo'), 400, 'INVALID_LOCAL_TIME');
  rejects(() => resolveLocalFlightTime({ date: '2026-02-10', time: '10:00', utcOffset: '2h' }, 'Africa/Cairo'), 400, 'INVALID_UTC_OFFSET');
  rejects(() => resolveLocalFlightTime({ date: '2026-02-10', time: '10:00', utcOffset: null }, 'Mars/Base'), 422, 'INVALID_TIME_ZONE');
});

test('GEN-06 shows stored instants in airport-local time with the right offset', () => {
  assert.deepEqual(utcToLocalFlightTime(new Date('2026-11-01T05:30:00Z'), 'America/New_York'), { date: '2026-11-01', time: '01:30', utcOffset: '-04:00' });
  assert.deepEqual(utcToLocalFlightTime(new Date('2026-11-01T06:30:00Z'), 'America/New_York'), { date: '2026-11-01', time: '01:30', utcOffset: '-05:00' });
  assert.deepEqual(utcToLocalFlightTime(new Date('2026-01-15T08:00:00Z'), 'Africa/Cairo'), { date: '2026-01-15', time: '10:00', utcOffset: '+02:00' });
});