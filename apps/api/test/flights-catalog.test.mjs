import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AirlinesService } from '../dist/modules/flights/airlines.service.js';
import { cancellationRefund } from '../dist/modules/flights/flight-booking.rules.js';
import { policyRefundUsdMinor } from '../dist/modules/payments/settlement-rules.js';
import { flightDefinitions } from '../dist/modules/flights/persistence/flights.schemas.js';
import { buildCollectionValidator } from '../dist/setup/collection-validator.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

let database, app, connection, airlines;
before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  await app.listen(0, '127.0.0.1');
  connection = app.get(getConnectionToken());
  airlines = app.get(AirlinesService, { strict: false });
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

async function insertUnconfiguredAirline(code) {
  const now = new Date();
  const result = await connection.collection('airlines').insertOne({
    eligibilityEpoch: 0, eligibilityChangedAt: now, name: `Airline ${code}`, code, status: 'Active',
    extraBaggagePolicy: null, cancellationPolicy: null, revision: 0, createdAt: now, updatedAt: now,
  });
  return result.insertedId.toString();
}
function moderatorOf(airlineId) {
  return { id: new Types.ObjectId().toString(), name: 'Moderator', role: 'AirlineModerator', status: 'Active', preferredCurrency: 'USD',
    moderatorAssignment: { kind: 'Airline', providerId: airlineId }, mustChangePassword: false };
}
const rejectsWith = (promise, status) => assert.rejects(promise, error => error.getStatus?.() === status);

test('FLT-08/09 an unconfigured airline is not bookable until its moderator sets both versioned policies', async () => {
  const airlineId = await insertUnconfiguredAirline('AA1');
  const moderator = moderatorOf(airlineId);
  const baggage = await airlines.setBaggagePolicy(moderator, airlineId, { extraBagUnitPriceUsdMinor: 5000, maxExtraBagCount: 2 });
  assert.equal(baggage.baggagePolicy.version, 1);
  assert.equal(baggage.bookable, false, 'one missing policy keeps the airline unbookable');
  const complete = await airlines.setCancellationPolicy(moderator, airlineId, { tiers: [{ daysBefore: 7, refundPercentage: 100 }, { daysBefore: 0, refundPercentage: 0 }, { daysBefore: 1, refundPercentage: 50 }] });
  assert.deepEqual(complete.cancellationPolicy.tiers.map(tier => tier.daysBefore), [0, 1, 7]);
  assert.equal(complete.bookable, true);
  const edited = await airlines.setBaggagePolicy(moderator, airlineId, { extraBagUnitPriceUsdMinor: 6000, maxExtraBagCount: 1 });
  assert.equal(edited.baggagePolicy.version, 2);
});

test('FLT-08/09 invalid policy values and duplicate thresholds are rejected and change nothing', async () => {
  const airlineId = await insertUnconfiguredAirline('AA2');
  const moderator = moderatorOf(airlineId);
  await rejectsWith(airlines.setCancellationPolicy(moderator, airlineId, { tiers: [{ daysBefore: 3, refundPercentage: 50 }, { daysBefore: 3, refundPercentage: 10 }] }), 400);
  await rejectsWith(airlines.setCancellationPolicy(moderator, airlineId, { tiers: [{ daysBefore: 1, refundPercentage: 101 }] }), 400);
  await rejectsWith(airlines.setBaggagePolicy(moderator, airlineId, { extraBagUnitPriceUsdMinor: 0, maxExtraBagCount: 1 }), 400);
  await rejectsWith(airlines.setBaggagePolicy(moderator, airlineId, { extraBagUnitPriceUsdMinor: 10.5, maxExtraBagCount: 1 }), 400);
  const stored = await connection.collection('airlines').findOne({ _id: new Types.ObjectId(airlineId) });
  assert.equal(stored.cancellationPolicy, null);
  assert.equal(stored.extraBaggagePolicy, null);
});

test('ACC-11 only the assigned airline moderator can configure an airline', async () => {
  const airlineId = await insertUnconfiguredAirline('AA3');
  const foreign = moderatorOf(new Types.ObjectId().toString());
  await rejectsWith(airlines.setBaggagePolicy(foreign, airlineId, { extraBagUnitPriceUsdMinor: 100, maxExtraBagCount: 1 }), 403);
  await rejectsWith(airlines.setBaggagePolicy({ ...moderatorOf(airlineId), role: 'RegisteredUser' }, airlineId, { extraBagUnitPriceUsdMinor: 100, maxExtraBagCount: 1 }), 403);
  const missing = new Types.ObjectId().toString();
  await rejectsWith(airlines.setBaggagePolicy(moderatorOf(missing), missing, { extraBagUnitPriceUsdMinor: 100, maxExtraBagCount: 1 }), 404);
});

