import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { summarizeRefundRows } from '../dist/modules/payments/refund-summary.rules.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

// PAY-03 / BON-01 reconciliation (issue #85): the booking-level refund summary and the administrator analytics must
// agree for one booking. Payment and refund rows are schema-validated fixtures on an isolated MongoDB; no Stripe call
// is made, so this is SIMULATED provider evidence.
let database, app, base, connection, admin, traveller;
const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'travel12345';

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

before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  connection = app.get(getConnectionToken());
  for (const model of Object.values(connection.models)) await model.createIndexes();
  await app.get(AccountsService).seedAdministrator('recon-admin@example.com', PASSWORD);
  admin = { cookie: await login('recon-admin@example.com') };
  const email = `traveller-${randomUUID()}@example.com`;
  const registered = await call('POST', '/auth/register', { body: { name: 'Traveller', email, password: PASSWORD, consent: true } });
  traveller = { id: registered.body.id, cookie: await login(email) };
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });
test('PAY-03/BON-01 booking refund summaries and provider analytics reconcile; pending and failed refunds never reach analytics', async () => {
  const airline = await call('POST', '/airlines', { user: admin, key: randomUUID(), body: { name: 'Recon Air', code: 'RC' } });
  assert.equal(airline.status, 201, airline.text);
  const airlineId = airline.body.id;
  const { Payment, PaymentIntentAttempt, Refund } = connection.models;

  // One booking, one succeeded EGP 100.00 payment and exactly one refund (the schema allows one per original payment).
  async function paidBookingWithRefund(amountMinor, status, completedAt) {
    const bookingId = new Types.ObjectId();
    await connection.collection('flightBookings').insertOne({ _id: bookingId, ownerId: new Types.ObjectId(traveller.id), clientRequestKey: randomUUID(), status: 'Confirmed', segments: [{ flightId: new Types.ObjectId(), airlineId: new Types.ObjectId(airlineId) }] });
    const paymentId = new Types.ObjectId();
    const attempt = await PaymentIntentAttempt.create({ paymentId, sequence: 1, stripePaymentIntentId: `pi_${randomUUID()}`, stripeStatus: 'succeeded', providerCreateKey: randomUUID(), lastAttemptOutcome: 'Succeeded', lastErrorCode: null, succeededAt: new Date('2030-03-05T10:00:00Z'), cancelledAt: null, revision: 0 });
    const payment = await Payment.create({ _id: paymentId, bookingKind: 'Flight', bookingId, payerId: new Types.ObjectId(traveller.id), amountMinor: 10000, currency: 'EGP', state: 'Succeeded', activeAttemptId: attempt._id, successfulAttemptId: attempt._id, revision: 0 });
    const refund = await Refund.create({
      paymentId, paymentIntentAttemptId: attempt._id, bookingKind: 'Flight', bookingId, recipientId: new Types.ObjectId(traveller.id),
      operationKey: randomUUID(), amountMinor, currency: 'EGP', reason: 'UserCancellation', invalidationCause: null,
      policyBasis: { policyVersion: 1, remainingDays: 10, refundPercentage: 50, quotedAt: new Date('2030-03-01T00:00:00Z') },
      status, stripeRefundId: status === 'Pending' ? null : `re_${randomUUID()}`, providerStatusVerifiedAt: status === 'Pending' ? null : new Date(),
      lastErrorCode: null, completedAt: completedAt ? new Date(completedAt) : null, revision: 0,
    });
    // Original charges and cancellation refunds occupy the unmodified slot.
    assert.equal(payment.modificationId, undefined);
    assert.equal(refund.modificationId, undefined);
    const rows = (await Refund.find({ bookingId }).lean()).map(doc => ({
      id: String(doc._id), bookingKind: doc.bookingKind, bookingId: String(doc.bookingId), amountMinor: doc.amountMinor,
      currency: doc.currency, status: doc.status, updatedAt: doc.updatedAt ?? doc.completedAt ?? new Date(),
    }));
    return summarizeRefundRows(rows);
  }

  const refunded = await paidBookingWithRefund(3000, 'Refunded', '2030-03-25T10:00:00Z');
  const pending = await paidBookingWithRefund(1000, 'Pending', null);
  const failed = await paidBookingWithRefund(2000, 'Failed', null);

  assert.deepEqual([refunded.status, refunded.refundedMinor, refunded.pendingMinor, refunded.failedMinor], ['Refunded', 3000, 0, 0]);
  assert.deepEqual([pending.status, pending.refundedMinor, pending.pendingMinor, pending.failedMinor], ['Pending', 0, 1000, 0]);
  assert.deepEqual([failed.status, failed.refundedMinor, failed.pendingMinor, failed.failedMinor], ['Failed', 0, 0, 2000]);

  const page = await call('GET', '/admin/analytics?fromDate=2030-03-01&toDate=2030-03-31', { user: admin });
  assert.equal(page.status, 200, page.text);
  const row = page.body.items.find(item => item.providerId === airlineId);
  assert.ok(row, 'analytics includes the booking provider');
  assert.equal(row.currency, 'EGP');
  for (const [summary, amount] of [[refunded, 3000], [pending, 1000], [failed, 2000]]) {
    assert.deepEqual([summary.currency, summary.count, summary.amountMinor], ['EGP', 1, amount]);
  }
  const summaryRefunded = refunded.refundedMinor + pending.refundedMinor + failed.refundedMinor;
  assert.deepEqual([row.bookingCount, row.grossRevenueMinor], [3, 30000]);
  assert.equal(row.refundedMinor, summaryRefunded, 'analytics refunded equals the sum of Refunded amounts across the booking summaries');
  assert.equal(row.revenueMinor, row.grossRevenueMinor - row.refundedMinor);
  assert.equal(row.revenueMinor, 27000);
});