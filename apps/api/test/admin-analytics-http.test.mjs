import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { hashPassword } from '../dist/modules/accounts/passwords.js';
import { AdminAnalyticsWorkflow } from '../dist/modules/accounts/admin-analytics.workflow.js';
import { PAYMENT_REVENUE_READER } from '../dist/modules/payments/payment.contracts.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

// BON-01 provider analytics over HTTP: real guards, real Payments/Flights/Hotels reads and an isolated MongoDB.
// Payment, attempt and refund rows are created through Payments' own Mongoose models (schema-validated fixtures),
// because a real Stripe capture cannot run here; the account-lifecycle suite covers how settlement writes them.
let database, app, base, connection, admin, traveller, codeCounter = 0;
const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'travel12345';
const rowFields = ['bookingCount', 'currency', 'grossRevenueUsdMinor', 'kind', 'providerId', 'providerName', 'refundedUsdMinor', 'revenueUsdMinor'];
const hotelProfile = { address: '1 Corniche', description: 'River hotel', cityId: 'CAI', countryCode: 'EG', starClass: 4, amenities: ['WiFi'] };

function cookies(response) { return response.headers.getSetCookie().map(value => value.split(';')[0]).join('; '); }
async function call(method, path, options = {}) {
  const headers = {
    ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }), Origin: ORIGIN,
    ...(options.user ? { Cookie: options.user.cookie } : {}), ...(options.key ? { 'Idempotency-Key': options.key } : {}),
  };
  const response = await fetch(`${base}/api${path}`, { method, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null, text };
}
async function login(email) {
  const response = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: JSON.stringify({ email, password: PASSWORD }) });
  assert.equal(response.status, 200, `login ${email}`);
  return cookies(response);
}
async function staffUser(role, extra) {
  const email = `${role.toLowerCase()}-${randomUUID()}@example.com`;
  const now = new Date();
  const inserted = await connection.collection('users').insertOne({ name: role, email, emailNormalized: email, passwordHash: await hashPassword(PASSWORD), phone: null, preferredCurrency: 'USD', role, status: 'Active', moderatorAssignment: null, registrationConsent: null, mustChangePassword: false, failedLoginCount: 0, lockedUntil: null, revision: 0, eligibilityEpoch: 0, eligibilityChangedAt: now, createdAt: now, updatedAt: now, ...extra });
  return { id: inserted.insertedId.toHexString(), cookie: await login(email) };
}
const analytics = (query, user = admin) => call('GET', `/admin/analytics${query}`, { user });
function assertCode(response, status, code) {
  assert.equal(response.status, status, response.text);
  assert.equal(response.body.code, code, response.text);
}

