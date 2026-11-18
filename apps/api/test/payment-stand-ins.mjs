import assert from 'node:assert/strict';
import mongoose from 'mongoose';

/*
 * TEST-ONLY STAND-IN for the Flights/Hotels payment-facing booking operations (proposal, not approved).
 * It exists only under test/ and is never registered by the application, which uses the fail-closed
 * UnavailablePaymentBookingSource. Real booking integration is NOT tested by any scenario using it.
 */

const flightPolicy = { version: 3, tiers: [{ daysBefore: 7, refundPercentage: 100 }, { daysBefore: 1, refundPercentage: 50 }] };
const baggagePolicy = { version: 2, extraBagUnitPriceUsdMinor: 4_500, maxExtraBagCount: 2 };
const hotelPolicy = { version: 5, timeZone: 'Africa/Cairo', checkInTime: '14:00', checkOutTime: '12:00', tiers: [{ daysBefore: 3, refundPercentage: 100 }] };

/** `ownerClock` simulates the owning domain's own server clock: acceptance time is never taken from the caller. */
export function createStandInBookings(ownerClock, defaultOwnerId) {
  const facts = new Map();
  const key = (kind, bookingId) => `${kind}:${bookingId}`;
  return {
    facts,
    hold(overrides) {
      const record = {
        bookingKind: 'Flight', bookingId: new mongoose.Types.ObjectId().toHexString(), ownerId: defaultOwnerId, status: 'PendingPayment', totalUsdMinor: 48_250,
        holdExpiresAtEpochSeconds: Math.floor(ownerClock.now().getTime() / 1000) + 600, invalidated: false, policyFingerprint: 'policy-fp-1',
        policyAcceptedAt: '2030-03-17T17:46:41.000Z', ...overrides,
      };
      facts.set(key(record.bookingKind, record.bookingId), record);
      return record;
    },
    update(record, changes) { facts.set(key(record.bookingKind, record.bookingId), { ...facts.get(key(record.bookingKind, record.bookingId)), ...changes }); },
    async readPaymentBookingFacts(kind, bookingId, scope) {
      assert.ok(scope, 'owning booking reads must receive the shared transaction scope');
      return facts.get(key(kind, bookingId)) ?? null;
    },
    async readHeldPolicies(kind, bookingId, scope) {
      assert.ok(scope, 'owning policy reads must receive the shared transaction scope');
      const record = facts.get(key(kind, bookingId));
      if (!record) return null;
      const flight = record.bookingKind === 'Flight';
      return {
        bookingKind: record.bookingKind, bookingId: record.bookingId, ownerId: record.ownerId, version: 3, policyFingerprint: record.policyFingerprint,
        acceptedAt: record.policyAcceptedAt, flightPolicy: flight ? flightPolicy : null, baggagePolicies: flight ? [baggagePolicy] : [], hotelPolicy: flight ? null : hotelPolicy,
      };
    },
    async recordPolicyAcceptance(command, scope) {
      assert.ok(scope);
      assert.deepEqual(Object.keys(command).sort(), ['actorId', 'bookingId', 'bookingKind', 'policyFingerprint'], 'callers must not supply an acceptance time');
      const record = facts.get(key(command.bookingKind, command.bookingId));
      if (!record || record.ownerId !== command.actorId) return { accepted: false, reason: 'BookingNotFound' };
      const now = ownerClock.now();
      if (record.status !== 'PendingPayment' || record.invalidated || now.getTime() >= record.holdExpiresAtEpochSeconds * 1000) return { accepted: false, reason: 'BookingNotAcceptable' };
      if (record.policyFingerprint !== command.policyFingerprint) return { accepted: false, reason: 'FingerprintMismatch' };
      const acceptedAt = record.policyAcceptedAt ?? now.toISOString();
      facts.set(key(command.bookingKind, command.bookingId), { ...record, policyAcceptedAt: acceptedAt });
      return { accepted: true, policyFingerprint: record.policyFingerprint, acceptedAt };
    },
  };
}
