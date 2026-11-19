import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import adminBooking from '../dist/modules/accounts/admin-booking-query.js';

test('ACC-17 validates and normalizes inclusive administrative booking filters', () => {
  const { parseAdminBookingQuery } = adminBooking;
  const input = { page: '2', type: 'Hotel', status: 'Confirmed', fromDate: '2028-02-29', toDate: '2028-02-29' };
  const before = structuredClone(input);
  assert.deepEqual(parseAdminBookingQuery(input), { page: 2, type: 'Hotel', status: 'Confirmed', fromDate: '2028-02-29', toDate: '2028-02-29' });
  assert.deepEqual(input, before);
  assert.deepEqual(parseAdminBookingQuery({}), { page: 1, type: null, status: null, fromDate: null, toDate: null });
  assert.equal(parseAdminBookingQuery({ type: 'Flight', status: 'Expired', fromDate: '2027-01-01' }).toDate, null);
  for (const invalid of [
    { page: true }, { page: '0' }, { page: '1.5' }, { page: '9007199254740992' }, { page: '' },
    { type: 'Train' }, { status: 'Paid' }, { fromDate: '2027-02-29' }, { toDate: '2028-13-01' },
    { fromDate: '2028-01-02', toDate: '2028-01-01' }, { fromDate: null }, { extra: 'value' },
  ]) assert.throws(() => parseAdminBookingQuery(invalid), error => error.getStatus() === 400 && Array.isArray(error.getResponse().fieldErrors), JSON.stringify(invalid));
  assert.throws(() => parseAdminBookingQuery({ fromDate: '2028-01-02', toDate: '2028-01-01' }), error => error.getResponse().fieldErrors.some(item => item.field === 'fromDate'));
  for (const invalid of [null, [], 'page=1']) assert.throws(() => parseAdminBookingQuery(invalid), error => error.getStatus() === 400);
});