async function airline(name) {
  codeCounter += 1;
  const code = `${String.fromCharCode(65 + Math.floor(codeCounter / 26) % 26)}${String.fromCharCode(65 + codeCounter % 26)}`;
  const created = await call('POST', '/airlines', { user: admin, key: randomUUID(), body: { name, code } });
  assert.equal(created.status, 201, created.text);
  return created.body.id;
}
async function hotel(name) {
  const created = await call('POST', '/hotels', { user: admin, key: randomUUID(), body: { ...hotelProfile, name } });
  assert.equal(created.status, 201, created.text);
  return created.body.id;
}
/** A booking row carrying only what provider attribution reads (outbound-first segments or the hotel). */
async function flightBooking(airlineIds) {
  const _id = new Types.ObjectId();
  await connection.collection('flightBookings').insertOne({ _id, ownerId: new Types.ObjectId(traveller.id), clientRequestKey: randomUUID(), status: 'Confirmed', segments: airlineIds.map(airlineId => ({ flightId: new Types.ObjectId(), airlineId: new Types.ObjectId(airlineId) })) });
  return _id.toHexString();
}
async function hotelBooking(hotelId) {
  const _id = new Types.ObjectId();
  await connection.collection('hotelBookings').insertOne({ _id, ownerId: new Types.ObjectId(traveller.id), clientRequestKey: randomUUID(), hotelId: new Types.ObjectId(hotelId), status: 'Confirmed' });
  return _id.toHexString();
}
/** One logical payment through Payments' models; `succeededAt` null leaves it Pending. Returns ids for refunds. */
async function payment(bookingKind, bookingId, amountUsdMinor, succeededAt, options = {}) {
  const { Payment, PaymentIntentAttempt } = connection.models;
  const paymentId = new Types.ObjectId();
  const attempts = [];
  if (options.cancelledEarlierAttempt) {
    attempts.push(await PaymentIntentAttempt.create({ paymentId, sequence: 1, stripePaymentIntentId: `pi_${randomUUID()}`, stripeStatus: 'canceled', providerCreateKey: randomUUID(), lastAttemptOutcome: 'Failed', lastErrorCode: null, succeededAt: null, cancelledAt: new Date('2026-10-01T00:00:00Z'), revision: 0 }));
  }
  const attempt = await PaymentIntentAttempt.create({ paymentId, sequence: attempts.length + 1, stripePaymentIntentId: `pi_${randomUUID()}`, stripeStatus: succeededAt ? 'succeeded' : 'processing', providerCreateKey: randomUUID(), lastAttemptOutcome: succeededAt ? 'Succeeded' : 'Pending', lastErrorCode: null, succeededAt: succeededAt ? new Date(succeededAt) : null, cancelledAt: null, revision: 0 });
  await Payment.create({ _id: paymentId, bookingKind, bookingId: new Types.ObjectId(bookingId), payerId: new Types.ObjectId(traveller.id), amountUsdMinor, currency: 'USD', ...(options.modificationId ? { modificationId: new Types.ObjectId(options.modificationId), modificationTerms: options.modificationTerms } : {}), state: succeededAt ? 'Succeeded' : 'Pending', activeAttemptId: attempt._id, successfulAttemptId: succeededAt ? attempt._id : null, revision: 0 });
  return { paymentId, attemptId: attempt._id, bookingKind, bookingId };
}
async function refund(paid, amountUsdMinor, status, completedAt) {
  await connection.models.Refund.create({
    paymentId: paid.paymentId, paymentIntentAttemptId: paid.attemptId, bookingKind: paid.bookingKind, bookingId: new Types.ObjectId(paid.bookingId), recipientId: new Types.ObjectId(traveller.id),
    operationKey: randomUUID(), amountUsdMinor, currency: 'USD', reason: 'UserCancellation', invalidationCause: null, policyBasis: { policyVersion: 1, remainingDays: 10, refundPercentage: 50, quotedAt: new Date('2026-10-01T00:00:00Z') },
    status, stripeRefundId: status === 'Pending' ? null : `re_${randomUUID()}`, providerStatusVerifiedAt: status === 'Pending' ? null : new Date(), lastErrorCode: null, completedAt: completedAt ? new Date(completedAt) : null, revision: 0,
  });
}
const rowFor = (page, providerId) => page.items.find(item => item.providerId === providerId);

