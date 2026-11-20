import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { runDatabaseTransaction } from '../dist/database/transaction.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { hashPassword } from '../dist/modules/accounts/passwords.js';
import { HOTEL_NOTIFICATION_WRITER, HOTEL_REFUND_REQUESTS, HOTEL_SETTLEMENT_OPERATIONS } from '../dist/modules/hotels/settlement-contracts.js';
import { UnavailableNotificationWriter } from '../dist/modules/hotels/unavailable-integration-ports.js';
import { HotelReservationsService } from '../dist/modules/hotels/hotel-reservations.service.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

// HTL-17/18/21 hotel settlement operations and the hotel half of cancellation, on an isolated, disposable MongoDB.
// Payments, Shared notifications and the integration layer do not exist yet: the operations are called inside a
// real transaction the way Payments will call them, and the two ports are replaced by recording stand-ins only
// in the tests that need a connected integration. The fail-closed defaults are tested first.
let database, app, base, connection, adminCookie, settlement, writer, refundPort;
const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'travel12345';
const profile = { name: 'Settlement Hotel', address: '1 Corniche', description: 'River hotel', cityId: 'CAI', countryCode: 'EG', starClass: 4, amenities: ['WiFi'] };
const tiers = [{ daysBefore: 30, refundPercentage: 100 }, { daysBefore: 7, refundPercentage: 50 }];
const notifications = [];
const refunds = [];

function cookies(response) { return response.headers.getSetCookie().map(value => value.split(';')[0]).join('; '); }

/** Every POST gets a fresh Idempotency-Key unless the test passes its own `key`, or `key: null` to send none. */
async function call(method, path, options = {}) {
  const key = options.key === undefined ? (method === 'POST' ? `key-${new Types.ObjectId()}` : undefined) : options.key;
  const headers = {
    ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }), Origin: ORIGIN,
    ...(options.cookie ? { Cookie: options.cookie } : {}), ...(key ? { 'Idempotency-Key': key } : {}),
  };
  const response = await fetch(`${base}/api${path}`, { method, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function login(email) {
  const response = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: JSON.stringify({ email, password: PASSWORD }) });
  assert.equal(response.status, 200, `login ${email}`);
  return cookies(response);
}

/** A registered traveller; returns the cookie and the user id. */
async function traveller(name) {
  const email = `traveller-${new Types.ObjectId()}@example.com`;
  const registered = await call('POST', '/auth/register', { body: { name, email, password: PASSWORD, consent: true } });
  assert.equal(registered.status, 201);
  return { cookie: await login(email), id: registered.body.id };
}

async function moderatorFor(hotelId) {
  const email = `moderator-${new Types.ObjectId()}@example.com`;
  const now = new Date();
  await connection.collection('users').insertOne({ name: 'Moderator', email, emailNormalized: email, passwordHash: await hashPassword(PASSWORD), phone: null, preferredCurrency: 'USD', role: 'HotelModerator', status: 'Active', moderatorAssignment: { kind: 'Hotel', providerId: new Types.ObjectId(hotelId) }, registrationConsent: null, mustChangePassword: false, failedLoginCount: 0, lockedUntil: null, revision: 0, eligibilityEpoch: 0, eligibilityChangedAt: now, createdAt: now, updatedAt: now });
  return login(email);
}

