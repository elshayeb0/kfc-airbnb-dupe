import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allocateBookingRefund, refundableBalance } from '../dist/modules/payments/modification-balance.rules.js';
import { modificationDeadline, decideModificationSettlement } from '../dist/modules/flights/flight-modification.rules.js';

const at = seconds => new Date(Date.UTC(2030, 0, 1) + seconds * 1000);
const payment = (paymentId, capturedUsdMinor, obligatedRefundUsdMinor = 0, capturedAt = at(0)) =>
  ({ paymentId, capturedUsdMinor, obligatedRefundUsdMinor, capturedAt });

test('FLT-27 balances reserve completed and unresolved refunds and allocate only remaining captured funds', () => {
  const payments = [payment('original', 20000, 5000), payment('topup', 8000, 1000, at(10))];
  assert.equal(refundableBalance(payments), 22000);
  assert.deepEqual(allocateBookingRefund(payments, 9000), [
    { paymentId: 'topup', amountUsdMinor: 7000 },
    { paymentId: 'original', amountUsdMinor: 2000 },
  ]);
  assert.deepEqual(allocateBookingRefund(payments, 22000), [
    { paymentId: 'topup', amountUsdMinor: 7000 },
    { paymentId: 'original', amountUsdMinor: 15000 },
  ]);
  assert.deepEqual(allocateBookingRefund(payments, 0), []);
  assert.throws(() => allocateBookingRefund(payments, 22001), /exceeds/);
  assert.equal(payments[1].obligatedRefundUsdMinor, 1000);
});

test('FLT-27 allocation is deterministic, rejects corrupt balances and avoids unsafe arithmetic', () => {
  const payments = [payment('b', 200), payment('a', 100)];
  assert.deepEqual(allocateBookingRefund(payments, 150), [
    { paymentId: 'a', amountUsdMinor: 100 }, { paymentId: 'b', amountUsdMinor: 50 },
  ]);
  assert.deepEqual(allocateBookingRefund([...payments].reverse(), 150), allocateBookingRefund(payments, 150));
  for (const invalid of [
    [payment('a', 100), payment('a', 100)],
    [payment('a', 100, 101)], [payment('a', 0)],
    [payment('a', 1.5)], [payment('a', 10, -1)],
    [payment('a', 10, 0, new Date(NaN))],
    [payment('a', Number.MAX_SAFE_INTEGER), payment('b', 1)],
  ]) assert.throws(() => refundableBalance(invalid), RangeError);
  for (const invalid of [-1, 0.5, NaN, Infinity]) assert.throws(() => allocateBookingRefund(payments, invalid), RangeError);
  assert.deepEqual(allocateBookingRefund([payment('a', Number.MAX_SAFE_INTEGER)], Number.MAX_SAFE_INTEGER),
    [{ paymentId: 'a', amountUsdMinor: Number.MAX_SAFE_INTEGER }]);
});

test('FLT-27 replacement hold deadline never crosses either departure', () => {
  assert.equal(modificationDeadline(at(0), at(900), at(1000)).getTime(), at(600).getTime());
  assert.equal(modificationDeadline(at(0), at(300), at(1000)).getTime(), at(300).getTime());
  assert.equal(modificationDeadline(at(0), at(900), at(100)).getTime(), at(100).getTime());
  assert.throws(() => modificationDeadline(at(0), at(0), at(100)), RangeError);
  assert.throws(() => modificationDeadline(at(0), at(100), at(-1)), RangeError);
  assert.throws(() => modificationDeadline(new Date(NaN), at(100), at(200)), RangeError);
});

test('FLT-27 verified capture is required for a higher fare; invalidated or late success must compensate', () => {
  const facts = { differenceUsdMinor: 5000, deadline: at(600), now: at(100), factsStillValid: true, verifiedCapture: null };
  const capture = { amountUsdMinor: 5000, currency: 'USD', succeededAt: at(99) };
  assert.equal(decideModificationSettlement(facts), 'AwaitPayment');
  assert.equal(decideModificationSettlement({ ...facts, differenceUsdMinor: 0 }), 'ApplyWithoutAdditionalPayment');
  assert.equal(decideModificationSettlement({ ...facts, differenceUsdMinor: -5000 }), 'ApplyWithoutAdditionalPayment');
  assert.equal(decideModificationSettlement({ ...facts, verifiedCapture: capture }), 'ApplyVerifiedPayment');
  assert.equal(decideModificationSettlement({ ...facts, factsStillValid: false }), 'ReleaseReplacement');
  assert.equal(decideModificationSettlement({ ...facts, now: at(600) }), 'ReleaseReplacement');
  assert.equal(decideModificationSettlement({ ...facts, factsStillValid: false, verifiedCapture: capture }), 'CompensateVerifiedPayment');
  assert.equal(decideModificationSettlement({ ...facts, now: at(600), verifiedCapture: capture }), 'CompensateVerifiedPayment');
  assert.equal(decideModificationSettlement({ ...facts, now: at(601), verifiedCapture: { ...capture, succeededAt: at(600) } }), 'CompensateVerifiedPayment');
  for (const bad of [{ ...capture, amountUsdMinor: 4999 }, { ...capture, currency: 'EUR' }, { ...capture, succeededAt: at(101) }]) {
    assert.equal(decideModificationSettlement({ ...facts, verifiedCapture: bad }), 'ReconciliationRequired');
  }
  assert.equal(decideModificationSettlement({ ...facts, differenceUsdMinor: 0, verifiedCapture: capture }), 'ReconciliationRequired');
  assert.throws(() => decideModificationSettlement({ ...facts, differenceUsdMinor: 1.5 }), RangeError);
});
