import assert from 'node:assert/strict';
import test from 'node:test';
import { assessPaymentEligibility, decideAttemptAction, paymentStatusView, providerCreateKey } from '../dist/modules/payments/payment-rules.js';

const deadline = 1_900_000_600;
const facts = {
  bookingKind: 'Flight', bookingId: '65f000000000000000000001', ownerId: '65f0000000000000000000aa', status: 'PendingPayment',
  currency: 'EGP', totalMinor: 25_000, holdExpiresAtEpochSeconds: deadline, invalidated: false, policyFingerprint: 'fp-1', policyAcceptedAt: '2030-03-17T17:00:00.000Z',
};

test('PAY-01/02/04 eligibility derives EGP amount and deadline from booking facts and closes exactly at the original deadline', () => {
  assert.deepEqual(assessPaymentEligibility(facts, facts.ownerId, deadline - 1),
    { eligible: true, amountMinor: 25_000, currency: 'EGP', holdExpiresAt: new Date(deadline * 1000) });
  assert.deepEqual(assessPaymentEligibility(facts, facts.ownerId, deadline), { eligible: false, reason: 'HoldExpired' });
  assert.deepEqual(assessPaymentEligibility(facts, '65f0000000000000000000bb', deadline - 1), { eligible: false, reason: 'NotBookingOwner' });
  assert.deepEqual(assessPaymentEligibility({ ...facts, policyAcceptedAt: null }, facts.ownerId, deadline - 1), { eligible: false, reason: 'PolicyNotAccepted' });
  assert.deepEqual(assessPaymentEligibility({ ...facts, invalidated: true }, facts.ownerId, deadline - 1), { eligible: false, reason: 'BookingInvalidated' });
  assert.deepEqual(assessPaymentEligibility({ ...facts, status: 'Expired' }, facts.ownerId, deadline - 1), { eligible: false, reason: 'BookingNotPendingPayment' });
  assert.deepEqual(assessPaymentEligibility({ ...facts, currency: 'USD' }, facts.ownerId, deadline - 1), { eligible: false, reason: 'InvalidBookingCurrency' });
  assert.deepEqual(assessPaymentEligibility({ ...facts, totalMinor: 10.5 }, facts.ownerId, deadline - 1), { eligible: false, reason: 'InvalidBookingTotal' });
});

test('PAY-01 attempt decisions reconcile the same intent and replace only a verified cancellation', () => {
  assert.equal(decideAttemptAction({ stripePaymentIntentId: null, stripeStatus: null }), 'CreateWithStoredKey');
  assert.equal(decideAttemptAction({ stripePaymentIntentId: 'pi_1', stripeStatus: 'requires_payment_method' }), 'ReconcileExisting');
  assert.equal(decideAttemptAction({ stripePaymentIntentId: 'pi_1', stripeStatus: 'canceled' }), 'ReplaceCancelled');
  assert.equal(decideAttemptAction({ stripePaymentIntentId: 'pi_1', stripeStatus: 'succeeded' }), 'AlreadySucceeded');
  assert.equal(providerCreateKey('abc', 2), 'payment-intent:abc:2');
  assert.throws(() => providerCreateKey('abc', 0), RangeError);
  assert.equal(paymentStatusView('Pending', { stripeStatus: 'requires_payment_method', lastAttemptOutcome: 'Failed' }), 'Failed');
  assert.equal(paymentStatusView('Pending', { stripeStatus: 'canceled', lastAttemptOutcome: 'Pending' }), 'Cancelled');
  assert.equal(paymentStatusView('Pending', null), 'Pending');
});

test('PAY-01 a stored provider key is resendable only inside the 23-hour window below Stripe\'s 24-hour minimum retention', async () => {
  const { mayResendProviderKey, PROVIDER_KEY_SAFE_RESEND_MILLISECONDS } = await import('../dist/modules/payments/payment-rules.js');
  const first = new Date('2030-01-01T00:00:00Z');
  assert.equal(PROVIDER_KEY_SAFE_RESEND_MILLISECONDS, 23 * 3_600_000);
  assert.equal(mayResendProviderKey(first, new Date(first.getTime() + PROVIDER_KEY_SAFE_RESEND_MILLISECONDS - 1)), true);
  assert.equal(mayResendProviderKey(first, new Date(first.getTime() + PROVIDER_KEY_SAFE_RESEND_MILLISECONDS)), false);
  assert.equal(mayResendProviderKey(first, new Date(first.getTime() + 24 * 3_600_000)), false);
});
