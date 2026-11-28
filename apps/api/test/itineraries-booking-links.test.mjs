import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { BookingLinksService } from '../dist/modules/itineraries/booking-links.service.js';
import { apiClient, createBookingFacts, seedRates, seedReference, startBonusApp } from './itineraries-bonus-app.mjs';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

const facts = createBookingFacts();
let app, api, owner, other, admin;
const key = () => `link-${randomUUID()}`;
const confirmed = { confirmed: true };
const link = (tripId, body, user, idempotencyKey = key()) => api.call('POST', `/itineraries/${tripId}/bookings`, body, user, idempotencyKey);
const unlink = (tripId, linkId, body, user) => api.call('DELETE', `/itineraries/${tripId}/bookings/${linkId}`, body, user);
const listLinks = async (tripId, user) => { const response = await api.call('GET', `/itineraries/${tripId}/bookings`, undefined, user); assert.equal(response.status, 200); return response.json(); };
const summary = async (tripId, user) => { const response = await api.call('GET', `/itineraries/${tripId}/budget-summary`, undefined, user); assert.equal(response.status, 200); return response.json(); };
const category = (view, name) => view.categories.find(entry => entry.category === name).amount;

before(async () => {
  app = await startBonusApp(facts);
  api = app.api;
  await seedRates(app.connection, { USD: '1', EUR: '0.5', EGP: '50' });
  owner = await api.signIn('Owner', 'owner@example.com');
  other = await api.signIn('Other', 'other@example.com');
  admin = await api.adminSignIn();
  await api.setCurrency(owner, 'Owner', 'EUR');
});
after(async () => { if (app) await app.close(); });

test('ITN-27: the owner links own Confirmed bookings to a day; each feeds the budget once, converted to the preferred currency', async () => {
  const trip = await api.trip(owner, '2026-12-01', [{ cityId: 'cairo' }, { cityId: 'paris' }]);
  const hotelId = facts.put('Hotel', owner.id, 'Confirmed', 20000, 'HTL-AAAA1111');
  const flightId = facts.put('Flight', owner.id, 'Completed', 8010, 'FLT-BBBB2222');
  const hotelKey = key();
  const created = await link(trip.id, { bookingKind: 'Hotel', bookingId: hotelId, dayId: trip.dayIds[0] }, owner, hotelKey);
  assert.equal(created.status, 201);
  const hotelLink = await created.json();
  assert.deepEqual({ ...hotelLink, id: undefined, createdAt: undefined }, {
    id: undefined, createdAt: undefined, itineraryId: trip.id, dayId: trip.dayIds[0], bookingKind: 'Hotel', bookingId: hotelId,
    bookingReference: 'HTL-AAAA1111', bookingStatus: 'Confirmed', amount: '200.00', currency: 'USD', countsInBudget: true,
  });
  assert.equal((await link(trip.id, { bookingKind: 'Flight', bookingId: flightId, dayId: trip.dayIds[1] }, owner)).status, 201);
  await api.call('POST', `/itineraries/${trip.id}/days/${trip.dayIds[0]}/budgets`, { category: 'Food', amount: '10', currency: 'EUR' }, owner, key());

  // Idempotency: the same key and input return the same link; the same key with other input is 409.
  const replay = await link(trip.id, { bookingKind: 'Hotel', bookingId: hotelId, dayId: trip.dayIds[0] }, owner, hotelKey);
  assert.deepEqual([replay.status, (await replay.json()).id], [201, hotelLink.id]);
  const reused = await link(trip.id, { bookingKind: 'Hotel', bookingId: hotelId, dayId: trip.dayIds[1] }, owner, hotelKey);
  assert.deepEqual([reused.status, (await reused.json()).code], [409, 'STATE_CONFLICT']);

  // Deduplication: the same booking cannot be linked twice to one itinerary (another day, another key).
  const duplicate = await link(trip.id, { bookingKind: 'Hotel', bookingId: hotelId, dayId: trip.dayIds[1] }, owner);
  assert.deepEqual([duplicate.status, (await duplicate.json()).code], [409, 'BOOKING_ALREADY_LINKED']);

  const view = await summary(trip.id, owner);
  assert.equal(view.currency, 'EUR');
  assert.deepEqual([category(view, 'Accommodation'), category(view, 'IntercityTransport'), category(view, 'Food'), view.total], ['100.00', '40.05', '10.00', '150.05']);
  assert.deepEqual(view.days.map(day => day.total), ['110.00', '40.05']);
  const listed = await listLinks(trip.id, owner);
  assert.deepEqual([listed.total, listed.pageSize, listed.items.map(item => item.bookingKind)], [2, 10, ['Hotel', 'Flight']]);
});

