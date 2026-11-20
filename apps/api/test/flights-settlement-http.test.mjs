import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { runDatabaseTransaction } from '../dist/database/transaction.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { FLIGHT_PAYMENT_BOOKING_SOURCE } from '../dist/modules/flights/settlement-contracts.js';
import { startTestDatabase } from './helpers.mjs';
import { createComposedFlightsApp, createRecordingPorts } from './flights-test-app.mjs';

let database, app, base, connection, source, ports, adminCookie, moderator, airlineId;
const headers = { 'Content-Type': 'application/json', Origin: 'http://localhost:3000' };
const cookiesOf = response => response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
const creationKey = (method, path) => method === 'POST' && /^\/(airlines|flights)$|^\/flights\/[^/]+\/cabins$/.test(path) ? { 'Idempotency-Key': randomUUID() } : {};
function call(method, path, cookie, body, extra = {}) {
  return fetch(`${base}/api${path}`, { method, headers: { ...headers, ...creationKey(method, path), ...extra, ...(cookie ? { Cookie: cookie } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
async function login(email, password) {
  const response = await call('POST', '/auth/login', '', { email, password });
  assert.equal(response.status, 200);
  return cookiesOf(response);
}
async function traveler(email) {
  await call('POST', '/auth/register', '', { name: `Traveler ${email}`, email, password: 'travel12345', consent: true });
  return { cookie: await login(email, 'travel12345'), id: (await connection.collection('users').findOne({ emailNormalized: email }))._id.toHexString() };
}
let flightNumber = 100;
async function scheduled(date, capacity) {
  flightNumber += 1;
  const created = await call('POST', '/flights', moderator, { flightNumber: `AT${flightNumber}`, departureAirportCode: 'CAI', arrivalAirportCode: 'LHR', departureLocal: { date, time: '10:00' }, arrivalLocal: { date, time: '14:30' } });
  assert.equal(created.status, 201);
  const { id } = await created.json();
  assert.equal((await call('POST', `/flights/${id}/cabins`, moderator, { cabinClass: 'Economy', capacity, fareUsdMinor: 20000, freeBagCount: 1, maxBagWeightKg: 23 })).status, 201);
  return id;
}
const adult = { fullName: 'Ada Adult', birthDate: '1990-05-01', documentNumber: 'P1234567', extraBags: 0, bagWeightKg: 0 };
async function held(person, flightId) {
  const selection = { segments: [{ flightId, cabinClass: 'Economy' }], passengers: [adult] };
  const quote = await (await call('POST', '/flight-bookings', person.cookie, selection)).json();
  const response = await call('POST', '/flight-bookings/hold', person.cookie, { selection, expectedPreviewFingerprint: quote.fingerprint }, { 'Idempotency-Key': randomUUID() });
  assert.equal(response.status, 201, JSON.stringify(await response.clone().json()));
  return (await response.json()).summary.id;
}
const inScope = operation => runDatabaseTransaction(connection, scope => operation(scope));
const facts = bookingId => inScope(scope => source.readPaymentBookingFacts('Flight', bookingId, scope));
const accept = async (bookingId, actorId) => inScope(async scope => source.recordPolicyAcceptance({ bookingKind: 'Flight', bookingId, actorId, policyFingerprint: (await source.readPaymentBookingFacts('Flight', bookingId, scope)).policyFingerprint }, scope));
const confirm = (bookingId, providerSucceededAt) => inScope(scope => source.confirmPaidBooking({ bookingKind: 'Flight', bookingId, paymentId: 'payment-1', providerSucceededAt }, scope));
const bookingDoc = id => connection.collection('flightBookings').findOne({ _id: new Types.ObjectId(id) });
const cabinOf = async id => (await connection.collection('flights').findOne({ _id: new Types.ObjectId(id) })).cabins[0];
const notConfirmable = (reason, invalidationCause) => ({ outcome: 'NotConfirmable', reason, invalidationCause });
function overdue(bookingId) {
  const past = Math.floor(Date.now() / 1000) - 3600;
  return connection.collection('flightBookings').updateOne({ _id: new Types.ObjectId(bookingId) }, { $set: { holdCreatedAtEpochSeconds: past, holdExpiresAtEpochSeconds: past + 600, holdExpiresAt: new Date((past + 600) * 1000) } });
}
/** On any NotConfirmable the booking, its claims and the seat counters are unchanged and no notice is written. */
async function assertUntouched(bookingId, flightId, before, noticesBefore) {
  const after = await bookingDoc(bookingId);
  assert.deepEqual([after.status, after.revision, after.reference, after.inventoryClaims.map(claim => claim.disposition)], [before.status, before.revision, before.reference, before.inventoryClaims.map(claim => claim.disposition)]);
  assert.deepEqual(await cabinOf(flightId), before.cabin);
  assert.equal(ports.notices.length, noticesBefore);
}
async function snapshot(bookingId, flightId) { return { ...(await bookingDoc(bookingId)), cabin: await cabinOf(flightId) }; }

before(async () => {
  database = await startTestDatabase();
  ports = createRecordingPorts();
  app = await createComposedFlightsApp(database, ports);
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  connection = app.get(getConnectionToken());
  source = app.get(FLIGHT_PAYMENT_BOOKING_SOURCE, { strict: false });
  for (const model of Object.values(connection.models)) await model.createIndexes();
  await connection.models.Airport.collection.insertMany([
    { _id: 'CAI', name: 'Cairo International', cityId: 'CAIRO', countryCode: 'EG', timeZone: 'Africa/Cairo' },
    { _id: 'LHR', name: 'London Heathrow', cityId: 'LONDON', countryCode: 'GB', timeZone: 'Europe/London' },
  ]);
  await app.get(AccountsService, { strict: false }).seedAdministrator('admin@example.com', 'AdminPassword123');
  adminCookie = await login('admin@example.com', 'AdminPassword123');
  airlineId = (await (await call('POST', '/airlines', adminCookie, { name: 'Air Test', code: 'AT' })).json()).id;
  await call('POST', '/auth/register', '', { name: 'Moderator', email: 'mod@example.com', password: 'travel12345', consent: true });
  await connection.collection('users').updateOne({ emailNormalized: 'mod@example.com' }, { $set: { role: 'AirlineModerator', moderatorAssignment: { kind: 'Airline', providerId: new Types.ObjectId(airlineId) }, registrationConsent: null } });
  moderator = await login('mod@example.com', 'travel12345');
  await call('PUT', `/airlines/${airlineId}/baggage-policy`, moderator, { extraBagUnitPriceUsdMinor: 3000, maxExtraBagCount: 2 });
  await call('PUT', `/airlines/${airlineId}/cancellation-policy`, moderator, { tiers: [{ daysBefore: 7, refundPercentage: 100 }] });
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('PAY-01/02 facts and held policies describe the hold; unknown bookings are null and other kinds are refused', async () => {
  const person = await traveler('facts@example.com');
  const flight = await scheduled('2030-06-01', 5);
  const bookingId = await held(person, flight);
  const read = await facts(bookingId);
  assert.deepEqual([read.bookingKind, read.ownerId, read.status, read.totalUsdMinor, read.invalidated, read.policyAcceptedAt, read.bookingReference], ['Flight', person.id, 'PendingPayment', 20000, false, null, null]);
  assert.match(read.policyFingerprint, /^[0-9a-f]{64}$/);
  const policies = await inScope(scope => source.readHeldPolicies('Flight', bookingId, scope));
  assert.deepEqual(policies.flightPolicy, { version: 1, tiers: [{ daysBefore: 7, refundPercentage: 100 }] });
  assert.deepEqual(policies.baggagePolicies, [{ version: 1, extraBagUnitPriceUsdMinor: 3000, maxExtraBagCount: 2 }]);
  assert.equal(policies.hotelPolicy, null); assert.equal(policies.policyFingerprint, read.policyFingerprint);
  assert.equal(await facts(new Types.ObjectId().toHexString()), null);
  await assert.rejects(inScope(scope => source.readPaymentBookingFacts('Hotel', bookingId, scope)), error => error.response?.code === 'WRONG_BOOKING_KIND');
});

test('PAY-02 only the owner accepts the matching terms before the deadline, and an acceptance is never overwritten', async () => {
  const person = await traveler('accept@example.com');
  const stranger = await traveler('stranger@example.com');
  const flight = await scheduled('2030-06-02', 5);
  const bookingId = await held(person, flight);
  const fingerprint = (await facts(bookingId)).policyFingerprint;
  const acceptAs = (actorId, policyFingerprint) => inScope(scope => source.recordPolicyAcceptance({ bookingKind: 'Flight', bookingId, actorId, policyFingerprint }, scope));
  assert.deepEqual(await acceptAs(stranger.id, fingerprint), { accepted: false, reason: 'BookingNotFound' });
  assert.deepEqual(await acceptAs(person.id, 'f'.repeat(64)), { accepted: false, reason: 'FingerprintMismatch' });
  const first = await acceptAs(person.id, fingerprint);
  assert.equal(first.accepted, true);
  const second = await acceptAs(person.id, fingerprint);
  assert.equal(second.acceptedAt, first.acceptedAt);
  assert.equal((await facts(bookingId)).policyAcceptedAt, first.acceptedAt);
  const late = await held(person, flight);
  await overdue(late);
  assert.deepEqual(await accept(late, person.id), { accepted: false, reason: 'BookingNotAcceptable' });
});

test('PAY-01/FLT-23 not-confirmable holds return their outcome, in order, and write nothing', async () => {
  const person = await traveler('outcomes@example.com');
  const flight = await scheduled('2030-06-03', 9);
  // PolicyNotAccepted: no acceptance recorded.
  const unaccepted = await held(person, flight);
  let before = await snapshot(unaccepted, flight); let notices = ports.notices.length;
  assert.deepEqual(await confirm(unaccepted, new Date()), notConfirmable('PolicyNotAccepted', null));
  await assertUntouched(unaccepted, flight, before, notices);
  // ClaimsUnavailable: same claim count, but its seat count no longer matches the segment.
  const tampered = await held(person, flight);
  await accept(tampered, person.id);
  await connection.collection('flightBookings').updateOne({ _id: new Types.ObjectId(tampered) }, { $set: { 'inventoryClaims.0.cabinClass': 'Business' } });
  before = await snapshot(tampered, flight); notices = ports.notices.length;
  assert.deepEqual(await confirm(tampered, new Date()), notConfirmable('ClaimsUnavailable', null));
  await assertUntouched(tampered, flight, before, notices);
  // HoldExpired: a success at exactly the deadline belongs to expiry.
  const atDeadline = await held(person, flight);
  await accept(atDeadline, person.id);
  const deadline = new Date((await facts(atDeadline)).holdExpiresAtEpochSeconds * 1000);
  before = await snapshot(atDeadline, flight); notices = ports.notices.length;
  assert.deepEqual(await confirm(atDeadline, deadline), notConfirmable('HoldExpired', null));
  await assertUntouched(atDeadline, flight, before, notices);
  // Just before the deadline is still in time.
  const justInTime = await confirm(atDeadline, new Date(deadline.getTime() - 1));
  assert.equal(justInTime.outcome, 'Confirmed');
  // An invalid provider time is a caller error, thrown before any change.
  const invalidTime = await held(person, flight);
  await accept(invalidTime, person.id);
  before = await snapshot(invalidTime, flight); notices = ports.notices.length;
  await assert.rejects(confirm(invalidTime, new Date('not a date')), error => error.response?.code === 'INVALID_PROVIDER_SUCCESS_TIME');
  await assertUntouched(invalidTime, flight, before, notices);
  // NotPendingPayment: the hold already expired.
  await overdue(invalidTime);
  assert.deepEqual(await inScope(scope => source.expireUnpaidHold({ bookingKind: 'Flight', bookingId: invalidTime }, scope)), { outcome: 'Expired' });
  assert.deepEqual(await confirm(invalidTime, new Date()), notConfirmable('NotPendingPayment', null));
});

test('PAY-01/FLT-23 departure cuts off confirmation before the original hold expires', async () => {
  const person = await traveler('departure-cutoff@example.com');
  const flight = await scheduled('2030-06-07', 5);
  const bookingId = await held(person, flight);
  assert.equal((await accept(bookingId, person.id)).accepted, true);
  const before = await snapshot(bookingId, flight);
  const notices = ports.notices.length;
  const departureAt = new Date(before.holdExpiresAt.getTime() - 120_000);
  await connection.collection('flights').updateOne({ _id: new Types.ObjectId(flight) }, { $set: { departureAt } });

  for (const offset of [0, 1_000]) {
    assert.deepEqual(await confirm(bookingId, new Date(departureAt.getTime() + offset)), notConfirmable('HoldExpired', null));
    await assertUntouched(bookingId, flight, before, notices);
  }
  assert.equal((await confirm(bookingId, new Date(departureAt.getTime() - 1_000))).outcome, 'Confirmed');
});

test('PAY-01/ACC-15/FLT-01 a traveler or airline no longer eligible at the captured epoch invalidates the hold with its real cause', async () => {
  const person = await traveler('suspended@example.com');
  const flight = await scheduled('2030-06-04', 9);
  const bookingId = await held(person, flight);
  await accept(bookingId, person.id);
  await connection.collection('users').updateOne({ _id: new Types.ObjectId(person.id) }, { $set: { status: 'Suspended' }, $inc: { eligibilityEpoch: 1 } });
  const before = await snapshot(bookingId, flight); const notices = ports.notices.length;
  assert.deepEqual(await confirm(bookingId, new Date()), notConfirmable('HoldInvalidated', 'TravellerIneligible'));
  await assertUntouched(bookingId, flight, before, notices);
  const other = await traveler('provider@example.com');
  const providerHold = await held(other, flight);
  await accept(providerHold, other.id);
  await connection.collection('airlines').updateOne({ _id: new Types.ObjectId(airlineId) }, { $inc: { eligibilityEpoch: 1 } });
  assert.deepEqual(await confirm(providerHold, new Date()), notConfirmable('HoldInvalidated', 'ProviderDeactivated'));
  assert.equal((await bookingDoc(providerHold)).status, 'PendingPayment');
});


test('PAY-01/ACC-07a password reset temporarily blocks existing hold confirmation', async () => {
  const email = 'hold-reset@example.com';
  const person = await traveler(email);
  const flight = await scheduled('2030-06-07', 5);
  const alreadyConfirmed = await held(person, flight);
  await accept(alreadyConfirmed, person.id);
  assert.equal((await confirm(alreadyConfirmed, new Date())).outcome, 'Confirmed');
  const bookingId = await held(person, flight);
  await accept(bookingId, person.id);

  const before = await snapshot(bookingId, flight);
  const noticesBefore = ports.notices.length;
  const userId = new Types.ObjectId(person.id);
  const originalEpoch = (await connection.collection('users').findOne({ _id: userId })).eligibilityEpoch;

  const reset = await call('POST', `/admin/users/${person.id}/reset-password`,
    adminCookie, { temporaryPassword: 'Temporary1234' },
    { 'Idempotency-Key': randomUUID() });
  assert.equal(reset.status, 200);

  const restricted = await connection.collection('users').findOne({ _id: userId });
  assert.equal(restricted.mustChangePassword, true);
  assert.equal(restricted.eligibilityEpoch, originalEpoch);

  assert.equal((await call('GET', '/auth/me', person.cookie)).status, 401);
  const temporaryCookie = await login(email, 'Temporary1234');
  const blocked = await call('POST', '/flight-bookings', temporaryCookie, {
    segments: [{ flightId: flight, cabinClass: 'Economy' }],
    passengers: [adult],
  });
  assert.equal(blocked.status, 403);

  assert.deepEqual(
    await confirm(bookingId, new Date()),
    notConfirmable('HoldInvalidated', 'TravellerIneligible')
  );
  await assertUntouched(bookingId, flight, before, noticesBefore);
  assert.equal((await bookingDoc(alreadyConfirmed)).status, 'Confirmed');

  const changed = await call('PATCH', '/auth/change-password',
    temporaryCookie,
    { currentPassword: 'Temporary1234', newPassword: 'Restored1234' });
  assert.equal(changed.status, 204);

  const restored = await connection.collection('users').findOne({ _id: userId });
  assert.equal(restored.mustChangePassword, false);
  assert.equal(restored.eligibilityEpoch, originalEpoch);

  assert.equal((await confirm(bookingId, new Date())).outcome, 'Confirmed');
  assert.equal((await bookingDoc(bookingId)).status, 'Confirmed');
  assert.equal((await cabinOf(flight)).bookedSeats, 2);
});

test('PAY-01/FLT-23 delayed settlement confirms only retained claims and never revives released inventory', async () => {
  const person = await traveler('late-settlement@example.com');
  const flight = await scheduled('2030-06-08', 5);

  // Create both holds before moving their clocks into the past.
  const retained = await held(person, flight);
  await accept(retained, person.id);
  const released = await held(person, flight);
  await accept(released, person.id);

  // Simulate a delayed provider event without waiting ten real minutes.
  // Keep the accepted policy timestamp inside the simulated hold window.
  async function historicalSuccess(bookingId) {
    await overdue(bookingId);
    const booking = await bookingDoc(bookingId);
    const deadline = booking.holdExpiresAt;
    assert.ok(deadline.getTime() < Date.now());

    await connection.collection('flightBookings').updateOne(
      { _id: new Types.ObjectId(bookingId) },
      { $set: { policyAcceptedAt: new Date(deadline.getTime() - 60_000) } },
    );

    return new Date(deadline.getTime() - 1);
  }

  // Processing is late, but the original inventory claims still belong
  // to the booking and Stripe's verified success was before its deadline.
  const retainedSuccess = await historicalSuccess(retained);
  assert.equal((await bookingDoc(retained)).status, 'PendingPayment');
  assert.equal((await confirm(retained, retainedSuccess)).outcome, 'Confirmed');
  assert.equal((await bookingDoc(retained)).status, 'Confirmed');
  assert.equal((await cabinOf(flight)).bookedSeats, 1);

  // Once expiry releases the second booking's claims, an equally
  // timely provider success cannot resurrect that booking or inventory.
  const releasedSuccess = await historicalSuccess(released);
  assert.deepEqual(
    await inScope(scope => source.expireUnpaidHold({
      bookingKind: 'Flight', bookingId: released,
    }, scope)),
    { outcome: 'Expired' },
  );

  const before = await snapshot(released, flight);
  const noticesBefore = ports.notices.length;

  assert.deepEqual(
    await confirm(released, releasedSuccess),
    notConfirmable('NotPendingPayment', null),
  );
  await assertUntouched(released, flight, before, noticesBefore);

  assert.equal((await bookingDoc(released)).status, 'Expired');
  assert.equal((await cabinOf(flight)).heldSeats, 0);
  assert.equal((await cabinOf(flight)).bookedSeats, 1);
});

test('PAY-01/GEN-11 expireUnpaidHold uses the owner clock: NotYetDue, then Expired once releasing seats, then AlreadyFinal', async () => {
  const person = await traveler('expiry@example.com');
  const flight = await scheduled('2030-06-05', 9);
  const bookingId = await held(person, flight);
  const expire = () => inScope(scope => source.expireUnpaidHold({ bookingKind: 'Flight', bookingId }, scope));
  assert.deepEqual(await expire(), { outcome: 'NotYetDue' });
  assert.equal((await cabinOf(flight)).heldSeats, 1);
  await overdue(bookingId);
  assert.deepEqual(await expire(), { outcome: 'Expired' });
  assert.equal((await cabinOf(flight)).heldSeats, 0);
  assert.deepEqual(await expire(), { outcome: 'AlreadyFinal' });
  assert.equal((await cabinOf(flight)).heldSeats, 0);
  await assert.rejects(inScope(scope => source.expireUnpaidHold({ bookingKind: 'Flight', bookingId: new Types.ObjectId().toHexString() }, scope)), error => error.response?.code === 'NOT_FOUND');
});

test('FLT-05/GEN-01 a time change notifies each Confirmed traveler once, in the same transaction as the edit', async () => {
  const person = await traveler('schedule@example.com');
  const flight = await scheduled('2030-06-06', 9);
  const first = await held(person, flight);
  await accept(first, person.id);
  assert.equal((await confirm(first, new Date())).outcome, 'Confirmed');
  const second = await held(person, flight);
  await accept(second, person.id);
  assert.equal((await confirm(second, new Date())).outcome, 'Confirmed');
  const moved = await call('PATCH', `/flights/${flight}`, moderator, { departureLocal: { date: '2030-06-06', time: '11:00' }, arrivalLocal: { date: '2030-06-06', time: '15:30' } });
  assert.equal(moved.status, 200);
  const scheduleNotices = ports.notices.filter(notice => notice.message.kind === 'FlightScheduleChange' && notice.subjectId === flight);
  assert.equal(scheduleNotices.length, 1);
  assert.equal(scheduleNotices[0].recipientId, person.id);
  assert.equal(scheduleNotices[0].message.departureAt.toISOString(), '2030-06-06T08:00:00.000Z');
});
