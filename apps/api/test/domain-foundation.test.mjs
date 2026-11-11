import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';
import { buildCollectionValidator } from '../dist/setup/collection-validator.js';
import { flightDefinitions } from '../dist/modules/flights/persistence/flights.schemas.js';
import { hotelDefinitions } from '../dist/modules/hotels/persistence/hotels.schemas.js';
import { itineraryDefinitions } from '../dist/modules/itineraries/persistence/itineraries.schemas.js';
import { communityDefinitions } from '../dist/modules/community/persistence/community.schemas.js';
import { airlineReadiness, heldMembershipIncludesRevision, confirmedMembershipIncludesRevision, providerCancelledFlightRefundUsdMinor, qualifiesAdultSeatPrice } from '../dist/modules/flights/contracts.js';
import { hotelReadiness } from '../dist/modules/hotels/contracts.js';
import { cloneAttributionForSource, isCloneSourceReady } from '../dist/modules/itineraries/contracts.js';
import { isContentPubliclyVisible } from '../dist/modules/community/contracts.js';
import { publicAuthorSummary, isAcceptedTravellerEligible } from '../dist/modules/accounts/contracts.js';
import { matchesAcceptedEligibility } from '../dist/database/eligibility.js';
import { isHeldPaymentEligible } from '../dist/database/booking-evidence.js';
import { startTestDatabase } from './helpers.mjs';

const id = () => new mongoose.Types.ObjectId();
const invalidDocument = error => error.code === 121;
const eligibility = { eligibilityEpoch: 0, eligibilityChangedAt: new Date('2029-01-01T00:00:00Z') };
const hold = { holdCreatedAtEpochSeconds: 1893456000, holdExpiresAtEpochSeconds: 1893456600, holdExpiresAt: new Date('2030-01-01T00:10:00Z'), ownerEligibilityEpoch: 0, invalidation: null, inventoryReleasedAt: null };

test('source eligibility and hold clocks reject revival and enforce the verified success deadline', () => {
  const evidence = { ...hold, status: 'PendingPayment', claimsStillOwned: true, capturedEpochsStillEligible: true };
  assert.equal(isHeldPaymentEligible(evidence, new Date('2030-01-01T00:09:59.999Z')), true);
  assert.equal(isHeldPaymentEligible(evidence, hold.holdExpiresAt), false);
  assert.equal(isHeldPaymentEligible({ ...evidence, claimsStillOwned: false }, new Date('2030-01-01T00:09:00Z')), false);
  assert.equal(isHeldPaymentEligible({ ...evidence, invalidation: { effectiveAt: new Date('2030-01-01T00:01Z') }, inventoryReleasedAt: new Date('2030-01-01T00:01Z') }, new Date('2030-01-01T00:02Z')), false);
  assert.equal(matchesAcceptedEligibility({ eligible: true, eligibilityEpoch: 2 }, 0), false);
  assert.equal(matchesAcceptedEligibility({ eligible: false, eligibilityEpoch: 0 }, 0), false);
  assert.equal(isAcceptedTravellerEligible({ accountId: 'traveller', role: 'RegisteredUser', status: 'Active', eligibilityEpoch: 2, mustChangePassword: false }, 0), false);
  assert.equal(isAcceptedTravellerEligible({ accountId: 'admin', role: 'Administrator', status: 'Active', eligibilityEpoch: 0, mustChangePassword: false }, 0), false);
  const membership = { flightId: 'outbound', heldFromRevision: 2, heldUntilRevision: 5, confirmedFromRevision: 5, confirmedUntilRevision: 9 };
  assert.equal(heldMembershipIncludesRevision(membership, 4), true);
  assert.equal(heldMembershipIncludesRevision(membership, 5), false);
  assert.equal(confirmedMembershipIncludesRevision(membership, 5), true);
  assert.equal(confirmedMembershipIncludesRevision(membership, 9), false);
  assert.equal(providerCancelledFlightRefundUsdMinor(12345), 12345);
  assert.throws(() => providerCancelledFlightRefundUsdMinor(1.5), RangeError);
  const candidate = { scheduled: true, providerActive: true, policiesReady: true, departureEpochSeconds: 200, availableSeatCount: 1, adultFareUsdMinor: 500 };
  assert.equal(qualifiesAdultSeatPrice(candidate, 100, 500, 500), true);
  assert.equal(qualifiesAdultSeatPrice({ ...candidate, policiesReady: false }, 100, null, null), false);
});