test('ITN-27: only own bookings in a linkable state can be linked, only by the itinerary owner', async () => {
  const trip = await api.trip(owner, '2026-12-01', [{ cityId: 'cairo' }]);
  const day = trip.dayIds[0];
  const foreign = facts.put('Hotel', other.id, 'Confirmed', 1000, 'HTL-CCCC3333');
  const own = facts.put('Flight', owner.id, 'Confirmed', 1000, 'FLT-DDDD4444');
  const expect = async (response, status, code) => { const body = await response.json(); assert.deepEqual([response.status, body.code], [status, code]); };
  await expect(await link(trip.id, { bookingKind: 'Hotel', bookingId: foreign, dayId: day }, owner), 404, 'NOT_FOUND');
  await expect(await link(trip.id, { bookingKind: 'Flight', bookingId: new Types.ObjectId().toHexString(), dayId: day }, owner), 404, 'NOT_FOUND');
  // A real flight booking ID asked for as a hotel is unknown to Hotels.
  await expect(await link(trip.id, { bookingKind: 'Hotel', bookingId: own, dayId: day }, owner), 404, 'NOT_FOUND');
  for (const status of ['PendingPayment', 'Expired', 'Cancelled']) {
    const bookingId = facts.put('Hotel', owner.id, status, 1000, null);
    await expect(await link(trip.id, { bookingKind: 'Hotel', bookingId, dayId: day }, owner), 409, 'BOOKING_NOT_LINKABLE');
  }
  await expect(await link(trip.id, { bookingKind: 'Flight', bookingId: own, dayId: new Types.ObjectId().toHexString() }, owner), 404, 'NOT_FOUND');
  await expect(await link(trip.id, { bookingKind: 'Flight', bookingId: own, dayId: day }, other), 404, 'NOT_FOUND');
  assert.equal((await link(trip.id, { bookingKind: 'Flight', bookingId: own, dayId: day }, admin)).status, 403);
  assert.equal((await link(trip.id, { bookingKind: 'Flight', bookingId: own, dayId: day }, null)).status, 401);
  assert.equal((await api.call('POST', `/itineraries/${trip.id}/bookings`, { bookingKind: 'Flight', bookingId: own, dayId: day }, owner)).status, 400);
  assert.equal((await link(trip.id, { bookingKind: 'Car', bookingId: own, dayId: day }, owner)).status, 400);
  assert.equal((await link(trip.id, { bookingKind: 'Flight', bookingId: own, dayId: day, extra: 1 }, owner)).status, 400);
  assert.equal((await api.call('GET', `/itineraries/${trip.id}/bookings`, undefined, other)).status, 404);
  assert.equal((await listLinks(trip.id, owner)).total, 0);
});