before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  connection = app.get(getConnectionToken());
  for (const model of Object.values(connection.models)) await model.createIndexes();
  await connection.collection('countries').insertOne({ _id: 'EG', name: 'Egypt', currencyCode: 'EGP' });
  await connection.collection('cities').insertOne({ _id: 'CAI', name: 'Cairo', countryCode: 'EG' });
  await connection.collection('airports').insertOne({ _id: 'CAI', name: 'Cairo International', cityId: 'CAI', countryCode: 'EG', timeZone: 'Africa/Cairo' });
  await app.get(AccountsService).seedAdministrator('analytics-admin@example.com', PASSWORD);
  admin = { cookie: await login('analytics-admin@example.com') };
  const email = `traveller-${randomUUID()}@example.com`;
  const registered = await call('POST', '/auth/register', { body: { name: 'Traveller', email, password: PASSWORD, consent: true } });
  traveller = { id: registered.body.id, cookie: await login(email) };
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('BON-01: mixed flight and hotel providers report gross, refunded and net cash revenue for the period', async () => {
  const airlineId = await airline('Analytics Air');
  const hotelId = await hotel('Analytics Hotel');
  const first = await payment('Flight', await flightBooking([airlineId]), 10000, '2030-03-05T10:00:00Z');
  await payment('Flight', await flightBooking([airlineId]), 5000, '2030-03-20T10:00:00Z');
  const stay = await payment('Hotel', await hotelBooking(hotelId), 20000, '2030-03-10T10:00:00Z');
  await refund(first, 3000, 'Refunded', '2030-03-25T10:00:00Z');
  await refund(stay, 20000, 'Refunded', '2030-03-26T10:00:00Z');
  const page = await analytics('?fromDate=2030-03-01&toDate=2030-03-31');
  assert.equal(page.status, 200, page.text);
  assert.deepEqual(Object.keys(page.body).sort(), ['items', 'page', 'pageSize', 'total']);
  assert.deepEqual([page.body.page, page.body.pageSize, page.body.total], [1, 10, 2]);
  for (const item of page.body.items) assert.deepEqual(Object.keys(item).sort(), rowFields);
  assert.deepEqual(page.body.items, [
    { kind: 'Airline', providerId: airlineId, providerName: 'Analytics Air', bookingCount: 2, grossRevenueUsdMinor: 15000, refundedUsdMinor: 3000, revenueUsdMinor: 12000, currency: 'USD' },
    { kind: 'Hotel', providerId: hotelId, providerName: 'Analytics Hotel', bookingCount: 1, grossRevenueUsdMinor: 20000, refundedUsdMinor: 20000, revenueUsdMinor: 0, currency: 'USD' },
  ]);
});

test('BON-01: a refund completed in a later period counts there, against no payment; the payment period keeps its gross', async () => {
  const hotelId = await hotel('Later Refund Hotel');
  const paid = await payment('Hotel', await hotelBooking(hotelId), 8000, '2030-04-28T09:00:00Z');
  await refund(paid, 2500, 'Refunded', '2030-05-03T09:00:00Z');
  const april = rowFor((await analytics('?fromDate=2030-04-01&toDate=2030-04-30')).body, hotelId);
  assert.deepEqual([april.bookingCount, april.grossRevenueUsdMinor, april.refundedUsdMinor, april.revenueUsdMinor], [1, 8000, 0, 8000]);
  const may = rowFor((await analytics('?fromDate=2030-05-01&toDate=2030-05-31')).body, hotelId);
  assert.deepEqual([may.bookingCount, may.grossRevenueUsdMinor, may.refundedUsdMinor, may.revenueUsdMinor], [0, 0, 2500, -2500]);
  const both = rowFor((await analytics('?fromDate=2030-04-01&toDate=2030-05-31')).body, hotelId);
  assert.deepEqual([both.bookingCount, both.grossRevenueUsdMinor, both.refundedUsdMinor, both.revenueUsdMinor], [1, 8000, 2500, 5500]);
});

test('BON-01: periods are inclusive UTC calendar days: first and last millisecond count, the instants outside do not', async () => {
  const airlineId = await airline('Boundary Air');
  for (const [amount, at] of [[100, '2030-06-01T00:00:00.000Z'], [200, '2030-06-30T23:59:59.999Z'], [400, '2030-05-31T23:59:59.999Z'], [800, '2030-07-01T00:00:00.000Z']]) {
    await payment('Flight', await flightBooking([airlineId]), amount, at);
  }
  const june = rowFor((await analytics('?fromDate=2030-06-01&toDate=2030-06-30')).body, airlineId);
  assert.deepEqual([june.bookingCount, june.grossRevenueUsdMinor], [2, 300]);
  const oneDay = rowFor((await analytics('?fromDate=2030-06-30&toDate=2030-06-30')).body, airlineId);
  assert.deepEqual([oneDay.bookingCount, oneDay.grossRevenueUsdMinor], [1, 200]);
});

