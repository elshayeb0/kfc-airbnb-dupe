import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { crc32 } from 'node:zlib';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import sharp from 'sharp';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { hashPassword } from '../dist/modules/accounts/passwords.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

const origin = 'http://localhost:3000';
const password = 'travel12345';
let database;
let app;
let base;
let connection;
let png;

function cookies(response) {
  return response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
}

async function login(email) {
  const response = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ email, password }),
  });
  assert.equal(response.status, 200, `login ${email}`);
  return cookies(response);
}

/** An active moderator assigned to one provider, signed in. */
async function moderator(role, kind, providerId) {
  const email = `${kind.toLowerCase()}-moderator-${new Types.ObjectId()}@example.com`;
  const now = new Date();
  await connection.collection('users').insertOne({
    name: 'Moderator', email, emailNormalized: email, passwordHash: await hashPassword(password), phone: null, preferredCurrency: 'USD', role, status: 'Active',
    moderatorAssignment: { kind, providerId }, registrationConsent: null, mustChangePassword: false, failedLoginCount: 0, lockedUntil: null, revision: 0,
    eligibilityEpoch: 0, eligibilityChangedAt: now, createdAt: now, updatedAt: now,
  });
  return login(email);
}

function upload(path, cookie, bytes, type) {
  const form = new FormData();
  form.append('file', new Blob([bytes], { type }), type === 'image/png' ? 'photo.png' : 'photo.jpg');
  return fetch(`${base}${path}`, { method: 'POST', headers: { Cookie: cookie, Origin: origin }, body: form });
}

function remove(path, cookie, body) {
  return fetch(`${base}${path}`, {
    method: 'DELETE', headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
}

before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
  connection = app.get(getConnectionToken());
  for (const model of Object.values(connection.models)) await model.createIndexes();
  png = await sharp({ create: { width: 2, height: 2, channels: 3, background: { r: 0, g: 128, b: 255 } } }).png().toBuffer();
});

after(async () => {
  if (app) await app.close();
  if (database) await database.server.stop();
});

test('GEN-13 hotel images: contract upload, public read by target path, confirmed removal with 204', async () => {
  const hotelId = new Types.ObjectId();
  await connection.collection('hotels').insertOne({ _id: hotelId, name: 'Media Hotel', address: '1 Media Street', description: 'Hotel with photos', cityId: 'cairo', countryCode: 'EG', timeZone: 'Africa/Cairo', starClass: 3, amenities: [], status: 'Active', photoAssetIds: [], checkInTime: null, checkOutTime: null, cancellationPolicy: null, revision: 0 });
  const cookie = await moderator('HotelModerator', 'Hotel', hotelId);

  const created = await upload(`/api/hotels/${hotelId}/images`, cookie, png, 'image/png');
  assert.equal(created.status, 201, await created.clone().text());
  const media = await created.json();
  assert.deepEqual(Object.keys(media).sort(), ['byteSize', 'id', 'mimeType', 'url']);
  assert.match(media.id, /^[a-f0-9]{24}$/);
  assert.equal(media.url, `/api/media/Hotel/${hotelId}/${media.id}`);
  assert.deepEqual([media.mimeType, media.byteSize], ['image/png', png.length]);

  const details = await fetch(`${base}/api/hotels/${hotelId}`);
  assert.equal(details.status, 200, await details.clone().text());
  assert.deepEqual((await details.json()).photos, [media]);

  const guestRead = await fetch(`${base}${media.url}`);
  assert.equal(guestRead.status, 200);
  assert.equal(guestRead.headers.get('content-type'), 'image/png');
  assert.ok(png.equals(Buffer.from(await guestRead.arrayBuffer())));
  assert.equal((await fetch(`${base}/api/media/Hotel/${new Types.ObjectId()}/${media.id}`)).status, 404);

  assert.equal((await remove(`/api/hotels/${hotelId}/images/${media.id}`, cookie, {})).status, 400);
  assert.equal((await remove(`/api/hotels/${hotelId}/images/${media.id}`, cookie, { confirmed: false })).status, 400);
  const removed = await remove(`/api/hotels/${hotelId}/images/${media.id}`, cookie, { confirmed: true });
  assert.equal(removed.status, 204);
  assert.equal((await removed.text()), '');
  assert.equal((await fetch(`${base}${media.url}`)).status, 404);
});