test('ITN-27: a cancelled booking retains its cost until refunded; unlinking is independent of the booking and of other links', async () => {
  const trip = await api.trip(owner, '2026-12-01', [{ cityId: 'cairo' }]);
  const day = trip.dayIds[0];
  const hotelId = facts.put('Hotel', owner.id, 'Confirmed', 5000, 'HTL-EEEE5555');
  const flightId = facts.put('Flight', owner.id, 'Confirmed', 3000, 'FLT-FFFF6666');
  const hotelKey = key();
  const hotelLink = await (await link(trip.id, { bookingKind: 'Hotel', bookingId: hotelId, dayId: day }, owner, hotelKey)).json();
  const flightLink = await (await link(trip.id, { bookingKind: 'Flight', bookingId: flightId, dayId: day }, owner)).json();
  assert.equal((await summary(trip.id, owner)).total, '40.00');

  facts.setStatus('Hotel', hotelId, 'Cancelled');
  assert.equal((await summary(trip.id, owner)).total, '40.00');
  facts.bookings.set(`Hotel:${hotelId}`, { ...facts.bookings.get(`Hotel:${hotelId}`), refundedUsdMinor: 4000 });
  assert.equal((await summary(trip.id, owner)).total, '20.00');
  const listed = (await listLinks(trip.id, owner)).items.find(item => item.id === hotelLink.id);
  assert.deepEqual([listed.bookingStatus, listed.countsInBudget, listed.amount], ['Cancelled', true, '10.00']);

  assert.equal((await unlink(trip.id, flightLink.id, {}, owner)).status, 400);
  assert.equal((await unlink(trip.id, flightLink.id, confirmed, other)).status, 404);
  assert.equal((await unlink(trip.id, flightLink.id, confirmed, owner)).status, 204);
  assert.equal((await unlink(trip.id, flightLink.id, confirmed, owner)).status, 404);
  assert.equal((await summary(trip.id, owner)).total, '5.00');
  facts.bookings.set(`Hotel:${hotelId}`, { ...facts.bookings.get(`Hotel:${hotelId}`), refundedUsdMinor: 5000 });
  assert.equal((await summary(trip.id, owner)).total, '0.00');
  assert.deepEqual((await listLinks(trip.id, owner)).items.map(item => item.id), [hotelLink.id]);
  // The bookings themselves are untouched (only read), and the deleted link's key is now Gone.
  assert.equal(facts.bookings.get(`Flight:${flightId}`).status, 'Confirmed');
  assert.equal((await unlink(trip.id, hotelLink.id, confirmed, owner)).status, 204);
  assert.equal((await link(trip.id, { bookingKind: 'Hotel', bookingId: hotelId, dayId: day }, owner, hotelKey)).status, 410);
  // After unlinking, the booking may be linked again (to another day or itinerary), once it is linkable.
  facts.setStatus('Hotel', hotelId, 'Confirmed');
  assert.equal((await link(trip.id, { bookingKind: 'Hotel', bookingId: hotelId, dayId: day }, owner)).status, 201);
});

test('ITN-27: the mandatory budget needs no links, and public readers and clones never see linked bookings', async () => {
  const trip = await api.trip(owner, '2026-12-01', [{ cityId: 'cairo' }, { cityId: 'paris' }]);
  await api.call('POST', `/itineraries/${trip.id}/days/${trip.dayIds[0]}/budgets`, { category: 'Food', amount: '12.34', currency: 'EUR' }, owner, key());
  const before = await summary(trip.id, owner);
  assert.deepEqual([before.total, (await listLinks(trip.id, owner)).total], ['12.34', 0]);

  const bookingId = facts.put('Hotel', owner.id, 'Confirmed', 10000, 'HTL-GGGG7777');
  assert.equal((await link(trip.id, { bookingKind: 'Hotel', bookingId, dayId: trip.dayIds[1] }, owner)).status, 201);
  assert.equal((await summary(trip.id, owner)).total, '62.34');
  assert.equal((await api.call('PATCH', `/itineraries/${trip.id}`, { visibility: 'Public' }, owner)).status, 200);
  const publicSummary = await api.call('GET', `/itineraries/public/${trip.id}/budget-summary`, undefined, other);
  assert.equal(publicSummary.status, 200);
  assert.equal((await publicSummary.json()).total, '24.68');
  const cloned = await api.call('POST', `/itineraries/${trip.id}/clone`, undefined, other, key());
  assert.equal(cloned.status, 201);
  assert.equal((await listLinks((await cloned.json()).id, other)).total, 0);
});