test('concurrent policy edits never lose or double-count a version', async () => {
  const airlineId = await insertUnconfiguredAirline('AA4');
  const moderator = moderatorOf(airlineId);
  const attempts = await Promise.allSettled(Array.from({ length: 4 }, (_, index) => airlines.setBaggagePolicy(moderator, airlineId, { extraBagUnitPriceUsdMinor: 100 + index, maxExtraBagCount: 1 })));
  const won = attempts.filter(attempt => attempt.status === 'fulfilled').length;
  assert.ok(won >= 1);
  assert.ok(attempts.every(attempt => attempt.status === 'fulfilled' || attempt.reason.getStatus?.() === 409));
  const stored = await connection.collection('airlines').findOne({ _id: new Types.ObjectId(airlineId) });
  assert.equal(stored.extraBaggagePolicy.version, won, 'stored version equals the number of committed edits');
  assert.equal(stored.revision, won);
});
test('FLT-09/PAY-03 refund percentages allow at most two decimals for every caller and in storage, without rounding', async () => {
  const airlineId = await insertUnconfiguredAirline('AA6');
  const moderator = moderatorOf(airlineId);
  for (const refundPercentage of [33.333, 33.330000000001, 0.001, -0.01, 100.01]) {
    await assert.rejects(airlines.setCancellationPolicy(moderator, airlineId, { tiers: [{ daysBefore: 1, refundPercentage }] }), error => error.getStatus?.() === 400 && error.getResponse().code === 'INVALID_REFUND_PERCENTAGE');
  }
  assert.equal((await connection.collection('airlines').findOne({ _id: new Types.ObjectId(airlineId) })).cancellationPolicy, null, 'a rejected policy changes nothing');
  const accepted = await airlines.setCancellationPolicy(moderator, airlineId, { tiers: [{ daysBefore: 1, refundPercentage: 33.33 }, { daysBefore: 3, refundPercentage: 64.6 }] });
  assert.deepEqual(accepted.cancellationPolicy.tiers.map(tier => tier.refundPercentage), [33.33, 64.6], 'stored exactly as submitted');
  await connection.db.command({ collMod: 'airlines', validator: buildCollectionValidator(flightDefinitions.find(item => item.name === 'Airline')), validationLevel: 'strict', validationAction: 'error' });
  try {
    for (const refundPercentage of [33.333, 33.330000000001]) {
      await assert.rejects(connection.collection('airlines').updateOne({ _id: new Types.ObjectId(airlineId) }, { $set: { 'cancellationPolicy.tiers.0.refundPercentage': refundPercentage } }), /validation/i, `the collection validator rejects ${refundPercentage}`);
    }
    await connection.collection('airlines').updateOne({ _id: new Types.ObjectId(airlineId) }, { $set: { 'cancellationPolicy.tiers.0.refundPercentage': 0.29 } });
  } finally {
    await connection.db.command({ collMod: 'airlines', validator: {}, validationLevel: 'off' });
  }
});

test('FLT-26/PAY-03 the cancellation refund equals the Payments basis-point calculation', () => {
  const now = new Date('2030-01-01T00:00:00Z');
  const departureAt = new Date('2030-01-10T00:00:00Z');
  const refundFor = (total, refundPercentage) => cancellationRefund(total, [{ daysBeforeDeparture: 0, refundPercentage }], departureAt, now).refundUsdMinor;
  assert.equal(refundFor(250, 64.6), 162, '250 cents at 64.6% rounds half-up to 162 cents');
  assert.equal(policyRefundUsdMinor(250, 64.6), 162);
  for (const refundPercentage of [0, 0.01, 12.5, 33.33, 64.6, 66.67, 99.99, 100]) {
    for (let total = 1; total <= 2000; total += 1) assert.equal(refundFor(total, refundPercentage), policyRefundUsdMinor(total, refundPercentage), `${total} cents at ${refundPercentage}%`);
  }
});