test('GEN-13 airline logo: one logo only (409 IMAGE_LIMIT_REACHED), contract read path', async () => {
  const airlineId = new Types.ObjectId();
  await connection.collection('airlines').insertOne({ _id: airlineId, name: 'Media Air', code: 'MA', status: 'Active', extraBaggagePolicy: null, cancellationPolicy: null, revision: 0 });
  const cookie = await moderator('AirlineModerator', 'Airline', airlineId);
  const first = await upload(`/api/airlines/${airlineId}/images`, cookie, png, 'image/png');
  assert.equal(first.status, 201, await first.clone().text());
  const logo = await first.json();
  assert.equal(logo.url, `/api/media/Airline/${airlineId}/${logo.id}`);
  assert.equal((await fetch(`${base}${logo.url}`)).status, 200);

  const details = await fetch(`${base}/api/airlines/${airlineId}`);
  assert.equal(details.status, 200, await details.clone().text());
  assert.deepEqual((await details.json()).logo, logo);

  const second = await upload(`/api/airlines/${airlineId}/images`, cookie, png, 'image/png');
  assert.equal(second.status, 409);
  assert.equal((await second.json()).code, 'IMAGE_LIMIT_REACHED');
});

test('GEN-13 upload errors use the contract codes and non-contract generic routes are gone', async () => {
  const hotelId = new Types.ObjectId();
  await connection.collection('hotels').insertOne({ _id: hotelId, name: 'Codes Hotel', status: 'Active', photoAssetIds: [], revision: 0 });
  const cookie = await moderator('HotelModerator', 'Hotel', hotelId);

  const wrongType = await upload(`/api/hotels/${hotelId}/images`, cookie, Buffer.from('GIF89a not an accepted image'), 'image/gif');
  assert.equal(wrongType.status, 415);
  assert.equal((await wrongType.json()).code, 'IMAGE_TYPE_UNSUPPORTED');
  const mismatch = await upload(`/api/hotels/${hotelId}/images`, cookie, png, 'image/jpeg');
  assert.equal(mismatch.status, 415);
  assert.equal((await mismatch.json()).code, 'IMAGE_TYPE_UNSUPPORTED');

  const noFile = await fetch(`${base}/api/hotels/${hotelId}/images`, { method: 'POST', headers: { Cookie: cookie, Origin: origin }, body: new FormData() });
  assert.equal(noFile.status, 400);

  assert.equal((await upload(`/api/media?targetKind=Hotel&targetId=${hotelId}`, cookie, png, 'image/png')).status, 404);
  assert.equal((await remove(`/api/media/${new Types.ObjectId()}?targetKind=Hotel&targetId=${hotelId}`, cookie, { confirmed: true })).status, 404);
  assert.equal((await fetch(`${base}/api/media/Bogus/${hotelId}/${new Types.ObjectId()}`)).status, 400);
});

