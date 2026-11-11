import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';
import { buildCollectionValidator } from '../dist/setup/collection-validator.js';
import { flightDefinitions } from '../dist/modules/flights/persistence/flights.schemas.js';
import { hotelDefinitions } from '../dist/modules/hotels/persistence/hotels.schemas.js';
import { itineraryDefinitions } from '../dist/modules/itineraries/persistence/itineraries.schemas.js';
import { communityDefinitions } from '../dist/modules/community/persistence/community.schemas.js';
import { sharedDefinitions } from '../dist/modules/shared/persistence/shared.schemas.js';
import { startTestDatabase } from './helpers.mjs';

const id = () => new mongoose.Types.ObjectId();
const invalidDocument = error => error.code === 121;
test('MongoDB rejects raw updates that bypass critical Mongoose validation', async () => {
  const database = await startTestDatabase();
  const connection = await mongoose.createConnection(database.uri, { dbName: database.databaseName, autoCreate: false, autoIndex: false }).asPromise();
  try {
    for (const definition of [...flightDefinitions, ...hotelDefinitions, ...itineraryDefinitions, ...communityDefinitions, ...sharedDefinitions]) {
      await connection.createCollection(definition.schema.options.collection, { validator: buildCollectionValidator(definition), validationLevel: 'strict', validationAction: 'error' });
    }
    const cabin = { cabinClass: 'Economy', capacity: 10, heldSeats: 2, bookedSeats: 3, fareUsdMinor: 1000, freeBagCount: 1, maxBagWeightKg: 20, priceVersion: 0 };
    const flights = connection.collection('flights');
    const flight = { eligibilityEpoch: 0, eligibilityChangedAt: new Date('2029-01-01T00:00:00Z'), _id: id(), airlineId: id(), flightNumber: 'F1', departureAirportCode: 'CAI', arrivalAirportCode: 'DXB', departureAt: new Date('2030-01-01T10:00Z'), arrivalAt: new Date('2030-01-01T14:00Z'), departureLocalDate: '2030-01-01', status: 'Scheduled', cabins: [cabin], revision: 0 };
    await flights.insertOne(flight);
    for (const update of [
      { $inc: { 'cabins.0.heldSeats': 10 } },
      { $set: { cabins: Array.from({ length: 5 }, () => cabin) } },
      { $set: { cabins: [cabin, cabin] } },
      { $set: { status: 'Invented' } },
      { $set: { 'cabins.0.fareUsdMinor': 0.5 } },
      { $set: { arrivalAirportCode: 'CAI' } },
      { $set: { arrivalAt: flight.departureAt } },
    ]) await assert.rejects(flights.updateOne({ _id: flight._id }, update), invalidDocument);
    await assert.rejects(connection.collection('reports').insertOne({ reporterId: id(), targetKind: 'Post', targetId: id(), reason: 'Spam', status: 'Resolved', resolution: null, resolvedBy: null, resolvedAt: null }), invalidDocument);
    const notifications = connection.collection('notifications');
    const notification = { recipientId: id(), sourceEventId: 'booking:confirmed:1', kind: 'BookingConfirmation', subjectKind: 'FlightBooking', subjectId: id(), messageData: { kind: 'BookingConfirmation', bookingReference: 'FLT-1' }, readAt: null };
    await notifications.insertOne(notification);
    await assert.rejects(notifications.insertOne({ ...notification, _id: id(), sourceEventId: 'missing-payload', messageData: { kind: 'BookingConfirmation' } }), invalidDocument);
    await assert.rejects(notifications.insertOne({ ...notification, _id: id(), sourceEventId: 'mismatched-kind', messageData: { kind: 'Refund', bookingReference: 'FLT-1', amountUsdMinor: 10 } }), invalidDocument);
    await assert.rejects(notifications.insertOne({ ...notification, _id: id(), sourceEventId: 'negative-refund', kind: 'Refund', messageData: { kind: 'Refund', bookingKind: 'Flight', bookingId: notification.subjectId, bookingReference: 'FLT-1', refundId: id(), amountUsdMinor: -1, status: 'Refunded', reason: 'ProviderCancellation', invalidationCause: null, providerStatusVerifiedAt: new Date() } }), invalidDocument);
    await notifications.insertOne({ ...notification, _id: id(), sourceEventId: 'valid-refund', kind: 'Refund', messageData: { kind: 'Refund', bookingKind: 'Flight', bookingId: notification.subjectId, bookingReference: 'FLT-1', refundId: id(), amountUsdMinor: 10, status: 'Refunded', reason: 'ProviderCancellation', invalidationCause: null, providerStatusVerifiedAt: new Date() } });
    const itineraries = connection.collection('itineraries');
    const itinerary = { _id: id(), ownerId: id(), title: 'Trip', countryCodes: ['EG'], startDate: '2030-01-01', days: [], visibility: 'Private', moderationState: 'Visible', cloneAttribution: null, revision: 0 };
    await itineraries.insertOne(itinerary);
    const day = { _id: id(), cityId: 'cairo', notes: '' };
    await assert.rejects(itineraries.updateOne({ _id: itinerary._id }, { $set: { days: Array.from({ length: 61 }, () => ({ ...day, _id: id() })) } }), invalidDocument);
    await assert.rejects(itineraries.updateOne({ _id: itinerary._id }, { $set: { days: [day, day] } }), invalidDocument);
    await assert.rejects(connection.collection('budgetEntries').insertOne({ itineraryId: id(), dayId: id(), category: 'Food', amount: mongoose.Types.Decimal128.fromString('-0.00000000000000000001'), currency: 'USD', description: null }), invalidDocument);
    await assert.rejects(connection.collection('budgetEntries').insertOne({ itineraryId: id(), dayId: id(), category: 'Food', amount: mongoose.Types.Decimal128.fromString('Infinity'), currency: 'USD', description: null }), invalidDocument);
    await connection.collection('budgetEntries').insertOne({ itineraryId: id(), dayId: id(), category: 'Food', amount: mongoose.Types.Decimal128.fromString('0'), currency: 'USD', description: null });
    await assert.rejects(connection.collection('roomNightInventory').insertOne({ roomId: id(), bookingId: id(), stayDate: '2030-01-01', state: 'Held', holdExpiresAt: null }), invalidDocument);
    await connection.collection('roomNightInventory').insertOne({ roomId: id(), bookingId: id(), stayDate: '2030-01-01', state: 'Booked', holdExpiresAt: null });
    await assert.rejects(connection.collection('roomAvailabilityRanges').insertOne({ roomId: id(), kind: 'Bookable', startDate: '2030-01-02', endDate: '2030-01-01', revision: 0 }), invalidDocument);
  } finally { await connection.close(); await database.server.stop(); }
});
