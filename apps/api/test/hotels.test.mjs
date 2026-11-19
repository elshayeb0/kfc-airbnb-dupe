import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { HotelsService } from '../dist/modules/hotels/hotels.service.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

let database, app, connection, service;
const input = { name: 'Nile View', address: '1 Corniche', description: 'River hotel', cityId: 'CAI', countryCode: 'EG', starClass: 4, amenities: ['WiFi', 'Pool'] };
const policies = { checkInTime: '14:00', checkOutTime: '11:00', tiers: [{ daysBefore: 7, refundPercentage: 100 }, { daysBefore: 2, refundPercentage: 50 }] };

function actor(role, hotelId) {
  return { id: new Types.ObjectId().toString(), name: role, role, status: 'Active', preferredCurrency: 'USD', mustChangePassword: false,
    moderatorAssignment: hotelId ? { kind: 'Hotel', providerId: hotelId } : null };
}
const admin = actor('Administrator', null);

async function rejectsWith(promise, status, code) {
  await assert.rejects(promise, error => error.getStatus() === status && error.getResponse().code === code);
}

/** Catalog 400 for invalid references: fieldErrors name the submitted field. */
async function rejectsField(promise, field) {
  await assert.rejects(promise, error => error.getStatus() === 400 && error.getResponse().fieldErrors.some(item => item.field === field));
}
let keyCounter = 0;
const key = () => `service-key-${keyCounter += 1}`;

before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  await app.listen(0, '127.0.0.1');
  connection = app.get(getConnectionToken());
  for (const model of Object.values(connection.models)) await model.createIndexes();
  service = app.get(HotelsService);
  await connection.collection('countries').insertOne({ _id: 'EG', name: 'Egypt', currencyCode: 'EGP' });
  await connection.collection('cities').insertMany([
    { _id: 'CAI', name: 'Cairo', countryCode: 'EG' },
    { _id: 'ALX', name: 'Alexandria', countryCode: 'EG' },
  ]);
  await connection.collection('airports').insertOne({ _id: 'CAI', name: 'Cairo International', cityId: 'CAI', countryCode: 'EG', timeZone: 'Africa/Cairo' });
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('HTL-01 administrator creates an unconfigured hotel with a zone derived from its city', async () => {
  const hotel = await service.createHotel(admin, input, key(), new Date());
  assert.equal(hotel.status, 'Active');
  assert.equal(hotel.policies, null);
  assert.equal(hotel.bookable, false);
  const stored = await connection.collection('hotels').findOne({ _id: new Types.ObjectId(hotel.id) });
  assert.equal(stored.timeZone, 'Africa/Cairo');
  assert.equal(stored.checkInTime, null);
  await rejectsWith(service.createHotel(actor('HotelModerator', hotel.id), input, key(), new Date()), 403, 'ROLE_FORBIDDEN');
  // Invalid references are the catalog 400 with fieldErrors on the submitted field.
  await rejectsField(service.createHotel(admin, { ...input, countryCode: 'US' }, key(), new Date()), 'countryCode');
  await rejectsField(service.createHotel(admin, { ...input, cityId: 'NOPE' }, key(), new Date()), 'cityId');
  await rejectsField(service.createHotel(admin, { ...input, cityId: 'ALX' }, key(), new Date()), 'cityId');
});

test('HTL-09/10 assigned moderator versions the policies and becomes bookable', async () => {
  const hotel = await service.createHotel(admin, input, key(), new Date());
  const moderator = actor('HotelModerator', hotel.id);
  const configured = await service.setPolicies(moderator, hotel.id, policies);
  assert.equal(configured.bookable, true);
  assert.equal(configured.policies.version, 1);
  assert.equal(configured.policies.timeZone, 'Africa/Cairo');
  assert.deepEqual(configured.policies.tiers, policies.tiers);
  const repeated = await service.setPolicies(moderator, hotel.id, policies);
  assert.equal(repeated.policies.version, 1);
  const changed = await service.setPolicies(moderator, hotel.id, { ...policies, checkInTime: '15:00' });
  assert.equal(changed.policies.version, 2);
  await rejectsWith(service.setPolicies(moderator, hotel.id, { ...policies, tiers: [{ daysBefore: 3, refundPercentage: 10 }, { daysBefore: 3, refundPercentage: 20 }] }), 400, 'HOTEL_TIER_THRESHOLD_DUPLICATE');
  await rejectsWith(service.setPolicies(actor('HotelModerator', new Types.ObjectId().toString()), hotel.id, policies), 403, 'PROVIDER_FORBIDDEN');
});

test('HTL-01/02 visibility of inactive hotels and moderator edits', async () => {
  const hotel = await service.createHotel(admin, input, key(), new Date());
  const moderator = actor('HotelModerator', hotel.id);
  assert.equal((await service.getHotel(null, hotel.id)).name, 'Nile View');
  await connection.collection('hotels').updateOne({ _id: new Types.ObjectId(hotel.id) }, { $set: { status: 'Deactivated' } });
  await rejectsWith(service.getHotel(null, hotel.id), 404, 'HOTEL_NOT_FOUND');
  assert.equal((await service.getHotel(moderator, hotel.id)).status, 'Deactivated');
  await rejectsWith(service.getHotel(null, 'not-an-id'), 404, 'HOTEL_NOT_FOUND');
  await rejectsWith(service.updateHotel(moderator, hotel.id, {}), 400, 'HOTEL_PATCH_EMPTY');
  assert.equal((await service.updateHotel(moderator, hotel.id, { name: 'Renamed' })).name, 'Renamed');
  await rejectsField(service.updateHotel(moderator, hotel.id, { countryCode: 'US' }), 'countryCode');
});