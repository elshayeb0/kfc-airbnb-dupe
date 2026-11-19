import assert from 'node:assert/strict';
import { test } from 'node:test';
import { convertToMinorUnits, formatMinorUnits, isStorableDecimal, parseDecimal } from '../dist/modules/itineraries/budget-math.js';
import { nextCalendarDate, summarizeBudget } from '../dist/modules/itineraries/budget-summary.js';

const one = parseDecimal('1');

test('ITN-14: contract decimals parse exactly and reject signs, exponents, leading zeros and unstorable lengths', () => {
  assert.deepEqual(parseDecimal('12.50'), { digits: 1250n, scale: 2 });
  assert.deepEqual(parseDecimal('0'), { digits: 0n, scale: 0 });
  for (const bad of ['-1', '+1', '1e3', '01', '.5', '1.', '', ' 1']) {
    assert.equal(isStorableDecimal(bad), false, bad);
    assert.throws(() => parseDecimal(bad), RangeError);
  }
  assert.equal(isStorableDecimal('9'.repeat(34)), true);
  assert.equal(isStorableDecimal('9'.repeat(35)), false);
});

test('ITN-14/ITN-18: one entry converts exactly and rounds half-up once to the target minor unit', () => {
  assert.equal(convertToMinorUnits(parseDecimal('12.345'), one, one, 2), 1235n);
  assert.equal(convertToMinorUnits(parseDecimal('12.344'), one, one, 2), 1234n);
  assert.equal(convertToMinorUnits(parseDecimal('100'), parseDecimal('48.5'), one, 2), 206n);
  assert.equal(convertToMinorUnits(parseDecimal('1.005'), one, parseDecimal('48.5'), 2), 4874n);
  assert.equal(convertToMinorUnits(parseDecimal('10'), parseDecimal('0.5'), parseDecimal('50'), 0), 1000n);
  assert.throws(() => convertToMinorUnits(one, parseDecimal('0'), one, 2), RangeError);
});

test('ITN-14: minor units format with exactly the currency fraction digits', () => {
  assert.equal(formatMinorUnits(5n, 2), '0.05');
  assert.equal(formatMinorUnits(0n, 2), '0.00');
  assert.equal(formatMinorUnits(123456n, 3), '123.456');
  assert.equal(formatMinorUnits(1234n, 0), '1234');
  assert.throws(() => formatMinorUnits(-1n, 2), RangeError);
});

test('ITN-09/ITN-14: totals count each entry once by category, day and consecutive-city group', () => {
  const days = [
    { id: 'd1', cityId: 'cairo', date: '2026-12-30' },
    { id: 'd2', cityId: 'cairo', date: '2026-12-31' },
    { id: 'd3', cityId: 'paris', date: '2027-01-01' },
    { id: 'd4', cityId: 'cairo', date: '2027-01-02' },
  ];
  const entries = [
    { dayId: 'd1', category: 'Food', minorUnits: 1000n },
    { dayId: 'd2', category: 'Activities', minorUnits: 250n },
    { dayId: 'd3', category: 'IntercityTransport', minorUnits: 5000n },
    { dayId: 'd4', category: 'Food', minorUnits: 1n },
    { dayId: 'gone', category: 'Food', minorUnits: 999n },
  ];
  const summary = summarizeBudget(days, entries, 2);
  assert.deepEqual(summary.categories, [
    { category: 'Food', amount: '10.01' }, { category: 'Accommodation', amount: '0.00' }, { category: 'LocalTransport', amount: '0.00' },
    { category: 'Activities', amount: '2.50' }, { category: 'IntercityTransport', amount: '50.00' },
  ]);
  assert.equal(summary.total, '62.51');
  assert.deepEqual(summary.days.map(day => [day.dayId, day.date, day.total]), [['d1', '2026-12-30', '10.00'], ['d2', '2026-12-31', '2.50'], ['d3', '2027-01-01', '50.00'], ['d4', '2027-01-02', '0.01']]);
  assert.deepEqual(summary.cityGroups, [
    { firstDayId: 'd1', lastDayId: 'd2', cityId: 'cairo', dayCount: 2, checkInDate: '2026-12-30', checkOutDate: '2027-01-01', total: '12.50' },
    { firstDayId: 'd3', lastDayId: 'd3', cityId: 'paris', dayCount: 1, checkInDate: '2027-01-01', checkOutDate: '2027-01-02', total: '50.00' },
    { firstDayId: 'd4', lastDayId: 'd4', cityId: 'cairo', dayCount: 1, checkInDate: '2027-01-02', checkOutDate: '2027-01-03', total: '0.01' },
  ]);
  assert.deepEqual(summarizeBudget([], [], 2), { categories: summary.categories.map(item => ({ ...item, amount: '0.00' })), days: [], cityGroups: [], total: '0.00' });
  assert.equal(nextCalendarDate('2028-02-28'), '2028-02-29');
});