test('BON-01: pending or failed refunds, unpaid payments and non-successful attempts never count', async () => {
  const hotelId = await hotel('Status Hotel');
  const paid = await payment('Hotel', await hotelBooking(hotelId), 6000, '2030-08-10T00:00:00Z', { cancelledEarlierAttempt: true });
  await payment('Hotel', await hotelBooking(hotelId), 9999, null);
  const pendingRefund = await payment('Hotel', await hotelBooking(hotelId), 1000, '2030-08-11T00:00:00Z');
  await refund(pendingRefund, 1000, 'Pending', null);
  const failedRefund = await payment('Hotel', await hotelBooking(hotelId), 2000, '2030-08-12T00:00:00Z');
  await refund(failedRefund, 2000, 'Failed', null);
  await refund(paid, 500, 'Refunded', '2030-09-01T00:00:00Z');
  const row = rowFor((await analytics('?fromDate=2030-08-01&toDate=2030-08-31')).body, hotelId);
  assert.deepEqual([row.bookingCount, row.grossRevenueUsdMinor, row.refundedUsdMinor, row.revenueUsdMinor], [3, 9000, 0, 9000]);
});

test('BON-01: an empty period answers an empty page with total 0', async () => {
  const page = await analytics('?fromDate=2001-01-01&toDate=2001-12-31');
  assert.equal(page.status, 200);
  assert.deepEqual(page.body, { items: [], page: 1, pageSize: 10, total: 0 });
});

test('BON-01: providers are ordered by net revenue descending, then providerId; pages hold ten with the total', async () => {
  const ids = [];
  for (let index = 0; index < 12; index += 1) {
    const hotelId = await hotel(`Paged Hotel ${index}`);
    ids.push(hotelId);
    await payment('Hotel', await hotelBooking(hotelId), index < 4 ? 7000 : 1000 + index, '2031-01-15T12:00:00Z');
  }
  const first = await analytics('?fromDate=2031-01-01&toDate=2031-01-31');
  const second = await analytics('?fromDate=2031-01-01&toDate=2031-01-31&page=2');
  const beyond = await analytics('?fromDate=2031-01-01&toDate=2031-01-31&page=3');
  assert.deepEqual([first.body.total, first.body.items.length, second.body.items.length, beyond.body.items.length], [12, 10, 2, 0]);
  const order = [...first.body.items, ...second.body.items].map(item => item.providerId);
  const tied = ids.slice(0, 4).sort();
  const rest = ids.slice(4).reverse();
  assert.deepEqual(order, [...tied, ...rest]);
  assert.deepEqual([second.body.page, beyond.body.total], [2, 12]);
});

test('BON-01: a round trip counts once for its outbound airline; deactivated providers keep their history and name', async () => {
  const outbound = await airline('Outbound Air');
  const inbound = await airline('Inbound Air');
  await payment('Flight', await flightBooking([outbound, inbound]), 30000, '2031-02-02T00:00:00Z');
  // Only the provider state matters here; the booking fixture lacks what the full deactivation workflow reads.
  await connection.collection('airlines').updateOne({ _id: new Types.ObjectId(outbound) }, { $set: { status: 'Deactivated' } });
  const page = (await analytics('?fromDate=2031-02-01&toDate=2031-02-28')).body;
  assert.deepEqual(page.items.map(item => [item.providerId, item.providerName, item.bookingCount, item.revenueUsdMinor]), [[outbound, 'Outbound Air', 1, 30000]]);
  assert.equal(rowFor(page, inbound), undefined);
});

