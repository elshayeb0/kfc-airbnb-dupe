import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { runDatabaseTransaction } from '../dist/database/transaction.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { FlightLifecycleService } from '../dist/modules/flights/flight-lifecycle.service.js';
import { FLIGHT_PAYMENT_BOOKING_SOURCE } from '../dist/modules/flights/settlement-contracts.js';
import { startTestDatabase } from './helpers.mjs';
import { createComposedFlightsApp, createRecordingPorts } from './flights-test-app.mjs';

let database, app, base, connection, lifecycle, source, ports, adminCookie, moderator, otherModerator, traveler, otherTraveler, travelerId;
const headers = { 'Content-Type': 'application/json', Origin: 'http://localhost:3000' };
const cookiesOf = response => response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
/** FLT-01/03/04: the create routes need an Idempotency-Key; each call gets a fresh one unless the test passes its own. */
const creationKey = (method, path) => method === 'POST' && /^\/(airlines|flights)$|^\/flights\/[^/]+\/cabins$/.test(path) ? { 'Idempotency-Key': randomUUID() } : {};
function call(method, path, cookie, body, extra = {}) {
  return fetch(`${base}/api${path}`, { method, headers: { ...headers, ...creationKey(method, path), ...extra, ...(cookie ? { Cookie: cookie } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
async function login(email, password) {
  const response = await call('POST', '/auth/login', '', { email, password });
  assert.equal(response.status, 200);
  return cookiesOf(response);
}
async function moderatorFor(email, airlineId) {
  await call('POST', '/auth/register', '', { name: 'Moderator', email, password: 'travel12345', consent: true });
  await connection.collection('users').updateOne({ emailNormalized: email }, { $set: { role: 'AirlineModerator', moderatorAssignment: { kind: 'Airline', providerId: new Types.ObjectId(airlineId) }, registrationConsent: null } });
  return login(email, 'travel12345');
}
/** Cairo-local calendar date `days` from now, for flights that must depart soon. */
const cairoDate = days => new Date(Date.now() + days * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
async function scheduled(number, from, to, date, departure, arrival, capacity) {
  const created = await call('POST', '/flights', moderator, { flightNumber: number, departureAirportCode: from, arrivalAirportCode: to, departureLocal: { date, time: departure }, arrivalLocal: { date, time: arrival } });
  assert.equal(created.status, 201, JSON.stringify(await created.clone().json()));
  const { id } = await created.json();
  assert.equal((await call('POST', `/flights/${id}/cabins`, moderator, { cabinClass: 'Economy', capacity, fareUsdMinor: 20000, freeBagCount: 1, maxBagWeightKg: 23 })).status, 201);
  return id;
}
const adult = (overrides = {}) => ({ fullName: 'Ada Adult', birthDate: '1990-05-01', documentNumber: 'P1234567', extraBags: 0, bagWeightKg: 0, ...overrides });
async function held(cookie, segments, passengers, key) {
  const selection = { segments: segments.map(flightId => ({ flightId, cabinClass: 'Economy' })), passengers };
  const quote = await (await call('POST', '/flight-bookings', cookie, selection)).json();
  const response = await call('POST', '/flight-bookings/hold', cookie, { selection, expectedPreviewFingerprint: quote.fingerprint }, { 'Idempotency-Key': key });
  assert.equal(response.status, 201, JSON.stringify(await response.clone().json()));
  return (await response.json()).summary;
}
/** PAY-02 as Payments drives it: read the held terms' fingerprint and accept it for the owner. */
const accept = (bookingId, ownerId) => runDatabaseTransaction(connection, async scope => {
  const facts = await source.readPaymentBookingFacts('Flight', bookingId, scope);
  return source.recordPolicyAcceptance({ bookingKind: 'Flight', bookingId, actorId: ownerId, policyFingerprint: facts.policyFingerprint }, scope);
});
/** PAY-01 as Payments drives it after verifying Stripe success. */
const confirm = (bookingId, providerSucceededAt = new Date()) => runDatabaseTransaction(connection, scope => source.confirmPaidBooking({ bookingKind: 'Flight', bookingId, paymentId: 'payment-1', providerSucceededAt }, scope));
async function confirmed(cookie, segments, passengers, key) {
  const summary = await held(cookie, segments, passengers, key);
  assert.equal((await accept(summary.id, summary.owner.id)).accepted, true);
  const result = await confirm(summary.id);
  assert.equal(result.outcome, 'Confirmed');
  ports.recordPayment(summary.id, summary.owner.id, summary.totalUsdMinor);
  return summary.id;
}
const bookingDoc = id => connection.collection('flightBookings').findOne({ _id: new Types.ObjectId(id) });
const flightDoc = id => connection.collection('flights').findOne({ _id: new Types.ObjectId(id) });
async function errorCode(response) { return (await response.json()).code; }
function overdue(bookingId) {
  const past = Math.floor(Date.now() / 1000) - 3600;
  return connection.collection('flightBookings').updateOne({ _id: new Types.ObjectId(bookingId) }, { $set: { holdCreatedAtEpochSeconds: past, holdExpiresAtEpochSeconds: past + 600, holdExpiresAt: new Date((past + 600) * 1000) } });
}

before(async () => {
  database = await startTestDatabase();
  ports = createRecordingPorts();
  app = await createComposedFlightsApp(database, ports);
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  connection = app.get(getConnectionToken());
  lifecycle = app.get(FlightLifecycleService, { strict: false });
  source = app.get(FLIGHT_PAYMENT_BOOKING_SOURCE, { strict: false });
  for (const model of Object.values(connection.models)) await model.createIndexes();
  await connection.models.Airport.collection.insertMany([
    { _id: 'CAI', name: 'Cairo International', cityId: 'CAIRO', countryCode: 'EG', timeZone: 'Africa/Cairo' },
    { _id: 'LHR', name: 'London Heathrow', cityId: 'LONDON', countryCode: 'GB', timeZone: 'Europe/London' },
  ]);
  await app.get(AccountsService, { strict: false }).seedAdministrator('admin@example.com', 'AdminPassword123');
  adminCookie = await login('admin@example.com', 'AdminPassword123');
  const airline = await (await call('POST', '/airlines', adminCookie, { name: 'Air Test', code: 'AT' })).json();
  const other = await (await call('POST', '/airlines', adminCookie, { name: 'Other Air', code: 'OT' })).json();
  moderator = await moderatorFor('mod@example.com', airline.id);
  otherModerator = await moderatorFor('mod-ot@example.com', other.id);
  await call('PUT', `/airlines/${airline.id}/baggage-policy`, moderator, { extraBagUnitPriceUsdMinor: 3000, maxExtraBagCount: 2 });
  await call('PUT', `/airlines/${airline.id}/cancellation-policy`, moderator, { tiers: [{ daysBefore: 7, refundPercentage: 100 }] });
  await call('POST', '/auth/register', '', { name: 'Traveler', email: 'traveler@example.com', password: 'travel12345', consent: true });
  traveler = await login('traveler@example.com', 'travel12345');
  travelerId = (await connection.collection('users').findOne({ emailNormalized: 'traveler@example.com' }))._id.toHexString();
  await call('POST', '/auth/register', '', { name: 'Other', email: 'other@example.com', password: 'travel12345', consent: true });
  otherTraveler = await login('other@example.com', 'travel12345');
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('FLT-23 verified payment confirms the hold, books its seats and issues a reference once', async () => {
  const flight = await scheduled('AT100', 'CAI', 'LHR', '2030-01-20', '10:00', '14:30', 10);
  const summary = await held(traveler, [flight], [adult(), adult({ documentNumber: 'P2' })], 'confirm-1');
  assert.equal((await accept(summary.id, summary.owner.id)).accepted, true);
  const first = await confirm(summary.id);
  assert.equal(first.outcome, 'Confirmed'); assert.match(first.bookingReference, /^FLT-[0-9A-F]{10}$/);
  const again = await confirm(summary.id);
  assert.deepEqual(again, { outcome: 'AlreadyConfirmed', bookingReference: first.bookingReference });
  assert.deepEqual(ports.notices.filter(notice => notice.subjectId === summary.id).map(notice => notice.message), [{ kind: 'BookingConfirmation', bookingReference: first.bookingReference }]);
  const cabin = (await flightDoc(flight)).cabins[0];
  assert.equal(cabin.heldSeats, 0); assert.equal(cabin.bookedSeats, 2);
  const stored = await bookingDoc(summary.id);
  assert.equal(stored.inventoryClaims[0].disposition, 'Booked');
  assert.equal(stored.flightMemberships[0].confirmedFromRevision, stored.flightMemberships[0].heldUntilRevision);
  assert.equal(await lifecycle.hasIncompleteConfirmedBooking(travelerId, new Date().toISOString()), true);
});

test('FLT-22/23 an expired hold cannot be confirmed and keeps its seats released', async () => {
  const flight = await scheduled('AT110', 'CAI', 'LHR', '2030-01-21', '10:00', '14:30', 10);
  const summary = await held(traveler, [flight], [adult()], 'late-1');
  await accept(summary.id, summary.owner.id);
  await overdue(summary.id);
  assert.deepEqual(await confirm(summary.id), { outcome: 'NotConfirmable', reason: 'HoldExpired', invalidationCause: null });
  assert.equal((await flightDoc(flight)).cabins[0].bookedSeats, 0);
});

test('FLT-23 the owner downloads a PDF e-ticket only for a confirmed booking', async () => {
  const flight = await scheduled('AT120', 'CAI', 'LHR', '2030-01-22', '10:00', '14:30', 10);
  const bookingId = await confirmed(traveler, [flight], [adult()], 'ticket-1');
  const response = await call('GET', `/flight-bookings/${bookingId}/e-ticket`, traveler);
  assert.equal(response.status, 200); assert.equal(response.headers.get('content-type'), 'application/pdf');
  const pdf = Buffer.from(await response.arrayBuffer()).toString('latin1');
  assert.ok(pdf.startsWith('%PDF-1.4')); assert.ok(pdf.includes('AT120')); assert.ok(pdf.trimEnd().endsWith('%%EOF'));
  assert.equal((await call('GET', `/flight-bookings/${bookingId}/e-ticket`, otherTraveler)).status, 404);
  const pending = await held(traveler, [flight], [adult()], 'ticket-2');
  assert.equal(await errorCode(await call('GET', `/flight-bookings/${pending.id}/e-ticket`, traveler)), 'TICKET_NOT_AVAILABLE');
});

test('FLT-25 bookings are grouped as Upcoming, Past, Cancelled, PendingPayment and Expired; details are scoped', async () => {
  const flight = await scheduled('AT130', 'CAI', 'LHR', '2030-01-23', '10:00', '14:30', 10);
  const upcoming = await confirmed(otherTraveler, [flight], [adult({ documentNumber: 'X98765432' })], 'group-up');
  const past = await confirmed(otherTraveler, [flight], [adult()], 'group-past');
  const pastFlight = await scheduled('AT131', 'CAI', 'LHR', '2030-01-24', '10:00', '14:30', 10);
  const pastBooking = await confirmed(otherTraveler, [pastFlight], [adult()], 'group-past-2');
  await connection.collection('flights').updateOne({ _id: new Types.ObjectId(pastFlight) }, { $set: { departureAt: new Date(Date.now() - 7_200_000), arrivalAt: new Date(Date.now() - 3_600_000) } });
  const pending = await held(otherTraveler, [flight], [adult()], 'group-pending');
  const expired = await held(otherTraveler, [flight], [adult()], 'group-expired');
  await overdue(expired.id);
  const group = async name => (await (await call('GET', `/flight-bookings?group=${name}`, otherTraveler)).json()).items.map(item => item.summary.id);
  assert.deepEqual((await group('Upcoming')).sort(), [upcoming, past].sort());
  assert.deepEqual(await group('Past'), [pastBooking]);
  assert.deepEqual(await group('PendingPayment'), [pending.id]);
  assert.deepEqual(await group('Expired'), [expired.id]);
  assert.equal((await bookingDoc(pastBooking)).status, 'Completed');
  const all = await (await call('GET', '/flight-bookings', otherTraveler)).json();
  assert.equal(all.total, 5); assert.equal(all.pageSize, 10);
  assert.equal((await call('GET', '/flight-bookings?group=Later', otherTraveler)).status, 400);
  const own = await (await call('GET', `/flight-bookings/${upcoming}`, otherTraveler)).json();
  assert.equal(own.passengers[0].documentNumber, 'X98765432'); assert.match(own.summary.reference, /^FLT-/);
  assert.equal((await (await call('GET', `/flight-bookings/${upcoming}`, moderator)).json()).passengers[0].documentNumber, '****5432');
  assert.equal((await (await call('GET', `/flight-bookings/${upcoming}`, adminCookie)).json()).passengers[0].documentNumber, '****5432');
  assert.equal((await call('GET', `/flight-bookings/${upcoming}`, traveler)).status, 404);
  assert.equal((await call('GET', `/flight-bookings/${upcoming}`, otherModerator)).status, 404);
});

test('FLT-26 the owner sees the refund quote and cancels with it; seats return to inventory once', async () => {
  // Departing in about three days: no 7-day tier applies, so the refund is zero.
  const soon = await scheduled('AT140', 'CAI', 'LHR', cairoDate(3), '10:00', '14:30', 10);
  const bookingId = await confirmed(traveler, [soon], [adult()], 'cancel-1');
  const quoteResponse = await call('GET', `/flight-bookings/${bookingId}/cancellation-quote`, traveler);
  assert.equal(quoteResponse.status, 200);
  const quote = await quoteResponse.json();
  assert.equal(quote.refundUsdMinor, 0); assert.equal(quote.currency, 'USD'); assert.equal(quote.policyVersion, 1);
  assert.equal((await call('GET', `/flight-bookings/${bookingId}/cancellation-quote`, otherTraveler)).status, 404);
  const cancel = (body, key) => call('POST', `/flight-bookings/${bookingId}/cancel`, traveler, body, key === null ? {} : { 'Idempotency-Key': key });
  assert.equal(await errorCode(await cancel({ confirmed: true, quoteFingerprint: quote.fingerprint }, null)), 'IDEMPOTENCY_KEY_REQUIRED');
  assert.equal((await cancel({ confirmed: false, quoteFingerprint: quote.fingerprint }, 'c-1')).status, 400);
  assert.equal(await errorCode(await cancel({ confirmed: true, quoteFingerprint: 'old' }, 'c-1')), 'STALE_QUOTE');
  const cancelled = await cancel({ confirmed: true, quoteFingerprint: quote.fingerprint }, 'c-1');
  assert.equal(cancelled.status, 200);
  const view = await cancelled.json();
  assert.equal(view.summary.status, 'Cancelled'); assert.deepEqual([view.cancellation.cause, view.cancellation.refundUsdMinor], ['User', 0]);
  assert.equal((await flightDoc(soon)).cabins[0].bookedSeats, 0);
  assert.equal((await cancel({ confirmed: true, quoteFingerprint: quote.fingerprint }, 'c-1')).status, 200);
  assert.equal((await flightDoc(soon)).cabins[0].bookedSeats, 0);
  const cancelledGroup = await (await call('GET', '/flight-bookings?group=Cancelled', traveler)).json();
  assert.deepEqual(cancelledGroup.items.map(item => item.summary.id), [bookingId]);
});

test('FLT-26/PAY-03 a refundable cancellation requests the tier refund in the same transaction; departed bookings cannot be cancelled', async () => {
  const later = await scheduled('AT150', 'CAI', 'LHR', '2030-02-01', '10:00', '14:30', 10);
  const refundable = await confirmed(traveler, [later], [adult()], 'refund-1');
  const quote = await (await call('GET', `/flight-bookings/${refundable}/cancellation-quote`, traveler)).json();
  assert.equal(quote.refundUsdMinor, 20000);
  const cancelled = await call('POST', `/flight-bookings/${refundable}/cancel`, traveler, { confirmed: true, quoteFingerprint: quote.fingerprint }, { 'Idempotency-Key': 'r-1' });
  assert.equal(cancelled.status, 200);
  const view = await cancelled.json();
  assert.deepEqual([view.summary.status, view.cancellation.refundUsdMinor, view.summary.refund.status], ['Cancelled', 20000, 'Pending']);
  const [instruction] = ports.refundRequests.filter(request => request.bookingId === refundable);
  assert.deepEqual([instruction.amountUsdMinor, instruction.reason, instruction.recipientId, instruction.invalidationCause, instruction.policyBasis.refundPercentage, instruction.policyBasis.policyVersion], [20000, 'UserCancellation', travelerId, null, 100, 1]);
  assert.ok(instruction.policyBasis.remainingDays >= 7);
  assert.equal((await flightDoc(later)).cabins[0].bookedSeats, 0);
  assert.equal((await call('POST', `/flight-bookings/${refundable}/cancel`, traveler, { confirmed: true, quoteFingerprint: quote.fingerprint }, { 'Idempotency-Key': 'r-1' })).status, 200);
  assert.equal(ports.refundRequests.filter(request => request.bookingId === refundable).length, 1);
  const departedFlight = await scheduled('AT151', 'CAI', 'LHR', '2030-02-02', '10:00', '14:30', 10);
  const departed = await confirmed(traveler, [departedFlight], [adult()], 'departed-1');
  await connection.collection('flights').updateOne({ _id: new Types.ObjectId(departedFlight) }, { $set: { departureAt: new Date(Date.now() - 60_000) } });
  assert.equal(await errorCode(await call('GET', `/flight-bookings/${departed}/cancellation-quote`, traveler)), 'CANCELLATION_AFTER_DEPARTURE');
});


test('FLT-25 unauthorized refunded booking reads return 404 without invoking Payments', async () => {
  const flight = await scheduled('AT153', 'CAI', 'LHR', '2030-02-04', '10:00', '14:30', 10);
  const bookingId = await confirmed(traveler, [flight], [adult()], 'refund-auth-1');

  const quoteResponse = await call('GET', `/flight-bookings/${bookingId}/cancellation-quote`, traveler);
  assert.equal(quoteResponse.status, 200);

  const quote = await quoteResponse.json();
  assert.ok(quote.refundUsdMinor > 0);

  const cancelled = await call(
    'POST',
    `/flight-bookings/${bookingId}/cancel`,
    traveler,
    { confirmed: true, quoteFingerprint: quote.fingerprint },
    { 'Idempotency-Key': 'refund-auth-cancel-1' },
  );

  assert.equal(cancelled.status, 200);

  const originalReadRefund = ports.refunds.readRefund;
  let refundLookups = 0;

  ports.refunds.readRefund = async (...args) => {
    refundLookups += 1;
    return originalReadRefund(...args);
  };

  try {
    // A foreign traveler must not trigger a financial lookup.
    const foreign = await call('GET', `/flight-bookings/${bookingId}`, otherTraveler);
    assert.equal(foreign.status, 404);
    assert.equal(refundLookups, 0);

    // An unrelated airline moderator must also be denied.
    const unrelatedModerator = await call('GET', `/flight-bookings/${bookingId}`, otherModerator);
    assert.equal(unrelatedModerator.status, 404);
    assert.equal(refundLookups, 0);

    // The booking owner retains access to the refund details.
    const ownerResponse = await call('GET', `/flight-bookings/${bookingId}`, traveler);
    assert.equal(ownerResponse.status, 200);

    const ownerView = await ownerResponse.json();
    assert.equal(ownerView.summary.refund.status, 'Pending');
    assert.equal(refundLookups, 1);

    // Authorized airline staff retain access with masked documents.
    const staffResponse = await call('GET', `/flight-bookings/${bookingId}`, moderator);
    assert.equal(staffResponse.status, 200);

    const staffView = await staffResponse.json();
    assert.equal(staffView.passengers[0].documentNumber, '****4567');
    assert.equal(staffView.summary.refund, null);
    assert.equal(staffView.cancellation.refundUsdMinor, null);
    assert.equal(refundLookups, 1, 'Moderator detail must not read Payments');

    const providerResponse = await call('GET', `/flights/${flight}/bookings?status=Cancelled`, moderator);
    assert.equal(providerResponse.status, 200);
    const providerPage = await providerResponse.json();
    const providerBooking = providerPage.items.find(item => item.summary.id === bookingId);
    assert.ok(providerBooking);
    assert.equal(providerBooking.summary.refund, null);
    assert.equal(providerBooking.cancellation.refundUsdMinor, null);
    assert.equal(refundLookups, 1, 'Moderator list must not read Payments');

    const adminResponse = await call('GET', `/flight-bookings/${bookingId}`, adminCookie);
    assert.equal(adminResponse.status, 200);
    const adminView = await adminResponse.json();
    assert.equal(adminView.summary.refund.status, 'Pending');
    assert.equal(adminView.cancellation.refundUsdMinor, quote.refundUsdMinor);
    assert.equal(adminView.passengers[0].documentNumber, '****4567');
    assert.equal(refundLookups, 2, 'Administrator retains financial access');
  } finally {
    ports.refunds.readRefund = originalReadRefund;
  }
});


test('FLT-26/PAY-03 a fractional tier on an odd total requests exactly the Payments basis-point refund', async () => {
  const airlineId = (await connection.collection('airlines').findOne({ code: 'AT' }))._id.toHexString();
  const setTiers = tiers => call('PUT', `/airlines/${airlineId}/cancellation-policy`, moderator, { tiers });
  assert.equal((await setTiers([{ daysBefore: 7, refundPercentage: 64.6 }])).status, 200);
  try {
    const created = await call('POST', '/flights', moderator, { flightNumber: 'AT152', departureAirportCode: 'CAI', arrivalAirportCode: 'LHR', departureLocal: { date: '2030-02-03', time: '10:00' }, arrivalLocal: { date: '2030-02-03', time: '14:30' } });
    assert.equal(created.status, 201);
    const { id: flightId } = await created.json();
    assert.equal((await call('POST', `/flights/${flightId}/cabins`, moderator, { cabinClass: 'Economy', capacity: 5, fareUsdMinor: 250, freeBagCount: 1, maxBagWeightKg: 23 })).status, 201);
    const bookingId = await confirmed(traveler, [flightId], [adult()], 'fractional-1');
    const quote = await (await call('GET', `/flight-bookings/${bookingId}/cancellation-quote`, traveler)).json();
    assert.equal(quote.refundUsdMinor, 162, '250 cents at 64.6% is 162 cents, as Payments computes it');
    const cancelled = await call('POST', `/flight-bookings/${bookingId}/cancel`, traveler, { confirmed: true, quoteFingerprint: quote.fingerprint }, { 'Idempotency-Key': 'fractional-cancel' });
    assert.equal(cancelled.status, 200, JSON.stringify(await cancelled.clone().json()));
    const [instruction] = ports.refundRequests.filter(request => request.bookingId === bookingId);
    assert.deepEqual([instruction.amountUsdMinor, instruction.policyBasis.refundPercentage], [162, 64.6]);
  } finally {
    assert.equal((await setTiers([{ daysBefore: 7, refundPercentage: 100 }])).status, 200);
  }
});

test('FLT-29 the assigned moderator lists a flight\'s bookings and exports a safe passenger CSV', async () => {
  const flight = await scheduled('AT160', 'CAI', 'LHR', '2030-02-03', '10:00', '14:30', 10);
  const confirmedId = await confirmed(traveler, [flight], [adult({ fullName: '=HYPERLINK("x")', documentNumber: 'D11112222' })], 'provider-1');
  const soonCancelled = await held(traveler, [flight], [adult()], 'provider-pending');
  const page = await (await call('GET', `/flights/${flight}/bookings`, moderator)).json();
  assert.deepEqual(page.items.map(item => item.summary.id), [confirmedId]);
  assert.equal(page.items[0].passengers[0].documentNumber, '****2222');
  assert.ok(!page.items.some(item => item.summary.id === soonCancelled.id));
  assert.equal((await (await call('GET', `/flights/${flight}/bookings?status=Cancelled`, moderator)).json()).total, 0);
  assert.equal((await call('GET', `/flights/${flight}/bookings`, otherModerator)).status, 403);
  assert.equal((await call('GET', `/flights/${flight}/bookings`, traveler)).status, 403);
  const csv = await call('GET', `/flights/${flight}/passengers/export`, moderator);
  assert.equal(csv.status, 200); assert.match(csv.headers.get('content-type'), /^text\/csv/);
  const lines = (await csv.text()).trim().split('\r\n');
  assert.equal(lines[0], '"Reference","Status","Cabin","Passenger","Type","Seat","Extra bags"');
  assert.match(lines[1], /^"FLT-[0-9A-F]+","Confirmed","Economy","'=HYPERLINK\(""x""\)","Adult","Yes","0"$/);
  assert.ok(!lines.join('\n').includes('D11112222'));
});

test('FLT-06 cancelling a flight hides it and invalidates pending holds on both legs', async () => {
  const out = await scheduled('AT170', 'CAI', 'LHR', '2030-03-01', '10:00', '14:30', 10);
  const back = await scheduled('AT171', 'LHR', 'CAI', '2030-03-05', '09:00', '16:00', 10);
  const pending = await held(traveler, [out, back], [adult()], 'flight-cancel-1');
  const cancelFlight = (id, body, cookie = moderator) => call('POST', `/flights/${id}/cancel`, cookie, body, { 'Idempotency-Key': `fc-${id}` });
  assert.equal((await cancelFlight(out, {})).status, 400);
  assert.equal((await cancelFlight(out, { confirmed: true }, otherModerator)).status, 403);
  const response = await cancelFlight(out, { confirmed: true });
  assert.equal(response.status, 200); assert.equal((await response.json()).status, 'Cancelled');
  assert.equal((await call('GET', `/flights/${out}`, '')).status, 404);
  const stored = await bookingDoc(pending.id);
  assert.equal(stored.status, 'PendingPayment'); assert.equal(stored.invalidation.reason, 'FlightCancelled');
  assert.ok(stored.inventoryReleasedAt instanceof Date);
  assert.deepEqual(stored.inventoryClaims.map(claim => claim.disposition), ['Released', 'Released']);
  assert.equal((await flightDoc(out)).cabins[0].heldSeats, 0); assert.equal((await flightDoc(back)).cabins[0].heldSeats, 0);
  assert.deepEqual(await confirm(pending.id), { outcome: 'NotConfirmable', reason: 'HoldInvalidated', invalidationCause: 'FlightCancelled' });
  assert.equal((await cancelFlight(out, { confirmed: true })).status, 200);
});

test('FLT-06/PAY-03 cancelling a flight cancels its Confirmed bookings whole with a 100% refund and a notice; a flown outbound keeps its history', async () => {
  const cancelFlight = id => call('POST', `/flights/${id}/cancel`, moderator, { confirmed: true }, { 'Idempotency-Key': `fc-${id}` });
  const single = await scheduled('AT172', 'CAI', 'LHR', '2030-03-02', '10:00', '14:30', 10);
  const singleBooking = await confirmed(traveler, [single], [adult()], 'flight-cancel-2');
  assert.equal((await cancelFlight(single)).status, 200);
  const stored = await bookingDoc(singleBooking);
  assert.deepEqual([stored.status, stored.cancellation.cause, stored.cancellation.refundUsdMinor], ['Cancelled', 'Provider', stored.totalUsdMinor]);
  assert.equal((await flightDoc(single)).cabins[0].bookedSeats, 0);
  const [refund] = ports.refundRequests.filter(request => request.bookingId === singleBooking);
  assert.deepEqual([refund.amountUsdMinor, refund.reason, refund.policyBasis.refundPercentage, refund.invalidationCause], [stored.totalUsdMinor, 'ProviderCancellation', 100, null]);
  assert.deepEqual(ports.notices.filter(notice => notice.subjectId === singleBooking).map(notice => notice.message.kind), ['BookingConfirmation', 'BookingCancellation']);
  // A round trip whose outbound has already been flown: cancelling the return refunds the whole booking.
  const out = await scheduled('AT180', 'CAI', 'LHR', '2030-03-10', '10:00', '14:30', 10);
  const back = await scheduled('AT181', 'LHR', 'CAI', '2030-03-12', '09:00', '16:00', 10);
  const roundTrip = await confirmed(traveler, [out, back], [adult()], 'flown-1');
  await connection.collection('flights').updateOne({ _id: new Types.ObjectId(out) }, { $set: { departureAt: new Date(Date.now() - 7_200_000), arrivalAt: new Date(Date.now() - 3_600_000) } });
  assert.equal((await cancelFlight(back)).status, 200);
  const trip = await bookingDoc(roundTrip);
  assert.deepEqual([trip.status, trip.cancellation.refundUsdMinor], ['Cancelled', trip.totalUsdMinor]);
  assert.deepEqual(trip.inventoryClaims.map(claim => claim.disposition), ['Consumed', 'Released']);
  assert.equal((await flightDoc(out)).cabins[0].bookedSeats, 1);
  assert.equal((await flightDoc(back)).cabins[0].bookedSeats, 0);
  assert.equal(ports.refundRequests.filter(request => request.bookingId === roundTrip)[0].amountUsdMinor, trip.totalUsdMinor);
});

test('FLT-27 non-reserving modification quote derives route, cabin, passengers and price difference from the confirmed booking', async () => {
  const original = await scheduled('AT981', 'CAI', 'LHR', cairoDate(45), '10:00', '14:30', 6);
  const higher = await scheduled('AT982', 'CAI', 'LHR', cairoDate(46), '10:00', '14:30', 6);
  const lower = await scheduled('AT983', 'CAI', 'LHR', cairoDate(47), '10:00', '14:30', 6);
  const equal = await scheduled('AT984', 'CAI', 'LHR', cairoDate(48), '10:00', '14:30', 6);
  const reverse = await scheduled('AT985', 'LHR', 'CAI', cairoDate(49), '10:00', '17:30', 6);
  assert.equal((await call('PATCH', `/flights/${higher}/cabins/Economy`, moderator, { fareUsdMinor: 25000 })).status, 200);
  assert.equal((await call('PATCH', `/flights/${lower}/cabins/Economy`, moderator, { fareUsdMinor: 15000 })).status, 200);
  const id = await confirmed(traveler, [original], [adult({ extraBags: 1, bagWeightKg: 5 })], randomUUID());
  const path = `/flight-bookings/${id}/modification-quote`;
  const beforeBooking = await bookingDoc(id);
  const flightIds = [original, higher, lower, equal, reverse];
  const beforeFlights = await Promise.all(flightIds.map(flightDoc));
  const quote = async (replacementFlightId, segmentIndex = 0) => {
    const response = await call('POST', path, traveler, { replacementFlightId, segmentIndex });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  for (const [candidate, amount, delta] of [[higher, 28000, 5000], [lower, 18000, -5000], [equal, 23000, 0]]) {
    const result = await quote(candidate);
    assert.equal(result.bookingId, id);
    assert.equal(result.originalFlightId, original);
    assert.equal(result.replacement.flight.id, candidate);
    assert.equal(result.replacement.cabinClass, 'Economy');
    assert.equal(result.replacement.seatCount, 1);
    assert.equal(result.replacement.charges[0].baggageUsdMinor, 3000);
    assert.equal(result.originalTotalUsdMinor, 23000);
    assert.equal(result.replacementTotalUsdMinor, amount);
    assert.equal(result.differenceUsdMinor, delta);
    assert.equal(result.additionalPaymentUsdMinor, Math.max(0, delta));
    assert.equal(result.refundUsdMinor, Math.max(0, -delta));
    assert.equal(result.currency, 'USD');
    assert.equal(result.reservesInventory, false);
    assert.equal((await quote(candidate)).fingerprint, result.fingerprint);
    assert.ok(!JSON.stringify(result).includes('P1234567'));
  }
  for (const [candidate, segmentIndex, expected] of [[reverse, 0, 'MODIFICATION_ROUTE_MISMATCH'], [original, 0, 'SAME_FLIGHT'], [higher, 1, 'INVALID_SEGMENT']]) {
    const rejected = await call('POST', path, traveler, { replacementFlightId: candidate, segmentIndex });
    assert.equal(rejected.status, 400, await rejected.clone().text());
    assert.equal(await errorCode(rejected), expected);
  }
  const foreign = await call('POST', path, otherTraveler, { replacementFlightId: higher, segmentIndex: 0 });
  assert.equal(foreign.status, 404);
  assert.equal(await errorCode(foreign), 'NOT_FOUND');
  assert.equal((await call('POST', path, '', { replacementFlightId: higher, segmentIndex: 0 })).status, 401);
  assert.equal((await call('POST', path, adminCookie, { replacementFlightId: higher, segmentIndex: 0 })).status, 403);
  assert.deepEqual(await bookingDoc(id), beforeBooking);
  assert.deepEqual(await Promise.all(flightIds.map(flightDoc)), beforeFlights);
  const first = await quote(higher);
  assert.equal((await call('PATCH', `/flights/${higher}/cabins/Economy`, moderator, { fareUsdMinor: 26000 })).status, 200);
  const repriced = await quote(higher);
  assert.notEqual(repriced.fingerprint, first.fingerprint);
  assert.equal(repriced.differenceUsdMinor, 6000);
  const pending = await held(otherTraveler, [equal], [adult()], randomUUID());
  const pendingRejected = await call('POST', `/flight-bookings/${pending.id}/modification-quote`, otherTraveler, { replacementFlightId: higher, segmentIndex: 0 });
  assert.equal(pendingRejected.status, 409);
  assert.equal(await errorCode(pendingRejected), 'BOOKING_NOT_MODIFIABLE');
});


test('FLT-27 quote rejects a full replacement cabin and preserves the original round-trip prices and chronology', async () => {
  const outbound = await scheduled('AT986', 'CAI', 'LHR', cairoDate(50), '10:00', '14:30', 6);
  const inbound = await scheduled('AT987', 'LHR', 'CAI', cairoDate(55), '10:00', '17:30', 6);
  const later = await scheduled('AT988', 'LHR', 'CAI', cairoDate(56), '10:00', '17:30', 6);
  const tooEarly = await scheduled('AT989', 'LHR', 'CAI', cairoDate(49), '10:00', '17:30', 6);
  const full = await scheduled('AT990', 'LHR', 'CAI', cairoDate(57), '10:00', '17:30', 1);
  assert.equal((await call('PATCH', `/flights/${later}/cabins/Economy`, moderator, { fareUsdMinor: 24000 })).status, 200);
  const id = await confirmed(traveler, [outbound, inbound], [adult()], randomUUID());
  await held(otherTraveler, [full], [adult()], randomUUID());
  const path = `/flight-bookings/${id}/modification-quote`;
  const beforeBooking = await bookingDoc(id);
  const beforeOutbound = await flightDoc(outbound);
  const response = await call('POST', path, traveler, { replacementFlightId: later, segmentIndex: 1 });
  assert.equal(response.status, 200, await response.clone().text());
  const result = await response.json();
  assert.equal(result.originalTotalUsdMinor, 40000);
  assert.equal(result.replacementTotalUsdMinor, 44000);
  assert.equal(result.differenceUsdMinor, 4000);
  assert.equal(result.originalFlightId, inbound);
  assert.equal(result.replacement.flight.id, later);
  const tooEarlyResponse = await call('POST', path, traveler, { replacementFlightId: tooEarly, segmentIndex: 1 });
  assert.equal(tooEarlyResponse.status, 400);
  assert.equal(await errorCode(tooEarlyResponse), 'RETURN_BEFORE_OUTBOUND_ARRIVAL');
  const fullResponse = await call('POST', path, traveler, { replacementFlightId: full, segmentIndex: 1 });
  assert.equal(fullResponse.status, 409);
  assert.equal(await errorCode(fullResponse), 'INSUFFICIENT_SEATS');
  assert.deepEqual(await bookingDoc(id), beforeBooking);
  assert.deepEqual(await flightDoc(outbound), beforeOutbound);
});

test('FLT-27 internal journal reserves replacement seats atomically, preserves original evidence, rejects stale quotes and expires exactly once', async () => {
  const { FlightHoldsService } = await import('../dist/modules/flights/flight-holds.service.js');
  const { buildCollectionValidator } = await import('../dist/setup/collection-validator.js');
  const { flightDefinitions } = await import('../dist/modules/flights/persistence/flights.schemas.js');
  const service = app.get(FlightHoldsService, { strict: false });
  const definition = flightDefinitions.find(item => item.name === 'FlightModification');
  assert.ok(definition);
  await connection.db.command({ collMod: 'flightModifications', validator: buildCollectionValidator(definition), validationLevel: 'strict', validationAction: 'error' });
  const journals = connection.collection('flightModifications');
  const original = await scheduled('AT991', 'CAI', 'LHR', cairoDate(60), '10:00', '14:30', 6);
  const replacement = await scheduled('AT992', 'CAI', 'LHR', cairoDate(61), '10:00', '14:30', 2);
  const otherTarget = await scheduled('AT993', 'CAI', 'LHR', cairoDate(62), '10:00', '14:30', 2);
  const id = await confirmed(traveler, [original], [adult()], randomUUID());
  const actor = { id: travelerId, role: 'RegisteredUser', status: 'Active', mustChangePassword: false, name: 'Traveler', preferredCurrency: 'USD', moderatorAssignment: null };
  const input = { segmentIndex: 0, replacementFlightId: replacement };
  let now = new Date();
  const clock = { now: () => now };
  const originalBooking = await bookingDoc(id);
  const quote = await service.previewModification(actor, id, input, now);
  assert.equal((await call('PATCH', '/flights/' + replacement + '/cabins/Economy', moderator, { fareUsdMinor: 25000 })).status, 200);
  await assert.rejects(service.reserveModification(actor, id, input, quote.fingerprint, randomUUID(), clock), /updated replacement quote/);
  assert.equal(await journals.countDocuments({ bookingId: new Types.ObjectId(id) }), 0);
  assert.equal((await flightDoc(replacement)).cabins[0].heldSeats, 0);
  assert.deepEqual(await bookingDoc(id), originalBooking);
  const refreshed = await service.previewModification(actor, id, input, now);
  const key = randomUUID();
  const record = await service.reserveModification(actor, id, input, refreshed.fingerprint, key, clock);
  const stored = await journals.findOne({ _id: record._id });
  assert.equal(stored.status, 'Held');
  assert.equal(stored.deadline.getTime() - stored.heldAt.getTime(), 600000);
  assert.equal(stored.originalTotalUsdMinor, 20000);
  assert.equal(stored.replacementTotalUsdMinor, 25000);
  assert.deepEqual(stored.original, originalBooking.segments[0]);
  assert.deepEqual(stored.replacement.passengerCharges[0].passengerId, originalBooking.passengers[0].passengerId);
  assert.equal((await flightDoc(original)).cabins[0].bookedSeats, 1);
  assert.equal((await flightDoc(replacement)).cabins[0].heldSeats, 1);
  const afterBooking = await bookingDoc(id);
  assert.equal(afterBooking.status, 'Confirmed');
  for (const field of ['segments', 'passengers', 'policySnapshot', 'totalUsdMinor', 'inventoryClaims', 'flightMemberships', 'reference']) assert.deepEqual(afterBooking[field], originalBooking[field]);
  assert.equal(afterBooking.revision, originalBooking.revision + 1);
  const replay = await service.reserveModification(actor, id, input, refreshed.fingerprint, key, clock);
  assert.deepEqual(replay._id, record._id);
  assert.deepEqual(replay.deadline, record.deadline);
  await assert.rejects(service.reserveModification(actor, id, { ...input, replacementFlightId: otherTarget }, refreshed.fingerprint, key, clock), /different modification/);
  const secondInput = { ...input, replacementFlightId: otherTarget };
  const secondQuote = await service.previewModification(actor, id, secondInput, now);
  await assert.rejects(service.reserveModification(actor, id, secondInput, secondQuote.fingerprint, randomUUID(), clock), /active modification/);
  assert.equal((await flightDoc(otherTarget)).cabins[0].heldSeats, 0);
  await assert.rejects(journals.updateOne({ _id: record._id }, { $set: { replacementTotalUsdMinor: 1 } }), error => error.code === 121);
  await assert.rejects(journals.updateOne({ _id: record._id }, { $set: { deadline: new Date(stored.heldAt.getTime() + 600001) } }), error => error.code === 121);
  await assert.rejects(journals.updateOne({ _id: record._id }, { $set: { status: 'Released' } }), error => error.code === 121);
  now = new Date(record.deadline.getTime() - 1);
  assert.equal(await service.expireUnpaidModification(record._id, clock), 'NotYetDue');
  now = new Date(record.deadline);
  assert.equal(await service.expireUnpaidModification(record._id, clock), 'Released');
  assert.equal(await service.expireUnpaidModification(record._id, clock), 'AlreadyReleased');
  assert.equal((await flightDoc(replacement)).cabins[0].heldSeats, 0);
  assert.equal((await flightDoc(original)).cabins[0].bookedSeats, 1);
  assert.deepEqual(await bookingDoc(id), afterBooking);
  const released = await journals.findOne({ _id: record._id });
  assert.equal(released.status, 'Released');
  assert.deepEqual(released.releasedAt, now);
  assert.equal(released.revision, 1);
  assert.equal(released.releaseReason, 'Expired');
  const replayReleased = await service.reserveModification(actor, id, input, refreshed.fingerprint, key, clock);
  assert.equal(replayReleased.status, 'Released');
  assert.equal(await journals.countDocuments({ bookingId: new Types.ObjectId(id) }), 1);
});

test('FLT-27 unpaid replacement is released atomically when the replacement flight is cancelled or rescheduled', async () => {
  const { FlightHoldsService } = await import('../dist/modules/flights/flight-holds.service.js');
  const service = app.get(FlightHoldsService, { strict: false });
  const journals = connection.collection('flightModifications');
  const original = await scheduled('AT994', 'CAI', 'LHR', cairoDate(64), '10:00', '14:30', 6);
  const replacement = await scheduled('AT995', 'CAI', 'LHR', cairoDate(65), '10:00', '14:30', 2);
  const other = await scheduled('AT996', 'CAI', 'LHR', cairoDate(66), '10:00', '14:30', 2);
  const id = await confirmed(traveler, [original], [adult()], randomUUID());
  const actor = { id: travelerId, role: 'RegisteredUser', status: 'Active', mustChangePassword: false, name: 'Traveler', preferredCurrency: 'USD', moderatorAssignment: null };
  const clock = { now: () => new Date() };
  async function reserve(target) {
    const input = { segmentIndex: 0, replacementFlightId: target };
    const quote = await service.previewModification(actor, id, input, clock.now());
    return service.reserveModification(actor, id, input, quote.fingerprint, randomUUID(), clock);
  }
  const first = await reserve(replacement);
  const before = await bookingDoc(id);
  const changed = await call('PATCH', '/flights/' + replacement, moderator, { departureLocal: { date: cairoDate(65), time: '11:00' } });
  assert.equal(changed.status, 200, await changed.clone().text());
  assert.equal((await journals.findOne({ _id: first._id })).releaseReason, 'FlightChanged');
  assert.equal((await flightDoc(replacement)).cabins[0].heldSeats, 0);
  assert.deepEqual(await bookingDoc(id), before);
  const second = await reserve(other);
  const cancelled = await call('POST', '/flights/' + other + '/cancel', moderator, { confirmed: true }, { 'Idempotency-Key': randomUUID() });
  assert.equal(cancelled.status, 200, await cancelled.clone().text());
  assert.equal((await journals.findOne({ _id: second._id })).releaseReason, 'FlightChanged');
  assert.equal((await flightDoc(other)).cabins[0].heldSeats, 0);
  assert.equal((await flightDoc(original)).cabins[0].bookedSeats, 1);
  assert.equal((await bookingDoc(id)).status, 'Confirmed');
  assert.equal(await service.expireUnpaidModification(second._id, clock), 'AlreadyReleased');
});

test('FLT-27 internal equal-fare application swaps inventory and preserves booking and historical membership evidence exactly once', async () => {
  const { FlightHoldsService } = await import('../dist/modules/flights/flight-holds.service.js');
  const { FlightModificationSettlementService } = await import('../dist/modules/flights/flight-modification-settlement.service.js');
  const holds = app.get(FlightHoldsService, { strict: false });
  const settlement = app.get(FlightModificationSettlementService, { strict: false });
  const original = await scheduled('AT997', 'CAI', 'LHR', cairoDate(70), '10:00', '14:30', 6);
  const replacement = await scheduled('AT998', 'CAI', 'LHR', cairoDate(71), '10:00', '14:30', 2);
  const higher = await scheduled('AT999', 'CAI', 'LHR', cairoDate(72), '10:00', '14:30', 2);
  const layout = await call('PATCH', '/flights/' + original + '/cabins/Economy', moderator, { seatLayout: { firstRow: 1, lastRow: 3, letters: ['A', 'B'] } });
  assert.equal(layout.status, 200, await layout.clone().text());
  const repriced = await call('PATCH', '/flights/' + higher + '/cabins/Economy', moderator, { fareUsdMinor: 25000 });
  assert.equal(repriced.status, 200);
  const id = await confirmed(traveler, [original], [adult()], randomUUID());
  const seat = await call('PATCH', '/flight-bookings/' + id + '/seat', traveler, { segmentIndex: 0, passengerIndex: 0, seatNumber: '1A' }, { 'Idempotency-Key': randomUUID() });
  assert.equal(seat.status, 200, await seat.clone().text());
  const actor = { id: travelerId, role: 'RegisteredUser', status: 'Active', mustChangePassword: false, name: 'Traveler', preferredCurrency: 'USD', moderatorAssignment: null };
  let now = new Date();
  const clock = { now: () => now };
  async function reserve(target) {
    const input = { segmentIndex: 0, replacementFlightId: target };
    const quote = await holds.previewModification(actor, id, input, now);
    return holds.reserveModification(actor, id, input, quote.fingerprint, randomUUID(), clock);
  }
  const before = await bookingDoc(id);
  const costly = await reserve(higher);
  await assert.rejects(settlement.applyEqualFare(actor, costly._id.toHexString(), costly.quoteFingerprint, true, clock), /full financial settlement/);
  assert.equal((await flightDoc(original)).cabins[0].bookedSeats, 1);
  assert.equal((await flightDoc(higher)).cabins[0].heldSeats, 1);
  now = new Date(costly.deadline);
  assert.equal(await holds.expireUnpaidModification(costly._id, clock), 'Released');
  const journal = await reserve(replacement);
  const reserved = await bookingDoc(id);
  await assert.rejects(settlement.applyEqualFare(actor, journal._id.toHexString(), journal.quoteFingerprint, false, clock), /Explicit modification confirmation/);
  await assert.rejects(settlement.applyEqualFare(actor, journal._id.toHexString(), '0'.repeat(64), true, clock), /reserved quote/);
  const otherId = (await connection.collection('users').findOne({ emailNormalized: 'other@example.com' }))._id.toHexString();
  await assert.rejects(settlement.applyEqualFare({ ...actor, id: otherId }, journal._id.toHexString(), journal.quoteFingerprint, true, clock), /Modification not found/);
  const result = await settlement.applyEqualFare(actor, journal._id.toHexString(), journal.quoteFingerprint, true, clock);
  assert.equal(result.status, 'Applied');
  const after = await bookingDoc(id);
  for (const field of ['ownerId', 'reference', 'passengers', 'totalUsdMinor', 'policySnapshot', 'policyAcceptedAt', 'confirmedAt', 'status']) assert.deepEqual(after[field], before[field]);
  assert.equal(after.revision, reserved.revision + 1);
  assert.deepEqual(after.segments, [result.replacement]);
  assert.equal(after.inventoryClaims[0].flightId.toHexString(), replacement);
  assert.equal(after.inventoryClaims[0].disposition, 'Booked');
  assert.equal((await flightDoc(original)).cabins[0].bookedSeats, 0);
  const cabin = (await flightDoc(replacement)).cabins[0];
  assert.deepEqual([cabin.heldSeats, cabin.bookedSeats], [0, 1]);
  assert.equal(await connection.collection('flightSeatAssignments').countDocuments({ bookingId: new Types.ObjectId(id) }), 0);
  assert.equal(result.application.originalMembership.flightId.toHexString(), original);
  assert.equal(result.application.originalMembership.confirmedFromRevision, before.flightMemberships[0].confirmedFromRevision);
  assert.ok(result.application.originalMembership.confirmedUntilRevision > result.application.originalMembership.confirmedFromRevision);
  assert.equal(after.flightMemberships[0].confirmedFromRevision, result.application.replacementConfirmedRevision);
  assert.equal((await settlement.applyEqualFare(actor, journal._id.toHexString(), journal.quoteFingerprint, true, clock)).status, 'Applied');
  assert.equal(await holds.expireUnpaidModification(journal._id, clock), 'AlreadyApplied');
  assert.deepEqual(await bookingDoc(id), after);
  assert.deepEqual([(await flightDoc(original)).cabins[0].bookedSeats, (await flightDoc(replacement)).cabins[0].bookedSeats], [0, 1]);
  const read = await call('GET', '/flight-bookings/' + id, traveler);
  assert.equal(read.status, 200);
  const ticket = await call('GET', '/flight-bookings/' + id + '/e-ticket', traveler);
  assert.equal(ticket.status, 200);
  const pdf = Buffer.from(await ticket.arrayBuffer()).toString('latin1');
  assert.ok(pdf.includes('AT998'));
  assert.ok(!pdf.includes('AT997'));
});