test('ITN-27: deleting a day or the itinerary removes its links, not the bookings', async () => {
  const trip = await api.trip(owner, '2026-12-01', [{ cityId: 'cairo' }, { cityId: 'paris' }]);
  const first = facts.put('Hotel', owner.id, 'Confirmed', 1000, 'HTL-HHHH8888');
  const second = facts.put('Flight', owner.id, 'Confirmed', 1000, 'FLT-IIII9999');
  await link(trip.id, { bookingKind: 'Hotel', bookingId: first, dayId: trip.dayIds[0] }, owner);
  await link(trip.id, { bookingKind: 'Flight', bookingId: second, dayId: trip.dayIds[1] }, owner);
  assert.equal((await api.call('DELETE', `/itineraries/${trip.id}/days/${trip.dayIds[0]}`, confirmed, owner)).status, 200);
  assert.deepEqual((await listLinks(trip.id, owner)).items.map(item => item.bookingId), [second]);
  assert.equal((await api.call('DELETE', `/itineraries/${trip.id}`, confirmed, owner)).status, 204);
  assert.equal(await app.connection.collection('itineraryBookingLinks').countDocuments({ itineraryId: new Types.ObjectId(trip.id) }), 0);
  assert.equal(facts.bookings.get(`Flight:${second}`).status, 'Confirmed');
});

test('ITN-27: the real application asks the Flights and Hotels owners, which conceal unknown bookings', async () => {
  const database = await startTestDatabase();
  const real = await createApplication(readConfig(testEnvironment(database)));
  try {
    await real.listen(0, '127.0.0.1');
    await seedReference(real.get(getConnectionToken()));
    const client = apiClient(await real.getUrl());
    const traveller = await client.signIn('Traveller', 'traveller@example.com');
    const trip = await client.trip(traveller, '2026-12-01', [{ cityId: 'cairo' }]);
    for (const bookingKind of ['Flight', 'Hotel']) {
      const response = await client.call('POST', `/itineraries/${trip.id}/bookings`, { bookingKind, bookingId: new Types.ObjectId().toHexString(), dayId: trip.dayIds[0] }, traveller, key());
      assert.deepEqual([response.status, (await response.json()).code], [404, 'NOT_FOUND'], bookingKind);
    }
  } finally {
    await real.close();
    await database.server.stop();
  }
});

test('ITN-27: the owning operation itself requires confirmation to unlink, for callers that skip HTTP validation', async () => {
  const trip = await api.trip(owner, '2026-12-01', [{ cityId: 'cairo' }]);
  const bookingId = facts.put('Hotel', owner.id, 'Confirmed', 1000, 'HTL-JJJJ0000');
  const created = await (await link(trip.id, { bookingKind: 'Hotel', bookingId, dayId: trip.dayIds[0] }, owner)).json();
  const actor = { id: owner.id, role: 'RegisteredUser', status: 'Active', mustChangePassword: false, preferredCurrency: 'EUR' };
  await assert.rejects(app.app.get(BookingLinksService).unlink(actor, trip.id, created.id, undefined), error => error.getStatus() === 400);
  await assert.rejects(app.app.get(BookingLinksService).unlink(actor, trip.id, created.id, { confirmed: false }), error => error.getStatus() === 400);
  assert.equal((await listLinks(trip.id, owner)).total, 1);
});

test('ITN-27/28: Swagger documents the link, list, unlink and PDF routes', async () => {
  const openapi = await (await api.call('GET', '/openapi.json')).json();
  assert.ok(openapi.paths['/api/itineraries/{id}/bookings'].post.responses['201']);
  assert.ok(openapi.paths['/api/itineraries/{id}/bookings'].post.parameters.some(parameter => parameter.name === 'Idempotency-Key' && parameter.required));
  assert.ok(openapi.paths['/api/itineraries/{id}/bookings'].get.responses['200']);
  assert.ok(openapi.paths['/api/itineraries/{id}/bookings/{linkId}'].delete.responses['204']);
  assert.ok(openapi.paths['/api/itineraries/{id}/pdf'].get.responses['200'].content['application/pdf']);
  assert.ok(openapi.components.schemas.BookingLinkDto.properties.countsInBudget);
});
