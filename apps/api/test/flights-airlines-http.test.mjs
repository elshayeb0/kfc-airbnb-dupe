import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

let database, app, base, connection, adminCookie;
const headers = { 'Content-Type': 'application/json', Origin: 'http://localhost:3000' };
const cookiesOf = response => response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
/** FLT-01/03/04: the create routes need an Idempotency-Key; each call gets a fresh one unless the test passes its own. */
const creationKey = (method, path) => method === 'POST' && /^\/(airlines|flights)$|^\/flights\/[^/]+\/cabins$/.test(path) ? { 'Idempotency-Key': randomUUID() } : {};
function call(method, path, cookie, body) {
  return fetch(`${base}/api${path}`, { method, headers: { ...headers, ...creationKey(method, path), ...(cookie ? { Cookie: cookie } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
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
async function createAirline(code) {
  const response = await call('POST', '/airlines', adminCookie, { name: `Airline ${code}`, code });
  assert.equal(response.status, 201);
  return response.json();
}

before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  connection = app.get(getConnectionToken());
  for (const model of Object.values(connection.models)) await model.createIndexes();
  await app.get(AccountsService, { strict: false }).seedAdministrator('admin@example.com', 'AdminPassword123');
  adminCookie = await login('admin@example.com', 'AdminPassword123');
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('FLT-01 only an administrator creates an airline, unconfigured and unbookable, with a unique code', async () => {
  assert.equal((await call('POST', '/airlines', '', { name: 'No login', code: 'NL' })).status, 401);
  await call('POST', '/auth/register', '', { name: 'Traveller', email: 'traveller@example.com', password: 'travel12345', consent: true });
  const travellerCookie = await login('traveller@example.com', 'travel12345');
  assert.equal((await call('POST', '/airlines', travellerCookie, { name: 'Nope', code: 'NP' })).status, 403);
  assert.equal((await call('POST', '/airlines', adminCookie, { name: 'Bad', code: 'BD', policy: 1 })).status, 400);
  const airline = await createAirline('ZZ');
  assert.equal(airline.status, 'Active'); assert.equal(airline.baggagePolicy, null); assert.equal(airline.cancellationPolicy, null); assert.equal(airline.bookable, false);
  const duplicate = await call('POST', '/airlines', adminCookie, { name: 'Other', code: 'zz' });
  assert.equal(duplicate.status, 409);
});

test('FLT-01 the public profile is readable by guests; unknown ids are hidden', async () => {
  const airline = await createAirline('YY');
  const publicRead = await call('GET', `/airlines/${airline.id}`, '');
  assert.equal(publicRead.status, 200); assert.equal((await publicRead.json()).code, 'YY');
  assert.equal((await call('GET', `/airlines/${new Types.ObjectId()}`, '')).status, 404);
  assert.equal((await call('GET', '/airlines/not-an-id', '')).status, 404);
  const own = await moderatorFor('mod-yy@example.com', airline.id);
  const foreign = await moderatorFor('mod-zz@example.com', (await createAirline('QQ')).id);
  await connection.collection('airlines').updateOne({ _id: new Types.ObjectId(airline.id) }, { $set: { status: 'Deactivated' } });
  assert.equal((await call('GET', `/airlines/${airline.id}`, '')).status, 404);
  assert.equal((await call('GET', `/airlines/${airline.id}`, foreign)).status, 404);
  const ownRead = await call('GET', `/airlines/${airline.id}`, own);
  assert.equal(ownRead.status, 200); assert.equal((await ownRead.json()).status, 'Deactivated');
});

test('FLT-01/08/09 the assigned moderator edits the profile and configures policies over HTTP; others cannot', async () => {
  const airline = await createAirline('XX');
  const other = await createAirline('WW');
  const moderator = await moderatorFor('mod-xx@example.com', airline.id);
  const foreign = await moderatorFor('mod-ww@example.com', other.id);
  const renamed = await call('PATCH', `/airlines/${airline.id}`, moderator, { name: 'Renamed Air' });
  assert.equal(renamed.status, 200); assert.equal((await renamed.json()).name, 'Renamed Air');
  assert.equal((await call('PATCH', `/airlines/${airline.id}`, moderator, {})).status, 400);
  assert.equal((await call('PATCH', `/airlines/${airline.id}`, foreign, { name: 'Hijack' })).status, 403);
  assert.equal((await call('PUT', `/airlines/${airline.id}/baggage-policy`, foreign, { extraBagUnitPriceUsdMinor: 100, maxExtraBagCount: 1 })).status, 403);
  assert.equal((await call('PUT', `/airlines/${airline.id}/baggage-policy`, moderator, { extraBagUnitPriceUsdMinor: 100, maxExtraBagCount: 1, version: 99 })).status, 400);
  const baggage = await call('PUT', `/airlines/${airline.id}/baggage-policy`, moderator, { extraBagUnitPriceUsdMinor: 4500, maxExtraBagCount: 2 });
  assert.equal(baggage.status, 200); assert.equal((await baggage.json()).baggagePolicy.version, 1);
  assert.equal((await call('PUT', `/airlines/${airline.id}/cancellation-policy`, moderator, { tiers: [{ daysBefore: 2, refundPercentage: 50 }, { daysBefore: 2, refundPercentage: 10 }] })).status, 400);
  const threeDecimals = await call('PUT', `/airlines/${airline.id}/cancellation-policy`, moderator, { tiers: [{ daysBefore: 1, refundPercentage: 33.333 }] });
  assert.equal(threeDecimals.status, 400);
  assert.ok((await threeDecimals.json()).fieldErrors.some(error => error.field === 'tiers.0.refundPercentage'), 'three decimals is a field error, not silently rounded');
  const twoDecimals = await call('PUT', `/airlines/${airline.id}/cancellation-policy`, moderator, { tiers: [{ daysBefore: 1, refundPercentage: 33.33 }] });
  assert.equal(twoDecimals.status, 200); assert.equal((await twoDecimals.json()).cancellationPolicy.tiers[0].refundPercentage, 33.33);
  const cancellation = await call('PUT', `/airlines/${airline.id}/cancellation-policy`, moderator, { tiers: [{ daysBefore: 7, refundPercentage: 100 }, { daysBefore: 1, refundPercentage: 25 }] });
  assert.equal(cancellation.status, 200);
  const configured = await cancellation.json();
  assert.equal(configured.bookable, true); assert.deepEqual(configured.cancellationPolicy.tiers.map(tier => tier.daysBefore), [1, 7]);
  assert.equal((await call('PATCH', `/airlines/${airline.id}`, moderator, { code: 'WW' })).status, 409);
});
test('FLT-01 the airline creation key replays the same airline and rejects different input', async () => {
  const create = (key, body) => fetch(`${base}/api/airlines`, { method: 'POST', headers: { ...headers, Cookie: adminCookie, ...(key === null ? {} : { 'Idempotency-Key': key }) }, body: JSON.stringify(body) });
  assert.equal((await create(null, { name: 'Keyed', code: 'KY' })).status, 400);
  const first = await create('airline-key-1', { name: 'Keyed', code: 'KY' });
  const second = await create('airline-key-1', { name: 'Keyed', code: 'KY' });
  assert.deepEqual([first.status, second.status], [201, 201]);
  assert.equal((await first.json()).id, (await second.json()).id);
  assert.equal(await connection.collection('airlines').countDocuments({ code: 'KY' }), 1);
  assert.equal((await (await create('airline-key-1', { name: 'Other', code: 'KZ' })).json()).code, 'IDEMPOTENCY_KEY_REUSED');
  assert.equal((await (await create('airline-key-2', { name: 'Keyed', code: 'KY' })).json()).code, 'DUPLICATE_AIRLINE_CODE');
});
