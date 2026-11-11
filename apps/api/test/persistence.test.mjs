import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';
import { flightDefinitions } from '../dist/modules/flights/persistence/flights.schemas.js';
import { hotelDefinitions } from '../dist/modules/hotels/persistence/hotels.schemas.js';
import { itineraryDefinitions } from '../dist/modules/itineraries/persistence/itineraries.schemas.js';
import { communityDefinitions } from '../dist/modules/community/persistence/community.schemas.js';
import { sharedDefinitions } from '../dist/modules/shared/persistence/shared.schemas.js';
import { startTestDatabase } from './helpers.mjs';

const id = () => new mongoose.Types.ObjectId();
const eligibility = { eligibilityEpoch: 0, eligibilityChangedAt: new Date('2029-01-01T00:00:00Z') };
const holdEvidence = { holdCreatedAtEpochSeconds: 1893456000, holdExpiresAtEpochSeconds: 1893456600, ownerEligibilityEpoch: 0, invalidation: null, inventoryReleasedAt: null };
test('domain local validation and explicit unique indexes on isolated real MongoDB', async () => {
  const database = await startTestDatabase();
  const connection = await mongoose.createConnection(database.uri, { dbName: database.databaseName, autoIndex: false, autoCreate: false }).asPromise();
  try {
    const definitions = [...flightDefinitions, ...hotelDefinitions, ...itineraryDefinitions, ...communityDefinitions, ...sharedDefinitions];
    const models = Object.fromEntries(definitions.map(definition => [definition.name, connection.model(definition.name, definition.schema)]));
    for (const model of Object.values(models)) { await model.createCollection(); await model.createIndexes(); }
    const cabin = { cabinClass: 'Economy', capacity: 10, heldSeats: 2, bookedSeats: 3, fareUsdMinor: 1000, freeBagCount: 1, maxBagWeightKg: 20, priceVersion: 0 };
    const flight = { ...eligibility, airlineId: id(), flightNumber: 'F1', departureAirportCode: 'CAI', arrivalAirportCode: 'DXB', departureAt: new Date('2030-01-01T10:00Z'), arrivalAt: new Date('2030-01-01T14:00Z'), departureLocalDate: '2030-01-01', status: 'Scheduled', cabins: [cabin], revision: 0 };
    await new models.Flight(flight).validate();
    await new models.Airline({ ...eligibility, name: 'Unconfigured', code: 'TEST', status: 'Active', extraBaggagePolicy: null, cancellationPolicy: null, revision: 0 }).validate();
    await assert.rejects(new models.Flight({ ...flight, cabins: [cabin, cabin] }).validate(), /cabins/);
    await assert.rejects(new models.Flight({ ...flight, cabins: [{ ...cabin, heldSeats: 8 }] }).validate(), /capacity|cabins/);
    await assert.rejects(new models.Flight({ ...flight, arrivalAt: flight.departureAt }).validate(), /arrivalAt/);
    await assert.rejects(new models.Flight({ ...flight, cabins: [{ ...cabin, fareUsdMinor: 1.1 }] }).validate(), /fareUsdMinor/);
    await assert.rejects(new models.Flight({ ...flight, departureLocalDate: '2030-02-30' }).validate(), /departureLocalDate/);
    await assert.rejects(new models.RoomAvailabilityRange({ roomId: id(), kind: 'Bookable', startDate: '2030-01-02', endDate: '2030-01-01', revision: 0 }).validate(), /endDate/);
    await assert.rejects(new models.RoomNightInventory({ roomId: id(), bookingId: id(), stayDate: '2030-01-01', state: 'Booked', holdExpiresAt: new Date() }).validate(), /holdExpiresAt/);
    await assert.rejects(new models.RoomNightInventory({ roomId: id(), bookingId: id(), stayDate: '2030-01-01', state: 'Booked' }).validate(), /holdExpiresAt/);
    const notification = { recipientId: id(), sourceEventId: 'booking:confirmed:1', kind: 'BookingConfirmation', subjectKind: 'FlightBooking', subjectId: id(), messageData: { kind: 'BookingConfirmation', bookingReference: 'FLT-1' }, readAt: null };
    await new models.Notification(notification).validate();
    await assert.rejects(new models.Notification({ ...notification, messageData: { kind: 'Refund', bookingReference: 'FLT-1', amountUsdMinor: 100 } }).validate(), /kind/);
    await assert.rejects(new models.Notification({ ...notification, kind: 'Refund', messageData: { kind: 'Refund', bookingKind: 'Flight', bookingId: notification.subjectId, bookingReference: 'FLT-1', refundId: id(), amountUsdMinor: -1, status: 'Refunded', reason: 'ProviderCancellation', invalidationCause: null, providerStatusVerifiedAt: new Date() } }).validate(), /amountUsdMinor/);
    const policy = { version: 0, timeZone: 'Africa/Cairo', checkInTime: '14:00', checkOutTime: '12:00', tiers: [] };
    const roomSnapshot = { roomId: id(), roomNumber: '1', type: 'Double', bedCount: 1, maxOccupancy: 2, adultCount: 1, childrenAges: [], nightlyPriceUsdMinor: 1000, priceVersion: 0, stayTotalUsdMinor: 2000 };
    const booking = { ...holdEvidence, hotelEligibilityEpoch: 0, ownerId: id(), hotelId: id(), reference: null, status: 'PendingPayment', checkInDate: '2030-01-01', checkOutDate: '2030-01-03', rooms: [roomSnapshot], nightCount: 2, totalUsdMinor: 2000, policySnapshot: policy, policyAcceptedAt: null, holdExpiresAt: new Date('2030-01-01T00:10Z'), effectiveCheckInAt: new Date('2030-01-01T12:00Z'), effectiveCompletionAt: new Date('2030-01-03T10:00Z'), clientRequestKey: 'hotel-hold-1', requestFingerprint: 'fingerprint', confirmedAt: null, completedAt: null, expiredAt: null, cancelledAt: null, cancellation: null, revision: 0 };
    await new models.HotelBooking(booking).validate();
    await assert.rejects(new models.HotelBooking({ ...booking, rooms: [{ ...roomSnapshot, adultCount: 3 }] }).validate(), /rooms/);
    await assert.rejects(new models.HotelBooking({ ...booking, nightCount: 1 }).validate(), /nightCount/);
    await assert.rejects(new models.HotelBooking({ ...booking, totalUsdMinor: 1000 }).validate(), /totalUsdMinor/);
    await assert.rejects(new models.HotelBooking({ ...booking, rooms: [roomSnapshot, roomSnapshot] }).validate(), /rooms/);
    const passengerId = id();
    const segment = { airlineEligibilityEpoch: 0, flightEligibilityEpoch: 0, flightRevision: 1, flightId: id(), airlineId: id(), cabinClass: 'Economy', flightNumber: 'F1', departureAirportCode: 'CAI', arrivalAirportCode: 'DXB', selectedDepartureAt: flight.departureAt, selectedArrivalAt: flight.arrivalAt, cabinFareUsdMinor: 1000, priceVersion: 0, passengerCharges: [{ passengerId, category: 'Adult', occupiesSeat: true, fareUsdMinor: 1000, extraBagWeightsKg: [], extraBaggageUsdMinor: 0 }], seatCount: 1, totalUsdMinor: 1000, baggagePolicy: { version: 0, freeBagCount: 1, maxBagWeightKg: 20, extraBagUnitPriceUsdMinor: 100, maxExtraBagCount: 2 } };
    const flightBooking = { ...holdEvidence, inventoryClaims: [{ flightId: segment.flightId, cabinClass: segment.cabinClass, seatCount: segment.seatCount, disposition: 'Held', releasedAt: null, consumedAt: null }], flightMemberships: [{ flightId: segment.flightId, heldFromRevision: 1, heldUntilRevision: null, confirmedFromRevision: null, confirmedUntilRevision: null }], ownerId: id(), reference: null, status: 'PendingPayment', segments: [segment], passengers: [{ passengerId, fullName: 'Traveler', dateOfBirth: '2000-01-01', passportOrIdNumber: 'test-identity' }], totalUsdMinor: 1000, policySnapshot: { version: 0, tiers: [] }, policyAcceptedAt: null, holdExpiresAt: new Date('2030-01-01T00:10Z'), clientRequestKey: 'flight-hold-1', requestFingerprint: 'fingerprint', confirmedAt: null, completedAt: null, expiredAt: null, cancelledAt: null, cancellation: null, revision: 0 };
    await new models.FlightBooking(flightBooking).validate();
    await assert.rejects(new models.FlightBooking({ ...flightBooking, segments: [{ ...segment, seatCount: 2 }] }).validate(), /segments/);
    await assert.rejects(new models.FlightBooking({ ...flightBooking, totalUsdMinor: 999 }).validate(), /totalUsdMinor/);
    assert.throws(() => new models.Post({ privilegedUnknownField: true }), /not in schema/);
    const itinerary = { ownerId: id(), title: 'Trip', countryCodes: ['EG'], startDate: '2030-01-01', days: [], visibility: 'Private', moderationState: 'Visible', cloneAttribution: null, revision: 0 };
    await new models.Itinerary(itinerary).validate();
    await assert.rejects(new models.Itinerary({ ...itinerary, days: Array.from({ length: 61 }, () => ({ _id: id(), cityId: 'cairo', notes: '' })) }).validate(), /days/);
    await new models.Itinerary({ ...itinerary, days: [{ _id: id(), cityId: 'cairo', notes: '' }] }).validate();
    const day = { _id: id(), cityId: 'cairo', notes: '' };
    await assert.rejects(new models.Itinerary({ ...itinerary, days: [day, day] }).validate(), /days/);
    await assert.rejects(new models.BudgetEntry({ itineraryId: id(), dayId: id(), category: 'Food', amount: '-0.00000000000000000001', currency: 'USD', description: null }).validate(), /amount/);
    await assert.rejects(new models.BudgetEntry({ itineraryId: id(), dayId: id(), category: 'Unknown', amount: '1', currency: 'USD', description: null }).validate(), /category/);
    for (const [name, value] of [
      ['RoomNightInventory', { roomId: id(), bookingId: id(), stayDate: '2030-01-01', state: 'Held', holdExpiresAt: new Date('2030-01-01T10:00Z') }],
      ['Like', { postId: id(), userId: id() }],
      ['Report', { reporterId: id(), targetKind: 'Post', targetId: id(), reason: 'Spam', status: 'Open', resolution: null, resolvedBy: null, resolvedAt: null }],
      ['Notification', notification],
      ['Review', { hotelBookingId: id(), hotelId: id(), authorId: id(), rating: 5, body: null, moderationState: 'Visible' }],
    ]) {
      await models[name].create(value);
      await assert.rejects(models[name].create(value), error => error.code === 11000);
    }
  } finally { await connection.close(); await database.server.stop(); }
});