test('GEN-13 multipart limits reject an oversized file, a second file or extra fields before the handler runs', async () => {
  const hotelId = new Types.ObjectId();
  await connection.collection('hotels').insertOne({ _id: hotelId, name: 'Limits Hotel', status: 'Active', photoAssetIds: [], revision: 0 });
  const cookie = await moderator('HotelModerator', 'Hotel', hotelId);
  // A missing hotel would be a 404 inside the handler; 413 proves multer stopped the upload first.
  const missingHotel = new Types.ObjectId();
  const oversized = await upload(`/api/hotels/${missingHotel}/images`, cookie, Buffer.alloc(5_000_001, 0xff), 'image/jpeg');
  assert.equal(oversized.status, 413);
  assert.equal((await oversized.json()).code, 'IMAGE_TOO_LARGE');

  const twoFiles = new FormData();
  twoFiles.append('file', new Blob([png], { type: 'image/png' }), 'a.png');
  twoFiles.append('file', new Blob([png], { type: 'image/png' }), 'b.png');
  const many = await fetch(`${base}/api/hotels/${hotelId}/images`, { method: 'POST', headers: { Cookie: cookie, Origin: origin }, body: twoFiles });
  assert.equal(many.status, 400);
  assert.equal((await many.json()).code, 'IMAGE_UPLOAD_INVALID');

  const extraField = new FormData();
  extraField.append('caption', 'not allowed');
  extraField.append('file', new Blob([png], { type: 'image/png' }), 'a.png');
  const withField = await fetch(`${base}/api/hotels/${hotelId}/images`, { method: 'POST', headers: { Cookie: cookie, Origin: origin }, body: extraField });
  assert.equal(withField.status, 400);
  assert.equal((await withField.json()).code, 'IMAGE_UPLOAD_INVALID');
  assert.equal((await connection.collection('hotels').findOne({ _id: hotelId })).photoAssetIds.length, 0);

  // Insert a valid ancillary PNG chunk before the final IEND to reach the inclusive limit.
  const chunk = Buffer.alloc(5_000_000 - png.length);
  chunk.writeUInt32BE(chunk.length - 12);
  chunk.write('paDd', 4);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  const atLimit = Buffer.concat([png.subarray(0, -12), chunk, png.subarray(-12)]);
  const exact = await upload(`/api/hotels/${hotelId}/images`, cookie, atLimit, 'image/png');
  assert.equal(exact.status, 201, await exact.clone().text());
  assert.equal((await exact.json()).byteSize, 5_000_000);
});

test('GEN-13 public media reads use OptionalAuthGuard and Accounts is not a global module', async () => {
  const { AccountsModule } = await import('../dist/modules/accounts/accounts.module.js');
  const { ACCESS_COOKIE } = await import('../dist/modules/accounts/cookies.js');
  const registration = AccountsModule.register(readConfig(testEnvironment(database)));
  assert.notEqual(registration.global, true);

  const hotelId = new Types.ObjectId();
  await connection.collection('hotels').insertOne({ _id: hotelId, name: 'Guard Hotel', status: 'Active', photoAssetIds: [], revision: 0 });
  const cookie = await moderator('HotelModerator', 'Hotel', hotelId);
  const media = await (await upload(`/api/hotels/${hotelId}/images`, cookie, png, 'image/png')).json();
  assert.equal((await fetch(`${base}${media.url}`)).status, 200);
  assert.equal((await fetch(`${base}${media.url}`, { headers: { Cookie: cookie } })).status, 200);
  // Same rule as every OptionalAuthGuard read: a present but invalid credential is rejected, not downgraded to a guest.
  assert.equal((await fetch(`${base}${media.url}`, { headers: { Cookie: `${ACCESS_COOKIE}=not-a-token` } })).status, 401);

  // An inactive hotel's image is hidden from guests and other actors.
  await connection.collection('hotels').updateOne({ _id: hotelId }, { $set: { status: 'Deactivated' } });
  assert.equal((await fetch(`${base}${media.url}`)).status, 404);
});

