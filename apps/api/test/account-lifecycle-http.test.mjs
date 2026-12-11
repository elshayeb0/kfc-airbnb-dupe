import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { runDatabaseTransaction } from '../dist/database/transaction.js';
import { setupCollections } from '../dist/setup/model-registry.js';
import { PAYMENT_BOOKING_SOURCE } from '../dist/modules/payments/payment-booking-source.js';
import { PaymentSettlementService } from '../dist/modules/payments/settlement.service.js';
import { STRIPE_PAYMENT_GATEWAY } from '../dist/modules/payments/stripe-gateway.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

let database, app, base, connection, accounts, admin;
const password = 'LifecyclePassword123';
const reason = { confirmed: true, reason: 'Account lifecycle verification' };

async function call(method, path, cookie, body) {
  const response = await fetch(`${base}/api${path}`, {
    method,
    headers: {
      Origin: 'http://localhost:3000',
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(method === 'POST' ? { 'Idempotency-Key': new Types.ObjectId().toString() } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.text();
  return {
    status: response.status,
    body: payload ? JSON.parse(payload) : null,
    cookie: response.headers.getSetCookie().map(value => value.split(';')[0]).join('; '),
  };
}

async function traveller() {
  const email = `traveller-${new Types.ObjectId()}@example.com`;
  const profile = await accounts.register({ name: 'Traveller', email, password, consent: true });
  const session = await call('POST', '/auth/login', '', { email, password });
  assert.equal(session.status, 200);
  return { ...profile, email, cookie: session.cookie };
}

before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
  connection = app.get(getConnectionToken());
  await setupCollections(connection);
  await connection.collection('countries').insertMany([
    { _id: 'EG', name: 'Egypt', currencyCode: 'EGP' }, { _id: 'GB', name: 'United Kingdom', currencyCode: 'GBP' },
  ]);
  await connection.collection('cities').insertMany([
    { _id: 'CAI', name: 'Cairo', countryCode: 'EG' }, { _id: 'LON', name: 'London', countryCode: 'GB' },
  ]);
  await connection.collection('airports').insertMany([
    { _id: 'CAI', name: 'Cairo International', cityId: 'CAI', countryCode: 'EG', timeZone: 'Africa/Cairo' },
    { _id: 'LHR', name: 'London Heathrow', cityId: 'LON', countryCode: 'GB', timeZone: 'Europe/London' },
  ]);
  accounts = app.get(AccountsService);
  const email = 'lifecycle-http-admin@example.com';
  await accounts.seedAdministrator(email, password);
  admin = (await call('POST', '/auth/login', '', { email, password })).cookie;
});

after(async () => {
  if (app) await app.close();
  if (database) await database.server.stop();
});

test('ACC-12/16 administrators suspend and restore travelers, who can then deactivate themselves', async () => {
  const user = await traveller();
  const status = action => `/admin/accounts/${user.id}/${action}`;
  assert.equal((await call('PATCH', status('suspend'), user.cookie, reason)).status, 403);
  const suspended = await call('PATCH', status('suspend'), admin, reason);
  assert.equal(suspended.status, 200, JSON.stringify(suspended.body));
  assert.equal(suspended.body.status, 'Suspended');
  assert.equal((await call('GET', '/auth/me', user.cookie)).status, 401);
  assert.equal((await call('POST', '/auth/login', '', { email: user.email, password })).status, 403);
  assert.equal((await call('PATCH', status('reactivate'), admin, reason)).body.status, 'Active');
  const restored = await call('POST', '/auth/login', '', { email: user.email, password });
  assert.equal(restored.status, 200);
  assert.equal((await call('DELETE', '/users/me', admin, { confirmed: true })).status, 403);
  assert.equal((await call('DELETE', '/users/me', restored.cookie, { confirmed: false })).status, 400);
  const deactivated = await call('DELETE', '/users/me', restored.cookie, { confirmed: true });
  assert.equal(deactivated.status, 204, JSON.stringify(deactivated.body));
  assert.match(deactivated.cookie, /Max-Age=0|__Host-travel_access=;/);
  assert.equal((await call('GET', '/auth/me', restored.cookie)).status, 401);
  assert.equal((await call('POST', '/auth/login', '', { email: user.email, password })).status, 401);
  assert.deepEqual(
    (await connection.collection('auditRecords').find({ targetId: new Types.ObjectId(user.id) }).toArray()).map(entry => entry.action).sort(),
    ['AccountDeactivated', 'AccountReactivated', 'AccountSuspended'],
  );
});

test('ACC-15 administrator changes provider status once per transition', async () => {
  const airline = await connection.model('Airline').create({
    name: 'Lifecycle airline', code: 'LCH', status: 'Active', eligibilityEpoch: 0, eligibilityChangedAt: new Date(),
    extraBaggagePolicy: null, cancellationPolicy: null, revision: 0,
  });
  const providerPath = `/admin/providers/Airline/${airline.id}`;
  const disabled = await call('PATCH', `${providerPath}/deactivate`, admin, reason);
  assert.deepEqual([disabled.status, disabled.body], [200, { accepted: true }]);
  assert.equal((await call('PATCH', `${providerPath}/deactivate`, admin, reason)).status, 200);
  assert.equal((await connection.collection('airlines').findOne({ _id: airline._id })).status, 'Deactivated');
  assert.equal((await call('PATCH', `${providerPath}/reactivate`, admin, reason)).status, 200);
  assert.equal((await connection.collection('airlines').findOne({ _id: airline._id })).status, 'Active');
  assert.equal(await connection.collection('auditRecords').countDocuments({ targetId: airline._id, action: 'ProviderStatusChanged' }), 2);
});

test('ACC-11/17 admin bookings are read-only, scoped and validate their date range', async () => {
  const user = await traveller();
  assert.equal((await call('GET', '/admin/bookings', user.cookie)).status, 403);
  assert.equal((await call('GET', '/admin/bookings?fromDate=2030-02-01&toDate=2030-01-31', admin)).status, 400);
  assert.deepEqual((await call('GET', '/admin/bookings?type=Hotel&page=2', admin)).body, { items: [], total: 0, page: 2, pageSize: 10 });
});


const objectId = value => new Types.ObjectId(value);
const transaction = work => runDatabaseTransaction(connection, work);

async function moderator(kind, providerId) {
  const email = `moderator-${new Types.ObjectId()}@example.com`;
  const created = await call('POST', '/admin/moderators', admin, {
    name: `${kind} moderator`, email, role: `${kind}Moderator`, providerId, temporaryPassword: password,
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const temporary = await call('POST', '/auth/login', '', { email, password });
  const newPassword = 'ModeratorReplacement123';
  assert.equal((await call('PATCH', '/auth/change-password', temporary.cookie, { currentPassword: password, newPassword })).status, 204);
  return (await call('POST', '/auth/login', '', { email, password: newPassword })).cookie;
}

async function hotelFixture() {
  const hotel = await call('POST', '/hotels', admin, {
    name: 'Lifecycle Hotel', address: '1 Corniche', description: 'River hotel', cityId: 'CAI', countryCode: 'EG', starClass: 4, amenities: [],
  });
  assert.equal(hotel.status, 201, JSON.stringify(hotel.body));
  const id = hotel.body.id;
  const host = await moderator('Hotel', id);
  assert.equal((await call('PUT', `/hotels/${id}/policies`, host, {
    checkInTime: '14:00', checkOutTime: '11:00', tiers: [{ daysBefore: 7, refundPercentage: 100 }],
  })).status, 200);
  const room = await call('POST', `/hotels/${id}/rooms`, host, { roomNumber: '101', type: 'Double', bedCount: 1, maxOccupancy: 2, nightlyPriceUsdMinor: 10000 });
  assert.equal(room.status, 201, JSON.stringify(room.body));
  const roomId = room.body.id;
  assert.equal((await call('POST', `/hotels/${id}/rooms/${roomId}/availability`, host, {
    ranges: [{ startDate: '2030-03-01', endDate: '2030-04-01' }],
  })).status, 201);
  return { id, roomId, host };
}

async function hotelHold(user, hotel, from, to) {
  const selection = { hotelId: hotel.id, checkInDate: from, checkOutDate: to, rooms: [{ roomId: hotel.roomId, adultCount: 1, childrenAges: [] }] };
  const quote = await call('POST', '/hotel-bookings/preview', user.cookie, selection);
  assert.equal(quote.status, 200, JSON.stringify(quote.body));
  const hold = await call('POST', '/hotel-bookings', user.cookie, { selection, expectedPreviewFingerprint: quote.body.fingerprint });
  assert.equal(hold.status, 201, JSON.stringify(hold.body));
  return hold.body.summary;
}

async function acceptPolicies(kind, id, cookie) {
  const terms = await call('GET', `/bookings/${kind}/${id}/policies`, cookie);
  assert.equal(terms.status, 200, JSON.stringify(terms.body));
  const accepted = await call('POST', `/bookings/${kind}/${id}/accept-policies`, cookie, {
    accepted: true, policyFingerprint: terms.body.policyFingerprint,
  });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
}

test('ACC-12/15/16/17 hotel hold release, confirmed-trip block, affected notices and scoped admin dates', async () => {
  const hotel = await hotelFixture();
  const owner = await traveller();
  const other = await traveller();
  const confirmed = await hotelHold(owner, hotel, '2030-03-10', '2030-03-12');
  await acceptPolicies('Hotel', confirmed.id, owner.cookie);
  const bookingSource = app.get(PAYMENT_BOOKING_SOURCE);
  const confirmation = await transaction(scope => bookingSource.confirmPaidBooking({
    bookingKind: 'Hotel', bookingId: confirmed.id, paymentId: new Types.ObjectId().toString(), providerSucceededAt: new Date(),
  }, scope));
  assert.equal(confirmation.outcome, 'Confirmed');

  const pending = await hotelHold(owner, hotel, '2030-03-15', '2030-03-17');
  const providerPending = await hotelHold(other, hotel, '2030-03-18', '2030-03-20');
  const blocked = await call('DELETE', '/users/me', owner.cookie, { confirmed: true });
  assert.equal(blocked.status, 409);
  assert.equal((await call('GET', '/auth/me', owner.cookie)).status, 200);
  const hotelBooking = id => connection.collection('hotelBookings').findOne({ _id: objectId(id) });
  assert.equal((await hotelBooking(pending.id)).invalidation, null, 'blocked self-deactivation rolled back');

  const suspend = await call('PATCH', `/admin/accounts/${owner.id}/suspend`, admin, reason);
  assert.equal(suspend.status, 200, JSON.stringify(suspend.body));
  const suspendedHold = await hotelBooking(pending.id);
  assert.equal(suspendedHold.status, 'PendingPayment');
  assert.equal(suspendedHold.invalidation.reason, 'TravellerIneligible');
  assert.equal(suspendedHold.holdExpiresAt.toISOString(), pending.holdExpiresAt);
  assert.equal(await connection.collection('roomNightInventory').countDocuments({ bookingId: objectId(pending.id) }), 0);

  const deactivate = await call('PATCH', `/admin/providers/Hotel/${hotel.id}/deactivate`, admin, reason);
  assert.equal(deactivate.status, 200, JSON.stringify(deactivate.body));
  assert.equal((await hotelBooking(providerPending.id)).invalidation.reason, 'ProviderDeactivated');
  assert.equal(await connection.collection('roomNightInventory').countDocuments({ bookingId: objectId(providerPending.id) }), 0);
  assert.equal(await connection.collection('roomNightInventory').countDocuments({ bookingId: objectId(confirmed.id), state: 'Booked' }), 2);
  assert.equal((await hotelBooking(confirmed.id)).status, 'Confirmed');
  assert.equal((await call('GET', `/hotels/${hotel.id}`, '')).status, 404);
  assert.equal((await call('POST', '/hotel-bookings/preview', other.cookie, {
    hotelId: hotel.id, checkInDate: '2030-03-18', checkOutDate: '2030-03-20', rooms: [{ roomId: hotel.roomId, adultCount: 1, childrenAges: [] }],
  })).status, 404);

  const page = await call('GET', '/admin/bookings?type=Hotel&status=Confirmed&fromDate=2030-03-10&toDate=2030-03-10', admin);
  assert.equal(page.status, 200, JSON.stringify(page.body));
  assert.equal(page.body.total, 1);
  assert.deepEqual(page.body.items.map(item => [item.id, item.owner.id, item.status]), [[confirmed.id, owner.id, 'Confirmed']]);
  const foreign = await call('GET', `/hotel-bookings/${confirmed.id}`, other.cookie);
  assert.equal(foreign.status, 404);
  assert.equal((await call('GET', '/admin/bookings', hotel.host)).status, 403);
  assert.equal((await call('GET', `/hotel-bookings/${confirmed.id}`, hotel.host)).status, 200);
  for (const recipient of [owner.id, other.id]) {
    assert.equal(await connection.collection('notifications').countDocuments({
      recipientId: objectId(recipient), subjectId: objectId(hotel.id), kind: 'ProviderStatusChange',
    }), 1);
  }
  assert.equal((await call('PATCH', `/admin/providers/Hotel/${hotel.id}/reactivate`, admin, reason)).status, 200);
  assert.equal((await call('GET', `/hotels/${hotel.id}`, '')).status, 200);
  assert.equal((await hotelBooking(providerPending.id)).invalidation.reason, 'ProviderDeactivated');
});

test('ACC-12/16 suspended public content stays visible and deactivation hides it', async () => {
  const author = await traveller();
  const trip = await call('POST', '/itineraries', author.cookie, { title: 'Lifecycle itinerary', countryCodes: ['EG'], startDate: '2030-03-10' });
  assert.equal(trip.status, 201);
  assert.equal((await call('GET', `/itineraries/${trip.body.id}`, admin)).status, 403);
  assert.equal((await call('PATCH', `/itineraries/${trip.body.id}`, author.cookie, { visibility: 'Public' })).status, 200);
  assert.equal((await call('GET', `/authors/${author.id}`, '')).status, 200);
  assert.equal((await call('PATCH', `/admin/accounts/${author.id}/suspend`, admin, reason)).status, 200);
  assert.equal((await call('GET', `/authors/${author.id}`, '')).status, 200);
  assert.equal((await call('PATCH', `/admin/accounts/${author.id}/reactivate`, admin, reason)).status, 200);
  const fresh = await call('POST', '/auth/login', '', { email: author.email, password });
  assert.equal((await call('DELETE', '/users/me', fresh.cookie, { confirmed: true })).status, 204);
  assert.equal((await call('GET', `/authors/${author.id}`, '')).status, 404);
});

test('ACC-16 C-04: capture processing racing with traveler suspension refunds once through composed Payments', async t => {
  const airline = await call('POST', '/airlines', admin, { name: 'Lifecycle Flights', code: 'AX' });
  assert.equal(airline.status, 201);
  const id = airline.body.id;
  const host = await moderator('Airline', id);
  assert.equal((await call('PUT', `/airlines/${id}/baggage-policy`, host, { extraBagUnitPriceUsdMinor: 3000, maxExtraBagCount: 2 })).status, 200);
  assert.equal((await call('PUT', `/airlines/${id}/cancellation-policy`, host, { tiers: [{ daysBefore: 7, refundPercentage: 100 }] })).status, 200);
  const flight = await call('POST', '/flights', host, {
    flightNumber: 'AX100', departureAirportCode: 'CAI', arrivalAirportCode: 'LHR',
    departureLocal: { date: '2030-03-19', time: '10:00' }, arrivalLocal: { date: '2030-03-19', time: '14:30' },
  });
  assert.equal(flight.status, 201, JSON.stringify(flight.body));
  assert.equal((await call('POST', `/flights/${flight.body.id}/cabins`, host, {
    cabinClass: 'Economy', capacity: 6, fareUsdMinor: 20000, freeBagCount: 1, maxBagWeightKg: 23,
  })).status, 201);

  const owner = await traveller();
  const selection = {
    segments: [{ flightId: flight.body.id, cabinClass: 'Economy' }],
    passengers: [{ fullName: 'Ada Adult', birthDate: '1990-05-01', documentNumber: 'P1234567', extraBags: 0, bagWeightKg: 0 }],
  };
  const quote = await call('POST', '/flight-bookings', owner.cookie, selection);
  assert.equal(quote.status, 200, JSON.stringify(quote.body));
  const held = await call('POST', '/flight-bookings/hold', owner.cookie, { selection, expectedPreviewFingerprint: quote.body.fingerprint });
  assert.equal(held.status, 201, JSON.stringify(held.body));
  const bookingId = held.body.summary.id;
  await acceptPolicies('Flight', bookingId, owner.cookie);

  const gateway = app.get(STRIPE_PAYMENT_GATEWAY);
  const settlement = app.get(PaymentSettlementService);
  let intent;
  t.mock.method(gateway, 'createPaymentIntent', async command => {
    intent = { id: 'pi_lifecycle_race', status: 'requires_payment_method', amountUsdMinor: command.amountUsdMinor, currency: 'USD',
      clientSecret: 'pi_lifecycle_race_secret_test', lastPaymentErrorCode: null, attemptIdFromMetadata: command.metadata.paymentIntentAttemptId };
    return intent;
  });
  const verifying = Promise.withResolvers();
  const paused = Promise.withResolvers();
  t.mock.method(gateway, 'retrievePaymentIntent', async () => {
    verifying.resolve();
    await paused.promise;
    return { ...intent, status: 'succeeded' };
  });
  const providerRefund = t.mock.method(gateway, 'createRefund', async command => ({
    id: 're_lifecycle_race', status: 'succeeded', amountUsdMinor: command.amountUsdMinor, currency: 'USD',
    paymentIntentId: command.paymentIntentId, refundIdFromMetadata: command.metadata.refundId, failureReason: null,
  }));

  const payment = await call('POST', '/payments', owner.cookie, { bookingKind: 'Flight', bookingId });
  assert.equal(payment.status, 201, JSON.stringify(payment.body));
  const event = {
    id: 'evt_lifecycle_race', type: 'payment_intent.succeeded', objectType: 'payment_intent',
    createdAt: new Date(), objectId: intent.id, livemode: false,
  };
  const processing = settlement.acceptStripeEvent(event, 'lifecycle-capture-race');
  try {
    await Promise.race([verifying.promise, processing.then(() => assert.fail('Capture was not verified'))]);
    const suspend = await call('PATCH', `/admin/accounts/${owner.id}/suspend`, admin, reason);
    assert.equal(suspend.status, 200, JSON.stringify(suspend.body));
  } finally {
    paused.resolve();
    await processing;
  }
  await settlement.acceptStripeEvent(event, 'lifecycle-capture-replay');
  await settlement.runRecovery(10);

  const booking = await connection.collection('flightBookings').findOne({ _id: objectId(bookingId) });
  assert.equal(booking.status, 'PendingPayment');
  assert.equal(booking.holdExpiresAt.toISOString(), held.body.summary.holdExpiresAt);
  assert.equal(booking.invalidation.reason, 'TravellerIneligible');
  assert.equal(booking.inventoryClaims[0].disposition, 'Released');
  const refund = await connection.collection('refunds').findOne({ bookingId: objectId(bookingId) });
  assert.equal(refund.amountUsdMinor, 20000);
  assert.equal(refund.invalidationCause, 'TravellerIneligible');
  assert.equal(refund.status, 'Refunded');
  assert.equal(providerRefund.mock.callCount(), 1);
  assert.equal(await connection.collection('notifications').countDocuments({
    recipientId: objectId(owner.id), kind: 'Refund', 'messageData.bookingId': objectId(bookingId),
  }), 1);

  const page = await call('GET', '/admin/bookings?type=Flight&fromDate=2030-03-19&toDate=2030-03-19', admin);
  assert.equal(page.status, 200, JSON.stringify(page.body));
  assert.deepEqual(page.body.items.map(item => [item.kind, item.travelStartDate]), [['Flight', '2030-03-19']]);
  assert.equal(page.body.items[0].refund.status, 'Refunded');
  assert.equal(page.body.items[0].refund.amountUsdMinor, 20000);
});

test('HTL-21/PAY-03/GEN-01 a paid stay cancellation releases all nights and records a verified refund once', async t => {
  const hotel = await hotelFixture();
  const owner = await traveller();
  const booking = await hotelHold(owner, hotel, '2030-03-22', '2030-03-24');
  await acceptPolicies('Hotel', booking.id, owner.cookie);
  const gateway = app.get(STRIPE_PAYMENT_GATEWAY);
  const settlement = app.get(PaymentSettlementService);
  let intent;
  let providerRefund;
  t.mock.method(gateway, 'createPaymentIntent', async command => {
    intent = { id: 'pi_paid_stay_cancel', status: 'requires_payment_method', amountUsdMinor: command.amountUsdMinor,
      currency: 'USD', clientSecret: 'pi_paid_stay_cancel_secret_test', lastPaymentErrorCode: null,
      attemptIdFromMetadata: command.metadata.paymentIntentAttemptId };
    return intent;
  });
  t.mock.method(gateway, 'retrievePaymentIntent', async () => ({ ...intent, status: 'succeeded' }));
  const createRefund = t.mock.method(gateway, 'createRefund', async command => {
    providerRefund = { id: 're_paid_stay_cancel', status: 'pending', amountUsdMinor: command.amountUsdMinor,
      currency: 'USD', paymentIntentId: command.paymentIntentId, refundIdFromMetadata: command.metadata.refundId, failureReason: null };
    return providerRefund;
  });
  t.mock.method(gateway, 'retrieveRefund', async () => ({ ...providerRefund, status: 'succeeded' }));

  const payment = await call('POST', '/payments', owner.cookie, { bookingKind: 'Hotel', bookingId: booking.id });
  assert.equal(payment.status, 201, JSON.stringify(payment.body));
  await settlement.acceptStripeEvent({
    id: 'evt_paid_stay_cancel', type: 'payment_intent.succeeded', objectType: 'payment_intent', objectId: intent.id,
    createdAt: new Date(), livemode: false,
  }, 'paid-stay-confirmation');
  const quote = await call('GET', `/hotel-bookings/${booking.id}/cancellation-quote`, owner.cookie);
  assert.equal(quote.status, 200, JSON.stringify(quote.body));
  const cancelled = await call('POST', `/hotel-bookings/${booking.id}/cancel`, owner.cookie, {
    confirmed: true, quoteFingerprint: quote.body.fingerprint,
  });
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
  assert.equal(cancelled.body.summary.status, 'Cancelled');
  assert.equal(cancelled.body.summary.refund.status, 'Pending');
  assert.equal(cancelled.body.summary.refund.amountUsdMinor, booking.totalUsdMinor);
  assert.equal(await connection.collection('roomNightInventory').countDocuments({ bookingId: objectId(booking.id) }), 0);

  const refundId = cancelled.body.summary.refund.id;
  await Promise.all([settlement.processRefund(refundId, 'stay-cancel-recovery-a'), settlement.processRefund(refundId, 'stay-cancel-recovery-b')]);
  assert.equal(createRefund.mock.callCount(), 1);
  const notices = count => connection.collection('notifications').countDocuments(count);
  assert.equal(await notices({ kind: 'BookingCancellation', subjectId: objectId(booking.id), recipientId: objectId(owner.id) }), 1);
  assert.equal(await notices({ kind: 'Refund', 'messageData.bookingId': objectId(booking.id) }), 0);

  const refundEvent = { id: 'evt_paid_stay_refund', type: 'refund.updated', objectType: 'refund', objectId: providerRefund.id,
    createdAt: new Date(), livemode: false };
  await settlement.acceptStripeEvent(refundEvent, 'stay-refund-verified');
  await settlement.acceptStripeEvent(refundEvent, 'stay-refund-replayed');
  const status = await call('GET', `/refunds/${refundId}`, owner.cookie);
  assert.deepEqual([status.status, status.body.status], [200, 'Refunded']);
  assert.equal((await call('GET', `/hotel-bookings/${booking.id}`, owner.cookie)).body.summary.refund.status, 'Refunded');
  assert.equal(await notices({ kind: 'Refund', 'messageData.bookingId': objectId(booking.id), recipientId: objectId(owner.id) }), 1);
});

test('FLT-06/PAY-03 returning flight cancellation refunds the whole paid trip and retains flown inventory', async t => {
  const airline = await call('POST', '/airlines', admin, { name: 'Refund Flights', code: 'RF' });
  assert.equal(airline.status, 201, JSON.stringify(airline.body));
  const airlineId = airline.body.id;
  const host = await moderator('Airline', airlineId);
  assert.equal((await call('PUT', `/airlines/${airlineId}/baggage-policy`, host, { extraBagUnitPriceUsdMinor: 3000, maxExtraBagCount: 2 })).status, 200);
  assert.equal((await call('PUT', `/airlines/${airlineId}/cancellation-policy`, host, { tiers: [{ daysBefore: 7, refundPercentage: 100 }] })).status, 200);

  const schedule = async (flightNumber, departureAirportCode, arrivalAirportCode, date, arrivalTime) => {
    const result = await call('POST', '/flights', host, {
      flightNumber, departureAirportCode, arrivalAirportCode,
      departureLocal: { date, time: '10:00' }, arrivalLocal: { date, time: arrivalTime },
    });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    const id = result.body.id;
    assert.equal((await call('POST', `/flights/${id}/cabins`, host, {
      cabinClass: 'Economy', capacity: 6, fareUsdMinor: 20000, freeBagCount: 1, maxBagWeightKg: 23,
    })).status, 201);
    return id;
  };
  const outbound = await schedule('RF100', 'CAI', 'LHR', '2030-03-25', '14:30');
  const inbound = await schedule('RF101', 'LHR', 'CAI', '2030-03-29', '16:00');
  const owner = await traveller();
  const selection = {
    segments: [outbound, inbound].map(flightId => ({ flightId, cabinClass: 'Economy' })),
    passengers: [{ fullName: 'Ada Adult', birthDate: '1990-05-01', documentNumber: 'P1234567', extraBags: 0, bagWeightKg: 0 }],
  };
  const quote = await call('POST', '/flight-bookings', owner.cookie, selection);
  assert.equal(quote.status, 200, JSON.stringify(quote.body));
  const held = await call('POST', '/flight-bookings/hold', owner.cookie, {
    selection, expectedPreviewFingerprint: quote.body.fingerprint,
  });
  assert.equal(held.status, 201, JSON.stringify(held.body));
  const bookingId = held.body.summary.id;
  await acceptPolicies('Flight', bookingId, owner.cookie);

  const gateway = app.get(STRIPE_PAYMENT_GATEWAY);
  const settlement = app.get(PaymentSettlementService);
  let intent;
  t.mock.method(gateway, 'createPaymentIntent', async command => {
    intent = { id: 'pi_round_trip_cancel', status: 'requires_payment_method', amountUsdMinor: command.amountUsdMinor,
      currency: 'USD', clientSecret: 'pi_round_trip_cancel_secret_test', lastPaymentErrorCode: null,
      attemptIdFromMetadata: command.metadata.paymentIntentAttemptId };
    return intent;
  });
  t.mock.method(gateway, 'retrievePaymentIntent', async () => ({ ...intent, status: 'succeeded' }));
  const createRefund = t.mock.method(gateway, 'createRefund', async command => ({
    id: 're_round_trip_cancel', status: 'succeeded', amountUsdMinor: command.amountUsdMinor, currency: 'USD',
    paymentIntentId: command.paymentIntentId, refundIdFromMetadata: command.metadata.refundId, failureReason: null,
  }));
  const payment = await call('POST', '/payments', owner.cookie, { bookingKind: 'Flight', bookingId });
  assert.equal(payment.status, 201, JSON.stringify(payment.body));
  await settlement.acceptStripeEvent({
    id: 'evt_round_trip_confirmed', type: 'payment_intent.succeeded', objectType: 'payment_intent', objectId: intent.id,
    createdAt: new Date(), livemode: false,
  }, 'round-trip-confirmation');
  await connection.collection('flights').updateOne({ _id: objectId(outbound) }, {
    $set: { departureAt: new Date(Date.now() - 7_200_000), arrivalAt: new Date(Date.now() - 3_600_000) },
  });
  const cancel = () => call('POST', `/flights/${inbound}/cancel`, host, { confirmed: true });
  const cancelled = await cancel();
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
  assert.equal((await cancel()).status, 200);

  const booking = await connection.collection('flightBookings').findOne({ _id: objectId(bookingId) });
  assert.equal(booking.status, 'Cancelled');
  assert.deepEqual(booking.inventoryClaims.map(claim => claim.disposition), ['Consumed', 'Released']);
  const readFlight = id => connection.collection('flights').findOne({ _id: objectId(id) });
  assert.equal((await readFlight(outbound)).cabins[0].bookedSeats, 1);
  assert.equal((await readFlight(inbound)).cabins[0].bookedSeats, 0);
  const details = await call('GET', `/flight-bookings/${bookingId}`, owner.cookie);
  assert.equal(details.status, 200, JSON.stringify(details.body));
  assert.equal(details.body.summary.refund.status, 'Pending');
  assert.equal(details.body.summary.refund.amountUsdMinor, held.body.summary.totalUsdMinor);
  assert.equal(await connection.collection('refunds').countDocuments({ bookingId: objectId(bookingId) }), 1);
  await settlement.runRecovery(10);
  assert.equal(createRefund.mock.callCount(), 1);
  assert.equal((await call('GET', `/flight-bookings/${bookingId}`, owner.cookie)).body.summary.refund.status, 'Refunded');
  assert.equal(await connection.collection('notifications').countDocuments({
    recipientId: objectId(owner.id), kind: 'BookingCancellation', subjectId: objectId(bookingId),
  }), 1);
});

test('GEN-07/GEN-05 administrator suspensions are audited once each, scoped by filters and paged ten at a time', async () => {
  const adminId = (await call('GET', '/auth/me', admin)).body.id;
  const from = new Date().toISOString();
  const suspended = [];
  for (let index = 0; index < 11; index += 1) {
    const user = await traveller();
    assert.equal((await call('PATCH', `/admin/accounts/${user.id}/suspend`, admin, reason)).status, 200);
    suspended.push(user.id);
  }
  // A repeated suspension is not a new transition and writes no second record.
  assert.equal((await call('PATCH', `/admin/accounts/${suspended[0]}/suspend`, admin, reason)).status, 200);

  const audit = query => call('GET', `/admin/audit-logs?action=AccountSuspended&actorId=${adminId}&from=${from}${query}`, admin);
  const first = await audit('');
  const second = await audit('&page=2');
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.deepEqual({ total: first.body.total, length: first.body.items.length, pageSize: first.body.pageSize }, { total: 11, length: 10, pageSize: 10 });
  assert.deepEqual({ page: second.body.page, total: second.body.total, length: second.body.items.length }, { page: 2, total: 11, length: 1 });
  assert.equal(first.body.items[0].targetId, suspended[10], 'newest first');
  assert.equal(second.body.items[0].targetId, suspended[0], 'the oldest suspension moves to page 2');
  const items = [...first.body.items, ...second.body.items];
  assert.deepEqual(items.map(item => item.targetId).sort(), [...suspended].sort(), 'one record per suspended traveller, none repeated');
  for (const item of items) {
    assert.deepEqual(Object.keys(item).sort(), ['action', 'actorId', 'correlationId', 'id', 'occurredAt', 'reason', 'targetId', 'targetKind']);
    assert.deepEqual([item.action, item.actorId, item.targetKind, item.reason], ['AccountSuspended', adminId, 'User', reason.reason]);
    assert.ok(item.correlationId.length > 0);
  }
  assert.deepEqual((await audit('&page=3')).body.items, []);
  assert.equal((await audit('&targetKind=Airline')).body.total, 0, 'targetKind scopes the read');
  assert.equal((await call('GET', `/admin/audit-logs?action=AccountReactivated&actorId=${adminId}&from=${from}`, admin)).body.total, 0, 'action scopes the read');
});

test('GEN-01/ACC-15 airline deactivation notifies its affected travellers and moderators once, and nobody else', async () => {
  const airline = await call('POST', '/airlines', admin, { name: 'Provider Notice Air', code: 'PN' });
  assert.equal(airline.status, 201, JSON.stringify(airline.body));
  const airlineId = airline.body.id;
  const host = await moderator('Airline', airlineId);
  const hostId = (await call('GET', '/auth/me', host)).body.id;
  assert.equal((await call('PUT', `/airlines/${airlineId}/baggage-policy`, host, { extraBagUnitPriceUsdMinor: 3000, maxExtraBagCount: 2 })).status, 200);
  assert.equal((await call('PUT', `/airlines/${airlineId}/cancellation-policy`, host, { tiers: [{ daysBefore: 7, refundPercentage: 100 }] })).status, 200);
  const flight = await call('POST', '/flights', host, {
    flightNumber: 'PN100', departureAirportCode: 'CAI', arrivalAirportCode: 'LHR',
    departureLocal: { date: '2030-05-10', time: '10:00' }, arrivalLocal: { date: '2030-05-10', time: '14:30' },
  });
  assert.equal(flight.status, 201, JSON.stringify(flight.body));
  assert.equal((await call('POST', `/flights/${flight.body.id}/cabins`, host, {
    cabinClass: 'Economy', capacity: 6, fareUsdMinor: 20000, freeBagCount: 1, maxBagWeightKg: 23,
  })).status, 201);

  const holder = await traveller();
  const bystander = await traveller();
  const selection = {
    segments: [{ flightId: flight.body.id, cabinClass: 'Economy' }],
    passengers: [{ fullName: 'Ada Adult', birthDate: '1990-05-01', documentNumber: 'P1234567', extraBags: 0, bagWeightKg: 0 }],
  };
  const quote = await call('POST', '/flight-bookings', holder.cookie, selection);
  assert.equal(quote.status, 200, JSON.stringify(quote.body));
  const held = await call('POST', '/flight-bookings/hold', holder.cookie, { selection, expectedPreviewFingerprint: quote.body.fingerprint });
  assert.equal(held.status, 201, JSON.stringify(held.body));

  const deactivate = () => call('PATCH', `/admin/providers/Airline/${airlineId}/deactivate`, admin, reason);
  const notices = recipientId => connection.collection('notifications').find({
    recipientId: objectId(recipientId), subjectId: objectId(airlineId), kind: 'ProviderStatusChange',
  }).toArray();
  assert.equal((await deactivate()).status, 200);
  for (const recipientId of [holder.id, hostId]) {
    const received = await notices(recipientId);
    assert.equal(received.length, 1, `recipient ${recipientId} gets exactly one notice`);
    assert.deepEqual([received[0].messageData.status, received[0].messageData.reason], ['Deactivated', reason.reason]);
  }
  assert.equal((await notices(bystander.id)).length, 0, 'an unrelated traveller is not notified');

  assert.equal((await deactivate()).status, 200);
  for (const recipientId of [holder.id, hostId]) assert.equal((await notices(recipientId)).length, 1, 'no new notice without a status change');

  const inbox = await call('GET', '/notifications', holder.cookie);
  assert.equal(inbox.status, 200, JSON.stringify(inbox.body));
  const providerNotices = inbox.body.items.filter(item => item.kind === 'ProviderStatusChanged' && item.subjectId === airlineId);
  assert.equal(providerNotices.length, 1);
  assert.equal(providerNotices[0].message, `The airline associated with this notification has been deactivated. Reason: ${reason.reason}`,
    'the traveller reads that the airline was deactivated, not their own account');
});
