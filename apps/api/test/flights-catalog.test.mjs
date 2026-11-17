import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AirlinesService } from '../dist/modules/flights/airlines.service.js';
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