test('GEN-13 hotel and airline media reject malformed or unknown ids with 400/404 codes, never a 500', async () => {
  const hotelCookie = await moderator('HotelModerator', 'Hotel', new Types.ObjectId());
  const airlineCookie = await moderator('AirlineModerator', 'Airline', new Types.ObjectId());
  const expect = async (response, status, code) => {
    assert.equal(response.status, status, await response.clone().text());
    assert.equal((await response.json()).code, code);
  };
  await expect(await upload('/api/hotels/not-an-id/images', hotelCookie, png, 'image/png'), 400, 'INVALID_ID');
  await expect(await upload('/api/airlines/not-an-id/images', airlineCookie, png, 'image/png'), 400, 'INVALID_ID');
  await expect(await remove(`/api/hotels/not-an-id/images/${new Types.ObjectId()}`, hotelCookie, { confirmed: true }), 400, 'INVALID_ID');
  await expect(await remove(`/api/airlines/not-an-id/images/${new Types.ObjectId()}`, airlineCookie, { confirmed: true }), 400, 'INVALID_ID');
  await expect(await upload(`/api/hotels/${new Types.ObjectId()}/images`, hotelCookie, png, 'image/png'), 404, 'HOTEL_NOT_FOUND');
  await expect(await upload(`/api/airlines/${new Types.ObjectId()}/images`, airlineCookie, png, 'image/png'), 404, 'AIRLINE_NOT_FOUND');

  const hotelId = new Types.ObjectId();
  await connection.collection('hotels').insertOne({ _id: hotelId, name: 'Detach Hotel', status: 'Active', photoAssetIds: [], revision: 0 });
  const owner = await moderator('HotelModerator', 'Hotel', hotelId);
  await expect(await remove(`/api/hotels/${hotelId}/images/${new Types.ObjectId()}`, owner, { confirmed: true }), 404, 'MEDIA_NOT_FOUND');
});

test('GEN-08/GEN-13 a hotel takes five images, rejects the sixth, frees a slot on removal, and refuses other moderators', async () => {
  const hotelId = new Types.ObjectId();
  const otherHotelId = new Types.ObjectId();
  await connection.collection('hotels').insertMany([
    { _id: hotelId, name: 'Five Photo Hotel', status: 'Active', photoAssetIds: [], revision: 0 },
    { _id: otherHotelId, name: 'Neighbour Hotel', status: 'Active', photoAssetIds: [], revision: 0 },
  ]);
  const owner = await moderator('HotelModerator', 'Hotel', hotelId);
  const neighbour = await moderator('HotelModerator', 'Hotel', otherHotelId);
  const photoCount = async () => (await connection.collection('hotels').findOne({ _id: hotelId })).photoAssetIds.length;
  const expectCode = async (response, status, code) => {
    assert.equal(response.status, status, await response.clone().text());
    assert.equal((await response.json()).code, code);
  };

  const images = [];
  for (let index = 0; index < 5; index += 1) {
    const created = await upload(`/api/hotels/${hotelId}/images`, owner, png, 'image/png');
    assert.equal(created.status, 201, await created.clone().text());
    images.push(await created.json());
  }
  assert.equal(await photoCount(), 5);
  await expectCode(await upload(`/api/hotels/${hotelId}/images`, owner, png, 'image/png'), 409, 'IMAGE_LIMIT_REACHED');
  assert.equal(await photoCount(), 5, 'a rejected sixth upload attaches nothing');

  await expectCode(await upload(`/api/hotels/${hotelId}/images`, neighbour, png, 'image/png'), 403, 'PROVIDER_FORBIDDEN');
  await expectCode(await remove(`/api/hotels/${hotelId}/images/${images[0].id}`, neighbour, { confirmed: true }), 403, 'PROVIDER_FORBIDDEN');
  assert.equal(await photoCount(), 5, 'another hotel moderator changes nothing');
  const stillServed = await fetch(`${base}${images[0].url}`);
  assert.equal(stillServed.status, 200);
  assert.ok(png.equals(Buffer.from(await stillServed.arrayBuffer())));

  assert.equal((await remove(`/api/hotels/${hotelId}/images/${images[0].id}`, owner, { confirmed: true })).status, 204);
  assert.equal(await photoCount(), 4);
  assert.equal((await fetch(`${base}${images[0].url}`)).status, 404);
  const replacement = await upload(`/api/hotels/${hotelId}/images`, owner, png, 'image/png');
  assert.equal(replacement.status, 201, await replacement.clone().text());
  assert.equal(await photoCount(), 5, 'removal frees exactly one slot');
});