function cairoDate(days) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const get = type => parts.find(part => part.type === type).value;
  return new Date(Date.parse(`${get('year')}-${get('month')}-${get('day')}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

async function hotelWithRoom(nightlyPriceUsdMinor) {
  const created = await call('POST', '/hotels', { cookie: adminCookie, body: profile });
  const moderator = await moderatorFor(created.body.id);
  assert.equal((await call('PUT', `/hotels/${created.body.id}/policies`, { cookie: moderator, body: { checkInTime: '14:00', checkOutTime: '11:00', tiers } })).status, 200);
  const room = await call('POST', `/hotels/${created.body.id}/rooms`, { cookie: moderator, body: { roomNumber: '101', type: 'Double', bedCount: 1, maxOccupancy: 2, nightlyPriceUsdMinor } });
  assert.equal((await call('POST', `/hotels/${created.body.id}/rooms/${room.body.id}/availability`, { cookie: moderator, body: { ranges: [{ startDate: cairoDate(0), endDate: cairoDate(365) }] } })).status, 201);
  return { id: created.body.id, roomId: room.body.id };
}

/** A real API hold; returns its booking id as a string. */
async function hold(cookie, hotel, fromDay, nights) {
  const selection = { hotelId: hotel.id, checkInDate: cairoDate(fromDay), checkOutDate: cairoDate(fromDay + nights), rooms: [{ roomId: hotel.roomId, adultCount: 1, childrenAges: [] }] };
  const preview = await call('POST', '/hotel-bookings/preview', { cookie, body: selection });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  const held = await call('POST', '/hotel-bookings', { cookie, body: { selection, expectedPreviewFingerprint: preview.body.fingerprint } });
  assert.equal(held.status, 201, JSON.stringify(held.body));
  return held.body.summary.id;
}

/** Run one settlement operation inside a real transaction, the way Payments will call it. */
const inTransaction = operation => runDatabaseTransaction(connection, scope => operation(scope));
const booking = id => connection.collection('hotelBookings').findOne({ _id: new Types.ObjectId(id) });
const claimStates = async id => (await connection.collection('roomNightInventory').find({ bookingId: new Types.ObjectId(id) }).toArray()).map(claim => claim.state);
/** The bare confirmation Payments sends, with no acceptance recorded first. */
const confirmRaw = (id, providerSucceededAt) => inTransaction(scope => settlement.confirmPaidBooking({ bookingId: id, paymentId: new Types.ObjectId().toString(), providerSucceededAt }, scope));
/** The normal flow: the owner records acceptance of the frozen terms, then the paid hold is confirmed. */
async function confirm(id, providerSucceededAt) {
  const facts = await inTransaction(scope => settlement.readPaymentFacts(id, scope));
  await inTransaction(scope => settlement.recordPolicyAcceptance({ bookingId: id, actorId: facts.ownerId, policyFingerprint: facts.policyFingerprint }, scope));
  return confirmRaw(id, providerSucceededAt);
}
/** Everything a refused confirmation must leave untouched. */
async function snapshot(id) {
  const stored = await booking(id);
  return { status: stored.status, reference: stored.reference ?? null, revision: stored.revision, claims: await claimStates(id), notifications: notifications.filter(item => item.subjectId === id).length };
}
const pastDeadline = async id => {
  const past = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
  await connection.collection('hotelBookings').updateOne({ _id: new Types.ObjectId(id) }, { $set: { holdExpiresAt: past, holdExpiresAtEpochSeconds: past.getTime() / 1000, holdCreatedAtEpochSeconds: past.getTime() / 1000 - 600 } });
  await connection.collection('roomNightInventory').updateMany({ bookingId: new Types.ObjectId(id) }, { $set: { holdExpiresAt: past } });
};
/** Stand-ins for the integration layer (installed only where a test says so). */
function connectNotifications() { writer.append = async request => { notifications.push(request); return `notification-${notifications.length}`; }; }
function connectRefunds() { refundPort.requestCancellationRefund = async refund => { refunds.push(refund); }; }

before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  connection = app.get(getConnectionToken());
  for (const model of Object.values(connection.models)) await model.createIndexes();
  await connection.collection('countries').insertOne({ _id: 'EG', name: 'Egypt', currencyCode: 'EGP' });
  await connection.collection('cities').insertOne({ _id: 'CAI', name: 'Cairo', countryCode: 'EG' });
  await connection.collection('airports').insertOne({ _id: 'CAI', name: 'Cairo International', cityId: 'CAI', countryCode: 'EG', timeZone: 'Africa/Cairo' });
  await app.get(AccountsService).seedAdministrator('settlement-admin@example.com', PASSWORD);
  adminCookie = await login('settlement-admin@example.com');
  settlement = app.get(HOTEL_SETTLEMENT_OPERATIONS, { strict: false });
  writer = app.get(HOTEL_NOTIFICATION_WRITER, { strict: false });
  refundPort = app.get(HOTEL_REFUND_REQUESTS, { strict: false });
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('confirmation rolls back if its required notification cannot be written', async t => {
  const unavailable = new UnavailableNotificationWriter();
  t.mock.method(writer, 'append', unavailable.append);
  const hotel = await hotelWithRoom(10000);
  const owner = await traveller('Fail Closed');
  const id = await hold(owner.cookie, hotel, 40, 1);
  await assert.rejects(confirm(id, new Date()), error => error.getResponse().code === 'NOTIFICATION_INTEGRATION_UNAVAILABLE');
  assert.equal((await booking(id)).status, 'PendingPayment');
  assert.deepEqual(await claimStates(id), ['Held'], 'the whole confirmation rolled back');
});

test('PAY-01/02 payment facts, held policies and one-time policy acceptance on the hotel clock', async () => {
  const hotel = await hotelWithRoom(10000);
  const owner = await traveller('Facts Owner');
  const id = await hold(owner.cookie, hotel, 45, 2);
  const facts = await inTransaction(scope => settlement.readPaymentFacts(id, scope));
  assert.deepEqual([facts.ownerId, facts.status, facts.totalUsdMinor, facts.invalidated, facts.policyAcceptedAt], [owner.id, 'PendingPayment', 20000, false, null]);
  assert.match(facts.policyFingerprint, /^[a-f0-9]{64}$/);
  assert.equal(await inTransaction(scope => settlement.readPaymentFacts(new Types.ObjectId().toString(), scope)), null);
  const policies = await inTransaction(scope => settlement.readHeldPolicies(id, scope));
  assert.deepEqual([policies.hotelPolicy.timeZone, policies.hotelPolicy.tiers, policies.policyFingerprint], ['Africa/Cairo', tiers, facts.policyFingerprint]);

  const accept = (actorId, policyFingerprint, bookingId) => inTransaction(scope => settlement.recordPolicyAcceptance({ bookingId: bookingId ?? id, actorId, policyFingerprint }, scope));
  assert.deepEqual(await accept(new Types.ObjectId().toString(), facts.policyFingerprint), { accepted: false, reason: 'BookingNotFound' }, 'another actor learns nothing');
  assert.deepEqual(await accept(owner.id, 'f'.repeat(64)), { accepted: false, reason: 'FingerprintMismatch' });
  const accepted = await accept(owner.id, facts.policyFingerprint);
  assert.equal(accepted.accepted, true);
  assert.equal((await accept(owner.id, facts.policyFingerprint)).acceptedAt, accepted.acceptedAt, 'never overwritten');
  assert.equal((await inTransaction(scope => settlement.readPaymentFacts(id, scope))).policyAcceptedAt, accepted.acceptedAt);

  const storedId = new Types.ObjectId(id);
  await connection.collection('hotelBookings').updateOne({ _id: storedId }, { $set: { invalidation: { reason: 'ProviderDeactivated' } } });
  assert.deepEqual(await accept(owner.id, facts.policyFingerprint), { accepted: false, reason: 'BookingNotAcceptable' });
  await connection.collection('hotelBookings').updateOne({ _id: storedId }, { $set: { invalidation: null } });
  await pastDeadline(id);
  assert.deepEqual(await accept(owner.id, facts.policyFingerprint), { accepted: false, reason: 'BookingNotAcceptable' });
  assert.equal((await booking(id)).policyAcceptedAt.toISOString(), accepted.acceptedAt);

  const late = await hold(owner.cookie, hotel, 50, 1);
  await pastDeadline(late);
  const lateFacts = await inTransaction(scope => settlement.readPaymentFacts(late, scope));
  assert.deepEqual(await accept(owner.id, lateFacts.policyFingerprint, late), { accepted: false, reason: 'BookingNotAcceptable' });
});

test('HTL-17 confirmation rechecks deadline, invalidation, eligibility and owned claims, and writes one notification', async () => {
  connectNotifications();
  const hotel = await hotelWithRoom(10000);
  const owner = await traveller('Confirm Owner');
  const id = await hold(owner.cookie, hotel, 60, 2);
  const result = await confirm(id, new Date());
  assert.deepEqual(result, { outcome: 'Confirmed', bookingReference: `HTL-${id.toUpperCase()}` });
  const stored = await booking(id);
  assert.deepEqual([stored.status, stored.reference], ['Confirmed', result.bookingReference]);
  assert.deepEqual(await claimStates(id), ['Booked', 'Booked']);
  assert.ok((await connection.collection('roomNightInventory').find({ bookingId: stored._id }).toArray()).every(claim => claim.holdExpiresAt === null));
  const sent = notifications.filter(item => item.subjectId === id);
  assert.deepEqual(sent.map(item => [item.recipientId, item.subjectKind, item.message.kind, item.message.bookingReference]), [[owner.id, 'HotelBooking', 'BookingConfirmation', result.bookingReference]]);
  assert.deepEqual(await confirm(id, new Date()), { outcome: 'AlreadyConfirmed', bookingReference: result.bookingReference });
  assert.equal(notifications.filter(item => item.subjectId === id).length, 1, 'a repeat writes no second notification');
  const details = await call('GET', `/hotel-bookings/${id}`, { cookie: owner.cookie });
  assert.deepEqual([details.body.summary.status, details.body.summary.reference], ['Confirmed', result.bookingReference]);

  const atDeadline = await hold(owner.cookie, hotel, 70, 1);
  assert.deepEqual(await confirm(atDeadline, (await booking(atDeadline)).holdExpiresAt), { outcome: 'NotConfirmable', reason: 'HoldExpired', invalidationCause: null }, 'success at the deadline is too late');
  assert.equal((await booking(atDeadline)).status, 'PendingPayment');

  const expired = await hold(owner.cookie, hotel, 72, 1);
  await pastDeadline(expired);
  assert.deepEqual(await inTransaction(scope => settlement.expireUnpaidHold(expired, scope)), { outcome: 'Expired' });
  assert.deepEqual(await confirm(expired, new Date()), { outcome: 'NotConfirmable', reason: 'NotPendingPayment', invalidationCause: null }, 'an expired hold is no longer pending');

  const lostClaim = await hold(owner.cookie, hotel, 74, 2);
  await connection.collection('roomNightInventory').deleteOne({ bookingId: new Types.ObjectId(lostClaim) });
  assert.deepEqual(await confirm(lostClaim, new Date()), { outcome: 'NotConfirmable', reason: 'ClaimsUnavailable', invalidationCause: null }, 'no source invalidation is fabricated');

  const closedHotel = await hold(owner.cookie, hotel, 76, 1);
  await connection.collection('hotels').updateOne({ _id: new Types.ObjectId(hotel.id) }, { $set: { status: 'Deactivated' } });
  assert.equal((await confirm(closedHotel, new Date())).invalidationCause, 'ProviderDeactivated');
  await connection.collection('hotels').updateOne({ _id: new Types.ObjectId(hotel.id) }, { $set: { status: 'Active' } });

  const suspended = await hold(owner.cookie, hotel, 78, 1);
  await connection.collection('users').updateOne({ _id: new Types.ObjectId(owner.id) }, { $set: { status: 'Suspended' }, $inc: { eligibilityEpoch: 1 } });
  assert.equal((await confirm(suspended, new Date())).invalidationCause, 'TravellerIneligible');
  assert.equal((await booking(suspended)).status, 'PendingPayment');
});

test('HTL-17/18 confirmation needs exactly every selected room for every night: moved, foreign-room and extra claims are refused with no side effects', async () => {
  connectNotifications();
  const hotel = await hotelWithRoom(10000);
  const owner = await traveller('Exact Claims Owner');
  const accept = async id => {
    const facts = await inTransaction(scope => settlement.readPaymentFacts(id, scope));
    await inTransaction(scope => settlement.recordPolicyAcceptance({ bookingId: id, actorId: facts.ownerId, policyFingerprint: facts.policyFingerprint }, scope));
  };
  const refused = async (id, label) => {
    await accept(id);
    const before = await snapshot(id);
    assert.deepEqual(await confirmRaw(id, new Date()), { outcome: 'NotConfirmable', reason: 'ClaimsUnavailable', invalidationCause: null }, label);
    assert.deepEqual(await snapshot(id), before, `${label}: nothing changed, no claim booked, no notification`);
  };

  // Two nights, same claim count, but one night moved to another valid day.
  const moved = await hold(owner.cookie, hotel, 100, 2);
  await connection.collection('roomNightInventory').updateOne({ bookingId: new Types.ObjectId(moved), stayDate: cairoDate(101) }, { $set: { stayDate: cairoDate(140) } });
  await refused(moved, 'moved night');

  // Same count, but one claim belongs to another room.
  const foreign = await hold(owner.cookie, hotel, 104, 2);
  await connection.collection('roomNightInventory').updateOne({ bookingId: new Types.ObjectId(foreign), stayDate: cairoDate(105) }, { $set: { roomId: new Types.ObjectId() } });
  await refused(foreign, 'foreign room');

  // Every expected claim plus one extra night.
  const extra = await hold(owner.cookie, hotel, 108, 1);
  const extraClaim = (await connection.collection('roomNightInventory').findOne({ bookingId: new Types.ObjectId(extra) }));
  await connection.collection('roomNightInventory').insertOne({ ...extraClaim, _id: new Types.ObjectId(), stayDate: cairoDate(141) });
  await refused(extra, 'extra claim');
});

test('PAY-02 a paid hold without recorded acceptance is not confirmed; invalid success instants are rejected first', async () => {
  connectNotifications();
  const hotel = await hotelWithRoom(10000);
  const owner = await traveller('Acceptance Owner');
  const id = await hold(owner.cookie, hotel, 112, 1);
  const before = await snapshot(id);
  assert.deepEqual(await confirmRaw(id, new Date()), { outcome: 'NotConfirmable', reason: 'PolicyNotAccepted', invalidationCause: null });
  assert.deepEqual(await snapshot(id), before, 'nothing changed and no notification');

  for (const invalid of [new Date('invalid'), new Date(Number.NaN)]) {
    await assert.rejects(confirm(id, invalid), error => error.getStatus() === 400, 'a malformed instant is rejected');
  }
  assert.equal((await booking(id)).status, 'PendingPayment', 'even with acceptance recorded, an invalid instant confirms nothing');
  assert.equal(notifications.filter(item => item.subjectId === id).length, 0);
  // The successful case with actual recorded acceptance, strictly before the deadline.
  assert.equal((await confirmRaw(id, new Date())).outcome, 'Confirmed');
});

test('PAY-01/GEN-11 refusals follow the approved owner outcome order, write nothing and carry a cause only for HoldInvalidated', async () => {
  connectNotifications();
  const hotel = await hotelWithRoom(10000);
  const owner = await traveller('Order Owner');
  const revisions = async () => [
    (await connection.collection('hotels').findOne({ _id: new Types.ObjectId(hotel.id) })).revision,
    (await connection.collection('users').findOne({ _id: new Types.ObjectId(owner.id) })).revision,
  ];
  const refused = async (id, at, expected, label) => {
    const before = [await snapshot(id), await revisions()];
    assert.deepEqual(await confirmRaw(id, at), { outcome: 'NotConfirmable', ...expected }, label);
    assert.deepEqual([await snapshot(id), await revisions()], before, `${label}: no booking, claim, hotel, account or notification write`);
  };
  const deadline = async id => (await booking(id)).holdExpiresAt;

  // NotPendingPayment comes first: an expired hold with a recorded invalidation still reports no cause.
  const expired = await hold(owner.cookie, hotel, 150, 1);
  await connection.collection('hotelBookings').updateOne({ _id: new Types.ObjectId(expired) }, { $set: { status: 'Expired', invalidation: { reason: 'ProviderDeactivated' } } });
  await refused(expired, new Date(), { reason: 'NotPendingPayment', invalidationCause: null }, 'expired and invalidated');

  // HoldInvalidated (hotel) before HoldExpired and PolicyNotAccepted: late success, no acceptance, hotel deactivated.
  const closed = await hold(owner.cookie, hotel, 152, 1);
  await connection.collection('hotels').updateOne({ _id: new Types.ObjectId(hotel.id) }, { $set: { status: 'Deactivated' } });
  await refused(closed, await deadline(closed), { reason: 'HoldInvalidated', invalidationCause: 'ProviderDeactivated' }, 'hotel deactivated, late, unaccepted');
  await connection.collection('hotels').updateOne({ _id: new Types.ObjectId(hotel.id) }, { $set: { status: 'Active' } });

  // HoldExpired before PolicyNotAccepted.
  const late = await hold(owner.cookie, hotel, 154, 1);
  await refused(late, await deadline(late), { reason: 'HoldExpired', invalidationCause: null }, 'late and unaccepted');

  // PolicyNotAccepted before ClaimsUnavailable.
  const unaccepted = await hold(owner.cookie, hotel, 156, 2);
  await connection.collection('roomNightInventory').deleteOne({ bookingId: new Types.ObjectId(unaccepted) });
  await refused(unaccepted, new Date(), { reason: 'PolicyNotAccepted', invalidationCause: null }, 'unaccepted with a missing claim');

  // HoldInvalidated (traveller) before HoldExpired, read without bumping the account revision.
  const suspended = await hold(owner.cookie, hotel, 159, 1);
  await connection.collection('users').updateOne({ _id: new Types.ObjectId(owner.id) }, { $set: { status: 'Suspended' }, $inc: { eligibilityEpoch: 1 } });
  await refused(suspended, await deadline(suspended), { reason: 'HoldInvalidated', invalidationCause: 'TravellerIneligible' }, 'traveller ineligible and late');
});

test('PAY-03 payment facts carry the hotel booking reference once confirmed and null otherwise', async () => {
  connectNotifications();
  const hotel = await hotelWithRoom(3333);
  const owner = await traveller('Reference Owner');
  // Check-in 3 days ahead: no tier applies, so cancelling refunds 0 and never calls the (fail-closed) refund port.
  const referenceOf = async id => (await inTransaction(scope => settlement.readPaymentFacts(id, scope))).bookingReference;

  // Not confirmed: a pending hold, also after acceptance, and an expired hold have no reference.
  const pending = await hold(owner.cookie, hotel, 3, 1);
  assert.equal(await referenceOf(pending), null, 'pending hold');
  const facts = await inTransaction(scope => settlement.readPaymentFacts(pending, scope));
  await inTransaction(scope => settlement.recordPolicyAcceptance({ bookingId: pending, actorId: facts.ownerId, policyFingerprint: facts.policyFingerprint }, scope));
  assert.equal(await referenceOf(pending), null, 'accepted but unpaid hold');
  const expired = await hold(owner.cookie, hotel, 5, 1);
  await pastDeadline(expired);
  await inTransaction(scope => settlement.expireUnpaidHold(expired, scope));
  assert.equal(await referenceOf(expired), null, 'never-confirmed expired hold');

  // Confirmed: the reference the confirmation returned, kept after the booking is cancelled (refund notification).
  const confirmed = await confirmRaw(pending, new Date());
  assert.equal(confirmed.outcome, 'Confirmed');
  assert.equal(await referenceOf(pending), confirmed.bookingReference);
  assert.equal(confirmed.bookingReference, `HTL-${pending.toUpperCase()}`);
  const quote = (await call('GET', `/hotel-bookings/${pending}/cancellation-quote`, { cookie: owner.cookie })).body;
  const cancelled = await call('POST', `/hotel-bookings/${pending}/cancel`, { cookie: owner.cookie, key: 'reference-cancel', body: { confirmed: true, quoteFingerprint: quote.fingerprint } });
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
  const afterCancel = await inTransaction(scope => settlement.readPaymentFacts(pending, scope));
  assert.deepEqual([afterCancel.status, afterCancel.bookingReference], ['Cancelled', confirmed.bookingReference]);
});

test('HTL-17 a failing notification rolls the whole confirmation back', async () => {
  const hotel = await hotelWithRoom(10000);
  const owner = await traveller('Rollback Owner');
  const id = await hold(owner.cookie, hotel, 80, 1);
  writer.append = async () => { throw new Error('notification store unavailable'); };
  await assert.rejects(confirm(id, new Date()), /notification store unavailable/);
  const stored = await booking(id);
  assert.deepEqual([stored.status, stored.reference ?? null], ['PendingPayment', null]);
  assert.deepEqual(await claimStates(id), ['Held']);
  connectNotifications();
  assert.equal((await confirm(id, new Date())).outcome, 'Confirmed', 'a retry after recovery confirms');
});

test('HTL-18 expireUnpaidHold uses the hotel clock and releases only its own claims once', async () => {
  connectNotifications();
  const hotel = await hotelWithRoom(10000);
  const owner = await traveller('Expiry Owner');
  const id = await hold(owner.cookie, hotel, 90, 1);
  const neighbour = await hold(owner.cookie, hotel, 91, 1);
  assert.deepEqual(await inTransaction(scope => settlement.expireUnpaidHold(id, scope)), { outcome: 'NotYetDue' });
  await pastDeadline(id);
  assert.deepEqual(await inTransaction(scope => settlement.expireUnpaidHold(id, scope)), { outcome: 'Expired' });
  assert.deepEqual(await claimStates(id), []);
  assert.deepEqual(await claimStates(neighbour), ['Held'], 'other bookings keep their claims');
  assert.deepEqual(await inTransaction(scope => settlement.expireUnpaidHold(id, scope)), { outcome: 'AlreadyFinal' });
  await confirm(neighbour, new Date());
  assert.deepEqual(await inTransaction(scope => settlement.expireUnpaidHold(neighbour, scope)), { outcome: 'AlreadyFinal' });
});

test('HTL-21 cancellation releases the nights once, hands a positive refund to Payments and replays by key', async () => {
  connectNotifications();
  const hotel = await hotelWithRoom(3333);
  const owner = await traveller('Cancel Owner');
  const quoteOf = async id => (await call('GET', `/hotel-bookings/${id}/cancellation-quote`, { cookie: owner.cookie })).body;
  const cancel = (id, quoteFingerprint, key) => call('POST', `/hotel-bookings/${id}/cancel`, { cookie: owner.cookie, key, body: { confirmed: true, quoteFingerprint } });

  // 3 days before check-in no tier applies, so the refund is 0: no refund port call, even fail-closed.
  const zero = await hold(owner.cookie, hotel, 3, 1);
  await confirm(zero, new Date());
  const zeroQuote = await quoteOf(zero);
  assert.equal(zeroQuote.refundUsdMinor, 0);
  const zeroCancelled = await cancel(zero, zeroQuote.fingerprint, 'cancel-zero');
  assert.deepEqual([zeroCancelled.status, zeroCancelled.body.summary.status, zeroCancelled.body.cancellation.refundUsdMinor], [200, 'Cancelled', 0]);

  // 10 days before check-in: 50% of 3333 cents, half-up = 1667. The test confirmation did not create a payment, so cancellation must roll back.
  const id = await hold(owner.cookie, hotel, 10, 1);
  await confirm(id, new Date());
  const quote = await quoteOf(id);
  assert.equal(quote.refundUsdMinor, 1667);
  const blocked = await cancel(id, quote.fingerprint, 'cancel-1');
  assert.deepEqual([blocked.status, blocked.body.code], [409, 'STATE_CONFLICT']);
  assert.deepEqual([(await booking(id)).status, await claimStates(id)], ['Confirmed', ['Booked']]);

  connectRefunds();
  assert.equal((await call('POST', `/hotel-bookings/${id}/cancel`, { cookie: owner.cookie, body: { confirmed: false, quoteFingerprint: quote.fingerprint } })).status, 400);
  assert.equal((await call('POST', `/hotel-bookings/${id}/cancel`, { cookie: owner.cookie, key: null, body: { confirmed: true, quoteFingerprint: quote.fingerprint } })).status, 400);
  assert.equal((await call('POST', `/hotel-bookings/${id}/cancel`, { cookie: (await traveller('Stranger')).cookie, body: { confirmed: true, quoteFingerprint: quote.fingerprint } })).body.code, 'HOTEL_BOOKING_NOT_FOUND');
  assert.equal((await cancel(id, 'f'.repeat(64), 'cancel-stale')).body.code, 'CANCELLATION_QUOTE_CHANGED');

  const cancelled = await cancel(id, quote.fingerprint, 'cancel-2');
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
  assert.deepEqual([cancelled.body.summary.status, cancelled.body.cancellation.cause, cancelled.body.cancellation.refundUsdMinor], ['Cancelled', 'User', 1667]);
  assert.deepEqual(await claimStates(id), [], 'every night released');
  const handed = refunds.filter(item => item.bookingId === id);
  assert.deepEqual(handed.map(item => [item.recipientId, item.amountUsdMinor, item.currency, item.policyBasis.refundPercentage, item.policyBasis.remainingDays]), [[owner.id, 1667, 'USD', 50, 10]]);
  assert.equal(handed[0].paymentId, undefined, 'Hotels never handles payment identities');

  const replay = await cancel(id, quote.fingerprint, 'cancel-2');
  assert.deepEqual([replay.status, replay.body.summary.status], [200, 'Cancelled']);
  assert.equal(refunds.filter(item => item.bookingId === id).length, 1, 'a replay requests no second refund');
  assert.equal((await cancel(id, 'e'.repeat(64), 'cancel-2')).body.code, 'STATE_CONFLICT');
  assert.equal((await cancel(id, quote.fingerprint, 'cancel-3')).body.code, 'CANCELLATION_NOT_ALLOWED');
  // The released night can be held again.
  await hold(owner.cookie, hotel, 10, 1);
});

test('HTL-21 the owning cancel operation itself requires explicit confirmation, for every caller', async () => {
  connectNotifications();
  connectRefunds();
  const hotel = await hotelWithRoom(3333);
  const owner = await traveller('Direct Cancel Owner');
  const id = await hold(owner.cookie, hotel, 20, 1);
  await confirm(id, new Date());
  const quote = (await call('GET', `/hotel-bookings/${id}/cancellation-quote`, { cookie: owner.cookie })).body;
  const service = app.get(HotelReservationsService);
  const actor = { id: owner.id, name: 'Direct Cancel Owner', role: 'RegisteredUser', status: 'Active', preferredCurrency: 'USD', mustChangePassword: false, moderatorAssignment: null };
  const refundsBefore = refunds.filter(item => item.bookingId === id).length;
  for (const [label, confirmation] of [['false', { confirmed: false, quoteFingerprint: quote.fingerprint }], ['absent', { quoteFingerprint: quote.fingerprint }]]) {
    await assert.rejects(service.cancelReservation(actor, id, confirmation, `direct-${label}`, new Date()),
      error => error.getStatus() === 400 && error.getResponse().fieldErrors.some(item => item.field === 'confirmed'), label);
    assert.equal(await connection.collection('hotelRequestKeys').countDocuments({ requestKey: `direct-${label}` }), 0, `${label}: no key record`);
  }
  assert.deepEqual([(await booking(id)).status, await claimStates(id)], ['Confirmed', ['Booked']], 'booking and claims unchanged');
  assert.equal(refunds.filter(item => item.bookingId === id).length, refundsBefore, 'no refund requested');
  const httpFalse = await call('POST', `/hotel-bookings/${id}/cancel`, { cookie: owner.cookie, body: { confirmed: false, quoteFingerprint: quote.fingerprint } });
  assert.equal(httpFalse.status, 400);
  // With explicit confirmation the same direct call cancels.
  assert.equal((await service.cancelReservation(actor, id, { confirmed: true, quoteFingerprint: quote.fingerprint }, 'direct-true', new Date())).summary.status, 'Cancelled');
});

test('HTL-21 the cancel route is documented in Swagger', async () => {
  const document = await (await fetch(`${base}/api/openapi.json`)).json();
  const operation = document.paths['/api/hotel-bookings/{id}/cancel']?.post;
  assert.ok(operation?.summary.includes('HTL-21'));
  assert.ok(operation.parameters.some(parameter => parameter.name === 'Idempotency-Key' && parameter.required));
  assert.ok(operation.responses['503']);
  assert.equal(operation.requestBody.content['application/json'].schema.$ref, '#/components/schemas/HotelCancellationConfirmDto');
  assert.ok(document.components.schemas.CancellationConfirmDto, 'Flights retains its own cancellation request schema');
});