test('BON-01: dates must be real calendar dates in order, at most 366 days apart; unknown fields and bad pages are 400', async () => {
  const bad = ['', '?fromDate=2030-01-01', '?toDate=2030-01-01', '?fromDate=2030-02-30&toDate=2030-03-01', '?fromDate=2030-1-01&toDate=2030-01-31',
    '?fromDate=2030-01-01T00:00:00Z&toDate=2030-01-31', '?fromDate=2030-02-01&toDate=2030-01-31', '?fromDate=2029-01-01&toDate=2030-01-02',
    '?fromDate=2030-01-01&toDate=2030-01-31&page=0', '?fromDate=2030-01-01&toDate=2030-01-31&page=1.5', '?fromDate=2030-01-01&toDate=2030-01-31&kind=Hotel'];
  for (const query of bad) assertCode(await analytics(query), 400, 'HTTP_400');
  const reversed = await analytics('?fromDate=2030-02-01&toDate=2030-01-31');
  assert.ok(reversed.body.fieldErrors.some(error => error.field === 'fromDate'), reversed.text);
  const tooLong = await analytics('?fromDate=2029-01-01&toDate=2030-01-02');
  assert.ok(tooLong.body.fieldErrors.some(error => error.field === 'toDate'), tooLong.text);
  assert.equal((await analytics('?fromDate=2028-01-01&toDate=2028-12-31')).status, 200, 'a whole leap year (366 days) is allowed');
  assert.equal((await analytics('?fromDate=2029-01-01&toDate=2030-01-01')).status, 200, 'exactly 366 days is allowed');
});

test('BON-01: only an active administrator without a temporary password may read analytics', async () => {
  assertCode(await call('GET', '/admin/analytics?fromDate=2030-01-01&toDate=2030-01-31'), 401, 'AUTH_REQUIRED');
  assertCode(await analytics('?fromDate=2030-01-01&toDate=2030-01-31', traveller), 403, 'ROLE_FORBIDDEN');
  const moderator = await staffUser('HotelModerator', { moderatorAssignment: { kind: 'Hotel', providerId: new Types.ObjectId(await hotel('Moderated Hotel')) } });
  assertCode(await analytics('?fromDate=2030-01-01&toDate=2030-01-31', moderator), 403, 'ROLE_FORBIDDEN');
  const temporary = await staffUser('Administrator', {});
  await connection.collection('users').updateOne({ _id: new Types.ObjectId(temporary.id) }, { $set: { mustChangePassword: true } });
  assertCode(await analytics('?fromDate=2030-01-01&toDate=2030-01-31', temporary), 403, 'PASSWORD_CHANGE_REQUIRED');
});

test('BON-01: the owning workflow rechecks the administrator and the query for non-HTTP callers', async () => {
  const workflow = app.get(AdminAnalyticsWorkflow);
  await assert.rejects(workflow.providerRevenue(traveller.id, { fromDate: '2030-01-01', toDate: '2030-01-31' }), error => error.getStatus() === 403);
  const suspendedAdmin = await staffUser('Administrator', {});
  await connection.collection('users').updateOne({ _id: new Types.ObjectId(suspendedAdmin.id) }, { $set: { status: 'Suspended' } });
  await assert.rejects(workflow.providerRevenue(suspendedAdmin.id, { fromDate: '2030-01-01', toDate: '2030-01-31' }), error => error.getStatus() === 403);
  const adminId = (await connection.collection('users').findOne({ emailNormalized: 'analytics-admin@example.com' }))._id.toHexString();
  await assert.rejects(workflow.providerRevenue(adminId, { fromDate: '2030-01-31', toDate: '2030-01-01' }), error => error.getStatus() === 400);
  await assert.rejects(workflow.providerRevenue(adminId, { fromDate: '2030-01-01', toDate: '2030-01-31', extra: true }), error => error.getStatus() === 400);
  const page = await workflow.providerRevenue(adminId, { fromDate: '2001-01-01', toDate: '2001-01-31' });
  assert.deepEqual(page, { items: [], page: 1, pageSize: 10, total: 0 });
});

