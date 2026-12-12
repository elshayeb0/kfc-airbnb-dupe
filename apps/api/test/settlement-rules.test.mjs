import assert from 'node:assert/strict';
import test from 'node:test';
import { checkRefundInstruction, compensationReason, isTimelySuccess, nextRecoveryAttemptAt, notConfirmableContractViolation, policyRefundMinor, refundStatusFromProvider, stripeEventCategory } from '../dist/modules/payments/settlement-rules.js';
import { parseVerifiedStripeEvent } from '../dist/modules/payments/stripe-event.js';

const deadline = 1_900_000_600;
const instruction = {
  paymentId: '65f000000000000000000001', paymentIntentAttemptId: '65f000000000000000000002', bookingKind: 'Hotel', bookingId: '65f000000000000000000003',
  recipientId: '65f0000000000000000000aa', amountMinor: 10_000, currency: 'EGP', reason: 'ProviderCancellation', invalidationCause: null,
  policyBasis: { policyVersion: 4, remainingDays: null, refundPercentage: 100, quotedAt: new Date('2030-01-01T00:00:00Z') },
};

test('PAY-01/GEN-11 only a provider success strictly before the original deadline is timely', () => {
  assert.equal(isTimelySuccess(new Date((deadline - 1) * 1000), deadline), true);
  assert.equal(isTimelySuccess(new Date(deadline * 1000 - 1), deadline), true);
  assert.equal(isTimelySuccess(new Date(deadline * 1000), deadline), false);
  assert.equal(isTimelySuccess(new Date((deadline + 1) * 1000), deadline), false);
});

test('PAY-03/PAY-04 tier refunds round half-up to EGP cents and full refunds stay exact', () => {
  assert.equal(policyRefundMinor(100_000, 50), 50_000);
  assert.equal(policyRefundMinor(90_000, 50), 45_000);
  assert.equal(policyRefundMinor(48_251, 100), 48_251);
  assert.equal(policyRefundMinor(48_251, 50), 24_126);
  assert.equal(policyRefundMinor(48_250, 50), 24_125);
  assert.equal(policyRefundMinor(999, 33.33), 333);
  assert.equal(policyRefundMinor(1, 50), 1);
  assert.equal(policyRefundMinor(Number.MAX_SAFE_INTEGER, 100), Number.MAX_SAFE_INTEGER);
  for (const bad of [-1, 100.5, 12.345, Number.NaN]) assert.throws(() => policyRefundMinor(1_000, bad), RangeError);
  assert.throws(() => policyRefundMinor(0, 50), RangeError);
});

test('PAY-03 refund status and compensation reasons follow verified provider state only', () => {
  assert.equal(refundStatusFromProvider('succeeded'), 'Refunded');
  assert.equal(refundStatusFromProvider('failed'), 'Failed');
  assert.equal(refundStatusFromProvider('canceled'), 'Failed');
  assert.equal(refundStatusFromProvider('pending'), 'Pending');
  assert.equal(refundStatusFromProvider('requires_action'), 'Pending');
  assert.equal(compensationReason('HoldInvalidated'), 'InvalidatedBookingPayment');
  assert.equal(compensationReason('HoldExpired'), 'ExpiredBookingPayment');
  assert.equal(compensationReason('LateSuccess'), 'ExpiredBookingPayment');
  assert.deepEqual([1, 2, 3, 10].map(count => nextRecoveryAttemptAt(new Date(0), count).getTime() / 1000), [30, 60, 120, 900]);
});

test('PAY-03 refund instructions must be positive, EGP, within the paid amount and match the accepted policy', () => {
  assert.deepEqual(checkRefundInstruction(instruction, 10_000), { valid: true });
  assert.deepEqual(checkRefundInstruction({ ...instruction, reason: 'UserCancellation', amountMinor: 5_000, policyBasis: { ...instruction.policyBasis, refundPercentage: 50, remainingDays: 10 } }, 10_000), { valid: true });
  for (const [change, message] of [
    [{ amountMinor: 0 }, /positive/], [{ amountMinor: 10_001 }, /exceed/], [{ currency: 'EUR' }, /EGP/], [{ amountMinor: 9_999 }, /full paid amount/],
    [{ reason: 'UserCancellation', amountMinor: 4_000, policyBasis: { ...instruction.policyBasis, refundPercentage: 50 } }, /tier/],
    [{ reason: 'InvalidatedBookingPayment' }, /invalidation cause/], [{ invalidationCause: 'FlightCancelled' }, /invalidation cause/],
  ]) {
    const result = checkRefundInstruction({ ...instruction, ...change }, 10_000);
    assert.equal(result.valid, false);
    assert.match(result.reason, message);
  }
});

test('PAY-01/03 Stripe events are parsed from verified bytes and categorized without trusting status fields', () => {
  const event = { id: 'evt_1', type: 'payment_intent.succeeded', created: 1_900_000_100, livemode: false, data: { object: { id: 'pi_1', object: 'payment_intent', status: 'succeeded', amount: 1 } } };
  assert.deepEqual(parseVerifiedStripeEvent(Buffer.from(JSON.stringify(event))), { id: 'evt_1', type: 'payment_intent.succeeded', createdAt: new Date(1_900_000_100_000), objectType: 'payment_intent', objectId: 'pi_1', livemode: false });
  for (const bad of ['not json', '[]', JSON.stringify({ ...event, id: 'pi_1' }), JSON.stringify({ ...event, created: '1' }), JSON.stringify({ ...event, data: {} }), JSON.stringify({ ...event, data: { object: { id: '../x', object: 'refund' } } })]) {
    assert.throws(() => parseVerifiedStripeEvent(Buffer.from(bad)), error => error.getStatus() === 400 && error.getResponse().code === 'STRIPE_EVENT_INVALID');
  }
  assert.equal(stripeEventCategory('payment_intent.payment_failed', 'payment_intent'), 'PaymentIntent');
  assert.equal(stripeEventCategory('refund.updated', 'refund'), 'Refund');
  assert.equal(stripeEventCategory('charge.refund.updated', 'refund'), 'Refund');
  assert.equal(stripeEventCategory('charge.succeeded', 'charge'), 'Ignored');
  assert.equal(stripeEventCategory('payment_intent.succeeded', 'charge'), 'Ignored');
});

test('PAY-01/GEN-11 owner outcome contract: unconfirmable reasons compensate without inventing a cause', () => {
  assert.equal(compensationReason('ClaimsUnavailable'), 'UnconfirmableBookingPayment');
  assert.equal(compensationReason('PolicyNotAccepted'), 'UnconfirmableBookingPayment');
  assert.equal(compensationReason('NotPendingPayment'), 'ExpiredBookingPayment');
  assert.equal(compensationReason('LateSuccess'), 'ExpiredBookingPayment');
  assert.equal(notConfirmableContractViolation('HoldInvalidated', 'ProviderDeactivated'), null);
  assert.equal(notConfirmableContractViolation('HoldInvalidated', null), 'invalidation_cause_missing');
  assert.equal(notConfirmableContractViolation('ClaimsUnavailable', null), null);
  assert.equal(notConfirmableContractViolation('ClaimsUnavailable', 'ProviderDeactivated'), 'unexpected_invalidation_cause');
  assert.equal(notConfirmableContractViolation('PolicyNotAccepted', null), null);
  assert.equal(notConfirmableContractViolation('LateSuccess', null), null);
});