test('public attribution and cloning retain identity provenance while enforcing independent attachment readiness', () => {
  assert.deepEqual(publicAuthorSummary('a', 'Author', 'Deactivated'), { accountId: 'a', displayName: 'Deleted user', publicProfileVisible: false });
  assert.equal(isContentPubliclyVisible({ publicationStatus: 'Published', moderationState: 'Visible', authorStatus: 'Suspended' }), true);
  assert.equal(isContentPubliclyVisible({ publicationStatus: 'Published', moderationState: 'Visible', authorStatus: 'Deactivated' }), false);
  const original = cloneAttributionForSource('root', 'creator', 'Creator', null);
  assert.deepEqual(cloneAttributionForSource('intermediate', 'second-author', 'Second', original), { originalItineraryId: 'root', originalAuthorId: 'creator', sourceItineraryId: 'intermediate', authorName: 'Creator' });
  const source = { sourceItineraryId: 'root', sourceRevision: 1, visibility: 'Public', moderationState: 'Visible', authorDeactivated: false, allTargetAttachmentsReady: true };
  assert.equal(isCloneSourceReady(source), true);
  assert.equal(isCloneSourceReady({ ...source, allTargetAttachmentsReady: false }), false);
});

test('real MongoDB enforces unconfigured policies, hold evidence, lifetime review identity and content coherence', async () => {
  const database = await startTestDatabase();
  const connection = await mongoose.createConnection(database.uri, { dbName: database.databaseName, autoCreate: false, autoIndex: false }).asPromise();
  try {
    const definitions = [...flightDefinitions, ...hotelDefinitions, ...itineraryDefinitions, ...communityDefinitions];
    const models = Object.fromEntries(definitions.map(definition => [definition.name, connection.model(definition.name, definition.schema)]));
    for (const definition of definitions) {
      await connection.createCollection(definition.schema.options.collection, { validator: buildCollectionValidator(definition), validationAction: 'error', validationLevel: 'strict' });
      await models[definition.name].createIndexes();
    }
    const airline = { ...eligibility, name: 'Unconfigured airline', code: 'TEST', status: 'Active', extraBaggagePolicy: null, cancellationPolicy: null, revision: 0 };
    await models.Airline.create(airline);
    assert.deepEqual(airlineReadiness(airline), { ready: false, missingPolicies: ['ExtraBaggagePolicy', 'CancellationPolicy'] });
    const hotel = { ...eligibility, name: 'Hotel', address: 'Address', description: 'Description', cityId: 'cairo', countryCode: 'EG', timeZone: 'Africa/Cairo', starClass: 3, amenities: [], photoAssetIds: [], status: 'Active', checkInTime: null, checkOutTime: null, cancellationPolicy: null, revision: 0 };
    await models.Hotel.create(hotel);
    assert.deepEqual(hotelReadiness(hotel), { ready: false, missingPolicies: ['CheckInTime', 'CheckOutTime', 'CancellationPolicy'] });
    const room = { roomId: id(), roomNumber: '1', type: 'Double', bedCount: 1, maxOccupancy: 2, adultCount: 1, childrenAges: [], nightlyPriceUsdMinor: 1000, priceVersion: 0, stayTotalUsdMinor: 2000 };
    const booking = { ...hold, _id: id(), ownerId: id(), hotelId: id(), hotelEligibilityEpoch: 0, reference: null, status: 'PendingPayment', checkInDate: '2030-01-01', checkOutDate: '2030-01-03', rooms: [room], nightCount: 2, totalUsdMinor: 2000, policySnapshot: { version: 0, timeZone: 'Africa/Cairo', checkInTime: '14:00', checkOutTime: '12:00', tiers: [] }, policyAcceptedAt: null, effectiveCheckInAt: new Date('2030-01-01T12:00Z'), effectiveCompletionAt: new Date('2030-01-03T10:00Z'), clientRequestKey: 'hold', requestFingerprint: 'fingerprint', confirmedAt: null, completedAt: null, expiredAt: null, cancelledAt: null, cancellation: null, revision: 0 };
    const bookings = connection.collection('hotelBookings');
    await bookings.insertOne(booking);
    await assert.rejects(bookings.updateOne({ _id: booking._id }, { $inc: { holdExpiresAtEpochSeconds: -1 } }), invalidDocument);
    const invalidation = { sourceKind: 'User', sourceId: booking.ownerId, sourceEligibilityEpoch: 1, effectiveAt: new Date('2030-01-01T00:01Z'), reason: 'TravellerIneligible' };
    await assert.rejects(bookings.updateOne({ _id: booking._id }, { $set: { invalidation } }), invalidDocument);
    await bookings.updateOne({ _id: booking._id }, { $set: { invalidation, inventoryReleasedAt: invalidation.effectiveAt } });
    assert.equal((await bookings.findOne({ _id: booking._id })).status, 'PendingPayment');
    await assert.rejects(bookings.updateOne({ _id: booking._id }, { $set: { status: 'Confirmed' } }), invalidDocument);
    const passengerId = id();
    const segment = { flightId: id(), airlineId: id(), airlineEligibilityEpoch: 0, flightEligibilityEpoch: 0, flightRevision: 1, cabinClass: 'Economy', flightNumber: 'F1', departureAirportCode: 'CAI', arrivalAirportCode: 'DXB', selectedDepartureAt: new Date('2030-01-02T10:00Z'), selectedArrivalAt: new Date('2030-01-02T14:00Z'), cabinFareUsdMinor: 1000, priceVersion: 0, passengerCharges: [{ passengerId, category: 'Adult', occupiesSeat: true, fareUsdMinor: 1000, extraBagWeightsKg: [], extraBaggageUsdMinor: 0 }], seatCount: 1, totalUsdMinor: 1000, baggagePolicy: { version: 0, freeBagCount: 1, maxBagWeightKg: 20, extraBagUnitPriceUsdMinor: 100, maxExtraBagCount: 2 } };
    const returnSegment = { ...segment, flightId: id(), flightNumber: 'F2', departureAirportCode: 'DXB', arrivalAirportCode: 'CAI', selectedDepartureAt: new Date('2030-01-05T10:00Z'), selectedArrivalAt: new Date('2030-01-05T14:00Z') };
    const outboundClaim = { flightId: segment.flightId, cabinClass: 'Economy', seatCount: 1, disposition: 'Consumed', releasedAt: null, consumedAt: segment.selectedDepartureAt };
    const returnClaim = { flightId: returnSegment.flightId, cabinClass: 'Economy', seatCount: 1, disposition: 'Booked', releasedAt: null, consumedAt: null };
    const memberships = [segment, returnSegment].map(value => ({ flightId: value.flightId, heldFromRevision: 1, heldUntilRevision: 2, confirmedFromRevision: 2, confirmedUntilRevision: null }));
    const flightBooking = { ...hold, _id: id(), ownerId: booking.ownerId, reference: 'FLT-ROUNDTRIP', status: 'Confirmed', segments: [segment, returnSegment], passengers: [{ passengerId, fullName: 'Traveller', dateOfBirth: '2000-01-01', passportOrIdNumber: 'test-identity' }], totalUsdMinor: 2000, policySnapshot: { version: 0, tiers: [] }, policyAcceptedAt: new Date('2030-01-01T00:00Z'), clientRequestKey: 'roundtrip', requestFingerprint: 'roundtrip', confirmedAt: new Date('2030-01-01T00:05Z'), completedAt: null, expiredAt: null, cancelledAt: null, cancellation: null, revision: 0, inventoryClaims: [outboundClaim, returnClaim], flightMemberships: memberships };
    const flightBookings = connection.collection('flightBookings');
    await flightBookings.insertOne(flightBooking);
    for (const change of [
      { totalUsdMinor: 1999 },
      { flightMemberships: [memberships[0], memberships[0]] },
      { flightMemberships: [{ ...memberships[0], confirmedUntilRevision: 2.5 }, memberships[1]] },
      { inventoryClaims: [{ ...outboundClaim, releasedAt: segment.selectedDepartureAt }, returnClaim] },
    ]) await assert.rejects(flightBookings.updateOne({ _id: flightBooking._id }, { $set: change }), invalidDocument);
    const cancelledAt = new Date('2030-01-03T00:00Z');
    await flightBookings.updateOne({ _id: flightBooking._id }, { $set: { status: 'Cancelled', cancelledAt, cancellation: { actorId: id(), cause: 'ProviderCancellation', refundUsdMinor: 2000, policyVersion: 0, occurredAt: cancelledAt }, inventoryReleasedAt: cancelledAt, inventoryClaims: [outboundClaim, { ...returnClaim, disposition: 'Released', releasedAt: cancelledAt }], flightMemberships: memberships.map(value => ({ ...value, confirmedUntilRevision: 3 })) } });
    const cancelledRoundTrip = await flightBookings.findOne({ _id: flightBooking._id });
    assert.equal(cancelledRoundTrip.inventoryClaims[0].disposition, 'Consumed');
    assert.equal(cancelledRoundTrip.inventoryClaims[1].disposition, 'Released');
    assert.equal(cancelledRoundTrip.cancellation.refundUsdMinor, 2000);
    const review = await models.Review.create({ hotelBookingId: booking._id, hotelId: booking.hotelId, authorId: booking.ownerId, rating: 5, body: null, moderationState: 'Visible', deletedAt: null });
    await models.Review.updateOne({ _id: review._id }, { $set: { deletedAt: new Date() } });
    await assert.rejects(models.Review.create({ hotelBookingId: booking._id, hotelId: booking.hotelId, authorId: booking.ownerId, rating: 4, body: null, moderationState: 'Visible', deletedAt: null }), error => error.code === 11000);
    const post = { _id: id(), authorId: id(), title: 'Title', body: 'Plain text', publicationStatus: 'Draft', moderationState: 'Hidden', publishedAt: null, tags: ['travel'], imageAssetIds: [], revision: 0 };
    const posts = connection.collection('posts');
    await posts.insertOne(post);
    await assert.rejects(posts.updateOne({ _id: post._id }, { $set: { publicationStatus: 'Published' } }), invalidDocument);
    await assert.rejects(posts.updateOne({ _id: post._id }, { $set: { tags: ['Travel'] } }), invalidDocument);
    await assert.rejects(posts.updateOne({ _id: post._id }, { $set: { imageAssetIds: Array.from({ length: 6 }, id) } }), invalidDocument);
    const firstPublication = new Date('2030-01-01T00:00Z');
    await posts.updateOne({ _id: post._id }, { $set: { publicationStatus: 'Published', publishedAt: firstPublication } });
    await posts.updateOne({ _id: post._id }, { $set: { publicationStatus: 'Draft' } });
    assert.deepEqual((await posts.findOne({ _id: post._id })).publishedAt, firstPublication);
    await assert.rejects(connection.collection('activities').insertOne({ itineraryId: id(), dayId: id(), name: 'Activity', imageAssetIds: [] }), invalidDocument);
  } finally { await connection.close(); await database.server.stop(); }
});