test('BON-01: the Payments read returns per-booking cash facts only, with no payer, attempt or refund identities', async () => {
  const reader = app.get(PAYMENT_REVENUE_READER);
  const hotelId = await hotel('Facts Hotel');
  const bookingId = await hotelBooking(hotelId);
  const paid = await payment('Hotel', bookingId, 4200, '2032-03-03T03:03:03Z');
  await refund(paid, 200, 'Refunded', '2032-03-04T00:00:00Z');
  const facts = await reader.readBookingCashFacts({ fromInclusive: new Date('2032-03-01T00:00:00Z'), toExclusive: new Date('2032-04-01T00:00:00Z') }, null);
  assert.deepEqual(facts, [{ bookingKind: 'Hotel', bookingId, succeededUsdMinor: 4200, refundedUsdMinor: 200, paymentSucceededInPeriod: true }]);
});

test('BON-01: a payment counts once, by its successful attempt, even if another attempt also recorded a success', async () => {
  const hotelId = await hotel('Twice Captured Hotel');
  const bookingId = await hotelBooking(hotelId);
  const paymentId = new Types.ObjectId();
  const { Payment, PaymentIntentAttempt } = connection.models;
  await PaymentIntentAttempt.create({ paymentId, sequence: 1, stripePaymentIntentId: `pi_${randomUUID()}`, stripeStatus: 'succeeded', providerCreateKey: randomUUID(), lastAttemptOutcome: 'Succeeded', lastErrorCode: null, succeededAt: new Date('2032-05-02T00:00:00Z'), cancelledAt: null, revision: 0 });
  const winner = await PaymentIntentAttempt.create({ paymentId, sequence: 2, stripePaymentIntentId: `pi_${randomUUID()}`, stripeStatus: 'succeeded', providerCreateKey: randomUUID(), lastAttemptOutcome: 'Succeeded', lastErrorCode: null, succeededAt: new Date('2032-05-03T00:00:00Z'), cancelledAt: null, revision: 0 });
  await Payment.create({ _id: paymentId, bookingKind: 'Hotel', bookingId: new Types.ObjectId(bookingId), payerId: new Types.ObjectId(traveller.id), amountUsdMinor: 7000, currency: 'USD', state: 'Succeeded', activeAttemptId: winner._id, successfulAttemptId: winner._id, revision: 0 });
  const row = rowFor((await analytics('?fromDate=2032-05-01&toDate=2032-05-31')).body, hotelId);
  assert.deepEqual([row.bookingCount, row.grossRevenueUsdMinor], [1, 7000]);
});

test('BON-01: defence in depth: records that contradict their own state (bypassing collection validators) never count', async () => {
  const hotelId = await hotel('Contradictory Hotel');
  const paid = await payment('Hotel', await hotelBooking(hotelId), 3000, '2032-06-05T00:00:00Z');
  // A Failed refund carrying a completion instant (the production validator forbids it) is still not refunded money.
  await connection.collection('refunds').insertOne({ paymentId: paid.paymentId, paymentIntentAttemptId: paid.attemptId, bookingKind: 'Hotel', bookingId: new Types.ObjectId(paid.bookingId), recipientId: new Types.ObjectId(traveller.id), operationKey: randomUUID(), amountUsdMinor: 3000, currency: 'USD', reason: 'UserCancellation', invalidationCause: null, policyBasis: { policyVersion: 1, remainingDays: 1, refundPercentage: 100, quotedAt: new Date() }, status: 'Failed', stripeRefundId: null, providerStatusVerifiedAt: null, lastErrorCode: 'card_declined', completedAt: new Date('2032-06-06T00:00:00Z'), revision: 0 });
  // A Pending payment that points at a succeeded attempt (also forbidden by the validator) is not revenue.
  const pendingBooking = await hotelBooking(hotelId);
  const attemptId = new Types.ObjectId();
  const paymentId = new Types.ObjectId();
  await connection.collection('paymentIntentAttempts').insertOne({ _id: attemptId, paymentId, sequence: 1, stripePaymentIntentId: `pi_${randomUUID()}`, stripeStatus: 'succeeded', providerCreateKey: randomUUID(), lastAttemptOutcome: 'Succeeded', lastErrorCode: null, succeededAt: new Date('2032-06-07T00:00:00Z'), cancelledAt: null, revision: 0 });
  await connection.collection('payments').insertOne({ _id: paymentId, bookingKind: 'Hotel', bookingId: new Types.ObjectId(pendingBooking), payerId: new Types.ObjectId(traveller.id), amountUsdMinor: 9000, currency: 'USD', state: 'Pending', activeAttemptId: attemptId, successfulAttemptId: attemptId, revision: 0 });
  const row = rowFor((await analytics('?fromDate=2032-06-01&toDate=2032-06-30')).body, hotelId);
  assert.deepEqual([row.bookingCount, row.grossRevenueUsdMinor, row.refundedUsdMinor, row.revenueUsdMinor], [1, 3000, 0, 3000]);
});


test('FLT-27 BON-01 cash attribution preserves the original outbound airline and assigns adjustment refunds to their captured airline', async () => {
  const originalAirline = await airline('Original Cash Air');
  const replacementAirline = await airline('Replacement Cash Air');
  const bookingId = await flightBooking([replacementAirline]);
  const original = await payment('Flight', bookingId, 20000, '2033-01-05T10:00:00Z');
  const modificationId = new Types.ObjectId();
  const terms = { originalTotalUsdMinor: 20000, replacementTotalUsdMinor: 25000, quoteFingerprint: 'a'.repeat(64), deadline: new Date('2033-02-05T10:10:00Z') };
  const adjustment = await payment('Flight', bookingId, 5000, '2033-02-05T10:00:00Z', { modificationId: modificationId.toHexString(), modificationTerms: terms });
  // Projection-only journal fixture, like this suite's existing minimal booking
  // fixtures. Actual journal/inventory writes are covered by flight service tests.
  await connection.collection('flightModifications').insertOne({ _id: modificationId, bookingId: new Types.ObjectId(bookingId),
    status: 'Applied', segmentIndex: 0, sourceBookingRevision: 3, original: { airlineId: new Types.ObjectId(originalAirline) },
    revenueAirlineId: new Types.ObjectId(replacementAirline), paymentAcceptance: { paymentId: adjustment.paymentId, acceptedAt: new Date('2033-02-05T09:59:00Z') } });
  await refund(adjustment, 2000, 'Refunded', '2033-03-05T10:00:00Z');
  await refund(original, 1000, 'Refunded', '2033-03-06T10:00:00Z');
  const january = await analytics('?fromDate=2033-01-01&toDate=2033-01-31');
  assert.equal(january.status, 200, january.text);
  assert.deepEqual(january.body.items.map(row => [row.providerId,row.bookingCount,row.grossRevenueUsdMinor]), [[originalAirline,1,20000]]);
  const all = await analytics('?fromDate=2033-01-01&toDate=2033-03-31');
  assert.equal(all.status, 200, all.text);
  const a = rowFor(all.body, originalAirline), b = rowFor(all.body, replacementAirline);
  assert.deepEqual([a.bookingCount,a.grossRevenueUsdMinor,a.refundedUsdMinor,a.revenueUsdMinor], [1,20000,1000,19000]);
  assert.deepEqual([b.bookingCount,b.grossRevenueUsdMinor,b.refundedUsdMinor,b.revenueUsdMinor], [1,5000,2000,3000]);
  const march = await analytics('?fromDate=2033-03-01&toDate=2033-03-31');
  assert.deepEqual(march.body.items.map(row => [row.providerId,row.bookingCount,row.revenueUsdMinor]), [[originalAirline,0,-1000],[replacementAirline,0,-2000]]);
  assert.equal(all.body.items.reduce((sum,row)=>sum+row.revenueUsdMinor,0),22000);
});
